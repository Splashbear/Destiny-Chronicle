import { formatSecondsToHoursMinutes } from './format-duration';
import { TyraDossierNotesContext, TyraNotesTab } from './tyra-dossier-notes';
import type {
  TyraFirstsLeanRow,
  TyraInsightSources,
  TyraMedalLean,
  TyraSeasonColumnLean,
  TyraTitleLean,
  TyraTodayYearSlice,
} from './tyra-insights';
import type { TimeStoryEraItem } from './time-story-eras';
import type { TimeStoryYearBar } from './time-story-by-year';
import type { TyraDayRollup } from './tyra-day-rollup';
import { isTyraInsightSnapshotReady } from './tyra-insight-snapshot';
import { buildTyraStorySources } from './tyra-story-sources';
import type { UnifiedBreakdownSource } from './unified-breakdown-year';

/** Minimal host surface for building Tyra dossier notes (pure; no Angular). */
export interface TyraNotesContextHost {
  selectedPlayers: any[];
  activeTab: string;
  dossierHeaderTitle?: string;
  selectedYear?: number;
  selectedMonth?: number;
  selectedDay?: number;
  selectedDate?: string;
  formatSelectedDateLabel?: () => string;
  accountStatsPending?: boolean;
  timeStorySyncInProgress?: boolean;
  loadingActivities?: Record<string, boolean> | any;
  todayCardSummary?: {
    activityCount?: number;
    yearCount?: number;
    durationLabel?: string;
  };
  todayFeaturedMoment?: { name?: string; kind?: string; year?: number | string } | null;
  groupedActivitiesByAccount?: any[];
  getAggregateFirstEver?: (game: 'D1' | 'D2') => any;
  getActivityName?: (row: any, isD1: boolean) => string;
  loadingGuardianFirsts?: boolean;
  breakdownActiveTimeSeconds?: number;
  activityBreakdownSummaryCards?: any[];
  formatSecondsToHoursMinutes?: (secs: number) => string;
  aggregatedTitles?: any[];
  loadingTitlesOverall?: boolean;
  /** Injected for tests; defaults to `new Date().getHours()`. */
  localHour?: number;
  /** Cached Time Story insight snapshot (eras / year bars / day rollup). */
  tyraInsightEras?: TimeStoryEraItem[] | null;
  tyraInsightYearBarsByGame?: Partial<Record<'D1' | 'D2', { years: TimeStoryYearBar[] }>> | null;
  tyraInsightDayRollup?: TyraDayRollup | null;
  tyraInsightPending?: boolean;
  /** Class playtime seconds (Bungie minutesPlayed; includes orbit). */
  tyraClassSeconds?: { Hunter: number; Titan: number; Warlock: number } | null;
  /** All-years breakdown rows for idea 10 (not the year-filtered UI slice). */
  tyraAllYearsBreakdownRows?: Array<{
    game: 'D1' | 'D2';
    mode?: number | null;
    referenceId?: string | number | null;
    baseName?: string | null;
    timeSeconds?: number;
    runs?: number;
  }> | null;
  /** Fallback only when the all-years snapshot is missing. */
  activityBreakdownRows?: Array<{
    game: 'D1' | 'D2';
    mode?: number | null;
    referenceId?: string | number | null;
    baseName?: string | null;
    timeSeconds?: number;
    runs?: number;
  }> | null;
  /** In-memory Played With partners only. */
  getTyraPlayedWithPartners?: () => Array<{
    displayName: string;
    activitiesTogether: number;
    firstPlayedTogether?: string | null;
    firstInstanceId?: string | null;
    firstActivityName?: string | null;
    timeTogetherSeconds?: number;
  }>;
  /** Unified Time Story records for longer stories. */
  tyraStoryRecords?: UnifiedBreakdownSource[] | null;
  /** D2 raid rosters already fetched for stories. */
  tyraStoryRosters?: Array<{
    instanceId: string;
    durationSeconds: number;
    period: string;
    partnerNames: string[];
  }> | null;
  /** Lean Firsts snapshot (already-loaded raids/dungeons only). */
  getTyraFirstsLean?: () => TyraFirstsLeanRow[] | null;
  /** Heatmap season columns when settled. */
  tyraSeasonColumns?: TyraSeasonColumnLean[] | null;
  /** Titles lean rows for closest-unearned-seal. */
  getTyraTitlesLean?: () => TyraTitleLean[] | null;
  /** Accomplishments medals already in memory (never fetch). */
  tyraMedalsLean?: TyraMedalLean[] | null;
  breakdownActiveDurationIncomplete?: boolean;
}

