// notrail engine — NEAR Intents 1Click client (confidential pocket + public fallback).
//
// Docs: https://docs.near-intents.org/integration/distribution-channels/1click-api/quickstart/confidential-swaps.md
//       https://docs.near-intents.org/integration/distribution-channels/1click-api/quickstart/signed-intent-execution.md
//       https://docs.near-intents.org/api-reference/user-auth/authenticate-user-with-signed-data.md
//       OpenAPI https://1click.chaindefuser.com/docs/v0/openapi.yaml
//
// In the browser `base` is our own proxy (`/api/1click`), which adds the partner X-API-Key server-side
// (engine/server-proxy.mjs). The key never ships to the browser. In node tests `base` may be the upstream URL.
//
// Pocket = an Intents account whose id is the lowercase EVM address of the pocket signer (keys.mjs).
// It signs with standard "erc191" (personal_sign). No add_public_key / registration is needed for an EVM
// implicit account (docs table "Ethereum | erc191 | the address, lowercase").

import { ethers } from './deps.mjs';

export const UPSTREAM = 'https://1click.chaindefuser.com';
export const ASSET = Object.freeze({
  ZEC: 'nep141:zec.omft.near',   // 8 decimals, chain zec (transparent addresses only)
  BNB: 'nep141:bnb.omdep.near',  // 18 decimals, native BNB on BSC
  USDT_BSC: 'nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near',
  USDC_BSC: 'nep141:bnb-0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d.omdep.near',
});
export const DECIMALS = Object.freeze({ [ASSET.ZEC]: 8, [ASSET.BNB]: 18, [ASSET.USDT_BSC]: 18, [ASSET.USDC_BSC]: 18 });
export const TREASURY = '0x9aa65d42656459cdc22243c194d9efcf84d62940';
export const REFERRAL = 'notrail';
// Measured 2026-12-22 (RESEARCH.md §1): ZEC bridge minimum 132000 zats (0.00132 ZEC), ZEC withdraw fee 32000 zats,
// BNB withdraw fee ≈ 0.0000225 BNB; estimates ZEC-origin 460 s, BNB-origin 152 s.
export const LIMITS = Object.freeze({ zecMinZats: 132000n, zecWithdrawFeeZats: 32000n, bnbWithdrawFeeWei: 22541306945654n });

// ---------- tiny utils ----------

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b) break; s = '1' + s; }
  return s;
}

export function isTransparentZecAddress(a) {
  // t1 (P2PKH) / t3 (P2SH), base58check. Full checksum check is done by 1Click ("refundTo is not valid").
  return /^t[13][1-9A-HJ-NP-Za-km-z]{33}$/.test(String(a || ''));
}

const iso = (msFromNow) => new Date(Date.now() + msFromNow).toISOString();

// ---------- HTTP client ----------

