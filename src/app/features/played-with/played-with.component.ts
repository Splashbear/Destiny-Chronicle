import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  inject,
  Input,
  OnChanges,
  OnDestroy,
  Output,
  SimpleChanges
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { Subscription } from 'rxjs';
import {
  FireteamCoverage,
  FireteamPartnerRow,
  FireteamStatsService,
  FireteamStatsSession,
  PlayedWithSortColumn
} from '../../services/fireteam-stats.service';
import { PlayedWithPrefetchService } from '../../services/played-with-prefetch.service';
import { SiteAnalyticsService } from '../../services/site-analytics.service';
import { PrunedPgcr } from '../../utils/pgcr-prune';
import { DestinyLoaderComponent } from '../../components/destiny-loader/destiny-loader.component';
import { UiI18nService } from '../../services/ui-i18n.service';
import { PlayedWithBuildProgress } from '../../services/pgcr-api.service';
import {
  PlayedWithAccountChoice,
  playedWithMembershipIdFromAccountKeys,
} from '../../utils/played-with-accounts';
import { TextViewService } from '../../services/text-view.service';
import { pageSections, playedWithDisplayName } from '../../utils/text-tab-rows';
import { ActivityDbService } from '../../services/activity-db.service';
import { PGCRModalService } from '../../services/pgcr-modal.service';
import { environment } from '../../../environments/environment';
import {
  buildSharedChronicleCard,
  computeOverallPartnerRank,
  type SharedChronicleCard,
} from '../../utils/shared-chronicle-card';
import { SharedChronicleCardComponent } from './shared-chronicle-card.component';

/**
 * Stable key for a set of membership ids. The parent binds a getter that returns a new
 * array on every change-detection pass, so reference equality cannot be used.
 */
/**
 * Honest progress line from the server's real counts. Returns '' when the server reported none.
 * Stages: queued (position) → loading games per account → scanning archive batches → ranking.
 */
export function formatBuildProgress(
  status: string | undefined,
  position: number | null | undefined,
  p: PlayedWithBuildProgress | null | undefined
): string {
  const n = (x: number) => x.toLocaleString('en-US');
  if (p) {
    if (p.stage === 'loading_games') {
      return `Loading game history: ${n(p.accountsLoaded)} of ${n(p.accountsTotal)} accounts (${n(p.games)} games found)`;
    }
    if (p.stage === 'scanning' && p.batchesTotal) {
      const pct = Math.floor(((p.batchesDone || 0) / p.batchesTotal) * 100);
      return `Scanning ${n(p.games)} games for fireteam members: ${pct}% (${n(p.batchesDone || 0)} of ${n(p.batchesTotal)} archive batches)`;
    }
    if (p.stage === 'ranking') {
      return `Ranking players you've played with across ${n(p.games)} games…`;
    }
    if (p.stage === 'bungie_history') {
      return `Checking Bungie for games newer than the archive (${n(p.games)} archive games done)`;
    }
    if (p.stage === 'bungie_pgcrs') {
      return `Loading ${n(p.pgcrsTotal || 0)} newer games from Bungie: ${n(p.pgcrsDone || 0)} of ${n(p.pgcrsTotal || 0)}`;
    }
  }
  if (status === 'pending' && position) {
    return position === 1 ? 'Next in line to build' : `Waiting in line: #${n(position)}`;
  }
  if (status === 'running') {
    return 'Build started…';
  }
  return '';
}

export function membershipIdsKey(ids: readonly string[] | null | undefined): string {
  if (!Array.isArray(ids)) {
    return '';
  }
  return [...new Set(ids.map(String))].sort().join('+');
}

