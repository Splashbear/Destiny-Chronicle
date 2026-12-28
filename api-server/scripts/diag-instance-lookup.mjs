#!/usr/bin/env node
/**
 * Read-only single-game archive lookup with no request timeout.
 * Prints the per-step timing breakdown. Does not print membership ids or filesystem paths.
 *
 * Usage (from api-server, after npm run build, with the API environment loaded):
 *   npm run diag:instance-lookup -- <instanceId> [D1|D2]
 */
import { loadConfig } from '../dist/utils/config.js';
import { ArchiveService } from '../dist/services/archive.service.js';
import { logger } from '../dist/utils/logger.js';

const instanceId = String(process.argv[2] || '').trim();
const gameArg = String(process.argv[3] || 'D2').trim().toUpperCase();

if (!/^\d+$/.test(instanceId)) {
  console.error('Usage: npm run diag:instance-lookup -- <instanceId> [D1|D2]');
  process.exit(2);
}
if (gameArg !== 'D1' && gameArg !== 'D2') {
  console.error('Game must be D1 or D2');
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
archive.enableInstanceLookupDiagnostics();
let timing = null;
logger.debug = (message, ...args) => {
  if (message === 'Archive instance lookup timing') timing = args[0] ?? null;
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
  bucketDiagnosticsError = 'Could not read bucket row-group diagnostics';
  process.exitCode = 1;
}

console.log(JSON.stringify({
  instanceId,
  game: gameArg,
  rowCount: rows.length,
  wallMs,
  indexes,
  timing,
  bucketFiles,
  ...(bucketDiagnosticsError ? { bucketDiagnosticsError } : {}),
}, null, 2));
