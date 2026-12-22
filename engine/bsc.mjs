// notrail engine — BNB Chain: coin reader, quotes, buy/sell tx builders for a one-time "bag" EOA.
//
// Venues (all verified by eth_call / eth_simulateV1 against mainnet state, see docs/RESEARCH.md §4):
//   four.meme bonding curve  TokenManager 0x5c95…762b, Helper3 0xf251…6034 (quote token must be BNB)
//   flap.sh bonding curve    Portal 0xe2ce…9de0
//   PancakeSwap V2           Router 0x10ED…024E, Factory 0xcA14…0d73, WBNB pair
//   OpenFour (four.meme's modular engine)  Registry 0x912C…Ab94 → Core 0xebe7…27f3 / Tools 0x97DA…E905
//                            buyByBudget / sell with BNB (Core zaps BNB → quote asset when the quote isn't WBNB)
// The bag is a normal public address. Nothing here links it to the user — that is the job of the
// Confidential Intents pocket that funds it. Building and signing happen here; broadcasting is a separate,
// explicit call (`sendRaw`) the UI makes after the user clicks.

import { ethers } from './deps.mjs';

export const CHAIN_ID = 56;
export const ADDR = Object.freeze({
  fourTokenManager: '0x5c952063c7fc8610ffdb798152d69f0b9550762b',
  fourHelper3: '0xf251f83e40a78868fcfa3fa4599dad6494e46034',
  flapPortal: '0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0',
  pancakeRouterV2: '0x10ed43c718714eb63d5aa57b78b54704e256024e',
  pancakeFactoryV2: '0xca143ce32fe78f1f7019d7d551a6402fc5350c73',
  wbnb: '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c',
  multicall3: '0xca11bde05977b3631167028862be2a173976ca11',
  openFourRegistry: '0x912cef0c3ae9ab6eb3ec87cab69371cfb317ab94',
  openFourCore: '0xebe7b6c1089d9f72ad07f34e36d898e44e5e27f3',   // registry.openFourCore() on 2026-12-22
  openFourTools: '0x97da82f56fef1a0b974587a48135fa9da2a4e905',  // registry.openFourTool() on 2026-12-22
  zero: '0x0000000000000000000000000000000000000000',
});

export const DEFAULT_RPCS = ['https://bsc-rpc.publicnode.com', 'https://bsc-mainnet.nodereal.io/v1/64a9df0874fb4a93b9d0a3849de012d3'];

// Gas used, measured with eth_simulateV1 on mainnet state 2026-12-22 (RESEARCH.md §4). Budget uses these × 1.5.
export const GAS = Object.freeze({
  transfer: 21000n,
  approve: 50000n,
  four: { buy: 380000n, sell: 320000n },   // measured 262–367k / 231–317k
  flap: { buy: 380000n, sell: 300000n },   // measured 318–369k / 286k
  pancake: { buy: 200000n, sell: 350000n }, // measured 160–195k / 159–342k (tax tokens swap back on sell)
  openfour: { buy: 1900000n, sell: 1000000n }, // measured 1.71M / 0.91M on a USDT-quoted coin (BNB zap inside Core)
});

