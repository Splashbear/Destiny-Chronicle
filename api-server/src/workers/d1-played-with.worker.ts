/**
 * Background D1 Played With summaries for seed accounts.
 * Runs alongside the D2 summary worker, or standalone:
 *   node dist/workers/d1-played-with.worker.js [--once]
 * Cold lookups do not depend on this worker.
 */
import fs from 'fs';
import path from 'path';
import { spawn, ChildProcess } from 'child_process';
import { ArchiveService } from '../services/archive.service';
import { D1CharacterStatusService } from '../services/d1-character-status.service';
import { PgcrOverrideStore } from '../services/pgcr-override.store';
import { createPlayedWithNameResolvers } from '../services/played-with-name-resolver';
import { buildD1Summary, d1FillFromArchive } from '../services/d1-played-with-builder';
import { PlayedWithConfig, PlayedWithService, loadPlayedWithConfig } from '../services/played-with.service';
import {
  D1PlayedWithJobStore,
  d1AccountCacheKey,
  d1RootsFingerprint,
  d1SummaryDir,
} from '../services/d1-played-with-jobs';
import { loadConfig } from '../utils/config';
import { d1CoverageCaveat } from '../utils/d1-roots';
import { logger } from '../utils/logger';

export interface D1Seed {
  membershipId: string;
  membershipType: number | null;
}

/** Seeds from seeds.json and the optional d1-seeds.json: [[label, "id+id", "type/id;..."]]. */
export function readD1Seeds(dir: string): D1Seed[] {
  const out = new Map<string, D1Seed>();
  for (const name of ['d1-seeds.json', 'seeds.json']) {
    let seeds: unknown;
    try {
      seeds = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      continue;
    }
    if (!Array.isArray(seeds)) continue;
    for (const s of seeds) {
      if (!Array.isArray(s) || typeof s[1] !== 'string') continue;
      const types = new Map<string, number>();
      for (const t of String(s[2] || '').split(';')) {
        const m = /^(\d+)\/(\d+)/.exec(t.trim());
        if (m) types.set(m[2], Number(m[1]));
      }
      for (const id of s[1].split('+')) {
        if (!/^\d{1,20}$/.test(id) || out.has(id)) continue;
        const t = types.get(id);
        out.set(id, { membershipId: id, membershipType: t === 1 || t === 2 ? t : null });
      }
    }
  }
  return [...out.values()];
}

export interface D1WorkerDeps {
  archive: ArchiveService;
  pw: PlayedWithService;
  jobs: D1PlayedWithJobStore;
  seedDir: string;
}

/** Build or refresh at most one due seed. Returns true when an account was processed. */
export class D1SummaryWorker {
  private failures = new Map<string, { attempts: number; retryAt: number }>();
  private recovered = false;

  constructor(private readonly deps: D1WorkerDeps) {}

  private rootsFp(): string {
    return d1RootsFingerprint(this.deps.pw.d1ConfiguredRoots());
  }

  private failureKey(seed: D1Seed): string {
    return `${seed.membershipType ?? '*'}:${seed.membershipId}`;
  }

  private builder(mid: string, seedType: number | null) {
    return async (job: Parameters<typeof buildD1Summary>[0]['job'], signal: { aborted: boolean }) => {
      const { archive, pw, jobs } = this.deps;
      const rootsFp = this.rootsFp();
      const key = d1AccountCacheKey(mid, rootsFp, seedType);
      const caveat = typeof pw.d1CoverageNote === 'function' ? pw.d1CoverageNote() : d1CoverageCaveat(0);
      const result = await buildD1Summary({
        archive, pw, mid, rootsFp, caveat, job, signal,
        previous: jobs.getCached(key),
        membershipType: seedType,
        fill: d1FillFromArchive(archive, loadConfig().bungieApiKey, jobs.directory),
      });
      if (result.account.membershipType == null && seedType != null) {
        result.account.membershipType = seedType;
        result.account.platform = seedType === 1 ? 'Xbox' : 'PSN';
      }
      return result;
    };
  }

  async runNext(now = Date.now()): Promise<boolean> {
    const { jobs, pw, seedDir } = this.deps;
    if (!pw.d1PlayedWithAvailable()) return false;
    const rootsFp = this.rootsFp();
    jobs.invalidateIfRootsChanged(rootsFp);
    const seeds = readD1Seeds(seedDir);
    if (!this.recovered) {
      this.recovered = true;
      jobs.recover(rootsFp, (mid, type) => this.builder(mid, type));
    }
    // Missing summaries first, then stale ones.
    const missing: D1Seed[] = [];
    const stale: D1Seed[] = [];
    for (const seed of seeds) {
      const failure = this.failures.get(this.failureKey(seed));
      if (failure && failure.retryAt > now) continue;
      const key = d1AccountCacheKey(seed.membershipId, rootsFp, seed.membershipType);
      const existing = jobs.getJob(key);
      if (existing && !existing.finished) continue;
      const cached = jobs.getCached(key);
      if (!cached) missing.push(seed);
      else if (jobs.isStale(cached, rootsFp, now)) stale.push(seed);
    }
    const seed = missing[0] || stale[0];
    if (!seed) return false;
    const key = d1AccountCacheKey(seed.membershipId, rootsFp, seed.membershipType);
    const build = this.builder(seed.membershipId, seed.membershipType);
    const job = jobs.getCached(key)
      ? jobs.refreshJob(key, seed.membershipId, build)
      : jobs.ensureJob(key, seed.membershipId, build);
    if (!job) return false;
    await job.promise;
    if (job.status === 'failed') {
      const attempts = (this.failures.get(this.failureKey(seed))?.attempts || 0) + 1;
      this.failures.set(this.failureKey(seed), {
        attempts,
        retryAt: Date.now() + Math.min(6 * 3600_000, 60_000 * 2 ** Math.min(attempts - 1, 8)),
      });
    } else {
      this.failures.delete(this.failureKey(seed));
    }
    return true;
  }
}

