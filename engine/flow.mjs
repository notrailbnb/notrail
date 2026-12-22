// notrail engine — the SPEC §2 flow as a state machine the UI just renders.
//
//   make pocket → (backup downloaded + verified) → add money → buy as nobody → sell → back to pocket → cash out
//
// Modes (chosen at runtime from what the server says it can do, see /api/config):
//   'confidential'  pocket balance lives in NEAR Confidential Intents (intents.far). Needs the 1Click partner key.
//   'basic'         no pocket balance: each leg is one foreign-to-foreign swap with confidentiality:"basic"
//                   (ZEC → bag, bag → ZEC). Needs the partner key too. UI MUST show the pairing warning.
//   'public'        same legs without confidentiality. Works today with no key. The swap is public on NEAR mainnet;
//                   the only thing between you and the bag is your shielded ZEC.
//
// The flow never broadcasts on its own: every money-moving step is a method the UI calls after a click, and
// `opts.broadcast` must be true (tests keep it false and get the signed payloads back instead).

import * as K from './keys.mjs';
import * as O from './oneclick.mjs';
import * as B from './bsc.mjs';

export const PHASES = Object.freeze([
  'start',          // no pocket yet
  'backup',         // secret made, backup file not yet confirmed — nothing else is allowed
  'ready',          // pocket usable
  'depositing',     // deposit quote shown / sent, waiting for 1Click
  'bag:funding',    // signed intent submitted: pocket → bag
  'bag:waiting',    // waiting for BNB to land on the bag (and the optional privacy delay)
  'bag:ready',      // bag funded, buy can be sent
  'bag:holding',    // bag holds the coin
  'bag:selling',    // approve + sell sent
  'bag:returning',  // bag BNB sent to a 1Click deposit address → pocket
  'cashout',        // pocket → ZEC t-address / any address
  'cashout:shield', // ZEC landed on the NoirWallet t-address, shield it
]);

export const WARNINGS = Object.freeze({
  basic: 'Basic mode: your deposit and the payout are public on their chains and usually close in time and size, so they can be paired. Use a delay and a different amount.',
  public: 'Public mode: the swap is visible on NEAR. What hides you is that the ZEC comes from your shielded balance.',
  sameSize: 'You are about to buy about the same size you just deposited. Add a delay or change the amount.',
  bagIsPublic: 'The bag is a normal public address. Everything it does on BNB Chain is visible. It just has no line back to you.',
});

/** Privacy knobs → concrete numbers. random() is injectable for tests. */
export function privacyPlan({ amount, noiseBps = 0, delayMin = 0, delayMax = 0, random = Math.random }) {
  amount = BigInt(amount);
  let noisy = amount;
  if (noiseBps > 0) {
    const span = (amount * BigInt(noiseBps)) / 10000n;           // ± span
    const r = BigInt(Math.floor(random() * 1e6));                // 0..999999
    noisy = amount - span + (2n * span * r) / 1000000n;
  }
  const delayMs = delayMax > delayMin ? Math.round(delayMin + random() * (delayMax - delayMin)) : delayMin;
  return { amount: noisy, delayMs };
}

/** Same-size check: warn when |a-b| / max(a,b) < 10 % and the deposit was < 1 hour ago. */
export function looksPairable({ depositAmountUsd, buyAmountUsd, depositAt, now = Date.now() }) {
  if (!depositAmountUsd || !buyAmountUsd || !depositAt) return false;
  const a = Number(depositAmountUsd), b = Number(buyAmountUsd);
  return Math.abs(a - b) / Math.max(a, b) < 0.1 && now - depositAt < 3600e3;
}

