// notrail server — static files: clean URLs, MIME, cache policy, ETag/304, single-range requests (video).
import fs from 'node:fs';
import path from 'node:path';
import { buildCsp, inlineScriptHashes, SECURITY_HEADERS } from './csp.mjs';

export const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif',
  '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.vtt': 'text/vtt; charset=utf-8', '.mp3': 'audio/mpeg',
  '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.xml': 'application/xml',
  '.webmanifest': 'application/manifest+json', '.pdf': 'application/pdf',
};

const HASHED = /[.-][0-9a-f]{8,}\.[a-z0-9]+$/i;   // app.3f9c2a1b.js style names → immutable
export function cacheFor(rel, ext) {
  if (ext === '.html') return 'no-cache';
  if (HASHED.test(rel)) return 'public, max-age=31536000, immutable';
  if (['.woff2', '.woff', '.ttf'].includes(ext)) return 'public, max-age=2592000, immutable';
  if (rel.startsWith('vendor/')) return 'public, max-age=604800';                       // pinned third-party builds (ethers 6.17.0)
  if (['.png', '.jpg', '.jpeg', '.webp', '.avif', '.svg', '.gif', '.ico', '.mp4', '.webm', '.mp3', '.vtt', '.pdf'].includes(ext)) return 'public, max-age=86400';
  return 'no-cache';   // js/css/json: no build hashing yet → revalidate with the ETag
}

// never served even if present in a local tree (the ship excludes them anyway)
const DENY = [/^tools\//, /^brand\/src\//, /^brand\/shots\//, /(^|\/)package(-lock)?\.json$/, /\.env$/i, /(^|\/)\.[^/]/, /(^|\/)node_modules\//];

function safeRel(urlPath) {
  let p;
  try { p = decodeURIComponent(urlPath); } catch { return null; }
  if (p.includes('\0') || p.includes('\\')) return null;
  const segs = p.split('/').filter(Boolean);
  if (segs.some((s) => s === '..' || s === '.')) return null;
  return segs.join('/');
}

const statFile = (f) => { try { const s = fs.statSync(f); return s.isFile() ? s : null; } catch { return null; } };

/**
 * Map a URL path to a file under root. Returns { file, rel } | { redirect } | null.
 *   /            → index.html          /app → app.html          /docs → docs.html or docs/index.html
 *   /docs/verify → docs/verify.html    /app.html → 301 /app     /how/ → 301 /how (unless how/index.html exists)
 */
export function resolvePath(root, urlPath) {
  const rel = safeRel(urlPath);
  if (rel === null) return null;
  if (DENY.some((r) => r.test(rel))) return null;
  const trailing = urlPath.length > 1 && urlPath.endsWith('/');
  const at = (r) => { const f = path.join(root, r); return statFile(f) ? { file: f, rel: r } : null; };
  if (rel === '') return at('index.html');
  if (rel.endsWith('.html')) {
    if (!at(rel)) return null;
    const clean = rel === 'index.html' ? '/' : '/' + rel.replace(/(\/index)?\.html$/, '');
    return { redirect: clean };
  }
  if (trailing) return at(rel + '/index.html') || (at(rel + '.html') ? { redirect: '/' + rel } : null);
  if (path.extname(rel)) return at(rel);
  return at(rel + '.html') || at(rel + '/index.html');
}

const cspCache = new Map();   // html file → { mtimeMs, csp }
function cspFor(file, st, opts) {
  const c = cspCache.get(file);
  if (c && c.mtimeMs === st.mtimeMs && c.key === opts.key) return c.csp;
  let hashes = [];
  try { hashes = inlineScriptHashes(fs.readFileSync(file, 'utf8')); } catch {}
  const csp = buildCsp({ scriptHashes: hashes, nymStrict: opts.nymStrict, upgrade: opts.upgrade });
  cspCache.set(file, { mtimeMs: st.mtimeMs, key: opts.key, csp });
  return csp;
}

/** Stream a file with caching headers, 304 and single byte-range support. */
export function sendFile(req, res, file, rel, { status = 200, nymStrict = false, upgrade = false, cache } = {}) {
  const st = statFile(file);
  if (!st) return false;
  const ext = path.extname(file).toLowerCase();
  const etag = `W/"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
  const headers = {
    ...SECURITY_HEADERS,
    'content-type': TYPES[ext] || 'application/octet-stream',
    'cache-control': cache || cacheFor(rel, ext),
    etag,
    'last-modified': st.mtime.toUTCString(),
    'accept-ranges': 'bytes',
    'content-security-policy': ext === '.html' ? cspFor(file, st, { nymStrict, upgrade, key: `${nymStrict}|${upgrade}` }) : buildCsp({ nymStrict, upgrade }),
  };
  if (status === 200 && req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return true; }

  let start = 0, end = st.size - 1;
  const range = status === 200 ? req.headers.range : undefined;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    let ok = !!m && (m[1] !== '' || m[2] !== '');
    if (ok) {
      if (m[1] === '') { const n = Number(m[2]); start = Math.max(0, st.size - n); }   // suffix range: last n bytes
      else { start = Number(m[1]); if (m[2] !== '') end = Math.min(Number(m[2]), st.size - 1); }
      ok = start <= end && start < st.size;
    }
    if (!ok) { res.writeHead(416, { ...headers, 'content-range': `bytes */${st.size}` }); res.end(); return true; }
    headers['content-range'] = `bytes ${start}-${end}/${st.size}`;
    status = 206;
  }
  headers['content-length'] = end - start + 1;
  res.writeHead(status, headers);
  if (req.method === 'HEAD' || st.size === 0) { res.end(); return true; }
  const s = fs.createReadStream(file, { start, end });
  s.on('error', () => res.destroy());
  s.pipe(res);
  return true;
}
