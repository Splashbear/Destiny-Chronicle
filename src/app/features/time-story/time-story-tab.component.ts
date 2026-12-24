import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnChanges,
  Output,
  SimpleChanges,
} from '@angular/core';
import { DestinyLoaderComponent } from '../../components/destiny-loader/destiny-loader.component';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { BreakdownMembershipScope, type ActivityCountRow } from '../../services/activity-breakdown.service';
import { TimeStoryService } from '../../services/time-story.service';
import { isDurationCappedSeconds } from '../../utils/activity-duration-seconds';
import { formatSecondsToHoursMinutes } from '../../utils/format-duration';
import { groupSharePercent, timeStoryFilteredYearGames, timeStoryFilteredYearSeconds, timeStoryGroupTable, timeStoryVisibleGroups, type TimeStoryByYearResult, type TimeStoryGroupStat, type TimeStoryGroupTableRow, type TimeStoryYearBar, type TimeStoryYearFilter } from '../../utils/time-story-by-year';
import { aggregateUnifiedCountRows, breakdownSectionColor, filterUnifiedByYear, type UnifiedBreakdownSource } from '../../utils/unified-breakdown-year';
import {
  TIME_STORY_RESULTS_PAGE_SIZE,
  formatTimeStoryResultDate,
  formatTimeStoryResultTime,
  pageTimeStoryYearGroupResults,
  type TimeStoryYearGroupPage,
  type TimeStoryYearGroupResultRow,
  type TimeStoryYearGroupResults,
} from '../../utils/time-story-year-group-results';
import { TIME_STORY_UNKNOWN_ACTIVITY } from '../../utils/time-story-eras';
import { PGCRModalService } from '../../services/pgcr-modal.service';
import {
  TIME_STORY_GROUP_COLORS,
  TIME_STORY_GROUP_IDS,
  TIME_STORY_GROUP_LABELS,
  type TimeStoryGroupId,
} from '../../utils/time-story-groups';
import {
  TIME_STORY_CHART_ARIA_LABEL,
  TIME_STORY_DETAIL_PROMPT,
  TIME_STORY_LABEL,
  TIME_STORY_LABEL_TOOLTIP,
  TIME_STORY_MEASUREMENT_NOTE,
  TIME_STORY_TITLE,
  TIME_STORY_VIEW_ACTIVITIES,
  TIME_STORY_BACK_TO_HOURS,
  TIME_STORY_RESULTS_EMPTY,
} from '../../utils/time-story-copy';

export interface TimeStoryAccountChip {
  displayName?: string;
  platform: string;
  game: 'D1' | 'D2';
}

export interface UnifiedYearViewEvent {
  year: TimeStoryYearFilter;
  rows: ActivityCountRow[];
  seconds: number;
  games: number;
  allYearsSeconds: number;
  allYearsGames: number;
}

interface TimeStorySelection {
  year: number;
  group: string;
  seconds: number;
  games: number;
  percent: number;
  atLeast?: boolean;
}

