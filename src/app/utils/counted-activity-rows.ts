/**
 * Shared counted-activity filter.
 *
 * Source: IndexedDB rows for one membership + game.
 * Drops D1/D2 social spaces and hollow D1 archive stubs, then optionally
 * keeps current characters only. Card totals, accuracy instance IDs, and
 * time-in-activities all use this set.
 */
import { dedupeByInstanceId } from './activity-history-filters';
import { isHollowD1ArchiveStub } from './hollow-d1-archive-stub';
import {
  filterStoredActivitiesByCharacterIds,
  isStoredSocialActivity,
} from './sum-stored-activity-time';

export { isHollowD1ArchiveStub };

/** True when a stored row must not count as an activity. */
export function isExcludedCountedActivity(row: any): boolean {
  return isStoredSocialActivity(row) || isHollowD1ArchiveStub(row);
}

/**
 * Counted rows: drop social spaces and hollow D1 archive stubs, optionally
 * keep current characters, then dedupe by instanceId.
 */
export function countedActivityRows(
  rows: readonly any[],
  currentCharacterIds?: readonly string[]
): any[] {
  const scoped =
    currentCharacterIds == null
      ? [...rows]
      : filterStoredActivitiesByCharacterIds(rows, currentCharacterIds);
  return dedupeByInstanceId(scoped.filter((row) => !isExcludedCountedActivity(row)));
}

/**
 * Card / probe count. `null` means the character list is not loaded:
 * return null instead of 0 or the all-character total.
 */
export function countedActivityCount(
  rows: readonly any[],
  currentCharacterIds: readonly string[] | null
): number | null {
  if (currentCharacterIds == null) return null;
  return countedActivityRows(rows, currentCharacterIds).length;
}
