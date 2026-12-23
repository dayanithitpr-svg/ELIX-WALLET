import express from 'express';
import { maskUrlsInText, sanitizeErrorMessage } from '@wallet/shared';
import { BlockchainAdapterRegistry } from '@wallet/adapters';
import { loadConfig, type AppConfig } from './config/env.js';
import { createDataStores, type DataStores } from './db/pool.js';
import {
  createApiRateLimiter,
  createSecurityMiddleware,
  optionalJwtAuth,
  rejectSecretKeyPayloads,
} from './middleware/security.js';
import { AuditService } from './services/auditService.js';
import { EmailService, type EmailDelivery } from './services/emailService.js';
import { MarketService } from './services/marketService.js';
import { PortfolioService } from './services/portfolioService.js';
import { RevenueService } from './services/revenueService.js';
import { SwapService } from './services/swapService.js';
import { BridgeService } from './services/bridgeService.js';
import { FiatRampService } from './services/fiatRampService.js';
import { HealthService } from './services/healthService.js';
import { createHealthRouter } from './routes/health.js';
import { createAuthRouter } from './routes/auth.js';
import { createNetworksRouter } from './routes/networks.js';
import { createMarketRouter } from './routes/market.js';
import { createPortfolioRouter } from './routes/portfolio.js';
import { createAdminRevenueRouter, createFeePreviewRouter } from './routes/revenue.js';
import { createTradeRouter } from './routes/trade.js';
import { createSecurityRouter } from './routes/security.js';
import type { WsHub } from './ws/wsServer.js';
import { logger } from './utils/logger.js';

export interface BackendContext {
  app: express.Express;
  config: AppConfig;
  stores: DataStores;
  marketService: MarketService;
  revenueService: RevenueService;
  registry: BlockchainAdapterRegistry;
}

export function createBackendApp(
  customConfig?: Partial<AppConfig>,
  wsHubOverride?: WsHub,
  deps?: { emailService?: EmailDelivery }
): BackendContext {
  const config: AppConfig = { ...loadConfig(), ...customConfig };
  const stores = createDataStores(config);
  const registry = new BlockchainAdapterRegistry(config.rpc);

  const auditService = new AuditService(stores);
  const emailService = deps?.emailService ?? new EmailService(config);
  const marketService = new MarketService(config, stores);
  const portfolioService = new PortfolioService(registry, marketService, stores);
  const revenueService = new RevenueService(config, stores, auditService);
  const swapService = new SwapService(config, stores);
  const bridgeService = new BridgeService(config, stores);
  const fiatRampService = new FiatRampService(config, stores);
  const healthService = new HealthService(config, stores, registry);

  const noopWs: WsHub = wsHubOverride ?? {
    broadcast: () => undefined,
    close: () => undefined,
  };

  const app = express();
  app.disable('x-powered-by');
  app.use(createSecurityMiddleware(config));
  app.use(express.json({ limit: '512kb' }));
  app.use(createApiRateLimiter(config));
  app.use(rejectSecretKeyPayloads);
  app.use(optionalJwtAuth(config));

  app.use('/api/health', createHealthRouter(healthService));
  app.use('/api/auth', createAuthRouter(config, stores, auditService, emailService));
  app.use('/api/networks', createNetworksRouter(config, stores, registry, auditService, noopWs, revenueService));
  app.use('/api/market', createMarketRouter(config, marketService));
  app.use('/api/portfolio', createPortfolioRouter(portfolioService));
  app.use(
    '/api/trade',
    createTradeRouter(config, swapService, bridgeService, fiatRampService, auditService)
  );
  app.use('/api/trade', createFeePreviewRouter(revenueService));
  app.use('/api/admin/revenue', createAdminRevenueRouter(config, revenueService, registry));
  app.use('/api/security', createSecurityRouter(config, registry, auditService));

  app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const safeMessage = maskUrlsInText(sanitizeErrorMessage(err, undefined, 'Internal server error'));
    const rawLogMessage = err instanceof Error ? err.message : String(err ?? 'Internal server error');
    logger.error('Unhandled Express error', { error: rawLogMessage });
    res.status(500).json({
      error: 'INTERNAL_ERROR',
      message: config.nodeEnv === 'production' ? 'Internal server error' : safeMessage,
    });
  });

  return { app, config, stores, marketService, revenueService, registry };
}
