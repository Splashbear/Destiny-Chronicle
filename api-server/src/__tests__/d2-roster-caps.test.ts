import fs from 'fs';
import os from 'os';
import path from 'path';
import { Database } from 'duckdb-async';
import { decideD2Roster, decideSlimD2, D2_PW_RULES } from '../services/d2-roster-caps';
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
});
