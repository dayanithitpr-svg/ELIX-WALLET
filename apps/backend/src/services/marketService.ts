import crypto from 'node:crypto';
import {
  isValidTimeframe,
  type CandleTimeframe,
  type MarketCandlesPayload,
  type MarketChartPoint,
  type MarketCoin,
  type MarketPairOption,
  type MarketTickerSnapshot,
  type MarketVenueType,
  type NetworkId,
  type PriceAlertRule,
  type ProviderResponse,
  type TrendingCoin,
} from '@wallet/shared';
import type { AppConfig } from '../config/env.js';
import type { DataStores } from '../db/pool.js';
import { fetchProviderJson, ProviderApiError } from '../utils/httpClient.js';
import {
  ALL_PRESET_PAIRS,
  BinanceCandleProvider,
  GeckoTerminalDexProvider,
  resolveMarketPair,
} from './candleProviders.js';

interface CoinGeckoMarketRow {
  id: string;
  symbol: string;
  name: string;
  image: string;
  current_price: number | null;
  market_cap: number | null;
  market_cap_rank: number | null;
  total_volume: number | null;
  high_24h: number | null;
  low_24h: number | null;
  price_change_percentage_24h: number | null;
  circulating_supply: number | null;
  last_updated: string;
}

interface ScopedPriceAlert extends PriceAlertRule {
  ownerUserId: string;
}

export class MarketService {
  private readonly alerts = new Map<string, ScopedPriceAlert>();
  private readonly binanceProvider: BinanceCandleProvider;
  private readonly dexProvider: GeckoTerminalDexProvider;

  constructor(
    private readonly config: AppConfig,
    private readonly stores: DataStores
  ) {
    this.binanceProvider = new BinanceCandleProvider(config);
    this.dexProvider = new GeckoTerminalDexProvider(config);
  }

  private deriveAlertOwnerKey(userId: string): string {
    return crypto
      .createHmac('sha256', this.config.encryptionPepper)
      .update(userId)
      .digest('hex');
  }

  private get baseUrl(): string {
    return this.config.coingeckoTier === 'pro' && this.config.coingeckoApiKey
      ? 'https://pro-api.coingecko.com/api/v3'
      : 'https://api.coingecko.com/api/v3';
  }

  private get headers(): Record<string, string> {
    if (!this.config.coingeckoApiKey) return {};
    return this.config.coingeckoTier === 'pro'
      ? { 'x-cg-pro-api-key': this.config.coingeckoApiKey }
      : { 'x-cg-demo-api-key': this.config.coingeckoApiKey };
  }

  private get providerName(): string {
    return this.config.coingeckoApiKey
      ? `CoinGecko (${this.config.coingeckoTier.toUpperCase()} API)`
      : 'CoinGecko Public API';
  }

  async ping(): Promise<{ ok: boolean; status: 'CONNECTED' | 'RATE_LIMITED' | 'ERROR'; latencyMs: number; message?: string }> {
    const start = Date.now();
    try {
      await fetchProviderJson<{ gecko_says: string }>(`${this.baseUrl}/ping`, {
        providerName: 'CoinGecko',
        headers: this.headers,
        timeoutMs: Math.min(this.config.apiTimeoutMs, 8000),
        retries: 0,
      });
      return { ok: true, status: 'CONNECTED', latencyMs: Date.now() - start };
    } catch (err) {
      return {
        ok: false,
        status: err instanceof ProviderApiError && err.isRateLimit ? 'RATE_LIMITED' : 'ERROR',
        latencyMs: Date.now() - start,
        message: err instanceof Error ? err.message : 'CoinGecko ping failed',
      };
    }
  }

