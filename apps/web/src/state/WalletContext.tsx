import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { DerivedAccountAddresses, NetworkId } from '@wallet/shared';
import {
  computeWalletFingerprint,
  decryptVault,
  deriveAllAddresses,
  encryptVault,
  hashPin,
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

export type ScreenId =
  | 'splash'
  | 'onboarding'
  | 'login'
  | 'register'
  | 'create-wallet'
  | 'import-wallet'
  | 'verify-phrase'
  | 'home'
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
  | 'security';

interface StoredVaultMetadata {
  encryptedVault: EncryptedVaultBlob;
  pinHashHex: string;
  pinSaltHex: string;
  accountCount: number;
  autoLockMinutes: number;
  biometricEnabled: boolean;
  watchlist: string[];
}

const VAULT_STORAGE_KEY = 'aegis_encrypted_vault_v1';

interface WalletContextValue {
  screen: ScreenId;
  setScreen: (s: ScreenId) => void;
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
  pendingMnemonic: string | null;
  setPendingMnemonic: (m: string | null) => void;
  activeMnemonic: string | null;
  accounts: DerivedAccountAddresses[];
  activeAccountIndex: number;
  setActiveAccountIndex: (idx: number) => void;
  activeAccount: DerivedAccountAddresses | null;
  autoLockMinutes: number;
  setAutoLockMinutes: (mins: number) => void;
  watchlist: string[];
  toggleWatchlist: (coinId: string) => void;
  authUser: AuthUser | null;
  authLoading: boolean;
  loginAccount: (email: string, password: string) => Promise<AuthUser>;
  registerAccount: (email: string, password: string, displayName?: string) => Promise<AuthUser>;
  logoutAccount: () => Promise<void>;
  saveNewVault: (mnemonic: string, pin: string, label?: string) => Promise<void>;
  unlockWithPin: (pin: string) => boolean;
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

export function WalletProvider({ children }: { children: React.ReactNode }) {
  const [stored, setStored] = useState<StoredVaultMetadata | null>(() => readStoredVault());
  const [screen, setScreen] = useState<ScreenId>('splash');
  const [selectedCoinId, setSelectedCoinId] = useState<string>('bitcoin');
  const [selectedNetworkId, setSelectedNetworkId] = useState<NetworkId>('ethereum');
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [fiatCurrency, setFiatCurrency] = useState<'USD' | 'INR'>('USD');
  const [includeTestnets, setIncludeTestnets] = useState<boolean>(false);

  const [pendingMnemonic, setPendingMnemonic] = useState<string | null>(null);
  const [activeMnemonic, setActiveMnemonic] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<DerivedAccountAddresses[]>([]);
  const [activeAccountIndex, setActiveAccountIndex] = useState<number>(0);
  const [authUser, setAuthUser] = useState<AuthUser | null>(() => getStoredAuthSession()?.user ?? null);
  const [authLoading, setAuthLoading] = useState<boolean>(false);
  const [lastActivityAt, setLastActivityAt] = useState<number>(Date.now());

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

  const deriveAccountList = (mnemonic: string, count: number) => {
    const list: DerivedAccountAddresses[] = [];
    for (let i = 0; i < count; i++) {
      list.push(deriveAllAddresses(mnemonic, i, `Account ${i + 1}`));
    }
    return list;
  };

  const persistStored = (next: StoredVaultMetadata) => {
    localStorage.setItem(VAULT_STORAGE_KEY, JSON.stringify(next));
    setStored(next);
  };

  const saveNewVault = async (mnemonic: string, pin: string, label = 'Main Wallet') => {
    const encryptedVault = encryptVault(
      {
        version: 1,
        mnemonic,
        walletLabel: label,
        accountCount: 1,
        createdAt: new Date().toISOString(),
      },
      pin
    );
    const { hashHex, saltHex } = hashPin(pin);
    const nextStored: StoredVaultMetadata = {
      encryptedVault,
      pinHashHex: hashHex,
      pinSaltHex: saltHex,
      accountCount: 1,
      autoLockMinutes: 5,
      biometricEnabled: false,
      watchlist: ['bitcoin', 'ethereum', 'solana'],
    };
    persistStored(nextStored);

    const derived = deriveAccountList(mnemonic, 1);
    setAccounts(derived);
    setActiveAccountIndex(0);
    setActiveMnemonic(mnemonic);
    setPendingMnemonic(null);
    setLastActivityAt(Date.now());

    // Register ONLY public address metadata with backend (never mnemonic/keys)
    const fp = computeWalletFingerprint(derived[0]!);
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

  const unlockWithPin = (pin: string): boolean => {
    if (!stored) return false;
    if (!verifyPin(pin, stored.pinHashHex, stored.pinSaltHex)) {
      return false;
    }
    const payload = decryptVault(stored.encryptedVault, pin);
    const derived = deriveAccountList(payload.mnemonic, stored.accountCount || 1);
    setAccounts(derived);
    setActiveMnemonic(payload.mnemonic);
    setLastActivityAt(Date.now());
    setScreen('home');
    return true;
  };

  const lockWallet = () => {
    setActiveMnemonic(null);
    setAccounts([]);
    setScreen('login');
  };

  const addDerivedAccount = () => {
    if (!activeMnemonic || !stored) return;
    const nextCount = (stored.accountCount || 1) + 1;
    const nextList = deriveAccountList(activeMnemonic, nextCount);
    setAccounts(nextList);
    setActiveAccountIndex(nextCount - 1);
    persistStored({ ...stored, accountCount: nextCount });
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

  const exportEncryptedBackup = () => stored?.encryptedVault ?? null;

  const copyWithAutoClear = async (text: string) => {
    await navigator.clipboard.writeText(text);
    // Clear clipboard after 30 seconds if page remains open
    setTimeout(() => {
      navigator.clipboard.writeText('').catch(() => undefined);
    }, 30_000);
  };

  const wipeLocalVault = () => {
    localStorage.removeItem(VAULT_STORAGE_KEY);
    setStored(null);
    setActiveMnemonic(null);
    setPendingMnemonic(null);
    setAccounts([]);
    setScreen('onboarding');
  };

  const activeAccount = useMemo(
    () => accounts[activeAccountIndex] ?? accounts[0] ?? null,
    [accounts, activeAccountIndex]
  );

  return (
    <WalletContext.Provider
      value={{
        screen,
        setScreen,
        selectedCoinId,
        setSelectedCoinId,
        selectedNetworkId,
        setSelectedNetworkId,
        theme,
        toggleTheme: () => setTheme((t) => (t === 'dark' ? 'light' : 'dark')),
        fiatCurrency,
        setFiatCurrency,
        includeTestnets,
        setIncludeTestnets,
        hasVault: Boolean(stored),
        isUnlocked: Boolean(activeMnemonic),
        pendingMnemonic,
        setPendingMnemonic,
        activeMnemonic,
        accounts,
        activeAccountIndex,
        setActiveAccountIndex,
        activeAccount,
        autoLockMinutes: stored?.autoLockMinutes ?? 5,
        setAutoLockMinutes,
        watchlist: stored?.watchlist ?? ['bitcoin', 'ethereum', 'solana'],
        toggleWatchlist,
        authUser,
        authLoading,
        loginAccount,
        registerAccount,
        logoutAccount,
        saveNewVault,
        unlockWithPin,
        lockWallet,
        addDerivedAccount,
        exportEncryptedBackup,
        copyWithAutoClear,
        wipeLocalVault,
      }}
    >
      {children}
    </WalletContext.Provider>
  );
}

export function useWallet() {
  const ctx = useContext(WalletContext);
  if (!ctx) throw new Error('useWallet must be used inside WalletProvider');
  return ctx;
}
