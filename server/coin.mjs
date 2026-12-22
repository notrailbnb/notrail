// notrail server — /api/coin/:address : DexScreener metadata + on-chain venue detection (engine/bsc.mjs readCoin), 30 s cache.
// Sources: api.dexscreener.com/tokens/v1/bsc/<addr> and BNB Chain RPC eth_calls. The four.meme web API is never called.
// Nothing is logged: no addresses, no IPs.

export const DEXSCREENER = 'https://api.dexscreener.com';
const WBNB = '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c';
const IMG_HOSTS = new Set(['dd.dexscreener.com', 'cdn.dexscreener.com']);   // must match img-src in csp.mjs

const num = (x) => { const n = typeof x === 'string' ? Number(x) : x; return Number.isFinite(n) ? n : null; };
const lc = (a) => String(a || '').toLowerCase();

function safeImage(u) {
  try { const url = new URL(u); return url.protocol === 'https:' && IMG_HOSTS.has(url.hostname) ? url.href : null; } catch { return null; }
}

/**
 * @param {object} o
 * @param {(address:string)=>Promise<object>} o.readCoin  on-chain reader (engine readCoin bound to an rpc)
 * @param {typeof fetch} [o.fetchImpl]
 * @param {number} [o.ttlMs=30000]
 */
export function createCoinService({ readCoin, fetchImpl = globalThis.fetch, ttlMs = 30_000, bnbTtlMs = 60_000, maxEntries = 2000, timeoutMs = 8000 } = {}) {
  const cache = new Map();      // lc address → { t, status, body }
  const inflight = new Map();
  let bnb = { t: 0, usd: null };

  async function getJson(url) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetchImpl(url, { headers: { accept: 'application/json', 'user-agent': 'notrail-server' }, signal: ctl.signal });
      if (!r.ok) throw Object.assign(new Error('upstream ' + r.status), { status: r.status });
      return await r.json();
    } finally { clearTimeout(t); }
  }

  function pickPairs(pairs, token) {
    return (Array.isArray(pairs) ? pairs : [])
      .filter((p) => p && p.chainId === 'bsc' && lc(p.baseToken?.address) === token)
      .sort((a, b) => (num(b.liquidity?.usd) || 0) - (num(a.liquidity?.usd) || 0));
  }

  async function bnbUsd() {
    if (bnb.usd && Date.now() - bnb.t < bnbTtlMs) return bnb.usd;
    try {
      const pairs = pickPairs(await getJson(`${DEXSCREENER}/tokens/v1/bsc/${WBNB}`), WBNB);
      const usd = pairs.map((p) => num(p.priceUsd)).find((v) => v && v > 0) || null;
      if (usd) bnb = { t: Date.now(), usd };
    } catch { /* keep the last value */ }
    return bnb.usd;
  }

  async function build(address) {
    const token = lc(address);
    const [ds, chain, usdPerBnb] = await Promise.allSettled([getJson(`${DEXSCREENER}/tokens/v1/bsc/${token}`), readCoin(address), bnbUsd()]);
    const pairs = ds.status === 'fulfilled' ? pickPairs(ds.value, token) : [];
    const top = pairs[0] || null;
    const c = chain.status === 'fulfilled' ? chain.value : null;
    const bnbPrice = usdPerBnb.status === 'fulfilled' ? usdPerBnb.value : null;

    if (!c && !top) {
      const msg = chain.reason?.message || '';
      if (/No token contract|not a BNB Chain token address/i.test(msg)) return { status: 404, body: { error: 'No token contract at that address on BNB Chain' } };
      return { status: 502, body: { error: 'Could not read that coin right now. Try again in a moment.' } };
    }

    const priceBnb = c?.priceBnb ?? (top ? num(top.priceNative) : null);
    const mcapBnb = c?.mcapBnb ?? null;
    // On-chain price is the truth for curves; DexScreener fills USD and the logo.
    const priceUsd = top && num(top.priceUsd) != null && (c?.venue === 'pancake' || !c?.venue) ? num(top.priceUsd)
      : priceBnb != null && bnbPrice ? priceBnb * bnbPrice : top ? num(top.priceUsd) : null;
    const mcapUsd = mcapBnb != null && bnbPrice ? mcapBnb * bnbPrice : top ? (num(top.marketCap) ?? num(top.fdv)) : null;

    return {
      status: 200,
      body: {
        address: c?.token || top?.baseToken?.address || address,
        name: c?.name || top?.baseToken?.name || '',
        symbol: c?.symbol || top?.baseToken?.symbol || '',
        decimals: c?.decimals ?? null,
        venue: c ? c.venue : null,                       // 'four' | 'flap' | 'pancake' | 'openfour' | null
        unsupported: c ? (c.unsupported || null) : 'Could not read the coin on-chain right now.',
        priceBnb, mcapBnb, priceUsd, mcapUsd,
        progress: c?.progress ?? null,
        tax: c?.tax ?? null,
        liquidityUsd: top ? num(top.liquidity?.usd) : null,
        volume24hUsd: top ? num(top.volume?.h24) : null,
        change24h: top ? num(top.priceChange?.h24) : null,
        image: safeImage(top?.info?.imageUrl),
        pair: top ? { dex: top.dexId || null, address: top.pairAddress || null, url: top.url || null, createdAt: top.pairCreatedAt || null } : null,
        bnbUsd: bnbPrice,
        sources: { chain: c ? 'ok' : 'error', dexscreener: ds.status === 'rejected' ? 'error' : top ? 'ok' : 'none' },
        at: new Date().toISOString(),
      },
    };
  }

  /** → { status, body, cached } */
  async function get(address) {
    const key = lc(address);
    const hit = cache.get(key);
    if (hit && Date.now() - hit.t < ttlMs) return { status: hit.status, body: hit.body, cached: true };
    if (inflight.has(key)) return inflight.get(key);
    const p = build(address).then((r) => {
      if (r.status === 200 || r.status === 404) {
        if (cache.size >= maxEntries) cache.delete(cache.keys().next().value);
        cache.set(key, { t: Date.now(), ...r });
      }
      return { ...r, cached: false };
    }).finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }

  return { get, _cache: cache };
}
