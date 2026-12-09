/**
 * Longer Tyra stories for the notes panel (TYRA_STORIES_BUILD_SPEC).
 * Pure. No AI. Silent when a pattern is not clear (LEADER_RATIO 1.25).
 * D1 and D2 never merge. Played With parts are D2 only.
 */

import { isSocialActivity } from './activity-history-filters';
import {
  TIME_STORY_GROUP_LABELS,
  timeStoryGroupFromSection,
  type TimeStoryGroupId,
} from './time-story-groups';
import { ymdInTimeZone } from './time-story-eras';
import type { TyraInsightTap } from './tyra-insights';

/** Same clear-leader gate the short insights use (hours/rhythm patterns). */
export const TYRA_STORY_LEADER_RATIO = 1.25;
/** Same partner floor as top-fireteammate insights. */
export const TYRA_STORY_PARTNER_FLOOR = 20;
/** Partners at or above this fraction of the leader count are "close behind". */
export const TYRA_STORY_CLOSE_BEHIND_RATIO = 0.75;
/** Bungie / archive duration uint16 cap — do not sum capped solo sessions. */
export const TYRA_STORY_DURATION_CAP_SECONDS = 32_767;

/** Shattered Throne hashes — site rule: dungeon, not raid. */
export const SHATTERED_THRONE_HASHES = new Set(['2032534090', '1347078175']);

const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export type TyraStoryId =
  | 'story-over-time'
  | 'hours-went'
  | 'rhythm'
  | 'raid-regulars'
  | 'solo-raid';

/** Stable line ids for longer stories (never reuse button id 26). */
export const TYRA_STORY_LINE_IDS: Record<TyraStoryId, number> = {
  'story-over-time': 701,
  'hours-went': 702,
  rhythm: 703,
  'raid-regulars': 704,
  'solo-raid': 705,
};

export interface TyraStoryLine {
  storyId: TyraStoryId;
  text: string;
  /** Optional taps for names / years / activities in the spoken line. */
  taps?: TyraInsightTap[];
}

/** One instance from current history (already deduped across characters). */
export interface TyraStoryActivity {
  instanceId: string;
  period: string;
  game: 'D1' | 'D2';
  mode?: number | null;
  referenceId?: string | number | null;
  /** Breakdown section key when known (e.g. mode-4, dungeon). */
  sectionKey?: string | null;
  seconds: number;
  /** Display name when known (first-together sentence). */
  activityName?: string | null;
  /**
   * Solo status from a roster the browser already has (archive summary or local PGCR cache).
   * `unknown` / omitted = do not count as solo.
   */
  soloStatus?: 'solo' | 'with' | 'unknown';
}

/** Partner aggregate already in memory (Played With / FireteamStats). */
export interface TyraStoryPartner {
  displayName: string;
  membershipId?: string;
  activitiesTogether: number;
  firstPlayedTogether?: string | null;
  firstInstanceId?: string | null;
  firstActivityName?: string | null;
}

/** Per-instance roster from AccountSummary.g (D2), joined client-side. */
export interface TyraStoryGameRoster {
  instanceId: string;
  durationSeconds: number;
  period: string;
  /** Empty names with state `with` means names unknown — not solo. */
  partnerNames: string[];
  /** Carry API/cache state; omit only in older fixtures (treated as with if names else solo). */
  state?: 'solo' | 'with' | 'unknown';
}

export interface TyraStorySources {
  pending?: boolean;
  /** Viewer IANA zone; omit for local. */
  timeZone?: string | null;
  /** Current calendar year in the viewer zone — partial years stay quiet. */
  asOfYear?: number;
  activities?: TyraStoryActivity[] | null;
  partners?: TyraStoryPartner[] | null;
  /** D2 instance rosters from already-built Played With summaries. */
  d2Rosters?: TyraStoryGameRoster[] | null;
}

const STORY_ORDER: TyraStoryId[] = [
  'story-over-time',
  'hours-went',
  'rhythm',
  'raid-regulars',
  'solo-raid',
];

/** Qualifying stories in spec order. */
export function collectTyraStories(sources: TyraStorySources | null | undefined): TyraStoryLine[] {
  if (!sources || sources.pending) return [];
  const out: TyraStoryLine[] = [];
  for (const id of STORY_ORDER) {
    const line = buildTyraStory(id, sources);
    if (line) out.push(line);
  }
  return out;
}

export interface TyraStoryBuildControl {
  /** Return true to abort remaining builders (panel closed / lookup changed). */
  cancelled?: () => boolean;
  yieldFn?: () => Promise<void>;
}

/**
 * Same as collectTyraStories but yields between (and inside heavy) builders so the
 * panel can paint. Stops early when `cancelled()` is true — does not finish the work.
 */
