import {
  createPublicClient,
  encodeFunctionData,
  erc20Abi,
  formatEther,
  formatUnits,
  http,
  isAddress,
  parseEther,
  type Chain,
  type Hex,
  type PublicClient,
} from 'viem';
import {
  arbitrum,
  avalanche,
  bsc,
  mainnet,
  optimism,
  polygon,
  sepolia,
} from 'viem/chains';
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
  type RiskWarning,
  type TokenBalance,
  type TokenMetadataLookupResult,
  type TransactionSimulationResult,
  type TransactionStatus,
} from '@wallet/shared';
import type { AdapterHealthCheck, BlockchainAdapter, RpcEndpointConfig } from '../types.js';

const VIEM_CHAINS: Partial<Record<NetworkId, Chain>> = {
  ethereum: mainnet,
  bsc,
  polygon,
  arbitrum,
  optimism,
  avalanche,
  sepolia,
};

export interface EvmUnsignedTxParams {
  from: `0x${string}`;
  to: `0x${string}`;
  amountFormatted?: string;
  tokenContractAddress?: `0x${string}` | null;
  tokenDecimals?: number;
  data?: Hex;
  gasMultiplierPct?: number;
}

function isRateLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return msg.includes('429') || msg.includes('rate limit') || msg.includes('too many requests');
}

export function encodeErc20ApproveCalldata(
  spenderAddress: `0x${string}`,
  amountBaseUnits: string
): Hex {
  return encodeFunctionData({
    abi: erc20Abi,
    functionName: 'approve',
    args: [spenderAddress, BigInt(amountBaseUnits)],
  });
}

function sanitizeEvmError(err: unknown, secrets: Array<string | undefined>): string {
  return sanitizeErrorMessage(err, secrets, 'Unknown EVM RPC error');
}

const CHAIN_VERIFY_CACHE_TTL_MS = 300_000;

export class EvmAdapter implements BlockchainAdapter {
  readonly networkId: NetworkId;
  private readonly config: RpcEndpointConfig;
  private readonly expectedChainId: number;
  private readonly clients: Array<{ url: string; client: PublicClient }>;
  private readonly verifiedEndpointAt = new Map<string, number>();

  constructor(networkId: NetworkId, config: RpcEndpointConfig) {
    this.networkId = networkId;
    this.config = config;

    const net = SUPPORTED_NETWORKS[networkId];
    if (net.family !== 'evm' || !net.chainId) {
      throw new Error(`${networkId} is not an EVM network`);
    }
    this.expectedChainId = config.expectedChainId ?? net.chainId;

    const urls = [config.primaryUrl, config.backupUrl].filter(
      (u): u is string => Boolean(u && u.trim().length > 0)
    );

    const timeout = config.timeoutMs ?? 15_000;
    const retryCount = Math.min(config.maxRetries ?? 1, 1);

    this.clients = urls.map((url) => ({
      url,
      client: createPublicClient({
        chain: VIEM_CHAINS[networkId],
        transport: http(url, {
          timeout,
          retryCount,
          retryDelay: 250,
        }),
      }),
    }));
  }

  private get providerLabel(): string {
    if (this.clients.length === 0) return 'RPC Not Configured';
    try {
      const host = new URL(this.clients[0]!.url).hostname;
      return `EVM RPC (${host})`;
    } catch {
      return 'EVM RPC';
    }
  }

  isValidAddress(address: string): boolean {
    return isAddress(address);
  }

  private get errorSecrets(): Array<string | undefined> {
    return [this.config.alchemyApiKey, this.config.explorerApiKey];
  }

