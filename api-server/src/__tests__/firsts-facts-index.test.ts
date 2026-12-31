import fs from 'fs';
import os from 'os';
import path from 'path';
import { DuckDBInstance } from '@duckdb/node-api';
import {
  buildFirstsFacts,
  listSourceFiles,
  readManifest,
  validateSegment,
  acquireLock,
  FIRSTS_BUCKETS,
} from '../services/firsts-facts-index';
import { isFirstsCandidate, D1_RAID_HASHES, D2_RAID_DUNGEON_HASHES } from '../services/firsts-activity-filters';

type Row = {
  instance_id: number;
  period: string;
  activity_hash: number;
  mode: number;
  membership_id: string;
  membership_type: number;
  character_id: string;
  completed: boolean | null;
  deaths: number | null;
};

async function sql(q: string): Promise<any[][]> {
  const inst = await DuckDBInstance.create(':memory:');
  const c = await inst.connect();
  const r = await c.runAndReadAll(q);
  return r.getRows();
}

const lit = (v: unknown) => (v === null ? 'NULL' : typeof v === 'string' ? "'" + v + "'" : String(v));

/** Write a fixture root whose files are bucketed by the archive rule. */
async function writeRoot(dir: string, game: 'D1' | 'D2', rows: Row[]): Promise<void> {
  const values = rows
    .map((r) => '(' + [r.instance_id, r.period, r.activity_hash, r.mode, r.membership_id, r.membership_type, r.character_id, r.completed, r.deaths].map(lit).join(',') + ')')
    .join(',');
  const base = game === 'D1' ? path.join(dir, 'act') : dir;
  fs.mkdirSync(base, { recursive: true });
  await sql(
    'CREATE TABLE t(instance_id BIGINT, period VARCHAR, activity_hash UINTEGER, mode SMALLINT, membership_id VARCHAR, membership_type TINYINT, character_id VARCHAR, completed BOOLEAN, deaths INTEGER, duration_seconds INTEGER);' +
      (rows.length ? 'INSERT INTO t SELECT *, 600 FROM (VALUES ' + values + ');' : '')
  ).catch(() => undefined);
  // Use one connection for create + copy.
  const inst = await DuckDBInstance.create(':memory:');
  const c = await inst.connect();
  await c.run(
    'CREATE TABLE t(instance_id BIGINT, period VARCHAR, activity_hash UINTEGER, mode SMALLINT, membership_id VARCHAR, membership_type TINYINT, character_id VARCHAR, completed BOOLEAN, deaths INTEGER, duration_seconds INTEGER)'
  );
  if (rows.length) await c.run('INSERT INTO t SELECT *, 600 FROM (VALUES ' + values + ')');
  await c.run(
    "COPY (SELECT * FROM t) TO '" + base.replace(/\\/g, '/') + "' (FORMAT parquet, PARTITION_BY (b))"
  ).catch(async () => undefined);
}

async function writeRootPartitioned(dir: string, game: 'D1' | 'D2', rows: Row[]): Promise<void> {
  const base = game === 'D1' ? path.join(dir, 'act') : dir;
  fs.mkdirSync(base, { recursive: true });
  const inst = await DuckDBInstance.create(':memory:');
  const c = await inst.connect();
  await c.run(
    'CREATE TABLE t(instance_id BIGINT, period VARCHAR, activity_hash UINTEGER, mode SMALLINT, membership_id VARCHAR, membership_type TINYINT, character_id VARCHAR, completed BOOLEAN, deaths INTEGER, duration_seconds INTEGER)'
  );
  for (const r of rows) {
    await c.run(
      'INSERT INTO t VALUES (' + [r.instance_id, r.period, r.activity_hash, r.mode, r.membership_id, r.membership_type, r.character_id, r.completed, r.deaths].map(lit).join(',') + ', 600)'
    );
  }
  const buckets = (await c.runAndReadAll("SELECT DISTINCT CAST(hash(CAST(membership_id AS VARCHAR)) % 256 AS INTEGER) FROM t")).getRows();
  for (const [b] of buckets) {
    const d = path.join(base, 'mid_bucket=' + b);
    fs.mkdirSync(d, { recursive: true });
    await c.run(
      "COPY (SELECT * FROM t WHERE CAST(hash(CAST(membership_id AS VARCHAR)) % 256 AS INTEGER) = " + b + ") TO '" +
        path.join(d, 'instances.parquet').replace(/\\/g, '/') + "' (FORMAT parquet)"
    );
  }
}

