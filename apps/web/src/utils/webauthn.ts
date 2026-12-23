import type { EncryptedVaultBlob } from '@wallet/core';

/**
 * Browser WebAuthn (Platform Authenticator) helpers for ELIX WALLET.
 * Handles capability detection, per-device passkey enrollment, challenge freshness,
 * authenticatorData / clientDataJSON validation, signature verification, and optional
 * hardware PRF output. Never collects or stores biometric templates, images, or PINs.
 */

export interface WebAuthnSupportInfo {
  supported: boolean;
  platformAvailable: boolean;
  deviceLabel: string;
  reason?: string;
}

export interface StoredBiometricCredential {
  credentialIdBase64Url: string;
  publicKeySpkiBase64Url?: string;
  alg?: number;
  rpId: string;
  deviceId: string;
  deviceLabel: string;
  enrolledAt: string;
  prfEnabled: boolean;
  prfSaltBase64Url?: string;
  biometricEncryptedVault?: EncryptedVaultBlob;
}

export type WebAuthnFailureReason =
  | 'unsupported'
  | 'not_enrolled'
  | 'cancelled'
  | 'timeout'
  | 'expired'
  | 'invalid_credential'
  | 'verification_failed';

export interface BiometricEnrollResult {
  ok: boolean;
  credential?: StoredBiometricCredential;
  prfSecretHex?: string;
  reason?: WebAuthnFailureReason;
  message: string;
}

export interface BiometricAuthResult {
  ok: boolean;
  matchedCredentialId?: string;
  prfSecretHex?: string;
  reason?: WebAuthnFailureReason;
  message: string;
}

