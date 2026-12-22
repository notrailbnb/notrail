// notrail pitch capture: serves pitch.html (+ zhh/web at /web/, the recorded app at /ui-live/ and /ui-sim/, ../film at /film/)
// on a private port, renders it frame by frame in headless Chrome and writes JPEG frames (G:/notrail-render/pitch/frames/h/f%04d.jpg).
// Writes timeline.json (cuts + sound events + narration) for the soundtrack and narration.srt (the text narration track).
// usage: node capture.mjs [--w 1920 --h 1080] [--sheet out.jpg --step 30 | --frames 1,2,3] [--still f --out x.jpg] [--timeline-only]
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { statfsSync, mkdirSync, rmSync, writeFileSync, createReadStream, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import path from 'node:path';
const require = createRequire(process.env.PLAYWRIGHT_FROM || import.meta.url) // PLAYWRIGHT_FROM=<path>/package.json of a project with playwright-core;
const { chromium } = require('playwright-core');
const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, '../..');
const RENDER = 'G:/notrail-render/pitch';
const A = process.argv.slice(2), arg = (k, d) => { const i = A.indexOf('--' + k); return i >= 0 ? A[i + 1] : d; }, has = (k) => A.includes('--' + k);
const W = +arg('w', 1920), H = +arg('h', 1080), CUT = H > W ? 'v' : 'h';
const sheet = arg('sheet', null), step = +arg('step', 30), still = arg('still', null);
const free = (d) => { const s = statfsSync(d); return (s.bavail * s.bsize) / 1e9; };
if (free('G:/') < 1.5) { console.error('G: < 1.5 GB free — refusing to render'); process.exit(1); }
mkdirSync(RENDER, { recursive: true });

const WEB = path.join(ROOT, 'web');
const MAP = [['/web/', WEB], ['/brand/', path.join(WEB, 'brand')], ['/ui-live/', path.resolve(`${RENDER}/ui-live`)], ['/ui-sim/', path.resolve(`${RENDER}/ui-sim`)], ['/pitch/', HERE]];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.json': 'application/json' };
const srv = http.createServer((req, res) => {
  const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const m = MAP.find(([p]) => u.startsWith(p));
  const p = m && path.join(m[1], u.slice(m[0].length));
  if (!p || !p.startsWith(m[1]) || !existsSync(p) || statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' });
  createReadStream(p).pipe(res);
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${srv.address().port}`;

const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true,
  args: ['--force-color-profile=srgb', '--hide-scrollbars', '--font-render-hinting=none'] });
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
page.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !/Failed to load resource/.test(m.text())) console.error('[page]', m.text()); });
page.on('pageerror', (e) => console.error('[pageerror]', e.message));
page.on('response', (r) => { if (r.status() >= 400) console.error('[http]', r.status(), r.url()); });
await page.goto(`${BASE}/pitch/pitch.html?w=${W}&h=${H}`);
await page.evaluate(() => window.__ready);
const FILM = await page.evaluate(() => window.FILM);
writeFileSync(path.join(HERE, 'timeline.json'), JSON.stringify({ W, H, ...FILM }));
const ts = (f) => { const ms = Math.round(f / FILM.fps * 1000), h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60; return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`; };
writeFileSync(path.join(HERE, 'narration.srt'), FILM.narr.map(([a, b, t], i) => `${i + 1}\n${ts(a)} --> ${ts(b)}\n${t}\n`).join('\n'));
const wide = await page.evaluate(() => { const c = document.createElement('canvas').getContext('2d'); c.font = "700 42px 'Fig'"; return window.FILM.narr.map(([a, b, t]) => [Math.round(c.measureText(t).width), t]).filter(([w]) => w > 1640); });
if (wide.length) console.warn('narration lines that wrap to two lines:', wide);
console.log(`${W}x${H}`, FILM.TOTAL, 'frames', (FILM.TOTAL / FILM.fps).toFixed(2), 's · scenes', FILM.ids.map((id, i) => `${id}@${FILM.cuts[i]}`).join(' '), '· evidence slots filled', FILM.evidence);
const t0 = Date.now();
const shot = async (f, file) => { await page.evaluate((f) => window.renderFrame(f), f); await page.screenshot({ path: file, type: 'jpeg', quality: 93 }); };
if (has('timeline-only')) {
  // timeline JSON only
} else if (still) {
  await shot(+still, arg('out', `${RENDER}/still_${CUT}_${still}.jpg`));
} else if (sheet) {
  const tmp = `${RENDER}/sheet_tmp_${CUT}`; rmSync(tmp, { recursive: true, force: true }); mkdirSync(tmp, { recursive: true });
  const frames = arg('frames', null) ? arg('frames').split(',').map(Number) : [...Array(Math.ceil(FILM.TOTAL / step)).keys()].map((i) => i * step);
  let i = 0; for (const f of frames) await shot(f, `${tmp}/s${String(i++).padStart(3, '0')}.jpg`);
  const V = H > W, cols = +arg('cols', V ? 10 : 6), tw = +arg('tw', V ? 216 : 384);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-framerate', '1', '-i', `${tmp}/s%03d.jpg`, '-vf', `scale=${tw}:-1:flags=lanczos,tile=${cols}x${Math.ceil(frames.length / cols)}:padding=4:color=0x888888`, '-frames:v', '1', '-q:v', '3', '-update', '1', sheet]);
  rmSync(tmp, { recursive: true, force: true });
  console.log('sheet', sheet, frames.length, 'frames', ((Date.now() - t0) / 1000).toFixed(1), 's');
} else {
  const dir = `${RENDER}/frames/${CUT}`;   // ~0.15 MB per frame rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
  for (let f = 0; f < FILM.TOTAL; f++) {
    await shot(f, `${dir}/f${String(f).padStart(4, '0')}.jpg`);
    if (f % 150 === 0) console.log(`${W}x${H} f${f}/${FILM.TOTAL} ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
  console.log('frames', dir, FILM.TOTAL, ((Date.now() - t0) / 1000).toFixed(1), 's');
}
await browser.close(); srv.close();
