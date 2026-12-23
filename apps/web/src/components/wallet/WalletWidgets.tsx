import React, { useState } from 'react';
import {
  getTrustedExplorerTxUrl,
  MAINNET_NETWORK_IDS,
  SUPPORTED_NETWORKS,
  TESTNET_NETWORK_IDS,
  WELL_KNOWN_TOKENS,
  type CustomTokenConfig,
  type NetworkBalanceResult,
  type NetworkId,
  type NormalizedTransaction,
  type PortfolioAssetItem,
} from '@wallet/shared';
import { ArrowDownLeft, ArrowUpRight, Copy, ExternalLink } from 'lucide-react';
import {
  formatDateTimeShort,
  formatFiat,
  formatTimeShort,
  formatTokenPrice,
  formatTxStatus,
  truncateAddress,
} from '../../utils/presentation';
import { StatusBadge } from '../ui/StatusBadge';

export function NetworkBadgeIcon({
  networkId,
  size = 28,
}: {
  networkId: NetworkId;
  size?: number;
}) {
  const net = SUPPORTED_NETWORKS[networkId];
  return (
    <span
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.32),
        background: 'var(--bg-card)',
        border: `1px solid ${(net?.color ?? '#10B981')}55`,
        color: net?.color ?? 'var(--accent)',
        display: 'inline-grid',
        placeItems: 'center',
        fontWeight: 700,
        fontSize: Math.max(9, Math.round(size * 0.34)),
        flexShrink: 0,
      }}
    >
      {(net?.nativeSymbol ?? networkId).slice(0, 4)}
    </span>
  );
}

