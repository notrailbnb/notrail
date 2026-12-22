// Renders the brand PNGs with headless Chrome (web/tools/cdp-shot.mjs). Needs the dev server:
//   node web/tools/dev-serve.mjs 4790   then   node web/brand/src/build-png.mjs [http://localhost:4790]
// Writes web/og.png, web/favicon-32.png, web/apple-touch-icon.png, web/brand/icon-512.png,
// web/brand/logo-1024-transparent.png, web/brand/x-avatar-400.png, web/brand/cast-sheet.png
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const brand = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(brand, '..');
const base = (process.argv[2] || 'http://localhost:4790').replace(/\/$/, '');
const shot = (url, out, w, h, { transparent = false, full = '0', wait = '1500' } = {}) =>
  execFileSync(process.execPath, [join(web, 'tools', 'cdp-shot.mjs'), base + url, out, String(w), String(h), wait, full], {
    stdio: 'inherit', env: { ...process.env, ...(transparent ? { TRANSPARENT: '1' } : {}) },
  });

shot('/brand/og.html', join(web, 'og.png'), 1200, 630);
shot('/brand/render.html?kind=icon&size=32', join(web, 'favicon-32.png'), 32, 32, { transparent: true });
shot('/brand/render.html?kind=icon&size=180', join(web, 'apple-touch-icon.png'), 180, 180, { transparent: true });
shot('/brand/render.html?kind=icon&size=512', join(brand, 'icon-512.png'), 512, 512, { transparent: true });
shot('/brand/render.html?kind=mark&size=1024', join(brand, 'logo-1024-transparent.png'), 1024, 1024, { transparent: true });
shot('/brand/render.html?kind=icon&size=400', join(brand, 'x-avatar-400.png'), 400, 400, { transparent: true });
shot('/brand/cast-sheet.html', join(brand, 'cast-sheet.png'), 1600, 900, { full: '1' });
