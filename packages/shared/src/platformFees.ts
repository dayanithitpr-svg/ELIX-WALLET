import { SUPPORTED_NETWORKS, type NetworkId } from './networks.js';
import { formatBaseUnitsToDecimal } from './sendMath.js';

export type FeeOperationType = 'send' | 'swap' | 'bridge' | 'fiat';
export type FeeMode = 'percentage' | 'fixed' | 'hybrid';
export type FeeRoundingMode = 'half_up' | 'floor' | 'ceil';
export type RevenueCollectionStatus =
  | 'pending'
  | 'collected'
  | 'failed'
  | 'reconciled'
  | 'reversed';

export interface PlatformFeePolicy {
  version: string;
  operationType: FeeOperationType;
  networkId: NetworkId | '*';
  enabled: boolean;
  mode: FeeMode;
  bps: number; // 100 bps = 1.00%
  fixedFeeBaseUnits?: string;
  minFeeBaseUnits?: string;
  maxFeeBaseUnits?: string;
  rounding: FeeRoundingMode;
}

export interface PlatformTreasuryConfig {
  networkId: NetworkId;
  chainId: number | null;
  treasuryAddress: string;
  supportedFeeAssets: string[];
  feePolicyVersion: string;
  enabled: boolean;
}

export interface PlatformFeeCalculationInput {
  networkId: NetworkId;
  operationType: FeeOperationType;
  amountBaseUnits: string;
  assetDecimals: number;
  assetSymbol: string;
  senderAddress?: string;
  recipientAddress?: string;
  policy?: PlatformFeePolicy;
  treasury?: PlatformTreasuryConfig;
}

export interface PlatformFeeCalculationResult {
  enabled: boolean;
  applied: boolean;
  networkId: NetworkId;
  chainId: number | null;
  operationType: FeeOperationType;
  policyVersion: string;
  feeMode: FeeMode;
  bps: number;
  feeBaseUnits: string;
  feeFormatted: string;
  feeAsset: string;
  amountBaseUnits: string;
  amountFormatted: string;
  totalDebitBaseUnits: string;
  totalDebitFormatted: string;
  treasuryAddress: string | null;
  reason: string;
}

const BURN_EVM_ADDRESSES = new Set([
  '0x0000000000000000000000000000000000000000',
  '0x000000000000000000000000000000000000dead',
]);

export const DEFAULT_PLATFORM_FEE_POLICIES: Record<FeeOperationType, PlatformFeePolicy> = {
  send: {
    version: 'v1.0.0',
    operationType: 'send',
    networkId: '*',
    enabled: false,
    mode: 'percentage',
    bps: 0,
    minFeeBaseUnits: '0',
    rounding: 'floor',
  },
  swap: {
    version: 'v1.0.0',
    operationType: 'swap',
    networkId: '*',
    enabled: false,
    mode: 'percentage',
    bps: 0,
    minFeeBaseUnits: '0',
    rounding: 'floor',
  },
  bridge: {
    version: 'v1.0.0',
    operationType: 'bridge',
    networkId: '*',
    enabled: false,
    mode: 'percentage',
    bps: 0,
    minFeeBaseUnits: '0',
    rounding: 'floor',
  },
  fiat: {
    version: 'v1.0.0',
    operationType: 'fiat',
    networkId: '*',
    enabled: false,
    mode: 'percentage',
    bps: 0,
    minFeeBaseUnits: '0',
    rounding: 'floor',
  },
};

export const DEFAULT_PLATFORM_TREASURY_CONFIGS: Record<NetworkId, PlatformTreasuryConfig> =
  Object.fromEntries(
    Object.values(SUPPORTED_NETWORKS).map((net) => [
      net.id,
      {
        networkId: net.id,
        chainId: net.chainId,
        treasuryAddress: '',
        supportedFeeAssets: [net.nativeSymbol],
        feePolicyVersion: 'v1.0.0',
        enabled: false,
      } satisfies PlatformTreasuryConfig,
    ])
  ) as Record<NetworkId, PlatformTreasuryConfig>;