export function NetworkDropdown({
  value,
  onChange,
  networks = [...MAINNET_NETWORK_IDS, ...TESTNET_NETWORK_IDS],
  label = 'Active Network',
}: {
  value: NetworkId;
  onChange: (networkId: NetworkId) => void;
  networks?: NetworkId[];
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const current = SUPPORTED_NETWORKS[value] ?? SUPPORTED_NETWORKS.ethereum;

  return (
    <div style={{ position: 'relative', minWidth: 220 }}>
      <button
        type="button"
        className="btn"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        style={{
          width: '100%',
          justifyContent: 'space-between',
          gap: 10,
          padding: '8px 12px',
          background: 'var(--bg-elevated)',
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <NetworkBadgeIcon networkId={current.id} size={24} />
          <span
            style={{
              fontWeight: 600,
              fontSize: 13,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {current.name}
          </span>
          {current.isTestnet && (
            <span className="badge badge-warn" style={{ fontSize: 10, padding: '1px 6px' }}>
              Testnet
            </span>
          )}
        </span>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M4 6l4 4 4-4"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>

      {open && (
        <div
          role="listbox"
          aria-label="Supported Networks"
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            left: 0,
            right: 0,
            minWidth: 250,
            maxHeight: 320,
            overflowY: 'auto',
            zIndex: 40,
            background: 'var(--bg-card)',
            border: '1px solid var(--border)',
            borderRadius: 12,
            padding: 6,
            boxShadow: '0 12px 32px rgba(0, 0, 0, 0.16)',
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
          }}
        >
          {networks.map((netId) => {
            const item = SUPPORTED_NETWORKS[netId];
            if (!item) return null;
            const active = netId === value;
            return (
              <button
                key={netId}
                type="button"
                role="option"
                aria-selected={active}
                className={`btn btn-sm ${active ? 'btn-primary' : 'btn-ghost'}`}
                style={{
                  width: '100%',
                  justifyContent: 'space-between',
                  padding: '8px 10px',
                }}
                onClick={() => {
                  onChange(netId);
                  setOpen(false);
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <NetworkBadgeIcon networkId={netId} size={22} />
                  <span style={{ fontSize: 13 }}>{item.name}</span>
                </span>
                <span className="mono" style={{ fontSize: 11, opacity: 0.85 }}>
                  {item.nativeSymbol}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export interface NetworkOrganizedTokenItem {
  networkId: NetworkId;
  symbol: string;
  name: string;
  contractAddress: string;
  decimals: number;
  formattedBalance: string | null;
}

export interface NetworkOrganizedGroup {
  networkId: NetworkId;
  nativeAsset: {
    networkId: NetworkId;
    symbol: string;
    name: string;
    formattedBalance: string | null;
    isNative: true;
  };
  tokens: NetworkOrganizedTokenItem[];
}

/**
 * Organizes a network's native asset and strictly its own tokens underneath without cross-network leakage.
 */
export function buildNetworkAssetsGroup(
  networkId: NetworkId,
  balanceResult: NetworkBalanceResult | null | undefined,
  customTokens: CustomTokenConfig[] = [],
  hiddenTokenKeys: string[] = []
): NetworkOrganizedGroup {
  const net = SUPPORTED_NETWORKS[networkId];
  const hiddenSet = new Set(hiddenTokenKeys.map((k) => k.toLowerCase()));
  const normalizeAddr = (addr: string) =>
    net.family === 'evm' ? addr.toLowerCase() : addr;

  const byAddress = new Map<string, NetworkOrganizedTokenItem>();

  if (balanceResult && balanceResult.networkId === networkId && balanceResult.status === 'ok') {
    for (const tok of balanceResult.tokens ?? []) {
      if (!tok.contractAddress) continue;
      const key = `${networkId}:${normalizeAddr(tok.contractAddress)}`.toLowerCase();
      if (hiddenSet.has(key)) continue;
      byAddress.set(normalizeAddr(tok.contractAddress), {
        networkId,
        symbol: tok.symbol,
        name: tok.name,
        contractAddress: tok.contractAddress,
        decimals: tok.decimals,
        formattedBalance: tok.formattedBalance,
      });
    }
  }

  for (const wk of WELL_KNOWN_TOKENS) {
    if (wk.networkId !== networkId) continue;
    const norm = normalizeAddr(wk.address);
    const key = `${networkId}:${norm}`.toLowerCase();
    if (hiddenSet.has(key)) continue;
    if (!byAddress.has(norm)) {
      byAddress.set(norm, {
        networkId,
        symbol: wk.symbol,
        name: wk.name,
        contractAddress: wk.address,
        decimals: wk.decimals,
        formattedBalance:
          balanceResult && balanceResult.networkId === networkId && balanceResult.status === 'ok'
            ? '0'
            : null,
      });
    }
  }

  for (const ct of customTokens) {
    if (ct.networkId !== networkId) continue;
    const norm = normalizeAddr(ct.contractAddress);
    const key = `${networkId}:${norm}`.toLowerCase();
    if (hiddenSet.has(key)) continue;
    if (!byAddress.has(norm)) {
      byAddress.set(norm, {
        networkId,
        symbol: ct.symbol,
        name: ct.name,
        contractAddress: ct.contractAddress,
        decimals: ct.decimals,
        formattedBalance:
          balanceResult && balanceResult.networkId === networkId && balanceResult.status === 'ok'
            ? '0'
            : null,
      });
    }
  }

  const nativeFormatted =
    balanceResult &&
    balanceResult.networkId === networkId &&
    balanceResult.status === 'ok' &&
    balanceResult.nativeBalance
      ? balanceResult.nativeBalance.formattedBalance
      : null;

  return {
    networkId,
    nativeAsset: {
      networkId,
      symbol: net.nativeSymbol,
      name: net.nativeName,
      formattedBalance: nativeFormatted,
      isNative: true,
    },
    tokens: Array.from(byAddress.values()),
  };
}

export function NetworkAssetsCard({
  group,
  copiedAddressKey,
  onCopyAddress,
}: {
  group: NetworkOrganizedGroup;
  copiedAddressKey?: string | null;
  onCopyAddress?: (key: string, address: string) => void;
}) {
  const net = SUPPORTED_NETWORKS[group.networkId];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          padding: '10px 12px',
          borderRadius: 12,
          border: '1px solid var(--border)',
          background: 'var(--bg-elevated)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <NetworkBadgeIcon networkId={group.networkId} size={32} />
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 14 }}>{group.nativeAsset.symbol}</strong>
              <StatusBadge tone="ok">Native</StatusBadge>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {group.nativeAsset.name} · {net?.name}
            </div>
          </div>
        </div>
        <div className="mono" style={{ fontSize: 14, fontWeight: 600 }}>
          {group.nativeAsset.formattedBalance !== null
            ? `${group.nativeAsset.formattedBalance} ${group.nativeAsset.symbol}`
            : 'Unavailable'}
        </div>
      </div>

      {group.tokens.map((tok) => {
        const key = `${tok.networkId}:${tok.contractAddress}`;
        const copied = copiedAddressKey === key;
        return (
          <div
            key={key}
            className="card-subtle"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '9px 12px',
              marginLeft: 12,
              borderRadius: 10,
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <strong style={{ fontSize: 13 }}>{tok.symbol}</strong>
                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{tok.name}</span>
                <span className="badge badge-neutral" style={{ fontSize: 10, padding: '1px 6px' }}>
                  Token
                </span>
              </div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  marginTop: 2,
                  fontSize: 11,
                  color: 'var(--text-muted)',
                }}
              >
                <span className="mono" title={tok.contractAddress}>
                  {truncateAddress(tok.contractAddress)}
                </span>
                {onCopyAddress && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    aria-label={`Copy ${tok.symbol} contract address`}
                    title={`Copy full ${tok.symbol} contract address`}
                    style={{ padding: '2px 6px', minHeight: 22 }}
                    onClick={() => onCopyAddress(key, tok.contractAddress)}
                  >
                    <Copy size={12} />
                    {copied ? 'Copied' : ''}
                  </button>
                )}
              </div>
            </div>
            <div className="mono" style={{ fontSize: 13, fontWeight: 600, flexShrink: 0 }}>
              {tok.formattedBalance !== null ? `${tok.formattedBalance} ${tok.symbol}` : 'Unavailable'}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function BalanceCard({
  fiatCurrency,
  totalValueUsd,
  totalValueInr,
  change24hPct,
  lastUpdated,
  loading,
  error,
  hasData,
  buySupported,
  onSend,
  onReceive,
  onBuy,
}: {
  fiatCurrency: 'USD' | 'INR';
  totalValueUsd: number | null;
  totalValueInr: number | null;
  change24hPct?: number | null;
  lastUpdated: string | null;
  loading: boolean;
  error: string | null;
  hasData: boolean;
  buySupported: boolean;
  onSend: () => void;
  onReceive: () => void;
  onBuy?: () => void;
}) {
  const rawTotal = fiatCurrency === 'INR' ? totalValueInr : totalValueUsd;
  const displayTotal =
    !hasData && loading
      ? 'Loading...'
      : !hasData && error
        ? 'Unavailable'
        : rawTotal !== null
          ? formatFiat(rawTotal, fiatCurrency)
          : 'Unavailable';

  return (
    <section className="card" aria-label="Total Multi-Chain Portfolio">
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
        }}
      >
        <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)' }}>
          Total Multi-Chain Portfolio ({fiatCurrency})
        </span>
        {lastUpdated && (
          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            Updated {formatTimeShort(lastUpdated)}
          </span>
        )}
      </div>

      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'baseline',
          gap: 12,
          margin: '10px 0 4px',
        }}
      >
        <div
          className="mono"
          style={{
            fontSize: 'clamp(28px, 4vw, 38px)',
            fontWeight: 700,
            letterSpacing: '-0.03em',
            color: 'var(--text-primary)',
          }}
        >
          {displayTotal}
        </div>
        {change24hPct !== null && change24hPct !== undefined && (
          <StatusBadge tone={change24hPct >= 0 ? 'ok' : 'danger'}>
            {change24hPct >= 0 ? '+' : ''}
            {change24hPct.toFixed(2)}% (24h)
          </StatusBadge>
        )}
      </div>
    </section>
  );
}

export function AssetCard({
  asset,
  fiatCurrency,
  onSelect,
}: {
  asset: PortfolioAssetItem;
  fiatCurrency: 'USD' | 'INR';
  onSelect?: () => void;
}) {
  const net = SUPPORTED_NETWORKS[asset.networkId];
  const fiatValue = fiatCurrency === 'INR' ? asset.valueInr : asset.valueUsd;
  const unitPrice = fiatCurrency === 'INR' ? asset.priceInr : asset.priceUsd;

  return (
    <div
      onClick={onSelect}
      role={onSelect ? 'button' : undefined}
      tabIndex={onSelect ? 0 : undefined}
      onKeyDown={
        onSelect
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSelect();
              }
            }
          : undefined
      }
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        padding: '12px 14px',
        borderRadius: 12,
        border: '1px solid var(--border)',
        background: 'var(--bg-elevated)',
        cursor: onSelect ? 'pointer' : 'default',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
        <div
          style={{
            width: 36,
            height: 36,
            borderRadius: 10,
            background: 'var(--bg-card)',
            border: '1px solid var(--border)',
            display: 'grid',
            placeItems: 'center',
            fontWeight: 700,
            fontSize: 12,
            color: net?.color ?? 'var(--accent)',
            flexShrink: 0,
          }}
        >
          {asset.symbol.slice(0, 4)}
        </div>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 14 }}>{asset.symbol}</strong>
            <StatusBadge tone={asset.isNative ? 'ok' : 'neutral'}>
              {asset.isNative ? 'Native' : 'Token'}
            </StatusBadge>
            <span className="badge badge-neutral" style={{ fontSize: 11, padding: '2px 8px' }}>
              {net?.shortName ?? asset.networkId}
            </span>
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
            {asset.name} · {formatTokenPrice(unitPrice, fiatCurrency)}
          </div>
        </div>
      </div>

      <div style={{ textAlign: 'right', flexShrink: 0 }}>
        <div className="mono" style={{ fontSize: 14, fontWeight: 600 }}>
          {asset.balance} {asset.symbol}
        </div>
        <div className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
          {formatFiat(fiatValue, fiatCurrency)}
        </div>
      </div>
    </div>
  );
}

export function TransactionItem({
  tx,
  onSelect,
}: {
  tx: NormalizedTransaction;
  onSelect?: (tx: NormalizedTransaction) => void;
}) {
  const net = SUPPORTED_NETWORKS[tx.networkId];
  const st = formatTxStatus(tx.status);
  const isSend = tx.type === 'send';
  const trustedUrl = getTrustedExplorerTxUrl(tx.networkId, tx.hash);

  return (
    <div
      onClick={onSelect ? () => onSelect(tx) : undefined}
      role={onSelect ? 'button' : undefined}
      tabIndex={onSelect ? 0 : undefined}
      onKeyDown={
        onSelect
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSelect(tx);
              }
            }
          : undefined
      }
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        padding: '12px 14px',
        borderRadius: 12,
        border: '1px solid var(--border)',
        background: 'var(--bg-elevated)',
        cursor: onSelect ? 'pointer' : 'default',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
        <div
          style={{
            width: 34,
            height: 34,
            borderRadius: 10,
            background: isSend ? 'var(--warning-soft)' : 'var(--success-soft)',
            color: isSend ? 'var(--warning)' : 'var(--success)',
            display: 'grid',
            placeItems: 'center',
            flexShrink: 0,
          }}
        >
          {isSend ? <ArrowUpRight size={16} /> : <ArrowDownLeft size={16} />}
        </div>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 14, textTransform: 'capitalize' }}>{tx.type}</strong>
            <StatusBadge tone={st.tone}>{st.label}</StatusBadge>
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
            {net?.shortName ?? tx.networkId} · {formatDateTimeShort(tx.timestamp)} ·{' '}
            <span className="mono">{truncateAddress(tx.hash)}</span>
          </div>
        </div>
      </div>

      <div style={{ textAlign: 'right', flexShrink: 0 }}>
        <div className="mono" style={{ fontSize: 13, fontWeight: 600 }}>
          {isSend ? '-' : '+'}
          {tx.amount} {tx.symbol}
        </div>
        {trustedUrl ? (
          <a
            href={trustedUrl}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => e.stopPropagation()}
            style={{
              fontSize: 12,
              color: 'var(--accent)',
              textDecoration: 'none',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              marginTop: 2,
            }}
          >
            Explorer <ExternalLink size={11} />
          </a>
        ) : (
          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Explorer unavailable</span>
        )}
      </div>
    </div>
  );
}