  async getSimplePrices(
    coinIds: string[]
  ): Promise<ProviderResponse<Record<string, { usd: number | null; inr: number | null; usd_24h_change: number | null }>>> {
    const uniqueIds = Array.from(new Set(coinIds.filter(Boolean)));
    if (uniqueIds.length === 0) {
      return {
        status: 'ok',
        provider: this.providerName,
        lastUpdated: new Date().toISOString(),
        data: {},
      };
    }

    const cacheKey = `market:simple:${uniqueIds.sort().join(',')}`;
    const cached = await this.stores.cache.getJson<{
      data: Record<string, { usd: number | null; inr: number | null; usd_24h_change: number | null }>;
      lastUpdated: string;
    }>(cacheKey);

    if (cached) {
      return {
        status: 'ok',
        provider: this.providerName,
        lastUpdated: cached.lastUpdated,
        data: cached.data,
      };
    }

    try {
      const url = `${this.baseUrl}/simple/price?ids=${encodeURIComponent(
        uniqueIds.join(',')
      )}&vs_currencies=usd,inr&include_24hr_change=true`;

      const raw = await fetchProviderJson<
        Record<string, { usd?: number; inr?: number; usd_24h_change?: number }>
      >(url, {
        providerName: 'CoinGecko',
        headers: this.headers,
        timeoutMs: this.config.apiTimeoutMs,
      });

      const normalized: Record<
        string,
        { usd: number | null; inr: number | null; usd_24h_change: number | null }
      > = {};

      for (const id of uniqueIds) {
        const entry = raw[id];
        normalized[id] = {
          usd: entry?.usd ?? null,
          inr: entry?.inr ?? null,
          usd_24h_change: entry?.usd_24h_change ?? null,
        };
      }

      const lastUpdated = new Date().toISOString();
      await this.stores.cache.setJson(cacheKey, { data: normalized, lastUpdated }, 30);

      this.evaluatePriceAlerts(normalized);

      return {
        status: 'ok',
        provider: this.providerName,
        lastUpdated,
        data: normalized,
      };
    } catch (err) {
      return {
        status: err instanceof ProviderApiError && err.isRateLimit ? 'rate_limited' : 'data_unavailable',
        provider: this.providerName,
        lastUpdated: null,
        data: null,
        message: err instanceof Error ? err.message : 'CoinGecko price feed unavailable',
      };
    }
  }

  async getTokenPricesByContract(
    assetPlatform: string,
    contractAddresses: string[]
  ): Promise<ProviderResponse<Record<string, { usd: number | null; inr: number | null; usd_24h_change: number | null }>>> {
    const unique = Array.from(new Set(contractAddresses.filter(Boolean).map((a) => a.toLowerCase())));
    if (unique.length === 0) {
      return { status: 'ok', provider: this.providerName, lastUpdated: new Date().toISOString(), data: {} };
    }

    const cacheKey = `market:token:${assetPlatform}:${unique.sort().join(',')}`;
    const cached = await this.stores.cache.getJson<{
      data: Record<string, { usd: number | null; inr: number | null; usd_24h_change: number | null }>;
      lastUpdated: string;
    }>(cacheKey);
    if (cached) {
      return { status: 'ok', provider: this.providerName, lastUpdated: cached.lastUpdated, data: cached.data };
    }

    try {
      const url = `${this.baseUrl}/simple/token_price/${encodeURIComponent(
        assetPlatform
      )}?contract_addresses=${encodeURIComponent(unique.join(','))}&vs_currencies=usd,inr&include_24hr_change=true`;

      const raw = await fetchProviderJson<
        Record<string, { usd?: number; inr?: number; usd_24h_change?: number }>
      >(url, {
        providerName: 'CoinGecko',
        headers: this.headers,
        timeoutMs: this.config.apiTimeoutMs,
      });

      const out: Record<string, { usd: number | null; inr: number | null; usd_24h_change: number | null }> = {};
      for (const addr of unique) {
        const row = raw[addr];
        out[addr] = {
          usd: row?.usd ?? null,
          inr: row?.inr ?? null,
          usd_24h_change: row?.usd_24h_change ?? null,
        };
      }
      const lastUpdated = new Date().toISOString();
      await this.stores.cache.setJson(cacheKey, { data: out, lastUpdated }, 45);
      return { status: 'ok', provider: this.providerName, lastUpdated, data: out };
    } catch (err) {
      return {
        status: err instanceof ProviderApiError && err.isRateLimit ? 'rate_limited' : 'data_unavailable',
        provider: this.providerName,
        lastUpdated: null,
        data: null,
        message: err instanceof Error ? err.message : 'Token price lookup failed',
      };
    }
  }

