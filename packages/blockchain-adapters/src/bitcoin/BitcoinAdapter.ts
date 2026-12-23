import * as bitcoin from 'bitcoinjs-lib';
import {
  formatProviderFailures,
  getExplorerTxUrl,
  maskUrlsInText,
  sanitizeErrorMessage,
  sanitizeUpstreamResponseBody,
  SUPPORTED_NETWORKS,
  type CustomTokenConfig,
  type FeeEstimate,
  type NetworkBalanceResult,
  type NetworkId,
  type NormalizedTransaction,
  type ProviderFailureRecord,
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

function sanitizeEsploraError(err: unknown, fallback = 'Esplora request failed'): string {
  return maskUrlsInText(sanitizeErrorMessage(err, undefined, fallback));
}

function formatSatsToBtc(sats: number): string {
  return (sats / SATOSHIS_PER_BTC).toFixed(8).replace(/\.?0+$/, '') || '0';
}

interface FallbackFetchOptions<T> {
  init?: RequestInit;
  responseType?: 'json' | 'text';
  validate?: (value: T) => boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isValidEsploraAddressResponse(value: unknown): value is EsploraAddressResponse {
  if (!isPlainObject(value)) return false;
  const chain = value.chain_stats;
  const mempool = value.mempool_stats;
  return (
    isPlainObject(chain) &&
    typeof chain.funded_txo_sum === 'number' &&
    typeof chain.spent_txo_sum === 'number' &&
    isPlainObject(mempool) &&
    typeof mempool.funded_txo_sum === 'number' &&
    typeof mempool.spent_txo_sum === 'number'
  );
}

function isValidEsploraTxStatus(
  value: unknown
): value is { confirmed: boolean; block_height?: number } {
  return isPlainObject(value) && typeof value.confirmed === 'boolean';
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

  private parseValidatedResponse<T>(
    rawBody: string,
    contentType: string,
    responseType: 'json' | 'text',
    validate?: (value: T) => boolean
  ): T {
    const trimmed = rawBody.trim();
    const ct = contentType.toLowerCase();
    if (!trimmed || trimmed.startsWith('<') || ct.includes('html') || ct.includes('xml')) {
      throw new Error('INVALID_RESPONSE: Esplora endpoint returned HTML or empty response');
    }

    if (responseType === 'text') {
      const value = trimmed as unknown as T;
      if (validate && !validate(value)) {
        throw new Error('INVALID_RESPONSE: Esplora endpoint returned unexpected text format');
      }
      return value;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error('INVALID_JSON: Esplora endpoint returned malformed JSON');
    }

    if (validate && !validate(parsed as T)) {
      throw new Error('INVALID_RESPONSE: Esplora endpoint returned unexpected JSON shape');
    }
    return parsed as T;
  }

  private async fetchWithFallback<T>(
    path: string,
    options?: RequestInit | FallbackFetchOptions<T>
  ): Promise<T> {
    if (this.endpoints.length === 0) {
      throw new Error('Bitcoin Esplora API endpoint not configured');
    }
    const opts: FallbackFetchOptions<T> =
      options && ('responseType' in options || 'validate' in options || 'init' in options)
        ? (options as FallbackFetchOptions<T>)
        : { init: options as RequestInit | undefined };
    const responseType = opts.responseType ?? 'json';

    const failures: ProviderFailureRecord[] = [];
    for (let idx = 0; idx < this.endpoints.length; idx++) {
      const base = this.endpoints[idx]!;
      let endpointLastErr: unknown;
      let succeeded = false;
      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        try {
          await this.verifyGenesisOnEndpoint(base, false);
          const res = await fetch(`${base}${path}`, {
            ...opts.init,
            signal: AbortSignal.timeout(this.timeoutMs),
          });
          if (res.status === 429) {
            endpointLastErr = new Error('HTTP 429 Rate limited by Esplora provider');
            if (attempt < this.maxRetries) {
              await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
              continue;
            }
            break;
          }
          if (!res.ok) {
            const text = await res.text();
            const safeBody = sanitizeUpstreamResponseBody(text, 120);
            throw new Error(safeBody ? `HTTP ${res.status}: ${safeBody}` : `HTTP ${res.status}`);
          }
          const rawBody = await res.text();
          succeeded = true;
          return this.parseValidatedResponse<T>(
            rawBody,
            res.headers.get('content-type') ?? '',
            responseType,
            opts.validate
          );
        } catch (err) {
          endpointLastErr = err;
          const msg = err instanceof Error ? err.message : '';
          if (msg.includes('NETWORK_MISMATCH') || msg.includes('INVALID_')) {
            this.verifiedEndpointAt.delete(base);
            break;
          }
          if (attempt < this.maxRetries) {
            await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
          }
        }
      }
      if (!succeeded && endpointLastErr !== undefined) {
        failures.push({
          role: idx === 0 ? 'primary' : 'backup',
          error: endpointLastErr,
        });
      }
    }
    throw new Error(
      maskUrlsInText(formatProviderFailures(failures, undefined, 'All Bitcoin endpoints failed'))
    );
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
    if (!/^[a-f0-9]{64}$/.test(actualHash)) {
      this.verifiedEndpointAt.delete(base);
      throw new Error(
        `INVALID_GENESIS_RESPONSE: Esplora endpoint returned invalid genesis block response for ${this.networkId}`
      );
    }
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
        chainIdVerified: false,
        message: 'API Not Configured: Missing Esplora URL',
      };
    }
    const start = Date.now();
    const failures: ProviderFailureRecord[] = [];
    for (let idx = 0; idx < this.endpoints.length; idx++) {
      const base = this.endpoints[idx]!;
      try {
        await this.verifyGenesisOnEndpoint(base, true);
        const res = await fetch(`${base}/blocks/tip/height`, {
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const heightText = this.parseValidatedResponse<string>(
          await res.text(),
          res.headers.get('content-type') ?? '',
          'text',
          (v) => /^\d+$/.test(v)
        );
        return {
          ok: true,
          status: 'CONNECTED',
          latencyMs: Date.now() - start,
          blockHeight: Number(heightText),
          chainIdVerified: true,
        };
      } catch (err) {
        failures.push({
          role: idx === 0 ? 'primary' : 'backup',
          error: err,
        });
      }
    }
    const msg = maskUrlsInText(formatProviderFailures(failures, undefined, 'Esplora unreachable'));
    return {
      ok: false,
      status: msg.includes('429') ? 'RATE_LIMITED' : msg.includes('NETWORK_MISMATCH') ? 'ERROR' : 'DISCONNECTED',
      latencyMs: Date.now() - start,
      chainIdVerified: false,
      message: msg,
    };
  }

  async getBalances(address: string, _customTokens?: CustomTokenConfig[]): Promise<NetworkBalanceResult> {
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
      const info = await this.fetchWithFallback<EsploraAddressResponse>(`/address/${address}`, {
        responseType: 'json',
        validate: isValidEsploraAddressResponse,
      });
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
      const msg = sanitizeEsploraError(err, 'Failed to fetch BTC balance');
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
    const utxos = await this.fetchWithFallback<EsploraUtxo[]>(`/address/${address}/utxo`, {
      responseType: 'json',
      validate: Array.isArray,
    });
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
      const estimates = await this.fetchWithFallback<Record<string, number>>('/fee-estimates', {
        responseType: 'json',
        validate: isPlainObject,
      });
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
        message: sanitizeEsploraError(err, 'Bitcoin fee estimation failed'),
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
        responseType: 'text',
        init: {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain' },
          body: rawTxHex.trim(),
        },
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
        message: sanitizeEsploraError(err, 'Bitcoin broadcast failed'),
      };
    }
  }

  async getTransactionStatus(
    txHash: string
  ): Promise<ProviderResponse<{ status: TransactionStatus; confirmations: number; blockNumber?: number | null }>> {
    try {
      const [statusObj, tipHeightText] = await Promise.all([
        this.fetchWithFallback<{ confirmed: boolean; block_height?: number }>(`/tx/${txHash}/status`, {
          responseType: 'json',
          validate: isValidEsploraTxStatus,
        }),
        this.fetchWithFallback<string>('/blocks/tip/height', {
          responseType: 'text',
          validate: (v) => /^\d+$/.test(v),
        }),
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
        message: sanitizeEsploraError(err, 'Status check failed'),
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
      const txs = await this.fetchWithFallback<EsploraTx[]>(`/address/${address}/txs`, {
        responseType: 'json',
        validate: Array.isArray,
      });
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
        message: sanitizeEsploraError(err, 'Bitcoin history unavailable'),
      };
    }
  }
}
