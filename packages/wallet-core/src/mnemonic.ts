import { generateMnemonic, validateMnemonic, mnemonicToSeedSync } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';

export type MnemonicStrength = 128 | 256; // 12 words or 24 words

/**
 * Generates a cryptographically secure BIP-39 English recovery phrase.
 * Defaults to 128 bits (12 words); supports 256 bits (24 words).
 */
export function generateMnemonicPhrase(strength: MnemonicStrength = 128): string {
  return generateMnemonic(wordlist, strength);
}

/**
 * Normalizes whitespace and casing, then validates checksum against the BIP-39 English wordlist.
 */
export function normalizeMnemonic(mnemonic: string): string {
  return mnemonic.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function validateMnemonicPhrase(mnemonic: string): boolean {
  const normalized = normalizeMnemonic(mnemonic);
  return validateMnemonic(normalized, wordlist);
}

/**
 * Derives the 64-byte BIP-39 master seed synchronously from a validated mnemonic.
 */
export function mnemonicToSeedBytes(mnemonic: string, passphrase = ''): Uint8Array {
  const normalized = normalizeMnemonic(mnemonic);
  if (!validateMnemonic(normalized, wordlist)) {
    throw new Error('Invalid BIP-39 recovery phrase');
  }
  return mnemonicToSeedSync(normalized, passphrase);
}

export interface MnemonicChallengeWord {
  index: number; // 0-based word index
  word: string;
}

/**
 * Selects distinct random word indices for recovery phrase backup verification.
 */
export function createVerificationChallenge(
  mnemonic: string,
  wordCountToVerify = 3
): MnemonicChallengeWord[] {
  const words = normalizeMnemonic(mnemonic).split(' ');
  if (words.length < 12) {
    throw new Error('Recovery phrase must contain at least 12 words');
  }

  const chosen = new Set<number>();
  const bytes = new Uint8Array(wordCountToVerify * 4);
  crypto.getRandomValues(bytes);

  let cursor = 0;
  while (chosen.size < Math.min(wordCountToVerify, words.length)) {
    const rand = bytes[cursor % bytes.length] ?? 0;
    cursor += 1;
    const idx = rand % words.length;
    chosen.add(idx);
    if (cursor > 100) {
      // Fallback deterministic scan if RNG repeats
      for (let i = 0; i < words.length && chosen.size < wordCountToVerify; i++) {
        chosen.add(i);
      }
    }
  }

  return Array.from(chosen)
    .sort((a, b) => a - b)
    .map((index) => ({
      index,
      word: words[index] ?? '',
    }));
}

export function verifyChallengeAnswers(
  mnemonic: string,
  answers: Record<number, string>
): boolean {
  const words = normalizeMnemonic(mnemonic).split(' ');
  const entries = Object.entries(answers);
  if (entries.length === 0) return false;

  return entries.every(([idxStr, guess]) => {
    const idx = Number(idxStr);
    if (!Number.isInteger(idx) || idx < 0 || idx >= words.length) {
      return false;
    }
    return words[idx] === guess.trim().toLowerCase();
  });
}
