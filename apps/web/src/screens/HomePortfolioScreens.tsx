import React, { Suspense, lazy, useEffect, useState } from 'react';
import type {
  CustomTokenConfig,
  MarketChartPoint,
  NetworkId,
  NormalizedTransaction,
  PortfolioAssetItem,
  TokenMetadataLookupResult,
} from '@wallet/shared';
import {
  MAINNET_NETWORK_IDS,
  SUPPORTED_NETWORKS,
  TESTNET_NETWORK_IDS,
} from '@wallet/shared';
import {
  ArrowDownLeft,
  CheckCircle2,
  Copy,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { getTokenStorageKey, useWallet } from '../state/WalletContext';
import { apiClient } from '../services/apiClient';
import {
  emitWalletRefresh,
  getVisibleNetworkIds,
  useFiatSupport,
  useNetworkBalances,
  useNetworkHealth,
  usePortfolioData,
  useRecentActivity,
} from '../hooks/useWalletData';
import {
  formatFiat,
  formatNetworkStatus,
  formatTimeShort,
  formatTokenPrice,
  formatUserError,
  getAddressForNetwork,
  truncateAddress,
} from '../utils/presentation';
import { PageHeader } from '../components/layout/PagePrimitives';
import {
  AssetCard,
  BalanceCard,
  buildNetworkAssetsGroup,
  NetworkAssetsCard,
  NetworkBadgeIcon,
  NetworkDropdown,
  TransactionDetailCard,
  TransactionItem,
} from '../components/wallet/WalletWidgets';
import { DashboardQuickActions } from '../components/wallet/DashboardQuickActions';
import { EmptyState, ErrorState, LoadingState } from '../components/ui/States';
import { StatusBadge } from '../components/ui/StatusBadge';
import { ResponsiveTable, type ResponsiveColumn } from '../components/ui/ResponsiveTable';
import { FormField } from '../components/ui/FormField';
import { StatusBanner } from '../components/StatusBanner';

const PriceChart = lazy(() =>
  import('../components/PriceChart').then((m) => ({ default: m.PriceChart }))
);

export { usePortfolioData };

export function HomeDashboardScreen() {
  const wallet = useWallet();
  const {
    activeAccount,
    isUnlocked,
    fiatCurrency,
    setScreen,
    setSelectedCoinId,
    selectedNetworkId,
    setSelectedNetworkId,
    includeTestnets,
    copyWithAutoClear,
  } = wallet;
  const customTokens = wallet.customTokens ?? [];
  const hiddenTokens = wallet.hiddenTokens ?? [];
  const allSupportedNetworkIds: NetworkId[] = [...MAINNET_NETWORK_IDS, ...TESTNET_NETWORK_IDS];
  const activeNet = SUPPORTED_NETWORKS[selectedNetworkId] ?? SUPPORTED_NETWORKS.ethereum;
  const selectedAddress = isUnlocked && activeAccount ? getAddressForNetwork(activeAccount, selectedNetworkId) : '';
  const {
    balanceResult: selectedNetBalances,
    loading: selectedNetLoading,
    refresh: refreshSelectedNet,
  } = useNetworkBalances(selectedNetworkId, selectedAddress);
  const { data, loading, loadingNetworks = [], error, refresh } = usePortfolioData();
  const { buySupported } = useFiatSupport();
  const { transactions, loading: txLoading, refresh: refreshTx } = useRecentActivity(4);
  const [selectedTx, setSelectedTx] = useState<NormalizedTransaction | null>(null);
  const [copiedTxHash, setCopiedTxHash] = useState(false);
  const [copiedAddrKey, setCopiedAddrKey] = useState<string | null>(null);
  const registerModalDismiss = wallet.registerModalDismiss;

  useEffect(() => {
    if (!selectedTx || !registerModalDismiss) return;
    return registerModalDismiss('home-tx-detail', () => setSelectedTx(null));
  }, [selectedTx, registerModalDismiss]);

  const selectedNetworkGroup = buildNetworkAssetsGroup(
    selectedNetworkId,
    selectedNetBalances,
    customTokens,
    hiddenTokens
  );

  const handleCopyKeyedAddress = async (key: string, address: string) => {
    if (!address) return;
    await copyWithAutoClear(address);
    setCopiedAddrKey(key);
    setTimeout(() => {
      setCopiedAddrKey((prev) => (prev === key ? null : prev));
    }, 2000);
  };

  const handleRefreshAll = () => {
    emitWalletRefresh({ reason: 'manual', networkId: selectedNetworkId });
  };

  if (!activeAccount) {
    return (
      <div>
        <PageHeader
          title="ELIX WALLET Dashboard"
          subtitle="Create or import a wallet to view balances and manage assets."
        />
        <div className="card">
          <EmptyState
            title="No wallet initialized"
            description="Create a new self-custody wallet or import an existing recovery phrase to start using ELIX WALLET."
            icon={<ShieldCheck size={22} />}
            action={
              <>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setScreen('create-wallet')}
                >
                  Create Wallet
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setScreen('import-wallet')}
                >
                  Import Wallet
                </button>
              </>
            }
          />
        </div>
      </div>
    );
  }

  const sortedAssets = [...(data?.assets ?? [])].sort((a, b) => {
    const valDiff = (b.valueUsd ?? 0) - (a.valueUsd ?? 0);
    if (valDiff !== 0) return valDiff;
    return Number(b.balance || 0) - Number(a.balance || 0);
  });

  const networkStatuses = data?.networkStatuses ?? [];
  const connectedCount = networkStatuses.filter((n) => n.status === 'ok').length;
  const issueNetworks = networkStatuses.filter((n) => n.status !== 'ok');

  return (
    <div>
      <PageHeader
        title="ELIX WALLET Dashboard"
        subtitle={`${activeAccount.label} · ${includeTestnets ? 'Mainnets & Testnets' : 'All Mainnets'}`}
        action={
          <button type="button" className="btn btn-sm" onClick={handleRefreshAll} disabled={loading}>
            <RefreshCw size={14} /> {loading ? 'Refreshing...' : 'Refresh'}
          </button>
        }
      />

      {error && (
        <div style={{ marginBottom: 16 }}>
          <ErrorState
            title="Balances temporarily unavailable"
            message={error}
            onRetry={refresh}
          />
        </div>
      )}

      <div
        className="card"
        style={{
          marginBottom: 14,
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <NetworkDropdown
            value={selectedNetworkId}
            networks={allSupportedNetworkIds}
            onChange={(nextId) => {
              setSelectedNetworkId(nextId);
              emitWalletRefresh({ reason: 'network_changed', networkId: nextId });
            }}
          />
          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            {activeNet.name}
          </span>
        </div>

        {selectedAddress && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span
              className="mono card-subtle"
              style={{ fontSize: 13, padding: '6px 10px', borderRadius: 10 }}
            >
              {truncateAddress(selectedAddress)}
            </span>
            <button
              type="button"
              className="btn btn-sm"
              aria-label="Copy selected network address"
              title={`Copy full ${activeNet.name} address`}
              onClick={() => void handleCopyKeyedAddress(`wallet:${selectedNetworkId}`, selectedAddress)}
            >
              <Copy size={14} />
            </button>
            {copiedAddrKey === `wallet:${selectedNetworkId}` && (
              <StatusBadge tone="ok">Copied</StatusBadge>
            )}
          </div>
        )}
      </div>

      {loadingNetworks.length > 0 && Boolean(data) && (
        <div className="card-subtle" style={{ marginBottom: 12, fontSize: 12, color: 'var(--text-muted)' }}>
          Syncing remaining networks: {loadingNetworks.slice(0, 4).map((n) => SUPPORTED_NETWORKS[n]?.shortName ?? n).join(', ')}
          {loadingNetworks.length > 4 ? ` +${loadingNetworks.length - 4} more` : ''}...
        </div>
      )}

      <div style={{ marginBottom: 14 }}>
        <BalanceCard
          fiatCurrency={fiatCurrency}
          totalValueUsd={data?.totalValueUsd ?? null}
          totalValueInr={data?.totalValueInr ?? null}
          change24hPct={data?.change24hPct}
          lastUpdated={data?.lastUpdated ?? null}
          loading={loading}
          error={error}
          hasData={Boolean(data)}
          buySupported={buySupported}
          onSend={() => setScreen('send')}
          onReceive={() => setScreen('receive')}
          onBuy={() => setScreen('buy')}
        />
      </div>

      <div style={{ marginBottom: 18 }}>
        <DashboardQuickActions onSelectScreen={setScreen} buySupported={buySupported} />
      </div>

      <div className="dashboard-split">
        <section className="card" aria-label="Asset Overview">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 10,
              marginBottom: 14,
            }}
          >
            <h2 style={{ margin: 0, fontSize: 17 }}>Assets</h2>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setScreen('portfolio')}>
              View Portfolio
            </button>
          </div>

          {selectedNetLoading && !selectedNetBalances ? (
            <LoadingState title={`Loading ${activeNet.name} balances...`} rows={3} />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <NetworkAssetsCard
                group={selectedNetworkGroup}
                copiedAddressKey={copiedAddrKey}
                onCopyAddress={(k, addr) => void handleCopyKeyedAddress(k, addr)}
              />
              {sortedAssets.length > 0 && (
                <div style={{ paddingTop: 10, borderTop: '1px solid var(--border)' }}>
                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', marginBottom: 8 }}>
                    All Non-Zero Portfolio Holdings
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {sortedAssets.slice(0, 6).map((asset, idx) => (
                      <AssetCard
                        key={`${asset.networkId}-${asset.contractAddress ?? asset.symbol}-${idx}`}
                        asset={asset}
                        fiatCurrency={fiatCurrency}
                        onSelect={
                          asset.coingeckoId
                            ? () => {
                                setSelectedCoinId(asset.coingeckoId!);
                                setScreen('asset-details');
                              }
                            : undefined
                        }
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </section>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <section className="card" aria-label="Recent Transactions">
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 10,
                marginBottom: 14,
              }}
            >
              <h2 style={{ margin: 0, fontSize: 17 }}>Recent Activity</h2>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setScreen('history')}>
                View All
              </button>
            </div>

            {txLoading && transactions.length === 0 ? (
              <LoadingState title="Checking recent activity..." rows={2} />
            ) : transactions.length === 0 ? (
              <EmptyState
                title="No recent transactions"
                description="Your sent and received transfers will appear here once confirmed on-chain."
              />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {transactions.map((tx) => (
                  <TransactionItem
                    key={`${tx.networkId}-${tx.hash}`}
                    tx={tx}
                    onSelect={(item) => {
                      setSelectedTx(item);
                      setCopiedTxHash(false);
                    }}
                  />
                ))}
              </div>
            )}
            {selectedTx && (
              <div style={{ marginTop: 14 }}>
                <TransactionDetailCard
                  tx={selectedTx}
                  copiedHash={copiedTxHash}
                  onCopyHash={async (hash) => {
                    await copyWithAutoClear(hash);
                    setCopiedTxHash(true);
                    setTimeout(() => setCopiedTxHash(false), 2000);
                  }}
                  onClose={() => setSelectedTx(null)}
                />
              </div>
            )}
          </section>

          <section className="card" aria-label="Network Connectivity Summary">
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 10,
                marginBottom: 12,
              }}
            >
              <h2 style={{ margin: 0, fontSize: 17 }}>Network Status</h2>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setScreen('networks')}>
                Details
              </button>
            </div>

            {loading && !data ? (
              <LoadingState title="Checking supported networks..." rows={2} />
            ) : networkStatuses.length === 0 ? (
              <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                Network status could not be retrieved right now.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontSize: 14, color: 'var(--text-secondary)' }}>
                    {connectedCount} of {networkStatuses.length} networks connected
                  </span>
                  <StatusBadge tone={issueNetworks.length === 0 ? 'ok' : connectedCount > 0 ? 'warn' : 'danger'}>
                    {issueNetworks.length === 0 ? 'All Healthy' : `${issueNetworks.length} Unavailable`}
                  </StatusBadge>
                </div>

                {issueNetworks.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {issueNetworks.slice(0, 4).map((ns) => {
                      const net = SUPPORTED_NETWORKS[ns.networkId];
                      const mapped = formatNetworkStatus(ns.status);
                      return (
                        <div
                          key={ns.networkId}
                          className="card-subtle"
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            padding: '8px 12px',
                            fontSize: 13,
                          }}
                        >
                          <span>{net?.shortName ?? ns.networkId}</span>
                          <StatusBadge tone={mapped.tone}>{mapped.label}</StatusBadge>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

export function PortfolioScreen() {
  const wallet = useWallet();
  const { activeAccount, fiatCurrency, setSelectedCoinId, setScreen, includeTestnets, selectedNetworkId } =
    wallet;
  const customTokens = wallet.customTokens ?? [];
  const hiddenTokens = wallet.hiddenTokens ?? [];
  const { data, loading, error, lastRefreshedAt, refresh } = usePortfolioData();
  const { health } = useNetworkHealth();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const handleCopyTokenOrWalletAddr = async (key: string, address: string) => {
    await wallet.copyWithAutoClear(address);
    setCopiedKey(key);
    setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 2000);
  };

  const availableNets = getVisibleNetworkIds(includeTestnets);
  const tokenCapableNets = availableNets.filter((id) => SUPPORTED_NETWORKS[id]?.family !== 'bitcoin');
  const [addTokenOpen, setAddTokenOpen] = useState(false);
  const [tokenNetId, setTokenNetId] = useState<NetworkId>(() =>
    SUPPORTED_NETWORKS[selectedNetworkId]?.family !== 'bitcoin' &&
    availableNets.includes(selectedNetworkId)
      ? selectedNetworkId
      : tokenCapableNets[0] ?? 'ethereum'
  );
  const [contractAddress, setContractAddress] = useState('');
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [inspectedToken, setInspectedToken] = useState<TokenMetadataLookupResult | null>(null);
  const [tokenActionMsg, setTokenActionMsg] = useState<{ tone: 'ok' | 'danger' | 'warn'; text: string } | null>(null);

  const selectedTokenNet = SUPPORTED_NETWORKS[tokenNetId];

  const isValidTokenAddressForNetwork = (netId: NetworkId, addr: string): boolean => {
    const net = SUPPORTED_NETWORKS[netId];
    const trimmed = addr.trim();
    if (!net || !trimmed) return false;
    if (net.family === 'evm') return /^0x[a-fA-F0-9]{40}$/.test(trimmed);
    if (net.family === 'solana') return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(trimmed);
    return false;
  };

  const handleInspectToken = async () => {
    const trimmed = contractAddress.trim();
    setInspectError(null);
    setInspectedToken(null);
    setTokenActionMsg(null);
    if (selectedTokenNet.family === 'bitcoin') {
      setInspectError(`${selectedTokenNet.name} does not support custom tokens.`);
      return;
    }
    if (!isValidTokenAddressForNetwork(tokenNetId, trimmed)) {
      setInspectError(
        selectedTokenNet.family === 'evm'
          ? `Enter a valid 0x contract address for ${selectedTokenNet.name}.`
          : `Enter a valid SPL mint address for ${selectedTokenNet.name}.`
      );
      return;
    }
    setInspectLoading(true);
    try {
      const res = await apiClient.inspectTokenMetadata(tokenNetId, trimmed);
      if (res.status === 'ok' && res.data) {
        setInspectedToken(res.data);
      } else {
        setInspectError(
          formatUserError(res.message ?? 'Unable to verify token metadata on this network.')
        );
      }
    } catch (err) {
      setInspectError(formatUserError(err, 'Unable to verify token metadata on this network.'));
    } finally {
      setInspectLoading(false);
    }
  };

  const handleAddInspectedToken = () => {
    if (!inspectedToken || !wallet.addCustomToken) return;
    const key = getTokenStorageKey(inspectedToken.networkId, inspectedToken.contractAddress);
    if (customTokens.some((t) => getTokenStorageKey(t.networkId, t.contractAddress) === key)) {
      setTokenActionMsg({
        tone: 'warn',
        text: `${inspectedToken.symbol} is already added on ${SUPPORTED_NETWORKS[inspectedToken.networkId].name}.`,
      });
      return;
    }
    const nextToken: CustomTokenConfig = {
      networkId: inspectedToken.networkId,
      contractAddress: inspectedToken.contractAddress,
      symbol: inspectedToken.symbol,
      name: inspectedToken.name,
      decimals: inspectedToken.decimals,
      logoUri: inspectedToken.logoUri,
      coingeckoId: inspectedToken.coingeckoId,
      verified: inspectedToken.verified,
      source: inspectedToken.source,
    };
    const res = wallet.addCustomToken(nextToken);
    if (res.ok) {
      setTokenActionMsg({
        tone: 'ok',
        text: `Added ${nextToken.symbol} on ${SUPPORTED_NETWORKS[nextToken.networkId].shortName}.`,
      });
      setContractAddress('');
      setInspectedToken(null);
      emitWalletRefresh({ reason: 'token_changed', networkId: nextToken.networkId });
      void refresh();
    } else {
      setTokenActionMsg({ tone: 'danger', text: res.message ?? 'Unable to add token.' });
    }
  };

  const handleRemoveOrHideToken = (asset: PortfolioAssetItem) => {
    if (asset.isNative || !asset.contractAddress) return;
    const key = getTokenStorageKey(asset.networkId, asset.contractAddress);
    const isCustom = customTokens.some(
      (t) => getTokenStorageKey(t.networkId, t.contractAddress) === key
    );
    if (isCustom && wallet.removeCustomToken) {
      wallet.removeCustomToken(asset.networkId, asset.contractAddress);
    } else if (wallet.hideToken) {
      wallet.hideToken(asset.networkId, asset.contractAddress);
    }
    emitWalletRefresh({ reason: 'token_changed', networkId: asset.networkId });
  };

  const columns: ResponsiveColumn<PortfolioAssetItem>[] = [
    {
      key: 'asset',
      header: 'Asset',
      render: (a) => (
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <strong>{a.symbol}</strong>
            <StatusBadge tone={a.isNative ? 'ok' : 'neutral'}>
              {a.isNative ? 'Native' : 'Token'}
            </StatusBadge>
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            {a.name}
            {!a.isNative && a.contractAddress ? ` · ${truncateAddress(a.contractAddress)}` : ''}
          </div>
        </div>
      ),
    },
    {
      key: 'network',
      header: 'Network',
      render: (a) => SUPPORTED_NETWORKS[a.networkId]?.name ?? a.networkId,
    },
    {
      key: 'balance',
      header: 'Balance',
      align: 'right',
      render: (a) => <span className="mono">{a.balance}</span>,
    },
    {
      key: 'price',
      header: `Price (${fiatCurrency})`,
      align: 'right',
      render: (a) => (
        <span className="mono">
          {formatTokenPrice(fiatCurrency === 'INR' ? a.priceInr : a.priceUsd, fiatCurrency)}
        </span>
      ),
    },
    {
      key: 'change',
      header: '24h',
      align: 'right',
      render: (a) =>
        a.change24hPct !== null ? (
          <span
            className="mono"
            style={{ color: a.change24hPct >= 0 ? 'var(--success)' : 'var(--danger)', fontWeight: 600 }}
          >
            {a.change24hPct >= 0 ? '+' : ''}
            {a.change24hPct.toFixed(2)}%
          </span>
        ) : (
          '—'
        ),
    },
    {
      key: 'allocation',
      header: 'Share',
      align: 'right',
      render: (a) => (a.allocationPct !== null ? `${a.allocationPct}%` : '—'),
    },
    {
      key: 'value',
      header: `Value (${fiatCurrency})`,
      align: 'right',
      render: (a) => (
        <strong className="mono">
          {formatFiat(fiatCurrency === 'INR' ? a.valueInr : a.valueUsd, fiatCurrency)}
        </strong>
      ),
    },
    {
      key: 'actions',
      header: '',
      align: 'right',
      render: (a) =>
        !a.isNative && a.contractAddress ? (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            aria-label={`Hide ${a.symbol} on ${SUPPORTED_NETWORKS[a.networkId]?.shortName ?? a.networkId}`}
            onClick={(e) => {
              e.stopPropagation();
              handleRemoveOrHideToken(a);
            }}
          >
            Hide
          </button>
        ) : null,
    },
  ];

  const connectedNetworks = health
    ? health.providers.filter((p) => p.category === 'rpc' && p.healthStatus === 'CONNECTED').length
    : null;

  return (
    <div>
      <PageHeader
        title="Portfolio & Allocation"
        subtitle={
          lastRefreshedAt
            ? `On-chain balances across supported networks · Updated ${formatTimeShort(lastRefreshedAt)}`
            : 'On-chain balances and market valuation across supported networks.'
        }
        onBack={() => (wallet.goBack ? wallet.goBack('home') : setScreen('home'))}
        backLabel="Back"
        action={
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {activeAccount && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => setAddTokenOpen((v) => !v)}
              >
                {addTokenOpen ? 'Close Add Token' : '+ Add Token'}
              </button>
            )}
            <button type="button" className="btn btn-sm" onClick={() => void refresh()} disabled={loading}>
              <RefreshCw size={14} /> {loading ? 'Refreshing...' : 'Refresh'}
            </button>
          </div>
        }
      />

      {addTokenOpen && activeAccount && (
        <div className="card" style={{ marginBottom: 18 }}>
          <h2 style={{ margin: '0 0 6px', fontSize: 17 }}>Add Custom Token</h2>
          <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--text-secondary)' }}>
            Look up token metadata directly from the selected blockchain network before adding it to your display.
          </p>

          <div className="grid-2" style={{ marginBottom: 12 }}>
            <FormField label="Network" htmlFor="add-token-network">
              <select
                id="add-token-network"
                className="select"
                value={tokenNetId}
                onChange={(e) => {
                  setTokenNetId(e.target.value as NetworkId);
                  setInspectedToken(null);
                  setInspectError(null);
                  setTokenActionMsg(null);
                }}
              >
                {availableNets.map((id) => {
                  const net = SUPPORTED_NETWORKS[id];
                  return (
                    <option key={id} value={id}>
                      {net.name}
                      {net.isTestnet ? ' (Testnet)' : ''}
                    </option>
                  );
                })}
              </select>
            </FormField>

            <FormField
              label={selectedTokenNet.family === 'solana' ? 'SPL Mint Address' : 'Token Contract Address'}
              htmlFor="add-token-address"
            >
              <input
                id="add-token-address"
                className="input mono"
                placeholder={selectedTokenNet.family === 'solana' ? 'Mint address...' : '0x...'}
                value={contractAddress}
                onChange={(e) => {
                  setContractAddress(e.target.value);
                  setInspectedToken(null);
                  setInspectError(null);
                }}
              />
            </FormField>
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn"
              onClick={handleInspectToken}
              disabled={inspectLoading || !contractAddress.trim()}
            >
              {inspectLoading ? 'Verifying on-chain...' : 'Verify Token Metadata'}
            </button>
            {inspectedToken && (
              <button type="button" className="btn btn-primary" onClick={handleAddInspectedToken}>
                Add {inspectedToken.symbol} to {SUPPORTED_NETWORKS[inspectedToken.networkId].shortName}
              </button>
            )}
          </div>

          {inspectError && (
            <div style={{ marginTop: 12 }}>
              <StatusBadge tone="danger">{inspectError}</StatusBadge>
            </div>
          )}

          {tokenActionMsg && (
            <div style={{ marginTop: 12 }}>
              <StatusBadge tone={tokenActionMsg.tone}>{tokenActionMsg.text}</StatusBadge>
            </div>
          )}

          {inspectedToken && (
            <div className="card-subtle" style={{ marginTop: 12, fontSize: 13 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {inspectedToken.logoUri && (
                    <img
                      src={inspectedToken.logoUri}
                      alt={inspectedToken.symbol}
                      width={22}
                      height={22}
                      style={{ borderRadius: 999 }}
                    />
                  )}
                  <strong>
                    {inspectedToken.name} ({inspectedToken.symbol})
                  </strong>
                </div>
                <StatusBadge tone={inspectedToken.verified ? 'ok' : 'warn'}>
                  {inspectedToken.verified ? 'Verified Token' : 'Unverified Custom Token'}
                </StatusBadge>
              </div>
              <div style={{ color: 'var(--text-secondary)' }}>
                Network: <strong>{SUPPORTED_NETWORKS[inspectedToken.networkId].name}</strong> · Decimals:{' '}
                <span className="mono">{inspectedToken.decimals}</span>
              </div>
              {inspectedToken.warning && (
                <div style={{ color: 'var(--warning)', marginTop: 6 }}>{inspectedToken.warning}</div>
              )}
            </div>
          )}

          {(customTokens.length > 0 || hiddenTokens.length > 0) && (
            <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
              {customTokens.length > 0 && (
                <div style={{ marginBottom: 10 }}>
                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', marginBottom: 6 }}>
                    Added Custom Tokens ({customTokens.length})
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {customTokens.map((ct) => (
                      <span
                        key={getTokenStorageKey(ct.networkId, ct.contractAddress)}
                        className="badge badge-neutral"
                      >
                        {ct.symbol} ({SUPPORTED_NETWORKS[ct.networkId]?.shortName})
                        <button
                          type="button"
                          aria-label={`Remove custom token ${ct.symbol}`}
                          style={{
                            border: 'none',
                            background: 'transparent',
                            color: 'inherit',
                            cursor: 'pointer',
                            fontWeight: 700,
                            padding: '0 2px',
                          }}
                          onClick={() => {
                            wallet.removeCustomToken?.(ct.networkId, ct.contractAddress);
                            emitWalletRefresh({ reason: 'token_changed', networkId: ct.networkId });
                          }}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {hiddenTokens.length > 0 && (
                <div>
                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', marginBottom: 6 }}>
                    Hidden Tokens ({hiddenTokens.length})
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {hiddenTokens.map((key) => {
                      const [netPart = '', addrPart = ''] = key.split(':');
                      return (
                        <button
                          key={key}
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            wallet.unhideToken?.(netPart as NetworkId, addrPart);
                            emitWalletRefresh({ reason: 'token_changed', networkId: netPart as NetworkId });
                          }}
                        >
                          Restore {SUPPORTED_NETWORKS[netPart as NetworkId]?.shortName ?? netPart}:{' '}
                          {addrPart.slice(0, 6)}...
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {error && (
        <div style={{ marginBottom: 16 }}>
          <ErrorState message={error} onRetry={refresh} />
        </div>
      )}

      {data && data.priceDataStatus !== 'ok' && (
        <StatusBanner
          status={data.priceDataStatus}
          lastUpdated={data.lastUpdated}
          message="Live market prices are temporarily unavailable."
        />
      )}

      <div className="grid-3" style={{ marginBottom: 18 }}>
        <div className="card">
          <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>Total Value (USD)</div>
          <div className="mono" style={{ fontSize: 26, fontWeight: 700, marginTop: 6 }}>
            {loading && !data ? 'Loading...' : formatFiat(data?.totalValueUsd ?? null, 'USD')}
          </div>
        </div>
        <div className="card">
          <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>Total Value (INR)</div>
          <div className="mono" style={{ fontSize: 26, fontWeight: 700, marginTop: 6 }}>
            {loading && !data ? 'Loading...' : formatFiat(data?.totalValueInr ?? null, 'INR')}
          </div>
        </div>
        <div className="card">
          <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>Tracked Assets</div>
          <div style={{ fontSize: 26, fontWeight: 700, marginTop: 6 }}>
            {data ? data.assets.length : '—'}
          </div>
          {connectedNetworks !== null && (
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>
              {connectedNetworks} networks online
            </div>
          )}
        </div>
      </div>

      <div className="card">
        <h2 style={{ margin: '0 0 14px', fontSize: 17 }}>Networks, Native Coins &amp; Tokens</h2>
        {!activeAccount ? (
          <EmptyState
            title="No wallet initialized"
            description="Create or import a wallet to view your holdings."
            action={
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setScreen('create-wallet')}>
                Create Wallet
              </button>
            }
          />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {availableNets.map((netId) => {
              const net = SUPPORTED_NETWORKS[netId];
              const netWalletAddr = getAddressForNetwork(activeAccount, netId);
              const netAssets = (data?.assets ?? []).filter((a) => a.networkId === netId);
              const nativeItem = netAssets.find((a) => a.isNative) ?? null;
              const syntheticBalanceResult = nativeItem
                ? {
                    networkId: netId,
                    address: netWalletAddr,
                    status: 'ok' as const,
                    provider: 'Portfolio',
                    lastUpdated: lastRefreshedAt ?? '',
                    nativeBalance: {
                      networkId: netId,
                      contractAddress: null,
                      symbol: nativeItem.symbol,
                      name: nativeItem.name,
                      decimals: net.nativeDecimals,
                      rawBalance: '0',
                      formattedBalance: nativeItem.balance,
                      isNative: true,
                    },
                    tokens: netAssets
                      .filter((a) => !a.isNative && a.contractAddress)
                      .map((t) => ({
                        networkId: netId,
                        contractAddress: t.contractAddress,
                        symbol: t.symbol,
                        name: t.name,
                        decimals: 18,
                        rawBalance: '0',
                        formattedBalance: t.balance,
                        isNative: false,
                      })),
                  }
                : null;
              const group = buildNetworkAssetsGroup(netId, syntheticBalanceResult, customTokens, hiddenTokens);

              return (
                <div
                  key={netId}
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: 12,
                    padding: 14,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <NetworkBadgeIcon networkId={netId} size={26} />
                      <strong style={{ fontSize: 15 }}>{net.name}</strong>
                      {net.isTestnet && <StatusBadge tone="warn">Testnet</StatusBadge>}
                    </div>
                    {netWalletAddr && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                          {truncateAddress(netWalletAddr)}
                        </span>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          aria-label={`Copy ${net.name} address`}
                          onClick={() => void handleCopyTokenOrWalletAddr(`net:${netId}`, netWalletAddr)}
                        >
                          <Copy size={13} />
                          {copiedKey === `net:${netId}` ? 'Copied' : ''}
                        </button>
                      </div>
                    )}
                  </div>

                  <NetworkAssetsCard
                    group={group}
                    copiedAddressKey={copiedKey}
                    onCopyAddress={(k, addr) => void handleCopyTokenOrWalletAddr(k, addr)}
                  />
                </div>
              );
            })}

            {data && data.assets.length > 0 && (
              <div style={{ marginTop: 6 }}>
                <h3 style={{ margin: '0 0 10px', fontSize: 15 }}>Market Valuation Breakdown</h3>
                <ResponsiveTable
                  rows={data.assets}
                  columns={columns}
                  getKey={(a, idx) => `${a.networkId}-${a.contractAddress ?? a.symbol}-${idx}`}
                  onRowClick={(a) => {
                    if (a.coingeckoId) {
                      setSelectedCoinId(a.coingeckoId);
                      setScreen('asset-details');
                    }
                  }}
                />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function AssetDetailsScreen() {
  const { selectedCoinId, setScreen, goBack, watchlist, toggleWatchlist, authUser } = useWallet();
  const [days, setDays] = useState(7);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<{
    status: string;
    lastUpdated: string | null;
    message?: string;
    data: { coin: any; chartUsd: MarketChartPoint[] } | null;
  } | null>(null);
  const [alertTarget, setAlertTarget] = useState('');
  const [alertSaved, setAlertSaved] = useState<string | null>(null);
  const [alertError, setAlertError] = useState<string | null>(null);

  const loadDetails = () => {
    setLoading(true);
    setError(null);
    apiClient
      .getCoinDetails(selectedCoinId, days)
      .then((res) => setDetail(res))
      .catch((err) => {
        setError(formatUserError(err, 'Unable to load asset details.'));
        setDetail(null);
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadDetails();
  }, [selectedCoinId, days]);

  const coin = detail?.data?.coin;
  const inWatchlist = watchlist.includes(selectedCoinId);

  const handleCreateAlert = async () => {
    setAlertSaved(null);
    setAlertError(null);
    if (!coin || !alertTarget) return;
    const target = Number(alertTarget);
    if (!Number.isFinite(target) || target <= 0) {
      setAlertError('Enter a valid positive USD price.');
      return;
    }
    const condition = (coin.currentPriceUsd ?? 0) < target ? 'above' : 'below';
    try {
      await apiClient.createPriceAlert({
        coinId: coin.id,
        symbol: coin.symbol,
        targetPriceUsd: target,
        condition,
      });
      setAlertSaved(`Alert set for ${coin.symbol} ${condition} $${target}`);
      setAlertTarget('');
    } catch (err) {
      setAlertError(formatUserError(err, 'Sign in to your ELIX account to save price alerts.'));
    }
  };

  return (
    <div>
      <PageHeader
        title={coin ? `${coin.name} (${coin.symbol})` : 'Asset Details'}
        subtitle={coin?.marketCapRank ? `Market Rank #${coin.marketCapRank}` : 'Live price and market overview'}
        onBack={() => (goBack ? goBack('home') : setScreen('home'))}
        backLabel="Back"
        action={
          <button type="button" className="btn btn-sm" onClick={() => toggleWatchlist(selectedCoinId)}>
            {inWatchlist ? '★ In Watchlist' : '☆ Add to Watchlist'}
          </button>
        }
      />

      {error && (
        <div style={{ marginBottom: 16 }}>
          <ErrorState message={error} onRetry={loadDetails} />
        </div>
      )}

      {loading ? (
        <div className="card">
          <LoadingState title="Loading market chart..." rows={4} />
        </div>
      ) : !coin ? (
        <div className="card">
          <EmptyState
            title="Asset details unavailable"
            description="Market data for this asset could not be loaded right now."
            action={
              <button type="button" className="btn btn-sm" onClick={loadDetails}>
                Try Again
              </button>
            }
          />
        </div>
      ) : (
        <>
          <div className="card" style={{ marginBottom: 16 }}>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 14,
                marginBottom: 16,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                {coin.image && (
                  <img
                    src={coin.image}
                    alt={coin.symbol}
                    width={42}
                    height={42}
                    style={{ borderRadius: 999 }}
                  />
                )}
                <div>
                  <div style={{ fontSize: 18, fontWeight: 700 }}>{coin.name}</div>
                  <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>{coin.symbol}</div>
                </div>
              </div>

              <div style={{ textAlign: 'right' }}>
                <div className="mono" style={{ fontSize: 26, fontWeight: 700 }}>
                  {formatTokenPrice(coin.currentPriceUsd, 'USD')}
                </div>
                {coin.currentPriceInr !== null && (
                  <div className="mono" style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                    {formatTokenPrice(coin.currentPriceInr, 'INR')}
                  </div>
                )}
              </div>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
              {[1, 7, 30, 90, 365].map((d) => (
                <button
                  key={d}
                  type="button"
                  className={`btn btn-sm ${days === d ? 'btn-primary' : ''}`}
                  onClick={() => setDays(d)}
                >
                  {d === 365 ? '1Y' : `${d}D`}
                </button>
              ))}
            </div>
            <Suspense fallback={<LoadingState title="Loading chart..." rows={2} />}>
              <PriceChart points={detail?.data?.chartUsd ?? []} />
            </Suspense>
          </div>

          <div className="grid-3" style={{ marginBottom: 16 }}>
            <div className="card">
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Market Cap</div>
              <div className="mono" style={{ fontSize: 18, fontWeight: 600, marginTop: 4 }}>
                {coin.marketCapUsd ? `$${coin.marketCapUsd.toLocaleString()}` : '—'}
              </div>
            </div>
            <div className="card">
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>24h Volume</div>
              <div className="mono" style={{ fontSize: 18, fontWeight: 600, marginTop: 4 }}>
                {coin.totalVolumeUsd ? `$${coin.totalVolumeUsd.toLocaleString()}` : '—'}
              </div>
            </div>
            <div className="card">
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>24h High / Low</div>
              <div className="mono" style={{ fontSize: 16, fontWeight: 600, marginTop: 4 }}>
                {coin.high24hUsd ? `$${coin.high24hUsd.toLocaleString()}` : '—'} /{' '}
                {coin.low24hUsd ? `$${coin.low24hUsd.toLocaleString()}` : '—'}
              </div>
            </div>
          </div>

          <div className="card">
            <h3 style={{ margin: '0 0 10px', fontSize: 16 }}>Price Alert (USD)</h3>
            {!authUser ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                  Sign in to your ELIX account to save price alerts.
                </span>
                <button type="button" className="btn btn-sm" onClick={() => setScreen('settings')}>
                  Account Sign-In
                </button>
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <div style={{ flex: 1, minWidth: 180 }}>
                    <FormField label="Target Price (USD)" htmlFor="alert-price">
                      <input
                        id="alert-price"
                        className="input mono"
                        type="number"
                        step="any"
                        placeholder="e.g. 95000"
                        value={alertTarget}
                        onChange={(e) => setAlertTarget(e.target.value)}
                      />
                    </FormField>
                  </div>
                  <div style={{ alignSelf: 'flex-end' }}>
                    <button type="button" className="btn btn-primary" onClick={handleCreateAlert}>
                      Create Alert
                    </button>
                  </div>
                </div>
                {alertSaved && (
                  <div style={{ marginTop: 10 }}>
                    <StatusBadge tone="ok">
                      <CheckCircle2 size={14} /> {alertSaved}
                    </StatusBadge>
                  </div>
                )}
                {alertError && (
                  <div style={{ marginTop: 10 }}>
                    <StatusBadge tone="danger">{alertError}</StatusBadge>
                  </div>
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
