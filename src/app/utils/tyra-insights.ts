import { fillTyraTemplate, tyraLineById } from '../data/tyra-lines';
import {
  TIME_STORY_GROUP_LABELS,
  timeStoryGroupFromSection,
  type TimeStoryGroupId,
} from './time-story-groups';
import { groupSharePercent, type TimeStoryYearBar } from './time-story-by-year';
import type { TimeStoryEraItem } from './time-story-eras';
import type { TyraDayRollup } from './tyra-day-rollup';
import { tyraPickIndex } from './tyra-hash';
import { monthDayFromDateLabel } from './format-selected-date-label';
import {
  formatSecondsToHoursMinutesGrouped,
  ratioTimesPhrase,
} from './format-duration';
import { isSocialActivity } from './activity-history-filters';
import {
  selectClosestUnearnedSealInsight,
  selectFirstClearWithTopFireteammateInsight,
  selectFirstTogetherOnDayOneInsight,
  selectHeaviestSeasonHoursVsDaysInsight,
  selectMissingMedalInSetInsight,
  selectPlayedWithSplitLeadInsight,
  selectSameCalendarDayFirstsGapInsight,
  selectTallestYearInsight,
  type TyraFirstsLeanRow,
  type TyraMedalLean,
  type TyraSeasonColumnLean,
  type TyraTitleLean,
} from './tyra-insights-p1';

export type TyraInsightRarity = 'common' | 'uncommon' | 'rare';

/** Tap target for jumping to the proving UI (no extra page). */
export type TyraInsightTap =
  | { kind: 'today-year'; year: number }
  | { kind: 'firsts-activity'; name: string; game: 'D1' | 'D2' }
  | { kind: 'time-story-year'; year: number; game: 'D1' | 'D2' }
  | { kind: 'heatmap-season'; name: string; game: 'D1' | 'D2' }
  | { kind: 'titles-seal'; name: string }
  | { kind: 'played-with'; names: string[] }
  | { kind: 'accomplishments-medal'; mode: string; subtype: string; medalName: string };

export interface TyraInsightLine {
  /** Stable fact id for rotation / seen tracking (not a tyra-lines id). */
  factId: string;
  /** Library template id used for the spoken line. */
  lineId: number;
  rarity: TyraInsightRarity;
  text: string;
  /** Prefer date-tied facts when the viewed tab is Today. */
  dateTied?: boolean;
  /** Magnitude for picker size score (0.5–2). */
  sizeNorm?: number;
  /** Split-lead facts get +1 surprise. */
  splitLead?: boolean;
  /** Exact year-to-the-day firsts gap gets +1 surprise. */
  exactYearGap?: boolean;
  /** Optional control target for the spoken line. */
  tap?: TyraInsightTap | null;
}

export type {
  TyraFirstsLeanRow,
  TyraMedalLean,
  TyraSeasonColumnLean,
  TyraTitleLean,
} from './tyra-insights-p1';

export interface TyraTodayYearSlice {
  year: number;
  game: 'D1' | 'D2';
  activityCount: number;
  highlight: string | null;
  hasRaid: boolean;
  /** Raid activity name when hasRaid — never a non-raid highlight. */
  raidName?: string | null;
}

export interface TyraClassSeconds {
  Hunter: number;
  Titan: number;
  Warlock: number;
}

/** Lean breakdown row for idea 10 (all-years, unfiltered). */
export interface TyraBreakdownTimeRow {
  game: 'D1' | 'D2';
  mode?: number | null;
  referenceId?: string | number | null;
  baseName?: string | null;
  /** Section / type label when already known (e.g. "Raid"). */
  typeLabel?: string | null;
  timeSeconds: number;
  runs?: number;
}

export interface TyraPlayedWithPartner {
  displayName: string;
  activitiesTogether: number;
  firstPlayedTogether?: string | null;
  /** Seconds together (D2 Played With); optional until host extends the snapshot. */
  timeTogetherSeconds?: number;
}

export interface TyraFirstEverRef {
  game: 'D1' | 'D2';
  name: string;
  /** YYYY-MM-DD */
  date: string;
}

