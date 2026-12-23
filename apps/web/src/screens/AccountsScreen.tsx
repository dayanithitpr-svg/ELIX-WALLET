import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  MoreVertical,
  Pencil,
  Pin,
  PinOff,
  Plus,
  QrCode,
  Search,
  Wallet,
  X,
} from 'lucide-react';
import {
  getConfiguredAssetsForNetwork,
  getNetworkEnvironmentLabel,
  MAINNET_NETWORK_IDS,
  SUPPORTED_NETWORKS,
  TESTNET_NETWORK_IDS,
  type DerivedAccountAddresses,
  type NetworkId,
} from '@wallet/shared';
import {
  partitionAccounts,
  useWallet,
  validateAccountLabel,
} from '../state/WalletContext';
import { getCachedAccountPortfolioSummary, usePortfolioData } from '../hooks/useWalletData';
import { PageHeader } from '../components/layout/PagePrimitives';
import { QrCodeBox } from '../components/QrCodeBox';
import { StatusBadge } from '../components/ui/StatusBadge';
import { EmptyState } from '../components/ui/States';
import {
  copyAddressWithFallback,
  formatReceiveQrPayload,
  resolveReceiveTarget,
} from './TransferAdminScreens';
import { formatFiat, truncateAddress } from '../utils/presentation';

type AccountModalState =
  | { type: 'details'; accountIndex: number }
  | { type: 'rename'; accountIndex: number }
  | { type: 'addresses'; accountIndex: number }
  | null;

const ACCENT_PALETTE = [
  '#2563eb',
  '#7c3aed',
  '#059669',
  '#d97706',
  '#db2777',
  '#0891b2',
];