export class NotrailFlow {
  /**
   * @param {object} deps { oneclick (createOneClick), rpc (createRpc), noir (createNoir, optional),
   *                        mode, appFeeBps, sleep, now, random, broadcast, onChange }
   */
  constructor(deps = {}) {
    this.d = { sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: () => Date.now(), random: Math.random, broadcast: false, mode: 'confidential', appFeeBps: 0, ...deps };
    this.s = { phase: 'start', mode: this.d.mode, pocket: null, deposit: null, bag: null, cashout: null, session: null, nextBag: 0, log: [], error: null };
    this.secret = null; // kept in memory only; the UI may keep it in sessionStorage at the user's choice
  }

  get state() { return this.s; }
  emit(patch, logEntry) {
    this.s = { ...this.s, ...patch };
    if (logEntry) this.s.log = [...this.s.log, { t: this.d.now(), ...logEntry }];
    this.d.onChange && this.d.onChange(this.s);
    return this.s;
  }
  fail(step, e) { this.emit({ error: { step, message: e.message, code: e.code || null } }, { step, ok: false, message: e.message }); throw e; }
  need(phase) { if (!(Array.isArray(phase) ? phase : [phase]).includes(this.s.phase)) throw new Error(`Not now: flow is at "${this.s.phase}"`); }

  // ---- 1. make pocket ----
  makePocket() {
    this.need('start');
    this.secret = K.newSecret();
    const backup = K.makeBackup(this.secret, new Date(this.d.now()));
    this.emit({ phase: 'backup', pocket: { account: backup.account, backedUp: false, fileName: K.backupFileName(backup) } }, { step: 'pocket', ok: true });
    return backup; // UI: K.downloadBackup(backup) — the only way forward is confirmBackup()
  }
  /** User re-selects the downloaded file; we verify it matches before unlocking anything. */
  confirmBackup(fileText) {
    this.need('backup');
    const s = K.parseBackup(fileText);
    if (s !== this.secret) throw new Error('That backup file belongs to another pocket');
    return this.emit({ phase: 'ready', pocket: { ...this.s.pocket, backedUp: true } }, { step: 'backup', ok: true });
  }
  restore(fileText, { nextBag = 0 } = {}) {
    this.secret = K.parseBackup(fileText);
    return this.emit({ phase: 'ready', pocket: { account: K.intentsAccountId(this.secret), backedUp: true }, nextBag }, { step: 'restore', ok: true });
  }
  signer() { if (!this.secret) throw new Error('No pocket'); return K.signerWallet(this.secret); }
  bagWallet(n) { return K.bagWallet(this.secret, n); }

  // ---- balance (confidential mode) ----
  async refreshBalance() {
    if (this.s.mode !== 'confidential') return null;
    const now = this.d.now();
    let sess = this.s.session;
    if (!sess || now - sess.obtainedAt > (sess.expiresIn - 60) * 1000) {
      sess = await O.openSession(this.d.oneclick, this.signer(), { fetchImpl: this.d.fetchImpl });
      this.emit({ session: { ...sess, refreshToken: undefined } });
    }
    const bal = await O.pocketBalances(this.d.oneclick, sess);
    this.emit({ balance: Object.fromEntries(Object.entries(bal).map(([k, v]) => [k, v.toString()])) });
    return bal;
  }

