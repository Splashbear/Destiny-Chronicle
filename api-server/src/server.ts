import express, { Express, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { loadConfig, validateConfig } from './utils/config';
import { logger } from './utils/logger';
import { ArchiveService } from './services/archive.service';
import { BungieApiService } from './services/bungie-api.service';
import { WatermarkService } from './services/watermark.service';
import { FlagLookupService } from './services/flag-lookup.service';
import { PgcrOverrideStore } from './services/pgcr-override.store';
import { FixOnViewService } from './services/fix-on-view.service';
import { PlayedWithRebuildMarker } from './services/played-with-rebuild-marker';
import { createPgcrRouter } from './routes/pgcr.routes';
import { createDcPgcrRouter } from './routes/dc-pgcr.routes';
import { createPlayerActivitiesRouter } from './routes/player-activities.routes';
import { createPlayedWithRouter, recoverD1PlayedWithJobs } from './routes/played-with.routes';
import { createFirstsRouter } from './routes/firsts.routes';
import { FirstsSummaryStore } from './services/firsts-summary.store';
import { createUsernameSearchRouter } from './routes/username-search.routes';
import { loadUsernameSearchRoot, UsernameSearchService } from './services/username-search.service';
import { loadPlayedWithConfig, PlayedWithService } from './services/played-with.service';
import { SummaryStore } from './services/played-with-summary.store';
import { PartnerNameRefresher } from './services/partner-name-refresh.service';
import { createPlayedWithNameResolvers } from './services/played-with-name-resolver';
import { d1PlayedWithJobs } from './services/d1-played-with-jobs';
import { publishD2DetailRoots } from './services/d2-roster-times';
import { installCors } from './http/cors';
import { freeGiB, getPgcrLimiterStats, installApiGuard, serverStartedAt, SELF_CHECK_TOKEN } from './usage/usage';
import { readMemoryHealth } from './usage/memory-health';
import { startMaintenance } from './usage/maintenance';
import { installUsageAdminRoute } from './usage/usage-admin';
import { D1CharacterStatusService } from './services/d1-character-status.service';

function fsExists(p: string): boolean {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

async function startServer(): Promise<void> {
  const config = loadConfig();
  logger.setLevel(config.logLevel);

  logger.info('Starting Destiny Chronicle PGCR API Server');
  logger.info('Configuration loaded', {
    port: config.port,
    archiveConfigured: !!(config.leanActivitiesPath && config.membershipPath),
    watermarkConfigured: !!config.watermarkPath,
    enableGapLean: config.enableGapLean,
    gapIndexRoot: config.gapIndexRoot || '(none)',
  });

  const configErrors = validateConfig(config);
  if (configErrors.length > 0) {
    logger.error('Configuration errors', { errors: configErrors });
    process.exit(1);
  }

  const app: Express = express();

  installCors(app, { enable: config.enableCors, origin: config.corsOrigin });

  app.use(express.json());
  installApiGuard(app);

  app.use((req: Request, res: Response, next) => {
    logger.debug(`${req.method} ${req.path}`, { query: req.query });
    next();
  });

  const archiveService = new ArchiveService(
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
  await archiveService.initialize();

  // D1: count only characters still on the account (Bungie current character list, cached).
  if ((process.env.D1_DELETED_CHARACTER_FILTER || 'true').toLowerCase() !== 'false') {
    const cachePath =
      (process.env.D1_CHARACTER_CACHE_PATH || '').trim() ||
      (config.watermarkPath ? path.join(path.dirname(config.watermarkPath), 'd1_character_cache.json') : '');
    if (cachePath) {
      archiveService.setD1CharacterStatus(new D1CharacterStatusService({ apiKey: config.bungieApiKey, cachePath }));
      logger.info('D1 deleted-character filter enabled', { cachePath, bungieKey: !!config.bungieApiKey });
    } else {
      logger.warn('D1 deleted-character filter disabled: set D1_CHARACTER_CACHE_PATH or PGCR_WATERMARK_PATH');
    }
  }

  const bungieApiService = new BungieApiService(config.bungieApiKey, config.bungieApiRoot);

  const watermarkService = new WatermarkService(config.watermarkPath);
  await watermarkService.load();
  // A moved watermark can make a previously uncovered id readable from the archive.
  const watermarkTimer = setInterval(() => {
    void watermarkService.reload().then((changed) => {
      if (changed) archiveService.clearInstanceMissCache();
    });
  }, 60_000);
  watermarkTimer.unref?.();

  // Fix-on-view services (optional)
  let fixOnViewService: FixOnViewService | undefined;
  let overrideStore: PgcrOverrideStore | undefined;
  if (config.fixOnViewEnabled) {
    const flagLookup = new FlagLookupService(config.flagLookupRoot, config.flagFilter);
    await flagLookup.initialize();

    overrideStore = new PgcrOverrideStore(config.pgcrOverrideStoreRoot);
    await overrideStore.initialize();

    if (flagLookup.isAvailable() && overrideStore.isAvailable()) {
      // Create rebuild marker if Played With is configured
      const playedWithConfig = loadPlayedWithConfig();
      const summaryDir = (process.env.PLAYED_WITH_SUMMARY_DIR || '').trim();
      const rebuildMarker = summaryDir
        ? new PlayedWithRebuildMarker(overrideStore, new SummaryStore(summaryDir))
        : undefined;

      fixOnViewService = new FixOnViewService(
        flagLookup,
        overrideStore,
        bungieApiService,
        {
          firstViewWaitMs: config.fixOnViewWaitMs,
          asyncFix: false,
        },
        rebuildMarker,
        archiveService
      );
      logger.info('Fix-on-view enabled', {
        flaggedIds: flagLookup.getStats().totalFlaggedIds,
        existingOverrides: overrideStore.getStats().totalOverrides,
        waitMs: config.fixOnViewWaitMs,
        filterMode: config.flagFilter,
        rebuildMarking: !!rebuildMarker,
      });
    } else {
      logger.warn('Fix-on-view enabled but services not available', {
        flagLookupAvailable: flagLookup.isAvailable(),
        overrideStoreAvailable: overrideStore.isAvailable(),
      });
    }
  }

  // DC-facing routes (PgcrLite format for Angular app)
  app.use('/pgcr', createDcPgcrRouter(archiveService, bungieApiService, watermarkService, fixOnViewService));

  // Player activities routes (light format for cold-start optimization)
  app.use('/players', createPlayerActivitiesRouter(archiveService, watermarkService));

  // Archive username → mid search (optional; PLAYED_WITH_NAME_SEARCH_ROOT). Gated full build.
  const usernameSearchRoot = loadUsernameSearchRoot();
  if (usernameSearchRoot) {
    const usernameSearch = new UsernameSearchService(usernameSearchRoot);
    app.use('/players', createUsernameSearchRouter(usernameSearch));
    logger.info('Username search route enabled', {
      ready: usernameSearch.isReady(),
      root: usernameSearchRoot,
    });
  }

  // Played With (optional): legacy 0-10B + compact 10-16B band indexes, routed by instance id.
  const playedWithConfig = loadPlayedWithConfig();
  if (playedWithConfig) {
    // NameResolver: check override store first, then archive, always within the same game.
    const { resolveName: nameResolver, resolveD1Names } = createPlayedWithNameResolvers(archiveService, overrideStore);
    const playedWith = new PlayedWithService(playedWithConfig, nameResolver);
    playedWith.setD1BatchNameResolver(resolveD1Names);
    const summaryDir = (process.env.PLAYED_WITH_SUMMARY_DIR || '').trim();
    // Live current-name refresh for each page's top partners (PLAYED_WITH_NAME_REFRESH_TOP=0 disables).
    const refreshTop = Number(process.env.PLAYED_WITH_NAME_REFRESH_TOP ?? 25);
    const nameCache = (process.env.PLAYED_WITH_NAME_CACHE || '').trim()
      || path.join(summaryDir || playedWithConfig.tempDir || '.', 'partner_names_cache.json');
    const names = refreshTop > 0
      ? new PartnerNameRefresher((mid) => bungieApiService.getCurrentDisplayName(mid), {
          cacheFile: nameCache, top: refreshTop,
          concurrency: Number(process.env.PLAYED_WITH_NAME_REFRESH_CONCURRENCY || 8),
          budgetMs: Number(process.env.PLAYED_WITH_NAME_REFRESH_BUDGET_MS || 4000),
          maxCallsPerMinute: Number(process.env.PLAYED_WITH_NAME_REFRESH_PER_MIN || 120),
        })
      : null;
    // Persist D1 Played With results next to D2 summaries (game-qualified D1-<mid>.json.gz).
    if (summaryDir) {
      d1PlayedWithJobs.setPersistDir(summaryDir);
      // The summary worker has no GAP_INDEX_* settings. It reads the detail roots and their id ranges from here.
      // Written once the ranges are known (instant when cached), so a restart never replaces good ranges with none.
      const detailRoots = [config.gapIndexSortedRoot, config.gapIndexRoot, ...(config.gapIndexExtraRoots || [])];
      if (detailRoots.some(Boolean)) {
        void archiveService.refreshGapRootRanges()
          .then(() => publishD2DetailRoots(summaryDir, detailRoots, archiveService.getGapRootRanges()))
          .catch((error) => logger.warn('Could not record the detail roots for the Played With worker', { error: String(error) }));
      }
    }
    app.use('/played-with', createPlayedWithRouter(archiveService, playedWith, summaryDir ? new SummaryStore(summaryDir) : null, names));
    recoverD1PlayedWithJobs();
    logger.info('Played With enabled', {
      legacy: !!playedWithConfig.legacyRoot,
      compact: !!playedWithConfig.compactRoot,
      splitIid: playedWithConfig.splitIid,
    });
  }

  // Admin/debug routes (lean format)
  const firstsFactsDir = (process.env.FIRSTS_FACTS_DIR || '').trim();
  const firstsSummaryDir = (process.env.FIRSTS_SUMMARY_DIR || '').trim() ||
    (firstsFactsDir ? path.join(firstsFactsDir, 'summaries') : '');
  const firstsStore = firstsFactsDir
    ? new FirstsSummaryStore({
        indexDir: firstsFactsDir,
        summaryDir: firstsSummaryDir,
        archiveService,
        bungieApiKey: config.bungieApiKey || undefined,
        threads: Number(process.env.FIRSTS_DUCKDB_THREADS || 2),
        memoryLimit: process.env.FIRSTS_DUCKDB_MEMORY || '512MB',
        pgcrConcurrency: Number(process.env.FIRSTS_PGCR_CONCURRENCY || 2),
        pgcrDelayMs: Number(process.env.FIRSTS_PGCR_DELAY_MS || 100),
      })
    : null;
  app.use('/firsts', createFirstsRouter(firstsStore));

  app.use('/api/pgcr', createPgcrRouter(archiveService, bungieApiService, watermarkService));

  app.get('/health', (req: Request, res: Response) => {
    const dataRoot = config.compactIndexRoot || config.gapIndexRoot || config.leanActivitiesPath;
    const limiter = getPgcrLimiterStats();
    const watermarkLoaded = watermarkService.getWatermark() !== null;
    // Sustained limiter saturation must fail health so the existing watchdog restarts the process.
    // Do not call /api/pgcr/watermark here — that route is heavy and would compete for slots.
    const busy = !limiter.healthy;
    const status = busy ? 'busy' : 'ok';
    const body = {
      status,
      timestamp: new Date().toISOString(),
      archive_available: archiveService.isAvailable(),
      watermark_loaded: watermarkLoaded,
      gap_lean_enabled: archiveService.isGapLeanEnabled(),
      gap_index_configured: !!archiveService.getGapIndexRoot(),
      data_root_readable: dataRoot ? fsExists(dataRoot) : false,
      free_gib: freeGiB(dataRoot),
      started_at: serverStartedAt(),
      version: '1.0.0',
      port: config.port,
      inflight: limiter.inflight,
      queued: limiter.queued,
      oldest_age_ms: limiter.oldest_age_ms,
      max_inflight: limiter.max_inflight,
      max_queue: limiter.max_queue,
      busy_503_count: limiter.busy_503_count,
      saturated_for_ms: limiter.saturated_for_ms,
      ...readMemoryHealth(),
    };
    if (busy) {
      res.status(503).json(body);
      return;
    }
    res.json(body);
  });

  installUsageAdminRoute(app);

  app.get('/', (req: Request, res: Response) => {
    res.json({
      name: 'Destiny Chronicle PGCR API',
      version: '1.0.0',
      endpoints: {
        health: 'GET /health',
        dc_instance: 'GET /pgcr/:instanceId?game=D2&format=lite',
        dc_batch: 'POST /pgcr/batch',
        player_activities: 'GET /players/:membershipId/activities?game=D2&from=2021-01-01&to=2021-12-31&limit=1000',
        player_activities_batch: 'POST /players/activities/batch',
        admin_watermark: 'GET /api/pgcr/watermark',
        admin_activities: 'GET /api/pgcr/activities?membershipId=<membershipId>',
        admin_instance: 'GET /api/pgcr/:instanceId',
      },
    });
  });

  app.use((req: Request, res: Response) => {
    res.status(404).json({
      error: 'Not found',
      path: req.path,
    });
  });

  app.listen(config.port, () => {
    logger.info(`Server listening on port ${config.port}`);
    startMaintenance({
      port: config.port,
      gapRoot: config.gapIndexRoot,
      compactRoot: config.compactIndexRoot,
      watermarkPath: config.watermarkPath,
      expectComplete: parseInt(process.env.HEALTH_EXPECT_COMPLETE || '256', 10),
      minFreeGiB: parseInt(process.env.HEALTH_MIN_FREE_GIB || '50', 10),
      sampleMid: process.env.HEALTH_SAMPLE_MID || '',
      sampleGame: process.env.HEALTH_SAMPLE_GAME || 'D2',
      logDir: process.env.USAGE_LOG_DIR || '',
      outDir: process.env.USAGE_OUT_DIR || '',
      retentionDays: parseInt(process.env.USAGE_RETAIN_DAYS || '180', 10),
      checkHourEt: parseInt(process.env.HEALTH_CHECK_HOUR_ET || '4', 10),
      freeGiB,
      selfToken: SELF_CHECK_TOKEN,
    });
    logger.info('DC-facing endpoints (PgcrLite format):');
    logger.info(`  GET  http://localhost:${config.port}/pgcr/:instanceId?game=D2&format=lite`);
    logger.info(`  POST http://localhost:${config.port}/pgcr/batch`);
    logger.info('Player activities endpoints (light format):');
    logger.info(`  GET  http://localhost:${config.port}/players/:membershipId/activities`);
    logger.info(`  POST http://localhost:${config.port}/players/activities/batch`);
    logger.info('Admin/debug endpoints (lean format):');
    logger.info(`  GET  http://localhost:${config.port}/api/pgcr/watermark`);
    logger.info(`  GET  http://localhost:${config.port}/api/pgcr/activities?membershipId=<id>`);
    logger.info(`  GET  http://localhost:${config.port}/api/pgcr/:instanceId`);
  });
}

startServer().catch((error) => {
  logger.error('Failed to start server', { error });
  process.exit(1);
});
