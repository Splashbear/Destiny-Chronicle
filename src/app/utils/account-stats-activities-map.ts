import { ActivityHistory } from '../models/activity-history.model';
import { PlayerSearchDisplay } from '../models/player-search-display.model';
import { canonicalAccountKey, storedActivityMatchesAccount } from './account-key';

export interface ActivityWithMembershipLike {
  membershipId?: string;
  membershipType?: number | string;
  game?: string;
}

/**
 * Build per-player activity map for StatsService.calculateAccountStats (CODE_CLEANUP_SPEC).
 */
export function buildAccountStatsActivitiesMap(
  selectedPlayers: PlayerSearchDisplay[],
  filteredActivitiesForDate: ActivityWithMembershipLike[]
): Map<string, ActivityHistory[]> {
  const activitiesMap = new Map<string, ActivityHistory[]>();
  for (const player of selectedPlayers) {
    const playerKey = canonicalAccountKey(player);
    const playerActivities = filteredActivitiesForDate.filter((activity) =>
      storedActivityMatchesAccount(activity, player)
    ) as ActivityHistory[];
    activitiesMap.set(playerKey, playerActivities);
  }
  return activitiesMap;
}
