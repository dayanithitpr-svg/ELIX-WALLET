import { WebSocket } from 'ws';
import {
  applyLiveTradeToCandles,
  mergeCandleBackfill,
  type CandleTimeframe,
  type MarketPairOption,
  type MarketTickerSnapshot,
  type OhlcvCandle,
  type StreamConnectionState,
} from '@wallet/shared';
import type { MarketService } from './marketService.js';
import { logger } from '../utils/logger.js';

export interface UpstreamWsLike {
  readyState: number;
  on(event: 'open', listener: () => void): void;
  on(event: 'message', listener: (data: WebSocket.RawData) => void): void;
  on(event: 'close', listener: () => void): void;
  on(event: 'error', listener: (err: Error) => void): void;
  close(): void;
}

export type WsStreamFactory = (url: string) => UpstreamWsLike;

interface StreamChannel {
  key: string;
  pair: MarketPairOption;
  timeframe: CandleTimeframe;
  subscribers: Set<WebSocket>;
  candles: OhlcvCandle[];
  ticker: MarketTickerSnapshot | null;
  state: StreamConnectionState;
  lastEventAt: number;
  upstreamWs: UpstreamWsLike | null;
  reconnectTimer: NodeJS.Timeout | null;
  pollTimer: NodeJS.Timeout | null;
  watchdogTimer: NodeJS.Timeout | null;
  reconnectAttempt: number;
  consecutiveFailures: number;
  lastKlineKey: string | null;
  closed: boolean;
}

const BACKOFF_DELAYS_MS = [1000, 2000, 5000, 15_000];
const DEX_POLL_INTERVAL_MS = 15_000;
const STALE_CEX_MS = 25_000;
const STALE_DEX_MS = 40_000;

export class CandleStreamManager {
  private readonly channels = new Map<string, StreamChannel>();

  constructor(
    private readonly marketService: MarketService,
    private readonly wsFactory: WsStreamFactory = (url) => new WebSocket(url)
  ) {}

  private makeKey(pairId: string, timeframe: CandleTimeframe): string {
    return `${pairId}::${timeframe}`;
  }

  getActiveChannelCount(): number {
    return this.channels.size;
  }

  getSubscriberCount(pairId: string, timeframe: CandleTimeframe): number {
    return this.channels.get(this.makeKey(pairId, timeframe))?.subscribers.size ?? 0;
  }

  async subscribe(client: WebSocket, pair: MarketPairOption, timeframe: CandleTimeframe): Promise<void> {
    const key = this.makeKey(pair.id, timeframe);
    let channel = this.channels.get(key);
    const isNew = !channel;

    if (!channel) {
      channel = {
        key,
        pair,
        timeframe,
        subscribers: new Set(),
        candles: [],
        ticker: null,
        state: 'RECONNECTING',
        lastEventAt: 0,
        upstreamWs: null,
        reconnectTimer: null,
        pollTimer: null,
        watchdogTimer: null,
        reconnectAttempt: 0,
        consecutiveFailures: 0,
        lastKlineKey: null,
        closed: false,
      };
      this.channels.set(key, channel);
    }

    channel.subscribers.add(client);

    if (isNew) {
      await this.initializeChannel(channel);
    }

    if (channel.closed || !channel.subscribers.has(client)) {
      return;
    }

    // Send immediate snapshot status to newly attached subscriber
    this.sendToClient(client, {
      event: 'stream_status',
      pairId: pair.id,
      timeframe,
      status: channel.state,
      ts: new Date().toISOString(),
    });
    if (channel.candles.length > 0) {
      this.sendToClient(client, {
        event: 'candles_backfill',
        pairId: pair.id,
        timeframe,
        candles: channel.candles,
        ticker: channel.ticker,
        ts: new Date().toISOString(),
      });
    }
  }

  unsubscribe(client: WebSocket, pairId?: string, timeframe?: CandleTimeframe): void {
    if (pairId && timeframe) {
      const key = this.makeKey(pairId, timeframe);
      const ch = this.channels.get(key);
      if (ch) {
        ch.subscribers.delete(client);
        if (ch.subscribers.size === 0) {
          this.teardownChannel(ch);
        }
      }
      return;
    }

    for (const ch of this.channels.values()) {
      ch.subscribers.delete(client);
      if (ch.subscribers.size === 0) {
        this.teardownChannel(ch);
      }
    }
  }

  closeAll(): void {
    for (const ch of Array.from(this.channels.values())) {
      this.teardownChannel(ch);
    }
  }