const ABI = {
  helper3: new ethers.Interface([
    'function getTokenInfo(address) view returns (uint256 version,address tokenManager,address quote,uint256 lastPrice,uint256 tradingFeeRate,uint256 minTradingFee,uint256 launchTime,uint256 offers,uint256 maxOffers,uint256 funds,uint256 maxFunds,bool liquidityAdded)',
    'function tryBuy(address token,uint256 amount,uint256 funds) view returns (address tokenManager,address quote,uint256 estimatedAmount,uint256 estimatedCost,uint256 estimatedFee,uint256 amountMsgValue,uint256 amountApproval,uint256 amountFunds)',
    'function trySell(address token,uint256 amount) view returns (address tokenManager,address quote,uint256 funds,uint256 fee)',
  ]),
  four: new ethers.Interface([
    'function buyTokenAMAP(address token,uint256 funds,uint256 minAmount) payable',
    'function buyTokenAMAP(address token,address to,uint256 funds,uint256 minAmount) payable',
    'function sellToken(address token,uint256 amount)',
  ]),
  flap: new ethers.Interface([
    'function getTokenV8(address) view returns (uint256 status,uint256 reserve,uint256 circulatingSupply,uint256 price,uint256 tokenVersion,uint256 r,uint256 h,uint256 k,uint256 dexSupplyThresh,address quoteToken,bool nativeToQuoteSwapEnabled,bytes32 extensionID,uint256 buyTaxRate,uint256 sellTaxRate,address pool,uint256 progress,uint256 lpFeeProfile,uint256 dexId)',
    'function quoteExactInput((address inputToken,address outputToken,uint256 inputAmount) params) returns (uint256 outputAmount)',
    'function swapExactInput((address inputToken,address outputToken,uint256 inputAmount,uint256 minOutputAmount,bytes permitData) params) payable returns (uint256 outputAmount)',
  ]),
  router: new ethers.Interface([
    'function getAmountsOut(uint256 amountIn,address[] path) view returns (uint256[] amounts)',
    'function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256 amountOutMin,address[] path,address to,uint256 deadline) payable',
    'function swapExactTokensForETHSupportingFeeOnTransferTokens(uint256 amountIn,uint256 amountOutMin,address[] path,address to,uint256 deadline)',
  ]),
  openfour: new ethers.Interface([
    'function tokens(address) view returns (uint32 version,address creator,uint256 presetId,address token,string name,string symbol,uint256 maxSupply,uint256 saleAmount,uint256 raiseAmount,address quoteAsset,address vault,address curveModule,address tradeModule,address migrateModule,address tokenModule,address customData,uint256 createBlock,bool exists,bool paused,bool antiSniperEnabled)',
    'function phase() view returns (uint8)',
    'function totalRaised() view returns (uint256)',
    'function estimateBuyByBudget(address token,address trader,uint256 maxPayAmount,uint256 options,bytes proof) returns ((uint256 curveQuote,uint256 totalFee,uint256 userPays,uint256 userReceives,uint256 tokenAmount,uint256 executionPrice))',
    'function estimateSell(address token,address trader,uint256 amount,uint256 options,bytes proof) returns ((uint256 curveQuote,uint256 totalFee,uint256 userPays,uint256 userReceives,uint256 tokenAmount,uint256 executionPrice))',
    'function buyByBudget(address token,uint256 maxPayAmount,uint256 minAmountOut,uint256 options,bytes proof) payable',
    'function sell(address token,uint256 amount,uint256 minReceiveAmount,uint256 options,bytes proof)',
  ]),
  factory: new ethers.Interface(['function getPair(address,address) view returns (address)']),
  pair: new ethers.Interface(['function getReserves() view returns (uint112 r0,uint112 r1,uint32 ts)', 'function token0() view returns (address)']),
  erc20: new ethers.Interface([
    'function name() view returns (string)', 'function symbol() view returns (string)', 'function decimals() view returns (uint8)',
    'function totalSupply() view returns (uint256)', 'function balanceOf(address) view returns (uint256)',
    'function allowance(address,address) view returns (uint256)', 'function approve(address,uint256) returns (bool)',
    'function transfer(address,uint256) returns (bool)',
  ]),
  mc3: new ethers.Interface(['function getEthBalance(address) view returns (uint256)']),
};

// ---------- RPC ----------

