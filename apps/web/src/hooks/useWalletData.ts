import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  MAINNET_NETWORK_IDS,
  SUPPORTED_NETWORKS,
  TESTNET_NETWORK_IDS,
  type CustomTokenConfig,
  type DerivedAccountAddresses,
  type MarketCoin,
  type NetworkBalanceResult,
  type NetworkId,
  type NormalizedTransaction,
  type PortfolioAssetItem,
  type PortfolioSummary,
} from '@wallet/shared';
import { getTokenStorageKey, useWallet } from '../state/WalletContext';
import { apiClient, clearInflightRequestCache } from '../services/apiClient';
import { formatUserError, getAddressForNetwork } from '../utils/presentation';

export type PortfolioWithChange = PortfolioSummary & { change24hPct?: number | null };

export const ALL_SUPPORTED_NETWORK_IDS: NetworkId[] = [
  ...MAINNET_NETWORK_IDS,
  ...TESTNET_NETWORK_IDS,
];

const SWR_STORAGE_PREFIX = 'elix_swr_v1:';
const SWR_PERSIST_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const HEALTH_SOFT_TTL_MS = 25_000;
const PORTFOLIO_SOFT_TTL_MS = 30_000;

interface PersistedSwrRecord<T> {
  cachedAt: string;
  data: T;
}