const CHALLENGE_TTL_MS = 120_000;
const DEVICE_ID_STORAGE_KEY = 'elix_device_id_v1';

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function fromBase64Url(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function getDeviceDisplayLabel(): string {
  if (typeof navigator === 'undefined') return 'Current Device';
  const ua = navigator.userAgent ?? '';
  if (/Windows/i.test(ua)) return 'Windows Device';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'Apple iOS Device';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'macOS Device';
  if (/Android/i.test(ua)) return 'Android Device';
  if (/Linux/i.test(ua)) return 'Linux Device';
  return 'Current Device';
}

export function getOrCreateLocalDeviceId(): string {
  try {
    if (typeof localStorage !== 'undefined') {
      const existing = localStorage.getItem(DEVICE_ID_STORAGE_KEY);
      if (existing && existing.trim().length >= 16) {
        return existing;
      }
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      const created = bytesToHex(bytes);
      localStorage.setItem(DEVICE_ID_STORAGE_KEY, created);
      return created;
    }
  } catch {
    // Fall back to deterministic session-scoped ID when storage is unavailable
  }
  return 'ephemeral-device';
}

export function normalizeBiometricCredentials(params: {
  legacyCredential?: StoredBiometricCredential;
  legacyPrfVault?: EncryptedVaultBlob;
  credentials?: StoredBiometricCredential[];
  fallbackDeviceId?: string;
}): StoredBiometricCredential[] {
  const list = Array.isArray(params.credentials) ? [...params.credentials] : [];
  if (list.length === 0 && params.legacyCredential) {
    list.push({
      ...params.legacyCredential,
      deviceId: params.legacyCredential.deviceId || params.fallbackDeviceId || 'unknown-device',
      deviceLabel: params.legacyCredential.deviceLabel || 'Enrolled Device',
      biometricEncryptedVault:
        params.legacyCredential.biometricEncryptedVault ?? params.legacyPrfVault,
    });
  }
  return list;
}

export function getEligibleCredentialsForCurrentDevice(
  credentials: StoredBiometricCredential[],
  currentDeviceId: string,
  currentRpId: string
): StoredBiometricCredential[] {
  return credentials.filter(
    (c) =>
      Boolean(c.credentialIdBase64Url) &&
      c.deviceId === currentDeviceId &&
      c.rpId === currentRpId
  );
}

export function classifyWebAuthnError(err: unknown): {
  reason: WebAuthnFailureReason;
  message: string;
} {
  const name =
    typeof err === 'object' && err !== null && 'name' in err
      ? String((err as { name?: unknown }).name ?? '')
      : '';
  const msg =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err !== null && 'message' in err
        ? String((err as { message?: unknown }).message ?? '')
        : String(err ?? '');

  if (name === 'NotAllowedError') {
    if (/timed?\s*out/i.test(msg)) {
      return {
        reason: 'timeout',
        message: 'Device authentication timed out. Try again or unlock with your 6–12 digit PIN.',
      };
    }
    return {
      reason: 'cancelled',
      message: 'Device authentication was cancelled. Enter your 6–12 digit PIN to unlock.',
    };
  }
  if (name === 'AbortError') {
    return {
      reason: 'cancelled',
      message: 'Device authentication was cancelled. Enter your 6–12 digit PIN to unlock.',
    };
  }
  if (name === 'InvalidStateError' || name === 'UnknownError') {
    return {
      reason: 'invalid_credential',
      message:
        'This device passkey is invalid or was removed from your OS authenticator. Unlock with your 6–12 digit PIN and re-enroll biometrics in Settings.',
    };
  }
  if (name === 'NotSupportedError' || name === 'SecurityError') {
    return {
      reason: 'unsupported',
      message: 'Platform biometrics or device passkeys are not supported on this device or origin.',
    };
  }
  return {
    reason: 'verification_failed',
    message: 'Device authentication failed. Please unlock with your 6–12 digit PIN.',
  };
}

export async function detectWebAuthnSupport(): Promise<WebAuthnSupportInfo> {
  const deviceLabel = getDeviceDisplayLabel();
  if (
    typeof window === 'undefined' ||
    typeof PublicKeyCredential === 'undefined' ||
    typeof navigator === 'undefined' ||
    !navigator.credentials?.create ||
    !navigator.credentials?.get
  ) {
    return {
      supported: false,
      platformAvailable: false,
      deviceLabel,
      reason: 'WebAuthn platform authentication is not supported in this browser.',
    };
  }

  if (!window.isSecureContext) {
    return {
      supported: false,
      platformAvailable: false,
      deviceLabel,
      reason: 'Device authentication requires a secure context (HTTPS or localhost).',
    };
  }

  try {
    const checker = PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable;
    const platformAvailable = typeof checker === 'function' ? await checker.call(PublicKeyCredential) : false;
    return {
      supported: true,
      platformAvailable: Boolean(platformAvailable),
      deviceLabel,
      reason: platformAvailable
        ? undefined
        : 'No platform authenticator (Windows Hello, Face ID, Touch ID, or Android biometrics) is available on this device.',
    };
  } catch {
    return {
      supported: true,
      platformAvailable: false,
      deviceLabel,
      reason: 'Unable to verify platform authenticator availability on this device.',
    };
  }
}

export async function enrollBiometricCredential(params: {
  accountLabel: string;
  userHandle?: string;
  deviceId?: string;
}): Promise<BiometricEnrollResult> {
  const support = await detectWebAuthnSupport();
  if (!support.supported || !support.platformAvailable) {
    return {
      ok: false,
      reason: 'unsupported',
      message: support.reason ?? 'Device authentication is unavailable on this device.',
    };
  }

  const rpId = window.location.hostname || 'localhost';
  const deviceId = params.deviceId || getOrCreateLocalDeviceId();
  const challenge = new Uint8Array(32);
  crypto.getRandomValues(challenge);
  const expiresAt = Date.now() + CHALLENGE_TTL_MS;

  const userIdBytes = new TextEncoder().encode(params.userHandle || `elix-${deviceId.slice(0, 12)}-${Date.now()}`);
  const prfSalt = new Uint8Array(32);
  crypto.getRandomValues(prfSalt);

  try {
    const creationOptions: CredentialCreationOptions = {
      publicKey: {
        challenge: toArrayBuffer(challenge),
        rp: {
          name: 'ELIX WALLET',
          id: rpId,
        },
        user: {
          id: toArrayBuffer(userIdBytes),
          name: params.accountLabel || support.deviceLabel,
          displayName: `${params.accountLabel || 'ELIX Wallet'} (${support.deviceLabel})`,
        },
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 }, // ES256 (ECDSA P-256)
          { type: 'public-key', alg: -257 }, // RS256
        ],
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          userVerification: 'required',
          residentKey: 'preferred',
        },
        timeout: 60_000,
        attestation: 'none',
        extensions: {
          prf: {
            eval: {
              first: toArrayBuffer(prfSalt),
            },
          },
        } as AuthenticationExtensionsClientInputs,
      },
    };

    const cred = (await navigator.credentials.create(creationOptions)) as PublicKeyCredential | null;
    if (!cred) {
      return {
        ok: false,
        reason: 'cancelled',
        message: 'Device biometric enrollment was cancelled.',
      };
    }

    if (Date.now() > expiresAt) {
      return {
        ok: false,
        reason: 'expired',
        message: 'Enrollment challenge expired. Please try again.',
      };
    }

    const response = cred.response as AuthenticatorAttestationResponse;
    const clientDataText = new TextDecoder().decode(response.clientDataJSON);
    const clientData = JSON.parse(clientDataText) as {
      type?: string;
      challenge?: string;
      origin?: string;
    };
    const expectedChallenge = toBase64Url(challenge);
    if (
      clientData.type !== 'webauthn.create' ||
      clientData.challenge !== expectedChallenge ||
      clientData.origin !== window.location.origin
    ) {
      return {
        ok: false,
        reason: 'verification_failed',
        message: 'Credential client verification failed.',
      };
    }

    let publicKeySpkiBase64Url: string | undefined;
    let alg: number | undefined;
    if (typeof response.getPublicKey === 'function') {
      const spki = response.getPublicKey();
      if (spki) {
        publicKeySpkiBase64Url = toBase64Url(new Uint8Array(spki));
      }
    }
    if (typeof response.getPublicKeyAlgorithm === 'function') {
      alg = response.getPublicKeyAlgorithm();
    }

    const extResults =
      typeof cred.getClientExtensionResults === 'function'
        ? (cred.getClientExtensionResults() as {
            prf?: { enabled?: boolean; results?: { first?: ArrayBuffer } };
          })
        : undefined;
    const prfFirst = extResults?.prf?.results?.first;
    const prfSecretHex = prfFirst ? bytesToHex(new Uint8Array(prfFirst)) : undefined;
    const prfEnabled = Boolean(prfSecretHex || extResults?.prf?.enabled);

    return {
      ok: true,
      prfSecretHex,
      credential: {
        credentialIdBase64Url: toBase64Url(new Uint8Array(cred.rawId)),
        publicKeySpkiBase64Url,
        alg,
        rpId,
        deviceId,
        deviceLabel: support.deviceLabel,
        enrolledAt: new Date().toISOString(),
        prfEnabled: Boolean(prfSecretHex && prfEnabled),
        prfSaltBase64Url: prfEnabled ? toBase64Url(prfSalt) : undefined,
      },
      message: prfSecretHex
        ? `Biometrics enabled on ${support.deviceLabel} with hardware key unlock.`
        : `Biometrics enabled on ${support.deviceLabel} for identity verification (PIN still required to decrypt vault).`,
    };
  } catch (err) {
    const classified = classifyWebAuthnError(err);
    return {
      ok: false,
      reason: classified.reason,
      message: classified.message,
    };
  }
}