async function readAll(out: string, game: string): Promise<any[]> {
  const glob = path.join(out, game, 'seg=*', 'b=*', '*.parquet').replace(/\\/g, '/');
  const r = await sql("SELECT * FROM read_parquet('" + glob + "', hive_partitioning=true) ORDER BY instance_id, membership_id");
  return r;
}

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'firsts-facts-'));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('Firsts filters', () => {
  test('D1 uses raid hashes only', () => {
    expect(D1_RAID_HASHES).toHaveLength(25);
    expect(isFirstsCandidate('D1', 3801607287, 4)).toBe(true);
    expect(isFirstsCandidate('D1', 123, 4)).toBe(false);
  });
  test('D2 uses modes 4/82 or known raid/dungeon hashes, Pantheon included', () => {
    expect(isFirstsCandidate('D2', 1, 4)).toBe(true);
    expect(isFirstsCandidate('D2', 1, 82)).toBe(true);
    expect(isFirstsCandidate('D2', 1, 6)).toBe(false);
    expect(isFirstsCandidate('D2', 2032534090, 6)).toBe(true); // Shattered Throne special case
    expect(isFirstsCandidate('D2', 4169648176, 0)).toBe(true); // legacy Pantheon
    expect(isFirstsCandidate('D2', 2530656885, 0)).toBe(true); // MoT Pantheon
    expect(D2_RAID_DUNGEON_HASHES).toHaveLength(123);
  });
});

describe('bucket rule', () => {
  test('matches the archive mid_bucket folders for known accounts (hash of the id as text)', async () => {
    // Known placements measured on the archive: these accounts live in these mid_bucket folders.
    const known: Array<[string, number]> = [
      ['4611686018429785995', 90],
      ['4611686018452484164', 171],
      ['4611686018465122437', 50],
    ];
    for (const [id, bucket] of known) {
      const r = await sql("SELECT CAST(hash(CAST('" + id + "' AS VARCHAR)) % " + FIRSTS_BUCKETS + ' AS INTEGER)');
      expect(Number(r[0][0])).toBe(bucket);
    }
    const wrong = await sql("SELECT CAST(hash(CAST(4611686018429785995 AS BIGINT)) % 256 AS INTEGER)");
    expect(Number(wrong[0][0])).not.toBe(90);
  });
});

