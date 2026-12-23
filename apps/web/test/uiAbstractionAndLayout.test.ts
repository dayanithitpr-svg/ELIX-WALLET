import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  formatNetworkStatus,
  formatTxStatus,
  formatUserError,
  truncateAddress,
} from '../src/utils/presentation';

const mockState = {
  screen: 'home' as const,
  previousScreen: null,
  setScreen: vi.fn(),
  goBack: vi.fn(),
  selectedCoinId: 'bitcoin',
  setSelectedCoinId: vi.fn(),
  selectedNetworkId: 'ethereum' as const,
  setSelectedNetworkId: vi.fn(),
  theme: 'light' as const,
  toggleTheme: vi.fn(),
  fiatCurrency: 'USD' as const,
  setFiatCurrency: vi.fn(),
  includeTestnets: false,
  setIncludeTestnets: vi.fn(),
  hasVault: false,
  isUnlocked: false,
  pendingMnemonic: null,
  setPendingMnemonic: vi.fn(),
  activeMnemonic: null,
  accounts: [],
  activeAccountIndex: 0,
  setActiveAccountIndex: vi.fn(),
  activeAccount: null,
  autoLockMinutes: 5,
  setAutoLockMinutes: vi.fn(),
  watchlist: ['bitcoin'],
  toggleWatchlist: vi.fn(),
  authUser: null,
  authLoading: false,
  loginAccount: vi.fn(),
  registerAccount: vi.fn(),
  logoutAccount: vi.fn(),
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
    History: Icon,
    LayoutDashboard: Icon,
    Lock: Icon,
    Menu: Icon,
    PanelLeftClose: Icon,
    PanelLeftOpen: Icon,
    PieChart: Icon,
    RefreshCw: Icon,
    Search: Icon,
    Settings: Icon,
    Shield: Icon,
    ShieldAlert: Icon,
    ShieldCheck: Icon,
    X: Icon,
  };
});

vi.mock('../src/state/WalletContext', () => ({
  useWallet: () => mockState,
}));

import { AppLayout } from '../src/components/layout/Layout';
import { HomeDashboardScreen } from '../src/screens/HomePortfolioScreens';
import { NetworkManagementScreen } from '../src/screens/TransferAdminScreens';

describe('UI abstraction utilities and redesigned screen states', () => {
  it('maps technical RPC/HTTP errors into safe user-facing messages without leaking URLs or .env hints', () => {
    const rpcLeak = formatUserError(
      new Error('HTTP request failed: https://eth-mainnet.g.alchemy.com/v2/secretKey99')
    );
    expect(rpcLeak).toBe('Network temporarily unavailable. Please try again shortly.');
    expect(rpcLeak).not.toContain('alchemy');
    expect(rpcLeak).not.toContain('secretKey99');

    expect(formatUserError(new Error('Request timed out after 15000ms'))).toBe(
      'Unable to load data. Please try again.'
    );
    expect(formatUserError(new Error('Request failed (500)'))).toBe(
      'Network temporarily unavailable. Please try again shortly.'
    );
    expect(formatUserError(new Error('ETHERSCAN_V2_API_KEY is not configured in .env'))).toBe(
      'This service is not currently enabled.'
    );
    expect(formatUserError(new Error('Insufficient funds for gas'))).toBe(
      'Insufficient balance for this transaction.'
    );
  });

  it('maps network and transaction statuses to clear human-readable labels', () => {
    expect(formatNetworkStatus('CONNECTED').label).toBe('Connected');
    expect(formatNetworkStatus('CHECKING').label).toBe('Checking');
    expect(formatNetworkStatus('DEGRADED').label).toBe('Degraded');
    expect(formatNetworkStatus('NOT CONFIGURED').label).toBe('Unavailable');
    expect(formatNetworkStatus('NOT CONFIGURED', { isTechnicalContext: true }).label).toBe(
      'Not configured'
    );

    expect(formatTxStatus('pending').label).toBe('Transaction processing');
    expect(formatTxStatus('confirming').label).toBe('Transaction processing');
    expect(formatTxStatus('confirmed').label).toBe('Confirmed');
    expect(formatTxStatus('failed').label).toBe('Failed');

    expect(truncateAddress('0x9858EfFD232B4033E47d90003D41EC34EcaEda94')).toBe('0x9858...da94');
  });

  it('renders clean onboarding empty state on HomeDashboardScreen when no wallet is initialized', () => {
    const html = renderToStaticMarkup(React.createElement(HomeDashboardScreen));
    expect(html).toContain('No wallet initialized');
    expect(html).toContain('Create Wallet');
    expect(html).toContain('Import Wallet');
    expect(html).not.toContain('Loading...');
    expect(html).not.toContain('.env');
  });

  it('renders all 8 mainnets and 3 testnets on NetworkManagementScreen without exposing RPC URLs or .env secrets', () => {
    const html = renderToStaticMarkup(React.createElement(NetworkManagementScreen));
    for (const name of [
      'Ethereum Mainnet',
      'BNB Smart Chain',
      'Polygon PoS',
      'Arbitrum One',
      'Optimism',
      'Avalanche C-Chain',
      'Bitcoin Mainnet',
      'Solana Mainnet',
      'Ethereum Sepolia',
      'Bitcoin Testnet',
      'Solana Devnet',
    ]) {
      expect(html).toContain(name);
    }
    expect(html).not.toContain('alchemy.com');
    expect(html).not.toContain('helius-rpc.com');
    expect(html).not.toContain('blockstream.info');
    expect(html).toContain('Show Developer Diagnostics');
  });

  it('configures fixed viewport sidebar and independent main content scroll container across desktop & mobile CSS', () => {
    const layoutHtml = renderToStaticMarkup(
      React.createElement(AppLayout, null, React.createElement('div', null, 'Scrollable Route Content'))
    );
    expect(layoutHtml).toContain('class="app-shell ');
    expect(layoutHtml).toContain('class="sidebar ');
    expect(layoutHtml).toContain('class="app-main-column"');
    expect(layoutHtml).toContain('Scrollable Route Content');

    const css = fs.readFileSync(path.resolve(__dirname, '../src/styles/theme.css'), 'utf8');
    expect(css).toContain('overflow-x: clip;');
    expect(css).toMatch(/\.sidebar\s*\{[^}]*position:\s*fixed;[^}]*height:\s*100dvh;[^}]*overflow-y:\s*auto;/s);
    expect(css).toMatch(/\.app-main-column\s*\{[^}]*margin-left:\s*248px;[^}]*height:\s*100dvh;[^}]*overflow-y:\s*auto;/s);
    expect(css).toContain('.app-shell-sidebar-collapsed .app-main-column');
    expect(css).toMatch(/@media\s*\(max-width:\s*768px\)[\s\S]*margin-left:\s*0;/);
  });
});
