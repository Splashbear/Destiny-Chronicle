import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Database } from '../utils/duckdb';
import express from 'express';
import { AddressInfo } from 'net';
import { createPlayedWithRouter } from '../routes/played-with.routes';
import { ArchiveService } from '../services/archive.service';
import { defaultTempDir, KNOWN_BOT_IDS, loadPlayedWithConfig, planBands, PlayedWithService, sourceStemForBand } from '../services/played-with.service';

describe('Played With band planning', () => {
  const cfg = { legacyRoot: 'L', compactRoot: 'C', splitIid: 10_000_000_000, compactMaxIid: 16_000_000_000 };

  test('source stem for a band', () => {
    expect(sourceStemForBand(10003)).toBe('10000000000-10010000000');
    expect(sourceStemForBand(15999)).toBe('15990000000-16000000000');
  });

  test('routes legacy vs compact and reports unfinished / above-index bands', () => {
    const done = new Set(['10000000000-10010000000']);
    const p = planBands(['5000000001', '10000500000', '10020000001', '17000000000', '5000000001'], cfg, done);
    expect([...p.legacy.keys()]).toEqual([5000]);
    expect([...p.compact.keys()]).toEqual([10000]);
    expect(p.uncovered.sort()).toEqual(['10020000001', '17000000000']);
    expect(p.uncoveredReasons).toEqual({ band_not_built: 1, above_index: 1 });
  });

  test('env config: both roots, defaults, no real paths needed', () => {
    const c = loadPlayedWithConfig({ PLAYED_WITH_LEGACY_ROOT: '/a/by_iid_1m', PLAYED_WITH_COMPACT_ROOT: '/b/x/by_iid_1m' } as NodeJS.ProcessEnv)!;
    expect(c.splitIid).toBe(10_000_000_000);
    expect(c.threads).toBe(2);
    expect(c.compactDoneDir.replace(/\\/g, '/')).toBe('/b/x/_w38_state/done');
    expect(loadPlayedWithConfig({} as NodeJS.ProcessEnv)).toBeNull();
  });
});

