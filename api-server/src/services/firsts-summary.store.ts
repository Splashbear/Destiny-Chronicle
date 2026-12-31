/**
 * Persistent crash-safe summary cache + in-flight job coordinator for Guardian Firsts.
 */
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { logger } from '../utils/logger';
import {
  FirstsPgcrFactsStore,
  computeFullAccountFirsts,
  type ComputeFullFirstsOptions,
  type FirstsFillProgress,
  type FullFirstsSummary,
} from './firsts-bungie-fill';
import { FIRSTS_SUMMARY_VERSION, summaryKey, type FirstsGame } from './firsts-rules';
import { ArchiveService } from './archive.service';
import type { BungieLite } from './post-archive';

export const FIRSTS_CACHE_MS = Number(process.env.FIRSTS_CACHE_MS || 4 * 3600_000);
export const FIRSTS_WAIT_MS = Number(process.env.FIRSTS_WAIT_MS || 2_000);
export const FIRSTS_MAX_RUNNERS = Math.max(
  1,
  Math.min(4, Number(process.env.FIRSTS_MAX_RUNNERS || 2) || 2)
);
const FAILURE_BACKOFF_MS = 60_000;

export interface FirstsAccountRequest {
  game: FirstsGame;
  membershipType: number;
  membershipId: string;
}

export interface FirstsJobState {
  key: string;
  req: FirstsAccountRequest;
  startedAt: number;
  progress: FirstsFillProgress | null;
  promise: Promise<FullFirstsSummary | null>;
  error?: string;
}

export type FirstsLookupResult =
  | {
      status: 'ready';
      summary: FullFirstsSummary;
      stale: boolean;
      refreshing: boolean;
    }
  | {
      status: 'failed';
      game: FirstsGame;
      retryAfterMs: number;
    }
  | {
      status: 'building';
      key: string;
      game: FirstsGame;
      membershipType: number;
      membershipId: string;
      retryAfterMs: number;
      progress: FirstsFillProgress | null;
    };

export interface FirstsSummaryStoreOptions {
  indexDir: string;
  summaryDir: string;
  cacheMs?: number;
  waitMs?: number;
  maxRunners?: number;
  threads?: number;
  memoryLimit?: string;
  pgcrConcurrency?: number;
  pgcrDelayMs?: number;
  archiveService?: ArchiveService | null;
  bungieClient?: Pick<BungieLite, 'get'>;
  bungieApiKey?: string;
  now?: () => number;
}

export class FirstsSummaryStore {
  readonly pgcrFactsStore: FirstsPgcrFactsStore;
  private readonly cacheMs: number;
  private readonly waitMs: number;
  private readonly maxRunners: number;
  private readonly now: () => number;
  private readonly memCache = new Map<string, { summary: FullFirstsSummary; savedAt: number }>();
  private readonly inflight = new Map<string, FirstsJobState>();
  private readonly queue: Array<{ key: string; run: () => Promise<void> }> = [];
  private readonly lastFailed = new Map<string, number>();
  private activeRunners = 0;

  constructor(private readonly opts: FirstsSummaryStoreOptions) {
    this.cacheMs = opts.cacheMs ?? FIRSTS_CACHE_MS;
    this.waitMs = opts.waitMs ?? FIRSTS_WAIT_MS;
    this.maxRunners = Math.max(1, opts.maxRunners ?? FIRSTS_MAX_RUNNERS);
    this.now = opts.now ?? (() => Date.now());
    this.pgcrFactsStore = new FirstsPgcrFactsStore(path.join(opts.summaryDir, 'pgcr_facts'));
  }

  get summariesDir(): string {
    return path.join(this.opts.summaryDir, 'summaries');
  }

  get requestsPath(): string {
    return path.join(this.opts.summaryDir, 'requests.jsonl');
  }

  summaryPath(key: string): string {
    return path.join(this.summariesDir, key + '.json.gz');
  }

