import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deriveAllAddresses } from '@wallet/core';
import {
  isValidRecipientAddressForNetwork,
  MAINNET_NETWORK_IDS,
  parseAndValidateScannedRecipient,
  TESTNET_NETWORK_IDS,
  type CustomTokenConfig,
} from '@wallet/shared';

const testMnemonic =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const account0 = deriveAllAddresses(testMnemonic, 0, 'Account 1');
const account1 = deriveAllAddresses(testMnemonic, 1, 'Trading Vault');
const account2 = deriveAllAddresses(testMnemonic, 2, 'Cold Savings');

const mockState = {
  screen: 'accounts' as string,
  previousScreen: 'settings' as string | null,
  canGoBack: true,
  setScreen: vi.fn(),
  goBack: vi.fn(),
  registerModalDismiss: vi.fn(() => () => {}),
  selectedCoinId: 'ethereum',
  setSelectedCoinId: vi.fn(),
  selectedNetworkId: 'sepolia' as
    | 'ethereum'
    | 'sepolia'
    | 'bitcoin'
    | 'bitcoin-testnet'
    | 'solana'
    | 'solana-devnet',
  setSelectedNetworkId: vi.fn(),
  theme: 'light' as const,
  toggleTheme: vi.fn(),
  fiatCurrency: 'USD' as const,
  setFiatCurrency: vi.fn(),
  includeTestnets: true,
  setIncludeTestnets: vi.fn(),
  hasVault: true,
  isUnlocked: true,
  pendingMnemonic: null,
  setPendingMnemonic: vi.fn(),
  activeMnemonic: testMnemonic,
  accounts: [account0, account1, account2],
  activeAccountIndex: 0,
  setActiveAccountIndex: vi.fn(),
  activeAccount: account0,
  pinnedAccountIndices: [2],
  renameAccount: vi.fn(() => ({ ok: true })),
  togglePinAccount: vi.fn(),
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
  currentDeviceId: 'dev-phase10c',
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
    Check: Icon,
    CheckCircle2: Icon,
    Copy: Icon,
    CreditCard: Icon,
    ExternalLink: Icon,
    Eye: Icon,
    Fingerprint: Icon,
    GitBranch: Icon,
    Globe: Icon,
    History: Icon,
    LayoutDashboard: Icon,
    Lock: Icon,
    MoreVertical: Icon,
    Pencil: Icon,
    Pin: Icon,
    PinOff: Icon,
    Plus: Icon,
    QrCode: Icon,
    Search: Icon,
    Send: Icon,
    ShieldAlert: Icon,
    ShieldCheck: Icon,
    Star: Icon,
    Wallet: Icon,
    X: Icon,
  };
});

vi.mock('../src/state/WalletContext.js', async () => {
  const actual = await vi.importActual<typeof import('../src/state/WalletContext.js')>(
    '../src/state/WalletContext.js'
  );
  return {
    ...actual,
    useWallet: () => mockState,
  };
});

import { partitionAccounts, validateAccountLabel } from '../src/state/WalletContext.js';
import { AccountsScreen } from '../src/screens/AccountsScreen.js';
import { HomeDashboardScreen, PortfolioScreen } from '../src/screens/HomePortfolioScreens.js';
import { MarketScreen } from '../src/screens/MarketTradeScreens.js';
import {
  formatReceiveQrPayload,
  NetworkManagementScreen,
  ReceiveScreen,
  SendScreen,
  TransactionHistoryScreen,
} from '../src/screens/TransferAdminScreens.js';
import { QrScannerModal } from '../src/components/ui/QrScannerModal.js';

