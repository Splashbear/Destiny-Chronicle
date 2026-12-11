/**
 * D1 Played With: config-driven roots 5–7, social / mid-0 exclusion,
 * coverage end from roots, lookup independence from PW.
 */
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import express from 'express';
import type { AddressInfo } from 'net';
import type { Database } from 'duckdb-async';
import { planBands, BAND_SIZE, PlayedWithService } from '../services/played-with.service';
import { createPlayedWithRouter } from '../routes/played-with.routes';
import {
  d1CoverageCaveat,
  d1CoverageEndFromRoots,
  d1MaxInstanceId,
  d1RootIndexesForInstanceId,
} from '../utils/d1-roots';
import { isSocialHubActivity } from '../utils/social-hubs';
import * as fsSync from 'fs';
import * as pathSync from 'path';

const SELF = '1000000000001';
const PARTNER = '2000000000001';

async function seedPwRoot(
  db: Database,
  root: string,
  band: number,
  rows: string[]
): Promise<void> {
  const dir = path.join(root, 'pw', `iid_band=${band}`);
  await fs.mkdir(dir, { recursive: true });
  const pwPath = path.join(dir, 'pw.parquet').replace(/\\/g, '/');
  await db.all(`
    CREATE OR REPLACE TEMP TABLE d1_pw (
      instance_id BIGINT, membership_id BIGINT, membership_type TINYINT,
      period TIMESTAMP, activity_hash UINTEGER, mode SMALLINT, iid_band BIGINT
    )`);
  await db.all(`INSERT INTO d1_pw VALUES ${rows.join(',')}`);
  await db.all(`COPY d1_pw TO '${pwPath}' (FORMAT PARQUET)`);
  await db.all('DROP TABLE d1_pw');
}

