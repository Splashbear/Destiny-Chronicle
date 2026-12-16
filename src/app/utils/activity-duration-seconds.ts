/**
 * Duration for one stored / history activity row (seconds).
 * Shared by Account Summary and activity-db so PGCR time stays consistent.
 */

/**
 * Bungie / archive uint16 max for activity length (~9.1h).
 * A row at exactly this value is a floor, not a measured duration.
 */
export const ACTIVITY_DURATION_CAP_SECONDS = 32_767;

/** True when `seconds` is the uint16 duration ceiling. */
export function isDurationCappedSeconds(seconds: number): boolean {
  return seconds === ACTIVITY_DURATION_CAP_SECONDS;
}

export function activityDurationSeconds(activity: any): number {
  const values = activity?.values as any;
  let seconds =
    values?.timePlayedSeconds?.basic?.value ??
    values?.secondsPlayed?.basic?.value ??
    values?.activityDurationSeconds?.basic?.value;
  if (typeof values?.secondsPlayed === 'number') seconds = values.secondsPlayed;
  if (typeof values?.timePlayedSeconds === 'number') seconds = values.timePlayedSeconds;
  if (typeof values?.activityDurationSeconds === 'number') {
    seconds = values.activityDurationSeconds;
  }
  if (typeof activity?.secondsPlayed === 'number') seconds = activity.secondsPlayed;
  if (typeof activity?.timePlayedSeconds === 'number') seconds = activity.timePlayedSeconds;

  if (typeof seconds !== 'number' || isNaN(seconds) || seconds < 0) return 0;
  if (seconds > 86400) return 86400;
  return seconds;
}

/** True when this row's resolved duration is the uint16 cap. */
export function isActivityDurationCapped(activity: any): boolean {
  return isDurationCappedSeconds(activityDurationSeconds(activity));
}

export interface ActivityDurationSum {
  seconds: number;
  /** True if any row contributed the uint16 cap (total is a lower bound). */
  capped: boolean;
}

/** Sum durations and whether any row hit the uint16 cap. */
export function sumActivityDurationSecondsDetailed(
  activities: readonly any[]
): ActivityDurationSum {
  let sum = 0;
  let capped = false;
  for (const activity of activities) {
    const seconds = activityDurationSeconds(activity);
    if (isDurationCappedSeconds(seconds)) capped = true;
    sum += seconds;
  }
  return { seconds: sum, capped };
}

/** Sum durations for a list of stored activities. */
export function sumActivityDurationSeconds(activities: readonly any[]): number {
  return sumActivityDurationSecondsDetailed(activities).seconds;
}
