// notrail engine — NoirWallet (Zcash) bridge. Zero dependencies.
//
// Talks to the injected provider `window.noirwallet.zcash` with the same JSON-RPC methods the official
// adapter uses. Source of truth (read from the published packages, not the README):
//   @rhea-finance/zcash-wallet-adapter 0.2.13  dist/wallets/noir-wallet/NoirZcashWalletAdapter.js
//   @noir-wallet/sdk 2.2.0                     dist/chains/zcash/index.js
// Extension: Chrome Web Store "Noir Wallet" id mfoghjbpfanobmnoemoepenjjcmfpmdn (v2.3.0, 2026-12-21, 30K users).
//
// Methods used: zcash_requestAccounts, zcash_getAccounts, zcash_getAddresses, zcash_getBalance,
// zcash_getMaxTransfer, zcash_sendTransaction, zcash_shieldFunds, zcash_getTransactionHistory, zcash_disconnect.
// Amounts are DECIMAL ZEC strings with ≤ 8 decimals (adapter validation), not zatoshis.

export const INSTALL_URL = 'https://chromewebstore.google.com/detail/noir-wallet/mfoghjbpfanobmnoemoepenjjcmfpmdn';
const INITIALIZED_EVENT = 'noirwallet#initialized';

export class NoirError extends Error {
  constructor(code, message, cause) { super(message); this.code = code; this.cause = cause; }
}

function getInjected(win) {
  const w = win?.noirwallet;
  return w && w.isNoirWallet && w.zcash ? w : null;
}

/** Wait up to `timeoutMs` for the extension to inject itself. Resolves to the provider or null. */
export function detectNoir({ win = globalThis.window, timeoutMs = 3000 } = {}) {
  const now = getInjected(win);
  if (now) return Promise.resolve(now.zcash);
  if (!win || typeof win.addEventListener !== 'function') return Promise.resolve(null);
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (done) return; done = true; clearTimeout(t); win.removeEventListener(INITIALIZED_EVENT, finish); resolve(getInjected(win)?.zcash ?? null); };
    const t = setTimeout(finish, timeoutMs);
    win.addEventListener(INITIALIZED_EVENT, finish, { once: true });
  });
}

export function zatsToZec(zats) {
  const z = BigInt(zats); if (z < 0n) throw new Error('negative');
  const s = z.toString().padStart(9, '0');
  return (s.slice(0, -8) + '.' + s.slice(-8)).replace(/\.?0+$/, '') || '0';
}

export function zecToZats(zec) {
  const m = /^(\d+)(?:\.(\d{1,8}))?$/.exec(String(zec).trim());
  if (!m) throw new Error('ZEC amount must be a decimal with at most 8 places');
  return BigInt(m[1]) * 100000000n + BigInt((m[2] || '').padEnd(8, '0'));
}

function mapError(e, fallback) {
  const code = e?.code;
  // codes as normalized by the adapter's core/errors.js: 4001|5000 rejected, -32002 pending, 4200|-32601 unsupported, 4100 unauthorized
  if (code === 4001 || code === 5000) return new NoirError('REJECTED', 'You declined in NoirWallet.', e);
  if (code === -32002) return new NoirError('PENDING', 'NoirWallet already has a request open. Finish it in the extension.', e);
  if (code === 4100) return new NoirError('UNAUTHORIZED', 'NoirWallet has not authorized this site. Connect again.', e);
  if (code === 4200 || code === -32601) return new NoirError('UNSUPPORTED', 'This NoirWallet version does not support that action. Update the extension.', e);
  return new NoirError('PROVIDER', e?.message || fallback, e);
}

/**
 * Create a bridge. All calls throw NoirError with a plain-words message:
 *   NOT_INSTALLED (show INSTALL_URL), REJECTED, PENDING, UNAUTHORIZED, UNSUPPORTED, BAD_INPUT, PROVIDER.
 */
export function createNoir({ provider, win = globalThis.window, timeoutMs = 3000 } = {}) {
  let p = provider || null;
  let connection = null;

  async function need() {
    if (!p) p = await detectNoir({ win, timeoutMs });
    if (!p) throw new NoirError('NOT_INSTALLED', 'NoirWallet is not installed. Add it from the Chrome Web Store, then reload.');
    return p;
  }
  async function rpc(method, params) {
    const prov = await need();
    try { return await prov.request(params ? { method, params } : { method }); } catch (e) { throw mapError(e, `NoirWallet request failed: ${method}`); }
  }
  const norm = (raw) => {
    if (!raw || typeof raw.transparent !== 'string' || typeof raw.shielded !== 'string') throw new NoirError('PROVIDER', 'NoirWallet returned no addresses');
    return { transparent: raw.transparent, shielded: raw.shielded, accounts: Array.isArray(raw.accounts) ? raw.accounts : [] };
  };

  return {
    INSTALL_URL,
    async isInstalled() { return !!(p || (p = await detectNoir({ win, timeoutMs }))); },
    extensionVersion() { return getInjected(win)?.version ?? null; },
    /** Opens NoirWallet's approval window (silent=true never opens a window: restore after reload). */
    async connect({ silent = false } = {}) {
      const raw = await rpc(silent ? 'zcash_getAccounts' : 'zcash_requestAccounts');
      if (!raw) { connection = null; if (silent) return null; throw new NoirError('UNAUTHORIZED', 'NoirWallet did not connect.'); }
      connection = norm(raw);
      return connection;
    },
    get connection() { return connection; },
    async addresses() { return norm(await rpc('zcash_getAddresses')); },
    /** { transparent, shielded, total?, spendable?, available? } as decimal ZEC strings. */
    async balance() { return rpc('zcash_getBalance', []); },
    async maxTransfer({ to, fundingSource = 'shielded', feeTier = 'standard' }) { return rpc('zcash_getMaxTransfer', [{ to, fundingSource, feeTier }]); },
    /**
     * Pay a 1Click ZEC deposit address from the SHIELDED balance. NoirWallet builds, proves, signs and broadcasts.
     * `to` must be the t-address from the quote (1Click: Zcash transparent only). Returns the Zcash txid.
     * No memo: memos only reach shielded recipients.
     */
    async payFromShielded({ to, amountZats }) {
      if (!/^t[13][1-9A-HJ-NP-Za-km-z]{33}$/.test(String(to))) throw new NoirError('BAD_INPUT', 'Deposit address must be a transparent ZEC address');
      const amount = zatsToZec(amountZats);
      if (zecToZats(amount) !== BigInt(amountZats)) throw new NoirError('BAD_INPUT', 'Amount precision lost');
      if (BigInt(amountZats) <= 0n) throw new NoirError('BAD_INPUT', 'Amount must be above zero');
      return rpc('zcash_sendTransaction', [{ to, amount, fundingSource: 'shielded' }]);
    },
    /** Move the wallet's transparent balance into its shielded pool (after a ZEC payout landed on the t-address). */
    async shieldTransparent() { return rpc('zcash_shieldFunds'); },
    async history() { return rpc('zcash_getTransactionHistory'); },
    async disconnect() { try { if (p?.disconnect) await p.disconnect(); else await rpc('zcash_disconnect'); } finally { connection = null; } },
    on(ev, fn) { p?.on?.(ev, fn); },
    off(ev, fn) { p?.removeListener?.(ev, fn); },
  };
}

export const zcashExplorer = { tx: (txid) => `https://mainnet.zcashexplorer.app/transactions/${txid}`, address: (a) => `https://mainnet.zcashexplorer.app/address/${a}` };
