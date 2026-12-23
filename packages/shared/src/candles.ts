import type { NetworkId } from './networks.js';

export type MarketVenueType = 'cex' | 'dex';

export type CandleTimeframe = '1m' | '5m' | '15m' | '1h' | '4h' | '1d' | '1w';

export type StreamConnectionState = 'LIVE' | 'DELAYED' | 'RECONNECTING' | 'OFFLINE';

export const CANDLE_TIMEFRAMES: CandleTimeframe[] = ['1m', '5m', '15m', '1h', '4h', '1d', '1w'];

export const TIMEFRAME_MS: Record<CandleTimeframe, number> = {
  '1m': 60_000,
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '1h': 60 * 60_000,
  '4h': 4 * 60 * 60_000,
  '1d': 24 * 60 * 60_000,
  '1w': 7 * 24 * 60 * 60_000,
};

export interface OhlcvCandle {
  timestamp: number; // Bucket start in Unix milliseconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  isClosed?: boolean;
}

export interface MarketPairOption {
  id: string;
  venueType: MarketVenueType;
  venueName: string;
  symbol: string;
  baseSymbol: string;
  quoteSymbol: string;
  exchangeSymbol?: string;
  networkId?: NetworkId;
  geckoNetworkSlug?: string;
  poolAddress?: string;
  baseTokenAddress?: string;
  quoteTokenAddress?: string;
}

export interface MarketTickerSnapshot {
  pairId: string;
  venueType: MarketVenueType;
  venueName: string;
  symbol: string;
  networkId?: NetworkId;
  poolAddress?: string;
  lastPrice: number | null;
  change24hPct: number | null;
  high24h: number | null;
  low24h: number | null;
  volume24hUsd: number | null;
  liquidityUsd?: number | null;
  updatedAt: string | null;
  sourceProvider: string;
}

export interface MarketCandlesPayload {
  pair: MarketPairOption;
  timeframe: CandleTimeframe;
  ticker: MarketTickerSnapshot | null;
  candles: OhlcvCandle[];
  streamMode: 'websocket' | 'poll';
}

export function isValidTimeframe(tf: string): tf is CandleTimeframe {
  return (CANDLE_TIMEFRAMES as string[]).includes(tf);
}

export function normalizeUnixMs(ts: number): number {
  if (!Number.isFinite(ts) || ts <= 0) return NaN;
  return ts < 1_000_000_000_000 ? Math.trunc(ts * 1000) : Math.trunc(ts);
}

export function alignTimestampToBucket(ts: number, timeframe: CandleTimeframe): number {
  const ms = normalizeUnixMs(ts);
  if (!Number.isFinite(ms)) return NaN;
  const interval = TIMEFRAME_MS[timeframe];
  if (timeframe === '1w') {
    // Align weekly candles to Monday 00:00:00 UTC (1970-01-01 was Thursday -> +4 days = Monday)
    const mondayEpochOffset = 4 * 24 * 60 * 60_000;
    return Math.floor((ms - mondayEpochOffset) / interval) * interval + mondayEpochOffset;
  }
  return Math.floor(ms / interval) * interval;
}

export function validateAndNormalizeCandle(
  raw: Partial<OhlcvCandle>,
  timeframe?: CandleTimeframe
): OhlcvCandle | null {
  if (
    raw.timestamp === undefined ||
    raw.open === undefined ||
    raw.high === undefined ||
    raw.low === undefined ||
    raw.close === undefined ||
    raw.volume === undefined
  ) {
    return null;
  }

  const ts = timeframe ? alignTimestampToBucket(raw.timestamp, timeframe) : normalizeUnixMs(raw.timestamp);
  const { open, high, low, close, volume } = raw;

  if (
    !Number.isFinite(ts) ||
    ts <= 0 ||
    !Number.isFinite(open) ||
    !Number.isFinite(high) ||
    !Number.isFinite(low) ||
    !Number.isFinite(close) ||
    !Number.isFinite(volume)
  ) {
    return null;
  }

  if (open <= 0 || high <= 0 || low <= 0 || close <= 0 || volume < 0) {
    return null;
  }

  if (high < low || high < Math.max(open, close) || low > Math.min(open, close)) {
    return null;
  }

  return {
    timestamp: ts,
    open,
    high,
    low,
    close,
    volume,
    ...(raw.isClosed !== undefined ? { isClosed: raw.isClosed } : {}),
  };
}

export function normalizeCandleSeries(
  candles: Array<Partial<OhlcvCandle>>,
  timeframe: CandleTimeframe
): OhlcvCandle[] {
  const byBucket = new Map<number, OhlcvCandle>();
  for (const item of candles) {
    const normalized = validateAndNormalizeCandle(item, timeframe);
    if (!normalized) continue;
    byBucket.set(normalized.timestamp, normalized);
  }
  return Array.from(byBucket.values()).sort((a, b) => a.timestamp - b.timestamp);
}

