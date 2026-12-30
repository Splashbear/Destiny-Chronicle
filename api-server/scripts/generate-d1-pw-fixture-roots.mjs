#!/usr/bin/env node
/**
 * Generate a tiny multi-root D1 played-with layout for unit tests.
 * Usage: node scripts/generate-d1-pw-fixture-roots.mjs [outDir] [rootCount]
 * Default: writes under a temp folder (or outDir) with N synthetic billion roots
 * (pw/iid_band=…/pw.parquet + coverage.json). Does not touch real archive data.
 */
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';

const outArg = process.argv[2];
const rootCount = Math.max(1, Math.min(7, Number(process.argv[3]) || 5));

async function main() {
  const { DuckDBInstance } = await import('@duckdb/node-api');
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
  const base =
    outArg ||
    (await fs.mkdtemp(path.join(os.tmpdir(), 'd1-pw-fixture-')));
  const db = await Database.create(':memory:');
  const roots = [];
  const SELF = 1000000000001n;
  const PARTNER = 2000000000001n;
  const ZERO = 0n;
  const TOWER = 2244550959;

  for (let i = 0; i < rootCount; i++) {
    const root = path.join(base, `b${i + 1}`);
    roots.push(root);
    const band = i === 0 ? 0 : i * 1000; // boundary bands 1000,2000,… on later roots
    const iidBase = BigInt(i) * 1_000_000_000n + 100001n;
    const pwDir = path.join(root, 'pw', `iid_band=${band}`);
    await fs.mkdir(pwDir, { recursive: true });
    const pwPath = path.join(pwDir, 'pw.parquet').replace(/\\/g, '/');
    await db.all(`
      CREATE OR REPLACE TEMP TABLE d1_pw (
        instance_id BIGINT, membership_id BIGINT, membership_type TINYINT,
        period TIMESTAMP, activity_hash UINTEGER, mode SMALLINT, iid_band BIGINT
      )`);
    // Real shared game
    await db.all(`INSERT INTO d1_pw VALUES
      (${iidBase}, ${SELF}, 2, '2014-09-06 17:45:00', 111, 4, ${band}),
      (${iidBase}, ${PARTNER}, 1, '2014-09-06 17:45:00', 111, 4, ${band}),
      (${iidBase + 1n}, ${SELF}, 2, '2014-09-07 12:00:00', ${TOWER}, 0, ${band}),
      (${iidBase + 1n}, ${ZERO}, 0, '2014-09-07 12:00:00', ${TOWER}, 0, ${band}),
      (${iidBase + 2n}, ${SELF}, 2, '2014-09-08 12:00:00', 222, 4, ${band}),
      (${iidBase + 2n}, ${ZERO}, 0, '2014-09-08 12:00:00', 222, 4, ${band})`);
    // Shared boundary: also write band 1000 twin on root 0 when rootCount>1
    if (i === 0 && rootCount > 1) {
      const b1000 = path.join(root, 'pw', 'iid_band=1000');
      await fs.mkdir(b1000, { recursive: true });
      const p2 = path.join(b1000, 'pw.parquet').replace(/\\/g, '/');
      await db.all(`CREATE OR REPLACE TEMP TABLE d1_pw_b (
        instance_id BIGINT, membership_id BIGINT, membership_type TINYINT,
        period TIMESTAMP, activity_hash UINTEGER, mode SMALLINT, iid_band BIGINT)`);
      await db.all(`INSERT INTO d1_pw_b VALUES
        (1000000000, ${SELF}, 2, '2014-12-09 12:00:00', 333, 4, 1000),
        (1000000000, ${PARTNER}, 1, '2014-12-09 12:00:00', 333, 4, 1000)`);
      await db.all(`COPY d1_pw_b TO '${p2}' (FORMAT PARQUET)`);
      await db.all('DROP TABLE d1_pw_b');
    }
    await db.all(`COPY d1_pw TO '${pwPath}' (FORMAT PARQUET)`);
    await db.all('DROP TABLE d1_pw');
    const ends = [
      '2014-12-09',
      '2015-03-15',
      '2015-07-15',
      '2015-10-15',
      '2016-05-14',
      '2016-09-01',
      '2017-01-01',
    ];
    await fs.writeFile(
      path.join(root, 'coverage.json'),
      JSON.stringify({ maxPeriod: `${ends[i] || ends[4]}T00:00:00Z` }, null, 2)
    );
  }
  await db.close();
  console.log(JSON.stringify({ base, rootCount, roots }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
