// Bridge logic against a fake chain + fake 1Click (web/test/mock-world.mjs). No network, no real funds.
// Run: cd web && npm test   (= node --import ./test/_alias.mjs --test test/*.test.mjs)
import test from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from '../vendor/ethers.min.js';
import { createLive } from '../js/bridge/live.js';
import { pickMode } from '../js/engine-bridge.js';
import { world, memoryStorage, T, F4, ROUTER } from './mock-world.mjs';

const REFUND = 't1PJrh7EuJb4dT9waeH7at22Sb9RJLuVPUB';
const make = (w, extra = {}) => createLive({ mode: 'live-public', config: { mode: 'public', routerAddress: null }, fetchImpl: w.fetchImpl, storage: extra.storage || memoryStorage(), rpcUrls: ['https://rpc.mock'], tickMs: 0, win: null, ...extra });

async function pocket(b) {
  const r = await b.createPocket();
  await b.confirmBackup(r.backupJson);
  return r;
}

test('mode comes from /api/config; ?demo forces the simulation', () => {
  assert.equal(pickMode({ mode: 'public' }, ''), 'live-public');
  assert.equal(pickMode({ mode: 'confidential' }, ''), 'live-confidential');
  assert.equal(pickMode(null, ''), 'live-public');
  assert.equal(pickMode({ mode: 'confidential' }, '?demo'), 'sim');
  assert.equal(pickMode({ mode: 'sim' }, ''), 'sim');
});

test('backup gate: nothing opens until the downloaded file is re-selected; secrets never stored', async () => {
  const w = world(), storage = memoryStorage(), b = make(w, { storage });
  const r = await b.createPocket();
  assert.equal(b.hasPocket(), false);
  const other = await make(world()).createPocket();
  await assert.rejects(b.confirmBackup(other.backupJson), /another pocket/);
  await b.confirmBackup(r.backupJson);
  assert.ok(b.hasPocket() && b.isUnlocked());
  const bk = JSON.parse(r.backupJson);
  const dump = storage.dump();
  assert.ok(!dump.includes(bk.secret.slice(2)), 'secret must not be in storage');
  assert.ok(!dump.includes(bk.mnemonic.split(' ').slice(0, 4).join(' ')), 'words must not be in storage');
  // "reload": same storage, new instance → pocket known but locked until the file (or passphrase) is given
  const b2 = make(w, { storage });
  assert.ok(b2.hasPocket() && !b2.isUnlocked());
  await assert.rejects(b2.unlock({ fileText: other.backupJson }), /different pocket/);
  await b2.unlock({ fileText: r.backupJson });
  assert.ok(b2.isUnlocked());
  await b2.rememberOnDevice('correct horse battery');
  assert.ok(!storage.dump().includes(bk.secret.slice(2)));
  const b3 = make(w, { storage });
  await assert.rejects(b3.unlock({ passphrase: 'wrong one!' }), /Wrong passphrase/);
  await b3.unlock({ passphrase: 'correct horse battery' });
  assert.ok(b3.isUnlocked());
});

