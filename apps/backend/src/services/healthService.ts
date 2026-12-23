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

export interface ReadinessDependencyHealth {
  configured: boolean;
  healthStatus: 'CONNECTED' | 'DISCONNECTED' | 'NOT CONFIGURED';
  responseTimeMs: number | null;
  error?: string;
}

export interface ReadinessReport {
  appName: string;
  shortName: string;
  status: 'ready' | 'not_ready';
  ready: boolean;
  checkedAt: string;
  dependencies: {
    postgresql: ReadinessDependencyHealth;
    redis: ReadinessDependencyHealth;
  };
}

function extractUrlSecrets(rawUrl?: string): string[] {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return [];
  const out = [trimmed];
  try {
    const parsed = new URL(trimmed);
    if (parsed.password) {
      out.push(parsed.password, decodeURIComponent(parsed.password));
    }
    if (parsed.username) {
      out.push(parsed.username, decodeURIComponent(parsed.username));
    }
  } catch {
    // Keep raw value in secret list if unparseable
  }
  return out;
}

function sanitizeDependencyError(message: string | undefined, secrets: string[]): string | undefined {
  if (!message) return undefined;
  const scrubbedUri = message.replace(
    /((?:postgres(?:ql)?|rediss?):\/\/)([^/\s"'`<>@]+)@/gi,
    '$1[REDACTED]@'
  );
  return String(scrubSecrets(scrubbedUri, secrets));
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

export interface FullHealthReport {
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
}

export class HealthService {
  private static readonly REPORT_CACHE_TTL_MS = 25_000;
  private static readonly CIRCUIT_FAILURE_THRESHOLD = 3;
  private static readonly CIRCUIT_BASE_COOLDOWN_MS = 30_000;
  private static readonly CIRCUIT_MAX_COOLDOWN_MS = 120_000;
  private readonly lastSuccessMap = new Map<string, string>();
  private readonly circuitState = new Map<
    string,
    {
      consecutiveFailures: number;
      openUntilMs: number;
      lastFailureResult?: DetailedProviderHealth;
    }
  >();
  private cachedReport: { value: FullHealthReport; expiresAt: number } | null = null;
  private inflightReport: Promise<FullHealthReport> | null = null;

  constructor(
    private readonly config: AppConfig,
    private readonly stores: DataStores,
    private readonly registry: BlockchainAdapterRegistry
  ) {}

  private recordSuccess(key: string, now: string): string {
    this.lastSuccessMap.set(key, now);
    return now;
  }

  private async runWithCircuitBreaker(
    key: string,
    forceRefresh: boolean,
    now: string,
    probeFn: () => Promise<DetailedProviderHealth>
  ): Promise<DetailedProviderHealth> {
    const existing = this.circuitState.get(key);
    if (!forceRefresh && existing && Date.now() < existing.openUntilMs && existing.lastFailureResult) {
      return {
        ...existing.lastFailureResult,
        responseTimeMs: null,
        checkedAt: now,
        error: `${existing.lastFailureResult.error ?? 'Provider unavailable'} (cooldown active)`,
      };
    }

    const result = await probeFn();
    if (result.healthStatus === 'CONNECTED' || result.healthStatus === 'NOT CONFIGURED') {
      this.circuitState.delete(key);
      return result;
    }

    const failures = (existing?.consecutiveFailures ?? 0) + 1;
    let openUntilMs = 0;
    if (failures >= HealthService.CIRCUIT_FAILURE_THRESHOLD) {
      const cooldown = Math.min(
        HealthService.CIRCUIT_MAX_COOLDOWN_MS,
        HealthService.CIRCUIT_BASE_COOLDOWN_MS *
          Math.pow(2, failures - HealthService.CIRCUIT_FAILURE_THRESHOLD)
      );
      openUntilMs = Date.now() + cooldown;
    }
    this.circuitState.set(key, {
      consecutiveFailures: failures,
      openUntilMs,
      lastFailureResult: result,
    });
    return result;
  }

  private async probeHttpProvider(params: {
    key: string;
    name: string;
    category: DetailedProviderHealth['category'];
    configured: boolean;
    url?: string;
    headers?: Record<string, string>;
    now: string;
    forceRefresh?: boolean;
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

    return this.runWithCircuitBreaker(
      params.key,
      Boolean(params.forceRefresh),
      params.now,
      async () => {
        const start = Date.now();
        try {
          const res = await fetch(params.url!, {
            headers: params.headers,
            signal: AbortSignal.timeout(Math.min(this.config.apiTimeoutMs, 5_000)),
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
    );
  }

  private getConfiguredInfraSecrets(): string[] {
    return [
      ...extractUrlSecrets(this.config.databaseUrl),
      ...extractUrlSecrets(this.config.redisUrl),
    ];
  }

  private async checkDependencyHealth(
    key: 'postgresql' | 'redis',
    name: string,
    store: {
      isHealthy(): Promise<{
        configured: boolean;
        connected: boolean;
        latencyMs?: number;
        message?: string;
      }>;
    },
    now: string,
    secrets: string[]
  ): Promise<DetailedProviderHealth> {
    const health = await store.isHealthy();
    const healthStatus: 'CONNECTED' | 'DISCONNECTED' | 'NOT CONFIGURED' = !health.configured
      ? 'NOT CONFIGURED'
      : health.connected
        ? 'CONNECTED'
        : 'DISCONNECTED';

    return {
      key,
      name,
      category: 'database',
      configured: health.configured,
      healthStatus,
      responseTimeMs: health.latencyMs ?? null,
      lastSuccessfulCheck: health.connected
        ? this.recordSuccess(key, now)
        : this.lastSuccessMap.get(key) ?? null,
      error: sanitizeDependencyError(health.message, secrets),
      checkedAt: now,
    };
  }

  async getReadinessReport(): Promise<ReadinessReport> {
    const now = new Date().toISOString();
    const secrets = this.getConfiguredInfraSecrets();
    const [pg, redis] = await Promise.all([
      this.checkDependencyHealth('postgresql', 'PostgreSQL', this.stores.db, now, secrets),
      this.checkDependencyHealth('redis', 'Redis', this.stores.cache, now, secrets),
    ]);

    const ready =
      pg.configured &&
      pg.healthStatus === 'CONNECTED' &&
      redis.configured &&
      redis.healthStatus === 'CONNECTED';

    return {
      appName: 'ELIX WALLET',
      shortName: 'ELIX',
      status: ready ? 'ready' : 'not_ready',
      ready,
      checkedAt: now,
      dependencies: {
        postgresql: {
          configured: pg.configured,
          healthStatus: pg.healthStatus as ReadinessDependencyHealth['healthStatus'],
          responseTimeMs: pg.responseTimeMs,
          ...(pg.error ? { error: pg.error } : {}),
        },
        redis: {
          configured: redis.configured,
          healthStatus: redis.healthStatus as ReadinessDependencyHealth['healthStatus'],
          responseTimeMs: redis.responseTimeMs,
          ...(redis.error ? { error: redis.error } : {}),
        },
      },
    };
  }

  async getFullHealthReport(forceRefresh = false): Promise<FullHealthReport> {
    const cacheAllowed = this.config.nodeEnv !== 'test' && !forceRefresh;
    if (cacheAllowed && this.cachedReport && Date.now() < this.cachedReport.expiresAt) {
      return this.cachedReport.value;
    }
    if (!forceRefresh && this.inflightReport) {
      return this.inflightReport;
    }

    const runPromise = this.computeFullHealthReport(forceRefresh)
      .then((report) => {
        if (this.config.nodeEnv !== 'test') {
          this.cachedReport = {
            value: report,
            expiresAt: Date.now() + HealthService.REPORT_CACHE_TTL_MS,
          };
        }
        return report;
      })
      .finally(() => {
        this.inflightReport = null;
      });

    this.inflightReport = runPromise;
    return runPromise;
  }

  private async computeFullHealthReport(forceRefresh = false): Promise<FullHealthReport> {
    const now = new Date().toISOString();
    const providers: DetailedProviderHealth[] = [];
    const secrets = this.getConfiguredInfraSecrets();

    const [pgProvider, redisProvider] = await Promise.all([
      this.checkDependencyHealth('postgresql', 'PostgreSQL', this.stores.db, now, secrets),
      this.checkDependencyHealth('redis', 'Redis', this.stores.cache, now, secrets),
    ]);

    providers.push(pgProvider, redisProvider);

    const activeSolanaNet =
      this.config.networkEnvironment === 'testnet' ? 'solana-devnet' : 'solana';
    const solCfg = this.config.rpc[activeSolanaNet];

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

    const [rpcChecks, externalProbes, activeSolDevnetCheck] = await Promise.all([
      mapWithConcurrency(MAINNET_NETWORK_IDS, 8, async (netId) => {
        const net = SUPPORTED_NETWORKS[netId];
        const cfg = this.config.rpc[netId];
        const key = `rpc_${netId}`;
        return this.runWithCircuitBreaker(key, forceRefresh, now, async () => {
          const check = await this.registry.get(netId).checkHealth();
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
      }),
      mapWithConcurrency(probeJobs, 8, (job) => job()),
      activeSolanaNet === 'solana-devnet'
        ? this.runWithCircuitBreaker('rpc_solana-devnet', forceRefresh, now, async () => {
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
          })
        : Promise.resolve(undefined),
    ]);

    providers.push(...rpcChecks);

    const activeSolCheck =
      activeSolanaNet === 'solana'
        ? rpcChecks.find((p) => p.key === 'rpc_solana')
        : activeSolDevnetCheck;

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

    // Persist health status to PostgreSQL api_provider_settings in parallel without blocking response
    if (this.stores.db.pool) {
      void Promise.allSettled(
        providers.map((p) =>
          this.stores.db.query(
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
        )
      );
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
