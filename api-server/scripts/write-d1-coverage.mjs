/**
 * Write coverage.json for a D1 played-with root from max(period) in pw parquet.
 *
 * Usage: node scripts/write-d1-coverage.mjs <rootDir>
 *
 * Reads:  <rootDir>/pw/iid_band=N/pw.parquet
 * Writes: <rootDir>/coverage.json with maxPeriod ISO string
 *
 * Does not touch live archive paths unless you pass them. Safe on fixtures.
 */
import fs from 'fs/promises';
import path from 'path';
import { DuckDBInstance } from '@duckdb/node-api';
const Database = {
  async create(path = ':memory:') {
    const inst = await DuckDBInstance.create(path);
    const conn = await inst.connect();
    return {
      async all(sql) {
        const reader = await conn.runAndReadAll(sql);
        try { return reader.getRowObjectsJS(); } finally { reader.closeSync(); }
      },
      async close() { conn.closeSync(); inst.closeSync(); },
    };
  },
};

async function main() {
  const rootDir = process.argv[2];
  if (!rootDir) {
    console.error('Usage: node scripts/write-d1-coverage.mjs <rootDir>');
    process.exit(2);
  }
  const root = path.resolve(rootDir);
  const pwRoot = path.join(root, 'pw');
  let entries = [];
  try {
    entries = await fs.readdir(pwRoot, { withFileTypes: true });
  } catch (e) {
    console.error(`No pw/ under ${root}: ${e}`);
    process.exit(1);
  }
  const files = [];
  for (const ent of entries) {
    if (!ent.isDirectory() || !ent.name.startsWith('iid_band=')) continue;
    const p = path.join(pwRoot, ent.name, 'pw.parquet');
    try {
      await fs.access(p);
      files.push(p.replace(/\\/g, '/'));
    } catch {
      /* skip */
    }
  }
  if (!files.length) {
    console.error(`No pw.parquet files under ${pwRoot}`);
    process.exit(1);
  }
  const db = await Database.create(':memory:');
  try {
    const list = files.map((f) => `'${f.replace(/'/g, "''")}'`).join(',');
    const rows = await db.all(
      `SELECT CAST(max(period) AS VARCHAR) AS max_period FROM read_parquet([${list}], union_by_name=true)`
    );
    const raw = String(rows[0]?.max_period || '').trim();
    if (!raw) {
      console.error('max(period) was empty');
      process.exit(1);
    }
    // Normalize to ISO-ish: "2016-05-14 12:00:00" → "2016-05-14T12:00:00Z"
    let maxPeriod = raw.replace(' ', 'T');
    if (/^\d{4}-\d{2}-\d{2}$/.test(maxPeriod)) maxPeriod = `${maxPeriod}T00:00:00Z`;
    if (!/[zZ]$/.test(maxPeriod) && !/[+-]\d{2}:\d{2}$/.test(maxPeriod)) maxPeriod = `${maxPeriod}Z`;
    const out = path.join(root, 'coverage.json');
    await fs.writeFile(out, JSON.stringify({ maxPeriod }, null, 2) + '\n', 'utf8');
    console.log(`Wrote ${out} maxPeriod=${maxPeriod}`);
  } finally {
    await db.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
