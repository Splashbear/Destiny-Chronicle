/**
 * Pure helpers for the Activities / On This Day fireteam line.
 * PvP/Gambit uses fireteamId only — never values.team / filterToFireteamEntries.
 */
import { classifyPvp } from './classify-pvp';
import { isSocialActivity } from './activity-history-filters';
import { shortFireteamName } from './firsts-fireteam';
import { GAMBIT_MODES } from './gambit-modes';
import type { PrunedPgcr } from './pgcr-prune';
import { extractPrunedPlayers, resolveEntryFireteamId } from './pgcr-prune';

export const ACTIVITIES_FIRETEAM_INSTANCE_CAP = 120;
export const ACTIVITIES_FIRETEAM_LIVE_PGCR_CAP = 10;
export const ACTIVITIES_FIRETEAM_LIVE_CONCURRENCY = 3;
/** Same set as ActivityBreakdownService — real Gambit only (not Nightfall 47). */
export const GAMBIT_FIRETEAM_MODES = GAMBIT_MODES;
export const PRIVATE_GUARDIAN = 'Private Guardian';

export type FireteamRosterState = 'with' | 'solo' | 'unknown';

export interface FireteamRosterName {
  displayName: string;
  membershipId: string;
}

export interface FireteamInstanceRoster {
  state: FireteamRosterState;
  names?: FireteamRosterName[];
}

export interface FireteamLineView {
  kind: 'solo' | 'with';
  /** Up to two short names for the "with A, B +N" line. */
  shownNames: string[];
  /** Extra count after the two shown names. */
  more: number;
  /** Full name list (membership ids stay in the roster service map, not the DOM). */
  allNames: FireteamRosterName[];
}

export interface ActivityFireteamLike {
  game?: string;
  membershipId?: string;
  period?: string;
  activityDetails?: {
    instanceId?: string | number;
    mode?: number;
    modes?: number[] | null;
    directorActivityHash?: string | number | null;
    referenceId?: string | number | null;
  };
  mode?: number;
  modes?: number[] | null;
  directorActivityHash?: string | number | null;
  referenceId?: string | number | null;
  instanceId?: string | number;
}

export function instanceIdOfActivity(a: ActivityFireteamLike | null | undefined): string {
  const id = a?.activityDetails?.instanceId ?? a?.instanceId;
  return id == null ? '' : String(id);
}

export function isGambitFireteamActivity(a: ActivityFireteamLike): boolean {
  const modes = [
    ...(Array.isArray(a.activityDetails?.modes) ? a.activityDetails!.modes! : []),
    ...(Array.isArray(a.modes) ? a.modes! : []),
    a.activityDetails?.mode,
    a.mode,
  ]
    .map(Number)
    .filter(n => Number.isFinite(n));
  return modes.some(m => GAMBIT_FIRETEAM_MODES.has(m));
}

/** True when this D2 card should use the archive/PGCR fireteamId path (not AccountSummary.g). */
export function needsFireteamIdPath(a: ActivityFireteamLike): boolean {
  if (isGambitFireteamActivity(a)) return true;
  const classified = classifyPvp({
    game: 'D2',
    modes: a.activityDetails?.modes ?? a.modes,
    mode: a.activityDetails?.mode ?? a.mode,
    directorActivityHash: a.activityDetails?.directorActivityHash ?? a.directorActivityHash,
    referenceId: a.activityDetails?.referenceId ?? a.referenceId,
  });
  return classified.bucket !== 'other';
}

export function isEligibleFireteamActivity(a: ActivityFireteamLike): boolean {
  const game = String(a.game || 'D2').toUpperCase();
  if (game !== 'D2') return false;
  const mode = a.activityDetails?.mode ?? a.mode;
  const ref = a.activityDetails?.referenceId ?? a.referenceId;
  if (isSocialActivity(mode, null, ref)) return false;
  return !!instanceIdOfActivity(a);
}

/**
 * Split viewed-date D2 activities into PvE summary ids vs PvP/Gambit fireteam ids.
 * Combined cap 120 in list order.
 */