describe('facts build', () => {
  const d2: Row[] = [
    // instance 100: three players, one death -> not flawless, roster 3
    { instance_id: 100, period: '2025-01-01T00:00:00Z', activity_hash: 2122313384, mode: 4, membership_id: '1001', membership_type: 3, character_id: 'c1', completed: true, deaths: 0 },
    { instance_id: 100, period: '2025-01-01T00:00:00Z', activity_hash: 2122313384, mode: 4, membership_id: '1002', membership_type: 3, character_id: 'c2', completed: true, deaths: 1 },
    { instance_id: 100, period: '2025-01-01T00:00:00Z', activity_hash: 2122313384, mode: 4, membership_id: '1003', membership_type: 1, character_id: 'c3', completed: true, deaths: 0 },
    // instance 101: solo, zero deaths, plus a duplicate row for the same participant
    { instance_id: 101, period: '2025-01-02T00:00:00Z', activity_hash: 2032534090, mode: 6, membership_id: '1001', membership_type: 3, character_id: 'c1', completed: true, deaths: 0 },
    { instance_id: 101, period: '2025-01-02T00:00:00Z', activity_hash: 2032534090, mode: 6, membership_id: '1001', membership_type: 3, character_id: 'c1', completed: true, deaths: 0 },
    // instance 102: not a raid or dungeon -> excluded
    { instance_id: 102, period: '2025-01-03T00:00:00Z', activity_hash: 555, mode: 3, membership_id: '1001', membership_type: 3, character_id: 'c1', completed: true, deaths: 2 },
    // instance 103: dungeon mode, two players, zero deaths -> fireteam flawless
    { instance_id: 103, period: '2025-01-04T00:00:00Z', activity_hash: 777, mode: 82, membership_id: '1002', membership_type: 3, character_id: 'c2', completed: false, deaths: 0 },
    { instance_id: 103, period: '2025-01-04T00:00:00Z', activity_hash: 777, mode: 82, membership_id: '1004', membership_type: 2, character_id: 'c4', completed: false, deaths: 0 },
  ];

  test('filters, groups roster and team deaths, buckets and publishes', async () => {
    const root = path.join(tmp, 'd2root');
    await writeRootPartitioned(root, 'D2', d2);
    const out = path.join(tmp, 'out');
    const m = await buildFirstsFacts({ out, roots: [{ game: 'D2', name: 'r1', path: root }], threads: 1 });
    expect(m.segments).toHaveLength(1);
    const seg = m.segments[0];
    expect(seg.sourceRows).toBe(8);
    expect(seg.rows).toBe(6); // 8 source rows - 1 non raid/dungeon - 1 duplicate
    expect(seg.instances).toBe(3);
    expect(validateSegment(out, seg)).toBeNull();

    const rows = await readAll(out, 'D2');
    const byInst = (id: number) => rows.filter((r) => Number(r[1]) === id);
    expect(byInst(100).map((r) => [Number(r[12]), Number(r[13])])).toEqual([[3, 1], [3, 1], [3, 1]]);
    expect(byInst(101).map((r) => [Number(r[12]), Number(r[13])])).toEqual([[1, 0]]);
    expect(byInst(103).map((r) => [Number(r[12]), Number(r[13])])).toEqual([[2, 0], [2, 0]]);
    expect(byInst(102)).toHaveLength(0);

    // Every row is in the bucket given by the archive rule.
    const bad = await sql(
      "SELECT count(*) FROM read_parquet('" + path.join(out, 'D2', 'seg=*', 'b=*', '*.parquet').replace(/\\/g, '/') +
        "', hive_partitioning=true) WHERE CAST(hash(CAST(membership_id AS VARCHAR)) % 256 AS INTEGER) <> b"
    );
    expect(Number(bad[0][0])).toBe(0);
  });

  test('resumes after a crash without rereading finished chunks, and extends with a new root', async () => {
    const root = path.join(tmp, 'd2root');
    await writeRootPartitioned(root, 'D2', d2);
    const out = path.join(tmp, 'out');
    await expect(
      buildFirstsFacts({ out, roots: [{ game: 'D2', name: 'r1', path: root }], threads: 1, chunkFiles: 1, failAfterChunks: 1 })
    ).rejects.toThrow('simulated crash');
    expect(readManifest(out)).toBeNull();
    const progress = JSON.parse(fs.readFileSync(path.join(out, '_build', 'progress.json'), 'utf8'));
    expect(progress.roots['D2:r1'].extractDone).toHaveLength(1);

    const logs: string[] = [];
    const m = await buildFirstsFacts({ out, roots: [{ game: 'D2', name: 'r1', path: root }], threads: 1, chunkFiles: 1, log: (s) => logs.push(s) });
    expect(logs.some((l) => l.includes('resuming'))).toBe(true);
    expect(logs.filter((l) => l.startsWith('extract')).length).toBe(listSourceFiles({ game: 'D2', name: 'r1', path: root }).length - 1);
    expect(m.segments[0].rows).toBe(6);

    // Extend: a second root becomes a second segment; the first is skipped as already valid.
    const root2 = path.join(tmp, 'd2root2');
    await writeRootPartitioned(root2, 'D2', d2.slice(0, 3));
    const logs2: string[] = [];
    const m2 = await buildFirstsFacts({
      out,
      roots: [{ game: 'D2', name: 'r1', path: root }, { game: 'D2', name: 'r2', path: root2 }],
      threads: 1,
      log: (s) => logs2.push(s),
    });
    expect(m2.segments.map((s) => s.root).sort()).toEqual(['r1', 'r2']);
    expect(logs2.some((l) => l.includes('r1 already published and valid'))).toBe(true);
    expect(m2.segments.find((s) => s.root === 'r2')!.rows).toBe(3);
  });

  test('D1 root keeps only D1 raid hashes and keeps a false completed flag as a fact', async () => {
    const d1: Row[] = [
      { instance_id: 5001146524, period: '2016-06-01 00:00:00', activity_hash: 3801607287, mode: 6, membership_id: '2001', membership_type: 1, character_id: 'k1', completed: false, deaths: 3 },
      { instance_id: 5001146524, period: '2016-06-01 00:00:00', activity_hash: 3801607287, mode: 6, membership_id: '2002', membership_type: 1, character_id: 'k2', completed: false, deaths: 0 },
      { instance_id: 5001146525, period: '2016-06-02 00:00:00', activity_hash: 999, mode: 4, membership_id: '2001', membership_type: 1, character_id: 'k1', completed: true, deaths: 0 },
    ];
    const root = path.join(tmp, 'd1root');
    await writeRootPartitioned(root, 'D1', d1);
    const out = path.join(tmp, 'out');
    const m = await buildFirstsFacts({ out, roots: [{ game: 'D1', name: 'b6', path: root }], threads: 1 });
    expect(m.segments[0].rows).toBe(2);
    const rows = await readAll(out, 'D1');
    expect(rows.every((r) => r[9] === false)).toBe(true);
    expect(rows.map((r) => Number(r[12]))).toEqual([2, 2]);
    expect(rows.map((r) => Number(r[13]))).toEqual([3, 3]);
  });
});

