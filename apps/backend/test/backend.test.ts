import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createBackendApp } from '../src/app.js';
import { loadConfig } from '../src/config/env.js';
import { fetchProviderJson, ProviderApiError } from '../src/utils/httpClient.js';
import { scrubSecrets } from '../src/utils/logger.js';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('backend security, mainnet safety, auth rotation & provider integrations', () => {
  const { app } = createBackendApp({
    nodeEnv: 'test',
    networkEnvironment: 'testnet',
    enableMainnetTransactions: false,
    enableSwap: true,
    enableBridge: true,
    enableBuySell: true,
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
  });

  it('rejects any request containing mnemonic, seedPhrase, or privateKey', async () => {
    const res1 = await request(app)
      .post('/api/auth/wallets/metadata')
      .send({
        walletFingerprint: 'a'.repeat(64),
        label: 'Main',
        mnemonic: 'abandon abandon about',
        accounts: [],
      });
    expect(res1.status).toBe(400);
    expect(res1.body.error).toBe('NON_CUSTODIAL_VIOLATION');

    const res2 = await request(app)
      .post('/api/portfolio/summary')
      .send({
        nested: { privateKey: '0x1234' },
      });
    expect(res2.status).toBe(400);
    expect(res2.body.error).toBe('NON_CUSTODIAL_VIOLATION');
  });

  it('blocks mainnet broadcasts & mainnet swaps/bridges when ENABLE_MAINNET_TRANSACTIONS=false', async () => {
    const bcRes = await request(app).post('/api/networks/ethereum/broadcast').send({
      signedPayload: '0x02f86b0180843b9aca00',
      walletAddress: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
    });
    expect(bcRes.status).toBe(403);
    expect(bcRes.body.error).toBe('MAINNET_TRANSACTIONS_DISABLED');

    const swapRes = await request(app).post('/api/trade/swap/quote').send({
      networkId: 'ethereum',
      sellToken: 'native',
      buyToken: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      sellAmountBaseUnits: '1000000000000000000',
      takerAddress: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
      slippageBps: 50,
    });
    expect(swapRes.status).toBe(403);
    expect(swapRes.body.error).toBe('MAINNET_TRANSACTIONS_DISABLED');
  });

  it('rejects arbitrary email session issuance without verified identity', async () => {
    const loginRes = await request(app)
      .post('/api/auth/session')
      .send({ email: 'user@example.com', displayName: 'Test User' });

    expect(loginRes.status).toBe(403);
    expect(loginRes.body.error).toBe('AUTH_VERIFICATION_REQUIRED');
    expect(loginRes.body.accessToken).toBeUndefined();
    expect(loginRes.body.refreshToken).toBeUndefined();
  });

  it('rejects unverified or invalid Google ID tokens on POST /api/auth/google', async () => {
    const { vi } = await import('vitest');
    const { OAuth2Client } = await import('google-auth-library');
    const ctx = createBackendApp({
      googleClientId: 'test-google-client-id',
      adminUserIds: ['admin-1'],
      databaseUrl: '',
      redisUrl: '',
    });

    const unverifiedSpy = vi
      .spyOn(OAuth2Client.prototype, 'verifyIdToken')
      .mockResolvedValueOnce({
        getPayload: () => ({
          sub: 'google-sub-unverified',
          email: 'unverified@example.com',
          email_verified: false,
          name: 'Unverified User',
        }),
      } as never);

    try {
      const unverifiedRes = await request(ctx.app)
        .post('/api/auth/google')
        .send({ idToken: 'valid-looking-unverified-token-value' });
      expect(unverifiedRes.status).toBe(401);
      expect(unverifiedRes.body.accessToken).toBeUndefined();
      expect(unverifiedSpy).toHaveBeenCalledTimes(1);

      unverifiedSpy.mockRejectedValueOnce(new Error('Invalid Google ID token'));
      const invalidRes = await request(ctx.app)
        .post('/api/auth/google')
        .send({ idToken: 'bad-token-value-12345' });
      expect(invalidRes.status).toBe(401);
      expect(invalidRes.body.accessToken).toBeUndefined();
    } finally {
      unverifiedSpy.mockRestore();
    }
  });

  it('supports verified Google auth, refresh rotation, reuse blocking, restart rejection, and fail-closed persistence', async () => {
    const { vi } = await import('vitest');
    const { OAuth2Client } = await import('google-auth-library');
    const ctx = createBackendApp({
      googleClientId: 'test-google-client-id',
      adminUserIds: ['admin-1'],
      databaseUrl: '',
      redisUrl: '',
    });

    const verifySpy = vi
      .spyOn(OAuth2Client.prototype, 'verifyIdToken')
      .mockResolvedValue({
        getPayload: () => ({
          sub: 'google-sub-1',
          email: 'verified@example.com',
          email_verified: true,
          name: 'Verified User',
        }),
      } as never);

    try {
      const loginRes = await request(ctx.app)
        .post('/api/auth/google')
        .send({ idToken: 'verified-google-id-token' });
      expect(loginRes.status).toBe(200);
      expect(loginRes.body.accessToken).toBeTruthy();
      expect(loginRes.body.refreshToken).toBeTruthy();

      const firstRefresh = loginRes.body.refreshToken as string;
      const rotateRes = await request(ctx.app)
        .post('/api/auth/refresh')
        .send({ refreshToken: firstRefresh });
      expect(rotateRes.status).toBe(200);
      expect(rotateRes.body.refreshToken).toBeTruthy();
      expect(rotateRes.body.refreshToken).not.toBe(firstRefresh);

      // Reusing rotated refresh token must fail
      const reuseRes = await request(ctx.app)
        .post('/api/auth/refresh')
        .send({ refreshToken: firstRefresh });
      expect(reuseRes.status).toBe(401);
      expect(reuseRes.body.error).toBe('TOKEN_REVOKED');

      // Simulated process restart with fresh backend app must reject unpersisted token
      const restartedCtx = createBackendApp({
        googleClientId: 'test-google-client-id',
        jwtSecret: ctx.config.jwtSecret,
        jwtRefreshSecret: ctx.config.jwtRefreshSecret,
        encryptionPepper: ctx.config.encryptionPepper,
        databaseUrl: '',
        redisUrl: '',
      });
      const restartRefresh = await request(restartedCtx.app)
        .post('/api/auth/refresh')
        .send({ refreshToken: rotateRes.body.refreshToken });
      expect(restartRefresh.status).toBe(401);
      expect(restartRefresh.body.error).toBe('TOKEN_REVOKED');

      // Simulated PostgreSQL failure must fail closed (503) rather than trusting revoked/stale tokens
      (ctx.stores.db as unknown as { pool: object | null }).pool = {};
      const dbSpy = vi
        .spyOn(ctx.stores.db, 'query')
        .mockRejectedValueOnce(new Error('DB connection lost'));
      const dbFailureRes = await request(ctx.app)
        .post('/api/auth/refresh')
        .send({ refreshToken: rotateRes.body.refreshToken });
      expect(dbFailureRes.status).toBe(503);
      expect(dbFailureRes.body.error).toBe('PERSISTENCE_UNAVAILABLE');
      dbSpy.mockRestore();
      (ctx.stores.db as unknown as { pool: object | null }).pool = null;

      // Simulated Redis failure must fail closed (503) rather than bypassing revocation checks
      const redisConfiguredSpy = vi
        .spyOn(ctx.stores.cache, 'isConfigured', 'get')
        .mockReturnValue(true);
      const redisGetSpy = vi
        .spyOn(ctx.stores.cache, 'getStrict')
        .mockRejectedValueOnce(new Error('Redis timeout'));
      const redisFailureRes = await request(ctx.app)
        .post('/api/auth/refresh')
        .send({ refreshToken: rotateRes.body.refreshToken });
      expect(redisFailureRes.status).toBe(503);
      expect(redisFailureRes.body.error).toBe('PERSISTENCE_UNAVAILABLE');
      redisGetSpy.mockRestore();
      redisConfiguredSpy.mockRestore();

      // Logout revokes the active refresh token
      const logoutRes = await request(ctx.app)
        .post('/api/auth/logout')
        .send({ refreshToken: rotateRes.body.refreshToken });
      expect(logoutRes.status).toBe(200);
      expect(logoutRes.body.revoked).toBe(true);

      const postLogoutRefresh = await request(ctx.app)
        .post('/api/auth/refresh')
        .send({ refreshToken: rotateRes.body.refreshToken });
      expect(postLogoutRefresh.status).toBe(401);
      expect(postLogoutRefresh.body.error).toBe('TOKEN_REVOKED');
    } finally {
      verifySpy.mockRestore();
    }
  });

  it('protects GET /api/security/audit-logs with JWT auth, user isolation, IP omission, and admin access', async () => {
    const { vi } = await import('vitest');
    const jwt = (await import('jsonwebtoken')).default;
    const { OAuth2Client } = await import('google-auth-library');
    const ctx = createBackendApp({
      googleClientId: 'test-google-client-id',
      adminUserIds: ['admin-1'],
      databaseUrl: '',
      redisUrl: '',
    });

    const unauthRes = await request(ctx.app).get('/api/security/audit-logs');
    expect(unauthRes.status).toBe(401);

    const verifySpy = vi.spyOn(OAuth2Client.prototype, 'verifyIdToken');
    try {
      verifySpy.mockResolvedValueOnce({
        getPayload: () => ({
          sub: 'sub-user-a',
          email: 'usera@example.com',
          email_verified: true,
          name: 'User A',
        }),
      } as never);
      const loginA = await request(ctx.app)
        .post('/api/auth/google')
        .send({ idToken: 'verified-google-id-token-user-a' });
      expect(loginA.status).toBe(200);
      const tokenA = loginA.body.accessToken as string;
      const userAId = (jwt.decode(tokenA) as { sub: string }).sub;

      verifySpy.mockResolvedValueOnce({
        getPayload: () => ({
          sub: 'sub-user-b',
          email: 'userb@example.com',
          email_verified: true,
          name: 'User B',
        }),
      } as never);
      const loginB = await request(ctx.app)
        .post('/api/auth/google')
        .send({ idToken: 'verified-google-id-token-user-b' });
      expect(loginB.status).toBe(200);
      const tokenB = loginB.body.accessToken as string;
      const userBId = (jwt.decode(tokenB) as { sub: string }).sub;

      const userALogsRes = await request(ctx.app)
        .get('/api/security/audit-logs')
        .set('Authorization', `Bearer ${tokenA}`);
      expect(userALogsRes.status).toBe(200);
      expect(Array.isArray(userALogsRes.body.logs)).toBe(true);
      expect(userALogsRes.body.logs.length).toBeGreaterThan(0);
      for (const entry of userALogsRes.body.logs as Array<Record<string, unknown>>) {
        expect(entry.userId).toBe(userAId);
        expect(entry.ipAddress).toBeUndefined();
      }

      const crossUserRes = await request(ctx.app)
        .get(`/api/security/audit-logs?userId=${encodeURIComponent(userBId)}`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(crossUserRes.status).toBe(403);

      // Untrusted JWT claiming role='admin' outside server allowlist must NOT gain admin access
      const untrustedAdminClaimToken = jwt.sign(
        { sub: userAId, email: 'usera@example.com', provider: 'google', role: 'admin' },
        ctx.config.jwtSecret,
        { expiresIn: '15m' }
      );
      const deniedClaimRes = await request(ctx.app)
        .get(`/api/security/audit-logs?userId=${encodeURIComponent(userBId)}`)
        .set('Authorization', `Bearer ${untrustedAdminClaimToken}`);
      expect(deniedClaimRes.status).toBe(403);

      const adminToken = jwt.sign(
        { sub: 'admin-1', email: 'admin@example.com', provider: 'google', role: 'admin' },
        ctx.config.jwtSecret,
        { expiresIn: '15m' }
      );
      const adminRes = await request(ctx.app)
        .get(`/api/security/audit-logs?userId=${encodeURIComponent(userBId)}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(adminRes.status).toBe(200);
      expect(adminRes.body.logs.length).toBeGreaterThan(0);
      for (const entry of adminRes.body.logs as Array<Record<string, unknown>>) {
        expect(entry.userId).toBe(userBId);
        expect(entry.ipAddress).toBeUndefined();
      }
    } finally {
      verifySpy.mockRestore();
    }
  });

  it('protects /api/market/alerts with authentication, user scoping, strict body validation, and IDOR rejection', async () => {
    const jwt = (await import('jsonwebtoken')).default;
    const ctx = createBackendApp({ databaseUrl: '', redisUrl: '' });

    const unauthGet = await request(ctx.app).get('/api/market/alerts');
    expect(unauthGet.status).toBe(401);

    const unauthPost = await request(ctx.app).post('/api/market/alerts').send({
      coinId: 'bitcoin',
      symbol: 'BTC',
      targetPriceUsd: 100000,
      condition: 'above',
    });
    expect(unauthPost.status).toBe(401);

    const unauthDelete = await request(ctx.app)
      .delete('/api/market/alerts/00000000-0000-4000-8000-000000000001');
    expect(unauthDelete.status).toBe(401);

    const tokenA = jwt.sign(
      { sub: 'user-market-a', email: 'ma@example.com', provider: 'google', role: 'user' },
      ctx.config.jwtSecret,
      { expiresIn: '15m' }
    );
    const tokenB = jwt.sign(
      { sub: 'user-market-b', email: 'mb@example.com', provider: 'google', role: 'user' },
      ctx.config.jwtSecret,
      { expiresIn: '15m' }
    );

    // Reject client-supplied owner/userId fields
    const extraFieldRes = await request(ctx.app)
      .post('/api/market/alerts')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        coinId: 'bitcoin',
        symbol: 'BTC',
        targetPriceUsd: 100000,
        condition: 'above',
        userId: 'user-market-b',
      });
    expect(extraFieldRes.status).toBe(400);

    // User B creates an alert
    const createB = await request(ctx.app)
      .post('/api/market/alerts')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        coinId: 'ethereum',
        symbol: 'ETH',
        targetPriceUsd: 4000,
        condition: 'above',
      });
    expect(createB.status).toBe(201);
    expect(createB.body.alert?.id).toBeTruthy();
    const alertBId = createB.body.alert.id as string;

    // User A cannot see User B's alert
    const listA = await request(ctx.app)
      .get('/api/market/alerts')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(listA.status).toBe(200);
    expect(listA.body.alerts).toEqual([]);

    // User B can see User B's alert
    const listB = await request(ctx.app)
      .get('/api/market/alerts')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(listB.status).toBe(200);
    expect(listB.body.alerts.some((a: { id: string }) => a.id === alertBId)).toBe(true);

    // User A cannot delete User B's alert (IDOR)
    const idorDelete = await request(ctx.app)
      .delete(`/api/market/alerts/${alertBId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(idorDelete.status).toBe(403);

    // User B can delete own alert
    const deleteB = await request(ctx.app)
      .delete(`/api/market/alerts/${alertBId}`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(deleteB.status).toBe(200);
  });

  it('scrubs secrets, hyphenated api-key params, Alchemy v2 keys, and 64-hex private keys from log output', () => {
    const scrubbed = scrubSecrets({
      apiKey: 'super-secret-key',
      url: 'https://eth.example.com?apikey=mykey123',
      heliusUrl: 'https://devnet.helius-rpc.com/?api-key=helius-secret-abc&extra=1',
      alchemyUrl: 'https://eth-sepolia.g.alchemy.com/v2/alch_rQL21TestSecretKey99',
      payload: 'key 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa leaked',
    }) as Record<string, string>;

    expect(scrubbed.apiKey).toBe('[REDACTED]');
    expect(scrubbed.url).toContain('apikey=[REDACTED]');
    expect(scrubbed.heliusUrl).toContain('api-key=[REDACTED]');
    expect(scrubbed.heliusUrl).not.toContain('helius-secret-abc');
    expect(scrubbed.alchemyUrl).toContain('/v2/[REDACTED]');
    expect(scrubbed.alchemyUrl).not.toContain('alch_rQL21TestSecretKey99');
    expect(scrubbed.payload).toContain('0x[REDACTED_HEX_64]');
  });

  it('enforces independent high-entropy JWT & encryption pepper in production config', () => {
    const prevEnv = process.env.NODE_ENV;
    const prevJwt = process.env.JWT_SECRET;
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 'short-weak';
    expect(() => loadConfig()).toThrow(/SECURITY FATAL/);
    process.env.NODE_ENV = prevEnv;
    if (prevJwt !== undefined) process.env.JWT_SECRET = prevJwt;
    else delete process.env.JWT_SECRET;
  });

  it('parses CoinGecko prices, 0x swap quotes, LI.FI bridge quotes, and Transak/MoonPay sessions cleanly when enabled', async () => {
    const prodApp = createBackendApp({
      nodeEnv: 'test',
      networkEnvironment: 'mainnet',
      enableMainnetTransactions: true,
      enableSwap: true,
      enableBridge: true,
      enableBuySell: true,
      zeroxApiKey: 'test-0x-key',
      transakApiKey: 'test-transak-key',
      transakApiSecret: 'test-transak-secret',
      moonpayApiKey: 'pk_test_moonpay',
      moonpaySecretKey: 'sk_test_moonpay',
      moonpayWebhookSecret: 'whsec_test_moonpay',
      databaseUrl: '',
      redisUrl: '',
      rpc: {
        bitcoin: { primaryUrl: 'https://mock-esplora.example.com/api' },
      },
    }).app;

    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes('api.coingecko.com/api/v3/simple/price')) {
        return new Response(
          JSON.stringify({
            bitcoin: { usd: 95000, inr: 8000000, usd_24h_change: 2.5 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('api.0x.org/swap/allowance-holder/quote')) {
        return new Response(
          JSON.stringify({
            sellAmount: '1000000000000000000',
            buyAmount: '3200000000',
            minBuyAmount: '3184000000',
            estimatedPriceImpact: '0.02',
            issues: { allowance: { spender: '0x000000000022D473030F116dDEE9F6B43aC78BA3' } },
            route: { fills: [{ source: 'Uniswap_V3', proportionBps: 10000 }] },
            transaction: { to: '0x1111', data: '0xabcd', value: '1000000000000000000', gas: '180000' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('li.quest/v1/quote')) {
        return new Response(
          JSON.stringify({
            id: 'lifi-route-1',
            tool: 'stargate',
            action: { fromToken: { symbol: 'USDC' }, toToken: { symbol: 'USDC' }, fromAmount: '10000000' },
            estimate: {
              toAmount: '9980000',
              toAmountMin: '9930000',
              executionDuration: 120,
              feeCosts: [{ amountUSD: '0.15' }],
              gasCosts: [{ amountUSD: '1.10' }],
            },
            transactionRequest: { to: '0x2222', data: '0x1234', value: '0x0', chainId: 1 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/partners/api/v2/refresh-token')) {
        return new Response(
          JSON.stringify({ data: { accessToken: 'transak_partner_jwt_token', expiresAt: 9999999999 } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/v2/currencies/fiat-currencies')) {
        return new Response(
          JSON.stringify({ response: [{ symbol: 'USD', isAllowed: true }, { symbol: 'INR', isAllowed: true }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/v2/auth/session')) {
        return new Response(
          JSON.stringify({ data: { widgetUrl: 'https://global-stg.transak.com?sessionId=abc123' } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const priceRes = await request(prodApp).get('/api/market/prices?ids=bitcoin');
    expect(priceRes.status).toBe(200);
    expect(priceRes.body.data.bitcoin.usd).toBe(95000);
    expect(priceRes.body.data.bitcoin.inr).toBe(8000000);

    const swapRes = await request(prodApp).post('/api/trade/swap/quote').send({
      networkId: 'ethereum',
      sellToken: 'native',
      buyToken: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      sellAmountBaseUnits: '1000000000000000000',
      takerAddress: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
      slippageBps: 50,
    });
    expect(swapRes.status).toBe(200);
    expect(swapRes.body.status).toBe('ok');
    expect(swapRes.body.data.provider).toBe('0x');
    expect(swapRes.body.data.buyAmountBaseUnits).toBe('3200000000');

    const approvalRes = await request(prodApp).post('/api/trade/swap/approval-tx').send({
      tokenAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      spenderAddress: '0x000000000022D473030F116dDEE9F6B43aC78BA3',
      amountBaseUnits: '1000000',
    });
    expect(approvalRes.status).toBe(200);
    expect(approvalRes.body.approvalTx.data.startsWith('0x095ea7b3')).toBe(true);

    const bridgeRes = await request(prodApp).post('/api/trade/bridge/quote').send({
      fromNetworkId: 'ethereum',
      toNetworkId: 'arbitrum',
      fromTokenAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      toTokenAddress: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
      fromAmountBaseUnits: '10000000',
      fromAddress: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
      toAddress: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
      slippage: 0.005,
    });
    expect(bridgeRes.status).toBe(200);
    expect(bridgeRes.body.status).toBe('ok');
    expect(bridgeRes.body.data.toolName).toBe('stargate');
    expect(bridgeRes.body.data.feeCostsUsd).toBe('0.15');

    const transakRes = await request(prodApp).post('/api/trade/fiat/session').send({
      mode: 'buy',
      provider: 'transak',
      fiatCurrency: 'INR',
      fiatAmount: 5000,
      cryptoCurrency: 'ETH',
      networkId: 'ethereum',
      walletAddress: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
    });
    expect(transakRes.status).toBe(200);
    expect(transakRes.body.configured).toBe(true);
    expect(transakRes.body.inrSupported).toBe(true);
    expect(transakRes.body.widgetUrl).toContain('global-stg.transak.com');

    const moonpayRes = await request(prodApp).post('/api/trade/fiat/session').send({
      mode: 'buy',
      provider: 'moonpay',
      fiatCurrency: 'USD',
      fiatAmount: 100,
      cryptoCurrency: 'ETH',
      networkId: 'ethereum',
      walletAddress: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
    });
    expect(moonpayRes.status).toBe(200);
    expect(moonpayRes.body.widgetUrl).toContain('signature=');

    // MoonPay Webhook signature verification
    const webhookBody = { type: 'transaction_created', data: { id: 'mp_1' } };
    const ts = '1700000000';
    const sig = crypto
      .createHmac('sha256', 'whsec_test_moonpay')
      .update(`${ts}.${JSON.stringify(webhookBody)}`)
      .digest('hex');

    const whOk = await request(prodApp)
      .post('/api/trade/fiat/moonpay-webhook')
      .set('Moonpay-Signature-V2', `t=${ts},s=${sig}`)
      .send(webhookBody);
    expect(whOk.status).toBe(200);

    const whBad = await request(prodApp)
      .post('/api/trade/fiat/moonpay-webhook')
      .set('Moonpay-Signature-V2', `t=${ts},s=deadbeef`)
      .send(webhookBody);
    expect(whBad.status).toBe(401);
  });

  it('enforces mainnet safety across EVM/Bitcoin/Solana tx prep, swap/approval, bridge endpoints, and unknown networks', async () => {
    const strictTestnetCtx = createBackendApp({
      nodeEnv: 'test',
      networkEnvironment: 'testnet',
      enableMainnetTransactions: false,
      enableSwap: false,
      enableBridge: false,
      databaseUrl: '',
      redisUrl: '',
    });

    const evmPrepMainnet = await request(strictTestnetCtx.app)
      .post('/api/networks/ethereum/prepare/evm')
      .send({
        from: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
        to: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
        amountFormatted: '0.01',
      });
    expect(evmPrepMainnet.status).toBe(403);
    expect(evmPrepMainnet.body.error).toBe('MAINNET_TRANSACTIONS_DISABLED');

    const btcPrepMainnet = await request(strictTestnetCtx.app)
      .post('/api/networks/bitcoin/prepare/bitcoin')
      .send({
        fromAddress: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu',
        toAddress: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu',
        amountSats: 10000,
        satPerVByte: 5,
      });
    expect(btcPrepMainnet.status).toBe(403);
    expect(btcPrepMainnet.body.error).toBe('MAINNET_TRANSACTIONS_DISABLED');

    const solPrepMainnet = await request(strictTestnetCtx.app)
      .post('/api/networks/solana/prepare/solana')
      .send({
        fromAddress: '11111111111111111111111111111111',
        toAddress: '11111111111111111111111111111111',
        lamports: 100000,
      });
    expect(solPrepMainnet.status).toBe(403);
    expect(solPrepMainnet.body.error).toBe('MAINNET_TRANSACTIONS_DISABLED');

    // Unknown and family-mismatched networks rejected with 400
    const unknownPrep = await request(strictTestnetCtx.app)
      .post('/api/networks/unknown-chain/prepare/evm')
      .send({
        from: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
        to: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
        amountFormatted: '0.01',
      });
    expect(unknownPrep.status).toBe(400);
    expect(unknownPrep.body.error).toBe('UNSUPPORTED_NETWORK');

    const wrongFamilyPrep = await request(strictTestnetCtx.app)
      .post('/api/networks/bitcoin/prepare/evm')
      .send({
        from: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
        to: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
        amountFormatted: '0.01',
      });
    expect(wrongFamilyPrep.status).toBe(400);
    expect(wrongFamilyPrep.body.error).toBe('INVALID_NETWORK_FAMILY');

    const unknownBroadcast = await request(strictTestnetCtx.app)
      .post('/api/networks/fakechain/broadcast')
      .send({ signedPayload: '0x02deadbeef1234' });
    expect(unknownBroadcast.status).toBe(400);
    expect(unknownBroadcast.body.error).toBe('UNSUPPORTED_NETWORK');

    // Mainnet swap & approval checks even when ENABLE_SWAP=false
    const swapMainnetDisabledFlag = await request(strictTestnetCtx.app)
      .post('/api/trade/swap/quote')
      .send({
        networkId: 'ethereum',
        sellToken: 'native',
        buyToken: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
        sellAmountBaseUnits: '1000000000000000000',
        takerAddress: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
      });
    expect(swapMainnetDisabledFlag.status).toBe(403);
    expect(swapMainnetDisabledFlag.body.error).toBe('MAINNET_TRANSACTIONS_DISABLED');

    const approvalNoNetwork = await request(strictTestnetCtx.app)
      .post('/api/trade/swap/approval-tx')
      .send({
        tokenAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
        spenderAddress: '0x000000000022D473030F116dDEE9F6B43aC78BA3',
        amountBaseUnits: '1000000',
      });
    expect(approvalNoNetwork.status).toBe(403);

    const approvalSepolia = await request(strictTestnetCtx.app)
      .post('/api/trade/swap/approval-tx')
      .send({
        networkId: 'sepolia',
        tokenAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
        spenderAddress: '0x000000000022D473030F116dDEE9F6B43aC78BA3',
        amountBaseUnits: '1000000',
      });
    expect(approvalSepolia.status).toBe(200);

    // Bridge checks both fromNetworkId & toNetworkId regardless of ENABLE_BRIDGE
    const bridgeDestMainnet = await request(strictTestnetCtx.app)
      .post('/api/trade/bridge/quote')
      .send({
        fromNetworkId: 'sepolia',
        toNetworkId: 'ethereum',
        fromTokenAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
        toTokenAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
        fromAmountBaseUnits: '1000000',
        fromAddress: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
        toAddress: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
      });
    expect(bridgeDestMainnet.status).toBe(403);
    expect(bridgeDestMainnet.body.error).toBe('MAINNET_TRANSACTIONS_DISABLED');

    const unknownBridgeStatus = await request(strictTestnetCtx.app).get(
      '/api/trade/bridge/status?txHash=0x1234&fromChainId=999999&toChainId=1'
    );
    expect(unknownBridgeStatus.status).toBe(400);
    expect(unknownBridgeStatus.body.error).toBe('UNSUPPORTED_NETWORK');

    // Non-production testnet defaults never silently fall back to mainnet
    const cfg = loadConfig();
    if (cfg.networkEnvironment === 'testnet') {
      expect(cfg.enableMainnetTransactions).toBe(false);
      expect(cfg.btcNetwork).toBe('testnet');
      expect(cfg.solanaNetwork).toBe('devnet');
    }
  });

  it('handles provider timeouts, rate limits (429), and invalid API keys (401) in Health Dashboard', async () => {
    const healthApp = createBackendApp({
      nodeEnv: 'test',
      zeroxApiKey: 'bad-key',
      etherscanV2ApiKey: 'bad-etherscan-key',
      databaseUrl: '',
      redisUrl: '',
      rpc: { bitcoin: { primaryUrl: 'https://mock-esplora.example.com/api' } },
    }).app;

    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes('api.0x.org')) {
        return new Response('Unauthorized', { status: 401 });
      }
      if (url.includes('api.coingecko.com')) {
        return new Response('Too many requests', { status: 429 });
      }
      if (url.includes('api.etherscan.io')) {
        throw new Error('Request timed out');
      }
      if (url.includes('li.quest')) {
        return new Response(JSON.stringify({ chains: [] }), { status: 200 });
      }
      if (url.includes('mock-esplora')) {
        if (url.includes('/block-height/0')) {
          return new Response('000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f', { status: 200 });
        }
        return new Response('870000', { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const healthRes = await request(healthApp).get('/api/health');
    expect(healthRes.status).toBe(200);
    const providers = healthRes.body.providers as Array<{ key: string; healthStatus: string }>;
    const byKey = Object.fromEntries(providers.map((p) => [p.key, p.healthStatus]));

    expect(byKey.zerox).toBe('ERROR');
    expect(byKey.coingecko).toBe('RATE LIMITED');
    expect(byKey.etherscan).toBe('DISCONNECTED');
    expect(byKey.lifi).toBe('CONNECTED');
    expect(byKey.oneinch).toBe('NOT CONFIGURED');
    expect(byKey.postgresql).toBe('NOT CONFIGURED');
    expect(byKey.redis).toBe('NOT CONFIGURED');
  });

  it('probes Helius Devnet in testnet mode and never exposes API keys in /api/health responses', async () => {
    const devnetGenesis = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
    const heliusSecret = 'helius-super-secret-value-999';
    const alchemySecret = 'alch_superSecretValue999';
    const requestedUrls: string[] = [];

    const testnetHealthApp = createBackendApp({
      nodeEnv: 'test',
      networkEnvironment: 'testnet',
      enableMainnetTransactions: false,
      databaseUrl: '',
      redisUrl: '',
      heliusApiKey: heliusSecret,
      alchemyApiKey: alchemySecret,
      rpc: {
        'solana-devnet': {
          primaryUrl: `https://devnet.helius-rpc.com/?api-key=${heliusSecret}`,
          backupUrl: 'https://api.devnet.solana.com',
          heliusApiKey: heliusSecret,
        },
        sepolia: {
          primaryUrl: `https://eth-sepolia.g.alchemy.com/v2/${alchemySecret}`,
          expectedChainId: 11155111,
          alchemyApiKey: alchemySecret,
        },
      },
    }).app;

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes('api-devnet.helius-rpc.com')) {
        return new Response('[]', { status: 200 });
      }
      if (url.includes('api-mainnet.helius-rpc.com')) {
        throw new Error('Must NOT probe mainnet Helius in testnet mode');
      }
      if (url.includes('devnet.helius-rpc.com')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        const result = body.method === 'getGenesisHash' ? devnetGenesis : 123456;
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), { status: 200 });
      }
      if (url.includes('alchemy.com')) {
        throw new Error(`Fetch failed for https://eth-sepolia.g.alchemy.com/v2/${alchemySecret}`);
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const healthRes = await request(testnetHealthApp).get('/api/health');
    expect(healthRes.status).toBe(200);
    const serialized = JSON.stringify(healthRes.body);
    expect(serialized).not.toContain(heliusSecret);
    expect(serialized).not.toContain(alchemySecret);

    expect(requestedUrls.some((u) => u.includes('api-devnet.helius-rpc.com'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('api-mainnet.helius-rpc.com'))).toBe(false);

    const providers = healthRes.body.providers as Array<{
      key: string;
      healthStatus: string;
      endpointMasked?: string;
    }>;
    const byKey = Object.fromEntries(providers.map((p) => [p.key, p]));
    expect(byKey.helius?.healthStatus).toBe('CONNECTED');
    expect(byKey['rpc_solana-devnet']?.healthStatus).toBe('CONNECTED');
    expect(byKey.solana_rpc?.healthStatus).toBe('CONNECTED');
    expect(byKey['rpc_solana-devnet']?.endpointMasked).toBe('https://devnet.helius-rpc.com/***');
  });

  it('wires all 6 Alchemy EVM Mainnets and Helius Solana Mainnet in loadConfig(), caches portfolio cleanly, and keeps Mainnet writes blocked', async () => {
    const { vi } = await import('vitest');
    const envKeys = [
      'NODE_ENV',
      'NETWORK_ENVIRONMENT',
      'ENABLE_MAINNET_TRANSACTIONS',
      'ALCHEMY_API_KEY',
      'HELIUS_API_KEY',
      'ETH_MAINNET_RPC_URL',
      'BSC_MAINNET_RPC_URL',
      'POLYGON_MAINNET_RPC_URL',
      'ARBITRUM_MAINNET_RPC_URL',
      'OPTIMISM_MAINNET_RPC_URL',
      'AVALANCHE_MAINNET_RPC_URL',
      'SOLANA_MAINNET_RPC_URL',
      'SOLANA_DEVNET_RPC_URL',
    ] as const;
    const savedEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));

    try {
      for (const k of envKeys) {
        delete process.env[k];
      }
      process.env.NODE_ENV = 'test';
      process.env.NETWORK_ENVIRONMENT = 'testnet';
      process.env.ENABLE_MAINNET_TRANSACTIONS = 'false';
      process.env.ALCHEMY_API_KEY = 'alch_test_unit_key';
      process.env.HELIUS_API_KEY = 'helius_test_unit_key';

      const cfg = loadConfig();
      expect(cfg.rpc.ethereum?.primaryUrl).toContain('eth-mainnet.g.alchemy.com');
      expect(cfg.rpc.bsc?.primaryUrl).toContain('bnb-mainnet.g.alchemy.com');
      expect(cfg.rpc.polygon?.primaryUrl).toContain('polygon-mainnet.g.alchemy.com');
      expect(cfg.rpc.arbitrum?.primaryUrl).toContain('arb-mainnet.g.alchemy.com');
      expect(cfg.rpc.optimism?.primaryUrl).toContain('opt-mainnet.g.alchemy.com');
      expect(cfg.rpc.avalanche?.primaryUrl).toContain('avax-mainnet.g.alchemy.com');
      expect(cfg.rpc.solana?.primaryUrl).toContain('mainnet.helius-rpc.com');
      expect(cfg.rpc['solana-devnet']?.primaryUrl).toContain('devnet.helius-rpc.com');
      expect(cfg.enableMainnetTransactions).toBe(false);

      // Explicit per-network RPC URL overrides take precedence over key-derived templates
      process.env.SOLANA_MAINNET_RPC_URL = 'https://solana-mainnet.g.alchemy.com/v2/alch_test_unit_key';
      const overrideCfg = loadConfig();
      expect(overrideCfg.rpc.solana?.primaryUrl).toBe(
        'https://solana-mainnet.g.alchemy.com/v2/alch_test_unit_key'
      );
    } finally {
      for (const k of envKeys) {
        const prev = savedEnv[k];
        if (prev === undefined) {
          delete process.env[k];
        } else {
          process.env[k] = prev;
        }
      }
    }

    // Verify all 8 Mainnets allow read-only /balances without enabling Mainnet transactions, while /prepare & /broadcast stay 403
    const ctx = createBackendApp({
      nodeEnv: 'test',
      networkEnvironment: 'testnet',
      enableMainnetTransactions: false,
      databaseUrl: '',
      redisUrl: '',
      alchemyApiKey: 'alch_test_mainnet_only',
      heliusApiKey: 'helius_test_mainnet_only',
      rpc: {
        ethereum: { primaryUrl: 'https://eth-mainnet.g.alchemy.com/v2/alch_test_mainnet_only', expectedChainId: 1, maxRetries: 0 },
        bsc: { primaryUrl: 'https://bnb-mainnet.g.alchemy.com/v2/alch_test_mainnet_only', expectedChainId: 56, maxRetries: 0 },
        polygon: { primaryUrl: 'https://polygon-mainnet.g.alchemy.com/v2/alch_test_mainnet_only', expectedChainId: 137, maxRetries: 0 },
        arbitrum: { primaryUrl: 'https://arb-mainnet.g.alchemy.com/v2/alch_test_mainnet_only', expectedChainId: 42161, maxRetries: 0 },
        optimism: { primaryUrl: 'https://opt-mainnet.g.alchemy.com/v2/alch_test_mainnet_only', expectedChainId: 10, maxRetries: 0 },
        avalanche: { primaryUrl: 'https://avax-mainnet.g.alchemy.com/v2/alch_test_mainnet_only', expectedChainId: 43114, maxRetries: 0 },
        bitcoin: { primaryUrl: 'https://blockstream.info/api', backupUrl: 'https://mempool.space/api', maxRetries: 0 },
        solana: { primaryUrl: 'https://mainnet.helius-rpc.com/?api-key=helius_test_mainnet_only', heliusApiKey: 'helius_test_mainnet_only' },
      },
    });

    const chainMap: Record<string, string> = {
      'eth-mainnet': '0x1',
      'bnb-mainnet': '0x38',
      'polygon-mainnet': '0x89',
      'arb-mainnet': '0xa4b1',
      'opt-mainnet': '0xa',
      'avax-mainnet': '0xa86a',
    };

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input);
      if (url.includes('blockstream.info') || url.includes('mempool.space')) {
        if (url.endsWith('/block-height/0')) {
          return new Response('000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f', { status: 200 });
        }
        return new Response(
          JSON.stringify({ address: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', chain_stats: { funded_txo_sum: 0, spent_txo_sum: 0, tx_count: 0 }, mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('helius-rpc.com')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        if (body.method === 'getGenesisHash') {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' }), { status: 200 });
        }
        if (body.method === 'getBalance') {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { context: { slot: 1 }, value: 0 } }), { status: 200 });
        }
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { context: { slot: 1 }, value: [] } }), { status: 200 });
      }
      if (url.includes('alchemy.com')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        const slug = Object.keys(chainMap).find((k) => url.includes(k)) ?? 'eth-mainnet';
        if (body.method === 'eth_chainId') {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: chainMap[slug] }), { status: 200 });
        }
        if (body.method === 'alchemy_getTokenBalances') {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tokenBalances: [] } }), { status: 200 });
        }
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: '0x0' }), { status: 200 });
      }
      if (url.includes('coingecko.com')) {
        return new Response(JSON.stringify({ bitcoin: { usd: 90000, inr: 7500000, usd_24h_change: 1 } }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const portRes = await request(ctx.app).post('/api/portfolio/summary').send({
      evmAddress: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
      bitcoinAddress: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu',
      solanaAddress: '11111111111111111111111111111111',
    });
    expect(portRes.status).toBe(200);
    expect(portRes.body.networkStatuses).toHaveLength(8);
    expect(portRes.body.networkStatuses.every((n: { status: string }) => n.status === 'ok')).toBe(true);

    const bscPrepBlocked = await request(ctx.app).post('/api/networks/bsc/prepare/evm').send({
      from: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
      to: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
      amountFormatted: '0.01',
    });
    expect(bscPrepBlocked.status).toBe(403);
    expect(bscPrepBlocked.body.error).toBe('MAINNET_TRANSACTIONS_DISABLED');
  });

  it('redacts Alchemy, Infura, QuickNode, userinfo, and query secrets without over-redacting tx hashes or addresses', () => {
    const txHash = '0x' + 'cd'.repeat(32);
    const evmAddr = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
    const btcAddr = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
    const solAddr = '11111111111111111111111111111111';

    const scrubbed = scrubSecrets({
      alchemy: 'https://eth-mainnet.g.alchemy.com/v2/alch_secretKey_9988',
      infura: 'https://mainnet.infura.io/v3/infuraProjectId_99887766',
      quicknode: 'https://bold-sun.quiknode.pro/qnSecretToken_11223344/',
      userinfo: 'https://rpcuser:rpcpass123@node.example.com/rpc?token=tokSecret',
      authHeader: 'Authorization: Bearer bearerSecretValue999',
      txHash,
      evmAddr,
      btcAddr,
      solAddr,
      txLog: `Confirmed tx ${txHash} for ${evmAddr}`,
    }) as Record<string, string>;

    expect(scrubbed.alchemy).toBe('https://eth-mainnet.g.alchemy.com/v2/[REDACTED]');
    expect(scrubbed.infura).toBe('https://mainnet.infura.io/v3/[REDACTED]');
    expect(scrubbed.quicknode).toBe('https://bold-sun.quiknode.pro/[REDACTED]/');
    expect(scrubbed.userinfo).toBe('https://[REDACTED]@node.example.com/rpc?token=[REDACTED]');
    expect(scrubbed.authHeader).toBe('Authorization: [REDACTED]');
    expect(scrubbed.txHash).toBe(txHash);
    expect(scrubbed.evmAddr).toBe(evmAddr);
    expect(scrubbed.btcAddr).toBe(btcAddr);
    expect(scrubbed.solAddr).toBe(solAddr);
    expect(scrubbed.txLog).toBe(`Confirmed tx ${txHash} for ${evmAddr}`);
  });

  it('sanitizes ProviderApiError upstream response bodies/URLs and Express HTTP 500 error responses', async () => {
    // 1. HTML upstream error body is never embedded in ProviderApiError
    globalThis.fetch = vi.fn(async () => {
      return new Response('<html><body>Secret upstream stack trace api-key=leakedKey</body></html>', {
        status: 502,
        headers: { 'Content-Type': 'text/html' },
      });
    }) as typeof fetch;

    let htmlErr: unknown;
    try {
      await fetchProviderJson('https://provider.example.com/v3/secretProj99?api-key=secretQuery99', {
        providerName: 'TestProvider',
        retries: 0,
      });
    } catch (e) {
      htmlErr = e;
    }
    expect(htmlErr).toBeInstanceOf(ProviderApiError);
    expect((htmlErr as ProviderApiError).statusCode).toBe(502);
    expect((htmlErr as Error).message).toBe('TestProvider HTTP 502');
    expect((htmlErr as Error).message).not.toContain('<html>');
    expect((htmlErr as Error).message).not.toContain('leakedKey');

    // 2. JSON upstream error body preserves safe message while masking embedded URLs/credentials
    globalThis.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          code: 'UPSTREAM_ERR',
          message: 'Failed calling https://user:pass@mainnet.infura.io/v3/infuraLeak99?key=abc',
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    let jsonErr: unknown;
    try {
      await fetchProviderJson('https://provider.example.com/api', {
        providerName: 'TestProvider',
        retries: 0,
      });
    } catch (e) {
      jsonErr = e;
    }
    expect(jsonErr).toBeInstanceOf(ProviderApiError);
    expect((jsonErr as Error).message).toContain('UPSTREAM_ERR');
    expect((jsonErr as Error).message).toContain('mainnet.infura.io/[REDACTED]');
    expect((jsonErr as Error).message).not.toContain('infuraLeak99');
    expect((jsonErr as Error).message).not.toContain('pass');

    // 3. Express HTTP 500 handler scrubs secrets and raw URLs in dev/test and hides details in prod
    const devCtx = createBackendApp({ nodeEnv: 'development', databaseUrl: '', redisUrl: '' });
    vi.spyOn(devCtx.registry, 'get').mockImplementationOnce(() => {
      throw new Error(
        'Upstream crash at https://user:pw@eth-mainnet.g.alchemy.com/v2/alchSecret99?api-key=leak99'
      );
    });
    const dev500 = await request(devCtx.app)
      .post('/api/security/verify-address')
      .send({ networkId: 'ethereum', address: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94' });
    expect(dev500.status).toBe(500);
    expect(dev500.body.error).toBe('INTERNAL_ERROR');
    expect(dev500.body.message).toContain('eth-mainnet.g.alchemy.com/[REDACTED]');
    expect(dev500.body.message).not.toContain('alchSecret99');
    expect(dev500.body.message).not.toContain('leak99');
    expect(dev500.body.message).not.toContain('user:pw');
  });

  it('exposes GET /api/health/ready returning 200 when DB+Redis are connected, 503 when unavailable/unconfigured, and scrubs errors without external probes', async () => {
    const fetchSpy = vi.fn(() => {
      throw new Error('Readiness check must not call external HTTP/RPC providers');
    });
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const dbUrlWithSecret = 'postgresql://wallet_user:pgSuperSecret99@localhost:5433/aegis_wallet';
    const redisUrlWithSecret = 'redis://:redisSuperSecret88@localhost:6379';

    // 1. Both PostgreSQL and Redis healthy -> 200 { status: 'ready', ready: true }
    const healthyCtx = createBackendApp({
      nodeEnv: 'test',
      databaseUrl: dbUrlWithSecret,
      redisUrl: redisUrlWithSecret,
    });
    vi.spyOn(healthyCtx.stores.db, 'isHealthy').mockResolvedValue({
      configured: true,
      connected: true,
      latencyMs: 3,
    });
    vi.spyOn(healthyCtx.stores.cache, 'isHealthy').mockResolvedValue({
      configured: true,
      connected: true,
      latencyMs: 2,
    });

    const readyRes = await request(healthyCtx.app).get('/api/health/ready');
    expect(readyRes.status).toBe(200);
    expect(readyRes.body.status).toBe('ready');
    expect(readyRes.body.ready).toBe(true);
    expect(readyRes.body.dependencies.postgresql.healthStatus).toBe('CONNECTED');
    expect(readyRes.body.dependencies.redis.healthStatus).toBe('CONNECTED');
    expect(fetchSpy).not.toHaveBeenCalled();

    // Preserve /api/health/live behavior
    const liveRes = await request(healthyCtx.app).get('/api/health/live');
    expect(liveRes.status).toBe(200);
    expect(liveRes.body.status).toBe('ok');

    // 2. PostgreSQL unavailable -> 503 + secret scrubbing
    vi.spyOn(healthyCtx.stores.db, 'isHealthy').mockResolvedValueOnce({
      configured: true,
      connected: false,
      latencyMs: 5,
      message: `Connection refused for ${dbUrlWithSecret}?password=pgSuperSecret99`,
    });
    const pgDownRes = await request(healthyCtx.app).get('/api/health/ready');
    expect(pgDownRes.status).toBe(503);
    expect(pgDownRes.body.status).toBe('not_ready');
    expect(pgDownRes.body.ready).toBe(false);
    expect(pgDownRes.body.dependencies.postgresql.healthStatus).toBe('DISCONNECTED');
    expect(JSON.stringify(pgDownRes.body)).not.toContain('pgSuperSecret99');

    // 3. Redis unavailable -> 503 + secret scrubbing
    vi.spyOn(healthyCtx.stores.cache, 'isHealthy').mockResolvedValueOnce({
      configured: true,
      connected: false,
      latencyMs: 4,
      message: `Auth failed on ${redisUrlWithSecret}`,
    });
    const redisDownRes = await request(healthyCtx.app).get('/api/health/ready');
    expect(redisDownRes.status).toBe(503);
    expect(redisDownRes.body.status).toBe('not_ready');
    expect(redisDownRes.body.ready).toBe(false);
    expect(redisDownRes.body.dependencies.redis.healthStatus).toBe('DISCONNECTED');
    expect(JSON.stringify(redisDownRes.body)).not.toContain('redisSuperSecret88');

    // 4. Both unavailable / unconfigured -> 503
    const unconfiguredCtx = createBackendApp({
      nodeEnv: 'test',
      databaseUrl: '',
      redisUrl: '',
    });
    const bothDownRes = await request(unconfiguredCtx.app).get('/api/health/ready');
    expect(bothDownRes.status).toBe(503);
    expect(bothDownRes.body.status).toBe('not_ready');
    expect(bothDownRes.body.ready).toBe(false);
    expect(bothDownRes.body.dependencies.postgresql.healthStatus).toBe('NOT CONFIGURED');
    expect(bothDownRes.body.dependencies.redis.healthStatus).toBe('NOT CONFIGURED');

    // 5. Async rejection propagates safely without leaking credentials or URLs
    const errCtx = createBackendApp({
      nodeEnv: 'production',
      databaseUrl: dbUrlWithSecret,
      redisUrl: '',
    });
    vi.spyOn(errCtx.stores.db, 'isHealthy').mockRejectedValueOnce(
      new Error('Unexpected pool failure at https://admin:topSecret99@db.example.com/v2/secretToken99')
    );
    const asyncErrRes = await request(errCtx.app).get('/api/health/ready');
    expect(asyncErrRes.status).toBe(500);
    expect(asyncErrRes.body).toEqual({
      error: 'INTERNAL_ERROR',
      message: 'Internal server error',
    });
    expect(JSON.stringify(asyncErrRes.body)).not.toContain('topSecret99');
    expect(JSON.stringify(asyncErrRes.body)).not.toContain('secretToken99');
  });

  it('supports swap testnet capability checks, token inspection validation, and merges DB transaction_metadata with live status updates', async () => {
    const walletAddr = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
    const txHash = '0x' + 'ab'.repeat(32);

    const ctx = createBackendApp({
      nodeEnv: 'test',
      networkEnvironment: 'testnet',
      enableMainnetTransactions: false,
      enableSwap: true,
      zeroxApiKey: '',
      oneinchApiKey: '',
      jupiterApiKey: '',
      databaseUrl: '',
      redisUrl: '',
      rpc: {
        sepolia: { primaryUrl: 'https://sepolia.example.com', expectedChainId: 11155111 },
      },
    });

    // 1. Swap capabilities surface testnets accurately and mark Solana Devnet unsupported
    const swapNetsRes = await request(ctx.app).get('/api/trade/swap/networks');
    expect(swapNetsRes.status).toBe(200);
    const nets = swapNetsRes.body.networks as Array<{
      networkId: string;
      isTestnet: boolean;
      supported: boolean;
      providerConfigured: boolean;
      mainnetBlocked: boolean;
      reason?: string;
    }>;
    const sepoliaCap = nets.find((n) => n.networkId === 'sepolia');
    const solDevCap = nets.find((n) => n.networkId === 'solana-devnet');
    const ethCap = nets.find((n) => n.networkId === 'ethereum');
    expect(sepoliaCap?.isTestnet).toBe(true);
    expect(sepoliaCap?.supported).toBe(true);
    expect(sepoliaCap?.providerConfigured).toBe(false);
    expect(solDevCap?.isTestnet).toBe(true);
    expect(solDevCap?.supported).toBe(false);
    expect(ethCap?.mainnetBlocked).toBe(true);

    // Solana Devnet swap quote never silently routes to mainnet Jupiter
    const solDevQuote = await request(ctx.app).post('/api/trade/swap/quote').send({
      networkId: 'solana-devnet',
      sellToken: 'native',
      buyToken: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      sellAmountBaseUnits: '10000000',
      takerAddress: '11111111111111111111111111111111',
    });
    expect(solDevQuote.status).toBe(200);
    expect(solDevQuote.body.status).toBe('api_not_configured');
    expect(solDevQuote.body.message).toContain('Solana Devnet');

    // Sepolia swap quote honestly explains missing ZEROX_API_KEY
    const sepoliaQuote = await request(ctx.app).post('/api/trade/swap/quote').send({
      networkId: 'sepolia',
      sellToken: 'native',
      buyToken: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
      sellAmountBaseUnits: '10000000000000000',
      takerAddress: walletAddr,
    });
    expect(sepoliaQuote.status).toBe(200);
    expect(sepoliaQuote.body.status).toBe('api_not_configured');

    // 2. Token inspection rejects Bitcoin UTXO networks and resolves trusted Sepolia USDC
    const btcInspect = await request(ctx.app)
      .post('/api/networks/bitcoin-testnet/tokens/inspect')
      .send({ contractAddress: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238' });
    expect(btcInspect.status).toBe(400);
    expect(btcInspect.body.error).toBe('UNSUPPORTED_TOKEN_STANDARD');

    const sepoliaUsdc = await request(ctx.app)
      .post('/api/networks/sepolia/tokens/inspect')
      .send({ contractAddress: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238' });
    expect(sepoliaUsdc.status).toBe(200);
    expect(sepoliaUsdc.body.status).toBe('ok');
    expect(sepoliaUsdc.body.data.symbol).toBe('USDC');
    expect(sepoliaUsdc.body.data.verified).toBe(true);

    // 3. History endpoint merges transaction_metadata and refreshes pending -> confirmed status
    const queries: string[] = [];
    (ctx.stores.db as any).pool = {};
    vi.spyOn(ctx.stores.db, 'query').mockImplementation(async (sql: string) => {
      queries.push(sql);
      if (sql.includes('FROM transaction_metadata')) {
        return {
          rows: [
            {
              tx_hash: txHash,
              tx_type: 'send',
              status: 'pending',
              from_address: walletAddr,
              to_address: '0x2222222222222222222222222222222222222222',
              amount: '0.05',
              symbol: 'ETH',
              fee_native: null,
              block_number: null,
              explorer_url: `https://sepolia.etherscan.io/tx/${txHash}`,
              tx_timestamp: '2026-12-22T03:00:00Z',
            },
          ],
        } as any;
      }
      return { rows: [] } as any;
    });

    const adapter = ctx.registry.get('sepolia');
    vi.spyOn(adapter, 'getTransactionHistory').mockResolvedValueOnce({
      status: 'api_not_configured',
      provider: 'Etherscan v2 Indexer',
      lastUpdated: null,
      data: null,
      message: 'Unconfigured',
    });
    vi.spyOn(adapter, 'getTransactionStatus').mockResolvedValueOnce({
      status: 'ok',
      provider: 'Sepolia RPC',
      lastUpdated: new Date().toISOString(),
      data: { status: 'confirmed', confirmations: 3, blockNumber: 7500123 },
    });

    const histRes = await request(ctx.app).get(`/api/networks/sepolia/history/${walletAddr}`);
    expect(histRes.status).toBe(200);
    expect(histRes.body.status).toBe('ok');
    expect(histRes.body.data).toHaveLength(1);
    expect(histRes.body.data[0].hash).toBe(txHash);
    expect(histRes.body.data[0].status).toBe('confirmed');
    expect(histRes.body.data[0].blockNumber).toBe(7500123);
    expect(queries.some((q) => q.includes('UPDATE transaction_metadata'))).toBe(true);
  });
});
