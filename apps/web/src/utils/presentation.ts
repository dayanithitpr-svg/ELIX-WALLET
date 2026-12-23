import {
  SUPPORTED_NETWORKS,
  type DerivedAccountAddresses,
  type NetworkId,
} from '@wallet/shared';

export type StatusTone = 'ok' | 'warn' | 'danger' | 'info' | 'neutral';

/**
 * Translates raw backend, RPC, or HTTP errors into clear user-facing copy
 * without exposing URLs, API keys, stack traces, or internal provider names.
 */
export function formatUserError(err: unknown, fallback = 'Unable to load data. Please try again.'): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const lower = raw.toLowerCase();

  if (!raw.trim()) return fallback;
  if (lower.includes('mainnet transactions are disabled') || lower.includes('mainnet_transactions_disabled')) {
    return 'Mainnet transactions are disabled in safety mode. Switch to a testnet for test transfers.';
  }
  if (lower.includes('insufficient') || lower.includes('exceeds balance') || lower.includes('insufficient funds')) {
    return 'Insufficient balance for this transaction.';
  }
  if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('aborted')) {
    return 'Unable to load data. Please try again.';
  }
  if (lower.includes('429') || lower.includes('rate limit') || lower.includes('too many requests')) {
    return 'Too many requests right now. Please wait a moment and try again.';
  }
  if (
    lower.includes('not configured') ||
    lower.includes('api_not_configured') ||
    lower.includes('missing rpc') ||
    lower.includes('in .env')
  ) {
    return 'This service is not currently enabled.';
  }
  if (
    lower.includes('request failed (5') ||
    lower.includes('internal server error') ||
    lower.includes('econnrefused') ||
    lower.includes('fetch failed') ||
    lower.includes('network unreachable') ||
    lower.includes('failed to fetch') ||
    lower.includes('persistence_unavailable') ||
    lower.includes('https://') ||
    lower.includes('http://')
  ) {
    return 'Network temporarily unavailable. Please try again shortly.';
  }
  if (lower.includes('invalid email or password') || lower.includes('invalid_credentials')) {
    return 'Invalid email or password.';
  }
  if (lower.includes('already exists') || lower.includes('email_already_exists')) {
    return 'An account with this email already exists.';
  }
  if (lower.includes('session expired') || lower.includes('unauthorized')) {
    return 'Your session expired. Please sign in again.';
  }

  return raw.length > 140 ? fallback : raw;
}

export function formatNetworkStatus(
  rawStatus: string,
  options?: { isTechnicalContext?: boolean }
): {
  label: string;
  tone: StatusTone;
  description: string;
} {
  const s = rawStatus.toUpperCase();
  if (s === 'OK' || s === 'CONNECTED') {
    return {
      label: 'Connected',
      tone: 'ok',
      description: 'Live network data available.',
    };
  }
  if (s === 'CHECKING') {
    return {
      label: 'Checking',
      tone: 'info',
      description: 'Verifying network connection.',
    };
  }
  if (s === 'NOT CONFIGURED' || s === 'API_NOT_CONFIGURED') {
    return {
      label: options?.isTechnicalContext ? 'Not configured' : 'Unavailable',
      tone: 'warn',
      description: options?.isTechnicalContext
        ? 'Endpoint not configured.'
        : 'This network is not currently enabled.',
    };
  }
  if (s === 'RATE LIMITED' || s === 'RATE_LIMITED') {
    return {
      label: 'Busy',
      tone: 'warn',
      description: 'Experiencing high network traffic. Try again shortly.',
    };
  }
  if (s === 'DEGRADED') {
    return {
      label: 'Degraded',
      tone: 'warn',
      description: 'Connected via backup routing; responses may be slower.',
    };
  }
  return {
    label: 'Unavailable',
    tone: 'danger',
    description: 'This network is temporarily unavailable.',
  };
}

export function formatTxStatus(status: string): {
  label: string;
  tone: StatusTone;
} {
  switch (status) {
    case 'confirmed':
      return { label: 'Confirmed', tone: 'ok' };
    case 'failed':
      return { label: 'Failed', tone: 'danger' };
    case 'replaced':
      return { label: 'Replaced', tone: 'neutral' };
    case 'pending':
    case 'confirming':
    default:
      return { label: 'Transaction processing', tone: 'warn' };
  }
}

export function formatFiat(value: number | null | undefined, currency: 'USD' | 'INR'): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—';
  }
  if (currency === 'INR') {
    return `₹${value.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatTokenPrice(value: number | null | undefined, currency: 'USD' | 'INR'): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 'Unavailable';
  }
  const maxFractionDigits = value > 0 && value < 1 ? 6 : 2;
  if (currency === 'INR') {
    return `₹${value.toLocaleString('en-IN', { maximumFractionDigits: maxFractionDigits })}`;
  }
  return `$${value.toLocaleString('en-US', { maximumFractionDigits: maxFractionDigits })}`;
}

export function formatTimeShort(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function formatDateTimeShort(iso: string | null | undefined): string {
  if (!iso) return 'Processing';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function truncateAddress(address: string, start = 6, end = 4): string {
  if (!address) return '—';
  if (address.length <= start + end + 3) return address;
  return `${address.slice(0, start)}...${address.slice(-end)}`;
}

export function getAddressForNetwork(
  account: DerivedAccountAddresses | null,
  networkId: NetworkId
): string {
  if (!account) return '';
  const net = SUPPORTED_NETWORKS[networkId];
  if (net.family === 'bitcoin') {
    return net.isTestnet ? account.bitcoinTestnetAddress : account.bitcoinAddress;
  }
  if (net.family === 'solana') {
    return account.solanaAddress;
  }
  return account.evmAddress;
}

export function getDerivationPathForNetwork(
  account: DerivedAccountAddresses | null,
  networkId: NetworkId
): string {
  if (!account) return '';
  const net = SUPPORTED_NETWORKS[networkId];
  if (net.family === 'bitcoin') {
    return net.isTestnet ? account.derivationPaths.bitcoinTestnet : account.derivationPaths.bitcoin;
  }
  if (net.family === 'solana') {
    return account.derivationPaths.solana;
  }
  return account.derivationPaths.evm;
}
