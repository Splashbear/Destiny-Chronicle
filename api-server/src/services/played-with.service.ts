import { D1_SOCIAL_ACTIVITY_HASHES, D2_SOCIAL_ACTIVITY_HASHES } from '../utils/social-hubs';
import * as fs from 'fs';
import * as path from 'path';
import { Database } from '../utils/duckdb';
import { logger } from '../utils/logger';
import { currentD1Capture, currentD1Timing, D1Capture, D1BuildTiming, elapsedMs, traceD1Reads, withD1Capture, withD1Timing } from '../utils/d1-played-with-timing';
import {
  D1IndexManifest,
  d1IndexBucket,
  d1IndexFilterKey,
  readD1IndexManifest,
} from './d1-partner-index';
import {
  d1CoverageCaveat,
  d1CoverageEndFromRoots,
  d1MaxInstanceId,
  filterExistingRoots,
  parseRootList,
} from '../utils/d1-roots';
import { decideD2Roster, distinctPlayers, needsPlayerTimes } from './d2-roster-caps';
import { D2_CAP_TIME_BUDGET_MS, D2_CAP_TIME_LOOKUP_BUDGET_MS, resolveD2PlayerSeconds, type D2TimeGame } from './d2-roster-times';
import { BungieLite, bungieKey } from './post-archive';

/**
 * Played With reader over two band layouts (both `<root>/iid_band=N/*.parquet`, N = instance_id / 1e6):
 *  - legacy  (instance ids below splitIid): string ids, has display_name + team.
 *  - compact (splitIid .. compactMaxIid): shrunk numeric ids, no display_name / team.
 *    Built per 10M source file; a band is only read when that file's done marker exists.
 * Instances outside covered bands are reported as uncovered so the client falls back to Bungie.
 */

export const BAND_SIZE = 1_000_000;
export const SOURCE_FILE_SPAN = 10_000_000;

export interface PlayedWithConfig {
  legacyRoot: string;
  compactRoot: string;
  compactDoneDir: string;
  splitIid: number;
  compactMaxIid: number;
  threads: number;
  memoryLimit: string;
  /** DuckDB spill directory; must be on a data drive (never the server's working directory). */
  tempDir?: string;
  /** games containing any of these membership ids are skipped (bots). */
  excludeIds?: string[];
  /**
   * Minimal index (instance_id, membership_id, period, activity_hash, mode) converted from both ranges.
   * Layout: <minRoot>/{legacy,compact}/by_iid_1m/iid_band=N/*.parquet, done markers <minRoot>/markers/{legacy,compact}/N.json.
   * A band with a marker is read from here; other bands fall back to the original roots.
   */
  minRoot?: string;
  /** Name-range table (mid BIGINT, name, first_seen, last_seen) parquet file(s) or glob; fills names for every partner. */
  nameTable?: string;
  /** D1 played-with root: pw/iid_band=N/pw.parquet (first of d1Roots; back-compat). */
  d1Root?: string;
  /** D1 played-with roots (one per billion; cap is root count × 1B). Shared boundary bands are read from every root that has them. */
  d1Roots?: string[];
  /** Precomputed D1 rosters bucketed by membership id (build-d1-partner-index). */
  d1PartnerIndexRoot?: string;
  /** Time limit for finding over-cap D2 player times in one summary build (default D2_CAP_TIME_BUDGET_MS). */
  capTimeBudgetMs?: number;
}

/**
 * Name-table sources for a set of membership ids. A directory holding b=NN.parquet files is treated as
 * bucketed by mid % (number of buckets): each id maps to its one bucket file. Anything else (file or glob)
 * is read as-is for every id. Returns [read_parquet argument, ids] pairs.
 */
export function nameTableGroups(nameTable: string, mids: string[]): Array<[string, string[]]> {
  const lit = (p: string) => `'${p.replace(/\\/g, '/').replace(/'/g, "''")}'`;
  let buckets: string[] = [];
  try {
    if (fs.statSync(nameTable).isDirectory()) buckets = fs.readdirSync(nameTable).filter((f) => /^b=\d+\.parquet$/.test(f));
  } catch { /* glob or missing: not a directory */ }
  if (!buckets.length) return [[lit(nameTable), mids]];
  const n = BigInt(buckets.length);
  const out = new Map<string, string[]>();
  for (const id of mids) {
    const b = Number(BigInt(id) % n);
    const f = path.join(nameTable, `b=${String(b).padStart(2, '0')}.parquet`);
    if (!fs.existsSync(f)) continue;
    if (!out.has(f)) out.set(f, []);
    out.get(f)!.push(id);
  }
  return [...out].map(([f, ids]) => [lit(f), ids]);
}

export const PRIVATE_GUARDIAN = 'Private Guardian';