export interface TyraInsightSources {
  pending?: boolean;
  /** False when mid-sync / incomplete history window — silences idea 8. */
  historyComplete?: boolean;
  eras?: TimeStoryEraItem[] | null;
  /** Per-game year bars — D1 and D2 stay separate. */
  yearBarsByGame?: Partial<Record<'D1' | 'D2', { years: TimeStoryYearBar[] }>> | null;
  dayRollup?: TyraDayRollup | null;
  todayYears?: TyraTodayYearSlice[] | null;
  /** Month name for date rank, e.g. "November 30". */
  dateLabel?: string | null;
  /** Viewed calendar day YYYY-MM-DD (Today / Firsts anniversary). */
  viewedDateKey?: string | null;
  classSeconds?: TyraClassSeconds | null;
  /** All-years breakdown rows (not the year-filtered UI slice). */
  breakdownRows?: TyraBreakdownTimeRow[] | null;
  /** In-memory Played With partners only — never fetch. */
  playedWithPartners?: TyraPlayedWithPartner[] | null;
  firstEver?: TyraFirstEverRef[] | null;
  /** Lean Firsts rows (name/kind/game/date/fireteamNames) — already loaded only. */
  firstsLean?: TyraFirstsLeanRow[] | null;
  /** Heatmap season columns (per game) — settled snapshot only. */
  seasonColumns?: TyraSeasonColumnLean[] | null;
  /** Titles tiles: name / completed / progressPercent only. */
  titlesLean?: TyraTitleLean[] | null;
  /** Accomplishments medals already in memory (D2 view); never fetch. */
  medalsLean?: TyraMedalLean[] | null;
}

const HOUR = 3600;
const FLOOR_ERA_SECONDS = 10 * HOUR;
const FLOOR_YEAR_SECONDS = 20 * HOUR;
const LEADER_RATIO = 1.25;

function hoursCompact(seconds: number): string {
  const h = Math.max(0, Math.round(seconds / HOUR));
  return `${h}h`;
}

function groupLabel(group: string): string {
  if (group in TIME_STORY_GROUP_LABELS) {
    return TIME_STORY_GROUP_LABELS[group as TimeStoryGroupId];
  }
  // Year bars may still carry section keys like "mode-6" — map to the story group label.
  const mapped = timeStoryGroupFromSection(group);
  if (mapped in TIME_STORY_GROUP_LABELS) {
    return TIME_STORY_GROUP_LABELS[mapped];
  }
  return group;
}

function monthName(month: number): string {
  const names = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];
  return names[month - 1] || String(month);
}

function formatYmdShort(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return ymd;
  return `${monthName(Number(m[2]))} ${Number(m[3])}, ${m[1]}`;
}

/** Drop a leading "The " so "The {activity}" does not become "The The …". */
export function stripLeadingThe(name: string): string {
  return String(name || '').replace(/^The\s+/i, '').trim() || String(name || '').trim();
}

/** Top group by seconds on a year bar (skips unknown/other). */
export function topGroupOnYearBar(
  bar: TimeStoryYearBar | null | undefined
): { group: string; label: string; seconds: number } | null {
  if (!bar?.groups?.length) return null;
  let best: { group: string; label: string; seconds: number } | null = null;
  let tie = false;
  for (const g of bar.groups) {
    if (!g || g.group === 'unknown' || g.group === 'other') continue;
    const secs = Number(g.seconds) || 0;
    if (secs <= 0) continue;
    if (!best || secs > best.seconds) {
      best = { group: g.group, label: groupLabel(g.group), seconds: secs };
      tie = false;
    } else if (secs === best.seconds) {
      tie = true;
    }
  }
  return tie ? null : best;
}

function filled(lineId: number, vars: Record<string, string | number | null | undefined>): string | null {
  const def = tyraLineById(lineId);
  if (!def) return null;
  const text = fillTyraTemplate(def.template, vars);
  if (/\{[a-zA-Z0-9_]+\}/.test(text)) return null;
  return text;
}

function erasOldestFirst(eras: TimeStoryEraItem[]): TimeStoryEraItem[] {
  // buildTimeStoryEras is newest-first; reverse for chronological streak walks.
  return [...eras].reverse();
}

function erasForGame(eras: TimeStoryEraItem[], game: 'D1' | 'D2'): TimeStoryEraItem[] {
  return eras.filter(e => e.game === game);
}

