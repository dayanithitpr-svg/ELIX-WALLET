import { Router } from 'express';
import { z } from 'zod';
import type { AppConfig } from '../config/env.js';
import type { MarketService } from '../services/marketService.js';
import {
  requireJwtAuth,
  validateBody,
  type AuthenticatedRequest,
} from '../middleware/security.js';

const priceAlertSchema = z
  .object({
    coinId: z.string().trim().min(1).max(80),
    symbol: z.string().trim().min(1).max(20),
    targetPriceUsd: z.number().finite().positive().max(100_000_000),
    condition: z.enum(['above', 'below']),
  })
  .strict();

const uuidParamSchema = z.string().uuid();

export function createMarketRouter(config: AppConfig, marketService: MarketService) {
  const router = Router();
  const authGuard = requireJwtAuth(config);

  router.get('/coins', async (req, res) => {
    const page = Math.max(1, Number(req.query.page ?? 1));
    const perPage = Math.min(100, Math.max(1, Number(req.query.perPage ?? 50)));
    const result = await marketService.getTopMarkets(page, perPage);
    res.json(result);
  });

  router.get('/trending', async (_req, res) => {
    const result = await marketService.getTrending();
    res.json(result);
  });

  router.get('/search', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (!q) {
      res.json({ status: 'ok', provider: 'CoinGecko', lastUpdated: new Date().toISOString(), data: [] });
      return;
    }
    const result = await marketService.searchCoins(q);
    res.json(result);
  });

  router.get('/prices', async (req, res) => {
    const idsParam = typeof req.query.ids === 'string' ? req.query.ids : '';
    const ids = idsParam.split(',').map((s) => s.trim()).filter(Boolean);
    const result = await marketService.getSimplePrices(ids);
    res.json(result);
  });

  router.get('/coins/:coinId', async (req, res) => {
    const days = Math.min(365, Math.max(1, Number(req.query.days ?? 7)));
    const result = await marketService.getCoinDetails(req.params.coinId, days);
    res.json(result);
  });

  router.get('/alerts', authGuard, async (req: AuthenticatedRequest, res) => {
    try {
      const alerts = await marketService.listPriceAlerts(req.authUser!.userId);
      res.json({ alerts });
    } catch {
      res.status(503).json({
        error: 'PERSISTENCE_UNAVAILABLE',
        message: 'Unable to load price alerts.',
      });
    }
  });

  router.post(
    '/alerts',
    authGuard,
    validateBody(priceAlertSchema),
    async (req: AuthenticatedRequest, res) => {
      try {
        const rule = await marketService.createPriceAlert(req.authUser!.userId, req.body);
        res.status(201).json({ alert: rule });
      } catch {
        res.status(503).json({
          error: 'PERSISTENCE_UNAVAILABLE',
          message: 'Unable to create price alert.',
        });
      }
    }
  );

  router.delete('/alerts/:id', authGuard, async (req: AuthenticatedRequest, res) => {
    const parsedId = uuidParamSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json({ error: 'INVALID_ALERT_ID', message: 'Invalid alert identifier.' });
      return;
    }

    try {
      const outcome = await marketService.deletePriceAlert(req.authUser!.userId, parsedId.data);
      if (outcome === 'forbidden') {
        res.status(403).json({
          error: 'FORBIDDEN',
          message: 'You do not have permission to delete this alert.',
        });
        return;
      }
      if (outcome === 'not_found') {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Price alert not found.' });
        return;
      }
      res.json({ removed: true });
    } catch {
      res.status(503).json({
        error: 'PERSISTENCE_UNAVAILABLE',
        message: 'Unable to delete price alert.',
      });
    }
  });

  return router;
}
