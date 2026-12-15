import React, { useEffect, useMemo, useState } from 'react';
import {
  Linking,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { CameraView, useCameraPermissions } from 'expo-camera';
import QRCode from 'react-native-qrcode-svg';
import {
  createVerificationChallenge,
  decryptVault,
  deriveAllAddresses,
  encryptVault,
  generateMnemonicPhrase,
  hashPin,
  signBitcoinTransaction,
  signEvmTransaction,
  signSolanaSerializedTransaction,
  validateMnemonicPhrase,
  verifyChallengeAnswers,
  verifyPin,
  type EncryptedVaultBlob,
} from '@wallet/core';
import {
  EVM_MAINNET_IDS,
  MAINNET_NETWORK_IDS,
  SUPPORTED_NETWORKS,
  TESTNET_NETWORK_IDS,
  type DerivedAccountAddresses,
  type MarketCoin,
  type NetworkId,
  type NormalizedTransaction,
  type PortfolioSummary,
  type SwapQuote,
} from '@wallet/shared';
import {
  mobileApi,
  onMobileAuthSessionChange,
  setMobileAuthSession,
  type MobileAuthSession,
  type MobileAuthUser,
} from './src/services/mobileApi';
import {
  copySensitiveWithAutoClear,
  ExpoKeychainStorage,
  generateBiometricWrappingSecret,
  isBiometricAvailable,
  readBiometricVaultSecret,
  storeBiometricVaultSecret,
} from './src/services/secureStorage';

type MobileScreen =
  | 'splash'
  | 'onboarding'
  | 'login'
  | 'register'
  | 'create-wallet'
  | 'import-wallet'
  | 'verify-phrase'
  | 'home'
  | 'portfolio'
  | 'asset-details'
  | 'market'
  | 'trading'
  | 'swap'
  | 'bridge'
  | 'buy'
  | 'sell'
  | 'send'
  | 'receive'
  | 'history'
  | 'networks'
  | 'settings'
  | 'security';

interface KeychainVaultMeta {
  encryptedVault: EncryptedVaultBlob;
  biometricEncryptedVault?: EncryptedVaultBlob;
  pinHashHex: string;
  pinSaltHex: string;
  accountCount: number;
  biometricEnabled: boolean;
}

const VAULT_KEY = 'aegis_mobile_vault_v1';
const LEGACY_BIOMETRIC_PIN_KEY = 'aegis_mobile_bio_unlock_v1';
const MOBILE_AUTH_KEY = 'elix_mobile_auth_session_v1';
const keychain = new ExpoKeychainStorage();

function getAccountAddressForNetwork(
  account: DerivedAccountAddresses,
  net: (typeof SUPPORTED_NETWORKS)[NetworkId]
): string {
  if (net.family === 'bitcoin') {
    return net.isTestnet ? account.bitcoinTestnetAddress : account.bitcoinAddress;
  }
  if (net.family === 'solana') {
    return account.solanaAddress;
  }
  return account.evmAddress;
}

function getDerivationPathForNetwork(
  account: DerivedAccountAddresses,
  net: (typeof SUPPORTED_NETWORKS)[NetworkId]
): string {
  if (net.family === 'bitcoin') {
    return net.isTestnet ? account.derivationPaths.bitcoinTestnet : account.derivationPaths.bitcoin;
  }
  if (net.family === 'solana') {
    return account.derivationPaths.solana;
  }
  return account.derivationPaths.evm;
}

export default function App() {
  const [screen, setScreen] = useState<MobileScreen>('splash');
  const [darkTheme, setDarkTheme] = useState(true);
  const [fiat, setFiat] = useState<'USD' | 'INR'>('USD');
  const [vaultMeta, setVaultMeta] = useState<KeychainVaultMeta | null>(null);
  const [mnemonic, setMnemonic] = useState<string | null>(null);
  const [pendingMnemonic, setPendingMnemonic] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<DerivedAccountAddresses[]>([]);
  const [accountIndex, setAccountIndex] = useState(0);
  const [bioAvailable, setBioAvailable] = useState(false);

  // Inputs & Data
  const [pinInput, setPinInput] = useState('');
  const [authUser, setAuthUser] = useState<MobileAuthUser | null>(null);
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authConfirmPassword, setAuthConfirmPassword] = useState('');
  const [authDisplayName, setAuthDisplayName] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [importInput, setImportInput] = useState('');
  const [verifyAnswers, setVerifyAnswers] = useState<Record<number, string>>({});
  const [statusError, setStatusError] = useState<string | null>(null);

  const [portfolio, setPortfolio] = useState<PortfolioSummary | null>(null);
  const [markets, setMarkets] = useState<MarketCoin[]>([]);
  const [selectedCoinId, setSelectedCoinId] = useState('bitcoin');
  const [coinDetail, setCoinDetail] = useState<any>(null);
  const [history, setHistory] = useState<NormalizedTransaction[]>([]);
  const [healthProviders, setHealthProviders] = useState<any[]>([]);

  // Send / Swap / Bridge / Fiat
  const [activeNet, setActiveNet] = useState<NetworkId>('ethereum');
  const [toAddr, setToAddr] = useState('');
  const [sendAmount, setSendAmount] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const [swapQuote, setSwapQuote] = useState<SwapQuote | null>(null);
  const [txNotice, setTxNotice] = useState<string | null>(null);

  const colors = darkTheme
    ? { bg: '#0B0F19', card: '#161F33', border: '#26324B', text: '#F8FAFC', muted: '#94A3B8', accent: '#3B82F6' }
    : { bg: '#F1F5F9', card: '#FFFFFF', border: '#CBD5E1', text: '#0F172A', muted: '#475569', accent: '#2563EB' };

  useEffect(() => {
    onMobileAuthSessionChange((nextSession: MobileAuthSession | null) => {
      setAuthUser(nextSession?.user ?? null);
      if (nextSession) {
        keychain.setItem(MOBILE_AUTH_KEY, JSON.stringify(nextSession)).catch(() => undefined);
      } else {
        keychain.deleteItem(MOBILE_AUTH_KEY).catch(() => undefined);
      }
    });

    (async () => {
      // Remove any legacy plaintext-PIN biometric cache entry if present
      await keychain.deleteItem(LEGACY_BIOMETRIC_PIN_KEY).catch(() => undefined);
      const [raw, bio, rawAuth] = await Promise.all([
        keychain.getItem(VAULT_KEY),
        isBiometricAvailable(),
        keychain.getItem(MOBILE_AUTH_KEY),
      ]);
      if (rawAuth) {
        try {
          const parsedAuth = JSON.parse(rawAuth) as MobileAuthSession;
          if (parsedAuth?.accessToken && parsedAuth?.refreshToken && parsedAuth?.user?.id) {
            setMobileAuthSession(parsedAuth, false);
            setAuthUser(parsedAuth.user);
            mobileApi
              .getCurrentUser()
              .then((res) => setAuthUser(res.user))
              .catch(() => {
                setMobileAuthSession(null);
              });
          }
        } catch {
          await keychain.deleteItem(MOBILE_AUTH_KEY).catch(() => undefined);
        }
      }
      setBioAvailable(bio);
      if (raw) {
        setVaultMeta(JSON.parse(raw) as KeychainVaultMeta);
        setScreen('login');
      } else {
        setScreen('onboarding');
      }
    })();
  }, []);

  const activeAccount = accounts[accountIndex] ?? accounts[0] ?? null;

  const challengeWords = useMemo(
    () => (pendingMnemonic ? createVerificationChallenge(pendingMnemonic, 3) : []),
    [pendingMnemonic]
  );

  const unlockWithDecodedMnemonic = (phrase: string, count: number) => {
    const derived: DerivedAccountAddresses[] = [];
    for (let i = 0; i < count; i++) {
      derived.push(deriveAllAddresses(phrase, i, `Account ${i + 1}`));
    }
    setAccounts(derived);
    setMnemonic(phrase);
    setScreen('home');
  };

  const provisionBiometricVault = async (
    phrase: string,
    walletLabel: string,
    accountCount: number,
    createdAt: string
  ): Promise<EncryptedVaultBlob | undefined> => {
    if (!bioAvailable) return undefined;
    const bioSecret = await generateBiometricWrappingSecret();
    const stored = await storeBiometricVaultSecret(bioSecret, 'Enable biometric unlock for ELIX WALLET');
    if (!stored) return undefined;
    return encryptVault(
      {
        version: 1,
        mnemonic: phrase,
        walletLabel,
        accountCount,
        createdAt,
      },
      bioSecret
    );
  };

  const persistVault = async (phrase: string, pin: string) => {
    const createdAt = new Date().toISOString();
    const encryptedVault = encryptVault(
      {
        version: 1,
        mnemonic: phrase,
        walletLabel: 'Mobile Vault',
        accountCount: 1,
        createdAt,
      },
      pin
    );
    const { hashHex, saltHex } = hashPin(pin);
    await keychain.deleteItem(LEGACY_BIOMETRIC_PIN_KEY).catch(() => undefined);
    const biometricEncryptedVault = await provisionBiometricVault(phrase, 'Mobile Vault', 1, createdAt);
    const meta: KeychainVaultMeta = {
      encryptedVault,
      biometricEncryptedVault,
      pinHashHex: hashHex,
      pinSaltHex: saltHex,
      accountCount: 1,
      biometricEnabled: Boolean(biometricEncryptedVault),
    };
    await keychain.setItem(VAULT_KEY, JSON.stringify(meta));
    setPinInput('');
    setPendingMnemonic(null);
    setImportInput('');
    setVaultMeta(meta);
    unlockWithDecodedMnemonic(phrase, 1);
  };

  const handlePinUnlock = async () => {
    setStatusError(null);
    if (!vaultMeta) return;
    const candidatePin = pinInput;
    setPinInput('');
    if (!verifyPin(candidatePin, vaultMeta.pinHashHex, vaultMeta.pinSaltHex)) {
      setStatusError('Invalid PIN');
      return;
    }
    try {
      const decrypted = decryptVault(vaultMeta.encryptedVault, candidatePin);
      if (bioAvailable && !vaultMeta.biometricEncryptedVault) {
        const bioBlob = await provisionBiometricVault(
          decrypted.mnemonic,
          decrypted.walletLabel || 'Mobile Vault',
          vaultMeta.accountCount || 1,
          decrypted.createdAt || new Date().toISOString()
        );
        if (bioBlob) {
          const upgraded: KeychainVaultMeta = {
            ...vaultMeta,
            biometricEncryptedVault: bioBlob,
            biometricEnabled: true,
          };
          await keychain.setItem(VAULT_KEY, JSON.stringify(upgraded));
          setVaultMeta(upgraded);
        }
      }
      unlockWithDecodedMnemonic(decrypted.mnemonic, vaultMeta.accountCount || 1);
    } catch {
      setStatusError('Unable to decrypt wallet vault with this PIN.');
    }
  };

  const handleBiometricUnlock = async () => {
    setStatusError(null);
    if (!vaultMeta) return;
    if (!vaultMeta.biometricEncryptedVault) {
      setStatusError('Biometric unlock is not linked yet. Enter your PIN once to link biometrics.');
      return;
    }
    const bioSecret = await readBiometricVaultSecret('Unlock ELIX WALLET');
    if (!bioSecret) {
      setStatusError('Biometric authentication cancelled or unavailable. Enter your PIN to unlock.');
      return;
    }
    try {
      const decrypted = decryptVault(vaultMeta.biometricEncryptedVault, bioSecret);
      unlockWithDecodedMnemonic(decrypted.mnemonic, vaultMeta.accountCount || 1);
    } catch {
      setStatusError('Biometric key could not decrypt vault. Enter your PIN to unlock.');
    }
  };

  const handleMobileAccountLogin = async () => {
    setAuthError(null);
    const email = authEmail.trim();
    if (!email || !authPassword) {
      setAuthError('Please enter both email and password.');
      return;
    }
    setAuthBusy(true);
    try {
      const session = await mobileApi.loginAccount({ email, password: authPassword });
      setAuthPassword('');
      setAuthUser(session.user);
      if (mnemonic) setScreen('home');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleMobileAccountRegister = async () => {
    setAuthError(null);
    const email = authEmail.trim();
    if (!email) {
      setAuthError('Please enter a valid email address.');
      return;
    }
    if (
      authPassword.length < 8 ||
      !/[A-Z]/.test(authPassword) ||
      !/[a-z]/.test(authPassword) ||
      !/[0-9]/.test(authPassword)
    ) {
      setAuthError('Password must be 8+ chars with uppercase, lowercase, and a number.');
      return;
    }
    if (authPassword !== authConfirmPassword) {
      setAuthError('Passwords do not match.');
      return;
    }
    setAuthBusy(true);
    try {
      const session = await mobileApi.registerAccount({
        email,
        password: authPassword,
        displayName: authDisplayName.trim() || undefined,
      });
      setAuthPassword('');
      setAuthConfirmPassword('');
      setAuthUser(session.user);
      if (mnemonic) {
        setScreen('home');
      } else if (vaultMeta) {
        setScreen('login');
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Registration failed');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleMobileAccountLogout = async () => {
    setAuthBusy(true);
    try {
      await mobileApi.logoutAccount();
    } catch {
      setMobileAuthSession(null);
    } finally {
      setAuthUser(null);
      setAuthBusy(false);
    }
  };

  const loadHomeData = async () => {
    if (!activeAccount) return;
    try {
      const p = await mobileApi.getPortfolio({
        evmAddress: activeAccount.evmAddress,
        bitcoinAddress: activeAccount.bitcoinAddress,
        solanaAddress: activeAccount.solanaAddress,
      });
      setPortfolio(p);
    } catch {
      // Honest unavailable state handled in UI
    }
  };

  useEffect(() => {
    if (screen === 'home' || screen === 'portfolio') loadHomeData();
    if (screen === 'market') {
      mobileApi.getMarkets().then((r) => setMarkets(r.data ?? [])).catch(() => undefined);
    }
    if (screen === 'asset-details') {
      mobileApi.getCoinDetail(selectedCoinId).then((r) => setCoinDetail(r.data?.coin ?? null)).catch(() => undefined);
    }
    if (screen === 'history' && activeAccount) {
      const addr = getAccountAddressForNetwork(activeAccount, SUPPORTED_NETWORKS[activeNet]);
      mobileApi.getHistory(activeNet, addr).then((r) => setHistory(r.data ?? [])).catch(() => undefined);
    }
    if (screen === 'networks' || screen === 'security') {
      mobileApi.getHealth().then((r) => setHealthProviders(r.providers)).catch(() => undefined);
    }
  }, [screen, activeAccount?.evmAddress, activeNet, selectedCoinId]);

  const handleSend = async () => {
    if (!mnemonic || !activeAccount || !toAddr || !sendAmount) return;
    setTxNotice(null);
    try {
      const net = SUPPORTED_NETWORKS[activeNet];
      if (net.family === 'evm' && net.chainId) {
        const prep = await mobileApi.prepareEvm(activeNet, {
          from: activeAccount.evmAddress,
          to: toAddr,
          amountFormatted: sendAmount,
        });
        const signed = await signEvmTransaction(mnemonic, accountIndex, {
          chainId: net.chainId,
          to: prep.unsignedTx.to,
          value: BigInt(prep.unsignedTx.value),
          data: prep.unsignedTx.data,
          nonce: Number(prep.unsignedTx.nonce),
          gas: BigInt(prep.unsignedTx.gas),
          maxFeePerGas: prep.unsignedTx.maxFeePerGas ? BigInt(prep.unsignedTx.maxFeePerGas) : undefined,
          maxPriorityFeePerGas: prep.unsignedTx.maxPriorityFeePerGas ? BigInt(prep.unsignedTx.maxPriorityFeePerGas) : undefined,
          gasPrice: prep.unsignedTx.gasPrice ? BigInt(prep.unsignedTx.gasPrice) : undefined,
        });
        const bc = await mobileApi.broadcast(activeNet, signed, activeAccount.evmAddress);
        setTxNotice(bc.status === 'ok' ? `Sent: ${bc.data?.txHash}` : `Error: ${bc.message}`);
      } else if (net.family === 'bitcoin') {
        const btcAddr = getAccountAddressForNetwork(activeAccount, net);
        const prep = await mobileApi.prepareBitcoin(activeNet, {
          fromAddress: btcAddr,
          toAddress: toAddr,
          amountSats: Math.round(Number(sendAmount) * 100_000_000),
          satPerVByte: 5,
        });
        const signed = signBitcoinTransaction(mnemonic, accountIndex, prep.unsignedTx);
        const bc = await mobileApi.broadcast(activeNet, signed.rawTxHex, btcAddr);
        setTxNotice(bc.status === 'ok' ? `Sent BTC: ${bc.data?.txHash}` : `Error: ${bc.message}`);
      } else if (net.family === 'solana') {
        const prep = await mobileApi.prepareSolana(activeNet, {
          fromAddress: activeAccount.solanaAddress,
          toAddress: toAddr,
          lamports: Math.round(Number(sendAmount) * 1_000_000_000),
        });
        const signed = signSolanaSerializedTransaction(
          mnemonic,
          accountIndex,
          prep.unsignedTx.serializedTransactionBase64
        );
        const bc = await mobileApi.broadcast(activeNet, signed, activeAccount.solanaAddress);
        setTxNotice(bc.status === 'ok' ? `Sent SOL: ${bc.data?.txHash}` : `Error: ${bc.message}`);
      }
    } catch (err) {
      setTxNotice((err as Error).message);
    }
  };

  const renderCard = (title: string, children: React.ReactNode) => (
    <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <Text style={[styles.cardTitle, { color: colors.text }]}>{title}</Text>
      {children}
    </View>
  );

  const renderButton = (label: string, onPress: () => void, primary = false) => (
    <Pressable
      onPress={onPress}
      style={[
        styles.btn,
        {
          backgroundColor: primary ? colors.accent : colors.bg,
          borderColor: primary ? colors.accent : colors.border,
        },
      ]}
    >
      <Text style={{ color: primary ? '#FFFFFF' : colors.text, fontWeight: '600' }}>{label}</Text>
    </Pressable>
  );

  const NavTabs = () => (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.navBar}>
      {(
        [
          ['home', 'Home'],
          ['portfolio', 'Portfolio'],
          ['market', 'Market'],
          ['trading', 'Trade'],
          ['swap', 'Swap'],
          ['bridge', 'Bridge'],
          ['buy', 'Buy'],
          ['sell', 'Sell'],
          ['send', 'Send'],
          ['receive', 'Receive'],
          ['history', 'History'],
          ['networks', 'Networks'],
          ['security', 'Security'],
          ['settings', 'Settings'],
        ] as Array<[MobileScreen, string]>
      ).map(([id, title]) => (
        <Pressable
          key={id}
          onPress={() => setScreen(id)}
          style={[
            styles.navPill,
            { backgroundColor: screen === id ? colors.accent : colors.card, borderColor: colors.border },
          ]}
        >
          <Text style={{ color: screen === id ? '#FFF' : colors.text, fontSize: 12, fontWeight: '600' }}>
            {title}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.bg }]}>
      <StatusBar style={darkTheme ? 'light' : 'dark'} />
      {mnemonic && <NavTabs />}
      <ScrollView contentContainerStyle={styles.container}>
        {screen === 'splash' && (
          <View style={styles.center}>
            <Text style={[styles.h1, { color: colors.text }]}>ELIX WALLET</Text>
            <Text style={{ color: colors.muted }}>One Wallet. Multiple Chains. Complete Control.</Text>
          </View>
        )}

        {screen === 'onboarding' &&
          renderCard('Welcome to ELIX WALLET', (
            <View style={styles.gap}>
              <Text style={{ color: colors.muted }}>
                Multi-Chain Crypto Wallet for Ethereum, BSC, Polygon, Arbitrum, Optimism, Avalanche, Bitcoin, and Solana.
              </Text>
              {renderButton('Create New Wallet', () => {
                setPendingMnemonic(generateMnemonicPhrase(128));
                setScreen('create-wallet');
              }, true)}
              {renderButton('Import Existing Recovery Phrase', () => setScreen('import-wallet'))}
              {renderButton('Account Sign In', () => setScreen('login'))}
              {renderButton('Register ELIX Account', () => setScreen('register'))}
            </View>
          ))}

        {screen === 'login' &&
          renderCard('Unlock & Account Sign-In', (
            <View style={styles.gap}>
              {vaultMeta ? (
                <>
                  <TextInput
                    style={[styles.input, { color: colors.text, borderColor: colors.border }]}
                    placeholder="Enter 6-12 digit PIN"
                    placeholderTextColor={colors.muted}
                    secureTextEntry
                    keyboardType="numeric"
                    value={pinInput}
                    onChangeText={setPinInput}
                  />
                  {statusError && <Text style={{ color: '#EF4444' }}>{statusError}</Text>}
                  {renderButton('Unlock with PIN', handlePinUnlock, true)}
                  {bioAvailable && renderButton('Unlock with Biometrics (Face ID / Fingerprint)', handleBiometricUnlock)}
                </>
              ) : (
                <Text style={{ color: colors.muted }}>
                  No local wallet vault yet. Create or import a wallet from Onboarding.
                </Text>
              )}

              <Text style={{ color: colors.muted, fontSize: 12, marginTop: 8 }}>
                Account Sign-In (Preferences & Audit History — Keys Stay Local)
              </Text>
              {authUser ? (
                <View style={styles.gap}>
                  <Text style={{ color: '#10B981' }}>
                    Signed in as {authUser.email} ({authUser.role})
                  </Text>
                  {renderButton(authBusy ? 'Signing out...' : 'Sign Out', handleMobileAccountLogout)}
                </View>
              ) : (
                <View style={styles.gap}>
                  <TextInput
                    style={[styles.input, { color: colors.text, borderColor: colors.border }]}
                    placeholder="Email address"
                    placeholderTextColor={colors.muted}
                    autoCapitalize="none"
                    keyboardType="email-address"
                    value={authEmail}
                    onChangeText={setAuthEmail}
                  />
                  <TextInput
                    style={[styles.input, { color: colors.text, borderColor: colors.border }]}
                    placeholder="Account password"
                    placeholderTextColor={colors.muted}
                    secureTextEntry
                    value={authPassword}
                    onChangeText={setAuthPassword}
                  />
                  {authError && <Text style={{ color: '#EF4444' }}>{authError}</Text>}
                  {renderButton(authBusy ? 'Signing in...' : 'Sign In', handleMobileAccountLogin, !vaultMeta)}
                  {renderButton('Create Account', () => {
                    setAuthError(null);
                    setScreen('register');
                  })}
                </View>
              )}
            </View>
          ))}

        {screen === 'register' &&
          renderCard('Create ELIX Account', (
            <View style={styles.gap}>
              <Text style={{ color: colors.muted, fontSize: 12 }}>
                Optional account for alerts and audit logs. Private keys stay encrypted strictly on your device.
              </Text>
              <TextInput
                style={[styles.input, { color: colors.text, borderColor: colors.border }]}
                placeholder="Display Name (optional)"
                placeholderTextColor={colors.muted}
                value={authDisplayName}
                onChangeText={setAuthDisplayName}
              />
              <TextInput
                style={[styles.input, { color: colors.text, borderColor: colors.border }]}
                placeholder="Email address"
                placeholderTextColor={colors.muted}
                autoCapitalize="none"
                keyboardType="email-address"
                value={authEmail}
                onChangeText={setAuthEmail}
              />
              <TextInput
                style={[styles.input, { color: colors.text, borderColor: colors.border }]}
                placeholder="Password (8+ chars, upper, lower, number)"
                placeholderTextColor={colors.muted}
                secureTextEntry
                value={authPassword}
                onChangeText={setAuthPassword}
              />
              <TextInput
                style={[styles.input, { color: colors.text, borderColor: colors.border }]}
                placeholder="Confirm password"
                placeholderTextColor={colors.muted}
                secureTextEntry
                value={authConfirmPassword}
                onChangeText={setAuthConfirmPassword}
              />
              {authError && <Text style={{ color: '#EF4444' }}>{authError}</Text>}
              {renderButton(authBusy ? 'Creating Account...' : 'Create Account', handleMobileAccountRegister, true)}
              {renderButton('Back to Sign In', () => {
                setAuthError(null);
                setScreen('login');
              })}
            </View>
          ))}

        {screen === 'create-wallet' &&
          renderCard('New Recovery Phrase', (
            <View style={styles.gap}>
              <Text style={{ color: colors.muted }}>
                Write these 12 words down offline. Stored exclusively in hardware Keychain/Keystore encrypted with AES-256-GCM.
              </Text>
              <Text style={[styles.mono, { color: colors.text }]}>{pendingMnemonic}</Text>
              {renderButton('Verify Recovery Phrase', () => setScreen('verify-phrase'), true)}
            </View>
          ))}

        {screen === 'verify-phrase' &&
          renderCard('Verify Phrase & Set PIN', (
            <View style={styles.gap}>
              {challengeWords.map((c) => (
                <TextInput
                  key={c.index}
                  style={[styles.input, { color: colors.text, borderColor: colors.border }]}
                  placeholder={`Word #${c.index + 1}`}
                  placeholderTextColor={colors.muted}
                  value={verifyAnswers[c.index] ?? ''}
                  onChangeText={(t) => setVerifyAnswers({ ...verifyAnswers, [c.index]: t })}
                />
              ))}
              <TextInput
                style={[styles.input, { color: colors.text, borderColor: colors.border }]}
                placeholder="Set 6-12 digit PIN"
                placeholderTextColor={colors.muted}
                secureTextEntry
                keyboardType="numeric"
                value={pinInput}
                onChangeText={setPinInput}
              />
              {statusError && <Text style={{ color: '#EF4444' }}>{statusError}</Text>}
              {renderButton('Confirm & Encrypt Wallet', () => {
                if (!pendingMnemonic || !verifyChallengeAnswers(pendingMnemonic, verifyAnswers)) {
                  setStatusError('Verification words do not match.');
                  return;
                }
                if (!/^\d{6,12}$/.test(pinInput)) {
                  setStatusError('PIN must be 6 to 12 digits.');
                  return;
                }
                persistVault(pendingMnemonic, pinInput);
              }, true)}
            </View>
          ))}

        {screen === 'import-wallet' &&
          renderCard('Import Recovery Phrase', (
            <View style={styles.gap}>
              <TextInput
                style={[styles.input, { color: colors.text, borderColor: colors.border, minHeight: 80 }]}
                placeholder="Enter 12 or 24 BIP-39 words"
                placeholderTextColor={colors.muted}
                multiline
                value={importInput}
                onChangeText={setImportInput}
              />
              <TextInput
                style={[styles.input, { color: colors.text, borderColor: colors.border }]}
                placeholder="Set 6-12 digit PIN"
                placeholderTextColor={colors.muted}
                secureTextEntry
                keyboardType="numeric"
                value={pinInput}
                onChangeText={setPinInput}
              />
              {statusError && <Text style={{ color: '#EF4444' }}>{statusError}</Text>}
              {renderButton('Restore Vault', () => {
                if (!validateMnemonicPhrase(importInput)) {
                  setStatusError('Invalid BIP-39 recovery phrase.');
                  return;
                }
                if (!/^\d{6,12}$/.test(pinInput)) {
                  setStatusError('PIN must be 6 to 12 digits.');
                  return;
                }
                persistVault(importInput.trim().toLowerCase().replace(/\s+/g, ' '), pinInput);
              }, true)}
            </View>
          ))}

        {screen === 'home' &&
          renderCard('ELIX WALLET Dashboard', (
            <View style={styles.gap}>
              <Text style={{ color: colors.muted }}>
                Total Portfolio ({fiat}) — Provider: {portfolio?.priceProvider ?? 'Connecting...'}
              </Text>
              <Text style={[styles.h1, { color: colors.text }]}>
                {portfolio?.totalValueUsd !== null && portfolio?.totalValueUsd !== undefined
                  ? fiat === 'INR'
                    ? `₹${portfolio.totalValueInr?.toFixed(2)}`
                    : `$${portfolio.totalValueUsd.toFixed(2)}`
                  : 'Data Unavailable'}
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {renderButton('Send', () => setScreen('send'), true)}
                {renderButton('Receive', () => setScreen('receive'))}
                {renderButton('Swap', () => setScreen('swap'))}
              </View>
            </View>
          ))}

        {screen === 'portfolio' &&
          renderCard('Multi-Chain Portfolio', (
            <View style={styles.gap}>
              {(portfolio?.assets ?? []).length === 0 ? (
                <Text style={{ color: colors.muted }}>No live balances returned. Check Networks tab.</Text>
              ) : (
                portfolio!.assets.map((a, idx) => (
                  <View key={idx} style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                    <Text style={{ color: colors.text }}>{a.symbol} ({a.networkId})</Text>
                    <Text style={[styles.mono, { color: colors.text }]}>{a.balance}</Text>
                  </View>
                ))
              )}
            </View>
          ))}

        {screen === 'market' &&
          renderCard('Live Crypto Market (CoinGecko)', (
            <View style={styles.gap}>
              {markets.length === 0 ? (
                <Text style={{ color: colors.muted }}>Market data unavailable or backend offline.</Text>
              ) : (
                markets.map((c) => (
                  <Pressable
                    key={c.id}
                    onPress={() => {
                      setSelectedCoinId(c.id);
                      setScreen('asset-details');
                    }}
                    style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6 }}
                  >
                    <Text style={{ color: colors.text }}>{c.symbol} · {c.name}</Text>
                    <Text style={[styles.mono, { color: colors.text }]}>
                      {c.currentPriceUsd !== null ? `$${c.currentPriceUsd.toLocaleString()}` : '—'}
                    </Text>
                  </Pressable>
                ))
              )}
            </View>
          ))}

        {screen === 'asset-details' &&
          renderCard(`Asset Details: ${selectedCoinId}`, (
            <View style={styles.gap}>
              {coinDetail ? (
                <>
                  <Text style={[styles.h1, { color: colors.text }]}>
                    {coinDetail.name} ({coinDetail.symbol})
                  </Text>
                  <Text style={{ color: colors.text }}>
                    USD: ${coinDetail.currentPriceUsd ?? 'N/A'} | INR: ₹{coinDetail.currentPriceInr ?? 'N/A'}
                  </Text>
                  <Text style={{ color: colors.muted }}>{coinDetail.description}</Text>
                </>
              ) : (
                <Text style={{ color: colors.muted }}>Coin details unavailable.</Text>
              )}
              {renderButton('Back to Market', () => setScreen('market'))}
            </View>
          ))}

        {screen === 'trading' &&
          renderCard('Trading Hub', (
            <View style={styles.gap}>
              {renderButton('DEX Swap (0x / 1inch / Jupiter)', () => setScreen('swap'), true)}
              {renderButton('Cross-Chain Bridge (LI.FI)', () => setScreen('bridge'))}
              {renderButton('Buy Crypto (Transak / MoonPay)', () => setScreen('buy'))}
              {renderButton('Sell Crypto (Fiat Off-Ramp)', () => setScreen('sell'))}
            </View>
          ))}

        {screen === 'swap' &&
          renderCard('Token Swap', (
            <View style={styles.gap}>
              <Text style={{ color: colors.muted }}>Active Network: {SUPPORTED_NETWORKS[activeNet].name}</Text>
              {renderButton('Fetch Quote (0.01 Native -> USDC)', async () => {
                if (!activeAccount) return;
                const res = await mobileApi.getSwapQuote({
                  networkId: activeNet,
                  sellToken: 'native',
                  buyToken: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
                  sellAmountBaseUnits: '10000000000000000',
                  takerAddress: activeAccount.evmAddress,
                  slippageBps: 50,
                });
                setSwapQuote(res.data);
                setTxNotice(res.message ?? `${res.provider}: ${res.status}`);
              }, true)}
              {swapQuote && <Text style={{ color: colors.text }}>Out: {swapQuote.buyAmountBaseUnits}</Text>}
              {txNotice && <Text style={{ color: colors.muted }}>{txNotice}</Text>}
            </View>
          ))}

        {screen === 'bridge' &&
          renderCard('Cross-Chain Bridge (LI.FI)', (
            <View style={styles.gap}>
              <Text style={{ color: colors.muted }}>Supported chains: {EVM_MAINNET_IDS.join(', ')}</Text>
              {renderButton('Fetch ETH -> Arbitrum Quote', async () => {
                if (!activeAccount) return;
                const res = await mobileApi.getBridgeQuote({
                  fromNetworkId: 'ethereum',
                  toNetworkId: 'arbitrum',
                  fromTokenAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
                  toTokenAddress: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
                  fromAmountBaseUnits: '10000000',
                  fromAddress: activeAccount.evmAddress,
                  toAddress: activeAccount.evmAddress,
                  slippage: 0.005,
                });
                setTxNotice(res.data ? `Tool: ${res.data.toolName}` : res.message ?? res.status);
              }, true)}
              {txNotice && <Text style={{ color: colors.muted }}>{txNotice}</Text>}
            </View>
          ))}

        {(screen === 'buy' || screen === 'sell') &&
          renderCard(screen === 'buy' ? 'Buy Crypto (Transak)' : 'Sell Crypto (Transak)', (
            <View style={styles.gap}>
              <Text style={{ color: colors.muted }}>
                KYC and payment rails are handled directly by Transak/MoonPay. INR supported via Transak subject to compliance.
              </Text>
              {renderButton('Launch Transak Session', async () => {
                if (!activeAccount) return;
                const res = await mobileApi.createFiatSession({
                  mode: screen,
                  provider: 'transak',
                  fiatCurrency: 'INR',
                  fiatAmount: screen === 'buy' ? 5000 : undefined,
                  cryptoAmount: screen === 'sell' ? 0.05 : undefined,
                  cryptoCurrency: 'ETH',
                  networkId: 'ethereum',
                  walletAddress: activeAccount.evmAddress,
                });
                if (res.widgetUrl) {
                  Linking.openURL(res.widgetUrl);
                } else {
                  setTxNotice(res.message ?? 'API Not Configured');
                }
              }, true)}
              {txNotice && <Text style={{ color: colors.muted }}>{txNotice}</Text>}
            </View>
          ))}

        {screen === 'send' &&
          renderCard(`Send (${SUPPORTED_NETWORKS[activeNet].name})`, (
            <View style={styles.gap}>
              <TextInput
                style={[styles.input, { color: colors.text, borderColor: colors.border }]}
                placeholder="Recipient Address"
                placeholderTextColor={colors.muted}
                value={toAddr}
                onChangeText={setToAddr}
              />
              {renderButton('Scan QR Code', async () => {
                if (!permission?.granted) await requestPermission();
                setScannerOpen((v) => !v);
              })}
              {scannerOpen && permission?.granted && (
                <View style={{ height: 220, overflow: 'hidden', borderRadius: 12 }}>
                  <CameraView
                    style={{ flex: 1 }}
                    barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                    onBarcodeScanned={(res) => {
                      setToAddr(res.data);
                      setScannerOpen(false);
                    }}
                  />
                </View>
              )}
              <TextInput
                style={[styles.input, { color: colors.text, borderColor: colors.border }]}
                placeholder={`Amount (${SUPPORTED_NETWORKS[activeNet].nativeSymbol})`}
                placeholderTextColor={colors.muted}
                keyboardType="decimal-pad"
                value={sendAmount}
                onChangeText={setSendAmount}
              />
              {renderButton('Sign Locally & Broadcast', handleSend, true)}
              {txNotice && <Text style={{ color: colors.muted }}>{txNotice}</Text>}
            </View>
          ))}

        {screen === 'receive' &&
          renderCard(`Receive (${SUPPORTED_NETWORKS[activeNet].name})`, (() => {
            if (!vaultMeta || (!mnemonic && !activeAccount)) {
              return (
                <View style={[styles.gap, { alignItems: 'center' }]}>
                  <Text style={{ color: colors.muted, textAlign: 'center' }}>
                    Create or import a wallet to receive crypto.
                  </Text>
                </View>
              );
            }
            if (!mnemonic || !activeAccount) {
              return (
                <View style={[styles.gap, { alignItems: 'center' }]}>
                  <Text style={{ color: colors.muted, textAlign: 'center' }}>
                    Unlock your wallet to receive crypto.
                  </Text>
                  {renderButton('Unlock Wallet', () => setScreen('login'), true)}
                </View>
              );
            }
            const net = SUPPORTED_NETWORKS[activeNet];
            const receiveAddress = getAccountAddressForNetwork(activeAccount, net);
            const receivePath = getDerivationPathForNetwork(activeAccount, net);
            return (
              <View style={[styles.gap, { alignItems: 'center' }]}>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ maxHeight: 42 }}>
                  {[...MAINNET_NETWORK_IDS, ...TESTNET_NETWORK_IDS].map((id) => (
                    <Pressable
                      key={id}
                      onPress={() => setActiveNet(id)}
                      style={[
                        styles.navPill,
                        { backgroundColor: activeNet === id ? colors.accent : colors.bg, borderColor: colors.border },
                      ]}
                    >
                      <Text style={{ color: activeNet === id ? '#FFF' : colors.text, fontSize: 12, fontWeight: '600' }}>
                        {SUPPORTED_NETWORKS[id].shortName}
                      </Text>
                    </Pressable>
                  ))}
                </ScrollView>
                <Text style={{ color: colors.muted, fontSize: 12 }}>
                  {activeAccount.label} · {net.isTestnet ? 'Testnet' : 'Mainnet'}
                </Text>
                {receiveAddress.trim() ? (
                  <>
                    <QRCode value={receiveAddress} size={180} />
                    <Text style={[styles.mono, { color: colors.text, fontSize: 12, textAlign: 'center' }]}>
                      {receiveAddress}
                    </Text>
                    <Text style={[styles.mono, { color: colors.muted, fontSize: 11 }]}>
                      Path: {receivePath}
                    </Text>
                    {renderButton('Copy Address (Auto-Clears 30s)', () => {
                      copySensitiveWithAutoClear(receiveAddress);
                    }, true)}
                  </>
                ) : (
                  <Text style={{ color: colors.muted }}>No derived address available for this network.</Text>
                )}
              </View>
            );
          })())}

        {screen === 'history' &&
          renderCard('On-Chain Transaction History', (
            <View style={styles.gap}>
              {history.length === 0 ? (
                <Text style={{ color: colors.muted }}>No transactions or indexer API not configured.</Text>
              ) : (
                history.map((tx) => (
                  <Text key={tx.hash} style={{ color: colors.text }}>
                    {tx.type.toUpperCase()} {tx.amount} {tx.symbol} — {tx.status}
                  </Text>
                ))
              )}
            </View>
          ))}

        {screen === 'networks' &&
          renderCard('Network Management (8 Mainnets)', (
            <View style={styles.gap}>
              {MAINNET_NETWORK_IDS.map((id) => {
                const rpc = healthProviders.find((p) => p.key === `rpc_${id}`);
                return (
                  <Pressable
                    key={id}
                    onPress={() => setActiveNet(id)}
                    style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6 }}
                  >
                    <Text style={{ color: activeNet === id ? colors.accent : colors.text, fontWeight: '600' }}>
                      {SUPPORTED_NETWORKS[id].name}
                    </Text>
                    <Text style={{ color: colors.muted }}>{rpc?.healthStatus ?? 'Checking...'}</Text>
                  </Pressable>
                );
              })}
            </View>
          ))}

        {screen === 'settings' &&
          renderCard('Settings & About ELIX', (
            <View style={styles.gap}>
              <Text style={{ color: colors.muted, fontSize: 12 }}>
                ELIX WALLET — Multi-Chain Crypto Wallet · One Wallet. Multiple Chains. Complete Control.
              </Text>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={{ color: colors.text }}>Dark Theme</Text>
                <Switch value={darkTheme} onValueChange={setDarkTheme} />
              </View>
              {renderButton(`Switch Fiat (${fiat})`, () => setFiat((f) => (f === 'USD' ? 'INR' : 'USD')))}
              {authUser ? (
                <>
                  <Text style={{ color: '#10B981', fontSize: 12 }}>
                    Account: {authUser.email} ({authUser.role})
                  </Text>
                  {renderButton(authBusy ? 'Signing out...' : 'Sign Out of Account', handleMobileAccountLogout)}
                </>
              ) : (
                renderButton('Account Sign In / Register', () => setScreen('login'))
              )}
              {renderButton('Lock Wallet', () => {
                setMnemonic(null);
                setAccounts([]);
                setScreen('login');
              })}
            </View>
          ))}

        {screen === 'security' &&
          renderCard('Security Center', (
            <View style={styles.gap}>
              <Text style={{ color: colors.muted }}>
                iOS Keychain / Android Keystore: Active · AES-256-GCM · Biometrics: {bioAvailable ? 'Available' : 'Unavailable'}
              </Text>
              {healthProviders.map((p) => (
                <Text key={p.key} style={{ color: colors.text, fontSize: 12 }}>
                  {p.name}: {p.healthStatus} {p.responseTimeMs !== null ? `(${p.responseTimeMs}ms)` : ''}
                </Text>
              ))}
            </View>
          ))}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  container: { padding: 16, gap: 14 },
  center: { paddingTop: 120, alignItems: 'center', gap: 10 },
  h1: { fontSize: 26, fontWeight: '700' },
  card: { borderWidth: 1, borderRadius: 16, padding: 16, gap: 12 },
  cardTitle: { fontSize: 18, fontWeight: '700' },
  gap: { gap: 10 },
  btn: { borderWidth: 1, borderRadius: 10, paddingVertical: 11, paddingHorizontal: 14, alignItems: 'center' },
  input: { borderWidth: 1, borderRadius: 10, padding: 11, fontSize: 14 },
  mono: { fontFamily: 'monospace' },
  navBar: { maxHeight: 48, paddingHorizontal: 12, paddingTop: 6 },
  navPill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7, marginRight: 6 },
});
