import {
  buildTyraStorySources,
  tyraStoryActivitiesFromRecords,
  tyraStoryInstanceKey,
  tyraStoryRostersFromApi,
} from './tyra-story-sources';
import type { UnifiedBreakdownSource } from './unified-breakdown-year';
import {
  FireteamStatsService,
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
      {
        instanceId: '1',
        period: '2018-01-02T12:00:00Z',
        game: 'D2',
        sectionKey: 'mode-4',
        sectionLabel: 'Raid',
        referenceId: '2',
        baseName: 'Leviathan',
        variantName: '',
        mode: 4,
        seconds: 50,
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
    expect(rosters.find(r => r.instanceId === '10')?.state).toBe('with');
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
    expect(sources.activities.find(a => a.instanceId === '10')?.soloStatus).toBe('with');
    expect(sources.activities.find(a => a.instanceId === '11')?.soloStatus).toBe('solo');
    const solo = buildSoloRaid(sources);
    expect(solo?.text).toContain('across 1 sessions');
    expect(solo?.text).toContain('2 hours');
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
          accounts: [],
          coverage: null,
        }),
      } as any
    );

    // Played With dropdown: account 111 only — must not surface as the combined lookup.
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
    expect(silent?.text || '').not.toContain('OnlyOnAccount111');
    expect(
      buildRaidRegulars({
        activities,
        d2Rosters,
        partners: svc.getStoryPartners(lookupKey, ['111', '222']),
        timeZone: 'America/New_York',
        asOfYear: 2026,
      })
    ).toBeNull();

    // After the second account loads (or combined prefetch), use the merged result.
    await svc.createSession(['222'], undefined, { lookupKey });
    const combined = svc.getStoryPartners(lookupKey, ['111', '222']);
    expect(combined[0].displayName).toBe('CombinedLeader');
    expect(combined.find(p => p.displayName === 'OnlyOnAccount111')).toBeTruthy();

    // Prefetch path: full multi-id ready response under the dossier key.
    const svc2 = new FireteamStatsService(
      { getActivityIdentityForMembership: async () => [] } as any,
      { getBatch: async () => new Map() } as any,
      {
        enabled: true,
        fetchPlayedWithStats: async () => ({
          pending: false,
          partners: [
            {
              membershipId: 'p1',
              displayName: 'TheYevinn',
              activitiesTogether: 1200,
              timeTogetherSeconds: 100,
              firstPlayedTogether: '2018-01-01T12:00:00Z',
              lastPlayedTogether: '2024-01-01T12:00:00Z',
              firstInstanceId: 'f1',
              lastInstanceId: 'l1',
              perAccount: [],
            },
            {
              membershipId: 'p2',
              displayName: 'BigCush75',
              activitiesTogether: 1100,
              timeTogetherSeconds: 100,
              firstPlayedTogether: '2018-01-01T12:00:00Z',
              lastPlayedTogether: '2024-01-01T12:00:00Z',
              firstInstanceId: 'f2',
              lastInstanceId: 'l2',
              perAccount: [],
            },
            {
              membershipId: 'p3',
              displayName: 'KaiserHughes',
              activitiesTogether: 1000,
              timeTogetherSeconds: 100,
              firstPlayedTogether: '2017-10-18T20:00:00Z',
              lastPlayedTogether: '2024-01-01T12:00:00Z',
              firstInstanceId: 'first-k',
              lastInstanceId: 'l3',
              perAccount: [],
            },
            {
              membershipId: 'p4',
              displayName: 'Aramis L',
              activitiesTogether: 900,
              timeTogetherSeconds: 100,
              firstPlayedTogether: '2018-01-01T12:00:00Z',
              lastPlayedTogether: '2024-01-01T12:00:00Z',
              firstInstanceId: 'f4',
              lastInstanceId: 'l4',
              perAccount: [],
            },
          ],
          accounts: [],
          coverage: null,
        }),
      } as any
    );
    let notified = 0;
    svc2.onPartnersChanged(() => {
      notified++;
    });
    await svc2.prefetchCombinedPartnersForStories(['111', '222'], lookupKey);
    expect(notified).toBeGreaterThan(0);
    const partners = svc2.getStoryPartners(lookupKey, ['111', '222']);
    expect(partners.map(p => p.displayName)).toEqual([
      'TheYevinn',
      'BigCush75',
      'KaiserHughes',
      'Aramis L',
    ]);

    const acts: TyraStoryActivity[] = [];
    const rosters: TyraStoryGameRoster[] = [];
    let n = 0;
    for (const year of [2020, 2021, 2022, 2023]) {
      for (let i = 0; i < 30; i++) {
        const iid = `pw-${n++}`;
        const period = `${year}-06-01T23:00:00Z`;
        acts.push({
          instanceId: iid,
          period,
          game: 'D2',
          mode: 4,
          sectionKey: 'mode-4',
          seconds: 3600,
          activityName: 'Last Wish',
        });
        rosters.push({
          instanceId: iid,
          period,
          durationSeconds: 3600,
          state: 'with',
          partnerNames: ['TheYevinn', 'BigCush75', 'KaiserHughes', 'Aramis L'],
        });
      }
    }
    for (let i = 0; i < 5; i++) {
      const iid = `pw-k-${i}`;
      acts.push({
        instanceId: iid,
        period: '2022-07-01T23:00:00Z',
        game: 'D2',
        mode: 4,
        sectionKey: 'mode-4',
        seconds: 3600,
        activityName: 'Last Wish',
      });
      rosters.push({
        instanceId: iid,
        period: '2022-07-01T23:00:00Z',
        durationSeconds: 3600,
        state: 'with',
        partnerNames: ['KaiserHughes'],
      });
    }
    acts.push({
      instanceId: 'first-k',
      period: '2017-10-18T20:00:00Z',
      game: 'D2',
      mode: 4,
      sectionKey: 'mode-4',
      seconds: 3600,
      activityName: 'Leviathan (Normal)',
    });

    const story1 = buildStoryOverTime({
      activities: acts,
      d2Rosters: rosters,
      partners,
      timeZone: 'America/New_York',
      asOfYear: 2026,
    });
    expect(story1?.text).toContain('Across all activities, TheYevinn leads.');
    expect(story1?.text).toContain(
      'In the accounts loaded here, the first time you played with KaiserHughes was Leviathan (Normal) on October 18, 2017.'
    );
    const story4 = buildRaidRegulars({
      activities: acts,
      d2Rosters: rosters,
      partners,
      timeZone: 'America/New_York',
      asOfYear: 2026,
    });
    expect(story4?.text).toMatch(/From 2020 on, between \d+% and \d+% of your shared raid time/);
  });

  it('mergeFireteamPartnerRows sums games across accounts', () => {
    const merged = mergeFireteamPartnerRows([
      [
        {
          membershipId: 'a',
          displayName: 'A',
          activitiesTogether: 10,
          timeTogetherSeconds: 100,
        },
      ],
      [
        {
          membershipId: 'a',
          displayName: 'A',
          activitiesTogether: 5,
          timeTogetherSeconds: 50,
        },
        {
          membershipId: 'b',
          displayName: 'B',
          activitiesTogether: 20,
          timeTogetherSeconds: 200,
        },
      ],
    ]);
    expect(merged[0].displayName).toBe('B');
    expect(merged.find(p => p.membershipId === 'a')?.activitiesTogether).toBe(15);
  });
});

describe('collectTyraStoriesAsync', () => {
  it('yields between builders and finishes (deferred panel build)', async () => {
    let yields = 0;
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
    const t0 = Date.now();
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
      async () => {
        yields++;
        await new Promise(r => setTimeout(r, 0));
      }
    );
    const ms = Date.now() - t0;
    expect(yields).toBeGreaterThanOrEqual(5);
    expect(stories.some(s => s.storyId === 'solo-raid')).toBe(true);
    // Sanity: deferred path completes; wall time is environment-dependent.
    expect(ms).toBeLessThan(5000);
  });
});
