import { Router } from 'express';
import { z } from 'zod';
import { SUPPORTED_NETWORKS, type NetworkId } from '@wallet/shared';
import type { BlockchainAdapterRegistry } from '@wallet/adapters';
import type { AppConfig } from '../config/env.js';
import type { RevenueService } from '../services/revenueService.js';
import {
  requireAdminAuth,
  validateBody,
  type AuthenticatedRequest,
} from '../middleware/security.js';
import { asyncHandler } from '../utils/asyncHandler.js';

const networkIdEnum = z.enum(
  Object.keys(SUPPORTED_NETWORKS) as [NetworkId, ...NetworkId[]]
);

const feePreviewSchema = z.object({
  networkId: networkIdEnum,
  operationType: z.enum(['send', 'swap', 'bridge', 'fiat']),
  amountBaseUnits: z.string().regex(/^\d+$/),
  assetDecimals: z.number().int().min(0).max(36),
  assetSymbol: z.string().trim().min(1).max(24),
  senderAddress: z.string().optional(),
  recipientAddress: z.string().optional(),
});

export function createFeePreviewRouter(revenueService: RevenueService) {
  const router = Router();

  router.post(
    '/fees/preview',
    validateBody(feePreviewSchema),
    (req, res) => {
      const body = req.body as z.infer<typeof feePreviewSchema>;
      const preview = revenueService.previewFee(body);
      res.json({ status: 'ok', preview });
    }
  );

  return router;
}

export function createAdminRevenueRouter(
  config: AppConfig,
  revenueService: RevenueService,
  registry: BlockchainAdapterRegistry
) {
  const router = Router();

  router.get(
    '/summary',
    requireAdminAuth(config),
    asyncHandler(async (_req: AuthenticatedRequest, res) => {
      const summary = await revenueService.getAdminRevenueSummary();
      res.json(summary);
    })
  );

  router.get(
    '/treasury',
    requireAdminAuth(config),
    (_req: AuthenticatedRequest, res) => {
      res.json({
        feeCollectionEnabled: revenueService.getFeeCollectionEnabled(),
        policies: revenueService.getPolicies(),
        treasuries: revenueService.getTreasuryConfigs(),
      });
    }
  );

  router.post(
    '/reconcile',
    requireAdminAuth(config),
    asyncHandler(async (_req: AuthenticatedRequest, res) => {
      const result = await revenueService.reconcilePendingLedger(registry);
      res.json({ status: 'ok', ...result });
    })
  );

  return router;
}
