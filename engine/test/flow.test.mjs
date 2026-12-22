import { LIVE } from './_env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const F = await import('../flow.mjs');
const K = await import('../keys.mjs');
const O = await import('../oneclick.mjs');
const B = await import('../bsc.mjs');
const { ethers } = await import('../deps.mjs');

const T_ADDR = 't1PJrh7EuJb4dT9waeH7at22Sb9RJLuVPUB';

function mockOneClick() {
  const calls = [];
  return {
    calls,
    async quote(q) { calls.push(['quote', q]); return { signature: 'ed25519:x', quote: { depositAddress: q.depositType === 'CONFIDENTIAL_INTENTS' ? 'dep-intents-1' : 't1YFxL7MtNUgP6Xbs1yX2MMF49SdN8Knte7', amountIn: String(q.amount), amountInUsd: '10', amountOut: '1', timeEstimate: 60 } }; },
    async generateIntent(a) { calls.push(['generate', a]); return { intent: { standard: 'erc191', payload: JSON.stringify({ verifying_contract: 'intents.far', signer_id: a.signerId, deadline: 'd', nonce: 'n', intents: [{ intent: 'transfer', receiver_id: a.depositAddress, tokens: { [O.ASSET.BNB]: '1' } }] }) }, correlationId: 'c' }; },
    async submitIntent(s) { calls.push(['submit', s]); return { intentHash: 'H' }; },
    async status() { return { status: 'SUCCESS', swapDetails: { intentHashes: ['H'], nearTxHashes: [], originChainTxHashes: [], destinationChainTxHashes: [] } }; },
    async submitDeposit() {},
  };
}

test('privacy plan: noise stays inside ±bps, delay inside range', () => {
  for (const r of [0, 0.5, 0.999999]) {
    const p = F.privacyPlan({ amount: 10000n, noiseBps: 500, delayMin: 1000, delayMax: 3000, random: () => r });
    assert.ok(p.amount >= 9500n && p.amount <= 10500n, String(p.amount));
    assert.ok(p.delayMs >= 1000 && p.delayMs <= 3000);
  }
  assert.equal(F.privacyPlan({ amount: 7n }).amount, 7n);
});

test('pairability warning', () => {
  const now = Date.now();
  assert.equal(F.looksPairable({ depositAmountUsd: '100', buyAmountUsd: '97', depositAt: now - 60e3, now }), true);
  assert.equal(F.looksPairable({ depositAmountUsd: '100', buyAmountUsd: '60', depositAt: now - 60e3, now }), false);
  assert.equal(F.looksPairable({ depositAmountUsd: '100', buyAmountUsd: '99', depositAt: now - 2 * 3600e3, now }), false);
});

test('nothing works until the backup file is verified', async () => {
  const f = new F.NotrailFlow({ oneclick: mockOneClick() });
  const bk = f.makePocket();
  assert.equal(f.state.phase, 'backup');
  await assert.rejects(f.quoteDeposit({ kind: 'noir', zats: 200000n, refundTo: T_ADDR }), /Not now/);
  const other = K.makeBackup(K.newSecret());
  assert.throws(() => f.confirmBackup(K.backupToText(other)), /another pocket/);
  f.confirmBackup(K.backupToText(bk));
  assert.equal(f.state.phase, 'ready');
  assert.equal(f.state.pocket.account, bk.account);
});

test('confidential: deposit quote → Noir payment (dry) → tracked; cash-out signs as the pocket (dry)', async () => {
  const oc = mockOneClick();
  const f = new F.NotrailFlow({ oneclick: oc, appFeeBps: 20 });
  const bk = f.makePocket(); f.confirmBackup(K.backupToText(bk));
  await f.quoteDeposit({ kind: 'noir', zats: 200000n, refundTo: T_ADDR });
  const q = oc.calls[0][1];
  assert.equal(q.recipientType, 'CONFIDENTIAL_INTENTS'); assert.equal(q.recipient, bk.account);
  assert.deepEqual(q.appFees, [{ recipient: O.TREASURY, fee: 20 }]);
  const pay = await f.payDepositWithNoir();
  assert.equal(pay.dryRun, true); assert.equal(pay.amountZats, '200000');
  await f.trackDeposit({ everyMs: 1 });
  assert.equal(f.state.phase, 'ready');
  const co = await f.cashOut({ amount: 10n ** 15n, to: { asset: O.ASSET.ZEC, address: T_ADDR } });
  assert.equal(co.dryRun, true);
  const sig = ethers.getBytes(ethers.toBeHex(ethers.decodeBase58(co.signed.signature.slice(10)), 65));
  const who = ethers.verifyMessage(co.signed.payload, ethers.Signature.from({ r: ethers.hexlify(sig.slice(0, 32)), s: ethers.hexlify(sig.slice(32, 64)), v: sig[64] + 27 }));
  assert.equal(who.toLowerCase(), bk.account);
});

test('basic mode refuses pocket-only actions and quotes ZEC straight to bag #0', async () => {
  const oc = mockOneClick();
  const f = new F.NotrailFlow({ oneclick: oc, mode: 'basic' });
  const bk = f.makePocket(); f.confirmBackup(K.backupToText(bk));
  await assert.rejects(f.quoteDeposit({ kind: 'noir', zats: 1n, refundTo: T_ADDR }), /straight to a bag/);
  await f.quoteDirectBuy({ zats: 500000n, refundTo: T_ADDR });
  const q = oc.calls[0][1];
  assert.equal(q.confidentiality, 'basic');
  assert.equal(q.recipient, f.state.bag.address);
  assert.ok(f.state.bag.warn.includes(F.WARNINGS.basic));
  assert.equal(f.state.nextBag, 1);
});

test('LIVE confidential prepareBuy + fundBag (dry) against real BSC state, mocked 1Click', { skip: !LIVE && 'set LIVE=1', timeout: 120000 }, async () => {
  const oc = mockOneClick();
  const f = new F.NotrailFlow({ oneclick: oc, rpc: B.createRpc() });
  const bk = f.makePocket(); f.confirmBackup(K.backupToText(bk));
  await f.prepareBuy({ token: '0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82', bnbIn: 10n ** 16n, privacy: { noiseBps: 300 } });
  const bag = f.state.bag;
  assert.equal(bag.coin.venue, 'pancake');
  assert.ok(bag.sim && bag.sim.ok);
  const fq = oc.calls.find((c) => c[0] === 'quote')[1];
  assert.equal(fq.depositType, 'CONFIDENTIAL_INTENTS'); assert.equal(fq.recipient, bag.address); assert.equal(fq.swapType, 'EXACT_OUTPUT');
  const r = await f.fundBag();
  assert.equal(r.dryRun, true);
  console.log('bag', bag.address, 'needs', ethers.formatEther(bag.budget.total), 'BNB (buy', ethers.formatEther(bag.plan.amount), '+ gas', ethers.formatEther(bag.budget.gasWei) + ')');
});
