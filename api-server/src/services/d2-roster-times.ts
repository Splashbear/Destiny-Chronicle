/**
 * Per-player D2 seconds for over-cap raid/dungeon games.
 * Source order: shared slim cache, detail archive roots, then Bungie PGCR.
 * Missing time is left missing. Whole-activity duration is never used as a player's time.
 */
import fs from 'fs';
import path from 'path';
import type { Database } from 'duckdb-async';
import { BungieLite, PostArchiveStore, SlimPgcr, slimFromBungie } from './post-archive';
import { distinctPlayers, secondsComplete, sumPlayerSeconds, validMembershipId } from './d2-roster-caps';

const ARCHIVE_PARALLEL = 3;
const BUNGIE_PARALLEL = 4;

export interface D2TimeGame {
  instanceId: string;
  period: string;
  mode: number;
  hash: number;
  playerIds: string[];
  names?: Record<string, string>;
}

function gapRoots(): string[] {
  const roots = [
    (process.env.GAP_INDEX_SORTED_ROOT || '').trim(),
    (process.env.GAP_INDEX_ROOT || '').trim(),
    ...(process.env.GAP_INDEX_EXTRA_ROOTS || '').split(';').map((s) => s.trim()),
  ].filter(Boolean);
  return [...new Set(roots)];
}

export function d2PostArchiveStore(): PostArchiveStore | null {
  const explicit = (process.env.PLAYED_WITH_POST_ARCHIVE_DIR || '').trim();
  const summary = (process.env.PLAYED_WITH_SUMMARY_DIR || '').trim();
  const root = explicit || (summary ? path.join(path.dirname(path.resolve(summary)), 'pgcr_post_archive') : '');
  return root ? new PostArchiveStore(root) : null;
}

async function bucketOf(db: Database, membershipId: string, cast: 'BIGINT' | 'VARCHAR'): Promise<number | null> {
  try {
    const rows = await db.all(`SELECT (hash(CAST(? AS ${cast})) % 256) AS bucket`, membershipId);
    const bucket = Number(rows[0]?.bucket);
    return Number.isFinite(bucket) ? bucket : null;
  } catch {
    return null;
  }
}

async function hashCast(db: Database, sampleId: string): Promise<'BIGINT' | 'VARCHAR'> {
  const roots = gapRoots();
  for (const cast of ['BIGINT', 'VARCHAR'] as const) {
    const bucket = await bucketOf(db, sampleId, cast);
    if (bucket == null) continue;
    if (roots.some((root) => fs.existsSync(path.join(root, `mid_bucket=${bucket}`, 'instances.parquet')))) return cast;
  }
  return 'VARCHAR';
}

async function mapPool<T>(items: T[], parallel: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(parallel, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
    }
  }));
}

/**
 * Read per-player seconds from detail roots.
 * instances.parquet duration_seconds is Bungie timePlayedSeconds for that character entry, not activity duration.
 * Checked on raid 4814738914: all 19 entries matched timePlayedSeconds, while activityDurationSeconds was 15120 on every entry.
 * Filter exact membership and instance, batch by bucket, dedupe roots.
 */
