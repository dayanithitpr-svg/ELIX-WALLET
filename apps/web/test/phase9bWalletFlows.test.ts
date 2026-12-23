import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  computeSpendableAndValidateSend,
  SUPPORTED_NETWORKS,
  type CustomTokenConfig,
  type NormalizedTransaction,
} from '@wallet/shared';
import { deriveAllAddresses } from '@wallet/core';

const testMnemonic =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const testAccount = deriveAllAddresses(testMnemonic, 0, 'Account 1');

const mockWalletState = {
  screen: 'send' as string,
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
  includeTestnets: true,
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
  currentDeviceId: 'dev-phase9b',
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
    Menu: Icon,
    PanelLeftClose: Icon,
    PanelLeftOpen: Icon,
    PieChart: Icon,
    QrCode: Icon,
    RefreshCw: Icon,
    Search: Icon,
    Settings: Icon,
    Shield: Icon,
    ShieldAlert: Icon,
    ShieldCheck: Icon,
    Star: Icon,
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
  };
});

import { PRIMARY_NAV_ITEMS } from '../src/components/layout/Layout';
import {
  computeNextPollDelayMs,
  emitWalletRefresh,
  subscribeWalletRefresh,
} from '../src/hooks/useWalletData';
import { PortfolioScreen } from '../src/screens/HomePortfolioScreens';
import { SwapScreen, TradingScreen } from '../src/screens/MarketTradeScreens';
import {
  filterActivityTransactions,
  SendScreen,
  TransactionHistoryScreen,
} from '../src/screens/TransferAdminScreens';
import { getTokenStorageKey } from '../src/state/WalletContext';

