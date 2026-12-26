/** Field state for PlayerSearchComponent (CODE_CLEANUP_SPEC). */
/* eslint-disable @typescript-eslint/no-explicit-any */

import { ChangeDetectorRef, inject, TrackByFunction } from '@angular/core';
import { SafeHtml } from '@angular/platform-browser';
import { PlayerSearchResult } from '../../core/data/bungie-api.service';
import { DestinyManifestService } from '../../core/data/manifest.service';
import { AssetUrlService } from '../../services/asset-url.service';
import { FirstActivityService } from '../../services/first-activity.service';
import { BehaviorSubject, Subject } from 'rxjs';
import { type ChartConfiguration, type ChartData, type ChartType } from 'chart.js';
import { TextViewService } from '../../services/text-view.service';
import { DecryptLandingService } from '../../services/decrypt-landing.service';
import { FireteamStatsService } from '../../services/fireteam-stats.service';
import { environment } from '../../../environments/environment';
import { ACTIVITY_TYPE_OPTIONS, ActivityTypeOption } from '../../models/activity-types';
import { ActivityHistory } from '../../models/activity-history.model';
import { ActivityWithMembership } from '../../models/activity-with-membership.model';
import { PlayerSearchDisplay } from '../../models/player-search-display.model';
import { ActivityFirstCompletion } from '../../models/guardian-firsts.model';
import { FavoriteAccount, StoredActivity } from '../../services/activity-db.service';
import { LoadingProgress } from '../../models/loading-progress.model';
import { AccountStats } from '../../services/stats.service';
import { ActivityCountRow } from '../../services/activity-breakdown.service';
import { AnniversaryFirst } from '../anniversary-celebration-banner/anniversary-celebration-banner.component';
import { PlayedWithAccountChoice } from '../../utils/played-with-accounts';
import { mobileAccountChipTrackKey, todayYearChipTrackKey } from '../../utils/today-card';
import { HeatmapCharacterLookup } from '../../utils/heatmap-filters';
import {
  type ActivitiesViewMode,
  type ActivitiesChronologicalSort,
} from '../../utils/activities-view-prefs';
import { BREAKDOWN_CATEGORY_DISPLAY_NAMES, buildBreakdownPieChartOptions, buildBreakdownBarChartOptions } from '../../utils/breakdown-chart';
import { AccountLoadingStatus } from '../../models/account-loading-status.model';
import { BreakdownView } from '../../utils/breakdown-view';
import { createConcurrencyLimiter } from '../../utils/concurrency-limit';
import {
  getPlayerKey as getPlayerKeyUtil,
  getFavoriteKey as getFavoriteKeyUtil,
} from '../../utils/player-keys';
import type { FlawlessRaidClear } from '../../utils/flawless-raid-clear';
import type { PlatformStats } from '../../models/platform-stats.model';
import type { DungeonSoloFirst } from '../../models/dungeon-solo-first.model';
import type { GameGroup, TypeGroup, YearGroup } from './player-search.types';

interface ActivityCache {
  activities: ActivityHistory[];
  timestamp: number;
  type: string;
  game: string;
}

/**
 * Owns search-page instance fields so the component class stays orchestration-focused.
 */
