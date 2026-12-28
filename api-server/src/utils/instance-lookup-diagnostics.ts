/**
 * Read-only diagnostics for archive bucket reads. DuckDB trace logs record the row groups each
 * query reads and the bytes it reads from each file. Output contains no membership ids or paths.
 */
import * as path from 'path';
import { Database } from 'duckdb-async';

export interface BucketReadTrace {
  file: string;
  bytesRead: number;
  rowGroupsRead: Set<number>;
}

export interface BucketReadDiagnostic {
  root: string;
  bucket: string;
  rowGroupCount: number;
  hitRowGroups: Array<{
    rowGroup: number;
    instanceIdMin: string | null;
    instanceIdMax: string | null;
  }>;
  rowGroupsRead: number;
  /** Filesystem bytes read from this bucket during the lookup, including parquet footer reads. */
  bytesRead: number;
}

export function normalizeDiagnosticPath(p: string): string {
  const resolved = path.resolve(p.replace(/\\/g, '/')).replace(/\\/g, '/');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function isDiagnosticBucketQuery(sql: string, params: unknown[]): boolean {
  if (/^\s*DESCRIBE\b/i.test(sql)) return false;
  return sql.includes('mid_bucket=') || params.some((p) => typeof p === 'string' && p.includes('mid_bucket='));
}

function isBucketFile(p: string): boolean {
  return /(?:^|\/)mid_bucket=[^/]+\/instances\.parquet$/i.test(p.replace(/\\/g, '/'));
}

export async function beginBucketReadTrace(db: Database): Promise<void> {
  let started = false;
  try {
    await db.all("CALL enable_logging(level='TRACE', storage_buffer_size=1000000)");
    await db.all("SET enabled_log_types=['PhysicalOperator','FileSystem']");
    await db.all('CALL truncate_duckdb_logs()');
    started = true;
  } finally {
    if (!started) {
      await db.all('CALL disable_logging()').catch(() => undefined);
    }
  }
}

interface FileSystemLog {
  path?: string;
  op?: string;
  bytes?: string | number;
}

export function parseFileSystemLog(message: string): FileSystemLog | null {
  // DuckDB writes native paths without escaping them. Root scans expand globs to native paths,
  // so Windows backslashes can make the log invalid JSON or change the decoded path.
  const match = /^\{"fs":"[^"]*","path":"([\s\S]*)","op":"([^"]*)"([,}][\s\S]*)$/.exec(message);
  const tail = match ? match[3].trimEnd() : '';
  const raw = match && (tail === '}' || (tail.startsWith(',') && !/[\r\n]/.test(tail))) ? match : null;
  try {
    const parsed = JSON.parse(message) as FileSystemLog | null;
    if (parsed && typeof parsed === 'object') {
      if (!raw || parsed.path === raw[1]) return parsed;
    }
  } catch {
    // Recover the raw path below.
  }
  if (!raw) return null;
  const bytes = /"bytes"\s*:\s*"?(\d+)"?/.exec(raw[3])?.[1];
  return { path: raw[1], op: raw[2], bytes };
}

export async function endBucketReadTrace(db: Database, traces: Map<string, BucketReadTrace>): Promise<void> {
  let unreadable = false;
  try {
    const logs = await db.all(
      "SELECT type, message FROM duckdb_logs WHERE type IN ('PhysicalOperator','FileSystem')"
    );
    const get = (file: string): BucketReadTrace | null => {
      if (!isBucketFile(file)) return null;
      const key = normalizeDiagnosticPath(file);
      let trace = traces.get(key);
      if (!trace) {
        trace = { file: file.replace(/\\/g, '/'), bytesRead: 0, rowGroupsRead: new Set<number>() };
        traces.set(key, trace);
      }
      return trace;
    };
    for (const log of logs as Array<{ type: string; message: string }>) {
      if (log.type === 'FileSystem') {
        const entry = parseFileSystemLog(log.message);
        if (!entry) {
          unreadable = true;
          continue;
        }
        if (!entry.path) continue;
        const trace = get(entry.path);
        if (trace && entry.op === 'READ') trace.bytesRead += Number(entry.bytes ?? 0);
      } else {
        const match = /'event': (ReadRowGroup|SkipRowGroup), 'info': \{file='([\s\S]*)', row_group_id=(\d+)\}/.exec(
          log.message
        );
        if (!match) continue;
        const file = match[2].replace(/\\\\/g, '\\');
        const trace = get(file);
        if (trace && match[1] === 'ReadRowGroup') trace.rowGroupsRead.add(Number(match[3]));
      }
    }
  } finally {
    await db.all('CALL disable_logging()').catch(() => undefined);
    await db.all('CALL truncate_duckdb_logs()').catch(() => undefined);
  }
  if (unreadable) throw new Error('Could not record archive bucket reads');
}

interface RowGroup {
  id: number;
  start: number;
  end: number;
  min: string | null;
  max: string | null;
}

/** Describe the traced bucket files and locate the row groups that actually contain the instance. */
export async function describeBucketReads(
  traces: Iterable<BucketReadTrace>,
  instanceId: string
): Promise<BucketReadDiagnostic[]> {
  const list = [...traces];
  if (!list.length) return [];
  const db = await Database.create(':memory:');
  try {
    const out: BucketReadDiagnostic[] = [];
    for (const trace of list) {
      const metadata = (await db.all(
        `SELECT row_group_id, row_group_num_rows, path_in_schema, stats_min_value, stats_max_value,
                stats_min, stats_max
         FROM parquet_metadata(?)
         ORDER BY row_group_id, column_id`,
        trace.file
      )) as Array<Record<string, unknown>>;

      const groups = new Map<number, RowGroup>();
      for (const m of metadata) {
        const id = Number(m.row_group_id);
        let group = groups.get(id);
        if (!group) {
          group = { id, start: 0, end: Number(m.row_group_num_rows), min: null, max: null };
          groups.set(id, group);
        }
        if (String(m.path_in_schema).toLowerCase() === 'instance_id') {
          const min = m.stats_min_value ?? m.stats_min;
          const max = m.stats_max_value ?? m.stats_max;
          group.min = min == null ? null : String(min);
          group.max = max == null ? null : String(max);
        }
      }
      const ordered = [...groups.values()].sort((a, b) => a.id - b.id);
      let offset = 0;
      for (const group of ordered) {
        const count = group.end;
        group.start = offset;
        offset += count;
        group.end = offset;
      }

      const candidates = ordered.filter((g) => {
        if (!trace.rowGroupsRead.has(g.id)) return false;
        if (g.min !== null && g.max !== null && /^-?\d+$/.test(g.min) && /^-?\d+$/.test(g.max)) {
          const id = BigInt(instanceId);
          return BigInt(g.min) <= id && id <= BigInt(g.max);
        }
        return true;
      });

      const hitIds = new Set<number>();
      if (candidates.length) {
        const schema = (await db.all(
          'SELECT column_name, column_type FROM (DESCRIBE SELECT * FROM read_parquet(?))',
          trace.file
        )) as Array<{ column_name: string; column_type: string }>;
        const type = String(schema.find((c) => c.column_name.toLowerCase() === 'instance_id')?.column_type ?? '').toUpperCase();
        const integer = new Set([
          'TINYINT', 'SMALLINT', 'INTEGER', 'BIGINT', 'HUGEINT',
          'UTINYINT', 'USMALLINT', 'UINTEGER', 'UBIGINT', 'UHUGEINT',
        ]);
        const predicate = integer.has(type)
          ? `instance_id = TRY_CAST(? AS ${type})`
          : type === 'VARCHAR'
            ? 'instance_id = CAST(? AS VARCHAR)'
            : 'CAST(instance_id AS VARCHAR) = ?';

        const ranges: Array<{ start: number; end: number }> = [];
        for (const g of candidates) {
          const last = ranges[ranges.length - 1];
          if (last && last.end === g.start) last.end = g.end;
          else ranges.push({ start: g.start, end: g.end });
        }
        const rangeSql = ranges
          .map((r) => `(file_row_number >= ${r.start} AND file_row_number < ${r.end})`)
          .join(' OR ');
        const hits = (await db.all(
          `SELECT file_row_number FROM read_parquet(?, file_row_number = true)
           WHERE ${predicate} AND (${rangeSql})`,
          trace.file,
          instanceId
        )) as Array<{ file_row_number: unknown }>;

        for (const hit of hits) {
          const row = Number(hit.file_row_number);
          let lo = 0;
          let hi = ordered.length - 1;
          while (lo <= hi) {
            const mid = (lo + hi) >>> 1;
            if (row < ordered[mid].start) hi = mid - 1;
            else if (row >= ordered[mid].end) lo = mid + 1;
            else {
              hitIds.add(ordered[mid].id);
              break;
            }
          }
        }
      }

      const bucketDir = path.dirname(trace.file);
      let rootDir = path.dirname(bucketDir);
      if (path.basename(rootDir).toLowerCase() === 'act') rootDir = path.dirname(rootDir);
      out.push({
        root: path.basename(rootDir),
        bucket: path.basename(bucketDir),
        rowGroupCount: ordered.length,
        hitRowGroups: ordered
          .filter((g) => hitIds.has(g.id))
          .map((g) => ({ rowGroup: g.id, instanceIdMin: g.min, instanceIdMax: g.max })),
        rowGroupsRead: trace.rowGroupsRead.size,
        bytesRead: trace.bytesRead,
      });
    }
    return out;
  } finally {
    await db.close().catch(() => undefined);
  }
}
