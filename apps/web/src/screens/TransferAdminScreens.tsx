import React, { useEffect, useState } from 'react';
import {
  MAINNET_NETWORK_IDS,
  SUPPORTED_NETWORKS,
  TESTNET_NETWORK_IDS,
  type ApiProviderHealth,
  type DerivedAccountAddresses,
  type FeeEstimate,
  type NetworkId,
  type NormalizedTransaction,
  type TransactionSimulationResult,
} from '@wallet/shared';
import {
  signBitcoinTransaction,
  signEvmTransaction,
  signSolanaSerializedTransaction,
} from '@wallet/core';
import { Copy, ExternalLink, RefreshCw, ShieldAlert, ShieldCheck, CheckCircle2 } from 'lucide-react';
import { useWallet } from '../state/WalletContext';
import { apiClient } from '../services/apiClient';
import { QrCodeBox } from '../components/QrCodeBox';
import { StatusBanner } from '../components/StatusBanner';

export function SendScreen() {
  const { activeAccount, activeAccountIndex, activeMnemonic, includeTestnets } = useWallet();
  const availableNets = includeTestnets ? [...MAINNET_NETWORK_IDS, ...TESTNET_NETWORK_IDS] : MAINNET_NETWORK_IDS;

  const [networkId, setNetworkId] = useState<NetworkId>('ethereum');
  const [toAddress, setToAddress] = useState('');
  const [amount, setAmount] = useState('');
  const [feeTier, setFeeTier] = useState<'slow' | 'standard' | 'fast'>('standard');
  const [fees, setFees] = useState<FeeEstimate | null>(null);
  const [feeStatus, setFeeStatus] = useState<{ status: string; provider: string; message?: string } | null>(null);
  const [simResult, setSimResult] = useState<TransactionSimulationResult | null>(null);
  const [addrCheck, setAddrCheck] = useState<{ valid: boolean; isSuspicious: boolean } | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const net = SUPPORTED_NETWORKS[networkId];
  const fromAddress = !activeAccount
    ? ''
    : net.family === 'bitcoin'
      ? net.isTestnet
        ? activeAccount.bitcoinTestnetAddress
        : activeAccount.bitcoinAddress
      : net.family === 'solana'
        ? activeAccount.solanaAddress
        : activeAccount.evmAddress;

  useEffect(() => {
    setFees(null);
    setSimResult(null);
    apiClient
      .getNetworkFees(networkId, fromAddress, toAddress || undefined)
      .then((res) => {
        setFeeStatus({ status: res.status, provider: res.provider, message: res.message });
        setFees(res.data);
      })
      .catch(() => undefined);
  }, [networkId, fromAddress]);

  const handleVerifyAndSimulate = async () => {
    setStatusMsg(null);
    const check = await apiClient.verifyAddress(networkId, toAddress);
    setAddrCheck({ valid: check.valid, isSuspicious: check.isSuspicious });

    if (net.family === 'evm' && net.chainId && check.valid) {
      const wei = BigInt(Math.floor(Number(amount || '0') * 1e9)) * 1_000_000_000n;
      const sim = await apiClient.simulateEvmTx({
        networkId,
        from: fromAddress,
        to: toAddress,
        valueWei: wei.toString(),
        expectedChainId: net.chainId,
      });
      setSimResult(sim);
    } else {
      setSimResult(null);
    }
  };

  const handleConfirmAndSend = async () => {
    if (!activeMnemonic || !fromAddress || !toAddress || !amount) return;
    setSending(true);
    setStatusMsg(null);
    try {
      if (net.family === 'evm' && net.chainId) {
        const prep = await apiClient.prepareEvmTx(networkId, {
          from: fromAddress,
          to: toAddress,
          amountFormatted: amount,
        });
        const signed = await signEvmTransaction(activeMnemonic, activeAccountIndex, {
          chainId: net.chainId,
          to: prep.unsignedTx.to,
          value: BigInt(prep.unsignedTx.value),
          data: prep.unsignedTx.data,
          nonce: Number(prep.unsignedTx.nonce),
          gas: BigInt(prep.unsignedTx.gas),
          maxFeePerGas: prep.unsignedTx.maxFeePerGas ? BigInt(prep.unsignedTx.maxFeePerGas) : undefined,
          maxPriorityFeePerGas: prep.unsignedTx.maxPriorityFeePerGas ? BigInt(prep.unsignedTx.maxPriorityFeePerGas) : undefined,
          gasPrice: prep.unsignedTx.gasPrice ? BigInt(prep.unsignedTx.gasPrice) : undefined,
        });
        const bc = await apiClient.broadcastTransaction(networkId, signed, fromAddress);
        setStatusMsg(bc.status === 'ok' ? `Sent! Hash: ${bc.data?.txHash}` : `Failed: ${bc.message}`);
      } else if (net.family === 'bitcoin') {
        const amountSats = Math.round(Number(amount) * 100_000_000);
        const satPerVByte = Number(fees?.[feeTier].raw.satPerVByte ?? 5);
        const prep = await apiClient.prepareBitcoinTx(networkId, {
          fromAddress,
          toAddress,
          amountSats,
          satPerVByte,
        });
        const signed = signBitcoinTransaction(activeMnemonic, activeAccountIndex, prep.unsignedTx);
        const bc = await apiClient.broadcastTransaction(networkId, signed.rawTxHex, fromAddress);
        setStatusMsg(bc.status === 'ok' ? `Sent BTC! TXID: ${bc.data?.txHash}` : `Failed: ${bc.message}`);
      } else if (net.family === 'solana') {
        const lamports = Math.round(Number(amount) * 1_000_000_000);
        const prep = await apiClient.prepareSolanaTx(networkId, {
          fromAddress,
          toAddress,
          lamports,
        });
        const signed = signSolanaSerializedTransaction(
          activeMnemonic,
          activeAccountIndex,
          prep.unsignedTx.serializedTransactionBase64
        );
        const bc = await apiClient.broadcastTransaction(networkId, signed, fromAddress);
        setStatusMsg(bc.status === 'ok' ? `Sent SOL! Signature: ${bc.data?.txHash}` : `Failed: ${bc.message}`);
      }
    } catch (err) {
      setStatusMsg(`Error: ${(err as Error).message}`);
    } finally {
      setSending(false);
    }
  };

  return (
    <div>
      <h1 style={{ marginTop: 0 }}>Send Crypto</h1>
      <div className="card" style={{ maxWidth: 640 }}>
        {feeStatus && (
          <StatusBanner status={feeStatus.status} provider={feeStatus.provider} message={feeStatus.message} />
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Network</label>
            <select className="select" value={networkId} onChange={(e) => setNetworkId(e.target.value as NetworkId)}>
              {availableNets.map((id) => (
                <option key={id} value={id}>{SUPPORTED_NETWORKS[id].name} ({SUPPORTED_NETWORKS[id].nativeSymbol})</option>
              ))}
            </select>
          </div>
          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>From Address</label>
            <input className="input mono" readOnly value={fromAddress} />
          </div>
          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Recipient Address</label>
            <input className="input mono" placeholder="Enter destination address" value={toAddress} onChange={(e) => setToAddress(e.target.value)} />
          </div>
          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Amount ({net.nativeSymbol})</label>
            <input className="input mono" type="number" step="any" placeholder="0.0" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>

          {fees && (
            <div>
              <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Network Fee Speed</label>
              <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                {(['slow', 'standard', 'fast'] as const).map((tier) => (
                  <button
                    key={tier}
                    type="button"
                    className={`btn ${feeTier === tier ? 'btn-primary' : ''}`}
                    onClick={() => setFeeTier(tier)}
                  >
                    {fees[tier].label}: {fees[tier].estimatedFeeNative} {fees.nativeSymbol}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div style={{ display: 'flex', gap: 10 }}>
            <button type="button" className="btn" onClick={handleVerifyAndSimulate} disabled={!toAddress}>
              Verify Address & Simulate
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={sending || !toAddress || !amount || addrCheck?.valid === false}
              onClick={handleConfirmAndSend}
            >
              {sending ? 'Signing & Broadcasting...' : 'Confirm, Sign & Send'}
            </button>
          </div>
        </div>

        {addrCheck && (
          <div style={{ marginTop: 12 }}>
            <span className={`badge ${addrCheck.valid && !addrCheck.isSuspicious ? 'badge-ok' : 'badge-danger'}`}>
              {!addrCheck.valid
                ? 'Invalid Address Format for Network'
                : addrCheck.isSuspicious
                  ? 'CRITICAL: Burn / Suspicious Address Detected'
                  : 'Address Validated'}
            </span>
          </div>
        )}

        {simResult && (
          <div style={{ marginTop: 12, padding: 12, borderRadius: 10, background: 'var(--bg-primary)', fontSize: 13 }}>
            <div><strong>Simulation:</strong> {simResult.simulatedSuccess === true ? 'Passed' : simResult.simulatedSuccess === false ? 'Reverted' : 'RPC Not Configured'}</div>
            {simResult.warnings.map((w, i) => (
              <div key={i} style={{ color: w.severity === 'critical' ? 'var(--danger)' : 'var(--warning)', marginTop: 4 }}>
                • {w.title}: {w.description}
              </div>
            ))}
          </div>
        )}

        {statusMsg && <div className="badge badge-info" style={{ marginTop: 12 }}>{statusMsg}</div>}
      </div>
    </div>
  );
}

export function resolveReceiveTarget(params: {
  hasVault: boolean;
  isUnlocked: boolean;
  activeAccount: DerivedAccountAddresses | null;
  networkId: NetworkId;
}): {
  status: 'empty' | 'locked' | 'unavailable' | 'ready';
  address: string;
  derivationPath: string;
  message?: string;
} {
  const { hasVault, isUnlocked, activeAccount, networkId } = params;
  if (!hasVault) {
    return {
      status: 'empty',
      address: '',
      derivationPath: '',
      message: 'Create or import a wallet to receive crypto.',
    };
  }
  if (!isUnlocked) {
    return {
      status: 'locked',
      address: '',
      derivationPath: '',
      message: 'Unlock your wallet to receive crypto.',
    };
  }
  if (!activeAccount) {
    return {
      status: 'empty',
      address: '',
      derivationPath: '',
      message: 'Create or import a wallet to receive crypto.',
    };
  }

  const net = SUPPORTED_NETWORKS[networkId];
  const address =
    net.family === 'bitcoin'
      ? net.isTestnet
        ? activeAccount.bitcoinTestnetAddress
        : activeAccount.bitcoinAddress
      : net.family === 'solana'
        ? activeAccount.solanaAddress
        : activeAccount.evmAddress;

  const derivationPath =
    net.family === 'bitcoin'
      ? net.isTestnet
        ? activeAccount.derivationPaths.bitcoinTestnet
        : activeAccount.derivationPaths.bitcoin
      : net.family === 'solana'
        ? activeAccount.derivationPaths.solana
        : activeAccount.derivationPaths.evm;

  if (!address.trim()) {
    return {
      status: 'unavailable',
      address: '',
      derivationPath: '',
      message: 'No derived address available for the selected network.',
    };
  }

  return {
    status: 'ready',
    address,
    derivationPath,
  };
}

export function ReceiveScreen() {
  const {
    hasVault,
    isUnlocked,
    activeAccount,
    copyWithAutoClear,
    includeTestnets,
    setScreen,
  } = useWallet();
  const availableNets = includeTestnets
    ? [...MAINNET_NETWORK_IDS, ...TESTNET_NETWORK_IDS]
    : MAINNET_NETWORK_IDS;
  const [networkId, setNetworkId] = useState<NetworkId>('ethereum');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!availableNets.includes(networkId)) {
      setNetworkId(availableNets[0] ?? 'ethereum');
    }
  }, [includeTestnets, networkId]);

  const net = SUPPORTED_NETWORKS[networkId];
  const target = resolveReceiveTarget({
    hasVault,
    isUnlocked,
    activeAccount,
    networkId,
  });

  useEffect(() => {
    setCopied(false);
  }, [target.address, networkId]);

  return (
    <div>
      <h1 style={{ marginTop: 0 }}>Receive Crypto</h1>
      <div className="card" style={{ maxWidth: 520, textAlign: 'center' }}>
        {target.status === 'empty' && (
          <div style={{ padding: '24px 12px', display: 'flex', flexDirection: 'column', gap: 14, alignItems: 'center' }}>
            <div style={{ color: 'var(--text-secondary)', fontSize: 15 }}>
              {target.message}
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
              <button className="btn btn-primary" onClick={() => setScreen('create-wallet')}>
                Create Wallet
              </button>
              <button className="btn" onClick={() => setScreen('import-wallet')}>
                Import Wallet
              </button>
            </div>
          </div>
        )}

        {target.status === 'locked' && (
          <div style={{ padding: '24px 12px', display: 'flex', flexDirection: 'column', gap: 14, alignItems: 'center' }}>
            <div style={{ color: 'var(--text-secondary)', fontSize: 15 }}>
              {target.message}
            </div>
            <button className="btn btn-primary" onClick={() => setScreen('login')}>
              Unlock Wallet
            </button>
          </div>
        )}

        {(target.status === 'ready' || target.status === 'unavailable') && (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, fontSize: 12, color: 'var(--text-muted)' }}>
              <span>{activeAccount?.label}</span>
              <span className={`badge ${net.isTestnet ? 'badge-warn' : 'badge-ok'}`}>
                {net.isTestnet ? 'Testnet' : 'Mainnet'}
              </span>
            </div>

            <select
              className="select"
              value={networkId}
              onChange={(e) => setNetworkId(e.target.value as NetworkId)}
              style={{ marginBottom: 18 }}
            >
              {availableNets.map((id) => (
                <option key={id} value={id}>
                  {SUPPORTED_NETWORKS[id].name} ({SUPPORTED_NETWORKS[id].nativeSymbol})
                </option>
              ))}
            </select>

            {target.status === 'ready' ? (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
                <QrCodeBox value={target.address} size={200} />
                <div
                  className="mono"
                  style={{
                    wordBreak: 'break-all',
                    fontSize: 13,
                    background: 'var(--bg-primary)',
                    padding: 12,
                    borderRadius: 10,
                    width: '100%',
                  }}
                >
                  {target.address}
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  Derivation Path: <span className="mono">{target.derivationPath}</span>
                </div>
                <button
                  className="btn btn-primary"
                  onClick={async () => {
                    await copyWithAutoClear(target.address);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 2000);
                  }}
                >
                  <Copy size={15} /> {copied ? 'Copied (Auto-clears in 30s)' : 'Copy Address'}
                </button>
              </div>
            ) : (
              <div style={{ color: 'var(--text-secondary)', fontSize: 14, padding: '16px 0' }}>
                {target.message}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function TransactionHistoryScreen() {
  const { activeAccount } = useWallet();
  const [networkId, setNetworkId] = useState<NetworkId>('ethereum');
  const [txs, setTxs] = useState<NormalizedTransaction[]>([]);
  const [meta, setMeta] = useState<{ status: string; provider: string; lastUpdated: string | null; message?: string } | null>(null);

  const net = SUPPORTED_NETWORKS[networkId];
  const address = !activeAccount
    ? ''
    : net.family === 'bitcoin'
      ? activeAccount.bitcoinAddress
      : net.family === 'solana'
        ? activeAccount.solanaAddress
        : activeAccount.evmAddress;

  const loadHistory = async () => {
    if (!address) return;
    const res = await apiClient.getNetworkHistory(networkId, address);
    setMeta({ status: res.status, provider: res.provider, lastUpdated: res.lastUpdated, message: res.message });
    setTxs(res.data ?? []);
  };

  useEffect(() => {
    loadHistory();
  }, [networkId, address]);

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
        <h1 style={{ margin: 0 }}>On-Chain Transaction History</h1>
        <button className="btn" onClick={loadHistory}>
          <RefreshCw size={15} /> Refresh
        </button>
      </div>

      <div style={{ marginBottom: 14, maxWidth: 320 }}>
        <select className="select" value={networkId} onChange={(e) => setNetworkId(e.target.value as NetworkId)}>
          {MAINNET_NETWORK_IDS.map((id) => (
            <option key={id} value={id}>{SUPPORTED_NETWORKS[id].name}</option>
          ))}
        </select>
      </div>

      {meta && <StatusBanner status={meta.status} provider={meta.provider} lastUpdated={meta.lastUpdated} message={meta.message} />}

      <div className="card">
        {txs.length === 0 ? (
          <p style={{ color: 'var(--text-secondary)' }}>No on-chain transactions found for this address/network.</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Type</th>
                <th>Amount</th>
                <th>Fee</th>
                <th>Status</th>
                <th>Time</th>
                <th>Explorer</th>
              </tr>
            </thead>
            <tbody>
              {txs.map((tx) => (
                <tr key={tx.hash}>
                  <td style={{ textTransform: 'capitalize' }}>{tx.type}</td>
                  <td className="mono">{tx.amount} {tx.symbol}</td>
                  <td className="mono">{tx.feeNative ?? '—'}</td>
                  <td>
                    <span className={`badge ${tx.status === 'confirmed' ? 'badge-ok' : tx.status === 'failed' ? 'badge-danger' : 'badge-warn'}`}>
                      {tx.status}
                    </span>
                  </td>
                  <td style={{ fontSize: 12 }}>{tx.timestamp ? new Date(tx.timestamp).toLocaleString() : 'Pending'}</td>
                  <td>
                    <a href={tx.explorerUrl} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>
                      View <ExternalLink size={12} />
                    </a>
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

export function NetworkManagementScreen() {
  const { includeTestnets, setIncludeTestnets } = useWallet();
  const [providers, setProviders] = useState<Array<{
    key: string;
    name: string;
    category: string;
    healthStatus: string;
    responseTimeMs: number | null;
    lastSuccessfulCheck: string | null;
    error?: string;
  }>>([]);

  const loadHealth = () => {
    apiClient.getHealth().then((r) => setProviders(r.providers)).catch(() => undefined);
  };

  useEffect(() => {
    loadHealth();
  }, []);

  const rpcProviders = providers.filter((p) => p.category === 'rpc');

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
        <h1 style={{ margin: 0 }}>Network Management</h1>
        <button className="btn" onClick={loadHealth}>
          <RefreshCw size={15} /> Test RPC Connections
        </button>
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <input
            type="checkbox"
            checked={includeTestnets}
            onChange={(e) => setIncludeTestnets(e.target.checked)}
          />
          Enable Testnets (Ethereum Sepolia, Bitcoin Testnet, Solana Devnet) for development & testing
        </label>
      </div>

      <div className="grid-2">
        {MAINNET_NETWORK_IDS.map((id) => {
          const net = SUPPORTED_NETWORKS[id];
          const rpc = rpcProviders.find((p) => p.key === `rpc_${id}`);
          const st = rpc?.healthStatus ?? 'NOT CONFIGURED';
          return (
            <div key={id} className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3 style={{ margin: 0 }}>{net.name}</h3>
                <span className={`badge ${st === 'CONNECTED' ? 'badge-ok' : st === 'NOT CONFIGURED' ? 'badge-warn' : 'badge-danger'}`}>
                  {st}
                </span>
              </div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 8 }}>
                <div>Architecture: <strong>{net.family.toUpperCase()}</strong> {net.chainId ? `· Chain ID ${net.chainId}` : ''}</div>
                <div>Native Currency: {net.nativeSymbol}</div>
                <div>Derivation: <span className="mono">{net.derivationPathTemplate}</span></div>
                {rpc?.error && <div style={{ marginTop: 4, color: 'var(--warning)' }}>Status: {rpc.error}</div>}
                {rpc?.responseTimeMs !== null && rpc?.responseTimeMs !== undefined && <div>Latency: {rpc.responseTimeMs} ms</div>}
                {rpc?.lastSuccessfulCheck && <div>Last OK: {new Date(rpc.lastSuccessfulCheck).toLocaleTimeString()}</div>}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function SettingsScreen() {
  const {
    theme,
    toggleTheme,
    fiatCurrency,
    setFiatCurrency,
    accounts,
    activeAccountIndex,
    setActiveAccountIndex,
    addDerivedAccount,
    autoLockMinutes,
    setAutoLockMinutes,
    exportEncryptedBackup,
    lockWallet,
    wipeLocalVault,
    authUser,
    authLoading,
    logoutAccount,
    setScreen,
  } = useWallet();

  const handleDownloadBackup = () => {
    const blob = exportEncryptedBackup();
    if (!blob) return;
    const data = new Blob([JSON.stringify(blob, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(data);
    const a = document.createElement('a');
    a.href = url;
    a.download = `elix-encrypted-wallet-backup-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div>
      <h1 style={{ marginTop: 0 }}>ELIX WALLET Settings & Accounts</h1>

      <div className="grid-2">
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Accounts (HD Derivation)</h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
            {accounts.map((acc) => (
              <button
                key={acc.accountIndex}
                className={`btn ${acc.accountIndex === activeAccountIndex ? 'btn-primary' : ''}`}
                style={{ justifyContent: 'space-between' }}
                onClick={() => setActiveAccountIndex(acc.accountIndex)}
              >
                <span>{acc.label}</span>
                <span className="mono" style={{ fontSize: 12 }}>
                  {acc.evmAddress.slice(0, 8)}...{acc.evmAddress.slice(-6)}
                </span>
              </button>
            ))}
          </div>
          <button className="btn" onClick={addDerivedAccount}>+ Derive New Multi-Chain Account</button>
        </div>

        <div className="card">
          <h3 style={{ marginTop: 0 }}>Appearance & Preferences</h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>Theme ({theme})</span>
              <button className="btn" onClick={toggleTheme}>Toggle Dark / Light</button>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>Display Fiat Currency</span>
              <select className="select" style={{ width: 140 }} value={fiatCurrency} onChange={(e) => setFiatCurrency(e.target.value as 'USD' | 'INR')}>
                <option value="USD">USD ($)</option>
                <option value="INR">INR (₹)</option>
              </select>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>Auto-Lock Session (minutes)</span>
              <input
                className="input mono"
                style={{ width: 90 }}
                type="number"
                min={1}
                max={60}
                value={autoLockMinutes}
                onChange={(e) => setAutoLockMinutes(Number(e.target.value))}
              />
            </div>
          </div>
        </div>

        <div className="card">
          <h3 style={{ marginTop: 0 }}>Encrypted Backup & Session</h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <button className="btn btn-primary" onClick={handleDownloadBackup}>
              Export AES-256-GCM Encrypted Backup (.json)
            </button>
            <button className="btn" onClick={lockWallet}>Lock Wallet Now</button>
            <button className="btn btn-danger" onClick={wipeLocalVault}>Wipe Local Device Vault</button>
          </div>
        </div>

        <div className="card">
          <h3 style={{ marginTop: 0 }}>ELIX Account Authentication</h3>
          {authUser ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="badge badge-ok">
                Signed in as {authUser.email} ({authUser.role})
              </div>
              <button className="btn" disabled={authLoading} onClick={() => logoutAccount()}>
                {authLoading ? 'Signing out...' : 'Sign Out of Account'}
              </button>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                Sign in or create an account to sync alerts and view audit logs.
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button className="btn btn-primary" onClick={() => setScreen('login')}>
                  Sign In
                </button>
                <button className="btn" onClick={() => setScreen('register')}>
                  Register Account
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function SecurityCenterScreen() {
  const [health, setHealth] = useState<{
    networkEnvironment: string;
    mainnetTransactionsEnabled: boolean;
    providers: Array<{
      key: string;
      name: string;
      category: string;
      healthStatus: string;
      responseTimeMs: number | null;
      lastSuccessfulCheck: string | null;
      endpointMasked?: string;
      error?: string;
    }>;
  } | null>(null);
  const [logs, setLogs] = useState<any[]>([]);
  const [checkNet, setCheckNet] = useState<NetworkId>('ethereum');
  const [checkAddr, setCheckAddr] = useState('');
  const [checkRes, setCheckRes] = useState<any>(null);

  const refreshHealth = () => {
    apiClient.getHealth().then(setHealth).catch(() => undefined);
    apiClient.getAuditLogs().then((r) => setLogs(r.logs)).catch(() => undefined);
  };

  useEffect(() => {
    refreshHealth();
  }, []);

  const runAddrCheck = async () => {
    const res = await apiClient.verifyAddress(checkNet, checkAddr);
    setCheckRes(res);
  };

  return (
    <div>
      <h1 style={{ marginTop: 0 }}>Security Center & API Health</h1>

      <div className="card" style={{ marginBottom: 16 }}>
        <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
          <ShieldCheck size={20} color="var(--success)" /> Non-Custodial Security Architecture
        </h3>
        <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--text-secondary)', fontSize: 14, lineHeight: 1.7 }}>
          <li>Seed phrases & private keys are encrypted locally using AES-256-GCM + PBKDF2-SHA256 (310,000 iterations).</li>
          <li>Backend middleware enforces strict rejection of any payload containing mnemonic or private key fields.</li>
          <li>Clipboard automatically clears copied addresses after 30 seconds; automatic session lock enforces inactivity timeout.</li>
          <li>No external audit guarantees are claimed without an independent third-party security audit.</li>
        </ul>
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <h3 style={{ marginTop: 0 }}>Address & Suspicious Contract Verification</h3>
        <div style={{ display: 'flex', gap: 10 }}>
          <select className="select" style={{ width: 200 }} value={checkNet} onChange={(e) => setCheckNet(e.target.value as NetworkId)}>
            {MAINNET_NETWORK_IDS.map((id) => (
              <option key={id} value={id}>{SUPPORTED_NETWORKS[id].shortName}</option>
            ))}
          </select>
          <input className="input mono" placeholder="Paste address to inspect..." value={checkAddr} onChange={(e) => setCheckAddr(e.target.value)} />
          <button className="btn btn-primary" onClick={runAddrCheck} disabled={!checkAddr}>Verify</button>
        </div>
        {checkRes && (
          <div style={{ marginTop: 10 }}>
            <span className={`badge ${checkRes.valid && !checkRes.isSuspicious ? 'badge-ok' : 'badge-danger'}`}>
              {checkRes.valid ? (checkRes.isSuspicious ? 'Suspicious / Burn Address' : 'Valid Format & Clean') : 'Invalid Address'}
            </span>
          </div>
        )}
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ marginTop: 0 }}>Centralized API Provider Health</h3>
          <button className="btn" onClick={refreshHealth}>
            <RefreshCw size={14} /> Re-probe All Providers
          </button>
        </div>
        {health && (
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 10 }}>
            Environment: <strong>{health.networkEnvironment.toUpperCase()}</strong> · Mainnet Broadcasts:{' '}
            <strong>{health.mainnetTransactionsEnabled ? 'ENABLED' : 'DISABLED (Safety Gate)'}</strong>
          </div>
        )}
        <table className="table">
          <thead>
            <tr>
              <th>Provider</th>
              <th>Category</th>
              <th>Status</th>
              <th>Response</th>
              <th>Last OK</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {(health?.providers ?? []).map((p) => (
              <tr key={p.key}>
                <td><strong>{p.name}</strong></td>
                <td style={{ textTransform: 'uppercase', fontSize: 12 }}>{p.category}</td>
                <td>
                  <span className={`badge ${p.healthStatus === 'CONNECTED' ? 'badge-ok' : p.healthStatus === 'NOT CONFIGURED' ? 'badge-warn' : 'badge-danger'}`}>
                    {p.healthStatus}
                  </span>
                </td>
                <td className="mono" style={{ fontSize: 12 }}>
                  {p.responseTimeMs !== null ? `${p.responseTimeMs}ms` : '—'}
                </td>
                <td style={{ fontSize: 12 }}>
                  {p.lastSuccessfulCheck ? new Date(p.lastSuccessfulCheck).toLocaleTimeString() : '—'}
                </td>
                <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  {p.error ?? p.endpointMasked ?? 'OK'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Security Audit Logs (Secrets Scrubbed)</h3>
        {logs.length === 0 ? (
          <p style={{ color: 'var(--text-secondary)' }}>No audit events recorded in this session yet.</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Event</th>
                <th>Severity</th>
                <th>Wallet</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((l) => (
                <tr key={l.id}>
                  <td style={{ fontSize: 12 }}>{new Date(l.createdAt).toLocaleString()}</td>
                  <td className="mono" style={{ fontSize: 12 }}>{l.eventType}</td>
                  <td><span className="badge badge-info">{l.severity}</span></td>
                  <td className="mono" style={{ fontSize: 12 }}>{l.walletAddress ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