/** Minimal JSON-RPC client with fallback across URLs. `fetchImpl` lets the UI route through Nym mix-fetch. */
export function createRpc({ urls = DEFAULT_RPCS, fetchImpl = globalThis.fetch, timeoutMs = 12000 } = {}) {
  let id = 0;
  const isNode = typeof window === 'undefined';
  async function one(url, method, params) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const headers = { 'content-type': 'application/json' };
      if (isNode) headers['user-agent'] = 'notrail-engine'; // publicnode refuses requests without a UA
      const r = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }), signal: ctl.signal });
      const j = await r.json();
      if (j.error) { const e = new Error(j.error.message || 'RPC error'); e.rpc = j.error; e.url = url; throw e; }
      return j.result;
    } finally { clearTimeout(t); }
  }
  async function call(method, params = []) {
    let last;
    for (const u of urls) {
      try { return await one(u, method, params); } catch (e) {
        last = e;
        if (e.rpc && e.rpc.code === 3) throw e; // a revert is an answer, not an outage
      }
    }
    throw last;
  }
  return { call, urls };
}

const hex = (n) => '0x' + BigInt(n).toString(16);
const lc = (a) => String(a).toLowerCase();

async function ethCall(rpc, to, data, { from, value, state } = {}) {
  const tx = { to, data };
  if (from) tx.from = from;
  if (value) tx.value = hex(value);
  return rpc.call('eth_call', state ? [tx, 'latest', state] : [tx, 'latest']);
}

async function tryDecode(rpc, iface, fn, to, args, opts) {
  try {
    const raw = await ethCall(rpc, to, iface.encodeFunctionData(fn, args), opts);
    if (!raw || raw === '0x') return null;
    return iface.decodeFunctionResult(fn, raw);
  } catch { return null; }
}

export function isAddress(a) { return /^0x[0-9a-fA-F]{40}$/.test(String(a || '').trim()); }

// ---------- coin reader ----------

/**
 * Read a coin and detect its venue.
 * Returns { token, name, symbol, decimals, totalSupply, venue: 'four'|'flap'|'pancake'|null, priceBnb (float BNB per whole token),
 *           mcapBnb, progress (0..1 on curves), tax {buyBps,sellBps}, pair, raw, unsupported? }.
 */
