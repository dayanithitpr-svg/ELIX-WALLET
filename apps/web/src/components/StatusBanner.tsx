import React from 'react';
import type { ProviderAvailabilityStatus } from '@wallet/shared';

export function StatusBanner({
  status,
  provider,
  lastUpdated,
  message,
}: {
  status: ProviderAvailabilityStatus | string;
  provider?: string;
  lastUpdated?: string | null;
  message?: string;
}) {
  const label =
    status === 'api_not_configured'
      ? 'API Not Configured'
      : status === 'data_unavailable'
        ? 'Data Unavailable'
        : status === 'rate_limited'
          ? 'Rate Limited'
          : status === 'error'
            ? 'Error'
            : 'Live Data';

  const badgeClass =
    status === 'ok' ? 'badge-ok' : status === 'api_not_configured' ? 'badge-warn' : 'badge-danger';

  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 10,
        padding: '10px 14px',
        borderRadius: 10,
        border: '1px solid var(--border)',
        background: 'var(--bg-elevated)',
        marginBottom: 14,
        fontSize: 13,
      }}
    >
      <span className={`badge ${badgeClass}`}>{label}</span>
      {provider && <span style={{ color: 'var(--text-secondary)' }}>Provider: {provider}</span>}
      {lastUpdated && (
        <span style={{ color: 'var(--text-muted)' }}>
          Updated: {new Date(lastUpdated).toLocaleTimeString()}
        </span>
      )}
      {message && <span style={{ color: 'var(--text-primary)' }}>{message}</span>}
    </div>
  );
}
