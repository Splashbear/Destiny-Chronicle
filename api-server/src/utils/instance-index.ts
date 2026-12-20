/**
 * Pre-built instance index for D2 gap / extra archive roots.
 *
 * Why: a root's `mid_bucket=*` files are partitioned by membership, so inside every row group the
 * instance ids span almost the whole range and parquet statistics cannot prune. Finding one game in
 * a very large root therefore means scanning all of it (seconds to tens of seconds). This index maps
 * instance -> the memberships (and buckets) that played it, in small files that a lookup reads
 * directly, so the bucket files are then read for only those players.
 *
 * Layout (inside the root it describes; ignored by every `mid_bucket=*` reader):
 *   <root>/_instance_index/manifest.json
 *   <root>/_instance_index/iid_band=<floor(instance_id / 1_000_000)>/*.parquet
 *   file columns: instance_id BIGINT, membership_id BIGINT, mid_bucket SMALLINT   (sorted)
 *
 * Trust rules (a wrong index is a false "not archived", so it is never trusted blindly):
 * - The manifest records the root fingerprint at build time and is written last. An index counts
 *   only when `complete` is true and the fingerprint still equals the root's current one.
 * - The manifest lists every band that has data. A band that is listed but missing on disk means a
 *   damaged index, and the caller must fall back to scanning rather than report "no such game".
 */
import * as fs from 'fs/promises';
import * as path from 'path';
import { Database } from 'duckdb-async';
import { fingerprintRoot, ROOT_BUCKET_FILE } from './root-fingerprint';

export const INSTANCE_INDEX_DIR = '_instance_index';
export const INSTANCE_INDEX_VERSION = 1;
/** Same 1M-id band size the D1 played-with layout uses. */
export const INSTANCE_INDEX_BAND_SIZE = 1_000_000;
const BAND_DIR = /^iid_band=(\d+)$/;

export interface InstanceIndexManifest {
  version: number;
  complete: boolean;
  /** Root fingerprint (see root-fingerprint.ts) the index was built from. */
  fingerprint: string;
  bandSize: number;
  /** Every band that has index data. */
  bands: number[];
  rows: number;
  minInstanceId: string;
  maxInstanceId: string;
  builtAt: string;
}

export type InstanceIndexState =
  | { status: 'valid'; manifest: InstanceIndexManifest; bands: Set<number> }
  | { status: 'absent' }
  | { status: 'stale'; reason: string };

export function instanceIndexBand(instanceId: bigint, bandSize = INSTANCE_INDEX_BAND_SIZE): number {
  return Number(instanceId / BigInt(bandSize));
}

export function instanceIndexDir(root: string): string {
  return path.join(root, INSTANCE_INDEX_DIR);
}

export function instanceIndexBandDir(root: string, band: number): string {
  return path.join(instanceIndexDir(root), `iid_band=${band}`);
}

/** Parquet files of one band (empty when the band directory is missing). */
export async function listInstanceIndexBandFiles(root: string, band: number): Promise<string[]> {
  const dir = instanceIndexBandDir(root, band);
  try {
    const names = (await fs.readdir(dir)).filter((n) => n.endsWith('.parquet')).sort();
    return names.map((n) => path.join(dir, n));
  } catch {
    return [];
  }
}

/** Evaluate the index next to `root` against the root's current `fingerprint`. Never throws. */
export async function loadInstanceIndex(root: string, fingerprint: string): Promise<InstanceIndexState> {
  let raw: string;
  try {
    raw = await fs.readFile(path.join(instanceIndexDir(root), 'manifest.json'), 'utf8');
  } catch {
    return { status: 'absent' };
  }
  let manifest: InstanceIndexManifest;
  try {
    manifest = JSON.parse(raw);
  } catch {
    return { status: 'stale', reason: 'manifest unreadable' };
  }
  if (manifest?.version !== INSTANCE_INDEX_VERSION || manifest.complete !== true) {
    return { status: 'stale', reason: 'index incomplete or from another version' };
  }
  if (manifest.bandSize !== INSTANCE_INDEX_BAND_SIZE || !Array.isArray(manifest.bands)) {
    return { status: 'stale', reason: 'index band layout differs' };
  }
  if (manifest.fingerprint !== fingerprint) {
    return { status: 'stale', reason: 'archive root changed since the index was built' };
  }
  return { status: 'valid', manifest, bands: new Set(manifest.bands.map(Number)) };
}

