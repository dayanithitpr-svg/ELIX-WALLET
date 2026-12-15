import React from 'react';
import {
  LayoutDashboard,
  PieChart,
  TrendingUp,
  ArrowLeftRight,
  GitBranch,
  CreditCard,
  ArrowUpRight,
  ArrowDownLeft,
  History,
  Globe,
  Settings,
  Shield,
  Lock,
  Activity,
} from 'lucide-react';
import { WalletProvider, useWallet, type ScreenId } from './state/WalletContext';
import {
  CreateWalletScreen,
  ImportWalletScreen,
  LoginScreen,
  OnboardingScreen,
  RegisterScreen,
  SplashScreen,
  VerifyPhraseScreen,
} from './screens/AuthOnboardingScreens';
import {
  AssetDetailsScreen,
  HomeDashboardScreen,
  PortfolioScreen,
} from './screens/HomePortfolioScreens';
import {
  BridgeScreen,
  BuyCryptoScreen,
  MarketScreen,
  SellCryptoScreen,
  SwapScreen,
  TradingScreen,
} from './screens/MarketTradeScreens';
import {
  NetworkManagementScreen,
  ReceiveScreen,
  SecurityCenterScreen,
  SendScreen,
  SettingsScreen,
  TransactionHistoryScreen,
} from './screens/TransferAdminScreens';

const AUTH_SCREENS = new Set<ScreenId>([
  'splash',
  'onboarding',
  'login',
  'register',
  'create-wallet',
  'import-wallet',
  'verify-phrase',
]);

const NAV_ITEMS: Array<{ id: ScreenId; label: string; icon: React.ReactNode }> = [
  { id: 'home', label: 'Home Dashboard', icon: <LayoutDashboard size={17} /> },
  { id: 'portfolio', label: 'Portfolio', icon: <PieChart size={17} /> },
  { id: 'market', label: 'Market', icon: <TrendingUp size={17} /> },
  { id: 'trading', label: 'Trading Hub', icon: <Activity size={17} /> },
  { id: 'swap', label: 'Swap', icon: <ArrowLeftRight size={17} /> },
  { id: 'bridge', label: 'Bridge', icon: <GitBranch size={17} /> },
  { id: 'buy', label: 'Buy Crypto', icon: <CreditCard size={17} /> },
  { id: 'sell', label: 'Sell Crypto', icon: <CreditCard size={17} /> },
  { id: 'send', label: 'Send', icon: <ArrowUpRight size={17} /> },
  { id: 'receive', label: 'Receive', icon: <ArrowDownLeft size={17} /> },
  { id: 'history', label: 'Tx History', icon: <History size={17} /> },
  { id: 'networks', label: 'Networks', icon: <Globe size={17} /> },
  { id: 'security', label: 'Security Center', icon: <Shield size={17} /> },
  { id: 'settings', label: 'Settings', icon: <Settings size={17} /> },
];

function RouterView() {
  const { screen, setScreen, isUnlocked, lockWallet, activeAccount } = useWallet();

  if (AUTH_SCREENS.has(screen) || !isUnlocked) {
    switch (screen) {
      case 'splash':
        return <SplashScreen />;
      case 'onboarding':
        return <OnboardingScreen />;
      case 'register':
        return <RegisterScreen />;
      case 'create-wallet':
        return <CreateWalletScreen />;
      case 'import-wallet':
        return <ImportWalletScreen />;
      case 'verify-phrase':
        return <VerifyPhraseScreen />;
      case 'login':
      default:
        return <LoginScreen />;
    }
  }

  const renderMainScreen = () => {
    switch (screen) {
      case 'home':
        return <HomeDashboardScreen />;
      case 'portfolio':
        return <PortfolioScreen />;
      case 'asset-details':
        return <AssetDetailsScreen />;
      case 'market':
        return <MarketScreen />;
      case 'trading':
        return <TradingScreen />;
      case 'swap':
        return <SwapScreen />;
      case 'bridge':
        return <BridgeScreen />;
      case 'buy':
        return <BuyCryptoScreen />;
      case 'sell':
        return <SellCryptoScreen />;
      case 'send':
        return <SendScreen />;
      case 'receive':
        return <ReceiveScreen />;
      case 'history':
        return <TransactionHistoryScreen />;
      case 'networks':
        return <NetworkManagementScreen />;
      case 'security':
        return <SecurityCenterScreen />;
      case 'settings':
        return <SettingsScreen />;
      default:
        return <HomeDashboardScreen />;
    }
  };

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div style={{ padding: '6px 10px 14px', borderBottom: '1px solid var(--border)', marginBottom: 8 }}>
          <div style={{ fontWeight: 700, fontSize: 18, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Shield size={20} color="var(--accent)" /> ELIX WALLET
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
            ELIX · Multi-Chain Crypto Wallet
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>
            {activeAccount?.label}
          </div>
        </div>

        {NAV_ITEMS.map((item) => (
          <button
            key={item.id}
            className={`nav-btn ${screen === item.id ? 'active' : ''}`}
            onClick={() => setScreen(item.id)}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}

        <div style={{ marginTop: 'auto', paddingTop: 12, borderTop: '1px solid var(--border)' }}>
          <button className="nav-btn" onClick={lockWallet}>
            <Lock size={17} />
            <span>Lock Vault</span>
          </button>
        </div>
      </aside>

      <main className="main-content">
        {renderMainScreen()}
        <footer
          style={{
            marginTop: 32,
            paddingTop: 14,
            borderTop: '1px solid var(--border)',
            fontSize: 12,
            color: 'var(--text-muted)',
            display: 'flex',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <span>ELIX WALLET — Multi-Chain Crypto Wallet</span>
          <span>One Wallet. Multiple Chains. Complete Control.</span>
        </footer>
      </main>
    </div>
  );
}

export default function App() {
  return (
    <WalletProvider>
      <RouterView />
    </WalletProvider>
  );
}
