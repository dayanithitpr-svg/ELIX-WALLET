import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  SUPPORTED_NETWORKS,
  type CustomTokenConfig,
  type DerivedAccountAddresses,
  type NetworkId,
} from '@wallet/shared';
import {
  computeWalletFingerprint,
  decryptVault,
  deriveAllAddresses,
  encryptVault,
  hashPin,
  isImportedPrivateKeyToken,
  rotateVaultPin,
  validateWalletPin,
  verifyPin,
  type EncryptedVaultBlob,
} from '@wallet/core';
import {
  apiClient,
  clearStoredAuthSession,
  getStoredAuthSession,
  subscribeAuthSession,
  type AuthUser,
} from '../services/apiClient';
import {
  authenticateWithBiometricCredentials,
  enrollBiometricCredential,
  getEligibleCredentialsForCurrentDevice,
  getOrCreateLocalDeviceId,
  normalizeBiometricCredentials,
  type StoredBiometricCredential,
  type WebAuthnFailureReason,
} from '../utils/webauthn';

export type ScreenId =
  | 'splash'
  | 'onboarding'
  | 'login'
  | 'register'
  | 'create-wallet'
  | 'import-wallet'
  | 'verify-phrase'
  | 'home'
  | 'accounts'
  | 'portfolio'
  | 'asset-details'
  | 'market'
  | 'trading'
  | 'swap'
  | 'bridge'
  | 'buy'
  | 'sell'
  | 'send'
  | 'receive'
  | 'history'
  | 'networks'
  | 'settings'
  | 'security'
  | 'revenue';

interface StoredVaultMetadata {
  encryptedVault: EncryptedVaultBlob;
  pinHashHex: string;
  pinSaltHex: string;
  walletFingerprint?: string;
  accountCount: number;
  autoLockMinutes: number;
  biometricEnabled: boolean;
  biometricCredential?: StoredBiometricCredential;
  biometricCredentials?: StoredBiometricCredential[];
  biometricEncryptedVault?: EncryptedVaultBlob;
  pinFailedAttempts?: number;
  pinCooldownUntil?: number | null;
  watchlist: string[];
  customTokens?: CustomTokenConfig[];
  hiddenTokens?: string[];
  accountLabels?: Record<number, string>;
  pinnedAccountIndices?: number[];
}

export const ACCOUNT_LABEL_MAX_LENGTH = 32;

export function validateAccountLabel(
  rawName: string,
  existingLabels: string[],
  currentLabel?: string
): { valid: boolean; trimmed: string; error?: string } {
  const trimmed = rawName.trim();
  if (!trimmed) {
    return { valid: false, trimmed: '', error: 'Account name cannot be empty.' };
  }
  if (trimmed.length > ACCOUNT_LABEL_MAX_LENGTH) {
    return {
      valid: false,
      trimmed,
      error: `Account name must be ${ACCOUNT_LABEL_MAX_LENGTH} characters or fewer.`,
    };
  }
  const normalizedTarget = trimmed.toLowerCase();
  const normalizedCurrent = currentLabel?.trim().toLowerCase();
  const isDuplicate = existingLabels.some((lbl) => {
    const norm = lbl.trim().toLowerCase();
    return norm === normalizedTarget && norm !== normalizedCurrent;
  });
  if (isDuplicate) {
    return {
      valid: false,
      trimmed,
      error: 'Another account already uses this name.',
    };
  }
  return { valid: true, trimmed };
}

export function partitionAccounts<T extends { accountIndex: number; label: string; evmAddress?: string; bitcoinAddress?: string; bitcoinTestnetAddress?: string; solanaAddress?: string }>(
  accounts: T[],
  pinnedIndices: number[],
  searchQuery = ''
): { pinned: T[]; all: T[] } {
  const q = searchQuery.trim().toLowerCase();
  const filtered = q
    ? accounts.filter(
        (acc) =>
          acc.label.toLowerCase().includes(q) ||
          `account ${acc.accountIndex + 1}`.includes(q) ||
          `#${acc.accountIndex + 1}`.includes(q) ||
          (acc.evmAddress?.toLowerCase().includes(q) ?? false) ||
          (acc.bitcoinAddress?.toLowerCase().includes(q) ?? false) ||
          (acc.bitcoinTestnetAddress?.toLowerCase().includes(q) ?? false) ||
          (acc.solanaAddress?.toLowerCase().includes(q) ?? false)
      )
    : accounts;

  const pinnedSet = new Set(pinnedIndices);
  return {
    pinned: filtered.filter((acc) => pinnedSet.has(acc.accountIndex)),
    all: filtered,
  };
}

export function getTokenStorageKey(networkId: NetworkId, contractAddress: string): string {
  const isEvm = SUPPORTED_NETWORKS[networkId]?.family === 'evm';
  const normalized = isEvm ? contractAddress.trim().toLowerCase() : contractAddress.trim();
  return `${networkId}:${normalized}`;
}

export interface PinUnlockResult {
  ok: boolean;
  message?: string;
  cooldownSeconds?: number;
}

export interface PinChangeResult {
  ok: boolean;
  message: string;
}

export interface BiometricUnlockAttemptResult {
  status:
    | 'unlocked'
    | 'verified_needs_pin'
    | 'not_enrolled'
    | 'unsupported'
    | 'cancelled'
    | 'timeout'
    | 'expired'
    | 'invalid_credential'
    | 'failed';
  message: string;
  reason?: WebAuthnFailureReason;
}

const VAULT_STORAGE_KEY = 'aegis_encrypted_vault_v1';
export const MAX_PIN_ATTEMPTS = 5;
export const PIN_COOLDOWN_MS = 30_000;

export function checkPinCooldown(
  pinCooldownUntil: number | null | undefined,
  now = Date.now()
): PinUnlockResult | null {
  if (pinCooldownUntil && now < pinCooldownUntil) {
    const remaining = Math.ceil((pinCooldownUntil - now) / 1000);
    return {
      ok: false,
      cooldownSeconds: remaining,
      message: `Too many incorrect PIN attempts. Try again in ${remaining}s.`,
    };
  }
  return null;
}

