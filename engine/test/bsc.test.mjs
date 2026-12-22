import { LIVE } from './_env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const B = await import('../bsc.mjs');
const K = await import('../keys.mjs');
const { ethers } = await import('../deps.mjs');

const SECRET = '0x' + Array.from({ length: 32 }, (_, i) => (i + 1).toString(16).padStart(2, '0')).join('');
const bag = K.bagAddress(SECRET, 0);
const coin = (venue) => ({ venue, token: '0x1111111111111111111111111111111111111111', tax: { buyBps: 0, sellBps: 0 } });

test('buy/sell calldata uses the verified selectors', () => {
  assert.equal(B.buildBuyTx(coin('four'), { bnbIn: 10n ** 16n, minOut: 1n, bag }).data.slice(0, 10), '0x87f27655');
  assert.equal(B.buildSellTx(coin('four'), { amount: 123456789012345n, bag }).data.slice(0, 10), '0xf464e7db');
  assert.equal(B.buildBuyTx(coin('flap'), { bnbIn: 1n, bag }).data.slice(0, 10), '0xef7ec2e7');
  assert.equal(B.buildBuyTx(coin('pancake'), { bnbIn: 1n, bag }).data.slice(0, 10), '0xb6f9de95');
  assert.equal(B.buildSellTx(coin('pancake'), { amount: 1n, bag }).data.slice(0, 10), '0x791ac947');
  assert.equal(B.buildApproveTx(coin('flap')).data.slice(0, 10), '0x095ea7b3');
  assert.equal(B.buildBuyTx({ ...coin('openfour'), zapOption: 2n }, { bnbIn: 1n, bag, maxPay: 5n }).data.slice(0, 10), ethers.id('buyByBudget(address,uint256,uint256,uint256,bytes)').slice(0, 10));
  assert.throws(() => B.buildBuyTx(coin('openfour'), { bnbIn: 1n, bag }), /maxPay/);
});

test('four.meme sell amount is rounded down to 1e9 units ("GW" rule)', () => {
  const tx = B.buildSellTx(coin('four'), { amount: 5_000_000_123n, bag });
  const [, amt] = new ethers.Interface(['function sellToken(address,uint256)']).decodeFunctionData('sellToken', tx.data);
  assert.equal(amt, 5_000_000_000n);
});

test('bag budget and sweep arithmetic', () => {
  const gp = 50_000_000n; // 0.05 gwei, live BSC gas price on 2026-12-22
  const b = B.bagBudget('four', 10n ** 16n, gp);
  assert.equal(b.gasUnits, 380000n + 50000n + 320000n + 21000n);
  assert.equal(b.total, 10n ** 16n + (b.gasUnits * gp * 3n) / 2n);
  console.log('four.meme round-trip gas budget at 0.05 gwei:', ethers.formatEther(b.gasWei), 'BNB');
  const s = B.buildSweepTx({ to: bag, balance: 10n ** 15n, gasPrice: gp });
  assert.equal(s.value, 10n ** 15n - 21000n * gp);
  assert.equal(B.buildSweepTx({ to: bag, balance: 1000n, gasPrice: gp }), null);
});

test('signTx produces a BSC (chainId 56) legacy tx from the bag', async () => {
  const w = K.bagWallet(SECRET, 0);
  const raw = await B.signTx(w, B.buildBuyTx(coin('flap'), { bnbIn: 1n, bag }), { nonce: 0, gasPrice: 50_000_000n });
  const tx = ethers.Transaction.from(raw);
  assert.equal(tx.chainId, 56n); assert.equal(tx.from, w.address); assert.equal(tx.to.toLowerCase(), B.ADDR.flapPortal);
});

// ---------- live, read-only (eth_call / eth_simulateV1 only; never eth_sendRawTransaction) ----------
const live = { skip: !LIVE && 'set LIVE=1', timeout: 120000 };
const rpc = B.createRpc();

async function recentToken(address, topicSig, tokenField) {
  const bn = parseInt(await rpc.call('eth_blockNumber'), 16);
  const logs = await rpc.call('eth_getLogs', [{ fromBlock: '0x' + (bn - 1500).toString(16), toBlock: 'latest', address, topics: [ethers.id(topicSig)] }]);
  const count = {};
  for (const l of logs) { const t = '0x' + l.data.slice(2 + 64 * tokenField + 24, 2 + 64 * (tokenField + 1)); count[t] = (count[t] || 0) + 1; }
  return Object.entries(count).sort((a, b) => b[1] - a[1]).map((x) => x[0]);
}

