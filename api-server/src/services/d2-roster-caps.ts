/**
 * D2 raid/dungeon Played With caps. Count distinct players, not character rows.
 * D1 keeps the original row-count ROSTER_OK and does not use this module.
 */
import { isSocialHubActivity } from '../utils/social-hubs';
import type { SlimPgcr } from './post-archive';

export const RAID_MODE = 4;
export const RAID_ROW_CAP = 18;
export const GLITCH_RAID_ROW_CAP = 36;
export const DUNGEON_MODE = 82;
export const DUNGEON_ROW_CAP = 9;
export const GLITCH_DUNGEON_ROW_CAP = 18;
export const GLITCH_FROM = '2021-02-26';
export const GLITCH_TO_EXCL = '2021-03-17';

/** Bumped when D2 Played With roster rules change. Old summaries rebuild once. */
export const D2_PW_RULES = 2;

/**
 * A raid or dungeon with more distinct players than this is a farm or a bugged lobby (some reports list hundreds).
 * Its partners are dropped without looking up any times. Applies in the glitch window too.
 * This is below the raid cap of 18, so raids never need times: up to 15 players keep every partner, 16 or more keep none.
 */
export const D2_MAX_LOBBY_PLAYERS = 15;

/** A player at exactly this many seconds counts as present. */
export const D2_PRESENT_SECONDS = 300;

/**
 * Pending over-cap games retry once per retry window. After this many attempts they stay flagged as pending
 * and retry on the slow window instead, so a long outage cannot leave them unresolved forever.
 */
export const D2_PENDING_CAP_MAX_ATTEMPTS = 5;
export const D2_PENDING_CAP_RETRY_MS = 6 * 3600_000;
export const D2_PENDING_CAP_SLOW_RETRY_MS = 7 * 24 * 3600_000;

export function pendingCapDue(tried: { attempts: number; lastTriedAt: string } | undefined, now = Date.now()): boolean {
  const last = tried?.lastTriedAt ? Date.parse(tried.lastTriedAt) : NaN;
  if (!tried || !Number.isFinite(last)) return true;
  return now - last >= (tried.attempts >= D2_PENDING_CAP_MAX_ATTEMPTS ? D2_PENDING_CAP_SLOW_RETRY_MS : D2_PENDING_CAP_RETRY_MS);
}

export type D2RosterDecision =
  | { kind: 'drop' }
  | { kind: 'keep'; partners: 'all' | Set<string> }
  | { kind: 'pending' };

export function validMembershipId(id: string | null | undefined): boolean {
  const s = String(id ?? '').trim();
  return s !== '' && s !== '0';
}

/** Distinct membership ids in the whole roster, self included. Ignores '0' and ''. */
export function distinctPlayers(ids: Iterable<string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of ids) {
    const id = String(raw ?? '').trim();
    if (!validMembershipId(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function d2PlayerCap(mode: number, period: string): number | null {
  const day = String(period || '').slice(0, 10);
  const glitch = day >= GLITCH_FROM && day < GLITCH_TO_EXCL;
  if (mode === RAID_MODE) return glitch ? GLITCH_RAID_ROW_CAP : RAID_ROW_CAP;
  if (mode === DUNGEON_MODE) return glitch ? GLITCH_DUNGEON_ROW_CAP : DUNGEON_ROW_CAP;
  return null;
}

/** True when only per-player times can decide this roster: over the cap, but not past the lobby limit. */
export function needsPlayerTimes(mode: number, period: string, players: number): boolean {
  const cap = d2PlayerCap(mode, period);
  return cap != null && players > cap && players <= D2_MAX_LOBBY_PLAYERS;
}

/**
 * Sum each player's seconds across character entries.
 * Missing or non-finite values stay missing; they are never treated as 0.
 */
export function sumPlayerSeconds(
  entries: Array<{ membershipId: string; seconds: number | null | undefined }>
): Record<string, number> | null {
  const sums = new Map<string, number>();
  const seen = new Set<string>();
  for (const entry of entries) {
    const id = String(entry.membershipId ?? '').trim();
    if (!validMembershipId(id)) continue;
    seen.add(id);
    if (entry.seconds == null || !Number.isFinite(Number(entry.seconds))) return null;
    sums.set(id, (sums.get(id) || 0) + Number(entry.seconds));
  }
  if (!seen.size) return null;
  return Object.fromEntries(sums);
}

export function secondsComplete(players: string[], seconds: Record<string, number> | null | undefined): seconds is Record<string, number> {
  if (!seconds) return false;
  return players.every((id) => Number.isFinite(seconds[id]));
}

/**
 * Shared D2 decision for archive scans and Bungie fill-in.
 * `seconds` is per distinct player, already summed across character swaps.
 */
export function decideD2Roster(args: {
  mode: number;
  hash: number;
  period: string;
  playerIds: string[];
  botIds: ReadonlySet<string>;
  seconds?: Record<string, number> | null;
}): D2RosterDecision {
  if (isSocialHubActivity({ mode: args.mode, activity_hash: args.hash }, 'D2')) return { kind: 'drop' };
  const players = distinctPlayers(args.playerIds);
  if (players.some((id) => args.botIds.has(id))) return { kind: 'drop' };
  const cap = d2PlayerCap(args.mode, args.period);
  if (cap != null && players.length > D2_MAX_LOBBY_PLAYERS) return { kind: 'drop' };
  if (cap == null || players.length <= cap) return { kind: 'keep', partners: 'all' };
  if (!secondsComplete(players, args.seconds)) return { kind: 'pending' };
  const present = players.filter((id) => args.seconds![id] >= D2_PRESENT_SECONDS);
  if (present.length * 2 < players.length) return { kind: 'drop' };
  return { kind: 'keep', partners: new Set(present) };
}

export function decideSlimD2(g: SlimPgcr, botIds: ReadonlySet<string>): D2RosterDecision {
  return decideD2Roster({
    mode: g.m,
    hash: g.h,
    period: g.p,
    playerIds: g.r.map(([id]) => id),
    botIds,
    seconds: g.t,
  });
}

/** True when every partner may be credited. Over-cap games without times are not allowed yet. */
export function rosterAllowed(g: SlimPgcr, botIds: ReadonlySet<string>): boolean {
  const decision = decideSlimD2(g, botIds);
  return decision.kind === 'keep' && decision.partners === 'all';
}
