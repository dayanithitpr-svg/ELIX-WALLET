import {
  Connection,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
} from '@solana/web3.js';
import {
  formatProviderFailures,
  getExplorerTxUrl,
  sanitizeErrorMessage,
  SUPPORTED_NETWORKS,
  WELL_KNOWN_TOKENS,
  type CustomTokenConfig,
  type FeeEstimate,
  type NetworkBalanceResult,
  type NetworkId,
  type NormalizedTransaction,
  type ProviderFailureRecord,
  type ProviderResponse,
  type TokenBalance,
  type TokenMetadataLookupResult,
  type TransactionStatus,
} from '@wallet/shared';
import type { AdapterHealthCheck, BlockchainAdapter, RpcEndpointConfig } from '../types.js';

const SPL_TOKEN_PROGRAM_ID = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const SPL_TOKEN_2022_PROGRAM_ID = new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');
const SOLANA_MAINNET_GENESIS_HASH = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const SOLANA_DEVNET_GENESIS_HASH = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const CLUSTER_VERIFY_CACHE_TTL_MS = 300_000;

function formatLamports(lamports: number): string {
  return (lamports / LAMPORTS_PER_SOL).toFixed(9).replace(/\.?0+$/, '') || '0';
}

function sanitizeRpcError(err: unknown, secrets: string[]): string {
  return sanitizeErrorMessage(err, secrets, 'Unknown Solana RPC error');
}

