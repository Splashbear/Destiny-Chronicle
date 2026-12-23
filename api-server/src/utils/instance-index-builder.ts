/**
 * Single-read, resumable builder for `<root>/_instance_index` (layout, manifest and reader are in
 * `instance-index.ts`; the output is identical to the old multi-pass builder, so the live server
 * reads it with no code change).
 *
 * Why not the old builder: it ran one `COPY ... WHERE instance_id >= lo AND instance_id < hi` per
 * pass and assumed row-group statistics let each pass skip most of the root. On a root organised by
 * player every row group spans (almost) the whole id range, so every pass read the whole root:
 * rows / chunkRows full scans. Here the root is read exactly once, whatever its size:
 *
 *   Stage 1 (scan)  The root's bucket files are split into a fixed number of slices (by bytes).
 *                   Each slice is one COPY that writes only the index columns into coarse
 *                   partitions by band range, under the work dir. Every root file is read once.
 *   Stage 2 (sort)  Each coarse partition (split further only when it has more rows than
 *                   `chunkRows`) is sorted by (instance_id, membership_id) and written as the final
 *                   `iid_band=<n>` directories with the same COPY options as before. Memory per
 *                   sort is bounded by the partition size; DuckDB spills to the work dir beyond
 *                   `memoryLimit`.
 *   Finalize        Row-count check (index rows must equal root rows), root fingerprint re-check,
 *                   manifest written last (atomically), `.building` swapped in for the live index.
 *
 * Resumable: `_progress.json` (atomic writes) in the `.building` dir records finished slices and
 * finished sort units; a killed or crashed run continues from there. A slice or unit counts only
 * after its output was committed (renamed into place) and checkpointed, so a half-written one is
 * simply redone. `adoptBandsBelow` keeps the validated band dirs an old-builder run already wrote.
 *
 * Failure handling: on success every temp dir is removed. A failure that makes the partial work
 * untrustworthy (root changed, row-count mismatch, unindexable root) removes it too. Any other
 * failure (a crash, an out-of-memory, a full disk) keeps the staging and work dirs on purpose so a
 * rerun resumes instead of rescanning the root; `restart` discards them. The live index is never
 * touched until the manifest is written and the swap happens.
 */
import { createHash } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import { Database } from 'duckdb-async';
import { fingerprintRoot, ROOT_BUCKET_FILE, ROOT_BUCKET_PREFIX } from './root-fingerprint';
import {
  INSTANCE_INDEX_BAND_DIR,
  INSTANCE_INDEX_BAND_SIZE,
  INSTANCE_INDEX_VERSION,
  instanceIndexDir,
  probeRootStats,
  type InstanceIndexManifest,
} from './instance-index';

const PROGRESS_FILE = '_progress.json';
const PROGRESS_VERSION = 1;
/** Scratch dir for the unit being sorted; lives inside the staging dir so commits are same-volume renames. */
const UNIT_SCRATCH = '_unit.partial';
const GIB = 1024 ** 3;

/** Defaults; every one is overridable through the options / CLI flags. */
export const DEFAULT_CHUNK_ROWS = 100_000_000;
export const DEFAULT_MEMORY_LIMIT = '8GB';
export const MAX_COARSE_PARTITIONS = 256;
/** Rough compressed size of one staged row (instance_id, membership_id, mid_bucket, ZSTD). */
export const DEFAULT_SPILL_BYTES_PER_ROW = 12;
/** DuckDB sort spill per row of the unit being sorted (uncompressed run files). */
const SORT_SPILL_BYTES_PER_ROW = 40;
const SPACE_SAFETY = 1.1;
/** Adopted-band sort check: neighbours out of order allowed per file (see `validateBand`). */
const MIN_ALLOWED_INVERSIONS = 8;
const MAX_INVERSION_FRACTION = 0.001;

export interface BuildHooks {
  onSliceStart?: (slice: number, files: string[]) => void | Promise<void>;
  /** After the slice's COPY finished, before it is committed. Throwing here simulates a kill. */
  beforeSliceCommit?: (slice: number) => void | Promise<void>;
  afterSliceCommit?: (slice: number) => void | Promise<void>;
  onUnitStart?: (unitId: string) => void | Promise<void>;
  beforeUnitCommit?: (unitId: string) => void | Promise<void>;
  afterUnitCommit?: (unitId: string) => void | Promise<void>;
  beforeFinalize?: () => void | Promise<void>;
}

export interface BuildInstanceIndexOptions {
  root: string;
  threads?: number;
  /** DuckDB memory limit; keep it well under physical RAM when the machine also serves the API. */
  memoryLimit?: string;
  /** Target rows per stage-2 sort; also sizes the default number of coarse partitions. */
  chunkRows?: number;
  /** Coarse partitions (stage 1 output buckets). Default: ceil(rows to stage / chunkRows), 1..256. */
  coarsePartitions?: number;
  /** Stage-1 slices (checkpoint granularity of the single scan). Default: one per ~16 GiB of root. */
  scanSlices?: number;
  /**
   * Root of the spill/work area. Default: next to the staging dir inside the root. Prefer a fast
   * local disk with room for the expected spill (printed at startup).
   */
  tempDir?: string;
  /**
   * Keep (after validating) the band dirs `< N` already present in `<root>/_instance_index.building`
   * from an old-builder run, delete bands `>= N`, and build only the rest. Ignored when a progress
   * file of this builder exists (then the recorded state is resumed).
   */
  adoptBandsBelow?: number;
  /** Discard any staging, progress and spill from an earlier run and start from scratch. */
  restart?: boolean;
  /** Estimate of staged bytes per row, for the up-front temp-space check. */
  spillBytesPerRow?: number;
  /** Heartbeat interval; never longer than 60 s. */
  heartbeatMs?: number;
  log?: (message: string) => void;
  /** Test seams. */
  hooks?: BuildHooks;
}

export interface BuildInstanceIndexResult {
  root: string;
  rows: number;
  bands: number;
  bytes: number;
  seconds: number;
  minInstanceId: string;
  maxInstanceId: string;
  /** Root bucket files read by stage 1 in this run (all of them once, fewer when resumed). */
  rootFilesRead: number;
  rootFiles: number;
  slices: number;
  units: number;
  unitsBuilt: number;
  adoptedBands: number;
  rebuiltBands: number;
  /** Rows stage 1 carried (rows of bands that had to be built). */
  stagedRows: number;
  resumed: boolean;
  peakTempBytes: number;
  stage1Seconds: number;
  stage2Seconds: number;
}

/** A failure after which partial work cannot be trusted: the staging and work dirs are removed. */
class NonResumableError extends Error {}
/** A check that failed before any heavy work started; nothing was created for it. */
class PreflightError extends Error {}

interface Unit {
  id: string;
  coarse: number;
  /** Range of bands [lo, hi) ... */
  lo?: number;
  hi?: number;
  /** ... or an explicit list (re-built bands below the adoption point). */
  bands?: number[];
  /** Rows of the whole coarse partition this unit belongs to (checked once all its units are done). */
  partRows: number;
}