  private async initializeChannel(channel: StreamChannel): Promise<void> {
    await this.backfillChannel(channel, false);
    if (channel.closed || channel.subscribers.size === 0) {
      // Wait for caller to add the initial subscriber before opening upstream?
      // `subscribe` awaits `initializeChannel` before adding client? Wait: add client earlier or guard below.
    }
    this.startWatchdog(channel);
    if (channel.pair.venueType === 'cex') {
      this.connectBinanceUpstream(channel);
    } else {
      this.startDexPolling(channel);
    }
  }

  private async backfillChannel(channel: StreamChannel, broadcast: boolean): Promise<boolean> {
    const res = await this.marketService.getCandles({
      pairId: channel.pair.id,
      timeframe: channel.timeframe,
      bypassCache: broadcast,
    });
    if (res.status === 'ok' && res.data) {
      channel.candles = mergeCandleBackfill(channel.candles, res.data.candles, channel.timeframe);
      if (res.data.ticker) {
        channel.ticker = res.data.ticker;
      }
      channel.lastEventAt = Date.now();
      channel.consecutiveFailures = 0;
      if (broadcast) {
        this.broadcastToChannel(channel, {
          event: 'candles_backfill',
          pairId: channel.pair.id,
          timeframe: channel.timeframe,
          candles: channel.candles,
          ticker: channel.ticker,
          ts: new Date().toISOString(),
        });
      }
      return true;
    }
    return false;
  }

  private connectBinanceUpstream(channel: StreamChannel): void {
    if (channel.closed) return;
    if (channel.upstreamWs) {
      try {
        channel.upstreamWs.close();
      } catch {
        // Ignore close error
      }
      channel.upstreamWs = null;
    }

    const rawSymbol = (channel.pair.exchangeSymbol ?? channel.pair.symbol.replace('/', '')).toLowerCase();
    const wsBase = (process.env.BINANCE_WS_BASE_URL ?? 'wss://stream.binance.com:9443').replace(/\/+$/, '');
    const url = `${wsBase}/ws/${rawSymbol}@kline_${channel.timeframe}`;

    let ws: UpstreamWsLike;
    try {
      ws = this.wsFactory(url);
    } catch {
      this.scheduleReconnect(channel);
      return;
    }

    channel.upstreamWs = ws;

    ws.on('open', () => {
      if (channel.closed || channel.upstreamWs !== ws) return;
      const wasReconnect = channel.reconnectAttempt > 0;
      channel.reconnectAttempt = 0;
      channel.consecutiveFailures = 0;
      channel.lastEventAt = Date.now();
      this.setChannelState(channel, 'LIVE');

      if (wasReconnect) {
        void this.backfillChannel(channel, true);
      }
    });

    ws.on('message', (raw) => {
      if (channel.closed || channel.upstreamWs !== ws) return;
      this.handleBinanceKlineMessage(channel, raw.toString());
    });

    ws.on('error', (err) => {
      logger.warn('Binance upstream WS error', {
        pairId: channel.pair.id,
        timeframe: channel.timeframe,
        error: err.message,
      });
    });

    ws.on('close', () => {
      if (channel.closed || channel.upstreamWs !== ws) return;
      channel.upstreamWs = null;
      this.setChannelState(channel, 'RECONNECTING');
      this.scheduleReconnect(channel);
    });
  }

  /**
   * Exposed cleanly for deterministic unit tests of duplicate, out-of-order,
   * forming-candle update, and bucket-rollover handling.
   */
  handleBinanceKlineMessage(channel: StreamChannel, rawJson: string): void {
    let parsed: {
      e?: string;
      E?: number;
      k?: {
        t?: number;
        o?: string;
        h?: string;
        l?: string;
        c?: string;
        v?: string;
        x?: boolean;
      };
    };
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      return;
    }

    if (parsed.e !== 'kline' || !parsed.k) return;
    const k = parsed.k;
    const open = Number(k.o);
    const high = Number(k.h);
    const low = Number(k.l);
    const close = Number(k.c);
    const volume = Number(k.v);
    const tsMs = Number(k.t);
    const isClosed = Boolean(k.x);

    // Deduplicate exact repeated kline snapshots
    const klineKey = `${tsMs}:${open}:${high}:${low}:${close}:${volume}:${isClosed}`;
    if (channel.lastKlineKey === klineKey) return;

    const applied = applyLiveTradeToCandles(
      channel.candles,
      {
        timestampMs: tsMs,
        price: close,
        authoritativeCandle: {
          timestamp: tsMs,
          open,
          high,
          low,
          close,
          volume,
          isClosed,
        },
      },
      channel.timeframe
    );

    if (applied.status === 'invalid' || applied.status === 'ignored_stale' || !applied.activeCandle) {
      return;
    }

    channel.lastKlineKey = klineKey;
    channel.candles = applied.candles;
    channel.lastEventAt = Date.now();
    channel.state = 'LIVE';

