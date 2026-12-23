import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBackendApp } from '../src/app.js';
import type { AppConfig } from '../src/config/env.js';
import type { DataStores } from '../src/db/pool.js';
import { HealthService } from '../src/services/healthService.js';
import { PortfolioService } from '../src/services/portfolioService.js';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function makeTestConfig(overrides?: Partial<AppConfig>): AppConfig {
  return {
    nodeEnv: 'test',
    port: 4000,
    jwtSecret: 'test-jwt-secret-activity-perf-1234567890',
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

function signToken(secret: string, sub: string, email = 'user@elix.local'): string {
  return jwt.sign({ sub, email, role: 'user', provider: 'email' }, secret, { expiresIn: '15m' });
}

describe('Activity Batch History, Testnet Visibility, IDOR & Performance Caching', () => {
  it('merges mainnets and testnets, deduplicates, preserves DB records on RPC failure, and paginates', async () => {
    const cfg = makeTestConfig();
    const { app, stores, registry } = createBackendApp(cfg);

    const evmAddr = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
    const btcTestAddr = 'tb1q6rz28mcfaxtmd6v789l9rrlrusdprr9p0s3n8a';
    const solDevAddr = 'HUKahp2B6n3xS7c6zP8v8mQkV2b5T5aR7mQz2j9JMQw68';

    const dbRowsByNetwork: Record<string, Array<Record<string, unknown>>> = {
      sepolia: [
        {
          tx_hash: '0xsepolia-db-1',
          network_id: 'sepolia',
          chain_id: 11155111,
          tx_type: 'send',
          status: 'confirmed',
          from_address: evmAddr,
          to_address: '0x1111111111111111111111111111111111111111',
          amount: '0.25',
          symbol: 'ETH',
          token_identifier: 'native',
          fee_native: '0.0001',
          explorer_url: 'https://sepolia.etherscan.io/tx/0xsepolia-db-1',
          platform_fee_amount: '0',
          platform_fee_asset: 'ETH',
          block_number: '7001001',
          tx_timestamp: '2026-12-22T05:00:00.000Z',
          last_checked_at: '2026-12-22T05:00:00.000Z',
        },
      ],
      ethereum: [
        {
          tx_hash: '0xeth-dup-1',
          network_id: 'ethereum',
          chain_id: 1,
          tx_type: 'send',
          status: 'pending',
          from_address: evmAddr,
          to_address: '0x2222222222222222222222222222222222222222',
          amount: '0.1',
          symbol: 'ETH',
          token_identifier: 'native',
          fee_native: '0.001',
          explorer_url: 'https://etherscan.io/tx/0xeth-dup-1',
          platform_fee_amount: '0',
          platform_fee_asset: 'ETH',
          block_number: null,
          tx_timestamp: '2026-12-22T03:00:00.000Z',
          last_checked_at: '2026-12-22T03:00:00.000Z',
        },
      ],
    };

    const mockQuery = vi.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes('FROM wallet_addresses wa')) {
        return { rows: [{ wallet_id: 'wallet-1', user_id: 'user-owner-1' }] };
      }
      if (sql.includes('FROM transaction_metadata')) {
        const net = String(params?.[0] ?? '');
        return { rows: dbRowsByNetwork[net] ?? [] };
      }
      return { rows: [] };
    });

    const mockClient = {
      query: vi.fn().mockResolvedValue({ rows: [] }),
      release: vi.fn(),
    };
    stores.db.pool = {
      connect: vi.fn().mockResolvedValue(mockClient),
      query: mockQuery,
    } as unknown as DataStores['db']['pool'];
    stores.db.query = mockQuery as unknown as DataStores['db']['query'];

    vi.spyOn(registry, 'get').mockImplementation((networkId) => {
      if (networkId === 'sepolia') {
        return {
          networkId: 'sepolia',
          getTransactionStatus: vi.fn().mockResolvedValue({ status: 'data_unavailable', provider: 'mock', lastUpdated: null, data: null }),
          getTransactionHistory: vi.fn().mockRejectedValue(new Error('Sepolia RPC timeout')),
        } as unknown as ReturnType<typeof registry.get>;
      }
      if (networkId === 'ethereum') {
        return {
          networkId: 'ethereum',
          getTransactionStatus: vi.fn().mockResolvedValue({ status: 'data_unavailable', provider: 'mock', lastUpdated: null, data: null }),
          getTransactionHistory: vi.fn().mockResolvedValue({
            status: 'ok',
            provider: 'Mock ETH',
            lastUpdated: new Date().toISOString(),
            data: [
              {
                hash: '0xETH-DUP-1',
                networkId: 'ethereum',
                family: 'evm',
                type: 'send',
                status: 'confirmed',
                from: evmAddr,
                to: '0x2222222222222222222222222222222222222222',
                amount: '0.1',
                rawAmount: '100000000000000000',
                symbol: 'ETH',
                timestamp: '2026-12-22T03:00:00.000Z',
                explorerUrl: 'https://etherscan.io/tx/0xeth-dup-1',
              },
            ],
          }),
        } as unknown as ReturnType<typeof registry.get>;
      }
      if (networkId === 'bitcoin-testnet') {
        return {
          networkId: 'bitcoin-testnet',
          getTransactionStatus: vi.fn().mockResolvedValue({ status: 'data_unavailable', provider: 'mock', lastUpdated: null, data: null }),
          getTransactionHistory: vi.fn().mockResolvedValue({
            status: 'ok',
            provider: 'Mock BTC Testnet',
            lastUpdated: new Date().toISOString(),
            data: [
              {
                hash: 'btctest-tx-1',
                networkId: 'bitcoin-testnet',
                family: 'bitcoin',
                type: 'receive',
                status: 'confirmed',
                from: 'tb1qexternal',
                to: btcTestAddr,
                amount: '0.01',
                rawAmount: '1000000',
                symbol: 'tBTC',
                timestamp: '2026-12-22T06:00:00.000Z',
                explorerUrl: 'https://mempool.space/testnet/tx/btctest-tx-1',
              },
            ],
          }),
        } as unknown as ReturnType<typeof registry.get>;
      }
      return {
        networkId,
        getTransactionStatus: vi.fn().mockResolvedValue({ status: 'data_unavailable', provider: 'mock', lastUpdated: null, data: null }),
        getTransactionHistory: vi.fn().mockResolvedValue({
          status: 'ok',
          provider: 'Mock SOL Devnet',
          lastUpdated: new Date().toISOString(),
          data: [
            {
              hash: 'soldev-sig-1',
              networkId: 'solana-devnet',
              family: 'solana',
              type: 'send',
              status: 'confirmed',
              from: solDevAddr,
              to: 'Dest1111111111111111111111111111111111111',
              amount: '1.2',
              rawAmount: '1200000000',
              symbol: 'SOL',
              timestamp: '2026-12-22T04:00:00.000Z',
              explorerUrl: 'https://explorer.solana.com/tx/soldev-sig-1?cluster=devnet',
            },
          ],
        }),
      } as unknown as ReturnType<typeof registry.get>;
    });

    const ownerToken = signToken(cfg.jwtSecret, 'user-owner-1', 'owner@elix.local');
    const targets = [
      { networkId: 'ethereum', address: evmAddr },
      { networkId: 'sepolia', address: evmAddr },
      { networkId: 'bitcoin-testnet', address: btcTestAddr },
      { networkId: 'solana-devnet', address: solDevAddr },
    ];

    const resAll = await request(app)
      .post('/api/networks/history/batch')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ targets, limit: 20, offset: 0 });

    expect(resAll.status).toBe(200);
    expect(resAll.body.totalCount).toBe(4);
    expect(resAll.body.hasMore).toBe(false);
    expect(resAll.body.unavailableNetworks).toEqual(['sepolia']);
    expect(resAll.body.transactions.map((t: { networkId: string }) => t.networkId)).toEqual([
      'bitcoin-testnet',
      'sepolia',
      'solana-devnet',
      'ethereum',
    ]);

    const resPage = await request(app)
      .post('/api/networks/history/batch')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ targets, limit: 2, offset: 1 });

    expect(resPage.status).toBe(200);
    expect(resPage.body.totalCount).toBe(4);
    expect(resPage.body.hasMore).toBe(true);
    expect(resPage.body.transactions.map((t: { networkId: string }) => t.networkId)).toEqual([
      'sepolia',
      'solana-devnet',
    ]);

    // IDOR rejection: another user cannot batch-read an address owned by user-owner-1
    const attackerToken = signToken(cfg.jwtSecret, 'user-attacker-2', 'attacker@elix.local');
    const resIdor = await request(app)
      .post('/api/networks/history/batch')
      .set('Authorization', `Bearer ${attackerToken}`)
      .send({ targets: [{ networkId: 'sepolia', address: evmAddr }], limit: 20, offset: 0 });

    expect(resIdor.status).toBe(403);
    expect(resIdor.body.error).toBe('FORBIDDEN');
  });

  it('coalesces concurrent HealthService probes and serves cached reports unless forceRefresh=true', async () => {
    const cfg = makeTestConfig({ nodeEnv: 'development' });
    const { stores, registry } = createBackendApp(cfg);

    vi.spyOn(stores.db, 'isHealthy').mockResolvedValue({ configured: true, connected: true, latencyMs: 1 });
    vi.spyOn(stores.cache, 'isHealthy').mockResolvedValue({ configured: true, connected: true, latencyMs: 1 });
    const checkHealthSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 'CONNECTED',
      latencyMs: 42,
      chainIdVerified: true,
    });
    vi.spyOn(registry, 'get').mockImplementation((networkId) => ({
      networkId,
      checkHealth: checkHealthSpy,
    }) as unknown as ReturnType<typeof registry.get>);

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 })
    ) as unknown as typeof fetch;

    const healthService = new HealthService(cfg, stores, registry);

    // Concurrent calls should share a single in-flight probe wave
    const [r1, r2] = await Promise.all([
      healthService.getFullHealthReport(false),
      healthService.getFullHealthReport(false),
    ]);
    const waveCalls = checkHealthSpy.mock.calls.length;
    expect(waveCalls).toBeGreaterThan(0);
    expect(r1.checkedAt).toBe(r2.checkedAt);

    // Immediate non-forced call hits cache
    const r3 = await healthService.getFullHealthReport(false);
    expect(checkHealthSpy).toHaveBeenCalledTimes(waveCalls);
    expect(r3.checkedAt).toBe(r1.checkedAt);

    // Forced refresh re-probes
    await healthService.getFullHealthReport(true);
    expect(checkHealthSpy).toHaveBeenCalledTimes(waveCalls * 2);
  });

  it('coalesces identical concurrent PortfolioService summary requests', async () => {
    const cfg = makeTestConfig();
    const { stores, marketService, registry } = createBackendApp(cfg);
    vi.spyOn(marketService, 'getSimplePrices').mockResolvedValue({
      status: 'ok',
      provider: 'Mock',
      lastUpdated: new Date().toISOString(),
      data: {
        ethereum: { usd: 3200, inr: 265000, usd_24h_change: 1.5 },
        binancecoin: { usd: 600, inr: 50000, usd_24h_change: 0.5 },
        'matic-network': { usd: 0.5, inr: 42, usd_24h_change: -0.2 },
        'avalanche-2': { usd: 35, inr: 2900, usd_24h_change: 2.1 },
      },
    });

    let balanceCalls = 0;
    const addr = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
    vi.spyOn(registry, 'get').mockImplementation((networkId) => ({
      networkId,
      getBalances: vi.fn(async () => {
        balanceCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 15));
        return {
          networkId,
          address: addr,
          nativeBalance: {
            networkId,
            symbol: 'ETH',
            name: 'Ethereum',
            decimals: 18,
            raw: '1000000000000000000',
            formatted: '1.0',
            isNative: true,
          },
          tokens: [],
          status: 'ok',
          provider: 'Mock',
          lastUpdated: new Date().toISOString(),
        };
      }),
    }) as unknown as ReturnType<typeof registry.get>);

    const portfolioService = new PortfolioService(registry, marketService, stores);
    const walletSet = { evmAddress: addr, includeTestnets: true };

    const [p1, p2] = await Promise.all([
      portfolioService.getPortfolio(walletSet),
      portfolioService.getPortfolio(walletSet),
    ]);

    // 6 EVM mainnets + Sepolia testnet = 7 calls total across two concurrent requests
    expect(balanceCalls).toBe(7);
    expect(p1.totalValueUsd).toBe(p2.totalValueUsd);
    expect(p1.networkStatuses).toHaveLength(7);
  });
});
