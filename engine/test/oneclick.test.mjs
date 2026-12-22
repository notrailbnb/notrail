import { LIVE } from './_env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const O = await import('../oneclick.mjs');
const K = await import('../keys.mjs');
const { ethers } = await import('../deps.mjs');

const SECRET = '0x' + Array.from({ length: 32 }, (_, i) => (i + 1).toString(16).padStart(2, '0')).join('');
const T_ADDR = 't1PJrh7EuJb4dT9waeH7at22Sb9RJLuVPUB'; // valid checksum, no known key — dry quotes only

test('base58 matches ethers', () => {
  for (const hex of ['0x00', '0x0001ff', '0x' + 'ab'.repeat(65)]) {
    const b = ethers.getBytes(hex);
    assert.equal(O.base58(b), ethers.encodeBase58(b).padStart(O.base58(b).length, '1'));
  }
});

test('erc191 signature: v normalized to 0/1, recovers to the pocket signer', async () => {
  const w = K.signerWallet(SECRET);
  const payload = JSON.stringify({ signer_id: w.address.toLowerCase(), verifying_contract: 'intents.near', deadline: '2026-12-22T00:00:00.000Z', nonce: 'x', intents: [] });
  const sig = await O.signErc191(w, payload);
  assert.match(sig, /^secp256k1:[1-9A-HJ-NP-Za-km-z]+$/);
  const raw = ethers.decodeBase58(sig.slice(10));
  const bytes = ethers.getBytes(ethers.toBeHex(raw, 65));
  assert.ok(bytes[64] === 0 || bytes[64] === 1);
  const recovered = ethers.verifyMessage(payload, ethers.Signature.from({ r: ethers.hexlify(bytes.slice(0, 32)), s: ethers.hexlify(bytes.slice(32, 64)), v: bytes[64] + 27 }));
  assert.equal(recovered, w.address);
});

test('versioned nonce layout (magic, version, salt, deadline, start time)', () => {
  const dl = new Date('2026-12-22T10:02:00Z'), now = new Date('2026-12-22T10:00:00Z');
  const b = Uint8Array.from(atob(O.versionedNonce('252812b3', dl, now)), (c) => c.charCodeAt(0));
  assert.equal(b.length, 32);
  assert.deepEqual([...b.slice(0, 9)], [0x56, 0x28, 0xf6, 0xc6, 0, 0x25, 0x28, 0x12, 0xb3]);
  const dv = new DataView(b.buffer);
  assert.equal(dv.getBigUint64(9, true), BigInt(dl.getTime()) * 1000000n);
  assert.equal(dv.getBigUint64(17, true), BigInt(now.getTime()) * 1000000n);
});

test('quote builders put each leg on the right rails', () => {
  const acct = K.intentsAccountId(SECRET), bag = K.bagAddress(SECRET, 0);
  const a = O.qDepositToPocket({ originAsset: O.ASSET.ZEC, amount: 200000n, refundTo: T_ADDR, account: acct, appFeeBps: 30 });
  assert.deepEqual([a.depositType, a.recipientType, a.refundType, a.recipient], ['ORIGIN_CHAIN', 'CONFIDENTIAL_INTENTS', 'ORIGIN_CHAIN', acct]);
  assert.deepEqual(a.appFees, [{ recipient: O.TREASURY, fee: 30 }]);
  const b = O.qFundBag({ account: acct, bag, bnbOut: 10n ** 16n });
  assert.deepEqual([b.swapType, b.depositType, b.recipientType, b.refundType, b.recipient], ['EXACT_OUTPUT', 'CONFIDENTIAL_INTENTS', 'DESTINATION_CHAIN', 'CONFIDENTIAL_INTENTS', bag]);
  const c = O.qBagToPocket({ account: acct, bag, amount: 1n });
  assert.deepEqual([c.depositType, c.recipientType, c.refundTo], ['ORIGIN_CHAIN', 'CONFIDENTIAL_INTENTS', bag]);
  const d = O.qCashOut({ account: acct, amount: 1n, recipient: T_ADDR });
  assert.deepEqual([d.depositType, d.recipientType, d.destinationAsset], ['CONFIDENTIAL_INTENTS', 'DESTINATION_CHAIN', O.ASSET.ZEC]);
  assert.throws(() => O.qCashOut({ account: acct, amount: 1n, recipient: 'zs1shielded' }), /transparent/);
  const e = O.qDirectBasic({ originAsset: O.ASSET.ZEC, amount: 1n, refundTo: T_ADDR, destinationAsset: O.ASSET.BNB, recipient: bag });
  assert.equal(e.confidentiality, 'basic');
  assert.equal(e.referral, 'notrail');
});

