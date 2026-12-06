/**
 * Year in Review — year-scoped dossier page (+ panel teaser).
 * Never career selectors; never the incomplete current calendar year.
 * Callers pass an explicit year or use defaultYearInReviewYear(asOf).
 */
import { fillTyraTemplate, tyraLineById } from '../data/tyra-lines';
import type { TyraInsightLine, TyraInsightSources } from './tyra-insights';
import {
  bestGroupShift,
  completeYearBars,
  lastCompleteCalendarYear,
  topGroupOnYearBar,
} from './tyra-insights';
import type { TimeStoryEraItem } from './time-story-eras';
import type { TimeStoryYearBar } from './time-story-by-year';
import {
  busiestMonthForDays,
  filterDaySecondsByYear,
  longestGapForDays,
  longestStreakForDays,
  type TyraDayRollup,
} from './tyra-day-rollup';


const HOUR = 3600;
const FLOOR_STREAK_DAYS = 7;
const FLOOR_COMEBACK_DAYS = 30;
const FLOOR_YEAR_SECONDS = 20 * HOUR;

export interface TyraYearInReviewCard {
  year: number;
  lines: TyraInsightLine[];
}

function hoursCompact(seconds: number): string {
  const h = Math.max(0, Math.round(seconds / HOUR));
  return `${h}h`;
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

function filled(
  lineId: number,
  vars: Record<string, string | number | null | undefined>
): string | null {
  const def = tyraLineById(lineId);
  if (!def) return null;
  const text = fillTyraTemplate(def.template, vars);
  if (/\{[a-zA-Z0-9_]+\}/.test(text)) return null;
  return text;
}

function yearBar(
  years: TimeStoryYearBar[] | undefined,
  year: number
): TimeStoryYearBar | null {
  return (years || []).find(y => y.year === year) || null;
}

function currentEraActivity(
  eras: TimeStoryEraItem[] | null | undefined,
  game: 'D1' | 'D2'
): string | null {
  const list = (eras || []).filter(e => e.game === game);
  // buildTimeStoryEras is newest-first.
  const name = list[0]?.activityName ? String(list[0].activityName).trim() : '';
  return name || null;
}

/** Mode-mix reviewYear vs prior complete year — one line per game when eligible. */
export function selectYearReviewModeMixLines(
  yearBarsByGame: TyraInsightSources['yearBarsByGame'],
  reviewYear: number,
  asOf: Date = new Date()
): TyraInsightLine[] {
  const prior = reviewYear - 1;
  const maxComplete = lastCompleteCalendarYear(asOf);
  if (reviewYear > maxComplete || prior > maxComplete) return [];
  const out: TyraInsightLine[] = [];
  for (const game of ['D2', 'D1'] as const) {
    const years = completeYearBars(yearBarsByGame?.[game]?.years, asOf);
    const a = years.find(y => y.year === prior);
    const b = years.find(y => y.year === reviewYear);
    if (!a || !b) continue;
    const hit = bestGroupShift(a, b);
    if (!hit) continue;
    const text = filled(38, {
      game,
      yearA: a.year,
      yearB: b.year,
      group: hit.label,
      pctA: `${hit.pctA}%`,
      pctB: `${hit.pctB}%`,
    });
    if (!text) continue;
    out.push({
      factId: `yir-mode-mix:${game}:${a.year}:${b.year}:${hit.group}`,
      lineId: 38,
      rarity: 'uncommon',
      text,
    });
  }
  return out;
}

/** Favorite type in reviewYear vs current-era activity (not the incomplete year). */
export function selectYearReviewFavoriteVsNowLines(
  yearBarsByGame: TyraInsightSources['yearBarsByGame'],
  eras: TimeStoryEraItem[] | null | undefined,
  reviewYear: number,
  asOf: Date = new Date()
): TyraInsightLine[] {
  if (reviewYear > lastCompleteCalendarYear(asOf)) return [];
  const out: TyraInsightLine[] = [];
  for (const game of ['D2', 'D1'] as const) {
    const bar = yearBar(completeYearBars(yearBarsByGame?.[game]?.years, asOf), reviewYear);
    if (!bar || bar.seconds < FLOOR_YEAR_SECONDS) continue;
    const top = topGroupOnYearBar(bar);
    const nowActivity = currentEraActivity(eras, game);
    if (!top || !nowActivity) continue;
    // Stay quiet when "now" is the same label as the year's favorite type.
    const topLabel = top.label;
    if (topLabel.toLowerCase() === nowActivity.toLowerCase()) continue;
    const text = filled(52, {
      year: reviewYear,
      group: topLabel,
      gameNum: game === 'D2' ? '2' : '1',
      activity: nowActivity,
    });
    if (!text) continue;
    out.push({
      factId: `yir-fav:${game}:${reviewYear}:${top.group}`,
      lineId: 52,
      rarity: 'uncommon',
      text,
    });
  }
  return out;
}

/** Longest daily streak that falls entirely inside reviewYear. */
export function selectYearReviewStreakLines(
  dayRollup: TyraDayRollup | null | undefined,
  reviewYear: number,
  asOf: Date = new Date()
): TyraInsightLine[] {
  if (!dayRollup || reviewYear > lastCompleteCalendarYear(asOf)) return [];
  const out: TyraInsightLine[] = [];
  for (const game of ['D2', 'D1'] as const) {
    const filtered = filterDaySecondsByYear(dayRollup[game]?.daySeconds || {}, reviewYear);
    const streak = longestStreakForDays(game, filtered);
    if (!streak || streak.days < FLOOR_STREAK_DAYS) continue;
    // Streak must start and end inside the review year (filter already enforces days).
    if (!streak.startYmd.startsWith(`${reviewYear}-`) || !streak.endYmd.startsWith(`${reviewYear}-`)) {
      continue;
    }
    const text = filled(53, {
      year: reviewYear,
      gameNum: game === 'D2' ? '2' : '1',
      n: streak.days,
      start: formatYmdShort(streak.startYmd),
      end: formatYmdShort(streak.endYmd),
    });
    if (!text) continue;
    out.push({
      factId: `yir-streak:${game}:${streak.startYmd}:${streak.endYmd}`,
      lineId: 53,
      rarity: 'rare',
      text,
    });
  }
  return out;
}

/** Busiest month inside reviewYear (requires ≥3 months with play that year). */
export function selectYearReviewBusiestMonthLines(
  dayRollup: TyraDayRollup | null | undefined,
  reviewYear: number,
  asOf: Date = new Date()
): TyraInsightLine[] {
  if (!dayRollup || reviewYear > lastCompleteCalendarYear(asOf)) return [];
  const out: TyraInsightLine[] = [];
  for (const game of ['D2', 'D1'] as const) {
    const filtered = filterDaySecondsByYear(dayRollup[game]?.daySeconds || {}, reviewYear);
    const busy = busiestMonthForDays(game, filtered);
    if (!busy || busy.year !== reviewYear) continue;
    const text = filled(54, {
      year: reviewYear,
      gameNum: game === 'D2' ? '2' : '1',
      month: monthName(busy.month),
      hours: hoursCompact(busy.seconds),
    });
    if (!text) continue;
    out.push({
      factId: `yir-busy:${game}:${busy.year}-${busy.month}`,
      lineId: 54,
      rarity: 'uncommon',
      text,
    });
  }
  return out;
}

/**
 * One surprise from reviewYear: comeback whose return falls in that year.
 * Uses the full-career gap (return day in reviewYear), not a career-wide restatement.
 */
export function selectYearReviewSurpriseLines(
  dayRollup: TyraDayRollup | null | undefined,
  reviewYear: number,
  historyComplete: boolean,
  asOf: Date = new Date()
): TyraInsightLine[] {
  if (!dayRollup || !historyComplete || reviewYear > lastCompleteCalendarYear(asOf)) {
    return [];
  }
  const out: TyraInsightLine[] = [];
  for (const game of ['D2', 'D1'] as const) {
    const gap = longestGapForDays(game, dayRollup[game]?.daySeconds || {});
    if (!gap || gap.days < FLOOR_COMEBACK_DAYS) continue;
    if (!gap.returnYmd.startsWith(`${reviewYear}-`)) continue;
    const text = filled(46, {
      n: gap.days,
      returnDate: formatYmdShort(gap.returnYmd),
      game,
    });
    if (!text) continue;
    out.push({
      factId: `yir-comeback:${game}:${gap.days}:${gap.returnYmd}`,
      lineId: 46,
      rarity: 'rare',
      text,
    });
  }
  return out;
}

/** Game tag from a YIR / insight factId (`…:D2:…` / `…:D1:…`). */
export function yearReviewGameOfLine(line: TyraInsightLine): 'D1' | 'D2' | null {
  const m = /:(D1|D2):/.exec(line.factId);
  return m ? (m[1] as 'D1' | 'D2') : null;
}

function isYearScopedEligible(line: TyraInsightLine, year: number, incomplete: string): boolean {
  if (line.text.includes(incomplete)) return false;
  const mentionsReview = line.text.includes(String(year));
  const mentionsPrior = line.text.includes(String(year - 1));
  if (!mentionsReview && !mentionsPrior) return false;
  if (!mentionsReview && mentionsPrior && line.lineId !== 38) return false;
  return true;
}

/**
 * Cap at 6 while reserving at least one slot per game that has review-year data,
 * so a full D2 slate cannot starve D1 (and the reverse).
 */
export function pickYearReviewLines(
  candidates: TyraInsightLine[],
  year: number,
  asOf: Date = new Date(),
  max = 6
): TyraInsightLine[] {
  const incomplete = String(asOf.getFullYear());
  const eligible: TyraInsightLine[] = [];
  const seen = new Set<string>();
  for (const line of candidates) {
    if (seen.has(line.factId)) continue;
    if (!isYearScopedEligible(line, year, incomplete)) continue;
    seen.add(line.factId);
    eligible.push(line);
  }
  if (!eligible.length) return [];

  const picked: TyraInsightLine[] = [];
  const pickedIds = new Set<string>();
  // Reserve one slot per game that has at least one eligible line (D2 then D1).
  for (const game of ['D2', 'D1'] as const) {
    const first = eligible.find(l => yearReviewGameOfLine(l) === game);
    if (!first) continue;
    picked.push(first);
    pickedIds.add(first.factId);
  }
  for (const line of eligible) {
    if (picked.length >= max) break;
    if (pickedIds.has(line.factId)) continue;
    picked.push(line);
    pickedIds.add(line.factId);
  }
  return picked.slice(0, max);
}

/**
 * Complete calendar years where this profile set has any recorded play
 * (year bars or day rollup). Does not use the 20h FLOOR_YEAR_SECONDS gate.
 * D1 and D2 contribute separately; the list is a union of years.
 */
export function listEligibleYearInReviewYears(
  sources: TyraInsightSources | null | undefined,
  asOf: Date = new Date()
): number[] {
  if (!sources) return [];
  const last = lastCompleteCalendarYear(asOf);
  const years = new Set<number>();
  for (const game of ['D1', 'D2'] as const) {
    for (const bar of sources.yearBarsByGame?.[game]?.years || []) {
      if (bar.year <= last && (bar.seconds > 0 || (bar.games || 0) > 0)) {
        years.add(bar.year);
      }
    }
    const days = sources.dayRollup?.[game]?.daySeconds || {};
    for (const ymd of Object.keys(days)) {
      const y = Number(ymd.slice(0, 4));
      if (!Number.isFinite(y) || y > last) continue;
      if ((days[ymd] || 0) > 0) years.add(y);
    }
  }
  return [...years].sort((a, b) => b - a);
}

/** Games that have play in a given complete year (never merged). */
export function yearInReviewGamesForYear(
  sources: TyraInsightSources | null | undefined,
  year: number,
  asOf: Date = new Date()
): Array<'D1' | 'D2'> {
  if (!sources || year > lastCompleteCalendarYear(asOf)) return [];
  const out: Array<'D1' | 'D2'> = [];
  for (const game of ['D2', 'D1'] as const) {
    const bar = (sources.yearBarsByGame?.[game]?.years || []).find(y => y.year === year);
    if (bar && (bar.seconds > 0 || (bar.games || 0) > 0)) {
      out.push(game);
      continue;
    }
    const days = sources.dayRollup?.[game]?.daySeconds || {};
    const hasDay = Object.keys(days).some(
      ymd => ymd.startsWith(`${year}-`) && (days[ymd] || 0) > 0
    );
    if (hasDay) out.push(game);
  }
  return out;
}

/**
 * Default review year: last complete calendar year if eligible, else most recent eligible.
 * On 1 Jan 2027 with 2026 play → 2026 (not 2025, not 2027).
 */
export function defaultYearInReviewYear(
  sources: TyraInsightSources | null | undefined,
  asOf: Date = new Date()
): number | null {
  const eligible = listEligibleYearInReviewYears(sources, asOf);
  if (!eligible.length) return null;
  const last = lastCompleteCalendarYear(asOf);
  if (eligible.includes(last)) return last;
  return eligible[0];
}

export interface TyraYearInReviewTeaser {
  year: number;
  text: string;
}

/** Short panel teaser — not the full line list. */
export function selectYearInReviewTeaser(
  sources: TyraInsightSources | null | undefined,
  asOf: Date = new Date()
): TyraYearInReviewTeaser | null {
  if (!sources || sources.pending) return null;
  const year = defaultYearInReviewYear(sources, asOf);
  if (year == null) return null;
  return { year, text: `Your ${year} in review` };
}

/**
 * Assemble year-scoped lines for the Year in Review page (or tests).
 * D1 and D2 stay separate. Omits fireteammate lines. Drops any line with no
 * review-year data rather than filling with career facts.
 */
export function assembleYearInReviewCard(
  sources: TyraInsightSources | null | undefined,
  year: number,
  asOf: Date = new Date(),
  max = 8
): TyraYearInReviewCard | null {
  if (year == null || !Number.isFinite(year)) return null;
  if (!sources || sources.pending) return null;
  if (year > lastCompleteCalendarYear(asOf)) return null;

  const candidates: TyraInsightLine[] = [
    ...selectYearReviewBusiestMonthLines(sources.dayRollup, year, asOf),
    ...selectYearReviewModeMixLines(sources.yearBarsByGame, year, asOf),
    ...selectYearReviewFavoriteVsNowLines(sources.yearBarsByGame, sources.eras, year, asOf),
    ...selectYearReviewStreakLines(sources.dayRollup, year, asOf),
    ...selectYearReviewSurpriseLines(
      sources.dayRollup,
      year,
      sources.historyComplete !== false,
      asOf
    ),
  ];

  const lines = pickYearReviewLines(candidates, year, asOf, max);
  if (!lines.length) return null;
  return { year, lines };
}
