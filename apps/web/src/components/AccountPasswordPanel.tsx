import React, { useEffect, useState } from 'react';
import { Lock } from 'lucide-react';
import { apiClient, clearStoredAuthSession } from '../services/apiClient';
import { formatUserError } from '../utils/presentation';
import { StatusBadge } from './ui/StatusBadge';

export function validateAccountPasswordStrength(password: string): string | null {
  if (password.length < 8) return 'Password must be at least 8 characters.';
  if (password.length > 128) return 'Password must be at most 128 characters.';
  if (!/[A-Z]/.test(password)) return 'Password must include at least one uppercase letter.';
  if (!/[a-z]/.test(password)) return 'Password must include at least one lowercase letter.';
  if (!/[0-9]/.test(password)) return 'Password must include at least one number.';
  return null;
}

export function AccountPasswordPanel({
  authEmail,
  isSignedInEmailAccount,
  initialShowForgot = false,
  onResetCompleted,
}: {
  authEmail?: string | null;
  isSignedInEmailAccount: boolean;
  initialShowForgot?: boolean;
  onResetCompleted?: () => void;
}) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [changeBusy, setChangeBusy] = useState(false);
  const [changeStatus, setChangeStatus] = useState<{
    tone: 'ok' | 'danger' | 'warn';
    message: string;
  } | null>(null);

  const [forgotOpen, setForgotOpen] = useState(initialShowForgot);
  const [resetEmail, setResetEmail] = useState(authEmail ?? '');
  const [otpInput, setOtpInput] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [otpVerified, setOtpVerified] = useState(false);
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');
  const [cooldownSec, setCooldownSec] = useState(0);
  const [forgotBusy, setForgotBusy] = useState(false);
  const [forgotStatus, setForgotStatus] = useState<{
    tone: 'ok' | 'danger' | 'warn' | 'info';
    message: string;
  } | null>(null);

  useEffect(() => {
    if (authEmail && !resetEmail) {
      setResetEmail(authEmail);
    }
  }, [authEmail, resetEmail]);

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const id = setTimeout(() => setCooldownSec((c) => Math.max(0, c - 1)), 1000);
    return () => clearTimeout(id);
  }, [cooldownSec]);

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setChangeStatus(null);
    if (!isSignedInEmailAccount) {
      setChangeStatus({
        tone: 'warn',
        message: 'Sign in with your ELIX email account first, or use Forgot Password? below.',
      });
      return;
    }
    if (!currentPassword) {
      setChangeStatus({ tone: 'danger', message: 'Enter your current account password.' });
      return;
    }
    const strengthErr = validateAccountPasswordStrength(newPassword);
    if (strengthErr) {
      setChangeStatus({ tone: 'danger', message: strengthErr });
      return;
    }
    if (newPassword === currentPassword) {
      setChangeStatus({
        tone: 'danger',
        message: 'New password must be different from your current password.',
      });
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setChangeStatus({ tone: 'danger', message: 'New password confirmation does not match.' });
      return;
    }

    setChangeBusy(true);
    try {
      const res = await apiClient.changeAccountPassword({
        currentPassword,
        newPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      setChangeStatus({
        tone: 'ok',
        message: res.message || 'Account password changed and prior sessions revoked.',
      });
    } catch (err) {
      setChangeStatus({
        tone: 'danger',
        message: formatUserError(err, 'Unable to change account password.'),
      });
    } finally {
      setChangeBusy(false);
    }
  };

  const handleRequestOtp = async () => {
    setForgotStatus(null);
    const trimmed = resetEmail.trim();
    if (!trimmed) {
      setForgotStatus({ tone: 'danger', message: 'Enter your registered email address.' });
      return;
    }
    setForgotBusy(true);
    try {
      const res = await apiClient.requestPasswordResetOtp(trimmed);
      setOtpSent(true);
      setOtpVerified(false);
      setCooldownSec(res.cooldownSeconds || 60);
      setForgotStatus({
        tone: 'info',
        message: res.message,
      });
    } catch (err) {
      setForgotStatus({
        tone: 'danger',
        message: formatUserError(err, 'Unable to send password recovery code right now.'),
      });
    } finally {
      setForgotBusy(false);
    }
  };

  const handleVerifyOtp = async () => {
    setForgotStatus(null);
    const trimmedOtp = otpInput.trim();
    if (!/^\d{6}$/.test(trimmedOtp)) {
      setForgotStatus({ tone: 'danger', message: 'Enter the 6-digit numeric verification code.' });
      return;
    }
    setForgotBusy(true);
    try {
      await apiClient.verifyPasswordResetOtp(resetEmail.trim(), trimmedOtp);
      setOtpVerified(true);
      setForgotStatus({
        tone: 'ok',
        message: 'Email verified. Enter and confirm your new account password below.',
      });
    } catch (err) {
      setOtpVerified(false);
      setForgotStatus({
        tone: 'danger',
        message: formatUserError(err, 'Verification code is invalid or expired.'),
      });
    } finally {
      setForgotBusy(false);
    }
  };

  const handleCompleteReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setForgotStatus(null);
    const strengthErr = validateAccountPasswordStrength(resetNewPassword);
    if (strengthErr) {
      setForgotStatus({ tone: 'danger', message: strengthErr });
      return;
    }
    if (resetNewPassword !== resetConfirmPassword) {
      setForgotStatus({ tone: 'danger', message: 'New password confirmation does not match.' });
      return;
    }
    setForgotBusy(true);
    try {
      const res = await apiClient.resetPasswordWithOtp({
        email: resetEmail.trim(),
        otp: otpInput.trim(),
        newPassword: resetNewPassword,
      });
      clearStoredAuthSession();
      setOtpInput('');
      setOtpSent(false);
      setOtpVerified(false);
      setResetNewPassword('');
      setResetConfirmPassword('');
      setForgotStatus({
        tone: 'ok',
        message: res.message,
      });
      onResetCompleted?.();
    } catch (err) {
      setForgotStatus({
        tone: 'danger',
        message: formatUserError(err, 'Unable to reset password right now.'),
      });
    } finally {
      setForgotBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div
        className="card-subtle"
        style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}
      >
        <strong>Account Login vs. Wallet Encryption:</strong> Your account login password is
        separate from your local 6–12 digit Wallet Vault PIN. Account password recovery never
        decrypts, replaces, or resets your wallet seed phrase or private keys. If you lose your
        wallet encryption PIN without a biometric key or encrypted backup, you must restore your
        wallet using your 12 or 24-word recovery phrase.
      </div>

      {!initialShowForgot && (
        <form
          onSubmit={handleChangePassword}
          style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
        >
          <div>
            <label htmlFor="settings-current-password" className="field-label">
              Current Password
            </label>
            <input
              id="settings-current-password"
              className="input"
              type="password"
              autoComplete="current-password"
              placeholder="Enter current password"
              value={currentPassword}
              onChange={(e) => {
                setChangeStatus(null);
                setCurrentPassword(e.target.value);
              }}
            />
            <div style={{ marginTop: 4 }}>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                style={{ padding: '2px 0', color: 'var(--accent)', fontSize: 12 }}
                onClick={() => setForgotOpen((v) => !v)}
              >
                Forgot Password?
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="settings-new-password" className="field-label">
              New Password
            </label>
            <input
              id="settings-new-password"
              className="input"
              type="password"
              autoComplete="new-password"
              placeholder="8+ chars, uppercase, lowercase, number"
              value={newPassword}
              onChange={(e) => {
                setChangeStatus(null);
                setNewPassword(e.target.value);
              }}
            />
          </div>

          <div>
            <label htmlFor="settings-confirm-new-password" className="field-label">
              Confirm New Password
            </label>
            <input
              id="settings-confirm-new-password"
              className="input"
              type="password"
              autoComplete="new-password"
              placeholder="Re-enter new password"
              value={confirmNewPassword}
              onChange={(e) => {
                setChangeStatus(null);
                setConfirmNewPassword(e.target.value);
              }}
            />
          </div>

          {changeStatus && (
            <StatusBadge tone={changeStatus.tone}>{changeStatus.message}</StatusBadge>
          )}

          <button
            type="submit"
            className="btn btn-primary"
            disabled={
              changeBusy || !currentPassword || !newPassword || !confirmNewPassword
            }
          >
            <Lock size={14} /> {changeBusy ? 'Updating Password...' : 'Change Password'}
          </button>
        </form>
      )}

      {(forgotOpen || initialShowForgot) && (
        <div
          className="card-subtle"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            borderColor: 'var(--accent-border)',
          }}
        >
          <div style={{ fontWeight: 600, fontSize: 14 }}>Reset Forgotten Account Password</div>

          <div>
            <label htmlFor="forgot-password-email" className="field-label">
              Registered Email
            </label>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                id="forgot-password-email"
                className="input"
                style={{ flex: 1, minWidth: 180 }}
                type="email"
                autoComplete="email"
                placeholder="you@example.com"
                value={resetEmail}
                onChange={(e) => {
                  setResetEmail(e.target.value);
                  setOtpSent(false);
                  setOtpVerified(false);
                }}
              />
              <button
                type="button"
                className="btn btn-sm"
                disabled={forgotBusy || cooldownSec > 0 || !resetEmail.trim()}
                onClick={() => void handleRequestOtp()}
              >
                {cooldownSec > 0
                  ? `Resend in ${cooldownSec}s`
                  : otpSent
                    ? 'Resend Code'
                    : 'Send Verification Code'}
              </button>
            </div>
          </div>

          {otpSent && !otpVerified && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: 150 }}>
                <label htmlFor="forgot-password-otp" className="field-label">
                  Email Verification Code (6 digits)
                </label>
                <input
                  id="forgot-password-otp"
                  className="input mono"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="000000"
                  value={otpInput}
                  onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                />
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={forgotBusy || otpInput.trim().length !== 6}
                onClick={() => void handleVerifyOtp()}
              >
                Verify Email Code
              </button>
            </div>
          )}

          {otpVerified && (
            <form
              onSubmit={handleCompleteReset}
              style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
            >
              <div>
                <label htmlFor="forgot-new-password" className="field-label">
                  New Password
                </label>
                <input
                  id="forgot-new-password"
                  className="input"
                  type="password"
                  autoComplete="new-password"
                  placeholder="8+ chars, uppercase, lowercase, number"
                  value={resetNewPassword}
                  onChange={(e) => setResetNewPassword(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="forgot-confirm-password" className="field-label">
                  Confirm New Password
                </label>
                <input
                  id="forgot-confirm-password"
                  className="input"
                  type="password"
                  autoComplete="new-password"
                  placeholder="Confirm new password"
                  value={resetConfirmPassword}
                  onChange={(e) => setResetConfirmPassword(e.target.value)}
                />
              </div>
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={forgotBusy || !resetNewPassword || !resetConfirmPassword}
              >
                {forgotBusy ? 'Resetting...' : 'Reset Password'}
              </button>
            </form>
          )}

          {forgotStatus && (
            <StatusBadge tone={forgotStatus.tone}>{forgotStatus.message}</StatusBadge>
          )}
        </div>
      )}
    </div>
  );
}
