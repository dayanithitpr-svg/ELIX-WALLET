import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { deriveAllAddresses } from '@wallet/core';

const testMnemonic =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const account1 = deriveAllAddresses(testMnemonic, 0, 'Account 1');

const mockWalletState = {
  screen: 'home' as const,
  setScreen: vi.fn(),
  selectedCoinId: 'bitcoin',
  setSelectedCoinId: vi.fn(),
  selectedNetworkId: 'ethereum' as const,
  setSelectedNetworkId: vi.fn(),
  theme: 'dark' as const,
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
  accounts: [account1],
  activeAccountIndex: 0,
  setActiveAccountIndex: vi.fn(),
  activeAccount: account1,
  autoLockMinutes: 5,
  setAutoLockMinutes: vi.fn(),
  watchlist: ['bitcoin'],
  toggleWatchlist: vi.fn(),
  optionalUser: null,
  setOptionalUser: vi.fn(),
  saveNewVault: vi.fn(),
  unlockWithPin: vi.fn(),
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
    CheckCircle2: Icon,
    Copy: Icon,
    CreditCard: Icon,
    ExternalLink: Icon,
    Fingerprint: Icon,
    GitBranch: Icon,
    Globe: Icon,
    Lock: Icon,
    RefreshCw: Icon,
    Search: Icon,
    ShieldAlert: Icon,
    ShieldCheck: Icon,
  };
});

vi.mock('../src/state/WalletContext', () => ({
  useWallet: () => mockWalletState,
}));

import { HomeDashboardScreen } from '../src/screens/HomePortfolioScreens';
import { ReceiveScreen } from '../src/screens/TransferAdminScreens';

describe('Dashboard & Receive rendered component invariants', () => {
  it('removes Derived Public Addresses, EVM/BTC/SOL addresses, and Copy buttons from Dashboard', () => {
    mockWalletState.hasVault = true;
    mockWalletState.isUnlocked = true;
    mockWalletState.activeAccount = account1;

    const html = renderToStaticMarkup(React.createElement(HomeDashboardScreen));

    expect(html).toContain('ELIX WALLET Dashboard');
    expect(html).toContain('Total Multi-Chain Portfolio');
    expect(html).toContain('Send');
    expect(html).toContain('Receive');
    expect(html).not.toContain('Derived Public Addresses');
    expect(html).not.toContain(account1.evmAddress);
    expect(html).not.toContain(account1.bitcoinAddress);
    expect(html).not.toContain(account1.solanaAddress);
    expect(html).not.toContain('>Copy<');
  });

  it('renders clean empty state on ReceiveScreen before wallet creation with no QR or Copy', () => {
    mockWalletState.hasVault = false;
    mockWalletState.isUnlocked = false;
    mockWalletState.activeAccount = null;

    const html = renderToStaticMarkup(React.createElement(ReceiveScreen));

    expect(html).toContain('Create or import a wallet to receive crypto.');
    expect(html).not.toContain('Copy Address');
    expect(html).not.toContain('Wallet QR Code');
  });

  it('renders locked state on ReceiveScreen when wallet is locked without exposing addresses', () => {
    mockWalletState.hasVault = true;
    mockWalletState.isUnlocked = false;
    mockWalletState.activeAccount = null;

    const html = renderToStaticMarkup(React.createElement(ReceiveScreen));

    expect(html).toContain('Unlock your wallet to receive crypto.');
    expect(html).not.toContain(account1.evmAddress);
    expect(html).not.toContain('Copy Address');
  });

  it('renders real derived address and Copy Address button on ReceiveScreen when unlocked', () => {
    mockWalletState.hasVault = true;
    mockWalletState.isUnlocked = true;
    mockWalletState.activeAccount = account1;

    const html = renderToStaticMarkup(React.createElement(ReceiveScreen));

    expect(html).toContain(account1.evmAddress);
    expect(html).toContain("m/44&#x27;/60&#x27;/0&#x27;/0/0");
    expect(html).toContain('Copy Address');
  });
});
