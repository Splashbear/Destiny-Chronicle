/**
 * Tyra insights Phase P1 selectors (same-calendar firsts gap, tallest year, etc.).
 * Pure; no network. D1 and D2 stay separate.
 */
import { fillTyraTemplate, tyraLineById } from '../data/tyra-lines';
import { formatSecondsToHoursMinutesGrouped } from './format-duration';
import type { TimeStoryYearBar } from './time-story-by-year';

/** Local mirrors of tyra-insights types to avoid a circular import. */
type TyraInsightRarity = 'common' | 'uncommon' | 'rare';
type TyraInsightTap =
  | { kind: 'today-year'; year: number }
  | { kind: 'firsts-activity'; name: string; game: 'D1' | 'D2' }
  | { kind: 'time-story-year'; year: number; game: 'D1' | 'D2' }
  | { kind: 'heatmap-season'; name: string; game: 'D1' | 'D2' }
  | { kind: 'titles-seal'; name: string }
  | { kind: 'played-with'; names: string[] }
  | { kind: 'accomplishments-medal'; mode: string; subtype: string; medalName: string };

interface TyraInsightLine {
  factId: string;
  lineId: number;
  rarity: TyraInsightRarity;
  text: string;
  dateTied?: boolean;
  sizeNorm?: number;
  splitLead?: boolean;
  exactYearGap?: boolean;
  tap?: TyraInsightTap | null;
}

interface TyraPlayedWithPartner {
  displayName: string;
  activitiesTogether: number;
  firstPlayedTogether?: string | null;
  timeTogetherSeconds?: number;
}

interface TyraFirstEverRef {
  game: 'D1' | 'D2';
  name: string;
  date: string;
}

const HOUR = 3600;
const FLOOR_YEAR_SECONDS = 20 * HOUR;
const FLOOR_PARTNER_GAMES = 20;
const LEADER_RATIO = 1.25;
const FLOOR_SEAL_PERCENT = 50;

export interface TyraFirstsLeanRow {
  name: string;
  kind: 'raid' | 'dungeon';
  game: 'D1' | 'D2';
  /** YYYY-MM-DD */
  date: string;
  fireteamNames?: string[];
}

export interface TyraSeasonColumnLean {
  name: string;
  game: 'D1' | 'D2';
  totalTime: number;
  daysPlayed: number;
  totalActivities: number;
}

export interface TyraTitleLean {
  name: string;
  completed: boolean;
  progressPercent?: number | null;
  /** Retired / entitlement-blocked incomplete seals must not speak line 59. */
  unobtainable?: boolean;
}

export interface TyraMedalLean {
  name: string;
  count: number;
  modeGroup: string;
  subtype: string;
}

function filled(lineId: number, vars: Record<string, string | number | null | undefined>): string | null {
  const def = tyraLineById(lineId);
  if (!def) return null;
  const text = fillTyraTemplate(def.template, vars);
  if (/\{[a-zA-Z0-9_]+\}/.test(text)) return null;
  return text;
}

function monthName(month: number): string {
  const names = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  return names[month - 1] || String(month);
}

function formatYmdShort(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return ymd;
  return `${monthName(Number(m[2]))} ${Number(m[3])}, ${m[1]}`;
}

function rankOrdinal(rank: number): string {
  const n = Math.floor(rank);
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1: return `${n}st`;
    case 2: return `${n}nd`;
    case 3: return `${n}rd`;
    default: return `${n}th`;
  }
}

function sizeFromRatio(ratio: number, floor = 1, ceil = 3): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 0.5;
  const t = (ratio - floor) / (ceil - floor);
  return Math.max(0.5, Math.min(2, 0.5 + t * 1.5));
}

function sizeFromShare(share: number): number {
  if (!Number.isFinite(share)) return 0.5;
  return Math.max(0.5, Math.min(2, 0.5 + share * 1.5));
}

function line(
  partial: Omit<TyraInsightLine, 'text'> & { text: string; tap?: TyraInsightTap | null }
): TyraInsightLine {
  return partial;
}

