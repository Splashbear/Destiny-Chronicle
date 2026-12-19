import type { FireteamPartnerRow } from '../services/fireteam-stats.service';
import {
  buildSharedChronicleCard,
  computeOverallPartnerRank,
  extractLinkedMembershipIds,
  findMatchedOtherGamePartners,
} from './shared-chronicle-card';

function makePartner(overrides: Partial<FireteamPartnerRow> = {}): FireteamPartnerRow {
  return {
    membershipId: '2001',
    displayName: 'IkoraRey#0001',
    activitiesTogether: 42,
    timeTogetherSeconds: 3 * 3600 + 25 * 60,
    firstPlayedTogether: '2021-05-11T18:00:00Z',
    lastPlayedTogether: '2024-08-20T21:30:00Z',
    firstInstanceId: '100001',
    lastInstanceId: '200002',
    ...overrides,
  };
}

describe('buildSharedChronicleCard', () => {
  it('builds a D2 Shared Chronicle card with formatted duration, verified dates, and span', () => {
    const card = buildSharedChronicleCard({
      playerLabel: 'Splashbear#1078',
      partner: makePartner(),
      game: 'D2',
      rank: 2,
      timeZone: 'UTC',
    });

    expect(card.game).toBe('D2');
    expect(card.gameLabel).toBe('Destiny 2');
    expect(card.playerLabel).toBe('Splashbear#1078');
    expect(card.partnerName).toBe('IkoraRey#0001');
    expect(card.activitiesTogether).toBe(42);
    expect(card.timeTogetherSeconds).toBe(12300);
    expect(card.timeTogether).toBe('3h 25m');
    expect(card.firstPlayedTogether).toEqual({
      iso: '2021-05-11T18:00:00.000Z',
      label: 'May 11, 2021',
      hasInstanceId: true,
    });
    expect(card.lastPlayedTogether).toEqual({
      iso: '2024-08-20T21:30:00.000Z',
      label: 'Aug 20, 2024',
      hasInstanceId: true,
    });
    expect(card.spanLabel).toBe('3 years, 3 months');
    expect(card.rank).toBe(2);
    expect(card.rankLabel).toBe('#2 partner');
    expect(card.perAccountRows).toEqual([]);
  });

  it('keeps D1 strictly separate with Destiny 1 label', () => {
    const card = buildSharedChronicleCard({
      playerLabel: 'Guardian (Xbox)',
      partner: makePartner({
        displayName: 'Cayde6',
        firstPlayedTogether: '2014-09-16T19:00:00Z',
        lastPlayedTogether: '2016-09-20T20:00:00Z',
        lastInstanceId: undefined,
      }),
      game: 'D1',
      rank: 1,
      timeZone: 'UTC',
    });

    expect(card.game).toBe('D1');
    expect(card.gameLabel).toBe('Destiny 1');
    expect(card.rankLabel).toBe('#1 partner');
    expect(card.spanLabel).toBe('2 years');
    expect(card.firstPlayedTogether?.hasInstanceId).toBe(true);
    expect(card.lastPlayedTogether?.hasInstanceId).toBe(false);
  });

  it('never invents dates or span when first/last dates are missing or invalid', () => {
    const missingBoth = buildSharedChronicleCard({
      playerLabel: 'Player',
      partner: makePartner({
        firstPlayedTogether: undefined,
        lastPlayedTogether: undefined,
      }),
      game: 'D2',
    });
    expect(missingBoth.firstPlayedTogether).toBeNull();
    expect(missingBoth.lastPlayedTogether).toBeNull();
    expect(missingBoth.spanLabel).toBeNull();

    const missingLast = buildSharedChronicleCard({
      playerLabel: 'Player',
      partner: makePartner({
        firstPlayedTogether: '2022-01-01T00:00:00Z',
        lastPlayedTogether: 'not-a-date',
      }),
      game: 'D2',
      timeZone: 'UTC',
    });
    expect(missingLast.firstPlayedTogether?.label).toBe('Jan 1, 2022');
    expect(missingLast.lastPlayedTogether).toBeNull();
    expect(missingLast.spanLabel).toBeNull();
  });

  it('formats same-day and short spans accurately', () => {
    const sameDay = buildSharedChronicleCard({
      playerLabel: 'Player',
      partner: makePartner({
        firstPlayedTogether: '2023-03-10T10:00:00Z',
        lastPlayedTogether: '2023-03-10T14:30:00Z',
      }),
      game: 'D2',
      timeZone: 'UTC',
    });
    expect(sameDay.spanLabel).toBe('Same day');

    const fiveDays = buildSharedChronicleCard({
      playerLabel: 'Player',
      partner: makePartner({
        firstPlayedTogether: '2023-03-10T10:00:00Z',
        lastPlayedTogether: '2023-03-15T10:00:00Z',
      }),
      game: 'D2',
      timeZone: 'UTC',
    });
    expect(fiveDays.spanLabel).toBe('5 days');

    const inverted = buildSharedChronicleCard({
      playerLabel: 'Player',
      partner: makePartner({
        firstPlayedTogether: '2023-03-15T10:00:00Z',
        lastPlayedTogether: '2023-03-10T10:00:00Z',
      }),
      game: 'D2',
    });
    expect(inverted.spanLabel).toBeNull();
  });

  it('shows perAccountRows only when more than 1 account has activitiesTogether > 0', () => {
    const singleActive = buildSharedChronicleCard({
      playerLabel: 'Player',
      partner: makePartner({
        perAccount: [
          { id: 'acct-1', activitiesTogether: 10, timeTogetherSeconds: 3600 },
          { id: 'acct-2', activitiesTogether: 0, timeTogetherSeconds: 0 },
        ],
      }),
      game: 'D2',
      accountLabelsById: { 'acct-1': 'Main (Xbox)', 'acct-2': 'Alt (PSN)' },
    });
    expect(singleActive.perAccountRows).toEqual([]);

    const multiActive = buildSharedChronicleCard({
      playerLabel: 'Player',
      partner: makePartner({
        perAccount: [
          { id: 'acct-2', activitiesTogether: 5, timeTogetherSeconds: 1800 },
          { id: 'acct-1', activitiesTogether: 20, timeTogetherSeconds: 7200 },
          { id: 'acct-3', activitiesTogether: 0, timeTogetherSeconds: 0 },
        ],
      }),
      game: 'D2',
      accountLabelsById: { 'acct-1': 'Main (Xbox)', 'acct-2': 'Alt (PSN)' },
    });
    expect(multiActive.perAccountRows).toEqual([
      {
        id: 'acct-1',
        label: 'Main (Xbox)',
        activitiesTogether: 20,
        timeTogetherSeconds: 7200,
        timeTogether: '2h 00m',
      },
      {
        id: 'acct-2',
        label: 'Alt (PSN)',
        activitiesTogether: 5,
        timeTogetherSeconds: 1800,
        timeTogether: '0h 30m',
      },
    ]);
  });

  it('omits rankLabel when rank is missing or < 1', () => {
    expect(
      buildSharedChronicleCard({ playerLabel: 'P', partner: makePartner(), game: 'D2' }).rankLabel
    ).toBeNull();
    expect(
      buildSharedChronicleCard({ playerLabel: 'P', partner: makePartner(), game: 'D2', rank: 0 }).rankLabel
    ).toBeNull();
    expect(
      buildSharedChronicleCard({ playerLabel: 'P', partner: makePartner(), game: 'D2', rank: -2 }).rankLabel
    ).toBeNull();
  });
});

