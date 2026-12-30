/**
 * D1 Played With jobs + persistent summaries (memory + optional disk).
 * Summaries are stored by game + platform (membershipType) + membership ID.
 * Compute once at D1_PW_CACHE_CEILING; callers slice per request.
 * Concurrent identical keys join one in-flight job; cold work is serialized (max runners).
 * Client disconnect only releases a waiter; finished results are always cached.
 * Stored summaries do not expire: after D1_PW_CACHE_MS or a roots change they are served
 * while a background job refreshes them incrementally.
 */
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import crypto from 'crypto';
import { logger } from '../utils/logger';
import { atomicWriteJson } from './d1-partner-index';
import type { D1BuildTiming, D1StoredPartner } from '../utils/d1-played-with-timing';

/** Age after which a stored summary is refreshed in the background. It is still served meanwhile. */
export const D1_PW_CACHE_MS = Number(process.env.D1_PLAYED_WITH_CACHE_MS || 6 * 3600_000);
/** How long the HTTP handler waits before returning pending:true (client polls). */
export const D1_PW_WAIT_MS = Number(process.env.D1_PLAYED_WITH_WAIT_MS || 2_000);
export const D1_PW_MAX_RUNNERS = Math.max(
  1,
  Math.min(2, Number(process.env.D1_PLAYED_WITH_MAX_RUNNERS || 1) || 1)
);
/** Fixed partner ceiling for one account build (slice later per request limit). */
export const D1_PW_CACHE_CEILING = Math.max(
  1,
  Math.min(5000, Number(process.env.D1_PLAYED_WITH_CACHE_CEILING || 5000) || 5000)
);
const REFRESH_FAILURE_BACKOFF_MS = 60_000;
const MAX_RECOVERIES = 3;

export type D1Progress = {
  stage?: string;
  games?: number;
  batchesDone?: number;
  batchesTotal?: number;
  pgcrsDone?: number;
  pgcrsTotal?: number;
};

export type D1PlayedWithAccountRow = {
  id: string;
  name: string | null;
  membershipType: number | null;
  platform: string | null;
  game: 'D1';
  status: 'ready' | 'building' | 'queued' | 'error' | 'unavailable';
  included: boolean;
  games: number;
  position?: number | null;
  progress?: D1Progress | null;
  refreshing?: boolean;
  error?: string;
};

/** Bumped when D1 Played With results must be rebuilt. Old summaries are never served. */
export const D1_PW_SCHEMA = 2;

export interface D1IncrementalState {
  version: 2;
  /** [instance id, duration seconds, index into coverageKinds] */
  games: Array<[string, number, number]>;
  coverageKinds: string[];
  partners: D1StoredPartner[];
  indexNames?: Record<string, string>;
}

export type D1PlayedWithCached = {
  partners: Array<Record<string, unknown>>;
  /** True distinct partner count (may exceed partners.length when above ceiling). */
  totalPartners: number;
  truncated: boolean;
  games: number;
  account: D1PlayedWithAccountRow;
  coverage: Record<string, unknown>;
  d1CoverageCaveat: string;
  builtAt: number;
  checkedAt?: number;
  rootsFingerprint: string;
  /** D1|<membershipType>|<membershipId> */
  accountKey?: string;
  incremental?: D1IncrementalState;
  /** Current schema. Missing or older values are rejected. */
  schema?: number;
  /** Bungie-filled D1 games already merged: [instance id, duration seconds, period]. */
  bungieFilled?: Array<[string, number, string]>;
  /** D1 PGCRs that failed and should be retried on the next refresh. */
  bungieMissing?: string[];
};

export function isCurrentD1Summary(summary: D1PlayedWithCached | null | undefined): boolean {
  if (!summary || summary.schema !== D1_PW_SCHEMA) return false;
  if (summary.incremental && summary.incremental.version !== 2) return false;
  return true;
}

