import {
  tyraStoryActivitiesFromRecords,
  tyraStoryInstanceKey,
} from './tyra-story-sources';
import type { UnifiedBreakdownSource } from './unified-breakdown-year';
import { FireteamStatsService } from '../services/fireteam-stats.service';
import {
  buildRaidRegulars,
  buildStoryOverTime,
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
});

describe('FireteamStatsService partner lookup key', () => {
  it('returns empty partners when the lookup key changes', () => {
    const svc = Object.create(FireteamStatsService.prototype) as FireteamStatsService;
    (svc as any).lastKnownPartners = [
      {
        membershipId: 'x',
        displayName: 'OldFriend',
        activitiesTogether: 99,
        timeTogetherSeconds: 1,
      },
    ];
    (svc as any).lastKnownPartnersLookupKey = FireteamStatsService.lookupKey([
      { game: 'D2', membershipType: 3, membershipId: '111' },
    ]);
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

  it('createSession stores partners under lookupKey so story 1 and 4 can read them', async () => {
    const players = [
      { game: 'D2', membershipType: 3, membershipId: '111' },
      { game: 'D2', membershipType: 1, membershipId: '222' },
    ];
    const lookupKey = FireteamStatsService.lookupKey(players);
    const apiPartners = [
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
    ];
    const svc = new FireteamStatsService(
      {
        getActivityIdentityForMembership: async () => [],
      } as any,
      { getBatch: async () => new Map() } as any,
      {
        enabled: true,
        fetchPlayedWithStats: async () => ({
          pending: false,
          partners: apiPartners,
          accounts: [],
          coverage: null,
        }),
      } as any
    );
    // Played With path: one membership id, but lookupKey covers the whole dossier.
    await svc.createSession(['111'], undefined, { lookupKey });
    // Bare membership key must not match.
    expect(svc.getLastKnownPartners('111').length).toBe(0);
    const partners = svc.getLastKnownPartners(lookupKey);
    expect(partners.map(p => p.displayName)).toEqual([
      'TheYevinn',
      'BigCush75',
      'KaiserHughes',
      'Aramis L',
    ]);

    const activities: TyraStoryActivity[] = [];
    const d2Rosters: TyraStoryGameRoster[] = [];
    let n = 0;
    for (const year of [2020, 2021, 2022, 2023]) {
      for (let i = 0; i < 30; i++) {
        const iid = `pw-${n++}`;
        const period = `${year}-06-01T23:00:00Z`;
        activities.push({
          instanceId: iid,
          period,
          game: 'D2',
          mode: 4,
          sectionKey: 'mode-4',
          seconds: 3600,
          activityName: 'Last Wish',
        });
        d2Rosters.push({
          instanceId: iid,
          period,
          durationSeconds: 3600,
          partnerNames: ['TheYevinn', 'BigCush75', 'KaiserHughes', 'Aramis L'],
        });
      }
    }
    // Extra Kaiser-only raids so raid ranking is strict (not a tie).
    for (let i = 0; i < 5; i++) {
      const iid = `pw-k-${i}`;
      activities.push({
        instanceId: iid,
        period: '2022-07-01T23:00:00Z',
        game: 'D2',
        mode: 4,
        sectionKey: 'mode-4',
        seconds: 3600,
        activityName: 'Last Wish',
      });
      d2Rosters.push({
        instanceId: iid,
        period: '2022-07-01T23:00:00Z',
        durationSeconds: 3600,
        partnerNames: ['KaiserHughes'],
      });
    }
    // Name lookup for first-played (not a shared regulars year).
    activities.push({
      instanceId: 'first-k',
      period: '2017-10-18T20:00:00Z',
      game: 'D2',
      mode: 4,
      sectionKey: 'mode-4',
      seconds: 3600,
      activityName: 'Leviathan (Normal)',
    });

    const story1 = buildStoryOverTime({
      activities,
      d2Rosters,
      partners,
      timeZone: 'America/New_York',
      asOfYear: 2026,
    });
    expect(story1?.text).toContain('Across all activities, TheYevinn leads.');
    expect(story1?.text).toContain(
      'In the accounts loaded here, the first time you played with KaiserHughes was Leviathan (Normal) on October 18, 2017.'
    );

    const story4 = buildRaidRegulars({
      activities,
      d2Rosters,
      partners,
      timeZone: 'America/New_York',
      asOfYear: 2026,
    });
    expect(story4?.text).toMatch(/From 2020 on, between \d+% and \d+% of your shared raid time/);
    expect(story4?.text).toContain('TheYevinn');
  });
});
