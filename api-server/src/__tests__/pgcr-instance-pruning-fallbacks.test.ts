import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { Database } from '../utils/duckdb';
import { ArchiveService } from '../services/archive.service';
import { buildInstanceIndex } from '../utils/instance-index-builder';
import { instanceIndexBand, instanceIndexBandDir } from '../utils/instance-index';

jest.setTimeout(60_000);

const INSTANCE = '16500000010';
const GROUPS = 6;
const GROUP_SIZE = 2048;
const PLAYERS_PER_GROUP = 8;

interface Internals {
  instanceDbAll: (sql: string, ...params: unknown[]) => Promise<Record<string, unknown>[]>;
  gapRootIndexes: Map<string, unknown>;
  rootRangeCachePath: string;
  db?: Database;
  instanceDb?: Database;
  pwActDb?: Database;
}

const q = (p: string) => p.replace(/\\/g, '/');
const member = (bucket: number, player: number) =>
  String(4611686018400000000n + BigInt(bucket * 1000 + player));

describe('indexed instance lookup large rosters and fallbacks', () => {
  let tmp: string;
  let root: string;
  let db: Database;
  let svc: ArchiveService | undefined;
  let internal: Internals;

  const bucketFile = (bucket: number) => q(path.join(root, `mid_bucket=${bucket}`, 'instances.parquet'));
  const indexGlob = () =>
    q(path.join(instanceIndexBandDir(root, instanceIndexBand(BigInt(INSTANCE))), '*.parquet'));

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pgcr-pruning-fallbacks-'));
    db = await Database.create(':memory:');
    await db.all('SET threads=1');
    root = path.join(tmp, 'root');
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    if (svc) {
      await svc.refreshGapRootRanges().catch(() => undefined);
      await internal.db?.close().catch(() => undefined);
      await internal.instanceDb?.close().catch(() => undefined);
      await internal.pwActDb?.close().catch(() => undefined);
      svc = undefined;
    }
    await db?.close().catch(() => undefined);
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  });

  async function setup(
    players: number[][],
    options: { missingColumnBucket?: number; duplicate?: boolean } = {}
  ): Promise<void> {
    const select = (bucket: number) => {
      const keep = players[bucket].map((p) => `'${member(bucket, p)}'`).join(', ');
      return `
        SELECT * REPLACE (
          CASE WHEN instance_id = ${INSTANCE} AND membership_id NOT IN (${keep})
               THEN instance_id + 1 ELSE instance_id END AS instance_id
        )
        FROM (
          SELECT CAST(16500000000 + ((i % ${GROUP_SIZE / PLAYERS_PER_GROUP}) * 10) AS BIGINT) AS instance_id,
                 '2025-03-16 21:43:05' AS period,
                 1::UINTEGER AS activity_hash,
                 4::SMALLINT AS mode,
                 CAST(4611686018400000000 + ${bucket * 1000}
                      + (i // ${GROUP_SIZE / PLAYERS_PER_GROUP}) AS VARCHAR) AS membership_id,
                 CAST(i AS VARCHAR) AS character_id,
                 true AS completed,
                 0::INTEGER AS deaths,
                 600::INTEGER AS duration_seconds,
                 'D2' AS game,
                 'B${bucket}-P' || CAST(i // ${GROUP_SIZE / PLAYERS_PER_GROUP} AS VARCHAR) AS display_name
          FROM range(${GROUPS * GROUP_SIZE}) t(i)
        )`;
    };

    for (let bucket = 0; bucket < players.length; bucket++) {
      await fs.mkdir(path.dirname(bucketFile(bucket)), { recursive: true });
      let data = select(bucket);
      if (options.duplicate && bucket === 0) {
        data = `SELECT * FROM (${data})
                UNION ALL
                SELECT * FROM (${select(bucket)}) WHERE instance_id = ${INSTANCE}`;
      }
      if (options.missingColumnBucket === bucket) {
        data = `SELECT * EXCLUDE (display_name) FROM (${data})`;
      }
      await db.exec(
        `COPY (${data}) TO '${bucketFile(bucket)}' (FORMAT PARQUET, ROW_GROUP_SIZE ${GROUP_SIZE})`
      );
    }

    await buildInstanceIndex({ root, threads: 1 });
    const lean = path.join(tmp, 'lean.parquet');
    await db.exec(`COPY (SELECT * FROM (${select(0)}) WHERE false) TO '${q(lean)}' (FORMAT PARQUET)`);
    svc = new ArchiveService(lean, '', '', '', '', root, true, '', false, '', []);
    // Functional lookup test; deadline behavior is covered by the manual-clock tests.
    (svc as unknown as { instanceLookupTimeoutMs: number }).instanceLookupTimeoutMs = 10_000;
    internal = svc as unknown as Internals;
    internal.rootRangeCachePath = path.join(tmp, 'ranges.json');
    await svc.initialize();
    await svc.refreshGapRootRanges();
    expect(internal.gapRootIndexes.size).toBe(1);
  }

  function recordQueries() {
    const original = internal.instanceDbAll.bind(svc);
    const calls: Array<{ sql: string; params: unknown[]; error?: string }> = [];
    jest.spyOn(internal, 'instanceDbAll').mockImplementation(async (sql: string, ...params: unknown[]) => {
      const call: { sql: string; params: unknown[]; error?: string } = { sql, params };
      calls.push(call);
      try {
        return await original(sql, ...params);
      } catch (err) {
        call.error = err instanceof Error ? err.message : String(err);
        throw err;
      }
    });
    const isData = (sql: string) => /^\s*SELECT/i.test(sql) && sql.includes('mid_bucket=');
    return {
      calls,
      pruned: () => calls.filter((c) => isData(c.sql) && c.sql.includes('UNION ALL')),
      unified: () =>
        calls.filter(
          (c) =>
            isData(c.sql) &&
            !c.sql.includes('UNION ALL') &&
            (c.sql.match(/mid_bucket=\d+/g) ?? []).length > 1
        ),
      scans: () =>
        calls.filter((c) => c.sql.includes('mid_bucket=*') || c.params.some((p) => String(p).includes('mid_bucket=*'))),
    };
  }

  async function rootScan() {
    const saved = new Map(internal.gapRootIndexes);
    internal.gapRootIndexes.clear();
    try {
      return await svc!.getActivitiesByInstanceId(INSTANCE, 'D2');
    } finally {
      for (const [k, v] of saved) internal.gapRootIndexes.set(k, v);
    }
  }

  const sorted = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).sort();

  it('prunes a roster with more than 24 bucket/player pairs and returns the root scan rows', async () => {
    // Nine players in each of three buckets, all within row groups 1 and 2.
    const players = [0, 1, 2].map(() => Array.from({ length: 9 }, (_, i) => PLAYERS_PER_GROUP + i));
    await setup(players);
    svc!.enableInstanceLookupDiagnostics();
    const queries = recordQueries();

    const rows = await svc!.getActivitiesByInstanceId(INSTANCE, 'D2');
    expect(rows).toHaveLength(27);
    expect(queries.pruned()).toHaveLength(1);
    expect(queries.pruned()[0].sql).toContain('membership_id IN (SELECT unnest([');
    expect(queries.unified()).toHaveLength(0);
    expect(queries.scans()).toHaveLength(0);

    const diagnostics = await svc!.getInstanceLookupDiagnostics(INSTANCE);
    expect(diagnostics).toHaveLength(3);
    const read = diagnostics.reduce((n, d) => n + d.rowGroupsRead, 0);
    const total = diagnostics.reduce((n, d) => n + d.rowGroupCount, 0);
    expect(total).toBe(3 * GROUPS);
    expect(read).toBeGreaterThan(0);
    expect(read).toBeLessThan(total);
    for (const d of diagnostics) {
      expect(d.hitRowGroups.map((g) => g.rowGroup)).toEqual([1, 2]);
      expect(d.rowGroupsRead).toBeLessThan(d.rowGroupCount);
    }

    const scanned = await rootScan();
    expect(queries.scans().length).toBeGreaterThan(0);
    expect(sorted(rows)).toEqual(sorted(scanned));
  });

  it.each(['native schema error', 'native error could not be serialized'])(
    'returns the unified read rows when one bucket lacks a selected column (%s)', async (mode) => {
    await setup([[8], [16], [24]], { missingColumnBucket: 1 });
    let injected = 0;
    if (mode === 'native error could not be serialized') {
      const db = internal.instanceDb!;
      const original = db.all.bind(db);
      jest.spyOn(db as any, 'all').mockImplementation((async (sql: string, ...args: unknown[]) => {
        if (sql.includes('UNION ALL') && sql.includes('mid_bucket=')) {
          injected++;
          throw new Error('Serialization Error: Failed to parse JSON string: {"exception_type');
        }
        return original(sql, ...args);
      }) as any);
    }
    const queries = recordQueries();

    const rows = await svc!.getActivitiesByInstanceId(INSTANCE, 'D2');
    expect(queries.pruned()).toHaveLength(1);
    // The per-bucket read fails and the unified read recovers; native error text can vary.
    expect(queries.pruned()[0].error).toBeDefined();
    if (mode === 'native error could not be serialized') expect(injected).toBe(3);
    expect(queries.unified()).toHaveLength(1);
    expect(queries.unified()[0].error).toBeUndefined();
    expect(queries.scans()).toHaveLength(0);

    expect(rows.map((r) => r.membership_id).sort()).toEqual(
      [member(0, 8), member(1, 16), member(2, 24)].sort()
    );
    expect(rows.find((r) => r.membership_id === member(0, 8))?.display_name).toBe('B0-P8');
    expect(rows.find((r) => r.membership_id === member(1, 16))?.display_name).toBe('');
    expect(rows.find((r) => r.membership_id === member(2, 24))?.display_name).toBe('B2-P24');

    const unified = queries.unified()[0];
    const direct = await db.all(unified.sql, ...unified.params);
    expect(direct.map((r) => String(r.membership_id)).sort()).toEqual(
      rows.map((r) => r.membership_id).sort()
    );
  });

  it('re-reads the buckets together when the index lists a player whose row is absent', async () => {
    await setup([[8], [16], [24]]);
    const dir = instanceIndexBandDir(root, instanceIndexBand(BigInt(INSTANCE)));
    const files = (await fs.readdir(dir)).filter((f) => f.endsWith('.parquet'));
    expect(files.length).toBeGreaterThan(0);
    const target = q(path.join(dir, files[0]));
    const extra = member(1, 17);
    const replacement = q(path.join(tmp, 'index-replacement.parquet'));
    await db.exec(`
      COPY (
        SELECT * FROM read_parquet('${target}')
        UNION ALL
        SELECT ${INSTANCE}::BIGINT AS instance_id, ${extra}::BIGINT AS membership_id, 1::SMALLINT AS mid_bucket,
               ${instanceIndexBand(BigInt(INSTANCE))}::BIGINT AS iid_band
      ) TO '${replacement}' (FORMAT PARQUET)`);
    await fs.copyFile(replacement, target);

    const queries = recordQueries();
    const rows = await svc!.getActivitiesByInstanceId(INSTANCE, 'D2');
    expect(queries.pruned()).toHaveLength(1);
    expect(queries.pruned()[0].error).toBeUndefined();
    expect(queries.unified()).toHaveLength(1);
    expect(queries.calls.indexOf(queries.unified()[0])).toBeGreaterThan(
      queries.calls.indexOf(queries.pruned()[0])
    );
    expect(queries.scans()).toHaveLength(0);
    expect(rows.map((r) => r.membership_id).sort()).toEqual(
      [member(0, 8), member(1, 16), member(2, 24)].sort()
    );
    expect(rows.some((r) => r.membership_id === extra)).toBe(false);
  });

  it('indexes each archive row once and does not re-read a normal lookup with duplicate rows', async () => {
    await setup([[8, 9], [16], [24]], { duplicate: true });

    const archive = await db.all(
      `SELECT CAST(instance_id AS VARCHAR) AS instance_id, membership_id,
              CAST(mid_bucket AS INTEGER) AS mid_bucket, count(*) AS n
       FROM read_parquet('${q(path.join(root, 'mid_bucket=*', 'instances.parquet'))}',
                         hive_partitioning = true, union_by_name = true)
       WHERE instance_id = ${INSTANCE}
       GROUP BY ALL ORDER BY ALL`
    );
    const index = await db.all(
      `SELECT CAST(instance_id AS VARCHAR) AS instance_id, CAST(membership_id AS VARCHAR) AS membership_id,
              CAST(mid_bucket AS INTEGER) AS mid_bucket, count(*) AS n
       FROM read_parquet('${indexGlob()}')
       WHERE instance_id = ${INSTANCE}
       GROUP BY ALL ORDER BY ALL`
    );
    const normalize = (rows: Array<Record<string, unknown>>) =>
      rows.map((r) => ({
        instance_id: String(r.instance_id),
        membership_id: String(r.membership_id),
        mid_bucket: Number(r.mid_bucket),
        n: Number(r.n),
      }));
    expect(normalize(index)).toEqual(normalize(archive));
    expect(normalize(index).reduce((n, r) => n + r.n, 0)).toBe(6);

    const queries = recordQueries();
    const rows = await svc!.getActivitiesByInstanceId(INSTANCE, 'D2');
    expect(queries.pruned()).toHaveLength(1);
    expect(queries.unified()).toHaveLength(0);
    expect(queries.scans()).toHaveLength(0);
    expect(rows).toHaveLength(4);
  });
});
