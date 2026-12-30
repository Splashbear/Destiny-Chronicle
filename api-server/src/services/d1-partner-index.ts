import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import * as v8 from 'v8';
import * as vm from 'vm';
import { spawn } from 'child_process';
import { Database } from '../utils/duckdb';

/**
 * D1 Played With index: one record per (owner membership, game), bucketed by owner membership id.
 * Each record holds the game's filtered partners, so a lookup reads only that account's records.
 * The caller's activity list (active characters, durations) is applied at lookup time.
 *
 * Layout:
 *   <index>/manifest.json                 published, atomically replaced
 *   <index>/segments/<seg>/b=<n>.parquet  sorted by owner_id, instance_id
 *   <index>/_build/progress.json          resumable build state
 *   <index>/_build/heartbeat.json
 */

export const D1_INDEX_VERSION = 1;

export interface D1SourceFile {
  root: number;
  name: string;
  size: number;
  mtimeMs: number;
}

export interface D1IndexManifest {
  version: number;
  buckets: number;
  filterKey: string;
  rootCount: number;
  builtAt: string;
  /** band -> segment that serves it */
  bands: Record<string, { segment: string; files: D1SourceFile[] }>;
  segments: Record<string, { files: Array<string | null>; rows: number; bytes: number }>;
}

export interface D1IndexFilters {
  hubClause: string;
  rosterClause: string;
  excludeIds: string[];
}

export const d1Sql = (s: string): string => `'${s.replace(/'/g, "''")}'`;
const norm = (p: string): string => p.replace(/\\/g, '/');

export function d1IndexFilterKey(f: D1IndexFilters): string {
  return crypto.createHash('sha256')
    .update(JSON.stringify([f.hubClause, f.rosterClause, [...f.excludeIds].sort()]))
    .digest('hex');
}

export function d1IndexBucket(membershipId: string, buckets: number): number {
  return Number(BigInt(membershipId) % BigInt(buckets));
}

export function atomicWriteJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value));
  // Windows can briefly deny a rename while another process reads the destination.
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (attempt >= 20 || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) {
        try { fs.unlinkSync(tmp); } catch { /* ignore */ }
        throw e;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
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

export function readD1IndexManifest(indexRoot: string): D1IndexManifest | null {
  const m = readJson<D1IndexManifest>(path.join(indexRoot, 'manifest.json'));
  if (!m || m.version !== D1_INDEX_VERSION || !m.bands || !m.segments || !(m.buckets > 0)) return null;
  return m;
}

function listSourceBands(roots: string[]): Map<number, Array<{ file: string; meta: D1SourceFile }>> {
  const out = new Map<number, Array<{ file: string; meta: D1SourceFile }>>();
  roots.forEach((root, ri) => {
    const pw = path.join(root, 'pw');
    let dirs: string[];
    try {
      dirs = fs.readdirSync(pw);
    } catch {
      throw new Error(`D1 Played With root ${ri + 1} is not readable`);
    }
    for (const d of dirs) {
      const m = /^iid_band=(\d+)$/.exec(d);
      if (!m) continue;
      const band = Number(m[1]);
      const dir = path.join(pw, d);
      for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.parquet'))) {
        const file = path.join(dir, name);
        const st = fs.statSync(file);
        if (!out.has(band)) out.set(band, []);
        out.get(band)!.push({
          file: norm(file),
          meta: { root: ri, name, size: st.size, mtimeMs: Math.trunc(st.mtimeMs) },
        });
      }
    }
  });
  return out;
}

function sameFiles(a: D1SourceFile[] | undefined, b: D1SourceFile[]): boolean {
  return !!a && JSON.stringify(a) === JSON.stringify(b);
}

interface FileStamp {
  path: string;
  size: number;
  sha256: string;
}

interface BuildProgress {
  version: number;
  segment: string;
  buckets: number;
  filterKey: string;
  rootCount: number;
  baseBuiltAt: string | null;
  bands: Record<string, D1SourceFile[]>;
  chunks: Array<{ bands: number[]; committed: boolean; files: FileStamp[]; rows: number }>;
  merged: Record<string, FileStamp | null>;
  startedAt: string;
  stageDir?: string;
}

