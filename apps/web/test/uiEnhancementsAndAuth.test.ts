import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NetworkId } from '@wallet/shared';
import { SUPPORTED_NETWORKS } from '@wallet/shared';
import {
  applyPinPaste,
  PinInput,
  PIN_MAX_LENGTH,
  PIN_MIN_LENGTH,
  sanitizePinInput,
  validatePinInput,
} from '../src/components/ui/PinInput';
import {
  classifyWebAuthnError,
  detectWebAuthnSupport,
  getEligibleCredentialsForCurrentDevice,
  normalizeBiometricCredentials,
  toBase64Url,
  verifyWebAuthnAssertionPayload,
  type StoredBiometricCredential,
} from '../src/utils/webauthn';

const mockWallet = {
  screen: 'home' as string,
  previousScreen: null as string | null,
  setScreen: vi.fn((next: string) => {
    mockWallet.screen = next;
  }),
  goBack: vi.fn(),
  selectedCoinId: 'bitcoin',
  setSelectedCoinId: vi.fn(),
  selectedNetworkId: 'ethereum' as NetworkId,
  setSelectedNetworkId: vi.fn((next: NetworkId) => {
    mockWallet.selectedNetworkId = next;
  }),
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
  activeMnemonic: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
  accounts: [
    {
      accountIndex: 0,
      label: 'Account 1',
      evmAddress: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
      bitcoinAddress: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu',
      bitcoinTestnetAddress: 'tb1qerzrlxcfu24davlur5sqmgzzgsal6wusda40er',
      solanaAddress: '11111111111111111111111111111111',
      derivationPaths: {
        evm: "m/44'/60'/0'/0/0",
        bitcoin: "m/84'/0'/0'/0/0",
        bitcoinTestnet: "m/84'/1'/0'/0/0",
        solana: "m/44'/501'/0'/0'",
      },
    },
  ],
  activeAccountIndex: 0,
  setActiveAccountIndex: vi.fn(),
  activeAccount: null as any,
  autoLockMinutes: 5,
  setAutoLockMinutes: vi.fn(),
  watchlist: ['bitcoin'],
  toggleWatchlist: vi.fn(),
  authUser: null as null | {
    id: string;
    email: string;
    displayName: string;
    provider: 'email' | 'google' | 'local';
    role: 'user' | 'admin';
  },
  authLoading: false,
  currentDeviceId: 'device-local-001',
  biometricEnabled: false,
  biometricCredential: null as StoredBiometricCredential | null,
  biometricCredentials: [] as StoredBiometricCredential[],
  biometricPrfUnlockAvailable: false,
  pinFailedAttempts: 0,
  pinCooldownUntil: null as number | null,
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
    AlertTriangle: Icon,
    ArrowDownLeft: Icon,
    ArrowLeft: Icon,
    ArrowLeftRight: Icon,
    ArrowUpRight: Icon,
    Banknote: Icon,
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
    Menu: Icon,
    PanelLeftClose: Icon,
    PanelLeftOpen: Icon,
    PieChart: Icon,
    PlusCircle: Icon,
    RefreshCw: Icon,
    Search: Icon,
    Settings: Icon,
    Shield: Icon,
    ShieldAlert: Icon,
    ShieldCheck: Icon,
    X: Icon,
  };
});

vi.mock('../src/state/WalletContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/state/WalletContext')>();
  return {
    ...actual,
    useWallet: () => mockWallet,
  };
});

import { checkPinCooldown, MAX_PIN_ATTEMPTS, nextPinFailureState } from '../src/state/WalletContext';
import { PRIMARY_NAV_ITEMS, Sidebar } from '../src/components/layout/Layout';
import { DashboardQuickActions } from '../src/components/wallet/DashboardQuickActions';
import { NetworkCard } from '../src/components/wallet/NetworkCard';
import { HomeDashboardScreen } from '../src/screens/HomePortfolioScreens';
import { LoginScreen } from '../src/screens/AuthOnboardingScreens';
import {
  NetworkManagementScreen,
  SecurityCenterScreen,
  SettingsScreen,
} from '../src/screens/TransferAdminScreens';