    if (channel.ticker) {
      channel.ticker = {
        ...channel.ticker,
        lastPrice: close,
        updatedAt: new Date().toISOString(),
      };
    }

    this.broadcastToChannel(channel, {
      event: 'candle_update',
      pairId: channel.pair.id,
      timeframe: channel.timeframe,
      candle: applied.activeCandle,
      ticker: channel.ticker,
      status: 'LIVE',
      ts: new Date().toISOString(),
    });
  }

  private scheduleReconnect(channel: StreamChannel): void {
    if (channel.closed || channel.reconnectTimer) return;
    const delay =
      BACKOFF_DELAYS_MS[Math.min(channel.reconnectAttempt, BACKOFF_DELAYS_MS.length - 1)] ?? 15_000;
    channel.reconnectAttempt += 1;
    channel.consecutiveFailures += 1;
    if (channel.consecutiveFailures >= 4) {
      this.setChannelState(channel, 'OFFLINE');
    }

    channel.reconnectTimer = setTimeout(() => {
      channel.reconnectTimer = null;
      if (!channel.closed && channel.subscribers.size > 0) {
        this.connectBinanceUpstream(channel);
      }
    }, delay);
    channel.reconnectTimer.unref();
  }

  private startDexPolling(channel: StreamChannel): void {
    if (channel.closed) return;
    this.setChannelState(channel, channel.candles.length > 0 ? 'LIVE' : 'DELAYED');

    channel.pollTimer = setInterval(async () => {
      if (channel.closed || channel.subscribers.size === 0) return;
      const tickerRes = await this.marketService.getPairTicker(channel.pair.id);
      if (tickerRes.status === 'ok' && tickerRes.data && tickerRes.data.lastPrice !== null) {
        channel.ticker = tickerRes.data;
        channel.consecutiveFailures = 0;
        channel.lastEventAt = Date.now();

        const applied = applyLiveTradeToCandles(
          channel.candles,
          {
            timestampMs: Date.now(),
            price: tickerRes.data.lastPrice,
            volumeDelta: 0,
          },
          channel.timeframe
        );
        if (applied.activeCandle) {
          channel.candles = applied.candles;
          this.setChannelState(channel, 'LIVE');
          this.broadcastToChannel(channel, {
            event: 'candle_update',
            pairId: channel.pair.id,
            timeframe: channel.timeframe,
            candle: applied.activeCandle,
            ticker: channel.ticker,
            status: 'LIVE',
            ts: new Date().toISOString(),
          });
        }
      } else {
        channel.consecutiveFailures += 1;
        this.setChannelState(channel, channel.consecutiveFailures >= 3 ? 'OFFLINE' : 'DELAYED');
      }
    }, DEX_POLL_INTERVAL_MS);
    channel.pollTimer.unref();
  }

  private startWatchdog(channel: StreamChannel): void {
    channel.watchdogTimer = setInterval(() => {
      if (channel.closed || channel.lastEventAt === 0) return;
      const staleMs = channel.pair.venueType === 'cex' ? STALE_CEX_MS : STALE_DEX_MS;
      if (channel.state === 'LIVE' && Date.now() - channel.lastEventAt > staleMs) {
        this.setChannelState(channel, 'DELAYED');
      }
    }, 10_000);
    channel.watchdogTimer.unref();
  }

  private setChannelState(channel: StreamChannel, next: StreamConnectionState): void {
    if (channel.state === next) return;
    channel.state = next;
    this.broadcastToChannel(channel, {
      event: 'stream_status',
      pairId: channel.pair.id,
      timeframe: channel.timeframe,
      status: next,
      ts: new Date().toISOString(),
    });
  }

  private teardownChannel(channel: StreamChannel): void {
    channel.closed = true;
    if (channel.reconnectTimer) {
      clearTimeout(channel.reconnectTimer);
      channel.reconnectTimer = null;
    }
    if (channel.pollTimer) {
      clearInterval(channel.pollTimer);
      channel.pollTimer = null;
    }
    if (channel.watchdogTimer) {
      clearInterval(channel.watchdogTimer);
      channel.watchdogTimer = null;
    }
    if (channel.upstreamWs) {
      try {
        channel.upstreamWs.close();
      } catch {
        // Ignore close error
      }
      channel.upstreamWs = null;
    }
    this.channels.delete(channel.key);
  }

  private broadcastToChannel(channel: StreamChannel, payload: unknown): void {
    const serialized = JSON.stringify(payload);
    for (const client of channel.subscribers) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(serialized);
      }
    }
  }

  private sendToClient(client: WebSocket, payload: unknown): void {
    if (client.readyState === WebSocket.OPEN) {
      client.send(JSON.stringify(payload));
    }
  }
}
