import { Router } from 'express';
import { z } from 'zod';
import type { PortfolioService } from '../services/portfolioService.js';
import { validateBody } from '../middleware/security.js';

const portfolioQuerySchema = z.object({
  evmAddress: z.string().optional(),
  bitcoinAddress: z.string().optional(),
  solanaAddress: z.string().optional(),
  bitcoinTestnetAddress: z.string().optional(),
  includeTestnets: z.boolean().optional(),
});

export function createPortfolioRouter(portfolioService: PortfolioService) {
  const router = Router();

  router.post('/summary', validateBody(portfolioQuerySchema), async (req, res) => {
    const summary = await portfolioService.getPortfolio(req.body);
    res.json(summary);
  });

  return router;
}