export async function collectTyraStoriesAsync(
  sources: TyraStorySources | null | undefined,
  control:
    | TyraStoryBuildControl
    | (() => Promise<void>) = () => new Promise(r => setTimeout(r, 0))
): Promise<TyraStoryLine[]> {
  if (!sources || sources.pending) return [];
  const yieldFn =
    typeof control === 'function'
      ? control
      : control.yieldFn || (() => new Promise<void>(r => setTimeout(r, 0)));
  const cancelled =
    typeof control === 'function' ? () => false : control.cancelled || (() => false);
  const out: TyraStoryLine[] = [];
  for (const id of STORY_ORDER) {
    if (cancelled()) return out;
    await yieldFn();
    if (cancelled()) return out;
    let line: TyraStoryLine | null = null;
    if (id === 'hours-went') {
      line = await buildHoursWentAsync(sources, 'D2', yieldFn, cancelled);
      if (!line && !cancelled()) {
        line = await buildHoursWentAsync(sources, 'D1', yieldFn, cancelled);
      }
    } else {
      line = buildTyraStory(id, sources);
    }
    if (line) out.push(line);
  }
  return out;
}

/** Roster is solo only when explicitly marked solo. */
export function rosterIsSolo(roster: TyraStoryGameRoster | null | undefined): boolean {
  if (!roster) return false;
  if (roster.state === 'solo') return true;
  // Missing state + empty names → unknown (not solo). Explicit with/unknown → not solo.
  return false;
}

/** Shared (non-solo) roster usable for raid-regulars time. */
export function rosterIsShared(roster: TyraStoryGameRoster | null | undefined): boolean {
  if (!roster) return false;
  if (roster.state === 'solo' || roster.state === 'unknown') return false;
  if (roster.state === 'with') return true;
  // Legacy missing state: only treat as shared when names are present.
  return !!roster.partnerNames?.length;
}

export function buildTyraStory(
  id: TyraStoryId,
  sources: TyraStorySources | null | undefined
): TyraStoryLine | null {
  if (!sources || sources.pending) return null;
  switch (id) {
    case 'story-over-time':
      return buildStoryOverTime(sources);
    case 'hours-went':
      return buildHoursWent(sources, 'D2') || buildHoursWent(sources, 'D1');
    case 'rhythm':
      return buildRhythm(sources, 'D2') || buildRhythm(sources, 'D1');
    case 'raid-regulars':
      return buildRaidRegulars(sources);
    case 'solo-raid':
      return buildSoloRaid(sources);
    default:
      return null;
  }
}

// ─── 1. Story over time (D2) ───────────────────────────────────────────────

export function buildStoryOverTime(sources: TyraStorySources): TyraStoryLine | null {
  const acts = (sources.activities || []).filter(
    a => a.game === 'D2' && !isSocialRow(a) && a.instanceId && a.period
  );
  if (!acts.length) return null;

  const tz = sources.timeZone || undefined;
  const raidActs = acts.filter(isRaidActivity);
  if (!raidActs.length) return null;

  const allWeeks = weekSet(acts, tz);
  const raidWeeks = weekSet(raidActs, tz);
  if (!allWeeks.size || !raidWeeks.size) return null;

  const parts: string[] = [];
  parts.push(
    `You've run a raid in ${raidWeeks.size} of ${allWeeks.size} weeks of Destiny 2.`
  );

  const night = raidNightShiftSentence(raidActs, tz);
  if (night) parts.push(night);

  const rosterByIid = rosterMap(sources.d2Rosters);
  const raidPartnerCounts = countPartnersInInstances(
    raidActs.map(a => `D2|${a.instanceId}`),
    rosterByIid
  );
  // All-modes ranking uses Played With aggregates (games together in all modes).
  const partners = normalizePartners(sources.partners);
  const allPartnerCounts = partners.map(p => ({
    name: p.displayName,
    n: p.activitiesTogether,
  }));

  // "Raided with most" is a ranking, not a 1.25× dominance claim.
  const raidLead = topStrict(raidPartnerCounts, TYRA_STORY_PARTNER_FLOOR);
  const allLead = topStrict(allPartnerCounts, TYRA_STORY_PARTNER_FLOOR);

  if (raidLead) {
    const behindRows = raidPartnerCounts
      .filter(p => p.name !== raidLead.name && p.n >= TYRA_STORY_PARTNER_FLOOR)
      .slice(0, 3);
    const behind = behindRows.map(p => p.name);
    const close =
      behindRows.length > 0 &&
      behindRows.every(p => p.n >= raidLead.n * TYRA_STORY_CLOSE_BEHIND_RATIO);
    let raidSent = `In raids, ${raidLead.name} is the Guardian you've raided with most, with ${raidLead.n} raid games together`;
    if (behind.length && close) {
      raidSent += `, and ${formatNameList(behind)} ${behind.length === 1 ? 'is' : 'are'} close behind`;
    } else if (behind.length) {
      raidSent += `, then ${formatNameList(behind)}`;
    }
    raidSent += '.';
    parts.push(raidSent);

    if (allLead) {
      parts.push(`Across all activities, ${allLead.name} leads.`);
    }

    // First-played names the same top raid partner, not the all-modes leader.
    const first = firstTogetherSentence(raidLead.name, sources);
    if (first) parts.push(first);
  } else if (allLead) {
    parts.push(`Across all activities, ${allLead.name} leads.`);
  }

  // Main fact is raid weeks — already present.
  return {
    storyId: 'story-over-time',
    text: parts.join(' '),
    taps: partnerTaps(
      [raidLead?.name, allLead?.name].filter(Boolean) as string[]
    ),
  };
}

