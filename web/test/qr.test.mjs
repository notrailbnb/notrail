// QR encoder vs the reference `qrcode` npm package (installed outside the repo in G:/zhh-deps; skipped if absent).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { encode, qrSvg } from '../js/bridge/qr.js';

const REF = process.env.QRCODE_REF || 'G:/zhh-deps/node_modules/qrcode';
const have = existsSync(REF);
const SAMPLES = ['t1YFxL7MtNUgP6Xbs1yX2MMF49SdN8Knte7', '0x8cda5a4f3bf67d3cc3eb5dd94f5529155a55ffff',
  'zcash:t1YFxL7MtNUgP6Xbs1yX2MMF49SdN8Knte7?amount=0.00743722', 'ethereum:0x8cda5a4f3bf67d3cc3eb5dd94f5529155a55ffff@56?value=1.2e16',
  'x'.repeat(150), 'hello'];

test('matches the qrcode package module-for-module (all masks, L and M)', { skip: !have && 'reference qrcode package not installed' }, () => {
  const QR = createRequire(import.meta.url)(REF);
  for (const text of SAMPLES) for (const ecl of ['M', 'L']) {
    const mine = encode(text, { ecl });
    for (let mask = 0; mask < 8; mask++) {
      const ref = QR.create([{ data: text, mode: 'byte' }], { errorCorrectionLevel: ecl, maskPattern: mask, version: mine.version, toSJISFunc: null });
      const m = encode(text, { ecl, mask, version: mine.version });
      assert.equal(ref.modules.size, m.size, `${text} ${ecl} size`);
      for (let y = 0; y < m.size; y++) for (let x = 0; x < m.size; x++) {
        assert.equal(!!ref.modules.get(y, x), m.modules[y][x], `${text.slice(0, 20)} ${ecl} mask ${mask} at ${x},${y}`);
      }
    }
  }
});

test('svg output is a self-contained image', () => {
  const s = qrSvg('t1YFxL7MtNUgP6Xbs1yX2MMF49SdN8Knte7');
  assert.match(s, /^<svg [^>]*viewBox="0 0 37 37"/);
  assert.ok(!/https?:/.test(s.replace('http://www.w3.org/2000/svg', '')));
  assert.throws(() => encode('x'.repeat(400)), /too long/);
});