/** Idea 1 — then vs now by activity / era. */
export function selectThenVsNowEraInsight(eras: TimeStoryEraItem[] | null | undefined): TyraInsightLine | null {
  if (!eras?.length) return null;
  for (const game of ['D2', 'D1'] as const) {
    const list = erasForGame(eras, game);
    if (list.length < 2) continue;
    const chrono = erasOldestFirst(list);
    const current = chrono[chrono.length - 1];
    if (!current || current.seconds < FLOOR_ERA_SECONDS) continue;
    // Earliest prior era with a different activity and ≥10h.
    let early: TimeStoryEraItem | null = null;
    for (const era of chrono.slice(0, -1)) {
      if (era.seconds < FLOOR_ERA_SECONDS) continue;
      if (era.activityName === current.activityName) continue;
      early = era;
      break;
    }
    if (!early) continue;
    const text = filled(37, {
      earlyEra: early.eraName,
      earlyHours: hoursCompact(early.seconds),
      earlyActivity: early.activityName,
      currentActivity: current.activityName,
      currentHours: hoursCompact(current.seconds),
    });
    if (!text) continue;
    return {
      factId: `era-then-now:${game}:${early.eraName}:${current.eraName}`,
      lineId: 37,
      rarity: 'uncommon',
      text,
    };
  }
  return null;
}

/**
 * Last fully complete calendar year as of `asOf`.
 * The current calendar year is always incomplete for year-pair facts.
 */
export function lastCompleteCalendarYear(asOf: Date = new Date()): number {
  return asOf.getFullYear() - 1;
}

/** Eligible year bars at or below the last complete calendar year. */
export function completeYearBars(
  years: TimeStoryYearBar[] | null | undefined,
  asOf: Date = new Date()
): TimeStoryYearBar[] {
  const maxYear = lastCompleteCalendarYear(asOf);
  return (years || [])
    .filter(y => y.year <= maxYear && y.seconds >= FLOOR_YEAR_SECONDS)
    .slice()
    .sort((a, b) => a.year - b.year);
}

/** Idea 2 — mode-mix shift year to year (per game). Complete years only. */
export function selectModeMixShiftInsight(
  yearBarsByGame: TyraInsightSources['yearBarsByGame'],
  asOf: Date = new Date()
): TyraInsightLine | null {
  if (!yearBarsByGame) return null;
  for (const game of ['D2', 'D1'] as const) {
    const years = completeYearBars(yearBarsByGame[game]?.years, asOf);
    if (years.length < 2) continue;
    // Newest complete vs previous complete — never the incomplete current year.
    const yearB = years[years.length - 1];
    const yearA = years[years.length - 2];
    const hit = bestGroupShift(yearA, yearB);
    if (!hit) continue;
    const text = filled(38, {
      game,
      yearA: yearA.year,
      yearB: yearB.year,
      group: hit.label,
      pctA: `${hit.pctA}%`,
      pctB: `${hit.pctB}%`,
    });
    if (!text) continue;
    return {
      factId: `mode-mix:${game}:${yearA.year}:${yearB.year}:${hit.group}`,
      lineId: 38,
      rarity: 'uncommon',
      text,
    };
  }
  return null;
}

export function bestGroupShift(
  yearA: TimeStoryYearBar,
  yearB: TimeStoryYearBar
): { group: string; label: string; pctA: number; pctB: number } | null {
  const groups = new Set([
    ...yearA.groups.map(g => g.group),
    ...yearB.groups.map(g => g.group),
  ]);
  let best: { group: string; label: string; pctA: number; pctB: number; score: number } | null =
    null;
  for (const group of groups) {
    if (group === 'unknown' || group === 'other') continue;
    const a = yearA.groups.find(g => g.group === group);
    const b = yearB.groups.find(g => g.group === group);
    const secsA = a?.seconds || 0;
    const secsB = b?.seconds || 0;
    if (secsA <= 0 && secsB <= 0) continue;
    const pctA = Math.round(groupSharePercent(secsA, yearA.seconds));
    const pctB = Math.round(groupSharePercent(secsB, yearB.seconds));
    const delta = Math.abs(pctB - pctA);
    const ratio =
      Math.min(pctA, pctB) > 0 ? Math.max(pctA, pctB) / Math.min(pctA, pctB) : pctA === pctB ? 1 : Infinity;
    if (delta < 10 && ratio < LEADER_RATIO) continue;
    const score = delta + (ratio >= LEADER_RATIO ? 5 : 0);
    if (!best || score > best.score) {
      best = { group, label: groupLabel(group), pctA, pctB, score };
    }
  }
  return best ? { group: best.group, label: best.label, pctA: best.pctA, pctB: best.pctB } : null;
}

