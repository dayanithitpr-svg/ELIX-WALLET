import { Router } from 'express';
import { z } from 'zod';
import {
  isValidTimeframe,
  SUPPORTED_NETWORKS,
  type MarketVenueType,
  type NetworkId,
} from '@wallet/shared';
import type { AppConfig } from '../config/env.js';
import type { MarketService } from '../services/marketService.js';
import {
  requireJwtAuth,
  validateBody,
  type AuthenticatedRequest,
} from '../middleware/security.js';
import { asyncHandler } from '../utils/asyncHandler.js';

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

  router.get(
    '/coins',
    asyncHandler(async (req, res) => {
      const page = Math.max(1, Number(req.query.page ?? 1));
      const perPage = Math.min(100, Math.max(1, Number(req.query.perPage ?? 50)));
      const result = await marketService.getTopMarkets(page, perPage);
      res.json(result);
    })
  );

  router.get(
    '/trending',
    asyncHandler(async (_req, res) => {
      const result = await marketService.getTrending();
      res.json(result);
    })
  );

  router.get(
    '/search',
    asyncHandler(async (req, res) => {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      if (!q) {
        res.json({ status: 'ok', provider: 'CoinGecko', lastUpdated: new Date().toISOString(), data: [] });
        return;
      }
      const result = await marketService.searchCoins(q);
      res.json(result);
    })
  );

  router.get(
    '/pairs',
    asyncHandler(async (req, res) => {
      const venueRaw = typeof req.query.venue === 'string' ? req.query.venue : undefined;
      const venueType: MarketVenueType | undefined =
        venueRaw === 'cex' || venueRaw === 'dex' ? venueRaw : undefined;
      const netRaw = typeof req.query.networkId === 'string' ? req.query.networkId : undefined;
      const networkId =
        netRaw && netRaw in SUPPORTED_NETWORKS ? (netRaw as NetworkId) : undefined;
      const query = typeof req.query.q === 'string' ? req.query.q : undefined;
      const pairs = await marketService.getSupportedPairs({ venueType, networkId, query });
      res.json({ status: 'ok', pairs });
    })
  );

  router.get(
    '/candles',
    asyncHandler(async (req, res) => {
      const pairId = typeof req.query.pairId === 'string' ? req.query.pairId.trim() : '';
      const tfRaw = typeof req.query.timeframe === 'string' ? req.query.timeframe.trim() : '15m';
      if (!pairId) {
        res.status(400).json({ error: 'INVALID_PAIR', message: 'pairId query parameter is required.' });
        return;
      }
      if (!isValidTimeframe(tfRaw)) {
        res.status(400).json({
          error: 'INVALID_TIMEFRAME',
          message: 'Unsupported timeframe. Allowed values: 1m, 5m, 15m, 1h, 4h, 1d, 1w.',
        });
        return;
      }
      const limit = Math.min(500, Math.max(20, Number(req.query.limit ?? 200) || 200));
      const result = await marketService.getCandles({ pairId, timeframe: tfRaw, limit });
      res.json(result);
    })
  );

  router.get(
    '/prices',
    asyncHandler(async (req, res) => {
      const idsParam = typeof req.query.ids === 'string' ? req.query.ids : '';
      const ids = idsParam.split(',').map((s) => s.trim()).filter(Boolean);
      const result = await marketService.getSimplePrices(ids);
      res.json(result);
    })
  );

  router.get(
    '/coins/:coinId',
    asyncHandler(async (req, res) => {
      const days = Math.min(365, Math.max(1, Number(req.query.days ?? 7)));
      const result = await marketService.getCoinDetails(req.params.coinId, days);
      res.json(result);
    })
  );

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
