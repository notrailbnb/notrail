import './_env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const K = await import('../keys.mjs');
const { ethers } = await import('../deps.mjs');

// Public BIP-39/BIP-44 vector: entropy 0x00…00 (32 bytes) = "abandon ×23 art", m/44'/60'/0'/0/0.
const ZERO = '0x' + '00'.repeat(32);
const ZERO_SIGNER = '0xf278cf59f82edcf871d630f28ecc8056f25c1cdb';

// notrail's own vectors (secret 0x01…20). Recompute with any BIP-39 tool: words = mnemonicOf(secret).
const V = '0x' + Array.from({ length: 32 }, (_, i) => (i + 1).toString(16).padStart(2, '0')).join('');

test('signer path matches the public BIP-44 vector (MetaMask-compatible)', () => {
  assert.equal(K.mnemonicOf(ZERO).split(' ').at(-1), 'art');
  assert.equal(K.intentsAccountId(ZERO, { allowZero: true }), ZERO_SIGNER);
});

test('derivation is deterministic, bags differ from signer and each other', () => {
  const a = K.intentsAccountId(V), b = K.intentsAccountId(V);
  assert.equal(a, b);
  assert.match(a, /^0x[0-9a-f]{40}$/);
  const bags = [0, 1, 2].map((n) => K.bagAddress(V, n).toLowerCase());
  assert.equal(new Set([a, ...bags]).size, 4);
  // independent re-derivation from the 24 words with stock ethers
  const w = ethers.HDNodeWallet.fromPhrase(K.mnemonicOf(V), undefined, "m/44'/60'/1'/0/2");
  assert.equal(w.address.toLowerCase(), bags[2]);
  const s = ethers.HDNodeWallet.fromPhrase(K.mnemonicOf(V), undefined, "m/44'/60'/0'/0/0");
  assert.equal(s.address.toLowerCase(), a);
  console.log('vector secret 0x0102…20 → signer', a, 'bag0', bags[0]);
});

test('new secrets are random 32 bytes', () => {
  const a = K.newSecret(), b = K.newSecret();
  assert.match(a, /^0x[0-9a-f]{64}$/);
  assert.notEqual(a, b);
});

test('backup file round trip, name, and tamper detection', () => {
  const bk = K.makeBackup(V, new Date('2026-12-22T10:00:00Z'));
  assert.equal(bk.v, 1);
  assert.equal(bk.app, 'notrail');
  assert.equal(bk.created, '2026-12-22T10:00:00.000Z');
  assert.equal(K.backupFileName(bk), `notrail-key-${bk.account.slice(2, 8)}-2026-12-22.json`);
  const text = K.backupToText(bk);
  assert.equal(K.parseBackup(text), V);
  assert.equal(K.secretFromMnemonic(bk.mnemonic), V);
  const bad = JSON.parse(text); bad.account = '0x' + '1'.repeat(40);
  assert.throws(() => K.parseBackup(bad), /account does not match/);
  const bad2 = JSON.parse(text); bad2.mnemonic = K.mnemonicOf(K.newSecret());
  assert.throws(() => K.parseBackup(bad2), /words and secret disagree/);
  assert.throws(() => K.parseBackup('{"app":"other","v":1}'), /not a notrail backup/);
  assert.throws(() => K.parseBackup('not json'), /not valid JSON/);
});

test('refuses weak or malformed secrets', () => {
  assert.throws(() => K.normalizeSecret(ZERO), /all zeros/);
  assert.throws(() => K.normalizeSecret('0x1234'), /32 bytes/);
  assert.throws(() => K.bagAddress(V, -1), /non-negative/);
});
