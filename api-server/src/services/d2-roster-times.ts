/**
 * Per-player D2 seconds for over-cap raid/dungeon games.
 * Source order: shared slim cache, detail archive roots, then Bungie PGCR.
 * Missing time is left missing. Whole-activity duration is never used as a player's time.
 */
import fs from 'fs';
import path from 'path';
import { Database } from 'duckdb-async';
import { logger } from '../utils/logger';
import { parseInstanceId, type RootIdRange } from '../utils/root-id-range';
import { BungieLite, PostArchiveStore, SlimPgcr, slimFromBungie } from './post-archive';
import { distinctPlayers, secondsComplete, sumPlayerSeconds, validMembershipId } from './d2-roster-caps';

const ARCHIVE_PARALLEL = 3;
const BUNGIE_PARALLEL = 4;
/** Wall-clock limit for finding player times in one summary build. Games left over stay pending and retry later. */
export const D2_CAP_TIME_BUDGET_MS = 60_000;
/** Same limit for a visitor lookup, which must not hold up the page. */
export const D2_CAP_TIME_LOOKUP_BUDGET_MS = 10_000;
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

/** A detail root and the instance ids it holds. `range` is null when the root's files do not prove one. */
export interface D2DetailRoot { root: string; range: RootIdRange | null }

function savedDetailRoots(): { roots: string[]; ranges: Record<string, { min?: unknown; max?: unknown }> } {
  const summaryDir = (process.env.PLAYED_WITH_SUMMARY_DIR || '').trim();
  if (!summaryDir) return { roots: [], ranges: {} };
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(summaryDir, DETAIL_ROOTS_FILE), 'utf8'));
    return { roots: Array.isArray(saved?.roots) ? uniqueRoots(saved.roots.map(String)) : [], ranges: saved?.ranges || {} };
  } catch {
    return { roots: [], ranges: {} };
  }
}

/**
 * The API is configured with the detail roots; the summary worker is not. Both already share
 * PLAYED_WITH_SUMMARY_DIR, so the API records its roots there and the worker reads them.
 * `ranges` are the instance-id ranges the API read from each root's parquet footers.
 */
