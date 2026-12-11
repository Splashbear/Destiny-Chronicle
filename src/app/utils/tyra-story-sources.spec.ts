import {
  buildTyraStorySources,
  tyraStoryActivitiesFromRecords,
  tyraStoryInstanceKey,
  tyraStoryRostersFromApi,
} from './tyra-story-sources';
import type { UnifiedBreakdownSource } from './unified-breakdown-year';
import {
  FireteamStatsService,
  excludeOwnAccountsFromPartners,
  isCompleteCombinedPlayedWith,
  mergeFireteamPartnerRows,
} from '../services/fireteam-stats.service';
import {
  buildRaidRegulars,
  buildSoloRaid,
  buildStoryOverTime,
  collectTyraStoriesAsync,
  rosterIsSolo,
  type TyraStoryActivity,
  type TyraStoryGameRoster,
} from './tyra-stories';

describe('tyra-story-sources', () => {
  it('dedupes by game + instanceId so D1 and D2 id 1 both keep', () => {
    const records = [
      {
        instanceId: '1',
        period: '2015-01-01T12:00:00Z',
        game: 'D1',
        sectionKey: 'mode-4',
        sectionLabel: 'Raid',
        referenceId: '1',
        baseName: 'Crota',
        variantName: '',
        mode: 4,
        seconds: 100,
        completed: true,
      },
      {
        instanceId: '1',
        period: '2018-01-01T12:00:00Z',
        game: 'D2',
        sectionKey: 'mode-4',
        sectionLabel: 'Raid',
        referenceId: '2',
        baseName: 'Leviathan',
        variantName: '',
        mode: 4,
        seconds: 200,
        completed: true,
      },
    ] as UnifiedBreakdownSource[];
    const acts = tyraStoryActivitiesFromRecords(records);
    expect(acts.length).toBe(2);
    expect(acts.map(a => tyraStoryInstanceKey(a.game, a.instanceId)).sort()).toEqual([
      'D1|1',
      'D2|1',
    ]);
  });

  it('does not treat a with-roster with no names as solo', () => {
    const rosters = tyraStoryRostersFromApi({
      '10': { state: 'with', names: [] },
      '11': { state: 'solo', names: [] },
    });
    expect(rosterIsSolo(rosters.find(r => r.instanceId === '10'))).toBe(false);
    expect(rosterIsSolo(rosters.find(r => r.instanceId === '11'))).toBe(true);

    const sources = buildTyraStorySources({
      records: [
        {
          instanceId: '10',
          period: '2020-01-01T12:00:00Z',
          game: 'D2',
          sectionKey: 'mode-4',
          sectionLabel: 'Raid',
          referenceId: '1',
          baseName: 'Last Wish',
          variantName: '',
          mode: 4,
          seconds: 3600,
          completed: true,
        },
        {
          instanceId: '11',
          period: '2020-01-02T12:00:00Z',
          game: 'D2',
          sectionKey: 'mode-4',
          sectionLabel: 'Raid',
          referenceId: '1',
          baseName: 'Last Wish',
          variantName: '',
          mode: 4,
          seconds: 7200,
          completed: true,
        },
      ] as UnifiedBreakdownSource[],
      d2Rosters: rosters,
    });
    expect(sources.activities?.find(a => a.instanceId === '10')?.soloStatus).toBe('with');
    expect(sources.activities?.find(a => a.instanceId === '11')?.soloStatus).toBe('solo');
    const solo = buildSoloRaid(sources);
    expect(solo?.text).toContain('across 1 sessions');
  });

  it('treats legacy missing state with empty names as unknown, not solo', () => {
    const sources = buildTyraStorySources({
      records: [
        {
          instanceId: '99',
          period: '2020-01-01T12:00:00Z',
          game: 'D2',
          sectionKey: 'mode-4',
          sectionLabel: 'Raid',
          referenceId: '1',
          baseName: 'Last Wish',
          variantName: '',
          mode: 4,
          seconds: 3600,
          completed: true,
        },
      ] as UnifiedBreakdownSource[],
      d2Rosters: [
        {
          instanceId: '99',
          period: '2020-01-01T12:00:00Z',
          durationSeconds: 3600,
          partnerNames: [],
        },
      ],
    });
    expect(sources.activities?.[0].soloStatus).toBe('unknown');
    expect(rosterIsSolo(sources.d2Rosters![0])).toBe(false);
    expect(buildSoloRaid(sources)).toBeNull();
  });
});

