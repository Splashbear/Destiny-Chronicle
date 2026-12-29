/**
 * Per-player D2 seconds for over-cap raid/dungeon games.
 * Source order: shared slim cache, detail archive roots, then Bungie PGCR.
 * Missing time is left missing. Whole-activity duration is never used as a player's time.
 */
import fs from 'fs';
import path from 'path';
import type { Database } from 'duckdb-async';
import { logger } from '../utils/logger';
import { BungieLite, PostArchiveStore, SlimPgcr, slimFromBungie } from './post-archive';
import { distinctPlayers, secondsComplete, sumPlayerSeconds, validMembershipId } from './d2-roster-caps';

const ARCHIVE_PARALLEL = 3;
const BUNGIE_PARALLEL = 4;
/** Member lookups per archive query. Keeps planning cheap on very large rosters. */
const MEMBERS_PER_QUERY = 40;
/** Stop asking Bungie for this batch after this many failures in a row (each already retried with backoff). */
const BUNGIE_FAILURE_LIMIT = 8;
const DETAIL_ROOTS_FILE = 'd2-detail-roots.json';

export interface D2TimeGame {
  instanceId: string;
  period: string;
  mode: number;
  hash: number;
  playerIds: string[];
  names?: Record<string, string>;
}

const uniqueRoots = (roots: Array<string | undefined>): string[] =>
  [...new Set(roots.map((r) => (r || '').trim()).filter(Boolean))];

/**
 * The API is configured with the detail roots; the summary worker is not. Both already share
 * PLAYED_WITH_SUMMARY_DIR, so the API records its roots there at startup and the worker reads them.
 */
export function publishD2DetailRoots(summaryDir: string, roots: Array<string | undefined>): void {
  const list = uniqueRoots(roots).map((r) => path.resolve(r));
  if (!summaryDir || !list.length) return;
  const file = path.join(summaryDir, DETAIL_ROOTS_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(summaryDir, { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify({ roots: list }));
  fs.renameSync(tmp, file);
}

/** Detail roots in priority order: this process's own settings, else the roots the API published. */
export function d2DetailRoots(): string[] {
  const own = uniqueRoots([
    process.env.GAP_INDEX_SORTED_ROOT,
    process.env.GAP_INDEX_ROOT,
    ...(process.env.GAP_INDEX_EXTRA_ROOTS || '').split(';'),
  ]);
  if (own.length) return own;
  const summaryDir = (process.env.PLAYED_WITH_SUMMARY_DIR || '').trim();
  if (!summaryDir) return [];
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(summaryDir, DETAIL_ROOTS_FILE), 'utf8')) as { roots?: unknown };
    return Array.isArray(saved.roots) ? uniqueRoots(saved.roots.map(String)) : [];
  } catch {
    return [];
  }
}

export function d2PostArchiveStore(): PostArchiveStore | null {
  const explicit = (process.env.PLAYED_WITH_POST_ARCHIVE_DIR || '').trim();
  const summary = (process.env.PLAYED_WITH_SUMMARY_DIR || '').trim();
  const root = explicit || (summary ? path.join(path.dirname(path.resolve(summary)), 'pgcr_post_archive') : '');
  return root ? new PostArchiveStore(root) : null;
}

const sqlText = (s: string) => `'${s.replace(/'/g, "''")}'`;

/**
 * Detail stores are bucketed by hash(CAST(membership_id AS VARCHAR)) % 256. All 256 bucket folders
 * exist, so a folder being there says nothing about which cast is right: never probe for it.
 */