export function loadPlayedWithConfig(env: NodeJS.ProcessEnv = process.env): PlayedWithConfig | null {
  const legacyRoot = (env.PLAYED_WITH_LEGACY_ROOT || env.PLAYED_WITH_ROOT || '').trim();
  const compactRoot = (env.PLAYED_WITH_COMPACT_ROOT || '').trim();
  const d1Roots = parseRootList(env.D1_PLAYED_WITH_ROOTS, env.D1_PLAYED_WITH_ROOT);
  const d1Root = d1Roots[0] || '';
  if (!legacyRoot && !compactRoot && !(env.PLAYED_WITH_MIN_ROOT || '').trim() && !d1Roots.length) return null;
  const compactDoneDir = (env.PLAYED_WITH_COMPACT_DONE_DIR || '').trim()
    || (compactRoot ? path.join(path.dirname(compactRoot), '_w38_state', 'done') : '');
  return {
    legacyRoot,
    compactRoot,
    compactDoneDir,
    splitIid: Number(env.PLAYED_WITH_SPLIT_IID || 10_000_000_000),
    compactMaxIid: Number(env.PLAYED_WITH_COMPACT_MAX_IID || 16_000_000_000),
    threads: Math.max(1, parseInt(env.PLAYED_WITH_DUCKDB_THREADS || '2', 10) || 2),
    memoryLimit: (env.PLAYED_WITH_DUCKDB_MEMORY || '2GB').replace(/'/g, ''),
    tempDir: (env.PLAYED_WITH_DUCKDB_TEMP_DIR || '').trim() || defaultTempDir(compactRoot || legacyRoot || d1Root || path.join((env.PLAYED_WITH_MIN_ROOT || '').trim(), 'x')),
    excludeIds: [...new Set([...KNOWN_BOT_IDS, ...(env.PLAYED_WITH_EXCLUDE_IDS || '').split(',').map((x) => x.trim()).filter((x) => /^\d+$/.test(x))])],
    minRoot: (env.PLAYED_WITH_MIN_ROOT || '').trim() || undefined,
    nameTable: (env.PLAYED_WITH_NAME_TABLE || '').trim() || undefined,
    d1Root: d1Root || undefined,
    d1Roots: d1Roots.length ? d1Roots : undefined,
    d1PartnerIndexRoot: (env.D1_PLAYED_WITH_INDEX_ROOT || '').trim() || undefined,
  };
}

/** Default spill dir: next to the index on its data drive, e.g. <index parent>/_duckdb_tmp. */
export function defaultTempDir(root: string): string {
  return path.join(path.dirname(path.resolve(root)), '_duckdb_tmp');
}

/** Done-marker stem for the 10M source file that holds a band, e.g. band 10003 -> "10000000000-10010000000". */
export function sourceStemForBand(band: number): string {
  const lo = Math.floor((band * BAND_SIZE) / SOURCE_FILE_SPAN) * SOURCE_FILE_SPAN;
  return `${lo}-${lo + SOURCE_FILE_SPAN}`;
}

export interface BandPlan {
  legacy: Map<number, string[]>;
  compact: Map<number, string[]>;
  /** bands served from the minimal index (either range). */
  minimal: Map<number, string[]>;
  /** D1 bands (instance_id < 1B, from D1 pw index). */
  d1: Map<number, string[]>;
  /** instance ids we cannot answer from the index (unfinished band, above range, no root). */
  uncovered: string[];
  uncoveredReasons: Record<string, number>;
  /** Per-instance reason, used to keep incremental D1 coverage exact. */
  uncoveredById?: Map<string, string>;
}

export function planBands(
  instanceIds: Iterable<string>,
  cfg: Pick<PlayedWithConfig, 'legacyRoot' | 'compactRoot' | 'splitIid' | 'compactMaxIid' | 'd1Root' | 'd1Roots'>,
  compactDoneStems: ReadonlySet<string>,
  minimalBands: ReadonlySet<number> = new Set(),
  game?: 'D1' | 'D2'
): BandPlan {
  const plan: BandPlan = { legacy: new Map(), compact: new Map(), minimal: new Map(), d1: new Map(), uncovered: [], uncoveredReasons: {} };
  const miss = (id: string, why: string) => {
    plan.uncovered.push(id);
    plan.uncoveredReasons[why] = (plan.uncoveredReasons[why] || 0) + 1;
    if (game === 'D1') {
      if (!plan.uncoveredById) plan.uncoveredById = new Map();
      plan.uncoveredById.set(id, why);
    }
  };
  const push = (m: Map<number, string[]>, band: number, id: string) => {
    const l = m.get(band);
    if (l) l.push(id); else m.set(band, [id]);
  };
  const d1RootCount = (cfg.d1Roots && cfg.d1Roots.length) ? cfg.d1Roots.length : (cfg.d1Root ? 1 : 0);
  const d1Max = d1MaxInstanceId(d1RootCount);
  for (const id of new Set(instanceIds)) {
    const n = Number(id);
    if (!Number.isFinite(n) || n <= 0) { miss(id, 'invalid'); continue; }
    const band = Math.floor(n / BAND_SIZE);
    // D1 never falls through to D2 minimal, legacy, or compact roots. Games outside D1 roots stay uncovered.
    if (game === 'D1') {
      if (n > 0 && n <= d1Max && d1RootCount > 0) push(plan.d1, band, id);
      else miss(id, n > d1Max ? 'above_d1_archive' : 'no_d1_root');
      continue;
    }
    if (n < cfg.compactMaxIid && minimalBands.has(band)) {
      push(plan.minimal, band, id);
    } else if (n < cfg.splitIid) {
      if (cfg.legacyRoot) push(plan.legacy, band, id); else miss(id, 'no_legacy_root');
    } else if (n < cfg.compactMaxIid) {
      if (!cfg.compactRoot) miss(id, 'no_compact_root');
      else if (!compactDoneStems.has(sourceStemForBand(band))) miss(id, 'band_not_built');
      else push(plan.compact, band, id);
    } else {
      miss(id, 'above_index');
    }
  }
  return plan;
}

export interface PlayerInstance {
  instanceId: string;
  durationSeconds: number;
  period?: string;
  /** Which looked-up account this game came from (for account-specific sortBy before LIMIT). */
  sourceMembershipId?: string;
}

export interface PartnerRow {
  membershipId: string;
  displayName: string;
  activitiesTogether: number;
  timeTogetherSeconds: number;
  /** Earliest shared game period (ISO). */
  firstPlayedTogether?: string;
  /** Earliest shared instance id. */
  firstInstanceId?: string;
  lastPlayedTogether?: string;
  /** most recent shared instance (used to fill missing names from the PGCR). */
  lastInstanceId?: string;
  /** where displayName came from; 'private' = no name anywhere (shown as Private Guardian). */
  nameSource?: 'index' | 'name_table' | 'pgcr' | 'bungie' | 'private';
}

export interface PlayedWithCoverage {
  complete: boolean;
  totalInstances: number;
  coveredInstances: number;
  uncoveredInstances: number;
  uncoveredReasons: Record<string, number>;
  legacyBands: number;
  compactBands: number;
  minimalBands: number;
  d1Bands: number;
  d1CoverageCaveat?: string;
  bungie?: string;
  bungieGames?: number;
  bungieMissing?: number;
  /** Over-cap raid/dungeon games whose player times are not known yet. Their partners are not counted. */
  d2PendingCaps?: number;
}

/** Collects raw rows for a summary build. `bungie` is the client used for missing over-cap times. */
interface RawScan { rows?: unknown[][]; pendingCaps?: string[]; decidedGames?: string[]; capTimeMs?: number; bungie: BungieLite | null }

export interface PlayedWithResult {
  partners: PartnerRow[];
  coverage: PlayedWithCoverage;
  /** Distinct partner count before LIMIT (from the same grouped CTE). */
  totalPartners?: number;
}

export type NameResolver = (instanceId: string, membershipId: string, game?: 'D1' | 'D2') => Promise<string | null>;
export type D1BatchNameResolver = (requests: Array<{ instanceId: string; membershipId: string }>) => Promise<Array<string | null>>;

function bandFiles(root: string, band: number): string[] {
  const dir = path.join(root, `iid_band=${band}`);
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.parquet')).map((f) => path.join(dir, f).replace(/\\/g, '/'));
  } catch {
    return [];
  }
}

/** Both formats normalized to ISO-8601 UTC 'YYYY-MM-DDTHH:MM:SSZ' so max()/arg_max compare correctly. */
const PERIOD_LEGACY = `strftime(CAST(replace(replace(CAST(period AS VARCHAR), 'T', ' '), 'Z', '') AS TIMESTAMP), '%Y-%m-%dT%H:%M:%SZ')`;
const PERIOD_COMPACT = `strftime(CAST(period AS TIMESTAMP), '%Y-%m-%dT%H:%M:%SZ')`;

/**
 * Social hubs are excluded from Played With with the same lists activity counts use.
 * D2: D2_SOCIAL_ACTIVITY_HASHES in any stored mode, or mode 40.
 * D1: D1_SOCIAL_ACTIVITY_HASHES in any stored mode, or mode 40.
 * Never mode 0 alone. D1 band reads use only the D1 list; D2 band reads use only the D2 list.
 * Both band formats carry mode + activity_hash per row, so this also covers accounts found
 * only in 10-16B (no mode in their activity list) — those bands are still read, the hub rows
 * are dropped in the scan.
 */
export function hubClauseFor(game: 'D1' | 'D2'): string {
  const hashes = game === 'D1' ? D1_SOCIAL_ACTIVITY_HASHES : D2_SOCIAL_ACTIVITY_HASHES;
  return ` AND NOT (
  COALESCE(mode, -1) = 40
  OR activity_hash IN (${[...hashes].join(',')})
)`;
}

/** D2 Played With scan. D1 scans use hubClauseFor('D1'). */
export const HUB_CLAUSE = hubClauseFor('D2');

/**
 * Oversized games (checkpoint-bot lobbies, Bungie mega-PGCRs) are dropped from Played With only.
 * Raids are 6-player; roster rows are per character, so up to 6 players x 3 characters = 18 rows.
 * The 12-person raid glitch (2021-02-26 .. 2021-03-16 UTC) is kept: cap 36 (12 x 3) in that window.
 * Dungeons are 3-player: more than 9 rows (3 x 3) is skipped; in the glitch window the cap is 18 (6 x 3).
 * Other activity types are not capped here (they only lose games that contain an excluded bot).
 * D1 applies these to rows. D2 applies them to distinct players, and drops any lobby past D2_MAX_LOBBY_PLAYERS.
 */
