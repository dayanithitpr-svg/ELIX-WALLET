import type {
  ApiProviderHealth,
  BridgeQuote,
  BridgeQuoteRequest,
  FeeEstimate,
  FiatRampInfo,
  FiatRampSessionRequest,
  MarketChartPoint,
  MarketCoin,
  NetworkBalanceResult,
  NetworkId,
  NormalizedTransaction,
  PortfolioSummary,
  PriceAlertRule,
  ProviderResponse,
  SwapQuote,
  SwapQuoteRequest,
  TransactionSimulationResult,
  TrendingCoin,
} from '@wallet/shared';

const BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';
const AUTH_STORAGE_KEY = 'elix_auth_session_v1';

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  provider: 'email' | 'google' | 'local';
  role: 'user' | 'admin';
}

export interface AuthSession {
  accessToken: string;
  refreshToken: string;
  user: AuthUser;
}

const sessionListeners = new Set<(session: AuthSession | null) => void>();
let inflightRefresh: Promise<AuthSession | null> | null = null;

function readAuthStorage(): AuthSession | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AuthSession>;
    if (!parsed.accessToken || !parsed.refreshToken || !parsed.user?.id || !parsed.user?.email) {
      return null;
    }
    return parsed as AuthSession;
  } catch {
    return null;
  }
}

function writeAuthStorage(session: AuthSession | null): void {
  try {
    if (typeof localStorage !== 'undefined') {
      if (session) {
        localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
      } else {
        localStorage.removeItem(AUTH_STORAGE_KEY);
      }
    }
  } catch {
    // Ignore storage quota errors cleanly
  }
  for (const listener of sessionListeners) {
    listener(session);
  }
}

export function getStoredAuthSession(): AuthSession | null {
  return readAuthStorage();
}

export function clearStoredAuthSession(): void {
  writeAuthStorage(null);
}

