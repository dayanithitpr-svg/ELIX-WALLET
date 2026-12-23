import { Router } from 'express';
import type { HealthService } from '../services/healthService.js';
import { asyncHandler } from '../utils/asyncHandler.js';

export function createHealthRouter(healthService: HealthService) {
  const router = Router();

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const force = req.query.force === 'true' || req.query.refresh === 'true';
      const report = await healthService.getFullHealthReport(force);
      res.json(report);
    })
  );

  router.get('/live', (_req, res) => {
    res.json({
      appName: 'ELIX WALLET',
      shortName: 'ELIX',
      status: 'ok',
      ts: new Date().toISOString(),
    });
  });

  router.get(
    '/ready',
    asyncHandler(async (_req, res) => {
      const report = await healthService.getReadinessReport();
      res.status(report.ready ? 200 : 503).json(report);
    })
  );

  return router;
}