/**
 * Build the Tyra notes snapshot from already-loaded dossier fields.
 * Pending is per source — career / profile load must not blank a settled tab.
 */
export function buildTyraNotesContext(
  host: TyraNotesContextHost
): TyraDossierNotesContext | null {
  const players = host.selectedPlayers || [];
  if (!players.length) return null;

  let tab = host.activeTab;
  if (tab === 'timeStory') tab = 'breakdown';
  if (tab === 'heatmap') tab = 'heatmap';
  const notesTab: TyraNotesTab =
    tab === 'activities' ||
    tab === 'firsts' ||
    tab === 'breakdown' ||
    tab === 'titles' ||
    tab === 'playedWith' ||
    tab === 'heatmap' ||
    tab === 'accomplishments'
      ? (tab as TyraNotesTab)
      : 'other';

  const name =
    String(host.dossierHeaderTitle || 'Guardian')
      .split('#')[0]
      .trim() || 'Guardian';
  const accountKey = players
    .map((p: any) => `${p.game || ''}|${p.membershipType || ''}|${p.membershipId || ''}`)
    .sort()
    .join(',');
  const y = host.selectedYear ?? new Date().getFullYear();
  const m = String(host.selectedMonth || 1).padStart(2, '0');
  const d = String(host.selectedDay || 1).padStart(2, '0');
  const dateKey = `${y}-${m}-${d}`;
  const dateLabel =
    typeof host.formatSelectedDateLabel === 'function'
      ? host.formatSelectedDateLabel()
      : dateKey;
  const careerPending = !!(host.accountStatsPending || host.timeStorySyncInProgress);
  const dayBrowseLoading = !!(
    host.selectedDate && host.loadingActivities?.[host.selectedDate]
  );
  const localHour =
    host.localHour != null && Number.isFinite(host.localHour)
      ? host.localHour
      : new Date().getHours();

  const hasInsightSnapshot = isTyraInsightSnapshotReady({
    eras: host.tyraInsightEras,
    yearBarsByGame: host.tyraInsightYearBarsByGame,
    dayRollup: host.tyraInsightDayRollup,
  });
  // Mid-load silence only while the snapshot itself is missing/in-flight —
  // career sync alone must not blank eligible era / streak facts.
  // An empty dayRollup shell is NOT a ready snapshot.
  const partners =
    typeof host.getTyraPlayedWithPartners === 'function'
      ? host.getTyraPlayedWithPartners() || null
      : null;
  const rawBreakdown =
    host.tyraAllYearsBreakdownRows || host.activityBreakdownRows || [];
  const breakdownRows = rawBreakdown
    .filter(r => r && (r.game === 'D1' || r.game === 'D2'))
    .map(r => ({
      game: r.game as 'D1' | 'D2',
      mode: r.mode,
      referenceId: r.referenceId,
      baseName: r.baseName || null,
      timeSeconds: Number(r.timeSeconds) || 0,
      runs: r.runs,
    }));
  const firstsLean =
    typeof host.getTyraFirstsLean === 'function' ? host.getTyraFirstsLean() || null : null;
  // Stay silent on closest-seal while titles are still loading (even if rows exist).
  const titlesLean =
    host.loadingTitlesOverall
      ? null
      : typeof host.getTyraTitlesLean === 'function'
        ? host.getTyraTitlesLean() || null
        : null;
  const insights: TyraInsightSources = {
    pending: !!host.tyraInsightPending || (careerPending && !hasInsightSnapshot),
    historyComplete:
      !host.tyraInsightPending &&
      !careerPending &&
      !host.breakdownActiveDurationIncomplete,
    eras: host.tyraInsightEras || null,
    yearBarsByGame: host.tyraInsightYearBarsByGame || null,
    dayRollup: host.tyraInsightDayRollup || null,
    dateLabel,
    viewedDateKey: dateKey,
    classSeconds: host.tyraClassSeconds || null,
    breakdownRows: breakdownRows.length ? breakdownRows : null,
    playedWithPartners: partners && partners.length ? partners : null,
    firstsLean: firstsLean && firstsLean.length ? firstsLean : null,
    seasonColumns:
      host.tyraSeasonColumns && host.tyraSeasonColumns.length ? host.tyraSeasonColumns : null,
    titlesLean: titlesLean && titlesLean.length ? titlesLean : null,
    medalsLean:
      host.tyraMedalsLean && host.tyraMedalsLean.length ? host.tyraMedalsLean : null,
  };

  const timeZone =
    typeof Intl !== 'undefined'
      ? Intl.DateTimeFormat().resolvedOptions().timeZone
      : undefined;
  const asOfYear = new Date().getFullYear();
  const storyPartners = (partners || []).map(p => ({
    displayName: p.displayName,
    activitiesTogether: p.activitiesTogether,
    firstPlayedTogether: p.firstPlayedTogether,
    firstInstanceId: (p as any).firstInstanceId || null,
    firstActivityName: (p as any).firstActivityName || null,
  }));
  // Fill first activity name from story records when we have firstInstanceId.
  if (host.tyraStoryRecords?.length) {
    const byIid = new Map(
      host.tyraStoryRecords
        .filter(r => r.instanceId)
        .map(r => [String(r.instanceId), r.baseName || r.variantName || ''])
    );
    for (const p of storyPartners) {
      if (!p.firstActivityName && p.firstInstanceId) {
        p.firstActivityName = byIid.get(String(p.firstInstanceId)) || null;
      }
    }
  }
  const stories = buildTyraStorySources({
    pending: !!host.tyraInsightPending || (careerPending && !hasInsightSnapshot),
    timeZone,
    asOfYear,
    records: host.tyraStoryRecords || null,
    partners: storyPartners,
    d2Rosters: host.tyraStoryRosters || null,
  });

  const ctx: TyraDossierNotesContext = {
    tab: notesTab,
    name,
    accountKey,
    dateKey: notesTab === 'activities' ? dateKey : new Date().toISOString().slice(0, 10),
    dateLabel,
    statsPending: careerPending,
    localHour,
    insights,
    stories,
  };

  if (notesTab === 'activities') {
    const summary = host.todayCardSummary || {
      activityCount: 0,
      yearCount: 0,
      durationLabel: '—',
    };
    const feat = host.todayFeaturedMoment;
    const groups = host.groupedActivitiesByAccount || [];
    let oldest: number | null = null;
    let raidName: string | null = null;
    let raidYear: number | null = null;
    const yearSlices = buildTodayYearSlices(groups);
    for (const slice of yearSlices) {
      if (oldest == null || slice.year < oldest) oldest = slice.year;
      if (slice.hasRaid && (slice.raidName || slice.highlight) && !raidName) {
        raidName = slice.raidName || slice.highlight;
        raidYear = slice.year;
      }
    }
    const countRaw = Number(summary.activityCount) || 0;
    const yearsRaw = Number(summary.yearCount) || 0;
    const durationOk = !!summary.durationLabel && summary.durationLabel !== '—';
    const hasSettledToday =
      countRaw > 0 || yearsRaw > 0 || durationOk || !!feat?.name;
    const todayPending = dayBrowseLoading && !hasSettledToday;
    ctx.statsPending = todayPending;
    const emptyDay = !todayPending && countRaw === 0;
    ctx.today = {
      activityCount: todayPending ? null : (summary.activityCount ?? null),
      yearCount: todayPending ? null : (summary.yearCount ?? null),
      oldestYear: emptyDay || todayPending ? null : oldest,
      durationLabel: todayPending || !durationOk ? null : summary.durationLabel || null,
      featured: feat?.name || null,
      emptyDay,
      firstActivity: feat?.kind === 'First' ? feat.name || null : null,
      firstYear: feat?.kind === 'First' ? feat.year ?? null : null,
      raidName: todayPending ? null : raidName,
      raidYear: todayPending ? null : raidYear,
      yearSlices: todayPending || emptyDay ? null : yearSlices,
    };
    insights.todayYears = ctx.today.yearSlices;
    insights.pending = todayPending;
    insights.dateLabel = dateLabel;
  }

  if (notesTab === 'firsts') {
    const d2 = host.getAggregateFirstEver?.('D2');
    const d1 = host.getAggregateFirstEver?.('D1');
    const pickName = (row: any, isD1: boolean): string | null => {
      if (!row) return null;
      const fromHost =
        typeof host.getActivityName === 'function' ? host.getActivityName(row, isD1) : null;
      const raw =
        (fromHost && !/^unknown activity/i.test(String(fromHost)) ? fromHost : null) ||
        row?.name ||
        row?.activityName ||
        row?.activityDetails?.activityName ||
        null;
      const s = raw != null ? String(raw).trim() : '';
      return s && !/^unknown activity/i.test(s) ? s : null;
    };
    const pickDate = (row: any): string | null => {
      if (!row) return null;
      const raw = row.period || row.completionDate || null;
      return raw ? String(raw).slice(0, 10) : null;
    };
    ctx.firsts = {
      d2Activity: pickName(d2, false),
      d2Date: pickDate(d2),
      d1Activity: pickName(d1, true),
      d1Date: pickDate(d1),
    };
    const firstEver = [];
    if (ctx.firsts.d2Activity && ctx.firsts.d2Date) {
      firstEver.push({ game: 'D2' as const, name: ctx.firsts.d2Activity, date: ctx.firsts.d2Date });
    }
    if (ctx.firsts.d1Activity && ctx.firsts.d1Date) {
      firstEver.push({ game: 'D1' as const, name: ctx.firsts.d1Activity, date: ctx.firsts.d1Date });
    }
    insights.firstEver = firstEver.length ? firstEver : null;
    insights.viewedDateKey = dateKey;
    const hasFirst = !!(ctx.firsts.d2Activity || ctx.firsts.d1Activity);
    ctx.statsPending = !hasFirst && (!!host.loadingGuardianFirsts || careerPending);
  }

  if (notesTab === 'breakdown') {
    const secs = host.breakdownActiveTimeSeconds || 0;
    const types = host.activityBreakdownSummaryCards?.length || 0;
    const hoursReady = secs > 0;
    const format =
      typeof host.formatSecondsToHoursMinutes === 'function'
        ? host.formatSecondsToHoursMinutes.bind(host)
        : formatSecondsToHoursMinutes;
    ctx.breakdown = {
      hoursLabel: hoursReady ? format(secs) : null,
      typesLabel: types > 0 ? String(types) : null,
    };
    ctx.statsPending = !hoursReady;
    insights.pending =
      !hoursReady || !!host.tyraInsightPending || (careerPending && !hasInsightSnapshot);
  }

  if (notesTab === 'titles') {
    const titles = host.aggregatedTitles || [];
    const owned = titles.filter((t: any) => !!t?.completed).length;
    const pending =
      !!host.loadingTitlesOverall || (careerPending && owned === 0 && !titles.length);
    ctx.statsPending = pending;
    ctx.titles = { owned: pending ? null : owned };
  }

  return ctx;
}

