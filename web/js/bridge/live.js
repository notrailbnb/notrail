// notrail live bridge: the real engine behind the UI shapes documented in ../engine-bridge.js.
//
//   live-public        no partner key. Each buy = one plain 1Click swap: shielded ZEC (NoirWallet or manual send)
//                      → exact BNB on a fresh bag. Each exit = bag BNB → ZEC t-address via 1Click, or a typed address.
//                      There is no pocket balance. NEAR's warning applies: deposit and payout can be paired.
//   live-confidential  partner key on. Pocket = NEAR Confidential Intents balance owned by the erc191 signer derived
//                      from the backup secret. Auth/balances go from the browser STRAIGHT to 1Click (CORS is open),
//                      so our server never sees the user session. Bags are funded by signed intents.
//
// Engine modules are served at /engine/*.mjs by server/server.mjs from the canonical zhh/engine/ folder (one source;
// node tests map the same path with web/test/_alias.mjs).
//
// Never sent anywhere: the pocket secret, the 24 words, bag keys, the user session. They live in memory (and, only
// if the user opts in, encrypted with a passphrase in localStorage — see vault.js).
// Money moves only from explicit user actions: buy() (signs the pocket → bag intent, or creates a ZEC deposit
// address the user pays), payWithNoir(), sell(), returnBag(), cashOut(). The background runner only follows up a
// bag the user already paid for: it waits for the BNB, waits out the chosen random delay, then the bag buys.

import './ethers-global.js';
import { ethers } from '../../engine/deps.mjs';
import * as K from '../../engine/keys.mjs';
import * as O from '../../engine/oneclick.mjs';
import * as B from '../../engine/bsc.mjs';
import * as N from '../../engine/noir.mjs';
import { WARNINGS, looksPairable } from '../../engine/flow.mjs';
import * as V from './vault.js';
import { qrSvg } from './qr.js';

const STORE_KEY = 'notrail-live-v1';
const VENUE_LABEL = { four: 'four.meme', flap: 'flap.sh', pancake: 'PancakeSwap', openfour: 'OpenFour' };
const ROUTER_VENUE = { four: 0, flap: 1, pancake: 2 };
const ROUTER_GAS = { buy: 650000n, approve: 80000n, sell: 700000n }; // contracts/README.md suggested limits
const MIN_GAS_UNITS = 1200000n;                                    // RESEARCH: reserve ≈ 1.2M gas × gasPrice × 2
const ROUTER_ABI = new ethers.Interface([
  'function buy(uint8 venue,address token,uint256 minOut) payable returns (uint256)',
  'function sell(uint8 venue,address token,uint256 amount,uint256 minOut,address to) returns (uint256)',
  'function feeBps() view returns (uint256)',
  'function buysPaused() view returns (bool)',
]);
const ERC20 = new ethers.Interface(['function balanceOf(address) view returns (uint256)']);
const MC3 = new ethers.Interface(['function getEthBalance(address) view returns (uint256)']);
const FOUR_UNIT = 10n ** 9n;
// Only used as refundTo in DRY quotes (a dry quote has no deposit address, nothing can be paid to it).
const DRY_REFUND_ZEC = 't1PJrh7EuJb4dT9waeH7at22Sb9RJLuVPUB';
const DELAYS = { off: [0, 0], short: [60e3, 300e3], long: [300e3, 1800e3] };
export const EXPLORERS = {
  zec: (h) => `https://mainnet.zcashexplorer.app/transactions/${h}`,
  near: (h) => `https://nearblocks.io/txns/${h}`,
  intents: (s) => `https://explorer.near-intents.org/?search=${encodeURIComponent(s)}`,
  bscTx: (h) => `https://bscscan.com/tx/${h}`,
  bscAddr: (a) => `https://bscscan.com/address/${a}`,
};
const X = EXPLORERS;

const bnbF = (wei) => Number(ethers.formatEther(BigInt(wei || 0)));
const hex = (n) => '0x' + BigInt(n).toString(16);
const rand = () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
const isT = (a) => O.isTransparentZecAddress(String(a || '').trim());
const isEvm = (a) => /^0x[0-9a-fA-F]{40}$/.test(String(a || '').trim());
const isSol = (a) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(String(a || '').trim());
const hashOf = (h) => (typeof h === 'string' ? h : h?.hash || null);

/**
 * env: { config, mode: 'live-public'|'live-confidential', fetchImpl, storage, win, noirProvider, now, tickMs,
 *        rpcUrls, oneclickBase ('/api/1click'), upstream }
 */