describe('review fixes', () => {
  const raid = 2122313384;

  async function writeTypedRoot(dir: string, periodType: string, rows: Array<[number, string, string, string, number | null]>): Promise<void> {
    const inst = await DuckDBInstance.create(':memory:');
    const c = await inst.connect();
    await c.run("SET TimeZone='UTC'");
    await c.run(
      'CREATE TABLE t(instance_id BIGINT, period ' + periodType + ', activity_hash UINTEGER, mode SMALLINT, membership_id VARCHAR, membership_type TINYINT, character_id VARCHAR, completed BOOLEAN, deaths INTEGER, duration_seconds INTEGER)'
    );
    for (const [iid, period, mid, ch, deaths] of rows) {
      await c.run(
        "INSERT INTO t VALUES (" + iid + ", '" + period + "'::" + periodType + ", " + raid + ", 4, '" + mid + "', 3, '" + ch + "', true, " + (deaths === null ? 'NULL' : deaths) + ', 600)'
      );
    }
    const buckets = (await c.runAndReadAll("SELECT DISTINCT CAST(hash(CAST(membership_id AS VARCHAR)) % 256 AS INTEGER) FROM t")).getRows();
    for (const [b] of buckets) {
      const d = path.join(dir, 'mid_bucket=' + b);
      fs.mkdirSync(d, { recursive: true });
      await c.run(
        "COPY (SELECT * FROM t WHERE CAST(hash(CAST(membership_id AS VARCHAR)) % 256 AS INTEGER) = " + b + ") TO '" +
          path.join(d, 'instances.parquet').replace(/\\/g, '/') + "' (FORMAT parquet)"
      );
    }
  }

  async function periods(out: string): Promise<Array<[string, string, string]>> {
    const glob = path.join(out, 'D2', 'seg=*', 'b=*', '*.parquet').replace(/\\/g, '/');
    const r = await sql(
      "SELECT instance_id::VARCHAR, typeof(period), strftime(period, '%Y-%m-%dT%H:%M:%S') FROM read_parquet('" + glob + "') ORDER BY instance_id"
    );
    return r.map((x) => [String(x[0]), String(x[1]), String(x[2])]);
  }

  test('stores period as a UTC timestamp that a non-UTC zone cannot shift', async () => {
    const saved = process.env.TZ;
    try {
      for (const tz of ['America/New_York', 'Asia/Tokyo', 'Pacific/Honolulu']) {
        process.env.TZ = tz;
        const root = path.join(tmp, 'tz-' + tz.replace(/\//g, '_'));
        await writeTypedRoot(root, 'TIMESTAMPTZ', [
          [200, '2025-03-23 02:22:10+00', '1001', 'c1', 0],
          [201, '2025-01-01 00:30:00+00', '1002', 'c2', 1],
        ]);
        const out = root + '-out';
        await buildFirstsFacts({ out, roots: [{ game: 'D2', name: 'tz', path: root }], threads: 1 });
        expect(await periods(out)).toEqual([
          ['200', 'TIMESTAMP', '2025-03-23T02:22:10'],
          ['201', 'TIMESTAMP', '2025-01-01T00:30:00'],
        ]);
      }
      // VARCHAR periods with Z or an offset land on the same UTC instant; D1-style TIMESTAMP is kept as stored.
      process.env.TZ = 'America/New_York';
      const vroot = path.join(tmp, 'tz-varchar');
      await writeTypedRoot(vroot, 'VARCHAR', [
        [300, '2025-03-23T02:22:10.000Z', '1001', 'c1', 0],
        [301, '2025-03-22T22:22:10-04:00', '1002', 'c2', 0],
      ]);
      const vout = vroot + '-out';
      await buildFirstsFacts({ out: vout, roots: [{ game: 'D2', name: 'v', path: vroot }], threads: 1 });
      expect(await periods(vout)).toEqual([
        ['300', 'TIMESTAMP', '2025-03-23T02:22:10'],
        ['301', 'TIMESTAMP', '2025-03-23T02:22:10'],
      ]);
      const droot = path.join(tmp, 'tz-d1');
      fs.mkdirSync(path.join(droot, 'act'), { recursive: true });
      const inst = await DuckDBInstance.create(':memory:');
      const c = await inst.connect();
      const d = path.join(droot, 'act', 'mid_bucket=0');
      fs.mkdirSync(d, { recursive: true });
      await c.run(
        "COPY (SELECT 5001146524::BIGINT AS instance_id, TIMESTAMP '2016-12-31 23:30:00' AS period, 3801607287::UINTEGER AS activity_hash, 4::SMALLINT AS mode, '2001' AS membership_id, 1::TINYINT AS membership_type, 'k1' AS character_id, false AS completed, 2 AS deaths) TO '" +
          path.join(d, 'instances.parquet').replace(/\\/g, '/') + "' (FORMAT parquet)"
      );
      const dout = path.join(tmp, 'tz-d1-out');
      await buildFirstsFacts({ out: dout, roots: [{ game: 'D1', name: 'b6', path: droot }], threads: 1 });
      const dg = path.join(dout, 'D1', 'seg=*', 'b=*', '*.parquet').replace(/\\/g, '/');
      const dr = await sql("SELECT typeof(period), strftime(period, '%Y-%m-%dT%H:%M:%S') FROM read_parquet('" + dg + "')");
      expect([String(dr[0][0]), String(dr[0][1])]).toEqual(['TIMESTAMP', '2016-12-31T23:30:00']);
    } finally {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
    }
  }, 60000);

  test('team deaths sums deaths, counting each membership once and summing its character rows', async () => {
    const root = path.join(tmp, 'sum-root');
    await writeTypedRoot(root, 'VARCHAR', [
      [400, '2025-03-23T02:22:10.000Z', '1001', 'c1', 2],
      [400, '2025-03-23T02:22:10.000Z', '1002', 'c2', 3],
      // same membership, second character row with its own deaths: summed, membership counted once
      [400, '2025-03-23T02:22:10.000Z', '1002', 'c9', 4],
      // exact repeat of one character row: collapsed, not double counted
      [400, '2025-03-23T02:22:10.000Z', '1001', 'c1', 2],
      [400, '2025-03-23T02:22:10.000Z', '1003', 'c3', 0],
    ]);
    const out = path.join(tmp, 'sum-out');
    const m = await buildFirstsFacts({ out, roots: [{ game: 'D2', name: 's', path: root }], threads: 1 });
    expect(m.segments[0].rows).toBe(4);
    const glob = path.join(out, 'D2', 'seg=*', 'b=*', '*.parquet').replace(/\\/g, '/');
    const r = await sql("SELECT DISTINCT roster_size, team_deaths FROM read_parquet('" + glob + "')");
    expect(r.map((x) => [Number(x[0]), Number(x[1])])).toEqual([[3, 9]]);
  }, 60000);

  test('records the DuckDB version and refuses to extend an index built with another version', async () => {
    const root = path.join(tmp, 'ver-root');
    await writeTypedRoot(root, 'VARCHAR', [[500, '2025-03-23T02:22:10.000Z', '1001', 'c1', 0]]);
    const out = path.join(tmp, 'ver-out');
    const m = await buildFirstsFacts({ out, roots: [{ game: 'D2', name: 'a', path: root }], threads: 1 });
    const v = String((await sql('SELECT version()'))[0][0]);
    expect(m.duckdbVersion).toBe(v);
    const mp = path.join(out, 'manifest.json');
    const saved = JSON.parse(fs.readFileSync(mp, 'utf8'));
    saved.duckdbVersion = 'v0.0.0-other';
    fs.writeFileSync(mp, JSON.stringify(saved));
    const root2 = path.join(tmp, 'ver-root2');
    await writeTypedRoot(root2, 'VARCHAR', [[501, '2025-03-23T02:22:10.000Z', '1001', 'c1', 0]]);
    await expect(
      buildFirstsFacts({ out, roots: [{ game: 'D2', name: 'a', path: root }, { game: 'D2', name: 'b', path: root2 }], threads: 1 })
    ).rejects.toThrow('DuckDB v0.0.0-other');
  }, 60000);

  test('lock is exclusive and a stale lock from a dead process is replaced', () => {
    const lock = path.join(tmp, 'lock.json');
    acquireLock(lock);
    expect(() => acquireLock(lock)).toThrow('Another Firsts facts build is running');
    fs.writeFileSync(lock, JSON.stringify({ pid: 2147483000, at: new Date().toISOString() }));
    acquireLock(lock);
    expect(JSON.parse(fs.readFileSync(lock, 'utf8')).pid).toBe(process.pid);
  });
});
