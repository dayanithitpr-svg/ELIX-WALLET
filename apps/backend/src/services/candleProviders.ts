import {
  aggregateDailyCandlesToWeekly,
  normalizeCandleSeries,
  type CandleTimeframe,
  type MarketPairOption,
  type MarketTickerSnapshot,
  type MarketVenueType,
  type NetworkId,
  type OhlcvCandle,
  type ProviderResponse,
} from '@wallet/shared';
import type { AppConfig } from '../config/env.js';
import { fetchProviderJson, ProviderApiError } from '../utils/httpClient.js';

export const CEX_MARKET_PAIRS: MarketPairOption[] = [
  {
    id: 'binance:BTCUSDT',
    venueType: 'cex',
    venueName: 'Binance',
    symbol: 'BTC/USDT',
    baseSymbol: 'BTC',
    quoteSymbol: 'USDT',
    exchangeSymbol: 'BTCUSDT',
  },
  {
    id: 'binance:ETHUSDT',
    venueType: 'cex',
    venueName: 'Binance',
    symbol: 'ETH/USDT',
    baseSymbol: 'ETH',
    quoteSymbol: 'USDT',
    exchangeSymbol: 'ETHUSDT',
  },
  {
    id: 'binance:SOLUSDT',
    venueType: 'cex',
    venueName: 'Binance',
    symbol: 'SOL/USDT',
    baseSymbol: 'SOL',
    quoteSymbol: 'USDT',
    exchangeSymbol: 'SOLUSDT',
  },
  {
    id: 'binance:BNBUSDT',
    venueType: 'cex',
    venueName: 'Binance',
    symbol: 'BNB/USDT',
    baseSymbol: 'BNB',
    quoteSymbol: 'USDT',
    exchangeSymbol: 'BNBUSDT',
  },
  {
    id: 'binance:AVAXUSDT',
    venueType: 'cex',
    venueName: 'Binance',
    symbol: 'AVAX/USDT',
    baseSymbol: 'AVAX',
    quoteSymbol: 'USDT',
    exchangeSymbol: 'AVAXUSDT',
  },
  {
    id: 'binance:POLUSDT',
    venueType: 'cex',
    venueName: 'Binance',
    symbol: 'POL/USDT',
    baseSymbol: 'POL',
    quoteSymbol: 'USDT',
    exchangeSymbol: 'POLUSDT',
  },
  {
    id: 'binance:ARBUSDT',
    venueType: 'cex',
    venueName: 'Binance',
    symbol: 'ARB/USDT',
    baseSymbol: 'ARB',
    quoteSymbol: 'USDT',
    exchangeSymbol: 'ARBUSDT',
  },
  {
    id: 'binance:OPUSDT',
    venueType: 'cex',
    venueName: 'Binance',
    symbol: 'OP/USDT',
    baseSymbol: 'OP',
    quoteSymbol: 'USDT',
    exchangeSymbol: 'OPUSDT',
  },
  {
    id: 'binance:BTCUSDC',
    venueType: 'cex',
    venueName: 'Binance',
    symbol: 'BTC/USDC',
    baseSymbol: 'BTC',
    quoteSymbol: 'USDC',
    exchangeSymbol: 'BTCUSDC',
  },
  {
    id: 'binance:ETHUSDC',
    venueType: 'cex',
    venueName: 'Binance',
    symbol: 'ETH/USDC',
    baseSymbol: 'ETH',
    quoteSymbol: 'USDC',
    exchangeSymbol: 'ETHUSDC',
  },
];

export const DEX_NETWORK_SLUGS: Partial<Record<NetworkId, { gecko: string; dexScreener: string }>> = {
  ethereum: { gecko: 'eth', dexScreener: 'ethereum' },
  bsc: { gecko: 'bsc', dexScreener: 'bsc' },
  polygon: { gecko: 'polygon_pos', dexScreener: 'polygon' },
  arbitrum: { gecko: 'arbitrum', dexScreener: 'arbitrum' },
  optimism: { gecko: 'optimism', dexScreener: 'optimism' },
  avalanche: { gecko: 'avax', dexScreener: 'avalanche' },
  solana: { gecko: 'solana', dexScreener: 'solana' },
};

