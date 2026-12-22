/**
 * LEGACY multi-pass `_instance_index` builder (PR #217), kept only as the reference for the
 * equivalence tests and the benchmark. Do not use it for real builds: every pass is one full scan
 * of the root, and on roots whose row groups span the whole id range (the large base root) no pass
 * can skip anything, so a build costs (rows / chunkRows) full scans. The single-read builder in
 * `instance-index-builder.ts` replaces it and writes the identical layout.
 */
import * as fs from 'fs/promises';
import * as path from 'path';
import { Database } from 'duckdb-async';
import { fingerprintRoot, ROOT_BUCKET_FILE } from './root-fingerprint';
import {
  INSTANCE_INDEX_BAND_SIZE,
  INSTANCE_INDEX_VERSION,
  instanceIndexDir,
  probeRootStats,
  type InstanceIndexManifest,
} from './instance-index';

const BAND_DIR = /^iid_band=(\d+)$/;

export interface LegacyBuildInstanceIndexOptions {
  root: string;
  threads?: number;
  memoryLimit?: string;
  /** Target rows per sort pass; each pass scans the root once. */
  chunkRows?: number;
  /** Where DuckDB may spill large sorts; defaults to its own default. */
  tempDir?: string;
  log?: (message: string) => void;
}

export interface LegacyBuildInstanceIndexResult {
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

export async function buildInstanceIndexLegacy(
  opts: LegacyBuildInstanceIndexOptions
): Promise<LegacyBuildInstanceIndexResult> {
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
      // `exec` instead of the original `all`: the output files are complete (and unlocked) when the
      // call returns. With `all` the last band's writer can stay open until garbage collection,
      // which made a freshly built reference index unreadable inside the test process.
      await db.exec(
        `COPY (
           SELECT instance_id, membership_id, mid_bucket, iid_band FROM (
             SELECT CAST(instance_id AS BIGINT) AS instance_id,
                    CAST(membership_id AS BIGINT) AS membership_id,
                    CAST(mid_bucket AS SMALLINT) AS mid_bucket,
                    CAST(instance_id AS BIGINT) // ${INSTANCE_INDEX_BAND_SIZE} AS iid_band
             FROM read_parquet('${sqlStr(glob)}', hive_partitioning = true, union_by_name = true)
             WHERE instance_id >= ${lo} AND instance_id < ${hi}
           ) ORDER BY instance_id, membership_id
         ) TO '${sqlStr(stage)}' (FORMAT PARQUET, PARTITION_BY (iid_band), OVERWRITE_OR_IGNORE true,
                                  COMPRESSION ZSTD, ROW_GROUP_SIZE 30000)`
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
