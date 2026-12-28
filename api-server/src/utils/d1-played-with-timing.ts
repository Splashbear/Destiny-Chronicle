import { AsyncLocalStorage } from 'async_hooks';
import type { Database } from 'duckdb-async';
import { parseFileSystemLog } from './instance-lookup-diagnostics';

export interface D1BuildTiming {
  loadingGamesMs: number;
  queueWaitMs: number;
  bandPlanningMs: number;
  bandReadMs: number;
  collectMs: number;
  aggregationMs: number;
  nameTableMs: number;
  nameFallbackMs: number;
  cacheWriteMs: number;
  totalMs: number;
  bands: number;
  bandFiles: number;
  /** Sum of the sizes of the files this build reads (an upper bound on bytes read). */
  fileBytes: number;
  /** Actual DuckDB reads; only recorded when D1_PLAYED_WITH_TRACE_READS=1. */
  filesOpened: number | null;
  rowGroupsRead: number | null;
  bytesRead: number | null;
  rowsCollected: number;
  nameFallbackLookups: number;
  source: 'scan' | 'index' | 'mixed' | 'none';
  buildMode?: 'full' | 'incremental' | 'unchanged';
  gamesScanned?: number;
  /** Bungie could not confirm active characters and no cached list existed. */
  characterFilterUnavailable?: boolean;
}

export function newD1BuildTiming(): D1BuildTiming {
  return {
    loadingGamesMs: 0,
    queueWaitMs: 0,
    bandPlanningMs: 0,
    bandReadMs: 0,
    collectMs: 0,
    aggregationMs: 0,
    nameTableMs: 0,
    nameFallbackMs: 0,
    cacheWriteMs: 0,
    totalMs: 0,
    bands: 0,
    bandFiles: 0,
    fileBytes: 0,
    filesOpened: null,
    rowGroupsRead: null,
    bytesRead: null,
    rowsCollected: 0,
    nameFallbackLookups: 0,
    source: 'none',
  };
}

const storage = new AsyncLocalStorage<D1BuildTiming>();

export function withD1Timing<T>(timing: D1BuildTiming, fn: () => T): T {
  return storage.run(timing, fn);
}

export function currentD1Timing(): D1BuildTiming | undefined {
  return storage.getStore();
}

export function elapsedMs(start: number): number {
  return Math.round(performance.now() - start);
}

/** Optional DuckDB trace. Off by default because tracing every file read slows the build. */
export async function traceD1Reads<T>(db: Database, timing: D1BuildTiming | undefined, fn: () => Promise<T>): Promise<T> {
  if (!timing || !/^(1|true)$/i.test(process.env.D1_PLAYED_WITH_TRACE_READS || '')) return fn();
  let enabled = false;
  try {
    await db.all("CALL enable_logging(level='TRACE', storage_buffer_size=1000000)");
    enabled = true;
    await db.all("SET enabled_log_types=['PhysicalOperator','FileSystem']");
    await db.all('CALL truncate_duckdb_logs()');
  } catch {
    if (enabled) await db.all('CALL disable_logging()').catch(() => undefined);
    enabled = false;
  }
  try {
    return await fn();
  } finally {
    if (enabled) {
      try {
        const logs = (await db.all(
          "SELECT type, message FROM duckdb_logs WHERE type IN ('PhysicalOperator','FileSystem')"
        )) as Array<{ type: string; message: string }>;
        const files = new Set<string>();
        let groups = 0;
        let bytes = 0;
        for (const log of logs) {
          if (log.type === 'FileSystem') {
            const e = parseFileSystemLog(log.message);
            if (e?.path && /\.parquet$/i.test(e.path)) {
              files.add(e.path.toLowerCase());
              if (e.op === 'READ') bytes += Number(e.bytes ?? 0);
            }
          } else if (/'event': ReadRowGroup/.test(log.message)) {
            groups++;
          }
        }
        timing.filesOpened = (timing.filesOpened || 0) + files.size;
        timing.rowGroupsRead = (timing.rowGroupsRead || 0) + groups;
        timing.bytesRead = (timing.bytesRead || 0) + bytes;
      } catch {
        // Diagnostics must not fail a build.
      } finally {
        await db.all('CALL disable_logging()').catch(() => undefined);
        await db.all('CALL truncate_duckdb_logs()').catch(() => undefined);
      }
    }
  }
}

/** Compact partner aggregate: [membership, activities, seconds, first period, first instance, last period, last instance]. */
export type D1StoredPartner = [string, number, number, string | null, string | null, string | null, string | null];

export interface D1Capture {
  partners: D1StoredPartner[];
  /** instance id -> "covered:<kind>" or "uncovered:<reason>" */
  games: Map<string, string>;
  skipNames?: boolean;
  /** Names carried by legacy roster rows, for the few games outside D1 roots. */
  indexNames?: Record<string, string>;
}

const captureStorage = new AsyncLocalStorage<D1Capture>();

export function withD1Capture<T>(capture: D1Capture, fn: () => T): T {
  return captureStorage.run(capture, fn);
}

export function currentD1Capture(): D1Capture | undefined {
  return captureStorage.getStore();
}