  /**
   * Executes an RPC operation with primary->backup failover AND strict chain ID validation.
   * Caches verified endpoint chain identity briefly to reduce eth_chainId overhead; never silently falls back to a mismatched network.
   */
  private async withVerifiedClient<T>(
    fn: (client: PublicClient, url: string) => Promise<T>,
    forceChainCheck = false
  ): Promise<T> {
    if (this.clients.length === 0) {
      throw new Error(`RPC URL not configured for ${this.networkId}`);
    }

    const failures: ProviderFailureRecord[] = [];
    const now = Date.now();
    for (let idx = 0; idx < this.clients.length; idx++) {
      const entry = this.clients[idx]!;
      try {
        const verifiedAt = this.verifiedEndpointAt.get(entry.url);
        const cacheValid =
          !forceChainCheck && verifiedAt !== undefined && now - verifiedAt < CHAIN_VERIFY_CACHE_TTL_MS;

        if (!cacheValid) {
          const actualChainId = await entry.client.getChainId();
          if (typeof actualChainId !== 'number' || !Number.isInteger(actualChainId) || actualChainId <= 0) {
            this.verifiedEndpointAt.delete(entry.url);
            throw new Error(
              `INVALID_CHAIN_ID_RESPONSE: RPC endpoint returned invalid chain ID for ${this.networkId}.`
            );
          }
          if (actualChainId !== this.expectedChainId) {
            this.verifiedEndpointAt.delete(entry.url);
            throw new Error(
              `CHAIN_ID_MISMATCH: RPC endpoint returned chain ID ${actualChainId}, expected ${this.expectedChainId} (${this.networkId}). Refusing to use mismatched network.`
            );
          }
          this.verifiedEndpointAt.set(entry.url, now);
        }
        return await fn(entry.client, entry.url);
      } catch (err) {
        this.verifiedEndpointAt.delete(entry.url);
        failures.push({
          role: idx === 0 ? 'primary' : 'backup',
          error: err,
        });
      }
    }

    throw new Error(
      formatProviderFailures(failures, this.errorSecrets, 'All EVM RPC providers failed')
    );
  }

  async checkHealth(): Promise<AdapterHealthCheck> {
    if (this.clients.length === 0) {
      return {
        ok: false,
        status: 'NOT_CONFIGURED',
        latencyMs: null,
        chainIdVerified: false,
        message: 'API Not Configured: Missing RPC URL',
      };
    }

    const start = Date.now();
    try {
      const blockNumber = await this.withVerifiedClient((client) => client.getBlockNumber(), true);
      return {
        ok: true,
        status: 'CONNECTED',
        latencyMs: Date.now() - start,
        blockHeight: Number(blockNumber),
        chainIdVerified: true,
      };
    } catch (err) {
      const msg = sanitizeEvmError(err, this.errorSecrets);
      return {
        ok: false,
        status: isRateLimitError(err) ? 'RATE_LIMITED' : msg.includes('CHAIN_ID_MISMATCH') ? 'ERROR' : 'DISCONNECTED',
        latencyMs: Date.now() - start,
        chainIdVerified: false,
        message: msg,
      };
    }
  }