export type D1Job = {
  key: string;
  id?: string;
  membershipId: string;
  membershipType?: number | null;
  started: number;
  finished?: number;
  heartbeat?: number;
  result?: D1PlayedWithCached;
  error?: string;
  aborted: boolean;
  promise: Promise<void>;
  status: 'queued' | 'running' | 'done' | 'failed';
  position: number | null;
  progress: D1Progress | null;
  waiters: number;
  signal: { aborted: boolean };
  timings?: D1BuildTiming;
  recoveries?: number;
  refresh?: boolean;
};

interface PersistedJob {
  id: string;
  key: string;
  membershipId: string;
  membershipType: number | null;
  started: number;
  finished?: number;
  heartbeat: number;
  status: D1Job['status'];
  progress: D1Progress | null;
  error?: string;
  timings?: D1BuildTiming;
  recoveries: number;
  refresh?: boolean;
}

export function d1RootsFingerprint(roots: string[]): string {
  return (roots || []).map((r) => String(r).trim()).filter(Boolean).join(';');
}

/** In-memory / job key — no limit. */
export function d1AccountCacheKey(membershipId: string, rootsFingerprint: string, membershipType?: number | null): string {
  const platform = membershipType != null && membershipType >= 1 && membershipType <= 6 ? `:${membershipType}` : '';
  return `D1|${membershipId}${platform}|s${D1_PW_SCHEMA}|${rootsFingerprint}`;
}

export function d1StoredAccountKey(membershipId: string, membershipType: number | null | undefined): string {
  return `D1|${membershipType || 0}|${membershipId}`;
}

/** Disk path uses D1- prefix (Windows-safe; game-qualified vs D2 acct summaries). */
export function d1DiskCachePath(dir: string, membershipId: string, membershipType?: number | null): string {
  const name = membershipType === undefined
    ? `D1-${membershipId}.json.gz`
    : `D1-${membershipType || 0}-${membershipId}.json.gz`;
  return path.join(dir, 'summaries', 'acct', name);
}

export function d1SummaryDir(): string {
  return (
    (process.env.D1_PLAYED_WITH_CACHE_DIR || '').trim() ||
    (process.env.PLAYED_WITH_SUMMARY_DIR || '').trim()
  );
}

function parseKey(key: string): { mid: string | null; type: number | null; fp: string } {
  const parts = key.split('|');
  if (parts.length < 4 || parts[2] !== `s${D1_PW_SCHEMA}`) return { mid: null, type: null, fp: '' };
  const [mid, type] = parts[1].split(':');
  return { mid: mid || null, type: type ? Number(type) : null, fp: parts.slice(3).join('|') };
}

function signature(file: string): string | null {
  try {
    const st = fs.statSync(file);
    return `${st.mtimeMs}:${st.size}:${st.ino}`;
  } catch {
    return null;
  }
}

/** Find the newest stored summary for an account, or the one for a requested platform. */
export function locateD1Summary(
  dir: string,
  mid: string,
  type?: number | null
): { file: string; signature: string } | null {
  if (!dir || !/^\d+$/.test(mid)) return null;
  const types = type != null ? [type] : [1, 2, 0, 3, 4, 5, 6];
  let best: { file: string; signature: string; mtime: number } | null = null;
  for (const t of types) {
    const file = d1DiskCachePath(dir, mid, t);
    try {
      const st = fs.statSync(file);
      if (!best || st.mtimeMs > best.mtime) {
        best = { file, signature: `${st.mtimeMs}:${st.size}:${st.ino}`, mtime: st.mtimeMs };
      }
    } catch { /* no summary for this platform */ }
  }
  // Old filename is only a candidate when no platform-specific summary exists. It is still rejected unless it has the current schema.
  if (!best && type == null) {
    const legacy = path.join(dir, 'summaries', 'acct', `D1-${mid}.json.gz`);
    try {
      const st = fs.statSync(legacy);
      best = { file: legacy, signature: `${st.mtimeMs}:${st.size}:${st.ino}`, mtime: st.mtimeMs };
    } catch { /* no legacy summary */ }
  }
  return best ? { file: best.file, signature: best.signature } : null;
}

