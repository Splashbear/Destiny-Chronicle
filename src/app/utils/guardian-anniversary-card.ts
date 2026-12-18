import { isDurationCappedSeconds } from './activity-duration-seconds';
import { formatSecondsToHoursMinutes } from './format-duration';
import type { TimeStoryEraItem } from './time-story-eras';
import type { TyraDayRollup } from './tyra-day-rollup';

export interface GuardianAnniversaryFirstDayInput {
  game: 'D1' | 'D2';
  period?: string | null;
  activityName?: string | null;
}

export interface GuardianAnniversaryFirstInput {
  game?: 'D1' | 'D2' | string;
  type?: string;
  name?: string;
  completionDate?: string | null;
  period?: string | null;
}

export interface GuardianAnniversaryPartnerInput {
  displayName?: string | null;
  activitiesTogether?: number;
  timeTogetherSeconds?: number;
}

export interface GuardianAnniversaryCardInput {
  title: string;
  games: ReadonlyArray<'D1' | 'D2'>;
  firstDays?: ReadonlyArray<GuardianAnniversaryFirstDayInput | null | undefined>;
  totalActivities?: number | null;
  timeInActivitiesSeconds?: number | null;
  timeInActivitiesAtLeast?: boolean;
  /** Optional individual durations (e.g. from already-loaded rows) to detect 32,767 s caps. */
  activityDurationsSeconds?: ReadonlyArray<number>;
  guardianFirsts?: ReadonlyArray<GuardianAnniversaryFirstInput>;
  /** Override count when caller already has a deduplicated total across games. */
  guardianFirstsCount?: number;
  dayRollup?: TyraDayRollup | null;
  eras?: ReadonlyArray<TimeStoryEraItem> | null;
  partners?: ReadonlyArray<GuardianAnniversaryPartnerInput> | null;
  timeZone?: string;
}

export interface GuardianAnniversaryFirstDay {
  game: 'D1' | 'D2';
  dateIso: string;
  dateLabel: string;
  activityName: string;
}

export interface GuardianAnniversaryEarliestFirst {
  game: 'D1' | 'D2';
  name: string;
  type: 'raid' | 'dungeon';
  dateIso: string;
  dateLabel: string;
}

export interface GuardianAnniversaryBiggestDay {
  ymd: string;
  dateLabel: string;
  seconds: number;
  durationLabel: string;
  game: 'D1' | 'D2' | 'both';
}

export interface GuardianAnniversaryTopEra {
  game: 'D1' | 'D2';
  eraName: string;
  activityName: string;
  hoursLabel: string;
  label: string;
  atLeast?: boolean;
}

export interface GuardianAnniversaryTopPartner {
  displayName: string;
  activitiesTogether: number;
  timeTogetherLabel: string | null;
}

export interface GuardianAnniversaryCard {
  title: string;
  games: Array<'D1' | 'D2'>;
  firstDays: GuardianAnniversaryFirstDay[];
  totalActivities: number | null;
  timeInActivitiesSeconds: number | null;
  timeInActivitiesAtLeast: boolean;
  timeInActivitiesLabel: string | null;
  guardianFirstsCount: number;
  earliestRaidDungeonFirst: GuardianAnniversaryEarliestFirst | null;
  biggestDay: GuardianAnniversaryBiggestDay | null;
  topEra: GuardianAnniversaryTopEra | null;
  topPartner: GuardianAnniversaryTopPartner | null;
}

function formatDate(date: Date, timeZone?: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      ...(timeZone ? { timeZone } : {}),
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function formatYmd(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return ymd;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0));
  if (Number.isNaN(d.getTime())) return ymd;
  return formatDate(d, 'UTC');
}

