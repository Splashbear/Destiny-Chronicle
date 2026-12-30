/**
 * D1 games above the local Played With archive, filled from Bungie.
 * Slim rosters live in a D1 namespace so they never share PostArchiveStore entries with D2.
 */
import path from 'path';
import { unwrapPgcrBody } from './bungie-api.service';
import { BungieLite, HistoryGame, PostArchiveStore, SlimPgcr } from './post-archive';
import { isSocialHubActivity } from '../utils/social-hubs';
import { d1MaxInstanceId } from '../utils/d1-roots';

export interface D1HistoryGame extends HistoryGame {
  characterId: string;
}

export interface D1FillAccount {
  membershipType: number;
  characterIds: string[];
}

const iso = (p: string) => new Date(p).toISOString().replace(/\.\d{3}Z$/, 'Z');

function statSeconds(values: unknown, key: string): number {
  if (!values || typeof values !== 'object') return 0;
  const raw = (values as Record<string, unknown>)[key];
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (raw && typeof raw === 'object') {
    const n = Number((raw as { basic?: { value?: unknown } }).basic?.value);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

/** History duration: timePlayedSeconds, then secondsPlayed / activityDurationSeconds. */
export function d1HistoryDuration(activity: {
  values?: unknown;
  timePlayedSeconds?: unknown;
  secondsPlayed?: unknown;
  activityDurationSeconds?: unknown;
}): number {
  return statSeconds(activity.values, 'timePlayedSeconds')
    || statSeconds(activity.values, 'secondsPlayed')
    || statSeconds(activity.values, 'activityDurationSeconds')
    || (typeof activity.timePlayedSeconds === 'number' ? activity.timePlayedSeconds : 0)
    || (typeof activity.secondsPlayed === 'number' ? activity.secondsPlayed : 0)
    || (typeof activity.activityDurationSeconds === 'number' ? activity.activityDurationSeconds : 0);
}

function d1Activities(response: unknown): { activities: unknown[]; hasMore: boolean } {
  const body = response && typeof response === 'object' ? response as { data?: { activities?: unknown[] }; activities?: unknown[]; hasMore?: boolean } : {};
  const activities = body.data?.activities || body.activities || [];
  return { activities, hasMore: body.hasMore === true };
}

/** D1 PGCR envelope or BungieLite Response -> slim roster. */
export function slimD1FromBungie(instanceId: string, raw: unknown): SlimPgcr & { seconds: Record<string, number> } {
  const body = unwrapPgcrBody(raw, 'D1') || {};
  const entries: unknown[] = Array.isArray(body.entries) ? body.entries : [];
  const seconds: Record<string, number> = {};
  const r = entries.map((entry) => {
    const e = entry as {
      player?: { destinyUserInfo?: { membershipId?: unknown; displayName?: unknown; bungieGlobalDisplayName?: unknown } };
      values?: unknown;
    };
    const u = e.player?.destinyUserInfo || {};
    const mid = String(u.membershipId || '');
    const name = String(u.bungieGlobalDisplayName || u.displayName || '').trim();
    const played = d1HistoryDuration(e);
    if (mid && played > (seconds[mid] || 0)) seconds[mid] = played;
    return [mid, name] as [string, string];
  });
  return {
    i: String(instanceId),
    p: body.period ? iso(String(body.period)) : '',
    m: Number(body.activityDetails?.mode) || 0,
    h: Number(body.activityDetails?.referenceId ?? body.activityDetails?.directorActivityHash) || 0,
    r,
    seconds,
  };
}

export function d1PostArchiveRoot(baseDir: string): string {
  return path.join(baseDir, 'D1');
}

export function d1ArchiveCutoff(rootCount: number): number {
  return d1MaxInstanceId(rootCount);
}

/**
 * Page each active character's D1 history and keep games above the archive cutoff.
 * The cutoff id itself is archived and is not filled from Bungie.
 */
export async function d1HistoryAbove(
  b: Pick<BungieLite, 'get'>,
  account: D1FillAccount,
  membershipId: string,
  cutoffIid: number
): Promise<D1HistoryGame[]> {
  const out = new Map<string, D1HistoryGame>();
  const cutoff = BigInt(cutoffIid);
  for (const characterId of account.characterIds) {
    for (let page = 0; page < 400; page++) {
      const url =
        `https://www.bungie.net/d1/Platform/Destiny/Stats/ActivityHistory/` +
        `${account.membershipType}/${membershipId}/${characterId}/?count=250&page=${page}&mode=0`;
      let response: unknown;
      try {
        response = await b.get(url);
      } catch (e: unknown) {
        // Same per-character skip as D2 historyAbove: a private or missing character does not fail the build.
        if (/Privacy|NotFound/i.test(String((e as { errorStatus?: unknown })?.errorStatus))) break;
        throw e;
      }
      const { activities, hasMore } = d1Activities(response);
      let sawAtOrBelow = false;
      for (const raw of activities) {
        const a = raw as {
          period?: string;
          activityDetails?: { instanceId?: unknown; mode?: unknown; referenceId?: unknown; directorActivityHash?: unknown };
          values?: unknown;
        };
        const iid = String(a.activityDetails?.instanceId || '');
        if (!/^\d+$/.test(iid)) continue;
        if (BigInt(iid) <= cutoff) {
          sawAtOrBelow = true;
          continue;
        }
        const mode = Number(a.activityDetails?.mode) || 0;
        const hash = Number(a.activityDetails?.referenceId ?? a.activityDetails?.directorActivityHash) || 0;
        if (isSocialHubActivity({ mode, activity_hash: hash }, 'D1')) continue;
        const game: D1HistoryGame = {
          instanceId: iid,
          period: a.period ? iso(String(a.period)) : '',
          mode,
          hash,
          durationSeconds: d1HistoryDuration(a),
          characterId,
        };
        const cur = out.get(iid);
        if (!cur || game.durationSeconds > cur.durationSeconds) out.set(iid, game);
      }
      if (sawAtOrBelow || (!hasMore && activities.length < 250)) break;
    }
  }
  return [...out.values()];
}

/** Fetch D1 PGCRs missing from the D1 store. Failed ids stay for the next refresh. */
export async function fetchMissingD1(
  b: Pick<BungieLite, 'get'>,
  store: PostArchiveStore,
  ids: string[],
  pgcrUrl: (instanceId: string) => string,
  parallel = 10,
  onProgress?: (done: number, total: number) => void
): Promise<string[]> {
  const todo = ids.filter((id) => !store.get(id));
  const failed: string[] = [];
  let next = 0;
  let done = ids.length - todo.length;
  onProgress?.(done, ids.length);
  await Promise.all(Array.from({ length: Math.min(parallel, todo.length) }, async () => {
    while (next < todo.length) {
      const iid = todo[next++];
      try {
        const raw = await b.get(pgcrUrl(iid));
        const slim = slimD1FromBungie(iid, raw);
        store.put(slim as SlimPgcr);
      } catch {
        failed.push(iid);
      }
      onProgress?.(++done, ids.length);
    }
  }));
  return failed;
}
