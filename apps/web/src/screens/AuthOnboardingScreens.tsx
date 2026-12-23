import React, { useEffect, useMemo, useState } from 'react';
import {
  createVerificationChallenge,
  deriveAllAddresses,
  generateMnemonicPhrase,
  parseAndValidatePrivateKey,
  validateMnemonicPhrase,
  validateWalletPin,
  verifyChallengeAnswers,
  type SupportedPrivateKeyFamily,
} from '@wallet/core';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  KeyRound,
  Lock,
  PlusCircle,
  Shield,
} from 'lucide-react';
import { useWallet } from '../state/WalletContext';
import { formatUserError } from '../utils/presentation';
import { detectWebAuthnSupport, type WebAuthnSupportInfo } from '../utils/webauthn';
import { BiometricLoginButton } from '../components/ui/BiometricLoginButton';
import { FormField } from '../components/ui/FormField';
import { PinInput, PIN_MIN_LENGTH, validatePinInput } from '../components/ui/PinInput';
import { StatusBadge } from '../components/ui/StatusBadge';
import { AccountPasswordPanel } from '../components/AccountPasswordPanel';

function AuthHeader({
  title,
  subtitle,
  onBack,
}: {
  title: string;
  subtitle?: string;
  onBack?: () => void;
}) {
  return (
    <div style={{ marginBottom: 20 }}>
      {onBack && (
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          onClick={onBack}
          style={{ paddingLeft: 4, marginBottom: 10 }}
        >
          <ArrowLeft size={15} /> Back
        </button>
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
        <div className="brand-mark">
          <Shield size={18} />
        </div>
        <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--accent)', letterSpacing: '0.04em' }}>
          ELIX WALLET
        </span>
      </div>
      <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, letterSpacing: '-0.02em' }}>{title}</h1>
      {subtitle && (
        <p style={{ margin: '6px 0 0', fontSize: 14, color: 'var(--text-secondary)' }}>{subtitle}</p>
      )}
    </div>
  );
}

export function SplashScreen() {
  return (
    <div className="auth-shell">
      <div style={{ textAlign: 'center' }}>
        <div
          className="brand-mark"
          style={{ width: 64, height: 64, borderRadius: 18, margin: '0 auto 16px' }}
        >
          <Shield size={32} />
        </div>
        <h1 style={{ margin: 0, fontSize: 26, fontWeight: 700, letterSpacing: '-0.02em' }}>
          ELIX WALLET
        </h1>
        <p style={{ color: 'var(--text-secondary)', marginTop: 8, fontSize: 14 }}>
          One Wallet. Multiple Chains. Complete Control.
        </p>
      </div>
    </div>
  );
}

