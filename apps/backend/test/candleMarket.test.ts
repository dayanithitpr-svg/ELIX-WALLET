import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { WebSocket } from 'ws';
import {
  applyLiveTradeToCandles,
  mergeCandleBackfill,
  normalizeCandleSeries,
  type OhlcvCandle,
} from '@wallet/shared';
import { createBackendApp } from '../src/app.js';
import {
  parseBinanceKlines,
  parseGeckoTerminalOhlcv,
  resolveMarketPair,
} from '../src/services/candleProviders.js';
import {
  CandleStreamManager,
  type UpstreamWsLike,
} from '../src/services/candleStreamManager.js';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

class MockUpstreamSocket extends EventEmitter implements UpstreamWsLike {
  readyState = WebSocket.OPEN;
  closed = false;

  close(): void {
    this.closed = true;
    this.readyState = WebSocket.CLOSED;
  }

  emitJson(payload: unknown): void {
    this.emit('message', Buffer.from(JSON.stringify(payload)));
  }

  simulateDrop(): void {
    this.readyState = WebSocket.CLOSED;
    this.emit('close');
  }
}

function createMockClientSocket() {
  const sent: Array<Record<string, any>> = [];
  const socket = {
    readyState: WebSocket.OPEN,
    send: vi.fn((raw: string) => {
      sent.push(JSON.parse(raw));
    }),
  } as unknown as WebSocket;
  return { socket, sent };
}