function createTimedFetch(timeoutMs: number): typeof globalThis.fetch {
  return async (input, init) => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error(`Solana RPC request timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    const callerSignal = init?.signal;
    const onCallerAbort = () => controller.abort(callerSignal?.reason);
    if (callerSignal) {
      if (callerSignal.aborted) {
        clearTimeout(timer);
        controller.abort(callerSignal.reason);
      } else {
        callerSignal.addEventListener('abort', onCallerAbort, { once: true });
      }
    }

    try {
      return await globalThis.fetch(input, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    }
  };
}

export class SolanaAdapter implements BlockchainAdapter {
  readonly networkId: NetworkId;
  private readonly endpoints: string[];
  private readonly connections: Connection[];
  private readonly heliusApiKey: string;
  private readonly timeoutMs: number;
  private readonly timedFetch: typeof globalThis.fetch;
  private readonly verifiedEndpointAt = new Map<string, number>();

  constructor(networkId: 'solana' | 'solana-devnet', config: RpcEndpointConfig) {
    this.networkId = networkId;
    this.heliusApiKey = (config.heliusApiKey ?? '').trim();
    this.timeoutMs = config.timeoutMs ?? 15_000;
    this.timedFetch = createTimedFetch(this.timeoutMs);
    this.endpoints = [config.primaryUrl, config.backupUrl].filter(
      (u): u is string => Boolean(u && u.trim().length > 0)
    );
    this.connections = this.endpoints.map(
      (url) =>
        new Connection(url, {
          commitment: 'confirmed',
          fetch: this.timedFetch,
        })
    );
  }

  private get providerLabel(): string {
    if (this.endpoints.length === 0) return 'Solana RPC Not Configured';
    try {
      return `Solana RPC (${new URL(this.endpoints[0]!).hostname})`;
    } catch {
      return 'Solana RPC';
    }
  }

  private async verifyClusterAndRun<T>(
    fn: (conn: Connection) => Promise<T>,
    forceClusterCheck = false
  ): Promise<T> {
    if (this.connections.length === 0) {
      throw new Error('Solana RPC URL is not configured');
    }
    const expectedGenesis =
      this.networkId === 'solana' ? SOLANA_MAINNET_GENESIS_HASH : SOLANA_DEVNET_GENESIS_HASH;

    const failures: ProviderFailureRecord[] = [];
    const now = Date.now();
    for (let i = 0; i < this.connections.length; i++) {
      const conn = this.connections[i]!;
      const endpoint = this.endpoints[i] ?? String(i);
      try {
        const verifiedAt = this.verifiedEndpointAt.get(endpoint);
        const cacheValid =
          !forceClusterCheck &&
          verifiedAt !== undefined &&
          now - verifiedAt < CLUSTER_VERIFY_CACHE_TTL_MS;

        if (!cacheValid) {
          const genesisHash = await conn.getGenesisHash();
          if (typeof genesisHash !== 'string' || !genesisHash.trim()) {
            this.verifiedEndpointAt.delete(endpoint);
            throw new Error(
              `INVALID_GENESIS_RESPONSE: Solana RPC returned invalid genesis hash for ${this.networkId}`
            );
          }
          if (genesisHash !== expectedGenesis) {
            this.verifiedEndpointAt.delete(endpoint);
            throw new Error(
              `CLUSTER_MISMATCH: Solana RPC returned genesis ${genesisHash}, expected ${this.networkId} (${expectedGenesis})`
            );
          }
          this.verifiedEndpointAt.set(endpoint, now);
        }
        return await fn(conn);
      } catch (err) {
        this.verifiedEndpointAt.delete(endpoint);
        failures.push({
          role: i === 0 ? 'primary' : 'backup',
          error: err,
        });
      }
    }
    throw new Error(
      formatProviderFailures(failures, [this.heliusApiKey], 'All Solana RPC endpoints failed')
    );
  }

  isValidAddress(address: string): boolean {
    try {
      new PublicKey(address);
      return true;
    } catch {
      return false;
    }
  }

  async checkHealth(): Promise<AdapterHealthCheck> {
    if (this.connections.length === 0) {
      return {
        ok: false,
        status: 'NOT_CONFIGURED',
        latencyMs: null,
        chainIdVerified: false,
        message: 'API Not Configured: Missing Solana RPC URL',
      };
    }
    const start = Date.now();
    try {
      const slot = await this.verifyClusterAndRun((c) => c.getSlot(), true);
      return {
        ok: true,
        status: 'CONNECTED',
        latencyMs: Date.now() - start,
        blockHeight: slot,
        chainIdVerified: true,
      };
    } catch (err) {
      const msg = sanitizeRpcError(err, [this.heliusApiKey]);
      return {
        ok: false,
        status: msg.includes('429') ? 'RATE_LIMITED' : msg.includes('CLUSTER_MISMATCH') ? 'ERROR' : 'DISCONNECTED',
        latencyMs: Date.now() - start,
        chainIdVerified: false,
        message: msg,
      };
    }
  }

  async inspectTokenMetadata(
    mintAddress: string
  ): Promise<ProviderResponse<TokenMetadataLookupResult>> {
    const net = SUPPORTED_NETWORKS[this.networkId];
    if (!this.isValidAddress(mintAddress)) {
      return {
        status: 'error',
        provider: this.providerLabel,
        lastUpdated: null,
        data: null,
        message: `Invalid SPL mint address for ${net.name}.`,
      };
    }

    const trusted = WELL_KNOWN_TOKENS.find(
      (t) => t.networkId === this.networkId && t.address === mintAddress
    );
    if (trusted) {
      return {
        status: 'ok',
        provider: 'ELIX Verified Token Registry',
        lastUpdated: new Date().toISOString(),
        data: {
          networkId: this.networkId,
          contractAddress: trusted.address,
          symbol: trusted.symbol,
          name: trusted.name,
          decimals: trusted.decimals,
          logoUri: trusted.logoUri,
          coingeckoId: trusted.coingeckoId,
          verified: true,
          source: 'trusted_list',
        },
      };
    }

    if (this.connections.length === 0) {
      return {
        status: 'api_not_configured',
        provider: 'Solana RPC Not Configured',
        lastUpdated: null,
        data: null,
        message: `Solana RPC URL not configured for ${net.name}`,
      };
    }

    try {
      const mintPubkey = new PublicKey(mintAddress);
      const parsedInfo = await this.verifyClusterAndRun((conn) =>
        conn.getParsedAccountInfo(mintPubkey)
      );
      const parsedData = (parsedInfo.value?.data as {
        parsed?: { type?: string; info?: { decimals?: number } };
      } | null)?.parsed;
      if (!parsedInfo.value || parsedData?.type !== 'mint' || typeof parsedData.info?.decimals !== 'number') {
        return {
          status: 'error',
          provider: this.providerLabel,
          lastUpdated: null,
          data: null,
          message: 'Address is not a valid initialized SPL token mint on this network.',
        };
      }

      const decimals = parsedData.info.decimals;
      let symbol = `${mintAddress.slice(0, 4)}...${mintAddress.slice(-4)}`;
      let name = 'SPL Token';
      let logoUri: string | undefined;

      if (this.heliusApiKey && this.endpoints[0]?.includes('helius')) {
        try {
          const res = await this.timedFetch(this.endpoints[0], {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'getAsset',
              params: { id: mintAddress },
            }),
          });
          if (res.ok) {
            const json = (await res.json()) as {
              result?: {
                content?: { metadata?: { symbol?: string; name?: string }; links?: { image?: string } };
                token_info?: { symbol?: string };
              };
            };
            const sym = (
              json.result?.token_info?.symbol ?? json.result?.content?.metadata?.symbol ?? ''
            )
              .replace(/[\r\n\t]+/g, ' ')
              .trim();
            const nm = (json.result?.content?.metadata?.name ?? '')
              .replace(/[\r\n\t]+/g, ' ')
              .trim();
            if (sym && sym.length <= 24) symbol = sym;
            if (nm && nm.length <= 64) name = nm;
            if (json.result?.content?.links?.image) logoUri = json.result.content.links.image;
          }
        } catch {
          // Optional DAS enrichment failed; fall back to validated on-chain mint decimals
        }
      }

      return {
        status: 'ok',
        provider: this.providerLabel,
        lastUpdated: new Date().toISOString(),
        data: {
          networkId: this.networkId,
          contractAddress: mintAddress,
          symbol,
          name,
          decimals,
          logoUri,
          verified: false,
          source: 'onchain_rpc',
          warning:
            'Unverified custom SPL mint verified on-chain. Confirm the mint address carefully before transacting.',
        },
      };
    } catch (err) {
      const msg = sanitizeRpcError(err, [this.heliusApiKey]);
      return {
        status: msg.includes('429') ? 'rate_limited' : 'data_unavailable',
        provider: this.providerLabel,
        lastUpdated: null,
        data: null,
        message: msg,
      };
    }
  }

  async getBalances(address: string, customTokens: CustomTokenConfig[] = []): Promise<NetworkBalanceResult> {
    const net = SUPPORTED_NETWORKS[this.networkId];
    const now = new Date().toISOString();

    if (!this.isValidAddress(address)) {
      return {
        networkId: this.networkId,
        address,
        status: 'error',
        provider: this.providerLabel,
        lastUpdated: now,
        nativeBalance: null,
        tokens: [],
        error: 'Invalid Solana address',
      };
    }

    if (this.connections.length === 0) {
      return {
        networkId: this.networkId,
        address,
        status: 'api_not_configured',
        provider: 'Solana RPC Not Configured',
        lastUpdated: now,
        nativeBalance: null,
        tokens: [],
        error: `Solana RPC URL not configured for ${net.name}`,
      };
    }

    try {
      const owner = new PublicKey(address);
      const [lamports, splLegacy, spl2022] = await this.verifyClusterAndRun((conn) =>
        Promise.all([
          conn.getBalance(owner),
          conn.getParsedTokenAccountsByOwner(owner, { programId: SPL_TOKEN_PROGRAM_ID }),
          conn
            .getParsedTokenAccountsByOwner(owner, { programId: SPL_TOKEN_2022_PROGRAM_ID })
            .catch(() => ({ value: [] })),
        ])
      );

      const nativeBalance: TokenBalance = {
        networkId: this.networkId,
        contractAddress: null,
        symbol: net.nativeSymbol,
        name: net.nativeName,
        decimals: 9,
        rawBalance: String(lamports),
        formattedBalance: formatLamports(lamports),
        coingeckoId: net.coingeckoId,
        isNative: true,
      };

      const knownByMint = new Map(
        WELL_KNOWN_TOKENS.filter((t) => t.networkId === this.networkId).map((t) => [t.address, t])
      );
      const customByMint = new Map(
        customTokens
          .filter((t) => t.networkId === this.networkId && this.isValidAddress(t.contractAddress))
          .map((t) => [t.contractAddress, t])
      );

      const tokens: TokenBalance[] = [];
      const seenMints = new Set<string>();
      for (const acc of [...splLegacy.value, ...spl2022.value]) {
        const parsed = acc.account.data.parsed as {
          info?: {
            mint?: string;
            tokenAmount?: { amount: string; decimals: number; uiAmountString?: string };
          };
        };
        const mint = parsed.info?.mint;
        const amt = parsed.info?.tokenAmount;
        if (!mint || !amt) continue;
        seenMints.add(mint);
        const meta = knownByMint.get(mint);
        const customMeta = customByMint.get(mint);
        tokens.push({
          networkId: this.networkId,
          contractAddress: mint,
          symbol: meta?.symbol ?? customMeta?.symbol ?? `${mint.slice(0, 4)}...${mint.slice(-4)}`,
          name: meta?.name ?? customMeta?.name ?? 'SPL Token',
          decimals: amt.decimals,
          rawBalance: amt.amount,
          formattedBalance: amt.uiAmountString ?? '0',
          coingeckoId: meta?.coingeckoId ?? customMeta?.coingeckoId,
          logoUri: meta?.logoUri ?? customMeta?.logoUri,
          isNative: false,
        });
      }
      for (const [mint, customMeta] of customByMint.entries()) {
        if (seenMints.has(mint)) continue;
        tokens.push({
          networkId: this.networkId,
          contractAddress: mint,
          symbol: customMeta.symbol,
          name: customMeta.name,
          decimals: customMeta.decimals,
          rawBalance: '0',
          formattedBalance: '0',
          coingeckoId: customMeta.coingeckoId,
          logoUri: customMeta.logoUri,
          isNative: false,
        });
      }

      return {
        networkId: this.networkId,
        address,
        status: 'ok',
        provider: this.providerLabel,
        lastUpdated: now,
        nativeBalance,
        tokens,
      };
    } catch (err) {
      const msg = sanitizeRpcError(err, [this.heliusApiKey]);
      return {
        networkId: this.networkId,
        address,
        status: msg.includes('429') ? 'rate_limited' : 'data_unavailable',
        provider: this.providerLabel,
        lastUpdated: now,
        nativeBalance: null,
        tokens: [],
        error: msg,
      };
    }
  }

  async estimateFees(): Promise<ProviderResponse<FeeEstimate>> {
    const net = SUPPORTED_NETWORKS[this.networkId];
    if (this.connections.length === 0) {
      return {
        status: 'api_not_configured',
        provider: 'Solana RPC Not Configured',
        lastUpdated: null,
        data: null,
        message: 'Solana RPC URL not configured',
      };
    }

    try {
      const baseLamports = 5000;
      const priorityFees = await this.verifyClusterAndRun((conn) =>
        conn.getRecentPrioritizationFees().catch(() => [])
      );
      const nonZero = priorityFees
        .map((p) => p.prioritizationFee)
        .filter((f) => f > 0)
        .sort((a, b) => a - b);

      const medianMicroLamports = nonZero.length > 0 ? nonZero[Math.floor(nonZero.length / 2)]! : 0;
      const extraLamports = Math.ceil((medianMicroLamports * 200_000) / 1_000_000);
      const now = new Date().toISOString();

      return {
        status: 'ok',
        provider: this.providerLabel,
        lastUpdated: now,
        data: {
          networkId: this.networkId,
          family: 'solana',
          nativeSymbol: net.nativeSymbol,
          provider: this.providerLabel,
          lastUpdated: now,
          slow: {
            label: 'Base Fee',
            estimatedFeeNative: formatLamports(baseLamports),
            estimatedSeconds: 2,
            raw: { lamports: baseLamports },
          },
          standard: {
            label: 'Standard',
            estimatedFeeNative: formatLamports(baseLamports + extraLamports),
            estimatedSeconds: 1,
            raw: { lamports: baseLamports + extraLamports },
          },
          fast: {
            label: 'Priority',
            estimatedFeeNative: formatLamports(baseLamports + extraLamports * 3 + 5000),
            estimatedSeconds: 1,
            raw: { lamports: baseLamports + extraLamports * 3 + 5000 },
          },
        },
      };
    } catch (err) {
      return {
        status: 'data_unavailable',
        provider: this.providerLabel,
        lastUpdated: null,
        data: null,
        message: sanitizeRpcError(err, [this.heliusApiKey]),
      };
    }
  }

  async prepareUnsignedNativeTransfer(params: {
    fromAddress: string;
    toAddress: string;
    lamports: number;
  }): Promise<{ serializedTransactionBase64: string; blockhash: string; lastValidBlockHeight: number }> {
    if (!this.isValidAddress(params.fromAddress) || !this.isValidAddress(params.toAddress)) {
      throw new Error('Invalid Solana address');
    }

    const fromPubkey = new PublicKey(params.fromAddress);
    const toPubkey = new PublicKey(params.toAddress);

    const { blockhash, lastValidBlockHeight } = await this.verifyClusterAndRun((conn) =>
      conn.getLatestBlockhash('confirmed')
    );

    const tx = new Transaction({
      feePayer: fromPubkey,
      blockhash,
      lastValidBlockHeight,
    }).add(
      SystemProgram.transfer({
        fromPubkey,
        toPubkey,
        lamports: params.lamports,
      })
    );

    const serializedTransactionBase64 = tx
      .serialize({ requireAllSignatures: false, verifySignatures: false })
      .toString('base64');

    return { serializedTransactionBase64, blockhash, lastValidBlockHeight };
  }

  async broadcastTransaction(signedBase64: string): Promise<ProviderResponse<{ txHash: string }>> {
    if (this.connections.length === 0) {
      return {
        status: 'api_not_configured',
        provider: 'Solana RPC Not Configured',
        lastUpdated: null,
        data: null,
        message: 'Solana RPC URL not configured',
      };
    }
    try {
      const rawBytes = Buffer.from(signedBase64, 'base64');
      const signature = await this.verifyClusterAndRun((conn) =>
        conn.sendRawTransaction(rawBytes, {
          skipPreflight: false,
          preflightCommitment: 'confirmed',
        })
      );
      return {
        status: 'ok',
        provider: this.providerLabel,
        lastUpdated: new Date().toISOString(),
        data: { txHash: signature },
      };
    } catch (err) {
      return {
        status: 'error',
        provider: this.providerLabel,
        lastUpdated: new Date().toISOString(),
        data: null,
        message: sanitizeRpcError(err, [this.heliusApiKey]),
      };
    }
  }

  async getTransactionStatus(
    txHash: string
  ): Promise<ProviderResponse<{ status: TransactionStatus; confirmations: number; blockNumber?: number | null }>> {
    try {
      const statuses = await this.verifyClusterAndRun((conn) =>
        conn.getSignatureStatuses([txHash], { searchTransactionHistory: true })
      );
      const info = statuses.value[0];
      if (!info) {
        return {
          status: 'ok',
          provider: this.providerLabel,
          lastUpdated: new Date().toISOString(),
          data: { status: 'pending', confirmations: 0, blockNumber: null },
        };
      }
      const failed = Boolean(info.err);
      const confirmed = info.confirmationStatus === 'confirmed' || info.confirmationStatus === 'finalized';
      return {
        status: 'ok',
        provider: this.providerLabel,
        lastUpdated: new Date().toISOString(),
        data: {
          status: failed ? 'failed' : confirmed ? 'confirmed' : 'confirming',
          confirmations: info.confirmations ?? (info.confirmationStatus === 'finalized' ? 32 : 1),
          blockNumber: info.slot,
        },
      };
    } catch (err) {
      return {
        status: 'data_unavailable',
        provider: this.providerLabel,
        lastUpdated: null,
        data: null,
        message: sanitizeRpcError(err, [this.heliusApiKey]),
      };
    }
  }

  async getTransactionHistory(
    address: string,
    limit = 20
  ): Promise<ProviderResponse<NormalizedTransaction[]>> {
    const net = SUPPORTED_NETWORKS[this.networkId];
    if (!this.isValidAddress(address)) {
      return {
        status: 'error',
        provider: this.providerLabel,
        lastUpdated: null,
        data: null,
        message: 'Invalid Solana address',
      };
    }

    // Prefer Helius Enhanced Transactions API when HELIUS_API_KEY is configured (strictly separated Mainnet vs Devnet)
    if (this.heliusApiKey) {
      const heliusApiBase =
        this.networkId === 'solana'
          ? 'https://api-mainnet.helius-rpc.com'
          : 'https://api-devnet.helius-rpc.com';
      try {
        const url = `${heliusApiBase}/v0/addresses/${address}/transactions?api-key=${encodeURIComponent(
          this.heliusApiKey
        )}&limit=${limit}`;
        const res = await this.timedFetch(url);
        if (res.status === 429) {
          return {
            status: 'rate_limited',
            provider: 'Helius Enhanced Transactions API',
            lastUpdated: null,
            data: null,
            message: 'Helius Enhanced Transactions API rate limit reached (HTTP 429)',
          };
        }
        if (res.ok) {
          const items = (await res.json()) as Array<{
            signature: string;
            type?: string;
            fee?: number;
            slot?: number;
            timestamp?: number;
            transactionError?: unknown;
            nativeTransfers?: Array<{ fromUserAccount?: string; toUserAccount?: string; amount?: number }>;
            tokenTransfers?: Array<{
              fromUserAccount?: string;
              toUserAccount?: string;
              tokenAmount?: number;
              mint?: string;
            }>;
          }>;

          const knownByMint = new Map(
            WELL_KNOWN_TOKENS.filter((t) => t.networkId === this.networkId).map((t) => [t.address, t])
          );

          const txs: NormalizedTransaction[] = items.map((item) => {
            const nt =
              item.nativeTransfers?.find(
                (t) =>
                  (t.fromUserAccount === address || t.toUserAccount === address) &&
                  typeof t.amount === 'number' &&
                  t.amount > 0
              ) ?? item.nativeTransfers?.[0];
            const tt =
              item.tokenTransfers?.find(
                (t) =>
                  (t.fromUserAccount === address || t.toUserAccount === address) &&
                  typeof t.tokenAmount === 'number' &&
                  t.tokenAmount > 0
              ) ?? item.tokenTransfers?.[0];

            if (tt && typeof tt.tokenAmount === 'number' && (!nt || (nt.amount ?? 0) === 0)) {
              const isSend = tt.fromUserAccount === address;
              const isReceive = tt.toUserAccount === address;
              const meta = tt.mint ? knownByMint.get(tt.mint) : undefined;
              const symbol =
                meta?.symbol ??
                (tt.mint ? `${tt.mint.slice(0, 4)}...${tt.mint.slice(-4)}` : 'SPL');
              return {
                hash: item.signature,
                networkId: this.networkId,
                family: 'solana',
                type:
                  item.type === 'SWAP'
                    ? 'swap'
                    : isSend
                      ? 'send'
                      : isReceive
                        ? 'receive'
                        : 'unknown',
                status: item.transactionError ? 'failed' : 'confirmed',
                from: tt.fromUserAccount ?? '',
                to: tt.toUserAccount ?? '',
                amount: String(tt.tokenAmount),
                rawAmount: String(tt.tokenAmount),
                symbol,
                tokenAddress: tt.mint ?? null,
                feeNative: typeof item.fee === 'number' ? formatLamports(item.fee) : undefined,
                blockNumber: item.slot ?? null,
                timestamp: item.timestamp ? new Date(item.timestamp * 1000).toISOString() : null,
                explorerUrl: getExplorerTxUrl(this.networkId, item.signature),
              };
            }

            if (nt) {
              const isSend = nt.fromUserAccount === address;
              const isReceive = nt.toUserAccount === address;
              const lamports = typeof nt.amount === 'number' ? nt.amount : 0;
              return {
                hash: item.signature,
                networkId: this.networkId,
                family: 'solana',
                type:
                  item.type === 'SWAP'
                    ? 'swap'
                    : isSend
                      ? 'send'
                      : isReceive
                        ? 'receive'
                        : 'unknown',
                status: item.transactionError ? 'failed' : 'confirmed',
                from: nt.fromUserAccount ?? '',
                to: nt.toUserAccount ?? '',
                amount: formatLamports(lamports),
                rawAmount: String(lamports),
                symbol: net.nativeSymbol,
                feeNative: typeof item.fee === 'number' ? formatLamports(item.fee) : undefined,
                blockNumber: item.slot ?? null,
                timestamp: item.timestamp ? new Date(item.timestamp * 1000).toISOString() : null,
                explorerUrl: getExplorerTxUrl(this.networkId, item.signature),
              };
            }

            // Do not invent transfer details when API response omits transfer arrays
            return {
              hash: item.signature,
              networkId: this.networkId,
              family: 'solana',
              type: item.type === 'SWAP' ? 'swap' : 'unknown',
              status: item.transactionError ? 'failed' : 'confirmed',
              from: '',
              to: '',
              amount: '0',
              rawAmount: '0',
              symbol: net.nativeSymbol,
              feeNative: typeof item.fee === 'number' ? formatLamports(item.fee) : undefined,
              blockNumber: item.slot ?? null,
              timestamp: item.timestamp ? new Date(item.timestamp * 1000).toISOString() : null,
              explorerUrl: getExplorerTxUrl(this.networkId, item.signature),
            };
          });

          return {
            status: 'ok',
            provider: 'Helius Enhanced Transactions API',
            lastUpdated: new Date().toISOString(),
            data: txs,
          };
        }
      } catch {
        // Fallback to standard Solana RPC history below
      }
    }

    if (this.connections.length === 0) {
      return {
        status: 'api_not_configured',
        provider: 'Solana RPC Not Configured',
        lastUpdated: null,
        data: null,
        message: 'Solana RPC URL not configured',
      };
    }

    try {
      const pubkey = new PublicKey(address);
      const sigs = await this.verifyClusterAndRun((conn) =>
        conn.getSignaturesForAddress(pubkey, { limit })
      );

      if (sigs.length === 0) {
        return {
          status: 'ok',
          provider: this.providerLabel,
          lastUpdated: new Date().toISOString(),
          data: [],
        };
      }

      const parsedTxs = await this.verifyClusterAndRun((conn) =>
        conn.getParsedTransactions(
          sigs.map((s) => s.signature),
          { maxSupportedTransactionVersion: 0 }
        )
      );

      const normalized: NormalizedTransaction[] = sigs.map((sigInfo, i) => {
        const parsed = parsedTxs[i];
        const keys = parsed?.transaction.message.accountKeys ?? [];
        const myIndex = keys.findIndex((k) => k.pubkey.toBase58() === address);

        let deltaLamports = 0;
        if (myIndex >= 0 && parsed?.meta) {
          const pre = parsed.meta.preBalances[myIndex] ?? 0;
          const post = parsed.meta.postBalances[myIndex] ?? 0;
          deltaLamports = post - pre;
        }

        const feeLamports = parsed?.meta?.fee ?? 0;
        const isSend = deltaLamports < 0;
        const absLamports = Math.abs(
          isSend && myIndex === 0 ? deltaLamports + feeLamports : deltaLamports
        );

        const counterparty =
          keys.find((k) => k.pubkey.toBase58() !== address)?.pubkey.toBase58() ?? address;

        return {
          hash: sigInfo.signature,
          networkId: this.networkId,
          family: 'solana',
          type: isSend ? 'send' : 'receive',
          status: sigInfo.err ? 'failed' : 'confirmed',
          from: isSend ? address : counterparty,
          to: isSend ? counterparty : address,
          amount: formatLamports(absLamports),
          rawAmount: String(absLamports),
          symbol: net.nativeSymbol,
          feeNative: formatLamports(feeLamports),
          blockNumber: sigInfo.slot,
          timestamp: sigInfo.blockTime
            ? new Date(sigInfo.blockTime * 1000).toISOString()
            : null,
          explorerUrl: getExplorerTxUrl(this.networkId, sigInfo.signature),
        };
      });

      return {
        status: 'ok',
        provider: this.providerLabel,
        lastUpdated: new Date().toISOString(),
        data: normalized,
      };
    } catch (err) {
      const msg = sanitizeRpcError(err, [this.heliusApiKey]);
      return {
        status: msg.includes('429') ? 'rate_limited' : 'data_unavailable',
        provider: this.providerLabel,
        lastUpdated: null,
        data: null,
        message: msg,
      };
    }
  }
}
