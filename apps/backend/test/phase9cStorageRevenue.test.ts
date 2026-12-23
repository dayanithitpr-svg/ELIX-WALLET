import jwt from 'jsonwebtoken';
import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createBackendApp } from '../src/app.js';
import type { AppConfig } from '../src/config/env.js';
import type { DataStores } from '../src/db/pool.js';
import { RevenueService } from '../src/services/revenueService.js';

function makeTestConfig(overrides?: Partial<AppConfig>): AppConfig {
  return {
    nodeEnv: 'test',
    port: 4000,
    jwtSecret: 'test-jwt-secret-phase9c-1234567890',
    adminUserIds: ['admin-user-1'],
    adminEmails: ['admin@elix.local'],
    corsOrigins: ['http://localhost:5173'],
    rateLimitWindowMs: 60_000,
    rateLimitMaxRequests: 1000,
    networkEnvironment: 'testnet',
    enableMainnetTransactions: false,
    enableSwap: false,
    enableBridge: false,
    enableBuySell: false,
    databaseUrl: '',
    redisUrl: '',
    zeroxApiKey: '',
    oneinchApiKey: '',
    jupiterApiKey: '',
    transakApiKey: '',
    transakApiSecret: '',
    moonpayApiKey: '',
    moonpaySecretKey: '',
    etherscanV2ApiKey: '',
    rpc: {},
    ...overrides,
  };
}

function signToken(
  secret: string,
  payload: { sub: string; email: string; role: 'user' | 'admin' }
): string {
  return jwt.sign({ ...payload, provider: 'email' }, secret, { expiresIn: '15m' });
}