  ensure(): void {
    fs.mkdirSync(this.summariesDir, { recursive: true });
  }

  readCached(key: string): FullFirstsSummary | null {
    const mem = this.memCache.get(key);
    if (mem && mem.summary.summaryVersion === FIRSTS_SUMMARY_VERSION) {
      return mem.summary;
    }
    try {
      const f = this.summaryPath(key);
      if (!fs.existsSync(f)) return null;
      const raw = zlib.gunzipSync(fs.readFileSync(f)).toString('utf8');
      const parsed = JSON.parse(raw) as FullFirstsSummary;
      if (!parsed || parsed.summaryVersion !== FIRSTS_SUMMARY_VERSION || parsed.key !== key) {
        return null;
      }
      this.memCache.set(key, { summary: parsed, savedAt: Date.parse(parsed.computedAt) || this.now() });
      return parsed;
    } catch {
      return null;
    }
  }

  writeCached(summary: FullFirstsSummary): void {
    this.ensure();
    const f = this.summaryPath(summary.key);
    const tmp = f + '.' + process.pid + '.' + Math.random().toString(36).slice(2, 8) + '.tmp';
    fs.writeFileSync(tmp, zlib.gzipSync(JSON.stringify(summary)));
    fs.renameSync(tmp, f);
    this.memCache.set(summary.key, {
      summary,
      savedAt: Date.parse(summary.computedAt) || this.now(),
    });
  }

  isStale(summary: FullFirstsSummary): boolean {
    const builtMs = Date.parse(summary.computedAt);
    if (!Number.isFinite(builtMs)) return true;
    return this.now() - builtMs >= this.cacheMs || Boolean(summary.fill?.incomplete);
  }

  appendRequest(req: FirstsAccountRequest): void {
    try {
      this.ensure();
      const line = JSON.stringify({
        key: summaryKey(req.game, req.membershipType, req.membershipId),
        game: req.game,
        membershipType: req.membershipType,
        membershipId: req.membershipId,
      });
      fs.appendFileSync(this.requestsPath, line + '\n', 'utf8');
    } catch {
      // non-fatal
    }
  }