export function TransactionDetailCard({
  tx,
  onClose,
  onCopyHash,
  copiedHash,
}: {
  tx: NormalizedTransaction;
  onClose: () => void;
  onCopyHash?: (hash: string) => void;
  copiedHash?: boolean;
}) {
  const net = SUPPORTED_NETWORKS[tx.networkId];
  const st = formatTxStatus(tx.status);
  const trustedUrl = getTrustedExplorerTxUrl(tx.networkId, tx.hash);

  return (
    <div className="card" style={{ marginBottom: 16 }} aria-label="Transaction Details">
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 10,
          marginBottom: 12,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: 16, textTransform: 'capitalize' }}>
            {tx.type} Transaction
          </strong>
          <span className="badge badge-neutral">{net?.name ?? tx.networkId}</span>
          <StatusBadge tone={st.tone}>{st.label}</StatusBadge>
        </div>
        <button type="button" className="btn btn-sm" onClick={onClose}>
          Close
        </button>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
          gap: 10,
          fontSize: 13,
        }}
      >
        <div>
          <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>Amount &amp; Token</div>
          <div className="mono" style={{ fontWeight: 600 }}>
            {tx.amount} {tx.symbol}
          </div>
        </div>
        <div>
          <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>Network Gas Fee</div>
          <div className="mono">{tx.feeNative ?? '—'}</div>
        </div>
        <div>
          <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>ELIX WALLET Platform Fee</div>
          <div className="mono">
            {tx.platformFeeAmount
              ? `${tx.platformFeeAmount} ${tx.platformFeeAsset ?? tx.symbol}`
              : '0 (Not charged)'}
          </div>
        </div>
        <div>
          <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>Date &amp; Time</div>
          <div>{formatDateTimeShort(tx.timestamp)}</div>
        </div>
        <div>
          <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>Block / Confirmations</div>
          <div className="mono">
            {tx.blockNumber ?? 'Pending'}
            {typeof tx.confirmations === 'number' ? ` (${tx.confirmations} conf)` : ''}
          </div>
        </div>
        {tx.lastCheckedAt && (
          <div>
            <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>Last Checked</div>
            <div>{formatDateTimeShort(tx.lastCheckedAt)}</div>
          </div>
        )}
        <div>
          <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>From</div>
          <div className="mono" style={{ wordBreak: 'break-all' }}>
            {tx.from || '—'}
          </div>
        </div>
        <div>
          <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>To</div>
          <div className="mono" style={{ wordBreak: 'break-all' }}>
            {tx.to || '—'}
          </div>
        </div>
      </div>

      <div
        style={{
          marginTop: 12,
          paddingTop: 10,
          borderTop: '1px solid var(--border)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div className="mono" style={{ fontSize: 12, wordBreak: 'break-all' }}>
          Hash: {tx.hash}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {onCopyHash && (
            <button type="button" className="btn btn-sm" onClick={() => onCopyHash(tx.hash)}>
              {copiedHash ? 'Copied' : 'Copy Hash'}
            </button>
          )}
          {trustedUrl ? (
            <a
              className="btn btn-sm btn-primary"
              href={trustedUrl}
              target="_blank"
              rel="noreferrer"
            >
              View on Explorer <ExternalLink size={13} />
            </a>
          ) : (
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              Explorer link unavailable
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