describe('Phase 9C — Backend Transaction Ownership, IDOR Prevention, Reconciliation & Platform Revenue', () => {
  it('enforces 401/403 IDOR protections on stored transactions, address history, and wallet metadata', async () => {
    const cfg = makeTestConfig();
    const { app, stores } = createBackendApp(cfg);

    const mockClient = {
      query: vi.fn().mockResolvedValue({ rows: [] }),
      release: vi.fn(),
    };
    const mockQuery = vi.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes('FROM wallet_addresses wa')) {
        return {
          rows: [{ wallet_id: 'wallet-owner-1', user_id: 'user-owner-1' }],
        };
      }
      if (sql.includes('FROM wallets_metadata WHERE wallet_fingerprint')) {
        return {
          rows: [{ id: 'wallet-owner-1', user_id: 'user-owner-1' }],
        };
      }
      if (sql.includes('FROM transaction_metadata')) {
        return {
          rows: [
            {
              tx_hash: `0x${'a'.repeat(64)}`,
              network_id: 'sepolia',
              chain_id: 11155111,
              tx_type: 'send',
              status: 'pending',
              from_address: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
              to_address: '0x1111111111111111111111111111111111111111',
              amount: '0.1',
              symbol: 'ETH',
              token_identifier: 'native',
              fee_native: '0.0002',
              platform_fee_amount: '0',
              platform_fee_asset: 'ETH',
              block_number: null,
              explorer_url: `https://sepolia.etherscan.io/tx/0x${'a'.repeat(64)}`,
              tx_timestamp: new Date('2026-12-22T04:00:00Z'),
              last_checked_at: new Date('2026-12-22T04:01:00Z'),
            },
          ],
          params,
        };
      }
      return { rows: [] };
    });

    stores.db.pool = {
      connect: vi.fn().mockResolvedValue(mockClient),
      query: mockQuery,
    } as unknown as DataStores['db']['pool'];
    stores.db.query = mockQuery as unknown as DataStores['db']['query'];

    const attackerToken = signToken(cfg.jwtSecret, {
      sub: 'user-attacker-2',
      email: 'attacker@example.com',
      role: 'user',
    });
    const ownerToken = signToken(cfg.jwtSecret, {
      sub: 'user-owner-1',
      email: 'owner@example.com',
      role: 'user',
    });
    const adminToken = signToken(cfg.jwtSecret, {
      sub: 'admin-user-1',
      email: 'admin@elix.local',
      role: 'admin',
    });

    // 1. Unauthenticated access to /stored rejected
    const unauthStored = await request(app).get('/api/networks/transactions/stored');
    expect(unauthStored.status).toBe(401);

    // 2. Non-admin querying foreign userId on /stored rejected (IDOR)
    const idorStored = await request(app)
      .get('/api/networks/transactions/stored?userId=user-owner-1')
      .set('Authorization', `Bearer ${attackerToken}`);
    expect(idorStored.status).toBe(403);
    expect(idorStored.body.error).toBe('FORBIDDEN');

    // 3. Attacker querying owner's wallet address history rejected (IDOR)
    const idorHistory = await request(app)
      .get('/api/networks/sepolia/history/0x9858EfFD232B4033E47d90003D41EC34EcaEda94')
      .set('Authorization', `Bearer ${attackerToken}`);
    expect(idorHistory.status).toBe(403);
    expect(idorHistory.body.error).toBe('FORBIDDEN');

    // 4. Owner and admin can read /stored cleanly with verified HTTPS explorer links
    const ownerStored = await request(app)
      .get('/api/networks/transactions/stored')
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(ownerStored.status).toBe(200);
    expect(ownerStored.body.transactions).toHaveLength(1);
    expect(ownerStored.body.transactions[0].explorerUrl).toContain('https://sepolia.etherscan.io/tx/');

    const adminStored = await request(app)
      .get('/api/networks/transactions/stored?userId=user-owner-1')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminStored.status).toBe(200);
    expect(adminStored.body.transactions).toHaveLength(1);

    // 5. Cross-user wallet fingerprint hijack rejected on /wallets/metadata
    const hijackMeta = await request(app)
      .post('/api/auth/wallets/metadata')
      .set('Authorization', `Bearer ${attackerToken}`)
      .send({
        walletFingerprint: 'f'.repeat(64),
        label: 'Hijacked',
        accounts: [],
      });
    expect(hijackMeta.status).toBe(403);
    expect(hijackMeta.body.error).toBe('FORBIDDEN');
  });

  it('persists transactions transactionally, prevents duplicate ledger writes, and reconciles collected vs failed revenue', async () => {
    const executedQueries: Array<{ sql: string; params: unknown[] }> = [];
    const client = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        executedQueries.push({ sql, params });
        return { rows: [] };
      }),
      release: vi.fn(),
    };

    const stores = {
      db: {
        pool: { connect: vi.fn().mockResolvedValue(client) },
        query: vi.fn(async (sql: string, params: unknown[] = []) => {
          executedQueries.push({ sql, params });
          if (sql.includes("WHERE collection_status = 'failed'")) {
            return { rows: [{ cnt: 1 }] };
          }
          if (sql.includes("WHERE collection_status = 'pending'") && sql.includes('GROUP BY fee_asset')) {
            return { rows: [{ asset: 'ETH', total_amount: '0.0025', cnt: 1 }] };
          }
          if (sql.includes("collection_status IN ('collected', 'reconciled')")) {
            return {
              rows: [
                {
                  asset: 'ETH',
                  total_amount: '0.005',
                  cnt: 2,
                  network_id: 'sepolia',
                  operation_type: 'send',
                  day: '2026-12-22',
                },
              ],
            };
          }
          return { rows: [] };
        }),
      },
      redis: { client: null, isHealthy: vi.fn() },
    } as unknown as DataStores;

    const treasuryAddress = '0x2222222222222222222222222222222222222222';
    const service = new RevenueService(
      makeTestConfig(),
      stores,
      undefined,
      {
        send: {
          version: 'v1.1.0',
          operationType: 'send',
          networkId: '*',
          enabled: true,
          mode: 'percentage',
          bps: 25,
          rounding: 'floor',
        },
      },
      {
        sepolia: {
          networkId: 'sepolia',
          chainId: 11155111,
          treasuryAddress,
          supportedFeeAssets: ['ETH'],
          feePolicyVersion: 'v1.1.0',
          enabled: true,
        },
      }
    );

    const preview = service.previewFee({
      networkId: 'sepolia',
      operationType: 'send',
      amountBaseUnits: '1000000000000000000',
      assetDecimals: 18,
      assetSymbol: 'ETH',
      senderAddress: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
    });
    expect(preview.applied).toBe(true);
    expect(preview.feeFormatted).toBe('0.0025');

    const txHash = `0x${'d'.repeat(64)}`;
    await service.recordBroadcastTransaction({
      txHash,
      networkId: 'sepolia',
      userId: 'user-owner-1',
      walletId: 'wallet-owner-1',
      walletAddress: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
      txType: 'send',
      fromAddress: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
      toAddress: '0x3333333333333333333333333333333333333333',
      amount: '1',
      symbol: 'ETH',
      tokenIdentifier: 'native',
      feePreview: preview,
    });

    const sqlTexts = executedQueries.map((q) => q.sql);
    expect(sqlTexts[0]).toBe('BEGIN');
    expect(sqlTexts.some((s) => s.includes('INSERT INTO transaction_metadata') && s.includes('ON CONFLICT (tx_hash, network_id) DO NOTHING'))).toBe(true);
    expect(sqlTexts.some((s) => s.includes('INSERT INTO platform_revenue_ledger') && s.includes('ON CONFLICT (network_id, tx_hash, operation_type) DO NOTHING'))).toBe(true);
    expect(sqlTexts[sqlTexts.length - 1]).toBe('COMMIT');

    // Reconcile pending -> collected on confirmed
    await service.reconcileTransactionOutcome('sepolia', txHash, 'confirmed');
    const updateCollected = executedQueries.find((q) => q.sql.includes('UPDATE platform_revenue_ledger'));
    expect(updateCollected?.params[0]).toBe('collected');

    // Reconcile pending -> failed on failed tx
    await service.reconcileTransactionOutcome('sepolia', `0x${'e'.repeat(64)}`, 'failed');
    const updates = executedQueries.filter((q) => q.sql.includes('UPDATE platform_revenue_ledger'));
    expect(updates[updates.length - 1]?.params[0]).toBe('failed');

    const summary = await service.getAdminRevenueSummary();
    expect(summary.totalCollectedCount).toBe(2);
    expect(summary.pendingCount).toBe(1);
    expect(summary.failedCount).toBe(1);
    expect(summary.totalCollectedByAsset[0].totalAmount).toBe('0.005');
  });

  it('guards /api/admin/revenue/* endpoints to admins only and exposes disabled-by-default /api/trade/fees/preview', async () => {
    const cfg = makeTestConfig();
    const { app } = createBackendApp(cfg);

    const previewRes = await request(app).post('/api/trade/fees/preview').send({
      networkId: 'ethereum',
      operationType: 'send',
      amountBaseUnits: '1000000000000000000',
      assetDecimals: 18,
      assetSymbol: 'ETH',
    });
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.preview.applied).toBe(false);
    expect(previewRes.body.preview.feeFormatted).toBe('0');

    // Unauthenticated rejected 401
    const unauthSummary = await request(app).get('/api/admin/revenue/summary');
    expect(unauthSummary.status).toBe(401);

    // Normal user rejected 403
    const userToken = signToken(cfg.jwtSecret, {
      sub: 'user-regular-99',
      email: 'regular@example.com',
      role: 'user',
    });
    const userSummary = await request(app)
      .get('/api/admin/revenue/summary')
      .set('Authorization', `Bearer ${userToken}`);
    expect(userSummary.status).toBe(403);
    expect(userSummary.body.error).toBe('FORBIDDEN');

    // Forged admin claim from non-allowlisted user rejected 403
    const forgedAdminToken = signToken(cfg.jwtSecret, {
      sub: 'not-allowlisted',
      email: 'attacker@example.com',
      role: 'admin',
    });
    const forgedSummary = await request(app)
      .get('/api/admin/revenue/treasury')
      .set('Authorization', `Bearer ${forgedAdminToken}`);
    expect(forgedSummary.status).toBe(403);

    // Server-authorized admin succeeds 200
    const adminToken = signToken(cfg.jwtSecret, {
      sub: 'admin-user-1',
      email: 'admin@elix.local',
      role: 'admin',
    });
    const adminSummary = await request(app)
      .get('/api/admin/revenue/summary')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminSummary.status).toBe(200);
    expect(adminSummary.body.feeCollectionEnabled).toBe(false);
  });
});
