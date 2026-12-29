import { D2_PW_RULES } from '../services/d2-roster-caps';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  AccountSummary,
  AccountSummaryBuilder,
  mergeAccounts,
  readAccountSummary,
  writeAccountSummary,
} from '../services/played-with-account';
import { BungieLite, PostArchiveStore } from '../services/post-archive';
import { PlayedWithConfig, PlayedWithService } from '../services/played-with.service';
import { buildAccount, needsArchiveRebuild } from '../workers/played-with-summary.worker';

const OLD_MAX = 16_000_000_000;
const NEW_MAX = 17_000_000_000;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pww-'));

function makeCfg(compactMaxIid: number): PlayedWithConfig {
  return {
    legacyRoot: '',
    compactRoot: '',
    compactDoneDir: '',
    splitIid: 10_000_000_000,
    compactMaxIid,
    threads: 1,
    memoryLimit: '512MB',
    excludeIds: [],
  } as PlayedWithConfig;
}

function makeSummary(
  id: string,
  games: Array<[string, number, string, string[]]>,
  overrides: Partial<AccountSummary> = {}
): AccountSummary {
  const b = new AccountSummaryBuilder(id);
  for (const [iid, d, p, mids] of games) {
    b.addGame(iid, d, p);
    for (const m of mids) b.addRow(iid, m, null, p);
  }
  const base = b.freeze({
    membershipType: 2,
    name: 'Guardian#0001',
    builtAt: '2025-11-01T00:00:00Z',
    checkedAt: '2026-01-01T00:00:00Z',
    archiveMaxIid: String(games[0]?.[0] || '0'),
    archiveBuiltMaxIidExclusive: OLD_MAX,
    bungieTopIid: '0',
    archiveGames: games.length,
    bungieGames: 0,
    d1Games: 0,
    bungieMissing: [],
    coverage: { complete: true, archiveMaxIidExclusive: OLD_MAX, bungie: 'ok' },
    d2Rules: D2_PW_RULES,
  });
  return { ...base, ...overrides };
}

function mockArchiveFetch(
  d2Activities: Array<{ instanceId: string; durationSeconds?: number; period?: string; game?: string }>,
  d1Activities: Array<{ instanceId: string; game?: string }> = []
) {
  const calls: string[] = [];
  const spy = jest.spyOn(globalThis, 'fetch' as any).mockImplementation(async (rawUrl: unknown) => {
    const url = String(rawUrl);
    calls.push(url);
    if (url.includes('game=D1')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          activities: d1Activities.map((a) => ({ game: 'D1', ...a })),
          partialInstanceIds: [],
        }),
      } as any;
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        activities: d2Activities.map((a) => ({
          game: a.game ?? 'D2',
          instanceId: a.instanceId,
          durationSeconds: a.durationSeconds ?? 100,
          period: a.period ?? '2026-01-10T00:00:00Z',
        })),
        partialInstanceIds: [],
      }),
    } as any;
  });
  return { calls, restore: () => spy.mockRestore() };
}

function makeMockSvc(rows: Array<[string, string, string | null, string]>) {
  const scanRosters = jest.fn(async () => ({
    rows,
    coverage: { complete: true },
  }));
  const fillNames = jest.fn(async () => undefined);
  return { svc: { scanRosters, fillNames } as unknown as PlayedWithService, scanRosters, fillNames };
}

