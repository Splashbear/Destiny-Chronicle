import {
  Component,
  OnInit,
  ChangeDetectorRef,
  ChangeDetectionStrategy,
  OnDestroy,
  HostListener,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router,
  ActivatedRoute } from '@angular/router';
import { Location } from '@angular/common';
import { BungieApiService } from '../../core/data/bungie-api.service';
import { DestinyManifestService } from '../../core/data/manifest.service';
import { ActivityStore } from '../../core/state/activity.store';
import { ProfileStore } from '../../core/state/profile.store';
import { ActivityPgcrBatchService } from '../../services/activity-pgcr-batch.service';
import {   ActivityHistoryLoaderService,
} from '../../services/activity-history-loader.service';
import {   ProfileCharacterLoaderService,
} from '../../services/profile-character-loader.service';
import {   PlayerAccountSyncService,
} from '../../services/player-account-sync.service';
import { FavoritesLoadService } from '../../services/favorites-load.service';
import { PlayerSelectLoadService } from '../../services/player-select-load.service';
import { PlayerSearchFlowService } from '../../services/player-search-flow.service';
import {   FilteredActivitiesBrowseService,
} from '../../services/filtered-activities-browse.service';
import { FilteredActivitiesForDateService } from '../../services/filtered-activities-for-date.service';
import { GuardianFirstsLoadService } from '../../services/guardian-firsts-load.service';
import { ArchiveExportFlowService } from '../../services/archive-export-flow.service';
import { ActivityBreakdownLoadService } from '../../services/activity-breakdown-load.service';
import { TitlesTabLoadService } from '../../services/titles-tab-load.service';
import { ExportShareFlowService } from '../../services/export-share-flow.service';
import { AccountLoadingStatusService } from '../../services/account-loading-status.service';
import { CachedActivityHydrateService } from '../../services/cached-activity-hydrate.service';
import { PlayerSearchTabChangeService } from '../../services/player-search-tab-change.service';
import { DateSelectFlowService } from '../../services/date-select-flow.service';
import { PlayerSearchInitService } from '../../services/player-search-init.service';
import { ModalPlayerLoadService } from '../../services/modal-player-load.service';
import {   AccountStatsCalculatorService,
} from '../../services/account-stats-calculator.service';
import {   DateActivityGroupingService,
} from '../../services/date-activity-grouping.service';
import { PgcrCharacterClassEnrichService } from '../../services/pgcr-character-class-enrich.service';
import { PlayerSelectionClearService } from '../../services/player-selection-clear.service';
import { CoverageChipComponent } from '../../shared/ui/coverage-chip.component';
import { PGCRCacheService } from '../../services/pgcr-cache.service';
import { PgcrApiService } from '../../core/data/archive-api.service';
import { ArchivePgcrBatchService } from '../../core/data/archive-pgcr-batch.service';
import { SiteAnalyticsService } from '../../services/site-analytics.service';
import { ScrollDepthBeaconService } from '../../services/scroll-depth-beacon.service';
import { TyraNarratorService } from '../../services/tyra-narrator.service';
import { ArchiveService } from '../../services/archive.service';
import { ArchiveRuntimeService } from '../../services/archive-runtime.service';
import { AssetUrlService } from '../../services/asset-url.service';
import { ActivityDbService } from '../../services/activity-db.service';
import { FirstActivityService } from '../../services/first-activity.service';
import { debounceTime, from } from 'rxjs';
import { concatMap, distinctUntilChanged } from 'rxjs/operators';
import { TimezoneService } from '../../services/timezone.service';
import { ActivityIconService } from '../../services/activity-icon.service';
import { DatePickerComponent } from '../date-picker/date-picker.component';
import { AccountCardGridComponent } from '../account-card-grid/account-card-grid.component';
import { ActivitiesTabComponent,
  ACTIVITIES_HOST } from '../../features/activities';
