import { describe, expect, it } from 'vitest';
import QRCode from 'qrcode';
import {
  decryptVault,
  deriveAllAddresses,
  encryptVault,
  generateMnemonicPhrase,
} from '@wallet/core';
import { resolveReceiveTarget } from '../src/screens/TransferAdminScreens';

describe('Receive QR lifecycle and network/account address resolution', () => {
  const testMnemonic =
    'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

  it('shows empty state with no address when user has no wallet', () => {
    const target = resolveReceiveTarget({
      hasVault: false,
      isUnlocked: false,
      activeAccount: null,
      networkId: 'ethereum',
    });

    expect(target.status).toBe('empty');
    expect(target.address).toBe('');
    expect(target.message).toBe('Create or import a wallet to receive crypto.');
  });

  it('does not expose addresses when vault is locked', () => {
    const derived = deriveAllAddresses(testMnemonic, 0, 'Account 1');
    const target = resolveReceiveTarget({
      hasVault: true,
      isUnlocked: false,
      activeAccount: derived,
      networkId: 'ethereum',
    });

    expect(target.status).toBe('locked');
    expect(target.address).toBe('');
    expect(target.message).toBe('Unlock your wallet to receive crypto.');
  });

  it('derives address and generates dynamic QR code after wallet creation', async () => {
    const createdMnemonic = generateMnemonicPhrase(128);
    const derived = deriveAllAddresses(createdMnemonic, 0, 'Account 1');

    const evmTarget = resolveReceiveTarget({
      hasVault: true,
      isUnlocked: true,
      activeAccount: derived,
      networkId: 'ethereum',
    });

    expect(evmTarget.status).toBe('ready');
    expect(evmTarget.address).toBe(derived.evmAddress);
    expect(evmTarget.address.startsWith('0x')).toBe(true);
    expect(evmTarget.derivationPath).toBe("m/44'/60'/0'/0/0");

    const qrDataUrl = await QRCode.toDataURL(evmTarget.address, { width: 200, margin: 2 });
    expect(qrDataUrl.startsWith('data:image/png;base64,')).toBe(true);
  });

  it('restores identical derived addresses after encrypt/decrypt vault reload', () => {
    const encrypted = encryptVault(
      {
        version: 1,
        mnemonic: testMnemonic,
        walletLabel: 'Imported Wallet',
        accountCount: 2,
        createdAt: new Date().toISOString(),
      },
      '123456'
    );
    const restored = decryptVault(encrypted, '123456');

    const importedAcc0 = deriveAllAddresses(testMnemonic, 0, 'Account 1');
    const restoredAcc0 = deriveAllAddresses(restored.mnemonic, 0, 'Account 1');
    expect(restoredAcc0.evmAddress).toBe(importedAcc0.evmAddress);
    expect(restoredAcc0.bitcoinAddress).toBe(importedAcc0.bitcoinAddress);
    expect(restoredAcc0.bitcoinTestnetAddress).toBe(importedAcc0.bitcoinTestnetAddress);
    expect(restoredAcc0.solanaAddress).toBe(importedAcc0.solanaAddress);
  });

  it('switches accounts and networks cleanly and isolates Bitcoin testnet from mainnet', () => {
    const acc0 = deriveAllAddresses(testMnemonic, 0, 'Account 1');
    const acc1 = deriveAllAddresses(testMnemonic, 1, 'Account 2');

    expect(acc1.evmAddress).not.toBe(acc0.evmAddress);
    expect(acc1.bitcoinAddress).not.toBe(acc0.bitcoinAddress);
    expect(acc1.solanaAddress).not.toBe(acc0.solanaAddress);

    const btcMainnet = resolveReceiveTarget({
      hasVault: true,
      isUnlocked: true,
      activeAccount: acc0,
      networkId: 'bitcoin',
    });
    expect(btcMainnet.status).toBe('ready');
    expect(btcMainnet.address).toBe(acc0.bitcoinAddress);
    expect(btcMainnet.address.startsWith('bc1')).toBe(true);
    expect(btcMainnet.derivationPath).toBe("m/84'/0'/0'/0/0");

    const btcTestnet = resolveReceiveTarget({
      hasVault: true,
      isUnlocked: true,
      activeAccount: acc0,
      networkId: 'bitcoin-testnet',
    });
    expect(btcTestnet.status).toBe('ready');
    expect(btcTestnet.address).toBe(acc0.bitcoinTestnetAddress);
    expect(btcTestnet.address.startsWith('tb1')).toBe(true);
    expect(btcTestnet.address).not.toBe(acc0.bitcoinAddress);
    expect(btcTestnet.derivationPath).toBe("m/84'/1'/0'/0/0");

    const solAcc1 = resolveReceiveTarget({
      hasVault: true,
      isUnlocked: true,
      activeAccount: acc1,
      networkId: 'solana',
    });
    expect(solAcc1.status).toBe('ready');
    expect(solAcc1.address).toBe(acc1.solanaAddress);
    expect(solAcc1.derivationPath).toBe("m/44'/501'/1'/0'");
  });
});
