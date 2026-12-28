#!/usr/bin/env node
/**
 * Read-only single-game archive lookup with no request timeout.
 * Prints the per-step timing breakdown. Does not print membership ids or filesystem paths.
 *
 * Usage (from api-server, after npm run build, with the API environment loaded):
 *   npm run diag:instance-lookup -- <instanceId> [D1|D2] [--repeat N]
 */
import { loadConfig } from '../dist/utils/config.js';
import { ArchiveService } from '../dist/services/archive.service.js';
import { logger } from '../dist/utils/logger.js';

const usage = 'Usage: npm run diag:instance-lookup -- <instanceId> [D1|D2] [--repeat N]';
const positional = [];
let repeatArg = '1';
let repeatSeen = false;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--repeat' || arg.startsWith('--repeat=')) {
    if (repeatSeen) {
      console.error('--repeat may only be specified once');
      process.exit(2);
    }
    repeatSeen = true;
    repeatArg = arg === '--repeat' ? String(args[++i] ?? '') : arg.slice('--repeat='.length);
  } else if (arg.startsWith('--')) {
    console.error(usage);
    process.exit(2);
  } else {
    positional.push(arg);
  }
}

const instanceId = String(positional[0] || '').trim();
const gameArg = String(positional[1] || 'D2').trim().toUpperCase();
const repeat = Number(repeatArg);

if (!/^\d+$/.test(instanceId) || positional.length > 2) {
  console.error(usage);
  process.exit(2);
}
if (gameArg !== 'D1' && gameArg !== 'D2') {
  console.error('Game must be D1 or D2');
  process.exit(2);
}
if (!/^\d+$/.test(repeatArg) || !Number.isSafeInteger(repeat) || repeat < 1) {
  console.error('--repeat must be a positive integer');
  process.exit(2);
}

// The service reads the timeout when it is constructed. A diagnostic run must not stop at 1800 ms.
process.env.PGCR_INSTANCE_LOOKUP_TIMEOUT_MS = '600000';
// Startup logs include configured filesystem paths. The printed breakdown does not.
logger.setLevel('error');

const config = loadConfig();
if (!config.leanActivitiesPath) {
  console.error('PGCR_LEAN_ACTIVITIES_PATH is not set');
  process.exit(2);
}

const archive = new ArchiveService(
  config.leanActivitiesPath,
  config.membershipPath,
  config.playerActivitiesLitePath,
  config.midLightExtractDir,
  config.compactIndexRoot,
  config.gapIndexRoot,
  config.enableGapLean,
  config.gapIndexSortedRoot,
  config.gapRelaxComplete,
  config.d1IndexRoots.length ? config.d1IndexRoots : config.d1IndexRoot,
  config.gapIndexExtraRoots
);

await archive.initialize();
if (!archive.isAvailable()) {
  console.error('Archive is not available');
  process.exit(1);
}

await archive.refreshGapRootRanges();
const indexes = archive.describeGapRootIndexes();

for (let run = 1; run <= repeat; run++) {
  // Each run reports only its own reads. Clear cached misses so repeated misses read the archive again.
  archive.enableInstanceLookupDiagnostics();
  if (run > 1) archive.clearInstanceMissCache();
  let timing = null;
  logger.debug = (message, ...logArgs) => {
    if (message === 'Archive instance lookup timing') timing = logArgs[0] ?? null;
  };
  logger.setLevel('debug');
  const started = Date.now();
  const rows = await archive.getActivitiesByInstanceId(instanceId, gameArg);
  const wallMs = Date.now() - started;
  logger.setLevel('error');

  let bucketFiles = [];
  let bucketDiagnosticsError;
  try {
    bucketFiles = await archive.getInstanceLookupDiagnostics(instanceId);
  } catch {
    // DuckDB errors can contain filesystem paths; keep diagnostic output free of them.
    // The lookup itself succeeded, so a summary failure does not fail the command.
    bucketDiagnosticsError = 'Could not read bucket row-group diagnostics';
  }

  console.log(JSON.stringify({
    ...(repeat > 1 ? { run } : {}),
    instanceId,
    game: gameArg,
    rowCount: rows.length,
    wallMs,
    indexes,
    timing,
    bucketFiles,
    ...(bucketDiagnosticsError ? { bucketDiagnosticsError } : {}),
  }, null, 2));
}
