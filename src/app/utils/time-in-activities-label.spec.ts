import { timeInActivitiesDisplayLabel } from './time-in-activities-label';

describe('timeInActivitiesDisplayLabel', () => {
  const formatSeconds = (s: number, opts?: { atLeast?: boolean }) =>
    opts?.atLeast ? `at least ${s}s` : `${s}s`;

  it('shows Incomplete — retry when sync failed (not a final number)', () => {
    expect(
      timeInActivitiesDisplayLabel({
        incomplete: true,
        loaded: false,
        seconds: 999,
        formatSeconds,
      })
    ).toBe('Incomplete — retry');
  });

  it('shows not loaded when idle empty (not incomplete)', () => {
    expect(
      timeInActivitiesDisplayLabel({
        incomplete: false,
        loaded: false,
        formatSeconds,
      })
    ).toBe('not loaded');
  });

  it('formats seconds when loaded', () => {
    expect(
      timeInActivitiesDisplayLabel({
        loaded: true,
        seconds: 120,
        atLeast: true,
        formatSeconds,
      })
    ).toBe('at least 120s');
  });

  it('shows em dash while pending', () => {
    expect(
      timeInActivitiesDisplayLabel({
        pending: true,
        incomplete: true,
        formatSeconds,
      })
    ).toBe('—');
  });
});