export const DEX_MARKET_PAIRS: MarketPairOption[] = [
  {
    id: 'dex:ethereum:0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640',
    venueType: 'dex',
    venueName: 'Uniswap v3',
    symbol: 'WETH/USDC',
    baseSymbol: 'WETH',
    quoteSymbol: 'USDC',
    networkId: 'ethereum',
    geckoNetworkSlug: 'eth',
    poolAddress: '0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640',
    baseTokenAddress: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
    quoteTokenAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  },
  {
    id: 'dex:ethereum:0x99ac8ca7087fa4a2a1fb6357269965a2014abc35',
    venueType: 'dex',
    venueName: 'Uniswap v3',
    symbol: 'WBTC/USDC',
    baseSymbol: 'WBTC',
    quoteSymbol: 'USDC',
    networkId: 'ethereum',
    geckoNetworkSlug: 'eth',
    poolAddress: '0x99ac8ca7087fa4a2a1fb6357269965a2014abc35',
    baseTokenAddress: '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599',
    quoteTokenAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  },
  {
    id: 'dex:bsc:0x36696169c63e42cd08ce11f5deebbcebae652050',
    venueType: 'dex',
    venueName: 'PancakeSwap v3',
    symbol: 'WBNB/USDT',
    baseSymbol: 'WBNB',
    quoteSymbol: 'USDT',
    networkId: 'bsc',
    geckoNetworkSlug: 'bsc',
    poolAddress: '0x36696169c63e42cd08ce11f5deebbcebae652050',
    baseTokenAddress: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c',
    quoteTokenAddress: '0x55d398326f99059fF775485246999027B3197955',
  },
  {
    id: 'dex:polygon:0xa374094527e1673a86de625aa59517c5de346d32',
    venueType: 'dex',
    venueName: 'Uniswap v3',
    symbol: 'WPOL/USDC.e',
    baseSymbol: 'WPOL',
    quoteSymbol: 'USDC.e',
    networkId: 'polygon',
    geckoNetworkSlug: 'polygon_pos',
    poolAddress: '0xa374094527e1673a86de625aa59517c5de346d32',
  },
  {
    id: 'dex:arbitrum:0xc6962004f452be9203591991d15f6b388e09e8d0',
    venueType: 'dex',
    venueName: 'Uniswap v3',
    symbol: 'WETH/USDC',
    baseSymbol: 'WETH',
    quoteSymbol: 'USDC',
    networkId: 'arbitrum',
    geckoNetworkSlug: 'arbitrum',
    poolAddress: '0xc6962004f452be9203591991d15f6b388e09e8d0',
    baseTokenAddress: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1',
    quoteTokenAddress: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
  },
  {
    id: 'dex:arbitrum:0xcda53b1f66614552f834ceef361a8d12a0b8dad8',
    venueType: 'dex',
    venueName: 'Uniswap v3',
    symbol: 'ARB/WETH',
    baseSymbol: 'ARB',
    quoteSymbol: 'WETH',
    networkId: 'arbitrum',
    geckoNetworkSlug: 'arbitrum',
    poolAddress: '0xcda53b1f66614552f834ceef361a8d12a0b8dad8',
  },
  {
    id: 'dex:optimism:0x1fb3cf6e48f1e7b102138af9087f5db727a0f9bb',
    venueType: 'dex',
    venueName: 'Uniswap v3',
    symbol: 'WETH/USDC',
    baseSymbol: 'WETH',
    quoteSymbol: 'USDC',
    networkId: 'optimism',
    geckoNetworkSlug: 'optimism',
    poolAddress: '0x1fb3cf6e48f1e7b102138af9087f5db727a0f9bb',
  },
  {
    id: 'dex:avalanche:0xf4003f4efbe8691b60249e6afbd307abe7758adb',
    venueType: 'dex',
    venueName: 'Trader Joe',
    symbol: 'WAVAX/USDC',
    baseSymbol: 'WAVAX',
    quoteSymbol: 'USDC',
    networkId: 'avalanche',
    geckoNetworkSlug: 'avax',
    poolAddress: '0xf4003f4efbe8691b60249e6afbd307abe7758adb',
  },
  {
    id: 'dex:solana:Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE',
    venueType: 'dex',
    venueName: 'Orca Whirlpool',
    symbol: 'SOL/USDC',
    baseSymbol: 'SOL',
    quoteSymbol: 'USDC',
    networkId: 'solana',
    geckoNetworkSlug: 'solana',
    poolAddress: 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE',
    baseTokenAddress: 'So11111111111111111111111111111111111111112',
    quoteTokenAddress: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  },
];

