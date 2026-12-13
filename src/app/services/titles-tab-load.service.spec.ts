import { TitlesTabLoadService, TitlesTabLoadHost } from './titles-tab-load.service';

describe('TitlesTabLoadService.syncLoadingTitlesOverall', () => {
  function makeHost(overrides: Partial<TitlesTabLoadHost> & {
    players?: Array<{ key: string; d1?: boolean }>;
    titles?: Record<string, unknown[]>;
  }): TitlesTabLoadHost & {
    loadingTitlesOverall: boolean;
    settled: number;
    titles: Record<string, unknown[]>;
  } {
    const players = overrides.players || [{ key: 'D2|3|1' }];
    const titles = { ...(overrides.titles || {}) };
    const host = {
      loadingTitlesOverall: true,
      settled: 0,
      titles,
      getSelectedPlayers: () =>
        players.map((p) => ({ membershipId: p.key, game: p.d1 ? 'D1' : 'D2' })) as any,
      isD1Player: (p: any) => p.game === 'D1',
      getPlayerKey: (p: any) => String(p.membershipId),
      hasPlayerTitles: (playerKey: string) =>
        Object.prototype.hasOwnProperty.call(titles, playerKey),
      getPlayerTitlesMap: () => titles,
      setLoadingTitlesOverall: (loading: boolean) => {
        host.loadingTitlesOverall = loading;
      },
      setLoadingTitlesForPlayer: () => {},
      setPlayerTitles: (playerKey: string, rows: unknown[]) => {
        titles[playerKey] = rows;
      },
      setAggregatedTitles: () => {},
      emitStatsDebounce: () => {},
      detectChanges: () => {},
      onTitlesLoadSettled: () => {
        host.settled += 1;
      },
      ...overrides,
    };
    return host as any;
  }

  const svc = new TitlesTabLoadService(null as any);

  it('clears loadingTitlesOverall when every D2 account has a titles entry', () => {
    const host = makeHost({
      players: [{ key: 'a' }, { key: 'b' }],
      titles: { a: [], b: [{ name: 'Unbroken' }] },
    });
    svc.syncLoadingTitlesOverall(host);
    expect(host.loadingTitlesOverall).toBe(false);
    expect(host.settled).toBe(1);
  });

  it('keeps loadingTitlesOverall true until all D2 accounts settle', () => {
    const host = makeHost({
      players: [{ key: 'a' }, { key: 'b' }],
      titles: { a: [] },
    });
    svc.syncLoadingTitlesOverall(host);
    expect(host.loadingTitlesOverall).toBe(true);
    expect(host.settled).toBe(0);
  });

  it('clears immediately for D1-only selections', () => {
    const host = makeHost({
      players: [{ key: 'd1', d1: true }],
      titles: {},
    });
    svc.syncLoadingTitlesOverall(host);
    expect(host.loadingTitlesOverall).toBe(false);
    expect(host.settled).toBe(1);
  });

  it('loadTitlesForPlayer stores [] on error so overall loading can clear', async () => {
    const titleService = {
      getPlayerTitles: async () => {
        throw new Error('boom');
      },
      aggregateTitles: () => [],
    };
    const local = new TitlesTabLoadService(titleService as any);
    const host = makeHost({ players: [{ key: 'a' }], titles: {} });
    await local.loadTitlesForPlayer(host, {
      membershipId: 'a',
      game: 'D2',
    } as any);
    expect(host.hasPlayerTitles('a')).toBe(true);
    expect(host.titles['a']).toEqual([]);
    expect(host.loadingTitlesOverall).toBe(false);
  });
});
