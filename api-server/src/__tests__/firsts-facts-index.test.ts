import fs from 'fs';
import os from 'os';
import path from 'path';
import { DuckDBInstance } from '@duckdb/node-api';
import {
  buildFirstsFacts,
  listSourceFiles,
  readManifest,
  validateSegment,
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
