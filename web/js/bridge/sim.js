// notrail SIMULATION bridge (kept for /app?demo and the film). Balances, bags, prices and hashes are made up and
// kept in localStorage; the UI shows a visible "Simulated" tag whenever this module is in use.
// Same function shapes as ./live.js (see ../engine-bridge.js header).
import { qrSvg } from './qr.js';

const KEY = 'notrail-sim-v1';
const PRICES = { BNB: 640, ZEC: 52, USDT: 1, USDC: 1, ETH: 3400, SOL: 190 }; // simulated USD prices
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const hex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');
const fakeHash = () => '0x' + hex(32);
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; } };
const save = (s) => localStorage.setItem(KEY, JSON.stringify(s));
const need = () => { const s = load(); if (!s?.pocket) throw new Error('No pocket on this device yet.'); return s; };

export const mode = 'sim';

export function status() {
  return { pocket: 'sim', zec: 'sim', near: 'sim', bag: 'sim', venues: 'sim', cashout: 'sim', nym: 'planned' };
}

export function hasPocket() { return !!load()?.pocket; }

export async function createPocket() {
  const secret = hex(32);
  const created = new Date().toISOString();
  const backup = {
    app: 'notrail', kind: 'pocket-key', version: 1, created, secret,
    note: 'SIMULATED key from the notrail preview. It controls no real funds.',
  };
  const s = { pocket: { id: secret.slice(0, 8), created }, assets: { BNB: 0 }, bags: [], lastDeposit: null };
  save(s);
  return { backupJson: JSON.stringify(backup, null, 2), fileName: `notrail-key-${secret.slice(0, 4)}.json` };
}

export async function loadPocket(json) {
  let o;
  try { o = typeof json === 'string' ? JSON.parse(json) : json; } catch { throw new Error('That file is not a notrail key file.'); }
  if (o?.app !== 'notrail' || o?.kind !== 'pocket-key' || !/^[0-9a-f]{64}$/.test(o?.secret || '')) throw new Error('That file is not a notrail key file.');
  const s = load();
  if (s?.pocket?.id === o.secret.slice(0, 8)) return { ok: true };
  save({ pocket: { id: o.secret.slice(0, 8), created: o.created }, assets: { BNB: 0 }, bags: [], lastDeposit: null });
  return { ok: true };
}

export function forgetPocket() { localStorage.removeItem(KEY); }

export async function getBalance() {
  const s = need();
  const assets = Object.entries(s.assets).map(([symbol, amount]) => ({ symbol, amount, usd: amount * (PRICES[symbol] || 0) }));
  return { assets, totalUsd: assets.reduce((a, b) => a + b.usd, 0) };
}

export async function deposit({ from, asset, amount }) {
  const s = need();
  amount = Number(amount);
  if (!(amount > 0)) throw new Error('Enter an amount.');
  const sym = from === 'zec' ? 'ZEC' : from === 'bnb' ? 'BNB' : (asset || 'USDT');
  const usd = amount * (PRICES[sym] || 1);
  const bnb = (usd / PRICES.BNB) * 0.997; // simulated 0.3% swap cost
  await wait(500);
  s.assets.BNB = +(s.assets.BNB + bnb).toFixed(6);
  s.lastDeposit = { bnb, at: Date.now() };
  save(s);
  const depositAddress = from === 'zec' ? 't1' + hex(17).slice(0, 33) : '0x' + hex(20);
  const steps = from === 'zec'
    ? [
      { label: 'Send from NoirWallet', detail: `${amount} ZEC from your shielded balance`, state: 'done' },
      { label: 'NEAR Intents swaps it', detail: `ZEC → ${bnb.toFixed(4)} BNB`, state: 'done' },
      { label: 'Lands in your pocket', detail: 'Confidential balance, only you see it', state: 'done' },
    ]
    : [
      { label: `Send ${sym} to the deposit address`, detail: `${amount} ${sym} on ${from === 'bnb' ? 'BNB Chain' : 'its own chain'}`, state: 'done' },
      { label: 'NEAR Intents swaps it', detail: `${sym} → ${bnb.toFixed(4)} BNB`, state: 'done' },
      { label: 'Lands in your pocket', detail: 'Confidential balance, only you see it', state: 'done' },
    ];
  return { steps, depositAddress, chain: from === 'zec' ? 'zcash' : from === 'bnb' ? 'bsc' : 'other', creditedBnb: bnb };
}

