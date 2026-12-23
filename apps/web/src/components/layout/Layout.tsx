import React, { useEffect, useState } from 'react';
import { SUPPORTED_NETWORKS } from '@wallet/shared';
import {
  ArrowLeftRight,
  Globe,
  History,
  LayoutDashboard,
  Lock,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  PieChart,
  Settings,
  Shield,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useWallet, type ScreenId } from '../../state/WalletContext';
import { StatusBadge } from '../ui/StatusBadge';
import { PageContainer, PageHeader } from './PagePrimitives';

export { PageContainer, PageHeader };

export interface PrimaryNavItem {
  id: ScreenId;
  label: string;
  icon: React.ReactNode;
  matchScreens?: ScreenId[];
}

export const PRIMARY_NAV_ITEMS: PrimaryNavItem[] = [
  { id: 'home', label: 'Dashboard', icon: <LayoutDashboard size={17} /> },
  {
    id: 'portfolio',
    label: 'Portfolio',
    icon: <PieChart size={17} />,
    matchScreens: ['portfolio', 'asset-details'],
  },
  { id: 'history', label: 'Activity', icon: <History size={17} /> },
  { id: 'networks', label: 'Networks', icon: <Globe size={17} /> },
  {
    id: 'trading',
    label: 'Trades',
    icon: <ArrowLeftRight size={17} />,
    matchScreens: ['trading', 'swap', 'bridge', 'market'],
  },
  { id: 'settings', label: 'Settings', icon: <Settings size={17} /> },
];

function isItemActive(item: PrimaryNavItem, screen: ScreenId): boolean {
  if (item.matchScreens) return item.matchScreens.includes(screen);
  return item.id === screen;
}

export function Sidebar({
  collapsed: controlledCollapsed,
  onToggleCollapse,
}: {
  collapsed?: boolean;
  onToggleCollapse?: () => void;
} = {}) {
  const { screen, setScreen, lockWallet } = useWallet();
  const [internalCollapsed, setInternalCollapsed] = useState(false);
  const collapsed = controlledCollapsed ?? internalCollapsed;
  const setCollapsed = (next: boolean) => {
    if (onToggleCollapse) {
      onToggleCollapse();
    } else {
      setInternalCollapsed(next);
    }
  };

  return (
    <aside
      className={`sidebar ${collapsed ? 'sidebar-collapsed' : ''}`}
      aria-label="Primary Navigation"
    >
      <div className="sidebar-brand" style={{ justifyContent: collapsed ? 'center' : 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div className="brand-mark">
            <Shield size={19} />
          </div>
          {!collapsed && (
            <div>
              <div style={{ fontWeight: 700, fontSize: 16, letterSpacing: '-0.02em' }}>ELIX WALLET</div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Multi-Chain Wallet</div>
            </div>
          )}
        </div>
        {!collapsed && (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            aria-label="Collapse sidebar"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed(true)}
            style={{ padding: 6 }}
          >
            <PanelLeftClose size={16} />
          </button>
        )}
      </div>

      {collapsed && (
        <button
          type="button"
          className="nav-btn"
          aria-label="Expand sidebar"
          aria-expanded={!collapsed}
          title="Expand sidebar"
          onClick={() => setCollapsed(false)}
        >
          <PanelLeftOpen size={17} />
        </button>
      )}

      <nav style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1 }}>
        {PRIMARY_NAV_ITEMS.map((item) => {
          const active = isItemActive(item, screen);
          return (
            <button
              key={item.id}
              type="button"
              className={`nav-btn ${active ? 'active' : ''}`}
              aria-current={active ? 'page' : undefined}
              aria-label={item.label}
              title={collapsed ? item.label : undefined}
              onClick={() => setScreen(item.id)}
            >
              {item.icon}
              {!collapsed && <span>{item.label}</span>}
            </button>
          );
        })}
      </nav>

      <div style={{ paddingTop: 12, borderTop: '1px solid var(--border)' }}>
        <button
          type="button"
          className="nav-btn"
          aria-label="Lock Wallet"
          title={collapsed ? 'Lock Wallet' : undefined}
          onClick={lockWallet}
        >
          <Lock size={17} />
          {!collapsed && <span>Lock Wallet</span>}
        </button>
      </div>
    </aside>
  );
}