export interface D1IndexBuildOptions {
  roots: string[];
  indexRoot: string;
  filters: D1IndexFilters;
  threads?: number;
  memoryLimit?: string;
  tempDir?: string;
  chunkBands?: number;
  buckets?: number;
  restart?: boolean;
  rebuild?: boolean;
  heartbeatMs?: number;
  log?: (message: string) => void;
  /** Test hook: called after a chunk or merged bucket is committed. */
  afterCommit?: (phase: 'chunk' | 'merge', id: number) => void | Promise<void>;
  /**
   * Run each chunk in a fresh process. A long-lived process slows later chunks even
   * after DuckDB is closed and memory is released. Defaults to true.
   */
  chunkProcess?: boolean;
}

export interface D1IndexChunkJob {
  files: string[];
  outDir: string;
  buckets: number;
  filters: D1IndexFilters;
  threads: number;
  memoryLimit: string;
  tempDir: string;
}

/** Build one chunk's bucket shards. Called in the parent or in a fresh child process. */
export async function runD1IndexChunk(job: D1IndexChunkJob): Promise<{ rows: number; files: string[] }> {
  fs.mkdirSync(job.outDir, { recursive: true });
  const db = await Database.create(':memory:');
  try {
    await db.all(`SET threads=${Math.max(1, Math.floor(job.threads || 8))}`);
    await db.all(`SET memory_limit=${d1Sql(job.memoryLimit || '8GB')}`);
    await db.all(`SET temp_directory=${d1Sql(norm(job.tempDir))}`);
    await db.all('SET preserve_insertion_order=false');
    const bots = job.filters.excludeIds.length
      ? job.filters.excludeIds.map((s) => d1Sql(String(s))).join(',')
      : "''";
    const src = `read_parquet([${job.files.map(d1Sql).join(',')}], union_by_name=true)`;
    await db.all(`CREATE TEMP TABLE d1_raw AS
      SELECT CAST(instance_id AS BIGINT) AS iid, CAST(membership_id AS BIGINT) AS mid,
             CAST(period AS TIMESTAMP) AS period, mode, activity_hash
      FROM ${src}`);
    await db.all(`CREATE TEMP TABLE d1_g AS
      WITH e AS (
        SELECT iid, mid, period, mode AS md,
               strftime(period, '%Y-%m-%dT%H:%M:%SZ') AS per,
               count(*) OVER (PARTITION BY iid) AS nrows,
               bool_or(CAST(mid AS VARCHAR) IN (${bots})) OVER (PARTITION BY iid) AS hasbot
        FROM d1_raw
        WHERE true ${job.filters.hubClause}
      ),
      p AS (
        SELECT iid, mid, max(date_trunc('second', period)) AS per
        FROM e
        WHERE mid IS NOT NULL AND mid <> 0 AND NOT hasbot AND ${job.filters.rosterClause}
        GROUP BY iid, mid
      )
      SELECT iid, per, list(mid ORDER BY mid) AS mids
      FROM p GROUP BY iid, per`);
    await db.all(`COPY (
      WITH owners AS (
        SELECT DISTINCT iid, mid AS owner_id
        FROM d1_raw
        WHERE iid IS NOT NULL AND mid IS NOT NULL AND mid <> 0
      ),
      j AS (
        SELECT o.owner_id, o.iid, g.per,
               CASE WHEN g.mids IS NULL THEN CAST([] AS BIGINT[])
                    ELSE list_filter(g.mids, lambda x: x <> o.owner_id) END AS partners
        FROM owners o LEFT JOIN d1_g g ON g.iid = o.iid
      )
      SELECT CAST(owner_id % ${job.buckets} AS INTEGER) AS bucket,
             owner_id, iid AS instance_id,
             CASE WHEN len(partners) > 0 THEN per ELSE CAST(NULL AS TIMESTAMP) END AS period,
             partners
      FROM j
    ) TO ${d1Sql(norm(job.outDir))} (FORMAT PARQUET, PARTITION_BY (bucket), COMPRESSION ZSTD)`);
    const written = listParquet(job.outDir);
    let rows = 0;
    if (written.length) {
      const r = await db.all(`SELECT count(*) AS n FROM read_parquet([${written.map((f) => d1Sql(norm(f))).join(',')}])`);
      rows = Number(r[0].n);
    }
    return { rows, files: written };
  } finally {
    await db.close();
  }
}

function chunkWorkerPath(): string {
  return path.resolve(__dirname, '..', '..', 'scripts', 'd1-index-chunk-worker.mjs');
}

