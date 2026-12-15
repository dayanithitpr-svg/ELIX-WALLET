import * as bitcoin from 'bitcoinjs-lib';
import {
  getExplorerTxUrl,
  SUPPORTED_NETWORKS,
  type FeeEstimate,
  type NetworkBalanceResult,
  type NetworkId,
  type NormalizedTransaction,
  type ProviderResponse,
  type TransactionStatus,
} from '@wallet/shared';
import type { AdapterHealthCheck, BlockchainAdapter, RpcEndpointConfig } from '../types.js';

interface EsploraAddressResponse {
  address: string;
  chain_stats: {
    funded_txo_sum: number;
    spent_txo_sum: number;
    tx_count: number;
  };
  mempool_stats: {
    funded_txo_sum: number;
    spent_txo_sum: number;
  };
}

interface EsploraUtxo {
  txid: string;
  vout: number;
  value: number;
  status: { confirmed: boolean; block_height?: number };
}

interface EsploraTx {
  txid: string;
  fee: number;
  status: {
    confirmed: boolean;
    block_height?: number;
    block_time?: number;
  };
  vin: Array<{
    prevout?: { scriptpubkey_address?: string; value?: number };
  }>;
  vout: Array<{
    scriptpubkey_address?: string;
    value?: number;
  }>;
}

const SATOSHIS_PER_BTC = 100_000_000;
const BTC_MAINNET_GENESIS_HASH = '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f';
const BTC_TESTNET_GENESIS_HASH = '000000000933ea01ad0ee984209779baaec3ced90fa3f408719526f8d77f4943';
const BTC_VERIFY_CACHE_TTL_MS = 300_000;