export {
  RAID_MODE,
  RAID_ROW_CAP,
  GLITCH_RAID_ROW_CAP,
  DUNGEON_MODE,
  DUNGEON_ROW_CAP,
  GLITCH_DUNGEON_ROW_CAP,
  GLITCH_FROM,
  GLITCH_TO_EXCL,
} from './d2-roster-caps';
import {
  DUNGEON_MODE,
  DUNGEON_ROW_CAP,
  GLITCH_DUNGEON_ROW_CAP,
  GLITCH_FROM,
  GLITCH_RAID_ROW_CAP,
  GLITCH_TO_EXCL,
  RAID_MODE,
  RAID_ROW_CAP,
} from './d2-roster-caps';

/** D1 partner-index filter. Row counts, unchanged, so the published D1 index stays valid. */
export const ROSTER_OK = `NOT (COALESCE(md, -1) = ${RAID_MODE} AND nrows > CASE WHEN per >= '${GLITCH_FROM}' AND per < '${GLITCH_TO_EXCL}' THEN ${GLITCH_RAID_ROW_CAP} ELSE ${RAID_ROW_CAP} END)
  AND NOT (COALESCE(md, -1) = ${DUNGEON_MODE} AND nrows > CASE WHEN per >= '${GLITCH_FROM}' AND per < '${GLITCH_TO_EXCL}' THEN ${GLITCH_DUNGEON_ROW_CAP} ELSE ${DUNGEON_ROW_CAP} END)`;

/** Known checkpoint/carry bot accounts (public accounts named by the site owner); games containing them are skipped. */
export const KNOWN_BOT_IDS: readonly string[] = [
  // Resolved via Bungie GlobalName search (all linked platform memberships).
  '4611686018518440725', '4611686018518935262', // LuckBot9#961
  '4611686018537190973', // luckbot9#8561
  '4611686018540181977', '4611686018540204958', // destinycheckpoints#499
  '4611686018557682779', // DestinyCheckpoints#2859
  '4611686018536692735', '4611686018537888002', // TravelersChosenTeam#8992
  '4611686018555366187', '4611686018555366367', // D2Catalysts#662
];

const sqlStr = (s: string) => `'${s.replace(/'/g, "''")}'`;

/**
 * Real scan progress: archive band batches read so far out of the planned total.
 * In the cap_times stage the counts are over-cap D2 games with known player times, out of those that needed them.
 */
export type ScanProgressFn = (p: { stage: 'scanning' | 'cap_times' | 'ranking'; batchesDone: number; batchesTotal: number }) => void;

type BandRead = { kind: 'legacy' | 'compact' | 'minimal' | 'd1'; files: string[]; ids: string[]; band?: number; indexed?: boolean };

export class PlayedWithService {
  private db: Database | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  private resolveD1Names?: D1BatchNameResolver;

  constructor(private readonly cfg: PlayedWithConfig, private readonly resolveName?: NameResolver) {}

  /** Resolve all D1 fallback names in one batch; results are in the same order as the requests. */
  setD1BatchNameResolver(resolver: D1BatchNameResolver): void {
    this.resolveD1Names = resolver;
    this.d1IndexService?.setD1BatchNameResolver(resolver);
  }

  private minCache: { at: number; bands: Set<number> } | null = null;
  private d1IndexCache: { mtimeMs: number; manifest: D1IndexManifest | null } | null = null;
  private d1IndexService: PlayedWithService | null = null;

  /** Published D1 index, reloaded when the builder publishes a new manifest. */
  private d1IndexManifest(): D1IndexManifest | null {
    const root = this.cfg.d1PartnerIndexRoot;
    if (!root) return null;
    try {
      const st = fs.statSync(path.join(root, 'manifest.json'));
      if (!this.d1IndexCache || this.d1IndexCache.mtimeMs !== st.mtimeMs) {
        this.d1IndexCache = { mtimeMs: st.mtimeMs, manifest: readD1IndexManifest(root) };
      }
      const m = this.d1IndexCache.manifest;
      if (!m) return null;
      const key = d1IndexFilterKey({
        hubClause: hubClauseFor('D1'),
        rosterClause: ROSTER_OK,
        excludeIds: this.cfg.excludeIds || [],
      });
      if (m.filterKey !== key || m.rootCount > this.d1ConfiguredRootCount()) return null;
      return m;
    } catch {
      return null;
    }
  }

  /** Bands with a minimal-index done marker (either range); re-read at most once a minute. */
  readMinimalBands(now = Date.now()): Set<number> {
    if (!this.cfg.minRoot) return new Set();
    if (this.minCache && now - this.minCache.at < 60_000) return this.minCache.bands;
    const bands = new Set<number>();
    for (const kind of ['legacy', 'compact']) {
      try {
        for (const f of fs.readdirSync(path.join(this.cfg.minRoot, 'markers', kind))) {
          if (f.endsWith('.json')) bands.add(Number(f.slice(0, -5)));
        }
      } catch { /* no markers for this range */ }
    }
    this.minCache = { at: now, bands };
    return bands;
  }

  private minimalBandFiles(band: number): string[] {
    const root = this.cfg.minRoot!;
    const kind = band * BAND_SIZE < this.cfg.splitIid ? 'legacy' : 'compact';
    return bandFiles(path.join(root, kind, 'by_iid_1m'), band);
  }

  /** D1 band files from every configured root that exists (union). Band 1000 spans both billions. */
  private d1BandFiles(band: number): string[] {
    const configured = (this.cfg.d1Roots && this.cfg.d1Roots.length)
      ? this.cfg.d1Roots
      : (this.cfg.d1Root ? [this.cfg.d1Root] : []);
    const roots = filterExistingRoots(configured, 'D1 played-with root');
    const files: string[] = [];
    for (const root of roots) {
      files.push(...bandFiles(path.join(root, 'pw'), band));
    }
    return files;
  }

  private d1ConfiguredRootCount(): number {
    if (this.cfg.d1Roots && this.cfg.d1Roots.length) return this.cfg.d1Roots.length;
    return this.cfg.d1Root ? 1 : 0;
  }

  /** True when at least one D1 played-with root is configured (feature available). */
  d1PlayedWithAvailable(): boolean {
    return this.d1ConfiguredRootCount() > 0;
  }

  /** Configured D1 played-with roots (for cache fingerprinting). */
  d1ConfiguredRoots(): string[] {
    if (this.cfg.d1Roots && this.cfg.d1Roots.length) return [...this.cfg.d1Roots];
    return this.cfg.d1Root ? [this.cfg.d1Root] : [];
  }

  /** Coverage note from configured D1 played-with root count (for API / client copy). */
  d1CoverageNote(): string {
    const n = this.d1ConfiguredRootCount();
    const roots = this.d1ConfiguredRoots();
    const end = d1CoverageEndFromRoots(roots);
    return d1CoverageCaveat(n, end);
  }

  /** Done-marker stems currently present (re-read per request so new W38 files appear without restart). */
  readCompactDoneStems(): Set<string> {
    const out = new Set<string>();
    if (!this.cfg.compactDoneDir) return out;
    try {
      for (const f of fs.readdirSync(this.cfg.compactDoneDir)) if (f.endsWith('.json')) out.add(f.slice(0, -5));
    } catch { /* no markers yet */ }
    return out;
  }