// `base`: partner routes (quote/status/generate-intent/submit-intent/deposit) — our proxy in the browser.
// `directBase`: keyless routes (tokens, auth, account balances) — straight to 1Click (CORS is open, verified
// 2026-12-22), so our server never sees the user's session token. Set directBase = base to route all via the proxy.
export function createOneClick({ base = '/api/1click', directBase = UPSTREAM, fetchImpl = globalThis.fetch, apiKey, timeoutMs = 20000 } = {}) {
  if (apiKey && typeof window !== 'undefined') throw new Error('Never pass the partner API key in the browser; use the server proxy');
  async function req(method, path, { body, query, bearer, direct } = {}) {
    const root = direct ? directBase : base;
    const url = new URL(root.replace(/\/$/, '') + path, typeof location !== 'undefined' ? location.href : UPSTREAM);
    if (query) for (const [k, v] of Object.entries(query)) if (v != null) url.searchParams.set(k, v);
    const headers = { accept: 'application/json' };
    if (body) headers['content-type'] = 'application/json';
    if (apiKey && !bearer && !direct) headers['x-api-key'] = apiKey;
    if (bearer) headers.authorization = 'Bearer ' + bearer;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    let r;
    try { r = await fetchImpl(url.toString(), { method, headers, body: body ? JSON.stringify(body) : undefined, signal: ctl.signal }); }
    finally { clearTimeout(t); }
    const text = await r.text();
    let json; try { json = JSON.parse(text); } catch { json = { message: text }; }
    if (!r.ok) {
      const e = new Error(json.message || `1Click ${r.status}`);
      e.status = r.status; e.body = json;
      if (r.status === 401 && /confidential/i.test(json.message || '')) e.code = 'NEEDS_PARTNER_KEY';
      throw e;
    }
    return json;
  }
  return {
    tokens: () => req('GET', '/v0/tokens', { direct: true }),
    quote: (q) => req('POST', '/v0/quote', { body: q }),
    status: (depositAddress, depositMemo) => req('GET', '/v0/status', { query: { depositAddress, depositMemo } }),
    submitDeposit: (txHash, depositAddress, memo) => req('POST', '/v0/deposit/submit', { body: { txHash, depositAddress, memo } }),
    generateIntent: ({ depositAddress, signerId, standard = 'erc191' }) => req('POST', '/v0/generate-intent', { body: { type: 'swap_transfer', standard, signerId, depositAddress } }),
    submitIntent: (signedData) => req('POST', '/v0/submit-intent', { body: { type: 'swap_transfer', signedData } }),
    authenticate: (signedData) => req('POST', '/v0/auth/authenticate', { body: { signedData }, direct: true }),
    refresh: (refreshToken) => req('POST', '/v0/auth/refresh', { body: { refreshToken }, direct: true }),
    balances: (accessToken, tokenIds) => req('GET', '/v0/account/balances', { bearer: accessToken, direct: true, query: tokenIds ? { tokenIds: tokenIds.join(',') } : undefined }),
  };
}

// ---------- quote builders (one per leg of the notrail flow) ----------

function baseQuote({ dry, swapType = 'EXACT_INPUT', slippageBps = 100, deadlineMs = 60 * 60e3, appFeeBps = 0 }) {
  const q = { dry: !!dry, swapType, slippageTolerance: slippageBps, deadline: iso(deadlineMs), referral: REFERRAL };
  if (appFeeBps > 0) q.appFees = [{ recipient: TREASURY, fee: appFeeBps }];
  return q;
}

/** Leg A — add money: any chain → the pocket's confidential balance (one on-chain deposit, no signature). */
export function qDepositToPocket({ originAsset, amount, refundTo, account, holdAsset = ASSET.BNB, ...o }) {
  return { ...baseQuote({ deadlineMs: 3 * 60 * 60e3, ...o }), originAsset, depositType: 'ORIGIN_CHAIN', destinationAsset: holdAsset, amount: String(amount), refundTo, refundType: 'ORIGIN_CHAIN', recipient: account, recipientType: 'CONFIDENTIAL_INTENTS' };
}

/** Leg B — fund a bag: confidential balance → exact BNB on a fresh BSC address (signed intent). */
export function qFundBag({ account, bag, bnbOut, fromAsset = ASSET.BNB, ...o }) {
  return { ...baseQuote({ swapType: 'EXACT_OUTPUT', ...o }), originAsset: fromAsset, depositType: 'CONFIDENTIAL_INTENTS', destinationAsset: ASSET.BNB, amount: String(bnbOut), refundTo: account, refundType: 'CONFIDENTIAL_INTENTS', recipient: bag, recipientType: 'DESTINATION_CHAIN' };
}

