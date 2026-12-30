import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import { AddressInfo } from 'net';
import { Database } from '../utils/duckdb';
import { createPlayedWithRouter } from '../routes/played-with.routes';
import { AccountSummary, readAccountSummary, writeAccountSummary } from '../services/played-with-account';
import { SummaryStore } from '../services/played-with-summary.store';
import { PlayedWithService } from '../services/played-with.service';
import { BungieLite, PostArchiveStore, SlimPgcr } from '../services/post-archive';
import { d2DetailRoots, publishD2DetailRoots, readArchivePlayerSeconds, resolveD2PlayerSeconds, rootsForInstance } from '../services/d2-roster-times';
import { D2_PENDING_CAP_MAX_ATTEMPTS } from '../services/d2-roster-caps';
import { buildAccount } from '../workers/played-with-summary.worker';

const BASE = 4611686018440547980n;
const mid = (n: number) => String(BASE + BigInt(n));
const SELF = mid(0);
const LONG = '4800000001';
const FARM = '5300000002';
const PERIOD = '2022-01-01T00:00:00Z';
const ENV_KEYS = [
  'GAP_INDEX_ROOT', 'GAP_INDEX_SORTED_ROOT', 'GAP_INDEX_EXTRA_ROOTS', 'PLAYED_WITH_SUMMARY_DIR',
  'PLAYED_WITH_POST_ARCHIVE_DIR', 'BUNGIE_API_KEY', 'BUNGIE_API_KEY_FILE',
];

type Game = { iid: string; seconds: number[]; mode?: number };
/** Dungeon with 14 players, two of them under 300 s, one at exactly 300 s. */
const longSession: Game = { iid: LONG, seconds: Array.from({ length: 14 }, (_, i) => (i === 12 ? 299 : i === 13 ? 40 : i === 11 ? 300 : 9000)) };
/** Dungeon with 15 players, 7 of them at 300 s or more. */
const farmLobby: Game = { iid: FARM, seconds: Array.from({ length: 15 }, (_, i) => (i < 7 ? 400 : 30)) };
const longPartners = Array.from({ length: 11 }, (_, i) => mid(i + 1)).sort();
const timeGame = (g: Game) => ({ instanceId: g.iid, period: PERIOD, mode: 82, hash: 1, playerIds: g.seconds.map((_, i) => mid(i)) });
const B = 1_000_000_000n;
const range = (min: bigint, max: bigint) => ({ min, max });

const slash = (p: string) => p.replace(/\\/g, '/');