  // ---- 2. add money ----
  /** source: { kind:'noir', zats, refundTo (Noir t-addr) } or { kind:'chain', originAsset, amount, refundTo } */
  async quoteDeposit(source, { holdAsset = O.ASSET.BNB, dry = false } = {}) {
    this.need(['ready']);
    if (this.s.mode !== 'confidential') throw new Error('In basic/public mode money goes straight to a bag: use quoteDirectBuy');
    const q = source.kind === 'noir'
      ? O.qDepositToPocket({ originAsset: O.ASSET.ZEC, amount: source.zats, refundTo: source.refundTo, account: this.s.pocket.account, holdAsset, dry, appFeeBps: this.d.appFeeBps })
      : O.qDepositToPocket({ originAsset: source.originAsset, amount: source.amount, refundTo: source.refundTo, account: this.s.pocket.account, holdAsset, dry, appFeeBps: this.d.appFeeBps });
    try {
      const r = await this.d.oneclick.quote(q);
      if (dry) return r;
      return this.emit({ phase: 'depositing', deposit: { source, quote: r.quote, signature: r.signature, depositAddress: r.quote.depositAddress, depositMemo: r.quote.depositMemo, status: 'PENDING_DEPOSIT', at: this.d.now() } }, { step: 'deposit:quote', ok: true });
    } catch (e) { return this.fail('deposit:quote', e); }
  }
  /** Shielded ZEC → the 1Click t-address, through NoirWallet. Returns the Zcash txid. */
  async payDepositWithNoir() {
    this.need('depositing');
    const dep = this.s.deposit;
    if (dep.source.kind !== 'noir') throw new Error('This deposit is not from NoirWallet');
    if (!this.d.broadcast) return { dryRun: true, to: dep.depositAddress, amountZats: dep.quote.amountIn };
    try {
      const txid = await this.d.noir.payFromShielded({ to: dep.depositAddress, amountZats: dep.quote.amountIn });
      try { await this.d.oneclick.submitDeposit(txid, dep.depositAddress); } catch { /* optional speed-up */ }
      this.emit({ deposit: { ...dep, txid } }, { step: 'deposit:sent', ok: true, evidence: { zcashTx: txid } });
      return txid;
    } catch (e) { return this.fail('deposit:send', e); }
  }
  async trackDeposit(opts) {
    this.need('depositing');
    const st = await O.waitStatus(this.d.oneclick, this.s.deposit.depositAddress, { depositMemo: this.s.deposit.depositMemo, ...opts });
    const ok = st.status === 'SUCCESS';
    this.emit({ phase: 'ready', deposit: { ...this.s.deposit, status: st.status, doneAt: this.d.now(), evidence: O.evidence(st) } }, { step: 'deposit:done', ok, evidence: O.evidence(st) });
    return st;
  }

