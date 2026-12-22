// Writes Zip's poses and the logo mark as standalone SVG files from web/js/zip-art.js.
//   node web/brand/src/build-art.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zip, zipFace, C } from '../../js/zip-art.js';

const brand = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(brand, '..');
mkdirSync(join(brand, 'zip'), { recursive: true });
const w = (p, s) => { writeFileSync(p, s.replace(/\n\s+/g, '\n') + '\n'); };

const poses = {
  idle: { pose: 'idle' },
  wave: { pose: 'wave' },
  coin: { pose: 'coin' },
  bag: { pose: 'bag' },
  shush: { pose: 'shush' },
  sleep: { pose: 'sleep' },
  surprised: { pose: 'surprised' },
  'zip-0': { pose: 'zipping', zip: 0, eyes: 'open', look: [-0.6, 0.6] },
  'zip-1': { pose: 'zipping', zip: 0.5, eyes: 'open', look: [0.2, 0.7] },
  'zip-2': { pose: 'zipping', zip: 1, eyes: 'happy' },
};
for (const [name, o] of Object.entries(poses)) w(join(brand, 'zip', `${name}.svg`), zip({ ...o, title: `Zip — ${name}` }));

w(join(brand, 'mark.svg'), zipFace());
w(join(brand, 'mark-butter.svg'), zipFace({ bg: C.butter }));
w(join(brand, 'mark-ink.svg'), zipFace({ bg: C.ink }));
w(join(web, 'favicon.svg'), zipFace({ bg: C.butter }));
console.log('wrote', Object.keys(poses).length, 'poses + marks');
