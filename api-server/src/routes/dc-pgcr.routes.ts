import { ArchiveBatchQueueTimeout } from '../services/archive.service';
import { Router, Request, Response } from 'express';
import { ArchiveService } from '../services/archive.service';
import { BungieApiError, BungieApiService, Game, parseGame, resolvePgcrPeriod, unwrapPgcrBody } from '../services/bungie-api.service';
import { WatermarkService } from '../services/watermark.service';
import { PgcrLite, leanToPgcrLite } from '../types/pgcr-lite.types';
import { logger } from '../utils/logger';
import { FixOnViewService } from '../services/fix-on-view.service';

/**
 * Helper to extract string from query parameter
 */
function getStringParam(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value) && value.length > 0 && typeof value[0] === 'string') {
    return value[0];
  }
  return '';
}

/**
 * Prune full Bungie PGCR (D1 or D2 envelope) to PgcrLite format.
 * - D1 reports live under Response.data; D2 under Response.
 * - `period` is read from the report body (Bungie puts it next to activityDetails, not inside it).
 *   Missing period stays null; it is never replaced with the current time.
 * - Rejects a body whose instanceId differs from the one requested.
 */
export function pruneBungiePgcr(bungiePgcr: any, game: Game, requestedInstanceId: string): PgcrLite | null {
  try {
    const body = unwrapPgcrBody(bungiePgcr, game);
    const activityDetails = body?.activityDetails;
    const entries = body?.entries || [];

    if (!activityDetails) {
      return null;
    }

    const bodyInstanceId = activityDetails.instanceId != null ? String(activityDetails.instanceId) : requestedInstanceId;
    if (bodyInstanceId !== requestedInstanceId) {
      logger.warn('Bungie PGCR instanceId mismatch', { requestedInstanceId, bodyInstanceId, game });
      return null;
    }

    const period = resolvePgcrPeriod(body);
    if (!period) {
      logger.warn('Bungie PGCR has no period; returning null period', { instanceId: requestedInstanceId, game });
    }

    return {
      game,
      _source: 'live',
      activityDetails: {
        period,
        instanceId: bodyInstanceId,
        referenceId: activityDetails.referenceId ?? 0,
        directorActivityHash: activityDetails.directorActivityHash ?? 0,
        mode: activityDetails.mode ?? activityDetails.modes?.[0] ?? 0,
        isPrivate: activityDetails.isPrivate || false,
      },
      entries: entries.map((entry: any) => ({
        player: {
          destinyUserInfo: {
            membershipId: String(entry.player?.destinyUserInfo?.membershipId ?? ''),
            membershipType: entry.player?.destinyUserInfo?.membershipType || 0,
            displayName: entry.player?.destinyUserInfo?.displayName || '',
          },
        },
        characterId: String(entry.characterId ?? ''),
        values: {
          deaths: { basic: { value: entry.values?.deaths?.basic?.value || 0 } },
          kills: { basic: { value: entry.values?.kills?.basic?.value || 0 } },
          assists: { basic: { value: entry.values?.assists?.basic?.value || 0 } },
          completed: { basic: { value: entry.values?.completed?.basic?.value || 0 } },
          activityDurationSeconds: {
            basic: { value: entry.values?.activityDurationSeconds?.basic?.value || 0 },
          },
          standing: { basic: { value: entry.values?.standing?.basic?.value || 0 } },
        },
      })),
    };
  } catch (error) {
    logger.error('Failed to prune Bungie PGCR', { error });
    return null;
  }
}

export type ResolvePgcrOptions = {
  /** When true, skip Bungie and return null on archive miss (fast 404 for site-side fallback). */
  archiveOnly?: boolean;
  /** Set when the archive lookup ended unproven (timeout, read error, partial roster). */
  outcome?: { unproven: boolean };
};

/** Largest archive-only batch the site may send in one request. */
export const PGCR_ARCHIVE_BATCH_MAX = 50;

export type ArchiveBatchResult = {
  game: Game;
  archiveOnly: true;
  found: Record<string, PgcrLite>;
  missing: string[];
  timedOut: string[];
  /** Requested ids that are not numeric instance ids. */
  invalid: string[];
};

