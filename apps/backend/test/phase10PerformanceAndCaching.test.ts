import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBackendApp } from '../src/app.js';
import type { AppConfig } from '../src/config/env.js';
import type { DataStores } from '../src/db/pool.js';
import { HealthService } from '../src/services/healthService.js';
import { SwapService } from '../src/services/swapService.js';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function makeTestConfig(overrides?: Partial<AppConfig>): AppConfig {
  return {
    nodeEnv: 'test',
    port: 4000,
    jwtSecret: 'test-jwt-secret-phase10-perf-1234567890',
    adminUserIds: ['admin-user-1'],
    adminEmails: ['admin@elix.local'],
    corsOrigins: ['http://localhost:5173'],
    rateLimitWindowMs: 60_000,
    rateLimitMaxRequests: 1000,
    networkEnvironment: 'testnet',
    enableMainnetTransactions: false,
    enableSwap: true,
    enableBridge: false,
    enableBuySell: false,
    databaseUrl: '',
    redisUrl: '',
    zeroxApiKey: 'mock-0x-key',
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

describe('Phase 10 — Route Caching, Coalescing, Ownership Query & Swap Deduplication', () => {
  it('coalesces concurrent balance/fee requests, serves short TTL cache, and invalidates on broadcast', async () => {
    const cfg = makeTestConfig({ nodeEnv: 'development' });
    const { app, registry } = createBackendApp(cfg);
    const addr = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';

    const getBalancesSpy = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 15));
      return {
        networkId: 'sepolia' as const,
        address: addr,
        nativeBalance: {
          networkId: 'sepolia' as const,
          contractAddress: null,
          symbol: 'ETH',
          name: 'Sepolia Ether',
          decimals: 18,
          rawBalance: '1000000000000000000',
          formattedBalance: '1.0',
          isNative: true,
        },
        tokens: [],
        status: 'ok' as const,
        provider: 'Mock Sepolia',
        lastUpdated: new Date().toISOString(),
      };
    });

    const estimateFeesSpy = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 15));
      return {
        status: 'ok' as const,
        provider: 'Mock Fee',
        lastUpdated: new Date().toISOString(),
        data: {
          networkId: 'sepolia' as const,
          family: 'evm' as const,
          nativeSymbol: 'ETH',
          provider: 'Mock Fee',
          lastUpdated: new Date().toISOString(),
          slow: { label: 'Slow', estimatedFeeNative: '0.0001', estimatedSeconds: 60, raw: {} },
          standard: { label: 'Standard', estimatedFeeNative: '0.0002', estimatedSeconds: 18, raw: {} },
          fast: { label: 'Fast', estimatedFeeNative: '0.0003', estimatedSeconds: 12, raw: {} },
        },
      };
    });

    const broadcastSpy = vi.fn(async () => ({
      status: 'ok' as const,
      provider: 'Mock Sepolia',
      lastUpdated: new Date().toISOString(),
      data: { txHash: `0x${'a'.repeat(64)}` },
    }));

    vi.spyOn(registry, 'get').mockReturnValue({
      networkId: 'sepolia',
      getBalances: getBalancesSpy,
      estimateFees: estimateFeesSpy,
      broadcastTransaction: broadcastSpy,
    } as unknown as ReturnType<typeof registry.get>);

    // 1. Concurrent balance requests coalesce into 1 adapter call
    const [b1, b2] = await Promise.all([
      request(app).get(`/api/networks/sepolia/balances/${addr}`),
      request(app).get(`/api/networks/sepolia/balances/${addr}`),
    ]);
    expect(b1.status).toBe(200);
    expect(b2.status).toBe(200);
    expect(getBalancesSpy).toHaveBeenCalledTimes(1);

    // 2. Immediate follow-up hits cache
    const b3 = await request(app).get(`/api/networks/sepolia/balances/${addr}`);
    expect(b3.status).toBe(200);
    expect(getBalancesSpy).toHaveBeenCalledTimes(1);

    // 3. Explicit ?fresh=true bypasses cache
    const bFresh = await request(app).get(`/api/networks/sepolia/balances/${addr}?fresh=true`);
    expect(bFresh.status).toBe(200);
    expect(getBalancesSpy).toHaveBeenCalledTimes(2);

    // 4. Broadcast invalidates Sepolia balance cache so next read re-fetches
    const bc = await request(app)
      .post('/api/networks/sepolia/broadcast')
      .send({ signedPayload: '0xdeadbeef1234', walletAddress: addr });
    expect(bc.status).toBe(200);
    await request(app).get(`/api/networks/sepolia/balances/${addr}`);
    expect(getBalancesSpy).toHaveBeenCalledTimes(3);

    // 5. Concurrent fee calls coalesce and cache cleanly
    await Promise.all([
      request(app).get(`/api/networks/sepolia/fees?from=${addr}`),
      request(app).get(`/api/networks/sepolia/fees?from=${addr}`),
      request(app).get(`/api/networks/sepolia/fees?from=${addr}`),
    ]);
    expect(estimateFeesSpy).toHaveBeenCalledTimes(1);
  });

  it('coalesces SwapService quotes and caches repeated requests without leaking across networks', async () => {
    const cfg = makeTestConfig({ nodeEnv: 'development' });
    const swapService = new SwapService(cfg);

    let fetchCount = 0;
    globalThis.fetch = vi.fn(async () => {
      fetchCount += 1;
      await new Promise((r) => setTimeout(r, 15));
      return new Response(
        JSON.stringify({
          sellAmount: '10000000000000000',
          buyAmount: '25000000',
          minBuyAmount: '24875000',
          transaction: { to: '0x1111111111111111111111111111111111111111', data: '0x', value: '10000000000000000', gas: '150000' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as unknown as typeof fetch;

    const reqPayload = {
      networkId: 'sepolia' as const,
      sellToken: 'native',
      buyToken: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
      sellAmountBaseUnits: '10000000000000000',
      takerAddress: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
      slippageBps: 50,
    };

    const [q1, q2] = await Promise.all([
      swapService.getQuote(reqPayload),
      swapService.getQuote(reqPayload),
    ]);
    expect(q1.status).toBe('ok');
    expect(q2.data?.buyAmountBaseUnits).toBe('25000000');
    expect(fetchCount).toBe(1);

    const q3 = await swapService.getQuote(reqPayload);
    expect(q3.status).toBe('ok');
    expect(fetchCount).toBe(1);
  });

  it('queries wallet_addresses using network_family and is_testnet columns for IDOR protection', async () => {
    const cfg = makeTestConfig();
    const { app, stores } = createBackendApp(cfg);
    const evmAddr = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';

    const executedSql: Array<{ sql: string; params?: unknown[] }> = [];
    const mockClient = { query: vi.fn().mockResolvedValue({ rows: [] }), release: vi.fn() };
    const mockQuery = vi.fn(async (sql: string, params?: unknown[]) => {
      executedSql.push({ sql, params });
      if (sql.includes('FROM wallet_addresses wa')) {
        return { rows: [{ wallet_id: 'w-1', user_id: 'owner-1' }] };
      }
      return { rows: [] };
    });
    stores.db.pool = { connect: vi.fn().mockResolvedValue(mockClient), query: mockQuery } as unknown as DataStores['db']['pool'];
    stores.db.query = mockQuery as unknown as DataStores['db']['query'];

    const attackerToken = jwt.sign(
      { sub: 'attacker-2', email: 'attacker@elix.local', role: 'user', provider: 'email' },
      cfg.jwtSecret,
      { expiresIn: '15m' }
    );

    const res = await request(app)
      .get(`/api/networks/sepolia/history/${evmAddr}`)
      .set('Authorization', `Bearer ${attackerToken}`);

    expect(res.status).toBe(403);
    const ownershipQuery = executedSql.find((q) => q.sql.includes('FROM wallet_addresses wa'));
    expect(ownershipQuery?.sql).toContain('wa.network_family');
    expect(ownershipQuery?.sql).toContain('wa.is_testnet');
    expect(ownershipQuery?.sql).not.toContain('wa.network_id');
    expect(ownershipQuery?.params).toEqual([evmAddr, true, 'evm', true]);
  });

  it('opens per-provider circuit breaker after 3 failures and skips dead external probes during cooldown', async () => {
    const cfg = makeTestConfig({ nodeEnv: 'development' });
    const { stores, registry } = createBackendApp(cfg);
    vi.spyOn(stores.db, 'isHealthy').mockResolvedValue({ configured: true, connected: true, latencyMs: 1 });
    vi.spyOn(stores.cache, 'isHealthy').mockResolvedValue({ configured: true, connected: true, latencyMs: 1 });

    let ethHealthCalls = 0;
    let failingBtcCalls = 0;
    vi.spyOn(registry, 'get').mockImplementation((networkId) => ({
      networkId,
      checkHealth: vi.fn(async () => {
        if (networkId === 'bitcoin') {
          failingBtcCalls += 1;
          return {
            ok: false,
            status: 'DISCONNECTED' as const,
            latencyMs: 5000,
            chainIdVerified: false,
            message: 'Esplora timeout',
          };
        }
        if (networkId === 'ethereum') {
          ethHealthCalls += 1;
        }
        return { ok: true, status: 'CONNECTED' as const, latencyMs: 25, chainIdVerified: true };
      }),
    }) as unknown as ReturnType<typeof registry.get>);

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 })
    ) as unknown as typeof fetch;

    const healthService = new HealthService(cfg, stores, registry);

    await healthService.getFullHealthReport(true);
    await healthService.getFullHealthReport(true);
    await healthService.getFullHealthReport(true);
    expect(failingBtcCalls).toBe(3);

    (healthService as unknown as { cachedReport: null }).cachedReport = null;
    const report4 = await healthService.getFullHealthReport(false);
    const btcProvider = report4.providers.find((p) => p.key === 'rpc_bitcoin');
    expect(btcProvider?.healthStatus).toBe('DISCONNECTED');
    expect(btcProvider?.error).toContain('cooldown active');
    expect(failingBtcCalls).toBe(3);
    expect(ethHealthCalls).toBe(4);
  });
});