function raidNightShiftSentence(
  raidActs: TyraStoryActivity[],
  tz?: string
): string | null {
  const byYear = new Map<number, Map<string, number>>();
  for (const a of raidActs) {
    const ymd = ymdInTimeZone(a.period, tz);
    if (!ymd) continue;
    const day = weekdayFromYmd(ymd);
    let m = byYear.get(ymd.year);
    if (!m) {
      m = new Map();
      byYear.set(ymd.year, m);
    }
    m.set(day, (m.get(day) || 0) + 1);
  }
  const years = [...byYear.keys()].sort((a, b) => a - b);
  const leaders: Array<{ year: number; day: string }> = [];
  for (const y of years) {
    const counts = [...(byYear.get(y) || new Map()).entries()].map(([day, n]) => ({
      name: day,
      n,
    }));
    // A year's leading raid night is the day with the most raids — not a 1.25× gate.
    const lead = topStrict(counts, 1);
    if (!lead) continue;
    leaders.push({ year: y, day: lead.name });
  }
  if (leaders.length < 2) return null;

  // Latest clear change that holds for every year afterward (earlier noisy years ignored).
  let changeIdx = -1;
  for (let i = 1; i < leaders.length; i++) {
    if (leaders[i].day !== leaders[i - 1].day) {
      const after = leaders.slice(i);
      if (after.every(l => l.day === leaders[i].day)) {
        changeIdx = i;
      }
    }
  }
  if (changeIdx < 1) return null;

  const dayA = leaders[changeIdx - 1].day;
  const dayB = leaders[changeIdx].day;
  // Consecutive years right before the switch that share dayA (not all earlier years).
  let start = changeIdx - 1;
  while (start > 0 && leaders[start - 1].day === dayA) start--;
  const before = leaders.slice(start, changeIdx);
  if (!before.length) return null;
  const yearsA = formatYearSpan(before.map(l => l.year));
  const yearB = leaders[changeIdx].year;
  return `${dayA} was your main raid night in ${yearsA}, and ${dayB} has led since ${yearB}.`;
}

function firstTogetherSentence(
  name: string,
  sources: TyraStorySources
): string | null {
  const p = normalizePartners(sources.partners).find(
    x => x.displayName === name
  );
  if (!p?.firstPlayedTogether) return null;
  const date = formatLongDate(p.firstPlayedTogether, sources.timeZone || undefined);
  if (!date) return null;
  let activity = (p.firstActivityName || '').trim();
  if (!activity && p.firstInstanceId && sources.activities) {
    const key = `D2|${String(p.firstInstanceId)}`;
    const hit = sources.activities.find(
      a => `${a.game}|${a.instanceId}` === key
    );
    activity = (hit?.activityName || '').trim();
  }
  if (!activity) return null;
  return `In the accounts loaded here, the first time you played with ${name} was ${activity} on ${date}.`;
}

// ─── 2. Where the hours went ───────────────────────────────────────────────

