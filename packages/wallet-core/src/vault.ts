import { gcm } from '@noble/ciphers/aes';
import { pbkdf2 } from '@noble/hashes/pbkdf2';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

const PBKDF2_ITERATIONS = 310_000; // OWASP 2023 recommendation for PBKDF2-HMAC-SHA256
const KEY_LENGTH_BYTES = 32; // AES-256
const SALT_BYTES = 16;
const NONCE_BYTES = 12;

export const PIN_MIN_LENGTH = 6;
export const PIN_MAX_LENGTH = 12;

export function validateWalletPin(pin: string): { valid: boolean; reason?: string } {
  if (!pin || !/^\d+$/.test(pin)) {
    return { valid: false, reason: 'Wallet PIN must contain numeric digits (0–9) only.' };
  }
  if (pin.length < PIN_MIN_LENGTH) {
    return { valid: false, reason: `Wallet PIN must be at least ${PIN_MIN_LENGTH} digits.` };
  }
  if (pin.length > PIN_MAX_LENGTH) {
    return { valid: false, reason: `Wallet PIN must be at most ${PIN_MAX_LENGTH} digits.` };
  }
  return { valid: true };
}

export interface WalletVaultPayload {
  version: 1;
  mnemonic: string;
  walletLabel: string;
  accountCount: number;
  createdAt: string;
}

export interface EncryptedVaultBlob {
  version: 1;
  cipher: 'AES-256-GCM';
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  saltHex: string;
  nonceHex: string;
  ciphertextHex: string;
}

function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  crypto.getRandomValues(out);
  return out;
}

function deriveAesKey(passphrase: string, salt: Uint8Array, iterations: number): Uint8Array {
  if (!passphrase || passphrase.length < 4) {
    throw new Error('Passphrase/PIN must be at least 4 characters');
  }
  const passwordBytes = new TextEncoder().encode(passphrase);
  return pbkdf2(sha256, passwordBytes, salt, {
    c: iterations,
    dkLen: KEY_LENGTH_BYTES,
  });
}

/**
 * Encrypts the non-custodial wallet payload locally using AES-256-GCM + PBKDF2-SHA256.
 */
export function encryptVault(
  payload: WalletVaultPayload,
  passphrase: string
): EncryptedVaultBlob {
  const salt = randomBytes(SALT_BYTES);
  const nonce = randomBytes(NONCE_BYTES);
  const key = deriveAesKey(passphrase, salt, PBKDF2_ITERATIONS);
  try {
    const plaintext = new TextEncoder().encode(JSON.stringify(payload));
    const aes = gcm(key, nonce);
    const ciphertext = aes.encrypt(plaintext);
    plaintext.fill(0);
    return {
      version: 1,
      cipher: 'AES-256-GCM',
      kdf: 'PBKDF2-SHA256',
      iterations: PBKDF2_ITERATIONS,
      saltHex: bytesToHex(salt),
      nonceHex: bytesToHex(nonce),
      ciphertextHex: bytesToHex(ciphertext),
    };
  } finally {
    key.fill(0);
  }
}

/**
 * Decrypts an AES-256-GCM encrypted wallet vault blob. Throws on wrong PIN/passphrase or tampering.
 */
export function decryptVault(
  blob: EncryptedVaultBlob,
  passphrase: string
): WalletVaultPayload {
  if (blob.version !== 1 || blob.cipher !== 'AES-256-GCM' || blob.kdf !== 'PBKDF2-SHA256') {
    throw new Error('Unsupported vault encryption format');
  }
  const salt = hexToBytes(blob.saltHex);
  const nonce = hexToBytes(blob.nonceHex);
  const ciphertext = hexToBytes(blob.ciphertextHex);
  const key = deriveAesKey(passphrase, salt, blob.iterations);

  try {
    const aes = gcm(key, nonce);
    const plaintext = aes.decrypt(ciphertext);
    const decoded = new TextDecoder().decode(plaintext);
    plaintext.fill(0);
    return JSON.parse(decoded) as WalletVaultPayload;
  } catch {
    throw new Error('Invalid PIN/passphrase or corrupted vault backup');
  } finally {
    key.fill(0);
  }
}

export function hashPin(pin: string, existingSaltHex?: string): { hashHex: string; saltHex: string } {
  const check = validateWalletPin(pin);
  if (!check.valid) {
    throw new Error(check.reason ?? 'PIN must be 6 to 12 numeric digits');
  }
  const salt = existingSaltHex ? hexToBytes(existingSaltHex) : randomBytes(SALT_BYTES);
  const derived = pbkdf2(sha256, new TextEncoder().encode(pin), salt, {
    c: 150_000,
    dkLen: 32,
  });
  return {
    hashHex: bytesToHex(derived),
    saltHex: bytesToHex(salt),
  };
}

/**
 * Constant-time PIN verification to mitigate timing side-channels.
 */
export function verifyPin(pin: string, storedHashHex: string, saltHex: string): boolean {
  if (!validateWalletPin(pin).valid) {
    return false;
  }
  const { hashHex } = hashPin(pin, saltHex);
  if (hashHex.length !== storedHashHex.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < hashHex.length; i++) {
    diff |= hashHex.charCodeAt(i) ^ storedHashHex.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Verifies the current PIN, decrypts the AES-256-GCM vault, and re-encrypts it
 * with a new 6–12 digit PIN using fresh random salts and nonces.
 */
export function rotateVaultPin(params: {
  encryptedVault: EncryptedVaultBlob;
  currentPin: string;
  currentPinHashHex: string;
  currentPinSaltHex: string;
  newPin: string;
}): {
  encryptedVault: EncryptedVaultBlob;
  pinHashHex: string;
  pinSaltHex: string;
  payload: WalletVaultPayload;
} {
  if (!verifyPin(params.currentPin, params.currentPinHashHex, params.currentPinSaltHex)) {
    throw new Error('Current PIN is incorrect');
  }
  const check = validateWalletPin(params.newPin);
  if (!check.valid) {
    throw new Error(check.reason ?? 'New PIN must be 6 to 12 numeric digits');
  }
  const payload = decryptVault(params.encryptedVault, params.currentPin);
  const encryptedVault = encryptVault(payload, params.newPin);
  const { hashHex: pinHashHex, saltHex: pinSaltHex } = hashPin(params.newPin);
  return {
    encryptedVault,
    pinHashHex,
    pinSaltHex,
    payload,
  };
}

export function zeroizeBytes(bytes: Uint8Array | null | undefined): void {
  if (bytes) {
    bytes.fill(0);
  }
}