export const ALL_PRESET_PAIRS: MarketPairOption[] = [...CEX_MARKET_PAIRS, ...DEX_MARKET_PAIRS];

export function resolveMarketPair(pairId: string): MarketPairOption | null {
  const exact = ALL_PRESET_PAIRS.find((p) => p.id === pairId);
  if (exact) return exact;

  // Allow dynamic DEX pool reference formatted as dex:<networkId>:<poolAddress>
  const parts = pairId.split(':');
  if (parts.length === 3 && parts[0] === 'dex') {
    const netId = parts[1] as NetworkId;
    const poolAddr = parts[2]!;
    const slugs = DEX_NETWORK_SLUGS[netId];
    if (slugs && /^[a-zA-Z0-9]{20,80}$/.test(poolAddr)) {
      return {
        id: pairId,
        venueType: 'dex',
        venueName: 'On-Chain Pool',
        symbol: `POOL/${poolAddr.slice(0, 6)}`,
        baseSymbol: 'TOKEN',
        quoteSymbol: 'USD',
        networkId: netId,
        geckoNetworkSlug: slugs.gecko,
        poolAddress: poolAddr,
      };
    }
  }
  return null;
}

export interface MarketCandleProvider {
  readonly id: string;
  readonly venueType: MarketVenueType;
  fetchHistoricalCandles(params: {
    pair: MarketPairOption;
    timeframe: CandleTimeframe;
    limit?: number;
  }): Promise<ProviderResponse<{ candles: OhlcvCandle[]; ticker: MarketTickerSnapshot | null }>>;
  fetchTicker(pair: MarketPairOption): Promise<ProviderResponse<MarketTickerSnapshot>>;
}

type BinanceKlineRow = [
  number, // openTime
  string, // open
  string, // high
  string, // low
  string, // close
  string, // volume
  number, // closeTime
  string, // quoteAssetVolume
  ...unknown[],
];

interface Binance24hTicker {
  symbol: string;
  lastPrice: string;
  priceChangePercent: string;
  highPrice: string;
  lowPrice: string;
  quoteVolume: string;
}

export function parseBinanceKlines(rows: unknown, timeframe: CandleTimeframe): OhlcvCandle[] {
  if (!Array.isArray(rows)) return [];
  const parsed: Partial<OhlcvCandle>[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const r = row as BinanceKlineRow;
    parsed.push({
      timestamp: Number(r[0]),
      open: Number(r[1]),
      high: Number(r[2]),
      low: Number(r[3]),
      close: Number(r[4]),
      volume: Number(r[5]),
      isClosed: true,
    });
  }
  const normalized = normalizeCandleSeries(parsed, timeframe);
  if (normalized.length > 0) {
    // Most recent candle from /klines is still forming unless closed
    normalized[normalized.length - 1] = {
      ...normalized[normalized.length - 1]!,
      isClosed: false,
    };
  }
  return normalized;
}

export class BinanceCandleProvider implements MarketCandleProvider {
  readonly id = 'binance';
  readonly venueType = 'cex' as const;

  constructor(private readonly config: AppConfig) {}

  private get primaryBaseUrl(): string {
    return (process.env.BINANCE_API_BASE_URL ?? 'https://api.binance.com').replace(/\/+$/, '');
  }

  private async fetchWithRegionFallback<T>(pathAndQuery: string): Promise<{ data: T; hostLabel: string }> {
    try {
      const data = await fetchProviderJson<T>(`${this.primaryBaseUrl}${pathAndQuery}`, {
        providerName: 'Binance Spot',
        timeoutMs: Math.min(this.config.apiTimeoutMs, 10_000),
        retries: 1,
      });
      return { data, hostLabel: 'Binance Spot' };
    } catch (err) {
      if (err instanceof ProviderApiError && (err.statusCode === 451 || err.statusCode === 403)) {
        const data = await fetchProviderJson<T>(`https://api.binance.us${pathAndQuery}`, {
          providerName: 'Binance US Spot',
          timeoutMs: Math.min(this.config.apiTimeoutMs, 10_000),
          retries: 0,
        });
        return { data, hostLabel: 'Binance US Spot' };
      }
      throw err;
    }
  }

