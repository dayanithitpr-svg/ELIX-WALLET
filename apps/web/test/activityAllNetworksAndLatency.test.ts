import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SUPPORTED_NETWORKS, type CustomTokenConfig, type NormalizedTransaction } from '@wallet/shared';
import { deriveAllAddresses } from '@wallet/core';

const testMnemonic =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const testAccount = deriveAllAddresses(testMnemonic, 0, 'Account 1');

const mockWalletState = {
  screen: 'history' as string,
  previousScreen: null as string | null,
  setScreen: vi.fn(),
  goBack: vi.fn(),
  selectedCoinId: 'bitcoin',
  setSelectedCoinId: vi.fn(),
  selectedNetworkId: 'sepolia' as const,
  setSelectedNetworkId: vi.fn(),
  theme: 'light' as const,
  toggleTheme: vi.fn(),
  fiatCurrency: 'USD' as const,
  setFiatCurrency: vi.fn(),
  // Deliberately false to confirm Activity does not silently hide testnet chains or records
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
  watchlist: ['bitcoin'],
  toggleWatchlist: vi.fn(),
  customTokens: [] as CustomTokenConfig[],
  hiddenTokens: [] as string[],
  addCustomToken: vi.fn(() => ({ ok: true })),
  removeCustomToken: vi.fn(),
  hideToken: vi.fn(),
  unhideToken: vi.fn(),
  authUser: null,
  authLoading: false,
  currentDeviceId: 'dev-activity-test',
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
    ArrowDownLeft: Icon,
    ArrowLeft: Icon,
    ArrowLeftRight: Icon,
    Banknote: Icon,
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
    PanelLeftClose: Icon,
    PanelLeftOpen: Icon,
    PieChart: Icon,
    RefreshCw: Icon,
    Search: Icon,
    Settings: Icon,
    Shield: Icon,
    ShieldAlert: Icon,
    ShieldCheck: Icon,
    Send: Icon,
    Sliders: Icon,
    Sparkles: Icon,
    Sun: Icon,
    Moon: Icon,
    Trash2: Icon,
    TrendingUp: Icon,
    Wallet: Icon,
    X: Icon,
    ChevronDown: Icon,
    ChevronLeft: Icon,
    ChevronRight: Icon,
    AlertTriangle: Icon,
    Plus: Icon,
    QrCode: Icon,
    Key: Icon,
    Eye: Icon,
    EyeOff: Icon,
  };
});

vi.mock('../src/state/WalletContext.js', () => ({
  useWallet: () => mockWalletState,
}));

const sampleMixedTransactions: NormalizedTransaction[] = Array.from({ length: 24 }, (_, idx) => {
  const cycle = idx % 4;
  const networkId =
    cycle === 0
      ? ('sepolia' as const)
      : cycle === 1
        ? ('bitcoin-testnet' as const)
        : cycle === 2
          ? ('solana-devnet' as const)
          : ('ethereum' as const);
  return {
    hash: `0xtx-${idx.toString().padStart(2, '0')}${'a'.repeat(58)}`,
    networkId,
    family: SUPPORTED_NETWORKS[networkId].family,
    type: idx % 2 === 0 ? 'send' : 'receive',
    status: idx === 0 ? 'pending' : 'confirmed',
    from: testAccount.evmAddress,
    to: '0x1111111111111111111111111111111111111111',
    amount: '0.1',
    rawAmount: '100000000000000000',
    symbol: SUPPORTED_NETWORKS[networkId].symbol,
    timestamp: new Date(Date.UTC(2026, 11, 22, 5, 24 - idx, 0)).toISOString(),
    explorerUrl: SUPPORTED_NETWORKS[networkId].explorerUrl,
  };
});

vi.mock('../src/hooks/useWalletData.js', async () => {
  const actual = await vi.importActual<typeof import('../src/hooks/useWalletData.js')>(
    '../src/hooks/useWalletData.js'
  );
  return {
    ...actual,
    useRecentActivity: () => ({
      transactions: sampleMixedTransactions,
      totalCount: 32,
      hasMore: true,
      loading: false,
      refreshing: false,
      error: null,
      unavailableNetworks: [],
      refresh: vi.fn(),
    }),
  };
});

import { ALL_SUPPORTED_NETWORK_IDS } from '../src/hooks/useWalletData.js';
import { TransactionHistoryScreen } from '../src/screens/TransferAdminScreens.js';

describe('Activity All Networks Filter, Testnet Visibility & Pagination', () => {
  it('renders All Networks plus all 11 configured networks even when includeTestnets is false', () => {
    const html = renderToStaticMarkup(React.createElement(TransactionHistoryScreen));

    expect(html).toContain('All Networks');
    expect(ALL_SUPPORTED_NETWORK_IDS).toHaveLength(11);

    for (const netId of ALL_SUPPORTED_NETWORK_IDS) {
      const net = SUPPORTED_NETWORKS[netId];
      expect(html).toContain(`value="${netId}"`);
      expect(html).toContain(net.name);
    }

    // Must not fabricate unsupported networks like Base or Linea
    expect(html).not.toContain('>Base<');
    expect(html).not.toContain('>Linea<');
  });

  it('displays visible Testnet/Devnet badges alongside network names and renders pagination controls', () => {
    const html = renderToStaticMarkup(React.createElement(TransactionHistoryScreen));

    expect(html).toContain('Sepolia');
    expect(html).toContain('BTC Testnet');
    expect(html).toContain('SOL Devnet');
    expect(html).toContain('Testnet');
    expect(html).toContain('Devnet');
    expect(html).toContain('Mainnet');

    // Pagination for >20 entries and backend hasMore support
    expect(html).toContain('Page 1 of 2 · Showing 20 of 24');
    expect(html).toContain('Page 1 of 2');
    expect(html).toContain('Previous');
    expect(html).toContain('Next');
    expect(html).toContain('Load More');
  });
});
