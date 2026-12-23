import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const mockWallet = {
  screen: 'trading' as const,
  setScreen: vi.fn(),
  goBack: vi.fn(),
  selectedCoinId: 'bitcoin',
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
  activeMnemonic: null,
  accounts: [],
  activeAccountIndex: 0,
  setActiveAccountIndex: vi.fn(),
  activeAccount: null,
  autoLockMinutes: 5,
  setAutoLockMinutes: vi.fn(),
  watchlist: ['bitcoin'],
  toggleWatchlist: vi.fn(),
  authUser: null,
  authLoading: false,
  currentDeviceId: 'dev-1',
  biometricEnabled: false,
  biometricCredential: null,
  biometricCredentials: [],
  biometricPrfUnlockAvailable: false,
  pinFailedAttempts: 0,
  pinCooldownUntil: null,
  loginAccount: vi.fn(),
  registerAccount: vi.fn(),
  logoutAccount: vi.fn(),
  saveNewVault: vi.fn(),
  unlockWithPin: vi.fn(),
  unlockVaultWithPin: vi.fn(),
  changeWalletPin: vi.fn(),
  authenticateBiometrics: vi.fn(),
  enrollBiometrics: vi.fn(),
  disableBiometrics: vi.fn(),
  lockWallet: vi.fn(),
  addDerivedAccount: vi.fn(),
  exportEncryptedBackup: vi.fn(),
  copyWithAutoClear: vi.fn(),
  wipeLocalVault: vi.fn(),
};

vi.mock('lucide-react', () => {
  const Icon = () => null;
  return {
    Activity: Icon,
    ArrowLeft: Icon,
    ArrowLeftRight: Icon,
    CreditCard: Icon,
    GitBranch: Icon,
    RefreshCw: Icon,
    Search: Icon,
    Star: Icon,
  };
});

vi.mock('../src/state/WalletContext', () => ({
  useWallet: () => mockWallet,
}));

import { SwapScreen, TradingScreen } from '../src/screens/MarketTradeScreens';

describe('Simplified Trade Module (No Graph / No Overview Tab)', () => {
  it('completely removes CandlestickChart, Overview tab, and chart-only controls from TradingScreen', () => {
    const html = renderToStaticMarkup(React.createElement(TradingScreen));
    expect(html).toContain('Token Swap');
    expect(html).toContain('Swap Network');
    expect(html).not.toContain('>Overview<');
    expect(html).not.toContain('Trade Terminal');
    expect(html).not.toContain('CEX (Binance)');
    expect(html).not.toContain('DEX Pools');
    expect(html).not.toContain('Candlestick');
    expect(html).not.toContain('15m');
    expect(html).not.toContain('Order Book');
  });

  it('keeps Swap, Bridge, and Markets sub-navigation with Swap & Token selectors intact', () => {
    const html = renderToStaticMarkup(React.createElement(SwapScreen));
    expect(html).toContain('>Swap<');
    expect(html).toContain('>Bridge<');
    expect(html).toContain('>Markets<');
    expect(html).toContain('id="swap-network"');
    expect(html).toContain('Get Swap Quote');
  });
});