  async getTopMarkets(page = 1, perPage = 50): Promise<ProviderResponse<MarketCoin[]>> {
    const cacheKey = `market:top:${page}:${perPage}`;
    const cached = await this.stores.cache.getJson<{ data: MarketCoin[]; lastUpdated: string }>(
      cacheKey
    );
    if (cached) {
      return {
        status: 'ok',
        provider: this.providerName,
        lastUpdated: cached.lastUpdated,
        data: cached.data,
      };
    }

    try {
      const usdUrl = `${this.baseUrl}/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=${perPage}&page=${page}&sparkline=false&price_change_percentage=24h`;
      const usdRows = await fetchProviderJson<CoinGeckoMarketRow[]>(usdUrl, {
        providerName: 'CoinGecko',
        headers: this.headers,
        timeoutMs: this.config.apiTimeoutMs,
      });

      const ids = usdRows.map((r) => r.id);
      const simpleInrRes = await this.getSimplePrices(ids);
      const inrMap = simpleInrRes.data ?? {};

      const coins: MarketCoin[] = usdRows.map((r) => ({
        id: r.id,
        symbol: r.symbol.toUpperCase(),
        name: r.name,
        image: r.image,
        currentPriceUsd: r.current_price,
        currentPriceInr: inrMap[r.id]?.inr ?? null,
        marketCapUsd: r.market_cap,
        marketCapRank: r.market_cap_rank,
        totalVolumeUsd: r.total_volume,
        high24hUsd: r.high_24h,
        low24hUsd: r.low_24h,
        priceChangePercentage24h: r.price_change_percentage_24h,
        circulatingSupply: r.circulating_supply,
        lastUpdated: r.last_updated,
      }));

      const lastUpdated = new Date().toISOString();
      await this.stores.cache.setJson(cacheKey, { data: coins, lastUpdated }, 45);
      return {
        status: 'ok',
        provider: this.providerName,
        lastUpdated,
        data: coins,
      };
    } catch (err) {
      return {
        status: err instanceof ProviderApiError && err.isRateLimit ? 'rate_limited' : 'data_unavailable',
        provider: this.providerName,
        lastUpdated: null,
        data: null,
        message: err instanceof Error ? err.message : 'Market rankings unavailable',
      };
    }
  }

  async getTrending(): Promise<ProviderResponse<TrendingCoin[]>> {
    const cacheKey = 'market:trending';
    const cached = await this.stores.cache.getJson<{ data: TrendingCoin[]; lastUpdated: string }>(
      cacheKey
    );
    if (cached) {
      return {
        status: 'ok',
        provider: this.providerName,
        lastUpdated: cached.lastUpdated,
        data: cached.data,
      };
    }

    try {
      const json = await fetchProviderJson<{
        coins: Array<{
          item: {
            id: string;
            symbol: string;
            name: string;
            thumb: string;
            market_cap_rank: number | null;
            price_btc?: number;
          };
        }>;
      }>(`${this.baseUrl}/search/trending`, {
        providerName: 'CoinGecko',
        headers: this.headers,
        timeoutMs: this.config.apiTimeoutMs,
      });

      const list: TrendingCoin[] = (json.coins ?? []).map((c) => ({
        id: c.item.id,
        symbol: c.item.symbol.toUpperCase(),
        name: c.item.name,
        thumb: c.item.thumb,
        marketCapRank: c.item.market_cap_rank,
        priceBtc: c.item.price_btc,
      }));

      const lastUpdated = new Date().toISOString();
      await this.stores.cache.setJson(cacheKey, { data: list, lastUpdated }, 120);

      return {
        status: 'ok',
        provider: this.providerName,
        lastUpdated,
        data: list,
      };
    } catch (err) {
      return {
        status: err instanceof ProviderApiError && err.isRateLimit ? 'rate_limited' : 'data_unavailable',
        provider: this.providerName,
        lastUpdated: null,
        data: null,
        message: err instanceof Error ? err.message : 'Trending coins unavailable',
      };
    }
  }

