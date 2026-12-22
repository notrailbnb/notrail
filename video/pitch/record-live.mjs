// Records the REAL notrail app in LIVE PUBLIC mode (no partner key) for the pitch's demo scene.
// Server: NOTRAIL_ENV_FILE=<empty file> ONECLICK_API_KEY= PORT=4791 node server/server.mjs
//   node record-live.mjs [--base http://localhost:4791] [--coin 0x…]  -> G:/notrail-render/pitch/ui-live/*.png + ui.json
// Flow (nothing is broadcast, no account, no funds): Make a pocket → forced key backup (download + pick the file back) →
// pocket (public mode) → Buy → paste a real four.meme coin → real coin card (chain + DexScreener) → real round-trip
// simulation on BSC mainnet state (eth_simulateV1) → real DRY 1Click ZEC→BNB quote. Stops before "Get my ZEC deposit address".
// The key file is written to a temp folder and deleted at the end. Key material never appears on screen.
// States are shot like ../film/record-ui.mjs: page (bar/tabs/toast hidden) + bar + tabs + toast layers + tap rects.
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
const require = createRequire(process.env.PLAYWRIGHT_FROM || import.meta.url) // PLAYWRIGHT_FROM=<path>/package.json of a project with playwright-core;
const { chromium } = require('playwright-core');
const A = process.argv.slice(2), arg = (k, d) => { const i = A.indexOf('--' + k); return i >= 0 ? A[i + 1] : d; };
const BASE = arg('base', 'http://localhost:4791'), OUT = arg('out', 'G:/notrail-render/pitch/ui-live');
const KEYDIR = 'G:/notrail-render/pitch/tmp-key';
// a real four.meme bonding-curve coin (BNB-quoted). Override with --coin if it graduates.
const COIN = arg('coin', '0x8cda5a4f3bf67d3cc3eb5dd94f5529155a55ffff');
const VW = 400, VH = 860, DSF = 2.5;
rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
rmSync(KEYDIR, { recursive: true, force: true }); mkdirSync(KEYDIR, { recursive: true });

const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true,
  args: ['--hide-scrollbars', '--force-color-profile=srgb', '--font-render-hinting=none'] });
const ctx = await browser.newContext({ viewport: { width: VW, height: VH }, deviceScaleFactor: DSF, isMobile: true, hasTouch: true, acceptDownloads: true });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.error('PAGEERR', e.message));
page.on('console', (m) => { if (m.type() === 'error') console.error('[page]', m.text().slice(0, 200)); });
const UI = { vw: VW, vh: VH, dsf: DSF, states: {}, coin: COIN, at: new Date().toISOString() };
let DIR = OUT, REC = UI;
const wait = (ms) => page.waitForTimeout(ms);
const HIDE = 'film-hide';
await page.goto(BASE + '/app', { waitUntil: 'load' });
await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
await page.goto(BASE + '/app', { waitUntil: 'load' });
await page.addStyleTag({ content: `.${HIDE} .bar, .${HIDE} .tabs, .${HIDE} .toast { visibility: hidden !important; } *{ caret-color: transparent !important; }` });
await wait(1500);

let barShots = {};
async function snap(id, taps = {}, o = {}) {
  await page.evaluate(() => window.scrollTo(0, 0)); await wait(250);
  const S = { taps: {} };
  for (const [k, sel] of Object.entries(taps)) {
    S.taps[k] = await page.evaluate((sel) => { const e = document.querySelector(sel); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }; }, sel);
    if (!S.taps[k]) console.error('missing tap target', id, k, sel);
  }
  // the top bar changes (menu key appears once a pocket exists) — keep one image per distinct bar
  const bar = page.locator('.bar');
  const barKey = await page.evaluate(() => (document.querySelector('.menu-btn')?.hidden ? 'bar0' : 'bar1'));
  if (!barShots[barKey]) { barShots[barKey] = { f: `${barKey}.png`, ...(await bar.boundingBox()) }; await bar.screenshot({ path: `${DIR}/${barKey}.png` }); REC.bars = barShots; }
  S.bar = barKey;
  const tabs = page.locator('.tabs');
  if (await tabs.isVisible()) { S.tabs = { f: `${id}-tabs.png`, ...(await tabs.boundingBox()) }; await tabs.screenshot({ path: `${DIR}/${S.tabs.f}`, omitBackground: true }); }
  const toast = page.locator('.toast.show');
  if (o.toast !== false && await toast.count()) { S.toast = { f: `${id}-toast.png`, ...(await toast.boundingBox()) }; await toast.screenshot({ path: `${DIR}/${S.toast.f}`, omitBackground: true }); }
  await page.evaluate((c) => document.documentElement.classList.add(c), HIDE);
  S.h = await page.evaluate(() => document.documentElement.scrollHeight);
  S.f = `${id}.png`;
  await page.screenshot({ path: `${DIR}/${S.f}`, fullPage: true });
  await page.evaluate((c) => document.documentElement.classList.remove(c), HIDE);
  REC.states[id] = S;
  console.log(id, 'h', S.h, Object.keys(S.taps).join(','), S.tabs ? 'tabs' : '', S.toast ? 'toast' : '');
}
const click = async (sel, ms = 400) => { await page.locator(sel).first().click(); await wait(ms); };