export async function readCoin(rpc, token) {
  if (!isAddress(token)) throw new Error('That is not a BNB Chain token address');
  token = ethers.getAddress(token.trim());
  const [name, symbol, decimals, totalSupply, four, flap, pairR, of] = await Promise.all([
    tryDecode(rpc, ABI.erc20, 'name', token, []),
    tryDecode(rpc, ABI.erc20, 'symbol', token, []),
    tryDecode(rpc, ABI.erc20, 'decimals', token, []),
    tryDecode(rpc, ABI.erc20, 'totalSupply', token, []),
    tryDecode(rpc, ABI.helper3, 'getTokenInfo', ADDR.fourHelper3, [token]),
    tryDecode(rpc, ABI.flap, 'getTokenV8', ADDR.flapPortal, [token]),
    tryDecode(rpc, ABI.factory, 'getPair', ADDR.pancakeFactoryV2, [token, ADDR.wbnb]),
    tryDecode(rpc, ABI.openfour, 'tokens', ADDR.openFourCore, [token]),
  ]);
  if (!symbol && !totalSupply) throw new Error('No token contract at that address on BNB Chain');
  const dec = decimals ? Number(decimals[0]) : 18;
  const supply = totalSupply ? totalSupply[0] : 0n;
  const coin = { token, name: name?.[0] ?? '', symbol: symbol?.[0] ?? '', decimals: dec, totalSupply: supply.toString(), venue: null, priceBnb: null, mcapBnb: null, progress: null, tax: { buyBps: 0, sellBps: 0 }, pair: null, raw: {} };
  const pair = pairR && lc(pairR[0]) !== ADDR.zero ? pairR[0] : null;

  if (of && of.exists) {
    const phase = await tryDecode(rpc, ABI.openfour, 'phase', of.vault, []);
    const ph = phase ? Number(phase[0]) : -1;
    const quoteIsWbnb = lc(of.quoteAsset) === ADDR.wbnb;
    coin.raw.openfour = { presetId: of.presetId.toString(), quoteAsset: of.quoteAsset, quoteIsWbnb, vault: of.vault, phase: ph, paused: of.paused, antiSniper: of.antiSniperEnabled };
    if (ph === 1 && !of.paused) {
      coin.venue = 'openfour';
      coin.zapOption = quoteIsWbnb ? 0n : 2n; // TRADE_OPTION_ZAP_NATIVE = 1<<1 for non-WBNB quotes
      try {
        const est = await ethCall(rpc, ADDR.openFourTools, ABI.openfour.encodeFunctionData('estimateBuyByBudget', [token, ADDR.zero, 10n ** 15n, coin.zapOption, '0x']));
        const e = ABI.openfour.decodeFunctionResult('estimateBuyByBudget', est)[0];
        if (e.tokenAmount > 0n) coin.priceBnb = 0.001 / Number(ethers.formatUnits(e.tokenAmount, dec));
      } catch { /* price stays null */ }
    } else if (ph !== 3) {
      coin.unsupported = ph === 2 ? 'This OpenFour coin is migrating right now. Try again in a minute.' : 'This OpenFour coin is not tradable now.';
    }
  }
  if (!coin.venue && !coin.unsupported && four && lc(four.tokenManager) !== ADDR.zero) {
    coin.raw.four = { version: four.version.toString(), quote: four.quote, feeBps: Number(four.tradingFeeRate), funds: four.funds.toString(), maxFunds: four.maxFunds.toString(), liquidityAdded: four.liquidityAdded };
    if (!four.liquidityAdded) {
      if (lc(four.quote) !== ADDR.zero) { coin.unsupported = 'This four.meme coin is priced in another token, not BNB. notrail buys BNB-priced coins only.'; }
      coin.venue = 'four';
      coin.priceBnb = Number(ethers.formatEther(four.lastPrice));
      coin.progress = four.maxFunds > 0n ? Number(four.funds * 10000n / four.maxFunds) / 10000 : null;
      coin.tax.buyBps = coin.tax.sellBps = Number(four.tradingFeeRate);
    }
  }
  if (!coin.venue && !coin.unsupported && flap && flap.status !== 0n) {
    coin.raw.flap = { status: Number(flap.status), quoteToken: flap.quoteToken, nativeToQuote: flap.nativeToQuoteSwapEnabled, pool: flap.pool, buyTaxBps: Number(flap.buyTaxRate), sellTaxBps: Number(flap.sellTaxRate) };
    coin.tax = { buyBps: Number(flap.buyTaxRate), sellBps: Number(flap.sellTaxRate) };
    if (flap.status === 1n) {
      coin.venue = 'flap';
      coin.priceBnb = Number(ethers.formatEther(flap.price));
      coin.progress = Number(ethers.formatEther(flap.progress));
      if (lc(flap.quoteToken) !== ADDR.zero && !flap.nativeToQuoteSwapEnabled) coin.unsupported = 'This flap coin is priced in another token and does not accept BNB.';
    }
  }
  if (!coin.venue && !coin.unsupported && pair) {
    const [res, t0] = await Promise.all([tryDecode(rpc, ABI.pair, 'getReserves', pair, []), tryDecode(rpc, ABI.pair, 'token0', pair, [])]);
    if (res && t0) {
      const tokIs0 = lc(t0[0]) === lc(token);
      const rTok = tokIs0 ? res.r0 : res.r1, rBnb = tokIs0 ? res.r1 : res.r0;
      if (rTok > 0n && rBnb > 0n) {
        coin.venue = 'pancake';
        coin.pair = pair;
        coin.priceBnb = Number(ethers.formatEther(rBnb)) / Number(ethers.formatUnits(rTok, dec));
        coin.raw.pancake = { reserveBnb: rBnb.toString(), reserveToken: rTok.toString() };
      }
    }
  }
  if (coin.priceBnb != null && supply > 0n) coin.mcapBnb = coin.priceBnb * Number(ethers.formatUnits(supply, dec));
  if (!coin.venue) coin.unsupported = coin.unsupported || 'No four.meme curve, flap curve or PancakeSwap V2 BNB pool for this coin.';
  return coin;
}

// ---------- quotes ----------

