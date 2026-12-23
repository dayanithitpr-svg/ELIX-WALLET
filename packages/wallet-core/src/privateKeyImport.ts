import * as bitcoin from 'bitcoinjs-lib';
import { ECPairFactory } from 'ecpair';
import * as tinysecp from '@bitcoinerlab/secp256k1';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { Keypair as SolanaKeypair } from '@solana/web3.js';
import { privateKeyToAccount } from 'viem/accounts';

const ECPair = ECPairFactory(tinysecp);
const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BASE58_MAP = new Map<string, number>(
  BASE58_ALPHABET.split('').map((ch, idx) => [ch, idx])
);

export type SupportedPrivateKeyFamily =
  | 'evm'
  | 'bitcoin'
  | 'bitcoin-testnet'
  | 'solana';

export const IMPORTED_PK_TOKEN_PREFIX = '__elix_pk_v1__:';

export interface ParsedPrivateKeyResult {
  valid: boolean;
  family: SupportedPrivateKeyFamily;
  address: string;
  /** Canonical non-mnemonic vault token persisted ONLY inside AES-256-GCM vault payload. */
  secretToken?: string;
  derivationNote?: string;
  error?: string;
}

export interface DecodedImportedPrivateKeyToken {
  family: SupportedPrivateKeyFamily;
  secretHex: string;
}

export function isImportedPrivateKeyToken(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(IMPORTED_PK_TOKEN_PREFIX);
}

export function formatImportedPrivateKeyToken(
  family: SupportedPrivateKeyFamily,
  secretHex: string
): string {
  return `${IMPORTED_PK_TOKEN_PREFIX}${family}:${secretHex.toLowerCase()}`;
}

export function parseImportedPrivateKeyToken(
  value: string | null | undefined
): DecodedImportedPrivateKeyToken | null {
  if (!isImportedPrivateKeyToken(value)) return null;
  const rest = value!.slice(IMPORTED_PK_TOKEN_PREFIX.length);
  const colonIdx = rest.indexOf(':');
  if (colonIdx <= 0) return null;
  const family = rest.slice(0, colonIdx) as SupportedPrivateKeyFamily;
  const secretHex = rest.slice(colonIdx + 1).trim().toLowerCase();
  if (
    family !== 'evm' &&
    family !== 'bitcoin' &&
    family !== 'bitcoin-testnet' &&
    family !== 'solana'
  ) {
    return null;
  }
  if (!/^[0-9a-f]+$/.test(secretHex)) return null;
  if (family === 'solana') {
    if (secretHex.length !== 128 && secretHex.length !== 64) return null;
  } else if (secretHex.length !== 64) {
    return null;
  }
  return { family, secretHex };
}

function decodeBase58Strict(input: string): Uint8Array | null {
  if (!input) return null;
  let value = 0n;
  for (const ch of input) {
    const digit = BASE58_MAP.get(ch);
    if (digit === undefined) return null;
    value = value * 58n + BigInt(digit);
  }
  const bytes: number[] = [];
  while (value > 0n) {
    bytes.push(Number(value & 0xffn));
    value >>= 8n;
  }
  bytes.reverse();
  let leadingZeros = 0;
  for (const ch of input) {
    if (ch === '1') leadingZeros += 1;
    else break;
  }
  const out = new Uint8Array(leadingZeros + bytes.length);
  out.set(bytes, leadingZeros);
  return out;
}

function normalize32ByteHex(trimmed: string): string | null {
  const bare = trimmed.startsWith('0x') || trimmed.startsWith('0X') ? trimmed.slice(2) : trimmed;
  if (!/^[0-9a-fA-F]{64}$/.test(bare)) return null;
  if (/^0{64}$/.test(bare)) return null;
  return bare.toLowerCase();
}

/**
 * Validates a user-supplied single-network private key strictly on the client side
 * and derives its real public receiving/signing address without echoing any secret bytes.
 */