export function nextPinFailureState(
  currentFailedAttempts: number | undefined,
  now = Date.now()
): {
  pinFailedAttempts: number;
  pinCooldownUntil: number | null;
  result: PinUnlockResult;
} {
  const nextAttempts = (currentFailedAttempts ?? 0) + 1;
  const hitLimit = nextAttempts >= MAX_PIN_ATTEMPTS;
  const cooldownUntil = hitLimit ? now + PIN_COOLDOWN_MS : null;
  if (hitLimit) {
    return {
      pinFailedAttempts: 0,
      pinCooldownUntil: cooldownUntil,
      result: {
        ok: false,
        cooldownSeconds: Math.ceil(PIN_COOLDOWN_MS / 1000),
        message: 'Too many incorrect PIN attempts. Wait 30 seconds before trying again.',
      },
    };
  }
  const left = MAX_PIN_ATTEMPTS - nextAttempts;
  return {
    pinFailedAttempts: nextAttempts,
    pinCooldownUntil: null,
    result: {
      ok: false,
      message: `Incorrect PIN. ${left} attempt${left === 1 ? '' : 's'} remaining before cooldown.`,
    },
  };
}

interface WalletContextValue {
  screen: ScreenId;
  previousScreen: ScreenId | null;
  canGoBack: boolean;
  setScreen: (s: ScreenId) => void;
  goBack: (fallback?: ScreenId) => void;
  registerModalDismiss?: (id: string, dismiss: () => void) => () => void;
  selectedCoinId: string;
  setSelectedCoinId: (id: string) => void;
  selectedNetworkId: NetworkId;
  setSelectedNetworkId: (id: NetworkId) => void;
  theme: 'dark' | 'light';
  toggleTheme: () => void;
  fiatCurrency: 'USD' | 'INR';
  setFiatCurrency: (f: 'USD' | 'INR') => void;
  includeTestnets: boolean;
  setIncludeTestnets: (v: boolean) => void;
  hasVault: boolean;
  isUnlocked: boolean;
  isHdWallet: boolean;
  pendingMnemonic: string | null;
  setPendingMnemonic: (m: string | null) => void;
  activeMnemonic: string | null;
  accounts: DerivedAccountAddresses[];
  activeAccountIndex: number;
  setActiveAccountIndex: (idx: number) => void;
  activeAccount: DerivedAccountAddresses | null;
  pinnedAccountIndices?: number[];
  renameAccount?: (accountIndex: number, newLabel: string) => { ok: boolean; message: string };
  togglePinAccount?: (accountIndex: number) => boolean;
  detectDuplicateWalletImport?: (candidateAddresses: DerivedAccountAddresses) => boolean;
  saveImportedWalletVault?: (params: {
    secret: string;
    pin: string;
    label?: string;
    accountCount?: number;
    replaceExisting?: boolean;
  }) => Promise<void>;
  autoLockMinutes: number;
  setAutoLockMinutes: (mins: number) => void;
  watchlist: string[];
  toggleWatchlist: (coinId: string) => void;
  customTokens?: CustomTokenConfig[];
  hiddenTokens?: string[];
  addCustomToken?: (token: CustomTokenConfig) => { ok: boolean; message?: string };
  removeCustomToken?: (networkId: NetworkId, contractAddress: string) => void;
  hideToken?: (networkId: NetworkId, contractAddress: string) => void;
  unhideToken?: (networkId: NetworkId, contractAddress: string) => void;
  authUser: AuthUser | null;
  authLoading: boolean;
  currentDeviceId: string;
  biometricEnabled: boolean;
  biometricCredential: StoredBiometricCredential | null;
  biometricCredentials: StoredBiometricCredential[];
  biometricPrfUnlockAvailable: boolean;
  pinFailedAttempts: number;
  pinCooldownUntil: number | null;
  loginAccount: (email: string, password: string) => Promise<AuthUser>;
  registerAccount: (email: string, password: string, displayName?: string) => Promise<AuthUser>;
  logoutAccount: () => Promise<void>;
  saveNewVault: (mnemonic: string, pin: string, label?: string) => Promise<void>;
  unlockWithPin: (pin: string) => boolean;
  unlockVaultWithPin: (pin: string) => PinUnlockResult;
  changeWalletPin: (currentPin: string, newPin: string) => PinChangeResult;
  authenticateBiometrics: () => Promise<BiometricUnlockAttemptResult>;
  enrollBiometrics: (confirmPin: string) => Promise<{ ok: boolean; message: string; prfEnabled: boolean }>;
  disableBiometrics: (confirmPin: string, targetDeviceId?: string) => { ok: boolean; message: string };
  lockWallet: () => void;
  addDerivedAccount: () => void;
  exportEncryptedBackup: () => EncryptedVaultBlob | null;
  copyWithAutoClear: (text: string) => Promise<void>;
  wipeLocalVault: () => void;
}

const WalletContext = createContext<WalletContextValue | null>(null);

function readStoredVault(): StoredVaultMetadata | null {
  try {
    const raw = localStorage.getItem(VAULT_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as StoredVaultMetadata) : null;
  } catch {
    return null;
  }
}

const THEME_STORAGE_KEY = 'elix_theme_v1';

