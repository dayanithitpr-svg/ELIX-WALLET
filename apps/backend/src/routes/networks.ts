import type { Request, Response } from 'express';
import { Router } from 'express';
import { z } from 'zod';
import {
  getExplorerTxUrl,
  SUPPORTED_NETWORKS,
  type NetworkId,
} from '@wallet/shared';
import type { BlockchainAdapterRegistry } from '@wallet/adapters';
import type { AppConfig } from '../config/env.js';
import type { DataStores } from '../db/pool.js';
import type { AuditService } from '../services/auditService.js';
import { assertMainnetAllowed, validateBody } from '../middleware/security.js';
import type { WsHub } from '../ws/wsServer.js';

const prepareEvmTxSchema = z.object({
  from: z.string().min(10),
  to: z.string().min(10),
  amountFormatted: z.string().min(1),
  tokenContractAddress: z.string().nullable().optional(),
  tokenDecimals: z.number().int().min(0).max(36).optional(),
});

const prepareBitcoinTxSchema = z.object({
  fromAddress: z.string().min(10),
  toAddress: z.string().min(10),
  amountSats: z.number().int().positive(),
  satPerVByte: z.number().int().positive(),
});

const prepareSolanaTxSchema = z.object({
  fromAddress: z.string().min(20),
  toAddress: z.string().min(20),
  lamports: z.number().int().positive(),
});

const broadcastSchema = z.object({
  signedPayload: z.string().min(10),
  walletAddress: z.string().optional(),
  toAddress: z.string().optional(),
  amount: z.string().optional(),
  txType: z.enum(['send', 'swap', 'bridge', 'approval']).optional(),
});

function assertNetworkId(raw: string): NetworkId {
  if (!(raw in SUPPORTED_NETWORKS)) {
    throw new Error(`Unsupported network: ${raw}`);
  }
  return raw as NetworkId;
}

