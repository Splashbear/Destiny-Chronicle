/** Aggregated statistics per platform account card (Account Summary). */
export interface PlatformStats {
  accountKey: string;
  platform: string;
  /** Bungie character minutesPlayed (seconds) — includes orbit/Tower/social. */
  totalTime: number;
  /**
   * IndexedDB activity durations for this membershipId+game (deduped, social excluded).
   * Source for Account Summary "Time in activities" rollup — never profile minutes.
   */
  timeInActivitiesSeconds?: number;
  /** True when timeInActivitiesSeconds includes a uint16-capped row. */
  timeInActivitiesAtLeast?: boolean;
  /**
   * False when this account has no stored rows for current characters —
   * UI shows "not loaded", never 0h.
   */
  timeInActivitiesLoaded?: boolean;
  /**
   * True when account sync ended in error — UI shows "Incomplete — retry"
   * (not a final number; same error styling as not-loaded).
   */
  timeInActivitiesIncomplete?: boolean;
  totalActivities: number;
  /**
   * False when the character list is not loaded, so totalActivities is not a
   * real count. The card shows a dash instead of 0.
   */
  activityCountLoaded?: boolean;
  totalSeals: number;
  game: 'D1' | 'D2';
  emblemBackground?: string;
  emblemIcon?: string;
  displayName?: string;
  className?: string;
  lightLevel?: number;
}
