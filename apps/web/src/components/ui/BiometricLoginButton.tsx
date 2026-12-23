import React from 'react';
import { Fingerprint, ShieldCheck } from 'lucide-react';
import type { WebAuthnSupportInfo } from '../../utils/webauthn';
import { StatusBadge } from './StatusBadge';

export function BiometricLoginButton({
  support,
  enrolledOnThisDevice,
  otherDevicesCount = 0,
  busy = false,
  verified = false,
  onClick,
}: {
  support: WebAuthnSupportInfo | null;
  enrolledOnThisDevice: boolean;
  otherDevicesCount?: number;
  busy?: boolean;
  verified?: boolean;
  onClick: () => void;
}) {
  const checking = support === null;
  const available = Boolean(support?.supported && support?.platformAvailable);
  const canAuthenticate = available && enrolledOnThisDevice;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <button
        type="button"
        className={`btn biometric-btn ${verified ? 'biometric-btn-verified' : ''}`}
        disabled={checking || !canAuthenticate || busy}
        onClick={onClick}
      >
        {verified ? <ShieldCheck size={18} /> : <Fingerprint size={18} />}
        <span>
          {busy
            ? 'Verifying Device Authentication...'
            : verified
              ? 'Device Identity Verified'
              : 'Continue with Biometrics'}
        </span>
      </button>

      {checking ? (
        <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
          Checking platform authenticator availability on this device...
        </div>
      ) : !available ? (
        <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
          {support.reason ??
            'No platform biometric or passkey authenticator is available on this device. Unlock using your 6–12 digit PIN below.'}
        </div>
      ) : !enrolledOnThisDevice ? (
        <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
          {otherDevicesCount > 0
            ? `Biometrics are enrolled on ${otherDevicesCount} other device${otherDevicesCount === 1 ? '' : 's'}, not on ${support.deviceLabel}. Unlock with your 6–12 digit PIN, then enable biometrics on this device in Settings.`
            : `Device authentication is supported on ${support.deviceLabel}. Unlock with your 6–12 digit PIN and enable biometrics on this device in Settings.`}
        </div>
      ) : verified ? (
        <div>
          <StatusBadge tone="ok">
            Verified via {support.deviceLabel} WebAuthn. Enter your 6–12 digit PIN to decrypt your wallet vault.
          </StatusBadge>
        </div>
      ) : (
        <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
          Uses your current device&apos;s security method (Windows Hello, Face ID, Touch ID, Android biometrics, or passkey).
        </div>
      )}
    </div>
  );
}
