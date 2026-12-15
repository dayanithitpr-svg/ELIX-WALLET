import React, { useMemo, useState } from 'react';
import {
  createVerificationChallenge,
  generateMnemonicPhrase,
  validateMnemonicPhrase,
  verifyChallengeAnswers,
} from '@wallet/core';
import { Shield, KeyRound, Download, PlusCircle, CheckCircle2, AlertTriangle } from 'lucide-react';
import { useWallet } from '../state/WalletContext';
import { apiClient } from '../services/apiClient';

export function SplashScreen() {
  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24 }}>
      <div style={{ textAlign: 'center' }}>
        <div
          style={{
            width: 72,
            height: 72,
            borderRadius: 20,
            background: 'var(--accent-soft)',
            color: 'var(--accent)',
            display: 'grid',
            placeItems: 'center',
            margin: '0 auto 16px',
          }}
        >
          <Shield size={38} />
        </div>
        <h1 style={{ margin: 0, fontSize: 28 }}>ELIX WALLET</h1>
        <p style={{ color: 'var(--text-secondary)', marginTop: 8 }}>
          Multi-Chain Crypto Wallet · One Wallet. Multiple Chains. Complete Control.
        </p>
      </div>
    </div>
  );
}

export function OnboardingScreen() {
  const { setScreen } = useWallet();
  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24 }}>
      <div className="card" style={{ maxWidth: 540, width: '100%' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14 }}>
          <Shield size={32} color="var(--accent)" />
          <div>
            <h1 style={{ margin: 0, fontSize: 24 }}>Welcome to ELIX WALLET</h1>
            <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
              Multi-Chain Crypto Wallet · One Wallet. Multiple Chains. Complete Control.
            </div>
          </div>
        </div>

        <div
          style={{
            background: 'var(--bg-elevated)',
            borderRadius: 12,
            padding: 14,
            fontSize: 13,
            color: 'var(--text-secondary)',
            lineHeight: 1.6,
            marginBottom: 20,
          }}
        >
          <div>• Private keys & BIP-39 seed phrases are generated and encrypted strictly on your device (AES-256-GCM).</div>
          <div>• Supports Ethereum, BSC, Polygon, Arbitrum, Optimism, Avalanche, Bitcoin (Native SegWit), and Solana.</div>
          <div>• Real on-chain RPCs, CoinGecko USD/INR market data, 0x/1inch/Jupiter swaps, and LI.FI bridging.</div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <button className="btn btn-primary" onClick={() => setScreen('create-wallet')}>
            <PlusCircle size={18} /> Create New Wallet
          </button>
          <button className="btn" onClick={() => setScreen('import-wallet')}>
            <Download size={18} /> Import Existing Recovery Phrase
          </button>
          <button className="btn" onClick={() => setScreen('login')}>
            <KeyRound size={18} /> Sign In / Unlock Existing Vault
          </button>
          <button className="btn" onClick={() => setScreen('register')}>
            <PlusCircle size={18} /> Register ELIX Account
          </button>
        </div>
      </div>
    </div>
  );
}