interface Progress {
  version: number;
  fingerprint: string;
  bandSize: number;
  rootRows: string;
  loBand: number;
  hiBand: number;
  /** Bands `>= adoptBelow` are built from the root; `< adoptBelow` are adopted except `rebuildBands`. */
  adoptBelow: number;
  adoptedBands: number[];
  adoptedRows: number;
  rebuildBands: number[];
  coarseParts: number;
  bandsPerCoarse: number;
  chunkRows: number;
  slices: string[][];
  sliceBytes: number[];
  slicesDone: Record<string, { rows: number }>;
  stage1Rows: number | null;
  plan: Unit[] | null;
  unitsDone: Record<string, { rows: number; bands: number[] }>;
}

const sqlStr = (s: string) => s.replace(/\\/g, '/').replace(/'/g, "''");
const sqlPath = (p: string) => `'${sqlStr(p)}'`;
const toNum = (v: unknown) => Number(String(v ?? 0));

function fmtBytes(n: number): string {
  if (n >= GIB) return `${(n / GIB).toFixed(1)} GiB`;
  return `${(n / 1024 ** 2).toFixed(1)} MiB`;
}

function fmtDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return 'n/a';
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h${String(m).padStart(2, '0')}m` : m ? `${m}m${String(s % 60).padStart(2, '0')}s` : `${s}s`;
}

async function dirBytes(dir: string): Promise<number> {
  let total = 0;
  let entries: import('fs').Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await dirBytes(p);
    else total += await fs.stat(p).then((s) => s.size, () => 0);
  }
  return total;
}

/** Free bytes on the volume holding `dir` (nearest existing ancestor), or null when unknown. */
async function freeBytes(dir: string): Promise<number | null> {
  let p = path.resolve(dir);
  for (;;) {
    try {
      const s = await fs.statfs(p);
      return Number(s.bavail) * Number(s.bsize);
    } catch {
      const parent = path.dirname(p);
      if (parent === p) return null;
      p = parent;
    }
  }
}

/**
 * Remove a path, retrying briefly: on Windows DuckDB can still hold a parquet file it has just read for a moment after the query returned (EBUSY).
 */
async function rmTree(target: string, options: { recursive?: boolean; force?: boolean } = {}): Promise<void> {
  await fs.rm(target, {
    recursive: options.recursive ?? false,
    force: options.force ?? false,
    maxRetries: 20,
    retryDelay: 100,
  });
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value), 'utf8');
  await fs.rename(tmp, file);
}

async function readProgress(stage: string): Promise<Progress | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(path.join(stage, PROGRESS_FILE), 'utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Progress) : null;
  } catch {
    return null;
  }
}

async function listBandDirs(dir: string): Promise<Array<{ band: number; name: string }>> {
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    return [];
  }
  const out: Array<{ band: number; name: string }> = [];
  for (const name of names) {
    const m = INSTANCE_INDEX_BAND_DIR.exec(name);
    if (m) out.push({ band: Number(m[1]), name });
  }
  return out.sort((a, b) => a.band - b.band);
}

/** Contiguous groups of bucket names with roughly equal bytes. */
function planSlices(buckets: Array<{ name: string; size: number }>, wanted: number): string[][] {
  const n = Math.max(1, Math.min(buckets.length, Math.floor(wanted)));
  let remaining = buckets.reduce((s, b) => s + b.size, 0);
  const out: string[][] = [];
  let cur: string[] = [];
  let acc = 0;
  for (let i = 0; i < buckets.length; i++) {
    const b = buckets[i];
    cur.push(b.name);
    acc += b.size;
    // Re-aim at (bytes left / slices left) after every cut, so the last slices are not starved;
    // always leave at least one file for each slice still to come.
    const slicesLeft = n - out.length;
    const filesLeft = buckets.length - i - 1;
    if (slicesLeft > 1 && filesLeft >= slicesLeft - 1 && (acc >= remaining / slicesLeft || filesLeft === slicesLeft - 1)) {
      out.push(cur);
      remaining -= acc;
      cur = [];
      acc = 0;
    }
  }
  if (cur.length) out.push(cur);
  return out;
}

function planUnits(
  rowsByCoarse: Map<number, number>,
  p: Pick<Progress, 'adoptBelow' | 'hiBand' | 'bandsPerCoarse' | 'coarseParts' | 'rebuildBands' | 'chunkRows'>
): Unit[] {
  const units: Unit[] = [];
  for (let c = 0; c <= p.coarseParts; c++) {
    const rows = rowsByCoarse.get(c) ?? 0;
    if (rows <= 0) continue;
    const parts = Math.max(1, Math.ceil(rows / p.chunkRows));
    if (c === p.coarseParts) {
      // The extra partition holds the re-built bands below the adoption point.
      const bands = p.rebuildBands;
      const per = Math.max(1, Math.ceil(bands.length / Math.min(parts, Math.max(1, bands.length))));
      for (let i = 0, j = 0; i < bands.length; i += per, j++) {
        units.push({ id: `r${j}`, coarse: c, bands: bands.slice(i, i + per), partRows: rows });
      }
      continue;
    }
    const lo = p.adoptBelow + c * p.bandsPerCoarse;
    const hi = Math.min(lo + p.bandsPerCoarse, p.hiBand + 1);
    const span = hi - lo;
    const step = Math.max(1, Math.ceil(span / Math.min(parts, span)));
    for (let a = lo, j = 0; a < hi; a += step, j++) {
      units.push({ id: `c${c}-${j}`, coarse: c, lo: a, hi: Math.min(a + step, hi), partRows: rows });
    }
  }
  return units;
}

const unitPredicate = (u: Unit) =>
  u.bands ? `iid_band IN (${u.bands.join(',')})` : `iid_band >= ${u.lo} AND iid_band < ${u.hi}`;

/**
 * Build (or resume building) `<root>/_instance_index`. Offline tool: run it ahead of time, never
 * from a visitor request. The live index (or none, so the API scans) stays in service until the
 * finished one is swapped in.
 */
export async function buildInstanceIndex(opts: BuildInstanceIndexOptions): Promise<BuildInstanceIndexResult> {
  const log = opts.log ?? (() => undefined);
  const hooks = opts.hooks ?? {};
  const root = opts.root;
  const started = Date.now();
  const fingerprint = await fingerprintRoot(root);
  if (!fingerprint) throw new Error('No mid_bucket=*/instances.parquet files found under the root');

  const stage = `${instanceIndexDir(root)}.building`;
  const work = opts.tempDir
    ? path.join(opts.tempDir, `pgcr-instance-index-${createHash('sha1').update(path.resolve(root)).digest('hex').slice(0, 10)}`)
    : `${stage}.work`;
  const s1Dir = path.join(work, 's1');
  const duckTmp = path.join(work, 'duckdb');
  const progressPath = path.join(stage, PROGRESS_FILE);
  const size = INSTANCE_INDEX_BAND_SIZE;
  const chunkRowsOpt = Math.max(1_000, Math.floor(opts.chunkRows ?? DEFAULT_CHUNK_ROWS));
  const spillPerRow = Math.max(1, opts.spillBytesPerRow ?? DEFAULT_SPILL_BYTES_PER_ROW);

  const db = await Database.create(':memory:');
  /**
   * Everything that reads or writes files this builder later renames or deletes goes through
   * `db.exec`, never `db.all`: on Windows a statement prepared by `all()` keeps its source files
   * locked until the JS object is garbage-collected (renaming/deleting them then fails with
   * EPERM/EBUSY), while `exec` releases them when the statement returns. Results come back through
   * a small JSON file.
   */
  let querySeq = 0;
  const qrows = async (sql: string): Promise<Array<Record<string, unknown>>> => {
    const file = `${stage}.q${process.pid}-${querySeq++}.json`;
    try {
      await db.exec(`COPY (${sql}) TO ${sqlPath(file)} (FORMAT JSON, ARRAY true)`);
      return JSON.parse(await fs.readFile(file, 'utf8'));
    } finally {
      await rmTree(file, { force: true }).catch(() => undefined);
    }
  };
  /** Rows in the parquet files matched by `glob` (footers only); 0 when nothing matches. */
  const footerRows = async (glob: string): Promise<number> => {
    try {
      const r = await qrows(
        `SELECT CAST(coalesce(sum(num_rows), 0) AS VARCHAR) AS n FROM parquet_file_metadata(${sqlPath(glob)})`
      );
      return toNum(r[0]?.n);
    } catch (error) {
      if (/No files found/i.test(error instanceof Error ? error.message : '')) return 0;
      throw error;
    }
  };
  let heartbeat: NodeJS.Timeout | undefined;
  let peakTempBytes = 0;
  const live = {
    stage: 'init',
    totalRootBytes: 0,
    rootBytesDoneRun: 0,
    rootBytesDoneBefore: 0,
    slicesDone: 0,
    slicesTotal: 0,
    unitsDone: 0,
    unitsTotal: 0,
    unitRowsDoneRun: 0,
    unitRowsTotal: 0,
    bandsWritten: 0,
    stage1RunStartedAt: 0,
    stage2RunStartedAt: 0,
  };
  const sampleTemp = async () => {
    peakTempBytes = Math.max(peakTempBytes, await dirBytes(work));
    return peakTempBytes;
  };
  const heartbeatLine = async (): Promise<string> => {
    const elapsed = (Date.now() - started) / 1000;
    const temp = await sampleTemp();
    const bits = [`[${live.stage}] elapsed ${fmtDuration(elapsed)}`];
    if (live.stage === 'scan') {
      const done = live.rootBytesDoneBefore + live.rootBytesDoneRun;
      const secs = (Date.now() - live.stage1RunStartedAt) / 1000;
      const rate = live.rootBytesDoneRun > 0 && secs > 0 ? live.rootBytesDoneRun / secs : 0;
      const remain = live.totalRootBytes - done;
      bits.push(`slices ${live.slicesDone}/${live.slicesTotal}`, `root read ${fmtBytes(done)}/${fmtBytes(live.totalRootBytes)}`);
      bits.push(rate ? `${(rate / 1024 ** 2).toFixed(0)} MiB/s, scan ETA ${fmtDuration(remain / rate)}` : 'scan ETA n/a until a slice finishes');
    } else if (live.stage === 'sort') {
      const secs = (Date.now() - live.stage2RunStartedAt) / 1000;
      const rate = live.unitRowsDoneRun > 0 && secs > 0 ? live.unitRowsDoneRun / secs : 0;
      const remain = live.unitRowsTotal - live.unitRowsDoneRun;
      bits.push(`units ${live.unitsDone}/${live.unitsTotal}`, `bands written ${live.bandsWritten}`);
      bits.push(rate ? `${Math.round(rate).toLocaleString('en-US')} rows/s, sort ETA ${fmtDuration(remain / rate)}` : 'sort ETA n/a until a unit finishes');
    }
    bits.push(`temp ${fmtBytes(temp)} (peak ${fmtBytes(peakTempBytes)})`);
    return bits.join(' | ');
  };
  const startHeartbeat = () => {
    const every = Math.min(60_000, Math.max(5, Math.floor(opts.heartbeatMs ?? 60_000)));
    heartbeat = setInterval(() => {
      void heartbeatLine().then((line) => (heartbeat ? log(line) : undefined), () => undefined);
    }, every);
    heartbeat.unref?.();
  };
  const stopHeartbeat = () => {
    if (heartbeat) clearInterval(heartbeat);
    heartbeat = undefined;
  };
  const setStage = (name: string) => {
    live.stage = name;
  };

  const discard = async () => {
    await rmTree(stage, { recursive: true, force: true }).catch(() => undefined);
    await rmTree(work, { recursive: true, force: true }).catch(() => undefined);
  };

  try {
    await db.all(`SET threads=${Math.max(1, Math.floor(opts.threads ?? 8))}`);
    await db.all(`SET memory_limit='${sqlStr(opts.memoryLimit ?? DEFAULT_MEMORY_LIMIT)}'`);

    const stats = await probeRootStats(db, root);
    if (!stats) {
      throw new Error(
        'Cannot index this root: instance_id must be an integer column with row-group statistics in every file'
      );
    }
    const rootRows = Number(stats.rows);
    const loBand = Number(stats.min / BigInt(size));
    const hiBand = Number(stats.max / BigInt(size));

    // Root bucket files, in a fixed order.
    const bucketNames = (await fs.readdir(root, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && e.name.startsWith(ROOT_BUCKET_PREFIX))
      .map((e) => e.name)
      .sort();
    const buckets: Array<{ name: string; size: number }> = [];
    for (const name of bucketNames) {
      const st = await fs.stat(path.join(root, name, ROOT_BUCKET_FILE)).catch(() => null);
      if (st) buckets.push({ name, size: st.size });
    }
    const totalRootBytes = buckets.reduce((s, b) => s + b.size, 0);
    live.totalRootBytes = totalRootBytes;
    const bucketSize = new Map(buckets.map((b) => [b.name, b.size]));

    await db.all(`SET temp_directory='${sqlStr(duckTmp)}'`);

    /** Fail early when the temp volume cannot hold the expected spill. Creates nothing. */
    const assertTempSpace = async (rowsToStage: number): Promise<void> => {
      if (rowsToStage <= 0) return;
      const stageBytes = Math.ceil(rowsToStage * spillPerRow);
      const sortBytes = Math.min(chunkRowsOpt, rowsToStage) * SORT_SPILL_BYTES_PER_ROW;
      const need = stageBytes + sortBytes;
      const free = await freeBytes(work);
      log(
        `expected temp spill ~${fmtBytes(need)} (stage-1 files ~${fmtBytes(stageBytes)} + one sort ~${fmtBytes(sortBytes)}) in ${work.replace(/\\/g, '/')}; ` +
          (free === null ? 'free space unknown' : `free ${fmtBytes(free)}`)
      );
      if (free !== null && free < need * SPACE_SAFETY) {
        throw new PreflightError(
          `Not enough free space for the build's temp spill: need about ${fmtBytes(need * SPACE_SAFETY)}, ` +
            `${fmtBytes(free)} free. Point --temp-dir at a volume with room (or free space) and rerun.`
        );
      }
    };

    // ---- decide: resume, adopt, or start fresh -------------------------------------------------
    let progress: Progress | null = opts.restart ? null : await readProgress(stage);
    let resumed = false;
    if (opts.restart) {
      log('restart requested: discarding any earlier staging, progress and spill');
      await discard();
    } else if (progress) {
      const compatible =
        progress.version === PROGRESS_VERSION &&
        progress.fingerprint === fingerprint &&
        progress.bandSize === size &&
        progress.rootRows === String(stats.rows);
      if (compatible) {
        resumed = true;
      } else {
        log('progress file belongs to a different root state or version: discarding the earlier staging');
        progress = null;
        await discard();
      }
    }

    const saveProgress = async () => {
      if (progress) await writeJsonAtomic(progressPath, progress);
    };

    if (!progress) {
      await rmTree(work, { recursive: true, force: true });
      let adoptBelow = loBand;
      let adopted: number[] = [];
      let adoptedRows = 0;
      let rebuild: number[] = [];
      const stagedExists = await fs.stat(stage).then(() => true, () => false);

      if (opts.adoptBandsBelow !== undefined && stagedExists) {
        const n = Math.max(loBand, Math.floor(opts.adoptBandsBelow));
        adoptBelow = n;
        log(`adopting bands below ${n} from the existing staging dir (bands >= ${n} are deleted and rebuilt)`);
        // Anything that is not a band directory is leftover state of the old run.
        for (const name of await fs.readdir(stage)) {
          if (!INSTANCE_INDEX_BAND_DIR.test(name)) await rmTree(path.join(stage, name), { recursive: true, force: true });
        }
        const dirs = await listBandDirs(stage);
        for (const d of dirs.filter((x) => x.band >= n)) await rmTree(path.join(stage, d.name), { recursive: true, force: true });
        const below = dirs.filter((x) => x.band < n);

        // Footer-only row estimate first, so the temp-space check can fail before any validation.
        let adoptableRows = 0;
        try {
          adoptableRows = await footerRows(path.join(stage, 'iid_band=*', '*.parquet'));
        } catch {
          adoptableRows = 0; // unreadable footer: assume nothing adopted (largest spill)
        }
        await assertTempSpace(Math.max(0, rootRows - adoptableRows));
        // DuckDB spills the adopted-band order check to temp_directory, whose parent must exist.
        await fs.mkdir(duckTmp, { recursive: true });

        for (const { band, name, verdict } of await validateAdoptedBands(qrows, stage, below, size, log)) {
          if (verdict.ok) {
            adopted.push(band);
            adoptedRows += verdict.rows;
          } else {
            log(`adopted band ${band} failed validation (${verdict.reason}); it will be rebuilt`);
            rebuild.push(band);
            await rmTree(path.join(stage, name), { recursive: true, force: true });
          }
        }
        log(`adopted ${adopted.length} band(s) (${adoptedRows} rows), ${rebuild.length} to rebuild`);
      } else {
        if (opts.adoptBandsBelow !== undefined) log('--adopt-bands-below given but there is no staging dir; building from scratch');
        if (stagedExists) {
          const old = await listBandDirs(stage);
          if (old.length) log(`discarding ${old.length} band(s) of an earlier staging dir (use adoptBandsBelow to keep them)`);
        }
        await assertTempSpace(rootRows);
        await rmTree(stage, { recursive: true, force: true });
      }

      const stagedRows = Math.max(0, rootRows - adoptedRows);
      const span = Math.max(0, hiBand - adoptBelow + 1);
      const chunkRows = chunkRowsOpt;
      const coarseWanted = opts.coarsePartitions ?? Math.min(MAX_COARSE_PARTITIONS, Math.ceil(stagedRows / chunkRows));
      const coarseParts = span === 0 ? 0 : Math.max(1, Math.min(Math.floor(coarseWanted), span));
      const bandsPerCoarse = coarseParts ? Math.ceil(span / coarseParts) : 1;
      const sliceWanted = opts.scanSlices ?? Math.min(64, Math.max(1, Math.ceil(totalRootBytes / (16 * GIB))));
      const slices = planSlices(buckets, sliceWanted);
      if (adopted.length || rebuild.length) await assertTempSpace(stagedRows);
      await fs.mkdir(stage, { recursive: true });

      progress = {
        version: PROGRESS_VERSION,
        fingerprint,
        bandSize: size,
        rootRows: String(stats.rows),
        loBand,
        hiBand,
        adoptBelow,
        adoptedBands: adopted.sort((a, b) => a - b),
        adoptedRows,
        rebuildBands: rebuild.sort((a, b) => a - b),
        coarseParts,
        bandsPerCoarse,
        chunkRows,
        slices,
        sliceBytes: slices.map((names) => names.reduce((s, n) => s + (bucketSize.get(n) ?? 0), 0)),
        slicesDone: {},
        stage1Rows: null,
        plan: null,
        unitsDone: {},
      };
      await saveProgress();
    } else {
      log(`resuming from ${progressPath.replace(/\\/g, '/')}`);
    }
    const p = progress as Progress;

    live.slicesTotal = p.slices.length;
    const totalFiles = buckets.length;
    let rootFilesRead = 0;
    let stage1Seconds = 0;
    let stage2Seconds = 0;
    let unitsBuilt = 0;
    startHeartbeat();

    // ---- bring resumed state in line with what is on disk --------------------------------------
    // Bands of the staging dir that no finished unit owns are leftovers of an interrupted unit.
    if (resumed) {
      const owned = new Set<number>([...p.adoptedBands]);
      for (const u of Object.values(p.unitsDone)) for (const b of u.bands) owned.add(b);
      for (const d of await listBandDirs(stage)) {
        if (!owned.has(d.band)) await rmTree(path.join(stage, d.name), { recursive: true, force: true });
      }
      for (const [id, u] of Object.entries(p.unitsDone)) {
        const missing = (await Promise.all(u.bands.map((b) => fs.stat(path.join(stage, `iid_band=${b}`)).then(() => false, () => true)))).some(Boolean);
        if (missing) delete p.unitsDone[id];
      }
    }
    await rmTree(path.join(stage, UNIT_SCRATCH), { recursive: true, force: true });
    await rmTree(path.join(stage, 'manifest.json'), { recursive: true, force: true }).catch(() => undefined);

    const nothingToBuild = p.coarseParts === 0 && p.rebuildBands.length === 0;
    const allUnitsDone = () => !!p.plan && p.plan.every((u) => p.unitsDone[u.id]);
    live.unitsDone = Object.keys(p.unitsDone).length;
    live.bandsWritten = Object.values(p.unitsDone).reduce((s, u) => s + u.bands.length, 0);

    // ---- stage 1: scan the root once ------------------------------------------------------------
    if (!nothingToBuild && !allUnitsDone()) {
      setStage('scan');
      live.stage1RunStartedAt = Date.now();
      // A finished slice whose spill vanished or changed must be scanned again. Row counts can be
      // compared only while no partition spill has been freed yet (that is, before stage 2 started).
      for (const k of Object.keys(p.slicesDone)) {
        const dir = path.join(s1Dir, `slice-${k}`);
        let ok = await fs.stat(dir).then(() => true, () => false);
        if (ok && !p.plan) {
          ok = (await footerRows(path.join(dir, 'coarse=*', '*.parquet')).catch(() => -1)) === p.slicesDone[k].rows;
        }
        if (!ok) {
          log(`stage-1 spill of slice ${k} is missing or changed; it will be scanned again`);
          delete p.slicesDone[k];
          p.stage1Rows = null;
        }
      }
      for (const name of await fs.readdir(s1Dir).catch(() => [] as string[])) {
        const m = /^slice-(\d+)$/.exec(name);
        if (!m || !p.slicesDone[m[1]]) await rmTree(path.join(s1Dir, name), { recursive: true, force: true });
      }
      live.slicesDone = Object.keys(p.slicesDone).length;
      live.rootBytesDoneBefore = Object.keys(p.slicesDone).reduce((s, k) => s + (p.sliceBytes[Number(k)] ?? 0), 0);

      const pending = p.slices.map((_, k) => k).filter((k) => !p.slicesDone[k]);
      if (pending.length) {
        await fs.mkdir(s1Dir, { recursive: true });
        await db.all(`SET preserve_insertion_order=false`);
        const keep = p.rebuildBands.length
          ? `(iid_band >= ${p.adoptBelow} OR iid_band IN (${p.rebuildBands.join(',')}))`
          : `iid_band >= ${p.adoptBelow}`;
        // Without rebuilt bands the id floor can also be pushed down to row-group statistics.
        const pushdown = p.rebuildBands.length ? '' : `WHERE instance_id >= ${p.adoptBelow * size}`;
        const coarseExpr = `CASE WHEN iid_band >= ${p.adoptBelow} THEN (iid_band - ${p.adoptBelow}) // ${p.bandsPerCoarse} ELSE ${p.coarseParts} END`;
        for (const k of pending) {
          const names = p.slices[k];
          const files = names.map((n) => path.join(root, n, ROOT_BUCKET_FILE));
          await hooks.onSliceStart?.(k, files);
          const partial = path.join(s1Dir, `slice-${k}.partial`);
          await rmTree(partial, { recursive: true, force: true });
          const sliceStarted = Date.now();
          await db.exec(
            `COPY (
               SELECT instance_id, membership_id, mid_bucket, ${coarseExpr} AS coarse FROM (
                 SELECT instance_id, membership_id, mid_bucket, instance_id // ${size} AS iid_band FROM (
                   SELECT CAST(instance_id AS BIGINT) AS instance_id,
                          CAST(membership_id AS BIGINT) AS membership_id,
                          CAST(mid_bucket AS SMALLINT) AS mid_bucket
                   FROM read_parquet([${files.map(sqlPath).join(', ')}], hive_partitioning = true, union_by_name = true)
                   ${pushdown}
                 )
               ) WHERE ${keep}
             ) TO ${sqlPath(partial)} (FORMAT PARQUET, PARTITION_BY (coarse), OVERWRITE_OR_IGNORE true, COMPRESSION ZSTD)`
          );
          rootFilesRead += names.length;
          // Rows as written, from the footers of what is on disk (0 files when the slice kept no rows).
          const rows = await footerRows(path.join(partial, 'coarse=*', '*.parquet'));
          await sampleTemp();
          await hooks.beforeSliceCommit?.(k);
          const final = path.join(s1Dir, `slice-${k}`);
          await rmTree(final, { recursive: true, force: true });
          await fs.mkdir(partial, { recursive: true }); // a slice with no rows to keep still commits
          await fs.rename(partial, final);
          p.slicesDone[k] = { rows };
          await saveProgress();
          live.slicesDone++;
          live.rootBytesDoneRun += p.sliceBytes[k] ?? 0;
          log(`slice ${live.slicesDone}/${live.slicesTotal} done: ${names.length} file(s), ${rows} rows, ${((Date.now() - sliceStarted) / 1000).toFixed(1)} s`);
          await hooks.afterSliceCommit?.(k);
        }
        await db.all(`SET preserve_insertion_order=true`);
      }
      stage1Seconds = (Date.now() - live.stage1RunStartedAt) / 1000;

      // The early row-count check: stage 1 must carry every row of the bands still to build.
      const staged = Object.values(p.slicesDone).reduce((s, x) => s + x.rows, 0);
      p.stage1Rows = staged;
      const expected = rootRows - p.adoptedRows;
      if (staged !== expected) {
        throw new NonResumableError(
          `Row count mismatch after the scan: ${staged} rows staged for the bands still to build, but the root has ` +
            `${rootRows} rows and ${p.adoptedRows} are in adopted bands (expected ${expected}). The root has rows the index ` +
            `cannot represent (for example a NULL instance_id), or adopted bands do not come from this root. Nothing was swapped in.`
        );
      }
      await saveProgress();
    }

    // ---- plan stage 2 ---------------------------------------------------------------------------
    if (!nothingToBuild && !p.plan) {
      const r = await qrows(
        `SELECT CAST(regexp_extract(file_name, 'coarse=(\\d+)', 1) AS INTEGER) AS c, CAST(sum(num_rows) AS VARCHAR) AS n
         FROM parquet_file_metadata(${sqlPath(path.join(s1Dir, 'slice-*', 'coarse=*', '*.parquet'))}) GROUP BY 1`
      ).catch(() => [] as Array<Record<string, unknown>>);
      const rowsByCoarse = new Map<number, number>(r.map((x) => [Number(x.c), toNum(x.n)]));
      p.plan = planUnits(rowsByCoarse, p);
      await saveProgress();
    }
    const plan = p.plan ?? [];
    live.unitsTotal = plan.length;
    live.unitsDone = plan.filter((u) => p.unitsDone[u.id]).length;
    live.unitRowsTotal = Math.max(0, (p.stage1Rows ?? 0) - Object.values(p.unitsDone).reduce((s, u) => s + u.rows, 0));
    log(
      `plan: ${p.slices.length} scan slice(s) over ${totalFiles} file(s), ${p.coarseParts} coarse partition(s), ${plan.length} sort unit(s), ` +
        `${p.adoptedBands.length} adopted band(s)`
    );

    // ---- stage 2: sort each unit into final band dirs -------------------------------------------
    if (plan.some((u) => !p.unitsDone[u.id])) {
      setStage('sort');
      live.stage2RunStartedAt = Date.now();
      for (const u of plan) {
        if (p.unitsDone[u.id]) continue;
        await hooks.onUnitStart?.(u.id);
        const scratch = path.join(stage, UNIT_SCRATCH);
        await rmTree(scratch, { recursive: true, force: true });
        const src = path.join(s1Dir, 'slice-*', `coarse=${u.coarse}`, '*.parquet');
        // Same ordering and COPY options as the old builder, so the band files are equivalent.
        await db.exec(
          `COPY (
             SELECT instance_id, membership_id, mid_bucket, iid_band FROM (
               SELECT instance_id, membership_id, mid_bucket, instance_id // ${size} AS iid_band
               FROM read_parquet(${sqlPath(src)}, hive_partitioning = false)
             ) WHERE ${unitPredicate(u)}
             ORDER BY instance_id, membership_id
           ) TO ${sqlPath(scratch)} (FORMAT PARQUET, PARTITION_BY (iid_band), OVERWRITE_OR_IGNORE true,
                                    COMPRESSION ZSTD, ROW_GROUP_SIZE 30000)`
        );
        const rows = await footerRows(path.join(scratch, 'iid_band=*', '*.parquet'));
        await sampleTemp();
        await hooks.beforeUnitCommit?.(u.id);
        const produced = await listBandDirs(scratch);
        for (const d of produced) {
          await rmTree(path.join(stage, d.name), { recursive: true, force: true });
          await fs.rename(path.join(scratch, d.name), path.join(stage, d.name));
        }
        await rmTree(scratch, { recursive: true, force: true });
        p.unitsDone[u.id] = { rows, bands: produced.map((d) => d.band) };
        await saveProgress();
        unitsBuilt++;
        live.unitsDone++;
        live.unitRowsDoneRun += rows;
        live.bandsWritten += produced.length;
        // Once all units of a partition are written, they must carry exactly the rows stage 1
        // staged for it (a short count means the spill lost files). The spill itself is removed
        // only at the end: its peak is the end of stage 1 anyway, and files just read can stay
        // locked on Windows for a while.
        const siblings = plan.filter((x) => x.coarse === u.coarse);
        if (siblings.every((x) => p.unitsDone[x.id])) {
          const written = siblings.reduce((s, x) => s + p.unitsDone[x.id].rows, 0);
          if (written !== u.partRows) {
            throw new NonResumableError(
              `Partition ${u.coarse} sorted ${written} rows but stage 1 staged ${u.partRows}; the spill is incomplete. Nothing was swapped in.`
            );
          }
        }
        log(`unit ${live.unitsDone}/${live.unitsTotal} (${u.id}) done: ${rows} rows, ${produced.length} band(s)`);
        await hooks.afterUnitCommit?.(u.id);
      }
      stage2Seconds = (Date.now() - live.stage2RunStartedAt) / 1000;
    }

    // ---- finalize ---------------------------------------------------------------------------
    setStage('finalize');
    await hooks.beforeFinalize?.();
    await rmTree(path.join(stage, UNIT_SCRATCH), { recursive: true, force: true });
    const bands: number[] = [];
    let bytes = 0;
    for (const d of await listBandDirs(stage)) {
      const files = (await fs.readdir(path.join(stage, d.name))).filter((f) => f.endsWith('.parquet'));
      if (!files.length) throw new NonResumableError(`Band ${d.band} has no files`);
      for (const f of files) bytes += (await fs.stat(path.join(stage, d.name, f))).size;
      bands.push(d.band);
    }
    if (!bands.length) throw new NonResumableError('Index build produced no rows');
    const rows = await footerRows(path.join(stage, 'iid_band=*', '*.parquet'));
    if (rows !== rootRows) {
      throw new NonResumableError(
        `Row count mismatch: the index has ${rows} rows but the root has ${rootRows}. The index was not swapped in.`
      );
    }
    // The root must not have changed while the index was being built.
    if ((await fingerprintRoot(root)) !== fingerprint) {
      throw new NonResumableError('The root changed while the index was being built; index discarded');
    }
    const manifest: InstanceIndexManifest = {
      version: INSTANCE_INDEX_VERSION,
      complete: true,
      fingerprint,
      bandSize: INSTANCE_INDEX_BAND_SIZE,
      bands,
      rows,
      minInstanceId: String(stats.min),
      maxInstanceId: String(stats.max),
      builtAt: new Date().toISOString(),
    };
    await writeJsonAtomic(path.join(stage, 'manifest.json'), manifest);

    const finalDir = instanceIndexDir(root);
    const previous = `${finalDir}.previous`;
    await rmTree(previous, { recursive: true, force: true });
    const hadPrevious = await fs.stat(finalDir).then(() => true, () => false);
    if (hadPrevious) await fs.rename(finalDir, previous);
    await fs.rename(stage, finalDir);
    if (hadPrevious) await rmTree(previous, { recursive: true, force: true });
    // Only after the swap: a crash before it still leaves a resumable staging dir.
    await rmTree(path.join(finalDir, PROGRESS_FILE), { force: true });
    await sampleTemp();
    await rmTree(work, { recursive: true, force: true });

    stopHeartbeat();
    const seconds = (Date.now() - started) / 1000;
    log(`index ready: ${rows} rows, ${bands.length} bands, ${bytes} bytes, ${seconds.toFixed(1)} s (peak temp ${fmtBytes(peakTempBytes)})`);
    return {
      root,
      rows,
      bands: bands.length,
      bytes,
      seconds,
      minInstanceId: String(stats.min),
      maxInstanceId: String(stats.max),
      rootFilesRead,
      rootFiles: totalFiles,
      slices: p.slices.length,
      units: plan.length,
      unitsBuilt,
      adoptedBands: p.adoptedBands.length,
      rebuiltBands: p.rebuildBands.length,
      stagedRows: p.stage1Rows ?? 0,
      resumed,
      peakTempBytes,
      stage1Seconds,
      stage2Seconds,
    };
  } catch (error) {
    if (error instanceof NonResumableError) {
      await discard();
    } else if (!(error instanceof PreflightError)) {
      log(`build interrupted; staging and spill kept so a rerun resumes (${stage.replace(/\\/g, '/')}, ${work.replace(/\\/g, '/')})`);
    }
    throw error;
  } finally {
    stopHeartbeat();
    await db.close().catch(() => undefined);
  }
}

