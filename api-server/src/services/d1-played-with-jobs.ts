/**
 * In-memory D1 Played With jobs + TTL cache.
 * Keyed by D1|<membershipId>|<rootsFingerprint>|<limit> so D1 never shares a D2 bag.
 * Concurrent identical keys join one in-flight job; cold work is serialized (max runners).
 */
import { logger } from '../utils/logger';

export const D1_PW_CACHE_MS = Number(process.env.D1_PLAYED_WITH_CACHE_MS || 6 * 3600_000);
/** How long the HTTP handler waits before returning pending:true (client polls). */
export const D1_PW_WAIT_MS = Number(process.env.D1_PLAYED_WITH_WAIT_MS || 2_000);
export const D1_PW_MAX_RUNNERS = Math.max(
  1,
  Math.min(2, Number(process.env.D1_PLAYED_WITH_MAX_RUNNERS || 1) || 1)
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
  /** Uncapped partner count before LIMIT. */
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
};

export function d1RootsFingerprint(roots: string[]): string {
  return (roots || []).map((r) => String(r).trim()).filter(Boolean).join(';');
}

export function d1AccountCacheKey(
  membershipId: string,
  rootsFingerprint: string,
  limit: number
): string {
  return `D1|${membershipId}|${rootsFingerprint}|${limit}`;
}

type Builder = (job: D1Job, signal: { aborted: boolean }) => Promise<D1PlayedWithCached>;

export class D1PlayedWithJobStore {
  private jobs = new Map<string, D1Job>();
  private cache = new Map<string, D1PlayedWithCached>();
  /** Serial chains — at most D1_PW_MAX_RUNNERS concurrent. */
  private gates: Promise<void>[] = Array.from({ length: D1_PW_MAX_RUNNERS }, () =>
    Promise.resolve()
  );
  private gateIdx = 0;
  private queuedKeys: string[] = [];

  clear(): void {
    for (const j of this.jobs.values()) j.aborted = true;
    this.jobs.clear();
    this.cache.clear();
    this.queuedKeys = [];
    this.gates = Array.from({ length: D1_PW_MAX_RUNNERS }, () => Promise.resolve());
    this.gateIdx = 0;
  }

  invalidateIfRootsChanged(rootsFingerprint: string): void {
    for (const [k, v] of [...this.cache.entries()]) {
      if (v.rootsFingerprint !== rootsFingerprint) this.cache.delete(k);
    }
    for (const [k, j] of [...this.jobs.entries()]) {
      if (!k.includes(`|${rootsFingerprint}|`)) {
        j.aborted = true;
        this.jobs.delete(k);
      }
    }
  }

  getCached(key: string): D1PlayedWithCached | undefined {
    const hit = this.cache.get(key);
    if (!hit) return undefined;
    if (Date.now() - hit.builtAt > D1_PW_CACHE_MS) {
      this.cache.delete(key);
      return undefined;
    }
    return hit;
  }

  getJob(key: string): D1Job | undefined {
    return this.jobs.get(key);
  }

  abort(key: string): void {
    const job = this.jobs.get(key);
    if (job && !job.finished) {
      job.aborted = true;
      job.error = 'aborted';
    }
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
      };
    }
    let job = this.jobs.get(key);
    if (job && job.finished && (job.error || Date.now() - (job.finished || 0) > D1_PW_CACHE_MS)) {
      this.jobs.delete(key);
      job = undefined;
    }
    if (job) return job;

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
    };
    this.queuedKeys.push(key);
    this.refreshPositions();

    const slot = this.gateIdx % this.gates.length;
    this.gateIdx += 1;
    const run = this.gates[slot].then(async () => {
      // Remove from queue listing
      this.queuedKeys = this.queuedKeys.filter((k) => k !== key);
      if (created.aborted) {
        created.status = 'failed';
        created.error = 'aborted';
        created.finished = Date.now();
        this.refreshPositions();
        return;
      }
      created.status = 'running';
      created.position = null;
      created.progress = { stage: 'loading_games' };
      this.refreshPositions();
      try {
        const result = await build(created, signal);
        if (created.aborted || signal.aborted) {
          created.status = 'failed';
          created.error = 'aborted';
        } else {
          this.cache.set(key, result);
          created.result = result;
          created.status = 'done';
        }
      } catch (e) {
        created.error = String(e);
        created.status = 'failed';
        logger.error('D1 Played With job failed', { key, error: created.error });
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

  private refreshPositions(): void {
    let pos = 1;
    for (const key of this.queuedKeys) {
      const j = this.jobs.get(key);
      if (j && !j.finished && j.status === 'queued') j.position = pos++;
    }
  }
}

/** Shared singleton for the API process (tests can `clear()`). */
export const d1PlayedWithJobs = new D1PlayedWithJobStore();
