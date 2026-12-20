/**
 * Probed root ranges are persisted so routing is active moments after a restart, are reused only
 * while the root is unchanged, and every cache failure degrades to "probe again" (never to a wrong
 * route). Real temp parquet roots and the real ArchiveService.
 */
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { ArchiveService } from '../services/archive.service';
import { fingerprintRoot } from '../utils/root-fingerprint';
import { loadRootRangeCache, saveRootRangeCache } from '../utils/root-range-cache';

const BUCKET = 115;
const ID_OLD = '12000000001';
const ID_NEW = '17309999998';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('root fingerprint', () => {
  let tmp: string;
  beforeAll(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pgcr-fp-'));
  });
  afterAll(async () => {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  });

  async function bucket(root: string, n: number, bytes: string) {
    await fs.mkdir(path.join(root, `mid_bucket=${n}`), { recursive: true });
    await fs.writeFile(path.join(root, `mid_bucket=${n}`, 'instances.parquet'), bytes);
  }

  it('is stable, and changes when a bucket file is added, resized, rewritten or removed', async () => {
    const root = path.join(tmp, 'fp');
    await bucket(root, 0, 'aaaa');
    await bucket(root, 1, 'bbbb');
    const base = await fingerprintRoot(root);
    expect(base).toMatch(/^[0-9a-f]{40}$/);
    expect(await fingerprintRoot(root)).toBe(base);

    await bucket(root, 2, 'cccc'); // added
    const added = await fingerprintRoot(root);
    expect(added).not.toBe(base);
    await bucket(root, 2, 'cccccc'); // resized
    const resized = await fingerprintRoot(root);
    expect(resized).not.toBe(added);
    const file = path.join(root, 'mid_bucket=2', 'instances.parquet');
    await fs.utimes(file, new Date(), new Date(Date.now() + 60_000)); // same size, newer mtime
    expect(await fingerprintRoot(root)).not.toBe(resized);
    await fs.rm(path.join(root, 'mid_bucket=2'), { recursive: true });
    expect(await fingerprintRoot(root)).toBe(base);
  });

  it('ignores the pre-built index directory and returns null for missing or empty roots', async () => {
    const root = path.join(tmp, 'fp_index');
    await bucket(root, 0, 'aaaa');
    const before = await fingerprintRoot(root);
    await fs.mkdir(path.join(root, '_instance_index', 'iid_band=1'), { recursive: true });
    await fs.writeFile(path.join(root, '_instance_index', 'manifest.json'), '{}');
    expect(await fingerprintRoot(root)).toBe(before);
    expect(await fingerprintRoot(path.join(tmp, 'nope'))).toBeNull();
    await fs.mkdir(path.join(tmp, 'empty'), { recursive: true });
    expect(await fingerprintRoot(path.join(tmp, 'empty'))).toBeNull();
  });
});