describe('Played With dual-format read', () => {
  let tmp: string;
  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-'));
    const L = path.join(tmp, 'legacy', 'by_iid_1m', 'iid_band=5000');
    const C = path.join(tmp, 'compact', 'by_iid_1m', 'iid_band=10000');
    const C2 = path.join(tmp, 'compact', 'by_iid_1m', 'iid_band=10020');
    const D = path.join(tmp, 'compact', '_w38_state', 'done');
    for (const d of [L, C, C2, D]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(D, '10000000000-10010000000.json'), '{}');
    const db = await Database.create(':memory:');
    const q = (p: string) => p.replace(/\\/g, '/');
    // legacy: string ids + names + team
    await db.all(`COPY (SELECT * FROM (VALUES
      (5000000001::BIGINT, '1'::VARCHAR, 'Me', '2020-01-01T00:00:00Z', 1::TINYINT, 4::SMALLINT, 1::UINTEGER),
      (5000000001, '2', 'Friend', '2020-01-01T00:00:00Z', 1, 4, 1),
      (5000000002, '1', 'Me', '2020-02-01T00:00:00Z', 1, 0, 2),
      (5000000002, '2', 'FriendNew', '2020-02-01T00:00:00Z', 1, 0, 2),
      (5000000002, '3', 'Other', '2020-02-01T00:00:00Z', 2, 0, 2),
      -- social hub (mode 40): excluded
      (5000000003, '1', 'Me', '2020-03-01T00:00:00Z', 0, 40, 3),
      (5000000003, '8', 'TowerPal', '2020-03-01T00:00:00Z', 0, 40, 3)
    ) t(instance_id, membership_id, display_name, period, team, mode, activity_hash)) TO '${q(path.join(L, 'instances.parquet'))}' (FORMAT parquet)`);
    // compact: numeric ids, timestamp period, no names
    await db.all(`COPY (SELECT * FROM (VALUES
      (10000500000::BIGINT, 1::BIGINT, TIMESTAMP '2021-01-01 00:00:00', 5::SMALLINT, 9::UINTEGER),
      (10000500000, 2, TIMESTAMP '2021-01-01 00:00:00', 5, 9),
      (10000500000, 4, TIMESTAMP '2021-01-01 00:00:00', 5, 9),
      -- mode-0 Tower visit (hub hash), as a compact-only account would have: excluded
      (10000600000, 1, TIMESTAMP '2021-02-01 00:00:00', 0, 3737830648),
      (10000600000, 7, TIMESTAMP '2021-02-01 00:00:00', 0, 3737830648)
    ) t(instance_id, membership_id, period, mode, activity_hash)) TO '${q(path.join(C, 'instances.parquet'))}' (FORMAT parquet)`);
    // band without a done marker: must NOT be read
    await db.all(`COPY (SELECT 10020000001::BIGINT AS instance_id, 9::BIGINT AS membership_id, TIMESTAMP '2021-06-01' AS period, 5::SMALLINT AS mode, 9::UINTEGER AS activity_hash)
      TO '${q(path.join(C2, 'instances.parquet'))}' (FORMAT parquet)`);
    await db.close();
  });
  afterAll(() => {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows may still hold parquet handles */ }
  });

  test('normalizes both formats, excludes self + social hubs, skips unfinished bands, fills names', async () => {
    const svc = new PlayedWithService(
      {
        legacyRoot: path.join(tmp, 'legacy', 'by_iid_1m'),
        compactRoot: path.join(tmp, 'compact', 'by_iid_1m'),
        compactDoneDir: path.join(tmp, 'compact', '_w38_state', 'done'),
        splitIid: 10_000_000_000, compactMaxIid: 16_000_000_000, threads: 1, memoryLimit: '512MB',
      },
      async (_iid, mid) => (mid === '4' ? 'NameFromPgcr' : null)
    );
    const r = await svc.getPartners(['1'], [
      { instanceId: '5000000001', durationSeconds: 100 },
      { instanceId: '5000000002', durationSeconds: 200 },
      { instanceId: '10000500000', durationSeconds: 300 },
      { instanceId: '10020000001', durationSeconds: 400 },
      { instanceId: '5000000003', durationSeconds: 50 },
      { instanceId: '10000600000', durationSeconds: 50 },
    ]);
    await svc.close();
    const byId = Object.fromEntries(r.partners.map((p) => [p.membershipId, p]));
    expect(byId['2']).toMatchObject({
      activitiesTogether: 3, timeTogetherSeconds: 600, displayName: 'FriendNew',
      firstPlayedTogether: '2020-01-01T00:00:00Z', lastPlayedTogether: '2021-01-01T00:00:00Z',
    });
    expect(byId['3']).toMatchObject({ activitiesTogether: 1, displayName: 'Other', firstPlayedTogether: '2020-02-01T00:00:00Z' });
    expect(byId['4']).toMatchObject({ activitiesTogether: 1, displayName: 'NameFromPgcr', firstPlayedTogether: '2021-01-01T00:00:00Z' });
    expect(byId['1']).toBeUndefined();
    expect(byId['9']).toBeUndefined();
    expect(byId['8']).toBeUndefined(); // mode 40 hub
    expect(byId['7']).toBeUndefined(); // mode 0 + Tower hash
    expect(r.partners[0].membershipId).toBe('2');
    expect(r.coverage).toMatchObject({ complete: false, totalInstances: 6, coveredInstances: 5, uncoveredInstances: 1 });
    expect(r.coverage.uncoveredReasons).toEqual({ band_not_built: 1 });
  });

  test('sortBy before LIMIT: account leader can differ from aggregate leader', async () => {
    const sortRoot = path.join(tmp, 'sortby');
    const L = path.join(sortRoot, 'legacy', 'by_iid_1m', 'iid_band=5000');
    fs.mkdirSync(L, { recursive: true });
    const db = await Database.create(':memory:');
    const q = (p: string) => p.replace(/\\/g, '/');
    // Account 11 shares 3 games with AggregateLead and 1 with AccountLead.
    // Account 12 shares 1 game with AggregateLead and 3 with AccountLead.
    await db.all(`COPY (SELECT * FROM (VALUES
      (5000001001::BIGINT, '11'::VARCHAR, 'MeA', '2020-01-01T00:00:00Z', 1::TINYINT, 4::SMALLINT, 1::UINTEGER),
      (5000001001, '100', 'AggregateLead', '2020-01-01T00:00:00Z', 1, 4, 1),
      (5000001002, '11', 'MeA', '2020-01-02T00:00:00Z', 1, 4, 1),
      (5000001002, '100', 'AggregateLead', '2020-01-02T00:00:00Z', 1, 4, 1),
      (5000001003, '11', 'MeA', '2020-01-03T00:00:00Z', 1, 4, 1),
      (5000001003, '100', 'AggregateLead', '2020-01-03T00:00:00Z', 1, 4, 1),
      (5000001004, '11', 'MeA', '2020-01-04T00:00:00Z', 1, 4, 1),
      (5000001004, '200', 'AccountLead', '2020-01-04T00:00:00Z', 1, 4, 1),
      (5000002001, '12', 'MeB', '2020-02-01T00:00:00Z', 1, 4, 1),
      (5000002001, '200', 'AccountLead', '2020-02-01T00:00:00Z', 1, 4, 1),
      (5000002002, '12', 'MeB', '2020-02-02T00:00:00Z', 1, 4, 1),
      (5000002002, '200', 'AccountLead', '2020-02-02T00:00:00Z', 1, 4, 1),
      (5000002003, '12', 'MeB', '2020-02-03T00:00:00Z', 1, 4, 1),
      (5000002003, '200', 'AccountLead', '2020-02-03T00:00:00Z', 1, 4, 1),
      (5000002004, '12', 'MeB', '2020-02-04T00:00:00Z', 1, 4, 1),
      (5000002004, '100', 'AggregateLead', '2020-02-04T00:00:00Z', 1, 4, 1)
    ) t(instance_id, membership_id, display_name, period, team, mode, activity_hash)) TO '${q(path.join(L, 'instances.parquet'))}' (FORMAT parquet)`);
    await db.close();
    const svc = new PlayedWithService({
      legacyRoot: path.join(sortRoot, 'legacy', 'by_iid_1m'),
      compactRoot: '', compactDoneDir: '', splitIid: 10_000_000_000, compactMaxIid: 16_000_000_000, threads: 1, memoryLimit: '512MB',
    }, async () => null);
    const instances = [
      { instanceId: '5000001001', durationSeconds: 60, sourceMembershipId: '11' },
      { instanceId: '5000001002', durationSeconds: 60, sourceMembershipId: '11' },
      { instanceId: '5000001003', durationSeconds: 60, sourceMembershipId: '11' },
      { instanceId: '5000001004', durationSeconds: 60, sourceMembershipId: '11' },
      { instanceId: '5000002001', durationSeconds: 60, sourceMembershipId: '12' },
      { instanceId: '5000002002', durationSeconds: 60, sourceMembershipId: '12' },
      { instanceId: '5000002003', durationSeconds: 60, sourceMembershipId: '12' },
      { instanceId: '5000002004', durationSeconds: 60, sourceMembershipId: '12' },
    ];
    const byTotal = await svc.getPartners(['11', '12'], instances, 1, undefined, undefined, 'total');
    const byAcct = await svc.getPartners(['11', '12'], instances, 1, undefined, undefined, '12');
    await svc.close();
    expect(byTotal.partners).toHaveLength(1);
    expect(byTotal.partners[0].membershipId).toBe('100'); // AggregateLead: 4 total
    expect(byAcct.partners).toHaveLength(1);
    expect(byAcct.partners[0].membershipId).toBe('200'); // AccountLead: 3 on account 12 vs AggregateLead's 1
  });

  test('tied-instance: same-period games pick min/max instance id for first/last', async () => {
    const tieRoot = path.join(tmp, 'tie');
    const L = path.join(tieRoot, 'legacy', 'by_iid_1m', 'iid_band=5000');
    fs.mkdirSync(L, { recursive: true });
    const db = await Database.create(':memory:');
    const q = (p: string) => p.replace(/\\/g, '/');
    // Two shared games with partner 2 at the exact same period; instance ids differ.
    await db.all(`COPY (SELECT * FROM (VALUES
      (5000000100::BIGINT, '1'::VARCHAR, 'Me', '2020-06-01T12:00:00Z', 1::TINYINT, 4::SMALLINT, 1::UINTEGER),
      (5000000100, '2', 'Tied', '2020-06-01T12:00:00Z', 1, 4, 1),
      (5000000200, '1', 'Me', '2020-06-01T12:00:00Z', 1, 4, 1),
      (5000000200, '2', 'Tied', '2020-06-01T12:00:00Z', 1, 4, 1)
    ) t(instance_id, membership_id, display_name, period, team, mode, activity_hash)) TO '${q(path.join(L, 'instances.parquet'))}' (FORMAT parquet)`);
    await db.close();
    const svc = new PlayedWithService({
      legacyRoot: path.join(tieRoot, 'legacy', 'by_iid_1m'),
      compactRoot: '', compactDoneDir: '', splitIid: 10_000_000_000, compactMaxIid: 16_000_000_000, threads: 1, memoryLimit: '512MB',
    }, async () => null);
    const r = await svc.getPartners(['1'], [
      { instanceId: '5000000100', durationSeconds: 60 },
      { instanceId: '5000000200', durationSeconds: 60 },
    ]);
    await svc.close();
    expect(r.partners).toHaveLength(1);
    expect(r.partners[0]).toMatchObject({
      membershipId: '2',
      firstPlayedTogether: '2020-06-01T12:00:00Z',
      lastPlayedTogether: '2020-06-01T12:00:00Z',
      firstInstanceId: '5000000100',
      lastInstanceId: '5000000200',
    });
  });
});

