import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixtureWeb, fakeFetch, jsonRes, start } from './_helpers.mjs';

const KEY = 'test-partner-key-0123456789';
const TOKEN = '0x1111111111111111111111111111111111111111';
const WBNB = '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c';

const dsPair = (base, extra = {}) => ({ chainId: 'bsc', dexId: 'pancakeswap', url: 'https://dexscreener.com/bsc/0xpair', pairAddress: '0x2222222222222222222222222222222222222222', baseToken: { address: base, name: 'Test', symbol: 'TST' }, quoteToken: { address: WBNB, symbol: 'WBNB' }, priceNative: '0.000002', priceUsd: '0.0012', liquidity: { usd: 5000 }, volume: { h24: 900 }, priceChange: { h24: 12.5 }, marketCap: 1200000, info: { imageUrl: 'https://cdn.dexscreener.com/cms/images/x.png' }, ...extra });

function routes({ oneclick } = {}) {
  return fakeFetch([
    [/api\.dexscreener\.com\/tokens\/v1\/bsc\/0xbb4c/i, () => jsonRes([dsPair(WBNB, { priceUsd: '600', quoteToken: { address: '0x55d398326f99059ff775485246999027b3197955' } })])],
    [/api\.dexscreener\.com\/tokens\/v1\/bsc\//, (u) => jsonRes(u.toLowerCase().includes(TOKEN) ? [dsPair(TOKEN)] : [])],
    [/1click\.chaindefuser\.com/, oneclick || (() => jsonRes({ ok: true }))],
  ]);
}

async function boot(opts = {}) {
  const fx = fixtureWeb();
  const s = await start({ webDir: fx.webDir, engineDir: fx.engineDir, root: fx.root, ...opts });
  return { ...s, done: async () => { await s.stop(); fx.cleanup(); } };
}

test('/api/config has the public shape and never the partner key', async () => {
  const f = routes({ oneclick: () => jsonRes({ quote: {} }, 200) });
  const s = await boot({ apiKey: KEY, appFeeBps: 20, fetchImpl: f, router: { address: '0x3f179B1F3D5362634c19d5aF913C273423A73560', feeBps: 30 }, readCoin: async () => ({}) });
  try {
    assert.equal(s.app.state.modeReason, 'detecting');
    await s.app.detect();
    const r = await fetch(s.base + '/api/config');
    const text = await r.text();
    const c = JSON.parse(text);
    assert.equal(c.mode, 'confidential');
    assert.equal(c.chainId, 56);
    assert.equal(c.routerAddress, '0x3f179B1F3D5362634c19d5aF913C273423A73560');
    assert.equal(c.treasury, '0x9AA65D42656459cDc22243C194d9EFcF84D62940');
    assert.equal(c.appFeeBps, 20);
    assert.equal(c.x, 'https://x.com/notrail_fun');
    assert.equal(c.github, 'https://github.com/notrailbnb/notrail');
    assert.ok(!text.includes(KEY));
    assert.equal(r.headers.get('cache-control'), 'no-store');
  } finally { await s.done(); }
});

test('mode is public without a key, and when the dry confidential quote is refused', async () => {
  let s = await boot({ fetchImpl: routes(), readCoin: async () => ({}) });
  try { await s.app.detect(); assert.equal((await (await fetch(s.base + '/api/config')).json()).mode, 'public'); } finally { await s.done(); }
  s = await boot({ apiKey: KEY, fetchImpl: routes({ oneclick: () => jsonRes({ message: 'User authentication is required for confidential intent quotes' }, 401) }), readCoin: async () => ({}) });
  try { const r = await s.app.detect(); assert.equal(r.mode, 'public'); assert.match(s.app.state.modeReason, /401/); } finally { await s.done(); }
});

test('/api/1click proxy: key added server-side, quote fees forced, key never echoed, unknown routes refused', async () => {
  const seen = [];
  const f = routes({ oneclick: (u, init) => { seen.push({ u, init }); return jsonRes({ echoedHeaders: Object.keys(init.headers || {}) }); } });
  const s = await boot({ apiKey: KEY, appFeeBps: 25, fetchImpl: f, readCoin: async () => ({}) });
  try {
    const r = await fetch(s.base + '/api/1click/v0/quote', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dry: true, appFees: [{ recipient: '0xevil', fee: 100 }], referral: 'other' }) });
    assert.equal(r.status, 200);
    assert.ok(!(await r.text()).includes(KEY));
    const q = seen.at(-1);
    assert.equal(q.u, 'https://1click.chaindefuser.com/v0/quote');
    assert.equal(q.init.headers['x-api-key'], KEY);
    const body = JSON.parse(q.init.body);
    assert.deepEqual(body.appFees, [{ recipient: '0x9aa65d42656459cdc22243c194d9efcf84d62940', fee: 25 }]);
    assert.equal(body.referral, 'notrail');
    // user-session route: the browser's bearer passes through, the partner key does not
    const b = await fetch(s.base + '/api/1click/v0/account/balances', { headers: { authorization: 'Bearer ' + 'a'.repeat(40) } });
    assert.equal(b.status, 200);
    assert.equal(seen.at(-1).init.headers['x-api-key'], undefined);
    assert.equal((await fetch(s.base + '/api/1click/v0/admin/anything')).status, 404);
  } finally { await s.done(); }
});

