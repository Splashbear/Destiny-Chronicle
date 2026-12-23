/**
 * Pure helpers for the Activities / On This Day fireteam line.
 * PvP/Gambit uses fireteamId only — never values.team / filterToFireteamEntries.
 */
import { classifyPvp } from './classify-pvp';
import { isStoredSocialActivity } from './sum-stored-activity-time';
import { shortFireteamName } from './firsts-fireteam';
import { GAMBIT_MODES } from './gambit-modes';
import type { PrunedPgcr } from './pgcr-prune';
import { extractPrunedPlayers, resolveEntryFireteamId } from './pgcr-prune';

export const ACTIVITIES_FIRETEAM_INSTANCE_CAP = 120;
/** @deprecated Prefer concurrency-only live fill; kept for older call sites. */
export const ACTIVITIES_FIRETEAM_LIVE_PGCR_CAP = 10;
export const ACTIVITIES_FIRETEAM_LIVE_CONCURRENCY = 3;
/** Ceiling for live getPGCR ids in the fill pipeline (queue + in-flight), not a per-wave append. */
export const ACTIVITIES_FIRETEAM_LIVE_QUEUE_CAP = 24;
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
  kind: 'solo' | 'with' | 'unavailable' | 'loading';
  /** All short names for the wrapping Fireteam: line (no two-name cap). */
  shownNames: string[];
  /** @deprecated Prefer shownNames / allNames; always 0 for the wrapping layout. */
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
  if (isStoredSocialActivity({ ...a, game: 'D2', mode, referenceId: ref })) return false;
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

/** Session / PGCR roster cache key: game + instance (D2 only for this feature). */
export function fireteamPgcrCacheKey(game: 'D1' | 'D2', instanceId: string): string {
  return `${game}|${String(instanceId)}`;
}

/** True when instance id is above the archive max_instance_id watermark. */
export function isPostWatermarkInstance(
  instanceId: string,
  maxInstanceId: string | null | undefined
): boolean {
  const id = String(instanceId || '').trim();
  const max = String(maxInstanceId || '').trim();
  if (!id || !max || !/^\d+$/.test(id) || !/^\d+$/.test(max)) return false;
  try {
    return BigInt(id) > BigInt(max);
  } catch {
    return id.length === max.length ? id > max : id.length > max.length;
  }
}

/**
 * Format a roster for the Activities UI.
 * Unknown → unavailable (never a bare "with"). Loading is handled by the roster service.
 */
export function formatFireteamLine(
  roster: FireteamInstanceRoster | null | undefined
): FireteamLineView | null {
  if (!roster) return null;
  if (roster.state === 'unknown') {
    return { kind: 'unavailable', shownNames: [], more: 0, allNames: [] };
  }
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
  const shownNames = names.map(n => n.displayName);
  return {
    kind: 'with',
    shownNames,
    more: 0,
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

/** Unknown ids from both PvE and PvP buckets that still need cache/live fill. */
export function unknownIdsForPgcrFill(
  rosters: Record<string, FireteamInstanceRoster>,
  instanceIds: string[],
  fireteamInstanceIds: string[]
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of [...instanceIds, ...fireteamInstanceIds]) {
    if (seen.has(id)) continue;
    seen.add(id);
    const r = rosters[id];
    if (!r || r.state === 'unknown') out.push(id);
  }
  return out;
}

/**
 * Whether to queue a live getPGCR for this instance.
 * Any pgcrRosterCache entry (including unknown) means already attempted — do not retry.
 */
export function shouldEnqueueLivePgcrFill(opts: {
  roster?: FireteamInstanceRoster | null;
  pending: boolean;
  queued: boolean;
  /** Session PGCR attempt result; presence alone blocks re-queue. */
  pgcrCacheEntry?: FireteamInstanceRoster | null;
}): boolean {
  if (opts.pending || opts.queued) return false;
  if (opts.roster && opts.roster.state !== 'unknown') return false;
  if (opts.pgcrCacheEntry != null) return false;
  return true;
}

/**
 * Remaining live-queue slots under the pipeline ceiling.
 * `alreadyInPipeline` is fillQueue length and/or pendingIds size (queued + in-flight).
 */
export function livePgcrQueueRemainingSlots(
  alreadyInPipeline: number,
  cap = ACTIVITIES_FIRETEAM_LIVE_QUEUE_CAP
): number {
  return Math.max(0, cap - Math.max(0, alreadyInPipeline));
}

/** Cap and dedupe live-queue candidates in list order. */
export function capLivePgcrQueue(ids: string[], cap = ACTIVITIES_FIRETEAM_LIVE_QUEUE_CAP): string[] {
  const limit = Math.max(0, cap);
  if (limit === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= limit) break;
  }
  return out;
}

/** True when the toolbar "Loading fireteam…" indicator should turn off. */
export function shouldClearFireteamLoadingIndicator(opts: {
  fillQueueLength: number;
  fillWorkers: number;
  hasInflightDateRequest: boolean;
}): boolean {
  return opts.fillQueueLength === 0 && opts.fillWorkers === 0 && !opts.hasInflightDateRequest;
}

/**
 * Whether a sync(opts.loading) call should invalidate/cancel.
 * Once per loading episode, and only when there is pipeline work to cancel.
 */
export function shouldRunLoadingCancel(opts: {
  alreadyCanceledThisEpisode: boolean;
  hasInflight: boolean;
  fillQueueLength: number;
  pendingCount: number;
  fillWorkers: number;
}): boolean {
  if (opts.alreadyCanceledThisEpisode) return false;
  return (
    opts.hasInflight ||
    opts.fillQueueLength > 0 ||
    opts.pendingCount > 0 ||
    opts.fillWorkers > 0
  );
}

/** Empty enqueue must not bump version unless rosters or loading actually changed. */
export function shouldBumpVersionAfterEmptyEnqueue(opts: {
  appliedRosterFromCache: boolean;
  clearedLoading: boolean;
}): boolean {
  return opts.appliedRosterFromCache || opts.clearedLoading;
}
