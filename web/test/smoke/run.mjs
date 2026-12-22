// Headless-Chrome smoke run of /app (CDP, no dependencies). Read-only: it reads a real four.meme coin over public RPC
// and asks NEAR Intents for DRY quotes only. It never asks for a deposit address and never signs a transaction.
//
//   1. start the real server in public mode:  NOTRAIL_ENV_FILE=<empty file> ONECLICK_API_KEY= PORT=4791 node server/server.mjs
//   2. node web/test/smoke/run.mjs [base=http://127.0.0.1:4791]
// Flow (live-public and sim): make pocket → download the key file → pick it again (gate) → Buy → paste a real
// four.meme token → the quote card shows. Screenshots → web/brand/shots/app-live-*.jpg
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.argv[2] || 'http://127.0.0.1:4791';
const TOKEN = '0x8cda5a4f3bf67d3cc3eb5dd94f5529155a55ffff'; // $TNFT, a BNB-quoted four.meme curve coin (contracts/test-fork)
const SHOTS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'brand', 'shots');
const CH = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function session(width, height, mobile) {
  const port = 9300 + Math.floor(Math.random() * 500);
  const prof = mkdtempSync(join(tmpdir(), 'notrail-smoke-'));
  const chrome = spawn(CH, ['--headless=new', '--hide-scrollbars', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, `--window-size=${width},${height}`, 'about:blank'], { stdio: 'ignore' });
  let targets;
  for (let i = 0; i < 60 && !targets; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); } catch { await sleep(150); } }
  const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0; const pending = new Map(), handlers = [], errors = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
    if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
    if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') errors.push(d.params.args.map((a) => a.value || a.description).join(' '));
    if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error') errors.push(d.params.entry.text + ' ' + (d.params.entry.url || ''));
    handlers.forEach((h) => h(d));
  };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const dl = mkdtempSync(join(tmpdir(), 'notrail-dl-'));
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable'); await send('DOM.enable');
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
  await send('Page.setInterceptFileChooserDialog', { enabled: true });
  const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'eval failed'); return r.result?.result?.value; };
  const waitFor = async (expr, ms = 30000, what = expr) => { const end = Date.now() + ms; while (Date.now() < end) { if (await ev(expr).catch(() => false)) return; await sleep(250); } throw new Error('timeout: ' + what); };
  const click = (sel) => ev(`(() => { const n = document.querySelector(${JSON.stringify(sel)}); if (!n) throw new Error('no ${sel.replace(/'/g, '')}'); n.click(); return true; })()`);
  const pickFile = async (sel, file) => {
    const got = new Promise((res) => handlers.push((d) => { if (d.method === 'Page.fileChooserOpened') res(d.params.backendNodeId); }));
    await click(sel);
    const backendNodeId = await Promise.race([got, sleep(8000).then(() => { throw new Error('file chooser did not open'); })]);
    await send('DOM.setFileInputFiles', { files: [file], backendNodeId });
  };
  const shot = async (name, full = true) => {
    let clip;
    if (full) { // grow the viewport to the page so fixed bars sit where a phone shows them, not mid-capture
      await ev('scrollTo(0, 0); true'); await sleep(250);
      const m = await send('Page.getLayoutMetrics'); const h = Math.ceil(m.result.cssContentSize.height);
      await send('Emulation.setDeviceMetricsOverride', { width, height: h, deviceScaleFactor: 1, mobile }); await sleep(400);
      clip = { x: 0, y: 0, width, height: h, scale: 1 };
    }
    const s = await send('Page.captureScreenshot', { format: 'jpeg', quality: 86, ...(clip ? { clip } : {}) });
    if (full) await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
    const out = join(SHOTS, name); writeFileSync(out, Buffer.from(s.result.data, 'base64')); console.log('  shot', out);
  };
  const close = () => { ws.close(); chrome.kill(); try { rmSync(dl, { recursive: true, force: true }); } catch { /* temp */ } };
  return { send, ev, waitFor, click, pickFile, shot, close, errors, dl };
}