interface BandVerdict {
  ok: boolean;
  rows: number;
  reason: string;
}

/**
 * Trust nothing an earlier run left behind: the band must open, hold exactly the expected columns
 * and types, only ids of its own band, and be sorted by instance_id within each file (that is what
 * makes row-group statistics prune a lookup).
 *
 * "Sorted" is checked with a small tolerance on purpose. Measured on DuckDB 1.4.2: a
 * `COPY (... ORDER BY ...) TO ... (PARTITION_BY ...)` writes each file from several threads and does
 * not keep chunk order, so even a correct build has a few chunk-sized displacements per file (about
 * one inversion per 100k rows). The old builder and this one use the same COPY and share that
 * property; a lookup is still correct (it filters by id) and prunes all but a few row groups. A
 * band that is truly unsorted (reversed, shuffled, another band's data) has inversions on the order
 * of its row count and fails. The order of rows sharing one instance_id is not checked.
 */
async function validateBand(
  qrows: (sql: string) => Promise<Array<Record<string, unknown>>>,
  dir: string,
  band: number,
  size: number
): Promise<BandVerdict> {
  const bad = (reason: string): BandVerdict => ({ ok: false, rows: 0, reason });
  const glob = path.join(dir, '*.parquet').replace(/\\/g, '/');
  try {
    const files = (await fs.readdir(dir)).filter((f) => f.endsWith('.parquet'));
    if (!files.length) return bad('no parquet files');
    const cols = await qrows(`SELECT column_name, column_type FROM (DESCRIBE SELECT * FROM read_parquet('${sqlStr(glob)}', hive_partitioning = false))`);
    const shape = cols.map((c) => `${c.column_name}:${c.column_type}`).join(',');
    if (shape !== 'instance_id:BIGINT,membership_id:BIGINT,mid_bucket:SMALLINT') return bad(`unexpected columns ${shape}`);
    const r = await qrows(
      `SELECT CAST(count(*) AS VARCHAR) AS n,
              CAST(min(instance_id) AS VARCHAR) AS mn,
              CAST(max(instance_id) AS VARCHAR) AS mx,
              CAST(count(*) FILTER (WHERE instance_id IS NULL OR membership_id IS NULL) AS VARCHAR) AS nulls,
              CAST(count(*) FILTER (WHERE pi > instance_id) AS VARCHAR) AS unsorted
       FROM (
         SELECT instance_id, membership_id, lag(instance_id) OVER w AS pi
         FROM read_parquet('${sqlStr(glob)}', hive_partitioning = false, file_row_number = true, filename = true)
         WINDOW w AS (PARTITION BY filename ORDER BY file_row_number)
       )`
    );
    const row = r[0];
    const n = toNum(row?.n);
    if (n === 0) return bad('no rows');
    if (toNum(row.nulls) > 0) return bad('null ids');
    if (BigInt(String(row.mn)) < BigInt(band) * BigInt(size) || BigInt(String(row.mx)) >= BigInt(band + 1) * BigInt(size)) {
      return bad('ids outside the band');
    }
    const inversions = toNum(row.unsorted);
    if (inversions > Math.max(MIN_ALLOWED_INVERSIONS, Math.ceil(n * MAX_INVERSION_FRACTION))) {
      return bad(`not sorted (${inversions} out-of-order neighbours in ${n} rows)`);
    }
    return { ok: true, rows: n, reason: '' };
  } catch (error) {
    return bad(`unreadable (${error instanceof Error ? error.message.split('\n')[0] : 'error'})`);
  }
}

