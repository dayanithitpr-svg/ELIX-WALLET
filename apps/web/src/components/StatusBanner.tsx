import React from 'react';
import type { ProviderAvailabilityStatus } from '@wallet/shared';
import { formatTimeShort, formatUserError } from '../utils/presentation';

export function StatusBanner({
  status,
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
      ? 'Service Unavailable'
      : status === 'data_unavailable'
        ? 'Unavailable'
        : status === 'rate_limited'
          ? 'Busy'
          : status === 'error'
            ? 'Unavailable'
            : 'Live Data';

  const badgeClass =
    status === 'ok'
      ? 'badge-ok'
      : status === 'api_not_configured' || status === 'rate_limited'
        ? 'badge-warn'
        : 'badge-danger';

  const safeMessage = message ? formatUserError(message) : undefined;

  return (
    <div
      className="card-subtle"
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        marginBottom: 16,
        fontSize: 13,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span className={`badge ${badgeClass}`}>{label}</span>
        {safeMessage && <span style={{ color: 'var(--text-secondary)' }}>{safeMessage}</span>}
      </div>
      {lastUpdated && (
        <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>
          Updated {formatTimeShort(lastUpdated)}
        </span>
      )}
    </div>
  );
}