export function OnboardingScreen() {
  const { setScreen } = useWallet();
  return (
    <div className="auth-shell">
      <div className="auth-card auth-card-wide">
        <AuthHeader
          title="Welcome to ELIX WALLET"
          subtitle="A self-custody multi-chain wallet built for everyday clarity and security."
        />

        <div
          className="card-subtle"
          style={{
            fontSize: 13,
            color: 'var(--text-secondary)',
            lineHeight: 1.7,
            marginBottom: 22,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div>• Recovery phrases and private keys are generated and encrypted strictly on your device.</div>
          <div>• Manage Ethereum, BNB Chain, Polygon, Arbitrum, Optimism, Avalanche, Bitcoin, and Solana.</div>
          <div>• Track live portfolio balances, market prices, and transaction activity in USD or INR.</div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setScreen('create-wallet')}
          >
            <PlusCircle size={17} /> Create New Wallet
          </button>
          <button type="button" className="btn" onClick={() => setScreen('import-wallet')}>
            <Download size={17} /> Import Existing Recovery Phrase
          </button>
          <div className="grid-2" style={{ marginTop: 4 }}>
            <button type="button" className="btn" onClick={() => setScreen('login')}>
              <KeyRound size={16} /> Unlock / Sign In
            </button>
            <button type="button" className="btn" onClick={() => setScreen('register')}>
              <PlusCircle size={16} /> Create Account
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function LoginScreen() {
  const {
    hasVault,
    isUnlocked,
    unlockVaultWithPin,
    unlockWithPin,
    authenticateBiometrics,
    biometricEnabled,
    biometricCredentials,
    pinCooldownUntil,
    setScreen,
    authUser,
    authLoading,
    loginAccount,
    logoutAccount,
  } = useWallet();
  const [pin, setPin] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [bioSupport, setBioSupport] = useState<WebAuthnSupportInfo | null>(null);
  const [bioBusy, setBioBusy] = useState(false);
  const [bioVerified, setBioVerified] = useState(false);
  const [bioFeedback, setBioFeedback] = useState<{ tone: 'info' | 'warn' | 'danger' | 'ok'; message: string } | null>(null);
  const [showAccountAuth, setShowAccountAuth] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [cooldownRemaining, setCooldownRemaining] = useState(0);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authMsg, setAuthMsg] = useState<string | null>(null);
  const [forgotOpen, setForgotOpen] = useState(false);

  useEffect(() => {
    let mounted = true;
    detectWebAuthnSupport()
      .then((info) => {
        if (mounted) setBioSupport(info);
      })
      .catch(() => {
        if (mounted) {
          setBioSupport({ supported: false, platformAvailable: false, deviceLabel: 'Current Device' });
        }
      });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    const syncRemaining = () => {
      if (!pinCooldownUntil) {
        setCooldownRemaining(0);
        return;
      }
      const secs = Math.max(0, Math.ceil((pinCooldownUntil - Date.now()) / 1000));
      setCooldownRemaining(secs);
    };
    syncRemaining();
    if (!pinCooldownUntil) return;
    const timer = setInterval(syncRemaining, 1000);
    return () => clearInterval(timer);
  }, [pinCooldownUntil]);

  const attemptPinUnlock = (candidatePin: string) => {
    if (unlocking || cooldownRemaining > 0) return;
    const pinCheck = validatePinInput(candidatePin);
    if (!pinCheck.valid) {
      setError(pinCheck.message ?? 'Enter a valid 6 to 12 digit numeric PIN.');
      return;
    }
    setError(null);
    setUnlocking(true);
    try {
      const result = unlockVaultWithPin
        ? unlockVaultWithPin(candidatePin)
        : { ok: unlockWithPin(candidatePin), message: 'Invalid PIN. Please check your PIN and try again.' };
      if (!result.ok) {
        setPin('');
        setError(result.message ?? 'Incorrect PIN. Please try again.');
      }
    } finally {
      setUnlocking(false);
    }
  };

  const handleUnlock = (e: React.FormEvent) => {
    e.preventDefault();
    attemptPinUnlock(pin);
  };

  const handleBiometrics = async () => {
    if (!authenticateBiometrics) return;
    setError(null);
    setBioFeedback(null);
    setBioBusy(true);
    try {
      const res = await authenticateBiometrics();
      if (res.status === 'unlocked') {
        setBioVerified(true);
        return;
      }
      if (res.status === 'verified_needs_pin') {
        setBioVerified(true);
        setBioFeedback({ tone: 'ok', message: res.message });
        return;
      }
      setBioFeedback({
        tone: res.status === 'cancelled' || res.status === 'timeout' || res.status === 'expired' ? 'warn' : 'danger',
        message: res.message,
      });
    } finally {
      setBioBusy(false);
    }
  };

  const handleAccountLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthMsg(null);
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setAuthError('Please enter both your email address and password.');
      return;
    }
    try {
      const user = await loginAccount(trimmedEmail, password);
      setPassword('');
      setAuthMsg(`Signed in as ${user.email}.`);
      if (isUnlocked) {
        setScreen('home');
      }
    } catch (err) {
      setAuthError(formatUserError(err, 'Unable to sign in. Please try again.'));
    }
  };

  return (
    <div className="auth-shell">
      <div className="auth-card">
        <AuthHeader
          title="Unlock ELIX WALLET"
          subtitle="Authenticate with your device biometrics or enter your 6–12 digit wallet PIN."
          onBack={!hasVault ? () => setScreen('onboarding') : undefined}
        />

        {hasVault ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            <div className="card-subtle" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)' }}>
                Device Authentication
              </div>
              <BiometricLoginButton
                support={bioSupport}
                enrolledOnThisDevice={Boolean(biometricEnabled)}
                otherDevicesCount={Math.max(
                  0,
                  (biometricCredentials?.length ?? 0) - (biometricEnabled ? 1 : 0)
                )}
                busy={bioBusy}
                verified={bioVerified}
                onClick={handleBiometrics}
              />
              {bioFeedback && !bioVerified && (
                <StatusBadge tone={bioFeedback.tone}>{bioFeedback.message}</StatusBadge>
              )}
            </div>

            <form onSubmit={handleUnlock} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <PinInput
                id="unlock-pin"
                label={bioVerified ? 'Confirm 6–12 Digit PIN to Decrypt Vault' : '6–12 Digit Wallet PIN'}
                value={pin}
                disabled={unlocking || cooldownRemaining > 0}
                error={Boolean(error)}
                autoFocus={!biometricEnabled || bioVerified}
                onSubmit={() => attemptPinUnlock(pin)}
                onChange={(next) => {
                  setError(null);
                  setPin(next);
                }}
              />

              {cooldownRemaining > 0 && (
                <StatusBadge tone="warn">
                  Unlock temporarily paused. Try again in {cooldownRemaining}s.
                </StatusBadge>
              )}

              {error && cooldownRemaining === 0 && (
                <StatusBadge tone="danger">
                  <AlertTriangle size={14} /> {error}
                </StatusBadge>
              )}

              <button
                className="btn btn-primary"
                type="submit"
                disabled={unlocking || cooldownRemaining > 0 || pin.length < PIN_MIN_LENGTH}
              >
                <Lock size={16} /> {unlocking ? 'Unlocking Wallet...' : 'Unlock with Wallet PIN'}
              </button>
            </form>
          </div>
        ) : (
          <div className="card-subtle" style={{ marginBottom: 16 }}>
            <p style={{ color: 'var(--text-secondary)', fontSize: 13, margin: '0 0 12px' }}>
              No wallet has been set up on this browser yet. Create a new wallet or import an existing recovery phrase.
            </p>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button
                className="btn btn-primary btn-sm"
                type="button"
                onClick={() => setScreen('create-wallet')}
              >
                Create Wallet
              </button>
              <button
                className="btn btn-sm"
                type="button"
                onClick={() => setScreen('import-wallet')}
              >
                Import Wallet
              </button>
            </div>
          </div>
        )}

        <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '20px 0 14px' }} />

        <button
          type="button"
          className="btn btn-sm btn-ghost"
          style={{ width: '100%', justifyContent: 'space-between', padding: '6px 4px' }}
          aria-expanded={showAccountAuth}
          onClick={() => setShowAccountAuth((v) => !v)}
        >
          <span>Optional ELIX Account Sign-In {authUser ? `(${authUser.email})` : ''}</span>
          {showAccountAuth ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>

        {showAccountAuth && (
          <div style={{ marginTop: 12 }}>
            {authUser ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <StatusBadge tone="ok">Signed in as {authUser.email}</StatusBadge>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {isUnlocked && (
                    <button className="btn btn-primary btn-sm" type="button" onClick={() => setScreen('home')}>
                      Open Dashboard
                    </button>
                  )}
                  <button
                    className="btn btn-sm"
                    type="button"
                    disabled={authLoading}
                    onClick={() => logoutAccount()}
                  >
                    {authLoading ? 'Signing out...' : 'Sign Out'}
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleAccountLogin} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <input
                  className="input"
                  type="email"
                  autoComplete="email"
                  placeholder="Email address"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
                <input
                  className="input"
                  type="password"
                  autoComplete="current-password"
                  placeholder="Account password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    style={{ padding: '2px 0', color: 'var(--accent)', fontSize: 12 }}
                    onClick={() => setForgotOpen((v) => !v)}
                  >
                    Forgot Password?
                  </button>
                </div>
                {forgotOpen && (
                  <AccountPasswordPanel
                    authEmail={email.trim() || null}
                    isSignedInEmailAccount={false}
                    initialShowForgot
                    onResetCompleted={() => setAuthMsg('Password reset complete. Sign in with your new password.')}
                  />
                )}
                {authError && <StatusBadge tone="danger">{authError}</StatusBadge>}
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    className="btn btn-primary btn-sm"
                    type="submit"
                    disabled={authLoading || !email.trim() || !password}
                  >
                    {authLoading ? 'Signing in...' : 'Sign In'}
                  </button>
                  <button className="btn btn-sm" type="button" onClick={() => setScreen('register')}>
                    Create Account
                  </button>
                </div>
              </form>
            )}
            {authMsg && <p style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 8 }}>{authMsg}</p>}
          </div>
        )}
      </div>
    </div>
  );
}