export function readD1Summary(
  dir: string,
  mid: string,
  type?: number | null
): D1PlayedWithCached | undefined {
  const found = locateD1Summary(dir, mid, type);
  if (!found) return undefined;
  try {
    const s = JSON.parse(zlib.gunzipSync(fs.readFileSync(found.file)).toString('utf8')) as D1PlayedWithCached;
    if (!s || !Array.isArray(s.partners) || s.account?.id !== mid || s.account?.game !== 'D1') return undefined;
    if (!isCurrentD1Summary(s)) return undefined;
    if (s.accountKey !== d1StoredAccountKey(mid, s.account.membershipType)) return undefined;
    if (type != null && s.account.membershipType !== type) return undefined;
    return s;
  } catch {
    return undefined;
  }
}

export function writeD1Summary(dir: string, result: D1PlayedWithCached): void {
  const mid = result.account?.id;
  if (!dir || !mid) return;
  result.accountKey = d1StoredAccountKey(mid, result.account.membershipType);
  result.schema = D1_PW_SCHEMA;
  const p = d1DiskCachePath(dir, mid, result.account.membershipType || 0);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, zlib.gzipSync(JSON.stringify(result)));
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(tmp, p);
        break;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (attempt >= 20 || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* already renamed or missing */ }
    throw e;
  }
}

type Builder = (job: D1Job, signal: { aborted: boolean }) => Promise<D1PlayedWithCached>;

interface MemoryEntry {
  value: D1PlayedWithCached;
  file: string | null;
  signature: string | null;
}

export class D1PlayedWithJobStore {
  private jobs = new Map<string, D1Job>();
  private cache = new Map<string, MemoryEntry>();
  /** Serial chains — at most D1_PW_MAX_RUNNERS concurrent. */
  private gates: Promise<void>[] = Array.from({ length: D1_PW_MAX_RUNNERS }, () =>
    Promise.resolve()
  );
  private gateIdx = 0;
  private queuedKeys: string[] = [];
  private persistDir: string;
  private recoveredFailures = new Map<string, PersistedJob>();

  private failureKey(membershipId: string, membershipType?: number | null): string {
    return `${membershipType ?? '*'}:${membershipId}`;
  }
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private persistTimer: NodeJS.Timeout | null = null;
  private persistenceEnabled = false;

  constructor(persistDir?: string, private readonly owner: 'api' | 'worker' = 'api') {
    this.persistDir = (persistDir ?? d1SummaryDir()).trim();
  }

  get directory(): string {
    return this.persistDir;
  }

  setPersistDir(dir: string | null | undefined): void {
    this.persistDir = String(dir || '').trim();
  }

  clear(): void {
    for (const j of this.jobs.values()) {
      j.aborted = true;
      j.signal.aborted = true;
    }
    this.jobs.clear();
    this.cache.clear();
    this.recoveredFailures.clear();
    this.queuedKeys = [];
    this.gates = Array.from({ length: D1_PW_MAX_RUNNERS }, () => Promise.resolve());
    this.gateIdx = 0;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.heartbeatTimer = null;
    this.persistTimer = null;
  }

  /** Keep stored summaries and running jobs when roots change; stale summaries refresh in the background. */
  invalidateIfRootsChanged(rootsFingerprint: string): void {
    for (const [k, j] of [...this.jobs.entries()]) {
      const parsed = parseKey(k);
      if (parsed.fp === rootsFingerprint || !parsed.mid) continue;
      this.jobs.delete(k);
      const next = d1AccountCacheKey(parsed.mid, rootsFingerprint, parsed.type);
      if (!j.finished && !this.jobs.has(next)) {
        j.key = next;
        this.jobs.set(next, j);
        this.queuedKeys = this.queuedKeys.map((q) => (q === k ? next : q));
      } else {
        this.queuedKeys = this.queuedKeys.filter((q) => q !== k);
      }
    }
    this.refreshPositions();
  }

  private memoryKey(key: string): string {
    const p = parseKey(key);
    return `D1|s${D1_PW_SCHEMA}|${p.type ?? '*'}|${p.mid}`;
  }