describe('root range cache file', () => {
  let tmp: string;
  beforeAll(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pgcr-rc-'));
  });
  afterAll(async () => {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  });

  it('round-trips, merges with other roots, and replaces atomically', async () => {
    const file = path.join(tmp, 'a', 'ranges.json');
    const a = { fingerprint: 'f1', min: '12000000000', max: '12500000000' };
    const b = { fingerprint: 'f2', min: '17000000000', max: '17310000000' };
    expect(await saveRootRangeCache(file, new Map([['rootA', a]]))).toBe(true);
    expect(await saveRootRangeCache(file, new Map([['rootB', b]]))).toBe(true);
    const loaded = await loadRootRangeCache(file);
    expect(loaded.get('rootA')).toEqual(a);
    expect(loaded.get('rootB')).toEqual(b);
    expect(await saveRootRangeCache(file, new Map(), ['rootA'])).toBe(true);
    expect([...(await loadRootRangeCache(file)).keys()]).toEqual(['rootB']);
    expect((await fs.readdir(path.dirname(file))).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('treats missing, corrupt, foreign-version and malformed content as empty', async () => {
    const file = path.join(tmp, 'bad.json');
    expect((await loadRootRangeCache(file)).size).toBe(0);
    await fs.writeFile(file, '{ nope');
    expect((await loadRootRangeCache(file)).size).toBe(0);
    await fs.writeFile(file, JSON.stringify({ version: 99, roots: { r: { fingerprint: 'x', min: '1', max: '2' } } }));
    expect((await loadRootRangeCache(file)).size).toBe(0);
    await fs.writeFile(
      file,
      JSON.stringify({
        version: 1,
        roots: {
          ok: { fingerprint: 'x', min: '1', max: '2' },
          inverted: { fingerprint: 'x', min: '9', max: '2' },
          text: { fingerprint: 'x', min: 'abc', max: '2' },
          noFp: { min: '1', max: '2' },
        },
      })
    );
    expect([...(await loadRootRangeCache(file)).keys()]).toEqual(['ok']);
  });

  it('is disabled by an empty path and never throws when it cannot write', async () => {
    expect(await saveRootRangeCache('', new Map([['r', { fingerprint: 'f', min: '1', max: '2' }]]))).toBe(false);
    expect((await loadRootRangeCache('')).size).toBe(0);
    await fs.mkdir(path.join(tmp, 'a_directory'), { recursive: true });
    expect(await saveRootRangeCache(path.join(tmp, 'a_directory'), new Map([['r', { fingerprint: 'f', min: '1', max: '2' }]]))).toBe(false);
  });
});

describe('persisted ranges across restarts', () => {
  let tmp: string;
  let leanPath: string;
  let seed: any;
  let oldRoot: string;
  let newRoot: string;
  let cacheFile: string;
  const created: ArchiveService[] = [];
  const savedEnv = process.env.PGCR_ROOT_RANGE_CACHE;

  const q = (p: string) => p.replace(/\\/g, '/');
  const COLS = `
    instance_id BIGINT, period TIMESTAMP, activity_hash UINTEGER, director_activity_hash UINTEGER,
    mode SMALLINT, membership_id BIGINT, membership_type TINYINT, display_name VARCHAR,
    character_id BIGINT, completed BOOLEAN, deaths INTEGER, kills INTEGER, assists INTEGER,
    duration_seconds INTEGER, standing INTEGER, starting_phase_index INTEGER, fireteam_id VARCHAR,
    is_private BOOLEAN, dump_id VARCHAR, game VARCHAR, mid_bucket BIGINT`;
  const row = (iid: string, mid: number, name: string) =>
    `(${iid}, '2025-03-16 21:43:05', 1, 1, 4, ${4611686018400010000n + BigInt(mid)}, 2, '${name}', ${2305843009400000000n + BigInt(mid)}, true, 1, 2, 3, 600, 0, 0, '', false, '', 'D2', ${BUCKET})`;

  async function writeBucket(root: string, bucket: number, rows: string[]) {
    const dir = path.join(root, `mid_bucket=${bucket}`);
    await fs.mkdir(dir, { recursive: true });
    await seed.all(`CREATE OR REPLACE TABLE t (${COLS})`);
    await seed.all(`INSERT INTO t VALUES ${rows.join(',')}`);
    await seed.all(`COPY t TO '${q(path.join(dir, 'instances.parquet'))}' (FORMAT PARQUET)`);
  }

  /** A fresh service, as after a process restart. */
  async function boot(opts?: { cache?: string }): Promise<ArchiveService> {
    process.env.PGCR_ROOT_RANGE_CACHE = opts?.cache ?? cacheFile;
    const svc = new ArchiveService(leanPath, '', '', '', '', oldRoot, true, '', false, '', [newRoot]);
    created.push(svc);
    return svc;
  }

  async function untilActive(svc: ArchiveService, roots = 2, timeoutMs = 3000): Promise<number> {
    const start = Date.now();
    while ((svc as any).gapRootRanges.size < roots) {
      if (Date.now() - start > timeoutMs) throw new Error('ranges did not become active');
      await sleep(5);
    }
    return Date.now() - start;
  }

  beforeAll(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pgcr-persist-'));
    const { Database } = await import('duckdb-async');
    seed = await Database.create(':memory:');
    leanPath = path.join(tmp, 'lean.parquet');
    await seed.all(`CREATE TABLE lean (${COLS})`);
    await seed.all(`INSERT INTO lean VALUES ${row('999', 99, 'LeanOnly')}`);
    await seed.all(`COPY lean TO '${q(leanPath)}' (FORMAT PARQUET)`);
    await seed.all('DROP TABLE lean');
  });

  afterAll(async () => {
    if (savedEnv === undefined) delete process.env.PGCR_ROOT_RANGE_CACHE;
    else process.env.PGCR_ROOT_RANGE_CACHE = savedEnv;
    await seed?.close().catch(() => undefined);
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  });

  beforeEach(async () => {
    oldRoot = path.join(tmp, `old_${Math.random().toString(36).slice(2)}`);
    newRoot = path.join(tmp, `new_${Math.random().toString(36).slice(2)}`);
    cacheFile = path.join(tmp, `cache_${Math.random().toString(36).slice(2)}.json`);
    await writeBucket(oldRoot, BUCKET, [row(ID_OLD, 1, 'OldA'), row(ID_OLD, 2, 'OldB'), row('11000000000', 3, 'f1'), row('12500000000', 4, 'f2')]);
    await writeBucket(newRoot, BUCKET, [row(ID_NEW, 5, 'NewA'), row(ID_NEW, 6, 'NewB'), row('17000000000', 7, 'f3'), row('17310000000', 8, 'f4')]);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await Promise.all(created.splice(0).map((s) => s.refreshGapRootRanges().catch(() => undefined)));
    await sleep(30);
  });

  it('first boot probes every root and writes the cache; a restart reuses it without probing', async () => {
    const first = await boot();
    const probe1 = jest.spyOn(first as any, 'probeGapRootRange');
    await first.initialize();
    await untilActive(first);
    await first.refreshGapRootRanges();
    expect(probe1).toHaveBeenCalledTimes(2);
    const cached = await loadRootRangeCache(cacheFile);
    expect(cached.size).toBe(2);
    expect(cached.get(newRoot)).toMatchObject({ min: '17000000000', max: '17310000000' });

    // --- process restart ---
    const second = await boot();
    const probe2 = jest.spyOn(second as any, 'probeGapRootRange');
    const instanceQueue = jest.spyOn(second as any, 'instanceDbAll');
    const started = Date.now();
    await second.initialize();
    const activeMs = await untilActive(second);
    expect(Date.now() - started).toBeLessThan(2000); // routing is live within moments of startup
    expect(activeMs).toBeLessThan(2000);
    await second.refreshGapRootRanges();
    expect(probe2).not.toHaveBeenCalled(); // no footer probe at all
    expect(instanceQueue).not.toHaveBeenCalled(); // never touched the lookup queue
    const ranges = (second as any).gapRootRanges;
    expect(ranges.get(oldRoot)).toEqual({ min: 11000000000n, max: 12500000000n });
    expect(ranges.get(newRoot)).toEqual({ min: 17000000000n, max: 17310000000n });
  });

  it('restored ranges route immediately: only the matching root is scanned', async () => {
    const first = await boot();
    await first.initialize();
    await untilActive(first);
    await first.refreshGapRootRanges();

    const second = await boot();
    await second.initialize();
    await untilActive(second);
    (second as any).instanceLookupTimeoutMs = 10_000;
    const spy = jest.spyOn(second as any, 'instanceDbAll');
    const rows = await second.getActivitiesByInstanceId(ID_NEW, 'D2');
    expect(rows).toHaveLength(2);
    const globs = spy.mock.calls
      .map((c) => String(c[1] ?? ''))
      .filter((p) => p.includes('mid_bucket=*'))
      .map((p) => path.basename(path.dirname(path.dirname(p))));
    expect(globs).toEqual([path.basename(newRoot)]);
  });

  it('a changed root invalidates only its own cached range on the next boot', async () => {
    const first = await boot();
    await first.initialize();
    await untilActive(first);
    await first.refreshGapRootRanges();

    // The 17B root is extended with a later game (a wider range).
    await writeBucket(newRoot, BUCKET + 1, [row('17400000000', 9, 'LaterA'), row('17400000000', 10, 'LaterB')]);

    const second = await boot();
    const probe = jest.spyOn(second as any, 'probeGapRootRange');
    await second.initialize();
    await untilActive(second);
    await second.refreshGapRootRanges();
    expect(probe).toHaveBeenCalledTimes(1); // only the changed root is probed again
    expect(String(probe.mock.calls[0][1])).toBe(newRoot);
    const ranges = (second as any).gapRootRanges;
    expect(ranges.get(newRoot)).toEqual({ min: 17000000000n, max: 17400000000n });
    expect(ranges.get(oldRoot)).toEqual({ min: 11000000000n, max: 12500000000n });
    // ... and the cache now holds the new range for the next boot.
    expect((await loadRootRangeCache(cacheFile)).get(newRoot)).toMatchObject({ max: '17400000000' });
    (second as any).instanceLookupTimeoutMs = 10_000;
    expect(await second.getActivitiesByInstanceId('17400000000', 'D2')).toHaveLength(2);
  });

  it('a running service drops a changed root\'s range at the next recheck and re-proves it', async () => {
    const svc = await boot();
    await svc.initialize();
    await untilActive(svc);
    await svc.refreshGapRootRanges();
    await writeBucket(oldRoot, BUCKET + 1, [row('12900000000', 11, 'WideA'), row('12900000000', 12, 'WideB')]);

    const probe = jest.spyOn(svc as any, 'probeGapRootRange');
    (svc as any).gapRootRangesAt = 0;
    await svc.refreshGapRootRanges();
    expect(probe).toHaveBeenCalledTimes(1);
    expect((svc as any).gapRootRanges.get(oldRoot)).toEqual({ min: 11000000000n, max: 12900000000n });
    // unchanged root: the next recheck is stat-only
    probe.mockClear();
    (svc as any).gapRootRangesAt = 0;
    await svc.refreshGapRootRanges();
    expect(probe).not.toHaveBeenCalled();
  });

  it('a corrupt cache file is ignored, rewritten, and routing still works', async () => {
    await fs.writeFile(cacheFile, '{ definitely not json');
    const svc = await boot();
    const probe = jest.spyOn(svc as any, 'probeGapRootRange');
    await svc.initialize();
    await untilActive(svc);
    await svc.refreshGapRootRanges();
    expect(probe).toHaveBeenCalledTimes(2);
    expect((await loadRootRangeCache(cacheFile)).size).toBe(2);
    (svc as any).instanceLookupTimeoutMs = 10_000;
    expect(await svc.getActivitiesByInstanceId(ID_NEW, 'D2')).toHaveLength(2);
  });

  it('an unwritable cache location costs nothing but persistence', async () => {
    const dir = path.join(tmp, 'cache_is_a_dir');
    await fs.mkdir(dir, { recursive: true });
    const svc = await boot({ cache: dir });
    await svc.initialize();
    await untilActive(svc);
    await svc.refreshGapRootRanges();
    (svc as any).instanceLookupTimeoutMs = 10_000;
    expect(await svc.getActivitiesByInstanceId(ID_NEW, 'D2')).toHaveLength(2);
  });

  it('PGCR_ROOT_RANGE_CACHE=off disables persistence and the default lives in the temp directory', async () => {
    const off = await boot({ cache: 'off' });
    expect((off as any).rootRangeCachePath).toBe('');
    await off.initialize();
    await untilActive(off);
    await off.refreshGapRootRanges();
    expect(await fs.readdir(tmp).then((n) => n.filter((f) => f === 'off'))).toEqual([]);

    delete process.env.PGCR_ROOT_RANGE_CACHE;
    const dflt = new ArchiveService(leanPath, '', '', '', '', oldRoot, true, '', false, '', []);
    expect(path.dirname((dflt as any).rootRangeCachePath)).toBe(os.tmpdir());
  });

  it('a root whose probe fails is not re-probed on every recheck, and stays queryable', async () => {
    const svc = await boot({ cache: 'off' });
    jest.spyOn(svc as any, 'probeGapRootRange').mockRejectedValue(new Error('probe boom'));
    await svc.initialize();
    await svc.refreshGapRootRanges();
    const probe = svc as any;
    expect(probe.gapRootRanges.size).toBe(0);
    const spy = jest.spyOn(svc as any, 'probeGapRootRange');
    spy.mockClear();
    probe.gapRootRangesAt = 0;
    await svc.refreshGapRootRanges();
    expect(spy).not.toHaveBeenCalled(); // inside the backoff window
    probe.instanceLookupTimeoutMs = 10_000;
    expect(await svc.getActivitiesByInstanceId(ID_NEW, 'D2')).toHaveLength(2); // unknown roots are still queried
  });
});