export function RegisterScreen() {
  const { isUnlocked, hasVault, authLoading, registerAccount, setScreen } = useWallet();
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError('Please enter a valid email address.');
      return;
    }
    if (
      password.length < 8 ||
      !/[A-Z]/.test(password) ||
      !/[a-z]/.test(password) ||
      !/[0-9]/.test(password)
    ) {
      setError('Password must be 8+ characters and include uppercase, lowercase, and a number.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    try {
      const user = await registerAccount(trimmedEmail, password, displayName.trim() || undefined);
      setPassword('');
      setConfirmPassword('');
      setSuccessMsg(`Account created for ${user.email}.`);
      if (isUnlocked) {
        setScreen('home');
      } else if (hasVault) {
        setScreen('login');
      }
    } catch (err) {
      setError(formatUserError(err, 'Unable to create account. Please try again.'));
    }
  };

  return (
    <div className="auth-shell">
      <form className="auth-card" onSubmit={handleRegister}>
        <AuthHeader
          title="Create ELIX Account"
          subtitle="Optional account for saved preferences and price alerts. Your wallet keys never leave this device."
          onBack={() => setScreen(hasVault ? 'login' : 'onboarding')}
        />

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <FormField label="Display Name (optional)" htmlFor="reg-name">
            <input
              id="reg-name"
              className="input"
              type="text"
              placeholder="e.g. Alex"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
            />
          </FormField>
          <FormField label="Email Address" htmlFor="reg-email">
            <input
              id="reg-email"
              className="input"
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </FormField>
          <FormField
            label="Password"
            hint="At least 8 characters with uppercase, lowercase, and a number"
            htmlFor="reg-pass"
          >
            <input
              id="reg-pass"
              className="input"
              type="password"
              autoComplete="new-password"
              placeholder="Create a strong password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </FormField>
          <FormField label="Confirm Password" htmlFor="reg-confirm">
            <input
              id="reg-confirm"
              className="input"
              type="password"
              autoComplete="new-password"
              placeholder="Re-enter password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
            />
          </FormField>
        </div>

        {error && (
          <div style={{ marginTop: 14 }}>
            <StatusBadge tone="danger">
              <AlertTriangle size={14} /> {error}
            </StatusBadge>
          </div>
        )}
        {successMsg && (
          <div style={{ marginTop: 14 }}>
            <StatusBadge tone="ok">
              <CheckCircle2 size={14} /> {successMsg}
            </StatusBadge>
          </div>
        )}

        <div style={{ display: 'flex', gap: 10, marginTop: 18, flexWrap: 'wrap' }}>
          <button className="btn btn-primary" type="submit" disabled={authLoading}>
            {authLoading ? 'Creating Account...' : 'Create Account'}
          </button>
          <button className="btn" type="button" onClick={() => setScreen('login')}>
            Sign In Instead
          </button>
          {!hasVault && successMsg && (
            <>
              <button className="btn btn-primary" type="button" onClick={() => setScreen('create-wallet')}>
                Create Wallet
              </button>
              <button className="btn" type="button" onClick={() => setScreen('import-wallet')}>
                Import Wallet
              </button>
            </>
          )}
        </div>
      </form>
    </div>
  );
}

