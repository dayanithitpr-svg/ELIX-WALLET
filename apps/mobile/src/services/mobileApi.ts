import type {
  ApiProviderHealth,
  BridgeQuote,
  BridgeQuoteRequest,
  FeeEstimate,
  FiatRampInfo,
  FiatRampSessionRequest,
  MarketCoin,
  NetworkId,
  NormalizedTransaction,
  PortfolioSummary,
  ProviderResponse,
  SwapQuote,
  SwapQuoteRequest,
  TransactionSimulationResult,
} from '@wallet/shared';

const BASE_URL = process.env.EXPO_PUBLIC_API_BASE_URL ?? 'http://localhost:4000';

export interface MobileAuthUser {
  id: string;
  email: string;
  displayName: string;
  provider: 'email' | 'google' | 'local';
  role: 'user' | 'admin';
}

export interface MobileAuthSession {
  accessToken: string;
  refreshToken: string;
  user: MobileAuthUser;
}

let activeSession: MobileAuthSession | null = null;
let sessionChangeHandler: ((next: MobileAuthSession | null) => void) | null = null;
let inflightMobileRefresh: Promise<MobileAuthSession | null> | null = null;

export function setMobileAuthSession(next: MobileAuthSession | null, notify = true): void {
  activeSession = next;
  if (notify && sessionChangeHandler) {
    sessionChangeHandler(next);
  }
}

export function getMobileAuthSession(): MobileAuthSession | null {
  return activeSession;
}

export function onMobileAuthSessionChange(handler: (next: MobileAuthSession | null) => void): void {
  sessionChangeHandler = handler;
}

const AUTH_EXEMPT_PATHS = new Set([
  '/api/auth/login',
  '/api/auth/register',
  '/api/auth/refresh',
  '/api/auth/logout',
  '/api/auth/google',
]);

async function refreshMobileSession(): Promise<MobileAuthSession | null> {
  if (inflightMobileRefresh) return inflightMobileRefresh;

  inflightMobileRefresh = (async () => {
    const current = activeSession;
    if (!current?.refreshToken) {
      setMobileAuthSession(null);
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
          setMobileAuthSession(null);
        }
        return null;
      }
      const next: MobileAuthSession = {
        accessToken: data.accessToken as string,
        refreshToken: data.refreshToken as string,
        user: current.user,
      };
      setMobileAuthSession(next);
      return next;
    } catch {
      return null;
    } finally {
      inflightMobileRefresh = null;
    }
  })();

  return inflightMobileRefresh;
}

async function mobileFetch<T>(path: string, init?: RequestInit, allowRefresh = true): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init?.headers as Record<string, string> | undefined) ?? {}),
  };
  if (activeSession?.accessToken && !headers.Authorization && !headers.authorization) {
    headers.Authorization = `Bearer ${activeSession.accessToken}`;
  }

  const res = await fetch(`${BASE_URL}${path}`, {
    ...init,
    headers,
  });

  if (
    res.status === 401 &&
    allowRefresh &&
    activeSession?.refreshToken &&
    !AUTH_EXEMPT_PATHS.has(path)
  ) {
    const refreshed = await refreshMobileSession();
    if (refreshed?.accessToken) {
      return mobileFetch<T>(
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
    throw new Error(detailMsg ?? data?.message ?? `HTTP ${res.status}`);
  }
  return data as T;
}

export const mobileApi = {
  registerAccount: async (body: { email: string; password: string; displayName?: string }) => {
    const session = await mobileFetch<MobileAuthSession>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    setMobileAuthSession(session);
    return session;
  },
  loginAccount: async (body: { email: string; password: string }) => {
    const session = await mobileFetch<MobileAuthSession>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    setMobileAuthSession(session);
    return session;
  },
  getCurrentUser: async () => {
    const res = await mobileFetch<{ user: MobileAuthUser }>('/api/auth/me');
    if (activeSession) {
      setMobileAuthSession({ ...activeSession, user: res.user });
    }
    return res;
  },
  logoutAccount: async () => {
    const refreshToken = activeSession?.refreshToken;
    try {
      if (refreshToken) {
        return await mobileFetch<{ revoked: boolean }>(
          '/api/auth/logout',
          { method: 'POST', body: JSON.stringify({ refreshToken }) },
          false
        );
      }
      return { revoked: true };
    } finally {
      setMobileAuthSession(null);
    }
  },
  getHealth: () =>
    mobileFetch<{ overall: string; providers: ApiProviderHealth[] }>('/api/health'),
  getPortfolio: (body: {
    evmAddress?: string;
    bitcoinAddress?: string;
    solanaAddress?: string;
    includeTestnets?: boolean;
  }) =>
    mobileFetch<PortfolioSummary>('/api/portfolio/summary', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getMarkets: () => mobileFetch<ProviderResponse<MarketCoin[]>>('/api/market/coins?perPage=30'),
  getCoinDetail: (coinId: string) =>
    mobileFetch<ProviderResponse<{ coin: any; chartUsd: Array<{ timestamp: number; price: number }> }>>(
      `/api/market/coins/${encodeURIComponent(coinId)}?days=7`
    ),
  getFees: (networkId: NetworkId, from?: string) =>
    mobileFetch<ProviderResponse<FeeEstimate>>(
      `/api/networks/${networkId}/fees${from ? `?from=${encodeURIComponent(from)}` : ''}`
    ),
  getHistory: (networkId: NetworkId, address: string) =>
    mobileFetch<ProviderResponse<NormalizedTransaction[]>>(
      `/api/networks/${networkId}/history/${address}`
    ),
  prepareEvm: (networkId: NetworkId, body: Record<string, unknown>) =>
    mobileFetch<{ unsignedTx: Record<string, any> }>(`/api/networks/${networkId}/prepare/evm`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  prepareBitcoin: (networkId: NetworkId, body: Record<string, unknown>) =>
    mobileFetch<{ unsignedTx: any }>(`/api/networks/${networkId}/prepare/bitcoin`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  prepareSolana: (networkId: NetworkId, body: Record<string, unknown>) =>
    mobileFetch<{ unsignedTx: { serializedTransactionBase64: string } }>(
      `/api/networks/${networkId}/prepare/solana`,
      { method: 'POST', body: JSON.stringify(body) }
    ),
  simulateEvm: (body: Record<string, unknown>) =>
    mobileFetch<TransactionSimulationResult>('/api/security/simulate/evm', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  broadcast: (networkId: NetworkId, signedPayload: string, walletAddress?: string) =>
    mobileFetch<ProviderResponse<{ txHash: string }>>(`/api/networks/${networkId}/broadcast`, {
      method: 'POST',
      body: JSON.stringify({ signedPayload, walletAddress }),
    }),
  getSwapQuote: (body: SwapQuoteRequest) =>
    mobileFetch<ProviderResponse<SwapQuote>>('/api/trade/swap/quote', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getBridgeQuote: (body: BridgeQuoteRequest) =>
    mobileFetch<ProviderResponse<BridgeQuote>>('/api/trade/bridge/quote', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  createFiatSession: (body: FiatRampSessionRequest) =>
    mobileFetch<FiatRampInfo>('/api/trade/fiat/session', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getAuditLogs: () => mobileFetch<{ logs: any[] }>('/api/security/audit-logs'),
};
