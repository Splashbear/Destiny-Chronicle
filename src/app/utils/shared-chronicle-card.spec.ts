import type { FireteamPartnerRow } from '../services/fireteam-stats.service';
import {
  buildSharedChronicleCard,
  computeOverallPartnerRank,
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