async function bucketsOf(db: Database, membershipIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (let i = 0; i < membershipIds.length; i += 1000) {
    const ids = membershipIds.slice(i, i + 1000).map(sqlText).join(',');
    const rows = await db.all(`SELECT mid, hash(CAST(mid AS VARCHAR)) % 256 AS bucket FROM (SELECT unnest([${ids}]) AS mid)`);
    for (const row of rows) out.set(String(row.mid), Number(row.bucket));
  }
  return out;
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

type TimeEntry = { membershipId: string; seconds: number | null };

/** Rows of the wanted games from one detail root. A bucket that cannot be read is skipped, so its games stay missing. */
async function readRootEntries(db: Database, root: string, games: D2TimeGame[], buckets: Map<string, number>): Promise<Map<string, TimeEntry[]>> {
  const wanted = new Map<number, Map<string, Set<string>>>();
  for (const game of games) {
    for (const mid of distinctPlayers(game.playerIds)) {
      const bucket = buckets.get(mid);
      if (bucket == null) continue;
      let members = wanted.get(bucket);
      if (!members) { members = new Map(); wanted.set(bucket, members); }
      const iids = members.get(mid) || new Set<string>();
      iids.add(game.instanceId);
      members.set(mid, iids);
    }
  }
  const jobs: Array<{ file: string; members: Array<[string, Set<string>]> }> = [];
  for (const [bucket, members] of wanted) {
    const file = path.join(root, `mid_bucket=${bucket}`, 'instances.parquet').replace(/\\/g, '/');
    if (!fs.existsSync(file)) continue;
    const list = [...members];
    for (let i = 0; i < list.length; i += MEMBERS_PER_QUERY) jobs.push({ file, members: list.slice(i, i + MEMBERS_PER_QUERY) });
  }
  const entries = new Map<string, TimeEntry[]>();
  const seen = new Set<string>();
  let failed = 0;
  await mapPool(jobs, ARCHIVE_PARALLEL, async ({ file, members }) => {
    // Files are ordered by membership_id. One equality per member lets DuckDB skip row groups; an IN list does not.
    // Quoted ids compare natively whether the column is text or a number.
    const sql = members.map(([mid, iids]) => `
      SELECT CAST(membership_id AS VARCHAR) AS mid, CAST(instance_id AS VARCHAR) AS iid,
             CAST(character_id AS VARCHAR) AS cid, duration_seconds AS secs
      FROM read_parquet(${sqlText(file)})
      WHERE membership_id = ${sqlText(mid)} AND instance_id IN (${[...iids].map(sqlText).join(',')})`).join(' UNION ALL ');
    let rows: Array<{ mid: string; iid: string; cid: string | null; secs: number | bigint | null }>;
    try {
      rows = await db.all(sql) as typeof rows;
    } catch (error) {
      failed++;
      logger.debug('D2 roster time bucket read failed', { error: String(error) });
      return;
    }
    for (const row of rows) {
      const mid = String(row.mid || '').trim();
      const iid = String(row.iid || '');
      if (!validMembershipId(mid)) continue;
      const key = `${iid}|${mid}|${row.cid ?? ''}|${row.secs ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const list = entries.get(iid) || [];
      list.push({ membershipId: mid, seconds: row.secs == null ? null : Number(row.secs) });
      entries.set(iid, list);
    }
  });
  if (failed) logger.warn('Some D2 roster time reads failed; those games fall through to the next source', { failed, reads: jobs.length });
  return entries;
}

/**
 * Read per-player seconds from detail roots.
 * instances.parquet duration_seconds is Bungie timePlayedSeconds for that character entry, not activity duration.
 * Checked against Bungie on games from 0.8B to 16.9B, including raid 4814738914: all 19 entries matched
 * timePlayedSeconds while activityDurationSeconds was 15120 on every entry.
 * Roots are tried in order and only unresolved games go on to the next one, so a game stored in two roots is not summed twice.
 */
export async function readArchivePlayerSeconds(
  db: Database,
  games: D2TimeGame[]
): Promise<Map<string, Record<string, number> | null>> {
  const out = new Map<string, Record<string, number> | null>(games.map((g) => [g.instanceId, null]));
  const roots = d2DetailRoots().filter((root) => fs.existsSync(root));
  if (!roots.length || !games.length) return out;
  const buckets = await bucketsOf(db, distinctPlayers(games.flatMap((g) => g.playerIds)));
  for (const root of roots) {
    const todo = games.filter((g) => !out.get(g.instanceId));
    if (!todo.length) break;
    const entries = await readRootEntries(db, root, todo, buckets);
    for (const game of todo) {
      const summed = sumPlayerSeconds(entries.get(game.instanceId) || []);
      if (secondsComplete(distinctPlayers(game.playerIds), summed)) out.set(game.instanceId, summed);
    }
  }
  return out;
}

function slimSeconds(g: SlimPgcr | null, players: string[]): Record<string, number> | null {
  if (!g?.t) return null;
  return secondsComplete(players, g.t) ? g.t : null;
}

function remember(store: PostArchiveStore | null, game: D2TimeGame, seconds: Record<string, number>): void {
  if (!store) return;
  const prev = store.get(game.instanceId);
  store.put({
    i: game.instanceId,
    p: prev?.p || game.period,
    m: prev?.m || game.mode,
    h: prev?.h || game.hash,
    r: prev?.r?.length ? prev.r : distinctPlayers(game.playerIds).map((id) => [id, game.names?.[id] || ''] as [string, string]),
    t: seconds,
  });
}

/**
 * Resolve complete per-player seconds. Cache hits win. Archive fills the cache.
 * Bungie is used only when archive time is still missing, and only for these over-cap games.
 * Visitor lookups pass no Bungie client, so they never wait on it.
 */
export async function resolveD2PlayerSeconds(
  db: Database,
  games: D2TimeGame[],
  opts?: { store?: PostArchiveStore | null; bungie?: BungieLite | null }
): Promise<Map<string, Record<string, number> | null>> {
  const store = opts?.store === undefined ? d2PostArchiveStore() : opts.store;
  const out = new Map<string, Record<string, number> | null>();
  for (const game of games) {
    out.set(game.instanceId, slimSeconds(store?.get(game.instanceId) || null, distinctPlayers(game.playerIds)));
  }
  const needArchive = games.filter((game) => !out.get(game.instanceId));
  if (needArchive.length) {
    try {
      const archived = await readArchivePlayerSeconds(db, needArchive);
      for (const game of needArchive) {
        const seconds = archived.get(game.instanceId);
        if (!seconds) continue;
        out.set(game.instanceId, seconds);
        remember(store, game, seconds);
      }
    } catch (error) {
      logger.warn('D2 roster times could not be read from the archive', { error: String(error) });
    }
  }
  const bungie = opts?.bungie;
  if (!bungie) return out;
  const missing = games.filter((game) => !out.get(game.instanceId));
  let failuresInARow = 0;
  await mapPool(missing, BUNGIE_PARALLEL, async (game) => {
    if (failuresInARow >= BUNGIE_FAILURE_LIMIT) return;
    try {
      const raw = await bungie.get(`https://stats.bungie.net/Platform/Destiny2/Stats/PostGameCarnageReport/${game.instanceId}/`);
      failuresInARow = 0;
      const slim = slimFromBungie(game.instanceId, raw);
      out.set(game.instanceId, slimSeconds(slim, distinctPlayers(game.playerIds)));
      store?.put(slim);
    } catch (error) {
      // A report Bungie no longer has is an answer, not an outage. Bungie sends it as HTTP 500.
      const { status, errorStatus } = error as { status?: number; errorStatus?: string };
      if (errorStatus === 'DestinyPGCRNotFound') failuresInARow = 0;
      else if (status === -1 || status === 429 || Number(status) >= 500) failuresInARow++;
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
