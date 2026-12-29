import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import { AddressInfo } from 'net';
import { Database } from 'duckdb-async';
import { createPlayedWithRouter } from '../routes/played-with.routes';
import { AccountSummary, readAccountSummary, writeAccountSummary } from '../services/played-with-account';
import { SummaryStore } from '../services/played-with-summary.store';
import { PlayedWithService } from '../services/played-with.service';
import { BungieLite, PostArchiveStore, SlimPgcr } from '../services/post-archive';
import { d2DetailRoots, publishD2DetailRoots, readArchivePlayerSeconds } from '../services/d2-roster-times';
import { D2_PENDING_CAP_MAX_ATTEMPTS } from '../services/d2-roster-caps';
import { buildAccount } from '../workers/played-with-summary.worker';

const BASE = 4611686018440547980n;
const mid = (n: number) => String(BASE + BigInt(n));
const SELF = mid(0);
const LONG = '4814738914';
const FARM = '5369414282';
const PERIOD = '2022-01-01T00:00:00Z';
const ENV_KEYS = [
  'GAP_INDEX_ROOT', 'GAP_INDEX_SORTED_ROOT', 'GAP_INDEX_EXTRA_ROOTS', 'PLAYED_WITH_SUMMARY_DIR',
  'PLAYED_WITH_POST_ARCHIVE_DIR', 'BUNGIE_API_KEY', 'BUNGIE_API_KEY_FILE',
];

type Game = { iid: string; seconds: number[] };
/** 19 players, two of them under 300 s, one at exactly 300 s. */
const longSession: Game = { iid: LONG, seconds: Array.from({ length: 19 }, (_, i) => (i === 17 ? 299 : i === 18 ? 40 : i === 16 ? 300 : 9000)) };
/** 34 players, 10 of them at 300 s or more. */
const farmLobby: Game = { iid: FARM, seconds: Array.from({ length: 34 }, (_, i) => (i < 10 ? 400 : 30)) };
const longPartners = Array.from({ length: 16 }, (_, i) => mid(i + 1)).sort();

const slash = (p: string) => p.replace(/\\/g, '/');

async function writeBands(root: string, games: Game[]): Promise<void> {
  const db = await Database.create(':memory:');
  for (const g of games) {
    const dir = path.join(root, `iid_band=${Math.floor(Number(g.iid) / 1e6)}`);
    fs.mkdirSync(dir, { recursive: true });
    const rows = g.seconds.map((_, i) => `('${g.iid}', '${mid(i)}', 'n${i}', '${PERIOD}', 4, 1)`).join(',');
    await db.all(`COPY (SELECT * FROM (VALUES ${rows}) t(instance_id, membership_id, display_name, period, mode, activity_hash)) TO '${slash(path.join(dir, 'instances.parquet'))}' (FORMAT parquet)`);
  }
  await db.close();
}

/** Real layout: a file in every bucket folder, and each player's rows only under the VARCHAR hash. */
async function writeDetail(root: string, games: Game[], idType: 'VARCHAR' | 'BIGINT' = 'VARCHAR'): Promise<void> {
  const db = await Database.create(':memory:');
  const byBucket = new Map<number, string[]>();
  for (const g of games) {
    for (let i = 0; i < g.seconds.length; i++) {
      const [{ b }] = await db.all(`SELECT hash('${mid(i)}'::VARCHAR) % 256 AS b`);
      const list = byBucket.get(Number(b)) || [];
      list.push(`('${g.iid}', '${mid(i)}', 'c${i}', ${g.seconds[i]})`);
      byBucket.set(Number(b), list);
    }
  }
  for (let b = 0; b < 256; b++) {
    const dir = path.join(root, `mid_bucket=${b}`);
    fs.mkdirSync(dir, { recursive: true });
    const rows = byBucket.get(b) || [`('1', '1', 'other', 60)`];
    await db.all(`COPY (SELECT CAST(i AS ${idType}) AS instance_id, CAST(m AS ${idType}) AS membership_id, c AS character_id, d::INTEGER AS duration_seconds
      FROM (VALUES ${rows.join(',')}) t(i, m, c, d) ORDER BY m) TO '${slash(path.join(dir, 'instances.parquet'))}' (FORMAT parquet)`);
  }
  await db.close();
}

const pgcr = (g: Game) => ({
  ErrorCode: 1,
  Response: {
    period: PERIOD,
    activityDetails: { mode: 4, directorActivityHash: 1 },
    entries: g.seconds.map((s, i) => ({
      player: { destinyUserInfo: { membershipId: mid(i) } },
      values: { timePlayedSeconds: { basic: { value: s } }, activityDurationSeconds: { basic: { value: 15120 } } },
    })),
  },
});

