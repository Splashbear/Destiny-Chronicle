import type { FireteamPartnerRow } from '../services/fireteam-stats.service';
import { formatSecondsToHoursMinutes } from './format-duration';

export interface SharedChronicleCardInput {
  playerLabel: string;
  partner: FireteamPartnerRow;
  game: 'D1' | 'D2';
  rank?: number;
  accountLabelsById?: Record<string, string>;
  /** Optional loaded partner rows from the opposite game (D1 when viewing D2, and vice versa). */
  otherGamePartners?: ReadonlyArray<FireteamPartnerRow> | null;
  /** Optional Bungie-verified linked membership IDs (e.g. from GetLinkedProfiles). */
  linkedMembershipIds?: ReadonlyArray<string | number> | ReadonlySet<string> | null;
  /** Optional IANA timezone for deterministic date formatting (defaults to runtime locale). */
  timeZone?: string;
}

export interface SharedChronicleDatePoint {
  iso: string;
  label: string;
  hasInstanceId: boolean;
}

export interface SharedChroniclePerAccountRow {
  id: string;
  label: string;
  activitiesTogether: number;
  timeTogetherSeconds: number;
  timeTogether: string;
}

export interface SharedChronicleGameSummary {
  game: 'D1' | 'D2';
  gameLabel: 'Destiny 1' | 'Destiny 2';
  activitiesTogether: number;
  timeTogetherSeconds: number;
  timeTogether: string;
  firstPlayedTogether: SharedChronicleDatePoint | null;
  lastPlayedTogether: SharedChronicleDatePoint | null;
  matchedNames: string[];
}

export interface SharedChronicleCombinedSummary {
  totalActivities: number;
  totalTimeSeconds: number;
  totalTime: string;
  earliestDate: SharedChronicleDatePoint | null;
  earliestGame: 'Destiny 1' | 'Destiny 2' | null;
  latestDate: SharedChronicleDatePoint | null;
  spanLabel: string | null;
}

export interface SharedChronicleCrossGameSummary {
  d1: SharedChronicleGameSummary;
  d2: SharedChronicleGameSummary;
  combined: SharedChronicleCombinedSummary;
}

export interface MatchedOtherGamePartners {
  rows: FireteamPartnerRow[];
  activitiesTogether: number;
  timeTogetherSeconds: number;
  firstPlayedTogether?: string;
  lastPlayedTogether?: string;
  matchedNames: string[];
}

export interface SharedChronicleCard {
  game: 'D1' | 'D2';
  gameLabel: 'Destiny 1' | 'Destiny 2';
  playerLabel: string;
  partnerName: string;
  activitiesTogether: number;
  timeTogetherSeconds: number;
  timeTogether: string;
  firstPlayedTogether: SharedChronicleDatePoint | null;
  lastPlayedTogether: SharedChronicleDatePoint | null;
  spanLabel: string | null;
  rank: number | null;
  rankLabel: string | null;
  perAccountRows: SharedChroniclePerAccountRow[];
  /** Present only when at least one verified membershipId match exists in the other game. */
  crossGameSummary?: SharedChronicleCrossGameSummary;
}

function parseVerifiedDate(raw?: string | null): Date | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const d = new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d;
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

function formatSpanLabel(first: Date, last: Date): string | null {
  const diffMs = last.getTime() - first.getTime();
  if (!Number.isFinite(diffMs) || diffMs < 0) return null;

  const sameUtcDay =
    first.getUTCFullYear() === last.getUTCFullYear() &&
    first.getUTCMonth() === last.getUTCMonth() &&
    first.getUTCDate() === last.getUTCDate();
  if (sameUtcDay) return 'Same day';

  let years = last.getUTCFullYear() - first.getUTCFullYear();
  let months = last.getUTCMonth() - first.getUTCMonth();
  let days = last.getUTCDate() - first.getUTCDate();

  if (days < 0) {
    months -= 1;
    const prevMonthLastDay = new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), 0)).getUTCDate();
    days += prevMonthLastDay;
  }
  if (months < 0) {
    years -= 1;
    months += 12;
  }

  if (years >= 1) {
    const y = `${years} ${years === 1 ? 'year' : 'years'}`;
    if (months >= 1) {
      return `${y}, ${months} ${months === 1 ? 'month' : 'months'}`;
    }
    return y;
  }
  if (months >= 1) {
    return `${months} ${months === 1 ? 'month' : 'months'}`;
  }
  const totalDays = Math.max(1, Math.round(diffMs / 86_400_000));
  return `${totalDays} ${totalDays === 1 ? 'day' : 'days'}`;
}

