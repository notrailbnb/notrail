// notrail app shell: make pocket → add money → buy as nobody → bags → sell / cash out.
// All chain work goes through ./engine-bridge.js. Mode (live-public / live-confidential / sim) comes from /api/config;
// /app?demo is the labelled simulation used for screenshots and the film.
import * as bridge from './engine-bridge.js';
import { icons } from './icons.js';

const $ = (s, r = document) => r.querySelector(s);
const view = $('#view');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ic = (n) => `<span class="ic" aria-hidden="true">${icons[n] || ''}</span>`;
const zipImg = (pose, cls = 'zip') => `<img class="${cls}" src="/brand/zip/${pose}.svg" alt="" width="200" height="200">`;
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '');
const usd = (n) => (n >= 1000 ? `$${Math.round(n).toLocaleString('en-US')}` : `$${(n || 0).toFixed(2)}`);
const bnb = (n, d = 4) => `${(+n || 0).toFixed(d).replace(/\.?0+$/, '') || '0'} BNB`;
const num = (n, d = 6) => (+n || 0).toFixed(d).replace(/\.?0+$/, '') || '0';
const mcap = (n) => (n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : `$${Math.round(n / 1000)}K`);
const big = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : num(n, 2));
const ext = (url, text) => `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${text}</a>`;
const MODE = bridge.mode;
const SIM = MODE === 'sim', PUB = MODE === 'live-public', CONF = MODE === 'live-confidential';
const W = typeof bridge.warnings === 'function' ? bridge.warnings() : {};
const T_RE = /^t[13][1-9A-HJ-NP-Za-km-z]{33}$/;