describe('Phase 9B Wallet Functionality, Live Refresh, Tokens, Swap & Activity', () => {
  it('calculates spendable MAX reserving native gas fee and validates insufficient balance, decimals & Bitcoin dust', () => {
    // Native ETH send: 0.5 ETH balance - 0.0021 ETH fee = 0.4979 ETH spendable
    const nativeMax = computeSpendableAndValidateSend({
      amountText: '0.4979',
      decimals: 18,
      family: 'evm',
      isNative: true,
      assetRawBalance: '500000000000000000',
      nativeRawBalance: '500000000000000000',
      estimatedGasFeeNativeFormatted: '0.0021',
      nativeDecimals: 18,
    });
    expect(nativeMax.spendableFormatted).toBe('0.4979');
    expect(nativeMax.valid).toBe(true);

    // Attempting to spend full 0.5 ETH without gas reserve is rejected
    const spendGasReserve = computeSpendableAndValidateSend({
      amountText: '0.5',
      decimals: 18,
      family: 'evm',
      isNative: true,
      assetRawBalance: '500000000000000000',
      nativeRawBalance: '500000000000000000',
      estimatedGasFeeNativeFormatted: '0.0021',
      nativeDecimals: 18,
    });
    expect(spendGasReserve.valid).toBe(false);
    expect(spendGasReserve.error).toContain('reserving estimated network gas fees');

    // ERC-20 token MAX allows 120.5 USDC when native ETH covers gas, rejects when native ETH < gas
    const erc20Ok = computeSpendableAndValidateSend({
      amountText: '120.5',
      decimals: 6,
      family: 'evm',
      isNative: false,
      assetRawBalance: '120500000',
      nativeRawBalance: '5000000000000000',
      estimatedGasFeeNativeFormatted: '0.0021',
      nativeDecimals: 18,
    });
    expect(erc20Ok.spendableFormatted).toBe('120.5');
    expect(erc20Ok.valid).toBe(true);

    const erc20NoGas = computeSpendableAndValidateSend({
      amountText: '10',
      decimals: 6,
      family: 'evm',
      isNative: false,
      assetRawBalance: '120500000',
      nativeRawBalance: '1000000000000000',
      estimatedGasFeeNativeFormatted: '0.0021',
      nativeDecimals: 18,
    });
    expect(erc20NoGas.valid).toBe(false);
    expect(erc20NoGas.error).toContain('native balance');

    // Decimals & Bitcoin dust checks
    const tooManyDecimals = computeSpendableAndValidateSend({
      amountText: '1.1234567',
      decimals: 6,
      family: 'evm',
      isNative: false,
      assetRawBalance: '120500000',
      nativeRawBalance: '5000000000000000',
      estimatedGasFeeNativeFormatted: '0.001',
      nativeDecimals: 18,
    });
    expect(tooManyDecimals.valid).toBe(false);
    expect(tooManyDecimals.error).toContain('6 decimal places');

    const btcDust = computeSpendableAndValidateSend({
      amountText: '0.00000100',
      decimals: 8,
      family: 'bitcoin',
      isNative: true,
      assetRawBalance: '100000',
      nativeRawBalance: '100000',
      estimatedGasFeeNativeFormatted: '0.00000500',
      nativeDecimals: 8,
    });
    expect(btcDust.valid).toBe(false);
    expect(btcDust.error).toContain('546 sats');
  });

  it('renders SendScreen with network-specific balance panel, MAX button, and PortfolioScreen Add Token entry', () => {
    const sendHtml = renderToStaticMarkup(React.createElement(SendScreen));
    expect(sendHtml).toContain('Selected Network:');
    expect(sendHtml).toContain('Ethereum Sepolia');
    expect(sendHtml).toContain('MAX');
    expect(sendHtml).toContain(testAccount.evmAddress);
    expect(sendHtml).not.toContain(testAccount.bitcoinAddress);

    const portfolioHtml = renderToStaticMarkup(React.createElement(PortfolioScreen));
    expect(portfolioHtml).toContain('+ Add Token');
  });

  it('normalizes token duplicate keys case-insensitively on EVM and case-sensitively on Solana', () => {
    const evmLower = getTokenStorageKey('ethereum', '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48');
    const evmUpper = getTokenStorageKey('ethereum', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48');
    expect(evmLower).toBe(evmUpper);

    const solA = getTokenStorageKey('solana', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
    const solB = getTokenStorageKey('solana', 'epjfwdd5aufqssqem2qn1xzybapc8g4weggkzwytdt1v');
    expect(solA).not.toBe(solB);
  });

  it('removes Buy, Sell, graph, and Overview from Trade module UI and exposes Testnet indicators in SwapScreen', () => {
    const tradeHtml = renderToStaticMarkup(React.createElement(TradingScreen));
    expect(tradeHtml).toContain('Token Swap');
    expect(tradeHtml).toContain('>Swap<');
    expect(tradeHtml).toContain('>Bridge<');
    expect(tradeHtml).toContain('>Markets<');
    expect(tradeHtml).not.toContain('>Overview<');
    expect(tradeHtml).not.toContain('Trade Terminal');
    expect(tradeHtml).not.toContain('Buy Crypto');
    expect(tradeHtml).not.toContain('Sell Crypto');
    expect(tradeHtml).not.toContain('Open Buy');
    expect(tradeHtml).not.toContain('Open Sell');

    const swapHtml = renderToStaticMarkup(React.createElement(SwapScreen));
    expect(swapHtml).toContain('Ethereum Sepolia (Testnet)');
    expect(swapHtml).toContain('Solana Devnet (Testnet)');
    expect(swapHtml).toContain('Bitcoin Testnet (Testnet)');
    expect(swapHtml).toContain('Ethereum Mainnet (Mainnet)');
    expect(swapHtml).not.toContain('Open Buy');

    const tradesNav = PRIMARY_NAV_ITEMS.find((i) => i.id === 'trading');
    expect(tradesNav?.matchScreens).not.toContain('buy');
    expect(tradesNav?.matchScreens).not.toContain('sell');
  });

  it('defaults Activity network filter to All Networks and filters multi-network transactions accurately', () => {
    const activityHtml = renderToStaticMarkup(React.createElement(TransactionHistoryScreen));
    expect(activityHtml).toContain('All Networks');
    expect(activityHtml).toContain('id="history-network"');
    expect(activityHtml).toContain('Ethereum Sepolia');

    const sampleTxs: NormalizedTransaction[] = [
      {
        hash: '0x1111',
        networkId: 'sepolia',
        family: 'evm',
        type: 'send',
        status: 'confirmed',
        from: testAccount.evmAddress,
        to: '0x2222',
        amount: '0.1',
        rawAmount: '100000000000000000',
        symbol: 'ETH',
        timestamp: '2026-12-22T02:00:00Z',
        explorerUrl: SUPPORTED_NETWORKS.sepolia.explorerUrl,
      },
      {
        hash: 'sig2222',
        networkId: 'solana-devnet',
        family: 'solana',
        type: 'receive',
        status: 'pending',
        from: 'src',
        to: testAccount.solanaAddress,
        amount: '1.5',
        rawAmount: '1500000000',
        symbol: 'SOL',
        timestamp: '2026-12-22T03:00:00Z',
        explorerUrl: SUPPORTED_NETWORKS['solana-devnet'].explorerUrl,
      },
    ];

    expect(filterActivityTransactions(sampleTxs, { networkFilter: 'all' })).toHaveLength(2);
    expect(filterActivityTransactions(sampleTxs, { networkFilter: 'sepolia' })).toHaveLength(1);
    expect(
      filterActivityTransactions(sampleTxs, { networkFilter: 'all', statusFilter: 'pending' })
    ).toHaveLength(1);
    expect(
      filterActivityTransactions(sampleTxs, { networkFilter: 'solana-devnet', typeFilter: 'send' })
    ).toHaveLength(0);
  });

  it('implements exponential polling backoff and delivers wallet live refresh events', () => {
    expect(computeNextPollDelayMs(30_000, 0)).toBe(30_000);
    expect(computeNextPollDelayMs(30_000, 1)).toBe(60_000);
    expect(computeNextPollDelayMs(30_000, 2)).toBe(120_000);
    expect(computeNextPollDelayMs(30_000, 5, 120_000)).toBe(120_000);

    const events: Array<{ reason: string; networkId?: string }> = [];
    const unsub = subscribeWalletRefresh((evt) => events.push(evt));
    emitWalletRefresh({ reason: 'tx_submitted', networkId: 'sepolia' });
    unsub();
    emitWalletRefresh({ reason: 'manual' });

    expect(events).toEqual([{ reason: 'tx_submitted', networkId: 'sepolia' }]);
  });
});
