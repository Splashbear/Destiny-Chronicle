/**
 * Pre-built instance index: a game in a very large root resolves through a bounded path (one small
 * index file + only the players' bucket files) instead of a full scan, and every way the index can
 * be missing, stale, damaged or wrong falls back to scanning rather than producing a false miss.
 *
 * Real temp parquet roots, the real index builder and the real ArchiveService.initialize().
 */
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import express, { Express } from 'express';
import request from 'supertest';
import { ArchiveService } from '../services/archive.service';
import { CONTROLLED_SQL, controlledQuery, lookupClock, until } from './helpers/lookup-clock';
import { WatermarkService } from '../services/watermark.service';
import { createDcPgcrRouter } from '../routes/dc-pgcr.routes';
import type { BungieApiService } from '../services/bungie-api.service';
import { buildInstanceIndex } from '../utils/instance-index-builder';
import {
  INSTANCE_INDEX_DIR,
  instanceIndexBand,
  instanceIndexBandDir,
  loadInstanceIndex,
} from '../utils/instance-index';
import { fingerprintRoot } from '../utils/root-fingerprint';

/** Six players, spread over buckets 0-5. */
const ID_SIX = '16500000001';
/** Three players in buckets 2, 5 and 7. */
const ID_THREE = '16500000003';
/** In the same band as the rosters above, but in no file (filler ids are even, rosters odd). */
const ID_ABSENT_IN_BAND = '16500000009';
/** In a band no file has any id in. */
const ID_ABSENT_BAND = '16990000001';
/** Added to the root after the index is built. */
const ID_NEW_SAME_BAND = '16500000011';
const ID_NEW_OTHER_BAND = '16900000001';
const BUCKETS = 8;
/** A query held by the test until it is explicitly released. */
const SLOW_SQL = CONTROLLED_SQL;


// Each test builds real parquet roots (and sometimes indexes) with DuckDB.
jest.setTimeout(60_000);

