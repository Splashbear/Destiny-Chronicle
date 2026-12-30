import * as fs from 'fs/promises';
import * as os from 'os';
import * as nodePath from 'path';
import { AsyncLocalStorage } from 'async_hooks';
import { Database } from '../utils/duckdb';
import { LeanActivity } from '../types/lean-activity.types';
import { logger } from '../utils/logger';
import {
  activityDedupeKey,
  d1CoverageCaveat,
  d1PlayedWithBand,
  d1RootIndexesForInstanceId,
  filterExistingRoots,
  parseRootList,
} from '../utils/d1-roots';
import { createAsyncQueue, withDuckDbRetry } from '../utils/duckdb-retry';
import { sourceCompleted } from '../utils/light-activity-row';
import { excludeNonCurrentD1Characters, unionD1History } from '../utils/d1-history-union';
import type { D1CharacterStatusService } from './d1-character-status.service';
import {
  describeConfiguredGameDataRoots,
  isPartialArchiveRoster,
  type GameDataRootDescriptor,
} from '../utils/pgcr-archive-roster';
import { ENV_KEYS } from '../types/config.types';
import { orderRootsForInstance, parseInstanceId, type RootIdRange } from '../utils/root-id-range';
import { fingerprintRoot, ROOT_BUCKET_FILE, ROOT_BUCKET_PREFIX } from '../utils/root-fingerprint';
import {
  loadRootRangeCache,
  saveRootRangeCache,
  type RootRangeCacheEntry,
} from '../utils/root-range-cache';
import {
  beginBucketReadTrace,
  describeBucketReads,
  endBucketReadTrace,
  isDiagnosticBucketQuery,
  type BucketReadDiagnostic,
  type BucketReadTrace,
} from '../utils/instance-lookup-diagnostics';
import {
  instanceIndexBand,
  listInstanceIndexBandFiles,
  loadInstanceIndex,
  probeRootStats,
  type InstanceIndexManifest,
} from '../utils/instance-index';

/**
 * Tier information for multi-tier archive lookups.
 */
export interface TierInfo {
  level: 'full' | 'partial' | 'absent';
  source: 'lite' | 'extract' | 'compact_ids' | 'gap_lean' | 'merged' | 'none' | 'pending' | 'd1_act';
  indexComplete?: boolean;
  filtersApplied?: boolean;
  notes?: string[];
}

/**
 * Result from getPlayerActivitiesMultiTier with tier metadata.
 */
export interface PlayerActivitiesResult {
  activities: LeanActivity[];
  tier: TierInfo;
  knownPlayer?: boolean;
  /**
   * True when a D1 index (or other) read failed after retry.
   * Callers must not treat empty activities as a successful “no games” answer.
   */
  readError?: boolean;
}

/**
 * Per-lookup state for single-game PGCR reads. Carried through async calls (AsyncLocalStorage) so
 * every instance DuckDB query a lookup issues can see whether the lookup was cancelled, and whether
 * one of its queries is executing right now (only then is there anything to interrupt).
 */
interface InstanceLookupCtx {
  cancelled: boolean;
  running: number;
  timedOut: boolean;
  abandoned: boolean;
  abandonGen: number;
  /** Read error, partial roster, or refused assemble. Not a proven absence. */
  incomplete: boolean;
  timing: InstanceLookupTiming;
  /** Archive-only batch: runs on the batch DuckDB, never touches the single-lookup one. */
  batch?: boolean;
  batchStats?: ArchiveBatchStats;
  /** Pool connection held by this batch while it runs. */
  batchConn?: BatchPoolConn;
  batchQueryStartedAt?: number;
  /** Set when the batch waited longer than the queue-wait cap for a pool connection. */
  queueTimedOut?: boolean;
}

/** One timed step of a single-game archive lookup. Root names are basenames only. */
export interface InstanceLookupStep {
  step: string;
  ms: number;
  root?: string;
  band?: number;
  rows?: number;
  path?: 'lean' | 'index' | 'scan' | 'd1';
  /** Present when a timeout cut the lookup off while this step was still running. */
  unfinished?: boolean;
}

/** Step a lookup has started and not yet finished. */
interface InstanceLookupPendingStep {
  step: string;
  startedAt: number;
  root?: string;
  band?: number;
  path?: 'lean' | 'index' | 'scan' | 'd1';
}

/** Debug breakdown of one instance lookup. Contains no membership ids. */
export interface InstanceLookupTiming {
  instanceId: string;
  game?: 'D1' | 'D2';
  steps: InstanceLookupStep[];
  totalMs: number;
  timedOut: boolean;
  rowCount: number;
  instanceDbReplaced: boolean;
  pendingStep?: InstanceLookupPendingStep;
}

/** Result of one game + instance archive lookup. unproven means empty because of a timeout, read error, partial roster, or refused assemble. */
interface ArchiveBatchState {
  game: 'D1' | 'D2';
  pending: Set<string>;
  leanPartial: Set<string>;
  found: Map<string, LeanActivity[]>;
  unproven: Set<string>;
  deadlineAt: number;
}

export interface InstanceLookupOutcome {
  rows: LeanActivity[];
  unproven: boolean;
}

/** Per-call lookup outcome. Timing stays on this object so concurrent lookups cannot share it. */
interface InstanceLookupStatus {
  timedOut: boolean;
  incomplete?: boolean;
  timing?: InstanceLookupTiming;
}

/** Thrown inside a cancelled lookup so it stops issuing queries instead of leaking work. */
class InstanceLookupCancelled extends Error {
  constructor() {
    super('Instance lookup cancelled');
    this.name = 'InstanceLookupCancelled';
  }
}

/** Integer parquet types an instance_id column can have; compared natively so row groups can be skipped. */
const INTEGER_COLUMN_TYPES = new Set([
  'TINYINT', 'SMALLINT', 'INTEGER', 'BIGINT', 'HUGEINT',
  'UTINYINT', 'USMALLINT', 'UINTEGER', 'UBIGINT', 'UHUGEINT',
]);

/**
 * WHERE fragment (one `?` = the instance id string) that compares `instance_id` in the column's
 * own type. `CAST(instance_id AS VARCHAR) = ?` cannot use parquet min/max statistics, so every
 * lookup scanned the whole file (measured ~40x slower on a 60M-row file once warm); a native
 * comparison lets DuckDB skip row groups. TRY_CAST makes an out-of-range id match nothing instead
 * of throwing. Unknown types fall back to the old (slow but always correct) text comparison.
 */
export function instanceIdPredicate(columnTypes: Map<string, string>): string {
  const type = (columnTypes.get('instance_id') || '').toUpperCase();
  if (INTEGER_COLUMN_TYPES.has(type)) return `instance_id = TRY_CAST(? AS ${type})`;
  if (type === 'VARCHAR') return 'instance_id = CAST(? AS VARCHAR)';
  return 'CAST(instance_id AS VARCHAR) = ?';
}

/**
 * W7: gap parquet `game` is untrusted (iconPath heuristic). Always expose as D2.
 */
export function forceGapLeanGame(activity: LeanActivity): LeanActivity {
  return { ...activity, game: 'D2' };
}

/**
 * Service for reading lean activities from Parquet archives using DuckDB.
 * DuckDB can read ZSTD-compressed Parquet files written by DuckDB or other tools.
 */
interface ArchiveBatchStats {
  queries: number;
  queryMs: number;
  waitMs: number;
  interrupted: number;
}

interface BatchPoolConn {
  db: Database | null;
  busy: boolean;
}

/** Thrown when an archive-only batch waited longer than the queue-wait cap for a pool connection. */
export class ArchiveBatchQueueTimeout extends Error {
  constructor() {
    super('Archive batch queue wait cap exceeded');
    this.name = 'ArchiveBatchQueueTimeout';
  }
}

export class ArchiveService {
  private leanActivitiesPath: string;
  private membershipPath: string;
  private playerActivitiesLitePath: string;
  private midLightExtractDir: string;
  private compactIndexRoot: string;
  private gapIndexRoot: string;
  /** W11: optional membership_id-sorted gap root (parquet RG pruning). Prefer when complete. */
  private gapIndexSortedRoot: string;
  /** Optional: Bungie current D1 characters (deleted-character filter). */
  private d1CharacterStatus: D1CharacterStatusService | null = null;
  /** Extra gap roots unioned with the primary gap root (see ApiConfig.gapIndexExtraRoots). */
  private gapExtraRoots: string[];
  private enableGapLean: boolean;
  private gapRelaxComplete: boolean;
  /** Configured D1 act roots (may include missing paths; skipped at read time). */
  private d1IndexRoots: string[];
  private d1CoverageNote: string;
  private archiveAvailable = false;
  private db: Database | null = null;
  /** Separate DuckDB for single-game PGCR so long instance scans cannot stall history. */
  private instanceDb: Database | null = null;
  /**
   * Separate DuckDB for D1 Played With activity loads so a heavy 1M-row scan
   * cannot share the lookup connection / interrupt / reset path.
   */
  private pwActDb: Database | null = null;
  private bucketHashType: 'BIGINT' | 'VARCHAR' | null = null;
  /** W11: cache DESCRIBE results so each request does not reopen parquet metadata. */
  private parquetSchemaCache = new Map<string, Set<string>>();
  /** Same keys as parquetSchemaCache: column name -> DuckDB type (for native instance_id compares). */
  private parquetTypeCache = new Map<string, Map<string, string>>();
  /** W11: cache hash(mid)%256. */
  private bucketCache = new Map<string, number>();
  /** Brief reuse of a successful multi-tier list (game|mid) so Played With skips a second heavy read. */
  private activityListCache = new Map<string, { at: number; result: PlayerActivitiesResult }>();
  private static readonly ACTIVITY_LIST_CACHE_MS = 5 * 60_000;
  /** Serialize DuckDB queries so concurrent requests cannot interleave on one connection. */
  private enqueueDb = createAsyncQueue();
  private enqueueInstanceDb = createAsyncQueue();
  private enqueuePwActDb = createAsyncQueue();
  /** Archive-only batch DuckDB (own connection and queue) so batch reads and single lookups never interrupt or queue behind each other. */
  private batchPool: BatchPoolConn[] = [];
  private batchPoolWaiters: Array<() => void> = [];
  private readonly batchPoolSize = Math.max(1, Math.min(8, parseInt(process.env.PGCR_BATCH_POOL_SIZE || '4', 10) || 4));
  private readonly batchQueueWaitCapMs = Math.max(1000, parseInt(process.env.PGCR_BATCH_QUEUE_WAIT_CAP_MS || '15000', 10) || 15000);
  /** When false, D1 instance archive lookup always misses (Bungie fallback). */
  private enableD1InstanceArchive =
    (process.env[ENV_KEYS.ENABLE_D1_INSTANCE_ARCHIVE] || 'true').toLowerCase() !== 'false';
  /** Must stay below the site archive-only timeout (2.5s). */
  private instanceLookupTimeoutMs = Math.max(
    500,
    parseInt(process.env[ENV_KEYS.PGCR_INSTANCE_LOOKUP_TIMEOUT_MS] || '1800', 10) || 1800
  );
  /** Large social/patrol rosters are cheaper as a Bungie miss than assembling hundreds of act buckets. */
  private d1InstanceMaxRoster = Math.max(
    6,
    parseInt(process.env[ENV_KEYS.PGCR_D1_INSTANCE_MAX_ROSTER] || '48', 10) || 48
  );
  /**
   * Per gap/extra root [min, max] instance_id, read once from parquet footers on a separate
   * DuckDB (never the instance queue, never awaited by startup or lookups). Roots without an entry
   * are "unknown" and are always queried, so a missing or failed probe can only cost time, never
   * produce a false miss.
   */
  private gapRootRanges = new Map<string, RootIdRange>();
  private gapRootRangesAt = 0;
  private gapRootRangeProbe: Promise<void> | null = null;
  /**
   * How often the (cheap, stat-only) root fingerprints and index manifests are re-checked in the
   * background. A root whose fingerprint changed loses its range and index until they are proven
   * again; the expensive footer probe only runs for roots whose cached range no longer matches.
   */
  private static GAP_ROOT_RANGE_TTL_MS = 60 * 1000;
  /** After a probe fails or proves nothing, do not retry that root for this long. */
  private static GAP_ROOT_PROBE_BACKOFF_MS = 5 * 60 * 1000;
  /** Fingerprint each root's range/index state was derived from (see root-fingerprint.ts). */
  private rootFingerprints = new Map<string, string>();
  private rootProbeBackoffUntil = new Map<string, number>();
  /** Roots whose pre-built instance index is present, complete and matches the root's fingerprint. */
  private gapRootIndexes = new Map<string, { manifest: InstanceIndexManifest; bands: Set<number> }>();
  private staleIndexWarned = new Set<string>();
  /** Persisted probed ranges; '' disables persistence. */
  private rootRangeCachePath = ((): string => {
    const configured = process.env[ENV_KEYS.PGCR_ROOT_RANGE_CACHE];
    if (configured === undefined || configured.trim() === '') {
      return nodePath.join(os.tmpdir(), 'pgcr-root-ranges.json');
    }
    return configured.trim().toLowerCase() === 'off' ? '' : configured.trim();
  })();
  private instanceDbReset: Promise<void> | null = null;
  /** Bumped whenever the instance DuckDB handle is replaced. */
  private instanceDbGeneration = 0;
  /** Lookup context for the instance DuckDB queries issued under withInstanceLookupTimeout. */
  private instanceLookupCtx = new AsyncLocalStorage<InstanceLookupCtx>();
  /** Concurrent identical lookups (same game + instance id) share one archive read. */
  private instanceInflight = new Map<string, Promise<InstanceLookupOutcome>>();
  /** After a failed (re)create, wait this long before trying again so a broken disk cannot storm. */
  private instanceDbRetryAfter = 0;
  private static readonly INSTANCE_DB_RETRY_COOLDOWN_MS = 1000;
  /** After interrupt, how long a timed-out query gets to unwind before the DuckDB is replaced. */
  private instanceCancelGraceMs = 250;
  /**
   * Timed-out instance queries that are still running on a replaced DuckDB.
   * A new lookup waits for these to finish instead of starting a second scan.
   */
  private abandonedInstanceQueries = 0;
  /** Bumped when an abandoned wait is released so a late finally cannot clear a newer wait. */
  private abandonedGeneration = 0;
  /** Longest a later lookup waits for an abandoned scan before the wait is released. */
  private instanceAbandonWaitMs = 30_000;
  /** Completed archive misses only. Timeouts are not stored here. */
  private instanceMissCache = new Map<string, number>();
  private instanceMissCacheTtlMs = Math.max(
    1000,
    parseInt(process.env.PGCR_INSTANCE_MISS_TTL_MS || '30000', 10) || 30000
  );
  private static readonly INSTANCE_MISS_CACHE_MAX = 4096;

  constructor(
    leanActivitiesPath: string,
    membershipPath: string,
    playerActivitiesLitePath: string,
    midLightExtractDir: string,
    compactIndexRoot: string,
    gapIndexRoot: string = '',
    enableGapLean: boolean = false,
    gapIndexSortedRoot: string = '',
    gapRelaxComplete: boolean = false,
    d1IndexRootOrRoots: string | string[] = '',
    gapExtraRoots: string[] = []
  ) {
    this.leanActivitiesPath = leanActivitiesPath;
    this.membershipPath = membershipPath;
    this.playerActivitiesLitePath = playerActivitiesLitePath;
    this.midLightExtractDir = midLightExtractDir;
    this.compactIndexRoot = compactIndexRoot;
    this.gapIndexRoot = gapIndexRoot;
    this.gapIndexSortedRoot = gapIndexSortedRoot;
    this.gapRelaxComplete = gapRelaxComplete;
    this.gapExtraRoots = [...new Set((gapExtraRoots || []).map(String).map(s => s.trim()).filter(Boolean))];
    this.enableGapLean = enableGapLean && !!gapIndexRoot;
    this.d1IndexRoots = Array.isArray(d1IndexRootOrRoots)
      ? [...new Set(d1IndexRootOrRoots.map(String).map(s => s.trim()).filter(Boolean))]
      : parseRootList(undefined, d1IndexRootOrRoots);
    this.d1CoverageNote = d1CoverageCaveat(this.d1IndexRoots.length);
  }

  /** True when at least one D1 act root is configured. */
  private hasD1Index(): boolean {
    return this.d1IndexRoots.length > 0;
  }

  /** Brief 5 Option A: whether gap ready/ merge is active. */
  isGapLeanEnabled(): boolean {
    return this.enableGapLean;
  }

  private activityCacheKey(membershipId: string, game?: string): string {
    return `${game || ''}|${membershipId}`;
  }

  private rememberActivityList(
    membershipId: string,
    game: string | undefined,
    result: PlayerActivitiesResult
  ): void {
    if (result.readError) return;
    const key = this.activityCacheKey(membershipId, game);
    this.activityListCache.set(key, { at: Date.now(), result });
    if (this.activityListCache.size > 64) {
      const oldest = this.activityListCache.keys().next().value as string;
      this.activityListCache.delete(oldest);
    }
  }