function runChunkInChild(job: D1IndexChunkJob, useSource: boolean): Promise<{ rows: number; files: string[] }> {
  const jobFile = path.join(job.tempDir, `chunk-job-${process.pid}-${crypto.randomBytes(4).toString('hex')}.json`);
  fs.mkdirSync(job.tempDir, { recursive: true });
  fs.writeFileSync(jobFile, JSON.stringify({ ...job, useSource }));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [chunkWorkerPath(), jobFile], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += String(d); });
    child.stderr.on('data', (d) => { err += String(d); });
    child.on('error', (e) => {
      try { fs.unlinkSync(jobFile); } catch { /* already removed */ }
      reject(e);
    });
    child.on('exit', (code) => {
      child.stdout?.destroy();
      child.stderr?.destroy();
      try { fs.unlinkSync(jobFile); } catch { /* already removed */ }
      if (code !== 0) {
        reject(new Error(`D1 partner index chunk failed: ${(err || out || `exit ${code}`).trim()}`));
        return;
      }
      try {
        const line = out.trim().split(/\r?\n/).filter(Boolean).pop() || '';
        resolve(JSON.parse(line) as { rows: number; files: string[] });
      } catch (e) {
        reject(new Error(`D1 partner index chunk returned invalid output: ${String(e)}`));
      }
    });
  });
}

async function hashFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('data', (d) => h.update(d))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')));
  });
}

async function stamp(indexRoot: string, file: string): Promise<FileStamp> {
  return {
    path: norm(path.relative(indexRoot, file)),
    size: fs.statSync(file).size,
    sha256: await hashFile(file),
  };
}

async function validStamp(indexRoot: string, s: FileStamp): Promise<boolean> {
  try {
    const file = path.join(indexRoot, s.path);
    if (fs.statSync(file).size !== s.size) return false;
    return (await hashFile(file)) === s.sha256;
  } catch {
    return false;
  }
}

function listParquet(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listParquet(p));
    else if (e.name.endsWith('.parquet')) out.push(p);
  }
  return out.sort();
}

/**
 * Remove derived build files. On Windows, the DuckDB Node binding can keep closed files open
 * until its objects are garbage-collected.
 */
async function removeDerived(target: string): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.rmSync(target, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
      return true;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') throw e;
      if (process.platform !== 'win32') return false;
      try {
        v8.setFlagsFromString('--expose-gc');
        const gc = vm.runInNewContext('gc') as (() => void) | undefined;
        gc?.();
      } catch { /* retry removal anyway */ }
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  return false;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function acquireLock(buildDir: string): () => void {
  fs.mkdirSync(buildDir, { recursive: true });
  const lock = path.join(buildDir, 'lock.json');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lock, 'wx');
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
      fs.closeSync(fd);
      return () => {
        try { fs.unlinkSync(lock); } catch { /* already removed */ }
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const cur = readJson<{ pid: number }>(lock);
      if (cur && pidAlive(cur.pid)) throw new Error('Another D1 partner index build is running');
      try { fs.unlinkSync(lock); } catch { /* retry */ }
    }
  }
  throw new Error('Could not lock D1 partner index build');
}

export interface D1IndexBuildResult {
  changedBands: number;
  reusedChunks: number;
  rows: number;
  bytes: number;
  seconds: number;
}

