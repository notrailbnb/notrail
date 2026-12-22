import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { fixtureWeb, start } from './_helpers.mjs';
import { buildCsp, inlineScriptHashes } from '../csp.mjs';

let fx, srv;
before(async () => { fx = fixtureWeb(); srv = await start({ webDir: fx.webDir, engineDir: fx.engineDir, root: fx.root, readCoin: async () => { throw new Error('unused'); }, fetchImpl: async () => new Response('', { status: 599 }) }); });
after(async () => { await srv.stop(); fx.cleanup(); });
const get = (p, init) => fetch(srv.base + p, { redirect: 'manual', ...init });

test('clean URLs serve the html pages', async () => {
  for (const [p, title] of [['/', 'home'], ['/app', 'app'], ['/how', 'how'], ['/threat-model', 'tm'], ['/docs', 'docs'], ['/docs/', 'docs'], ['/docs/verify', 'verify']]) {
    const r = await get(p);
    assert.equal(r.status, 200, p);
    assert.match(r.headers.get('content-type'), /^text\/html/);
    assert.equal(r.headers.get('cache-control'), 'no-cache');
    assert.ok((await r.text()).includes(`<title>${title}</title>`), p);
  }
});

test('.html and trailing-slash URLs redirect to the clean form', async () => {
  for (const [p, loc] of [['/app.html', '/app'], ['/index.html', '/'], ['/docs/verify.html', '/docs/verify'], ['/docs/index.html', '/docs'], ['/how/', '/how'], ['/app.html?intro', '/app?intro']]) {
    const r = await get(p);
    assert.equal(r.status, 301, p);
    assert.equal(r.headers.get('location'), loc, p);
  }
});

test('unknown paths get the 404 page with status 404', async () => {
  const r = await get('/nope');
  assert.equal(r.status, 404);
  assert.ok((await r.text()).includes('lost'));
});

test('path traversal, dotfiles, tools, brand sources and package.json are never served', async () => {
  for (const p of ['/%2e%2e/%2e%2e/etc/passwd', '/..%2fserver.mjs', '/.env', '/tools/dev-serve.mjs', '/brand/src/raw.psd', '/package.json', '/js%5capp.js', '/%00']) {
    const r = await get(p);
    assert.equal(r.status, 404, p);
    assert.ok(!(await r.text()).includes('nope'), p);
  }
});

test('MIME types and cache policy', async () => {
  const cases = [
    ['/js/app.js', /^text\/javascript/, 'no-cache'],
    ['/js/app.3f9c2a1b7d.js', /^text\/javascript/, 'public, max-age=31536000, immutable'],
    ['/css/site.css', /^text\/css/, 'no-cache'],
    ['/fonts/a.woff2', /^font\/woff2$/, 'public, max-age=2592000, immutable'],
    ['/brand/mark.svg', /^image\/svg\+xml$/, 'public, max-age=86400'],
    ['/media/film.mp4', /^video\/mp4$/, 'public, max-age=86400'],
  ];
  for (const [p, type, cache] of cases) {
    const r = await get(p);
    assert.equal(r.status, 200, p);
    assert.match(r.headers.get('content-type'), type, p);
    assert.equal(r.headers.get('cache-control'), cache, p);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    await r.arrayBuffer();
  }
});

test('ETag revalidation answers 304', async () => {
  const r1 = await get('/css/site.css'); await r1.text();
  const r2 = await get('/css/site.css', { headers: { 'if-none-match': r1.headers.get('etag') } });
  assert.equal(r2.status, 304);
});

test('video Range requests: 206 slices, suffix ranges, 416 when out of bounds', async () => {
  let r = await get('/media/film.mp4', { headers: { range: 'bytes=10-19' } });
  assert.equal(r.status, 206);
  assert.equal(r.headers.get('content-range'), 'bytes 10-19/1000');
  assert.equal(r.headers.get('content-length'), '10');
  assert.deepEqual([...new Uint8Array(await r.arrayBuffer())], [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  r = await get('/media/film.mp4', { headers: { range: 'bytes=-5' } });
  assert.equal(r.status, 206);
  assert.equal(r.headers.get('content-range'), 'bytes 995-999/1000');
  await r.arrayBuffer();
  r = await get('/media/film.mp4', { headers: { range: 'bytes=990-' } });
  assert.equal(r.headers.get('content-range'), 'bytes 990-999/1000');
  await r.arrayBuffer();
  r = await get('/media/film.mp4', { headers: { range: 'bytes=5000-6000' } });
  assert.equal(r.status, 416);
  assert.equal(r.headers.get('content-range'), 'bytes */1000');
  r = await get('/media/film.mp4', { method: 'HEAD' });
  assert.equal(r.headers.get('accept-ranges'), 'bytes');
  assert.equal(r.headers.get('content-length'), '1000');
});

test('browser engine modules are served, the server-side proxy module is not', async () => {
  const r = await get('/engine/flow.mjs');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /^text\/javascript/);
  assert.match(await r.text(), /web copy/, 'web/engine copy wins over engine/');
  assert.equal((await get('/engine/server-proxy.mjs')).status, 404);
  assert.equal((await get('/engine/../server/server.mjs')).status, 404);
});

test('security headers and a strict CSP that includes the inline import map hash', async () => {
  const r = await get('/');
  const html = await r.text();
  const csp = r.headers.get('content-security-policy');
  const im = '{"imports":{"ethers":"/vendor/ethers.min.js"}}';
  const h = `'sha256-${crypto.createHash('sha256').update(im).digest('base64')}'`;
  assert.ok(html.includes(im));
  assert.ok(csp.includes(h), 'import map hash allowed');
  assert.match(csp, /script-src 'self' 'wasm-unsafe-eval'/);
  assert.ok(!/'unsafe-eval'|script-src[^;]*'unsafe-inline'/.test(csp), 'no unsafe script sources');
  for (const host of ['https://bsc-rpc.publicnode.com', 'https://bsc-mainnet.nodereal.io', 'https://bsc-dataseed.bnbchain.org', 'https://1click.chaindefuser.com', 'https://api.dexscreener.com', 'https://validator.nymtech.net', 'wss:']) assert.ok(csp.includes(host), host);
  assert.match(csp, /worker-src 'self' blob:/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
});

test('csp helpers: hashes only inline scripts; Nym strict mode drops routed hosts; production upgrades', () => {
  assert.equal(inlineScriptHashes('<script src="/a.js"></script><script>a()</script>').length, 1);
  const strict = buildCsp({ nymStrict: true, upgrade: true });
  assert.ok(!strict.includes('publicnode') && !strict.includes('chaindefuser'));
  assert.ok(strict.includes('https://validator.nymtech.net') && strict.includes('wss:'));
  assert.match(strict, /upgrade-insecure-requests$/);
});

test('non-GET on static paths is refused', async () => {
  const r = await get('/app', { method: 'POST', body: 'x' });
  assert.equal(r.status, 405);
});