  private async getDb(): Promise<Database> {
    if (!this.db) {
      this.db = await Database.create(':memory:');
      await this.db.all(`SET threads=${this.cfg.threads}`);
      await this.db.all(`SET memory_limit='${this.cfg.memoryLimit}'`);
    const tmp = (this.cfg.tempDir || defaultTempDir(this.cfg.compactRoot || this.cfg.legacyRoot || path.join(this.cfg.minRoot || '.', 'x'))).replace(/'/g, '');
    await this.db.all(`SET temp_directory='${tmp.replace(/\\/g, '/')}'`);
    await this.db.all('SET preserve_insertion_order=false');
    }
    return this.db;
  }

  /** One request at a time on the shared connection (temp tables). */
  /** Indexed D1 reads use their own connection and queue, so D1 and D2 builds do not block each other. */
  private separateD1Service(game?: 'D1' | 'D2'): PlayedWithService | null {
    if (game !== 'D1' || !this.cfg.d1PartnerIndexRoot || this.isD1Delegate) return null;
    if (!this.d1IndexService) {
      this.d1IndexService = new PlayedWithService(this.cfg, this.resolveName);
      this.d1IndexService.isD1Delegate = true;
      if (this.resolveD1Names) this.d1IndexService.setD1BatchNameResolver(this.resolveD1Names);
    }
    return this.d1IndexService;
  }

  private isD1Delegate = false;

  async getPartners(selfIds: string[], instances: PlayerInstance[], limit = 500, onProgress?: ScanProgressFn, game?: 'D1' | 'D2', sortBy?: string): Promise<PlayedWithResult> {
    const separate = this.separateD1Service(game);
    if (separate) return separate.getPartners(selfIds, instances, limit, onProgress, game, sortBy);
    const timing = game === 'D1' ? currentD1Timing() : undefined;
    const capture = game === 'D1' ? currentD1Capture() : undefined;
    const queuedAt = performance.now();
    const run = this.queue.then(() => {
      const exec = () => this.getPartnersInner(selfIds, instances, limit, onProgress, undefined, game, sortBy);
      const timed = () => {
        if (!timing) return exec();
        timing.queueWaitMs += elapsedMs(queuedAt);
        return withD1Timing(timing, exec);
      };
      return capture ? withD1Capture(capture, timed) : timed();
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * Per-game rosters for one account's archive games, after every Played With filter (bots, social hubs,
   * raid/dungeon caps, self excluded). Rows are [instanceId, membershipId, displayName|null, period].
   * Used by the per-account summary build so any subset of accounts can be merged later.
   * D2 only: `pendingCaps` are over-cap games still missing player times; `decidedGames` are the games whose
   * roster was read and decided. A game in neither list was not read, so nothing is known about it.
   * `capTimeMs` is how much of the build's time budget the player-time lookup used.
   */
  async scanRosters(selfIds: string[], instances: PlayerInstance[], onProgress?: ScanProgressFn, game?: 'D1' | 'D2', opts?: { bungie?: BungieLite | null }): Promise<{ rows: Array<[string, string, string | null, string | null]>; coverage: PlayedWithCoverage; pendingCaps?: string[]; decidedGames?: string[]; capTimeMs?: number }> {
    const separate = this.separateD1Service(game);
    if (separate) return separate.scanRosters(selfIds, instances, onProgress, game);
    let bungie: BungieLite | null = opts?.bungie ?? null;
    if (game !== 'D1' && opts?.bungie === undefined) {
      const key = bungieKey();
      bungie = key ? new BungieLite(key) : null;
    }
    const out: RawScan = { bungie };
    const run = this.queue.then(() => this.getPartnersInner(selfIds, instances, 1, onProgress, out, game));
    this.queue = run.catch(() => undefined);
    const res = await run;
    const rows = (out.rows || []).map((r) => [String(r[0]), String(r[1]), r[2] == null ? null : String(r[2]), r[3] == null ? null : String(r[3])] as [string, string, string | null, string | null]);
    if (game === 'D1') return { rows, coverage: res.coverage };
    return { rows, coverage: res.coverage, pendingCaps: [...(out.pendingCaps || [])], decidedGames: [...(out.decidedGames || [])], capTimeMs: out.capTimeMs || 0 };
  }

  /**
   * Apply the shared D2 distinct-player rule. Within the cap, every partner stays.
   * Over the cap, times decide a farm drop or which partners count. Missing times stay pending.
   * Lobbies past D2_MAX_LOBBY_PLAYERS are dropped without looking up times.
   * Lookup passes no Bungie client, so a miss stays pending and does not wait on Bungie.
   */
  private async applyD2RosterCaps(
    flat: unknown[][],
    selfIds: string[],
    opts: { bungie: BungieLite | null; budgetMs: number; onProgress?: (done: number, total: number) => void }
  ): Promise<{ rows: unknown[][]; pending: string[]; decided: string[]; capTimeMs: number }> {
    const pending: string[] = [];
    const decided: string[] = [];
    const byGame = new Map<string, unknown[][]>();
    for (const row of flat) {
      const iid = String(row[0]);
      const list = byGame.get(iid) || [];
      list.push(row);
      byGame.set(iid, list);
    }
    const over: D2TimeGame[] = [];
    for (const [iid, rows] of byGame) {
      const mode = Number(rows[0]?.[4]);
      const period = String(rows[0]?.[3] || '');
      if (!needsPlayerTimes(mode, period, Number(rows[0]?.[5]) || 0)) continue;
      const names: Record<string, string> = {};
      for (const row of rows) if (row[2]) names[String(row[1])] = String(row[2]);
      over.push({
        instanceId: iid,
        period,
        mode,
        hash: Number(rows[0]?.[6]) || 0,
        playerIds: distinctPlayers(rows.map((r) => String(r[1]))),
        names,
      });
    }
    const timesStart = Date.now();
    let seconds = new Map<string, Record<string, number> | null>();
    if (over.length) {
      try {
        seconds = await resolveD2PlayerSeconds(over, opts);
      } catch (error) {
        logger.warn('D2 over-cap player times could not be resolved; those games stay pending', { games: over.length, error: String(error) });
        seconds = new Map(over.map((g) => [g.instanceId, null]));
      }
    }
    const capTimeMs = Date.now() - timesStart;
    const bots = new Set(this.cfg.excludeIds || []);
    const kept: unknown[][] = [];
    for (const [iid, rows] of byGame) {
      const mode = Number(rows[0]?.[4]);
      const period = String(rows[0]?.[3] || '');
      const decision = decideD2Roster({
        mode,
        hash: Number(rows[0]?.[6]) || 0,
        period,
        playerIds: distinctPlayers(rows.map((r) => String(r[1]))),
        botIds: bots,
        seconds: seconds.get(iid),
      });
      if (decision.kind === 'pending') {
        pending.push(iid);
        continue;
      }
      decided.push(iid);
      if (decision.kind === 'drop') continue;
      const self = new Set(selfIds.map(String));
      for (const row of rows) {
        if (self.has(String(row[1]))) continue;
        if (decision.partners !== 'all' && !decision.partners.has(String(row[1]))) continue;
        kept.push(row.slice(0, 4));
      }
    }
    return { rows: kept, pending, decided, capTimeMs };
  }

  /** Fill D1 names for a merged incremental summary, with the same rules as a full build. */
  async fillD1Names(partners: PartnerRow[]): Promise<void> {
    const separate = this.separateD1Service('D1');
    if (separate) return separate.fillD1Names(partners);
    const timing = currentD1Timing();
    const queuedAt = performance.now();
    const run = this.queue.then(async () => {
      const exec = async () => {
        if (timing) timing.queueWaitMs += elapsedMs(queuedAt);
        const db = await this.getDb();
        const t0 = performance.now();
        await this.fillFromNameTable(db, partners, 'D1');
        const t1 = performance.now();
        if (timing) timing.nameTableMs += elapsedMs(t0);
        await this.fillMissingNames(partners, 100, 'D1');
        if (timing) timing.nameFallbackMs += elapsedMs(t1);
        for (const p of partners) if (!p.displayName) { p.displayName = PRIVATE_GUARDIAN; p.nameSource = 'private'; }
      };
      return timing ? withD1Timing(timing, exec) : exec();
    });
    this.queue = run.catch(() => undefined);
    await run;
  }

  /** Fill names (name-range table, then archive PGCR) for rows that have none. Leaves unresolved rows blank. */
  async fillNames(partners: PartnerRow[]): Promise<void> {
    const run = this.queue.then(async () => {
      const db = await this.getDb();
      await this.fillFromNameTable(db, partners);
      await this.fillMissingNames(partners);
    });
    this.queue = run.catch(() => undefined);
    await run;
  }

  /** Current coverage of each D1 game, without reading roster data. */
  d1CoveragePlan(mid: string, instances: PlayerInstance[]): { coverage: PlayedWithCoverage; games: Map<string, string> } {
    const capture: D1Capture = { partners: [], games: new Map() };
    const r = withD1Capture(capture, () => this.planPartnerReads([mid], instances, 'D1', undefined));
    return { coverage: r.coverage, games: capture.games };
  }

  private planPartnerReads(selfIds: string[], instances: PlayerInstance[], game?: 'D1' | 'D2', sortBy?: string) {
    const timing: D1BuildTiming | undefined = game === 'D1' ? currentD1Timing() : undefined;
    const planStart = performance.now();
    const durations = new Map<string, number>();
    const sources = new Map<string, Set<string>>();
    for (const i of instances) {
      if (!i.instanceId) continue;
      const id = String(i.instanceId);
      const d = Number(i.durationSeconds) || 0;
      durations.set(id, Math.max(durations.get(id) || 0, d));
      if (i.sourceMembershipId) {
        let set = sources.get(id);
        if (!set) { set = new Set(); sources.set(id, set); }
        set.add(String(i.sourceMembershipId));
      }
    }
    const plan = planBands(durations.keys(), this.cfg, this.readCompactDoneStems(), this.readMinimalBands(), game);
    const sortMid = sortBy && sortBy !== 'total' && /^\d{1,20}$/.test(sortBy) ? sortBy : undefined;

    // Per band: files + this player's ids. Each band is read with its own IN-list so DuckDB
    // can skip row groups by min/max (files are sorted by instance_id); a join would scan whole bands.
    const reads: BandRead[] = [];
    const covered: string[] = [];
    const singleSelf = selfIds.length === 1 && /^\d{1,19}$/.test(String(selfIds[0])) &&
      BigInt(selfIds[0]) <= 9223372036854775807n && String(BigInt(selfIds[0])) === String(selfIds[0]);
    const d1Index = game === 'D1' && singleSelf ? this.d1IndexManifest() : null;
    const d1Roots = this.d1ConfiguredRoots();
    // A newly added root can add rows to an existing band. Scan those bands until the index includes that root.
    const unindexedNewRootBands = new Set<number>();
    if (d1Index && d1Roots.length > d1Index.rootCount) {
      for (let ri = d1Index.rootCount; ri < d1Roots.length; ri++) {
        try {
          for (const d of fs.readdirSync(path.join(d1Roots[ri], 'pw'))) {
            const m = /^iid_band=(\d+)$/.exec(d);
            if (m && d1Index.bands[String(Number(m[1]))] &&
                bandFiles(path.join(d1Roots[ri], 'pw'), Number(m[1])).length) {
              unindexedNewRootBands.add(Number(m[1]));
            }
          }
        } catch { /* root not available */ }
      }
    }
    const collect = (kind: 'legacy' | 'compact' | 'minimal' | 'd1', root: string, m: Map<number, string[]>) => {
      for (const [band, ids] of m) {
        const entry = kind === 'd1' && d1Index && !unindexedNewRootBands.has(band)
          ? d1Index.bands[String(band)] : undefined;
        const files = entry
          ? entry.files.map((f) => path.join(d1Roots[f.root], 'pw', `iid_band=${band}`, f.name).replace(/\\/g, '/'))
          : kind === 'minimal' ? this.minimalBandFiles(band) : kind === 'd1' ? this.d1BandFiles(band) : bandFiles(root, band);
        if (files.length) { reads.push({ kind, files, ids, band, indexed: !!entry }); covered.push(...ids); }
        else {
          plan.uncovered.push(...ids);
          plan.uncoveredReasons.band_missing = (plan.uncoveredReasons.band_missing || 0) + ids.length;
        }
      }
    };
    if (game === 'D1') {
      // D1 reads only D1 roots. Never open D2 minimal, legacy, or compact files.
      collect('d1', '', plan.d1);
    } else {
      collect('legacy', this.cfg.legacyRoot, plan.legacy);
      collect('compact', this.cfg.compactRoot, plan.compact);
      collect('minimal', '', plan.minimal);
      collect('d1', '', plan.d1);
    }
    const capture = game === 'D1' ? currentD1Capture() : undefined;
    if (capture) {
      for (const r of reads) for (const id of r.ids) capture.games.set(id, `covered:${r.kind}`);
      for (const id of plan.uncovered) {
        if (capture.games.has(id)) continue;
        capture.games.set(id, `uncovered:${plan.uncoveredById?.get(id) || 'band_missing'}`);
      }
    }
    if (timing) {
      timing.bands += reads.length;
      for (const r of reads) {
        if (r.indexed) continue;
        for (const f of r.files) {
          timing.bandFiles++;
          try { timing.fileBytes += fs.statSync(f).size; } catch { /* file disappeared; the read reports it */ }
        }
      }
      timing.bandPlanningMs += elapsedMs(planStart);
    }
    
    // D1 archive is incomplete (configured billions only); indexComplete must be false when D1 bands are used.
    const indexComplete = plan.d1.size > 0 ? false : plan.uncovered.length === 0;
    const coverage: PlayedWithCoverage = {
      complete: indexComplete,
      totalInstances: durations.size,
      coveredInstances: covered.length,
      uncoveredInstances: plan.uncovered.length,
      uncoveredReasons: plan.uncoveredReasons,
      legacyBands: plan.legacy.size,
      compactBands: plan.compact.size,
      minimalBands: plan.minimal.size,
      d1Bands: plan.d1.size,
      d1CoverageCaveat: plan.d1.size > 0 ? this.d1CoverageNote() : undefined,
    };
    return { timing, durations, sources, plan, sortMid, reads, covered, d1Index, capture, coverage };
  }

  private async getPartnersInner(selfIds: string[], instances: PlayerInstance[], limit: number, onProgress?: ScanProgressFn, rawOut?: RawScan, game?: 'D1' | 'D2', sortBy?: string): Promise<PlayedWithResult> {
    const { timing, durations, sources, sortMid, reads, covered, d1Index, capture, coverage } =
      this.planPartnerReads(selfIds, instances, game, sortBy);
    if (!covered.length) return { partners: [], coverage, totalPartners: 0 };

    const tStart = Date.now();
    const db = await this.getDb();
    await db.all('DROP TABLE IF EXISTS pw_mine');
    await db.all('DROP TABLE IF EXISTS pw_src');
    await db.all('DROP TABLE IF EXISTS pw_rows');
    await db.all('CREATE TEMP TABLE pw_mine (instance_id BIGINT, duration_seconds INTEGER)');
    await db.all('CREATE TEMP TABLE pw_src (instance_id BIGINT, source_mid VARCHAR)');
    await db.all('CREATE TEMP TABLE pw_rows (instance_id BIGINT, membership_id VARCHAR, display_name VARCHAR, period VARCHAR)');
    for (let i = 0; i < covered.length; i += 2000) {
      const chunk = covered.slice(i, i + 2000).map((id) => `(${BigInt(id)}, ${Math.round(durations.get(id) || 0)})`);
      await db.all(`INSERT INTO pw_mine VALUES ${chunk.join(',')}`);
    }
    if (sortMid) {
      const srcRows: string[] = [];
      for (const id of covered) {
        for (const mid of sources.get(id) || []) srcRows.push(`(${BigInt(id)}, ${sqlStr(mid)})`);
      }
      for (let i = 0; i < srcRows.length; i += 2000) {
        await db.all(`INSERT INTO pw_src VALUES ${srcRows.slice(i, i + 2000).join(',')}`);
      }
    }
    const self = selfIds.length ? selfIds.map((s) => sqlStr(String(s))).join(',') : "''";
    const bots = this.cfg.excludeIds && this.cfg.excludeIds.length
      ? this.cfg.excludeIds.map((s) => sqlStr(String(s))).join(',') : "''";
    const one = (r: BandRead) => {
      const src = `read_parquet([${r.files.map(sqlStr).join(',')}], union_by_name=true)`;
      const inList = r.ids.map((id) => String(BigInt(id))).join(',');
      const legacy = r.kind === 'legacy'; // minimal and d1 read like compact: numeric ids, TIMESTAMP period
      const per = legacy ? PERIOD_LEGACY : PERIOD_COMPACT;
      const name = legacy ? `NULLIF(display_name, '')` : 'CAST(NULL AS VARCHAR)';
      // D1 queries must use the D1 hub rule and must not read a D2 roster file.
      if (game === 'D1' && r.kind !== 'd1') {
        throw new Error('D1 Played With cannot read D2 roster data');
      }
      // Roster rows are one per character (PGCR entries). Window over the whole roster (self included).
      // membership_id '0' rows in the archive are never partners.
      // D1 keeps the original row-count cap. D2 counts distinct players and leaves over-cap
      // raid/dungeon rows for the shared time rule after the scan.
      const rosterFilter = game === 'D1' ? `AND ${ROSTER_OK}` : '';
      const extra = game === 'D1' ? '' : ', md, nplayers, activity_hash';
      return `SELECT iid, mid, nm, per${extra} FROM (
          SELECT CAST(instance_id AS BIGINT) AS iid, CAST(membership_id AS VARCHAR) AS mid, ${name} AS nm, ${per} AS per,
                 mode AS md, activity_hash,
                 count(*) OVER (PARTITION BY instance_id) AS nrows,
                 count(DISTINCT CASE WHEN CAST(membership_id AS VARCHAR) NOT IN ('0', '') THEN CAST(membership_id AS VARCHAR) END) OVER (PARTITION BY instance_id) AS nplayers,
                 bool_or(CAST(membership_id AS VARCHAR) IN (${bots})) OVER (PARTITION BY instance_id) AS hasbot
          FROM ${src} WHERE instance_id IN (${inList})${r.kind === 'd1' ? hubClauseFor('D1') : HUB_CLAUSE}
        ) WHERE ${game === 'D1' ? `mid NOT IN (${self}) AND ` : ''}mid <> '0' AND mid <> '' AND NOT hasbot ${rosterFilter}`;
    };
    let scanReads = reads;
    let indexedRows = 0;
    const indexedReads = reads.filter((r) => r.indexed);
    if (d1Index && indexedReads.length) {
      const indexStart = performance.now();
      onProgress?.({ stage: 'scanning', batchesDone: 0, batchesTotal: 1 });
      try {
        const owner = BigInt(selfIds[0]);
        const bucket = d1IndexBucket(String(owner), d1Index.buckets);
        const segments = new Map<string, number[]>();
        for (const r of indexedReads) {
          const seg = d1Index.bands[String(r.band)].segment;
          if (!segments.has(seg)) segments.set(seg, []);
          segments.get(seg)!.push(r.band!);
        }
        await db.all('DROP TABLE IF EXISTS pw_idx');
        await db.all('CREATE TEMP TABLE pw_idx (instance_id BIGINT, period TIMESTAMP, partners BIGINT[])');
        const indexFiles: string[] = [];
        for (const [seg, bands] of segments) {
          const info = d1Index.segments[seg];
          if (!info) throw new Error('D1 partner index segment missing');
          const rel = info.files[bucket];
          if (rel === undefined) throw new Error('D1 partner index bucket missing');
          if (rel !== null) indexFiles.push(path.join(this.cfg.d1PartnerIndexRoot!, rel).replace(/\\/g, '/'));
          else bands.length = 0;
        }
        await traceD1Reads(db, timing, async () => {
          for (const [seg, bands] of segments) {
            if (!bands.length) continue;
            const rel = d1Index.segments[seg].files[bucket]!;
            const file = path.join(this.cfg.d1PartnerIndexRoot!, rel).replace(/\\/g, '/');
            // With several segments, each band is served by exactly one of them.
            const bandFilter = segments.size > 1
              ? ` AND CAST(floor(r.instance_id / ${BAND_SIZE}) AS BIGINT) IN (${bands.join(',')})`
              : '';
            await db.all(`INSERT INTO pw_idx
              SELECT r.instance_id, r.period, r.partners
              FROM read_parquet(${sqlStr(file)}) r
              WHERE r.owner_id = ${owner}
                AND r.instance_id IN (SELECT instance_id FROM pw_mine)${bandFilter}`);
          }
        });
        if (timing) {
          timing.bandReadMs += elapsedMs(indexStart);
          timing.source = 'index';
          for (const f of indexFiles) {
            timing.bandFiles++;
            try { timing.fileBytes += fs.statSync(f).size; } catch { /* reported by the read */ }
          }
        }
        const collectIndexStart = performance.now();
        await db.all(`INSERT INTO pw_rows
          SELECT instance_id, CAST(unnest(partners) AS VARCHAR), CAST(NULL AS VARCHAR),
                 strftime(period, '%Y-%m-%dT%H:%M:%SZ')
          FROM pw_idx`);
        const count = await db.all('SELECT count(*) AS n FROM pw_rows');
        indexedRows = Number(count[0].n);
        const missing = await db.all(`
          SELECT CAST(m.instance_id AS VARCHAR) AS id
          FROM pw_mine m
          WHERE NOT EXISTS (SELECT 1 FROM pw_idx i WHERE i.instance_id = m.instance_id)`) as Array<{ id: string }>;
        const missingSet = new Set(missing.map((r) => String(r.id)));
        await db.all('DROP TABLE IF EXISTS pw_idx');
        if (timing) {
          timing.collectMs += elapsedMs(collectIndexStart);
          timing.rowsCollected += indexedRows;
        }
        scanReads = [];
        for (const r of reads) {
          if (!r.indexed) { scanReads.push(r); continue; }
          // The original scan counts a requested game even if the account is absent from its roster.
          const ids = r.ids.filter((id) => missingSet.has(String(BigInt(id))));
          if (ids.length) scanReads.push({ ...r, ids, indexed: false });
        }
      } catch (e) {
        logger.warn('D1 partner index read failed; scanning D1 bands', { error: String(e) });
        await db.all('DROP TABLE IF EXISTS pw_idx');
        await db.all('DELETE FROM pw_rows');
        indexedRows = 0;
        scanReads = reads.map((r) => ({ ...r, indexed: false }));
        if (timing) timing.source = 'none';
      }
      if (timing) {
        for (const r of scanReads) {
          const original = reads.find((x) => x.kind === r.kind && x.band === r.band && x.files === r.files);
          if (original?.indexed) {
            for (const f of r.files) {
              timing.bandFiles++;
              try { timing.fileBytes += fs.statSync(f).size; } catch { /* reported by the read */ }
            }
          }
        }
      }
    }

    // Small batches on parallel connections: one big UNION ALL plans every read_parquet serially.
    const batches: BandRead[][] = [];
    for (let i = 0; i < scanReads.length; i += 20) batches.push(scanReads.slice(i, i + 20));
    // An indexed read is itself one completed unit of scanning work.
    const indexUnits = d1Index && indexedReads.length ? 1 : 0;
    const conns = await Promise.all(Array.from({ length: Math.min(this.cfg.threads, batches.length) }, () => db.connect()));
    let next = 0;
    let done = 0;
    onProgress?.({ stage: 'scanning', batchesDone: indexUnits, batchesTotal: batches.length + indexUnits });
    const collected: unknown[][] = [];
    const scanStart = performance.now();
    await traceD1Reads(db, timing, () => Promise.all(conns.map(async (c) => {
      while (next < batches.length) {
        const b = batches[next++];
        const res = await c.all(b.map(one).join(' UNION ALL '));
        collected.push(res.map((r: Record<string, unknown>) => Object.values(r)));
        done += 1;
        onProgress?.({ stage: 'scanning', batchesDone: done + indexUnits, batchesTotal: batches.length + indexUnits });
      }
    })));
    await Promise.all(conns.map((c) => c.close()));
    if (timing) {
      timing.bandReadMs += elapsedMs(scanStart);
      if (scanReads.length) {
        timing.source = timing.source === 'index' || timing.source === 'mixed' ? 'mixed' : 'scan';
      }
    }
    const collectStart = performance.now();
    let flat = collected.flat() as unknown[][];
    if (game !== 'D1') {
      // Summary scans may fill missing times from Bungie. User-facing lookup stays on cache and archive.
      const budgetMs = this.cfg.capTimeBudgetMs ?? D2_CAP_TIME_BUDGET_MS;
      const capped = await this.applyD2RosterCaps(flat, selfIds, {
        bungie: rawOut?.bungie ?? null,
        budgetMs: rawOut ? budgetMs : Math.min(budgetMs, D2_CAP_TIME_LOOKUP_BUDGET_MS),
        onProgress: (n, total) => onProgress?.({ stage: 'cap_times', batchesDone: n, batchesTotal: total }),
      });
      flat = capped.rows;
      if (rawOut) {
        rawOut.pendingCaps = capped.pending;
        rawOut.decidedGames = capped.decided;
        rawOut.capTimeMs = capped.capTimeMs;
      } else if (capped.pending.length) {
        coverage.d2PendingCaps = capped.pending.length;
        coverage.complete = false;
      }
    }
    onProgress?.({ stage: 'ranking', batchesDone: done + indexUnits, batchesTotal: batches.length + indexUnits });
    if (rawOut) {
      if (indexedRows > 0) {
        const indexed = await db.all('SELECT instance_id, membership_id, display_name, period FROM pw_rows');
        rawOut.rows = [...indexed.map((r: Record<string, unknown>) => Object.values(r)), ...flat];
      } else rawOut.rows = flat;
      return { partners: [], coverage };
    }
    for (let i = 0; i < flat.length; i += 5000) {
      const vals = flat.slice(i, i + 5000).map(([iid, mid, name, per]) =>
        `(${String(iid)}, ${sqlStr(String(mid))}, ${name == null ? 'NULL' : sqlStr(String(name))}, ${per == null ? 'NULL' : sqlStr(String(per))})`);
      if (vals.length) await db.all(`INSERT INTO pw_rows VALUES ${vals.join(',')}`);
    }
    const tRead = Date.now();
    if (timing) {
      timing.collectMs += elapsedMs(collectStart);
      timing.rowsCollected += flat.length;
    }
    const aggStart = performance.now();
    const requestedLimit = Math.max(1, Math.min(5000, Math.floor(limit)));
    // Incremental D1 summaries keep every partner aggregate; the response is still cut to the ceiling.
    const lim = capture ? 2147483647 : requestedLimit;
    // Account-specific sortBy ranks by that source account's shared games before LIMIT (mergeAccounts parity).
    // total_partners is the distinct count from the same CTE (not limited), so truncated is honest.
    // D1: break ties the same way on full and incremental builds, including at the partner cutoff.
    // HUGEINT keeps numeric id order; a plain string sort would put "9" after "10".
    const d1TieBreak = game === 'D1'
      ? ", nullif(first_period, '') ASC NULLS LAST, try_cast(membership_id AS HUGEINT) ASC NULLS LAST, membership_id ASC"
      : '';
    const sql = sortMid ? `
      WITH shared AS (SELECT r.*, m.duration_seconds FROM pw_rows r JOIN pw_mine m USING (instance_id)),
      per_inst AS (
        SELECT membership_id, instance_id, any_value(duration_seconds) AS d, max(period) AS period,
               max(display_name) FILTER (WHERE display_name IS NOT NULL) AS name
        FROM shared GROUP BY membership_id, instance_id
      ),
      agg AS (
        SELECT membership_id, count(*) AS n, sum(d) AS t,
               min(period) AS first_period, max(period) AS last_period,
               arg_max(name, period) FILTER (WHERE name IS NOT NULL) AS name,
               CAST(arg_min(instance_id, (period, instance_id)) AS VARCHAR) AS first_iid,
               CAST(arg_max(instance_id, (period, instance_id)) AS VARCHAR) AS last_iid
        FROM per_inst GROUP BY membership_id
      ),
      sort_n AS (
        SELECT p.membership_id, count(*) AS sn
        FROM per_inst p
        INNER JOIN pw_src s ON p.instance_id = s.instance_id
        WHERE s.source_mid = ${sqlStr(sortMid)}
        GROUP BY p.membership_id
      ),
      ranked AS (
        SELECT a.membership_id, a.n, a.t, a.first_period, a.last_period, a.name, a.first_iid, a.last_iid,
               count(*) OVER() AS total_partners,
               COALESCE(s.sn, 0) AS sn
        FROM agg a LEFT JOIN sort_n s USING (membership_id)
      )
      SELECT membership_id, n, t, first_period, last_period, name, first_iid, last_iid, total_partners
      FROM ranked
      ORDER BY sn DESC, n DESC, t DESC${d1TieBreak}
      LIMIT ${lim}` : `
      WITH shared AS (SELECT r.*, m.duration_seconds FROM pw_rows r JOIN pw_mine m USING (instance_id)),
      per_inst AS (
        SELECT membership_id, instance_id, any_value(duration_seconds) AS d, max(period) AS period,
               max(display_name) FILTER (WHERE display_name IS NOT NULL) AS name
        FROM shared GROUP BY membership_id, instance_id
      ),
      agg AS (
        SELECT membership_id, count(*) AS n, sum(d) AS t,
               min(period) AS first_period, max(period) AS last_period,
               arg_max(name, period) FILTER (WHERE name IS NOT NULL) AS name,
               -- Tie-break same-period games by instance id (min for first, max for last).
               CAST(arg_min(instance_id, (period, instance_id)) AS VARCHAR) AS first_iid,
               CAST(arg_max(instance_id, (period, instance_id)) AS VARCHAR) AS last_iid
        FROM per_inst GROUP BY membership_id
      ),
      ranked AS (
        SELECT *, count(*) OVER() AS total_partners FROM agg
      )
      SELECT membership_id, n, t, first_period, last_period, name, first_iid, last_iid, total_partners
      FROM ranked
      ORDER BY n DESC, t DESC${d1TieBreak} LIMIT ${lim}`;
    const rows = (await db.all(sql)) as Array<{
      membership_id: string; n: number | bigint; t: number | bigint | null;
      first_period: string | null; last_period: string | null; name: string | null;
      first_iid: string | null; last_iid: string | null;
      total_partners?: number | bigint | null;
    }>;
    await db.all('DROP TABLE IF EXISTS pw_mine');
    await db.all('DROP TABLE IF EXISTS pw_src');
    await db.all('DROP TABLE IF EXISTS pw_rows');

    const totalPartners = rows.length
      ? Number(rows[0].total_partners ?? rows.length)
      : 0;
    if (capture) {
      for (const r of rows) {
        if (r.name) {
          if (!capture.indexNames) capture.indexNames = {};
          capture.indexNames[String(r.membership_id)] = r.name;
        }
      }
      capture.partners = rows.map((r) => [
        String(r.membership_id),
        Number(r.n),
        Number(r.t || 0),
        r.first_period || null,
        r.first_iid || null,
        r.last_period || null,
        r.last_iid || null,
      ]);
    }
    const partners: PartnerRow[] = (capture ? rows.slice(0, requestedLimit) : rows).map((r) => ({
      membershipId: String(r.membership_id),
      displayName: r.name || '',
      activitiesTogether: Number(r.n),
      timeTogetherSeconds: Number(r.t || 0),
      firstPlayedTogether: r.first_period || undefined,
      firstInstanceId: r.first_iid || undefined,
      lastPlayedTogether: r.last_period || undefined,
      lastInstanceId: r.last_iid || undefined,
    }));
    for (const p of partners) if (p.displayName) p.nameSource = 'index';
    const tAgg = Date.now();
    if (timing) timing.aggregationMs += elapsedMs(aggStart);
    if (capture?.skipNames) return { partners, coverage, totalPartners };
    const nameTableStart = performance.now();
    await this.fillFromNameTable(db, partners, game);
    const fallbackStart = performance.now();
    if (timing) timing.nameTableMs += elapsedMs(nameTableStart);
    await this.fillMissingNames(partners, 100, game);
    if (timing) timing.nameFallbackMs += elapsedMs(fallbackStart);
    for (const p of partners) if (!p.displayName) { p.displayName = PRIVATE_GUARDIAN; p.nameSource = 'private'; }
    logger.info('Played With timing', { bands: reads.length, instances: covered.length, readMs: tRead - tStart, aggMs: tAgg - tRead, namesMs: Date.now() - tAgg, totalPartners });
    return { partners, coverage, totalPartners };
  }

  /**
   * Names for every partner without one, from the name-range table: the name whose [first_seen, last_seen]
   * covers the last shared game; else a name first seen before it; else any name. Ties (overlapping ranges, or a
   * game after the table ends) go to the most recently seen name (latest last_seen): it matched Bungie's current
   * name in 9 of 12 spot checks, vs 7 of 12 for latest first_seen.
   */
  private async fillFromNameTable(db: Database, partners: PartnerRow[], game?: 'D1' | 'D2'): Promise<void> {
    if (!this.cfg.nameTable) return;
    const todo = partners.filter((p) => !p.displayName && /^\d+$/.test(p.membershipId));
    if (!todo.length) return;
    const byId = new Map(todo.map((p) => [p.membershipId, p]));
    if (game === 'D1') {
      await this.fillD1FromNameTable(db, todo, byId);
      return;
    }
    // Bucketed table (directory of b=NN.parquet, bucket = mid % N, each sorted by mid): read only the buckets
    // these partners fall in, so row groups are skipped by mid. A glob over unbucketed parts reads every file.
    const groups = nameTableGroups(this.cfg.nameTable, todo.map((p) => p.membershipId));
    for (const [src, members] of groups)
    for (let i = 0; i < members.length; i += 2000) {
      const chunk = members.slice(i, i + 2000).map((id) => byId.get(id)!);
      const vals = chunk.map((p) => `(${BigInt(p.membershipId)}, ${p.lastPlayedTogether ? sqlStr(p.lastPlayedTogether.replace('T', ' ').replace('Z', '')) : 'NULL'})`).join(',');
      const ids = chunk.map((p) => String(BigInt(p.membershipId))).join(',');
      const rows = (await db.all(`
        WITH q(mid, t) AS (SELECT * FROM (VALUES ${vals})),
        h AS (SELECT CAST(mid AS BIGINT) AS mid, name, CAST(first_seen AS TIMESTAMP) AS fs, CAST(last_seen AS TIMESTAMP) AS ls
              FROM read_parquet(${src}) WHERE mid IN (${ids}))
        SELECT CAST(q.mid AS VARCHAR) AS mid,
               arg_max(h.name, (CASE WHEN q.t IS NOT NULL AND h.fs <= CAST(q.t AS TIMESTAMP) AND h.ls >= CAST(q.t AS TIMESTAMP) THEN 2
                                     WHEN q.t IS NOT NULL AND h.fs <= CAST(q.t AS TIMESTAMP) THEN 1 ELSE 0 END) * 10000000000000 + epoch(h.ls)) AS name
        FROM q JOIN h ON h.mid = q.mid GROUP BY q.mid`)) as Array<{ mid: string; name: string | null }>;
      for (const r of rows) {
        const p = byId.get(String(r.mid));
        if (p && r.name) { p.displayName = r.name; p.nameSource = 'name_table'; }
      }
    }
  }

  /** D1: one query over only the name buckets these partners use, with the same name-selection rules. */
  private async fillD1FromNameTable(db: Database, todo: PartnerRow[], byId: Map<string, PartnerRow>): Promise<void> {
    const groups = nameTableGroups(this.cfg.nameTable!, todo.map((p) => p.membershipId));
    if (!groups.length) return;
    const members = groups.flatMap(([, ids]) => ids);
    const vals = members.map((id) => {
      const p = byId.get(id)!;
      const t = p.lastPlayedTogether
        ? `CAST(${sqlStr(p.lastPlayedTogether.replace('T', ' ').replace('Z', ''))} AS TIMESTAMP)`
        : 'CAST(NULL AS TIMESTAMP)';
      return `(CAST(${BigInt(id)} AS BIGINT), ${t})`;
    });
    const src = groups.length === 1 ? groups[0][0] : `[${groups.map(([s]) => s).join(',')}]`;
    const rows = (await db.all(`
      WITH q(mid, t) AS (SELECT * FROM (VALUES ${vals.join(',')})),
      h AS (SELECT CAST(mid AS BIGINT) AS mid, name, CAST(first_seen AS TIMESTAMP) AS fs, CAST(last_seen AS TIMESTAMP) AS ls
            FROM read_parquet(${src}, union_by_name=true)
            WHERE mid IN (SELECT mid FROM q))
      SELECT CAST(q.mid AS VARCHAR) AS mid,
             arg_max(h.name, (CASE WHEN q.t IS NOT NULL AND h.fs <= q.t AND h.ls >= q.t THEN 2
                                   WHEN q.t IS NOT NULL AND h.fs <= q.t THEN 1 ELSE 0 END) * 10000000000000 + epoch(h.ls)) AS name
      FROM q JOIN h ON h.mid = q.mid GROUP BY q.mid`)) as Array<{ mid: string; name: string | null }>;
    for (const r of rows) {
      const p = byId.get(String(r.mid));
      if (p && r.name) { p.displayName = r.name; p.nameSource = 'name_table'; }
    }
  }

  /** 10-16B rows carry no names: look them up from the PGCR of the last shared game (top partners only). */
  private async fillMissingNames(partners: PartnerRow[], max = 100, game?: 'D1' | 'D2'): Promise<void> {
    if (!this.resolveName) return;
    const todo = partners.filter((p) => !p.displayName && p.lastInstanceId).slice(0, max);
    const timing = game === 'D1' ? currentD1Timing() : undefined;
    if (game === 'D1' && this.resolveD1Names && todo.length) {
      if (timing) timing.nameFallbackLookups += todo.length;
      try {
        const names = await this.resolveD1Names(todo.map((p) => ({ instanceId: p.lastInstanceId!, membershipId: p.membershipId })));
        todo.forEach((p, i) => {
          const name = names[i];
          if (name) { p.displayName = name; p.nameSource = 'pgcr'; }
        });
        return;
      } catch (e) {
        logger.debug('Played With D1 batched name lookup failed', { error: String(e) });
      }
    }
    for (const p of todo) {
      try {
        if (timing) timing.nameFallbackLookups++;
        const name = game === 'D1'
          ? await this.resolveName(p.lastInstanceId!, p.membershipId, 'D1')
          : await this.resolveName(p.lastInstanceId!, p.membershipId);
        if (name) { p.displayName = name; p.nameSource = 'pgcr'; }
      } catch (e) {
        logger.debug('Played With name lookup failed', { error: String(e) });
      }
    }
  }

  async close(): Promise<void> {
    if (this.d1IndexService) {
      await this.d1IndexService.close();
      this.d1IndexService = null;
    }
    if (this.db) await this.db.close();
    this.db = null;
  }
}