test('public: coin read + quote = simulated round trip, gas reserve, dry EXACT_OUTPUT ZEC quote to bag #0 (no confidentiality flag)', async () => {
  const w = world(), b = make(w);
  const r = await pocket(b);
  const c = await b.readCoin(T);
  assert.equal(c.venue, 'PancakeSwap'); assert.equal(c.symbol, 'TFROG'); assert.equal(c.route, 'direct');
  assert.ok(c.priceUsd > 0 && c.mcapUsd > 0);
  const q = await b.quoteBuy({ token: T, bnbAmount: '0.1', split: 1 });
  assert.equal(q.simulated, true);
  assert.ok(q.tokensOut > 0 && q.roundTripLossPct > 0 && q.roundTripLossPct < 5, String(q.roundTripLossPct));
  const reserve = 1200000n * 50000000n * 2n; // RESEARCH: 1.2M gas × gasPrice × 2
  assert.equal(q.gasReserveBnb, Number(ethers.formatEther(reserve)));
  assert.equal(q.funding.asset, 'ZEC'); assert.ok(q.funding.amountIn > 0);
  assert.ok(q.pairingWarning && /visible on NEAR/.test(q.pairingWarning));
  const sent = w.quotes.at(-1);
  assert.equal(sent.via, 'upstream', 'no partner key on the proxy → straight to 1Click');
  assert.equal(sent.body.dry, true); assert.equal(sent.body.swapType, 'EXACT_OUTPUT');
  assert.equal(sent.body.amount, (ethers.parseEther('0.1') + reserve).toString());
  assert.equal(sent.body.recipientType, 'DESTINATION_CHAIN');
  assert.ok(!('confidentiality' in sent.body));
  const bag0 = ethers.HDNodeWallet.fromPhrase(JSON.parse(r.backupJson).mnemonic, undefined, "m/44'/60'/1'/0/0").address;
  assert.equal(sent.body.recipient, bag0);
  assert.equal(w.sent.length, 0, 'a quote never sends anything');
});

test('public: buy → deposit address + QR → status → funded → bag buys directly → sell → sweep out; receipt has the evidence', async () => {
  const w = world(), b = make(w);
  await pocket(b);
  await assert.rejects(b.buy({ token: T, bnbAmount: '0.1', delay: 'off', split: 1 }), /t-address for refunds/);
  const res = await b.buy({ token: T, bnbAmount: '0.1', delay: 'off', split: 1, refundTo: REFUND });
  assert.equal(res.bags.length, 1);
  const bag = res.bag;
  assert.equal(bag.state, 'awaiting-deposit');
  const dep = res.deposits[0];
  assert.match(dep.depositAddress, /^t1/); assert.match(dep.qr, /^<svg/); assert.ok(Number(dep.amount) > 0);
  const q = w.quotes.at(-1).body;
  assert.equal(q.dry, false); assert.equal(q.refundTo, REFUND); assert.equal(q.recipient, bag.address);
  assert.equal(w.sent.length, 0);

  await b._tick(); // still waiting: nothing moves
  assert.equal((await b.listBags())[0].state, 'awaiting-deposit');
  // 1Click reports the swap done and the BNB lands on the bag
  w.statusMap[dep.depositAddress] = { status: 'SUCCESS', swapDetails: { intentHashes: ['IHx'], nearTxHashes: [{ hash: 'NEARTX1', explorerUrl: 'https://nearblocks.io/txns/NEARTX1' }], originChainTxHashes: [{ hash: 'zectx1', explorerUrl: '' }], destinationChainTxHashes: [{ hash: '0xfund', explorerUrl: '' }] } };
  w.setBnb(bag.address, ethers.parseEther('0.1') + 1200000n * 50000000n * 2n);
  await b._tick(); // → funded
  await b._tick(); // → buys
  assert.equal(w.sent.length, 1);
  const tx = w.sent[0].tx;
  assert.equal(tx.from, bag.address); assert.equal(tx.chainId, 56n);
  assert.equal(tx.to.toLowerCase(), '0x10ed43c718714eb63d5aa57b78b54704e256024e', 'direct PancakeSwap (no router configured)');
  assert.equal(tx.value, ethers.parseEther('0.1'));
  let bags = await b.listBags();
  assert.equal(bags[0].state, 'holding'); assert.ok(bags[0].tokens > 0);

  await b.sell({ bag: bag.id, percent: 100 });
  assert.equal(w.sent.length, 3, 'approve + sell');
  bags = await b.listBags();
  assert.equal(bags[0].state, 'sold');
  const before = w.st.bnb[bag.address.toLowerCase()];
  const dest = '0x000000000000000000000000000000000000bEEF';
  await b.returnBag({ bag: bag.id, to: 'address', address: dest });
  const sweep = w.sent.at(-1).tx;
  assert.equal(sweep.to, ethers.getAddress(dest));
  assert.equal(sweep.value, before - 21000n * 50000000n, 'everything minus the transfer gas');
  assert.equal(w.st.bnb[bag.address.toLowerCase()], 0n, 'no dust left on the bag');

  const rc = b.receipt(bag.id);
  const txt = JSON.stringify(rc);
  const steps = rc.events.map((e) => e.step);
  for (const s of ['bag:created', 'fund:quote', 'fund:near-tx', 'fund:origin-tx', 'fund:destination-tx', 'bag:funded', 'buy:sent', 'buy:mined', 'approve:sent', 'sell:sent', 'sell:mined', 'exit:sent']) assert.ok(steps.includes(s), s);
  assert.ok(rc.events.find((e) => e.step === 'fund:origin-tx').url.includes('zcashexplorer.app/transactions/zectx1'));
  assert.ok(rc.events.find((e) => e.step === 'buy:sent').url.startsWith('https://bscscan.com/tx/0x'));
  assert.ok(rc.events.find((e) => e.step === 'fund:quote').url.startsWith('https://explorer.near-intents.org/?search='));
  const key = b.exportBagKey(bag.id);
  assert.equal(new ethers.Wallet(key.privateKey).address, bag.address);
  assert.ok(!txt.includes(key.privateKey.slice(2)), 'receipt carries no key');
});

