/**
 * Guardian Firsts facts index builder (offline tool).
 *
 * One row per participant per raid/dungeon instance, built separately for D1 and D2.
 * Facts only: PR 2 decides clears, solo and flawless from these rows.
 *
 * Output layout under --out:
 *   manifest.json                         published atomically; segments, files, rows, sha256
 *   <game>/seg=<root name>/b=<bucket>/data_0.parquet
 *   _build/progress.json                  resumable stage state
 *   _build/heartbeat.json                 updated while a build runs
 *   _build/<game>/seg=<root name>/...     staging for unfinished roots
 *   _build/tmp/                           DuckDB spill
 *
 * Bucket rule: b = hash(CAST(membership_id AS VARCHAR)) % 256, the same rule the
 * archive uses for mid_bucket (hash of the membership id as text, not as a number).
 * Rows are sorted by membership_id, period, instance_id inside each bucket.
 *
 * Each source root is read exactly once, in the extract stage, one source bucket
 * file per chunk. Later stages read only the extracted raid/dungeon rows.
 * A root is one segment, so adding a new archive root only builds that segment.
 */
import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { DuckDBInstance, DuckDBConnection } from '@duckdb/node-api';
import {
  FIRSTS_FILTER_VERSION,
  firstsCandidateSql,
  type FirstsGame,
} from './firsts-activity-filters';

export const FIRSTS_FACTS_FORMAT_VERSION = 2;
export const FIRSTS_BUCKETS = 256;

export interface RootSpec {
  game: FirstsGame;
  name: string;
  path: string;
}

export interface BuildOptions {
  out: string;
  roots: RootSpec[];
  threads?: number;
  memoryLimit?: string;
  /** Source bucket files per extract chunk. */
  chunkFiles?: number;
  /** Discard unfinished staging and start unfinished roots again. */
  restart?: boolean;
  log?: (msg: string) => void;
  /** Test hook: throw after this many committed extract chunks. */
  failAfterChunks?: number;
}

interface FileRecord { file: string; rows: number; bytes: number; sha256: string }
interface SegmentRecord {
  game: FirstsGame;
  root: string;
  sourceSignature: string;
  sourceFiles: number;
  sourceRows: number;
  candidateRows: number;
  rows: number;
  instances: number;
  builtAt: string;
  files: FileRecord[];
}
export interface FactsManifest {
  formatVersion: number;
  filterVersion: number;
  buckets: number;
  bucketRule: string;
  /** DuckDB version() that built the index; the bucket rule depends on its hash(). */
  duckdbVersion: string;
  publishedAt: string;
  segments: SegmentRecord[];
}

interface RootProgress {
  game: FirstsGame;
  root: string;
  sourceSignature: string;
  stage: 'extract' | 'group' | 'bucket' | 'done';
  extractDone: number[];
  groupDone: boolean;
  bucketsDone: number[];
  sourceRows: number;
  candidateRows: number;
}

interface Progress {
  formatVersion: number;
  filterVersion: number;
  roots: Record<string, RootProgress>;
  /** DuckDB version that wrote the staged work; staged buckets must not mix versions. */
  duckdbVersion?: string;
}

export const BUCKET_RULE = 'hash(CAST(membership_id AS VARCHAR)) % 256';

