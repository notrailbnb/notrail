// notrail engine — pocket secret, backup file, HD derivation.
//
// One pocket = one 32-byte secret, generated in the browser. Nothing secret ever leaves the browser.
// The secret is used as BIP-39 entropy (24 English words), so every key below can be restored in any
// standard EVM wallet (MetaMask, Rabby, …) from the 24 words, without notrail.
//
// Derivation (documented, deterministic, versioned "notrail/v1"):
//   notrail/v1/signer  m/44'/60'/0'/0/0   NEAR Intents signer. Its lowercase EVM address IS the pocket's
//                                         Intents account id (implicit EVM account, standard "erc191").
//                                         It never appears on BNB Chain. Importing the 24 words into an EVM
//                                         wallet and opening near.com shows the same confidential balance.
//   notrail/v1/bag/n   m/44'/60'/1'/0/n   one-time BNB Chain address #n ("bag"). Used for one buy/sell
//                                         round, then emptied back into the pocket. n = 0, 1, 2, …
// NOT derived here: the transparent ZEC receive address. NoirWallet owns all Zcash keys.

import { ethers } from './deps.mjs';

export const APP = 'notrail';
export const BACKUP_VERSION = 1;
export const PATHS = Object.freeze({
  signer: "m/44'/60'/0'/0/0",
  bag: (n) => `m/44'/60'/1'/0/${n}`,
  labels: { signer: 'notrail/v1/signer', bag: 'notrail/v1/bag/{n}' },
});

const HEX32 = /^0x[0-9a-f]{64}$/;

function randomBytes32() {
  const b = new Uint8Array(32);
  globalThis.crypto.getRandomValues(b);
  return b;
}

/** New pocket secret: 0x-prefixed 64 hex chars (32 random bytes from WebCrypto). */
export function newSecret() {
  return ethers.hexlify(randomBytes32());
}

export function normalizeSecret(secret) {
  const s = String(secret || '').trim().toLowerCase();
  const h = s.startsWith('0x') ? s : '0x' + s;
  if (!HEX32.test(h)) throw new Error('Pocket secret must be 32 bytes of hex');
  if (/^0x0{64}$/.test(h)) throw new Error('Pocket secret must not be all zeros');
  return h;
}

/** 24 BIP-39 words for a secret (the secret is the entropy). */
export function mnemonicOf(secret) {
  // ethers accepts any 32-byte entropy; the zero-secret refusal is only for new pockets
  return ethers.Mnemonic.fromEntropy(String(secret).toLowerCase()).phrase;
}

export function secretFromMnemonic(phrase) {
  const words = String(phrase || '').trim().toLowerCase().split(/\s+/).join(' ');
  const m = ethers.Mnemonic.fromPhrase(words);
  const entropy = m.entropy.toLowerCase();
  if (!HEX32.test(entropy)) throw new Error('Need the 24-word backup (32 bytes of entropy)');
  return entropy;
}

function root(secret, { allowZero = false } = {}) {
  const s = allowZero ? String(secret).toLowerCase() : normalizeSecret(secret);
  const m = ethers.Mnemonic.fromEntropy(s);
  return ethers.HDNodeWallet.fromMnemonic(m, 'm');
}

/** Intents signer wallet (ethers HDNodeWallet). */
export function signerWallet(secret, opts) {
  return root(secret, opts).derivePath(PATHS.signer.slice(2));
}

/** Intents account id = lowercase signer address. */
export function intentsAccountId(secret, opts) {
  return signerWallet(secret, opts).address.toLowerCase();
}

/** Bag #n wallet (ethers HDNodeWallet) for BNB Chain. */
export function bagWallet(secret, n, opts) {
  if (!Number.isInteger(n) || n < 0 || n > 2 ** 31 - 1) throw new Error('Bag index must be a non-negative integer');
  return root(secret, opts).derivePath(PATHS.bag(n).slice(2));
}

export function bagAddress(secret, n, opts) {
  return bagWallet(secret, n, opts).address;
}

/** Everything public about a pocket (safe to show / keep in memory). */
export function pocketPublic(secret) {
  return { app: APP, account: intentsAccountId(secret), signerPath: PATHS.signer, bagPath: "m/44'/60'/1'/0/{n}" };
}

// ---------- backup file ----------

/** Backup JSON object. `secret` is the only thing needed; `mnemonic` is the same secret as 24 words. */
export function makeBackup(secret, now = new Date()) {
  const s = normalizeSecret(secret);
  return {
    v: BACKUP_VERSION,
    app: APP,
    created: now.toISOString(),
    secret: s,
    mnemonic: mnemonicOf(s),
    account: intentsAccountId(s),
    derivation: { signer: PATHS.signer, bag: "m/44'/60'/1'/0/{n}", labels: PATHS.labels },
    note: 'This file IS your money. Anyone with it can spend the pocket. notrail cannot recover it.',
  };
}

export function backupFileName(backup) {
  const day = String(backup.created || new Date().toISOString()).slice(0, 10);
  return `notrail-key-${backup.account.slice(2, 8)}-${day}.json`;
}

export function backupToText(backup) {
  return JSON.stringify(backup, null, 2) + '\n';
}

/** Parse and verify a backup file's text (or object). Returns the normalized secret. */
export function parseBackup(input) {
  let o = input;
  if (typeof input === 'string') {
    try { o = JSON.parse(input); } catch { throw new Error('Backup file is not valid JSON'); }
  }
  if (!o || typeof o !== 'object') throw new Error('Backup file is empty');
  if (o.app !== APP && o.app !== 'zhh') throw new Error('This is not a notrail backup file');
  if (o.v !== BACKUP_VERSION) throw new Error(`Unsupported backup version ${o.v}`);
  const s = normalizeSecret(o.secret);
  if (o.mnemonic && mnemonicOf(s) !== String(o.mnemonic).trim().toLowerCase().split(/\s+/).join(' ')) {
    throw new Error('Backup file is damaged: words and secret disagree');
  }
  if (o.account && o.account.toLowerCase() !== intentsAccountId(s)) {
    throw new Error('Backup file is damaged: account does not match the secret');
  }
  return s;
}

/** Browser helper: trigger the download of the backup file. Returns the file name. */
export function downloadBackup(backup, doc = globalThis.document) {
  if (!doc) throw new Error('downloadBackup needs a browser document');
  const name = backupFileName(backup);
  const blob = new Blob([backupToText(backup)], { type: 'application/json' });
  const a = doc.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  doc.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  return name;
}
