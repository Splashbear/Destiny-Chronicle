/**
 * Background worker for Guardian Firsts summaries.
 */
import fs from 'fs';
import { setLowPriority } from '../services/firsts-facts-index';
import { FirstsSummaryStore } from '../services/firsts-summary.store';
import { logger } from '../utils/logger';

const IDLE_MS = Math.max(1000, Number(process.env.FIRSTS_WORKER_IDLE_MS || 5000));

export async function runFirstsWorkerPass(store: FirstsSummaryStore): Promise<number> {
  let processed = 0;

  const requests = store.drainRequests();
  for (const req of requests) {
    const job = store.startBuild(req);
    await job.promise;
    processed++;
  }

  if (processed === 0 && fs.existsSync(store.summariesDir)) {
    const files = fs.readdirSync(store.summariesDir).filter((f) => f.endsWith('.json.gz'));
    for (const f of files) {
      const key = f.replace(/\.json\.gz$/, '');
      const cached = store.readCached(key);
      if (cached && store.isStale(cached)) {
        const job = store.startBuild({
          game: cached.game,
          membershipType: cached.membershipType,
          membershipId: cached.membershipId,
        });
        await job.promise;
        processed++;
        break;
      }
    }
  }

  return processed;
}

async function main(): Promise<void> {
  setLowPriority();
  const once = process.argv.includes('--once');
  const indexDir = (process.env.FIRSTS_FACTS_DIR || '').trim();
  const summaryDir = (process.env.FIRSTS_SUMMARY_DIR || '').trim();
  if (!indexDir || !summaryDir) {
    logger.error('[FirstsWorker] FIRSTS_FACTS_DIR and FIRSTS_SUMMARY_DIR are required');
    process.exit(1);
  }

  const store = new FirstsSummaryStore({
    indexDir,
    summaryDir,
    maxRunners: 1,
    threads: Number(process.env.FIRSTS_DUCKDB_THREADS || 2),
    memoryLimit: process.env.FIRSTS_DUCKDB_MEMORY || '512MB',
    pgcrConcurrency: Number(process.env.FIRSTS_PGCR_CONCURRENCY || 2),
    pgcrDelayMs: Number(process.env.FIRSTS_PGCR_DELAY_MS || 120),
  });
  store.ensure();

  logger.info('[FirstsWorker] Started', { once });
  do {
    try {
      const count = await runFirstsWorkerPass(store);
      if (count > 0) logger.info('[FirstsWorker] Completed pass', { processed: count });
    } catch (err: any) {
      logger.warn('[FirstsWorker] Pass error', { error: String(err?.message || err) });
    }
    if (!once) await new Promise((r) => setTimeout(r, IDLE_MS));
  } while (!once);
}

if (require.main === module) {
  main().catch((err) => {
    logger.error('[FirstsWorker] Fatal error', { error: String(err?.message || err) });
    process.exit(1);
  });
}