const NAMES = [['Noodle', 'NOODLE'], ['Pudding', 'PUD'], ['Tiny Frog', 'TFROG'], ['Moon Mochi', 'MOCHI'], ['Cheems Coin', 'CHMS'], ['Sock', 'SOCK'], ['Bao', 'BAO'], ['Pigeon', 'COO']];
export async function readCoin(address) {
  address = String(address || '').trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error('That doesn’t look like a BNB Chain token address (0x + 40 characters).');
  await wait(350);
  const h = parseInt(address.slice(2, 10), 16);
  const [name, symbol] = NAMES[h % NAMES.length];
  const venue = ['four.meme', 'flap.sh', 'PancakeSwap'][(h >> 3) % 3];
  const mcapUsd = 8000 + (h % 900) * 1100;
  const priceUsd = mcapUsd / 1e9;
  return { address, name, symbol, venue, priceUsd, mcapUsd, image: null };
}

export async function buy({ token, bnbAmount, delay = 'off', split = 1 }) {
  const s = need();
  bnbAmount = Number(bnbAmount);
  if (!(bnbAmount > 0)) throw new Error('Enter an amount.');
  const gas = 0.0006 * split;
  if (bnbAmount + gas > s.assets.BNB + 1e-9) throw new Error('Not enough BNB in your pocket (buy + gas).');
  const coin = await readCoin(token);
  await wait(700);
  const bags = [], txs = [];
  let left = bnbAmount;
  for (let i = 0; i < split; i++) {
    const part = i === split - 1 ? left : +(bnbAmount / split * (0.85 + Math.random() * 0.3)).toFixed(5);
    left = +(left - part).toFixed(6);
    const bag = {
      id: hex(4), address: '0x' + hex(20), token: coin.address, symbol: coin.symbol, name: coin.name, venue: coin.venue,
      tokens: (part * PRICES.BNB) / coin.priceUsd, costBnb: part, buyPrice: coin.priceUsd, createdAt: Date.now(), delay,
    };
    bags.push(bag);
    txs.push({ kind: 'fund', chain: 'near', hash: fakeHash(), url: null, bag: bag.id, sim: true });
    txs.push({ kind: 'buy', chain: 'bsc', hash: fakeHash(), url: null, bag: bag.id, sim: true });
  }
  s.assets.BNB = +(s.assets.BNB - bnbAmount - gas).toFixed(6);
  s.bags.unshift(...bags);
  save(s);
  return { bag: bags[0], bags, txs };
}

// simulated price drift so bags feel alive: deterministic per bag + time
function drift(bag) {
  const t = (Date.now() - bag.createdAt) / 60000; // minutes
  const seed = parseInt(bag.id, 16) % 1000 / 1000;
  return 1 + 0.35 * Math.sin(t / 3 + seed * 6) * Math.min(1, t / 2) + (seed - 0.4) * 0.5 * Math.min(1, t / 5);
}
export async function listBags() {
  const s = need();
  return s.bags.filter((b) => b.tokens > 0).map((b) => {
    const valueBnb = (b.tokens * b.buyPrice * drift(b)) / PRICES.BNB;
    return { ...b, valueBnb, valueUsd: valueBnb * PRICES.BNB, state: 'holding', stateLabel: 'holding', canSell: true, canExit: false, idleBnb: 0, route: 'direct', evidence: 0 };
  });
}

export async function sell({ bag, percent = 100 }) {
  const s = need();
  const id = typeof bag === 'string' ? bag : bag.id;
  const b = s.bags.find((x) => x.id === id);
  if (!b) throw new Error('Bag not found.');
  await wait(700);
  const share = Math.max(0, Math.min(100, percent)) / 100;
  const valueBnb = (b.tokens * b.buyPrice * drift(b)) / PRICES.BNB;
  const bnbBack = +(valueBnb * share * 0.99).toFixed(6);
  b.tokens = share >= 1 ? 0 : b.tokens * (1 - share);
  b.costBnb = share >= 1 ? 0 : b.costBnb * (1 - share);
  s.assets.BNB = +(s.assets.BNB + bnbBack).toFixed(6);
  save(s);
  return { bnbBack, txs: [{ kind: 'sell', chain: 'bsc', hash: fakeHash(), sim: true }, { kind: 'return', chain: 'near', hash: fakeHash(), sim: true }] };
}