function sanitizeEsploraError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err ?? 'Esplora request failed');
  return msg.replace(/([?&](?:api-key|apikey|api_key|key|token)=)[^&\s"'`]+/gi, '$1[REDACTED]');
}

function formatSatsToBtc(sats: number): string {
  return (sats / SATOSHIS_PER_BTC).toFixed(8).replace(/\.?0+$/, '') || '0';
}

export class BitcoinAdapter implements BlockchainAdapter {
  readonly networkId: NetworkId;
  private readonly endpoints: string[];
  private readonly btcNetwork: bitcoin.Network;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly verifiedEndpointAt = new Map<string, number>();

  constructor(networkId: 'bitcoin' | 'bitcoin-testnet', config: RpcEndpointConfig) {
    this.networkId = networkId;
    this.btcNetwork =
      networkId === 'bitcoin-testnet' ? bitcoin.networks.testnet : bitcoin.networks.bitcoin;
    this.endpoints = [config.primaryUrl, config.backupUrl]
      .filter((u): u is string => Boolean(u && u.trim().length > 0))
      .map((u) => u.replace(/\/+$/, ''));
    this.timeoutMs = config.timeoutMs ?? 15_000;
    this.maxRetries = config.maxRetries ?? 2;
  }

  private get providerLabel(): string {
    if (this.endpoints.length === 0) return 'Esplora Not Configured';
    try {
      return `Esplora (${new URL(this.endpoints[0]!).hostname})`;
    } catch {
      return 'Esplora API';
    }
  }

  isValidAddress(address: string): boolean {
    try {
      bitcoin.address.toOutputScript(address, this.btcNetwork);
      return true;
    } catch {
      return false;
    }
  }

  private async fetchWithFallback<T>(path: string, init?: RequestInit): Promise<T> {
    if (this.endpoints.length === 0) {
      throw new Error('Bitcoin Esplora API endpoint not configured');
    }
    let lastError: unknown;
    for (const base of this.endpoints) {
      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        try {
          const res = await fetch(`${base}${path}`, {
            ...init,
            signal: AbortSignal.timeout(this.timeoutMs),
          });
          if (res.status === 429) {
            lastError = new Error('HTTP 429 Rate limited by Esplora provider');
            if (attempt < this.maxRetries) {
              await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
              continue;
            }
            break;
          }
          if (!res.ok) {
            const text = await res.text();
            throw new Error(`HTTP ${res.status}: ${text}`);
          }
          const contentType = res.headers.get('content-type') ?? '';
          if (contentType.includes('application/json')) {
            return (await res.json()) as T;
          }
          return (await res.text()) as unknown as T;
        } catch (err) {
          lastError = err;
          if (attempt < this.maxRetries) {
            await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
          }
        }
      }
    }
    throw lastError instanceof Error ? lastError : new Error('All Bitcoin endpoints failed');
  }

  private get expectedGenesisHash(): string {
    return this.networkId === 'bitcoin-testnet'
      ? BTC_TESTNET_GENESIS_HASH
      : BTC_MAINNET_GENESIS_HASH;
  }

  private async verifyGenesisOnEndpoint(base: string, forceCheck = false): Promise<void> {
    const now = Date.now();
    const cachedAt = this.verifiedEndpointAt.get(base);
    if (!forceCheck && cachedAt !== undefined && now - cachedAt < BTC_VERIFY_CACHE_TTL_MS) {
      return;
    }
    const res = await fetch(`${base}/block-height/0`, {
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} verifying Bitcoin genesis block`);
    }
    const actualHash = (await res.text()).trim().toLowerCase();
    if (actualHash !== this.expectedGenesisHash) {
      this.verifiedEndpointAt.delete(base);
      throw new Error(
        `NETWORK_MISMATCH: Esplora endpoint returned genesis ${actualHash.slice(0, 16)}..., expected ${this.networkId} (${this.expectedGenesisHash.slice(0, 16)}...)`
      );
    }
    this.verifiedEndpointAt.set(base, now);
  }

  async checkHealth(): Promise<AdapterHealthCheck> {
    if (this.endpoints.length === 0) {
      return {
        ok: false,
        status: 'NOT_CONFIGURED',
        latencyMs: null,
        message: 'API Not Configured: Missing Esplora URL',
      };
    }
    const start = Date.now();
    let lastError: unknown;
    for (const base of this.endpoints) {
      try {
        await this.verifyGenesisOnEndpoint(base, true);
        const res = await fetch(`${base}/blocks/tip/height`, {
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const heightText = await res.text();
        return {
          ok: true,
          status: 'CONNECTED',
          latencyMs: Date.now() - start,
          blockHeight: Number(heightText),
          chainIdVerified: true,
        };
      } catch (err) {
        lastError = err;
      }
    }
    const msg = sanitizeEsploraError(lastError ?? 'Esplora unreachable');
    return {
      ok: false,
      status: msg.includes('429') ? 'RATE_LIMITED' : msg.includes('NETWORK_MISMATCH') ? 'ERROR' : 'DISCONNECTED',
      latencyMs: Date.now() - start,
      chainIdVerified: !msg.includes('NETWORK_MISMATCH'),
      message: msg,
    };
  }

  async getBalances(address: string): Promise<NetworkBalanceResult> {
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
        error: 'Invalid Bitcoin address',
      };
    }

    if (this.endpoints.length === 0) {
      return {
        networkId: this.networkId,
        address,
        status: 'api_not_configured',
        provider: 'Esplora Not Configured',
        lastUpdated: now,
        nativeBalance: null,
        tokens: [],
        error: 'BTC_ESPLORA_API_URL is not configured',
      };
    }

    try {
      const info = await this.fetchWithFallback<EsploraAddressResponse>(`/address/${address}`);
      const confirmedSats = info.chain_stats.funded_txo_sum - info.chain_stats.spent_txo_sum;
      const unconfirmedSats = info.mempool_stats.funded_txo_sum - info.mempool_stats.spent_txo_sum;
      const totalSats = Math.max(0, confirmedSats + unconfirmedSats);

      return {
        networkId: this.networkId,
        address,
        status: 'ok',
        provider: this.providerLabel,
        lastUpdated: now,
        nativeBalance: {
          networkId: this.networkId,
          contractAddress: null,
          symbol: net.nativeSymbol,
          name: net.nativeName,
          decimals: 8,
          rawBalance: String(totalSats),
          formattedBalance: formatSatsToBtc(totalSats),
          coingeckoId: net.coingeckoId,
          isNative: true,
        },
        tokens: [],
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to fetch BTC balance';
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

  async getUtxos(address: string): Promise<Array<{ txid: string; vout: number; valueSats: number; scriptPubKeyHex: string }>> {
    if (!this.isValidAddress(address)) {
      throw new Error('Invalid Bitcoin address');
    }
    const utxos = await this.fetchWithFallback<EsploraUtxo[]>(`/address/${address}/utxo`);
    const scriptPubKey = bitcoin.address.toOutputScript(address, this.btcNetwork);
    const scriptPubKeyHex = Buffer.from(scriptPubKey).toString('hex');

    return utxos.map((u) => ({
      txid: u.txid,
      vout: u.vout,
      valueSats: u.value,
      scriptPubKeyHex,
    }));
  }

  async estimateFees(): Promise<ProviderResponse<FeeEstimate>> {
    const net = SUPPORTED_NETWORKS[this.networkId];
    if (this.endpoints.length === 0) {
      return {
        status: 'api_not_configured',
        provider: 'Esplora Not Configured',
        lastUpdated: null,
        data: null,
        message: 'BTC_ESPLORA_API_URL not configured',
      };
    }

    try {
      const estimates = await this.fetchWithFallback<Record<string, number>>('/fee-estimates');
      const typicalVBytes = 141;
      const slowRate = Math.ceil(estimates['6'] ?? estimates['12'] ?? 2);
      const stdRate = Math.ceil(estimates['3'] ?? estimates['6'] ?? 5);
      const fastRate = Math.ceil(estimates['1'] ?? estimates['2'] ?? 10);

      const now = new Date().toISOString();
      return {
        status: 'ok',
        provider: this.providerLabel,
        lastUpdated: now,
        data: {
          networkId: this.networkId,
          family: 'bitcoin',
          nativeSymbol: net.nativeSymbol,
          provider: this.providerLabel,
          lastUpdated: now,
          slow: {
            label: `Economy (${slowRate} sat/vB)`,
            estimatedFeeNative: formatSatsToBtc(slowRate * typicalVBytes),
            estimatedSeconds: 3600,
            raw: { satPerVByte: slowRate, estimatedVBytes: typicalVBytes, feeSats: slowRate * typicalVBytes },
          },
          standard: {
            label: `Standard (${stdRate} sat/vB)`,
            estimatedFeeNative: formatSatsToBtc(stdRate * typicalVBytes),
            estimatedSeconds: 1800,
            raw: { satPerVByte: stdRate, estimatedVBytes: typicalVBytes, feeSats: stdRate * typicalVBytes },
          },
          fast: {
            label: `Priority (${fastRate} sat/vB)`,
            estimatedFeeNative: formatSatsToBtc(fastRate * typicalVBytes),
            estimatedSeconds: 600,
            raw: { satPerVByte: fastRate, estimatedVBytes: typicalVBytes, feeSats: fastRate * typicalVBytes },
          },
        },
      };
    } catch (err) {
      return {
        status: 'data_unavailable',
        provider: this.providerLabel,
        lastUpdated: null,
        data: null,
        message: err instanceof Error ? err.message : 'Bitcoin fee estimation failed',
      };
    }
  }

  async prepareUnsignedTransfer(params: {
    fromAddress: string;
    toAddress: string;
    amountSats: number;
    satPerVByte: number;
  }) {
    if (!this.isValidAddress(params.fromAddress) || !this.isValidAddress(params.toAddress)) {
      throw new Error('Invalid Bitcoin address');
    }
    const utxos = await this.getUtxos(params.fromAddress);
    const sorted = [...utxos].sort((a, b) => b.valueSats - a.valueSats);

    const selected: typeof utxos = [];
    let totalIn = 0;
    let estimatedFeeSats = 0;

    for (const u of sorted) {
      selected.push(u);
      totalIn += u.valueSats;
      const vbytes = Math.ceil(11 + selected.length * 68 + 62);
      estimatedFeeSats = Math.max(200, vbytes * params.satPerVByte);
      if (totalIn >= params.amountSats + estimatedFeeSats) {
        break;
      }
    }

    if (totalIn < params.amountSats + estimatedFeeSats) {
      throw new Error(
        `Insufficient BTC balance: have ${totalIn} sats, need ${params.amountSats + estimatedFeeSats} sats`
      );
    }

    return {
      inputs: selected,
      toAddress: params.toAddress,
      amountSats: params.amountSats,
      changeAddress: params.fromAddress,
      feeSats: estimatedFeeSats,
      testnet: this.networkId === 'bitcoin-testnet',
    };
  }

  async broadcastTransaction(rawTxHex: string): Promise<ProviderResponse<{ txHash: string }>> {
    if (this.endpoints.length === 0) {
      return {
        status: 'api_not_configured',
        provider: 'Esplora Not Configured',
        lastUpdated: null,
        data: null,
        message: 'BTC_ESPLORA_API_URL not configured',
      };
    }

    try {
      const txid = await this.fetchWithFallback<string>('/tx', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: rawTxHex.trim(),
      });
      return {
        status: 'ok',
        provider: this.providerLabel,
        lastUpdated: new Date().toISOString(),
        data: { txHash: txid.trim() },
      };
    } catch (err) {
      return {
        status: 'error',
        provider: this.providerLabel,
        lastUpdated: new Date().toISOString(),
        data: null,
        message: err instanceof Error ? err.message : 'Bitcoin broadcast failed',
      };
    }
  }

  async getTransactionStatus(
    txHash: string
  ): Promise<ProviderResponse<{ status: TransactionStatus; confirmations: number; blockNumber?: number | null }>> {
    try {
      const [statusObj, tipHeightText] = await Promise.all([
        this.fetchWithFallback<{ confirmed: boolean; block_height?: number }>(`/tx/${txHash}/status`),
        this.fetchWithFallback<string>('/blocks/tip/height'),
      ]);
      const tipHeight = Number(tipHeightText);
      const confirmations =
        statusObj.confirmed && statusObj.block_height
          ? Math.max(1, tipHeight - statusObj.block_height + 1)
          : 0;

      return {
        status: 'ok',
        provider: this.providerLabel,
        lastUpdated: new Date().toISOString(),
        data: {
          status: statusObj.confirmed ? 'confirmed' : 'pending',
          confirmations,
          blockNumber: statusObj.block_height ?? null,
        },
      };
    } catch (err) {
      return {
        status: 'data_unavailable',
        provider: this.providerLabel,
        lastUpdated: null,
        data: null,
        message: err instanceof Error ? err.message : 'Status check failed',
      };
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
        provider: this.providerLabel,
        lastUpdated: null,
        data: null,
        message: 'Invalid Bitcoin address',
      };
    }

    try {
      const txs = await this.fetchWithFallback<EsploraTx[]>(`/address/${address}/txs`);
      const normalized: NormalizedTransaction[] = txs.slice(0, limit).map((tx) => {
        const inputSumFromMe = tx.vin
          .filter((v) => v.prevout?.scriptpubkey_address === address)
          .reduce((acc, v) => acc + (v.prevout?.value ?? 0), 0);

        const outputSumToMe = tx.vout
          .filter((o) => o.scriptpubkey_address === address)
          .reduce((acc, o) => acc + (o.value ?? 0), 0);

        const isSend = inputSumFromMe > 0;
        const sentToOthers = tx.vout
          .filter((o) => o.scriptpubkey_address !== address)
          .reduce((acc, o) => acc + (o.value ?? 0), 0);

        const amountSats = isSend ? sentToOthers : outputSumToMe;
        const fromAddr = tx.vin[0]?.prevout?.scriptpubkey_address ?? 'unknown';
        const toAddr =
          (isSend
            ? tx.vout.find((o) => o.scriptpubkey_address !== address)?.scriptpubkey_address
            : address) ?? address;

        return {
          hash: tx.txid,
          networkId: this.networkId,
          family: 'bitcoin',
          type: isSend ? 'send' : 'receive',
          status: tx.status.confirmed ? 'confirmed' : 'pending',
          from: fromAddr,
          to: toAddr,
          amount: formatSatsToBtc(amountSats),
          rawAmount: String(amountSats),
          symbol: net.nativeSymbol,
          feeNative: formatSatsToBtc(tx.fee ?? 0),
          blockNumber: tx.status.block_height ?? null,
          timestamp: tx.status.block_time
            ? new Date(tx.status.block_time * 1000).toISOString()
            : null,
          explorerUrl: getExplorerTxUrl(this.networkId, tx.txid),
        };
      });

      return {
        status: 'ok',
        provider: this.providerLabel,
        lastUpdated: new Date().toISOString(),
        data: normalized,
      };
    } catch (err) {
      return {
        status: 'data_unavailable',
        provider: this.providerLabel,
        lastUpdated: null,
        data: null,
        message: err instanceof Error ? err.message : 'Bitcoin history unavailable',
      };
    }
  }
}