/**
 * Earliest dated first of this kind for the game (name+date), or null.
 * Used so "Your first {kind} on file" is only spoken when it is true.
 */
function earliestFirstOfKind(
  rows: TyraFirstsLeanRow[],
  kind: 'raid' | 'dungeon'
): TyraFirstsLeanRow | null {
  const ofKind = rows
    .filter(r => r.kind === kind && /^\d{4}-\d{2}-\d{2}$/.test(r.date))
    .sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  return ofKind[0] || null;
}

/** Same calendar-day firsts gap (raid/dungeon), per game. */
export function selectSameCalendarDayFirstsGapInsight(
  firsts: TyraFirstsLeanRow[] | null | undefined
): TyraInsightLine | null {
  if (!firsts?.length) return null;
  let best: TyraInsightLine | null = null;
  let bestScore = -1;
  for (const game of ['D2', 'D1'] as const) {
    const rows = firsts.filter(
      f => f.game === game && (f.kind === 'raid' || f.kind === 'dungeon') && /^\d{4}-\d{2}-\d{2}$/.test(f.date)
    );
    const firstRaid = earliestFirstOfKind(rows, 'raid');
    const firstDungeon = earliestFirstOfKind(rows, 'dungeon');
    const byMd = new Map<string, TyraFirstsLeanRow[]>();
    for (const r of rows) {
      const md = r.date.slice(5);
      const list = byMd.get(md) || [];
      list.push(r);
      byMd.set(md, list);
    }
    for (const [, list] of byMd) {
      const uniq = [...list].sort((a, b) => a.date.localeCompare(b.date));
      for (let i = 0; i < uniq.length; i++) {
        for (let j = i + 1; j < uniq.length; j++) {
          const earlier = uniq[i];
          const later = uniq[j];
          if (earlier.name === later.name) continue;
          if (earlier.date.slice(5) !== later.date.slice(5)) continue;
          // Template says "Your first {laterKind} on file" — only when that is true.
          const firstOfLaterKind = later.kind === 'dungeon' ? firstDungeon : firstRaid;
          if (
            !firstOfLaterKind ||
            firstOfLaterKind.name !== later.name ||
            firstOfLaterKind.date !== later.date
          ) {
            continue;
          }
          const y0 = Number(earlier.date.slice(0, 4));
          const y1 = Number(later.date.slice(0, 4));
          const n = y1 - y0;
          if (!Number.isFinite(n) || n < 1) continue;
          const exactYearGap = n === 1;
          const laterKind = later.kind === 'dungeon' ? 'dungeon' : 'raid';
          const gameLabel = game === 'D1' ? 'D1' : 'D2';
          const text = exactYearGap
            ? filled(55, {
                laterKind,
                laterName: later.name,
                laterDate: formatYmdShort(later.date),
                earlierName: earlier.name,
                game: gameLabel,
              })
            : filled(551, {
                laterKind,
                laterName: later.name,
                laterDate: formatYmdShort(later.date),
                n,
                earlierName: earlier.name,
                game: gameLabel,
              });
          if (!text) continue;
          const candidate = line({
            factId: `firsts-gap:${game}:${earlier.date}:${later.date}:${later.name}`,
            lineId: exactYearGap ? 55 : 551,
            rarity: exactYearGap ? 'rare' : 'uncommon',
            text,
            exactYearGap,
            sizeNorm: sizeFromRatio(n, 1, 5),
            tap: { kind: 'firsts-activity', name: later.name, game },
          });
          const score = (exactYearGap ? 4 : 2) * (candidate.sizeNorm || 1);
          if (score > bestScore) {
            bestScore = score;
            best = candidate;
          }
        }
      }
    }
  }
  return best;
}

