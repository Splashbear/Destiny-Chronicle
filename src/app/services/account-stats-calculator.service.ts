import { Injectable } from '@angular/core';
import { ActivityDbService } from './activity-db.service';
import { ActivityHistory } from '../models/activity-history.model';
import { PlayerSearchDisplay } from '../models/player-search-display.model';
import { PlatformStats } from '../models/platform-stats.model';
import { getCharacterId } from '../utils/character-profile';
import {
  aggregatePerTypeFromActivities,
  rollupPlatformStats,
  sumPlaytimeSecondsFromCharacters,
  type PerTypeStats,
} from '../utils/account-stats-rollup';
import { aggregateGuardianFirstsFromLists } from '../utils/guardian-firsts-dedupe';
import {
  collectPlayerFirstCompletionsDetailed,
  selectGuardianFirstsForRefresh,
} from '../utils/collect-guardian-firsts';
import { ActivityFirstCompletion } from '../models/guardian-firsts.model';
import { canonicalAccountKey } from '../utils/account-key';
import { loadedCharacterIds } from '../utils/loaded-character-ids';
import {
  filterStoredActivitiesByCharacterIds,
  sumStoredActivityTime,
} from '../utils/sum-stored-activity-time';
import { activityDurationSeconds } from '../utils/activity-duration-seconds';
import { accountSummaryTimeIssue } from '../utils/account-summary-invariants';

export interface AccountStatsSnapshot {
  /**
   * Primary display seconds for activity time (same as totalActivityTime when loaded).
   * Never Bungie profile minutes.
   */
  totalTime: number;
  /** Sum of IndexedDB activity durations (deduped, social excluded). */
  totalActivityTime: number;
  /**
   * True when totalActivityTime is a lower bound (includes uint16-capped rows).
   * UI shows "at least" before the formatted duration.
   */
  totalActivityTimeAtLeast: boolean;
  /**
   * False when stored history is empty / not synced — UI shows "not loaded",
   * never Bungie minutes under "Time in activities".
   */
  totalActivityTimeLoaded: boolean;
  /** Bungie character minutesPlayedTotal (seconds) — includes orbit/Tower/social. */
  bungieTotalTime: number;
  totalActivityCount: number;
  totalSeals: number;
  /** Stored IndexedDB activity counts/durations by type (active chars, deduped, social excluded); sums to totalActivityTime. Empty until loaded. */
  perType: PerTypeStats;
}

/**
 * Host callbacks for Account Summary + Guardian Firsts refresh.
 * PlayerSearchComponent implements this; IDB / UI writes stay on the host.
 */
export interface AccountStatsCalculatorHost {
  beginStatsToken(): number;
  getCurrentStatsToken(): number;
  getSelectedPlayers(): PlayerSearchDisplay[];
  getPlayerKey(player: PlayerSearchDisplay): string;
  isD1Player(player: PlayerSearchDisplay): boolean;
  getCharactersByKey(): { [key: string]: any[] | undefined };
  getActivitiesByKey(): { [key: string]: ActivityHistory[] | undefined };
  getAggregatedTitles(): any[] | null | undefined;
  /** Earned titles count — Account Summary matches Titles tab. */
  getUnlockedTitlesCount(): number;
  getActivityType(referenceId: any, mode: any, isD1?: boolean): string;
  getActivityDurationSeconds(act: ActivityHistory): number;
  getClassName(classType: number): string;
  getGuardianFirstsMap(): { [key: string]: ActivityFirstCompletion[] };
  setGuardianFirstsMapEntry(key: string, firsts: ActivityFirstCompletion[]): void;
  deleteGuardianFirstsMapKey(key: string): void;
  setAggregateGuardianFirsts(firsts: ActivityFirstCompletion[]): void;
  setGuardianFirsts(firsts: ActivityFirstCompletion[]): void;
  setLoadingAccountStats(loading: boolean): void;
  setLoadingGuardianFirsts(loading: boolean): void;
  setPerPlatformStats(stats: PlatformStats[]): void;
  setAccountStats(stats: AccountStatsSnapshot): void;
  syncActivityStore(): void;
  detectChanges(): void;
  checkAndShowAnniversaryBanner(): void;
  /**
   * True once this account's activity history sync finished successfully (status
   * complete, or idle recalculation with no in-progress load). Never true for error.
   */
  isAccountActivitySyncComplete(player: PlayerSearchDisplay): boolean;
  /** True when account loading status is terminal error — UI shows Incomplete — retry. */
  isAccountActivitySyncFailed(player: PlayerSearchDisplay): boolean;
}

/**
 * Account Summary totals + Guardian Firsts refresh (CODE_CLEANUP_SPEC).
 * "Time in activities" = IndexedDB durations per membershipId+game (deduped, no social).
 */
@Injectable({ providedIn: 'root' })
export class AccountStatsCalculatorService {
  constructor(private activityDb: ActivityDbService) {}

