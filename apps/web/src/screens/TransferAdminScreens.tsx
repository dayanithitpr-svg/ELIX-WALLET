import React, { useEffect, useMemo, useState } from 'react';
import {
  calculatePlatformFee,
  computeSpendableAndValidateSend,
  getConfiguredAssetsForNetwork,
  getExpectedAddressFormatHint,
  getNetworkEnvironmentLabel,
  getNetworksForEnvironment,
  getTrustedExplorerTxUrl,
  isValidRecipientAddressForNetwork,
  MAINNET_NETWORK_IDS,
  parseDecimalToBaseUnits,
  SUPPORTED_NETWORKS,
  TESTNET_NETWORK_IDS,
  WELL_KNOWN_TOKENS,
  type DerivedAccountAddresses,
  type FeeEstimate,
  type NetworkEnvironment,
  type NetworkId,
  type NormalizedTransaction,
  type TokenBalance,
  type TransactionSimulationResult,
  type TransactionStatus,
} from '@wallet/shared';
import {
  signBitcoinTransaction,
  signEvmTransaction,
  signSolanaSerializedTransaction,
  validateWalletPin,
} from '@wallet/core';
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  Fingerprint,
  Lock,
  QrCode,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { useWallet } from '../state/WalletContext';
import { apiClient } from '../services/apiClient';
import {
  ALL_SUPPORTED_NETWORK_IDS,
  emitWalletRefresh,
  getVisibleNetworkIds,
  invalidateNetworkBalanceCache,
  useNetworkBalances,
  useNetworkHealth,
  useRecentActivity,
} from '../hooks/useWalletData';
import {
  formatDateTimeShort,
  formatNetworkStatus,
  formatTimeShort,
  formatTxStatus,
  formatUserError,
  getAddressForNetwork,
  truncateAddress,
} from '../utils/presentation';
import { detectWebAuthnSupport, type WebAuthnSupportInfo } from '../utils/webauthn';
import { PageHeader } from '../components/layout/PagePrimitives';
import { QrCodeBox } from '../components/QrCodeBox';
import { AccountPasswordPanel } from '../components/AccountPasswordPanel';
import { NetworkCard } from '../components/wallet/NetworkCard';
import { TransactionDetailCard } from '../components/wallet/WalletWidgets';
import { PinInput, PIN_MIN_LENGTH } from '../components/ui/PinInput';
import { StatusBadge } from '../components/ui/StatusBadge';
import { FormField, NetworkSelector } from '../components/ui/FormField';
import { EmptyState, ErrorState, LoadingState } from '../components/ui/States';
import { ConfirmationDialog } from '../components/ui/ConfirmationDialog';
import { QrScannerModal } from '../components/ui/QrScannerModal';
import { ResponsiveTable, type ResponsiveColumn } from '../components/ui/ResponsiveTable';

export function computeSendSafetyState(params: {
  isTestnet: boolean;
  networkSupported: boolean;
  hasFromAddress: boolean;
  mainnetAllowed: boolean | null;
  balanceStatus?: string;
  hasNativeBalance: boolean;
}): {
  isUnsupportedNetwork: boolean;
  isNetworkUnavailable: boolean;
  mainnetSendBlocked: boolean;
  warningMessage: string | null;
} {
  const isUnsupportedNetwork = !params.networkSupported;
  const isNetworkUnavailable = Boolean(
    isUnsupportedNetwork ||
      !params.hasFromAddress ||
      params.balanceStatus === 'api_not_configured' ||
      params.balanceStatus === 'data_unavailable' ||
      (params.balanceStatus === 'error' && !params.hasNativeBalance)
  );
  const mainnetSendBlocked = Boolean(
    !isUnsupportedNetwork &&
      !params.isTestnet &&
      params.mainnetAllowed === false &&
      !isNetworkUnavailable
  );

  let warningMessage: string | null = null;
  if (isUnsupportedNetwork || isNetworkUnavailable) {
    warningMessage = null;
  } else if (mainnetSendBlocked) {
    warningMessage = 'Mainnet transactions are currently disabled in safety mode.';
  }

  return {
    isUnsupportedNetwork,
    isNetworkUnavailable,
    mainnetSendBlocked,
    warningMessage,
  };
}

