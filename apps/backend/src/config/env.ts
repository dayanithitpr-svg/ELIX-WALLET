import crypto from 'node:crypto';
import fs from 'node:fs';
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AdapterConfigMap } from '@wallet/adapters';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../../../../');
const outerWorkspaceDir = path.resolve(rootDir, '..');

const rawEnv = (process.env.NODE_ENV ?? 'development').trim() || 'development';

function resolveEnvSearchDirs(): string[] {
  const dirs: string[] = [];
  const addDir = (dir: string) => {
    const resolved = path.resolve(dir);
    if (!dirs.includes(resolved)) {
      dirs.push(resolved);
    }
  };

  addDir(rootDir);
  addDir(process.cwd());

  // Support workspaces where .env resides one level above the repository root.
  if (
    outerWorkspaceDir !== rootDir &&
    path.parse(outerWorkspaceDir).root !== outerWorkspaceDir
  ) {
    addDir(outerWorkspaceDir);
  }

  return dirs;
}

/**
 * Resolves existing environment files in precedence order (inner repo -> cwd -> outer workspace).
 */
export function resolveEnvFilePaths(envName = rawEnv): string[] {
  const candidates: string[] = [];
  for (const dir of resolveEnvSearchDirs()) {
    for (const fileName of [`.env.${envName}`, '.env']) {
      const candidate = path.join(dir, fileName);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        candidates.push(candidate);
      }
    }
  }
  return candidates;
}

export const resolvedEnvFilePaths = resolveEnvFilePaths();
for (const envPath of resolvedEnvFilePaths) {
  dotenv.config({ path: envPath });
}

export type RuntimeEnv = 'development' | 'staging' | 'production' | 'test';

export interface AppConfig {
  nodeEnv: RuntimeEnv;
  networkEnvironment: 'mainnet' | 'testnet';
  enableMainnetTransactions: boolean;
  enableSwap: boolean;
  enableBridge: boolean;
  enableBuySell: boolean;
  port: number;
  corsOrigins: string[];
  databaseUrl: string;
  redisUrl: string;
  jwtSecret: string;
  jwtRefreshSecret: string;
  jwtAccessTokenExpiry: string;
  jwtRefreshTokenExpiry: string;
  encryptionPepper: string;
  rateLimitWindowMs: number;
  rateLimitMaxRequests: number;
  rpcTimeoutMs: number;
  apiTimeoutMs: number;
  rpcMaxRetries: number;
  logLevel: string;
  sentryDsn: string;
  googleClientId: string;
  adminUserIds: string[];
  adminEmails: string[];
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpUser?: string;
  smtpPass?: string;
  smtpFrom?: string;
  resendApiKey?: string;
  coingeckoApiKey: string;
  coingeckoTier: 'free' | 'pro';
  zeroxApiKey: string;
  oneinchApiKey: string;
  jupiterApiUrl: string;
  jupiterApiKey: string;
  lifiApiKey: string;
  lifiIntegratorId: string;
  transakApiKey: string;
  transakApiSecret: string;
  transakEnvironment: 'STAGING' | 'PRODUCTION';
  transakReferrerDomain: string;
  moonpayApiKey: string;
  moonpaySecretKey: string;
  moonpayWebhookSecret: string;
  moonpayEnvironment: 'sandbox' | 'production';
  etherscanV2ApiKey: string;
  heliusApiKey: string;
  alchemyApiKey: string;
  quicknodeHealthEndpoint: string;
  infuraProjectId: string;
  btcNetwork: 'mainnet' | 'testnet';
  solanaNetwork: 'mainnet-beta' | 'devnet';
  rpc: AdapterConfigMap;
}

// Ephemeral dev-only CSPRNG secrets so non-prod processes never share hardcoded weak keys
const EPHEMERAL_DEV_JWT = crypto.randomBytes(64).toString('hex');
const EPHEMERAL_DEV_REFRESH = crypto.randomBytes(64).toString('hex');
const EPHEMERAL_DEV_PEPPER = crypto.randomBytes(32).toString('hex');

function parseBool(val: string | undefined, fallback: boolean): boolean {
  if (val === undefined || val === '') return fallback;
  return val.toLowerCase() === 'true' || val === '1';
}

function validateIndependentSecret(
  value: string | undefined,
  name: string,
  nodeEnv: RuntimeEnv,
  minLengthHex: number,
  devFallback: string
): string {
  const trimmed = (value ?? '').trim();
  if (!trimmed) {
    if (nodeEnv === 'production') {
      throw new Error(`SECURITY FATAL: ${name} must be set in production`);
    }
    return devFallback;
  }
  if (nodeEnv === 'production' && trimmed.length < minLengthHex) {
    throw new Error(
      `SECURITY FATAL: ${name} must be at least ${minLengthHex} characters in production`
    );
  }
  return trimmed;
}

