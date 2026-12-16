import {
  ACTIVITY_DURATION_CAP_SECONDS,
  activityDurationSeconds,
  isActivityDurationCapped,
  isDurationCappedSeconds,
  sumActivityDurationSeconds,
  sumActivityDurationSecondsDetailed,
} from './activity-duration-seconds';

describe('activityDurationSeconds', () => {
  it('reads D2 timePlayedSeconds.basic.value', () => {
    expect(
      activityDurationSeconds({
        values: { timePlayedSeconds: { basic: { value: 900 } } },
      })
    ).toBe(900);
  });

  it('reads D1 activityDurationSeconds', () => {
    expect(
      activityDurationSeconds({
        values: { activityDurationSeconds: { basic: { value: 480 } } },
      })
    ).toBe(480);
  });

  it('sums a list (Account Summary time-in-activities path)', () => {
    const rows = [
      { values: { timePlayedSeconds: { basic: { value: 100 } } } },
      { values: { timePlayedSeconds: { basic: { value: 200 } } } },
      { values: {} },
    ];
    expect(sumActivityDurationSeconds(rows)).toBe(300);
  });

  it('empty list is 0 — UI must not treat that as success when count > 0', () => {
    expect(sumActivityDurationSeconds([])).toBe(0);
  });

  it('marks uint16 cap rows and detailed sums', () => {
    expect(isDurationCappedSeconds(ACTIVITY_DURATION_CAP_SECONDS)).toBe(true);
    expect(isDurationCappedSeconds(ACTIVITY_DURATION_CAP_SECONDS - 1)).toBe(false);
    const cappedRow = {
      values: { timePlayedSeconds: { basic: { value: ACTIVITY_DURATION_CAP_SECONDS } } },
    };
    expect(isActivityDurationCapped(cappedRow)).toBe(true);
    const detailed = sumActivityDurationSecondsDetailed([
      { values: { timePlayedSeconds: { basic: { value: 100 } } } },
      cappedRow,
    ]);
    expect(detailed.seconds).toBe(100 + ACTIVITY_DURATION_CAP_SECONDS);
    expect(detailed.capped).toBe(true);
    expect(
      sumActivityDurationSecondsDetailed([
        { values: { timePlayedSeconds: { basic: { value: 100 } } } },
      ]).capped
    ).toBe(false);
  });
});
