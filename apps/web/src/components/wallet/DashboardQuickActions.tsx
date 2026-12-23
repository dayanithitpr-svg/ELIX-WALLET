import React from 'react';
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Banknote,
  CreditCard,
} from 'lucide-react';
import type { ScreenId } from '../../state/WalletContext';

export interface QuickActionItem {
  id: ScreenId;
  label: string;
  subtitle?: string;
  icon: React.ReactNode;
}

export function DashboardQuickActions({
  onSelectScreen,
  buySupported = true,
  swapEnabled,
}: {
  onSelectScreen: (screen: ScreenId) => void;
  buySupported?: boolean;
  swapEnabled?: boolean;
}) {
  const actions: QuickActionItem[] = [
    {
      id: 'send',
      label: 'Send',
      icon: <ArrowUpRight size={18} />,
    },
    {
      id: 'receive',
      label: 'Receive',
      icon: <ArrowDownLeft size={18} />,
    },
    {
      id: 'swap',
      label: 'Swap',
      subtitle: swapEnabled === false ? 'Unavailable' : undefined,
      icon: <ArrowLeftRight size={18} />,
    },
    {
      id: 'buy',
      label: 'Buy Crypto',
      subtitle: buySupported ? undefined : 'Unavailable',
      icon: <CreditCard size={18} />,
    },
    {
      id: 'sell',
      label: 'Sell Crypto',
      subtitle: buySupported ? undefined : 'Unavailable',
      icon: <Banknote size={18} />,
    },
  ];

  return (
    <section aria-label="Wallet Quick Actions">
      <div className="quick-actions-grid">
        {actions.map((action) => (
          <button
            key={action.id}
            type="button"
            className="quick-action-tile"
            onClick={() => onSelectScreen(action.id)}
          >
            <span className="quick-action-icon" aria-hidden="true">
              {action.icon}
            </span>
            <span>{action.label}</span>
            {action.subtitle && (
              <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--text-muted)' }}>
                {action.subtitle}
              </span>
            )}
          </button>
        ))}
      </div>
    </section>
  );
}