/** Build per-year this-date slices for idea 3. D1 and D2 stay separate — use the game with more games on this date. */
export function buildTodayYearSlices(groups: any[] | null | undefined): TyraTodayYearSlice[] {
  const byGameYear = new Map<string, TyraTodayYearSlice>();
  for (const game of groups || []) {
    const gameTag: 'D1' | 'D2' = game?.game === 'D1' ? 'D1' : 'D2';
    for (const yg of game.yearGroups || []) {
      const year = Number(yg.year);
      if (!Number.isFinite(year)) continue;
      let count = 0;
      let hasRaid = false;
      let bestName: string | null = null;
      let bestCount = -1;
      let raidName: string | null = null;
      let raidCount = -1;
      for (const tg of yg.typeGroups || []) {
        const n = tg.activities?.length || 0;
        count += n;
        const type = String(tg.type || tg.name || '');
        const name = String(tg.name || '').trim() || null;
        const isRaid = /raid/i.test(type);
        if (isRaid && n > 0) {
          hasRaid = true;
          if (n > raidCount) {
            raidName = name;
            raidCount = n;
          }
        }
        if (n > bestCount) {
          bestName = name;
          bestCount = n;
        }
      }
      const key = `${gameTag}|${year}`;
      const existing = byGameYear.get(key);
      if (!existing) {
        byGameYear.set(key, {
          year,
          game: gameTag,
          activityCount: count,
          highlight: bestName,
          hasRaid,
          raidName,
        });
      } else {
        existing.activityCount += count;
        existing.hasRaid = existing.hasRaid || hasRaid;
        if (bestCount > 0 && (!existing.highlight || bestCount > (existing.activityCount || 0))) {
          existing.highlight = bestName || existing.highlight;
        }
        if (hasRaid && raidName && (!existing.raidName || raidCount > 0)) {
          existing.raidName = raidName;
        }
      }
    }
  }
  const all = [...byGameYear.values()];
  const totals: Record<'D1' | 'D2', number> = { D1: 0, D2: 0 };
  for (const slice of all) totals[slice.game] += slice.activityCount;
  const preferred: 'D1' | 'D2' =
    totals.D2 > totals.D1 ? 'D2' : totals.D1 > totals.D2 ? 'D1' : 'D2';
  return all.filter(s => s.game === preferred).sort((a, b) => a.year - b.year);
}
