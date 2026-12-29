import fs from 'fs';
import os from 'os';
import path from 'path';
import { Database } from 'duckdb-async';
import { decideD2Roster, decideSlimD2, D2_PW_RULES } from '../services/d2-roster-caps';
import { readArchivePlayerSeconds } from '../services/d2-roster-times';
import { PlayedWithService } from '../services/played-with.service';
import { PostArchiveStore, slimFromBungie, SlimPgcr } from '../services/post-archive';
import { buildAccount } from '../workers/played-with-summary.worker';
import { AccountSummaryBuilder, readAccountSummary, writeAccountSummary } from '../services/played-with-account';

const bots = new Set(['bot']);

function roster(players: number, copies = 1): string[] {
  const ids: string[] = [];
  for (let p = 1; p <= players; p++) for (let c = 0; c < copies; c++) ids.push(String(p));
  return ids;
}

function seconds(players: number, value: number | ((id: number) => number)): Record<string, number> {
  const out: Record<string, number> = {};
  for (let p = 1; p <= players; p++) out[String(p)] = typeof value === 'function' ? value(p) : value;
  return out;
}

describe('D2 roster cap rules', () => {
  test('7 players and 21 character entries stay within the raid cap', () => {
    const decision = decideD2Roster({
      mode: 4, hash: 1, period: '2022-01-01T00:00:00Z', playerIds: roster(7, 3), botIds: bots,
    });
    expect(decision).toEqual({ kind: 'keep', partners: 'all' });
  });

  test('a long rotating session credits partners at or above 300s, including swapped time', () => {
    const times = seconds(19, (id) => (id === 19 ? 120 : id === 18 ? 150 : 400));
    times['18'] = 150 + 150; // two character entries, 300s total
    const decision = decideD2Roster({
      mode: 4, hash: 1, period: '2022-01-01T00:00:00Z', playerIds: roster(19), botIds: bots, seconds: times,
    });
    expect(decision.kind).toBe('keep');
    if (decision.kind !== 'keep' || decision.partners === 'all') throw new Error('expected a partial credit');
    expect(decision.partners.has('18')).toBe(true);
    expect(decision.partners.has('2')).toBe(true);
    expect(decision.partners.has('19')).toBe(false);
  });

  test('a quick-hop farm lobby is dropped when fewer than half the players reached 300s', () => {
    const times = seconds(34, (id) => (id <= 5 ? 300 : 40));
    const decision = decideD2Roster({
      mode: 4, hash: 1, period: '2022-01-01T00:00:00Z', playerIds: roster(34), botIds: bots, seconds: times,
    });
    expect(decision).toEqual({ kind: 'drop' });
  });

  test('a bot game is still dropped', () => {
    const decision = decideD2Roster({
      mode: 4, hash: 1, period: '2022-01-01T00:00:00Z', playerIds: ['1', 'bot', '2'], botIds: bots,
    });
    expect(decision).toEqual({ kind: 'drop' });
  });

  test('archive roster rows and a Bungie slim PGCR make the same decision', () => {
    const times = seconds(19, (id) => (id === 19 ? 90 : 600));
    const archive = decideD2Roster({
      mode: 4, hash: 1, period: '2022-01-01T00:00:00Z', playerIds: roster(19), botIds: bots, seconds: times,
    });
    const slim: SlimPgcr = {
      i: '9', p: '2022-01-01T00:00:00Z', m: 4, h: 1,
      r: roster(19).map((id) => [id, ''] as [string, string]),
      t: times,
    };
    expect(decideSlimD2(slim, bots)).toEqual(archive);
  });

  test('slim Bungie rows sum timePlayedSeconds across character swaps', () => {
    const slim = slimFromBungie('11', {
      Response: {
        period: '2022-01-01T00:00:00Z',
        activityDetails: { mode: 4, directorActivityHash: 1 },
        entries: [
          { player: { destinyUserInfo: { membershipId: '1' } }, values: { timePlayedSeconds: { basic: { value: 180 } } } },
          { player: { destinyUserInfo: { membershipId: '1' } }, values: { timePlayedSeconds: { basic: { value: 180 } } } },
          { player: { destinyUserInfo: { membershipId: '2' } }, values: { timePlayedSeconds: { basic: { value: 90 } } } },
        ],
      },
    });
    expect(slim.t).toEqual({ '1': 360, '2': 90 });
  });
});

