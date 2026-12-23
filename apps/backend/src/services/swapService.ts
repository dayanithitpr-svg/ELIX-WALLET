import { encodeErc20ApproveCalldata } from '@wallet/adapters';
import {
  SUPPORTED_NETWORKS,
  WELL_KNOWN_TOKENS,
  type NetworkId,
  type ProviderResponse,
  type SwapNetworkCapability,
  type SwapQuote,
  type SwapQuoteRequest,
} from '@wallet/shared';
import type { AppConfig } from '../config/env.js';
import type { DataStores } from '../db/pool.js';
import { assertMainnetAllowed } from '../middleware/security.js';
import { fetchProviderJson, ProviderApiError } from '../utils/httpClient.js';

const NATIVE_SENTINEL_EVM = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE';
const SOL_NATIVE_MINT = 'So11111111111111111111111111111111111111112';

export class SwapService {
  private readonly quoteCache = new Map<
    string,
    { expiresAt: number; response: ProviderResponse<SwapQuote> }
  >();
  private readonly inflightQuotes = new Map<string, Promise<ProviderResponse<SwapQuote>>>();

  constructor(
    private readonly config: AppConfig,
    private readonly stores?: DataStores
  ) {}

  getSupportedSwapNetworks(): SwapNetworkCapability[] {
    const hasZeroX = Boolean(this.config.zeroxApiKey);
    const hasOneInch = Boolean(this.config.oneinchApiKey);
    const hasJupiter =
      Boolean(this.config.jupiterApiKey) ||
      !this.config.jupiterApiUrl.includes('api.jup.ag');

    return Object.values(SUPPORTED_NETWORKS).map((net) => {
      const mainnetBlocked = !net.isTestnet && !this.config.enableMainnetTransactions;
      if (!this.config.enableSwap) {
        return {
          networkId: net.id,
          name: net.name,
          shortName: net.shortName,
          isTestnet: net.isTestnet,
          supported: false,
          providerConfigured: false,
          mainnetBlocked,
          providerName: 'Swap Disabled',
          reason: 'Swaps are disabled in the current configuration.',
        };
      }

      if (net.family === 'bitcoin') {
        return {
          networkId: net.id,
          name: net.name,
          shortName: net.shortName,
          isTestnet: net.isTestnet,
          supported: false,
          providerConfigured: false,
          mainnetBlocked,
          providerName: 'Bitcoin UTXO',
          reason: `${net.name} is a UTXO network and does not support DEX token swaps.`,
        };
      }

      if (net.id === 'solana-devnet') {
        return {
          networkId: net.id,
          name: net.name,
          shortName: net.shortName,
          isTestnet: true,
          supported: false,
          providerConfigured: false,
          mainnetBlocked: false,
          providerName: 'Jupiter Swap API v1',
          reason:
            'Jupiter Swap API v1 only supports Solana Mainnet pools and does not provide Solana Devnet swap routes.',
        };
      }

      if (net.id === 'solana') {
        return {
          networkId: net.id,
          name: net.name,
          shortName: net.shortName,
          isTestnet: false,
          supported: true,
          providerConfigured: hasJupiter,
          mainnetBlocked,
          providerName: 'Jupiter Swap API v1',
          reason: mainnetBlocked
            ? 'Mainnet transactions are disabled in safety mode.'
            : !hasJupiter
              ? 'Configure JUPITER_API_KEY in .env to fetch Solana swap quotes.'
              : undefined,
        };
      }

      if (net.isTestnet) {
        return {
          networkId: net.id,
          name: net.name,
          shortName: net.shortName,
          isTestnet: true,
          supported: true,
          providerConfigured: hasZeroX,
          mainnetBlocked: false,
          providerName: hasZeroX ? '0x Swap API v2' : hasOneInch ? '1inch v6 (Mainnet only)' : '0x Swap API v2',
          reason: hasZeroX
            ? 'Sepolia testnet quotes use 0x Swap API; route availability depends on live testnet pool liquidity.'
            : hasOneInch
              ? '1inch v6 does not support Ethereum Sepolia swaps; configure ZEROX_API_KEY in .env.'
              : 'Configure ZEROX_API_KEY in .env to query live Sepolia testnet swap quotes.',
        };
      }

      return {
        networkId: net.id,
        name: net.name,
        shortName: net.shortName,
        isTestnet: false,
        supported: true,
        providerConfigured: hasZeroX || hasOneInch,
        mainnetBlocked,
        providerName: hasZeroX ? '0x Swap API v2' : hasOneInch ? '1inch Swap API v6' : '0x / 1inch Swap API',
        reason: mainnetBlocked
          ? 'Mainnet transactions are disabled in safety mode.'
          : !hasZeroX && !hasOneInch
            ? 'Configure ZEROX_API_KEY or ONEINCH_API_KEY in .env to fetch live EVM swap quotes.'
            : undefined,
      };
    });
  }