describe('Played With route (background job + polling)', () => {
  test('slow lookup returns 202 pending, then cached result', async () => {
    process.env.PLAYED_WITH_WAIT_MS = '50';
    jest.resetModules();
    const { createPlayedWithRouter: mk } = require('../routes/played-with.routes');
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => { release = r; });
    const archive = { getPlayerActivitiesMultiTier: async () => ({ activities: [{ instance_id: '5000000001', duration_seconds: 10 }], tier: {} }) };
    const pw = { getPartners: async () => { await gate; return { partners: [{ membershipId: '2', displayName: 'F', activitiesTogether: 1, timeTogetherSeconds: 10 }], coverage: { complete: true } }; } };
    const app = express(); app.use(express.json()); app.use('/played-with', mk(archive, pw));
    const srv = app.listen(0); const port = (srv.address() as AddressInfo).port;
    const call = () => fetch(`http://127.0.0.1:${port}/played-with/stats`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ membershipIds: ['1'] }) });
    const r1 = await call();
    expect(r1.status).toBe(202);
    expect(((await r1.json()) as any).pending).toBe(true);
    release();
    await new Promise((r) => setTimeout(r, 20));
    const r2 = await call();
    expect(r2.status).toBe(200);
    const j = (await r2.json()) as any;
    expect(j.pending).toBe(false);
    expect(j.partners[0].membershipId).toBe('2');
    srv.close();
    delete process.env.PLAYED_WITH_WAIT_MS;
  });
  test('stats with no game drops a D1 social row and keeps a normal D2 row', async () => {
    let seen: string[] = [];
    const archive = {
      getPlayerActivitiesMultiTier: async () => ({
        activities: [
          { instance_id: '100001', duration_seconds: 10, mode: 2, activity_hash: 2330516073, game: 'D1' },
          { instance_id: '5000000001', duration_seconds: 10, mode: 4, activity_hash: 2693136602, game: 'D2' },
        ],
        tier: {},
      }),
    };
    const pw = {
      getPartners: async (_ids: string[], instances: Array<{ instanceId: string }>) => {
        seen = instances.map((i) => i.instanceId);
        return { partners: [], coverage: { complete: true } };
      },
    };
    const app = express(); app.use(express.json()); app.use('/played-with', createPlayedWithRouter(archive as unknown as ArchiveService, pw as unknown as PlayedWithService));
    const srv = app.listen(0); const port = (srv.address() as AddressInfo).port;
    try {
      const r = await fetch(`http://127.0.0.1:${port}/played-with/stats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ membershipIds: ['1'] }),
      });
      expect(r.status).toBe(200);
      expect(seen).toEqual(['5000000001']);
    } finally {
      srv.close();
    }
  });
  test('rejects bad input', async () => {
    const app = express(); app.use(express.json()); app.use('/played-with', createPlayedWithRouter({} as any, {} as any));
    const srv = app.listen(0); const port = (srv.address() as AddressInfo).port;
    const r = await fetch(`http://127.0.0.1:${port}/played-with/stats`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"membershipIds":["x"]}' });
    expect(r.status).toBe(400);
    srv.close();
  });
});