describe('D2 roster caps in the archive scan and summary rebuild', () => {
  test('scan credits a 7-player raid with 21 character rows', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2cap-'));
    const band = path.join(tmp, 'legacy', 'by_iid_1m', 'iid_band=8200');
    fs.mkdirSync(band, { recursive: true });
    const db = await Database.create(':memory:');
    const rows: string[] = [];
    for (let p = 1; p <= 7; p++) for (let c = 0; c < 3; c++) {
      rows.push(`SELECT 8200000001::BIGINT AS instance_id, '${p}' AS membership_id, 'n' AS display_name, '2022-01-01T00:00:00Z' AS period, 4::SMALLINT AS mode, 1::UINTEGER AS activity_hash`);
    }
    await db.all(`COPY (${rows.join(' UNION ALL ')}) TO '${path.join(band, 'instances.parquet').replace(/\\/g, '/')}' (FORMAT parquet)`);
    await db.close();
    const svc = new PlayedWithService({
      legacyRoot: path.join(tmp, 'legacy', 'by_iid_1m'), compactRoot: '', compactDoneDir: '',
      splitIid: 10_000_000_000, compactMaxIid: 16_000_000_000, threads: 1, memoryLimit: '512MB', excludeIds: [],
    });
    try {
      const scan = await svc.scanRosters(['1'], [{ instanceId: '8200000001', durationSeconds: 900 }], undefined, 'D2');
      const partners = new Set(scan.rows.map((r) => r[1]));
      expect(partners).toEqual(new Set(['2', '3', '4', '5', '6', '7']));
      expect(scan.pendingCaps || []).toEqual([]);
    } finally {
      await svc.close();
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows handle */ }
    }
  });

  test('refresh does not double count and an old summary rebuilds once', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd2rebuild-'));
    const post = new PostArchiveStore(fs.mkdtempSync(path.join(os.tmpdir(), 'd2post-')));
    const id = '1';
    const b = new AccountSummaryBuilder(id);
    b.addGame('8200000001', 900, '2022-01-01T00:00:00Z');
    b.addRow('8200000001', '2', 'Ally', '2022-01-01T00:00:00Z');
    const old = b.freeze({
      membershipType: 2, name: 'Self', builtAt: '2026-01-01T00:00:00Z', checkedAt: '2026-01-01T00:00:00Z',
      archiveMaxIid: '8200000001', archiveBuiltMaxIidExclusive: 16_000_000_000, bungieTopIid: '0',
      archiveGames: 1, bungieGames: 0, d1Games: 0, bungieMissing: [],
      coverage: { complete: true, archiveMaxIidExclusive: 16_000_000_000 },
    });
    writeAccountSummary(dir, old);
    expect(readAccountSummary(dir, id)?.d2Rules).toBeUndefined();

    let scans = 0;
    const svc = {
      scanRosters: async () => {
        scans++;
        return { rows: [['8200000001', '2', 'Ally', '2022-01-01T00:00:00Z']], coverage: { complete: true }, pendingCaps: [] };
      },
      fillNames: async () => undefined,
    };
    const cfg = {
      legacyRoot: '', compactRoot: '', compactDoneDir: '', splitIid: 10_000_000_000,
      compactMaxIid: 16_000_000_000, threads: 1, memoryLimit: '512MB',
    };
    const fetchSpy = jest.spyOn(globalThis, 'fetch' as any).mockImplementation(async () => ({
      ok: true, status: 200,
      json: async () => ({ activities: [{ game: 'D2', instanceId: '8200000001', durationSeconds: 900, period: '2022-01-01T00:00:00Z' }], partialInstanceIds: [] }),
    }));
    try {
      const rebuilt = await buildAccount(
        { svc: svc as any, cfg: cfg as any, dir, bungie: null, post },
        { key: id, membershipType: 2 },
        () => undefined
      );
      expect(scans).toBe(1);
      expect(rebuilt.d2Rules).toBe(D2_PW_RULES);
      expect(rebuilt.g[0][3]).toHaveLength(1);

      const again = await buildAccount(
        { svc: svc as any, cfg: cfg as any, dir, bungie: null, post },
        { key: id, membershipType: 2 },
        () => undefined
      );
      expect(scans).toBe(1);
      expect(again.g[0][3]).toHaveLength(1);
      expect(again.games).toBe(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test('archive duration_seconds is played time, so a shared activity length does not credit every entry', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2time-'));
    const gap = path.join(tmp, 'gap');
    const db = await Database.create(':memory:');
    const savedGap = process.env.GAP_INDEX_ROOT;
    const savedSorted = process.env.GAP_INDEX_SORTED_ROOT;
    const savedExtra = process.env.GAP_INDEX_EXTRA_ROOTS;
    const savedPost = process.env.PLAYED_WITH_POST_ARCHIVE_DIR;
    process.env.GAP_INDEX_ROOT = gap;
    delete process.env.GAP_INDEX_SORTED_ROOT;
    delete process.env.GAP_INDEX_EXTRA_ROOTS;
    process.env.PLAYED_WITH_POST_ARCHIVE_DIR = path.join(tmp, 'post');
    try {
      const byFile = new Map<string, string[]>();
      for (let p = 1; p <= 19; p++) {
        const played = p === 19 ? 90 : 600;
        const sql = `SELECT '8200000001' AS instance_id, '${p}' AS membership_id, '${p}' AS character_id, ${played}::INTEGER AS duration_seconds, 900::INTEGER AS activity_duration_seconds`;
        for (const cast of ['BIGINT', 'VARCHAR'] as const) {
          const bucketRows = await db.all(`SELECT (hash(CAST('${p}' AS ${cast})) % 256) AS bucket`);
          const file = path.join(gap, `mid_bucket=${Number(bucketRows[0].bucket)}`, 'instances.parquet').replace(/\\/g, '/');
          fs.mkdirSync(path.dirname(file), { recursive: true });
          const list = byFile.get(file) || [];
          list.push(sql);
          byFile.set(file, list);
        }
      }
      for (const [file, parts] of byFile) {
        await db.all(`COPY (${parts.join(' UNION ALL ')}) TO '${file}' (FORMAT parquet)`);
      }
      const archived = await readArchivePlayerSeconds(db, [{
        instanceId: '8200000001', period: '2022-01-01T00:00:00Z', mode: 4, hash: 1,
        playerIds: roster(19),
      }]);
      const times = archived.get('8200000001');
      expect(times?.['2']).toBe(600);
      expect(times?.['19']).toBe(90);
      const decision = decideD2Roster({
        mode: 4, hash: 1, period: '2022-01-01T00:00:00Z', playerIds: roster(19), botIds: bots, seconds: times,
      });
      expect(decision.kind).toBe('keep');
      if (decision.kind !== 'keep' || decision.partners === 'all') throw new Error('expected played-time credit');
      expect(decision.partners.has('2')).toBe(true);
      expect(decision.partners.has('19')).toBe(false);
    } finally {
      await db.close();
      if (savedGap === undefined) delete process.env.GAP_INDEX_ROOT; else process.env.GAP_INDEX_ROOT = savedGap;
      if (savedSorted === undefined) delete process.env.GAP_INDEX_SORTED_ROOT; else process.env.GAP_INDEX_SORTED_ROOT = savedSorted;
      if (savedExtra === undefined) delete process.env.GAP_INDEX_EXTRA_ROOTS; else process.env.GAP_INDEX_EXTRA_ROOTS = savedExtra;
      if (savedPost === undefined) delete process.env.PLAYED_WITH_POST_ARCHIVE_DIR; else process.env.PLAYED_WITH_POST_ARCHIVE_DIR = savedPost;
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows handle */ }
    }
  });

  test('lookup leaves a missing over-cap time pending and does not call Bungie', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd2lookup-'));
    const band = path.join(tmp, 'legacy', 'by_iid_1m', 'iid_band=8200');
    fs.mkdirSync(band, { recursive: true });
    const db = await Database.create(':memory:');
    const rows: string[] = [];
    for (let p = 1; p <= 19; p++) {
      rows.push(`SELECT 8200000001::BIGINT AS instance_id, '${p}' AS membership_id, 'n' AS display_name, '2022-01-01T00:00:00Z' AS period, 4::SMALLINT AS mode, 1::UINTEGER AS activity_hash`);
    }
    await db.all(`COPY (${rows.join(' UNION ALL ')}) TO '${path.join(band, 'instances.parquet').replace(/\\/g, '/')}' (FORMAT parquet)`);
    await db.close();
    const saved = {
      gap: process.env.GAP_INDEX_ROOT,
      sorted: process.env.GAP_INDEX_SORTED_ROOT,
      extra: process.env.GAP_INDEX_EXTRA_ROOTS,
      post: process.env.PLAYED_WITH_POST_ARCHIVE_DIR,
      key: process.env.BUNGIE_API_KEY,
    };
    delete process.env.GAP_INDEX_ROOT;
    delete process.env.GAP_INDEX_SORTED_ROOT;
    delete process.env.GAP_INDEX_EXTRA_ROOTS;
    process.env.PLAYED_WITH_POST_ARCHIVE_DIR = path.join(tmp, 'post');
    process.env.BUNGIE_API_KEY = 'test-key';
    const fetchSpy = jest.spyOn(globalThis, 'fetch' as any).mockImplementation(async () => {
      throw new Error('lookup must not call Bungie');
    });
    const svc = new PlayedWithService({
      legacyRoot: path.join(tmp, 'legacy', 'by_iid_1m'), compactRoot: '', compactDoneDir: '',
      splitIid: 10_000_000_000, compactMaxIid: 16_000_000_000, threads: 1, memoryLimit: '512MB', excludeIds: [],
    });
    try {
      const result = await svc.getPartners(['1'], [{ instanceId: '8200000001', durationSeconds: 900 }], 20, undefined, 'D2');
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(result.partners).toEqual([]);
      delete process.env.BUNGIE_API_KEY;
      const scan = await svc.scanRosters(['1'], [{ instanceId: '8200000001', durationSeconds: 900 }], undefined, 'D2');
      expect(scan.pendingCaps).toEqual(['8200000001']);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
      await svc.close();
      if (saved.gap === undefined) delete process.env.GAP_INDEX_ROOT; else process.env.GAP_INDEX_ROOT = saved.gap;
      if (saved.sorted === undefined) delete process.env.GAP_INDEX_SORTED_ROOT; else process.env.GAP_INDEX_SORTED_ROOT = saved.sorted;
      if (saved.extra === undefined) delete process.env.GAP_INDEX_EXTRA_ROOTS; else process.env.GAP_INDEX_EXTRA_ROOTS = saved.extra;
      if (saved.post === undefined) delete process.env.PLAYED_WITH_POST_ARCHIVE_DIR; else process.env.PLAYED_WITH_POST_ARCHIVE_DIR = saved.post;
      if (saved.key === undefined) delete process.env.BUNGIE_API_KEY; else process.env.BUNGIE_API_KEY = saved.key;
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows handle */ }
    }
  });

  test('pending cap games retry only those instance ids and stop after the attempt cap', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd2pending-'));
    const post = new PostArchiveStore(fs.mkdtempSync(path.join(os.tmpdir(), 'd2pending-post-')));
    const id = '1';
    const b = new AccountSummaryBuilder(id);
    b.addGame('8200000001', 900, '2022-01-01T00:00:00Z');
    b.addRow('8200000001', '2', 'Ally', '2022-01-01T00:00:00Z');
    b.addGame('8200000002', 120, '2022-01-02T00:00:00Z');
    b.addRow('8200000002', '3', 'Other', '2022-01-02T00:00:00Z');
    const prev = b.freeze({
      membershipType: 2, name: 'Self', builtAt: '2026-01-01T00:00:00Z', checkedAt: '2026-01-01T00:00:00Z',
      archiveMaxIid: '8200000002', archiveBuiltMaxIidExclusive: 16_000_000_000, bungieTopIid: '0',
      archiveGames: 2, bungieGames: 0, d1Games: 0, bungieMissing: [], d2Rules: D2_PW_RULES,
      d2PendingCaps: ['8200000001'],
      d2PendingCapTries: { '8200000001': { attempts: 1, lastTriedAt: '2020-01-01T00:00:00Z' } },
      coverage: { complete: true, archiveMaxIidExclusive: 16_000_000_000 },
    });
    writeAccountSummary(dir, prev);
    const scanned: string[][] = [];
    const svc = {
      scanRosters: async (_ids: string[], instances: Array<{ instanceId: string }>) => {
        scanned.push(instances.map((game) => game.instanceId));
        return { rows: [['8200000001', '4', 'New', '2022-01-01T00:00:00Z']], coverage: { complete: true }, pendingCaps: [] };
      },
      fillNames: async () => undefined,
    };
    const cfg = {
      legacyRoot: '', compactRoot: '', compactDoneDir: '', splitIid: 10_000_000_000,
      compactMaxIid: 16_000_000_000, threads: 1, memoryLimit: '512MB',
    };
    const fetchSpy = jest.spyOn(globalThis, 'fetch' as any).mockImplementation(async () => ({
      ok: true, status: 200,
      json: async () => ({
        activities: [
          { game: 'D2', instanceId: '8200000001', durationSeconds: 900, period: '2022-01-01T00:00:00Z' },
          { game: 'D2', instanceId: '8200000002', durationSeconds: 120, period: '2022-01-02T00:00:00Z' },
        ],
        partialInstanceIds: [],
      }),
    }));
    try {
      const refreshed = await buildAccount(
        { svc: svc as any, cfg: cfg as any, dir, bungie: null, post },
        { key: id, membershipType: 2 },
        () => undefined
      );
      expect(scanned).toEqual([['8200000001']]);
      expect(refreshed.d2PendingCaps).toEqual([]);
      const game = refreshed.g.find((row) => row[0] === '8200000001');
      const mids = (game?.[3] || []).map((i) => refreshed.pids[i]);
      expect(mids).toEqual(['4']);
      const other = refreshed.g.find((row) => row[0] === '8200000002');
      expect((other?.[3] || []).map((i) => refreshed.pids[i])).toEqual(['3']);

      writeAccountSummary(dir, {
        ...refreshed,
        d2PendingCaps: ['8200000001'],
        d2PendingCapTries: { '8200000001': { attempts: 5, lastTriedAt: '2020-01-01T00:00:00Z' } },
      });
      scanned.length = 0;
      const capped = await buildAccount(
        { svc: svc as any, cfg: cfg as any, dir, bungie: null, post },
        { key: id, membershipType: 2 },
        () => undefined
      );
      expect(scanned).toEqual([]);
      expect(capped.d2PendingCaps).toEqual(['8200000001']);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