  /** Stored summary, including one that is due for a refresh. */
  getCached(key: string): D1PlayedWithCached | undefined {
    const p = parseKey(key);
    if (!p.mid) return undefined;
    const mk = this.memoryKey(key);
    const hit = this.cache.get(mk);
    if (hit && !isCurrentD1Summary(hit.value)) this.cache.delete(mk);
    if (this.persistDir) {
      // The background worker may have written a newer summary.
      const disk = locateD1Summary(this.persistDir, p.mid, p.type);
      if (disk && (!hit || hit.file !== disk.file || hit.signature !== disk.signature)) {
        const fromDisk = readD1Summary(this.persistDir, p.mid, p.type);
        if (fromDisk) {
          this.remember(mk, { value: fromDisk, file: disk.file, signature: disk.signature });
          return fromDisk;
        }
        // An invalid disk file is never served. A current in-memory summary can still be used.
        if (hit && hit.file === disk.file) this.cache.delete(mk);
      }
    }
    const current = this.cache.get(mk)?.value;
    return isCurrentD1Summary(current) ? current : undefined;
  }

  isStale(cached: D1PlayedWithCached, rootsFingerprint: string, now = Date.now()): boolean {
    return cached.rootsFingerprint !== rootsFingerprint ||
      now - Number(cached.checkedAt || cached.builtAt || 0) > D1_PW_CACHE_MS;
  }

  private remember(mk: string, entry: MemoryEntry): void {
    this.cache.delete(mk);
    this.cache.set(mk, entry);
    // Bound memory; disk keeps every summary.
    while (this.cache.size > 100) {
      const first = this.cache.keys().next().value as string | undefined;
      if (first === undefined) break;
      this.cache.delete(first);
    }
  }

  getJob(key: string): D1Job | undefined {
    return this.jobs.get(key);
  }

  /**
   * Release one waiter for a job (on disconnect/abort or normal response finish).
   * Never discards a finished result. Only cancels an unstarted queued job when
   * `cancelIfIdle` is true (default, for client disconnects) — a normal 202
   * response decrements waiters without cancelling the queued build the client
   * is about to poll.
   */
  releaseWaiter(key: string, opts?: { cancelIfIdle?: boolean }): void {
    const job = this.jobs.get(key);
    if (!job) return;
    job.waiters = Math.max(0, (job.waiters || 0) - 1);
    const cancelIfIdle = opts?.cancelIfIdle !== false;
    if (cancelIfIdle && job.status === 'queued' && job.waiters === 0 && !job.finished &&
        !job.refresh && !job.recoveries) {
      job.aborted = true;
      job.signal.aborted = true;
      this.queuedKeys = this.queuedKeys.filter((k) => k !== key);
      this.refreshPositions();
    }
  }

  /** @deprecated Use releaseWaiter — kept name for older call sites; same semantics. */
  abort(key: string): void {
    this.releaseWaiter(key);
  }

  ensureJob(key: string, membershipId: string, build: Builder): D1Job {
    const cached = this.getCached(key);
    if (cached && !this.isStale(cached, parseKey(key).fp)) {
      return {
        key,
        membershipId,
        started: cached.builtAt,
        finished: cached.builtAt,
        result: cached,
        aborted: false,
        promise: Promise.resolve(),
        status: 'done',
        position: null,
        progress: null,
        waiters: 0,
        signal: { aborted: false },
      };
    }
    return this.startJob(key, membershipId, build, { refresh: !!cached });
  }

  /** Start or join a background refresh; the stored summary remains available. */
  refreshJob(key: string, membershipId: string, build: Builder): D1Job | undefined {
    const existing = this.jobs.get(key);
    if (existing && !existing.finished) return existing;
    if (existing?.status === 'failed' && existing.finished &&
        Date.now() - existing.finished < REFRESH_FAILURE_BACKOFF_MS) return existing;
    return this.startJob(key, membershipId, build, { refresh: true, background: true });
  }