  // ---- 3. buy as nobody ----
  /**
   * Read the coin, simulate the round trip on mainnet state, size the bag, quote pocket → bag.
   * privacy: { noiseBps, delayMin, delayMax } (ms). Nothing moves.
   */
  async prepareBuy({ token, bnbIn, slippageBps = 1000, privacy = {} }) {
    this.need('ready');
    const rpc = this.d.rpc;
    try {
      const coin = await B.readCoin(rpc, token);
      if (coin.unsupported) throw Object.assign(new Error(coin.unsupported), { code: 'UNSUPPORTED_COIN' });
      const plan = privacyPlan({ amount: bnbIn, random: this.d.random, ...privacy });
      const [sim, gp] = await Promise.all([B.simulateRoundTrip(rpc, coin, plan.amount).catch(() => null), B.gasPrice(rpc)]);
      const budget = B.bagBudget(coin.venue, plan.amount, gp);
      const n = this.s.nextBag;
      const bagAddr = K.bagAddress(this.secret, n);
      let fund = null;
      if (this.s.mode === 'confidential') {
        const q = O.qFundBag({ account: this.s.pocket.account, bag: bagAddr, bnbOut: budget.total, appFeeBps: this.d.appFeeBps });
        fund = (await this.d.oneclick.quote(q));
      }
      const warn = [WARNINGS.bagIsPublic];
      if (this.s.mode !== 'confidential') warn.push(WARNINGS[this.s.mode]);
      if (looksPairable({ depositAmountUsd: this.s.deposit?.quote?.amountInUsd, buyAmountUsd: fund?.quote?.amountInUsd, depositAt: this.s.deposit?.doneAt, now: this.d.now() })) warn.push(WARNINGS.sameSize);
      return this.emit({ bag: { n, address: bagAddr, coin, plan: { amount: plan.amount.toString(), delayMs: plan.delayMs }, slippageBps, sim, gasPrice: gp.toString(), budget: { total: budget.total.toString(), gasWei: budget.gasWei.toString() }, fund: fund && { quote: fund.quote, signature: fund.signature, depositAddress: fund.quote.depositAddress }, warn } }, { step: 'buy:prepare', ok: true });
    } catch (e) { return this.fail('buy:prepare', e); }
  }
  /** Sign the pocket → bag intent and submit it (confidential mode). */
  async fundBag() {
    this.need('ready');
    const bag = this.s.bag;
    if (!bag?.fund) throw new Error('Prepare the buy first');
    const w = this.signer();
    try {
      const gen = await this.d.oneclick.generateIntent({ depositAddress: bag.fund.depositAddress, signerId: this.s.pocket.account, standard: 'erc191' });
      const signed = await O.signGeneratedIntent(w, gen.intent);
      if (!this.d.broadcast) return { dryRun: true, signed, describe: O.describeIntent(gen.intent) };
      const sub = await this.d.oneclick.submitIntent(signed);
      return this.emit({ phase: 'bag:funding', nextBag: bag.n + 1, bag: { ...bag, intentHash: sub.intentHash } }, { step: 'bag:fund', ok: true, evidence: { intentHash: sub.intentHash } });
    } catch (e) { return this.fail('bag:fund', e); }
  }
  async waitBagFunded({ everyMs = 3000, timeoutMs = 30 * 60e3 } = {}) {
    this.need(['bag:funding', 'bag:waiting']);
    this.emit({ phase: 'bag:waiting' });
    const st = await O.waitStatus(this.d.oneclick, this.s.bag.fund.depositAddress, { everyMs: 5000, timeoutMs });
    if (st.status !== 'SUCCESS') return this.fail('bag:wait', new Error(`Funding ended as ${st.status}`));
    const end = this.d.now() + timeoutMs;
    let bal = 0n;
    while (this.d.now() < end) { bal = await B.bnbBalance(this.d.rpc, this.s.bag.address); if (bal > 0n) break; await this.d.sleep(everyMs); }
    if (this.s.bag.plan.delayMs > 0) await this.d.sleep(this.s.bag.plan.delayMs);
    return this.emit({ phase: 'bag:ready', bag: { ...this.s.bag, funded: bal.toString(), fundEvidence: O.evidence(st) } }, { step: 'bag:funded', ok: true, evidence: O.evidence(st) });
  }
  async buy() {
    this.need('bag:ready');
    const { coin, n, slippageBps } = this.s.bag;
    const rpc = this.d.rpc, w = this.bagWallet(n);
    try {
      const gp = await B.gasPrice(rpc);
      const bal = await B.bnbBalance(rpc, w.address);
      const gasReserve = (B.GAS.approve + B.GAS[coin.venue].sell + B.GAS.transfer) * gp * 2n + B.GAS[coin.venue].buy * gp * 2n;
      const spend = bal - gasReserve;
      if (spend <= 0n) throw new Error('Bag balance does not cover gas');
      const q = await B.quoteBuy(rpc, coin, spend, slippageBps);
      const tx = B.buildBuyTx(coin, { bnbIn: coin.venue === 'four' ? q.funds : spend, value: q.value, minOut: q.minOut, bag: w.address, maxPay: q.maxPay });
      const raw = await B.signTx(w, tx, { nonce: await B.nonceOf(rpc, w.address), gasPrice: gp });
      if (!this.d.broadcast) return { dryRun: true, tx, raw };
      const hash = await B.sendRaw(rpc, raw);
      const rc = await B.waitReceipt(rpc, hash);
      if (!rc.ok) throw new Error('Buy reverted: ' + hash);
      const tokens = await B.tokenBalance(rpc, coin.token, w.address);
      return this.emit({ phase: 'bag:holding', bag: { ...this.s.bag, buyTx: hash, tokens: tokens.toString() } }, { step: 'buy', ok: true, evidence: { bscTx: hash } });
    } catch (e) { return this.fail('buy', e); }
  }