/** Leg C — bag back to pocket: BNB from the bag → confidential balance (bag sends BNB to the deposit address). */
export function qBagToPocket({ account, bag, amount, holdAsset = ASSET.BNB, ...o }) {
  return { ...baseQuote(o), originAsset: ASSET.BNB, depositType: 'ORIGIN_CHAIN', destinationAsset: holdAsset, amount: String(amount), refundTo: bag, refundType: 'ORIGIN_CHAIN', recipient: account, recipientType: 'CONFIDENTIAL_INTENTS' };
}

/** Leg D — cash out: confidential balance → ZEC on a transparent address (NoirWallet then shields it) or any address. */
export function qCashOut({ account, amount, destinationAsset = ASSET.ZEC, recipient, fromAsset = ASSET.BNB, ...o }) {
  if (destinationAsset === ASSET.ZEC && !isTransparentZecAddress(recipient)) throw new Error('ZEC payouts need a transparent t-address (1Click supports Zcash transparent only)');
  return { ...baseQuote(o), originAsset: fromAsset, depositType: 'CONFIDENTIAL_INTENTS', destinationAsset, amount: String(amount), refundTo: account, refundType: 'CONFIDENTIAL_INTENTS', recipient, recipientType: 'DESTINATION_CHAIN' };
}

/** Fallback — one foreign-to-foreign swap with confidentiality:"basic" (deposit and payout stay public and pairable). */
export function qDirectBasic({ originAsset, amount, refundTo, destinationAsset, recipient, confidentiality = 'basic', ...o }) {
  return { ...baseQuote(o), originAsset, depositType: 'ORIGIN_CHAIN', destinationAsset, amount: String(amount), refundTo, refundType: 'ORIGIN_CHAIN', recipient, recipientType: 'DESTINATION_CHAIN', ...(confidentiality ? { confidentiality } : {}) };
}

// ---------- signing (erc191, pocket signer) ----------

/** personal_sign the exact payload string, encode as `secp256k1:<base58(r||s||v)>` with v ∈ {0,1}. */
export async function signErc191(wallet, payload) {
  if (typeof payload !== 'string') throw new Error('erc191 payload must be the exact string from 1Click');
  const sig = ethers.getBytes(await wallet.signMessage(payload));
  if (sig.length !== 65) throw new Error('Unexpected signature length');
  if (sig[64] >= 27) sig[64] -= 27;
  return 'secp256k1:' + base58(sig);
}

/** Sign what /v0/generate-intent returned, unchanged, and shape it as the MultiPayload for /v0/submit-intent. */
export async function signGeneratedIntent(wallet, intent) {
  if (!intent || intent.standard !== 'erc191') throw new Error('Expected an erc191 intent from generate-intent');
  const p = JSON.parse(intent.payload);
  if (String(p.signer_id).toLowerCase() !== wallet.address.toLowerCase()) throw new Error('Intent is for a different signer');
  return { standard: 'erc191', payload: intent.payload, signature: await signErc191(wallet, intent.payload) };
}

/** What the user is about to sign, in plain words (for the confirm screen). */
export function describeIntent(intent) {
  const p = JSON.parse(intent.payload);
  return (p.intents || []).map((i) => {
    if (i.intent === 'transfer') return { kind: 'transfer', to: i.receiver_id, tokens: i.tokens };
    if (i.intent === 'token_diff') return { kind: 'swap', diff: i.diff };
    return { kind: i.intent, raw: i };
  }).concat([{ kind: 'meta', signer: p.signer_id, deadline: p.deadline, contract: p.verifying_contract }]);
}

// ---------- User-Session (read the confidential balance) ----------

// Live 2026-12-22: intents.near current_salt = "252812b3" (NEAR RPC call_function current_salt). The auth nonce is
// base64( 56 28 f6 c6 | 00 | salt(4) | deadline u64 LE ns | startTime u64 LE ns | 7 random bytes ). A stale salt or a
// start time > 5 min off is refused. (Layout: @defuse-protocol/intents-sdk VersionedNonceBuilder.)
export const NEAR_RPC = 'https://rpc.mainnet.near.org';
const MAGIC = [0x56, 0x28, 0xf6, 0xc6];