export abstract class PlayerSearchState {
  d1XboxSearchTerm: string = '';
  d1PsnSearchTerm: string = '';
  d2SearchTerm: string = '';
  selectedMonth: number = new Date().getMonth() + 1;
  selectedDay: number = new Date().getDate();
  selectedYear?: number;
  selectedDate: string = '';
  currentMonth: number = new Date().getMonth() + 1;
  currentDay: number = new Date().getDate();
  selectedPlayers: PlayerSearchDisplay[] = [];
  protected heatmapIdCacheKey = '';
  protected heatmapIdCache: string[] = [];
  protected siteAccountFilterKeysCacheKey = '';
  protected siteAccountFilterKeysCache: string[] = [];
  protected playedWithAccountCacheKey = '';
  protected playedWithAccountCache: PlayedWithAccountChoice[] = [];
  /** D1 Played With accounts — only when API reports roots available. */
  protected playedWithD1AccountCacheKey = '';
  protected playedWithD1AccountCache: PlayedWithAccountChoice[] = [];
  /** null = not probed / retry later; true/false from GET /played-with/capabilities. */
  d1PlayedWithAvailable: boolean | null = null;
  /** 'session' after a definitive probe; '' allows retry after transient failure. */
  d1PlayedWithProbeKey = '';
  d1PlayedWithProbeToken = 0;
  protected heatmapClassCacheKey = '';
  protected heatmapClassCache: Record<string, HeatmapCharacterLookup> = {};
  selectedCharacterIds: { [key: string]: string | undefined } = {};
  characters: { [key: string]: any[] } = {};
  activities: { [key: string]: ActivityHistory[] } = {};
  loading: { [key: string]: boolean } = {};
  error: { [key: string]: string } = {};
  selectedActivityType: ActivityTypeOption = ACTIVITY_TYPE_OPTIONS[0];
  searchUsername = '';
  searchChips: string[] = [];
  errorMessage = '';
  bungieUnavailable = false;
  platforms = [
    { label: 'Xbox', value: 'Xbox' },
    { label: 'PlayStation', value: 'PlayStation' },
    { label: 'Steam', value: 'Steam' },
    { label: 'Cross Save', value: 'Cross Save' },
  ];
  activityTypeOptions = ACTIVITY_TYPE_OPTIONS;
  d2SearchResults: PlayerSearchDisplay[] = [];
  d1SearchResults: PlayerSearchDisplay[] = [];
  showPlatformPicker: boolean = false;
  crossSavePlayer: PlayerSearchDisplay | null = null;
  loadingActivities: { [key: string]: boolean } = {};
  /** Coalesces processAndGroup until all per-character history loads finish. */
  protected _processGroupIdleTimer: ReturnType<typeof setTimeout> | null = null;
  groupedActivitiesByAccount: any[] = [];
  protected displayedAccountGroups = new Map<'D1' | 'D2', { source: any[]; preset: string; accounts: string; groups: any[] }>();
  protected processedActivities: any[] = [];
  loadingProgress: LoadingProgress | null = null;
  /** True when user returns to tab after it was hidden during loading; show explanatory message. */
  showBackgroundLoadingTip = false;
  /** Page Visibility: we were loading when the tab went hidden (so we can show tip on return). */
  protected wasLoadingWhileTabHidden = false;
  protected visibilityChangeHandler = () => this.onVisibilityChange();
  /** Implemented by the UI mixin; the visibility listener calls it on return. */
  protected abstract onVisibilityChange(): void;
  /** Running total of activity reports fetched per account (accountKey -> count). Updated as API returns pages; "Done!" when account fetch completes. */
  protected activityCountByAccount = new Map<string, number>();
  protected readonly BATCH_SIZE = 50;
  protected activityCache: Map<string, ActivityCache> = new Map();
  protected filteredActivitiesCache: Map<string, { list: ActivityWithMembership[]; dirty: boolean }> = new Map();
  protected readonly CACHE_DURATION = 5 * 60 * 1000;
  protected filteredActivities$ = new BehaviorSubject<ActivityHistory[]>([]);
  protected searchTerm$ = new Subject<string>();
  /** Emits when account stats need to be recomputed; debounced in constructor */
  protected statsDebounce$ = new Subject<void>();
  loadingAccountStats = false;
  accountStats: {
    /** Primary display: sum of activity durations (excludes orbit/social). */
    totalTime: number;
    totalActivityTime: number;
    /** True when totalActivityTime includes uint16-capped rows ("at least"). */
    totalActivityTimeAtLeast: boolean;
    /** False → UI shows "not loaded" (never Bungie minutes under Time in activities). */
    totalActivityTimeLoaded: boolean;
    /** Bungie character minutesPlayed (includes orbit/Tower/social). */
    bungieTotalTime: number;
    totalActivityCount: number;
    totalSeals?: number;
    perType: { [type: string]: { count: number, time: number } };
  } = {
    totalTime: 0,
    totalActivityTime: 0,
    totalActivityTimeAtLeast: false,
    totalActivityTimeLoaded: false,
    bungieTotalTime: 0,
    totalActivityCount: 0,
    totalSeals: 0,
    perType: {}
  };
  
