/**
 * HTTP routes for server-precomputed Guardian Firsts.
 *
 * GET /firsts/:game/:membershipType/:membershipId
 * - 200: { status: 'ready', summary, stale, refreshing }
 * - 202: { status: 'building', key, game, membershipType, membershipId, retryAfterMs, progress }
 * - 400: invalid game / membershipType / membershipId
 * - 503: Firsts store not configured
 */
import { Router, Request, Response } from 'express';
import { FirstsSummaryStore } from '../services/firsts-summary.store';
import type { FirstsGame } from '../services/firsts-rules';
import { logger } from '../utils/logger';

function parseGameParam(raw: unknown): FirstsGame | null {
  const s = String(raw ?? '').trim().toUpperCase();
  if (s === 'D1' || s === 'D2') return s;
  return null;
}

export function createFirstsRouter(store: FirstsSummaryStore | null): Router {
  const router = Router();

  router.get('/:game/:membershipType/:membershipId', async (req: Request, res: Response) => {
    if (!store) {
      res.status(503).json({ error: 'Firsts index is not configured on this server' });
      return;
    }

    const game = parseGameParam(req.params.game);
    if (!game) {
      res.status(400).json({ error: 'Invalid game (expected D1 or D2)' });
      return;
    }

    const membershipType = Number(req.params.membershipType);
    if (!Number.isInteger(membershipType) || membershipType <= 0) {
      res.status(400).json({ error: 'Invalid membershipType' });
      return;
    }

    const membershipId = String(req.params.membershipId || '').trim();
    if (!/^\d{1,20}$/.test(membershipId)) {
      res.status(400).json({ error: 'Invalid membershipId' });
      return;
    }

    try {
      const result = await store.lookup({ game, membershipType, membershipId });
      if (result.status === 'ready') {
        res.status(200).json(result);
      } else if (result.status === 'failed') {
        res.status(503).json(result);
      } else {
        res.status(202).json(result);
      }
    } catch (err: any) {
      logger.error('[Firsts] Endpoint error', {
        game,
        membershipType,
        error: String(err?.message || err),
      });
      res.status(500).json({ error: 'Failed to compute Guardian Firsts' });
    }
  });

  return router;
}
