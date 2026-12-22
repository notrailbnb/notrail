// notrail server — Content-Security-Policy and the other security headers.
// Every external source is listed with the reason it is there. Anything not listed here cannot be reached from the page.
import crypto from 'node:crypto';

// Hosts the browser talks to directly (Nym "strict" mode removes these so a direct call fails closed instead of leaking).
const ROUTED = [
  // BNB Chain JSON-RPC used by engine/bsc.mjs (createRpc DEFAULT_RPCS) and the usual public fallbacks
  'https://bsc-rpc.publicnode.com',          // primary read RPC, CORS *, supports eth_simulateV1 (RESEARCH §4)
  'https://bsc-mainnet.nodereal.io',         // NodeReal public key: log/history reads (50k-block window)
  'https://bsc-dataseed.bnbchain.org',       // official BNB Chain dataseeds (fallback + eth_sendRawTransaction)
  'https://bsc-dataseed1.bnbchain.org',
  'https://bsc-dataseed2.bnbchain.org',
  'https://bsc-dataseed3.bnbchain.org',
  'https://bsc-dataseed4.bnbchain.org',
  // NEAR Intents 1Click: the browser calls /v0/auth/* and /v0/account/balances directly with the user's own session token
  // (CORS *, RESEARCH §1.3) so our server never sees it. Partner-key calls go through /api/1click instead.
  'https://1click.chaindefuser.com',
  // NEAR mainnet RPC: engine/oneclick.mjs fetchIntentsSalt() reads intents.near current_salt for the auth nonce
  'https://rpc.mainnet.near.org',
  // DexScreener public API (coin price / logo); the app normally uses our cached /api/coin instead
  'https://api.dexscreener.com',
];

// Nym mix-fetch (@nymproject/mix-fetch 3.1.2, RESEARCH §6; hosts read from the bundled smolmix WASM):
const NYM = [
  'wss:',                                    // entry gateways are reached over secure websockets (hosts come from the topology)
  'https://validator.nymtech.net',           // topology / nym-api (docs: required in connect-src)
  'https://rpc.nymtech.net',                 // nyx RPC used by the client for gateway details
  'https://nym-frontdoor.global.ssl.fastly.net', // built-in domain-fronted fallbacks for the nym-api when validator.nymtech.net is blocked
  'https://nym-frontdoor.vercel.app',
  'https://nymvpn.com',
  'https://nymvpn-frontdoor.global.ssl.fastly.net',
  'https://9.9.9.9', 'https://8.8.8.8',      // DNS-over-HTTPS the WASM client uses to resolve gateway hostnames
];

// Coin logos returned by /api/coin come from DexScreener's image CDN (server filters to these two hosts).
const IMG = ['https://dd.dexscreener.com', 'https://cdn.dexscreener.com'];

/** sha256 hashes of inline <script> blocks (no src) — e.g. an import map {"imports":{"ethers":"/vendor/ethers.min.js"}}. */
export function inlineScriptHashes(html) {
  const out = new Set();
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  let m;
  while ((m = re.exec(String(html)))) {
    if (/\bsrc\s*=/i.test(m[1])) continue;
    if (!m[2]) continue;
    out.add(`'sha256-${crypto.createHash('sha256').update(m[2], 'utf8').digest('base64')}'`);
  }
  return [...out];
}

export function buildCsp({ scriptHashes = [], nymStrict = false, upgrade = false } = {}) {
  const d = {
    'default-src': ["'self'"],
    // own modules only; 'wasm-unsafe-eval' lets the Nym client compile its WASM (no JS eval is allowed)
    'script-src': ["'self'", "'wasm-unsafe-eval'", ...scriptHashes],
    // style="" attributes are used in the static pages; no external stylesheets
    'style-src': ["'self'", "'unsafe-inline'"],
    'font-src': ["'self'"],
    'img-src': ["'self'", 'data:', 'blob:', ...IMG],
    'media-src': ["'self'", 'blob:'],          // the film (mp4, Range requests)
    'connect-src': ["'self'", ...(nymStrict ? [] : ROUTED), ...NYM],
    // Nym mix-tunnel starts its worker from a blob: URL (inlined worker bundle)
    'worker-src': ["'self'", 'blob:'],
    'manifest-src': ["'self'"],
    'frame-src': ["'none'"],                   // NoirWallet approval opens in the extension's own window, not an iframe
    'object-src': ["'none'"],
    'base-uri': ["'none'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
  };
  const parts = Object.entries(d).map(([k, v]) => `${k} ${v.join(' ')}`);
  if (upgrade) parts.push('upgrade-insecure-requests');
  return parts.join('; ');
}

export const SECURITY_HEADERS = Object.freeze({
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',            // clicking out to BscScan must not tell it which page / coin you came from
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), browsing-topics=(), interest-cohort=()',
  'x-permitted-cross-domain-policies': 'none',
});
