import type { FireteamPartnerRow } from '../services/fireteam-stats.service';
import { formatSecondsToHoursMinutes } from './format-duration';

export interface SharedChronicleCardInput {
  playerLabel: string;
  partner: FireteamPartnerRow;
  game: 'D1' | 'D2';
  rank?: number;
  accountLabelsById?: Record<string, string>;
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
 * Keeps D1 and D2 strictly separate, reads strictly from the provided partner row,
 * and never invents missing dates or spans.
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

  const firstPlayedTogether: SharedChronicleDatePoint | null = firstDate
    ? {
        iso: firstDate.toISOString(),
        label: formatDate(firstDate, timeZone),
        hasInstanceId: Boolean(partner.firstInstanceId && String(partner.firstInstanceId).trim()),
      }
    : null;

  const lastPlayedTogether: SharedChronicleDatePoint | null = lastDate
    ? {
        iso: lastDate.toISOString(),
        label: formatDate(lastDate, timeZone),
        hasInstanceId: Boolean(partner.lastInstanceId && String(partner.lastInstanceId).trim()),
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
  };
}