export function buildHoursWent(
  sources: TyraStorySources,
  game: 'D1' | 'D2'
): TyraStoryLine | null {
  const tz = sources.timeZone || undefined;
  const asOfYear = sources.asOfYear ?? new Date().getFullYear();
  const acts = (sources.activities || []).filter(
    a => a.game === game && !isSocialRow(a) && a.period && a.seconds > 0
  );
  if (!acts.length) return null;

  const byYear = new Map<number, Map<TimeStoryGroupId, number>>();
  /** Earliest/latest month seen per year — filled in the same pass as group seconds. */
  const yearMonthSpan = new Map<number, { min: number; max: number }>();
  for (const a of acts) {
    const ymd = ymdInTimeZone(a.period, tz);
    if (!ymd) continue;
    const y = ymd.year;
    const g = activityGroup(a);
    if (g === 'unknown') continue;
    let m = byYear.get(y);
    if (!m) {
      m = new Map();
      byYear.set(y, m);
    }
    m.set(g, (m.get(g) || 0) + a.seconds);
    let span = yearMonthSpan.get(y);
    if (!span) {
      yearMonthSpan.set(y, { min: ymd.month, max: ymd.month });
    } else {
      span.min = Math.min(span.min, ymd.month);
      span.max = Math.max(span.max, ymd.month);
    }
  }

  const fullYears = [...byYear.keys()]
    .filter(y => y < asOfYear)
    .sort((a, b) => a - b);
  // Same full-year rule as before (10+ month span), without re-scanning activities.
  const complete = fullYears.filter(y => yearSpanLooksFull(yearMonthSpan.get(y)));
  if (complete.length < 2) return null;

  const yearLeaders: Array<{ year: number; group: TimeStoryGroupId }> = [];
  for (const y of complete) {
    const counts = [...(byYear.get(y) || new Map()).entries()].map(([name, n]) => ({
      name,
      n,
    }));
    const lead = clearLeader(counts, 1);
    if (!lead) return null; // any unclear year → silent
    yearLeaders.push({ year: y, group: lead.name as TimeStoryGroupId });
  }

  const byGroup = new Map<TimeStoryGroupId, number[]>();
  for (const yl of yearLeaders) {
    const list = byGroup.get(yl.group) || [];
    list.push(yl.year);
    byGroup.set(yl.group, list);
  }
  if (byGroup.size !== 2) return null; // same every year, or more than one odd year

  let odd: { year: number; group: TimeStoryGroupId } | null = null;
  let usual: TimeStoryGroupId | null = null;
  for (const [group, years] of byGroup) {
    if (years.length === 1) {
      if (odd) return null;
      odd = { year: years[0], group };
    } else {
      usual = group;
    }
  }
  if (!odd || !usual) return null;

  const gameLabel = game === 'D1' ? 'Destiny 1' : 'Destiny 2';
  const text = `In ${odd.year}, ${spokenGroup(odd.group)} were your biggest ${gameLabel} activity group. In every other full year, ${spokenGroup(usual)} led.`;
  return {
    storyId: 'hours-went',
    text,
    taps: [{ kind: 'time-story-year', year: odd.year, game }],
  };
}

function yearSpanLooksFull(span: { min: number; max: number } | undefined): boolean {
  if (!span) return false;
  // Full year: play spans at least Jan–Oct or Feb–Dec (10+ month span).
  return span.max - span.min >= 9;
}

/**
 * Async hours-went: same output as buildHoursWent, yields every CHUNK activities
 * so a 60k history cannot block the main thread for ~1.5 s.
 */
async function buildHoursWentAsync(
  sources: TyraStorySources,
  game: 'D1' | 'D2',
  yieldFn: () => Promise<void>,
  cancelled: () => boolean
): Promise<TyraStoryLine | null> {
  const tz = sources.timeZone || undefined;
  const asOfYear = sources.asOfYear ?? new Date().getFullYear();
  const all = sources.activities || [];
  const byYear = new Map<number, Map<TimeStoryGroupId, number>>();
  const yearMonthSpan = new Map<number, { min: number; max: number }>();
  const CHUNK = 2500;
  let sawAny = false;
  for (let i = 0; i < all.length; i++) {
    if (cancelled()) return null;
    if (i > 0 && i % CHUNK === 0) await yieldFn();
    const a = all[i];
    if (a.game !== game || isSocialRow(a) || !a.period || !(a.seconds > 0)) continue;
    const ymd = ymdInTimeZone(a.period, tz);
    if (!ymd) continue;
    const g = activityGroup(a);
    if (g === 'unknown') continue;
    sawAny = true;
    let m = byYear.get(ymd.year);
    if (!m) {
      m = new Map();
      byYear.set(ymd.year, m);
    }
    m.set(g, (m.get(g) || 0) + a.seconds);
    let span = yearMonthSpan.get(ymd.year);
    if (!span) {
      yearMonthSpan.set(ymd.year, { min: ymd.month, max: ymd.month });
    } else {
      span.min = Math.min(span.min, ymd.month);
      span.max = Math.max(span.max, ymd.month);
    }
  }
  if (!sawAny) return null;
  if (cancelled()) return null;

  const fullYears = [...byYear.keys()]
    .filter(y => y < asOfYear)
    .sort((a, b) => a - b);
  const complete = fullYears.filter(y => yearSpanLooksFull(yearMonthSpan.get(y)));
  if (complete.length < 2) return null;

  const yearLeaders: Array<{ year: number; group: TimeStoryGroupId }> = [];
  for (const y of complete) {
    const counts = [...(byYear.get(y) || new Map()).entries()].map(([name, n]) => ({
      name,
      n,
    }));
    const lead = clearLeader(counts, 1);
    if (!lead) return null;
    yearLeaders.push({ year: y, group: lead.name as TimeStoryGroupId });
  }

  const byGroup = new Map<TimeStoryGroupId, number[]>();
  for (const yl of yearLeaders) {
    const list = byGroup.get(yl.group) || [];
    list.push(yl.year);
    byGroup.set(yl.group, list);
  }
  if (byGroup.size !== 2) return null;

  let odd: { year: number; group: TimeStoryGroupId } | null = null;
  let usual: TimeStoryGroupId | null = null;
  for (const [group, years] of byGroup) {
    if (years.length === 1) {
      if (odd) return null;
      odd = { year: years[0], group };
    } else {
      usual = group;
    }
  }
  if (!odd || !usual) return null;

  const gameLabel = game === 'D1' ? 'Destiny 1' : 'Destiny 2';
  return {
    storyId: 'hours-went',
    text: `In ${odd.year}, ${spokenGroup(odd.group)} were your biggest ${gameLabel} activity group. In every other full year, ${spokenGroup(usual)} led.`,
    taps: [{ kind: 'time-story-year', year: odd.year, game }],
  };
}

