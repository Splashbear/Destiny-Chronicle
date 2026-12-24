import { ACTIVITY_DURATION_CAP_SECONDS } from './activity-duration-seconds';
import { SOCIAL_ACTIVITY_MODE } from './activity-history-filters';
import {
  filterStoredActivitiesByCharacterIds,
  sumStoredActivityTime,
} from './sum-stored-activity-time';

function row(opts: {
  instanceId?: string;
  characterId?: string;
  mode?: number;
  referenceId?: string | number;
  seconds: number;
}) {
  return {
    instanceId: opts.instanceId,
    characterId: opts.characterId,
    activityDetails: {
      instanceId: opts.instanceId,
      mode: opts.mode ?? 4,
      referenceId: opts.referenceId ?? 1,
    },
    values: { timePlayedSeconds: { basic: { value: opts.seconds } } },
  };
}

describe('sumStoredActivityTime', () => {
  it('dedupes by instanceId before summing', () => {
    const sum = sumStoredActivityTime([
      row({ instanceId: 'a', seconds: 100 }),
      row({ instanceId: 'a', seconds: 100 }),
      row({ instanceId: 'b', seconds: 50 }),
    ]);
    expect(sum.seconds).toBe(150);
    expect(sum.counted).toBe(2);
    expect(sum.atLeast).toBe(false);
  });

  it('excludes one Xûr\'s Treasure Hoard row by activity hash', () => {
    const sum = sumStoredActivityTime([
      { ...row({ instanceId: 'raid', mode: 4, seconds: 600 }), game: 'D2' },
      {
        ...row({ instanceId: 'hoard', mode: 0, referenceId: '2565561509', seconds: 308 }),
        game: 'D2',
        activityDetails: {
          instanceId: 'hoard',
          mode: 0,
          referenceId: '2565561509',
          activityTypeHash: 951708808,
        },
      },
    ]);
    expect(sum.seconds).toBe(600);
    expect(sum.counted).toBe(1);
  });

  it('excludes social spaces (mode 40 and D1 Tower hashes)', () => {
    const sum = sumStoredActivityTime([
      row({ instanceId: 'raid', mode: 4, seconds: 600 }),
      row({ instanceId: 'tower', mode: SOCIAL_ACTIVITY_MODE, seconds: 9999 }),
      row({ instanceId: 'd1-tower', mode: 2, referenceId: '2330516073', seconds: 8888 }),
    ]);
    expect(sum.seconds).toBe(600);
    expect(sum.counted).toBe(1);
  });

  it('does not fall back when there are no playable rows', () => {
    const sum = sumStoredActivityTime([
      row({ instanceId: 'social', mode: SOCIAL_ACTIVITY_MODE, seconds: 5000 }),
    ]);
    expect(sum.seconds).toBe(0);
    expect(sum.counted).toBe(0);
    expect(sum.atLeast).toBe(false);
  });

  it('marks atLeast when any row hits the uint16 duration cap', () => {
    const sum = sumStoredActivityTime([
      row({ instanceId: 'cap', seconds: ACTIVITY_DURATION_CAP_SECONDS }),
      row({ instanceId: 'ok', seconds: 10 }),
    ]);
    expect(sum.seconds).toBe(ACTIVITY_DURATION_CAP_SECONDS + 10);
    expect(sum.atLeast).toBe(true);
    expect(sum.capped).toBe(true);
  });

  it('caller filter drops deleted-character rows before summing', () => {
    const rows = [
      row({ instanceId: 'live', characterId: 'char-a', seconds: 100 }),
      row({ instanceId: 'deleted', characterId: 'char-gone', seconds: 9999 }),
    ];
    const scoped = filterStoredActivitiesByCharacterIds(rows, ['char-a']);
    expect(scoped.map((r) => r.instanceId)).toEqual(['live']);
    expect(sumStoredActivityTime(scoped).seconds).toBe(100);
  });
});