const bpsDown = (x, bps) => (BigInt(x) * BigInt(10000 - bps)) / 10000n;
const FOUR_UNIT = 10n ** 9n; // four.meme TokenManager rejects sell amounts that are not a multiple of 1e9 ("GW")

/** Quote a buy with `bnbIn` wei. Returns { amountOut, minOut, value, method } (no simulation). */
export async function quoteBuy(rpc, coin, bnbIn, slippageBps = 1000) {
  bnbIn = BigInt(bnbIn);
  if (coin.venue === 'four') {
    const r = await tryDecode(rpc, ABI.helper3, 'tryBuy', ADDR.fourHelper3, [coin.token, 0, bnbIn]);
    if (!r) throw new Error('four.meme refused the quote');
    // Helper3.tryBuy over-estimates tax-template coins by ~9% (measured); use simulateRoundTrip for the true amount.
    return { amountOut: r.estimatedAmount, minOut: bpsDown(r.estimatedAmount, slippageBps), value: r.amountMsgValue, funds: r.amountFunds, method: 'helper3.tryBuy' };
  }
  if (coin.venue === 'openfour') {
    const raw = await ethCall(rpc, ADDR.openFourTools, ABI.openfour.encodeFunctionData('estimateBuyByBudget', [coin.token, ADDR.zero, bnbIn, coin.zapOption, '0x']));
    const e = ABI.openfour.decodeFunctionResult('estimateBuyByBudget', raw)[0];
    if (e.tokenAmount === 0n) throw new Error('OpenFour says this buy is not executable now');
    // Core's maxPayAmount is in quote units: WBNB quote → the BNB budget; other quotes → curveQuote + totalFee (docs §7.6)
    const maxPay = coin.zapOption === 0n ? bnbIn : e.curveQuote + e.totalFee;
    return { amountOut: e.tokenAmount, minOut: bpsDown(e.tokenAmount, slippageBps), value: bnbIn, maxPay, method: 'tools.estimateBuyByBudget' };
  }
  if (coin.venue === 'flap') {
    const p = [ADDR.zero, coin.token, bnbIn];
    const raw = await ethCall(rpc, ADDR.flapPortal, ABI.flap.encodeFunctionData('quoteExactInput', [p]));
    const out = ABI.flap.decodeFunctionResult('quoteExactInput', raw)[0];
    return { amountOut: out, minOut: bpsDown(out, slippageBps), value: bnbIn, method: 'portal.quoteExactInput' };
  }
  if (coin.venue === 'pancake') {
    const r = await tryDecode(rpc, ABI.router, 'getAmountsOut', ADDR.pancakeRouterV2, [bnbIn, [ADDR.wbnb, coin.token]]);
    if (!r) throw new Error('PancakeSwap refused the quote');
    const out = r[0][1];
    return { amountOut: out, minOut: bpsDown(out, slippageBps + (coin.tax?.buyBps || 0)), value: bnbIn, method: 'router.getAmountsOut' };
  }
  throw new Error(coin.unsupported || 'Unsupported coin');
}

