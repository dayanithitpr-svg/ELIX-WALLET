import React from 'react';
import type { NetworkConfig, NetworkId } from '@wallet/shared';
import { CheckCircle2, Globe } from 'lucide-react';
import { formatNetworkStatus, formatTimeShort } from '../../utils/presentation';
import { StatusBadge } from '../ui/StatusBadge';

function ChainEmblem({ network }: { network: NetworkConfig }) {
  const shortTag =
    network.id === 'ethereum' || network.id === 'sepolia'
      ? 'ETH'
      : network.id === 'bsc'
        ? 'BNB'
        : network.id === 'polygon'
          ? 'POL'
          : network.id === 'arbitrum'
            ? 'ARB'
            : network.id === 'optimism'
              ? 'OP'
              : network.id === 'avalanche'
                ? 'AVAX'
                : network.family === 'bitcoin'
                  ? 'BTC'
                  : 'SOL';

  return (
    <div
      aria-hidden="true"
      style={{
        width: 40,
        height: 40,
        borderRadius: 12,
        background: 'var(--bg-elevated)',
        border: `1px solid ${network.color}44`,
        color: network.color,
        display: 'grid',
        placeItems: 'center',
        fontWeight: 700,
        fontSize: 11,
        letterSpacing: '0.02em',
        flexShrink: 0,
      }}
    >
      {shortTag}
    </div>
  );
}

export function NetworkCard({
  network,
  selected,
  healthStatus,
  responseTimeMs,
  lastSuccessfulCheck,
  diagnosticsError,
  showDiagnostics = false,
  onSelect,
}: {
  network: NetworkConfig;
  selected: boolean;
  healthStatus: string;
  responseTimeMs?: number | null;
  lastSuccessfulCheck?: string | null;
  diagnosticsError?: string;
  showDiagnostics?: boolean;
  onSelect: (id: NetworkId) => void;
}) {
  const mapped = formatNetworkStatus(healthStatus, { isTechnicalContext: showDiagnostics });
  const shortDescription =
    network.family === 'evm'
      ? `${network.isTestnet ? 'EVM Testnet' : 'EVM Network'}${network.chainId ? ` · Chain ID ${network.chainId}` : ''}`
      : network.family === 'bitcoin'
        ? network.isTestnet
          ? 'Bitcoin Testnet UTXO network'
          : 'Bitcoin UTXO settlement network'
        : network.isTestnet
          ? 'Solana Devnet test environment'
          : 'Solana high-throughput network';

  return (
    <button
      type="button"
      className={`network-card ${selected ? 'network-card-selected' : ''}`}
      aria-pressed={selected}
      onClick={() => onSelect(network.id)}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: 10,
          width: '100%',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
          <ChainEmblem network={network} />
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 15, color: 'var(--text-primary)' }}>{network.name}</strong>
              {selected && (
                <StatusBadge tone="ok">
                  <CheckCircle2 size={12} /> Active
                </StatusBadge>
              )}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
              {shortDescription}
            </div>
          </div>
        </div>

        <StatusBadge tone={mapped.tone}>{mapped.label}</StatusBadge>
      </div>

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
          width: '100%',
          paddingTop: 10,
          borderTop: '1px solid var(--border)',
          fontSize: 12,
          color: 'var(--text-muted)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <StatusBadge tone={network.isTestnet ? 'warn' : 'neutral'}>
            {network.isTestnet ? 'Testnet' : 'Mainnet'}
          </StatusBadge>
          <StatusBadge tone="neutral">{network.nativeSymbol}</StatusBadge>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          {responseTimeMs !== null && responseTimeMs !== undefined && (
            <span>{responseTimeMs} ms</span>
          )}
          <span>Last OK: {formatTimeShort(lastSuccessfulCheck)}</span>
        </div>
      </div>

      {healthStatus !== 'CONNECTED' && !showDiagnostics && (
        <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
          {healthStatus === 'CHECKING'
            ? 'Checking network connection...'
            : 'Network temporarily unavailable.'}
        </div>
      )}

      {showDiagnostics && (
        <div
          className="card-subtle"
          style={{ width: '100%', fontSize: 12, color: 'var(--text-secondary)' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Globe size={13} />
            <span>
              Family: {network.family.toUpperCase()} {network.chainId ? `· Chain ID ${network.chainId}` : ''}
            </span>
          </div>
          <div style={{ marginTop: 4 }}>
            Derivation: <span className="mono">{network.derivationPathTemplate}</span>
          </div>
          {diagnosticsError && (
            <div style={{ color: 'var(--warning)', marginTop: 4 }}>{diagnosticsError}</div>
          )}
        </div>
      )}
    </button>
  );
}
