import { HDKey } from '@scure/bip32';
import { hmac } from '@noble/hashes/hmac';
import { sha512 } from '@noble/hashes/sha512';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as bitcoin from 'bitcoinjs-lib';
import { Keypair as SolanaKeypair } from '@solana/web3.js';
import { privateKeyToAccount } from 'viem/accounts';
import type { DerivedAccountAddresses } from '@wallet/shared';
import { mnemonicToSeedBytes } from './mnemonic.js';
import {
  parseAndValidatePrivateKey,
  parseImportedPrivateKeyToken,
} from './privateKeyImport.js';

const HARDENED_OFFSET = 0x80000000;
const ED25519_CURVE = new TextEncoder().encode('ed25519 seed');

function assertAccountIndex(accountIndex: number): void {
  if (!Number.isInteger(accountIndex) || accountIndex < 0 || accountIndex > 10000) {
    throw new Error('Invalid account index');
  }
}

/**
 * Derives an EVM private key & checksummed address at m/44'/60'/0'/0/{accountIndex}.
 */
export function deriveEvmAccount(seed: Uint8Array, accountIndex = 0) {
  assertAccountIndex(accountIndex);
  const path = `m/44'/60'/0'/0/${accountIndex}`;
  const master = HDKey.fromMasterSeed(seed);
  const child = master.derive(path);
  if (!child.privateKey) {
    throw new Error('Failed to derive EVM private key');
  }
  const privateKeyHex = `0x${bytesToHex(child.privateKey)}` as `0x${string}`;
  const account = privateKeyToAccount(privateKeyHex);
  return {
    path,
    address: account.address,
    privateKey: child.privateKey,
    privateKeyHex,
    account,
  };
}

/**
 * Derives a Bitcoin Native SegWit (P2WPKH / Bech32) account at m/84'/0'/0'/0/{accountIndex}
 * (or m/84'/1'/0'/0/{accountIndex} for Bitcoin Testnet).
 */
export function deriveBitcoinAccount(
  seed: Uint8Array,
  accountIndex = 0,
  testnet = false
) {
  assertAccountIndex(accountIndex);
  const coinType = testnet ? 1 : 0;
  const path = `m/84'/${coinType}'/0'/0/${accountIndex}`;
  const master = HDKey.fromMasterSeed(seed);
  const child = master.derive(path);
  if (!child.privateKey || !child.publicKey) {
    throw new Error('Failed to derive Bitcoin key');
  }

  const network = testnet ? bitcoin.networks.testnet : bitcoin.networks.bitcoin;
  const payment = bitcoin.payments.p2wpkh({
    pubkey: Buffer.from(child.publicKey),
    network,
  });

  if (!payment.address) {
    throw new Error('Failed to generate Bitcoin Bech32 address');
  }

  return {
    path,
    address: payment.address,
    publicKey: child.publicKey,
    privateKey: child.privateKey,
    network,
  };
}

/**
 * SLIP-0010 Ed25519 hardened key derivation for Solana.
 * Standard path: m/44'/501'/{accountIndex}'/0'
 */
function deriveSlip10Ed25519(seed: Uint8Array, segments: number[]): Uint8Array {
  let I = hmac(sha512, ED25519_CURVE, seed);
  let key = I.slice(0, 32);
  let chainCode = I.slice(32);

  for (const segment of segments) {
    const index = segment + HARDENED_OFFSET;
    const data = new Uint8Array(1 + 32 + 4);
    data[0] = 0x00;
    data.set(key, 1);
    new DataView(data.buffer).setUint32(33, index, false);
    I = hmac(sha512, chainCode, data);
    key = I.slice(0, 32);
    chainCode = I.slice(32);
  }
  return key;
}

/**
 * Derives a Solana Ed25519 keypair at m/44'/501'/{accountIndex}'/0'.
 */