  getDiscoverableTokens(networkId: NetworkId) {
    const net = SUPPORTED_NETWORKS[networkId];
    if (!net) return [];
    const tokens = WELL_KNOWN_TOKENS.filter((t) => t.networkId === networkId).map((t) => ({
      address: t.address,
      symbol: t.symbol,
      name: t.name,
      decimals: t.decimals,
      isNative: false,
    }));
    return [
      {
        address: 'native',
        symbol: net.nativeSymbol,
        name: net.nativeName,
        decimals: net.nativeDecimals,
        isNative: true,
      },
      ...tokens,
    ];
  }

  /**
   * Builds unsigned ERC-20 approve(spender, amount) calldata so users can explicitly approve
   * only the required sell amount (or custom allowance) client-side before executing a swap.
   */
  buildErc20ApprovalTx(params: {
    tokenAddress: `0x${string}`;
    spenderAddress: `0x${string}`;
    amountBaseUnits: string;
  }) {
    const data = encodeErc20ApproveCalldata(params.spenderAddress, params.amountBaseUnits);
    return {
      to: params.tokenAddress,
      data,
      value: '0',
    };
  }

  async getQuote(req: SwapQuoteRequest): Promise<ProviderResponse<SwapQuote>> {
    const net = SUPPORTED_NETWORKS[req.networkId];
    if (!net) {
      return {
        status: 'error',
        provider: 'SwapRouter',
        lastUpdated: null,
        data: null,
        message: `Unsupported network: ${req.networkId}`,
      };
    }

    const mainnetBlock = assertMainnetAllowed(this.config, req.networkId);
    if (mainnetBlock) {
      return {
        status: 'error',
        provider: 'SwapRouter',
        lastUpdated: null,
        data: null,
        message: mainnetBlock,
      };
    }

    if (!this.config.enableSwap) {
      return {
        status: 'api_not_configured',
        provider: 'SwapRouter',
        lastUpdated: null,
        data: null,
        message: 'Swaps are disabled in the current environment configuration (ENABLE_SWAP=false).',
      };
    }

    if (net.family === 'bitcoin') {
      return {
        status: 'error',
        provider: 'Bitcoin Adapter',
        lastUpdated: null,
        data: null,
        message:
          `${net.name} does not support EVM-style DEX token swaps. Use Fiat Buy/Sell or wrapped BTC on EVM networks.`,
      };
    }

    if (req.networkId === 'solana-devnet') {
      return {
        status: 'api_not_configured',
        provider: 'Jupiter Swap API v1',
        lastUpdated: null,
        data: null,
        message:
          'Jupiter Swap API v1 does not support Solana Devnet swaps (Solana Mainnet liquidity only).',
      };
    }

    if (net.family === 'solana') {
      return this.getCachedOrFetchQuote(req, () => this.getJupiterQuote(req));
    }

    if (net.isTestnet && !this.config.zeroxApiKey) {
      return {
        status: 'api_not_configured',
        provider: '0x Swap API v2',
        lastUpdated: null,
        data: null,
        message: this.config.oneinchApiKey
          ? '1inch Swap API v6 does not support Ethereum Sepolia swaps. Set ZEROX_API_KEY in .env for testnet quotes.'
          : 'API Not Configured: Set ZEROX_API_KEY in .env to request live Sepolia testnet swap quotes.',
      };
    }

    if (!this.config.zeroxApiKey && !this.config.oneinchApiKey) {
      return {
        status: 'api_not_configured',
        provider: '0x / 1inch Swap API',
        lastUpdated: null,
        data: null,
        message:
          'API Not Configured: Set ZEROX_API_KEY (https://dashboard.0x.org/) or ONEINCH_API_KEY (https://portal.1inch.dev/) in .env to fetch live EVM swap quotes.',
      };
    }

    const res = await this.getCachedOrFetchQuote(req, () =>
      this.config.zeroxApiKey
        ? this.getZeroXQuote(req, net.chainId!)
        : this.getOneInchQuote(req, net.chainId!)
    );

    if (res.status === 'ok' && res.data) {
      this.persistSwapOrder(res.data, req.slippageBps, req.takerAddress);
    }
    return res;
  }