function readStoredTheme(): 'dark' | 'light' {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return saved === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export interface NavigationHistoryState {
  stack: ScreenId[];
  index: number;
}

const VALID_SCREENS = new Set<ScreenId>([
  'splash',
  'onboarding',
  'login',
  'register',
  'create-wallet',
  'import-wallet',
  'verify-phrase',
  'home',
  'accounts',
  'portfolio',
  'asset-details',
  'market',
  'trading',
  'swap',
  'bridge',
  'buy',
  'sell',
  'send',
  'receive',
  'history',
  'networks',
  'settings',
  'security',
  'revenue',
]);

const AUTH_ONLY_SCREENS = new Set<ScreenId>([
  'splash',
  'onboarding',
  'login',
  'register',
  'create-wallet',
  'import-wallet',
  'verify-phrase',
]);

export function pushScreenHistory(
  current: NavigationHistoryState,
  next: ScreenId
): NavigationHistoryState {
  const activeScreen = current.stack[current.index];
  if (activeScreen === next) {
    return current;
  }
  if (next === 'splash') {
    return { stack: ['splash'], index: 0 };
  }
  // Do not retain splash or auth screens inside unlocked wallet back stack when entering main screens
  if (activeScreen === 'splash') {
    return { stack: [next], index: 0 };
  }
  if (!AUTH_ONLY_SCREENS.has(next) && AUTH_ONLY_SCREENS.has(activeScreen ?? 'login')) {
    return { stack: [next], index: 0 };
  }
  const truncated = current.stack.slice(0, current.index + 1);
  const nextStack = [...truncated, next].slice(-40);
  return {
    stack: nextStack,
    index: nextStack.length - 1,
  };
}

export function stepBackScreenHistory(
  current: NavigationHistoryState,
  fallback: ScreenId = 'home'
): NavigationHistoryState {
  if (current.index > 0) {
    return {
      stack: current.stack,
      index: current.index - 1,
    };
  }
  const currentScreen = current.stack[current.index];
  if (currentScreen !== fallback) {
    return {
      stack: [fallback],
      index: 0,
    };
  }
  return current;
}

const cacheResetEventName = 'elix:cache-reset';

function clearAllRegisteredCaches() {
  if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
    window.dispatchEvent(new CustomEvent(cacheResetEventName));
  }
}