  drainRequests(): FirstsAccountRequest[] {
    try {
      if (!fs.existsSync(this.requestsPath)) return [];
      const tmp = this.requestsPath + '.' + process.pid + '.drain';
      fs.renameSync(this.requestsPath, tmp);
      const raw = fs.readFileSync(tmp, 'utf8');
      fs.unlinkSync(tmp);
      const out = new Map<string, FirstsAccountRequest>();
      for (const line of raw.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const item = JSON.parse(line);
          if ((item.game === 'D1' || item.game === 'D2') && /^\d+$/.test(String(item.membershipId))) {
            const mt = Number(item.membershipType);
            if (Number.isInteger(mt) && mt > 0) {
              const k = summaryKey(item.game, mt, String(item.membershipId));
              out.set(k, { game: item.game, membershipType: mt, membershipId: String(item.membershipId) });
            }
          }
        } catch {
          // ignore malformed line
        }
      }
      return [...out.values()];
    } catch {
      return [];
    }
  }

  startBuild(req: FirstsAccountRequest, activeCharacterIds?: readonly string[]): FirstsJobState {
    const key = summaryKey(req.game, req.membershipType, req.membershipId);
    const existing = this.inflight.get(key);
    if (existing) return existing;

    let resolveJob!: (s: FullFirstsSummary | null) => void;
    const promise = new Promise<FullFirstsSummary | null>((resolve) => {
      resolveJob = resolve;
    });

    const job: FirstsJobState = {
      key,
      req,
      startedAt: this.now(),
      progress: { stage: 'archive', updatedAt: new Date(this.now()).toISOString() },
      promise,
    };
    this.inflight.set(key, job);

    const run = async () => {
      try {
        const computeOpts: ComputeFullFirstsOptions = {
          indexDir: this.opts.indexDir,
          game: req.game,
          membershipType: req.membershipType,
          membershipId: req.membershipId,
          activeCharacterIds,
          pgcrFactsStore: this.pgcrFactsStore,
          archiveService: this.opts.archiveService,
          bungieClient: this.opts.bungieClient,
          bungieApiKey: this.opts.bungieApiKey,
          threads: this.opts.threads,
          memoryLimit: this.opts.memoryLimit,
          pgcrConcurrency: this.opts.pgcrConcurrency,
          pgcrDelayMs: this.opts.pgcrDelayMs,
          onProgress: (p) => {
            job.progress = p;
          },
        };
        const res = await computeFullAccountFirsts(computeOpts);
        const prev = this.readCached(key);
        if (res.summary.fill.incomplete) {
          // Unproven result: never let it replace a verified summary, and back off before retrying.
          this.lastFailed.set(key, this.now());
          if (prev && !prev.fill?.incomplete) {
            logger.warn('[Firsts] Keeping previous verified summary after incomplete refresh', {
              game: req.game,
            });
            resolveJob(prev);
            return;
          }
          this.writeCached(res.summary);
          resolveJob(res.summary);
          return;
        }
        this.writeCached(res.summary);
        this.lastFailed.delete(key);
        resolveJob(res.summary);
      } catch (err: any) {
        job.error = String(err?.message || err);
        this.lastFailed.set(key, this.now());
        logger.warn('[Firsts] Summary build failed', { game: req.game, error: job.error });
        resolveJob(null);
      } finally {
        this.inflight.delete(key);
      }
    };

    this.queue.push({ key, run });
    this.pump();
    return job;
  }

  private pump(): void {
    while (this.activeRunners < this.maxRunners && this.queue.length > 0) {
      const next = this.queue.shift()!;
      this.activeRunners++;
      next.run().finally(() => {
        this.activeRunners--;
        this.pump();
      });
    }
  }

  async lookup(req: FirstsAccountRequest): Promise<FirstsLookupResult> {
    const key = summaryKey(req.game, req.membershipType, req.membershipId);
    const cachedRaw = this.readCached(key);
    // An incomplete (unproven) summary is never served as ready.
    const cached = cachedRaw && !cachedRaw.fill?.incomplete ? cachedRaw : null;
    if (cached) {
      const stale = this.isStale(cached);
      let refreshing = this.inflight.has(key);
      if (stale && !refreshing) {
        const lastFail = this.lastFailed.get(key) ?? 0;
        if (this.now() - lastFail >= FAILURE_BACKOFF_MS) {
          this.startBuild(req);
          refreshing = true;
        }
      }
      return { status: 'ready', summary: cached, stale, refreshing };
    }

    const lastFail = this.lastFailed.get(key) ?? 0;
    const sinceFail = this.now() - lastFail;
    let job = this.inflight.get(key);
    if (!job) {
      if (lastFail > 0 && sinceFail < FAILURE_BACKOFF_MS) {
        return {
          status: 'failed',
          game: req.game,
          retryAfterMs: Math.max(1000, FAILURE_BACKOFF_MS - sinceFail),
        };
      }
      job = this.startBuild(req);
    }
    if (this.waitMs > 0) {
      const winner = await Promise.race([
        job.promise.then((s) => ({ done: true as const, summary: s })),
        new Promise<{ done: false }>((r) => setTimeout(() => r({ done: false }), this.waitMs)),
      ]);
      if (winner.done && winner.summary && !winner.summary.fill?.incomplete) {
        return { status: 'ready', summary: winner.summary, stale: false, refreshing: false };
      }
      if (winner.done) {
        return { status: 'failed', game: req.game, retryAfterMs: FAILURE_BACKOFF_MS };
      }
    }

    return {
      status: 'building',
      key,
      game: req.game,
      membershipType: req.membershipType,
      membershipId: req.membershipId,
      retryAfterMs: 2000,
      progress: job.progress,
    };
  }
}