describe('D2 over-cap player times', () => {
  const saved: Record<string, string | undefined> = {};
  let tmp: string; let summaryDir: string; let post: PostArchiveStore; let bandRoot: string;
  let svc: PlayedWithService | null = null;
  let fetchSpy: jest.SpyInstance;
  let bungieGames: Game[]; let bungieUrls: string[]; let bungieKeys: string[];

  beforeEach(() => {
    for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2times-'));
    summaryDir = path.join(tmp, 'summary');
    bandRoot = path.join(tmp, 'bands');
    process.env.PLAYED_WITH_SUMMARY_DIR = summaryDir;
    process.env.PLAYED_WITH_POST_ARCHIVE_DIR = path.join(tmp, 'post');
    post = new PostArchiveStore(path.join(tmp, 'post'));
    bungieGames = []; bungieUrls = []; bungieKeys = [];
    fetchSpy = jest.spyOn(globalThis, 'fetch' as any).mockImplementation((async (url: string, init?: any) => {
      if (url.includes('/PostGameCarnageReport/')) {
        bungieUrls.push(url); bungieKeys.push(init?.headers?.['X-API-Key']);
        const g = bungieGames.find((x) => url.includes(`/${x.iid}/`));
        if (!g) return { ok: false, status: 404, json: async () => ({ ErrorCode: 1653, ErrorStatus: 'DestinyPGCRNotFound' }) };
        return { ok: true, status: 200, json: async () => pgcr(g) };
      }
      const activities = url.includes('game=D1') ? [] : [LONG, FARM].map((instanceId) => ({ game: 'D2', instanceId, durationSeconds: 900, period: PERIOD, mode: 4, activityHash: 1 }));
      return { ok: true, status: 200, json: async () => ({ activities, partialInstanceIds: [] }) };
    }) as any);
  });

  afterEach(async () => {
    fetchSpy.mockRestore();
    if (svc) await svc.close();
    svc = null;
    for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows handle */ }
  });

  const service = () => {
    svc = new PlayedWithService({
      legacyRoot: bandRoot, compactRoot: '', compactDoneDir: '', splitIid: 10_000_000_000,
      compactMaxIid: 16_000_000_000, threads: 1, memoryLimit: '512MB', excludeIds: [],
    });
    return svc;
  };
  const build = (s: unknown, bungie: BungieLite | null = null) => buildAccount(
    { svc: s as PlayedWithService, cfg: { compactMaxIid: 16_000_000_000, excludeIds: [] } as any, dir: summaryDir, bungie, post },
    { key: SELF, membershipType: 3 }, () => undefined
  );
  const partnersIn = (s: AccountSummary, iid: string) => (s.g.find((g) => g[0] === iid)?.[3] || []).map((i) => s.pids[i]).sort();

  test.each(['VARCHAR', 'BIGINT'] as const)('finds times stored only under the text hash when all 256 folders exist (%s ids)', async (idType) => {
    const gap = path.join(tmp, 'gap');
    await writeDetail(gap, [longSession], idType);
    process.env.GAP_INDEX_ROOT = gap;
    const db = await Database.create(':memory:');
    try {
      const [{ t, n }] = await db.all(`SELECT hash('${SELF}'::VARCHAR) % 256 AS t, hash('${SELF}'::BIGINT) % 256 AS n`);
      expect([Number(t), Number(n)]).toEqual([111, 78]); // stored bucket of this account is 111
      const times = await readArchivePlayerSeconds(db, [{ instanceId: LONG, period: PERIOD, mode: 4, hash: 1, playerIds: longSession.seconds.map((_, i) => mid(i)) }]);
      expect(times.get(LONG)).toEqual(Object.fromEntries(longSession.seconds.map((s, i) => [mid(i), s])));
    } finally { await db.close(); }
  });

  test('a game stored in two roots is not summed twice', async () => {
    const a = path.join(tmp, 'a'); const b = path.join(tmp, 'b');
    await writeDetail(a, [longSession]);
    await writeDetail(b, [longSession]);
    process.env.GAP_INDEX_ROOT = a;
    process.env.GAP_INDEX_EXTRA_ROOTS = b;
    const db = await Database.create(':memory:');
    try {
      const times = await readArchivePlayerSeconds(db, [{ instanceId: LONG, period: PERIOD, mode: 4, hash: 1, playerIds: longSession.seconds.map((_, i) => mid(i)) }]);
      expect(times.get(LONG)?.[mid(1)]).toBe(9000);
    } finally { await db.close(); }
  });

  test('worker without GAP_INDEX_* uses the roots the API recorded: first build credits the long session and drops the farm lobby', async () => {
    const gap = path.join(tmp, 'gap');
    await writeBands(bandRoot, [longSession, farmLobby]);
    await writeDetail(gap, [longSession, farmLobby]);
    publishD2DetailRoots(summaryDir, ['', gap]);
    expect(d2DetailRoots()).toEqual([path.resolve(gap)]);

    const s = await build(service());
    expect(bungieUrls).toEqual([]);
    expect(s.d2PendingCaps).toEqual([]);
    expect((s.coverage as any).d2PendingCaps).toBe(0);
    expect(partnersIn(s, LONG)).toEqual(longPartners); // exactly 300 s counts, 299 s does not
    expect(partnersIn(s, FARM)).toEqual([]);
    expect(s.games).toBe(2); // the farm lobby is still the account's own game

    const again = await build(svc);
    expect(again.pids.length).toBe(s.pids.length);
    expect(partnersIn(again, LONG)).toEqual(longPartners);
  });

  test('worker with only BUNGIE_API_KEY_FILE resolves over-cap times from Bungie', async () => {
    const keyFile = path.join(tmp, 'key.txt');
    fs.writeFileSync(keyFile, 'file-key\n');
    process.env.BUNGIE_API_KEY_FILE = keyFile;
    await writeBands(bandRoot, [longSession, farmLobby]);
    bungieGames = [longSession, farmLobby];
    const instances = [LONG, FARM].map((instanceId) => ({ instanceId, durationSeconds: 900 }));
    const scan = await service().scanRosters([SELF], instances, undefined, 'D2');
    expect(scan.pendingCaps).toEqual([]);
    expect([...new Set(scan.rows.map((r) => r[0]))]).toEqual([LONG]);
    expect(scan.rows.map((r) => r[1]).sort()).toEqual(longPartners);
    expect(new Set(bungieKeys)).toEqual(new Set(['file-key']));

    // Times are cached, so a second scan asks Bungie nothing.
    const calls = bungieUrls.length;
    await svc!.scanRosters([SELF], instances, undefined, 'D2');
    expect(bungieUrls.length).toBe(calls);
  });

  test('lookup reports pending games as incomplete and never calls Bungie', async () => {
    process.env.BUNGIE_API_KEY = 'test-key';
    await writeBands(bandRoot, [longSession]);
    bungieGames = [longSession];
    const r = await service().getPartners([SELF], [{ instanceId: LONG, durationSeconds: 900 }], 50, undefined, 'D2');
    expect(bungieUrls).toEqual([]);
    expect(r.coverage).toMatchObject({ complete: false, d2PendingCaps: 1 });
  });

  test('games still pending show in served coverage, and a later refresh replaces instead of adding', async () => {
    await writeBands(bandRoot, [longSession, farmLobby]);
    const bungie = new BungieLite('k');
    const first = await build(service());
    expect(first.d2PendingCaps?.slice().sort()).toEqual([LONG, FARM].sort());
    // Isolate the pending rule: everything else about this summary is complete.
    const stored: AccountSummary = { ...first, coverage: { ...(first.coverage as object), complete: true, bungie: 'ok' } };
    writeAccountSummary(summaryDir, stored);

    const app = express(); app.use(express.json());
    app.use('/played-with', createPlayedWithRouter({} as any, {} as any, new SummaryStore(summaryDir)));
    const srv = app.listen(0);
    const serve = async (route: string) => new Promise<any>((resolve, reject) => {
      const body = JSON.stringify({ membershipIds: [SELF] });
      const req = require('http').request({ port: (srv.address() as AddressInfo).port, path: `/played-with/${route}`, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (res: any) => {
        let text = ''; res.on('data', (c: Buffer) => { text += c; }); res.on('end', () => resolve(JSON.parse(text)));
      });
      req.on('error', reject); req.end(body);
    });
    try {
      expect((await serve('stats')).coverage).toMatchObject({ complete: false, d2PendingCaps: 2 });
      const peek = await serve('peek');
      expect(peek.complete).toBe(true); // peek's own flag means "summaries exist"
      expect(peek.coverage).toEqual({ complete: false, d2PendingCaps: 2 });

      // Past the attempt limit and just tried: still flagged, not asked again yet.
      const now = new Date().toISOString();
      const tries = (lastTriedAt: string) => Object.fromEntries([LONG, FARM].map((iid) => [iid, { attempts: D2_PENDING_CAP_MAX_ATTEMPTS, lastTriedAt }]));
      writeAccountSummary(summaryDir, { ...stored, d2PendingCapTries: tries(now) });
      expect((await build(svc)).d2PendingCaps).toHaveLength(2);

      // Due again, with times available: resolved, with partners replaced.
      bungieGames = [longSession, farmLobby];
      const stale = mid(18);
      const withOld = { ...stored, d2PendingCapTries: tries('2020-01-01T00:00:00Z'), pids: [stale], pnames: ['Old'], g: stored.g.map(([i, d, p]) => [i, d, p, [0]] as [string, number, string, number[]]) };
      writeAccountSummary(summaryDir, withOld);
      const realScan = svc!.scanRosters.bind(svc);
      const scan = jest.spyOn(svc!, 'scanRosters').mockImplementation((ids, inst, prog, game) => realScan(ids, inst, prog, game, { bungie }));
      const done = await build(svc);
      scan.mockRestore();
      expect(done.d2PendingCaps).toEqual([]);
      expect(partnersIn(done, LONG)).toEqual(longPartners);
      expect(partnersIn(done, FARM)).toEqual([]);
      expect(done.pids).not.toContain(stale);
      expect(done.games).toBe(2);
      writeAccountSummary(summaryDir, { ...done, coverage: { ...(done.coverage as object), complete: true, bungie: 'ok' } });
      expect((await serve('stats')).coverage).toMatchObject({ complete: true, d2PendingCaps: 0 });
    } finally { srv.close(); }
  });

  test('a pending game the scan could not read stays pending and keeps its partners', async () => {
    await writeBands(bandRoot, [longSession, farmLobby]);
    const first = await build(service());
    writeAccountSummary(summaryDir, {
      ...first, d2PendingCaps: [LONG], d2PendingCapTries: {}, pids: [mid(1)], pnames: ['A'],
      g: first.g.map(([i, d, p]) => [i, d, p, i === LONG ? [0] : []] as [string, number, string, number[]]),
    });
    const unread = { scanRosters: async () => ({ rows: [], coverage: { complete: false }, pendingCaps: [], decidedGames: [] }), fillNames: async () => undefined };
    const s = await build(unread);
    expect(s.d2PendingCaps).toEqual([LONG]);
    expect(partnersIn(s, LONG)).toEqual([mid(1)]);
  });

  test('a pending game newer than the archive is counted, then replaced on keep and cleared on a farm drop', async () => {
    const KEEP = '16500000001'; const DROP = '16500000002';
    const slim = (g: Game, iid: string, timed: boolean): SlimPgcr => ({
      i: iid, p: PERIOD, m: 4, h: 1, r: g.seconds.map((_, i) => [mid(i), ''] as [string, string]),
      ...(timed ? { t: Object.fromEntries(g.seconds.map((s, i) => [mid(i), s])) } : {}),
    });
    post.put(slim(longSession, KEEP, false));
    post.put(slim(farmLobby, DROP, false));
    const none = { scanRosters: async () => ({ rows: [], coverage: { complete: true }, pendingCaps: [], decidedGames: [] }), fillNames: async () => undefined };
    const bungie = {
      calls: 0,
      get: async (url: string) => {
        if (url.includes('/LinkedProfiles/')) return { profiles: [{ membershipId: SELF, membershipType: 3, displayName: 'Self' }] };
        if (url.includes('/Stats/?groups=1')) return { characters: [] };
        throw new Error('Bungie has no report');
      },
    } as unknown as BungieLite;
    const first = await build(none);
    writeAccountSummary(summaryDir, {
      ...first, bungieMissing: [KEEP, DROP], pids: [mid(18)], pnames: ['Old'],
      g: [...first.g, [KEEP, 900, PERIOD, [0]], [DROP, 900, PERIOD, [0]]],
    });
    const waiting = await build(none, bungie);
    expect((waiting.coverage as any).d2PendingCaps).toBe(2);
    expect(partnersIn(waiting, KEEP)).toEqual([mid(18)]);

    post.put(slim(longSession, KEEP, true));
    post.put(slim(farmLobby, DROP, true));
    const done = await build(none, bungie);
    expect((done.coverage as any).d2PendingCaps).toBe(0);
    expect(done.bungieMissing).toEqual([]);
    expect(partnersIn(done, KEEP)).toEqual(longPartners);
    expect(partnersIn(done, DROP)).toEqual([]);
    expect(done.games).toBe(waiting.games);
    expect(readAccountSummary(summaryDir, SELF)?.pids).toEqual(done.pids);
  });
});
