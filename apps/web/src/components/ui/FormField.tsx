import React from 'react';
import { getNetworkEnvironmentLabel, SUPPORTED_NETWORKS, type NetworkId } from '@wallet/shared';

export function FormField({
  label,
  hint,
  error,
  htmlFor,
  children,
}: {
  label: string;
  hint?: string;
  error?: string | null;
  htmlFor?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="field-group">
      <label className="field-label" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {error && (
        <div style={{ fontSize: 12, color: 'var(--danger)', fontWeight: 500 }}>{error}</div>
      )}
      {!error && hint && <div className="field-hint">{hint}</div>}
    </div>
  );
}

export function NetworkSelector({
  value,
  onChange,
  networks,
  label = 'Network',
  id,
}: {
  value: NetworkId;
  onChange: (networkId: NetworkId) => void;
  networks: NetworkId[];
  label?: string;
  id?: string;
}) {
  return (
    <FormField label={label} htmlFor={id}>
      <select
        id={id}
        className="select"
        value={value}
        onChange={(e) => onChange(e.target.value as NetworkId)}
      >
        {networks.map((netId) => {
          const net = SUPPORTED_NETWORKS[netId];
          const envLabel = getNetworkEnvironmentLabel(netId);
          return (
            <option key={netId} value={netId}>
              {net.name} ({net.nativeSymbol}){envLabel !== 'Mainnet' ? ` · ${envLabel}` : ''}
            </option>
          );
        })}
      </select>
    </FormField>
  );
}
