import { buildDossierHeaderStats, scopedPlatformStats } from '../../utils/dossier-header-stats';
import { countUniqueSealsForAccounts } from '../../utils/account-stats-rollup';
/** Anniversary / loading / archive UI helpers (CODE_CLEANUP_SPEC). */

import { ActivatedRoute, Router } from '@angular/router';
import { Location } from '@angular/common';
import { BungieApiService, PlayerSearchResult } from '../../core/data/bungie-api.service';
import { ActivityStore } from '../../core/state/activity.store';
import { ProfileStore } from '../../core/state/profile.store';
import { PgcrApiService, PlayerActivitiesCoverage } from '../../core/data/archive-api.service';
import { SiteAnalyticsService } from '../../services/site-analytics.service';
import { StatsService } from '../../services/stats.service';
import { TitleService } from '../../services/title.service';
import { TimeStoryService } from '../../services/time-story.service';
import { PGCRCacheService } from '../../services/pgcr-cache.service';
import { ArchiveExportFlowService } from '../../services/archive-export-flow.service';
import { ArchiveService } from '../../services/archive.service';
import { ArchiveRuntimeService } from '../../services/archive-runtime.service';
import { ModalPlayerLoadService } from '../../services/modal-player-load.service';
import { ExportShareFlowService } from '../../services/export-share-flow.service';
import { PlayerSearchTabChangeService, type PlayerSearchTab } from '../../services/player-search-tab-change.service';
import { TitlesTabLoadService } from '../../services/titles-tab-load.service';
import { CachedActivityHydrateService } from '../../services/cached-activity-hydrate.service';
import { FavoritesLoadService } from '../../services/favorites-load.service';
import { ScrollDepthBeaconService } from '../../services/scroll-depth-beacon.service';
import { TyraNarratorService } from '../../services/tyra-narrator.service';
import { AccountLoadingStatus } from '../../models/account-loading-status.model';
import { ActivityFirstCompletion } from '../../models/guardian-firsts.model';
import { FavoriteAccount, StoredActivity } from '../../services/activity-db.service';
import { ActivityWithMembership } from '../../models/activity-with-membership.model';
import { ActivityHistory } from '../../models/activity-history.model';
import type { PlayerSearchBundle } from '../../utils/player-search-results';
import type { UrlPlayerPayload } from '../../services/favorites-load.service';
import type { UnifiedBreakdownSource } from '../../utils/unified-breakdown-year';
import type { PlayedWithInstanceRoster } from '../../core/data/archive-api.service';
import type { FireteamPartnerRow } from '../../services/fireteam-stats.service';
import type { AnniversaryFirst } from '../anniversary-celebration-banner/anniversary-celebration-banner.component';
import type { HeatmapCharacterLookup } from '../../utils/heatmap-filters';
import type { PlayedWithAccountChoice } from '../../utils/played-with-accounts';
import type { TyraInsightTap } from '../../utils/tyra-insights';
import {
  loadDismissedAnniversaryIds,
  saveDismissedAnniversaryIds,
} from '../../utils/anniversary-dismiss-storage';
import { anniversaryBannerPrecheck } from '../../utils/anniversary-banner-check';
import { computeAnniversariesForSelectedDate as computeAnniversariesForDate } from '../../utils/compute-anniversaries-for-date';
import { buildComputeAnniversariesDeps } from '../../utils/compute-anniversaries-deps';
import { collectDisplayedRaidDungeonFirstsForPlayers } from '../../utils/collect-player-variant-groups';
import { collectDisplayedRaidDungeonFirsts } from '../../utils/displayed-raid-dungeon-firsts';
import { dedupeFirstCompletionsEarliest } from '../../utils/guardian-firsts-dedupe';
import type { AnniversaryPlatformScope } from '../../utils/anniversary-banner-rows';
import type { FirstsVariantGroup } from '../../utils/firsts-variant-grouping';
import { anniversaryCardFlavor } from '../../utils/anniversary-share-flavor';
import { anniversaryMatchesActivity, anniversaryPlatformKindLabel } from '../../utils/anniversary-first-label';
import { formatSelectedDateLabel as formatDateLabel } from '../../utils/format-selected-date-label';
import { sumTotalTimeForSelectedDate } from '../../utils/total-time-for-date';
import {
  buildCareerCompactLine,
  dedupeTodayYearChips,
  pickTodayFeaturedMoment,
  summarizeTodayCard,
  type TodayFeaturedMoment,
} from '../../utils/today-card';
import { beginDaySwipeFromEvent, resolveDaySwipe } from '../../utils/mobile-day-swipe';
import { mobileMoreAriaSelected } from '../../utils/mobile-more-tabs';
import { buildTyraNotesContext } from '../../utils/build-tyra-notes-context';
import {
  tyraStoryActivitiesFromRecords,
  tyraStoryRaidInstanceIds,
  tyraStoryRostersFromApi,
} from '../../utils/tyra-story-sources';
import { FireteamStatsService } from '../../services/fireteam-stats.service';
import { classifyRaidRosterFromPgcr } from '../../utils/played-with-roster-filters';
import { isPostWatermarkInstance } from '../../utils/activities-fireteam-line';
import {
  isPgcrCooldownError,
  sortInstanceIdsNewestFirst,
  TYRA_POST_ARCHIVE_BUNGIE_CAP,
} from '../../utils/pgcr-fetch-policy';
import { firstValueFrom } from 'rxjs';
import {
  getCachedPlayedWithAccounts,
  getCachedHeatmapMembershipIds,
  getCachedHeatmapCharacterMeta,
} from '../../utils/heatmap-membership-cache';
import {
  d1PlayedWithAccounts,
  type PlayedWithAccountChoice as PwAccountChoice,
} from '../../utils/played-with-accounts';
import { showInstallAppHint as showInstallAppHintUtil } from '../../utils/show-install-app-hint';
import {
  buildDecryptingCaption,
  buildDecryptingSubline,
  decryptingYearHint,
} from '../../utils/decrypting-caption';
import { mergeArchiveCoverage } from '../../utils/archive-coverage';
import { getCharacterId, getCharacterMinutesPlayed } from '../../utils/character-profile';
import { applyArchiveWatermark } from '../../utils/archive-watermark';
import { buildAccountLookupPayload } from '../../utils/lookup-analytics-send';
import { isSealRecordCompleted, type TitleItem } from '../../services/title.service';
import { formatStatusDisplay as formatStatusDisplayUtil } from '../../utils/format-status-display';
import { effectiveGame, type EffectiveGame } from '../../utils/effective-game';
import { isTimeStoryGroupId, TIME_STORY_GROUP_LABELS, type TimeStoryGroupId } from '../../utils/time-story-groups';
import {
  clearTimeStoryDrilldownOnHost,
  localYearWindow,
  type TimeStoryOpenGroupHost,
} from '../../utils/time-story-drilldown';
import type { BreakdownMembershipScope } from '../../services/activity-breakdown.service';
import { addSearchChip, removeSearchChip } from '../../utils/search-chips';
import { searchModeErrorMessage } from '../../utils/search-mode-warning';
import {
  collectModalSearchPlayers,
  filterModalSelectedPlayers,
  mergeFavoritesIntoModalSearchLists,
} from '../../utils/modal-search-players';
import { buildFavoriteAccountsFromPlayers } from '../../utils/favorites-from-modal';
import { preselectDefaultModalAccounts } from '../../utils/modal-account-preselect';
import { focusTyraInsightTarget, planTyraInsightTap } from '../../utils/tyra-insight-tap';
import { formatSearchAccountMeta } from '../../utils/search-account-activity';
import { PlayerSearchDisplay } from '../../models/player-search-display.model';
import { toggleInSet } from '../../utils/selection-set';
import { buildModalPlayerLoadHost } from '../../utils/modal-player-load-host';
import { buildSharePermalinkUrl } from '../../utils/share-permalink-url';
import { showSuccessMessage as showSuccessMessageUtil } from '../../utils/success-message';
import { scheduleAfterReady } from '../../utils/schedule-after-ready';
import {
  openExternalPgcr as openExternalPgcrUtil,
  openFullPgcrInNewTab as openFullPgcrInNewTabUtil,
} from '../../utils/open-external-pgcr';
import { handleActivityImageError } from '../../utils/activity-row-style';
import {
  resetAfterClearAllActivities as resetAfterClearAllActivitiesFn,
} from './player-search-session-reset';
import {
  handleEscapeKey as handleEscapeKeyFn,
  handleEnterKey as handleEnterKeyFn,
  handleTabKey as handleTabKeyFn,
  onVisibilityChange as onVisibilityChangeFn,
  closeModalOnBackdrop as closeModalOnBackdropFn,
} from './player-search-keyboard';
import {
  trapFocusInModal,
  focusFirstElementInModal,
  clearModalFocusToSearch,
} from '../../utils/modal-focus';
import { CLEAR_CACHED_DATA_CONFIRM_MESSAGE } from '../../utils/clear-cached-data-confirm';
import { parsePlayersParam } from '../../utils/url-players-param';
import { parsePermalinkDateParam } from '../../utils/permalink-date-param';
import {
  isFavoriteAccount,
  buildFavoriteAccountFromPlayer,
} from '../../utils/favorite-account';
import { applyStopProfileLoadingFlags } from '../../utils/stop-profile-loading';
import { clampDatePickerMonthDay } from '../../utils/date-picker-month-day';
import { buildAccountStatsActivitiesMap } from '../../utils/account-stats-activities-map';
import {
  buildDisplayTitles,
  buildTitlesByLock,
} from '../../utils/title-display-list';
import {
  applySearchBundle as applySearchBundleUtil,
  resetSearchResultLists as resetSearchResultListsUtil,
} from '../../utils/player-search-bundle-apply';
import { build_asPlayerSearchTabChangeHost } from './player-search-host-adapters';
import { PlayerSearchLoadMixin } from './player-search-load-mixin';

/** IDB year rows include activityDetails; the drilldown host type only requires period and game. */
function isStoredActivityRow(activity: object): activity is StoredActivity {
  return 'activityDetails' in activity;
}

interface D2TitleRecord {
  state?: number;
}

function readD2TitleRecords(): Record<string, D2TitleRecord> | null {
  const host = window as Window & { d2TitleRecords?: Record<string, D2TitleRecord> };
  return host.d2TitleRecords ?? null;
}

type FavoriteIdentity = Pick<PlayerSearchDisplay, 'membershipId' | 'game' | 'membershipType'>;

interface ExportOptionsChoice {
  allDates?: boolean;
  includeActivities?: boolean;
  includeFirsts?: boolean;
  includeTitles?: boolean;
  includeSummary?: boolean;
  includeBreakdown?: boolean;
  showIconsInline?: boolean;
  from?: string | Date;
}

const ANNIVERSARY_BANNER_DISMISSED_KEY = 'destiny-chronicle-anniversary-dismissed';
const HIDE_GET_STARTED_KEY = 'destiny-chronicle-hide-get-started';

export abstract class PlayerSearchUiMixin extends PlayerSearchLoadMixin {
  /** Provided by the component constructor. */
  protected abstract readonly statsService: StatsService;
  protected abstract readonly router: Router;
  protected abstract readonly route: ActivatedRoute;
  protected abstract readonly pgcrApiService: PgcrApiService;
  protected abstract readonly archiveRuntime: ArchiveRuntimeService;
  protected abstract readonly activityStore: ActivityStore;
  protected abstract readonly profileStore: ProfileStore;
  protected abstract readonly scrollDepthBeacon: ScrollDepthBeaconService;
  protected abstract readonly tyra: TyraNarratorService;
  protected abstract readonly bungieService: BungieApiService;
  protected abstract readonly pgcrCacheService: PGCRCacheService;
  protected abstract readonly siteAnalytics: SiteAnalyticsService;
  protected abstract readonly archiveExportFlow: ArchiveExportFlowService;
  protected abstract readonly archiveService: ArchiveService;
  protected abstract readonly modalPlayerLoad: ModalPlayerLoadService;
  protected abstract readonly exportShareFlow: ExportShareFlowService;
  protected abstract readonly titleService: TitleService;
  protected abstract readonly timeStoryService: TimeStoryService;
  protected abstract readonly playerSearchTabChange: PlayerSearchTabChangeService;
  protected abstract readonly titlesTabLoad: TitlesTabLoadService;
  protected abstract readonly location: Location;
  protected abstract readonly cachedActivityHydrate: CachedActivityHydrateService;
  protected abstract readonly favoritesLoad: FavoritesLoadService;

  onDatePickerChange(dateInfo: { month: number; day: number }) {
    const next = clampDatePickerMonthDay(dateInfo.month, dateInfo.day);
    if (!next) return;
    this.selectedMonth = next.month;
    this.selectedDay = next.day;
    // Don't search yet — wait for Search Date (‹ › / Today still call onDateSearch).
    this.cdr.markForCheck();
  }

  protected computeAccountStatsWithService(): void {
    if (this.selectedPlayers.length === 0 || this.filteredActivitiesForDate.length === 0) {
      this.computedAccountStats = null;
      return;
    }
    const activitiesMap = buildAccountStatsActivitiesMap(
      this.selectedPlayers,
      this.filteredActivitiesForDate
    );
    this.computedAccountStats = this.statsService.calculateAccountStats(
      this.selectedPlayers,
      activitiesMap
    );
  }

  getActivityDisplayName(activity: { displayName?: string } | null | undefined): string {
    const name = activity?.displayName;
    return typeof name === 'string' && name.trim().length > 0 ? name : 'Unknown';
  }

  protected runWithPlayerSyncLimit<T>(task: () => Promise<T>): Promise<T> {
    return this.playerSyncLimiter.run(task);
  }

  get displayTitles(): TitleItem[] {
    return buildDisplayTitles(this.aggregatedTitles, this.titleFilter, this.titleSort);
  }

  protected getTitlesByLock(locked: boolean): TitleItem[] {
    return buildTitlesByLock(
      this.aggregatedTitles,
      locked,
      this.titleFilter,
      this.titleSort
    );
  }

  get unlockedTitlesDisplay(): TitleItem[] {
    return this.getTitlesByLock(false);
  }

  get lockedTitlesDisplay(): TitleItem[] {
    return this.getTitlesByLock(true);
  }