/** Total time an archive-only batch may spend before unfinished ids are reported timed out. */
export const PGCR_ARCHIVE_BATCH_DEADLINE_MS = 5000;

/**
 * Resolve one PGCR for a specific game: override (if flagged) → archive → Bungie live.
 * The coverage watermark is a D2 instance-ID watermark, so it only gates D2 archive lookups.
 *
 * Fix-on-view logic (when enabled and PGCR is flagged):
 * 1. Check override store first -> serve if exists
 * 2. Try archive (dump copy / fireteam indexes)
 * 3. If archive found, trigger async Bungie fetch to fix -> serve dump copy
 * 4. If archive not found, fetch from Bungie immediately (unless archiveOnly)
 */
export async function resolvePgcr(
  instanceId: string,
  game: Game,
  archiveService: ArchiveService,
  bungieApiService: BungieApiService,
  watermarkService: WatermarkService,
  fixOnViewService?: FixOnViewService,
  options?: ResolvePgcrOptions
): Promise<PgcrLite | null> {
  // Step 1: Check override store if fix-on-view is enabled
  if (fixOnViewService?.isAvailable()) {
    const corrected = await fixOnViewService.getCorrectedPgcr(instanceId, game);
    if (corrected) {
      return pruneBungiePgcr(corrected, game, instanceId);
    }
  }

  // Step 2: Try archive (filtered by game)
  const tryArchive = archiveService.isAvailable() && (game !== 'D2' || watermarkService.isCovered(instanceId));
  if (!tryArchive && options?.archiveOnly && options.outcome) {
    // Archive-only caller: the archive was never read (unavailable, or a D2 id past the
    // watermark), so absence is not proven.
    options.outcome.unproven = true;
  }
  if (tryArchive) {
    try {
      if (typeof archiveService.getActivitiesByInstanceIdWithStatus === 'function') {
        const outcome = await archiveService.getActivitiesByInstanceIdWithStatus(instanceId, game);
        if (outcome.rows.length > 0) {
          return leanToPgcrLite(outcome.rows);
        }
        if (outcome.unproven && options?.outcome) options.outcome.unproven = true;
      } else {
        const activities = await archiveService.getActivitiesByInstanceId(instanceId, game);
        if (activities.length > 0) {
          return leanToPgcrLite(activities);
        }
      }
    } catch (archiveError) {
      logger.warn('Archive read failed, will try live fallback', { instanceId, game, error: archiveError });
      if (options?.outcome) options.outcome.unproven = true;
    }
  }

  if (options?.archiveOnly) {
    return null;
  }

  // Step 3: Fetch from Bungie live
  const bungiePgcr = await bungieApiService.getBungiePgcr(instanceId, game);
  return bungiePgcr ? pruneBungiePgcr(bungiePgcr, game, instanceId) : null;
}

/**
 * Create DC-facing PGCR router (returns PgcrLite format).
 * Mounted at /pgcr for Destiny Chronicle Angular app compatibility.
 */
