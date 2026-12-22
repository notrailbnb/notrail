// The signature: a public trail of red dots, and Zip riding the zipper slider that closes it.
// trail(svg, opts) draws into an existing <svg> and returns { set(p), length }.
//   p = 0 … 1  how far the zipper has travelled along the trail.
import { zip, C } from './zip-art.js';

const NS = 'http://www.w3.org/2000/svg';
let uid = 0;
const el = (tag, attrs = {}, parent) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
};

export function trail(svg, {
  d, spacing = 26, dotR = 6, seamW = 13, zipSize = 130, zipAt = null, zipPose = 'idle', zipLook = [0.5, 0.3],
  mouthFollows = true, before = null, axis = 'x',
} = {}) {
  const id = `tr${++uid}`;
  const g = el('g', { class: 'trail' }, svg);
  if (before) svg.insertBefore(g, before);
  const path = el('path', { d, fill: 'none', stroke: 'none' }, g);
  const total = path.getTotalLength();

  // seam (closed zipper) — revealed by a mask that grows along the path
  const defs = el('defs', {}, g);
  const mask = el('mask', { id: `${id}m`, maskUnits: 'userSpaceOnUse', x: -2000, y: -2000, width: 6000, height: 6000 }, defs);
  const mpath = el('path', { d, fill: 'none', stroke: '#fff', 'stroke-width': seamW * 3, 'stroke-linecap': 'butt', 'stroke-dasharray': `${total} ${total + 10}`, 'stroke-dashoffset': total }, mask);
  const seam = el('g', { mask: `url(#${id}m)`, class: 'seam' }, g);
  el('path', { d, fill: 'none', stroke: C.ink, 'stroke-width': seamW + 5, 'stroke-linecap': 'round' }, seam);
  el('path', { d, fill: 'none', stroke: C.gold, 'stroke-width': seamW - 1, 'stroke-dasharray': '3.6 3.2', 'stroke-linecap': 'butt' }, seam);
  el('path', { d, fill: 'none', stroke: C.ink, 'stroke-width': 1.6 }, seam);

  // dots
  const dots = el('g', { class: 'dots' }, g);
  const list = [];
  for (let s = spacing * 0.5; s < total - spacing * 0.3; s += spacing) {
    const pt = path.getPointAtLength(s);
    const c = el('circle', { cx: pt.x.toFixed(1), cy: pt.y.toFixed(1), r: dotR, fill: C.trail, class: 'dot' }, dots);
    list.push({ s, c, on: true });
  }

  // slider on the trail + Zip riding it
  const rider = el('g', { class: 'rider' }, g);
  const slider = el('g', {}, rider);
  slider.innerHTML = `<path d="M-15 -13 H15 L11 13 H-11 Z" fill="${C.gold}" stroke="${C.goldLine}" stroke-width="2.2" stroke-linejoin="round"/>
    <path d="M-9 -8 H9" stroke="#fff" stroke-opacity=".6" stroke-width="2.4" stroke-linecap="round"/>
    <circle cx="0" cy="17" r="4.5" fill="none" stroke="${C.goldLine}" stroke-width="2.6"/>
    <rect x="-13" y="21" width="26" height="30" rx="8" fill="${C.gold}" stroke="${C.goldLine}" stroke-width="2.2"/>
    <path d="M-6 28.5 H6 L-6 43.5 H6" fill="none" stroke="${C.goldLine}" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>`;
  const zg = el('g', {}, rider);
  let lastMouth = -1, lastEyes = '', lastPose = '';
  const drawZip = (mouth, eyes, pose) => {
    const m = Math.round(mouth * 24) / 24;
    if (m === lastMouth && eyes === lastEyes && pose === lastPose) return;
    lastMouth = m; lastEyes = eyes; lastPose = pose;
    zg.innerHTML = zip({ pose, zip: m, eyes, look: eyes === 'open' ? zipLook : undefined, shadow: false })
      .replace('<svg ', `<svg x="${-zipSize / 2}" y="${-zipSize / 2}" width="${zipSize}" height="${zipSize}" `);
  };

  function set(p, { eyes, pose = zipPose, mouth } = {}) {
    p = Math.max(0, Math.min(1, p));
    const L = p * total;
    mpath.setAttribute('stroke-dashoffset', (total - L).toFixed(1));
    for (const it of list) {
      const on = it.s > L + 2;
      if (on !== it.on) { it.on = on; it.c.classList.toggle('gone', !on); }
    }
    const a = path.getPointAtLength(Math.max(0.01, L));
    const b = path.getPointAtLength(Math.min(total, L + 1.5));
    const ang = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    slider.setAttribute('transform', `rotate(${((ang - (axis === 'y' ? 90 : 0)) * 0.6).toFixed(1)})`);
    rider.setAttribute('transform', `translate(${a.x.toFixed(1)} ${a.y.toFixed(1)})`);
    const [zx, zy] = zipAt ? zipAt(p, zipSize) : [0, -zipSize * 0.36 - 18];
    zg.setAttribute('transform', `translate(${zx.toFixed(1)} ${zy.toFixed(1)})`);
    drawZip(mouthFollows ? (mouth ?? p) : 1, eyes || (p >= 0.995 ? 'happy' : 'open'), pose);
  }
  set(0);
  return { set, length: total, rider, g, dots };
}