export function CreateWalletScreen() {
  const { setPendingMnemonic, setScreen } = useWallet();
  const [wordCount, setWordCount] = useState<12 | 24>(12);
  const [mnemonic, setMnemonic] = useState<string>(() => generateMnemonicPhrase(128));
  const [acknowledged, setAcknowledged] = useState(false);

  const regenerate = (count: 12 | 24) => {
    setWordCount(count);
    setMnemonic(generateMnemonicPhrase(count === 24 ? 256 : 128));
  };

  const words = mnemonic.split(' ');

  return (
    <div className="auth-shell">
      <div className="auth-card auth-card-wide">
        <AuthHeader
          title="Back Up Recovery Phrase"
          subtitle="Write these words down in order and store them offline. Anyone with this phrase controls your funds."
          onBack={() => setScreen('onboarding')}
        />

        <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
          <button
            type="button"
            className={`btn btn-sm ${wordCount === 12 ? 'btn-primary' : ''}`}
            onClick={() => regenerate(12)}
          >
            12 Words
          </button>
          <button
            type="button"
            className={`btn btn-sm ${wordCount === 24 ? 'btn-primary' : ''}`}
            onClick={() => regenerate(24)}
          >
            24 Words
          </button>
        </div>

        <div className="card-subtle seed-grid">
          {words.map((w, i) => (
            <div
              key={i}
              className="mono"
              style={{
                fontSize: 13,
                padding: '6px 8px',
                borderRadius: 8,
                background: 'var(--bg-card)',
                border: '1px solid var(--border)',
              }}
            >
              <span style={{ color: 'var(--text-muted)', marginRight: 6 }}>{i + 1}.</span>
              <span>{w}</span>
            </div>
          ))}
        </div>

        <label
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            margin: '16px 0',
            fontSize: 13,
            color: 'var(--text-secondary)',
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(e) => setAcknowledged(e.target.checked)}
          />
          I have securely backed up my recovery phrase offline.
        </label>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!acknowledged}
            onClick={() => {
              setPendingMnemonic(mnemonic);
              setScreen('verify-phrase');
            }}
          >
            Continue to Verification
          </button>
        </div>
      </div>
    </div>
  );
}

