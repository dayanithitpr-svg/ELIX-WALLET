import { describe, expect, it } from 'vitest';
import {
  SystemProgram,
  Transaction,
  PublicKey,
  Keypair,
} from '@solana/web3.js';
import * as bitcoin from 'bitcoinjs-lib';
import { parseEther } from 'viem';
import {
  generateMnemonicPhrase,
  validateMnemonicPhrase,
  createVerificationChallenge,
  verifyChallengeAnswers,
  deriveAllAddresses,
  computeWalletFingerprint,
  encryptVault,
  decryptVault,
  hashPin,
  verifyPin,
  signEvmTransaction,
  signBitcoinTransaction,
  signSolanaSerializedTransaction,
} from '../src/index.js';

// Standard BIP-39 test mnemonic ("abandon ... about") — used strictly as a deterministic test vector
const TEST_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

describe('wallet-core mnemonic & derivation', () => {
  it('generates and validates 12-word and 24-word BIP-39 mnemonics', () => {
    const m12 = generateMnemonicPhrase(128);
    const m24 = generateMnemonicPhrase(256);
    expect(m12.split(' ')).toHaveLength(12);
    expect(m24.split(' ')).toHaveLength(24);
    expect(validateMnemonicPhrase(m12)).toBe(true);
    expect(validateMnemonicPhrase(m24)).toBe(true);
    expect(validateMnemonicPhrase('invalid words that fail bip39 checksum')).toBe(false);
  });

  it('creates and verifies recovery phrase challenge answers', () => {
    const challenge = createVerificationChallenge(TEST_MNEMONIC, 3);
    expect(challenge).toHaveLength(3);

    const validAnswers = Object.fromEntries(challenge.map((c) => [c.index, c.word]));
    expect(verifyChallengeAnswers(TEST_MNEMONIC, validAnswers)).toBe(true);

    const badAnswers = { ...validAnswers, [challenge[0]!.index]: 'wrongword' };
    expect(verifyChallengeAnswers(TEST_MNEMONIC, badAnswers)).toBe(false);
  });

  it('derives standard EVM, Bitcoin Native SegWit, and Solana addresses for index 0', () => {
    const addrs = deriveAllAddresses(TEST_MNEMONIC, 0);
    // Known BIP-44 EVM vector for "abandon...about" at m/44'/60'/0'/0/0
    expect(addrs.evmAddress).toBe('0x9858EfFD232B4033E47d90003D41EC34EcaEda94');
    // Known BIP-84 Native SegWit vector for "abandon...about" at m/84'/0'/0'/0/0
    expect(addrs.bitcoinAddress).toBe('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu');
    expect(addrs.bitcoinTestnetAddress.startsWith('tb1q')).toBe(true);
    // Valid Solana base58 public key at m/44'/501'/0'/0'
    expect(() => new PublicKey(addrs.solanaAddress)).not.toThrow();
    expect(addrs.derivationPaths).toEqual({
      evm: "m/44'/60'/0'/0/0",
      bitcoin: "m/84'/0'/0'/0/0",
      bitcoinTestnet: "m/84'/1'/0'/0/0",
      solana: "m/44'/501'/0'/0'",
    });
  });

  it('derives distinct addresses for multiple accounts and deterministic fingerprint', () => {
    const a0 = deriveAllAddresses(TEST_MNEMONIC, 0);
    const a1 = deriveAllAddresses(TEST_MNEMONIC, 1);
    expect(a0.evmAddress).not.toBe(a1.evmAddress);
    expect(a0.bitcoinAddress).not.toBe(a1.bitcoinAddress);
    expect(a0.solanaAddress).not.toBe(a1.solanaAddress);
    expect(computeWalletFingerprint(a0)).toHaveLength(64);
  });
});

describe('wallet-core vault encryption & PIN security', () => {
  it('encrypts and decrypts vault with AES-256-GCM and rejects wrong PIN or tampered ciphertext', () => {
    const blob = encryptVault(
      {
        version: 1,
        mnemonic: TEST_MNEMONIC,
        walletLabel: 'Test Vault',
        accountCount: 1,
        createdAt: new Date().toISOString(),
      },
      '849201'
    );

    expect(blob.cipher).toBe('AES-256-GCM');
    expect(blob.ciphertextHex).not.toContain('abandon');

    const decrypted = decryptVault(blob, '849201');
    expect(decrypted.mnemonic).toBe(TEST_MNEMONIC);

    expect(() => decryptVault(blob, '000000')).toThrow();

    const tampered = {
      ...blob,
      ciphertextHex:
        (blob.ciphertextHex.startsWith('aa') ? 'bb' : 'aa') + blob.ciphertextHex.slice(2),
    };
    expect(() => decryptVault(tampered, '849201')).toThrow();
  });

  it('hashes and verifies PIN in constant time', () => {
    const { hashHex, saltHex } = hashPin('135790');
    expect(verifyPin('135790', hashHex, saltHex)).toBe(true);
    expect(verifyPin('135791', hashHex, saltHex)).toBe(false);
    expect(verifyPin('short', hashHex, saltHex)).toBe(false);
  });
});

describe('wallet-core client-side signing', () => {
  it('signs an EVM EIP-1559 transaction locally', async () => {
    const rawSigned = await signEvmTransaction(TEST_MNEMONIC, 0, {
      chainId: 11155111,
      to: '0x000000000000000000000000000000000000dead',
      value: parseEther('0.01'),
      nonce: 0,
      gas: 21000n,
      maxFeePerGas: 20_000_000_000n,
      maxPriorityFeePerGas: 1_500_000_000n,
    });
    expect(rawSigned.startsWith('0x02')).toBe(true);
  });

  it('signs a Bitcoin P2WPKH PSBT locally', () => {
    const addrs = deriveAllAddresses(TEST_MNEMONIC, 0);
    const scriptPubKey = bitcoin.address.toOutputScript(
      addrs.bitcoinAddress,
      bitcoin.networks.bitcoin
    );
    const signed = signBitcoinTransaction(TEST_MNEMONIC, 0, {
      inputs: [
        {
          txid: 'a'.repeat(64),
          vout: 0,
          valueSats: 100_000,
          scriptPubKeyHex: Buffer.from(scriptPubKey).toString('hex'),
        },
      ],
      toAddress: addrs.bitcoinAddress,
      amountSats: 50_000,
      changeAddress: addrs.bitcoinAddress,
      feeSats: 1_500,
      testnet: false,
    });
    expect(signed.rawTxHex.length).toBeGreaterThan(100);
    expect(signed.txid).toHaveLength(64);
  });

  it('signs a Solana transaction locally', () => {
    const addrs = deriveAllAddresses(TEST_MNEMONIC, 0);
    const fromPubkey = new PublicKey(addrs.solanaAddress);
    const toPubkey = Keypair.generate().publicKey;

    const tx = new Transaction({
      feePayer: fromPubkey,
      recentBlockhash: '11111111111111111111111111111111',
    }).add(
      SystemProgram.transfer({
        fromPubkey,
        toPubkey,
        lamports: 1000,
      })
    );

    const unsignedBase64 = tx.serialize({ requireAllSignatures: false }).toString('base64');
    const signedBase64 = signSolanaSerializedTransaction(TEST_MNEMONIC, 0, unsignedBase64);
    const parsed = Transaction.from(Buffer.from(signedBase64, 'base64'));
    expect(parsed.verifySignatures()).toBe(true);
  });
});
