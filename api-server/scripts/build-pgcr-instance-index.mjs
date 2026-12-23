#!/usr/bin/env node
/**
 * Build the pre-built instance index (`<root>/_instance_index`) for D2 gap / extra archive roots, so
 * single-game PGCR lookups read a few small files instead of scanning a whole root.
 * Offline tool: run it ahead of time, never as part of a visitor request. The API keeps working
 * (by scanning) while a root has no valid index, and picks a finished index up within about a minute
 * without a restart. No Bungie calls are made.
 *
 * The root is read ONCE (stage 1: scan into coarse partitions under the temp dir), then each
 * partition is sorted into the final band files (stage 2). The build is resumable: rerun the same
 * command after a crash or kill and it continues from `_progress.json` in the staging dir.
 *
 * Usage (after `npm run build`):
 *   node scripts/build-pgcr-instance-index.mjs --root <dir> [--root <dir2> ...]
 *   node scripts/build-pgcr-instance-index.mjs --from-env      # GAP_INDEX_SORTED_ROOT, GAP_INDEX_ROOT, GAP_INDEX_EXTRA_ROOTS
 * Options:
 *   --threads N              DuckDB threads (default 8)
 *   --memory SIZE            DuckDB memory limit (default 8GB). Keep it well under physical RAM when
 *                            the machine also serves the API.
 *   --temp-dir DIR           where the stage-1 spill and DuckDB sort spill go (default: next to the
 *                            staging dir). Use a fast local disk; the expected size is printed first
 *                            and the build fails early if the volume lacks room.
 *   --chunk-rows N           target rows per stage-2 sort (default 100000000); lower it if memory is tight
 *   --coarse-partitions N    stage-1 partitions (default: rows / chunk-rows, at most 256)
 *   --scan-slices N          stage-1 slices = checkpoints of the single scan (default: one per ~16 GiB of root)
 *   --spill-bytes-per-row N  estimate used for the up-front temp-space check (default 12)
 *   --heartbeat-sec N        progress line interval (default 60, max 60)
 *   --adopt-bands-below N    keep the validated band dirs < N an old multi-pass build already wrote into
 *                            <root>/_instance_index.building (STOP the old build first), delete bands >= N,
 *                            build only the rest. Bands that fail validation are rebuilt. One --root only.
 *   --restart                discard staging, progress and spill from an earlier run and start over
 *
 * The root must have integer instance_id with parquet row-group statistics in every file. The live
 * index stays in service until the new one is complete and swapped in. Ends with an "OK" or
 * "FAILED" line per root; exit code 1 if any root failed. A failure that leaves resumable work
 * (a crash, a full disk) keeps the staging and spill dirs so a rerun continues; use --restart to drop them.
 */
import { buildInstanceIndex } from '../dist/utils/instance-index-builder.js';

const args = process.argv.slice(2);
const roots = [];
const opts = {};
let fromEnv = false;
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  const next = () => args[++i];
  if (arg === '--root') roots.push(next());
  else if (arg === '--from-env') fromEnv = true;
  else if (arg === '--threads') opts.threads = Number(next());
  else if (arg === '--memory') opts.memoryLimit = next();
  else if (arg === '--chunk-rows') opts.chunkRows = Number(next());
  else if (arg === '--coarse-partitions') opts.coarsePartitions = Number(next());
  else if (arg === '--scan-slices') opts.scanSlices = Number(next());
  else if (arg === '--temp-dir') opts.tempDir = next();
  else if (arg === '--spill-bytes-per-row') opts.spillBytesPerRow = Number(next());
  else if (arg === '--heartbeat-sec') opts.heartbeatMs = Number(next()) * 1000;
  else if (arg === '--adopt-bands-below') opts.adoptBandsBelow = Number(next());
  else if (arg === '--restart') opts.restart = true;
  else {
    console.error(`Unknown argument: ${arg}`);
    process.exit(2);
  }
}
if (fromEnv) {
  const split = (v) => String(v || '').split(';').map((s) => s.trim()).filter(Boolean);
  for (const r of [
    ...split(process.env.GAP_INDEX_SORTED_ROOT),
    ...split(process.env.GAP_INDEX_ROOT),
    ...split(process.env.GAP_INDEX_EXTRA_ROOTS),
  ]) {
    if (!roots.includes(r)) roots.push(r);
  }
}
if (!roots.length) {
  console.error('No roots given. Use --root <dir> or --from-env.');
  process.exit(2);
}
for (const key of ['threads', 'chunkRows', 'coarsePartitions', 'scanSlices', 'spillBytesPerRow', 'heartbeatMs', 'adoptBandsBelow']) {
  if (key in opts && !(Number.isFinite(opts[key]) && opts[key] >= 0)) {
    console.error(`Invalid number for --${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`);
    process.exit(2);
  }
}
if (opts.adoptBandsBelow !== undefined && roots.length !== 1) {
  console.error('--adopt-bands-below needs exactly one --root.');
  process.exit(2);
}

const stamp = () => new Date().toISOString().slice(11, 19);
let failed = 0;
for (const root of roots) {
  console.log(`== ${root}`);
  try {
    const result = await buildInstanceIndex({ root, ...opts, log: (m) => console.log(`   ${stamp()} ${m}`) });
    console.log(
      `   OK rows=${result.rows} bands=${result.bands} bytes=${result.bytes} slices=${result.slices} units=${result.units} ` +
        `adopted=${result.adoptedBands} rebuilt=${result.rebuiltBands} root_files_read=${result.rootFilesRead}/${result.rootFiles} ` +
        `peak_temp_bytes=${result.peakTempBytes} seconds=${result.seconds.toFixed(1)}`
    );
  } catch (error) {
    failed++;
    console.error(`   FAILED: ${error instanceof Error ? error.message : error}`);
  }
}
process.exit(failed ? 1 : 0);