/**
 * Extract unique membership IDs from a Bungie `GetLinkedProfiles` response
 * (`Response.profiles` + `Response.profilesWithErrors[].infoCard`).
 */
export function extractLinkedMembershipIds(response: unknown): string[] {
  const res = (response as {
    Response?: {
      profiles?: Array<{ membershipId?: string | number | null } | null>;
      profilesWithErrors?: Array<{ infoCard?: { membershipId?: string | number | null } | null } | null>;
    };
  } | null)?.Response;
  if (!res) return [];
  const ids = new Set<string>();
  for (const p of res.profiles || []) {
    const id = p?.membershipId != null ? String(p.membershipId).trim() : '';
    if (id) ids.add(id);
  }
  for (const e of res.profilesWithErrors || []) {
    const id = e?.infoCard?.membershipId != null ? String(e.infoCard.membershipId).trim() : '';
    if (id) ids.add(id);
  }
  return [...ids];
}

/**
 * Find partner row(s) in the other game by **strict verified membershipId ONLY**.
 * Never matches or merges by display name.
 * Can return 0 (`null`), 1, or multiple rows (e.g. a friend's D1 Xbox + D1 PS4 rows
 * both linked via Bungie `GetLinkedProfiles`).
 */
export function findMatchedOtherGamePartners(
  primaryPartner: FireteamPartnerRow,
  otherGamePartners: ReadonlyArray<FireteamPartnerRow> | null | undefined,
  linkedMembershipIds?: ReadonlyArray<string | number> | ReadonlySet<string> | null
): MatchedOtherGamePartners | null {
  if (!otherGamePartners?.length) return null;
  const allowed = new Set<string>();
  const primaryId = primaryPartner?.membershipId != null ? String(primaryPartner.membershipId).trim() : '';
  if (primaryId) allowed.add(primaryId);
  if (linkedMembershipIds) {
    for (const raw of linkedMembershipIds) {
      const id = raw != null ? String(raw).trim() : '';
      if (id) allowed.add(id);
    }
  }
  if (!allowed.size) return null;

  const seenIds = new Set<string>();
  const rows: FireteamPartnerRow[] = [];
  for (const candidate of otherGamePartners) {
    const cid = candidate?.membershipId != null ? String(candidate.membershipId).trim() : '';
    if (!cid || !allowed.has(cid) || seenIds.has(cid)) continue;
    seenIds.add(cid);
    rows.push(candidate);
  }
  if (!rows.length) return null;

  let activitiesTogether = 0;
  let timeTogetherSeconds = 0;
  let earliest: Date | null = null;
  let latest: Date | null = null;
  const nameSet = new Set<string>();

  for (const r of rows) {
    activitiesTogether += Math.max(0, Math.round(Number(r.activitiesTogether) || 0));
    timeTogetherSeconds += Math.max(0, Math.round(Number(r.timeTogetherSeconds) || 0));
    const f = parseVerifiedDate(r.firstPlayedTogether);
    const l = parseVerifiedDate(r.lastPlayedTogether);
    if (f && (!earliest || f.getTime() < earliest.getTime())) earliest = f;
    if (l && (!latest || l.getTime() > latest.getTime())) latest = l;
    const name = String(r.displayName || '').trim();
    if (name) nameSet.add(name);
  }

  return {
    rows,
    activitiesTogether,
    timeTogetherSeconds,
    firstPlayedTogether: earliest ? earliest.toISOString() : undefined,
    lastPlayedTogether: latest ? latest.toISOString() : undefined,
    matchedNames: [...nameSet],
  };
}

function buildGameSummary(
  game: 'D1' | 'D2',
  activitiesTogether: number,
  timeTogetherSeconds: number,
  firstDate: Date | null,
  lastDate: Date | null,
  firstHasInstance: boolean,
  lastHasInstance: boolean,
  matchedNames: string[],
  timeZone?: string
): SharedChronicleGameSummary {
  return {
    game,
    gameLabel: game === 'D1' ? 'Destiny 1' : 'Destiny 2',
    activitiesTogether,
    timeTogetherSeconds,
    timeTogether: formatSecondsToHoursMinutes(timeTogetherSeconds),
    firstPlayedTogether: firstDate
      ? { iso: firstDate.toISOString(), label: formatDate(firstDate, timeZone), hasInstanceId: firstHasInstance }
      : null,
    lastPlayedTogether: lastDate
      ? { iso: lastDate.toISOString(), label: formatDate(lastDate, timeZone), hasInstanceId: lastHasInstance }
      : null,
    matchedNames,
  };
}