  private async getCachedOrFetchQuote(
    req: SwapQuoteRequest,
    fetcher: () => Promise<ProviderResponse<SwapQuote>>
  ): Promise<ProviderResponse<SwapQuote>> {
    const cacheKey = [
      req.networkId,
      req.sellToken.toLowerCase(),
      req.buyToken.toLowerCase(),
      req.sellAmountBaseUnits,
      req.takerAddress.toLowerCase(),
      String(req.slippageBps),
    ].join(':');

    if (this.config.nodeEnv !== 'test') {
      const cached = this.quoteCache.get(cacheKey);
      if (cached && Date.now() < cached.expiresAt) {
        return cached.response;
      }
    }

    const existing = this.inflightQuotes.get(cacheKey);
    if (existing) {
      return existing;
    }

    const promise = fetcher()
      .then((res) => {
        if (this.config.nodeEnv !== 'test' && res.status === 'ok') {
          this.quoteCache.set(cacheKey, {
            expiresAt: Date.now() + 8_000,
            response: res,
          });
        }
        return res;
      })
      .finally(() => {
        this.inflightQuotes.delete(cacheKey);
      });
    this.inflightQuotes.set(cacheKey, promise);
    return promise;
  }

  private persistSwapOrder(quote: SwapQuote, slippageBps: number, walletAddress: string) {
    if (!this.stores?.db.pool) return;
    this.stores.db
      .query(
        `INSERT INTO swap_orders (wallet_address, network_id, provider, sell_token, buy_token, sell_amount_base_units, expected_buy_amount_base_units, min_buy_amount_base_units, slippage_bps, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'quoted')`,
        [
          walletAddress,
          quote.networkId,
          quote.provider,
          quote.sellToken,
          quote.buyToken,
          quote.sellAmountBaseUnits,
          quote.buyAmountBaseUnits,
          quote.minBuyAmountBaseUnits,
          slippageBps,
        ]
      )
      .catch(() => undefined);
  }

