// Real-time screenshots via headless Chrome + CDP (animations run on the wall clock, unlike --screenshot).
// usage: node tools/cdp-shot.mjs <url> <out.png> <width> [height=900] [waitMs=5000] [full=1] [mobile=0] [js-before-shot]
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [url, out, w, h = '900', wait = '5000', full = '1', mobile = '0', js = ''] = process.argv.slice(2);
const CH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const port = 9300 + Math.floor(Math.random() * 500);
const prof = mkdtempSync(join(tmpdir(), 'notrail-cdp-'));
const chrome = spawn(CH, ['--headless=new', '--hide-scrollbars', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, '--window-size=' + w + ',' + h, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let targets;
for (let i = 0; i < 50; i++) {
  try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); break; } catch { await sleep(150); }
}
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pending = new Map();
const events = [];
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.method === 'Runtime.exceptionThrown') events.push('EXC ' + (d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text)); if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') events.push('ERR ' + d.params.args.map((a) => a.value || a.description).join(' ')); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });

const mob = mobile === '1';
await send('Emulation.setDeviceMetricsOverride', { width: +w, height: +h, deviceScaleFactor: 1, mobile: mob });
if (mob) await send('Emulation.setTouchEmulationEnabled', { enabled: true });
await send('Page.enable');
if (process.env.TRANSPARENT) await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
await send('Runtime.enable');
if (process.env.REDUCED) await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
await send('Page.navigate', { url });
await sleep(+wait);
if (js) { const r = await send('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true, replMode: true }); console.log('js →', JSON.stringify(r.result?.result?.value ?? r)); if (r.result?.exceptionDetails) console.log('js exc', r.result.exceptionDetails.exception?.description); await sleep(900); }
let clip;
if (full === '1') {
  const m = await send('Page.getLayoutMetrics');
  const ch = Math.ceil(m.result.cssContentSize.height);
  clip = { x: 0, y: 0, width: +w, height: ch, scale: 1 };
}
const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full === '1', ...(clip ? { clip } : {}) });
writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
console.log('saved', out, events.length ? '\n' + events.join('\n') : '(no errors)');
ws.close();
chrome.kill();
process.exit(0);
