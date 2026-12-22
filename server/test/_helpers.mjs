// Test helpers: a throw-away web/ fixture, a fake fetch that records every URL, a server on an ephemeral port.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.mjs';

export function fixtureWeb() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'notrail-web-'));
  const w = (rel, body) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
  w('index.html', '<!doctype html><title>home</title><script type="importmap">{"imports":{"ethers":"/vendor/ethers.min.js"}}</script><script type="module" src="/js/app.js"></script>');
  w('app.html', '<!doctype html><title>app</title>');
  w('how.html', '<!doctype html><title>how</title>');
  w('threat-model.html', '<!doctype html><title>tm</title>');
  w('docs/index.html', '<!doctype html><title>docs</title>');
  w('docs/verify.html', '<!doctype html><title>verify</title>');
  w('404.html', '<!doctype html><title>lost</title>');
  w('js/app.js', 'export const x = 1;\n');
  w('engine/flow.mjs', 'export const flow = "web copy";\n');
  w('js/app.3f9c2a1b7d.js', 'export const y = 2;\n');
  w('css/site.css', 'body{}');
  w('fonts/a.woff2', Buffer.from([0x77, 0x4f, 0x46, 0x32, 1, 2, 3]));
  w('brand/mark.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
  w('media/film.mp4', Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256)));
  w('tools/dev-serve.mjs', 'secret tool');
  w('brand/src/raw.psd', 'raw');
  w('package.json', '{}');
  w('.env', 'ONECLICK_API_KEY=nope');
  const engine = fs.mkdtempSync(path.join(os.tmpdir(), 'notrail-engine-'));
  fs.writeFileSync(path.join(engine, 'flow.mjs'), 'export const flow = 1;\n');
  fs.writeFileSync(path.join(engine, 'server-proxy.mjs'), 'export const secret = 1;\n');
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'notrail-root-'));
  return { webDir: root, engineDir: engine, root: repo, cleanup: () => { for (const d of [root, engine, repo]) fs.rmSync(d, { recursive: true, force: true }); } };
}

/** fetch stand-in: routes by URL to handlers; records every call. */
export function fakeFetch(routes) {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    for (const [re, h] of routes) if (re.test(String(url))) return h(String(url), init);
    return new Response('{"message":"no route"}', { status: 599 });
  };
  f.calls = calls;
  return f;
}
export const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export async function start(opts) {
  const app = createApp({ apiKey: '', appFeeBps: 0, treasury: '0x9AA65D42656459cDc22243C194d9EFcF84D62940', production: false, nymStrict: false, router: { address: null, feeBps: null }, ...opts });
  await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  return { app, base, stop: () => new Promise((ok) => app.server.close(ok)) };
}