function pickBiggestDay(
  rollup: TyraDayRollup | null | undefined,
  gameSet: ReadonlySet<'D1' | 'D2'>
): GuardianAnniversaryBiggestDay | null {
  if (!rollup) return null;
  const combined = new Map<string, { seconds: number; hasD1: boolean; hasD2: boolean }>();
  for (const game of ['D1', 'D2'] as const) {
    if (!gameSet.has(game)) continue;
    const map = rollup[game]?.daySeconds;
    if (!map) continue;
    for (const [ymd, raw] of Object.entries(map)) {
      const secs = Number(raw);
      if (!Number.isFinite(secs) || secs <= 0) continue;
      const cur = combined.get(ymd) || { seconds: 0, hasD1: false, hasD2: false };
      cur.seconds += secs;
      if (game === 'D1') cur.hasD1 = true;
      else cur.hasD2 = true;
      combined.set(ymd, cur);
    }
  }
  let bestYmd = '';
  let best: { seconds: number; hasD1: boolean; hasD2: boolean } | null = null;
  for (const [ymd, entry] of combined.entries()) {
    if (
      !best ||
      entry.seconds > best.seconds ||
      (entry.seconds === best.seconds && ymd < bestYmd)
    ) {
      bestYmd = ymd;
      best = entry;
    }
  }
  if (!best || !bestYmd) return null;
  return {
    ymd: bestYmd,
    dateLabel: formatYmd(bestYmd),
    seconds: best.seconds,
    durationLabel: formatSecondsToHoursMinutes(best.seconds),
    game: best.hasD1 && best.hasD2 ? 'both' : best.hasD1 ? 'D1' : 'D2',
  };
}

function pickTopEra(
  eras: ReadonlyArray<TimeStoryEraItem> | null | undefined,
  gameSet: ReadonlySet<'D1' | 'D2'>
): GuardianAnniversaryTopEra | null {
  if (!eras?.length) return null;
  let best: TimeStoryEraItem | null = null;
  for (const era of eras) {
    if (!gameSet.has(era.game)) continue;
    if (!Number.isFinite(era.seconds) || era.seconds <= 0) continue;
    if (
      !best ||
      era.seconds > best.seconds ||
      (era.seconds === best.seconds && era.eraName.localeCompare(best.eraName) < 0)
    ) {
      best = era;
    }
  }
  if (!best) return null;
  return {
    game: best.game,
    eraName: best.eraName,
    activityName: best.activityName,
    hoursLabel: best.hoursLabel,
    label: best.label,
    ...(best.atLeast ? { atLeast: true } : {}),
  };
}

function pickTopPartner(
  partners: ReadonlyArray<GuardianAnniversaryPartnerInput> | null | undefined
): GuardianAnniversaryTopPartner | null {
  if (!partners?.length) return null;
  let best: GuardianAnniversaryPartnerInput | null = null;
  for (const p of partners) {
    const name = String(p.displayName || '').trim();
    const games = Number(p.activitiesTogether) || 0;
    if (!name || games <= 0) continue;
    const secs = Number(p.timeTogetherSeconds) || 0;
    const bestGames = Number(best?.activitiesTogether) || 0;
    const bestSecs = Number(best?.timeTogetherSeconds) || 0;
    if (
      !best ||
      games > bestGames ||
      (games === bestGames && secs > bestSecs) ||
      (games === bestGames && secs === bestSecs && name.localeCompare(String(best.displayName || '')) < 0)
    ) {
      best = p;
    }
  }
  if (!best) return null;
  const secs = Number(best.timeTogetherSeconds);
  return {
    displayName: String(best.displayName).trim(),
    activitiesTogether: Number(best.activitiesTogether) || 0,
    timeTogetherLabel: Number.isFinite(secs) && secs > 0 ? formatSecondsToHoursMinutes(secs) : null,
  };
}

function pickEarliestRaidDungeonFirst(
  firsts: ReadonlyArray<GuardianAnniversaryFirstInput> | undefined,
  gameSet: ReadonlySet<'D1' | 'D2'>,
  timeZone?: string
): GuardianAnniversaryEarliestFirst | null {
  if (!firsts?.length) return null;
  let best: { item: GuardianAnniversaryEarliestFirst; ts: number } | null = null;
  for (const f of firsts) {
    const type = f.type === 'raid' ? 'raid' : f.type === 'dungeon' ? 'dungeon' : null;
    if (!type) continue;
    const game = f.game === 'D1' ? 'D1' : f.game === 'D2' ? 'D2' : null;
    if (!game || !gameSet.has(game)) continue;
    const rawDate = f.completionDate || f.period;
    if (!rawDate) continue;
    const d = new Date(rawDate);
    if (Number.isNaN(d.getTime())) continue;
    const name = String(f.name || '').trim();
    if (!name) continue;
    const ts = d.getTime();
    if (!best || ts < best.ts || (ts === best.ts && name.localeCompare(best.item.name) < 0)) {
      best = {
        ts,
        item: {
          game,
          name,
          type,
          dateIso: d.toISOString(),
          dateLabel: formatDate(d, timeZone),
        },
      };
    }
  }
  return best ? best.item : null;
}

