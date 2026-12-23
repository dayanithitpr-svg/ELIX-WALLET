import { Suspense, lazy } from 'react';
import { WalletProvider, useWallet, type ScreenId } from './state/WalletContext';
import { AppLayout } from './components/layout/Layout';
import { LoadingState } from './components/ui/States';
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

const BridgeScreen = lazy(() =>
  import('./screens/MarketTradeScreens').then((m) => ({ default: m.BridgeScreen }))
);
const BuyCryptoScreen = lazy(() =>
  import('./screens/MarketTradeScreens').then((m) => ({ default: m.BuyCryptoScreen }))
);
const MarketScreen = lazy(() =>
  import('./screens/MarketTradeScreens').then((m) => ({ default: m.MarketScreen }))
);
const SellCryptoScreen = lazy(() =>
  import('./screens/MarketTradeScreens').then((m) => ({ default: m.SellCryptoScreen }))
);
const SwapScreen = lazy(() =>
  import('./screens/MarketTradeScreens').then((m) => ({ default: m.SwapScreen }))
);
const TradingScreen = lazy(() =>
  import('./screens/MarketTradeScreens').then((m) => ({ default: m.TradingScreen }))
);
const NetworkManagementScreen = lazy(() =>
  import('./screens/TransferAdminScreens').then((m) => ({ default: m.NetworkManagementScreen }))
);
const PlatformRevenueScreen = lazy(() =>
  import('./screens/TransferAdminScreens').then((m) => ({ default: m.PlatformRevenueScreen }))
);
const ReceiveScreen = lazy(() =>
  import('./screens/TransferAdminScreens').then((m) => ({ default: m.ReceiveScreen }))
);
const SecurityCenterScreen = lazy(() =>
  import('./screens/TransferAdminScreens').then((m) => ({ default: m.SecurityCenterScreen }))
);
const SendScreen = lazy(() =>
  import('./screens/TransferAdminScreens').then((m) => ({ default: m.SendScreen }))
);
const SettingsScreen = lazy(() =>
  import('./screens/TransferAdminScreens').then((m) => ({ default: m.SettingsScreen }))
);
const AccountsScreen = lazy(() =>
  import('./screens/AccountsScreen').then((m) => ({ default: m.AccountsScreen }))
);
const TransactionHistoryScreen = lazy(() =>
  import('./screens/TransferAdminScreens').then((m) => ({ default: m.TransactionHistoryScreen }))
);

const AUTH_SCREENS = new Set<ScreenId>([
  'splash',
  'onboarding',
  'login',
  'register',
  'create-wallet',
  'import-wallet',
  'verify-phrase',
]);

function RouterView() {
  const { screen, isUnlocked } = useWallet();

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
      case 'revenue':
        return <PlatformRevenueScreen />;
      case 'settings':
        return <SettingsScreen />;
      case 'accounts':
        return <AccountsScreen />;
      default:
        return <HomeDashboardScreen />;
    }
  };

  return (
    <AppLayout>
      <Suspense
        fallback={
          <div className="card">
            <LoadingState title="Loading screen..." rows={3} />
          </div>
        }
      >
        {renderMainScreen()}
      </Suspense>
    </AppLayout>
  );
}

export default function App() {
  return (
    <WalletProvider>
      <RouterView />
    </WalletProvider>
  );
}
