// notrail landing: the hero trail scene (scroll-driven), reveals, icons.
import { trail } from './trail.js';
import { coin, C } from './zip-art.js';
import { icons } from './icons.js';

const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
if (reduced) document.documentElement.classList.add('reduced');

// ---------- small icons ----------
document.querySelectorAll('[data-ic]').forEach((n) => { n.innerHTML = icons[n.dataset.ic] || ''; });
document.querySelectorAll('[data-coin]').forEach((n) => { n.innerHTML = `<svg viewBox="-32 -32 64 68">${coin(0, 0, 28)}</svg>`; });

// ---------- reveals ----------
const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { rootMargin: '0px 0px -8% 0px' });
document.querySelectorAll('.rv').forEach((n) => io.observe(n));

// ---------- hero stage ----------
const hero = document.querySelector('.hero');
const svg = document.getElementById('stage');
const track = document.querySelector('.scene-track');
const mqStack = matchMedia('(max-width: 860px), (max-height: 680px)');
const mqTall = matchMedia('(max-width: 560px)');
let tr = null, layout = '', parts = {};

const person = (cx, cy, r) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${C.blush}"/><circle cx="${cx}" cy="${cy - r * 0.2}" r="${r * 0.3}" fill="#fff"/><path d="M${cx - r * 0.62} ${cy + r * 0.72} c${r * 0.12} -${r * 0.5} ${r * 0.4} -${r * 0.62} ${r * 0.62} -${r * 0.62} s${r * 0.5} ${r * 0.12} ${r * 0.62} ${r * 0.62}" fill="#fff"/>`;
const card = (x, y, w, h) => `<rect x="${x}" y="${y + 7}" width="${w}" height="${h}" rx="30" fill="${C.ink}" opacity=".14"/><rect class="card-rim" x="${x}" y="${y}" width="${w}" height="${h}" rx="30" fill="#fff" stroke="${C.trail}" stroke-width="3"/>`;

function build() {
  const want = mqTall.matches ? 'tall' : 'wide';
  if (want === layout) return;
  layout = want;
  svg.innerHTML = '';
  let d, opts;
  if (want === 'wide') {
    svg.setAttribute('viewBox', '0 44 1200 290');
    svg.innerHTML = `
      <g class="wallet">${card(20, 112, 270, 186)}${person(72, 166, 27)}
        <text class="t-name" x="112" y="160">Your wallet</text><text class="t-mono" x="112" y="184">0x7a3c…f19e</text>
        <text class="t-big" x="44" y="242">2.40 BNB</text>
        <text class="t-state swap s0" x="44" y="276" style="fill:${'#D9391C'}">Linked to $NOODLE</text>
        <text class="t-state swap s1" x="44" y="276" style="fill:${'#1F9A62'};opacity:0">Not linked to it</text></g>
      <g class="coin">${card(910, 102, 270, 206)}${coin(962, 156, 29)}
        <text class="t-big" x="1004" y="156">$NOODLE</text><text class="t-small" x="1005" y="180">on four.meme</text>
        <path d="M934 206 H1156" stroke="${C.fog}" stroke-width="3"/>
        <text class="t-small" x="934" y="238">Held by</text>
        <g class="swap s0"><text class="t-mono" x="934" y="266" style="fill:#D9391C">0x7a3c…f19e</text><text class="t-small" x="934" y="290" style="fill:#D9391C">your wallet</text></g>
        <g class="swap s1" style="opacity:0"><text class="t-mono" x="934" y="266" style="fill:${C.ink}">0x51e2…a07c</text><text class="t-small" x="934" y="290" style="fill:#1F9A62">a fresh bag, no history</text></g></g>`;
    d = 'M292 206 C 420 330, 520 76, 640 192 S 812 300, 908 206';
    opts = { d, spacing: 26, dotR: 6.5, seamW: 13, zipSize: 132, zipAt: (p, s) => [44 - 92 * p, -s * 0.36 - 18] };
  } else {
    svg.setAttribute('viewBox', '0 0 360 600');
    svg.innerHTML = `
      <g class="wallet">${card(16, 10, 328, 124)}${person(58, 56, 23)}
        <text class="t-name" x="92" y="52">Your wallet</text><text class="t-mono" x="92" y="76">0x7a3c…f19e</text>
        <text class="t-state swap s0" x="40" y="114" style="fill:#D9391C">Linked to $NOODLE</text>
        <text class="t-state swap s1" x="40" y="114" style="fill:#1F9A62;opacity:0">Not linked to it</text></g>
      <g class="coin">${card(16, 452, 328, 136)}${coin(58, 498, 24)}
        <text class="t-big" x="94" y="500" style="font-size:24px">$NOODLE</text><text class="t-small" x="95" y="522">on four.meme</text>
        <g class="swap s0"><text class="t-small" x="40" y="566" style="fill:#D9391C">Held by your wallet · 0x7a3c…f19e</text></g>
        <g class="swap s1" style="opacity:0"><text class="t-small" x="40" y="566" style="fill:#1F9A62">Held by a fresh bag · 0x51e2…a07c</text></g></g>`;
    d = 'M246 138 C 300 200, 190 236, 236 292 S 300 380, 246 448';
    opts = { d, spacing: 24, dotR: 6, seamW: 12, zipSize: 110, axis: 'y', zipAt: (p, s) => [-s * 0.62, s * 0.42 - p * s * 0.84] };
  }
  parts = { s0: [...svg.querySelectorAll('.s0')], s1: [...svg.querySelectorAll('.s1')], rims: [...svg.querySelectorAll('.card-rim')] };
  tr = trail(svg, opts);
  update(true);
}

let lastP = -1, lastDone = null;
function progress() {
  if (reduced) return 1;
  const t = mqStack.matches ? track : hero;
  const r = t.getBoundingClientRect();
  const span = t.offsetHeight - innerHeight;
  if (span <= 0) return 1;
  const raw = Math.max(0, Math.min(1, -r.top / span));
  // leave a little hold at both ends
  return Math.max(0, Math.min(1, (raw - 0.06) / 0.78));
}
function update(force) {
  const p = progress();
  if (!force && Math.abs(p - lastP) < 0.001) return;
  lastP = p;
  tr.set(p);
  hero.classList.toggle('moved', p > 0.02);
  const done = p >= 0.985;
  if (done !== lastDone || force) {
    lastDone = done;
    hero.classList.toggle('done', done);
    svg.classList.toggle('sealed', done);
    parts.s0.forEach((n) => (n.style.opacity = done ? 0 : 1));
    parts.s1.forEach((n) => (n.style.opacity = done ? 1 : 0));
    parts.rims.forEach((n, i) => n.setAttribute('stroke', done ? (i === 0 ? C.mint : '#E4E1D7') : C.trail));
  }
}

let ticking = false;
const onScroll = () => { if (!ticking) { ticking = true; requestAnimationFrame(() => { ticking = false; update(); }); } };
build();
addEventListener('scroll', onScroll, { passive: true });
addEventListener('resize', () => { build(); update(true); });
document.fonts?.ready.then(() => update(true));

// nav turns solid once the butter hero is behind us
const nav = document.querySelector('.nav');
const navSolid = () => nav.classList.toggle('solid', hero.getBoundingClientRect().bottom < 80);
addEventListener('scroll', navSolid, { passive: true });
navSolid();