  async calculateAccountStats(host: AccountStatsCalculatorHost): Promise<void> {
    await this.publishAccountStats(host);
    host.setLoadingGuardianFirsts(true);
    try {
      await this.refreshGuardianFirsts(host);
      host.detectChanges();
    } catch (error) {
      console.error('[GuardianFirsts][ERROR] Error in calculateAccountStats:', error);
    } finally {
      host.setLoadingGuardianFirsts(false);
      console.log('[🎯 CALLING] checkAndShowAnniversaryBanner from calculateAccountStats');
      host.checkAndShowAnniversaryBanner();
      host.detectChanges();
    }
  }

  /** Serializes publishes so an older pass cannot finish after a newer one and overwrite it. */
  private publishTail: Promise<void> = Promise.resolve();

  /** IndexedDB account totals only. Does not wait on Guardian Firsts PGCR checks. */
  async publishAccountStats(host: AccountStatsCalculatorHost): Promise<void> {
    const run = this.publishTail.then(() => this.writeAccountStats(host));
    this.publishTail = run.then(() => undefined, () => undefined);
    return run;
  }

  private async writeAccountStats(host: AccountStatsCalculatorHost): Promise<void> {
    let charactersPending = false;
    const token = host.beginStatsToken();
    host.setLoadingAccountStats(true);
    host.syncActivityStore();

    try {
      // Browse-ready waits on these totals; firsts verification can take minutes on a cold cache.
      const bungieTotalTime = sumPlaytimeSecondsFromCharacters(
        host.getSelectedPlayers(),
        host.getCharactersByKey(),
        p => host.getPlayerKey(p)
      );

      const activityCountByKey = new Map<string, number>();
      const activityTimeByKey = new Map<
        string,
        { seconds: number; atLeast: boolean; loaded: boolean; incomplete: boolean }
      >();
      const loadedStoredByKey: { [key: string]: ActivityHistory[] } = {};
      let totalActivities = 0;
      let totalActivityTime = 0;
      let activityTimeAtLeast = false;
      let loadedAccountCount = 0;
      let selectedAccountCount = 0;

      for (const pl of host.getSelectedPlayers()) {
        selectedAccountCount++;
        const game = pl.game as 'D1' | 'D2';
        const key = canonicalAccountKey(pl);
        const charIds = loadedCharacterIds(host.getCharactersByKey()[host.getPlayerKey(pl)]);
        // Characters not loaded: do not publish 0 or an all-character count.
        if (!charIds) {
          // Failed loads show a dash. Still-loading lists keep the card pending.
          if (!host.isAccountActivitySyncFailed(pl)) charactersPending = true;
        } else {
          // Card count: same stored rows as time-in-activities, current characters only.
          const count = await this.activityDb.countActivitiesForMembershipAndGame(
            pl.membershipId,
            game,
            charIds
          );
          activityCountByKey.set(key, count);
          totalActivities += count;
        }

        // Await chunked write/tx completion before reading — never sum a mid-write cache.
        if (typeof this.activityDb.whenActivityWritesIdle === 'function') {
          await this.activityDb.whenActivityWritesIdle(pl.membershipId, game);
        }

        // Game-aware IDB read — D1 and D2 never mix. Current characters only.
        const acts = await this.activityDb.getActivitiesForMembershipAndGame(
          pl.membershipId,
          game
        );
        const forChars = charIds ? filterStoredActivitiesByCharacterIds(acts, charIds) : [];
        // Loaded only after this account's sync finished writing to IDB (await write/tx,
        // not fetch). Mid-sync / mid-chunk / error must not flip timeInActivitiesLoaded.
        const syncComplete = host.isAccountActivitySyncComplete(pl);
        const syncFailed = host.isAccountActivitySyncFailed(pl);
        const writesIdle = !this.activityDb.hasActivityWritesInFlight(pl.membershipId, game);
        const loaded = forChars.length > 0 && syncComplete && writesIdle && !syncFailed;
        const sum = sumStoredActivityTime(forChars);
        activityTimeByKey.set(key, {
          seconds: loaded ? sum.seconds : 0,
          atLeast: loaded ? sum.atLeast : false,
          loaded,
          incomplete: syncFailed,
        });
        if (loaded) {
          loadedAccountCount++;
          totalActivityTime += sum.seconds;
          if (sum.atLeast) activityTimeAtLeast = true;
          loadedStoredByKey[key] = forChars as unknown as ActivityHistory[];
        }
      }

      // Career total settles only when every selected account is loaded and not incomplete.
      // A partial sum must not become the dossier Active time.
      const allActivityTimeLoaded =
        selectedAccountCount > 0 && loadedAccountCount === selectedAccountCount;

      // Per-type counts/times come strictly from stored, loaded, active-character IDB rows
      // (never the in-memory UI cache or Bungie profile minutes). Empty until loaded.
      const { perType } = aggregatePerTypeFromActivities(
        loadedStoredByKey,
        (ref, mode, accountKey) => host.getActivityType(ref, mode, accountKey?.startsWith('D1|') === true),
        act => activityDurationSeconds(act)
      );

      const displayActivityTime = allActivityTimeLoaded ? totalActivityTime : 0;

      // Count can already be non-zero while seconds stay 0 until every account's
      // IndexedDB sum is loaded. That mid-load gap is not a time regression.
      const issue = allActivityTimeLoaded
        ? accountSummaryTimeIssue({
            activityCount: totalActivities,
            timeInActivitiesSeconds: displayActivityTime,
            timeInGameSeconds: bungieTotalTime,
          })
        : null;
      if (issue) {
        console.warn('[AccountSummary]', issue);
      }

      const totalSeals =
        host.getAggregatedTitles() && host.getAggregatedTitles()!.length > 0
          ? host.getUnlockedTitlesCount()
          : 0;

      const platformStats = rollupPlatformStats({
        players: host.getSelectedPlayers(),
        charactersByKey: host.getCharactersByKey(),
        aggregatedTitles: host.getAggregatedTitles(),
        activityCountByKey,
        activityTimeByKey,
        getPlayerKey: p => host.getPlayerKey(p),
        getClassName: ct => host.getClassName(ct),
      });

      for (const plat of platformStats) {
        const actSecs = Number(plat.timeInActivitiesSeconds) || 0;
        const bungieSecs = Number(plat.totalTime) || 0;
        const platIssue = accountSummaryTimeIssue({
          activityCount: Number(plat.totalActivities) || 0,
          timeInActivitiesSeconds: actSecs,
          timeInGameSeconds: bungieSecs,
        });
        // Per-account time is published as 0 until timeInActivitiesLoaded.
        if (plat.timeInActivitiesLoaded === true && platIssue) {
          console.warn('[AccountSummary]', plat.accountKey, platIssue);
        }
        // Soft check only — hard gate lives in accuracy e2e / unit tests.
        if (bungieSecs > 0 && actSecs > bungieSecs + 3600) {
          console.warn(
            `[AccountSummary] ${plat.accountKey}: time in activities (${actSecs}s) > Bungie played (${bungieSecs}s)`
          );
        }
      }

      // A later pass owns the token. Do not let this pass publish a stale total.
      if (token !== host.getCurrentStatsToken()) {
        return;
      }

      host.setPerPlatformStats(platformStats);

      host.setAccountStats({
        totalTime: displayActivityTime,
        totalActivityTime: displayActivityTime,
        totalActivityTimeAtLeast: activityTimeAtLeast,
        totalActivityTimeLoaded: allActivityTimeLoaded,
        bungieTotalTime,
        totalActivityCount: totalActivities,
        totalSeals,
        perType: { ...perType },
      });
      // Stay in the loading state while any account's character list is still missing.
      if (!charactersPending) {
        host.setLoadingAccountStats(false);
      }
      host.syncActivityStore();
      host.detectChanges();
    } catch (error) {
      console.error('[AccountSummary][ERROR] Error in publishAccountStats:', error);
    } finally {
      if (token === host.getCurrentStatsToken()) {
        if (!charactersPending) {
          host.setLoadingAccountStats(false);
        }
        host.syncActivityStore();
      }
      host.detectChanges();
    }
  }