/** Idea 3a — busiest this-date year (share of this date’s games). */
export function selectThisDateRankInsight(
  years: TyraTodayYearSlice[] | null | undefined,
  dateLabel: string | null | undefined
): TyraInsightLine | null {
  if (!years || years.length < 2) return null;
  // Line 39 is month + day only — never reuse the greeting’s full "Month Day, Year".
  const label = monthDayFromDateLabel(dateLabel);
  if (!label) return null;
  const total = years.reduce((s, y) => s + (y.activityCount || 0), 0);
  if (total <= 0) return null;
  const sorted = [...years].sort((a, b) => b.activityCount - a.activityCount);
  const lead = sorted[0];
  const runner = sorted[1];
  if (!lead || lead.activityCount < 5) return null;
  if (runner && lead.activityCount === runner.activityCount) return null; // tie
  const text = filled(39, {
    date: label,
    year: lead.year,
    n: lead.activityCount,
    count: total,
  });
  if (!text) return null;
  return {
    factId: `date-rank:${lead.year}:${lead.activityCount}:${total}`,
    lineId: 39,
    rarity: 'common',
    dateTied: true,
    text,
    sizeNorm: Math.max(0.5, Math.min(2, 0.5 + (lead.activityCount / total) * 1.5)),
    tap: { kind: 'today-year', year: lead.year },
  };
}

/** Idea 3b — this-date then vs now highlights. */
export function selectThisDateThenVsNowInsight(
  years: TyraTodayYearSlice[] | null | undefined
): TyraInsightLine | null {
  if (!years || years.length < 2) return null;
  const withGames = years.filter(y => y.activityCount > 0 && !!y.highlight);
  if (withGames.length < 2) return null;
  const chrono = [...withGames].sort((a, b) => a.year - b.year);
  const oldest = chrono[0];
  const newest = chrono[chrono.length - 1];
  if (!oldest.highlight || !newest.highlight) return null;
  if (oldest.highlight === newest.highlight) return null;
  const text = filled(40, {
    oldestYear: oldest.year,
    oldHighlight: oldest.highlight,
    newestYear: newest.year,
    newHighlight: newest.highlight,
  });
  if (!text) return null;
  return {
    factId: `date-then-now:${oldest.year}:${newest.year}`,
    lineId: 40,
    rarity: 'common',
    dateTied: true,
    text,
    sizeNorm: 1,
    tap: { kind: 'today-year', year: newest.year },
  };
}

/** Idea 3c — rare raid on this date (rewritten line 14). */
export function selectRareRaidOnDateInsight(
  years: TyraTodayYearSlice[] | null | undefined
): TyraInsightLine | null {
  if (!years || years.length < 3) return null;
  const raidYears = years.filter(y => y.hasRaid && (y.raidName || y.highlight));
  if (raidYears.length !== 1) return null;
  const only = raidYears[0];
  const raidName = only.raidName || only.highlight;
  if (!raidName) return null;
  const text = filled(14, {
    raidName,
    raidYear: only.year,
    years: years.length,
  });
  if (!text) return null;
  return {
    factId: `rare-raid:${only.year}:${raidName}`,
    lineId: 14,
    rarity: 'rare',
    dateTied: true,
    text,
    sizeNorm: 1.5,
    tap: { kind: 'today-year', year: only.year },
  };
}

/** Idea 4a — era-lead streak broken. */
export function selectEraLeadStreakInsight(eras: TimeStoryEraItem[] | null | undefined): TyraInsightLine | null {
  if (!eras?.length) return null;
  for (const game of ['D2', 'D1'] as const) {
    const chrono = erasOldestFirst(erasForGame(eras, game));
    if (chrono.length < 3) continue;
    const current = chrono[chrono.length - 1];
    if (!current || current.seconds < FLOOR_ERA_SECONDS) continue;
    // Count trailing prior eras with the same leader, immediately before current.
    let streak = 0;
    let streakName: string | null = null;
    for (let i = chrono.length - 2; i >= 0; i--) {
      const era = chrono[i];
      if (!streakName) {
        streakName = era.activityName;
        streak = 1;
        continue;
      }
      if (era.activityName === streakName) {
        streak += 1;
      } else {
        break;
      }
    }
    if (!streakName || streak < 2) continue;
    if (current.activityName === streakName) continue;
    const text = filled(41, {
      // Template is "The {activity} led…" — strip a leading The to avoid "The The …".
      activity: stripLeadingThe(streakName),
      streakCount: streak,
      streakWord: streak === 1 ? 'era' : 'eras',
      currentEra: current.eraName,
      newLeader: current.activityName,
      hours: hoursCompact(current.seconds),
    });
    if (!text) continue;
    return {
      factId: `era-streak:${game}:${streakName}:${streak}:${current.eraName}`,
      lineId: 41,
      rarity: 'rare',
      text,
    };
  }
  return null;
}