test('signGeneratedIntent refuses a payload for another signer, signs the exact string', async () => {
  const w = K.signerWallet(SECRET);
  const payload = JSON.stringify({ verifying_contract: 'intents.near', signer_id: w.address.toLowerCase(), deadline: 'x', nonce: 'y', intents: [{ intent: 'transfer', receiver_id: 'dep', tokens: { [O.ASSET.BNB]: '1' } }] });
  const s = await O.signGeneratedIntent(w, { standard: 'erc191', payload });
  assert.equal(s.payload, payload);
  const other = JSON.stringify({ ...JSON.parse(payload), signer_id: '0x' + '2'.repeat(40) });
  await assert.rejects(O.signGeneratedIntent(w, { standard: 'erc191', payload: other }), /different signer/);
  assert.equal(O.describeIntent({ payload })[0].kind, 'transfer');
});

test('401 on confidential quote maps to NEEDS_PARTNER_KEY', async () => {
  const fake = async () => new Response(JSON.stringify({ message: 'User authentication is required for confidential intent quotes', statusCode: 401 }), { status: 401 });
  const c = O.createOneClick({ base: 'https://x.test', fetchImpl: fake });
  await assert.rejects(c.quote({}), (e) => e.code === 'NEEDS_PARTNER_KEY' && e.status === 401);
});

// ---------- live, read-only (no funds move; dry quotes; a throwaway in-memory key for the session test) ----------

const live = { skip: !LIVE && 'set LIVE=1' };
const client = O.createOneClick({ base: O.UPSTREAM, apiKey: process.env.ONECLICK_API_KEY });

test('LIVE tokens list has ZEC and BSC BNB', live, async () => {
  const t = await client.tokens();
  const zec = t.find((x) => x.assetId === O.ASSET.ZEC), bnb = t.find((x) => x.assetId === O.ASSET.BNB);
  assert.equal(zec.decimals, 8); assert.equal(bnb.decimals, 18); assert.equal(bnb.blockchain, 'bsc');
});

test('LIVE public dry quote ZEC → BNB (keyless today)', live, async () => {
  const q = O.qDirectBasic({ dry: true, originAsset: O.ASSET.ZEC, amount: 1000000n, refundTo: T_ADDR, destinationAsset: O.ASSET.BNB, recipient: K.bagAddress(SECRET, 0), confidentiality: null });
  const r = await client.quote(q);
  assert.ok(BigInt(r.quote.amountOut) > 0n);
  console.log('public 0.01 ZEC → BNB', r.quote.amountOutFormatted, 'BNB, est', r.quote.timeEstimate, 's');
});

test('LIVE confidential dry quote: needs partner key (or succeeds with one)', live, async () => {
  const q = O.qDepositToPocket({ dry: true, originAsset: O.ASSET.ZEC, amount: 1000000n, refundTo: T_ADDR, account: K.intentsAccountId(SECRET) });
  if (!process.env.ONECLICK_API_KEY) {
    await assert.rejects(client.quote(q), (e) => e.code === 'NEEDS_PARTNER_KEY');
  } else {
    const r = await client.quote(q);
    console.log('confidential deposit quote', r.quote.amountOutFormatted, 'BNB into pocket');
    const f = await client.quote(O.qFundBag({ dry: true, account: K.intentsAccountId(SECRET), bag: K.bagAddress(SECRET, 0), bnbOut: 10n ** 16n }));
    console.log('fund-bag quote needs', f.quote.amountInFormatted, 'BNB from pocket for 0.01 BNB on the bag');
  }
});

test('LIVE User-Session with a browser-style erc191 key, balances readable (keyless)', live, async () => {
  const w = ethers.Wallet.createRandom(); // throwaway, never stored
  const sess = await O.openSession(client, w);
  assert.ok(sess.accessToken && sess.expiresIn > 0);
  const bal = await O.pocketBalances(client, sess);
  assert.deepEqual(bal, {});
});