// ─── 3. Your rhythm ────────────────────────────────────────────────────────

export function buildRhythm(
  sources: TyraStorySources,
  game: 'D1' | 'D2'
): TyraStoryLine | null {
  const tz = sources.timeZone || undefined;
  const asOfYear = sources.asOfYear ?? new Date().getFullYear();
  const acts = (sources.activities || []).filter(
    a => a.game === game && !isSocialRow(a) && a.period && a.seconds > 0
  );
  if (!acts.length) return null;

  /** year → dayYmd → seconds */
  const daySecs = new Map<number, Map<string, number>>();
  for (const a of acts) {
    const ymd = ymdInTimeZone(a.period, tz);
    if (!ymd || ymd.year >= asOfYear) continue;
    const key = `${ymd.year}-${pad2(ymd.month)}-${pad2(ymd.day)}`;
    let m = daySecs.get(ymd.year);
    if (!m) {
      m = new Map();
      daySecs.set(ymd.year, m);
    }
    m.set(key, (m.get(key) || 0) + a.seconds);
  }

  const years = [...daySecs.keys()].sort((a, b) => a - b);
  if (years.length < 3) return null;

  const yearStats = years.map(y => {
    const days = daySecs.get(y)!;
    const weeks = new Set<string>();
    for (const key of days.keys()) {
      const [yy, mm, dd] = key.split('-').map(Number);
      weeks.add(mondayWeekKey({ year: yy, month: mm, day: dd }));
    }
    const activeWeeks = weeks.size;
    // Days per active week
    const daysPerWeek: number[] = [];
    const byWeek = new Map<string, number>();
    for (const key of days.keys()) {
      const [yy, mm, dd] = key.split('-').map(Number);
      const wk = mondayWeekKey({ year: yy, month: mm, day: dd });
      byWeek.set(wk, (byWeek.get(wk) || 0) + 1);
    }
    for (const n of byWeek.values()) daysPerWeek.push(n);
    const dayDurations = [...days.values()];
    return {
      year: y,
      weeks: activeWeeks,
      medianDaysPerWeek: median(daysPerWeek),
      medianDaySeconds: median(dayDurations),
      weekdaySeconds: weekdaySecondsForYear(days),
    };
  });

  // Longest run of full years where weeks/year stay within a small band (±3).
  const run = longestStableWeeksRun(yearStats);
  if (!run || run.length < 3) return null;

  const weekLow = Math.min(...run.map(r => r.weeks));
  const weekHigh = Math.max(...run.map(r => r.weeks));
  const daysLow = Math.min(...run.map(r => Math.round(r.medianDaysPerWeek)));
  const daysHigh = Math.max(...run.map(r => Math.round(r.medianDaysPerWeek)));
  const medDaySecs = median(run.map(r => r.medianDaySeconds));
  const hoursPhrase = aboutHoursPhrase(medDaySecs);
  if (!hoursPhrase) return null;

  const startYear = run[0].year;
  const endYear = run[run.length - 1].year;
  const daysPhrase =
    daysLow === daysHigh ? `${daysLow}` : `${daysLow} to ${daysHigh}`;

  const parts: string[] = [
    `From ${startYear} to ${endYear}, you played ${weekLow} to ${weekHigh} weeks a year, usually ${daysPhrase} days a week, for about ${hoursPhrase} on a day you played.`,
  ];

  const biggest = biggestDayByTimePlayed(run);
  if (biggest) parts.push(biggest);

  return { storyId: 'rhythm', text: parts.join(' ') };
}

function longestStableWeeksRun<
  T extends { year: number; weeks: number }
>(stats: T[]): T[] | null {
  let best: T[] = [];
  for (let i = 0; i < stats.length; i++) {
    for (let j = i + 2; j < stats.length; j++) {
      const slice = stats.slice(i, j + 1);
      const weeks = slice.map(s => s.weeks);
      const lo = Math.min(...weeks);
      const hi = Math.max(...weeks);
      if (hi - lo <= 3 && slice.length > best.length) {
        best = slice;
      }
    }
  }
  return best.length >= 3 ? best : null;
}