async function roundTrip(addr) {
  const c = await B.readCoin(rpc, addr);
  if (c.unsupported) return { c };
  const sim = await B.simulateRoundTrip(rpc, c, 10n ** 16n);
  return { c, sim };
}

test('LIVE four.meme BNB curve coin: read, simulate buy → approve → sell from a fresh address', live, async () => {
  const cands = await recentToken(B.ADDR.fourTokenManager, 'TokenPurchase(address,address,uint256,uint256,uint256,uint256,uint256,uint256)', 0);
  let done = false;
  for (const t of cands.slice(0, 8)) {
    const { c, sim } = await roundTrip(t);
    if (!sim) continue;
    assert.equal(c.venue, 'four');
    assert.ok(sim.ok, sim.error);
    console.log(`four ${c.symbol} ${t}: tokens ${ethers.formatUnits(sim.tokensOut, 18)}, back ${ethers.formatEther(sim.bnbBack)} BNB, loss ${sim.roundTripLossBps} bps, gas ${sim.gas.buy}/${sim.gas.approve}/${sim.gas.sell}, tryBuy accuracy ${sim.quoteVsActualBps / 100}%`);
    done = true; break;
  }
  if (!done) console.log('no BNB-quoted four.meme coin traded in the last 1500 blocks; skipped');
});

test('LIVE flap curve coin round trip', live, async () => {
  const cands = await recentToken(B.ADDR.flapPortal, 'TokenBought(uint256,address,address,uint256,uint256,uint256,uint256)', 1);
  for (const t of cands.slice(0, 5)) {
    const { c, sim } = await roundTrip(t);
    if (!sim) continue;
    assert.equal(c.venue, 'flap');
    assert.ok(sim.ok, sim.error);
    console.log(`flap ${c.symbol} ${t}: back ${ethers.formatEther(sim.bnbBack)} BNB of 0.01, loss ${sim.roundTripLossBps} bps (tax ${c.tax.buyBps}/${c.tax.sellBps}), gas ${sim.gas.buy}/${sim.gas.approve}/${sim.gas.sell}`);
    return;
  }
});

test('LIVE OpenFour Core coin (Registry → Core/Tools) round trip in BNB', live, async () => {
  const bn = parseInt(await rpc.call('eth_blockNumber'), 16);
  const topic = ethers.id('TradeExecuted(address,address,uint256,bool,address,address,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256)');
  const logs = await rpc.call('eth_getLogs', [{ fromBlock: '0x' + (bn - 6000).toString(16), toBlock: 'latest', address: B.ADDR.openFourCore, topics: [topic] }]);
  const toks = [...new Set(logs.map((l) => '0x' + l.topics[1].slice(26)))].reverse();
  for (const t of toks.slice(0, 5)) {
    const { c, sim } = await roundTrip(t);
    if (!sim || c.venue !== 'openfour') continue;
    assert.ok(sim.ok, sim.error);
    console.log(`openfour ${c.symbol} ${t} quote ${c.raw.openfour.quoteAsset}: back ${ethers.formatEther(sim.bnbBack)} BNB of 0.01, loss ${sim.roundTripLossBps} bps, gas ${sim.gas.buy}/${sim.gas.approve}/${sim.gas.sell}`);
    return;
  }
  console.log('no tradable OpenFour coin in the last 6000 blocks; skipped');
});

test('LIVE PancakeSwap V2 coin (CAKE/WBNB) round trip', live, async () => {
  const { c, sim } = await roundTrip('0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82');
  assert.equal(c.venue, 'pancake');
  assert.ok(sim.ok, sim.error);
  console.log(`pancake ${c.symbol}: back ${ethers.formatEther(sim.bnbBack)} BNB, loss ${sim.roundTripLossBps} bps, gas ${sim.gas.buy}/${sim.gas.approve}/${sim.gas.sell}`);
});

test('LIVE not-a-token address is refused in plain words', live, async () => {
  await assert.rejects(B.readCoin(rpc, '0x000000000000000000000000000000000000dEaD'), /No token contract/);
});