async function run(label, url, { width = 1280, height = 900, mobile = false, prefix }) {
  console.log(`\n[${label}] ${url} ${width}x${height}`);
  const s = await session(width, height, mobile);
  try {
    await s.send('Page.navigate', { url });
    await s.waitFor(`!!document.querySelector('#view h1, #view .pocket')`, 20000, 'app rendered');
    const mode = await s.ev(`document.querySelector('.live-tag:not([hidden])')?.textContent || (document.querySelector('.sim-tag:not([hidden])') ? 'Simulated' : '?')`);
    console.log('  mode tag:', mode);
    if (label.startsWith('live')) {
      if (!/Live/.test(mode)) throw new Error('expected a Live tag, got ' + mode);
      await s.click('[data-act="create"]');
      await s.waitFor(`!!document.querySelector('[data-act="download"]')`, 10000, 'backup view');
      const gate = await s.ev(`document.querySelector('[data-act="backup-done"]').disabled`);
      if (!gate) throw new Error('Continue must be locked before the key file is checked');
      await s.click('[data-act="download"]');
      let file; for (let i = 0; i < 40 && !file; i++) { file = readdirSync(s.dl).find((f) => /^notrail-key-.*\.json$/.test(f)); await sleep(150); }
      if (!file) throw new Error('key file was not downloaded');
      console.log('  downloaded', file);
      await s.shot(`${prefix}-backup.jpg`, false);
      await s.pickFile('[data-act="verify-file"]', join(s.dl, file));
      await s.waitFor(`!document.querySelector('[data-act="backup-done"]').disabled`, 10000, 'file verified → Continue unlocked');
      await s.click('[data-act="backup-done"]');
      await s.waitFor(`!!document.querySelector('.pocket')`, 30000, 'home');
      await sleep(600);
      await s.shot(`${prefix}-home.jpg`);
    } else {
      await s.waitFor(`!!document.querySelector('.pocket')`, 20000, 'sim home');
      await s.shot(`${prefix}-home.jpg`);
    }
    await s.click('.tabs [data-go="buy"]');
    await s.waitFor(`!!document.querySelector('[data-act="buy-addr"]')`, 10000, 'buy view');
    const token = label.startsWith('live') ? TOKEN : '0x6c1f0b3fd2b9d82b7a3c4e1d9f0c8a5e2b4d7777';
    await s.ev(`(() => { const i = document.querySelector('[data-act="buy-addr"]'); i.value = ${JSON.stringify(token)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await s.click('[data-act="buy-read"]');
    await s.waitFor(`!!document.querySelector('.coin') || !!document.querySelector('#view .err')`, 30000, 'coin card');
    const err = await s.ev(`document.querySelector('#view .err')?.textContent || ''`);
    if (err) throw new Error('coin read failed: ' + err);
    await s.waitFor(`!!document.querySelector('.quote dl') || !!document.querySelector('.quote + .err, #view .card.form .err')`, 45000, 'quote card');
    const q = await s.ev(`[...document.querySelectorAll('.quote dl div')].map((d) => d.textContent.replace(/\\s+/g, ' ').trim())`);
    const coin = await s.ev(`document.querySelector('.coin-main')?.textContent.replace(/\\s+/g, ' ').trim()`);
    const route = await s.ev(`document.querySelector('.route')?.textContent.replace(/\\s+/g, ' ').trim()`);
    console.log('  coin:', coin); console.log('  route:', route); q.forEach((r) => console.log('  quote:', r));
    if (!q.length) throw new Error('quote did not show: ' + (await s.ev(`document.querySelector('#view .err')?.textContent || ''`)));
    if (label.startsWith('live') && !/direct/.test(route)) throw new Error('route line must say direct while the router is not deployed');
    const btn = await s.ev(`document.querySelector('[data-act="buy-go"]').textContent.trim()`);
    console.log('  button:', btn, '(not clicked: it would ask NEAR Intents for a real deposit address)');
        await s.shot(`${prefix}-quote.jpg`);
    const errs = s.errors.filter((e) => !/favicon/.test(e));
    if (errs.length) console.log('  console errors:\n   ' + errs.join('\n   '));
    return { ok: true, errors: errs };
  } finally { s.close(); }
}

const results = [];
for (const [label, url, opts] of [
  ['live-public desktop', `${BASE}/app`, { prefix: 'app-live-public' }],
  ['live-public mobile', `${BASE}/app`, { width: 390, height: 844, mobile: true, prefix: 'app-live-public-mobile' }],
  ['sim desktop', `${BASE}/app?demo`, { prefix: 'app-live-sim' }],
]) {
  try { results.push([label, await run(label, url, opts)]); } catch (e) { console.error(`  FAIL ${label}: ${e.message}`); results.push([label, { ok: false, error: e.message }]); }
}
console.log('\nsummary:'); results.forEach(([l, r]) => console.log(`  ${r.ok ? 'ok  ' : 'FAIL'} ${l}${r.error ? ' — ' + r.error : ''}${r.errors?.length ? ` (${r.errors.length} console errors)` : ''}`));
process.exit(results.every(([, r]) => r.ok) ? 0 : 1);
