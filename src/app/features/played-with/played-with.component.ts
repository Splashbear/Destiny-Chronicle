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
import { firstValueFrom, Subscription } from 'rxjs';
import type { BungieMembershipType } from 'bungie-api-ts/user';
import { BungieApiService } from '../../core/data/bungie-api.service';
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
  playedWithAccountFromAccountKeys,
  playedWithAccountValue,
} from '../../utils/played-with-accounts';
import { TextViewService } from '../../services/text-view.service';
import { pageSections, playedWithDisplayName } from '../../utils/text-tab-rows';
import { ActivityDbService } from '../../services/activity-db.service';
import { PGCRModalService } from '../../services/pgcr-modal.service';
import { environment } from '../../../environments/environment';
import {
  buildSharedChronicleCard,
  computeOverallPartnerRank,
  extractLinkedMembershipIds,
  type SharedChronicleCard,
} from '../../utils/shared-chronicle-card';
import { SharedChronicleCardComponent } from './shared-chronicle-card.component';

/**
 * Stable key for a set of membership ids. The parent binds a getter that returns a new
 * array on every change-detection pass, so reference equality cannot be used.
 */
/**
 * Honest progress line from the server's real counts. Returns '' when the server reported none.
 * Stages: queued (position) → loading games per account → scanning archive batches → player times in crowded games → ranking.
 */