type QRows = (sql: string) => Promise<Array<Record<string, unknown>>>;

interface RgMeta {
  rows: number;
  iidMin: bigint | null;
  iidMax: bigint | null;
  iidNulls: number | null;
  midNulls: number | null;
}

interface FileMeta {
  schema: string[];
  rgs: Map<number, RgMeta>;
}

const EXPECTED_SHAPE = 'instance_id:BIGINT,membership_id:BIGINT,mid_bucket:SMALLINT';
/** Adopted bands whose parquet footers are read together. */
const ADOPT_BATCH_BANDS = 250;
/**
 * Rows whose instance_id order is checked in one query. A 250-band window over real-sized bands
 * ran out of memory and spilled tens of GiB; 20 million rows stayed in memory with no spill.
 * The verdict itself is the same one `validateBand` uses.
 */
const ADOPT_SCAN_ROWS = 20_000_000;

const parseBig = (v: unknown): bigint | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return /^-?\d+$/.test(s) ? BigInt(s) : null;
};
const parseCount = (v: unknown): number | null => {
  if (v === null || v === undefined) return null;
  const n = Number(String(v));
  return Number.isFinite(n) ? n : null;
};
const sqlList = (files: string[]) => '[' + files.map(sqlPath).join(', ') + ']';
const normPath = (p: string) => p.replace(/\\/g, '/').toLowerCase();