/** Idea 4b — largest single-era record unmatched later. */
export function selectLargestEraRecordInsight(
  eras: TimeStoryEraItem[] | null | undefined
): TyraInsightLine | null {
  if (!eras?.length) return null;
  for (const game of ['D2', 'D1'] as const) {
    const chrono = erasOldestFirst(erasForGame(eras, game));
    if (chrono.length < 2) continue;
    let bestIdx = -1;
    let bestSecs = -1;
    let tie = false;
    for (let i = 0; i < chrono.length; i++) {
      const secs = chrono[i].seconds;
      if (secs > bestSecs) {
        bestSecs = secs;
        bestIdx = i;
        tie = false;
      } else if (secs === bestSecs) {
        tie = true;
      }
    }
    if (tie || bestIdx < 0 || bestSecs < FLOOR_ERA_SECONDS) continue;
    if (bestIdx >= chrono.length - 1) continue; // need a later era to compare
    const best = chrono[bestIdx];
    const text = filled(42, {
      activity: best.activityName,
      era: best.eraName,
      hours: hoursCompact(best.seconds),
    });
    if (!text) continue;
    return {
      factId: `era-largest:${game}:${best.eraName}:${best.activityHash}`,
      lineId: 42,
      rarity: 'rare',
      text,
    };
  }
  return null;
}

/** Idea 7a — longest daily streak (≥7). D1/D2 stay separate; pick the longer. Skip ties. */
export function selectLongestDailyStreakInsight(
  dayRollup: TyraDayRollup | null | undefined
): TyraInsightLine | null {
  if (!dayRollup) return null;
  const d2 = dayRollup.D2?.longestStreak;
  const d1 = dayRollup.D1?.longestStreak;
  if (d2 && d1 && d1.days === d2.days) return null; // never merge / prefer a game on a tie
  const pick =
    d2 && d1 ? (d1.days > d2.days ? d1 : d2) : d2 || d1 || null;
  if (!pick || pick.days < 7) return null;
  const text = filled(43, {
    n: pick.days,
    start: formatYmdShort(pick.startYmd),
    end: formatYmdShort(pick.endYmd),
    game: pick.game,
  });
  if (!text) return null;
  return {
    factId: `daily-streak:${pick.game}:${pick.startYmd}:${pick.endYmd}`,
    lineId: 43,
    rarity: 'rare',
    text,
  };
}

/** Idea 7b — busiest month. */
export function selectBusiestMonthInsight(
  dayRollup: TyraDayRollup | null | undefined
): TyraInsightLine | null {
  if (!dayRollup) return null;
  const candidates = [dayRollup.D2?.busiestMonth, dayRollup.D1?.busiestMonth].filter(
    (m): m is NonNullable<typeof m> => !!m && m.monthCount >= 3 && m.seconds > 0
  );
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.seconds - a.seconds);
  if (candidates.length > 1 && candidates[0].seconds === candidates[1].seconds) {
    // Cross-game tie — stay quiet rather than merging.
    if (candidates[0].game !== candidates[1].game) return null;
  }
  const best = candidates[0];
  // Unique within that game already enforced by rollup builder.
  const text = filled(44, {
    month: monthName(best.month),
    year: best.year,
    hours: hoursCompact(best.seconds),
    game: best.game,
  });
  if (!text) return null;
  return {
    factId: `busy-month:${best.game}:${best.year}-${best.month}`,
    lineId: 44,
    rarity: 'uncommon',
    text,
  };
}

const FLOOR_TYPE_SECONDS = 20 * HOUR;
const FLOOR_PARTNER_GAMES = 20;
const FLOOR_COMEBACK_DAYS = 30;

/** Idea 6 — class playtime split (includes orbit). */
export function selectClassSplitInsight(
  classSeconds: TyraClassSeconds | null | undefined
): TyraInsightLine | null {
  if (!classSeconds) return null;
  const entries = (['Hunter', 'Titan', 'Warlock'] as const)
    .map(name => ({ name, seconds: Number(classSeconds[name]) || 0 }))
    .filter(e => e.seconds > 0);
  if (entries.length < 2) return null;
  entries.sort((a, b) => b.seconds - a.seconds);
  const lead = entries[0];
  const runner = entries[1];
  if (!lead || !runner) return null;
  if (lead.seconds === runner.seconds) return null;
  const ratio = lead.seconds / runner.seconds;
  if (ratio < LEADER_RATIO) return null;
  const ratioPhrase = ratioTimesPhrase(ratio);
  if (!ratioPhrase) return null;
  const text = filled(45, {
    leadClass: lead.name,
    leadHours: formatSecondsToHoursMinutesGrouped(lead.seconds),
    ratioPhrase,
    runnerClass: runner.name,
  });
  if (!text) return null;
  return {
    factId: `class-split:${lead.name}:${runner.name}`,
    lineId: 45,
    rarity: 'common',
    text,
  };
}