/** Quote a sell of `amount` token units. Returns { bnbOut, minOut, amount (rounded for venue) }. */
export async function quoteSell(rpc, coin, amount, slippageBps = 1000) {
  amount = BigInt(amount);
  if (coin.venue === 'four') {
    amount = (amount / FOUR_UNIT) * FOUR_UNIT;
    const r = await tryDecode(rpc, ABI.helper3, 'trySell', ADDR.fourHelper3, [coin.token, amount]);
    if (!r) throw new Error('four.meme refused the sell quote');
    const net = r.funds - r.fee;
    return { amount, bnbOut: net, minOut: bpsDown(net, slippageBps), method: 'helper3.trySell' };
  }
  if (coin.venue === 'openfour') {
    const raw = await ethCall(rpc, ADDR.openFourTools, ABI.openfour.encodeFunctionData('estimateSell', [coin.token, ADDR.zero, amount, coin.zapOption, '0x']));
    const e = ABI.openfour.decodeFunctionResult('estimateSell', raw)[0];
    if (e.tokenAmount === 0n) throw new Error('OpenFour says this sell is not executable now');
    return { amount, bnbOut: e.userReceives, minOut: bpsDown(e.userReceives, slippageBps), method: 'tools.estimateSell' };
  }
  if (coin.venue === 'flap') {
    const raw = await ethCall(rpc, ADDR.flapPortal, ABI.flap.encodeFunctionData('quoteExactInput', [[coin.token, ADDR.zero, amount]]));
    const out = ABI.flap.decodeFunctionResult('quoteExactInput', raw)[0];
    return { amount, bnbOut: out, minOut: bpsDown(out, slippageBps), method: 'portal.quoteExactInput' };
  }
  if (coin.venue === 'pancake') {
    const r = await tryDecode(rpc, ABI.router, 'getAmountsOut', ADDR.pancakeRouterV2, [amount, [coin.token, ADDR.wbnb]]);
    if (!r) throw new Error('PancakeSwap refused the sell quote');
    const out = r[0][1];
    return { amount, bnbOut: out, minOut: bpsDown(out, slippageBps + (coin.tax?.sellBps || 0)), method: 'router.getAmountsOut' };
  }
  throw new Error(coin.unsupported || 'Unsupported coin');
}

// ---------- tx builders (unsigned {to, data, value}) ----------

export function spenderFor(coin) {
  if (coin.venue === 'four') return ADDR.fourTokenManager;
  if (coin.venue === 'flap') return ADDR.flapPortal;
  if (coin.venue === 'pancake') return ADDR.pancakeRouterV2;
  if (coin.venue === 'openfour') return ADDR.openFourCore;
  throw new Error('Unsupported coin');
}

export function buildBuyTx(coin, { bnbIn, minOut, bag, value, deadline, maxPay }) {
  bnbIn = BigInt(bnbIn); minOut = BigInt(minOut ?? 0);
  if (coin.venue === 'openfour') {
    if (maxPay == null) throw new Error('OpenFour buy needs maxPay from quoteBuy');
    return { to: ADDR.openFourCore, value: bnbIn, data: ABI.openfour.encodeFunctionData('buyByBudget', [coin.token, BigInt(maxPay), minOut, coin.zapOption ?? 0n, '0x']), gas: GAS.openfour.buy };
  }
  if (coin.venue === 'four') {
    return { to: ADDR.fourTokenManager, value: BigInt(value ?? bnbIn), data: ABI.four.encodeFunctionData('buyTokenAMAP(address,uint256,uint256)', [coin.token, bnbIn, minOut]), gas: GAS.four.buy };
  }
  if (coin.venue === 'flap') {
    return { to: ADDR.flapPortal, value: bnbIn, data: ABI.flap.encodeFunctionData('swapExactInput', [[ADDR.zero, coin.token, bnbIn, minOut, '0x']]), gas: GAS.flap.buy };
  }
  if (coin.venue === 'pancake') {
    const dl = BigInt(deadline ?? Math.floor(Date.now() / 1000) + 600);
    return { to: ADDR.pancakeRouterV2, value: bnbIn, data: ABI.router.encodeFunctionData('swapExactETHForTokensSupportingFeeOnTransferTokens', [minOut, [ADDR.wbnb, coin.token], bag, dl]), gas: GAS.pancake.buy };
  }
  throw new Error(coin.unsupported || 'Unsupported coin');
}

export function buildApproveTx(coin, spender = spenderFor(coin)) {
  return { to: coin.token, value: 0n, data: ABI.erc20.encodeFunctionData('approve', [spender, ethers.MaxUint256]), gas: GAS.approve };
}

