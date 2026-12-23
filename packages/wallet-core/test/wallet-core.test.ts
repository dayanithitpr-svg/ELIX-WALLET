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
  validateWalletPin,
  rotateVaultPin,
  parseAndValidatePrivateKey,
  PIN_MIN_LENGTH,
  PIN_MAX_LENGTH,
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
  }, 30_000);

  it('hashes and verifies PIN in constant time across 6–12 digits and rejects invalid PINs', () => {
    expect(PIN_MIN_LENGTH).toBe(6);
    expect(PIN_MAX_LENGTH).toBe(12);

    // Valid 6, 7–11, and 12-digit PINs
    for (const validPin of ['135790', '1234567', '123456789', '12345678901', '123456789012']) {
      expect(validateWalletPin(validPin).valid).toBe(true);
      const { hashHex, saltHex } = hashPin(validPin);
      expect(verifyPin(validPin, hashHex, saltHex)).toBe(true);
      expect(verifyPin('000000', hashHex, saltHex)).toBe(false);
    }

    // Reject <6, >12, and non-numeric PINs
    for (const invalidPin of ['', '12345', '1234567890123', '12345a', '123 456', 'short']) {
      expect(validateWalletPin(invalidPin).valid).toBe(false);
      expect(() => hashPin(invalidPin)).toThrow();
    }
  }, 30_000);

  it('unlocks existing 6-digit vaults and securely re-encrypts vault on PIN change (6 -> 10 digits)', () => {
    const sixDigitBlob = encryptVault(
      {
        version: 1,
        mnemonic: TEST_MNEMONIC,
        walletLabel: 'Legacy 6-Digit Vault',
        accountCount: 2,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      '123456'
    );
    const { hashHex, saltHex } = hashPin('123456');

    expect(decryptVault(sixDigitBlob, '123456').mnemonic).toBe(TEST_MNEMONIC);

    // Reject incorrect current PIN before rotation
    expect(() =>
      rotateVaultPin({
        encryptedVault: sixDigitBlob,
        currentPin: '654321',
        currentPinHashHex: hashHex,
        currentPinSaltHex: saltHex,
        newPin: '1234567890',
      })
    ).toThrow(/Current PIN is incorrect/);

    // Reject invalid new PIN length
    expect(() =>
      rotateVaultPin({
        encryptedVault: sixDigitBlob,
        currentPin: '123456',
        currentPinHashHex: hashHex,
        currentPinSaltHex: saltHex,
        newPin: '12345',
      })
    ).toThrow();

    // Rotate 6-digit PIN to 10-digit PIN
    const rotated = rotateVaultPin({
      encryptedVault: sixDigitBlob,
      currentPin: '123456',
      currentPinHashHex: hashHex,
      currentPinSaltHex: saltHex,
      newPin: '9876543210',
    });

    expect(rotated.encryptedVault.iterations).toBe(310_000);
    expect(rotated.encryptedVault.saltHex).not.toBe(sixDigitBlob.saltHex);
    expect(rotated.encryptedVault.nonceHex).not.toBe(sixDigitBlob.nonceHex);
    expect(verifyPin('9876543210', rotated.pinHashHex, rotated.pinSaltHex)).toBe(true);
    expect(verifyPin('123456', rotated.pinHashHex, rotated.pinSaltHex)).toBe(false);
    expect(() => decryptVault(rotated.encryptedVault, '123456')).toThrow();
    const reopened = decryptVault(rotated.encryptedVault, '9876543210');
    expect(reopened.mnemonic).toBe(TEST_MNEMONIC);
    expect(reopened.accountCount).toBe(2);
  }, 30_000);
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

  it('validates single-chain EVM, Bitcoin, Bitcoin Testnet, and Solana private keys and signs locally', async () => {
    // Ephemeral generated / deterministic test keys only (no real funds)
    const evmParsed = parseAndValidatePrivateKey(
      'evm',
      '0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318'
    );
    expect(evmParsed.valid).toBe(true);
    expect(evmParsed.address).toMatch(/^0x[0-9a-fA-F]{40}$/);
    const evmAddrs = deriveAllAddresses(evmParsed.secretToken!, 0, 'Imported EVM');
    expect(evmAddrs.evmAddress).toBe(evmParsed.address);
    expect(evmAddrs.bitcoinAddress).toBe('');
    expect(evmAddrs.solanaAddress).toBe('');

    const evmSigned = await signEvmTransaction(evmParsed.secretToken!, 0, {
      chainId: 11155111,
      to: '0x000000000000000000000000000000000000dead',
      value: parseEther('0.001'),
      nonce: 1,
      gas: 21000n,
      maxFeePerGas: 10_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
    });
    expect(evmSigned.startsWith('0x02')).toBe(true);

    // Bitcoin Testnet key (hex and address prefix tb1)
    const btcTestParsed = parseAndValidatePrivateKey(
      'bitcoin-testnet',
      '1111111111111111111111111111111111111111111111111111111111111111'
    );
    expect(btcTestParsed.valid).toBe(true);
    expect(btcTestParsed.address.startsWith('tb1')).toBe(true);
    expect(() =>
      signBitcoinTransaction(btcTestParsed.secretToken!, 0, {
        inputs: [],
        toAddress: btcTestParsed.address,
        amountSats: 1000,
        changeAddress: btcTestParsed.address,
        feeSats: 200,
        testnet: false,
      })
    ).toThrow(/not configured for Bitcoin Mainnet/);

    // Solana ephemeral keypair JSON secret array
    const solKp = Keypair.generate();
    const solParsed = parseAndValidatePrivateKey(
      'solana',
      JSON.stringify(Array.from(solKp.secretKey))
    );
    expect(solParsed.valid).toBe(true);
    expect(solParsed.address).toBe(solKp.publicKey.toBase58());

    const solTx = new Transaction({
      feePayer: solKp.publicKey,
      recentBlockhash: '11111111111111111111111111111111',
    }).add(
      SystemProgram.transfer({
        fromPubkey: solKp.publicKey,
        toPubkey: Keypair.generate().publicKey,
        lamports: 500,
      })
    );
    const signedSol = signSolanaSerializedTransaction(
      solParsed.secretToken!,
      0,
      solTx.serialize({ requireAllSignatures: false }).toString('base64')
    );
    expect(Transaction.from(Buffer.from(signedSol, 'base64')).verifySignatures()).toBe(true);
  });
});