function weekdaySecondsForYear(days: Map<string, number>): Map<string, number> {
  const out = new Map<string, number>();
  for (const [key, secs] of days) {
    const [yy, mm, dd] = key.split('-').map(Number);
    const name = weekdayFromYmd({ year: yy, month: mm, day: dd });
    out.set(name, (out.get(name) || 0) + secs);
  }
  return out;
}

function biggestDayByTimePlayed(
  run: Array<{ year: number; weekdaySeconds: Map<string, number> }>
): string | null {
  const leaders: Array<{ year: number; day: string }> = [];
  for (const r of run) {
    const counts = [...r.weekdaySeconds.entries()].map(([name, n]) => ({ name, n }));
    const lead = clearLeader(counts, 1);
    if (!lead) continue;
    leaders.push({ year: r.year, day: lead.name });
  }
  if (leaders.length < 2) return null;

  // Compress into contiguous spans with the same weekday leader.
  const spans: Array<{ day: string; years: number[] }> = [];
  for (const l of leaders) {
    const last = spans[spans.length - 1];
    if (last && last.day === l.day) last.years.push(l.year);
    else spans.push({ day: l.day, years: [l.year] });
  }
  if (spans.length < 2) {
    // Single clear day across the run — still speak it.
    const s = spans[0];
    if (!s) return null;
    return `By time played, ${s.day} was your biggest day from ${formatYearSpan(s.years)}.`;
  }
  // Prefer a change narrative when there are two clear spans.
  if (spans.length === 2) {
    const [a, b] = spans;
    return `By time played, ${a.day} was your biggest day from ${formatYearSpan(a.years)}, and ${b.day} from ${formatYearSpan(b.years)}.`;
  }
  // More than two shifts — stay silent on weekday sentences.
  return null;
}

// ─── 4. Raid time with regulars ────────────────────────────────────────────

export function buildRaidRegulars(sources: TyraStorySources): TyraStoryLine | null {
  const tz = sources.timeZone || undefined;
  const asOfYear = sources.asOfYear ?? new Date().getFullYear();
  const partners = normalizePartners(sources.partners)
    .slice()
    .sort((a, b) => b.activitiesTogether - a.activitiesTogether || a.displayName.localeCompare(b.displayName));
  const top4 = partners.slice(0, 4).map(p => p.displayName);
  if (top4.length < 4) return null;
  const top4Set = new Set(top4.map(n => n.toLowerCase()));

  const raids = (sources.activities || []).filter(
    a => a.game === 'D2' && !isSocialRow(a) && isRaidActivity(a) && a.instanceId
  );
  if (!raids.length) return null;

  const rosterByIid = rosterMap(sources.d2Rosters);
  /** year → { shared, withTop4 } */
  const byYear = new Map<number, { shared: number; withTop4: number }>();

  for (const a of raids) {
    const roster =
      rosterByIid.get(`D2|${a.instanceId}`) || rosterByIid.get(a.instanceId);
    if (!roster || !rosterIsShared(roster)) continue; // unknown / solo / missing — not shared
    const ymd = ymdInTimeZone(roster.period || a.period, tz);
    if (!ymd || ymd.year >= asOfYear) continue;
    const secs =
      Number(roster.durationSeconds) > 0 ? Number(roster.durationSeconds) : a.seconds;
    if (!(secs > 0)) continue;
    let row = byYear.get(ymd.year);
    if (!row) {
      row = { shared: 0, withTop4: 0 };
      byYear.set(ymd.year, row);
    }
    row.shared += secs;
    const withReg = roster.partnerNames.some(n => top4Set.has(String(n).toLowerCase()));
    if (withReg) row.withTop4 += secs;
  }

  const years = [...byYear.keys()].sort((a, b) => a - b);
  // Find earliest year such that every full year from then on is ≥90% for ≥3 years.
  let start: number | null = null;
  for (let i = 0; i < years.length; i++) {
    const slice = years.slice(i).filter(y => y < asOfYear);
    if (slice.length < 3) continue;
    const shares = slice.map(y => {
      const row = byYear.get(y)!;
      return row.shared > 0 ? (100 * row.withTop4) / row.shared : 0;
    });
    if (shares.every(s => s >= 90)) {
      start = slice[0];
      const low = Math.floor(Math.min(...shares));
      const high = Math.floor(Math.max(...shares));
      const names = formatNameList(top4);
      return {
        storyId: 'raid-regulars',
        text: `From ${start} on, between ${low}% and ${high}% of your shared raid time was with ${names}.`,
        taps: partnerTaps(top4),
      };
    }
  }
  return null;
}

// ─── 5. Solo time in a raid ────────────────────────────────────────────────