export function createNetworksRouter(
  config: AppConfig,
  stores: DataStores,
  registry: BlockchainAdapterRegistry,
  audit: AuditService,
  wsHub: WsHub
) {
  const router = Router();

  router.get('/', (_req, res) => {
    res.json({
      networkEnvironment: config.networkEnvironment,
      mainnetTransactionsEnabled: config.enableMainnetTransactions,
      networks: Object.values(SUPPORTED_NETWORKS),
    });
  });

  router.get('/:networkId/balances/:address', async (req, res) => {
    try {
      const networkId = assertNetworkId(req.params.networkId);
      const result = await registry.get(networkId).getBalances(req.params.address);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: 'BAD_REQUEST', message: (err as Error).message });
    }
  });

  router.get('/:networkId/utxos/:address', async (req, res) => {
    try {
      const networkId = assertNetworkId(req.params.networkId);
      if (networkId !== 'bitcoin' && networkId !== 'bitcoin-testnet') {
        res.status(400).json({ error: 'BAD_REQUEST', message: 'UTXOs only apply to Bitcoin networks' });
        return;
      }
      const utxos = await registry.getBitcoin(networkId).getUtxos(req.params.address);
      res.json({ status: 'ok', networkId, utxos });
    } catch (err) {
      res.status(400).json({ error: 'BAD_REQUEST', message: (err as Error).message });
    }
  });

  router.get('/:networkId/fees', async (req, res) => {
    try {
      const networkId = assertNetworkId(req.params.networkId);
      const result = await registry.get(networkId).estimateFees({
        from: typeof req.query.from === 'string' ? req.query.from : undefined,
        to: typeof req.query.to === 'string' ? req.query.to : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: 'BAD_REQUEST', message: (err as Error).message });
    }
  });

  router.get('/:networkId/history/:address', async (req, res) => {
    try {
      const networkId = assertNetworkId(req.params.networkId);
      const limit = Math.min(Number(req.query.limit ?? 25), 50);
      const result = await registry.get(networkId).getTransactionHistory(req.params.address, limit);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: 'BAD_REQUEST', message: (err as Error).message });
    }
  });

  router.get('/:networkId/tx/:txHash/status', async (req, res) => {
    try {
      const networkId = assertNetworkId(req.params.networkId);
      const result = await registry.get(networkId).getTransactionStatus(req.params.txHash);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: 'BAD_REQUEST', message: (err as Error).message });
    }
  });

  async function enforcePrepareSafety(
    req: Request,
    res: Response,
    rawNetworkId: string,
    expectedFamily: 'evm' | 'bitcoin' | 'solana'
  ): Promise<NetworkId | null> {
    if (!(rawNetworkId in SUPPORTED_NETWORKS)) {
      res.status(400).json({
        error: 'UNSUPPORTED_NETWORK',
        message: `Unsupported network: ${rawNetworkId}`,
      });
      return null;
    }
    const networkId = rawNetworkId as NetworkId;
    if (SUPPORTED_NETWORKS[networkId].family !== expectedFamily) {
      res.status(400).json({
        error: 'INVALID_NETWORK_FAMILY',
        message: `Network ${networkId} does not belong to ${expectedFamily} adapter family.`,
      });
      return null;
    }
    const mainnetBlockMsg = assertMainnetAllowed(config, networkId);
    if (mainnetBlockMsg) {
      await audit.record({
        eventType: 'MAINNET_PREPARE_BLOCKED',
        severity: 'warning',
        ipAddress: req.ip,
        metadata: { networkId, expectedFamily },
      });
      res.status(403).json({
        error: 'MAINNET_TRANSACTIONS_DISABLED',
        message: mainnetBlockMsg,
      });
      return null;
    }
    return networkId;
  }

  router.post('/:networkId/prepare/evm', validateBody(prepareEvmTxSchema), async (req, res) => {
    try {
      const networkId = await enforcePrepareSafety(req, res, req.params.networkId, 'evm');
      if (!networkId) return;
      const adapter = registry.getEvm(networkId);
      const body = req.body as z.infer<typeof prepareEvmTxSchema>;
      const unsigned = await adapter.prepareUnsignedTransaction({
        from: body.from as `0x${string}`,
        to: body.to as `0x${string}`,
        amountFormatted: body.amountFormatted,
        tokenContractAddress: (body.tokenContractAddress ?? null) as `0x${string}` | null,
        tokenDecimals: body.tokenDecimals,
      });
      res.json({ status: 'ok', unsignedTx: unsigned });
    } catch (err) {
      res.status(400).json({ error: 'PREPARE_FAILED', message: (err as Error).message });
    }
  });

  router.post(
    '/:networkId/prepare/bitcoin',
    validateBody(prepareBitcoinTxSchema),
    async (req, res) => {
      try {
        const networkId = await enforcePrepareSafety(req, res, req.params.networkId, 'bitcoin');
        if (!networkId) return;
        const adapter = registry.getBitcoin(networkId as 'bitcoin' | 'bitcoin-testnet');
        const body = req.body as z.infer<typeof prepareBitcoinTxSchema>;
        const unsigned = await adapter.prepareUnsignedTransfer(body);
        res.json({ status: 'ok', unsignedTx: unsigned });
      } catch (err) {
        res.status(400).json({ error: 'PREPARE_FAILED', message: (err as Error).message });
      }
    }
  );

  router.post(
    '/:networkId/prepare/solana',
    validateBody(prepareSolanaTxSchema),
    async (req, res) => {
      try {
        const networkId = await enforcePrepareSafety(req, res, req.params.networkId, 'solana');
        if (!networkId) return;
        const adapter = registry.getSolana(networkId as 'solana' | 'solana-devnet');
        const body = req.body as z.infer<typeof prepareSolanaTxSchema>;
        const unsigned = await adapter.prepareUnsignedNativeTransfer(body);
        res.json({ status: 'ok', unsignedTx: unsigned });
      } catch (err) {
        res.status(400).json({ error: 'PREPARE_FAILED', message: (err as Error).message });
      }
    }
  );

  router.post('/:networkId/broadcast', validateBody(broadcastSchema), async (req, res) => {
    try {
      if (!(req.params.networkId in SUPPORTED_NETWORKS)) {
        res.status(400).json({
          error: 'UNSUPPORTED_NETWORK',
          message: `Unsupported network: ${req.params.networkId}`,
        });
        return;
      }
      const networkId = assertNetworkId(req.params.networkId);
      const mainnetBlockMsg = assertMainnetAllowed(config, networkId);
      if (mainnetBlockMsg) {
        await audit.record({
          walletAddress: req.body.walletAddress,
          eventType: 'MAINNET_BROADCAST_BLOCKED',
          severity: 'warning',
          ipAddress: req.ip,
          metadata: { networkId },
        });
        res.status(403).json({
          error: 'MAINNET_TRANSACTIONS_DISABLED',
          message: mainnetBlockMsg,
        });
        return;
      }

      const body = req.body as z.infer<typeof broadcastSchema>;
      const result = await registry.get(networkId).broadcastTransaction(body.signedPayload);

      await audit.record({
        walletAddress: body.walletAddress,
        eventType: 'TRANSACTION_BROADCAST',
        severity: result.status === 'ok' ? 'info' : 'warning',
        ipAddress: req.ip,
        metadata: {
          networkId,
          status: result.status,
          txHash: result.data?.txHash ?? null,
        },
      });

      if (result.status === 'ok' && result.data?.txHash) {
        const net = SUPPORTED_NETWORKS[networkId];
        if (stores.db.pool && body.walletAddress) {
          stores.db
            .query(
              `INSERT INTO transaction_metadata (tx_hash, network_id, wallet_address, tx_type, status, from_address, to_address, amount, symbol, explorer_url, tx_timestamp)
               VALUES ($1, $2, $3, $4, 'pending', $5, $6, $7, $8, $9, NOW())
               ON CONFLICT (tx_hash, network_id) DO NOTHING`,
              [
                result.data.txHash,
                networkId,
                body.walletAddress,
                body.txType ?? 'send',
                body.walletAddress,
                body.toAddress ?? body.walletAddress,
                body.amount ?? '0',
                net.nativeSymbol,
                getExplorerTxUrl(networkId, result.data.txHash),
              ]
            )
            .catch(() => undefined);
        }

        wsHub.broadcast('tx_submitted', {
          networkId,
          txHash: result.data.txHash,
        });
      }

      res.json(result);
    } catch (err) {
      res.status(400).json({ error: 'BROADCAST_FAILED', message: (err as Error).message });
    }
  });

  return router;
}
