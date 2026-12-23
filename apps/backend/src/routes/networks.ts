import type { Request, Response } from 'express';
import { Router } from 'express';
import { z } from 'zod';
import {
  getExplorerTxUrl,
  getTrustedExplorerTxUrl,
  isValidRecipientAddressForNetwork,
  SUPPORTED_NETWORKS,
  WELL_KNOWN_TOKENS,
  type CustomTokenConfig,
  type NetworkId,
  type NormalizedTransaction,
  type ProviderResponse,
  type TransactionStatus,
  type TransactionType,
} from '@wallet/shared';
import type { BlockchainAdapterRegistry } from '@wallet/adapters';
import type { AppConfig } from '../config/env.js';
import type { DataStores } from '../db/pool.js';
import type { AuditService } from '../services/auditService.js';
import type { RevenueService } from '../services/revenueService.js';
import {
  assertMainnetAllowed,
  requireJwtAuth,
  validateBody,
  type AuthenticatedRequest,
} from '../middleware/security.js';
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
  symbol: z.string().max(24).optional(),
  tokenIdentifier: z.string().max(128).optional(),
  txType: z.enum(['send', 'swap', 'bridge', 'approval']).optional(),
});

const tokenInspectSchema = z.object({
  contractAddress: z.string().trim().min(10).max(128),
});

const customTokenQueryItemSchema = z.object({
  contractAddress: z.string().min(10).max(128),
  symbol: z.string().min(1).max(24),
  name: z.string().min(1).max(64),
  decimals: z.number().int().min(0).max(36),
  logoUri: z.string().optional(),
  coingeckoId: z.string().optional(),
  verified: z.boolean().optional(),
  source: z.enum(['trusted_list', 'onchain_rpc']).optional(),
});