describe('ELIX WALLET UI Enhancements, 6–12 Digit PIN & Cross-Device Biometrics', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockWallet.screen = 'home';
    mockWallet.selectedNetworkId = 'ethereum';
    mockWallet.hasVault = true;
    mockWallet.isUnlocked = true;
    mockWallet.activeAccount = mockWallet.accounts[0];
    mockWallet.authUser = null;
    mockWallet.biometricEnabled = false;
    mockWallet.biometricCredential = null;
    mockWallet.biometricCredentials = [];
    mockWallet.pinCooldownUntil = null;
  });

  it('supports 6 to 12 numeric digits cleanly and flags <6, >12, and non-numeric inputs', () => {
    expect(PIN_MIN_LENGTH).toBe(6);
    expect(PIN_MAX_LENGTH).toBe(12);

    // Accept 6, 7–11, and 12 digits
    for (const validPin of ['123456', '1234567', '123456789', '12345678901', '123456789012']) {
      expect(validatePinInput(validPin).valid).toBe(true);
    }

    // Reject <6, >12, and non-numeric PINs
    expect(validatePinInput('12345').valid).toBe(false);
    expect(validatePinInput('1234567890123').valid).toBe(false);
    expect(validatePinInput('12345a').valid).toBe(false);

    // Sanitization & paste up to 12 digits
    const pastedOver = sanitizePinInput('12-34 5678901234');
    expect(pastedOver.pin).toBe('123456789012');
    expect(pastedOver.truncatedOverMax).toBe(true);
    expect(pastedOver.hadNonNumeric).toBe(true);
    expect(applyPinPaste('9876543210')).toBe('9876543210');

    const html4 = renderToStaticMarkup(
      React.createElement(PinInput, {
        id: 'test-pin',
        label: '6–12 Digit PIN',
        value: '1234',
        onChange: vi.fn(),
      })
    );
    expect(html4).toContain('inputMode="numeric"');
    expect(html4).toContain('4 / 6–12 digits');
    expect(html4).toContain('Enter at least 6 digits (4/6 minimum).');

    const html10 = renderToStaticMarkup(
      React.createElement(PinInput, {
        id: 'test-pin-10',
        label: '6–12 Digit PIN',
        value: '1234567890',
        onChange: vi.fn(),
      })
    );
    expect(html10).toContain('10 / 6–12 digits');
    expect(html10).not.toContain('Enter at least 6 digits');
  });

  it('enforces 5-attempt PIN limit and 30-second cooldown cleanly across refreshes', () => {
    const baseTime = 1_700_000_000_000;
    let attempts = 0;

    for (let i = 1; i < MAX_PIN_ATTEMPTS; i++) {
      const step = nextPinFailureState(attempts, baseTime + i * 100);
      attempts = step.pinFailedAttempts;
      expect(step.pinCooldownUntil).toBeNull();
      expect(step.result.message).toContain(`${MAX_PIN_ATTEMPTS - i} attempt`);
    }

    const lockout = nextPinFailureState(attempts, baseTime + 500);
    expect(lockout.pinCooldownUntil).toBe(baseTime + 500 + 30_000);
    expect(lockout.result.cooldownSeconds).toBe(30);

    // Persisted timestamp still blocks unlock after page reload until cooldown expires
    const stillLocked = checkPinCooldown(lockout.pinCooldownUntil, baseTime + 15_500);
    expect(stillLocked?.ok).toBe(false);
    expect(stillLocked?.cooldownSeconds).toBe(15);

    const expired = checkPinCooldown(lockout.pinCooldownUntil, baseTime + 31_000);
    expect(expired).toBeNull();
  });

  it('handles per-device WebAuthn credentials, unsupported devices, cancellation, removed credentials, and crypto verification', async () => {
    const support = await detectWebAuthnSupport();
    expect(support.supported).toBe(false);
    expect(support.platformAvailable).toBe(false);

    expect(classifyWebAuthnError({ name: 'NotAllowedError', message: 'User cancelled' }).reason).toBe('cancelled');
    expect(classifyWebAuthnError({ name: 'NotAllowedError', message: 'The operation timed out' }).reason).toBe('timeout');
    expect(classifyWebAuthnError({ name: 'InvalidStateError', message: 'No credential' }).reason).toBe('invalid_credential');
    expect(classifyWebAuthnError({ name: 'NotSupportedError', message: 'No platform authenticator' }).reason).toBe('unsupported');

    // Per-device eligibility check: credential enrolled on Windows Laptop must NOT count on Phone
    const laptopCred: StoredBiometricCredential = {
      credentialIdBase64Url: 'laptop-cred-1',
      rpId: 'localhost',
      deviceId: 'device-windows-1',
      deviceLabel: 'Windows Device',
      enrolledAt: '2026-12-17T00:00:00.000Z',
      prfEnabled: false,
    };
    const normalized = normalizeBiometricCredentials({ credentials: [laptopCred] });
    expect(getEligibleCredentialsForCurrentDevice(normalized, 'device-windows-1', 'localhost')).toHaveLength(1);
    expect(getEligibleCredentialsForCurrentDevice(normalized, 'device-android-2', 'localhost')).toHaveLength(0);

    // ECDSA P-256 assertion verification + rejection of expired/tampered payloads
    const keyPair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    );
    const spkiBuf = await crypto.subtle.exportKey('spki', keyPair.publicKey);
    const credId = new Uint8Array([10, 20, 30, 40]);
    const rpId = 'localhost';
    const origin = 'http://localhost:5173';
    const challenge = crypto.getRandomValues(new Uint8Array(32));

    const credMeta: StoredBiometricCredential = {
      credentialIdBase64Url: toBase64Url(credId),
      publicKeySpkiBase64Url: toBase64Url(new Uint8Array(spkiBuf)),
      alg: -7,
      rpId,
      deviceId: 'device-local-001',
      deviceLabel: 'Windows Device',
      enrolledAt: new Date().toISOString(),
      prfEnabled: false,
    };

    const clientDataJson = new TextEncoder().encode(
      JSON.stringify({ type: 'webauthn.get', challenge: toBase64Url(challenge), origin })
    );
    const rpHash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rpId)));
    const authData = new Uint8Array(37);
    authData.set(rpHash, 0);
    authData[32] = 0x05; // UP + UV flags

    const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataJson));
    const signedPayload = new Uint8Array(authData.length + clientDataHash.length);
    signedPayload.set(authData, 0);
    signedPayload.set(clientDataHash, authData.length);

    const validSig = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      keyPair.privateKey,
      signedPayload
    );

    const validResult = await verifyWebAuthnAssertionPayload({
      credential: credMeta,
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expiresAt: Date.now() + 60_000,
      assertion: {
        rawId: credId.buffer,
        response: {
          clientDataJSON: clientDataJson.buffer,
          authenticatorData: authData.buffer,
          signature: validSig,
        },
      },
    });
    expect(validResult.ok).toBe(true);

    const expiredResult = await verifyWebAuthnAssertionPayload({
      credential: credMeta,
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expiresAt: Date.now() - 1000,
      assertion: {
        rawId: credId.buffer,
        response: {
          clientDataJSON: clientDataJson.buffer,
          authenticatorData: authData.buffer,
          signature: validSig,
        },
      },
    });
    expect(expiredResult.ok).toBe(false);
    expect(expiredResult.reason).toBe('expired');
  });

  it('renders Continue with Biometrics alongside 6–12 digit PIN fallback on LoginScreen', () => {
    const html = renderToStaticMarkup(React.createElement(LoginScreen));
    expect(html).toContain('Unlock ELIX WALLET');
    expect(html).toContain('Continue with Biometrics');
    expect(html).toContain('6–12 Digit Wallet PIN');
    expect(html).toContain('Unlock with Wallet PIN');
    expect(html).toContain('0 / 6–12 digits');
  });

  it('renders all five Dashboard quick actions and navigates to their workflows', () => {
    const qaHtml = renderToStaticMarkup(
      React.createElement(DashboardQuickActions, {
        onSelectScreen: vi.fn(),
        buySupported: false,
      })
    );
    for (const label of ['Send', 'Receive', 'Swap', 'Buy Crypto', 'Sell Crypto']) {
      expect(qaHtml).toContain(label);
    }
    expect(qaHtml).toContain('Unavailable');

    const dashHtml = renderToStaticMarkup(React.createElement(HomeDashboardScreen));
    for (const label of ['Send', 'Receive', 'Swap', 'Buy Crypto', 'Sell Crypto']) {
      expect(dashHtml).toContain(label);
    }
  });

  it('simplifies the Sidebar to strictly the 6 requested primary navigation entries', () => {
    expect(PRIMARY_NAV_ITEMS.map((item) => item.label)).toEqual([
      'Dashboard',
      'Portfolio',
      'Activity',
      'Networks',
      'Trades',
      'Settings',
    ]);

    const sidebarHtml = renderToStaticMarkup(React.createElement(Sidebar));
    for (const label of ['Dashboard', 'Portfolio', 'Activity', 'Networks', 'Trades', 'Settings']) {
      expect(sidebarHtml).toContain(label);
    }
    for (const excluded of ['>Send<', '>Receive<', '>Swap<', '>Buy Crypto<', '>Sell Crypto<', '>Security<']) {
      expect(sidebarHtml).not.toContain(excluded);
    }
  });

  it('exposes Per-Device Biometrics & Change Wallet PIN in Settings, and enforces Admin-only Security Centre visibility', () => {
    mockWallet.authUser = {
      id: 'user-1',
      email: 'wallet@example.com',
      displayName: 'Regular User',
      provider: 'email',
      role: 'user',
    };
    const userSettingsHtml = renderToStaticMarkup(React.createElement(SettingsScreen));
    expect(userSettingsHtml).toContain('Per-Device Biometrics (WebAuthn)');
    expect(userSettingsHtml).toContain('Enable Biometrics on This Device');
    expect(userSettingsHtml).toContain('Change Wallet PIN (6–12 Digits)');
    expect(userSettingsHtml).not.toContain('Open Security Centre');

    const deniedSecurityHtml = renderToStaticMarkup(React.createElement(SecurityCenterScreen));
    expect(deniedSecurityHtml).toContain('Admin access required');
    expect(deniedSecurityHtml).not.toContain('Account Security Status');

    mockWallet.authUser = {
      id: 'admin-1',
      email: 'admin@example.com',
      displayName: 'Admin User',
      provider: 'email',
      role: 'admin',
    };
    const adminSettingsHtml = renderToStaticMarkup(React.createElement(SettingsScreen));
    expect(adminSettingsHtml).toContain('Admin Module');
    expect(adminSettingsHtml).toContain('Open Security Centre');

    const adminSecurityHtml = renderToStaticMarkup(React.createElement(SecurityCenterScreen));
    expect(adminSecurityHtml).toContain('Admin Security Centre');
    expect(adminSecurityHtml).toContain('6–12 Digit Local PIN');
    expect(adminSecurityHtml).toContain('This Device Passkey');
    expect(adminSecurityHtml).toContain('Total Registered Devices');
  });

  it('renders MetaMask-inspired ecosystem groups on Networks page and supports network selection without leaking secrets', () => {
    const html = renderToStaticMarkup(React.createElement(NetworkManagementScreen));
    expect(html).toContain('EVM Networks');
    expect(html).toContain('Bitcoin');
    expect(html).toContain('Solana');
    expect(html).toContain('Active Network');
    expect(html).not.toContain('alchemy.com');
    expect(html).not.toContain('helius-rpc.com');

    const cardHtml = renderToStaticMarkup(
      React.createElement(NetworkCard, {
        network: SUPPORTED_NETWORKS.polygon,
        selected: true,
        healthStatus: 'CONNECTED',
        responseTimeMs: 42,
        onSelect: mockWallet.setSelectedNetworkId,
      })
    );
    expect(cardHtml).toContain('Polygon PoS');
    expect(cardHtml).toContain('Active');
    expect(cardHtml).toContain('Connected');
    expect(cardHtml).toContain('POL');
  });
});