export function SendScreen() {
  const wallet = useWallet();
  const {
    activeAccount,
    activeAccountIndex,
    activeMnemonic,
    selectedNetworkId,
    setSelectedNetworkId,
    goBack,
    setScreen,
  } = wallet;
  const customTokens = wallet.customTokens ?? [];

  const [envFilter, setEnvFilter] = useState<NetworkEnvironment>(() =>
    SUPPORTED_NETWORKS[selectedNetworkId]?.isTestnet ? 'testnet' : 'mainnet'
  );
  const envNetworks = useMemo(() => getNetworksForEnvironment(envFilter), [envFilter]);
  const [networkId, setNetworkId] = useState<NetworkId>(() =>
    envNetworks.includes(selectedNetworkId) ? selectedNetworkId : (envNetworks[0] ?? 'ethereum')
  );
  const [mainnetAllowed, setMainnetAllowed] = useState<boolean | null>(null);
  const [selectedTokenKey, setSelectedTokenKey] = useState<string>('native');
  const [toAddress, setToAddress] = useState('');
  const [amount, setAmount] = useState('');
  const feeTier = 'standard' as const;
  const [fees, setFees] = useState<FeeEstimate | null>(null);
  const [simResult, setSimResult] = useState<TransactionSimulationResult | null>(null);
  const [addrCheck, setAddrCheck] = useState<{ valid: boolean; isSuspicious: boolean } | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ tone: 'ok' | 'danger' | 'info'; message: string } | null>(null);
  const [submittedTx, setSubmittedTx] = useState<{
    hash: string;
    networkId: NetworkId;
    status: TransactionStatus;
    confirmations?: number;
    symbol: string;
    amount: string;
  } | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [sending, setSending] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [qrScannerOpen, setQrScannerOpen] = useState(false);

  const net = SUPPORTED_NETWORKS[networkId];
  const envBadgeLabel = getNetworkEnvironmentLabel(networkId);
  const fromAddress = getAddressForNetwork(activeAccount, networkId);

  useEffect(() => {
    if (!SUPPORTED_NETWORKS[selectedNetworkId]) return;
    setEnvFilter(SUPPORTED_NETWORKS[selectedNetworkId].isTestnet ? 'testnet' : 'mainnet');
    setNetworkId(selectedNetworkId);
  }, [selectedNetworkId]);

  useEffect(() => {
    let active = true;
    apiClient
      .getNetworksStatus()
      .then((res) => {
        if (active) {
          setMainnetAllowed(Boolean(res.mainnetTransactionsEnabled));
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const handleSelectEnvironment = (nextEnv: NetworkEnvironment) => {
    const nextNets = getNetworksForEnvironment(nextEnv);
    const nextNetId = nextNets[0] ?? (nextEnv === 'testnet' ? 'sepolia' : 'ethereum');
    setEnvFilter(nextEnv);
    setNetworkId(nextNetId);
    setSelectedNetworkId?.(nextNetId);
    setSelectedTokenKey('native');
    setToAddress('');
    setAmount('');
    setFees(null);
    setSimResult(null);
    setAddrCheck(null);
    setStatusMsg(null);
    setSubmittedTx(null);
  };

  const handleSelectNetwork = (nextNetId: NetworkId) => {
    const nextNet = SUPPORTED_NETWORKS[nextNetId];
    setEnvFilter(nextNet?.isTestnet ? 'testnet' : 'mainnet');
    setNetworkId(nextNetId);
    setSelectedNetworkId?.(nextNetId);
    setSelectedTokenKey('native');
    setAmount('');
    setFees(null);
    setSimResult(null);
    setAddrCheck(null);
    setStatusMsg(null);
    setSubmittedTx(null);
  };
  const {
    balanceResult,
    loading: balanceLoading,
    error: balanceError,
    refresh: refreshBalance,
  } = useNetworkBalances(networkId, fromAddress);

  const safetyState = computeSendSafetyState({
    isTestnet: Boolean(net?.isTestnet),
    networkSupported: Boolean(net),
    hasFromAddress: !activeAccount || Boolean(fromAddress),
    mainnetAllowed,
    balanceStatus: balanceResult?.status,
    hasNativeBalance: Boolean(balanceResult?.nativeBalance),
  });
  const isUnsupportedNetwork = safetyState.isUnsupportedNetwork;
  const isAddressUnavailableOnNetwork = Boolean(activeAccount && !fromAddress);
  const isNetworkUnavailable = safetyState.isNetworkUnavailable;
  const mainnetSendBlocked = safetyState.mainnetSendBlocked;

  const tokenOptions = useMemo<TokenBalance[]>(() => {
    const nativeFallback: TokenBalance = balanceResult?.nativeBalance ?? {
      networkId,
      contractAddress: null,
      symbol: net.nativeSymbol,
      name: net.nativeName,
      decimals: net.nativeDecimals,
      rawBalance: '0',
      formattedBalance: '0',
      coingeckoId: net.coingeckoId,
      isNative: true,
    };

    const byAddress = new Map<string, TokenBalance>();
    for (const tok of balanceResult?.tokens ?? []) {
      if (tok.contractAddress) {
        const normKey =
          net.family === 'evm' ? tok.contractAddress.toLowerCase() : tok.contractAddress;
        byAddress.set(normKey, tok);
      }
    }

    for (const wk of WELL_KNOWN_TOKENS) {
      if (wk.networkId !== networkId) continue;
      const normKey = net.family === 'evm' ? wk.address.toLowerCase() : wk.address;
      if (!byAddress.has(normKey)) {
        byAddress.set(normKey, {
          networkId,
          contractAddress: wk.address,
          symbol: wk.symbol,
          name: wk.name,
          decimals: wk.decimals,
          rawBalance: '0',
          formattedBalance: '0',
          coingeckoId: wk.coingeckoId,
          logoUri: wk.logoUri,
          isNative: false,
        });
      }
    }

    for (const ct of customTokens) {
      if (ct.networkId !== networkId) continue;
      const normKey = net.family === 'evm' ? ct.contractAddress.toLowerCase() : ct.contractAddress;
      if (!byAddress.has(normKey)) {
        byAddress.set(normKey, {
          networkId,
          contractAddress: ct.contractAddress,
          symbol: ct.symbol,
          name: ct.name,
          decimals: ct.decimals,
          rawBalance: '0',
          formattedBalance: '0',
          coingeckoId: ct.coingeckoId,
          logoUri: ct.logoUri,
          isNative: false,
        });
      }
    }

    return [nativeFallback, ...Array.from(byAddress.values())];
  }, [balanceResult, networkId, net, customTokens]);

  const selectedToken = useMemo(
    () =>
      selectedTokenKey === 'native'
        ? tokenOptions[0]
        : tokenOptions.find((t) => {
            if (!t.contractAddress) return false;
            return net.family === 'evm'
              ? t.contractAddress.toLowerCase() === selectedTokenKey.toLowerCase()
              : t.contractAddress === selectedTokenKey;
          }) ?? tokenOptions[0],
    [selectedTokenKey, tokenOptions, net.family]
  );

  const isNativeToken = selectedToken.isNative || !selectedToken.contractAddress;
  const nativeBalance = balanceResult?.nativeBalance ?? tokenOptions[0];
  const estimatedGasFeeFormatted = fees?.[feeTier]?.estimatedFeeNative;

  const amountValidation = useMemo(
    () =>
      computeSpendableAndValidateSend({
        amountText: amount,
        decimals: selectedToken.decimals,
        family: net.family,
        isNative: isNativeToken,
        assetRawBalance: selectedToken.rawBalance,
        nativeRawBalance: nativeBalance.rawBalance,
        estimatedGasFeeNativeFormatted: estimatedGasFeeFormatted,
        nativeDecimals: net.nativeDecimals,
      }),
    [
      amount,
      selectedToken.decimals,
      selectedToken.rawBalance,
      net.family,
      net.nativeDecimals,
      isNativeToken,
      nativeBalance.rawBalance,
      estimatedGasFeeFormatted,
    ]
  );

  const unsupportedTokenSend = !isNativeToken && net.family !== 'evm';
  const clientAddrValidation = useMemo(
    () => (toAddress.trim() ? isValidRecipientAddressForNetwork(networkId, toAddress) : null),
    [networkId, toAddress]
  );

  useEffect(() => {
    if (!submittedTx || (submittedTx.status !== 'pending' && submittedTx.status !== 'confirming')) {
      return;
    }
    let cancelled = false;
    let attempts = 0;
    const intervalId = setInterval(() => {
      attempts += 1;
      if (attempts > 15) {
        clearInterval(intervalId);
        return;
      }
      apiClient
        .getTransactionStatus(submittedTx.networkId, submittedTx.hash)
        .then((res) => {
          if (cancelled || res.status !== 'ok' || !res.data) return;
          setSubmittedTx((curr) =>
            curr && curr.hash === submittedTx.hash
              ? {
                  ...curr,
                  status: res.data!.status,
                  confirmations: res.data!.confirmations,
                }
              : curr
          );
          if (res.data.status === 'confirmed' || res.data.status === 'failed') {
            if (res.data.status === 'confirmed') {
              invalidateNetworkBalanceCache(submittedTx.networkId, fromAddress);
            }
            emitWalletRefresh({ reason: 'tx_submitted', networkId: submittedTx.networkId });
            void refreshBalance();
          }
        })
        .catch(() => undefined);
    }, 4_000);
    return () => {
      cancelled = true;
      clearInterval(intervalId);
    };
  }, [submittedTx?.hash, submittedTx?.networkId, submittedTx?.status, refreshBalance]);

  const platformFeePreview = useMemo(() => {
    const parsedUnits = parseDecimalToBaseUnits(amount, selectedToken.decimals) ?? 0n;
    return calculatePlatformFee({
      networkId,
      operationType: 'send',
      amountBaseUnits: parsedUnits.toString(),
      assetDecimals: selectedToken.decimals,
      assetSymbol: selectedToken.symbol,
      senderAddress: fromAddress || undefined,
      recipientAddress: toAddress || undefined,
    });
  }, [networkId, amount, selectedToken.decimals, selectedToken.symbol, fromAddress, toAddress]);

  const platformFeeLabel = platformFeePreview.applied
    ? `${platformFeePreview.feeFormatted} ${platformFeePreview.feeAsset}`
    : `0 ${selectedToken.symbol} (Disabled)`;

  useEffect(() => {
    setSelectedTokenKey('native');
    setAmount('');
    setFees(null);
    setSimResult(null);
    setAddrCheck(null);
    setStatusMsg(null);
    if (!fromAddress) return;
    apiClient
      .getNetworkFees(networkId, fromAddress, toAddress || undefined)
      .then((res) => {
        if (res.status === 'ok' && res.data) {
          setFees(res.data);
        }
      })
      .catch(() => {
        // Internal gas estimate failure is handled safely during validation/execution.
      });
  }, [networkId, fromAddress]);

  const handleSelectMax = () => {
    if (isNativeToken && !fees) {
      setStatusMsg({
        tone: 'info',
        message: 'Estimating gas fee before computing MAX spendable amount.',
      });
      return;
    }
    setAmount(amountValidation.spendableFormatted);
    setStatusMsg(null);
  };

  const handleVerifyAndSimulate = async () => {
    setStatusMsg(null);
    const formatCheck = isValidRecipientAddressForNetwork(networkId, toAddress);
    if (!formatCheck.valid) {
      setAddrCheck({ valid: false, isSuspicious: false });
      setSimResult(null);
      setStatusMsg({ tone: 'danger', message: formatCheck.reason ?? 'Invalid recipient address.' });
      return;
    }
    setVerifying(true);
    try {
      const check = await apiClient.verifyAddress(networkId, toAddress);
      setAddrCheck({ valid: check.valid, isSuspicious: check.isSuspicious });

      if (net.family === 'evm' && net.chainId && check.valid && isNativeToken) {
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
    } catch (err) {
      setStatusMsg({
        tone: 'danger',
        message: formatUserError(err, 'Unable to validate recipient address right now.'),
      });
    } finally {
      setVerifying(false);
    }
  };

  const handleConfirmAndSend = async () => {
    if (
      !activeMnemonic ||
      !fromAddress ||
      !toAddress ||
      !amount ||
      !amountValidation.valid ||
      unsupportedTokenSend ||
      mainnetSendBlocked
    ) {
      return;
    }
    const fromFormat = isValidRecipientAddressForNetwork(networkId, fromAddress);
    const toFormat = isValidRecipientAddressForNetwork(networkId, toAddress);
    if (!fromFormat.valid || !toFormat.valid) {
      setConfirmOpen(false);
      setStatusMsg({
        tone: 'danger',
        message: toFormat.reason ?? fromFormat.reason ?? 'Invalid address for selected network.',
      });
      return;
    }
    setConfirmOpen(false);
    setSending(true);
    setStatusMsg(null);
    const tokenIdentifier = isNativeToken ? 'native' : selectedToken.contractAddress ?? 'native';
    try {
      if (net.family === 'evm' && net.chainId) {
        const prep = await apiClient.prepareEvmTx(networkId, {
          from: fromAddress,
          to: toAddress,
          amountFormatted: amount,
          tokenContractAddress: isNativeToken ? null : selectedToken.contractAddress,
          tokenDecimals: isNativeToken ? undefined : selectedToken.decimals,
        });
        if (Number(prep.unsignedTx.chainId) !== net.chainId) {
          throw new Error(`Chain ID mismatch: expected ${net.chainId}, got ${prep.unsignedTx.chainId}`);
        }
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
        const bc = await apiClient.broadcastTransaction(networkId, signed, fromAddress, {
          toAddress,
          amount,
          symbol: selectedToken.symbol,
          tokenIdentifier,
          txType: 'send',
        });
        if (bc.status === 'ok' && bc.data?.txHash) {
          setSubmittedTx({
            hash: bc.data.txHash,
            networkId,
            status: 'pending',
            symbol: selectedToken.symbol,
            amount,
          });
          setStatusMsg({ tone: 'ok', message: `Transaction submitted (${bc.data.txHash})` });
          emitWalletRefresh({ reason: 'tx_submitted', networkId });
          void refreshBalance();
        } else {
          setStatusMsg({ tone: 'danger', message: formatUserError(bc.message ?? 'Transaction failed') });
        }
      } else if (net.family === 'bitcoin') {
        const amountSats = Math.round(Number(amount) * 100_000_000);
        const satPerVByte = Number(fees?.[feeTier].raw.satPerVByte ?? 5);
        const prep = await apiClient.prepareBitcoinTx(networkId, {
          fromAddress,
          toAddress,
          amountSats,
          satPerVByte,
        });
        if (Boolean(prep.unsignedTx?.testnet) !== net.isTestnet) {
          throw new Error(`Bitcoin network mismatch: expected ${net.name}`);
        }
        const signed = signBitcoinTransaction(activeMnemonic, activeAccountIndex, prep.unsignedTx);
        const bc = await apiClient.broadcastTransaction(networkId, signed.rawTxHex, fromAddress, {
          toAddress,
          amount,
          symbol: net.nativeSymbol,
          tokenIdentifier: 'native',
          txType: 'send',
        });
        if (bc.status === 'ok' && bc.data?.txHash) {
          setSubmittedTx({
            hash: bc.data.txHash,
            networkId,
            status: 'pending',
            symbol: net.nativeSymbol,
            amount,
          });
          setStatusMsg({ tone: 'ok', message: `Bitcoin transfer submitted (${bc.data.txHash})` });
          emitWalletRefresh({ reason: 'tx_submitted', networkId });
          void refreshBalance();
        } else {
          setStatusMsg({ tone: 'danger', message: formatUserError(bc.message ?? 'Transaction failed') });
        }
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
        const bc = await apiClient.broadcastTransaction(networkId, signed, fromAddress, {
          toAddress,
          amount,
          symbol: net.nativeSymbol,
          tokenIdentifier: 'native',
          txType: 'send',
        });
        if (bc.status === 'ok' && bc.data?.txHash) {
          setSubmittedTx({
            hash: bc.data.txHash,
            networkId,
            status: 'pending',
            symbol: net.nativeSymbol,
            amount,
          });
          setStatusMsg({ tone: 'ok', message: `Solana transfer submitted (${bc.data.txHash})` });
          emitWalletRefresh({ reason: 'tx_submitted', networkId });
          void refreshBalance();
        } else {
          setStatusMsg({ tone: 'danger', message: formatUserError(bc.message ?? 'Transaction failed') });
        }
      }
    } catch (err) {
      setStatusMsg({
        tone: 'danger',
        message: formatUserError(err, 'Unable to complete transaction.'),
      });
    } finally {
      setSending(false);
    }
  };

  const submittedExplorerUrl = submittedTx
    ? getTrustedExplorerTxUrl(submittedTx.networkId, submittedTx.hash)
    : null;

  return (
    <div>
      <PageHeader
        title="Send Crypto"
        subtitle="Verify the recipient and review available balances and network fees before signing."
        onBack={() => (goBack ? goBack('home') : setScreen('home'))}
        backLabel="Back"
      />

      <div className="card" style={{ maxWidth: 660 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <div className="field-label" style={{ marginBottom: 6 }}>
              Network Environment
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }} role="group" aria-label="Send Network Environment">
              <button
                type="button"
                className={`btn btn-sm ${envFilter === 'mainnet' ? 'btn-primary' : ''}`}
                aria-pressed={envFilter === 'mainnet'}
                onClick={() => handleSelectEnvironment('mainnet')}
              >
                Mainnet
              </button>
              <button
                type="button"
                className={`btn btn-sm ${envFilter === 'testnet' ? 'btn-primary' : ''}`}
                aria-pressed={envFilter === 'testnet'}
                onClick={() => handleSelectEnvironment('testnet')}
              >
                Testnet
              </button>
            </div>
          </div>

          <NetworkSelector
            id="send-network"
            value={networkId}
            networks={envNetworks}
            onChange={handleSelectNetwork}
          />

          {isNetworkUnavailable && !balanceLoading && (
            <StatusBadge tone="warn">
              {isAddressUnavailableOnNetwork
                ? `Your active imported wallet does not support ${net?.name ?? networkId}. Import or switch to a compatible wallet.`
                : `${net?.name ?? networkId} is currently unavailable or unsupported for transfers.`}
            </StatusBadge>
          )}

          {safetyState.warningMessage && (
            <StatusBadge tone="warn">
              {safetyState.warningMessage}
            </StatusBadge>
          )}

          <div
            className="card-subtle"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              padding: '12px 14px',
              fontSize: 13,
            }}
            aria-label="Selected Network Balance"
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span>
                <strong>Selected Network:</strong> {net.name}
                {net.chainId !== null ? ` (Chain ID ${net.chainId})` : ''}
              </span>
              <StatusBadge tone={net.isTestnet ? 'warn' : 'ok'}>
                {envBadgeLabel}
              </StatusBadge>
            </div>
            {balanceLoading && !balanceResult ? (
              <div style={{ color: 'var(--text-muted)' }}>Checking balance on {net.shortName}...</div>
            ) : balanceError && !balanceResult?.nativeBalance ? (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ color: 'var(--danger)' }}>{balanceError}</span>
                <button type="button" className="btn btn-sm" onClick={() => void refreshBalance()}>
                  Retry
                </button>
              </div>
            ) : (
              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <span>
                  Available {net.nativeSymbol} Balance:{' '}
                  <strong className="mono">
                    {nativeBalance.formattedBalance} {net.nativeSymbol}
                  </strong>
                </span>
                {!isNativeToken && (
                  <span>
                    Selected Token Balance:{' '}
                    <strong className="mono">
                      {selectedToken.formattedBalance} {selectedToken.symbol}
                    </strong>
                  </span>
                )}
              </div>
            )}
          </div>

          <FormField label="From Address" htmlFor="send-from">
            <input id="send-from" className="input mono" readOnly value={fromAddress} />
          </FormField>

          {tokenOptions.length > 1 && (
            <FormField label="Asset to Send" htmlFor="send-token">
              <select
                id="send-token"
                className="select"
                value={selectedTokenKey}
                onChange={(e) => {
                  setSelectedTokenKey(e.target.value);
                  setAmount('');
                  setSimResult(null);
                  setStatusMsg(null);
                }}
              >
                {tokenOptions.map((tok) => {
                  const key = tok.contractAddress ?? 'native';
                  return (
                    <option key={key} value={key}>
                      {tok.symbol} — {tok.isNative ? 'Native' : 'Token'} ({tok.name}) (Available: {tok.formattedBalance} {tok.symbol})
                    </option>
                  );
                })}
              </select>
            </FormField>
          )}

          {!isNativeToken && selectedToken.contractAddress && (
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: -8 }}>
              Contract / Mint:{' '}
              <span className="mono">{selectedToken.contractAddress}</span>
            </div>
          )}

          {unsupportedTokenSend && (
            <StatusBadge tone="warn">
              SPL token transfers are not yet supported in Send; select native {net.nativeSymbol} or an EVM token.
            </StatusBadge>
          )}

          <FormField
            label="Recipient Address"
            htmlFor="send-to"
            hint={`Expected format: ${getExpectedAddressFormatHint(networkId)}`}
            error={clientAddrValidation && !clientAddrValidation.valid ? clientAddrValidation.reason : null}
          >
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                id="send-to"
                className="input mono"
                style={{ flex: 1 }}
                placeholder={getExpectedAddressFormatHint(networkId)}
                value={toAddress}
                onChange={(e) => {
                  setToAddress(e.target.value);
                  setAddrCheck(null);
                }}
              />
              <button
                type="button"
                className="btn"
                aria-label="Scan recipient QR code"
                onClick={() => setQrScannerOpen(true)}
                style={{ flexShrink: 0 }}
              >
                <QrCode size={16} /> Scan
              </button>
            </div>
          </FormField>

          <QrScannerModal
            open={qrScannerOpen}
            networkId={networkId}
            onScanSuccess={(scannedAddress) => {
              setToAddress(scannedAddress);
              setAddrCheck(null);
              setStatusMsg(null);
              setQrScannerOpen(false);
            }}
            onClose={() => setQrScannerOpen(false)}
          />

          <div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                marginBottom: 6,
                flexWrap: 'wrap',
              }}
            >
              <label htmlFor="send-amount" className="field-label" style={{ margin: 0 }}>
                Amount ({selectedToken.symbol})
              </label>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                <span style={{ color: 'var(--text-secondary)' }}>
                  Available:{' '}
                  <strong className="mono">
                    {selectedToken.formattedBalance} {selectedToken.symbol}
                  </strong>
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={handleSelectMax}
                  disabled={balanceLoading || !balanceResult || (isNativeToken && !fees)}
                >
                  MAX
                </button>
              </div>
            </div>
            <input
              id="send-amount"
              className="input mono"
              type="text"
              inputMode="decimal"
              placeholder="0.0"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
            {amountValidation.error && (
              <div style={{ color: 'var(--danger)', fontSize: 12, marginTop: 6 }}>
                {amountValidation.error}
              </div>
            )}
          </div>

          <div
            className="card-subtle"
            style={{
              display: 'grid',
              gap: 6,
              fontSize: 13,
              padding: '10px 12px',
              borderRadius: 'var(--radius-md)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
              <span style={{ color: 'var(--text-muted)' }}>Transaction Amount</span>
              <span className="mono" style={{ fontWeight: 500 }}>
                {amount || '0'} {selectedToken.symbol}
              </span>
            </div>
            {platformFeePreview.applied && (
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                <span style={{ color: 'var(--text-muted)' }}>ELIX WALLET Platform Fee</span>
                <span className="mono">{platformFeeLabel}</span>
              </div>
            )}
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 4 }}>
            <button
              type="button"
              className="btn"
              onClick={handleVerifyAndSimulate}
              disabled={verifying || !toAddress}
            >
              {verifying ? 'Checking...' : 'Check Address & Preview'}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={
                sending ||
                mainnetSendBlocked ||
                isNetworkUnavailable ||
                !toAddress ||
                !amount ||
                !amountValidation.valid ||
                unsupportedTokenSend ||
                !balanceResult ||
                clientAddrValidation?.valid === false ||
                addrCheck?.valid === false
              }
              onClick={() => setConfirmOpen(true)}
            >
              {sending ? 'Sending...' : 'Review & Send'}
            </button>
          </div>
        </div>

        {addrCheck && (
          <div style={{ marginTop: 14 }}>
            <StatusBadge tone={addrCheck.valid && !addrCheck.isSuspicious ? 'ok' : 'danger'}>
              {!addrCheck.valid
                ? 'Invalid address format for this network'
                : addrCheck.isSuspicious
                  ? 'Warning: Burn or suspicious address detected'
                  : 'Address format verified'}
            </StatusBadge>
          </div>
        )}

        {simResult && (
          <div className="card-subtle" style={{ marginTop: 14, fontSize: 13 }}>
            <div>
              <strong>Transaction Preview:</strong>{' '}
              {simResult.simulatedSuccess === true
                ? 'Simulation passed'
                : simResult.simulatedSuccess === false
                  ? 'Transaction likely to fail'
                  : 'Preview unavailable on this network'}
            </div>
            {simResult.warnings.map((w, i) => (
              <div
                key={i}
                style={{
                  color: w.severity === 'critical' ? 'var(--danger)' : 'var(--warning)',
                  marginTop: 6,
                }}
              >
                • <strong>{w.title}:</strong> {w.description}
              </div>
            ))}
          </div>
        )}

        {statusMsg && (
          <div style={{ marginTop: 14 }}>
            <StatusBadge tone={statusMsg.tone}>{statusMsg.message}</StatusBadge>
          </div>
        )}

        {submittedTx && (() => {
          const txNet = SUPPORTED_NETWORKS[submittedTx.networkId];
          const txEnvLabel = getNetworkEnvironmentLabel(submittedTx.networkId);
          const txSt = formatTxStatus(submittedTx.status);
          return (
            <div className="card-subtle" style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <strong>{txNet.name}</strong>
                  <StatusBadge tone={txNet.isTestnet ? 'warn' : 'ok'}>{txEnvLabel}</StatusBadge>
                </div>
                <StatusBadge tone={txSt.tone}>
                  {txSt.label}
                  {typeof submittedTx.confirmations === 'number' && submittedTx.confirmations > 0
                    ? ` (${submittedTx.confirmations} conf)`
                    : ''}
                </StatusBadge>
              </div>
              <div className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)', wordBreak: 'break-all' }}>
                {submittedTx.hash}
              </div>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                {submittedExplorerUrl && (
                  <a
                    href={submittedExplorerUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-sm"
                  >
                    <ExternalLink size={13} /> View on {txNet.shortName} Explorer
                  </a>
                )}
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setScreen('history')}>
                  View in Activity
                </button>
              </div>
            </div>
          );
        })()}
      </div>

      <ConfirmationDialog
        open={confirmOpen}
        title="Confirm Transfer"
        description={`Review your transfer on ${net.name} (${envBadgeLabel}). Transactions cannot be reversed once confirmed.`}
        details={[
          { label: 'Environment', value: `${envBadgeLabel}${net.chainId !== null ? ` (Chain ID ${net.chainId})` : ''}` },
          { label: 'Network', value: net.name },
          {
            label: 'Asset',
            value: isNativeToken
              ? `${selectedToken.symbol} — Native`
              : `${selectedToken.symbol} — Token (${truncateAddress(selectedToken.contractAddress ?? '')})`,
          },
          { label: 'From', value: fromAddress },
          { label: 'Recipient', value: toAddress },
          { label: 'Amount', value: `${amount || '0'} ${selectedToken.symbol}` },
          ...(platformFeePreview.applied
            ? [{ label: 'ELIX WALLET Platform Fee', value: platformFeeLabel }]
            : []),
        ]}
        confirmLabel="Sign & Send"
        busy={sending}
        onConfirm={handleConfirmAndSend}
        onCancel={() => setConfirmOpen(false)}
      />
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

  if (!address.trim() || !isValidRecipientAddressForNetwork(networkId, address).valid) {
    return {
      status: 'unavailable',
      address: '',
      derivationPath: '',
      message: 'No valid derived address available for the selected network.',
    };
  }

  return {
    status: 'ready',
    address,
    derivationPath,
  };
}