export function createLive(env = {}) {
  const config = env.config || {};
  const mode = env.mode || 'live-public';
  const CONF = mode === 'live-confidential';
  const fetchImpl = env.fetchImpl || globalThis.fetch.bind(globalThis);
  const storage = env.storage || globalThis.localStorage;
  const now = env.now || (() => Date.now());
  const appFeeBps = Number.isInteger(config.appFeeBps) && config.appFeeBps > 0 ? config.appFeeBps : 0;
  const routerAddress = isEvm(config.routerAddress) ? ethers.getAddress(config.routerAddress) : null;
  const rpc = B.createRpc({ urls: env.rpcUrls || B.DEFAULT_RPCS, fetchImpl });
  const upstream = env.upstream || O.UPSTREAM;

  // ---------- 1Click: our proxy first (partner key server-side); public mode falls back to 1Click directly ----------
  const viaProxy = O.createOneClick({ base: env.oneclickBase || '/api/1click', directBase: upstream, fetchImpl });
  const direct = O.createOneClick({ base: upstream, directBase: upstream, fetchImpl });
  // the server says when its proxy has no partner key: then public mode talks to 1Click directly from the start
  let proxyOff = !CONF && /no partner key/i.test(String(config.modeReason || ''));
  const proxyGone = (e, name) => e?.body?.code === 'NO_PARTNER_KEY' || e?.status === 503 || e?.status === 502 || e?.status === 405
    || e instanceof TypeError || e?.name === 'AbortError' || (e?.status === 404 && name !== 'status');
  const oc = new Proxy({}, {
    get: (_, name) => async (...a) => {
      if (!proxyOff) {
        try { return await viaProxy[name](...a); } catch (e) {
          if (CONF || !proxyGone(e, name)) throw e; // confidential mode needs the partner key: never bypass the proxy
          proxyOff = true;
        }
      }
      return direct[name](...a);
    },
  });

  // ---------- storage (public data only: addresses, quotes, hashes) ----------
  const blank = () => ({ v: 1, current: null, pockets: {} });
  const load = () => { try { const s = JSON.parse(storage.getItem(STORE_KEY)); return s && s.v === 1 ? s : blank(); } catch { return blank(); } };
  const db = load();
  const save = () => storage.setItem(STORE_KEY, JSON.stringify(db));
  const P = () => (db.current ? db.pockets[db.current] : null);
  const needP = () => { const p = P(); if (!p) throw new Error('No pocket on this device yet.'); return p; };
  const newPocket = (account, created) => ({ account, created, nextBag: 0, bags: [], deposits: [], cashouts: [], events: [], vault: null, lastDeposit: null });

  let secret = null;      // memory only
  let pending = null;     // { secret, backup } between createPocket and confirmBackup
  let session = null;     // 1Click User-Session (confidential mode), memory only
  const listeners = new Set();
  const emit = () => listeners.forEach((f) => { try { f(); } catch { /* UI listener */ } });
  const needKey = () => { if (!secret) throw Object.assign(new Error('Open your pocket with your key file first.'), { code: 'LOCKED' }); return secret; };
  const event = (rec, e) => { (rec.events = rec.events || []).push({ t: new Date(now()).toISOString(), ...e }); };

  // ---------- prices (1Click /v0/tokens, cached 60 s) ----------
  let tokCache = null;
  async function tokens() {
    if (tokCache && now() - tokCache.t < 60e3) return tokCache.list;
    const list = await oc.tokens();
    tokCache = { t: now(), list };
    return list;
  }
  async function price(assetId) { const t = (await tokens()).find((x) => x.assetId === assetId); return t ? Number(t.price) : 0; }
  async function assetFor(symbol, chain) {
    const t = (await tokens()).find((x) => x.symbol === symbol && x.blockchain === chain);
    if (!t) throw new Error(`NEAR Intents does not list ${symbol} on ${chain} right now.`);
    return t;
  }

  // ---------- coins, router ----------
  const coins = new Map();
  async function coinRaw(address) {
    const a = String(address || '').trim();
    if (!B.isAddress(a)) throw new Error('That doesn’t look like a BNB Chain token address (0x + 40 characters).');
    const c = coins.get(a.toLowerCase());
    if (c && now() - c.t < 30e3) return c.coin;
    const coin = await B.readCoin(rpc, a);
    coins.set(a.toLowerCase(), { t: now(), coin });
    return coin;
  }
  let routerInfo = null;
  async function router() {
    if (!routerAddress) return null;
    if (routerInfo && now() - routerInfo.t < 60e3) return routerInfo;
    const call = async (fn) => ROUTER_ABI.decodeFunctionResult(fn, await rpc.call('eth_call', [{ to: routerAddress, data: ROUTER_ABI.encodeFunctionData(fn, []) }, 'latest']))[0];
    try { routerInfo = { t: now(), feeBps: Number(await call('feeBps')), paused: await call('buysPaused') }; } catch { routerInfo = { t: now(), feeBps: 0, paused: true, broken: true }; }
    return routerInfo;
  }
  // router only for venues it supports; four.meme non-BNB quotes are refused by readCoin; flap non-BNB quotes go direct
  function routeOf(coin, r, forSell = false) {
    if (!r || r.broken || (!forSell && r.paused)) return 'direct';
    if (ROUTER_VENUE[coin.venue] == null) return 'direct';
    if (coin.venue === 'flap' && coin.raw?.flap?.quoteToken && coin.raw.flap.quoteToken.toLowerCase() !== B.ADDR.zero) return 'direct';
    return 'router';
  }
  function gasUnits(coin, route) {
    const g = B.GAS[coin.venue];
    const u = route === 'router' ? ROUTER_GAS.buy + ROUTER_GAS.approve + ROUTER_GAS.sell + B.GAS.transfer : g.buy + B.GAS.approve + g.sell + B.GAS.transfer;
    return u > MIN_GAS_UNITS ? u : MIN_GAS_UNITS;
  }
  const reserveWei = (coin, route, gp) => gasUnits(coin, route) * BigInt(gp) * 2n;

  // eth_simulateV1 preflight from the bag's real state (no overrides): exact amounts, and no blind reverts
  async function simulate(from, calls) {
    const c = (t) => ({ from, to: t.to, data: t.data || '0x', value: hex(t.value || 0n) });
    try {
      const r = await rpc.call('eth_simulateV1', [{ blockStateCalls: [{ calls: calls.map(c) }], validation: false }, 'latest']);
      return r[0].calls;
    } catch (e) { if (e.rpc && e.rpc.code === -32601) return null; throw e; }
  }

  // ---------- 1Click status → receipt evidence ----------
  function noteStatus(rec, st, label, depositAddress) {
    const d = st?.swapDetails || {};
    const seen = new Set((rec.events || []).map((e) => e.ref).filter(Boolean));
    let n = 0;
    const add = (e) => { event(rec, e); n++; };
    if (rec.lastStatus !== st.status) { add({ step: `${label}:status`, chain: 'near-intents', status: st.status, url: X.intents(depositAddress) }); rec.lastStatus = st.status; }
    for (const h of d.intentHashes || []) if (!seen.has(h)) add({ step: `${label}:intent`, chain: 'near-intents', ref: h, url: X.intents(h) });
    for (const x of d.nearTxHashes || []) { const h = hashOf(x); if (h && !seen.has(h)) add({ step: `${label}:near-tx`, chain: 'near', ref: h, url: x.explorerUrl || X.near(h) }); }
    for (const x of d.originChainTxHashes || []) { const h = hashOf(x); if (h && !seen.has(h)) add({ step: `${label}:origin-tx`, chain: rec.originChain, ref: h, url: x.explorerUrl || (rec.originChain === 'bsc' ? X.bscTx(h) : X.zec(h)) }); }
    for (const x of d.destinationChainTxHashes || []) { const h = hashOf(x); if (h && !seen.has(h)) add({ step: `${label}:destination-tx`, chain: rec.destChain, ref: h, url: x.explorerUrl || (rec.destChain === 'zcash' ? X.zec(h) : X.bscTx(h)) }); }
    return n;
  }
  async function statusOf(depositAddress) {
    try { return await oc.status(depositAddress); } catch (e) { if (e.status === 404) return { status: 'PENDING_DEPOSIT' }; throw e; }
  }

  // ---------- pocket ----------
  const hasPocket = () => !!P();
  const isUnlocked = () => !!secret && !!P();

  async function createPocket() {
    const s = K.newSecret();
    const backup = K.makeBackup(s, new Date(now()));
    pending = { secret: s, backup };
    return { backupJson: K.backupToText(backup), fileName: K.backupFileName(backup), account: backup.account };
  }
  /** The user re-selects the file they just downloaded; only a matching file opens the pocket. */
  async function confirmBackup(text) {
    if (!pending) throw new Error('Make a pocket first.');
    const s = K.parseBackup(text);
    if (s !== pending.secret) throw new Error('That file belongs to another pocket. Pick the file you just downloaded.');
    const acct = pending.backup.account;
    db.pockets[acct] = db.pockets[acct] || newPocket(acct, pending.backup.created);
    event(db.pockets[acct], { step: 'pocket:created', ref: acct, note: 'Key file downloaded and re-selected before anything else' });
    db.current = acct; secret = s; pending = null; save(); startRunner(); emit();
    return { ok: true, account: acct };
  }
  async function loadPocket(text) {
    let s;
    try { s = K.parseBackup(text); } catch { throw new Error('That file is not a notrail key file.'); }
    const acct = K.intentsAccountId(s);
    const fresh = !db.pockets[acct];
    if (fresh) db.pockets[acct] = newPocket(acct, new Date(now()).toISOString());
    db.current = acct; secret = s; session = null; pending = null; save(); startRunner(); emit();
    if (fresh) rescan().catch(() => {}); // find bags this pocket used on another device
    return { ok: true, account: acct };
  }
  /** Restore: list used bags (nonce or balance) so funds are never stuck. */
  async function rescan() {
    const p = needP(), s = needKey();
    const { used, next } = await B.scanBags(rpc, (n) => K.bagAddress(s, n), { gap: 3, max: 50 });
    for (const u of used) {
      if (p.bags.some((b) => b.n === u.n)) continue;
      p.bags.push({ id: `b${u.n}`, n: u.n, address: u.address, token: null, symbol: '?', name: 'Restored bag', venue: null, state: 'restored', createdAt: now(),
        events: [{ t: new Date(now()).toISOString(), step: 'bag:restored', chain: 'bsc', ref: u.address, url: X.bscAddr(u.address) }] });
    }
    p.nextBag = Math.max(p.nextBag, next); save(); emit();
    return used.length;
  }
  async function unlock({ fileText, passphrase } = {}) {
    const p = needP();
    let s;
    if (fileText != null) { try { s = K.parseBackup(fileText); } catch { throw new Error('That file is not a notrail key file.'); } }
    else if (passphrase != null) { if (!p.vault) throw new Error('This device does not remember the pocket. Use your key file.'); s = await V.open(p.vault, passphrase); }
    else throw new Error('Pick your key file.');
    if (K.intentsAccountId(s) !== p.account) throw new Error('That key file opens a different pocket.');
    secret = s; startRunner(); emit();
    return { ok: true };
  }
  function lock() { secret = null; session = null; stopRunner(); emit(); }
  function forgetPocket() { const a = db.current; if (a) delete db.pockets[a]; db.current = null; save(); lock(); }
  const hasVault = () => !!P()?.vault;
  async function rememberOnDevice(passphrase) { const p = needP(); p.vault = await V.seal(needKey(), passphrase); save(); emit(); return { ok: true }; }
  function forgetVault() { needP().vault = null; save(); emit(); }

  // ---------- confidential balance (browser ↔ 1Click directly, never through our server) ----------
  async function ensureSession() {
    if (session && now() - session.obtainedAt < (session.expiresIn - 60) * 1000) return session;
    session = await O.openSession(direct, K.signerWallet(needKey()), { fetchImpl });
    return session;
  }
  async function pocketAssets() {
    const bal = await O.pocketBalances(direct, await ensureSession());
    const list = await tokens();
    return Object.entries(bal).filter(([, v]) => v > 0n).map(([id, v]) => {
      const t = list.find((x) => x.assetId === id) || { symbol: id.split(':').pop().slice(0, 8), decimals: 18, price: 0 };
      const amount = Number(ethers.formatUnits(v, t.decimals));
      return { symbol: t.symbol, assetId: id, raw: v.toString(), amount, usd: amount * Number(t.price || 0) };
    });
  }
  async function getBalance() {
    const p = needP();
    if (CONF) {
      needKey();
      let assets = await pocketAssets();
      if (!assets.length) assets = [{ symbol: 'BNB', assetId: O.ASSET.BNB, raw: '0', amount: 0, usd: 0 }];
      return { assets, totalUsd: assets.reduce((a, b) => a + b.usd, 0), held: 'confidential' };
    }
    // public mode holds nothing for you: show the BNB sitting on your bags
    const live = p.bags.filter((b) => !['closed', 'quoting', 'awaiting-deposit', 'expired', 'failed'].includes(b.state));
    const bals = await Promise.all(live.map((b) => B.bnbBalance(rpc, b.address).catch(() => 0n)));
    const idle = bals.reduce((a, b) => a + b, 0n);
    const usd = bnbF(idle) * (await price(O.ASSET.BNB).catch(() => 0));
    return { assets: [{ symbol: 'BNB', amount: bnbF(idle), usd }], totalUsd: usd, held: 'bags' };
  }

  // ---------- add money (confidential only) ----------
  async function deposit({ from, asset, amount, refundTo }) {
    const p = needP(); needKey();
    if (!CONF) throw new Error('In public mode nothing is held for you: money goes straight into each bag. Start from Buy.');
    amount = String(amount || '').trim();
    if (!(Number(amount) > 0)) throw new Error('Enter an amount.');
    let originAsset, base, chain, sym;
    if (from === 'zec') {
      refundTo = String(refundTo || noirConn?.transparent || '').trim();
      if (!isT(refundTo)) throw new Error('Add a Zcash t-address for refunds (NoirWallet fills it in when connected).');
      originAsset = O.ASSET.ZEC; base = N.zecToZats(amount); chain = 'zcash'; sym = 'ZEC';
      if (base < O.LIMITS.zecMinZats) throw new Error('NEAR Intents needs at least 0.00132 ZEC.');
    } else {
      const t = from === 'bnb' ? await assetFor('BNB', 'bsc') : await assetFor(asset, { USDT: 'bsc', USDC: 'bsc', ETH: 'eth', SOL: 'sol' }[asset] || 'bsc');
      originAsset = t.assetId; base = ethers.parseUnits(amount, t.decimals); chain = t.blockchain; sym = t.symbol;
      refundTo = String(refundTo || '').trim();
      if (!(chain === 'sol' ? isSol(refundTo) : isEvm(refundTo))) throw new Error(`Add your own ${chain === 'sol' ? 'Solana' : '0x…'} address for refunds.`);
    }
    const { quote: q } = await oc.quote(O.qDepositToPocket({ originAsset, amount: base.toString(), refundTo, account: p.account, appFeeBps }));
    const rec = { id: 'd' + now().toString(36), from, asset: sym, originChain: chain, destChain: 'near-intents', depositAddress: q.depositAddress, depositMemo: q.depositMemo || null,
      amountIn: q.amountIn, amountInFormatted: q.amountInFormatted, amountOut: q.amountOut, deadline: q.deadline, state: 'awaiting-deposit', createdAt: now(), events: [] };
    event(rec, { step: 'deposit:quote', chain: 'near-intents', ref: q.depositAddress, url: X.intents(q.depositAddress), amountIn: `${q.amountInFormatted} ${sym}`, amountOut: `${q.amountOutFormatted} BNB`, note: 'ORIGIN_CHAIN → CONFIDENTIAL_INTENTS, recipient = your pocket' });
    p.deposits.unshift(rec);
    p.lastDeposit = { bnb: Number(q.amountOutFormatted), usd: Number(q.amountOutUsd || 0), at: now() };
    save(); emit(); startRunner();
    return depositView(rec);
  }
  function depositView(rec) {
    const st = rec.state, zec = rec.from === 'zec';
    return {
      id: rec.id, depositAddress: rec.depositAddress, memo: rec.depositMemo, chain: rec.originChain, amount: rec.amountInFormatted, asset: rec.asset, deadline: rec.deadline, state: st,
      qr: qrSvg(zec ? `zcash:${rec.depositAddress}?amount=${rec.amountInFormatted}` : rec.depositAddress, { label: 'Deposit address QR code' }),
      creditedBnb: bnbF(rec.amountOut), explorer: X.intents(rec.depositAddress), zecTx: rec.zecTx || null,
      steps: [
        { label: zec ? 'Send from your shielded ZEC' : `Send ${rec.asset} to the deposit address`, detail: `${rec.amountInFormatted} ${rec.asset}${zec ? ' from NoirWallet, or any wallet paying from a shielded balance' : ''}`, state: st === 'awaiting-deposit' && !rec.zecTx ? 'todo' : 'done' },
        { label: 'NEAR Intents swaps it', detail: `${rec.asset} → BNB`, state: st === 'done' ? 'done' : 'todo' },
        { label: 'Lands in your pocket', detail: 'Confidential balance: you and NEAR’s private-shard operators see it', state: st === 'done' ? 'done' : 'todo' },
      ],
    };
  }
  const lastDeposit = () => P()?.lastDeposit || null;

  // ---------- coins + quotes ----------
  const coinMeta = new Map();
  async function meta(address) {
    if (coinMeta.has(address)) return coinMeta.get(address);
    let m = null;
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 2500);
      try { const r = await fetchImpl(`/api/coin/${address}`, { signal: ctl.signal }); if (r.ok) m = await r.json(); } finally { clearTimeout(t); }
    } catch { /* metadata is optional */ }
    coinMeta.set(address, m);
    return m;
  }
  async function readCoin(address) {
    const coin = await coinRaw(address);
    if (coin.unsupported) throw new Error(coin.unsupported);
    const [bnbUsd, m, r] = await Promise.all([price(O.ASSET.BNB).catch(() => 0), meta(coin.token), router()]);
    const img = m && typeof m.image === 'string' && /^(https:\/\/(dd|cdn)\.dexscreener\.com\/|\/)/.test(m.image) ? m.image : null;
    return {
      address: coin.token, name: coin.name || m?.name || coin.symbol, symbol: coin.symbol || m?.symbol || '?', venue: VENUE_LABEL[coin.venue], venueKey: coin.venue,
      priceUsd: (coin.priceBnb || 0) * bnbUsd, mcapUsd: (coin.mcapBnb || 0) * bnbUsd, priceBnb: coin.priceBnb, image: img,
      progress: coin.progress, tax: coin.tax, route: routeOf(coin, r),
    };
  }

  function splitAmounts(total, n, uneven) {
    total = BigInt(total);
    if (n <= 1) return [total];
    const out = []; let left = total;
    for (let i = 0; i < n - 1; i++) {
      const f = uneven ? 0.85 + rand() * 0.3 : 1;
      const part = (total * BigInt(Math.round(f * 1e6))) / (BigInt(n) * 1000000n);
      out.push(part); left -= part;
    }
    out.push(left);
    return out;
  }
  function parseBnb(v) {
    const s = String(v ?? '').trim();
    if (!/^\d*\.?\d+$/.test(s) || !(Number(s) > 0)) throw new Error('Enter an amount.');
    return ethers.parseEther(s);
  }
  const zecQuote = (amountWei, bag, refundTo, dry) => ({ ...O.qDirectBasic({ originAsset: O.ASSET.ZEC, amount: amountWei.toString(), refundTo, destinationAsset: O.ASSET.BNB, recipient: bag, confidentiality: null, appFeeBps, dry, deadlineMs: 3 * 60 * 60e3 }), swapType: 'EXACT_OUTPUT' });

  /** What a buy really costs: simulated round trip on mainnet state (taxes included), gas reserve, funding leg. Nothing moves. */
  async function quoteBuy({ token, bnbAmount, split = 1, refundTo }) {
    const p = needP(); const s = needKey();
    const coin = await coinRaw(token);
    if (coin.unsupported) throw new Error(coin.unsupported);
    const bnbIn = parseBnb(bnbAmount);
    split = Math.max(1, Math.min(3, Number(split) || 1));
    const r = await router();
    const route = routeOf(coin, r);
    const feeBps = route === 'router' ? r.feeBps : 0;
    const [gp, sim, bnbUsd, zecUsd] = await Promise.all([B.gasPrice(rpc), B.simulateRoundTrip(rpc, coin, bnbIn).catch(() => null), price(O.ASSET.BNB).catch(() => 0), price(O.ASSET.ZEC).catch(() => 0)]);
    const reserve = reserveWei(coin, route, gp);
    const parts = splitAmounts(bnbIn, split, false);
    const budgets = parts.map((x) => x + reserve);
    const total = budgets.reduce((a, b) => a + b, 0n);
    const warnings = [];
    let tokensOut = null, lossBps = null, bnbBack = null;
    if (sim && sim.ok) {
      tokensOut = (sim.tokensOut * BigInt(10000 - feeBps)) / 10000n;
      bnbBack = (sim.bnbBack * BigInt(10000 - feeBps) * BigInt(10000 - feeBps)) / 100000000n;
      lossBps = Number(((bnbIn - bnbBack) * 10000n) / bnbIn);
    } else {
      tokensOut = (await B.quoteBuy(rpc, coin, (bnbIn * BigInt(10000 - feeBps)) / 10000n)).amountOut;
      if (sim && !sim.ok) warnings.push(`A test ${sim.stage} of this coin failed in simulation (${sim.error || 'reverted'}). You may not be able to sell it.`);
    }
    const addrs = parts.map((_, i) => K.bagAddress(s, p.nextBag + i));
    const refund = isT(refundTo) ? String(refundTo).trim() : (noirConn?.transparent || DRY_REFUND_ZEC);
    const quotes = await Promise.all(budgets.map((b, i) => oc.quote(CONF ? O.qFundBag({ account: p.account, bag: addrs[i], bnbOut: b.toString(), appFeeBps, dry: true }) : zecQuote(b, addrs[i], refund, true))));
    const funding = { asset: CONF ? 'BNB' : 'ZEC', perBag: [], amountIn: 0, usd: 0, timeEstimate: 0 };
    for (const { quote: q } of quotes) {
      funding.perBag.push({ amountIn: q.amountInFormatted, amountOut: q.amountOutFormatted });
      funding.amountIn += Number(q.amountInFormatted); funding.usd += Number(q.amountInUsd || 0);
      funding.timeEstimate = Math.max(funding.timeEstimate, q.timeEstimate || 0);
    }
    funding.amountIn = +funding.amountIn.toFixed(8);
    if (!CONF && quotes.some((x) => BigInt(x.quote.amountIn) < O.LIMITS.zecMinZats)) warnings.push('That is below NEAR Intents’ ZEC minimum (0.00132 ZEC per bag). Raise the amount.');
    if (CONF) {
      const last = p.lastDeposit;
      if (last && looksPairable({ depositAmountUsd: last.usd, buyAmountUsd: funding.usd, depositAt: last.at, now: now() })) warnings.push(WARNINGS.sameSize);
    }
    return {
      token: coin.token, symbol: coin.symbol, venue: VENUE_LABEL[coin.venue], route, routerFeeBps: feeBps,
      bnbIn: bnbF(bnbIn), tokensOut: tokensOut != null ? Number(ethers.formatUnits(tokensOut, coin.decimals)) : null,
      simulated: !!(sim && sim.ok), roundTripLossPct: lossBps != null ? lossBps / 100 : null, bnbBackIfSoldNow: bnbBack != null ? bnbF(bnbBack) : null,
      tax: coin.tax, gasPriceGwei: Number(ethers.formatUnits(gp, 9)), gasReserveBnb: bnbF(reserve), bags: parts.length, bagsBnb: bnbF(total), bnbUsd, zecUsd,
      funding, warnings, pairingWarning: CONF ? null : WARNINGS.public,
    };
  }

  // ---------- buy ----------
  const busy = new Set();
  const delayMs = (delay) => { const [a, b] = DELAYS[delay] || DELAYS.off; return b > a ? Math.round(a + rand() * (b - a)) : a; };

  async function buy({ token, bnbAmount, delay = 'off', split = 1, refundTo }) {
    const p = needP(); const s = needKey();
    const coin = await coinRaw(token);
    if (coin.unsupported) throw new Error(coin.unsupported);
    const bnbIn = parseBnb(bnbAmount);
    split = Math.max(1, Math.min(3, Number(split) || 1));
    const route = routeOf(coin, await router());
    const reserve = reserveWei(coin, route, await B.gasPrice(rpc));
    const parts = splitAmounts(bnbIn, split, true);
    if (!CONF) {
      refundTo = String(refundTo || noirConn?.transparent || '').trim();
      if (!isT(refundTo)) throw new Error('Add your Zcash t-address for refunds (connect NoirWallet to fill it in).');
    } else {
      const have = BigInt((await pocketAssets()).find((a) => a.assetId === O.ASSET.BNB)?.raw || '0');
      const need = parts.reduce((a, x) => a + x + reserve, 0n);
      if (have < need) throw new Error(`Not enough BNB in your pocket: this needs ${bnbF(need).toFixed(5)} BNB (buy + gas).`);
    }
    const made = [], txs = [];
    for (const part of parts) {
      const n = p.nextBag;
      const w = K.bagWallet(s, n);
      const budget = part + reserve;
      const bag = {
        id: `b${n}`, n, address: w.address, path: K.PATHS.bag(n), token: coin.token, symbol: coin.symbol, name: coin.name, venue: coin.venue, decimals: coin.decimals,
        route, delay, delayMs: delayMs(delay), bnbIn: part.toString(), budget: budget.toString(), state: 'quoting', createdAt: now(), events: [],
        originChain: CONF ? 'near-intents' : 'zcash', destChain: 'bsc',
      };
      event(bag, { step: 'bag:created', chain: 'bsc', ref: w.address, url: X.bscAddr(w.address), note: `Fresh address from ${K.PATHS.bag(n)}, never used before` });
      p.nextBag = n + 1;
      p.bags.unshift(bag);
      try {
        if (!CONF) {
          const { quote: q } = await oc.quote(zecQuote(budget, w.address, refundTo, false));
          if (BigInt(q.amountIn) < O.LIMITS.zecMinZats) throw new Error('Below NEAR Intents’ ZEC minimum (0.00132 ZEC). Raise the amount.');
          bag.fund = { depositAddress: q.depositAddress, amountIn: q.amountIn, amountInFormatted: q.amountInFormatted, amountOut: q.amountOut, deadline: q.deadline, refundTo, timeEstimate: q.timeEstimate };
          bag.state = 'awaiting-deposit';
          event(bag, { step: 'fund:quote', chain: 'near-intents', ref: q.depositAddress, url: X.intents(q.depositAddress), amountIn: `${q.amountInFormatted} ZEC`, amountOut: `${q.amountOutFormatted} BNB`, note: 'Plain 1Click swap ZEC → BNB to the bag (public mode)' });
        } else {
          const { quote: q } = await oc.quote(O.qFundBag({ account: p.account, bag: w.address, bnbOut: budget.toString(), appFeeBps }));
          const gen = await oc.generateIntent({ depositAddress: q.depositAddress, signerId: p.account, standard: 'erc191' });
          const signed = await O.signGeneratedIntent(K.signerWallet(s), gen.intent);
          const sub = await oc.submitIntent(signed);
          bag.fund = { depositAddress: q.depositAddress, amountIn: q.amountIn, amountInFormatted: q.amountInFormatted, amountOut: q.amountOut, intentHash: sub.intentHash };
          bag.state = 'funding';
          event(bag, { step: 'fund:intent', chain: 'near-intents', ref: sub.intentHash, url: X.intents(sub.intentHash), amountIn: `${q.amountInFormatted} BNB`, amountOut: `${q.amountOutFormatted} BNB`, note: 'Signed erc191 intent: confidential pocket → bag' });
          txs.push({ kind: 'fund', chain: 'near', hash: sub.intentHash, url: X.intents(sub.intentHash), bag: bag.id });
        }
      } catch (e) {
        bag.state = 'failed'; bag.error = e.message;
        event(bag, { step: 'fund:error', chain: 'near-intents', note: e.message });
        save(); emit();
        if (!made.length) throw e;
        break;
      }
      made.push(bag);
      save();
    }
    emit(); startRunner();
    const views = await Promise.all(made.map((b) => bagView(b)));
    return { bag: views[0], bags: views, txs, deposits: CONF ? [] : made.map(depositOfBag) };
  }
  function depositOfBag(b) {
    return { bagId: b.id, depositAddress: b.fund.depositAddress, amount: b.fund.amountInFormatted, asset: 'ZEC', deadline: b.fund.deadline, refundTo: b.fund.refundTo,
      qr: qrSvg(`zcash:${b.fund.depositAddress}?amount=${b.fund.amountInFormatted}`, { label: 'Deposit address QR code' }), explorer: X.intents(b.fund.depositAddress), zecTx: b.zecTx || null };
  }

  async function doBuy(bag) {
    const w = K.bagWallet(needKey(), bag.n);
    const coin = await coinRaw(bag.token);
    if (coin.unsupported) throw new Error(coin.unsupported);
    const r = await router();
    const route = routeOf(coin, r);
    const gp = await B.gasPrice(rpc);
    const bal = await B.bnbBalance(rpc, w.address);
    let spend = BigInt(bag.bnbIn);
    const keep = reserveWei(coin, route, gp);
    if (bal - keep < spend) spend = bal - keep; // gas went up since the quote: buy a little less, never strand the bag
    if (spend <= 0n) throw new Error('The bag’s BNB does not cover gas.');
    const fee = route === 'router' ? BigInt(r.feeBps) : 0n;
    const q = await B.quoteBuy(rpc, coin, (spend * (10000n - fee)) / 10000n, 1000);
    const build = (minOut) => (route === 'router'
      ? { to: routerAddress, value: spend, data: ROUTER_ABI.encodeFunctionData('buy', [ROUTER_VENUE[coin.venue], coin.token, minOut]), gas: ROUTER_GAS.buy }
      : B.buildBuyTx(coin, { bnbIn: coin.venue === 'four' ? q.funds : spend, value: q.value, minOut, bag: w.address, maxPay: q.maxPay }));
    let minOut = q.minOut, gasLimit;
    const balOf = { to: coin.token, data: ERC20.encodeFunctionData('balanceOf', [w.address]) };
    const pre = await simulate(w.address, [balOf, build(0n), balOf]);
    if (pre) {
      if (pre[1].status !== '0x1') throw new Error(`The venue would reject this buy right now (${pre[1].error?.message || 'reverted'}). Nothing was sent.`);
      const got = BigInt(pre[2].returnData) - BigInt(pre[0].returnData);
      minOut = (got * 9700n) / 10000n; // 3 % under the simulated amount (taxes already counted)
      gasLimit = (BigInt(pre[1].gasUsed) * 13n) / 10n + 30000n;
    }
    const tx = build(minOut);
    const nonce = await B.nonceOf(rpc, w.address);
    const raw = await B.signTx(w, tx, { nonce, gasPrice: gp, gasLimit });
    bag.state = 'buying'; bag.route = route; save(); emit();
    const hash = await B.sendRaw(rpc, raw);
    bag.buyTx = hash; bag.costBnb = bnbF(spend);
    event(bag, { step: 'buy:sent', chain: 'bsc', ref: hash, url: X.bscTx(hash), note: `${route === 'router' ? 'NotrailRouter.buy' : `direct on ${VENUE_LABEL[coin.venue]}`}, ${ethers.formatEther(spend)} BNB` });
    save(); emit();
    await settleBuy(bag);
  }
  async function settleBuy(bag) {
    const rc = await B.waitReceipt(rpc, bag.buyTx, { timeoutMs: 120000 });
    if (!rc.ok) { bag.state = 'buy-failed'; bag.error = 'The buy reverted on chain. The BNB minus gas is still on the bag.'; event(bag, { step: 'buy:reverted', chain: 'bsc', ref: bag.buyTx, url: X.bscTx(bag.buyTx) }); save(); emit(); return; }
    const toks = await B.tokenBalance(rpc, bag.token, bag.address);
    bag.tokens = toks.toString(); bag.state = 'holding'; bag.boughtAt = now();
    bag.costBnb = bag.costBnb ?? bnbF(BigInt(bag.bnbIn));
    event(bag, { step: 'buy:mined', chain: 'bsc', ref: bag.buyTx, url: X.bscTx(bag.buyTx), block: Number(rc.blockNumber), tokens: ethers.formatUnits(toks, bag.decimals || 18) });
    save(); emit();
  }

  // ---------- sell + exits ----------
  function findBag(id) { const b = needP().bags.find((x) => x.id === (typeof id === 'string' ? id : id?.id)); if (!b) throw new Error('Bag not found.'); return b; }

  async function sell({ bag, percent = 100 }) {
    const b = findBag(bag); const w = K.bagWallet(needKey(), b.n);
    if (b.state !== 'holding') throw new Error('This bag holds no coin right now.');
    if (busy.has(b.id)) throw new Error('This bag is busy. Give it a moment.');
    busy.add(b.id);
    let out;
    try {
      const coin = await coinRaw(b.token);
      const r = await router();
      const route = b.route === 'router' ? routeOf(coin, r, true) : 'direct'; // sells are never paused on the router
      const gp = await B.gasPrice(rpc);
      let nonce = await B.nonceOf(rpc, w.address);
      const held = await B.tokenBalance(rpc, coin.token, w.address);
      const pct = BigInt(Math.max(1, Math.min(100, Math.round(Number(percent) || 100))));
      let amount = (held * pct) / 100n;
      if (coin.venue === 'four') amount = (amount / FOUR_UNIT) * FOUR_UNIT; // TokenManager rejects non-multiples of 1e9
      if (amount <= 0n) throw new Error('Nothing to sell.');
      const spender = route === 'router' ? routerAddress : B.spenderFor(coin);
      const fee = route === 'router' ? BigInt(r.feeBps) : 0n;
      const q = await B.quoteSell(rpc, coin, amount, 1000);
      const build = (minOut) => (route === 'router'
        ? { to: routerAddress, value: 0n, data: ROUTER_ABI.encodeFunctionData('sell', [ROUTER_VENUE[coin.venue], coin.token, amount, minOut, w.address]), gas: ROUTER_GAS.sell }
        : B.buildSellTx(coin, { amount, minOut, bag: w.address }));
      const txs = [];
      if ((await B.allowance(rpc, coin.token, w.address, spender)) < amount) txs.push({ ...B.buildApproveTx(coin, spender), gas: route === 'router' ? ROUTER_GAS.approve : B.GAS.approve, kind: 'approve' });
      let minOut = (q.minOut * (10000n - fee)) / 10000n, sellGas;
      const eb = { to: B.ADDR.multicall3, data: MC3.encodeFunctionData('getEthBalance', [w.address]) };
      const pre = await simulate(w.address, [...txs, eb, build(0n), eb]);
      if (pre) {
        const k = txs.length, sc = pre[k + 1];
        if (sc.status !== '0x1') throw new Error(`The venue would reject this sell right now (${sc.error?.message || 'reverted'}). Nothing was sent.`);
        minOut = ((BigInt(pre[k + 2].returnData) - BigInt(pre[k].returnData)) * 9700n) / 10000n;
        sellGas = (BigInt(sc.gasUsed) * 13n) / 10n + 30000n;
      }
      txs.push({ ...build(minOut), gasLimit: sellGas, kind: 'sell' });
      const before = await B.bnbBalance(rpc, w.address);
      const hashes = [];
      b.state = 'selling'; save(); emit();
      for (const tx of txs) {
        const raw = await B.signTx(w, tx, { nonce: nonce++, gasPrice: gp, gasLimit: tx.gasLimit });
        const h = await B.sendRaw(rpc, raw);
        hashes.push(h);
        event(b, { step: `${tx.kind}:sent`, chain: 'bsc', ref: h, url: X.bscTx(h), note: tx.kind === 'sell' ? `${route === 'router' ? 'NotrailRouter.sell' : `direct on ${VENUE_LABEL[coin.venue]}`}, ${pct}%` : `approve ${route === 'router' ? 'NotrailRouter' : VENUE_LABEL[coin.venue]}` });
        save();
        const rc = await B.waitReceipt(rpc, h, { timeoutMs: 120000 });
        if (!rc.ok) { b.state = 'holding'; event(b, { step: `${tx.kind}:reverted`, chain: 'bsc', ref: h, url: X.bscTx(h) }); save(); emit(); throw new Error(`The ${tx.kind} reverted on chain: ${h}`); }
      }
      const after = await B.bnbBalance(rpc, w.address);
      const left = await B.tokenBalance(rpc, coin.token, w.address);
      b.tokens = left.toString();
      const done = coin.venue === 'four' ? left < FOUR_UNIT : left === 0n;
      b.state = done ? 'sold' : 'holding';
      if (!done) b.costBnb = (b.costBnb || 0) * (1 - Number(pct) / 100);
      const back = after > before ? after - before : 0n;
      event(b, { step: 'sell:mined', chain: 'bsc', ref: hashes[hashes.length - 1], url: X.bscTx(hashes[hashes.length - 1]), bnbBack: ethers.formatEther(back) });
      save(); emit();
      out = { bnbBack: bnbF(back), txs: hashes.map((h) => ({ kind: 'sell', chain: 'bsc', hash: h, url: X.bscTx(h) })) };
    } finally { busy.delete(b.id); }
    // confidential: a fully sold bag goes straight back into the pocket
    if (CONF && b.state === 'sold') { try { await returnBag({ bag: b.id, to: 'pocket' }); } catch (e) { b.error = e.message; save(); emit(); } }
    return out;
  }

  /** Send all BNB off the bag: to the pocket (confidential), to a ZEC t-address via 1Click, or to a typed 0x address. */
  async function returnBag({ bag, to = CONF ? 'pocket' : 'zec', address }) {
    const b = findBag(bag); const w = K.bagWallet(needKey(), b.n); const p = needP();
    if (['quoting', 'awaiting-deposit', 'funding', 'buying', 'selling', 'returning', 'closed'].includes(b.state)) throw new Error('This bag can’t send right now.');
    if (busy.has(b.id)) throw new Error('This bag is busy. Give it a moment.');
    busy.add(b.id);
    try {
      if (b.token && (b.state === 'holding' || b.state === 'restored')) {
        const t = await B.tokenBalance(rpc, b.token, w.address);
        if (t >= FOUR_UNIT) throw new Error('Sell the coin first, then send the BNB out.');
      }
      const gp = await B.gasPrice(rpc);
      const bal = await B.bnbBalance(rpc, w.address);
      const amount = bal - B.GAS.transfer * gp;
      if (amount <= 0n) throw new Error('Nothing left on this bag to send.');
      address = String(address || '').trim();
      let dest, quote = null;
      if (to === 'pocket') {
        if (!CONF) throw new Error('There is no pocket balance in public mode.');
        ({ quote } = await oc.quote(O.qBagToPocket({ account: p.account, bag: w.address, amount: amount.toString(), appFeeBps })));
        dest = quote.depositAddress; b.exitChain = 'near-intents';
      } else if (to === 'zec' || isT(address)) {
        const t = address || noirConn?.transparent || '';
        if (!isT(t)) throw new Error('Add a Zcash t-address (connect NoirWallet to fill it in).');
        ({ quote } = await oc.quote(O.qDirectBasic({ originAsset: O.ASSET.BNB, amount: amount.toString(), refundTo: w.address, destinationAsset: O.ASSET.ZEC, recipient: t, confidentiality: null, appFeeBps })));
        dest = quote.depositAddress; b.exitChain = 'zcash'; b.payoutTo = t;
      } else if (isEvm(address)) {
        dest = ethers.getAddress(address); b.exitChain = 'bsc'; b.payoutTo = dest;
      } else throw new Error('Use a BNB Chain 0x… address or a Zcash t… address.');
      const tx = B.buildSweepTx({ to: dest, balance: bal, gasPrice: gp });
      const raw = await B.signTx(w, tx, { nonce: await B.nonceOf(rpc, w.address), gasPrice: gp, gasLimit: B.GAS.transfer });
      const h = await B.sendRaw(rpc, raw);
      event(b, { step: 'exit:sent', chain: 'bsc', ref: h, url: X.bscTx(h), bnb: ethers.formatEther(tx.value),
        note: quote ? `All BNB → 1Click deposit ${dest} (${to === 'pocket' ? 'back into the confidential pocket' : `${quote.amountOutFormatted} ZEC to ${b.payoutTo}`})` : `All BNB → ${dest}` });
      if (quote) { b.exit = { depositAddress: dest, amountOut: quote.amountOutFormatted }; b.lastStatus = null; b.state = 'returning'; oc.submitDeposit(h, dest).catch(() => {}); }
      else b.state = 'closed';
      save(); emit(); startRunner();
      return { txs: [{ kind: 'exit', chain: 'bsc', hash: h, url: X.bscTx(h) }], state: b.state };
    } finally { busy.delete(b.id); }
  }

  // ---------- cash out (confidential) ----------
  async function cashOut({ to, address, amount }) {
    const p = needP(); const s = needKey();
    if (!CONF) throw new Error('Public mode holds nothing for you. Each bag sends its own BNB out from the Bags tab.');
    const wei = parseBnb(amount);
    address = String(address || '').trim();
    let destinationAsset, recipient, label;
    if (to === 'zec') { recipient = address || noirConn?.transparent || ''; if (!isT(recipient)) throw new Error('Add a Zcash t-address (connect NoirWallet to fill it in).'); destinationAsset = O.ASSET.ZEC; label = 'ZEC'; }
    else if (isT(address)) { recipient = address; destinationAsset = O.ASSET.ZEC; label = 'ZEC'; }
    else if (isEvm(address)) { recipient = ethers.getAddress(address); destinationAsset = O.ASSET.BNB; label = 'BNB'; }
    else if (isSol(address)) { recipient = address; destinationAsset = (await assetFor('SOL', 'sol')).assetId; label = 'SOL'; }
    else throw new Error('Check the address.');
    const { quote: q } = await oc.quote(O.qCashOut({ account: p.account, amount: wei.toString(), destinationAsset, recipient, appFeeBps }));
    const gen = await oc.generateIntent({ depositAddress: q.depositAddress, signerId: p.account, standard: 'erc191' });
    const signed = await O.signGeneratedIntent(K.signerWallet(s), gen.intent);
    const sub = await oc.submitIntent(signed);
    const rec = { id: 'c' + now().toString(36), to, recipient, asset: label, depositAddress: q.depositAddress, amountOut: q.amountOutFormatted, intentHash: sub.intentHash, state: 'processing', createdAt: now(),
      originChain: 'near-intents', destChain: label === 'ZEC' ? 'zcash' : label === 'BNB' ? 'bsc' : 'sol', events: [] };
    event(rec, { step: 'cashout:intent', chain: 'near-intents', ref: sub.intentHash, url: X.intents(sub.intentHash), note: `${ethers.formatEther(wei)} BNB → ${q.amountOutFormatted} ${label} to ${recipient}` });
    p.cashouts.unshift(rec); save(); emit(); startRunner();
    const steps = [
      { label: 'Pocket pays out', detail: `${ethers.formatEther(wei)} BNB → ${q.amountOutFormatted} ${label} via NEAR Intents`, state: 'done' },
      { label: label === 'ZEC' ? 'To your Zcash t-address' : 'Sent to your address', detail: `${recipient.slice(0, 10)}…`, state: 'todo' },
    ];
    if (label === 'ZEC') steps.push({ label: 'Shield it in NoirWallet', detail: 'When it lands, shield it so it is private again', state: 'todo' });
    return { steps, txs: [{ kind: 'payout', chain: 'near', hash: sub.intentHash, url: X.intents(sub.intentHash) }], id: rec.id };
  }

  // ---------- NoirWallet (window.noirwallet.zcash.request, engine/noir.mjs) ----------
  const noir = N.createNoir({ provider: env.noirProvider, win: env.win ?? globalThis.window, timeoutMs: 1500 });
  let noirConn = null, noirInstalled = null;
  async function noirInfo() {
    if (!noirInstalled) noirInstalled = await noir.isInstalled().catch(() => false);
    return { installed: noirInstalled, connected: !!noirConn, transparent: noirConn?.transparent || null, version: noir.extensionVersion(), installUrl: N.INSTALL_URL };
  }
  async function connectNoir() { noirConn = await noir.connect(); noirInstalled = true; emit(); return noirInfo(); }
  /** Pay a 1Click ZEC deposit address from the SHIELDED balance (NoirWallet builds, proves and broadcasts). */
  async function payWithNoir({ bag, deposit: depId }) {
    const p = needP();
    const rec = bag ? findBag(bag) : p.deposits.find((d) => d.id === depId);
    if (!rec) throw new Error('Nothing to pay.');
    const to = rec.fund?.depositAddress || rec.depositAddress, zats = rec.fund?.amountIn || rec.amountIn;
    if (rec.zecTx) throw new Error('Already paid from NoirWallet. Waiting for NEAR Intents.');
    if (!noirConn) await connectNoir();
    const txid = await noir.payFromShielded({ to, amountZats: BigInt(zats) });
    rec.zecTx = txid;
    event(rec, { step: 'zec:sent', chain: 'zcash', ref: txid, url: X.zec(txid), note: `${N.zatsToZec(zats)} ZEC from the shielded balance (NoirWallet) to ${to}` });
    save(); emit();
    oc.submitDeposit(txid, to).catch(() => {});
    return { txid, url: X.zec(txid) };
  }
  async function shieldInNoir(cashoutId) {
    if (!noirConn) await connectNoir();
    const txid = await noir.shieldTransparent();
    const rec = P()?.cashouts.find((c) => c.id === cashoutId);
    if (rec) { event(rec, { step: 'zec:shielded', chain: 'zcash', ref: txid, url: X.zec(txid) }); save(); emit(); }
    return { txid, url: X.zec(txid) };
  }

  // ---------- views ----------
  const STATE_LABEL = {
    quoting: 'getting a quote', 'awaiting-deposit': 'waiting for your ZEC', funding: 'pocket is paying', funded: 'buying soon', buying: 'buying…',
    holding: 'holding', selling: 'selling…', sold: 'BNB on the bag', returning: 'on its way out', closed: 'done', refunded: 'refunded',
    failed: 'needs you', expired: 'quote expired', 'buy-failed': 'needs you', restored: 'restored',
  };
  const valCache = new Map();
  async function bagView(b) {
    let valueBnb = 0, idle = 0, tokens = 0;
    const k = b.id + ':' + b.state;
    const c = valCache.get(k);
    if (c && now() - c.t < 12e3) ({ valueBnb, idle, tokens } = c);
    else if (!['quoting', 'awaiting-deposit', 'funding', 'closed', 'failed', 'expired'].includes(b.state)) {
      try {
        idle = bnbF(await B.bnbBalance(rpc, b.address));
        if (b.state === 'holding' && b.token) {
          const coin = await coinRaw(b.token);
          const t = await B.tokenBalance(rpc, b.token, b.address);
          tokens = Number(ethers.formatUnits(t, coin.decimals));
          if (t > 0n) { const q = await B.quoteSell(rpc, coin, t).catch(() => null); valueBnb = q ? bnbF(q.bnbOut) : 0; }
        }
        valCache.set(k, { t: now(), valueBnb, idle, tokens });
      } catch { /* RPC hiccup: show zeros until next refresh */ }
    }
    if (b.state !== 'holding') valueBnb = idle;
    const bnbUsd = await price(O.ASSET.BNB).catch(() => 0);
    const wait = b.state === 'funded' && b.buyAfter ? Math.max(0, b.buyAfter - now()) : 0;
    return {
      id: b.id, n: b.n, address: b.address, path: b.path || K.PATHS.bag(b.n), token: b.token, symbol: b.symbol, name: b.name, venue: VENUE_LABEL[b.venue] || '—', route: b.route || 'direct',
      tokens, costBnb: b.state === 'holding' ? (b.costBnb ?? bnbF(BigInt(b.bnbIn || 0))) : bnbF(BigInt(b.bnbIn || 0)), valueBnb, valueUsd: valueBnb * bnbUsd, idleBnb: idle,
      createdAt: b.createdAt, delay: b.delay || 'off', state: b.state, stateLabel: wait > 0 ? `random wait · ${Math.ceil(wait / 60e3)} min` : STATE_LABEL[b.state] || b.state,
      deposit: b.state === 'awaiting-deposit' && b.fund ? depositOfBag(b) : null, error: b.error || null, zecTx: b.zecTx || null,
      bscscan: X.bscAddr(b.address), evidence: (b.events || []).filter((e) => e.url && e.ref).length,
      canSell: b.state === 'holding', canExit: ['sold', 'funded', 'buy-failed', 'refunded', 'restored'].includes(b.state) || (b.state === 'holding' && tokens === 0 && idle > 0),
    };
  }
  async function listBags() { return Promise.all(needP().bags.filter((b) => b.state !== 'closed' && b.state !== 'quoting').map(bagView)); }
  function listDeposits() {
    const p = needP();
    return { deposits: p.deposits.slice(0, 10).map(depositView), cashouts: p.cashouts.slice(0, 10).map((c) => ({ id: c.id, state: c.state, asset: c.asset, amountOut: c.amountOut, recipient: c.recipient })) };
  }
  function receipt(bagId) {
    const b = findBag(bagId);
    return {
      app: 'notrail', kind: 'bag-receipt', v: 1, generatedAt: new Date(now()).toISOString(), mode, chainId: 56,
      bag: { address: b.address, index: b.n, derivation: b.path || K.PATHS.bag(b.n), bscscan: X.bscAddr(b.address) },
      coin: b.token ? { token: b.token, symbol: b.symbol, venue: VENUE_LABEL[b.venue], route: b.route, router: b.route === 'router' ? routerAddress : null } : null,
      funding: b.fund ? { via: CONF ? 'NEAR Confidential Intents (signed erc191 intent)' : 'NEAR Intents 1Click, public swap ZEC → BNB', depositAddress: b.fund.depositAddress, amountIn: b.fund.amountInFormatted, intentHash: b.fund.intentHash || null, zcashTx: b.zecTx || null } : null,
      state: b.state, events: b.events || [],
      note: 'Contains no keys or secrets. Every ref is a public id you can check on the linked explorer.',
    };
  }
  function pocketReceipt() {
    const p = needP();
    return { app: 'notrail', kind: 'pocket-receipt', v: 1, generatedAt: new Date(now()).toISOString(), mode, pocket: CONF ? p.account : null,
      deposits: p.deposits.map((d) => ({ id: d.id, asset: d.asset, depositAddress: d.depositAddress, state: d.state, events: d.events })),
      cashouts: p.cashouts.map((c) => ({ id: c.id, asset: c.asset, recipient: c.recipient, state: c.state, events: c.events })),
      bags: p.bags.map((b) => ({ address: b.address, state: b.state, events: (b.events || []).length })), note: 'Contains no keys or secrets.' };
  }
  /** The bag's own private key, so its funds are never stuck if notrail goes away. Shown once, never stored. */
  function exportBagKey(bagId) {
    const b = findBag(bagId);
    const w = K.bagWallet(needKey(), b.n);
    return { address: w.address, privateKey: w.privateKey, path: K.PATHS.bag(b.n) };
  }

  // ---------- runner: follow up what the user already paid for ----------
  let timer = null, ticking = false;
  const tickMs = env.tickMs ?? 6000;
  function startRunner() { if (timer || tickMs <= 0 || !P()) return; timer = setInterval(() => { tick().catch(() => {}); }, tickMs); }
  function stopRunner() { if (timer) clearInterval(timer); timer = null; }
  async function tick() {
    if (ticking) return false;
    ticking = true;
    let changed = false;
    try {
      const p = P(); if (!p) return false;
      for (const b of p.bags) {
        if (busy.has(b.id)) continue;
        try {
          if ((b.state === 'awaiting-deposit' || b.state === 'funding') && b.fund) {
            const st = await statusOf(b.fund.depositAddress);
            if (noteStatus(b, st, 'fund', b.fund.depositAddress)) changed = true;
            if (st.status === 'SUCCESS') { b.state = 'funded'; b.buyAfter = now() + (b.delayMs || 0); event(b, { step: 'bag:funded', chain: 'bsc', ref: b.address, url: X.bscAddr(b.address), note: b.delayMs ? `Random wait ${Math.round(b.delayMs / 60e3)} min before the buy` : 'Buying now' }); changed = true; }
            else if (st.status === 'REFUNDED') { b.state = 'refunded'; b.error = 'NEAR Intents refunded the deposit to your refund address.'; changed = true; }
            else if (st.status === 'FAILED') { b.state = 'failed'; b.error = 'The swap failed. Check the receipt.'; changed = true; }
            else if (st.status === 'PENDING_DEPOSIT' && !b.zecTx && b.fund.deadline && now() > Date.parse(b.fund.deadline)) { b.state = 'expired'; b.error = 'The deposit address expired. Don’t send to it any more.'; changed = true; }
          } else if (b.state === 'funded' && secret && now() >= (b.buyAfter || 0)) {
            if ((await B.bnbBalance(rpc, b.address)) > 0n) { busy.add(b.id); try { await doBuy(b); } finally { busy.delete(b.id); } changed = true; }
          } else if (b.state === 'buying') {
            if (b.buyTx) { busy.add(b.id); try { await settleBuy(b); } finally { busy.delete(b.id); } } else b.state = 'funded'; // stopped before the send: nothing went out
            changed = true;
          } else if (b.state === 'returning' && b.exit) {
            const st = await statusOf(b.exit.depositAddress);
            const rec = { ...b, originChain: 'bsc', destChain: b.exitChain };
            if (noteStatus(rec, st, 'exit', b.exit.depositAddress)) { b.events = rec.events; b.lastStatus = rec.lastStatus; changed = true; }
            if (st.status === 'SUCCESS') { b.state = 'closed'; event(b, { step: 'exit:done', chain: b.exitChain, note: b.exitChain === 'zcash' ? 'ZEC arrived. Shield it in NoirWallet.' : 'Back in the pocket' }); changed = true; }
            else if (st.status === 'REFUNDED' || st.status === 'FAILED') { b.state = 'sold'; b.error = `The exit swap ended as ${st.status}; the BNB went back to the bag.`; changed = true; }
          }
        } catch (e) {
          if (b.lastError !== e.message) { b.lastError = e.message; event(b, { step: 'runner:error', note: e.message }); changed = true; }
          if (b.state === 'funded') b.buyAfter = now() + 60e3; // back off a minute
        }
      }
      for (const rec of [...p.deposits, ...p.cashouts]) {
        if (!['awaiting-deposit', 'processing'].includes(rec.state)) continue;
        try {
          const st = await statusOf(rec.depositAddress);
          if (noteStatus(rec, st, rec.id.startsWith('d') ? 'deposit' : 'cashout', rec.depositAddress)) changed = true;
          if (st.status === 'SUCCESS') { rec.state = 'done'; changed = true; }
          else if (st.status === 'REFUNDED' || st.status === 'FAILED') { rec.state = st.status.toLowerCase(); changed = true; }
        } catch { /* keep polling */ }
      }
    } finally {
      ticking = false;
      if (changed) { save(); emit(); }
    }
    return changed;
  }

  const status = () => ({ pocket: 'live', zec: 'live', near: CONF ? 'live' : 'planned', bag: 'live', venues: 'live', cashout: 'live', nym: 'planned' });

  return {
    mode, config: { routerAddress, appFeeBps, chainId: 56 }, warnings: WARNINGS, explorers: X,
    status, hasPocket, isUnlocked, createPocket, confirmBackup, loadPocket, unlock, lock, forgetPocket, hasVault, rememberOnDevice, forgetVault, rescan,
    getBalance, deposit, lastDeposit, readCoin, quoteBuy, buy, listBags, listDeposits, sell, returnBag, cashOut,
    noirInfo, connectNoir, payWithNoir, shieldInNoir, receipt, pocketReceipt, exportBagKey,
    onUpdate(fn) { listeners.add(fn); return () => listeners.delete(fn); }, qr: (t) => qrSvg(t),
    _tick: tick, _stop: stopRunner,
  };
}
