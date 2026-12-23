import type { ChainFamily, NetworkId } from './networks.js';

export type ProviderAvailabilityStatus =
  | 'ok'
  | 'api_not_configured'
  | 'data_unavailable'
  | 'rate_limited'
  | 'error';

export interface ProviderResponse<T> {
  status: ProviderAvailabilityStatus;
  provider: string;
  lastUpdated: string | null;
  data: T | null;
  message?: string;
}

export interface DerivedAccountAddresses {
  accountIndex: number;
  label: string;
  evmAddress: string;
  bitcoinAddress: string;
  bitcoinTestnetAddress: string;
  solanaAddress: string;
  derivationPaths: {
    evm: string;
    bitcoin: string;
    bitcoinTestnet: string;
    solana: string;
  };
}

export interface TokenBalance {
  networkId: NetworkId;
  contractAddress: string | null; // null for native gas asset
  symbol: string;
  name: string;
  decimals: number;
  rawBalance: string; // integer string in base units
  formattedBalance: string;
  coingeckoId?: string;
  logoUri?: string;
  isNative: boolean;
}

export interface NetworkBalanceResult {
  networkId: NetworkId;
  address: string;
  status: ProviderAvailabilityStatus;
  provider: string;
  lastUpdated: string;
  nativeBalance: TokenBalance | null;
  tokens: TokenBalance[];
  error?: string;
}

export interface FeeEstimate {
  networkId: NetworkId;
  family: ChainFamily;
  slow: { label: string; estimatedFeeNative: string; estimatedSeconds: number; raw: Record<string, string | number> };
  standard: { label: string; estimatedFeeNative: string; estimatedSeconds: number; raw: Record<string, string | number> };
  fast: { label: string; estimatedFeeNative: string; estimatedSeconds: number; raw: Record<string, string | number> };
  nativeSymbol: string;
  provider: string;
  lastUpdated: string;
}

export type TransactionType = 'send' | 'receive' | 'swap' | 'bridge' | 'contract_call' | 'approval' | 'unknown';
export type TransactionStatus = 'pending' | 'confirming' | 'confirmed' | 'failed' | 'replaced';

export interface CustomTokenConfig {
  networkId: NetworkId;
  contractAddress: string;
  symbol: string;
  name: string;
  decimals: number;
  logoUri?: string;
  coingeckoId?: string;
  verified: boolean;
  source: 'trusted_list' | 'onchain_rpc';
}

export interface TokenMetadataLookupResult {
  networkId: NetworkId;
  contractAddress: string;
  symbol: string;
  name: string;
  decimals: number;
  logoUri?: string;
  coingeckoId?: string;
  verified: boolean;
  source: 'trusted_list' | 'onchain_rpc';
  warning?: string;
}

export interface SwapNetworkCapability {
  networkId: NetworkId;
  name: string;
  shortName: string;
  isTestnet: boolean;
  supported: boolean;
  providerConfigured: boolean;
  mainnetBlocked: boolean;
  providerName: string;
  reason?: string;
}

export interface NormalizedTransaction {
  hash: string;
  networkId: NetworkId;
  family: ChainFamily;
  type: TransactionType;
  status: TransactionStatus;
  from: string;
  to: string;
  amount: string; // formatted amount
  rawAmount: string;
  symbol: string;
  tokenAddress?: string | null;
  feeNative?: string;
  platformFeeAmount?: string;
  platformFeeAsset?: string;
  blockNumber?: number | null;
  confirmations?: number;
  timestamp: string | null;
  lastCheckedAt?: string | null;
  explorerUrl: string;
}

export interface MarketCoin {
  id: string;
  symbol: string;
  name: string;
  image: string;
  currentPriceUsd: number | null;
  currentPriceInr: number | null;
  marketCapUsd: number | null;
  marketCapRank: number | null;
  totalVolumeUsd: number | null;
  high24hUsd: number | null;
  low24hUsd: number | null;
  priceChangePercentage24h: number | null;
  circulatingSupply: number | null;
  lastUpdated: string;
}

export interface TrendingCoin {
  id: string;
  symbol: string;
  name: string;
  thumb: string;
  marketCapRank: number | null;
  priceBtc?: number;
}

export interface MarketChartPoint {
  timestamp: number;
  price: number;
}