  async searchCoins(query: string): Promise<ProviderResponse<Array<{ id: string; name: string; symbol: string; thumb: string; marketCapRank: number | null }>>> {
    try {
      const json = await fetchProviderJson<{
        coins: Array<{
          id: string;
          name: string;
          symbol: string;
          thumb: string;
          market_cap_rank: number | null;
        }>;
      }>(`${this.baseUrl}/search?query=${encodeURIComponent(query)}`, {
        providerName: 'CoinGecko',
        headers: this.headers,
        timeoutMs: this.config.apiTimeoutMs,
      });
      return {
        status: 'ok',
        provider: this.providerName,
        lastUpdated: new Date().toISOString(),
        data: (json.coins ?? []).slice(0, 25).map((c) => ({
          id: c.id,
          name: c.name,
          symbol: c.symbol.toUpperCase(),
          thumb: c.thumb,
          marketCapRank: c.market_cap_rank,
        })),
      };
    } catch (err) {
      return {
        status: err instanceof ProviderApiError && err.isRateLimit ? 'rate_limited' : 'data_unavailable',
        provider: this.providerName,
        lastUpdated: null,
        data: null,
        message: err instanceof Error ? err.message : 'Search failed',
      };
    }
  }

  async getCoinDetails(coinId: string, days = 7): Promise<
    ProviderResponse<{
      coin: {
        id: string;
        symbol: string;
        name: string;
        description: string;
        image: string;
        marketCapRank: number | null;
        currentPriceUsd: number | null;
        currentPriceInr: number | null;
        marketCapUsd: number | null;
        totalVolumeUsd: number | null;
        high24hUsd: number | null;
        low24hUsd: number | null;
        priceChangePercentage24h: number | null;
        circulatingSupply: number | null;
        maxSupply: number | null;
      };
      chartUsd: MarketChartPoint[];
    }>
  > {
    const cacheKey = `market:detail:${coinId}:${days}`;
    const cached = await this.stores.cache.getJson<{
      data: { coin: any; chartUsd: MarketChartPoint[] };
      lastUpdated: string;
    }>(cacheKey);
    if (cached) {
      return {
        status: 'ok',
        provider: this.providerName,
        lastUpdated: cached.lastUpdated,
        data: cached.data,
      };
    }

    try {
      const [detail, chart] = await Promise.all([
        fetchProviderJson<any>(
          `${this.baseUrl}/coins/${encodeURIComponent(coinId)}?localization=false&tickers=false&community_data=false&developer_data=false`,
          { providerName: 'CoinGecko', headers: this.headers, timeoutMs: this.config.apiTimeoutMs }
        ),
        fetchProviderJson<{ prices: Array<[number, number]> }>(
          `${this.baseUrl}/coins/${encodeURIComponent(coinId)}/market_chart?vs_currency=usd&days=${days}`,
          { providerName: 'CoinGecko', headers: this.headers, timeoutMs: this.config.apiTimeoutMs }
        ),
      ]);

      const md = detail.market_data ?? {};
      const payload = {
        coin: {
          id: detail.id as string,
          symbol: String(detail.symbol ?? '').toUpperCase(),
          name: detail.name as string,
          description: String(detail.description?.en ?? '').slice(0, 600),
          image: String(detail.image?.large ?? detail.image?.small ?? ''),
          marketCapRank: detail.market_cap_rank ?? null,
          currentPriceUsd: md.current_price?.usd ?? null,
          currentPriceInr: md.current_price?.inr ?? null,
          marketCapUsd: md.market_cap?.usd ?? null,
          totalVolumeUsd: md.total_volume?.usd ?? null,
          high24hUsd: md.high_24h?.usd ?? null,
          low24hUsd: md.low_24h?.usd ?? null,
          priceChangePercentage24h: md.price_change_percentage_24h ?? null,
          circulatingSupply: md.circulating_supply ?? null,
          maxSupply: md.max_supply ?? null,
        },
        chartUsd: (chart.prices ?? []).map(([timestamp, price]) => ({ timestamp, price })),
      };

      const lastUpdated = new Date().toISOString();
      await this.stores.cache.setJson(cacheKey, { data: payload, lastUpdated }, 60);

      return {
        status: 'ok',
        provider: this.providerName,
        lastUpdated,
        data: payload,
      };
    } catch (err) {
      return {
        status: err instanceof ProviderApiError && err.isRateLimit ? 'rate_limited' : 'data_unavailable',
        provider: this.providerName,
        lastUpdated: null,
        data: null,
        message: err instanceof Error ? err.message : 'Coin details unavailable',
      };
    }
  }

