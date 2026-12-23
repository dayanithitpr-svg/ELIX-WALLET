import { useEffect, useMemo, useRef, useState } from 'react';
import {
  calculatePlatformFee,
  EVM_MAINNET_IDS,
  MAINNET_NETWORK_IDS,
  SUPPORTED_NETWORKS,
  TESTNET_NETWORK_IDS,
  WELL_KNOWN_TOKENS,
  type BridgeQuote,
  type FiatRampInfo,
  type MarketCoin,
  type NetworkId,
  type PriceAlertRule,
  type SwapNetworkCapability,
  type SwapQuote,
  type TrendingCoin,
} from '@wallet/shared';
import { signEvmTransaction, signSolanaSerializedTransaction } from '@wallet/core';
import { Star } from 'lucide-react';
import { useWallet, type ScreenId } from '../state/WalletContext';
import { apiClient } from '../services/apiClient';
import { emitWalletRefresh, useFiatSupport } from '../hooks/useWalletData';
import {
  formatTokenPrice,
  formatUserError,
  getAddressForNetwork,
} from '../utils/presentation';
import { PageHeader } from '../components/layout/PagePrimitives';
import { EmptyState, ErrorState, LoadingState } from '../components/ui/States';
import { StatusBadge } from '../components/ui/StatusBadge';
import { FormField, NetworkSelector } from '../components/ui/FormField';
import { ConfirmationDialog } from '../components/ui/ConfirmationDialog';
import { ResponsiveTable, type ResponsiveColumn } from '../components/ui/ResponsiveTable';
import { StatusBanner } from '../components/StatusBanner';

