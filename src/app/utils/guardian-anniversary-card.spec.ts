import { ACTIVITY_DURATION_CAP_SECONDS } from './activity-duration-seconds';
import { buildGuardianAnniversaryCard } from './guardian-anniversary-card';
import type { TimeStoryEraItem } from './time-story-eras';
import type { TyraDayRollup } from './tyra-day-rollup';

describe('buildGuardianAnniversaryCard', () => {
  it('returns null when no games or no data are loaded', () => {
    expect(buildGuardianAnniversaryCard({ title: 'Guardian', games: [] })).toBeNull();
    expect(buildGuardianAnniversaryCard({ title: 'Guardian', games: ['D2'] })).toBeNull();
  });

  it('builds a D1-only card and ignores any D2 first day', () => {
    const card = buildGuardianAnniversaryCard({
      title: 'Veteran',
      games: ['D1'],
      firstDays: [
        { game: 'D1', period: '2014-09-09T18:00:00Z', activityName: 'A Guardian Rises' },
        { game: 'D2', period: '2017-09-06T12:00:00Z', activityName: 'Homecoming' },
      ],
      totalActivities: 1200,
      timeInActivitiesSeconds: 360000,
      timeZone: 'UTC',
    })!;

    expect(card.games).toEqual(['D1']);
    expect(card.firstDays.length).toBe(1);
    expect(card.firstDays[0].game).toBe('D1');
    expect(card.firstDays[0].dateLabel).toBe('Sep 9, 2014');
    expect(card.firstDays[0].activityName).toBe('A Guardian Rises');
    expect(card.totalActivities).toBe(1200);
    expect(card.timeInActivitiesLabel).toBe('100h 00m');
    expect(card.timeInActivitiesAtLeast).toBeFalse();
  });

  it('builds a D2-only card and omits absent optional fields cleanly', () => {
    const card = buildGuardianAnniversaryCard({
      title: 'NewLight#1234',
      games: ['D2'],
      firstDays: [{ game: 'D2', period: '2023-02-28T17:00:00Z', activityName: 'First Contact' }],
      totalActivities: 45,
      timeInActivitiesSeconds: 18000,
      timeZone: 'UTC',
    })!;

    expect(card.games).toEqual(['D2']);
    expect(card.firstDays.length).toBe(1);
    expect(card.firstDays[0].game).toBe('D2');
    expect(card.biggestDay).toBeNull();
    expect(card.topEra).toBeNull();
    expect(card.topPartner).toBeNull();
    expect(card.earliestRaidDungeonFirst).toBeNull();
  });

  it('keeps D1 and D2 start dates separate, ordered D1 then D2', () => {
    const card = buildGuardianAnniversaryCard({
      title: 'Splashbear#1078',
      games: ['D2', 'D1'],
      firstDays: [
        { game: 'D2', period: '2017-09-06T12:00:00Z', activityName: 'Homecoming' },
        { game: 'D1', period: '2014-09-10T12:00:00Z', activityName: 'Restoration' },
        { game: 'D1', period: '2014-09-09T12:00:00Z', activityName: 'A Guardian Rises' },
      ],
      timeZone: 'UTC',
    })!;

    expect(card.games).toEqual(['D1', 'D2']);
    expect(card.firstDays.map(f => `${f.game}:${f.dateLabel}:${f.activityName}`)).toEqual([
      'D1:Sep 9, 2014:A Guardian Rises',
      'D2:Sep 6, 2017:Homecoming',
    ]);
  });

  it('propagates atLeast when timeInActivitiesAtLeast is true or any duration is 32,767 s', () => {
    const viaFlag = buildGuardianAnniversaryCard({
      title: 'A',
      games: ['D2'],
      timeInActivitiesSeconds: 36367,
      timeInActivitiesAtLeast: true,
    })!;
    expect(viaFlag.timeInActivitiesAtLeast).toBeTrue();
    expect(viaFlag.timeInActivitiesLabel).toBe('at least 10h 06m');

    const viaDuration = buildGuardianAnniversaryCard({
      title: 'B',
      games: ['D2'],
      timeInActivitiesSeconds: 36367,
      activityDurationsSeconds: [3600, ACTIVITY_DURATION_CAP_SECONDS],
    })!;
    expect(viaDuration.timeInActivitiesAtLeast).toBeTrue();
    expect(viaDuration.timeInActivitiesLabel).toBe('at least 10h 06m');

    const uncapped = buildGuardianAnniversaryCard({
      title: 'C',
      games: ['D2'],
      timeInActivitiesSeconds: 36366,
      activityDurationsSeconds: [3600, 32766],
    })!;
    expect(uncapped.timeInActivitiesAtLeast).toBeFalse();
    expect(uncapped.timeInActivitiesLabel).toBe('10h 06m');
  });

  it('computes biggest single day across D1+D2, earliest raid/dungeon first, top era, and top partner', () => {
    const dayRollup: TyraDayRollup = {
      D1: {
        game: 'D1',
        daySeconds: { '2017-09-06': 3600, '2015-09-18': 18000 },
        longestStreak: null,
        busiestMonth: null,
        longestGap: null,
      },
      D2: {
        game: 'D2',
        daySeconds: { '2017-09-06': 21600, '2024-06-04': 14400 },
        longestStreak: null,
        busiestMonth: null,
        longestGap: null,
      },
    };
    const eras: TimeStoryEraItem[] = [
      {
        game: 'D2',
        eraName: 'Season of the Deep',
        eraStart: { year: 2023, month: 5, day: 23, name: 'Season of the Deep' },
        activityHash: '1',
        activityName: 'Ghosts of the Deep',
        seconds: 72000,
        games: 20,
        hoursLabel: 'at least 20h',
        label: 'Season of the Deep · Ghosts of the Deep · at least 20h',
        atLeast: true,
      },
      {
        game: 'D1',
        eraName: 'The Taken King',
        eraStart: { year: 2015, month: 9, day: 15, name: 'The Taken King' },
        activityHash: '2',
        activityName: "King's Fall",
        seconds: 144000,
        games: 30,
        hoursLabel: '40h',
        label: "The Taken King · King's Fall · 40h",
      },
    ];

    const card = buildGuardianAnniversaryCard({
      title: 'Splashbear#1078',
      games: ['D1', 'D2'],
      guardianFirsts: [
        { game: 'D1', type: 'story', name: 'A Guardian Rises', completionDate: '2014-09-09T12:00:00Z' },
        { game: 'D2', type: 'raid', name: 'Leviathan', completionDate: '2017-09-14T20:00:00Z' },
        { game: 'D1', type: 'raid', name: 'Vault of Glass', completionDate: '2014-09-20T20:00:00Z' },
      ],
      dayRollup,
      eras,
      partners: [
        { displayName: 'Alice', activitiesTogether: 120, timeTogetherSeconds: 360000 },
        { displayName: 'Bob', activitiesTogether: 250, timeTogetherSeconds: 720000 },
      ],
      timeZone: 'UTC',
    })!;

    expect(card.biggestDay?.ymd).toBe('2017-09-06');
    expect(card.biggestDay?.seconds).toBe(25200);
    expect(card.biggestDay?.durationLabel).toBe('7h 00m');
    expect(card.biggestDay?.game).toBe('both');

    expect(card.guardianFirstsCount).toBe(3);
    expect(card.earliestRaidDungeonFirst?.name).toBe('Vault of Glass');
    expect(card.earliestRaidDungeonFirst?.dateLabel).toBe('Sep 20, 2014');

    expect(card.topEra?.eraName).toBe('The Taken King');
    expect(card.topEra?.hoursLabel).toBe('40h');

    expect(card.topPartner?.displayName).toBe('Bob');
    expect(card.topPartner?.activitiesTogether).toBe(250);
    expect(card.topPartner?.timeTogetherLabel).toBe('200h 00m');
  });
});