  async createPriceAlert(
    ownerUserId: string,
    input: {
      coinId: string;
      symbol: string;
      targetPriceUsd: number;
      condition: 'above' | 'below';
    }
  ): Promise<PriceAlertRule> {
    const id = crypto.randomUUID();
    const symbol = input.symbol.toUpperCase();
    const createdAt = new Date().toISOString();

    if (this.stores.db.pool) {
      const ownerKey = this.deriveAlertOwnerKey(ownerUserId);
      const res = await this.stores.db.query(
        `INSERT INTO price_alerts (id, wallet_fingerprint, coin_id, symbol, target_price_usd, condition, enabled, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7)
         RETURNING id, coin_id, symbol, target_price_usd, condition, enabled, triggered_at, created_at`,
        [id, ownerKey, input.coinId, symbol, input.targetPriceUsd, input.condition, createdAt]
      );
      const r = res.rows[0]!;
      return {
        id: r.id as string,
        coinId: r.coin_id as string,
        symbol: r.symbol as string,
        targetPriceUsd: Number(r.target_price_usd),
        condition: r.condition as 'above' | 'below',
        enabled: Boolean(r.enabled),
        triggeredAt: r.triggered_at ? new Date(r.triggered_at as string).toISOString() : null,
        createdAt: new Date(r.created_at as string).toISOString(),
      };
    }

    const rule: ScopedPriceAlert = {
      id,
      ownerUserId,
      coinId: input.coinId,
      symbol,
      targetPriceUsd: input.targetPriceUsd,
      condition: input.condition,
      enabled: true,
      triggeredAt: null,
      createdAt,
    };
    this.alerts.set(rule.id, rule);
    const { ownerUserId: _omitted, ...publicRule } = rule;
    return publicRule;
  }

  async listPriceAlerts(ownerUserId: string): Promise<PriceAlertRule[]> {
    if (this.stores.db.pool) {
      const ownerKey = this.deriveAlertOwnerKey(ownerUserId);
      const res = await this.stores.db.query(
        `SELECT id, coin_id, symbol, target_price_usd, condition, enabled, triggered_at, created_at
         FROM price_alerts
         WHERE wallet_fingerprint = $1
         ORDER BY created_at DESC`,
        [ownerKey]
      );
      return res.rows.map((r) => ({
        id: r.id as string,
        coinId: r.coin_id as string,
        symbol: r.symbol as string,
        targetPriceUsd: Number(r.target_price_usd),
        condition: r.condition as 'above' | 'below',
        enabled: Boolean(r.enabled),
        triggeredAt: r.triggered_at ? new Date(r.triggered_at as string).toISOString() : null,
        createdAt: new Date(r.created_at as string).toISOString(),
      }));
    }

    return Array.from(this.alerts.values())
      .filter((a) => a.ownerUserId === ownerUserId)
      .map(({ ownerUserId: _omitted, ...rule }) => rule);
  }

  async deletePriceAlert(
    ownerUserId: string,
    id: string
  ): Promise<'deleted' | 'forbidden' | 'not_found'> {
    if (this.stores.db.pool) {
      const ownerKey = this.deriveAlertOwnerKey(ownerUserId);
      const del = await this.stores.db.query(
        `DELETE FROM price_alerts WHERE id = $1 AND wallet_fingerprint = $2 RETURNING id`,
        [id, ownerKey]
      );
      if ((del.rowCount ?? 0) > 0) return 'deleted';

      const exists = await this.stores.db.query(
        `SELECT 1 FROM price_alerts WHERE id = $1 LIMIT 1`,
        [id]
      );
      return (exists.rowCount ?? 0) > 0 ? 'forbidden' : 'not_found';
    }

    const existing = this.alerts.get(id);
    if (!existing) return 'not_found';
    if (existing.ownerUserId !== ownerUserId) return 'forbidden';
    this.alerts.delete(id);
    return 'deleted';
  }

  private evaluatePriceAlerts(
    prices: Record<string, { usd: number | null; inr: number | null; usd_24h_change: number | null }>
  ): PriceAlertRule[] {
    const triggered: PriceAlertRule[] = [];
    for (const rule of this.alerts.values()) {
      if (!rule.enabled || rule.triggeredAt) continue;
      const currentUsd = prices[rule.coinId]?.usd;
      if (currentUsd === null || currentUsd === undefined) continue;

      const hit =
        (rule.condition === 'above' && currentUsd >= rule.targetPriceUsd) ||
        (rule.condition === 'below' && currentUsd <= rule.targetPriceUsd);

      if (hit) {
        rule.triggeredAt = new Date().toISOString();
        triggered.push(rule);
      }
    }
    return triggered;
  }