export function buildSoloRaid(sources: TyraStorySources): TyraStoryLine | null {
  const raids = (sources.activities || []).filter(
    a => a.game === 'D2' && !isSocialRow(a) && isRaidActivity(a) && a.instanceId
  );
  if (!raids.length) return null;
  const rosterByIid = rosterMap(sources.d2Rosters);

  type Acc = { name: string; seconds: number; sessions: number; skippedCap: boolean };
  const byRaid = new Map<string, Acc>();

  for (const a of raids) {
    const roster =
      rosterByIid.get(`D2|${a.instanceId}`) || rosterByIid.get(a.instanceId);
    // Solo = explicit solo state only. "with" + empty names is not solo.
    let isSolo = false;
    if (roster) {
      isSolo = rosterIsSolo(roster);
    } else if (a.soloStatus === 'solo') {
      isSolo = true;
    } else {
      continue; // unknown / with / missing — do not guess
    }
    if (!isSolo) continue;

    const name = (a.activityName || '').trim() || raidFamilyName(a);
    if (!name) continue;

    let dur =
      roster && Number(roster.durationSeconds) > 0
        ? Number(roster.durationSeconds)
        : a.seconds;
    let skippedCap = false;
    if (dur === TYRA_STORY_DURATION_CAP_SECONDS) {
      // Prefer the site's shown length when different; else leave hours out.
      if (a.seconds > 0 && a.seconds !== TYRA_STORY_DURATION_CAP_SECONDS) {
        dur = a.seconds;
      } else {
        skippedCap = true;
        dur = 0;
      }
    }
    let acc = byRaid.get(name);
    if (!acc) {
      acc = { name, seconds: 0, sessions: 0, skippedCap: false };
      byRaid.set(name, acc);
    }
    acc.sessions += 1;
    if (skippedCap) acc.skippedCap = true;
    else acc.seconds += dur;
  }

  const list = [...byRaid.values()].filter(a => a.sessions > 0);
  if (!list.length) return null;
  list.sort((a, b) => b.seconds - a.seconds || b.sessions - a.sessions);
  const top = list[0];
  if (top.sessions < 1) return null;
  if (top.skippedCap && !(top.seconds > 0)) return null; // hours unknown
  if (!(top.seconds > 0)) return null;

  const hours = Math.round((top.seconds / 3600) * 10) / 10;
  const hoursLabel = Number.isInteger(hours) ? String(hours) : hours.toFixed(1);
  return {
    storyId: 'solo-raid',
    text: `You spent ${hoursLabel} hours solo in ${top.name} across ${top.sessions} sessions.`,
    taps: [{ kind: 'firsts-activity', name: top.name, game: 'D2' }],
  };
}

// ─── shared helpers ────────────────────────────────────────────────────────

export function isRaidActivity(a: TyraStoryActivity): boolean {
  const ref = a.referenceId != null ? String(a.referenceId) : '';
  if (ref && SHATTERED_THRONE_HASHES.has(ref)) return false;
  const group = activityGroup(a);
  return group === 'raids';
}

export function activityGroup(a: TyraStoryActivity): TimeStoryGroupId {
  const ref = a.referenceId != null ? String(a.referenceId) : '';
  if (ref && SHATTERED_THRONE_HASHES.has(ref)) return 'dungeons';
  return timeStoryGroupFromSection(a.sectionKey || '', Number(a.mode) || 0);
}

function isSocialRow(a: TyraStoryActivity): boolean {
  return isSocialActivity(a.mode, null, a.referenceId);
}

function weekSet(acts: TyraStoryActivity[], tz?: string): Set<string> {
  const out = new Set<string>();
  for (const a of acts) {
    const ymd = ymdInTimeZone(a.period, tz);
    if (!ymd) continue;
    out.add(mondayWeekKey(ymd));
  }
  return out;
}

/** Monday-start week id for a calendar ymd (viewer zone already applied). */
export function mondayWeekKey(ymd: {
  year: number;
  month: number;
  day: number;
}): string {
  const d = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day, 12));
  const dow = d.getUTCDay(); // 0 = Sunday
  const offset = dow === 0 ? -6 : 1 - dow;
  d.setUTCDate(d.getUTCDate() + offset);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function weekdayFromYmd(ymd: {
  year: number;
  month: number;
  day: number;
}): string {
  const d = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day, 12));
  return WEEKDAY_NAMES[d.getUTCDay()];
}

/**
 * Strict ranking leader (ahead of runner-up, above floor). No 1.25× dominance gate.
 * Used for "raided with most" and per-year raid-night weekday.
 */
export function topStrict(
  counts: Array<{ name: string; n: number }>,
  floor: number
): { name: string; n: number } | null {
  const sorted = counts
    .filter(c => c.n > 0)
    .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
  if (!sorted.length) return null;
  const lead = sorted[0];
  if (lead.n < floor) return null;
  const runner = sorted[1];
  if (!runner) return lead;
  if (lead.n === runner.n) return null;
  return lead;
}

/** Pattern clarity: leader must be ≥ LEADER_RATIO × runner-up (hours / rhythm). */
function clearLeader(
  counts: Array<{ name: string; n: number }>,
  floor: number
): { name: string; n: number } | null {
  const lead = topStrict(counts, floor);
  if (!lead) return null;
  const sorted = counts
    .filter(c => c.n > 0)
    .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
  const runner = sorted[1];
  if (!runner) return lead;
  if (lead.n / runner.n < TYRA_STORY_LEADER_RATIO) return null;
  return lead;
}