function TradeSubNav({ active }: { active: ScreenId }) {
  const { setScreen } = useWallet();
  const normalizedActive = active === 'trading' ? 'swap' : active;
  const tabs: Array<{ id: ScreenId; label: string }> = [
    { id: 'swap', label: 'Swap' },
    { id: 'bridge', label: 'Bridge' },
    { id: 'market', label: 'Markets' },
  ];

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 18 }}>
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          className={`btn btn-sm ${normalizedActive === tab.id ? 'btn-primary' : ''}`}
          onClick={() => setScreen(tab.id)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

export function MarketScreen() {
  const { watchlist, toggleWatchlist, setSelectedCoinId, setScreen, goBack, authUser } = useWallet();
  const [coins, setCoins] = useState<MarketCoin[]>([]);
  const [trending, setTrending] = useState<TrendingCoin[]>([]);
  const [alerts, setAlerts] = useState<PriceAlertRule[]>([]);
  const [query, setQuery] = useState('');
  const [onlyWatchlist, setOnlyWatchlist] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadMarket = async () => {
    setLoading(true);
    setError(null);
    try {
      const [mRes, tRes, aRes] = await Promise.all([
        apiClient.getTopMarkets(1, 50),
        apiClient.getTrendingCoins(),
        authUser ? apiClient.listPriceAlerts().catch(() => ({ alerts: [] })) : Promise.resolve({ alerts: [] }),
      ]);
      if (mRes.data) {
        setCoins(mRes.data);
      } else if (mRes.status !== 'ok') {
        setError(formatUserError(mRes.message ?? 'Market prices temporarily unavailable.'));
      }
      if (tRes.data) setTrending(tRes.data);
      setAlerts(aRes.alerts ?? []);
    } catch (err) {
      setError(formatUserError(err, 'Unable to load market data.'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadMarket();
    if (typeof window === 'undefined') return;
    const timerId = window.setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        void loadMarket();
      }
    }, 45_000);
    return () => window.clearInterval(timerId);
  }, [authUser?.id]);

  const filtered = coins.filter((c) => {
    if (onlyWatchlist && !watchlist.includes(c.id)) return false;
    if (!query.trim()) return true;
    const q = query.toLowerCase();
    return c.name.toLowerCase().includes(q) || c.symbol.toLowerCase().includes(q);
  });

  const columns: ResponsiveColumn<MarketCoin>[] = [
    {
      key: 'fav',
      header: '',
      render: (c) => (
        <button
          type="button"
          aria-label={watchlist.includes(c.id) ? `Remove ${c.symbol} from watchlist` : `Add ${c.symbol} to watchlist`}
          style={{
            border: 'none',
            background: 'transparent',
            cursor: 'pointer',
            color: watchlist.includes(c.id) ? 'var(--warning)' : 'var(--text-muted)',
            fontSize: 16,
            padding: 4,
          }}
          onClick={(e) => {
            e.stopPropagation();
            toggleWatchlist(c.id);
          }}
        >
          {watchlist.includes(c.id) ? '★' : '☆'}
        </button>
      ),
    },
    {
      key: 'rank',
      header: '#',
      render: (c) => <span style={{ color: 'var(--text-muted)' }}>{c.marketCapRank ?? '—'}</span>,
    },
    {
      key: 'coin',
      header: 'Asset',
      render: (c) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {c.image && <img src={c.image} alt={c.symbol} width={22} height={22} style={{ borderRadius: 999 }} />}
          <div>
            <strong>{c.name}</strong>{' '}
            <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>{c.symbol}</span>
          </div>
        </div>
      ),
    },
    {
      key: 'usd',
      header: 'Price (USD)',
      align: 'right',
      render: (c) => <span className="mono">{formatTokenPrice(c.currentPriceUsd, 'USD')}</span>,
    },
    {
      key: 'inr',
      header: 'Price (INR)',
      align: 'right',
      render: (c) => <span className="mono">{formatTokenPrice(c.currentPriceInr, 'INR')}</span>,
    },
    {
      key: 'change',
      header: '24h %',
      align: 'right',
      render: (c) =>
        c.priceChangePercentage24h !== null ? (
          <span
            className="mono"
            style={{
              color: c.priceChangePercentage24h >= 0 ? 'var(--success)' : 'var(--danger)',
              fontWeight: 600,
            }}
          >
            {c.priceChangePercentage24h >= 0 ? '+' : ''}
            {c.priceChangePercentage24h.toFixed(2)}%
          </span>
        ) : (
          '—'
        ),
    },
    {
      key: 'mcap',
      header: 'Market Cap',
      align: 'right',
      render: (c) => (
        <span className="mono">
          {c.marketCapUsd !== null ? `$${(c.marketCapUsd / 1e9).toFixed(2)}B` : '—'}
        </span>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        title="Markets"
        subtitle="Track live prices, 24h changes, and your watchlist."
        onBack={() => (goBack ? goBack('home') : setScreen('home'))}
        backLabel="Back"
      />
      <TradeSubNav active="market" />

      {error && (
        <div style={{ marginBottom: 16 }}>
          <ErrorState message={error} onRetry={loadMarket} />
        </div>
      )}

      {trending.length > 0 && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 10 }}>Trending</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {trending.slice(0, 8).map((t) => (
              <button
                key={t.id}
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setSelectedCoinId(t.id);
                  setScreen('asset-details');
                }}
              >
                {t.thumb && (
                  <img src={t.thumb} alt={t.symbol} width={16} height={16} style={{ borderRadius: 999 }} />
                )}
                <span>{t.symbol}</span>
                {t.marketCapRank && <span style={{ color: 'var(--text-muted)' }}>#{t.marketCapRank}</span>}
              </button>
            ))}
          </div>
        </div>
      )}

      {alerts.length > 0 && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 10 }}>Your Price Alerts</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {alerts.map((a) => (
              <span key={a.id} className="badge badge-info">
                {a.symbol} {a.condition} ${a.targetPriceUsd} {a.triggeredAt ? '(Triggered)' : ''}
                <button
                  type="button"
                  aria-label={`Delete alert for ${a.symbol}`}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: 'inherit',
                    cursor: 'pointer',
                    fontWeight: 700,
                    padding: '0 2px',
                  }}
                  onClick={() => apiClient.deletePriceAlert(a.id).then(loadMarket).catch(() => undefined)}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="card">
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginBottom: 16 }}>
          <input
            className="input"
            style={{ flex: 1, minWidth: 200 }}
            placeholder="Search by coin name or symbol..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button
            type="button"
            className={`btn ${onlyWatchlist ? 'btn-primary' : ''}`}
            onClick={() => setOnlyWatchlist((v) => !v)}
          >
            <Star size={15} /> Watchlist ({watchlist.length})
          </button>
        </div>

        {loading && coins.length === 0 ? (
          <LoadingState title="Loading live market prices..." rows={6} />
        ) : filtered.length === 0 ? (
          <EmptyState
            title="No matching assets"
            description={
              onlyWatchlist
                ? 'No coins in your watchlist match the current search.'
                : 'Live market prices are currently unavailable.'
            }
          />
        ) : (
          <ResponsiveTable
            rows={filtered}
            columns={columns}
            getKey={(c) => c.id}
            onRowClick={(c) => {
              setSelectedCoinId(c.id);
              setScreen('asset-details');
            }}
            renderMobileCard={(c) => (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                  {c.image && <img src={c.image} alt={c.symbol} width={28} height={28} style={{ borderRadius: 999 }} />}
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 14 }}>
                      {c.name} <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>{c.symbol}</span>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      Rank #{c.marketCapRank ?? '—'}
                    </div>
                  </div>
                </div>
                <div style={{ textAlign: 'right', flexShrink: 0 }}>
                  <div className="mono" style={{ fontWeight: 600, fontSize: 14 }}>
                    {formatTokenPrice(c.currentPriceUsd, 'USD')}
                  </div>
                  <div
                    className="mono"
                    style={{
                      fontSize: 12,
                      color: (c.priceChangePercentage24h ?? 0) >= 0 ? 'var(--success)' : 'var(--danger)',
                    }}
                  >
                    {c.priceChangePercentage24h !== null
                      ? `${c.priceChangePercentage24h >= 0 ? '+' : ''}${c.priceChangePercentage24h.toFixed(2)}%`
                      : '—'}
                  </div>
                </div>
              </div>
            )}
          />
        )}
      </div>
    </div>
  );
}

export function TradingScreen() {
  return <SwapScreen />;
}

const ALL_SWAP_NETWORK_IDS: NetworkId[] = [...TESTNET_NETWORK_IDS, ...MAINNET_NETWORK_IDS];
const QUOTE_MAX_AGE_MS = 30_000;
let cachedSwapCapabilities: SwapNetworkCapability[] | null = null;
const cachedSwapTokensByNet = new Map<
  NetworkId,
  Array<{ address: string; symbol: string; name: string; decimals: number; isNative: boolean }>
>();

