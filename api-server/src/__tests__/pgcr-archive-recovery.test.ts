/**
 * Single-game PGCR archive lookup: recovery after a timeout, clean re-init, native instance_id
 * predicate, game-scoped coalescing, and the GET /pgcr/:instanceId archive-vs-Bungie contract.
 *
 * Uses a real (temp) lean parquet and the real ArchiveService.initialize(); only the slow query and
 * Bungie are simulated.
 */
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import express, { Express } from 'express';
import request from 'supertest';
import { CONTROLLED_SQL, controlledQuery, deferred, lookupClock, until } from './helpers/lookup-clock';
import { ArchiveService, instanceIdPredicate } from '../services/archive.service';
import { WatermarkService } from '../services/watermark.service';
import { createDcPgcrRouter } from '../routes/dc-pgcr.routes';
import type { BungieApiService } from '../services/bungie-api.service';

const BUCKET = 115;
/** Covered by the test watermark, archived (D2 raid, two players). */
const D2_ARCHIVED = '17309999998';
/** Exists as both a D1 and a D2 game in the archive (ids overlap across games). */
const COLLIDE_ID = '500000123';
/** In no archive file. */
const MISSING_ID = '17399999999';
const MID = { d2a: '7001', d2b: '7002', d1a: '2001', d1b: '2002', x1: '9001', x2: '9002' };
/** A query held by the test until it is explicitly released. */
const SLOW_SQL = CONTROLLED_SQL;

const waitFor = (predicate: () => boolean): Promise<void> => until(predicate);

