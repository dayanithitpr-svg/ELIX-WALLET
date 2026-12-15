import * as SecureStore from 'expo-secure-store';
import * as LocalAuthentication from 'expo-local-authentication';
import * as Clipboard from 'expo-clipboard';
import * as Crypto from 'expo-crypto';
import type { SecureStorageAdapter } from '@wallet/core';

const BIOMETRIC_KEYCHAIN_SERVICE = 'elix.wallet.biometric';
const BIOMETRIC_SECRET_KEY = 'elix_mobile_bio_key_v2';

/**
 * Hardware-backed secure storage adapter using iOS Keychain & Android Keystore.
 */
export class ExpoKeychainStorage implements SecureStorageAdapter {
  async getItem(key: string): Promise<string | null> {
    return SecureStore.getItemAsync(key, {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
  }

  async setItem(key: string, value: string): Promise<void> {
    await SecureStore.setItemAsync(key, value, {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
  }

  async deleteItem(key: string): Promise<void> {
    await SecureStore.deleteItemAsync(key);
  }
}

export async function isBiometricAvailable(): Promise<boolean> {
  try {
    const hasHardware = await LocalAuthentication.hasHardwareAsync();
    const enrolled = await LocalAuthentication.isEnrolledAsync();
    return hasHardware && enrolled;
  } catch {
    return false;
  }
}

/**
 * Generates a 256-bit cryptographic wrapping key for biometric vault encryption
 * so raw user PINs are never persisted in Keychain/Keystore.
 */
export async function generateBiometricWrappingSecret(): Promise<string> {
  const bytes = await Crypto.getRandomBytesAsync(32);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Stores a high-entropy biometric wrapping key protected by hardware device authentication
 * (Android Keystore setUserAuthenticationRequired / iOS biometryCurrentSet).
 */
export async function storeBiometricVaultSecret(
  secret: string,
  promptMessage = 'Enable biometric unlock for ELIX WALLET'
): Promise<boolean> {
  try {
    await SecureStore.setItemAsync(BIOMETRIC_SECRET_KEY, secret, {
      keychainService: BIOMETRIC_KEYCHAIN_SERVICE,
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      requireAuthentication: true,
      authenticationPrompt: promptMessage,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Retrieves the biometric wrapping key only after OS-enforced device authentication succeeds.
 * Returns null safely on cancellation, failure, or invalidated biometric enrollment.
 */
export async function readBiometricVaultSecret(
  promptMessage = 'Unlock ELIX WALLET'
): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(BIOMETRIC_SECRET_KEY, {
      keychainService: BIOMETRIC_KEYCHAIN_SERVICE,
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      requireAuthentication: true,
      authenticationPrompt: promptMessage,
    });
  } catch {
    return null;
  }
}

export async function clearBiometricVaultSecret(): Promise<void> {
  await SecureStore.deleteItemAsync(BIOMETRIC_SECRET_KEY, {
    keychainService: BIOMETRIC_KEYCHAIN_SERVICE,
  }).catch(() => undefined);
}

export async function authenticateWithBiometrics(promptMessage = 'Unlock ELIX WALLET'): Promise<boolean> {
  try {
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage,
      cancelLabel: 'Use PIN',
      disableDeviceFallback: true,
    });
    return result.success;
  } catch {
    return false;
  }
}

export async function copySensitiveWithAutoClear(text: string, clearAfterMs = 30_000): Promise<void> {
  await Clipboard.setStringAsync(text);
  setTimeout(() => {
    Clipboard.setStringAsync('').catch(() => undefined);
  }, clearAfterMs);
}