export function VerifyPhraseScreen() {
  const { pendingMnemonic, saveNewVault, setScreen } = useWallet();
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const challenge = useMemo(
    () => (pendingMnemonic ? createVerificationChallenge(pendingMnemonic, 3) : []),
    [pendingMnemonic]
  );

  if (!pendingMnemonic) {
    return (
      <div className="auth-shell">
        <div className="auth-card">
          <AuthHeader title="Recovery Verification" />
          <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
            No pending recovery phrase found. Start wallet creation to generate a new phrase.
          </p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setScreen('create-wallet')}
          >
            Start Wallet Creation
          </button>
        </div>
      </div>
    );
  }

  const handleFinish = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!verifyChallengeAnswers(pendingMnemonic, answers)) {
      setError('One or more verification words do not match your recovery phrase.');
      return;
    }
    const pinCheck = validateWalletPin(pin);
    if (!pinCheck.valid) {
      setError(pinCheck.reason ?? 'Wallet PIN must be 6 to 12 numeric digits.');
      return;
    }
    if (pin !== confirmPin) {
      setError('PIN confirmation does not match.');
      return;
    }
    setSaving(true);
    try {
      await saveNewVault(pendingMnemonic, pin, 'Main Wallet');
      setScreen('home');
    } catch (err) {
      setError(formatUserError(err, 'Unable to initialize local wallet.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="auth-shell">
      <form className="auth-card" onSubmit={handleFinish}>
        <AuthHeader
          title="Verify Phrase & Set PIN"
          subtitle="Confirm the requested words and choose a device PIN to protect your wallet."
          onBack={() => setScreen('create-wallet')}
        />

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 16 }}>
          {challenge.map((c) => (
            <FormField key={c.index} label={`Word #${c.index + 1}`} htmlFor={`word-${c.index}`}>
              <input
                id={`word-${c.index}`}
                className="input mono"
                value={answers[c.index] ?? ''}
                onChange={(e) => setAnswers({ ...answers, [c.index]: e.target.value })}
                placeholder={`Enter word #${c.index + 1}`}
              />
            </FormField>
          ))}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginBottom: 16 }}>
          <PinInput
            id="verify-pin"
            label="Create 6–12 Digit Wallet PIN"
            value={pin}
            error={Boolean(error && pin.length < PIN_MIN_LENGTH)}
            onChange={setPin}
          />
          <PinInput
            id="verify-pin-confirm"
            label="Confirm 6–12 Digit PIN"
            value={confirmPin}
            error={Boolean(error && pin !== confirmPin)}
            onChange={setConfirmPin}
          />
        </div>

        {error && (
          <div style={{ marginBottom: 14 }}>
            <StatusBadge tone="danger">
              <AlertTriangle size={14} /> {error}
            </StatusBadge>
          </div>
        )}

        <button type="submit" className="btn btn-primary" disabled={saving}>
          <CheckCircle2 size={16} /> {saving ? 'Creating Wallet...' : 'Encrypt & Open Wallet'}
        </button>
      </form>
    </div>
  );
}