/** Idea 8 — comeback after ≥30 empty days. */
export function selectComebackInsight(
  dayRollup: TyraDayRollup | null | undefined,
  historyComplete = true
): TyraInsightLine | null {
  if (!historyComplete || !dayRollup) return null;
  const d2 = dayRollup.D2?.longestGap;
  const d1 = dayRollup.D1?.longestGap;
  const candidates = [d2, d1].filter(
    (g): g is NonNullable<typeof g> => !!g && g.days >= FLOOR_COMEBACK_DAYS
  );
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.days - a.days);
  if (candidates.length > 1 && candidates[0].days === candidates[1].days) return null;
  const best = candidates[0];
  const text = filled(46, {
    n: best.days,
    returnDate: formatYmdShort(best.returnYmd),
    game: best.game,
  });
  if (!text) return null;
  return {
    factId: `comeback:${best.game}:${best.days}:${best.returnYmd}`,
    lineId: 46,
    rarity: 'rare',
    text,
  };
}

function typeLabelForRow(row: TyraBreakdownTimeRow): string {
  if (row.typeLabel && String(row.typeLabel).trim()) return String(row.typeLabel).trim();
  const mapped = timeStoryGroupFromSection(`mode-${row.mode ?? 0}`);
  if (mapped && mapped !== 'unknown' && mapped !== 'other') {
    return TIME_STORY_GROUP_LABELS[mapped as TimeStoryGroupId] || mapped;
  }
  const mode = Number(row.mode);
  if (mode === 4) return 'Raids';
  if (mode === 82) return 'Dungeons';
  if (mode === 2) return 'Story';
  if (mode === 3) return 'Strikes';
  if (mode === 5 || mode === 7) return mode === 5 ? 'Crucible' : 'PvE';
  return 'Other';
}

/** Idea 10a — most-played activity type (all-years, per game). */
export function selectMostPlayedTypeInsight(
  rows: TyraBreakdownTimeRow[] | null | undefined
): TyraInsightLine | null {
  if (!rows?.length) return null;
  for (const game of ['D2', 'D1'] as const) {
    const byType = new Map<string, number>();
    let total = 0;
    for (const row of rows) {
      if (row.game !== game) continue;
      if (isSocialActivity(row.mode, null, row.referenceId)) continue;
      const secs = Number(row.timeSeconds) || 0;
      if (secs <= 0) continue;
      const label = typeLabelForRow(row);
      if (!label || label === 'Other') continue;
      byType.set(label, (byType.get(label) || 0) + secs);
      total += secs;
    }
    if (total < FLOOR_TYPE_SECONDS || byType.size < 2) continue;
    const ranked = [...byType.entries()].sort((a, b) => b[1] - a[1]);
    const [leadType, leadSecs] = ranked[0];
    const [, runnerSecs] = ranked[1];
    if (leadSecs < FLOOR_TYPE_SECONDS) continue;
    if (leadSecs === runnerSecs) continue;
    if (leadSecs / runnerSecs < LEADER_RATIO) continue;
    const pct = `${Math.round((leadSecs / total) * 100)}%`;
    const text = filled(47, {
      type: leadType,
      pct,
      gameNum: game === 'D2' ? '2' : '1',
    });
    if (!text) continue;
    return {
      factId: `type-lead:${game}:${leadType}`,
      lineId: 47,
      rarity: 'uncommon',
      text,
    };
  }
  return null;
}

/** Idea 10b — raid share of raid time (D2). */
export function selectRaidShareInsight(
  rows: TyraBreakdownTimeRow[] | null | undefined
): TyraInsightLine | null {
  if (!rows?.length) return null;
  const byRaid = new Map<string, number>();
  let total = 0;
  for (const row of rows) {
    if (row.game !== 'D2') continue;
    if (Number(row.mode) !== 4) continue;
    const name = String(row.baseName || '').trim();
    if (!name) continue;
    const secs = Number(row.timeSeconds) || 0;
    if (secs <= 0) continue;
    byRaid.set(name, (byRaid.get(name) || 0) + secs);
    total += secs;
  }
  if (total < FLOOR_TYPE_SECONDS || byRaid.size < 2) return null;
  const ranked = [...byRaid.entries()].sort((a, b) => b[1] - a[1]);
  const [leadName, leadSecs] = ranked[0];
  const [, runnerSecs] = ranked[1];
  if (leadSecs < FLOOR_TYPE_SECONDS) return null;
  if (leadSecs === runnerSecs) return null;
  if (leadSecs / runnerSecs < LEADER_RATIO) return null;
  const pct = `${Math.round((leadSecs / total) * 100)}%`;
  const text = filled(48, { raidName: leadName, pct });
  if (!text) return null;
  return {
    factId: `raid-share:D2:${leadName}`,
    lineId: 48,
    rarity: 'uncommon',
    text,
  };
}