export function isSwapQuoteExpired(fetchedAtIso?: string | null, nowMs = Date.now()): boolean {
  if (!fetchedAtIso) return true;
  const parsed = Date.parse(fetchedAtIso);
  if (!Number.isFinite(parsed)) return true;
  return nowMs - parsed > QUOTE_MAX_AGE_MS;
}

export function SwapScreen() {
  const wallet = useWallet();
  const { activeAccount, activeAccountIndex, activeMnemonic, goBack, setScreen, selectedNetworkId } =
    wallet;
  const customTokens = wallet.customTokens ?? [];
  const [networkId, setNetworkId] = useState<NetworkId>(() =>
    SUPPORTED_NETWORKS[selectedNetworkId]?.isTestnet ? selectedNetworkId : 'sepolia'
  );
  const [swapCapabilities, setSwapCapabilities] = useState<SwapNetworkCapability[]>(
    () => cachedSwapCapabilities ?? []
  );
  const [backendTokens, setBackendTokens] = useState<
    Array<{ address: string; symbol: string; name: string; decimals: number; isNative: boolean }>
  >(() => cachedSwapTokensByNet.get(SUPPORTED_NETWORKS[selectedNetworkId]?.isTestnet ? selectedNetworkId : 'sepolia') ?? []);
  const [sellToken, setSellToken] = useState('native');
  const [buyToken, setBuyToken] = useState('0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238');
  const [sellAmountBaseUnits, setSellAmountBaseUnits] = useState('100000000000000000');
  const [slippageBps, setSlippageBps] = useState(50);
  const [loadingQuote, setLoadingQuote] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [quoteStatus, setQuoteStatus] = useState<{ status: string; message?: string; quote: SwapQuote | null } | null>(null);
  const [quoteNowMs, setQuoteNowMs] = useState(() => Date.now());
  const [txResult, setTxResult] = useState<{ tone: 'ok' | 'danger' | 'info'; message: string } | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const quoteAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    let active = true;
    apiClient
      .getSwapNetworks()
      .then((res) => {
        if (!active) return;
        const nets = res.networks ?? [];
        cachedSwapCapabilities = nets;
        setSwapCapabilities(nets);
      })
      .catch(() => {
        if (active && !cachedSwapCapabilities) setSwapCapabilities([]);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const cached = cachedSwapTokensByNet.get(networkId);
    if (cached) {
      setBackendTokens(cached);
    }
    apiClient
      .getSwapTokens(networkId)
      .then((res) => {
        if (!active) return;
        const toks = res.tokens ?? [];
        cachedSwapTokensByNet.set(networkId, toks);
        setBackendTokens(toks);
      })
      .catch(() => {
        if (active && !cached) setBackendTokens([]);
      });
    return () => {
      active = false;
    };
  }, [networkId]);

  const tokensForNet = useMemo(() => {
    const byAddr = new Map<
      string,
      { address: string; symbol: string; name: string; decimals: number; isNative: boolean }
    >();
    const fromBackendOrKnown =
      backendTokens.length > 0
        ? backendTokens
        : WELL_KNOWN_TOKENS.filter((t) => t.networkId === networkId).map((t) => ({
            address: t.address,
            symbol: t.symbol,
            name: t.name,
            decimals: t.decimals,
            isNative: false,
          }));

    for (const t of fromBackendOrKnown) {
      if (t.isNative) continue;
      byAddr.set(t.address.toLowerCase(), t);
    }
    for (const ct of customTokens) {
      if (ct.networkId !== networkId) continue;
      const key = ct.contractAddress.toLowerCase();
      if (!byAddr.has(key)) {
        byAddr.set(key, {
          address: ct.contractAddress,
          symbol: ct.symbol,
          name: ct.name,
          decimals: ct.decimals,
          isNative: false,
        });
      }
    }
    return Array.from(byAddr.values());
  }, [backendTokens, customTokens, networkId]);

  const net = SUPPORTED_NETWORKS[networkId];
  const takerAddress = getAddressForNetwork(activeAccount, networkId);
  const netCapability = swapCapabilities.find((c) => c.networkId === networkId);

  const quoteExpired = Boolean(
    quoteStatus?.quote && isSwapQuoteExpired(quoteStatus.quote.fetchedAt, quoteNowMs)
  );

  useEffect(() => {
    if (!quoteStatus?.quote) return;
    const timer = setInterval(() => setQuoteNowMs(Date.now()), 5_000);
    return () => clearInterval(timer);
  }, [quoteStatus?.quote]);

  useEffect(() => {
    return () => {
      quoteAbortRef.current?.abort();
    };
  }, []);

  const fetchQuote = async () => {
    if (!takerAddress || !sellAmountBaseUnits.trim() || !buyToken.trim()) return;
    quoteAbortRef.current?.abort();
    const controller = new AbortController();
    quoteAbortRef.current = controller;

    setTxResult(null);
    setQuoteError(null);
    setLoadingQuote(true);
    try {
      const res = await apiClient.getSwapQuote(
        {
          networkId,
          sellToken,
          buyToken,
          sellAmountBaseUnits,
          takerAddress,
          slippageBps,
        },
        controller.signal
      );
      if (controller.signal.aborted) return;
      setQuoteNowMs(Date.now());
      if (res.status === 'ok' && res.data) {
        setQuoteStatus({
          status: res.status,
          message: res.message,
          quote: res.data,
        });
      } else {
        setQuoteStatus((prev) =>
          prev?.quote && !isSwapQuoteExpired(prev.quote.fetchedAt)
            ? {
                status: res.status,
                message: res.message,
                quote: prev.quote,
              }
            : {
                status: res.status,
                message: res.message,
                quote: res.data,
              }
        );
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError' || controller.signal.aborted) {
        return;
      }
      // Keep previously valid non-expired quote visible while surfacing error
      setQuoteStatus((prev) =>
        prev?.quote && !isSwapQuoteExpired(prev.quote.fetchedAt) ? prev : null
      );
      setQuoteError(formatUserError(err, 'Unable to fetch swap quote.'));
    } finally {
      if (quoteAbortRef.current === controller) {
        setLoadingQuote(false);
      }
    }
  };

  // Debounce automatic quote refresh when an active quote matches the same network and parameters change
  useEffect(() => {
    if (!quoteStatus?.quote || quoteStatus.quote.networkId !== networkId) return;
    const sameInputs =
      quoteStatus.quote.sellAmountBaseUnits === sellAmountBaseUnits &&
      quoteStatus.quote.sellToken.toLowerCase() === sellToken.toLowerCase() &&
      quoteStatus.quote.buyToken.toLowerCase() === buyToken.toLowerCase();
    if (sameInputs && !isSwapQuoteExpired(quoteStatus.quote.fetchedAt)) {
      return;
    }
    const timer = setTimeout(() => {
      void fetchQuote();
    }, 450);
    return () => clearTimeout(timer);
  }, [networkId, sellToken, buyToken, sellAmountBaseUnits, slippageBps]);

  const approveSellToken = async () => {
    if (!quoteStatus?.quote?.allowanceTarget || !activeMnemonic || !net.chainId || sellToken === 'native') {
      return;
    }
    setSubmitting(true);
    try {
      const built = await apiClient.buildSwapApprovalTx({
        networkId,
        tokenAddress: sellToken,
        spenderAddress: quoteStatus.quote.allowanceTarget,
        amountBaseUnits: sellAmountBaseUnits,
      } as any);
      const prep = await apiClient.prepareEvmTx(networkId, {
        from: takerAddress,
        to: built.approvalTx.to,
        amountFormatted: '0',
      });
      const signed = await signEvmTransaction(activeMnemonic, activeAccountIndex, {
        chainId: net.chainId,
        to: built.approvalTx.to as `0x${string}`,
        value: 0n,
        data: built.approvalTx.data as `0x${string}`,
        nonce: Number(prep.unsignedTx.nonce),
        gas: BigInt(prep.unsignedTx.gas),
        maxFeePerGas: prep.unsignedTx.maxFeePerGas ? BigInt(prep.unsignedTx.maxFeePerGas) : undefined,
        maxPriorityFeePerGas: prep.unsignedTx.maxPriorityFeePerGas ? BigInt(prep.unsignedTx.maxPriorityFeePerGas) : undefined,
        gasPrice: prep.unsignedTx.gasPrice ? BigInt(prep.unsignedTx.gasPrice) : undefined,
      });
      const bc = await apiClient.broadcastTransaction(networkId, signed, takerAddress, {
        toAddress: quoteStatus.quote.allowanceTarget,
        amount: '0',
        txType: 'approval',
      });
      if (bc.status === 'ok') {
        setTxResult({ tone: 'ok', message: `Approval submitted (${bc.data?.txHash})` });
        emitWalletRefresh({ reason: 'tx_submitted', networkId });
      } else {
        setTxResult({ tone: 'danger', message: formatUserError(bc.message ?? 'Approval failed') });
      }
    } catch (err) {
      setTxResult({ tone: 'danger', message: formatUserError(err, 'Token approval failed.') });
    } finally {
      setSubmitting(false);
    }
  };

  const executeSwap = async () => {
    if (!quoteStatus?.quote || !activeMnemonic) return;
    const q = quoteStatus.quote;
    setConfirmOpen(false);
    setSubmitting(true);
    try {
      if (net.family === 'solana') {
        const b64 = String(q.transactionPayload.serializedTransactionBase64 ?? '');
        const signed = signSolanaSerializedTransaction(activeMnemonic, activeAccountIndex, b64);
        const bc = await apiClient.broadcastTransaction(networkId, signed, takerAddress, {
          toAddress: takerAddress,
          txType: 'swap',
        });
        if (bc.status === 'ok') {
          setTxResult({ tone: 'ok', message: `Swap submitted (${bc.data?.txHash})` });
          emitWalletRefresh({ reason: 'tx_submitted', networkId });
        } else {
          setTxResult({ tone: 'danger', message: formatUserError(bc.message ?? 'Swap failed') });
        }
        return;
      }

      if (net.family === 'evm' && net.chainId) {
        const prep = await apiClient.prepareEvmTx(networkId, {
          from: takerAddress,
          to: q.transactionPayload.to,
          amountFormatted: '0',
        });
        const signed = await signEvmTransaction(activeMnemonic, activeAccountIndex, {
          chainId: net.chainId,
          to: q.transactionPayload.to as `0x${string}`,
          value: BigInt(String(q.transactionPayload.value ?? '0')),
          data: q.transactionPayload.data as `0x${string}`,
          nonce: Number(prep.unsignedTx.nonce),
          gas: BigInt(String(q.transactionPayload.gas ?? prep.unsignedTx.gas)),
          maxFeePerGas: prep.unsignedTx.maxFeePerGas ? BigInt(prep.unsignedTx.maxFeePerGas) : undefined,
          maxPriorityFeePerGas: prep.unsignedTx.maxPriorityFeePerGas ? BigInt(prep.unsignedTx.maxPriorityFeePerGas) : undefined,
          gasPrice: prep.unsignedTx.gasPrice ? BigInt(prep.unsignedTx.gasPrice) : undefined,
        });
        const bc = await apiClient.broadcastTransaction(networkId, signed, takerAddress, {
          toAddress: String(q.transactionPayload.to ?? takerAddress),
          txType: 'swap',
        });
        if (bc.status === 'ok') {
          setTxResult({ tone: 'ok', message: `Swap submitted (${bc.data?.txHash})` });
          emitWalletRefresh({ reason: 'tx_submitted', networkId });
        } else {
          setTxResult({ tone: 'danger', message: formatUserError(bc.message ?? 'Swap failed') });
        }
      }
    } catch (err) {
      setTxResult({ tone: 'danger', message: formatUserError(err, 'Swap execution failed.') });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Token Swap"
        subtitle="Preview live quotes and approve swaps locally on your device."
        onBack={() => (goBack ? goBack('home') : setScreen('home'))}
        backLabel="Back"
      />
      <TradeSubNav active="swap" />

      <div className="card" style={{ maxWidth: 660 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <FormField label="Swap Network" htmlFor="swap-network">
            <select
              id="swap-network"
              className="select"
              value={networkId}
              onChange={(e) => {
                const next = e.target.value as NetworkId;
                setNetworkId(next);
                setSellToken('native');
                const firstTok = WELL_KNOWN_TOKENS.find((t) => t.networkId === next);
                setBuyToken(firstTok?.address ?? '');
                setQuoteStatus(null);
                setQuoteError(null);
                setTxResult(null);
              }}
            >
              {ALL_SWAP_NETWORK_IDS.map((id) => {
                const itemNet = SUPPORTED_NETWORKS[id];
                const cap = swapCapabilities.find((c) => c.networkId === id);
                const suffix = cap && !cap.supported ? ' — Unsupported' : '';
                return (
                  <option key={id} value={id}>
                    {itemNet.name} ({itemNet.isTestnet ? 'Testnet' : 'Mainnet'})
                    {suffix}
                  </option>
                );
              })}
            </select>
          </FormField>

          <div
            className="card-subtle"
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
              padding: '10px 12px',
              fontSize: 13,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <strong>{net.name}</strong>
              <StatusBadge tone={net.isTestnet ? 'warn' : 'neutral'}>
                {net.isTestnet ? 'Testnet' : 'Mainnet'}
              </StatusBadge>
              {netCapability && (
                <StatusBadge
                  tone={
                    !netCapability.supported || netCapability.mainnetBlocked
                      ? 'warn'
                      : netCapability.providerConfigured
                        ? 'ok'
                        : 'warn'
                  }
                >
                  {netCapability.mainnetBlocked
                    ? 'Mainnet Safety Locked'
                    : !netCapability.supported
                      ? 'Not Supported by Provider'
                      : netCapability.providerConfigured
                        ? netCapability.providerName
                        : 'Provider Key Required'}
                </StatusBadge>
              )}
            </div>
            {netCapability?.reason && (
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', width: '100%' }}>
                {netCapability.reason}
              </div>
            )}
          </div>

          {net.family === 'bitcoin' ? (
            <StatusBadge tone="warn">
              {net.name} does not support smart-contract token swaps. Select an EVM network or Solana.
            </StatusBadge>
          ) : net.id === 'solana-devnet' ? (
            <StatusBadge tone="warn">
              Jupiter Swap API v1 supports Solana Mainnet liquidity pools only and does not support Solana Devnet swaps.
            </StatusBadge>
          ) : (
            <>
              <FormField label="Sell Token (Contract address or 'native')" htmlFor="swap-sell-token">
                <input
                  id="swap-sell-token"
                  className="input mono"
                  value={sellToken}
                  onChange={(e) => setSellToken(e.target.value)}
                />
              </FormField>

              <FormField label="Buy Token Address" htmlFor="swap-buy-token">
                <input
                  id="swap-buy-token"
                  className="input mono"
                  value={buyToken}
                  onChange={(e) => setBuyToken(e.target.value)}
                />
                {tokensForNet.length > 0 && (
                  <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                    {tokensForNet.map((t) => (
                      <button
                        key={t.address}
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setBuyToken(t.address)}
                      >
                        {t.symbol}
                      </button>
                    ))}
                  </div>
                )}
              </FormField>

              <div className="grid-2">
                <FormField
                  label="Sell Amount (Smallest Unit)"
                  hint="Enter amount in base units (e.g. wei or lamports)"
                  htmlFor="swap-amount"
                >
                  <input
                    id="swap-amount"
                    className="input mono"
                    value={sellAmountBaseUnits}
                    onChange={(e) => setSellAmountBaseUnits(e.target.value)}
                  />
                </FormField>
                <FormField
                  label="Slippage Tolerance (bps)"
                  hint="50 bps = 0.50%"
                  htmlFor="swap-slippage"
                >
                  <input
                    id="swap-slippage"
                    className="input mono"
                    type="number"
                    value={slippageBps}
                    onChange={(e) => setSlippageBps(Number(e.target.value))}
                  />
                </FormField>
              </div>

              <button
                type="button"
                className="btn btn-primary"
                onClick={fetchQuote}
                disabled={loadingQuote || !takerAddress || Boolean(netCapability?.mainnetBlocked)}
              >
                {loadingQuote
                  ? 'Getting Quote...'
                  : netCapability?.mainnetBlocked
                    ? 'Mainnet Swaps Blocked (Testnet Mode)'
                    : 'Get Swap Quote'}
              </button>
            </>
          )}
        </div>

        {quoteError && (
          <div style={{ marginTop: 16 }}>
            <ErrorState message={quoteError} onRetry={fetchQuote} />
          </div>
        )}

        {quoteStatus && (
          <div style={{ marginTop: 16 }}>
            <StatusBanner status={quoteStatus.status} message={quoteStatus.message} />
            {quoteStatus.quote && (quoteError || (quoteStatus.status !== 'ok' && quoteStatus.status !== '')) && (
              <div style={{ marginBottom: 8 }}>
                <StatusBadge tone="warn">Showing last valid quote — provider refresh unavailable</StatusBadge>
              </div>
            )}
            {quoteStatus.quote && (
              <div className="card-subtle" style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
                <div>
                  <strong>Estimated Output (base units):</strong>{' '}
                  <span className="mono">{quoteStatus.quote.buyAmountBaseUnits}</span>
                </div>
                <div>
                  <strong>Minimum Received:</strong>{' '}
                  <span className="mono">{quoteStatus.quote.minBuyAmountBaseUnits}</span>
                </div>
                <div>
                  <strong>Price Impact:</strong> {quoteStatus.quote.priceImpactPct ?? 'N/A'}
                </div>
                <div>
                  <strong>Estimated Fee:</strong> {quoteStatus.quote.estimatedGas ?? 'Included in transaction'}
                </div>
                <div>
                  <strong>ELIX WALLET Platform Fee:</strong>{' '}
                  {(() => {
                    const fee = calculatePlatformFee({
                      networkId,
                      operationType: 'swap',
                      amountBaseUnits: '0',
                      assetDecimals: 18,
                      assetSymbol: net.nativeSymbol,
                    });
                    return fee.applied ? `${fee.feeFormatted} ${fee.feeAsset}` : '0 (Disabled by default)';
                  })()}
                </div>
                {quoteStatus.quote.allowanceTarget && sellToken !== 'native' && (
                  <div style={{ marginTop: 4 }}>
                    <StatusBadge tone="warn">Token approval required before swapping</StatusBadge>
                    <div style={{ marginTop: 8 }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={submitting}
                        onClick={approveSellToken}
                      >
                        Approve Exact Allowance
                      </button>
                    </div>
                  </div>
                )}
                <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  {quoteExpired && (
                    <StatusBadge tone="warn">Quote expired — refresh before confirming</StatusBadge>
                  )}
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={submitting || quoteExpired || loadingQuote}
                    onClick={() => setConfirmOpen(true)}
                  >
                    {quoteExpired ? 'Quote Expired' : 'Review & Confirm Swap'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {txResult && (
          <div style={{ marginTop: 14 }}>
            <StatusBadge tone={txResult.tone}>{txResult.message}</StatusBadge>
          </div>
        )}
      </div>

      <ConfirmationDialog
        open={confirmOpen && Boolean(quoteStatus?.quote)}
        title="Confirm Swap"
        description={`Review your swap details on ${net.name}. Signing happens locally on your device.`}
        details={
          quoteStatus?.quote
            ? [
                { label: 'Network', value: net.name },
                { label: 'Estimated Output', value: quoteStatus.quote.buyAmountBaseUnits },
                { label: 'Minimum Received', value: quoteStatus.quote.minBuyAmountBaseUnits },
                { label: 'ELIX WALLET Platform Fee', value: '0 (Disabled by default)' },
              ]
            : []
        }
        confirmLabel="Sign & Submit Swap"
        busy={submitting}
        onConfirm={executeSwap}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}

export function BridgeScreen() {
  const { activeAccount, activeAccountIndex, activeMnemonic, goBack, setScreen } = useWallet();
  const [fromNetworkId, setFromNetworkId] = useState<NetworkId>('ethereum');
  const [toNetworkId, setToNetworkId] = useState<NetworkId>('arbitrum');
  const [fromTokenAddress, setFromTokenAddress] = useState('0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48');
  const [toTokenAddress, setToTokenAddress] = useState('0xaf88d065e77c8cC2239327C5EDb3A432268e5831');
  const [fromAmountBaseUnits, setFromAmountBaseUnits] = useState('10000000');
  const [loadingQuote, setLoadingQuote] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [quoteRes, setQuoteRes] = useState<{ status: string; message?: string; quote: BridgeQuote | null } | null>(null);
  const [txMsg, setTxMsg] = useState<{ tone: 'ok' | 'danger'; message: string } | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const fetchBridgeQuote = async () => {
    setTxMsg(null);
    setQuoteError(null);
    setLoadingQuote(true);
    const addr = activeAccount?.evmAddress ?? '';
    try {
      const res = await apiClient.getBridgeQuote({
        fromNetworkId,
        toNetworkId,
        fromTokenAddress,
        toTokenAddress,
        fromAmountBaseUnits,
        fromAddress: addr,
        toAddress: addr,
        slippage: 0.005,
      });
      setQuoteRes({ status: res.status, message: res.message, quote: res.data });
    } catch (err) {
      setQuoteRes(null);
      setQuoteError(formatUserError(err, 'Unable to fetch bridge quote.'));
    } finally {
      setLoadingQuote(false);
    }
  };

  const signAndBridge = async () => {
    const q = quoteRes?.quote;
    if (!q?.transactionRequest || !activeMnemonic || !activeAccount) return;
    setConfirmOpen(false);
    setSubmitting(true);
    try {
      const prep = await apiClient.prepareEvmTx(fromNetworkId, {
        from: activeAccount.evmAddress,
        to: q.transactionRequest.to,
        amountFormatted: '0',
      });
      const signed = await signEvmTransaction(activeMnemonic, activeAccountIndex, {
        chainId: q.transactionRequest.chainId,
        to: q.transactionRequest.to as `0x${string}`,
        value: BigInt(q.transactionRequest.value || '0'),
        data: q.transactionRequest.data as `0x${string}`,
        nonce: Number(prep.unsignedTx.nonce),
        gas: BigInt(q.transactionRequest.gasLimit || prep.unsignedTx.gas),
        maxFeePerGas: prep.unsignedTx.maxFeePerGas ? BigInt(prep.unsignedTx.maxFeePerGas) : undefined,
        maxPriorityFeePerGas: prep.unsignedTx.maxPriorityFeePerGas ? BigInt(prep.unsignedTx.maxPriorityFeePerGas) : undefined,
        gasPrice: prep.unsignedTx.gasPrice ? BigInt(prep.unsignedTx.gasPrice) : undefined,
      });
      const bc = await apiClient.broadcastTransaction(fromNetworkId, signed, activeAccount.evmAddress);
      setTxMsg(
        bc.status === 'ok'
          ? { tone: 'ok', message: `Bridge submitted (${bc.data?.txHash})` }
          : { tone: 'danger', message: formatUserError(bc.message ?? 'Bridge failed') }
      );
    } catch (err) {
      setTxMsg({ tone: 'danger', message: formatUserError(err, 'Bridge transaction failed.') });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Cross-Chain Bridge"
        subtitle="Transfer tokens between supported EVM networks."
        onBack={() => (goBack ? goBack('home') : setScreen('home'))}
        backLabel="Back"
      />
      <TradeSubNav active="bridge" />

      <div className="card" style={{ maxWidth: 660 }}>
        <div className="grid-2" style={{ marginBottom: 14 }}>
          <NetworkSelector
            id="bridge-from-net"
            label="Source Network"
            value={fromNetworkId}
            networks={EVM_MAINNET_IDS}
            onChange={setFromNetworkId}
          />
          <NetworkSelector
            id="bridge-to-net"
            label="Destination Network"
            value={toNetworkId}
            networks={EVM_MAINNET_IDS}
            onChange={setToNetworkId}
          />
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <FormField label="Source Token Address" htmlFor="bridge-from-token">
            <input
              id="bridge-from-token"
              className="input mono"
              value={fromTokenAddress}
              onChange={(e) => setFromTokenAddress(e.target.value)}
            />
          </FormField>
          <FormField label="Destination Token Address" htmlFor="bridge-to-token">
            <input
              id="bridge-to-token"
              className="input mono"
              value={toTokenAddress}
              onChange={(e) => setToTokenAddress(e.target.value)}
            />
          </FormField>
          <FormField label="Amount (Smallest Unit)" htmlFor="bridge-amount">
            <input
              id="bridge-amount"
              className="input mono"
              value={fromAmountBaseUnits}
              onChange={(e) => setFromAmountBaseUnits(e.target.value)}
            />
          </FormField>
          <button
            type="button"
            className="btn btn-primary"
            disabled={loadingQuote || !activeAccount}
            onClick={fetchBridgeQuote}
          >
            {loadingQuote ? 'Getting Quote...' : 'Get Bridge Quote'}
          </button>
        </div>

        {quoteError && (
          <div style={{ marginTop: 16 }}>
            <ErrorState message={quoteError} onRetry={fetchBridgeQuote} />
          </div>
        )}

        {quoteRes && (
          <div style={{ marginTop: 16 }}>
            <StatusBanner status={quoteRes.status} message={quoteRes.message} />
            {quoteRes.quote && (
              <div className="card-subtle" style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
                <div>
                  <strong>Estimated Received:</strong>{' '}
                  <span className="mono">{quoteRes.quote.toAmountBaseUnits}</span>
                </div>
                <div>
                  <strong>Minimum Received:</strong>{' '}
                  <span className="mono">{quoteRes.quote.toAmountMinBaseUnits}</span>
                </div>
                <div>
                  <strong>Estimated Arrival:</strong> ~{Math.ceil(quoteRes.quote.estimatedDurationSeconds / 60)} min
                </div>
                <div>
                  <strong>Bridge Fee / Gas:</strong> ${quoteRes.quote.feeCostsUsd} / ${quoteRes.quote.gasCostsUsd}
                </div>
                {quoteRes.quote.transactionRequest && (
                  <div style={{ marginTop: 6 }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={submitting}
                      onClick={() => setConfirmOpen(true)}
                    >
                      Review & Confirm Bridge
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {txMsg && (
          <div style={{ marginTop: 12 }}>
            <StatusBadge tone={txMsg.tone}>{txMsg.message}</StatusBadge>
          </div>
        )}
      </div>

      <ConfirmationDialog
        open={confirmOpen && Boolean(quoteRes?.quote)}
        title="Confirm Cross-Chain Bridge"
        description={`Bridge assets from ${SUPPORTED_NETWORKS[fromNetworkId].name} to ${SUPPORTED_NETWORKS[toNetworkId].name}.`}
        details={
          quoteRes?.quote
            ? [
                { label: 'Estimated Received', value: quoteRes.quote.toAmountBaseUnits },
                { label: 'Minimum Received', value: quoteRes.quote.toAmountMinBaseUnits },
                {
                  label: 'Estimated Time',
                  value: `~${Math.ceil(quoteRes.quote.estimatedDurationSeconds / 60)} min`,
                },
              ]
            : []
        }
        confirmLabel="Sign & Execute Bridge"
        busy={submitting}
        onConfirm={signAndBridge}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}

function FiatRampView({ mode }: { mode: 'buy' | 'sell' }) {
  const { activeAccount, goBack, setScreen } = useWallet();
  const [provider, setProvider] = useState<'transak' | 'moonpay'>('transak');
  const [fiatCurrency, setFiatCurrency] = useState<'USD' | 'INR'>('INR');
  const [amount, setAmount] = useState('5000');
  const [networkId, setNetworkId] = useState<NetworkId>('ethereum');
  const [session, setSession] = useState<FiatRampInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { capabilities } = useFiatSupport();

  const net = SUPPORTED_NETWORKS[networkId];
  const walletAddress = getAddressForNetwork(activeAccount, networkId);
  const providerCap = capabilities?.[provider];

  const createSession = async () => {
    setError(null);
    setLoading(true);
    try {
      const res = await apiClient.createFiatSession({
        mode,
        provider,
        fiatCurrency,
        fiatAmount: mode === 'buy' ? Number(amount) : undefined,
        cryptoAmount: mode === 'sell' ? Number(amount) : undefined,
        cryptoCurrency: net.nativeSymbol,
        networkId,
        walletAddress,
      });
      setSession(res);
    } catch (err) {
      setError(formatUserError(err, 'Unable to start checkout session.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div>
      <PageHeader
        title={mode === 'buy' ? 'Buy Crypto' : 'Sell Crypto'}
        subtitle={
          mode === 'buy'
            ? 'Purchase supported assets with local currency via regulated checkout partners.'
            : 'Convert supported crypto back to local currency.'
        }
        onBack={() => (goBack ? goBack('home') : setScreen('home'))}
        backLabel="Back"
      />

      <div className="card" style={{ maxWidth: 660 }}>
        <div className="grid-2" style={{ marginBottom: 14 }}>
          <FormField label="Checkout Partner" htmlFor="fiat-provider">
            <select
              id="fiat-provider"
              className="select"
              value={provider}
              onChange={(e) => setProvider(e.target.value as 'transak' | 'moonpay')}
            >
              <option value="transak">Transak (INR / UPI / Card)</option>
              <option value="moonpay">MoonPay (USD / EUR / GBP)</option>
            </select>
          </FormField>
          <FormField label="Fiat Currency" htmlFor="fiat-currency">
            <select
              id="fiat-currency"
              className="select"
              value={fiatCurrency}
              onChange={(e) => setFiatCurrency(e.target.value as 'USD' | 'INR')}
            >
              <option value="INR">INR (Indian Rupee)</option>
              <option value="USD">USD (US Dollar)</option>
            </select>
          </FormField>
        </div>

        <div className="grid-2" style={{ marginBottom: 14 }}>
          <NetworkSelector
            id="fiat-network"
            label="Asset & Network"
            value={networkId}
            networks={['ethereum', 'bsc', 'polygon', 'arbitrum', 'optimism', 'avalanche', 'bitcoin', 'solana']}
            onChange={setNetworkId}
          />
          <FormField
            label={mode === 'buy' ? `Amount (${fiatCurrency})` : `Amount (${net.nativeSymbol})`}
            htmlFor="fiat-amount"
          >
            <input
              id="fiat-amount"
              className="input mono"
              type="number"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </FormField>
        </div>

        {providerCap && (
          <div className="card-subtle" style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 14, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div><strong>Identity Verification:</strong> {providerCap.kycRequired ? 'Required by partner' : 'Not required'}</div>
            <div><strong>Payment Methods:</strong> {providerCap.paymentMethods.join(', ')}</div>
            <div><strong>Partner Fees:</strong> {providerCap.feeSummary}</div>
          </div>
        )}

        <button
          type="button"
          className="btn btn-primary"
          disabled={loading || !walletAddress}
          onClick={createSession}
        >
          {loading
            ? 'Preparing Session...'
            : `Continue to ${provider === 'transak' ? 'Transak' : 'MoonPay'}`}
        </button>

        {error && (
          <div style={{ marginTop: 14 }}>
            <ErrorState message={error} onRetry={createSession} />
          </div>
        )}

        {session && (
          <div style={{ marginTop: 14 }}>
            <StatusBanner
              status={session.configured ? 'ok' : 'api_not_configured'}
              message={
                session.configured
                  ? session.message
                  : 'This checkout option is not currently enabled.'
              }
            />
            {session.widgetUrl && (
              <a className="btn btn-primary" href={session.widgetUrl} target="_blank" rel="noreferrer">
                Open Partner Checkout →
              </a>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function BuyCryptoScreen() {
  return <FiatRampView mode="buy" />;
}

export function SellCryptoScreen() {
  return <FiatRampView mode="sell" />;
}
