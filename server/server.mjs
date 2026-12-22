// notrail (notrail.fun) server — Node 24, no dependencies.
//   static web/ (clean URLs), /engine/*.mjs (browser engine modules), /api/config, /api/1click/* (partner-key proxy from
//   engine/server-proxy.mjs), /api/coin/:address (DexScreener + on-chain venue, 30 s cache), /healthz.
// Privacy: no access log; never logs IPs, addresses, bodies or the partner key. Rate limits live in memory only.
// Run: node server/server.mjs   (env: /etc/notrail.env on the box, ~/.codex/private/zhh/zhh.env locally — both optional)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { ROOT, LINKS, loadEnv, readRouter, ensureEthers, settings } from './config.mjs';
import { resolvePath, sendFile } from './static.mjs';
import { SECURITY_HEADERS } from './csp.mjs';
import { createCoinService } from './coin.mjs';
import { createOneClickProxy, detectMode } from '../engine/server-proxy.mjs';

const START = Date.now();

function json(res, status, body, extra = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'cross-origin-resource-policy': 'same-origin', ...extra });
  res.end(JSON.stringify(body, (k, v) => (typeof v === 'bigint' ? v.toString() : v)));
}

// tiny per-IP limiter (memory only, wiped every minute)
function limiter(perMin) {
  let hits = new Map(), at = Date.now();
  return (ip) => {
    if (Date.now() - at > 60_000) { hits = new Map(); at = Date.now(); }
    const n = (hits.get(ip) || 0) + 1; hits.set(ip, n);
    return n > perMin;
  };
}
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
function clientIp(req) {
  const peer = req.socket?.remoteAddress || '?';
  return LOOPBACK.has(peer) && req.headers['x-real-ip'] ? String(req.headers['x-real-ip']) : peer;   // trust nginx's header only from loopback
}

const ENGINE_DENY = new Set(['server-proxy.mjs']);

/**
 * Build the app. Everything external is injectable for tests.
 * @returns {{ server: http.Server, state: object, detect: () => Promise<object> }}
 */
