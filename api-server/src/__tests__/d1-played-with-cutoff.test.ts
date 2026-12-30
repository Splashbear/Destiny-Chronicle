/**
 * Tied partners at a small ceiling must be kept in the same order by a full build
 * and by an incremental build. The ceiling is set before the builder module loads.
 */
process.env.D1_PLAYED_WITH_CACHE_CEILING = '3';

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { Database } from '../utils/duckdb';
import { hubClauseFor, KNOWN_BOT_IDS, loadPlayedWithConfig, PlayedWithService, ROSTER_OK } from '../services/played-with.service';
import { buildD1PartnerIndex } from '../services/d1-partner-index';
import { buildD1Summary } from '../services/d1-played-with-builder';
import type { D1Job } from '../services/d1-played-with-jobs';
import type { ArchiveService } from '../services/archive.service';

jest.setTimeout(60_000);

const OWNER = '1000000000201';
const lit = (s: string) => `'${s.replace(/\\/g, '/').replace(/'/g, "''")}'`;

function fakeJob(): D1Job {
  return {
    key: '',
    membershipId: OWNER,
    started: Date.now(),
    aborted: false,
    promise: Promise.resolve(),
    status: 'running',
    position: null,
    progress: null,
    waiters: 1,
    signal: { aborted: false },
  };
}

describe('D1 partner cutoff ties', () => {
  let tmp: string;
  let root: string;
  let db: Database;
  let pw: PlayedWithService;
  let activities: Array<{ instance_id: string; membership_type: number; duration_seconds: number; period: string; mode: number; activity_hash: number; game: 'D1' }>;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd1-cutoff-'));
    root = path.join(tmp, 'r1');
    fs.mkdirSync(path.join(root, 'pw', 'iid_band=1'), { recursive: true });
    db = await Database.create(':memory:');
    // Five partners tie on one activity and the same duration. First-played, then numeric id, decides the cut.
    const partners = [
      [9, '2015-01-01 10:00:00'],
      [10, '2015-01-01 10:00:00'],
      [11, '2015-02-01 10:00:00'],
      [12, '2015-02-01 10:00:00'],
      [13, '2015-03-01 10:00:00'],
    ] as const;
    const values: string[] = [];
    for (const [id, period] of partners) {
      values.push(`(1000001, ${OWNER}, '${period}', 1, 2)`);
      values.push(`(1000001, ${id}, '${period}', 1, 2)`);
    }
    // A later game adds the same partners again so an incremental build can merge them.
    for (const [id] of partners) {
      values.push(`(1000002, ${OWNER}, '2015-04-01 10:00:00', 1, 2)`);
      values.push(`(1000002, ${id}, '2015-04-01 10:00:00', 1, 2)`);
    }
    await db.all(`COPY (
      SELECT CAST(instance_id AS BIGINT) AS instance_id, CAST(membership_id AS BIGINT) AS membership_id,
             CAST(0 AS TINYINT) AS membership_type, CAST(period AS TIMESTAMP) AS period,
             CAST(activity_hash AS UINTEGER) AS activity_hash, CAST(mode AS SMALLINT) AS mode, CAST(1 AS BIGINT) AS iid_band
      FROM (VALUES ${values.join(',')}) v(instance_id, membership_id, period, activity_hash, mode)
      ORDER BY instance_id
    ) TO ${lit(path.join(root, 'pw', 'iid_band=1', 'pw.parquet'))} (FORMAT PARQUET)`);
    await buildD1PartnerIndex({
      roots: [root],
      indexRoot: path.join(tmp, 'index'),
      filters: { hubClause: hubClauseFor('D1'), rosterClause: ROSTER_OK, excludeIds: [...KNOWN_BOT_IDS] },
      threads: 2,
      buckets: 4,
      chunkBands: 2,
    });
    const cfg = loadPlayedWithConfig({
      D1_PLAYED_WITH_ROOTS: root,
      D1_PLAYED_WITH_INDEX_ROOT: path.join(tmp, 'index'),
      PLAYED_WITH_DUCKDB_TEMP_DIR: path.join(tmp, 'duck'),
    });
    if (!cfg) throw new Error('config');
    pw = new PlayedWithService(cfg);
    activities = [];
  });

  afterAll(async () => {
    await pw?.close();
    await db?.close();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows may keep DuckDB files until GC */ }
  });

  const archive = (): ArchiveService => ({
    getPlayerActivitiesForPlayedWith: async () => ({ activities }),
    getPlayerActivitiesMultiTier: async () => ({ activities }),
  }) as unknown as ArchiveService;

  const act = (id: number, period: string) => ({
    instance_id: String(id),
    membership_type: 1,
    duration_seconds: 600,
    period,
    mode: 2,
    activity_hash: 1,
    game: 'D1' as const,
  });

  test('full and incremental builds keep the same tied partners at the cutoff', async () => {
    activities = [act(1000001, '2015-01-01T10:00:00Z')];
    const first = await buildD1Summary({
      archive: archive(), pw, mid: OWNER, rootsFp: root, caveat: '', job: fakeJob(), signal: { aborted: false }, membershipType: 1,
    });
    activities = [act(1000001, '2015-01-01T10:00:00Z'), act(1000002, '2015-04-01T10:00:00Z')];
    const incremental = await buildD1Summary({
      archive: archive(), pw, mid: OWNER, rootsFp: root, caveat: '', job: fakeJob(), signal: { aborted: false },
      previous: first, membershipType: 1,
    });
    const full = await buildD1Summary({
      archive: archive(), pw, mid: OWNER, rootsFp: root, caveat: '', job: fakeJob(), signal: { aborted: false }, membershipType: 1,
    });
    const ids = (s: typeof full) => s.partners.map((p) => String(p.membershipId));
    expect(ids(full)).toEqual(['9', '10', '11']);
    expect(ids(incremental)).toEqual(ids(full));
    expect(full.totalPartners).toBe(5);
    expect(incremental.totalPartners).toBe(5);
  });
});