describe('Played With roster caps + bots', () => {
  let tmp: string;
  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pwcap-'));
    const L = path.join(tmp, 'legacy', 'by_iid_1m', 'iid_band=8100');
    fs.mkdirSync(L, { recursive: true });
    const db = await Database.create(':memory:');
    const q = (p: string) => p.replace(/\\/g, '/');
    // 8100000001: raid outside window, 16 distinct players -> partners dropped (over 15)
    // 8100000002: raid outside window, 15 distinct players -> kept
    // 8100000003: glitch-window raid, 15 distinct players -> kept; 8100000004: glitch raid, 16 players -> partners dropped
    // 8100000005: strike with a bot -> dropped; 8100000006: 25-row non-raid -> kept (no cap)
    await db.all(`COPY (
      SELECT 8100000001::BIGINT AS instance_id, CAST(CASE WHEN i=0 THEN 1 ELSE 100+i END AS VARCHAR) AS membership_id, 'n' AS display_name, '2022-01-01T00:00:00Z' AS period, 4::SMALLINT AS mode, 1::UINTEGER AS activity_hash FROM range(16) t(i)
      UNION ALL SELECT 8100000002, CAST(CASE WHEN i=0 THEN 1 ELSE 200+i END AS VARCHAR), 'n', '2022-01-01T00:00:00Z', 4, 1 FROM range(15) t(i)
      UNION ALL SELECT 8100000003, CAST(CASE WHEN i=0 THEN 1 ELSE 300+i END AS VARCHAR), 'n', '2021-03-01T00:00:00Z', 4, 1 FROM range(15) t(i)
      UNION ALL SELECT 8100000004, CAST(CASE WHEN i=0 THEN 1 ELSE 400+i END AS VARCHAR), 'n', '2021-03-02T00:00:00Z', 4, 1 FROM range(16) t(i)
      UNION ALL SELECT 8100000005, CAST(CASE WHEN i=0 THEN 1 WHEN i=1 THEN 999 ELSE 500+i END AS VARCHAR), 'n', '2022-01-01T00:00:00Z', 3, 1 FROM range(3) t(i)
      UNION ALL SELECT 8100000006, CAST(CASE WHEN i=0 THEN 1 ELSE 600+i END AS VARCHAR), 'n', '2022-01-01T00:00:00Z', 5, 1 FROM range(25) t(i)
      UNION ALL SELECT 8100000007, CAST(CASE WHEN i=0 THEN 1 ELSE 700+i END AS VARCHAR), 'n', '2021-03-01T00:00:00Z', 82, 1 FROM range(10) t(i)
      UNION ALL SELECT 8100000008, CAST(CASE WHEN i=0 THEN 1 ELSE 800+i END AS VARCHAR), 'n', '2022-01-01T00:00:00Z', 82, 1 FROM range(9) t(i)
      UNION ALL SELECT 8100000009, CAST(CASE WHEN i=0 THEN 1 ELSE 900+i END AS VARCHAR), 'n', '2021-03-01T00:00:00Z', 82, 1 FROM range(19) t(i)
      UNION ALL SELECT 8100000010, CAST(CASE WHEN i=0 THEN 1 ELSE 1000+i END AS VARCHAR), 'n', '2022-01-01T00:00:00Z', 82, 1 FROM range(10) t(i)
    ) TO '${q(path.join(L, 'instances.parquet'))}' (FORMAT parquet)`);
    await db.close();
  });
  afterAll(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* handles */ } });

  test('caps raids and dungeons by distinct players, skips bot games, no cap on other modes', async () => {
    const svc = new PlayedWithService({
      legacyRoot: path.join(tmp, 'legacy', 'by_iid_1m'), compactRoot: '', compactDoneDir: '',
      splitIid: 10_000_000_000, compactMaxIid: 16_000_000_000, threads: 1, memoryLimit: '512MB', excludeIds: ['999'],
    });
    const ids = ['8100000001', '8100000002', '8100000003', '8100000004', '8100000005', '8100000006', '8100000007', '8100000008', '8100000009', '8100000010'];
    const r = await svc.getPartners(['1'], ids.map((instanceId) => ({ instanceId, durationSeconds: 60 })), 100000);
    await svc.close();
    const has = (lo: number) => r.partners.some((p) => Number(p.membershipId) > lo && Number(p.membershipId) < lo + 100);
    expect(has(100)).toBe(false); // 16-player raid
    expect(has(200)).toBe(true);  // 15-player raid
    expect(has(300)).toBe(true);  // glitch raid, 15 players
    expect(has(400)).toBe(false); // glitch raid, 16 players
    expect(has(500)).toBe(false); // bot game
    expect(r.partners.some((p) => p.membershipId === '999')).toBe(false);
    expect(has(600)).toBe(true);  // non-raid, uncapped
    expect(has(700)).toBe(true);  // glitch-window dungeon, 10 rows (cap 18)
    expect(has(900)).toBe(false); // glitch-window dungeon, 19 rows
    expect(has(1000)).toBe(false); // dungeon outside window, 10 rows
    expect(has(800)).toBe(true);  // dungeon, 9 rows
  });

  test('DuckDB temp dir: env override, else next to the index (never the working directory)', () => {
    const root = path.join(os.tmpdir(), 'data', 'pw_10_16b', 'by_iid_1m');
    const d = loadPlayedWithConfig({ PLAYED_WITH_COMPACT_ROOT: root } as any)!;
    expect(d.tempDir).toBe(path.join(path.dirname(root), '_duckdb_tmp'));
    expect(path.resolve(d.tempDir!)).not.toBe(path.resolve(process.cwd()));
    expect(defaultTempDir(root)).toBe(d.tempDir);
    const e = loadPlayedWithConfig({ PLAYED_WITH_COMPACT_ROOT: root, PLAYED_WITH_DUCKDB_TEMP_DIR: ' /scratch/pw ' } as any)!;
    expect(e.tempDir).toBe('/scratch/pw');
  });

  test('config always includes the known bot ids', () => {
    const cfg = loadPlayedWithConfig({ PLAYED_WITH_LEGACY_ROOT: 'x', PLAYED_WITH_EXCLUDE_IDS: '123, abc' } as any)!;
    expect(cfg.excludeIds).toEqual(expect.arrayContaining([...KNOWN_BOT_IDS, '123']));
    expect(cfg.excludeIds).not.toContain('abc');
  });
});