describe('combined Played With completeness', () => {
  it('rejects partial and missing-account responses', () => {
    const ids = ['111', '222'];
    expect(
      isCompleteCombinedPlayedWith(
        {
          pending: false,
          partial: true,
          accounts: [
            { id: '111', status: 'ready' },
            { id: '222', status: 'ready' },
          ],
        },
        ids
      )
    ).toBe(false);
    expect(
      isCompleteCombinedPlayedWith(
        {
          pending: false,
          partial: false,
          accounts: [{ id: '111', status: 'ready' }],
        },
        ids
      )
    ).toBe(false);
    expect(
      isCompleteCombinedPlayedWith(
        {
          pending: false,
          partial: false,
          source: 'summary',
          accounts: [
            { id: '111', status: 'ready' },
            { id: '222', status: 'building' },
          ],
        },
        ids
      )
    ).toBe(false);
  });

  it('accepts a complete ready result for every expected account', () => {
    expect(
      isCompleteCombinedPlayedWith(
        {
          pending: false,
          partial: false,
          source: 'accounts',
          accounts: [
            { id: '111', status: 'ready' },
            { id: '222', status: 'ready' },
          ],
        },
        ['111', '222']
      )
    ).toBe(true);
  });
});

describe('FireteamStatsService partner lookup key', () => {
  it('returns empty partners when the lookup key changes', () => {
    const svc = Object.create(FireteamStatsService.prototype) as FireteamStatsService;
    (svc as any).combinedPartners = [
      {
        membershipId: 'x',
        displayName: 'OldFriend',
        activitiesTogether: 99,
        timeTogetherSeconds: 1,
      },
    ];
    (svc as any).lastKnownPartners = (svc as any).combinedPartners;
    (svc as any).lastKnownPartnersLookupKey = FireteamStatsService.lookupKey([
      { game: 'D2', membershipType: 3, membershipId: '111' },
    ]);
    (svc as any).partnersByAccountId = new Map();
    (svc as any).partnersEpoch = 0;
    expect(svc.getLastKnownPartners((svc as any).lastKnownPartnersLookupKey).length).toBe(1);
    expect(
      svc.getLastKnownPartners(
        FireteamStatsService.lookupKey([
          { game: 'D2', membershipType: 3, membershipId: '222' },
        ])
      ).length
    ).toBe(0);
    svc.clearLastKnownPartners();
    expect(svc.getLastKnownPartners().length).toBe(0);
  });

  it('stays silent for stories when only one of several accounts has Played With data', async () => {
    const players = [
      { game: 'D2', membershipType: 3, membershipId: '111' },
      { game: 'D2', membershipType: 1, membershipId: '222' },
    ];
    const lookupKey = FireteamStatsService.lookupKey(players);
    const singleAccountPartners = [
      {
        membershipId: 'p1',
        displayName: 'OnlyOnAccount111',
        activitiesTogether: 500,
        timeTogetherSeconds: 100,
        firstPlayedTogether: '2018-01-01T12:00:00Z',
        lastPlayedTogether: '2024-01-01T12:00:00Z',
        firstInstanceId: 'f1',
        lastInstanceId: 'l1',
        perAccount: [],
      },
      {
        membershipId: 'p2',
        displayName: 'KaiserHughes',
        activitiesTogether: 400,
        timeTogetherSeconds: 100,
        firstPlayedTogether: '2017-10-18T20:00:00Z',
        lastPlayedTogether: '2024-01-01T12:00:00Z',
        firstInstanceId: 'first-k',
        lastInstanceId: 'l2',
        perAccount: [],
      },
      {
        membershipId: 'p3',
        displayName: 'BigCush75',
        activitiesTogether: 300,
        timeTogetherSeconds: 50,
        firstPlayedTogether: '2018-01-01T12:00:00Z',
        lastPlayedTogether: '2024-01-01T12:00:00Z',
        firstInstanceId: 'f3',
        lastInstanceId: 'l3',
        perAccount: [],
      },
      {
        membershipId: 'p4',
        displayName: 'Aramis L',
        activitiesTogether: 200,
        timeTogetherSeconds: 50,
        firstPlayedTogether: '2018-01-01T12:00:00Z',
        lastPlayedTogether: '2024-01-01T12:00:00Z',
        firstInstanceId: 'f4',
        lastInstanceId: 'l4',
        perAccount: [],
      },
    ];
    const svc = new FireteamStatsService(
      { getActivityIdentityForMembership: async () => [] } as any,
      { getBatch: async () => new Map() } as any,
      {
        enabled: true,
        fetchPlayedWithStats: async (ids: string[]) => ({
          pending: false,
          partial: false,
          partners: ids.includes('222')
            ? [
                {
                  membershipId: 'p9',
                  displayName: 'CombinedLeader',
                  activitiesTogether: 2000,
                  timeTogetherSeconds: 200,
                  firstPlayedTogether: '2019-01-01T12:00:00Z',
                  lastPlayedTogether: '2024-01-01T12:00:00Z',
                  firstInstanceId: 'fx',
                  lastInstanceId: 'lx',
                  perAccount: [],
                },
                ...singleAccountPartners.slice(1),
              ]
            : singleAccountPartners,
          accounts: ids.map(id => ({ id, status: 'ready', name: null, platform: null, game: 'D2', included: true })),
          coverage: null,
        }),
      } as any
    );

    await svc.createSession(['111'], undefined, { lookupKey });
    expect(svc.getLastKnownPartners(lookupKey).length).toBe(0);
    expect(svc.getStoryPartners(lookupKey, ['111', '222']).length).toBe(0);

    const activities: TyraStoryActivity[] = [];
    const d2Rosters: TyraStoryGameRoster[] = [];
    for (let i = 0; i < 40; i++) {
      const iid = `solo-acc-${i}`;
      activities.push({
        instanceId: iid,
        period: '2021-06-01T23:00:00Z',
        game: 'D2',
        mode: 4,
        sectionKey: 'mode-4',
        seconds: 3600,
        activityName: 'Last Wish',
      });
      d2Rosters.push({
        instanceId: iid,
        period: '2021-06-01T23:00:00Z',
        durationSeconds: 3600,
        state: 'with',
        partnerNames: ['KaiserHughes', 'BigCush75', 'Aramis L', 'OnlyOnAccount111'],
      });
    }
    const silent = buildStoryOverTime({
      activities,
      d2Rosters,
      partners: svc.getStoryPartners(lookupKey, ['111', '222']),
      timeZone: 'America/New_York',
      asOfYear: 2026,
    });
    expect(silent?.text || '').not.toContain('Across all activities');
    expect(
      buildRaidRegulars({
        activities,
        d2Rosters,
        partners: svc.getStoryPartners(lookupKey, ['111', '222']),
        timeZone: 'America/New_York',
        asOfYear: 2026,
      })
    ).toBeNull();

    await svc.createSession(['222'], undefined, { lookupKey });
    const combined = svc.getStoryPartners(lookupKey, ['111', '222']);
    expect(combined[0].displayName).toBe('CombinedLeader');
  });

  it('does not store a partial multi-id response as combined', async () => {
    const lookupKey = FireteamStatsService.lookupKey([
      { game: 'D2', membershipType: 3, membershipId: '111' },
      { game: 'D2', membershipType: 1, membershipId: '222' },
    ]);
    const svc = new FireteamStatsService(
      { getActivityIdentityForMembership: async () => [] } as any,
      { getBatch: async () => new Map() } as any,
      {
        enabled: true,
        fetchPlayedWithStats: async () => ({
          pending: false,
          partial: true,
          source: 'summary',
          partners: [
            {
              membershipId: 'p1',
              displayName: 'PartialOnly',
              activitiesTogether: 99,
              timeTogetherSeconds: 1,
            },
          ],
          accounts: [
            { id: '111', status: 'ready', name: null, platform: null, game: 'D2', included: true },
            { id: '222', status: 'building', name: null, platform: null, game: 'D2', included: true },
          ],
          coverage: null,
        }),
      } as any
    );
    await svc.createSession(['111', '222'], undefined, { lookupKey });
    expect(svc.getLastKnownPartners(lookupKey).length).toBe(0);
    expect(svc.getStoryPartners(lookupKey, ['111', '222']).length).toBe(0);
    // Must not have fanned the combined list into per-account bags.
    expect(svc.getStoryPartners(lookupKey, ['111']).length).toBe(0);
  });

  it('excludes own loaded accounts and uses perAccount slices when merging', () => {
    const own = new Set(['111', '222']);
    const merged = mergeFireteamPartnerRows(
      [
        {
          accountId: '111',
          partners: [
            {
              membershipId: '222', // other own account — drop
              displayName: 'SteamSelf',
              activitiesTogether: 50,
              timeTogetherSeconds: 10,
            },
            {
              membershipId: 'p1',
              displayName: 'TheYevinn',
              activitiesTogether: 1000,
              timeTogetherSeconds: 100,
              perAccount: [
                { id: '111', activitiesTogether: 800, timeTogetherSeconds: 80 },
                { id: '222', activitiesTogether: 200, timeTogetherSeconds: 20 },
              ],
            },
          ],
        },
        {
          accountId: '222',
          partners: [
            {
              membershipId: 'p1',
              displayName: 'TheYevinn',
              activitiesTogether: 1000,
              timeTogetherSeconds: 100,
              perAccount: [
                { id: '111', activitiesTogether: 800, timeTogetherSeconds: 80 },
                { id: '222', activitiesTogether: 200, timeTogetherSeconds: 20 },
              ],
            },
          ],
        },
      ],
      own
    );
    expect(merged.find(p => p.membershipId === '222')).toBeUndefined();
    // 800 + 200 from perAccount slices — not 1000+1000.
    expect(merged.find(p => p.displayName === 'TheYevinn')?.activitiesTogether).toBe(1000);
  });

  it('sums without perAccount (may double-count shared games across accounts)', () => {
    const merged = mergeFireteamPartnerRows([
      {
        accountId: '111',
        partners: [
          {
            membershipId: 'a',
            displayName: 'A',
            activitiesTogether: 10,
            timeTogetherSeconds: 100,
          },
        ],
      },
      {
        accountId: '222',
        partners: [
          {
            membershipId: 'a',
            displayName: 'A',
            activitiesTogether: 5,
            timeTogetherSeconds: 50,
          },
        ],
      },
    ]);
    expect(merged[0].activitiesTogether).toBe(15);
  });

  it('excludeOwnAccountsFromPartners drops loaded membership ids', () => {
    const out = excludeOwnAccountsFromPartners(
      [
        {
          membershipId: '111',
          displayName: 'Self',
          activitiesTogether: 1,
          timeTogetherSeconds: 1,
        },
        {
          membershipId: 'p1',
          displayName: 'Friend',
          activitiesTogether: 2,
          timeTogetherSeconds: 2,
        },
      ],
      new Set(['111'])
    );
    expect(out.map(p => p.displayName)).toEqual(['Friend']);
  });

  it('applyPeekPartners stores complete peek and drops own accounts', () => {
    const lookupKey = FireteamStatsService.lookupKey([
      { game: 'D2', membershipType: 3, membershipId: '111' },
      { game: 'D2', membershipType: 1, membershipId: '222' },
    ]);
    const svc = new FireteamStatsService(
      { getActivityIdentityForMembership: async () => [] } as any,
      { getBatch: async () => new Map() } as any,
      { enabled: true, fetchPlayedWithStats: async () => null } as any
    );
    expect(svc.hasPeekAttempted(lookupKey)).toBe(false);
    svc.applyPeekPartners(
      lookupKey,
      [
        {
          membershipId: '222',
          displayName: 'OwnOther',
          activitiesTogether: 9,
          timeTogetherSeconds: 9,
        },
        {
          membershipId: 'p1',
          displayName: 'PeekFriend',
          activitiesTogether: 40,
          timeTogetherSeconds: 100,
        },
      ],
      ['111', '222']
    );
    expect(svc.hasPeekAttempted(lookupKey)).toBe(true);
    const partners = svc.getStoryPartners(lookupKey, ['111', '222']);
    expect(partners.map(p => p.displayName)).toEqual(['PeekFriend']);
    // Empty / incomplete peek still marks attempted so we never refetch.
    const otherKey = FireteamStatsService.lookupKey([
      { game: 'D2', membershipType: 3, membershipId: '333' },
    ]);
    svc.markPeekAttempted(otherKey);
    expect(svc.hasPeekAttempted(otherKey)).toBe(true);
    expect(svc.getStoryPartners(otherKey, ['333']).length).toBe(0);
  });

  it('stale peek lookup key does not overwrite partners', () => {
    const keyA = FireteamStatsService.lookupKey([
      { game: 'D2', membershipType: 3, membershipId: '111' },
    ]);
    const keyB = FireteamStatsService.lookupKey([
      { game: 'D2', membershipType: 3, membershipId: '222' },
    ]);
    const svc = new FireteamStatsService(
      { getActivityIdentityForMembership: async () => [] } as any,
      { getBatch: async () => new Map() } as any,
      { enabled: true, fetchPlayedWithStats: async () => null } as any
    );
    svc.applyPeekPartners(
      keyA,
      [
        {
          membershipId: 'p1',
          displayName: 'ForA',
          activitiesTogether: 10,
          timeTogetherSeconds: 10,
        },
      ],
      ['111']
    );
    expect(svc.getStoryPartners(keyA, ['111'])[0].displayName).toBe('ForA');
    expect(svc.getStoryPartners(keyB, ['222']).length).toBe(0);
    svc.clearLastKnownPartners();
    expect(svc.hasPeekAttempted(keyA)).toBe(false);
  });
});