export function createDcPgcrRouter(
  archiveService: ArchiveService,
  bungieApiService: BungieApiService,
  watermarkService: WatermarkService,
  fixOnViewService?: FixOnViewService
): Router {
  const router = Router();

  /**
   * GET /pgcr/batch/archive-status — feature detection for archive-only batches.
   * Old releases answer 400 here (the id is not numeric), so the site keeps its old path.
   */
  router.get('/batch/archive-status', (_req: Request, res: Response) => {
    res.json({ archiveOnlyBatch: true, maxBatch: PGCR_ARCHIVE_BATCH_MAX });
  });

  /**
   * GET /pgcr/:instanceId?game=D2&format=lite
   *
   * DC-compatible endpoint returning PgcrLite format.
   * Loads ALL entries for the instance from archive.
   */
  router.get('/:instanceId', async (req: Request, res: Response) => {
    const instanceId = String(req.params.instanceId || '');
    const rawGame = getStringParam(req.query.game);
    let game: ReturnType<typeof parseGame> = null;
    try {
      const format = getStringParam(req.query.format) || 'lite';

      if (!instanceId || !/^\d+$/.test(instanceId)) {
        return res.status(400).json({
          error: 'Invalid instance ID',
        });
      }
      // Require game=D1|D2 — never default to D2 (D1/D2 instance IDs overlap).
      if (!rawGame) {
        return res.status(400).json({ error: 'Missing game (expected game=D1 or game=D2)' });
      }
      game = parseGame(rawGame);
      if (!game) {
        return res.status(400).json({ error: 'Invalid game (expected D1 or D2)' });
      }

      const archiveOnly =
        getStringParam(req.query.source) === 'archive' ||
        getStringParam(req.query.archiveOnly) === '1' ||
        getStringParam(req.query.archiveOnly) === 'true';
      logger.info('GET /pgcr/:instanceId', { instanceId, game, format, archiveOnly });

      const outcome = { unproven: false };
      const pgcrLite = await resolvePgcr(
        instanceId,
        game,
        archiveService,
        bungieApiService,
        watermarkService,
        fixOnViewService,
        { archiveOnly, outcome }
      );

      if (!pgcrLite) {
        // Archive-only callers get 503, not 404, when the lookup could not prove absence,
        // so the site can retry instead of treating a timeout as a miss.
        if (archiveOnly && outcome.unproven) {
          res.setHeader('Retry-After', '1');
          return res.status(503).json({
            error: 'Archive lookup timed out',
            instanceId,
            game,
            timedOut: true,
          });
        }
        return res.status(404).json({
          error: 'Activity not found',
          instanceId,
          game,
        });
      }

      res.json(pgcrLite);
    } catch (error) {
      if (error instanceof BungieApiError) {
        return res.status(502).json({
          error: 'Upstream Bungie API error',
          instanceId,
          game: game ?? undefined,
          errorCode: error.errorCode,
          errorStatus: error.errorStatus,
        });
      }
      logger.error('Error in GET /pgcr/:instanceId', { error });
      res.status(500).json({
        error: 'Internal server error',
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });

  /**
   * POST /pgcr/batch
   *
   * DC-compatible batch endpoint.
   * Body: { instanceIds: string[], game: 'D1' | 'D2' }
   * Returns: { [instanceId]: PgcrLite }
   */
  router.post('/batch', async (req: Request, res: Response) => {
    try {
      const { instanceIds } = req.body;
      if (!Array.isArray(instanceIds) || instanceIds.length === 0) {
        return res.status(400).json({
          error: 'instanceIds array is required',
        });
      }
      if (req.body?.game == null || req.body?.game === '') {
        return res.status(400).json({ error: 'Missing game (expected D1 or D2)' });
      }
      const game = parseGame(req.body.game);
      if (!game) {
        return res.status(400).json({ error: 'Invalid game (expected D1 or D2)' });
      }

      const archiveOnly =
        req.body?.archiveOnly === true ||
        req.body?.archiveOnly === 'true' ||
        getStringParam(req.query.source) === 'archive' ||
        getStringParam(req.query.archiveOnly) === '1' ||
        getStringParam(req.query.archiveOnly) === 'true';
      if (archiveOnly) {
        if (instanceIds.length > PGCR_ARCHIVE_BATCH_MAX) {
          return res.status(400).json({ error: `Maximum ${PGCR_ARCHIVE_BATCH_MAX} instance IDs per archive batch` });
        }
        if (!archiveService.isAvailable()) {
          res.setHeader('Retry-After', '1');
          return res.status(503).json({ error: 'Archive unavailable', game, archiveOnly: true, timedOut: true });
        }
        const out: ArchiveBatchResult = { game, archiveOnly: true, found: {}, missing: [], timedOut: [], invalid: [] };
        const ids: string[] = [];
        const seen = new Set<string>();
        for (const rawId of instanceIds) {
          const instanceId = String(rawId);
          if (!/^\d+$/.test(instanceId)) {
            if (!out.invalid.includes(instanceId)) out.invalid.push(instanceId);
            continue;
          }
          if (seen.has(instanceId)) continue;
          seen.add(instanceId);
          ids.push(instanceId);
        }

        // Fix-on-view corrections first (same as a single lookup), then one set-based archive read.
        const toRead: string[] = [];
        for (const instanceId of ids) {
          if (fixOnViewService?.isAvailable()) {
            try {
              const corrected = await fixOnViewService.getCorrectedPgcr(instanceId, game);
              if (corrected) {
                const fixed = pruneBungiePgcr(corrected, game, instanceId);
                if (fixed) {
                  out.found[instanceId] = fixed;
                  continue;
                }
              }
            } catch {
              /* fall through to the archive */
            }
          }
          if (game === 'D2' && !watermarkService.isCovered(instanceId)) {
            // Past the archive watermark: the archive cannot prove absence.
            out.timedOut.push(instanceId);
            continue;
          }
          toRead.push(instanceId);
        }

        if (toRead.length) {
          const started = Date.now();
          try {
            if (typeof archiveService.getActivitiesByInstanceIdsWithStatus === 'function') {
              const outcomes = await archiveService.getActivitiesByInstanceIdsWithStatus(
                toRead,
                game,
                PGCR_ARCHIVE_BATCH_DEADLINE_MS
              );
              for (const instanceId of toRead) {
                const outcome = outcomes.get(instanceId);
                if (outcome && outcome.rows.length > 0 && !outcome.unproven) {
                  const lite = leanToPgcrLite(outcome.rows);
                  if (lite) out.found[instanceId] = lite;
                  else out.timedOut.push(instanceId);
                  continue;
                } else if (!outcome || outcome.unproven) {
                  out.timedOut.push(instanceId);
                } else {
                  out.missing.push(instanceId);
                }
              }
            } else {
              for (const instanceId of toRead) {
                if (Date.now() - started > PGCR_ARCHIVE_BATCH_DEADLINE_MS) {
                  out.timedOut.push(instanceId);
                  continue;
                }
                const outcome = { unproven: false };
                const pgcrLite = await resolvePgcr(
                  instanceId, game, archiveService, bungieApiService, watermarkService, fixOnViewService,
                  { archiveOnly: true, outcome }
                );
                if (pgcrLite) out.found[instanceId] = pgcrLite;
                else if (outcome.unproven) out.timedOut.push(instanceId);
                else out.missing.push(instanceId);
              }
            }
          } catch (error) {
            if (error instanceof ArchiveBatchQueueTimeout) {
              // Waited past the queue-wait cap for a batch connection: unproven, ask the client to retry.
              for (const instanceId of toRead) {
                if (!out.timedOut.includes(instanceId)) out.timedOut.push(instanceId);
              }
              res.setHeader('Retry-After', '1');
              return res.status(503).json({ ...out, error: 'Archive batch queue busy', timedOut: out.timedOut, queueTimedOut: true });
            }
            logger.warn('Archive batch lookup failed', { game, error });
            for (const instanceId of toRead) {
              if (!out.found[instanceId] && !out.missing.includes(instanceId) && !out.timedOut.includes(instanceId)) {
                out.timedOut.push(instanceId);
              }
            }
          }
          logger.info('POST /pgcr/batch archive-only timing', { game, ids: toRead.length, ms: Date.now() - started });
        }
        if (out.timedOut.length) res.setHeader('Retry-After', '1');
        logger.info('POST /pgcr/batch archive-only', {
          game,
          requested: seen.size,
          found: Object.keys(out.found).length,
          missing: out.missing.length,
          timedOut: out.timedOut.length,
          invalid: out.invalid.length,
        });
        return res.json(out);
      }

      logger.info('POST /pgcr/batch', { count: instanceIds.length, game });

      const result: Record<string, PgcrLite> = {};

      for (const rawId of instanceIds) {
        const instanceId = String(rawId);
        if (!/^\d+$/.test(instanceId)) {
          continue;
        }
        try {
          const pgcrLite = await resolvePgcr(instanceId, game, archiveService, bungieApiService, watermarkService, fixOnViewService);
          if (pgcrLite) {
            result[instanceId] = pgcrLite;
          }
        } catch (error) {
          logger.warn('Failed to fetch PGCR in batch', { instanceId, game, error });
        }
      }

      res.json(result);
    } catch (error) {
      logger.error('Error in POST /pgcr/batch', { error });
      res.status(500).json({
        error: 'Internal server error',
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });

  return router;
}