test('public: exit to ZEC goes through a 1Click BNB → ZEC deposit and closes on SUCCESS', async () => {
  const w = world(), b = make(w);
  await pocket(b);
  const { bag, deposits } = await b.buy({ token: T, bnbAmount: '0.05', delay: 'long', split: 1, refundTo: REFUND });
  w.statusMap[deposits[0].depositAddress] = { status: 'SUCCESS', swapDetails: {} };
  w.setBnb(bag.address, ethers.parseEther('0.06'));
  await b._tick();
  const v = (await b.listBags())[0];
  assert.equal(v.state, 'funded'); assert.match(v.stateLabel, /random wait/);
  await b._tick();
  assert.equal(w.sent.length, 0, 'the random delay holds the buy');
  // user bails out before the buy: everything back to a ZEC t-address
  await b.returnBag({ bag: bag.id, to: 'zec', address: REFUND });
  const q = w.quotes.at(-1).body;
  assert.equal(q.originAsset, 'nep141:bnb.omdep.near'); assert.equal(q.destinationAsset, 'nep141:zec.omft.near'); assert.equal(q.recipient, REFUND); assert.ok(!('confidentiality' in q));
  const sweep = w.sent.at(-1).tx;
  assert.equal(sweep.data, '0x');
  const exitDep = sweep.to;
  w.statusMap[exitDep] = { status: 'SUCCESS', swapDetails: { destinationChainTxHashes: [{ hash: 'zecout1' }] } };
  await b._tick();
  assert.equal((await b.listBags()).length, 0, 'closed bags leave the list');
  const rc = b.receipt(bag.id);
  assert.ok(rc.events.some((e) => e.step === 'exit:destination-tx' && e.url.includes('zcashexplorer.app/transactions/zecout1')));
});

test('router configured: four.meme coin buys through NotrailRouter.buy; sells are whole multiples of 1e9', async () => {
  const w = world({ routerFeeBps: 30 }), b = make(w, { config: { mode: 'public', routerAddress: ROUTER } });
  await pocket(b);
  const c = await b.readCoin(F4);
  assert.equal(c.venue, 'four.meme'); assert.equal(c.route, 'router');
  const q = await b.quoteBuy({ token: F4, bnbAmount: '0.02' });
  assert.equal(q.route, 'router'); assert.equal(q.routerFeeBps, 30);
  const { bag, deposits } = await b.buy({ token: F4, bnbAmount: '0.02', refundTo: REFUND });
  w.statusMap[deposits[0].depositAddress] = { status: 'SUCCESS', swapDetails: {} };
  w.setBnb(bag.address, ethers.parseEther('0.021'));
  await b._tick(); await b._tick();
  const buyTx = w.sent[0].tx;
  assert.equal(buyTx.to, ethers.getAddress(ROUTER));
  const f = w.I.notrail.parseTransaction({ data: buyTx.data, value: buyTx.value });
  assert.equal(f.name, 'buy'); assert.equal(f.args[0], 0n); assert.equal(f.args[1], ethers.getAddress(F4)); assert.ok(f.args[2] > 0n, 'minOut from the preflight simulation');
  await b.sell({ bag: bag.id, percent: 33 });
  const sellTx = w.sent.at(-1).tx;
  const s = w.I.notrail.parseTransaction({ data: sellTx.data });
  assert.equal(s.name, 'sell'); assert.equal(s.args[2] % 10n ** 9n, 0n); assert.equal(s.args[4], bag.address);
  assert.equal((await b.listBags())[0].state, 'holding', 'partial sell keeps the bag');
});