  async fetchTicker(pair: MarketPairOption): Promise<ProviderResponse<MarketTickerSnapshot>> {
    const symbol = pair.exchangeSymbol ?? pair.symbol.replace('/', '');
    try {
      const { data, hostLabel } = await this.fetchWithRegionFallback<Binance24hTicker>(
        `/api/v3/ticker/24hr?symbol=${encodeURIComponent(symbol)}`
      );
      const nowIso = new Date().toISOString();
      return {
        status: 'ok',
        provider: hostLabel,
        lastUpdated: nowIso,
        data: {
          pairId: pair.id,
          venueType: 'cex',
          venueName: pair.venueName,
          symbol: pair.symbol,
          lastPrice: Number.isFinite(Number(data.lastPrice)) ? Number(data.lastPrice) : null,
          change24hPct: Number.isFinite(Number(data.priceChangePercent))
            ? Number(data.priceChangePercent)
            : null,
          high24h: Number.isFinite(Number(data.highPrice)) ? Number(data.highPrice) : null,
          low24h: Number.isFinite(Number(data.lowPrice)) ? Number(data.lowPrice) : null,
          volume24hUsd: Number.isFinite(Number(data.quoteVolume)) ? Number(data.quoteVolume) : null,
          updatedAt: nowIso,
          sourceProvider: hostLabel,
        },
      };
    } catch (err) {
      return {
        status: err instanceof ProviderApiError && err.isRateLimit ? 'rate_limited' : 'data_unavailable',
        provider: 'Binance Spot',
        lastUpdated: null,
        data: null,
        message: err instanceof Error ? err.message : 'Binance ticker unavailable',
      };
    }
  }

  async fetchHistoricalCandles(params: {
    pair: MarketPairOption;
    timeframe: CandleTimeframe;
    limit?: number;
  }): Promise<ProviderResponse<{ candles: OhlcvCandle[]; ticker: MarketTickerSnapshot | null }>> {
    const symbol = params.pair.exchangeSymbol ?? params.pair.symbol.replace('/', '');
    const limit = Math.min(500, Math.max(20, params.limit ?? 200));

    try {
      const [klinesRes, tickerRes] = await Promise.all([
        this.fetchWithRegionFallback<unknown>(
          `/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(
            params.timeframe
          )}&limit=${limit}`
        ),
        this.fetchTicker(params.pair).catch(() => null),
      ]);

      const candles = parseBinanceKlines(klinesRes.data, params.timeframe);
      if (candles.length === 0) {
        return {
          status: 'data_unavailable',
          provider: klinesRes.hostLabel,
          lastUpdated: null,
          data: null,
          message: `No valid candlestick history returned for ${params.pair.symbol}.`,
        };
      }

      const lastUpdated = new Date().toISOString();
      const latestCandle = candles[candles.length - 1]!;
      const ticker: MarketTickerSnapshot = tickerRes?.data ?? {
        pairId: params.pair.id,
        venueType: 'cex',
        venueName: params.pair.venueName,
        symbol: params.pair.symbol,
        lastPrice: latestCandle.close,
        change24hPct: null,
        high24h: null,
        low24h: null,
        volume24hUsd: null,
        updatedAt: lastUpdated,
        sourceProvider: klinesRes.hostLabel,
      };

      return {
        status: 'ok',
        provider: klinesRes.hostLabel,
        lastUpdated,
        data: { candles, ticker },
      };
    } catch (err) {
      return {
        status: err instanceof ProviderApiError && err.isRateLimit ? 'rate_limited' : 'data_unavailable',
        provider: 'Binance Spot',
        lastUpdated: null,
        data: null,
        message: err instanceof Error ? err.message : 'Binance market feed unavailable',
      };
    }
  }
}

interface GeckoTerminalOhlcvResponse {
  data?: {
    attributes?: {
      ohlcv_list?: Array<[number, number, number, number, number, number]>;
    };
  };
  meta?: {
    base?: { symbol?: string; address?: string };
    quote?: { symbol?: string; address?: string };
  };
}