export function deriveSolanaAccount(seed: Uint8Array, accountIndex = 0) {
  assertAccountIndex(accountIndex);
  const path = `m/44'/501'/${accountIndex}'/0'`;
  const derivedSeed = deriveSlip10Ed25519(seed, [44, 501, accountIndex, 0]);
  const keypair = SolanaKeypair.fromSeed(derivedSeed);
  return {
    path,
    address: keypair.publicKey.toBase58(),
    keypair,
  };
}

/**
 * Derives public addresses across EVM, Bitcoin Mainnet/Testnet, and Solana for an account index.
 * Private keys are never returned by this helper.
 */
export function deriveAllAddressesFromSeed(
  seed: Uint8Array,
  accountIndex = 0,
  label?: string
): DerivedAccountAddresses {
  const evm = deriveEvmAccount(seed, accountIndex);
  const btc = deriveBitcoinAccount(seed, accountIndex, false);
  const btcTest = deriveBitcoinAccount(seed, accountIndex, true);
  const sol = deriveSolanaAccount(seed, accountIndex);

  return {
    accountIndex,
    label: label ?? `Account ${accountIndex + 1}`,
    evmAddress: evm.address,
    bitcoinAddress: btc.address,
    bitcoinTestnetAddress: btcTest.address,
    solanaAddress: sol.address,
    derivationPaths: {
      evm: evm.path,
      bitcoin: btc.path,
      bitcoinTestnet: btcTest.path,
      solana: sol.path,
    },
  };
}

export function deriveAllAddresses(
  mnemonicOrSecretToken: string,
  accountIndex = 0,
  label?: string
): DerivedAccountAddresses {
  const imported = parseImportedPrivateKeyToken(mnemonicOrSecretToken);
  if (imported) {
    assertAccountIndex(accountIndex);
    const keyBytes = hexToBytes(imported.secretHex);
    try {
      let evmAddress = '';
      let bitcoinAddress = '';
      let bitcoinTestnetAddress = '';
      let solanaAddress = '';

      if (imported.family === 'evm') {
        evmAddress = privateKeyToAccount(`0x${imported.secretHex}` as `0x${string}`).address;
      } else if (imported.family === 'bitcoin' || imported.family === 'bitcoin-testnet') {
        const res = parseAndValidatePrivateKey(imported.family, imported.secretHex);
        if (!res.valid) throw new Error(res.error ?? 'Invalid imported Bitcoin key');
        if (imported.family === 'bitcoin') bitcoinAddress = res.address;
        else bitcoinTestnetAddress = res.address;
      } else if (imported.family === 'solana') {
        const kp =
          keyBytes.length === 64
            ? SolanaKeypair.fromSecretKey(keyBytes)
            : SolanaKeypair.fromSeed(keyBytes);
        solanaAddress = kp.publicKey.toBase58();
      }

      return {
        accountIndex,
        label: label ?? `Imported Account`,
        evmAddress,
        bitcoinAddress,
        bitcoinTestnetAddress,
        solanaAddress,
        derivationPaths: {
          evm: imported.family === 'evm' ? 'Imported Private Key' : 'Not derived',
          bitcoin: imported.family === 'bitcoin' ? 'Imported Private Key' : 'Not derived',
          bitcoinTestnet:
            imported.family === 'bitcoin-testnet' ? 'Imported Private Key' : 'Not derived',
          solana: imported.family === 'solana' ? 'Imported Private Key' : 'Not derived',
        },
      };
    } finally {
      keyBytes.fill(0);
    }
  }

  const seed = mnemonicToSeedBytes(mnemonicOrSecretToken);
  try {
    return deriveAllAddressesFromSeed(seed, accountIndex, label);
  } finally {
    seed.fill(0);
  }
}

/**
 * Computes a deterministic non-secret fingerprint from public addresses only.
 */
export function computeWalletFingerprint(addresses: DerivedAccountAddresses): string {
  const canonical = `${addresses.evmAddress.toLowerCase()}|${addresses.bitcoinAddress}|${addresses.solanaAddress}`;
  return bytesToHex(sha256(new TextEncoder().encode(canonical)));
}
