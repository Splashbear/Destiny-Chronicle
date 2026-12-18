import {
  aggregatePerTypeFromActivities,
  countSealsForPlatform,
  rollupPlatformStats,
  sumPlaytimeSecondsFromCharacters,
} from './account-stats-rollup';
import { PlayerSearchDisplay } from '../models/player-search-display.model';
import { ActivityHistory } from '../models/activity-history.model';

describe('account-stats-rollup', () => {
  it('aggregates per-type counts and times', () => {
    const act = (typeHint: number, secs: number) =>
      ({
        activityDetails: { referenceId: typeHint, mode: typeHint },
        values: { timePlayedSeconds: { basic: { value: secs } } },
      }) as unknown as ActivityHistory;

    const { perType, capped } = aggregatePerTypeFromActivities(
      { a: [act(1, 10), act(2, 5)] },
      (ref) => (ref === 1 ? 'raid' : 'weird'),
      (a) => Number((a as any).values.timePlayedSeconds.basic.value)
    );
    expect(perType['raid']).toEqual({ count: 1, time: 10 });
    expect(perType['other']).toEqual({ count: 1, time: 5 });
    expect(capped).toBe(false);
  });

  it('sums Bungie character playtime separately from activity durations', () => {
    const players = [
      { membershipId: '1', game: 'D2', displayName: 'P', membershipType: 2, platform: 'PS' },
    ] as PlayerSearchDisplay[];
    const chars = {
      'D2|1': [{ minutesPlayedTotal: 2 }],
    };
    const total = sumPlaytimeSecondsFromCharacters(players, chars, p => `${p.game}|${p.membershipId}`);
    expect(total).toBe(120);
  });

  it('counts seals per platform holders', () => {
    expect(
      countSealsForPlatform(
        [
          { locked: false, holders: [{ displayName: 'A', platform: 'Steam' }] },
          { locked: true, holders: [{ displayName: 'A', platform: 'Steam' }] },
        ],
        'A',
        'Steam'
      )
    ).toBe(1);
  });

  it('rollups platform stats and filters empty rows', () => {
    const players = [
      {
        membershipId: '1',
        game: 'D2',
        displayName: 'Splash',
        membershipType: 3,
        platform: 'Steam',
      },
    ] as PlayerSearchDisplay[];
    const counts = new Map([['D2|3|1', 3]]);
    const rows = rollupPlatformStats({
      players,
      charactersByKey: {
        'D2|1': [
          {
            minutesPlayedTotal: 1,
            dateLastPlayed: '2024-01-02',
            emblemPath: '/e.png',
            emblemBackgroundPath: '/bg.png',
            classType: 1,
            light: 100,
          },
        ],
      },
      aggregatedTitles: [],
      activityCountByKey: counts,
      getPlayerKey: p => `${p.game}|${p.membershipId}`,
      getClassName: () => 'Hunter',
    });
    expect(rows.length).toBe(1);
    expect(rows[0].accountKey).toBe('D2|3|1');
    expect(rows[0].totalActivities).toBe(3);
    expect(rows[0].emblemIcon).toBe('/e.png');
    expect(rows[0].className).toBe('Hunter');
  });

  it('dedupes duplicate instanceId rows within each account key (same and cross-character) while keeping D1 and D2 separate', () => {
    const act = (instanceId: string, characterId: string, mode: number, secs: number) =>
      ({
        characterId,
        activityDetails: { instanceId, referenceId: mode, mode },
        values: { timePlayedSeconds: { basic: { value: secs } } },
      }) as unknown as ActivityHistory;

    const { perType } = aggregatePerTypeFromActivities(
      {
        // Shared membershipId 4611: D1 has same-char dup ('100') and cross-char dup ('200')
        'D1|1|4611': [
          act('100', 'char-a', 4, 600),
          act('100', 'char-a', 4, 600),
          act('200', 'char-a', 4, 900),
          act('200', 'char-b', 4, 900),
        ],
        // D2 on same membershipId 4611 also has instanceId '100' — must NOT collide with D1
        'D2|1|4611': [
          act('100', 'char-c', 4, 1200),
          act('100', 'char-d', 4, 1200),
        ],
      },
      () => 'raid',
      (a) => Number((a as any).values.timePlayedSeconds.basic.value)
    );
    expect(perType['raid']).toEqual({ count: 3, time: 600 + 900 + 1200 });
  });
});