interface GeckoTerminalPoolResponse {
  data?: {
    attributes?: {
      name?: string;
      base_token_price_usd?: string | null;
      price_change_percentage?: { h24?: string | null };
      volume_usd?: { h24?: string | null };
      reserve_in_usd?: string | null;
    };
    relationships?: {
      dex?: { data?: { id?: string } };
    };
  };
}

interface DexScreenerPairResponse {
  pairs?: Array<{
    dexId?: string;
    pairAddress?: string;
    baseToken?: { symbol?: string; address?: string };
    quoteToken?: { symbol?: string; address?: string };
    priceUsd?: string;
    priceChange?: { h24?: number };
    volume?: { h24?: number };
    liquidity?: { usd?: number };
  }>;
}

export function parseGeckoTerminalOhlcv(
  json: GeckoTerminalOhlcvResponse,
  timeframe: CandleTimeframe
): OhlcvCandle[] {
  const list = json?.data?.attributes?.ohlcv_list;
  if (!Array.isArray(list)) return [];
  const rawCandles: Partial<OhlcvCandle>[] = [];
  for (const row of list) {
    if (!Array.isArray(row) || row.length < 6) continue;
    rawCandles.push({
      timestamp: Number(row[0]), // GeckoTerminal returns Unix seconds
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
      volume: Number(row[5]),
      isClosed: true,
    });
  }
  const normalized =
    timeframe === '1w'
      ? aggregateDailyCandlesToWeekly(normalizeCandleSeries(rawCandles, '1d'))
      : normalizeCandleSeries(rawCandles, timeframe);

  if (normalized.length > 0) {
    normalized[normalized.length - 1] = {
      ...normalized[normalized.length - 1]!,
      isClosed: false,
    };
  }
  return normalized;
}

function mapTimeframeToGeckoParams(tf: CandleTimeframe): { gtTimeframe: string; aggregate: number; limit: number } {
  switch (tf) {
    case '1m':
      return { gtTimeframe: 'minute', aggregate: 1, limit: 200 };
    case '5m':
      return { gtTimeframe: 'minute', aggregate: 5, limit: 200 };
    case '15m':
      return { gtTimeframe: 'minute', aggregate: 15, limit: 200 };
    case '1h':
      return { gtTimeframe: 'hour', aggregate: 1, limit: 200 };
    case '4h':
      return { gtTimeframe: 'hour', aggregate: 4, limit: 200 };
    case '1d':
      return { gtTimeframe: 'day', aggregate: 1, limit: 200 };
    case '1w':
      return { gtTimeframe: 'day', aggregate: 1, limit: 365 };
  }
}

export class GeckoTerminalDexProvider implements MarketCandleProvider {
  readonly id = 'geckoterminal';
  readonly venueType = 'dex' as const;

  constructor(private readonly config: AppConfig) {}

  private get geckoBaseUrl(): string {
    return (process.env.GECKOTERMINAL_API_BASE_URL ?? 'https://api.geckoterminal.com/api/v2').replace(
      /\/+$/,
      ''
    );
  }

  private async fetchDexScreenerFallbackTicker(
    pair: MarketPairOption
  ): Promise<MarketTickerSnapshot | null> {
    if (!pair.networkId || !pair.poolAddress) return null;
    const slug = DEX_NETWORK_SLUGS[pair.networkId]?.dexScreener;
    if (!slug) return null;
    try {
      const url = `https://api.dexscreener.com/latest/dex/pairs/${encodeURIComponent(
        slug
      )}/${encodeURIComponent(pair.poolAddress)}`;
      const res = await fetchProviderJson<DexScreenerPairResponse>(url, {
        providerName: 'DexScreener',
        timeoutMs: Math.min(this.config.apiTimeoutMs, 8000),
        retries: 0,
      });
      const first = res.pairs?.[0];
      if (!first) return null;
      const nowIso = new Date().toISOString();
      return {
        pairId: pair.id,
        venueType: 'dex',
        venueName: first.dexId || pair.venueName,
        symbol:
          first.baseToken?.symbol && first.quoteToken?.symbol
            ? `${first.baseToken.symbol}/${first.quoteToken.symbol}`
            : pair.symbol,
        networkId: pair.networkId,
        poolAddress: pair.poolAddress,
        lastPrice: first.priceUsd ? Number(first.priceUsd) : null,
        change24hPct:
          first.priceChange?.h24 !== undefined && Number.isFinite(first.priceChange.h24)
            ? first.priceChange.h24
            : null,
        high24h: null,
        low24h: null,
        volume24hUsd:
          first.volume?.h24 !== undefined && Number.isFinite(first.volume.h24)
            ? first.volume.h24
            : null,
        liquidityUsd:
          first.liquidity?.usd !== undefined && Number.isFinite(first.liquidity.usd)
            ? first.liquidity.usd
            : null,
        updatedAt: nowIso,
        sourceProvider: 'DexScreener',
      };
    } catch {
      return null;
    }
  }

