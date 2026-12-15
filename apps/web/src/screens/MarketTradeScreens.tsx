import React, { useEffect, useState } from 'react';
import {
  EVM_MAINNET_IDS,
  SUPPORTED_NETWORKS,
  WELL_KNOWN_TOKENS,
  type BridgeQuote,
  type FiatRampInfo,
  type MarketCoin,
  type NetworkId,
  type PriceAlertRule,
  type SwapQuote,
  type TrendingCoin,
} from '@wallet/shared';
import { signEvmTransaction, signSolanaSerializedTransaction } from '@wallet/core';
import { RefreshCw, Search, Star, ArrowLeftRight, GitBranch, CreditCard, AlertTriangle } from 'lucide-react';
import { useWallet } from '../state/WalletContext';
import { apiClient } from '../services/apiClient';
import { StatusBanner } from '../components/StatusBanner';

export function MarketScreen() {
  const { watchlist, toggleWatchlist, setSelectedCoinId, setScreen, authUser } = useWallet();
  const [coins, setCoins] = useState<MarketCoin[]>([]);
  const [trending, setTrending] = useState<TrendingCoin[]>([]);
  const [alerts, setAlerts] = useState<PriceAlertRule[]>([]);
  const [query, setQuery] = useState('');
  const [onlyWatchlist, setOnlyWatchlist] = useState(false);
  const [meta, setMeta] = useState<{ status: string; provider: string; lastUpdated: string | null; message?: string }>({
    status: 'ok',
    provider: 'CoinGecko',
    lastUpdated: null,
  });

  const loadMarket = async () => {
    try {
      const [mRes, tRes, aRes] = await Promise.all([
        apiClient.getTopMarkets(1, 50),
        apiClient.getTrendingCoins(),
        authUser ? apiClient.listPriceAlerts().catch(() => ({ alerts: [] })) : Promise.resolve({ alerts: [] }),
      ]);
      setMeta({
        status: mRes.status,
        provider: mRes.provider,
        lastUpdated: mRes.lastUpdated,
        message: mRes.message,
      });
      if (mRes.data) setCoins(mRes.data);
      if (tRes.data) setTrending(tRes.data);
      setAlerts(aRes.alerts ?? []);
    } catch (err) {
      setMeta({
        status: 'data_unavailable',
        provider: 'CoinGecko',
        lastUpdated: null,
        message: err instanceof Error ? err.message : 'Market unavailable',
      });
    }
  };

  useEffect(() => {
    loadMarket();
  }, []);

  const filtered = coins.filter((c) => {
    if (onlyWatchlist && !watchlist.includes(c.id)) return false;
    if (!query.trim()) return true;
    const q = query.toLowerCase();
    return c.name.toLowerCase().includes(q) || c.symbol.toLowerCase().includes(q);
  });

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
        <h1 style={{ margin: 0 }}>Live Crypto Market</h1>
        <button className="btn" onClick={loadMarket}>
          <RefreshCw size={15} /> Refresh Live Prices
        </button>
      </div>

      <StatusBanner
        status={meta.status}
        provider={meta.provider}
        lastUpdated={meta.lastUpdated}
        message={meta.message}
      />

      {trending.length > 0 && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div style={{ fontWeight: 600, marginBottom: 10 }}>Trending Cryptocurrencies</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {trending.slice(0, 8).map((t) => (
              <button
                key={t.id}
                className="btn"
                onClick={() => {
                  setSelectedCoinId(t.id);
                  setScreen('asset-details');
                }}
              >
                {t.thumb && <img src={t.thumb} alt={t.symbol} width={18} height={18} style={{ borderRadius: 99 }} />}
                {t.symbol} {t.marketCapRank ? `#${t.marketCapRank}` : ''}
              </button>
            ))}
          </div>
        </div>
      )}

      {alerts.length > 0 && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div style={{ fontWeight: 600, marginBottom: 8 }}>Active Price Alerts</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {alerts.map((a) => (
              <div key={a.id} className="badge badge-info">
                {a.symbol} {a.condition} ${a.targetPriceUsd} {a.triggeredAt ? '(Triggered)' : ''}
                <button
                  style={{ border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer' }}
                  onClick={() => apiClient.deletePriceAlert(a.id).then(loadMarket)}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="card">
        <div style={{ display: 'flex', gap: 10, marginBottom: 14 }}>
          <div style={{ flex: 1, position: 'relative' }}>
            <input
              className="input"
              placeholder="Search coin by name or symbol..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <button
            className={`btn ${onlyWatchlist ? 'btn-primary' : ''}`}
            onClick={() => setOnlyWatchlist((v) => !v)}
          >
            <Star size={15} /> Watchlist ({watchlist.length})
          </button>
        </div>

        {filtered.length === 0 ? (
          <p style={{ color: 'var(--text-secondary)' }}>
            {meta.status === 'ok' ? 'No matching coins found.' : 'Live market data currently unavailable.'}
          </p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th></th>
                <th>Rank</th>
                <th>Coin</th>
                <th>Price (USD)</th>
                <th>Price (INR)</th>
                <th>24h %</th>
                <th>24h High / Low</th>
                <th>Market Cap</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((c) => (
                <tr key={c.id}>
                  <td>
                    <button
                      style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--warning)' }}
                      onClick={() => toggleWatchlist(c.id)}
                    >
                      {watchlist.includes(c.id) ? '★' : '☆'}
                    </button>
                  </td>
                  <td>{c.marketCapRank ?? '—'}</td>
                  <td
                    style={{ cursor: 'pointer' }}
                    onClick={() => {
                      setSelectedCoinId(c.id);
                      setScreen('asset-details');
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      {c.image && <img src={c.image} alt={c.symbol} width={22} height={22} />}
                      <strong>{c.name}</strong>
                      <span style={{ color: 'var(--text-muted)' }}>{c.symbol}</span>
                    </div>
                  </td>
                  <td className="mono">
                    {c.currentPriceUsd !== null ? `$${c.currentPriceUsd.toLocaleString()}` : '—'}
                  </td>
                  <td className="mono">
                    {c.currentPriceInr !== null ? `₹${c.currentPriceInr.toLocaleString('en-IN')}` : '—'}
                  </td>
                  <td
                    className="mono"
                    style={{
                      color: (c.priceChangePercentage24h ?? 0) >= 0 ? 'var(--success)' : 'var(--danger)',
                    }}
                  >
                    {c.priceChangePercentage24h !== null
                      ? `${c.priceChangePercentage24h.toFixed(2)}%`
                      : '—'}
                  </td>
                  <td className="mono" style={{ fontSize: 12 }}>
                    {c.high24hUsd !== null ? `$${c.high24hUsd.toLocaleString()}` : '—'} /{' '}
                    {c.low24hUsd !== null ? `$${c.low24hUsd.toLocaleString()}` : '—'}
                  </td>
                  <td className="mono">
                    {c.marketCapUsd !== null ? `$${(c.marketCapUsd / 1e9).toFixed(2)}B` : '—'}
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

export function TradingScreen() {
  const { setScreen } = useWallet();
  return (
    <div>
      <h1 style={{ marginTop: 0 }}>Trading Hub</h1>
      <p style={{ color: 'var(--text-secondary)' }}>
        Choose an execution rail. All trades require explicit user confirmation and sign strictly on your device.
      </p>

      <div className="grid-2" style={{ marginTop: 16 }}>
        <div className="card">
          <h3><ArrowLeftRight size={18} /> On-Chain DEX Swap</h3>
          <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
            EVM swaps powered by 0x / 1inch across Ethereum, BSC, Polygon, Arbitrum, Optimism, and Avalanche. Solana swaps powered by Jupiter.
          </p>
          <button className="btn btn-primary" onClick={() => setScreen('swap')}>
            Open Swap Terminal
          </button>
        </div>

        <div className="card">
          <h3><GitBranch size={18} /> Cross-Chain Bridge</h3>
          <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
            Move assets across EVM networks with live LI.FI routing, fee breakdown, and estimated arrival times.
          </p>
          <button className="btn btn-primary" onClick={() => setScreen('bridge')}>
            Open Bridge
          </button>
        </div>

        <div className="card">
          <h3><CreditCard size={18} /> Buy Crypto (Fiat On-Ramp)</h3>
          <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
            Purchase crypto via Transak (INR/USD/EUR) or MoonPay with transparent KYC and provider fee disclosures.
          </p>
          <button className="btn btn-primary" onClick={() => setScreen('buy')}>
            Buy Crypto
          </button>
        </div>

        <div className="card">
          <h3><CreditCard size={18} /> Sell Crypto (Fiat Off-Ramp)</h3>
          <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
            Cash out supported crypto assets to bank/card via regulated Transak or MoonPay payout rails.
          </p>
          <button className="btn btn-primary" onClick={() => setScreen('sell')}>
            Sell Crypto
          </button>
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <strong>Bitcoin (BTC) Trading Policy:</strong> Bitcoin Mainnet does not support EVM-style smart-contract DEX swaps. For BTC, use real on-chain BTC transfers, Fiat Buy/Sell, or wrapped BTC (WBTC) on EVM networks.
      </div>
    </div>
  );
}

export function SwapScreen() {
  const { activeAccount, activeAccountIndex, activeMnemonic } = useWallet();
  const [networkId, setNetworkId] = useState<NetworkId>('ethereum');
  const [sellToken, setSellToken] = useState('native');
  const [buyToken, setBuyToken] = useState('0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48');
  const [sellAmountBaseUnits, setSellAmountBaseUnits] = useState('100000000000000000'); // 0.1 ETH
  const [slippageBps, setSlippageBps] = useState(50);
  const [quoteStatus, setQuoteStatus] = useState<{ status: string; provider: string; message?: string; quote: SwapQuote | null } | null>(null);
  const [txResult, setTxResult] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const tokensForNet = WELL_KNOWN_TOKENS.filter((t) => t.networkId === networkId);
  const net = SUPPORTED_NETWORKS[networkId];

  const takerAddress =
    net.family === 'solana'
      ? activeAccount?.solanaAddress ?? ''
      : net.family === 'bitcoin'
        ? activeAccount?.bitcoinAddress ?? ''
        : activeAccount?.evmAddress ?? '';

  const fetchQuote = async () => {
    setTxResult(null);
    const res = await apiClient.getSwapQuote({
      networkId,
      sellToken,
      buyToken,
      sellAmountBaseUnits,
      takerAddress,
      slippageBps,
    });
    setQuoteStatus({
      status: res.status,
      provider: res.provider,
      message: res.message,
      quote: res.data,
    });
  };

  const approveSellToken = async () => {
    if (!quoteStatus?.quote?.allowanceTarget || !activeMnemonic || !net.chainId || sellToken === 'native') {
      return;
    }
    try {
      const built = await apiClient.buildSwapApprovalTx({
        tokenAddress: sellToken,
        spenderAddress: quoteStatus.quote.allowanceTarget,
        amountBaseUnits: sellAmountBaseUnits,
      });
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
      const bc = await apiClient.broadcastTransaction(networkId, signed, takerAddress);
      setTxResult(bc.status === 'ok' ? `Approval Broadcasted: ${bc.data?.txHash}` : `Approval Error: ${bc.message}`);
    } catch (err) {
      setTxResult(`Approval failed: ${(err as Error).message}`);
    }
  };

  const executeSwap = async () => {
    if (!quoteStatus?.quote || !activeMnemonic) return;
    const q = quoteStatus.quote;
    setConfirmOpen(false);
    try {
      if (net.family === 'solana') {
        const b64 = String(q.transactionPayload.serializedTransactionBase64 ?? '');
        const signed = signSolanaSerializedTransaction(activeMnemonic, activeAccountIndex, b64);
        const bc = await apiClient.broadcastTransaction(networkId, signed, takerAddress);
        setTxResult(bc.status === 'ok' ? `Broadcasted Solana Swap: ${bc.data?.txHash}` : `Error: ${bc.message}`);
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
        const bc = await apiClient.broadcastTransaction(networkId, signed, takerAddress);
        setTxResult(bc.status === 'ok' ? `Broadcasted Swap Tx: ${bc.data?.txHash}` : `Error: ${bc.message}`);
      }
    } catch (err) {
      setTxResult(`Execution failed: ${(err as Error).message}`);
    }
  };

  return (
    <div>
      <h1 style={{ marginTop: 0 }}>Token Swap (0x / 1inch / Jupiter)</h1>
      <div className="card" style={{ maxWidth: 640 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Network</label>
            <select
              className="select"
              value={networkId}
              onChange={(e) => {
                const next = e.target.value as NetworkId;
                setNetworkId(next);
                setSellToken('native');
                const firstTok = WELL_KNOWN_TOKENS.find((t) => t.networkId === next);
                setBuyToken(firstTok?.address ?? '');
                setQuoteStatus(null);
              }}
            >
              {[...EVM_MAINNET_IDS, 'solana', 'bitcoin'].map((id) => (
                <option key={id} value={id}>
                  {SUPPORTED_NETWORKS[id as NetworkId].name}
                </option>
              ))}
            </select>
          </div>

          {net.family === 'bitcoin' ? (
            <div className="badge badge-warn">
              Bitcoin does not support EVM-style token swaps. Select an EVM network or Solana.
            </div>
          ) : (
            <>
              <div>
                <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Sell Token (Address or native)</label>
                <input className="input mono" value={sellToken} onChange={(e) => setSellToken(e.target.value)} />
              </div>
              <div>
                <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Buy Token</label>
                <input className="input mono" value={buyToken} onChange={(e) => setBuyToken(e.target.value)} />
                {tokensForNet.length > 0 && (
                  <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                    {tokensForNet.map((t) => (
                      <button key={t.address} className="btn" style={{ padding: '4px 8px', fontSize: 12 }} onClick={() => setBuyToken(t.address)}>
                        {t.symbol}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="grid-2">
                <div>
                  <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Sell Amount (Base Units / Wei / Lamports)</label>
                  <input className="input mono" value={sellAmountBaseUnits} onChange={(e) => setSellAmountBaseUnits(e.target.value)} />
                </div>
                <div>
                  <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Slippage (bps, 50 = 0.5%)</label>
                  <input
                    className="input mono"
                    type="number"
                    value={slippageBps}
                    onChange={(e) => setSlippageBps(Number(e.target.value))}
                  />
                </div>
              </div>
              <button className="btn btn-primary" onClick={fetchQuote}>
                Fetch Live Swap Quote
              </button>
            </>
          )}
        </div>

        {quoteStatus && (
          <div style={{ marginTop: 16 }}>
            <StatusBanner
              status={quoteStatus.status}
              provider={quoteStatus.provider}
              message={quoteStatus.message}
            />
            {quoteStatus.quote && (
              <div style={{ background: 'var(--bg-primary)', padding: 14, borderRadius: 12, fontSize: 13 }}>
                <div><strong>Estimated Output (base units):</strong> <span className="mono">{quoteStatus.quote.buyAmountBaseUnits}</span></div>
                <div><strong>Minimum Received:</strong> <span className="mono">{quoteStatus.quote.minBuyAmountBaseUnits}</span></div>
                <div><strong>Price Impact:</strong> {quoteStatus.quote.priceImpactPct ?? 'N/A'}</div>
                <div><strong>Estimated Gas:</strong> {quoteStatus.quote.estimatedGas ?? 'Included in tx'}</div>
                <div><strong>Route:</strong> {quoteStatus.quote.routes.map((r) => `${r.protocol} (${r.sharePct}%)`).join(', ') || 'Direct'}</div>
                {quoteStatus.quote.allowanceTarget && (
                  <div style={{ color: 'var(--warning)', marginTop: 6 }}>
                    <div>Token approval spender: <span className="mono">{quoteStatus.quote.allowanceTarget}</span></div>
                    {sellToken !== 'native' && (
                      <button className="btn" style={{ marginTop: 6 }} onClick={approveSellToken}>
                        Approve Exact Token Allowance
                      </button>
                    )}
                  </div>
                )}
                <button className="btn btn-primary" style={{ marginTop: 12 }} onClick={() => setConfirmOpen(true)}>
                  Review & Confirm Swap
                </button>
              </div>
            )}
          </div>
        )}

        {confirmOpen && quoteStatus?.quote && (
          <div style={{ marginTop: 14, padding: 14, border: '1px solid var(--warning)', borderRadius: 12 }}>
            <div style={{ fontWeight: 700, marginBottom: 6 }}><AlertTriangle size={16} /> Explicit Confirmation Required</div>
            <p style={{ fontSize: 13 }}>
              Confirm signing and broadcasting this {quoteStatus.quote.provider} swap on {net.name}?
            </p>
            <div style={{ display: 'flex', gap: 10 }}>
              <button className="btn" onClick={() => setConfirmOpen(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={executeSwap}>Sign & Broadcast Swap</button>
            </div>
          </div>
        )}

        {txResult && <div className="badge badge-info" style={{ marginTop: 12 }}>{txResult}</div>}
      </div>
    </div>
  );
}

export function BridgeScreen() {
  const { activeAccount, activeAccountIndex, activeMnemonic } = useWallet();
  const [fromNetworkId, setFromNetworkId] = useState<NetworkId>('ethereum');
  const [toNetworkId, setToNetworkId] = useState<NetworkId>('arbitrum');
  const [fromTokenAddress, setFromTokenAddress] = useState('0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48');
  const [toTokenAddress, setToTokenAddress] = useState('0xaf88d065e77c8cC2239327C5EDb3A432268e5831');
  const [fromAmountBaseUnits, setFromAmountBaseUnits] = useState('10000000'); // 10 USDC
  const [quoteRes, setQuoteRes] = useState<{ status: string; provider: string; message?: string; quote: BridgeQuote | null } | null>(null);
  const [txMsg, setTxMsg] = useState<string | null>(null);

  const fetchBridgeQuote = async () => {
    setTxMsg(null);
    const addr = activeAccount?.evmAddress ?? '';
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
    setQuoteRes({ status: res.status, provider: res.provider, message: res.message, quote: res.data });
  };

  const signAndBridge = async () => {
    const q = quoteRes?.quote;
    if (!q?.transactionRequest || !activeMnemonic || !activeAccount) return;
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
      setTxMsg(bc.status === 'ok' ? `Bridge Tx Broadcasted: ${bc.data?.txHash}` : `Error: ${bc.message}`);
    } catch (err) {
      setTxMsg(`Bridge execution error: ${(err as Error).message}`);
    }
  };

  return (
    <div>
      <h1 style={{ marginTop: 0 }}>Cross-Chain Bridge (LI.FI)</h1>
      <div className="card" style={{ maxWidth: 660 }}>
        <div className="grid-2" style={{ marginBottom: 12 }}>
          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Source Network</label>
            <select className="select" value={fromNetworkId} onChange={(e) => setFromNetworkId(e.target.value as NetworkId)}>
              {EVM_MAINNET_IDS.map((id) => (
                <option key={id} value={id}>{SUPPORTED_NETWORKS[id].name}</option>
              ))}
            </select>
          </div>
          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Destination Network</label>
            <select className="select" value={toNetworkId} onChange={(e) => setToNetworkId(e.target.value as NetworkId)}>
              {EVM_MAINNET_IDS.map((id) => (
                <option key={id} value={id}>{SUPPORTED_NETWORKS[id].name}</option>
              ))}
            </select>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Source Token Address</label>
            <input className="input mono" value={fromTokenAddress} onChange={(e) => setFromTokenAddress(e.target.value)} />
          </div>
          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Destination Token Address</label>
            <input className="input mono" value={toTokenAddress} onChange={(e) => setToTokenAddress(e.target.value)} />
          </div>
          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Amount (Base Units)</label>
            <input className="input mono" value={fromAmountBaseUnits} onChange={(e) => setFromAmountBaseUnits(e.target.value)} />
          </div>
          <button className="btn btn-primary" onClick={fetchBridgeQuote}>Get LI.FI Bridge Quote</button>
        </div>

        {quoteRes && (
          <div style={{ marginTop: 16 }}>
            <StatusBanner status={quoteRes.status} provider={quoteRes.provider} message={quoteRes.message} />
            {quoteRes.quote && (
              <div style={{ background: 'var(--bg-primary)', padding: 14, borderRadius: 12, fontSize: 13 }}>
                <div><strong>Bridge Tool:</strong> {quoteRes.quote.toolName}</div>
                <div><strong>Estimated Received:</strong> <span className="mono">{quoteRes.quote.toAmountBaseUnits}</span></div>
                <div><strong>Min Received:</strong> <span className="mono">{quoteRes.quote.toAmountMinBaseUnits}</span></div>
                <div><strong>Estimated Arrival:</strong> ~{Math.ceil(quoteRes.quote.estimatedDurationSeconds / 60)} min</div>
                <div><strong>Bridge Fees / Gas:</strong> ${quoteRes.quote.feeCostsUsd} / ${quoteRes.quote.gasCostsUsd}</div>
                {quoteRes.quote.transactionRequest && (
                  <button className="btn btn-primary" style={{ marginTop: 10 }} onClick={signAndBridge}>
                    Confirm, Sign & Execute Bridge
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        {txMsg && <div className="badge badge-info" style={{ marginTop: 10 }}>{txMsg}</div>}
      </div>
    </div>
  );
}

function FiatRampView({ mode }: { mode: 'buy' | 'sell' }) {
  const { activeAccount } = useWallet();
  const [provider, setProvider] = useState<'transak' | 'moonpay'>('transak');
  const [fiatCurrency, setFiatCurrency] = useState<'USD' | 'INR'>('INR');
  const [amount, setAmount] = useState('5000');
  const [networkId, setNetworkId] = useState<NetworkId>('ethereum');
  const [session, setSession] = useState<FiatRampInfo | null>(null);
  const [caps, setCaps] = useState<Record<string, any> | null>(null);

  useEffect(() => {
    apiClient.getFiatCapabilities().then(setCaps).catch(() => undefined);
  }, []);

  const net = SUPPORTED_NETWORKS[networkId];
  const walletAddress =
    net.family === 'bitcoin'
      ? activeAccount?.bitcoinAddress ?? ''
      : net.family === 'solana'
        ? activeAccount?.solanaAddress ?? ''
        : activeAccount?.evmAddress ?? '';

  const createSession = async () => {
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
  };

  return (
    <div>
      <h1 style={{ marginTop: 0 }}>{mode === 'buy' ? 'Buy Crypto (Fiat On-Ramp)' : 'Sell Crypto (Fiat Off-Ramp)'}</h1>
      <div className="card" style={{ maxWidth: 640 }}>
        <div className="grid-2" style={{ marginBottom: 12 }}>
          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Provider</label>
            <select className="select" value={provider} onChange={(e) => setProvider(e.target.value as 'transak' | 'moonpay')}>
              <option value="transak">Transak (Supports INR / UPI / Card)</option>
              <option value="moonpay">MoonPay (USD / EUR / GBP)</option>
            </select>
          </div>
          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Fiat Currency</label>
            <select className="select" value={fiatCurrency} onChange={(e) => setFiatCurrency(e.target.value as 'USD' | 'INR')}>
              <option value="INR">INR (Indian Rupee)</option>
              <option value="USD">USD (US Dollar)</option>
            </select>
          </div>
        </div>

        <div className="grid-2" style={{ marginBottom: 12 }}>
          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Target Network / Asset</label>
            <select className="select" value={networkId} onChange={(e) => setNetworkId(e.target.value as NetworkId)}>
              {(['ethereum', 'bsc', 'polygon', 'arbitrum', 'optimism', 'avalanche', 'bitcoin', 'solana'] as NetworkId[]).map((id) => (
                <option key={id} value={id}>{SUPPORTED_NETWORKS[id].name} ({SUPPORTED_NETWORKS[id].nativeSymbol})</option>
              ))}
            </select>
          </div>
          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              {mode === 'buy' ? `Amount (${fiatCurrency})` : `Amount (${net.nativeSymbol})`}
            </label>
            <input className="input mono" type="number" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
        </div>

        {caps?.[provider] && (
          <div style={{ background: 'var(--bg-primary)', padding: 12, borderRadius: 10, fontSize: 12, color: 'var(--text-secondary)', marginBottom: 12 }}>
            <div><strong>KYC Required:</strong> {caps[provider].kycRequired ? 'Yes (handled by provider)' : 'No'}</div>
            <div><strong>Payment Methods:</strong> {caps[provider].paymentMethods.join(', ')}</div>
            <div><strong>Fees:</strong> {caps[provider].feeSummary}</div>
          </div>
        )}

        <button className="btn btn-primary" onClick={createSession}>
          Launch {provider === 'transak' ? 'Transak' : 'MoonPay'} {mode === 'buy' ? 'Checkout' : 'Off-Ramp'}
        </button>

        {session && (
          <div style={{ marginTop: 14 }}>
            <StatusBanner
              status={session.configured ? 'ok' : 'api_not_configured'}
              provider={session.provider}
              message={session.message}
            />
            {session.widgetUrl && (
              <a className="btn btn-primary" href={session.widgetUrl} target="_blank" rel="noreferrer">
                Open {session.provider} Checkout Window →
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