function countPartnersInInstances(
  instanceIds: string[],
  rosterByIid: Map<string, TyraStoryGameRoster>
): Array<{ name: string; n: number }> {
  const counts = new Map<string, number>();
  const seen = new Set<string>();
  for (const iid of instanceIds) {
    if (seen.has(iid)) continue;
    seen.add(iid);
    const r = rosterByIid.get(iid);
    if (!r) continue;
    const names = new Set(r.partnerNames.map(n => String(n).trim()).filter(Boolean));
    for (const name of names) {
      counts.set(name, (counts.get(name) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([name, n]) => ({ name, n }))
    .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
}

function rosterMap(
  rows: TyraStoryGameRoster[] | null | undefined
): Map<string, TyraStoryGameRoster> {
  const m = new Map<string, TyraStoryGameRoster>();
  for (const r of rows || []) {
    if (!r?.instanceId) continue;
    // D2 raid rosters — key as game|instance so D1 ids never collide.
    m.set(`D2|${String(r.instanceId)}`, r);
    // Also accept bare id for older call sites that still pass instance-only lists.
    m.set(String(r.instanceId), r);
  }
  return m;
}

function normalizePartners(
  partners: TyraStoryPartner[] | null | undefined
): TyraStoryPartner[] {
  return (partners || [])
    .map(p => ({
      ...p,
      displayName: String(p.displayName || '')
        .split('#')[0]
        .trim(),
    }))
    .filter(p => !!p.displayName && (p.activitiesTogether || 0) > 0);
}

function spokenGroup(id: TimeStoryGroupId): string {
  switch (id) {
    case 'raids':
      return 'raids';
    case 'dungeons':
      return 'dungeons';
    case 'crucible':
      return 'Crucible';
    case 'trials':
      return 'Trials';
    case 'gambit':
      return 'Gambit';
    case 'strikes-nightfalls':
      return 'strikes and Nightfalls';
    case 'story-patrol-seasonal':
      return 'story, patrol and seasonal activities';
    case 'other':
      return 'other activities';
    default:
      return TIME_STORY_GROUP_LABELS[id] || id;
  }
}

function formatNameList(names: string[]): string {
  const cleaned = names.map(n => n.trim()).filter(Boolean);
  if (cleaned.length === 0) return '';
  if (cleaned.length === 1) return cleaned[0];
  if (cleaned.length === 2) return `${cleaned[0]} and ${cleaned[1]}`;
  return `${cleaned.slice(0, -1).join(', ')} and ${cleaned[cleaned.length - 1]}`;
}

function formatYearSpan(years: number[]): string {
  const u = [...new Set(years)].sort((a, b) => a - b);
  if (u.length === 1) return String(u[0]);
  if (u.length === 2) return `${u[0]} and ${u[1]}`;
  // Contiguous?
  let contig = true;
  for (let i = 1; i < u.length; i++) {
    if (u[i] !== u[i - 1] + 1) contig = false;
  }
  if (contig) return `${u[0]} to ${u[u.length - 1]}`;
  return formatNameList(u.map(String));
}

function formatLongDate(iso: string, tz?: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    const ymd = String(iso).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
    return formatLongDate(ymd + 'T12:00:00', tz);
  }
  try {
    return d.toLocaleDateString('en-US', {
      timeZone: tz,
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return d.toLocaleDateString('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    });
  }
}

function aboutHoursPhrase(seconds: number): string | null {
  if (!(seconds > 0)) return null;
  const hours = seconds / 3600;
  if (hours < 0.75) return 'an hour';
  if (hours < 1.25) return 'an hour';
  if (hours < 1.75) return 'an hour and a half';
  if (hours < 2.25) return 'two hours';
  if (hours < 2.75) return 'two and a half hours';
  if (hours < 3.25) return 'three hours';
  const rounded = Math.round(hours);
  const words: Record<number, string> = {
    4: 'four hours',
    5: 'five hours',
    6: 'six hours',
  };
  return words[rounded] || `${rounded} hours`;
}

function median(nums: number[]): number {
  if (!nums.length) return 0;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function raidFamilyName(a: TyraStoryActivity): string {
  const raw = (a.activityName || '').trim();
  if (!raw) return '';
  const colon = raw.indexOf(':');
  return colon > 0 ? raw.slice(0, colon).trim() : raw;
}

/** One tap per partner so the notes panel can cycle through them. */
function partnerTaps(names: string[]): TyraInsightTap[] {
  const cleaned = [...new Set(names.map(n => n.trim()).filter(Boolean))];
  return cleaned.map(name => ({ kind: 'played-with' as const, names: [name] }));
}
