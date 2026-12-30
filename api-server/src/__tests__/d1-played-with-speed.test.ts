import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as v8 from 'v8';
import * as vm from 'vm';
import { Database } from '../utils/duckdb';
import express from 'express';
import type { AddressInfo } from 'net';
import {
  hubClauseFor,
  KNOWN_BOT_IDS,
  loadPlayedWithConfig,
  PlayedWithConfig,
  PlayedWithService,
  ROSTER_OK,
} from '../services/played-with.service';
import { buildD1PartnerIndex, readD1IndexManifest } from '../services/d1-partner-index';
import { buildD1Summary } from '../services/d1-played-with-builder';
import {
  D1Job,
  D1PlayedWithCached,
  D1PlayedWithJobStore,
  D1_PW_CACHE_MS,
  d1AccountCacheKey,
  d1DiskCachePath,
  d1PlayedWithJobs,
  d1RootsFingerprint,
} from '../services/d1-played-with-jobs';
import { createPlayedWithNameResolvers } from '../services/played-with-name-resolver';
import { D1CharacterStatusService } from '../services/d1-character-status.service';
import { D1SummaryWorker } from '../workers/d1-played-with.worker';
import { createPlayedWithRouter } from '../routes/played-with.routes';
import { logger } from '../utils/logger';
import type { ArchiveService } from '../services/archive.service';

jest.setTimeout(120_000);

const accounts = {
  'D1 Xbox Splashbear': { id: '1000000000101', type: 1 },
  'D1 PSN Splashbear': { id: '1000000000102', type: 2 },
  'D1 PSN Puddlecubs': { id: '1000000000103', type: 2 },
  large: { id: '1000000000104', type: 1 },
  small: { id: '1000000000105', type: 2 },
} as const;

type Act = {
  instance_id: string;
  membership_type: number;
  duration_seconds: number;
  period: string;
  mode: number;
  activity_hash: number;
  game: 'D1';
};

const lit = (s: string) => `'${s.replace(/\\/g, '/').replace(/'/g, "''")}'`;
const filters = () => ({
  hubClause: hubClauseFor('D1'),
  rosterClause: ROSTER_OK,
  excludeIds: [...KNOWN_BOT_IDS],
});

function fakeJob(): D1Job {
  return {
    key: '',
    membershipId: '',
    started: Date.now(),
    aborted: false,
    promise: Promise.resolve(),
    status: 'running',
    position: null,
    progress: null,
    waiters: 1,
    signal: { aborted: false },
  };
}

function publicResult(s: D1PlayedWithCached) {
  const partners = [...s.partners].sort((a, b) => String(a.membershipId).localeCompare(String(b.membershipId)));
  return JSON.parse(JSON.stringify({
    partners,
    totalPartners: s.totalPartners,
    truncated: s.truncated,
    games: s.games,
    account: s.account,
    coverage: s.coverage,
  }));
}