export function buildSellTx(coin, { amount, minOut, bag, deadline }) {
  amount = BigInt(amount); minOut = BigInt(minOut ?? 0);
  if (coin.venue === 'openfour') {
    return { to: ADDR.openFourCore, value: 0n, data: ABI.openfour.encodeFunctionData('sell', [coin.token, amount, minOut, coin.zapOption ?? 0n, '0x']), gas: GAS.openfour.sell };
  }
  if (coin.venue === 'four') {
    // TokenManager.sellToken has no minOut; slippage is checked by the caller with a fresh trySell / simulation.
    return { to: ADDR.fourTokenManager, value: 0n, data: ABI.four.encodeFunctionData('sellToken', [coin.token, (amount / FOUR_UNIT) * FOUR_UNIT]), gas: GAS.four.sell };
  }
  if (coin.venue === 'flap') {
    return { to: ADDR.flapPortal, value: 0n, data: ABI.flap.encodeFunctionData('swapExactInput', [[coin.token, ADDR.zero, amount, minOut, '0x']]), gas: GAS.flap.sell };
  }
  if (coin.venue === 'pancake') {
    const dl = BigInt(deadline ?? Math.floor(Date.now() / 1000) + 600);
    return { to: ADDR.pancakeRouterV2, value: 0n, data: ABI.router.encodeFunctionData('swapExactTokensForETHSupportingFeeOnTransferTokens', [amount, minOut, [coin.token, ADDR.wbnb], bag, dl]), gas: GAS.pancake.sell };
  }
  throw new Error(coin.unsupported || 'Unsupported coin');
}

/** Send everything except the gas of this transfer. Returns null if the balance can't cover gas. */
export function buildSweepTx({ to, balance, gasPrice }) {
  const fee = GAS.transfer * BigInt(gasPrice);
  const value = BigInt(balance) - fee;
  if (value <= 0n) return null;
  return { to, value, data: '0x', gas: GAS.transfer };
}

// ---------- reads ----------

export async function bnbBalance(rpc, addr) { return BigInt(await rpc.call('eth_getBalance', [addr, 'latest'])); }
export async function tokenBalance(rpc, token, addr) { const r = await tryDecode(rpc, ABI.erc20, 'balanceOf', token, [addr]); return r ? r[0] : 0n; }
export async function allowance(rpc, token, owner, spender) { const r = await tryDecode(rpc, ABI.erc20, 'allowance', token, [owner, spender]); return r ? r[0] : 0n; }
export async function gasPrice(rpc) { return BigInt(await rpc.call('eth_gasPrice', [])); }
export async function nonceOf(rpc, addr) { return Number(BigInt(await rpc.call('eth_getTransactionCount', [addr, 'pending']))); }

/** BNB the bag needs for one round: buy amount + gas for buy, approve, sell, return transfer (×1.5 buffer). */
export function bagBudget(venue, bnbIn, gasPriceWei) {
  const g = GAS[venue];
  if (!g) throw new Error('Unsupported venue');
  const gasUnits = g.buy + GAS.approve + g.sell + GAS.transfer;
  const gasWei = (gasUnits * BigInt(gasPriceWei) * 3n) / 2n;
  return { total: BigInt(bnbIn) + gasWei, gasWei, gasUnits };
}

// ---------- simulation (eth_simulateV1, supported by publicnode BSC; verified live) ----------

/**
 * Simulate buy → approve → sell for a fresh address on current mainnet state. Gives the TRUE token amount
 * (taxes included), sell proceeds and gas, without any transaction. Returns null if the RPC lacks eth_simulateV1.
 */
