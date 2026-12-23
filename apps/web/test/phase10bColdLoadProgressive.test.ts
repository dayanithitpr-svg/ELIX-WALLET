import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildProgressivePortfolioSummary,
  clearWalletDataCaches,
  invalidateNetworkBalanceCache,
  prioritizeNetworkTargets,
} from '../src/hooks/useWalletData.js';

const originalLocalStorage = (globalThis as { localStorage?: Storage }).localStorage;

afterEach(() => {
  clearWalletDataCaches();
  if (originalLocalStorage) {
    (globalThis as { localStorage?: Storage }).localStorage = originalLocalStorage;
  } else {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  }
  vi.restoreAllMocks();
});

function installMemoryStorage() {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: Storage }).localStorage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };
  return store;
}

describe('Phase 10B — Persistent SWR Cache, Progressive Multi-Network Portfolio & Priority Ordering', () => {
  it('prioritizes active network and testnets before secondary mainnets', () => {
    const unordered = [
      { networkId: 'polygon' as const, address: '0x1' },
      { networkId: 'arbitrum' as const, address: '0x1' },
      { networkId: 'sepolia' as const, address: '0x1' },
      { networkId: 'bitcoin-testnet' as const, address: 'tb1q1' },
      { networkId: 'bsc' as const, address: '0x1' },
    ];
    const ordered = prioritizeNetworkTargets(unordered, 'arbitrum');
    expect(ordered.map((t) => t.networkId)).toEqual([
      'arbitrum',
      'sepolia',
      'bitcoin-testnet',
      'polygon',
      'bsc',
    ]);
  });

  it('merges arriving networks incrementally without blocking on unavailable providers or inventing prices', () => {
    const resultsByNetwork = new Map();
    resultsByNetwork.set('ethereum', {
      networkId: 'ethereum',
      address: '0x1',
      status: 'ok',
      provider: 'Mock ETH',
      lastUpdated: '2026-12-22T06:00:00.000Z',
      nativeBalance: {
        networkId: 'ethereum',
        contractAddress: null,
        symbol: 'ETH',
        name: 'Ether',
        decimals: 18,
        rawBalance: '2000000000000000000',
        formattedBalance: '2',
        coingeckoId: 'ethereum',
        isNative: true,
      },
      tokens: [],
    });
    resultsByNetwork.set('bitcoin-testnet', {
      networkId: 'bitcoin-testnet',
      address: 'tb1q1',
      status: 'data_unavailable',
      provider: 'Esplora',
      lastUpdated: null,
      nativeBalance: null,
      tokens: [],
      error: 'Timeout',
    });

    const summary = buildProgressivePortfolioSummary({
      orderedNetworkIds: ['ethereum', 'bitcoin-testnet', 'sepolia'],
      resultsByNetwork,
      marketCoins: [
        {
          id: 'ethereum',
          symbol: 'eth',
          name: 'Ethereum',
          image: '',
          currentPriceUsd: 3000,
          currentPriceInr: 250000,
          marketCapRank: 2,
          marketCapUsd: 360e9,
          totalVolumeUsd: 10e9,
          high24hUsd: 3100,
          low24hUsd: 2900,
          priceChangePercentage24h: 2.5,
        },
      ],
      lastUpdated: '2026-12-22T06:00:00.000Z',
    });

    // Only settled networks included; ethereum priced cleanly; unavailable testnet marked honestly
    expect(summary.networkStatuses).toHaveLength(2);
    expect(summary.networkStatuses[1]).toMatchObject({
      networkId: 'bitcoin-testnet',
      status: 'data_unavailable',
    });
    expect(summary.totalValueUsd).toBe(6000);
    expect(summary.assets).toHaveLength(1);
    expect(summary.assets[0]?.allocationPct).toBe(100);
  });

  it('clears persisted SWR entries on cache reset and invalidates targeted network balances on confirmation', () => {
    const store = installMemoryStorage();
    store.set('elix_swr_v1:balance:sepolia:11155111:0xabc:', JSON.stringify({ cachedAt: new Date().toISOString(), data: {} }));
    store.set('elix_swr_v1:balance:ethereum:1:0xabc:', JSON.stringify({ cachedAt: new Date().toISOString(), data: {} }));
    store.set('elix_swr_v1:portfolio:key1', JSON.stringify({ cachedAt: new Date().toISOString(), data: {} }));
    store.set('unrelated_app_setting', 'keep-me');

    invalidateNetworkBalanceCache('sepolia', '0xabc');
    expect(store.has('elix_swr_v1:balance:sepolia:11155111:0xabc:')).toBe(false);
    expect(store.has('elix_swr_v1:portfolio:key1')).toBe(false);
    expect(store.has('elix_swr_v1:balance:ethereum:1:0xabc:')).toBe(true);
    expect(store.get('unrelated_app_setting')).toBe('keep-me');

    clearWalletDataCaches();
    expect(store.has('elix_swr_v1:balance:ethereum:1:0xabc:')).toBe(false);
    expect(store.get('unrelated_app_setting')).toBe('keep-me');
  });
});