test('/api/1click partner routes answer 503 without a key (nothing sent upstream)', async () => {
  const f = routes();
  const s = await boot({ fetchImpl: f, readCoin: async () => ({}) });
  try {
    const r = await fetch(s.base + '/api/1click/v0/quote', { method: 'POST', body: '{}' });
    assert.equal(r.status, 503);
    assert.equal((await r.json()).code, 'NO_PARTNER_KEY');
    assert.equal(f.calls.filter((c) => c.url.includes('chaindefuser')).length, 0);
  } finally { await s.done(); }
});

test('/api/coin merges on-chain venue with DexScreener, caches for 30 s, never calls four.meme', async () => {
  let chainReads = 0;
  const f = routes();
  const s = await boot({ fetchImpl: f, readCoin: async (a) => { chainReads++; return { token: a, name: 'Test', symbol: 'TST', decimals: 18, venue: 'four', priceBnb: 0.000001, mcapBnb: 1000, progress: 0.42, tax: { buyBps: 100, sellBps: 100 }, totalSupply: 10n ** 27n }; } });
  try {
    const r1 = await fetch(s.base + '/api/coin/' + TOKEN);
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get('x-cache'), 'miss');
    const c = await r1.json();
    assert.equal(c.venue, 'four');
    assert.equal(c.progress, 0.42);
    assert.equal(c.symbol, 'TST');
    assert.equal(c.bnbUsd, 600);
    assert.ok(Math.abs(c.priceUsd - 0.0006) < 1e-12, 'curve coin: USD from on-chain BNB price × BNB/USD');
    assert.ok(Math.abs(c.mcapUsd - 600000) < 1e-6);
    assert.equal(c.image, 'https://cdn.dexscreener.com/cms/images/x.png');
    assert.equal(c.sources.dexscreener, 'ok');
    const r2 = await fetch(s.base + '/api/coin/' + TOKEN.toUpperCase().replace('0X', '0x'));
    assert.equal(r2.headers.get('x-cache'), 'hit');
    await r2.json();
    assert.equal(chainReads, 1);
    for (const call of f.calls) assert.ok(/^https:\/\/api\.dexscreener\.com\//.test(call.url), 'only DexScreener is fetched: ' + call.url);
    assert.ok(!f.calls.some((x) => /four\.meme/i.test(x.url)));
  } finally { await s.done(); }
});

test('/api/coin: bad address 400, no contract 404, both sources down 502, foreign image hosts dropped', async () => {
  const f = fakeFetch([
    [/0x3333/, () => jsonRes([dsPair('0x3333333333333333333333333333333333333333', { info: { imageUrl: 'https://evil.example/x.png' } })])],
    [/./, () => new Response('down', { status: 503 })],
  ]);
  const s = await boot({ fetchImpl: f, readCoin: async (a) => { if (a.startsWith('0x4444')) throw new Error('No token contract at that address on BNB Chain'); throw new Error('rpc down'); } });
  try {
    assert.equal((await fetch(s.base + '/api/coin/0x12')).status, 400);
    assert.equal((await fetch(s.base + '/api/coin/0x4444444444444444444444444444444444444444')).status, 404);
    assert.equal((await fetch(s.base + '/api/coin/0x5555555555555555555555555555555555555555')).status, 502);
    const r = await fetch(s.base + '/api/coin/0x3333333333333333333333333333333333333333');
    assert.equal(r.status, 200);
    const c = await r.json();
    assert.equal(c.image, null);
    assert.equal(c.sources.chain, 'error');
    assert.equal(c.venue, null);
  } finally { await s.done(); }
});

test('/api/coin is rate limited per IP', async () => {
  const s = await boot({ fetchImpl: routes(), coinPerMin: 3, readCoin: async (a) => ({ token: a, symbol: 'X', venue: 'pancake', priceBnb: 1, mcapBnb: 1 }) });
  try {
    const codes = [];
    for (let i = 0; i < 5; i++) { const r = await fetch(s.base + '/api/coin/' + TOKEN); codes.push(r.status); await r.text(); }
    assert.deepEqual(codes, [200, 200, 200, 429, 429]);
  } finally { await s.done(); }
});

test('/healthz and unknown /api routes', async () => {
  const s = await boot({ fetchImpl: routes(), readCoin: async () => ({}) });
  try {
    const h = await (await fetch(s.base + '/healthz')).json();
    assert.equal(h.ok, true);
    assert.equal((await fetch(s.base + '/api/nope')).status, 404);
  } finally { await s.done(); }
});