describe('D1 Played With speed, parity and persistence', () => {
  let tmp: string;
  let roots: string[];
  let index: string;
  let db: Database;
  let activities: Record<string, Act[]>;
  const services: PlayedWithService[] = [];

  const config = (indexed: boolean, rs = roots): PlayedWithConfig => {
    const cfg = loadPlayedWithConfig({
      D1_PLAYED_WITH_ROOTS: rs.join(';'),
      PLAYED_WITH_DUCKDB_TEMP_DIR: path.join(tmp, 'duck'),
      PLAYED_WITH_NAME_TABLE: path.join(tmp, 'names'),
      ...(indexed ? { D1_PLAYED_WITH_INDEX_ROOT: index } : {}),
    });
    if (!cfg) throw new Error('config');
    return cfg;
  };
  const service = (indexed: boolean, rs = roots) => {
    const s = new PlayedWithService(config(indexed, rs), async (_iid, mid, game) =>
      game === 'D1' && mid.endsWith('1') ? `D1 ${mid}` : null
    );
    services.push(s);
    return s;
  };
  const archive = (): ArchiveService => ({
    getPlayerActivitiesForPlayedWith: async (mid: string) => ({ activities: activities[mid] || [] }),
    getPlayerActivitiesMultiTier: async (mid: string) => ({ activities: activities[mid] || [] }),
  }) as unknown as ArchiveService;

  async function writeBand(root: string, band: number, select: string): Promise<void> {
    const dir = path.join(root, 'pw', `iid_band=${band}`);
    fs.mkdirSync(dir, { recursive: true });
    await db.all(`COPY (SELECT CAST(instance_id AS BIGINT) AS instance_id,
        CAST(membership_id AS BIGINT) AS membership_id, CAST(0 AS TINYINT) AS membership_type,
        CAST(period AS TIMESTAMP) AS period, CAST(activity_hash AS UINTEGER) AS activity_hash,
        CAST(mode AS SMALLINT) AS mode, CAST(${band} AS BIGINT) AS iid_band
        FROM (${select}) ORDER BY instance_id)
      TO ${lit(path.join(dir, 'pw.parquet'))} (FORMAT PARQUET)`);
  }

  function act(id: number | string, type: number, duration = 600, mode = 2): Act {
    return {
      instance_id: String(id),
      membership_type: type,
      duration_seconds: duration,
      period: '2015-01-01T00:00:00Z',
      mode,
      activity_hash: 1,
      game: 'D1',
    };
  }

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd1-speed-'));
    roots = [path.join(tmp, 'r1'), path.join(tmp, 'r2')];
    index = path.join(tmp, 'index');
    for (const r of roots) fs.mkdirSync(path.join(r, 'pw'), { recursive: true });
    db = await Database.create(':memory:');
    await db.all(`SET temp_directory=${lit(path.join(tmp, 'seed'))}`);

    const rows: string[] = [];
    const add = (id: number, members: Array<string | number>, period = '2015-02-01 10:00:00', mode = 2) => {
      for (const m of members) rows.push(`(${id}, ${m}, '${period}', 1, ${mode})`);
    };
    const x = accounts['D1 Xbox Splashbear'].id;
    const p = accounts['D1 PSN Puddlecubs'].id;
    const s = accounts.small.id;
    const bot = KNOWN_BOT_IDS[0];

    add(1_000_001, [x, 201, 202, 202]);
    add(1_000_002, [x, 201, 203], '2015-02-02 10:00:00');
    add(1_000_003, [x]); // solo
    add(1_000_004, [x, 204], '2015-02-03 10:00:00', 40); // social hub
    add(1_000_005, [x, bot, 205]); // bot
    add(1_000_006, [x, ...Array.from({ length: 19 }, (_, i) => 300 + i)], '2015-02-04 10:00:00', 4); // oversized raid
    add(1_000_007, [x, ...Array.from({ length: 23 }, (_, i) => 400 + i)], '2021-03-01 10:00:00', 4); // glitch window
    add(1_000_008, [501, 502]); // requested game where the owner is absent
    add(1_000_009, [p, 201, 206]);
    add(1_000_010, [p, 207], '2015-03-01 10:00:00');
    add(1_000_011, [s, 208]);
    add(1_000_000_000, [x, 209]); // boundary band, first root

    const byBand = new Map<number, string[]>();
    for (const r of rows) {
      const id = Number(r.slice(1, r.indexOf(',')));
      const band = Math.floor(id / 1_000_000);
      if (!byBand.has(band)) byBand.set(band, []);
      byBand.get(band)!.push(r);
    }
    for (const [band, list] of byBand) {
      await writeBand(roots[0], band,
        `SELECT * FROM (VALUES ${list.join(',')}) v(instance_id, membership_id, period, activity_hash, mode)`);
    }
    await writeBand(roots[1], 1000,
      `SELECT * FROM (VALUES (1000000001, ${x}, '2015-04-01 10:00:00', 1, 2),
                             (1000000001, 210, '2015-04-01 10:00:00', 1, 2),
                             (1000000002, ${p}, '2015-04-02 10:00:00', 1, 2),
                             (1000000002, 211, '2015-04-02 10:00:00', 1, 2))
       v(instance_id, membership_id, period, activity_hash, mode)`);

    // Large account: 23,716 games.
    const large = accounts.large.id;
    await writeBand(roots[1], 1500, `
      SELECT 1500000000 + i AS instance_id, CAST(${large} AS BIGINT) AS membership_id,
             TIMESTAMP '2016-01-01' + CAST(i AS INTEGER) * INTERVAL 1 MINUTE AS period, 1 AS activity_hash, 2 AS mode
      FROM range(23716) t(i)
      UNION ALL
      SELECT 1500000000 + i, CAST(1000 + (i % 300) AS BIGINT),
             TIMESTAMP '2016-01-01' + CAST(i AS INTEGER) * INTERVAL 1 MINUTE, 1, 2
      FROM range(23716) t(i)`);

    activities = {
      [x]: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => act(1_000_000 + n, 1, 100 * n, n === 4 ? 40 : 2))
        .concat([act(1_000_000_000, 1), act(1_000_000_001, 1), act(3_000_000_001, 1)]),
      [accounts['D1 PSN Splashbear'].id]: [act(6_000_000_001, 2)],
      [p]: [act(1_000_009, 2), act(1_000_010, 2, 300), act(1_000_000_002, 2)],
      // Give each partner a distinct total time so the 100-partner name fallback boundary has no ties.
      [large]: Array.from({ length: 23716 }, (_, i) => act(1_500_000_000 + i, 1, 60 + (i % 300))),
      [s]: [act(1_000_011, 2)],
    };

    fs.mkdirSync(path.join(tmp, 'names'));
    await db.all(`COPY (
      SELECT CAST(mid AS BIGINT) AS mid, name,
             TIMESTAMP '2014-01-01' AS first_seen, TIMESTAMP '2022-01-01' AS last_seen
      FROM (VALUES (201, 'Alpha'), (202, 'Bravo'), (208, 'Small Partner'), (1000, 'Large Partner')) v(mid, name)
    ) TO ${lit(path.join(tmp, 'names', 'b=00.parquet'))} (FORMAT PARQUET)`);
    // One bucket file: every id maps to bucket 0.
    await buildD1PartnerIndex({
      roots, indexRoot: index, filters: filters(), threads: 2, memoryLimit: '1GB', buckets: 4, chunkBands: 2,
    });
  });

  afterAll(async () => {
    for (const s of services) await s.close();
    if (db) await db.close();
    d1PlayedWithJobs.clear();
    d1PlayedWithJobs.setPersistDir('');
    if (!tmp) return;
    for (let attempt = 0; ; attempt++) {
      try {
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        break;
      } catch (e) {
        if (attempt >= 2) throw e;
        // DuckDB's Node binding releases some Windows file handles only after garbage collection.
        v8.setFlagsFromString('--expose-gc');
        const gc = vm.runInNewContext('gc') as (() => void) | undefined;
        gc?.();
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  });

  async function build(mid: string, pw: PlayedWithService, previous?: D1PlayedWithCached, rs = roots) {
    const job = fakeJob();
    const progress: Array<D1Job['progress']> = [];
    let current: D1Job['progress'] = null;
    Object.defineProperty(job, 'progress', {
      get: () => current,
      set: (v) => { current = v; progress.push(v); },
    });
    const result = await buildD1Summary({
      archive: archive(), pw, mid, rootsFp: d1RootsFingerprint(rs), caveat: 'note',
      job, signal: { aborted: false }, previous,
    });
    return { result, job, progress };
  }

  test.each(Object.keys(accounts) as Array<keyof typeof accounts>)(
    'indexed cold build matches the original scan: %s',
    async (label) => {
      const mid = accounts[label].id;
      const before = await build(mid, service(false));
      const after = await build(mid, service(true));
      expect(publicResult(after.result)).toEqual(publicResult(before.result));
      expect(after.result.accountKey).toBe(`D1|${accounts[label].type}|${mid}`);
      if (label !== 'D1 PSN Splashbear') {
        expect(after.result.totalPartners).toBeGreaterThan(0);
        expect(['index', 'mixed']).toContain(after.job.timings?.source);
      }
    }
  );

  test('cold build of a 23,716-game account reads the index and finishes under 30 seconds', async () => {
    const mid = accounts.large.id;
    const dir = path.join(tmp, 'cold-large');
    const store = new D1PlayedWithJobStore(dir);
    const key = d1AccountCacheKey(mid, d1RootsFingerprint(roots));
    expect(store.getCached(key)).toBeUndefined();
    const pw = service(true);
    const started = Date.now();
    const job = store.ensureJob(key, mid, (j, signal) => buildD1Summary({
      archive: archive(), pw, mid, rootsFp: d1RootsFingerprint(roots), caveat: 'note', job: j, signal,
    }));
    await job.promise;
    expect(job.error).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(30_000);
    expect(job.result?.games).toBe(23716);
    expect(job.result?.totalPartners).toBe(300);
    expect(job.timings?.source).toBe('index');
    store.clear();
  });

  test('records every build stage and reports scan progress', async () => {
    const mid = accounts['D1 Xbox Splashbear'].id;
    const { job, progress } = await build(mid, service(true));
    const t = job.timings!;
    for (const k of ['loadingGamesMs', 'queueWaitMs', 'bandPlanningMs', 'bandReadMs', 'collectMs',
      'aggregationMs', 'nameTableMs', 'nameFallbackMs', 'totalMs'] as const) {
      expect(typeof t[k]).toBe('number');
      expect(t[k]).toBeGreaterThanOrEqual(0);
    }
    expect(t.bands).toBeGreaterThan(0);
    expect(t.bandFiles).toBeGreaterThan(0);
    expect(t.rowsCollected).toBeGreaterThan(0);
    expect(t.nameFallbackLookups).toBeGreaterThan(0);
    expect(progress.some((p) => p?.stage === 'scanning' && (p.batchesTotal || 0) > 0)).toBe(true);
    expect(progress.some((p) => p?.stage === 'ranking')).toBe(true);
  });

  test('incremental refresh adds new games and rebuilds when a character is deleted', async () => {
    const mid = accounts['D1 PSN Puddlecubs'].id;
    const original = activities[mid];
    try {
      const pw = service(true);
      activities[mid] = original.slice(0, 1);
      const first = await build(mid, pw);
      activities[mid] = original;
      const spy = jest.spyOn(pw, 'getPartners');
      const second = await build(mid, pw, first.result);
      expect(second.job.timings?.buildMode).toBe('incremental');
      expect(spy.mock.calls[0][1].map((g) => g.instanceId)).toEqual(original.slice(1).map((g) => g.instance_id));
      const full = await build(mid, service(false));
      expect(publicResult(second.result)).toEqual(publicResult(full.result));

      const unchanged = await build(mid, pw, second.result);
      expect(unchanged.job.timings?.buildMode).toBe('unchanged');
      expect(publicResult(unchanged.result)).toEqual(publicResult(full.result));

      activities[mid] = original.slice(1);
      const deleted = await build(mid, pw, second.result);
      expect(deleted.job.timings?.buildMode).toBe('full');
      expect(publicResult(deleted.result)).toEqual(publicResult((await build(mid, service(false))).result));
    } finally {
      activities[mid] = original;
    }
  });

  test('adding a billion root keeps the stored summary and adds newly covered games', async () => {
    const mid = accounts['D1 PSN Puddlecubs'].id;
    const first = await build(mid, service(true, [roots[0]]), undefined, [roots[0]]);
    const second = await build(mid, service(true), first.result, roots);
    expect(second.job.timings?.buildMode).toBe('incremental');
    expect(publicResult(second.result)).toEqual(publicResult((await build(mid, service(false))).result));

    const dir = path.join(tmp, 'roots-store');
    const store = new D1PlayedWithJobStore(dir);
    const oldKey = d1AccountCacheKey(mid, roots[0]);
    await store.ensureJob(oldKey, mid, async () => first.result).promise;
    store.invalidateIfRootsChanged(d1RootsFingerprint(roots));
    const newKey = d1AccountCacheKey(mid, d1RootsFingerprint(roots));
    const kept = store.getCached(newKey);
    expect(kept?.games).toBe(first.result.games);
    expect(store.isStale(kept!, d1RootsFingerprint(roots))).toBe(true);
    expect(fs.existsSync(d1DiskCachePath(dir, mid, 2))).toBe(true);
    store.clear();
  });

  test('stored summaries are separate per platform and refresh after six hours without disappearing', async () => {
    const dir = path.join(tmp, 'platform-store');
    const store = new D1PlayedWithJobStore(dir);
    const mid = accounts.small.id;
    const { result } = await build(mid, service(true));
    const old = { ...result, builtAt: Date.now() - D1_PW_CACHE_MS - 1000, checkedAt: Date.now() - D1_PW_CACHE_MS - 1000 };
    const key = d1AccountCacheKey(mid, d1RootsFingerprint(roots));
    await store.ensureJob(key, mid, async () => old).promise;

    const reopened = new D1PlayedWithJobStore(dir);
    const stored = reopened.getCached(key);
    expect(stored).toBeDefined();
    expect(reopened.isStale(stored!, d1RootsFingerprint(roots))).toBe(true);
    expect(reopened.getCached(d1AccountCacheKey(mid, d1RootsFingerprint(roots), 1))).toBeUndefined();
    expect(reopened.getCached(d1AccountCacheKey(mid, d1RootsFingerprint(roots), 2))).toBeDefined();

    const memory = new D1PlayedWithJobStore('');
    const type1 = { ...result, account: { ...result.account, membershipType: 1, platform: 'Xbox' } };
    const type2 = { ...result, account: { ...result.account, membershipType: 2, platform: 'PSN' } };
    await memory.ensureJob(d1AccountCacheKey(mid, d1RootsFingerprint(roots), 1), mid, async () => type1).promise;
    await memory.ensureJob(d1AccountCacheKey(mid, d1RootsFingerprint(roots), 2), mid, async () => type2).promise;
    expect(memory.getCached(d1AccountCacheKey(mid, d1RootsFingerprint(roots), 1))?.account.membershipType).toBe(1);
    expect(memory.getCached(d1AccountCacheKey(mid, d1RootsFingerprint(roots), 2))?.account.membershipType).toBe(2);
    memory.clear();

    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const refresh = reopened.refreshJob(key, mid, async () => { await gate; return result; })!;
    expect(reopened.getCached(key)?.builtAt).toBe(old.builtAt);
    release();
    await refresh.promise;
    expect(reopened.getCached(key)?.builtAt).toBe(result.builtAt);
    store.clear();
    reopened.clear();
  });

  test('index build resumes from committed chunks and rebuilds corrupted chunks', async () => {
    const out = path.join(tmp, 'resume-index');
    let heartbeatSeen = false;
    await expect(buildD1PartnerIndex({
      roots, indexRoot: out, filters: filters(), threads: 2, buckets: 4, chunkBands: 2,
      afterCommit: (phase, id) => {
        if (phase === 'chunk' && id === 1) {
          heartbeatSeen = fs.existsSync(path.join(out, '_build', 'heartbeat.json'));
          throw new Error('simulated crash');
        }
      },
    })).rejects.toThrow('simulated crash');
    expect(heartbeatSeen).toBe(true);
    expect(readD1IndexManifest(out)).toBeNull();

    const progress = JSON.parse(fs.readFileSync(path.join(out, '_build', 'progress.json'), 'utf8'));
    const damaged = progress.chunks[0].files[0].path as string;
    fs.writeFileSync(path.join(out, damaged), 'corrupt');

    fs.writeFileSync(path.join(out, '_build', 'lock.json'), JSON.stringify({ pid: 999999, at: new Date().toISOString() }));
    const resumed = await buildD1PartnerIndex({
      roots, indexRoot: out, filters: filters(), threads: 2, buckets: 4, chunkBands: 2,
    });
    expect(resumed.reusedChunks).toBe(1);
    const m = readD1IndexManifest(out)!;
    expect(m).not.toBeNull();
    expect(resumed.rows).toBe(readD1IndexManifest(index)!.segments[Object.keys(readD1IndexManifest(index)!.segments)[0]].rows);
  });

  test('fresh-process chunks write the same partner records as one process', async () => {
    const childOut = path.join(tmp, 'child-index');
    const parentOut = path.join(tmp, 'parent-index');
    const child = await buildD1PartnerIndex({
      roots, indexRoot: childOut, filters: filters(), threads: 2, buckets: 4, chunkBands: 2,
    });
    const parent = await buildD1PartnerIndex({
      roots, indexRoot: parentOut, filters: filters(), threads: 2, buckets: 4, chunkBands: 2, chunkProcess: false,
    });
    expect(child.rows).toBe(parent.rows);
    const records = async (root: string) => {
      const manifest = readD1IndexManifest(root)!;
      const files = Object.values(manifest.segments).flatMap((s) => s.files.filter((f): f is string => !!f));
      const rows = await db.all(`
        SELECT CAST(owner_id AS VARCHAR) AS owner_id, CAST(instance_id AS VARCHAR) AS instance_id,
               CAST(period AS VARCHAR) AS period, CAST(partners AS VARCHAR) AS partners
        FROM read_parquet([${files.map((f) => lit(path.join(root, f))).join(',')}])
        ORDER BY owner_id, instance_id`);
      return rows;
    };
    expect(await records(childOut)).toEqual(await records(parentOut));
  });

  test('index extends incrementally when a new root is added', async () => {
    const out = path.join(tmp, 'extend-index');
    await buildD1PartnerIndex({ roots: [roots[0]], indexRoot: out, filters: filters(), threads: 2, buckets: 4 });
    const ext = await buildD1PartnerIndex({ roots, indexRoot: out, filters: filters(), threads: 2, buckets: 4 });
    expect(ext.changedBands).toBe(2);
    const cfg = { ...config(true), d1PartnerIndexRoot: out };
    const pw = new PlayedWithService(cfg);
    services.push(pw);
    const mid = accounts['D1 Xbox Splashbear'].id;
    const a = await pw.getPartners([mid], activities[mid].map((r) => ({
      instanceId: r.instance_id, durationSeconds: r.duration_seconds,
    })), 5000, undefined, 'D1', 'total');
    const b = await service(false).getPartners([mid], activities[mid].map((r) => ({
      instanceId: r.instance_id, durationSeconds: r.duration_seconds,
    })), 5000, undefined, 'D1', 'total');
    const strip = (r: typeof a) => r.partners.map(({ displayName, nameSource, ...rest }) => rest)
      .sort((u, v) => u.membershipId.localeCompare(v.membershipId));
    expect(strip(a)).toEqual(strip(b));
  });

  test('unfinished jobs are requeued after restart and exposed without account identifiers', async () => {
    const dir = path.join(tmp, 'recover-store');
    const mid = accounts.small.id;
    const fp = d1RootsFingerprint(roots);
    const key = d1AccountCacheKey(mid, fp);
    const first = new D1PlayedWithJobStore(dir);
    first.recover(fp, () => async () => { throw new Error('unused'); });
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { result } = await build(mid, service(true));
    const running = first.ensureJob(key, mid, async () => { await gate; return result; });
    await new Promise((r) => setTimeout(r, 10));
    const saved = fs.readFileSync(path.join(dir, 'd1-played-with-jobs', 'api.json'), 'utf8');
    expect(JSON.parse(saved).jobs[0].status).toBe('running');

    const second = new D1PlayedWithJobStore(dir);
    const recovered = second.recover(fp, () => async () => result);
    expect(recovered).toEqual({ requeued: 1, failed: 0 });
    await second.getJob(key)!.promise;
    expect(second.getCached(key)?.games).toBe(result.games);
    const status = JSON.stringify(second.publicStatus());
    expect(status).not.toContain(mid);
    expect(status).toContain('"status":"done"');

    // A job that keeps crashing the process is reported as failed instead of looping forever.
    fs.writeFileSync(path.join(dir, 'd1-played-with-jobs', 'api.json'), JSON.stringify({
      version: 1,
      jobs: [{ ...JSON.parse(saved).jobs[0], recoveries: 3 }],
    }));
    const third = new D1PlayedWithJobStore(dir);
    expect(third.recover(fp, () => async () => result)).toEqual({ requeued: 0, failed: 1 });
    expect(third.takeRecoveredFailure(mid)).toMatch(/repeated server restarts/);

    release();
    await running.promise;
    first.clear();
    second.clear();
    third.clear();
  });

  test('worker prebuilds seed accounts and refreshes them incrementally', async () => {
    const dir = path.join(tmp, 'worker-store');
    fs.mkdirSync(dir, { recursive: true });
    const mid = accounts['D1 PSN Puddlecubs'].id;
    fs.writeFileSync(path.join(dir, 'seeds.json'), JSON.stringify([['seed', mid, `2/${mid}`]]));
    const jobs = new D1PlayedWithJobStore(dir, 'worker');
    const worker = new D1SummaryWorker({ archive: archive(), pw: service(true), jobs, seedDir: dir });
    expect(await worker.runNext()).toBe(true);
    expect(await worker.runNext()).toBe(false);

    const api = new D1PlayedWithJobStore(dir);
    const key = d1AccountCacheKey(mid, d1RootsFingerprint(roots), 2);
    expect(api.getCached(key)?.account.membershipType).toBe(2);
    expect(api.getCached(d1AccountCacheKey(mid, d1RootsFingerprint(roots), 1))).toBeUndefined();

    const original = activities[mid];
    try {
      activities[mid] = original.concat([act(1_000_001, 2)]);
      expect(await worker.runNext(Date.now() + D1_PW_CACHE_MS + 1000)).toBe(true);
      expect(jobs.getJob(key)?.timings?.buildMode).toBe('incremental');
      expect(api.getCached(key)?.games).toBe(original.length + 1);
    } finally {
      activities[mid] = original;
      jobs.clear();
      api.clear();
    }
  });

  test('route serves a stale stored summary while refreshing and exposes anonymous job status', async () => {
    const dir = path.join(tmp, 'route-store');
    d1PlayedWithJobs.clear();
    d1PlayedWithJobs.setPersistDir(dir);
    const mid = accounts.small.id;
    const pw = service(true);
    const { result } = await build(mid, pw);
    const fp = d1RootsFingerprint(roots);
    const key = d1AccountCacheKey(mid, fp);
    const oldTime = Date.now() - D1_PW_CACHE_MS - 1000;
    await d1PlayedWithJobs.ensureJob(key, mid, async () => ({ ...result, builtAt: oldTime, checkedAt: oldTime })).promise;

    const app = express();
    app.use(express.json());
    app.use('/played-with', createPlayedWithRouter(archive(), pw));
    const srv = app.listen(0);
    try {
      const port = (srv.address() as AddressInfo).port;
      const info = jest.spyOn(logger, 'info');
      const r = await fetch(`http://127.0.0.1:${port}/played-with/stats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ membershipIds: [mid], game: 'D1' }),
      });
      const body = await r.json() as { pending: boolean; partners: unknown[]; accounts: Array<{ refreshing?: boolean }> };
      expect(r.status).toBe(200);
      expect(body.pending).toBe(false);
      expect(body.partners.length).toBe(result.partners.length);
      expect(body.accounts[0].refreshing).toBe(true);
      await d1PlayedWithJobs.getJob(key)?.promise;
      expect(info.mock.calls.some((c) => c[0] === 'D1 Played With stages')).toBe(true);
      info.mockRestore();

      const status = await fetch(`http://127.0.0.1:${port}/played-with/d1-jobs`);
      const text = await status.text();
      expect(status.status).toBe(200);
      expect(text).toContain('"game":"D1"');
      expect(text).not.toContain(mid);
    } finally {
      srv.closeAllConnections();
      srv.close();
      d1PlayedWithJobs.clear();
      d1PlayedWithJobs.setPersistDir('');
    }
  });

  test('a type-1 D1 request never reads a type-2 summary for the same membership id', async () => {
    const { writeD1Summary } = await import('../services/d1-played-with-jobs');
    const dir = path.join(tmp, 'platform-route-store');
    d1PlayedWithJobs.clear();
    d1PlayedWithJobs.setPersistDir(dir);
    const mid = accounts.small.id; // stored activities are type 2
    const pw = service(true);
    const { result } = await build(mid, pw);
    const fp = d1RootsFingerprint(roots);
    const type2: D1PlayedWithCached = {
      ...result,
      partners: result.partners.map((p) => ({ ...p, displayName: 'Type 2 partner' })),
    };
    writeD1Summary(dir, type2);

    const app = express();
    app.use(express.json());
    app.use('/played-with', createPlayedWithRouter(archive(), pw));
    const srv = app.listen(0);
    const errors = jest.spyOn(logger, 'error');
    const info = jest.spyOn(logger, 'info');
    const warns = jest.spyOn(logger, 'warn');
    try {
      const port = (srv.address() as AddressInfo).port;
      const request = async (type: number) => {
        const r = await fetch(`http://127.0.0.1:${port}/played-with/stats`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ membershipIds: [mid], game: 'D1', membershipTypes: { [mid]: type } }),
        });
        return await r.json() as {
          partners: Array<{ displayName: string }>;
          accounts: Array<{ membershipType: number | null; status: string }>;
        };
      };

      const from2 = await request(2);
      expect(from2.partners.map((p) => p.displayName)).toEqual(['Type 2 partner']);

      const from1 = await request(1);
      expect(from1.partners).toEqual([]);
      expect(from1.accounts[0].status).toBe('error');
      expect(d1PlayedWithJobs.getCached(d1AccountCacheKey(mid, fp, 1))).toBeUndefined();

      const type1: D1PlayedWithCached = {
        ...result,
        account: { ...result.account, membershipType: 1, platform: 'Xbox' },
        partners: result.partners.map((p) => ({ ...p, displayName: 'Type 1 partner' })),
      };
      writeD1Summary(dir, type1);
      expect((await request(1)).partners.map((p) => p.displayName)).toEqual(['Type 1 partner']);
      expect((await request(2)).partners.map((p) => p.displayName)).toEqual(['Type 2 partner']);

      const failure = errors.mock.calls.find((c) => c[0] === 'D1 Played With job failed');
      expect(failure).toBeDefined();
      expect(failure?.[1]).toMatchObject({ game: 'D1', error: expect.any(String) });
      expect(failure?.[1]).not.toHaveProperty('key');

      await d1PlayedWithJobs.refreshJob(d1AccountCacheKey(mid, fp, 2), mid, async (j) => {
        const built = await build(mid, pw);
        j.timings = built.job.timings;
        return built.result;
      })?.promise;
      const timing = info.mock.calls.find((c) => c[0] === 'D1 Played With stages');
      expect(timing).toBeDefined();
      expect(timing?.[1]).toMatchObject({ game: 'D1', games: result.games });
      expect(timing?.[1]).not.toHaveProperty('membershipId');
      expect(timing?.[1]).not.toHaveProperty('membershipType');
      const logged = JSON.stringify([...errors.mock.calls, ...info.mock.calls, ...warns.mock.calls]);
      expect(logged).not.toContain(mid);
      expect(logged).not.toContain(d1AccountCacheKey(mid, fp, 1));
      expect(logged).not.toContain(d1AccountCacheKey(mid, fp, 2));
      expect(logged).not.toContain(`D1-1-${mid}`);
      expect(logged).not.toContain(`D1-2-${mid}`);
    } finally {
      errors.mockRestore();
      info.mockRestore();
      warns.mockRestore();
      srv.closeAllConnections();
      srv.close();
      d1PlayedWithJobs.clear();
      d1PlayedWithJobs.setPersistDir('');
    }
  });

  test('tied D1 partners are ordered by first played and then membership id', async () => {
    const x = accounts['D1 Xbox Splashbear'].id;
    const instances = [1_000_001, 1_000_002].map((id) => ({
      instanceId: String(id), durationSeconds: 600, period: '2015-02-01T00:00:00Z', sourceMembershipId: x,
    }));
    // 202 and 203 tie on activities and time; 202 was first played earlier.
    for (const indexed of [false, true]) {
      const pw = service(indexed);
      const full = await pw.getPartners([x], instances, 5000, undefined, 'D1', 'total');
      expect(full.partners.map((p) => p.membershipId)).toEqual(['201', '202', '203']);
      const cut = await pw.getPartners([x], instances, 2, undefined, 'D1', 'total');
      expect(cut.partners.map((p) => p.membershipId)).toEqual(['201', '202']);
    }

    // Same first-played date: membership id decides.
    const same = [{ instanceId: '1000008', durationSeconds: 600, period: '2015-02-01T00:00:00Z', sourceMembershipId: x }];
    for (const indexed of [false, true]) {
      const r = await service(indexed).getPartners([x], same, 1, undefined, 'D1', 'total');
      expect(r.partners.map((p) => p.membershipId)).toEqual(['501']);
    }

    const { compareD1PartnerTies } = await import('../services/d1-played-with-builder');
    const tied = [
      { id: '503', first: null },
      { id: '502', first: '2015-02-01T00:00:00Z' },
      { id: '501', first: '2015-02-01T00:00:00Z' },
      { id: '504', first: '2015-01-01T00:00:00Z' },
    ];
    expect([...tied].sort((a, b) => compareD1PartnerTies(a.first, a.id, b.first, b.id)).map((p) => p.id))
      .toEqual(['504', '501', '502', '503']);
    // Numeric id order, not string order: "9" comes before "10".
    expect(compareD1PartnerTies('2015-02-01T00:00:00Z', '9', '2015-02-01T00:00:00Z', '10')).toBeLessThan(0);
    const cutoff = Array.from({ length: 6 }, (_, i) => ({
      id: String(10 + i),
      n: 1,
      t: 60,
      first: i < 3 ? '2015-01-01T00:00:00Z' : '2015-02-01T00:00:00Z',
    }));
    const kept = [...cutoff]
      .sort((a, b) => b.n - a.n || b.t - a.t || compareD1PartnerTies(a.first, a.id, b.first, b.id))
      .slice(0, 4)
      .map((p) => p.id);
    expect(kept).toEqual(['10', '11', '12', '13']);

    // Incremental refresh uses the same ordering as a full build.
    const original = activities[x];
    try {
      activities[x] = [act(1_000_002, 1)];
      const pw = service(true);
      const first = await build(x, pw);
      activities[x] = [act(1_000_002, 1), act(1_000_001, 1)];
      const next = await build(x, pw, first.result);
      expect(next.job.timings?.buildMode).toBe('incremental');
      const full = await build(x, pw);
      expect(next.result.partners.map((p) => p.membershipId)).toEqual(full.result.partners.map((p) => p.membershipId));
      expect(next.result.partners.map((p) => p.membershipId)).toEqual(['201', '202', '203']);
    } finally {
      activities[x] = original;
    }
  });

  test('name resolver never uses a D2 report for a D1 partner', async () => {
    const calls: string[] = [];
    const arch = {
      getActivitiesByInstanceId: async (iid: string, game?: 'D1' | 'D2') => {
        calls.push(`${game}|${iid}`);
        return [{ membership_id: '201', display_name: game === 'D1' ? 'Destiny One' : 'Destiny Two' }];
      },
    };
    const overrides = {
      exists: (_id: string, game: 'D1' | 'D2') => game === 'D2',
      get: () => ({ Response: { entries: [{ player: { destinyUserInfo: { membershipId: '201', displayName: 'Override D2' } } }] } }),
    };
    const r = createPlayedWithNameResolvers(arch, overrides);
    expect(await r.resolveName('123', '201', 'D1')).toBe('Destiny One');
    expect(await r.resolveName('123', '201')).toBe('Override D2');
    expect(await r.resolveD1Names([{ instanceId: '123', membershipId: '201' }])).toEqual(['Destiny One']);
    expect(calls).toEqual(['D1|123', 'D1|123']);
  });

  test('batched D1 names match the exact game and partner across activity buckets', async () => {
    const { ArchiveService } = await import('../services/archive.service');
    const nameRoot = path.join(tmp, 'name-archive');
    const rows: Array<[number, number, string]> = [
      [101, 201, 'First D1 name'],
      [102, 201, 'Later D1 name'],
      [103, 201, ''],
      [101, 202, 'Other partner'],
      [1_000_000_001, 201, 'Second root name'],
    ];
    for (let i = 0; i < 30; i++) rows.push([200 + i, 300 + i, `Partner ${i}`]);
    const values = rows.map(([i, m, n]) => `(${i}, ${m}, ${lit(n)})`).join(',');
    const bucketRows = await db.all(`SELECT CAST(m AS VARCHAR) AS m,
        CAST(hash(CAST(m AS VARCHAR)) % 256 AS INTEGER) AS b
        FROM (VALUES ${[...new Set(rows.map((r) => `(${r[1]})`))].join(',')}) v(m)`);
    const buckets = bucketRows.map((b) => ({ m: String(b['m']), b: Number(b['b']) }));
    for (const ri of [0, 1]) {
      const rootRows = rows.filter((r) => (ri === 0 ? r[0] < 1_000_000_000 : r[0] >= 1_000_000_000));
      const rootBuckets = new Set(
        buckets.filter((b: { m: string }) => rootRows.some((r) => String(r[1]) === String(b.m)))
          .map((b: { b: number }) => Number(b.b))
      );
      for (const b of rootBuckets) {
        const dir = path.join(nameRoot, `r${ri}`, 'act', `mid_bucket=${b}`);
        fs.mkdirSync(dir, { recursive: true });
        await db.all(`COPY (
          SELECT CAST(i AS BIGINT) AS instance_id, CAST(m AS BIGINT) AS membership_id, n AS display_name
          FROM (VALUES ${values}) v(i, m, n)
          WHERE hash(CAST(m AS VARCHAR)) % 256 = ${b}
            AND ${ri === 0 ? 'i < 1000000000' : 'i >= 1000000000'}
        ) TO ${lit(path.join(dir, 'instances.parquet'))} (FORMAT PARQUET)`);
      }
    }
    const arch = Object.assign(Object.create(ArchiveService.prototype), {
      isAvailable: () => true,
      db,
      pwActDb: null,
      dbAll: (sql: string) => db.all(sql),
      d1NameSchemaCache: new Map(),
      leanActivitiesPath: '',
      d1IndexRoots: [path.join(nameRoot, 'r0'), path.join(nameRoot, 'r1')],
      enableD1InstanceArchive: true,
      bucketHashType: 'VARCHAR',
    }) as ArchiveService;
    const requests = [
      { instanceId: '101', membershipId: '201' },
      { instanceId: '102', membershipId: '201' },
      { instanceId: '103', membershipId: '201' },
      { instanceId: '102', membershipId: '202' },
      { instanceId: '1000000001', membershipId: '201' },
      { instanceId: '7000000001', membershipId: '201' },
      ...Array.from({ length: 30 }, (_, i) => ({ instanceId: String(200 + i), membershipId: String(300 + i) })),
    ];
    expect(await arch.getD1PartnerNames(requests)).toEqual([
      'First D1 name', 'Later D1 name', null, null, 'Second root name', null,
      ...Array.from({ length: 30 }, (_, i) => `Partner ${i}`),
    ]);
  });

  test('D1 builds retry transient Bungie errors and keep cached character lists', async () => {
    const { newD1BuildTiming, withD1Timing } = await import('../utils/d1-played-with-timing');
    let calls = 0;
    const chars = new D1CharacterStatusService({
      apiKey: 'test-key',
      cachePath: path.join(tmp, 'chars.json'),
      retryDelayMs: 1,
      fetchFn: async () => {
        calls++;
        if (calls === 1) return { ok: false, status: 429, json: async () => ({}) };
        if (calls === 2) return { ok: false, status: 503, json: async () => ({}) };
        if (calls === 3) throw new Error('fetch failed');
        return {
          ok: true, status: 200,
          json: async () => ({ ErrorCode: 1, Response: { data: { characters: [{ characterId: '77' }] } } }),
        };
      },
    });
    const ids = await withD1Timing(newD1BuildTiming(), () => chars.getCurrentCharacterIds('123', 1));
    expect([...(ids || [])]).toEqual(['77']);
    expect(calls).toBe(4);
    await chars.getCurrentCharacterIds('123', 1);
    expect(calls).toBe(4);

    let notRetried = 0;
    const denied = new D1CharacterStatusService({
      apiKey: 'test-key',
      cachePath: '',
      retryDelayMs: 1,
      fetchFn: async () => { notRetried++; return { ok: false, status: 403, json: async () => ({}) }; },
    });
    await withD1Timing(newD1BuildTiming(), () => denied.getCurrentCharacterIds('124', 1));
    expect(notRetried).toBe(1);
  });
});
