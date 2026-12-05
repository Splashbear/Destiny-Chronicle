import { isSocialActivity } from './activity-history-filters';
import { ymdInTimeZone } from './time-story-eras';

export interface TyraDayRollupRow {
  period?: string;
  game?: 'D1' | 'D2';
  mode?: number | null;
  referenceId?: string | number | null;
  seconds: number;
}

export interface TyraDayStreak {
  game: 'D1' | 'D2';
  days: number;
  startYmd: string;
  endYmd: string;
}

export interface TyraBusiestMonth {
  game: 'D1' | 'D2';
  year: number;
  month: number; // 1–12
  seconds: number;
  monthCount: number;
}

/** Longest run of empty calendar days between two play days (return = first day back). */
export interface TyraComebackGap {
  game: 'D1' | 'D2';
  /** Empty days away (exclusive of the last play day and the return day). */
  days: number;
  returnYmd: string;
  lastPlayYmd: string;
}

export interface TyraGameDayRollup {
  game: 'D1' | 'D2';
  /** YYYY-MM-DD → seconds (social excluded). */
  daySeconds: Record<string, number>;
  longestStreak: TyraDayStreak | null;
  busiestMonth: TyraBusiestMonth | null;
  longestGap: TyraComebackGap | null;
}

export interface TyraDayRollup {
  D1: TyraGameDayRollup;
  D2: TyraGameDayRollup;
}

function emptyGame(game: 'D1' | 'D2'): TyraGameDayRollup {
  return { game, daySeconds: {}, longestStreak: null, busiestMonth: null, longestGap: null };
}

function calendarDaysBetween(
  a: { year: number; month: number; day: number },
  b: { year: number; month: number; day: number }
): number {
  const ms =
    Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day);
  return Math.round(ms / 86_400_000);
}

export function longestGapForDays(
  game: 'D1' | 'D2',
  daySeconds: Record<string, number>
): TyraComebackGap | null {
  const keys = Object.keys(daySeconds)
    .filter(k => (daySeconds[k] || 0) > 0)
    .sort();
  if (keys.length < 2) return null;
  let best: TyraComebackGap | null = null;
  let tie = false;
  for (let i = 1; i < keys.length; i++) {
    const prev = parseYmd(keys[i - 1]);
    const curr = parseYmd(keys[i]);
    if (!prev || !curr) continue;
    const empty = calendarDaysBetween(prev, curr) - 1;
    if (empty < 1) continue;
    if (!best || empty > best.days) {
      best = { game, days: empty, returnYmd: keys[i], lastPlayYmd: keys[i - 1] };
      tie = false;
    } else if (empty === best.days) {
      tie = true;
    }
  }
  if (tie || !best) return null;
  return best;
}

function ymdKey(ymd: { year: number; month: number; day: number }): string {
  return `${ymd.year}-${String(ymd.month).padStart(2, '0')}-${String(ymd.day).padStart(2, '0')}`;
}

function parseYmd(key: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return null;
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

function addDays(ymd: { year: number; month: number; day: number }, delta: number): string {
  const dt = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day + delta));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
    dt.getUTCDate()
  ).padStart(2, '0')}`;
}

/** Keep only days whose YYYY prefix matches `year`. */
export function filterDaySecondsByYear(
  daySeconds: Record<string, number>,
  year: number
): Record<string, number> {
  const prefix = `${year}-`;
  const out: Record<string, number> = {};
  for (const [day, secs] of Object.entries(daySeconds || {})) {
    if (day.startsWith(prefix) && (secs || 0) > 0) out[day] = secs;
  }
  return out;
}

export function longestStreakForDays(
  game: 'D1' | 'D2',
  daySeconds: Record<string, number>
): TyraDayStreak | null {
  const keys = Object.keys(daySeconds)
    .filter(k => (daySeconds[k] || 0) > 0)
    .sort();
  if (!keys.length) return null;
  let best: TyraDayStreak | null = null;
  let runStart = keys[0];
  let runEnd = keys[0];
  let runLen = 1;
  const commit = () => {
    if (!best || runLen > best.days) {
      best = { game, days: runLen, startYmd: runStart, endYmd: runEnd };
    }
  };
  for (let i = 1; i < keys.length; i++) {
    const prev = parseYmd(runEnd);
    if (!prev) continue;
    const expected = addDays(prev, 1);
    if (keys[i] === expected) {
      runEnd = keys[i];
      runLen += 1;
    } else {
      commit();
      runStart = keys[i];
      runEnd = keys[i];
      runLen = 1;
    }
  }
  commit();
  return best;
}

export function busiestMonthForDays(
  game: 'D1' | 'D2',
  daySeconds: Record<string, number>
): TyraBusiestMonth | null {
  const byMonth = new Map<string, number>();
  for (const [day, seconds] of Object.entries(daySeconds)) {
    if (!(seconds > 0)) continue;
    const ymd = parseYmd(day);
    if (!ymd) continue;
    const key = `${ymd.year}-${String(ymd.month).padStart(2, '0')}`;
    byMonth.set(key, (byMonth.get(key) || 0) + seconds);
  }
  if (byMonth.size < 3) return null;
  let bestKey: string | null = null;
  let bestSecs = -1;
  let tie = false;
  for (const [key, secs] of byMonth) {
    if (secs > bestSecs) {
      bestSecs = secs;
      bestKey = key;
      tie = false;
    } else if (secs === bestSecs) {
      tie = true;
    }
  }
  if (tie || !bestKey || bestSecs <= 0) return null;
  const [ys, ms] = bestKey.split('-');
  return {
    game,
    year: Number(ys),
    month: Number(ms),
    seconds: bestSecs,
    monthCount: byMonth.size,
  };
}

/**
 * Build a per-game calendar day rollup once from lean unified records.
 * Social spaces are excluded. Safe to cache on UnifiedBreakdownView.
 */
export function buildTyraDayRollup(
  rows: readonly TyraDayRollupRow[],
  timeZone?: string
): TyraDayRollup {
  const out: TyraDayRollup = { D1: emptyGame('D1'), D2: emptyGame('D2') };
  for (const row of rows) {
    const game = row.game === 'D1' || row.game === 'D2' ? row.game : null;
    if (!game) continue;
    if (isSocialActivity(row.mode, null, row.referenceId)) continue;
    const secs = Number(row.seconds);
    if (!Number.isFinite(secs) || secs <= 0) continue;
    const ymd = ymdInTimeZone(row.period, timeZone);
    if (!ymd) continue;
    const key = ymdKey(ymd);
    out[game].daySeconds[key] = (out[game].daySeconds[key] || 0) + secs;
  }
  for (const game of ['D1', 'D2'] as const) {
    out[game].longestStreak = longestStreakForDays(game, out[game].daySeconds);
    out[game].busiestMonth = busiestMonthForDays(game, out[game].daySeconds);
    out[game].longestGap = longestGapForDays(game, out[game].daySeconds);
  }
  return out;
}
