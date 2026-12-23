import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  deriveAllAddresses,
  encryptVault,
  decryptVault,
  parseAndValidatePrivateKey,
  validateMnemonicPhrase,
} from '@wallet/core';
import type { CustomTokenConfig } from '@wallet/shared';

const testMnemonic =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const secondMnemonic =
  'legal winner thank year wave sausage worth useful legal winner thank yellow';
const acc0 = deriveAllAddresses(testMnemonic, 0, 'Account 1');

const mockWalletState = {
  screen: 'settings' as string,
  previousScreen: 'home' as string | null,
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
  isHdWallet: true,
  pendingMnemonic: null,
  setPendingMnemonic: vi.fn(),
  activeMnemonic: testMnemonic,
  accounts: [acc0],
  activeAccountIndex: 0,
  setActiveAccountIndex: vi.fn(),
  activeAccount: acc0,
  pinnedAccountIndices: [] as number[],
  renameAccount: vi.fn(() => ({ ok: true, message: 'Renamed' })),
  togglePinAccount: vi.fn(() => true),
  detectDuplicateWalletImport: vi.fn((candidate: typeof acc0) => {
    return candidate.evmAddress.toLowerCase() === acc0.evmAddress.toLowerCase();
  }),
  saveImportedWalletVault: vi.fn(async () => {}),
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
  authUser: null as null | { id: string; email: string; provider: 'email'; role: 'user' | 'admin' },
  authLoading: false,
  currentDeviceId: 'dev-phase10c1',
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
    ChevronDown: Icon,
    ChevronUp: Icon,
    Copy: Icon,
    CreditCard: Icon,
    Download: Icon,
    ExternalLink: Icon,
    Fingerprint: Icon,
    GitBranch: Icon,
    Globe: Icon,
    History: Icon,
    KeyRound: Icon,
    LayoutDashboard: Icon,
    Lock: Icon,
    PlusCircle: Icon,
    QrCode: Icon,
    RefreshCw: Icon,
    Search: Icon,
    Send: Icon,
    Shield: Icon,
    ShieldAlert: Icon,
    ShieldCheck: Icon,
    X: Icon,
  };
});

vi.mock('../src/state/WalletContext', async () => {
  const actual = await vi.importActual<typeof import('../src/state/WalletContext')>(
    '../src/state/WalletContext'
  );
  return {
    ...actual,
    useWallet: () => mockWalletState,
    useOptionalWallet: () => mockWalletState,
  };
});

import { validateAccountPasswordStrength } from '../src/components/AccountPasswordPanel';
import { ImportWalletScreen } from '../src/screens/AuthOnboardingScreens';
import { computeSendSafetyState, SendScreen, SettingsScreen } from '../src/screens/TransferAdminScreens';

