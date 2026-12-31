#!/usr/bin/env node
/**
 * Build or extend the Guardian Firsts facts index. Offline tool; rerun the same command to resume.
 *
 *   node scripts/build-firsts-facts-index.mjs --out <index dir> --root D1:<name>=<path> [--root D2:<name>=<path> ...]
 *
 * Options: --threads N (default 2), --memory SIZE (default 2GB), --chunk-files N (default 8),
 *          --restart (discard unfinished staging), --hidden (run detached with no window; log to <out>/build.log).
 * Runs at low process priority. DuckDB spills to <out>/_build/tmp.
 */
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const self = fileURLToPath(import.meta.url);
const args = process.argv.slice(2);
const roots = [];
const opts = {};
let out = '';
let hidden = false;

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  const next = () => {
    if (i + 1 >= args.length) throw new Error('Missing value for ' + a);
    return args[++i];
  };
  if (a === '--out') out = next();
  else if (a === '--root') {
    const v = next();
    const m = /^(D1|D2):([^=]+)=(.+)$/.exec(v);
    if (!m) throw new Error('--root must be D1:<name>=<path> or D2:<name>=<path>');
    roots.push({ game: m[1], name: m[2], path: m[3] });
  } else if (a === '--threads') opts.threads = Number(next());
  else if (a === '--memory') opts.memoryLimit = next();
  else if (a === '--chunk-files') opts.chunkFiles = Number(next());
  else if (a === '--restart') opts.restart = true;
  else if (a === '--hidden') hidden = true;
  else throw new Error('Unknown argument: ' + a);
}
if (!out) throw new Error('Set --out');
if (!roots.length) throw new Error('Set at least one --root');

if (hidden) {
  fs.mkdirSync(out, { recursive: true });
  const fd = fs.openSync(path.join(out, 'build.log'), 'a');
  const child = spawn(process.execPath, [self, ...args.filter((a) => a !== '--hidden')], {
    detached: true,
    windowsHide: true,
    stdio: ['ignore', fd, fd],
    env: process.env,
  });
  child.unref();
  fs.closeSync(fd);
  console.log('Firsts facts index build started in background (pid ' + child.pid + ')');
  process.exit(0);
}

const { buildFirstsFacts, setLowPriority } = require('../dist/services/firsts-facts-index.js');
setLowPriority();
const log = (m) => console.log(new Date().toISOString() + ' ' + m);
const started = Date.now();
try {
  const manifest = await buildFirstsFacts({ ...opts, out, roots, log });
  const summary = manifest.segments.map((s) => ({ game: s.game, root: s.root, rows: s.rows, instances: s.instances, sourceRows: s.sourceRows }));
  log('OK ' + JSON.stringify(summary) + ' totalMs=' + (Date.now() - started) + ' maxRssMB=' + Math.round(process.resourceUsage().maxRSS / 1024));
} catch (e) {
  log('FAILED ' + (e instanceof Error ? e.message : String(e)));
  process.exitCode = 1;
}
