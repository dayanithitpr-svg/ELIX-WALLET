import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeJitteredBackoffMs,
  computeNextPollDelayMs,
  subscribeWalletWs,
} from '../src/hooks/useWalletData.js';
import { isSwapQuoteExpired } from '../src/screens/MarketTradeScreens.js';

const originalWebSocket = globalThis.WebSocket;
const originalWindow = globalThis.window;

afterEach(() => {
  globalThis.WebSocket = originalWebSocket;
  globalThis.window = originalWindow;
  vi.restoreAllMocks();
});

describe('Phase 10 — Backoff Jitter, Quote Expiry & Shared WebSocket Cleanup', () => {
  it('computes exact base/exponential backoff and adds bounded jitter on retries', () => {
    expect(computeNextPollDelayMs(10_000, 0)).toBe(10_000);
    expect(computeNextPollDelayMs(10_000, 2)).toBe(40_000);

    expect(computeJitteredBackoffMs(10_000, 0)).toBe(10_000);
    const spyRand = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    // base 10_000 * 2^1 = 20_000; jitter = 20_000 * 0.15 * 0.5 = 1_500 -> 21_500
    expect(computeJitteredBackoffMs(10_000, 1)).toBe(21_500);
    expect(spyRand).toHaveBeenCalled();
  });

  it('detects stale swap quotes past the 30-second validity window', () => {
    const baseMs = Date.UTC(2026, 11, 22, 6, 0, 0);
    const freshIso = new Date(baseMs - 10_000).toISOString();
    const expiredIso = new Date(baseMs - 31_000).toISOString();

    expect(isSwapQuoteExpired(freshIso, baseMs)).toBe(false);
    expect(isSwapQuoteExpired(expiredIso, baseMs)).toBe(true);
    expect(isSwapQuoteExpired(null, baseMs)).toBe(true);
    expect(isSwapQuoteExpired('invalid-date', baseMs)).toBe(true);
  });

  it('shares a single WebSocket across subscribers and closes cleanly when last subscriber unsubscribes', () => {
    const instances: Array<{ readyState: number; close: ReturnType<typeof vi.fn> }> = [];
    class MockWebSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      close = vi.fn(() => {
        this.readyState = 3;
      });
      constructor(_url: string) {
        instances.push(this);
      }
    }

    (globalThis as unknown as { WebSocket: unknown }).WebSocket = MockWebSocket;
    (globalThis as unknown as { window: unknown }).window = {
      location: { protocol: 'http:', host: 'localhost:5173' },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };

    const unsub1 = subscribeWalletWs(vi.fn());
    const unsub2 = subscribeWalletWs(vi.fn());

    // Only one shared socket should be opened
    expect(instances).toHaveLength(1);

    // Unsubscribing first listener must keep shared socket alive
    unsub1();
    expect(instances[0]!.close).not.toHaveBeenCalled();

    // Unsubscribing final listener closes shared socket cleanly
    unsub2();
    expect(instances[0]!.close).toHaveBeenCalledTimes(1);
  });
});
