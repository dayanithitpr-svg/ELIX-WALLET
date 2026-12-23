import type { ChainFamily } from './networks.js';

export const BITCOIN_DUST_THRESHOLD_SATS = 546n;

export function parseDecimalToBaseUnits(amountStr: string, decimals: number): bigint | null {
  const trimmed = amountStr.trim();
  if (!trimmed || decimals < 0 || decimals > 36) return null;
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return null;

  const [wholePart = '0', fracPart = ''] = trimmed.split('.');
  if (fracPart.length > decimals) return null;

  const paddedFrac = fracPart.padEnd(decimals, '0');
  const combined = `${wholePart}${paddedFrac}`.replace(/^0+(?=\d)/, '') || '0';
  try {
    return BigInt(combined);
  } catch {
    return null;
  }
}

export function formatBaseUnitsToDecimal(raw: bigint, decimals: number): string {
  if (raw <= 0n) return '0';
  if (decimals === 0) return raw.toString();
  const base = 10n ** BigInt(decimals);
  const whole = raw / base;
  const frac = (raw % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${whole.toString()}.${frac}` : whole.toString();
}

export interface SendAmountValidationInput {
  amountText: string;
  decimals: number;
  family: ChainFamily;
  isNative: boolean;
  assetRawBalance: string;
  nativeRawBalance: string;
  estimatedGasFeeNativeFormatted?: string;
  nativeDecimals: number;
}

export interface SendAmountValidationResult {
  spendableRaw: bigint;
  spendableFormatted: string;
  gasReserveRaw: bigint;
  hasSufficientGas: boolean;
  valid: boolean;
  error: string | null;
}

export function computeSpendableAndValidateSend(
  input: SendAmountValidationInput
): SendAmountValidationResult {
  let assetRaw = 0n;
  let nativeRaw = 0n;
  try {
    assetRaw = BigInt(input.assetRawBalance || '0');
  } catch {
    assetRaw = 0n;
  }
  try {
    nativeRaw = BigInt(input.nativeRawBalance || '0');
  } catch {
    nativeRaw = 0n;
  }

  const gasReserveRaw = input.estimatedGasFeeNativeFormatted
    ? parseDecimalToBaseUnits(input.estimatedGasFeeNativeFormatted, input.nativeDecimals) ?? 0n
    : 0n;

  const spendableRaw = input.isNative
    ? assetRaw > gasReserveRaw
      ? assetRaw - gasReserveRaw
      : 0n
    : assetRaw;

  const spendableFormatted = formatBaseUnitsToDecimal(spendableRaw, input.decimals);
  const hasSufficientGas = input.isNative
    ? nativeRaw > gasReserveRaw || (gasReserveRaw === 0n && nativeRaw > 0n)
    : nativeRaw >= gasReserveRaw && (gasReserveRaw === 0n || nativeRaw > 0n);

  const trimmed = input.amountText.trim();
  if (!trimmed) {
    return {
      spendableRaw,
      spendableFormatted,
      gasReserveRaw,
      hasSufficientGas,
      valid: false,
      error: null,
    };
  }

  const parts = trimmed.split('.');
  if (parts[1] && parts[1].length > input.decimals) {
    return {
      spendableRaw,
      spendableFormatted,
      gasReserveRaw,
      hasSufficientGas,
      valid: false,
      error: `Amount supports up to ${input.decimals} decimal places.`,
    };
  }

  const amountRaw = parseDecimalToBaseUnits(trimmed, input.decimals);
  if (amountRaw === null || amountRaw <= 0n) {
    return {
      spendableRaw,
      spendableFormatted,
      gasReserveRaw,
      hasSufficientGas,
      valid: false,
      error: 'Enter a valid amount greater than zero.',
    };
  }

  if (input.family === 'bitcoin' && input.isNative && amountRaw < BITCOIN_DUST_THRESHOLD_SATS) {
    return {
      spendableRaw,
      spendableFormatted,
      gasReserveRaw,
      hasSufficientGas,
      valid: false,
      error: 'Minimum Bitcoin transfer amount is 0.00000546 BTC (546 sats).',
    };
  }

  if (!input.isNative && !hasSufficientGas) {
    return {
      spendableRaw,
      spendableFormatted,
      gasReserveRaw,
      hasSufficientGas: false,
      valid: false,
      error: 'Insufficient native balance to cover estimated network gas fees.',
    };
  }

  if (input.isNative && amountRaw > assetRaw) {
    return {
      spendableRaw,
      spendableFormatted,
      gasReserveRaw,
      hasSufficientGas,
      valid: false,
      error: 'Insufficient balance for this transaction.',
    };
  }

  if (input.isNative && amountRaw + gasReserveRaw > nativeRaw) {
    return {
      spendableRaw,
      spendableFormatted,
      gasReserveRaw,
      hasSufficientGas: false,
      valid: false,
      error: 'Insufficient balance after reserving estimated network gas fees.',
    };
  }

  if (!input.isNative && amountRaw > spendableRaw) {
    return {
      spendableRaw,
      spendableFormatted,
      gasReserveRaw,
      hasSufficientGas,
      valid: false,
      error: 'Insufficient token balance for this transaction.',
    };
  }

  return {
    spendableRaw,
    spendableFormatted,
    gasReserveRaw,
    hasSufficientGas: true,
    valid: true,
    error: null,
  };
}
