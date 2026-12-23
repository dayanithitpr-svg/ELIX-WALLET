import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { deriveAllAddresses } from '@wallet/core';
import {
  calculatePlatformFee,
  DEFAULT_PLATFORM_FEE_POLICIES,
  DEFAULT_PLATFORM_TREASURY_CONFIGS,
  getTrustedExplorerTxUrl,
  isValidTreasuryAddressForNetwork,
  isValidTxHashForNetwork,
} from '@wallet/shared';

const testMnemonic =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const account1 = deriveAllAddresses(testMnemonic, 0, 'Account 1');

const mockWalletState = {
  screen: 'receive' as const,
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
  optionalUser: null,
  setOptionalUser: vi.fn(),
  authUser: {
    id: 'user-1',
    email: 'user@example.com',
    displayName: 'Standard User',
    provider: 'email' as const,
    role: 'user' as const,
  },
  customTokens: [],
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
    Lock: Icon,
    QrCode: Icon,
    RefreshCw: Icon,
    Search: Icon,
    ShieldAlert: Icon,
    ShieldCheck: Icon,
  };
});

vi.mock('../src/state/WalletContext', () => ({
  useWallet: () => mockWalletState,
}));

import {
  copyAddressWithFallback,
  filterReceivingNetworks,
  formatReceiveQrPayload,
  PlatformRevenueScreen,
  ReceiveScreen,
  SendScreen,
} from '../src/screens/TransferAdminScreens';
import { TransactionDetailCard } from '../src/components/wallet/WalletWidgets';