export function Header() {
  const {
    activeAccount,
    selectedNetworkId,
    fiatCurrency,
    setFiatCurrency,
    includeTestnets,
    authUser,
    lockWallet,
    setScreen,
  } = useWallet();
  const activeNet = SUPPORTED_NETWORKS[selectedNetworkId];

  return (
    <header className="top-header">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
        <div className="mobile-only-inline" style={{ alignItems: 'center', gap: 8 }}>
          <div className="brand-mark" style={{ width: 30, height: 30, borderRadius: 8 }}>
            <Shield size={16} />
          </div>
          <span style={{ fontWeight: 700, fontSize: 15 }}>ELIX</span>
        </div>

        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setScreen('settings')}
          title="Manage accounts in Settings"
          style={{ borderRadius: 999 }}
        >
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: 999,
              background: 'var(--success)',
              display: 'inline-block',
            }}
          />
          <span>{activeAccount?.label ?? 'No Wallet'}</span>
        </button>

        {activeNet && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setScreen('networks')}
            title="Select active network"
            style={{ borderRadius: 999 }}
          >
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: 999,
                background: activeNet.color,
                display: 'inline-block',
              }}
            />
            <span>{activeNet.shortName}</span>
          </button>
        )}

        {includeTestnets && <StatusBadge tone="warn">Testnets Active</StatusBadge>}
        {authUser?.role === 'admin' && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setScreen('security')}
            style={{ borderRadius: 999, color: 'var(--accent)', borderColor: 'var(--accent-border)' }}
          >
            <ShieldAlert size={13} />
            <span>Admin Security</span>
          </button>
        )}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div
          role="group"
          aria-label="Display currency"
          style={{
            display: 'inline-flex',
            padding: 2,
            borderRadius: 8,
            background: 'var(--bg-elevated)',
            border: '1px solid var(--border)',
          }}
        >
          {(['USD', 'INR'] as const).map((cur) => (
            <button
              key={cur}
              type="button"
              onClick={() => setFiatCurrency(cur)}
              style={{
                border: 'none',
                borderRadius: 6,
                padding: '5px 10px',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
                fontFamily: 'inherit',
                background: fiatCurrency === cur ? 'var(--bg-card)' : 'transparent',
                color: fiatCurrency === cur ? 'var(--text-primary)' : 'var(--text-muted)',
                boxShadow: fiatCurrency === cur ? 'var(--shadow-sm)' : 'none',
              }}
            >
              {cur}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="btn btn-sm mobile-only-inline"
          onClick={lockWallet}
          aria-label="Lock Wallet"
        >
          <Lock size={14} />
        </button>
      </div>
    </header>
  );
}

export function MobileNavigation() {
  const { screen, setScreen, lockWallet, authUser, registerModalDismiss } = useWallet();
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    if (!drawerOpen || !registerModalDismiss) return;
    return registerModalDismiss('mobile-nav-drawer', () => setDrawerOpen(false));
  }, [drawerOpen, registerModalDismiss]);

  useEffect(() => {
    if (typeof document === 'undefined' || !drawerOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [drawerOpen]);

  const primaryTabs: PrimaryNavItem[] = [
    { id: 'home', label: 'Dashboard', icon: <LayoutDashboard size={18} /> },
    {
      id: 'portfolio',
      label: 'Portfolio',
      icon: <PieChart size={18} />,
      matchScreens: ['portfolio', 'asset-details'],
    },
    { id: 'history', label: 'Activity', icon: <History size={18} /> },
    {
      id: 'trading',
      label: 'Trades',
      icon: <ArrowLeftRight size={18} />,
      matchScreens: ['trading', 'swap', 'bridge', 'buy', 'sell', 'market'],
    },
  ];

  const isPrimary = primaryTabs.some((t) => isItemActive(t, screen));

  const navigate = (id: ScreenId) => {
    setScreen(id);
    setDrawerOpen(false);
  };

  return (
    <>
      <nav className="mobile-bottom-nav" aria-label="Mobile Navigation">
        {primaryTabs.map((tab) => {
          const active = isItemActive(tab, screen);
          return (
            <button
              key={tab.id}
              type="button"
              className={`mobile-nav-item ${active ? 'active' : ''}`}
              aria-current={active ? 'page' : undefined}
              onClick={() => navigate(tab.id)}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          );
        })}
        <button
          type="button"
          className={`mobile-nav-item ${!isPrimary || drawerOpen ? 'active' : ''}`}
          aria-expanded={drawerOpen}
          onClick={() => setDrawerOpen((v) => !v)}
        >
          <Menu size={18} />
          <span>More</span>
        </button>
      </nav>

      {drawerOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="More Navigation"
          onClick={() => setDrawerOpen(false)}
          style={{ alignItems: 'flex-end', padding: 0 }}
        >
          <div
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: '100%',
              borderBottomLeftRadius: 0,
              borderBottomRightRadius: 0,
              paddingBottom: 24,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 14,
              }}
            >
              <strong style={{ fontSize: 16 }}>Navigation</strong>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                aria-label="Close navigation menu"
                onClick={() => setDrawerOpen(false)}
              >
                <X size={18} />
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {PRIMARY_NAV_ITEMS.map((item) => {
                const active = isItemActive(item, screen);
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`nav-btn ${active ? 'active' : ''}`}
                    onClick={() => navigate(item.id)}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                  </button>
                );
              })}

              {authUser?.role === 'admin' && (
                <button
                  type="button"
                  className={`nav-btn ${screen === 'security' ? 'active' : ''}`}
                  onClick={() => navigate('security')}
                >
                  <ShieldAlert size={17} />
                  <span>Admin · Security Centre</span>
                </button>
              )}

              <button
                type="button"
                className="nav-btn"
                onClick={() => {
                  setDrawerOpen(false);
                  lockWallet();
                }}
              >
                <Lock size={17} />
                <span>Lock Wallet</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export function AppLayout({ children }: { children: React.ReactNode }) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  return (
    <div className={`app-shell ${sidebarCollapsed ? 'app-shell-sidebar-collapsed' : ''}`}>
      <Sidebar
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
      />
      <div className="app-main-column">
        <Header />
        <PageContainer>
          {children}
          <footer
            style={{
              marginTop: 36,
              paddingTop: 16,
              borderTop: '1px solid var(--border)',
              fontSize: 12,
              color: 'var(--text-muted)',
              display: 'flex',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 8,
            }}
          >
            <span>ELIX WALLET — Non-Custodial Multi-Chain Wallet</span>
            <span>Keys remain encrypted on your device</span>
          </footer>
        </PageContainer>
      </div>
      <MobileNavigation />
    </div>
  );
}