const sqlStr = (s: string) => "'" + s.replace(/'/g, "''") + "'";
const fwd = (p: string) => p.replace(/\\/g, '/');

export function atomicWriteJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (e) {
      if (i >= 20) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

export function sha256File(file: string): string {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(4 * 1024 * 1024);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      h.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

/** Source bucket files of a root: <root>/act/mid_bucket=N (D1) or <root>/mid_bucket=N (D2). */
export function listSourceFiles(root: RootSpec): { bucket: number; file: string }[] {
  const base = root.game === 'D1' ? path.join(root.path, 'act') : root.path;
  if (!fs.existsSync(base)) throw new Error('Root folder missing: ' + root.name);
  const out: { bucket: number; file: string }[] = [];
  for (const ent of fs.readdirSync(base, { withFileTypes: true })) {
    const m = /^mid_bucket=(\d+)$/.exec(ent.name);
    if (!m || !ent.isDirectory()) continue;
    const f = path.join(base, ent.name, 'instances.parquet');
    if (fs.existsSync(f)) out.push({ bucket: Number(m[1]), file: f });
  }
  return out.sort((a, b) => a.bucket - b.bucket);
}

export function sourceSignature(files: { file: string }[]): string {
  const h = crypto.createHash('sha256');
  for (const f of files) {
    const st = fs.statSync(f.file);
    h.update(path.basename(path.dirname(f.file)) + ':' + st.size + ':' + Math.round(st.mtimeMs) + '\n');
  }
  return h.digest('hex');
}

async function openDb(opts: BuildOptions): Promise<{ conn: DuckDBConnection; close: () => void }> {
  const tmp = path.join(opts.out, '_build', 'tmp');
  fs.mkdirSync(tmp, { recursive: true });
  const inst = await DuckDBInstance.create(':memory:', {
    threads: String(Math.max(1, opts.threads ?? 2)),
    memory_limit: opts.memoryLimit ?? '2GB',
    temp_directory: fwd(tmp),
    preserve_insertion_order: 'false',
  });
  const conn = await inst.connect();
  // Periods are stored as UTC wall-clock timestamps; never let the session or machine zone shift them.
  await conn.run("SET TimeZone='UTC'");
  return { conn, close: () => { try { conn.closeSync(); } catch { /* ignore */ } } };
}

async function rows(conn: DuckDBConnection, sql: string): Promise<any[][]> {
  const r = await conn.runAndReadAll(sql);
  return r.getRows();
}

async function scalar(conn: DuckDBConnection, sql: string): Promise<number> {
  const r = await rows(conn, sql);
  return Number(r[0]?.[0] ?? 0);
}

function heartbeat(out: string, info: Record<string, unknown>): void {
  atomicWriteJson(path.join(out, '_build', 'heartbeat.json'), {
    pid: process.pid,
    at: new Date().toISOString(),
    rssMB: Math.round(process.memoryUsage().rss / 1048576),
    ...info,
  });
}

function segKey(r: { game: FirstsGame; name: string }): string {
  return r.game + ':' + r.name;
}

function stagingDir(out: string, r: RootSpec): string {
  return path.join(out, '_build', r.game, 'seg=' + r.name);
}

function publishedDir(out: string, game: FirstsGame, name: string): string {
  return path.join(out, game, 'seg=' + name);
}

export function readManifest(out: string): FactsManifest | null {
  return readJson<FactsManifest>(path.join(out, 'manifest.json'));
}

/** Validate a published segment before trusting it: every file present, size and sha256 match. */
export function validateSegment(out: string, seg: SegmentRecord): string | null {
  for (const f of seg.files) {
    const p = path.join(out, f.file);
    if (!fs.existsSync(p)) return 'missing ' + f.file;
    if (fs.statSync(p).size !== f.bytes) return 'size mismatch ' + f.file;
    if (sha256File(p) !== f.sha256) return 'sha256 mismatch ' + f.file;
  }
  const total = seg.files.reduce((s, f) => s + f.rows, 0);
  if (total !== seg.rows) return 'row count mismatch in segment ' + seg.root;
  return null;
}

function rmDir(p: string): void {
  fs.rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

/**
 * Period as a UTC TIMESTAMP (no time zone attached), independent of session and machine zone.
 * - TIMESTAMP (D1 roots): stored as UTC wall-clock; kept as is.
 * - VARCHAR (D2 roots): ISO text. Text with Z or an offset is converted to UTC; text without a zone is read as UTC.
 * - TIMESTAMP WITH TIME ZONE: converted to UTC.
 */
export function periodUtcSql(periodType: string): string {
  if (periodType.includes('WITH TIME ZONE') || periodType === 'TIMESTAMPTZ') {
    return "CASE WHEN period IS NULL THEN NULL ELSE CAST(period AT TIME ZONE 'UTC' AS TIMESTAMP) END";
  }
  if (periodType.startsWith('TIMESTAMP')) return 'CAST(period AS TIMESTAMP)';
  const txt = 'CAST(period AS VARCHAR)';
  return (
    'CASE WHEN period IS NULL THEN NULL ' +
    "WHEN regexp_matches(" + txt + ", '(Z|[+-][0-9]{2}(:?[0-9]{2})?)$') " +
    "THEN CAST(CAST(" + txt + " AS TIMESTAMPTZ) AT TIME ZONE 'UTC' AS TIMESTAMP) " +
    'ELSE CAST(' + txt + ' AS TIMESTAMP) END'
  );
}

/** Columns kept from the source. Optional columns are filled with NULL when a root lacks them. */
async function extractChunk(
  conn: DuckDBConnection,
  root: RootSpec,
  files: { bucket: number; file: string }[],
  dest: string
): Promise<{ sourceRows: number; candidateRows: number }> {
  const list = files.map((f) => sqlStr(fwd(f.file))).join(', ');
  const desc = await rows(conn, 'DESCRIBE SELECT * FROM read_parquet([' + list + '], union_by_name=true)');
  const cols = new Set(desc.map((d) => String(d[0])));
  const opt = (c: string, t: string) => (cols.has(c) ? c : 'CAST(NULL AS ' + t + ') AS ' + c);
  const periodType = String(desc.find((d) => String(d[0]) === 'period')?.[1] ?? '').toUpperCase();
  const period = periodUtcSql(periodType) + ' AS period';
  const where = firstsCandidateSql(root.game);
  const sourceRows = await scalar(conn, 'SELECT count(*) FROM read_parquet([' + list + '], union_by_name=true)');
  const tmp = dest + '.tmp';
  await conn.run(
    'COPY (SELECT ' + sqlStr(root.game) + ' AS game, CAST(instance_id AS BIGINT) AS instance_id, ' + period + ', ' +
      'CAST(activity_hash AS UBIGINT) AS activity_hash, ' + opt('director_activity_hash', 'UBIGINT') + ', ' +
      'CAST(mode AS SMALLINT) AS mode, CAST(membership_id AS VARCHAR) AS membership_id, ' +
      'CAST(membership_type AS TINYINT) AS membership_type, CAST(character_id AS VARCHAR) AS character_id, ' +
      'CAST(completed AS BOOLEAN) AS completed, CAST(deaths AS INTEGER) AS deaths, ' +
      opt('duration_seconds', 'INTEGER') + ' ' +
      'FROM read_parquet([' + list + '], union_by_name=true) WHERE ' + where +
      ') TO ' + sqlStr(fwd(tmp)) + " (FORMAT parquet, COMPRESSION zstd)"
  );
  fs.renameSync(tmp, dest);
  const candidateRows = await scalar(conn, 'SELECT count(*) FROM read_parquet(' + sqlStr(fwd(dest)) + ')');
  return { sourceRows, candidateRows };
}

/**
 * Group stage: dedupe repeated participant rows, then compute roster size (distinct
 * membership ids) and team deaths (sum of deaths over the instance's participants).
 *
 * Duplicate handling, per instance and membership, deterministic:
 * - Rows with the same instance, membership and character are repeats: one is kept,
 *   preferring a completed row, then the higher deaths.
 * - Rows of the same membership with different character ids are all kept as stored rows.
 *   For team deaths, that membership contributes the SUM of deaths over its kept rows.
 *   Roster size still counts the membership once.
 * - A missing deaths value counts as 0 in the sum; deaths_missing counts memberships
 *   whose kept rows all have no deaths value.
 * Done per instance band so memory stays bounded; an instance never spans bands of
 * different roots because roots are instance-id ranges.
 */
async function groupStage(conn: DuckDBConnection, root: RootSpec, staging: string, bands: number): Promise<void> {
  const ex = fwd(path.join(staging, 'extract', '*.parquet'));
  const gdir = path.join(staging, 'grouped');
  rmDir(gdir);
  fs.mkdirSync(gdir, { recursive: true });
  for (let band = 0; band < bands; band++) {
    const dest = path.join(gdir, 'band=' + band + '.parquet');
    await conn.run(
      'COPY (WITH src AS (SELECT * FROM read_parquet(' + sqlStr(ex) + ') WHERE instance_id % ' + bands + ' = ' + band + '), ' +
        'd AS (SELECT * FROM src QUALIFY row_number() OVER (PARTITION BY instance_id, membership_id, character_id ORDER BY completed DESC NULLS LAST, deaths DESC NULLS LAST) = 1), ' +
        "p AS (SELECT instance_id, membership_id, CASE WHEN count(deaths) = 0 THEN NULL ELSE sum(deaths) END AS deaths FROM d WHERE membership_id IS NOT NULL AND membership_id <> '' AND membership_id <> '0' GROUP BY instance_id, membership_id), " +
        'g AS (SELECT instance_id, count(*)::INTEGER AS roster_size, CAST(sum(coalesce(deaths, 0)) AS INTEGER) AS team_deaths, ' +
        'count(*) FILTER (WHERE deaths IS NULL)::INTEGER AS deaths_missing FROM p GROUP BY instance_id) ' +
        'SELECT d.*, coalesce(g.roster_size, 0) AS roster_size, coalesce(g.team_deaths, 0) AS team_deaths, coalesce(g.deaths_missing, 0) AS deaths_missing ' +
        'FROM d LEFT JOIN g USING (instance_id)) TO ' + sqlStr(fwd(dest)) + " (FORMAT parquet, COMPRESSION zstd)"
    );
  }
}

async function bucketStage(conn: DuckDBConnection, staging: string): Promise<void> {
  const g = fwd(path.join(staging, 'grouped', '*.parquet'));
  const dir = path.join(staging, 'buckets');
  rmDir(dir);
  fs.mkdirSync(dir, { recursive: true });
  await conn.run(
    'COPY (SELECT game, instance_id, period, activity_hash, director_activity_hash, mode, membership_id, membership_type, ' +
      'character_id, completed, deaths, duration_seconds, roster_size, team_deaths, deaths_missing, ' +
      'CAST(hash(CAST(membership_id AS VARCHAR)) % ' + FIRSTS_BUCKETS + ' AS INTEGER) AS b ' +
      'FROM read_parquet(' + sqlStr(g) + ') ORDER BY b, membership_id, period, instance_id) TO ' + sqlStr(fwd(dir)) +
      " (FORMAT parquet, COMPRESSION zstd, PARTITION_BY (b))"
  );
}

/** Create the lock atomically (exclusive create), so two builds started together cannot both proceed. */
export function acquireLock(lockFile: string): void {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockFile, 'wx');
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
      fs.closeSync(fd);
      return;
    } catch (e: any) {
      if (e?.code !== 'EEXIST') throw e;
      const lock = readJson<{ pid: number }>(lockFile);
      if (!lock) {
        // Either another build is writing the lock right now, or a crash left an empty file.
        const age = Date.now() - fs.statSync(lockFile).mtimeMs;
        if (age < 60_000) throw new Error('Another Firsts facts build is running');
      } else if (isAlive(lock.pid)) {
        throw new Error('Another Firsts facts build is running');
      }
      try { fs.unlinkSync(lockFile); } catch { /* retry */ }
    }
  }
  throw new Error('Could not acquire the Firsts facts build lock');
}

export async function duckdbVersion(conn: DuckDBConnection): Promise<string> {
  const r = await rows(conn, 'SELECT version()');
  return String(r[0][0]);
}

export async function buildFirstsFacts(opts: BuildOptions): Promise<FactsManifest> {
  const log = opts.log ?? (() => {});
  fs.mkdirSync(path.join(opts.out, '_build'), { recursive: true });
  const lockFile = path.join(opts.out, '_build', 'lock.json');
  acquireLock(lockFile);

  const progressFile = path.join(opts.out, '_build', 'progress.json');
  let progress = readJson<Progress>(progressFile);
  if (!progress || progress.formatVersion !== FIRSTS_FACTS_FORMAT_VERSION || progress.filterVersion !== FIRSTS_FILTER_VERSION) {
    progress = { formatVersion: FIRSTS_FACTS_FORMAT_VERSION, filterVersion: FIRSTS_FILTER_VERSION, roots: {} };
  }
  const manifest: FactsManifest = readManifest(opts.out) ?? {
    formatVersion: FIRSTS_FACTS_FORMAT_VERSION,
    filterVersion: FIRSTS_FILTER_VERSION,
    buckets: FIRSTS_BUCKETS,
    bucketRule: BUCKET_RULE,
    duckdbVersion: '',
    publishedAt: '',
    segments: [],
  };
  if (manifest.formatVersion !== FIRSTS_FACTS_FORMAT_VERSION || manifest.filterVersion !== FIRSTS_FILTER_VERSION) {
    throw new Error('Published index uses a different format or filter version; build into a new folder');
  }
  const vdb = await openDb(opts);
  let version: string;
  try {
    version = await duckdbVersion(vdb.conn);
  } finally {
    vdb.close();
  }
  if (manifest.segments.length && manifest.duckdbVersion !== version) {
    throw new Error(
      'Published index was built with DuckDB ' + (manifest.duckdbVersion ?? 'unknown') + ' but this build uses ' + version +
        '; the bucket rule depends on the DuckDB hash, so rebuild into a new folder'
    );
  }
  manifest.duckdbVersion = version;
  if (progress.duckdbVersion && progress.duckdbVersion !== version && Object.keys(progress.roots).length) {
    throw new Error(
      'Unfinished staging was built with DuckDB ' + progress.duckdbVersion + ' but this build uses ' + version +
        '; rerun with --restart to rebuild the staged roots'
    );
  }
  progress.duckdbVersion = version;

  let committed = 0;
  const chunkFiles = Math.max(1, opts.chunkFiles ?? 8);
  try {
    for (const root of opts.roots) {
      const key = segKey(root);
      const files = listSourceFiles(root);
      const sig = sourceSignature(files);
      const published = manifest.segments.find((s) => s.game === root.game && s.root === root.name);
      if (published) {
        const problem = published.sourceSignature !== sig ? 'source changed' : validateSegment(opts.out, published);
        if (!problem) {
          log('segment ' + key + ' already published and valid; skipping');
          continue;
        }
        if (published.sourceSignature === sig) throw new Error('Published segment ' + key + ' failed validation: ' + problem);
        log('segment ' + key + ': ' + problem + '; rebuilding this segment only');
      }

      const staging = stagingDir(opts.out, root);
      let rp = progress.roots[key];
      if (opts.restart || !rp || rp.sourceSignature !== sig) {
        rmDir(staging);
        rp = { game: root.game, root: root.name, sourceSignature: sig, stage: 'extract', extractDone: [], groupDone: false, bucketsDone: [], sourceRows: 0, candidateRows: 0 };
        progress.roots[key] = rp;
        atomicWriteJson(progressFile, progress);
      } else {
        log('resuming ' + key + ' at stage ' + rp.stage + ' (' + rp.extractDone.length + ' extract chunks done)');
      }
      fs.mkdirSync(path.join(staging, 'extract'), { recursive: true });

      // Stage 1: extract. Each source bucket file belongs to exactly one chunk, so the root is read once.
      if (rp.stage === 'extract') {
        const chunks: { bucket: number; file: string }[][] = [];
        for (let i = 0; i < files.length; i += chunkFiles) chunks.push(files.slice(i, i + chunkFiles));
        for (let ci = 0; ci < chunks.length; ci++) {
          const dest = path.join(staging, 'extract', 'chunk=' + ci + '.parquet');
          if (rp.extractDone.includes(ci) && fs.existsSync(dest)) continue;
          const t = Date.now();
          const db = await openDb(opts);
          let res: { sourceRows: number; candidateRows: number };
          try {
            res = await extractChunk(db.conn, root, chunks[ci], dest);
          } finally {
            db.close();
          }
          // Recount from committed chunks so a redone chunk is not double counted.
          rp.extractDone = rp.extractDone.filter((x) => x !== ci).concat([ci]).sort((a, b) => a - b);
          const db2 = await openDb(opts);
          try {
            const done = rp.extractDone.map((c) => sqlStr(fwd(path.join(staging, 'extract', 'chunk=' + c + '.parquet')))).join(', ');
            rp.candidateRows = await scalar(db2.conn, 'SELECT count(*) FROM read_parquet([' + done + '])');
          } finally {
            db2.close();
          }
          rp.sourceRows = (rp.sourceRows || 0) + res.sourceRows;
          atomicWriteJson(progressFile, progress);
          heartbeat(opts.out, { root: key, stage: 'extract', chunk: ci + 1, chunks: chunks.length });
          log('extract ' + key + ' chunk ' + (ci + 1) + '/' + chunks.length + ' files=' + chunks[ci].length + ' sourceRows=' + res.sourceRows + ' candidates=' + res.candidateRows + ' ms=' + (Date.now() - t));
          committed++;
          if (opts.failAfterChunks && committed >= opts.failAfterChunks) throw new Error('test: simulated crash');
        }
        // sourceRows accumulated across resumes could double count redone chunks; recompute from file metadata instead.
        rp.sourceRows = await countSourceRows(opts, files);
        rp.stage = 'group';
        atomicWriteJson(progressFile, progress);
      }

      // Stage 2: group by instance.
      if (rp.stage === 'group') {
        const t = Date.now();
        const db = await openDb(opts);
        try {
          await groupStage(db.conn, root, staging, 16);
        } finally {
          db.close();
        }
        rp.groupDone = true;
        rp.stage = 'bucket';
        atomicWriteJson(progressFile, progress);
        heartbeat(opts.out, { root: key, stage: 'group' });
        log('group ' + key + ' ms=' + (Date.now() - t));
      }

      // Stage 3: bucket by owner.
      if (rp.stage === 'bucket') {
        const t = Date.now();
        {
          const db = await openDb(opts);
          try {
            await bucketStage(db.conn, staging);
          } finally {
            db.close();
          }
          heartbeat(opts.out, { root: key, stage: 'bucket' });
        }
        log('bucket ' + key + ' ms=' + (Date.now() - t));

        // Validate staging before publish.
        const db = await openDb(opts);
        let outRows = 0;
        let grouped = 0;
        let instances = 0;
        let badBuckets = 0;
        try {
          const bg = fwd(path.join(staging, 'buckets', '*', '*.parquet'));
          outRows = await scalar(db.conn, 'SELECT count(*) FROM read_parquet(' + sqlStr(bg) + ')');
          grouped = await scalar(db.conn, 'SELECT count(*) FROM read_parquet(' + sqlStr(fwd(path.join(staging, 'grouped', '*.parquet'))) + ')');
          instances = await scalar(db.conn, 'SELECT count(DISTINCT instance_id) FROM read_parquet(' + sqlStr(bg) + ')');
          badBuckets = await scalar(
            db.conn,
            'SELECT count(*) FROM (SELECT membership_id, CAST(regexp_extract(filename, \'b=([0-9]+)\', 1) AS INTEGER) AS b FROM read_parquet(' +
              sqlStr(bg) + ", filename=true)) WHERE CAST(hash(CAST(membership_id AS VARCHAR)) % " + FIRSTS_BUCKETS + ' AS INTEGER) <> b'
          );
        } finally {
          db.close();
        }
        if (outRows !== grouped) throw new Error('Bucket rows ' + outRows + ' != grouped rows ' + grouped + ' for ' + key);
        if (badBuckets) throw new Error(badBuckets + ' rows landed in the wrong bucket for ' + key);

        // Publish this segment: move staging buckets into place, then update the manifest atomically.
        const pub = publishedDir(opts.out, root.game, root.name);
        rmDir(pub);
        fs.mkdirSync(path.dirname(pub), { recursive: true });
        fs.renameSync(path.join(staging, 'buckets'), pub);
        const recs: FileRecord[] = [];
        const dbs = await openDb(opts);
        try {
          for (let b = 0; b < FIRSTS_BUCKETS; b++) {
            const p = path.join(pub, 'b=' + b, 'data_0.parquet');
            if (!fs.existsSync(p)) continue;
            recs.push({
              file: fwd(path.relative(opts.out, p)),
              rows: await scalar(dbs.conn, 'SELECT count(*) FROM read_parquet(' + sqlStr(fwd(p)) + ')'),
              bytes: fs.statSync(p).size,
              sha256: sha256File(p),
            });
          }
        } finally {
          dbs.close();
        }
        const seg: SegmentRecord = {
          game: root.game,
          root: root.name,
          sourceSignature: sig,
          sourceFiles: files.length,
          sourceRows: rp.sourceRows,
          candidateRows: rp.candidateRows,
          rows: outRows,
          instances,
          builtAt: new Date().toISOString(),
          files: recs,
        };
        manifest.segments = manifest.segments.filter((s) => !(s.game === root.game && s.root === root.name)).concat([seg]);
        manifest.publishedAt = new Date().toISOString();
        atomicWriteJson(path.join(opts.out, 'manifest.json'), manifest);
        rp.stage = 'done';
        atomicWriteJson(progressFile, progress);
        rmDir(path.join(staging, 'extract'));
        rmDir(path.join(staging, 'grouped'));
        heartbeat(opts.out, { root: key, stage: 'published' });
        log('published ' + key + ' rows=' + outRows + ' instances=' + instances + ' sourceRows=' + rp.sourceRows + ' candidates=' + rp.candidateRows);
      }
    }
  } finally {
    try { fs.unlinkSync(lockFile); } catch { /* ignore */ }
  }
  return manifest;
}

async function countSourceRows(opts: BuildOptions, files: { file: string }[]): Promise<number> {
  const db = await openDb(opts);
  try {
    const list = files.map((f) => sqlStr(fwd(f.file))).join(', ');
    return await scalar(db.conn, 'SELECT coalesce(sum(num_rows), 0) FROM parquet_file_metadata([' + list + '])');
  } finally {
    db.close();
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function setLowPriority(): void {
  try {
    os.setPriority(0, os.constants.priority.PRIORITY_LOW);
  } catch {
    /* best effort */
  }
}

