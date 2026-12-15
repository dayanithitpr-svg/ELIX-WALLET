import {
  EVM_MAINNET_IDS,
  SUPPORTED_NETWORKS,
  type BridgeQuote,
  type BridgeQuoteRequest,
  type NetworkId,
  type ProviderResponse,
} from '@wallet/shared';
import type { AppConfig } from '../config/env.js';
import type { DataStores } from '../db/pool.js';
import { assertMainnetAllowed } from '../middleware/security.js';
import { fetchProviderJson, ProviderApiError } from '../utils/httpClient.js';

const LIFI_BASE_URL = 'https://li.quest/v1';

export class BridgeService {
  constructor(
    private readonly config: AppConfig,
    private readonly stores?: DataStores
  ) {}

  private get headers(): Record<string, string> {
    const h: Record<string, string> = {};
    if (this.config.lifiApiKey) {
      h['x-lifi-api-key'] = this.config.lifiApiKey;
    }
    return h;
  }

  getSupportedBridgeNetworks(): Array<{ id: NetworkId; chainId: number; name: string }> {
    return EVM_MAINNET_IDS.map((id) => ({
      id,
      chainId: SUPPORTED_NETWORKS[id].chainId!,
      name: SUPPORTED_NETWORKS[id].name,
    }));
  }

  async getLiveSupportedChains(): Promise<ProviderResponse<Array<{ id: number; key: string; name: string }>>> {
    const cacheKey = 'lifi:chains';
    const cached = await this.stores?.cache.getJson<{ chains: Array<{ id: number; key: string; name: string }>; lastUpdated: string }>(cacheKey);
    if (cached) {
      return { status: 'ok', provider: 'LI.FI', lastUpdated: cached.lastUpdated, data: cached.chains };
    }
    try {
      const json = await fetchProviderJson<{ chains: Array<{ id: number; key: string; name: string }> }>(
        `${LIFI_BASE_URL}/chains?chainTypes=EVM`,
        {
          providerName: 'LI.FI Chains',
          headers: this.headers,
          timeoutMs: this.config.apiTimeoutMs,
        }
      );
      const chains = (json.chains ?? []).map((c) => ({ id: c.id, key: c.key, name: c.name }));
      const lastUpdated = new Date().toISOString();
      await this.stores?.cache.setJson(cacheKey, { chains, lastUpdated }, 300);
      return { status: 'ok', provider: 'LI.FI', lastUpdated, data: chains };
    } catch (err) {
      return {
        status: err instanceof ProviderApiError && err.isRateLimit ? 'rate_limited' : 'data_unavailable',
        provider: 'LI.FI',
        lastUpdated: null,
        data: null,
        message: err instanceof Error ? err.message : 'Unable to fetch LI.FI chains',
      };
    }
  }