export function filterReceivingNetworks(networkIds: NetworkId[], query: string): NetworkId[] {
  const q = query.trim().toLowerCase();
  if (!q) return networkIds;
  return networkIds.filter((id) => {
    const net = SUPPORTED_NETWORKS[id];
    if (!net) return false;
    return (
      net.name.toLowerCase().includes(q) ||
      net.shortName.toLowerCase().includes(q) ||
      net.nativeSymbol.toLowerCase().includes(q) ||
      net.id.toLowerCase().includes(q)
    );
  });
}

export function formatReceiveQrPayload(
  networkId: NetworkId,
  address: string,
  usePaymentUri = false
): string {
  const trimmed = address.trim();
  if (!trimmed || !isValidRecipientAddressForNetwork(networkId, trimmed).valid) return '';
  if (!usePaymentUri) return trimmed;
  const net = SUPPORTED_NETWORKS[networkId];
  if (!net) return '';
  if (net.family === 'bitcoin') return `bitcoin:${trimmed}`;
  if (net.family === 'solana') {
    return networkId === 'solana-devnet' ? `solana:${trimmed}?cluster=devnet` : `solana:${trimmed}`;
  }
  return net.chainId ? `ethereum:${trimmed}@${net.chainId}` : `ethereum:${trimmed}`;
}

export async function copyAddressWithFallback(
  text: string,
  preferredCopy?: (val: string) => Promise<void>
): Promise<boolean> {
  if (!text) return false;
  if (preferredCopy) {
    try {
      await preferredCopy(text);
      return true;
    } catch {
      // Fall through to browser DOM fallback
    }
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }
  if (typeof document !== 'undefined') {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', 'true');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      const copied = typeof document.execCommand === 'function' && document.execCommand('copy');
      document.body.removeChild(textarea);
      return copied;
    } catch {
      return false;
    }
  }
  return false;
}

function SmallQrIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="1.5" y="1.5" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="1.5" />
      <rect x="9.5" y="1.5" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="1.5" />
      <rect x="1.5" y="9.5" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="1.5" />
      <rect x="10" y="10" width="2" height="2" fill="currentColor" />
      <rect x="13" y="10" width="2" height="2" fill="currentColor" />
      <rect x="10" y="13" width="2" height="2" fill="currentColor" />
      <rect x="13" y="13" width="2" height="2" fill="currentColor" />
    </svg>
  );
}