// ---- 1. make a pocket
await snap('welcome', { create: '[data-act="create"]' });
await click('[data-act="create"]', 700);
await snap('backup', { download: '[data-act="download"]' });
// ---- 2. forced key backup: download, then pick the same file back to prove it opens this pocket
const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('[data-act="download"]').click()]);
const keyFile = `${KEYDIR}/${dl.suggestedFilename()}`; await dl.saveAs(keyFile);
UI.keyFileName = dl.suggestedFilename();
await wait(500);
await snap('backup2', { verify: '[data-act="verify-file"]' }, { toast: false });
const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.locator('[data-act="verify-file"]').click()]);
await fc.setFiles(keyFile); await wait(900);
await snap('backup3', { done: '[data-act="backup-done"]', verify: '[data-act="verify-file"]' });
await click('[data-act="backup-done"]', 1500);
// ---- 3. the pocket (public mode)
await snap('pocket', { buy: '.actions [data-go="buy"]', warn: '.warn.soft' });
// ---- 4. buy: paste a real coin, read it, simulate, dry quote
await click('.tabs [data-go="buy"]', 600);
await page.locator('[data-act="buy-addr"]').fill(COIN);
await snap('buy0', { find: '[data-act="buy-read"]', addr: '[data-act="buy-addr"]' });
await click('[data-act="buy-read"]', 300);
await page.waitForSelector('.card.coin', { timeout: 30000 });
await click('[data-act="buy-quick"][data-v="0.05"]', 300);
await snap('coin', { coin: '.card.coin' }, { toast: false });
await page.waitForFunction(() => { const q = document.querySelector('.quote dl'); const e = document.querySelector('.card.form .err'); return q || e; }, null, { timeout: 60000 });
await wait(600);
const qErr = await page.evaluate(() => document.querySelector('.card.form .err')?.textContent || '');
if (qErr) console.error('QUOTE ERROR:', qErr);
await snap('quote', { coin: '.card.coin', quote: '.quote', rt: '.quote dl > div:nth-child(2)', send: '.quote dl > div:nth-child(5)', got: '.quote dl > div:nth-child(1)', route: '.route', warn: '.route + .warn', go: '[data-act="buy-go"]', amount: '[data-act="buy-amount"]' }, { toast: false });
UI.quote = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.quote dl > div')].map((d) => [d.querySelector('dt').innerText.trim(), d.querySelector('dd').innerText.trim()])));
UI.coinInfo = await page.evaluate(() => ({ name: document.querySelector('.coin-main b')?.innerText.trim(), venue: document.querySelector('.coin-main .venue')?.innerText.trim() }));
UI.quoteText = await page.evaluate(() => document.querySelector('.quote')?.innerText || '');
console.log(UI.quoteText);

writeFileSync(`${OUT}/ui.json`, JSON.stringify(UI, null, 1));
rmSync(KEYDIR, { recursive: true, force: true });   // the throwaway key file never outlives the recording
console.log('ui ->', OUT);

// ================= part 2: the labelled simulation (/app?demo) for deposit → buy → sell (same flow as ../film/record-ui.mjs)
const SIMOUT = arg('simout', 'G:/notrail-render/pitch/ui-sim');
rmSync(SIMOUT, { recursive: true, force: true }); mkdirSync(SIMOUT, { recursive: true });
const SIMUI = { vw: VW, vh: VH, dsf: DSF, states: {} };
DIR = SIMOUT; REC = SIMUI; barShots = {};
await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
await page.goto(BASE + '/app?demo', { waitUntil: 'load' });
await page.addStyleTag({ content: `.${HIDE} .bar, .${HIDE} .tabs, .${HIDE} .toast { visibility: hidden !important; } *{ caret-color: transparent !important; }` });
await wait(1200);
// readCoin() in the simulation maps the address to "Noodle $NOODLE on four.meme" (made-up coin)
const NOODLE = '0x4e0d0110a7c39f52d81b6e0c4f2a9d73b5e18c0d';
await click('.tabs [data-go="home"]');
await click('[data-go="add"]');
await click('[data-act="add-from"][data-v="zec"]');
await page.locator('[data-act="add-amount"]').fill('12');
await snap('add', { go: '[data-act="add-go"]', zec: '[data-act="add-from"][data-v="zec"]' });
await click('[data-act="add-go"]'); await wait(900);
await snap('added', { buy: '.stack [data-go="buy"]' });
await click('.tabs [data-go="home"]'); await wait(400);
await snap('pocket', { total: '.pocket .total', priv: '.pocket .private', buy: '.actions [data-go="buy"]' });
await click('.tabs [data-go="buy"]');
await page.locator('[data-act="buy-addr"]').fill(NOODLE);
await click('[data-act="buy-read"]'); await wait(600);
await click('[data-act="buy-quick"][data-v="0.25"]');
await click('[data-act="buy-delay"][data-v="off"]');
await snap('buy', { coin: '.card.coin', amount: '[data-act="buy-amount"]', route: '.route', go: '[data-act="buy-go"]' });
await click('[data-act="buy-go"]'); await wait(1400);
await snap('bought', { bag: '.card.list .bag', bags: '.stack [data-go="bags"]' });
await click('.stack [data-go="bags"]'); await wait(400);
await click('[data-act="sell-open"]');
await snap('sell', { bag: '.bag.full', go: '[data-act="sell-go"]', sheet: '.sheet' });
await click('[data-act="sell-go"]'); await wait(1100);
await snap('sold', { list: '.card.list' });
writeFileSync(`${SIMOUT}/ui.json`, JSON.stringify(SIMUI, null, 1));
console.log('sim ui ->', SIMOUT);
await browser.close();