export function AccountsScreen() {
  const wallet = useWallet();
  const {
    accounts,
    activeAccountIndex,
    setActiveAccountIndex,
    pinnedAccountIndices,
    addDerivedAccount,
    renameAccount,
    togglePinAccount,
    hasVault,
    isUnlocked,
    fiatCurrency,
    includeTestnets,
    customTokens,
    copyWithAutoClear,
    goBack,
    setScreen,
    registerModalDismiss,
  } = wallet;

  const { data: activePortfolio } = usePortfolioData();

  const [searchQuery, setSearchQuery] = useState('');
  const [openMenuIndex, setOpenMenuIndex] = useState<number | null>(null);
  const [modalState, setModalState] = useState<AccountModalState>(null);

  // Rename state
  const [renameDraft, setRenameDraft] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);

  // Addresses modal state
  const [addressEnvTab, setAddressEnvTab] = useState<'mainnet' | 'testnet'>(
    includeTestnets ? 'testnet' : 'mainnet'
  );
  const [qrNetworkId, setQrNetworkId] = useState<NetworkId | null>(null);
  const [usePaymentUri, setUsePaymentUri] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!modalState || !registerModalDismiss) return;
    return registerModalDismiss('accounts-modal', () => {
      setModalState(null);
      setQrNetworkId(null);
    });
  }, [modalState, registerModalDismiss]);

  useEffect(() => {
    if (openMenuIndex === null) return;
    const onDocClick = () => setOpenMenuIndex(null);
    window.addEventListener('click', onDocClick);
    return () => window.removeEventListener('click', onDocClick);
  }, [openMenuIndex]);

  const pinnedIndices = wallet.pinnedAccountIndices ?? [];
  const { pinned, all } = useMemo(
    () => partitionAccounts(accounts, pinnedIndices, searchQuery),
    [accounts, pinnedIndices, searchQuery]
  );

  const pinnedSet = useMemo(() => new Set(pinnedIndices), [pinnedIndices]);

  const unpinnedAll = useMemo(
    () => (pinned.length > 0 ? all.filter((acc) => !pinnedSet.has(acc.accountIndex)) : all),
    [all, pinned.length, pinnedSet]
  );

  const selectedModalAccount: DerivedAccountAddresses | null = useMemo(() => {
    if (!modalState) return null;
    return accounts.find((a) => a.accountIndex === modalState.accountIndex) ?? null;
  }, [accounts, modalState]);

  const resolveAccountCachedBalance = (acc: DerivedAccountAddresses): string | null => {
    if (acc.accountIndex === activeAccountIndex && activePortfolio) {
      const value =
        fiatCurrency === 'INR' ? activePortfolio.totalValueInr : activePortfolio.totalValueUsd;
      return value !== null ? formatFiat(value, fiatCurrency) : null;
    }
    const cached = getCachedAccountPortfolioSummary(acc, includeTestnets, customTokens);
    if (!cached) return null;
    const value = fiatCurrency === 'INR' ? cached.totalValueInr : cached.totalValueUsd;
    return value !== null ? formatFiat(value, fiatCurrency) : null;
  };

  const openRenameModal = (acc: DerivedAccountAddresses) => {
    setOpenMenuIndex(null);
    setRenameDraft(acc.label);
    setRenameError(null);
    setModalState({ type: 'rename', accountIndex: acc.accountIndex });
  };

  const openDetailsModal = (acc: DerivedAccountAddresses) => {
    setOpenMenuIndex(null);
    setModalState({ type: 'details', accountIndex: acc.accountIndex });
  };

  const openAddressesModal = (acc: DerivedAccountAddresses) => {
    setOpenMenuIndex(null);
    setQrNetworkId(null);
    setModalState({ type: 'addresses', accountIndex: acc.accountIndex });
  };

  const handleRenameSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedModalAccount || !renameAccount) return;
    const res = renameAccount(selectedModalAccount.accountIndex, renameDraft);
    if (!res.ok) {
      setRenameError(res.message || 'Invalid account name.');
      return;
    }
    setModalState(null);
  };

  const handleCopy = async (key: string, value: string) => {
    const ok = await copyAddressWithFallback(value, copyWithAutoClear);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2200);
    }
  };

  const renderAccountRow = (acc: DerivedAccountAddresses, sectionPrefix: string) => {
    const isActive = acc.accountIndex === activeAccountIndex;
    const isPinned = pinnedSet.has(acc.accountIndex);
    const cachedBalance = resolveAccountCachedBalance(acc);
    const avatarBg = ACCENT_PALETTE[acc.accountIndex % ACCENT_PALETTE.length];
    const menuOpen = openMenuIndex === acc.accountIndex;

    return (
      <div
        key={`${sectionPrefix}-${acc.accountIndex}`}
        data-testid={`account-row-${sectionPrefix}-${acc.accountIndex}`}
        style={{
          position: 'relative',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          padding: '12px 14px',
          borderRadius: 12,
          border: `1px solid ${isActive ? 'var(--accent)' : 'var(--border)'}`,
          background: isActive ? 'var(--accent-soft)' : 'var(--bg-elevated)',
        }}
      >
        <button
          type="button"
          onClick={() => setActiveAccountIndex(acc.accountIndex)}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            flex: 1,
            minWidth: 0,
            background: 'transparent',
            border: 'none',
            padding: 0,
            textAlign: 'left',
            cursor: 'pointer',
            color: 'inherit',
          }}
        >
          <div
            aria-hidden="true"
            style={{
              width: 38,
              height: 38,
              borderRadius: '50%',
              background: avatarBg,
              color: '#ffffff',
              display: 'grid',
              placeItems: 'center',
              fontWeight: 700,
              fontSize: 13,
              flexShrink: 0,
            }}
          >
            {acc.accountIndex + 1}
          </div>

          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span style={{ fontWeight: 600, fontSize: 14 }}>{acc.label}</span>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                Wallet #{acc.accountIndex + 1}
              </span>
              {isActive && <StatusBadge tone="ok">Active</StatusBadge>}
              {isPinned && (
                <span
                  aria-label="Pinned account"
                  style={{ display: 'inline-flex', alignItems: 'center', color: 'var(--accent)' }}
                >
                  <Pin size={12} />
                </span>
              )}
            </div>
            <div className="mono" style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
              {truncateAddress(
                acc.evmAddress ||
                  acc.bitcoinAddress ||
                  acc.bitcoinTestnetAddress ||
                  acc.solanaAddress,
                6,
                4
              )}
            </div>
          </div>

          {cachedBalance !== null && (
            <div style={{ textAlign: 'right', flexShrink: 0 }}>
              <div className="mono" style={{ fontWeight: 600, fontSize: 14 }}>
                {cachedBalance}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Portfolio</div>
            </div>
          )}
        </button>

        <div style={{ position: 'relative', flexShrink: 0 }}>
          <button
            type="button"
            className="btn btn-sm"
            aria-label={`Account options for ${acc.label}`}
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            onClick={(e) => {
              e.stopPropagation();
              setOpenMenuIndex((prev) => (prev === acc.accountIndex ? null : acc.accountIndex));
            }}
            style={{ padding: '6px 8px' }}
          >
            <MoreVertical size={15} />
          </button>

          {menuOpen && (
            <div
              role="menu"
              aria-label={`${acc.label} actions`}
              onClick={(e) => e.stopPropagation()}
              style={{
                position: 'absolute',
                right: 0,
                top: 'calc(100% + 6px)',
                minWidth: 190,
                zIndex: 40,
                background: 'var(--bg-card)',
                border: '1px solid var(--border)',
                borderRadius: 12,
                padding: 6,
                boxShadow: '0 10px 28px rgba(15, 23, 42, 0.16)',
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
              }}
            >
              <button
                type="button"
                role="menuitem"
                className="btn btn-sm"
                style={{ justifyContent: 'flex-start', border: 'none', background: 'transparent' }}
                onClick={() => openDetailsModal(acc)}
              >
                <Eye size={14} /> Account Details
              </button>
              <button
                type="button"
                role="menuitem"
                className="btn btn-sm"
                style={{ justifyContent: 'flex-start', border: 'none', background: 'transparent' }}
                onClick={() => openRenameModal(acc)}
              >
                <Pencil size={14} /> Rename
              </button>
              <button
                type="button"
                role="menuitem"
                className="btn btn-sm"
                style={{ justifyContent: 'flex-start', border: 'none', background: 'transparent' }}
                onClick={() => openAddressesModal(acc)}
              >
                <QrCode size={14} /> Addresses
              </button>
              <button
                type="button"
                role="menuitem"
                className="btn btn-sm"
                style={{ justifyContent: 'flex-start', border: 'none', background: 'transparent' }}
                onClick={() => {
                  togglePinAccount?.(acc.accountIndex);
                  setOpenMenuIndex(null);
                }}
              >
                {isPinned ? <PinOff size={14} /> : <Pin size={14} />}
                {isPinned ? 'Unpin' : 'Pin'}
              </button>
            </div>
          )}
        </div>
      </div>
    );
  };

  if (!hasVault || !isUnlocked) {
    return (
      <div>
        <PageHeader
          title="Accounts"
          subtitle="Manage derived HD wallet accounts."
          onBack={() => (goBack ? goBack('settings') : setScreen('settings'))}
          backLabel="Back"
        />
        <div className="card" style={{ maxWidth: 620 }}>
          <EmptyState
            title={hasVault ? 'Wallet locked' : 'No wallet available'}
            description={
              hasVault
                ? 'Unlock your wallet to inspect, rename, pin, or view addresses for your derived accounts.'
                : 'Create or import a wallet to manage accounts and view multi-chain receiving addresses.'
            }
            action={
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setScreen(hasVault ? 'login' : 'onboarding')}
              >
                {hasVault ? 'Unlock Wallet' : 'Get Started'}
              </button>
            }
          />
        </div>
      </div>
    );
  }

  const renameLiveCheck = selectedModalAccount
    ? validateAccountLabel(
        renameDraft,
        accounts.map((a) => a.label),
        selectedModalAccount.label
      )
    : null;

  const addressIdsForModalTab: NetworkId[] =
    addressEnvTab === 'mainnet' ? MAINNET_NETWORK_IDS : TESTNET_NETWORK_IDS;

  return (
    <div>
      {wallet.isHdWallet !== false && (
        <PageHeader
          title="Accounts"
          subtitle={`${accounts.length} ${accounts.length === 1 ? 'account' : 'accounts'} · HD Multi-Chain Wallet`}
          onBack={() => (goBack ? goBack('settings') : setScreen('settings'))}
          backLabel="Back"
          action={
            <button type="button" className="btn btn-primary btn-sm" onClick={addDerivedAccount}>
              <Plus size={14} /> Add Account
            </button>
          }
        />
      )}
      {wallet.isHdWallet === false && (
        <PageHeader
          title="Accounts"
          subtitle="Imported Single-Chain Private Key Wallet"
          onBack={() => (goBack ? goBack('settings') : setScreen('settings'))}
          backLabel="Back"
        />
      )}

      <div className="card" style={{ maxWidth: 720 }}>
        <div style={{ position: 'relative', marginBottom: 16 }}>
          <Search
            size={15}
            style={{
              position: 'absolute',
              left: 12,
              top: '50%',
              transform: 'translateY(-50%)',
              color: 'var(--text-muted)',
              pointerEvents: 'none',
            }}
          />
          <input
            id="accounts-search"
            type="search"
            className="input"
            style={{ paddingLeft: 36 }}
            aria-label="Search your accounts"
            placeholder="Search your accounts"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        {all.length === 0 ? (
          <EmptyState
            title="No matching accounts"
            description="No derived account matched your search query."
            action={
              searchQuery ? (
                <button type="button" className="btn btn-sm" onClick={() => setSearchQuery('')}>
                  Clear Search
                </button>
              ) : undefined
            }
          />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            {pinned.length > 0 && (
              <section aria-label="Pinned accounts">
                <div
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    textTransform: 'uppercase',
                    letterSpacing: '0.04em',
                    color: 'var(--text-muted)',
                    marginBottom: 8,
                  }}
                >
                  Pinned accounts ({pinned.length})
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {pinned.map((acc) => renderAccountRow(acc, 'pinned'))}
                </div>
              </section>
            )}

            <section aria-label="All accounts">
              <div
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  textTransform: 'uppercase',
                  letterSpacing: '0.04em',
                  color: 'var(--text-muted)',
                  marginBottom: 8,
                }}
              >
                All accounts ({unpinnedAll.length})
              </div>
              {unpinnedAll.length === 0 ? (
                <div className="card-subtle" style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                  All matching accounts are pinned above.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {unpinnedAll.map((acc) => renderAccountRow(acc, 'all'))}
                </div>
              )}
            </section>
          </div>
        )}
      </div>

      {/* Account Details Modal */}
      {modalState?.type === 'details' && selectedModalAccount && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="account-details-title"
          onClick={() => setModalState(null)}
        >
          <div className="modal-card" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 12,
                marginBottom: 14,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Wallet size={18} />
                <h3 id="account-details-title" style={{ margin: 0, fontSize: 17 }}>
                  {selectedModalAccount.label} Details
                </h3>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                aria-label="Close account details"
                onClick={() => setModalState(null)}
              >
                <X size={14} />
              </button>
            </div>

            <div className="card-subtle" style={{ display: 'grid', gap: 10, fontSize: 13, marginBottom: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                <span style={{ color: 'var(--text-muted)' }}>Account Name</span>
                <strong>{selectedModalAccount.label}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                <span style={{ color: 'var(--text-muted)' }}>Wallet Index</span>
                <span className="mono">
                  #{selectedModalAccount.accountIndex + 1} (index {selectedModalAccount.accountIndex})
                </span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                <span style={{ color: 'var(--text-muted)' }}>Account Type</span>
                <span>HD Multi-Chain (BIP-39 / BIP-44)</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                <span style={{ color: 'var(--text-muted)' }}>Pinned Status</span>
                <span>{pinnedSet.has(selectedModalAccount.accountIndex) ? 'Pinned' : 'Standard'}</span>
              </div>
            </div>

            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', marginBottom: 8 }}>
              Derived Addresses & Paths
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {[
                {
                  key: 'evm',
                  title: 'EVM Networks (ETH, BNB, Polygon, Arbitrum, Optimism, Avalanche, Sepolia)',
                  address: selectedModalAccount.evmAddress,
                  path: selectedModalAccount.derivationPaths.evm,
                },
                {
                  key: 'btc',
                  title: 'Bitcoin Mainnet',
                  address: selectedModalAccount.bitcoinAddress,
                  path: selectedModalAccount.derivationPaths.bitcoin,
                },
                {
                  key: 'btc-test',
                  title: 'Bitcoin Testnet',
                  address: selectedModalAccount.bitcoinTestnetAddress,
                  path: selectedModalAccount.derivationPaths.bitcoinTestnet,
                },
                {
                  key: 'sol',
                  title: 'Solana (Mainnet & Devnet)',
                  address: selectedModalAccount.solanaAddress,
                  path: selectedModalAccount.derivationPaths.solana,
                },
              ].map((item) => (
                <div key={item.key} className="card-subtle" style={{ fontSize: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <strong>{item.title}</strong>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void handleCopy(`det-${item.key}`, item.address)}
                    >
                      {copiedKey === `det-${item.key}` ? <Check size={12} /> : <Copy size={12} />}
                    </button>
                  </div>
                  <div className="mono" style={{ wordBreak: 'break-all', marginTop: 4 }}>
                    {item.address}
                  </div>
                  <div className="mono" style={{ color: 'var(--text-muted)', marginTop: 2 }}>
                    Path: {item.path}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Rename Modal */}
      {modalState?.type === 'rename' && selectedModalAccount && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="account-rename-title"
          onClick={() => setModalState(null)}
        >
          <div className="modal-card" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
            <h3 id="account-rename-title" style={{ margin: '0 0 10px', fontSize: 17 }}>
              Rename {selectedModalAccount.label}
            </h3>
            <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--text-secondary)' }}>
              Update this display label. Your derived addresses and private keys remain unchanged.
            </p>
            <form onSubmit={handleRenameSubmit}>
              <label htmlFor="rename-account-input" className="field-label">
                Account Name
              </label>
              <input
                id="rename-account-input"
                type="text"
                className="input"
                value={renameDraft}
                maxLength={40}
                onChange={(e) => {
                  setRenameDraft(e.target.value);
                  setRenameError(null);
                }}
              />
              {(renameError || (renameLiveCheck && !renameLiveCheck.valid)) && (
                <div style={{ color: 'var(--danger)', fontSize: 12, marginTop: 6 }}>
                  {renameError ?? renameLiveCheck?.error}
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 16 }}>
                <button type="button" className="btn" onClick={() => setModalState(null)}>
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={!renameLiveCheck?.valid}
                >
                  Save Name
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Addresses & QR Modal */}
      {modalState?.type === 'addresses' && selectedModalAccount && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="account-addresses-title"
          onClick={() => {
            setModalState(null);
            setQrNetworkId(null);
          }}
        >
          <div className="modal-card" style={{ maxWidth: 620, maxHeight: '85vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 12,
                marginBottom: 12,
              }}
            >
              <div>
                <h3 id="account-addresses-title" style={{ margin: 0, fontSize: 17 }}>
                  {selectedModalAccount.label} Addresses
                </h3>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  Wallet #{selectedModalAccount.accountIndex + 1} · Multi-network receiving addresses
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                aria-label="Close addresses dialog"
                onClick={() => {
                  setModalState(null);
                  setQrNetworkId(null);
                }}
              >
                <X size={14} />
              </button>
            </div>

            <div style={{ display: 'flex', gap: 8, marginBottom: 12 }} role="group" aria-label="Account Address Environment">
              <button
                type="button"
                className={`btn btn-sm ${addressEnvTab === 'mainnet' ? 'btn-primary' : ''}`}
                aria-pressed={addressEnvTab === 'mainnet'}
                onClick={() => {
                  setAddressEnvTab('mainnet');
                  setQrNetworkId(null);
                }}
              >
                Mainnets ({MAINNET_NETWORK_IDS.length})
              </button>
              <button
                type="button"
                className={`btn btn-sm ${addressEnvTab === 'testnet' ? 'btn-primary' : ''}`}
                aria-pressed={addressEnvTab === 'testnet'}
                onClick={() => {
                  setAddressEnvTab('testnet');
                  setQrNetworkId(null);
                }}
              >
                Testnets ({TESTNET_NETWORK_IDS.length})
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {addressIdsForModalTab.map((netId) => {
                const net = SUPPORTED_NETWORKS[netId];
                const envLabel = getNetworkEnvironmentLabel(netId);
                const target = resolveReceiveTarget({
                  hasVault,
                  isUnlocked,
                  activeAccount: selectedModalAccount,
                  networkId: netId,
                });
                const assets = getConfiguredAssetsForNetwork(netId);
                const isQrOpen = qrNetworkId === netId && target.status === 'ready';
                const qrPayload = isQrOpen
                  ? formatReceiveQrPayload(netId, target.address, usePaymentUri)
                  : '';

                return (
                  <div
                    key={netId}
                    className="card-subtle"
                    style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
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
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <strong style={{ fontSize: 13 }}>{net.name}</strong>
                          <StatusBadge tone={net.isTestnet ? 'warn' : 'ok'}>{envLabel}</StatusBadge>
                          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                            {assets.tokens.length > 0
                              ? `${net.nativeSymbol} + ${assets.tokens.length} tokens`
                              : `${net.nativeSymbol} Native`}
                          </span>
                        </div>
                        <div className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)', wordBreak: 'break-all' }}>
                          {target.status === 'ready' ? target.address : target.message}
                        </div>
                      </div>

                      {target.status === 'ready' && (
                        <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                          <button
                            type="button"
                            className="btn btn-sm"
                            aria-label={`Copy ${net.name} address`}
                            onClick={() => void handleCopy(`addr-${netId}`, target.address)}
                          >
                            {copiedKey === `addr-${netId}` ? <Check size={13} /> : <Copy size={13} />}
                            {copiedKey === `addr-${netId}` ? 'Copied' : 'Copy'}
                          </button>
                          <button
                            type="button"
                            className={`btn btn-sm ${isQrOpen ? 'btn-primary' : ''}`}
                            aria-label={`Show ${net.name} QR code`}
                            onClick={() => setQrNetworkId((prev) => (prev === netId ? null : netId))}
                          >
                            <QrCode size={13} /> QR
                          </button>
                        </div>
                      )}
                    </div>

                    {isQrOpen && qrPayload && (
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          gap: 8,
                          padding: 12,
                          borderRadius: 10,
                          background: 'var(--bg-card)',
                          border: '1px solid var(--border)',
                        }}
                      >
                        <div style={{ padding: 10, background: '#ffffff', borderRadius: 10 }}>
                          <QrCodeBox value={qrPayload} size={156} />
                        </div>
                        <div className="mono" style={{ fontSize: 11, wordBreak: 'break-all', textAlign: 'center' }}>
                          {target.address}
                        </div>
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                          <input
                            type="checkbox"
                            checked={usePaymentUri}
                            onChange={(e) => setUsePaymentUri(e.target.checked)}
                          />
                          <span>Use payment URI</span>
                        </label>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