export function ReceiveScreen() {
  const {
    hasVault,
    isUnlocked,
    activeAccount,
    copyWithAutoClear,
    customTokens = [],
    selectedNetworkId,
    setSelectedNetworkId,
    setScreen,
    goBack,
  } = useWallet();
  const [envFilter, setEnvFilter] = useState<NetworkEnvironment>(() =>
    SUPPORTED_NETWORKS[selectedNetworkId]?.isTestnet ? 'testnet' : 'mainnet'
  );
  const availableNets = useMemo(() => getNetworksForEnvironment(envFilter), [envFilter]);
  const [networkId, setNetworkId] = useState<NetworkId>(() =>
    availableNets.includes(selectedNetworkId) ? selectedNetworkId : (availableNets[0] ?? 'ethereum')
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [usePaymentUri, setUsePaymentUri] = useState(false);
  const [qrModalOpen, setQrModalOpen] = useState(true);
  const [copiedNetworkId, setCopiedNetworkId] = useState<NetworkId | null>(null);
  const [copiedTokenAddr, setCopiedTokenAddr] = useState<string | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);

  const handleSelectEnvironment = (nextEnv: NetworkEnvironment) => {
    const nextNets = getNetworksForEnvironment(nextEnv);
    const nextNetId = nextNets[0] ?? (nextEnv === 'testnet' ? 'sepolia' : 'ethereum');
    setEnvFilter(nextEnv);
    setNetworkId(nextNetId);
    setSelectedNetworkId?.(nextNetId);
    setSearchQuery('');
  };

  const handleSelectReceiveNetwork = (nextNetId: NetworkId) => {
    const nextNet = SUPPORTED_NETWORKS[nextNetId];
    setEnvFilter(nextNet?.isTestnet ? 'testnet' : 'mainnet');
    setNetworkId(nextNetId);
    setSelectedNetworkId?.(nextNetId);
    setQrModalOpen(true);
  };

  const net = SUPPORTED_NETWORKS[networkId];
  const envBadgeLabel = getNetworkEnvironmentLabel(networkId);
  const target = resolveReceiveTarget({
    hasVault,
    isUnlocked,
    activeAccount,
    networkId,
  });

  const { balanceResult } = useNetworkBalances(
    networkId,
    target.status === 'ready' ? target.address : ''
  );

  const supportedAssets = useMemo(() => {
    const registryAssets = getConfiguredAssetsForNetwork(networkId, customTokens);
    const discovered = (balanceResult?.tokens ?? []).filter(
      (t) => t.contractAddress && t.networkId === networkId
    );
    const byAddr = new Map(
      registryAssets.tokens.map((t) => [
        net.family === 'evm' ? t.address.toLowerCase() : t.address,
        {
          address: t.address,
          symbol: t.symbol,
          name: t.name,
          balance: undefined as string | undefined,
        },
      ])
    );
    for (const d of discovered) {
      if (!d.contractAddress) continue;
      const key = net.family === 'evm' ? d.contractAddress.toLowerCase() : d.contractAddress;
      const existing = byAddr.get(key);
      if (existing) {
        existing.balance = d.formattedBalance;
      } else {
        byAddr.set(key, {
          address: d.contractAddress,
          symbol: d.symbol,
          name: d.name,
          balance: d.formattedBalance,
        });
      }
    }
    return {
      native: {
        ...registryAssets.native,
        balance: balanceResult?.nativeBalance?.formattedBalance,
      },
      tokens: Array.from(byAddr.values()),
    };
  }, [networkId, customTokens, balanceResult, net.family]);

  useEffect(() => {
    setCopiedNetworkId(null);
    setCopiedTokenAddr(null);
    setCopyFeedback(null);
  }, [target.address, networkId]);

  const filteredNetworks = filterReceivingNetworks(availableNets, searchQuery).filter((id) => {
    const t = resolveReceiveTarget({ hasVault, isUnlocked, activeAccount, networkId: id });
    return t.status === 'ready';
  });

  const handleCopyForNetwork = async (targetNetId: NetworkId, fullAddress: string) => {
    if (!fullAddress) return;
    const ok = await copyAddressWithFallback(fullAddress, copyWithAutoClear);
    if (ok) {
      setCopiedNetworkId(targetNetId);
      setCopyFeedback(
        `Copied full ${SUPPORTED_NETWORKS[targetNetId]?.shortName ?? targetNetId} address (auto-clears in 30s).`
      );
      setTimeout(() => {
        setCopiedNetworkId((curr) => (curr === targetNetId ? null : curr));
      }, 2000);
    } else {
      setCopyFeedback('Clipboard unavailable — please select and copy the full address below.');
    }
  };

  const handleCopyTokenAddress = async (addr: string) => {
    const ok = await copyAddressWithFallback(addr, copyWithAutoClear);
    if (ok) {
      setCopiedTokenAddr(addr);
      setTimeout(() => {
        setCopiedTokenAddr((curr) => (curr === addr ? null : curr));
      }, 2000);
    }
  };

  const qrPayload =
    target.status === 'ready'
      ? formatReceiveQrPayload(networkId, target.address, usePaymentUri)
      : '';

  const paymentUriLabel =
    net.family === 'bitcoin'
      ? 'bitcoin:'
      : net.family === 'solana'
        ? networkId === 'solana-devnet'
          ? 'solana:...cluster=devnet'
          : 'solana:'
        : net.chainId
          ? `ethereum:...@${net.chainId}`
          : 'ethereum:';

  return (
    <div>
      <PageHeader
        title="Receive Crypto"
        subtitle="Select a network to copy your derived address or scan its QR code."
        onBack={() => (goBack ? goBack('home') : setScreen('home'))}
        backLabel="Back"
      />

      {target.status === 'empty' && (
        <div className="card" style={{ maxWidth: 560, textAlign: 'center' }}>
          <EmptyState
            title="Wallet required"
            description={target.message ?? 'Create or import a wallet to receive crypto.'}
            action={
              <>
                <button type="button" className="btn btn-primary" onClick={() => setScreen('create-wallet')}>
                  Create Wallet
                </button>
                <button type="button" className="btn" onClick={() => setScreen('import-wallet')}>
                  Import Wallet
                </button>
              </>
            }
          />
        </div>
      )}

      {target.status === 'locked' && (
        <div className="card" style={{ maxWidth: 560, textAlign: 'center' }}>
          <EmptyState
            title="Wallet locked"
            description={target.message ?? 'Unlock your wallet to receive crypto.'}
            action={
              <button type="button" className="btn btn-primary" onClick={() => setScreen('login')}>
                Unlock Wallet
              </button>
            }
          />
        </div>
      )}

      {(target.status === 'ready' || target.status === 'unavailable') && (
        <div className="dashboard-split">
          <div className="card">
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                marginBottom: 12,
                flexWrap: 'wrap',
              }}
            >
              <div>
                <h2 style={{ margin: 0, fontSize: 17 }}>Your Receiving Addresses</h2>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                  {activeAccount?.label} · Copy or open QR per network
                </div>
              </div>
              <StatusBadge tone="neutral">{availableNets.length} Networks</StatusBadge>
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }} role="group" aria-label="Receive Network Environment">
              <button
                type="button"
                className={`btn btn-sm ${envFilter === 'mainnet' ? 'btn-primary' : ''}`}
                aria-pressed={envFilter === 'mainnet'}
                onClick={() => handleSelectEnvironment('mainnet')}
              >
                Mainnet
              </button>
              <button
                type="button"
                className={`btn btn-sm ${envFilter === 'testnet' ? 'btn-primary' : ''}`}
                aria-pressed={envFilter === 'testnet'}
                onClick={() => handleSelectEnvironment('testnet')}
              >
                Testnet
              </button>
            </div>

            <div style={{ position: 'relative', marginBottom: 14 }}>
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
                id="receive-network-search"
                className="input"
                style={{ paddingLeft: 36 }}
                type="search"
                aria-label="Search Networks"
                placeholder="Search Networks..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>

            {copyFeedback && (
              <div style={{ marginBottom: 12 }}>
                <StatusBadge tone="ok">{copyFeedback}</StatusBadge>
              </div>
            )}

            {filteredNetworks.length === 0 ? (
              <EmptyState
                title="No matching networks"
                description="No supported receiving network matched your search query."
                action={
                  searchQuery ? (
                    <button type="button" className="btn btn-sm" onClick={() => setSearchQuery('')}>
                      Clear Search
                    </button>
                  ) : undefined
                }
              />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {filteredNetworks.map((id) => {
                  const rowNet = SUPPORTED_NETWORKS[id];
                  const rowEnvLabel = getNetworkEnvironmentLabel(id);
                  const rowTarget = resolveReceiveTarget({
                    hasVault,
                    isUnlocked,
                    activeAccount,
                    networkId: id,
                  });
                  const isSelected = id === networkId;
                  const isRowCopied = copiedNetworkId === id;
                  return (
                    <div
                      key={id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 12,
                        padding: '12px 14px',
                        borderRadius: 12,
                        border: `1px solid ${isSelected ? 'var(--accent)' : 'var(--border)'}`,
                        background: isSelected ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                        <div
                          aria-hidden="true"
                          style={{
                            width: 36,
                            height: 36,
                            borderRadius: 10,
                            background: 'var(--bg-card)',
                            border: `1px solid ${rowNet.color}44`,
                            color: rowNet.color,
                            display: 'grid',
                            placeItems: 'center',
                            fontWeight: 700,
                            fontSize: 11,
                            flexShrink: 0,
                          }}
                        >
                          {rowNet.nativeSymbol.slice(0, 4)}
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <strong style={{ fontSize: 14 }}>{rowNet.name}</strong>
                            {rowEnvLabel !== 'Mainnet' && (
                              <StatusBadge tone="warn">{rowEnvLabel}</StatusBadge>
                            )}
                          </div>
                          <div className="mono" style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                            {truncateAddress(rowTarget.address)}
                          </div>
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          aria-label={`Copy ${rowNet.name} address`}
                          title={`Copy full ${rowNet.name} address`}
                          onClick={() => void handleCopyForNetwork(id, rowTarget.address)}
                        >
                          <Copy size={14} /> {isRowCopied ? 'Copied' : 'Copy'}
                        </button>
                        <button
                          type="button"
                          className={`btn btn-sm ${isSelected && qrModalOpen ? 'btn-primary' : ''}`}
                          aria-label={`Show ${rowNet.name} QR code`}
                          title={`Show ${rowNet.name} QR code`}
                          onClick={() => handleSelectReceiveNetwork(id)}
                        >
                          <SmallQrIcon /> QR
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {qrModalOpen && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16, alignSelf: 'start' }}>
              <div className="card" style={{ textAlign: 'center' }}>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 14,
                    fontSize: 13,
                    color: 'var(--text-secondary)',
                  }}
                >
                  <strong>
                    {net.name}
                    {net.chainId !== null ? ` (Chain ID ${net.chainId})` : ''}
                  </strong>
                  <StatusBadge tone={net.isTestnet ? 'warn' : 'ok'}>
                    {envBadgeLabel}
                  </StatusBadge>
                </div>

                {target.status === 'ready' && qrPayload ? (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
                    <div
                      style={{
                        padding: 12,
                        borderRadius: 16,
                        border: '1px solid var(--border)',
                        background: '#ffffff',
                      }}
                    >
                      <QrCodeBox value={qrPayload} size={190} />
                    </div>
                    <div
                      className="mono card-subtle"
                      style={{
                        wordBreak: 'break-all',
                        fontSize: 13,
                        width: '100%',
                      }}
                    >
                      {target.address}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      Derivation Path: <span className="mono">{target.derivationPath}</span>
                    </div>
                    {net.isTestnet && (
                      <div style={{ fontSize: 12, color: 'var(--warning)', fontWeight: 500 }}>
                        Only send {net.name} ({envBadgeLabel}) test assets to this address.
                      </div>
                    )}
                    <label
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 12,
                        color: 'var(--text-secondary)',
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={usePaymentUri}
                        onChange={(e) => setUsePaymentUri(e.target.checked)}
                      />
                      <span>Encode payment URI in QR ({paymentUriLabel})</span>
                    </label>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => void handleCopyForNetwork(networkId, target.address)}
                    >
                      <Copy size={15} />{' '}
                      {copiedNetworkId === networkId ? 'Copied (Auto-clears in 30s)' : 'Copy Address'}
                    </button>
                  </div>
                ) : (
                  <EmptyState
                    title="Address unavailable"
                    description={target.message ?? 'No valid derived address available for the selected network.'}
                  />
                )}
              </div>

              {target.status === 'ready' && (
                <div className="card" aria-label={`Supported Assets on ${net.name}`}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                      marginBottom: 10,
                    }}
                  >
                    <strong style={{ fontSize: 14 }}>Supported Assets on {net.shortName}</strong>
                    <StatusBadge tone={net.isTestnet ? 'warn' : 'ok'}>{envBadgeLabel}</StatusBadge>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div
                      className="card-subtle"
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '8px 12px',
                        fontSize: 13,
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <strong>{supportedAssets.native.symbol}</strong>
                        <StatusBadge tone="ok">Native</StatusBadge>
                        <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                          {supportedAssets.native.name}
                        </span>
                      </div>
                      {supportedAssets.native.balance !== undefined && (
                        <span className="mono" style={{ fontSize: 12 }}>
                          {supportedAssets.native.balance} {supportedAssets.native.symbol}
                        </span>
                      )}
                    </div>

                    {supportedAssets.tokens.map((tok) => (
                      <div
                        key={tok.address}
                        className="card-subtle"
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          padding: '8px 12px',
                          fontSize: 13,
                          gap: 8,
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <strong>{tok.symbol}</strong>
                            <StatusBadge tone="neutral">Token</StatusBadge>
                            <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>{tok.name}</span>
                          </div>
                          <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                            {truncateAddress(tok.address)}
                          </div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                          {tok.balance !== undefined && (
                            <span className="mono" style={{ fontSize: 12 }}>
                              {tok.balance} {tok.symbol}
                            </span>
                          )}
                          <button
                            type="button"
                            className="btn btn-sm"
                            aria-label={`Copy ${tok.symbol} contract address`}
                            onClick={() => void handleCopyTokenAddress(tok.address)}
                          >
                            <Copy size={12} /> {copiedTokenAddr === tok.address ? 'Copied' : 'Copy'}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function filterActivityTransactions(
  txs: NormalizedTransaction[],
  options: {
    networkFilter: NetworkId | 'all';
    typeFilter?: string;
    statusFilter?: string;
  }
): NormalizedTransaction[] {
  return txs.filter((tx) => {
    if (options.networkFilter !== 'all' && tx.networkId !== options.networkFilter) {
      return false;
    }
    if (options.typeFilter && options.typeFilter !== 'all' && tx.type !== options.typeFilter) {
      return false;
    }
    if (options.statusFilter && options.statusFilter !== 'all') {
      if (options.statusFilter === 'pending') {
        if (tx.status !== 'pending' && tx.status !== 'confirming') return false;
      } else if (tx.status !== options.statusFilter) {
        return false;
      }
    }
    return true;
  });
}

let persistedActivityFilters: {
  networkFilter: NetworkId | 'all';
  typeFilter: string;
  statusFilter: string;
} = {
  networkFilter: 'all',
  typeFilter: 'all',
  statusFilter: 'all',
};

export function TransactionHistoryScreen() {
  const {
    activeAccount,
    copyWithAutoClear,
    goBack,
    setScreen,
    registerModalDismiss,
  } = useWallet();
  const availableNets = ALL_SUPPORTED_NETWORK_IDS;
  const [networkFilter, setNetworkFilter] = useState<NetworkId | 'all'>(() =>
    persistedActivityFilters.networkFilter
  );
  const [typeFilter, setTypeFilter] = useState<string>(() => persistedActivityFilters.typeFilter);
  const [statusFilter, setStatusFilter] = useState<string>(() => persistedActivityFilters.statusFilter);
  const [historyLimit, setHistoryLimit] = useState<number>(40);
  const [page, setPage] = useState<number>(1);
  const PAGE_SIZE = 20;
  const [selectedTx, setSelectedTx] = useState<NormalizedTransaction | null>(null);
  const [copiedHash, setCopiedHash] = useState(false);

  useEffect(() => {
    persistedActivityFilters = { networkFilter, typeFilter, statusFilter };
    setPage(1);
  }, [networkFilter, typeFilter, statusFilter]);

  useEffect(() => {
    if (!selectedTx || !registerModalDismiss) return;
    return registerModalDismiss('history-tx-detail', () => setSelectedTx(null));
  }, [selectedTx, registerModalDismiss]);

  const {
    transactions,
    hasMore,
    loading,
    loadingNetworks = [],
    unavailable,
    unavailableNetworks,
    lastUpdated,
    refresh,
  } = useRecentActivity(historyLimit, networkFilter, { includeAllSupported: true });

  const filteredTxs = useMemo(
    () =>
      filterActivityTransactions(transactions, {
        networkFilter,
        typeFilter,
        statusFilter,
      }),
    [transactions, networkFilter, typeFilter, statusFilter]
  );

  const totalPages = Math.max(1, Math.ceil(filteredTxs.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const paginatedTxs = useMemo(
    () => filteredTxs.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [filteredTxs, currentPage]
  );

  const getNetworkEnvironmentLabel = (netId: NetworkId): string | null => {
    const net = SUPPORTED_NETWORKS[netId];
    if (!net?.isTestnet) return 'Mainnet';
    return netId === 'solana-devnet' ? 'Devnet' : 'Testnet';
  };

  const columns: ResponsiveColumn<NormalizedTransaction>[] = [
    {
      key: 'network',
      header: 'Network',
      render: (tx) => {
        const net = SUPPORTED_NETWORKS[tx.networkId];
        const envLabel = getNetworkEnvironmentLabel(tx.networkId);
        return (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span className="badge badge-neutral" style={{ fontSize: 11 }}>
              {net?.shortName ?? tx.networkId}
            </span>
            {net?.isTestnet && (
              <StatusBadge tone="warn">{envLabel}</StatusBadge>
            )}
          </div>
        );
      },
    },
    {
      key: 'type',
      header: 'Type',
      render: (tx) => (
        <div>
          <strong style={{ textTransform: 'capitalize' }}>{tx.type}</strong>
          <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {truncateAddress(tx.hash)}
          </div>
        </div>
      ),
    },
    {
      key: 'amount',
      header: 'Amount',
      align: 'right',
      render: (tx) => (
        <span className="mono">
          {tx.amount} {tx.symbol}
        </span>
      ),
    },
    {
      key: 'fee',
      header: 'Fee',
      align: 'right',
      render: (tx) => <span className="mono">{tx.feeNative ?? '—'}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (tx) => {
        const st = formatTxStatus(tx.status);
        return <StatusBadge tone={st.tone}>{st.label}</StatusBadge>;
      },
    },
    {
      key: 'time',
      header: 'Time',
      render: (tx) => <span style={{ fontSize: 13 }}>{formatDateTimeShort(tx.timestamp)}</span>,
    },
    {
      key: 'link',
      header: 'Explorer',
      align: 'right',
      render: (tx) => (
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={(e) => {
              e.stopPropagation();
              setSelectedTx(tx);
              setCopiedHash(false);
            }}
          >
            Details
          </button>
          {(() => {
            const trustedUrl = getTrustedExplorerTxUrl(tx.networkId, tx.hash);
            return trustedUrl ? (
              <a
                href={trustedUrl}
                target="_blank"
                rel="noreferrer"
                onClick={(e) => e.stopPropagation()}
                style={{ color: 'var(--accent)', textDecoration: 'none', fontWeight: 600 }}
              >
                View <ExternalLink size={12} />
              </a>
            ) : (
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Unavailable</span>
            );
          })()}
        </div>
      ),
    },
  ];

  const selectedAddressLabel =
    networkFilter === 'all'
      ? activeAccount?.label ?? 'your wallet'
      : truncateAddress(getAddressForNetwork(activeAccount, networkFilter));

  return (
    <div>
      <PageHeader
        title="Activity"
        subtitle={
          lastUpdated
            ? `On-chain transfers across networks · Updated ${formatTimeShort(lastUpdated)}`
            : 'Inspect on-chain transfers and confirmation status by network.'
        }
        onBack={() => (goBack ? goBack('home') : setScreen('home'))}
        backLabel="Back"
      />

      <div
        className="card"
        style={{
          marginBottom: 16,
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: 12,
        }}
      >
        <FormField label="Network" htmlFor="history-network">
          <select
            id="history-network"
            className="select"
            value={networkFilter}
            onChange={(e) => {
              setNetworkFilter(e.target.value as NetworkId | 'all');
              setSelectedTx(null);
            }}
          >
            <option value="all">All Networks</option>
            {availableNets.map((id) => {
              const net = SUPPORTED_NETWORKS[id];
              const envTag = net.isTestnet ? (id === 'solana-devnet' ? ' (Devnet)' : ' (Testnet)') : '';
              return (
                <option key={id} value={id}>
                  {net.name}
                  {envTag}
                </option>
              );
            })}
          </select>
        </FormField>

        <FormField label="Type" htmlFor="history-type">
          <select
            id="history-type"
            className="select"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
          >
            <option value="all">All Types</option>
            <option value="send">Send</option>
            <option value="receive">Receive</option>
            <option value="swap">Swap</option>
            <option value="bridge">Bridge</option>
            <option value="approval">Approval</option>
          </select>
        </FormField>

        <FormField label="Status" htmlFor="history-status">
          <select
            id="history-status"
            className="select"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="all">All Statuses</option>
            <option value="confirmed">Confirmed</option>
            <option value="pending">Processing</option>
            <option value="failed">Failed</option>
            <option value="replaced">Replaced</option>
          </select>
        </FormField>
      </div>

      {loadingNetworks.length > 0 && (
        <div className="card-subtle" style={{ marginBottom: 12, fontSize: 12, color: 'var(--text-muted)' }}>
          Syncing {loadingNetworks.slice(0, 4).map((n) => SUPPORTED_NETWORKS[n]?.shortName ?? n).join(', ')}
          {loadingNetworks.length > 4 ? ` +${loadingNetworks.length - 4} more` : ''}...
        </div>
      )}

      {unavailableNetworks.length > 0 && !unavailable && (
        <div className="card-subtle" style={{ marginBottom: 14, fontSize: 13, color: 'var(--text-secondary)' }}>
          History temporarily unavailable on:{' '}
          {unavailableNetworks.map((n) => SUPPORTED_NETWORKS[n]?.shortName ?? n).join(', ')}.
        </div>
      )}

      {selectedTx && (
        <TransactionDetailCard
          tx={selectedTx}
          copiedHash={copiedHash}
          onCopyHash={async (hash) => {
            await copyWithAutoClear(hash);
            setCopiedHash(true);
            setTimeout(() => setCopiedHash(false), 2000);
          }}
          onClose={() => setSelectedTx(null)}
        />
      )}

      <div className="card">
        {!activeAccount ? (
          <EmptyState
            title="No wallet initialized"
            description="Create or import a wallet to view transaction activity."
          />
        ) : loading && filteredTxs.length === 0 ? (
          <LoadingState title="Loading transaction history..." rows={4} />
        ) : unavailable && filteredTxs.length === 0 ? (
          <EmptyState
            title="History unavailable"
            description="Transaction history is currently unavailable for the selected network filter. Please try again shortly."
            action={
              <button type="button" className="btn btn-sm" onClick={() => void refresh()}>
                Try Again
              </button>
            }
          />
        ) : filteredTxs.length === 0 ? (
          <EmptyState
            title="No transactions found"
            description={
              networkFilter === 'all'
                ? `No on-chain transactions were found across your visible networks for ${selectedAddressLabel}.`
                : `No on-chain transactions were found for ${selectedAddressLabel} on ${SUPPORTED_NETWORKS[networkFilter].name}.`
            }
          />
        ) : (
          <>
            <ResponsiveTable
              rows={paginatedTxs}
              columns={columns}
              getKey={(tx) => `${tx.networkId}-${tx.hash}`}
              onRowClick={(tx) => {
                setSelectedTx(tx);
                setCopiedHash(false);
              }}
              renderMobileCard={(tx) => {
                const net = SUPPORTED_NETWORKS[tx.networkId];
                const st = formatTxStatus(tx.status);
                const envLabel = getNetworkEnvironmentLabel(tx.networkId);
                return (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <strong style={{ textTransform: 'capitalize' }}>{tx.type}</strong>
                        <span className="badge badge-neutral" style={{ fontSize: 11 }}>
                          {net?.shortName ?? tx.networkId}
                        </span>
                        {net?.isTestnet && <StatusBadge tone="warn">{envLabel}</StatusBadge>}
                      </div>
                      <StatusBadge tone={st.tone}>{st.label}</StatusBadge>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <span className="mono" style={{ fontWeight: 600 }}>
                        {tx.amount} {tx.symbol}
                      </span>
                      <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                        {formatDateTimeShort(tx.timestamp)}
                      </span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
                      <span className="mono" style={{ color: 'var(--text-muted)' }}>
                        {truncateAddress(tx.hash)}
                      </span>
                      {(() => {
                        const trustedUrl = getTrustedExplorerTxUrl(tx.networkId, tx.hash);
                        return trustedUrl ? (
                          <a
                            href={trustedUrl}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            style={{ color: 'var(--accent)', fontWeight: 600, textDecoration: 'none' }}
                          >
                            Explorer <ExternalLink size={11} />
                          </a>
                        ) : (
                          <span style={{ color: 'var(--text-muted)' }}>Explorer unavailable</span>
                        );
                      })()}
                    </div>
                  </div>
                );
              }}
            />
            {(totalPages > 1 || hasMore) && (
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 10,
                  marginTop: 14,
                  paddingTop: 12,
                  borderTop: '1px solid var(--border)',
                  fontSize: 13,
                }}
              >
                <span style={{ color: 'var(--text-muted)' }}>
                  Page {currentPage} of {totalPages} · Showing {paginatedTxs.length} of {filteredTxs.length}
                </span>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={currentPage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={currentPage >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  >
                    Next
                  </button>
                  {hasMore && (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={loading}
                      onClick={() => setHistoryLimit((l) => Math.min(200, l + 40))}
                    >
                      Load More
                    </button>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

const NETWORK_ECOSYSTEMS: Array<{
  id: 'evm' | 'bitcoin' | 'solana';
  title: string;
  subtitle: string;
  networkIds: NetworkId[];
}> = [
  {
    id: 'evm',
    title: 'EVM Networks',
    subtitle: 'Ethereum and compatible L1 / L2 smart contract networks',
    networkIds: ['ethereum', 'bsc', 'polygon', 'arbitrum', 'optimism', 'avalanche', 'sepolia'],
  },
  {
    id: 'bitcoin',
    title: 'Bitcoin',
    subtitle: 'Bitcoin UTXO mainnet and testnet',
    networkIds: ['bitcoin', 'bitcoin-testnet'],
  },
  {
    id: 'solana',
    title: 'Solana',
    subtitle: 'Solana mainnet-beta and devnet',
    networkIds: ['solana', 'solana-devnet'],
  },
];

export function NetworkManagementScreen() {
  const {
    includeTestnets,
    setIncludeTestnets,
    selectedNetworkId,
    setSelectedNetworkId,
    goBack,
    setScreen,
  } = useWallet();
  const { health, loading, error, refresh } = useNetworkHealth();
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'mainnet' | 'testnet'>('all');

  const providers = health?.providers ?? [];
  const activeNet = SUPPORTED_NETWORKS[selectedNetworkId] ?? SUPPORTED_NETWORKS.ethereum;
  const activeProvider = providers.find((p) => p.key === `rpc_${activeNet.id}`);
  const activeRawStatus = loading && !activeProvider ? 'CHECKING' : activeProvider?.healthStatus ?? 'NOT CONFIGURED';
  const activeStatus = formatNetworkStatus(activeRawStatus, { isTechnicalContext: showDiagnostics });

  const handleSelectNetwork = (id: NetworkId) => {
    setSelectedNetworkId(id);
    if (SUPPORTED_NETWORKS[id]?.isTestnet && !includeTestnets) {
      setIncludeTestnets(true);
    }
  };

  const normalizedQuery = searchQuery.trim().toLowerCase();

  return (
    <div>
      <PageHeader
        title="Networks"
        subtitle="Select your active blockchain network and monitor real-time availability."
        onBack={() => (goBack ? goBack('home') : setScreen('home'))}
        backLabel="Back"
      />

      {error && (
        <div style={{ marginBottom: 16 }}>
          <ErrorState message={error} onRetry={refresh} />
        </div>
      )}

      <div
        className="card"
        style={{
          marginBottom: 16,
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
        }}
      >
        <div>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
            Active Network
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 17 }}>{activeNet.name}</strong>
            <StatusBadge tone={activeNet.isTestnet ? 'warn' : 'neutral'}>
              {activeNet.isTestnet ? 'Testnet' : 'Mainnet'}
            </StatusBadge>
            <StatusBadge tone={activeStatus.tone}>{activeStatus.label}</StatusBadge>
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
            Mainnet transactions remain disabled in safety mode unless explicitly enabled.
          </div>
        </div>

        <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 }}>
          <input
            type="checkbox"
            checked={includeTestnets}
            onChange={(e) => setIncludeTestnets(e.target.checked)}
          />
          <span>Show Testnets in Wallet Screens</span>
        </label>
      </div>

      <div
        className="card"
        style={{
          marginBottom: 18,
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
        }}
      >
        <div style={{ position: 'relative', flex: '1 1 240px', maxWidth: 360 }}>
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
            className="input"
            style={{ paddingLeft: 36 }}
            type="search"
            aria-label="Search networks"
            placeholder="Search network or symbol (e.g. ETH, SOL)..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }} role="group" aria-label="Network filter">
          {(
            [
              { id: 'all', label: 'All Networks' },
              { id: 'mainnet', label: 'Mainnets' },
              { id: 'testnet', label: 'Testnets' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              className={`btn btn-sm ${filterMode === f.id ? 'btn-primary' : ''}`}
              onClick={() => setFilterMode(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 22, marginBottom: 18 }}>
        {NETWORK_ECOSYSTEMS.map((group) => {
          const visibleIds = group.networkIds.filter((id) => {
            const net = SUPPORTED_NETWORKS[id];
            if (!net) return false;
            if (filterMode === 'mainnet' && net.isTestnet) return false;
            if (filterMode === 'testnet' && !net.isTestnet) return false;
            if (!normalizedQuery) return true;
            return (
              net.name.toLowerCase().includes(normalizedQuery) ||
              net.shortName.toLowerCase().includes(normalizedQuery) ||
              net.nativeSymbol.toLowerCase().includes(normalizedQuery)
            );
          });

          if (visibleIds.length === 0) return null;

          return (
            <section key={group.id} aria-label={group.title}>
              <div style={{ marginBottom: 10 }}>
                <h2 style={{ margin: 0, fontSize: 16 }}>{group.title}</h2>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{group.subtitle}</div>
              </div>
              <div className="network-grid">
                {visibleIds.map((id) => {
                  const net = SUPPORTED_NETWORKS[id];
                  const rpc = providers.find((p) => p.key === `rpc_${id}`);
                  const rawState = loading && !rpc ? 'CHECKING' : rpc?.healthStatus ?? 'NOT CONFIGURED';
                  return (
                    <NetworkCard
                      key={id}
                      network={net}
                      selected={selectedNetworkId === id}
                      healthStatus={rawState}
                      responseTimeMs={rpc?.responseTimeMs}
                      lastSuccessfulCheck={rpc?.lastSuccessfulCheck}
                      diagnosticsError={rpc?.error}
                      showDiagnostics={showDiagnostics}
                      onSelect={handleSelectNetwork}
                    />
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          onClick={() => setShowDiagnostics((v) => !v)}
        >
          {showDiagnostics ? 'Hide Developer Diagnostics' : 'Show Developer Diagnostics'}
        </button>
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
    includeTestnets,
    setIncludeTestnets,
    accounts,
    activeAccountIndex,
    setActiveAccountIndex,
    addDerivedAccount,
    isHdWallet,
    autoLockMinutes,
    setAutoLockMinutes,
    exportEncryptedBackup,
    lockWallet,
    wipeLocalVault,
    authUser,
    authLoading,
    logoutAccount,
    biometricEnabled,
    biometricCredential,
    biometricCredentials,
    biometricPrfUnlockAvailable,
    currentDeviceId,
    changeWalletPin,
    enrollBiometrics,
    disableBiometrics,
    setScreen,
    goBack,
  } = useWallet();
  const [wipeConfirmOpen, setWipeConfirmOpen] = useState(false);
  const [bioSupport, setBioSupport] = useState<WebAuthnSupportInfo | null>(null);
  const [bioBusy, setBioBusy] = useState(false);
  const [bioConfirmPin, setBioConfirmPin] = useState('');
  const [bioStatusMsg, setBioStatusMsg] = useState<{ tone: 'ok' | 'warn' | 'danger'; message: string } | null>(
    null
  );
  const [currentPinInput, setCurrentPinInput] = useState('');
  const [newPinInput, setNewPinInput] = useState('');
  const [confirmNewPinInput, setConfirmNewPinInput] = useState('');
  const [pinChangeMsg, setPinChangeMsg] = useState<{ tone: 'ok' | 'danger'; message: string } | null>(null);

  useEffect(() => {
    let active = true;
    detectWebAuthnSupport()
      .then((info) => {
        if (active) setBioSupport(info);
      })
      .catch(() => {
        if (active) {
          setBioSupport({ supported: false, platformAvailable: false, deviceLabel: 'Current Device' });
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const handleEnrollBiometrics = async () => {
    if (!enrollBiometrics) return;
    if (!validateWalletPin(bioConfirmPin).valid) {
      setBioStatusMsg({
        tone: 'warn',
        message: 'Enter your 6–12 digit wallet PIN to authorize biometric enrollment.',
      });
      return;
    }
    setBioBusy(true);
    setBioStatusMsg(null);
    try {
      const res = await enrollBiometrics(bioConfirmPin);
      setBioConfirmPin('');
      setBioStatusMsg({
        tone: res.ok ? 'ok' : 'warn',
        message: res.message,
      });
    } finally {
      setBioBusy(false);
    }
  };

  const handleDisableBiometrics = (deviceId?: string) => {
    if (!disableBiometrics) return;
    if (!validateWalletPin(bioConfirmPin).valid) {
      setBioStatusMsg({
        tone: 'warn',
        message: 'Enter your 6–12 digit wallet PIN to remove biometric enrollment.',
      });
      return;
    }
    const res = disableBiometrics(bioConfirmPin, deviceId);
    setBioConfirmPin('');
    setBioStatusMsg({
      tone: res.ok ? 'ok' : 'danger',
      message: res.message,
    });
  };

  const handleChangePin = (e: React.FormEvent) => {
    e.preventDefault();
    setPinChangeMsg(null);
    if (!validateWalletPin(currentPinInput).valid) {
      setPinChangeMsg({ tone: 'danger', message: 'Enter your current 6–12 digit PIN.' });
      return;
    }
    const newCheck = validateWalletPin(newPinInput);
    if (!newCheck.valid) {
      setPinChangeMsg({ tone: 'danger', message: newCheck.reason ?? 'New PIN must be 6–12 digits.' });
      return;
    }
    if (newPinInput !== confirmNewPinInput) {
      setPinChangeMsg({ tone: 'danger', message: 'New PIN confirmation does not match.' });
      return;
    }
    if (!changeWalletPin) return;
    const res = changeWalletPin(currentPinInput, newPinInput);
    setPinChangeMsg({ tone: res.ok ? 'ok' : 'danger', message: res.message });
    if (res.ok) {
      setCurrentPinInput('');
      setNewPinInput('');
      setConfirmNewPinInput('');
    }
  };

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
      <PageHeader
        title="Settings"
        subtitle="Manage derived accounts, display preferences, biometrics, backups, and vault security."
        onBack={() => (goBack ? goBack('home') : setScreen('home'))}
        backLabel="Back"
      />

      <div className="grid-2">
        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 12 }}>
            <h2 style={{ margin: 0, fontSize: 17 }}>Accounts</h2>
            <button type="button" className="btn btn-sm" onClick={() => setScreen('accounts')}>
              Manage Accounts
            </button>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 14 }}>
            {accounts.map((acc) => (
              <button
                key={acc.accountIndex}
                type="button"
                className={`btn ${acc.accountIndex === activeAccountIndex ? 'btn-primary' : ''}`}
                style={{ justifyContent: 'space-between' }}
                onClick={() => setActiveAccountIndex(acc.accountIndex)}
              >
                <span>{acc.label}</span>
                <span className="mono" style={{ fontSize: 12 }}>
                  {truncateAddress(
                    acc.evmAddress ||
                      acc.bitcoinAddress ||
                      acc.bitcoinTestnetAddress ||
                      acc.solanaAddress
                  )}
                </span>
              </button>
            ))}
          </div>
          {isHdWallet !== false && (
            <button type="button" className="btn" onClick={addDerivedAccount}>
              + Add Account
            </button>
          )}
        </div>

        <div className="card">
          <h2 style={{ margin: '0 0 14px', fontSize: 17 }}>Preferences</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
              <div>
                <div style={{ fontWeight: 600, fontSize: 14 }}>Appearance</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  Current theme: {theme === 'light' ? 'Light' : 'Dark'}
                </div>
              </div>
              <button type="button" className="btn btn-sm" onClick={toggleTheme}>
                Switch to {theme === 'light' ? 'Dark' : 'Light'}
              </button>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
              <span style={{ fontWeight: 600, fontSize: 14 }}>Display Currency</span>
              <select
                className="select"
                style={{ width: 130 }}
                value={fiatCurrency}
                onChange={(e) => setFiatCurrency(e.target.value as 'USD' | 'INR')}
              >
                <option value="USD">USD ($)</option>
                <option value="INR">INR (₹)</option>
              </select>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
              <span style={{ fontWeight: 600, fontSize: 14 }}>Show Testnets</span>
              <input
                type="checkbox"
                checked={includeTestnets}
                onChange={(e) => setIncludeTestnets(e.target.checked)}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
              <span style={{ fontWeight: 600, fontSize: 14 }}>Auto-Lock (minutes)</span>
              <input
                className="input mono"
                style={{ width: 90 }}
                type="number"
                min={1}
                max={60}
                value={autoLockMinutes}
                onChange={(e) => setAutoLockMinutes(Math.max(1, Math.min(60, Number(e.target.value) || 5)))}
              />
            </div>
          </div>
        </div>

        <div className="card">
          <h2 style={{ margin: '0 0 8px', fontSize: 17 }}>Import Wallet</h2>
          <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--text-secondary)' }}>
            Import an existing wallet using a 12/24-word BIP-39 recovery phrase or a supported EVM, Bitcoin, or Solana private key. Secrets stay encrypted locally.
          </p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setScreen('import-wallet')}>
              Import Wallet
            </button>
            {authUser && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={authLoading}
                onClick={() => logoutAccount()}
              >
                {authLoading ? 'Signing out...' : `Sign Out (${authUser.email})`}
              </button>
            )}
          </div>
        </div>

        <div className="card">
          <h2 style={{ margin: '0 0 12px', fontSize: 17 }}>Backup & Vault Controls</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <button type="button" className="btn btn-primary" onClick={handleDownloadBackup}>
              Export Encrypted Backup (.json)
            </button>
            <button type="button" className="btn" onClick={lockWallet}>
              Lock Wallet Now
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => setWipeConfirmOpen(true)}
            >
              Remove Local Wallet
            </button>
          </div>
        </div>

        <div className="card" id="settings-security-section" style={{ gridColumn: '1 / -1' }}>
          <h2 style={{ margin: '0 0 4px', fontSize: 18 }}>Security</h2>
          <p style={{ margin: '0 0 16px', fontSize: 13, color: 'var(--text-secondary)' }}>
            Manage your ELIX account login password, local AES-256-GCM vault PIN, and per-device biometrics. Your application password and your device wallet PIN are completely separate credentials.
          </p>

          <div className="grid-2" style={{ gap: 16 }}>
            <div className="card-subtle" style={{ padding: 14 }}>
              <h3 style={{ margin: '0 0 6px', fontSize: 16 }}>Security — Change Password</h3>
              <p style={{ margin: '0 0 12px', fontSize: 12, color: 'var(--text-secondary)' }}>
                Updates your ELIX email account sign-in password only. Does not modify your device wallet PIN or seed phrase.
              </p>
              <AccountPasswordPanel
                authEmail={authUser?.email ?? null}
                isSignedInEmailAccount={Boolean(authUser && authUser.provider === 'email')}
              />
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div className="card-subtle" style={{ padding: 14 }}>
                <h3 style={{ margin: '0 0 6px', fontSize: 16 }}>Change Wallet PIN (6–12 Digits)</h3>
                <p style={{ margin: '0 0 12px', fontSize: 12, color: 'var(--text-secondary)' }}>
                  Re-encrypts your local device vault using AES-256-GCM + PBKDF2-SHA256. Separate from your ELIX account password.
                </p>
                <form onSubmit={handleChangePin} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <PinInput
                    id="settings-current-pin"
                    label="Current PIN"
                    value={currentPinInput}
                    onChange={setCurrentPinInput}
                  />
                  <PinInput
                    id="settings-new-pin"
                    label="New PIN (6–12 digits)"
                    value={newPinInput}
                    onChange={setNewPinInput}
                  />
                  <PinInput
                    id="settings-confirm-new-pin"
                    label="Confirm New PIN"
                    value={confirmNewPinInput}
                    onChange={setConfirmNewPinInput}
                  />
                  {pinChangeMsg && <StatusBadge tone={pinChangeMsg.tone}>{pinChangeMsg.message}</StatusBadge>}
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={
                      currentPinInput.length < PIN_MIN_LENGTH ||
                      newPinInput.length < PIN_MIN_LENGTH ||
                      confirmNewPinInput.length < PIN_MIN_LENGTH
                    }
                  >
                    Update PIN &amp; Re-Encrypt Vault
                  </button>
                </form>
              </div>

              <div className="card-subtle" style={{ padding: 14 }}>
                <h3 style={{ margin: '0 0 10px', fontSize: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Fingerprint size={17} color="var(--accent)" /> Per-Device Biometrics (WebAuthn)
                </h3>
                <p style={{ margin: '0 0 10px', fontSize: 12, color: 'var(--text-secondary)' }}>
                  Uses your current device&apos;s security method (Windows Hello, Face ID, Touch ID, Android biometrics, or passkey). Enrollment is bound per device.
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                      Current Device ({bioSupport?.deviceLabel ?? 'Checking'})
                    </span>
                    <StatusBadge tone={bioSupport?.supported && bioSupport.platformAvailable ? 'ok' : 'neutral'}>
                      {!bioSupport
                        ? 'Checking'
                        : bioSupport.supported && bioSupport.platformAvailable
                          ? 'Authenticator Available'
                          : 'Not available'}
                    </StatusBadge>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>This Device Status</span>
                    <StatusBadge tone={biometricEnabled ? 'ok' : 'neutral'}>
                      {biometricEnabled
                        ? biometricPrfUnlockAvailable
                          ? 'Enrolled (Hardware Key)'
                          : 'Enrolled (PIN Required for Vault)'
                        : 'Not enrolled on this device'}
                    </StatusBadge>
                  </div>

                  {biometricCredentials && biometricCredentials.length > 0 && (
                    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, padding: 10 }}>
                      <strong>Registered Devices ({biometricCredentials.length})</strong>
                      {biometricCredentials.map((cred) => {
                        const isCurrent = cred.deviceId === currentDeviceId;
                        return (
                          <div
                            key={cred.credentialIdBase64Url}
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: 8,
                              flexWrap: 'wrap',
                            }}
                          >
                            <span>
                              {cred.deviceLabel} {isCurrent ? '(This Device)' : '(Other Device)'}
                            </span>
                            <span style={{ color: 'var(--text-muted)' }}>
                              {formatDateTimeShort(cred.enrolledAt)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <PinInput
                    id="bio-confirm-pin"
                    label="Confirm 6–12 Digit PIN to Enable or Disable"
                    value={bioConfirmPin}
                    onChange={(next) => {
                      setBioStatusMsg(null);
                      setBioConfirmPin(next);
                    }}
                  />

                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={
                        bioBusy ||
                        !bioSupport?.supported ||
                        !bioSupport.platformAvailable ||
                        bioConfirmPin.length < PIN_MIN_LENGTH
                      }
                      onClick={handleEnrollBiometrics}
                    >
                      {bioBusy
                        ? 'Setting up...'
                        : biometricEnabled
                          ? 'Re-enroll Biometrics on This Device'
                          : 'Enable Biometrics on This Device'}
                    </button>
                    {biometricEnabled && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={bioConfirmPin.length < PIN_MIN_LENGTH}
                        onClick={() => handleDisableBiometrics(currentDeviceId)}
                      >
                        Disable on This Device
                      </button>
                    )}
                  </div>

                  {bioStatusMsg && <StatusBadge tone={bioStatusMsg.tone}>{bioStatusMsg.message}</StatusBadge>}
                </div>
              </div>
            </div>
          </div>
        </div>

        {authUser?.role === 'admin' && (
          <div className="card" style={{ borderColor: 'var(--accent-border)' }}>
            <h2 style={{ margin: '0 0 8px', fontSize: 17, display: 'flex', alignItems: 'center', gap: 8 }}>
              <ShieldAlert size={18} color="var(--accent)" /> Admin Module
            </h2>
            <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--text-secondary)' }}>
              Access the restricted Admin Module for Security Centre posture review and Platform Revenue analytics.
            </p>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-primary" onClick={() => setScreen('security')}>
                Open Security Centre
              </button>
              <button type="button" className="btn" onClick={() => setScreen('revenue')}>
                Open Platform Revenue
              </button>
            </div>
          </div>
        )}
      </div>

      <ConfirmationDialog
        open={wipeConfirmOpen}
        title="Remove Local Wallet?"
        description="This permanently erases the encrypted wallet from this browser. Make sure you have backed up your 12 or 24-word recovery phrase before continuing."
        confirmLabel="Remove Wallet"
        tone="danger"
        onConfirm={() => {
          setWipeConfirmOpen(false);
          wipeLocalVault();
        }}
        onCancel={() => setWipeConfirmOpen(false)}
      />
    </div>
  );
}

export function SecurityCenterScreen() {
  const {
    authUser,
    hasVault,
    isUnlocked,
    autoLockMinutes,
    biometricEnabled,
    biometricCredential,
    biometricCredentials,
    biometricPrfUnlockAvailable,
    pinFailedAttempts,
    pinCooldownUntil,
    setScreen,
    goBack,
  } = useWallet();
  const { health, loading: healthLoading, refresh: refreshHealth } = useNetworkHealth();
  const [logs, setLogs] = useState<any[]>([]);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [checkNet, setCheckNet] = useState<NetworkId>('ethereum');
  const [checkAddr, setCheckAddr] = useState('');
  const [checkRes, setCheckRes] = useState<{ valid: boolean; isSuspicious: boolean } | null>(null);
  const [checkErr, setCheckErr] = useState<string | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [bioSupport, setBioSupport] = useState<WebAuthnSupportInfo | null>(null);

  const isAdmin = authUser?.role === 'admin';

  useEffect(() => {
    let mounted = true;
    detectWebAuthnSupport()
      .then((info) => {
        if (mounted) setBioSupport(info);
      })
      .catch(() => {
        if (mounted) {
          setBioSupport({ supported: false, platformAvailable: false, deviceLabel: 'Current Device' });
        }
      });
    return () => {
      mounted = false;
    };
  }, []);

  const loadLogs = () => {
    if (!authUser || !isAdmin) {
      setLogs([]);
      return;
    }
    setLogsError(null);
    apiClient
      .getAuditLogs()
      .then((r) => setLogs(r.logs ?? []))
      .catch((err) => setLogsError(formatUserError(err, 'Unable to load security activity.')));
  };

  useEffect(() => {
    loadLogs();
  }, [authUser?.id, isAdmin]);

  if (!isAdmin) {
    return (
      <div>
        <PageHeader
          title="Security Centre"
          subtitle="Restricted Admin Module"
        />
        <div className="card">
          <EmptyState
            title="Admin access required"
            description="The Security Centre is only available within the Admin module for authenticated administrator accounts."
            icon={<Lock size={22} />}
            action={
              <button type="button" className="btn btn-primary" onClick={() => setScreen('settings')}>
                Back to Settings
              </button>
            }
          />
        </div>
      </div>
    );
  }

  const runAddrCheck = async () => {
    setCheckErr(null);
    setCheckRes(null);
    try {
      const res = await apiClient.verifyAddress(checkNet, checkAddr);
      setCheckRes({ valid: res.valid, isSuspicious: res.isSuspicious });
    } catch (err) {
      setCheckErr(formatUserError(err, 'Unable to verify address.'));
    }
  };

  const isSecureContextAvailable =
    typeof window !== 'undefined' ? Boolean(window.isSecureContext) : false;
  const webCryptoAvailable =
    typeof crypto !== 'undefined' && typeof crypto.subtle !== 'undefined';
  const cooldownActive = Boolean(pinCooldownUntil && Date.now() < pinCooldownUntil);

  const recommendations: string[] = [];
  if (bioSupport?.supported && bioSupport.platformAvailable && !biometricEnabled) {
    recommendations.push('Enable WebAuthn device biometrics in Settings for additional passkey verification.');
  }
  if (!isSecureContextAvailable) {
    recommendations.push('Serve the application over HTTPS or localhost so WebAuthn and WebCrypto APIs remain active.');
  }
  if (autoLockMinutes > 15) {
    recommendations.push(`Consider lowering the inactivity auto-lock timeout (currently ${autoLockMinutes} min).`);
  }
  recommendations.push('Keep your 12 or 24-word recovery phrase stored strictly offline.');

  return (
    <div>
      <PageHeader
        title="Admin Security Centre"
        subtitle="Frontend security overview across local vault protections, WebAuthn biometrics, PIN status, and session posture."
        onBack={() => (goBack ? goBack('settings') : setScreen('settings'))}
        backLabel="Back"
      />

      <div
        className="card-subtle"
        style={{
          marginBottom: 16,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 10,
          fontSize: 13,
          color: 'var(--text-secondary)',
        }}
      >
        <span>
          <strong>Scope Notice:</strong> Displays local client-side state, browser APIs, and existing read-only audit records.
        </span>
        <StatusBadge tone="info">Frontend Admin Module</StatusBadge>
      </div>

      <div className="grid-2" style={{ marginBottom: 16 }}>
        <div className="card">
          <h2 style={{ margin: '0 0 12px', fontSize: 17, display: 'flex', alignItems: 'center', gap: 8 }}>
            <ShieldCheck size={19} color="var(--success)" /> Security Overview
          </h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ color: 'var(--text-secondary)' }}>Vault Encryption</span>
              <StatusBadge tone={hasVault ? 'ok' : 'neutral'}>
                {hasVault ? 'AES-256-GCM Active' : 'Not configured'}
              </StatusBadge>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ color: 'var(--text-secondary)' }}>Key Custody</span>
              <StatusBadge tone="ok">Client-Side Only</StatusBadge>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ color: 'var(--text-secondary)' }}>Mainnet Writes</span>
              <StatusBadge tone={health ? (health.mainnetTransactionsEnabled ? 'warn' : 'ok') : 'neutral'}>
                {health
                  ? health.mainnetTransactionsEnabled
                    ? 'Enabled'
                    : 'Blocked (Safe Mode)'
                  : 'Not available'}
              </StatusBadge>
            </div>
          </div>
        </div>

        <div className="card">
          <h2 style={{ margin: '0 0 12px', fontSize: 17 }}>Account Security Status</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ color: 'var(--text-secondary)' }}>Signed-In Account</span>
              <strong>{authUser?.email ?? 'Not available'}</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ color: 'var(--text-secondary)' }}>Role</span>
              <StatusBadge tone="info">{authUser?.role ?? 'Not available'}</StatusBadge>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ color: 'var(--text-secondary)' }}>Auth Provider</span>
              <span>{authUser?.provider ?? 'Not available'}</span>
            </div>
          </div>
        </div>

        <div className="card">
          <h2 style={{ margin: '0 0 12px', fontSize: 17 }}>Biometric Enrollment Status</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ color: 'var(--text-secondary)' }}>WebAuthn Platform</span>
              <StatusBadge tone={bioSupport?.supported && bioSupport.platformAvailable ? 'ok' : 'neutral'}>
                {!bioSupport
                  ? 'Not available'
                  : bioSupport.supported && bioSupport.platformAvailable
                    ? 'Available'
                    : 'Not available'}
              </StatusBadge>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ color: 'var(--text-secondary)' }}>This Device Passkey</span>
              <StatusBadge tone={biometricEnabled ? 'ok' : 'neutral'}>
                {biometricEnabled
                  ? `Enrolled (${biometricCredential?.deviceLabel ?? 'This Device'})`
                  : 'Not configured'}
              </StatusBadge>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ color: 'var(--text-secondary)' }}>Total Registered Devices</span>
              <span>{biometricCredentials?.length ?? 0}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ color: 'var(--text-secondary)' }}>Vault Unlock Mode</span>
              <span>
                {!biometricEnabled
                  ? 'Not configured'
                  : biometricPrfUnlockAvailable
                    ? 'Hardware PRF Vault Key'
                    : 'Identity Check + PIN Required'}
              </span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ color: 'var(--text-secondary)' }}>Enrolled Timestamp</span>
              <span>
                {biometricCredential?.enrolledAt
                  ? formatDateTimeShort(biometricCredential.enrolledAt)
                  : 'Not configured'}
              </span>
            </div>
          </div>
        </div>

        <div className="card">
          <h2 style={{ margin: '0 0 12px', fontSize: 17 }}>PIN Protection Status</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ color: 'var(--text-secondary)' }}>6–12 Digit Local PIN</span>
              <StatusBadge tone={hasVault ? 'ok' : 'neutral'}>
                {hasVault ? 'Configured' : 'Not configured'}
              </StatusBadge>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ color: 'var(--text-secondary)' }}>Failed Attempt Counter</span>
              <span>{hasVault ? `${pinFailedAttempts ?? 0} / 5` : 'Not available'}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ color: 'var(--text-secondary)' }}>Attempt Lockout Status</span>
              <StatusBadge tone={cooldownActive ? 'warn' : 'ok'}>
                {cooldownActive ? 'Cooldown Active' : 'Ready'}
              </StatusBadge>
            </div>
          </div>
        </div>

        <div className="card">
          <h2 style={{ margin: '0 0 12px', fontSize: 17 }}>Active Session Information</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ color: 'var(--text-secondary)' }}>Local Wallet State</span>
              <StatusBadge tone={isUnlocked ? 'ok' : 'warn'}>
                {hasVault ? (isUnlocked ? 'Unlocked' : 'Locked') : 'Not configured'}
              </StatusBadge>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ color: 'var(--text-secondary)' }}>Inactivity Auto-Lock</span>
              <span>{autoLockMinutes} minutes</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ color: 'var(--text-secondary)' }}>Remote Session IP / Geo</span>
              <span style={{ color: 'var(--text-muted)' }}>Not available</span>
            </div>
          </div>
        </div>

        <div className="card">
          <h2 style={{ margin: '0 0 12px', fontSize: 17 }}>Device Security Information</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ color: 'var(--text-secondary)' }}>Secure Browser Context</span>
              <StatusBadge tone={isSecureContextAvailable ? 'ok' : 'warn'}>
                {isSecureContextAvailable ? 'HTTPS / Localhost' : 'Not available'}
              </StatusBadge>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ color: 'var(--text-secondary)' }}>WebCrypto Subtle API</span>
              <StatusBadge tone={webCryptoAvailable ? 'ok' : 'danger'}>
                {webCryptoAvailable ? 'Available' : 'Not available'}
              </StatusBadge>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ color: 'var(--text-secondary)' }}>Clipboard Auto-Clear</span>
              <span>30 seconds</span>
            </div>
          </div>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <h2 style={{ margin: '0 0 12px', fontSize: 17 }}>Security Recommendations</h2>
        <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--text-secondary)', fontSize: 14, lineHeight: 1.75 }}>
          {recommendations.map((rec, idx) => (
            <li key={idx}>{rec}</li>
          ))}
        </ul>
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <h2 style={{ margin: '0 0 12px', fontSize: 17 }}>Verify Destination Address</h2>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
          <div style={{ minWidth: 200, flex: '0 1 240px' }}>
            <NetworkSelector
              id="security-check-net"
              value={checkNet}
              networks={MAINNET_NETWORK_IDS}
              onChange={setCheckNet}
            />
          </div>
          <div style={{ flex: 1, minWidth: 220 }}>
            <FormField label="Address to Check" htmlFor="security-check-addr">
              <input
                id="security-check-addr"
                className="input mono"
                placeholder="Paste wallet address..."
                value={checkAddr}
                onChange={(e) => {
                  setCheckAddr(e.target.value);
                  setCheckRes(null);
                }}
              />
            </FormField>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={runAddrCheck}
            disabled={!checkAddr.trim()}
          >
            Verify
          </button>
        </div>

        {checkErr && (
          <div style={{ marginTop: 12 }}>
            <StatusBadge tone="danger">{checkErr}</StatusBadge>
          </div>
        )}
        {checkRes && (
          <div style={{ marginTop: 12 }}>
            <StatusBadge tone={checkRes.valid && !checkRes.isSuspicious ? 'ok' : 'danger'}>
              {checkRes.valid ? (
                checkRes.isSuspicious ? (
                  <>
                    <ShieldAlert size={14} /> Suspicious or burn address detected
                  </>
                ) : (
                  <>
                    <CheckCircle2 size={14} /> Valid address format
                  </>
                )
              ) : (
                'Invalid address format for this network'
              )}
            </StatusBadge>
          </div>
        )}
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 12 }}>
          <h2 style={{ margin: 0, fontSize: 17 }}>Account Security Activity</h2>
        </div>
        {!authUser ? (
          <EmptyState
            title="Sign in to view account activity"
            description="Optional account sign-in enables security event logs for your account."
            action={
              <button type="button" className="btn btn-sm" onClick={() => setScreen('settings')}>
                Account Settings
              </button>
            }
          />
        ) : logsError ? (
          <ErrorState message={logsError} onRetry={loadLogs} />
        ) : logs.length === 0 ? (
          <EmptyState
            title="No security events recorded"
            description="Sign-ins and security events for your account will appear here."
          />
        ) : (
          <ResponsiveTable
            rows={logs}
            getKey={(l) => l.id}
            columns={[
              {
                key: 'time',
                header: 'Time',
                render: (l) => <span style={{ fontSize: 13 }}>{formatDateTimeShort(l.createdAt)}</span>,
              },
              {
                key: 'event',
                header: 'Event',
                render: (l) => (
                  <span style={{ fontWeight: 500 }}>
                    {String(l.eventType ?? '').replace(/_/g, ' ').toLowerCase()}
                  </span>
                ),
              },
              {
                key: 'severity',
                header: 'Level',
                render: (l) => (
                  <StatusBadge
                    tone={
                      l.severity === 'critical'
                        ? 'danger'
                        : l.severity === 'warning'
                          ? 'warn'
                          : 'info'
                    }
                  >
                    {l.severity}
                  </StatusBadge>
                ),
              },
            ]}
          />
        )}
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 12 }}>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          onClick={() => setShowDiagnostics((v) => !v)}
        >
          {showDiagnostics ? 'Hide Developer Diagnostics' : 'Show Developer Diagnostics'}
        </button>
      </div>

      {showDiagnostics && (
        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <h3 style={{ margin: 0, fontSize: 16 }}>Developer Diagnostics</h3>
            <button type="button" className="btn btn-sm" onClick={() => void refreshHealth(true)} disabled={healthLoading}>
              <RefreshCw size={14} /> Re-probe
            </button>
          </div>
          {healthLoading && !health ? (
            <LoadingState title="Running diagnostics..." rows={3} />
          ) : (
            <ResponsiveTable
              rows={health?.providers ?? []}
              getKey={(p) => p.key}
              columns={[
                { key: 'name', header: 'Provider', render: (p) => <strong>{p.name}</strong> },
                {
                  key: 'category',
                  header: 'Category',
                  render: (p) => <span style={{ textTransform: 'uppercase', fontSize: 12 }}>{p.category}</span>,
                },
                {
                  key: 'status',
                  header: 'Status',
                  render: (p) => {
                    const mapped = formatNetworkStatus(p.healthStatus, { isTechnicalContext: true });
                    return <StatusBadge tone={mapped.tone}>{p.healthStatus}</StatusBadge>;
                  },
                },
                {
                  key: 'latency',
                  header: 'Response',
                  align: 'right',
                  render: (p) => (
                    <span className="mono" style={{ fontSize: 12 }}>
                      {p.responseTimeMs !== null ? `${p.responseTimeMs} ms` : '—'}
                    </span>
                  ),
                },
              ]}
            />
          )}
        </div>
      )}
    </div>
  );
}

