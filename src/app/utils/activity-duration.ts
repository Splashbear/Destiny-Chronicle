import { ActivityHistory } from '../models/activity-history.model';
import {
  ACTIVITY_DURATION_CAP_SECONDS,
  activityDurationSeconds,
  isDurationCappedSeconds,
} from './activity-duration-seconds';

export { ACTIVITY_DURATION_CAP_SECONDS, isDurationCappedSeconds };

/**
 * Duration in seconds for an activity row (D1/D2 value shapes).
 * Caps at 24h; returns 0 when missing/invalid.
 * Delegates to the shared Account Summary helper so both paths agree.
 */
export function getActivityDurationSeconds(activity: ActivityHistory | { values?: any }): number {
  return activityDurationSeconds(activity);
}

/** True when this row's resolved duration is the uint16 cap. */
export function isActivityDurationCappedRow(activity: ActivityHistory | { values?: any }): boolean {
  return isDurationCappedSeconds(getActivityDurationSeconds(activity));
}
