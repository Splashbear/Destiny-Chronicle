#!/usr/bin/env node
/**
 * Build the pre-built instance index (`<root>/_instance_index`) for D2 gap / extra archive roots, so
 * single-game PGCR lookups read a few small files instead of scanning a whole root.
 * Offline tool: run it ahead of time, never as part of a visitor request. The API keeps working
 * (by scanning) while a root has no valid index, and picks a finished index up within about a minute
 * without a restart.
 *
 * Usage (after `npm run build`):
 *   node scripts/build-pgcr-instance-index.mjs --root <dir> [--root <dir2> ...]
 *   node scripts/build-pgcr-instance-index.mjs --from-env      # GAP_INDEX_SORTED_ROOT, GAP_INDEX_ROOT, GAP_INDEX_EXTRA_ROOTS
 * Options:
 *   --threads N        DuckDB threads (default 8)
 *   --memory SIZE      DuckDB memory limit (default 16GB)
 *   --chunk-rows N     rows per sort pass (default 100000000); lower it if memory is tight
 *   --temp-dir DIR     where DuckDB may spill large sorts
 *
 * The root must have integer instance_id with parquet row-group statistics in every file, and is
 * rebuilt from scratch each run (the old index stays in service until the new one is complete).
 */
import { buildInstanceIndex } from '../dist/utils/instance-index.js';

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
  else if (arg === '--temp-dir') opts.tempDir = next();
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

let failed = 0;
for (const root of roots) {
  console.log(`== ${root}`);
  try {
    const result = await buildInstanceIndex({ root, ...opts, log: (m) => console.log(`   ${m}`) });
    console.log(
      `   OK rows=${result.rows} bands=${result.bands} bytes=${result.bytes} passes=${result.passes} seconds=${result.seconds.toFixed(1)}`
    );
  } catch (error) {
    failed++;
    console.error(`   FAILED: ${error instanceof Error ? error.message : error}`);
  }
}
process.exit(failed ? 1 : 0);