function readSwrStorage<T>(key: string, maxAgeMs = SWR_PERSIST_MAX_AGE_MS): PersistedSwrRecord<T> | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(`${SWR_STORAGE_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedSwrRecord<T>>;
    if (!parsed || !parsed.cachedAt || parsed.data === undefined) return null;
    const ts = Date.parse(parsed.cachedAt);
    if (!Number.isFinite(ts) || Date.now() - ts > maxAgeMs) {
      localStorage.removeItem(`${SWR_STORAGE_PREFIX}${key}`);
      return null;
    }
    return parsed as PersistedSwrRecord<T>;
  } catch {
    return null;
  }
}

function writeSwrStorage<T>(key: string, data: T, cachedAt = new Date().toISOString()): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const payload: PersistedSwrRecord<T> = { cachedAt, data };
    localStorage.setItem(`${SWR_STORAGE_PREFIX}${key}`, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / privacy-mode failures cleanly
  }
}

function clearSwrStorage(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const keysToDelete: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith(SWR_STORAGE_PREFIX)) {
        keysToDelete.push(k);
      }
    }
    for (const k of keysToDelete) {
      localStorage.removeItem(k);
    }
  } catch {
    // Ignore cleanly
  }
}

function deleteSwrKeysMatching(substring: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const keysToDelete: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith(SWR_STORAGE_PREFIX) && k.includes(substring)) {
        keysToDelete.push(k);
      }
    }
    for (const k of keysToDelete) {
      localStorage.removeItem(k);
    }
  } catch {
    // Ignore cleanly
  }
}

const portfolioCache = new Map<string, { data: PortfolioWithChange; refreshedAt: string }>();
const networkBalanceCache = new Map<string, { result: NetworkBalanceResult; cachedAt: string }>();
const activityCache = new Map<
  string,
  {
    transactions: NormalizedTransaction[];
    totalCount: number;
    hasMore: boolean;
    unavailableNetworks: NetworkId[];
    updatedAt: string;
  }
>();
let cachedHealthReport: HealthReportState | null = null;
let cachedFiatSupport: { buySupported: boolean; capabilities: Record<string, any> | null } | null = null;

export function clearWalletDataCaches(): void {
  portfolioCache.clear();
  networkBalanceCache.clear();
  activityCache.clear();
  cachedHealthReport = null;
  clearSwrStorage();
  clearInflightRequestCache();
}

export function invalidateNetworkBalanceCache(networkId: NetworkId, address?: string): void {
  const addrLower = address?.toLowerCase() ?? '';
  for (const k of Array.from(networkBalanceCache.keys())) {
    if (k.startsWith(`${networkId}:`) && (!addrLower || k.toLowerCase().includes(addrLower))) {
      networkBalanceCache.delete(k);
    }
  }
  portfolioCache.clear();
  deleteSwrKeysMatching(`balance:${networkId}:`);
  deleteSwrKeysMatching('portfolio:');
  clearInflightRequestCache();
}

if (typeof window !== 'undefined') {
  window.addEventListener('elix:cache-reset', clearWalletDataCaches);
}

export interface WalletRefreshEvent {
  reason: 'tx_submitted' | 'token_changed' | 'network_changed' | 'manual' | 'ws_tx';
  networkId?: NetworkId;
}

type WalletRefreshListener = (evt: WalletRefreshEvent) => void;
type WsEventListener = (msg: { event?: string; data?: unknown }) => void;

const refreshListeners = new Set<WalletRefreshListener>();
const wsListeners = new Set<WsEventListener>();
let sharedWs: WebSocket | null = null;
let sharedWsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let sharedWsAttempt = 0;

export function emitWalletRefresh(evt: WalletRefreshEvent): void {
  for (const listener of refreshListeners) {
    listener(evt);
  }
}

export function subscribeWalletRefresh(listener: WalletRefreshListener): () => void {
  refreshListeners.add(listener);
  return () => {
    refreshListeners.delete(listener);
  };
}

function resolveWalletWsUrl(): string | null {
  if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return null;
  const configuredApi = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';
  if (configuredApi.startsWith('http://') || configuredApi.startsWith('https://')) {
    return configuredApi.replace(/^http/, 'ws').replace(/\/+$/, '') + '/ws';
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

function ensureSharedWalletWs(): void {
  if (wsListeners.size === 0 || typeof WebSocket === 'undefined') return;
  if (sharedWs && (sharedWs.readyState === WebSocket.OPEN || sharedWs.readyState === WebSocket.CONNECTING)) {
    return;
  }
  const wsUrl = resolveWalletWsUrl();
  if (!wsUrl) return;

  try {
    const ws = new WebSocket(wsUrl);
    sharedWs = ws;

    ws.onopen = () => {
      sharedWsAttempt = 0;
    };

    ws.onmessage = (event) => {
      try {
        const parsed = JSON.parse(String(event.data)) as { event?: string; data?: unknown };
        for (const listener of wsListeners) {
          listener(parsed);
        }
        if (parsed.event === 'tx_submitted') {
          const payload = parsed.data as { networkId?: NetworkId; address?: string } | undefined;
          if (payload?.networkId) {
            invalidateNetworkBalanceCache(payload.networkId, payload.address);
          }
          emitWalletRefresh({ reason: 'ws_tx', networkId: payload?.networkId });
        }
      } catch {
        // Ignore malformed WS frames cleanly
      }
    };

    ws.onclose = () => {
      if (sharedWs === ws) {
        sharedWs = null;
      }
      if (wsListeners.size > 0 && (typeof document === 'undefined' || document.visibilityState === 'visible')) {
        const delayMs = Math.min(30_000, 1500 * Math.pow(2, sharedWsAttempt));
        sharedWsAttempt += 1;
        sharedWsReconnectTimer = setTimeout(() => {
          sharedWsReconnectTimer = null;
          ensureSharedWalletWs();
        }, delayMs);
      }
    };
  } catch {
    sharedWs = null;
  }
}

export function subscribeWalletWs(listener: WsEventListener): () => void {
  wsListeners.add(listener);
  ensureSharedWalletWs();
  return () => {
    wsListeners.delete(listener);
    if (wsListeners.size === 0) {
      if (sharedWsReconnectTimer) {
        clearTimeout(sharedWsReconnectTimer);
        sharedWsReconnectTimer = null;
      }
      if (sharedWs) {
        sharedWs.close();
        sharedWs = null;
      }
    }
  };
}

export function computeNextPollDelayMs(
  baseMs: number,
  consecutiveFailures: number,
  maxMs = 120_000
): number {
  if (consecutiveFailures <= 0) return baseMs;
  return Math.min(maxMs, baseMs * Math.pow(2, consecutiveFailures));
}

export function computeJitteredBackoffMs(
  baseMs: number,
  consecutiveFailures: number,
  maxMs = 120_000
): number {
  const exponential = computeNextPollDelayMs(baseMs, consecutiveFailures, maxMs);
  if (consecutiveFailures <= 0) return exponential;
  const jitter = Math.round(exponential * 0.15 * Math.random());
  return Math.min(maxMs, exponential + jitter);
}

function useVisibilityAutoRefresh(
  callback: () => Promise<boolean>,
  enabled: boolean,
  baseIntervalMs = 30_000,
  minResumeGapMs = 5_000,
  shouldHandleRefreshEvent?: (evt: WalletRefreshEvent) => boolean
) {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;
  const eventFilterRef = useRef(shouldHandleRefreshEvent);
  eventFilterRef.current = shouldHandleRefreshEvent;
  const failuresRef = useRef(0);
  const lastRunAtRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!enabled) {
      if (timerRef.current) clearTimeout(timerRef.current);
      return;
    }
    let active = true;

    const clearTimer = () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const scheduleNext = () => {
      clearTimer();
      if (!active) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      const delay = computeJitteredBackoffMs(baseIntervalMs, failuresRef.current);
      timerRef.current = setTimeout(async () => {
        if (!active) return;
        lastRunAtRef.current = Date.now();
        const ok = await callbackRef.current();
        failuresRef.current = ok ? 0 : failuresRef.current + 1;
        scheduleNext();
      }, delay);
    };

    const handleVisibleOrResume = async () => {
      if (!active) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        clearTimer();
        return;
      }
      ensureSharedWalletWs();
      const now = Date.now();
      if (now - lastRunAtRef.current >= minResumeGapMs) {
        lastRunAtRef.current = now;
        const ok = await callbackRef.current();
        failuresRef.current = ok ? 0 : failuresRef.current + 1;
      }
      scheduleNext();
    };

    scheduleNext();

    const unsubWs = subscribeWalletWs(() => undefined);
    const unsubEvents = subscribeWalletRefresh(async (evt) => {
      if (!active) return;
      if (eventFilterRef.current && !eventFilterRef.current(evt)) return;
      lastRunAtRef.current = Date.now();
      const ok = await callbackRef.current();
      failuresRef.current = ok ? 0 : failuresRef.current + 1;
      scheduleNext();
    });

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibleOrResume);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleVisibleOrResume);
      window.addEventListener('online', handleVisibleOrResume);
    }

    return () => {
      active = false;
      clearTimer();
      unsubWs();
      unsubEvents();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibleOrResume);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', handleVisibleOrResume);
        window.removeEventListener('online', handleVisibleOrResume);
      }
    };
  }, [enabled, baseIntervalMs, minResumeGapMs]);
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const run = async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await worker(items[idx]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
  return results;
}

export function prioritizeNetworkTargets<T extends { networkId: NetworkId }>(
  targets: T[],
  preferredNetworkId?: NetworkId
): T[] {
  const rank = new Map<NetworkId, number>();
  let order = 0;
  if (preferredNetworkId) {
    rank.set(preferredNetworkId, order++);
  }
  for (const id of ['sepolia', 'bitcoin-testnet', 'solana-devnet', 'ethereum', 'bitcoin', 'solana'] as NetworkId[]) {
    if (!rank.has(id)) rank.set(id, order++);
  }
  return [...targets].sort((a, b) => (rank.get(a.networkId) ?? 99) - (rank.get(b.networkId) ?? 99));
}

export function buildProgressivePortfolioSummary(params: {
  orderedNetworkIds: NetworkId[];
  resultsByNetwork: Map<NetworkId, NetworkBalanceResult>;
  marketCoins: MarketCoin[];
  lastUpdated: string | null;
}): PortfolioWithChange {
  const { orderedNetworkIds, resultsByNetwork, marketCoins, lastUpdated } = params;
  const priceByCoingeckoId = new Map<string, MarketCoin>();
  const priceBySymbol = new Map<string, MarketCoin>();
  for (const coin of marketCoins) {
    if (coin.id) priceByCoingeckoId.set(coin.id.toLowerCase(), coin);
    if (coin.symbol) {
      const sym = coin.symbol.toUpperCase();
      if (!priceBySymbol.has(sym)) priceBySymbol.set(sym, coin);
    }
  }

  const networkStatuses: PortfolioSummary['networkStatuses'] = [];
  const assets: PortfolioAssetItem[] = [];
  let totalValueUsd = 0;
  let totalValueInr = 0;
  let hasAnyPriced = false;
  let weightedChangeSum = 0;

  for (const netId of orderedNetworkIds) {
    const res = resultsByNetwork.get(netId);
    if (!res) continue;
    const net = SUPPORTED_NETWORKS[netId];
    networkStatuses.push({
      networkId: netId,
      status: res.status,
      provider: res.provider,
      message: res.error,
    });

    if (res.nativeBalance) {
      const numBal = Number(res.nativeBalance.formattedBalance || '0');
      const coin =
        (net?.coingeckoId ? priceByCoingeckoId.get(net.coingeckoId.toLowerCase()) : undefined) ??
        priceBySymbol.get(res.nativeBalance.symbol.toUpperCase());
      const priceUsd = net?.isTestnet ? null : coin?.currentPriceUsd ?? null;
      const priceInr = net?.isTestnet ? null : coin?.currentPriceInr ?? null;
      const valueUsd = priceUsd !== null && Number.isFinite(numBal) ? Number((numBal * priceUsd).toFixed(2)) : null;
      const valueInr = priceInr !== null && Number.isFinite(numBal) ? Number((numBal * priceInr).toFixed(2)) : null;
      const change24hPct = net?.isTestnet ? null : coin?.priceChangePercentage24h ?? null;
      if (valueUsd !== null) {
        hasAnyPriced = true;
        totalValueUsd += valueUsd;
        if (change24hPct !== null) weightedChangeSum += valueUsd * change24hPct;
      }
      if (valueInr !== null) totalValueInr += valueInr;

      assets.push({
        networkId: netId,
        contractAddress: null,
        symbol: res.nativeBalance.symbol,
        name: res.nativeBalance.name,
        isNative: true,
        balance: res.nativeBalance.formattedBalance,
        priceUsd,
        priceInr,
        valueUsd,
        valueInr,
        change24hPct,
        allocationPct: null,
        coingeckoId: res.nativeBalance.coingeckoId ?? net?.coingeckoId,
        logoUri: res.nativeBalance.logoUri,
      });
    }

    for (const tok of res.tokens ?? []) {
      const numBal = Number(tok.formattedBalance || '0');
      if (!Number.isFinite(numBal) || numBal <= 0) continue;
      const coin =
        (tok.coingeckoId ? priceByCoingeckoId.get(tok.coingeckoId.toLowerCase()) : undefined) ??
        priceBySymbol.get(tok.symbol.toUpperCase());
      const priceUsd = net?.isTestnet ? null : coin?.currentPriceUsd ?? null;
      const priceInr = net?.isTestnet ? null : coin?.currentPriceInr ?? null;
      const valueUsd = priceUsd !== null ? Number((numBal * priceUsd).toFixed(2)) : null;
      const valueInr = priceInr !== null ? Number((numBal * priceInr).toFixed(2)) : null;
      const change24hPct = net?.isTestnet ? null : coin?.priceChangePercentage24h ?? null;
      if (valueUsd !== null) {
        hasAnyPriced = true;
        totalValueUsd += valueUsd;
        if (change24hPct !== null) weightedChangeSum += valueUsd * change24hPct;
      }
      if (valueInr !== null) totalValueInr += valueInr;

      assets.push({
        networkId: netId,
        contractAddress: tok.contractAddress,
        symbol: tok.symbol,
        name: tok.name,
        isNative: false,
        balance: tok.formattedBalance,
        priceUsd,
        priceInr,
        valueUsd,
        valueInr,
        change24hPct,
        allocationPct: null,
        coingeckoId: tok.coingeckoId,
        logoUri: tok.logoUri,
      });
    }
  }

  if (hasAnyPriced && totalValueUsd > 0) {
    for (const a of assets) {
      if (a.valueUsd !== null) {
        a.allocationPct = Number(((a.valueUsd / totalValueUsd) * 100).toFixed(2));
      }
    }
  }

  const change24hPct =
    hasAnyPriced && totalValueUsd > 0 ? Number((weightedChangeSum / totalValueUsd).toFixed(2)) : null;

  return {
    totalValueUsd: hasAnyPriced ? Number(totalValueUsd.toFixed(2)) : null,
    totalValueInr: hasAnyPriced ? Number(totalValueInr.toFixed(2)) : null,
    change24hPct,
    priceProvider: marketCoins.length > 0 ? 'CoinGecko Market Feed' : 'On-Chain RPCs',
    lastUpdated,
    priceDataStatus: marketCoins.length > 0 ? 'ok' : 'data_unavailable',
    networkStatuses,
    assets,
  };
}

function readCachedPortfolioEntry(cacheKey: string): { data: PortfolioWithChange; refreshedAt: string } | null {
  if (!cacheKey) return null;
  const mem = portfolioCache.get(cacheKey);
  if (mem) return mem;
  const persisted = readSwrStorage<PortfolioWithChange>(`portfolio:${cacheKey}`);
  if (persisted) {
    const entry = { data: persisted.data, refreshedAt: persisted.cachedAt };
    portfolioCache.set(cacheKey, entry);
    return entry;
  }
  return null;
}

export function getCachedAccountPortfolioSummary(
  account: DerivedAccountAddresses,
  includeTestnets: boolean,
  customTokens: CustomTokenConfig[] = []
): PortfolioWithChange | null {
  const customTokenSignature = customTokens
    .map((t) => `${t.networkId}:${t.contractAddress.toLowerCase()}`)
    .sort()
    .join(',');
  const key = `${account.evmAddress}:${account.bitcoinAddress}:${account.solanaAddress}:${account.bitcoinTestnetAddress}:${includeTestnets}:${customTokenSignature}`;
  return readCachedPortfolioEntry(key)?.data ?? null;
}

export function usePortfolioData() {
  const wallet = useWallet();
  const { activeAccount, includeTestnets, selectedNetworkId } = wallet;
  const customTokens = wallet.customTokens ?? [];
  const hiddenTokens = wallet.hiddenTokens ?? [];

  const customTokenSignature = useMemo(
    () =>
      customTokens
        .map((t) => `${t.networkId}:${t.contractAddress.toLowerCase()}`)
        .sort()
        .join(','),
    [customTokens]
  );

  const cacheKey = activeAccount
    ? `${activeAccount.evmAddress}:${activeAccount.bitcoinAddress}:${activeAccount.solanaAddress}:${activeAccount.bitcoinTestnetAddress}:${includeTestnets}:${customTokenSignature}`
    : '';

  const initialEntry = readCachedPortfolioEntry(cacheKey);
  const [data, setData] = useState<PortfolioWithChange | null>(() => initialEntry?.data ?? null);
  const [loading, setLoading] = useState(false);
  const [loadingNetworks, setLoadingNetworks] = useState<NetworkId[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(
    () => initialEntry?.refreshedAt ?? null
  );
  const inFlightRef = useRef<Promise<boolean> | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const refresh = useCallback(async (): Promise<boolean> => {
    if (!activeAccount) {
      setData(null);
      setLoading(false);
      setLoadingNetworks([]);
      setError(null);
      return true;
    }
    if (inFlightRef.current) {
      return inFlightRef.current;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const cachedEntry = readCachedPortfolioEntry(cacheKey);
    const promise = (async () => {
      if (!cachedEntry) {
        setLoading(true);
      }
      setError(null);

      // Warm SWR path: reuse fast backend portfolio summary when cached UI data is already displayed
      if (cachedEntry) {
        try {
          const res = await apiClient.getPortfolioSummary({
            evmAddress: activeAccount.evmAddress,
            bitcoinAddress: activeAccount.bitcoinAddress,
            solanaAddress: activeAccount.solanaAddress,
            bitcoinTestnetAddress: activeAccount.bitcoinTestnetAddress,
            includeTestnets,
            customTokens,
          });
          if (controller.signal.aborted) return false;
          const typed = res as PortfolioWithChange;
          const ts = res.lastUpdated ?? new Date().toISOString();
          if (cacheKey) {
            portfolioCache.set(cacheKey, { data: typed, refreshedAt: ts });
            writeSwrStorage(`portfolio:${cacheKey}`, typed, ts);
          }
          setData(typed);
          setLastRefreshedAt(ts);
          return true;
        } catch (err) {
          if (!controller.signal.aborted) {
            setError(formatUserError(err, 'Unable to refresh portfolio balances right now.'));
          }
          return false;
        } finally {
          setLoading(false);
          setLoadingNetworks([]);
          inFlightRef.current = null;
        }
      }

      // Cold-load progressive multi-network path: never block fast chains behind the slowest RPC
      const visibleNets = getVisibleNetworkIds(includeTestnets);
      const targetList = prioritizeNetworkTargets(
        visibleNets
          .map((networkId) => ({
            networkId,
            address: getAddressForNetwork(activeAccount, networkId),
          }))
          .filter((t) => Boolean(t.address)),
        selectedNetworkId
      );

      setLoadingNetworks(targetList.map((t) => t.networkId));
      const resultsByNetwork = new Map<NetworkId, NetworkBalanceResult>();
      let marketCoins: MarketCoin[] = [];
      let receivedAny = false;

      const marketPromise = apiClient
        .getTopMarkets(1, 50)
        .then((res) => {
          if (res.status === 'ok' && res.data) {
            marketCoins = res.data;
          }
        })
        .catch(() => undefined);

      await mapWithConcurrency(targetList, 4, async (target) => {
        if (controller.signal.aborted) return;
        const netTokens = customTokens.filter((ct) => ct.networkId === target.networkId);
        let netRes: NetworkBalanceResult;
        try {
          netRes = await apiClient.getNetworkBalances(
            target.networkId,
            target.address,
            netTokens,
            controller.signal
          );
          if (netRes.status === 'ok' && cacheKey) {
            const netCustomSig = netTokens
              .map((t) => getTokenStorageKey(t.networkId, t.contractAddress))
              .sort()
              .join(',');
            const bKey = `${target.networkId}:${target.address}:${netCustomSig}`;
            const cachedAt = new Date().toISOString();
            networkBalanceCache.set(bKey, { result: netRes, cachedAt });
            writeSwrStorage(`balance:${bKey}`, netRes, cachedAt);
          }
        } catch (err) {
          if (controller.signal.aborted) return;
          netRes = {
            networkId: target.networkId,
            address: target.address,
            nativeBalance: null,
            tokens: [],
            status: 'data_unavailable',
            provider: SUPPORTED_NETWORKS[target.networkId]?.name ?? target.networkId,
            lastUpdated: new Date().toISOString(),
            error: formatUserError(err, 'Network unavailable'),
          };
        }
        if (controller.signal.aborted) return;
        resultsByNetwork.set(target.networkId, netRes);
        receivedAny = true;

        setLoadingNetworks((curr) => curr.filter((n) => n !== target.networkId));
        setLoading(false);
        const partial = buildProgressivePortfolioSummary({
          orderedNetworkIds: targetList.map((t) => t.networkId),
          resultsByNetwork,
          marketCoins,
          lastUpdated: new Date().toISOString(),
        });
        setData(partial);
      });

      await marketPromise;
      if (controller.signal.aborted) {
        inFlightRef.current = null;
        return false;
      }

      const nowIso = new Date().toISOString();
      const finalized = buildProgressivePortfolioSummary({
        orderedNetworkIds: targetList.map((t) => t.networkId),
        resultsByNetwork,
        marketCoins,
        lastUpdated: nowIso,
      });
      const anyOk = Array.from(resultsByNetwork.values()).some((r) => r.status === 'ok');
      if (cacheKey && anyOk) {
        portfolioCache.set(cacheKey, { data: finalized, refreshedAt: nowIso });
        writeSwrStorage(`portfolio:${cacheKey}`, finalized, nowIso);
      }
      setData(finalized);
      setLastRefreshedAt(nowIso);
      setLoading(false);
      setLoadingNetworks([]);
      if (!anyOk && !receivedAny) {
        setError('Unable to load portfolio balances. Please try again.');
      }
      inFlightRef.current = null;
      return anyOk;
    })();

    inFlightRef.current = promise;
    return promise;
  }, [
    activeAccount?.evmAddress,
    activeAccount?.bitcoinAddress,
    activeAccount?.solanaAddress,
    activeAccount?.bitcoinTestnetAddress,
    includeTestnets,
    customTokenSignature,
    cacheKey,
    selectedNetworkId,
  ]);

  useEffect(() => {
    const cached = readCachedPortfolioEntry(cacheKey);
    if (cached) {
      setData(cached.data);
      setLastRefreshedAt(cached.refreshedAt);
    }
    void refresh();
    return () => {
      abortRef.current?.abort();
    };
  }, [refresh, cacheKey]);

  useVisibilityAutoRefresh(
    refresh,
    Boolean(activeAccount),
    30_000,
    5_000,
    (evt) => evt.reason !== 'network_changed'
  );

  const visibleData = useMemo(() => {
    if (!data) return null;
    if (hiddenTokens.length === 0) return data;
    const hiddenSet = new Set(hiddenTokens);
    const filteredAssets = data.assets.filter((asset) => {
      if (asset.isNative || !asset.contractAddress) return true;
      return !hiddenSet.has(getTokenStorageKey(asset.networkId, asset.contractAddress));
    });
    return { ...data, assets: filteredAssets };
  }, [data, hiddenTokens]);

  const isStale = useMemo(() => {
    if (!lastRefreshedAt) return false;
    const ts = Date.parse(lastRefreshedAt);
    return Number.isFinite(ts) && Date.now() - ts > PORTFOLIO_SOFT_TTL_MS;
  }, [lastRefreshedAt]);

  return {
    data: visibleData,
    rawData: data,
    loading,
    loadingNetworks,
    isStale,
    error,
    lastRefreshedAt,
    refresh,
  };
}

function readCachedBalanceEntry(cacheKey: string): NetworkBalanceResult | null {
  if (!cacheKey) return null;
  const mem = networkBalanceCache.get(cacheKey);
  if (mem) return mem.result;
  const persisted = readSwrStorage<NetworkBalanceResult>(`balance:${cacheKey}`);
  if (persisted) {
    networkBalanceCache.set(cacheKey, { result: persisted.data, cachedAt: persisted.cachedAt });
    return persisted.data;
  }
  return null;
}

export function useNetworkBalances(networkId: NetworkId, address: string) {
  const wallet = useWallet();
  const customTokens = wallet.customTokens ?? [];
  const hiddenTokens = wallet.hiddenTokens ?? [];

  const networkCustomTokens = useMemo(
    () => customTokens.filter((t) => t.networkId === networkId),
    [customTokens, networkId]
  );

  const customSig = useMemo(
    () =>
      networkCustomTokens
        .map((t) => getTokenStorageKey(t.networkId, t.contractAddress))
        .sort()
        .join(','),
    [networkCustomTokens]
  );

  const chainTag = SUPPORTED_NETWORKS[networkId]?.chainId ?? 'none';
  const balanceCacheKey = address ? `${networkId}:${chainTag}:${address}:${customSig}` : '';
  const [balanceResult, setBalanceResult] = useState<NetworkBalanceResult | null>(() =>
    readCachedBalanceEntry(balanceCacheKey)
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef<Promise<boolean> | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const refresh = useCallback(async (): Promise<boolean> => {
    if (!address) {
      setBalanceResult(null);
      setLoading(false);
      setError(null);
      return true;
    }
    if (inFlightRef.current) {
      return inFlightRef.current;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const cachedEntry = readCachedBalanceEntry(balanceCacheKey);
    const hasCached = Boolean(cachedEntry);
    const promise = (async () => {
      if (!hasCached) setLoading(true);
      setError(null);
      try {
        const res = await apiClient.getNetworkBalances(
          networkId,
          address,
          networkCustomTokens,
          controller.signal
        );
        if (controller.signal.aborted) return false;
        if (res.status === 'ok') {
          if (balanceCacheKey) {
            const cachedAt = new Date().toISOString();
            networkBalanceCache.set(balanceCacheKey, { result: res, cachedAt });
            writeSwrStorage(`balance:${balanceCacheKey}`, res, cachedAt);
          }
          setBalanceResult(res);
          return true;
        }
        setBalanceResult((prev) => prev ?? res);
        setError(formatUserError(res.error ?? 'Unable to load network balance right now.'));
        return false;
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError' || controller.signal.aborted) {
          return false;
        }
        if (!hasCached) setBalanceResult(null);
        setError(formatUserError(err, 'Unable to load network balance right now.'));
        return false;
      } finally {
        setLoading(false);
        inFlightRef.current = null;
      }
    })();

    inFlightRef.current = promise;
    return promise;
  }, [networkId, address, customSig, balanceCacheKey]);

  useEffect(() => {
    const cached = readCachedBalanceEntry(balanceCacheKey);
    setBalanceResult(cached);
    setError(null);
    void refresh();
    return () => {
      abortRef.current?.abort();
    };
  }, [refresh, balanceCacheKey]);

  useVisibilityAutoRefresh(
    refresh,
    Boolean(address),
    25_000,
    4_000,
    (evt) => !evt.networkId || evt.networkId === networkId
  );

  const visibleResult = useMemo(() => {
    if (!balanceResult) return null;
    if (hiddenTokens.length === 0) return balanceResult;
    const hiddenSet = new Set(hiddenTokens);
    return {
      ...balanceResult,
      tokens: balanceResult.tokens.filter(
        (t) =>
          !t.contractAddress || !hiddenSet.has(getTokenStorageKey(t.networkId, t.contractAddress))
      ),
    };
  }, [balanceResult, hiddenTokens]);

  return { balanceResult: visibleResult, loading, error, refresh };
}

export interface HealthReportState {
  overall: string;
  environment: string;
  networkEnvironment: string;
  mainnetTransactionsEnabled: boolean;
  checkedAt: string;
  providers: Array<{
    key: string;
    name: string;
    category: string;
    configured: boolean;
    healthStatus: 'CONNECTED' | 'DISCONNECTED' | 'NOT CONFIGURED' | 'RATE LIMITED' | 'ERROR';
    responseTimeMs: number | null;
    lastSuccessfulCheck: string | null;
    endpointMasked?: string;
    error?: string;
    checkedAt: string;
  }>;
}

function getInitialHealthReport(): HealthReportState | null {
  if (cachedHealthReport) return cachedHealthReport;
  const persisted = readSwrStorage<HealthReportState>('health:report', 5 * 60_000);
  if (persisted) {
    cachedHealthReport = persisted.data;
    return persisted.data;
  }
  return null;
}

export function useNetworkHealth() {
  const [health, setHealth] = useState<HealthReportState | null>(() => getInitialHealthReport());
  const [loading, setLoading] = useState(() => !getInitialHealthReport());
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef<Promise<boolean> | null>(null);

  const refresh = useCallback(async (force = false): Promise<boolean> => {
    const existing = getInitialHealthReport();
    if (!force && existing?.checkedAt) {
      const ageMs = Date.now() - Date.parse(existing.checkedAt);
      if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < HEALTH_SOFT_TTL_MS) {
        setHealth(existing);
        setLoading(false);
        return true;
      }
    }
    if (!force && inFlightRef.current) return inFlightRef.current;

    const promise = (async () => {
      if (!existing) setLoading(true);
      setError(null);
      try {
        const res = await apiClient.getHealth(force);
        cachedHealthReport = res;
        writeSwrStorage('health:report', res, res.checkedAt ?? new Date().toISOString());
        setHealth(res);
        return true;
      } catch (err) {
        setError(formatUserError(err, 'Unable to check network connections right now.'));
        return false;
      } finally {
        setLoading(false);
        inFlightRef.current = null;
      }
    })();
    inFlightRef.current = promise;
    return promise;
  }, []);

  useEffect(() => {
    void refresh(false);
  }, [refresh]);

  useVisibilityAutoRefresh(() => refresh(false), true, 60_000, 15_000);

  return { health, loading, error, refresh };
}

export function useFiatSupport() {
  const [buySupported, setBuySupported] = useState(() => cachedFiatSupport?.buySupported ?? false);
  const [capabilities, setCapabilities] = useState<Record<string, any> | null>(
    () => cachedFiatSupport?.capabilities ?? null
  );

  useEffect(() => {
    if (cachedFiatSupport) return;
    let active = true;
    apiClient
      .getFiatCapabilities()
      .then((caps) => {
        if (!active) return;
        const supported = Boolean(caps?.transak?.configured || caps?.moonpay?.configured);
        cachedFiatSupport = { buySupported: supported, capabilities: caps };
        setCapabilities(caps);
        setBuySupported(supported);
      })
      .catch(() => {
        if (active && !cachedFiatSupport) {
          setBuySupported(false);
          setCapabilities(null);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  return { buySupported, capabilities };
}

interface ActivityCacheRecord {
  transactions: NormalizedTransaction[];
  totalCount: number;
  hasMore: boolean;
  unavailableNetworks: NetworkId[];
  updatedAt: string;
}

function readCachedActivityEntry(cacheKey: string): ActivityCacheRecord | null {
  if (!cacheKey) return null;
  const mem = activityCache.get(cacheKey);
  if (mem) return mem;
  const persisted = readSwrStorage<ActivityCacheRecord>(`activity:${cacheKey}`);
  if (persisted) {
    activityCache.set(cacheKey, persisted.data);
    return persisted.data;
  }
  return null;
}

export function useRecentActivity(
  limit = 5,
  networkFilter: NetworkId | 'all' = 'all',
  options?: { includeAllSupported?: boolean }
) {
  const { activeAccount, includeTestnets, selectedNetworkId, authUser } = useWallet();
  const includeAllSupported = Boolean(options?.includeAllSupported);
  const activityCacheKey = activeAccount
    ? `${activeAccount.evmAddress}:${activeAccount.bitcoinAddress}:${activeAccount.solanaAddress}:${activeAccount.bitcoinTestnetAddress}:${includeTestnets}:${includeAllSupported}:${networkFilter}:${limit}`
    : '';

  const initialEntry = readCachedActivityEntry(activityCacheKey);
  const [transactions, setTransactions] = useState<NormalizedTransaction[]>(
    () => initialEntry?.transactions ?? []
  );
  const [totalCount, setTotalCount] = useState<number>(() => initialEntry?.totalCount ?? 0);
  const [hasMore, setHasMore] = useState<boolean>(() => initialEntry?.hasMore ?? false);
  const [loading, setLoading] = useState(false);
  const [loadingNetworks, setLoadingNetworks] = useState<NetworkId[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  const [unavailableNetworks, setUnavailableNetworks] = useState<NetworkId[]>(
    () => initialEntry?.unavailableNetworks ?? []
  );
  const [lastUpdated, setLastUpdated] = useState<string | null>(
    () => initialEntry?.updatedAt ?? null
  );
  const inFlightRef = useRef<Promise<boolean> | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const refresh = useCallback(async (forceFresh = false): Promise<boolean> => {
    if (!activeAccount) {
      setTransactions([]);
      setTotalCount(0);
      setHasMore(false);
      setUnavailable(false);
      setUnavailableNetworks([]);
      setLoadingNetworks([]);
      setLoading(false);
      return true;
    }
    if (!forceFresh && inFlightRef.current) {
      return inFlightRef.current;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const existingEntry = readCachedActivityEntry(activityCacheKey);
    const hasCached = Boolean(existingEntry && existingEntry.transactions.length > 0);
    const promise = (async () => {
      if (!hasCached) setLoading(true);
      setUnavailable(false);

      const allNets = includeAllSupported
        ? ALL_SUPPORTED_NETWORK_IDS
        : getVisibleNetworkIds(includeTestnets);
      const targetNetworks: NetworkId[] =
        networkFilter === 'all'
          ? allNets
          : allNets.includes(networkFilter)
            ? [networkFilter]
            : [networkFilter];

      try {
        const rawTargets = targetNetworks
          .map((netId) => ({ networkId: netId, address: getAddressForNetwork(activeAccount, netId) }))
          .filter((item): item is { networkId: NetworkId; address: string } => Boolean(item.address));

        const targets = prioritizeNetworkTargets(rawTargets, selectedNetworkId);
        setLoadingNetworks(targets.map((t) => t.networkId));

        const dedup = new Map<string, NormalizedTransaction>();
        const failedNets: NetworkId[] = [];
        let anyOk = false;

        const publishIncremental = () => {
          const allCollected = Array.from(dedup.values()).sort((a, b) => {
            const ta = a.timestamp ? Date.parse(a.timestamp) : 0;
            const tb = b.timestamp ? Date.parse(b.timestamp) : 0;
            return tb - ta;
          });
          const sliced = allCollected.slice(0, limit);
          setTransactions(sliced);
          setTotalCount(allCollected.length);
          setHasMore(allCollected.length > limit);
          setUnavailableNetworks([...failedNets]);
          return { allCollected, sliced };
        };

        // Non-blocking DB baseline for authenticated wallets so recent activity appears immediately
        const storedPromise = authUser
          ? apiClient
              .getStoredTransactions(
                { networkId: networkFilter === 'all' ? undefined : networkFilter, limit },
                controller.signal
              )
              .then((res) => {
                if (controller.signal.aborted || !res?.transactions?.length) return;
                for (const tx of res.transactions) {
                  if (networkFilter !== 'all' && tx.networkId !== networkFilter) continue;
                  if (networkFilter === 'all' && !targetNetworks.includes(tx.networkId)) continue;
                  const key = `${tx.networkId}:${tx.hash.toLowerCase()}`;
                  if (!dedup.has(key)) dedup.set(key, tx);
                }
                if (dedup.size > 0) {
                  setLoading(false);
                  publishIncremental();
                }
              })
              .catch(() => undefined)
          : Promise.resolve();

        // Progressive concurrent network history fetches: render fast chains immediately
        await mapWithConcurrency(targets, 4, async ({ networkId, address }) => {
          if (controller.signal.aborted) return;
          try {
            const res = await apiClient.getNetworkHistory(
              networkId,
              address,
              limit,
              controller.signal
            );
            if (controller.signal.aborted) return;
            if (res && res.status === 'ok' && res.data) {
              anyOk = true;
              for (const tx of res.data) {
                const key = `${tx.networkId}:${tx.hash.toLowerCase()}`;
                if (!dedup.has(key)) {
                  dedup.set(key, tx);
                }
              }
            } else {
              failedNets.push(networkId);
            }
          } catch (err) {
            if (controller.signal.aborted || (err as { name?: string })?.name === 'AbortError') {
              return;
            }
            failedNets.push(networkId);
          }
          if (controller.signal.aborted) return;
          setLoadingNetworks((curr) => curr.filter((n) => n !== networkId));
          setLoading(false);
          publishIncremental();
        });

        await storedPromise;
        if (controller.signal.aborted) return false;

        const { allCollected, sliced } = publishIncremental();
        const nowIso = new Date().toISOString();
        const computedHasMore = allCollected.length > limit;
        if (activityCacheKey && (anyOk || sliced.length > 0)) {
          const record: ActivityCacheRecord = {
            transactions: sliced,
            totalCount: allCollected.length,
            hasMore: computedHasMore,
            unavailableNetworks: [...failedNets],
            updatedAt: nowIso,
          };
          activityCache.set(activityCacheKey, record);
          writeSwrStorage(`activity:${activityCacheKey}`, record, nowIso);
        }
        setUnavailable(!anyOk && sliced.length === 0);
        setLastUpdated(nowIso);
        setLoadingNetworks([]);
        return anyOk;
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError' || controller.signal.aborted) {
          return false;
        }
        if (!hasCached) {
          setTransactions([]);
          setTotalCount(0);
          setHasMore(false);
          setUnavailable(true);
        }
        setLoadingNetworks([]);
        return false;
      } finally {
        setLoading(false);
        inFlightRef.current = null;
      }
    })();

    inFlightRef.current = promise;
    return promise;
  }, [
    activeAccount?.evmAddress,
    activeAccount?.bitcoinAddress,
    activeAccount?.bitcoinTestnetAddress,
    activeAccount?.solanaAddress,
    includeTestnets,
    includeAllSupported,
    networkFilter,
    limit,
    activityCacheKey,
    selectedNetworkId,
    authUser?.id,
  ]);

  useEffect(() => {
    if (activityCacheKey) {
      const cached = readCachedActivityEntry(activityCacheKey);
      if (cached) {
        setTransactions(cached.transactions);
        setTotalCount(cached.totalCount);
        setHasMore(cached.hasMore);
        setUnavailableNetworks(cached.unavailableNetworks);
        setLastUpdated(cached.updatedAt);
      } else if (networkFilter !== 'all' && activeAccount) {
        const prefix = `${activeAccount.evmAddress}:${activeAccount.bitcoinAddress}:${activeAccount.solanaAddress}:${activeAccount.bitcoinTestnetAddress}:${includeTestnets}:${includeAllSupported}:all:`;
        for (const [k, entry] of activityCache.entries()) {
          if (k.startsWith(prefix)) {
            const seeded = entry.transactions.filter((t) => t.networkId === networkFilter).slice(0, limit);
            if (seeded.length > 0) {
              setTransactions(seeded);
              setTotalCount(seeded.length);
              setHasMore(false);
              setLastUpdated(entry.updatedAt);
            }
            break;
          }
        }
      }
    }
    void refresh(false);
    return () => {
      abortRef.current?.abort();
    };
  }, [refresh, activityCacheKey]);

  useVisibilityAutoRefresh(
    () => refresh(false),
    Boolean(activeAccount),
    30_000,
    5_000,
    (evt) => evt.reason !== 'network_changed' || networkFilter === 'all' || evt.networkId === networkFilter
  );

  return {
    transactions,
    totalCount,
    hasMore,
    loading,
    loadingNetworks,
    unavailable,
    unavailableNetworks,
    lastUpdated,
    refresh,
  };
}

export function getVisibleNetworkIds(includeTestnets: boolean): NetworkId[] {
  return includeTestnets
    ? [...MAINNET_NETWORK_IDS, ...TESTNET_NETWORK_IDS]
    : MAINNET_NETWORK_IDS;
}