/**
 * Pure builder for the Guardian Anniversary Card.
 * Reads strictly from already-loaded client data — zero network calls, zero invented values.
 */
export function buildGuardianAnniversaryCard(
  input: GuardianAnniversaryCardInput
): GuardianAnniversaryCard | null {
  const games: Array<'D1' | 'D2'> = [];
  const gameSet = new Set<'D1' | 'D2'>();
  for (const g of ['D1', 'D2'] as const) {
    if (input.games.includes(g)) {
      games.push(g);
      gameSet.add(g);
    }
  }
  if (!games.length) return null;

  const firstDayByGame = new Map<'D1' | 'D2', { entry: GuardianAnniversaryFirstDay; ts: number }>();
  for (const raw of input.firstDays || []) {
    if (!raw || !gameSet.has(raw.game) || !raw.period) continue;
    const d = new Date(raw.period);
    if (Number.isNaN(d.getTime())) continue;
    const ts = d.getTime();
    const prev = firstDayByGame.get(raw.game);
    if (!prev || ts < prev.ts) {
      firstDayByGame.set(raw.game, {
        ts,
        entry: {
          game: raw.game,
          dateIso: d.toISOString(),
          dateLabel: formatDate(d, input.timeZone),
          activityName: String(raw.activityName || '').trim() || 'Activity',
        },
      });
    }
  }
  const firstDays = games
    .map(g => firstDayByGame.get(g)?.entry)
    .filter((e): e is GuardianAnniversaryFirstDay => e != null);

  const totalActivities =
    typeof input.totalActivities === 'number' && Number.isFinite(input.totalActivities) && input.totalActivities >= 0
      ? Math.round(input.totalActivities)
      : null;

  const timeInActivitiesSeconds =
    typeof input.timeInActivitiesSeconds === 'number' &&
    Number.isFinite(input.timeInActivitiesSeconds) &&
    input.timeInActivitiesSeconds >= 0
      ? Math.round(input.timeInActivitiesSeconds)
      : null;

  const hasCappedDuration = (input.activityDurationsSeconds || []).some(s => isDurationCappedSeconds(s));
  const timeInActivitiesAtLeast = Boolean(input.timeInActivitiesAtLeast || hasCappedDuration);
  const timeInActivitiesLabel =
    timeInActivitiesSeconds != null
      ? formatSecondsToHoursMinutes(timeInActivitiesSeconds, { atLeast: timeInActivitiesAtLeast })
      : null;

  const guardianFirstsCount =
    typeof input.guardianFirstsCount === 'number' && Number.isFinite(input.guardianFirstsCount)
      ? Math.max(0, Math.round(input.guardianFirstsCount))
      : (input.guardianFirsts || []).filter(f => f.game === 'D1' || f.game === 'D2' ? gameSet.has(f.game) : true).length;

  const earliestRaidDungeonFirst = pickEarliestRaidDungeonFirst(input.guardianFirsts, gameSet, input.timeZone);
  const biggestDay = pickBiggestDay(input.dayRollup, gameSet);
  const topEra = pickTopEra(input.eras, gameSet);
  const topPartner = pickTopPartner(input.partners);

  if (
    !firstDays.length &&
    totalActivities == null &&
    timeInActivitiesSeconds == null &&
    guardianFirstsCount === 0 &&
    !biggestDay &&
    !topEra &&
    !topPartner
  ) {
    return null;
  }

  return {
    title: String(input.title || '').trim() || 'Guardian',
    games,
    firstDays,
    totalActivities,
    timeInActivitiesSeconds,
    timeInActivitiesAtLeast,
    timeInActivitiesLabel,
    guardianFirstsCount,
    earliestRaidDungeonFirst,
    biggestDay,
    topEra,
    topPartner,
  };
}