  private async getZeroXQuote(
    req: SwapQuoteRequest,
    chainId: number
  ): Promise<ProviderResponse<SwapQuote>> {
    try {
      const sellToken = req.sellToken === 'native' ? NATIVE_SENTINEL_EVM : req.sellToken;
      const buyToken = req.buyToken === 'native' ? NATIVE_SENTINEL_EVM : req.buyToken;

      const url = new URL('https://api.0x.org/swap/allowance-holder/quote');
      url.searchParams.set('chainId', String(chainId));
      url.searchParams.set('sellToken', sellToken);
      url.searchParams.set('buyToken', buyToken);
      url.searchParams.set('sellAmount', req.sellAmountBaseUnits);
      url.searchParams.set('taker', req.takerAddress);
      url.searchParams.set('slippageBps', String(req.slippageBps));

      const json = await fetchProviderJson<any>(url.toString(), {
        providerName: '0x Swap API',
        timeoutMs: this.config.apiTimeoutMs,
        headers: {
          '0x-api-key': this.config.zeroxApiKey,
          '0x-version': 'v2',
        },
      });

      const quote: SwapQuote = {
        provider: '0x',
        networkId: req.networkId,
        sellToken,
        buyToken,
        sellAmountBaseUnits: String(json.sellAmount ?? req.sellAmountBaseUnits),
        buyAmountBaseUnits: String(json.buyAmount ?? '0'),
        minBuyAmountBaseUnits: String(json.minBuyAmount ?? json.buyAmount ?? '0'),
        estimatedGas: json.transaction?.gas ? String(json.transaction.gas) : undefined,
        priceImpactPct: json.estimatedPriceImpact ?? null,
        allowanceTarget: json.issues?.allowance?.spender ?? json.allowanceTarget ?? null,
        routes: (json.route?.fills ?? []).map((f: any) => ({
          protocol: String(f.source ?? '0x Liquidity'),
          sharePct: Number(f.proportionBps ?? 10000) / 100,
        })),
        transactionPayload: {
          to: json.transaction?.to,
          data: json.transaction?.data,
          value: json.transaction?.value ?? '0',
          gas: json.transaction?.gas,
          gasPrice: json.transaction?.gasPrice,
        },
        fetchedAt: new Date().toISOString(),
      };

      return {
        status: 'ok',
        provider: '0x Swap API v2',
        lastUpdated: quote.fetchedAt,
        data: quote,
      };
    } catch (err) {
      return {
        status: err instanceof ProviderApiError && err.isRateLimit ? 'rate_limited' : 'data_unavailable',
        provider: '0x Swap API v2',
        lastUpdated: null,
        data: null,
        message: err instanceof Error ? err.message : '0x quote failed',
      };
    }
  }

  private async getOneInchQuote(
    req: SwapQuoteRequest,
    chainId: number
  ): Promise<ProviderResponse<SwapQuote>> {
    try {
      const src = req.sellToken === 'native' ? NATIVE_SENTINEL_EVM : req.sellToken;
      const dst = req.buyToken === 'native' ? NATIVE_SENTINEL_EVM : req.buyToken;

      const url = new URL(`https://api.1inch.dev/swap/v6.0/${chainId}/swap`);
      url.searchParams.set('src', src);
      url.searchParams.set('dst', dst);
      url.searchParams.set('amount', req.sellAmountBaseUnits);
      url.searchParams.set('from', req.takerAddress);
      url.searchParams.set('slippage', String(req.slippageBps / 100));

      const json = await fetchProviderJson<any>(url.toString(), {
        providerName: '1inch Swap API v6',
        timeoutMs: this.config.apiTimeoutMs,
        headers: {
          Authorization: `Bearer ${this.config.oneinchApiKey}`,
        },
      });

      const dstAmount = String(json.dstAmount ?? '0');
      const minBuy = (
        (BigInt(dstAmount) * BigInt(10_000 - req.slippageBps)) /
        10_000n
      ).toString();

      const quote: SwapQuote = {
        provider: '1inch',
        networkId: req.networkId,
        sellToken: src,
        buyToken: dst,
        sellAmountBaseUnits: req.sellAmountBaseUnits,
        buyAmountBaseUnits: dstAmount,
        minBuyAmountBaseUnits: minBuy,
        estimatedGas: json.tx?.gas ? String(json.tx.gas) : undefined,
        priceImpactPct: null,
        allowanceTarget: json.tx?.to ?? null,
        routes: [{ protocol: '1inch Aggregation Router', sharePct: 100 }],
        transactionPayload: {
          to: json.tx?.to,
          data: json.tx?.data,
          value: json.tx?.value ?? '0',
          gas: json.tx?.gas,
          gasPrice: json.tx?.gasPrice,
        },
        fetchedAt: new Date().toISOString(),
      };

      return {
        status: 'ok',
        provider: '1inch Swap API v6',
        lastUpdated: quote.fetchedAt,
        data: quote,
      };
    } catch (err) {
      return {
        status: err instanceof ProviderApiError && err.isRateLimit ? 'rate_limited' : 'data_unavailable',
        provider: '1inch Swap API v6',
        lastUpdated: null,
        data: null,
        message: err instanceof Error ? err.message : '1inch quote failed',
      };
    }
  }