export function mergeCandleBackfill(
  existing: OhlcvCandle[],
  backfill: OhlcvCandle[],
  timeframe: CandleTimeframe
): OhlcvCandle[] {
  const byBucket = new Map<number, OhlcvCandle>();
  for (const c of existing) {
    const norm = validateAndNormalizeCandle(c, timeframe);
    if (norm) byBucket.set(norm.timestamp, norm);
  }
  for (const c of backfill) {
    const norm = validateAndNormalizeCandle(c, timeframe);
    if (!norm) continue;
    const prev = byBucket.get(norm.timestamp);
    if (!prev || norm.isClosed || norm.volume >= prev.volume) {
      byBucket.set(norm.timestamp, norm);
    }
  }
  return Array.from(byBucket.values()).sort((a, b) => a.timestamp - b.timestamp);
}

export interface LiveTickInput {
  timestampMs: number;
  price: number;
  volumeDelta?: number;
  authoritativeCandle?: Partial<OhlcvCandle>;
}

export function applyLiveTradeToCandles(
  candles: OhlcvCandle[],
  tick: LiveTickInput,
  timeframe: CandleTimeframe
): {
  candles: OhlcvCandle[];
  activeCandle: OhlcvCandle | null;
  status: 'updated' | 'created' | 'ignored_stale' | 'invalid';
} {
  if (!Number.isFinite(tick.price) || tick.price <= 0) {
    return { candles, activeCandle: null, status: 'invalid' };
  }
  const bucketTs = alignTimestampToBucket(tick.timestampMs, timeframe);
  if (!Number.isFinite(bucketTs) || bucketTs <= 0) {
    return { candles, activeCandle: null, status: 'invalid' };
  }

  const latest = candles.length > 0 ? candles[candles.length - 1]! : null;
  if (latest && bucketTs < latest.timestamp) {
    return { candles, activeCandle: null, status: 'ignored_stale' };
  }

  // Authoritative exchange kline snapshot (e.g. Binance @kline stream)
  if (tick.authoritativeCandle) {
    const normalizedAuth = validateAndNormalizeCandle(
      {
        timestamp: bucketTs,
        open: tick.authoritativeCandle.open ?? tick.price,
        high: tick.authoritativeCandle.high ?? tick.price,
        low: tick.authoritativeCandle.low ?? tick.price,
        close: tick.authoritativeCandle.close ?? tick.price,
        volume: tick.authoritativeCandle.volume ?? 0,
        isClosed: tick.authoritativeCandle.isClosed,
      },
      timeframe
    );
    if (!normalizedAuth) {
      return { candles, activeCandle: null, status: 'invalid' };
    }
    if (latest && bucketTs === latest.timestamp) {
      const next = [...candles.slice(0, -1), normalizedAuth];
      return { candles: next, activeCandle: normalizedAuth, status: 'updated' };
    }
    const prevClosed = latest ? { ...latest, isClosed: true } : null;
    const next = prevClosed
      ? [...candles.slice(0, -1), prevClosed, normalizedAuth]
      : [normalizedAuth];
    return { candles: next, activeCandle: normalizedAuth, status: 'created' };
  }

  const volDelta =
    tick.volumeDelta !== undefined && Number.isFinite(tick.volumeDelta) && tick.volumeDelta >= 0
      ? tick.volumeDelta
      : 0;

  if (latest && bucketTs === latest.timestamp) {
    const updated: OhlcvCandle = {
      timestamp: latest.timestamp,
      open: latest.open,
      high: Math.max(latest.high, tick.price),
      low: Math.min(latest.low, tick.price),
      close: tick.price,
      volume: latest.volume + volDelta,
      isClosed: false,
    };
    const next = [...candles.slice(0, -1), updated];
    return { candles: next, activeCandle: updated, status: 'updated' };
  }

  const created: OhlcvCandle = {
    timestamp: bucketTs,
    open: tick.price,
    high: tick.price,
    low: tick.price,
    close: tick.price,
    volume: volDelta,
    isClosed: false,
  };
  const next = latest
    ? [...candles.slice(0, -1), { ...latest, isClosed: true }, created]
    : [created];
  return { candles: next, activeCandle: created, status: 'created' };
}

export function aggregateDailyCandlesToWeekly(dailyCandles: OhlcvCandle[]): OhlcvCandle[] {
  const sorted = normalizeCandleSeries(dailyCandles, '1d');
  const groups = new Map<number, OhlcvCandle>();
  for (const c of sorted) {
    const weekTs = alignTimestampToBucket(c.timestamp, '1w');
    const existing = groups.get(weekTs);
    if (!existing) {
      groups.set(weekTs, {
        timestamp: weekTs,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
        isClosed: c.isClosed,
      });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume += c.volume;
    }
  }
  return Array.from(groups.values()).sort((a, b) => a.timestamp - b.timestamp);
}
