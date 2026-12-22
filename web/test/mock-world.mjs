// A fake BNB Chain + NEAR Intents 1Click + NEAR RPC behind one fetch(), for the bridge tests.
// Nothing here touches a network. eth_sendRawTransaction is applied to this fake state and recorded in `sent`.
import { ethers } from '../vendor/ethers.min.js';

export const T = '0x7777777777777777777777777777777777777777'; // pancake coin
export const F4 = '0x4444444444444444444444444444444444444444'; // four.meme curve coin
export const PAIR = '0x8888888888888888888888888888888888888888';
export const ROUTER = '0x5555555555555555555555555555555555555555'; // a NotrailRouter stand-in
const A = {
  pancake: '0x10ed43c718714eb63d5aa57b78b54704e256024e', factory: '0xca143ce32fe78f1f7019d7d551a6402fc5350c73', wbnb: '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c',
  helper3: '0xf251f83e40a78868fcfa3fa4599dad6494e46034', mc3: '0xca11bde05977b3631167028862be2a173976ca11',
};
const I = {
  erc20: new ethers.Interface(['function name() view returns (string)', 'function symbol() view returns (string)', 'function decimals() view returns (uint8)', 'function totalSupply() view returns (uint256)', 'function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)', 'function approve(address,uint256) returns (bool)']),
  factory: new ethers.Interface(['function getPair(address,address) view returns (address)']),
  pair: new ethers.Interface(['function getReserves() view returns (uint112 r0,uint112 r1,uint32 ts)', 'function token0() view returns (address)']),
  router: new ethers.Interface(['function getAmountsOut(uint256 amountIn,address[] path) view returns (uint256[] amounts)', 'function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256 amountOutMin,address[] path,address to,uint256 deadline) payable', 'function swapExactTokensForETHSupportingFeeOnTransferTokens(uint256 amountIn,uint256 amountOutMin,address[] path,address to,uint256 deadline)']),
  helper3: new ethers.Interface(['function getTokenInfo(address) view returns (uint256 version,address tokenManager,address quote,uint256 lastPrice,uint256 tradingFeeRate,uint256 minTradingFee,uint256 launchTime,uint256 offers,uint256 maxOffers,uint256 funds,uint256 maxFunds,bool liquidityAdded)', 'function tryBuy(address token,uint256 amount,uint256 funds) view returns (address tokenManager,address quote,uint256 estimatedAmount,uint256 estimatedCost,uint256 estimatedFee,uint256 amountMsgValue,uint256 amountApproval,uint256 amountFunds)', 'function trySell(address token,uint256 amount) view returns (address tokenManager,address quote,uint256 funds,uint256 fee)']),
  notrail: new ethers.Interface(['function buy(uint8 venue,address token,uint256 minOut) payable returns (uint256)', 'function sell(uint8 venue,address token,uint256 amount,uint256 minOut,address to) returns (uint256)', 'function feeBps() view returns (uint256)', 'function buysPaused() view returns (bool)']),
  mc3: new ethers.Interface(['function getEthBalance(address) view returns (uint256)']),
};
const lc = (a) => String(a).toLowerCase();
const R_TOK = 10n ** 27n, R_BNB = 10n ** 19n;
const outBuy = (v) => (v * 9975n * R_TOK) / (R_BNB * 10000n + v * 9975n);
const outSell = (t) => (t * 9975n * R_BNB) / (R_TOK * 10000n + t * 9975n);
const fourBuy = (v) => (v * 10n ** 8n * 99n) / 100n;          // price 1e-8 BNB, 1 % fee
const fourSell = (t) => (t * 99n) / (10n ** 8n * 100n);