export async function readArchivePlayerSeconds(
  db: Database,
  games: D2TimeGame[]
): Promise<Map<string, Record<string, number> | null>> {
  const out = new Map<string, Record<string, number> | null>();
  const roots = gapRoots().filter((root) => fs.existsSync(root));
  if (!roots.length || !games.length) {
    for (const game of games) out.set(game.instanceId, null);
    return out;
  }
  const cast = await hashCast(db, games[0].playerIds[0] || '1');
  const byBucket = new Map<number, { members: Set<string>; instances: Set<string> }>();
  for (const game of games) {
    for (const mid of distinctPlayers(game.playerIds)) {
      const bucket = await bucketOf(db, mid, cast);
      if (bucket == null) continue;
      let slot = byBucket.get(bucket);
      if (!slot) { slot = { members: new Set(), instances: new Set() }; byBucket.set(bucket, slot); }
      slot.members.add(mid);
      slot.instances.add(game.instanceId);
    }
  }
  const entries = new Map<string, Array<{ membershipId: string; seconds: number | null }>>();
  const seen = new Set<string>();
  const jobs = [...byBucket.entries()];
  await mapPool(jobs, ARCHIVE_PARALLEL, async ([bucket, slot]) => {
    const files = roots
      .map((root) => path.join(root, `mid_bucket=${bucket}`, 'instances.parquet').replace(/\\/g, '/'))
      .filter((file) => fs.existsSync(file));
    if (!files.length) return;
    const members = [...slot.members].map((id) => `'${id.replace(/'/g, "''")}'`).join(',');
    const instances = [...slot.instances].map((id) => String(BigInt(id))).join(',');
    const list = files.map((file) => `'${file.replace(/'/g, "''")}'`).join(',');
    const rows = await db.all(`
      SELECT CAST(membership_id AS VARCHAR) AS mid, CAST(instance_id AS VARCHAR) AS iid,
             CAST(character_id AS VARCHAR) AS cid, duration_seconds AS secs
      FROM read_parquet([${list}], union_by_name=true)
      WHERE CAST(membership_id AS VARCHAR) IN (${members})
        AND instance_id IN (${instances})
    `) as Array<{ mid: string; iid: string; cid: string; secs: number | null }>;
    for (const row of rows) {
      const mid = String(row.mid || '').trim();
      const iid = String(row.iid || '');
      if (!validMembershipId(mid) || !slot.instances.has(iid) || !slot.members.has(mid)) continue;
      const key = `${iid}|${mid}|${row.cid || ''}|${row.secs ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const listForGame = entries.get(iid) || [];
      const secs = row.secs == null ? null : Number(row.secs);
      listForGame.push({ membershipId: mid, seconds: Number.isFinite(secs as number) ? secs : null });
      entries.set(iid, listForGame);
    }
  });
  for (const game of games) {
    const players = distinctPlayers(game.playerIds);
    const summed = sumPlayerSeconds(entries.get(game.instanceId) || []);
    out.set(game.instanceId, secondsComplete(players, summed) ? summed : null);
  }
  return out;
}

function slimSeconds(g: SlimPgcr | null, players: string[]): Record<string, number> | null {
  if (!g?.t) return null;
  return secondsComplete(players, g.t) ? g.t : null;
}

function remember(store: PostArchiveStore | null, game: D2TimeGame, seconds: Record<string, number>, roster: Array<[string, string]>): void {
  if (!store) return;
  const prev = store.get(game.instanceId);
  const slim: SlimPgcr = {
    i: game.instanceId,
    p: prev?.p || game.period,
    m: prev?.m || game.mode,
    h: prev?.h || game.hash,
    r: prev?.r?.length ? prev.r : roster,
    t: seconds,
  };
  store.put(slim);
}

/**
 * Resolve complete per-player seconds. Cache hits win. Archive fills the cache.
 * Bungie is used only when archive time is still missing, and only for these over-cap games.
 */
export async function resolveD2PlayerSeconds(
  db: Database,
  games: D2TimeGame[],
  opts?: { store?: PostArchiveStore | null; bungie?: BungieLite | null }
): Promise<Map<string, Record<string, number> | null>> {
  const store = opts?.store === undefined ? d2PostArchiveStore() : opts.store;
  const out = new Map<string, Record<string, number> | null>();
  const needArchive: D2TimeGame[] = [];
  for (const game of games) {
    const players = distinctPlayers(game.playerIds);
    const cached = slimSeconds(store?.get(game.instanceId) || null, players);
    if (cached) out.set(game.instanceId, cached);
    else needArchive.push(game);
  }
  if (needArchive.length) {
    const archived = await readArchivePlayerSeconds(db, needArchive);
    for (const game of needArchive) {
      const seconds = archived.get(game.instanceId) || null;
      if (seconds) {
        const roster = distinctPlayers(game.playerIds).map((id) => [id, game.names?.[id] || ''] as [string, string]);
        remember(store, game, seconds, roster);
        out.set(game.instanceId, seconds);
      } else out.set(game.instanceId, null);
    }
  }
  const bungie = opts?.bungie;
  if (!bungie) return out;
  const missing = games.filter((game) => !out.get(game.instanceId));
  await mapPool(missing, BUNGIE_PARALLEL, async (game) => {
    try {
      const raw = await bungie.get(`https://stats.bungie.net/Platform/Destiny2/Stats/PostGameCarnageReport/${game.instanceId}/`);
      const slim = slimFromBungie(game.instanceId, raw);
      if (store) store.put(slim);
      const players = distinctPlayers(game.playerIds);
      out.set(game.instanceId, slimSeconds(slim, players));
    } catch {
      out.set(game.instanceId, null);
    }
  });
  return out;
}

/** Refetch one cached slim PGCR when an over-cap game has no per-player times. */
export async function ensureSlimTimes(bungie: BungieLite, store: PostArchiveStore, g: SlimPgcr): Promise<SlimPgcr> {
  const players = distinctPlayers(g.r.map(([id]) => id));
  if (slimSeconds(g, players)) return g;
  const raw = await bungie.get(`https://stats.bungie.net/Platform/Destiny2/Stats/PostGameCarnageReport/${g.i}/`);
  const slim = slimFromBungie(g.i, raw);
  store.put(slim);
  return slim;
}
