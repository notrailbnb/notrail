// Records the REAL notrail app (/app on the local dev server, simulated engine) for the film's product beats.
// Every state is shot as layers so the film can scroll and tap like a phone:
//   page  = the whole scrollable page, with the sticky top bar, the tab bar and the toast hidden (visibility, layout kept)
//   bar   = the sticky top bar (logo + SIMULATED tag), drawn over the page at the top
//   tabs  = the floating tab bar of that state, drawn at its fixed spot
//   toast = the toast, when one is showing
//   taps  = page-space rects of the buttons the film taps
//   node record-ui.mjs [--base http://localhost:4790]   -> G:/notrail-render/film/ui/*.png + ui.json (read by film.html)
// Flow: seeded pocket (?demo) → Add money (shielded ZEC, 12) → money's in → pocket → buy $NOODLE (0.25 BNB) → bought,
// quietly → bags + sell sheet → sold, toast "… back in your pocket".
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
const require = createRequire(process.env.PLAYWRIGHT_FROM || import.meta.url) // set PLAYWRIGHT_FROM=<path>/package.json of a project that has playwright-core;
const { chromium } = require('playwright-core');
const A = process.argv.slice(2), arg = (k, d) => { const i = A.indexOf('--' + k); return i >= 0 ? A[i + 1] : d; };
const BASE = arg('base', 'http://localhost:4790'), OUT = 'G:/notrail-render/film/ui';
rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
// readCoin() maps the first 4 bytes of the address to a name + venue: this one is "Noodle $NOODLE on four.meme"
const NOODLE = '0x4e0d0110a7c39f52d81b6e0c4f2a9d73b5e18c0d';
const VW = 400, VH = 860, DSF = 2.5;

const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true,
  args: ['--hide-scrollbars', '--force-color-profile=srgb', '--font-render-hinting=none'] });
const ctx = await browser.newContext({ viewport: { width: VW, height: VH }, deviceScaleFactor: DSF, isMobile: true, hasTouch: true, acceptDownloads: true });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.error('PAGEERR', e.message));
const UI = { vw: VW, vh: VH, dsf: DSF, states: {} };
const wait = (ms) => page.waitForTimeout(ms);
const HIDE = 'film-hide';
await page.goto(BASE + '/app', { waitUntil: 'load' });
await page.evaluate(() => localStorage.clear());
await page.goto(BASE + '/app?demo', { waitUntil: 'load' });
await page.addStyleTag({ content: `.${HIDE} .bar, .${HIDE} .tabs, .${HIDE} .toast { visibility: hidden !important; } *{ caret-color: transparent !important; }` });
await wait(1200);

let barDone = false;
async function snap(id, taps = {}) {
  await page.evaluate(() => window.scrollTo(0, 0)); await wait(250);
  const S = { taps: {} };
  for (const [k, sel] of Object.entries(taps)) {
    S.taps[k] = await page.evaluate((sel) => { const e = document.querySelector(sel); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }; }, sel);
    if (!S.taps[k]) console.error('missing tap target', id, k, sel);
  }
  if (!barDone) {
    const bar = page.locator('.bar'); UI.bar = { f: 'bar.png', ...(await bar.boundingBox()) };
    await bar.screenshot({ path: `${OUT}/bar.png` }); barDone = true;
  }
  const tabs = page.locator('.tabs');
  if (await tabs.isVisible()) { S.tabs = { f: `${id}-tabs.png`, ...(await tabs.boundingBox()) }; await tabs.screenshot({ path: `${OUT}/${S.tabs.f}`, omitBackground: true }); }
  const toast = page.locator('.toast.show');
  if (await toast.count()) { S.toast = { f: `${id}-toast.png`, ...(await toast.boundingBox()) }; await toast.screenshot({ path: `${OUT}/${S.toast.f}`, omitBackground: true }); }
  await page.evaluate((c) => document.documentElement.classList.add(c), HIDE);
  S.h = await page.evaluate(() => document.documentElement.scrollHeight);
  S.f = `${id}.png`;
  await page.screenshot({ path: `${OUT}/${S.f}`, fullPage: true });
  await page.evaluate((c) => document.documentElement.classList.remove(c), HIDE);
  UI.states[id] = S;
  console.log(id, 'h', S.h, Object.keys(S.taps).join(','), S.tabs ? 'tabs' : '', S.toast ? 'toast' : '');
}
const click = async (sel) => { await page.locator(sel).first().click(); await wait(400); };

// ---- 1. add money from shielded ZEC
await click('.tabs [data-go="home"]');
await click('[data-go="add"]');
await click('[data-act="add-from"][data-v="zec"]');
await page.locator('[data-act="add-amount"]').fill('12');
await snap('add', { go: '[data-act="add-go"]', zec: '[data-act="add-from"][data-v="zec"]' });
await click('[data-act="add-go"]'); await wait(900);
await snap('added', { buy: '.stack [data-go="buy"]' });

// ---- 2. the pocket
await click('.tabs [data-go="home"]'); await wait(400);
await snap('pocket', { total: '.pocket .total', priv: '.pocket .private', buy: '.actions [data-go="buy"]' });

// ---- 3. buy $NOODLE as nobody
await click('.tabs [data-go="buy"]');
await page.locator('[data-act="buy-addr"]').fill(NOODLE);
await snap('buy0', { find: '[data-act="buy-read"]', addr: '[data-act="buy-addr"]' });
await click('[data-act="buy-read"]'); await wait(600);
await click('[data-act="buy-quick"][data-v="0.25"]');
await click('[data-act="buy-delay"][data-v="off"]');
await snap('buy', { coin: '.card.coin', amount: '[data-act="buy-amount"]', route: '.route', go: '[data-act="buy-go"]' });
await click('[data-act="buy-go"]'); await wait(1400);
await snap('bought', { bag: '.card.list .bag', bags: '.stack [data-go="bags"]' });

// ---- 4. sell → back into the pocket
await click('.stack [data-go="bags"]'); await wait(400);
await click('[data-act="sell-open"]');
await snap('sell', { bag: '.bag.full', go: '[data-act="sell-go"]', sheet: '.sheet' });
await click('[data-act="sell-go"]'); await wait(1100);
await snap('sold', { list: '.card.list' });

writeFileSync(`${OUT}/ui.json`, JSON.stringify(UI, null, 1));
console.log('ui ->', OUT);
await browser.close();
