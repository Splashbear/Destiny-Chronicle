import { AccountStatsCalculatorHost, AccountStatsCalculatorService } from './account-stats-calculator.service';
import { PlayerSearchDisplay } from '../models/player-search-display.model';
import { ActivityHistory } from '../models/activity-history.model';

describe('AccountStatsCalculatorService', () => {
  function makeHost(overrides: Partial<AccountStatsCalculatorHost> = {}): AccountStatsCalculatorHost {
    let token = 0;
    const players: PlayerSearchDisplay[] = [
      {
        displayName: 'P',
        membershipId: '1',
        membershipType: 2,
        game: 'D2',
        platform: 'PlayStation',
      } as PlayerSearchDisplay,
    ];
    const firstsMap: { [k: string]: any[] } = {};
    return {
      beginStatsToken: () => ++token,
      getCurrentStatsToken: () => token,
      getSelectedPlayers: () => players,
      getPlayerKey: (p) => `${p.game}|${p.membershipId}`,
      isD1Player: () => false,
      getCharactersByKey: () => ({
        'D2|1': [
          {
            characterId: 'char-a',
            minutesPlayedTotal: 2,
            dateLastPlayed: '2024-01-01',
            classType: 1,
            light: 10,
          },
        ],
      }),
      getActivitiesByKey: () => ({
        'D2|1': [
          {
            activityDetails: { referenceId: 1, mode: 4 },
            values: { timePlayedSeconds: { basic: { value: 30 } } },
          } as unknown as ActivityHistory,
        ],
      }),
      getAggregatedTitles: () => [],
      getUnlockedTitlesCount: () => 0,
      getActivityType: () => 'raid',
      getActivityDurationSeconds: () => 30,
      getClassName: () => 'Hunter',
      getGuardianFirstsMap: () => firstsMap,
      setGuardianFirstsMapEntry: (k, v) => {
        firstsMap[k] = v;
      },
      deleteGuardianFirstsMapKey: (k) => {
        delete firstsMap[k];
      },
      setAggregateGuardianFirsts: () => undefined,
      setGuardianFirsts: () => undefined,
      setLoadingAccountStats: () => undefined,
      setLoadingGuardianFirsts: () => undefined,
      setPerPlatformStats: () => undefined,
      setAccountStats: () => undefined,
      syncActivityStore: () => undefined,
      detectChanges: () => undefined,
      checkAndShowAnniversaryBanner: () => undefined,
      isAccountActivitySyncComplete: () => true,
      isAccountActivitySyncFailed: () => false,
      ...overrides,
    };
  }

  function act(opts: {
    instanceId: string;
    characterId: string;
    mode?: number;
    seconds: number;
  }) {
    return {
      instanceId: opts.instanceId,
      characterId: opts.characterId,
      activityDetails: {
        instanceId: opts.instanceId,
        mode: opts.mode ?? 4,
        referenceId: 1,
      },
      values: { timePlayedSeconds: { basic: { value: opts.seconds } } },
    };
  }

  it('writes IDB activity time (not Bungie minutes) and clears loading for matching token', async () => {
    const written: any[] = [];
    const loading: boolean[] = [];
    const platforms: any[] = [];
    const activityDb = {
      hasActivityWritesInFlight: () => false,
      countActivitiesForMembershipAndGame: async () => 2,
      getActivitiesForMembershipAndGame: async () => [
        act({ instanceId: 'a', characterId: 'char-a', seconds: 40 }),
        act({ instanceId: 'a', characterId: 'char-a', seconds: 40 }),
        act({ instanceId: 'social', characterId: 'char-a', mode: 40, seconds: 999 }),
        act({ instanceId: 'b', characterId: 'char-a', seconds: 20 }),
        act({ instanceId: 'deleted', characterId: 'char-gone', seconds: 5000 }),
      ],
      getFirstCompletions: async () => ({ firstCompletions: [] }),
      getStoryMilestoneFirstCompletionsForMembership: async () => [],
    } as any;
    const svc = new AccountStatsCalculatorService(activityDb);
    const host = makeHost({
      setAccountStats: (s) => written.push(s),
      setLoadingAccountStats: (v) => loading.push(v),
      setPerPlatformStats: (rows) => {
        platforms.push(...rows);
        expect(rows.length).toBe(1);
        expect(rows[0].totalActivities).toBe(2);
      },
    });

    await svc.calculateAccountStats(host);
    expect(written.length).toBe(1);
    expect(written[0].totalActivityCount).toBe(2);
    // Bungie character minutes stay labeled separately — never under Time in activities.
    expect(written[0].bungieTotalTime).toBe(120);
    expect(written[0].totalActivityTime).toBe(60);
    expect(written[0].totalTime).toBe(60);
    expect(written[0].totalActivityTimeLoaded).toBe(true);
    expect(written[0].totalActivityTimeAtLeast).toBe(false);
    expect(platforms[0].timeInActivitiesLoaded).toBe(true);
    expect(platforms[0].timeInActivitiesSeconds).toBe(60);
    expect(written[0].perType.raid).toEqual({ count: 2, time: 60 });
    expect(loading[0]).toBe(true);
    expect(loading[loading.length - 1]).toBe(false);
  });

  it('does not publish 0 or an all-character count before characters load', async () => {
    const platforms: any[] = [];
    const loading: boolean[] = [];
    let counted = false;
    const activityDb = {
      hasActivityWritesInFlight: () => false,
      countActivitiesForMembershipAndGame: async () => {
        counted = true;
        return 9;
      },
      getActivitiesForMembershipAndGame: async () => [
        act({ instanceId: 'live', characterId: 'char-a', seconds: 40 }),
        act({ instanceId: 'gone', characterId: 'char-gone', seconds: 40 }),
      ],
      getFirstCompletions: async () => ({ firstCompletions: [] }),
      getStoryMilestoneFirstCompletionsForMembership: async () => [],
    } as any;
    const svc = new AccountStatsCalculatorService(activityDb);
    const host = makeHost({
      getCharactersByKey: () => ({}),
      setLoadingAccountStats: (v) => loading.push(v),
      setPerPlatformStats: (rows) => platforms.push(...rows),
    });

    await svc.publishAccountStats(host);
    expect(counted).toBe(false);
    expect(platforms.length).toBe(1);
    expect(platforms[0].activityCountLoaded).toBe(false);
    expect(platforms[0].totalActivities).not.toBe(9);
    expect(loading[loading.length - 1]).toBe(true);
  });

  it('publishes activity totals before guardian firsts PGCR refresh finishes', async () => {
    let releaseFirsts: () => void = () => undefined;
    const firstsGate = new Promise<void>((resolve) => {
      releaseFirsts = resolve;
    });
    const written: any[] = [];
    const loading: boolean[] = [];
    const activityDb = {
      hasActivityWritesInFlight: () => false,
      countActivitiesForMembershipAndGame: async () => 1,
      getActivitiesForMembershipAndGame: async () => [
        act({ instanceId: 'a', characterId: 'char-a', seconds: 40 }),
      ],
      getFirstCompletions: async () => {
        await firstsGate;
        return { firstCompletions: [] };
      },
      getStoryMilestoneFirstCompletionsForMembership: async () => [],
    } as any;
    const svc = new AccountStatsCalculatorService(activityDb);
    const host = makeHost({
      setAccountStats: (s) => written.push(s),
      setLoadingAccountStats: (v) => loading.push(v),
    });
    await svc.publishAccountStats(host);
    expect(written.length).toBe(1);
    expect(written[0].totalActivityCount).toBe(1);
    expect(loading[loading.length - 1]).toBe(false);

    const pending = svc.calculateAccountStats(host);
    const deadline = Date.now() + 200;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    releaseFirsts();
    await pending;
  });

  it('does not settle career activity time until every selected account is loaded', async () => {
    const written: any[] = [];
    const players = [
      { displayName: 'P', membershipId: '1', membershipType: 2, game: 'D2', platform: 'PlayStation' },
      { displayName: 'P', membershipId: '2', membershipType: 3, game: 'D2', platform: 'Steam' },
    ] as PlayerSearchDisplay[];
    const activityDb = {
      hasActivityWritesInFlight: () => false,
      countActivitiesForMembershipAndGame: async (membershipId: string) => (membershipId === '1' ? 1 : 0),
      getActivitiesForMembershipAndGame: async (membershipId: string) =>
        membershipId === '1' ? [act({ instanceId: 'a', characterId: 'char-a', seconds: 40 })] : [],
      getFirstCompletions: async () => ({ firstCompletions: [] }),
      getStoryMilestoneFirstCompletionsForMembership: async () => [],
    } as any;
    const svc = new AccountStatsCalculatorService(activityDb);
    await svc.calculateAccountStats(
      makeHost({
        getSelectedPlayers: () => players,
        getCharactersByKey: () => ({
          'D2|1': [{ characterId: 'char-a', minutesPlayedTotal: 2 }],
          'D2|2': [{ characterId: 'char-b', minutesPlayedTotal: 2 }],
        }),
        setAccountStats: (s) => written.push(s),
      })
    );
    expect(written[0].totalActivityTimeLoaded).toBe(false);
    expect(written[0].totalActivityTime).toBe(0);
  });

  it('shows not-loaded (0 activity time) when IDB has no rows — no profile-minute fallback', async () => {
    const written: any[] = [];
    const platforms: any[] = [];
    const activityDb = {
      hasActivityWritesInFlight: () => false,
      countActivitiesForMembershipAndGame: async () => 0,
      getActivitiesForMembershipAndGame: async () => [],
      getFirstCompletions: async () => ({ firstCompletions: [] }),
      getStoryMilestoneFirstCompletionsForMembership: async () => [],
    } as any;
    const svc = new AccountStatsCalculatorService(activityDb);
    await svc.calculateAccountStats(
      makeHost({
        setAccountStats: (s) => written.push(s),
        setPerPlatformStats: (rows) => platforms.push(...rows),
      })
    );
    expect(written[0].bungieTotalTime).toBe(120);
    expect(written[0].totalActivityTime).toBe(0);
    expect(written[0].totalActivityTimeLoaded).toBe(false);
    expect(platforms[0]?.timeInActivitiesLoaded).toBe(false);
  });

  it('warns (does not throw) when activity time exceeds Bungie played + 1h', async () => {
    const warnSpy = spyOn(console, 'warn');
    const activityDb = {
      hasActivityWritesInFlight: () => false,
      countActivitiesForMembershipAndGame: async () => 1,
      getActivitiesForMembershipAndGame: async () => [
        // 10_000s activity vs 120s Bungie (2 minutes) → exceeds +3600 slack
        act({ instanceId: 'x', characterId: 'char-a', seconds: 10_000 }),
      ],
      getFirstCompletions: async () => ({ firstCompletions: [] }),
      getStoryMilestoneFirstCompletionsForMembership: async () => [],
    } as any;
    const svc = new AccountStatsCalculatorService(activityDb);
    const written: any[] = [];
    await svc.calculateAccountStats(
      makeHost({
        setAccountStats: (s) => written.push(s),
        setPerPlatformStats: () => undefined,
      })
    );
    expect(written.length).toBe(1);
    expect(written[0].totalActivityTime).toBe(10_000);
    expect(
      warnSpy.calls.allArgs().some((args) => String(args[0]).includes('time in activities'))
    ).toBe(true);
  });

  it('keeps timeInActivitiesLoaded false until the IDB write promise resolves', async () => {
    let writeInFlight = true;
    const written: any[] = [];
    const platforms: any[] = [];
    let releaseWrite!: () => void;
    const writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    const activityDb = {
      hasActivityWritesInFlight: (_membershipId?: string, _game?: 'D1' | 'D2') => writeInFlight,
      whenActivityWritesIdle: async () => {
        if (writeInFlight) await writeGate;
      },
      countActivitiesForMembershipAndGame: async () => 1,
      getActivitiesForMembershipAndGame: async () => [
        act({ instanceId: 'a', characterId: 'char-a', seconds: 90 }),
      ],
      getFirstCompletions: async () => ({ firstCompletions: [] }),
      getStoryMilestoneFirstCompletionsForMembership: async () => [],
    } as any;
    const svc = new AccountStatsCalculatorService(activityDb);
    const host = makeHost({
      setAccountStats: (s) => written.push(s),
      setPerPlatformStats: (rows) => {
        platforms.length = 0;
        platforms.push(...rows);
      },
    });

    // First calc starts while write is in flight — await idle blocks until release.
    const pending = svc.calculateAccountStats(host);
    await Promise.resolve();
    expect(written.length).toBe(0);

    writeInFlight = false;
    releaseWrite();
    await pending;
    expect(written[0].totalActivityTimeLoaded).toBe(true);
    expect(written[0].totalActivityTime).toBe(90);
    expect(platforms[0]?.timeInActivitiesLoaded).toBe(true);
    expect(platforms[0]?.timeInActivitiesSeconds).toBe(90);
  });

  it('keeps timeInActivitiesLoaded false while account activity sync is incomplete', async () => {
    const written: any[] = [];
    const platforms: any[] = [];
    const activityDb = {
      hasActivityWritesInFlight: () => false,
      countActivitiesForMembershipAndGame: async () => 1,
      getActivitiesForMembershipAndGame: async () => [
        act({ instanceId: 'a', characterId: 'char-a', seconds: 40 }),
      ],
      getFirstCompletions: async () => ({ firstCompletions: [] }),
      getStoryMilestoneFirstCompletionsForMembership: async () => [],
    } as any;
    const svc = new AccountStatsCalculatorService(activityDb);
    await svc.calculateAccountStats(
      makeHost({
        isAccountActivitySyncComplete: () => false,
        setAccountStats: (s) => written.push(s),
        setPerPlatformStats: (rows) => platforms.push(...rows),
      })
    );
    expect(written[0].totalActivityTimeLoaded).toBe(false);
    expect(platforms[0]?.timeInActivitiesLoaded).toBe(false);
  });

  it('does not warn that activity time is 0s while the IndexedDB sum is still unloaded', async () => {
    const warnSpy = spyOn(console, 'warn');
    const activityDb = {
      hasActivityWritesInFlight: () => false,
      countActivitiesForMembershipAndGame: async () => 12,
      getActivitiesForMembershipAndGame: async () => [
        act({ instanceId: 'a', characterId: 'char-a', seconds: 40 }),
      ],
      getFirstCompletions: async () => ({ firstCompletions: [] }),
      getStoryMilestoneFirstCompletionsForMembership: async () => [],
    } as any;
    const svc = new AccountStatsCalculatorService(activityDb);
    await svc.publishAccountStats(
      makeHost({
        isAccountActivitySyncComplete: () => false,
      })
    );
    const zeroTimeWarns = warnSpy.calls.allArgs().filter((args) =>
      args.some((arg) => String(arg).includes('Time in activities is 0s'))
    );
    expect(zeroTimeWarns.length).toBe(0);
  });

  it('warns when loaded IndexedDB time is still 0s but the activity count is positive', async () => {
    const warnSpy = spyOn(console, 'warn');
    const activityDb = {
      hasActivityWritesInFlight: () => false,
      countActivitiesForMembershipAndGame: async () => 3,
      getActivitiesForMembershipAndGame: async () => [
        act({ instanceId: 'a', characterId: 'char-a', seconds: 0 }),
      ],
      getFirstCompletions: async () => ({ firstCompletions: [] }),
      getStoryMilestoneFirstCompletionsForMembership: async () => [],
    } as any;
    const svc = new AccountStatsCalculatorService(activityDb);
    await svc.publishAccountStats(makeHost());
    const zeroTimeWarns = warnSpy.calls.allArgs().filter((args) =>
      args.some((arg) => String(arg).includes('Time in activities is 0s'))
    );
    expect(zeroTimeWarns.length).toBeGreaterThan(0);
  });

  it('error status → timeInActivitiesLoaded false and incomplete shown', async () => {
    const written: any[] = [];
    const platforms: any[] = [];
    const activityDb = {
      hasActivityWritesInFlight: () => false,
      countActivitiesForMembershipAndGame: async () => 1,
      getActivitiesForMembershipAndGame: async () => [
        act({ instanceId: 'a', characterId: 'char-a', seconds: 40 }),
      ],
      getFirstCompletions: async () => ({ firstCompletions: [] }),
      getStoryMilestoneFirstCompletionsForMembership: async () => [],
    } as any;
    const svc = new AccountStatsCalculatorService(activityDb);
    await svc.calculateAccountStats(
      makeHost({
        isAccountActivitySyncComplete: () => false,
        isAccountActivitySyncFailed: () => true,
        setAccountStats: (s) => written.push(s),
        setPerPlatformStats: (rows) => platforms.push(...rows),
      })
    );
    expect(written[0].totalActivityTimeLoaded).toBe(false);
    expect(platforms[0]?.timeInActivitiesLoaded).toBe(false);
    expect(platforms[0]?.timeInActivitiesIncomplete).toBe(true);
    expect(platforms[0]?.timeInActivitiesSeconds).toBe(0);
  });

  it('preserves existing verified guardianFirsts when a throttled refresh returns incomplete', async () => {
    const existing = [
      { name: 'Last Wish', type: 'raid', game: 'D2', completionDate: '2020-01-01', referenceId: '1', instanceId: '10', completed: 1 },
    ] as any[];
    const firstsMap: Record<string, any[]> = { 'D2-1-4611': existing };
    const warn = spyOn(console, 'warn');
    const activityDb = {
      hasActivityWritesInFlight: () => false,
      countActivitiesForMembershipAndGame: async () => 1,
      getActivitiesForMembershipAndGame: async () => [act({ instanceId: 'a', characterId: 'char-a', seconds: 40 })],
      getFirstCompletions: async () => ({ firstCompletions: [], incomplete: true, unverifiedCount: 1 }),
      getStoryMilestoneFirstCompletionsForMembership: async () => [],
    } as any;
    const svc = new AccountStatsCalculatorService(activityDb);
    await svc.calculateAccountStats(
      makeHost({
        getGuardianFirstsMap: () => firstsMap,
        setGuardianFirstsMapEntry: (k, v) => {
          firstsMap[k] = v;
        },
      })
    );
    expect(firstsMap['D2-1-4611']).toBe(existing);
    expect(warn).toHaveBeenCalled();
  });

  it('computes perType strictly from stored loaded rows (ignoring UI cache and profile minutes) and sums to totalActivityTime', async () => {
    const written: any[] = [];
    const activityDb = {
      hasActivityWritesInFlight: () => false,
      countActivitiesForMembershipAndGame: async () => 2,
      getActivitiesForMembershipAndGame: async () => [
        act({ instanceId: 'r1', characterId: 'char-a', mode: 4, seconds: 1200 }),
        act({ instanceId: 'r1', characterId: 'char-a', mode: 4, seconds: 1200 }),
        act({ instanceId: 'c1', characterId: 'char-a', mode: 5, seconds: 450 }),
        act({ instanceId: 's1', characterId: 'char-a', mode: 40, seconds: 9000 }),
        act({ instanceId: 'gone', characterId: 'char-deleted', mode: 4, seconds: 7000 }),
      ],
      getFirstCompletions: async () => ({ firstCompletions: [] }),
      getStoryMilestoneFirstCompletionsForMembership: async () => [],
    } as any;
    const svc = new AccountStatsCalculatorService(activityDb);
    await svc.calculateAccountStats(
      makeHost({
        // In-memory UI cache has a huge bogus row that must NOT be used for perType
        getActivitiesByKey: () => ({
          'D2|1': [act({ instanceId: 'cache', characterId: 'char-a', mode: 4, seconds: 80000 }) as any],
        }),
        getActivityType: (_ref, mode) => (mode === 4 ? 'raid' : 'crucible'),
        setAccountStats: (s) => written.push(s),
      })
    );
    expect(written[0].perType).toEqual({
      raid: { count: 1, time: 1200 },
      crucible: { count: 1, time: 450 },
    });
    const perTypeTotal = Object.values(written[0].perType).reduce((s: number, v: any) => s + v.time, 0);
    expect(perTypeTotal).toBe(written[0].totalActivityTime);
    expect(perTypeTotal).toBe(1650);
  });

  it('leaves perType empty when stored rows are not loaded yet (no UI cache or profile-minute fallback)', async () => {
    const written: any[] = [];
    const activityDb = {
      hasActivityWritesInFlight: () => false,
      countActivitiesForMembershipAndGame: async () => 1,
      getActivitiesForMembershipAndGame: async () => [
        act({ instanceId: 'a', characterId: 'char-a', mode: 4, seconds: 500 }),
      ],
      getFirstCompletions: async () => ({ firstCompletions: [] }),
      getStoryMilestoneFirstCompletionsForMembership: async () => [],
    } as any;
    const svc = new AccountStatsCalculatorService(activityDb);
    await svc.calculateAccountStats(
      makeHost({
        isAccountActivitySyncComplete: () => false,
        setAccountStats: (s) => written.push(s),
      })
    );
    expect(written[0].totalActivityTimeLoaded).toBe(false);
    expect(written[0].perType).toEqual({});
  });

  it('publishes the latest pass when an older publish finishes last', async () => {
    const written: any[] = [];
    let releaseFirst: () => void = () => undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let reads = 0;
    const activityDb = {
      hasActivityWritesInFlight: () => false,
      countActivitiesForMembershipAndGame: async () => (reads === 0 ? 1 : 2),
      getActivitiesForMembershipAndGame: async () => {
        reads++;
        if (reads === 1) await firstGate;
        const seconds = reads === 1 ? 40 : 90;
        return [act({ instanceId: 'a', characterId: 'char-a', seconds })];
      },
      getFirstCompletions: async () => ({ firstCompletions: [] }),
      getStoryMilestoneFirstCompletionsForMembership: async () => [],
    } as any;
    const svc = new AccountStatsCalculatorService(activityDb);
    const host = makeHost({
      setAccountStats: (s) => written.push(s),
    });

    const first = svc.publishAccountStats(host);
    const second = svc.publishAccountStats(host);
    // Let the first pass reach the gated IndexedDB read before releasing it.
    await new Promise((r) => setTimeout(r, 20));
    releaseFirst();
    await Promise.all([first, second]);

    expect(written.length).toBe(2);
    expect(written[0].totalActivityTime).toBe(40);
    expect(written[1].totalActivityTime).toBe(90);
    expect(written[written.length - 1].totalActivityTime).toBe(90);
  });

  it('does not write account stats after a newer token replaces the pass', async () => {
    const written: any[] = [];
    let releaseRead: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const activityDb = {
      hasActivityWritesInFlight: () => false,
      countActivitiesForMembershipAndGame: async () => 1,
      getActivitiesForMembershipAndGame: async () => {
        await gate;
        return [act({ instanceId: 'a', characterId: 'char-a', seconds: 40 })];
      },
      getFirstCompletions: async () => ({ firstCompletions: [] }),
      getStoryMilestoneFirstCompletionsForMembership: async () => [],
    } as any;
    const svc = new AccountStatsCalculatorService(activityDb);
    let token = 0;
    const host = makeHost({
      beginStatsToken: () => ++token,
      getCurrentStatsToken: () => token,
      setAccountStats: (s) => written.push(s),
    });

    const pending = svc.publishAccountStats(host);
    await new Promise((r) => setTimeout(r, 20));
    token++;
    releaseRead();
    await pending;
    expect(written).toEqual([]);
  });
});
