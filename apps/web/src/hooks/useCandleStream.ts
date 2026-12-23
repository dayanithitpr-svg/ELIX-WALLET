import { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyLiveTradeToCandles,
  mergeCandleBackfill,
  normalizeCandleSeries,
  type CandleTimeframe,
  type MarketPairOption,
  type MarketTickerSnapshot,
  type OhlcvCandle,
  type StreamConnectionState,
} from '@wallet/shared';
import { apiClient } from '../services/apiClient';
import { formatUserError } from '../utils/presentation';

function resolveWsUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const configuredApi = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';
  if (configuredApi.startsWith('http://') || configuredApi.startsWith('https://')) {
    return configuredApi.replace(/^http/, 'ws').replace(/\/+$/, '') + '/ws';
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

export interface CandleStreamHookResult {
  candles: OhlcvCandle[];
  ticker: MarketTickerSnapshot | null;
  pairMeta: MarketPairOption | null;
  providerName: string | null;
  streamStatus: StreamConnectionState;
  lastUpdated: string | null;
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

export function useCandleStream(
  pairId: string | null,
  timeframe: CandleTimeframe
): CandleStreamHookResult {
  const [candles, setCandles] = useState<OhlcvCandle[]>([]);
  const [ticker, setTicker] = useState<MarketTickerSnapshot | null>(null);
  const [pairMeta, setPairMeta] = useState<MarketPairOption | null>(null);
  const [providerName, setProviderName] = useState<string | null>(null);
  const [streamStatus, setStreamStatus] = useState<StreamConnectionState>('RECONNECTING');
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const lastMessageAtRef = useRef<number>(0);
  const reconnectAttemptRef = useRef<number>(0);
  const mountedRef = useRef<boolean>(true);

  const fetchHistorical = useCallback(
    async (isBackfill = false) => {
      if (!pairId) {
        setCandles([]);
        setTicker(null);
        setPairMeta(null);
        setLoading(false);
        setStreamStatus('OFFLINE');
        return;
      }
      if (!isBackfill) {
        setLoading(true);
        setError(null);
      }
      try {
        const res = await apiClient.getMarketCandles(pairId, timeframe, 160);
        if (!mountedRef.current) return;
        if (res.status === 'ok' && res.data) {
          const normalized = normalizeCandleSeries(res.data.candles, timeframe);
          setCandles((prev) =>
            isBackfill && prev.length > 0
              ? mergeCandleBackfill(prev, normalized, timeframe)
              : normalized
          );
          setTicker(res.data.ticker);
          setPairMeta(res.data.pair);
          setProviderName(res.provider);
          setLastUpdated(res.lastUpdated ?? new Date().toISOString());
          lastMessageAtRef.current = Date.now();
          setError(null);
          setStreamStatus((curr) => (curr === 'RECONNECTING' ? 'LIVE' : curr));
        } else {
          if (!isBackfill) {
            setCandles([]);
            setTicker(null);
          }
          setProviderName(res.provider ?? null);
          setStreamStatus(res.status === 'rate_limited' ? 'DELAYED' : 'OFFLINE');
          setError(
            formatUserError(
              res.message ?? 'Market candlestick data is temporarily unavailable.'
            )
          );
        }
      } catch (err) {
        if (!mountedRef.current) return;
        setStreamStatus('OFFLINE');
        setError(formatUserError(err, 'Unable to load market candlestick history.'));
      } finally {
        if (mountedRef.current && !isBackfill) {
          setLoading(false);
        }
      }
    },
    [pairId, timeframe]
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    void fetchHistorical(false);
  }, [fetchHistorical]);

  useEffect(() => {
    if (!pairId || typeof WebSocket === 'undefined') return;

    const wsUrl = resolveWsUrl();
    if (!wsUrl) return;

    let socket: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let staleTimer: ReturnType<typeof setInterval> | null = null;
    let cancelled = false;

    const connect = () => {
      if (cancelled) return;
      try {
        socket = new WebSocket(wsUrl);
      } catch {
        setStreamStatus('OFFLINE');
        return;
      }

      socket.onopen = () => {
        if (cancelled || !socket) return;
        const wasReconnect = reconnectAttemptRef.current > 0;
        reconnectAttemptRef.current = 0;
        lastMessageAtRef.current = Date.now();
        socket.send(
          JSON.stringify({
            type: 'subscribe_candles',
            pairId,
            timeframe,
          })
        );
        if (wasReconnect) {
          void fetchHistorical(true);
        }
      };

      socket.onmessage = (evt) => {
        if (cancelled) return;
        let payload: {
          event?: string;
          pairId?: string;
          timeframe?: string;
          candle?: OhlcvCandle;
          candles?: OhlcvCandle[];
          ticker?: MarketTickerSnapshot | null;
          status?: StreamConnectionState;
          ts?: string;
        };
        try {
          payload = JSON.parse(String(evt.data));
        } catch {
          return;
        }

        if (payload.pairId && payload.pairId !== pairId) return;
        if (payload.timeframe && payload.timeframe !== timeframe) return;

        lastMessageAtRef.current = Date.now();

        if (payload.event === 'stream_status' && payload.status) {
          setStreamStatus(payload.status);
          return;
        }

        if (payload.event === 'candles_backfill' && Array.isArray(payload.candles)) {
          const incoming = normalizeCandleSeries(payload.candles, timeframe);
          if (incoming.length > 0) {
            setCandles((prev) =>
              prev.length > 0 ? mergeCandleBackfill(prev, incoming, timeframe) : incoming
            );
          }
          if (payload.ticker) setTicker(payload.ticker);
          if (payload.ts) setLastUpdated(payload.ts);
          setStreamStatus('LIVE');
          return;
        }

        if (payload.event === 'candle_update' && payload.candle) {
          const liveCandle = payload.candle;
          setCandles((prev) => {
            const res = applyLiveTradeToCandles(
              prev,
              {
                timestampMs: liveCandle.timestamp,
                price: liveCandle.close,
                authoritativeCandle: liveCandle,
              },
              timeframe
            );
            return res.candles;
          });
          if (payload.ticker) {
            setTicker(payload.ticker);
          } else {
            setTicker((prevTicker) =>
              prevTicker
                ? {
                    ...prevTicker,
                    lastPrice: liveCandle.close,
                    updatedAt: payload.ts ?? new Date().toISOString(),
                  }
                : prevTicker
            );
          }
          setLastUpdated(payload.ts ?? new Date().toISOString());
          setStreamStatus(payload.status ?? 'LIVE');
        }
      };

      socket.onclose = () => {
        if (cancelled) return;
        setStreamStatus('RECONNECTING');
        const attempt = reconnectAttemptRef.current;
        reconnectAttemptRef.current += 1;
        const delay = [1000, 2000, 5000, 10_000][Math.min(attempt, 3)] ?? 10_000;
        reconnectTimer = setTimeout(connect, delay);
      };

      socket.onerror = () => {
        if (!cancelled) {
          setStreamStatus('RECONNECTING');
        }
      };
    };

    connect();

    staleTimer = setInterval(() => {
      if (lastMessageAtRef.current > 0 && Date.now() - lastMessageAtRef.current > 35_000) {
        setStreamStatus((curr) => (curr === 'LIVE' ? 'DELAYED' : curr));
      }
    }, 10_000);

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (staleTimer) clearInterval(staleTimer);
      if (socket && socket.readyState === WebSocket.OPEN) {
        try {
          socket.send(JSON.stringify({ type: 'unsubscribe_candles', pairId, timeframe }));
        } catch {
          // Ignore cleanup errors
        }
      }
      socket?.close();
    };
  }, [pairId, timeframe, fetchHistorical]);

  return {
    candles,
    ticker,
    pairMeta,
    providerName,
    streamStatus,
    lastUpdated,
    loading,
    error,
    refresh: () => void fetchHistorical(false),
  };
}