  async getSupportedPairs(filter?: {
    venueType?: MarketVenueType;
    networkId?: NetworkId;
    query?: string;
  }): Promise<MarketPairOption[]> {
    const q = filter?.query?.trim().toLowerCase() ?? '';
    let baseList = ALL_PRESET_PAIRS.filter((p) => {
      if (filter?.venueType && p.venueType !== filter.venueType) return false;
      if (filter?.networkId && p.venueType === 'dex' && p.networkId !== filter.networkId) return false;
      if (!q) return true;
      return (
        p.symbol.toLowerCase().includes(q) ||
        p.venueName.toLowerCase().includes(q) ||
        (p.poolAddress?.toLowerCase().includes(q) ?? false)
      );
    });

    if (
      q.length >= 2 &&
      filter?.venueType === 'dex' &&
      filter?.networkId &&
      baseList.length < 5
    ) {
      const livePools = await this.dexProvider.searchPools(filter.networkId, q);
      const seenIds = new Set(baseList.map((p) => p.id));
      for (const pool of livePools) {
        if (!seenIds.has(pool.id)) {
          baseList = [...baseList, pool];
          seenIds.add(pool.id);
        }
      }
    }

    return baseList;
  }

  async getCandles(params: {
    pairId: string;
    timeframe: CandleTimeframe;
    limit?: number;
    bypassCache?: boolean;
  }): Promise<ProviderResponse<MarketCandlesPayload>> {
    const pair = resolveMarketPair(params.pairId);
    if (!pair) {
      return {
        status: 'data_unavailable',
        provider: 'MarketRouter',
        lastUpdated: null,
        data: null,
        message: 'Unsupported trading pair or DEX pool.',
      };
    }

    if (!isValidTimeframe(params.timeframe)) {
      return {
        status: 'data_unavailable',
        provider: 'MarketRouter',
        lastUpdated: null,
        data: null,
        message: 'Unsupported candle timeframe.',
      };
    }

    const limit = Math.min(500, Math.max(20, params.limit ?? 200));
    const cacheKey = `market:candles:${pair.id}:${params.timeframe}:${limit}`;
    if (!params.bypassCache) {
      const cached = await this.stores.cache.getJson<{
        data: MarketCandlesPayload;
        provider: string;
        lastUpdated: string;
      }>(cacheKey);
      if (cached) {
        return {
          status: 'ok',
          provider: cached.provider,
          lastUpdated: cached.lastUpdated,
          data: cached.data,
        };
      }
    }

    const provider = pair.venueType === 'cex' ? this.binanceProvider : this.dexProvider;
    const res = await provider.fetchHistoricalCandles({
      pair,
      timeframe: params.timeframe,
      limit,
    });

    if (res.status !== 'ok' || !res.data) {
      return {
        status: res.status,
        provider: res.provider,
        lastUpdated: null,
        data: null,
        message: res.message,
      };
    }

    const payload: MarketCandlesPayload = {
      pair,
      timeframe: params.timeframe,
      ticker: res.data.ticker,
      candles: res.data.candles,
      streamMode: pair.venueType === 'cex' ? 'websocket' : 'poll',
    };

    const ttlSeconds =
      params.timeframe === '1m' || params.timeframe === '5m'
        ? 15
        : params.timeframe === '15m' || params.timeframe === '1h'
          ? 45
          : 120;

    const updatedIso = res.lastUpdated ?? new Date().toISOString();
    await this.stores.cache.setJson(
      cacheKey,
      { data: payload, provider: res.provider, lastUpdated: updatedIso },
      ttlSeconds
    );

    return {
      status: 'ok',
      provider: res.provider,
      lastUpdated: updatedIso,
      data: payload,
    };
  }

  async getPairTicker(pairId: string): Promise<ProviderResponse<MarketTickerSnapshot>> {
    const pair = resolveMarketPair(pairId);
    if (!pair) {
      return {
        status: 'data_unavailable',
        provider: 'MarketRouter',
        lastUpdated: null,
        data: null,
        message: 'Unsupported trading pair.',
      };
    }
    const provider = pair.venueType === 'cex' ? this.binanceProvider : this.dexProvider;
    return provider.fetchTicker(pair);
  }
}