  private startJob(
    key: string,
    membershipId: string,
    build: Builder,
    opts: { refresh?: boolean; background?: boolean; recoveries?: number } = {}
  ): D1Job {
    let job = this.jobs.get(key);
    if (job && job.finished) {
      this.jobs.delete(key);
      job = undefined;
    }
    if (job) {
      if (!opts.background) job.waiters += 1;
      return job;
    }

    const signal = { aborted: false };
    const parsed = parseKey(key);
    let progress: D1Progress | null = null;
    const created: D1Job = {
      key,
      id: crypto.randomBytes(6).toString('hex'),
      membershipId,
      membershipType: parsed.type,
      started: Date.now(),
      heartbeat: Date.now(),
      aborted: false,
      promise: Promise.resolve(),
      status: 'queued',
      position: null,
      progress: null,
      waiters: opts.background ? 0 : 1,
      signal,
      recoveries: opts.recoveries || 0,
      refresh: opts.refresh,
    };
    Object.defineProperty(created, 'progress', {
      enumerable: true,
      get: () => progress,
      set: (value: D1Progress | null) => {
        const changed = progress?.stage !== value?.stage;
        progress = value;
        created.heartbeat = Date.now();
        if (changed) this.persistJobs();
        else this.schedulePersist();
      },
    });
    this.recoveredFailures.delete(this.failureKey(membershipId, parseKey(key).type));
    this.recoveredFailures.delete(this.failureKey(membershipId, null));
    this.queuedKeys.push(key);
    this.refreshPositions();

    const slot = this.gateIdx % this.gates.length;
    this.gateIdx += 1;
    const run = this.gates[slot].then(async () => {
      this.queuedKeys = this.queuedKeys.filter((k) => k !== created.key);
      // Drop only if never started and nobody is waiting.
      if (created.aborted && created.waiters === 0) {
        created.status = 'failed';
        created.error = 'aborted';
        created.finished = Date.now();
        if (this.jobs.get(created.key) === created) this.jobs.delete(created.key);
        this.refreshPositions();
        this.persistJobs();
        return;
      }
      created.status = 'running';
      created.position = null;
      created.progress = { stage: 'loading_games' };
      this.refreshPositions();
      this.persistJobs();
      try {
        const result = await build(created, signal);
        // Always keep a completed result — disconnect must not throw away finished work.
        const t = performance.now();
        this.writeCache(created.key, result);
        created.membershipType = result.account?.membershipType ?? created.membershipType ?? null;
        if (created.timings) {
          created.timings.cacheWriteMs = Math.round(performance.now() - t);
          created.timings.totalMs = Math.max(created.timings.totalMs, 0) + created.timings.cacheWriteMs;
          this.logTiming(created, result);
        }
        created.result = result;
        created.status = 'done';
        created.error = undefined;
      } catch (e) {
        const msg = String(e);
        if (signal.aborted && /abort/i.test(msg)) {
          created.error = 'aborted';
          created.status = 'failed';
        } else {
          created.error = msg;
          created.status = 'failed';
          logger.error('D1 Played With job failed', {
            game: 'D1',
            games: created.progress?.games ?? null,
            ...(created.timings || {}),
            error: created.error,
          });
        }
      } finally {
        created.finished = Date.now();
        created.heartbeat = created.finished;
        this.refreshPositions();
        this.pruneJobs();
        this.persistJobs();
      }
    });
    this.gates[slot] = run.catch(() => undefined);
    created.promise = run.then(() => undefined);
    this.jobs.set(key, created);
    this.persistJobs();
    this.startHeartbeat();
    return created;
  }

  private logTiming(job: D1Job, result: D1PlayedWithCached): void {
    logger.info('D1 Played With stages', {
      game: 'D1',
      games: result.games,
      jobQueueWaitMs: job.timings ? Math.max(0, Date.now() - job.started - job.timings.totalMs) : 0,
      ...job.timings,
    });
  }