export interface PortfolioAssetItem {
  networkId: NetworkId;
  symbol: string;
  name: string;
  contractAddress: string | null;
  isNative: boolean;
  balance: string;
  priceUsd: number | null;
  priceInr: number | null;
  change24hPct: number | null;
  valueUsd: number | null;
  valueInr: number | null;
  allocationPct: number | null;
  logoUri?: string;
  coingeckoId?: string;
}

export interface PortfolioSummary {
  totalValueUsd: number | null;
  totalValueInr: number | null;
  priceProvider: string;
  lastUpdated: string | null;
  priceDataStatus: ProviderAvailabilityStatus;
  networkStatuses: Array<{
    networkId: NetworkId;
    status: ProviderAvailabilityStatus;
    provider: string;
    message?: string;
  }>;
  assets: PortfolioAssetItem[];
}

export interface SwapQuoteRequest {
  networkId: NetworkId;
  sellToken: string; // 'native' or contract/mint address
  buyToken: string;
  sellAmountBaseUnits: string;
  takerAddress: string;
  slippageBps: number;
}

export interface SwapQuote {
  provider: '0x' | '1inch' | 'jupiter';
  networkId: NetworkId;
  sellToken: string;
  buyToken: string;
  sellAmountBaseUnits: string;
  buyAmountBaseUnits: string;
  minBuyAmountBaseUnits: string;
  estimatedGas?: string;
  priceImpactPct?: string | null;
  allowanceTarget?: string | null;
  routes: Array<{ protocol: string; sharePct: number }>;
  transactionPayload: {
    // For EVM: to, data, value, gas, gasPrice
    // For Solana: serializedTransactionBase64
    [key: string]: unknown;
  };
  fetchedAt: string;
}

export interface BridgeQuoteRequest {
  fromNetworkId: NetworkId;
  toNetworkId: NetworkId;
  fromTokenAddress: string;
  toTokenAddress: string;
  fromAmountBaseUnits: string;
  fromAddress: string;
  toAddress: string;
  slippage: number; // e.g. 0.005 for 0.5%
}

export interface BridgeQuote {
  provider: 'lifi';
  id: string;
  fromNetworkId: NetworkId;
  toNetworkId: NetworkId;
  fromTokenSymbol: string;
  toTokenSymbol: string;
  fromAmountBaseUnits: string;
  toAmountBaseUnits: string;
  toAmountMinBaseUnits: string;
  estimatedDurationSeconds: number;
  feeCostsUsd: string;
  gasCostsUsd: string;
  toolName: string;
  steps: Array<{
    type: string;
    tool: string;
    fromChainId: number;
    toChainId: number;
  }>;
  transactionRequest?: {
    to: string;
    data: string;
    value: string;
    chainId: number;
    gasLimit?: string;
    gasPrice?: string;
  };
  approvalAddress?: string;
  fetchedAt: string;
}

export interface FiatRampSessionRequest {
  mode: 'buy' | 'sell';
  provider: 'transak' | 'moonpay';
  fiatCurrency: string; // e.g. USD, INR
  fiatAmount?: number;
  cryptoCurrency: string;
  cryptoAmount?: number;
  networkId: NetworkId;
  walletAddress: string;
  countryCode?: string;
}

export interface FiatRampInfo {
  provider: 'transak' | 'moonpay';
  configured: boolean;
  environment: string;
  widgetUrl: string | null;
  supportedFiats: string[];
  inrSupported: boolean;
  kycRequired: boolean;
  disclosures: string[];
  feeSummary: string;
  message?: string;
}

export interface RiskWarning {
  severity: 'info' | 'warning' | 'critical';
  code: string;
  title: string;
  description: string;
}

export interface TransactionSimulationResult {
  safeToProceed: boolean;
  warnings: RiskWarning[];
  addressValid: boolean;
  chainVerified: boolean;
  simulatedSuccess: boolean | null;
  estimatedGasUsed?: string;
  provider: string;
}

export interface ApiProviderHealth {
  key: string;
  name: string;
  category: 'rpc' | 'market' | 'swap' | 'bridge' | 'fiat' | 'indexer' | 'database';
  configured: boolean;
  status: ProviderAvailabilityStatus;
  latencyMs: number | null;
  endpointMasked?: string;
  message?: string;
  checkedAt: string;
}

export interface PriceAlertRule {
  id: string;
  coinId: string;
  symbol: string;
  targetPriceUsd: number;
  condition: 'above' | 'below';
  enabled: boolean;
  triggeredAt: string | null;
  createdAt: string;
}