  async inspectTokenMetadata(
    contractAddress: string
  ): Promise<ProviderResponse<TokenMetadataLookupResult>> {
    const net = SUPPORTED_NETWORKS[this.networkId];
    if (!isAddress(contractAddress)) {
      return {
        status: 'error',
        provider: this.providerLabel,
        lastUpdated: null,
        data: null,
        message: `Invalid contract address for ${net.name}.`,
      };
    }

    const trusted = WELL_KNOWN_TOKENS.find(
      (t) =>
        t.networkId === this.networkId &&
        t.address.toLowerCase() === contractAddress.toLowerCase()
    );
    if (trusted) {
      const now = new Date().toISOString();
      return {
        status: 'ok',
        provider: 'ELIX Verified Token Registry',
        lastUpdated: now,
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

    if (this.clients.length === 0) {
      return {
        status: 'api_not_configured',
        provider: 'RPC Not Configured',
        lastUpdated: null,
        data: null,
        message: `RPC URL not configured for ${net.name}`,
      };
    }

    try {
      const addr = contractAddress as `0x${string}`;
      const meta = await this.withVerifiedClient(async (client) => {
        const [symbolRaw, nameRaw, decimalsRaw] = await Promise.all([
          client.readContract({ address: addr, abi: erc20Abi, functionName: 'symbol' }),
          client.readContract({ address: addr, abi: erc20Abi, functionName: 'name' }),
          client.readContract({ address: addr, abi: erc20Abi, functionName: 'decimals' }),
        ]);

        const decimals = Number(decimalsRaw);
        const symbol = String(symbolRaw ?? '').replace(/[\r\n\t]+/g, ' ').trim();
        const name = String(nameRaw ?? '').replace(/[\r\n\t]+/g, ' ').trim();

        if (!symbol || symbol.length > 24 || !name || name.length > 64) {
          throw new Error('Token contract returned invalid symbol or name metadata.');
        }
        if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) {
          throw new Error('Token contract returned invalid decimals.');
        }

        return { symbol, name, decimals };
      });

      return {
        status: 'ok',
        provider: this.providerLabel,
        lastUpdated: new Date().toISOString(),
        data: {
          networkId: this.networkId,
          contractAddress,
          symbol: meta.symbol,
          name: meta.name,
          decimals: meta.decimals,
          verified: false,
          source: 'onchain_rpc',
          warning:
            'Unverified custom token loaded from on-chain contract metadata. Verify the contract address carefully.',
        },
      };
    } catch (err) {
      return {
        status: isRateLimitError(err) ? 'rate_limited' : 'data_unavailable',
        provider: this.providerLabel,
        lastUpdated: null,
        data: null,
        message: sanitizeEvmError(err, this.errorSecrets),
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
        error: 'Invalid EVM address',
      };
    }

    if (this.clients.length === 0) {
      return {
        networkId: this.networkId,
        address,
        status: 'api_not_configured',
        provider: 'RPC Not Configured',
        lastUpdated: now,
        nativeBalance: null,
        tokens: [],
        error: `RPC URL not configured for ${net.name}`,
      };
    }

    try {
      const evmAddr = address as `0x${string}`;
      const { rawNative, tokens } = await this.withVerifiedClient(async (client, url) => {
        const nativeBal = await client.getBalance({ address: evmAddr });

        const knownTokens = WELL_KNOWN_TOKENS.filter((t) => t.networkId === this.networkId);
        const seenContracts = new Set(knownTokens.map((t) => t.address.toLowerCase()));
        const trackedTokens = [
          ...knownTokens.map((t) => ({
            address: t.address,
            symbol: t.symbol,
            name: t.name,
            decimals: t.decimals,
            coingeckoId: t.coingeckoId as string | undefined,
            logoUri: t.logoUri as string | undefined,
          })),
          ...customTokens
            .filter(
              (t) =>
                t.networkId === this.networkId &&
                isAddress(t.contractAddress) &&
                !seenContracts.has(t.contractAddress.toLowerCase())
            )
            .map((t) => {
              seenContracts.add(t.contractAddress.toLowerCase());
              return {
                address: t.contractAddress,
                symbol: t.symbol,
                name: t.name,
                decimals: t.decimals,
                coingeckoId: t.coingeckoId,
                logoUri: t.logoUri,
              };
            }),
        ];
        const tokenMap = new Map<string, TokenBalance>();

        const tokenResults = await Promise.allSettled(
          trackedTokens.map(async (token) => {
            const bal = await client.readContract({
              address: token.address as `0x${string}`,
              abi: erc20Abi,
              functionName: 'balanceOf',
              args: [evmAddr],
            });
            return {
              networkId: this.networkId,
              contractAddress: token.address,
              symbol: token.symbol,
              name: token.name,
              decimals: token.decimals,
              rawBalance: bal.toString(),
              formattedBalance: formatUnits(bal, token.decimals),
              coingeckoId: token.coingeckoId,
              logoUri: token.logoUri,
              isNative: false,
            } satisfies TokenBalance;
          })
        );

        for (const res of tokenResults) {
          if (res.status === 'fulfilled') {
            tokenMap.set(res.value.contractAddress!.toLowerCase(), res.value);
          }
        }

        // Optional Alchemy enhanced token balance discovery when Alchemy RPC is used
        if (url.includes('alchemy.com')) {
          try {
            const extra = (await client.request({
              method: 'alchemy_getTokenBalances' as any,
              params: [evmAddr] as any,
            })) as { tokenBalances?: Array<{ contractAddress: string; tokenBalance: string | null }> };

            for (const tb of extra?.tokenBalances ?? []) {
              const lower = tb.contractAddress?.toLowerCase();
              if (!lower || tokenMap.has(lower) || !tb.tokenBalance || BigInt(tb.tokenBalance) === 0n) {
                continue;
              }
              try {
                const [symbol, name, decimals] = await Promise.all([
                  client.readContract({ address: tb.contractAddress as `0x${string}`, abi: erc20Abi, functionName: 'symbol' }),
                  client.readContract({ address: tb.contractAddress as `0x${string}`, abi: erc20Abi, functionName: 'name' }),
                  client.readContract({ address: tb.contractAddress as `0x${string}`, abi: erc20Abi, functionName: 'decimals' }),
                ]);
                const raw = BigInt(tb.tokenBalance);
                tokenMap.set(lower, {
                  networkId: this.networkId,
                  contractAddress: tb.contractAddress,
                  symbol: String(symbol),
                  name: String(name),
                  decimals: Number(decimals),
                  rawBalance: raw.toString(),
                  formattedBalance: formatUnits(raw, Number(decimals)),
                  isNative: false,
                });
              } catch {
                // Skip non-standard token metadata
              }
            }
          } catch {
            // Non-Alchemy RPC or method unsupported
          }
        }

        return { rawNative: nativeBal, tokens: Array.from(tokenMap.values()) };
      });

      const nativeBalance: TokenBalance = {
        networkId: this.networkId,
        contractAddress: null,
        symbol: net.nativeSymbol,
        name: net.nativeName,
        decimals: net.nativeDecimals,
        rawBalance: rawNative.toString(),
        formattedBalance: formatEther(rawNative),
        coingeckoId: net.coingeckoId,
        isNative: true,
      };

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
      return {
        networkId: this.networkId,
        address,
        status: isRateLimitError(err) ? 'rate_limited' : 'data_unavailable',
        provider: this.providerLabel,
        lastUpdated: now,
        nativeBalance: null,
        tokens: [],
        error: sanitizeEvmError(err, this.errorSecrets),
      };
    }
  }

  async estimateFees(params?: {
    from?: string;
    to?: string;
    amountBaseUnits?: string;
  }): Promise<ProviderResponse<FeeEstimate>> {
    const net = SUPPORTED_NETWORKS[this.networkId];
    if (this.clients.length === 0) {
      return {
        status: 'api_not_configured',
        provider: 'RPC Not Configured',
        lastUpdated: null,
        data: null,
        message: `RPC URL not configured for ${net.name}`,
      };
    }

    try {
      return await this.withVerifiedClient<ProviderResponse<FeeEstimate>>(async (client) => {
        let estimatedGas = 21_000n;
        if (params?.from && params?.to && isAddress(params.from) && isAddress(params.to)) {
          try {
            estimatedGas = await client.estimateGas({
              account: params.from as `0x${string}`,
              to: params.to as `0x${string}`,
              value: params.amountBaseUnits ? BigInt(params.amountBaseUnits) : 0n,
            });
          } catch {
            estimatedGas = 21_000n;
          }
        }

        const now = new Date().toISOString();
        if (net.supportsEip1559) {
          const fees = await client.estimateFeesPerGas();
          const baseMaxFee = fees.maxFeePerGas ?? 20_000_000_000n;
          const basePriority = fees.maxPriorityFeePerGas ?? 1_500_000_000n;

          const slowFee = (baseMaxFee * 85n) / 100n;
          const stdFee = baseMaxFee;
          const fastFee = (baseMaxFee * 125n) / 100n;

          const feeData: FeeEstimate = {
            networkId: this.networkId,
            family: 'evm',
            nativeSymbol: net.nativeSymbol,
            provider: this.providerLabel,
            lastUpdated: now,
            slow: {
              label: 'Slow',
              estimatedFeeNative: formatEther(slowFee * estimatedGas),
              estimatedSeconds: 60,
              raw: {
                gas: estimatedGas.toString(),
                maxFeePerGas: slowFee.toString(),
                maxPriorityFeePerGas: ((basePriority * 80n) / 100n).toString(),
              },
            },
            standard: {
              label: 'Standard',
              estimatedFeeNative: formatEther(stdFee * estimatedGas),
              estimatedSeconds: 18,
              raw: {
                gas: estimatedGas.toString(),
                maxFeePerGas: stdFee.toString(),
                maxPriorityFeePerGas: basePriority.toString(),
              },
            },
            fast: {
              label: 'Fast',
              estimatedFeeNative: formatEther(fastFee * estimatedGas),
              estimatedSeconds: 12,
              raw: {
                gas: estimatedGas.toString(),
                maxFeePerGas: fastFee.toString(),
                maxPriorityFeePerGas: ((basePriority * 150n) / 100n).toString(),
              },
            },
          };

          return {
            status: 'ok',
            provider: this.providerLabel,
            lastUpdated: now,
            data: feeData,
          };
        }

        const gasPrice = await client.getGasPrice();
        const slowGp = (gasPrice * 90n) / 100n;
        const fastGp = (gasPrice * 125n) / 100n;

        const legacyData: FeeEstimate = {
          networkId: this.networkId,
          family: 'evm',
          nativeSymbol: net.nativeSymbol,
          provider: this.providerLabel,
          lastUpdated: now,
          slow: {
            label: 'Slow',
            estimatedFeeNative: formatEther(slowGp * estimatedGas),
            estimatedSeconds: 30,
            raw: { gas: estimatedGas.toString(), gasPrice: slowGp.toString() },
          },
          standard: {
            label: 'Standard',
            estimatedFeeNative: formatEther(gasPrice * estimatedGas),
            estimatedSeconds: 10,
            raw: { gas: estimatedGas.toString(), gasPrice: gasPrice.toString() },
          },
          fast: {
            label: 'Fast',
            estimatedFeeNative: formatEther(fastGp * estimatedGas),
            estimatedSeconds: 5,
            raw: { gas: estimatedGas.toString(), gasPrice: fastGp.toString() },
          },
        };

        return {
          status: 'ok',
          provider: this.providerLabel,
          lastUpdated: now,
          data: legacyData,
        };
      });
    } catch (err) {
      return {
        status: isRateLimitError(err) ? 'rate_limited' : 'data_unavailable',
        provider: this.providerLabel,
        lastUpdated: null,
        data: null,
        message: sanitizeEvmError(err, this.errorSecrets),
      };
    }
  }

  async prepareUnsignedTransaction(params: EvmUnsignedTxParams) {
    const net = SUPPORTED_NETWORKS[this.networkId];
    return this.withVerifiedClient(async (client) => {
      let to = params.to;
      let value = 0n;
      let data: Hex = params.data ?? '0x';

      if (params.tokenContractAddress) {
        const decimals = params.tokenDecimals ?? 18;
        const parts = (params.amountFormatted ?? '0').split('.');
        const whole = BigInt(parts[0] || '0') * 10n ** BigInt(decimals);
        const fracStr = (parts[1] || '').padEnd(decimals, '0').slice(0, decimals);
        const tokenAmount = whole + BigInt(fracStr || '0');
        to = params.tokenContractAddress;
        data = encodeFunctionData({
          abi: erc20Abi,
          functionName: 'transfer',
          args: [params.to, tokenAmount],
        });
      } else if (params.amountFormatted) {
        value = parseEther(params.amountFormatted);
      }

      const [nonce, gasEstimate] = await Promise.all([
        client.getTransactionCount({ address: params.from, blockTag: 'pending' }),
        client.estimateGas({
          account: params.from,
          to,
          value,
          data,
        }),
      ]);

      const gas = (gasEstimate * BigInt(params.gasMultiplierPct ?? 120)) / 100n;

      if (net.supportsEip1559) {
        const fees = await client.estimateFeesPerGas();
        return {
          chainId: this.expectedChainId,
          to,
          value: value.toString(),
          data,
          nonce,
          gas: gas.toString(),
          maxFeePerGas: (fees.maxFeePerGas ?? 20_000_000_000n).toString(),
          maxPriorityFeePerGas: (fees.maxPriorityFeePerGas ?? 1_500_000_000n).toString(),
        };
      }

      const gasPrice = await client.getGasPrice();
      return {
        chainId: this.expectedChainId,
        to,
        value: value.toString(),
        data,
        nonce,
        gas: gas.toString(),
        gasPrice: gasPrice.toString(),
      };
    });
  }

  async simulateAndAssessRisk(params: {
    from: `0x${string}`;
    to: `0x${string}`;
    valueWei: string;
    data?: Hex;
    expectedChainId: number;
  }): Promise<TransactionSimulationResult> {
    const warnings: RiskWarning[] = [];
    const addressValid = isAddress(params.from) && isAddress(params.to);
    const chainVerified = this.expectedChainId === params.expectedChainId;

    if (!addressValid) {
      warnings.push({
        severity: 'critical',
        code: 'INVALID_ADDRESS',
        title: 'Invalid Recipient or Sender Address',
        description: 'One or more EVM addresses failed checksum/format validation.',
      });
    }

    if (params.to.toLowerCase() === '0x0000000000000000000000000000000000000000') {
      warnings.push({
        severity: 'critical',
        code: 'ZERO_ADDRESS',
        title: 'Burn / Zero Address Warning',
        description: 'Sending funds to the zero address permanently destroys them.',
      });
    }

    if (!chainVerified) {
      warnings.push({
        severity: 'critical',
        code: 'CHAIN_MISMATCH',
        title: 'Network / Chain ID Mismatch',
        description: `Expected chain ID ${this.expectedChainId}, got ${params.expectedChainId}.`,
      });
    }

    const calldata = (params.data ?? '0x').toLowerCase();
    if (
      calldata.startsWith('0x095ea7b3') &&
      calldata.endsWith('ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff')
    ) {
      warnings.push({
        severity: 'warning',
        code: 'UNLIMITED_APPROVAL',
        title: 'Unlimited Token Approval',
        description:
          'This transaction grants unlimited spending allowance to the target contract. Prefer exact-amount approvals when possible.',
      });
    }

    if (calldata.startsWith('0xa22cb465')) {
      warnings.push({
        severity: 'warning',
        code: 'APPROVAL_FOR_ALL',
        title: 'Collection-Wide Approval Requested',
        description: 'setApprovalForAll grants permission to transfer all NFTs/tokens in the collection.',
      });
    }

    if (this.clients.length === 0 || !addressValid) {
      return {
        safeToProceed: warnings.every((w) => w.severity !== 'critical'),
        warnings,
        addressValid,
        chainVerified,
        simulatedSuccess: null,
        provider: this.providerLabel,
      };
    }

    try {
      const value = BigInt(params.valueWei || '0');
      const gasUsed = await this.withVerifiedClient(async (client) => {
        const [gas] = await Promise.all([
          client.estimateGas({
            account: params.from,
            to: params.to,
            value,
            data: params.data ?? '0x',
          }),
          client.call({
            account: params.from,
            to: params.to,
            value,
            data: params.data ?? '0x',
          }),
        ]);
        return gas;
      });

      return {
        safeToProceed: warnings.every((w) => w.severity !== 'critical'),
        warnings,
        addressValid,
        chainVerified,
        simulatedSuccess: true,
        estimatedGasUsed: gasUsed.toString(),
        provider: this.providerLabel,
      };
    } catch (err) {
      warnings.push({
        severity: 'critical',
        code: 'SIMULATION_REVERTED',
        title: 'Transaction Simulation Failed',
        description: `Execution reverted during dry-run: ${sanitizeEvmError(err, this.errorSecrets)}`,
      });
      return {
        safeToProceed: false,
        warnings,
        addressValid,
        chainVerified,
        simulatedSuccess: false,
        provider: this.providerLabel,
      };
    }
  }

  async broadcastTransaction(signedRawTxHex: string): Promise<ProviderResponse<{ txHash: string }>> {
    if (this.clients.length === 0) {
      return {
        status: 'api_not_configured',
        provider: 'RPC Not Configured',
        lastUpdated: null,
        data: null,
        message: `RPC URL not configured for ${this.networkId}`,
      };
    }
    try {
      const txHash = await this.withVerifiedClient((client) =>
        client.sendRawTransaction({ serializedTransaction: signedRawTxHex as Hex })
      );
      return {
        status: 'ok',
        provider: this.providerLabel,
        lastUpdated: new Date().toISOString(),
        data: { txHash },
      };
    } catch (err) {
      return {
        status: isRateLimitError(err) ? 'rate_limited' : 'error',
        provider: this.providerLabel,
        lastUpdated: new Date().toISOString(),
        data: null,
        message: sanitizeEvmError(err, this.errorSecrets),
      };
    }
  }

  async getTransactionStatus(
    txHash: string
  ): Promise<ProviderResponse<{ status: TransactionStatus; confirmations: number; blockNumber?: number | null }>> {
    if (this.clients.length === 0) {
      return {
        status: 'api_not_configured',
        provider: 'RPC Not Configured',
        lastUpdated: null,
        data: null,
        message: 'RPC URL not configured',
      };
    }
    try {
      return await this.withVerifiedClient(async (client) => {
        try {
          const receipt = await client.getTransactionReceipt({ hash: txHash as Hex });
          const currentBlock = await client.getBlockNumber();
          const confirmations = Number(currentBlock - receipt.blockNumber) + 1;
          return {
            status: 'ok' as const,
            provider: this.providerLabel,
            lastUpdated: new Date().toISOString(),
            data: {
              status: receipt.status === 'success' ? ('confirmed' as const) : ('failed' as const),
              confirmations: Math.max(confirmations, 1),
              blockNumber: Number(receipt.blockNumber),
            },
          };
        } catch {
          return {
            status: 'ok' as const,
            provider: this.providerLabel,
            lastUpdated: new Date().toISOString(),
            data: {
              status: 'pending' as const,
              confirmations: 0,
              blockNumber: null,
            },
          };
        }
      });
    } catch (err) {
      return {
        status: 'data_unavailable',
        provider: this.providerLabel,
        lastUpdated: null,
        data: null,
        message: sanitizeEvmError(err, this.errorSecrets),
      };
    }
  }

  private async getAlchemyAssetTransferHistory(
    address: string,
    limit: number
  ): Promise<ProviderResponse<NormalizedTransaction[]> | null> {
    if (!this.clients.some((c) => c.url.includes('alchemy.com'))) {
      return null;
    }
    const net = SUPPORTED_NETWORKS[this.networkId];
    const maxCountHex = `0x${Math.max(1, Math.min(limit, 50)).toString(16)}`;
    type AlchemyTransfer = {
      hash?: string;
      from?: string;
      to?: string | null;
      value?: number | null;
      asset?: string | null;
      category?: string;
      rawContract?: { value?: string | null; address?: string | null; decimal?: string | null };
      metadata?: { blockTimestamp?: string | null };
      blockNum?: string | null;
    };

    try {
      const transfers = await this.withVerifiedClient(async (client, url) => {
        if (!url.includes('alchemy.com')) {
          throw new Error('Alchemy transfer indexer unavailable on active endpoint');
        }
        const fetchSide = async (directionKey: 'fromAddress' | 'toAddress') => {
          try {
            const res = (await client.request({
              method: 'alchemy_getAssetTransfers' as any,
              params: [
                {
                  fromBlock: '0x0',
                  toBlock: 'latest',
                  [directionKey]: address,
                  category: ['external', 'erc20'],
                  withMetadata: true,
                  excludeZeroValue: false,
                  order: 'desc',
                  maxCount: maxCountHex,
                },
              ] as any,
            })) as { transfers?: AlchemyTransfer[] };
            return res?.transfers ?? [];
          } catch {
            const res = (await client.request({
              method: 'alchemy_getAssetTransfers' as any,
              params: [
                {
                  fromBlock: '0x0',
                  toBlock: 'latest',
                  [directionKey]: address,
                  category: ['external'],
                  withMetadata: true,
                  order: 'desc',
                  maxCount: maxCountHex,
                },
              ] as any,
            })) as { transfers?: AlchemyTransfer[] };
            return res?.transfers ?? [];
          }
        };

        const [outgoing, incoming] = await Promise.all([
          fetchSide('fromAddress'),
          fetchSide('toAddress'),
        ]);
        return [...outgoing, ...incoming];
      });

      const lowerAddr = address.toLowerCase();
      const dedup = new Map<string, NormalizedTransaction>();
      for (const item of transfers) {
        if (!item.hash) continue;
        const key = `${item.hash.toLowerCase()}:${item.rawContract?.address?.toLowerCase() ?? 'native'}`;
        if (dedup.has(key)) continue;

        const isSend = (item.from ?? '').toLowerCase() === lowerAddr;
        const isErc20 = item.category === 'erc20' && Boolean(item.rawContract?.address);
        const symbol = item.asset?.trim() || net.nativeSymbol;
        const decimals = item.rawContract?.decimal ? Number(item.rawContract.decimal) : net.nativeDecimals;
        const rawHex = item.rawContract?.value;
        let rawAmount = '0';
        if (rawHex && /^0x[0-9a-fA-F]+$/.test(rawHex)) {
          rawAmount = BigInt(rawHex).toString();
        }
        const formattedAmount =
          typeof item.value === 'number' && Number.isFinite(item.value)
            ? String(item.value)
            : Number.isInteger(decimals) && decimals >= 0 && decimals <= 36
              ? formatUnits(BigInt(rawAmount), decimals)
              : '0';

        dedup.set(key, {
          hash: item.hash,
          networkId: this.networkId,
          family: 'evm',
          type: isSend ? 'send' : 'receive',
          status: 'confirmed',
          from: item.from ?? '',
          to: item.to ?? '',
          amount: formattedAmount,
          rawAmount,
          symbol,
          tokenAddress: isErc20 ? item.rawContract?.address ?? null : null,
          blockNumber: item.blockNum ? Number.parseInt(item.blockNum, 16) : null,
          timestamp: item.metadata?.blockTimestamp ?? null,
          explorerUrl: getExplorerTxUrl(this.networkId, item.hash),
        });
      }

      const sorted = Array.from(dedup.values())
        .sort((a, b) => {
          const ta = a.timestamp ? Date.parse(a.timestamp) : 0;
          const tb = b.timestamp ? Date.parse(b.timestamp) : 0;
          return tb - ta;
        })
        .slice(0, limit);

      return {
        status: 'ok',
        provider: `${this.providerLabel} (Asset Transfers)`,
        lastUpdated: new Date().toISOString(),
        data: sorted,
      };
    } catch {
      return null;
    }
  }

  async getTransactionHistory(
    address: string,
    limit = 25
  ): Promise<ProviderResponse<NormalizedTransaction[]>> {
    const net = SUPPORTED_NETWORKS[this.networkId];
    if (!this.isValidAddress(address)) {
      return {
        status: 'error',
        provider: 'Etherscan v2',
        lastUpdated: null,
        data: null,
        message: 'Invalid EVM address',
      };
    }
    if (!this.config.explorerApiKey) {
      const alchemyHistory = await this.getAlchemyAssetTransferHistory(address, limit);
      if (alchemyHistory) {
        return alchemyHistory;
      }
      return {
        status: 'api_not_configured',
        provider: 'Etherscan v2 Indexer',
        lastUpdated: null,
        data: null,
        message:
          'ETHERSCAN_V2_API_KEY is not configured. Configure it in .env to fetch full on-chain EVM transaction history.',
      };
    }

    try {
      const url = new URL('https://api.etherscan.io/v2/api');
      url.searchParams.set('chainid', String(this.expectedChainId));
      url.searchParams.set('module', 'account');
      url.searchParams.set('action', 'txlist');
      url.searchParams.set('address', address);
      url.searchParams.set('startblock', '0');
      url.searchParams.set('endblock', '99999999');
      url.searchParams.set('page', '1');
      url.searchParams.set('offset', String(limit));
      url.searchParams.set('sort', 'desc');
      url.searchParams.set('apikey', this.config.explorerApiKey);

      const res = await fetch(url.toString(), {
        signal: AbortSignal.timeout(this.config.timeoutMs ?? 15_000),
      });
      if (res.status === 429) {
        return {
          status: 'rate_limited',
          provider: 'Etherscan v2',
          lastUpdated: null,
          data: null,
          message: 'Etherscan v2 rate limit reached',
        };
      }

      const json = (await res.json()) as {
        status: string;
        message: string;
        result:
          | Array<{
              hash: string;
              from: string;
              to: string;
              value: string;
              gasUsed: string;
              gasPrice: string;
              isError: string;
              blockNumber: string;
              confirmations: string;
              timeStamp: string;
              input: string;
            }>
          | string;
      };

      if (typeof json.result === 'string') {
        if (json.message === 'No transactions found') {
          return {
            status: 'ok',
            provider: 'Etherscan v2',
            lastUpdated: new Date().toISOString(),
            data: [],
          };
        }
        return {
          status: json.result.toLowerCase().includes('rate limit') ? 'rate_limited' : 'data_unavailable',
          provider: 'Etherscan v2',
          lastUpdated: null,
          data: null,
          message: json.result,
        };
      }

      const lowerAddr = address.toLowerCase();
      const txs: NormalizedTransaction[] = (json.result ?? []).map((tx) => {
        const isSend = tx.from.toLowerCase() === lowerAddr;
        const isApproval = tx.input?.startsWith('0x095ea7b3');
        const feeWei = BigInt(tx.gasUsed || '0') * BigInt(tx.gasPrice || '0');
        return {
          hash: tx.hash,
          networkId: this.networkId,
          family: 'evm',
          type: isApproval ? 'approval' : isSend ? 'send' : 'receive',
          status: tx.isError === '1' ? 'failed' : 'confirmed',
          from: tx.from,
          to: tx.to || '',
          amount: formatEther(BigInt(tx.value || '0')),
          rawAmount: tx.value || '0',
          symbol: net.nativeSymbol,
          feeNative: formatEther(feeWei),
          blockNumber: Number(tx.blockNumber),
          confirmations: Number(tx.confirmations),
          timestamp: tx.timeStamp ? new Date(Number(tx.timeStamp) * 1000).toISOString() : null,
          explorerUrl: getExplorerTxUrl(this.networkId, tx.hash),
        };
      });

      return {
        status: 'ok',
        provider: 'Etherscan v2 (Native txlist)',
        lastUpdated: new Date().toISOString(),
        data: txs,
        message:
          'Showing native EVM transactions via Etherscan v2 (txlist); ERC-20 token transfer history (tokentx) is not yet included.',
      };
    } catch (err) {
      return {
        status: 'data_unavailable',
        provider: 'Etherscan v2',
        lastUpdated: null,
        data: null,
        message: sanitizeEvmError(err, this.errorSecrets),
      };
    }
  }
}
