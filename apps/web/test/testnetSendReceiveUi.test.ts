import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { deriveAllAddresses } from '@wallet/core';
import {
  isValidRecipientAddressForNetwork,
  type CustomTokenConfig,
} from '@wallet/shared';

const testMnemonic =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const testAccount = deriveAllAddresses(testMnemonic, 0, 'Account 1');

const mockWalletState = {
  screen: 'send' as string,
  previousScreen: null as string | null,
  setScreen: vi.fn(),
  goBack: vi.fn(),
  selectedCoinId: 'ethereum',
  setSelectedCoinId: vi.fn(),
  selectedNetworkId: 'sepolia' as
    | 'ethereum'
    | 'sepolia'
    | 'bitcoin-testnet'
    | 'solana-devnet',
  setSelectedNetworkId: vi.fn(),
  theme: 'light' as const,
  toggleTheme: vi.fn(),
  fiatCurrency: 'USD' as const,
  setFiatCurrency: vi.fn(),
  // Explicitly false to confirm Send and Receive expose testnets when Testnet environment is active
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
  customTokens: [] as CustomTokenConfig[],
  hiddenTokens: [] as string[],
  addCustomToken: vi.fn(() => ({ ok: true })),
  removeCustomToken: vi.fn(),
  hideToken: vi.fn(),
  unhideToken: vi.fn(),
  authUser: null,
  authLoading: false,
  currentDeviceId: 'dev-testnet-ui',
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
    AlertTriangle: Icon,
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
    QrCode: Icon,
    RefreshCw: Icon,
    Search: Icon,
    Send: Icon,
    ShieldAlert: Icon,
    ShieldCheck: Icon,
    X: Icon,
  };
});

vi.mock('../src/state/WalletContext.js', () => ({
  useWallet: () => mockWalletState,
}));

import {
  formatReceiveQrPayload,
  ReceiveScreen,
  SendScreen,
} from '../src/screens/TransferAdminScreens.js';

describe('Send & Receive Testnet UI, Token Isolation & QR Payloads', () => {
  it('renders SendScreen Testnet environment with Sepolia, BTC Testnet, SOL Devnet and Sepolia-only tokens', () => {
    mockWalletState.selectedNetworkId = 'sepolia';
    mockWalletState.includeTestnets = false;

    const html = renderToStaticMarkup(React.createElement(SendScreen));

    expect(html).toContain('Network Environment');
    expect(html).toContain('Mainnet');
    expect(html).toContain('Testnet');
    expect(html).toContain('Ethereum Sepolia');
    expect(html).toContain('Bitcoin Testnet');
    expect(html).toContain('Solana Devnet');
    expect(html).toContain('Devnet');
    expect(html).toContain('Chain ID 11155111');
    expect(html).toContain(testAccount.evmAddress);
    expect(html).toContain('WETH — Token');
    expect(html).toContain('USDC — Token');
    expect(html).not.toContain('WBTC');
    expect(html).toContain('Expected format: 0x... (Sepolia EVM address, Chain ID 11155111)');
  });

  it('renders SendScreen for Bitcoin Testnet and Solana Devnet with exact derived addresses and hints', () => {
    mockWalletState.selectedNetworkId = 'bitcoin-testnet';
    const btcHtml = renderToStaticMarkup(React.createElement(SendScreen));
    expect(btcHtml).toContain('Bitcoin Testnet');
    expect(btcHtml).toContain(testAccount.bitcoinTestnetAddress);
    expect(btcHtml).toContain('tb1... / m... / n... / 2... (Bitcoin Testnet)');

    mockWalletState.selectedNetworkId = 'solana-devnet';
    const solHtml = renderToStaticMarkup(React.createElement(SendScreen));
    expect(solHtml).toContain('Solana Devnet');
    expect(solHtml).toContain('Devnet');
    expect(solHtml).toContain(testAccount.solanaAddress);
    expect(solHtml).toContain('Base58 address (Solana Devnet)');
  });

  it('renders ReceiveScreen Testnet environment with derived testnet addresses, Native/Token labels, and safe URIs', () => {
    mockWalletState.selectedNetworkId = 'sepolia';
    const sepRecvHtml = renderToStaticMarkup(React.createElement(ReceiveScreen));
    expect(sepRecvHtml).toContain('Ethereum Sepolia');
    expect(sepRecvHtml).toContain('Bitcoin Testnet');
    expect(sepRecvHtml).toContain('Solana Devnet');
    expect(sepRecvHtml).toContain('Supported Assets on Sepolia');
    expect(sepRecvHtml).toContain('Native');
    expect(sepRecvHtml).toContain('Token');
    expect(sepRecvHtml).toContain('USDC');
    expect(sepRecvHtml).toContain('WETH');
    expect(sepRecvHtml).toContain('ethereum:...@11155111');
    expect(sepRecvHtml).not.toContain('Wrapped BTC');

    mockWalletState.selectedNetworkId = 'bitcoin-testnet';
    const btcRecvHtml = renderToStaticMarkup(React.createElement(ReceiveScreen));
    expect(btcRecvHtml).toContain(testAccount.bitcoinTestnetAddress);
    expect(btcRecvHtml).toContain("m/84&#x27;/1&#x27;/0&#x27;/0/0");
    expect(btcRecvHtml).toContain('tBTC');

    mockWalletState.selectedNetworkId = 'solana-devnet';
    const solRecvHtml = renderToStaticMarkup(React.createElement(ReceiveScreen));
    expect(solRecvHtml).toContain(testAccount.solanaAddress);
    expect(solRecvHtml).toContain('Devnet');
    expect(solRecvHtml).toContain('solana:...cluster=devnet');
  });

  it('generates network-specific testnet QR URIs and rejects mismatched addresses', () => {
    expect(formatReceiveQrPayload('sepolia', testAccount.evmAddress, true)).toBe(
      `ethereum:${testAccount.evmAddress}@11155111`
    );
    expect(formatReceiveQrPayload('bitcoin-testnet', testAccount.bitcoinTestnetAddress, true)).toBe(
      `bitcoin:${testAccount.bitcoinTestnetAddress}`
    );
    expect(formatReceiveQrPayload('solana-devnet', testAccount.solanaAddress, true)).toBe(
      `solana:${testAccount.solanaAddress}?cluster=devnet`
    );

    // Reject cross-network mainnet addresses in testnet QR generation
    expect(formatReceiveQrPayload('bitcoin-testnet', testAccount.bitcoinAddress, true)).toBe('');
    expect(formatReceiveQrPayload('bitcoin-testnet', testAccount.bitcoinAddress, false)).toBe('');
    expect(formatReceiveQrPayload('solana-devnet', testAccount.evmAddress, true)).toBe('');

    expect(isValidRecipientAddressForNetwork('bitcoin-testnet', testAccount.bitcoinAddress).valid).toBe(false);
  });
});
