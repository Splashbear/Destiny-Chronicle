/**
 * D1 Played With jobs + TTL cache (memory + optional disk).
 * Keyed by D1|<membershipId>|<rootsFingerprint> — never by limit.
 * Compute once at D1_PW_CACHE_CEILING; callers slice per request.
 * Concurrent identical keys join one in-flight job; cold work is serialized (max runners).
 * Client disconnect only releases a waiter; finished results are always cached.
 */
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { logger } from '../utils/logger';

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
  progress?: { stage?: string; games?: number } | null;
};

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
  rootsFingerprint: string;
};

export type D1Job = {
  key: string;
  membershipId: string;
  started: number;
  finished?: number;
  result?: D1PlayedWithCached;
  error?: string;
  aborted: boolean;
  promise: Promise<void>;
  status: 'queued' | 'running' | 'done' | 'failed';
  position: number | null;
  progress: { stage?: string; games?: number } | null;
  waiters: number;
  signal: { aborted: boolean };
};

export function d1RootsFingerprint(roots: string[]): string {
  return (roots || []).map((r) => String(r).trim()).filter(Boolean).join(';');
}

/** In-memory / job key — no limit. */
export function d1AccountCacheKey(membershipId: string, rootsFingerprint: string): string {
  return `D1|${membershipId}|${rootsFingerprint}`;
}

/** Disk path uses D1- prefix (Windows-safe; game-qualified vs D2 acct summaries). */
export function d1DiskCachePath(dir: string, membershipId: string): string {
  return path.join(dir, 'summaries', 'acct', `D1-${membershipId}.json.gz`);
}

type Builder = (job: D1Job, signal: { aborted: boolean }) => Promise<D1PlayedWithCached>;

function defaultPersistDir(): string {
  return (
    (process.env.D1_PLAYED_WITH_CACHE_DIR || '').trim() ||
    (process.env.PLAYED_WITH_SUMMARY_DIR || '').trim()
  );
}

export class D1PlayedWithJobStore {
  private jobs = new Map<string, D1Job>();
  private cache = new Map<string, D1PlayedWithCached>();
  /** Serial chains — at most D1_PW_MAX_RUNNERS concurrent. */
  private gates: Promise<void>[] = Array.from({ length: D1_PW_MAX_RUNNERS }, () =>
    Promise.resolve()
  );
  private gateIdx = 0;
  private queuedKeys: string[] = [];
  private persistDir: string;

  constructor(persistDir?: string) {
    this.persistDir = (persistDir ?? defaultPersistDir()).trim();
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
    this.queuedKeys = [];
    this.gates = Array.from({ length: D1_PW_MAX_RUNNERS }, () => Promise.resolve());
    this.gateIdx = 0;
  }

  invalidateIfRootsChanged(rootsFingerprint: string): void {
    for (const [k, v] of [...this.cache.entries()]) {
      if (v.rootsFingerprint !== rootsFingerprint) {
        this.cache.delete(k);
        this.deleteDisk(v.account?.id);
      }
    }
    for (const [k, j] of [...this.jobs.entries()]) {
      // Keys are D1|mid|fp — drop jobs whose fp is not current.
      if (!k.endsWith(`|${rootsFingerprint}`)) {
        j.aborted = true;
        j.signal.aborted = true;
        this.jobs.delete(k);
        this.queuedKeys = this.queuedKeys.filter((q) => q !== k);
      }
    }
    this.refreshPositions();
  }