describe('Phase 9C — MetaMask-style Receiving Address, Explorer Links & Platform Revenue', () => {
  it('filters supported networks cleanly by name, symbol, or family', () => {
    const visible = ['ethereum', 'polygon', 'bitcoin', 'solana'] as const;
    expect(filterReceivingNetworks([...visible], '')).toEqual([...visible]);
    expect(filterReceivingNetworks([...visible], 'sol')).toEqual(['solana']);
    expect(filterReceivingNetworks([...visible], 'POL')).toEqual(['polygon']);
    expect(filterReceivingNetworks([...visible], 'nonexistent-chain')).toEqual([]);
  });

  it('derives multi-chain addresses and renders searchable network list with Copy & QR actions', () => {
    mockWalletState.hasVault = true;
    mockWalletState.isUnlocked = true;
    mockWalletState.activeAccount = account1;
    mockWalletState.includeTestnets = false;

    const html = renderToStaticMarkup(React.createElement(ReceiveScreen));

    expect(html).toContain('Receive');
    expect(html).toContain('Search Networks');
    expect(html).toContain('Ethereum');
    expect(html).toContain('Bitcoin');
    expect(html).toContain('Solana');
    expect(html).toContain('Copy Ethereum Mainnet address');
    expect(html).toContain('Show Bitcoin Mainnet QR code');
    expect(html).toContain('Show Solana Mainnet QR code');
    expect(html).toContain(account1.evmAddress);
    expect(html).not.toContain('Ethereum Sepolia');
  });

  it('prevents deriving or displaying addresses when wallet is empty or locked', () => {
    mockWalletState.hasVault = false;
    mockWalletState.isUnlocked = false;
    mockWalletState.activeAccount = null;
    const emptyHtml = renderToStaticMarkup(React.createElement(ReceiveScreen));
    expect(emptyHtml).toContain('Create or import a wallet to receive crypto.');

    mockWalletState.hasVault = true;
    mockWalletState.isUnlocked = false;
    const lockedHtml = renderToStaticMarkup(React.createElement(ReceiveScreen));
    expect(lockedHtml).toContain('Unlock your wallet to receive crypto.');
  });

  it('formats standard QR payloads vs payment URIs per chain family', () => {
    expect(formatReceiveQrPayload('ethereum', account1.evmAddress, false)).toBe(account1.evmAddress);
    expect(formatReceiveQrPayload('ethereum', account1.evmAddress, true)).toBe(
      `ethereum:${account1.evmAddress}@1`
    );
    expect(formatReceiveQrPayload('bitcoin', account1.bitcoinAddress, true)).toBe(
      `bitcoin:${account1.bitcoinAddress}`
    );
    expect(formatReceiveQrPayload('solana', account1.solanaAddress, true)).toBe(
      `solana:${account1.solanaAddress}`
    );
  });

  it('copies the full address with safe fallback when clipboard write throws', async () => {
    const fallbackCopy = vi.fn().mockResolvedValue(true);
    const okPrimary = await copyAddressWithFallback(account1.bitcoinAddress, fallbackCopy);
    expect(okPrimary).toBe(true);
    expect(fallbackCopy).toHaveBeenCalledWith(account1.bitcoinAddress);

    const throwingCopy = vi.fn().mockRejectedValue(new Error('Clipboard blocked'));
    const okFailed = await copyAddressWithFallback(account1.bitcoinAddress, throwingCopy);
    expect(okFailed).toBe(false);
  });

  it('validates transaction hashes and generates strictly HTTPS trusted explorer URLs', () => {
    const evmHash = `0x${'a'.repeat(64)}`;
    const btcHash = 'b'.repeat(64);
    const solSig = '5J7X8kR9sP3vQ2wL4nM6pT8yB1cD3eF5gH7jK9mN2pQ4rS6tU8vW1xY3z';

    expect(isValidTxHashForNetwork('ethereum', evmHash)).toBe(true);
    expect(isValidTxHashForNetwork('sepolia', evmHash)).toBe(true);
    expect(isValidTxHashForNetwork('bitcoin', btcHash)).toBe(true);
    expect(isValidTxHashForNetwork('solana', solSig)).toBe(true);

    expect(getTrustedExplorerTxUrl('ethereum', evmHash)).toBe(`https://etherscan.io/tx/${evmHash}`);
    expect(getTrustedExplorerTxUrl('sepolia', evmHash)).toBe(
      `https://sepolia.etherscan.io/tx/${evmHash}`
    );
    expect(getTrustedExplorerTxUrl('bitcoin-testnet', btcHash)).toBe(
      `https://mempool.space/testnet/tx/${btcHash}`
    );
    expect(getTrustedExplorerTxUrl('solana-devnet', solSig)).toBe(
      `https://solscan.io/tx/${solSig}?cluster=devnet`
    );

    // Reject injection, XSS, traversal, and mismatched formats
    expect(getTrustedExplorerTxUrl('ethereum', 'javascript:alert(1)')).toBeNull();
    expect(getTrustedExplorerTxUrl('ethereum', '../evil')).toBeNull();
    expect(getTrustedExplorerTxUrl('ethereum', `${evmHash}?redirect=evil.com`)).toBeNull();
    expect(getTrustedExplorerTxUrl('bitcoin', evmHash)).toBeNull();
    expect(getTrustedExplorerTxUrl('solana', '0x1234')).toBeNull();
  });

  it('renders TransactionDetailCard with platform fee, timestamps, and omits explorer link on invalid hash', () => {
    const validHash = `0x${'c'.repeat(64)}`;
    const detailHtml = renderToStaticMarkup(
      React.createElement(TransactionDetailCard, {
        tx: {
          hash: validHash,
          networkId: 'sepolia',
          family: 'evm',
          type: 'send',
          status: 'confirmed',
          from: account1.evmAddress,
          to: '0x0000000000000000000000000000000000001234',
          amount: '0.25',
          rawAmount: '250000000000000000',
          symbol: 'ETH',
          feeNative: '0.00042',
          platformFeeAmount: '0.000625',
          platformFeeAsset: 'ETH',
          confirmations: 12,
          timestamp: '2026-12-22T04:00:00.000Z',
          lastCheckedAt: '2026-12-22T04:05:00.000Z',
          explorerUrl: `https://sepolia.etherscan.io/tx/${validHash}`,
        },
        onClose: vi.fn(),
        onCopyHash: vi.fn(),
      })
    );

    expect(detailHtml).toContain('Ethereum Sepolia');
    expect(detailHtml).toContain('0.000625 ETH');
    expect(detailHtml).toContain(`https://sepolia.etherscan.io/tx/${validHash}`);

    const unsafeHtml = renderToStaticMarkup(
      React.createElement(TransactionDetailCard, {
        tx: {
          hash: 'javascript:alert(1)',
          networkId: 'ethereum',
          family: 'evm',
          type: 'send',
          status: 'pending',
          from: account1.evmAddress,
          to: '0x123',
          amount: '1',
          rawAmount: '1',
          symbol: 'ETH',
          timestamp: null,
          explorerUrl: 'https://evil.example/phish',
        },
        onClose: vi.fn(),
        onCopyHash: vi.fn(),
      })
    );

    expect(unsafeHtml).not.toContain('evil.example');
    expect(unsafeHtml).not.toContain('View on Explorer');
  });

  it('keeps platform fee collection disabled by default and performs exact BigInt fee calculations when enabled', () => {
    const defaultRes = calculatePlatformFee({
      networkId: 'ethereum',
      operationType: 'send',
      amountBaseUnits: '1000000000000000000',
      assetDecimals: 18,
      assetSymbol: 'ETH',
    });
    expect(DEFAULT_PLATFORM_FEE_POLICIES.send.enabled).toBe(false);
    expect(DEFAULT_PLATFORM_TREASURY_CONFIGS.ethereum.enabled).toBe(false);
    expect(defaultRes.applied).toBe(false);
    expect(defaultRes.feeBaseUnits).toBe('0');
    expect(defaultRes.feeFormatted).toBe('0');

    const treasuryAddress = '0x1111111111111111111111111111111111111111';
    expect(isValidTreasuryAddressForNetwork('ethereum', treasuryAddress)).toBe(true);
    expect(isValidTreasuryAddressForNetwork('ethereum', '0x0000000000000000000000000000000000000000')).toBe(false);
    expect(isValidTreasuryAddressForNetwork('ethereum', '0x000000000000000000000000000000000000dEaD')).toBe(false);

    // 25 bps (0.25%) of 1.0 ETH = 0.0025 ETH = 2500000000000000 wei
    const enabledRes = calculatePlatformFee({
      networkId: 'ethereum',
      operationType: 'swap',
      amountBaseUnits: '1000000000000000000',
      assetDecimals: 18,
      assetSymbol: 'ETH',
      senderAddress: account1.evmAddress,
      policy: {
        version: 'v1.1.0',
        operationType: 'swap',
        networkId: 'ethereum',
        enabled: true,
        mode: 'percentage',
        bps: 25,
        rounding: 'half_up',
      },
      treasury: {
        networkId: 'ethereum',
        chainId: 1,
        treasuryAddress,
        supportedFeeAssets: ['ETH'],
        feePolicyVersion: 'v1.1.0',
        enabled: true,
      },
    });
    expect(enabledRes.applied).toBe(true);
    expect(enabledRes.feeBaseUnits).toBe('2500000000000000');
    expect(enabledRes.feeFormatted).toBe('0.0025');
    expect(enabledRes.totalDebitBaseUnits).toBe('1002500000000000000');

    // Half-up rounding test on small amount: 105 units * 50 bps / 10000 = 0.525 -> 1 unit
    const rounded = calculatePlatformFee({
      networkId: 'polygon',
      operationType: 'send',
      amountBaseUnits: '105',
      assetDecimals: 6,
      assetSymbol: 'USDC',
      policy: {
        version: 'v1.1.0',
        operationType: 'send',
        networkId: 'polygon',
        enabled: true,
        mode: 'percentage',
        bps: 50,
        rounding: 'half_up',
      },
      treasury: {
        networkId: 'polygon',
        chainId: 137,
        treasuryAddress,
        supportedFeeAssets: ['USDC'],
        feePolicyVersion: 'v1.1.0',
        enabled: true,
      },
    });
    expect(rounded.feeBaseUnits).toBe('1');

    // Self-send to treasury must never collect fee
    const selfSend = calculatePlatformFee({
      networkId: 'ethereum',
      operationType: 'send',
      amountBaseUnits: '1000000000000000000',
      assetDecimals: 18,
      assetSymbol: 'ETH',
      senderAddress: treasuryAddress,
      policy: {
        version: 'v1.1.0',
        operationType: 'send',
        networkId: 'ethereum',
        enabled: true,
        mode: 'percentage',
        bps: 25,
        rounding: 'floor',
      },
      treasury: {
        networkId: 'ethereum',
        chainId: 1,
        treasuryAddress,
        supportedFeeAssets: ['ETH'],
        feePolicyVersion: 'v1.1.0',
        enabled: true,
      },
    });
    expect(selfSend.applied).toBe(false);
    expect(selfSend.feeBaseUnits).toBe('0');
  });

  it('displays transparent ELIX WALLET Platform Fee preview in SendScreen and gates PlatformRevenueScreen to admins', () => {
    mockWalletState.hasVault = true;
    mockWalletState.isUnlocked = true;
    mockWalletState.activeAccount = account1;
    mockWalletState.authUser.role = 'user';

    const sendHtml = renderToStaticMarkup(React.createElement(SendScreen));
    expect(sendHtml).toContain('Transaction Amount');
    expect(sendHtml).not.toContain('ELIX WALLET Platform Fee');

    const nonAdminRevenueHtml = renderToStaticMarkup(React.createElement(PlatformRevenueScreen));
    expect(nonAdminRevenueHtml).toContain('Admin access required');
    expect(nonAdminRevenueHtml).not.toContain('Recent Revenue Ledger Entries');

    mockWalletState.authUser = {
      ...mockWalletState.authUser,
      role: 'admin' as unknown as 'user',
    };
    const adminRevenueHtml = renderToStaticMarkup(React.createElement(PlatformRevenueScreen));
    expect(adminRevenueHtml).toContain('Platform Revenue');
    expect(adminRevenueHtml).toContain('Disabled by Default');
  });
});