// ---------- chrome ----------
document.querySelectorAll('[data-ic]').forEach((n) => { n.innerHTML = icons[n.dataset.ic] || ''; });
if (SIM) { $('.sim-tag').hidden = false; $('.sim-note').hidden = false; }
else {
  const tag = $('.live-tag');
  tag.hidden = false;
  tag.textContent = PUB ? 'Live · public mode' : 'Live';
  tag.title = PUB ? 'Real chains. No partner key yet, so each buy is a plain NEAR Intents swap from your shielded ZEC.' : 'Real chains. Your pocket is a NEAR Confidential Intents balance.';
  const note = $('.live-note');
  note.hidden = false;
  note.textContent = `${PUB ? 'Public mode: the swap is visible on NEAR and the deposit and the bag’s funding can be paired by amount and time. ' : ''}Real money, unaudited code. Use small amounts.${bridge.config.reachable ? '' : ' (Server config unreachable: talking to NEAR Intents directly.)'}`;
  document.querySelectorAll('.menu .live-only').forEach((n) => { n.hidden = false; });
}
const tabs = $('.tabs'), menuBtn = $('.menu-btn'), menu = $('.menu');
menuBtn.addEventListener('click', () => { const open = menu.hidden; menu.hidden = !open; menuBtn.setAttribute('aria-expanded', String(open)); });
document.addEventListener('click', (e) => { if (!menu.hidden && !e.target.closest('.menu, .menu-btn')) { menu.hidden = true; menuBtn.setAttribute('aria-expanded', 'false'); } });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { menu.hidden = true; menuBtn.focus(); } });
let toastT;
function toast(msg, kind = '') {
  const t = $('.toast'); t.textContent = msg; t.className = `toast show ${kind}`;
  clearTimeout(toastT); toastT = setTimeout(() => (t.className = 'toast'), 3200);
}
function saveFile(name, text) {
  const blob = new Blob([text], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

// ---------- state ----------
const S = {
  view: 'welcome',
  backup: null, downloaded: false, confirmed: false, verified: false, fileMode: 'open',
  add: { from: null, asset: 'USDT', amount: '', refund: '', result: null, busy: false },
  buy: { addr: '', coin: null, amount: '0.1', delay: 'short', split: 1, refund: '', busy: false, result: null, err: '', quote: null, quoting: false, qErr: '' },
  cash: { to: 'zec', address: '', amount: '', result: null, busy: false },
  sell: null, sheet: null, noir: null, pass: '', remember: { a: '', b: '' },
};

function go(v, focus = true) {
  S.view = v;
  if (v === 'buy' && S.buy.result) S.buy = { ...S.buy, result: null };
  S.sheet = null;
  render();
  if (focus) { view.focus({ preventScroll: true }); scrollTo({ top: 0, behavior: 'instant' }); }
}

let rendering = 0;
async function render() {
  const my = ++rendering;
  const has = bridge.hasPocket();
  if (!has && !['welcome', 'backup'].includes(S.view)) S.view = 'welcome';
  if (has && !SIM && !bridge.isUnlocked() && !['welcome', 'backup'].includes(S.view)) S.view = 'unlock';
  const inside = has && !['welcome', 'backup', 'unlock', 'remember'].includes(S.view);
  tabs.hidden = !inside; menuBtn.hidden = !has;
  document.body.dataset.view = S.view;
  tabs.querySelectorAll('button').forEach((b) => b.setAttribute('aria-current', String(b.dataset.go === S.view || (['add', 'cash'].includes(S.view) && b.dataset.go === 'home'))));
  const R = { welcome, backup, unlock, remember, home, add, buy, bags, cash }[S.view] || welcome;
  let html;
  try { html = await R(); } catch (e) { html = errorCard(e); }
  if (my !== rendering) return; // a newer render started while this one was waiting on the chain
  view.innerHTML = html;
  view.querySelectorAll('[data-ic]').forEach((n) => { n.innerHTML = icons[n.dataset.ic] || ''; });
}
function errorCard(e) {
  return `<section class="hello">${zipImg('sleep', 'zip mid')}<h1>Can’t reach the chain.</h1><p class="lead">${esc(e?.message || e)}</p>
    <button class="btn big" type="button" data-act="retry">Try again</button></section>`;
}
async function noirInfo() { if (!S.noir) S.noir = await bridge.noirInfo().catch(() => ({ installed: false })); return S.noir; }

// ---------- views ----------
function welcome() {
  return `<section class="hello">
    ${zipImg('wave', 'zip big')}
    <h1>Make your pocket.</h1>
    <p class="lead">A pocket holds your money privately. Every coin you buy goes into a fresh bag that has never met your wallet.</p>
    <div class="stack">
      <button class="btn big" type="button" data-act="create">Make a pocket</button>
      <button class="btn big light" type="button" data-act="open-file">${ic('upload')}I have a key file</button>
    </div>
    <p class="fine">Your key is made in this browser and never sent anywhere.</p>
  </section>`;
}

function backup() {
  const b = S.backup;
  const ready = SIM ? S.downloaded && S.confirmed : S.verified;
  return `<section class="hello">
    ${zipImg('shush', 'zip big')}
    <h1>Save your key first.</h1>
    <p class="lead">This file is the only way into your pocket${SIM ? '' : ' and every bag'}. We don’t have a copy and can’t recover it.</p>
    <div class="card keycard">
      <div class="k">${ic('key')}</div>
      <div><b>Your key file</b><code>${esc(b?.fileName)}</code></div>
    </div>
    <button class="btn big ${S.downloaded ? 'light' : ''}" type="button" data-act="download">${ic(S.downloaded ? 'check' : 'down')}${S.downloaded ? 'Downloaded. Download again' : 'Download key file'}</button>
    ${SIM ? `<label class="check ${S.downloaded ? '' : 'off'}">
      <input type="checkbox" data-act="confirm" ${S.confirmed ? 'checked' : ''} ${S.downloaded ? '' : 'disabled'}>
      <span>I saved it somewhere safe, not only in Downloads.</span>
    </label>` : `<button class="btn big light ${S.verified ? 'done' : ''}" type="button" data-act="verify-file" ${S.downloaded && !S.verified ? '' : 'disabled'}>${ic(S.verified ? 'check' : 'upload')}${S.verified ? 'File checked. It opens this pocket' : 'Pick the file to check it'}</button>
    <p class="fine">Picking it proves the download worked. Move it somewhere safe, not only Downloads.</p>`}
    <button class="btn big mint" type="button" data-act="backup-done" ${ready ? '' : 'disabled'}>Continue to my pocket</button>
  </section>`;
}

function unlock() {
  const vault = bridge.hasVault();
  return `<section class="hello">
    ${zipImg('shush', 'zip big')}
    <h1>Open your pocket.</h1>
    <p class="lead">Your key is never stored in plain text and never sent anywhere. After a reload, pick your key file again.</p>
    <div class="stack">
      <button class="btn big" type="button" data-act="unlock-file">${ic('upload')}Pick my key file</button>
    </div>
    ${vault ? `<div class="card form"><label class="field"><span class="label">Or your passphrase on this device</span><input class="plain" type="password" autocomplete="current-password" data-act="pass" value="${esc(S.pass)}"></label><button class="btn big light" type="button" data-act="unlock-pass">Open with passphrase</button></div>` : ''}
  </section>`;
}

function remember() {
  const on = bridge.hasVault();
  return `<section>
    <div class="head-row"><button class="back" type="button" data-go="home" aria-label="Back">${ic('back')}</button><h1 class="h">This device</h1></div>
    <div class="card form">
      <p class="sub">${on ? 'This device remembers your pocket, encrypted with your passphrase.' : 'Optional: keep your key on this device, encrypted with a passphrase (PBKDF2 + AES-GCM, in this browser only). Your key file stays the real backup.'}</p>
      ${on ? `<button class="btn big light" type="button" data-act="vault-off">Stop remembering</button>` : `
      <label class="field"><span class="label">Passphrase</span><input class="plain" type="password" autocomplete="new-password" data-act="rem-a" value="${esc(S.remember.a)}"></label>
      <label class="field"><span class="label">Same again</span><input class="plain" type="password" autocomplete="new-password" data-act="rem-b" value="${esc(S.remember.b)}"></label>
      <p class="warn soft">${ic('info')}<span>Anyone with this browser and your passphrase can open the pocket. A shared or work computer is a bad place for it.</span></p>
      <button class="btn big" type="button" data-act="vault-on">Remember on this device</button>`}
    </div>
  </section>`;
}

async function home() {
  const [bal, bags] = await Promise.all([bridge.getBalance(), bridge.listBags()]);
  const bagsUsd = bags.reduce((a, b) => a + (b.valueUsd || 0), 0);
  const bagsList = `<section class="card list">
    <div class="list-head"><h2>Your bags</h2>${bags.length ? `<button class="link-btn" type="button" data-go="bags">See all</button>` : ''}</div>
    ${bags.length ? `<p class="sub">${bags.length} bag${bags.length > 1 ? 's' : ''} · ${usd(bagsUsd)}</p>${bags.slice(0, 3).map((b) => bagRow(b)).join('')}` : `<p class="empty">No bags yet. Each buy makes a new one.</p>`}
  </section>`;
  if (PUB) {
    return `<section class="pocket card butter">
      <div class="pocket-top"><span class="label">On your bags</span><span class="private">${ic('shut')}No line back to you</span></div>
      <div class="total">${usd(bagsUsd)}</div>
      <ul class="assets"><li><span class="sym">BNB</span><span class="amt">${(bal.assets[0]?.amount || 0).toFixed(4)}</span><span class="u">on your bags</span></li></ul>
      <div class="actions two">
        <button type="button" class="act" data-go="buy"><span class="r">${ic('cart')}</span>Buy</button>
        <button type="button" class="act" data-go="bags"><span class="r">${ic('bag')}</span>Bags</button>
      </div>
    </section>
    <p class="warn soft">${ic('info')}<span>Public mode: nothing is held for you. Each buy is paid straight from your shielded ZEC into a fresh bag, through a plain NEAR Intents swap anyone can see. What hides you is that the ZEC leaves your shielded balance.</span></p>
    ${bagsList}`;
  }
  const empty = bal.totalUsd < 0.01;
  return `<section class="pocket card butter">
    <div class="pocket-top"><span class="label">Your pocket</span><span class="private">${ic('shut')}${SIM ? 'Only you see this' : 'Not on a public chain'}</span></div>
    <div class="total">${usd(bal.totalUsd)}</div>
    <ul class="assets">${bal.assets.map((a) => `<li><span class="sym">${esc(a.symbol)}</span><span class="amt">${a.amount.toFixed(4)}</span><span class="u">${usd(a.usd)}</span></li>`).join('')}</ul>
    <div class="actions">
      <button type="button" class="act" data-go="add"><span class="r">${ic('down')}</span>Add money</button>
      <button type="button" class="act" data-go="buy" ${empty ? 'disabled' : ''}><span class="r">${ic('cart')}</span>Buy</button>
      <button type="button" class="act" data-go="cash" ${empty ? 'disabled' : ''}><span class="r">${ic('up')}</span>Cash out</button>
    </div>
  </section>
  ${CONF ? `<p class="fine">Held in NEAR Confidential Intents. Hidden from the public; NEAR’s private-shard operators can read it.</p>` : ''}
  ${empty ? `<section class="card nudge">${zipImg('coin', 'zip mid')}<div><h2>Add money to start.</h2><p>Shielded ZEC from NoirWallet is the strongest route. BNB works too.</p><button class="btn" type="button" data-go="add">Add money</button></div></section>` : ''}
  ${bagsList}`;
}

function avatar(sym) {
  const pal = [['#FFD447', '#1E1A2B'], ['#FF7AA8', '#1E1A2B'], ['#1E1A2B', '#FFD447'], ['#F2F0EA', '#1E1A2B']];
  const s = String(sym || '?');
  const [bg, fg] = pal[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % pal.length];
  return `<span class="cav" style="background:${bg};color:${fg}" aria-hidden="true">${esc([...s][0])}</span>`;
}
function bagRow(b, full = false) {
  const holding = !b.state || b.state === 'holding';
  const pnl = holding && b.costBnb > 0 ? (b.valueBnb / b.costBnb - 1) * 100 : 0;
  const right = holding
    ? `<span class="${Math.abs(pnl) < 0.05 ? 'flat' : pnl > 0 ? 'up' : 'down'}">${pnl >= 0.05 ? '+' : ''}${Math.abs(pnl) < 0.05 ? '0.0' : pnl.toFixed(1)}%</span>`
    : `<span class="note">${esc(b.stateLabel || b.state)}</span>`;
  const sheet = full && S.sheet?.id === b.id ? S.sheet : null;
  return `<div class="bag ${full ? 'full' : ''}">
    ${avatar(b.symbol)}
    <div class="bag-main"><b>$${esc(b.symbol)}</b><span class="addr"><code>${short(b.address)}</code>${full ? `<button class="mini" type="button" data-act="copy" data-v="${b.address}" aria-label="Copy bag address">${ic('copy')}</button>` : ''}</span></div>
    <div class="bag-val"><b>${bnb(b.state === 'awaiting-deposit' || b.state === 'funding' ? b.costBnb : b.valueBnb)}</b>${right}</div>
    ${full && b.canSell ? `<button class="btn small light" type="button" data-act="sell-open" data-id="${b.id}">Sell</button>` : ''}
    ${full && !SIM && b.canExit ? `<button class="btn small light" type="button" data-act="sheet" data-k="exit" data-id="${b.id}">Send out</button>` : ''}
  </div>
  ${full && !SIM ? `<div class="bag-tools">
    ${b.error ? `<p class="err">${esc(b.error)}</p>` : ''}
    <button class="link-btn" type="button" data-act="sheet" data-k="receipt" data-id="${b.id}">Receipt${b.evidence ? ` · ${b.evidence} proofs` : ''}</button>
    ${ext(b.bscscan, 'BscScan')}
    <button class="link-btn" type="button" data-act="sheet" data-k="key" data-id="${b.id}">Export bag key</button>
  </div>` : ''}
  ${full && b.deposit ? depositCard(b.deposit, { bagId: b.id }) : ''}
  ${full && S.sell?.id === b.id ? sellSheet(b) : ''}
  ${sheet ? sheetFor(b, sheet) : ''}`;
}

function sellSheet(b) {
  return `<div class="sheet" role="group" aria-label="Sell $${esc(b.symbol)}">
    <p>Sell how much? ${CONF || SIM ? 'The BNB goes back into your pocket.' : 'The BNB stays on the bag until you send it out.'}</p>
    <div class="seg" role="radiogroup" aria-label="Amount to sell">
      ${[25, 50, 100].map((p) => `<button type="button" role="radio" aria-checked="${S.sell.pct === p}" data-act="sell-pct" data-v="${p}">${p}%</button>`).join('')}
    </div>
    <div class="row-btns"><button class="btn small light" type="button" data-act="sell-cancel">Cancel</button><button class="btn small" type="button" data-act="sell-go" ${S.sell.busy ? 'disabled' : ''}>${S.sell.busy ? 'Selling…' : `Sell ${S.sell.pct}%`}</button></div>
  </div>`;
}

function sheetFor(b, sh) {
  if (sh.k === 'receipt') {
    const r = sh.data;
    return `<div class="sheet receipt" role="group" aria-label="Receipt">
      <p>Every step of this bag, with a public link you can check.</p>
      <ol class="evid">${(r.events || []).map((e) => `<li><span class="when">${esc(String(e.t || '').slice(11, 19))}</span><b>${esc(e.step)}</b>${e.status ? ` <em>${esc(e.status)}</em>` : ''}${e.ref ? `<code>${e.url ? ext(e.url, esc(short(e.ref))) : esc(short(e.ref))}</code>` : e.url ? ext(e.url, 'open') : ''}${e.note ? `<span class="d">${esc(e.note)}</span>` : ''}</li>`).join('')}</ol>
      <div class="row-btns"><button class="btn small light" type="button" data-act="sheet-close">Close</button><button class="btn small" type="button" data-act="receipt-save" data-id="${b.id}">${ic('down')}Download JSON</button></div>
    </div>`;
  }
  if (sh.k === 'key') {
    return `<div class="sheet" role="group" aria-label="Bag key">
      ${sh.data ? `<p>Private key of bag ${esc(short(b.address))} (${esc(sh.data.path)}). Import it in any EVM wallet to move what is on the bag.</p>
        <code class="keybox">${esc(sh.data.privateKey)}</code>
        <div class="row-btns"><button class="btn small light" type="button" data-act="sheet-close">Hide</button><button class="btn small" type="button" data-act="copy-key" data-id="${b.id}">${ic('copy')}Copy key</button></div>`
      : `<p class="warn">${ic('warn')}<span>Anyone with this key can take what is on this bag. Only show it on a screen nobody else can see.</span></p>
        <div class="row-btns"><button class="btn small light" type="button" data-act="sheet-close">Cancel</button><button class="btn small" type="button" data-act="key-show" data-id="${b.id}">Show key</button></div>`}
    </div>`;
  }
  if (sh.k === 'exit') {
    if (CONF) {
      return `<div class="sheet" role="group" aria-label="Send out"><p>Send all ${bnb(b.idleBnb)} on this bag back into your pocket.</p>
        <div class="row-btns"><button class="btn small light" type="button" data-act="sheet-close">Cancel</button><button class="btn small" type="button" data-act="exit-go" data-id="${b.id}" data-to="pocket" ${sh.busy ? 'disabled' : ''}>${sh.busy ? 'Sending…' : 'Back to pocket'}</button></div></div>`;
    }
    const to = sh.to || 'zec';
    return `<div class="sheet" role="group" aria-label="Send out">
      <p>Send all ${bnb(b.idleBnb)} on this bag out.</p>
      <div class="seg" role="radiogroup" aria-label="Send to"><button type="button" role="radio" aria-checked="${to === 'zec'}" data-act="exit-to" data-v="zec">ZEC t-address</button><button type="button" role="radio" aria-checked="${to === 'address'}" data-act="exit-to" data-v="address">0x address</button></div>
      <input class="plain" spellcheck="false" autocomplete="off" placeholder="${to === 'zec' ? 't1… (NoirWallet fills it in)' : '0x…'}" value="${esc(sh.address || '')}" data-act="exit-addr" aria-label="Destination address">
      ${to === 'zec' && S.noir?.installed && !S.noir?.connected ? `<button class="link-btn" type="button" data-act="noir-connect">Use my NoirWallet address</button>` : ''}
      <p class="warn soft">${ic('info')}<span>${to === 'zec' ? 'A transparent Zcash address is public. Shield it in NoirWallet once it lands.' : 'That address becomes linked to this bag. Never use the wallet you funded from.'}</span></p>
      <div class="row-btns"><button class="btn small light" type="button" data-act="sheet-close">Cancel</button><button class="btn small" type="button" data-act="exit-go" data-id="${b.id}" data-to="${to}" ${sh.busy ? 'disabled' : ''}>${sh.busy ? 'Sending…' : 'Send out'}</button></div>
    </div>`;
  }
  return '';
}

/** 1Click deposit instructions: amount, address, QR, NoirWallet button or install link. */
function depositCard(d, { bagId, depId } = {}) {
  const noir = S.noir || {};
  const zec = (d.asset || 'ZEC') === 'ZEC';
  const paid = !!d.zecTx;
  return `<div class="card deposit">
    <span class="label">${paid ? 'Paid from NoirWallet' : `Send exactly`}</span>
    <div class="dep-amt">${esc(d.amount)} ${esc(d.asset || 'ZEC')}</div>
    <div class="dep-row">
      <div class="qr">${d.qr || ''}</div>
      <div class="dep-main"><span class="label">To this ${zec ? 'Zcash' : ''} deposit address</span><code>${esc(d.depositAddress)}</code>
        <button class="link-btn" type="button" data-act="copy" data-v="${esc(d.depositAddress)}">Copy address</button>
        ${d.deadline ? `<span class="fine left">Valid until ${esc(new Date(d.deadline).toLocaleString())}</span>` : ''}</div>
    </div>
    ${zec && !paid ? (noir.installed
      ? `<button class="btn big" type="button" data-act="noir-pay" ${bagId ? `data-bag="${bagId}"` : `data-dep="${depId}"`}>${ic('shield')}Pay from shielded ZEC in NoirWallet</button>`
      : `<p class="warn soft">${ic('info')}<span>No NoirWallet in this browser. ${ext('https://chromewebstore.google.com/detail/noir-wallet/mfoghjbpfanobmnoemoepenjjcmfpmdn', 'Install NoirWallet')} or send from any wallet that pays from a <b>shielded</b> balance. Sending from a transparent address links it to this bag.</span></p>`) : ''}
    ${paid ? `<p class="fine left">${ext(`https://mainnet.zcashexplorer.app/transactions/${d.zecTx}`, 'Zcash transaction')} · NEAR Intents is swapping it (about 8 min).</p>` : ''}
    <p class="fine left">${ext(d.explorer, 'Track it on the NEAR Intents explorer')}</p>
  </div>`;
}

async function add() {
  const A = S.add;
  if (A.result) {
    const r = A.result;
    if (SIM) {
      return `<section class="hello">
        ${zipImg('coin', 'zip big')}
        <h1>Money’s in your pocket.</h1>
        <ol class="steps-done">${r.steps.map((s) => `<li class="${s.state}"><i>${ic(s.state === 'done' ? 'check' : 'clock')}</i><div><b>${esc(s.label)}</b><span>${esc(s.detail)}</span></div></li>`).join('')}</ol>
        <div class="card addrcard"><span class="label">Deposit address (simulated)</span><code>${esc(r.depositAddress)}</code></div>
        <div class="stack"><button class="btn big" type="button" data-go="buy">Buy something</button><button class="btn big light" type="button" data-act="add-reset">Add more</button></div>
      </section>`;
    }
    await noirInfo();
    const cur = (await bridge.listDeposits()).deposits.find((d) => d.id === r.id) || r;
    const done = cur.state === 'done';
    return `<section class="hello">
      ${zipImg('coin', 'zip big')}
      <h1>${done ? 'Money’s in your pocket.' : 'Send it, then relax.'}</h1>
      <ol class="steps-done">${cur.steps.map((s) => `<li class="${s.state}"><i>${ic(s.state === 'done' ? 'check' : 'clock')}</i><div><b>${esc(s.label)}</b><span>${esc(s.detail)}</span></div></li>`).join('')}</ol>
      ${done ? '' : depositCard(cur, { depId: cur.id })}
      <div class="stack"><button class="btn big" type="button" data-go="home">Back to my pocket</button><button class="btn big light" type="button" data-act="add-reset">Add more</button></div>
    </section>`;
  }
  const src = [
    ['zec', 'Shielded ZEC', 'From NoirWallet. The deposit doesn’t point at a public wallet.', 'Strongest'],
    ['bnb', 'BNB', 'From any BNB Chain wallet. Your deposit is visible from that wallet.', ''],
    ['other', 'Something else', 'USDT, USDC, ETH or SOL, swapped by NEAR Intents.', ''],
  ];
  const sym = A.from === 'zec' ? 'ZEC' : A.from === 'bnb' ? 'BNB' : A.asset;
  const noir = !SIM && A.from === 'zec' ? await noirInfo() : null;
  return `<section>
    <div class="head-row"><button class="back" type="button" data-go="home" aria-label="Back">${ic('back')}</button><h1 class="h">Add money</h1></div>
    <fieldset class="choices"><legend class="label">Pay from</legend>
      ${src.map(([k, t, d, badge]) => `<button type="button" class="choice ${A.from === k ? 'on' : ''}" data-act="add-from" data-v="${k}" aria-pressed="${A.from === k}">
        <span class="cic ${k}">${k === 'zec' ? ic('shield') : k === 'bnb' ? '<b>B</b>' : ic('split')}</span>
        <span class="ct"><b>${t}${badge ? ` <em>${badge}</em>` : ''}</b><span>${d}</span></span></button>`).join('')}
    </fieldset>
    ${A.from ? `<div class="card form">
      ${A.from === 'other' ? `<label class="field"><span class="label">Coin</span><select data-act="add-asset">${['USDT', 'USDC', 'ETH', 'SOL'].map((x) => `<option ${A.asset === x ? 'selected' : ''}>${x}</option>`).join('')}</select></label>` : ''}
      <label class="field"><span class="label">Amount</span><span class="amount"><input inputmode="decimal" autocomplete="off" placeholder="0.0" value="${esc(A.amount)}" data-act="add-amount" aria-label="Amount in ${sym}"><span class="unit">${sym}</span></span></label>
      ${!SIM ? refundField('add', A.from === 'zec' ? 'zec' : A.from === 'other' && A.asset === 'SOL' ? 'sol' : 'evm', A.refund, noir) : ''}
      ${A.from === 'bnb' ? `<p class="warn">${ic('warn')}<span>A BNB deposit shows up on BNB Chain as coming from your wallet. Wait a while before buying, and don’t buy the same amount.</span></p>` : ''}
      <button class="btn big" type="button" data-act="add-go" ${A.busy ? 'disabled' : ''}>${A.busy ? 'Working…' : 'Get deposit address'}</button>
      ${SIM ? `<p class="fine">Simulated: the amount is credited right away, no real transfer happens.</p>` : ''}
    </div>` : ''}
  </section>`;
}

/** Refund address input. kind 'zec' gets the NoirWallet connect / install row. */
function refundField(scope, kind, value, noir) {
  const label = kind === 'zec' ? 'Zcash refund address (t1…)' : kind === 'sol' ? 'Your Solana address for refunds' : 'Your 0x address for refunds';
  const noirRow = kind !== 'zec' ? '' : noir?.connected
    ? `<span class="fine left">${ic('check')} From NoirWallet</span>`
    : noir?.installed ? `<button class="link-btn" type="button" data-act="noir-connect">Connect NoirWallet to fill it in</button>`
      : `<span class="fine left">No NoirWallet here. ${ext(noir?.installUrl || 'https://chromewebstore.google.com/detail/noir-wallet/mfoghjbpfanobmnoemoepenjjcmfpmdn', 'Install it')} or type a t-address you own.</span>`;
  return `<label class="field"><span class="label">${label}</span><input class="plain" spellcheck="false" autocomplete="off" placeholder="${kind === 'zec' ? 't1…' : kind === 'sol' ? 'Solana address' : '0x…'}" value="${esc(value || (kind === 'zec' ? noir?.transparent || '' : ''))}" data-act="${scope}-refund"></label>${noirRow}
    ${kind === 'zec' ? `<p class="fine left">If NEAR Intents can’t finish, the ZEC comes back here. It’s a public address, so use a NoirWallet one.</p>` : ''}`;
}

const EXAMPLE = SIM ? '0x6c1f0b3fd2b9d82b7a3c4e1d9f0c8a5e2b4d7777' : '0x8cda5a4f3bf67d3cc3eb5dd94f5529155a55ffff'; // live: a real four.meme curve coin
async function buy() {
  const B = S.buy;
  if (B.result) return buyDone();
  const c = B.coin;
  const last = bridge.lastDeposit();
  const same = (SIM || CONF) && last && c && last.bnb > 0 && Math.abs(Number(B.amount) - last.bnb) / last.bnb < 0.1 && Date.now() - last.at < 30 * 60e3;
  const noir = PUB && c ? await noirInfo() : null;
  const q = B.quote;
  return `<section>
    <div class="head-row"><h1 class="h">Buy as nobody</h1></div>
    <div class="card form">
      <label class="field"><span class="label">Coin address</span>
        <span class="paste"><input placeholder="Paste a four.meme, flap.sh or PancakeSwap token" spellcheck="false" autocomplete="off" value="${esc(B.addr)}" data-act="buy-addr" aria-label="Token address"><button class="btn small" type="button" data-act="buy-read">Find</button></span></label>
      ${B.err ? `<p class="err">${esc(B.err)}</p>` : ''}
      ${!c ? `<button class="link-btn" type="button" data-act="buy-example">Try an example address</button>` : ''}
    </div>
    ${c ? `<div class="card coin">
      ${c.image ? `<img class="cav" src="${esc(c.image)}" alt="" width="60" height="60">` : avatar(c.symbol)}
      <div class="coin-main"><b>${esc(c.name)} <span>$${esc(c.symbol)}</span></b><span class="venue">on ${esc(c.venue)}${c.progress != null ? ` · curve ${Math.round(c.progress * 100)}% full` : ''}</span></div>
      <dl><div><dt>Price</dt><dd>$${c.priceUsd.toPrecision(3)}</dd></div><div><dt>Market cap</dt><dd>${mcap(c.mcapUsd)}</dd></div></dl>
    </div>
    <div class="card form">
      <label class="field"><span class="label">Spend${PUB ? '' : ' from your pocket'}</span><span class="amount"><input inputmode="decimal" autocomplete="off" value="${esc(B.amount)}" data-act="buy-amount" aria-label="Amount in BNB"><span class="unit">BNB</span></span></label>
      <div class="seg quick" role="group" aria-label="Quick amounts">${(PUB ? ['0.01', '0.05', '0.1', '0.25'] : ['0.05', '0.1', '0.25', '0.5']).map((v) => `<button type="button" data-act="buy-quick" data-v="${v}" aria-pressed="${B.amount === v}">${v}</button>`).join('')}</div>
      <div class="opt">
        <div class="opt-t">${ic('clock')}<div><b>Random delay</b><span>Wait a random while after the bag gets its BNB, so the buy doesn’t line up with your ${PUB ? 'ZEC payment' : 'deposit'}.</span></div></div>
        <div class="seg" role="radiogroup" aria-label="Random delay">${[['off', 'Off'], ['short', '1–5 min'], ['long', '5–30 min']].map(([k, t]) => `<button type="button" role="radio" aria-checked="${B.delay === k}" data-act="buy-delay" data-v="${k}">${t}</button>`).join('')}</div>
      </div>
      <div class="opt">
        <div class="opt-t">${ic('split')}<div><b>Split into bags</b><span>Spread the buy over a few fresh bags with slightly uneven amounts.${PUB ? ' Each bag is its own ZEC payment.' : ''}</span></div></div>
        <div class="seg" role="radiogroup" aria-label="Number of bags">${[1, 2, 3].map((n) => `<button type="button" role="radio" aria-checked="${B.split === n}" data-act="buy-split" data-v="${n}">${n} bag${n > 1 ? 's' : ''}</button>`).join('')}</div>
      </div>
      ${PUB ? refundField('buy', 'zec', B.refund, noir) : ''}
      ${same ? `<p class="warn">${ic('warn')}<span>You added about ${bnb(last.bnb, 3)} a few minutes ago. Buying the same size right after is the easiest way to be matched. Change the amount or turn on a delay.</span></p>` : ''}
      ${quoteCard(q, B)}
      <div class="route" aria-label="Route"><span><b>${PUB ? 'Your ZEC' : 'Your pocket'}</b>${PUB ? 'shielded' : 'private'}</span>${ic('arrow')}<span><b>Fresh bag${B.split > 1 ? 's' : ''}</b>new address</span>${ic('arrow')}<span><b>$${esc(c.symbol)}</b>${esc(c.venue)} · ${esc(q?.route || c.route || 'direct')}</span></div>
      ${PUB && q?.pairingWarning ? `<p class="warn">${ic('warn')}<span>${esc(q.pairingWarning)} Your ZEC payment and the bag’s BNB can be paired by amount and time; the delay and split help.</span></p>` : ''}
      <button class="btn big" type="button" data-act="buy-go" ${B.busy || (!SIM && !q) ? 'disabled' : ''}>${B.busy ? 'Making your bag…' : PUB ? 'Get my ZEC deposit address' : 'Buy as nobody'}</button>
    </div>` : `<div class="hint">${zipImg('bag', 'zip mid')}<p>Paste a coin. notrail makes a brand-new bag for it, ${PUB ? 'your shielded ZEC pays it' : 'pays from your pocket'}, and the bag buys.</p></div>`}
  </section>`;
}

function quoteCard(q, B) {
  if (B.quoting) return `<div class="quote"><p class="sub">${ic('clock')} Simulating the round trip on BNB Chain…</p></div>`;
  if (B.qErr) return `<p class="err">${esc(B.qErr)}</p>`;
  if (!q) return '';
  const rows = [
    ['You get about', q.tokensOut != null ? `${big(q.tokensOut)} $${esc(q.symbol)}` : '—'],
    ['If you sold right away', q.roundTripLossPct != null ? `−${q.roundTripLossPct.toFixed(1)}% <span class="d">${q.sim ? 'made-up preview number' : 'taxes + fees, simulated on mainnet state'}</span>` : '<span class="d">couldn’t simulate</span>'],
    [`Gas kept on ${q.bags > 1 ? 'each bag' : 'the bag'}`, `${num(q.gasReserveBnb, 6)} BNB <span class="d">${num(q.gasPriceGwei, 3)} gwei, leftovers come back</span>`],
    [`${q.bags > 1 ? `${q.bags} bags get` : 'The bag gets'}`, `${num(q.bagsBnb, 6)} BNB`],
    [PUB ? 'You send' : 'From your pocket', `${num(q.funding.amountIn, 8)} ${q.funding.asset} <span class="d">${usd(q.funding.usd)} incl. NEAR Intents fees${q.funding.timeEstimate ? ` · ~${Math.round(q.funding.timeEstimate / 60)} min` : ''}</span>`],
  ];
  if (q.routerFeeBps) rows.push(['notrail fee', `${(q.routerFeeBps / 100).toFixed(2)}% <span class="d">NotrailRouter, each way</span>`]);
  return `<div class="quote" aria-label="What it really costs">
    <span class="label">What it really costs${q.sim ? ' (simulated)' : ''}</span>
    <dl>${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
    ${q.warnings.map((w) => `<p class="warn soft">${ic('info')}<span>${esc(w)}</span></p>`).join('')}
  </div>`;
}

async function buyDone() {
  const r = S.buy.result;
  if (SIM) {
    const waited = r.bag.delay !== 'off', many = r.bags.length > 1;
    return `<section class="hello">
      ${zipImg('bag', 'zip big')}
      <h1>${waited ? 'Queued, quietly.' : 'Bought, quietly.'}</h1>
      <p class="lead">${many ? `${r.bags.length} fresh bags ${waited ? 'will buy' : 'hold'}` : `A fresh bag ${waited ? 'will buy' : 'holds'}`} your $${esc(r.bag.symbol)}${waited ? ' after a random wait' : ''}. ${many ? 'None of them has ever' : 'It has never'} met your wallet.</p>
      <div class="card list">${r.bags.map((b) => `<div class="bag"><span class="cav new" aria-hidden="true">${ic('bag')}</span><div class="bag-main"><b>Bag ${esc(b.id.slice(0, 4))}</b><span class="addr"><code>${short(b.address)}</code></span></div><div class="bag-val"><b>${bnb(b.costBnb)}</b><span class="note">${b.delay === 'off' ? 'bought' : 'random wait'}</span></div></div>`).join('')}</div>
      <details class="txs"><summary>Transactions (simulated)</summary><ul>${r.txs.map((t) => `<li><span>${t.kind === 'fund' ? 'Fund bag' : 'Buy'} · ${t.chain === 'near' ? 'NEAR' : 'BNB Chain'}</span><code>${short(t.hash)}</code></li>`).join('')}</ul></details>
      <div class="stack"><button class="btn big" type="button" data-go="bags">See my bags</button><button class="btn big light" type="button" data-act="buy-again">Buy another</button></div>
    </section>`;
  }
  await noirInfo();
  const ids = new Set(r.bags.map((b) => b.id));
  const now = (await bridge.listBags()).filter((b) => ids.has(b.id));
  const many = r.bags.length > 1;
  const waiting = now.some((b) => b.state === 'awaiting-deposit');
  return `<section class="hello">
    ${zipImg('bag', 'zip big')}
    <h1>${waiting ? 'Pay the bag, quietly.' : 'Your bag is on it.'}</h1>
    <p class="lead">${waiting ? `${many ? `${r.bags.length} fresh bags wait` : 'A fresh bag waits'} for your shielded ZEC. Once NEAR Intents delivers the BNB, ${many ? 'each bag buys' : 'it buys'} your $${esc(r.bag.symbol)}${r.bag.delay !== 'off' ? ' after a random wait' : ''}. Keep this tab open.` : `${many ? 'The bags are' : 'The bag is'} being funded from your pocket by a signed intent, then ${many ? 'each buys' : 'it buys'}. Keep this tab open.`}</p>
    <div class="card list">${now.map((b) => `<div class="bag"><span class="cav new" aria-hidden="true">${ic('bag')}</span><div class="bag-main"><b>Bag ${esc(short(b.address))}</b><span class="addr"><code>${esc(b.path)}</code></span></div><div class="bag-val"><b>${bnb(b.costBnb)}</b><span class="note">${esc(b.stateLabel)}</span></div></div>
      ${b.deposit ? depositCard(b.deposit, { bagId: b.id }) : ''}`).join('')}</div>
    ${r.txs.length ? `<details class="txs"><summary>Proofs</summary><ul>${r.txs.map((t) => `<li><span>Fund bag · NEAR Intents</span><code>${ext(t.url, esc(short(t.hash)))}</code></li>`).join('')}</ul></details>` : ''}
    <div class="stack"><button class="btn big" type="button" data-go="bags">See my bags</button><button class="btn big light" type="button" data-act="buy-again">Buy another</button></div>
  </section>`;
}

async function bags() {
  const list = await bridge.listBags();
  if (!SIM) await noirInfo();
  return `<section>
    <div class="head-row"><h1 class="h">Your bags</h1></div>
    <p class="sub intro">Each bag is a one-time BNB Chain address. Its trades are public; who owns it isn’t.</p>
    ${list.length ? `<div class="card list">${list.map((b) => bagRow(b, true)).join('')}</div>` : `<div class="hint">${zipImg('sleep', 'zip mid')}<p>No bags yet. Buy a coin and it lands in a fresh one.</p><button class="btn" type="button" data-go="buy">Buy something</button></div>`}
    ${!SIM ? `<p class="fine"><button class="link-btn" type="button" data-act="pocket-receipt">Download all activity (JSON, no keys)</button></p>` : ''}
  </section>`;
}

async function cash() {
  const C = S.cash;
  if (C.result) {
    return `<section class="hello">${zipImg('wave', 'zip big')}<h1>On its way out.</h1>
      <ol class="steps-done">${C.result.steps.map((s) => `<li class="${s.state}"><i>${ic(s.state === 'done' ? 'check' : 'clock')}</i><div><b>${esc(s.label)}</b><span>${esc(s.detail)}</span></div></li>`).join('')}</ol>
      ${C.result.txs?.[0]?.url ? `<p class="fine">${ext(C.result.txs[0].url, 'Track the payout on the NEAR Intents explorer')}</p>` : ''}
      ${!SIM && C.to === 'zec' && S.noir?.installed ? `<button class="btn big light" type="button" data-act="noir-shield" data-id="${esc(C.result.id)}">${ic('shield')}Shield it in NoirWallet</button>` : ''}
      <button class="btn big" type="button" data-act="cash-reset">Back to my pocket</button></section>`;
  }
  const bal = await bridge.getBalance();
  const max = bal.assets.find((a) => a.symbol === 'BNB')?.amount || 0;
  const noir = !SIM && C.to === 'zec' ? await noirInfo() : null;
  return `<section>
    <div class="head-row"><button class="back" type="button" data-go="home" aria-label="Back">${ic('back')}</button><h1 class="h">Cash out</h1></div>
    <fieldset class="choices"><legend class="label">Send to</legend>
      <button type="button" class="choice ${C.to === 'zec' ? 'on' : ''}" data-act="cash-to" data-v="zec" aria-pressed="${C.to === 'zec'}"><span class="cic zec">${ic('shield')}</span><span class="ct"><b>Shielded ZEC <em>Strongest</em></b><span>Paid to a fresh Zcash address, then shielded in NoirWallet.</span></span></button>
      <button type="button" class="choice ${C.to === 'address' ? 'on' : ''}" data-act="cash-to" data-v="address" aria-pressed="${C.to === 'address'}"><span class="cic other">${ic('out')}</span><span class="ct"><b>An address I type</b><span>Any chain NEAR Intents supports. That address becomes linked to this payout.</span></span></button>
    </fieldset>
    <div class="card form">
      ${C.to === 'address' ? `<label class="field"><span class="label">Address</span><input class="plain" spellcheck="false" autocomplete="off" placeholder="0x… or t1…" value="${esc(C.address)}" data-act="cash-addr"></label>` : ''}
      ${!SIM && C.to === 'zec' ? `<label class="field"><span class="label">Zcash t-address</span><input class="plain" spellcheck="false" autocomplete="off" placeholder="t1…" value="${esc(C.address || noir?.transparent || '')}" data-act="cash-addr"></label>${noir?.installed && !noir?.connected ? `<button class="link-btn" type="button" data-act="noir-connect">Connect NoirWallet to fill it in</button>` : !noir?.installed ? `<span class="fine left">${ext(noir?.installUrl || '#', 'Install NoirWallet')} to shield it after.</span>` : ''}` : ''}
      <label class="field"><span class="label">Amount <button class="link-btn" type="button" data-act="cash-max" data-v="${max}">Max ${bnb(max)}</button></span><span class="amount"><input inputmode="decimal" autocomplete="off" placeholder="0.0" value="${esc(C.amount)}" data-act="cash-amount" aria-label="Amount in BNB"><span class="unit">BNB</span></span></label>
      <p class="warn soft">${ic('info')}<span>Never cash out to the wallet you funded from. That would draw the line straight back.</span></p>
      <button class="btn big" type="button" data-act="cash-go" ${C.busy ? 'disabled' : ''}>${C.busy ? 'Working…' : 'Cash out'}</button>
    </div>
  </section>`;
}

// ---------- actions ----------
function download() { saveFile(S.backup.fileName, S.backup.backupJson); S.downloaded = true; render(); }

async function readCoin() {
  S.buy.err = ''; S.buy.coin = null; S.buy.quote = null; S.buy.qErr = '';
  render();
  try { S.buy.coin = await bridge.readCoin(S.buy.addr); } catch (e) { S.buy.err = e.message; }
  render();
  if (S.buy.coin) requote();
}
let qT, qSeq = 0;
function requote(wait = 0) {
  clearTimeout(qT);
  qT = setTimeout(async () => {
    const B = S.buy;
    if (!B.coin || B.result) return;
    const my = ++qSeq;
    B.quoting = true; B.qErr = ''; render();
    try {
      const q = await bridge.quoteBuy({ token: B.coin.address, bnbAmount: B.amount, split: B.split, refundTo: B.refund });
      if (my === qSeq) B.quote = q;
    } catch (e) { if (my === qSeq) { B.quote = null; B.qErr = e.message; } }
    if (my === qSeq) { B.quoting = false; render(); }
  }, wait);
}
async function openSheet(k, id) {
  if (k === 'receipt') S.sheet = { id, k, data: await bridge.receipt(id) };
  else if (k === 'exit') { await noirInfo(); S.sheet = { id, k, to: 'zec', address: S.noir?.transparent || '' }; }
  else S.sheet = { id, k, data: null };
  S.sell = null;
  render();
}

view.addEventListener('click', async (e) => {
  if (e.target.closest('a[href]')) return;
  const g = e.target.closest('[data-go]');
  if (g && !g.disabled) return go(g.dataset.go);
  const t = e.target.closest('[data-act]');
  if (!t) return;
  const a = t.dataset.act, v = t.dataset.v;
  try {
    switch (a) {
      case 'retry': render(); break;
      case 'create': S.backup = await bridge.createPocket(); S.downloaded = false; S.confirmed = false; S.verified = false; go('backup'); break;
      case 'open-file': S.fileMode = 'open'; $('#keyfile').click(); break;
      case 'verify-file': S.fileMode = 'verify'; $('#keyfile').click(); break;
      case 'unlock-file': S.fileMode = 'unlock'; $('#keyfile').click(); break;
      case 'unlock-pass': await bridge.unlock({ passphrase: S.pass }); S.pass = ''; toast('Pocket open.', 'ok'); go('home'); break;
      case 'vault-on': if (S.remember.a !== S.remember.b) throw new Error('The two passphrases differ.'); await bridge.rememberOnDevice(S.remember.a); S.remember = { a: '', b: '' }; toast('This device remembers your pocket.', 'ok'); go('home'); break;
      case 'vault-off': bridge.forgetVault(); toast('This device no longer remembers it.'); render(); break;
      case 'download': download(); break;
      case 'backup-done': S.backup = null; go('home'); toast('Pocket ready. Only you can open it.', 'ok'); break;
      case 'add-from': S.add.from = v; render(); break;
      case 'add-go': S.add.busy = true; render(); S.add.result = await bridge.deposit({ from: S.add.from, asset: S.add.asset, amount: S.add.amount, refundTo: S.add.refund }); S.add.busy = false; render(); break;
      case 'add-reset': S.add = { from: null, asset: 'USDT', amount: '', refund: S.add.refund, result: null, busy: false }; render(); break;
      case 'buy-read': await readCoin(); break;
      case 'buy-example': S.buy.addr = EXAMPLE; await readCoin(); break;
      case 'buy-quick': S.buy.amount = v; render(); requote(); break;
      case 'buy-delay': S.buy.delay = v; render(); break;
      case 'buy-split': S.buy.split = +v; render(); requote(); break;
      case 'buy-go': {
        S.buy.busy = true; render();
        S.buy.result = await bridge.buy({ token: S.buy.coin.address, bnbAmount: S.buy.amount, delay: S.buy.delay, split: S.buy.split, refundTo: S.buy.refund });
        S.buy.busy = false; render(); scrollTo({ top: 0, behavior: 'instant' }); break;
      }
      case 'buy-again': S.buy = { ...S.buy, addr: '', coin: null, result: null, quote: null }; render(); break;
      case 'noir-connect': { const n = await bridge.connectNoir(); S.noir = n; if (n.transparent) { S.buy.refund = S.buy.refund || n.transparent; S.add.refund = S.add.refund || n.transparent; if (S.sheet?.k === 'exit') S.sheet.address = n.transparent; if (S.view === 'cash') S.cash.address = S.cash.address || n.transparent; } toast('NoirWallet connected.', 'ok'); render(); if (S.view === 'buy') requote(); break; }
      case 'noir-pay': { t.disabled = true; const r = await bridge.payWithNoir(t.dataset.bag ? { bag: t.dataset.bag } : { deposit: t.dataset.dep }); toast('Sent from your shielded ZEC.', 'ok'); render(); console.info('zcash tx', r.txid); break; }
      case 'noir-shield': { const r = await bridge.shieldInNoir(t.dataset.id); toast('Shielding in NoirWallet.', 'ok'); console.info('zcash shield tx', r.txid); break; }
      case 'sell-open': S.sell = { id: t.dataset.id, pct: 100, busy: false }; S.sheet = null; render(); break;
      case 'sell-pct': S.sell.pct = +v; render(); break;
      case 'sell-cancel': S.sell = null; render(); break;
      case 'sell-go': { S.sell.busy = true; render(); const r = await bridge.sell({ bag: S.sell.id, percent: S.sell.pct }); S.sell = null; render(); toast(`${bnb(r.bnbBack)} ${PUB ? 'on the bag' : 'back in your pocket'}.`, 'ok'); break; }
      case 'sheet': await openSheet(t.dataset.k, t.dataset.id); break;
      case 'sheet-close': S.sheet = null; render(); break;
      case 'key-show': S.sheet = { id: t.dataset.id, k: 'key', data: await bridge.exportBagKey(t.dataset.id) }; render(); break;
      case 'copy-key': await navigator.clipboard?.writeText(S.sheet?.data?.privateKey || '').catch(() => {}); toast('Key copied. Clear your clipboard after.'); break;
      case 'receipt-save': { const rc = await bridge.receipt(t.dataset.id); saveFile(`notrail-receipt-${rc.bag.address.slice(2, 8)}.json`, JSON.stringify(rc, null, 2) + '\n'); break; }
      case 'pocket-receipt': { const rc = await bridge.pocketReceipt(); saveFile(`notrail-activity-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(rc, null, 2) + '\n'); break; }
      case 'exit-to': S.sheet.to = v; S.sheet.address = v === 'zec' ? S.noir?.transparent || '' : ''; render(); break;
      case 'exit-go': { S.sheet.busy = true; render(); await bridge.returnBag({ bag: t.dataset.id, to: t.dataset.to, address: S.sheet.address }); S.sheet = null; toast('Sent. The receipt has the transaction.', 'ok'); render(); break; }
      case 'copy': await navigator.clipboard?.writeText(v).catch(() => {}); toast('Address copied.'); break;
      case 'cash-to': S.cash.to = v; S.cash.address = ''; render(); break;
      case 'cash-max': S.cash.amount = String(+(+v).toFixed(6)); render(); break;
      case 'cash-go': S.cash.busy = true; render(); S.cash.result = await bridge.cashOut({ to: S.cash.to, address: S.cash.address || (S.cash.to === 'zec' ? S.noir?.transparent : ''), amount: S.cash.amount }); S.cash.busy = false; render(); break;
      case 'cash-reset': S.cash = { to: 'zec', address: '', amount: '', result: null, busy: false }; go('home'); break;
    }
  } catch (err) {
    S.add.busy = S.buy.busy = S.cash.busy = false; if (S.sell) S.sell.busy = false; if (S.sheet) S.sheet.busy = false;
    render(); toast(err.message || String(err), 'bad');
  }
});

view.addEventListener('input', (e) => {
  const a = e.target.dataset.act, v = e.target.value;
  if (a === 'add-amount') S.add.amount = v;
  else if (a === 'add-refund') S.add.refund = v.trim();
  else if (a === 'buy-addr') S.buy.addr = v;
  else if (a === 'buy-amount') { S.buy.amount = v; S.buy.quote = null; }
  else if (a === 'buy-refund') S.buy.refund = v.trim();
  else if (a === 'cash-addr') S.cash.address = v;
  else if (a === 'cash-amount') S.cash.amount = v;
  else if (a === 'exit-addr' && S.sheet) S.sheet.address = v.trim();
  else if (a === 'pass') S.pass = v;
  else if (a === 'rem-a') S.remember.a = v;
  else if (a === 'rem-b') S.remember.b = v;
});
view.addEventListener('change', (e) => {
  const a = e.target.dataset.act;
  if (a === 'confirm') { S.confirmed = e.target.checked; render(); }
  if (a === 'add-asset') { S.add.asset = e.target.value; render(); }
  if (a === 'buy-amount') { render(); requote(); }
  if (a === 'buy-refund' && T_RE.test(S.buy.refund)) requote();
});
view.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  if (e.target.dataset.act === 'buy-addr') { e.preventDefault(); readCoin(); }
  if (e.target.dataset.act === 'pass') { e.preventDefault(); view.querySelector('[data-act="unlock-pass"]')?.click(); }
});
view.addEventListener('paste', (e) => { if (e.target.dataset.act === 'buy-addr') setTimeout(() => { S.buy.addr = e.target.value; readCoin(); }, 0); });

tabs.addEventListener('click', (e) => { const b = e.target.closest('[data-go]'); if (b) go(b.dataset.go); });
menu.addEventListener('click', (e) => {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  menu.hidden = true;
  if (t.dataset.act === 'forget' && confirm('Forget this pocket on this device? You can open it again only with your key file.')) { bridge.forgetPocket(); go('welcome'); }
  if (t.dataset.act === 'lock') { bridge.lock(); go('unlock'); }
  if (t.dataset.act === 'remember') go('remember');
});
$('#keyfile').addEventListener('change', async (e) => {
  const f = e.target.files?.[0]; e.target.value = '';
  if (!f) return;
  const text = await f.text();
  try {
    if (S.fileMode === 'verify') { await bridge.confirmBackup(text); S.verified = true; toast('Key file checked.', 'ok'); render(); }
    else if (S.fileMode === 'unlock') { await bridge.unlock({ fileText: text }); toast('Pocket open.', 'ok'); go('home'); }
    else { await bridge.loadPocket(text); toast('Pocket opened.', 'ok'); go('home'); }
  } catch (err) { toast(err.message, 'bad'); }
});

// keep values moving while you look at them; background follow-ups (deposit seen, bag bought) re-render too
const typing = () => { const a = document.activeElement; return a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName) && view.contains(a); };
const live = () => !typing() && !S.sell && !S.sheet?.busy && ['home', 'bags', 'add', 'buy'].includes(S.view) && (S.view !== 'buy' || S.buy.result) && (S.view !== 'add' || S.add.result);
setInterval(() => { if (live() && !S.sheet) render(); }, 15000);
bridge.onUpdate(() => { if (live()) render(); });

const params = new URLSearchParams(location.search);
// ?demo (simulated mode only): seed a pocket with a ZEC deposit and two bags — for screenshots and the film
if (SIM && params.has('demo') && !bridge.hasPocket()) {
  await bridge.createPocket();
  await bridge.deposit({ from: 'zec', amount: 30 });
  await bridge.buy({ token: '0x6c1f0b3fd2b9d82b7a3c4e1d9f0c8a5e2b4d7777', bnbAmount: 0.4, delay: 'short', split: 2 });
  await bridge.buy({ token: '0x9a41c07e55d3b2f1a8e6c4d2b0f9e7a5c3b1d888', bnbAmount: 0.25, delay: 'off', split: 1 });
}
const q = params.get('view');
S.view = bridge.hasPocket() ? (q && ['home', 'buy', 'bags', 'add', 'cash'].includes(q) ? q : 'home') : 'welcome';
if (S.view === 'add' && PUB) S.view = 'buy';
render();