export async function verifyWebAuthnAssertionPayload(params: {
  credential: StoredBiometricCredential;
  expectedChallenge: Uint8Array;
  expectedOrigin: string;
  expiresAt: number;
  assertion: {
    rawId: ArrayBuffer;
    response: {
      clientDataJSON: ArrayBuffer;
      authenticatorData: ArrayBuffer;
      signature: ArrayBuffer;
    };
    getClientExtensionResults?: () => unknown;
  };
}): Promise<BiometricAuthResult> {
  if (Date.now() > params.expiresAt) {
    return {
      ok: false,
      reason: 'expired',
      message: 'Authentication challenge expired. Try again or enter your 6–12 digit PIN.',
    };
  }

  const expectedCredId = fromBase64Url(params.credential.credentialIdBase64Url);
  const actualCredId = new Uint8Array(params.assertion.rawId);
  if (!bytesEqual(expectedCredId, actualCredId)) {
    return {
      ok: false,
      reason: 'invalid_credential',
      message: 'Returned device credential does not match this wallet. Enter your 6–12 digit PIN.',
    };
  }

  let clientData: { type?: string; challenge?: string; origin?: string };
  try {
    const decoded = new TextDecoder().decode(params.assertion.response.clientDataJSON);
    clientData = JSON.parse(decoded) as { type?: string; challenge?: string; origin?: string };
  } catch {
    return {
      ok: false,
      reason: 'verification_failed',
      message: 'Invalid WebAuthn client response. Use your 6–12 digit PIN instead.',
    };
  }

  if (
    clientData.type !== 'webauthn.get' ||
    clientData.challenge !== toBase64Url(params.expectedChallenge) ||
    clientData.origin !== params.expectedOrigin
  ) {
    return {
      ok: false,
      reason: 'verification_failed',
      message: 'WebAuthn challenge or origin verification failed.',
    };
  }

  const authData = new Uint8Array(params.assertion.response.authenticatorData);
  if (authData.length < 37) {
    return {
      ok: false,
      reason: 'verification_failed',
      message: 'Incomplete authenticator response.',
    };
  }

  const expectedRpHash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(params.credential.rpId))
  );
  if (!bytesEqual(authData.slice(0, 32), expectedRpHash)) {
    return {
      ok: false,
      reason: 'verification_failed',
      message: 'Authenticator RP ID verification failed.',
    };
  }

  const flags = authData[32]!;
  const userPresent = (flags & 0x01) !== 0;
  const userVerified = (flags & 0x04) !== 0;
  if (!userPresent || !userVerified) {
    return {
      ok: false,
      reason: 'verification_failed',
      message: 'Device user verification was not confirmed.',
    };
  }

  if (params.credential.publicKeySpkiBase64Url && (params.credential.alg ?? -7) === -7) {
    try {
      const spkiBytes = fromBase64Url(params.credential.publicKeySpkiBase64Url);
      const clientDataHash = new Uint8Array(
        await crypto.subtle.digest('SHA-256', params.assertion.response.clientDataJSON)
      );
      const signedPayload = new Uint8Array(authData.length + clientDataHash.length);
      signedPayload.set(authData, 0);
      signedPayload.set(clientDataHash, authData.length);

      const publicKey = await crypto.subtle.importKey(
        'spki',
        toArrayBuffer(spkiBytes),
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify']
      );

      const sigBytes = new Uint8Array(params.assertion.response.signature);
      const p1363Sig = derEcdsaToP1363(sigBytes);
      if (!p1363Sig) {
        return {
          ok: false,
          reason: 'verification_failed',
          message: 'Biometric signature format invalid.',
        };
      }

      const validSig = await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        publicKey,
        toArrayBuffer(p1363Sig),
        toArrayBuffer(signedPayload)
      );
      if (!validSig) {
        return {
          ok: false,
          reason: 'verification_failed',
          message: 'Biometric assertion signature verification failed.',
        };
      }
    } catch {
      return {
        ok: false,
        reason: 'verification_failed',
        message: 'Could not verify cryptographic assertion signature.',
      };
    }
  }

  const extResults =
    typeof params.assertion.getClientExtensionResults === 'function'
      ? (params.assertion.getClientExtensionResults() as {
          prf?: { results?: { first?: ArrayBuffer } };
        })
      : undefined;
  const prfFirst = extResults?.prf?.results?.first;
  const prfSecretHex = prfFirst ? bytesToHex(new Uint8Array(prfFirst)) : undefined;

  return {
    ok: true,
    matchedCredentialId: params.credential.credentialIdBase64Url,
    prfSecretHex,
    message: 'Device authentication succeeded.',
  };
}