describe('pgcr archive instance lookup recovery', () => {
  let tmp: string;
  let leanPath: string;
  let svc: ArchiveService;
  const internals = () => svc as any;

  beforeAll(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pgcr-recovery-'));
    leanPath = path.join(tmp, 'lean.parquet');
    const { Database } = await import('../utils/duckdb');
    const seed = await Database.create(':memory:');
    const q = (p: string) => p.replace(/\\/g, '/');
    const row = (iid: string, mid: string, game: 'D1' | 'D2', name: string, ch: number) =>
      `(${iid}, '2025-03-16 21:43:05', 1, 1, 4, ${mid}, 2, '${name}', ${2305843009400000000n + BigInt(ch)}, true, 1, 2, 3, 600, 0, 0, '', false, '', '${game}', ${BUCKET})`;
    await seed.all(`CREATE TABLE lean (
      instance_id BIGINT, period TIMESTAMP, activity_hash UINTEGER, director_activity_hash UINTEGER,
      mode SMALLINT, membership_id BIGINT, membership_type TINYINT, display_name VARCHAR,
      character_id BIGINT, completed BOOLEAN, deaths INTEGER, kills INTEGER, assists INTEGER,
      duration_seconds INTEGER, standing INTEGER, starting_phase_index INTEGER, fireteam_id VARCHAR,
      is_private BOOLEAN, dump_id VARCHAR, game VARCHAR, mid_bucket BIGINT)`);
    await seed.all(
      `INSERT INTO lean VALUES ${[
        row(D2_ARCHIVED, MID.d2a, 'D2', 'ArchivedA', 1),
        row(D2_ARCHIVED, MID.d2b, 'D2', 'ArchivedB', 2),
        row(COLLIDE_ID, MID.d1a, 'D1', 'LegacyA', 3),
        row(COLLIDE_ID, MID.d1b, 'D1', 'LegacyB', 4),
        row(COLLIDE_ID, MID.x1, 'D2', 'ModernA', 5),
        row(COLLIDE_ID, MID.x2, 'D2', 'ModernB', 6),
      ].join(',')}`
    );
    await seed.all(`COPY lean TO '${q(leanPath)}' (FORMAT PARQUET)`);
    await seed.close();
  });

  afterAll(async () => {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  });

  beforeEach(async () => {
    svc = new ArchiveService(leanPath, '', '', '', '');
    await svc.initialize();
    expect(svc.isAvailable()).toBe(true);
    internals().instanceLookupTimeoutMs = 10_000;
    internals().instanceCancelGraceMs = 50;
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
  async function expire(clock: ReturnType<typeof lookupClock>, query: ReturnType<typeof controlledQuery>) {
    await query.started;
    await clock.advance(internals().instanceLookupTimeoutMs);
    await clock.advance(internals().instanceCancelGraceMs);
  }

  afterEach(async () => {
    for (const fn of cleanup.splice(0)) fn();
    await until(() => !(svc as any).instanceDbReset);
    jest.restoreAllMocks();
  });

  describe('timeout -> reset -> recovery', () => {
    it('recovers the archived game on the next lookup after a timeout resets the instance DuckDB', async () => {
      internals().instanceLookupTimeoutMs = 300;
      const { query, clock } = control();
      const original = internals().queryInstanceFromLeanFile.bind(svc);
      let slowQuery: Promise<unknown> = Promise.resolve();
      let slowOnce = true;
      jest.spyOn(internals(), 'queryInstanceFromLeanFile').mockImplementation(async (...args: unknown[]) => {
        if (slowOnce) {
          slowOnce = false;
          slowQuery = internals().instanceDbAll(SLOW_SQL);
          await slowQuery;
        }
        return original(...args);
      });

      const dbBefore = internals().instanceDb;
      let missingHandle = false;
      const originalReset = internals().resetInstanceDuckDb.bind(svc);
      jest.spyOn(internals(), 'resetInstanceDuckDb').mockImplementation(async (...args: unknown[]) => {
        missingHandle = missingHandle || !internals().instanceDb;
        const result = await originalReset(...args);
        missingHandle = missingHandle || !internals().instanceDb;
        return result;
      });

      const pending = svc.getActivitiesByInstanceId(D2_ARCHIVED, 'D2');
      await expire(clock, query);
      const first = await pending;
      expect(first).toEqual([]); // timeout is a miss for that caller only
      expect(query.active).toBe(1); // returned before the blocked scan finished

      await waitFor(() => internals().instanceDb !== dbBefore); // swapped to a fresh handle
      query.releaseAll();
      await slowQuery.catch(() => undefined);
      expect(internals().instanceDb).not.toBeNull();
      clock.restore();
      internals().instanceLookupTimeoutMs = 10_000;
      const second = await svc.getActivitiesByInstanceId(D2_ARCHIVED, 'D2');

      expect(second).toHaveLength(2);
      expect(second.every((r) => r.game === 'D2' && r.instance_id === D2_ARCHIVED)).toBe(true);
      expect(missingHandle).toBe(false); // never a window with no instance DuckDB
    });

    it('never throws "Archive not available" because the instance DuckDB is missing; it re-initialises', async () => {
      const old = internals().instanceDb;
      internals().instanceDb = null;
      await old.close();

      const rows = await svc.getActivitiesByInstanceId(D2_ARCHIVED, 'D2');
      expect(rows).toHaveLength(2);
      expect(internals().instanceDb).toBeTruthy();
    });

    it('keeps the previous handle when a replacement cannot be built, then recovers on a later lookup', async () => {
      internals().instanceLookupTimeoutMs = 300;
      const { query, clock } = control();
      const original = internals().queryInstanceFromLeanFile.bind(svc);
      let slowQuery: Promise<unknown> = Promise.resolve();
      let slowOnce = true;
      jest.spyOn(internals(), 'queryInstanceFromLeanFile').mockImplementation(async (...args: unknown[]) => {
        if (slowOnce) {
          slowOnce = false;
          slowQuery = internals().instanceDbAll(SLOW_SQL);
          await slowQuery;
        }
        return original(...args);
      });
      const create = jest.spyOn(internals(), 'createInstanceDb').mockRejectedValue(new Error('create failed'));

      const dbBefore = internals().instanceDb;
      const pending = svc.getActivitiesByInstanceId(D2_ARCHIVED, 'D2');
      await expire(clock, query);
      expect(await pending).toEqual([]);
      await waitFor(() => create.mock.calls.length >= 2 && !internals().instanceDbReset); // reset tried and gave up
      expect(internals().instanceDb).toBe(dbBefore); // old handle kept, never nulled
      expect(internals().instanceDbRetryAfter).toBeGreaterThan(0);

      create.mockRestore();
      query.releaseAll();
      clock.restore();
      internals().instanceDbRetryAfter = 0;
      await slowQuery.catch(() => undefined);
      const rows = await svc.getActivitiesByInstanceId(D2_ARCHIVED, 'D2');
      expect(rows).toHaveLength(2);
    });

    it('fails fast during the retry cooldown when no DuckDB can be created, and recovers afterwards', async () => {
      const old = internals().instanceDb;
      internals().instanceDb = null;
      await old.close();
      const create = jest.spyOn(internals(), 'createInstanceDb').mockRejectedValue(new Error('create failed'));

      await expect(svc.getActivitiesByInstanceId(D2_ARCHIVED, 'D2')).rejects.toThrow(/Instance DuckDB unavailable/);
      const callsAfterFirst = create.mock.calls.length;
      await expect(svc.getActivitiesByInstanceId(D2_ARCHIVED, 'D2')).rejects.toThrow(/unavailable/);
      expect(create.mock.calls.length).toBe(callsAfterFirst); // cooldown: no hammering

      create.mockRestore();
      internals().instanceDbRetryAfter = 0;
      expect(await svc.getActivitiesByInstanceId(D2_ARCHIVED, 'D2')).toHaveLength(2);
    });
  });

  describe('cancelled and queued lookups', () => {
    it('a lookup that only waited in the queue times out without resetting anything or running queries later', async () => {
      internals().instanceLookupTimeoutMs = 300;
      const reset = jest.spyOn(internals(), 'resetInstanceDuckDb');
      const dbBefore = internals().instanceDb;
      const all = jest.spyOn(dbBefore, 'all');

      const release = deferred();
      const clock = lookupClock();
      cleanup.push(() => { release.resolve(); clock.restore(); });
      const blocker: Promise<void> = internals().enqueueInstanceDb(() => release.promise);
      const pending = svc.getActivitiesByInstanceId(D2_ARCHIVED, 'D2');
      await clock.advance(300);
      const rows = await pending;
      expect(rows).toEqual([]);

      release.resolve();
      await blocker;
      await internals().enqueueInstanceDb(async () => undefined);
      clock.restore();
      expect(reset).not.toHaveBeenCalled();
      expect(internals().instanceDb).toBe(dbBefore); // warm handle kept
      expect(all).not.toHaveBeenCalled(); // the cancelled lookup leaked no query

      internals().instanceLookupTimeoutMs = 10_000;
      expect(await svc.getActivitiesByInstanceId(D2_ARCHIVED, 'D2')).toHaveLength(2);
    });
  });

  describe('coalescing and game separation', () => {
    it('shares one read for concurrent identical lookups', async () => {
      const spy = jest.spyOn(internals(), 'queryInstanceFromLeanFile');
      const [a, b, c] = await Promise.all([
        svc.getActivitiesByInstanceId(D2_ARCHIVED, 'D2'),
        svc.getActivitiesByInstanceId(D2_ARCHIVED, 'D2'),
        svc.getActivitiesByInstanceId(D2_ARCHIVED, 'D2'),
      ]);
      expect(spy).toHaveBeenCalledTimes(1);
      expect([a.length, b.length, c.length]).toEqual([2, 2, 2]);
      a.pop(); // callers get their own array
      expect(b).toHaveLength(2);
    });

    it('never shares a lookup between D1 and D2 for the same instance id', async () => {
      const spy = jest.spyOn(internals(), 'queryInstanceFromLeanFile');
      const [d1, d2] = await Promise.all([
        svc.getActivitiesByInstanceId(COLLIDE_ID, 'D1'),
        svc.getActivitiesByInstanceId(COLLIDE_ID, 'D2'),
      ]);
      expect(spy).toHaveBeenCalledTimes(2);
      expect(d1.map((r) => r.display_name).sort()).toEqual(['LegacyA', 'LegacyB']);
      expect(d1.every((r) => r.game === 'D1')).toBe(true);
      expect(d2.map((r) => r.display_name).sort()).toEqual(['ModernA', 'ModernB']);
      expect(d2.every((r) => r.game === 'D2')).toBe(true);
    });

    it('rejects non-numeric ids as a miss without touching DuckDB', async () => {
      const all = jest.spyOn(internals().instanceDb, 'all');
      expect(await svc.getActivitiesByInstanceId("1' OR '1'='1", 'D2')).toEqual([]);
      expect(all).not.toHaveBeenCalled();
    });
  });

  describe('native instance_id predicate (statistics pushdown)', () => {
    it('compares in the column type, and falls back to text only for unknown types', () => {
      expect(instanceIdPredicate(new Map([['instance_id', 'BIGINT']]))).toBe('instance_id = TRY_CAST(? AS BIGINT)');
      expect(instanceIdPredicate(new Map([['instance_id', 'UBIGINT']]))).toBe('instance_id = TRY_CAST(? AS UBIGINT)');
      expect(instanceIdPredicate(new Map([['instance_id', 'VARCHAR']]))).toBe('instance_id = CAST(? AS VARCHAR)');
      expect(instanceIdPredicate(new Map())).toBe('CAST(instance_id AS VARCHAR) = ?');
      expect(instanceIdPredicate(new Map([['instance_id', 'DECIMAL(20,0)']]))).toBe('CAST(instance_id AS VARCHAR) = ?');
    });

    it('lean lookup issues a native filter, not a per-row text cast', async () => {
      const all = jest.spyOn(internals(), 'instanceDbAll');
      expect(await svc.getActivitiesByInstanceId(D2_ARCHIVED, 'D2')).toHaveLength(2);
      const selects = all.mock.calls.map((c) => String(c[0])).filter((sql) => /read_parquet/.test(sql) && !/DESCRIBE/.test(sql));
      expect(selects.length).toBeGreaterThan(0);
      expect(selects.some((sql) => sql.includes('instance_id = TRY_CAST(? AS BIGINT)'))).toBe(true);
      expect(selects.some((sql) => sql.includes('CAST(instance_id AS VARCHAR)'))).toBe(false);
    });

    it('the native predicate shows up as a plain column filter in the DuckDB plan (the cast does not)', async () => {
      const plan = async (where: string) => {
        const rows = await internals().instanceDbAll(
          `EXPLAIN SELECT * FROM read_parquet(?, union_by_name = true) WHERE ${where}`,
          leanPath.replace(/\\/g, '/'),
          D2_ARCHIVED
        );
        return String(rows[0].explain_value).replace(/[\s│┌┐└┘─]+/g, '');
      };
      expect(await plan('instance_id = TRY_CAST(? AS BIGINT)')).toMatch(/Filters:instance_id=\d+/);
      expect(await plan('CAST(instance_id AS VARCHAR) = ?')).not.toMatch(/Filters:instance_id=/);
    });
  });

  describe('GET /pgcr/:instanceId', () => {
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

    function makeApp() {
      const getBungiePgcr = jest.fn(async (id: string) => bungieBody(id));
      const watermark = new WatermarkService('');
      (watermark as any).watermark = { max_instance_id: '17999999999', as_of: '2026-09-01' };
      const app: Express = express();
      app.use(express.json());
      app.use('/pgcr', createDcPgcrRouter(svc, { getBungiePgcr } as unknown as BungieApiService, watermark));
      return { app, getBungiePgcr };
    }

    it('serves an archived D2 game from the archive without calling Bungie', async () => {
      const { app, getBungiePgcr } = makeApp();
      const res = await request(app).get(`/pgcr/${D2_ARCHIVED}?game=D2`);
      expect(res.status).toBe(200);
      expect(res.body._source).toBe('archive');
      expect(res.body.game).toBe('D2');
      expect(res.body.entries).toHaveLength(2);
      expect(getBungiePgcr).not.toHaveBeenCalled();
    });

    it('archiveOnly=1 returns the archived game instead of 404', async () => {
      const { app, getBungiePgcr } = makeApp();
      const res = await request(app).get(`/pgcr/${D2_ARCHIVED}?game=D2&archiveOnly=1`);
      expect(res.status).toBe(200);
      expect(res.body._source).toBe('archive');
      expect(getBungiePgcr).not.toHaveBeenCalled();
    });

    it('archives stay available after a timeout reset (request after recovery is served from the archive)', async () => {
      const { app, getBungiePgcr } = makeApp();
      internals().instanceLookupTimeoutMs = 300;
      const { query, clock } = control();
      const original = internals().queryInstanceFromLeanFile.bind(svc);
      let slowQuery: Promise<unknown> = Promise.resolve();
      let slowOnce = true;
      jest.spyOn(internals(), 'queryInstanceFromLeanFile').mockImplementation(async (...args: unknown[]) => {
        if (slowOnce) {
          slowOnce = false;
          slowQuery = internals().instanceDbAll(SLOW_SQL);
          await slowQuery;
        }
        return original(...args);
      });
      const dbBefore = internals().instanceDb;

      const pending = request(app).get(`/pgcr/${D2_ARCHIVED}?game=D2&archiveOnly=1`).then((response) => response);
      await expire(clock, query);
      const slow = await pending;
      expect(slow.status).toBe(503); // timed out: unproven, so not reported as not found
      expect(slow.headers['retry-after']).toBe('1');
      await waitFor(() => internals().instanceDb !== dbBefore);
      query.releaseAll();
      await slowQuery.catch(() => undefined);
      clock.restore();
      internals().instanceLookupTimeoutMs = 10_000;

      const after = await request(app).get(`/pgcr/${D2_ARCHIVED}?game=D2&archiveOnly=1`);
      expect(after.status).toBe(200);
      expect(after.body._source).toBe('archive');
      expect(getBungiePgcr).not.toHaveBeenCalled();
      await slowQuery.catch(() => undefined);
    });

    it('the same instance id resolves to the correct game report for D1 and D2', async () => {
      const { app, getBungiePgcr } = makeApp();
      const d1 = await request(app).get(`/pgcr/${COLLIDE_ID}?game=D1`);
      const d2 = await request(app).get(`/pgcr/${COLLIDE_ID}?game=D2`);
      expect(d1.status).toBe(200);
      expect(d2.status).toBe(200);
      const names = (body: any) => body.entries.map((e: any) => e.player.destinyUserInfo.displayName).sort();
      expect(d1.body.game).toBe('D1');
      expect(names(d1.body)).toEqual(['LegacyA', 'LegacyB']);
      expect(d2.body.game).toBe('D2');
      expect(names(d2.body)).toEqual(['ModernA', 'ModernB']);
      expect(getBungiePgcr).not.toHaveBeenCalled();
    });

    it('a genuine archive miss still falls back to Bungie, unless archiveOnly', async () => {
      const { app, getBungiePgcr } = makeApp();
      const live = await request(app).get(`/pgcr/${MISSING_ID}?game=D2`);
      expect(live.status).toBe(200);
      expect(live.body._source).toBe('live');
      expect(getBungiePgcr).toHaveBeenCalledTimes(1);
      expect(getBungiePgcr).toHaveBeenCalledWith(MISSING_ID, 'D2');

      const only = await request(app).get(`/pgcr/${MISSING_ID}?game=D2&archiveOnly=1`);
      expect(only.status).toBe(404);
      expect(getBungiePgcr).toHaveBeenCalledTimes(1); // no extra Bungie call
    });
  });
});
