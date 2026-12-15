import * as bitcoin from 'bitcoinjs-lib';
import { ECPairFactory } from 'ecpair';
import * as tinysecp from '@bitcoinerlab/secp256k1';
import { Transaction as SolanaLegacyTransaction, VersionedTransaction } from '@solana/web3.js';
import type { Hex } from 'viem';
import { mnemonicToSeedBytes } from './mnemonic.js';
import {
  deriveBitcoinAccount,
  deriveEvmAccount,
  deriveSolanaAccount,
} from './derivation.js';

const ECPair = ECPairFactory(tinysecp);

export interface EvmUnsignedTransaction {
  chainId: number;
  to: `0x${string}`;
  value: bigint;
  data?: Hex;
  nonce: number;
  gas: bigint;
  maxFeePerGas?: bigint;
  maxPriorityFeePerGas?: bigint;
  gasPrice?: bigint;
}

/**
 * Signs an EVM transaction strictly on the client side using viem.
 * Zeroes the derived seed bytes immediately after signing.
 */
export async function signEvmTransaction(
  mnemonic: string,
  accountIndex: number,
  tx: EvmUnsignedTransaction
): Promise<Hex> {
  const seed = mnemonicToSeedBytes(mnemonic);
  try {
    const { account } = deriveEvmAccount(seed, accountIndex);
    if (tx.maxFeePerGas !== undefined && tx.maxPriorityFeePerGas !== undefined) {
      return await account.signTransaction({
        type: 'eip1559',
        chainId: tx.chainId,
        to: tx.to,
        value: tx.value,
        data: tx.data ?? '0x',
        nonce: tx.nonce,
        gas: tx.gas,
        maxFeePerGas: tx.maxFeePerGas,
        maxPriorityFeePerGas: tx.maxPriorityFeePerGas,
      });
    }
    return await account.signTransaction({
      type: 'legacy',
      chainId: tx.chainId,
      to: tx.to,
      value: tx.value,
      data: tx.data ?? '0x',
      nonce: tx.nonce,
      gas: tx.gas,
      gasPrice: tx.gasPrice ?? 0n,
    });
  } finally {
    seed.fill(0);
  }
}

export interface BitcoinUtxoInput {
  txid: string;
  vout: number;
  valueSats: number;
  scriptPubKeyHex: string;
}

export interface BitcoinUnsignedTransfer {
  inputs: BitcoinUtxoInput[];
  toAddress: string;
  amountSats: number;
  changeAddress: string;
  feeSats: number;
  testnet?: boolean;
}

/**
 * Builds and signs a Bitcoin Native SegWit (P2WPKH) transaction locally using bitcoinjs-lib PSBT.
 */
export function signBitcoinTransaction(
  mnemonic: string,
  accountIndex: number,
  transfer: BitcoinUnsignedTransfer
): { rawTxHex: string; txid: string } {
  const testnet = Boolean(transfer.testnet);
  const seed = mnemonicToSeedBytes(mnemonic);

  try {
    const btcAccount = deriveBitcoinAccount(seed, accountIndex, testnet);
    const keyPair = ECPair.fromPrivateKey(Buffer.from(btcAccount.privateKey), {
      network: btcAccount.network,
    });
    const signer: bitcoin.Signer = {
      publicKey: Buffer.from(keyPair.publicKey),
      sign: (hash: Buffer) => Buffer.from(keyPair.sign(hash)),
    };

    const psbt = new bitcoin.Psbt({ network: btcAccount.network });
    let totalInputSats = 0;

    for (const utxo of transfer.inputs) {
      totalInputSats += utxo.valueSats;
      psbt.addInput({
        hash: utxo.txid,
        index: utxo.vout,
        witnessUtxo: {
          script: Buffer.from(utxo.scriptPubKeyHex, 'hex'),
          value: utxo.valueSats,
        },
      });
    }

    const changeSats = totalInputSats - transfer.amountSats - transfer.feeSats;
    if (changeSats < 0) {
      throw new Error('Insufficient BTC balance to cover amount and miner fee');
    }

    psbt.addOutput({
      address: transfer.toAddress,
      value: transfer.amountSats,
    });

    // Dust threshold for P2WPKH is ~294 sats; skip dust change outputs
    if (changeSats > 546) {
      psbt.addOutput({
        address: transfer.changeAddress,
        value: changeSats,
      });
    }

    psbt.signAllInputs(signer);
    psbt.finalizeAllInputs();

    const extracted = psbt.extractTransaction();
    return {
      rawTxHex: extracted.toHex(),
      txid: extracted.getId(),
    };
  } finally {
    seed.fill(0);
  }
}

/**
 * Signs a serialized Solana transaction (either VersionedTransaction or legacy Transaction).
 * Used for both native SOL/SPL transfers and Jupiter swap transactions.
 */
export function signSolanaSerializedTransaction(
  mnemonic: string,
  accountIndex: number,
  serializedBase64: string
): string {
  const seed = mnemonicToSeedBytes(mnemonic);
  try {
    const { keypair } = deriveSolanaAccount(seed, accountIndex);
    const bytes = Uint8Array.from(Buffer.from(serializedBase64, 'base64'));

    try {
      const versioned = VersionedTransaction.deserialize(bytes);
      versioned.sign([keypair]);
      return Buffer.from(versioned.serialize()).toString('base64');
    } catch {
      const legacy = SolanaLegacyTransaction.from(bytes);
      legacy.partialSign(keypair);
      return legacy.serialize().toString('base64');
    }
  } finally {
    seed.fill(0);
  }
}