  private async refreshGuardianFirsts(host: AccountStatsCalculatorHost): Promise<void> {
    const selectedKeys = new Set(host.getSelectedPlayers().map(p => host.getPlayerKey(p)));
    for (const k of Object.keys(host.getGuardianFirstsMap())) {
      if (!selectedKeys.has(k)) {
        host.deleteGuardianFirstsMapKey(k);
      }
    }

    for (const player of host.getSelectedPlayers()) {
      const statsGame = host.isD1Player(player) ? 'D1' : 'D2';
      const charIds = (host.getCharactersByKey()[host.getPlayerKey(player)] || [])
        .map(getCharacterId)
        .filter((id): id is string => !!id);
      const collected = await collectPlayerFirstCompletionsDetailed(this.activityDb, {
        membershipId: player.membershipId,
        characterIds: charIds,
        game: statsGame,
        requireCompleted: true,
      });
      const key = host.getPlayerKey(player);
      const previous = host.getGuardianFirstsMap()[key];
      const chosen = selectGuardianFirstsForRefresh(previous, collected.firstCompletions, collected.incomplete);
      if (chosen.incomplete) {
        console.warn(
          `[Firsts] Incomplete refresh for ${key} (${collected.unverifiedCount} unverified PGCRs); ` +
            (chosen.preserved ? 'preserving previous verified list' : 'keeping unverified list')
        );
      }
      host.setGuardianFirstsMapEntry(key, chosen.firsts);
    }

    const aggregate = aggregateGuardianFirstsFromLists(
      host.getSelectedPlayers().map(p => host.getGuardianFirstsMap()[host.getPlayerKey(p)])
    );
    host.setAggregateGuardianFirsts(aggregate);
    host.setGuardianFirsts(aggregate);
  }
}
