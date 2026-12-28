#!/usr/bin/env node
/**
 * Build one D1 partner-index chunk in a fresh process.
 * The parent writes a job file and reads one JSON line from stdout.
 */
import fs from 'fs';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import path from 'path';

const require = createRequire(import.meta.url);
const jobFile = process.argv[2];
if (!jobFile) {
  console.error('Missing chunk job file');
  process.exit(1);
}

const job = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
const here = path.dirname(fileURLToPath(import.meta.url));

function loadFromSource() {
  const ts = require('typescript');
  require.extensions['.ts'] = (module, filename) => {
    const source = fs.readFileSync(filename, 'utf8');
    const out = ts.transpileModule(source, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2020,
        module: ts.ModuleKind.CommonJS,
        esModuleInterop: true,
        resolveJsonModule: true,
      },
      fileName: filename,
    }).outputText;
    module._compile(out, filename);
  };
  return require(path.join(here, '..', 'src', 'services', 'd1-partner-index.ts'));
}

try {
  const mod = job.useSource
    ? loadFromSource()
    : require(path.join(here, '..', 'dist', 'services', 'd1-partner-index.js'));
  const result = await mod.runD1IndexChunk(job);
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