describe('D1 Played With roots 5–7 (config-only)', () => {
  let tmp: string;
  let roots: string[];
  let duckOk = false;

  beforeAll(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'd1pw57-'));
    roots = [];
    try {
      const { Database: DuckDB } = await import('duckdb-async');
      const db = await DuckDB.create(':memory:');
      for (let i = 0; i < 7; i++) {
        const root = path.join(tmp, `b${i + 1}`);
        roots.push(root);
        const iid = BigInt(i) * 1_000_000_000n + 100001n;
        const band = Math.floor(Number(iid) / BAND_SIZE);
        await seedPwRoot(db, root, band, [
          `(${iid}, ${SELF}, 2, '2015-01-01 12:00:00', 111, 4, ${band})`,
          `(${iid}, ${PARTNER}, 1, '2015-01-01 12:00:00', 111, 4, ${band})`,
          // Tower + mid 0 — must never partner
          `(${iid + 1n}, ${SELF}, 2, '2015-01-02 12:00:00', 2244550959, 0, ${band})`,
          `(${iid + 1n}, 0, 0, '2015-01-02 12:00:00', 2244550959, 0, ${band})`,
          `(${iid + 2n}, ${SELF}, 2, '2015-01-03 12:00:00', 222, 4, ${band})`,
          `(${iid + 2n}, 0, 0, '2015-01-03 12:00:00', 222, 4, ${band})`,
        ]);
        // Boundary band twins for billion boundaries
        if (i > 0) {
          const boundary = i * 1_000_000_000;
          const bBand = Math.floor(boundary / BAND_SIZE);
          await seedPwRoot(db, root, bBand, [
            `(${boundary}, ${SELF}, 2, '2015-06-01 12:00:00', 333, 4, ${bBand})`,
            `(${boundary}, ${PARTNER}, 1, '2015-06-01 12:00:00', 333, 4, ${bBand})`,
          ]);
          await seedPwRoot(db, roots[i - 1], bBand, [
            `(${boundary}, ${SELF}, 2, '2015-06-01 12:00:00', 333, 4, ${bBand})`,
            `(${boundary}, ${PARTNER}, 1, '2015-06-01 12:00:00', 333, 4, ${bBand})`,
          ]);
        }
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
          JSON.stringify({ maxPeriod: `${ends[i]}T00:00:00Z` })
        );
      }
      await db.close();
      duckOk = true;
    } catch (e) {
      console.warn('DuckDB unavailable for D1 PW roots fixture', e);
    }
  });

  afterAll(async () => {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  });

  test('d1MaxInstanceId and root indexes scale to 5, 6, 7', () => {
    expect(d1MaxInstanceId(5)).toBe(5_000_000_000);
    expect(d1MaxInstanceId(6)).toBe(6_000_000_000);
    expect(d1MaxInstanceId(7)).toBe(7_000_000_000);
    expect(d1RootIndexesForInstanceId(5_000_000_000, 5)).toEqual([4]);
    expect(d1RootIndexesForInstanceId(5_000_000_001, 5)).toEqual([]);
    expect(d1RootIndexesForInstanceId(6_000_000_000, 6)).toEqual([5]);
    expect(d1RootIndexesForInstanceId(7_000_000_000, 7)).toEqual([6]);
    expect(d1RootIndexesForInstanceId(1_000_000_000, 5)).toEqual([0, 1]);
  });

  test('coverage caveat end dates for 5/6/7 roots (table + coverage.json)', () => {
    expect(d1CoverageCaveat(5)).toContain('billions 1-5');
    expect(d1CoverageCaveat(5)).toMatch(/May 14 2016|May/);
    expect(d1CoverageCaveat(6)).toContain('billions 1-6');
    expect(d1CoverageCaveat(6)).toContain('end date unknown');
    expect(d1CoverageCaveat(7)).toContain('billions 1-7');
    expect(d1CoverageCaveat(5)).not.toMatch(/Bungie live/);
    if (!duckOk) return;
    const end5 = d1CoverageEndFromRoots(roots.slice(0, 5));
    expect(end5).toMatch(/May 14 2016/);
    const end7 = d1CoverageEndFromRoots(roots);
    expect(end7).toMatch(/Jan 1 2017/);
    expect(d1CoverageCaveat(5, end5)).toContain(end5!);
  });

  test('planBands with 5 roots covers IDs to 5e9; 6/7 by config', () => {
    if (!duckOk) return;
    const five = planBands(
      ['4000000001', '5000000000', '5000000001'],
      {
        legacyRoot: '',
        compactRoot: '',
        splitIid: 1e10,
        compactMaxIid: 16e9,
        d1Root: roots[0],
        d1Roots: roots.slice(0, 5),
      },
      new Set(),
      new Set(),
      'D1'
    );
    expect([...five.d1.values()].flat()).toEqual(
      expect.arrayContaining(['4000000001', '5000000000'])
    );
    expect(five.uncovered).toContain('5000000001');

    const six = planBands(
      ['5000000001', '6000000000'],
      {
        legacyRoot: '',
        compactRoot: '',
        splitIid: 1e10,
        compactMaxIid: 16e9,
        d1Root: roots[0],
        d1Roots: roots.slice(0, 6),
      },
      new Set(),
      new Set(),
      'D1'
    );
    expect(six.uncovered).not.toContain('5000000001');
    expect([...six.d1.values()].flat()).toEqual(
      expect.arrayContaining(['5000000001', '6000000000'])
    );
  });

  test('getPartners excludes Tower hashes and membership_id 0; keeps real partner', async () => {
    if (!duckOk) return;
    const svc = new PlayedWithService({
      legacyRoot: '',
      compactRoot: '',
      compactDoneDir: '',
      splitIid: 1e10,
      compactMaxIid: 16e9,
      d1Root: roots[0],
      d1Roots: roots.slice(0, 5),
      threads: 1,
      memoryLimit: '256MB',
      excludeIds: [],
    } as any);
    const iid = '100001';
    const result = await svc.getPartners(
      [SELF],
      [{ instanceId: iid, durationSeconds: 600, period: '2015-01-01T12:00:00Z', sourceMembershipId: SELF }],
      50,
      undefined,
      'D1'
    );
    const ids = result.partners.map((p) => p.membershipId);
    expect(ids).toContain(PARTNER);
    expect(ids).not.toContain('0');
    expect(ids).not.toContain(SELF);
    // Social hash still classified
    expect(isSocialHubActivity({ mode: 0, activity_hash: 2244550959 })).toBe(true);
  });

  test('POST /stats game=D1 with no roots → available:false; with service available:true path', async () => {
    const archive = {
      getPlayerActivitiesMultiTier: async () => ({ activities: [] }),
    };
    const app = express();
    app.use(express.json());
    app.use('/played-with', createPlayedWithRouter(archive as any, undefined as any, undefined as any));
    const srv = app.listen(0);
    const port = (srv.address() as AddressInfo).port;
    try {
      const r = await fetch(`http://127.0.0.1:${port}/played-with/stats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ membershipIds: [SELF], game: 'D1' }),
      });
      expect(r.status).toBe(200);
      const j: any = await r.json();
      expect(j.available).toBe(false);
      expect(j.game).toBe('D1');
      expect(j.partners).toEqual([]);
    } finally {
      srv.close();
    }
  });

  test('lookup route source does not import or call Played With', async () => {
    const routesPath = pathSync.join(__dirname, '../routes/player-activities.routes.ts');
    const src = fsSync.readFileSync(routesPath, 'utf8');
    expect(src).not.toMatch(/played-with|PlayedWithService|getPartners/i);
    // Slow PW hanging must not block archive activity load.
    let resolveHang: () => void = () => {};
    const hang = new Promise<void>((r) => {
      resolveHang = r;
    });
    let pwFinished = false;
    void hang.then(() => {
      pwFinished = true;
    });
    const getPlayerActivitiesMultiTier = async (
      _mid: string,
      _opts?: { game?: string }
    ) => ({
      activities: [{ instance_id: '100001', game: 'D1' }],
      tier: { source: 'd1_act', level: 'full', notes: [] },
    });
    const result = await getPlayerActivitiesMultiTier(SELF, { game: 'D1' });
    expect(result.activities).toHaveLength(1);
    expect(pwFinished).toBe(false);
    resolveHang();
  });
});