  private peekActivityList(
    membershipId: string,
    game?: string
  ): PlayerActivitiesResult | null {
    const key = this.activityCacheKey(membershipId, game);
    const hit = this.activityListCache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.at > ArchiveService.ACTIVITY_LIST_CACHE_MS) {
      this.activityListCache.delete(key);
      return null;
    }
    return hit.result;
  }

  /**
   * Activity list for D1 Played With builds: prefer a recent lookup cache hit,
   * otherwise read via the isolated Played With DuckDB (not the lookup connection).
   */
  async getPlayerActivitiesForPlayedWith(
    membershipId: string,
    options?: {
      game?: 'D1' | 'D2';
      fromPeriod?: string;
      toPeriod?: string;
      limit?: number;
    }
  ): Promise<PlayerActivitiesResult> {
    const cached = this.peekActivityList(membershipId, options?.game);
    if (cached && (cached.activities?.length || cached.knownPlayer)) {
      return cached;
    }
    return this.getPlayerActivitiesMultiTier(membershipId, {
      ...options,
      usePlayedWithDb: true,
    });
  }

  /**
   * Serialized, retried DuckDB query. Transient `Invalid`/`IO` errors (typical
   * just after a process restart while a large parquet handle is released) are
   * retried; binder/catalog errors are not.
   */
  private async dbAll(sql: string, ...params: unknown[]): Promise<any[]> {
    return this.enqueueDb(() =>
      withDuckDbRetry(
        async () => {
          if (!this.db) {
            throw new Error('DuckDB is not initialized');
          }
          return this.db.all(sql, ...params);
        },
        {
          onRetry: (error, attempt) => {
            logger.warn('Retrying DuckDB query after transient error', { attempt, error });
          },
        }
      )
    );
  }

  /** Played With activity DuckDB (own queue) — must not share lookup db / interrupt path. */
  private async pwActDbAll(sql: string, ...params: unknown[]): Promise<any[]> {
    return this.enqueuePwActDb(() =>
      withDuckDbRetry(
        async () => {
          if (!this.pwActDb) {
            throw new Error('Played With activity DuckDB is not initialized');
          }
          return this.pwActDb.all(sql, ...params);
        },
        {
          onRetry: (error, attempt) => {
            logger.warn('Retrying Played With activity DuckDB query after transient error', {
              attempt,
              error,
            });
          },
        }
      )
    );
  }

  /**
   * Instance-PGCR DuckDB (own queue) — must not share enqueueDb with history.
   * Inside a lookup (see withInstanceLookupTimeout) a cancelled lookup never starts a queued query,
   * and `running` tells the timeout whether a query of this lookup is executing right now.
   */
  private async instanceDbAll(sql: string, ...params: unknown[]): Promise<any[]> {
    const ctx = this.instanceLookupCtx.getStore();
    if (ctx?.batch) return this.batchDbAll(sql, ctx, ...params);
    return this.enqueueInstanceDb(async () => {
      if (ctx?.cancelled) throw new InstanceLookupCancelled();
      // A timed-out scan may still be running on the previous DuckDB. Starting
      // another scan beside it is what let a miss burst pin the event loop.
      const abandonWaitStarted = Date.now();
      let waitedForAbandoned = false;
      if (this.abandonedInstanceQueries > 0) {
        this.beginLookupStep({ step: 'abandonWait' });
      }
      while (this.abandonedInstanceQueries > 0) {
        waitedForAbandoned = true;
        if (ctx?.cancelled) throw new InstanceLookupCancelled();
        if (Date.now() - abandonWaitStarted >= this.instanceAbandonWaitMs) {
          this.releaseAbandonedInstanceQueries('wait deadline');
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      if (waitedForAbandoned) {
        this.noteLookupStep({ step: 'abandonWait', ms: Date.now() - abandonWaitStarted });
      }
      if (ctx?.cancelled) throw new InstanceLookupCancelled();
      if (ctx) ctx.running++;
      try {
        return await withDuckDbRetry(
          async () => {
            if (ctx?.cancelled) throw new InstanceLookupCancelled();
            if (!this.instanceDb) {
              throw new Error('Instance DuckDB is not initialized');
            }
            const traces = this.instanceLookupDiagnostics;
            if (traces && isDiagnosticBucketQuery(sql, params)) {
              const db = this.instanceDb;
              let tracing = false;
              try {
                await beginBucketReadTrace(db);
                tracing = true;
              } catch {
                this.instanceLookupDiagnosticsFailed = true;
              }
              try {
                return await db.all(sql, ...params);
              } finally {
                if (tracing) {
                  try {
                    await endBucketReadTrace(db, traces);
                  } catch {
                    this.instanceLookupDiagnosticsFailed = true;
                  }
                }
              }
            }
            return this.instanceDb.all(sql, ...params);
          },
          {
            onRetry: (error, attempt) => {
              logger.warn('Retrying instance DuckDB query after transient error', { attempt, error });
            },
          }
        );
      } finally {
        if (ctx) {
          ctx.running--;
          if (ctx.abandoned && ctx.running <= 0) {
            ctx.abandoned = false;
            if (ctx.abandonGen === this.abandonedGeneration) {
              this.abandonedInstanceQueries = Math.max(0, this.abandonedInstanceQueries - 1);
            }
          }
        }
      }
    });
  }


  private async createBatchDb(): Promise<Database> {
    const db = await Database.create(':memory:');
    try {
      // Small per-connection thread count so the pool does not starve single lookups or Played With.
      const threads = Math.max(1, parseInt(process.env.PGCR_BATCH_DUCKDB_THREADS || '2', 10) || 2);
      const memLimit = process.env.PGCR_BATCH_DUCKDB_MEMORY || '2GB';
      await db.all('SET threads=' + threads);
      await db.all("SET memory_limit='" + memLimit.replace(/'/g, '') + "'");
      await db.all('SET parquet_metadata_cache=true');
    } catch (error) {
      await db.close().catch(() => undefined);
      throw error;
    }
    return db;
  }

  /**
   * Take one dedicated batch connection. A batch holds it for its whole run, so up to
   * batchPoolSize batches run in parallel. Waits at most the queue-wait cap.
   */
  private async acquireBatchConn(stats: ArchiveBatchStats): Promise<BatchPoolConn | null> {
    const queuedAt = Date.now();
    try {
      for (;;) {
        const free = this.batchPool.find((c) => !c.busy);
        if (free) {
          free.busy = true;
          return free;
        }
        if (this.batchPool.length < this.batchPoolSize) {
          const conn: BatchPoolConn = { db: null, busy: true };
          this.batchPool.push(conn);
          try {
            conn.db = await this.createBatchDb();
          } catch (error) {
            this.batchPool = this.batchPool.filter((c) => c !== conn);
            this.wakeBatchWaiter();
            throw error;
          }
          return conn;
        }
        const remaining = this.batchQueueWaitCapMs - (Date.now() - queuedAt);
        if (remaining <= 0) return null;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            this.batchPoolWaiters = this.batchPoolWaiters.filter((w) => w !== wake);
            resolve();
          }, remaining);
          const wake = () => {
            clearTimeout(timer);
            resolve();
          };
          this.batchPoolWaiters.push(wake);
        });
      }
    } finally {
      stats.waitMs += Date.now() - queuedAt;
    }
  }

  private wakeBatchWaiter(): void {
    const next = this.batchPoolWaiters.shift();
    if (next) next();
  }

  private releaseBatchConn(conn: BatchPoolConn | undefined): void {
    if (!conn) return;
    conn.busy = false;
    this.wakeBatchWaiter();
  }

  /** Batch query on the connection this batch holds. Records query time for the batch timing log. */
  private async batchDbAll(sql: string, ctx: InstanceLookupCtx, ...params: unknown[]): Promise<any[]> {
    const stats = ctx.batchStats;
    if (ctx.cancelled) throw new InstanceLookupCancelled();
    const db = ctx.batchConn?.db;
    if (!db) throw new Error('Batch DuckDB connection is not held');
    ctx.running++;
    const startedAt = Date.now();
    ctx.batchQueryStartedAt = startedAt;
    try {
      return await withDuckDbRetry(() => db.all(sql, ...params), {
        onRetry: (error, attempt) => {
          logger.warn('Retrying batch DuckDB query after transient error', { attempt, error });
        },
      });
    } catch (err) {
      if (stats && /INTERRUPT/i.test(String((err as Error)?.message ?? err))) stats.interrupted++;
      throw err;
    } finally {
      ctx.running--;
      ctx.batchQueryStartedAt = undefined;
      if (stats) {
        stats.queries++;
        stats.queryMs += Date.now() - startedAt;
      }
    }
  }

  /** New in-memory DuckDB for single-game PGCR with the same settings as the others. */
  private async createInstanceDb(): Promise<Database> {
    const started = Date.now();
    this.beginLookupStep({ step: 'duckdbConnect' });
    const db = await Database.create(':memory:');
    try {
      const threads = Math.max(1, parseInt(process.env.PGCR_DUCKDB_THREADS || '8', 10) || 8);
      const memLimit = process.env.PGCR_DUCKDB_MEMORY || '8GB';
      await db.all(`SET threads=${threads}`);
      await db.all(`SET memory_limit='${memLimit.replace(/'/g, '')}'`);
      // Every instance DuckDB, including replacements after a reset, is created here.
      await db.all('SET parquet_metadata_cache=true');
    } catch (error) {
      await db.close().catch(() => undefined);
      throw error;
    }
    this.noteLookupStep({ step: 'duckdbConnect', ms: Date.now() - started });
    return db;
  }

  private beginLookupStep(step: Omit<InstanceLookupPendingStep, 'startedAt'>): void {
    const ctx = this.instanceLookupCtx.getStore();
    if (!ctx) return;
    ctx.timing.pendingStep = { ...step, startedAt: Date.now() };
  }

  private noteLookupStep(step: InstanceLookupStep): void {
    const ctx = this.instanceLookupCtx.getStore();
    if (!ctx) return;
    ctx.timing.steps.push(step);
    if (ctx.timing.pendingStep?.step === step.step) ctx.timing.pendingStep = undefined;
  }

  /** Copy one lookup's breakdown, adding the step that was still running when it timed out. */
  private snapshotLookupTiming(timing: InstanceLookupTiming): InstanceLookupTiming {
    const steps = timing.steps.map((step) => ({ ...step }));
    const pending = timing.pendingStep;
    if (timing.timedOut && pending) {
      steps.push({
        step: pending.step,
        ms: Math.max(0, Date.now() - pending.startedAt),
        root: pending.root,
        band: pending.band,
        path: pending.path,
        unfinished: true,
      });
    }
    return {
      instanceId: timing.instanceId,
      game: timing.game,
      steps,
      totalMs: timing.totalMs,
      timedOut: timing.timedOut,
      rowCount: timing.rowCount,
      instanceDbReplaced: timing.instanceDbReplaced,
    };
  }

  private instanceLookupDiagnostics: Map<string, BucketReadTrace> | null = null;
  private instanceLookupDiagnosticsFailed = false;

  /** Enable per-bucket read tracing. Used only by the read-only diagnostic command. */
  enableInstanceLookupDiagnostics(): void {
    this.instanceLookupDiagnostics = new Map();
    this.instanceLookupDiagnosticsFailed = false;
  }

  /** Per-bucket row-group report for the traced lookup. Reads parquet files only. */
  async getInstanceLookupDiagnostics(instanceId: string): Promise<BucketReadDiagnostic[]> {
    if (!this.instanceLookupDiagnostics) return [];
    if (this.instanceLookupDiagnosticsFailed) {
      throw new Error('Could not record archive bucket reads');
    }
    return describeBucketReads(this.instanceLookupDiagnostics.values(), instanceId);
  }

  /** Basename and index state of each configured gap root. No filesystem paths. */
  describeGapRootIndexes(): Array<{ root: string; indexActive: boolean; bands: number }> {
    return this.configuredGapRoots().map((root) => {
      const index = this.gapRootIndexes.get(root);
      return {
        root: nodePath.basename(root),
        indexActive: !!index,
        bands: index ? index.bands.size : 0,
      };
    });
  }

  private releaseAbandonedInstanceQueries(reason: string): void {
    if (this.abandonedInstanceQueries <= 0) return;
    logger.warn('Releasing abandoned instance lookup wait', {
      reason,
      abandoned: this.abandonedInstanceQueries,
    });
    this.abandonedGeneration++;
    this.abandonedInstanceQueries = 0;
  }

  private async waitForAbandonedInstanceQueries(): Promise<void> {
    const deadline = Date.now() + this.instanceAbandonWaitMs;
    while (this.abandonedInstanceQueries > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    if (this.abandonedInstanceQueries > 0) this.releaseAbandonedInstanceQueries('wait deadline');
  }

  /** Close a replaced DuckDB without ever waiting on it (a stuck scan must not block recovery). */
  private closeInstanceDbQuietly(db: Database): void {
    const closing = db.close().catch((error) => {
      logger.debug('Closing replaced instance DuckDB failed', { error });
    });
    const giveUp = new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 30_000);
      t.unref?.();
    });
    void Promise.race([closing, giveUp]);
  }

  /**
   * Run one single-game lookup under a total deadline (queue wait + queries).
   *
   * A timeout is a miss for THIS caller only. The shared DuckDB is touched only when a query of
   * this very lookup is executing (queue serializes queries, so that query is the one holding the
   * connection): interrupt it, give it a moment to unwind, and replace the DuckDB only if it will
   * not. A lookup that merely waited in the queue never interrupts or resets anything, and a
   * cancelled lookup stops issuing queries (no leaked work blocking later lookups).
   */
  private markInstanceLookupIncomplete(): void {
    const ctx = this.instanceLookupCtx.getStore();
    if (ctx) ctx.incomplete = true;
  }

  private async withInstanceLookupTimeout<T>(
    work: () => Promise<T>,
    fallback: T,
    status?: InstanceLookupStatus,
    meta?: {
      instanceId: string;
      game?: 'D1' | 'D2';
      generationBefore: number;
      lookupStarted: number;
    },
    timeoutMs?: number
  ): Promise<T> {
    const ctx: InstanceLookupCtx = {
      cancelled: false,
      running: 0,
      timedOut: false,
      abandoned: false,
      abandonGen: 0,
      incomplete: false,
      timing: {
        instanceId: meta?.instanceId ?? '',
        game: meta?.game,
        steps: [],
        totalMs: 0,
        timedOut: false,
        rowCount: 0,
        instanceDbReplaced: false,
      },
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = this.instanceLookupCtx.run(ctx, async () => {
      try {
        const result = await work();
        if (status && ctx.incomplete) status.incomplete = true;
        return ctx.cancelled ? fallback : result;
      } catch (err) {
        if (status && ctx.incomplete) status.incomplete = true;
        if (ctx.cancelled) return fallback;
        throw err;
      }
    });
    try {
      return await Promise.race([
        run,
        new Promise<T>((resolve) => {
          timer = setTimeout(() => {
            ctx.cancelled = true;
            ctx.timedOut = true;
            if (status) status.timedOut = true;
            const queryInFlight = ctx.running > 0;
            logger.warn('Archive instance lookup timed out; treating as miss', {
              timeoutMs: timeoutMs ?? this.instanceLookupTimeoutMs,
              queryInFlight,
            });
            if (queryInFlight && ctx.batch) {
              // Batch deadline: stop only the batch's own query on the batch DuckDB.
              try {
                ctx.batchConn?.db?.interrupt();
              } catch {
                /* interrupt is best-effort */
              }
            } else if (queryInFlight) {
              ctx.abandoned = true;
              ctx.abandonGen = this.abandonedGeneration;
              this.abandonedInstanceQueries++;
              void this.cancelInstanceQuery(ctx);
            }
            resolve(fallback);
          }, timeoutMs ?? this.instanceLookupTimeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      if (meta) {
        ctx.timing.totalMs = Date.now() - meta.lookupStarted;
        ctx.timing.timedOut = ctx.timedOut;
        ctx.timing.instanceDbReplaced = this.instanceDbGeneration !== meta.generationBefore;
        if (status) status.timing = ctx.timing;
      }
    }
  }

  /**
   * Stop a timed-out lookup's running query. Interrupt first (keeps the DuckDB and its warm parquet
   * metadata); replace the DuckDB only if the query is still running after a short grace period.
   * Interrupt is best-effort: on the bundled DuckDB 1.4.x node binding it does not stop a running
   * statement, so the replace path is what actually frees later lookups (the old handle finishes
   * its statement in the background and is then closed).
   */
  private async cancelInstanceQuery(ctx: InstanceLookupCtx): Promise<void> {
    try {
      this.instanceDb?.interrupt();
    } catch {
      /* interrupt is best-effort */
    }
    const deadline = Date.now() + this.instanceCancelGraceMs;
    while (ctx.running > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    if (ctx.running > 0) {
      await this.resetInstanceDuckDb('timeout');
    }
  }

  /**
   * Replace the instance DuckDB. The NEW one is built and configured first and swapped in
   * atomically, so there is never a window where lookups see "not initialized". If a new one cannot
   * be built, the previous handle stays in place (interrupt only cancels the running statement)
   * and the next lookup tries again after a short cooldown. Schema (DESCRIBE) results describe
   * files, not DuckDB state, so they are kept and the next lookup is not cold.
   */
  private resetInstanceDuckDb(reason: string): Promise<void> {
    if (this.instanceDbReset) return this.instanceDbReset;
    let promise!: Promise<void>;
    promise = (async () => {
      const archiveChanged = reason === 'archive-changed';
      if (archiveChanged) {
        logger.info('Resetting instance DuckDB after archive change', { reason });
      } else {
        logger.warn('Resetting instance DuckDB after lookup cancel', { reason });
      }
      const oldDb = this.instanceDb;
      const oldQueue = this.enqueueInstanceDb;
      if (!archiveChanged) {
        try {
          oldDb?.interrupt();
        } catch {
          /* interrupt best-effort */
        }
      }
      let fresh: Database | null = null;
      for (let attempt = 1; attempt <= 2 && !fresh; attempt++) {
        try {
          fresh = await this.createInstanceDb();
        } catch (error) {
          logger.error('Failed to create instance DuckDB', { error, reason, attempt });
        }
      }
      if (fresh) {
        this.instanceDb = fresh;
        this.instanceDbGeneration++;
        this.instanceDbArchiveResetPending = false;
        this.enqueueInstanceDb = createAsyncQueue();
        this.instanceDbRetryAfter = 0;
        if (oldDb && archiveChanged) {
          // Let queries already running on the old database finish before closing it.
          void oldQueue(async () => undefined)
            .then(() => this.waitForAbandonedInstanceQueries())
            .then(() => {
              this.closeInstanceDbQuietly(oldDb);
            });
        } else if (oldDb) {
          // Closing a DuckDB while its timed-out statement is still running can
          // leave that statement unresolved. Wait until the abandoned query ends.
          void this.waitForAbandonedInstanceQueries().then(() => {
            this.closeInstanceDbQuietly(oldDb);
            this.releaseAbandonedInstanceQueries('old db closed');
          });
        }
      } else {
        this.instanceDbRetryAfter = Date.now() + ArchiveService.INSTANCE_DB_RETRY_COOLDOWN_MS;
        logger.error('Instance DuckDB not replaced; keeping the previous handle and retrying on a later lookup', {
          reason,
          haveHandle: !!oldDb,
        });
      }
    })().finally(() => {
      if (this.instanceDbReset === promise) this.instanceDbReset = null;
    });
    this.instanceDbReset = promise;
    return promise;
  }

  private instanceDbArchiveResetPending = false;
  private missingFingerprintRoots = new Set<string>();

  /** Replace the instance DuckDB to drop cached Parquet metadata after an archive change. */
  private async resetInstanceDbForArchiveChange(): Promise<void> {
    this.instanceDbArchiveResetPending = true;
    // A reset that started before this change may have been followed by reads on its new database.
    if (this.instanceDbReset) await this.instanceDbReset;
    if (!this.instanceDb) {
      // The next lazy creation builds a fresh database with the cache setting.
      this.instanceDbArchiveResetPending = false;
      return;
    }
    await this.resetInstanceDuckDb('archive-changed');
  }

  /** Make sure a usable instance DuckDB exists, creating one if a past failure left none. */
  private async ensureInstanceDb(): Promise<void> {
    const started = Date.now();
    this.beginLookupStep({ step: 'instanceDbReady' });
    if (this.instanceDbReset) await this.instanceDbReset;
    if (this.instanceDbArchiveResetPending && this.instanceDb) {
      if (Date.now() < this.instanceDbRetryAfter) {
        throw new Error('Instance DuckDB unavailable (recent create failure; retrying shortly)');
      }
      await this.resetInstanceDuckDb('archive-changed');
      if (this.instanceDbArchiveResetPending) {
        throw new Error('Instance DuckDB unavailable after archive change');
      }
    }
    this.noteLookupStep({ step: 'instanceDbReady', ms: Date.now() - started });
    if (this.instanceDb) return;
    if (Date.now() < this.instanceDbRetryAfter) {
      throw new Error('Instance DuckDB unavailable (recent create failure; retrying shortly)');
    }
    await this.resetInstanceDuckDb('lazy-init');
    if (!this.instanceDb) {
      throw new Error('Instance DuckDB unavailable');
    }
  }


  getGapIndexRoot(): string {
    return this.gapIndexRoot;
  }

  /**
   * Initialize and verify archive paths. Sets up in-memory DuckDB.
   */
  async initialize(): Promise<void> {
    if (!this.leanActivitiesPath) {
      logger.warn('Lean activities path not configured - archive lookups disabled');
      return;
    }

    try {
      await fs.access(this.leanActivitiesPath);
      
      this.db = await Database.create(':memory:');
      this.instanceDb = await this.createInstanceDb();
      this.pwActDb = await Database.create(':memory:');
      // W11: gap buckets are ~2.8GB; higher threads cut full-mid scans ~2x (profiled).
      const threads = Math.max(1, parseInt(process.env.PGCR_DUCKDB_THREADS || '8', 10) || 8);
      const memLimit = process.env.PGCR_DUCKDB_MEMORY || '8GB';
      await this.dbAll(`SET threads=${threads}`);
      await this.dbAll(`SET memory_limit='${memLimit.replace(/'/g, '')}'`);
      await this.pwActDbAll(`SET threads=${threads}`);
      await this.pwActDbAll(`SET memory_limit='${memLimit.replace(/'/g, '')}'`);
      logger.info('DuckDB initialized for archive reading', {
        threads,
        memLimit,
        instanceDb: true,
        pwActDb: true,
        enableD1InstanceArchive: this.enableD1InstanceArchive,
        instanceLookupTimeoutMs: this.instanceLookupTimeoutMs,
      });
      
      // Determine bucket hash type using test vector
      await this.initializeBucketHashType();
      
      this.archiveAvailable = true;
      // Fire-and-forget: startup and /health never wait on the root range probe.
      this.maybeRefreshGapRootRanges();
      logger.info('Archive initialized', {
        leanActivitiesPath: this.leanActivitiesPath,
        membershipPath: this.membershipPath,
        midLightExtractDir: this.midLightExtractDir,
        compactIndexRoot: this.compactIndexRoot,
        gapIndexRoot: this.gapIndexRoot || '(none)',
        gapIndexSortedRoot: this.gapIndexSortedRoot || '(none)',
        gapExtraRoots: this.gapExtraRoots.length ? this.gapExtraRoots : ['(none)'],
        enableGapLean: this.enableGapLean,
        bucketHashType: this.bucketHashType,
        d1IndexRoots: this.d1IndexRoots.length ? this.d1IndexRoots : ['(none)'],
        enableD1InstanceArchive: this.enableD1InstanceArchive,
      });
    } catch (error) {
      logger.warn('Archive files not accessible or DuckDB init failed', {
        error,
        leanActivitiesPath: this.leanActivitiesPath,
      });
      this.archiveAvailable = false;
    }
  }

  /**
   * Determine the correct hash type (BIGINT vs VARCHAR) for bucket calculation.
   * Test vector: membership_id 4611686018443970323 should map to bucket 115.
   */
  private async initializeBucketHashType(): Promise<void> {
    if (!this.db) {
      return;
    }

    const testMid = '4611686018443970323';
    const expectedBucket = 115;

    try {
      // Try BIGINT first
      const bigintResult = await this.dbAll(
        'SELECT (hash(CAST(? AS BIGINT)) % 256) AS bucket',
        testMid
      );
      const bigintBucket = Number(bigintResult[0]?.bucket);

      if (bigintBucket === expectedBucket) {
        this.bucketHashType = 'BIGINT';
        logger.info('Bucket hash type determined: BIGINT');
        return;
      }

      // Try VARCHAR
      const varcharResult = await this.dbAll(
        'SELECT (hash(CAST(? AS VARCHAR)) % 256) AS bucket',
        testMid
      );
      const varcharBucket = Number(varcharResult[0]?.bucket);

      if (varcharBucket === expectedBucket) {
        this.bucketHashType = 'VARCHAR';
        logger.info('Bucket hash type determined: VARCHAR');
        return;
      }

      logger.warn('Could not determine bucket hash type. Test results:', {
        testMid,
        expectedBucket,
        bigintBucket,
        varcharBucket,
      });
    } catch (error) {
      logger.error('Error determining bucket hash type:', error);
    }
  }

  /**
   * Calculate the bucket number for a membership ID.
   */
  private async calculateBucket(membershipId: string): Promise<number | null> {
    return this.calculateBucketWith(this.dbAll.bind(this), membershipId);
  }

  /** Same hash as calculateBucket, on the instance DuckDB (does not touch history queue). */
  private async calculateBucketOnInstanceDb(membershipId: string): Promise<number | null> {
    return this.calculateBucketWith(this.instanceDbAll.bind(this), membershipId);
  }

  private async calculateBucketWith(
    run: (sql: string, ...params: unknown[]) => Promise<any[]>,
    membershipId: string
  ): Promise<number | null> {
    if (!this.bucketHashType) {
      return null;
    }
    const cached = this.bucketCache.get(membershipId);
    if (cached !== undefined) return cached;

    try {
      const castType = this.bucketHashType === 'BIGINT' ? 'BIGINT' : 'VARCHAR';
      const result = await run(
        `SELECT (hash(CAST(? AS ${castType})) % 256) AS bucket`,
        membershipId
      );
      const bucket = Number(result[0]?.bucket);
      if (!Number.isFinite(bucket)) return null;
      this.bucketCache.set(membershipId, bucket);
      return bucket;
    } catch (error) {
      logger.error('Error calculating bucket:', { error, membershipId });
      return null;
    }
  }

  /**
   * Check if archive is available.
   */
  isAvailable(): boolean {
    return this.archiveAvailable && this.db !== null;
  }

  /**
   * Get activities for a membership from the lean activities archive.
   * Filters by membership_id directly in the lean activities Parquet file.
   */
  async getActivitiesByMembership(membershipId: string): Promise<LeanActivity[]> {
    if (!this.isAvailable() || !this.db) {
      throw new Error('Archive not available');
    }

    try {
      logger.debug('Reading membership activities from lean archive', { membershipId });

      const sql = `
        SELECT 
          instance_id,
          period,
          activity_hash,
          director_activity_hash,
          mode,
          membership_id,
          membership_type,
          display_name,
          character_id,
          completed,
          deaths,
          kills,
          assists,
          duration_seconds,
          standing,
          starting_phase_index,
          fireteam_id,
          is_private,
          dump_id,
          game
        FROM read_parquet(?)
        WHERE membership_id = ?
        ORDER BY period DESC
      `;

      const rows = await this.dbAll(sql, this.leanActivitiesPath, membershipId);
      const activities = rows.map((row: any) => this.mapRowToActivity(row));

      logger.debug('Found activities in archive', {
        membershipId,
        count: activities.length,
      });

      return activities;
    } catch (error) {
      logger.error('Failed to read membership activities from archive', {
        error,
        membershipId,
      });
      throw error;
    }
  }

  /**
   * Roots history + instance PGCR both consult (for reachability audits).
   * Instance lookup must include every D1 act root and gap/extra root history uses.
   */
  listConfiguredGameDataRoots(): GameDataRootDescriptor[] {
    return describeConfiguredGameDataRoots({
      leanActivitiesPath: this.leanActivitiesPath,
      playerActivitiesLitePath: this.playerActivitiesLitePath,
      gapIndexRoot: this.gapIndexRoot,
      gapIndexSortedRoot: this.gapIndexSortedRoot,
      gapIndexExtraRoots: this.gapExtraRoots,
      enableGapLean: this.enableGapLean,
      d1IndexRoots: this.d1IndexRoots,
    });
  }

  /**
   * Get ALL player rows for one game + instance ID.
   * Uses a dedicated DuckDB connection (not the history queue). D1 routes by billion
   * root range then pw/iid_band → membership → act/mid_bucket (never hive-scans all
   * mid_buckets). Player-only peels / incomplete index hits / timeouts / read errors
   * are a miss so callers fall through to Bungie.
   */
  async getActivitiesByInstanceId(instanceId: string, game?: 'D1' | 'D2'): Promise<LeanActivity[]> {
    return (await this.getActivitiesByInstanceIdWithStatus(instanceId, game)).rows;
  }

  /**
   * Same lookup as getActivitiesByInstanceId, but also says whether an empty result is a
   * proven absence or an unproven one (timeout, read error, partial roster, refused assemble).
   * Callers that must not report an unproven miss as "not found" use this.
   */
  async getActivitiesByInstanceIdWithStatus(
    instanceId: string,
    game?: 'D1' | 'D2'
  ): Promise<InstanceLookupOutcome> {
    // "Archive not available" means the archive itself is off. The instance DuckDB is NOT part of
    // that check: it can be replaced or lost at any time and is recreated on demand below, so a
    // timeout can never leave single-game lookups failing forever.
    if (!this.isAvailable() || !this.db) {
      throw new Error('Archive not available');
    }
    const id = String(instanceId ?? '').trim();
    if (!/^\d+$/.test(id)) return { rows: [], unproven: false };

    // Game + instance id: D1 and D2 ids overlap, so they must never share a lookup.
    const key = `${game ?? 'any'}|${id}`;
    if (this.readInstanceMiss(key)) return { rows: [], unproven: false };
    const inflight = this.instanceInflight.get(key);
    if (inflight) {
      const shared = await inflight;
      return { ...shared, rows: [...shared.rows] };
    }

    const status: InstanceLookupStatus = { timedOut: false, incomplete: false };
    const generationBefore = this.instanceDbGeneration;
    const lookupStarted = Date.now();
    const lookup: Promise<InstanceLookupOutcome> = this.withInstanceLookupTimeout(async () => {
      await this.ensureInstanceDb();
      return this.loadActivitiesByInstanceId(id, game);
    }, [], status, { instanceId: id, game, generationBefore, lookupStarted }).then((found) => {
      const rows = [...found];
      if (status.timing) {
        status.timing.rowCount = rows.length;
        logger.debug('Archive instance lookup timing', this.snapshotLookupTiming(status.timing));
      }
      // Only a completed empty read is a miss. Timeouts, read errors, partial
      // rosters, and refused assembles are not cached as absent.
      if (!status.timedOut && !status.incomplete && rows.length === 0) this.rememberInstanceMiss(key);
      else if (rows.length > 0) this.instanceMissCache.delete(key);
      const unproven = rows.length === 0 && (!!status.timedOut || !!status.incomplete);
      return { rows, unproven };
    });
    this.instanceInflight.set(key, lookup);
    try {
      const outcome = await lookup;
      return { ...outcome, rows: [...outcome.rows] };
    } finally {
      if (this.instanceInflight.get(key) === lookup) this.instanceInflight.delete(key);
    }
  }

  /** Drop cached misses after roots, coverage, or overrides change. */
  clearInstanceMissCache(): void {
    this.instanceMissCache.clear();
  }

  private readInstanceMiss(key: string): boolean {
    const until = this.instanceMissCache.get(key);
    if (until == null) return false;
    if (until <= Date.now()) {
      this.instanceMissCache.delete(key);
      return false;
    }
    return true;
  }

  private rememberInstanceMiss(key: string): void {
    if (this.instanceMissCache.size >= ArchiveService.INSTANCE_MISS_CACHE_MAX) {
      const oldest = this.instanceMissCache.keys().next().value;
      if (oldest) this.instanceMissCache.delete(oldest);
    }
    this.instanceMissCache.set(key, Date.now() + this.instanceMissCacheTtlMs);
  }

  private async loadActivitiesByInstanceId(
    instanceId: string,
    game?: 'D1' | 'D2'
  ): Promise<LeanActivity[]> {
    try {
      logger.debug('Reading all activities for instance from archive', { instanceId, game });

      const fromLean = await this.queryInstanceFromLeanFile(instanceId, game);
      if (fromLean.length > 0 && !isPartialArchiveRoster(fromLean)) {
        logger.debug('Found full fireteam in lean archive', {
          instanceId,
          game,
          entryCount: fromLean.length,
        });
        return fromLean;
      }
      if (fromLean.length > 0) {
        logger.info('Archive lean hit is player-only for multiplayer mode; trying fireteam indexes', {
          instanceId,
          game,
          mode: fromLean[0]?.mode,
          entryCount: fromLean.length,
        });
      }

      const fromIndex = await this.queryInstanceAcrossFireteamIndexes(instanceId, game);
      if (fromIndex.length > 0 && isPartialArchiveRoster(fromIndex)) {
        logger.info('Archive fireteam-index hit is player-only for multiplayer mode; treating as miss', {
          instanceId,
          game,
          mode: fromIndex[0]?.mode,
          entryCount: fromIndex.length,
        });
        this.markInstanceLookupIncomplete();
        return [];
      }
      if (fromIndex.length > 0) {
        logger.debug('Found instance rows in fireteam index roots', {
          instanceId,
          game,
          entryCount: fromIndex.length,
        });
      }
      if (fromLean.length > 0 && fromIndex.length === 0) this.markInstanceLookupIncomplete();
      return fromIndex;
    } catch (error) {
      if (error instanceof InstanceLookupCancelled) throw error; // timeout, not an archive failure
      logger.error('Failed to read activities from archive', { error, instanceId, game });
      throw error;
    }
  }

  /**
   * DESCRIBE parquet columns (cached). Paths may be a single file or a hive glob.
   * Instance PGCR must use via:'instance' so DESCRIBE does not block history.
   */
  private async describeParquetColumns(
    parquetPath: string,
    opts?: { hive?: boolean; via?: 'main' | 'instance' }
  ): Promise<Set<string>> {
    const via = opts?.via || 'main';
    const cacheKey = `${via}:${opts?.hive ? 'hive:' : ''}${parquetPath}`;
    let availableColumns = this.parquetSchemaCache.get(cacheKey);
    if (!availableColumns) {
      const from = opts?.hive
        ? 'read_parquet(?, hive_partitioning = true, union_by_name = true)'
        : 'read_parquet(?, union_by_name = true)';
      const run = via === 'instance' ? this.instanceDbAll.bind(this) : this.dbAll.bind(this);
      const schemaResult = await run(`DESCRIBE SELECT * FROM ${from}`, parquetPath);
      availableColumns = new Set(
        schemaResult.map((col: any) => String(col.column_name || '').toLowerCase())
      );
      this.parquetSchemaCache.set(cacheKey, availableColumns);
      this.parquetTypeCache.set(
        cacheKey,
        new Map(
          schemaResult.map((col: any): [string, string] => [
            String(col.column_name || '').toLowerCase(),
            String(col.column_type || '').toUpperCase(),
          ])
        )
      );
    }
    return availableColumns;
  }

  /** Column types recorded by describeParquetColumns (empty until described; callers then fall back safely). */
  private cachedInstanceColumnTypes(parquetPath: string, opts?: { hive?: boolean }): Map<string, string> {
    return this.parquetTypeCache.get(`instance:${opts?.hive ? 'hive:' : ''}${parquetPath}`) ?? new Map();
  }

  /**
   * Build a SELECT list matching LeanActivity, defaulting optional columns the file lacks.
   * Real D1 act roots (d1_final / d1_b2 / d1_b3_hs / d1_b4_hs) have no director_activity_hash.
   */
  private buildLeanActivitySelect(availableColumns: Set<string>): string {
    const has = (col: string) => availableColumns.has(col.toLowerCase());
    const requiredCols = [
      'instance_id',
      'period',
      'activity_hash',
      'mode',
      'membership_id',
      'character_id',
      'completed',
      'deaths',
      'duration_seconds',
      'game',
    ];
    const optionalCols: Record<string, string> = {
      director_activity_hash: '0',
      membership_type: '0',
      display_name: "''",
      kills: '0',
      assists: '0',
      standing: '0',
      starting_phase_index: '0',
      fireteam_id: "''",
      is_private: 'false',
      dump_id: "''",
    };
    const selectCols = requiredCols.map(col => (has(col) ? col : `NULL AS ${col}`));
    for (const [col, defaultVal] of Object.entries(optionalCols)) {
      selectCols.push(has(col) ? col : `${defaultVal} AS ${col}`);
    }
    return selectCols.join(', ');
  }

  private async queryInstanceFromLeanFile(
    instanceId: string,
    game?: 'D1' | 'D2'
  ): Promise<LeanActivity[]> {
    if (!this.leanActivitiesPath) return [];
    const describeStarted = Date.now();
    this.beginLookupStep({ step: 'leanDescribe', path: 'lean' });
    const cols = await this.describeParquetColumns(this.leanActivitiesPath, { via: 'instance' });
    this.noteLookupStep({ step: 'leanDescribe', ms: Date.now() - describeStarted, path: 'lean' });
    const selectCols = this.buildLeanActivitySelect(cols);
    const idPredicate = instanceIdPredicate(this.cachedInstanceColumnTypes(this.leanActivitiesPath));
    const sql = `
      SELECT ${selectCols}
      FROM read_parquet(?, union_by_name = true)
      WHERE ${idPredicate}
        AND (CAST(? AS VARCHAR) IS NULL OR lower(CAST(game AS VARCHAR)) = lower(CAST(? AS VARCHAR)))
    `;
    const gameParam = game ?? null;
    const queryStarted = Date.now();
    this.beginLookupStep({ step: 'leanQuery', path: 'lean' });
    const rows = await this.instanceDbAll(
      sql,
      this.leanActivitiesPath,
      instanceId,
      gameParam,
      gameParam
    );
    this.noteLookupStep({
      step: 'leanQuery',
      ms: Date.now() - queryStarted,
      rows: rows.length,
      path: 'lean',
    });
    return rows.map((row: any) => this.mapRowToActivity(row));
  }

  /**
   * First mid_bucket=N/instances.parquet under a root (skip empty roots; empty is not a failure).
   */
  private async findFirstInstanceParquet(
    root: string,
    actSubdir: boolean
  ): Promise<string | null> {
    const pathMod = await import('path');
    const base = actSubdir ? pathMod.join(root, 'act') : root;
    try {
      const ents = await fs.readdir(base, { withFileTypes: true });
      for (const ent of ents) {
        if (!ent.isDirectory() || !ent.name.startsWith('mid_bucket=')) continue;
        const parquet = pathMod.join(base, ent.name, 'instances.parquet');
        try {
          await fs.access(parquet);
          return parquet;
        } catch {
          /* try next bucket */
        }
      }
    } catch {
      return null;
    }
    return null;
  }

  /**
   * Fireteam rows for one instance. D1: billion-root filter + pw/iid_band → act buckets.
   * D2 gap: hive glob on instance connection (already fast on prod). Never full-scans
   * every D1 mid_bucket. Any failed root read → [] (miss).
   */
  private async queryInstanceAcrossFireteamIndexes(
    instanceId: string,
    game?: 'D1' | 'D2'
  ): Promise<LeanActivity[]> {
    const byKey = new Map<string, LeanActivity>();

    if (game !== 'D2' && this.hasD1Index()) {
      if (!this.enableD1InstanceArchive) {
        logger.info('D1 instance archive disabled; miss', { instanceId });
      } else {
        const d1Rows = await this.queryD1InstanceViaPlayedWith(instanceId);
        for (const activity of d1Rows) {
          if (game && activity.game !== game) continue;
          const key = this.activityDedupeKey(activity);
          const prior = byKey.get(key);
          if (!prior || this.leanRichness(activity) > this.leanRichness(prior)) {
            byKey.set(key, activity);
          }
        }
      }
    }

    if (game !== 'D1' && this.enableGapLean) {
      const gapRows = await this.queryD2InstanceAcrossGapRoots(instanceId);
      for (const activity of gapRows) {
        if (game && activity.game !== game) continue;
        const key = this.activityDedupeKey(activity);
        const prior = byKey.get(key);
        if (!prior || this.leanRichness(activity) > this.leanRichness(prior)) {
          byKey.set(key, activity);
        }
      }
    }

    return Array.from(byKey.values());
  }

  /**
   * Fast D1 instance path: only roots whose billion range contains the id, then
   * one pw/iid_band parquet for memberships (+ buckets in one SQL), then a single
   * batched act read of those mid_bucket files. Large rosters miss immediately.
   * No mid_bucket=* hive scan. New D1 billions (including billion 4): append
   * the root to D1_INDEX_ROOTS — routing follows root count × D1_BILLION, no rebuild.
   */
  private async queryD1InstanceViaPlayedWith(instanceId: string): Promise<LeanActivity[]> {
    const pathMod = await import('path');
    const rootIndexes = d1RootIndexesForInstanceId(instanceId, this.d1IndexRoots.length);
    if (!rootIndexes.length) return [];

    const existing = new Set(filterExistingRoots(this.d1IndexRoots, 'D1 index root'));
    const band = d1PlayedWithBand(instanceId);
    const byKey = new Map<string, LeanActivity>();
    const hashType = this.bucketHashType || 'VARCHAR';

    for (const idx of rootIndexes) {
      const root = this.d1IndexRoots[idx];
      if (!root || !existing.has(root)) continue;

      const pwPath = pathMod.join(root, 'pw', `iid_band=${band}`, 'pw.parquet');
      try {
        await fs.access(pwPath);
      } catch {
        logger.warn('D1 played-with band missing for instance; skipping root (no full mid_bucket scan)', {
          instanceId,
          root,
          band,
          pwPath,
        });
        continue;
      }

      let midBucketRows: Array<{ membership_id: string; bucket: number }> = [];
      try {
        // One scan: distinct mids + membership bucket (avoids N hash round-trips).
        const pwStarted = Date.now();
        this.beginLookupStep({
          step: 'd1BandRead',
          root: pathMod.basename(root),
          band,
          path: 'd1',
        });
        const midRows = await this.instanceDbAll(
          `SELECT DISTINCT
             CAST(membership_id AS VARCHAR) AS membership_id,
             CAST((hash(CAST(membership_id AS ${hashType})) % 256) AS INTEGER) AS bucket
           FROM read_parquet(?)
           WHERE CAST(instance_id AS BIGINT) = CAST(? AS BIGINT)`,
          pwPath.replace(/\\/g, '/'),
          instanceId
        );
        this.noteLookupStep({
          step: 'd1BandRead',
          ms: Date.now() - pwStarted,
          root: pathMod.basename(root),
          band,
          rows: midRows.length,
          path: 'd1',
        });
        midBucketRows = midRows
          .map((r: any) => ({
            membership_id: String(r.membership_id || '').trim(),
            bucket: Number(r.bucket),
          }))
          .filter(
            (r: { membership_id: string; bucket: number }) =>
              r.membership_id && r.membership_id !== '0' && Number.isFinite(r.bucket)
          );
      } catch (err) {
        if (err instanceof InstanceLookupCancelled) throw err;
        const message = err instanceof Error ? err.message : String(err);
        logger.error('Instance fireteam-index root read error; treating lookup as miss', {
          instanceId,
          game: 'D1',
          root,
          pwPath,
          binderError: /binder error/i.test(message),
          error: message,
        });
        this.markInstanceLookupIncomplete();
        return [];
      }

      if (!midBucketRows.length) continue;

      if (midBucketRows.length > this.d1InstanceMaxRoster) {
        logger.info('D1 instance roster too large for archive assemble; miss to Bungie', {
          instanceId,
          root,
          rosterSize: midBucketRows.length,
          maxRoster: this.d1InstanceMaxRoster,
        });
        this.markInstanceLookupIncomplete();
        return [];
      }

      for (const row of midBucketRows) {
        this.bucketCache.set(row.membership_id, row.bucket);
      }

      const buckets = [...new Set(midBucketRows.map(r => r.bucket))];
      let sampleParquet: string | null = null;
      const actPaths: string[] = [];
      for (const bucket of buckets) {
        const actPath = pathMod.join(root, 'act', `mid_bucket=${bucket}`, 'instances.parquet');
        try {
          await fs.access(actPath);
          actPaths.push(actPath.replace(/\\/g, '/'));
          if (!sampleParquet) sampleParquet = actPath;
        } catch {
          /* membership bucket may be sparse */
        }
      }
      if (!actPaths.length || !sampleParquet) continue;

      try {
        const cols = await this.describeParquetColumns(sampleParquet, { via: 'instance' });
        const selectCols = this.buildLeanActivitySelect(cols);
        // Single batched read across all needed mid_bucket files (b2 speed).
        const listSql = actPaths.map(p => `'${p.replace(/'/g, "''")}'`).join(', ');
        const sql = `
          SELECT ${selectCols}
          FROM read_parquet([${listSql}], union_by_name = true)
          WHERE CAST(instance_id AS BIGINT) = CAST(? AS BIGINT)
        `;
        const actStarted = Date.now();
        this.beginLookupStep({
          step: 'd1BucketQuery',
          root: pathMod.basename(root),
          path: 'd1',
        });
        const rows = await this.instanceDbAll(sql, instanceId);
        this.noteLookupStep({
          step: 'd1BucketQuery',
          ms: Date.now() - actStarted,
          root: pathMod.basename(root),
          rows: rows.length,
          path: 'd1',
        });
        for (const row of rows) {
          const activity = { ...this.mapRowToActivity(row), game: 'D1' as const };
          const key = this.activityDedupeKey(activity);
          const prior = byKey.get(key);
          if (!prior || this.leanRichness(activity) > this.leanRichness(prior)) {
            byKey.set(key, activity);
          }
        }
      } catch (err) {
        if (err instanceof InstanceLookupCancelled) throw err;
        const message = err instanceof Error ? err.message : String(err);
        logger.error('Instance fireteam-index root read error; treating lookup as miss', {
          instanceId,
          game: 'D1',
          root,
          sampleParquet,
          binderError: /binder error/i.test(message),
          error: message,
        });
        this.markInstanceLookupIncomplete();
        return [];
      }
    }

    return Array.from(byKey.values());
  }

  /** Every configured D2 gap / extra root, in lookup-priority order, without duplicates. */
  private configuredGapRoots(): string[] {
    return [...new Set([this.gapIndexSortedRoot, this.gapIndexRoot, ...this.gapExtraRoots].filter(Boolean))];
  }

  /** Instance-id range of each D2 gap / extra root proven so far, keyed by the configured path. */
  getGapRootRanges(): ReadonlyMap<string, RootIdRange> {
    return new Map(this.gapRootRanges);
  }

  /** Kick off a background range refresh when none is running and the cached ranges are stale. */
  private maybeRefreshGapRootRanges(): void {
    if (this.gapRootRangeProbe || !this.enableGapLean) return;
    if (Date.now() - this.gapRootRangesAt < ArchiveService.GAP_ROOT_RANGE_TTL_MS) return;
    void this.refreshGapRootRanges();
  }

  /**
   * Read each configured gap root's instance_id [min, max] from parquet row-group statistics
   * (footers only, no data scan). Runs on its own small DuckDB so it never queues behind or in front
   * of a visitor's lookup. Never throws; a root that cannot be read stays "unknown" (always queried).
   */
  private gapRootFingerprintCheck: Promise<void> | null = null;
  private finishGapRootFingerprintCheck: (() => void) | null = null;

  refreshGapRootRanges(): Promise<void> {
    if (this.gapRootRangeProbe) return this.gapRootRangeProbe;
    let finish!: () => void;
    const check = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const done = () => {
      finish();
      if (this.gapRootFingerprintCheck === check) {
        this.gapRootFingerprintCheck = null;
        this.finishGapRootFingerprintCheck = null;
      }
    };
    this.gapRootFingerprintCheck = check;
    this.finishGapRootFingerprintCheck = done;
    const probe: Promise<void> = this.runGapRootRangeRefresh()
      .catch((error) => {
        logger.warn('Gap root range refresh failed; ranges stay as they were', {
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        done();
        if (this.gapRootRangeProbe === probe) this.gapRootRangeProbe = null;
      });
    this.gapRootRangeProbe = probe;
    return probe;
  }

  /**
   * Phase 1 (stat-only, well under a second): fingerprint each root, reuse any persisted range whose
   * fingerprint still matches, and evaluate each root's pre-built instance index. Routing and the
   * index are active from here on. Phase 2 (slow, background): footer-probe only the roots that
   * still have no proven range, then persist the results.
   */
  private async runGapRootRangeRefresh(): Promise<void> {
    const roots = filterExistingRoots(this.configuredGapRoots(), 'Gap index root');
    const cache = await loadRootRangeCache(this.rootRangeCachePath);
    const needProbe: Array<{ root: string; fingerprint: string }> = [];
    let archiveChanged = false;

    // A configured root whose directory disappeared is omitted from the existing roots.
    for (const root of [...this.rootFingerprints.keys()]) {
      if (!roots.includes(root)) {
        archiveChanged = true;
        this.clearInstanceMissCache();
        this.missingFingerprintRoots.add(root);
        this.rootFingerprints.delete(root);
        this.gapRootRanges.delete(root);
        this.gapRootIndexes.delete(root);
      }
    }

    for (const root of roots) {
      const fingerprint = await fingerprintRoot(root);
      if (!fingerprint) {
        // Cannot identify the root: nothing about it can be trusted, so it stays unknown.
        if (this.rootFingerprints.has(root)) {
          this.clearInstanceMissCache();
          archiveChanged = true;
          this.missingFingerprintRoots.add(root);
        }
        this.rootFingerprints.delete(root);
        this.gapRootRanges.delete(root);
        this.gapRootIndexes.delete(root);
        continue;
      }
      if (this.rootFingerprints.get(root) !== fingerprint) {
        // New or changed root: previously derived range/index no longer apply.
        if (this.rootFingerprints.has(root) || this.missingFingerprintRoots.has(root)) {
          archiveChanged = true;
        }
        this.missingFingerprintRoots.delete(root);
        this.rootFingerprints.set(root, fingerprint);
        this.gapRootRanges.delete(root);
        this.rootProbeBackoffUntil.delete(root);
        this.clearInstanceMissCache();
      }
      if (!this.gapRootRanges.has(root)) {
        const cached = cache.get(root);
        if (cached && cached.fingerprint === fingerprint) {
          this.gapRootRanges.set(root, { min: BigInt(cached.min), max: BigInt(cached.max) });
          logger.info('Gap root instance range restored from cache', { root: nodePath.basename(root) });
        } else if (Date.now() >= (this.rootProbeBackoffUntil.get(root) ?? 0)) {
          needProbe.push({ root, fingerprint });
        }
      }
      if (await this.refreshRootIndexState(root, fingerprint)) archiveChanged = true;
    }
    // One fresh instance database per refresh, only when a root or its index actually changed.
    if (archiveChanged) await this.resetInstanceDbForArchiveChange();
    // Ranges and indexes are usable now; the slow probe below must not delay the next recheck.
    this.gapRootRangesAt = Date.now();
    this.finishGapRootFingerprintCheck?.();
    if (!needProbe.length) return;

    let probeDb: Database | null = null;
    const updates = new Map<string, RootRangeCacheEntry>();
    try {
      probeDb = await Database.create(':memory:');
      await probeDb.all('SET threads=2');
      await probeDb.all("SET memory_limit='1GB'");
      for (const { root, fingerprint } of needProbe) {
        const started = Date.now();
        try {
          const range = await this.probeGapRootRange(probeDb, root);
          if (range) {
            this.gapRootRanges.set(root, range);
            this.clearInstanceMissCache();
            updates.set(root, { fingerprint, min: String(range.min), max: String(range.max) });
            logger.info('Gap root instance range probed', {
              root: nodePath.basename(root),
              ms: Date.now() - started,
            });
          } else {
            this.gapRootRanges.delete(root);
            this.rootProbeBackoffUntil.set(root, Date.now() + ArchiveService.GAP_ROOT_PROBE_BACKOFF_MS);
          }
        } catch (error) {
          this.gapRootRanges.delete(root);
          this.rootProbeBackoffUntil.set(root, Date.now() + ArchiveService.GAP_ROOT_PROBE_BACKOFF_MS);
          logger.warn('Gap root instance range probe failed; root stays unknown (always queried)', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    } catch (error) {
      logger.warn('Gap root range probe could not start; ranges stay unknown', {
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      await probeDb?.close().catch(() => undefined);
    }
    if (updates.size) await saveRootRangeCache(this.rootRangeCachePath, updates);
  }

  /** Track whether a root's pre-built instance index can be trusted right now. */
  /** Returns true when a previously loaded index was rebuilt, removed, or replaced. */
  private async refreshRootIndexState(root: string, fingerprint: string): Promise<boolean> {
    const state = await loadInstanceIndex(root, fingerprint);
    const previous = this.gapRootIndexes.get(root);
    if (state.status === 'valid') {
      if (!this.gapRootIndexes.has(root)) {
        this.clearInstanceMissCache();
        logger.info('Instance index active for gap root', {
          root: nodePath.basename(root),
          rows: state.manifest.rows,
          bands: state.manifest.bands.length,
        });
      }
      this.gapRootIndexes.set(root, { manifest: state.manifest, bands: state.bands });
      return !!previous && JSON.stringify(previous.manifest) !== JSON.stringify(state.manifest);
    }
    this.gapRootIndexes.delete(root);
    if (state.status === 'stale') {
      const key = `${root}|${state.reason}`;
      if (!this.staleIndexWarned.has(key)) {
        this.staleIndexWarned.add(key);
        logger.warn('Instance index not used (rebuild it); lookups fall back to scanning this root', {
          root: nodePath.basename(root),
          reason: state.reason,
        });
      }
    }
    return !!previous;
  }

  /**
   * [min, max] instance_id of one root from its parquet footers, or null when it cannot be proven
   * (no files, an instance_id column that is not an integer type, or missing statistics in any row
   * group). Never a guess: null means "unknown", which the lookup treats as "must query".
   */
  private async probeGapRootRange(probeDb: Database, root: string): Promise<RootIdRange | null> {
    const stats = await probeRootStats(probeDb, root);
    return stats ? { min: stats.min, max: stats.max } : null;
  }

  /**
   * Rows of one instance from `fromSql` (a read_parquet source over bucket files). The id compare is
   * native (see instanceIdPredicate); `membershipIds`, when given, also narrows by player, which lets
   * parquet statistics skip row groups wherever a bucket file is ordered by membership.
   */
  private async readGapInstanceRows(
    sample: string,
    fromSql: string,
    fromParams: unknown[],
    instanceId: string,
    membershipIds?: string[],
    indexedBuckets?: Array<{ file: string; membershipIds: string[] }>
  ): Promise<any[]> {
    const cols = await this.describeParquetColumns(sample, { via: 'instance' });
    const selectCols = this.buildLeanActivitySelect(cols);
    const types = this.cachedInstanceColumnTypes(sample);
    let memberPredicate = '';
    const midType = (types.get('membership_id') || '').toUpperCase();
    if (membershipIds?.length && membershipIds.every((m) => /^\d+$/.test(m))) {
      if (INTEGER_COLUMN_TYPES.has(midType)) {
        memberPredicate = ` AND membership_id IN (${membershipIds.join(', ')})`;
      } else if (midType === 'VARCHAR') {
        memberPredicate = ` AND membership_id IN (${membershipIds.map((m) => `'${m}'`).join(', ')})`;
      }
    }
    const sql = `
      SELECT ${selectCols}
      FROM ${fromSql}
      WHERE ${instanceIdPredicate(types)}${memberPredicate}
    `;

    // Bucket files are ordered by membership_id, while every row group spans a wide range of
    // instance ids. DuckDB treats a multi-value IN list as an optional filter and does not prune
    // row groups with it. Read each bucket for only the memberships the index recorded there.
    if (
      indexedBuckets?.length &&
      memberPredicate &&
      membershipIds &&
      membershipIds.length > 1
    ) {
      const literal = (m: string) => (midType === 'VARCHAR' ? `'${m}'` : m);
      const quote = (p: string) => `'${p.replace(/\\/g, '/').replace(/'/g, "''")}'`;
      const pairCount = indexedBuckets.reduce((n, b) => n + b.membershipIds.length, 0);
      const branches: string[] = [];
      const addBranch = (file: string, predicate: string) => {
        branches.push(`
      SELECT ${selectCols}
      FROM read_parquet([${quote(file)}], hive_partitioning = true, union_by_name = true)
      WHERE ${instanceIdPredicate(types)}${memberPredicate} AND ${predicate}`);
      };
      for (const bucket of indexedBuckets) {
        if (bucket.membershipIds.length === 1 || pairCount <= 24) {
          for (const m of bucket.membershipIds) {
            addBranch(bucket.file, `membership_id = ${literal(m)}`);
          }
        } else {
          // Large rosters: one branch per bucket keeps planning cheap.
          addBranch(
            bucket.file,
            `membership_id IN (SELECT unnest([${bucket.membershipIds.map(literal).join(', ')}]))`
          );
        }
      }
      try {
        return await this.instanceDbAll(
          branches.join('\n      UNION ALL'),
          ...branches.map(() => instanceId)
        );
      } catch (err) {
        if (err instanceof InstanceLookupCancelled || this.instanceLookupCtx.getStore()?.cancelled) {
          throw err;
        }
        // A bucket whose schema differs from the sample may need the original unified read.
        const message = err instanceof Error ? err.message : String(err);
        // DuckDB can fail to serialize the original error. After the bounded retries, use the same
        // unified read of these indexed buckets, which also handles buckets with different schemas.
        const nativeErrorLost =
          /Serialization Error: Failed to parse JSON string|TransactionContext Error: cannot start a transaction within a transaction/i.test(message);
        if (!nativeErrorLost && !/binder error|conversion error|catalog error|mismatch type|type mismatch/i.test(message)) {
          throw err;
        }
        logger.debug('Per-bucket instance lookup could not use separate schemas; reading buckets together');
      }
    }
    return this.instanceDbAll(sql, ...fromParams, instanceId);
  }

  /**
   * Bounded lookup of one instance in one root through its pre-built index: read the single index
   * band file for the id (small, sorted, statistics-pruned), then read only the bucket files of the
   * players it names. Returns rows, `[]` for a proven absence, or null when the index cannot answer
   * safely (damaged, root changed since it was built, or its promise is not borne out by the data).
   */
  private async queryRootViaInstanceIndex(
    root: string,
    sample: string,
    id: bigint,
    instanceId: string
  ): Promise<any[] | null> {
    const index = this.gapRootIndexes.get(root);
    if (!index) return null;
    const quote = (p: string) => `'${p.replace(/\\/g, '/').replace(/'/g, "''")}'`;

    // "Not in the index" is only a proof of absence while the root is unchanged since the build.
    const provenAbsent = async (): Promise<any[] | null> => {
      if ((await fingerprintRoot(root)) === index.manifest.fingerprint) return [];
      this.gapRootIndexes.delete(root);
      // The fallback root scan must not use metadata cached before this change.
      await this.resetInstanceDbForArchiveChange();
      return null;
    };

    const band = instanceIndexBand(id);
    if (!index.bands.has(band)) return provenAbsent();
    const bandFiles = await listInstanceIndexBandFiles(root, band);
    if (!bandFiles.length) {
      logger.warn('Instance index band listed but missing on disk; scanning this root instead', {
        root: nodePath.basename(root),
        band,
      });
      return null;
    }

    const indexStarted = Date.now();
    this.beginLookupStep({
      step: 'indexRead',
      root: nodePath.basename(root),
      band,
      path: 'index',
    });
    const members = await this.instanceDbAll(
      `SELECT CAST(membership_id AS VARCHAR) AS membership_id, CAST(mid_bucket AS INTEGER) AS mid_bucket
       FROM read_parquet([${bandFiles.map(quote).join(', ')}])
       WHERE instance_id = TRY_CAST(? AS BIGINT)`,
      instanceId
    );
    this.noteLookupStep({
      step: 'indexRead',
      ms: Date.now() - indexStarted,
      root: nodePath.basename(root),
      band,
      rows: members.length,
      path: 'index',
    });
    if (!members.length) return provenAbsent();

    const buckets = [...new Set(members.map((m: any) => Number(m.mid_bucket)))];
    if (buckets.some((b) => !Number.isInteger(b) || b < 0)) return null;
    const bucketFiles = buckets.map((b) => nodePath.join(root, `${ROOT_BUCKET_PREFIX}${b}`, ROOT_BUCKET_FILE));
    const present = await Promise.all(bucketFiles.map((f) => fs.access(f).then(() => true, () => false)));
    if (present.some((ok) => !ok)) return null;

    const queryStarted = Date.now();
    this.beginLookupStep({
      step: 'indexQuery',
      root: nodePath.basename(root),
      band,
      path: 'index',
    });
    const membersByBucket = new Map<number, Set<string>>(buckets.map((b) => [b, new Set<string>()]));
    for (const m of members) {
      membersByBucket.get(Number(m.mid_bucket))?.add(String(m.membership_id));
    }
    const indexedBuckets = buckets.map((b, i) => ({
      file: bucketFiles[i],
      membershipIds: [...(membersByBucket.get(b) ?? [])],
    }));
    const membershipIds: string[] = [...new Set<string>(members.map((m: { membership_id: unknown }) => String(m.membership_id)))];
    const fromSql = `read_parquet([${bucketFiles.map(quote).join(', ')}], hive_partitioning = true, union_by_name = true)`;
    let rows = await this.readGapInstanceRows(
      sample,
      fromSql,
      [],
      instanceId,
      membershipIds,
      indexedBuckets
    );
    // If the per-bucket read returned fewer rows than the index lists, repeat the original unified
    // read so an unusual bucket layout cannot drop rows.
    if (membershipIds.length > 1 && rows.length > 0 && rows.length < members.length) {
      rows = await this.readGapInstanceRows(sample, fromSql, [], instanceId, membershipIds);
    }
    this.noteLookupStep({
      step: 'indexQuery',
      ms: Date.now() - queryStarted,
      root: nodePath.basename(root),
      band,
      rows: rows.length,
      path: 'index',
    });
    // The index said this game exists; finding nothing means the index and data disagree.
    return rows.length > 0 ? rows : null;
  }

  /** D2 gap / 10–16B instance hive glob on the instance DuckDB connection. */
  private async queryD2InstanceAcrossGapRoots(instanceId: string): Promise<LeanActivity[]> {
    const pathMod = await import('path');
    const existingRoots = filterExistingRoots(this.configuredGapRoots(), 'Gap index root');
    this.maybeRefreshGapRootRanges();
    // Wait only for the fingerprint check, so a changed root is read through a fresh database.
    if (this.gapRootFingerprintCheck) await this.gapRootFingerprintCheck;
    if (this.instanceDbArchiveResetPending) await this.ensureInstanceDb();
    // Only roots whose known range can hold this id, best match first; unknown roots always stay.
    const id = parseInstanceId(instanceId);
    const gapRoots = id === null ? existingRoots : orderRootsForInstance(existingRoots, this.gapRootRanges, id);
    if (gapRoots.length < existingRoots.length) {
      logger.debug('Gap roots pruned by instance id range', {
        instanceId,
        queried: gapRoots.length,
        skipped: existingRoots.length - gapRoots.length,
      });
    }
    const byKey = new Map<string, LeanActivity>();

    for (const root of gapRoots) {
      // A full roster from an earlier (better-matching) root settles it; a partial one keeps going.
      if (byKey.size > 0 && !isPartialArchiveRoster([...byKey.values()])) break;
      this.noteLookupStep({
        step: 'rootPicked',
        ms: 0,
        root: pathMod.basename(root),
        band: id === null ? undefined : instanceIndexBand(id),
        path: this.gapRootIndexes.has(root) ? 'index' : 'scan',
      });
      const sample = await this.findFirstInstanceParquet(root, false);
      if (!sample) continue;
      const glob = pathMod.join(root, 'mid_bucket=*', 'instances.parquet').replace(/\\/g, '/');
      try {
        // Bounded path first: a pre-built, validated instance index names the exact players and
        // bucket files, so a huge root is never scanned. Null means "cannot answer safely" (no
        // index, stale/damaged index, inconsistent data) and falls through to the scan below,
        // which is slower but never reports a false miss.
        let rows: any[] | null = null;
        if (id !== null && this.gapRootIndexes.has(root)) {
          try {
            rows = await this.queryRootViaInstanceIndex(root, sample, id, instanceId);
          } catch (indexErr) {
            if (indexErr instanceof InstanceLookupCancelled) throw indexErr;
            logger.warn('Instance index lookup failed; scanning this root instead', {
              instanceId,
              root: nodePath.basename(root),
              error: indexErr instanceof Error ? indexErr.message : String(indexErr),
            });
            rows = null;
          }
        }
        if (rows === null) {
          const scanStarted = Date.now();
          this.beginLookupStep({
            step: 'rootScan',
            root: pathMod.basename(root),
            path: 'scan',
          });
          rows = await this.readGapInstanceRows(
            sample,
            'read_parquet(?, hive_partitioning = true, union_by_name = true)',
            [glob],
            instanceId
          );
          this.noteLookupStep({
            step: 'rootScan',
            ms: Date.now() - scanStarted,
            root: pathMod.basename(root),
            rows: rows.length,
            path: 'scan',
          });
        }
        for (const row of rows) {
          const activity = forceGapLeanGame(this.mapRowToActivity(row));
          const key = this.activityDedupeKey(activity);
          const prior = byKey.get(key);
          if (!prior || this.leanRichness(activity) > this.leanRichness(prior)) {
            byKey.set(key, activity);
          }
        }
      } catch (err) {
        // A timed-out/cancelled lookup is not a root failure: stop quietly (already a miss).
        if (err instanceof InstanceLookupCancelled) throw err;
        const message = err instanceof Error ? err.message : String(err);
        logger.error('Instance fireteam-index root read error; treating lookup as miss', {
          instanceId,
          game: 'D2',
          root,
          sampleParquet: sample,
          glob,
          binderError: /binder error/i.test(message),
          error: message,
        });
        this.markInstanceLookupIncomplete();
        return [];
      }
    }
    return Array.from(byKey.values());
  }

  /**
   * Get a single activity by instance ID from the lean activities archive.
   * Returns first entry only (for backward compatibility).
   */
  /**
   * D1 display names for (D1 instance, membership) pairs, batched by D1 root.
   * Reads the lean archive and only each partner's D1 act bucket; never reads D2 reports.
   * Returns names in request order.
   */
  async getD1PartnerNames(
    requests: Array<{ instanceId: string; membershipId: string }>
  ): Promise<Array<string | null>> {
    const out: Array<string | null> = requests.map(() => null);
    if (!this.isAvailable() || !this.db) return out;
    const max = 9223372036854775807n;
    const valid = requests
      .map((r, i) => ({ instanceId: r.instanceId, membershipId: r.membershipId, i }))
      .filter((r) => /^\d{1,19}$/.test(r.instanceId) && /^\d{1,19}$/.test(r.membershipId) &&
        BigInt(r.instanceId) <= max && BigInt(r.membershipId) <= max);
    if (!valid.length) return out;

    const run = this.pwActDb ? this.pwActDbAll.bind(this) : this.dbAll.bind(this);
    const lit = (s: string) => `'${s.replace(/\\/g, '/').replace(/'/g, "''")}'`;
    const found = new Map<string, string>();
    const keyOf = (iid: unknown, mid: unknown) => `${String(iid)}|${String(mid)}`;
    const pairKey = (p: { instanceId: string; membershipId: string }) =>
      keyOf(BigInt(p.instanceId), BigInt(p.membershipId));

    const read = async (files: string[], pairs: typeof valid, lean: boolean): Promise<void> => {
      if (!files.length || !pairs.length) return;
      const src = `read_parquet([${files.map(lit).join(',')}], union_by_name=true)`;
      const cacheKey = `d1names|${files[0]}`;
      let cols = this.d1NameSchemaCache.get(cacheKey);
      if (!cols) {
        const desc = await run(`DESCRIBE SELECT * FROM read_parquet(${lit(files[0])})`);
        cols = new Set<string>(desc.map((c: { column_name: string }) => String(c.column_name).toLowerCase()));
        this.d1NameSchemaCache.set(cacheKey, cols);
      }
      if (!cols.has('display_name')) return;
      const values = pairs.map((p) => `(${BigInt(p.instanceId)}, ${BigInt(p.membershipId)})`).join(',');
      const ids = [...new Set(pairs.map((p) => String(BigInt(p.instanceId))))].join(',');
      const mids = [...new Set(pairs.map((p) => String(BigInt(p.membershipId))))].join(',');
      const gameFilter = lean && cols.has('game') ? "AND lower(CAST(a.game AS VARCHAR)) = 'd1'" : '';
      const rows = await run(`
        WITH q(instance_id, membership_id) AS (SELECT * FROM (VALUES ${values}))
        SELECT CAST(a.instance_id AS VARCHAR) AS instance_id,
               CAST(a.membership_id AS VARCHAR) AS membership_id,
               min(CAST(a.display_name AS VARCHAR)) AS display_name
        FROM ${src} a
        JOIN q ON CAST(a.instance_id AS BIGINT) = q.instance_id
              AND CAST(a.membership_id AS BIGINT) = q.membership_id
        WHERE a.instance_id IN (${ids}) AND a.membership_id IN (${mids})
          AND a.display_name IS NOT NULL AND CAST(a.display_name AS VARCHAR) <> ''
          ${gameFilter}
        GROUP BY a.instance_id, a.membership_id`);
      for (const r of rows) {
        const k = keyOf(r.instance_id, r.membership_id);
        if (!found.has(k)) found.set(k, String(r.display_name));
      }
    };

    // Give each activity file only its own partners, so DuckDB can prune row groups by membership.
    // One scan across many files with every partner's ids reads far more data.
    const readActFiles = async (
      files: string[],
      pairs: typeof valid,
      bucketOf: Map<string, number>
    ): Promise<void> => {
      if (!files.length || !pairs.length) return;
      const cacheKey = `d1names|${files[0]}`;
      let cols = this.d1NameSchemaCache.get(cacheKey);
      if (!cols) {
        const desc = await run(`DESCRIBE SELECT * FROM read_parquet(${lit(files[0])})`);
        cols = new Set<string>(desc.map((c: { column_name: string }) => String(c.column_name).toLowerCase()));
        this.d1NameSchemaCache.set(cacheKey, cols);
      }
      if (!cols.has('display_name')) return;

      const byBucket = new Map<number, typeof valid>();
      for (const p of pairs) {
        const b = bucketOf.get(String(BigInt(p.membershipId)));
        if (b === undefined) continue;
        const list = byBucket.get(b);
        if (list) list.push(p);
        else byBucket.set(b, [p]);
      }
      const queries: string[] = [];
      for (const f of files) {
        const match = /mid_bucket=(\d+)[\\/]instances\.parquet$/.exec(f);
        const list = match ? byBucket.get(Number(match[1])) : undefined;
        if (!list?.length) continue;
        const values = list.map((p) => `(${BigInt(p.instanceId)}, ${BigInt(p.membershipId)})`).join(',');
        const ids = [...new Set(list.map((p) => String(BigInt(p.instanceId))))].join(',');
        const mids = [...new Set(list.map((p) => String(BigInt(p.membershipId))))].join(',');
        queries.push(`
          SELECT CAST(a.instance_id AS VARCHAR) AS instance_id,
                 CAST(a.membership_id AS VARCHAR) AS membership_id,
                 min(CAST(a.display_name AS VARCHAR)) AS display_name
          FROM read_parquet(${lit(f)}) a
          JOIN (SELECT * FROM (VALUES ${values}) v(instance_id, membership_id)) q
            ON CAST(a.instance_id AS BIGINT) = q.instance_id
           AND CAST(a.membership_id AS BIGINT) = q.membership_id
          WHERE a.membership_id IN (${mids}) AND a.instance_id IN (${ids})
            AND a.display_name IS NOT NULL AND CAST(a.display_name AS VARCHAR) <> ''
          GROUP BY a.instance_id, a.membership_id`);
      }
      for (let i = 0; i < queries.length; i += 25) {
        const rows = await run(queries.slice(i, i + 25).join(' UNION ALL '));
        for (const r of rows) {
          const k = keyOf(r.instance_id, r.membership_id);
          if (!found.has(k)) found.set(k, String(r.display_name));
        }
      }
    };

    if (this.leanActivitiesPath) {
      await read([this.leanActivitiesPath], valid, true);
    }

    let remaining = valid.filter((p) => !found.has(pairKey(p)));
    if (remaining.length && this.hasD1Index() && this.enableD1InstanceArchive && this.bucketHashType) {
      const castType = this.bucketHashType === 'BIGINT' ? 'BIGINT' : 'VARCHAR';
      const mids = [...new Set(remaining.map((p) => String(BigInt(p.membershipId))))];
      const bucketRows = await run(`SELECT CAST(mid AS VARCHAR) AS mid,
          CAST(hash(CAST(mid AS ${castType})) % 256 AS INTEGER) AS bucket
          FROM (VALUES ${mids.map((m) => `(${m})`).join(',')}) v(mid)`);
      const bucketOf = new Map<string, number>(
        bucketRows.map((r: { mid: string; bucket: number }) => [String(r.mid), Number(r.bucket)])
      );
      const pathMod = await import('path');
      const existing = new Set(filterExistingRoots(this.d1IndexRoots, 'D1 index root'));

      for (let ri = 0; ri < this.d1IndexRoots.length && remaining.length; ri++) {
        const root = this.d1IndexRoots[ri];
        if (!existing.has(root)) continue;
        const pairs = remaining.filter((p) =>
          d1RootIndexesForInstanceId(String(BigInt(p.instanceId)), this.d1IndexRoots.length).includes(ri));
        const buckets = new Set(
          pairs.map((p) => bucketOf.get(String(BigInt(p.membershipId)))).filter((b): b is number => b !== undefined)
        );
        const files: string[] = [];
        for (const b of buckets) {
          const f = pathMod.join(root, 'act', `mid_bucket=${b}`, 'instances.parquet');
          try {
            await fs.access(f);
            files.push(f);
          } catch { /* sparse bucket */ }
        }
        await readActFiles(files, pairs, bucketOf);
        remaining = remaining.filter((p) => !found.has(pairKey(p)));
      }
    }

    for (const p of valid) out[p.i] = found.get(pairKey(p)) || null;
    return out;
  }

  private d1NameSchemaCache = new Map<string, Set<string>>();

  async getActivityByInstanceId(instanceId: string, game?: 'D1' | 'D2'): Promise<LeanActivity | null> {
    const activities = await this.getActivitiesByInstanceId(instanceId, game);
    return activities.length > 0 ? activities[0] : null;
  }

  /**
   * Normalize a period timestamp to ISO 8601 with Z suffix.
   * Archive periods are UTC but lack zone info (e.g. "2025-03-16 21:43:05"),
   * which browsers parse as local time. Normalize to "2025-03-16T21:43:05Z".
   * 
   * DuckDB TIMESTAMP columns return as JavaScript Date objects, which must be
   * converted to ISO UTC strings (toISOString()) to avoid timezone-dependent serialization.
   */
  private normalizeArchivePeriod(period: unknown): string {
    if (!period) {
      return '';
    }
    
    // DuckDB TIMESTAMP columns come back as Date objects
    // Note: DuckDB Date objects may fail instanceof check (cross-realm issue), so also check constructor name
    const isDateObject = period instanceof Date || 
                         (typeof period === 'object' && (period as any)?.constructor?.name === 'Date');
    
    if (isDateObject && typeof (period as any).toISOString === 'function') {
      // toISOString() always returns UTC format: "2014-10-26T18:57:22.000Z"
      // Remove milliseconds (.000) to match archive format exactly
      return (period as Date).toISOString().replace(/\.\d{3}Z$/, 'Z');
    }
    
    const raw = String(period).trim();
    if (!raw) {
      return '';
    }
    // Already ISO 8601 with Z? Return as-is.
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(raw)) {
      return raw;
    }
    // UTC timestamp without zone: "2025-03-16 21:43:05" -> parse as UTC
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)) {
      return raw.replace(' ', 'T') + 'Z';
    }
    // ISO 8601 without Z: "2025-03-16T21:43:05" -> append Z
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(raw)) {
      return raw + 'Z';
    }
    // Return as-is if format not recognized (fallback)
    return raw;
  }

  /**
   * Map DuckDB row to LeanActivity type.
   * Handles lowercase 'd2'/'d1' game values and normalizes periods to ISO 8601 with Z.
   */
  private mapRowToActivity(row: any): LeanActivity {
    let game: 'D1' | 'D2' = 'D2';
    const gameStr = String(row.game || '').toLowerCase();
    if (gameStr === 'd1') {
      game = 'D1';
    } else if (gameStr === 'd2') {
      game = 'D2';
    }

    const statsMissing =
      game === 'D1' &&
      row.kills == null &&
      row.deaths == null &&
      row.assists == null &&
      row.duration_seconds == null;

    return {
      instance_id: String(row.instance_id ?? ''),
      period: this.normalizeArchivePeriod(row.period),
      activity_hash: Number(row.activity_hash ?? 0),
      director_activity_hash: Number(row.director_activity_hash ?? 0),
      mode: Number(row.mode ?? 0),
      membership_id: String(row.membership_id ?? ''),
      membership_type: Number(row.membership_type ?? 0),
      display_name: String(row.display_name ?? ''),
      character_id: String(row.character_id ?? ''),
      // Preserve source completed (including null). Do not invent false when stats are missing.
      completed: sourceCompleted(row.completed),
      deaths: statsMissing ? 0 : Number(row.deaths ?? 0),
      kills: statsMissing ? 0 : Number(row.kills ?? 0),
      assists: statsMissing ? 0 : Number(row.assists ?? 0),
      duration_seconds: statsMissing ? 0 : Number(row.duration_seconds ?? 0),
      standing: Number(row.standing ?? 0),
      starting_phase_index: Number(row.starting_phase_index ?? 0),
      fireteam_id: String(row.fireteam_id ?? ''),
      is_private: Boolean(row.is_private),
      dump_id: String(row.dump_id ?? ''),
      game,
      ...(statsMissing ? { stats_missing: true } : {}),
    };
  }

  setD1CharacterStatus(svc: D1CharacterStatusService | null): void {
    this.d1CharacterStatus = svc;
  }

  getD1CharacterStatus(): D1CharacterStatusService | null {
    return this.d1CharacterStatus;
  }

  /**
   * Multi-tier lookup for player activities.
   * Tries: lite ? per-mid extract ? compact ids ? absent.
   * Never falls through if a tier knows the player (even if filters leave 0 rows).
   * Tracks all tier errors in coverage.notes.
   */
  /**
   * Multi-tier lookup, then (D1 only) drop games on characters that are no longer on the
   * account (deleted characters), using Bungie's current character list (cached). Fails open.
   */
  async getPlayerActivitiesMultiTier(
    membershipId: string,
    options?: {
      game?: 'D1' | 'D2';
      fromPeriod?: string;
      toPeriod?: string;
      limit?: number;
      /** When true, D1 act reads use the isolated Played With DuckDB. */
      usePlayedWithDb?: boolean;
    }
  ): Promise<PlayerActivitiesResult> {
    let result: PlayerActivitiesResult;
    try {
      result = await this.getPlayerActivitiesMultiTierUnfiltered(membershipId, options);
    } catch (error) {
      // One explicit retry for transient DuckDB races (e.g. Serialization / Parameter Not Resolved).
      logger.warn('Multi-tier activity read failed; retrying once', {
        membershipId,
        error: String(error),
      });
      try {
        result = await this.getPlayerActivitiesMultiTierUnfiltered(membershipId, options);
      } catch (retryError) {
        logger.error('Multi-tier activity read failed after retry', {
          membershipId,
          error: String(retryError),
        });
        return {
          activities: [],
          knownPlayer: false,
          readError: true,
          tier: {
            level: 'absent',
            source: 'none',
            notes: [`Activity read failed: ${String(retryError)}`],
          },
        };
      }
    }
    if (result.readError) {
      return result;
    }
    if (options?.game !== 'D1' || !this.d1CharacterStatus || result.activities.length === 0) {
      this.rememberActivityList(membershipId, options?.game, result);
      return result;
    }
    const typeCounts = new Map<number, number>();
    for (const a of result.activities) {
      if (a.membership_type === 1 || a.membership_type === 2) {
        typeCounts.set(a.membership_type, (typeCounts.get(a.membership_type) || 0) + 1);
      }
    }
    const membershipType = [...typeCounts.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? null;
    let current: Set<string> | null = null;
    try {
      current = await this.d1CharacterStatus.getCurrentCharacterIds(membershipId, membershipType);
    } catch (error) {
      logger.warn('D1 character filter skipped (fail open)', { error: String(error) });
      current = null;
    }
    if (!current) {
      return {
        ...result,
        tier: { ...result.tier, notes: [...(result.tier.notes || []), 'D1 deleted-character filter unavailable (Bungie unreachable, no cache)'] },
      };
    }
    const { kept, excluded, excludedCharacters } = excludeNonCurrentD1Characters(result.activities, current);
    if (excluded === 0) {
      this.rememberActivityList(membershipId, options?.game, result);
      return result;
    }
    const filtered: PlayerActivitiesResult = {
      ...result,
      activities: kept,
      tier: {
        ...result.tier,
        notes: [
          ...(result.tier.notes || []),
          `D1: excluded ${excluded} rows on ${excludedCharacters.length} deleted character(s)`,
        ],
      },
    };
    this.rememberActivityList(membershipId, options?.game, filtered);
    return filtered;
  }

  private async getPlayerActivitiesMultiTierUnfiltered(    membershipId: string,
    options?: {
      game?: 'D1' | 'D2';
      fromPeriod?: string;
      toPeriod?: string;
      limit?: number;
      usePlayedWithDb?: boolean;
    }
  ): Promise<PlayerActivitiesResult> {
    const tierErrors: string[] = [];
    
    if (!this.isAvailable() || !this.db) {
      return {
        activities: [],
        tier: { level: 'absent', source: 'none' },
      };
    }

    // Validate membership ID
    if (!/^\d+$/.test(membershipId)) {
      logger.warn('Invalid membership ID format', { membershipId });
      return {
        activities: [],
        tier: { level: 'absent', source: 'none' },
      };
    }

    // D1 requests: try D1 index first (only when D1_INDEX_ROOT is set), then fall back to lite/extract
    let d1TierTriedAndEmpty = false;
    if (options?.game === 'D1' && this.hasD1Index() && this.bucketHashType) {
      try {
        const d1Result = await this.tryD1ActLookup(membershipId, options);
        if (tierErrors.length > 0) {
          d1Result.tier.notes = [...(d1Result.tier.notes || []), ...tierErrors];
        }
        // Hard read failure with no rows: surface as error (never silent empty success).
        if (d1Result.readError && !d1Result.activities.length) {
          return d1Result;
        }
        // If D1 tier found activities, union them with lite-file D1 games for this
        // account (archive row wins per game; lite fills what the archive lacks).
        if (d1Result.knownPlayer && d1Result.activities.length > 0) {
          return this.unionD1WithLite(membershipId, d1Result, options);
        }
        // D1 tier returned no activities; fall through to lite/extract (may have D1 data there)
        d1TierTriedAndEmpty = true;
        // Preserve D1 tier errors for the final response
        if (d1Result.tier.notes) {
          tierErrors.push(...d1Result.tier.notes);
        }
      } catch (error) {
        const errorMsg = `D1 tier error: ${error instanceof Error ? error.message : 'unknown'}`;
        logger.warn(errorMsg, { membershipId, error });
        tierErrors.push(errorMsg);
        d1TierTriedAndEmpty = true;
      }
    }

    // Tier 1: Try lite parquet
    try {
      const liteResult = await this.tryLiteLookup(membershipId, options);
      if (liteResult.knownPlayer) {
        logger.debug('Lite tier knows player', {
          membershipId,
          count: liteResult.activities.length,
        });
        if (tierErrors.length > 0) {
          liteResult.tier.notes = [...(liteResult.tier.notes || []), ...tierErrors];
        }
        // For D1 requests with D1_INDEX_ROOT set, never return D2-labeled rows
        if (this.hasD1Index() && options?.game === 'D1' && liteResult.activities.some(a => a.game === 'D2')) {
          liteResult.activities = liteResult.activities.filter(a => a.game !== 'D2');
          if (liteResult.activities.length === 0) {
            // Had rows but all were D2; keep searching
            liteResult.knownPlayer = false;
          }
        }
        if (liteResult.knownPlayer) {
          // Force partial coverage for D1 when answering after empty D1 tier
          if (d1TierTriedAndEmpty) {
            liteResult.tier.level = 'partial';
            liteResult.tier.indexComplete = false;
            const d1Caveat = this.d1CoverageNote;
            liteResult.tier.notes = liteResult.tier.notes ? [d1Caveat, ...liteResult.tier.notes] : [d1Caveat];
          }
          return this.mergeGapLeanIfEnabled(liteResult, membershipId, options, tierErrors);
        }
      }
    } catch (error) {
      const errorMsg = `Lite tier error: ${error instanceof Error ? error.message : 'unknown'}`;
      logger.warn(errorMsg, { membershipId, error });
      tierErrors.push(errorMsg);
    }

    // Tier 2: Try per-mid light extract
    if (this.midLightExtractDir) {
      try {
        const extractResult = await this.tryExtractLookup(membershipId, options);
        if (extractResult.tier.notes && extractResult.tier.notes.length > 0) {
          tierErrors.push(...extractResult.tier.notes);
        }
        if (extractResult.knownPlayer) {
          logger.debug('Extract tier knows player', {
            membershipId,
            count: extractResult.activities.length,
          });
          if (tierErrors.length > 0) {
            const allNotes = [...(extractResult.tier.notes || []), ...tierErrors];
            extractResult.tier.notes = Array.from(new Set(allNotes));
          }
          // For D1 requests with D1_INDEX_ROOT set, never return D2-labeled rows
          if (this.hasD1Index() && options?.game === 'D1' && extractResult.activities.some(a => a.game === 'D2')) {
            extractResult.activities = extractResult.activities.filter(a => a.game !== 'D2');
            if (extractResult.activities.length === 0) {
              // Had rows but all were D2; keep searching
              extractResult.knownPlayer = false;
            }
          }
          if (extractResult.knownPlayer) {
            // Force partial coverage for D1 when answering after empty D1 tier
            if (d1TierTriedAndEmpty) {
              extractResult.tier.level = 'partial';
              extractResult.tier.indexComplete = false;
              const d1Caveat = this.d1CoverageNote;
              extractResult.tier.notes = extractResult.tier.notes ? [d1Caveat, ...extractResult.tier.notes] : [d1Caveat];
            }
            return this.mergeGapLeanIfEnabled(extractResult, membershipId, options, tierErrors);
          }
        }
      } catch (error) {
        const errorMsg = `Extract tier error: ${error instanceof Error ? error.message : 'unknown'}`;
        logger.warn(errorMsg, { membershipId, error });
        tierErrors.push(errorMsg);
      }
    }

    // Tier 3: Try compact index (skip for D1 requests when D1_INDEX_ROOT is set - compact is D2 only)
    if (!(this.hasD1Index() && options?.game === 'D1') && this.compactIndexRoot && this.bucketHashType) {
      try {
        const compactResult = await this.tryCompactIndexLookup(membershipId, options);
        if (tierErrors.length > 0) {
          compactResult.tier.notes = [...(compactResult.tier.notes || []), ...tierErrors];
        }
        
        if (compactResult.knownPlayer || compactResult.tier.source === 'pending' || compactResult.tier.source === 'none') {
          logger.debug('Compact tier result', {
            membershipId,
            count: compactResult.activities.length,
            source: compactResult.tier.source,
            indexComplete: compactResult.tier.indexComplete,
          });
          return this.mergeGapLeanIfEnabled(compactResult, membershipId, options, tierErrors);
        }
      } catch (error) {
        const errorMsg = `Compact tier error: ${error instanceof Error ? error.message : 'unknown'}`;
        logger.warn(errorMsg, { membershipId, error });
        tierErrors.push(errorMsg);
      }
    }

    // Tier 3b / 4: gap-only when prior tiers miss (Option A hole fill)
    if (this.enableGapLean) {
      try {
        const gapOnly = await this.tryGapLeanLookup(membershipId, options);
        if (gapOnly.knownPlayer) {
          if (tierErrors.length > 0) {
            gapOnly.tier.notes = [...(gapOnly.tier.notes || []), ...tierErrors];
          }
          return gapOnly;
        }
        if (gapOnly.tier.notes?.length) {
          tierErrors.push(...gapOnly.tier.notes);
        }
      } catch (error) {
        const errorMsg = `Gap lean tier error: ${error instanceof Error ? error.message : 'unknown'}`;
        logger.warn(errorMsg, { membershipId, error });
        tierErrors.push(errorMsg);
      }
    }

    logger.debug('No archive data found for membership', { membershipId });
    // For D1 requests with D1_INDEX_ROOT set, always return partial (not absent) with coverage caveat
    if (this.hasD1Index() && options?.game === 'D1') {
      return {
        activities: [],
        tier: {
          level: 'partial',
          source: 'none',
          indexComplete: false,
          notes: [
            this.d1CoverageNote,
            ...(tierErrors.length > 0 ? tierErrors : []),
          ],
        },
      };
    }
    return {
      activities: [],
      tier: {
        level: 'absent',
        source: 'none',
        notes: tierErrors.length > 0 ? tierErrors : undefined,
      },
    };
  }

  /**
   * D1 history union: archive index rows plus lite-file D1 rows for the same account,
   * one entry per (game, instance_id). Lite (and per-mid extract when lite does not know
   * the account) only add D1 rows for this membership_id. Lite errors never drop the
   * archive answer.
   */
  private async unionD1WithLite(
    membershipId: string,
    d1Result: PlayerActivitiesResult,
    options?: { game?: 'D1' | 'D2'; fromPeriod?: string; toPeriod?: string; limit?: number }
  ): Promise<PlayerActivitiesResult> {
    const d1Options = { ...options, game: 'D1' as const };
    const notes = [...(d1Result.tier.notes || [])];
    let lite: LeanActivity[] = [];
    let liteSource = '';
    try {
      const liteResult = await this.tryLiteLookup(membershipId, d1Options);
      if (liteResult.knownPlayer) {
        lite = liteResult.activities;
        liteSource = 'lite';
      } else if (this.midLightExtractDir) {
        const extractResult = await this.tryExtractLookup(membershipId, d1Options);
        if (extractResult.knownPlayer) {
          lite = extractResult.activities;
          liteSource = 'extract';
        }
      }
    } catch (error) {
      const msg = `D1 lite union skipped: ${error instanceof Error ? error.message : 'unknown'}`;
      logger.warn(msg, { membershipId });
      notes.push(msg);
    }
    if (!lite.length) {
      return { ...d1Result, tier: { ...d1Result.tier, notes: [...new Set(notes)] } };
    }
    const u = unionD1History(membershipId, d1Result.activities, lite, options?.limit ?? 10000);
    if (u.liteOnlyGames > 0 || u.overlapGames > 0) {
      notes.push(
        `D1 history: ${u.archiveRows} archive rows + ${u.liteOnlyGames} ${liteSource}-only games (${u.overlapGames} in both)`
      );
    }
    return {
      activities: u.activities,
      knownPlayer: true,
      tier: { ...d1Result.tier, notes: [...new Set(notes)] },
    };
  }
  /**
   * Try tier 1: lite parquet lookup.
   */
  private async tryLiteLookup(
    membershipId: string,
    options?: {
      game?: 'D1' | 'D2';
      fromPeriod?: string;
      toPeriod?: string;
      limit?: number;
    }
  ): Promise<PlayerActivitiesResult> {
    if (!this.playerActivitiesLitePath) {
      return { activities: [], tier: { level: 'absent', source: 'none' }, knownPlayer: false };
    }

    try {
      await fs.access(this.playerActivitiesLitePath);
    } catch {
      return { activities: [], tier: { level: 'absent', source: 'none' }, knownPlayer: false };
    }

    const result = await this.queryPlayerActivitiesSchema(
      this.playerActivitiesLitePath,
      membershipId,
      options,
      'lite'
    );
    
    return {
      activities: result.activities,
      tier: {
        level: 'full',
        source: result.knownPlayer ? 'lite' : 'none',
        filtersApplied: result.filtersApplied,
        notes: result.notes,
      },
      knownPlayer: result.knownPlayer,
    };
  }

  /**
   * Try tier 2: per-mid light extract lookup.
   * Tries patterns: mid_{mid}_light_api.parquet (preferred), mid_{mid}_light.parquet,
   * or parts layout: membership_id={mid}/ids.parquet + parts/YYYY-MM.parquet
   */
  private async tryExtractLookup(
    membershipId: string,
    options?: {
      game?: 'D1' | 'D2';
      fromPeriod?: string;
      toPeriod?: string;
      limit?: number;
    }
  ): Promise<PlayerActivitiesResult> {
    if (!this.midLightExtractDir) {
      return { activities: [], tier: { level: 'absent', source: 'none' }, knownPlayer: false };
    }

    const path = await import('path');
    const notes: string[] = [];

    // Try individual file patterns first (preferred)
    const patterns = [
      `mid_${membershipId}_light_api.parquet`,  // 20-column API shape (preferred)
      `mid_${membershipId}_light.parquet`,      // 16-column shape
    ];

    for (const i in patterns) {
      const pattern = patterns[i];
      const filePath = path.join(this.midLightExtractDir, pattern);
      try {
        await fs.access(filePath);
        const result = await this.queryPlayerActivitiesSchema(
          filePath,
          membershipId,
          options,
          'extract'
        );
        
        // If this is a fallback pattern after errors, note which file was used
        if (notes.length > 0 && i !== '0') {
          notes.push(`extract: using fallback ${pattern}`);
        }
        
        return {
          activities: result.activities,
          tier: {
            level: 'full',
            source: result.knownPlayer ? 'extract' : 'none',
            filtersApplied: result.filtersApplied,
            notes: notes.length > 0 ? [...notes, ...(result.notes || [])] : result.notes,
          },
          knownPlayer: result.knownPlayer,
        };
      } catch (error) {
        // File exists but unreadable - record error
        if (error && (error as any).code !== 'ENOENT') {
          const errorMsg = `extract: ${pattern} unreadable`;
          logger.warn(errorMsg, { membershipId, error });
          notes.push(errorMsg);
        }
        continue;
      }
    }

    // Try parts layout: membership_id={mid}/ids.parquet + parts/*.parquet
    // TODO: Implement parts-based lookup if needed
    // For now, just return not found
    
    return {
      activities: [],
      tier: {
        level: 'absent',
        source: 'none',
        notes: notes.length > 0 ? notes : undefined,
      },
      knownPlayer: false,
    };
  }

  private activityDedupeKey(a: LeanActivity): string {
    return `${a.instance_id}|${a.membership_id}|${a.character_id}`;
  }

  /** Prefer rows with real lean fields over compact_ids stubs. */
  private leanRichness(a: LeanActivity): number {
    let score = 0;
    if (a.period) score += 4;
    if (a.activity_hash) score += 2;
    if (a.mode) score += 1;
    if (a.display_name) score += 1;
    return score;
  }

  /**
   * Option A: union gap ready/ lean rows into a prior tier result.
   * Dedupe by (instance_id, membership_id, character_id); prefer richer lean rows.
   */
  private async mergeGapLeanIfEnabled(
    base: PlayerActivitiesResult,
    membershipId: string,
    options: {
      game?: 'D1' | 'D2';
      fromPeriod?: string;
      toPeriod?: string;
      limit?: number;
    } | undefined,
    tierErrors: string[]
  ): Promise<PlayerActivitiesResult> {
    if (!this.enableGapLean) {
      return base;
    }
    try {
      const gap = await this.tryGapLeanLookup(membershipId, options);
      if (!gap.knownPlayer || gap.activities.length === 0) {
        if (gap.tier.notes?.length) {
          base.tier.notes = [...(base.tier.notes || []), ...gap.tier.notes];
        }
        return base;
      }

      const map = new Map<string, LeanActivity>();
      for (const a of base.activities) {
        map.set(this.activityDedupeKey(a), a);
      }
      let gapAdded = 0;
      let gapReplaced = 0;
      for (const g of gap.activities) {
        const key = this.activityDedupeKey(g);
        const existing = map.get(key);
        if (!existing) {
          map.set(key, g);
          gapAdded++;
        } else if (this.leanRichness(g) > this.leanRichness(existing)) {
          map.set(key, g);
          gapReplaced++;
        }
      }

      const merged = Array.from(map.values());
      const limit = options?.limit || 10000;
      // Keep period-desc when possible
      merged.sort((a, b) => {
        if (a.period && b.period) return b.period.localeCompare(a.period);
        if (a.period) return -1;
        if (b.period) return 1;
        return String(b.instance_id).localeCompare(String(a.instance_id), undefined, { numeric: true });
      });
      const activities = merged.slice(0, limit);

      const notes = [
        ...(base.tier.notes || []),
        ...(gap.tier.notes || []),
        ...tierErrors,
        `gap_lean merge: +${gapAdded} new, ${gapReplaced} richer replacements from GAP_INDEX_ROOT`,
      ];

      const hasLean = activities.some(a => !!a.period || !!a.activity_hash);
      return {
        activities,
        knownPlayer: activities.length > 0 || base.knownPlayer,
        tier: {
          level: hasLean ? 'full' : base.tier.level,
          source: gapAdded + gapReplaced > 0 ? 'merged' : base.tier.source,
          indexComplete: base.tier.indexComplete ?? gap.tier.indexComplete,
          filtersApplied: base.tier.filtersApplied || gap.tier.filtersApplied,
          notes: Array.from(new Set(notes)),
        },
      };
    } catch (error) {
      const errorMsg = `Gap lean merge error: ${error instanceof Error ? error.message : 'unknown'}`;
      logger.warn(errorMsg, { membershipId, error });
      base.tier.notes = [...(base.tier.notes || []), errorMsg];
      return base;
    }
  }

  /**
   * Option A: read 20-col lean rows from gap ready/ mid_bucket=N.
   * Skips incomplete buckets (_COMPLETE.json missing) without failing the request.
   *
   * W7 (2026-10-02): gap `game` is untrusted � extract used iconPath heuristic
   * (`"destiny2" in iconPath` ? D2 else D1), mislabeling ~20% of D2 PGCRs as D1.
   * Raw gap source is D2-only. Never SQL-filter on gap.game; force game='D2' on
   * returned rows. Skip entirely when caller asks for game=D1.
   */
  private async tryGapLeanLookup(
    membershipId: string,
    options?: {
      game?: 'D1' | 'D2';
      fromPeriod?: string;
      toPeriod?: string;
      limit?: number;
    }
  ): Promise<PlayerActivitiesResult> {
    const primary = await this.tryGapLeanLookupPrimary(membershipId, options);
    if (this.gapExtraRoots.length === 0 || !this.enableGapLean || options?.game === 'D1') {
      return primary;
    }
    if (membershipId === '0' || membershipId === '') {
      return primary;
    }
    const bucket = await this.calculateBucket(membershipId);
    if (bucket === null) return primary;

    const pathMod = await import('path');
    const map = new Map<string, LeanActivity>();
    for (const a of primary.activities) map.set(this.activityDedupeKey(a), a);
    let known = primary.knownPlayer;
    let extraRows = 0;
    const notes: string[] = [...(primary.tier.notes || [])];
    for (const root of this.gapExtraRoots) {
      const bucketDir = pathMod.join(root, `mid_bucket=${bucket}`);
      const parquetPath = pathMod.join(bucketDir, 'instances.parquet');
      try {
        await fs.access(parquetPath);
        if (!this.gapRelaxComplete) await fs.access(pathMod.join(bucketDir, '_COMPLETE.json'));
      } catch {
        notes.push(`Gap extra root bucket ${bucket} not available (${pathMod.basename(root)})`);
        continue;
      }
      try {
        const r = await this.queryPlayerActivitiesSchema(
          parquetPath,
          membershipId,
          { ...options, game: undefined },
          'gap_lean_extra'
        );
        if (r.knownPlayer) known = true;
        for (const g of r.activities.map(forceGapLeanGame)) {
          const key = this.activityDedupeKey(g);
          const existing = map.get(key);
          if (!existing || this.leanRichness(g) > this.leanRichness(existing)) {
            map.set(key, g);
            extraRows++;
          }
        }
      } catch (error) {
        logger.error('Failed to read gap extra root', { error, bucket, membershipId, root });
        notes.push(`Error reading gap extra root bucket ${bucket}`);
      }
    }
    if (extraRows === 0) {
      return notes.length === (primary.tier.notes || []).length
        ? primary
        : { ...primary, tier: { ...primary.tier, notes } };
    }
    const limit = options?.limit || 10000;
    const activities = Array.from(map.values())
      .sort((a, b) => {
        if (a.period && b.period) return b.period.localeCompare(a.period);
        if (a.period) return -1;
        if (b.period) return 1;
        return String(b.instance_id).localeCompare(String(a.instance_id), undefined, { numeric: true });
      })
      .slice(0, limit);
    return {
      activities,
      knownPlayer: known || activities.length > 0,
      tier: {
        ...primary.tier,
        level: 'full',
        source: 'gap_lean',
        indexComplete: primary.tier.indexComplete ?? true,
        notes: Array.from(new Set([...notes, `Gap lean: +${extraRows} rows from extra roots (GAP_INDEX_EXTRA_ROOTS)`])),
      },
    };
  }

  /** Primary gap root lookup (GAP_INDEX_ROOT / sorted root); tryGapLeanLookup adds extra roots. */
  private async tryGapLeanLookupPrimary(
    membershipId: string,
    options?: {
      game?: 'D1' | 'D2';
      fromPeriod?: string;
      toPeriod?: string;
      limit?: number;
    }
  ): Promise<PlayerActivitiesResult> {
    if (!this.enableGapLean || !this.gapIndexRoot || !this.db || !this.bucketHashType) {
      return { activities: [], tier: { level: 'absent', source: 'none' }, knownPlayer: false };
    }

    // Gap lean is D2-only (W7). Do not surface mislabeled rows as D1.
    if (options?.game === 'D1') {
      return {
        activities: [],
        tier: {
          level: 'absent',
          source: 'none',
          notes: ['Gap lean skipped for game=D1 (W7: gap rows are D2; game column untrusted)'],
        },
        knownPlayer: false,
      };
    }

    const bucket = await this.calculateBucket(membershipId);
    if (bucket === null) {
      return { activities: [], tier: { level: 'absent', source: 'none' }, knownPlayer: false };
    }

    const pathMod = await import('path');
    // W11: prefer membership_id-sorted bucket when present (RG pruning ~0.1s vs ~3s).
    const candidates: Array<{ root: string; label: string }> = [];
    if (this.gapIndexSortedRoot) {
      candidates.push({ root: this.gapIndexSortedRoot, label: 'gap_sorted' });
    }
    candidates.push({ root: this.gapIndexRoot, label: 'gap_ready' });

    let instancesPath = '';
    let usedLabel = '';
    let anyPending = false;
    for (const c of candidates) {
      const bucketDir = pathMod.join(c.root, `mid_bucket=${bucket}`);
      const markerPath = pathMod.join(bucketDir, '_COMPLETE.json');
      const parquetPath = pathMod.join(bucketDir, 'instances.parquet');
      try {
        await fs.access(parquetPath);
        if (!this.gapRelaxComplete) {
          await fs.access(markerPath);
        }
        instancesPath = parquetPath;
        usedLabel = c.label;
        break;
      } catch {
        if (c.label === 'gap_ready') {
          try {
            await fs.access(markerPath);
            anyPending = false;
          } catch {
            anyPending = !this.gapRelaxComplete;
          }
        }
      }
    }

    if (!instancesPath) {
      return {
        activities: [],
        tier: {
          level: 'absent',
          source: anyPending ? 'pending' : 'none',
          indexComplete: !anyPending,
          notes: [
            anyPending
              ? `Gap ready bucket ${bucket} not complete yet`
              : `Gap ready bucket ${bucket} marker present but instances.parquet missing`,
          ],
        },
        knownPlayer: false,
      };
    }

    try {
      // Ignore stored game column when querying (W7) � filtering on it drops ~20% of real D2 rows.
      // W8: ~245k rows have membership_id='0' (unreachable); never query as mid '0'.
      if (membershipId === '0' || membershipId === '') {
        return {
          activities: [],
          tier: {
            level: 'absent',
            source: 'none',
            notes: ['Gap lean skipped for membership_id=0 (W8)'],
          },
          knownPlayer: false,
        };
      }
      const result = await this.queryPlayerActivitiesSchema(
        instancesPath,
        membershipId,
        { ...options, game: undefined },
        'gap_lean'
      );
      const activities = result.activities.map(forceGapLeanGame);
      const notes = [
        ...(result.notes || []),
        'Gap lean: forced game=D2 (W7; ignore stored game column)',
        usedLabel === 'gap_sorted'
          ? `W11: gap bucket ${bucket} from membership_id-sorted root`
          : `W11: gap bucket ${bucket} from unsorted ready root`,
      ];
      return {
        activities,
        knownPlayer: result.knownPlayer,
        tier: {
          level: activities.length > 0 ? 'full' : 'absent',
          source: activities.length > 0 ? 'gap_lean' : 'none',
          indexComplete: true,
          filtersApplied: result.filtersApplied,
          notes,
        },
      };
    } catch (error) {
      logger.error('Failed to read gap ready index', { error, bucket, membershipId });
      return {
        activities: [],
        tier: {
          level: 'absent',
          source: 'none',
          indexComplete: true,
          notes: ['Error reading gap ready index'],
        },
        knownPlayer: false,
      };
    }
  }

  /**
   * Try tier 3: compact index lookup (instance IDs only).
   * Returns distinct instance IDs, sorted numerically, with no fabricated dates/modes.
   */
  private async tryCompactIndexLookup(
    membershipId: string,
    options?: {
      game?: 'D1' | 'D2';
      fromPeriod?: string;
      toPeriod?: string;
      limit?: number;
    }
  ): Promise<PlayerActivitiesResult> {
    if (!this.compactIndexRoot || !this.db) {
      return { activities: [], tier: { level: 'absent', source: 'none' }, knownPlayer: false };
    }

    const bucket = await this.calculateBucket(membershipId);
    if (bucket === null) {
      return { activities: [], tier: { level: 'absent', source: 'none' }, knownPlayer: false };
    }

    const path = await import('path');
    const bucketDir = path.join(this.compactIndexRoot, `mid_bucket=${bucket}`);
    const instancesPath = path.join(bucketDir, 'instances.parquet');
    const markerPath = path.join(bucketDir, '_COMPLETE.json');

    // Check for completion marker FIRST
    let markerExists = false;
    try {
      await fs.access(markerPath);
      markerExists = true;
    } catch {
      // No marker = index build in progress, don't open the file
      logger.debug('Compact index bucket not complete, skipping query', { bucket, membershipId });
      return {
        activities: [],
        tier: {
          level: 'absent',
          source: 'pending',
          indexComplete: false,
        },
        knownPlayer: false,
      };
    }

    // Marker exists, now check for instances file
    let fileExists = false;
    try {
      await fs.access(instancesPath);
      fileExists = true;
    } catch {
      logger.debug('Compact index instances file not found', { bucket, membershipId });
    }

    // If file missing but marker exists, it's a definite absent
    if (!fileExists) {
      return {
        activities: [],
        tier: {
          level: 'absent',
          source: 'none',
          indexComplete: true,  // Marker exists, build is complete
        },
        knownPlayer: false,
      };
    }

    // Query for distinct instance IDs, sorted numerically
    try {
      // Ignore filters for compact tier (no dates available)
      const hasFilters = !!(options?.game || options?.fromPeriod || options?.toPeriod);
      
      const sql = `
        SELECT DISTINCT
          CAST(activity_instance_id AS VARCHAR) AS instance_id,
          CAST(character_id AS VARCHAR) AS character_id
        FROM read_parquet(?)
        WHERE membership_id = ?
          AND activity_instance_id IS NOT NULL
          AND activity_instance_id != ''
          AND TRY_CAST(activity_instance_id AS UBIGINT) IS NOT NULL
          AND TRY_CAST(activity_instance_id AS UBIGINT) > 0
        ORDER BY TRY_CAST(activity_instance_id AS UBIGINT) DESC
        LIMIT ?
      `;

      const limit = options?.limit || 10000;
      const rows = await this.dbAll(sql, instancesPath, membershipId, limit);

      const notes: string[] = [];
      if (hasFilters) {
        notes.push('Filters (game, from, to) ignored for compact tier (no dates available)');
      }

      const activities: LeanActivity[] = rows.map((row: any) => ({
        instance_id: String(row.instance_id ?? ''),
        character_id: String(row.character_id ?? ''),
        period: '',
        activity_hash: 0,
        director_activity_hash: 0,
        mode: 0,
        membership_id: membershipId,
        membership_type: 0,
        display_name: '',
        completed: false,
        deaths: 0,
        kills: 0,
        assists: 0,
        duration_seconds: 0,
        standing: 0,
        starting_phase_index: 0,
        fireteam_id: '',
        is_private: false,
        dump_id: '',
        game: 'D2' as 'D1' | 'D2',  // Assumed D2, not actually known from compact tier
      }));

      return {
        activities,
        tier: {
          level: activities.length > 0 ? 'partial' : 'absent',
          source: activities.length > 0 ? 'compact_ids' : (markerExists ? 'none' : 'pending'),
          indexComplete: markerExists,
          filtersApplied: false,
          notes: notes.length > 0 ? notes : undefined,
        },
        knownPlayer: activities.length > 0,
      };
    } catch (error) {
      logger.error('Failed to read compact index', { error, bucket, membershipId });
      return {
        activities: [],
        tier: {
          level: 'absent',
          source: markerExists ? 'none' : 'pending',
          indexComplete: markerExists,
          notes: ['Error reading compact index'],
        },
        knownPlayer: false,
      };
    }
  }

  /**
   * Try D1 activity index lookup across configured roots (union + dedupe).
   * Layout per root: <root>/act/mid_bucket=N/instances.parquet
   * Bucket = hash(membership_id::VARCHAR) % 256 (test vector: 4611686018443970323 -> 115).
   * Dedupes by game + instanceId + membership + character (billions can overlap at the boundary).
   * Returns level:'partial', indexComplete:false ALWAYS (D1 is still active; archive is incomplete).
   */
  private async tryD1ActLookup(
    membershipId: string,
    options?: {
      game?: 'D1' | 'D2';
      fromPeriod?: string;
      toPeriod?: string;
      limit?: number;
      usePlayedWithDb?: boolean;
    }
  ): Promise<PlayerActivitiesResult> {
    const coverageNote = this.d1CoverageNote;
    const empty = (extra?: string, readError = false): PlayerActivitiesResult => ({
      activities: [],
      tier: {
        level: 'partial',
        source: 'none',
        indexComplete: false,
        notes: extra ? [extra, coverageNote] : [coverageNote],
      },
      knownPlayer: false,
      readError: readError || undefined,
    });

    const usePw = !!options?.usePlayedWithDb && !!this.pwActDb;
    if (!this.hasD1Index() || !(usePw ? this.pwActDb : this.db) || !this.bucketHashType) {
      return empty();
    }

    if (options?.game !== 'D1') {
      return empty();
    }

    const bucket = await this.calculateBucket(membershipId);
    if (bucket === null) {
      return empty();
    }

    const roots = filterExistingRoots(this.d1IndexRoots, 'D1 index root');
    if (!roots.length) {
      return empty('No D1 index roots available on disk');
    }

    const pathMod = await import('path');
    const byKey = new Map<string, LeanActivity>();
    let knownPlayer = false;
    let filtersApplied = false;
    const resultNotes: string[] = [];
    let rootsAttempted = 0;
    let rootsFailed = 0;

    for (const root of roots) {
      const instancesPath = pathMod.join(root, 'act', `mid_bucket=${bucket}`, 'instances.parquet');
      try {
        await fs.access(instancesPath);
      } catch {
        logger.debug('D1 index bucket not found in root', { bucket, membershipId, root });
        continue;
      }

      rootsAttempted += 1;
      const readOnce = () =>
        this.queryPlayerActivitiesSchema(
          instancesPath,
          membershipId,
          { ...options, game: 'D1' },
          'd1_act',
          usePw ? this.pwActDbAll.bind(this) : this.dbAll.bind(this)
        );
      try {
        let result: Awaited<ReturnType<ArchiveService['queryPlayerActivitiesSchema']>>;
        try {
          result = await readOnce();
        } catch (firstErr) {
          // One retry per root for transient Serialization / Parameter Not Resolved races.
          logger.warn('D1 index root read failed; retrying once', {
            bucket,
            membershipId,
            root,
            error: String(firstErr),
          });
          result = await readOnce();
        }
        if (result.knownPlayer) knownPlayer = true;
        if (result.filtersApplied) filtersApplied = true;
        if (result.notes?.length) resultNotes.push(...result.notes);
        for (const a of result.activities) {
          const key = activityDedupeKey(a);
          if (!byKey.has(key)) byKey.set(key, a);
        }
      } catch (error) {
        rootsFailed += 1;
        logger.error('Failed to read D1 index root', { error, bucket, membershipId, root });
        resultNotes.push(`Error reading D1 index at ${root}`);
      }
    }

    const activities = [...byKey.values()];
    // Prefer newest first when a limit was applied per-root (union may exceed limit).
    activities.sort((a, b) => String(b.period).localeCompare(String(a.period)));
    const limit = options?.limit ?? 10000;
    const trimmed = activities.slice(0, limit);

    // Every attempted root failed and we have no rows → explicit read error (not empty success).
    const readError = rootsAttempted > 0 && rootsFailed === rootsAttempted && trimmed.length === 0;

    return {
      activities: trimmed,
      knownPlayer,
      readError: readError || undefined,
      tier: {
        level: 'partial',
        source: trimmed.length > 0 ? 'd1_act' : 'none',
        indexComplete: false,
        filtersApplied,
        notes: [...new Set([...resultNotes, coverageNote])],
      },
    };
  }

  /**
   * Schema-tolerant query for player activities.
   * First DESCRIBEs the table to see what columns exist, then selects only available ones.
   */
  private async queryPlayerActivitiesSchema(
    parquetPath: string,
    membershipId: string,
    options: {
      game?: 'D1' | 'D2';
      fromPeriod?: string;
      toPeriod?: string;
      limit?: number;
    } | undefined,
    tierName: string,
    runAll: (sql: string, ...params: unknown[]) => Promise<any[]> = this.dbAll.bind(this)
  ): Promise<{
    activities: LeanActivity[];
    knownPlayer: boolean;
    filtersApplied: boolean;
    notes?: string[];
  }> {
    if (!this.db && !this.pwActDb) {
      return { activities: [], knownPlayer: false, filtersApplied: false };
    }

    try {
      // W11: cache schema — DESCRIBE was a full parquet open per request.
      let availableColumns = this.parquetSchemaCache.get(parquetPath);
      if (!availableColumns) {
        const schemaResult = await runAll(`DESCRIBE SELECT * FROM read_parquet(?)`, parquetPath);
        availableColumns = new Set(schemaResult.map((col: any) => col.column_name as string));
        this.parquetSchemaCache.set(parquetPath, availableColumns);
      }

      // Required columns
      const requiredCols = [
        'instance_id', 'period', 'activity_hash', 'mode', 'membership_id',
        'character_id', 'completed', 'deaths', 'duration_seconds', 'game'
      ];

      // Optional columns (provide defaults if missing)
      const optionalCols = {
        director_activity_hash: 0,
        membership_type: 0,
        display_name: "''",
        kills: 0,
        assists: 0,
        standing: 0,
        starting_phase_index: 0,
        fireteam_id: "''",
        is_private: 'false',
        dump_id: "''",
      };

      // Build select clause with available or defaulted columns
      const selectCols = requiredCols.map(col => 
        availableColumns!.has(col) ? col : `NULL AS ${col}`
      );
      
      for (const [col, defaultVal] of Object.entries(optionalCols)) {
        if (availableColumns!.has(col)) {
          selectCols.push(col);
        } else {
          selectCols.push(`${defaultVal} AS ${col}`);
        }
      }

      // W11: one SELECT only (removed pre-query COUNT(*) full-bucket scan).
      const { game, fromPeriod, toPeriod, limit = 10000 } = options || {};
      const hasFilters = !!(game || fromPeriod || toPeriod);

      const conditions: string[] = ['membership_id = ?'];
      const params: any[] = [parquetPath, membershipId];

      if (game && availableColumns!.has('game')) {
        conditions.push('LOWER(game) = ?');
        params.push(game.toLowerCase());
      }

      if (fromPeriod && availableColumns!.has('period')) {
        conditions.push('period >= ?');
        params.push(fromPeriod);
      }

      if (toPeriod && availableColumns!.has('period')) {
        conditions.push('period <= ?');
        params.push(toPeriod);
      }

      const whereClause = conditions.join(' AND ');
      const orderBy = availableColumns!.has('period') ? 'ORDER BY period DESC' : '';

      const sql = `
        SELECT ${selectCols.join(', ')}
        FROM read_parquet(?)
        WHERE ${whereClause}
        ${orderBy}
        LIMIT ?
      `;

      params.push(limit);

      const rows = await runAll(sql, ...params);
      const activities = rows.map((row: any) => this.mapRowToActivity(row));

      if (activities.length > 0) {
        return {
          activities,
          knownPlayer: true,
          filtersApplied: hasFilters,
        };
      }

      // Empty filtered result: cheap EXISTS to distinguish unknown mid vs no rows in window.
      if (hasFilters) {
        const exists = await runAll(
          `SELECT 1 AS ok FROM read_parquet(?) WHERE membership_id = ? LIMIT 1`,
          parquetPath,
          membershipId
        );
        if (exists.length > 0) {
          return { activities: [], knownPlayer: true, filtersApplied: true };
        }
      }

      return { activities: [], knownPlayer: false, filtersApplied: hasFilters };
    } catch (error) {
      logger.error(`Schema-tolerant query failed for ${tierName} tier`, { error, parquetPath, membershipId });
      throw error;
    }
  }

  /**
   * Get player activities with filtering for player activities API.
   * Reads from playerActivitiesLitePath with optional filters.
   */
  async getPlayerActivities(
    membershipId: string,
    options?: {
      game?: 'D1' | 'D2';
      fromPeriod?: string;
      toPeriod?: string;
      limit?: number;
    }
  ): Promise<LeanActivity[]> {
    if (!this.isAvailable() || !this.db) {
      throw new Error('Archive not available');
    }

    try {
      const { game, fromPeriod, toPeriod, limit = 10000 } = options || {};

      logger.debug('Reading player activities from lite archive', {
        membershipId,
        game,
        fromPeriod,
        toPeriod,
        limit,
      });

      const conditions: string[] = ['membership_id = ?'];
      const params: any[] = [this.playerActivitiesLitePath, membershipId];

      if (game) {
        conditions.push('LOWER(game) = ?');
        params.push(game.toLowerCase());
      }

      if (fromPeriod) {
        conditions.push('period >= ?');
        params.push(fromPeriod);
      }

      if (toPeriod) {
        conditions.push('period <= ?');
        params.push(toPeriod);
      }

      const whereClause = conditions.join(' AND ');

      const sql = `
        SELECT 
          instance_id,
          period,
          activity_hash,
          director_activity_hash,
          mode,
          membership_id,
          membership_type,
          display_name,
          character_id,
          completed,
          deaths,
          kills,
          assists,
          duration_seconds,
          standing,
          starting_phase_index,
          fireteam_id,
          is_private,
          dump_id,
          game
        FROM read_parquet(?)
        WHERE ${whereClause}
        ORDER BY period DESC
        LIMIT ?
      `;

      params.push(limit);

      const rows = await this.dbAll(sql, ...params);
      const activities = rows.map((row: any) => this.mapRowToActivity(row));

      logger.debug('Found player activities in lite archive', {
        membershipId,
        count: activities.length,
      });

      return activities;
    } catch (error) {
      logger.error('Failed to read player activities from archive', {
        error,
        membershipId,
      });
      throw error;
    }
  }

  /**
   * Close the DuckDB connection.
   */
  async close(): Promise<void> {
    if (this.instanceDb) {
      try {
        await this.instanceDb.close();
      } catch {
        /* */
      }
      this.instanceDb = null;
    }
    if (this.pwActDb) {
      try {
        await this.pwActDb.close();
      } catch {
        /* */
      }
      this.pwActDb = null;
    }
    if (this.db) {
      await this.db.close();
      this.db = null;
      logger.info('DuckDB connection closed');
    }
  }

  // ---------------------------------------------------------------------------
  // Archive-only batch lookup (set-based).
  //
  // Resolves many instance ids of one game with a few DuckDB queries instead of one
  // single-game lookup per id: one lean-file read for all ids, then per D1 root one
  // played-with band read per band and one act read per set of bucket files, and per D2
  // root one instance-index read per band and one read per bucket file. The outcome per
  // id follows the single lookup: full roster = found; completed empty read = proven
  // missing; partial roster, refused assemble, read error, or deadline = unproven.
  // ---------------------------------------------------------------------------

  /** Total time one archive-only batch may spend before unfinished ids are reported timed out. */
  static readonly ARCHIVE_BATCH_DEADLINE_MS = 5000;

  async getActivitiesByInstanceIdsWithStatus(
    instanceIds: string[],
    game: 'D1' | 'D2',
    deadlineMs: number = ArchiveService.ARCHIVE_BATCH_DEADLINE_MS
  ): Promise<Map<string, InstanceLookupOutcome>> {
    if (!this.isAvailable() || !this.db) {
      throw new Error('Archive not available');
    }
    const out = new Map<string, InstanceLookupOutcome>();
    const ids: string[] = [];
    for (const raw of instanceIds) {
      const id = String(raw ?? '').trim();
      if (!/^\d{1,19}$/.test(id) || out.has(id)) continue;
      const key = game + '|' + id;
      if (this.readInstanceMiss(key)) {
        out.set(id, { rows: [], unproven: false });
        continue;
      }
      out.set(id, { rows: [], unproven: true }); // unfinished until proven otherwise
      ids.push(id);
    }
    if (!ids.length) return out;

    const status: InstanceLookupStatus = { timedOut: false, incomplete: false };
    const batchStarted = Date.now();
    const batchStats: ArchiveBatchStats = { queries: 0, queryMs: 0, waitMs: 0, interrupted: 0 };
    const state: ArchiveBatchState = {
      game,
      pending: new Set(ids),
      leanPartial: new Set(),
      found: new Map(),
      unproven: new Set(),
      // The 5 s deadline starts when the batch gets a pool connection, not while it waits.
      deadlineAt: Number.POSITIVE_INFINITY,
    };
    const conn = await this.acquireBatchConn(batchStats);
    if (!conn) {
      logger.warn('Archive batch queue wait cap exceeded; batch not started', {
        game,
        ids: ids.length,
        waitedMs: batchStats.waitMs,
        capMs: this.batchQueueWaitCapMs,
      });
      throw new ArchiveBatchQueueTimeout();
    }
    const runStarted = Date.now();
    state.deadlineAt = runStarted + deadlineMs;
    const work = this.withInstanceLookupTimeout(
      async () => {
        const c = this.instanceLookupCtx.getStore();
        if (c) {
          c.batch = true;
          c.batchStats = batchStats;
          c.batchConn = conn;
        }
        try {
          await this.loadActivitiesByInstanceIds(state);
        } finally {
          this.releaseBatchConn(conn);
        }
        return true;
      },
      false,
      status,
      { instanceId: 'batch:' + ids.length, game, generationBefore: this.instanceDbGeneration, lookupStarted: Date.now() },
      deadlineMs
    );
    try {
      await work;
    } catch (error) {
      logger.warn('Archive batch read failed; unfinished ids reported as timed out', { game, error });
      status.incomplete = true;
    }
    const batchTotalMs = Date.now() - batchStarted;
    const runMs = Date.now() - runStarted;

    for (const id of ids) {
      const rows = state.found.get(id);
      if (rows && rows.length > 0 && !state.unproven.has(id)) {
        out.set(id, { rows: [...rows], unproven: false });
        continue;
      }
      const unfinished = state.pending.has(id) || state.unproven.has(id) || status.timedOut;
      if (unfinished) {
        out.set(id, { rows: [], unproven: true });
      } else {
        out.set(id, { rows: [], unproven: false });
        this.rememberInstanceMiss(game + '|' + id);
      }
    }
    let timedOutIds = 0;
    for (const id of ids) if (out.get(id)?.unproven) timedOutIds++;
    logger.info('Archive batch timing', {
      game,
      ids: ids.length,
      totalMs: batchTotalMs,
      runMs,
      queryMs: batchStats.queryMs,
      queueWaitMs: batchStats.waitMs,
      otherMs: Math.max(0, runMs - batchStats.queryMs),
      queries: batchStats.queries,
      interrupted: batchStats.interrupted,
      deadlineHit: status.timedOut,
      unproven: timedOutIds,
    });
    return out;
  }

  private batchDeadlinePassed(state: ArchiveBatchState): boolean {
    return Date.now() >= state.deadlineAt || !!this.instanceLookupCtx.getStore()?.cancelled;
  }

  private batchAddRows(
    target: Map<string, Map<string, LeanActivity>>,
    activity: LeanActivity
  ): void {
    const id = String(activity.instance_id ?? '').trim();
    let byKey = target.get(id);
    if (!byKey) {
      byKey = new Map();
      target.set(id, byKey);
    }
    const key = this.activityDedupeKey(activity);
    const prior = byKey.get(key);
    if (!prior || this.leanRichness(activity) > this.leanRichness(prior)) byKey.set(key, activity);
  }

  private async loadActivitiesByInstanceIds(state: ArchiveBatchState): Promise<void> {
    const { game } = state;
    // 1) Lean archive, one read for every id.
    if (this.leanActivitiesPath && state.pending.size) {
      try {
        const cols = await this.describeParquetColumns(this.leanActivitiesPath, { via: 'instance' });
        const selectCols = this.buildLeanActivitySelect(cols);
        const list = [...state.pending].map((id) => BigInt(id).toString()).join(', ');
        const rows = await this.instanceDbAll(
          'SELECT ' + selectCols + ' FROM read_parquet(?, union_by_name = true)' +
            ' WHERE CAST(instance_id AS BIGINT) IN (' + list + ')' +
            ' AND lower(CAST(game AS VARCHAR)) = ?',
          this.leanActivitiesPath,
          game.toLowerCase()
        );
        const byId = new Map<string, Map<string, LeanActivity>>();
        for (const row of rows) this.batchAddRows(byId, this.mapRowToActivity(row));
        for (const [id, byKey] of byId) {
          const idStr = ArchiveService.batchMatchId(id, state.pending);
          if (!idStr) continue;
          const acts = [...byKey.values()];
          if (acts.length > 0 && !isPartialArchiveRoster(acts)) {
            state.found.set(idStr, acts);
            state.pending.delete(idStr);
          } else if (acts.length > 0) {
            state.leanPartial.add(idStr);
          }
        }
      } catch (err) {
        if (err instanceof InstanceLookupCancelled) throw err;
        logger.warn('Archive batch lean read failed; ids stay unproven', { game, error: err });
        for (const id of state.pending) state.unproven.add(id);
        state.pending.clear();
        return;
      }
    }

    // 2) Fireteam indexes for whatever the lean file did not settle.
    if (state.pending.size && !this.batchDeadlinePassed(state)) {
      if (game === 'D1') {
        if (this.hasD1Index() && this.enableD1InstanceArchive) {
          await this.batchD1ViaPlayedWith(state);
        }
      } else if (this.enableGapLean) {
        await this.batchD2AcrossGapRoots(state);
      }
    }

    // Same rule as the single lookup: a player-only lean hit with nothing in the indexes is unproven.
    for (const id of state.leanPartial) {
      if (state.pending.has(id) && !state.found.has(id)) state.unproven.add(id);
    }
    for (const id of state.pending) {
      if (this.batchDeadlinePassed(state) && !state.found.has(id)) state.unproven.add(id);
    }
  }

  private static batchMatchId(value: unknown, candidates: Set<string>): string | null {
    const s = String(value ?? '').trim();
    if (candidates.has(s)) return s;
    try {
      const b = BigInt(s).toString();
      for (const c of candidates) if (BigInt(c).toString() === b) return c;
    } catch {
      /* not numeric */
    }
    return null;
  }

  private async batchD1ViaPlayedWith(state: ArchiveBatchState): Promise<void> {
    const pathMod = await import('path');
    const existing = new Set(filterExistingRoots(this.d1IndexRoots, 'D1 index root'));
    const hashType = this.bucketHashType || 'VARCHAR';
    const collected = new Map<string, Map<string, LeanActivity>>();
    const failed = new Set<string>();

    // root index -> band -> ids
    const byRoot = new Map<number, Map<number, string[]>>();
    for (const id of state.pending) {
      for (const idx of d1RootIndexesForInstanceId(id, this.d1IndexRoots.length)) {
        const root = this.d1IndexRoots[idx];
        if (!root || !existing.has(root)) continue;
        let bands = byRoot.get(idx);
        if (!bands) byRoot.set(idx, (bands = new Map()));
        const band = d1PlayedWithBand(id);
        const list = bands.get(band);
        if (list) list.push(id);
        else bands.set(band, [id]);
      }
    }

    for (const [idx, bands] of byRoot) {
      const root = this.d1IndexRoots[idx];
      if (this.batchDeadlinePassed(state)) break;
      const membersById = new Map<string, Array<{ membership_id: string; bucket: number }>>();
      for (const [band, bandIds] of bands) {
        if (this.batchDeadlinePassed(state)) break;
        const pwPath = pathMod.join(root, 'pw', 'iid_band=' + band, 'pw.parquet');
        try {
          await fs.access(pwPath);
        } catch {
          continue;
        }
        try {
          const list = bandIds.map((id) => BigInt(id).toString()).join(', ');
          const midRows = await this.instanceDbAll(
            'SELECT DISTINCT CAST(instance_id AS VARCHAR) AS instance_id,' +
              ' CAST(membership_id AS VARCHAR) AS membership_id,' +
              ' CAST((hash(CAST(membership_id AS ' + hashType + ')) % 256) AS INTEGER) AS bucket' +
              ' FROM read_parquet(?) WHERE CAST(instance_id AS BIGINT) IN (' + list + ')',
            pwPath.replace(/\\/g, '/')
          );
          for (const r of midRows) {
            const id = ArchiveService.batchMatchId(r.instance_id, state.pending);
            const membership_id = String(r.membership_id || '').trim();
            const bucket = Number(r.bucket);
            if (!id || !membership_id || membership_id === '0' || !Number.isFinite(bucket)) continue;
            const arr = membersById.get(id);
            if (arr) arr.push({ membership_id, bucket });
            else membersById.set(id, [{ membership_id, bucket }]);
          }
        } catch (err) {
          if (err instanceof InstanceLookupCancelled) throw err;
          logger.error('Archive batch D1 band read error; ids unproven', { root, band, error: err });
          for (const id of bandIds) failed.add(id);
        }
      }

      const bucketsById = new Map<string, Set<number>>();
      const allBuckets = new Set<number>();
      for (const [id, members] of membersById) {
        if (members.length > this.d1InstanceMaxRoster) {
          failed.add(id); // refused assemble, same as single lookup
          continue;
        }
        const set = new Set(members.map((m) => m.bucket));
        bucketsById.set(id, set);
        for (const b of set) allBuckets.add(b);
      }
      if (!allBuckets.size || this.batchDeadlinePassed(state)) {
        for (const id of failed) state.unproven.add(id);
        continue;
      }
      const actPaths: string[] = [];
      let sample: string | null = null;
      for (const bucket of allBuckets) {
        const actPath = pathMod.join(root, 'act', 'mid_bucket=' + bucket, 'instances.parquet');
        try {
          await fs.access(actPath);
          actPaths.push(actPath.replace(/\\/g, '/'));
          if (!sample) sample = actPath;
        } catch {
          /* sparse bucket */
        }
      }
      if (!actPaths.length || !sample) continue;
      try {
        const cols = await this.describeParquetColumns(sample, { via: 'instance' });
        const selectCols = this.buildLeanActivitySelect(cols);
        const listSql = actPaths.map((p) => "'" + p.replace(/'/g, "''") + "'").join(', ');
        const ids = [...bucketsById.keys()].map((id) => BigInt(id).toString()).join(', ');
        const rows = await this.instanceDbAll(
          'SELECT ' + selectCols + ' FROM read_parquet([' + listSql + '], union_by_name = true)' +
            ' WHERE CAST(instance_id AS BIGINT) IN (' + ids + ')'
        );
        for (const row of rows) {
          const activity = { ...this.mapRowToActivity(row), game: 'D1' as const };
          this.batchAddRows(collected, activity);
        }
      } catch (err) {
        if (err instanceof InstanceLookupCancelled) throw err;
        logger.error('Archive batch D1 act read error; ids unproven', { root, error: err });
        for (const id of bucketsById.keys()) failed.add(id);
      }
    }

    for (const id of state.pending) {
      const match = ArchiveService.batchMatchId(id, new Set(collected.keys()));
      const rows = match ? [...(collected.get(match)?.values() ?? [])] : [];
      if (failed.has(id)) {
        state.unproven.add(id);
        continue;
      }
      if (rows.length > 0 && isPartialArchiveRoster(rows)) {
        state.unproven.add(id);
        continue;
      }
      if (rows.length > 0) {
        state.found.set(id, rows);
      }
    }
    for (const id of [...state.pending]) {
      if (state.found.has(id) || state.unproven.has(id)) state.pending.delete(id);
    }
    // ids with no rows and no failure are proven missing once every root was read
    if (this.batchDeadlinePassed(state)) {
      for (const id of state.pending) state.unproven.add(id);
    }
    state.pending.clear();
  }

  private async batchD2AcrossGapRoots(state: ArchiveBatchState): Promise<void> {
    const pathMod = await import('path');
    const existingRoots = filterExistingRoots(this.configuredGapRoots(), 'Gap index root');
    this.maybeRefreshGapRootRanges();
    if (this.gapRootFingerprintCheck) await this.gapRootFingerprintCheck;
    if (this.instanceDbArchiveResetPending) await this.ensureInstanceDb();
    const quote = (p: string) => "'" + p.replace(/\\/g, '/').replace(/'/g, "''") + "'";
    const collected = new Map<string, LeanActivity[]>();
    const done = new Set<string>();

    for (const root of existingRoots) {
      const open = [...state.pending].filter((id) => !done.has(id));
      if (!open.length || this.batchDeadlinePassed(state)) break;
      const sample = await this.findFirstInstanceParquet(root, false);
      if (!sample) continue;
      const candidates = new Set(open);
      const rootRows = new Map<string, Map<string, LeanActivity>>();
      const index = this.gapRootIndexes.get(root);
      let answered = false;
      if (index) {
        try {
          const provenAbsentOk = async () => (await fingerprintRoot(root)) === index.manifest.fingerprint;
          const byBand = new Map<number, string[]>();
          const absentHere: string[] = [];
          for (const id of open) {
            const band = instanceIndexBand(BigInt(id));
            if (!index.bands.has(band)) {
              absentHere.push(id);
              continue;
            }
            const list = byBand.get(band);
            if (list) list.push(id);
            else byBand.set(band, [id]);
          }
          const membersById = new Map<string, Array<{ membership_id: string; mid_bucket: number }>>();
          let damaged = false;
          for (const [band, bandIds] of byBand) {
            if (this.batchDeadlinePassed(state)) break;
            const bandFiles = await listInstanceIndexBandFiles(root, band);
            if (!bandFiles.length) {
              damaged = true;
              break;
            }
            const list = bandIds.map((id) => BigInt(id).toString()).join(', ');
            const members = await this.instanceDbAll(
              'SELECT CAST(instance_id AS VARCHAR) AS instance_id, CAST(membership_id AS VARCHAR) AS membership_id,' +
                ' CAST(mid_bucket AS INTEGER) AS mid_bucket FROM read_parquet([' + bandFiles.map(quote).join(', ') + '])' +
                ' WHERE instance_id IN (' + list + ')'
            );
            for (const m of members) {
              const id = ArchiveService.batchMatchId(m.instance_id, candidates);
              if (!id) continue;
              const entry = { membership_id: String(m.membership_id), mid_bucket: Number(m.mid_bucket) };
              const arr = membersById.get(id);
              if (arr) arr.push(entry);
              else membersById.set(id, [entry]);
            }
          }
          if (!damaged) {
            for (const id of open) {
              if (!membersById.has(id)) absentHere.push(id);
            }
            if (absentHere.length && !(await provenAbsentOk())) {
              damaged = true; // root changed since the index was built: cannot trust absence
              this.gapRootIndexes.delete(root);
              await this.resetInstanceDbForArchiveChange();
            }
          }
          if (!damaged) {
            // One read per bucket file, for all ids whose players are in it.
            const perBucket = new Map<number, { ids: Set<string>; members: Set<string> }>();
            for (const [id, members] of membersById) {
              for (const m of members) {
                if (!Number.isInteger(m.mid_bucket) || m.mid_bucket < 0) {
                  damaged = true;
                  break;
                }
                let b = perBucket.get(m.mid_bucket);
                if (!b) perBucket.set(m.mid_bucket, (b = { ids: new Set(), members: new Set() }));
                b.ids.add(id);
                b.members.add(m.membership_id);
              }
            }
            const cols = await this.describeParquetColumns(sample, { via: 'instance' });
            const selectCols = this.buildLeanActivitySelect(cols);
            const types = this.cachedInstanceColumnTypes(sample);
            const midType = (types.get('membership_id') || '').toUpperCase();
            for (const [bucket, info] of perBucket) {
              if (damaged || this.batchDeadlinePassed(state)) break;
              const file = pathMod.join(root, ROOT_BUCKET_PREFIX + bucket, ROOT_BUCKET_FILE);
              try {
                await fs.access(file);
              } catch {
                damaged = true;
                break;
              }
              const ids = [...info.ids].map((id) => BigInt(id).toString()).join(', ');
              const mids = [...info.members].filter((m) => /^\d+$/.test(m));
              let memberPredicate = '';
              if (mids.length === info.members.size && mids.length) {
                if (INTEGER_COLUMN_TYPES.has(midType)) memberPredicate = ' AND membership_id IN (' + mids.join(', ') + ')';
                else if (midType === 'VARCHAR') memberPredicate = ' AND membership_id IN (' + mids.map((m) => "'" + m + "'").join(', ') + ')';
              }
              const rows = await this.instanceDbAll(
                'SELECT ' + selectCols + ' FROM read_parquet([' + quote(file) + '], hive_partitioning = true, union_by_name = true)' +
                  ' WHERE CAST(instance_id AS BIGINT) IN (' + ids + ')' + memberPredicate
              );
              for (const row of rows) this.batchAddRows(rootRows, forceGapLeanGame(this.mapRowToActivity(row)));
            }
            if (!damaged) {
              // Index promised rows it did not deliver: disagreement, fall back to a scan.
              for (const [id, members] of membersById) {
                const got = rootRows.get(id)?.size ?? 0;
                if (got === 0) {
                  damaged = true;
                  break;
                }
                void members;
              }
            }
            answered = !damaged;
          }
        } catch (err) {
          if (err instanceof InstanceLookupCancelled) throw err;
          logger.warn('Archive batch instance index read failed; scanning this root instead', {
            root: nodePath.basename(root),
            error: err instanceof Error ? err.message : String(err),
          });
          answered = false;
        }
      }
      if (!answered) {
        if (this.batchDeadlinePassed(state)) break;
        rootRows.clear();
        try {
          const cols = await this.describeParquetColumns(sample, { via: 'instance' });
          const selectCols = this.buildLeanActivitySelect(cols);
          const glob = pathMod.join(root, 'mid_bucket=*', 'instances.parquet').replace(/\\/g, '/');
          const ids = open.map((id) => BigInt(id).toString()).join(', ');
          const rows = await this.instanceDbAll(
            'SELECT ' + selectCols + ' FROM read_parquet(?, hive_partitioning = true, union_by_name = true)' +
              ' WHERE CAST(instance_id AS BIGINT) IN (' + ids + ')',
            glob
          );
          for (const row of rows) this.batchAddRows(rootRows, forceGapLeanGame(this.mapRowToActivity(row)));
        } catch (err) {
          if (err instanceof InstanceLookupCancelled) throw err;
          logger.error('Archive batch root scan error; ids unproven', { root, error: err });
          for (const id of open) state.unproven.add(id);
          continue;
        }
      }
      for (const id of open) {
        const rows = [...(rootRows.get(id)?.values() ?? [])];
        if (!rows.length) continue;
        const prior = collected.get(id) ?? [];
        // Merge roots like the single lookup: keep richer rows per player.
        const merged = new Map<string, LeanActivity>();
        for (const a of [...prior, ...rows]) {
          const key = this.activityDedupeKey(a);
          const p = merged.get(key);
          if (!p || this.leanRichness(a) > this.leanRichness(p)) merged.set(key, a);
        }
        const all = [...merged.values()];
        collected.set(id, all);
        if (!isPartialArchiveRoster(all)) done.add(id);
      }
    }

    for (const id of state.pending) {
      const rows = collected.get(id) ?? [];
      if (rows.length > 0 && isPartialArchiveRoster(rows)) {
        state.unproven.add(id);
      } else if (rows.length > 0) {
        state.found.set(id, rows);
      } else if (this.batchDeadlinePassed(state)) {
        state.unproven.add(id);
      }
    }
    state.pending.clear();
  }
}