  getCached(key: string): D1PlayedWithCached | undefined {
    const hit = this.cache.get(key);
    if (hit) {
      if (Date.now() - hit.builtAt > D1_PW_CACHE_MS) {
        this.cache.delete(key);
      } else {
        return hit;
      }
    }
    const fromDisk = this.readDisk(key);
    if (fromDisk) {
      this.cache.set(key, fromDisk);
      return fromDisk;
    }
    return undefined;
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
    if (cancelIfIdle && job.status === 'queued' && job.waiters === 0 && !job.finished) {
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
    if (cached) {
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
    let job = this.jobs.get(key);
    if (job && job.finished && (job.error || Date.now() - (job.finished || 0) > D1_PW_CACHE_MS)) {
      this.jobs.delete(key);
      job = undefined;
    }
    if (job) {
      job.waiters += 1;
      return job;
    }

    const signal = { aborted: false };
    const created: D1Job = {
      key,
      membershipId,
      started: Date.now(),
      aborted: false,
      promise: Promise.resolve(),
      status: 'queued',
      position: null,
      progress: null,
      waiters: 1,
      signal,
    };
    this.queuedKeys.push(key);
    this.refreshPositions();

    const slot = this.gateIdx % this.gates.length;
    this.gateIdx += 1;
    const run = this.gates[slot].then(async () => {
      this.queuedKeys = this.queuedKeys.filter((k) => k !== key);
      // Drop only if never started and nobody is waiting.
      if (created.aborted && created.waiters === 0) {
        created.status = 'failed';
        created.error = 'aborted';
        created.finished = Date.now();
        this.jobs.delete(key);
        this.refreshPositions();
        return;
      }
      created.status = 'running';
      created.position = null;
      created.progress = { stage: 'loading_games' };
      this.refreshPositions();
      try {
        const result = await build(created, signal);
        // Always keep a completed result — disconnect must not throw away finished work.
        this.writeCache(key, result);
        created.result = result;
        created.status = 'done';
        created.error = undefined;
      } catch (e) {
        const msg = String(e);
        if (signal.aborted && /abort/i.test(msg) && created.waiters === 0) {
          created.error = 'aborted';
          created.status = 'failed';
        } else if (signal.aborted && /abort/i.test(msg)) {
          // Waiters remain — treat as failure for this attempt but do not poison cache.
          created.error = 'aborted';
          created.status = 'failed';
        } else {
          created.error = msg;
          created.status = 'failed';
          logger.error('D1 Played With job failed', { key, error: created.error });
        }
      } finally {
        created.finished = Date.now();
        this.refreshPositions();
      }
    });
    this.gates[slot] = run.catch(() => undefined);
    created.promise = run.then(() => undefined);
    this.jobs.set(key, created);
    return created;
  }

  private writeCache(key: string, result: D1PlayedWithCached): void {
    this.cache.set(key, result);
    this.writeDisk(result);
  }

  private membershipIdFromKey(key: string): string | null {
    // D1|<mid>|<fp>
    const parts = key.split('|');
    return parts.length >= 3 ? parts[1] : null;
  }

  private rootsFpFromKey(key: string): string {
    const parts = key.split('|');
    return parts.length >= 3 ? parts.slice(2).join('|') : '';
  }

  private readDisk(key: string): D1PlayedWithCached | undefined {
    if (!this.persistDir) return undefined;
    const mid = this.membershipIdFromKey(key);
    if (!mid) return undefined;
    const fp = this.rootsFpFromKey(key);
    const p = d1DiskCachePath(this.persistDir, mid);
    try {
      const raw = zlib.gunzipSync(fs.readFileSync(p)).toString('utf8');
      const s = JSON.parse(raw) as D1PlayedWithCached;
      if (!s || s.rootsFingerprint !== fp) return undefined;
      if (Date.now() - Number(s.builtAt || 0) > D1_PW_CACHE_MS) return undefined;
      if (!Array.isArray(s.partners)) return undefined;
      return s;
    } catch {
      return undefined;
    }
  }

  private writeDisk(result: D1PlayedWithCached): void {
    if (!this.persistDir) return;
    const mid = result.account?.id;
    if (!mid) return;
    try {
      const p = d1DiskCachePath(this.persistDir, mid);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      const tmp = `${p}.tmp`;
      fs.writeFileSync(tmp, zlib.gzipSync(JSON.stringify(result)));
      fs.renameSync(tmp, p);
    } catch (e) {
      logger.debug('D1 Played With disk cache write skipped', { error: String(e) });
    }
  }

  private deleteDisk(membershipId: string | undefined): void {
    if (!this.persistDir || !membershipId) return;
    try {
      fs.unlinkSync(d1DiskCachePath(this.persistDir, membershipId));
    } catch {
      /* missing is fine */
    }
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
