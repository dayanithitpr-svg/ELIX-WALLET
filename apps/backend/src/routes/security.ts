import { Router } from 'express';
import { z } from 'zod';
import { SUPPORTED_NETWORKS, type NetworkId } from '@wallet/shared';
import type { BlockchainAdapterRegistry } from '@wallet/adapters';
import type { AppConfig } from '../config/env.js';
import type { AuditService } from '../services/auditService.js';
import {
  requireJwtAuth,
  validateBody,
  type AuthenticatedRequest,
} from '../middleware/security.js';

const simulateEvmSchema = z.object({
  networkId: z.enum(Object.keys(SUPPORTED_NETWORKS) as [NetworkId, ...NetworkId[]]),
  from: z.string().startsWith('0x'),
  to: z.string().startsWith('0x'),
  valueWei: z.string().regex(/^\d+$/).default('0'),
  data: z.string().startsWith('0x').optional(),
  expectedChainId: z.number().int().positive(),
});

const addressCheckSchema = z.object({
  networkId: z.enum(Object.keys(SUPPORTED_NETWORKS) as [NetworkId, ...NetworkId[]]),
  address: z.string().min(4),
});

const SUSPICIOUS_ADDRESSES = new Set([
  '0x0000000000000000000000000000000000000000',
  '0x000000000000000000000000000000000000dead',
]);

export function createSecurityRouter(
  config: AppConfig,
  registry: BlockchainAdapterRegistry,
  audit: AuditService
) {
  const router = Router();

  router.get(
    '/audit-logs',
    requireJwtAuth(config),
    async (req: AuthenticatedRequest, res) => {
      const authUser = req.authUser!;
      const requestedUserId =
        typeof req.query.userId === 'string' && req.query.userId.trim()
          ? req.query.userId.trim()
          : undefined;

      // Prevent IDOR: regular users cannot request another user's audit logs
      if (
        authUser.role !== 'admin' &&
        requestedUserId &&
        requestedUserId !== authUser.userId
      ) {
        res.status(403).json({
          error: 'FORBIDDEN',
          message: 'Access denied to another user audit records.',
        });
        return;
      }

      const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 50)));
      try {
        const logs = await audit.listForSubject({
          requesterUserId: authUser.userId,
          requesterRole: authUser.role,
          filterUserId: authUser.role === 'admin' ? requestedUserId : authUser.userId,
          limit,
        });
        res.json({ logs });
      } catch {
        res.status(503).json({
          error: 'PERSISTENCE_UNAVAILABLE',
          message: 'Unable to retrieve audit logs.',
        });
      }
    }
  );

  router.post('/simulate/evm', validateBody(simulateEvmSchema), async (req, res) => {
    try {
      const body = req.body as z.infer<typeof simulateEvmSchema>;
      const evm = registry.getEvm(body.networkId);
      const result = await evm.simulateAndAssessRisk({
        from: body.from as `0x${string}`,
        to: body.to as `0x${string}`,
        valueWei: body.valueWei,
        data: (body.data ?? '0x') as `0x${string}`,
        expectedChainId: body.expectedChainId,
      });

      await audit.record({
        userId: (req as AuthenticatedRequest).authUser?.userId,
        walletAddress: body.from,
        eventType: 'TX_SIMULATION',
        severity: result.safeToProceed ? 'info' : 'warning',
        ipAddress: req.ip,
        metadata: {
          networkId: body.networkId,
          safeToProceed: result.safeToProceed,
          warningCodes: result.warnings.map((w) => w.code),
        },
      });

      res.json(result);
    } catch (err) {
      res.status(400).json({ error: 'SIMULATION_ERROR', message: (err as Error).message });
    }
  });

  router.post('/verify-address', validateBody(addressCheckSchema), (req, res) => {
    const { networkId, address } = req.body as z.infer<typeof addressCheckSchema>;
    const valid = registry.get(networkId).isValidAddress(address);
    const isSuspicious = SUSPICIOUS_ADDRESSES.has(address.toLowerCase());
    res.json({
      networkId,
      address,
      valid,
      isSuspicious,
      warnings: isSuspicious
        ? [
            {
              severity: 'critical',
              code: 'BURN_OR_SUSPICIOUS_ADDRESS',
              title: 'Suspicious / Burn Address Detected',
              description: 'Funds sent to this address are permanently unrecoverable.',
            },
          ]
        : [],
    });
  });

  return router;
}