// Tab component imported by file path (not the barrel) so @defer can split it out of main.
import { BreakdownTabComponent } from '../../features/breakdown/breakdown-tab.component';
import { TimeStoryTabComponent } from '../../features/time-story/time-story-tab.component';
import { TimeStoryErasComponent } from '../../features/time-story/time-story-eras.component';
import { BREAKDOWN_HOST } from '../../features/breakdown/breakdown-host.token';
// Tab component imported by file path (not the barrel) so @defer can split it out of main.
import { FirstsTabComponent } from '../../features/firsts/firsts-tab.component';
import { FIRSTS_HOST } from '../../features/firsts/firsts-host.token';
// Tab component imported by file path (not the barrel) so @defer can split it out of main.
import { TitlesTabComponent } from '../../features/titles/titles-tab.component';
import { YearInReviewTabComponent } from '../../features/year-in-review/year-in-review-tab.component';
import { YEAR_IN_REVIEW_HOST } from '../../features/year-in-review/year-in-review-host.token';
import { TITLES_HOST } from '../../features/titles/titles-host.token';
// Tab component imported by file path (not the barrel) so @defer can split it out of main.
import { AccomplishmentsTabComponent } from '../../features/accomplishments/accomplishments-tab.component';
import { ACCOMPLISHMENTS_HOST } from '../../features/accomplishments/accomplishments-host.token';
import { DestinyLoaderComponent } from '../destiny-loader/destiny-loader.component';
import { StatsService } from '../../services/stats.service';
import { TitleService } from '../../services/title.service';
import { SelectedAccountsService } from '../../services/selected-accounts.service';
import { ExportOptionsDialogComponent } from '../export-options-dialog.component';
import { TimeStoryService } from '../../services/time-story.service';
import { ActivityBreakdownService } from '../../services/activity-breakdown.service';
import { SeasonService } from '../../services/season.service';
import { PGCRModalService } from '../../services/pgcr-modal.service';
import { UiI18nService } from '../../services/ui-i18n.service';
import { LocaleService } from '../../services/locale.service';
import { AnniversaryCelebrationBannerComponent } from '../anniversary-celebration-banner/anniversary-celebration-banner.component';
import {   type ActivitiesViewMode,
  type ActivitiesChronologicalSort,
  } from '../../utils/activities-view-prefs';
import {   type RegressionBaseline } from '../../utils/regression-baseline';
import { ActivityHeatmapComponent } from '../../features/heatmap/activity-heatmap.component';
import { PlayedWithTabComponent } from '../../features/played-with/played-with-tab.component';
import { DecryptedShareCardComponent } from '../decrypted-share-card/decrypted-share-card.component';
import { LoadEngramComponent } from '../../shared/ui/load-engram.component';
import { DecryptLandingComponent } from '../decrypt-landing/decrypt-landing.component';
import { TyraLineComponent } from '../tyra-line/tyra-line.component';
import {
  installRegressionProbe as installRegressionProbeFn,
  uninstallRegressionProbe as uninstallRegressionProbeFn,
  ensureTitlesForRegression as ensureTitlesForRegressionFn,
  isRegressionSnapshotReady as isRegressionSnapshotReadyFn,
  getRegressionSnapshot as getRegressionSnapshotFn,
  prepareAccuracySnapshot as prepareAccuracySnapshotFn,
  getAccuracySnapshot as getAccuracySnapshotFn,
} from './player-search-regression';
import { build_asPlayerSelectionRemoveHost } from './player-search-host-adapters';
import { PlayerSearchUiMixin } from './player-search-ui-mixin';

const HIDE_GET_STARTED_KEY = 'destiny-chronicle-hide-get-started';

export type { ActivitiesViewMode, ActivitiesChronologicalSort };
export type {
  TypeGroup,
  YearGroup,
  ChronologicalActivityRow,
  GameGroup,
  CharacterWithGame,
  ActivityCache,
  VerificationResult,
  TitleObjective,
  TitleRecord,
  ProfileRecordsResponse,
} from './player-search.types';