export async function simulateRoundTrip(rpc, coin, bnbIn, { from } = {}) {
  from = from || ethers.Wallet.createRandom().address;
  bnbIn = BigInt(bnbIn);
  const q = coin.venue === 'four' || coin.venue === 'openfour' ? await quoteBuy(rpc, coin, bnbIn) : { value: bnbIn };
  const buy = buildBuyTx(coin, { bnbIn: coin.venue === 'four' ? q.funds : bnbIn, minOut: 0n, bag: from, value: q.value, maxPay: q.maxPay });
  const balOf = { from, to: coin.token, data: ABI.erc20.encodeFunctionData('balanceOf', [from]) };
  const ethBal = { from, to: ADDR.multicall3, data: ABI.mc3.encodeFunctionData('getEthBalance', [from]) };
  const state = { [from]: { balance: hex(bnbIn + 10n ** 18n) } };
  const run = (calls) => rpc.call('eth_simulateV1', [{ blockStateCalls: [{ stateOverrides: state, calls }], validation: false }, 'latest']);
  const c = (t) => ({ from, to: t.to, data: t.data, value: hex(t.value || 0n) });
  let r1;
  try { r1 = await run([c(buy), balOf]); } catch (e) { if (e.rpc && e.rpc.code === -32601) return null; throw e; }
  const [b, bal] = r1[0].calls;
  if (b.status !== '0x1') return { ok: false, stage: 'buy', error: b.error?.message || 'buy reverted' };
  const got = BigInt(bal.returnData);
  const sellAmt = coin.venue === 'four' ? (got / FOUR_UNIT) * FOUR_UNIT : got;
  const r2 = await run([c(buy), c(buildApproveTx(coin)), ethBal, c(buildSellTx(coin, { amount: sellAmt, minOut: 0n, bag: from })), ethBal]);
  const [, ap, e0, s, e1] = r2[0].calls;
  const bnbBack = BigInt(e1.returnData) - BigInt(e0.returnData);
  return {
    ok: s.status === '0x1', stage: s.status === '0x1' ? 'done' : 'sell', error: s.error?.message,
    tokensOut: got, sellAmount: sellAmt, bnbBack,
    roundTripLossBps: Number(((bnbIn - bnbBack) * 10000n) / bnbIn),
    gas: { buy: BigInt(b.gasUsed), approve: BigInt(ap.gasUsed), sell: BigInt(s.gasUsed) },
    quoteMethod: q.method || null,
    quoteVsActualBps: q.amountOut ? Number((got * 10000n) / q.amountOut) : null,
  };
}

// ---------- signing / sending ----------

/** Sign a tx with a bag wallet (ethers Wallet/HDNodeWallet). Pure: needs nonce + gasPrice from the caller. */
export async function signTx(wallet, tx, { nonce, gasPrice: gp, gasLimit }) {
  return wallet.signTransaction({
    type: 0, chainId: CHAIN_ID, nonce, gasPrice: BigInt(gp), gasLimit: BigInt(gasLimit ?? (tx.gas * 3n) / 2n),
    to: tx.to, value: BigInt(tx.value || 0n), data: tx.data || '0x',
  });
}

/** Broadcast a signed tx. ONLY the UI calls this, after an explicit user click. Never called by tests. */
export async function sendRaw(rpc, raw) { return rpc.call('eth_sendRawTransaction', [raw]); }

export async function waitReceipt(rpc, hash, { timeoutMs = 90000, everyMs = 1500 } = {}) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const r = await rpc.call('eth_getTransactionReceipt', [hash]);
    if (r) return { ...r, ok: r.status === '0x1' };
    await new Promise((res) => setTimeout(res, everyMs));
  }
  throw new Error('Transaction not mined in time: ' + hash);
}

/** Find used bags after a restore: bag n is "used" if it has a nonce or a balance. Stops after `gap` empty in a row. */
export async function scanBags(rpc, deriveAddress, { gap = 5, max = 200 } = {}) {
  const used = [];
  let empty = 0;
  for (let n = 0; n < max && empty < gap; n++) {
    const a = deriveAddress(n);
    const [nonce, bal] = await Promise.all([nonceOf(rpc, a), bnbBalance(rpc, a)]);
    if (nonce > 0 || bal > 0n) { used.push({ n, address: a, nonce, balance: bal }); empty = 0; } else empty++;
  }
  return { used, next: used.length ? used[used.length - 1].n + 1 : 0 };
}

export const bscscan = { tx: (h) => `https://bscscan.com/tx/${h}`, address: (a) => `https://bscscan.com/address/${a}`, token: (t) => `https://bscscan.com/token/${t}` };