export function formatBuildProgress(
  status: string | undefined,
  position: number | null | undefined,
  p: PlayedWithBuildProgress | null | undefined
): string {
  const n = (x: number) => x.toLocaleString('en-US');
  if (p) {
    if (p.stage === 'loading_games' && !p.accountsTotal) {
      return 'Loading game history…';
    }
    if (p.stage === 'loading_games') {
      return `Loading game history: ${n(p.accountsLoaded)} of ${n(p.accountsTotal)} accounts (${n(p.games)} games found)`;
    }
    if (p.stage === 'scanning' && p.batchesTotal) {
      const pct = Math.floor(((p.batchesDone || 0) / p.batchesTotal) * 100);
      return `Scanning ${n(p.games)} games for fireteam members: ${pct}% (${n(p.batchesDone || 0)} of ${n(p.batchesTotal)} archive batches)`;
    }
    if (p.stage === 'scanning' && p.games) {
      return `Scanning ${n(p.games)} games for fireteam members…`;
    }
    if (p.stage === 'cap_times') {
      return `Checking player times in crowded games: ${n(p.batchesDone || 0)} of ${n(p.batchesTotal || 0)}`;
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

const D1_PROGRESS_ORDER: Record<PlayedWithBuildProgress['stage'], number> = {
  loading_games: 0,
  scanning: 1,
  cap_times: 2,
  ranking: 3,
  bungie_history: 4,
  bungie_pgcrs: 5,
};

/** True when a D1 poll reports an earlier point of the same build than the one already shown. */
function isEarlierD1Progress(next: PlayedWithBuildProgress, previous: PlayedWithBuildProgress): boolean {
  const nextStage = D1_PROGRESS_ORDER[next.stage];
  const previousStage = D1_PROGRESS_ORDER[previous.stage];
  if (nextStage === undefined || previousStage === undefined) return false;
  if (nextStage !== previousStage) return nextStage < previousStage;
  if (next.stage === 'scanning' || next.stage === 'cap_times') {
    if (!previous.batchesTotal) return false;
    if (!next.batchesTotal) return true;
    return (next.batchesDone || 0) / next.batchesTotal < (previous.batchesDone || 0) / previous.batchesTotal;
  }
  if (next.stage === 'loading_games') {
    return (next.accountsLoaded || 0) < (previous.accountsLoaded || 0);
  }
  if (next.stage === 'bungie_pgcrs') {
    return (next.pgcrsDone || 0) < (previous.pgcrsDone || 0);
  }
  return false;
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
  private readonly bungieApi = inject(BungieApiService, { optional: true });
  /** Session cache of Bungie-verified linked membership IDs per partner membershipId. */
  private static readonly linkedIdsCache = new Map<string, string[]>();

  static clearLinkedIdsCache(): void {
    PlayedWithComponent.linkedIdsCache.clear();
  }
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
  /** Loaded partner rows from the opposite game (used only for exact-ID badge + verified Shared Chronicle enrichment). */
  @Input() otherGamePartners: ReadonlyArray<FireteamPartnerRow> = [];
  /** Parent republishes Tyra notes once when partners are ready for stories. */
  @Output() partnersReady = new EventEmitter<void>();
  /** Emits the latest loaded partner rows for this game (for the opposite game's cross-game badge/card). */
  @Output() partnersLoaded = new EventEmitter<FireteamPartnerRow[]>();
  selectedId = '';
  /** Platform of the selected Destiny 1 account. Undefined when the platform is unknown. */
  selectedType: number | undefined;
  private accountKeysKey = '';
  /** Last FireteamStats partnersEpoch we emitted for — skip polls with unchanged data. */
  private lastEmittedPartnersEpoch = -1;

  session: FireteamStatsSession | null = null;
  coverage: FireteamCoverage | null = null;
  sortedPartners: FireteamPartnerRow[] = [];
  /** Account the visible table and build panel belong to. Empty until the first result. */
  private tableAccountId = '';
  /** Destiny 1 platform for `tableAccountId`. The same membership id can exist on two platforms. */
  private tableAccountType: number | undefined;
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
  /** Furthest progress shown for the current build; also drives the progress bar. */
  buildingProgressData: PlayedWithBuildProgress | null = null;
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
  private sharedChronicleToken = 0;
  private otherGamePartnerIds = new Set<string>();
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private static readonly POLL_MS = 15_000;
  static MAX_BUILD_WAIT_MS = 20 * 60_000;
  /** D1 builds restarted by the server may keep reporting pending; stop polling after two hours. */
  static readonly MAX_D1_BUILD_WAIT_MS = 2 * 60 * 60_000;
  private d1RefreshWaitStartedAt: number | null = null;
  private d1RefreshPoll = false;
  /** Stats null / API disabled — stop "building" after a few polls, not 20 minutes. */
  static MAX_UNREACHABLE_WAIT_MS = 45_000;
  private idsKey = '';
  private buildWaitStartedAt: number | null = null;

  /** Drop coverage wording from notes shown in Played With. Internal counts stay unchanged. */
  playedWithUserNote(note: string | null | undefined): string {
    const text = String(note || '').trim();
    if (!text) return '';
    return text.replace(/^\s*D1 coverage:\s*/i, '').replace(/\bcoverage\b/gi, 'match history');
  }

  constructor(
    public uiI18n: UiI18nService,
    private fireteamStats: FireteamStatsService,
    private prefetch: PlayedWithPrefetchService,
    private cdr: ChangeDetectorRef,
    private siteAnalytics: SiteAnalyticsService
  ) {}

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['otherGamePartners']) {
      const ids = new Set<string>();
      for (const p of this.otherGamePartners || []) {
        const id = p?.membershipId != null ? String(p.membershipId).trim() : '';
        if (id) ids.add(id);
      }
      this.otherGamePartnerIds = ids;
      if (this.selectedPartner) {
        const cached = PlayedWithComponent.linkedIdsCache.get(String(this.selectedPartner.membershipId).trim());
        this.selectedPartnerCard = this.buildPartnerCard(this.selectedPartner, cached);
        this.cdr.markForCheck();
      }
    }
    if (changes['game'] && !changes['game'].firstChange) {
      this.closeSharedChronicle();
    }
    let accountsChanged = false;
    if (changes['accounts']) {
      // Parent passes a fresh array each change-detection pass; only reload when the set
      // of ids actually changes. Otherwise every CD cycle restarted the load and discarded
      // the in-flight result, leaving the tab blank forever.
      const key = membershipIdsKey((this.accounts || []).map(account =>
        this.game === 'D1' && account.membershipType != null
          ? `${account.membershipType}:${account.id}`
          : account.id
      ));
      if (key !== this.idsKey || changes['accounts'].firstChange) {
        accountsChanged = key !== this.idsKey || changes['accounts'].firstChange;
        const matched = this.accounts.find(account => this.sameAccount(account));
        const sameId = this.accounts.filter(account => account.id === this.selectedId);
        // A lone account keeps its membership id when only the recorded platform changes.
        const keep = matched || (sameId.length === 1 ? sameId[0] : undefined);
        this.idsKey = key;
        if (!keep) {
          this.selectedId = this.accounts[0]?.id || '';
          this.selectedType = this.accounts[0]?.membershipType;
        } else {
          this.selectedId = keep.id;
          this.selectedType = keep.membershipType;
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
    const fromCards = playedWithAccountFromAccountKeys(
      this.accountKeys,
      this.accounts,
      this.selectedAccount() || null,
      this.game === 'D1' ? 'D1' : 'D2'
    );
    if (fromCards && !this.sameAccount(fromCards)) {
      this.selectedId = fromCards.id;
      this.selectedType = fromCards.membershipType;
      this.buildWaitStartedAt = null;
      this.buildTimedOut = false;
      this.closeSharedChronicle();
      void this.reload();
      return;
    }

    const lookup = changes['partnerLookupKey'];
    const gameChange = changes['game'];
    const lookupChanged = this.game === 'D1' && !!lookup && !lookup.firstChange &&
      lookup.previousValue !== lookup.currentValue;
    const gameChanged = !!gameChange && !gameChange.firstChange &&
      gameChange.previousValue !== gameChange.currentValue &&
      (this.game === 'D1' || gameChange.previousValue === 'D1');
    if ((lookupChanged || gameChanged) && !accountsChanged) {
      this.buildWaitStartedAt = null;
      this.buildTimedOut = false;
      // Never carry the previous lookup's panel or table into the new one.
      this.tableAccountId = '';
      this.tableAccountType = undefined;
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
    // A request still in flight must not restart polling after the component is gone.
    this.reloadToken += 1;
    this.sharedChronicleToken += 1;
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

  d1RefreshProgress(progress: PlayedWithBuildProgress | null | undefined): string {
    return formatBuildProgress('running', null, progress);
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

  hasExactOtherGameMatch(row: FireteamPartnerRow): boolean {
    const id = row?.membershipId != null ? String(row.membershipId).trim() : '';
    return !!id && this.otherGamePartnerIds.has(id);
  }

  private buildPartnerCard(
    row: FireteamPartnerRow,
    linkedMembershipIds?: ReadonlyArray<string>
  ): SharedChronicleCard {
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
      this.selectedAccount()?.label ||
      (this.accounts || [])[0]?.label ||
      'Guardian';
    return buildSharedChronicleCard({
      playerLabel,
      partner: row,
      game: this.game === 'D1' ? 'D1' : 'D2',
      rank,
      accountLabelsById,
      otherGamePartners: this.otherGamePartners,
      linkedMembershipIds,
    });
  }

  openSharedChronicle(row: FireteamPartnerRow): void {
    const openToken = ++this.sharedChronicleToken;
    const partnerId = row?.membershipId != null ? String(row.membershipId).trim() : '';
    const cachedLinked = partnerId ? PlayedWithComponent.linkedIdsCache.get(partnerId) : undefined;

    this.selectedPartner = row;
    this.selectedPartnerCard = this.buildPartnerCard(row, cachedLinked);
    this.cdr.markForCheck();

    // On-click Bungie GetLinkedProfiles enrichment (zero cold-load cost, session-cached, token-guarded).
    if (
      !cachedLinked &&
      partnerId &&
      (this.otherGamePartners?.length || 0) > 0 &&
      this.bungieApi?.getLinkedProfiles
    ) {
      void this.enrichSharedChronicleWithLinkedProfiles(partnerId, openToken);
    }
  }

  private async enrichSharedChronicleWithLinkedProfiles(
    partnerId: string,
    openToken: number
  ): Promise<void> {
    try {
      const resp = await firstValueFrom(
        this.bungieApi!.getLinkedProfiles(-1 as BungieMembershipType, partnerId)
      );
      if (
        openToken !== this.sharedChronicleToken ||
        !this.selectedPartner ||
        String(this.selectedPartner.membershipId).trim() !== partnerId
      ) {
        return;
      }
      if (!resp || typeof resp !== 'object' || !(resp as { Response?: unknown }).Response) {
        return;
      }
      const linkedIds = extractLinkedMembershipIds(resp);
      PlayedWithComponent.linkedIdsCache.set(partnerId, linkedIds);
      const hasAdditional = linkedIds.some(id => id !== partnerId);
      if (!hasAdditional) return;
      this.selectedPartnerCard = this.buildPartnerCard(this.selectedPartner, linkedIds);
      this.cdr.markForCheck();
    } catch {
      // Silently ignore API errors; the instant card stays open.
    }
  }

  closeSharedChronicle(): void {
    this.sharedChronicleToken += 1;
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

  accountValue(account: PlayedWithAccountChoice): string {
    return playedWithAccountValue(account, this.game === 'D1' ? 'D1' : 'D2');
  }

  get selectedAccountValue(): string {
    const account = this.selectedAccount();
    return account ? this.accountValue(account) : this.selectedId;
  }

  selectAccount(value: string): void {
    const account = this.accounts.find(item => this.accountValue(item) === value)
      || this.accounts.find(item => item.id === value);
    if (!account || this.sameAccount(account)) {
      return;
    }
    this.selectedId = account.id;
    this.selectedType = account.membershipType;
    this.buildWaitStartedAt = null;
    this.buildTimedOut = false;
    this.closeSharedChronicle();
    void this.reload();
  }

  private selectedAccount(): PlayedWithAccountChoice | undefined {
    return (this.accounts || []).find(account => this.sameAccount(account));
  }

  private sameAccount(account: PlayedWithAccountChoice): boolean {
    if (account.id !== this.selectedId) return false;
    if (this.game !== 'D1' || this.selectedType == null || account.membershipType == null) return true;
    return account.membershipType === this.selectedType;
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

  private async reload(poll = false): Promise<void> {
    const refreshPoll = this.d1RefreshPoll;
    this.d1RefreshPoll = false;
    if (!refreshPoll && !poll) this.d1RefreshWaitStartedAt = null;
    const token = ++this.reloadToken;
    this.subs.unsubscribe();
    this.subs = new Subscription();
    this.prefetch.cancel();
    this.clearPoll();

    if (!this.selectedId) {
      this.sharedChronicleToken += 1;
      this.selectedPartner = null;
      this.selectedPartnerCard = null;
      this.session = null;
      this.coverage = null;
      this.sortedPartners = [];
      this.tableAccountId = '';
      this.tableAccountType = undefined;
      this.partnersLoaded.emit([]);
      this.loading = false;
      this.building = false;
      this.buildingStatus = '';
      this.prefetchActive = false;
      this.cdr.markForCheck();
      return;
    }

    // Keep the current table and build only for a poll, or when they belong to the account now selected.
    const sameAccount = this.tableAccountId === this.selectedId
      && (this.game !== 'D1' || this.tableAccountType === this.selectedType);
    const keepCurrent = poll || sameAccount;
    const keepTable = keepCurrent && this.sortedPartners.length > 0;
    // A poll of the same build keeps the visible panel and its last progress until the response arrives.
    const keepBuilding = keepCurrent && this.building;
    this.loading = !keepTable && !keepBuilding;
    if (!keepTable && !keepBuilding) {
      this.building = false;
      this.buildingStatus = '';
      this.session = null;
      this.coverage = null;
      this.sortedPartners = [];
      this.tableAccountId = '';
      this.tableAccountType = undefined;
    }
    // A new account or lookup starts its own progress. Keeping the old table must not keep the old bar.
    if (!poll) {
      this.buildingProgress = '';
      this.buildingProgressData = null;
    }
    this.cdr.markForCheck();

    this.subs.add(
      this.prefetch.progress$.subscribe(p => {
        this.prefetchActive = p.active;
        this.prefetchRemaining = p.remainingThisRun;
        this.cdr.markForCheck();
      })
    );

    const selectedType = this.game === 'D1' ? this.selectedAccount()?.membershipType : undefined;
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
        ...(selectedType != null ? { membershipTypes: { [this.selectedId]: selectedType } } : {}),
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
      const continueD1 = this.game === 'D1' && !session.statsUnreachable;
      const limit = continueD1 ? PlayedWithComponent.MAX_D1_BUILD_WAIT_MS : maxWait;
      if (Date.now() - this.buildWaitStartedAt >= limit) {
        this.loading = false;
        this.building = false;
        this.buildTimedOut = true;
        this.cdr.markForCheck();
        return;
      }
      const waited = Date.now() - this.buildWaitStartedAt;
      // D1 keeps polling until the build finishes or fails, up to two hours, backing off for long builds.
      const delay = continueD1
        ? Math.min(
          waited < 30_000 ? 2_000
            : waited < 5 * 60_000 ? 5_000
            : waited < PlayedWithComponent.MAX_BUILD_WAIT_MS ? 15_000
            : 30_000,
          PlayedWithComponent.MAX_D1_BUILD_WAIT_MS - waited)
        : PlayedWithComponent.POLL_MS;
      this.pollTimer = setTimeout(() => {
        if (token === this.reloadToken) {
          void this.reload(true);
        }
      }, delay);
      return;
    }

    if (this.game === 'D1') {
      // The next D1 build starts with the short polling interval again.
      this.buildWaitStartedAt = null;
    }

    // Per-account session finished — refresh Tyra notes only when partner data changed.
    if (token === this.reloadToken) {
      this.emitPartnersReadyIfChanged();
    }

    if (session.fromApi) {
      // Some accounts still building (or refreshing newer games): keep polling so they join the list.
      const busy = !!session.partial || (session.accounts || []).some(a => a.refreshing);
      if (busy) {
        const d1 = this.game === 'D1';
        if (d1) {
          if (this.d1RefreshWaitStartedAt == null) this.d1RefreshWaitStartedAt = Date.now();
          if (Date.now() - this.d1RefreshWaitStartedAt >= PlayedWithComponent.MAX_D1_BUILD_WAIT_MS) {
            this.d1RefreshWaitStartedAt = null;
            this.loading = false;
            this.building = false;
            this.buildTimedOut = true;
            this.cdr.markForCheck();
            return;
          }
        }
        this.pollTimer = setTimeout(() => {
          if (token === this.reloadToken) {
            this.d1RefreshPoll = d1;
            void this.reload();
          }
        }, PlayedWithComponent.POLL_MS);
      } else {
        this.d1RefreshWaitStartedAt = null;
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
    const wasBuilding = this.building;
    this.session = session;
    this.coverage = session.coverage;
    this.tableAccountId = this.selectedId;
    this.tableAccountType = this.selectedType;
    this.applySort();
    const allPartners =
      typeof (session as { getPartners?: () => FireteamPartnerRow[] }).getPartners === 'function'
        ? session.getPartners()
        : this.sortedPartners;
    this.partnersLoaded.emit(allPartners);
    this.loading = false;
    this.building = !!session.pendingBuild;
    this.buildingStatus = session.pendingStatus || '';
    let progress = session.pendingBuild ? session.pendingProgress ?? null : null;
    let text = session.pendingBuild
      ? formatBuildProgress(session.pendingStatus, session.pendingPosition, progress)
      : '';
    // A poll of the same build can briefly report an earlier step, or requested/running with no counts. Keep the last bar until a later step or the result arrives.
    if (session.pendingBuild && this.game === 'D1' && wasBuilding && this.buildingProgress) {
      const previous = this.buildingProgressData;
      const regressed = !text ||
        (!!previous && (!progress || isEarlierD1Progress(progress, previous)));
      if (regressed) {
        progress = previous;
        text = this.buildingProgress;
      }
    }
    this.buildingProgressData = progress;
    this.buildingProgress = text;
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