// Phase 4: UI Rendering Optimization
@Component({
  selector: 'app-player-search',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    ExportOptionsDialogComponent,
    DatePickerComponent,
    AccountCardGridComponent,
    ActivitiesTabComponent,
    BreakdownTabComponent,
    TimeStoryTabComponent,
    TimeStoryErasComponent,
    FirstsTabComponent,
    TitlesTabComponent,
    YearInReviewTabComponent,
    AccomplishmentsTabComponent,
    DestinyLoaderComponent,
    CoverageChipComponent,
    LoadEngramComponent,
    DecryptLandingComponent,
    DecryptedShareCardComponent,
    ActivityHeatmapComponent,
    PlayedWithTabComponent,
    TyraLineComponent,
  ],
  providers: [
    { provide: ACTIVITIES_HOST, useExisting: PlayerSearchComponent },
    { provide: BREAKDOWN_HOST, useExisting: PlayerSearchComponent },
    { provide: FIRSTS_HOST, useExisting: PlayerSearchComponent },
    { provide: TITLES_HOST, useExisting: PlayerSearchComponent },
    { provide: YEAR_IN_REVIEW_HOST, useExisting: PlayerSearchComponent },
    { provide: ACCOMPLISHMENTS_HOST, useExisting: PlayerSearchComponent },
  ],
  templateUrl: './player-search.component.html',
  styleUrls: ['./player-search.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlayerSearchComponent extends PlayerSearchUiMixin implements OnInit, OnDestroy {

  constructor(
    protected bungieService: BungieApiService,
    public manifest: DestinyManifestService,
    public cdr: ChangeDetectorRef,
    protected activityStore: ActivityStore,
    protected profileStore: ProfileStore,
    protected activityPgcrBatch: ActivityPgcrBatchService,
    protected activityHistoryLoader: ActivityHistoryLoaderService,
    protected profileCharacterLoader: ProfileCharacterLoaderService,
    private playerAccountSync: PlayerAccountSyncService,
    protected favoritesLoad: FavoritesLoadService,
    protected playerSelectLoad: PlayerSelectLoadService,
    protected playerSearchFlow: PlayerSearchFlowService,
    protected filteredActivitiesBrowse: FilteredActivitiesBrowseService,
    protected filteredActivitiesForDateSvc: FilteredActivitiesForDateService,
    protected guardianFirstsLoad: GuardianFirstsLoadService,
    protected archiveExportFlow: ArchiveExportFlowService,
    private activityBreakdownLoad: ActivityBreakdownLoadService,
    protected titlesTabLoad: TitlesTabLoadService,
    protected exportShareFlow: ExportShareFlowService,
    protected accountLoadingStatusSvc: AccountLoadingStatusService,
    protected cachedActivityHydrate: CachedActivityHydrateService,
    protected playerSearchTabChange: PlayerSearchTabChangeService,
    protected dateSelectFlow: DateSelectFlowService,
    private playerSearchInit: PlayerSearchInitService,
    protected modalPlayerLoad: ModalPlayerLoadService,
    protected accountStatsCalculator: AccountStatsCalculatorService,
    protected dateActivityGrouping: DateActivityGroupingService,
    protected pgcrCharacterClassEnrich: PgcrCharacterClassEnrichService,
    protected playerSelectionClear: PlayerSelectionClearService,
    protected pgcrCacheService: PGCRCacheService,
    protected activityDb: ActivityDbService,
    protected timezoneService: TimezoneService,
    protected activityIconService: ActivityIconService,
    protected statsService: StatsService,
    protected titleService: TitleService,
    protected selectedAccounts: SelectedAccountsService,
    public firstActivityService: FirstActivityService,
    protected activityBreakdownService: ActivityBreakdownService,
    protected timeStoryService: TimeStoryService,
    protected seasonService: SeasonService,
    protected pgcrModalService: PGCRModalService,
    public uiI18n: UiI18nService,
    protected locale: LocaleService,
    protected router: Router,
    protected route: ActivatedRoute,
    protected location: Location,
    protected archiveService: ArchiveService,
    public archiveRuntime: ArchiveRuntimeService,
    public assetUrl: AssetUrlService,
    protected pgcrApiService: PgcrApiService,
    protected archivePgcrBatch: ArchivePgcrBatchService,
    protected siteAnalytics: SiteAnalyticsService,
    /** Phase 7 — public so ui-mixin / regression probe can arm on dossier ready. */
    public scrollDepthBeacon: ScrollDepthBeaconService,
    public tyra: TyraNarratorService
  ) {
    super();
    (window as any).activityDbService = this.activityDb;
    this.hideGetStartedBanner = typeof localStorage !== 'undefined' && localStorage.getItem(HIDE_GET_STARTED_KEY) === 'true';
    if (typeof sessionStorage !== 'undefined') {
      this.onThisDayExpanded = sessionStorage.getItem('dc.onThisDayExpanded') === '1';
    }
    this.loadActivityCollapseState();
    this.loadActivitiesViewPreferences();
    this.updatePlatformTabs();
    this.loadDismissedAnniversaries();

    // Debounce username input changes (300 ms). No API hit yet; prepares for future live suggestions.
    this.searchTerm$
      .pipe(debounceTime(300), distinctUntilChanged())
      .subscribe((term: string) => {
        this.searchUsername = term;
      });

    // Debounce heavy account-stats + Active/Orbit header totals (Breakdown load).
    // Header Active time is summed from Breakdown rows — do not wait for the Breakdown tab click.
    this.statsDebounce$
      .pipe(
        debounceTime(1000),
        concatMap(() =>
          from(
            (async () => {
              // Totals must publish without waiting on Firsts PGCR checks, and a
              // sync-complete refresh must not be dropped while an earlier pass runs.
              await this.publishAccountStats();
              if (this.selectedPlayers.length > 0) {
                void this.calculateAccountStats();
                await this.loadActivityBreakdown({
                  preserveView: (this.activityBreakdownGroups?.length || 0) > 0,
                });
              }
            })()
          )
        )
      )
      .subscribe();
  }

  /**
   * Formats a duration in seconds as Hh Mm (e.g. 7098h 08m).
   */
  async ngOnInit() {
    await this.playerSearchInit.runNgOnInit(this.asPlayerSearchInitHost());
  }

  ngOnDestroy() {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityChangeHandler);
    }
    this.uninstallRegressionProbe();
    // Clean up any subscriptions or timers
    this.statsDebounce$.complete();
    this.filteredActivities$.complete();
    if (this.breakdownRefreshTimer) {
      clearTimeout(this.breakdownRefreshTimer);
      this.breakdownRefreshTimer = null;
    }
  }

  /**
   * E2E regression probe (CODE_CLEANUP_SPEC Step 1).
   * Playwright reads window.__dcRegression.getSnapshot() after load.
   */
  private installRegressionProbe(): void {
    installRegressionProbeFn(this);
  }

  private uninstallRegressionProbe(): void {
    uninstallRegressionProbeFn();
  }

  /** Force-load D2 titles then refresh stats (e2e sealCount). Hard-capped. */
  async ensureTitlesForRegression(): Promise<void> {
    await ensureTitlesForRegressionFn(this);
  }

  /**
   * True when selected accounts have non-zero activity totals.
   * Firsts/titles/played-with may still be settling — e2e soft-skips those if empty.
   */
  isRegressionSnapshotReady(): boolean {
    return isRegressionSnapshotReadyFn(this);
  }

  /** Canonical regression snapshot for e2e baseline capture/compare. */
  getRegressionSnapshot(): RegressionBaseline {
    return getRegressionSnapshotFn(this);
  }

  /** Warm tabs / journal / medals for the accuracy baseline probe. */
  async prepareAccuracySnapshot(opts?: { activityCutoffUtc?: string }) {
    return prepareAccuracySnapshotFn(this, opts);
  }

  /** Splashbear 6-account accuracy snapshot (SAFE_ACCURACY_FIXES Step 0). */
  getAccuracySnapshot(meta?: Record<string, unknown>) {
    return getAccuracySnapshotFn(this, meta as any);
  }

  /**
   * Handle ESC key press to close modals and other keyboard shortcuts
   */
  @HostListener('document:keydown', ['$event'])
  handleKeydown(event: KeyboardEvent): void {
    switch (event.key) {
      case 'Escape':
        this.handleEscapeKey();
        break;
      case 'Enter':
        this.handleEnterKey(event);
        break;
      case 'Tab':
        this.handleTabKey(event);
        break;
    }
  }


  /**
   * Updates the loading status for a specific account
   */

  /** Keep on the typed component so the template keeps the Observable type. */
  get pgcrPrefetchProgress$() {
    return this.activityDb.pgcrPrefetchProgress$;
  }
}