describe('computeOverallPartnerRank', () => {
  it('ranks by activitiesTogether desc independent of current list order', () => {
    const partners = [
      makePartner({ membershipId: 'a', displayName: 'Alpha', activitiesTogether: 10, timeTogetherSeconds: 99999 }),
      makePartner({ membershipId: 'b', displayName: 'Beta', activitiesTogether: 50, timeTogetherSeconds: 1000 }),
      makePartner({ membershipId: 'c', displayName: 'Gamma', activitiesTogether: 25, timeTogetherSeconds: 5000 }),
    ];
    expect(computeOverallPartnerRank(partners, 'b')).toBe(1);
    expect(computeOverallPartnerRank(partners, 'c')).toBe(2);
    expect(computeOverallPartnerRank(partners, 'a')).toBe(3);
    expect(computeOverallPartnerRank(partners, 'missing')).toBeUndefined();
  });
});

describe('cross-game matching and combined D1+D2 Shared Chronicle', () => {
  it('matches strictly by exact membershipId and rejects same-name different-membershipId rows', () => {
    const primary = makePartner({
      membershipId: '4611686018465122437',
      displayName: 'KaiserHughes',
      activitiesTogether: 500,
      timeTogetherSeconds: 100 * 3600,
      firstPlayedTogether: '2017-10-18T20:00:00Z',
      lastPlayedTogether: '2026-01-18T20:00:00Z',
    });
    const otherGame = [
      // Same display name, DIFFERENT membershipId — must NEVER match
      makePartner({
        membershipId: '9999999999999999999',
        displayName: 'KaiserHughes',
        activitiesTogether: 999,
        timeTogetherSeconds: 500 * 3600,
      }),
      // Exact membershipId match
      makePartner({
        membershipId: '4611686018465122437',
        displayName: 'KaiserHughes',
        activitiesTogether: 120,
        timeTogetherSeconds: 40 * 3600,
        firstPlayedTogether: '2015-09-18T20:00:00Z',
        lastPlayedTogether: '2017-08-01T20:00:00Z',
      }),
    ];

    const matched = findMatchedOtherGamePartners(primary, otherGame);
    expect(matched).not.toBeNull();
    expect(matched!.rows.length).toBe(1);
    expect(matched!.activitiesTogether).toBe(120);

    // Without exact ID and without linkedMembershipIds, same name returns null
    const noMatch = findMatchedOtherGamePartners(primary, [otherGame[0]]);
    expect(noMatch).toBeNull();
    const cardNoMatch = buildSharedChronicleCard({
      playerLabel: 'Splashbear',
      partner: primary,
      game: 'D2',
      otherGamePartners: [otherGame[0]],
      timeZone: 'UTC',
    });
    expect(cardNoMatch.crossGameSummary).toBeUndefined();
  });

  it('combines multi-platform linkedMembershipIds (e.g. D1 Xbox + different-name D1 PS4) with D2 and formats 10-year span', () => {
    const d2Partner = makePartner({
      membershipId: 'd2-steam-1',
      displayName: 'BigCush#1234',
      activitiesTogether: 800,
      timeTogetherSeconds: 400 * 3600,
      firstPlayedTogether: '2017-09-10T18:00:00Z',
      lastPlayedTogether: '2025-12-20T22:00:00Z',
    });
    const d1Partners = [
      makePartner({
        membershipId: 'd1-xbox-1',
        displayName: 'BigCushXbox',
        activitiesTogether: 150,
        timeTogetherSeconds: 60 * 3600,
        firstPlayedTogether: '2015-09-15T18:00:00Z',
        lastPlayedTogether: '2016-11-01T18:00:00Z',
      }),
      makePartner({
        membershipId: 'd1-ps4-1',
        displayName: 'CushPS4',
        activitiesTogether: 75,
        timeTogetherSeconds: 30 * 3600,
        firstPlayedTogether: '2016-06-01T18:00:00Z',
        lastPlayedTogether: '2017-07-04T18:00:00Z',
      }),
      // Unlinked stranger with same name — excluded
      makePartner({
        membershipId: 'd1-stranger',
        displayName: 'BigCush#1234',
        activitiesTogether: 500,
      }),
    ];

    const card = buildSharedChronicleCard({
      playerLabel: 'Splashbear#1078',
      partner: d2Partner,
      game: 'D2',
      otherGamePartners: d1Partners,
      linkedMembershipIds: ['d2-steam-1', 'd1-xbox-1', 'd1-ps4-1'],
      timeZone: 'UTC',
    });

    const cg = card.crossGameSummary;
    expect(cg).toBeDefined();
    expect(cg!.d1.activitiesTogether).toBe(225);
    expect(cg!.d1.timeTogether).toBe('90h 00m');
    expect(cg!.d1.matchedNames).toEqual(['BigCushXbox', 'CushPS4']);
    expect(cg!.d2.activitiesTogether).toBe(800);
    expect(cg!.d2.timeTogether).toBe('400h 00m');
    expect(cg!.combined.totalActivities).toBe(1025);
    expect(cg!.combined.totalTime).toBe('490h 00m');
    expect(cg!.combined.earliestGame).toBe('Destiny 1');
    expect(cg!.combined.earliestDate?.label).toBe('Sep 15, 2015');
    expect(cg!.combined.latestDate?.label).toBe('Dec 20, 2025');
    expect(cg!.combined.spanLabel).toBe('10 years, 3 months');
  });

  it('extracts membership IDs from Bungie GetLinkedProfiles profiles and profilesWithErrors', () => {
    const ids = extractLinkedMembershipIds({
      Response: {
        profiles: [
          { membershipId: '111' },
          { membershipId: '222' },
        ],
        profilesWithErrors: [
          { infoCard: { membershipId: '333' } },
          { infoCard: { membershipId: '111' } },
          {},
        ],
      },
    });
    expect(ids).toEqual(['111', '222', '333']);
    expect(extractLinkedMembershipIds({})).toEqual([]);
    expect(extractLinkedMembershipIds(null)).toEqual([]);
  });
});