export function LoginScreen() {
  const {
    hasVault,
    isUnlocked,
    unlockWithPin,
    setScreen,
    authUser,
    authLoading,
    loginAccount,
    logoutAccount,
  } = useWallet();
  const [pin, setPin] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authMsg, setAuthMsg] = useState<string | null>(null);

  const handleUnlock = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!unlockWithPin(pin)) {
      setError('Invalid PIN. Unable to decrypt local wallet vault.');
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
      setAuthMsg(`Signed in as ${user.email}. Wallet keys remain strictly local.`);
      if (isUnlocked) {
        setScreen('home');
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed');
    }
  };

  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24 }}>
      <div className="card" style={{ maxWidth: 460, width: '100%' }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--accent)', letterSpacing: '0.05em', marginBottom: 4 }}>
          ELIX WALLET
        </div>
        <h2 style={{ marginTop: 0 }}>Unlock & Account Sign-In</h2>
        {hasVault ? (
          <form onSubmit={handleUnlock} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <label style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
              Enter Wallet PIN (decrypts local AES-256-GCM vault)
            </label>
            <input
              className="input mono"
              type="password"
              inputMode="numeric"
              placeholder="6+ digit PIN"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
            />
            {error && <div className="badge badge-danger">{error}</div>}
            <button className="btn btn-primary" type="submit">
              Unlock Wallet
            </button>
          </form>
        ) : (
          <div style={{ marginBottom: 16 }}>
            <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
              No local encrypted wallet vault found on this browser.
            </p>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button className="btn btn-primary" type="button" onClick={() => setScreen('create-wallet')}>
                Create Wallet
              </button>
              <button className="btn" type="button" onClick={() => setScreen('import-wallet')}>
                Import Wallet
              </button>
            </div>
          </div>
        )}

        <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '20px 0' }} />

        <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 10 }}>
          Account Sign-In (Preferences, Alerts & Audit History — Never Controls Private Keys)
        </div>
        {authUser ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="badge badge-ok">
              Signed in as {authUser.email} ({authUser.role})
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {isUnlocked && (
                <button className="btn btn-primary" type="button" onClick={() => setScreen('home')}>
                  Open Dashboard
                </button>
              )}
              <button className="btn" type="button" disabled={authLoading} onClick={() => logoutAccount()}>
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
            {authError && <div className="badge badge-danger">{authError}</div>}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="btn btn-primary" type="submit" disabled={authLoading || !email.trim() || !password}>
                {authLoading ? 'Signing in...' : 'Sign In'}
              </button>
              <button className="btn" type="button" onClick={() => setScreen('register')}>
                Create Account
              </button>
            </div>
          </form>
        )}
        {authMsg && <p style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 8 }}>{authMsg}</p>}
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
    if (password.length < 8 || !/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password)) {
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
      setError(err instanceof Error ? err.message : 'Registration failed');
    }
  };

  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24 }}>
      <form className="card" style={{ maxWidth: 460, width: '100%' }} onSubmit={handleRegister}>
        <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--accent)', letterSpacing: '0.05em', marginBottom: 4 }}>
          ELIX WALLET
        </div>
        <h2 style={{ marginTop: 0 }}>Create ELIX Account</h2>
        <p style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
          Optional account for saved preferences, price alerts, and audit logs. Private keys stay encrypted solely on your device.
        </p>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <input
            className="input"
            type="text"
            placeholder="Display Name (optional)"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
          />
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
            autoComplete="new-password"
            placeholder="Password (8+ chars, upper, lower, number)"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            placeholder="Confirm password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
          />
        </div>

        {error && (
          <div className="badge badge-danger" style={{ marginTop: 12 }}>
            <AlertTriangle size={14} /> {error}
          </div>
        )}
        {successMsg && (
          <div className="badge badge-ok" style={{ marginTop: 12 }}>
            <CheckCircle2 size={14} /> {successMsg}
          </div>
        )}

        <div style={{ display: 'flex', gap: 10, marginTop: 16, flexWrap: 'wrap' }}>
          <button className="btn btn-primary" type="submit" disabled={authLoading}>
            {authLoading ? 'Creating Account...' : 'Create Account'}
          </button>
          <button className="btn" type="button" onClick={() => setScreen('login')}>
            Back to Sign In
          </button>
          {!hasVault && successMsg && (
            <button className="btn" type="button" onClick={() => setScreen('create-wallet')}>
              Create Wallet
            </button>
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
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24 }}>
      <div className="card" style={{ maxWidth: 620, width: '100%' }}>
        <h2 style={{ marginTop: 0 }}>Create New Non-Custodial Wallet</h2>
        <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
          Write down your recovery phrase offline. Never share it with anyone or enter it into untrusted sites.
        </p>

        <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
          <button
            className={`btn ${wordCount === 12 ? 'btn-primary' : ''}`}
            onClick={() => regenerate(12)}
          >
            12 Words
          </button>
          <button
            className={`btn ${wordCount === 24 ? 'btn-primary' : ''}`}
            onClick={() => regenerate(24)}
          >
            24 Words
          </button>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, 1fr)',
            gap: 8,
            padding: 14,
            borderRadius: 12,
            background: 'var(--bg-primary)',
            border: '1px solid var(--border)',
          }}
        >
          {words.map((w, i) => (
            <div key={i} className="mono" style={{ fontSize: 13 }}>
              <span style={{ color: 'var(--text-muted)' }}>{i + 1}.</span> {w}
            </div>
          ))}
        </div>

        <label style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '16px 0', fontSize: 13 }}>
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(e) => setAcknowledged(e.target.checked)}
          />
          I have securely backed up my recovery phrase offline.
        </label>

        <div style={{ display: 'flex', gap: 10 }}>
          <button className="btn" onClick={() => setScreen('onboarding')}>
            Back
          </button>
          <button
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

  const challenge = useMemo(
    () => (pendingMnemonic ? createVerificationChallenge(pendingMnemonic, 3) : []),
    [pendingMnemonic]
  );

  if (!pendingMnemonic) {
    return (
      <div style={{ padding: 32 }}>
        <p>No pending recovery phrase found.</p>
        <button className="btn btn-primary" onClick={() => setScreen('create-wallet')}>
          Start Wallet Creation
        </button>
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
    if (!/^\d{6,12}$/.test(pin)) {
      setError('PIN must be 6 to 12 digits.');
      return;
    }
    if (pin !== confirmPin) {
      setError('PIN confirmation does not match.');
      return;
    }
    await saveNewVault(pendingMnemonic, pin, 'Main Wallet');
    setScreen('home');
  };

  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24 }}>
      <form className="card" style={{ maxWidth: 520, width: '100%' }} onSubmit={handleFinish}>
        <h2 style={{ marginTop: 0 }}>Verify Recovery Phrase & Set PIN</h2>
        <p style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
          Confirm the requested words from your phrase and set a device PIN to encrypt your local vault.
        </p>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 16 }}>
          {challenge.map((c) => (
            <div key={c.index}>
              <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                Word #{c.index + 1}
              </label>
              <input
                className="input mono"
                value={answers[c.index] ?? ''}
                onChange={(e) => setAnswers({ ...answers, [c.index]: e.target.value })}
                placeholder={`Enter word #${c.index + 1}`}
              />
            </div>
          ))}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 14 }}>
          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Wallet PIN (6-12 digits)</label>
            <input
              className="input mono"
              type="password"
              inputMode="numeric"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
            />
          </div>
          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Confirm PIN</label>
            <input
              className="input mono"
              type="password"
              inputMode="numeric"
              value={confirmPin}
              onChange={(e) => setConfirmPin(e.target.value)}
            />
          </div>
        </div>

        {error && (
          <div className="badge badge-danger" style={{ marginBottom: 12 }}>
            <AlertTriangle size={14} /> {error}
          </div>
        )}

        <div style={{ display: 'flex', gap: 10 }}>
          <button type="button" className="btn" onClick={() => setScreen('create-wallet')}>
            Back
          </button>
          <button type="submit" className="btn btn-primary">
            <CheckCircle2 size={16} /> Encrypt & Open Wallet
          </button>
        </div>
      </form>
    </div>
  );
}

