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
import { dedupeByInstanceId, isD2SocialSpace, isSocialActivity } from './activity-history-filters';
import { isHollowD1ArchiveStub } from './hollow-d1-archive-stub';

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
  const game = row?.game;
  const mode = modeOf(row);
  const ref = referenceIdOf(row);
  const activityType =
    row?.activityDetails?.activityTypeHash ??
    row?.activityTypeHash ??
    row?.activityType ??
    null;
  if (game === 'D1') {
    return isSocialActivity(mode, null, ref);
  }
  if (game === 'D2') {
    return isD2SocialSpace(mode, {
      directActivityModeType: row?.activityDetails?.directActivityModeType ?? row?.directActivityModeType,
      activityModeTypes: row?.activityDetails?.activityModeTypes ?? row?.activityModeTypes,
      activityTypeHash: activityType,
      activityType: row?.activityType ?? row?.activityDetails?.activityType,
      isSocial: row?.isSocial,
    }, activityType, ref);
  }
  // Game missing: keep the D1 hash/mode check and the D2 Social-type check separate.
  return isSocialActivity(mode, null, ref) || isD2SocialSpace(mode, null, activityType, ref);
}

/**
 * Keep only rows whose characterId is in the account's current character set.
 * Deleted / transferred characters' history is excluded from Time in activities.
 */
export function filterStoredActivitiesByCharacterIds(
  activities: readonly any[],
  characterIds: readonly string[]
): any[] {
  const allowed = new Set(
    characterIds.map((id) => String(id)).filter((id) => !!id && id !== 'undefined')
  );
  if (allowed.size === 0) return [];
  return activities.filter((row) => allowed.has(String(row?.characterId ?? '')));
}

/**
 * Dedupe by instanceId, drop social spaces, sum durations.
 * Pure — callers pass rows already scoped to one membershipId + game
 * (and usually current characterIds via filterStoredActivitiesByCharacterIds).
 */
export function sumStoredActivityTime(activities: readonly any[]): StoredActivityTimeSum {
  const unique = dedupeByInstanceId(activities);
  const playable = unique.filter((row) => !isStoredSocialActivity(row) && !isHollowD1ArchiveStub(row));
  const { seconds, capped } = sumActivityDurationSecondsDetailed(playable);
  return {
    seconds,
    capped,
    atLeast: capped,
    counted: playable.length,
  };
}

export interface StoredPlayTimeSplit {
  /** Non-social activity durations. Social spaces are excluded. */
  activitySeconds: number;
  /** Tower / social durations. Not part of the activity count. */
  socialSeconds: number;
  /** Activity time plus social time. */
  totalSeconds: number;
  activityCount: number;
}

/**
 * Split stored rows into activity time and social time.
 * Callers must pass rows that still include social spaces. The activity-count
 * read filter drops those rows, so this sum cannot run on that filtered list.
 * Source: stored activity durations, not Bungie profile minutes.
 */
export function splitStoredPlayTime(activities: readonly any[]): StoredPlayTimeSplit {
  const unique = dedupeByInstanceId(activities).filter((row) => !isHollowD1ArchiveStub(row));
  const social = unique.filter((row) => isStoredSocialActivity(row));
  const playable = unique.filter((row) => !isStoredSocialActivity(row));
  const activitySeconds = sumActivityDurationSecondsDetailed(playable).seconds;
  const socialSeconds = sumActivityDurationSecondsDetailed(social).seconds;
  return {
    activitySeconds,
    socialSeconds,
    totalSeconds: activitySeconds + socialSeconds,
    activityCount: playable.length,
  };
}
