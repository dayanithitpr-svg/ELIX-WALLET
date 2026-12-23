import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deriveAllAddresses } from '@wallet/core';

const testMnemonic =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const testAccount = deriveAllAddresses(testMnemonic, 0, 'Account 1');

const mockWallet = {
  screen: 'portfolio' as string,
  previousScreen: 'home' as string | null,
  canGoBack: true,
  setScreen: vi.fn(),
  goBack: vi.fn(),
  registerModalDismiss: vi.fn(() => () => undefined),
  selectedCoinId: 'ethereum',
  setSelectedCoinId: vi.fn(),
  selectedNetworkId: 'ethereum' as const,
  setSelectedNetworkId: vi.fn(),
  theme: 'light' as const,
  toggleTheme: vi.fn(),
  fiatCurrency: 'USD' as const,
  setFiatCurrency: vi.fn(),
  includeTestnets: false,
  setIncludeTestnets: vi.fn(),
  hasVault: true,
  isUnlocked: true,
  pendingMnemonic: null,
  setPendingMnemonic: vi.fn(),
  activeMnemonic: testMnemonic,
  accounts: [testAccount],
  activeAccountIndex: 0,
  setActiveAccountIndex: vi.fn(),
  activeAccount: testAccount,
  autoLockMinutes: 5,
  setAutoLockMinutes: vi.fn(),
  watchlist: ['ethereum'],
  toggleWatchlist: vi.fn(),
  customTokens: [],
  hiddenTokens: [],
  authUser: {
    id: 'u1',
    email: 'user@example.com',
    displayName: 'User',
    provider: 'email' as const,
    role: 'user' as const,
  },
  authLoading: false,
  currentDeviceId: 'dev-1',
  biometricEnabled: false,
  biometricCredential: null,
  biometricCredentials: [],
  biometricPrfUnlockAvailable: false,
  pinFailedAttempts: 0,
  pinCooldownUntil: null,
  lockWallet: vi.fn(),
  addDerivedAccount: vi.fn(),
  exportEncryptedBackup: vi.fn(),
  copyWithAutoClear: vi.fn(),
  wipeLocalVault: vi.fn(),
};

vi.mock('lucide-react', () => {
  const Icon = () => null;
  return {
    ArrowDownLeft: Icon,
    ArrowLeft: Icon,
    ArrowLeftRight: Icon,
    ArrowUpRight: Icon,
    Banknote: Icon,
    Camera: Icon,
    CheckCircle2: Icon,
    Copy: Icon,
    CreditCard: Icon,
    ExternalLink: Icon,
    Fingerprint: Icon,
    GitBranch: Icon,
    Globe: Icon,
    History: Icon,
    LayoutDashboard: Icon,
    Lock: Icon,
    Menu: Icon,
    MoreVertical: Icon,
    PanelLeftClose: Icon,
    PanelLeftOpen: Icon,
    PieChart: Icon,
    QrCode: Icon,
    RefreshCw: Icon,
    Search: Icon,
    Settings: Icon,
    Shield: Icon,
    ShieldAlert: Icon,
    ShieldCheck: Icon,
    Star: Icon,
    X: Icon,
  };
});

vi.mock('../src/state/WalletContext', async () => {
  const actual = await vi.importActual<typeof import('../src/state/WalletContext')>(
    '../src/state/WalletContext'
  );
  return {
    ...actual,
    useWallet: () => mockWallet,
    useOptionalWallet: () => mockWallet,
  };
});

import {
  pushScreenHistory,
  stepBackScreenHistory,
  type NavigationHistoryState,
} from '../src/state/WalletContext';
import { apiClient, clearInflightRequestCache } from '../src/services/apiClient';
import { computeNextPollDelayMs, clearWalletDataCaches } from '../src/hooks/useWalletData';
import { PortfolioScreen } from '../src/screens/HomePortfolioScreens';
import { BridgeScreen, MarketScreen, SwapScreen } from '../src/screens/MarketTradeScreens';
import {
  NetworkManagementScreen,
  ReceiveScreen,
  SendScreen,
  SettingsScreen,
  TransactionHistoryScreen,
} from '../src/screens/TransferAdminScreens';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  clearWalletDataCaches();
  vi.restoreAllMocks();
});