const batchHistorySchema = z.object({
  targets: z
    .array(
      z.object({
        networkId: z.string().min(1),
        address: z.string().min(4).max(128),
      })
    )
    .min(1)
    .max(16),
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).max(1000).optional(),
  fresh: z.boolean().optional(),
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
  wsHub: WsHub,
  revenueService?: RevenueService
) {
  const router = Router();
  const historyCache = new Map<
    string,
    { expiresAt: number; payload: { status: string; provider: string; lastUpdated: string | null; data: NormalizedTransaction[] | null; message?: string } }
  >();
  const inflightHistory = new Map<
    string,
    Promise<{ status: string; provider: string; lastUpdated: string | null; data: NormalizedTransaction[] | null; message?: string }>
  >();
  const balanceCache = new Map<string, { expiresAt: number; payload: unknown }>();
  const inflightBalances = new Map<string, Promise<unknown>>();
  const feeCache = new Map<string, { expiresAt: number; payload: unknown }>();
  const inflightFees = new Map<string, Promise<unknown>>();

  class ForbiddenHistoryError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'ForbiddenHistoryError';
    }
  }

  async function fetchNetworkHistoryForTarget(params: {
    networkId: NetworkId;
    address: string;
    limit: number;
    authUser?: AuthenticatedRequest['authUser'];
    fresh?: boolean;
  }) {
    const { networkId, address, limit, authUser, fresh } = params;
    const net = SUPPORTED_NETWORKS[networkId];

    if (stores.db.pool) {
      const ownership = await findWalletAddressOwnership(address, networkId);
      if (
        ownership?.userId &&
        authUser &&
        authUser.role !== 'admin' &&
        authUser.userId !== ownership.userId
      ) {
        throw new ForbiddenHistoryError('Forbidden: wallet address belongs to another account');
      }
    }

    const cacheKey = `${networkId}:${address.toLowerCase()}:${limit}:${authUser?.userId ?? 'anon'}:${authUser?.role ?? 'guest'}`;
    if (config.nodeEnv !== 'test' && !fresh) {
      const cached = historyCache.get(cacheKey);
      if (cached && Date.now() < cached.expiresAt) {
        return cached.payload;
      }
    }

    const existing = inflightHistory.get(cacheKey);
    if (existing) {
      return existing;
    }

    const runPromise = (async () => {
      const adapter = registry.get(networkId);
      const PER_TARGET_HISTORY_TIMEOUT_MS = 7_500;
      let onChainResult: ProviderResponse<NormalizedTransaction[]>;
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeoutPromise = new Promise<ProviderResponse<NormalizedTransaction[]>>((resolve) => {
          timeoutId = setTimeout(() => {
            resolve({
              status: 'data_unavailable',
              provider: net.name,
              lastUpdated: null,
              data: null,
              message: 'Transaction history provider timed out',
            });
          }, PER_TARGET_HISTORY_TIMEOUT_MS);
        });
        onChainResult = await Promise.race([
          adapter.getTransactionHistory(address, limit),
          timeoutPromise,
        ]);
      } catch (err) {
        onChainResult = {
          status: 'data_unavailable',
          provider: net.name,
          lastUpdated: null,
          data: null,
          message: err instanceof Error ? err.message : 'Transaction history unavailable',
        };
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
      }

      let mergedTxs: NormalizedTransaction[] = [...(onChainResult.data ?? [])];
      if (stores.db.pool) {
        try {
          const isEvm = net.family === 'evm';
          const callerUserId = authUser?.userId ?? null;
          const isAdmin = authUser?.role === 'admin';
          const dbRes = await stores.db.query(
            `SELECT tx_hash, tx_type, status, from_address, to_address, amount, symbol, fee_native,
                    platform_fee_amount, platform_fee_asset, block_number, explorer_url, tx_timestamp, last_checked_at
             FROM transaction_metadata
             WHERE network_id = $1
               AND (user_id IS NULL OR ($5::text IS NOT NULL AND user_id::text = $5) OR $6::boolean)
               AND (
                 wallet_address = $2 OR from_address = $2 OR to_address = $2
                 OR ($3::boolean AND (LOWER(wallet_address) = LOWER($2) OR LOWER(from_address) = LOWER($2) OR LOWER(to_address) = LOWER($2)))
               )
             ORDER BY tx_timestamp DESC NULLS LAST, created_at DESC
             LIMIT $4`,
            [networkId, address, isEvm, limit, callerUserId, isAdmin]
          );

          const onChainByHash = new Map(
            mergedTxs.map((tx) => [tx.hash.toLowerCase(), tx])
          );

          const pendingRows = (dbRes.rows as Array<Record<string, any>>)
            .filter(
              (r) =>
                (r.status === 'pending' || r.status === 'confirming') &&
                !onChainByHash.has(String(r.tx_hash).toLowerCase())
            )
            .slice(0, 4);

          await Promise.all(
            pendingRows.map(async (row) => {
              const st = await adapter.getTransactionStatus(String(row.tx_hash)).catch(() => null);
              if (st?.status === 'ok' && st.data) {
                row.status = st.data.status;
                row.block_number = st.data.blockNumber ?? row.block_number;
                row.confirmations = st.data.confirmations;
                row.last_checked_at = new Date().toISOString();
                if (st.data.status !== 'pending' && st.data.status !== 'confirming') {
                  stores.db
                    .query(
                      `UPDATE transaction_metadata
                       SET status = $1, block_number = COALESCE($2, block_number), last_checked_at = NOW(), updated_at = NOW()
                       WHERE tx_hash = $3 AND network_id = $4`,
                      [st.data.status, st.data.blockNumber ?? null, row.tx_hash, networkId]
                    )
                    .catch(() => undefined);
                  await revenueService?.reconcileTransactionOutcome(networkId, String(row.tx_hash), st.data.status);
                } else {
                  stores.db
                    .query(
                      `UPDATE transaction_metadata SET last_checked_at = NOW() WHERE tx_hash = $1 AND network_id = $2`,
                      [row.tx_hash, networkId]
                    )
                    .catch(() => undefined);
                }
              }
            })
          );

          for (const row of dbRes.rows as Array<Record<string, any>>) {
            const hash = String(row.tx_hash);
            const existingTx = onChainByHash.get(hash.toLowerCase());
            if (existingTx) {
              if (row.tx_type && existingTx.type === 'unknown') {
                existingTx.type = row.tx_type as TransactionType;
              }
              if (row.platform_fee_amount) {
                existingTx.platformFeeAmount = String(row.platform_fee_amount);
                existingTx.platformFeeAsset = row.platform_fee_asset
                  ? String(row.platform_fee_asset)
                  : existingTx.symbol;
              }
              existingTx.lastCheckedAt = row.last_checked_at
                ? new Date(row.last_checked_at).toISOString()
                : new Date().toISOString();
              if (row.status === 'pending' && existingTx.status !== 'pending') {
                stores.db
                  .query(
                    `UPDATE transaction_metadata
                     SET status = $1, block_number = COALESCE($2, block_number), last_checked_at = NOW(), updated_at = NOW()
                     WHERE tx_hash = $3 AND network_id = $4`,
                    [existingTx.status, existingTx.blockNumber ?? null, hash, networkId]
                  )
                  .catch(() => undefined);
                await revenueService?.reconcileTransactionOutcome(networkId, hash, existingTx.status);
              }
              continue;
            }
            const normalizedRow: NormalizedTransaction = {
              hash,
              networkId,
              family: net.family,
              type: (row.tx_type as TransactionType) ?? 'send',
              status: (row.status as TransactionStatus) ?? 'pending',
              from: String(row.from_address ?? ''),
              to: String(row.to_address ?? ''),
              amount: String(row.amount ?? '0'),
              rawAmount: String(row.amount ?? '0'),
              symbol: String(row.symbol ?? net.nativeSymbol),
              feeNative: row.fee_native ? String(row.fee_native) : undefined,
              platformFeeAmount: row.platform_fee_amount ? String(row.platform_fee_amount) : undefined,
              platformFeeAsset: row.platform_fee_asset ? String(row.platform_fee_asset) : undefined,
              blockNumber:
                row.block_number !== null && row.block_number !== undefined ? Number(row.block_number) : null,
              confirmations: typeof row.confirmations === 'number' ? row.confirmations : undefined,
              timestamp: row.tx_timestamp ? new Date(row.tx_timestamp).toISOString() : null,
              lastCheckedAt: row.last_checked_at ? new Date(row.last_checked_at).toISOString() : null,
              explorerUrl: getTrustedExplorerTxUrl(networkId, hash) ?? net.explorerUrl,
            };
            mergedTxs.push(normalizedRow);
          }

          mergedTxs.sort((a, b) => {
            const ta = a.timestamp ? Date.parse(a.timestamp) : 0;
            const tb = b.timestamp ? Date.parse(b.timestamp) : 0;
            return tb - ta;
          });
          mergedTxs = mergedTxs.slice(0, limit);
        } catch {
          // Non-fatal: keep RPC history even when DB merge fails
        }
      }

      const payload =
        onChainResult.status !== 'ok' && mergedTxs.length > 0
          ? {
              status: 'ok' as const,
              provider: `${onChainResult.provider} + Local Activity`,
              lastUpdated: new Date().toISOString(),
              data: mergedTxs,
              rpcUnavailable: true,
            }
          : {
              ...onChainResult,
              data: onChainResult.status === 'ok' ? mergedTxs : onChainResult.data,
              rpcUnavailable: onChainResult.status !== 'ok',
            };

      if (config.nodeEnv !== 'test' && payload.status === 'ok') {
        historyCache.set(cacheKey, {
          expiresAt: Date.now() + 12_000,
          payload,
        });
      }

      return payload;
    })().finally(() => {
      inflightHistory.delete(cacheKey);
    });

    inflightHistory.set(cacheKey, runPromise);
    return runPromise;
  }

  async function findWalletAddressOwnership(
    address: string,
    networkId: NetworkId
  ): Promise<{ userId: string | null; walletId: string | null } | null> {
    if (!stores.db.pool || !address) return null;
    try {
      const net = SUPPORTED_NETWORKS[networkId];
      const isEvm = net.family === 'evm';
      const res = await stores.db.query(
        `SELECT wm.id AS wallet_id, wm.user_id
         FROM wallet_addresses wa
         JOIN wallet_accounts_metadata wam ON wam.id = wa.account_id
         JOIN wallets_metadata wm ON wm.id = wam.wallet_id
         WHERE (wa.address = $1 OR ($2::boolean AND LOWER(wa.address) = LOWER($1)))
           AND wa.network_family = $3
           AND wa.is_testnet = $4
         LIMIT 1`,
        [address, isEvm, net.family, net.isTestnet]
      );
      const row = res.rows[0] as { wallet_id?: string | null; user_id?: string | null } | undefined;
      if (!row) return null;
      return {
        walletId: row.wallet_id ? String(row.wallet_id) : null,
        userId: row.user_id ? String(row.user_id) : null,
      };
    } catch {
      return null;
    }
  }

  router.get('/', (_req, res) => {
    res.json({
      networkEnvironment: config.networkEnvironment,
      mainnetTransactionsEnabled: config.enableMainnetTransactions,
      networks: Object.values(SUPPORTED_NETWORKS),
    });
  });

  router.get('/transactions/stored', requireJwtAuth(config), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const requestedUserId =
        typeof req.query.userId === 'string' && req.query.userId.trim() ? req.query.userId.trim() : null;
      if (requestedUserId && req.authUser?.role !== 'admin' && requestedUserId !== req.authUser?.userId) {
        res.status(403).json({
          error: 'FORBIDDEN',
          message: 'Forbidden: cannot inspect another user transaction history',
        });
        return;
      }

      if (!stores.db.pool) {
        res.json({ status: 'ok', transactions: [] });
        return;
      }

      const targetUserId = requestedUserId ?? req.authUser!.userId;
      const networkFilter =
        typeof req.query.networkId === 'string' && req.query.networkId.trim()
          ? assertNetworkId(req.query.networkId.trim())
          : null;
      const limit = Math.min(Math.max(Number(req.query.limit ?? 50) || 50, 1), 100);

      const dbRes = await stores.db.query(
        `SELECT tx_hash, network_id, chain_id, tx_type, status, from_address, to_address,
                amount, symbol, token_identifier, fee_native, platform_fee_amount, platform_fee_asset,
                block_number, explorer_url, tx_timestamp, last_checked_at
         FROM transaction_metadata
         WHERE user_id::text = $1
           AND ($2::text IS NULL OR network_id = $2)
         ORDER BY tx_timestamp DESC NULLS LAST, created_at DESC
         LIMIT $3`,
        [targetUserId, networkFilter, limit]
      );

      const transactions: NormalizedTransaction[] = (dbRes.rows as Array<Record<string, any>>).map((row) => {
        const netId = (row.network_id in SUPPORTED_NETWORKS ? row.network_id : 'ethereum') as NetworkId;
        const net = SUPPORTED_NETWORKS[netId];
        const hash = String(row.tx_hash);
        return {
          hash,
          networkId: netId,
          family: net.family,
          type: (row.tx_type as TransactionType) ?? 'send',
          status: (row.status as TransactionStatus) ?? 'pending',
          from: String(row.from_address ?? ''),
          to: String(row.to_address ?? ''),
          amount: String(row.amount ?? '0'),
          rawAmount: String(row.amount ?? '0'),
          symbol: String(row.symbol ?? net.nativeSymbol),
          feeNative: row.fee_native ? String(row.fee_native) : undefined,
          platformFeeAmount: row.platform_fee_amount ? String(row.platform_fee_amount) : undefined,
          platformFeeAsset: row.platform_fee_asset ? String(row.platform_fee_asset) : undefined,
          blockNumber: row.block_number !== null && row.block_number !== undefined ? Number(row.block_number) : null,
          timestamp: row.tx_timestamp ? new Date(row.tx_timestamp).toISOString() : null,
          lastCheckedAt: row.last_checked_at ? new Date(row.last_checked_at).toISOString() : null,
          explorerUrl: getTrustedExplorerTxUrl(netId, hash) ?? net.explorerUrl,
        };
      });

      res.json({ status: 'ok', transactions });
    } catch (err) {
      res.status(400).json({ error: 'BAD_REQUEST', message: (err as Error).message });
    }
  });

  router.get('/:networkId/balances/:address', async (req, res) => {
    try {
      const networkId = assertNetworkId(req.params.networkId);
      let customTokens: CustomTokenConfig[] = [];
      if (typeof req.query.customTokens === 'string' && req.query.customTokens.trim()) {
        const parsedRaw = JSON.parse(req.query.customTokens) as unknown;
        const parsed = z.array(customTokenQueryItemSchema).max(25).safeParse(parsedRaw);
        if (parsed.success) {
          customTokens = parsed.data.map((t) => ({
            networkId,
            contractAddress: t.contractAddress,
            symbol: t.symbol,
            name: t.name,
            decimals: t.decimals,
            logoUri: t.logoUri,
            coingeckoId: t.coingeckoId,
            verified: Boolean(t.verified),
            source: t.source ?? 'onchain_rpc',
          }));
        }
      }
      const address = req.params.address;
      const fresh = req.query.fresh === 'true';
      const tokenSig = customTokens
        .map((t) => `${t.contractAddress.toLowerCase()}`)
        .sort()
        .join(',');
      const cacheKey = `${networkId}:${address.toLowerCase()}:${tokenSig}`;

      if (config.nodeEnv !== 'test' && !fresh) {
        const cached = balanceCache.get(cacheKey);
        if (cached && Date.now() < cached.expiresAt) {
          res.json(cached.payload);
          return;
        }
      }

      let pending = inflightBalances.get(cacheKey);
      if (!pending) {
        pending = registry
          .get(networkId)
          .getBalances(address, customTokens)
          .then((result) => {
            if (config.nodeEnv !== 'test' && result.status === 'ok') {
              balanceCache.set(cacheKey, {
                expiresAt: Date.now() + 15_000,
                payload: result,
              });
            }
            return result;
          })
          .finally(() => {
            inflightBalances.delete(cacheKey);
          });
        inflightBalances.set(cacheKey, pending);
      }

      const result = await pending;
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: 'BAD_REQUEST', message: (err as Error).message });
    }
  });

  router.post('/:networkId/tokens/inspect', validateBody(tokenInspectSchema), async (req, res) => {
    try {
      const networkId = assertNetworkId(req.params.networkId);
      const net = SUPPORTED_NETWORKS[networkId];
      if (net.family === 'bitcoin') {
        res.status(400).json({
          status: 'error',
          error: 'UNSUPPORTED_TOKEN_STANDARD',
          message: `${net.name} does not support smart-contract tokens.`,
        });
        return;
      }
      const adapter = registry.get(networkId);
      if (!adapter.inspectTokenMetadata) {
        res.status(400).json({
          status: 'error',
          error: 'UNSUPPORTED_TOKEN_STANDARD',
          message: `Token inspection is not available for ${net.name}.`,
        });
        return;
      }
      const result = await adapter.inspectTokenMetadata(req.body.contractAddress);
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
      const from = typeof req.query.from === 'string' ? req.query.from : undefined;
      const to = typeof req.query.to === 'string' ? req.query.to : undefined;
      const fresh = req.query.fresh === 'true';
      const cacheKey = `${networkId}:${(from ?? '').toLowerCase()}:${(to ?? '').toLowerCase()}`;

      if (config.nodeEnv !== 'test' && !fresh) {
        const cached = feeCache.get(cacheKey);
        if (cached && Date.now() < cached.expiresAt) {
          res.json(cached.payload);
          return;
        }
      }

      let pending = inflightFees.get(cacheKey);
      if (!pending) {
        pending = registry
          .get(networkId)
          .estimateFees({ from, to })
          .then((result) => {
            if (config.nodeEnv !== 'test' && result.status === 'ok') {
              feeCache.set(cacheKey, {
                expiresAt: Date.now() + 12_000,
                payload: result,
              });
            }
            return result;
          })
          .finally(() => {
            inflightFees.delete(cacheKey);
          });
        inflightFees.set(cacheKey, pending);
      }

      const result = await pending;
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: 'BAD_REQUEST', message: (err as Error).message });
    }
  });

  router.post(
    '/history/batch',
    validateBody(batchHistorySchema),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const requestedUserId =
          typeof req.query.userId === 'string' && req.query.userId.trim() ? req.query.userId.trim() : null;
        if (requestedUserId && req.authUser?.role !== 'admin' && requestedUserId !== req.authUser?.userId) {
          res.status(403).json({
            error: 'FORBIDDEN',
            message: 'Forbidden: cannot access another user transaction history',
          });
          return;
        }

        const body = req.body as z.infer<typeof batchHistorySchema>;
        const limit = Math.min(Math.max(body.limit ?? 50, 1), 200);
        const offset = Math.max(body.offset ?? 0, 0);
        const perTargetLimit = Math.min(Math.max(limit + offset, 25), 50);

        const validatedTargets = body.targets.map((t) => ({
          networkId: assertNetworkId(t.networkId),
          address: t.address,
        }));

        const concurrency = 11;
        const results: Array<{
          networkId: NetworkId;
          ok: boolean;
          rpcUnavailable: boolean;
          txs: NormalizedTransaction[];
        }> = new Array(validatedTargets.length);

        let nextIdx = 0;
        const runWorker = async () => {
          while (nextIdx < validatedTargets.length) {
            const idx = nextIdx++;
            const target = validatedTargets[idx]!;
            const resPayload = await fetchNetworkHistoryForTarget({
              networkId: target.networkId,
              address: target.address,
              limit: perTargetLimit,
              authUser: req.authUser,
              fresh: body.fresh,
            });
            results[idx] = {
              networkId: target.networkId,
              ok: resPayload.status === 'ok',
              rpcUnavailable: Boolean((resPayload as { rpcUnavailable?: boolean }).rpcUnavailable),
              txs: resPayload.status === 'ok' && resPayload.data ? resPayload.data : [],
            };
          }
        };
        await Promise.all(
          Array.from({ length: Math.min(concurrency, validatedTargets.length) }, () => runWorker())
        );

        const dedup = new Map<string, NormalizedTransaction>();
        const unavailableNetworks: NetworkId[] = [];
        for (const r of results) {
          if (r.rpcUnavailable || (!r.ok && r.txs.length === 0)) {
            unavailableNetworks.push(r.networkId);
          }
          if (!r.ok && r.txs.length === 0) {
            continue;
          }
          for (const tx of r.txs) {
            const key = `${tx.networkId}:${tx.hash.toLowerCase()}`;
            if (!dedup.has(key)) {
              dedup.set(key, tx);
            }
          }
        }

        const allSorted = Array.from(dedup.values()).sort((a, b) => {
          const ta = a.timestamp ? Date.parse(a.timestamp) : 0;
          const tb = b.timestamp ? Date.parse(b.timestamp) : 0;
          return tb - ta;
        });
        const transactions = allSorted.slice(offset, offset + limit);

        res.json({
          status: 'ok',
          transactions,
          totalCount: allSorted.length,
          offset,
          limit,
          hasMore: offset + transactions.length < allSorted.length,
          unavailableNetworks,
          lastUpdated: new Date().toISOString(),
        });
      } catch (err) {
        if (err instanceof ForbiddenHistoryError) {
          res.status(403).json({ error: 'FORBIDDEN', message: err.message });
          return;
        }
        res.status(400).json({ error: 'BAD_REQUEST', message: (err as Error).message });
      }
    }
  );

  router.get('/:networkId/history/:address', async (req: AuthenticatedRequest, res) => {
    try {
      const requestedUserId =
        typeof req.query.userId === 'string' && req.query.userId.trim() ? req.query.userId.trim() : null;
      if (requestedUserId && req.authUser?.role !== 'admin' && requestedUserId !== req.authUser?.userId) {
        res.status(403).json({
          error: 'FORBIDDEN',
          message: 'Forbidden: cannot access another user transaction history',
        });
        return;
      }

      const networkId = assertNetworkId(String(req.params.networkId ?? ''));
      const limit = Math.min(Number(req.query.limit ?? 25), 50);
      const address = String(req.params.address ?? '');
      const fresh = req.query.fresh === 'true';

      const payload = await fetchNetworkHistoryForTarget({
        networkId,
        address,
        limit,
        authUser: req.authUser,
        fresh,
      });

      res.json(payload);
    } catch (err) {
      if (err instanceof ForbiddenHistoryError) {
        res.status(403).json({ error: 'FORBIDDEN', message: err.message });
        return;
      }
      res.status(400).json({ error: 'BAD_REQUEST', message: (err as Error).message });
    }
  });

  router.get('/:networkId/tx/:txHash/status', async (req, res) => {
    try {
      const networkId = assertNetworkId(req.params.networkId);
      const result = await registry.get(networkId).getTransactionStatus(req.params.txHash);
      if (result.status === 'ok' && result.data?.status) {
        await revenueService?.reconcileTransactionOutcome(networkId, req.params.txHash, result.data.status);
      }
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
      const fromCheck = isValidRecipientAddressForNetwork(networkId, body.from);
      if (!fromCheck.valid || !adapter.isValidAddress(body.from)) {
        res.status(400).json({ error: 'INVALID_ADDRESS', message: fromCheck.reason ?? 'Invalid sender address' });
        return;
      }
      const toCheck = isValidRecipientAddressForNetwork(networkId, body.to);
      if (!toCheck.valid || !adapter.isValidAddress(body.to)) {
        res.status(400).json({ error: 'INVALID_ADDRESS', message: toCheck.reason ?? 'Invalid recipient address' });
        return;
      }
      if (body.tokenContractAddress) {
        if (!adapter.isValidAddress(body.tokenContractAddress)) {
          res.status(400).json({ error: 'INVALID_TOKEN_CONTRACT', message: 'Invalid ERC-20 contract address' });
          return;
        }
        const foreignKnown = WELL_KNOWN_TOKENS.find(
          (t) =>
            t.networkId !== networkId &&
            t.address.toLowerCase() === body.tokenContractAddress!.toLowerCase()
        );
        const sameNetworkKnown = WELL_KNOWN_TOKENS.some(
          (t) =>
            t.networkId === networkId &&
            t.address.toLowerCase() === body.tokenContractAddress!.toLowerCase()
        );
        if (foreignKnown && !sameNetworkKnown) {
          res.status(400).json({
            error: 'CROSS_NETWORK_TOKEN_REJECTED',
            message: `Token contract belongs to ${SUPPORTED_NETWORKS[foreignKnown.networkId].name} and cannot be used on ${SUPPORTED_NETWORKS[networkId].name}.`,
          });
          return;
        }
      }
      const unsigned = await adapter.prepareUnsignedTransaction({
        from: body.from as `0x${string}`,
        to: body.to as `0x${string}`,
        amountFormatted: body.amountFormatted,
        tokenContractAddress: (body.tokenContractAddress ?? null) as `0x${string}` | null,
        tokenDecimals: body.tokenDecimals,
      });
      if (Number(unsigned.chainId) !== SUPPORTED_NETWORKS[networkId].chainId) {
        throw new Error(`Chain ID mismatch: expected ${SUPPORTED_NETWORKS[networkId].chainId}`);
      }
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
        const fromCheck = isValidRecipientAddressForNetwork(networkId, body.fromAddress);
        if (!fromCheck.valid || !adapter.isValidAddress(body.fromAddress)) {
          res.status(400).json({ error: 'INVALID_ADDRESS', message: fromCheck.reason ?? 'Invalid Bitcoin sender address' });
          return;
        }
        const toCheck = isValidRecipientAddressForNetwork(networkId, body.toAddress);
        if (!toCheck.valid || !adapter.isValidAddress(body.toAddress)) {
          res.status(400).json({ error: 'INVALID_ADDRESS', message: toCheck.reason ?? 'Invalid Bitcoin recipient address' });
          return;
        }
        const unsigned = await adapter.prepareUnsignedTransfer(body);
        if (Boolean(unsigned.testnet) !== SUPPORTED_NETWORKS[networkId].isTestnet) {
          throw new Error(`Bitcoin network mismatch: expected ${networkId}`);
        }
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
        const fromCheck = isValidRecipientAddressForNetwork(networkId, body.fromAddress);
        if (!fromCheck.valid || !adapter.isValidAddress(body.fromAddress)) {
          res.status(400).json({ error: 'INVALID_ADDRESS', message: fromCheck.reason ?? 'Invalid Solana sender address' });
          return;
        }
        const toCheck = isValidRecipientAddressForNetwork(networkId, body.toAddress);
        if (!toCheck.valid || !adapter.isValidAddress(body.toAddress)) {
          res.status(400).json({ error: 'INVALID_ADDRESS', message: toCheck.reason ?? 'Invalid Solana recipient address' });
          return;
        }
        const unsigned = await adapter.prepareUnsignedNativeTransfer(body);
        res.json({ status: 'ok', unsignedTx: unsigned });
      } catch (err) {
        res.status(400).json({ error: 'PREPARE_FAILED', message: (err as Error).message });
      }
    }
  );

  router.post('/:networkId/broadcast', validateBody(broadcastSchema), async (req: AuthenticatedRequest, res) => {
    try {
      const rawNetworkId = String(req.params.networkId ?? '');
      if (!(rawNetworkId in SUPPORTED_NETWORKS)) {
        res.status(400).json({
          error: 'UNSUPPORTED_NETWORK',
          message: `Unsupported network: ${rawNetworkId}`,
        });
        return;
      }
      const networkId = assertNetworkId(rawNetworkId);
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
      const ownership = body.walletAddress
        ? await findWalletAddressOwnership(body.walletAddress, networkId)
        : null;
      if (
        ownership?.userId &&
        (!req.authUser || (req.authUser.userId !== ownership.userId && req.authUser.role !== 'admin'))
      ) {
        res.status(403).json({
          error: 'FORBIDDEN',
          message: 'Forbidden: wallet address belongs to another user',
        });
        return;
      }

      const result = await registry.get(networkId).broadcastTransaction(body.signedPayload);

      await audit.record({
        userId: req.authUser?.userId,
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
        const resolvedUserId = req.authUser?.userId ?? ownership?.userId ?? null;
        if (stores.db.pool && body.walletAddress) {
          if (revenueService) {
            await revenueService
              .recordBroadcastTransaction({
                txHash: result.data.txHash,
                networkId,
                userId: resolvedUserId,
                walletId: ownership?.walletId ?? null,
                walletAddress: body.walletAddress,
                txType: body.txType ?? 'send',
                fromAddress: body.walletAddress,
                toAddress: body.toAddress ?? body.walletAddress,
                amount: body.amount ?? '0',
                symbol: body.symbol ?? net.nativeSymbol,
                tokenIdentifier: body.tokenIdentifier ?? 'native',
              })
              .catch(() => undefined);
          } else {
            stores.db
              .query(
                `INSERT INTO transaction_metadata (tx_hash, network_id, chain_id, user_id, wallet_id, wallet_address, tx_type, status, from_address, to_address, amount, symbol, token_identifier, explorer_url, tx_timestamp, last_checked_at)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8, $9, $10, $11, $12, $13, NOW(), NOW())
                 ON CONFLICT (tx_hash, network_id) DO NOTHING`,
                [
                  result.data.txHash,
                  networkId,
                  net.chainId,
                  resolvedUserId,
                  ownership?.walletId ?? null,
                  body.walletAddress,
                  body.txType ?? 'send',
                  body.walletAddress,
                  body.toAddress ?? body.walletAddress,
                  body.amount ?? '0',
                  body.symbol ?? net.nativeSymbol,
                  body.tokenIdentifier ?? 'native',
                  getTrustedExplorerTxUrl(networkId, result.data.txHash) ?? getExplorerTxUrl(networkId, result.data.txHash),
                ]
              )
              .catch(() => undefined);
          }
        }

        for (const k of balanceCache.keys()) {
          if (k.startsWith(`${networkId}:`)) balanceCache.delete(k);
        }
        for (const k of historyCache.keys()) {
          if (k.startsWith(`${networkId}:`)) historyCache.delete(k);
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