  // New computed stats using StatsService
  computedAccountStats: AccountStats | null = null;
  filteredActivitiesForDate: ActivityWithMembership[] = [];
  protected currentLoadToken = 0;
  /** Incrementing token for stats calculations to avoid stale calls resetting the spinner late. */
  protected statsCalcToken = 0;
  protected readonly PGCR_BATCH_SIZE = 30;
  protected readonly VALIDATION_DELAY = 50;

  // Progressive loading properties
  protected updateBatchTimer: any = null;
  protected pendingActivityUpdates = false;
  protected readonly BATCH_UPDATE_DELAY = 500; // 500ms batching
  
  // Smart caching for performance
  protected lastProcessedActivitiesHash = '';
  protected lastGroupedActivities: any[] = [];
  showBackgroundProcessingIndicator = false;

  /** Offline archive export/import UI */
  archiveExporting = false;
  archiveProgressMessage = '';
  archiveProgressPercent = 0;
  showArchiveBackupOptions = false;
  showOfflineDeviceReady = false;
  dismissOfflineDeviceReady = false;
  guardianFirsts: ActivityFirstCompletion[] = [];
  loadingGuardianFirsts = false;
  readonly guardianGames: ('D1' | 'D2')[] = ['D1', 'D2'];
  favoriteAccounts: FavoriteAccount[] = [];
  apiAvailable: boolean = true;
  /** User-visible notice when Destiny 1 Bungie endpoints are down or disabled. */
  d1ApiIssue: string | null = null;
  /** User-visible notice when Destiny 2 Bungie endpoints are down or disabled. */
  d2ApiIssue: string | null = null;
  /**
   * Shown only when Chronicle archive API was attempted and hard-failed,
   * so the session falls back to slower live Bungie history calls.
   * Not set for expected archive misses (404 / no rows) or intentional delta-fill.
   */
  dcApiFallbackNotice: string | null = null;
  /**
   * Worst coverage level across accounts loaded so far.
   * `through` and `instanceId` come from the archive watermark once, not from each account's newest row.
   */
  archiveCoverage: { level: 'full' | 'partial' | 'absent'; through: string; instanceId: string } | null = null;
  protected archiveWatermarkRequested = false;
  readonly textView = inject(TextViewService);
  readonly decryptLanding = inject(DecryptLandingService);
  /** In-memory Played With partners only — Tyra idea 5 never fetches. */
  readonly fireteamStats = inject(FireteamStatsService);
  /** True while restoring players from the URL (landing must not show). */
  protected urlRestoreInFlight = false;
  /** Offer to load saved favorites without blocking a fresh search. */
  showFavoritesLoadPrompt = false;
  /** True while favorites (or any multi-profile sync) is still running. */
  profileLoadInProgress = false;
  dbReady: boolean = false;
  activeTab: 'activities' | 'firsts' | 'titles' | 'accomplishments' | 'breakdown' | 'heatmap' | 'playedWith' | 'timeStory' | 'yearInReview' = 'activities';
  /** Selected Year in Review calendar year (complete years with play only). */
  yearInReviewSelectedYear: number | null = null;
  /** When set, Activities tab is filtered to this time-story group. */
  timeStoryGroupFilter: string | null = null;
  /** When set, Activities tab is limited to this local calendar year (Time Story drilldown). */
  timeStoryYearFilter: number | null = null;
  /** Date to restore when clearing a Time Story year+group drilldown. */
  timeStoryDateBeforeFilter: string | null = null;
  readonly enablePlayedWith = environment.enablePlayedWith;
  