/** First clear already included a top Played With partner (exact name). */
export function selectFirstClearWithTopFireteammateInsight(
  firsts: TyraFirstsLeanRow[] | null | undefined,
  partners: TyraPlayedWithPartner[] | null | undefined
): TyraInsightLine | null {
  if (!firsts?.length || !partners?.length) return null;
  const ranked = partners
    .filter(p => !!String(p.displayName || '').trim() && (p.activitiesTogether || 0) > 0)
    .sort((a, b) => b.activitiesTogether - a.activitiesTogether);
  if (!ranked.length) return null;
  const eligible = ranked
    .map((p, idx) => ({ p, rank: idx + 1 }))
    .filter(({ p, rank }) => rank <= 5 || p.activitiesTogether >= FLOOR_PARTNER_GAMES);
  if (!eligible.length) return null;

  const preferred = firsts
    .filter(f => f.game === 'D2' && (f.kind === 'raid' || f.kind === 'dungeon') && /^\d{4}-\d{2}-\d{2}$/.test(f.date))
    .sort((a, b) => a.date.localeCompare(b.date));

  for (const first of preferred) {
    const names = (first.fireteamNames || []).map(n => String(n).trim()).filter(Boolean);
    if (!names.length) continue;
    for (const { p, rank } of eligible) {
      const name = String(p.displayName).trim();
      if (!names.includes(name)) continue; // exact match only
      const text = filled(56, {
        name,
        rankOrdinal: rankOrdinal(rank),
        n: p.activitiesTogether,
        activity: first.name,
        date: formatYmdShort(first.date),
      });
      if (!text) continue;
      return line({
        factId: `first-clear-pw:${first.date}:${name}`,
        lineId: 56,
        rarity: 'rare',
        text,
        sizeNorm: sizeFromRatio(p.activitiesTogether / FLOOR_PARTNER_GAMES, 1, 5),
        tap: { kind: 'firsts-activity', name: first.name, game: 'D2' },
      });
    }
  }
  return null;
}

