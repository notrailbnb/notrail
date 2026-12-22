// engine-bridge.js — the ONE seam between the notrail UI and the engine.
//
// Mode comes from the server (`GET /api/config` → { mode: 'public'|'confidential', routerAddress, appFeeBps, … }):
//   'live-public'        no 1Click partner key: plain 1Click swaps ZEC → bag and bag → ZEC/any. NEAR's pairing warning shows.
//   'live-confidential'  partner key on: pocket = NEAR Confidential Intents balance (erc191 signer from the backup secret).
//   'sim'                /app?demo (and the film): everything made up, visibly labelled "Simulated".
// If /api/config can't be reached the app runs 'live-public' (it works keyless) and says so.
// Implementations: ./bridge/live.js (real engine, /engine/*.mjs + /vendor/ethers.min.js) and ./bridge/sim.js.
//
// Shapes the UI relies on (both implementations):
//   createPocket()                         → { backupJson, fileName }
//   confirmBackup(fileText)                → { ok }                  (live: the re-selected file must match; nothing unlocks before)
//   loadPocket(json)                       → { ok: true }            (throws on a bad file)
//   hasPocket() / isUnlocked()             → boolean                 (live: the secret is in memory only; re-select the file after a reload)
//   unlock({ fileText } | { passphrase }), lock(), hasVault(), rememberOnDevice(passphrase), forgetVault()
//   forgetPocket()                         → void                    (this device only)
//   getBalance()                           → { assets: [{ symbol, amount, usd }], totalUsd, held? }
//   deposit({ from: 'zec'|'bnb'|'other', asset, amount, refundTo })
//                                          → { steps: [{ label, detail, state }], depositAddress, chain, memo?, qr?, id? }
//   readCoin(address)                      → { address, name, symbol, venue, priceUsd, mcapUsd, image, route? }
//   quoteBuy({ token, bnbAmount, split, refundTo })
//                                          → { tokensOut, roundTripLossPct, gasReserveBnb, bagsBnb, route, funding: { asset, amountIn, usd }, warnings }
//   buy({ token, bnbAmount, delay, split, refundTo })
//                                          → { bag, bags, txs: [{ kind, chain, hash, url }], deposits?: [{ bagId, depositAddress, amount, qr }] }
//   listBags()                             → [{ id, address, token, symbol, name, venue, tokens, costBnb, valueBnb, valueUsd, createdAt, state, stateLabel, … }]
//   sell({ bag, percent })                 → { bnbBack, txs }
//   returnBag({ bag, to: 'pocket'|'zec'|'address', address }) → { txs, state }
//   cashOut({ to: 'zec'|'address', address, amount }) → { steps, txs }
//   noirInfo(), connectNoir(), payWithNoir({ bag } | { deposit }), shieldInNoir(id)
//   receipt(bagId), pocketReceipt()        → JSON-able evidence (no secrets)
//   exportBagKey(bagId)                    → { address, privateKey, path }
//   onUpdate(fn)                           → unsubscribe               (background follow-up changed something)
//   status()                               → { pocket, zec, near, bag, venues, cashout, nym }  each 'live'|'sim'|'planned'
//
// `delay` is one of 'off' | 'short' (1–5 min) | 'long' (5–30 min); `split` is 1..3 (number of bags).

/** Pure: map server config + URL query to a bridge mode. */
export function pickMode(cfg, search = '') {
  const q = new URLSearchParams(search);
  if (q.has('demo') || q.has('sim')) return 'sim';
  if (!cfg) return 'live-public';
  const m = String(cfg.mode || '').toLowerCase();
  if (m === 'sim') return 'sim';
  if (m === 'confidential' || m === 'live-confidential') return 'live-confidential';
  return 'live-public';
}

async function fetchConfig() {
  if (typeof fetch !== 'function' || typeof location === 'undefined') return null;
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 3500);
    try {
      const r = await fetch('/api/config', { signal: ctl.signal, headers: { accept: 'application/json' } });
      return r.ok ? await r.json() : null;
    } finally { clearTimeout(t); }
  } catch { return null; }
}

const search = typeof location !== 'undefined' ? location.search : '';
const rawConfig = /[?&](demo|sim)\b/.test(search) ? null : await fetchConfig();
export const mode = pickMode(rawConfig, search);
export const config = Object.freeze({
  reachable: !!rawConfig,
  routerAddress: rawConfig?.routerAddress || null,
  appFeeBps: Number.isInteger(rawConfig?.appFeeBps) ? rawConfig.appFeeBps : 0,
  chainId: rawConfig?.chainId || 56,
  x: rawConfig?.x || null, github: rawConfig?.github || null,
});

// Only the app page loads the engine (ethers is ~520 KB); /how and /threat-model just need status().
const onApp = typeof document === 'undefined' || document.body?.classList.contains('app') || /^\/app\b/.test(location.pathname);
let impl = null;
if (mode === 'sim') impl = await import('./bridge/sim.js');
else if (onApp) impl = (await import('./bridge/live.js')).createLive({ mode, config: rawConfig || {} });

const LIVE_STATUS = { pocket: 'live', zec: 'live', near: mode === 'live-confidential' ? 'live' : 'planned', bag: 'live', venues: 'live', cashout: 'live', nym: 'planned' };
export function status() { return impl ? impl.status() : LIVE_STATUS; }

const need = () => { if (!impl) throw new Error('The engine is only loaded on /app.'); return impl; };
const call = (name) => (...a) => need()[name](...a);

export const hasPocket = () => (impl ? impl.hasPocket() : false);
export const isUnlocked = () => (impl ? impl.isUnlocked() : false);
export const hasVault = () => (impl ? impl.hasVault() : false);
export const lastDeposit = () => (impl ? impl.lastDeposit() : null);
export const warnings = () => impl?.warnings || {};
export const createPocket = call('createPocket');
export const confirmBackup = call('confirmBackup');
export const loadPocket = call('loadPocket');
export const unlock = call('unlock');
export const lock = call('lock');
export const forgetPocket = call('forgetPocket');
export const rememberOnDevice = call('rememberOnDevice');
export const forgetVault = call('forgetVault');
export const rescan = call('rescan');
export const getBalance = call('getBalance');
export const deposit = call('deposit');
export const readCoin = call('readCoin');
export const quoteBuy = call('quoteBuy');
export const buy = call('buy');
export const listBags = call('listBags');
export const listDeposits = call('listDeposits');
export const sell = call('sell');
export const returnBag = call('returnBag');
export const cashOut = call('cashOut');
export const noirInfo = call('noirInfo');
export const connectNoir = call('connectNoir');
export const payWithNoir = call('payWithNoir');
export const shieldInNoir = call('shieldInNoir');
export const receipt = call('receipt');
export const pocketReceipt = call('pocketReceipt');
export const exportBagKey = call('exportBagKey');
export const qr = call('qr');
export const onUpdate = (fn) => (impl ? impl.onUpdate(fn) : () => {});

export const bridge = { mode, config, status, hasPocket, isUnlocked, hasVault, lastDeposit, createPocket, confirmBackup, loadPocket, unlock, lock, forgetPocket, rememberOnDevice, forgetVault, rescan, getBalance, deposit, readCoin, quoteBuy, buy, listBags, listDeposits, sell, returnBag, cashOut, noirInfo, connectNoir, payWithNoir, shieldInNoir, receipt, pocketReceipt, exportBagKey, qr, onUpdate };
export default bridge;