@Component({
  selector: 'app-time-story-tab',
  standalone: true,
  imports: [CommonModule, DestinyLoaderComponent, EmptyStateComponent],
  templateUrl: './time-story-tab.component.html',
  styleUrls: [
    '../../components/player-search/player-search-tab-shared.scss',
    './time-story-tab.component.scss',
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TimeStoryTabComponent implements OnChanges {
  @Input() scopes: BreakdownMembershipScope[] = [];
  @Input() identityByMembership: Record<string, string> = {};
  @Input() accounts: TimeStoryAccountChip[] = [];
  @Input() effectiveGame: 'D1' | 'D2' | 'Both' = 'Both';
  @Input() hasSelectedPlayers = false;
  /** When true, history is still writing; wait and compute once after it finishes. */
  @Input() syncInProgress = false;
  /** Settled career Active seconds from IndexedDB sums. Null until every account is loaded. */
  @Input() careerActiveSeconds: number | null = null;
  @Input() careerActiveAtLeast = false;
  @Output() openGroup = new EventEmitter<{ group: string; year: number }>();
  @Output() yearView = new EventEmitter<UnifiedYearViewEvent>();

  loading = false;
  result: TimeStoryByYearResult | null = null;
  selection: TimeStorySelection | null = null;
  readonly groupIds = TIME_STORY_GROUP_IDS;
  readonly labels = TIME_STORY_GROUP_LABELS;
  readonly colors = TIME_STORY_GROUP_COLORS;
  readonly formatTime = formatSecondsToHoursMinutes;
  readonly isDurationCapped = isDurationCappedSeconds;
  readonly share = groupSharePercent;
  readonly titleText = TIME_STORY_TITLE;
  readonly labelText = TIME_STORY_LABEL;
  readonly labelTooltip = TIME_STORY_LABEL_TOOLTIP;
  readonly measurementNote = TIME_STORY_MEASUREMENT_NOTE;
  readonly chartAriaLabel = TIME_STORY_CHART_ARIA_LABEL;
  readonly detailPrompt = TIME_STORY_DETAIL_PROMPT;
  readonly viewActivitiesLabel = TIME_STORY_VIEW_ACTIVITIES;
  readonly backToHoursLabel = TIME_STORY_BACK_TO_HOURS;
  readonly resultsEmptyText = TIME_STORY_RESULTS_EMPTY;
  readonly formatTimeStoryResultDate = formatTimeStoryResultDate;
  readonly formatTimeStoryResultTime = formatTimeStoryResultTime;
  readonly resultsPageSize = TIME_STORY_RESULTS_PAGE_SIZE;

  results: TimeStoryYearGroupResults | null = null;
  resultsPage: TimeStoryYearGroupPage | null = null;
  resultsLoading = false;
  /** Table / results year: a calendar year or all years. */
  yearFilter: TimeStoryYearFilter = 'all';
  readonly allYearsLabel = 'All years';
  records: UnifiedBreakdownSource[] = [];
  /** Empty means show every category. Not persisted, so a reload shows all. */
  selectedLegendGroups: string[] = [];
  tooltip: string | null = null;
  private chartTimeZone?: string;
  private resultsLoadGen = 0;

  private loadGen = 0;
  private reloadInFlight = false;
  private lastScopeKey = '';
  private lastIdentityKey = '';
  private lastGame: 'D1' | 'D2' | 'Both' | '' = '';

  constructor(
    private timeStory: TimeStoryService,
    private pgcrModal: PGCRModalService,
    private cdr: ChangeDetectorRef
  ) {}

  async ngOnChanges(changes: SimpleChanges): Promise<void> {
    if (!this.hasSelectedPlayers || this.scopes.length === 0) {
      this.result = null;
      this.records = [];
      this.selection = null;
      this.yearFilter = 'all';
      this.selectedLegendGroups = [];
      this.tooltip = null;
      this.emitYearView();
      this.clearResultsView();
      this.loading = false;
      this.lastScopeKey = '';
      this.lastIdentityKey = '';
      this.lastGame = '';
      this.cdr.markForCheck();
      return;
    }

    const scopeKey = this.scopes
      .map(s => `${s.game}:${s.membershipId}`)
      .join(',');
    const identityKey = Object.entries(this.identityByMembership || {})
      .map(([id, ident]) => `${id}=${ident}`)
      .sort()
      .join(',');
    const scopesChanged = scopeKey !== this.lastScopeKey;
    const identityChanged = identityKey !== this.lastIdentityKey;
    const gameChanged = this.effectiveGame !== this.lastGame;

    const syncJustFinished =
      !!changes['syncInProgress'] &&
      this.syncInProgress === false &&
      changes['syncInProgress'].previousValue === true;

    if (this.syncInProgress) {
      if (!this.result?.years.length) {
        this.loading = true;
        this.cdr.markForCheck();
      }
      return;
    }

    if (scopesChanged || identityChanged || gameChanged) {
      this.clearResultsView();
    }

    if (syncJustFinished || scopesChanged || identityChanged || gameChanged || !this.result) {
      this.lastScopeKey = scopeKey;
      this.lastIdentityKey = identityKey;
      this.lastGame = this.effectiveGame;
      // Same keys: do not stack another full year-bar pass while one is already running.
      if (this.reloadInFlight && !scopesChanged && !identityChanged && !gameChanged) {
        return;
      }
      await this.reload();
    }
  }

  get legendFilterActive(): boolean {
    return this.selectedLegendGroups.length > 0;
  }

  get maxYearSeconds(): number {
    const years = this.result?.years || [];
    return years.reduce((max, bar) => Math.max(max, this.filteredSeconds(bar)), 0) || 1;
  }

  visibleGroups(bar: TimeStoryYearBar): TimeStoryGroupStat[] {
    return timeStoryVisibleGroups(bar, this.selectedLegendGroups);
  }

  filteredSeconds(bar: TimeStoryYearBar): number {
    return timeStoryFilteredYearSeconds(bar, this.selectedLegendGroups);
  }

  filteredGames(bar: TimeStoryYearBar): number {
    return timeStoryFilteredYearGames(bar, this.selectedLegendGroups);
  }

  /** Unfiltered year keeps the "at least" prefix, including while a legend filter is on. */
  yearBarLabel(bar: TimeStoryYearBar): string {
    return formatSecondsToHoursMinutes(this.filteredSeconds(bar), { atLeast: !!bar.atLeast });
  }

  filterNote(): string | null {
    if (!this.legendFilterActive) return null;
    const names = this.selectedLegendGroups.map(group => this.groupLabel(group)).join(' + ');
    if (this.yearFilter !== 'all') {
      const bar = this.result?.years.find(item => item.year === this.yearFilter);
      if (!bar) return names;
      const filtered = this.filteredSeconds(bar);
      const pct = groupSharePercent(filtered, bar.seconds).toFixed(0);
      return `${names} · ${bar.year} · ${this.yearBarLabel(bar)} · ${pct}% of ${formatSecondsToHoursMinutes(bar.seconds, { atLeast: !!bar.atLeast })}`;
    }
    const filtered = (this.result?.years || []).reduce((sum, bar) => sum + this.filteredSeconds(bar), 0);
    const full = this.result?.totalSeconds || 0;
    const atLeast = !!(this.result?.atLeast || this.result?.years.some(bar => bar.atLeast));
    const pct = groupSharePercent(filtered, full).toFixed(0);
    return `${names} · ${this.allYearsLabel} · ${formatSecondsToHoursMinutes(filtered, { atLeast })} · ${pct}% of ${formatSecondsToHoursMinutes(full, { atLeast })}`;
  }

  get gameCaption(): string {
    if (this.effectiveGame === 'Both') return 'D1 and D2 combined';
    return this.effectiveGame;
  }

  barHeightPercent(bar: TimeStoryYearBar): number {
    return (this.filteredSeconds(bar) / this.maxYearSeconds) * 100;
  }

  segmentLabel(bar: TimeStoryYearBar, group: string, seconds: number, games: number, atLeast?: boolean): string {
    const hours = formatSecondsToHoursMinutes(seconds, { atLeast });
    const pct = groupSharePercent(seconds, bar.seconds).toFixed(1);
    return `${this.groupLabel(group)}, ${hours}, ${pct}% of ${bar.year}, ${games} ${games === 1 ? 'game' : 'games'}`;
  }

  showTooltip(bar: TimeStoryYearBar, part: TimeStoryGroupStat): void {
    this.tooltip = this.segmentLabel(bar, part.group, part.seconds, part.games, part.atLeast);
    this.cdr.markForCheck();
  }

  hideTooltip(): void {
    if (!this.tooltip) return;
    this.tooltip = null;
    this.cdr.markForCheck();
  }

  toggleLegendGroup(group: string): void {
    const next = this.selectedLegendGroups.includes(group)
      ? this.selectedLegendGroups.filter(id => id !== group)
      : [...this.selectedLegendGroups, group];
    this.selectedLegendGroups = next;
    this.keepSelectionVisible();
    this.cdr.markForCheck();
  }

  clearLegendFilter(): void {
    this.selectedLegendGroups = [];
    this.cdr.markForCheck();
  }

  isLegendSelected(group: string): boolean {
    return this.selectedLegendGroups.includes(group);
  }

  isLegendDimmed(group: string): boolean {
    return this.legendFilterActive && !this.isLegendSelected(group);
  }

  onSegmentKey(event: KeyboardEvent, bar: TimeStoryYearBar, group: string): void {
    const key = event.key;
    if (key !== 'ArrowUp' && key !== 'ArrowDown' && key !== 'ArrowLeft' && key !== 'ArrowRight') return;
    const years = this.result?.years || [];
    const yearIndex = years.findIndex(item => item.year === bar.year);
    if (yearIndex < 0) return;
    // Stack is column-reverse, so the first group sits at the bottom.
    const groups = this.visibleGroups(bar);
    const groupIndex = groups.findIndex(part => part.group === group);
    let nextYear = yearIndex;
    let nextGroup = groupIndex;
    if (key === 'ArrowUp') nextGroup = Math.min(groups.length - 1, groupIndex + 1);
    if (key === 'ArrowDown') nextGroup = Math.max(0, groupIndex - 1);
    if (key === 'ArrowRight' || key === 'ArrowLeft') {
      const step = key === 'ArrowRight' ? 1 : -1;
      let index = yearIndex + step;
      while (index >= 0 && index < years.length && this.visibleGroups(years[index]).length === 0) {
        index += step;
      }
      if (index < 0 || index >= years.length) return;
      nextYear = index;
    }
    const targetBar = years[nextYear];
    const targetGroups = targetBar ? this.visibleGroups(targetBar) : [];
    if (!targetBar || !targetGroups.length) return;
    const target = targetGroups[Math.min(Math.max(nextGroup, 0), targetGroups.length - 1)];
    event.preventDefault();
    const chart = (event.currentTarget as HTMLElement | null)?.closest('.time-story__chart');
    const button = chart?.querySelector<HTMLButtonElement>(
      `.time-story__seg[data-year="${targetBar.year}"][data-group="${target.group}"]`
    );
    button?.focus();
  }

  /** Click/tap or native button activation (Enter/Space). Hover and focus alone do not select. */
  selectSegment(bar: TimeStoryYearBar, group: string, seconds: number, games: number, atLeast?: boolean): void {
    this.yearFilter = bar.year;
    this.selection = {
      year: bar.year,
      group,
      seconds,
      games,
      percent: groupSharePercent(seconds, bar.seconds),
      ...(atLeast ? { atLeast: true } : {}),
    };
    this.emitYearView();
    this.cdr.markForCheck();
  }

  isYearSelected(bar: TimeStoryYearBar): boolean {
    return this.yearFilter === bar.year;
  }

  selectYear(year: number): void {
    if (!this.result) return;
    this.yearFilter = year;
    const bar = this.result.years.find(item => item.year === year);
    if (!bar) {
      this.cdr.markForCheck();
      return;
    }
    const group = this.selection?.group;
    const visible = this.visibleGroups(bar);
    const part = (group && visible.find(item => item.group === group)) ||
      (visible.length
        ? visible.reduce((best, item) => (item.seconds > best.seconds ? item : best), visible[0])
        : undefined);
    if (part) {
      this.selection = {
        year: bar.year,
        group: part.group,
        seconds: part.seconds,
        games: part.games,
        percent: groupSharePercent(part.seconds, bar.seconds),
        ...(part.atLeast ? { atLeast: true } : {}),
      };
    } else {
      this.selection = null;
    }
    this.emitYearView();
    this.cdr.markForCheck();
  }

  resetYearFilter(): void {
    this.yearFilter = 'all';
    this.emitYearView();
    this.cdr.markForCheck();
  }

  onYearPickerChange(event: Event): void {
    const value = (event.target as HTMLSelectElement)?.value;
    if (!value || value === 'all') {
      this.resetYearFilter();
      return;
    }
    const year = Number(value);
    if (Number.isFinite(year)) this.selectYear(year);
  }

  /** Year slice seconds for the default Breakdown view. Null on All years. */
  get headlineSeconds(): number | null {
    if (this.yearFilter !== 'all') {
      const bar = this.result?.years.find(item => item.year === this.yearFilter);
      if (this.legendFilterActive && bar) return this.filteredSeconds(bar);
      return this.groupTable.seconds;
    }
    if (this.legendFilterActive) {
      return (this.result?.years || []).reduce((sum, bar) => sum + this.filteredSeconds(bar), 0);
    }
    return this.careerActiveSeconds;
  }

  /** Games that belong with the headline: selected year, or the all-years chart count. */
  get headlineGames(): number {
    if (this.yearFilter !== 'all') {
      const bar = this.result?.years.find(item => item.year === this.yearFilter);
      if (this.legendFilterActive && bar) return this.filteredGames(bar);
      return this.groupTable.games;
    }
    if (this.legendFilterActive) {
      return (this.result?.years || []).reduce((sum, bar) => sum + this.filteredGames(bar), 0);
    }
    return this.result?.totalGames || 0;
  }

  /**
   * All-years Breakdown headline is the career Active total.
   * A selected year shows that year's chart total, not the career sum.
   * A legend filter changes only this chart total.
   */
  get careerHeadline(): string {
    if (this.legendFilterActive) {
      const atLeast = this.yearFilter !== 'all'
        ? !!this.result?.years.find(item => item.year === this.yearFilter)?.atLeast
        : !!(this.result?.atLeast || this.result?.years.some(bar => bar.atLeast));
      return this.formatTime(this.headlineSeconds ?? 0, { atLeast });
    }
    if (this.yearFilter !== 'all') {
      const bar = this.result?.years.find(item => item.year === this.yearFilter);
      return this.formatTime(this.groupTable.seconds, { atLeast: !!(bar?.atLeast || this.groupTable.atLeast) });
    }
    if (this.careerActiveSeconds == null) return '—';
    return this.formatTime(this.careerActiveSeconds, { atLeast: this.careerActiveAtLeast });
  }

  private keepSelectionVisible(): void {
    if (!this.selection || !this.result) return;
    const bar = this.result.years.find(item => item.year === this.selection!.year);
    if (!bar) return;
    const visible = this.visibleGroups(bar);
    if (visible.some(part => part.group === this.selection!.group)) return;
    const part = visible.length
      ? visible.reduce((best, item) => (item.seconds > best.seconds ? item : best), visible[0])
      : null;
    if (!part) {
      this.selection = null;
      return;
    }
    this.selection = {
      year: bar.year,
      group: part.group,
      seconds: part.seconds,
      games: part.games,
      percent: groupSharePercent(part.seconds, bar.seconds),
      ...(part.atLeast ? { atLeast: true } : {}),
    };
  }

  private pruneLegendFilter(): void {
    if (!this.selectedLegendGroups.length) return;
    const present = new Set<string>();
    for (const bar of this.result?.years || []) {
      for (const part of bar.groups) present.add(part.group);
    }
    this.selectedLegendGroups = this.selectedLegendGroups.filter(group => present.has(group));
    this.keepSelectionVisible();
  }

  get groupTable() {
    return timeStoryGroupTable(this.result, this.yearFilter);
  }

  get phoneBar(): TimeStoryYearBar | null {
    if (this.yearFilter === 'all') return null;
    return this.result?.years.find(bar => bar.year === this.yearFilter) ?? null;
  }

  yearFilterLabel(): string {
    return this.yearFilter === 'all' ? this.allYearsLabel : String(this.yearFilter);
  }

  groupLabel(group: string): string {
    return (this.labels as Record<string, string>)[group] || this.timeStory.labelForGroup(group);
  }

  groupColor(group: string): string {
    return (this.colors as Record<string, string>)[group] || breakdownSectionColor(group);
  }

  legendGroups(): string[] {
    const seen: string[] = [];
    const have = new Set<string>();
    const bars = this.yearFilter === 'all'
      ? (this.result?.years || [])
      : (this.phoneBar ? [this.phoneBar] : []);
    for (const bar of bars) {
      for (const part of bar.groups) {
        if (have.has(part.group)) continue;
        have.add(part.group);
        seen.push(part.group);
      }
    }
    // An active filter can be absent from the selected year and must stay toggleable.
    for (const group of this.selectedLegendGroups) {
      if (have.has(group)) continue;
      have.add(group);
      seen.push(group);
    }
    return seen;
  }

  emitYearView(): void {
    const filtered = filterUnifiedByYear(this.records, this.yearFilter, this.chartTimeZone);
    this.yearView.emit({
      year: this.yearFilter,
      rows: aggregateUnifiedCountRows(filtered),
      seconds: filtered.reduce((sum, row) => sum + row.seconds, 0),
      games: filtered.length,
      allYearsSeconds: this.result?.totalSeconds ?? 0,
      allYearsGames: this.result?.totalGames ?? 0,
    });
  }

  openTableGroup(row: TimeStoryGroupTableRow): void {
    const year = this.yearFilter === 'all' ? (this.selection?.year ?? this.result?.years[0]?.year ?? 0) : this.yearFilter;
    this.selection = {
      year,
      group: row.group,
      seconds: row.seconds,
      games: row.games,
      percent: row.percent,
      ...(row.atLeast ? { atLeast: true } : {}),
    };
    void this.viewSelectedActivities(this.yearFilter);
  }

  isSelected(bar: TimeStoryYearBar, group: string): boolean {
    return this.selection?.year === bar.year && this.selection?.group === group;
  }

  async viewSelectedActivities(yearOverride?: TimeStoryYearFilter): Promise<void> {
    if (!this.selection) return;
    // Parent clears leftover Activities-tab filters; results stay in this tab.
    this.openGroup.emit({ group: this.selection.group, year: this.selection.year });
    const gen = ++this.resultsLoadGen;
    this.resultsLoading = true;
    this.cdr.markForCheck();
    try {
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const year = yearOverride ?? this.yearFilter ?? this.selection.year;
      const table = timeStoryGroupTable(this.result, year);
      const chartGames = table.rows.find(row => row.group === this.selection!.group)?.games ?? this.selection.games;
      const results = await this.timeStory.getYearGroupResults(
        this.scopes,
        this.identityByMembership,
        year,
        this.selection.group,
        timeZone,
        chartGames
      );
      if (gen !== this.resultsLoadGen) return;
      this.results = results;
      this.setResultsPage(1);
    } catch (err) {
      if (gen !== this.resultsLoadGen) return;
      console.error('Time story year-group results failed', err);
      this.results = null;
      this.resultsPage = null;
    } finally {
      if (gen === this.resultsLoadGen) {
        this.resultsLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  clearResultsView(): void {
    this.resultsLoadGen += 1;
    this.results = null;
    this.resultsPage = null;
    this.resultsLoading = false;
    this.cdr.markForCheck();
  }

  setResultsPage(page: number): void {
    if (!this.results) {
      this.resultsPage = null;
      return;
    }
    this.resultsPage = pageTimeStoryYearGroupResults(
      this.results.rows,
      page,
      this.resultsPageSize
    );
    this.cdr.markForCheck();
  }

  activityNameForRow(row: TimeStoryYearGroupResultRow): string {
    const fromUnify = this.displayNameFromUnify(row);
    if (fromUnify) return fromUnify;
    return this.timeStory.activityNameForSource(row.game, row.activityHash);
  }

  openResultPgcr(row: TimeStoryYearGroupResultRow): void {
    const instanceId = row.instanceId != null ? String(row.instanceId).trim() : '';
    if (!instanceId) return;
    this.pgcrModal.openPgcrLite({
      instanceId,
      isD1: row.game === 'D1',
      membershipId: row.membershipId ? String(row.membershipId) : undefined,
      period: row.period || undefined,
      activityLabel: this.activityNameForRow(row),
    });
  }

  private displayNameFromUnify(row: TimeStoryYearGroupResultRow): string | null {
    const base = (row.baseName || '').trim();
    if (!base || base === TIME_STORY_UNKNOWN_ACTIVITY || /^Unknown\b/i.test(base)) {
      return null;
    }
    const variant = (row.variantName || '').trim();
    return variant ? `${base}: ${variant}` : base;
  }

  resultsScopeCaption(): string {
    if (this.accounts.length) {
      return this.accounts
        .map(acct => {
          const name = (acct.displayName || '').trim();
          const bits = [name, acct.platform, acct.game].filter(Boolean);
          return bits.join(' · ');
        })
        .join(', ');
    }
    return this.gameCaption;
  }

  resultsCountNote(): string | null {
    if (!this.results || this.results.countMatchesChart) return null;
    const list = this.results.totalGames;
    const chart = this.results.chartGames;
    return `This list has ${list.toLocaleString()} ${list === 1 ? 'game' : 'games'}. The chart showed ${chart?.toLocaleString()} for this selection.`;
  }

  private async reload(): Promise<void> {
    const gen = ++this.loadGen;
    this.reloadInFlight = true;
    if (!this.hasSelectedPlayers || this.scopes.length === 0) {
      this.result = null;
      this.records = [];
      this.selection = null;
      this.yearFilter = 'all';
      this.selectedLegendGroups = [];
      this.tooltip = null;
      this.emitYearView();
      this.clearResultsView();
      this.loading = false;
      this.reloadInFlight = false;
      this.cdr.markForCheck();
      return;
    }
    const showSpinner = !this.result?.years.length;
    this.loading = showSpinner;
    this.cdr.markForCheck();
    try {
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      this.chartTimeZone = timeZone;
      this.timeStory.clearUnifiedCache();
      const view = await this.timeStory.getUnifiedView(this.scopes, this.identityByMembership, timeZone);
      if (gen !== this.loadGen) return;
      const firstLoad = !this.result?.years.length;
      this.records = view.records;
      this.result = view.bars;
      this.syncSelectionToResult(view.bars);
      if (firstLoad && this.selection) this.yearFilter = this.selection.year;
      this.pruneLegendFilter();
      this.emitYearView();
    } catch (err) {
      if (gen !== this.loadGen) return;
      console.error('Time story year bars failed', err);
      this.result = { years: [], totalSeconds: 0, totalGames: 0 };
      this.records = [];
      this.selection = null;
      this.emitYearView();
    } finally {
      if (gen === this.loadGen) {
        this.loading = false;
        this.reloadInFlight = false;
        this.cdr.markForCheck();
      }
    }
  }

  private syncSelectionToResult(result: TimeStoryByYearResult): void {
    if (!result.years.length) {
      this.selection = null;
      return;
    }
    if (this.selection) {
      const year = result.years.find(bar => bar.year === this.selection!.year);
      const part = year?.groups.find(group => group.group === this.selection!.group);
      if (year && part) {
        this.selection = {
          year: year.year,
          group: part.group,
          seconds: part.seconds,
          games: part.games,
          percent: groupSharePercent(part.seconds, year.seconds),
          ...(part.atLeast ? { atLeast: true } : {}),
        };
        return;
      }
    }
    this.selection = this.defaultSelection(result);
  }

  private defaultSelection(result: TimeStoryByYearResult): TimeStorySelection | null {
    const year = result.years[0];
    if (!year?.groups.length) return null;
    const part = year.groups.reduce((best, group) => (group.seconds > best.seconds ? group : best), year.groups[0]);
    return {
      year: year.year,
      group: part.group,
      seconds: part.seconds,
      games: part.games,
      percent: groupSharePercent(part.seconds, year.seconds),
      ...(part.atLeast ? { atLeast: true } : {}),
    };
  }
}
