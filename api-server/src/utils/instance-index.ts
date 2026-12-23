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
import { ROOT_BUCKET_FILE } from './root-fingerprint';

export const INSTANCE_INDEX_DIR = '_instance_index';
export const INSTANCE_INDEX_VERSION = 1;
/** Same 1M-id band size the D1 played-with layout uses. */
export const INSTANCE_INDEX_BAND_SIZE = 1_000_000;
/** Name of one band directory, e.g. `iid_band=16500`. */
export const INSTANCE_INDEX_BAND_DIR = /^iid_band=(\d+)$/;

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