function derEcdsaToP1363(der: Uint8Array): Uint8Array | null {
  if (der.length === 64) return der;
  if (der.length < 8 || der[0] !== 0x30) return null;
  let offset = 2;
  if (der[1]! & 0x80) {
    offset = 2 + (der[1]! & 0x7f);
  }
  if (der[offset] !== 0x02) return null;
  const rLen = der[offset + 1]!;
  const rStart = offset + 2;
  const sTag = rStart + rLen;
  if (der[sTag] !== 0x02) return null;
  const sLen = der[sTag + 1]!;
  const sStart = sTag + 2;
  if (sStart + sLen > der.length) return null;

  const rSlice = der.slice(rStart, rStart + rLen);
  const sSlice = der.slice(sStart, sStart + sLen);

  const out = new Uint8Array(64);
  const rTrimmed = rSlice.length > 32 ? rSlice.slice(rSlice.length - 32) : rSlice;
  const sTrimmed = sSlice.length > 32 ? sSlice.slice(sSlice.length - 32) : sSlice;
  out.set(rTrimmed, 32 - rTrimmed.length);
  out.set(sTrimmed, 64 - sTrimmed.length);
  return out;
}

export async function authenticateWithBiometricCredentials(
  credentials: StoredBiometricCredential[]
): Promise<BiometricAuthResult> {
  if (credentials.length === 0) {
    return {
      ok: false,
      reason: 'not_enrolled',
      message: 'Biometrics are not enrolled on this device yet. Unlock with your 6–12 digit PIN.',
    };
  }

  const support = await detectWebAuthnSupport();
  if (!support.supported || !support.platformAvailable) {
    return {
      ok: false,
      reason: 'unsupported',
      message: support.reason ?? 'Biometrics are unavailable on this device.',
    };
  }

  const challenge = new Uint8Array(32);
  crypto.getRandomValues(challenge);
  const expiresAt = Date.now() + CHALLENGE_TTL_MS;
  const primary = credentials[0]!;

  const prfCred = credentials.find((c) => c.prfEnabled && c.prfSaltBase64Url);
  const extensions = prfCred?.prfSaltBase64Url
    ? ({
        prf: {
          eval: {
            first: toArrayBuffer(fromBase64Url(prfCred.prfSaltBase64Url)),
          },
        },
      } as AuthenticationExtensionsClientInputs)
    : undefined;

  try {
    const assertion = (await navigator.credentials.get({
      publicKey: {
        challenge: toArrayBuffer(challenge),
        rpId: primary.rpId,
        allowCredentials: credentials.map((c) => ({
          id: toArrayBuffer(fromBase64Url(c.credentialIdBase64Url)),
          type: 'public-key' as const,
          transports: ['internal' as AuthenticatorTransport],
        })),
        userVerification: 'required',
        timeout: 60_000,
        ...(extensions ? { extensions } : {}),
      },
    })) as PublicKeyCredential | null;

    if (!assertion) {
      return {
        ok: false,
        reason: 'cancelled',
        message: 'Device authentication was cancelled. Use your 6–12 digit PIN instead.',
      };
    }

    const assertionId = toBase64Url(new Uint8Array(assertion.rawId));
    const matched = credentials.find((c) => c.credentialIdBase64Url === assertionId) ?? primary;
    const resp = assertion.response as AuthenticatorAssertionResponse;

    return await verifyWebAuthnAssertionPayload({
      credential: matched,
      expectedChallenge: challenge,
      expectedOrigin: window.location.origin,
      expiresAt,
      assertion: {
        rawId: assertion.rawId,
        response: {
          clientDataJSON: resp.clientDataJSON,
          authenticatorData: resp.authenticatorData,
          signature: resp.signature,
        },
        getClientExtensionResults:
          typeof assertion.getClientExtensionResults === 'function'
            ? () => assertion.getClientExtensionResults()
            : undefined,
      },
    });
  } catch (err) {
    const classified = classifyWebAuthnError(err);
    return {
      ok: false,
      reason: classified.reason,
      message: classified.message,
    };
  }
}
