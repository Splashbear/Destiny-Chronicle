#!/usr/bin/env node
/**
 * Benchmark the old multi-pass instance-index builder against the single-read builder on a
 * generated root with the layout of the large base root: one player per bucket file, ids unsorted
 * inside each file, so every row group spans (nearly) the whole instance-id range and no per-pass
 * `WHERE instance_id >= lo AND instance_id < hi` can skip anything.
 *
 * Usage (after `npm run build`):
 *   node scripts/bench-instance-index-build.mjs --scratch <dir> [options]
 * Options:
 *   --files N          bucket files (default 64)
 *   --rows-per-file N  rows per file (default 3000000)
 *   --row-group N      parquet row group size of the generated root (default 100000)
 *   --id-span N        instance-id range of the generated rows (default 80000000 = 80 bands of 1M; keep
 *                      rows / bands in the millions like the real root, or the index is one tiny file per band)
 *   --threads N        DuckDB threads for both builders (default 8)
 *   --memory SIZE      DuckDB memory limit for both builders (default 6GB)
 *   --chunk-rows N     target rows per sort, both builders (default 12000000)
 *   --builders a,b     which to run, from legacy,new (default legacy,new)
 *   --keep             keep the generated root for another run
 *
 * Each builder runs in its own child process so peak RSS (process.resourceUsage().maxRSS) is its
 * own; peak temp bytes are sampled from the builder's temp dir every 200 ms by this parent.
 * Prints a markdown table. The files are read from the OS page cache after generation, so the
 * scan cost of the old builder is a LOWER bound for a root bigger than RAM.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '../package.json'));

const argv = process.argv.slice(2);
const opt = {
  dir: '', // --scratch (not --dir: node-pre-gyp, loaded with duckdb, reads process.argv and would take it as --directory)
  files: 64,
  rowsPerFile: 3_000_000,
  rowGroup: 100_000,
  idSpan: 80_000_000,
  threads: 8,
  memory: '6GB',
  chunkRows: 12_000_000,
  builders: ['legacy', 'new'],
  keep: false,
  child: '',
  root: '',
  temp: '',
};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = () => argv[++i];
  if (a === '--scratch') opt.dir = next();
  else if (a === '--files') opt.files = Number(next());
  else if (a === '--rows-per-file') opt.rowsPerFile = Number(next());
  else if (a === '--row-group') opt.rowGroup = Number(next());
  else if (a === '--id-span') opt.idSpan = Number(next());
  else if (a === '--threads') opt.threads = Number(next());
  else if (a === '--memory') opt.memory = next();
  else if (a === '--chunk-rows') opt.chunkRows = Number(next());
  else if (a === '--builders') opt.builders = next().split(',');
  else if (a === '--keep') opt.keep = true;
  else if (a === '--child') opt.child = next();
  else if (a === '--root') opt.root = next();
  else if (a === '--temp') opt.temp = next();
  else {
    console.error(`Unknown argument: ${a}`);
    process.exit(2);
  }
}

const q = (p) => p.replace(/\\/g, '/').replace(/'/g, "''");

async function dirBytes(dir) {
  let total = 0;
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    total += e.isDirectory() ? await dirBytes(p) : await fs.stat(p).then((s) => s.size, () => 0);
  }
  return total;
}

// ---------------------------------------------------------------------------------------------
// Child: run one builder and print one JSON line.
if (opt.child) {
  const common = { root: opt.root, threads: opt.threads, memoryLimit: opt.memory, chunkRows: opt.chunkRows, tempDir: opt.temp };
  const t0 = Date.now();
  let result;
  if (opt.child === 'legacy') {
    const { buildInstanceIndexLegacy } = await import('../dist/utils/instance-index-legacy.js');
    result = await buildInstanceIndexLegacy(common);
  } else {
    const { buildInstanceIndex } = await import('../dist/utils/instance-index-builder.js');
    result = await buildInstanceIndex(common);
  }
  const usage = process.resourceUsage();
  console.log(
    'BENCH_RESULT ' +
      JSON.stringify({
        builder: opt.child,
        seconds: (Date.now() - t0) / 1000,
        rows: result.rows,
        bands: result.bands,
        passes: result.passes,
        rootFilesRead: result.rootFilesRead,
        units: result.units,
        stage1Seconds: result.stage1Seconds,
        stage2Seconds: result.stage2Seconds,
        maxRssBytes: usage.maxRSS * 1024,
      })
  );
  process.exit(0);
}

// ---------------------------------------------------------------------------------------------
if (!opt.dir) {
  console.error('--scratch <dir> is required.');
  process.exit(2);
}
const { Database } = require('../dist/utils/duckdb');
const root = path.join(opt.dir, 'root');
const temp = path.join(opt.dir, 'temp');
await fs.mkdir(opt.dir, { recursive: true });

const marker = path.join(opt.dir, 'root.complete');
const haveRoot = await fs.stat(marker).then(() => true, () => false);
if (!haveRoot) {
  await fs.rm(root, { recursive: true, force: true });
  const db = await Database.create(':memory:');
  await db.exec(`SET threads=${opt.threads}`);
  const t0 = Date.now();
  for (let b = 0; b < opt.files; b++) {
    const dir = path.join(root, `mid_bucket=${b}`);
    await fs.mkdir(dir, { recursive: true });
    // One player-ordered bucket file: membership ascending, instance ids spread over the whole range.
    await db.exec(`COPY (
      SELECT CAST(16000000000 + (hash(i * 7919 + ${b * 104729}) % ${opt.idSpan}) AS BIGINT) AS instance_id,
             CAST(4611686018400000000 + ${b}::BIGINT * 1000000000 + i AS BIGINT) AS membership_id,
             CAST(${b} AS BIGINT) AS mid_bucket,
             CAST(i % 50 AS INTEGER) AS kills
      FROM range(${opt.rowsPerFile}) t(i)
    ) TO '${q(path.join(dir, 'instances.parquet'))}' (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE ${opt.rowGroup})`);
  }
  await db.close();
  await fs.writeFile(marker, 'ok');
  console.error(`generated ${opt.files} files x ${opt.rowsPerFile} rows in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}
const rootBytes = await dirBytes(root);
const rootRows = opt.files * opt.rowsPerFile;

const spread = await (async () => {
  const db = await Database.create(':memory:');
  const rows = await db.all(
    `SELECT CAST(count(*) AS VARCHAR) AS groups,
            CAST(count(*) FILTER (WHERE span > 0.9 * ${opt.idSpan}) AS VARCHAR) AS wide,
            CAST(median(span) AS VARCHAR) AS median_span
     FROM (SELECT max(TRY_CAST(stats_max_value AS BIGINT)) - min(TRY_CAST(stats_min_value AS BIGINT)) AS span
           FROM parquet_metadata('${q(path.join(root, 'mid_bucket=*', 'instances.parquet'))}')
           WHERE path_in_schema = 'instance_id' GROUP BY file_name, row_group_id)`
  );
  await db.close();
  return rows[0];
})();

const results = [];
for (const builder of opt.builders) {
  await fs.rm(path.join(root, '_instance_index'), { recursive: true, force: true });
  await fs.rm(path.join(root, '_instance_index.building'), { recursive: true, force: true });
  await fs.rm(temp, { recursive: true, force: true });
  await fs.mkdir(temp, { recursive: true });
  console.error(`running ${builder} ...`);
  let peakTemp = 0;
  const sampler = setInterval(() => {
    void dirBytes(temp).then((n) => {
      peakTemp = Math.max(peakTemp, n);
    });
  }, 200);
  const out = await new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        fileURLToPath(import.meta.url),
        '--child', builder, '--root', root, '--temp', temp,
        '--threads', String(opt.threads), '--memory', opt.memory, '--chunk-rows', String(opt.chunkRows),
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] }
    );
    let text = '';
    child.stdout.on('data', (d) => (text += d));
    child.on('exit', (code) => (code === 0 ? resolve(text) : reject(new Error(`${builder} exited with ${code}`))));
  });
  clearInterval(sampler);
  const line = String(out).split('\n').find((l) => l.startsWith('BENCH_RESULT '));
  results.push({ ...JSON.parse(line.slice('BENCH_RESULT '.length)), peakTemp });
}

const gib = (n) => (n / 1024 ** 3).toFixed(2);
console.log(`\nRoot: ${opt.files} files, ${rootRows.toLocaleString('en-US')} rows, ${gib(rootBytes)} GiB; ` +
  `${spread.groups} row groups, ${spread.wide} span more than 90% of the id range (median span ${Number(spread.median_span).toLocaleString('en-US')} of ${opt.idSpan.toLocaleString('en-US')}).`);
console.log(`Settings (both builders): threads=${opt.threads} memory=${opt.memory} chunk-rows=${opt.chunkRows.toLocaleString('en-US')}\n`);
console.log('| builder | wall time | root scans | peak RSS | peak temp | rows | bands |');
console.log('| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
for (const r of results) {
  const scans = r.builder === 'legacy' ? `${r.passes} (one per pass)` : `${(r.rootFilesRead / opt.files).toFixed(2)}`;
  console.log(
    `| ${r.builder} | ${r.seconds.toFixed(1)} s | ${scans} | ${gib(r.maxRssBytes)} GiB | ${gib(r.peakTemp)} GiB | ${r.rows.toLocaleString('en-US')} | ${r.bands} |`
  );
}
const legacy = results.find((r) => r.builder === 'legacy');
const fresh = results.find((r) => r.builder === 'new');
if (legacy && fresh) {
  console.log(`\nSpeed-up: ${(legacy.seconds / fresh.seconds).toFixed(1)}x (new stage 1 ${fresh.stage1Seconds.toFixed(1)} s, stage 2 ${fresh.stage2Seconds.toFixed(1)} s)`);
}
if (!opt.keep) await fs.rm(opt.dir, { recursive: true, force: true });