export function ImportWalletScreen() {
  const { saveNewVault, setScreen } = useWallet();
  const [phrase, setPhrase] = useState('');
  const [pin, setPin] = useState('');
  const [label, setLabel] = useState('Imported Wallet');
  const [error, setError] = useState<string | null>(null);

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!validateMnemonicPhrase(phrase)) {
      setError('Invalid BIP-39 recovery phrase checksum or word list.');
      return;
    }
    if (!/^\d{6,12}$/.test(pin)) {
      setError('PIN must be 6 to 12 digits.');
      return;
    }
    await saveNewVault(phrase.trim().toLowerCase().replace(/\s+/g, ' '), pin, label);
    setScreen('home');
  };

  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24 }}>
      <form className="card" style={{ maxWidth: 540, width: '100%' }} onSubmit={handleImport}>
        <h2 style={{ marginTop: 0 }}>Import Existing Wallet</h2>
        <p style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
          Your 12 or 24-word recovery phrase is processed locally in your browser and never sent to any server.
        </p>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Wallet Label</label>
            <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} />
          </div>
          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>BIP-39 Recovery Phrase</label>
            <textarea
              className="textarea mono"
              rows={3}
              placeholder="word1 word2 word3 ..."
              value={phrase}
              onChange={(e) => setPhrase(e.target.value)}
            />
          </div>
          <div>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Set Device PIN (6-12 digits)</label>
            <input
              className="input mono"
              type="password"
              inputMode="numeric"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
            />
          </div>
        </div>

        {error && (
          <div className="badge badge-danger" style={{ marginTop: 12 }}>
            {error}
          </div>
        )}

        <div style={{ display: 'flex', gap: 10, marginTop: 16 }}>
          <button type="button" className="btn" onClick={() => setScreen('onboarding')}>
            Back
          </button>
          <button type="submit" className="btn btn-primary">
            Restore & Encrypt Vault
          </button>
        </div>
      </form>
    </div>
  );
}
