import './_env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const N = await import('../noir.mjs');

function fakeWindow(provider, { late = false } = {}) {
  const listeners = {};
  const w = {
    addEventListener: (t, f) => { listeners[t] = f; },
    removeEventListener: (t) => { delete listeners[t]; },
  };
  const inject = () => { w.noirwallet = { isNoirWallet: true, version: '2.3.0', zcash: provider }; listeners['noirwallet#initialized']?.(); };
  if (late) setTimeout(inject, 20); else inject();
  return w;
}

function fakeProvider(answers) {
  const calls = [];
  return { calls, on() {}, removeListener() {}, async request(a) { calls.push(a); const v = answers[a.method]; if (v instanceof Error) throw v; return typeof v === 'function' ? v(a) : v; } };
}

test('zats ↔ ZEC decimal strings', () => {
  assert.equal(N.zatsToZec(132000n), '0.00132');
  assert.equal(N.zatsToZec(100000000n), '1');
  assert.equal(N.zatsToZec(1n), '0.00000001');
  assert.equal(N.zecToZats('0.00132'), 132000n);
  assert.throws(() => N.zecToZats('0.123456789'), /8 places/);
});

test('NOT_INSTALLED when no provider shows up', async () => {
  const noir = N.createNoir({ win: { addEventListener() {}, removeEventListener() {} }, timeoutMs: 30 });
  await assert.rejects(noir.connect(), (e) => e.code === 'NOT_INSTALLED');
  assert.equal(await noir.isInstalled(), false);
});

test('late injection is detected via noirwallet#initialized', async () => {
  const p = fakeProvider({ zcash_requestAccounts: { transparent: 't1x', shielded: 'u1y', accounts: [] } });
  const noir = N.createNoir({ win: fakeWindow(p, { late: true }), timeoutMs: 500 });
  const c = await noir.connect();
  assert.equal(c.shielded, 'u1y');
  assert.equal(p.calls[0].method, 'zcash_requestAccounts');
});

test('payFromShielded sends the adapter-shaped request (decimal ZEC, fundingSource shielded, no memo)', async () => {
  const p = fakeProvider({ zcash_sendTransaction: 'txid123' });
  const noir = N.createNoir({ win: fakeWindow(p) });
  const txid = await noir.payFromShielded({ to: 't1YFxL7MtNUgP6Xbs1yX2MMF49SdN8Knte7', amountZats: 1000000n });
  assert.equal(txid, 'txid123');
  assert.deepEqual(p.calls[0], { method: 'zcash_sendTransaction', params: [{ to: 't1YFxL7MtNUgP6Xbs1yX2MMF49SdN8Knte7', amount: '0.01', fundingSource: 'shielded' }] });
  await assert.rejects(noir.payFromShielded({ to: 'u1shielded', amountZats: 1n }), (e) => e.code === 'BAD_INPUT');
});

test('provider errors become plain-words NoirError codes', async () => {
  const rej = Object.assign(new Error('User rejected'), { code: 4001 });
  const p = fakeProvider({ zcash_shieldFunds: rej, zcash_getBalance: Object.assign(new Error('nope'), { code: -32601 }) });
  const noir = N.createNoir({ win: fakeWindow(p) });
  await assert.rejects(noir.shieldTransparent(), (e) => e.code === 'REJECTED');
  await assert.rejects(noir.balance(), (e) => e.code === 'UNSUPPORTED');
  assert.equal(noir.extensionVersion(), '2.3.0');
});

test('silent connect never opens a window and returns null when not authorized', async () => {
  const p = fakeProvider({ zcash_getAccounts: null });
  const noir = N.createNoir({ win: fakeWindow(p) });
  assert.equal(await noir.connect({ silent: true }), null);
  assert.equal(p.calls[0].method, 'zcash_getAccounts');
});