/**
 * Validate adopted bands in batches. Footers reject a band whose columns or types are wrong, and
 * send a band whose statistics are missing to the full row check. Every other band is then read in
 * row-bounded groups and judged with the same null, range and inversion limits as `validateBand`.
 * Row-group edges are not enough for that verdict: a group can start below its last id and still
 * hide more inversions than the limit, and sorted groups stored out of order add only one inversion
 * per boundary. A band whose files cannot be opened, or whose order scan fails, gets `validateBand`.
 * Results are in the order of bands.
 */
async function validateAdoptedBands(
  qrows: QRows,
  stage: string,
  bands: Array<{ band: number; name: string }>,
  size: number,
  log: (message: string) => void
): Promise<Array<{ band: number; name: string; verdict: BandVerdict }>> {
  const out: Array<{ band: number; name: string; verdict: BandVerdict }> = [];
  let done = 0;
  let fallbacks = 0;
  for (let i = 0; i < bands.length; i += ADOPT_BATCH_BANDS) {
    const batch = bands.slice(i, i + ADOPT_BATCH_BANDS);
    const verdicts = await validateAdoptedBatch(qrows, stage, batch, size);
    for (let k = 0; k < batch.length; k++) {
      if (verdicts[k].fallback) fallbacks++;
      out.push({ band: batch[k].band, name: batch[k].name, verdict: verdicts[k] });
      if (++done % 500 === 0) log('validated ' + done + '/' + bands.length + ' adopted bands');
    }
  }
  if (fallbacks) log(fallbacks + ' adopted band(s) needed the full row check');
  return out;
}