  async getQuote(req: BridgeQuoteRequest): Promise<ProviderResponse<BridgeQuote>> {
    const fromNet = SUPPORTED_NETWORKS[req.fromNetworkId];
    const toNet = SUPPORTED_NETWORKS[req.toNetworkId];
    if (!fromNet || !toNet) {
      return {
        status: 'error',
        provider: 'LI.FI Bridge Aggregator',
        lastUpdated: null,
        data: null,
        message: `Unsupported network: ${!fromNet ? req.fromNetworkId : req.toNetworkId}`,
      };
    }

    const mainnetBlock =
      assertMainnetAllowed(this.config, req.fromNetworkId) ??
      assertMainnetAllowed(this.config, req.toNetworkId);
    if (mainnetBlock) {
      return {
        status: 'error',
        provider: 'LI.FI Cross-Chain Aggregator',
        lastUpdated: null,
        data: null,
        message: mainnetBlock,
      };
    }

    if (!this.config.enableBridge) {
      return {
        status: 'api_not_configured',
        provider: 'LI.FI Cross-Chain Aggregator',
        lastUpdated: null,
        data: null,
        message: 'Cross-chain bridging is disabled in the current environment configuration (ENABLE_BRIDGE=false).',
      };
    }

    if (!fromNet?.supportsBridge || !toNet?.supportsBridge || !fromNet.chainId || !toNet.chainId) {
      return {
        status: 'error',
        provider: 'LI.FI Bridge Aggregator',
        lastUpdated: null,
        data: null,
        message:
          'Cross-chain bridging is only supported between compatible EVM networks (Ethereum, BNB Chain, Polygon, Arbitrum, Optimism, Avalanche).',
      };
    }

    if (req.fromNetworkId === req.toNetworkId) {
      return {
        status: 'error',
        provider: 'LI.FI Bridge Aggregator',
        lastUpdated: null,
        data: null,
        message: 'Source and destination networks must differ for bridging. Use Swap for same-chain trades.',
      };
    }

    try {
      const url = new URL(`${LIFI_BASE_URL}/quote`);
      url.searchParams.set('fromChain', String(fromNet.chainId));
      url.searchParams.set('toChain', String(toNet.chainId));
      url.searchParams.set('fromToken', req.fromTokenAddress);
      url.searchParams.set('toToken', req.toTokenAddress);
      url.searchParams.set('fromAmount', req.fromAmountBaseUnits);
      url.searchParams.set('fromAddress', req.fromAddress);
      url.searchParams.set('toAddress', req.toAddress);
      url.searchParams.set('slippage', String(req.slippage));
      url.searchParams.set('integrator', this.config.lifiIntegratorId);

      const json = await fetchProviderJson<any>(url.toString(), {
        providerName: 'LI.FI',
        headers: this.headers,
        timeoutMs: this.config.apiTimeoutMs,
      });

      const feeCostsUsd = (json.estimate?.feeCosts ?? [])
        .reduce((sum: number, f: any) => sum + Number(f.amountUSD ?? 0), 0)
        .toFixed(2);
      const gasCostsUsd = (json.estimate?.gasCosts ?? [])
        .reduce((sum: number, g: any) => sum + Number(g.amountUSD ?? 0), 0)
        .toFixed(2);

      const quote: BridgeQuote = {
        provider: 'lifi',
        id: String(json.id ?? crypto.randomUUID()),
        fromNetworkId: req.fromNetworkId,
        toNetworkId: req.toNetworkId,
        fromTokenSymbol: String(json.action?.fromToken?.symbol ?? ''),
        toTokenSymbol: String(json.action?.toToken?.symbol ?? ''),
        fromAmountBaseUnits: String(json.action?.fromAmount ?? req.fromAmountBaseUnits),
        toAmountBaseUnits: String(json.estimate?.toAmount ?? '0'),
        toAmountMinBaseUnits: String(json.estimate?.toAmountMin ?? '0'),
        estimatedDurationSeconds: Number(json.estimate?.executionDuration ?? 180),
        feeCostsUsd,
        gasCostsUsd,
        toolName: String(json.toolDetails?.name ?? json.tool ?? 'LI.FI'),
        steps: (json.includedSteps ?? [json]).map((s: any) => ({
          type: String(s.type ?? 'bridge'),
          tool: String(s.toolDetails?.name ?? s.tool ?? 'LI.FI'),
          fromChainId: Number(s.action?.fromChainId ?? fromNet.chainId),
          toChainId: Number(s.action?.toChainId ?? toNet.chainId),
        })),
        transactionRequest: json.transactionRequest
          ? {
              to: String(json.transactionRequest.to),
              data: String(json.transactionRequest.data),
              value: String(json.transactionRequest.value ?? '0x0'),
              chainId: Number(json.transactionRequest.chainId ?? fromNet.chainId),
              gasLimit: json.transactionRequest.gasLimit
                ? String(json.transactionRequest.gasLimit)
                : undefined,
              gasPrice: json.transactionRequest.gasPrice
                ? String(json.transactionRequest.gasPrice)
                : undefined,
            }
          : undefined,
        approvalAddress: json.estimate?.approvalAddress ?? undefined,
        fetchedAt: new Date().toISOString(),
      };

      if (this.stores?.db.pool) {
        this.stores.db
          .query(
            `INSERT INTO bridge_orders (wallet_address, from_network_id, to_network_id, provider, tool_name, from_token_address, to_token_address, from_amount_base_units, expected_to_amount_base_units, status)
             VALUES ($1, $2, $3, 'lifi', $4, $5, $6, $7, $8, 'quoted')`,
            [
              req.fromAddress,
              req.fromNetworkId,
              req.toNetworkId,
              quote.toolName,
              req.fromTokenAddress,
              req.toTokenAddress,
              req.fromAmountBaseUnits,
              quote.toAmountBaseUnits,
            ]
          )
          .catch(() => undefined);
      }

      return {
        status: 'ok',
        provider: 'LI.FI Cross-Chain Aggregator',
        lastUpdated: quote.fetchedAt,
        data: quote,
      };
    } catch (err) {
      return {
        status: err instanceof ProviderApiError && err.isRateLimit ? 'rate_limited' : 'data_unavailable',
        provider: 'LI.FI Cross-Chain Aggregator',
        lastUpdated: null,
        data: null,
        message: err instanceof Error ? err.message : 'LI.FI bridge quote unavailable',
      };
    }
  }

  async getBridgeStatus(params: {
    txHash: string;
    fromChainId: number;
    toChainId: number;
    bridge?: string;
  }): Promise<ProviderResponse<{ status: string; substatus?: string; receivingTxHash?: string }>> {
    try {
      const url = new URL(`${LIFI_BASE_URL}/status`);
      url.searchParams.set('txHash', params.txHash);
      url.searchParams.set('fromChain', String(params.fromChainId));
      url.searchParams.set('toChain', String(params.toChainId));
      if (params.bridge) url.searchParams.set('bridge', params.bridge);

      const json = await fetchProviderJson<any>(url.toString(), {
        providerName: 'LI.FI Status',
        headers: this.headers,
        timeoutMs: this.config.apiTimeoutMs,
      });

      return {
        status: 'ok',
        provider: 'LI.FI Status API',
        lastUpdated: new Date().toISOString(),
        data: {
          status: String(json.status ?? 'PENDING'),
          substatus: json.substatus ? String(json.substatus) : undefined,
          receivingTxHash: json.receiving?.txHash ? String(json.receiving.txHash) : undefined,
        },
      };
    } catch (err) {
      return {
        status: 'data_unavailable',
        provider: 'LI.FI Status API',
        lastUpdated: null,
        data: null,
        message: err instanceof Error ? err.message : 'Unable to fetch bridge status',
      };
    }
  }
}
