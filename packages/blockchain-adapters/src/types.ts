import type {
  CustomTokenConfig,
  FeeEstimate,
  NetworkBalanceResult,
  NetworkId,
  NormalizedTransaction,
  ProviderResponse,
  TokenMetadataLookupResult,
  TransactionStatus,
} from '@wallet/shared';

export interface RpcEndpointConfig {
  primaryUrl?: string;
  backupUrl?: string;
  expectedChainId?: number;
  explorerApiKey?: string;
  alchemyApiKey?: string;
  heliusApiKey?: string;
  timeoutMs?: number;
  maxRetries?: number;
}

export interface AdapterHealthCheck {
  ok: boolean;
  status: 'CONNECTED' | 'DISCONNECTED' | 'NOT_CONFIGURED' | 'RATE_LIMITED' | 'ERROR';
  latencyMs: number | null;
  blockHeight?: number;
  chainIdVerified?: boolean;
  message?: string;
}

export interface BlockchainAdapter {
  readonly networkId: NetworkId;
  checkHealth(): Promise<AdapterHealthCheck>;
  isValidAddress(address: string): boolean;
  getBalances(address: string, customTokens?: CustomTokenConfig[]): Promise<NetworkBalanceResult>;
  inspectTokenMetadata?(contractAddress: string): Promise<ProviderResponse<TokenMetadataLookupResult>>;
  estimateFees(params?: { from?: string; to?: string; amountBaseUnits?: string }): Promise<ProviderResponse<FeeEstimate>>;
  broadcastTransaction(signedPayload: string): Promise<ProviderResponse<{ txHash: string }>>;
  getTransactionStatus(txHash: string): Promise<ProviderResponse<{ status: TransactionStatus; confirmations: number; blockNumber?: number | null }>>;
  getTransactionHistory(address: string, limit?: number): Promise<ProviderResponse<NormalizedTransaction[]>>;
}