describe('collectTyraStoriesAsync', () => {
  it('yields between builders, cancels mid-build, and finishes (deferred panel build)', async () => {
    let yields = 0;
    let cancelAfter = 99;
    const activities: TyraStoryActivity[] = [];
    for (let i = 0; i < 20; i++) {
      activities.push({
        instanceId: `y-${i}`,
        period: '2020-06-01T12:00:00Z',
        game: 'D2',
        mode: 4,
        sectionKey: 'mode-4',
        seconds: 3600,
        activityName: 'Last Wish',
        soloStatus: 'solo',
      });
    }
    const stories = await collectTyraStoriesAsync(
      {
        activities,
        d2Rosters: activities.map(a => ({
          instanceId: a.instanceId,
          period: a.period,
          durationSeconds: 3600,
          state: 'solo' as const,
          partnerNames: [],
        })),
        asOfYear: 2026,
        timeZone: 'America/New_York',
      },
      {
        cancelled: () => {
          cancelAfter--;
          return cancelAfter < 0;
        },
        yieldFn: async () => {
          yields++;
          await new Promise(r => setTimeout(r, 0));
        },
      }
    );
    expect(yields).toBeGreaterThanOrEqual(1);
    expect(stories.some(s => s.storyId === 'solo-raid')).toBe(true);

    // Cancel before any builder finishes.
    const cancelled = await collectTyraStoriesAsync(
      {
        activities,
        d2Rosters: activities.map(a => ({
          instanceId: a.instanceId,
          period: a.period,
          durationSeconds: 3600,
          state: 'solo' as const,
          partnerNames: [],
        })),
        asOfYear: 2026,
      },
      {
        cancelled: () => true,
        yieldFn: async () => {},
      }
    );
    expect(cancelled).toEqual([]);
  });
});