describe('Phase 10C: Accounts Module, QR Scanner Validation & Auto-Refresh UI', () => {
  beforeEach(() => {
    mockState.hasVault = true;
    mockState.isUnlocked = true;
    mockState.activeAccountIndex = 0;
    mockState.activeAccount = account0;
    mockState.accounts = [account0, account1, account2];
    mockState.pinnedAccountIndices = [2];
    mockState.selectedNetworkId = 'sepolia';
    mockState.includeTestnets = true;
  });

  describe('Account Validation & Partitioning Helpers', () => {
    it('validates empty, too-long, duplicate, and valid account labels without altering derived keys', () => {
      const existingLabels = ['Account 1', 'Trading Vault', 'Cold Savings'];

      expect(validateAccountLabel('   ', existingLabels).valid).toBe(false);
      expect(validateAccountLabel('A'.repeat(33), existingLabels).valid).toBe(false);
      expect(validateAccountLabel('trading vault', existingLabels, 'Account 1').valid).toBe(false);
      expect(validateAccountLabel('Trading Vault', existingLabels, 'Trading Vault').valid).toBe(true);

      const ok = validateAccountLabel('  Hardware Vault  ', existingLabels, 'Account 1');
      expect(ok).toEqual({ valid: true, trimmed: 'Hardware Vault' });
      // Verify derived addresses stay deterministic & unchanged
      const renamedAcc0 = deriveAllAddresses(testMnemonic, 0, ok.trimmed);
      expect(renamedAcc0.evmAddress).toBe(account0.evmAddress);
      expect(renamedAcc0.bitcoinAddress).toBe(account0.bitcoinAddress);
      expect(renamedAcc0.solanaAddress).toBe(account0.solanaAddress);
    });

    it('partitions pinned and all accounts cleanly while preserving order and supporting search', () => {
      const { pinned, all } = partitionAccounts([account0, account1, account2], [2, 0]);
      expect(pinned.map((a) => a.accountIndex)).toEqual([0, 2]);
      expect(all.map((a) => a.accountIndex)).toEqual([0, 1, 2]);

      const filteredByName = partitionAccounts([account0, account1, account2], [2], 'trading');
      expect(filteredByName.pinned).toHaveLength(0);
      expect(filteredByName.all.map((a) => a.accountIndex)).toEqual([1]);

      const filteredByAddress = partitionAccounts(
        [account0, account1, account2],
        [2],
        account2.solanaAddress.slice(0, 8)
      );
      expect(filteredByAddress.pinned.map((a) => a.accountIndex)).toEqual([2]);
    });
  });

  describe('AccountsScreen UI & Locked Guard', () => {
    it('renders MetaMask-style Pinned & All accounts sections, search input, wallet indices, and options', () => {
      const html = renderToStaticMarkup(React.createElement(AccountsScreen));
      expect(html).toContain('Accounts');
      expect(html).toContain('id="accounts-search"');
      expect(html).toContain('Pinned accounts (1)');
      expect(html).toContain('All accounts (2)');
      expect(html).toContain('Account 1');
      expect(html).toContain('Trading Vault');
      expect(html).toContain('Cold Savings');
      expect(html).toContain('Wallet #1');
      expect(html).toContain('Account options for Cold Savings');
      // Never shows fabricated $0.00 balance when no real cache is populated
      expect(html).not.toContain('$0.00');
    });

    it('blocks account management and address exposure when wallet is locked', () => {
      mockState.isUnlocked = false;
      const html = renderToStaticMarkup(React.createElement(AccountsScreen));
      expect(html).toContain('Wallet locked');
      expect(html).toContain('Unlock Wallet');
      expect(html).not.toContain('Cold Savings');
      expect(html).not.toContain(account0.evmAddress);
    });
  });

  describe('Send QR Scanner Validation & Strict Cross-Network Rejection', () => {
    it('renders SendScreen with QR scan button beside #send-to and without manual Refresh Balance button', () => {
      const html = renderToStaticMarkup(React.createElement(SendScreen));
      expect(html).toContain('id="send-to"');
      expect(html).toContain('Scan recipient QR code');
      expect(html).not.toContain('Refresh Balance');
    });

    it('renders QrScannerModal with target network badge and manual QR fallback input', () => {
      const html = renderToStaticMarkup(
        React.createElement(QrScannerModal, {
          open: true,
          networkId: 'sepolia',
          onScanSuccess: vi.fn(),
          onClose: vi.fn(),
        })
      );
      expect(html).toContain('Scan Recipient QR');
      expect(html).toContain('Ethereum Sepolia');
      expect(html).toContain('id="qr-scanner-manual-input"');
    });

    it('accepts valid network-matched QR payment URIs and rejects wrong chain IDs, schemes, and clusters', () => {
      const evmAddr = account1.evmAddress;
      const btcMainAddr = account1.bitcoinAddress;
      const btcTestAddr = account1.bitcoinTestnetAddress;
      const solAddr = account1.solanaAddress;

      expect(parseAndValidateScannedRecipient('ethereum', `ethereum:${evmAddr}@1`)).toEqual({
        valid: true,
        address: evmAddr,
        parsedScheme: 'ethereum',
        parsedChainId: 1,
      });
      expect(parseAndValidateScannedRecipient('sepolia', `ethereum:${evmAddr}@11155111`).valid).toBe(true);
      expect(parseAndValidateScannedRecipient('sepolia', `ethereum:${evmAddr}@1`).valid).toBe(false);
      expect(parseAndValidateScannedRecipient('polygon', `ethereum:${evmAddr}@1`).valid).toBe(false);
      expect(parseAndValidateScannedRecipient('ethereum', `bitcoin:${btcMainAddr}`).valid).toBe(false);

      expect(parseAndValidateScannedRecipient('bitcoin', `bitcoin:${btcMainAddr}?amount=0.1`).address).toBe(
        btcMainAddr
      );
      expect(parseAndValidateScannedRecipient('bitcoin', `bitcoin:${btcTestAddr}`).valid).toBe(false);
      expect(parseAndValidateScannedRecipient('bitcoin-testnet', `bitcoin:${btcTestAddr}`).valid).toBe(true);
      expect(parseAndValidateScannedRecipient('bitcoin-testnet', `bitcoin:${btcMainAddr}`).valid).toBe(false);

      expect(parseAndValidateScannedRecipient('solana', `solana:${solAddr}`).address).toBe(solAddr);
      expect(parseAndValidateScannedRecipient('solana', `solana:${solAddr}?cluster=devnet`).valid).toBe(false);
      expect(parseAndValidateScannedRecipient('solana-devnet', `solana:${solAddr}?cluster=devnet`).valid).toBe(true);
      expect(parseAndValidateScannedRecipient('solana-devnet', `solana:${solAddr}?cluster=mainnet-beta`).valid).toBe(
        false
      );
      expect(parseAndValidateScannedRecipient('ethereum', 'javascript:alert(1)').valid).toBe(false);
    });
  });

  describe('Receive Multi-Network QRs, Locked Guard & Manual Refresh Removal', () => {
    it('supports all 8 mainnets and 3 testnets and hides derived addresses when locked', () => {
      expect(MAINNET_NETWORK_IDS).toHaveLength(8);
      expect(TESTNET_NETWORK_IDS).toHaveLength(3);

      expect(formatReceiveQrPayload('sepolia', account0.evmAddress, true)).toBe(
        `ethereum:${account0.evmAddress}@11155111`
      );
      expect(formatReceiveQrPayload('bitcoin-testnet', account0.bitcoinTestnetAddress, true)).toBe(
        `bitcoin:${account0.bitcoinTestnetAddress}`
      );
      expect(formatReceiveQrPayload('solana-devnet', account0.solanaAddress, true)).toBe(
        `solana:${account0.solanaAddress}?cluster=devnet`
      );
      expect(isValidRecipientAddressForNetwork('bitcoin', account0.bitcoinTestnetAddress).valid).toBe(false);

      mockState.isUnlocked = false;
      const lockedReceiveHtml = renderToStaticMarkup(React.createElement(ReceiveScreen));
      expect(lockedReceiveHtml).toContain('Unlock your wallet to receive crypto');
      expect(lockedReceiveHtml).not.toContain(account0.evmAddress);
    });

    it('does not render manual header Refresh buttons on Dashboard, Portfolio, Markets, Activity, or Networks', () => {
      const dashboardHtml = renderToStaticMarkup(React.createElement(HomeDashboardScreen));
      const portfolioHtml = renderToStaticMarkup(React.createElement(PortfolioScreen));
      const marketsHtml = renderToStaticMarkup(React.createElement(MarketScreen));
      const activityHtml = renderToStaticMarkup(React.createElement(TransactionHistoryScreen));
      const networksHtml = renderToStaticMarkup(React.createElement(NetworkManagementScreen));

      expect(dashboardHtml).not.toContain('> Refresh</button>');
      expect(portfolioHtml).not.toContain('> Refresh</button>');
      expect(marketsHtml).not.toContain('> Refresh</button>');
      expect(activityHtml).not.toContain('> Refresh</button>');
      expect(networksHtml).not.toContain('Refresh Status');
    });
  });
});