describe('Real-time CEX & DEX Candlestick Engine and Market APIs', () => {
  it('parses valid Binance & GeckoTerminal OHLCV responses and rejects corrupted candles', () => {
    const binanceRows = [
      [1700000040000, '84000.0', '84500.0', '83900.0', '84300.0', '125.5', 1700000099999],
      // Invalid candle where high < low must be dropped without throwing
      [1700000100000, '84300.0', '83000.0', '84500.0', '84100.0', '50.0', 1700000159999],
      [1700000160000, '84300.0', '84600.0', '84200.0', '84550.0', '88.2', 1700000219999],
    ];
    const parsedCex = parseBinanceKlines(binanceRows, '1m');
    expect(parsedCex).toHaveLength(2);
    expect(parsedCex[0]).toMatchObject({
      open: 84000,
      high: 84500,
      low: 83900,
      close: 84300,
      volume: 125.5,
      isClosed: true,
    });
    expect(parsedCex[1]?.isClosed).toBe(false);

    // GeckoTerminal uses Unix seconds & supports daily -> weekly aggregation
    const day1Sec = Math.floor(Date.UTC(2026, 11, 14, 0, 0, 0) / 1000); // Monday
    const day2Sec = Math.floor(Date.UTC(2026, 11, 15, 0, 0, 0) / 1000); // Tuesday
    const parsedDexWeekly = parseGeckoTerminalOhlcv(
      {
        data: {
          attributes: {
            ohlcv_list: [
              [day1Sec, 3200, 3300, 3150, 3280, 10000],
              [day2Sec, 3280, 3400, 3250, 3390, 15000],
            ],
          },
        },
      },
      '1w'
    );
    expect(parsedDexWeekly).toHaveLength(1);
    expect(parsedDexWeekly[0]).toMatchObject({
      open: 3200,
      high: 3400,
      low: 3150,
      close: 3390,
      volume: 25000,
    });
  });

  it('updates forming candle within timeframe, creates new candle on boundary rollover, and ignores stale/out-of-order ticks', () => {
    const baseBucket = 1_700_000_040_000; // aligned to 1m (60_000ms * 28333334)
    const initial: OhlcvCandle[] = normalizeCandleSeries(
      [
        {
          timestamp: baseBucket,
          open: 100,
          high: 102,
          low: 99,
          close: 101,
          volume: 10,
          isClosed: false,
        },
      ],
      '1m'
    );

    // Trade inside same 1m bucket updates high, close, and volume
    const inBucket = applyLiveTradeToCandles(
      initial,
      { timestampMs: baseBucket + 25_000, price: 104, volumeDelta: 4 },
      '1m'
    );
    expect(inBucket.status).toBe('updated');
    expect(inBucket.candles).toHaveLength(1);
    expect(inBucket.activeCandle).toMatchObject({
      timestamp: baseBucket,
      open: 100,
      high: 104,
      low: 99,
      close: 104,
      volume: 14,
      isClosed: false,
    });

    // Out-of-order tick from earlier candle is ignored cleanly
    const stale = applyLiveTradeToCandles(
      inBucket.candles,
      { timestampMs: baseBucket - 60_000, price: 90, volumeDelta: 5 },
      '1m'
    );
    expect(stale.status).toBe('ignored_stale');
    expect(stale.candles).toHaveLength(1);

    // Trade in next 1m bucket marks prior candle closed and opens new candle
    const nextBucketTs = baseBucket + 60_000;
    const rollover = applyLiveTradeToCandles(
      inBucket.candles,
      { timestampMs: nextBucketTs + 1_000, price: 103.5, volumeDelta: 2 },
      '1m'
    );
    expect(rollover.status).toBe('created');
    expect(rollover.candles).toHaveLength(2);
    expect(rollover.candles[0]?.isClosed).toBe(true);
    expect(rollover.candles[1]).toMatchObject({
      timestamp: nextBucketTs,
      open: 103.5,
      high: 103.5,
      low: 103.5,
      close: 103.5,
      volume: 2,
      isClosed: false,
    });
  });

  it('merges missed candles cleanly on reconnect backfill without synthesizing artificial gap bars', () => {
    const t0 = 1_700_000_040_000;
    const existing: OhlcvCandle[] = [
      { timestamp: t0, open: 100, high: 101, low: 99, close: 100.5, volume: 5, isClosed: true },
      { timestamp: t0 + 180_000, open: 102, high: 103, low: 101, close: 102.5, volume: 3, isClosed: false },
    ];
    const backfill: OhlcvCandle[] = [
      { timestamp: t0 + 60_000, open: 100.5, high: 102, low: 100, close: 101.5, volume: 7, isClosed: true },
      { timestamp: t0 + 180_000, open: 102, high: 103.5, low: 101, close: 103, volume: 9, isClosed: true },
    ];

    const merged = mergeCandleBackfill(existing, backfill, '1m');
    // Note t0 + 120_000 had no data -> NOT fabricated!
    expect(merged.map((c) => c.timestamp)).toEqual([t0, t0 + 60_000, t0 + 180_000]);
    expect(merged[2]).toMatchObject({ high: 103.5, close: 103, volume: 9, isClosed: true });
  });

  it('shares one upstream WebSocket across multiple subscribers, deduplicates klines, reconnects and backfills', async () => {
    vi.useFakeTimers();
    const ctx = createBackendApp({
      nodeEnv: 'test',
      databaseUrl: '',
      redisUrl: '',
      rpc: {},
    });

    const b1 = 1_700_000_040_000;
    const b2 = b1 + 60_000;
    let restCallCount = 0;

    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes('/api/v3/klines')) {
        restCallCount += 1;
        const rows =
          restCallCount === 1
            ? [[b1, '84000', '84100', '83950', '84050', '10', b1 + 59999]]
            : [
                [b1, '84000', '84100', '83950', '84050', '10', b1 + 59999],
                [b2, '84050', '84250', '84000', '84200', '22', b2 + 59999],
              ];
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      if (url.includes('/api/v3/ticker/24hr')) {
        return new Response(
          JSON.stringify({
            symbol: 'BTCUSDT',
            lastPrice: '84050',
            priceChangePercent: '1.25',
            highPrice: '85000',
            lowPrice: '83000',
            quoteVolume: '125000000',
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const createdSockets: MockUpstreamSocket[] = [];
    const manager = new CandleStreamManager(ctx.marketService, () => {
      const sock = new MockUpstreamSocket();
      createdSockets.push(sock);
      return sock;
    });

    const pair = resolveMarketPair('binance:BTCUSDT')!;
    const clientA = createMockClientSocket();
    const clientB = createMockClientSocket();

    await manager.subscribe(clientA.socket, pair, '1m');
    await manager.subscribe(clientB.socket, pair, '1m');

    // Only ONE upstream WebSocket opened for both frontend clients
    expect(createdSockets).toHaveLength(1);
    expect(manager.getSubscriberCount(pair.id, '1m')).toBe(2);

    const upstream1 = createdSockets[0]!;
    upstream1.emit('open');

    // Live kline update reaches both clients
    const livePayload = JSON.stringify({
      e: 'kline',
      k: { t: b1, o: '84000', h: '84180', l: '83950', c: '84150', v: '15', x: false },
    });
    upstream1.emit('message', Buffer.from(livePayload));
    // Duplicate identical kline should NOT trigger a second broadcast
    upstream1.emit('message', Buffer.from(livePayload));

    const clientAUpdates = clientA.sent.filter((m) => m.event === 'candle_update');
    const clientBUpdates = clientB.sent.filter((m) => m.event === 'candle_update');
    expect(clientAUpdates).toHaveLength(1);
    expect(clientBUpdates).toHaveLength(1);
    expect(clientAUpdates[0]!.candle.close).toBe(84150);

    // Out-of-order kline earlier than active bucket must be ignored
    upstream1.emitJson({
      e: 'kline',
      k: { t: b1 - 60_000, o: '83000', h: '83100', l: '82900', c: '83050', v: '5', x: true },
    });
    expect(clientA.sent.filter((m) => m.event === 'candle_update')).toHaveLength(1);

    // Upstream drop -> RECONNECTING status -> reconnects & triggers REST backfill
    upstream1.simulateDrop();
    expect(
      clientA.sent.some((m) => m.event === 'stream_status' && m.status === 'RECONNECTING')
    ).toBe(true);

    await vi.advanceTimersByTimeAsync(1100);
    expect(createdSockets).toHaveLength(2);
    const upstream2 = createdSockets[1]!;
    upstream2.emit('open');

    // Allow async backfill promise to resolve
    await vi.advanceTimersByTimeAsync(50);

    const backfills = clientA.sent.filter((m) => m.event === 'candles_backfill');
    expect(backfills.length).toBeGreaterThanOrEqual(2);
    const latestBackfill = backfills[backfills.length - 1]!;
    expect(latestBackfill.candles.map((c: OhlcvCandle) => c.timestamp)).toContain(b2);

    // Unsubscribe cleans up upstream WS cleanly
    manager.unsubscribe(clientA.socket);
    expect(manager.getActiveChannelCount()).toBe(1);
    manager.unsubscribe(clientB.socket);
    expect(manager.getActiveChannelCount()).toBe(0);
    expect(upstream2.closed).toBe(true);

    vi.useRealTimers();
  });

  it('serves CEX & DEX pairs separately, caches candles, and returns honest unavailable state without fake data', async () => {
    const ctx = createBackendApp({
      nodeEnv: 'test',
      databaseUrl: '',
      redisUrl: '',
      rpc: {},
    });

    const cexPairsRes = await request(ctx.app).get('/api/market/pairs?venue=cex');
    expect(cexPairsRes.status).toBe(200);
    expect(cexPairsRes.body.pairs.some((p: { id: string; venueType: string }) => p.id === 'binance:BTCUSDT' && p.venueType === 'cex')).toBe(true);

    const dexPairsRes = await request(ctx.app).get('/api/market/pairs?venue=dex&networkId=arbitrum');
    expect(dexPairsRes.status).toBe(200);
    expect(
      dexPairsRes.body.pairs.every(
        (p: { venueType: string; networkId: string; poolAddress?: string }) =>
          p.venueType === 'dex' && p.networkId === 'arbitrum' && Boolean(p.poolAddress)
      )
    ).toBe(true);

    // Invalid timeframe returns 400 cleanly
    const badTfRes = await request(ctx.app).get('/api/market/candles?pairId=binance:BTCUSDT&timeframe=99m');
    expect(badTfRes.status).toBe(400);
    expect(badTfRes.body.error).toBe('INVALID_TIMEFRAME');

    // DEX candles + caching verification
    let geckoCalls = 0;
    const sec1 = Math.floor(1_700_000_040_000 / 1000);
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes('/ohlcv/')) {
        geckoCalls += 1;
        return new Response(
          JSON.stringify({
            data: { attributes: { ohlcv_list: [[sec1, 3100, 3120, 3080, 3110, 42000]] } },
            meta: { base: { symbol: 'WETH' }, quote: { symbol: 'USDC' } },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/pools/')) {
        return new Response(
          JSON.stringify({
            data: {
              attributes: {
                base_token_price_usd: '3110.50',
                price_change_percentage: { h24: '2.45' },
                volume_usd: { h24: '89000000' },
                reserve_in_usd: '240000000',
              },
              relationships: { dex: { data: { id: 'uniswap_v3' } } },
            },
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const arbPoolId = 'dex:arbitrum:0xc6962004f452be9203591991d15f6b388e09e8d0';
    const firstDex = await request(ctx.app).get(
      `/api/market/candles?pairId=${encodeURIComponent(arbPoolId)}&timeframe=15m`
    );
    expect(firstDex.status).toBe(200);
    expect(firstDex.body.status).toBe('ok');
    expect(firstDex.body.data.pair.networkId).toBe('arbitrum');
    expect(firstDex.body.data.ticker.liquidityUsd).toBe(240000000);
    expect(geckoCalls).toBe(1);

    // Repeat call uses cache without extra upstream hit
    const cachedDex = await request(ctx.app).get(
      `/api/market/candles?pairId=${encodeURIComponent(arbPoolId)}&timeframe=15m`
    );
    expect(cachedDex.status).toBe(200);
    expect(geckoCalls).toBe(1);

    // When upstream fails/rate-limits, returns data_unavailable / rate_limited and NEVER fabricates candles
    globalThis.fetch = vi.fn(async () => new Response('Rate limited', { status: 429 })) as typeof fetch;
    const rateLimited = await request(ctx.app).get(
      '/api/market/candles?pairId=binance:ETHUSDT&timeframe=5m'
    );
    expect(rateLimited.status).toBe(200);
    expect(rateLimited.body.status).toBe('rate_limited');
    expect(rateLimited.body.data).toBeNull();
  });
});