export interface RootInstanceStats {
  min: bigint;
  max: bigint;
  /** Total rows (sum of row-group value counts for instance_id). */
  rows: bigint;
}

/**
 * Instance-id [min, max] and row count of a root from parquet footers only (no data scan), or null
 * when it cannot be proven: no files, an instance_id column that is not an integer type, or missing
 * statistics in any row group. Null means "unknown", never a guess.
 */
export async function probeRootStats(db: Database, root: string): Promise<RootInstanceStats | null> {
  const glob = path.join(root, 'mid_bucket=*', ROOT_BUCKET_FILE).replace(/\\/g, '/');
  const rows = await db.all(
    `SELECT
       CAST(min(TRY_CAST(stats_min_value AS BIGINT)) FILTER (WHERE type IN ('INT32','INT64')) AS VARCHAR) AS mn,
       CAST(max(TRY_CAST(stats_max_value AS BIGINT)) FILTER (WHERE type IN ('INT32','INT64')) AS VARCHAR) AS mx,
       CAST(sum(num_values) AS VARCHAR) AS vals,
       CAST(count(*) AS VARCHAR) AS total,
       CAST(count(*) FILTER (WHERE type IN ('INT32','INT64')
                               AND TRY_CAST(stats_min_value AS BIGINT) IS NOT NULL
                               AND TRY_CAST(stats_max_value AS BIGINT) IS NOT NULL) AS VARCHAR) AS usable
     FROM parquet_metadata(?)
     WHERE path_in_schema = 'instance_id'`,
    glob
  );
  const row = rows[0];
  if (!row || !row.mn || !row.mx) return null;
  if (Number(row.total) === 0 || row.total !== row.usable) return null;
  const stats = { min: BigInt(String(row.mn)), max: BigInt(String(row.mx)), rows: BigInt(String(row.vals ?? 0)) };
  return stats.min <= stats.max ? stats : null;
}

export interface BuildInstanceIndexOptions {
  root: string;
  threads?: number;
  memoryLimit?: string;
  /** Target rows per sort pass; each pass scans the root once, so fewer passes build faster. */
  chunkRows?: number;
  /** Where DuckDB may spill large sorts; defaults to its own default. */
  tempDir?: string;
  log?: (message: string) => void;
}

export interface BuildInstanceIndexResult {
  root: string;
  rows: number;
  bands: number;
  bytes: number;
  passes: number;
  seconds: number;
  minInstanceId: string;
  maxInstanceId: string;
}

