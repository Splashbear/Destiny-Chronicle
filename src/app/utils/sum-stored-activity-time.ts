/**
 * Account Summary "Time in activities" — sum stored history rows only.
 * Never falls back to Bungie profile minutesPlayed.
 *
 * Source: IndexedDB activity rows for one membershipId + game.
 * Rules: dedupe by instanceId, exclude social / Tower hubs, carry uint16-cap flag.
 */
import {
  sumActivityDurationSecondsDetailed,
  type ActivityDurationSum,
} from './activity-duration-seconds';
import { dedupeByInstanceId, isSocialActivity } from './activity-history-filters';

export interface StoredActivityTimeSum extends ActivityDurationSum {
  /** Rows counted after dedupe + social exclude. */
  counted: number;
  /** True when at least one uint16-capped row contributed (show "at least"). */
  atLeast: boolean;
}

function modeOf(row: any): number | null | undefined {
  return row?.activityDetails?.mode ?? row?.mode;
}

function referenceIdOf(row: any): string | number | null {
  const raw =
    row?.activityDetails?.referenceId ??
    row?.activityDetails?.activityHash ??
    row?.referenceId ??
    row?.activityHash ??
    null;
  return raw == null || raw === '' ? null : raw;
}

/** True when this stored / history row is a social space (Tower, Farm, etc.). */
export function isStoredSocialActivity(row: any): boolean {
  return isSocialActivity(modeOf(row), null, referenceIdOf(row));
}

/**
 * Dedupe by instanceId, drop social spaces, sum durations.
 * Pure — callers pass rows already scoped to one membershipId + game.
 */
export function sumStoredActivityTime(activities: readonly any[]): StoredActivityTimeSum {
  const unique = dedupeByInstanceId(activities);
  const playable = unique.filter((row) => !isStoredSocialActivity(row));
  const { seconds, capped } = sumActivityDurationSecondsDetailed(playable);
  return {
    seconds,
    capped,
    atLeast: capped,
    counted: playable.length,
  };
}