/** Extend an existing published index in a hidden process when new D1 roots are configured. */
export class D1IndexMaintenance {
  private child: ChildProcess | null = null;
  private lastCheck = 0;

  constructor(private readonly cfg: PlayedWithConfig) {}

  check(now = Date.now()): void {
    const index = this.cfg.d1PartnerIndexRoot;
    const roots = this.cfg.d1Roots || [];
    if (!index || !roots.length || this.child || now - this.lastCheck < 10 * 60_000) return;
    this.lastCheck = now;
    try {
      const manifestFile = path.join(index, 'manifest.json');
      const progressFile = path.join(index, '_build', 'progress.json');
      // The first full build is started by an operator; afterwards the worker extends and resumes it.
      if (!fs.existsSync(manifestFile)) return;
      const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as { rootCount?: number };
      const unfinished = fs.existsSync(progressFile);
      if (!unfinished && Number(manifest.rootCount || 0) >= roots.length) return;
      const script = path.resolve(__dirname, '..', '..', 'scripts', 'build-d1-partner-index.mjs');
      if (!fs.existsSync(script)) return;
      const fd = fs.openSync(path.join(index, 'build.log'), 'a');
      const args = [script, '--out', index, ...roots.flatMap((r) => ['--root', r])];
      if (this.cfg.tempDir) args.push('--temp-dir', path.join(this.cfg.tempDir, 'd1-index'));
      const child = spawn(process.execPath, args, { windowsHide: true, stdio: ['ignore', fd, fd], env: process.env });
      fs.closeSync(fd);
      this.child = child;
      child.on('error', (e) => {
        logger.warn('D1 partner index update failed to start', { error: String(e) });
        this.child = null;
      });
      child.on('exit', (code) => {
        logger.info('D1 partner index update exited', { code });
        this.child = null;
      });
    } catch (e) {
      logger.warn('D1 partner index update check failed', { error: String(e) });
    }
  }
}

/** Open the same archive and character filter as the API, so worker summaries match on-demand ones. */
export async function openD1Worker(cfg: PlayedWithConfig, summaryDir: string): Promise<{
  worker: D1SummaryWorker;
  close: () => Promise<void>;
}> {
  const config = loadConfig();
  const archive = new ArchiveService(
    config.leanActivitiesPath,
    config.membershipPath,
    config.playerActivitiesLitePath,
    config.midLightExtractDir,
    config.compactIndexRoot,
    config.gapIndexRoot,
    config.enableGapLean,
    config.gapIndexSortedRoot,
    config.gapRelaxComplete,
    config.d1IndexRoots.length ? config.d1IndexRoots : config.d1IndexRoot,
    config.gapIndexExtraRoots
  );
  await archive.initialize();
  if ((process.env.D1_DELETED_CHARACTER_FILTER || 'true').toLowerCase() !== 'false') {
    const cachePath =
      (process.env.D1_CHARACTER_CACHE_PATH || '').trim() ||
      (config.watermarkPath ? path.join(path.dirname(config.watermarkPath), 'd1_character_cache.json') : '');
    if (cachePath) {
      archive.setD1CharacterStatus(new D1CharacterStatusService({ apiKey: config.bungieApiKey, cachePath }));
    }
  }
  let overrides: PgcrOverrideStore | undefined;
  if (config.fixOnViewEnabled) {
    const store = new PgcrOverrideStore(config.pgcrOverrideStoreRoot);
    await store.initialize();
    if (store.isAvailable()) overrides = store;
  }
  const resolvers = createPlayedWithNameResolvers(archive, overrides);
  const pw = new PlayedWithService(cfg, resolvers.resolveName);
  pw.setD1BatchNameResolver(resolvers.resolveD1Names);
  const jobs = new D1PlayedWithJobStore(d1SummaryDir() || summaryDir, 'worker');
  const worker = new D1SummaryWorker({ archive, pw, jobs, seedDir: summaryDir });
  return {
    worker,
    close: async () => {
      jobs.clear();
      await pw.close();
      await archive.close();
    },
  };
}

async function main(): Promise<void> {
  const dir = (process.env.PLAYED_WITH_SUMMARY_DIR || '').trim();
  const cfg = loadPlayedWithConfig();
  if (!dir || !cfg || !cfg.d1Roots?.length) {
    console.error('PLAYED_WITH_SUMMARY_DIR and D1_PLAYED_WITH_ROOTS are required');
    process.exit(2);
  }
  const opened = await openD1Worker(cfg, dir);
  const maintenance = new D1IndexMaintenance(cfg);
  const once = process.argv.includes('--once');
  try {
    for (;;) {
      maintenance.check();
      const worked = await opened.worker.runNext();
      if (!worked) {
        if (once) break;
        await new Promise((r) => setTimeout(r, Number(process.env.PLAYED_WITH_IDLE_MS) || 30_000));
      }
    }
  } finally {
    await opened.close();
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
