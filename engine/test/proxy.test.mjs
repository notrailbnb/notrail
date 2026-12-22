import './_env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
const { createOneClickProxy, TREASURY, detectMode } = await import('../server-proxy.mjs');

function serve(handler) {
  return new Promise((res) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => res(s)); });
}

test('proxy: allow-list, key injection, forced appFees, bearer passthrough, no key leak', async () => {
  const seen = [];
  const upstream = async (url, init) => { seen.push({ url, init }); return new Response(JSON.stringify({ ok: true, echoKey: undefined }), { status: 200 }); };
  const h = createOneClickProxy({ apiKey: 'PARTNER-SECRET', appFeeBps: 25, fetchImpl: upstream });
  const s = await serve(h);
  const base = `http://127.0.0.1:${s.address().port}/api/1click`;
  try {
    let r = await fetch(base + '/v0/quote', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dry: true, appFees: [{ recipient: 'evil.near', fee: 100 }], referral: 'x' }) });
    assert.equal(r.status, 200);
    assert.ok(!(await r.text()).includes('PARTNER-SECRET'));
    let up = seen.at(-1);
    assert.equal(up.url, 'https://1click.chaindefuser.com/v0/quote');
    assert.equal(up.init.headers['x-api-key'], 'PARTNER-SECRET');
    const body = JSON.parse(up.init.body);
    assert.deepEqual(body.appFees, [{ recipient: TREASURY, fee: 25 }]);
    assert.equal(body.referral, 'notrail');

    r = await fetch(base + '/v0/account/balances', { headers: { authorization: 'Bearer ' + 'a'.repeat(40) } });
    up = seen.at(-1);
    assert.equal(up.init.headers.authorization, 'Bearer ' + 'a'.repeat(40));
    assert.equal(up.init.headers['x-api-key'], undefined);

    r = await fetch(base + '/v0/account/balances');
    assert.equal(r.status, 401);
    r = await fetch(base + '/v0/orders', { method: 'POST', body: '{}' });
    assert.equal(r.status, 404);
    r = await fetch(base + '/../../etc/passwd');
    assert.equal(r.status, 404);
    r = await fetch(base + '/v0/status?depositAddress=t1abc');
    assert.equal(seen.at(-1).url, 'https://1click.chaindefuser.com/v0/status?depositAddress=t1abc');
  } finally { s.close(); }
});

test('proxy: without a key partner routes say so, keyless routes still work', async () => {
  const h = createOneClickProxy({ apiKey: '', fetchImpl: async () => new Response('[]', { status: 200 }) });
  const s = await serve(h);
  const base = `http://127.0.0.1:${s.address().port}/api/1click`;
  try {
    let r = await fetch(base + '/v0/quote', { method: 'POST', body: '{}' });
    assert.equal(r.status, 503);
    assert.equal((await r.json()).code, 'NO_PARTNER_KEY');
    r = await fetch(base + '/v0/tokens');
    assert.equal(r.status, 200);
  } finally { s.close(); }
});

test('proxy: refuses fee above the cap and oversized bodies', async () => {
  assert.throws(() => createOneClickProxy({ apiKey: 'k', appFeeBps: 500 }), /0\.\.100/);
  const h = createOneClickProxy({ apiKey: 'k', fetchImpl: async () => new Response('{}') });
  const s = await serve(h);
  try {
    const r = await fetch(`http://127.0.0.1:${s.address().port}/api/1click/v0/quote`, { method: 'POST', body: 'x'.repeat(70 * 1024) });
    assert.equal(r.status, 413);
  } finally { s.close(); }
});

test('detectMode: public without a key or on 401, confidential on 2xx', async () => {
  assert.equal((await detectMode({})).mode, 'public');
  const no = async () => new Response(JSON.stringify({ message: 'User authentication is required for confidential intent quotes' }), { status: 401 });
  assert.equal((await detectMode({ apiKey: 'k', fetchImpl: no })).mode, 'public');
  let sent;
  const yes = async (u, i) => { sent = JSON.parse(i.body); return new Response('{}', { status: 200 }); };
  assert.equal((await detectMode({ apiKey: 'k', fetchImpl: yes })).mode, 'confidential');
  assert.equal(sent.dry, true);
});