/** Firsts anniversary — viewed month-day matches first-ever. */
export function selectFirstsAnniversaryInsight(
  firstEver: TyraFirstEverRef[] | null | undefined,
  viewedDateKey: string | null | undefined
): TyraInsightLine | null {
  if (!firstEver?.length || !viewedDateKey) return null;
  const viewed = /^(\d{4})-(\d{2})-(\d{2})$/.exec(viewedDateKey);
  if (!viewed) return null;
  const md = `${viewed[2]}-${viewed[3]}`;
  for (const game of ['D2', 'D1'] as const) {
    const hit = firstEver.find(f => f.game === game);
    if (!hit?.name || !hit.date) continue;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(hit.date);
    if (!m) continue;
    if (`${m[2]}-${m[3]}` !== md) continue;
    const text = filled(49, {
      year: m[1],
      gameNum: game === 'D2' ? '2' : '1',
      name: hit.name,
    });
    if (!text) continue;
    return {
      factId: `firsts-anni:${game}:${hit.date}`,
      lineId: 49,
      rarity: 'uncommon',
      dateTied: true,
      text,
    };
  }
  return null;
}

/** Idea 5a — top D2 fireteammate (in-memory only). */
export function selectTopFireteammateInsight(
  partners: TyraPlayedWithPartner[] | null | undefined
): TyraInsightLine | null {
  if (!partners?.length) return null;
  const ranked = partners
    .filter(p => !!String(p.displayName || '').trim() && (p.activitiesTogether || 0) > 0)
    .sort((a, b) => b.activitiesTogether - a.activitiesTogether);
  if (ranked.length < 2) return null;
  const lead = ranked[0];
  const runner = ranked[1];
  if (lead.activitiesTogether < FLOOR_PARTNER_GAMES) return null;
  if (lead.activitiesTogether === runner.activitiesTogether) return null;
  if (lead.activitiesTogether / runner.activitiesTogether < LEADER_RATIO) return null;
  const text = filled(50, {
    name: String(lead.displayName).trim(),
    n: lead.activitiesTogether,
  });
  if (!text) return null;
  return {
    factId: `pw-top:${String(lead.displayName).trim()}`,
    lineId: 50,
    rarity: 'common',
    text,
  };
}

/** Idea 5b — first-together anniversary (date-tied). */
export function selectFirstTogetherAnniversaryInsight(
  partners: TyraPlayedWithPartner[] | null | undefined,
  viewedDateKey: string | null | undefined
): TyraInsightLine | null {
  if (!partners?.length || !viewedDateKey) return null;
  const viewed = /^(\d{4})-(\d{2})-(\d{2})$/.exec(viewedDateKey);
  if (!viewed) return null;
  const md = `${viewed[2]}-${viewed[3]}`;
  let best: TyraPlayedWithPartner | null = null;
  let bestDate = '';
  for (const p of partners) {
    const name = String(p.displayName || '').trim();
    const raw = p.firstPlayedTogether ? String(p.firstPlayedTogether).slice(0, 10) : '';
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    if (!name || !m) continue;
    if (`${m[2]}-${m[3]}` !== md) continue;
    if (!best || raw < bestDate) {
      best = p;
      bestDate = raw;
    }
  }
  if (!best || !bestDate) return null;
  const text = filled(51, {
    name: String(best.displayName).trim(),
    date: formatYmdShort(bestDate),
  });
  if (!text) return null;
  return {
    factId: `pw-first:${String(best.displayName).trim()}:${bestDate}`,
    lineId: 51,
    rarity: 'uncommon',
    dateTied: true,
    text,
  };
}

/**
 * Collect eligible insights for the current sources.
 * Mid-load / empty sources → []. Never invents restatements.
 */