test('confidential: balance via user session straight to 1Click; bag funded by a signed erc191 intent through the proxy', async () => {
  const w = world({ confidential: true });
  const b = createLive({ mode: 'live-confidential', config: { mode: 'confidential' }, fetchImpl: w.fetchImpl, storage: memoryStorage(), rpcUrls: ['https://rpc.mock'], tickMs: 0, win: null });
  const r = await pocket(b);
  const account = JSON.parse(r.backupJson).account;
  const bal = await b.getBalance();
  assert.equal(bal.held, 'confidential'); assert.equal(bal.assets[0].symbol, 'BNB'); assert.equal(bal.assets[0].amount, 1);
  const auth = w.calls.find((c) => c.auth);
  assert.equal(auth.via, 'upstream', 'session is opened browser → 1Click, never via our server');
  assert.equal(JSON.parse(auth.auth.signedData.payload).signer_id, account);
  assert.equal(w.calls.find((c) => c.balances).via, 'upstream');
  const res = await b.buy({ token: T, bnbAmount: '0.1', delay: 'off', split: 2 });
  assert.equal(res.bags.length, 2);
  const fundQuotes = w.quotes.filter((q) => q.body.depositType === 'CONFIDENTIAL_INTENTS');
  assert.equal(fundQuotes.length, 2);
  for (const q of fundQuotes) { assert.equal(q.via, 'proxy'); assert.equal(q.body.swapType, 'EXACT_OUTPUT'); assert.equal(q.body.recipientType, 'DESTINATION_CHAIN'); assert.equal(q.body.refundType, 'CONFIDENTIAL_INTENTS'); }
  const submits = w.calls.filter((c) => c.submit);
  assert.equal(submits.length, 2);
  for (const s of submits) {
    assert.equal(s.via, 'proxy');
    const sd = s.submit.signedData;
    assert.equal(sd.standard, 'erc191');
    // decode secp256k1:<base58(r||s||v)> and recover the signer: it must be the pocket account
    const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
    let n = 0n; for (const ch of sd.signature.slice('secp256k1:'.length)) n = n * 58n + BigInt(B58.indexOf(ch));
    const bytes = ethers.getBytes(ethers.toBeHex(n, 65));
    const sig = ethers.Signature.from({ r: ethers.hexlify(bytes.slice(0, 32)), s: ethers.hexlify(bytes.slice(32, 64)), v: bytes[64] + 27 });
    assert.equal(ethers.verifyMessage(sd.payload, sig).toLowerCase(), account);
  }
  assert.equal(res.bags[0].state, 'funding');
  assert.ok(res.txs.every((t) => t.url.startsWith('https://explorer.near-intents.org/')));
  const parts = res.bags.map((x) => x.costBnb);
  assert.ok(Math.abs(parts[0] + parts[1] - 0.1) < 1e-12 && parts[0] !== parts[1], 'split into slightly uneven bags');
});