  // ---- 4. sell, back to pocket ----
  async sell() {
    this.need('bag:holding');
    const { coin, n, slippageBps } = this.s.bag;
    const rpc = this.d.rpc, w = this.bagWallet(n);
    try {
      const gp = await B.gasPrice(rpc);
      let nonce = await B.nonceOf(rpc, w.address);
      const amount = await B.tokenBalance(rpc, coin.token, w.address);
      const q = await B.quoteSell(rpc, coin, amount, slippageBps);
      const txs = [];
      if ((await B.allowance(rpc, coin.token, w.address, B.spenderFor(coin))) < q.amount) txs.push(B.buildApproveTx(coin));
      txs.push(B.buildSellTx(coin, { amount: q.amount, minOut: q.minOut, bag: w.address }));
      const raws = [];
      for (const tx of txs) raws.push(await B.signTx(w, tx, { nonce: nonce++, gasPrice: gp }));
      if (!this.d.broadcast) return { dryRun: true, txs, raws, quote: q };
      const hashes = [];
      for (const raw of raws) { const h = await B.sendRaw(rpc, raw); hashes.push(h); const rc = await B.waitReceipt(rpc, h); if (!rc.ok) throw new Error('Sell step reverted: ' + h); }
      return this.emit({ phase: 'bag:selling', bag: { ...this.s.bag, sellTxs: hashes } }, { step: 'sell', ok: true, evidence: { bscTx: hashes } });
    } catch (e) { return this.fail('sell', e); }
  }
  /** Quote bag → pocket and send the bag's whole BNB balance (minus this transfer's gas) to the deposit address. */
  async returnToPocket({ destination } = {}) {
    this.need(['bag:selling', 'bag:holding', 'bag:ready']);
    const rpc = this.d.rpc, bag = this.s.bag, w = this.bagWallet(bag.n);
    try {
      const gp = await B.gasPrice(rpc);
      const bal = await B.bnbBalance(rpc, w.address);
      const amount = bal - B.GAS.transfer * gp;
      if (amount <= 0n) throw new Error('Nothing to return');
      const q = this.s.mode === 'confidential'
        ? O.qBagToPocket({ account: this.s.pocket.account, bag: w.address, amount, appFeeBps: this.d.appFeeBps })
        : O.qDirectBasic({ originAsset: O.ASSET.BNB, amount, refundTo: w.address, destinationAsset: destination.asset, recipient: destination.address, confidentiality: this.s.mode === 'basic' ? 'basic' : null, appFeeBps: this.d.appFeeBps });
      const r = await this.d.oneclick.quote(q);
      const tx = B.buildSweepTx({ to: r.quote.depositAddress, balance: bal, gasPrice: gp });
      const raw = await B.signTx(w, tx, { nonce: await B.nonceOf(rpc, w.address), gasPrice: gp, gasLimit: B.GAS.transfer });
      if (!this.d.broadcast) return { dryRun: true, quote: r.quote, tx, raw };
      const hash = await B.sendRaw(rpc, raw);
      try { await this.d.oneclick.submitDeposit(hash, r.quote.depositAddress); } catch { /* optional */ }
      this.emit({ phase: 'bag:returning', bag: { ...bag, returnTx: hash, returnQuote: r.quote } }, { step: 'return:sent', ok: true, evidence: { bscTx: hash } });
      const st = await O.waitStatus(this.d.oneclick, r.quote.depositAddress);
      return this.emit({ phase: 'ready', bag: null, lastBag: { ...bag, returnTx: hash, returnStatus: st.status, evidence: O.evidence(st) } }, { step: 'return:done', ok: st.status === 'SUCCESS', evidence: O.evidence(st) });
    } catch (e) { return this.fail('return', e); }
  }

