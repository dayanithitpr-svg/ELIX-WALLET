import React, { useEffect, useState } from 'react';
import {
  SUPPORTED_NETWORKS,
  type MarketChartPoint,
  type PortfolioSummary,
} from '@wallet/shared';
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  RefreshCw,
  CreditCard,
  GitBranch,
} from 'lucide-react';
import { useWallet } from '../state/WalletContext';
import { apiClient } from '../services/apiClient';
import { StatusBanner } from '../components/StatusBanner';
import { PriceChart } from '../components/PriceChart';

export function usePortfolioData() {
  const { activeAccount, includeTestnets } = useWallet();
  const [data, setData] = useState<PortfolioSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    if (!activeAccount) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getPortfolioSummary({
        evmAddress: activeAccount.evmAddress,
        bitcoinAddress: activeAccount.bitcoinAddress,
        solanaAddress: activeAccount.solanaAddress,
        bitcoinTestnetAddress: activeAccount.bitcoinTestnetAddress,
        includeTestnets,
      });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load portfolio');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    refresh();
  }, [activeAccount?.evmAddress, includeTestnets]);

  return { data, loading, error, refresh };
}

export function HomeDashboardScreen() {
  const {
    activeAccount,
    fiatCurrency,
    setScreen,
    setSelectedCoinId,
  } = useWallet();
  const { data, loading, error, refresh } = usePortfolioData();

  const formattedTotal =
    data === null
      ? 'Loading...'
      : fiatCurrency === 'INR'
        ? data.totalValueInr !== null
          ? `₹${data.totalValueInr.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
          : 'Data Unavailable'
        : data.totalValueUsd !== null
          ? `$${data.totalValueUsd.toLocaleString('en-US', { maximumFractionDigits: 2 })}`
          : 'Data Unavailable';

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 24 }}>ELIX WALLET Dashboard</h1>
          <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
            {activeAccount?.label} · One Wallet. Multiple Chains. Complete Control.
          </div>
        </div>
        <button className="btn" onClick={refresh} disabled={loading}>
          <RefreshCw size={15} /> {loading ? 'Refreshing...' : 'Refresh On-Chain'}
        </button>
      </div>

      {error && <StatusBanner status="data_unavailable" message={error} />}
      {data && (
        <StatusBanner
          status={data.priceDataStatus}
          provider={data.priceProvider}
          lastUpdated={data.lastUpdated}
        />
      )}

      <div style={{ marginBottom: 18 }}>
        <div className="card">
          <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
            Total Multi-Chain Portfolio ({fiatCurrency})
          </div>
          <div style={{ fontSize: 34, fontWeight: 700, margin: '8px 0 14px' }}>{formattedTotal}</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button className="btn btn-primary" onClick={() => setScreen('send')}>
              <ArrowUpRight size={15} /> Send
            </button>
            <button className="btn" onClick={() => setScreen('receive')}>
              <ArrowDownLeft size={15} /> Receive
            </button>
            <button className="btn" onClick={() => setScreen('swap')}>
              <ArrowLeftRight size={15} /> Swap
            </button>
            <button className="btn" onClick={() => setScreen('bridge')}>
              <GitBranch size={15} /> Bridge
            </button>
            <button className="btn" onClick={() => setScreen('buy')}>
              <CreditCard size={15} /> Buy
            </button>
          </div>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 18 }}>
        <h3 style={{ marginTop: 0 }}>Connected Network Status (All 8 Mainnets)</h3>
        <div className="grid-3">
          {(data?.networkStatuses ?? []).map((ns) => {
            const net = SUPPORTED_NETWORKS[ns.networkId];
            return (
              <div
                key={ns.networkId}
                style={{
                  padding: 12,
                  borderRadius: 12,
                  border: '1px solid var(--border)',
                  background: 'var(--bg-primary)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                  <strong>{net?.shortName ?? ns.networkId}</strong>
                  <span
                    className={`badge ${
                      ns.status === 'ok'
                        ? 'badge-ok'
                        : ns.status === 'api_not_configured'
                          ? 'badge-warn'
                          : 'badge-danger'
                    }`}
                  >
                    {ns.status === 'ok'
                      ? 'Connected'
                      : ns.status === 'api_not_configured'
                        ? 'API Not Configured'
                        : 'Unavailable'}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{ns.provider}</div>
                {ns.message && (
                  <div style={{ fontSize: 11, color: 'var(--warning)', marginTop: 4 }}>
                    {ns.message}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0 }}>On-Chain Balances</h3>
          <button className="btn" onClick={() => setScreen('portfolio')}>
            Full Portfolio
          </button>
        </div>
        {!data || data.assets.length === 0 ? (
          <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
            No live balances available yet. Configure RPC endpoints in <code>.env</code> or fund an account.
          </p>
        ) : (
          <table className="table" style={{ marginTop: 12 }}>
            <thead>
              <tr>
                <th>Asset</th>
                <th>Network</th>
                <th>Balance</th>
                <th>Price ({fiatCurrency})</th>
                <th>Value</th>
              </tr>
            </thead>
            <tbody>
              {data.assets.map((a, idx) => (
                <tr
                  key={`${a.networkId}-${a.symbol}-${idx}`}
                  style={{ cursor: a.coingeckoId ? 'pointer' : 'default' }}
                  onClick={() => {
                    if (a.coingeckoId) {
                      setSelectedCoinId(a.coingeckoId);
                      setScreen('asset-details');
                    }
                  }}
                >
                  <td>
                    <strong>{a.symbol}</strong>{' '}
                    <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>{a.name}</span>
                  </td>
                  <td>{SUPPORTED_NETWORKS[a.networkId]?.shortName}</td>
                  <td className="mono">{a.balance}</td>
                  <td className="mono">
                    {fiatCurrency === 'INR'
                      ? a.priceInr !== null
                        ? `₹${a.priceInr.toLocaleString('en-IN')}`
                        : 'Unavailable'
                      : a.priceUsd !== null
                        ? `$${a.priceUsd.toLocaleString('en-US')}`
                        : 'Unavailable'}
                  </td>
                  <td className="mono">
                    {fiatCurrency === 'INR'
                      ? a.valueInr !== null
                        ? `₹${a.valueInr.toFixed(2)}`
                        : '—'
                      : a.valueUsd !== null
                        ? `$${a.valueUsd.toFixed(2)}`
                        : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export function PortfolioScreen() {
  const { fiatCurrency, setSelectedCoinId, setScreen } = useWallet();
  const { data, loading, refresh } = usePortfolioData();

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <h1 style={{ margin: 0 }}>Portfolio & Asset Allocation</h1>
        <button className="btn" onClick={refresh} disabled={loading}>
          <RefreshCw size={15} /> Refresh
        </button>
      </div>

      {data && (
        <StatusBanner
          status={data.priceDataStatus}
          provider={data.priceProvider}
          lastUpdated={data.lastUpdated}
        />
      )}

      <div className="grid-2" style={{ marginBottom: 18 }}>
        <div className="card">
          <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>Total Value (USD)</div>
          <div style={{ fontSize: 28, fontWeight: 700 }}>
            {data?.totalValueUsd !== null && data?.totalValueUsd !== undefined
              ? `$${data.totalValueUsd.toLocaleString('en-US', { maximumFractionDigits: 2 })}`
              : 'Data Unavailable'}
          </div>
        </div>
        <div className="card">
          <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>Total Value (INR)</div>
          <div style={{ fontSize: 28, fontWeight: 700 }}>
            {data?.totalValueInr !== null && data?.totalValueInr !== undefined
              ? `₹${data.totalValueInr.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
              : 'Data Unavailable'}
          </div>
        </div>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Holdings Breakdown</h3>
        {!data || data.assets.length === 0 ? (
          <p style={{ color: 'var(--text-secondary)' }}>
            No on-chain holdings retrieved. Check Network Management for RPC configuration status.
          </p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Asset</th>
                <th>Network</th>
                <th>On-Chain Balance</th>
                <th>24h %</th>
                <th>Allocation</th>
                <th>Value ({fiatCurrency})</th>
              </tr>
            </thead>
            <tbody>
              {data.assets.map((a, idx) => (
                <tr
                  key={`${a.networkId}-${a.symbol}-${idx}`}
                  onClick={() => {
                    if (a.coingeckoId) {
                      setSelectedCoinId(a.coingeckoId);
                      setScreen('asset-details');
                    }
                  }}
                  style={{ cursor: a.coingeckoId ? 'pointer' : 'default' }}
                >
                  <td>
                    <strong>{a.symbol}</strong>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{a.name}</div>
                  </td>
                  <td>{SUPPORTED_NETWORKS[a.networkId]?.name}</td>
                  <td className="mono">{a.balance}</td>
                  <td style={{ color: (a.change24hPct ?? 0) >= 0 ? 'var(--success)' : 'var(--danger)' }}>
                    {a.change24hPct !== null ? `${a.change24hPct.toFixed(2)}%` : '—'}
                  </td>
                  <td>{a.allocationPct !== null ? `${a.allocationPct}%` : '—'}</td>
                  <td className="mono">
                    {fiatCurrency === 'INR'
                      ? a.valueInr !== null
                        ? `₹${a.valueInr.toFixed(2)}`
                        : '—'
                      : a.valueUsd !== null
                        ? `$${a.valueUsd.toFixed(2)}`
                        : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export function AssetDetailsScreen() {
  const { selectedCoinId, setScreen, watchlist, toggleWatchlist } = useWallet();
  const [days, setDays] = useState(7);
  const [loading, setLoading] = useState(true);
  const [detail, setDetail] = useState<{
    status: string;
    provider: string;
    lastUpdated: string | null;
    message?: string;
    data: { coin: any; chartUsd: MarketChartPoint[] } | null;
  } | null>(null);
  const [alertTarget, setAlertTarget] = useState('');
  const [alertSaved, setAlertSaved] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    apiClient
      .getCoinDetails(selectedCoinId, days)
      .then((res) => setDetail(res))
      .catch((err) =>
        setDetail({
          status: 'data_unavailable',
          provider: 'CoinGecko',
          lastUpdated: null,
          message: err.message,
          data: null,
        })
      )
      .finally(() => setLoading(false));
  }, [selectedCoinId, days]);

  const coin = detail?.data?.coin;
  const inWatchlist = watchlist.includes(selectedCoinId);

  const handleCreateAlert = async () => {
    if (!coin || !alertTarget) return;
    const target = Number(alertTarget);
    if (!Number.isFinite(target) || target <= 0) return;
    const condition = (coin.currentPriceUsd ?? 0) < target ? 'above' : 'below';
    await apiClient.createPriceAlert({
      coinId: coin.id,
      symbol: coin.symbol,
      targetPriceUsd: target,
      condition,
    });
    setAlertSaved(`Alert set for ${coin.symbol} ${condition} $${target}`);
    setAlertTarget('');
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 14 }}>
        <button className="btn" onClick={() => setScreen('market')}>
          ← Back to Market
        </button>
        <button className="btn" onClick={() => toggleWatchlist(selectedCoinId)}>
          {inWatchlist ? '★ In Watchlist' : '☆ Add to Watchlist'}
        </button>
      </div>

      {detail && (
        <StatusBanner
          status={detail.status}
          provider={detail.provider}
          lastUpdated={detail.lastUpdated}
          message={detail.message}
        />
      )}

      {loading ? (
        <div className="card">Loading live market data...</div>
      ) : !coin ? (
        <div className="card">Coin details currently unavailable.</div>
      ) : (
        <>
          <div className="card" style={{ marginBottom: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginBottom: 14 }}>
              {coin.image && <img src={coin.image} alt={coin.symbol} width={44} height={44} />}
              <div>
                <h2 style={{ margin: 0 }}>
                  {coin.name} ({coin.symbol})
                </h2>
                <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                  Rank #{coin.marketCapRank ?? '—'}
                </div>
              </div>
              <div style={{ marginLeft: 'auto', textAlign: 'right' }}>
                <div style={{ fontSize: 26, fontWeight: 700 }}>
                  {coin.currentPriceUsd !== null ? `$${coin.currentPriceUsd.toLocaleString()}` : 'N/A'}
                </div>
                <div style={{ fontSize: 14, color: 'var(--text-secondary)' }}>
                  {coin.currentPriceInr !== null ? `₹${coin.currentPriceInr.toLocaleString('en-IN')}` : ''}
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
              {[1, 7, 30, 90, 365].map((d) => (
                <button
                  key={d}
                  className={`btn ${days === d ? 'btn-primary' : ''}`}
                  onClick={() => setDays(d)}
                >
                  {d}D
                </button>
              ))}
            </div>
            <PriceChart points={detail?.data?.chartUsd ?? []} />
          </div>

          <div className="grid-3" style={{ marginBottom: 16 }}>
            <div className="card">
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Market Cap</div>
              <div className="mono" style={{ fontSize: 18, fontWeight: 600 }}>
                {coin.marketCapUsd ? `$${coin.marketCapUsd.toLocaleString()}` : '—'}
              </div>
            </div>
            <div className="card">
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>24h Volume</div>
              <div className="mono" style={{ fontSize: 18, fontWeight: 600 }}>
                {coin.totalVolumeUsd ? `$${coin.totalVolumeUsd.toLocaleString()}` : '—'}
              </div>
            </div>
            <div className="card">
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>24h High / Low</div>
              <div className="mono" style={{ fontSize: 16, fontWeight: 600 }}>
                {coin.high24hUsd ? `$${coin.high24hUsd.toLocaleString()}` : '—'} /{' '}
                {coin.low24hUsd ? `$${coin.low24hUsd.toLocaleString()}` : '—'}
              </div>
            </div>
          </div>

          <div className="card">
            <h3 style={{ marginTop: 0 }}>Set Price Alert (USD)</h3>
            <div style={{ display: 'flex', gap: 10 }}>
              <input
                className="input mono"
                type="number"
                placeholder="Target USD price"
                value={alertTarget}
                onChange={(e) => setAlertTarget(e.target.value)}
              />
              <button className="btn btn-primary" onClick={handleCreateAlert}>
                Create Alert
              </button>
            </div>
            {alertSaved && <p style={{ color: 'var(--success)', fontSize: 13 }}>{alertSaved}</p>}
          </div>
        </>
      )}
    </div>
  );
}