  private writeCache(key: string, result: D1PlayedWithCached): void {
    const mid = result.account?.id;
    let file: string | null = null;
    let sig: string | null = null;
    if (result.schema == null) result.schema = D1_PW_SCHEMA;
    if (!isCurrentD1Summary(result)) throw new Error('D1 Played With summary schema is out of date');
    if (this.persistDir && mid) {
      try {
        writeD1Summary(this.persistDir, result);
        file = d1DiskCachePath(this.persistDir, mid, result.account.membershipType || 0);
        sig = signature(file);
      } catch (e) {
        // The path contains the membership id, so log only the error code.
        const code = (e as NodeJS.ErrnoException)?.code;
        logger.warn('D1 Played With disk cache write skipped', { error: code || 'write failed' });
      }
    }
    const p = parseKey(key);
    if (mid) {
      // Drop older copies of this platform only. The same membership id on another platform stays.
      const writtenType = result.account.membershipType ?? p.type ?? null;
      for (const [k, v] of [...this.cache]) {
        if (v.value.account?.id !== mid) continue;
        const cachedType = v.value.account?.membershipType ?? null;
        const samePlatform = writtenType == null || cachedType == null || cachedType === writtenType;
        if (samePlatform || k === `D1|*|${mid}`) this.cache.delete(k);
      }
      const entry = { value: result, file, signature: sig };
      this.remember(this.memoryKey(key), entry);
      if (p.type == null && result.account.membershipType) {
        this.remember(`D1|${result.account.membershipType}|${mid}`, entry);
      } else if (p.type != null) {
        this.remember(`D1|*|${mid}`, entry);
      }
    } else {
      this.remember(this.memoryKey(key), { value: result, file, signature: sig });
    }
  }

  private jobsFile(owner: 'api' | 'worker' = this.owner): string {
    return path.join(this.persistDir, 'd1-played-with-jobs', `${owner}.json`);
  }

  private readPersisted(owner: 'api' | 'worker' = this.owner): PersistedJob[] {
    if (!this.persistDir) return [];
    try {
      const data = JSON.parse(fs.readFileSync(this.jobsFile(owner), 'utf8')) as { jobs?: PersistedJob[] };
      return Array.isArray(data.jobs) ? data.jobs : [];
    } catch {
      return [];
    }
  }

  private snapshot(j: D1Job): PersistedJob {
    return {
      id: j.id || '',
      key: j.key,
      membershipId: j.membershipId,
      membershipType: j.membershipType ?? j.result?.account?.membershipType ?? null,
      started: j.started,
      finished: j.finished,
      heartbeat: j.heartbeat || j.started,
      status: j.status,
      progress: j.progress,
      error: j.error,
      timings: j.timings,
      recoveries: j.recoveries || 0,
      refresh: j.refresh,
    };
  }

  private persistJobs(): void {
    if (!this.persistDir) return;
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    // Before startup recovery, do not overwrite jobs left by the previous process.
    if (!this.persistenceEnabled) return;
    try {
      const jobs = [...this.jobs.values()].map((j) => this.snapshot(j));
      jobs.push(...this.recoveredFailures.values());
      atomicWriteJson(this.jobsFile(), { version: 1, jobs });
    } catch (e) {
      logger.warn('D1 Played With job state write failed', { error: String(e) });
    }
  }