  // ---- 5. cash out ----
  /** to: { asset: O.ASSET.ZEC, address: t-addr from NoirWallet } or any asset/address. amount in fromAsset base units. */
  async cashOut({ amount, fromAsset = O.ASSET.BNB, to }) {
    this.need('ready');
    if (this.s.mode !== 'confidential') throw new Error('Nothing is held in basic/public mode');
    try {
      const r = await this.d.oneclick.quote(O.qCashOut({ account: this.s.pocket.account, amount, fromAsset, destinationAsset: to.asset, recipient: to.address, appFeeBps: this.d.appFeeBps }));
      const gen = await this.d.oneclick.generateIntent({ depositAddress: r.quote.depositAddress, signerId: this.s.pocket.account, standard: 'erc191' });
      const signed = await O.signGeneratedIntent(this.signer(), gen.intent);
      if (!this.d.broadcast) return { dryRun: true, quote: r.quote, signed, describe: O.describeIntent(gen.intent) };
      const sub = await this.d.oneclick.submitIntent(signed);
      this.emit({ phase: 'cashout', cashout: { to, quote: r.quote, intentHash: sub.intentHash } }, { step: 'cashout:sent', ok: true, evidence: { intentHash: sub.intentHash } });
      const st = await O.waitStatus(this.d.oneclick, r.quote.depositAddress);
      const zec = to.asset === O.ASSET.ZEC;
      return this.emit({ phase: zec && st.status === 'SUCCESS' ? 'cashout:shield' : 'ready', cashout: { ...this.s.cashout, status: st.status, evidence: O.evidence(st) } }, { step: 'cashout:done', ok: st.status === 'SUCCESS', evidence: O.evidence(st) });
    } catch (e) { return this.fail('cashout', e); }
  }
  /** After a ZEC payout to NoirWallet's t-address: shield it. Returns the Zcash txid. */
  async shield() {
    this.need('cashout:shield');
    if (!this.d.broadcast) return { dryRun: true };
    try {
      const txid = await this.d.noir.shieldTransparent();
      return this.emit({ phase: 'ready', cashout: { ...this.s.cashout, shieldTx: txid } }, { step: 'shield', ok: true, evidence: { zcashTx: txid } });
    } catch (e) { return this.fail('shield', e); }
  }

  // ---- basic / public mode: one swap per leg, no pocket balance ----
  /** Shielded ZEC → BNB straight to bag #n (confidentiality basic, or none in public mode). */
  async quoteDirectBuy({ zats, refundTo, token, privacy = {} }) {
    this.need('ready');
    if (this.s.mode === 'confidential') throw new Error('Use quoteDeposit + prepareBuy in confidential mode');
    const n = this.s.nextBag, bag = K.bagAddress(this.secret, n);
    const plan = privacyPlan({ amount: zats, random: this.d.random, ...privacy });
    const q = O.qDirectBasic({ originAsset: O.ASSET.ZEC, amount: plan.amount, refundTo, destinationAsset: O.ASSET.BNB, recipient: bag, confidentiality: this.s.mode === 'basic' ? 'basic' : null, appFeeBps: this.d.appFeeBps });
    try {
      const r = await this.d.oneclick.quote(q);
      const coin = token ? await B.readCoin(this.d.rpc, token) : null;
      return this.emit({ phase: 'depositing', nextBag: n + 1, deposit: { source: { kind: 'noir', zats: plan.amount.toString(), refundTo }, quote: r.quote, signature: r.signature, depositAddress: r.quote.depositAddress, status: 'PENDING_DEPOSIT', at: this.d.now(), direct: true }, bag: { n, address: bag, coin, plan: { amount: plan.amount.toString(), delayMs: plan.delayMs }, slippageBps: 1000, warn: [WARNINGS.bagIsPublic, WARNINGS[this.s.mode]] } }, { step: 'direct:quote', ok: true });
    } catch (e) { return this.fail('direct:quote', e); }
  }
  /** After trackDeposit() of a direct buy, the bag holds BNB: move to bag:ready. */
  directFunded() { if (!this.s.bag) throw new Error('No bag'); return this.emit({ phase: 'bag:ready' }); }
}