  async fetchTicker(pair: MarketPairOption): Promise<ProviderResponse<MarketTickerSnapshot>> {
    const slug = pair.geckoNetworkSlug ?? (pair.networkId ? DEX_NETWORK_SLUGS[pair.networkId]?.gecko : undefined);
    if (!slug || !pair.poolAddress) {
      return {
        status: 'data_unavailable',
        provider: 'GeckoTerminal',
        lastUpdated: null,
        data: null,
        message: 'DEX pool requires both a supported network and pool address.',
      };
    }

    try {
      const url = `${this.geckoBaseUrl}/networks/${encodeURIComponent(slug)}/pools/${encodeURIComponent(
        pair.poolAddress
      )}`;
      const res = await fetchProviderJson<GeckoTerminalPoolResponse>(url, {
        providerName: 'GeckoTerminal',
        headers: { Accept: 'application/json' },
        timeoutMs: Math.min(this.config.apiTimeoutMs, 10_000),
        retries: 0,
      });

      const attr = res.data?.attributes;
      const dexId = res.data?.relationships?.dex?.data?.id;
      const nowIso = new Date().toISOString();
      const price = attr?.base_token_price_usd ? Number(attr.base_token_price_usd) : null;
      const change24 = attr?.price_change_percentage?.h24 ? Number(attr.price_change_percentage.h24) : null;
      const vol24 = attr?.volume_usd?.h24 ? Number(attr.volume_usd.h24) : null;
      const liq = attr?.reserve_in_usd ? Number(attr.reserve_in_usd) : null;

      return {
        status: 'ok',
        provider: 'GeckoTerminal',
        lastUpdated: nowIso,
        data: {
          pairId: pair.id,
          venueType: 'dex',
          venueName: dexId || pair.venueName,
          symbol: pair.symbol,
          networkId: pair.networkId,
          poolAddress: pair.poolAddress,
          lastPrice: price !== null && Number.isFinite(price) ? price : null,
          change24hPct: change24 !== null && Number.isFinite(change24) ? change24 : null,
          high24h: null,
          low24h: null,
          volume24hUsd: vol24 !== null && Number.isFinite(vol24) ? vol24 : null,
          liquidityUsd: liq !== null && Number.isFinite(liq) ? liq : null,
          updatedAt: nowIso,
          sourceProvider: 'GeckoTerminal',
        },
      };
    } catch (err) {
      const ds = await this.fetchDexScreenerFallbackTicker(pair);
      if (ds) {
        return {
          status: 'ok',
          provider: 'DexScreener',
          lastUpdated: ds.updatedAt,
          data: ds,
        };
      }
      return {
        status: err instanceof ProviderApiError && err.isRateLimit ? 'rate_limited' : 'data_unavailable',
        provider: 'GeckoTerminal',
        lastUpdated: null,
        data: null,
        message: err instanceof Error ? err.message : 'DEX pool price unavailable',
      };
    }
  }