test('NoirWallet: pays the 1Click t-address from the shielded pool; absent wallet → install link', async () => {
  const reqs = [];
  const provider = { request: async ({ method, params }) => { reqs.push({ method, params }); if (method === 'zcash_requestAccounts') return { transparent: REFUND, shielded: 'zs1fake', accounts: [] }; if (method === 'zcash_sendTransaction') return 'ab'.repeat(32); return null; } };
  const w = world(), b = make(w, { noirProvider: provider });
  await pocket(b);
  const info = await b.connectNoir();
  assert.equal(info.transparent, REFUND);
  const { bag, deposits } = await b.buy({ token: T, bnbAmount: '0.05' }); // refund address comes from NoirWallet
  assert.equal(w.quotes.at(-1).body.refundTo, REFUND);
  const pay = await b.payWithNoir({ bag: bag.id });
  const send = reqs.find((r) => r.method === 'zcash_sendTransaction');
  assert.equal(send.params[0].to, deposits[0].depositAddress);
  assert.equal(send.params[0].fundingSource, 'shielded');
  assert.match(send.params[0].amount, /^\d+\.\d{1,8}$/);
  assert.equal(pay.url, `https://mainnet.zcashexplorer.app/transactions/${'ab'.repeat(32)}`);
  await assert.rejects(b.payWithNoir({ bag: bag.id }), /Already paid/);
  assert.ok(b.receipt(bag.id).events.some((e) => e.step === 'zec:sent'));
  const none = make(world(), { win: { addEventListener() {}, removeEventListener() {} } });
  const ni = await none.noirInfo();
  assert.equal(ni.installed, false);
  assert.equal(ni.installUrl, 'https://chromewebstore.google.com/detail/noir-wallet/mfoghjbpfanobmnoemoepenjjcmfpmdn');
});

test('public mode refuses pocket-only actions in plain words', async () => {
  const w = world(), b = make(w);
  await pocket(b);
  await assert.rejects(b.deposit({ from: 'zec', amount: '1' }), /straight into each bag/);
  await assert.rejects(b.cashOut({ to: 'zec', amount: '0.1' }), /holds nothing/);
  await assert.rejects(b.readCoin('0x1234'), /BNB Chain token address/);
});

test('confidential: funded bag buys, a full sell sweeps everything back into the pocket via a 1Click CONFIDENTIAL_INTENTS deposit', async () => {
  const w = world({ confidential: true });
  const b = createLive({ mode: 'live-confidential', config: { mode: 'confidential' }, fetchImpl: w.fetchImpl, storage: memoryStorage(), rpcUrls: ['https://rpc.mock'], tickMs: 0, win: null });
  const r = await pocket(b);
  const account = JSON.parse(r.backupJson).account;
  const { bag } = await b.buy({ token: T, bnbAmount: '0.1' });
  const fundDep = 'intents-dep-' + w.quotes.length; // the pocket → bag quote's deposit id
  assert.equal(w.quotes.at(-1).body.depositType, 'CONFIDENTIAL_INTENTS');
  w.statusMap[fundDep] = { status: 'SUCCESS', swapDetails: { destinationChainTxHashes: [{ hash: '0xfund' }] } };
  w.setBnb(bag.address, ethers.parseEther('0.1') + 1200000n * 50000000n * 2n);
  await b._tick(); await b._tick();
  assert.equal((await b.listBags())[0].state, 'holding');
  await b.sell({ bag: bag.id, percent: 100 });
  const back = w.quotes.at(-1);
  assert.equal(back.via, 'proxy');
  assert.equal(back.body.recipientType, 'CONFIDENTIAL_INTENTS'); assert.equal(back.body.recipient, account); assert.equal(back.body.refundTo, bag.address);
  const sweep = w.sent.at(-1).tx;
  assert.equal(back.body.depositType, 'ORIGIN_CHAIN'); assert.equal(sweep.data, '0x');
  assert.equal(w.st.bnb[bag.address.toLowerCase()], 0n);
  assert.equal((await b.listBags())[0].state, 'returning');
  w.statusMap[sweep.to] = { status: 'SUCCESS', swapDetails: {} };
  await b._tick();
  assert.equal((await b.listBags()).length, 0);
  assert.ok(b.receipt(bag.id).events.some((e) => e.step === 'exit:done'));
});