export function WalletProvider({ children }: { children: React.ReactNode }) {
  const [stored, setStored] = useState<StoredVaultMetadata | null>(() => readStoredVault());
  const [navState, setNavState] = useState<NavigationHistoryState>({
    stack: ['splash'],
    index: 0,
  });
  const screen = navState.stack[navState.index] ?? 'splash';
  const previousScreen: ScreenId | null =
    navState.index > 0 ? (navState.stack[navState.index - 1] ?? null) : null;
  const canGoBack = navState.index > 0;

  const [selectedCoinId, setSelectedCoinId] = useState<string>('bitcoin');
  const [selectedNetworkId, setSelectedNetworkId] = useState<NetworkId>('ethereum');
  const [theme, setTheme] = useState<'dark' | 'light'>(() => readStoredTheme());
  const [fiatCurrency, setFiatCurrency] = useState<'USD' | 'INR'>('USD');
  const [includeTestnets, setIncludeTestnets] = useState<boolean>(false);

  const navStateRef = useRef<NavigationHistoryState>(navState);
  navStateRef.current = navState;
  const scrollPositionsRef = useRef<Map<ScreenId, { mainScrollTop: number; winY: number }>>(new Map());
  const modalDismissStackRef = useRef<Array<{ id: string; dismiss: () => void }>>([]);
  const ignoreNextPopRef = useRef(false);

  const saveScrollForScreen = useCallback((s: ScreenId) => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const container = document.querySelector('.app-main-column');
    scrollPositionsRef.current.set(s, {
      mainScrollTop: container ? container.scrollTop : 0,
      winY: window.scrollY ?? 0,
    });
  }, []);

  const restoreScrollForScreen = useCallback((s: ScreenId, resetToTop = false) => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const saved = resetToTop ? undefined : scrollPositionsRef.current.get(s);
    const apply = () => {
      const container = document.querySelector('.app-main-column');
      if (container) container.scrollTop = saved?.mainScrollTop ?? 0;
      window.scrollTo(0, saved?.winY ?? 0);
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(apply);
    } else {
      apply();
    }
  }, []);

  const registerModalDismiss = useCallback((id: string, dismiss: () => void) => {
    modalDismissStackRef.current = [
      ...modalDismissStackRef.current.filter((m) => m.id !== id),
      { id, dismiss },
    ];
    return () => {
      modalDismissStackRef.current = modalDismissStackRef.current.filter((m) => m.id !== id);
    };
  }, []);

  const dismissTopModal = useCallback((): boolean => {
    const stack = modalDismissStackRef.current;
    if (stack.length === 0) return false;
    const top = stack[stack.length - 1]!;
    modalDismissStackRef.current = stack.slice(0, -1);
    top.dismiss();
    return true;
  }, []);

  const syncBrowserHistoryPush = useCallback((nextState: NavigationHistoryState) => {
    if (typeof window === 'undefined' || !window.history?.pushState) return;
    const nextScreen = nextState.stack[nextState.index];
    if (!nextScreen || nextScreen === 'splash') return;
    try {
      const currScreen = window.history.state?.elixScreen as ScreenId | undefined;
      if (currScreen === nextScreen && window.history.state?.elixIndex === nextState.index) return;
      const hashUrl = `${window.location.pathname}${window.location.search}#${nextScreen}`;
      if (!currScreen) {
        window.history.replaceState(
          { elixScreen: nextScreen, elixIndex: nextState.index, elixStack: nextState.stack },
          '',
          hashUrl
        );
      } else {
        window.history.pushState(
          { elixScreen: nextScreen, elixIndex: nextState.index, elixStack: nextState.stack },
          '',
          hashUrl
        );
      }
    } catch {
      // Ignore history API restrictions in embedded contexts
    }
  }, []);

  const setScreen = useCallback(
    (next: ScreenId) => {
      const curr = navStateRef.current;
      const currScreen = curr.stack[curr.index] ?? 'splash';
      if (currScreen === next) return;
      saveScrollForScreen(currScreen);
      const nextNav = pushScreenHistory(curr, next);
      navStateRef.current = nextNav;
      setNavState(nextNav);
      syncBrowserHistoryPush(nextNav);
      restoreScrollForScreen(next, true);
    },
    [restoreScrollForScreen, saveScrollForScreen, syncBrowserHistoryPush]
  );

  const goBack = useCallback(
    (fallback: ScreenId = 'home') => {
      if (dismissTopModal()) {
        return;
      }
      const curr = navStateRef.current;
      const currScreen = curr.stack[curr.index] ?? 'home';
      saveScrollForScreen(currScreen);
      const prev = stepBackScreenHistory(curr, fallback);
      if (prev === curr) return;
      const targetScreen = prev.stack[prev.index] ?? fallback;
      navStateRef.current = prev;
      setNavState(prev);
      restoreScrollForScreen(targetScreen, false);

      if (
        curr.index > 0 &&
        typeof window !== 'undefined' &&
        window.history?.state?.elixScreen &&
        typeof window.history.back === 'function'
      ) {
        ignoreNextPopRef.current = true;
        window.history.back();
      }
    },
    [dismissTopModal, restoreScrollForScreen, saveScrollForScreen]
  );

  const [pendingMnemonic, setPendingMnemonic] = useState<string | null>(null);
  const [activeMnemonic, setActiveMnemonic] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<DerivedAccountAddresses[]>([]);
  const [activeAccountIndex, setActiveAccountIndex] = useState<number>(0);
  const [authUser, setAuthUser] = useState<AuthUser | null>(() => getStoredAuthSession()?.user ?? null);
  const [authLoading, setAuthLoading] = useState<boolean>(false);
  const [lastActivityAt, setLastActivityAt] = useState<number>(Date.now());

  const activeMnemonicRef = useRef<string | null>(activeMnemonic);
  activeMnemonicRef.current = activeMnemonic;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = (evt: PopStateEvent) => {
      if (ignoreNextPopRef.current) {
        ignoreNextPopRef.current = false;
        return;
      }
      if (dismissTopModal()) {
        const curr = navStateRef.current;
        const currScreen = curr.stack[curr.index] ?? 'home';
        syncBrowserHistoryPush(curr);
        restoreScrollForScreen(currScreen, false);
        return;
      }
      const state = evt.state as
        | { elixScreen?: ScreenId; elixIndex?: number; elixStack?: ScreenId[] }
        | null;
      const hashScreen = window.location.hash.replace(/^#/, '') as ScreenId;
      const candidateScreen = state?.elixScreen ?? (VALID_SCREENS.has(hashScreen) ? hashScreen : undefined);
      if (!candidateScreen || !VALID_SCREENS.has(candidateScreen)) return;

      if (!activeMnemonicRef.current && !AUTH_ONLY_SCREENS.has(candidateScreen)) {
        const safeScreen: ScreenId = readStoredVault() ? 'login' : 'onboarding';
        const nextNav = { stack: [safeScreen], index: 0 };
        navStateRef.current = nextNav;
        setNavState(nextNav);
        return;
      }

      const curr = navStateRef.current;
      saveScrollForScreen(curr.stack[curr.index] ?? 'home');
      const nextStack =
        Array.isArray(state?.elixStack) && state.elixStack.length > 0
          ? state.elixStack.filter((s) => VALID_SCREENS.has(s))
          : pushScreenHistory(curr, candidateScreen).stack;
      const nextIdx =
        typeof state?.elixIndex === 'number' &&
        state.elixIndex >= 0 &&
        state.elixIndex < nextStack.length
          ? state.elixIndex
          : Math.max(0, nextStack.lastIndexOf(candidateScreen));

      const nextNav: NavigationHistoryState = { stack: nextStack, index: nextIdx };
      navStateRef.current = nextNav;
      setNavState(nextNav);
      restoreScrollForScreen(candidateScreen, false);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [dismissTopModal, restoreScrollForScreen, saveScrollForScreen, syncBrowserHistoryPush]);

  useEffect(() => {
    const unsubscribe = subscribeAuthSession((session) => {
      setAuthUser(session?.user ?? null);
    });
    const storedSession = getStoredAuthSession();
    if (storedSession) {
      apiClient
        .getCurrentUser()
        .then((res) => setAuthUser(res.user))
        .catch(() => {
          clearStoredAuthSession();
          setAuthUser(null);
        });
    }
    return unsubscribe;
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage quota errors
    }
  }, [theme]);

  // Splash transition after initial mount
  useEffect(() => {
    const t = setTimeout(() => {
      if (screen === 'splash') {
        setScreen(stored ? 'login' : 'onboarding');
      }
    }, 900);
    return () => clearTimeout(t);
  }, []);

  // Auto-lock timer monitoring user activity
  useEffect(() => {
    if (!activeMnemonic) return;
    const mins = stored?.autoLockMinutes ?? 5;
    if (mins <= 0) return;

    const bump = () => setLastActivityAt(Date.now());
    window.addEventListener('pointerdown', bump);
    window.addEventListener('keydown', bump);

    const interval = setInterval(() => {
      if (Date.now() - lastActivityAt > mins * 60_000) {
        setActiveMnemonic(null);
        setAccounts([]);
        setScreen('login');
      }
    }, 10_000);

    return () => {
      window.removeEventListener('pointerdown', bump);
      window.removeEventListener('keydown', bump);
      clearInterval(interval);
    };
  }, [activeMnemonic, lastActivityAt, stored?.autoLockMinutes]);

  const deriveAccountList = (
    mnemonic: string,
    count: number,
    labelsMap?: Record<number, string>
  ) => {
    const list: DerivedAccountAddresses[] = [];
    for (let i = 0; i < count; i++) {
      const customLabel = labelsMap?.[i]?.trim();
      list.push(deriveAllAddresses(mnemonic, i, customLabel || `Account ${i + 1}`));
    }
    return list;
  };

  const persistStored = (next: StoredVaultMetadata) => {
    localStorage.setItem(VAULT_STORAGE_KEY, JSON.stringify(next));
    setStored(next);
  };

  const detectDuplicateWalletImport = useCallback(
    (candidate: DerivedAccountAddresses): boolean => {
      if (!stored) return false;
      const candidateFp = computeWalletFingerprint(candidate);
      if (stored.walletFingerprint && stored.walletFingerprint === candidateFp) {
        return true;
      }
      return accounts.some((acc) => {
        if (computeWalletFingerprint(acc) === candidateFp) return true;
        const sameEvm =
          Boolean(candidate.evmAddress && acc.evmAddress) &&
          candidate.evmAddress.toLowerCase() === acc.evmAddress.toLowerCase();
        const sameBtc =
          Boolean(candidate.bitcoinAddress && acc.bitcoinAddress) &&
          candidate.bitcoinAddress === acc.bitcoinAddress;
        const sameBtcTest =
          Boolean(candidate.bitcoinTestnetAddress && acc.bitcoinTestnetAddress) &&
          candidate.bitcoinTestnetAddress === acc.bitcoinTestnetAddress;
        const sameSol =
          Boolean(candidate.solanaAddress && acc.solanaAddress) &&
          candidate.solanaAddress === acc.solanaAddress;
        return sameEvm || sameBtc || sameBtcTest || sameSol;
      });
    },
    [stored, accounts]
  );

  const saveImportedWalletVault = async (params: {
    secret: string;
    pin: string;
    label?: string;
    accountCount?: number;
    replaceExisting?: boolean;
  }) => {
    const label = params.label?.trim() || 'Main Wallet';
    const isPk = isImportedPrivateKeyToken(params.secret);
    const requestedCount = isPk
      ? 1
      : Math.max(1, Math.min(5, Math.floor(params.accountCount ?? 1)));
    const derived = deriveAccountList(params.secret, requestedCount);
    const primary = derived[0]!;
    if (stored && detectDuplicateWalletImport(primary)) {
      throw new Error('This wallet is already imported on this device.');
    }
    if (stored && !params.replaceExisting) {
      throw new Error('Confirm replacing your existing local wallet before importing.');
    }

    const fp = computeWalletFingerprint(primary);
    const encryptedVault = encryptVault(
      {
        version: 1,
        mnemonic: params.secret,
        walletLabel: label,
        accountCount: requestedCount,
        createdAt: new Date().toISOString(),
      },
      params.pin
    );
    const { hashHex, saltHex } = hashPin(params.pin);
    clearAllRegisteredCaches();
    const nextStored: StoredVaultMetadata = {
      encryptedVault,
      pinHashHex: hashHex,
      pinSaltHex: saltHex,
      walletFingerprint: fp,
      accountCount: requestedCount,
      autoLockMinutes: stored?.autoLockMinutes ?? 5,
      biometricEnabled: false,
      watchlist: stored?.watchlist ?? ['bitcoin', 'ethereum', 'solana'],
    };
    persistStored(nextStored);

    setAccounts(derived);
    setActiveAccountIndex(0);
    setActiveMnemonic(params.secret);
    setPendingMnemonic(null);
    setLastActivityAt(Date.now());

    // Register ONLY public address metadata with backend (never mnemonic/keys)
    apiClient
      .registerWalletMetadata({
        walletFingerprint: fp,
        label,
        accounts: derived.map((a) => ({
          accountIndex: a.accountIndex,
          label: a.label,
          evmAddress: a.evmAddress,
          bitcoinAddress: a.bitcoinAddress,
          solanaAddress: a.solanaAddress,
        })),
      })
      .catch(() => undefined);
  };

  const saveNewVault = async (mnemonic: string, pin: string, label = 'Main Wallet') => {
    await saveImportedWalletVault({
      secret: mnemonic,
      pin,
      label,
      accountCount: 1,
      replaceExisting: true,
    });
  };

  const loginAccount = async (email: string, password: string): Promise<AuthUser> => {
    setAuthLoading(true);
    try {
      const session = await apiClient.loginAccount({ email, password });
      setAuthUser(session.user);
      return session.user;
    } finally {
      setAuthLoading(false);
    }
  };

  const registerAccount = async (
    email: string,
    password: string,
    displayName?: string
  ): Promise<AuthUser> => {
    setAuthLoading(true);
    try {
      const session = await apiClient.registerAccount({ email, password, displayName });
      setAuthUser(session.user);
      return session.user;
    } finally {
      setAuthLoading(false);
    }
  };

  const logoutAccount = async () => {
    setAuthLoading(true);
    try {
      await apiClient.logoutAccount();
    } catch {
      clearStoredAuthSession();
    } finally {
      setAuthUser(null);
      setAuthLoading(false);
    }
  };

  const currentDeviceId = useMemo(() => getOrCreateLocalDeviceId(), []);
  const currentRpId =
    typeof window !== 'undefined' ? window.location.hostname || 'localhost' : 'localhost';

  const allBiometricCredentials = useMemo(
    () =>
      normalizeBiometricCredentials({
        legacyCredential: stored?.biometricCredential,
        legacyPrfVault: stored?.biometricEncryptedVault,
        credentials: stored?.biometricCredentials,
        fallbackDeviceId: currentDeviceId,
      }),
    [stored?.biometricCredential, stored?.biometricEncryptedVault, stored?.biometricCredentials, currentDeviceId]
  );

  const currentDeviceCredentials = useMemo(
    () => getEligibleCredentialsForCurrentDevice(allBiometricCredentials, currentDeviceId, currentRpId),
    [allBiometricCredentials, currentDeviceId, currentRpId]
  );
  const currentDeviceCredential = currentDeviceCredentials[0] ?? null;

  const getActiveCooldownError = (meta: StoredVaultMetadata): PinUnlockResult | null =>
    checkPinCooldown(meta.pinCooldownUntil, Date.now());

  const recordPinFailure = (meta: StoredVaultMetadata): PinUnlockResult => {
    const next = nextPinFailureState(meta.pinFailedAttempts, Date.now());
    persistStored({
      ...meta,
      pinFailedAttempts: next.pinFailedAttempts,
      pinCooldownUntil: next.pinCooldownUntil,
    });
    return next.result;
  };

  const unlockVaultWithPin = (pin: string): PinUnlockResult => {
    if (!stored) {
      return { ok: false, message: 'No local wallet is stored on this browser.' };
    }
    const cooldownErr = getActiveCooldownError(stored);
    if (cooldownErr) return cooldownErr;

    const pinValidation = validateWalletPin(pin);
    if (!pinValidation.valid) {
      return { ok: false, message: pinValidation.reason ?? 'PIN must be 6 to 12 numeric digits.' };
    }

    if (!verifyPin(pin, stored.pinHashHex, stored.pinSaltHex)) {
      return recordPinFailure(stored);
    }

    try {
      const payload = decryptVault(stored.encryptedVault, pin);
      const derived = deriveAccountList(payload.mnemonic, stored.accountCount || 1, stored.accountLabels);
      if (stored.pinFailedAttempts || stored.pinCooldownUntil) {
        persistStored({
          ...stored,
          pinFailedAttempts: 0,
          pinCooldownUntil: null,
        });
      }
      setAccounts(derived);
      setActiveMnemonic(payload.mnemonic);
      setLastActivityAt(Date.now());
      setScreen('home');
      return { ok: true };
    } catch {
      return {
        ok: false,
        message: 'Could not decrypt wallet vault. Check your PIN and try again.',
      };
    }
  };

  const unlockWithPin = (pin: string): boolean => unlockVaultWithPin(pin).ok;

  const changeWalletPin = (currentPin: string, newPin: string): PinChangeResult => {
    if (!stored) {
      return { ok: false, message: 'No local wallet is stored on this browser.' };
    }
    const cooldownErr = getActiveCooldownError(stored);
    if (cooldownErr) {
      return { ok: false, message: cooldownErr.message ?? 'Unlock cooldown active.' };
    }

    const newCheck = validateWalletPin(newPin);
    if (!newCheck.valid) {
      return { ok: false, message: newCheck.reason ?? 'New PIN must be 6 to 12 numeric digits.' };
    }
    if (currentPin === newPin) {
      return { ok: false, message: 'New PIN must be different from your current PIN.' };
    }

    if (!verifyPin(currentPin, stored.pinHashHex, stored.pinSaltHex)) {
      const fail = recordPinFailure(stored);
      return { ok: false, message: fail.message ?? 'Current PIN is incorrect.' };
    }

    try {
      const rotated = rotateVaultPin({
        encryptedVault: stored.encryptedVault,
        currentPin,
        currentPinHashHex: stored.pinHashHex,
        currentPinSaltHex: stored.pinSaltHex,
        newPin,
      });
      persistStored({
        ...stored,
        encryptedVault: rotated.encryptedVault,
        pinHashHex: rotated.pinHashHex,
        pinSaltHex: rotated.pinSaltHex,
        pinFailedAttempts: 0,
        pinCooldownUntil: null,
      });
      return {
        ok: true,
        message: `Wallet PIN updated (${newPin.length} digits) and vault re-encrypted with AES-256-GCM.`,
      };
    } catch {
      return {
        ok: false,
        message: 'Unable to re-encrypt vault with the new PIN.',
      };
    }
  };

  const authenticateBiometrics = async (): Promise<BiometricUnlockAttemptResult> => {
    if (currentDeviceCredentials.length === 0) {
      return {
        status: 'not_enrolled',
        reason: 'not_enrolled',
        message: 'Biometrics are not enrolled on this device yet. Enter your 6–12 digit PIN.',
      };
    }

    const res = await authenticateWithBiometricCredentials(currentDeviceCredentials);
    if (!res.ok) {
      const status =
        res.reason === 'unsupported'
          ? 'unsupported'
          : res.reason === 'cancelled'
            ? 'cancelled'
            : res.reason === 'timeout'
              ? 'timeout'
              : res.reason === 'expired'
                ? 'expired'
                : res.reason === 'invalid_credential'
                  ? 'invalid_credential'
                  : 'failed';
      return {
        status,
        reason: res.reason,
        message: res.message,
      };
    }

    const matchedCred =
      currentDeviceCredentials.find((c) => c.credentialIdBase64Url === res.matchedCredentialId) ??
      currentDeviceCredential;
    const prfBlob = matchedCred?.biometricEncryptedVault ?? stored?.biometricEncryptedVault;

    if (res.prfSecretHex && prfBlob) {
      try {
        const payload = decryptVault(prfBlob, res.prfSecretHex);
        const derived = deriveAccountList(payload.mnemonic, stored?.accountCount || 1, stored?.accountLabels);
        if (stored) {
          persistStored({
            ...stored,
            pinFailedAttempts: 0,
            pinCooldownUntil: null,
          });
        }
        setAccounts(derived);
        setActiveMnemonic(payload.mnemonic);
        setLastActivityAt(Date.now());
        setScreen('home');
        return {
          status: 'unlocked',
          message: 'Wallet unlocked with device authentication.',
        };
      } catch {
        return {
          status: 'verified_needs_pin',
          message:
            'Device identity verified, but hardware vault key could not decrypt. Enter your 6–12 digit PIN.',
        };
      }
    }

    return {
      status: 'verified_needs_pin',
      message:
        'Device identity verified via WebAuthn. Enter your 6–12 digit PIN to decrypt your wallet vault.',
    };
  };

  const enrollBiometrics = async (
    confirmPin: string
  ): Promise<{ ok: boolean; message: string; prfEnabled: boolean }> => {
    if (!stored || !activeMnemonic) {
      return {
        ok: false,
        message: 'Unlock your wallet before enrolling biometrics on this device.',
        prfEnabled: false,
      };
    }
    const cooldownErr = getActiveCooldownError(stored);
    if (cooldownErr) {
      return { ok: false, message: cooldownErr.message ?? 'Cooldown active.', prfEnabled: false };
    }
    if (!verifyPin(confirmPin, stored.pinHashHex, stored.pinSaltHex)) {
      const fail = recordPinFailure(stored);
      return { ok: false, message: fail.message ?? 'Incorrect PIN.', prfEnabled: false };
    }

    const res = await enrollBiometricCredential({
      accountLabel: activeAccount?.label ?? authUser?.email ?? 'ELIX WALLET',
      userHandle: authUser?.id,
      deviceId: currentDeviceId,
    });
    if (!res.ok || !res.credential) {
      return { ok: false, message: res.message, prfEnabled: false };
    }

    let biometricEncryptedVault: EncryptedVaultBlob | undefined;
    if (res.prfSecretHex) {
      biometricEncryptedVault = encryptVault(
        {
          version: 1,
          mnemonic: activeMnemonic,
          walletLabel: activeAccount?.label ?? 'Main Wallet',
          accountCount: stored.accountCount || 1,
          createdAt: new Date().toISOString(),
        },
        res.prfSecretHex
      );
    }

    const newCred: StoredBiometricCredential = {
      ...res.credential,
      prfEnabled: Boolean(biometricEncryptedVault),
      biometricEncryptedVault,
    };

    const updatedList = [
      ...allBiometricCredentials.filter(
        (c) => !(c.deviceId === currentDeviceId && c.rpId === newCred.rpId)
      ),
      newCred,
    ];

    persistStored({
      ...stored,
      biometricEnabled: updatedList.length > 0,
      biometricCredential: newCred,
      biometricCredentials: updatedList,
      biometricEncryptedVault,
      pinFailedAttempts: 0,
      pinCooldownUntil: null,
    });

    return {
      ok: true,
      message: res.message,
      prfEnabled: Boolean(biometricEncryptedVault),
    };
  };

  const disableBiometrics = (
    confirmPin: string,
    targetDeviceId?: string
  ): { ok: boolean; message: string } => {
    if (!stored || !activeMnemonic) {
      return { ok: false, message: 'Unlock your wallet before changing biometric settings.' };
    }
    const cooldownErr = getActiveCooldownError(stored);
    if (cooldownErr) {
      return { ok: false, message: cooldownErr.message ?? 'Cooldown active.' };
    }
    if (!verifyPin(confirmPin, stored.pinHashHex, stored.pinSaltHex)) {
      const fail = recordPinFailure(stored);
      return { ok: false, message: fail.message ?? 'Incorrect PIN.' };
    }

    const removeDevice = targetDeviceId ?? currentDeviceId;
    const remaining = allBiometricCredentials.filter((c) => c.deviceId !== removeDevice);
    const nextCurrent = remaining.find((c) => c.deviceId === currentDeviceId && c.rpId === currentRpId);

    persistStored({
      ...stored,
      biometricEnabled: remaining.length > 0,
      biometricCredential: nextCurrent,
      biometricCredentials: remaining,
      biometricEncryptedVault: nextCurrent?.biometricEncryptedVault,
      pinFailedAttempts: 0,
      pinCooldownUntil: null,
    });
    return { ok: true, message: 'Biometric enrollment removed for the selected device.' };
  };

  const lockWallet = useCallback(() => {
    clearAllRegisteredCaches();
    setActiveMnemonic(null);
    setAccounts([]);
    setScreen('login');
  }, [setScreen]);

  const addDerivedAccount = () => {
    if (!activeMnemonic || !stored || isImportedPrivateKeyToken(activeMnemonic)) return;
    const nextCount = (stored.accountCount || 1) + 1;
    const nextList = deriveAccountList(activeMnemonic, nextCount, stored.accountLabels);
    setAccounts(nextList);
    setActiveAccountIndex(nextCount - 1);
    persistStored({ ...stored, accountCount: nextCount });
  };

  const pinnedAccountIndices = useMemo(
    () =>
      (stored?.pinnedAccountIndices ?? []).filter(
        (idx) => Number.isInteger(idx) && idx >= 0 && idx < (stored?.accountCount ?? accounts.length)
      ),
    [stored?.pinnedAccountIndices, stored?.accountCount, accounts.length]
  );

  const renameAccount = (
    accountIndex: number,
    newLabel: string
  ): { ok: boolean; message: string } => {
    if (!stored || !activeMnemonic) {
      return { ok: false, message: 'Unlock your wallet before renaming accounts.' };
    }
    const target = accounts.find((a) => a.accountIndex === accountIndex);
    if (!target) {
      return { ok: false, message: 'Selected account was not found.' };
    }
    const validation = validateAccountLabel(
      newLabel,
      accounts.map((a) => a.label),
      target.label
    );
    if (!validation.valid) {
      return { ok: false, message: validation.error ?? 'Invalid account name.' };
    }
    const nextLabels = {
      ...(stored.accountLabels ?? {}),
      [accountIndex]: validation.trimmed,
    };
    persistStored({ ...stored, accountLabels: nextLabels });
    setAccounts((curr) =>
      curr.map((acc) =>
        acc.accountIndex === accountIndex ? { ...acc, label: validation.trimmed } : acc
      )
    );
    return { ok: true, message: `Renamed account to ${validation.trimmed}.` };
  };

  const togglePinAccount = (accountIndex: number): boolean => {
    if (!stored) return false;
    const current = new Set(stored.pinnedAccountIndices ?? []);
    if (current.has(accountIndex)) {
      current.delete(accountIndex);
    } else {
      current.add(accountIndex);
    }
    const nextPinned = Array.from(current).sort((a, b) => a - b);
    persistStored({ ...stored, pinnedAccountIndices: nextPinned });
    return current.has(accountIndex);
  };

  const setAutoLockMinutes = (mins: number) => {
    if (!stored) return;
    persistStored({ ...stored, autoLockMinutes: mins });
  };

  const toggleWatchlist = (coinId: string) => {
    if (!stored) return;
    const exists = stored.watchlist.includes(coinId);
    const next = exists
      ? stored.watchlist.filter((id) => id !== coinId)
      : [...stored.watchlist, coinId];
    persistStored({ ...stored, watchlist: next });
  };

  const customTokens = stored?.customTokens ?? [];
  const hiddenTokens = stored?.hiddenTokens ?? [];

  const addCustomToken = (token: CustomTokenConfig): { ok: boolean; message?: string } => {
    if (!stored) {
      return { ok: false, message: 'Initialize or unlock a wallet before adding tokens.' };
    }
    const key = getTokenStorageKey(token.networkId, token.contractAddress);
    const current = stored.customTokens ?? [];
    if (current.some((t) => getTokenStorageKey(t.networkId, t.contractAddress) === key)) {
      return {
        ok: false,
        message: `${token.symbol} is already added on ${SUPPORTED_NETWORKS[token.networkId]?.name ?? token.networkId}.`,
      };
    }
    const nextHidden = (stored.hiddenTokens ?? []).filter((h) => h !== key);
    persistStored({
      ...stored,
      customTokens: [...current, token],
      hiddenTokens: nextHidden,
    });
    return { ok: true };
  };

  const removeCustomToken = (networkId: NetworkId, contractAddress: string) => {
    if (!stored) return;
    const key = getTokenStorageKey(networkId, contractAddress);
    persistStored({
      ...stored,
      customTokens: (stored.customTokens ?? []).filter(
        (t) => getTokenStorageKey(t.networkId, t.contractAddress) !== key
      ),
    });
  };

  const hideToken = (networkId: NetworkId, contractAddress: string) => {
    if (!stored) return;
    const key = getTokenStorageKey(networkId, contractAddress);
    const currentHidden = stored.hiddenTokens ?? [];
    if (currentHidden.includes(key)) return;
    persistStored({
      ...stored,
      hiddenTokens: [...currentHidden, key],
    });
  };

  const unhideToken = (networkId: NetworkId, contractAddress: string) => {
    if (!stored) return;
    const key = getTokenStorageKey(networkId, contractAddress);
    persistStored({
      ...stored,
      hiddenTokens: (stored.hiddenTokens ?? []).filter((h) => h !== key),
    });
  };

  const exportEncryptedBackup = () => stored?.encryptedVault ?? null;

  const copyWithAutoClear = async (text: string) => {
    await navigator.clipboard.writeText(text);
    // Clear clipboard after 30 seconds if page remains open
    setTimeout(() => {
      navigator.clipboard.writeText('').catch(() => undefined);
    }, 30_000);
  };

  const wipeLocalVault = useCallback(() => {
    clearAllRegisteredCaches();
    localStorage.removeItem(VAULT_STORAGE_KEY);
    setStored(null);
    setActiveMnemonic(null);
    setPendingMnemonic(null);
    setAccounts([]);
    setScreen('onboarding');
  }, [setScreen]);

  const activeAccount = useMemo(
    () => accounts[activeAccountIndex] ?? accounts[0] ?? null,
    [accounts, activeAccountIndex]
  );

  const toggleTheme = useCallback(() => {
    setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
  }, []);

  const contextValue = useMemo<WalletContextValue>(
    () => ({
      screen,
      previousScreen,
      canGoBack,
      setScreen,
      goBack,
      registerModalDismiss,
      selectedCoinId,
      setSelectedCoinId,
      selectedNetworkId,
      setSelectedNetworkId,
      theme,
      toggleTheme,
      fiatCurrency,
      setFiatCurrency,
      includeTestnets,
      setIncludeTestnets,
      hasVault: Boolean(stored),
      isUnlocked: Boolean(activeMnemonic),
      isHdWallet: Boolean(activeMnemonic && !isImportedPrivateKeyToken(activeMnemonic)),
      pendingMnemonic,
      setPendingMnemonic,
      activeMnemonic,
      accounts,
      activeAccountIndex,
      setActiveAccountIndex,
      activeAccount,
      pinnedAccountIndices,
      renameAccount,
      togglePinAccount,
      detectDuplicateWalletImport,
      saveImportedWalletVault,
      autoLockMinutes: stored?.autoLockMinutes ?? 5,
      setAutoLockMinutes,
      watchlist: stored?.watchlist ?? ['bitcoin', 'ethereum', 'solana'],
      toggleWatchlist,
      customTokens,
      hiddenTokens,
      addCustomToken,
      removeCustomToken,
      hideToken,
      unhideToken,
      authUser,
      authLoading,
      currentDeviceId,
      biometricEnabled: Boolean(currentDeviceCredential),
      biometricCredential: currentDeviceCredential,
      biometricCredentials: allBiometricCredentials,
      biometricPrfUnlockAvailable: Boolean(
        currentDeviceCredential?.biometricEncryptedVault ||
          (currentDeviceCredential?.prfEnabled && stored?.biometricEncryptedVault)
      ),
      pinFailedAttempts: stored?.pinFailedAttempts ?? 0,
      pinCooldownUntil: stored?.pinCooldownUntil ?? null,
      loginAccount,
      registerAccount,
      logoutAccount,
      saveNewVault,
      unlockWithPin,
      unlockVaultWithPin,
      changeWalletPin,
      authenticateBiometrics,
      enrollBiometrics,
      disableBiometrics,
      lockWallet,
      addDerivedAccount,
      exportEncryptedBackup,
      copyWithAutoClear,
      wipeLocalVault,
    }),
    [
      screen,
      previousScreen,
      canGoBack,
      setScreen,
      goBack,
      registerModalDismiss,
      selectedCoinId,
      selectedNetworkId,
      theme,
      toggleTheme,
      fiatCurrency,
      includeTestnets,
      stored,
      activeMnemonic,
      pendingMnemonic,
      accounts,
      activeAccountIndex,
      activeAccount,
      pinnedAccountIndices,
      customTokens,
      hiddenTokens,
      authUser,
      authLoading,
      currentDeviceId,
      currentDeviceCredential,
      allBiometricCredentials,
      lockWallet,
      wipeLocalVault,
    ]
  );

  return <WalletContext.Provider value={contextValue}>{children}</WalletContext.Provider>;
}

export function useWallet() {
  const ctx = useContext(WalletContext);
  if (!ctx) throw new Error('useWallet must be used inside WalletProvider');
  return ctx;
}

export function useOptionalWallet() {
  return useContext(WalletContext);
}
