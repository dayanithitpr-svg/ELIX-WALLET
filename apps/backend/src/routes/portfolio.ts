import { Router } from 'express';
import { z } from 'zod';
import { SUPPORTED_NETWORKS, type NetworkId } from '@wallet/shared';
import type { PortfolioService } from '../services/portfolioService.js';
import { validateBody } from '../middleware/security.js';
import { asyncHandler } from '../utils/asyncHandler.js';

const networkIdEnum = z.enum(
  Object.keys(SUPPORTED_NETWORKS) as [NetworkId, ...NetworkId[]]
);

const customTokenSchema = z.object({
  networkId: networkIdEnum,
  contractAddress: z.string().min(10),
  symbol: z.string().min(1).max(24),
  name: z.string().min(1).max(64),
  decimals: z.number().int().min(0).max(36),
  logoUri: z.string().optional(),
  coingeckoId: z.string().optional(),
  verified: z.boolean().default(false),
  source: z.enum(['trusted_list', 'onchain_rpc']).default('onchain_rpc'),
});

const portfolioQuerySchema = z.object({
  evmAddress: z.string().optional(),
  bitcoinAddress: z.string().optional(),
  solanaAddress: z.string().optional(),
  bitcoinTestnetAddress: z.string().optional(),
  includeTestnets: z.boolean().optional(),
  customTokens: z.array(customTokenSchema).max(50).optional(),
});

export function createPortfolioRouter(portfolioService: PortfolioService) {
  const router = Router();

  router.post(
    '/summary',
    validateBody(portfolioQuerySchema),
    asyncHandler(async (req, res) => {
      const summary = await portfolioService.getPortfolio(req.body);
      res.json(summary);
    })
  );

  return router;
}