  private schedulePersist(): void {
    if (this.persistTimer || !this.persistDir || !this.persistenceEnabled) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.persistJobs();
    }, 1000);
    this.persistTimer.unref?.();
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      const active = [...this.jobs.values()].filter((j) => !j.finished);
      if (!active.length) {
        if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
        return;
      }
      for (const j of active) j.heartbeat = Date.now();
      this.persistJobs();
    }, 10_000);
    this.heartbeatTimer.unref?.();
  }

  /** Enable persistence and requeue jobs left unfinished by a previous process. */
  recover(
    rootsFingerprint: string,
    buildFor: (membershipId: string, membershipType: number | null) => Builder
  ): { requeued: number; failed: number } {
    const previous = this.readPersisted();
    // Keep the previous file intact until every unfinished job has been requeued.
    this.persistenceEnabled = false;
    let requeued = 0;
    let failed = 0;
    for (const p of previous) {
      if (p.status !== 'queued' && p.status !== 'running') continue;
      if (!/^\d{1,20}$/.test(String(p.membershipId))) continue;
      const key = d1AccountCacheKey(p.membershipId, rootsFingerprint, p.membershipType && parseKey(p.key).type != null ? p.membershipType : null);
      if ((p.recoveries || 0) >= MAX_RECOVERIES) {
        this.recoveredFailures.set(this.failureKey(p.membershipId, p.membershipType), {
          ...p,
          key,
          status: 'failed',
          finished: Date.now(),
          error: 'D1 Played With build was interrupted by repeated server restarts. Try again.',
        });
        failed++;
        continue;
      }
      const cached = this.getCached(key);
      this.startJob(key, p.membershipId, buildFor(p.membershipId, parseKey(key).type), {
        refresh: !!cached,
        background: true,
        recoveries: (p.recoveries || 0) + 1,
      });
      requeued++;
    }
    this.persistenceEnabled = true;
    this.persistJobs();
    if (requeued || failed) logger.info('D1 Played With jobs recovered', { requeued, failed });
    return { requeued, failed };
  }

  /** Failure left by a restart, returned once so the client can show it; the next request retries. */
  takeRecoveredFailure(membershipId: string, membershipType?: number | null): string | undefined {
    const keys = membershipType != null
      ? [this.failureKey(membershipId, membershipType)]
      : [this.failureKey(membershipId, null), ...[1, 2, 3, 4, 5, 6].map((t) => this.failureKey(membershipId, t))];
    for (const key of keys) {
      const f = this.recoveredFailures.get(key);
      if (!f) continue;
      this.recoveredFailures.delete(key);
      this.persistJobs();
      return f.error;
    }
    return undefined;
  }

  /** Read-only status without account or visitor identifiers. */
  publicStatus(now = Date.now()): Array<Record<string, unknown>> {
    const rows: Array<{ owner: string; job: PersistedJob }> = [...this.jobs.values()].map((j) => ({
      owner: this.owner,
      job: this.snapshot(j),
    }));
    for (const j of this.recoveredFailures.values()) rows.push({ owner: this.owner, job: j });
    if (this.owner === 'api') {
      for (const j of this.readPersisted('worker')) rows.push({ owner: 'worker', job: j });
    }
    return rows
      .sort((a, b) => b.job.started - a.job.started)
      .slice(0, 100)
      .map(({ owner, job }) => {
        const local = owner === this.owner
          ? [...this.jobs.values()].find((j) => j.id === job.id)
          : undefined;
        return {
          id: job.id,
          owner,
          game: 'D1',
          status: job.status,
          refresh: !!job.refresh,
          stage: job.progress?.stage ?? null,
          progress: job.progress,
          position: local?.position ?? null,
          startedAt: new Date(job.started).toISOString(),
          elapsedMs: (job.finished || now) - job.started,
          heartbeatAt: new Date(job.heartbeat).toISOString(),
          timings: job.timings ?? null,
          recoveries: job.recoveries,
          // Error text can contain paths; expose only whether the job failed.
          failed: job.status === 'failed',
        };
      });
  }

  private pruneJobs(): void {
    const finished = [...this.jobs.entries()].filter(([, j]) => j.finished);
    if (finished.length <= 100) return;
    finished.sort((a, b) => (a[1].finished || 0) - (b[1].finished || 0));
    for (const [k] of finished.slice(0, finished.length - 100)) this.jobs.delete(k);
  }

  private refreshPositions(): void {
    let pos = 1;
    for (const key of this.queuedKeys) {
      const j = this.jobs.get(key);
      if (j && !j.finished && j.status === 'queued') j.position = pos++;
    }
  }
}

/** Shared singleton for the API process (tests can `clear()` / `setPersistDir`). */
export const d1PlayedWithJobs = new D1PlayedWithJobStore();