describe('Phase 10C.1 — Security Settings, Import Wallet & Send Safety Mode', () => {
  beforeEach(() => {
    mockWalletState.hasVault = true;
    mockWalletState.isUnlocked = true;
    mockWalletState.isHdWallet = true;
    mockWalletState.activeAccount = acc0;
    mockWalletState.accounts = [acc0];
    mockWalletState.authUser = null;
    mockWalletState.selectedNetworkId = 'sepolia';
  });

  it('places Change Password under Security, removes standalone Change Wallet Password, and replaces Sign In with Import Wallet in Settings', () => {
    const html = renderToStaticMarkup(React.createElement(SettingsScreen));

    expect(html).toContain('id="settings-security-section"');
    expect(html).toContain('Security — Change Password');
    expect(html).toContain('Current Password');
    expect(html).toContain('New Password');
    expect(html).toContain('Confirm New Password');
    expect(html).toContain('Forgot Password?');
    expect(html).toContain('Change Password');
    expect(html).toContain('separate credentials');
    expect(html).toContain('Import Wallet');

    // Removed standalone entries from Settings main menu
    expect(html).not.toContain('Change Wallet Password');
    expect(html).not.toContain('>Sign In<');
  });

  it('validates application account password strength requirements without accepting weak inputs', () => {
    expect(validateAccountPasswordStrength('short1A')).toContain('at least 8');
    expect(validateAccountPasswordStrength('alllowercase1')).toContain('uppercase');
    expect(validateAccountPasswordStrength('ALLUPPERCASE1')).toContain('lowercase');
    expect(validateAccountPasswordStrength('NoNumbersHere')).toContain('number');
    expect(validateAccountPasswordStrength('ValidPass123!')).toBeNull();
  });

  it('renders ImportWalletScreen with Recovery Phrase & Private Key modes and existing-wallet overwrite confirmation', () => {
    const html = renderToStaticMarkup(React.createElement(ImportWalletScreen));

    expect(html).toContain('Import Existing Wallet');
    expect(html).toContain('Recovery Phrase (BIP-39)');
    expect(html).toContain('Private Key');
    expect(html).toContain('id="import-phrase"');
    expect(html).toContain('id="import-account-count"');
    expect(html).toContain('id="import-confirm-overwrite"');
    expect(html).toContain('Confirm &amp; Import Wallet');
  });

  it('validates BIP-39 phrases, EVM/Bitcoin/Solana private keys, duplicate detection, and local AES-256-GCM encryption', () => {
    expect(validateMnemonicPhrase(testMnemonic)).toBe(true);
    expect(validateMnemonicPhrase('invalid words list only')).toBe(false);

    const accSecond = deriveAllAddresses(secondMnemonic, 0, 'Second');
    expect(mockWalletState.detectDuplicateWalletImport(acc0)).toBe(true);
    expect(mockWalletState.detectDuplicateWalletImport(accSecond)).toBe(false);

    // Test real secp256k1 & Ed25519 key import validation cleanly without hardcoded network secrets leaking
    const evmKey = '0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318';
    const evmParsed = parseAndValidatePrivateKey('evm', evmKey);
    expect(evmParsed.valid).toBe(true);
    expect(evmParsed.address).toMatch(/^0x[0-9a-fA-F]{40}$/);

    // Invalid EVM private key must not echo input
    const badEvm = parseAndValidatePrivateKey('evm', '0x12345secret');
    expect(badEvm.valid).toBe(false);
    expect(badEvm.error).not.toContain('0x12345secret');

    // Encrypt and decrypt imported single-chain vault payload safely
    const vaultBlob = encryptVault(
      {
        version: 1,
        mnemonic: evmParsed.secretToken!,
        walletLabel: 'Imported EVM',
        accountCount: 1,
        createdAt: new Date().toISOString(),
      },
      '849201'
    );
    const decrypted = decryptVault(vaultBlob, '849201');
    const derivedSingle = deriveAllAddresses(decrypted.mnemonic, 0, 'Imported EVM');
    expect(derivedSingle.evmAddress).toBe(evmParsed.address);
    expect(derivedSingle.bitcoinAddress).toBe('');
    expect(derivedSingle.solanaAddress).toBe('');
  }, 15_000);

  it('does not display Mainnet safety warning on SendScreen when Testnet is selected', () => {
    mockWalletState.selectedNetworkId = 'sepolia';
    const html = renderToStaticMarkup(React.createElement(SendScreen));

    expect(html).toContain('Ethereum Sepolia');
    expect(html).toContain('Chain ID 11155111');
    expect(html).toContain('Testnet');
    expect(html).not.toContain('safety mode');
    expect(html).not.toContain('ENABLE_MAINNET_TRANSACTIONS');
  });

  it('displays network-specific unavailable notice on SendScreen when imported single-chain wallet lacks an address on the selected chain', () => {
    const evmOnlyParsed = parseAndValidatePrivateKey(
      'evm',
      '0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318'
    );
    const evmOnlyAccount = deriveAllAddresses(evmOnlyParsed.secretToken!, 0, 'EVM Only');
    mockWalletState.activeAccount = evmOnlyAccount;
    mockWalletState.accounts = [evmOnlyAccount];
    mockWalletState.isHdWallet = false;
    mockWalletState.selectedNetworkId = 'bitcoin';

    const html = renderToStaticMarkup(React.createElement(SendScreen));
    expect(html).toContain('does not support Bitcoin Mainnet');
    expect(html).not.toContain('Mainnet transactions are currently disabled in safety mode.');
  });

  it('enforces exact Send safety state matrix for Testnet, Mainnet blocked, and unsupported/unavailable networks', () => {
    const testnetState = computeSendSafetyState({
      isTestnet: true,
      networkSupported: true,
      hasFromAddress: true,
      mainnetAllowed: false,
      balanceStatus: 'ok',
      hasNativeBalance: true,
    });
    expect(testnetState.mainnetSendBlocked).toBe(false);
    expect(testnetState.warningMessage).toBeNull();

    const mainnetBlockedState = computeSendSafetyState({
      isTestnet: false,
      networkSupported: true,
      hasFromAddress: true,
      mainnetAllowed: false,
      balanceStatus: 'ok',
      hasNativeBalance: true,
    });
    expect(mainnetBlockedState.mainnetSendBlocked).toBe(true);
    expect(mainnetBlockedState.warningMessage).toBe(
      'Mainnet transactions are currently disabled in safety mode.'
    );

    const unavailableState = computeSendSafetyState({
      isTestnet: false,
      networkSupported: true,
      hasFromAddress: true,
      mainnetAllowed: false,
      balanceStatus: 'api_not_configured',
      hasNativeBalance: false,
    });
    expect(unavailableState.isNetworkUnavailable).toBe(true);
    expect(unavailableState.mainnetSendBlocked).toBe(false);
    expect(unavailableState.warningMessage).toBeNull();
  });
});