export function world({ confidential = false, routerFeeBps = 30 } = {}) {
  const st = { bnb: {}, tok: { [lc(T)]: {}, [lc(F4)]: {} }, allow: {}, nonce: {} };
  const sent = [], quotes = [], calls = [], statusMap = {};
  let quoteN = 0, intentN = 0;
  const get = (m, k) => m[lc(k)] || 0n;

  function exec(s, from, to, data, value) {
    from = lc(from); to = lc(to); value = BigInt(value || 0);
    const ok = (rd = '0x') => ({ status: '0x1', gasUsed: '0x30d40', returnData: rd });
    const fail = (m) => ({ status: '0x0', gasUsed: '0x5208', returnData: '0x', error: { message: m } });
    if (!data || data === '0x') { s.bnb[from] = get(s.bnb, from) - value; s.bnb[to] = get(s.bnb, to) + value; return ok(); }
    const sel = data.slice(0, 10);
    if (s.tok[to]) {
      const f = I.erc20.parseTransaction({ data });
      if (f.name === 'balanceOf') return ok(I.erc20.encodeFunctionResult('balanceOf', [get(s.tok[to], f.args[0])]));
      if (f.name === 'approve') { s.allow[`${to}:${from}:${lc(f.args[0])}`] = f.args[1]; return ok(I.erc20.encodeFunctionResult('approve', [true])); }
    }
    if (to === A.mc3) { const f = I.mc3.parseTransaction({ data }); return ok(I.mc3.encodeFunctionResult('getEthBalance', [get(s.bnb, f.args[0])])); }
    const allowance = (tok, spender) => s.allow[`${lc(tok)}:${from}:${lc(spender)}`] || 0n;
    if (to === A.pancake) {
      const f = I.router.parseTransaction({ data, value });
      if (f.name === 'swapExactETHForTokensSupportingFeeOnTransferTokens') {
        const out = outBuy(value); if (out < f.args[0]) return fail('INSUFFICIENT_OUTPUT_AMOUNT');
        s.bnb[from] = get(s.bnb, from) - value; s.tok[lc(T)][lc(f.args[2])] = get(s.tok[lc(T)], f.args[2]) + out; return ok();
      }
      if (f.name === 'swapExactTokensForETHSupportingFeeOnTransferTokens') {
        const amt = f.args[0]; if (allowance(T, A.pancake) < amt) return fail('TransferHelper: TRANSFER_FROM_FAILED');
        const out = outSell(amt); if (out < f.args[1]) return fail('INSUFFICIENT_OUTPUT_AMOUNT');
        s.tok[lc(T)][from] = get(s.tok[lc(T)], from) - amt; s.bnb[lc(f.args[3])] = get(s.bnb, f.args[3]) + out; return ok();
      }
    }
    if (to === lc(ROUTER)) {
      const f = I.notrail.parseTransaction({ data, value });
      const tok = lc(f.args[1]), fee = BigInt(routerFeeBps);
      if (f.name === 'buy') {
        const net = value - (value * fee) / 10000n;
        const out = tok === lc(F4) ? fourBuy(net) : outBuy(net);
        if (out < f.args[2]) return fail('TooLittleReceived');
        s.bnb[from] = get(s.bnb, from) - value; s.tok[tok][from] = get(s.tok[tok], from) + out; return ok();
      }
      if (f.name === 'sell') {
        const amt = f.args[2];
        if (allowance(tok, ROUTER) < amt) return fail('ERC20: insufficient allowance');
        if (tok === lc(F4) && amt % 10n ** 9n !== 0n) return fail('GW');
        const gross = tok === lc(F4) ? fourSell(amt) : outSell(amt), out = gross - (gross * fee) / 10000n;
        if (out < f.args[3]) return fail('TooLittleReceived');
        s.tok[tok][from] = get(s.tok[tok], from) - amt; s.bnb[lc(f.args[4])] = get(s.bnb, f.args[4]) + out; return ok();
      }
    }
    return fail(`mock: no handler for ${to} ${sel}`);
  }

  function view(to, data) {
    to = lc(to);
    const sel = data.slice(0, 10);
    const tokName = { [lc(T)]: ['Tiny Frog', 'TFROG'], [lc(F4)]: ['Four Cat', 'FCAT'] }[to];
    if (tokName) {
      const f = I.erc20.parseTransaction({ data });
      if (f.name === 'name') return I.erc20.encodeFunctionResult('name', [tokName[0]]);
      if (f.name === 'symbol') return I.erc20.encodeFunctionResult('symbol', [tokName[1]]);
      if (f.name === 'decimals') return I.erc20.encodeFunctionResult('decimals', [18]);
      if (f.name === 'totalSupply') return I.erc20.encodeFunctionResult('totalSupply', [10n ** 27n]);
      if (f.name === 'balanceOf') return I.erc20.encodeFunctionResult('balanceOf', [get(st.tok[to], f.args[0])]);
      if (f.name === 'allowance') return I.erc20.encodeFunctionResult('allowance', [st.allow[`${to}:${lc(f.args[0])}:${lc(f.args[1])}`] || 0n]);
    }
    if (to === A.factory) { const f = I.factory.parseTransaction({ data }); return I.factory.encodeFunctionResult('getPair', [lc(f.args[0]) === lc(T) ? PAIR : ethers.ZeroAddress]); }
    if (to === lc(PAIR)) {
      if (sel === I.pair.getFunction('getReserves').selector) return I.pair.encodeFunctionResult('getReserves', [R_TOK, R_BNB, 0]);
      if (sel === I.pair.getFunction('token0').selector) return I.pair.encodeFunctionResult('token0', [T]);
    }
    if (to === A.pancake && sel === I.router.getFunction('getAmountsOut').selector) { const f = I.router.parseTransaction({ data }); const [amt, path] = f.args; const out = lc(path[0]) === A.wbnb ? outBuy(amt) : outSell(amt); return I.router.encodeFunctionResult('getAmountsOut', [[amt, out]]); }
    if (to === A.helper3) {
      const f = I.helper3.parseTransaction({ data });
      if (lc(f.args[0]) !== lc(F4)) return null;
      if (f.name === 'getTokenInfo') return I.helper3.encodeFunctionResult('getTokenInfo', [2, '0x5c952063c7fc8610ffdb798152d69f0b9550762b', ethers.ZeroAddress, 10n ** 10n, 100, 0, 0, 0, 0, 10n ** 18n, 18n * 10n ** 18n, false]);
      if (f.name === 'tryBuy') return I.helper3.encodeFunctionResult('tryBuy', ['0x5c952063c7fc8610ffdb798152d69f0b9550762b', ethers.ZeroAddress, fourBuy(f.args[2]), f.args[2], 0, f.args[2], 0, f.args[2]]);
      if (f.name === 'trySell') return I.helper3.encodeFunctionResult('trySell', ['0x5c952063c7fc8610ffdb798152d69f0b9550762b', ethers.ZeroAddress, fourSell(f.args[1]) + fourSell(f.args[1]) / 99n, fourSell(f.args[1]) / 99n]);
    }
    if (to === lc(ROUTER)) {
      if (sel === I.notrail.getFunction('feeBps').selector) return I.notrail.encodeFunctionResult('feeBps', [routerFeeBps]);
      if (sel === I.notrail.getFunction('buysPaused').selector) return I.notrail.encodeFunctionResult('buysPaused', [false]);
    }
    return null; // revert
  }

  function rpc(body) {
    const { method, params, id } = body;
    const res = (result) => ({ jsonrpc: '2.0', id, result });
    const revert = () => ({ jsonrpc: '2.0', id, error: { code: 3, message: 'execution reverted' } });
    calls.push(method);
    switch (method) {
      case 'eth_gasPrice': return res('0x2faf080'); // 0.05 gwei
      case 'eth_getBalance': return res('0x' + get(st.bnb, params[0]).toString(16));
      case 'eth_getTransactionCount': return res('0x' + (st.nonce[lc(params[0])] || 0).toString(16));
      case 'eth_call': { const r = view(params[0].to, params[0].data); return r ? res(r) : revert(); }
      case 'eth_simulateV1': {
        const s = structuredClone(st);
        for (const [a, o] of Object.entries(params[0].blockStateCalls[0].stateOverrides || {})) if (o.balance) s.bnb[lc(a)] = BigInt(o.balance);
        const out = params[0].blockStateCalls[0].calls.map((c) => {
          const v = view(c.to, c.data);
          if (v && !/^0x(095ea7b3)/.test(c.data)) { // pure view, but read from the simulated state for balances
            const sel = c.data.slice(0, 10);
            if (sel === I.erc20.getFunction('balanceOf').selector && s.tok[lc(c.to)]) return { status: '0x1', gasUsed: '0x5000', returnData: I.erc20.encodeFunctionResult('balanceOf', [get(s.tok[lc(c.to)], I.erc20.decodeFunctionData('balanceOf', c.data)[0])]) };
            return { status: '0x1', gasUsed: '0x5000', returnData: v };
          }
          return exec(s, c.from, c.to, c.data, BigInt(c.value || 0));
        });
        return res([{ calls: out }]);
      }
      case 'eth_sendRawTransaction': {
        const tx = ethers.Transaction.from(params[0]);
        const from = lc(tx.from);
        if ((st.nonce[from] || 0) !== tx.nonce) return { jsonrpc: '2.0', id, error: { code: -32000, message: 'nonce too low' } };
        const r = exec(st, from, tx.to, tx.data, tx.value);
        st.bnb[from] = get(st.bnb, from) - 21000n * tx.gasPrice; // flat gas so sweeps math is checkable
        st.nonce[from] = (st.nonce[from] || 0) + 1;
        sent.push({ tx, ok: r.status === '0x1' });
        return res(tx.hash);
      }
      case 'eth_getTransactionReceipt': { const s = sent.find((x) => x.tx.hash === params[0]); return res(s ? { status: s.ok ? '0x1' : '0x0', blockNumber: '0x10' } : null); }
      default: return { jsonrpc: '2.0', id, error: { code: -32601, message: 'no ' + method } };
    }
  }

  const tAddr = (n) => 't1' + 'YFxL7MtNUgP6Xbs1yX2MMF49SdN8Knt'.slice(0, 31) + 'abcdefghjk'[n % 10] + 'e';
  function oneclick(method, path, body, headers, via) {
    if (path === '/v0/tokens') return [200, [
      { assetId: 'nep141:zec.omft.near', price: 600, decimals: 8, symbol: 'ZEC', blockchain: 'zec' },
      { assetId: 'nep141:bnb.omdep.near', price: 640, decimals: 18, symbol: 'BNB', blockchain: 'bsc' },
      { assetId: 'nep141:sol.omft.near', price: 190, decimals: 9, symbol: 'SOL', blockchain: 'sol' },
    ]];
    if (path === '/v0/quote') {
      quotes.push({ body, via });
      if (!confidential && (body.confidentiality || body.depositType === 'CONFIDENTIAL_INTENTS' || body.recipientType === 'CONFIDENTIAL_INTENTS')) return [401, { message: 'User authentication is required for confidential intent quotes' }];
      const n = ++quoteN;
      const zecIn = body.originAsset.includes('zec');
      const amt = BigInt(body.amount);
      const amountIn = body.swapType === 'EXACT_OUTPUT' ? (zecIn ? (amt * 640n * 101n) / (600n * 100n * 10n ** 10n) : (amt * 1001n) / 1000n) : amt;
      const amountOut = body.swapType === 'EXACT_OUTPUT' ? amt : body.destinationAsset.includes('zec') ? (amt * 640n * 99n) / (600n * 100n * 10n ** 10n) : (amt * 99n) / 100n;
      const depositAddress = body.depositType === 'CONFIDENTIAL_INTENTS' ? `intents-dep-${n}` : zecIn ? tAddr(n) : ethers.getAddress('0x' + String(n).padStart(2, '0').repeat(20));
      const fmt = (v, a) => ethers.formatUnits(v, a.includes('zec') ? 8 : 18);
      const q = { depositAddress, amountIn: amountIn.toString(), amountInFormatted: fmt(amountIn, body.originAsset), amountInUsd: '1.00', amountOut: amountOut.toString(), amountOutFormatted: fmt(amountOut, body.destinationAsset), amountOutUsd: '1.00', deadline: new Date(Date.now() + 3 * 3600e3).toISOString(), timeEstimate: 460 };
      if (body.dry) delete q.depositAddress;
      return [200, { quote: q, signature: 'ed25519:x' }];
    }
    if (path.startsWith('/v0/status')) { const d = new URL('http://x' + path).searchParams.get('depositAddress'); const s = statusMap[d]; return s ? [200, s] : [404, { message: 'Deposit address not found' }]; }
    if (path === '/v0/deposit/submit') return [200, {}];
    if (path === '/v0/generate-intent') return [201, { intent: { standard: 'erc191', payload: JSON.stringify({ verifying_contract: 'intents.far', signer_id: body.signerId, deadline: 'd', nonce: 'n', intents: [{ intent: 'transfer', receiver_id: body.depositAddress, tokens: { 'nep141:bnb.omdep.near': '1' } }] }) } }];
    if (path === '/v0/submit-intent') { calls.push({ submit: body, via }); return [201, { intentHash: 'IH' + ++intentN }]; }
    if (path === '/v0/auth/authenticate') { calls.push({ auth: body, via }); return [201, { accessToken: 'acc'.repeat(10), refreshToken: 'r', expiresIn: 900 }]; }
    if (path.startsWith('/v0/account/balances')) { calls.push({ balances: headers.authorization, via }); return [200, { balances: [{ tokenId: 'nep141:bnb.omdep.near', available: '1000000000000000000' }] }]; }
    return [404, { message: 'mock 404 ' + path }];
  }

  async function fetchImpl(url, init = {}) {
    const u = new URL(String(url), 'https://notrail.test');
    const body = init.body ? JSON.parse(init.body) : null;
    const reply = (status, obj) => new Response(typeof obj === 'string' ? obj : JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
    calls.push({ url: u.href, method: init.method || 'GET' });
    if (u.hostname === 'rpc.mock') return reply(200, rpc(body));
    if (u.hostname === 'rpc.mainnet.near.org') return reply(200, { result: { result: [...new TextEncoder().encode('"252812b3"')] } });
    if (u.pathname.startsWith('/api/coin/')) return reply(404, { message: 'no' });
    if (u.pathname.startsWith('/api/1click/')) {
      if (!confidential) return reply(503, { message: 'Partner API key is not configured on this server', code: 'NO_PARTNER_KEY' });
      const [s, o] = oneclick(init.method || 'GET', u.pathname.slice('/api/1click'.length) + u.search, body, init.headers || {}, 'proxy');
      return reply(s, o);
    }
    if (u.hostname === '1click.chaindefuser.com') { const [s, o] = oneclick(init.method || 'GET', u.pathname + u.search, body, init.headers || {}, 'upstream'); return reply(s, o); }
    return reply(404, 'not found');
  }

  return { fetchImpl, st, sent, quotes, calls, statusMap, setBnb: (a, v) => { st.bnb[lc(a)] = BigInt(v); }, I };
}

export function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), dump: () => [...m.values()].join('\n') };
}