/**
 * Overall 1-based rank of a partner by `activitiesTogether` descending
 * (tie-broken by `timeTogetherSeconds` desc, then `displayName` asc).
 * Independent of the active table sort or filter so rank never misleads.
 */
export function computeOverallPartnerRank(
  partners: ReadonlyArray<FireteamPartnerRow> | null | undefined,
  membershipId: string | null | undefined
): number | undefined {
  if (!partners?.length || !membershipId) return undefined;
  const target = String(membershipId);
  const ranked = [...partners].sort((a, b) => {
    const gamesDiff = (Number(b.activitiesTogether) || 0) - (Number(a.activitiesTogether) || 0);
    if (gamesDiff !== 0) return gamesDiff;
    const timeDiff = (Number(b.timeTogetherSeconds) || 0) - (Number(a.timeTogetherSeconds) || 0);
    if (timeDiff !== 0) return timeDiff;
    return String(a.displayName || '').localeCompare(String(b.displayName || ''));
  });
  const idx = ranked.findIndex(p => String(p.membershipId) === target);
  return idx >= 0 ? idx + 1 : undefined;
}

/**
 * Pure builder for the Played With Shared Chronicle card.
 * Keeps D1 and D2 strictly separate, reads strictly from the provided partner row
 * (plus verified-ID matches in `otherGamePartners` when supplied), and never invents dates.
 */