/** Tallest complete year vs runner-up — per game bars only. */
export function selectTallestYearInsight(
  yearBarsByGame: Partial<Record<'D1' | 'D2', { years: TimeStoryYearBar[] }>> | null | undefined,
  asOf: Date = new Date()
): TyraInsightLine | null {
  if (!yearBarsByGame) return null;
  const incomplete = asOf.getFullYear();
  let best: TyraInsightLine | null = null;
  let bestScore = -1;
  for (const game of ['D2', 'D1'] as const) {
    const years = (yearBarsByGame[game]?.years || [])
      .filter(y => y && y.year < incomplete && (Number(y.seconds) || 0) >= FLOOR_YEAR_SECONDS)
      .sort((a, b) => b.seconds - a.seconds);
    if (years.length < 3) continue;
    const lead = years[0];
    const runner = years[1];
    if (!lead || !runner) continue;
    if (lead.seconds === runner.seconds) continue;
    const ratio = lead.seconds / runner.seconds;
    const blowout = ratio >= LEADER_RATIO;
    const hours = formatSecondsToHoursMinutesGrouped(lead.seconds);
    const runnerHours = formatSecondsToHoursMinutesGrouped(runner.seconds);
    const gameNum = game === 'D2' ? '2' : '1';
    const text = blowout
      ? filled(571, { year: lead.year, gameNum, hours })
      : filled(57, {
          year: lead.year,
          gameNum,
          hours,
          runnerYear: runner.year,
          runnerHours,
        });
    if (!text) continue;
    const candidate = line({
      factId: `tallest-year:${game}:${lead.year}`,
      lineId: blowout ? 571 : 57,
      rarity: blowout ? 'uncommon' : 'common',
      text,
      sizeNorm: sizeFromRatio(ratio, 1, 2.5),
      tap: { kind: 'time-story-year', year: lead.year, game },
    });
    const score = (blowout ? 2 : 1) * (candidate.sizeNorm || 1);
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return best;
}

/** Heaviest season hours vs days (split leaders), per game. */
export function selectHeaviestSeasonHoursVsDaysInsight(
  seasons: TyraSeasonColumnLean[] | null | undefined
): TyraInsightLine | null {
  if (!seasons?.length) return null;
  for (const game of ['D2', 'D1'] as const) {
    const cols = seasons.filter(s => s.game === game && (s.totalActivities || 0) > 0);
    if (cols.length < 3) continue;
    const byHours = [...cols].sort((a, b) => b.totalTime - a.totalTime);
    const byDays = [...cols].sort((a, b) => b.daysPlayed - a.daysPlayed || b.totalTime - a.totalTime);
    const hoursLead = byHours[0];
    const daysLead = byDays[0];
    if (!hoursLead || !daysLead) continue;
    if (hoursLead.name === daysLead.name) continue;
    const gameLabel = game === 'D2' ? 'Destiny 2' : 'Destiny 1';
    const hours = formatSecondsToHoursMinutesGrouped(hoursLead.totalTime);
    const dayHours = formatSecondsToHoursMinutesGrouped(daysLead.totalTime);
    const text = filled(58, {
      hoursSeason: hoursLead.name,
      gameLabel,
      hours,
      hourDays: hoursLead.daysPlayed,
      daysSeason: daysLead.name,
      dayDays: daysLead.daysPlayed,
      dayHours,
    });
    if (!text) continue;
    return line({
      factId: `season-split:${game}:${hoursLead.name}:${daysLead.name}`,
      lineId: 58,
      rarity: 'uncommon',
      text,
      splitLead: true,
      sizeNorm: sizeFromRatio(
        hoursLead.totalTime / Math.max(HOUR, daysLead.totalTime),
        1,
        3
      ),
      tap: { kind: 'heatmap-season', name: hoursLead.name, game },
    });
  }
  return null;
}

/** Closest unearned seal by progressPercent only. */
export function selectClosestUnearnedSealInsight(
  titles: TyraTitleLean[] | null | undefined
): TyraInsightLine | null {
  if (!titles?.length) return null;
  const unearned = titles.filter(
    t =>
      !t.completed &&
      !t.unobtainable &&
      t.progressPercent != null &&
      Number.isFinite(t.progressPercent) &&
      (t.progressPercent as number) >= FLOOR_SEAL_PERCENT
  );
  if (!unearned.length) return null;
  unearned.sort((a, b) => (b.progressPercent || 0) - (a.progressPercent || 0));
  const lead = unearned[0];
  const runner = unearned[1];
  if (runner && runner.progressPercent === lead.progressPercent) return null;
  const pct = Math.round(Number(lead.progressPercent));
  const text = filled(59, { name: lead.name, percent: pct });
  if (!text) return null;
  return line({
    factId: `seal-close:${lead.name}:${pct}`,
    lineId: 59,
    rarity: pct >= 90 ? 'rare' : 'uncommon',
    text,
    sizeNorm: sizeFromShare(pct / 100),
    tap: { kind: 'titles-seal', name: lead.name },
  });
}

/** Played With games vs time split lead (D2). */
export function selectPlayedWithSplitLeadInsight(
  partners: TyraPlayedWithPartner[] | null | undefined
): TyraInsightLine | null {
  if (!partners?.length) return null;
  const withGames = partners
    .filter(p => !!String(p.displayName || '').trim() && (p.activitiesTogether || 0) > 0)
    .sort((a, b) => b.activitiesTogether - a.activitiesTogether);
  const withTime = partners
    .filter(p => !!String(p.displayName || '').trim() && (p.timeTogetherSeconds || 0) > 0)
    .sort((a, b) => (b.timeTogetherSeconds || 0) - (a.timeTogetherSeconds || 0));
  if (withGames.length < 2 || withTime.length < 1) return null;
  const gamesLead = withGames[0];
  const timeLead = withTime[0];
  if (!gamesLead || !timeLead) return null;
  if (gamesLead.activitiesTogether < FLOOR_PARTNER_GAMES) return null;
  if ((timeLead.timeTogetherSeconds || 0) < 20 * HOUR) return null;

  const same = String(gamesLead.displayName).trim() === String(timeLead.displayName).trim();
  if (same) {
    // Blowout same-leader → leave for id 50; slim same-leader → silent.
    const runner = withGames[1];
    if (
      runner &&
      gamesLead.activitiesTogether / Math.max(1, runner.activitiesTogether) >= LEADER_RATIO
    ) {
      return null;
    }
    return null;
  }

  const text = filled(60, {
    gamesName: String(gamesLead.displayName).trim(),
    gamesN: gamesLead.activitiesTogether,
    hoursName: String(timeLead.displayName).trim(),
    hours: formatSecondsToHoursMinutesGrouped(timeLead.timeTogetherSeconds || 0),
  });
  if (!text) return null;
  return line({
    factId: `pw-split:${String(gamesLead.displayName).trim()}:${String(timeLead.displayName).trim()}`,
    lineId: 60,
    rarity: 'uncommon',
    text,
    splitLead: true,
    sizeNorm: 1.2,
    tap: {
      kind: 'played-with',
      names: [String(gamesLead.displayName).trim(), String(timeLead.displayName).trim()],
    },
  });
}

/** Partners whose first-played day equals D2 first-ever. */
export function selectFirstTogetherOnDayOneInsight(
  partners: TyraPlayedWithPartner[] | null | undefined,
  firstEver: TyraFirstEverRef[] | null | undefined
): TyraInsightLine | null {
  if (!partners?.length || !firstEver?.length) return null;
  const d2 = firstEver.find(f => f.game === 'D2' && /^\d{4}-\d{2}-\d{2}$/.test(f.date));
  if (!d2) return null;
  const day = d2.date;
  const hits = partners.filter(p => {
    const raw = p.firstPlayedTogether ? String(p.firstPlayedTogether).slice(0, 10) : '';
    return raw === day && !!String(p.displayName || '').trim();
  });
  // Preserve table order (already sorted by activities when published).
  if (hits.length >= 2) {
    const names = hits.map(p => String(p.displayName).trim());
    const shown = names.slice(0, 4);
    const extra = names.length - shown.length;
    const namesText =
      extra > 0 ? `${shown.join(', ')}, and ${extra} more` : shown.join(', ');
    const text = filled(61, {
      count: names.length,
      date: formatYmdShort(day),
      names: namesText,
    });
    if (!text) return null;
    return line({
      factId: `pw-day-one:${day}:${names.length}`,
      lineId: 61,
      rarity: 'rare',
      text,
      sizeNorm: sizeFromRatio(names.length, 2, 8),
      tap: { kind: 'played-with', names: shown },
    });
  }
  if (hits.length === 1 && hits[0].activitiesTogether >= FLOOR_PARTNER_GAMES) {
    const name = String(hits[0].displayName).trim();
    const text = filled(611, { name, date: formatYmdShort(day) });
    if (!text) return null;
    return line({
      factId: `pw-day-one:${day}:${name}`,
      lineId: 611,
      rarity: 'uncommon',
      text,
      sizeNorm: sizeFromRatio(hits[0].activitiesTogether / FLOOR_PARTNER_GAMES, 1, 4),
      tap: { kind: 'played-with', names: [name] },
    });
  }
  return null;
}

/** Exactly one missing medal in a subtype set (already-loaded only). */
export function selectMissingMedalInSetInsight(
  medals: TyraMedalLean[] | null | undefined
): TyraInsightLine | null {
  if (!medals?.length) return null;
  const byKey = new Map<string, TyraMedalLean[]>();
  for (const m of medals) {
    const key = `${m.modeGroup}|${m.subtype}`;
    const list = byKey.get(key) || [];
    list.push(m);
    byKey.set(key, list);
  }
  for (const [, list] of byKey) {
    if (list.length < 5) continue;
    const missing = list.filter(m => (m.count || 0) === 0);
    if (missing.length !== 1) continue;
    const earned = list.filter(m => (m.count || 0) > 0).length;
    const total = list.length;
    if (earned !== total - 1) continue;
    const medal = missing[0];
    const text = filled(62, {
      earned,
      total,
      mode: medal.modeGroup,
      subtype: medal.subtype,
      medalName: medal.name,
    });
    if (!text) continue;
    return line({
      factId: `medal-missing:${medal.modeGroup}:${medal.subtype}:${medal.name}`,
      lineId: 62,
      rarity: 'rare',
      text,
      sizeNorm: sizeFromShare(earned / total),
      tap: {
        kind: 'accomplishments-medal',
        mode: medal.modeGroup,
        subtype: medal.subtype,
        medalName: medal.name,
      },
    });
  }
  return null;
}