export function publishD2DetailRoots(
  summaryDir: string,
  roots: Array<string | undefined>,
  ranges: ReadonlyMap<string, RootIdRange> = new Map()
): void {
  const list = uniqueRoots(roots);
  if (!summaryDir || !list.length) return;
  const known: Record<string, { min: string; max: string }> = {};
  for (const root of list) {
    const range = ranges.get(root);
    if (range) known[path.resolve(root)] = { min: String(range.min), max: String(range.max) };
  }
  const file = path.join(summaryDir, DETAIL_ROOTS_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(summaryDir, { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify({ roots: uniqueRoots(list.map((r) => path.resolve(r))), ranges: known }));
  fs.renameSync(tmp, file);
}

/** Detail roots: this process's own settings, else the roots the API published. Ranges are always the published ones. */
export function d2DetailRoots(): D2DetailRoot[] {
  const own = uniqueRoots([
    process.env.GAP_INDEX_SORTED_ROOT,
    process.env.GAP_INDEX_ROOT,
    ...(process.env.GAP_INDEX_EXTRA_ROOTS || '').split(';'),
  ]);
  const saved = savedDetailRoots();
  return (own.length ? own : saved.roots).map((root) => {
    const r = saved.ranges[path.resolve(root)];
    const min = parseInstanceId(String(r?.min ?? '')); const max = parseInstanceId(String(r?.max ?? ''));
    return { root, range: min !== null && max !== null && min <= max ? { min, max } : null };
  });
}

/**
 * Roots to read for one game, best first. A root whose range excludes the id is never read. When a known range
 * holds the id, only those roots are used (narrowest first). Otherwise a root with no known range may hold it.
 */
export function rootsForInstance(instanceId: string, roots: D2DetailRoot[]): string[] {
  const id = parseInstanceId(instanceId);
  if (id === null) return [];
  const holding = roots.filter((r) => r.range && id >= r.range.min && id <= r.range.max);
  if (!holding.length) return roots.filter((r) => !r.range).map((r) => r.root);
  const span = (r: D2DetailRoot) => r.range!.max - r.range!.min;
  return holding.sort((a, b) => (span(a) < span(b) ? -1 : span(a) > span(b) ? 1 : 0)).map((r) => r.root);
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

type ReadHooks = {
  /** Checked before each read. True stops the remaining reads. */
  stop?: () => boolean;
  /** Called as soon as every player of a game has a time. */
  onGame?: (instanceId: string, seconds: Record<string, number>) => void;
  /** Called after each bucket file. */
  onRead?: () => void;
};

/**
 * Read all wanted games held by one root. Each bucket file is read by one query covering every game and player in it.
 * A bucket that cannot be read is skipped, so its games stay missing.
 */
async function readRoot(
  db: Database, root: string, games: D2TimeGame[], buckets: Map<string, number>, hooks: ReadHooks,
  resolved: (game: D2TimeGame, seconds: Record<string, number>) => void
): Promise<void> {
  const wanted = new Map<number, { members: Map<string, Set<string>>; games: Set<D2TimeGame> }>();
  for (const game of games) {
    for (const mid of distinctPlayers(game.playerIds)) {
      const bucket = buckets.get(mid);
      if (bucket == null) continue;
      let w = wanted.get(bucket);
      if (!w) { w = { members: new Map(), games: new Set() }; wanted.set(bucket, w); }
      const iids = w.members.get(mid) || new Set<string>();
      iids.add(game.instanceId);
      w.members.set(mid, iids);
      w.games.add(game);
    }
  }
  const jobs = [...wanted]
    .map(([bucket, w]) => ({ ...w, file: path.join(root, `mid_bucket=${bucket}`, 'instances.parquet').replace(/\\/g, '/') }))
    .filter((job) => fs.existsSync(job.file));
  const readsLeft = new Map<string, number>();
  for (const job of jobs) for (const g of job.games) readsLeft.set(g.instanceId, (readsLeft.get(g.instanceId) || 0) + 1);
  const entries = new Map<string, TimeEntry[]>();
  const seen = new Set<string>();
  let failed = 0;
  await mapPool(jobs, ARCHIVE_PARALLEL, async (job) => {
    if (hooks.stop?.()) return;
    // Files are ordered by membership_id. One equality per member lets DuckDB skip nearly every row group.
    // A plain instance_id IN (...) reads the whole file: about 1.6 s against 0.06 s on a real 16-17B bucket.
    // Quoted ids compare natively whether the column is text or a number.
    const sql = [...job.members].map(([mid, iids]) => `
      SELECT CAST(membership_id AS VARCHAR) AS mid, CAST(instance_id AS VARCHAR) AS iid,
             CAST(character_id AS VARCHAR) AS cid, duration_seconds AS secs
      FROM read_parquet(${sqlText(job.file)})
      WHERE membership_id = ${sqlText(mid)} AND instance_id IN (${[...iids].map(sqlText).join(',')})`).join(' UNION ALL ');
    let rows: Array<{ mid: string; iid: string; cid: string | null; secs: number | bigint | null }>;
    try {
      rows = await db.all(sql) as typeof rows;
    } catch (error) {
      if (!hooks.stop?.()) {
        failed++;
        logger.debug('D2 roster time bucket read failed', { error: String(error) });
      }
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
    for (const game of job.games) {
      const left = readsLeft.get(game.instanceId)! - 1;
      readsLeft.set(game.instanceId, left);
      if (left > 0) continue;
      const summed = sumPlayerSeconds(entries.get(game.instanceId) || []);
      if (secondsComplete(distinctPlayers(game.playerIds), summed)) resolved(game, summed);
    }
    hooks.onRead?.();
  });
  if (failed) logger.warn('Some D2 roster time reads failed; those games fall through to the next source', { failed, reads: jobs.length });
}

/**
 * Read per-player seconds from the detail roots.
 * instances.parquet duration_seconds is Bungie timePlayedSeconds for that character entry, not activity duration.
 * Checked against Bungie on games from 0.8B to 16.9B, including raid 4814738914: all 19 entries matched
 * timePlayedSeconds while activityDurationSeconds was 15120 on every entry.
 * Each game is read from the root that holds its instance id. If two ranges overlap, only games the first root
 * did not resolve go on to the second, so a game stored in both is not summed twice.
 */
export async function readArchivePlayerSeconds(
  db: Database,
  games: D2TimeGame[],
  hooks: ReadHooks = {}
): Promise<Map<string, Record<string, number> | null>> {
  const out = new Map<string, Record<string, number> | null>(games.map((g) => [g.instanceId, null]));
  const roots = d2DetailRoots();
  const plan = new Map(games.map((g) => [g.instanceId, rootsForInstance(g.instanceId, roots)]));
  if (![...plan.values()].some((r) => r.length)) return out;
  const buckets = await bucketsOf(db, distinctPlayers(games.flatMap((g) => g.playerIds)));
  for (let turn = 0; !hooks.stop?.(); turn++) {
    const byRoot = new Map<string, D2TimeGame[]>();
    for (const game of games) {
      const root = plan.get(game.instanceId)![turn];
      if (!root || out.get(game.instanceId)) continue;
      byRoot.set(root, [...(byRoot.get(root) || []), game]);
    }
    if (!byRoot.size) break;
    for (const [root, list] of byRoot) {
      await readRoot(db, root, list, buckets, hooks, (game, seconds) => {
        out.set(game.instanceId, seconds);
        hooks.onGame?.(game.instanceId, seconds);
      });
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

/** Resolves when `work` ends or the deadline passes, whichever is first. True when the work finished. */
async function untilDeadline(work: Promise<unknown>, deadline: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeUp = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now())); });
  try { return await Promise.race([work.then(() => true), timeUp]); } finally { clearTimeout(timer); }
}

/**
 * Fetch reports from Bungie into the shared cache until the deadline. No new request starts after it.
 * A report that arrives late is still cached for the next build.
 */
export async function fetchBungieTimes(
  bungie: BungieLite,
  store: PostArchiveStore | null,
  instanceIds: string[],
  deadline: number,
  onReport: (slim: SlimPgcr) => void = () => undefined
): Promise<void> {
  let failuresInARow = 0;
  let open = true;
  const pool = mapPool(instanceIds, BUNGIE_PARALLEL, async (iid) => {
    if (Date.now() >= deadline || failuresInARow >= BUNGIE_FAILURE_LIMIT) return;
    try {
      const raw = await bungie.get(`https://stats.bungie.net/Platform/Destiny2/Stats/PostGameCarnageReport/${iid}/`);
      failuresInARow = 0;
      const slim = slimFromBungie(iid, raw);
      store?.put(slim);
      if (open) onReport(slim);
    } catch (error) {
      // A report Bungie no longer has is an answer, not an outage. Bungie sends it as HTTP 500.
      const { status, errorStatus } = error as { status?: number; errorStatus?: string };
      if (errorStatus === 'DestinyPGCRNotFound') failuresInARow = 0;
      else if (status === -1 || status === 429 || Number(status) >= 500) failuresInARow++;
    }
  });
  await untilDeadline(pool, deadline);
  open = false;
}

/** Archive reads on their own DuckDB, so running out of time can cancel them without touching the roster scan. */
async function readArchiveUntil(games: D2TimeGame[], deadline: number, hooks: ReadHooks): Promise<void> {
  const db = await Database.create(':memory:');
  let open = true;
  const work = (async () => {
    try {
      await db.all('SET threads=2');
      await db.all("SET memory_limit='1GB'");
      await readArchivePlayerSeconds(db, games, {
        stop: () => !open || Date.now() >= deadline,
        onGame: (iid, seconds) => { if (open) hooks.onGame?.(iid, seconds); },
        onRead: () => { if (open) hooks.onRead?.(); },
      });
    } catch (error) {
      if (open) logger.warn('D2 roster times could not be read from the archive', { error: String(error) });
    }
  })();
  const finished = await untilDeadline(work, deadline);
  open = false;
  if (finished) { await db.close(); return; }
  db.get_ddb_internal().interrupt();
  void work.then(() => db.close()).catch(() => undefined);
}

/**
 * Resolve complete per-player seconds. Cache hits win. Archive fills the cache.
 * Bungie is used only when archive time is still missing, and only for these over-cap games.
 * Visitor lookups pass no Bungie client, so they never wait on it.
 * Stops at `budgetMs`. Games not resolved by then come back null and everything found so far is cached.
 */
export async function resolveD2PlayerSeconds(
  games: D2TimeGame[],
  opts?: {
    store?: PostArchiveStore | null; bungie?: BungieLite | null; budgetMs?: number;
    /** Games resolved so far, out of the games that were not cached. */
    onProgress?: (done: number, total: number) => void;
  }
): Promise<Map<string, Record<string, number> | null>> {
  const deadline = Date.now() + (opts?.budgetMs ?? D2_CAP_TIME_BUDGET_MS);
  const store = opts?.store === undefined ? d2PostArchiveStore() : opts.store;
  const out = new Map<string, Record<string, number> | null>();
  // Bungie already answered for these, but its report does not cover the whole roster. Asking again changes nothing.
  const answered = new Set<string>();
  for (const game of games) {
    const cached = store?.get(game.instanceId) || null;
    const seconds = slimSeconds(cached, distinctPlayers(game.playerIds));
    out.set(game.instanceId, seconds);
    if (!seconds && cached?.t) answered.add(game.instanceId);
  }
  const todo = new Map(games.filter((game) => !out.get(game.instanceId)).map((game) => [game.instanceId, game]));
  if (!todo.size) return out;
  let done = 0;
  const report = () => opts?.onProgress?.(done, todo.size);
  report();
  if (Date.now() < deadline) {
    await readArchiveUntil([...todo.values()], deadline, {
      onGame: (iid, seconds) => {
        out.set(iid, seconds);
        done++;
        remember(store, todo.get(iid)!, seconds);
      },
      onRead: report,
    });
  }
  const missing = [...todo.keys()].filter((iid) => !out.get(iid) && !answered.has(iid));
  if (opts?.bungie && missing.length && Date.now() < deadline) {
    await fetchBungieTimes(opts.bungie, store, missing, deadline, (slim) => {
      const seconds = slimSeconds(slim, distinctPlayers(todo.get(slim.i)!.playerIds));
      if (seconds) { out.set(slim.i, seconds); done++; }
      report();
    });
  }
  if (done < todo.size) logger.info('Some D2 over-cap player times are still pending', { resolved: done, games: todo.size });
  return out;
}