export async function buildD1PartnerIndex(opts: D1IndexBuildOptions): Promise<D1IndexBuildResult> {
  const started = Date.now();
  const log = opts.log || (() => undefined);
  const indexRoot = path.resolve(opts.indexRoot);
  if (!opts.roots.length) throw new Error('No D1 Played With roots configured');
  for (const root of opts.roots) {
    if (isInside(indexRoot, root)) throw new Error('D1 partner index must be outside the read-only D1 roots');
  }
  const buildDir = path.join(indexRoot, '_build');
  const progressFile = path.join(buildDir, 'progress.json');
  const heartbeatFile = path.join(buildDir, 'heartbeat.json');
  const release = acquireLock(buildDir);
  let db: Database | null = null;
  let phase = 'starting';
  let progress: BuildProgress | null = null;
  const heartbeat = () => {
    try {
      atomicWriteJson(heartbeatFile, {
        at: new Date().toISOString(),
        pid: process.pid,
        phase,
        chunksDone: progress?.chunks.filter((c) => c.committed).length || 0,
        chunksTotal: progress?.chunks.length || 0,
        bucketsDone: progress ? Object.keys(progress.merged).length : 0,
        bucketsTotal: progress?.buckets || 0,
      });
    } catch { /* heartbeat failure must not stop the build */ }
  };
  const timer = setInterval(heartbeat, opts.heartbeatMs || 15_000);
  timer.unref?.();

  try {
    const filterKey = d1IndexFilterKey(opts.filters);
    const previous = readD1IndexManifest(indexRoot);
    const source = listSourceBands(opts.roots);
    const buckets = opts.buckets || previous?.buckets || 64;
    if (!Number.isInteger(buckets) || buckets < 1 || buckets > 4096) throw new Error('Invalid bucket count');

    if (opts.restart) {
      const old = readJson<BuildProgress>(progressFile);
      if (old && !previous?.segments[old.segment]) {
        if (!(await removeDerived(path.join(indexRoot, 'segments', old.segment)))) {
          log('Could not remove discarded index segment; publishing will remove it');
        }
      }
      fs.rmSync(progressFile, { force: true });
    }

    progress = readJson<BuildProgress>(progressFile);
    // A crash after publishing leaves progress for a segment that is already live.
    if (progress && previous && (previous.segments[progress.segment] ||
        (progress.chunks.length === 0 && previous.builtAt !== progress.baseBuiltAt))) {
      fs.rmSync(progressFile, { force: true });
      progress = null;
    }
    // Each build stages into its own directory, so a locked leftover directory cannot block a new build.
    if (!progress) {
      for (const name of fs.readdirSync(buildDir)) {
        if (name === 'stage' || name.startsWith('stage-')) {
          if (!(await removeDerived(path.join(buildDir, name)))) {
            log('Could not remove leftover index staging files; a later build will remove them');
          }
        }
      }
    }
    const compatible = !!previous && !opts.rebuild && previous.filterKey === filterKey &&
      previous.buckets === buckets && previous.rootCount <= opts.roots.length;

    if (progress) {
      if (progress.version !== D1_INDEX_VERSION || progress.filterKey !== filterKey ||
          progress.buckets !== buckets || progress.rootCount !== opts.roots.length ||
          progress.baseBuiltAt !== (previous?.builtAt ?? null)) {
        throw new Error('Unfinished D1 partner index build does not match this configuration; rerun with --restart');
      }
      for (const [band, files] of Object.entries(progress.bands)) {
        const now = (source.get(Number(band)) || []).map((f) => f.meta);
        if (!sameFiles(files, now)) {
          throw new Error(`D1 source band ${band} changed during the index build; rerun with --restart`);
        }
      }
      log(`Resuming D1 partner index build ${progress.segment}`);
    } else {
      const changed: Record<string, D1SourceFile[]> = {};
      for (const [band, files] of [...source.entries()].sort((a, b) => a[0] - b[0])) {
        const meta = files.map((f) => f.meta);
        if (!compatible || !sameFiles(previous!.bands[String(band)]?.files, meta)) changed[String(band)] = meta;
      }
      const removed = previous ? Object.keys(previous.bands).filter((b) => !source.has(Number(b))) : [];
      const bands = Object.keys(changed).map(Number);
      if (!bands.length && compatible && !removed.length) {
        log('D1 partner index is up to date');
        const totals = manifestTotals(previous!);
        return { changedBands: 0, reusedChunks: 0, ...totals, seconds: (Date.now() - started) / 1000 };
      }
      const size = Math.max(1, opts.chunkBands || 10);
      const chunks: BuildProgress['chunks'] = [];
      for (let i = 0; i < bands.length; i += size) {
        chunks.push({ bands: bands.slice(i, i + size), committed: false, files: [], rows: 0 });
      }
      const segment = `seg-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
      progress = {
        version: D1_INDEX_VERSION,
        segment,
        stageDir: `stage-${segment}`,
        buckets,
        filterKey,
        rootCount: opts.roots.length,
        baseBuiltAt: previous?.builtAt ?? null,
        bands: changed,
        chunks,
        merged: {},
        startedAt: new Date().toISOString(),
      };
      atomicWriteJson(progressFile, progress);
    }

    const p = progress;
    const save = () => atomicWriteJson(progressFile, p);
    const tempDir = opts.tempDir || path.join(buildDir, 'tmp');
    fs.mkdirSync(tempDir, { recursive: true });
    const openDb = async (): Promise<Database> => {
      const fresh = await Database.create(':memory:');
      await fresh.all(`SET threads=${Math.max(1, Math.floor(opts.threads || 8))}`);
      await fresh.all(`SET memory_limit=${d1Sql(opts.memoryLimit || '8GB')}`);
      await fresh.all(`SET temp_directory=${d1Sql(norm(tempDir))}`);
      await fresh.all('SET preserve_insertion_order=false');
      return fresh;
    };
    db = await openDb();

    const stage = path.join(buildDir, p.stageDir || 'stage');
    fs.mkdirSync(stage, { recursive: true });
    const segDir = path.join(indexRoot, 'segments', p.segment);
    fs.mkdirSync(segDir, { recursive: true });

    // Validate committed chunks before trusting them.
    phase = 'validating';
    heartbeat();
    let reusedChunks = 0;
    const mergeStarted = Object.keys(p.merged).length > 0;
    for (let i = 0; i < p.chunks.length; i++) {
      const c = p.chunks[i];
      if (!c.committed) continue;
      let ok = true;
      for (const f of c.files) {
        const bucket = /(?:^|\/)bucket=(\d+)\//.exec(f.path);
        const merged = bucket ? p.merged[bucket[1]] : undefined;
        // Shards for a finished bucket may already be deleted. Trust the merged file instead.
        if (merged && await validStamp(indexRoot, merged)) continue;
        if (merged === null) continue;
        if (!(await validStamp(indexRoot, f))) { ok = false; break; }
      }
      if (ok) reusedChunks++;
      else {
        if (mergeStarted) {
          // Merged buckets may already have consumed this chunk; rebuild them too.
          p.merged = {};
        }
        c.committed = false;
        c.files = [];
        log(`Chunk ${i + 1} failed validation; rebuilding it`);
      }
    }
    save();

    phase = 'scanning';
    // Chunks run in fresh processes. Keeping one process made later chunks several times slower.
    if (opts.chunkProcess !== false && db) {
      await db.close();
      db = null;
    }
    const useSource = __filename.endsWith('.ts');
    for (let i = 0; i < p.chunks.length; i++) {
      const c = p.chunks[i];
      if (c.committed) continue;
      const t = Date.now();
      let dir = path.join(stage, `chunk-${String(i).padStart(5, '0')}`);
      if (fs.existsSync(dir) && !(await removeDerived(dir))) {
        // Only files recorded in progress.json are merged, so a fresh directory is safe.
        dir = `${dir}-${crypto.randomBytes(3).toString('hex')}`;
      }
      fs.mkdirSync(dir, { recursive: true });
      const files = c.bands.flatMap((b) => (source.get(b) || []).map((f) => f.file));
      const job: D1IndexChunkJob = {
        files,
        outDir: dir,
        buckets: p.buckets,
        filters: opts.filters,
        threads: opts.threads || 8,
        memoryLimit: opts.memoryLimit || '8GB',
        tempDir,
      };
      const built = opts.chunkProcess === false
        ? await runD1IndexChunk(job)
        : await runChunkInChild(job, useSource);
      c.files = [];
      for (const f of built.files) c.files.push(await stamp(indexRoot, f));
      c.rows = built.rows;
      c.committed = true;
      save();
      heartbeat();
      log(`Chunk ${i + 1}/${p.chunks.length} committed: bands ${c.bands[0]}-${c.bands[c.bands.length - 1]}, rows ${built.rows}, ${((Date.now() - t) / 1000).toFixed(1)} s`);
      if (opts.afterCommit) await opts.afterCommit('chunk', i);
    }
    if (!db) db = await openDb();

    phase = 'merging';
    const byBucket: string[][] = Array.from({ length: p.buckets }, () => []);
    for (const c of p.chunks) {
      for (const f of c.files) {
        const m = /(?:^|\/)bucket=(\d+)\//.exec(f.path);
        if (!m) throw new Error('Unexpected D1 index staging path');
        byBucket[Number(m[1])].push(path.join(indexRoot, f.path));
      }
    }
    for (let b = 0; b < p.buckets; b++) {
      const key = String(b);
      if (Object.prototype.hasOwnProperty.call(p.merged, key)) {
        const s = p.merged[key];
        if (s === null || await validStamp(indexRoot, s)) continue;
        log(`Bucket ${b} failed validation; rebuilding it`);
        delete p.merged[key];
      }
      const files = byBucket[b];
      if (!files.length) {
        p.merged[key] = null;
      } else {
        let out = path.join(segDir, `b=${b}.parquet`);
        if (fs.existsSync(out) && !(await removeDerived(out))) {
          out = path.join(segDir, `b=${b}-${crypto.randomBytes(3).toString('hex')}.parquet`);
        }
        const tmp = `${out}.tmp`;
        if (fs.existsSync(tmp) && !(await removeDerived(tmp))) throw new Error(`Could not remove temporary index file for bucket ${b}`);
        await db.all(`COPY (
          SELECT owner_id, instance_id, period, partners
          FROM read_parquet([${files.map((f) => d1Sql(norm(f))).join(',')}], hive_partitioning=false)
          ORDER BY owner_id, instance_id
        ) TO ${d1Sql(norm(tmp))} (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 16384)`);
        fs.renameSync(tmp, out);
        p.merged[key] = await stamp(indexRoot, out);
        // Drop this bucket's chunk shards as soon as the merged file is recorded.
        for (const c of p.chunks) {
          for (const f of c.files) {
            const m = /(?:^|\/)bucket=(\d+)\//.exec(f.path);
            if (m && Number(m[1]) === b) {
              const shard = path.join(indexRoot, f.path);
              if (fs.existsSync(shard)) await removeDerived(shard);
            }
          }
        }
      }
      save();
      heartbeat();
      if ((b + 1) % 8 === 0 || b + 1 === p.buckets) log(`Merged ${b + 1}/${p.buckets} buckets`);
      if (opts.afterCommit) await opts.afterCommit('merge', b);
    }

    phase = 'publishing';
    // The published segment must contain every staged row.
    const expectedRows = p.chunks.reduce((n, c) => n + c.rows, 0);
    const finalFiles: Array<string | null> = [];
    let bytes = 0;
    for (let b = 0; b < p.buckets; b++) {
      const s = p.merged[String(b)];
      finalFiles.push(s ? s.path : null);
      if (s) bytes += s.size;
    }
    const present = finalFiles.filter((f): f is string => !!f);
    let actualRows = 0;
    if (present.length) {
      const r = await db.all(`SELECT count(*) AS n FROM read_parquet([${present.map((f) => d1Sql(norm(path.join(indexRoot, f)))).join(',')}])`);
      actualRows = Number(r[0].n);
    }
    if (actualRows !== expectedRows) throw new Error(`D1 partner index row count mismatch: ${actualRows} != ${expectedRows}`);

    // Confirm sources did not change while building.
    const after = listSourceBands(opts.roots);
    for (const [band, files] of Object.entries(p.bands)) {
      if (!sameFiles(files, (after.get(Number(band)) || []).map((f) => f.meta))) {
        throw new Error(`D1 source band ${band} changed during the index build; rerun with --restart`);
      }
    }

    const manifest: D1IndexManifest = {
      version: D1_INDEX_VERSION,
      buckets: p.buckets,
      filterKey,
      rootCount: opts.roots.length,
      builtAt: new Date().toISOString(),
      bands: {},
      segments: {},
    };
    if (compatible && previous) {
      for (const [band, entry] of Object.entries(previous.bands)) {
        if (source.has(Number(band)) && !p.bands[band]) manifest.bands[band] = entry;
      }
    }
    for (const [band, files] of Object.entries(p.bands)) {
      manifest.bands[band] = { segment: p.segment, files };
    }
    const used = new Set(Object.values(manifest.bands).map((b) => b.segment));
    if (previous) {
      for (const [seg, info] of Object.entries(previous.segments)) {
        if (used.has(seg)) manifest.segments[seg] = info;
      }
    }
    if (used.has(p.segment)) manifest.segments[p.segment] = { files: finalFiles, rows: actualRows, bytes };
    atomicWriteJson(path.join(indexRoot, 'manifest.json'), manifest);

    // Release Windows file handles before removing staging and old segments.
    await db.close();
    db = null;
    fs.rmSync(progressFile, { force: true });
    if (!(await removeDerived(stage))) log('Could not remove index staging files; the next build will remove them');
    // Remove segments no longer referenced by the published manifest.
    const segmentsDir = path.join(indexRoot, 'segments');
    for (const seg of fs.readdirSync(segmentsDir)) {
      if (!manifest.segments[seg]) {
        if (!(await removeDerived(path.join(segmentsDir, seg)))) log(`Could not remove old segment ${seg}`);
      }
    }
    phase = 'done';
    heartbeat();
    return {
      changedBands: Object.keys(p.bands).length,
      reusedChunks,
      ...manifestTotals(manifest),
      seconds: (Date.now() - started) / 1000,
    };
  } finally {
    clearInterval(timer);
    if (db) {
      try { await db.close(); } catch { /* closed */ }
    }
    release();
  }
}

function manifestTotals(m: D1IndexManifest): { rows: number; bytes: number } {
  let rows = 0;
  let bytes = 0;
  for (const s of Object.values(m.segments)) {
    rows += s.rows;
    bytes += s.bytes;
  }
  return { rows, bytes };
}