export async function cashOut({ to, address, amount }) {
  const s = need();
  amount = Number(amount);
  if (!(amount > 0)) throw new Error('Enter an amount.');
  if (amount > s.assets.BNB + 1e-9) throw new Error('That’s more than your pocket holds.');
  if (to === 'address' && !/^(0x[0-9a-fA-F]{40}|t1[0-9A-Za-z]{33}|[1-9A-HJ-NP-Za-km-z]{32,44})$/.test(String(address || '').trim())) throw new Error('Check the address.');
  await wait(700);
  s.assets.BNB = +(s.assets.BNB - amount).toFixed(6);
  save(s);
  const zec = (amount * PRICES.BNB) / PRICES.ZEC * 0.997;
  const steps = to === 'zec'
    ? [
      { label: 'Pocket pays out', detail: `${amount} BNB → ${zec.toFixed(3)} ZEC via NEAR Intents`, state: 'done' },
      { label: 'To a fresh Zcash address', detail: 'A new transparent address from NoirWallet', state: 'done' },
      { label: 'Shield it in NoirWallet', detail: 'One tap in NoirWallet makes it private again', state: 'todo' },
    ]
    : [
      { label: 'Pocket pays out', detail: `${amount} BNB via NEAR Intents`, state: 'done' },
      { label: 'Sent to your address', detail: String(address).slice(0, 10) + '…', state: 'done' },
    ];
  return { steps, txs: [{ kind: 'payout', chain: to === 'zec' ? 'zcash' : 'bsc', hash: fakeHash(), sim: true }] };
}

export function lastDeposit() { return load()?.lastDeposit || null; }


// ---- additions shared with the live bridge (simulated) ----
export const isUnlocked = () => hasPocket();
export async function confirmBackup() { return { ok: true }; }
export async function unlock() { return { ok: true }; }
export function lock() {}
export const hasVault = () => false;
export async function rememberOnDevice() { throw new Error('Simulated pocket: nothing to remember.'); }
export function forgetVault() {}
export async function quoteBuy({ token, bnbAmount, split = 1 }) {
  const c = await readCoin(token);
  const bnbIn = Number(bnbAmount);
  if (!(bnbIn > 0)) throw new Error('Enter an amount.');
  const gas = 0.00012 * split;
  return { token: c.address, symbol: c.symbol, venue: c.venue, route: 'direct', routerFeeBps: 0, bnbIn, tokensOut: ((bnbIn * PRICES.BNB) / c.priceUsd) * 0.97,
    simulated: true, roundTripLossPct: 5.8, bnbBackIfSoldNow: bnbIn * 0.942, tax: { buyBps: 0, sellBps: 0 }, gasPriceGwei: 0.05, gasReserveBnb: 0.00012, bags: split,
    bagsBnb: bnbIn + gas, bnbUsd: PRICES.BNB, zecUsd: PRICES.ZEC, funding: { asset: 'BNB', amountIn: bnbIn + gas, usd: (bnbIn + gas) * PRICES.BNB, perBag: [], timeEstimate: 0 },
    warnings: [], pairingWarning: null, sim: true };
}
export async function returnBag() { throw new Error('Simulated bags send their BNB back to the pocket when sold.'); }
export async function noirInfo() { return { installed: false, connected: false, transparent: null, version: null, installUrl: 'https://chromewebstore.google.com/detail/noir-wallet/mfoghjbpfanobmnoemoepenjjcmfpmdn', sim: true }; }
export async function connectNoir() { throw new Error('Simulated mode does not talk to NoirWallet.'); }
export async function payWithNoir() { throw new Error('Simulated mode does not talk to NoirWallet.'); }
export async function shieldInNoir() { throw new Error('Simulated mode does not talk to NoirWallet.'); }
export function listDeposits() { return { deposits: [], cashouts: [] }; }
export function receipt(id) {
  const b = need().bags.find((x) => x.id === id);
  if (!b) throw new Error('Bag not found.');
  return { app: 'notrail', kind: 'bag-receipt', v: 1, mode: 'sim', simulated: true, bag: { address: b.address }, coin: { token: b.token, symbol: b.symbol, venue: b.venue },
    events: [{ step: 'simulated', note: 'SIMULATED preview: these hashes and addresses are made up and exist on no chain.' }] };
}
export function pocketReceipt() { return { app: 'notrail', kind: 'pocket-receipt', mode: 'sim', simulated: true }; }
export function exportBagKey() { throw new Error('Simulated bags have no real key.'); }
export function onUpdate() { return () => {}; }
export const qr = (t) => qrSvg(t);
export async function rescan() { return 0; }
export const warnings = {};