export function loadConfig(): AppConfig {
  const nodeEnv: RuntimeEnv =
    process.env.NODE_ENV === 'production'
      ? 'production'
      : process.env.NODE_ENV === 'staging'
        ? 'staging'
        : process.env.NODE_ENV === 'test'
          ? 'test'
          : 'development';

  // Development defaults to testnet; production defaults to mainnet
  const defaultNetworkEnv = nodeEnv === 'production' ? 'mainnet' : 'testnet';
  const networkEnvironment =
    process.env.NETWORK_ENVIRONMENT === 'mainnet'
      ? 'mainnet'
      : process.env.NETWORK_ENVIRONMENT === 'testnet'
        ? 'testnet'
        : defaultNetworkEnv;

  const enableMainnetTransactions = parseBool(
    process.env.ENABLE_MAINNET_TRANSACTIONS,
    nodeEnv === 'production' && networkEnvironment === 'mainnet'
  );

  const jwtSecret = validateIndependentSecret(
    process.env.JWT_SECRET,
    'JWT_SECRET',
    nodeEnv,
    64,
    EPHEMERAL_DEV_JWT
  );
  const jwtRefreshSecret = validateIndependentSecret(
    process.env.JWT_REFRESH_SECRET,
    'JWT_REFRESH_SECRET',
    nodeEnv,
    64,
    EPHEMERAL_DEV_REFRESH
  );
  const encryptionPepper = validateIndependentSecret(
    process.env.ENCRYPTION_PEPPER,
    'ENCRYPTION_PEPPER',
    nodeEnv,
    32,
    EPHEMERAL_DEV_PEPPER
  );

  if (
    nodeEnv === 'production' &&
    (jwtSecret === encryptionPepper || jwtSecret === jwtRefreshSecret || jwtRefreshSecret === encryptionPepper)
  ) {
    throw new Error(
      'SECURITY FATAL: JWT_SECRET, JWT_REFRESH_SECRET, and ENCRYPTION_PEPPER must be strictly distinct values.'
    );
  }

  const rpcTimeoutMs = Math.max(2000, Number(process.env.RPC_TIMEOUT_MS ?? 15000));
  const apiTimeoutMs = Math.max(2000, Number(process.env.API_TIMEOUT_MS ?? 20000));
  const rpcMaxRetries = Math.max(0, Number(process.env.RPC_MAX_RETRIES ?? 2));
  const etherscanKey = (process.env.ETHERSCAN_V2_API_KEY ?? '').trim();
  const alchemyKey = (process.env.ALCHEMY_API_KEY ?? '').trim();
  const hasValidAlchemyKey =
    alchemyKey.length > 0 && !/\s/.test(alchemyKey) && !/^your[_-]/i.test(alchemyKey);
  const validAlchemyKey = hasValidAlchemyKey ? alchemyKey : '';
  const alchemyMainnetUrl = (slug: string) =>
    validAlchemyKey ? `https://${slug}.g.alchemy.com/v2/${encodeURIComponent(validAlchemyKey)}` : undefined;
  const rawHeliusKey = (process.env.HELIUS_API_KEY ?? '').trim();
  const hasValidHeliusKey =
    rawHeliusKey.length > 0 && !/\s/.test(rawHeliusKey) && !/^your[_-]/i.test(rawHeliusKey);
  const heliusKey = hasValidHeliusKey ? rawHeliusKey : '';
  const publicSolanaDevnetRpc = 'https://api.devnet.solana.com';
  const configuredSolanaDevnetRpc = (process.env.SOLANA_DEVNET_RPC_URL ?? '').trim();
  const configuredSolanaDevnetBackupRpc = (process.env.SOLANA_DEVNET_BACKUP_RPC_URL ?? '').trim();
  const useHeliusDevnetPrimary =
    hasValidHeliusKey &&
    (!configuredSolanaDevnetRpc || configuredSolanaDevnetRpc === publicSolanaDevnetRpc);

  return {
    nodeEnv,
    networkEnvironment,
    enableMainnetTransactions,
    enableSwap: parseBool(process.env.ENABLE_SWAP, false),
    enableBridge: parseBool(process.env.ENABLE_BRIDGE, false),
    enableBuySell: parseBool(process.env.ENABLE_BUY_SELL, false),
    port: Number(process.env.PORT ?? 4000),
    corsOrigins: (process.env.CORS_ORIGIN ?? 'http://localhost:5173,http://localhost:8081')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    databaseUrl: process.env.DATABASE_URL ?? '',
    redisUrl: process.env.REDIS_URL ?? '',
    jwtSecret,
    jwtRefreshSecret,
    jwtAccessTokenExpiry: process.env.JWT_ACCESS_TOKEN_EXPIRY ?? '15m',
    jwtRefreshTokenExpiry: process.env.JWT_REFRESH_TOKEN_EXPIRY ?? '7d',
    encryptionPepper,
    rateLimitWindowMs: Math.max(1000, Number(process.env.RATE_LIMIT_WINDOW_MS ?? 60000)),
    rateLimitMaxRequests: Math.max(1, Number(process.env.RATE_LIMIT_MAX_REQUESTS ?? 100)),
    rpcTimeoutMs,
    apiTimeoutMs,
    rpcMaxRetries,
    logLevel: process.env.LOG_LEVEL ?? 'info',
    sentryDsn: process.env.SENTRY_DSN ?? '',
    googleClientId: process.env.GOOGLE_OAUTH_CLIENT_ID ?? '',
    adminUserIds: (process.env.ADMIN_USER_IDS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    adminEmails: (process.env.ADMIN_EMAILS ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
    smtpHost: (process.env.SMTP_HOST ?? '').trim(),
    smtpPort: Number(process.env.SMTP_PORT ?? 587) || 587,
    smtpSecure: parseBool(process.env.SMTP_SECURE, false),
    smtpUser: (process.env.SMTP_USER ?? '').trim(),
    smtpPass: process.env.SMTP_PASS ?? '',
    smtpFrom: (process.env.SMTP_FROM ?? '').trim(),
    resendApiKey: (process.env.RESEND_API_KEY ?? '').trim(),
    coingeckoApiKey: process.env.COINGECKO_API_KEY ?? '',
    coingeckoTier: process.env.COINGECKO_API_TIER === 'pro' ? 'pro' : 'free',
    zeroxApiKey: process.env.ZEROX_API_KEY ?? '',
    oneinchApiKey: process.env.ONEINCH_API_KEY ?? '',
    jupiterApiUrl: process.env.JUPITER_API_URL ?? 'https://api.jup.ag/swap/v1',
    jupiterApiKey: process.env.JUPITER_API_KEY ?? '',
    lifiApiKey: process.env.LIFI_API_KEY ?? '',
    lifiIntegratorId: process.env.LIFI_INTEGRATOR_ID ?? 'aegis-wallet',
    transakApiKey: process.env.TRANSAK_API_KEY ?? '',
    transakApiSecret: process.env.TRANSAK_API_SECRET ?? '',
    transakEnvironment: process.env.TRANSAK_ENVIRONMENT === 'PRODUCTION' ? 'PRODUCTION' : 'STAGING',
    transakReferrerDomain: process.env.TRANSAK_REFERRER_DOMAIN ?? 'localhost',
    moonpayApiKey: process.env.MOONPAY_API_KEY ?? '',
    moonpaySecretKey: process.env.MOONPAY_SECRET_KEY ?? '',
    moonpayWebhookSecret: process.env.MOONPAY_WEBHOOK_SECRET ?? '',
    moonpayEnvironment: process.env.MOONPAY_ENVIRONMENT === 'production' ? 'production' : 'sandbox',
    etherscanV2ApiKey: etherscanKey,
    heliusApiKey: heliusKey,
    alchemyApiKey: validAlchemyKey,
    quicknodeHealthEndpoint: process.env.QUICKNODE_HEALTH_ENDPOINT ?? '',
    infuraProjectId: process.env.INFURA_PROJECT_ID ?? '',
    btcNetwork:
      process.env.BTC_NETWORK === 'mainnet'
        ? 'mainnet'
        : process.env.BTC_NETWORK === 'testnet'
          ? 'testnet'
          : networkEnvironment === 'mainnet'
            ? 'mainnet'
            : 'testnet',
    solanaNetwork:
      process.env.SOLANA_NETWORK === 'mainnet-beta'
        ? 'mainnet-beta'
        : process.env.SOLANA_NETWORK === 'devnet'
          ? 'devnet'
          : networkEnvironment === 'mainnet'
            ? 'mainnet-beta'
            : 'devnet',
    rpc: {
      ethereum: {
        primaryUrl: (process.env.ETH_MAINNET_RPC_URL ?? '').trim() || alchemyMainnetUrl('eth-mainnet'),
        backupUrl: (process.env.ETH_MAINNET_BACKUP_RPC_URL ?? '').trim() || undefined,
        expectedChainId: Number(process.env.ETH_CHAIN_ID ?? 1),
        explorerApiKey: etherscanKey,
        alchemyApiKey: validAlchemyKey,
        timeoutMs: rpcTimeoutMs,
        maxRetries: rpcMaxRetries,
      },
      bsc: {
        primaryUrl: (process.env.BSC_MAINNET_RPC_URL ?? '').trim() || alchemyMainnetUrl('bnb-mainnet'),
        backupUrl: (process.env.BSC_MAINNET_BACKUP_RPC_URL ?? '').trim() || undefined,
        expectedChainId: Number(process.env.BSC_CHAIN_ID ?? 56),
        explorerApiKey: etherscanKey,
        alchemyApiKey: validAlchemyKey,
        timeoutMs: rpcTimeoutMs,
        maxRetries: rpcMaxRetries,
      },
      polygon: {
        primaryUrl: (process.env.POLYGON_MAINNET_RPC_URL ?? '').trim() || alchemyMainnetUrl('polygon-mainnet'),
        backupUrl: (process.env.POLYGON_MAINNET_BACKUP_RPC_URL ?? '').trim() || undefined,
        expectedChainId: Number(process.env.POLYGON_CHAIN_ID ?? 137),
        explorerApiKey: etherscanKey,
        alchemyApiKey: validAlchemyKey,
        timeoutMs: rpcTimeoutMs,
        maxRetries: rpcMaxRetries,
      },
      arbitrum: {
        primaryUrl: (process.env.ARBITRUM_MAINNET_RPC_URL ?? '').trim() || alchemyMainnetUrl('arb-mainnet'),
        backupUrl: (process.env.ARBITRUM_MAINNET_BACKUP_RPC_URL ?? '').trim() || undefined,
        expectedChainId: Number(process.env.ARBITRUM_CHAIN_ID ?? 42161),
        explorerApiKey: etherscanKey,
        alchemyApiKey: validAlchemyKey,
        timeoutMs: rpcTimeoutMs,
        maxRetries: rpcMaxRetries,
      },
      optimism: {
        primaryUrl: (process.env.OPTIMISM_MAINNET_RPC_URL ?? '').trim() || alchemyMainnetUrl('opt-mainnet'),
        backupUrl: (process.env.OPTIMISM_MAINNET_BACKUP_RPC_URL ?? '').trim() || undefined,
        expectedChainId: Number(process.env.OPTIMISM_CHAIN_ID ?? 10),
        explorerApiKey: etherscanKey,
        alchemyApiKey: validAlchemyKey,
        timeoutMs: rpcTimeoutMs,
        maxRetries: rpcMaxRetries,
      },
      avalanche: {
        primaryUrl: (process.env.AVALANCHE_MAINNET_RPC_URL ?? '').trim() || alchemyMainnetUrl('avax-mainnet'),
        backupUrl: (process.env.AVALANCHE_MAINNET_BACKUP_RPC_URL ?? '').trim() || undefined,
        expectedChainId: Number(process.env.AVALANCHE_CHAIN_ID ?? 43114),
        explorerApiKey: etherscanKey,
        alchemyApiKey: validAlchemyKey,
        timeoutMs: rpcTimeoutMs,
        maxRetries: rpcMaxRetries,
      },
      bitcoin: {
        primaryUrl: process.env.BTC_ESPLORA_API_URL ?? 'https://blockstream.info/api',
        backupUrl: process.env.BTC_ESPLORA_BACKUP_API_URL ?? 'https://mempool.space/api',
        timeoutMs: rpcTimeoutMs,
        maxRetries: rpcMaxRetries,
      },
      solana: {
        primaryUrl:
          (process.env.SOLANA_MAINNET_RPC_URL ?? '').trim() ||
          (hasValidHeliusKey
            ? `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(heliusKey)}`
            : undefined),
        backupUrl: (process.env.SOLANA_MAINNET_BACKUP_RPC_URL ?? '').trim() || undefined,
        heliusApiKey: heliusKey,
        timeoutMs: rpcTimeoutMs,
        maxRetries: rpcMaxRetries,
      },
      sepolia: {
        primaryUrl: (process.env.ETH_SEPOLIA_RPC_URL ?? '').trim() || undefined,
        backupUrl: (process.env.ETH_SEPOLIA_BACKUP_RPC_URL ?? '').trim() || undefined,
        expectedChainId: 11155111,
        explorerApiKey: etherscanKey,
        alchemyApiKey: validAlchemyKey,
        timeoutMs: rpcTimeoutMs,
        maxRetries: rpcMaxRetries,
      },
      'bitcoin-testnet': {
        primaryUrl: process.env.BTC_TESTNET_ESPLORA_API_URL ?? 'https://mempool.space/testnet/api',
        timeoutMs: rpcTimeoutMs,
        maxRetries: rpcMaxRetries,
      },
      'solana-devnet': {
        primaryUrl: useHeliusDevnetPrimary
          ? `https://devnet.helius-rpc.com/?api-key=${encodeURIComponent(heliusKey)}`
          : configuredSolanaDevnetRpc || publicSolanaDevnetRpc,
        backupUrl: useHeliusDevnetPrimary
          ? configuredSolanaDevnetBackupRpc || publicSolanaDevnetRpc
          : configuredSolanaDevnetBackupRpc || undefined,
        heliusApiKey: heliusKey,
        timeoutMs: rpcTimeoutMs,
        maxRetries: rpcMaxRetries,
      },
    },
  };
}
