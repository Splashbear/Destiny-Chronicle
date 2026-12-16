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
  totalActivities: number;
  totalSeals: number;
  game: 'D1' | 'D2';
  emblemBackground?: string;
  emblemIcon?: string;
  displayName?: string;
  className?: string;
  lightLevel?: number;
}