export function buildSharedChronicleCard(input: SharedChronicleCardInput): SharedChronicleCard {
  const { partner, game, accountLabelsById, timeZone } = input;
  const gameLabel: 'Destiny 1' | 'Destiny 2' = game === 'D1' ? 'Destiny 1' : 'Destiny 2';
  const playerLabel = String(input.playerLabel || '').trim() || 'Guardian';
  const partnerName = String(partner.displayName || '').trim() || 'Unknown Guardian';

  const activitiesTogether = Math.max(0, Math.round(Number(partner.activitiesTogether) || 0));
  const timeTogetherSeconds = Math.max(0, Math.round(Number(partner.timeTogetherSeconds) || 0));
  const timeTogether = formatSecondsToHoursMinutes(timeTogetherSeconds);

  const firstDate = parseVerifiedDate(partner.firstPlayedTogether);
  const lastDate = parseVerifiedDate(partner.lastPlayedTogether);
  const firstHasInstance = Boolean(partner.firstInstanceId && String(partner.firstInstanceId).trim());
  const lastHasInstance = Boolean(partner.lastInstanceId && String(partner.lastInstanceId).trim());

  const firstPlayedTogether: SharedChronicleDatePoint | null = firstDate
    ? {
        iso: firstDate.toISOString(),
        label: formatDate(firstDate, timeZone),
        hasInstanceId: firstHasInstance,
      }
    : null;

  const lastPlayedTogether: SharedChronicleDatePoint | null = lastDate
    ? {
        iso: lastDate.toISOString(),
        label: formatDate(lastDate, timeZone),
        hasInstanceId: lastHasInstance,
      }
    : null;

  const spanLabel = firstDate && lastDate ? formatSpanLabel(firstDate, lastDate) : null;

  const rank =
    typeof input.rank === 'number' && Number.isFinite(input.rank) && input.rank >= 1
      ? Math.floor(input.rank)
      : null;
  const rankLabel = rank != null ? `#${rank} partner` : null;

  const activeAccounts = Array.isArray(partner.perAccount)
    ? partner.perAccount.filter(a => (Number(a?.activitiesTogether) || 0) > 0)
    : [];

  const perAccountRows: SharedChroniclePerAccountRow[] =
    activeAccounts.length > 1
      ? activeAccounts
          .map(a => {
            const id = String(a.id);
            const secs = Math.max(0, Math.round(Number(a.timeTogetherSeconds) || 0));
            return {
              id,
              label: (accountLabelsById && accountLabelsById[id]) || id,
              activitiesTogether: Math.max(0, Math.round(Number(a.activitiesTogether) || 0)),
              timeTogetherSeconds: secs,
              timeTogether: formatSecondsToHoursMinutes(secs),
            };
          })
          .sort((a, b) => {
            if (b.activitiesTogether !== a.activitiesTogether) {
              return b.activitiesTogether - a.activitiesTogether;
            }
            if (b.timeTogetherSeconds !== a.timeTogetherSeconds) {
              return b.timeTogetherSeconds - a.timeTogetherSeconds;
            }
            return a.label.localeCompare(b.label);
          })
      : [];

  const matched = findMatchedOtherGamePartners(
    partner,
    input.otherGamePartners,
    input.linkedMembershipIds
  );
  let crossGameSummary: SharedChronicleCrossGameSummary | undefined;
  if (matched) {
    const otherGame: 'D1' | 'D2' = game === 'D1' ? 'D2' : 'D1';
    const otherFirst = parseVerifiedDate(matched.firstPlayedTogether);
    const otherLast = parseVerifiedDate(matched.lastPlayedTogether);
    const otherFirstHasInstance = matched.rows.some(r => Boolean(r.firstInstanceId && String(r.firstInstanceId).trim()));
    const otherLastHasInstance = matched.rows.some(r => Boolean(r.lastInstanceId && String(r.lastInstanceId).trim()));

    const primarySummary = buildGameSummary(
      game,
      activitiesTogether,
      timeTogetherSeconds,
      firstDate,
      lastDate,
      firstHasInstance,
      lastHasInstance,
      [partnerName],
      timeZone
    );
    const otherSummary = buildGameSummary(
      otherGame,
      matched.activitiesTogether,
      matched.timeTogetherSeconds,
      otherFirst,
      otherLast,
      otherFirstHasInstance,
      otherLastHasInstance,
      matched.matchedNames,
      timeZone
    );

    const d1 = game === 'D1' ? primarySummary : otherSummary;
    const d2 = game === 'D2' ? primarySummary : otherSummary;
    const d1First = game === 'D1' ? firstDate : otherFirst;
    const d2First = game === 'D2' ? firstDate : otherFirst;
    const d1Last = game === 'D1' ? lastDate : otherLast;
    const d2Last = game === 'D2' ? lastDate : otherLast;

    let earliest: Date | null = null;
    let earliestGame: 'Destiny 1' | 'Destiny 2' | null = null;
    if (d1First && d2First) {
      if (d1First.getTime() <= d2First.getTime()) {
        earliest = d1First;
        earliestGame = 'Destiny 1';
      } else {
        earliest = d2First;
        earliestGame = 'Destiny 2';
      }
    } else if (d1First) {
      earliest = d1First;
      earliestGame = 'Destiny 1';
    } else if (d2First) {
      earliest = d2First;
      earliestGame = 'Destiny 2';
    }

    let latest: Date | null = null;
    if (d1Last && d2Last) {
      latest = d1Last.getTime() >= d2Last.getTime() ? d1Last : d2Last;
    } else {
      latest = d1Last || d2Last;
    }

    const totalActivities = d1.activitiesTogether + d2.activitiesTogether;
    const totalTimeSeconds = d1.timeTogetherSeconds + d2.timeTogetherSeconds;

    crossGameSummary = {
      d1,
      d2,
      combined: {
        totalActivities,
        totalTimeSeconds,
        totalTime: formatSecondsToHoursMinutes(totalTimeSeconds),
        earliestDate: earliest
          ? { iso: earliest.toISOString(), label: formatDate(earliest, timeZone), hasInstanceId: false }
          : null,
        earliestGame,
        latestDate: latest
          ? { iso: latest.toISOString(), label: formatDate(latest, timeZone), hasInstanceId: false }
          : null,
        spanLabel: earliest && latest ? formatSpanLabel(earliest, latest) : null,
      },
    };
  }

  return {
    game,
    gameLabel,
    playerLabel,
    partnerName,
    activitiesTogether,
    timeTogetherSeconds,
    timeTogether,
    firstPlayedTogether,
    lastPlayedTogether,
    spanLabel,
    rank,
    rankLabel,
    perAccountRows,
    ...(crossGameSummary ? { crossGameSummary } : {}),
  };
}