export function collectTyraInsights(sources: TyraInsightSources | null | undefined): TyraInsightLine[] {
  if (!sources || sources.pending) return [];
  const out: TyraInsightLine[] = [];
  const push = (line: TyraInsightLine | null) => {
    if (line) out.push(line);
  };
  push(selectThisDateRankInsight(sources.todayYears, sources.dateLabel));
  push(selectThisDateThenVsNowInsight(sources.todayYears));
  push(selectRareRaidOnDateInsight(sources.todayYears));
  push(selectThenVsNowEraInsight(sources.eras));
  push(selectModeMixShiftInsight(sources.yearBarsByGame));
  push(selectEraLeadStreakInsight(sources.eras));
  push(selectLargestEraRecordInsight(sources.eras));
  push(selectLongestDailyStreakInsight(sources.dayRollup));
  push(selectBusiestMonthInsight(sources.dayRollup));
  push(selectClassSplitInsight(sources.classSeconds));
  push(selectComebackInsight(sources.dayRollup, sources.historyComplete !== false));
  push(selectMostPlayedTypeInsight(sources.breakdownRows));
  push(selectRaidShareInsight(sources.breakdownRows));
  push(selectFirstsAnniversaryInsight(sources.firstEver, sources.viewedDateKey));
  push(selectTopFireteammateInsight(sources.playedWithPartners));
  push(selectFirstTogetherAnniversaryInsight(sources.playedWithPartners, sources.viewedDateKey));
  // P1 all-A types
  push(selectSameCalendarDayFirstsGapInsight(sources.firstsLean));
  push(selectFirstClearWithTopFireteammateInsight(sources.firstsLean, sources.playedWithPartners));
  push(selectTallestYearInsight(sources.yearBarsByGame));
  push(selectHeaviestSeasonHoursVsDaysInsight(sources.seasonColumns));
  push(selectClosestUnearnedSealInsight(sources.titlesLean));
  push(selectPlayedWithSplitLeadInsight(sources.playedWithPartners));
  push(selectFirstTogetherOnDayOneInsight(sources.playedWithPartners, sources.firstEver));
  push(selectMissingMedalInSetInsight(sources.medalsLean));
  return out;
}

function surpriseScore(line: TyraInsightLine, preferDateTied: boolean): number {
  let s = line.rarity === 'rare' ? 3 : line.rarity === 'uncommon' ? 2 : 1;
  if (preferDateTied && line.dateTied) s += 1;
  if (line.splitLead) s += 1;
  if (line.exactYearGap) s += 1;
  return Math.min(5, s);
}

function sizeScore(line: TyraInsightLine): number {
  const n = line.sizeNorm;
  if (n == null || !Number.isFinite(n)) return 1;
  return Math.max(0.5, Math.min(2, n));
}

/**
 * Pick insights: score = surprise × size, max usually 1, seen-today skipped.
 * Ties break with `tyraPickIndex(seed, n)`. Stay silent below the score floor.
 */
export function pickTyraInsights(
  pool: TyraInsightLine[],
  opts: {
    seed: string;
    seenFactIds?: ReadonlySet<string> | readonly string[];
    max?: number;
    /** When true, dateTied facts get +1 surprise (Today). */
    preferDateTied?: boolean;
  }
): TyraInsightLine[] {
  const max = opts.max ?? 1;
  const preferDateTied = !!opts.preferDateTied;
  const seen = new Set(
    opts.seenFactIds instanceof Set ? [...opts.seenFactIds] : [...(opts.seenFactIds || [])]
  );
  const candidates = pool.filter(p => !seen.has(p.factId));
  if (!candidates.length) return [];

  type Scored = { line: TyraInsightLine; score: number; surprise: number; size: number };
  const scored: Scored[] = [];
  for (const line of candidates) {
    const surprise = surpriseScore(line, preferDateTied);
    const size = sizeScore(line);
    if (surprise < 1 || size < 0.5) continue;
    scored.push({ line, score: surprise * size, surprise, size });
  }
  if (!scored.length) return [];

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.line.factId.localeCompare(b.line.factId);
  });
  const topScore = scored[0].score;
  const band = scored.filter(s => s.score === topScore);
  const start = tyraPickIndex(opts.seed, band.length);
  const orderedBand = [...band.slice(start), ...band.slice(0, start)];
  const rest = scored.filter(s => s.score !== topScore);
  const ordered = [...orderedBand, ...rest];

  const out: TyraInsightLine[] = [];
  const used = new Set<string>();
  for (const { line } of ordered) {
    if (used.has(line.factId)) continue;
    used.add(line.factId);
    out.push(line);
    if (out.length >= max) break;
  }
  return out;
}
