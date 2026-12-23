import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { deriveAllAddresses } from '@wallet/core';
import {
  computeSpendableAndValidateSend,
  MAINNET_NETWORK_IDS,
  TESTNET_NETWORK_IDS,
} from '@wallet/shared';

const testMnemonic =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const account1 = deriveAllAddresses(testMnemonic, 0, 'Account 1');

const mockWalletState = {
  screen: 'home' as string,
  setScreen: vi.fn(),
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
  accounts: [account1],
  activeAccountIndex: 0,
  setActiveAccountIndex: vi.fn(),
  activeAccount: account1,
  autoLockMinutes: 5,
  setAutoLockMinutes: vi.fn(),
  watchlist: ['ethereum'],
  toggleWatchlist: vi.fn(),
  customTokens: [],
  hiddenTokens: [],
  authUser: {
    id: 'user-1',
    email: 'user@example.com',
    displayName: 'ELIX User',
    provider: 'email' as const,
    role: 'user' as const,
  },
  authLoading: false,
  biometricEnabled: false,
  biometricCredential: null,
  biometricCredentials: [],
  biometricPrfUnlockAvailable: false,
  currentDeviceId: 'dev-1',
  saveNewVault: vi.fn(),
  unlockWithPin: vi.fn(),
  lockWallet: vi.fn(),
  addDerivedAccount: vi.fn(),
  exportEncryptedBackup: vi.fn(),
  copyWithAutoClear: vi.fn(),
  wipeLocalVault: vi.fn(),
  changeWalletPin: vi.fn(),
  enrollBiometrics: vi.fn(),
  disableBiometrics: vi.fn(),
  logoutAccount: vi.fn(),
};

vi.mock('lucide-react', () => {
  const Icon = () => null;
  return {
    AlertTriangle: Icon,
    ArrowDownLeft: Icon,
    ArrowLeft: Icon,
    ArrowLeftRight: Icon,
    ArrowUpRight: Icon,
    Banknote: Icon,
    Camera: Icon,
    CheckCircle2: Icon,
    ChevronDown: Icon,
    ChevronUp: Icon,
    Copy: Icon,
    CreditCard: Icon,
    ExternalLink: Icon,
    Fingerprint: Icon,
    GitBranch: Icon,
    Globe: Icon,
    Lock: Icon,
    QrCode: Icon,
    RefreshCw: Icon,
    Search: Icon,
    ShieldAlert: Icon,
    ShieldCheck: Icon,
  };
});

vi.mock('../src/state/WalletContext', async () => {
  const actual = await vi.importActual<typeof import('../src/state/WalletContext')>(
    '../src/state/WalletContext'
  );
  return {
    ...actual,
    useWallet: () => mockWalletState,
  };
});

import {
  buildNetworkAssetsGroup,
  NetworkDropdown,
} from '../src/components/wallet/WalletWidgets';
import { HomeDashboardScreen, PortfolioScreen } from '../src/screens/HomePortfolioScreens';
import { SendScreen, SettingsScreen } from '../src/screens/TransferAdminScreens';

describe('UI & Account Management Refinement', () => {
  it('removes Estimated Network Fee and Slow/Standard/Fast selectors from SendScreen while preserving gas safety validation', () => {
    const html = renderToStaticMarkup(React.createElement(SendScreen));

    expect(html).not.toContain('Estimated Network Fee');
    expect(html).not.toContain('>Slow<');
    expect(html).not.toContain('>Standard<');
    expect(html).not.toContain('>Fast<');
    expect(html).not.toContain('Network Gas Fee');
    expect(html).toContain('Transaction Amount');

    // Verify internal gas safety math still reserves gas
    const check = computeSpendableAndValidateSend({
      amountText: '1.0',
      decimals: 18,
      family: 'evm',
      isNative: true,
      assetRawBalance: '1000000000000000000',
      nativeRawBalance: '1000000000000000000',
      estimatedGasFeeNativeFormatted: '0.005',
      nativeDecimals: 18,
    });
    expect(check.valid).toBe(false);
    expect(check.spendableFormatted).toBe('0.995');
  });

  it('groups Native assets and network-specific Tokens underneath each network without cross-network leakage', () => {
    const ethGroup = buildNetworkAssetsGroup('ethereum', {
      networkId: 'ethereum',
      address: account1.evmAddress,
      status: 'ok',
      provider: 'TestRPC',
      lastUpdated: null,
      nativeBalance: {
        networkId: 'ethereum',
        contractAddress: null,
        symbol: 'ETH',
        name: 'Ethereum',
        decimals: 18,
        rawBalance: '500000000000000000',
        formattedBalance: '0.5',
        isNative: true,
      },
      tokens: [],
    });
    expect(ethGroup.nativeAsset.symbol).toBe('ETH');
    expect(ethGroup.nativeAsset.isNative).toBe(true);
    expect(ethGroup.tokens.every((t) => t.networkId === 'ethereum')).toBe(true);
    expect(ethGroup.tokens.some((t) => t.symbol === 'USDC')).toBe(true);

    const btcGroup = buildNetworkAssetsGroup('bitcoin', null);
    expect(btcGroup.nativeAsset.symbol).toBe('BTC');
    expect(btcGroup.tokens).toHaveLength(0);

    const solGroup = buildNetworkAssetsGroup('solana', null);
    expect(solGroup.nativeAsset.symbol).toBe('SOL');
    expect(solGroup.tokens.every((t) => t.networkId === 'solana')).toBe(true);

    const portfolioHtml = renderToStaticMarkup(React.createElement(PortfolioScreen));
    expect(portfolioHtml).toContain('Native');
    expect(portfolioHtml).toContain('USDC');
  });

  it('renders NetworkDropdown with all supported networks on the main page and shows active unlocked address + Copy icon', () => {
    const dropdownHtml = renderToStaticMarkup(
      React.createElement(NetworkDropdown, {
        value: 'ethereum',
        onChange: vi.fn(),
        networks: [...MAINNET_NETWORK_IDS, ...TESTNET_NETWORK_IDS],
      })
    );
    expect(dropdownHtml).toContain('Ethereum Mainnet');

    const homeHtml = renderToStaticMarkup(React.createElement(HomeDashboardScreen));
    expect(homeHtml).toContain('Active Network');
    expect(homeHtml).toContain('0x9858...da94');
    expect(homeHtml).toContain('Copy selected network address');
    expect(homeHtml).toContain('Native');
  });

  it('renders Change Password with Current Password, Forgot Password link below it, New/Confirm Password, and separate-key notice under Settings Security', () => {
    const settingsHtml = renderToStaticMarkup(React.createElement(SettingsScreen));

    expect(settingsHtml).toContain('Security — Change Password');
    expect(settingsHtml).toContain('Current Password');
    expect(settingsHtml).toContain('Forgot Password?');
    expect(settingsHtml).toContain('New Password');
    expect(settingsHtml).toContain('Confirm New Password');
    expect(settingsHtml).toContain('Change Password');
    expect(settingsHtml).toContain('Account password recovery never decrypts, replaces, or resets your wallet seed phrase or private keys');

    // Verify "Forgot Password?" appears directly after "Current Password" and before "New Password"
    const idxCurrent = settingsHtml.indexOf('Current Password');
    const idxForgot = settingsHtml.indexOf('Forgot Password?');
    const idxNew = settingsHtml.indexOf('New Password');
    expect(idxCurrent).toBeGreaterThan(-1);
    expect(idxForgot).toBeGreaterThan(idxCurrent);
    expect(idxNew).toBeGreaterThan(idxForgot);
  });
});