  // Anniversary celebration banner state
  anniversaryFirsts: AnniversaryFirst[] = [];
  showAnniversaryBanner: boolean = false;
  shareMemoryOpen = false;
  shareMemoryItem: AnniversaryFirst | null = null;
  /** Full On-This-Day list so the share PNG matches the site anniversary card. */
  shareMemoryList: AnniversaryFirst[] = [];
  shareMemoryFlavor = '';
  protected dismissedAnniversaries = new Set<string>();
  activeFirstsTab: string = 'all';
  /** Activity filter preset for Activities tab */
  activityFilterPreset: 'all' | 'clears' | 'fails' | 'raids-dungeons' = 'all';
  readonly activityFilterOptions: { id: 'all' | 'clears' | 'fails' | 'raids-dungeons'; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'clears', label: 'Clears only' },
    { id: 'fails', label: 'Fails only' },
    { id: 'raids-dungeons', label: 'Raids & Dungeons' },
  ];
  /** Whether to hide the "How to get started" banner (persisted in localStorage) */
  hideGetStartedBanner = false;
  /**
   * When profiles are loaded, the search card collapses to a compact chip strip.
   * Tap "Edit search" to expand again.
   * Closing the panel also dismisses an in-place Decrypt another field.
   */
  private _searchPanelExpanded = false;
  get searchPanelExpanded(): boolean {
    return this._searchPanelExpanded;
  }
  set searchPanelExpanded(expanded: boolean) {
    this._searchPanelExpanded = expanded;
    if (!expanded) {
      this.inlineDecryptSearchOpen = null;
    }
  }
  /** Which Decrypt another control has been replaced by the shared search field. */
  inlineDecryptSearchOpen: 'desktop' | 'mobile' | null = null;
  /** Bumps when header account cards change so Accomplishments can refresh. */
  accountFilterEpoch = 0;
  /** On This Day panel open/closed (session). Default collapsed per MOBILE_SPEC. */
  onThisDayExpanded = false;
  /** Mobile Phase 1: career compact line expands to full stats panel (≤1024px). */
  mobileCareerExpanded = false;
  /** Mobile Phase 1: account cards collapsed behind Accounts control (≤1024px). */
  mobileAccountsExpanded = false;
  /** Today-card year chip last tapped (or null → newest year looks selected). */
  mobileFocusedActivityYear: { game: 'D1' | 'D2'; year: string } | null = null;
  /** Phase 2: mobile default collapseAll applied once when years key is missing. */
  mobileDefaultYearCollapseDone = false;
  /** Phase 2: this session applied the mobile default collapse (not a prior user pref). */
  mobileAppliedDefaultCollapse = false;
  /** Phase 2/3: years the user explicitly expanded (persisted). */
  mobileUserExpandedYears = new Set<string>();
  /** Phase 3: account menu from the name control (≤1024px). */
  mobileAccountMenuOpen = false;
  /** Phase 3: More sheet for bottom tab overflow. */
  mobileMoreOpen = false;
  /** Phase 3: active day-swipe gesture. */
  mobileDaySwipe: { x: number; y: number; active: boolean; fromChipRow: boolean } | null = null;
  /** Mobile date-row overflow for Share & Archive */
  showDateOverflow = false;
  /** Activity breakdown: counts per specific activity (e.g. per raid, per playlist). */
  activityBreakdownRows: ActivityCountRow[] | null = null;
  /**
   * All-years ActivityCountRow snapshot for Tyra idea 10.
   * Kept separate so a “Showing {year}” UI slice never leaks into most-played / raid share.
   */
  tyraAllYearsBreakdownRows: ActivityCountRow[] | null = null;
  loadingActivityBreakdown = false;
  activityBreakdownGroups: { type: string; label: string; game?: 'D1' | 'D2'; rows: ActivityCountRow[] }[] = [];
  /** Unique-instance activity time from the last Breakdown load. */
  breakdownActiveTimeSeconds = 0;
  /** Cached Tyra insight snapshot from unified Time Story view (no panel-open walk). */
  tyraInsightEras: any[] | null = null;
  tyraInsightYearBarsByGame: Partial<Record<'D1' | 'D2', { years: any[] }>> | null = null;
  /** Heatmap season columns for Tyra P1 (settled snapshot only). */
  tyraSeasonColumns: Array<{
    name: string;
    game: 'D1' | 'D2';
    totalTime: number;
    daysPlayed: number;
    totalActivities: number;
  }> | null = null;
  /** Accomplishments medals already in memory for Tyra P1. */
  tyraMedalsLean: Array<{
    name: string;
    count: number;
    modeGroup: string;
    subtype: string;
  }> | null = null;
  tyraInsightDayRollup: any | null = null;
  tyraInsightPending = false;
  /** Unified Time Story records for longer Tyra stories (same walk as day rollup). */
  tyraStoryRecords: any[] | null = null;
  /** D2 raid rosters from already-built Played With summaries (no Bungie). */
  tyraStoryRosters: Array<{
    instanceId: string;
    durationSeconds: number;
    period: string;
    partnerNames: string[];
    state?: 'solo' | 'with' | 'unknown';
  }> | null = null;
  /** Lookup key the story roster/partner prefetch belongs to. */
  tyraStoryFetchKey = '';
  /** In-flight story prefetch promise (one per lookup). */
  tyraStoryFetchInflight: Promise<void> | null = null;
  /** Bumps to cancel panel-only peek / post-archive PGCR fill. */
  tyraPanelWorkToken = 0;
  tyraPeekInflight: Promise<void> | null = null;
  tyraPgcrFillInflight: Promise<void> | null = null;
  /** Last panel-open Bungie PGCR fill call count (diagnostics / audit). */
  tyraPanelLastBungiePgcrCalls = 0;
  /** Scoped Active is a lower bound (some D1 durations still missing after cache backfill). */
  breakdownActiveDurationIncomplete = false;
  /** Selected activity card labels for filtering; empty = show all */
  selectedBreakdownCardLabels = new Set<string>();
  /** Whether the tile selection area is collapsed */
  breakdownTilesCollapsed = false;
  /** Whether the chart section is collapsed */
  breakdownChartCollapsed = false;
  /** Collapsed Destiny game panels on Activities tab (D1 / D2). */
  collapsedActivityGames = new Set<'D1' | 'D2'>();
  /** Collapsed year sections: keys like "D2-2024". */
  collapsedActivityYears = new Set<string>();
  /** Activities tab: grouped cards vs flat chronological list per year. */
  activitiesViewMode: ActivitiesViewMode = 'cards';
  /** Sort order for chronological view within each year section. */
  activitiesChronologicalSort: ActivitiesChronologicalSort = 'oldest';
  /** Activity Breakdown: sort direction for Last played column. */
  breakdownLastPlayedSort: 'asc' | 'desc' | null = null;
  /** 'all' = aggregated across all accounts; otherwise platform name (e.g. 'Xbox') for per-account view */
  activeBreakdownTab = 'all';
  /** Chart category: 'all' = by activity type, or category name (e.g. 'Raid', 'Dungeon') for drill-down by activity name */
  breakdownChartCategory = 'all';
  /** Chart game filter: 'all' = D1+D2, 'D1' or 'D2' to limit */
  breakdownChartGame = 'all';

  // Chart configuration for Activity Breakdown
  breakdownChartType: ChartType = 'pie';
  /** Cached chart data to avoid recomputing on every change-detection tick. */
  protected breakdownChartDataState: ChartData<'pie' | 'bar'> = { labels: [], datasets: [] };
  breakdownChartOptions: ChartConfiguration['options'] = buildBreakdownPieChartOptions();
  breakdownBarChartOptions: ChartConfiguration['options'] = buildBreakdownBarChartOptions();

  /** Display names for chart category dropdown (combines service groupings: Gambit, Nightfall, PvP, Seasonal Arenas, etc.) */
  protected readonly categoryDisplayNames: Record<string, string> =
    BREAKDOWN_CATEGORY_DISPLAY_NAMES;
  /** Category options: All, or each unique category (Raid, Dungeon, Strike, etc.).
   *  Built from ALL groups (not tile-filtered) so selecting a tile does not shrink the list. */
  protected categoryOptionsCache: { groups: unknown; options: { value: string; label: string }[] } | null = null;

  /** Game filter options */
  readonly breakdownChartGameOptions: { value: 'all' | 'D1' | 'D2'; label: string }[] = [
    { value: 'all', label: 'All (D1 + D2)' },
    { value: 'D1', label: 'Destiny 1' },
    { value: 'D2', label: 'Destiny 2' }
  ];
  platformTabs: string[] = [];
  playerTitles: { [key: string]: any } = {};
  loadingTitles: { [key: string]: boolean } = {};
  /** Combined list of titles across all selected players (built after fetching). */
  aggregatedTitles: any[] = [];
  /** Per-platform aggregated stats (time, activities, seals) for account summary cards. */
  perPlatformStats: PlatformStats[] = [];
  /** When non-empty, Activities tab shows only activities for these account keys (game-platform-membershipId). Toggle via Per-Platform cards. */
  selectedAccountKeysForActivities: Set<string> = new Set();
  /** When non-empty, Activity Breakdown shows only these accounts. Toggle via account cards on Breakdown tab. */
  selectedAccountKeysForBreakdown: Set<string> = new Set();
  /** When non-empty, Guardian Firsts shows only these accounts. Toggle via account cards on Firsts tab. */
  selectedAccountKeysForFirsts: Set<string> = new Set();
  /** Account card filter for Accomplishments tab (same semantics as Firsts). */
  selectedAccountKeysForAccomplishments: Set<string> = new Set();
  activeAccomplishmentsGame: 'D1' | 'D2' = 'D2';
  activityTypeIcons: { [key: string]: SafeHtml } = {};
  protected activitiesCache: Map<string, StoredActivity[]> = new Map();
  // Debug filter for record hashes
  recordHashFilter: string = '';
  // Map to store presentation node completion status for titles
  protected presentationNodeCompletion: { [hash: string]: boolean } = {};
  // Add property at the top of the class
  firstEverActivity: ActivityHistory | undefined;
  motDebug: { [membershipId: string]: any } = {};
  dungeonSoloFirsts: { [membershipId: string]: DungeonSoloFirst[] } = {};
  loadingDungeonSoloFirsts: { [membershipId: string]: boolean } = {};
  /**
   * Completed raid/dungeon clears per family from stored history (IndexedDB).
   * Outer key: accountKey (`game|membershipType|membershipId`). Inner: `${game}:${baseName}`.
   */
  familyClearCountsByMembership: { [accountKey: string]: { [key: string]: number } } = {};
  /**
   * Earliest fireteam-flawless D2 raid/Pantheon clear per family (PGCR), per accountKey.
   * Lights the Firsts Flawless banner and supplies the instance id for banner PGCR opens.
   */
  flawlessRaidClearsByMembership: { [accountKey: string]: FlawlessRaidClear[] } = {};
  /** Stores firsts per membershipId */
  guardianFirstsMap: { [membershipId: string]: ActivityFirstCompletion[] } = {};
  /** Aggregated (all-platform) firsts across selected players */
  aggregateGuardianFirsts: ActivityFirstCompletion[] = [];
  addMode: boolean = false; // NEW: Track whether we're adding profiles or replacing them
  /** Pending player data from URL parameters to load after favorites */
  protected pendingPlayerData: any[] | null = null;
  /** First-ever activity cache keyed by playerKey so D1 and D2 don't collide. */
  firstEverActivities: { [playerKey: string]: ActivityHistory | undefined } = {};
  /** Running count of how many activities have been processed in the current load session */
  protected overallActivitiesProcessed: number = 0;
  /** Indicates whether the UI has already rendered at least one slice of activities for the selected date. */
  protected initialDisplayShown: boolean = false;
  // UI state for title view
  titleSort: 'alpha' | 'release' | 'category' | 'gilded' = 'release';
  titleFilter: 'all' | 'current' | 'legacy' = 'all';
  loadingTitlesOverall = false;

  // -----------------------------------------------
  protected firstFullSyncDone = false;   // new – becomes true once every selected account finished first crawl
  protected syncedPlayers: Set<string> = new Set();
  /**
   * TrackBy function for activities to optimize ngFor performance
   */
  trackByActivity: TrackByFunction<ActivityWithMembership | ActivityHistory> = (index: number, activity: any): string => {
    return activity.activityDetails?.instanceId || activity.period || index.toString();
  };
  /**
   * TrackBy function for players to optimize ngFor performance
   */
  trackByPlayer: TrackByFunction<PlayerSearchDisplay> = (index: number, player: PlayerSearchDisplay): string => {
    return `${player.membershipId}_${player.membershipType}`;
  };
  /**
   * TrackBy function for type groups to optimize ngFor performance
   */
  trackByTypeGroup: TrackByFunction<TypeGroup> = (index: number, group: TypeGroup): string => {
    return `${group.type}_${group.name}_${group.isD1}`;
  };
  /**
   * TrackBy function for year groups to optimize ngFor performance
   */
  trackByYearGroup: TrackByFunction<YearGroup> = (index: number, group: YearGroup): string => {
    return group.year;
  };
  /** Stable key so Today-card year chips keep their DOM node across change detection (iOS tap). */
  trackByTodayYearChip = (_index: number, card: { game?: string; year?: number | string }): string =>
    todayYearChipTrackKey(card);
  /** Stable key so mobile account chips keep their DOM node across change detection (iOS tap). */
  trackByMobileAccountChip = (index: number, plat: { accountKey?: string }): string =>
    mobileAccountChipTrackKey(plat, index);
  /**
   * TrackBy function for account groups to optimize ngFor performance
   */
  trackByAccountGroup: TrackByFunction<GameGroup> = (index: number, group: GameGroup): string => {
    return `${group.game}_${index}`;
  };
  /**
   * TrackBy function for guardian firsts to optimize ngFor performance
   */
  trackByGuardianFirst: TrackByFunction<ActivityFirstCompletion> = (index: number, first: ActivityFirstCompletion): string => {
    if (first.type === 'story' && first.storyReleaseId) {
      return `story_${first.game}_${first.storyReleaseId}_${first.instanceId || first.referenceId || index}`;
    }
    return `${first.type}_${first.game}_${first.instanceId || first.referenceId || index}`;
  };
  trackByStoryMilestone: TrackByFunction<ActivityFirstCompletion> = (index: number, s: ActivityFirstCompletion): string =>
    `${s.storyReleaseId || 'unknown'}_${s.referenceId}_${s.completionDate}_${index}`;
  /** Cap parallel account syncs to stay under Bungie rate limits. */
  protected readonly playerSyncLimiter = createConcurrencyLimiter(2);

  // Currently viewed game within the Guardian Firsts view
  activeFirstsGame: 'D1' | 'D2' = 'D2';
  firstsSectionFilter: 'all' | 'first-ever' | 'story' | 'pantheon-events' | 'raids' | 'dungeons' = 'all';
  readonly breakdownView = new BreakdownView();
  showExportDialog = false;
  showFavoritesModal = false;
  showShareDropdown = false;
  modalSelectedPlayers: Set<string> = new Set();
  protected breakdownRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  protected breakdownLoadGen = 0;
  protected breakdownLoadInFlight = false;
  protected breakdownDirty = false;
  protected breakdownRetainExpansion = false;
  protected accountLoadingStatus = new Map<string, AccountLoadingStatus>();
  public accountLoadingStatuses: AccountLoadingStatus[] = [];
  public showLoadingModal = false;
  loadingPanelExpanded = false;
  public isLoadingComplete = false;
  /**
   * >0 while a multi-account Decrypt batch is still running (modal Load Selected).
   * Keeps the engram theater up until every account + the day browse are ready.
   */
  protected decryptBatchHold = 0;
  protected lookupStartedAtMs: number | null = null;
  protected lookupDataSources = new Set<'archive' | 'bungie'>();
  protected lookupAnalyticsSent = false;
  protected chronoRowsCache = new WeakMap<object, { sort: string; rows: any[] }>();
  protected versionGroupsCache = new WeakMap<object, Array<{ version: string; activities: any[] }>>();
  perCharacterExpanded: { [key: string]: boolean } = {};

  /** Unique key for a player independent of case. */
  getPlayerKey(p: { membershipId: string; membershipType: number; game?: 'D1' | 'D2' }): string {
    return getPlayerKeyUtil(p);
  }

  protected getFavoriteKey(account: {
    membershipId: string;
    game: 'D1' | 'D2';
    membershipType: number;
  }): string {
    return getFavoriteKeyUtil(account);
  }

  /** Provided by the component constructor; firsts helpers read these through the host. */
  abstract readonly cdr: ChangeDetectorRef;
  abstract readonly manifest: DestinyManifestService;
  abstract readonly assetUrl: AssetUrlService;
  abstract readonly firstActivityService: FirstActivityService;
  /** Implemented by later mixins. Firsts helpers call these on the host. */
  abstract getActivityName(activity: ActivityHistory, isD1: boolean): string;
  abstract isD1Player(player: PlayerSearchResult | PlayerSearchDisplay | undefined): boolean;
  abstract getPlatformName(membershipType: number | undefined): string;
  abstract updatePlatformTabs(): void;
  abstract openExternalPGCR(activity: ActivityHistory, isD1: boolean, event?: MouseEvent): void;
  abstract getAccountKeyForPlayer(player: {
    game?: string;
    membershipId?: string;
    membershipType?: number;
  }): string;
  abstract onSiteAccountCardToggle(accountKey: string): void;
  /** Implemented by the UI mixin. Firsts opens the full PGCR tab from a first. */
  protected abstract openFullPgcrInNewTab(instanceId: string | number, isD1: boolean): void;
}