async function writeBands(root: string, games: Game[]): Promise<void> {
  const db = await Database.create(':memory:');
  for (const g of games) {
    const dir = path.join(root, `iid_band=${Math.floor(Number(g.iid) / 1e6)}`);
    fs.mkdirSync(dir, { recursive: true });
    const rows = g.seconds.map((_, i) => `('${g.iid}', '${mid(i)}', 'n${i}', '${PERIOD}', ${g.mode ?? 82}, 1)`).join(',');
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
    activityDetails: { mode: 82, directorActivityHash: 1 },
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
      const activities = url.includes('game=D1') ? [] : [LONG, FARM].map((instanceId) => ({ game: 'D2', instanceId, durationSeconds: 900, period: PERIOD, mode: 82, activityHash: 1 }));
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

  const service = (capTimeBudgetMs?: number) => {
    svc = new PlayedWithService({
      legacyRoot: bandRoot, compactRoot: '', compactDoneDir: '', splitIid: 10_000_000_000,
      compactMaxIid: 16_000_000_000, threads: 1, memoryLimit: '512MB', excludeIds: [], capTimeBudgetMs,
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
      const times = await readArchivePlayerSeconds(db, [timeGame(longSession)]);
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
      const times = await readArchivePlayerSeconds(db, [timeGame(longSession)]);
      expect(times.get(LONG)?.[mid(1)]).toBe(9000);
    } finally { await db.close(); }
  });

  test('worker without GAP_INDEX_* uses the roots the API recorded: first build credits the long session and drops the farm lobby', async () => {
    const gap = path.join(tmp, 'gap');
    await writeBands(bandRoot, [longSession, farmLobby]);
    await writeDetail(gap, [longSession, farmLobby]);
    publishD2DetailRoots(summaryDir, ['', gap], new Map([[gap, range(1n, 10n * B)]]));
    expect(d2DetailRoots()).toEqual([{ root: path.resolve(gap), range: range(1n, 10n * B) }]);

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

  /** Detail files opened, in order, by any DuckDB connection made after this call. */
  const watchReads = () => {
    const files: string[] = [];
    const real = Database.prototype.all;
    const spy = jest.spyOn(Database.prototype, 'all').mockImplementation(function (this: Database, sql: string, ...args: any[]) {
      if (/mid_bucket=/.test(sql)) files.push([...new Set([...sql.matchAll(/read_parquet\('([^']+)'\)/g)].map((m) => m[1]))].join('|'));
      return real.call(this, sql, ...args);
    });
    return { files, stop: () => spy.mockRestore() };
  };

  test('a game is read only from the root whose range holds its id', async () => {
    const low = path.join(tmp, 'low'); const mid16 = path.join(tmp, 'r10_16'); const hi = path.join(tmp, 'r16_17');
    const game: Game = { ...longSession, iid: '16595694196' };
    for (const r of [low, mid16, hi]) await writeDetail(r, [game]); // every root could answer, only one may be asked
    publishD2DetailRoots(summaryDir, [low, mid16, hi], new Map([
      [low, range(1n, 10n * B - 1n)], [mid16, range(10n * B, 16n * B - 1n)], [hi, range(16n * B, 17n * B - 1n)],
    ]));
    const reads = watchReads();
    try {
      const times = await resolveD2PlayerSeconds([timeGame(game)], { store: post });
      expect(times.get(game.iid)?.[mid(11)]).toBe(300);
      expect(reads.files.length).toBeGreaterThan(0);
      expect(reads.files.every((f) => f.startsWith(slash(path.resolve(hi))))).toBe(true);

      // Outside every known range: nothing is opened.
      reads.files.length = 0;
      const none = await resolveD2PlayerSeconds([timeGame({ ...game, iid: '18000000001' })], { store: post });
      expect(none.get('18000000001')).toBeNull();
      expect(reads.files).toEqual([]);
    } finally { reads.stop(); }
  });

  test('root choice: narrowest known range first, and an unproven root only when no known range fits', () => {
    const roots = [
      { root: 'wide', range: range(1n, 17n * B) }, { root: 'narrow', range: range(16n * B, 17n * B) }, { root: 'unknown', range: null },
    ];
    expect(rootsForInstance('16500000000', roots)).toEqual(['narrow', 'wide']);
    expect(rootsForInstance('5000000000', roots)).toEqual(['wide']);
    expect(rootsForInstance('18000000000', roots)).toEqual(['unknown']);
    expect(rootsForInstance('nope', roots)).toEqual([]);
  });

  test('games sharing players are read together: one query per bucket file', async () => {
    const gap = path.join(tmp, 'gap');
    const games = [0, 1, 2, 3].map((n) => ({ ...longSession, iid: String(4800000001 + n) }));
    await writeDetail(gap, games);
    publishD2DetailRoots(summaryDir, [gap], new Map([[gap, range(1n, 10n * B)]]));
    const reads = watchReads();
    try {
      const progress: Array<[number, number]> = [];
      const times = await resolveD2PlayerSeconds(games.map(timeGame), { store: post, onProgress: (d, t) => progress.push([d, t]) });
      for (const g of games) expect(times.get(g.iid)).toEqual(Object.fromEntries(g.seconds.map((s, i) => [mid(i), s])));
      expect(new Set(reads.files).size).toBe(reads.files.length);
      expect(reads.files.length).toBeLessThanOrEqual(longSession.seconds.length);
      expect(progress[0]).toEqual([0, 4]);
      expect(progress[progress.length - 1]).toEqual([4, 4]);

      // Cached for every later account and refresh.
      reads.files.length = 0;
      await resolveD2PlayerSeconds(games.map(timeGame), { store: post });
      expect(reads.files).toEqual([]);
    } finally { reads.stop(); }
  });

  test('16 or more players: partners dropped with no time lookup, the game still counts', async () => {
    const gap = path.join(tmp, 'gap');
    const raid: Game = { iid: LONG, mode: 4, seconds: Array.from({ length: 16 }, () => 9000) };
    const mega: Game = { iid: FARM, mode: 82, seconds: Array.from({ length: 60 }, () => 9000) };
    await writeBands(bandRoot, [raid, mega]);
    await writeDetail(gap, [raid, mega]);
    publishD2DetailRoots(summaryDir, [gap], new Map([[gap, range(1n, 10n * B)]]));
    process.env.BUNGIE_API_KEY = 'test-key';
    const reads = watchReads();
    try {
      const s = await build(service(), new BungieLite('k'));
      expect(reads.files).toEqual([]);
      expect(bungieUrls).toEqual([]);
      expect(s.d2PendingCaps).toEqual([]);
      expect(s.games).toBe(2);
      expect(s.pids).toEqual([]);
    } finally { reads.stop(); }
  });

  test('a build with no time left finishes with the games pending, and a later refresh resolves them', async () => {
    const gap = path.join(tmp, 'gap');
    await writeBands(bandRoot, [longSession, farmLobby]);
    await writeDetail(gap, [longSession, farmLobby]);
    publishD2DetailRoots(summaryDir, [gap], new Map([[gap, range(1n, 10n * B)]]));
    const stages: string[] = [];
    const first = await buildAccount(
      { svc: service(0), cfg: { compactMaxIid: 16_000_000_000, excludeIds: [], capTimeBudgetMs: 0 } as any, dir: summaryDir, bungie: null, post },
      { key: SELF, membershipType: 3 }, (p) => { if (stages[stages.length - 1] !== p.stage) stages.push(p.stage); }
    );
    expect(stages).toEqual(['loading_games', 'scanning', 'cap_times', 'ranking']);
    expect(first.d2PendingCaps?.slice().sort()).toEqual([LONG, FARM].sort());
    expect((first.coverage as any).d2PendingCaps).toBe(2);
    expect((first.coverage as any).complete).toBe(false);
    expect(first.games).toBe(2);

    await svc!.close();
    writeAccountSummary(summaryDir, { ...first, d2PendingCapTries: {} });
    const done = await build(service());
    expect(done.d2PendingCaps).toEqual([]);
    expect((done.coverage as any).complete).toBe(true);
    expect(partnersIn(done, LONG)).toEqual(longPartners);
    expect(partnersIn(done, FARM)).toEqual([]);
  });

  test('a source that never answers cannot hold a build past its time limit', async () => {
    const stuck = { calls: 0, get: () => new Promise(() => undefined) } as unknown as BungieLite;
    const t0 = Date.now();
    const times = await resolveD2PlayerSeconds([timeGame(longSession)], { store: post, bungie: stuck, budgetMs: 300 });
    expect(times.get(LONG)).toBeNull();
    expect(Date.now() - t0).toBeLessThan(3000);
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
      const stale = mid(13);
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
      i: iid, p: PERIOD, m: 82, h: 1, r: g.seconds.map((_, i) => [mid(i), ''] as [string, string]),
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
      ...first, bungieMissing: [KEEP, DROP], pids: [mid(13)], pnames: ['Old'],
      g: [...first.g, [KEEP, 900, PERIOD, [0]], [DROP, 900, PERIOD, [0]]],
    });
    const waiting = await build(none, bungie);
    expect((waiting.coverage as any).d2PendingCaps).toBe(2);
    expect(partnersIn(waiting, KEEP)).toEqual([mid(13)]);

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