export function parseAndValidatePrivateKey(
  family: SupportedPrivateKeyFamily,
  rawPrivateKey: string
): ParsedPrivateKeyResult {
  const trimmed = rawPrivateKey.trim();
  if (!trimmed) {
    return { valid: false, family, address: '', error: 'Enter a private key to import.' };
  }

  if (family === 'evm') {
    const bareHex = normalize32ByteHex(trimmed);
    if (!bareHex) {
      return {
        valid: false,
        family,
        address: '',
        error: 'EVM private keys must be a valid non-zero 64-character hexadecimal secp256k1 key.',
      };
    }
    try {
      const account = privateKeyToAccount(`0x${bareHex}` as `0x${string}`);
      return {
        valid: true,
        family,
        address: account.address,
        secretToken: formatImportedPrivateKeyToken('evm', bareHex),
        derivationNote: 'Imported EVM private key (all EVM networks)',
      };
    } catch {
      return {
        valid: false,
        family,
        address: '',
        error: 'Invalid EVM secp256k1 private key.',
      };
    }
  }

  if (family === 'bitcoin' || family === 'bitcoin-testnet') {
    const network = family === 'bitcoin-testnet' ? bitcoin.networks.testnet : bitcoin.networks.bitcoin;
    try {
      let keyPair;
      const bareHex = normalize32ByteHex(trimmed);
      if (bareHex) {
        const keyBytes = hexToBytes(bareHex);
        keyPair = ECPair.fromPrivateKey(Buffer.from(keyBytes), { network });
        keyBytes.fill(0);
      } else {
        keyPair = ECPair.fromWIF(trimmed, network);
      }
      if (!keyPair.privateKey) {
        return {
          valid: false,
          family,
          address: '',
          error: `Unable to read ${family === 'bitcoin-testnet' ? 'Bitcoin Testnet' : 'Bitcoin Mainnet'} private key.`,
        };
      }
      const payment = bitcoin.payments.p2wpkh({
        pubkey: Buffer.from(keyPair.publicKey),
        network,
      });
      if (!payment.address) {
        return { valid: false, family, address: '', error: 'Could not derive Bitcoin SegWit address.' };
      }
      const privCopy = Uint8Array.from(keyPair.privateKey);
      const secretHex = bytesToHex(privCopy);
      privCopy.fill(0);
      return {
        valid: true,
        family,
        address: payment.address,
        secretToken: formatImportedPrivateKeyToken(family, secretHex),
        derivationNote:
          family === 'bitcoin-testnet'
            ? 'Imported Bitcoin Testnet key (Native SegWit P2WPKH)'
            : 'Imported Bitcoin Mainnet key (Native SegWit P2WPKH)',
      };
    } catch {
      return {
        valid: false,
        family,
        address: '',
        error:
          family === 'bitcoin-testnet'
            ? 'Invalid Bitcoin Testnet private key. Use a Testnet WIF (c.../9...) or 64-char hex key.'
            : 'Invalid Bitcoin Mainnet private key. Use a Mainnet WIF (5.../K.../L...) or 64-char hex key.',
      };
    }
  }

  // Solana: supports Base58 secret key (64 bytes or 32-byte seed), JSON byte array, or 64/128-char hex
  try {
    let secretBytes: Uint8Array | null = null;
    if (trimmed.startsWith('[')) {
      const parsed = JSON.parse(trimmed);
      if (
        Array.isArray(parsed) &&
        (parsed.length === 64 || parsed.length === 32) &&
        parsed.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
      ) {
        secretBytes = Uint8Array.from(parsed);
      }
    } else if (/^(0x)?[0-9a-fA-F]{64}$/.test(trimmed) || /^(0x)?[0-9a-fA-F]{128}$/.test(trimmed)) {
      const hex = trimmed.startsWith('0x') ? trimmed.slice(2) : trimmed;
      secretBytes = hexToBytes(hex);
    } else {
      secretBytes = decodeBase58Strict(trimmed);
    }

    if (!secretBytes || (secretBytes.length !== 64 && secretBytes.length !== 32)) {
      return {
        valid: false,
        family,
        address: '',
        error: 'Solana private keys must be Base58 (64-byte secret key or 32-byte seed), JSON byte array, or 64/128-char hex.',
      };
    }

    const keypair =
      secretBytes.length === 64
        ? SolanaKeypair.fromSecretKey(secretBytes)
        : SolanaKeypair.fromSeed(secretBytes);
    const secretHex = bytesToHex(keypair.secretKey);
    secretBytes.fill(0);

    return {
      valid: true,
      family,
      address: keypair.publicKey.toBase58(),
      secretToken: formatImportedPrivateKeyToken('solana', secretHex),
      derivationNote: 'Imported Solana Ed25519 key (Mainnet & Devnet)',
    };
  } catch {
    return {
      valid: false,
      family,
      address: '',
      error: 'Invalid Solana private key.',
    };
  }
}
