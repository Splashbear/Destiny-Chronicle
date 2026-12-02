import { formatSecondsToHoursMinutes } from './format-duration';
import { TyraDossierNotesContext, TyraNotesTab } from './tyra-dossier-notes';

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
  todayFeaturedMoment?: { name?: string; kind?: string; year?: number } | null;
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
  const notesTab: TyraNotesTab =
    tab === 'activities' || tab === 'firsts' || tab === 'breakdown' || tab === 'titles'
      ? tab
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

  const ctx: TyraDossierNotesContext = {
    tab: notesTab,
    name,
    accountKey,
    dateKey: notesTab === 'activities' ? dateKey : new Date().toISOString().slice(0, 10),
    dateLabel,
    statsPending: careerPending,
    localHour,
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
    for (const game of groups) {
      for (const yg of game.yearGroups || []) {
        const yr = Number(yg.year);
        if (Number.isFinite(yr) && (oldest == null || yr < oldest)) oldest = yr;
        for (const tg of yg.typeGroups || []) {
          const type = String(tg.type || tg.name || '').toLowerCase();
          if (!raidName && type.includes('raid') && (tg.activities?.length || 0) > 0) {
            raidName = tg.name || 'Raid';
            raidYear = yr;
          }
        }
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
    };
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