  async fetchHistoricalCandles(params: {
    pair: MarketPairOption;
    timeframe: CandleTimeframe;
    limit?: number;
  }): Promise<ProviderResponse<{ candles: OhlcvCandle[]; ticker: MarketTickerSnapshot | null }>> {
    const slug =
      params.pair.geckoNetworkSlug ??
      (params.pair.networkId ? DEX_NETWORK_SLUGS[params.pair.networkId]?.gecko : undefined);
    if (!slug || !params.pair.poolAddress) {
      return {
        status: 'data_unavailable',
        provider: 'GeckoTerminal',
        lastUpdated: null,
        data: null,
        message: 'Selected DEX pair is missing chain or pool address metadata.',
      };
    }

    const mapped = mapTimeframeToGeckoParams(params.timeframe);
    const limit = params.limit && params.timeframe !== '1w' ? Math.min(300, params.limit) : mapped.limit;
    const ohlcvUrl = `${this.geckoBaseUrl}/networks/${encodeURIComponent(
      slug
    )}/pools/${encodeURIComponent(params.pair.poolAddress)}/ohlcv/${mapped.gtTimeframe}?aggregate=${
      mapped.aggregate
    }&limit=${limit}`;

    try {
      const [ohlcvJson, tickerRes] = await Promise.all([
        fetchProviderJson<GeckoTerminalOhlcvResponse>(ohlcvUrl, {
          providerName: 'GeckoTerminal',
          headers: { Accept: 'application/json' },
          timeoutMs: Math.min(this.config.apiTimeoutMs, 10_000),
          retries: 1,
        }),
        this.fetchTicker(params.pair).catch(() => null),
      ]);

      const candles = parseGeckoTerminalOhlcv(ohlcvJson, params.timeframe);
      if (candles.length === 0) {
        return {
          status: 'data_unavailable',
          provider: 'GeckoTerminal',
          lastUpdated: null,
          data: null,
          message: `No on-chain OHLCV candle data returned for pool ${params.pair.symbol}.`,
        };
      }

      const lastUpdated = new Date().toISOString();
      const latestCandle = candles[candles.length - 1]!;
      const resolvedPairSymbol =
        ohlcvJson.meta?.base?.symbol && ohlcvJson.meta?.quote?.symbol
          ? `${ohlcvJson.meta.base.symbol}/${ohlcvJson.meta.quote.symbol}`
          : params.pair.symbol;

      const ticker: MarketTickerSnapshot = tickerRes?.data ?? {
        pairId: params.pair.id,
        venueType: 'dex',
        venueName: params.pair.venueName,
        symbol: resolvedPairSymbol,
        networkId: params.pair.networkId,
        poolAddress: params.pair.poolAddress,
        lastPrice: latestCandle.close,
        change24hPct: null,
        high24h: null,
        low24h: null,
        volume24hUsd: null,
        updatedAt: lastUpdated,
        sourceProvider: 'GeckoTerminal',
      };

      return {
        status: 'ok',
        provider: 'GeckoTerminal',
        lastUpdated,
        data: { candles, ticker },
      };
    } catch (err) {
      return {
        status: err instanceof ProviderApiError && err.isRateLimit ? 'rate_limited' : 'data_unavailable',
        provider: 'GeckoTerminal',
        lastUpdated: null,
        data: null,
        message: err instanceof Error ? err.message : 'GeckoTerminal OHLCV data unavailable',
      };
    }
  }

  async searchPools(networkId: NetworkId, query: string): Promise<MarketPairOption[]> {
    const slug = DEX_NETWORK_SLUGS[networkId]?.gecko;
    if (!slug || !query.trim()) return [];
    try {
      const url = `${this.geckoBaseUrl}/search/pools?query=${encodeURIComponent(
        query.trim()
      )}&network=${encodeURIComponent(slug)}&page=1`;
      const res = await fetchProviderJson<{
        data?: Array<{
          attributes?: { address?: string; name?: string };
          relationships?: { dex?: { data?: { id?: string } } };
        }>;
      }>(url, {
        providerName: 'GeckoTerminal',
        headers: { Accept: 'application/json' },
        timeoutMs: 8000,
        retries: 0,
      });

      const items: MarketPairOption[] = [];
      for (const row of res.data ?? []) {
        const poolAddress = row.attributes?.address;
        const name = row.attributes?.name ?? '';
        if (!poolAddress || !name) continue;
        const cleanPair = name.split(' ')[0] ?? name;
        const [baseRaw, quoteRaw] = cleanPair.split('/');
        items.push({
          id: `dex:${networkId}:${poolAddress}`,
          venueType: 'dex',
          venueName: row.relationships?.dex?.data?.id || 'DEX Pool',
          symbol: cleanPair,
          baseSymbol: (baseRaw || 'TOKEN').trim(),
          quoteSymbol: (quoteRaw || 'USD').trim(),
          networkId,
          geckoNetworkSlug: slug,
          poolAddress,
        });
      }
      return items.slice(0, 12);
    } catch {
      return [];
    }
  }
}