  protected async clearForReplaceSearch(): Promise<void> {
    // Preserve in-flight query — clearAllPlayers must not wipe what Decrypt just submitted.
    const pendingName = this.searchUsername;
    const pendingChips = [...this.searchChips];
    await this.activityDb.clearAllActivities();
    const remainingCount = await this.activityDb.activities.count();
    if (remainingCount > 0) {
      console.error(
        `[CLEAR] CRITICAL: ${remainingCount} activities still in database after clearing!`
      );
    }
    this.clearAllPlayers();
    this.searchUsername = pendingName;
    this.searchChips = pendingChips;
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: this.textView.queryParams(),
      replaceUrl: true,
    });
  }

  protected resetSearchResultLists(): void {
    resetSearchResultListsUtil(this);
  }

  protected applySearchBundle(bundle: PlayerSearchBundle, mode: 'replace' | 'append'): void {
    applySearchBundleUtil(this, bundle, mode);
  }

  toggleAddMode(): void {
    this.addMode = !this.addMode;
    if (this.addMode && this.selectedPlayers.length > 0 && !this.inlineDecryptSearchOpen) {
      this.searchPanelExpanded = true;
    }
    this.errorMessage = searchModeErrorMessage({
      addMode: this.addMode,
      selectedPlayersLength: this.selectedPlayers.length,
      searchUsername: this.searchUsername,
    });
    this.cdr.markForCheck();
  }

  async debugReloadFirstEver() {
    this.clearFirstEverActivitiesCache();
    this.firstEverActivity = undefined;
    if (this.selectedPlayers.length > 0) {
      this.firstEverActivity = await this.computeFirstEverActivityForSelectedPlayerFromDb();
      this.cdr.detectChanges();
    }
  }

  getAllRecordHashes(): string[] {
    const records = readD2TitleRecords();
    return records ? Object.keys(records) : [];
  }

  getRecordByHash(hash: string): D2TitleRecord | null {
    const records = readD2TitleRecords();
    return records ? records[hash] ?? null : null;
  }

  getFilteredRecordHashes(): string[] {
    const filter = this.recordHashFilter.trim().toLowerCase();
    if (!filter) return this.getAllRecordHashes();
    return this.getAllRecordHashes().filter((hash) => {
      if (hash.includes(filter)) return true;
      const record = this.getRecordByHash(hash);
      return record && JSON.stringify(record).toLowerCase().includes(filter);
    });
  }

  runProfileRecordsTest() {
    if (this.selectedPlayers.length > 0) {
      const player = this.selectedPlayers[0];
      void player;
    } else {
      console.warn('[TEST] No player selected for test.');
    }
  }

  isRecordCompleted(record: D2TitleRecord | null | undefined): boolean {
    return !!record && isSealRecordCompleted(record.state);
  }

  /** Destiny 2 accounts for the Played With menu. A Destiny 1-only membership is left out. */
  get playedWithAccounts(): PlayedWithAccountChoice[] {
    const cache = { key: this.playedWithAccountCacheKey, value: this.playedWithAccountCache };
    const accounts = getCachedPlayedWithAccounts(this.selectedPlayers, cache);
    this.playedWithAccountCacheKey = cache.key;
    this.playedWithAccountCache = cache.value;
    return accounts;
  }

  /**
   * Destiny 1 Played With accounts. Empty until the API reports D1 roots available
   * (config-only switch via D1_PLAYED_WITH_ROOTS on the API).
   * Pure getter — probe is triggered from selection/lookup paths, never here.
   */
  get playedWithD1Accounts(): PlayedWithAccountChoice[] {
    if (this.d1PlayedWithAvailable !== true) return [];
    const raw = d1PlayedWithAccounts(this.selectedPlayers || []);
    const key = raw.map((a: PwAccountChoice) => `${a.id}\t${a.label}\t${a.membershipType ?? ''}`).join('\n');
    if (key === this.playedWithD1AccountCacheKey) return this.playedWithD1AccountCache;
    this.playedWithD1AccountCacheKey = key;
    this.playedWithD1AccountCache = raw;
    return this.playedWithD1AccountCache;
  }

  /**
   * Cheap GET /played-with/capabilities once per session (not per D1 selection).
   * Transient failure leaves available=null so a later call retries; stale tokens ignored.
   */
  protected ensureD1PlayedWithCapability(): void {
    const d1Ids = (this.selectedPlayers || [])
      .filter((p) => p.game === 'D1' && p.membershipId)
      .map((p) => String(p.membershipId));
    if (!d1Ids.length) return;
    // Once per session: also skip while a probe is already in flight (errors reset probeKey to '').
    if (this.d1PlayedWithProbeKey === 'session') return;
    if (!this.pgcrApiService?.fetchPlayedWithCapabilities) return;
    this.d1PlayedWithProbeKey = 'session';
    const token = ++this.d1PlayedWithProbeToken;
    void this.pgcrApiService
      .fetchPlayedWithCapabilities()
      .then((resp: { d1?: { available?: boolean; coverageNote?: string } } | null) => {
        if (token !== this.d1PlayedWithProbeToken) return;
        if (!resp?.d1) {
          // Transient — allow retry later.
          this.d1PlayedWithProbeKey = '';
          this.d1PlayedWithAvailable = null;
          return;
        }
        this.d1PlayedWithAvailable = resp.d1.available === true;
        this.cdr.markForCheck();
      })
      .catch(() => {
        if (token !== this.d1PlayedWithProbeToken) return;
        this.d1PlayedWithProbeKey = '';
        this.d1PlayedWithAvailable = null;
        this.cdr.markForCheck();
      });
  }
  get heatmapMembershipIds(): string[] {
    const cache = { key: this.heatmapIdCacheKey, value: this.heatmapIdCache };
    const ids = getCachedHeatmapMembershipIds(this.selectedPlayers, cache);
    this.heatmapIdCacheKey = cache.key;
    this.heatmapIdCache = cache.value;
    return ids;
  }
  /** membershipId + game for heatmap IDB reads (shared PSN/Xbox IDs). */
  get heatmapMembershipScopes(): Array<{ membershipId: string; game: 'D1' | 'D2' }> {
    return (this.selectedPlayers || []).map(p => ({
      membershipId: p.membershipId,
      game: p.game === 'D1' ? 'D1' : 'D2',
    }));
  }
  /**
   * Site-wide header account-card filter (canonical keys).
   * Empty = all accounts. Shared by Activities, Firsts, Breakdown, Heatmap, Played With, etc.
   */
  get siteAccountFilterKeys(): string[] {
    const key = Array.from(this.selectedAccountKeysForActivities || [])
      .sort()
      .join('\n');
    if (key === this.siteAccountFilterKeysCacheKey) {
      return this.siteAccountFilterKeysCache;
    }
    this.siteAccountFilterKeysCacheKey = key;
    this.siteAccountFilterKeysCache = key ? key.split('\n') : [];
    return this.siteAccountFilterKeysCache;
  }
  /** @deprecated Prefer siteAccountFilterKeys — same site-wide card filter. */
  get heatmapAccountKeys(): string[] {
    return this.siteAccountFilterKeys;
  }
  get heatmapCharacterMeta(): Record<string, HeatmapCharacterLookup> {
    const cache = { key: this.heatmapClassCacheKey, value: this.heatmapClassCache };
    const meta = getCachedHeatmapCharacterMeta(
      this.selectedPlayers,
      this.characters,
      (p) => this.getPlayerKey(p),
      cache
    );
    this.heatmapClassCacheKey = cache.key;
    this.heatmapClassCache = cache.value;
    return meta;
  }
  get isOfflineArchiveMode(): boolean {
    return this.archiveRuntime.isOfflineMode;
  }
  get isArchiveSyncing(): boolean {
    return this.archiveRuntime.isOnlineSyncSession;
  }
  get showInstallAppHint(): boolean {
    return showInstallAppHintUtil({
      showOfflineDeviceReady: this.showOfflineDeviceReady,
      isOfflineArchiveMode: this.isOfflineArchiveMode,
    });
  }
  get offlineFrozenLabel(): string | null {
    return this.archiveRuntime.frozenAtLabel;
  }

  /**
   * True while Account Summary count/time should show a placeholder instead of 0.
   * Shared by Summary, profile cards, and text view — backed by ActivityStore.
   */
  get accountStatsPending(): boolean {
    return this.activityStore.statsPending();
  }

  /** Shared activity count for Summary / cards — null while pending. */
  get displayTotalActivityCount(): number | null {
    return this.activityStore.totalActivitiesDisplay();
  }

  /** Shared activity-only time (seconds) for Summary — null while pending. */
  get displayActivityTimeSeconds(): number | null {
    return this.activityStore.timeInLoadedActivitiesDisplay();
  }

  /** Keep ActivityStore in sync with local accountStats / load flags (CODE_CLEANUP_SPEC Step 3). */
  protected syncActivityStore(): void {
    this.activityStore.setSelectedPlayerCount(this.selectedPlayers.length);
    this.activityStore.setProfileLoadInProgress(this.profileLoadInProgress);
    // Sync / chunked IDB writes still running → loading `—`, never a partial number.
    this.activityStore.setActivityDataPending(
      !!this.timeStorySyncInProgress || !!this.activityDb.hasActivityWritesInFlight()
    );
    this.activityStore.setLoadingStats(this.loadingAccountStats);
    this.activityStore.setFromAccountStats(this.accountStats, this.perPlatformStats);
    this.syncProfileStore();
  }

  /** Keep ProfileStore in sync with selection / coverage / load progress (CODE_CLEANUP_SPEC). */
  protected syncProfileStore(): void {
    this.profileStore.syncFromHost({
      selectedPlayers: this.selectedPlayers,
      profileLoadInProgress: this.profileLoadInProgress,
      archiveCoverage: this.archiveCoverage,
      showLoadingModal: this.showLoadingModal,
      loadingProgress: this.loadingProgress,
    });
  }

  /** Total time in seconds for the selected date (from filteredActivitiesForDate). When account cards are selected, only sums time for those accounts. */
  get totalTimeForSelectedDate(): number {
    return sumTotalTimeForSelectedDate({
      activities: this.filteredActivitiesForDate,
      selectedAccountKeys: this.selectedAccountKeysForActivities,
      getAccountKey: (act) => this.getActivityAccountKey(act),
      getDurationSeconds: (act) => this.getActivityDurationSeconds(act),
    });
  }

  /** Formats the selected date for display (e.g. "April 23, 2024") */
  formatSelectedDateLabel(): string {
    return formatDateLabel(
      this.selectedYear ?? new Date().getFullYear(),
      this.selectedMonth,
      this.selectedDay
    );
  }
  protected loadDismissedAnniversaries(): void {
    this.dismissedAnniversaries = loadDismissedAnniversaryIds(
      ANNIVERSARY_BANNER_DISMISSED_KEY
    );
  }
  protected saveDismissedAnniversaries(): void {
    saveDismissedAnniversaryIds(
      ANNIVERSARY_BANNER_DISMISSED_KEY,
      this.dismissedAnniversaries
    );
  }

  /**
   * Generates a unique key for dismissing an anniversary banner.
   */
  protected getAnniversaryDismissKey(): string {
    const playerKeys = this.selectedPlayers.map(p => this.getPlayerKey(p)).sort().join(',');
    return `${this.selectedDate}:${playerKeys}`;
  }

  /**
   * Checks if firsts are loaded and computes anniversaries for the selected date.
   * Only triggers if both activities and firsts are loaded, and banner hasn't been dismissed.
   */
  checkAndShowAnniversaryBanner(): void {
    // Phase 7: dossier content is on screen — arm scroll beacon (idempotent).
    this.syncScrollDepthBeacon();
    const pre = anniversaryBannerPrecheck({
      loadingActivities: !!this.loadingActivities[this.selectedDate],
      loadingGuardianFirsts: this.loadingGuardianFirsts,
      dismissKey: this.getAnniversaryDismissKey(),
      dismissedAnniversaries: this.dismissedAnniversaries,
      selectedPlayersLength: this.selectedPlayers.length,
      selectedDate: this.selectedDate,
    });
    if (pre === 'skip') return;
    if (pre === 'hide') {
      this.showAnniversaryBanner = false;
      return;
    }
    const anniversaries = this.computeAnniversariesForSelectedDate();
    if (anniversaries.length > 0) {
      this.anniversaryFirsts = anniversaries;
      this.showAnniversaryBanner = true;
      this.cdr.detectChanges();
    } else {
      this.showAnniversaryBanner = false;
    }
  }

  /**
   * Computes Guardian Firsts-tab milestones that fall on the selected date.
   * Uses the same Firsts records as the Firsts tab (not activity clears).
   * First Ever is shown only when it is not already that Firsts milestone.
   */
  protected computeAnniversariesForSelectedDate(): AnniversaryFirst[] {
    if (!this.selectedDate) return [];
    return computeAnniversariesForDate(buildComputeAnniversariesDeps(this));
  }

  /** One clear per raid or dungeon version, the same records the aggregate Firsts cards render. */
  displayedRaidDungeonFirsts(): ActivityFirstCompletion[] {
    return collectDisplayedRaidDungeonFirsts(this.aggregateRaidDungeonVariantGroups());
  }

  /** Earliest first on each game+platform, used only for platform-scoped On This Day labels. */
  platformAnniversaryScopes(): AnniversaryPlatformScope[] {
    const scopes: AnniversaryPlatformScope[] = [];
    const groups = new Map<string, typeof this.selectedPlayers>();
    for (const player of this.selectedPlayers || []) {
      const game = (player.game || (this.isD1Player(player) ? 'D1' : 'D2')) as 'D1' | 'D2';
      const platform = player.platform || '';
      const key = `${game}|${platform}`;
      const list = groups.get(key) || [];
      list.push(player);
      groups.set(key, list);
    }
    for (const [key, players] of groups) {
      const [game, platform] = key.split('|') as ['D1' | 'D2', string];
      // Copy before earliest-dedupe: that helper writes solo flags onto its inputs.
      const firsts = dedupeFirstCompletionsEarliest(
        players.flatMap((player) => this.guardianFirstsMap[this.getPlayerKey(player)] || [])
          .filter((first) => first.game === game)
          .map((first) => ({ ...first }))
      );
      const displayedRaidDungeonFirsts = dedupeFirstCompletionsEarliest(
        collectDisplayedRaidDungeonFirstsForPlayers(players, (player) => [
          ...this.getPlayerD2RaidVariants(player),
          ...this.getPlayerD1RaidVariants(player),
          ...this.getPlayerD2DungeonVariants(player),
          ...this.getPlayerPantheonVariants(player),
          ...this.getPlayerRiteOfTheNineVariants(player),
        ]).filter((first) => first.game === game)
          .map((first) => ({ ...first }))
      );
      const firstEvers = players
        .map((player) => {
          const activity = this.getFirstEverForPlayer(player);
          if (!activity) return null;
          return {
            activity,
            name: this.getActivityName(activity, game === 'D1'),
            game,
            platform,
            membershipId: player.membershipId,
          };
        })
        .filter((row): row is NonNullable<typeof row> => !!row);
      scopes.push({ platform, game, firsts, displayedRaidDungeonFirsts, firstEvers });
    }
    return scopes;
  }

  private aggregateRaidDungeonVariantGroups(): FirstsVariantGroup[] {
    const pantheon = [
      ...this.getGroupedPantheonEvent('legacy-pantheon'),
      ...this.getGroupedPantheonEvent('mot-pantheon'),
    ].map((group) => ({
      baseName: group.baseName,
      variants: (group.versions || []).map((first) => ({
        version: first.name,
        first,
        hasClear: true,
      })),
    }));
    return [
      ...this.getAllD2RaidVariants(),
      ...this.getAllD1RaidVariants(),
      ...this.getAllD2DungeonVariants(),
      ...pantheon,
      ...this.getRiteOfTheNineDungeons(),
    ];
  }

  /**
   * Dismisses the anniversary celebration banner for this session.
   */
  onDismissAnniversaryBanner(): void {
    const dismissKey = this.getAnniversaryDismissKey();
    this.dismissedAnniversaries.add(dismissKey);
    this.saveDismissedAnniversaries();
    this.showAnniversaryBanner = false;
    this.cdr.detectChanges();
  }

  /**
   * Navigates to the Firsts tab when an anniversary is clicked.
   */
  onNavigateToAnniversary(anniversary: AnniversaryFirst): void {
    this.activeTab = 'firsts';
    this.cdr.detectChanges();
  }

  /** MOBILE_SPEC: On This Day collapsed by default; remember for the session. */
  toggleOnThisDay(): void {
    this.onThisDayExpanded = !this.onThisDayExpanded;
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem('dc.onThisDayExpanded', this.onThisDayExpanded ? '1' : '0');
    }
    this.cdr.markForCheck();
  }

  get onThisDaySummary(): string {
    const groups = this.groupedActivitiesByAccount || [];
    let activities = 0;
    const years = new Set<number | string>();
    for (const game of groups) {
      for (const yg of game.yearGroups || []) {
        years.add(yg.year);
        for (const tg of yg.typeGroups || []) {
          activities += tg.activities?.length || 0;
        }
      }
    }
    if (activities === 0) {
      return 'On This Day: no activities';
    }
    const y = years.size;
    return `On This Day: ${activities} ${activities === 1 ? 'activity' : 'activities'} across ${y} ${y === 1 ? 'year' : 'years'}`;
  }

  toggleDateOverflow(): void {
    this.showDateOverflow = !this.showDateOverflow;
    this.cdr.markForCheck();
  }

  /** Open the decrypted-memory share card — same consolidated copy as the On This Day banner. */
  onShareAnniversaryMemory(anniversary: AnniversaryFirst): void {
    const list = this.anniversaryFirsts?.length ? this.anniversaryFirsts : [anniversary];
    this.shareMemoryItem = anniversary;
    this.shareMemoryList = list.slice();
    this.shareMemoryFlavor = anniversaryCardFlavor(list);
    this.shareMemoryOpen = true;
    this.cdr.markForCheck();
  }
  closeShareMemoryCard(): void {
    this.shareMemoryOpen = false;
    this.shareMemoryItem = null;
    this.shareMemoryList = [];
    this.cdr.markForCheck();
  }

  /** Reset privacy-safe lookup analytics state for a new multi-account load. */
  protected beginLookupAnalytics(): void {
    this.lookupStartedAtMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.lookupDataSources.clear();
    this.lookupAnalyticsSent = false;
  }
  protected noteLookupDataSource(source: 'archive' | 'bungie'): void {
    this.lookupDataSources.add(source);
  }
  noteArchiveCoverage(cov: PlayerActivitiesCoverage): void {
    const next = mergeArchiveCoverage(this.archiveCoverage, cov.level);
    if (next) {
      this.archiveCoverage = next;
    }
    this.ensureArchiveWatermark();
  }

  /** Caption for the loading engram (years when known, else profile / phase). */
  get decryptingCaption(): string {
    return buildDecryptingCaption({
      isLoadingComplete: this.isLoadingComplete,
      yearHint: this.decryptingYearHint,
      profileDisplayName: this.getCurrentLoadingProfile()?.displayName,
    });
  }

  /** Numeric sub-line under the engram — keep Stop + counts visible. */
  get decryptingSubline(): string {
    return buildDecryptingSubline({
      completedCount: this.getCompletedCount(),
      totalStatuses: this.accountLoadingStatuses.length,
      loadingProgress: this.loadingProgress,
    });
  }

  /** Prefer a year from the progress message when present (e.g. "…2019…"). */
  protected get decryptingYearHint(): string | null {
    return decryptingYearHint(this.loadingProgress?.message);
  }
  protected ensureArchiveWatermark(): void {
    if (this.archiveWatermarkRequested || !this.pgcrApiService.enabled) {
      return;
    }
    this.archiveWatermarkRequested = true;
    void this.pgcrApiService.fetchWatermark().then((mark: { max_instance_id: string; as_of: string } | null) => {
      if (!mark || !this.archiveCoverage) {
        return;
      }
      const next = applyArchiveWatermark(this.archiveCoverage, mark);
      if (!next) return;
      this.archiveCoverage = next;
      this.cdr.markForCheck();
    });
  }

  /**
   * Phase 7: arm/disarm the ≤1024 scroll-depth beacon from dossier readiness
   * (not only tab changes). Idempotent — sync does not re-fire buckets.
   */
  syncScrollDepthBeacon(): void {
    const dossierActive = (this.selectedPlayers?.length || 0) > 0;
    let tab = this.activeTab;
    if (tab === 'timeStory') tab = 'breakdown';
    const feature =
      tab === 'activities' || tab === 'firsts' || tab === 'breakdown' || tab === 'titles'
        ? tab
        : null;
    if (!this.scrollDepthBeacon) {
      return;
    }
    this.scrollDepthBeacon.sync(feature, dossierActive);
    this.publishTyraNotesContext();
  }

  /** Class playtime seconds for Tyra idea 6 (same source as the dossier header). */
  get tyraClassSeconds(): { Hunter: number; Titan: number; Warlock: number } | null {
    const scopedPlayers = this.timeStorySelectedPlayers || [];
    const haveCharacters = scopedPlayers.some(
      (pl) => (this.characters[this.getPlayerKey(pl)] || []).length > 0
    );
    if (!haveCharacters) return null;
    const classSeconds = { Hunter: 0, Titan: 0, Warlock: 0 };
    for (const pl of scopedPlayers) {
      const game = (pl.game === 'D1' ? 'D1' : 'D2') as 'D1' | 'D2';
      const chars = this.characters[this.getPlayerKey(pl)] || [];
      for (const ch of chars) {
        const type = Number(ch?.classType ?? ch?.characterBase?.classType);
        const name = this.getClassName(type);
        if (name !== 'Hunter' && name !== 'Titan' && name !== 'Warlock') continue;
        classSeconds[name] += getCharacterMinutesPlayed(ch, game) * 60;
      }
    }
    return classSeconds;
  }

  /** Same key Played With uses for combined partner prefetch. */
  get tyraPartnerLookupKey(): string {
    return FireteamStatsService.lookupKey(this.selectedPlayers || []);
  }

  /**
   * Combined Played With partners for Tyra stories only.
   * Empty until every loaded D2 account is covered (or a combined prefetch finished).
   * Never creates a session or walks PGCR cache from here.
   */
  getTyraPlayedWithPartners(): Array<{
    displayName: string;
    activitiesTogether: number;
    firstPlayedTogether?: string | null;
    firstInstanceId?: string | null;
    firstActivityName?: string | null;
    timeTogetherSeconds?: number;
  }> {
    try {
      const d2Ids = (this.selectedPlayers || [])
        .filter((p) => (p.game || 'D2') !== 'D1' && p.membershipId)
        .map((p) => String(p.membershipId));
      const rows: FireteamPartnerRow[] =
        this.fireteamStats?.getStoryPartners?.(this.tyraPartnerLookupKey, d2Ids) || [];
      return rows
        .map((p) => ({
          displayName: String(p?.displayName || '').trim(),
          activitiesTogether: Number(p?.activitiesTogether) || 0,
          firstPlayedTogether: p?.firstPlayedTogether
            ? String(p.firstPlayedTogether).slice(0, 10)
            : null,
          firstInstanceId: p?.firstInstanceId ? String(p.firstInstanceId) : null,
          firstActivityName: null as string | null,
          timeTogetherSeconds: Number(p?.timeTogetherSeconds) || 0,
        }))
        .filter((p) => !!p.displayName && p.activitiesTogether > 0);
    } catch {
      return [];
    }
  }

  /** Played With finished a load — republish notes once so partner sentences can appear. */
  onTyraPlayedWithPartnersReady(): void {
    this.publishTyraNotesContext?.();
  }

  /** Lean Firsts rows for P1 insights — already-loaded raids/dungeons only. */
  getTyraFirstsLean(): Array<{
    name: string;
    kind: 'raid' | 'dungeon';
    game: 'D1' | 'D2';
    date: string;
    fireteamNames?: string[];
  }> {
    const out: Array<{
      name: string;
      kind: 'raid' | 'dungeon';
      game: 'D1' | 'D2';
      date: string;
      fireteamNames?: string[];
    }> = [];
    const pushFirst = (first: ActivityFirstCompletion | null | undefined, kind: 'raid' | 'dungeon', game: 'D1' | 'D2') => {
      if (!first) return;
      const date = String(first.completionDate || first.period || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
      const raw = String(first.name || '').trim();
      const name = raw.replace(/: .*$/, '').trim() || raw;
      if (!name) return;
      const fireteamNames = (first.fireteamNames || [])
        .map((n: unknown) => String(n || '').trim())
        .filter(Boolean);
      out.push({ name, kind, game, date, fireteamNames });
    };
    try {
      for (const game of ['D1', 'D2'] as const) {
        for (const first of this.getAggregateRaids?.(game) || []) {
          pushFirst(first, 'raid', game);
        }
        if (game === 'D2') {
          for (const first of this.getAggregateDungeons?.(game) || []) {
            pushFirst(first, 'dungeon', game);
          }
        }
      }
    } catch {
      return [];
    }
    return out;
  }

  /** Titles lean rows for closest-unearned-seal (percent only). */
  getTyraTitlesLean(): Array<{
    name: string;
    completed: boolean;
    progressPercent?: number | null;
    unobtainable?: boolean;
  }> {
    try {
      // Stay silent until this lookup's titles finish — never feed a prior dossier's rows.
      if (this.loadingTitlesOverall) return [];
      return (this.aggregatedTitles || [])
        .map((t: TitleItem) => ({
          name: String(t?.name || '').trim(),
          completed: !!t?.completed,
          progressPercent:
            t?.progressPercent != null && Number.isFinite(Number(t.progressPercent))
              ? Number(t.progressPercent)
              : null,
          unobtainable: !!t?.unobtainable,
        }))
        .filter((t) => !!t.name);
    } catch {
      return [];
    }
  }

  /** Heatmap season snapshot for Tyra (no second history walk). */
  onTyraSeasonColumns(
    cols: Array<{
      name: string;
      game: 'D1' | 'D2';
      totalTime: number;
      daysPlayed: number;
      totalActivities: number;
    }>
  ): void {
    this.tyraSeasonColumns = Array.isArray(cols) ? cols : null;
    this.publishTyraNotesContext?.();
  }

  /** Accomplishments medals already loaded (D2 view). */
  setTyraMedalsLean(
    medals: Array<{
      name: string;
      count: number;
      modeGroup: string;
      subtype: string;
    }> | null
  ): void {
    this.tyraMedalsLean = medals && medals.length ? medals : null;
    this.publishTyraNotesContext?.();
  }

  /** Tap-through from a spoken Tyra insight to the proving UI. */
  handleTyraInsightTap(tap: import('../../utils/tyra-insights').TyraInsightTap | null | undefined): void {
    if (!tap) return;
    try {
      const plan = planTyraInsightTap(tap);
      this.onTabChange?.(plan.tab);
      this.tyra?.closePanel?.();
      // Best-effort focus after the proving tab paints.
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => focusTyraInsightTarget(plan.focusSelector));
        });
      } else {
        setTimeout(() => focusTyraInsightTarget(plan.focusSelector), 0);
      }
    } catch {
      /* tap is best-effort */
    }
  }

  /** Push dossier snapshot for Tyra’s Notes panel / inline lines (T1). */
  publishTyraNotesContext(): void {
    if (!this.tyra) return;
    this.tyra.setInsightTapHandler?.((tap: TyraInsightTap) => this.handleTyraInsightTap(tap));
    this.tyra.setPanelDataHandler?.(
      () => this.onTyraPanelOpen(),
      () => this.onTyraPanelClose()
    );
    const players = this.selectedPlayers || [];
    this.tyra.setDossierActive(players.length > 0);
    if (!players.length) {
      this.tyra.publishNotesContext(null);
      return;
    }
    this.tyra.publishNotesContext(buildTyraNotesContext(this));
  }

  /** Panel open: peek partners + fill unknown post-archive raid PGCRs (never during lookup). */
  protected onTyraPanelOpen(): void {
    if (this.timeStorySyncInProgress) return;
    void this.ensureTyraStoryPartnersPeek();
    void this.fillTyraUnknownPostArchiveRaids();
  }

  /** Panel close: cancel in-flight peek / Bungie PGCR fill. */
  protected onTyraPanelClose(): void {
    this.tyraPanelWorkToken++;
  }

  /**
   * Read-only /played-with/peek once per lookup. 404 / incomplete → silent.
   * Never calls /played-with/stats.
   */
  protected async ensureTyraStoryPartnersPeek(): Promise<void> {
    const lookupKey = this.tyraPartnerLookupKey;
    const d2Ids = (this.selectedPlayers || [])
      .filter((p) => (p.game || 'D2') !== 'D1' && p.membershipId)
      .map((p) => String(p.membershipId));
    if (!lookupKey || d2Ids.length < 1) return;
    if (this.fireteamStats?.hasPeekAttempted?.(lookupKey)) return;
    if (this.tyraPeekInflight) return;
    if (!this.pgcrApiService?.fetchPlayedWithPeek) return;
    const token = this.tyraPanelWorkToken;
    const run = (async () => {
      try {
        const resp = await this.pgcrApiService.fetchPlayedWithPeek(d2Ids);
        if (token !== this.tyraPanelWorkToken) return;
        if (
          FireteamStatsService.lookupKey(this.selectedPlayers || []) !== lookupKey
        ) {
          return;
        }
        this.fireteamStats?.markPeekAttempted?.(lookupKey);
        if (!resp || resp.complete !== true || !resp.partners?.length) return;
        this.fireteamStats?.applyPeekPartners?.(
          lookupKey,
          resp.partners.map((p) => ({
            membershipId: p.membershipId,
            displayName: p.displayName,
            activitiesTogether: p.activitiesTogether,
            timeTogetherSeconds: p.timeTogetherSeconds,
            firstPlayedTogether: p.firstPlayedTogether,
            lastPlayedTogether: p.lastPlayedTogether,
            firstInstanceId: p.firstInstanceId,
            lastInstanceId: p.lastInstanceId,
            perAccount: p.perAccount,
          })),
          d2Ids
        );
        this.publishTyraNotesContext();
        this.cdr.markForCheck();
      } catch {
        this.fireteamStats?.markPeekAttempted?.(lookupKey);
      }
    })();
    this.tyraPeekInflight = run.finally(() => {
      if (this.tyraPeekInflight === run) this.tyraPeekInflight = null;
    });
    await this.tyraPeekInflight;
  }

  /**
   * After archive + cache, fetch still-unknown post-archive raid PGCRs from Bungie
   * (concurrency 4), cache them, refresh stories once. Cancelled on panel close / lookup change.
   */
  protected async fillTyraUnknownPostArchiveRaids(): Promise<void> {
    const lookupKey = FireteamStatsService.lookupKey(this.selectedPlayers || []);
    if (!lookupKey || !this.tyraStoryRecords?.length) return;
    if (this.tyraPgcrFillInflight) return;
    if (!this.bungieService?.getPGCR || !this.pgcrCacheService) return;
    const token = this.tyraPanelWorkToken;
    // Wait for archive roster + cache pass so we only Bungie-fill the remainder.
    if (this.tyraStoryFetchInflight) {
      try {
        await this.tyraStoryFetchInflight;
      } catch {
        /* ignore */
      }
    }
    if (token !== this.tyraPanelWorkToken) return;
    if (FireteamStatsService.lookupKey(this.selectedPlayers || []) !== lookupKey) return;
    // Archive path hasn't published yet — skip; it will re-invoke when ready + panel open.
    if (!this.tyraStoryRosters) return;

    const maxIid = this.archiveCoverage?.instanceId || null;
    const d2Ids = (this.selectedPlayers || [])
      .filter((p) => (p.game || 'D2') !== 'D1' && p.membershipId)
      .map((p) => String(p.membershipId));
    const own = new Set(d2Ids);
    const activities = tyraStoryActivitiesFromRecords(this.tyraStoryRecords || []);
    // tyraStoryRostersFromApi already drops unknown — presence means known solo/with.
    const known = new Set((this.tyraStoryRosters || []).map((r) => String(r.instanceId)));
    const periodByIid = new Map(
      activities.filter(a => a.game === 'D2').map(a => [a.instanceId, a.period])
    );
    const unknownPostAll = sortInstanceIdsNewestFirst(
      tyraStoryRaidInstanceIds(activities).filter(
        id => !known.has(id) && isPostWatermarkInstance(id, maxIid)
      ),
      periodByIid
    );
    // Hard cap (newest first) so opening Tyra cannot dump hundreds of live PGCRs.
    const unknownPost = unknownPostAll.slice(0, TYRA_POST_ARCHIVE_BUNGIE_CAP);
    if (!unknownPost.length) return;

    const run = (async () => {
      const merged: Record<string, PlayedWithInstanceRoster> = {};
      for (const r of this.tyraStoryRosters || []) {
        const state =
          r.state === 'solo' || r.state === 'with'
            ? r.state
            : r.partnerNames?.length
              ? 'with'
              : 'solo';
        merged[r.instanceId] = {
          state,
          names: (r.partnerNames || []).map((displayName: string) => ({
            displayName,
            membershipId: '',
          })),
        };
      }
      let bungieCalls = 0;
      let filled = false;
      const CONCURRENCY = 3;
      let next = 0;
      const workOne = async (id: string) => {
        const stale = () =>
          token !== this.tyraPanelWorkToken ||
          FireteamStatsService.lookupKey(this.selectedPlayers || []) !== lookupKey;
        if (stale()) return;
        try {
          const batch = await this.pgcrCacheService.getBatch([id]);
          let pgcr = batch.get(id);
          if (!pgcr) {
            bungieCalls++;
            // Post-watermark: skip archive probe (always 404) — go live only.
            const raw = await firstValueFrom(
              this.bungieService.getPGCR(id, false, { source: 'live', isStale: stale })
            );
            if (stale()) return;
            await this.pgcrCacheService.cacheD2PGCR(id, raw);
            pgcr = await this.pgcrCacheService.get(id);
          }
          if (!pgcr || stale()) return;
          const classified = classifyRaidRosterFromPgcr(
            pgcr,
            own,
            periodByIid.get(id) || null
          );
          // Unknown never becomes solo — leave out of story rosters.
          if (classified.state === 'unknown') return;
          if (classified.state === 'solo') {
            merged[id] = { state: 'solo', names: [] };
          } else {
            merged[id] = {
              state: 'with',
              names: classified.names.map((displayName: string) => ({
                displayName,
                membershipId: '',
              })),
            };
          }
          filled = true;
        } catch (err) {
          if (isPgcrCooldownError(err)) {
            // Leave unknown; do not treat as solo. Remaining raids stay unknown.
            return;
          }
          /* leave unknown */
        }
      };
      const pump = async () => {
        while (next < unknownPost.length) {
          if (token !== this.tyraPanelWorkToken) return;
          const id = unknownPost[next++];
          await workOne(id);
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, unknownPost.length) }, () => pump())
      );
      if (token !== this.tyraPanelWorkToken) return;
      if (FireteamStatsService.lookupKey(this.selectedPlayers || []) !== lookupKey) return;
      if (!filled) return;
      this.tyraPanelLastBungiePgcrCalls = bungieCalls;
      this.tyraStoryRosters = tyraStoryRostersFromApi(merged);
      this.publishTyraNotesContext();
      this.cdr.markForCheck();
    })();
    this.tyraPgcrFillInflight = run.finally(() => {
      if (this.tyraPgcrFillInflight === run) this.tyraPgcrFillInflight = null;
    });
    await this.tyraPgcrFillInflight;
  }

  /** Fire account_lookup (+ per-error lookup_error) once when a load batch finishes. */
  protected maybeSendLookupAnalytics(): void {
    const payload = buildAccountLookupPayload({
      alreadySent: this.lookupAnalyticsSent,
      statuses: this.accountLoadingStatuses,
      lookupStartedAtMs: this.lookupStartedAtMs,
      lookupDataSources: this.lookupDataSources,
      bucketLoadMs: (ms) => SiteAnalyticsService.bucketLoadMs(ms),
    });
    if (!payload) return;
    this.lookupAnalyticsSent = true;
    this.siteAnalytics.trackAccountLookup(payload.track);
    if (payload.errorCount > 0) {
      this.siteAnalytics.trackLookupError('account_load_failed');
    }
    // Dossier has accounts — arm beacon on default On This Day without a tab click.
    this.syncScrollDepthBeacon();
  }
  protected updateAccountLoadingStatus(
    accountKey: string,
    displayName: string,
    platform: string,
    game: 'D1' | 'D2',
    membershipType: number,
    status: AccountLoadingStatus['status'],
    message: string,
    progress?: number
  ) {
    this.accountLoadingStatusSvc.updateAccountLoadingStatus(
      this.asAccountLoadingStatusHost(),
      accountKey,
      displayName,
      platform,
      game,
      membershipType,
      status,
      message,
      progress
    );
    // Status changes flip timeStorySyncInProgress; keep the store in sync so
    // browse-ready does not stay pending after the last account completes.
    this.syncActivityStore();
  }

  /**
   * Removes the loading status for a completed account
   */
  protected removeAccountLoadingStatus(accountKey: string) {
    this.accountLoadingStatusSvc.removeAccountLoadingStatus(
      this.asAccountLoadingStatusHost(),
      accountKey
    );
  }

  /**
   * Mark a profile as failed/skipped when a multi-load is cancelled (load token changed).
   * Keeps the loading modal honest so it never sits forever on "Fetching Profile".
   */
  protected markAccountLoadCancelled(
    player: PlayerSearchDisplay | PlayerSearchResult,
    reason: string
  ): void {
    this.accountLoadingStatusSvc.markAccountLoadCancelled(
      this.asAccountLoadingStatusHost(),
      player,
      reason
    );
  }

  /**
   * Formats status for display in the UI
   */
  public formatStatusDisplay(status: string): string {
    return formatStatusDisplayUtil(status);
  }

  /**
   * Closes the loading modal
   */
  public closeLoadingModal(): void {
    this.showLoadingModal = false;
    this.isLoadingComplete = false;
    // Keep the gold theater up through lit → unzip; finishUnzip / skip dismiss it.
    // Still attempt reveal so a ready dossier is not left under a stuck loading gate.
    const phase = this.decryptLanding.phase();
    if (phase === 'loading' || phase === 'unzipping') {
      this.tryRevealDecryptLanding();
      return;
    }
    this.decryptLanding.hideQuietly();
  }

  /** Host adapters call this so the decrypt landing can offer on fresh loads. */
  public setShowLoadingModal(show: boolean): void {
    this.showLoadingModal = show;
    if (show) {
      this.decryptLanding.offerIfEligible({ fromUrlRestore: this.urlRestoreInFlight });
    } else if (!show && this.decryptLanding.visible()) {
      this.tryRevealDecryptLanding();
    }
  }

  public setIsLoadingComplete(complete: boolean): void {
    this.isLoadingComplete = complete;
    if (complete) {
      // After a gate decrypt, default to Add so Splashbear + Puddlecubs works from Edit search.
      if (this.selectedPlayers.length > 0) {
        this.addMode = true;
      }
      this.tryRevealDecryptLanding();
    }
  }

  /** Multi-select Decrypt: hold theater until the whole batch + day browse finish. */
  public beginDecryptBatchHold(): void {
    this.decryptBatchHold++;
  }

  public endDecryptBatchHold(): void {
    this.decryptBatchHold = Math.max(0, this.decryptBatchHold - 1);
    this.tryRevealDecryptLanding();
  }

  /**
   * Engram may unzip only when the dossier is actually ready to read —
   * every account terminal, day activities loaded, no multi-select batch in flight.
   */
  public isDecryptDossierReady(): boolean {
    if (!this.decryptLanding.visible()) return false;
    if (this.decryptBatchHold > 0) return false;
    if (this.profileLoadInProgress) return false;
    const date = this.selectedDate;
    if (date && this.loadingActivities[date]) return false;
    const players = this.selectedPlayers || [];
    if (!players.length) return false;
    // Any in-flight status (including seeded not-yet-selected accounts) blocks reveal.
    if (
      this.accountLoadingStatuses.some(
        s => s.status !== 'complete' && s.status !== 'error'
      )
    ) {
      return false;
    }
    for (const p of players) {
      const s = this.accountLoadingStatus.get(this.getPlayerKey(p));
      if (!s || (s.status !== 'complete' && s.status !== 'error')) return false;
    }
    return true;
  }

  /** Facets light once an account is found (past profile lookup), not only at complete. */
  public getLitAccountCount(): number {
    return this.accountLoadingStatuses.filter(s => s.status !== 'fetching-profile')
      .length;
  }

  /** Denominator for facet lighting — never shrink when more accounts are still seeding. */
  public get decryptLandingAccountTotal(): number {
    return Math.max(
      this.accountLoadingStatuses.length,
      this.selectedPlayers?.length || 0,
      1
    );
  }

  /**
   * Reveal hard-light dossier as soon as the wait is over.
   * No artificial hold after isDecryptDossierReady() (MOBILE_UX Phase 0).
   */
  public tryRevealDecryptLanding(): void {
    // Arm even when the engram already finished — share load stays on activities.
    this.syncScrollDepthBeacon();
    if (!this.isDecryptDossierReady()) return;
    if (this.decryptLanding.phase() !== 'loading') return;
    this.decryptLanding.complete();
    this.cdr.markForCheck();
  }

  public onDecryptLandingSkip(): void {
    // Early skip → release ownsLoad so the progress strip can take over.
    // Skip-after-ready keeps ownsLoad so the strip does not flash back.
    this.decryptLanding.skip({ dataReady: this.isDecryptDossierReady() });
    this.syncScrollDepthBeacon();
    this.cdr.markForCheck();
  }

  /** Facet fly-out finished — reveal interactive hard-light dossier. */
  public onDecryptLandingUnzipComplete(): void {
    this.decryptLanding.finishUnzip();
    this.syncScrollDepthBeacon();
    this.cdr.markForCheck();
  }

  /** Chip labels for the gold search panel. */
  get decryptLandingSelectedNames(): string[] {
    return this.selectedPlayers.map(p => p.displayName).filter(Boolean);
  }

  /** Dossier strip label when hard-light is on. */
  get dossierStripLabel(): string {
    const names = (this.selectedPlayers || [])
      .map((p) => p?.displayName)
      .filter(Boolean);
    if (!names.length) return 'DOSSIER · AWAITING GUARDIAN';
    const who = names.length === 1 ? names[0] : `${names[0]} +${names.length - 1}`;
    return `DOSSIER · ${who}`;
  }

  get dossierStripStatus(): string {
    const cov = this.archiveCoverage;
    if (!cov) return 'ENGRAM STATUS: · LIVE FROM BUNGIE';
    if (cov.level === 'full') return 'ENGRAM STATUS: ◆ ARCHIVE + LIVE';
    if (cov.level === 'partial') {
      return 'ENGRAM STATUS: ◆ LIVE FROM BUNGIE';
    }
    return 'ENGRAM STATUS: ◇ LIVE FROM BUNGIE';
  }

  /** HEADER_REDESIGN_MOCKUP — primary guardian name without bungie code. */
  get dossierHeaderTitle(): string {
    const raw = this.selectedPlayers[0]?.displayName || 'Guardian';
    return String(raw).split('#')[0] || raw;
  }

  get dossierHeaderSubtitle(): string {
    const n = this.selectedPlayers.length;
    return `Dossier · ${n} Guardian${n === 1 ? '' : 's'}`;
  }

  get dossierHeaderStatus(): string {
    return '';
  }

  /** Header stats for the current account-card scope (empty selection = all cards). */
  private dossierHeaderStatsSnapshot() {
    const scopedPlayers = this.timeStorySelectedPlayers || [];
    const classSeconds = { Hunter: 0, Titan: 0, Warlock: 0 };
    for (const pl of scopedPlayers) {
      const game = (pl.game === 'D1' ? 'D1' : 'D2') as 'D1' | 'D2';
      const chars = this.characters[this.getPlayerKey(pl)] || [];
      for (const ch of chars) {
        const type = Number(ch?.classType ?? ch?.characterBase?.classType);
        const name = this.getClassName(type);
        if (name !== 'Hunter' && name !== 'Titan' && name !== 'Warlock') continue;
        classSeconds[name] += getCharacterMinutesPlayed(ch, game) * 60;
      }
    }
    const haveCharacters = scopedPlayers.some(
      (pl) => (this.characters[this.getPlayerKey(pl)] || []).length > 0
    );
    const career = this.careerActiveScope();
    const careerSettled = career.seconds != null;
    return buildDossierHeaderStats({
      platformStats: this.perPlatformStats || [],
      selectedAccountKeys: this.siteAccountFilterKeys,
      // Career Active is the settled IndexedDB activity-time sum, scoped to the card filter.
      activeSeconds: career.seconds == null ? 0 : career.seconds,
      activeSettled: careerSettled,
      activeDurationIncomplete: careerSettled && career.atLeast,
      historySyncInProgress: this.timeStorySyncInProgress,
      accountStatsPending: !!this.accountStatsPending,
      sealsPending: this.dossierSealsPending,
      uniqueSealCount: countUniqueSealsForAccounts(this.aggregatedTitles, scopedPlayers),
      classSeconds,
      haveCharacters,
      formatSeconds: (s) => this.formatSecondsToHoursMinutes(s),
    });
  }

  /** D2 titles not loaded yet — seal totals would flash 0. */
  get dossierSealsPending(): boolean {
    const hasD2 = (this.selectedPlayers || []).some((p) => !this.isD1Player(p));
    return hasD2 && !(Array.isArray(this.aggregatedTitles) && this.aggregatedTitles.length > 0);
  }

  get dossierHeaderPlayedSeconds(): number {
    return this.dossierHeaderStatsSnapshot().playedSeconds;
  }

  get dossierHeaderActiveSeconds(): number {
    const career = this.careerActiveScope();
    return career.seconds == null ? 0 : career.seconds;
  }

  /** Raw settled career Active seconds, or null while any scoped account is unsettled. */
  get careerActiveSecondsOrNull(): number | null {
    return this.careerActiveScope().seconds;
  }

  /** True when the scoped career Active sum includes a uint16-capped row. */
  get careerActiveAtLeast(): boolean {
    const career = this.careerActiveScope();
    return career.seconds != null && career.atLeast;
  }

  /**
   * Career Active from IndexedDB sums.
   * No card filter: the settled all-account total.
   * Card filter: sum scoped per-account rows only after every scoped row is loaded and not incomplete.
   */
  private careerActiveScope(): { seconds: number | null; atLeast: boolean } {
    const keys = this.siteAccountFilterKeys || [];
    if (!keys.length) {
      if (this.accountStats?.totalActivityTimeLoaded !== true) {
        return { seconds: null, atLeast: false };
      }
      return {
        seconds: Number(this.accountStats?.totalActivityTime) || 0,
        atLeast: !!this.accountStats?.totalActivityTimeAtLeast,
      };
    }
    const scoped = scopedPlatformStats(this.perPlatformStats || [], keys);
    const byKey = new Map(scoped.map((row) => [row.accountKey, row]));
    let seconds = 0;
    let atLeast = false;
    for (const key of keys) {
      const row = byKey.get(key);
      if (!row || row.timeInActivitiesLoaded !== true || row.timeInActivitiesIncomplete) {
        return { seconds: null, atLeast: false };
      }
      seconds += Number(row.timeInActivitiesSeconds) || 0;
      if (row.timeInActivitiesAtLeast) atLeast = true;
    }
    return { seconds, atLeast };
  }

  get dossierHeaderActiveTimeLabel(): string {
    return this.dossierHeaderStatsSnapshot().activeLabel;
  }

  get dossierHeaderActiveTitle(): string {
    const base =
      'Time in matches, strikes, raids, and other activities. Excludes orbit, Tower, and social spaces.';
    const extra = this.dossierHeaderStatsSnapshot().activeTitleExtra;
    return extra ? `${base} ${extra}` : base;
  }

  get dossierHeaderSocialTimeLabel(): string {
    return this.dossierHeaderStatsSnapshot().socialLabel;
  }

  get dossierHeaderSocialTitle(): string {
    const base =
      'Bungie character playtime that is not in an activity — orbit, Tower, and social spaces.';
    const extra = this.dossierHeaderStatsSnapshot().socialTitleExtra;
    return extra ? `${base} ${extra}` : base;
  }

  get dossierHeaderTimeLabel(): string {
    return this.dossierHeaderActiveTimeLabel;
  }

  get dossierHeaderActivityCount(): string {
    return this.dossierHeaderStatsSnapshot().activityCountLabel;
  }

  get dossierHeaderSealCount(): string {
    return this.dossierHeaderStatsSnapshot().sealCountLabel;
  }

  /** Bungie character playtime by class for the current account-card scope. */
  get dossierHeaderClassTimes(): Array<{ name: string; label: string }> {
    return this.dossierHeaderStatsSnapshot().classTimes;
  }

  get dossierHeaderClassTimesTitle(): string {
    return this.dossierHeaderStatsSnapshot().classTimesTitle;
  }

  /** Compact career line under the account name (mobile Phase 1). */
  get dossierCareerCompactLine(): string {
    return buildCareerCompactLine({
      hoursLabel: this.dossierHeaderActiveTimeLabel,
      gamesLabel: this.dossierHeaderActivityCount,
      sealsLabel: this.dossierHeaderSealCount,
      statsPending: this.careerActiveSecondsOrNull == null,
    });
  }

  /**
   * ≤1024 Breakdown headline from already-loaded totals.
   * Prefer dossier Active seconds (same source as the career line); append type
   * count only when summary cards are ready. Never stay on "—" when seconds exist.
   */
  get mobileBreakdownSummaryLine(): string {
    const types = this.activityBreakdownSummaryCards?.length || 0;
    // All-years dossier Active for the hours (not a year-filtered card sum).
    const secs = this.careerActiveSecondsOrNull;
    if (secs == null || secs <= 0) return '—';
    const time = this.formatSecondsToHoursMinutes(secs);
    return types > 0 ? `${time} in activities · ${types} types` : `${time} in activities`;
  }

  toggleMobileCareerExpanded(): void {
    this.mobileCareerExpanded = !this.mobileCareerExpanded;
  }

  toggleMobileAccountsExpanded(): void {
    this.mobileAccountsExpanded = !this.mobileAccountsExpanded;
  }

  toggleMobileAccountMenu(): void {
    if (typeof matchMedia === 'function' && !matchMedia('(max-width: 1024px)').matches) {
      return;
    }
    this.mobileAccountMenuOpen = !this.mobileAccountMenuOpen;
    if (this.mobileAccountMenuOpen) this.mobileMoreOpen = false;
  }

  closeMobileAccountMenu(): void {
    this.mobileAccountMenuOpen = false;
  }

  toggleMobileMore(): void {
    this.mobileMoreOpen = !this.mobileMoreOpen;
    if (this.mobileMoreOpen) this.mobileAccountMenuOpen = false;
  }

  closeMobileMore(): void {
    this.mobileMoreOpen = false;
  }

  /** Native date input value (YYYY-MM-DD) for the sticky mobile date bar. */
  get mobileDateInputValue(): string {
    const y = this.selectedYear ?? new Date().getFullYear();
    const m = String(this.selectedMonth || 1).padStart(2, '0');
    const d = String(this.selectedDay || 1).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  onMobileDateInputChange(raw: string): void {
    const m = String(raw || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return;
    this.selectedYear = Number(m[1]);
    this.selectedMonth = Number(m[2]);
    this.selectedDay = Number(m[3]);
    this.onDateSearch();
  }

  /** Short chip label: `PS · D2`, `Steam`, `D1 · PS`, etc. */
  mobileAccountChipLabel(plat: {
    platform?: string;
    game?: string;
    displayName?: string;
  }): string {
    const short = this.shortPlatformLabel(plat.platform || '');
    if (plat.game === 'D1') return short ? `D1 · ${short}` : 'D1';
    if (!short) return 'D2';
    if (short === 'PS' || short === 'XB') return `${short} · D2`;
    return short;
  }

  isMobileAccountChipSelected(accountKey: string): boolean {
    const sel = this.selectedAccountKeysForActivities;
    if (!sel || sel.size === 0) return false;
    return sel.has(accountKey);
  }

  get isMobileAllAccountsSelected(): boolean {
    return !this.selectedAccountKeysForActivities || this.selectedAccountKeysForActivities.size === 0;
  }

  clearMobileAccountFilter(): void {
    this.selectedAccountKeysForActivities = new Set();
    this.accountFilterEpoch = (this.accountFilterEpoch || 0) + 1;
    this.refreshActivitiesTabView?.();
    this.cdr?.markForCheck?.();
  }

  onMobileAccountChipTap(accountKey: string): void {
    this.onSiteAccountCardToggle(accountKey);
  }

  onMobileDaySwipeStart(ev: TouchEvent | PointerEvent): void {
    if (typeof matchMedia === 'function' && !matchMedia('(max-width: 1024px)').matches) {
      return;
    }
    const pt = 'touches' in ev ? ev.touches[0] : ev;
    if (!pt) return;
    // Chip rows (account / today-card years): mark ignored even if the event bubbles.
    this.mobileDaySwipe = beginDaySwipeFromEvent(pt.clientX, pt.clientY, ev.target);
  }

  onMobileDaySwipeEnd(ev: TouchEvent | PointerEvent): void {
    if (typeof matchMedia === 'function' && !matchMedia('(max-width: 1024px)').matches) {
      this.mobileDaySwipe = null;
      return;
    }
    const pt = 'changedTouches' in ev ? ev.changedTouches[0] : ev;
    const dir = resolveDaySwipe(this.mobileDaySwipe, pt?.clientX ?? 0, pt?.clientY ?? 0);
    this.mobileDaySwipe = null;
    if (!dir) return;
    this.nudgeHeaderDate(dir);
  }

  isMobilePrimaryTab(tab: string): boolean {
    return tab === 'activities' || tab === 'firsts' || tab === 'breakdown' || tab === 'titles';
  }

  /** More button selected when its menu is open or a More-menu tab (incl. Year in Review) is active. */
  mobileMoreAriaSelected(): boolean {
    return mobileMoreAriaSelected(!!this.mobileMoreOpen, this.activeTab);
  }

  onMobileBottomTab(tab: PlayerSearchTab): void {
    this.mobileMoreOpen = false;
    this.onTabChange(tab);
  }

  onMobileMoreTab(tab: PlayerSearchTab): void {
    this.mobileMoreOpen = false;
    this.onTabChange(tab);
  }

  /** Today-card year chip selected state (tapped year, else newest). */
  isTodayCardYearSelected(game: 'D1' | 'D2', year: number | string): boolean {
    const y = String(year);
    if (this.mobileFocusedActivityYear) {
      return this.mobileFocusedActivityYear.game === game && this.mobileFocusedActivityYear.year === y;
    }
    const first = (this.headerOnThisDayYears || [])[0];
    return !!first && first.game === game && String(first.year) === y;
  }

  /** Deduped year chip stays selected when either game's section for that year is focused. */
  isTodayYearChipSelected(year: number | string): boolean {
    const y = String(year);
    if (this.mobileFocusedActivityYear) {
      return this.mobileFocusedActivityYear.year === y;
    }
    const first = (this.todayYearChips || [])[0];
    return !!first && String(first.year) === y;
  }

  /** Today-card summary for the selected On This Day date (not career time). */
  get todayCardSummary(): { activityCount: number; yearCount: number; durationLabel: string } {
    const loading = !!this.loadingActivities?.[this.selectedDate] || !!this.profileLoadInProgress;
    if (loading) {
      return { activityCount: 0, yearCount: 0, durationLabel: '—' };
    }
    return summarizeTodayCard(
      this.groupedActivitiesByAccount,
      this.totalTimeForSelectedDate || 0,
      (s) => this.formatSecondsToHoursMinutes(s)
    );
  }

  get todayFeaturedMoment(): TodayFeaturedMoment | null {
    const loading = !!this.loadingActivities?.[this.selectedDate] || !!this.profileLoadInProgress;
    if (loading) return null;
    const playerName =
      this.dossierHeaderTitle ||
      this.selectedPlayers?.[0]?.displayName ||
      '';
    return pickTodayFeaturedMoment(this.groupedActivitiesByAccount, {
      getActivityName: (a, isD1) => this.getActivityName(a, isD1),
      getActivityType: (a, isD1) => {
        const ref = a?.activityDetails?.referenceId;
        const mode = a?.activityDetails?.mode;
        return this.manifest?.getActivityType?.(ref, mode, isD1) || '';
      },
      formatTime: (period) => this.formatTime(period),
      resolveThumb: (a, isD1) => this.getActivityImage(a, isD1),
      isFirstOrFlawless: (a, isD1) => {
        const id = String(a?.activityDetails?.instanceId || '');
        if ((this.anniversaryFirsts || []).some((f) => anniversaryMatchesActivity(f, id, isD1))) return true;
        return !!(a?.isFlawless || a?.firstFlawless || a?.isSoloFlawless || a?.isFirst);
      },
      firstKindLabel: (a, isD1) =>
        anniversaryPlatformKindLabel(this.anniversaryFirsts, a?.activityDetails?.instanceId, isD1),
      playerName,
    });
  }

  /** Flattened On This Day year cards for the header strip. */
  get headerOnThisDayYears(): Array<{
    year: number | string;
    season: string | null;
    game: 'D1' | 'D2';
    line: string;
  }> {
    const cards: Array<{
      year: number | string;
      season: string | null;
      game: 'D1' | 'D2';
      line: string;
    }> = [];
    for (const gameGroup of this.groupedActivitiesByAccount || []) {
      const game = (gameGroup.game === 'D1' ? 'D1' : 'D2') as 'D1' | 'D2';
      for (const yg of gameGroup.yearGroups || []) {
        const parts: string[] = [];
        for (const tg of yg.typeGroups || []) {
          const n = tg.activities?.length || 0;
          if (!n) continue;
          const name = String(tg.name || '').trim();
          // Manifest may still resolve names — never publish "Loading..." as settled copy.
          if (!name || name === 'Loading...' || name === 'Unknown Activity') continue;
          parts.push(n > 1 ? `${name} ×${n}` : name);
        }
        cards.push({
          year: yg.year,
          season: this.getSeasonForYear(game, yg.year),
          game,
          line: parts.slice(0, 2).join(' · ') || '—',
        });
      }
    }
    return cards.sort((a, b) => Number(b.year) - Number(a.year));
  }

  /**
   * Today-card year chips. One chip per year; the journal still lists D1 and D2
   * as separate year sections.
   */
  get todayYearChips(): Array<{
    year: number | string;
    season: string | null;
    game: 'D1' | 'D2';
    line: string;
  }> {
    return dedupeTodayYearChips(this.headerOnThisDayYears);
  }

  headerChipMeta(player: { displayName?: string; platform?: string; membershipId: string; membershipType: number; game?: 'D1' | 'D2' }): string {
    const key = this.getPlayerKey(player);
    const plat = (this.perPlatformStats || []).find((p) => p.accountKey === key);
    const count = plat?.totalActivities;
    const short = this.shortPlatformLabel(player.platform || plat?.platform || '');
    if (count == null) return short || '—';
    return `${short} · ${Number(count).toLocaleString()}`;
  }

  shortPlatformLabel(platform: string): string {
    switch ((platform || '').toLowerCase()) {
      case 'playstation':
      case 'psn':
        return 'PS';
      case 'xbox':
      case 'xboxlive':
        return 'XB';
      case 'steam':
        return 'Steam';
      case 'battle.net':
      case 'blizzard':
        return 'Battle.net';
      case 'stadia':
        return 'Stadia';
      case 'epic':
        return 'Epic';
      default:
        return platform || '';
    }
  }

  nudgeHeaderDate(deltaDays: number): void {
    const y = this.selectedYear ?? new Date().getFullYear();
    const d = new Date(y, this.selectedMonth - 1, this.selectedDay);
    d.setDate(d.getDate() + deltaDays);
    this.selectedYear = d.getFullYear();
    this.selectedMonth = d.getMonth() + 1;
    this.selectedDay = d.getDate();
    this.onDateSearch();
  }

  goHeaderToday(): void {
    const n = new Date();
    this.selectedYear = n.getFullYear();
    this.selectedMonth = n.getMonth() + 1;
    this.selectedDay = n.getDate();
    this.onDateSearch();
  }

  scrollToActivitiesList(): void {
    if (this.activeTab !== 'activities') {
      this.onTabChange('activities');
    }
    setTimeout(() => {
      document.querySelector('.destiny-year-block, .activities-glass-view')?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      });
    }, 50);
  }

  /** Jump to a year section from today-card chips (mobile Phase 1). */
  scrollToActivityYear(game: 'D1' | 'D2', year: number | string): void {
    const yearKey = String(year);
    this.mobileFocusedActivityYear = { game, year: yearKey };
    if (this.activeTab !== 'activities') {
      this.onTabChange('activities');
    }
    if (typeof this.isActivityGameCollapsed === 'function' && this.isActivityGameCollapsed(game)) {
      this.toggleActivityGameCollapsed?.(game);
    }
    if (typeof this.isActivityYearCollapsed === 'function' && this.isActivityYearCollapsed(game, yearKey)) {
      this.toggleActivityYearCollapsed?.(game, yearKey);
    }
    const sel = `[data-activity-year="${game}-${yearKey}"]`;
    const prefersReduce =
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    setTimeout(() => {
      document.querySelector(sel)?.scrollIntoView({
        behavior: prefersReduce ? 'auto' : 'smooth',
        block: 'start',
      });
    }, 80);
  }

  /**
   * Gets the count of completed accounts
   */
  public getCompletedCount(): number {
    return this.accountLoadingStatuses.filter(s => s.status === 'complete').length;
  }
  public getOverallProgress(): number {
    const fromAccounts =
      this.accountLoadingStatuses.length === 0
        ? 0
        : Math.round(
            (this.getCompletedCount() / this.accountLoadingStatuses.length) * 100
          );
    const lp = this.loadingProgress;
    // Date/activity fetch uses loadingProgress — keep engram seams moving during that phase.
    if (lp && lp.total > 0) {
      const fromSteps = Math.round((lp.current / lp.total) * 100);
      return Math.max(fromAccounts, Math.min(100, fromSteps));
    }
    return fromAccounts;
  }

  /** Returns the profile currently being loaded (not complete) for display in the loading modal */
  public getCurrentLoadingProfile(): { displayName: string; platform: string } | null {
    const loading = this.accountLoadingStatuses.find(s => s.status !== 'complete' && s.status !== 'error');
    return loading ? { displayName: loading.displayName, platform: loading.platform } : null;
  }
  public continueInBackground(): void {
    // Deprecated: replaced by passive notice. Keep no-op for safety.
    this.showLoadingModal = true;
  }

  /**
   * Batched UI update to prevent excessive re-renders during progressive loading
   */
  protected scheduleBatchedUpdate(): void {
    if (this.pendingActivityUpdates) {
      return; // Already scheduled
    }

    this.pendingActivityUpdates = true;
    
    if (this.updateBatchTimer) {
      clearTimeout(this.updateBatchTimer);
    }

    this.updateBatchTimer = setTimeout(() => {
      this.performBatchedUpdate();
    }, this.BATCH_UPDATE_DELAY);
  }
  protected performBatchedUpdate(): void {
    if (!this.pendingActivityUpdates) {
      return;
    }

    // Update the activities display
    this.processAndGroupActivities();
    this.cdr.detectChanges();
    
    // Reset flags
    this.pendingActivityUpdates = false;
    this.updateBatchTimer = null;
  }
  protected async hydrateFromOfflineArchive(): Promise<void> {
    await this.archiveExportFlow.hydrateFromOfflineArchive(this.asArchiveExportFlowHost());
  }
  async saveForOfflineOnDevice(includePgcr = true): Promise<void> {
    await this.archiveExportFlow.runArchiveExport(
      this.asArchiveExportFlowHost(),
      'prepare',
      includePgcr
    );
  }
  async buildOfflineArchive(includePgcr = true): Promise<void> {
    await this.archiveExportFlow.runArchiveExport(
      this.asArchiveExportFlowHost(),
      'download',
      includePgcr
    );
  }
  async buildHtmlArchiveReport(): Promise<void> {
    await this.archiveExportFlow.buildHtmlArchiveReport(this.asArchiveExportFlowHost());
  }
  async updateOfflineArchive(): Promise<void> {
    await this.archiveExportFlow.updateOfflineArchive(this.asArchiveExportFlowHost());
  }
  async onArchiveFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) {
      return;
    }
    try {
      await this.archiveExportFlow.importArchiveFile(this.asArchiveExportFlowHost(), file);
    } finally {
      input.value = '';
    }
  }
  exitOfflineArchive(): void {
    this.archiveService.exitOfflineMode();
    this.showOfflineDeviceReady = false;
    window.location.reload();
  }
  dismissOfflineReadyBanner(): void {
    this.dismissOfflineDeviceReady = true;
    this.cdr.detectChanges();
  }
  toggleArchiveBackupOptions(): void {
    this.showArchiveBackupOptions = !this.showArchiveBackupOptions;
    this.cdr.detectChanges();
  }
  triggerArchiveImport(): void {
    document.getElementById('archive-import-input')?.click();
  }

  /** While in offline mode: reach out to Bungie, sync archived accounts, refresh archive in place. */
  async checkForArchiveUpdates(): Promise<void> {
    await this.archiveExportFlow.checkForArchiveUpdates(this.asArchiveExportFlowHost());
  }

  protected scheduleAfterBrowseReady(fn: () => void): void {
    scheduleAfterReady(
      () => {
        if (this.showLoadingModal) return false;
        // Null/undefined = idle. A stuck leftover progress object must not block
        // Firsts solos / flawless / clear-count side work forever.
        const p = this.loadingProgress;
        if (!p) return true;
        if (typeof p.current === 'number' && typeof p.total === 'number' && p.total > 0 && p.current >= p.total) {
          this.loadingProgress = null;
          return true;
        }
        return false;
      },
      fn
    );
  }

  onSearchInput(value: string): void {
    this.searchTerm$.next(value);
    this.errorMessage = searchModeErrorMessage({
      addMode: this.addMode,
      selectedPlayersLength: this.selectedPlayers.length,
      searchUsername: value,
    });
  }

  handleSearchEnter(event: Event): void {
    event.preventDefault();
    this.addSearchChip();
  }

  addSearchChip(): void {
    const result = addSearchChip(this.searchChips, this.searchUsername);
    if (!result) return;
    this.searchChips = result.chips;
    this.searchUsername = result.value;
    this.errorMessage = '';
  }

  removeSearchChip(index: number): void {
    this.searchChips = removeSearchChip(this.searchChips, index);
  }

  async selectAllPlayersInModal() {
    this.modalSelectedPlayers.clear();
    for (const player of this.collectAllModalPlayers()) {
      if (player.hasGames === false) continue;
      this.modalSelectedPlayers.add(this.getPlayerKey(player));
    }
    this.cdr.detectChanges();
  }

  searchAccountMeta(player: PlayerSearchDisplay): string {
    return formatSearchAccountMeta({
      game: player.game,
      platform: player.platform || this.getPlatformName(player.membershipType),
      hasGames: player.hasGames,
      archiveGameCount: player.archiveGameCount,
    });
  }

  protected collectAllModalPlayers(): PlayerSearchDisplay[] {
    return collectModalSearchPlayers({
      crossSavePlayer: this.crossSavePlayer,
      d2SearchResults: this.d2SearchResults,
      d1SearchResults: this.d1SearchResults,
    });
  }

  async addSelectedToFavorites() {
    const selectedPlayers = filterModalSelectedPlayers(
      this.collectAllModalPlayers(),
      this.modalSelectedPlayers,
      (p) => this.getPlayerKey(p)
    );
    const favorites = buildFavoriteAccountsFromPlayers(
      selectedPlayers,
      (a) => this.getFavoriteKey(a)
    );
    for (const fav of favorites) {
      await this.addFavorite(fav);
    }
  }

  clearModalSelection() {
    this.modalSelectedPlayers.clear();
    this.cdr.detectChanges();
  }

  openPlatformPicker(): void {
    this.mergeFavoriteAccountsIntoModalSearch();
    this.preselectDefaultModalAccounts();
    this.showPlatformPicker = true;
    this.cdr.detectChanges();
  }

  /** Ensure saved favorites appear in the picker even if missing from last search. */
  protected mergeFavoriteAccountsIntoModalSearch(): void {
    const merged = mergeFavoritesIntoModalSearchLists(
      {
        crossSavePlayer: this.crossSavePlayer,
        d2SearchResults: this.d2SearchResults || [],
        d1SearchResults: this.d1SearchResults || [],
      },
      this.favoriteAccounts || [],
      (p) => this.getPlayerKey(p)
    );
    this.crossSavePlayer = merged.crossSavePlayer;
    this.d2SearchResults = merged.d2SearchResults;
    this.d1SearchResults = merged.d1SearchResults;
  }

  protected preselectDefaultModalAccounts(): void {
    const favoriteKeys = (this.favoriteAccounts || []).map((f) =>
      this.getFavoriteKey({
        membershipId: f.membershipId,
        game: f.game,
        membershipType: f.membershipType,
      })
    );
    this.modalSelectedPlayers = preselectDefaultModalAccounts({
      crossSavePlayer: this.crossSavePlayer,
      d1SearchResults: this.d1SearchResults,
      d2SearchResults: this.d2SearchResults,
      getPlayerKey: (p) => this.getPlayerKey(p),
      favoriteKeys,
    });
  }

  /**
   * Mark leftover non-terminal loading rows as error so a seeded
   * fetching-profile status cannot block decrypt reveal forever.
   */
  public terminalizeOrphanFetchingStatuses(): void {
    const map = this.accountLoadingStatus || new Map();
    let changed = false;
    for (const [key, status] of map.entries()) {
      if (!status || status.status === 'complete' || status.status === 'error') continue;
      map.set(key, {
        ...status,
        status: 'error',
        message: status.message || 'Load did not finish',
        timestamp: new Date(),
      });
      changed = true;
    }
    if (!changed) return;
    this.accountLoadingStatuses = Array.from(map.values());
    this.tryRevealDecryptLanding();
    this.cdr?.markForCheck?.();
  }

  expandSearchPanel(): void {
    this.searchPanelExpanded = true;
  }

  collapseSearchPanel(): void {
    this.searchPanelExpanded = false;
    this.inlineDecryptSearchOpen = null;
  }

  /**
   * Open add-account search from + Decrypt another.
   * The dossier search bar is rendered after the account cards, so on a normal
   * desktop viewport it can land just below the fold. If that bar is fully on
   * screen, focus it. Otherwise replace the clicked button with the same field.
   */
  onMobileDecryptAnotherClick(): void {
    if (this.searchPanelExpanded) {
      this.collapseSearchPanel();
      this.closeMobileAccountMenu();
      return;
    }
    this.onDecryptAnotherClick('mobile');
  }

  onDecryptAnotherClick(source: 'desktop' | 'mobile'): void {
    const scrollX = typeof window !== 'undefined' ? window.scrollX : 0;
    const scrollY = typeof window !== 'undefined' ? window.scrollY : 0;

    if (this.searchPanelExpanded && this.isDossierSearchFullyVisible()) {
      this.revealExistingDecryptSearch(source, scrollX, scrollY);
      return;
    }

    this.inlineDecryptSearchOpen = null;
    this.searchPanelExpanded = true;
    this.cdr.detectChanges();

    if (this.isDossierSearchFullyVisible()) {
      this.revealExistingDecryptSearch(source, scrollX, scrollY);
      return;
    }

    this.searchPanelExpanded = false;
    this.inlineDecryptSearchOpen = source;
    if (source === 'mobile') {
      this.mobileAccountMenuOpen = true;
    }
    this.cdr.detectChanges();
    this.focusSearchInput('.dc-decrypt-another-inline input[aria-label="Destiny username"]');
    this.restoreScroll(scrollX, scrollY);
  }

  closeInlineDecryptSearch(): void {
    if (!this.inlineDecryptSearchOpen) return;
    this.inlineDecryptSearchOpen = null;
    this.cdr.detectChanges();
  }

  onInlineDecryptSearchFocusOut(event: FocusEvent): void {
    const root = event.currentTarget;
    if (!(root instanceof HTMLElement)) return;
    const next = event.relatedTarget;
    if (next instanceof Node && root.contains(next)) return;
    if ((this.searchUsername || '').trim() || this.searchChips.length > 0) return;
    if (this.loading['search']) return;
    this.closeInlineDecryptSearch();
  }

  private revealExistingDecryptSearch(
    source: 'desktop' | 'mobile',
    scrollX: number,
    scrollY: number
  ): void {
    this.inlineDecryptSearchOpen = null;
    this.searchPanelExpanded = true;
    if (source === 'mobile') {
      this.closeMobileAccountMenu();
    }
    this.cdr.detectChanges();
    this.focusSearchInput('.dc-dossier-hdr__search input[aria-label="Destiny username"]');
    this.restoreScroll(scrollX, scrollY);
  }

  private isDossierSearchFullyVisible(): boolean {
    if (typeof document === 'undefined') return false;
    const panel = document.querySelector('.dc-dossier-hdr__search');
    if (!(panel instanceof HTMLElement)) return false;
    const rect = panel.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    return (
      rect.top >= 0 &&
      rect.left >= 0 &&
      rect.bottom <= window.innerHeight &&
      rect.right <= window.innerWidth
    );
  }

  private focusSearchInput(selector: string): void {
    if (typeof document === 'undefined') return;
    const input = document.querySelector(selector);
    if (input instanceof HTMLInputElement) {
      input.focus();
    }
  }

  private restoreScroll(scrollX: number, scrollY: number): void {
    if (typeof window === 'undefined') return;
    if (window.scrollX !== scrollX || window.scrollY !== scrollY) {
      window.scrollTo(scrollX, scrollY);
    }
  }

  isPlayerSelected(player: PlayerSearchDisplay): boolean {
    return this.modalSelectedPlayers.has(this.getPlayerKey(player));
  }

  togglePlayerSelection(player: PlayerSearchDisplay, event?: Event) {
    event?.stopPropagation();
    event?.preventDefault();
    this.modalSelectedPlayers = toggleInSet(
      this.modalSelectedPlayers,
      this.getPlayerKey(player)
    );
    this.showPlatformPicker = true;
    this.cdr.markForCheck();
  }

  getSelectedCount(): number {
    return this.modalSelectedPlayers.size;
  }

  get d2ModalAccounts(): PlayerSearchDisplay[] {
    return this.d2SearchResults.filter((p) => !p.isCrossSavePrimary);
  }

  getTotalCount(): number {
    return this.collectAllModalPlayers().length;
  }

  async loadSelectedPlayers() {
    await this.modalPlayerLoad.loadSelectedPlayers(buildModalPlayerLoadHost(this));
  }

  dismissGetStartedBanner(): void {
    this.hideGetStartedBanner = true;
    if (typeof localStorage !== 'undefined') localStorage.setItem(HIDE_GET_STARTED_KEY, 'true');
  }

  async exportBreakdownToExcel(): Promise<void> {
    await this.exportShareFlow.exportBreakdownToExcel(this.asExportShareFlowHost());
  }

  async exportActivities(): Promise<void> {
    await this.exportShareFlow.exportActivities(this.asExportShareFlowHost());
  }

  openExportOptionsDialog() {
    this.exportShareFlow.openExportOptionsDialog(this.asExportShareFlowHost());
  }

  async handleExportOptions(options: ExportOptionsChoice) {
    await this.exportShareFlow.handleExportOptions(this.asExportShareFlowHost(), options);
  }

  async refreshTitles() {
    await this.exportShareFlow.refreshTitles(this.asExportShareFlowHost());
  }

  async debugTitles() {
    console.log('[Titles] Starting debug...');
    await this.titleService.debugAllTitles();
  }

  private getMainD2Player() {
    return (
      this.selectedPlayers.find((p) => !this.isD1Player(p) && p.isPrimary) ||
      this.crossSavePlayer ||
      this.selectedPlayers.find((p) => !this.isD1Player(p))
    );
  }

  getMainMembershipId(): string {
    return this.getMainD2Player()?.membershipId || '';
  }

  getMainMembershipType(): number {
    return Number(this.getMainD2Player()?.membershipType) || 0;
  }

  /** Copy the settled IndexedDB career Active total onto the dossier fields. */
  syncCareerActiveFromAccountStats(): void {
    const career = this.careerActiveScope();
    const settled = career.seconds != null;
    this.breakdownActiveTimeSeconds = career.seconds == null ? 0 : career.seconds;
    this.breakdownActiveDurationIncomplete = settled && career.atLeast;
  }

  async loadActivityBreakdown(options?: { preserveView?: boolean }): Promise<void> {
    if ((this.selectedPlayers || []).length === 0) return;
    const preserve = !!options?.preserveView && (this.activityBreakdownGroups?.length || 0) > 0;
    if (!preserve) {
      this.loadingActivityBreakdown = true;
    }
    // All-years dossier Active time comes from the same lean unified source as
    // the year chart, even when the Breakdown tab is not open. Do not scan IDB
    // again, and do not apply a selected-year slice to the dossier total.
    try {
      if (this.timeStoryService && this.timeStoryScopes?.length) {
        const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        this.tyraInsightPending = true;
        const view = await this.timeStoryService.getUnifiedView(
          this.timeStoryScopes,
          this.getBreakdownIdentityByMembership(),
          timeZone
        );
        // Chart totals stay on the time-story view. Career Active comes from
        // settled per-account IndexedDB activity-time sums, not this chart.
        this.syncCareerActiveFromAccountStats();
        // Insight snapshot: already built with the unified view — no extra walk.
        this.tyraInsightEras = view.eras || [];
        this.tyraInsightYearBarsByGame = view.yearBarsByGame
          ? {
              D1: view.yearBarsByGame.D1
                ? { years: view.yearBarsByGame.D1.years || [] }
                : undefined,
              D2: view.yearBarsByGame.D2
                ? { years: view.yearBarsByGame.D2.years || [] }
                : undefined,
            }
          : null;
        this.tyraInsightDayRollup = view.dayRollup || null;
        this.tyraStoryRecords = view.records || null;
        // All-years rows for idea 10 (independent of the year filter UI).
        try {
          this.tyraAllYearsBreakdownRows =
            this.timeStoryService.countRowsForYear(view.records || [], 'all', timeZone) || null;
        } catch {
          /* keep prior snapshot */
        }
        this.tyraInsightPending = false;
        // Story rosters + partners from already-built summaries (not on panel open).
        void this.ensureTyraStoryPlayedWith(view.records || []);
      } else {
        this.syncCareerActiveFromAccountStats();
        this.tyraInsightEras = null;
        this.tyraInsightYearBarsByGame = null;
        this.tyraInsightDayRollup = null;
        this.tyraAllYearsBreakdownRows = null;
        this.tyraStoryRecords = null;
        this.tyraStoryRosters = null;
        this.tyraInsightPending = false;
      }
    } catch (err) {
      console.error('[ActivityBreakdown] Failed to refresh Active time', err);
      this.tyraInsightPending = false;
    } finally {
      // Active-time fetch is done; type cards arrive via onUnifiedYearView.
      // Never leave this flag stuck true after the mixin returns.
      this.loadingActivityBreakdown = false;
      this.publishTyraNotesContext();
      this.cdr.markForCheck();
    }
  }

  /**
   * Prefetch D2 raid rosters for Tyra stories (read-only /played-with/rosters).
   * Never calls /played-with/stats (that can enqueue a build). Never walks local PGCR
   * as a fallback scan — only reads the browser PGCR cache for already-known reports.
   * One in-flight fetch per lookup; stale responses are dropped.
   */
  protected ensureTyraStoryPlayedWith(records: UnifiedBreakdownSource[]): void {
    const lookupKey = FireteamStatsService.lookupKey(this.selectedPlayers || []);
    if (!lookupKey) return;
    if (this.tyraStoryFetchKey === lookupKey && this.tyraStoryRosters) {
      return;
    }
    if (this.tyraStoryFetchInflight && this.tyraStoryFetchKey === lookupKey) {
      return;
    }
    this.tyraStoryFetchKey = lookupKey;
    const run = this.runTyraStoryRosterFetch(lookupKey, records || []);
    this.tyraStoryFetchInflight = run.finally(() => {
      if (this.tyraStoryFetchInflight === run) this.tyraStoryFetchInflight = null;
    });
  }

  private async runTyraStoryRosterFetch(
    lookupKey: string,
    records: UnifiedBreakdownSource[]
  ): Promise<void> {
    try {
      const d2Ids = (this.selectedPlayers || [])
        .filter((p) => (p.game || 'D2') !== 'D1' && p.membershipId)
        .map((p) => String(p.membershipId));
      if (!d2Ids.length) return;

      const activities = tyraStoryActivitiesFromRecords(records || []);
      const raidIds = tyraStoryRaidInstanceIds(activities);
      if (!raidIds.length || !this.pgcrApiService?.fetchPlayedWithRosters) {
        if (this.tyraStoryFetchKey === lookupKey) this.publishTyraNotesContext();
        return;
      }

      const chunkSize = 120;
      const merged: Record<string, PlayedWithInstanceRoster> = {};
      for (let i = 0; i < raidIds.length; i += chunkSize) {
        if (this.tyraStoryFetchKey !== lookupKey) return; // stale
        const chunk = raidIds.slice(i, i + chunkSize);
        const resp = await this.pgcrApiService.fetchPlayedWithRosters({
          membershipIds: d2Ids,
          instanceIds: chunk,
        });
        if (!resp || resp.pending) break;
        Object.assign(merged, resp.rosters || {});
      }

      // Publish archive rosters first so lookup / panel stay responsive.
      if (this.tyraStoryFetchKey !== lookupKey) return;
      this.tyraStoryRosters = tyraStoryRostersFromApi(merged);
      this.publishTyraNotesContext();
      this.cdr.markForCheck();

      // Fill unknown post-archive raids from the browser PGCR cache only (no Bungie).
      // Deferred off the lookup path — never scan IndexedDB on the main thread mid-load.
      const unknownIds = raidIds.filter(
        id => !merged[id] || merged[id].state === 'unknown'
      );
      if (unknownIds.length && this.pgcrCacheService?.getBatch) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        if (this.tyraStoryFetchKey !== lookupKey) return;
        const own = new Set(d2Ids);
        const periodByIid = new Map(
          activities.filter(a => a.game === 'D2').map(a => [a.instanceId, a.period])
        );
        let filled = false;
        for (let i = 0; i < unknownIds.length; i += 400) {
          if (this.tyraStoryFetchKey !== lookupKey) return;
          const chunk = unknownIds.slice(i, i + 400);
          const batch = await this.pgcrCacheService.getBatch(chunk);
          for (const id of chunk) {
            const pgcr = batch.get(id);
            if (!pgcr) continue;
            const classified = classifyRaidRosterFromPgcr(
              pgcr,
              own,
              periodByIid.get(id) || null
            );
            if (classified.state === 'unknown') continue;
            if (classified.state === 'solo') {
              merged[id] = { state: 'solo', names: [] };
            } else {
              merged[id] = {
                state: 'with',
                names: classified.names.map((displayName: string) => ({
                  displayName,
                  membershipId: '',
                })),
              };
            }
            filled = true;
          }
          await new Promise<void>(resolve => setTimeout(resolve, 0));
        }
        if (filled && this.tyraStoryFetchKey === lookupKey) {
          this.tyraStoryRosters = tyraStoryRostersFromApi(merged);
          this.publishTyraNotesContext();
          this.cdr.markForCheck();
        }
      }
      // Panel open after archive+cache: Bungie-fill remaining post-archive unknowns.
      if (
        this.tyraStoryFetchKey === lookupKey &&
        this.tyra?.panelOpen?.() &&
        !this.timeStorySyncInProgress
      ) {
        void this.fillTyraUnknownPostArchiveRaids();
      }
    } catch {
      /* stories stay silent on partner sentences */
    }
  }


  /** True while account history is still being written (deep link, select, or favorites). */
  get timeStorySyncInProgress(): boolean {
    if (this.profileLoadInProgress) return true;
    if (!(this.selectedPlayers || []).length) return false;
    const statuses = this.accountLoadingStatuses || [];
    if (!statuses.length) return true;
    return statuses.some(s => s.status !== 'complete' && s.status !== 'error');
  }

  get timeStoryEffectiveGame(): EffectiveGame {
    return effectiveGame(this.timeStorySelectedPlayers, 'Both');
  }


  get timeStorySelectedPlayers(): PlayerSearchDisplay[] {
    const keys = this.siteAccountFilterKeys;
    let players = this.selectedPlayers || [];
    if (keys.length) {
      const set = new Set(keys);
      players = players.filter((p) => set.has(this.getPlayerKey(p)));
    }
    return players;
  }

  get timeStoryScopes(): BreakdownMembershipScope[] {
    const game = this.timeStoryEffectiveGame;
    const seen = new Set();
    const scopes: BreakdownMembershipScope[] = [];
    for (const player of this.timeStorySelectedPlayers) {
      const playerGame = player.game === 'D1' ? 'D1' : 'D2';
      if (game !== 'Both' && playerGame !== game) continue;
      // Canonical account key so D1/D2 and platforms stay distinct in the header scope.
      const key = this.getPlayerKey(player);
      if (seen.has(key)) continue;
      seen.add(key);
      scopes.push({ membershipId: player.membershipId, game: playerGame });
    }
    return scopes;
  }

  get timeStoryAccountChips(): Array<{ displayName?: string; platform: string; game: 'D1' | 'D2' }> {
    return this.timeStoryScopes.map((scope) => {
      const player = this.timeStorySelectedPlayers.find(
        (p) => p.membershipId === scope.membershipId && (p.game === 'D1' ? 'D1' : 'D2') === scope.game
      );
      const displayName = (player?.displayName || player?.bungieGlobalDisplayName || '').trim() || undefined;
      return { displayName, platform: player?.platform || 'Unknown', game: scope.game };
    });
  }

  get timeStoryFilterLabel(): string {
    const group = this.timeStoryGroupFilter;
    const groupLabel = group && isTimeStoryGroupId(group) ? TIME_STORY_GROUP_LABELS[group] : '';
    if (this.timeStoryYearFilter && groupLabel) {
      return `${this.timeStoryYearFilter} · ${groupLabel}`;
    }
    if (this.timeStoryYearFilter) return String(this.timeStoryYearFilter);
    return groupLabel;
  }

  async openTimeStoryGroup(_event: { group: string; year: number }): Promise<void> {
    // Year+group results now open inside Hours. If an older single-day Activities
    // drilldown left filters behind, clear them so daily Activities stays unfiltered.
    if (this.timeStoryGroupFilter || this.timeStoryYearFilter != null) {
      await clearTimeStoryDrilldownOnHost(this.asTimeStoryOpenGroupHost());
      this.updateUrlForPermalink();
    }
  }

  async clearTimeStoryGroupFilter(): Promise<void> {
    await clearTimeStoryDrilldownOnHost(this.asTimeStoryOpenGroupHost());
    this.updateUrlForPermalink();
  }

  private asTimeStoryOpenGroupHost(): TimeStoryOpenGroupHost {
    const c = this;
    return {
      getSelectedDate: () => c.selectedDate,
      setSelectedDate: date => c.validateAndSetDate(date),
      getTimeStoryDateBeforeFilter: () => c.timeStoryDateBeforeFilter,
      setTimeStoryDateBeforeFilter: date => {
        c.timeStoryDateBeforeFilter = date;
      },
      getTimeStoryGroupFilter: () => c.timeStoryGroupFilter,
      getTimeStoryYearFilter: () => c.timeStoryYearFilter,
      setTimeStoryGroupFilter: group => {
        c.timeStoryGroupFilter = group;
      },
      setTimeStoryYearFilter: year => {
        c.timeStoryYearFilter = year;
      },
      clearFilteredActivitiesCache: () => c.filteredActivitiesCache.clear(),
      changeToActivitiesTab: () => c.onTabChange('activities'),
      loadActivities: force => c.loadAllFilteredActivities(force),
      fetchYearActivities: async (year, timeZone) => {
        const { start, end } = localYearWindow(year, timeZone);
        const startDate = new Date(start);
        const endInclusive = new Date(Date.parse(end) - 1);
        const rows = [];
        for (const scope of c.timeStoryScopes || []) {
          const fetched = await c.activityDb.getActivitiesInDateRange(
            scope.membershipId,
            startDate,
            endInclusive,
            scope.game
          );
          const player = (c.timeStorySelectedPlayers || []).find(
            p => p.membershipId === scope.membershipId && (p.game === 'D1' ? 'D1' : 'D2') === scope.game
          );
          const charIds = player
            ? (c.characters[c.getPlayerKey(player)] || []).map(getCharacterId).filter(Boolean)
            : [];
          const wanted = new Set(charIds);
          for (const row of fetched) {
            if (wanted.size && row.characterId && !wanted.has(row.characterId)) continue;
            rows.push(row);
          }
        }
        return rows;
      },
      classify: activity => {
        if (!isStoredActivityRow(activity)) return null;
        return c.activityBreakdownService.timeStoryGroupForActivity(activity);
      },
      allowedGames: () => [...new Set((c.timeStoryScopes || []).map(scope => scope.game))],
      timeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
      detectChanges: () => c.cdr.detectChanges(),
    };
  }

  async onTabChange(
    tab:
      | 'activities'
      | 'firsts'
      | 'titles'
      | 'accomplishments'
      | 'breakdown'
      | 'heatmap'
      | 'playedWith'
      | 'timeStory'
      | 'yearInReview'
  ) {
    await this.playerSearchTabChange.onTabChange(
      build_asPlayerSearchTabChangeHost(this),
      tab
    );
    this.publishTyraNotesContext();
  }

  /** Open Year in Review at an explicit year (panel teaser / deep link). */
  openYearInReview(year?: number | null): void {
    if (year != null && Number.isFinite(Number(year))) {
      this.yearInReviewSelectedYear = Number(year);
    }
    void this.onTabChange('yearInReview');
  }

  protected async ensureTitlesLoadedForTab(): Promise<void> {
    await this.titlesTabLoad.ensureTitlesLoadedForTab(this.asTitlesTabLoadHost());
  }

  async loadTitlesForPlayer(player: PlayerSearchDisplay): Promise<void> {
    await this.titlesTabLoad.loadTitlesForPlayer(this.asTitlesTabLoadHost(), player);
  }

  get d2Players(): PlayerSearchDisplay[] {
    return this.selectedPlayers.filter((p) => p.game === 'D2');
  }

  async shareDailyView(): Promise<void> {
    await this.exportShareFlow.shareDailyView(this.asExportShareFlowHost());
  }

  clearFirstEverActivitiesCache(): void {
    this.firstEverActivities = {};
    this.firstEverActivity = undefined;
    if (this.firstActivityService) {
      this.firstActivityService.clearCache();
    }
  }

  protected updateUrlForPermalink() {
    this.location.replaceState(
      buildSharePermalinkUrl({
        date: this.selectedDate,
        players: this.selectedPlayers,
        textView: this.textView.enabled(),
      })
    );
  }

  async copyDataToClipboard() {
    await this.exportShareFlow.copyDataToClipboard(this.asExportShareFlowHost());
  }

  async exportCurrentDate() {
    await this.exportShareFlow.exportCurrentDate(this.asExportShareFlowHost());
  }

  async captureScreenshot() {
    await this.exportShareFlow.captureScreenshot(this.asExportShareFlowHost());
  }

  protected showSuccessMessage(message: string) {
    showSuccessMessageUtil(message);
  }

  protected clearFilteredActivitiesCache(): void {
    this.filteredActivitiesCache.clear();
  }

  openExternalPGCR(activity: ActivityHistory, isD1: boolean, event?: MouseEvent): void {
    openExternalPgcrUtil(activity, isD1, event, {
      selectedPlayers: this.selectedPlayers,
      activeTab: this.activeTab,
      getActivityName: (a, d1) => this.getActivityName(a, d1),
      openPgcrLiteFromActivity: (a, d1, name) =>
        this.pgcrModalService.openPgcrLiteFromActivity(a, d1, name),
      openFullPgcrInNewTab: (id, d1) => this.openFullPgcrInNewTab(id, d1),
    });
  }

  protected override openFullPgcrInNewTab(instanceId: string | number, isD1: boolean): void {
    openFullPgcrInNewTabUtil(instanceId, isD1);
  }

  handleImageError(event: Event, _isD1: boolean): void {
    handleActivityImageError(event);
  }

  async clearAllActivitiesFromDb() {
    if (
      !confirm(
        'Are you sure you want to clear all activities from the database? This cannot be undone.'
      )
    ) {
      return;
    }
    await this.activityDb.clearAllActivities();
    resetAfterClearAllActivitiesFn(this);
    alert('All activities have been cleared from the database.');
  }

  onDateSearch() {
    // Date bar moved — refresh Tyra Today notes (assembling until browse settles).
    this.publishTyraNotesContext();
    this.onDateSelect(this.selectedMonth.toString(), this.selectedDay.toString());
  }

  openExternalPGCRFromStored(activity: ActivityHistory | null | undefined, _event?: MouseEvent) {
    if (!activity) return;
    const instanceId = activity.activityDetails?.instanceId;
    if (!instanceId) return;
    if (this.activeTab === 'firsts') {
      this.pgcrModalService.openPgcrLiteFromStored(activity, false);
      return;
    }
    this.openExternalPGCR(activity, false);
  }

  protected onVisibilityChange(): void {
    onVisibilityChangeFn(this);
  }

  dismissBackgroundLoadingTip(): void {
    this.showBackgroundLoadingTip = false;
    this.cdr.markForCheck();
  }

  /** True when pointer-down started on the overlay (not the panel) — avoids close-on-reflow. */
  protected modalBackdropArmed = false;

  onModalOverlayPointerDown(event: Event): void {
    this.modalBackdropArmed = event.target === event.currentTarget;
  }

  closeModalOnBackdrop(event: Event): void {
    closeModalOnBackdropFn(this, event);
  }

  protected handleEscapeKey(): void {
    if (
      this.inlineDecryptSearchOpen &&
      !this.showPlatformPicker &&
      !this.showFavoritesModal &&
      !this.showExportDialog
    ) {
      this.closeInlineDecryptSearch();
      return;
    }
    handleEscapeKeyFn(this);
  }

  protected handleEnterKey(event: KeyboardEvent): void {
    handleEnterKeyFn(this, event);
  }

  protected handleTabKey(event: KeyboardEvent): void {
    handleTabKeyFn(this, event);
  }

  protected trapFocusInModal(event: KeyboardEvent): void {
    trapFocusInModal(event);
  }

  protected focusFirstElementInModal(modalSelector: string): void {
    focusFirstElementInModal(modalSelector);
  }

  protected clearModalFocus(): void {
    clearModalFocusToSearch();
  }

  openFavoritesModal(): void {
    this.showFavoritesModal = true;
    this.focusFirstElementInModal('.modal.show');
  }

  /** Gate ★ Favorites — modal only; never auto-load profiles. */
  onEngramFavorites(): void {
    this.dismissFavoritesPrompt();
    void this.loadFavorites().then(() => this.openFavoritesModal());
  }

  /** Opening the gold search panel: clear any favorites prompt so search stays first. */
  onEngramSearchPanelOpen(): void {
    this.decryptLanding.openSearchPanel();
    this.dismissFavoritesPrompt();
    this.cdr.markForCheck();
  }

  confirmClearData(): void {
    if (confirm(CLEAR_CACHED_DATA_CONFIRM_MESSAGE)) {
      this.clearAllActivitiesFromDb();
    }
  }

  async loadFavorites() {
    this.favoriteAccounts = await this.activityDb.getFavorites();
    this.cdr.detectChanges();
  }

  async loadAndDisplayFavorites() {
    await this.loadFavorites();
    // Engram / hard-light gate is the cold-open entry: never auto-load or banner-prompt
    // favorites over search. ★ Favorites on the gate remains opt-in.
    if (this.decryptLanding?.hardlightEnabled?.()) {
      this.showFavoritesLoadPrompt = false;
    } else {
      this.showFavoritesLoadPrompt =
        this.favoriteAccounts.length > 0 && this.selectedPlayers.length === 0;
    }
    this.cdr.detectChanges();
  }

  async confirmLoadFavorites(): Promise<void> {
    this.showFavoritesLoadPrompt = false;
    if (this.favoriteAccounts.length === 0) {
      return;
    }
    await this.loadMultipleFavorites(this.favoriteAccounts);
  }

  dismissFavoritesPrompt(): void {
    this.showFavoritesLoadPrompt = false;
    this.cdr.detectChanges();
  }

  stopProfileLoading(): void {
    applyStopProfileLoadingFlags(this);
    // Hard-light gate: don't bounce into a favorites prompt after Stop — search stays available.
    if (this.decryptLanding?.hardlightEnabled?.()) {
      this.showFavoritesLoadPrompt = false;
    }
    this.clearAllPlayers();
    this.syncActivityStore();
    this.cdr.detectChanges();
  }

  async showCachedDataInstantly(player: PlayerSearchDisplay, playerKey: string): Promise<boolean> {
    return this.cachedActivityHydrate.showCachedDataInstantly(
      {
        setPlayerActivities: (key: string, activities: ActivityWithMembership[]) => {
          this.activities[key] = activities;
        },
        loadAllFilteredActivities: (force: boolean) => this.loadAllFilteredActivities(force),
      },
      player,
      playerKey
    );
  }

  async loadMultipleFavorites(favorites: FavoriteAccount[]) {
    await this.favoritesLoad.loadMultipleFavorites(this.asFavoritesLoadHost(), favorites);
  }

  isFavorite(player: FavoriteIdentity): boolean {
    return isFavoriteAccount(this.favoriteAccounts, player);
  }

  protected applyPlayersParamFromUrl(playersParam: string): void {
    const parsed = parsePlayersParam(playersParam);
    if (parsed && parsed.length > 0) {
      this.pendingPlayerData = parsed;
      return;
    }
    if (playersParam) {
      console.warn('Invalid player data in URL (could not JSON.parse after decode attempts)');
    }
  }

  protected applyPermalinkDate(dateParam: string | null | undefined): void {
    const parsed = parsePermalinkDateParam(dateParam);
    if (!parsed) return;
    this.selectedYear = parsed.year;
    this.selectedMonth = parsed.month;
    this.selectedDay = parsed.day;
    this.selectedDate = parsed.date;
  }

  async loadPlayersFromUrlData(playerData: UrlPlayerPayload[]) {
    this.urlRestoreInFlight = true;
    try {
      await this.favoritesLoad.loadPlayersFromUrlData(this.asFavoritesLoadHost(), playerData);
    } finally {
      this.urlRestoreInFlight = false;
    }
  }

  async toggleFavorite(player: PlayerSearchDisplay) {
    if (this.isFavorite(player)) {
      await this.removeFavorite(player.membershipId, player.game);
    } else {
      await this.addFavorite(player);
    }
  }

  async addFavorite(player: PlayerSearchDisplay) {
    const favorite = buildFavoriteAccountFromPlayer(player, (a) => this.getFavoriteKey(a));
    await this.activityDb.addFavorite(favorite);
    await this.loadFavorites();
  }

  async removeFavorite(
    membershipId: string,
    game: 'D1' | 'D2',
    membershipType?: number
  ) {
    await this.activityDb.removeFavorite(membershipId, game, membershipType);
    await this.loadFavorites();
  }
}