@Component({
  selector: 'app-played-with',
  standalone: true,
  imports: [CommonModule, DestinyLoaderComponent, SharedChronicleCardComponent],
  templateUrl: './played-with.component.html',
  styleUrls: ['./played-with.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class PlayedWithComponent implements OnChanges, OnDestroy {
  readonly text = inject(TextViewService);
  private readonly activityDb = inject(ActivityDbService);
  private readonly pgcrModal = inject(PGCRModalService);
  readonly pageSize = 40;
  textPages = 1;
  /** Destiny 2 accounts the parent loaded. The dropdown selects one; the list is that account only. */
  @Input() accounts: PlayedWithAccountChoice[] = [];
  /** Header account-card keys (site-wide filter). Empty = no card filter. */
  @Input() accountKeys: string[] = [];
  /**
   * Dossier lookup key (`FireteamStatsService.lookupKey(selectedPlayers)`).
   * Passed into createSession for multi-id completeness checks only — single-account
   * loads are stored per membership id, never as the combined result.
   */
  @Input() partnerLookupKey = '';
  /** D1 vs D2 — never merge. D1 only when the API has played-with roots configured. */
  @Input() game: 'D1' | 'D2' = 'D2';
  /** Parent republishes Tyra notes once when partners are ready for stories. */
  @Output() partnersReady = new EventEmitter<void>();
  selectedId = '';
  private accountKeysKey = '';
  /** Last FireteamStats partnersEpoch we emitted for — skip polls with unchanged data. */
  private lastEmittedPartnersEpoch = -1;

  session: FireteamStatsSession | null = null;
  coverage: FireteamCoverage | null = null;
  sortedPartners: FireteamPartnerRow[] = [];
  /** D1 roots not configured — resolved loading with an honest not-available state. */
  d1NotAvailable = false;
  /** D1 fetch failed — never shown as empty partners. */
  d1Error = false;
  d1CoverageNote = '';
  loading = false;
  /** Archive API is building a summary; partners are not ready yet. */
  building = false;
  buildingStatus = '';
  /** Real progress line from the server (empty when it has none). */
  buildingProgress = '';
  /** Summary build exceeded MAX_BUILD_WAIT_MS; stop polling and tell the user. */
  buildTimedOut = false;
  prefetchActive = false;
  prefetchRemaining = 0;

  sortColumn: PlayedWithSortColumn = 'activities';
  sortDirection: 'asc' | 'desc' = 'desc';
  /** Membership id to highlight after an Activities fireteam-name tap (in memory only). */
  focusMembershipId: string | null = null;
  /** Currently open Shared Chronicle modal partner row + derived card view model. */
  selectedPartner: FireteamPartnerRow | null = null;
  selectedPartnerCard: SharedChronicleCard | null = null;

  private subs = new Subscription();
  private reloadToken = 0;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private static readonly POLL_MS = 15_000;
  static MAX_BUILD_WAIT_MS = 20 * 60_000;
  /** Stats null / API disabled — stop "building" after a few polls, not 20 minutes. */
  static MAX_UNREACHABLE_WAIT_MS = 45_000;
  private idsKey = '';
  private buildWaitStartedAt: number | null = null;

  constructor(
    public uiI18n: UiI18nService,
    private fireteamStats: FireteamStatsService,
    private prefetch: PlayedWithPrefetchService,
    private cdr: ChangeDetectorRef,
    private siteAnalytics: SiteAnalyticsService
  ) {}

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['game'] && !changes['game'].firstChange) {
      this.closeSharedChronicle();
    }
    let accountsChanged = false;
    if (changes['accounts']) {
      // Parent passes a fresh array each change-detection pass; only reload when the set
      // of ids actually changes. Otherwise every CD cycle restarted the load and discarded
      // the in-flight result, leaving the tab blank forever.
      const key = membershipIdsKey((this.accounts || []).map(account => account.id));
      if (key !== this.idsKey || changes['accounts'].firstChange) {
        accountsChanged = key !== this.idsKey || changes['accounts'].firstChange;
        const keepSelection = this.accounts.some(account => account.id === this.selectedId);
        this.idsKey = key;
        if (!keepSelection) {
          this.selectedId = this.accounts[0]?.id || '';
        }
        this.buildWaitStartedAt = null;
        this.buildTimedOut = false;
        // Count views when the feature is shown with accounts; never send the IDs.
        if (this.accounts.length > 0 && accountsChanged) {
          this.siteAnalytics.trackFeatureView('played_with');
        }
      }
    }

    const keysFingerprint = (this.accountKeys || []).slice().sort().join('\n');
    const keysChanged =
      !!changes['accountKeys'] &&
      (changes['accountKeys'].firstChange || keysFingerprint !== this.accountKeysKey);
    if (keysChanged) {
      this.accountKeysKey = keysFingerprint;
    }

    // Header cards share the site-wide account filter; mirror a matching card into the dropdown.
    const fromCards = playedWithMembershipIdFromAccountKeys(
      this.accountKeys,
      this.accounts,
      this.selectedId,
      this.game === 'D1' ? 'D1' : 'D2'
    );
    if (fromCards && fromCards !== this.selectedId) {
      this.selectedId = fromCards;
      this.buildWaitStartedAt = null;
      this.buildTimedOut = false;
      this.closeSharedChronicle();
      void this.reload();
      return;
    }

    if (accountsChanged) {
      this.closeSharedChronicle();
      void this.reload();
    }
  }

  ngOnDestroy(): void {
    this.selectedPartner = null;
    this.selectedPartnerCard = null;
    this.clearPoll();
    this.prefetch.cancel();
    this.subs.unsubscribe();
  }

  private clearPoll(): void {
    if (this.pollTimer != null) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  formatDuration(seconds: number): string {
    if (!seconds || seconds <= 0) {
      return '0m';
    }
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    if (h > 0) {
      return `${h}h ${m}m`;
    }
    return `${m}m`;
  }

  formatDate(iso?: string): string {
    if (!iso) {
      return '—';
    }
    try {
      return new Date(iso).toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric'
      });
    } catch {
      return iso;
    }
  }

  toggleSort(column: PlayedWithSortColumn): void {
    if (this.sortColumn === column) {
      this.sortDirection = this.sortDirection === 'desc' ? 'asc' : 'desc';
    } else {
      this.sortColumn = column;
      this.sortDirection = column === 'firstPlayed' ? 'asc' : 'desc';
    }
    this.applySort();
    this.cdr.markForCheck();
  }

  showMoreTextRows(): void {
    this.textPages += 1;
    this.cdr.markForCheck();
  }

  partnerName(name: string | null | undefined): string {
    return playedWithDisplayName(name);
  }

  openSharedChronicle(row: FireteamPartnerRow): void {
    const allPartners =
      typeof (this.session as { getPartners?: () => FireteamPartnerRow[] } | null)?.getPartners === 'function'
        ? this.session!.getPartners()
        : this.sortedPartners;
    const rank = computeOverallPartnerRank(allPartners, row.membershipId);
    const accountLabelsById: Record<string, string> = {};
    for (const acct of this.accounts || []) {
      if (acct?.id) accountLabelsById[acct.id] = acct.label;
    }
    const playerLabel =
      (this.accounts || []).find(a => a.id === this.selectedId)?.label ||
      (this.accounts || [])[0]?.label ||
      'Guardian';
    this.selectedPartner = row;
    this.selectedPartnerCard = buildSharedChronicleCard({
      playerLabel,
      partner: row,
      game: this.game === 'D1' ? 'D1' : 'D2',
      rank,
      accountLabelsById,
    });
    this.cdr.markForCheck();
  }

  closeSharedChronicle(): void {
    if (!this.selectedPartner && !this.selectedPartnerCard) return;
    this.selectedPartner = null;
    this.selectedPartnerCard = null;
    this.cdr.markForCheck();
  }

  onSharedChronicleOpenGame(which: 'first' | 'last'): void {
    if (!this.selectedPartner) return;
    void this.openPartnerGame(this.selectedPartner, which);
  }

  async openPartnerGame(row: FireteamPartnerRow, which: 'first' | 'last'): Promise<void> {
    const period = which === 'first' ? row.firstPlayedTogether : row.lastPlayedTogether;
    if (!period) {
      return;
    }
    const isD1 = this.game === 'D1';
    let instanceId = which === 'first' ? row.firstInstanceId : row.lastInstanceId;
    if (!isD1 && !instanceId && this.selectedId) {
      const activity = await this.activityDb.findD2ActivityByMembershipPeriod(this.selectedId, period);
      instanceId = activity?.activityDetails?.instanceId || activity?.instanceId;
    }
    if (!instanceId) {
      return;
    }
    this.pgcrModal.openPgcrLite({
      instanceId: String(instanceId),
      isD1,
      membershipId: this.selectedId || undefined,
      period,
      activityLabel: which === 'first' ? 'First played together' : 'Last played together',
    });
  }

  textPartners(): { sections: Array<{ title: string; rows: FireteamPartnerRow[] }>; total: number; shown: number } {
    return pageSections([{ title: 'Played with', rows: this.sortedPartners }], this.pageSize, this.textPages);
  }

  selectAccount(id: string): void {
    if (!id || id === this.selectedId || !this.accounts.some(account => account.id === id)) {
      return;
    }
    this.selectedId = id;
    this.buildWaitStartedAt = null;
    this.buildTimedOut = false;
    this.closeSharedChronicle();
    void this.reload();
  }

  /** Retry after a D1 network/timeout error (clears error and reloads). */
  retryD1Load(): void {
    this.d1Error = false;
    this.buildWaitStartedAt = null;
    this.buildTimedOut = false;
    this.closeSharedChronicle();
    void this.reload();
  }

  sortIndicator(column: PlayedWithSortColumn): string {
    if (this.sortColumn !== column) {
      return '';
    }
    return this.sortDirection === 'desc' ? ' ↓' : ' ↑';
  }

  private async reload(): Promise<void> {
    const token = ++this.reloadToken;
    this.subs.unsubscribe();
    this.subs = new Subscription();
    this.prefetch.cancel();
    this.clearPoll();

    if (!this.selectedId) {
      this.selectedPartner = null;
      this.selectedPartnerCard = null;
      this.session = null;
      this.coverage = null;
      this.sortedPartners = [];
      this.loading = false;
      this.building = false;
      this.prefetchActive = false;
      this.cdr.markForCheck();
      return;
    }

    const keepTable = this.sortedPartners.length > 0;
    this.loading = !keepTable;
    if (!keepTable) {
      this.building = false;
      this.buildingStatus = '';
      this.session = null;
      this.coverage = null;
      this.sortedPartners = [];
    }
    this.cdr.markForCheck();

    this.subs.add(
      this.prefetch.progress$.subscribe(p => {
        this.prefetchActive = p.active;
        this.prefetchRemaining = p.remainingThisRun;
        this.cdr.markForCheck();
      })
    );

    const session = await this.fireteamStats.createSession(
      [this.selectedId],
      s => {
        if (token !== this.reloadToken) {
          return;
        }
        this.applySession(s);
      },
      {
        lookupKey: this.partnerLookupKey || undefined,
        game: this.game === 'D1' ? 'D1' : undefined,
      }
    );

    if (token !== this.reloadToken) {
      return;
    }

    this.applySession(session);
    if (session.d1Unavailable) {
      this.loading = false;
      this.building = false;
      this.d1NotAvailable = true;
      this.d1Error = false;
      this.d1CoverageNote = session.d1CoverageCaveat || '';
      this.cdr.markForCheck();
      return;
    }
    this.d1NotAvailable = false;
    if (session.d1Error) {
      this.loading = false;
      this.building = false;
      this.d1Error = true;
      this.d1CoverageNote = session.d1CoverageCaveat || '';
      this.cdr.markForCheck();
      return;
    }
    this.d1Error = false;

    if (session.pendingBuild) {
      if (this.buildWaitStartedAt == null) {
        this.buildWaitStartedAt = Date.now();
      }
      const maxWait = session.statsUnreachable
        ? PlayedWithComponent.MAX_UNREACHABLE_WAIT_MS
        : PlayedWithComponent.MAX_BUILD_WAIT_MS;
      if (Date.now() - this.buildWaitStartedAt >= maxWait) {
        this.building = false;
        this.buildTimedOut = true;
        this.cdr.markForCheck();
        return;
      }
      this.pollTimer = setTimeout(() => {
        if (token === this.reloadToken) {
          void this.reload();
        }
      }, PlayedWithComponent.POLL_MS);
      return;
    }

    // Per-account session finished — refresh Tyra notes only when partner data changed.
    if (token === this.reloadToken) {
      this.emitPartnersReadyIfChanged();
    }

    if (session.fromApi) {
      // Some accounts still building (or refreshing newer games): keep polling so they join the list.
      const busy = !!session.partial || (session.accounts || []).some(a => a.refreshing);
      if (busy) {
        this.pollTimer = setTimeout(() => {
          if (token === this.reloadToken) {
            void this.reload();
          }
        }, PlayedWithComponent.POLL_MS);
      }
      return;
    }

    // Summary API is the source of truth when Played With is on — never crawl every PGCR.
    if (environment.enablePlayedWith) {
      return;
    }

    void this.prefetch.prefetchForMemberships([this.selectedId], (pgcrs: PrunedPgcr[]) => {
      if (token !== this.reloadToken || !this.session) {
        return;
      }
      this.session.mergePgcrBatch(pgcrs);
      this.coverage = this.session.coverage;
      this.applySort();
      this.cdr.markForCheck();
    });
  }

  private applySession(session: FireteamStatsSession): void {
    this.session = session;
    this.coverage = session.coverage;
    this.applySort();
    this.loading = false;
    this.building = !!session.pendingBuild;
    this.buildingStatus = session.pendingStatus || '';
    this.buildingProgress = session.pendingBuild
      ? formatBuildProgress(session.pendingStatus, session.pendingPosition, session.pendingProgress)
      : '';
    this.cdr.markForCheck();
  }

  /**
   * Emit partnersReady only when stored partner data for stories actually changed.
   * Does not call /played-with/stats for other accounts (that can queue server builds).
   */
  private emitPartnersReadyIfChanged(): void {
    const epoch = this.fireteamStats.getPartnersEpoch();
    if (epoch === this.lastEmittedPartnersEpoch) return;
    this.lastEmittedPartnersEpoch = epoch;
    this.partnersReady.emit();
  }

  private applySort(): void {
    if (!this.session) {
      this.sortedPartners = [];
      this.publishRegressionTop10();
      return;
    }
    this.sortedPartners = this.session.sortPartners(this.sortColumn, this.sortDirection);
    this.publishRegressionTop10();
    this.maybeApplyPartnerFocus();
  }

  private maybeApplyPartnerFocus(): void {
    const pending = this.fireteamStats.peekPartnerFocus();
    if (!pending || !this.sortedPartners.length) {
      return;
    }
    const hit = this.sortedPartners.find(p => String(p.membershipId) === String(pending));
    if (!hit) {
      return;
    }
    this.focusMembershipId = this.fireteamStats.consumePartnerFocus();
    // Scroll after the focused class is painted.
    setTimeout(() => {
      const el = document.querySelector('.played-with-row--focus');
      if (el && 'scrollIntoView' in el) {
        (el as HTMLElement).scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }, 0);
  }

  isFocusedPartner(row: FireteamPartnerRow): boolean {
    return !!this.focusMembershipId && String(row.membershipId) === String(this.focusMembershipId);
  }

  /** Feed Played With top 10 into the e2e regression probe (CODE_CLEANUP_SPEC). */
  private publishRegressionTop10(): void {
    const probe = (window as unknown as {
      __dcRegression?: { playedWithTop10?: Array<{ membershipId: string; displayName: string; activitiesTogether: number }> };
    }).__dcRegression;
    if (!probe) {
      return;
    }
    probe.playedWithTop10 = this.sortedPartners.slice(0, 10).map((p) => ({
      membershipId: String(p.membershipId),
      displayName: String(p.displayName || ''),
      activitiesTogether: Number(p.activitiesTogether) || 0
    }));
  }
}
