import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBackendApp } from '../src/app.js';
import { HealthService } from '../src/services/healthService.js';
import { MarketService } from '../src/services/marketService.js';
import { PortfolioService } from '../src/services/portfolioService.js';
import { BridgeService } from '../src/services/bridgeService.js';
import { asyncHandler } from '../src/utils/asyncHandler.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Express 4 async error forwarding and safe HTTP 500 handling', () => {
  it('forwards both thrown async errors and returned rejected promises through asyncHandler', async () => {
    const miniApp = express();
    miniApp.get(
      '/throws',
      asyncHandler(async () => {
        throw new Error('Async handler threw');
      })
    );
    miniApp.get(
      '/rejects',
      asyncHandler(() => Promise.reject(new Error('Returned rejected promise')))
    );
    miniApp.get(
      '/ok',
      asyncHandler(async (_req, res) => {
        res.json({ ok: true });
      })
    );

    const seenErrors: string[] = [];
    miniApp.use(
      (err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
        seenErrors.push(err.message);
        res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
      }
    );

    const resThrow = await request(miniApp).get('/throws');
    expect(resThrow.status).toBe(500);
    expect(resThrow.body).toEqual({ error: 'INTERNAL_ERROR', message: 'Async handler threw' });

    const resReject = await request(miniApp).get('/rejects');
    expect(resReject.status).toBe(500);
    expect(resReject.body).toEqual({ error: 'INTERNAL_ERROR', message: 'Returned rejected promise' });

    const resOk = await request(miniApp).get('/ok');
    expect(resOk.status).toBe(200);
    expect(resOk.body).toEqual({ ok: true });

    expect(seenErrors).toEqual(['Async handler threw', 'Returned rejected promise']);
  });

  it('forwards rejected promises on portfolio, health, market, and trade routes to Express 500 handler without leaking secrets or stack traces', async () => {
    const ctx = createBackendApp({
      nodeEnv: 'development',
      databaseUrl: '',
      redisUrl: '',
      enableBridge: true,
    });

    vi.spyOn(PortfolioService.prototype, 'getPortfolio').mockRejectedValueOnce(
      new Error(
        'Portfolio RPC crash at https://user:pw@eth-mainnet.g.alchemy.com/v2/alchSecretXYZ?api-key=secretParam'
      )
    );
    const portfolioRes = await request(ctx.app).post('/api/portfolio/summary').send({
      evmAddress: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
    });
    expect(portfolioRes.status).toBe(500);
    expect(portfolioRes.body.error).toBe('INTERNAL_ERROR');
    expect(portfolioRes.body.message).toContain('eth-mainnet.g.alchemy.com/[REDACTED]');
    expect(portfolioRes.body.message).not.toContain('alchSecretXYZ');
    expect(portfolioRes.body.message).not.toContain('secretParam');
    expect(portfolioRes.body.message).not.toContain('user:pw');
    expect(portfolioRes.body.stack).toBeUndefined();

    vi.spyOn(HealthService.prototype, 'getFullHealthReport').mockImplementationOnce(async () => {
      throw new Error('Health probe blew up on https://mainnet.infura.io/v3/infuraProjSecret123');
    });
    const healthRes = await request(ctx.app).get('/api/health');
    expect(healthRes.status).toBe(500);
    expect(healthRes.body.error).toBe('INTERNAL_ERROR');
    expect(healthRes.body.message).toContain('mainnet.infura.io/[REDACTED]');
    expect(healthRes.body.message).not.toContain('infuraProjSecret123');
    expect(healthRes.body.stack).toBeUndefined();

    vi.spyOn(MarketService.prototype, 'getTopMarkets').mockRejectedValueOnce(
      new Error('CoinGecko upstream failed: https://api.coingecko.com/api/v3/coins/markets?x_cg_demo_api_key=cgKeySecret')
    );
    const marketRes = await request(ctx.app).get('/api/market/coins');
    expect(marketRes.status).toBe(500);
    expect(marketRes.body.error).toBe('INTERNAL_ERROR');
    expect(marketRes.body.message).toContain('api.coingecko.com/[REDACTED]');
    expect(marketRes.body.message).not.toContain('cgKeySecret');

    vi.spyOn(BridgeService.prototype, 'getLiveSupportedChains').mockRejectedValueOnce(
      new Error('LI.FI bridge failure at https://bold-sun.quiknode.pro/qnSecretToken9988/')
    );
    const bridgeRes = await request(ctx.app).get('/api/trade/bridge/chains');
    expect(bridgeRes.status).toBe(500);
    expect(bridgeRes.body.error).toBe('INTERNAL_ERROR');
    expect(bridgeRes.body.message).toContain('quiknode.pro/[REDACTED]');
    expect(bridgeRes.body.message).not.toContain('qnSecretToken9988');
  });

  it('returns generic HTTP 500 error message in production and preserves normal routes and auth guards', async () => {
    const prodCtx = createBackendApp({
      nodeEnv: 'production',
      jwtSecret: 'a'.repeat(128),
      jwtRefreshSecret: 'b'.repeat(128),
      encryptionPepper: 'c'.repeat(64),
      databaseUrl: '',
      redisUrl: '',
    });

    vi.spyOn(PortfolioService.prototype, 'getPortfolio').mockRejectedValueOnce(
      new Error('Sensitive internal failure with https://secret.example.com/v2/mySecretKey123')
    );
    const prod500 = await request(prodCtx.app).post('/api/portfolio/summary').send({});
    expect(prod500.status).toBe(500);
    expect(prod500.body).toEqual({
      error: 'INTERNAL_ERROR',
      message: 'Internal server error',
    });

    // Successful routes remain intact
    const liveRes = await request(prodCtx.app).get('/api/health/live');
    expect(liveRes.status).toBe(200);
    expect(liveRes.body.status).toBe('ok');

    const okPortfolio = await request(prodCtx.app).post('/api/portfolio/summary').send({});
    expect(okPortfolio.status).toBe(200);
    expect(Array.isArray(okPortfolio.body.assets)).toBe(true);

    // Existing auth guards remain intact
    const alertsUnauth = await request(prodCtx.app).get('/api/market/alerts');
    expect(alertsUnauth.status).toBe(401);
    expect(alertsUnauth.body.error).toBe('UNAUTHORIZED');
  });
});