async function validateAdoptedBatch(
  qrows: QRows,
  stage: string,
  batch: Array<{ band: number; name: string }>,
  size: number
): Promise<Array<BandVerdict & { fallback?: boolean }>> {
  const bad = (reason: string): BandVerdict => ({ ok: false, rows: 0, reason });
  const full = async (d: { band: number; name: string }): Promise<BandVerdict & { fallback: boolean }> => ({
    ...(await validateBand(qrows, path.join(stage, d.name), d.band, size)),
    fallback: true,
  });

  const filesOf = new Map<number, string[]>();
  const allFiles: string[] = [];
  for (const d of batch) {
    let names: string[] = [];
    try {
      names = (await fs.readdir(path.join(stage, d.name))).filter((f) => f.endsWith('.parquet'));
    } catch {
      names = [];
    }
    const files = names.sort().map((f) => path.join(stage, d.name, f).replace(/\\/g, '/'));
    filesOf.set(d.band, files);
    allFiles.push(...files);
  }

  const meta = new Map<string, FileMeta>();
  let readable = allFiles;
  if (allFiles.length) {
    // A file that cannot be opened fails a batch query; check files one by one to isolate it.
    try {
      await qrows('SELECT count(*) AS c FROM parquet_file_metadata(' + sqlList(allFiles) + ')');
    } catch {
      readable = [];
      for (const f of allFiles) {
        try {
          await qrows('SELECT count(*) AS c FROM parquet_file_metadata(' + sqlList([f]) + ')');
          readable.push(f);
        } catch {
          /* unreadable: its band falls back to the full check, which reports it */
        }
      }
    }
  }
  const unreadable = new Set(allFiles.filter((f) => !readable.includes(f)).map(normPath));
  try {
    for (const f of readable) meta.set(normPath(f), { schema: [], rgs: new Map() });
    if (readable.length) {
      for (const r of await qrows(
        'SELECT file_name, name, duckdb_type FROM parquet_schema(' + sqlList(readable) + ') WHERE num_children IS NULL'
      )) {
        meta.get(normPath(String(r.file_name)))?.schema.push(String(r.name) + ':' + String(r.duckdb_type));
      }
      for (const r of await qrows(
        'SELECT file_name, row_group_id, row_group_num_rows, path_in_schema, stats_min_value, stats_max_value, stats_null_count ' +
          'FROM parquet_metadata(' + sqlList(readable) + ") WHERE path_in_schema IN ('instance_id', 'membership_id')"
      )) {
        const m = meta.get(normPath(String(r.file_name)));
        if (!m) continue;
        const g = Number(r.row_group_id);
        let rg = m.rgs.get(g);
        if (!rg) {
          rg = { rows: Number(r.row_group_num_rows), iidMin: null, iidMax: null, iidNulls: null, midNulls: null };
          m.rgs.set(g, rg);
        }
        if (r.path_in_schema === 'instance_id') {
          rg.rows = Number(r.row_group_num_rows);
          rg.iidMin = parseBig(r.stats_min_value);
          rg.iidMax = parseBig(r.stats_max_value);
          rg.iidNulls = parseCount(r.stats_null_count);
        } else {
          rg.midNulls = parseCount(r.stats_null_count);
        }
      }
    }
  } catch {
    const res: Array<BandVerdict & { fallback?: boolean }> = [];
    for (const d of batch) res.push(filesOf.get(d.band)?.length ? await full(d) : bad('no parquet files'));
    return res;
  }

  const res: Array<BandVerdict & { fallback?: boolean }> = new Array(batch.length);
  const pending: Array<{ index: number; band: number; files: string[]; rows: number }> = [];
  for (let index = 0; index < batch.length; index++) {
    const d = batch[index];
    const files = filesOf.get(d.band) ?? [];
    if (!files.length) {
      res[index] = bad('no parquet files');
      continue;
    }
    if (files.some((f) => unreadable.has(normPath(f)))) {
      res[index] = await full(d);
      continue;
    }
    let verdict: BandVerdict | 'fallback' | null = null;
    let rows = 0;
    for (const f of files) {
      const m = meta.get(normPath(f));
      if (!m) {
        verdict = 'fallback';
        break;
      }
      if (m.schema.join(',') !== EXPECTED_SHAPE) {
        verdict = bad('unexpected columns ' + m.schema.join(','));
        break;
      }
      const ids = [...m.rgs.keys()].sort((a, b) => a - b);
      if (!ids.length) {
        verdict = 'fallback';
        break;
      }
      let missing = false;
      for (const g of ids) {
        const rg = m.rgs.get(g)!;
        rows += rg.rows;
        if (rg.rows === 0) continue;
        if (rg.iidMin === null || rg.iidMax === null || rg.iidNulls === null || rg.midNulls === null) missing = true;
      }
      if (missing) {
        verdict = 'fallback';
        break;
      }
    }
    if (verdict === 'fallback') res[index] = await full(d);
    else if (verdict) res[index] = verdict;
    else pending.push({ index, band: d.band, files, rows });
  }

  // Same row checks as validateBand, packed so one query stays within ADOPT_SCAN_ROWS.
  for (let i = 0; i < pending.length; ) {
    const pack: typeof pending = [];
    let packRows = 0;
    while (i < pending.length && (pack.length === 0 || packRows + pending[i].rows <= ADOPT_SCAN_ROWS)) {
      pack.push(pending[i]);
      packRows += pending[i].rows;
      i++;
    }
    const files = pack.flatMap((p) => p.files);
    let scanned: Array<Record<string, unknown>> | null = null;
    try {
      scanned = await qrows(
        `SELECT CAST(band AS VARCHAR) AS band,
                CAST(count(*) AS VARCHAR) AS n,
                CAST(min(instance_id) AS VARCHAR) AS mn,
                CAST(max(instance_id) AS VARCHAR) AS mx,
                CAST(count(*) FILTER (WHERE instance_id IS NULL OR membership_id IS NULL) AS VARCHAR) AS nulls,
                CAST(count(*) FILTER (WHERE pi > instance_id) AS VARCHAR) AS unsorted
         FROM (
           SELECT CAST(regexp_extract(replace(filename, chr(92), '/'), 'iid_band=([0-9]+)', 1) AS INTEGER) AS band,
                  instance_id, membership_id,
                  lag(instance_id) OVER (PARTITION BY filename ORDER BY file_row_number) AS pi
           FROM read_parquet(${sqlList(files)}, hive_partitioning = false, file_row_number = true, filename = true)
         ) GROUP BY band`
      );
    } catch {
      scanned = null;
    }
    const byBand = new Map<number, Record<string, unknown>>();
    for (const row of scanned ?? []) byBand.set(Number(row.band), row);
    for (const p of pack) {
      const row = byBand.get(p.band);
      if (!row) {
        res[p.index] = await full(batch[p.index]);
        continue;
      }
      const n = toNum(row.n);
      if (n === 0) {
        res[p.index] = bad('no rows');
        continue;
      }
      if (toNum(row.nulls) > 0) {
        res[p.index] = bad('null ids');
        continue;
      }
      if (BigInt(String(row.mn)) < BigInt(p.band) * BigInt(size) || BigInt(String(row.mx)) >= BigInt(p.band + 1) * BigInt(size)) {
        res[p.index] = bad('ids outside the band');
        continue;
      }
      const inversions = toNum(row.unsorted);
      if (inversions > Math.max(MIN_ALLOWED_INVERSIONS, Math.ceil(n * MAX_INVERSION_FRACTION))) {
        res[p.index] = bad(`not sorted (${inversions} out-of-order neighbours in ${n} rows)`);
        continue;
      }
      res[p.index] = { ok: true, rows: n, reason: '' };
    }
  }
  return res;
}