describe('Navigation History, Consistent Back Buttons, Request Dedup & Auto-Refresh Backoff', () => {
  it('maintains multi-step screen history without duplicates and returns to actual previous pages', () => {
    let nav: NavigationHistoryState = { stack: ['home'], index: 0 };
    nav = pushScreenHistory(nav, 'portfolio');
    nav = pushScreenHistory(nav, 'portfolio'); // duplicate ignored
    nav = pushScreenHistory(nav, 'asset-details');
    nav = pushScreenHistory(nav, 'settings');
    expect(nav.stack).toEqual(['home', 'portfolio', 'asset-details', 'settings']);
    expect(nav.index).toBe(3);

    nav = stepBackScreenHistory(nav, 'home');
    expect(nav.stack[nav.index]).toBe('asset-details');
    nav = stepBackScreenHistory(nav, 'home');
    expect(nav.stack[nav.index]).toBe('portfolio');
    nav = stepBackScreenHistory(nav, 'home');
    expect(nav.stack[nav.index]).toBe('home');

    // Stepping back when already at home stays on home; stepping back on a deep single page falls back to home
    nav = stepBackScreenHistory(nav, 'home');
    expect(nav.stack[nav.index]).toBe('home');

    const isolatedNav = stepBackScreenHistory({ stack: ['settings'], index: 0 }, 'home');
    expect(isolatedNav.stack[isolatedNav.index]).toBe('home');

    // Transitioning from auth screen ('login') into unlocked wallet ('home') resets auth history cleanly
    const postUnlock = pushScreenHistory({ stack: ['login'], index: 0 }, 'home');
    expect(postUnlock).toEqual({ stack: ['home'], index: 0 });
  });

  it('renders an accessible top-left Back button across all navigable pages and subpages', () => {
    const components = [
      PortfolioScreen,
      SendScreen,
      ReceiveScreen,
      TransactionHistoryScreen,
      NetworkManagementScreen,
      SettingsScreen,
      SwapScreen,
      BridgeScreen,
      MarketScreen,
    ];

    for (const Comp of components) {
      const html = renderToStaticMarkup(React.createElement(Comp));
      expect(html).toContain('aria-label="Go back to previous page"');
      expect(html).toContain('>Back<');
    }
  });

  it('deduplicates concurrent identical GET and portfolio summary requests in apiClient', async () => {
    clearInflightRequestCache();
    let callCount = 0;
    globalThis.fetch = vi.fn(async () => {
      callCount += 1;
      await new Promise((r) => setTimeout(r, 15));
      return new Response(
        JSON.stringify({
          overall: 'CONNECTED',
          environment: 'testnet',
          networkEnvironment: 'testnet',
          mainnetTransactionsEnabled: false,
          checkedAt: new Date().toISOString(),
          providers: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as unknown as typeof fetch;

    const [a, b, c] = await Promise.all([
      apiClient.getHealth(),
      apiClient.getHealth(),
      apiClient.getHealth(),
    ]);

    expect(callCount).toBe(1);
    expect(a.overall).toBe('CONNECTED');
    expect(b).toEqual(a);
    expect(c).toEqual(a);
  });

  it('computes bounded exponential backoff intervals on provider failures for background auto-refresh', () => {
    expect(computeNextPollDelayMs(30_000, 0)).toBe(30_000);
    expect(computeNextPollDelayMs(30_000, 1)).toBe(60_000);
    expect(computeNextPollDelayMs(30_000, 2)).toBe(120_000);
    expect(computeNextPollDelayMs(30_000, 5)).toBe(120_000);
  });
});