describe('Played With summary worker archive-extension rebuild', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('(a) rebuilds when archiveBuiltMaxIidExclusive is below cfg.compactMaxIid', async () => {
    const dir = tmp();
    const post = new PostArchiveStore(tmp());
    const id = '1001';
    writeAccountSummary(
      dir,
      makeSummary(id, [['15000000001', 60, '2025-10-01T00:00:00Z', [id, '2001']]], {
        archiveBuiltMaxIidExclusive: OLD_MAX,
        coverage: { complete: true, archiveMaxIidExclusive: OLD_MAX },
      })
    );

    const api = mockArchiveFetch([
      { instanceId: '15000000001', durationSeconds: 60 },
      { instanceId: '16500000001', durationSeconds: 120 },
    ]);
    const { svc, scanRosters } = makeMockSvc([
      ['15000000001', '2001', 'AllyA#0001', '2025-10-01T00:00:00Z'],
      ['16500000001', '2002', 'AllyB#0002', '2026-01-10T00:00:00Z'],
    ]);
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      const s = await buildAccount(
        { svc, cfg: makeCfg(NEW_MAX), dir, bungie: null, post },
        { key: id, membershipType: 2 },
        () => undefined
      );
      expect(scanRosters).toHaveBeenCalledTimes(1);
      expect(s.archiveBuiltMaxIidExclusive).toBe(NEW_MAX);
      expect(s.archiveGames).toBe(2);
      expect(s.games).toBe(2);
      expect((s.coverage as any).archiveMaxIidExclusive).toBe(NEW_MAX);
      expect(s.builtAt).toBe('2025-11-01T00:00:00Z');
      const rebuildLog = logSpy.mock.calls
        .map((c) => JSON.parse(String(c[0])))
        .find((e) => e.msg === 'archive extension rebuild');
      expect(rebuildLog).toMatchObject({
        key: id,
        builtAgainst: OLD_MAX,
        compactMaxIid: NEW_MAX,
      });
    } finally {
      api.restore();
    }
  });

  test('(a) rebuilds when coverage.archiveMaxIidExclusive is below cfg.compactMaxIid', () => {
    const prev = makeSummary('1001', [], {
      archiveBuiltMaxIidExclusive: NEW_MAX,
      coverage: { complete: true, archiveMaxIidExclusive: OLD_MAX },
    });
    expect(needsArchiveRebuild(prev, NEW_MAX)).toEqual({
      rebuild: true,
      builtAgainst: NEW_MAX,
    });
  });

  test('(a2) rebuilds legacy summary re-stamped with new coverage.archiveMaxIidExclusive', async () => {
    const dir = tmp();
    const post = new PostArchiveStore(tmp());
    const id = '1002';
    const legacy = makeSummary(
      id,
      [['15000000001', 60, '2025-10-01T00:00:00Z', [id, '2001']]],
      {
        // Re-stamped by an incremental refresh before the marker existed.
        coverage: { complete: true, archiveMaxIidExclusive: NEW_MAX },
      }
    );
    delete legacy.archiveBuiltMaxIidExclusive;
    writeAccountSummary(dir, legacy);

    const api = mockArchiveFetch([
      { instanceId: '15000000001', durationSeconds: 60 },
      { instanceId: '16500000002', durationSeconds: 90 },
    ]);
    const { svc, scanRosters } = makeMockSvc([
      ['15000000001', '2001', 'AllyA#0001', '2025-10-01T00:00:00Z'],
      ['16500000002', '2003', 'AllyC#0003', '2026-01-12T00:00:00Z'],
    ]);
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      const s = await buildAccount(
        { svc, cfg: makeCfg(NEW_MAX), dir, bungie: null, post },
        { key: id, membershipType: 2 },
        () => undefined
      );
      expect(scanRosters).toHaveBeenCalledTimes(1);
      expect(s.archiveBuiltMaxIidExclusive).toBe(NEW_MAX);
      expect(s.archiveGames).toBe(2);
      const rebuildLog = logSpy.mock.calls
        .map((c) => JSON.parse(String(c[0])))
        .find((e) => e.msg === 'archive extension rebuild');
      expect(rebuildLog).toMatchObject({
        key: id,
        builtAgainst: null,
        compactMaxIid: NEW_MAX,
      });
    } finally {
      api.restore();
    }
  });

  test('forceFullRebuild rescans even when the incremental path would keep the old summary', async () => {
    const dir = tmp();
    const post = new PostArchiveStore(tmp());
    const id = '1005';
    writeAccountSummary(
      dir,
      makeSummary(id, [['16500000001', 60, '2026-01-01T00:00:00Z', [id, '2001']]], {
        archiveBuiltMaxIidExclusive: NEW_MAX,
        coverage: { complete: true, archiveMaxIidExclusive: NEW_MAX },
      })
    );

    const api = mockArchiveFetch([{ instanceId: '16500000002', durationSeconds: 90 }]);
    const { svc, scanRosters } = makeMockSvc([
      ['16500000002', '2002', 'AllyC#0003', '2026-01-11T00:00:00Z'],
    ]);
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      const s = await buildAccount(
        { svc, cfg: makeCfg(NEW_MAX), dir, bungie: null, post },
        { key: id, membershipType: 2 },
        () => undefined,
        { forceFullRebuild: true }
      );
      expect(scanRosters).toHaveBeenCalledTimes(1);
      expect(s.archiveGames).toBe(1);
      expect(s.g.map((g) => g[0])).toEqual(['16500000002']);
      const rebuildLog = logSpy.mock.calls
        .map((c) => JSON.parse(String(c[0])))
        .find((e) => e.msg === 'forced full rebuild');
      expect(rebuildLog).toMatchObject({ key: id, reason: 'd2-social-parity' });
    } finally {
      api.restore();
    }
  });

  test('forceFullRebuild honors an explicit archive API base', async () => {
    const dir = tmp();
    const post = new PostArchiveStore(tmp());
    const id = '1006';
    writeAccountSummary(
      dir,
      makeSummary(id, [['16500000001', 60, '2026-01-01T00:00:00Z', [id, '2001']]], {
        archiveBuiltMaxIidExclusive: NEW_MAX,
        coverage: { complete: true, archiveMaxIidExclusive: NEW_MAX },
      })
    );

    const api = mockArchiveFetch([{ instanceId: '16500000003', durationSeconds: 45 }]);
    const { svc } = makeMockSvc([
      ['16500000003', '2003', 'AllyD#0004', '2026-01-12T00:00:00Z'],
    ]);

    try {
      await buildAccount(
        { svc, cfg: makeCfg(NEW_MAX), dir, bungie: null, post },
        { key: id, membershipType: 2 },
        () => undefined,
        { forceFullRebuild: true, apiBase: 'http://127.0.0.1:3999' }
      );
      expect(api.calls.some((u) => u.startsWith('http://127.0.0.1:3999/players/1006/activities'))).toBe(true);
      expect(api.calls.some((u) => u.includes('127.0.0.1:3001'))).toBe(false);
    } finally {
      api.restore();
    }
  });

  test('(b) stays on fast incremental path when archiveBuiltMaxIidExclusive >= cfg.compactMaxIid', async () => {
    const dir = tmp();
    const post = new PostArchiveStore(tmp());
    const id = '1003';
    writeAccountSummary(
      dir,
      makeSummary(id, [['16500000001', 60, '2026-01-01T00:00:00Z', [id, '2001']]], {
        archiveBuiltMaxIidExclusive: NEW_MAX,
        coverage: { complete: true, archiveMaxIidExclusive: NEW_MAX },
      })
    );

    const api = mockArchiveFetch([]);
    const { svc, scanRosters } = makeMockSvc([]);

    try {
      const s = await buildAccount(
        { svc, cfg: makeCfg(NEW_MAX), dir, bungie: null, post },
        { key: id, membershipType: 2 },
        () => undefined
      );
      expect(scanRosters).not.toHaveBeenCalled();
      expect(api.calls).toHaveLength(0);
      expect(s.archiveBuiltMaxIidExclusive).toBe(NEW_MAX);
      expect(s.archiveGames).toBe(1);
    } finally {
      api.restore();
    }
  });

  test('(b) preserves higher recorded archiveBuiltMaxIidExclusive on incremental refresh', async () => {
    const dir = tmp();
    const post = new PostArchiveStore(tmp());
    const id = '1004';
    const higher = NEW_MAX + 1_000_000_000;
    writeAccountSummary(
      dir,
      makeSummary(id, [['16500000001', 60, '2026-01-01T00:00:00Z', [id, '2001']]], {
        archiveBuiltMaxIidExclusive: higher,
        coverage: { complete: true, archiveMaxIidExclusive: higher },
      })
    );

    const api = mockArchiveFetch([]);
    const { svc, scanRosters } = makeMockSvc([]);

    try {
      const s = await buildAccount(
        { svc, cfg: makeCfg(NEW_MAX), dir, bungie: null, post },
        { key: id, membershipType: 2 },
        () => undefined
      );
      expect(scanRosters).not.toHaveBeenCalled();
      expect(s.archiveBuiltMaxIidExclusive).toBe(higher);
    } finally {
      api.restore();
    }
  });

  test('(c) no duplicates across boundary; old Bungie state reset; Bungie only adds > compactMaxIid - 1', async () => {
    const dir = tmp();
    const post = new PostArchiveStore(tmp());
    const id = '1005';
    // Previously built at 16B, with 16_500_000_001 and 17_000_000_005 filled via Bungie.
    writeAccountSummary(
      dir,
      makeSummary(
        id,
        [
          ['15000000001', 60, '2025-10-01T00:00:00Z', [id, '2001']],
          ['16500000001', 120, '2026-01-10T00:00:00Z', [id, '2001']],
          ['17000000005', 180, '2026-02-01T00:00:00Z', [id, '2001']],
        ],
        {
          archiveMaxIid: '15000000001',
          archiveBuiltMaxIidExclusive: OLD_MAX,
          archiveGames: 1,
          bungieGames: 2,
          bungieTopIid: '17000000005',
          bungieMissing: ['16200000001'], // stale missing from old range — must be cleared
          coverage: { complete: true, archiveMaxIidExclusive: OLD_MAX },
        }
      )
    );

    // Pre-populate the shared post-archive cache for the post-17B game so no extra PGCR fetch occurs.
    post.put({
      i: '17000000005',
      p: '2026-02-01T00:00:00Z',
      m: 4,
      h: 1,
      r: [
        [id, 'Guardian#0001'],
        ['2001', 'AllyA#0001'],
      ],
    });

    // Extended archive now holds 15B and 16.5B (strictly below 17B).
    const api = mockArchiveFetch([
      { instanceId: '15000000001', durationSeconds: 60, period: '2025-10-01T00:00:00Z' },
      { instanceId: '16500000001', durationSeconds: 120, period: '2026-01-10T00:00:00Z' },
    ]);
    const { svc } = makeMockSvc([
      ['15000000001', '2001', 'AllyA#0001', '2025-10-01T00:00:00Z'],
      ['16500000001', '2001', 'AllyA#0001', '2026-01-10T00:00:00Z'],
    ]);

    const bungieUrls: string[] = [];
    const bungie = new BungieLite('test-key', 'https://example.test/Platform', async (u: string) => {
      bungieUrls.push(u);
      if (u.includes('LinkedProfiles')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ErrorCode: 1,
            Response: {
              profiles: [
                { membershipId: id, membershipType: 2, bungieGlobalDisplayName: 'Guardian', bungieGlobalDisplayNameCode: 1 },
              ],
            },
          }),
        };
      }
      if (u.includes('/Stats/?groups=1')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ErrorCode: 1, Response: { characters: [{ characterId: 'c1' }] } }),
        };
      }
      if (u.includes('/Stats/Activities/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ErrorCode: 1,
            Response: {
              activities: [
                { period: '2026-02-01T00:00:00Z', activityDetails: { instanceId: '17000000005', mode: 4 }, values: { activityDurationSeconds: { basic: { value: 180 } } } },
                // Boundary: compactMaxIid - 1 = 16_999_999_999 must NOT be added by Bungie fill.
                { period: '2026-01-31T00:00:00Z', activityDetails: { instanceId: '16999999999', mode: 4 }, values: { activityDurationSeconds: { basic: { value: 90 } } } },
                { period: '2026-01-10T00:00:00Z', activityDetails: { instanceId: '16500000001', mode: 4 }, values: { activityDurationSeconds: { basic: { value: 120 } } } },
              ],
            },
          }),
        };
      }
      throw new Error(`unexpected bungie url: ${u}`);
    });

    try {
      const s = await buildAccount(
        { svc, cfg: makeCfg(NEW_MAX), dir, bungie, post },
        { key: id, membershipType: 2 },
        () => undefined
      );
      expect(s.archiveGames).toBe(2);
      expect(s.bungieGames).toBe(1);
      expect(s.games).toBe(3);
      expect(s.bungieTopIid).toBe('17000000005');
      expect(s.bungieMissing).toEqual([]);
      expect(s.g.map((x) => x[0]).sort()).toEqual(['15000000001', '16500000001', '17000000005']);
      // Old missing 16200000001 and cached 17000000005 must not trigger PGCR fetches.
      expect(bungieUrls.some((u) => u.includes('PostGameCarnageReport'))).toBe(false);
      const merged = mergeAccounts([s], [id]);
      expect(merged.partners[0].activitiesTogether).toBe(3);
    } finally {
      api.restore();
    }
  });

  test('(d) D1 games remain separate and uncounted in D2 totals', async () => {
    const dir = tmp();
    const post = new PostArchiveStore(tmp());
    const id = '1006';
    writeAccountSummary(dir, makeSummary(id, [], { archiveBuiltMaxIidExclusive: OLD_MAX }));

    const api = mockArchiveFetch(
      [
        { instanceId: '16500000010', durationSeconds: 100, game: 'D2' },
        { instanceId: '999', durationSeconds: 50, game: 'D1' }, // stray D1 row in D2 response
      ],
      [
        { instanceId: '5001', game: 'D1' },
        { instanceId: '5002', game: 'D1' },
        { instanceId: '5002', game: 'D1' }, // duplicate D1 id
      ]
    );
    const { svc } = makeMockSvc([['16500000010', '2001', 'AllyA#0001', '2026-01-10T00:00:00Z']]);

    try {
      const s = await buildAccount(
        { svc, cfg: makeCfg(NEW_MAX), dir, bungie: null, post },
        { key: id, membershipType: 2 },
        () => undefined
      );
      expect(s.archiveGames).toBe(1);
      expect(s.games).toBe(1);
      expect(s.d1Games).toBe(2);
      expect((s.coverage as any).d1Counted).toBe(false);
    } finally {
      api.restore();
    }
  });

  test('failed rebuild leaves previous saved summary intact', async () => {
    const dir = tmp();
    const post = new PostArchiveStore(tmp());
    const id = '1007';
    const original = makeSummary(
      id,
      [['15000000001', 60, '2025-10-01T00:00:00Z', [id, '2001']]],
      { archiveBuiltMaxIidExclusive: OLD_MAX }
    );
    writeAccountSummary(dir, original);

    const api = mockArchiveFetch([{ instanceId: '15000000001', durationSeconds: 60 }]);
    const svc = {
      scanRosters: jest.fn(async () => {
        throw new Error('scan failed');
      }),
      fillNames: jest.fn(async () => undefined),
    } as unknown as PlayedWithService;
    jest.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      await expect(
        buildAccount(
          { svc, cfg: makeCfg(NEW_MAX), dir, bungie: null, post },
          { key: id, membershipType: 2 },
          () => undefined
        )
      ).rejects.toThrow('scan failed');

      const after = readAccountSummary(dir, id);
      expect(after).toEqual(original);
    } finally {
      api.restore();
    }
  });
});