  private async getJupiterQuote(req: SwapQuoteRequest): Promise<ProviderResponse<SwapQuote>> {
    const base = this.config.jupiterApiUrl.replace(/\/+$/, '');
    if (base.includes('api.jup.ag') && !this.config.jupiterApiKey) {
      return {
        status: 'api_not_configured',
        provider: 'Jupiter Swap API v1',
        lastUpdated: null,
        data: null,
        message:
          'API Not Configured: api.jup.ag requires JUPITER_API_KEY (https://developers.jup.ag/portal). Configure JUPITER_API_KEY in .env.',
      };
    }

    try {
      const inputMint = req.sellToken === 'native' ? SOL_NATIVE_MINT : req.sellToken;
      const outputMint = req.buyToken === 'native' ? SOL_NATIVE_MINT : req.buyToken;
      const headers: Record<string, string> = {};
      if (this.config.jupiterApiKey) {
        headers['x-api-key'] = this.config.jupiterApiKey;
      }

      const quoteUrl = new URL(`${base}/quote`);
      quoteUrl.searchParams.set('inputMint', inputMint);
      quoteUrl.searchParams.set('outputMint', outputMint);
      quoteUrl.searchParams.set('amount', req.sellAmountBaseUnits);
      quoteUrl.searchParams.set('slippageBps', String(req.slippageBps));

      const quoteResponse = await fetchProviderJson<any>(quoteUrl.toString(), {
        providerName: 'Jupiter Quote API',
        timeoutMs: this.config.apiTimeoutMs,
        headers,
      });

      const swapResponse = await fetchProviderJson<{ swapTransaction: string }>(
        `${base}/swap`,
        {
          method: 'POST',
          providerName: 'Jupiter Swap API',
          timeoutMs: this.config.apiTimeoutMs,
          headers,
          body: {
            quoteResponse,
            userPublicKey: req.takerAddress,
            wrapAndUnwrapSol: true,
            dynamicComputeUnitLimit: true,
          },
        }
      );

      const routes = (quoteResponse.routePlan ?? []).map((step: any) => ({
        protocol: String(step.swapInfo?.label ?? 'Jupiter DEX'),
        sharePct: Number(step.percent ?? 100),
      }));

      const quote: SwapQuote = {
        provider: 'jupiter',
        networkId: req.networkId,
        sellToken: inputMint,
        buyToken: outputMint,
        sellAmountBaseUnits: String(quoteResponse.inAmount ?? req.sellAmountBaseUnits),
        buyAmountBaseUnits: String(quoteResponse.outAmount ?? '0'),
        minBuyAmountBaseUnits: String(quoteResponse.otherAmountThreshold ?? quoteResponse.outAmount ?? '0'),
        priceImpactPct: quoteResponse.priceImpactPct ?? null,
        allowanceTarget: null,
        routes,
        transactionPayload: {
          serializedTransactionBase64: swapResponse.swapTransaction,
        },
        fetchedAt: new Date().toISOString(),
      };

      this.persistSwapOrder(quote, req.slippageBps, req.takerAddress);

      return {
        status: 'ok',
        provider: 'Jupiter Swap API v1',
        lastUpdated: quote.fetchedAt,
        data: quote,
      };
    } catch (err) {
      return {
        status: err instanceof ProviderApiError && err.isRateLimit ? 'rate_limited' : 'data_unavailable',
        provider: 'Jupiter Swap API v1',
        lastUpdated: null,
        data: null,
        message: err instanceof Error ? err.message : 'Jupiter swap quote unavailable',
      };
    }
  }
}
