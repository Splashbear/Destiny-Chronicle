/**
 * Negative cache and miss-burst behavior for single-game instance lookup.
 */
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import express from 'express';
import request from 'supertest';
import { ArchiveService } from '../services/archive.service';
import { CONTROLLED_SQL, controlledQuery, deferred, lookupClock, until } from './helpers/lookup-clock';

const D2_ARCHIVED = '17309999998';
const COLLIDE_ID = '500000123';
const MISSING_ID = '17399999999';
const SLOW_SQL = CONTROLLED_SQL;

describe('instance miss cache and health under miss timeouts', () => {
  let tmp: string;
  let leanPath: string;
  let svc: ArchiveService;
  const internals = () => svc as unknown as {
    instanceLookupTimeoutMs: number;
    instanceMissCache: Map<string, number>;
    instanceMissCacheTtlMs: number;
    queryInstanceFromLeanFile: (...args: unknown[]) => Promise<unknown>;
    instanceDbAll: (sql: string) => Promise<unknown>;
    instanceDb: { all: (...args: unknown[]) => Promise<unknown> } | null;
    instanceAbandonWaitMs: number;
  };

  beforeAll(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pgcr-miss-'));
    leanPath = path.join(tmp, 'lean.parquet');
    const { Database } = await import('../utils/duckdb');
    const seed = await Database.create(':memory:');
    const q = (p: string) => p.replace(/\\/g, '/');
    await seed.all(`CREATE TABLE lean (
      instance_id BIGINT, period TIMESTAMP, activity_hash UINTEGER, director_activity_hash UINTEGER,
      mode SMALLINT, membership_id BIGINT, membership_type TINYINT, display_name VARCHAR,
      character_id BIGINT, completed BOOLEAN, deaths INTEGER, kills INTEGER, assists INTEGER,
      duration_seconds INTEGER, standing INTEGER, starting_phase_index INTEGER, fireteam_id VARCHAR,
      is_private BOOLEAN, dump_id VARCHAR, game VARCHAR, mid_bucket BIGINT)`);
    await seed.all(`INSERT INTO lean VALUES
      (${D2_ARCHIVED}, '2025-03-16 21:43:05', 1, 1, 4, 7001, 2, 'ArchivedA', 2305843009400000001, true, 1, 2, 3, 600, 0, 0, '', false, '', 'D2', 115),
      (${D2_ARCHIVED}, '2025-03-16 21:43:05', 1, 1, 4, 7002, 2, 'ArchivedB', 2305843009400000004, true, 1, 2, 3, 600, 0, 0, '', false, '', 'D2', 115),
      (${COLLIDE_ID}, '2025-03-16 21:43:05', 1, 1, 4, 2001, 2, 'LegacyA', 2305843009400000002, true, 1, 2, 3, 600, 0, 0, '', false, '', 'D1', 115),
      (${COLLIDE_ID}, '2025-03-16 21:43:05', 1, 1, 4, 2002, 2, 'LegacyB', 2305843009400000005, true, 1, 2, 3, 600, 0, 0, '', false, '', 'D1', 115),
      (${COLLIDE_ID}, '2025-03-16 21:43:05', 1, 1, 4, 9001, 2, 'ModernA', 2305843009400000003, true, 1, 2, 3, 600, 0, 0, '', false, '', 'D2', 115),
      (${COLLIDE_ID}, '2025-03-16 21:43:05', 1, 1, 4, 9002, 2, 'ModernB', 2305843009400000006, true, 1, 2, 3, 600, 0, 0, '', false, '', 'D2', 115)`);
    await seed.all(`COPY lean TO '${q(leanPath)}' (FORMAT PARQUET)`);
    await seed.close();
  });

  afterAll(async () => {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  });

  beforeEach(async () => {
    svc = new ArchiveService(leanPath, '', '', '', '');
    await svc.initialize();
    internals().instanceLookupTimeoutMs = 10_000;
  });

  let cleanup: Array<() => void> = [];
  function control() {
    const query = controlledQuery(svc);
    const clock = lookupClock();
    cleanup.push(() => {
      query.releaseAll();
      clock.restore();
      query.restore();
    });
    return { query, clock };
  }

  afterEach(async () => {
    for (const fn of cleanup.splice(0)) fn();
    await until(() => (svc as unknown as { abandonedInstanceQueries: number }).abandonedInstanceQueries === 0);
    jest.restoreAllMocks();
  });

  it('caches a completed miss by game and instance id, and does not hide a later archive row', async () => {
    expect(await svc.getActivitiesByInstanceId(MISSING_ID, 'D2')).toEqual([]);
    expect(internals().instanceMissCache.has(`D2|${MISSING_ID}`)).toBe(true);
    expect(internals().instanceMissCache.has(`D1|${MISSING_ID}`)).toBe(false);

    const spy = jest.spyOn(internals(), 'queryInstanceFromLeanFile');
    expect(await svc.getActivitiesByInstanceId(MISSING_ID, 'D2')).toEqual([]);
    expect(spy).not.toHaveBeenCalled();

    expect(await svc.getActivitiesByInstanceId(COLLIDE_ID, 'D1')).toHaveLength(2);
    expect(await svc.getActivitiesByInstanceId(COLLIDE_ID, 'D2')).toHaveLength(2);

    svc.clearInstanceMissCache();
    const after = jest.spyOn(internals(), 'queryInstanceFromLeanFile');
    expect(await svc.getActivitiesByInstanceId(MISSING_ID, 'D2')).toEqual([]);
    expect(after).toHaveBeenCalled();
    expect(await svc.getActivitiesByInstanceId(D2_ARCHIVED, 'D2')).toHaveLength(2);
  });

  it('does not let a D2 miss hide the same instance id on D1', async () => {
    expect(await svc.getActivitiesByInstanceId(MISSING_ID, 'D2')).toEqual([]);
    expect(internals().instanceMissCache.has(`D2|${MISSING_ID}`)).toBe(true);
    const d1 = await svc.getActivitiesByInstanceId(MISSING_ID, 'D1');
    expect(d1).toEqual([]);
    expect(internals().instanceMissCache.has(`D1|${MISSING_ID}`)).toBe(true);
  });

  it('expires a cached miss and does not cache a timeout as a real miss', async () => {
    const { query, clock } = control();
    internals().instanceMissCacheTtlMs = 20;
    expect(await svc.getActivitiesByInstanceId(MISSING_ID, 'D2')).toEqual([]);
    await clock.advance(30);
    const spy = jest.spyOn(internals(), 'queryInstanceFromLeanFile');
    expect(await svc.getActivitiesByInstanceId(MISSING_ID, 'D2')).toEqual([]);
    expect(spy).toHaveBeenCalled();

    internals().instanceLookupTimeoutMs = 200;
    const original = internals().queryInstanceFromLeanFile.bind(svc);
    jest.spyOn(internals(), 'queryInstanceFromLeanFile').mockImplementation(async (...args: unknown[]) => {
      await internals().instanceDbAll(SLOW_SQL);
      return original(...args);
    });
    const lookup = svc.getActivitiesByInstanceId(D2_ARCHIVED, 'D2');
    await query.started;
    await clock.advance(200);
    expect(await lookup).toEqual([]);
    expect(internals().instanceMissCache.has('D2|' + D2_ARCHIVED)).toBe(false);
    query.releaseAll();
  });

  it('keeps /health responsive while miss lookups are timing out', async () => {
    const { readMemoryHealth, setMemoryHealthSampleForTest } = await import('../usage/memory-health');
    setMemoryHealthSampleForTest({ privateMb: 100, commitUsedMb: 1000, commitLimitMb: 8000, commitFreeMb: 7000 });
    internals().instanceLookupTimeoutMs = 250;
    const { query, clock } = control();
    const original = internals().queryInstanceFromLeanFile.bind(svc);
    jest.spyOn(internals(), 'queryInstanceFromLeanFile').mockImplementation(async () => {
      await internals().instanceDbAll(SLOW_SQL);
      return original(MISSING_ID, 'D2');
    });
    const app = express();
    app.get('/health', (_req, res) => {
      const memory = readMemoryHealth();
      res.json({ status: 'ok', ...memory });
    });
    let finished = 0;
    const burst = Promise.all(
      Array.from({ length: 6 }, (_, i) => svc.getActivitiesByInstanceId(String(17390000000 + i), 'D2')
        .then((rows) => { finished++; return rows; }))
    );
    await query.started;
    const health = await request(app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');
    expect(health.body.memory_rss_mb).toBeGreaterThan(0);
    // Health responded while the scan was still blocked and before any lookup deadline.
    expect(finished).toBe(0);
    expect(query.active).toBe(1);
    await clock.advance(250);
    expect(await burst).toEqual([[], [], [], [], [], []]);
    query.releaseAll();
  });

  it('does not start a second scan while a timed-out scan is still running', async () => {
    internals().instanceLookupTimeoutMs = 200;
    const { query, clock } = control();
    const original = internals().queryInstanceFromLeanFile.bind(svc);
    jest.spyOn(internals(), 'queryInstanceFromLeanFile').mockImplementation(async (...args: unknown[]) => {
      await internals().instanceDbAll(SLOW_SQL);
      return original(...args);
    });
    const first = svc.getActivitiesByInstanceId('17390000001', 'D2');
    await query.started;
    const second = svc.getActivitiesByInstanceId('17390000002', 'D2');
    await clock.advance(200);
    expect(await first).toEqual([]);
    expect(await second).toEqual([]);
    await clock.advance((svc as any).instanceCancelGraceMs);
    expect(query.starts).toBe(1);
    expect(query.maxActive).toBe(1);
    query.releaseAll();
    await until(() => query.active === 0);
  });

  it('returns archive rows after an abandoned query that never settles passes the wait deadline', async () => {
    internals().instanceLookupTimeoutMs = 150;
    internals().instanceAbandonWaitMs = 200;
    const { query, clock } = control();
    const original = internals().queryInstanceFromLeanFile.bind(svc);
    let hungOnce = true;
    jest.spyOn(internals(), 'queryInstanceFromLeanFile').mockImplementation(async (...args: unknown[]) => {
      if (hungOnce) {
        hungOnce = false;
        await internals().instanceDbAll(SLOW_SQL);
      }
      return original(...args);
    });

    const dbBefore = internals().instanceDb;
    const first = svc.getActivitiesByInstanceId(D2_ARCHIVED, 'D2');
    await query.started;
    await clock.advance(150);
    expect(await first).toEqual([]);
    await clock.advance((svc as any).instanceCancelGraceMs);
    await until(() => internals().instanceDb !== dbBefore && !(svc as any).instanceDbReset);
    internals().instanceLookupTimeoutMs = 10_000;
    const second = svc.getActivitiesByInstanceId(D2_ARCHIVED, 'D2');
    await clock.flush();
    await clock.advance(210);
    expect(await second).toHaveLength(2);
    // The old query never had to settle for the replacement database to answer.
    expect(query.active).toBe(1);
    query.releaseAll();
  });

  it('does not cache a timeout, and does cache a completed miss', async () => {
    internals().instanceLookupTimeoutMs = 200;
    const { query, clock } = control();
    const original = internals().queryInstanceFromLeanFile.bind(svc);
    const spy = jest.spyOn(internals(), 'queryInstanceFromLeanFile').mockImplementation(async (...args: unknown[]) => {
      await internals().instanceDbAll(SLOW_SQL);
      return original(...args);
    });
    const lookup = svc.getActivitiesByInstanceId(D2_ARCHIVED, 'D2');
    await query.started;
    await clock.advance(200);
    expect(await lookup).toEqual([]);
    expect(internals().instanceMissCache.has('D2|' + D2_ARCHIVED)).toBe(false);

    spy.mockRestore();
    query.releaseAll();
    await until(() => query.active === 0);
    internals().instanceLookupTimeoutMs = 10_000;
    expect(await svc.getActivitiesByInstanceId(MISSING_ID, 'D2')).toEqual([]);
    expect(internals().instanceMissCache.has('D2|' + MISSING_ID)).toBe(true);
  });

  it('writes a debug timing breakdown that contains no membership ids', async () => {
    const { logger } = await import('../utils/logger');
    logger.setLevel('debug');
    const debug = jest.spyOn(logger, 'debug').mockImplementation(() => undefined);
    try {
      const rows = await svc.getActivitiesByInstanceId(D2_ARCHIVED, 'D2');
      expect(rows).toHaveLength(2);
      const timingCall = debug.mock.calls.find((call) => call[0] === 'Archive instance lookup timing');
      expect(timingCall).toBeDefined();
      const payload = JSON.stringify(timingCall?.[1] ?? {});
      expect(payload).not.toMatch(/membership/i);
      expect(payload).not.toContain('7001');
      expect(payload).not.toContain('7002');
      expect(payload).not.toContain('ArchivedA');
      expect(JSON.parse(payload).rowCount).toBe(2);
      const timing = JSON.parse(payload) as { instanceId: string; rowCount: number; steps: Array<{ step: string }> };
      expect(timing.instanceId).toBe(D2_ARCHIVED);
      expect(timing.rowCount).toBe(2);
      expect(timing.steps.some((step) => step.step === 'leanQuery')).toBe(true);
    } finally {
      debug.mockRestore();
      logger.setLevel('info');
    }
  });

  it('logs each concurrent lookup with its own instance id and row count', async () => {
    const { logger } = await import('../utils/logger');
    logger.setLevel('debug');
    const debug = jest.spyOn(logger, 'debug').mockImplementation(() => undefined);
    const original = internals().queryInstanceFromLeanFile.bind(svc);
    const missingDone = deferred();
    jest.spyOn(internals(), 'queryInstanceFromLeanFile').mockImplementation(async (...args: unknown[]) => {
      if (args[0] === D2_ARCHIVED) await missingDone.promise;
      return original(...args);
    });
    try {
      const archivedPromise = svc.getActivitiesByInstanceId(D2_ARCHIVED, 'D2');
      const missing = await svc.getActivitiesByInstanceId(MISSING_ID, 'D2');
      missingDone.resolve();
      const archived = await archivedPromise;
      expect(archived).toHaveLength(2);
      expect(missing).toEqual([]);
      const logged = debug.mock.calls
        .filter((call) => call[0] === 'Archive instance lookup timing')
        .map((call) => call[1] as { instanceId: string; rowCount: number; steps: Array<{ step: string }> });
      expect(logged).toHaveLength(2);
      const archivedTiming = logged.find((timing) => timing.instanceId === D2_ARCHIVED);
      const missingTiming = logged.find((timing) => timing.instanceId === MISSING_ID);
      expect(archivedTiming?.rowCount).toBe(2);
      expect(missingTiming?.rowCount).toBe(0);
      expect(archivedTiming?.steps.some((step) => step.step === 'leanQuery')).toBe(true);
      expect(missingTiming?.steps.some((step) => step.step === 'leanQuery')).toBe(true);
      expect(archivedTiming?.steps).not.toBe(missingTiming?.steps);
    } finally {
      debug.mockRestore();
      logger.setLevel('info');
    }
  });

  it('logs the unfinished step when a lookup times out', async () => {
    const { logger } = await import('../utils/logger');
    logger.setLevel('debug');
    const debug = jest.spyOn(logger, 'debug').mockImplementation(() => undefined);
    internals().instanceLookupTimeoutMs = 200;
    const db = internals().instanceDb!;
    const originalAll = db.all.bind(db);
    const clock = lookupClock();
    const started = deferred();
    const release = deferred();
    db.all = async (...args: unknown[]) => {
      const sql = String(args[0] ?? '');
      if (!sql.startsWith('DESCRIBE') && sql.includes('SELECT') && sql.includes('read_parquet')) {
        started.resolve();
        await release.promise;
      }
      return originalAll(...args);
    };
    cleanup.push(() => {
      release.resolve();
      clock.restore();
    });
    try {
      const lookup = svc.getActivitiesByInstanceId(D2_ARCHIVED, 'D2');
      await started.promise;
      await clock.advance(200);
      expect(await lookup).toEqual([]);
      const timingCall = debug.mock.calls.find((call) => call[0] === 'Archive instance lookup timing');
      expect(timingCall).toBeDefined();
      const timing = timingCall?.[1] as {
        instanceId: string;
        timedOut: boolean;
        rowCount: number;
        steps: Array<{ step: string; ms: number; unfinished?: boolean }>;
      };
      expect(timing.instanceId).toBe(D2_ARCHIVED);
      expect(timing.timedOut).toBe(true);
      expect(timing.rowCount).toBe(0);
      const unfinished = timing.steps.find((step) => step.unfinished);
      expect(unfinished?.step).toBe('leanQuery');
      expect(unfinished?.ms).toBeGreaterThan(0);
      expect(JSON.stringify(timing)).not.toMatch(/membership/i);
    } finally {
      release.resolve();
      clock.restore();
      debug.mockRestore();
      logger.setLevel('info');
    }
  });
});
