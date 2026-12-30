import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { Database } from '../utils/duckdb';
import { ArchiveService } from '../services/archive.service';
import { buildInstanceIndex } from '../utils/instance-index-builder';

jest.setTimeout(60_000);

const INSTANCE = '16500000010';
const GROUPS = 6;
const GROUP_SIZE = 2048;

describe.each(['VARCHAR', 'BIGINT'])('indexed instance lookup row-group pruning (%s membership)', (memberType) => {
  let tmp: string;
  let root: string;
  let db: Database;
  let svc: ArchiveService;

  const q = (p: string) => p.replace(/\\/g, '/');
  // Membership ids increase with the bucket and the row group, as in the sorted archive.
  const member = (bucket: number, group: number) =>
    String(4611686018400000000n + BigInt(bucket * 100 + group));

  beforeAll(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pgcr-row-groups-'));
    db = await Database.create(':memory:');
    await db.all('SET threads=1');
    root = path.join(tmp, 'root');

    const select = (bucket: number) => `
      SELECT CAST(16500000000 + (i % ${GROUP_SIZE}) * 10 AS BIGINT) AS instance_id,
             '2025-03-16 21:43:05' AS period,
             1::UINTEGER AS activity_hash,
             4::SMALLINT AS mode,
             CAST(4611686018400000000 + ${bucket * 100} + (i // ${GROUP_SIZE}) AS ${memberType}) AS membership_id,
             CAST(i AS VARCHAR) AS character_id,
             true AS completed,
             0::INTEGER AS deaths,
             600::INTEGER AS duration_seconds,
             'D2' AS game,
             'B${bucket}-G' || CAST(i // ${GROUP_SIZE} AS VARCHAR) AS display_name
      FROM range(${GROUPS * GROUP_SIZE}) t(i)`;

    for (const bucket of [0, 1, 2]) {
      const dir = path.join(root, `mid_bucket=${bucket}`);
      await fs.mkdir(dir, { recursive: true });
      // Bucket 2 does not contain the requested instance. Other row groups keep the same wide range.
      const keep = bucket === 0 ? [1, 4] : bucket === 1 ? [2] : [];
      const keepSql = keep.length
        ? `CAST(membership_id AS VARCHAR) NOT IN (${keep.map((g) => `'${member(bucket, g)}'`).join(', ')})`
        : 'true';
      const data = `
        SELECT * REPLACE (
          CASE WHEN instance_id = ${INSTANCE} AND ${keepSql}
               THEN instance_id + 1 ELSE instance_id END AS instance_id
        ) FROM (${select(bucket)})`;
      await db.all(
        `COPY (${data}) TO '${q(path.join(dir, 'instances.parquet'))}' (FORMAT PARQUET, ROW_GROUP_SIZE ${GROUP_SIZE})`
      );
    }

    await buildInstanceIndex({ root, threads: 1 });
    const lean = path.join(tmp, 'lean.parquet');
    await db.all(`COPY (SELECT * FROM (${select(0)}) WHERE false) TO '${q(lean)}' (FORMAT PARQUET)`);
    svc = new ArchiveService(lean, '', '', '', '', root, true, '', false, '', []);
    // Functional lookup test; deadline behavior is covered by the manual-clock tests.
    (svc as unknown as { instanceLookupTimeoutMs: number }).instanceLookupTimeoutMs = 10_000;
    (svc as unknown as { rootRangeCachePath: string }).rootRangeCachePath = path.join(tmp, 'ranges.json');
    await svc.initialize();
    await svc.refreshGapRootRanges();
  });

  afterAll(async () => {
    await db?.close().catch(() => undefined);
    const internal = svc as unknown as {
      db?: Database;
      instanceDb?: Database;
      pwActDb?: Database;
    } | undefined;
    await internal?.db?.close().catch(() => undefined);
    await internal?.instanceDb?.close().catch(() => undefined);
    await internal?.pwActDb?.close().catch(() => undefined);
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  });

  it('reads only the row groups containing the indexed players and returns the same rows as a scan', async () => {
    for (const bucket of [0, 1]) {
      const file = q(path.join(root, `mid_bucket=${bucket}`, 'instances.parquet'));
      const stats = await db.all(
        `SELECT row_group_id, stats_min_value, stats_max_value
         FROM parquet_metadata('${file}') WHERE path_in_schema = 'instance_id'`
      );
      expect(stats).toHaveLength(GROUPS);
      for (const s of stats) {
        expect(BigInt(String(s.stats_min_value)) <= BigInt(INSTANCE)).toBe(true);
        expect(BigInt(String(s.stats_max_value)) >= BigInt(INSTANCE)).toBe(true);
      }
    }

    svc.enableInstanceLookupDiagnostics();
    const spy = jest.spyOn(
      svc as unknown as { instanceDbAll: (sql: string, ...params: unknown[]) => Promise<unknown[]> },
      'instanceDbAll'
    );
    let rows;
    try {
      rows = await svc.getActivitiesByInstanceId(INSTANCE, 'D2');
      expect(spy.mock.calls.some((c) => String(c[0]).includes('mid_bucket=*') || String(c[1]).includes('mid_bucket=*'))).toBe(false);
    } finally {
      spy.mockRestore();
    }

    expect(rows.map((r) => r.display_name).sort()).toEqual(['B0-G1', 'B0-G4', 'B1-G2']);

    const diagnostics = await svc.getInstanceLookupDiagnostics(INSTANCE);
    const byBucket = new Map(diagnostics.map((d) => [d.bucket, d]));
    expect([...byBucket.keys()].sort()).toEqual(['mid_bucket=0', 'mid_bucket=1']);

    const first = byBucket.get('mid_bucket=0')!;
    const second = byBucket.get('mid_bucket=1')!;
    expect(first.rowGroupCount).toBe(GROUPS);
    expect(second.rowGroupCount).toBe(GROUPS);
    expect(first.hitRowGroups.map((g) => g.rowGroup)).toEqual([1, 4]);
    expect(second.hitRowGroups.map((g) => g.rowGroup)).toEqual([2]);
    expect(first.rowGroupsRead).toBe(2);
    expect(second.rowGroupsRead).toBe(1);
    for (const d of diagnostics) {
      expect(d.bytesRead).toBeGreaterThan(0);
      for (const g of d.hitRowGroups) {
        expect(g.instanceIdMin).toBe('16500000000');
        expect(g.instanceIdMax).toBe(String(16500000000 + (GROUP_SIZE - 1) * 10));
      }
    }
    const printed = JSON.stringify(diagnostics);
    expect(printed).not.toContain(member(0, 1));
    expect(printed).not.toContain(q(tmp));

    // Control: the previous multi-value predicate returns the same rows. For VARCHAR memberships
    // (the ready_slim_E layout) it reads every row group.
    const files = [0, 1].map((b) => `'${q(path.join(root, `mid_bucket=${b}`, 'instances.parquet'))}'`).join(', ');
    const ids = [member(0, 1), member(0, 4), member(1, 2)]
      .map((m) => (memberType === 'VARCHAR' ? `'${m}'` : m))
      .join(', ');
    await db.all("CALL enable_logging(level='DEBUG')");
    await db.all('CALL truncate_duckdb_logs()');
    let control: Array<Record<string, unknown>>;
    let controlReads: number;
    try {
      control = await db.all(
        `SELECT display_name FROM read_parquet([${files}], hive_partitioning = true, union_by_name = true)
         WHERE instance_id = TRY_CAST(? AS BIGINT) AND membership_id IN (${ids})`,
        INSTANCE
      );
      const logs = await db.all(
        "SELECT message FROM duckdb_logs WHERE type = 'PhysicalOperator' AND contains(message, 'ReadRowGroup')"
      );
      controlReads = logs.length;
    } finally {
      await db.all('CALL disable_logging()');
    }
    expect(control.map((r) => String(r.display_name)).sort()).toEqual(rows.map((r) => r.display_name).sort());
    // DuckDB 2.0+ also prunes VARCHAR IN (...) via row-group stats; indexed lookup must still read no more than the control.
    if (memberType === 'VARCHAR') expect(controlReads).toBeGreaterThanOrEqual(first.rowGroupsRead + second.rowGroupsRead);

    const indexes = (svc as unknown as { gapRootIndexes: Map<string, unknown> }).gapRootIndexes;
    const saved = new Map(indexes);
    indexes.clear();
    try {
      const scanned = await svc.getActivitiesByInstanceId(INSTANCE, 'D2');
      const key = (r: (typeof rows)[number]) => JSON.stringify(r);
      expect(scanned.map(key).sort()).toEqual(rows.map(key).sort());
    } finally {
      for (const [k, v] of saved) indexes.set(k, v);
    }
  });
});