export function subscribeAuthSession(listener: (session: AuthSession | null) => void): () => void {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

const AUTH_EXEMPT_REFRESH_PATHS = new Set([
  '/api/auth/login',
  '/api/auth/register',
  '/api/auth/refresh',
  '/api/auth/logout',
  '/api/auth/google',
]);

async function refreshStoredSession(): Promise<AuthSession | null> {
  if (inflightRefresh) return inflightRefresh;

  inflightRefresh = (async () => {
    const current = readAuthStorage();
    if (!current?.refreshToken) {
      writeAuthStorage(null);
      return null;
    }

    try {
      const res = await fetch(`${BASE_URL}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: current.refreshToken }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.accessToken || !data?.refreshToken) {
        if (res.status === 401 || res.status === 403) {
          writeAuthStorage(null);
        }
        return null;
      }
      const next: AuthSession = {
        accessToken: data.accessToken as string,
        refreshToken: data.refreshToken as string,
        user: current.user,
      };
      writeAuthStorage(next);
      return next;
    } catch {
      return null;
    } finally {
      inflightRefresh = null;
    }
  })();

  return inflightRefresh;
}

async function requestJson<T>(path: string, init?: RequestInit, allowRefresh = true): Promise<T> {
  const session = readAuthStorage();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init?.headers as Record<string, string> | undefined) ?? {}),
  };
  if (session?.accessToken && !headers.Authorization && !headers.authorization) {
    headers.Authorization = `Bearer ${session.accessToken}`;
  }

  const res = await fetch(`${BASE_URL}${path}`, {
    ...init,
    headers,
  });

  if (
    res.status === 401 &&
    allowRefresh &&
    session?.refreshToken &&
    !AUTH_EXEMPT_REFRESH_PATHS.has(path)
  ) {
    const refreshed = await refreshStoredSession();
    if (refreshed?.accessToken) {
      return requestJson<T>(
        path,
        {
          ...init,
          headers: {
            ...((init?.headers as Record<string, string> | undefined) ?? {}),
            Authorization: `Bearer ${refreshed.accessToken}`,
          },
        },
        false
      );
    }
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detailMsg = Array.isArray(data?.issues) && data.issues[0]?.message
      ? String(data.issues[0].message)
      : undefined;
    throw new Error(detailMsg ?? data?.message ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export const apiClient = {
  getHealth: () =>
    requestJson<{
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
    }>('/api/health'),

  registerWalletMetadata: (payload: {
    walletFingerprint: string;
    label: string;
    accounts: Array<{
      accountIndex: number;
      label: string;
      evmAddress: string;
      bitcoinAddress: string;
      solanaAddress: string;
    }>;
  }) =>
    requestJson<{ status: string }>('/api/auth/wallets/metadata', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  registerAccount: async (payload: { email: string; password: string; displayName?: string }) => {
    const res = await requestJson<AuthSession>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    writeAuthStorage(res);
    return res;
  },

  loginAccount: async (payload: { email: string; password: string }) => {
    const res = await requestJson<AuthSession>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    writeAuthStorage(res);
    return res;
  },

  getCurrentUser: async () => {
    const res = await requestJson<{ user: AuthUser }>('/api/auth/me');
    const existing = readAuthStorage();
    if (existing) {
      writeAuthStorage({ ...existing, user: res.user });
    }
    return res;
  },

  refreshAuthSession: async () => {
    const refreshed = await refreshStoredSession();
    if (!refreshed) {
      throw new Error('Session expired. Please sign in again.');
    }
    return refreshed;
  },

  logoutAccount: async () => {
    const existing = readAuthStorage();
    try {
      if (existing?.refreshToken) {
        return await requestJson<{ revoked: boolean }>(
          '/api/auth/logout',
          {
            method: 'POST',
            body: JSON.stringify({ refreshToken: existing.refreshToken }),
          },
          false
        );
      }
      return { revoked: true };
    } finally {
      writeAuthStorage(null);
    }
  },

  getPortfolioSummary: (addresses: {
    evmAddress?: string;
    bitcoinAddress?: string;
    solanaAddress?: string;
    bitcoinTestnetAddress?: string;
    includeTestnets?: boolean;
  }) =>
    requestJson<PortfolioSummary>('/api/portfolio/summary', {
      method: 'POST',
      body: JSON.stringify(addresses),
    }),

  getNetworkBalances: (networkId: NetworkId, address: string) =>
    requestJson<NetworkBalanceResult>(`/api/networks/${networkId}/balances/${address}`),

  getNetworkFees: (networkId: NetworkId, from?: string, to?: string) => {
    const q = new URLSearchParams();
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    return requestJson<ProviderResponse<FeeEstimate>>(`/api/networks/${networkId}/fees?${q.toString()}`);
  },

  getNetworkHistory: (networkId: NetworkId, address: string) =>
    requestJson<ProviderResponse<NormalizedTransaction[]>>(
      `/api/networks/${networkId}/history/${address}`
    ),

  prepareEvmTx: (networkId: NetworkId, body: Record<string, unknown>) =>
    requestJson<{ status: string; unsignedTx: Record<string, any> }>(
      `/api/networks/${networkId}/prepare/evm`,
      { method: 'POST', body: JSON.stringify(body) }
    ),

  prepareBitcoinTx: (networkId: NetworkId, body: Record<string, unknown>) =>
    requestJson<{ status: string; unsignedTx: any }>(
      `/api/networks/${networkId}/prepare/bitcoin`,
      { method: 'POST', body: JSON.stringify(body) }
    ),

  prepareSolanaTx: (networkId: NetworkId, body: Record<string, unknown>) =>
    requestJson<{ status: string; unsignedTx: { serializedTransactionBase64: string } }>(
      `/api/networks/${networkId}/prepare/solana`,
      { method: 'POST', body: JSON.stringify(body) }
    ),

  simulateEvmTx: (body: {
    networkId: NetworkId;
    from: string;
    to: string;
    valueWei: string;
    data?: string;
    expectedChainId: number;
  }) =>
    requestJson<TransactionSimulationResult>('/api/security/simulate/evm', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  verifyAddress: (networkId: NetworkId, address: string) =>
    requestJson<{ networkId: NetworkId; address: string; valid: boolean; isSuspicious: boolean; warnings: any[] }>(
      '/api/security/verify-address',
      { method: 'POST', body: JSON.stringify({ networkId, address }) }
    ),

  broadcastTransaction: (networkId: NetworkId, signedPayload: string, walletAddress?: string) =>
    requestJson<ProviderResponse<{ txHash: string }>>(`/api/networks/${networkId}/broadcast`, {
      method: 'POST',
      body: JSON.stringify({ signedPayload, walletAddress }),
    }),

  getTopMarkets: (page = 1, perPage = 50) =>
    requestJson<ProviderResponse<MarketCoin[]>>(`/api/market/coins?page=${page}&perPage=${perPage}`),

  getTrendingCoins: () => requestJson<ProviderResponse<TrendingCoin[]>>('/api/market/trending'),

  searchCoins: (q: string) =>
    requestJson<ProviderResponse<Array<{ id: string; name: string; symbol: string; thumb: string; marketCapRank: number | null }>>>(
      `/api/market/search?q=${encodeURIComponent(q)}`
    ),

  getCoinDetails: (coinId: string, days = 7) =>
    requestJson<ProviderResponse<{ coin: any; chartUsd: MarketChartPoint[] }>>(
      `/api/market/coins/${encodeURIComponent(coinId)}?days=${days}`
    ),

  listPriceAlerts: () => requestJson<{ alerts: PriceAlertRule[] }>('/api/market/alerts'),

  createPriceAlert: (body: {
    coinId: string;
    symbol: string;
    targetPriceUsd: number;
    condition: 'above' | 'below';
  }) =>
    requestJson<{ alert: PriceAlertRule }>('/api/market/alerts', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  deletePriceAlert: (id: string) =>
    requestJson<{ removed: boolean }>(`/api/market/alerts/${id}`, { method: 'DELETE' }),

  getSwapTokens: (networkId: NetworkId) =>
    requestJson<{ networkId: NetworkId; tokens: Array<{ address: string; symbol: string; name: string; decimals: number; isNative: boolean }> }>(
      `/api/trade/swap/tokens/${networkId}`
    ),

  buildSwapApprovalTx: (body: { tokenAddress: string; spenderAddress: string; amountBaseUnits: string }) =>
    requestJson<{ status: string; approvalTx: { to: string; data: string; value: string } }>(
      '/api/trade/swap/approval-tx',
      { method: 'POST', body: JSON.stringify(body) }
    ),

  getSwapQuote: (body: SwapQuoteRequest) =>
    requestJson<ProviderResponse<SwapQuote>>('/api/trade/swap/quote', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getBridgeQuote: (body: BridgeQuoteRequest) =>
    requestJson<ProviderResponse<BridgeQuote>>('/api/trade/bridge/quote', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getFiatCapabilities: () => requestJson<Record<string, any>>('/api/trade/fiat/capabilities'),

  createFiatSession: (body: FiatRampSessionRequest) =>
    requestJson<FiatRampInfo>('/api/trade/fiat/session', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getAuditLogs: () => requestJson<{ logs: any[] }>('/api/security/audit-logs'),
};