export function createApp(opts = {}) {
  const cfg = { ...settings(), ...opts };
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const router = opts.router || readRouter({ root: opts.root || ROOT });
  const state = { mode: 'public', modeReason: cfg.apiKey ? 'detecting' : 'no partner key', modeAt: null };

  const oneclick = createOneClickProxy({ apiKey: cfg.apiKey || undefined, appFeeBps: cfg.appFeeBps, treasury: cfg.treasury.toLowerCase(), fetchImpl, upstream: opts.oneclickUpstream });

  // on-chain reader: engine/bsc.mjs needs ethers, so it is imported lazily after NOTRAIL_ETHERS is set
  let chainReader = opts.readCoin || null;
  async function readCoin(address) {
    if (!chainReader) {
      ensureEthers({ root: opts.root || ROOT });
      const B = await import('../engine/bsc.mjs');
      const rpc = B.createRpc({ urls: cfg.bscRpcs || B.DEFAULT_RPCS, fetchImpl });
      chainReader = (a) => B.readCoin(rpc, a);
    }
    return chainReader(address);
  }
  const coins = createCoinService({ readCoin, fetchImpl, ttlMs: opts.coinTtlMs ?? 30_000 });

  const limitCoin = limiter(opts.coinPerMin ?? 40);
  const limitApi = limiter(opts.apiPerMin ?? 240);

  async function detect() {
    const timeout = new Promise((ok) => setTimeout(() => ok({ mode: 'public', reason: 'mode check timed out' }), opts.detectTimeoutMs ?? 10_000).unref?.());
    const r = await Promise.race([detectMode({ apiKey: cfg.apiKey || undefined, fetchImpl, upstream: opts.oneclickUpstream }), timeout]);
    state.mode = r.mode; state.modeReason = String(r.reason || '').slice(0, 160); state.modeAt = new Date().toISOString();
    return r;
  }

  const configBody = () => ({
    mode: state.mode,                // 'confidential' (partner key + dry confidential quote OK) | 'public'
    modeReason: state.modeReason,
    routerAddress: router.address,   // null until contracts/deployments/bsc-notrail.json exists
    routerFeeBps: router.feeBps,
    chainId: 56,
    treasury: cfg.treasury,
    appFeeBps: cfg.appFeeBps,        // NEAR Intents appFees forced by the /api/1click proxy
    oneclickProxy: '/api/1click',
    x: LINKS.x,
    github: LINKS.github,
  });

  async function api(req, res, url) {
    const p = url.pathname;
    if (p.startsWith('/api/1click/')) return oneclick(req, res);   // has its own allow-list + rate limit; adds X-API-Key server-side
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method not allowed' });
    if (limitApi(clientIp(req))) return json(res, 429, { error: 'Slow down' }, { 'retry-after': '30' });
    if (p === '/api/config') return json(res, 200, configBody());
    const m = /^\/api\/coin\/([^/]+)$/.exec(p);
    if (m) {
      const addr = decodeURIComponent(m[1]).trim();
      if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) return json(res, 400, { error: 'That is not a BNB Chain token address' });
      if (limitCoin(clientIp(req))) return json(res, 429, { error: 'Slow down' }, { 'retry-after': '30' });
      const r = await coins.get(addr);
      return json(res, r.status, r.body, { 'x-cache': r.cached ? 'hit' : 'miss', ...(r.status === 200 ? { 'cache-control': 'public, max-age=15' } : {}) });
    }
    return json(res, 404, { error: 'no such endpoint' });
  }

  function notFound(req, res) {
    const f = path.join(cfg.webDir, '404.html');
    if (fs.existsSync(f) && sendFile(req, res, f, '404.html', { status: 404, nymStrict: cfg.nymStrict, upgrade: cfg.production && req.headers['x-forwarded-proto'] === 'https', cache: 'no-cache' })) return;
    res.writeHead(404, { ...SECURITY_HEADERS, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : 'Not found');
  }

  const server = http.createServer(async (req, res) => {
    let url;
    try { url = new URL(req.url, 'http://local'); } catch { return json(res, 400, { error: 'bad url' }); }
    try {
      if (url.pathname === '/healthz') return json(res, 200, { ok: true, mode: state.mode, router: !!router.address, uptimeS: Math.round((Date.now() - START) / 1000) });
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method not allowed' });
      // upgrade-insecure-requests only on real HTTPS requests (the first ship runs on HTTP until the cert exists)
      const so = { nymStrict: cfg.nymStrict, upgrade: cfg.production && req.headers['x-forwarded-proto'] === 'https' };
      // browser engine modules (import from '/engine/flow.mjs'): web/engine/ wins if the web build ships its own copy,
      // otherwise the canonical engine/ folder. The server-side proxy module is never served.
      const em = /^\/engine\/([a-z0-9-]+\.mjs)$/.exec(url.pathname);
      if (em) {
        if (ENGINE_DENY.has(em[1])) return notFound(req, res);
        return sendFile(req, res, path.join(cfg.webDir, 'engine', em[1]), 'engine/' + em[1], so)
          || sendFile(req, res, path.join(cfg.engineDir, em[1]), 'engine/' + em[1], so) || notFound(req, res);
      }
      const r = resolvePath(cfg.webDir, url.pathname);
      if (!r) return notFound(req, res);
      if (r.redirect) {
        res.writeHead(301, { ...SECURITY_HEADERS, location: r.redirect + url.search, 'cache-control': 'public, max-age=3600' });
        return res.end();
      }
      return sendFile(req, res, r.file, r.rel, so) || notFound(req, res);
    } catch (e) {
      if (!res.headersSent) json(res, e.status || 500, { error: e.status ? String(e.message).slice(0, 200) : 'server error' });
      else res.destroy();
      if (!e.status || e.status >= 500) console.error('[notrail] request failed:', e?.name || 'Error', String(e?.message || '').slice(0, 120));   // no URL, no IP
    }
  });
  server.requestTimeout = 60_000;
  server.headersTimeout = 20_000;
  server.keepAliveTimeout = 5_000;
  return { server, state, detect, config: configBody, router };
}

export async function main() {
  const envFile = loadEnv();
  const ethersUrl = ensureEthers();
  const cfg = settings();
  const app = createApp();
  await new Promise((ok) => app.server.listen(cfg.port, cfg.host, ok));
  console.log(`[notrail] http://${cfg.host}:${cfg.port} · env ${envFile ? 'loaded' : 'none'} · partner key ${cfg.apiKey ? 'set' : 'not set'} · appFeeBps ${cfg.appFeeBps} · router ${app.router.address || '(none)'} · ethers ${ethersUrl ? 'ok' : 'MISSING'}${cfg.nymStrict ? ' · nym strict CSP' : ''}`);
  const run = () => app.detect().then((r) => console.log(`[notrail] mode ${r.mode} (${String(r.reason || '').slice(0, 80)})`)).catch(() => {});
  await run();
  // a key that gets Confidential Intents enabled later is picked up without a restart
  if (cfg.apiKey) setInterval(() => { if (app.state.mode !== 'confidential') run(); }, 15 * 60_000).unref();
  const stop = (sig) => { console.log(`[notrail] ${sig}: shutting down`); app.server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
  return app;
}

const isMain = (() => { try { return !!process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) main();
