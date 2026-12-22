// notrail — server-side proxy for the 1Click API. The server agent mounts this at /api/1click/*.
//
//   import { createOneClickProxy } from '../engine/server-proxy.mjs';
//   const oneclick = createOneClickProxy({ apiKey: process.env.ONECLICK_API_KEY, appFeeBps: Number(process.env.APP_FEE_BPS || 0) });
//   http.createServer((req, res) => { if (req.url.startsWith('/api/1click/')) return oneclick(req, res); … });
//
// Rules:
//  - The partner X-API-Key is added here and only here. It is never echoed back.
//  - Only the 1Click paths notrail uses are allowed (allow-list below).
//  - /v0/quote bodies are rewritten: our appFees (treasury, server-chosen bps) and referral "notrail" are forced,
//    so a browser can't spend our key on someone else's fee.
//  - /v0/auth/* and /v0/account/* are user-session calls: the browser's Authorization: Bearer <user token> is
//    passed through, and the partner key is NOT attached (docs: partner JWT does not read user data).
//  - Nothing is logged: no bodies, no addresses, no IPs. A tiny in-memory rate limit only.
// No dependencies (node ≥ 18: global fetch).

export const UPSTREAM = 'https://1click.chaindefuser.com';
export const TREASURY = '0x9aa65d42656459cdc22243c194d9efcf84d62940';

const ROUTES = {
  'GET /v0/tokens': { partner: false, cacheMs: 60_000 },
  'POST /v0/quote': { partner: true, rewrite: 'quote' },
  'GET /v0/status': { partner: true },
  'POST /v0/deposit/submit': { partner: true },
  'POST /v0/generate-intent': { partner: true },
  'POST /v0/submit-intent': { partner: true },
  'POST /v0/auth/authenticate': { partner: false },
  'POST /v0/auth/refresh': { partner: false },
  'GET /v0/account/balances': { partner: false, user: true },
};

const MAX_BODY = 64 * 1024;

export function createOneClickProxy({
  apiKey,
  upstream = UPSTREAM,
  prefix = '/api/1click',
  appFeeBps = 0,
  treasury = TREASURY,
  referral = 'notrail',
  fetchImpl = globalThis.fetch,
  ratePerMin = 120,
  timeoutMs = 25_000,
} = {}) {
  if (!Number.isInteger(appFeeBps) || appFeeBps < 0 || appFeeBps > 100) throw new Error('appFeeBps must be an integer 0..100');
  const hits = new Map(); // ip -> [windowStart, count]; dropped every minute, never written anywhere
  let lastSweep = Date.now();
  const cache = new Map();

  function limited(ip) {
    const now = Date.now();
    if (now - lastSweep > 60_000) { hits.clear(); lastSweep = now; }
    const h = hits.get(ip) || 0;
    hits.set(ip, h + 1);
    return h + 1 > ratePerMin;
  }

  function send(res, status, obj, extra = {}) {
    const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra });
    res.end(body);
  }

  async function readBody(req) {
    if (req.body !== undefined) return typeof req.body === 'string' ? req.body : JSON.stringify(req.body); // already parsed by a framework
    let size = 0; const chunks = [];
    for await (const c of req) { size += c.length; if (size > MAX_BODY) throw Object.assign(new Error('Body too large'), { status: 413 }); chunks.push(c); }
    return Buffer.concat(chunks).toString('utf8');
  }

  function rewriteQuote(text) {
    let q; try { q = JSON.parse(text); } catch { throw Object.assign(new Error('Bad JSON'), { status: 400 }); }
    if (!q || typeof q !== 'object' || Array.isArray(q)) throw Object.assign(new Error('Bad quote request'), { status: 400 });
    delete q.appFees; delete q.rebates;
    if (appFeeBps > 0) q.appFees = [{ recipient: treasury, fee: appFeeBps }];
    q.referral = referral;
    return JSON.stringify(q);
  }

  return async function handler(req, res) {
    try {
      const url = new URL(req.url, 'http://local');
      if (!url.pathname.startsWith(prefix + '/')) return send(res, 404, { message: 'Not found' });
      const path = url.pathname.slice(prefix.length);
      const key = `${req.method} ${path}`;
      const route = ROUTES[key];
      if (!route) return send(res, 404, { message: 'Not an allowed 1Click route' });
      const ip = (req.headers['x-real-ip'] || req.socket?.remoteAddress || '?').toString();
      if (limited(ip)) return send(res, 429, { message: 'Slow down' }, { 'retry-after': '30' });
      if (route.partner && !apiKey) return send(res, 503, { message: 'Partner API key is not configured on this server', code: 'NO_PARTNER_KEY' });

      if (route.cacheMs) {
        const c = cache.get(key + url.search);
        if (c && Date.now() - c.t < route.cacheMs) return send(res, 200, c.body, { 'x-cache': 'hit' });
      }

      let body;
      if (req.method === 'POST') {
        body = await readBody(req);
        if (route.rewrite === 'quote') body = rewriteQuote(body);
      }
      const headers = { accept: 'application/json' };
      if (body) headers['content-type'] = 'application/json';
      if (route.partner) headers['x-api-key'] = apiKey;
      if (route.user) {
        const auth = req.headers.authorization || '';
        if (!/^Bearer [A-Za-z0-9._-]{20,4096}$/.test(auth)) return send(res, 401, { message: 'User session required' });
        headers.authorization = auth;
      }
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), timeoutMs);
      let r;
      try { r = await fetchImpl(upstream + path + url.search, { method: req.method, headers, body, signal: ctl.signal }); }
      finally { clearTimeout(t); }
      const text = await r.text();
      if (route.cacheMs && r.ok) cache.set(key + url.search, { t: Date.now(), body: text });
      return send(res, r.status, text);
    } catch (e) {
      const status = e.status || (e.name === 'AbortError' ? 504 : 502);
      return send(res, status, { message: status === 502 ? 'Upstream error' : e.message });
    }
  };
}

export const allowedRoutes = Object.keys(ROUTES);

/**
 * Decide the flow mode at server start: 'confidential' if a DRY confidential quote with our key returns 2xx,
 * 'public' otherwise (basic needs the key too, so it is only offered when confidential works but the owner opts for it).
 * Nothing moves: dry quote, dummy recipient/refund (valid formats, nobody's keys).
 */
export async function detectMode({ apiKey, upstream = UPSTREAM, fetchImpl = globalThis.fetch } = {}) {
  if (!apiKey) return { mode: 'public', reason: 'no partner key' };
  const body = {
    dry: true, swapType: 'EXACT_INPUT', slippageTolerance: 100, referral: 'notrail',
    originAsset: 'nep141:bnb.omdep.near', depositType: 'ORIGIN_CHAIN', destinationAsset: 'nep141:bnb.omdep.near',
    amount: '10000000000000000', refundTo: '0x000000000000000000000000000000000000dead', refundType: 'ORIGIN_CHAIN',
    recipient: '0x000000000000000000000000000000000000dead', recipientType: 'CONFIDENTIAL_INTENTS',
    deadline: new Date(Date.now() + 3600e3).toISOString(),
  };
  try {
    const r = await fetchImpl(upstream + '/v0/quote', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': apiKey }, body: JSON.stringify(body) });
    if (r.ok) return { mode: 'confidential', reason: 'dry confidential quote ok' };
    const j = await r.json().catch(() => ({}));
    return { mode: 'public', reason: `confidential quote refused: ${r.status} ${j.message || ''}`.trim() };
  } catch (e) { return { mode: 'public', reason: 'upstream unreachable' }; }
}
