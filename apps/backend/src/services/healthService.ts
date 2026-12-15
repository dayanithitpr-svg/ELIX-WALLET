import { MAINNET_NETWORK_IDS, SUPPORTED_NETWORKS } from '@wallet/shared';
import type { BlockchainAdapterRegistry } from '@wallet/adapters';
import type { AppConfig } from '../config/env.js';
import type { DataStores } from '../db/pool.js';
import { getApiUsageStats } from '../utils/httpClient.js';
import { scrubSecrets } from '../utils/logger.js';

export type HealthCheckStatus =
  | 'CONNECTED'
  | 'DISCONNECTED'
  | 'NOT CONFIGURED'
  | 'RATE LIMITED'
  | 'ERROR';

export interface DetailedProviderHealth {
  key: string;
  name: string;
  category: 'rpc' | 'market' | 'swap' | 'bridge' | 'fiat' | 'indexer' | 'database';
  configured: boolean;
  healthStatus: HealthCheckStatus;
  responseTimeMs: number | null;
  lastSuccessfulCheck: string | null;
  endpointMasked?: string;
  error?: string;
  checkedAt: string;
}

function maskUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw);
    return `${u.protocol}//${u.hostname}/***`;
  } catch {
    return '***';
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const runWorker = async () => {
    while (nextIndex < items.length) {
      const current = nextIndex++;
      results[current] = await worker(items[current]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => runWorker()));
  return results;
}

export class HealthService {
  private readonly lastSuccessMap = new Map<string, string>();

  constructor(
    private readonly config: AppConfig,
    private readonly stores: DataStores,
    private readonly registry: BlockchainAdapterRegistry
  ) {}

  private recordSuccess(key: string, now: string): string {
    this.lastSuccessMap.set(key, now);
    return now;
  }

  private async probeHttpProvider(params: {
    key: string;
    name: string;
    category: DetailedProviderHealth['category'];
    configured: boolean;
    url?: string;
    headers?: Record<string, string>;
    now: string;
  }): Promise<DetailedProviderHealth> {
    if (!params.configured || !params.url) {
      return {
        key: params.key,
        name: params.name,
        category: params.category,
        configured: false,
        healthStatus: 'NOT CONFIGURED',
        responseTimeMs: null,
        lastSuccessfulCheck: this.lastSuccessMap.get(params.key) ?? null,
        error: 'Required API credentials or endpoint are not configured in .env',
        checkedAt: params.now,
      };
    }

    const start = Date.now();
    try {
      const res = await fetch(params.url, {
        headers: params.headers,
        signal: AbortSignal.timeout(Math.min(this.config.apiTimeoutMs, 7000)),
      });
      const latency = Date.now() - start;

      if (res.status === 429) {
        return {
          key: params.key,
          name: params.name,
          category: params.category,
          configured: true,
          healthStatus: 'RATE LIMITED',
          responseTimeMs: latency,
          lastSuccessfulCheck: this.lastSuccessMap.get(params.key) ?? null,
          endpointMasked: maskUrl(params.url),
          error: 'HTTP 429 Rate Limit Exceeded',
          checkedAt: params.now,
        };
      }

      if (res.status === 401 || res.status === 403) {
        return {
          key: params.key,
          name: params.name,
          category: params.category,
          configured: true,
          healthStatus: 'ERROR',
          responseTimeMs: latency,
          lastSuccessfulCheck: this.lastSuccessMap.get(params.key) ?? null,
          endpointMasked: maskUrl(params.url),
          error: `Authentication rejected (HTTP ${res.status})`,
          checkedAt: params.now,
        };
      }

      if (!res.ok) {
        return {
          key: params.key,
          name: params.name,
          category: params.category,
          configured: true,
          healthStatus: 'DISCONNECTED',
          responseTimeMs: latency,
          lastSuccessfulCheck: this.lastSuccessMap.get(params.key) ?? null,
          endpointMasked: maskUrl(params.url),
          error: `HTTP ${res.status}`,
          checkedAt: params.now,
        };
      }

      const lastSuccess = this.recordSuccess(params.key, params.now);
      return {
        key: params.key,
        name: params.name,
        category: params.category,
        configured: true,
        healthStatus: 'CONNECTED',
        responseTimeMs: latency,
        lastSuccessfulCheck: lastSuccess,
        endpointMasked: maskUrl(params.url),
        checkedAt: params.now,
      };
    } catch (err) {
      return {
        key: params.key,
        name: params.name,
        category: params.category,
        configured: true,
        healthStatus: 'DISCONNECTED',
        responseTimeMs: Date.now() - start,
        lastSuccessfulCheck: this.lastSuccessMap.get(params.key) ?? null,
        endpointMasked: maskUrl(params.url),
        error: err instanceof Error ? String(scrubSecrets(err.message)) : 'Probe unreachable',
        checkedAt: params.now,
      };
    }
  }

  async getFullHealthReport(): Promise<{
    appName: string;
    shortName: string;
    description: string;
    overall: 'healthy' | 'degraded';
    environment: string;
    networkEnvironment: string;
    mainnetTransactionsEnabled: boolean;
    checkedAt: string;
    providers: DetailedProviderHealth[];
    usageStats: ReturnType<typeof getApiUsageStats>;
  }> {
    const now = new Date().toISOString();
    const providers: DetailedProviderHealth[] = [];

    const [pgHealth, redisHealth] = await Promise.all([
      this.stores.db.isHealthy(),
      this.stores.cache.isHealthy(),
    ]);

    providers.push({
      key: 'postgresql',
      name: 'PostgreSQL',
      category: 'database',
      configured: pgHealth.configured,
      healthStatus: !pgHealth.configured
        ? 'NOT CONFIGURED'
        : pgHealth.connected
          ? 'CONNECTED'
          : 'DISCONNECTED',
      responseTimeMs: pgHealth.latencyMs ?? null,
      lastSuccessfulCheck: pgHealth.connected
        ? this.recordSuccess('postgresql', now)
        : this.lastSuccessMap.get('postgresql') ?? null,
      error: pgHealth.message,
      checkedAt: now,
    });

    providers.push({
      key: 'redis',
      name: 'Redis',
      category: 'database',
      configured: redisHealth.configured,
      healthStatus: !redisHealth.configured
        ? 'NOT CONFIGURED'
        : redisHealth.connected
          ? 'CONNECTED'
          : 'DISCONNECTED',
      responseTimeMs: redisHealth.latencyMs ?? null,
      lastSuccessfulCheck: redisHealth.connected
        ? this.recordSuccess('redis', now)
        : this.lastSuccessMap.get('redis') ?? null,
      error: redisHealth.message,
      checkedAt: now,
    });

    // Check all 8 mainnet adapters with bounded RPC concurrency and real chain ID / cluster / genesis verification
    const rpcChecks = await mapWithConcurrency(MAINNET_NETWORK_IDS, 4, async (netId) => {
      const net = SUPPORTED_NETWORKS[netId];
      const cfg = this.config.rpc[netId];
      const check = await this.registry.get(netId).checkHealth();
      const key = `rpc_${netId}`;
      const lastSuccess = check.ok
        ? this.recordSuccess(key, now)
        : this.lastSuccessMap.get(key) ?? null;

      const healthStatus: HealthCheckStatus =
        check.status === 'NOT_CONFIGURED'
          ? 'NOT CONFIGURED'
          : check.status === 'RATE_LIMITED'
            ? 'RATE LIMITED'
            : check.status;

      return {
        key,
        name: `${net.name} RPC`,
        category: 'rpc',
        configured: Boolean(cfg?.primaryUrl),
        healthStatus,
        responseTimeMs: check.latencyMs,
        lastSuccessfulCheck: lastSuccess,
        endpointMasked: maskUrl(cfg?.primaryUrl),
        error: check.ok ? undefined : check.message ? String(scrubSecrets(check.message)) : undefined,
        checkedAt: now,
      } satisfies DetailedProviderHealth;
    });
    providers.push(...rpcChecks);

    // Individual named infrastructure & external API providers (never report CONNECTED without real probe)
    const alchemyUrl = this.config.alchemyApiKey
      ? `https://eth-mainnet.g.alchemy.com/v2/${this.config.alchemyApiKey}`
      : Object.values(this.config.rpc).find((r) => r?.primaryUrl?.includes('alchemy.com'))?.primaryUrl;

    const quicknodeUrl =
      this.config.quicknodeHealthEndpoint ||
      Object.values(this.config.rpc).find((r) => r?.primaryUrl?.includes('quiknode'))?.primaryUrl;

    const cgPingUrl =
      this.config.coingeckoTier === 'pro' && this.config.coingeckoApiKey
        ? 'https://pro-api.coingecko.com/api/v3/ping'
        : 'https://api.coingecko.com/api/v3/ping';

    const cgHeaders: Record<string, string> = this.config.coingeckoApiKey
      ? this.config.coingeckoTier === 'pro'
        ? { 'x-cg-pro-api-key': this.config.coingeckoApiKey }
        : { 'x-cg-demo-api-key': this.config.coingeckoApiKey }
      : {};

    const probeJobs: Array<() => Promise<DetailedProviderHealth>> = [
      () =>
        this.probeHttpProvider({
          key: 'alchemy',
          name: 'Alchemy',
          category: 'rpc',
          configured: Boolean(alchemyUrl),
          url: alchemyUrl,
          now,
        }),
      () =>
        this.probeHttpProvider({
          key: 'quicknode',
          name: 'QuickNode',
          category: 'rpc',
          configured: Boolean(quicknodeUrl),
          url: quicknodeUrl,
          now,
        }),
      () =>
        this.probeHttpProvider({
          key: 'coingecko',
          name: 'CoinGecko',
          category: 'market',
          configured: true,
          url: cgPingUrl,
          headers: cgHeaders,
          now,
        }),
      () =>
        this.probeHttpProvider({
          key: 'etherscan',
          name: 'Etherscan V2',
          category: 'indexer',
          configured: Boolean(this.config.etherscanV2ApiKey),
          url: this.config.etherscanV2ApiKey
            ? `https://api.etherscan.io/v2/api?chainid=1&module=stats&action=ethprice&apikey=${encodeURIComponent(
                this.config.etherscanV2ApiKey
              )}`
            : undefined,
          now,
        }),
      () =>
        this.probeHttpProvider({
          key: 'helius',
          name: this.config.networkEnvironment === 'testnet' ? 'Helius (Devnet)' : 'Helius',
          category: 'indexer',
          configured: Boolean(this.config.heliusApiKey),
          url: this.config.heliusApiKey
            ? `${
                this.config.networkEnvironment === 'testnet'
                  ? 'https://api-devnet.helius-rpc.com'
                  : 'https://api-mainnet.helius-rpc.com'
              }/v0/addresses/11111111111111111111111111111111/transactions?api-key=${encodeURIComponent(
                this.config.heliusApiKey
              )}&limit=1`
            : undefined,
          now,
        }),
      () =>
        this.probeHttpProvider({
          key: 'bitcoin_esplora',
          name: 'Bitcoin Esplora',
          category: 'rpc',
          configured: Boolean(this.config.rpc.bitcoin?.primaryUrl),
          url: this.config.rpc.bitcoin?.primaryUrl
            ? `${this.config.rpc.bitcoin.primaryUrl.replace(/\/+$/, '')}/blocks/tip/height`
            : undefined,
          now,
        }),
      () =>
        this.probeHttpProvider({
          key: 'zerox',
          name: '0x Swap API v2',
          category: 'swap',
          configured: Boolean(this.config.zeroxApiKey),
          url: this.config.zeroxApiKey
            ? 'https://api.0x.org/swap/allowance-holder/quote?chainId=1&sellToken=0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE&buyToken=0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48&sellAmount=1000000000000000000'
            : undefined,
          headers: this.config.zeroxApiKey
            ? { '0x-api-key': this.config.zeroxApiKey, '0x-version': 'v2' }
            : undefined,
          now,
        }),
      () =>
        this.probeHttpProvider({
          key: 'oneinch',
          name: '1inch Swap API v6',
          category: 'swap',
          configured: Boolean(this.config.oneinchApiKey),
          url: this.config.oneinchApiKey
            ? 'https://api.1inch.dev/swap/v6.0/1/healthcheck'
            : undefined,
          headers: this.config.oneinchApiKey
            ? { Authorization: `Bearer ${this.config.oneinchApiKey}` }
            : undefined,
          now,
        }),
      () =>
        this.probeHttpProvider({
          key: 'jupiter',
          name: 'Jupiter Swap API',
          category: 'swap',
          configured: Boolean(this.config.jupiterApiKey),
          url: this.config.jupiterApiKey
            ? `${this.config.jupiterApiUrl.replace(/\/+$/, '')}/quote?inputMint=So11111111111111111111111111111111111111112&outputMint=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&amount=10000000`
            : undefined,
          headers: this.config.jupiterApiKey
            ? { 'x-api-key': this.config.jupiterApiKey }
            : undefined,
          now,
        }),
      () =>
        this.probeHttpProvider({
          key: 'lifi',
          name: 'LI.FI Bridge API',
          category: 'bridge',
          configured: true,
          url: 'https://li.quest/v1/chains?chainTypes=EVM',
          headers: this.config.lifiApiKey ? { 'x-lifi-api-key': this.config.lifiApiKey } : undefined,
          now,
        }),
      () =>
        this.probeHttpProvider({
          key: 'transak',
          name: 'Transak',
          category: 'fiat',
          configured: Boolean(this.config.transakApiKey && this.config.transakApiSecret),
          url:
            this.config.transakApiKey && this.config.transakApiSecret
              ? `${
                  this.config.transakEnvironment === 'PRODUCTION'
                    ? 'https://api.transak.com'
                    : 'https://api-stg.transak.com'
                }/api/v2/currencies/fiat-currencies?apiKey=${encodeURIComponent(this.config.transakApiKey)}`
              : undefined,
          now,
        }),
      () =>
        this.probeHttpProvider({
          key: 'moonpay',
          name: 'MoonPay',
          category: 'fiat',
          configured: Boolean(this.config.moonpayApiKey && this.config.moonpaySecretKey),
          url:
            this.config.moonpayApiKey && this.config.moonpaySecretKey
              ? `https://api.moonpay.com/v3/currencies?apiKey=${encodeURIComponent(this.config.moonpayApiKey)}`
              : undefined,
          now,
        }),
    ];

    const externalProbes = await mapWithConcurrency(probeJobs, 4, (job) => job());

    const activeSolanaNet =
      this.config.networkEnvironment === 'testnet' ? 'solana-devnet' : 'solana';
    const solCfg = this.config.rpc[activeSolanaNet];
    const activeSolCheck =
      activeSolanaNet === 'solana'
        ? rpcChecks.find((p) => p.key === 'rpc_solana')
        : await (async () => {
            const check = await this.registry.get('solana-devnet').checkHealth();
            const key = 'rpc_solana-devnet';
            const lastSuccess = check.ok
              ? this.recordSuccess(key, now)
              : this.lastSuccessMap.get(key) ?? null;
            const healthStatus: HealthCheckStatus =
              check.status === 'NOT_CONFIGURED'
                ? 'NOT CONFIGURED'
                : check.status === 'RATE_LIMITED'
                  ? 'RATE LIMITED'
                  : check.status;
            return {
              key,
              name: `${SUPPORTED_NETWORKS['solana-devnet'].name} RPC`,
              category: 'rpc' as const,
              configured: Boolean(solCfg?.primaryUrl),
              healthStatus,
              responseTimeMs: check.latencyMs,
              lastSuccessfulCheck: lastSuccess,
              endpointMasked: maskUrl(solCfg?.primaryUrl),
              error: check.ok ? undefined : check.message ? String(scrubSecrets(check.message)) : undefined,
              checkedAt: now,
            } satisfies DetailedProviderHealth;
          })();

    if (activeSolanaNet === 'solana-devnet' && activeSolCheck) {
      providers.push(activeSolCheck);
    }

    providers.push(
      ...externalProbes,
      {
        key: 'solana_rpc',
        name: activeSolanaNet === 'solana-devnet' ? 'Solana Devnet RPC' : 'Solana RPC',
        category: 'rpc',
        configured: Boolean(solCfg?.primaryUrl),
        healthStatus: activeSolCheck?.healthStatus ?? 'NOT CONFIGURED',
        responseTimeMs: activeSolCheck?.responseTimeMs ?? null,
        lastSuccessfulCheck: activeSolCheck?.lastSuccessfulCheck ?? null,
        endpointMasked: activeSolCheck?.endpointMasked,
        error: activeSolCheck?.error,
        checkedAt: now,
      }
    );

    // Persist health status to PostgreSQL api_provider_settings if connected
    if (this.stores.db.pool) {
      for (const p of providers) {
        this.stores.db
          .query(
            `INSERT INTO api_provider_settings (provider_key, category, display_name, is_configured, last_health_status, last_checked_at, last_successful_check, response_time_ms, last_error, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
             ON CONFLICT (provider_key) DO UPDATE SET
               is_configured = EXCLUDED.is_configured,
               last_health_status = EXCLUDED.last_health_status,
               last_checked_at = EXCLUDED.last_checked_at,
               last_successful_check = COALESCE(EXCLUDED.last_successful_check, api_provider_settings.last_successful_check),
               response_time_ms = EXCLUDED.response_time_ms,
               last_error = EXCLUDED.last_error,
               updated_at = NOW()`,
            [
              p.key,
              p.category,
              p.name,
              p.configured,
              p.healthStatus,
              now,
              p.lastSuccessfulCheck,
              p.responseTimeMs,
              p.error ?? null,
            ]
          )
          .catch(() => undefined);
      }
    }

    const anyError = providers.some(
      (p) => p.healthStatus === 'ERROR' || (p.configured && p.healthStatus === 'DISCONNECTED')
    );

    return {
      appName: 'ELIX WALLET',
      shortName: 'ELIX',
      description: 'Multi-Chain Crypto Wallet',
      overall: anyError ? 'degraded' : 'healthy',
      environment: this.config.nodeEnv,
      networkEnvironment: this.config.networkEnvironment,
      mainnetTransactionsEnabled: this.config.enableMainnetTransactions,
      checkedAt: now,
      providers,
      usageStats: getApiUsageStats(),
    };
  }
}