export function PlatformRevenueScreen() {
  const { authUser, setScreen, goBack } = useWallet();
  const [loading, setLoading] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<Awaited<ReturnType<typeof apiClient.getAdminRevenueSummary>> | null>(
    null
  );

  const loadSummary = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getAdminRevenueSummary();
      setSummary(res);
    } catch (err) {
      setError(formatUserError(err, 'Unable to load platform revenue ledger.'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (authUser?.role === 'admin') {
      void loadSummary();
    }
  }, [authUser?.role]);

  if (authUser?.role !== 'admin') {
    return (
      <div>
        <PageHeader
          title="Platform Revenue"
          subtitle="Restricted Admin Module"
          onBack={() => (goBack ? goBack('settings') : setScreen('settings'))}
          backLabel="Back"
        />
        <div className="card">
          <EmptyState
            icon={<Lock size={34} />}
            title="Admin access required"
            description="Platform revenue analytics and fee ledger records are restricted to authenticated administrator accounts."
            action={
              <button type="button" className="btn btn-primary" onClick={() => setScreen('settings')}>
                Return to Settings
              </button>
            }
          />
        </div>
      </div>
    );
  }

  const handleReconcile = async () => {
    setReconciling(true);
    setError(null);
    try {
      await apiClient.reconcileRevenueLedger();
      await loadSummary();
    } catch (err) {
      setError(formatUserError(err, 'Unable to reconcile pending revenue entries.'));
    } finally {
      setReconciling(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Platform Revenue"
        subtitle="Append-only revenue accounting reconciled strictly against confirmed on-chain transactions"
        onBack={() => (goBack ? goBack('settings') : setScreen('settings'))}
        backLabel="Back"
        action={
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-sm" onClick={() => void loadSummary()} disabled={loading}>
              <RefreshCw size={14} /> Refresh
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={handleReconcile}
              disabled={reconciling}
            >
              {reconciling ? 'Reconciling...' : 'Reconcile Pending'}
            </button>
          </div>
        }
      />

      <div
        className="card"
        style={{
          marginBottom: 16,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {summary?.feeCollectionEnabled ? (
            <ShieldCheck size={18} color="var(--success)" />
          ) : (
            <ShieldAlert size={18} color="var(--text-muted)" />
          )}
          <div>
            <div style={{ fontWeight: 600, fontSize: 14 }}>
              Fee Collection Status:{' '}
              {summary?.feeCollectionEnabled ? 'Enabled' : 'Disabled by Default (Zero Fee Active)'}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              Policy version {summary?.defaultPolicyVersion ?? 'v1.0.0'} · Pending and failed entries are
              excluded from collected revenue totals.
            </div>
          </div>
        </div>
        <StatusBadge tone={summary?.feeCollectionEnabled ? 'ok' : 'neutral'}>
          {summary?.feeCollectionEnabled ? 'Collecting' : 'Collection Disabled'}
        </StatusBadge>
      </div>

      {error && (
        <div style={{ marginBottom: 16 }}>
          <ErrorState message={error} onRetry={() => void loadSummary()} />
        </div>
      )}

      {loading && !summary ? (
        <div className="card">
          <LoadingState title="Loading platform revenue summary..." rows={4} />
        </div>
      ) : summary ? (
        <>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
              gap: 12,
              marginBottom: 16,
            }}
          >
            <div className="card">
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Collected Entries</div>
              <div style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>{summary.totalCollectedCount}</div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 6 }}>
                {summary.totalCollectedByAsset.length > 0
                  ? summary.totalCollectedByAsset.map((a) => `${a.totalAmount} ${a.asset}`).join(' · ')
                  : '0 collected'}
              </div>
            </div>
            <div className="card">
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Pending Confirmation</div>
              <div style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>{summary.pendingCount}</div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 6 }}>
                {summary.pendingByAsset.length > 0
                  ? summary.pendingByAsset.map((a) => `${a.totalAmount} ${a.asset}`).join(' · ')
                  : '0 pending'}
              </div>
            </div>
            <div className="card">
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Failed / Excluded</div>
              <div style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>{summary.failedCount}</div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 6 }}>
                Never counted as revenue
              </div>
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
              gap: 16,
              marginBottom: 16,
            }}
          >
            <div className="card">
              <h3 style={{ margin: '0 0 12px', fontSize: 16 }}>Revenue by Network</h3>
              {summary.byNetwork.length === 0 ? (
                <EmptyState
                  title="No collected network fees yet"
                  description="Confirmed fee collections will appear per network when fee collection is enabled."
                />
              ) : (
                <div style={{ display: 'grid', gap: 8 }}>
                  {summary.byNetwork.map((row) => (
                    <div
                      key={`${row.networkId}-${row.asset}`}
                      style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}
                    >
                      <span>{row.networkName}</span>
                      <span className="mono" style={{ fontWeight: 600 }}>
                        {row.collectedAmount} {row.asset} ({row.count})
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="card">
              <h3 style={{ margin: '0 0 12px', fontSize: 16 }}>Revenue by Token &amp; Operation</h3>
              {summary.byToken.length === 0 && summary.byOperationType.length === 0 ? (
                <EmptyState
                  title="No collected token fees yet"
                  description="Per-token and operation-type revenue totals appear here after on-chain confirmation."
                />
              ) : (
                <div style={{ display: 'grid', gap: 8, fontSize: 13 }}>
                  {summary.byToken.map((row) => (
                    <div key={`tok-${row.asset}`} style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>Token: {row.asset}</span>
                      <span className="mono">
                        {row.collectedAmount} {row.asset} ({row.count})
                      </span>
                    </div>
                  ))}
                  {summary.byOperationType.map((row) => (
                    <div
                      key={`op-${row.operationType}-${row.asset}`}
                      style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-secondary)' }}
                    >
                      <span style={{ textTransform: 'capitalize' }}>Op: {row.operationType}</span>
                      <span className="mono">
                        {row.collectedAmount} {row.asset} ({row.count})
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="card" style={{ marginBottom: 16 }}>
            <h3 style={{ margin: '0 0 12px', fontSize: 16 }}>Treasury Configuration Status</h3>
            <ResponsiveTable
              rows={summary.treasuries}
              getKey={(t) => t.networkId}
              columns={[
                {
                  key: 'network',
                  header: 'Network',
                  render: (t) => <strong>{SUPPORTED_NETWORKS[t.networkId]?.name ?? t.networkId}</strong>,
                },
                {
                  key: 'status',
                  header: 'Collection',
                  render: (t) => (
                    <StatusBadge tone={t.enabled ? 'ok' : 'neutral'}>
                      {t.enabled ? 'Enabled' : 'Disabled'}
                    </StatusBadge>
                  ),
                },
                {
                  key: 'address',
                  header: 'Treasury Recipient',
                  render: (t) => (
                    <span className="mono" style={{ fontSize: 12 }}>
                      {t.treasuryAddress ? truncateAddress(t.treasuryAddress) : 'Unconfigured'}
                    </span>
                  ),
                },
                {
                  key: 'version',
                  header: 'Policy',
                  align: 'right',
                  render: (t) => <span className="mono">{t.feePolicyVersion}</span>,
                },
              ]}
            />
          </div>

          <div className="card">
            <h3 style={{ margin: '0 0 12px', fontSize: 16 }}>Recent Revenue Ledger Entries</h3>
            {summary.recentEntries.length === 0 ? (
              <EmptyState
                title="Revenue ledger is empty"
                description="No platform fee ledger entries have been recorded yet."
              />
            ) : (
              <ResponsiveTable
                rows={summary.recentEntries}
                getKey={(entry) => entry.id}
                columns={[
                  {
                    key: 'network',
                    header: 'Network',
                    render: (e) => SUPPORTED_NETWORKS[e.networkId]?.name ?? e.networkId,
                  },
                  {
                    key: 'operation',
                    header: 'Operation',
                    render: (e) => <span style={{ textTransform: 'capitalize' }}>{e.operationType}</span>,
                  },
                  {
                    key: 'fee',
                    header: 'Fee',
                    render: (e) => (
                      <span className="mono">
                        {e.feeAmount} {e.feeAsset}
                      </span>
                    ),
                  },
                  {
                    key: 'status',
                    header: 'Status',
                    render: (e) => (
                      <StatusBadge
                        tone={
                          e.collectionStatus === 'collected' || e.collectionStatus === 'reconciled'
                            ? 'ok'
                            : e.collectionStatus === 'failed'
                              ? 'danger'
                              : 'warn'
                        }
                      >
                        {e.collectionStatus}
                      </StatusBadge>
                    ),
                  },
                  {
                    key: 'explorer',
                    header: 'Explorer',
                    align: 'right',
                    render: (e) => {
                      const safeUrl = getTrustedExplorerTxUrl(e.networkId, e.txHash);
                      return safeUrl ? (
                        <a
                          href={safeUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="btn btn-sm"
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                        >
                          View <ExternalLink size={12} />
                        </a>
                      ) : (
                        <span className="mono">{truncateAddress(e.txHash)}</span>
                      );
                    },
                  },
                ]}
              />
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}
