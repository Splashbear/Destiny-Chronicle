/**
 * Single-game D2 PGCR lookups must go to the archive root whose instance-id range can hold the id
 * (not walk every 256-bucket root in turn), and must never turn an unprobed / unprovable / stale
 * range into a false "not archived".
 *
 * Real temp parquet roots + the real ArchiveService.initialize(); only Bungie is faked.
 */
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import express, { Express } from 'express';
import request from 'supertest';
import { deferred, turn } from './helpers/lookup-clock';
import { ArchiveService } from '../services/archive.service';
import { WatermarkService } from '../services/watermark.service';
import { createDcPgcrRouter } from '../routes/dc-pgcr.routes';
import type { BungieApiService } from '../services/bungie-api.service';
import { orderRootsForInstance, parseInstanceId, type RootIdRange } from '../utils/root-id-range';

const BUCKET = 115;
const ID_BASE = '12000000001';
const ID_16B = '16500000000';
const ID_17B = '17309999998';
const MISSING_17B = '17200000000';
/** Falls between the 16B root's max and the 17B root's min: no root can hold it. */
const ID_NO_ROOT = '16950000000';


describe('orderRootsForInstance (pure routing rules)', () => {
  const r = (min: string, max: string): RootIdRange => ({ min: BigInt(min), max: BigInt(max) });
  const ranges = new Map<string, RootIdRange>([
    ['base', r('1000000000', '12500000000')],
    ['b16', r('16000000000', '16900000000')],
    ['b17', r('17000000000', '17310000000')],
  ]);

  it('skips older roots whose max is below the id and queries only the matching root', () => {
    expect(orderRootsForInstance(['base', 'b16', 'b17'], ranges, 17309999998n)).toEqual(['b17']);
    expect(orderRootsForInstance(['base', 'b16', 'b17'], ranges, 16500000000n)).toEqual(['b16']);
    expect(orderRootsForInstance(['base', 'b16', 'b17'], ranges, 12000000001n)).toEqual(['base']);
  });

  it('puts the narrowest containing root first on overlap, then unknown roots', () => {
    const overlapping = new Map<string, RootIdRange>([
      ['wide', r('12000000000', '17500000000')],
      ['narrow', r('17000000000', '17310000000')],
    ]);
    expect(orderRootsForInstance(['wide', 'narrow', 'new'], overlapping, 17200000000n)).toEqual([
      'narrow',
      'wide',
      'new',
    ]);
  });

  it('always keeps roots with no known range', () => {
    expect(orderRootsForInstance(['base', 'unprobed', 'b17'], ranges, 17309999998n)).toEqual(['b17', 'unprobed']);
    expect(orderRootsForInstance(['a', 'b'], new Map(), 17309999998n)).toEqual(['a', 'b']);
  });

  it('keeps the growth-edge root for ids just above its max (range may be stale) but not older roots', () => {
    expect(orderRootsForInstance(['base', 'b16', 'b17'], ranges, 17400000000n)).toEqual(['b17']);
    expect(orderRootsForInstance(['base', 'b16', 'b17'], ranges, ID_NO_ROOT_BIG)).toEqual([]);
  });

  it('dedupes roots and parses ids strictly', () => {
    expect(orderRootsForInstance(['b17', 'b17'], ranges, 17309999998n)).toEqual(['b17']);
    expect(parseInstanceId('17309999998')).toBe(17309999998n);
    expect(parseInstanceId("1' OR '1'='1")).toBeNull();
    expect(parseInstanceId('')).toBeNull();
  });
});
const ID_NO_ROOT_BIG = BigInt(ID_NO_ROOT);