const sqlStr = (s: string) => s.replace(/\\/g, '/').replace(/'/g, "''");

/**
 * Build (or rebuild) `<root>/_instance_index`. Offline tool: run it ahead of time, never from a
 * visitor request. The new index is staged in a sibling directory and swapped in only when complete,
 * so a running server sees either the old index, no index (it then scans), or the finished new one.
 */
export async function buildInstanceIndex(opts: BuildInstanceIndexOptions): Promise<BuildInstanceIndexResult> {
  const log = opts.log ?? (() => undefined);
  const root = opts.root;
  const started = Date.now();
  const fingerprint = await fingerprintRoot(root);
  if (!fingerprint) throw new Error('No mid_bucket=*/instances.parquet files found under the root');

  const db = await Database.create(':memory:');
  const stage = `${instanceIndexDir(root)}.building`;
  try {
    await db.all(`SET threads=${Math.max(1, Math.floor(opts.threads ?? 8))}`);
    await db.all(`SET memory_limit='${sqlStr(opts.memoryLimit ?? '16GB')}'`);
    if (opts.tempDir) await db.all(`SET temp_directory='${sqlStr(opts.tempDir)}'`);

    const stats = await probeRootStats(db, root);
    if (!stats) {
      throw new Error(
        'Cannot index this root: instance_id must be an integer column with row-group statistics in every file'
      );
    }
    await fs.rm(stage, { recursive: true, force: true });
    await fs.mkdir(stage, { recursive: true });

    const size = BigInt(INSTANCE_INDEX_BAND_SIZE);
    const loBand = Number(stats.min / size);
    const hiBand = Number(stats.max / size);
    const chunkRows = Math.max(1_000, Math.floor(opts.chunkRows ?? 100_000_000));
    const passes = Math.max(1, Math.ceil(Number(stats.rows) / chunkRows));
    const bandsPerPass = Math.max(1, Math.ceil((hiBand - loBand + 1) / passes));
    const glob = path.join(root, 'mid_bucket=*', ROOT_BUCKET_FILE).replace(/\\/g, '/');
    log(`root has ${stats.rows} rows, ids ${stats.min}..${stats.max}; ${passes} pass(es) of ~${bandsPerPass} band(s)`);

    let done = 0;
    for (let b = loBand; b <= hiBand; b += bandsPerPass) {
      const lo = BigInt(b) * size;
      const hi = BigInt(Math.min(b + bandsPerPass, hiBand + 1)) * size;
      // Rows are sorted by (instance_id, membership_id), so each band file is sorted and its row
      // groups carry tight instance_id statistics (a lookup reads one row group).
      await db.all(
        `COPY (
           SELECT instance_id, membership_id, mid_bucket, iid_band FROM (
             SELECT CAST(instance_id AS BIGINT) AS instance_id,
                    CAST(membership_id AS BIGINT) AS membership_id,
                    CAST(mid_bucket AS SMALLINT) AS mid_bucket,
                    CAST(instance_id AS BIGINT) // ${INSTANCE_INDEX_BAND_SIZE} AS iid_band
             FROM read_parquet(?, hive_partitioning = true, union_by_name = true)
             WHERE instance_id >= ${lo} AND instance_id < ${hi}
           ) ORDER BY instance_id, membership_id
         ) TO '${sqlStr(stage)}' (FORMAT PARQUET, PARTITION_BY (iid_band), OVERWRITE_OR_IGNORE true,
                                  COMPRESSION ZSTD, ROW_GROUP_SIZE 30000)`,
        glob
      );
      done++;
      log(`pass ${done}/${passes} done (${Math.round((Date.now() - started) / 1000)} s)`);
    }

    const bands: number[] = [];
    let bytes = 0;
    for (const name of await fs.readdir(stage)) {
      const match = BAND_DIR.exec(name);
      if (!match) continue;
      const files = (await fs.readdir(path.join(stage, name))).filter((f) => f.endsWith('.parquet'));
      if (!files.length) throw new Error(`Band ${match[1]} has no files`);
      for (const f of files) bytes += (await fs.stat(path.join(stage, name, f))).size;
      bands.push(Number(match[1]));
    }
    bands.sort((a, b) => a - b);
    if (!bands.length) throw new Error('Index build produced no rows');
    const counted = await db.all(
      `SELECT CAST(count(*) AS VARCHAR) AS n FROM read_parquet(?, hive_partitioning = true)`,
      path.join(stage, 'iid_band=*', '*.parquet').replace(/\\/g, '/')
    );
    const rows = Number(counted[0]?.n ?? 0);

    // The root must not have changed while the index was being built.
    if ((await fingerprintRoot(root)) !== fingerprint) {
      throw new Error('The root changed while the index was being built; index discarded');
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
    await fs.writeFile(path.join(stage, 'manifest.json'), JSON.stringify(manifest), 'utf8');

    const finalDir = instanceIndexDir(root);
    const previous = `${finalDir}.previous`;
    await fs.rm(previous, { recursive: true, force: true });
    const hadPrevious = await fs.stat(finalDir).then(() => true, () => false);
    if (hadPrevious) await fs.rename(finalDir, previous);
    await fs.rename(stage, finalDir);
    if (hadPrevious) await fs.rm(previous, { recursive: true, force: true });

    const seconds = (Date.now() - started) / 1000;
    log(`index ready: ${rows} rows, ${bands.length} bands, ${bytes} bytes, ${seconds.toFixed(1)} s`);
    return {
      root,
      rows,
      bands: bands.length,
      bytes,
      passes,
      seconds,
      minInstanceId: String(stats.min),
      maxInstanceId: String(stats.max),
    };
  } catch (error) {
    await fs.rm(stage, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  } finally {
    await db.close().catch(() => undefined);
  }
}