export async function fetchIntentsSalt({ fetchImpl = globalThis.fetch, rpc = NEAR_RPC } = {}) {
  const r = await fetchImpl(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'query', params: { request_type: 'call_function', finality: 'optimistic', account_id: 'intents.near', method_name: 'current_salt', args_base64: 'e30=' } }) });
  const j = await r.json();
  if (j.error || !j.result) throw new Error('Could not read intents.near salt');
  return JSON.parse(new TextDecoder().decode(new Uint8Array(j.result.result)));
}

export function versionedNonce(saltHex, deadline, now = new Date()) {
  const salt = ethers.getBytes('0x' + saltHex.replace(/^0x/, ''));
  if (salt.length !== 4) throw new Error('salt must be 4 bytes');
  const out = new Uint8Array(32);
  out.set(MAGIC, 0); out[4] = 0; out.set(salt, 5);
  const dv = new DataView(out.buffer);
  dv.setBigUint64(9, BigInt(deadline.getTime()) * 1000000n, true);
  dv.setBigUint64(17, BigInt(now.getTime()) * 1000000n, true);
  const rnd = new Uint8Array(7); globalThis.crypto.getRandomValues(rnd); out.set(rnd, 25);
  let bin = ''; for (const b of out) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** Sign the empty "intents: []" ownership proof and exchange it for a User-Session token. */
export async function openSession(client, wallet, { salt, fetchImpl } = {}) {
  salt = salt || await fetchIntentsSalt({ fetchImpl });
  const deadline = new Date(Date.now() + 120e3);
  const payload = JSON.stringify({ signer_id: wallet.address.toLowerCase(), verifying_contract: 'intents.near', deadline: deadline.toISOString(), nonce: versionedNonce(salt, deadline), intents: [] });
  const res = await client.authenticate({ standard: 'erc191', payload, signature: await signErc191(wallet, payload) });
  return { ...res, obtainedAt: Date.now() };
}

/** Pocket balance as { assetId: bigint } (source "private" = intents.far). */
export async function pocketBalances(client, session, tokenIds) {
  const r = await client.balances(session.accessToken, tokenIds);
  const out = {};
  for (const b of r.balances || []) out[b.tokenId] = (out[b.tokenId] || 0n) + BigInt(b.available);
  return out;
}

// ---------- status ----------

export const TERMINAL = new Set(['SUCCESS', 'REFUNDED', 'FAILED']);

export async function waitStatus(client, depositAddress, { depositMemo, everyMs = 5000, timeoutMs = 45 * 60e3, onUpdate } = {}) {
  const end = Date.now() + timeoutMs;
  let last;
  while (Date.now() < end) {
    try {
      last = await client.status(depositAddress, depositMemo);
      onUpdate && onUpdate(last);
      if (TERMINAL.has(last.status)) return last;
    } catch (e) { if (e.status !== 404) throw e; }
    await new Promise((r) => setTimeout(r, everyMs));
  }
  const e = new Error('Still waiting for 1Click'); e.last = last; throw e;
}

/** Evidence links for /docs/verify. */
export function evidence(status) {
  const d = status?.swapDetails || {};
  return {
    intentHashes: d.intentHashes || [],
    nearTx: (d.nearTxHashes || []).map((h) => ({ hash: h, url: `https://nearblocks.io/txns/${h}` })),
    origin: d.originChainTxHashes || [],
    destination: d.destinationChainTxHashes || [],
    explorer: status?.quoteResponse?.quote?.depositAddress ? `https://explorer.near-intents.org/?search=${encodeURIComponent(status.quoteResponse.quote.depositAddress)}` : null,
  };
}

export const units = {
  toBase: (amount, decimals) => ethers.parseUnits(String(amount), decimals),
  fromBase: (amount, decimals) => ethers.formatUnits(BigInt(amount), decimals),
};