export function ImportWalletScreen() {
  const wallet = useWallet();
  const { hasVault, isUnlocked, saveNewVault, saveImportedWalletVault, detectDuplicateWalletImport, setScreen, goBack } = wallet;
  const [importMode, setImportMode] = useState<'mnemonic' | 'private-key'>('mnemonic');
  const [phrase, setPhrase] = useState('');
  const [accountCount, setAccountCount] = useState<number>(1);
  const [pkFamily, setPkFamily] = useState<SupportedPrivateKeyFamily>('evm');
  const [privateKeyInput, setPrivateKeyInput] = useState('');
  const [pin, setPin] = useState('');
  const [label, setLabel] = useState('Imported Wallet');
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const previewResult = useMemo(() => {
    if (importMode === 'mnemonic') {
      const normalized = phrase.trim().toLowerCase().replace(/\s+/g, ' ');
      if (!normalized || !validateMnemonicPhrase(normalized)) {
        return null;
      }
      try {
        const derived = deriveAllAddresses(normalized, 0, label.trim() || 'Imported Wallet');
        return {
          kind: 'mnemonic' as const,
          secret: normalized,
          account: derived,
          note: `BIP-39 HD Wallet · ${accountCount} ${accountCount === 1 ? 'account' : 'accounts'}`,
        };
      } catch {
        return null;
      }
    }

    if (!privateKeyInput.trim()) return null;
    const pkRes = parseAndValidatePrivateKey(pkFamily, privateKeyInput);
    if (!pkRes.valid || !pkRes.secretToken) {
      return { kind: 'private-key-error' as const, error: pkRes.error ?? 'Invalid private key format.' };
    }
    try {
      const derived = deriveAllAddresses(pkRes.secretToken, 0, label.trim() || 'Imported Wallet');
      return {
        kind: 'private-key' as const,
        secret: pkRes.secretToken,
        account: derived,
        note: pkRes.derivationNote ?? 'Imported Private Key',
      };
    } catch {
      return { kind: 'private-key-error' as const, error: 'Unable to derive address from private key.' };
    }
  }, [importMode, phrase, accountCount, pkFamily, privateKeyInput, label]);

  const isDuplicateWallet = useMemo(() => {
    if (!previewResult || previewResult.kind === 'private-key-error') return false;
    return detectDuplicateWalletImport ? detectDuplicateWalletImport(previewResult.account) : false;
  }, [previewResult, detectDuplicateWalletImport]);

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (importMode === 'mnemonic') {
      if (!validateMnemonicPhrase(phrase)) {
        setError('Invalid recovery phrase. Check word spelling and order.');
        return;
      }
    } else if (!previewResult || previewResult.kind !== 'private-key') {
      setError(
        previewResult?.kind === 'private-key-error'
          ? previewResult.error
          : 'Enter a valid private key for the selected network format.'
      );
      return;
    }

    if (!previewResult || previewResult.kind === 'private-key-error') {
      setError('Unable to validate wallet credentials.');
      return;
    }
    if (isDuplicateWallet) {
      setError('This wallet is already imported on this device.');
      return;
    }
    if (hasVault && !confirmOverwrite) {
      setError('Confirm replacing your existing local wallet before importing.');
      return;
    }

    const pinCheck = validateWalletPin(pin);
    if (!pinCheck.valid) {
      setError(pinCheck.reason ?? 'Wallet PIN must be 6 to 12 numeric digits.');
      return;
    }

    setSaving(true);
    try {
      const cleanLabel = label.trim() || 'Imported Wallet';
      if (saveImportedWalletVault) {
        await saveImportedWalletVault({
          secret: previewResult.secret,
          pin,
          label: cleanLabel,
          accountCount: importMode === 'mnemonic' ? accountCount : 1,
          replaceExisting: !hasVault || confirmOverwrite,
        });
      } else if (importMode === 'mnemonic') {
        await saveNewVault(previewResult.secret, pin, cleanLabel);
      }
      setPhrase('');
      setPrivateKeyInput('');
      setPin('');
      setScreen('home');
    } catch (err) {
      setError(formatUserError(err, 'Unable to import wallet.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="auth-shell">
      <form className="auth-card auth-card-wide" onSubmit={handleImport}>
        <AuthHeader
          title="Import Existing Wallet"
          subtitle="Recovery phrases and private keys stay strictly encrypted on this device and are never sent to servers."
          onBack={() =>
            hasVault && isUnlocked
              ? goBack
                ? goBack('settings')
                : setScreen('settings')
              : setScreen('onboarding')
          }
        />

        <div style={{ display: 'flex', gap: 8, marginBottom: 14 }} role="group" aria-label="Import Method">
          <button
            type="button"
            className={`btn btn-sm ${importMode === 'mnemonic' ? 'btn-primary' : ''}`}
            aria-pressed={importMode === 'mnemonic'}
            onClick={() => {
              setImportMode('mnemonic');
              setError(null);
            }}
          >
            Recovery Phrase (BIP-39)
          </button>
          <button
            type="button"
            className={`btn btn-sm ${importMode === 'private-key' ? 'btn-primary' : ''}`}
            aria-pressed={importMode === 'private-key'}
            onClick={() => {
              setImportMode('private-key');
              setError(null);
            }}
          >
            Private Key
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <FormField label="Wallet Label" htmlFor="import-label">
            <input
              id="import-label"
              className="input"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          </FormField>

          {importMode === 'mnemonic' ? (
            <>
              <FormField label="Recovery Phrase (12 or 24 words)" htmlFor="import-phrase">
                <textarea
                  id="import-phrase"
                  className="textarea mono"
                  rows={3}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="word1 word2 word3 ..."
                  value={phrase}
                  onChange={(e) => {
                    setPhrase(e.target.value);
                    setError(null);
                  }}
                />
              </FormField>

              <FormField label="Initial Derived Accounts" htmlFor="import-account-count">
                <select
                  id="import-account-count"
                  className="select"
                  value={accountCount}
                  onChange={(e) => setAccountCount(Number(e.target.value))}
                >
                  {[1, 2, 3, 4, 5].map((n) => (
                    <option key={n} value={n}>
                      {n} {n === 1 ? 'account (standard m/.../0)' : `accounts (#1 to #${n})`}
                    </option>
                  ))}
                </select>
              </FormField>
            </>
          ) : (
            <>
              <FormField label="Network & Key Format" htmlFor="import-pk-family">
                <select
                  id="import-pk-family"
                  className="select"
                  value={pkFamily}
                  onChange={(e) => {
                    setPkFamily(e.target.value as SupportedPrivateKeyFamily);
                    setError(null);
                  }}
                >
                  <option value="evm">EVM Networks (Ethereum, BNB, Polygon, Arbitrum, Optimism, Avalanche, Sepolia · 64-hex / 0x)</option>
                  <option value="bitcoin">Bitcoin Mainnet (WIF 5/K/L or 64-hex · Native SegWit)</option>
                  <option value="bitcoin-testnet">Bitcoin Testnet (WIF c/9 or 64-hex · Native SegWit)</option>
                  <option value="solana">Solana Mainnet &amp; Devnet (Base58 or JSON byte key)</option>
                </select>
              </FormField>

              <FormField
                label="Private Key"
                htmlFor="import-private-key"
                error={previewResult?.kind === 'private-key-error' ? previewResult.error : null}
              >
                <input
                  id="import-private-key"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  className="input mono"
                  placeholder="Enter private key (never transmitted off-device)"
                  value={privateKeyInput}
                  onChange={(e) => {
                    setPrivateKeyInput(e.target.value);
                    setError(null);
                  }}
                />
              </FormField>
            </>
          )}

          {previewResult && previewResult.kind !== 'private-key-error' && (
            <div className="card-subtle" style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <strong>Derived Address Verification ({previewResult.note})</strong>
              {previewResult.account.evmAddress && (
                <div>
                  EVM: <span className="mono">{previewResult.account.evmAddress}</span>
                </div>
              )}
              {previewResult.account.bitcoinAddress && (
                <div>
                  Bitcoin Mainnet: <span className="mono">{previewResult.account.bitcoinAddress}</span>
                </div>
              )}
              {previewResult.account.bitcoinTestnetAddress && (
                <div>
                  Bitcoin Testnet: <span className="mono">{previewResult.account.bitcoinTestnetAddress}</span>
                </div>
              )}
              {previewResult.account.solanaAddress && (
                <div>
                  Solana: <span className="mono">{previewResult.account.solanaAddress}</span>
                </div>
              )}
            </div>
          )}

          {isDuplicateWallet && (
            <StatusBadge tone="warn">
              This wallet is already imported on this device.
            </StatusBadge>
          )}

          {hasVault && !isDuplicateWallet && (
            <label
              htmlFor="import-confirm-overwrite"
              className="card-subtle"
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              <input
                id="import-confirm-overwrite"
                type="checkbox"
                checked={confirmOverwrite}
                onChange={(e) => setConfirmOverwrite(e.target.checked)}
              />
              <span>
                An encrypted wallet already exists on this device. I confirm I have backed up its recovery phrase and want to replace it with this imported wallet.
              </span>
            </label>
          )}

          <PinInput
            id="import-pin"
            label="Set 6–12 Digit Device PIN"
            value={pin}
            onChange={setPin}
          />
        </div>

        {error && (
          <div style={{ marginTop: 14 }}>
            <StatusBadge tone="danger">
              <AlertTriangle size={14} /> {error}
            </StatusBadge>
          </div>
        )}

        <div style={{ marginTop: 18 }}>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={
              saving ||
              isDuplicateWallet ||
              (hasVault && !confirmOverwrite) ||
              !previewResult ||
              previewResult.kind === 'private-key-error'
            }
          >
            {saving ? 'Encrypting & Importing...' : 'Confirm & Import Wallet'}
          </button>
        </div>
      </form>
    </div>
  );
}