export function isValidTreasuryAddressForNetwork(
  networkId: NetworkId,
  address: string
): boolean {
  const net = SUPPORTED_NETWORKS[networkId];
  const trimmed = address.trim();
  if (!net || !trimmed) return false;
  if (net.family === 'evm') {
    if (!/^0x[a-fA-F0-9]{40}$/.test(trimmed)) return false;
    return !BURN_EVM_ADDRESSES.has(trimmed.toLowerCase());
  }
  if (net.family === 'bitcoin') {
    if (net.isTestnet) {
      return /^tb1[ac-hj-np-z02-9]{11,71}$/i.test(trimmed) || /^[mn2][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(trimmed);
    }
    return /^bc1[ac-hj-np-z02-9]{11,71}$/i.test(trimmed) || /^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(trimmed);
  }
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(trimmed);
}

function divideWithRounding(numerator: bigint, denominator: bigint, rounding: FeeRoundingMode): bigint {
  if (denominator <= 0n || numerator <= 0n) return 0n;
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  if (remainder === 0n || rounding === 'floor') return quotient;
  if (rounding === 'ceil') return quotient + 1n;
  return remainder * 2n >= denominator ? quotient + 1n : quotient;
}

export function calculatePlatformFee(
  input: PlatformFeeCalculationInput
): PlatformFeeCalculationResult {
  const net = SUPPORTED_NETWORKS[input.networkId];
  const policy = input.policy ?? DEFAULT_PLATFORM_FEE_POLICIES[input.operationType];
  const treasury = input.treasury ?? DEFAULT_PLATFORM_TREASURY_CONFIGS[input.networkId];
  const decimals = Math.max(0, Math.min(36, input.assetDecimals));
  const amountRaw = /^\d+$/.test(input.amountBaseUnits.trim())
    ? BigInt(input.amountBaseUnits.trim())
    : 0n;
  const amountFormatted = formatBaseUnitsToDecimal(amountRaw, decimals);

  const disabledResult = (reason: string): PlatformFeeCalculationResult => ({
    enabled: false,
    applied: false,
    networkId: input.networkId,
    chainId: net?.chainId ?? null,
    operationType: input.operationType,
    policyVersion: policy.version,
    feeMode: policy.mode,
    bps: policy.bps,
    feeBaseUnits: '0',
    feeFormatted: '0',
    feeAsset: input.assetSymbol,
    amountBaseUnits: amountRaw.toString(),
    amountFormatted,
    totalDebitBaseUnits: amountRaw.toString(),
    totalDebitFormatted: amountFormatted,
    treasuryAddress: null,
    reason,
  });

  if (!net) {
    return disabledResult(`Unsupported network: ${input.networkId}`);
  }
  if (!policy.enabled) {
    return disabledResult('Platform fee policy is disabled by default.');
  }
  if (policy.networkId !== '*' && policy.networkId !== input.networkId) {
    return disabledResult(`Fee policy does not apply to ${net.name}.`);
  }
  if (!treasury?.enabled) {
    return disabledResult(`Platform treasury collection is disabled on ${net.name}.`);
  }
  if (!isValidTreasuryAddressForNetwork(input.networkId, treasury.treasuryAddress)) {
    return disabledResult(`Configured platform treasury address is invalid for ${net.name}.`);
  }

  const treasuryNormalized =
    net.family === 'evm'
      ? treasury.treasuryAddress.trim().toLowerCase()
      : treasury.treasuryAddress.trim();
  const senderNorm = input.senderAddress
    ? net.family === 'evm'
      ? input.senderAddress.trim().toLowerCase()
      : input.senderAddress.trim()
    : '';
  const recipientNorm = input.recipientAddress
    ? net.family === 'evm'
      ? input.recipientAddress.trim().toLowerCase()
      : input.recipientAddress.trim()
    : '';

  if (treasuryNormalized === senderNorm || treasuryNormalized === recipientNorm) {
    return disabledResult('Platform treasury address cannot match a user wallet address.');
  }

  let feeRaw = 0n;
  if (policy.mode === 'percentage' || policy.mode === 'hybrid') {
    const bps = Math.max(0, Math.min(5000, Math.trunc(policy.bps)));
    feeRaw += divideWithRounding(amountRaw * BigInt(bps), 10_000n, policy.rounding);
  }
  if (policy.mode === 'fixed' || policy.mode === 'hybrid') {
    if (policy.fixedFeeBaseUnits && /^\d+$/.test(policy.fixedFeeBaseUnits)) {
      feeRaw += BigInt(policy.fixedFeeBaseUnits);
    }
  }

  if (policy.minFeeBaseUnits && /^\d+$/.test(policy.minFeeBaseUnits)) {
    const minFee = BigInt(policy.minFeeBaseUnits);
    if (amountRaw > 0n && feeRaw < minFee) {
      feeRaw = minFee;
    }
  }
  if (policy.maxFeeBaseUnits && /^\d+$/.test(policy.maxFeeBaseUnits)) {
    const maxFee = BigInt(policy.maxFeeBaseUnits);
    if (feeRaw > maxFee) {
      feeRaw = maxFee;
    }
  }

  const feeFormatted = formatBaseUnitsToDecimal(feeRaw, decimals);
  const totalDebit = amountRaw + feeRaw;

  return {
    enabled: true,
    applied: feeRaw > 0n,
    networkId: input.networkId,
    chainId: net.chainId,
    operationType: input.operationType,
    policyVersion: policy.version,
    feeMode: policy.mode,
    bps: policy.bps,
    feeBaseUnits: feeRaw.toString(),
    feeFormatted,
    feeAsset: input.assetSymbol,
    amountBaseUnits: amountRaw.toString(),
    amountFormatted,
    totalDebitBaseUnits: totalDebit.toString(),
    totalDebitFormatted: formatBaseUnitsToDecimal(totalDebit, decimals),
    treasuryAddress: treasury.treasuryAddress.trim(),
    reason: feeRaw > 0n ? 'Calculated under configured fee policy.' : 'Calculated zero fee.',
  };
}