describe('pgcr instance index (bounded lookup for large roots)', () => {
  let tmp: string;
  let leanPath: string;
  let seed: any;
  let seq = 0;
  const created: ArchiveService[] = [];

  const q = (p: string) => p.replace(/\\/g, '/');
  const COLS = `
    instance_id BIGINT, period TIMESTAMP, activity_hash UINTEGER, director_activity_hash UINTEGER,
    mode SMALLINT, membership_id BIGINT, membership_type TINYINT, display_name VARCHAR,
    character_id BIGINT, completed BOOLEAN, deaths INTEGER, kills INTEGER, assists INTEGER,
    duration_seconds INTEGER, standing INTEGER, starting_phase_index INTEGER, fireteam_id VARCHAR,
    is_private BOOLEAN, dump_id VARCHAR, game VARCHAR, mid_bucket BIGINT`;
  const mid = (idx: number, bucket: number) => 4611686018400010000n + BigInt(idx * 100 + bucket);
  const player = (iid: string, bucket: number, idx: number, name: string) =>
    `(${iid}, '2025-03-16 21:43:05', 1, 1, 4, ${mid(idx, bucket)}, 2, '${name}', ${2305843009400000000n + BigInt(idx)}, true, 1, 2, 3, 600, 0, 0, '', false, '', 'D2', ${bucket})`;

  /** One bucket file: unprunable single-player filler (even ids over the range) plus explicit rows. */
  async function writeBucket(root: string, bucket: number, rows: string[], filler = 3000): Promise<void> {
    const dir = path.join(root, `mid_bucket=${bucket}`);
    await fs.mkdir(dir, { recursive: true });
    await seed.all(`CREATE OR REPLACE TABLE t (${COLS})`);
    await seed.all(`INSERT INTO t
      SELECT CAST(16500000000 + 2 * (hash(i + ${bucket * 100000}) % 5000000) AS BIGINT),
             TIMESTAMP '2025-03-16 21:43:05', 1, 1, 4,
             CAST(4611686018400100000 + ${bucket} + 256 * i AS BIGINT), 2, 'F' || CAST(i AS VARCHAR),
             CAST(2305843009400100000 + i AS BIGINT), true, 1, 2, 3, 600, 0, 0, '', false, '', 'D2', ${bucket}
      FROM range(${filler}) t(i)`);
    if (rows.length) await seed.all(`INSERT INTO t VALUES ${rows.join(',')}`);
    await seed.all(`COPY t TO '${q(path.join(dir, 'instances.parquet'))}' (FORMAT PARQUET, ROW_GROUP_SIZE 1000)`);
  }

  /** A root of BUCKETS bucket files holding the two target rosters. */
  async function makeRoot(name: string): Promise<string> {
    const root = path.join(tmp, name);
    for (let b = 0; b < BUCKETS; b++) {
      const rows: string[] = [];
      if (b <= 5) rows.push(player(ID_SIX, b, 1, `Six${b}`));
      if ([2, 5, 7].includes(b)) rows.push(player(ID_THREE, b, 2, `Three${b}`));
      await writeBucket(root, b, rows);
    }
    return root;
  }

  async function makeSvc(root: string): Promise<ArchiveService> {
    const svc = new ArchiveService(leanPath, '', '', '', '', root, true, '', false, '', []);
    (svc as any).rootRangeCachePath = path.join(tmp, `ranges-${seq++}.json`);
    await svc.initialize();
    expect(svc.isAvailable()).toBe(true);
    expect((svc as any).instanceLookupTimeoutMs).toBe(1800); // production default stays unchanged
    // Functional tests should not depend on machine speed; timeout tests use a manual clock.
    (svc as any).instanceLookupTimeoutMs = 10_000;
    await svc.refreshGapRootRanges();
    created.push(svc);
    return svc;
  }

  const names = (rows: Array<{ display_name?: string }>) => rows.map((r) => r.display_name).sort();
  /** Globs over a whole root (the full-scan path). */
  const scanCalls = (spy: jest.SpyInstance) =>
    spy.mock.calls.filter((c) => typeof c[1] === 'string' && String(c[1]).includes('mid_bucket=*'));

  beforeAll(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pgcr-index-'));
    const { Database } = await import('../utils/duckdb');
    seed = await Database.create(':memory:');
    leanPath = path.join(tmp, 'lean.parquet');
    await seed.all(`CREATE TABLE lean (${COLS})`);
    await seed.all(`INSERT INTO lean VALUES ${player('999', 0, 99, 'LeanOnly')}`);
    await seed.all(`COPY lean TO '${q(leanPath)}' (FORMAT PARQUET)`);
    await seed.all('DROP TABLE lean');
  });

  afterAll(async () => {
    await seed?.close().catch(() => undefined);
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  });

  let cleanup: Array<() => void> = [];
  afterEach(async () => {
    for (const fn of cleanup.splice(0)) fn();
    jest.restoreAllMocks();
    await Promise.all(created.splice(0).map(async (s) => {
      await (s as any).gapRootRangeProbe;
      await s.refreshGapRootRanges().catch(() => undefined);
      await until(() => !(s as any).instanceDbReset);
    }));
  });

  describe('builder', () => {
    it('builds a complete, sorted, fingerprint-bound index and swaps it in without leftovers', async () => {
      const root = await makeRoot('build_ok');
      const result = await buildInstanceIndex({ root, threads: 2, chunkRows: 6000 });
      expect(result.rows).toBe(BUCKETS * 3000 + 6 + 3);
      expect(result.units).toBeGreaterThan(1); // chunked: bounded memory on huge roots
      expect(result.rootFilesRead).toBe(BUCKETS); // the root is read once
      const fp = await fingerprintRoot(root);
      const state = await loadInstanceIndex(root, fp as string);
      expect(state.status).toBe('valid');
      if (state.status !== 'valid') return;
      expect(state.manifest.complete).toBe(true);
      expect(state.manifest.rows).toBe(result.rows);
      expect(state.bands.has(instanceIndexBand(BigInt(ID_SIX)))).toBe(true);
      // rows of each band file are sorted by instance_id (so row-group statistics prune)
      const band = instanceIndexBandDir(root, instanceIndexBand(BigInt(ID_SIX))).replace(/\\/g, '/');
      const ordered = await seed.all(
        `SELECT count(*) AS bad FROM (SELECT instance_id, lag(instance_id) OVER (ORDER BY file_row_number) AS p
           FROM read_parquet('${band}/*.parquet', file_row_number = true)) WHERE p > instance_id`
      );
      expect(Number(ordered[0].bad)).toBe(0);
      const leftovers = (await fs.readdir(root)).filter((n) => n !== INSTANCE_INDEX_DIR && !n.startsWith('mid_bucket='));
      expect(leftovers).toEqual([]);
    });

    it('rebuilds over an existing index and reflects new data', async () => {
      const root = await makeRoot('build_again');
      await buildInstanceIndex({ root, threads: 2 });
      await writeBucket(root, 8, [player(ID_NEW_SAME_BAND, 8, 3, 'NewA'), player(ID_NEW_SAME_BAND, 8, 4, 'NewB')]);
      const stale = await loadInstanceIndex(root, (await fingerprintRoot(root)) as string);
      expect(stale.status).toBe('stale');
      await buildInstanceIndex({ root, threads: 2 });
      const fresh = await loadInstanceIndex(root, (await fingerprintRoot(root)) as string);
      expect(fresh.status).toBe('valid');
      expect((await fs.readdir(root)).filter((n) => n.startsWith('_instance_index.'))).toEqual([]);
    });

    it('refuses a root it cannot index correctly and leaves nothing behind', async () => {
      const root = path.join(tmp, 'text_ids');
      const dir = path.join(root, 'mid_bucket=0');
      await fs.mkdir(dir, { recursive: true });
      await seed.all(
        `COPY (SELECT '16500000001' AS instance_id, 1 AS membership_id) TO '${q(path.join(dir, 'instances.parquet'))}' (FORMAT PARQUET)`
      );
      await expect(buildInstanceIndex({ root })).rejects.toThrow(/integer/);
      expect((await fs.readdir(root)).sort()).toEqual(['mid_bucket=0']);
    });
  });

  describe('large / slow root resolves through the bounded path', () => {
    it('serves a six-player game by reading one index file and only those six bucket files', async () => {
      const root = await makeRoot('bounded');
      await buildInstanceIndex({ root, threads: 2 });
      const svc = await makeSvc(root);
      expect((svc as any).gapRootIndexes.size).toBe(1);
      const spy = jest.spyOn(svc as any, 'instanceDbAll');

      const rows = await svc.getActivitiesByInstanceId(ID_SIX, 'D2');
      expect(names(rows)).toEqual(['Six0', 'Six1', 'Six2', 'Six3', 'Six4', 'Six5']);
      expect(rows.every((r) => r.game === 'D2' && r.instance_id === ID_SIX)).toBe(true);

      expect(scanCalls(spy)).toHaveLength(0); // never opened the whole root
      const read = spy.mock.calls.map((c) => String(c[0])).find((sql) => sql.includes('membership_id IN ('));
      expect(read).toBeDefined();
      const bucketFiles = (read as string).match(/mid_bucket=\d+/g) ?? [];
      expect(bucketFiles.sort()).toEqual(['mid_bucket=0', 'mid_bucket=1', 'mid_bucket=2', 'mid_bucket=3', 'mid_bucket=4', 'mid_bucket=5']);
    });

    it('matches a full scan exactly for every indexed game', async () => {
      const root = await makeRoot('parity');
      await buildInstanceIndex({ root, threads: 2 });
      const svc = await makeSvc(root);
      for (const id of [ID_SIX, ID_THREE]) {
        const viaIndex = await svc.getActivitiesByInstanceId(id, 'D2');
        const index = (svc as any).gapRootIndexes;
        const saved = new Map(index);
        index.clear(); // same service, scan path
        const viaScan = await svc.getActivitiesByInstanceId(id, 'D2');
        for (const [k, v] of saved) index.set(k, v);
        const key = (r: any) => `${r.membership_id}|${r.display_name}|${r.character_id}|${r.mode}|${r.period}`;
        expect(viaIndex.map(key).sort()).toEqual(viaScan.map(key).sort());
        expect(viaIndex.length).toBeGreaterThan(1);
      }
    });

    it('finishes inside the deadline while the same root, scanned, would not', async () => {
      const root = await makeRoot('slow_root');
      await buildInstanceIndex({ root, threads: 2 });
      const svc = await makeSvc(root);
      // Make any whole-root scan behave like a very large root (a slow in-queue DuckDB query).
      const original = (svc as any).readGapInstanceRows.bind(svc);
      let slowQuery: Promise<unknown> = Promise.resolve();
      const scans: unknown[][] = [];
      jest.spyOn(svc as any, 'readGapInstanceRows').mockImplementation(async (...args: unknown[]) => {
        if (String((args[2] as string[])?.[0] ?? '').includes('mid_bucket=*')) {
          scans.push(args);
          slowQuery = (svc as any).instanceDbAll(SLOW_SQL);
          await slowQuery;
        }
        return original(...args);
      });

      const query = controlledQuery(svc);
      const clock = lookupClock();
      cleanup.push(() => { query.releaseAll(); clock.restore(); query.restore(); });
      (svc as any).instanceLookupTimeoutMs = 1800;
      const rows = await svc.getActivitiesByInstanceId(ID_SIX, 'D2');
      expect(rows).toHaveLength(6);
      expect(query.starts).toBe(0);
      expect(scans).toHaveLength(0); // never took the slow path

      // Control: without the index the same lookup runs the slow scan and misses at the deadline.
      (svc as any).gapRootIndexes.clear();
      (svc as any).instanceLookupTimeoutMs = 400;
      const pending = svc.getActivitiesByInstanceId(ID_THREE, 'D2');
      await query.started;
      await clock.advance(399);
      expect(query.active).toBe(1);
      await clock.advance(1);
      expect(await pending).toEqual([]);
      expect(scans).toHaveLength(1);
      query.releaseAll();
      await slowQuery.catch(() => undefined);
    });

    it('a proven absence is answered from the index without scanning', async () => {
      const root = await makeRoot('absent');
      await buildInstanceIndex({ root, threads: 2 });
      const svc = await makeSvc(root);
      const spy = jest.spyOn(svc as any, 'instanceDbAll');
      expect(await svc.getActivitiesByInstanceId(ID_ABSENT_IN_BAND, 'D2')).toEqual([]); // band present, id not
      expect(await svc.getActivitiesByInstanceId(ID_ABSENT_BAND, 'D2')).toEqual([]); // band not in the index
      expect(scanCalls(spy)).toHaveLength(0);
    });

    it('stays D2-only: D1 lookups never touch the index or any D2 root', async () => {
      const root = await makeRoot('d1sep');
      await buildInstanceIndex({ root, threads: 2 });
      const svc = await makeSvc(root);
      const spy = jest.spyOn(svc as any, 'instanceDbAll');
      expect(await svc.getActivitiesByInstanceId(ID_SIX, 'D1')).toEqual([]);
      expect(spy.mock.calls.some((c) => /instance_index|iid_band/.test(String(c[0]) + String(c[1])))).toBe(false);
      expect(await svc.getActivitiesByInstanceId(ID_SIX, 'D2')).toHaveLength(6);
    });
  });

  describe('safe fallback when index data is missing or untrustworthy (never a false miss)', () => {
    it('no index at all: scans and finds the game', async () => {
      const root = await makeRoot('no_index');
      const svc = await makeSvc(root);
      expect((svc as any).gapRootIndexes.size).toBe(0);
      const spy = jest.spyOn(svc as any, 'instanceDbAll');
      expect(await svc.getActivitiesByInstanceId(ID_SIX, 'D2')).toHaveLength(6);
      expect(scanCalls(spy)).toHaveLength(1);
    });

    it('root changed after the build: stale index is dropped on the next refresh and lookups scan', async () => {
      const root = await makeRoot('stale');
      await buildInstanceIndex({ root, threads: 2 });
      const svc = await makeSvc(root);
      expect((svc as any).gapRootIndexes.size).toBe(1);
      await writeBucket(root, 8, [player(ID_NEW_SAME_BAND, 8, 3, 'NewA'), player(ID_NEW_SAME_BAND, 8, 4, 'NewB')]);
      (svc as any).gapRootRangesAt = 0;
      await svc.refreshGapRootRanges();
      expect((svc as any).gapRootIndexes.size).toBe(0);
      expect(names(await svc.getActivitiesByInstanceId(ID_NEW_SAME_BAND, 'D2'))).toEqual(['NewA', 'NewB']);
      expect(await svc.getActivitiesByInstanceId(ID_SIX, 'D2')).toHaveLength(6); // old data still found
    });

    it('root changed between refreshes: an index miss is re-checked, so a newly added game is still found', async () => {
      const root = await makeRoot('stale_window');
      await buildInstanceIndex({ root, threads: 2 });
      const svc = await makeSvc(root);
      await writeBucket(root, 8, [
        player(ID_NEW_SAME_BAND, 8, 3, 'NewA'),
        player(ID_NEW_SAME_BAND, 8, 4, 'NewB'),
        player(ID_NEW_OTHER_BAND, 8, 5, 'OtherA'),
        player(ID_NEW_OTHER_BAND, 8, 6, 'OtherB'),
      ]);
      // No refresh yet: the service still believes the index is valid.
      expect((svc as any).gapRootIndexes.size).toBe(1);
      expect(names(await svc.getActivitiesByInstanceId(ID_NEW_SAME_BAND, 'D2'))).toEqual(['NewA', 'NewB']); // band listed, id not
      expect((svc as any).gapRootIndexes.size).toBe(0); // and the index is no longer trusted
      (svc as any).gapRootIndexes.clear();
      expect(names(await svc.getActivitiesByInstanceId(ID_NEW_OTHER_BAND, 'D2'))).toEqual(['OtherA', 'OtherB']);
    });

    it('a listed band missing on disk is a damaged index: scans instead of reporting a miss', async () => {
      const root = await makeRoot('damaged_band');
      await buildInstanceIndex({ root, threads: 2 });
      const svc = await makeSvc(root);
      await fs.rm(instanceIndexBandDir(root, instanceIndexBand(BigInt(ID_SIX))), { recursive: true, force: true });
      const spy = jest.spyOn(svc as any, 'instanceDbAll');
      expect(await svc.getActivitiesByInstanceId(ID_SIX, 'D2')).toHaveLength(6);
      expect(scanCalls(spy)).toHaveLength(1);
    });

    it('an unreadable index file falls back to scanning', async () => {
      const root = await makeRoot('corrupt_band');
      await buildInstanceIndex({ root, threads: 2 });
      const svc = await makeSvc(root);
      const dir = instanceIndexBandDir(root, instanceIndexBand(BigInt(ID_SIX)));
      for (const f of await fs.readdir(dir)) await fs.writeFile(path.join(dir, f), 'not parquet');
      expect(await svc.getActivitiesByInstanceId(ID_SIX, 'D2')).toHaveLength(6);
    });

    it('retries the fallback scan when an unreadable index leaves the DuckDB transaction busy', async () => {
      const root = await makeRoot('corrupt_band_busy');
      await buildInstanceIndex({ root, threads: 2 });
      const svc = await makeSvc(root);
      const dir = instanceIndexBandDir(root, instanceIndexBand(BigInt(ID_SIX)));
      for (const f of await fs.readdir(dir)) await fs.writeFile(path.join(dir, f), 'not parquet');
      const db = (svc as any).instanceDb;
      const original = db.all.bind(db);
      let injected = 0;
      jest.spyOn(db, 'all').mockImplementation((async (sql: string, ...args: unknown[]) => {
        if (!injected && args.some((arg) => typeof arg === 'string' && arg.includes('mid_bucket=*'))) {
          injected++;
          throw new Error('TransactionContext Error: cannot start a transaction within a transaction');
        }
        return original(sql, ...args);
      }) as any);
      expect(await svc.getActivitiesByInstanceId(ID_SIX, 'D2')).toHaveLength(6);
      expect(injected).toBe(1);
    });

    it('an index that names a game its bucket files do not hold is not trusted', async () => {
      const root = await makeRoot('lying_index');
      await buildInstanceIndex({ root, threads: 2 });
      const svc = await makeSvc(root);
      // Make stage 2 find nothing although the index lists players.
      const original = (svc as any).readGapInstanceRows.bind(svc);
      jest.spyOn(svc as any, 'readGapInstanceRows').mockImplementation(async (...args: unknown[]) => {
        return String((args[2] as string[])?.[0] ?? '').includes('mid_bucket=*') ? original(...args) : [];
      });
      expect(await svc.getActivitiesByInstanceId(ID_SIX, 'D2')).toHaveLength(6); // via the scan
    });

    it('incomplete or foreign-version manifest is ignored', async () => {
      const root = await makeRoot('bad_manifest');
      await buildInstanceIndex({ root, threads: 2 });
      const manifestPath = path.join(root, INSTANCE_INDEX_DIR, 'manifest.json');
      const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
      const fp = (await fingerprintRoot(root)) as string;
      await fs.writeFile(manifestPath, JSON.stringify({ ...manifest, complete: false }));
      expect((await loadInstanceIndex(root, fp)).status).toBe('stale');
      await fs.writeFile(manifestPath, JSON.stringify({ ...manifest, version: 999 }));
      expect((await loadInstanceIndex(root, fp)).status).toBe('stale');
      await fs.writeFile(manifestPath, '{ nope');
      expect((await loadInstanceIndex(root, fp)).status).toBe('stale');
      await fs.rm(manifestPath);
      expect((await loadInstanceIndex(root, fp)).status).toBe('absent');
    });

    it('a timeout during the index read is a miss for that caller and the next lookup recovers', async () => {
      const root = await makeRoot('index_timeout');
      await buildInstanceIndex({ root, threads: 2 });
      const svc = await makeSvc(root);
      (svc as any).instanceLookupTimeoutMs = 400;
      const original = (svc as any).queryRootViaInstanceIndex.bind(svc);
      let slowQuery: Promise<unknown> = Promise.resolve();
      let slowOnce = true;
      jest.spyOn(svc as any, 'queryRootViaInstanceIndex').mockImplementation(async (...args: unknown[]) => {
        if (slowOnce) {
          slowOnce = false;
          slowQuery = (svc as any).instanceDbAll(SLOW_SQL);
          await slowQuery;
        }
        return original(...args);
      });
      const dbBefore = (svc as any).instanceDb;
      const query = controlledQuery(svc);
      const clock = lookupClock();
      cleanup.push(() => { query.releaseAll(); clock.restore(); query.restore(); });
      const pending = svc.getActivitiesByInstanceId(ID_SIX, 'D2');
      await query.started;
      await clock.advance(400);
      expect(await pending).toEqual([]);
      await clock.advance((svc as any).instanceCancelGraceMs);
      await until(() => (svc as any).instanceDb !== dbBefore && !(svc as any).instanceDbReset);
      query.releaseAll();
      await slowQuery.catch(() => undefined);
      (svc as any).instanceLookupTimeoutMs = 1800;
      expect(await svc.getActivitiesByInstanceId(ID_SIX, 'D2')).toHaveLength(6);
    });
  });

  describe('GET /pgcr/:instanceId through the index', () => {
    const bungieBody = (id: string) => ({
      ErrorCode: 1,
      Response: {
        period: '2025-04-01T00:00:00Z',
        activityDetails: { referenceId: 1, directorActivityHash: 1, instanceId: id, mode: 4, modes: [4], isPrivate: false },
        entries: [
          {
            player: { destinyUserInfo: { membershipId: '4611686018400000001', membershipType: 3, displayName: 'LiveOnly' } },
            characterId: '2305843009400000001',
            values: {},
          },
        ],
      },
    });

    it('serves an indexed 16B game from the archive (also archiveOnly) and falls back to Bungie once on a genuine miss', async () => {
      const root = await makeRoot('route');
      await buildInstanceIndex({ root, threads: 2 });
      const svc = await makeSvc(root);
      const getBungiePgcr = jest.fn(async (id: string) => bungieBody(id));
      const watermark = new WatermarkService('');
      (watermark as any).watermark = { max_instance_id: '17999999999', as_of: '2026-09-01' };
      const app: Express = express();
      app.use('/pgcr', createDcPgcrRouter(svc, { getBungiePgcr } as unknown as BungieApiService, watermark));

      const hit = await request(app).get(`/pgcr/${ID_SIX}?game=D2&archiveOnly=1`);
      expect(hit.status).toBe(200);
      expect(hit.body._source).toBe('archive');
      expect(hit.body.entries).toHaveLength(6);
      expect(getBungiePgcr).not.toHaveBeenCalled();

      const miss = await request(app).get(`/pgcr/${ID_ABSENT_IN_BAND}?game=D2`);
      expect(miss.status).toBe(200);
      expect(miss.body._source).toBe('live');
      expect(getBungiePgcr).toHaveBeenCalledTimes(1);
      const missOnly = await request(app).get(`/pgcr/${ID_ABSENT_IN_BAND}?game=D2&archiveOnly=1`);
      expect(missOnly.status).toBe(404);
      expect(getBungiePgcr).toHaveBeenCalledTimes(1);
    });
  });
});

