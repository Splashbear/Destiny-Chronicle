#!/usr/bin/env node
/**
 * Diff two accuracy snapshot JSON files (canonical form).
 * Usage: node scripts/diff-accuracy-snapshots.mjs <expected.json> <actual.json>
 * Exit 0 if match, 1 if diffs or bad args.
 */
import { readFileSync, mkdtempSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { tmpdir } from 'node:os';

const [expPath, actPath] = process.argv.slice(2);
if (!expPath || !actPath) {
  console.error('Usage: node scripts/diff-accuracy-snapshots.mjs <expected.json> <actual.json>');
  process.exit(2);
}

const dir = mkdtempSync(join(tmpdir(), 'dc-acc-diff-'));
const entry = resolve('src/app/utils/accuracy-snapshot.ts');
const out = join(dir, 'accuracy-snapshot.cjs');
await build({
  entryPoints: [entry],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: out,
  logLevel: 'error',
});

const require = createRequire(import.meta.url);
const { diffAccuracySnapshots } = require(out);

const expected = JSON.parse(readFileSync(resolve(expPath), 'utf8'));
const actual = JSON.parse(readFileSync(resolve(actPath), 'utf8'));
const diffs = diffAccuracySnapshots(expected, actual);

if (!diffs.length) {
  console.log('MATCH (no diffs)');
  process.exit(0);
}

console.log(`${diffs.length} diff(s):`);
for (const d of diffs) {
  console.log(`  ${d.path}: ${JSON.stringify(d.expected)} → ${JSON.stringify(d.actual)}`);
}
process.exit(1);