describe('pgcr instance root routing (real parquet roots)', () => {
  let tmp: string;
  let leanPath: string;
  let seedDb: any;
  const created: ArchiveService[] = [];
  let cacheSeq = 0;

  const q = (p: string) => p.replace(/\\/g, '/');
  const row = (iid: string, mid: string, name: string, ch: number) =>
    `(${iid}, '2025-03-16 21:43:05', 1, 1, 4, ${mid}, 2, '${name}', ${2305843009400000000n + BigInt(ch)}, true, 1, 2, 3, 600, 0, 0, '', false, '', 'D2', ${BUCKET})`;
  const COLS = `
    instance_id BIGINT, period TIMESTAMP, activity_hash UINTEGER, director_activity_hash UINTEGER,
    mode SMALLINT, membership_id BIGINT, membership_type TINYINT, display_name VARCHAR,
    character_id BIGINT, completed BOOLEAN, deaths INTEGER, kills INTEGER, assists INTEGER,
    duration_seconds INTEGER, standing INTEGER, starting_phase_index INTEGER, fireteam_id VARCHAR,
    is_private BOOLEAN, dump_id VARCHAR, game VARCHAR, mid_bucket BIGINT`;

  /** Write one `mid_bucket=N/instances.parquet` under `root` holding `rows`. */
  async function writeBucket(root: string, bucket: number, rows: string[]): Promise<void> {
    const dir = path.join(root, `mid_bucket=${bucket}`);
    await fs.mkdir(dir, { recursive: true });
    await seedDb.all(`CREATE OR REPLACE TABLE t (${COLS})`);
    await seedDb.all(`INSERT INTO t VALUES ${rows.join(',')}`);
    await seedDb.all(`COPY t TO '${q(path.join(dir, 'instances.parquet'))}' (FORMAT PARQUET)`);
  }

  /** A full 2-player roster for `iid` plus single-player filler rows pinning the root's min/max. */
  const roster = (iid: string, tag: string) => [row(iid, `${tag}01`, `${tag}A`, 1), row(iid, `${tag}02`, `${tag}B`, 2)];
  const filler = (iid: string, tag: string, n: number) => row(iid, `${tag}9${n}`, `${tag}F${n}`, 50 + n);

  let baseRoot: string;
  let root16: string;
  let root17: string;

  beforeAll(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pgcr-routing-'));
    const { Database } = await import('../utils/duckdb');
    seedDb = await Database.create(':memory:');
    leanPath = path.join(tmp, 'lean.parquet');
    await seedDb.all(`CREATE TABLE lean (${COLS})`);
    await seedDb.all(`INSERT INTO lean VALUES ${row('999', '1', 'LeanOnly', 1)}`);
    await seedDb.all(`COPY lean TO '${q(leanPath)}' (FORMAT PARQUET)`);
    await seedDb.all('DROP TABLE lean');
    baseRoot = path.join(tmp, 'ready_base');
    root16 = path.join(tmp, 'hi_16_17B');
    root17 = path.join(tmp, 'hi_17_1731B');
    await writeBucket(baseRoot, BUCKET, [
      ...roster(ID_BASE, '10'),
      filler('11000000000', '10', 1),
      filler('12500000000', '10', 2),
    ]);
    await writeBucket(root16, BUCKET, [
      ...roster(ID_16B, '20'),
      filler('16000000000', '20', 1),
      filler('16900000000', '20', 2),
    ]);
    await writeBucket(root17, BUCKET, [
      ...roster(ID_17B, '30'),
      filler('17000000000', '30', 1),
      filler('17310000000', '30', 2),
    ]);
  });

  afterAll(async () => {
    await seedDb?.close().catch(() => undefined);
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await Promise.all(created.splice(0).map(async (s) => {
      await (s as any).gapRootRangeProbe;
      await s.refreshGapRootRanges().catch(() => undefined);
    }));
    await turn();
  });

  async function makeSvc(opts?: { gapRoot?: string; extras?: string[]; probe?: boolean }): Promise<ArchiveService> {
    const svc = new ArchiveService(
      leanPath,
      '',
      '',
      '',
      '',
      opts?.gapRoot ?? baseRoot,
      true,
      '',
      false,
      '',
      opts?.extras ?? [root16, root17]
    );
    // Own range cache per service: ranges persisted by another test must not leak in.
    (svc as any).rootRangeCachePath = path.join(tmp, `ranges-${cacheSeq++}.json`);
    await svc.initialize();
    expect(svc.isAvailable()).toBe(true);
    (svc as any).instanceLookupTimeoutMs = 10_000;
    await svc.refreshGapRootRanges(); // settle the background probe started by initialize()
    if (opts?.probe === false) {
      (svc as any).gapRootRanges.clear(); // simulate "not probed yet"
      (svc as any).gapRootRangesAt = Date.now();
    }
    created.push(svc);
    return svc;
  }

  /** Make the next refresh probe footers again instead of reusing in-memory or persisted ranges. */
  async function forceReprobe(svc: ArchiveService): Promise<void> {
    (svc as any).gapRootRanges.clear();
    await fs.rm((svc as any).rootRangeCachePath, { force: true });
  }

  // Root folder names whose hive glob an instance lookup opened, in the order they were opened.
  function scannedRoots(spy: jest.SpyInstance): string[] {
    return spy.mock.calls
      .map((c) => String(c[1] ?? ''))
      .map((p) => p.match(/([^/]+)\/mid_bucket=\*\/instances\.parquet$/)?.[1])
      .filter((r): r is string => !!r);
  }

  describe('range pruning', () => {
    it('probes each root range from parquet footers', async () => {
      const svc = await makeSvc();
      const ranges = (svc as any).gapRootRanges as Map<string, RootIdRange>;
      expect(ranges.get(baseRoot)).toEqual({ min: 11000000000n, max: 12500000000n });
      expect(ranges.get(root16)).toEqual({ min: 16000000000n, max: 16900000000n });
      expect(ranges.get(root17)).toEqual({ min: 17000000000n, max: 17310000000n });
    });

    it('a 17B id queries only the 17B root; a 16B id only the 16B root', async () => {
      const svc = await makeSvc();
      const spy = jest.spyOn(svc as any, 'instanceDbAll');
      const a = await svc.getActivitiesByInstanceId(ID_17B, 'D2');
      expect(a).toHaveLength(2);
      expect(a.every((x) => x.game === 'D2' && x.instance_id === ID_17B)).toBe(true);
      expect(scannedRoots(spy)).toEqual(['hi_17_1731B']);

      spy.mockClear();
      const b = await svc.getActivitiesByInstanceId(ID_16B, 'D2');
      expect(b).toHaveLength(2);
      expect(scannedRoots(spy)).toEqual(['hi_16_17B']);

      spy.mockClear();
      expect(await svc.getActivitiesByInstanceId(ID_BASE, 'D2')).toHaveLength(2);
      expect(scannedRoots(spy)).toEqual(['ready_base']);
    });

    it('an id no root can hold scans nothing and is a clean miss', async () => {
      const svc = await makeSvc();
      const spy = jest.spyOn(svc as any, 'instanceDbAll');
      expect(await svc.getActivitiesByInstanceId(ID_NO_ROOT, 'D2')).toEqual([]);
      expect(scannedRoots(spy)).toEqual([]);
    });

    it('stops at the first root that returns a full roster', async () => {
      const dupe = path.join(tmp, 'dupe_17B');
      await writeBucket(dupe, BUCKET, [
        ...roster(ID_17B, '40'),
        filler('16000000000', '40', 1),
        filler('17400000000', '40', 2),
      ]);
      const svc = await makeSvc({ extras: [root16, root17, dupe] });
      const spy = jest.spyOn(svc as any, 'instanceDbAll');
      expect(await svc.getActivitiesByInstanceId(ID_17B, 'D2')).toHaveLength(2);
      expect(scannedRoots(spy)).toEqual(['hi_17_1731B']); // narrowest first, then done
    });
  });

  describe('unknown / overlapping / stale ranges never cause a false miss', () => {
    it('before any probe finishes, every root is a candidate and the id is still found', async () => {
      const svc = await makeSvc({ probe: false });
      const spy = jest.spyOn(svc as any, 'instanceDbAll');
      const rows = await svc.getActivitiesByInstanceId(ID_17B, 'D2');
      expect(rows).toHaveLength(2);
      // Configured order, all unknown: base and 16B are tried before the 17B root is reached.
      expect(scannedRoots(spy)).toEqual(['ready_base', 'hi_16_17B', 'hi_17_1731B']);
    });

    it('a root whose probe failed stays queryable while proven roots are pruned', async () => {
      const svc = await makeSvc();
      const ranges = (svc as any).gapRootRanges as Map<string, RootIdRange>;
      ranges.delete(root16); // unknown
      const spy = jest.spyOn(svc as any, 'instanceDbAll');
      expect(await svc.getActivitiesByInstanceId(ID_16B, 'D2')).toHaveLength(2);
      expect(scannedRoots(spy)).toEqual(['hi_16_17B']); // base (below) and 17B (above) proven out
    });

    it('overlapping ranges: the narrow root is tried first and the wide root still finds ids it lacks', async () => {
      const wide = path.join(tmp, 'wide_root');
      const target = '17200000000';
      await writeBucket(wide, BUCKET, [
        ...roster(target, '50'),
        filler('12000000000', '50', 1),
        filler('17500000000', '50', 2),
      ]);
      const svc = await makeSvc({ gapRoot: wide, extras: [root17] });
      const spy = jest.spyOn(svc as any, 'instanceDbAll');
      const rows = await svc.getActivitiesByInstanceId(target, 'D2');
      expect(rows).toHaveLength(2); // root17's range covers it but it is not there; wide has it
      expect(scannedRoots(spy)).toEqual(['hi_17_1731B', 'wide_root']);
    });

    it('a stale range on the growth-edge root does not hide newly added ids', async () => {
      const fresh = path.join(tmp, 'growing_17B');
      await writeBucket(fresh, BUCKET, [
        ...roster('17100000000', '60'),
        filler('17000000000', '60', 1),
        filler('17310000000', '60', 2),
      ]);
      const svc = await makeSvc({ extras: [root16, fresh] });
      // Archive is extended after the range was probed.
      await writeBucket(fresh, BUCKET + 1, roster('17400000000', '61'));
      const rows = await svc.getActivitiesByInstanceId('17400000000', 'D2');
      expect(rows).toHaveLength(2);
    });

    it('a genuine miss inside a root range is still a miss', async () => {
      const svc = await makeSvc();
      expect(await svc.getActivitiesByInstanceId(MISSING_17B, 'D2')).toEqual([]);
    });
  });

  describe('probe never blocks startup or lookups', () => {
    it('initialize() does not wait for the range probe', async () => {
      const never = new Promise<void>(() => undefined);
      jest.spyOn(ArchiveService.prototype, 'refreshGapRootRanges').mockReturnValue(never);
      const svc = new ArchiveService(leanPath, '', '', '', '', baseRoot, true, '', false, '', [root16, root17]);
      await svc.initialize();
      expect(svc.isAvailable()).toBe(true);
      // Unprobed -> falls back to querying every candidate root; still correct.
      expect(await svc.getActivitiesByInstanceId(ID_17B, 'D2')).toHaveLength(2);
    });

    it('runs on its own DuckDB, not the lookup queue', async () => {
      const svc = await makeSvc();
      await forceReprobe(svc);
      const spy = jest.spyOn(svc as any, 'instanceDbAll');
      const release = deferred();
      let released = false;
      const blocker: Promise<void> = (svc as any).enqueueInstanceDb(async () => {
        await release.promise;
        released = true;
      });
      try {
        await svc.refreshGapRootRanges();
        expect(released).toBe(false); // completed while the lookup queue was still blocked
        expect(spy.mock.calls.some((c) => /parquet_metadata/.test(String(c[0])))).toBe(false);
        expect((svc as any).gapRootRanges.size).toBe(3);
      } finally {
        release.resolve();
        await blocker;
      }
    });

    it('a probe that throws leaves the root unknown and lookups still work', async () => {
      const svc = await makeSvc();
      await forceReprobe(svc);
      jest.spyOn(svc as any, 'probeGapRootRange').mockRejectedValue(new Error('probe boom'));
      await svc.refreshGapRootRanges();
      expect((svc as any).gapRootRanges.size).toBe(0);
      expect(await svc.getActivitiesByInstanceId(ID_17B, 'D2')).toHaveLength(2);
    });

    it('integer-less or partial statistics are not trusted as a range', async () => {
      const textRoot = path.join(tmp, 'text_ids');
      const dir = path.join(textRoot, `mid_bucket=${BUCKET}`);
      await fs.mkdir(dir, { recursive: true });
      await seedDb.all(
        `COPY (SELECT CAST(instance_id AS VARCHAR) AS instance_id, game, mid_bucket FROM (SELECT 17309999998 AS instance_id, 'D2' AS game, 115 AS mid_bucket)) TO '${q(path.join(dir, 'instances.parquet'))}' (FORMAT PARQUET)`
      );
      const svc = await makeSvc({ extras: [textRoot] });
      expect((svc as any).gapRootRanges.has(textRoot)).toBe(false); // VARCHAR ids: unknown, always queried
    });
  });

  describe('D1/D2 separation', () => {
    it('a D1 lookup never scans D2 gap roots, and D2 rows are never returned for D1', async () => {
      const svc = await makeSvc();
      const spy = jest.spyOn(svc as any, 'instanceDbAll');
      expect(await svc.getActivitiesByInstanceId(ID_17B, 'D1')).toEqual([]);
      expect(scannedRoots(spy)).toEqual([]);
      expect(await svc.getActivitiesByInstanceId(ID_17B, 'D2')).toHaveLength(2);
    });

    it('D1 and D2 lookups of the same id are keyed separately', async () => {
      const svc = await makeSvc();
      const loader = jest.spyOn(svc as any, 'loadActivitiesByInstanceId');
      await Promise.all([svc.getActivitiesByInstanceId(ID_17B, 'D1'), svc.getActivitiesByInstanceId(ID_17B, 'D2')]);
      expect(loader.mock.calls.map((c) => c[1]).sort()).toEqual(['D1', 'D2']);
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

    async function makeApp() {
      const svc = await makeSvc();
      const getBungiePgcr = jest.fn(async (id: string) => bungieBody(id));
      const watermark = new WatermarkService('');
      (watermark as any).watermark = { max_instance_id: '17999999999', as_of: '2026-09-01' };
      const app: Express = express();
      app.use(express.json());
      app.use('/pgcr', createDcPgcrRouter(svc, { getBungiePgcr } as unknown as BungieApiService, watermark));
      return { app, getBungiePgcr };
    }

    it.each([
      ['older base root', ID_BASE],
      ['10-16B/16-17B root', ID_16B],
      ['17-17.31B root', ID_17B],
    ])('serves %s ids from the archive (also with archiveOnly=1) without calling Bungie', async (_label, id) => {
      const { app, getBungiePgcr } = await makeApp();
      const res = await request(app).get(`/pgcr/${id}?game=D2`);
      expect(res.status).toBe(200);
      expect(res.body._source).toBe('archive');
      const only = await request(app).get(`/pgcr/${id}?game=D2&archiveOnly=1`);
      expect(only.status).toBe(200);
      expect(only.body._source).toBe('archive');
      expect(getBungiePgcr).not.toHaveBeenCalled();
    });

    it('a genuine miss falls back to Bungie exactly once, and 404s with archiveOnly=1', async () => {
      const { app, getBungiePgcr } = await makeApp();
      const live = await request(app).get(`/pgcr/${MISSING_17B}?game=D2`);
      expect(live.status).toBe(200);
      expect(live.body._source).toBe('live');
      expect(getBungiePgcr).toHaveBeenCalledTimes(1);
      expect(getBungiePgcr).toHaveBeenCalledWith(MISSING_17B, 'D2');

      const only = await request(app).get(`/pgcr/${MISSING_17B}?game=D2&archiveOnly=1`);
      expect(only.status).toBe(404);
      expect(getBungiePgcr).toHaveBeenCalledTimes(1);
    });
  });
});
