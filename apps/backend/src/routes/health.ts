import { Router } from 'express';
import type { HealthService } from '../services/healthService.js';

export function createHealthRouter(healthService: HealthService) {
  const router = Router();

  router.get('/', async (_req, res) => {
    const report = await healthService.getFullHealthReport();
    res.json(report);
  });

  router.get('/live', (_req, res) => {
    res.json({
      appName: 'ELIX WALLET',
      shortName: 'ELIX',
      status: 'ok',
      ts: new Date().toISOString(),
    });
  });

  return router;
}
