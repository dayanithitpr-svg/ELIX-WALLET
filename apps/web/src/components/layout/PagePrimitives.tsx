import React from 'react';
import { ArrowLeft } from 'lucide-react';

export function PageContainer({ children }: { children: React.ReactNode }) {
  return <div className="main-content">{children}</div>;
}

export function PageHeader({
  title,
  subtitle,
  onBack,
  backLabel = 'Back',
  action,
}: {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  backLabel?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="page-header">
      <div style={{ minWidth: 0 }}>
        {onBack && (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            aria-label={backLabel === 'Back' ? 'Go back to previous page' : backLabel}
            onClick={onBack}
            style={{ paddingLeft: 4, marginBottom: 6 }}
          >
            <ArrowLeft size={16} aria-hidden="true" /> <span>{backLabel}</span>
          </button>
        )}
        <h1 className="page-title">{title}</h1>
        {subtitle && <p className="page-subtitle">{subtitle}</p>}
      </div>
      {action && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>{action}</div>}
    </div>
  );
}