export function splitFireteamInstanceIds(
  activities: ActivityFireteamLike[]
): { instanceIds: string[]; fireteamInstanceIds: string[] } {
  const instanceIds: string[] = [];
  const fireteamInstanceIds: string[] = [];
  const seen = new Set<string>();
  for (const a of activities) {
    if (!isEligibleFireteamActivity(a)) continue;
    const id = instanceIdOfActivity(a);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (instanceIds.length + fireteamInstanceIds.length >= ACTIVITIES_FIRETEAM_INSTANCE_CAP) {
      break;
    }
    if (needsFireteamIdPath(a)) {
      fireteamInstanceIds.push(id);
    } else {
      instanceIds.push(id);
    }
  }
  return { instanceIds, fireteamInstanceIds };
}

export function formatFireteamLine(roster: FireteamInstanceRoster | null | undefined): FireteamLineView | null {
  if (!roster || roster.state === 'unknown') return null;
  if (roster.state === 'solo') {
    return { kind: 'solo', shownNames: [], more: 0, allNames: [] };
  }
  const names = (roster.names || [])
    .map(n => ({
      membershipId: String(n.membershipId || ''),
      displayName: displayFireteamName(n.displayName),
    }))
    .filter(n => n.membershipId);
  if (!names.length) {
    return { kind: 'solo', shownNames: [], more: 0, allNames: [] };
  }
  const shownNames = names.slice(0, 2).map(n => n.displayName);
  return {
    kind: 'with',
    shownNames,
    more: Math.max(0, names.length - 2),
    allNames: names,
  };
}

export function displayFireteamName(raw: string | null | undefined): string {
  const s = String(raw || '').trim();
  if (!s || s === 'Guardian' || s === PRIVATE_GUARDIAN) return PRIVATE_GUARDIAN;
  const hash = s.indexOf('#');
  return hash > 0 ? s.slice(0, hash) : s;
}

/**
 * Build a fireteam roster from a pruned PGCR (cache / live). Same rules as the API:
 * same fireteamId as the looked-up account; own accounts excluded; never values.team.
 */
export function rosterFromPrunedPgcr(
  pgcr: PrunedPgcr | null | undefined,
  ownIds: string[]
): FireteamInstanceRoster {
  if (!pgcr) return { state: 'unknown' };
  const own = new Set(ownIds.map(String));
  const players = extractPrunedPlayers(pgcr);
  const mine = players.find(p => own.has(String(p.id)));
  let ft = String(mine?.fireteamId || '').trim();
  if (!ft && Array.isArray(pgcr.entries) && mine) {
    const entry = pgcr.entries.find(
      (e: any) => String(e?.player?.destinyUserInfo?.membershipId || '') === String(mine.id)
    );
    ft = resolveEntryFireteamId(entry);
  }
  if (!mine || !ft) {
    return { state: 'unknown' };
  }
  const seen = new Map<string, string>();
  for (const p of players) {
    const mid = String(p.id || '');
    if (!mid || own.has(mid)) continue;
    const pFt = String(p.fireteamId || '').trim() ||
      resolveEntryFireteamId(
        (pgcr.entries || []).find(
          (e: any) => String(e?.player?.destinyUserInfo?.membershipId || '') === mid
        )
      );
    if (pFt !== ft) continue;
    if (seen.has(mid)) continue;
    const fromShort = shortFireteamName({
      displayName: p.name,
      bungieGlobalDisplayName: p.name?.includes('#') ? undefined : p.name,
    });
    seen.set(mid, displayFireteamName(fromShort || p.name));
  }
  // Also walk raw entries when players lacked fireteamId (older cache before prune retain).
  if (Array.isArray(pgcr.entries)) {
    for (const e of pgcr.entries) {
      const mid = String(e?.player?.destinyUserInfo?.membershipId || '');
      if (!mid || own.has(mid) || seen.has(mid)) continue;
      if (resolveEntryFireteamId(e) !== ft) continue;
      const name = shortFireteamName(e?.player?.destinyUserInfo);
      seen.set(mid, displayFireteamName(name));
    }
  }
  if (!seen.size) {
    return { state: 'solo', names: [] };
  }
  return {
    state: 'with',
    names: [...seen.entries()].map(([membershipId, displayName]) => ({
      membershipId,
      displayName,
    })),
  };
}

export function fireteamCacheKey(
  date: string,
  membershipIds: string[],
  instanceIds: string[],
  fireteamInstanceIds: string[]
): string {
  const mids = [...membershipIds].map(String).sort().join(',');
  const a = [...instanceIds].map(String).sort().join(',');
  const b = [...fireteamInstanceIds].map(String).sort().join(',');
  return `${date}|${mids}|${a}|${b}`;
}
