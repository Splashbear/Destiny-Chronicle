#!/usr/bin/env node
/**
 * Build or extend the D1 Played With partner index. Offline tool; rerun the same command to resume.
 *
 *   node scripts/build-d1-partner-index.mjs --out <index dir> [--root <d1 root> ...]
 *
 * Defaults come from D1_PLAYED_WITH_INDEX_ROOT and D1_PLAYED_WITH_ROOTS.
 * Options: --threads N, --memory SIZE, --temp-dir DIR, --chunk-bands N, --buckets N,
 *          --restart (discard an unfinished build), --rebuild (rebuild every band),
 *          --hidden (run detached with no console window; log goes to <out>/build.log).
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
let out = (process.env.D1_PLAYED_WITH_INDEX_ROOT || '').trim();
let hidden = false;

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  const next = () => {
    if (i + 1 >= args.length) throw new Error(`Missing value for ${a}`);
    return args[++i];
  };
  if (a === '--out') out = next();
  else if (a === '--root') roots.push(next());
  else if (a === '--threads') opts.threads = Number(next());
  else if (a === '--memory') opts.memoryLimit = next();
  else if (a === '--temp-dir') opts.tempDir = next();
  else if (a === '--chunk-bands') opts.chunkBands = Number(next());
  else if (a === '--buckets') opts.buckets = Number(next());
  else if (a === '--restart') opts.restart = true;
  else if (a === '--rebuild') opts.rebuild = true;
  else if (a === '--hidden') hidden = true;
  else throw new Error(`Unknown argument: ${a}`);
}
if (!out) throw new Error('Set --out or D1_PLAYED_WITH_INDEX_ROOT');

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
  console.log(`D1 partner index build started in background (pid ${child.pid})`);
  process.exit(0);
}

const { loadPlayedWithConfig, hubClauseFor, ROSTER_OK, KNOWN_BOT_IDS } = require('../dist/services/played-with.service.js');
const { buildD1PartnerIndex } = require('../dist/services/d1-partner-index.js');
const cfg = loadPlayedWithConfig();
const configured = roots.length ? roots : (cfg?.d1Roots || []);
const excludeIds = cfg?.excludeIds || [
  ...new Set([...KNOWN_BOT_IDS, ...(process.env.PLAYED_WITH_EXCLUDE_IDS || '').split(',').map((x) => x.trim()).filter((x) => /^\d+$/.test(x))]),
];

try {
  const result = await buildD1PartnerIndex({
    ...opts,
    roots: configured,
    indexRoot: out,
    filters: { hubClause: hubClauseFor('D1'), rosterClause: ROSTER_OK, excludeIds },
    log: (m) => console.log(`${new Date().toISOString()} ${m}`),
  });
  console.log(`OK ${JSON.stringify(result)}`);
} catch (e) {
  console.error(`FAILED ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
