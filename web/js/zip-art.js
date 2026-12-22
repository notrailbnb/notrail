// Zip, the notrail mascot — hand-built SVG, one source for the site, the brand files and the film.
// A soft round plush in ink, big white eyes, a gold zipper for a mouth (the pull is a little Z, for Zcash).
// Pure functions that return SVG strings; works in the browser and in node (brand/src/build-art.mjs).
//
//   zip({ pose, zip, eyes, look, shadow, id })   full body, viewBox 0 0 240 240
//   zipFace({ zip, eyes, look, id })             head only (logo mark), viewBox 20 28 200 200
//   coin(cx, cy, r) / bag(cx, cy, s)             props, also used on their own in the site
//
// pose:  idle | wave | coin | bag | shush | sleep | surprised | zipping
// zip:   0 = mouth open … 1 = zipped shut
// eyes:  open | happy | closed | wide | wink
// look:  [dx, dy] pupil offset in -1..1

export const C = {
  butter: '#FFD447', ink: '#1E1A2B', paper: '#FFFFFF', fog: '#F2F0EA', blush: '#FF7AA8', mint: '#5ED6A0', trail: '#FF5A3C',
  gold: '#FFD447', goldDeep: '#D69E14', goldLine: '#A8780A', inkRim: '#46405E', inkSoft: '#2E2944', berry: '#7A1F45', blushDeep: '#E2558A',
};

const f = (n) => Math.round(n * 100) / 100;

// ---------- body ----------
const BODY = 'M120 50 C174 50 208 90 208 144 C208 188 174 212 120 212 C66 212 32 188 32 144 C32 90 66 50 120 50 Z';
function ears() {
  return `<g fill="${C.ink}">
    <ellipse cx="78" cy="66" rx="17" ry="21" transform="rotate(-28 78 66)"/>
    <ellipse cx="162" cy="66" rx="17" ry="21" transform="rotate(28 162 66)"/>
  </g>
  <g fill="${C.blush}" opacity=".55">
    <ellipse cx="78" cy="64" rx="7" ry="10" transform="rotate(-28 78 64)"/>
    <ellipse cx="162" cy="64" rx="7" ry="10" transform="rotate(28 162 64)"/>
  </g>`;
}
// a light outline around the head silhouette, for use on dark backgrounds
function rimOf(color, w = 10) {
  return `<g fill="${color}" stroke="${color}" stroke-width="${w}" stroke-linejoin="round">
    <ellipse cx="78" cy="66" rx="17" ry="21" transform="rotate(-28 78 66)"/><ellipse cx="162" cy="66" rx="17" ry="21" transform="rotate(28 162 66)"/>
    <path d="${BODY}"/></g>`;
}
function body() {
  return `<path d="${BODY}" fill="${C.ink}"/>
  <path d="M74 96 C82 78 100 68 118 66" fill="none" stroke="#FFFFFF" stroke-opacity=".13" stroke-width="7" stroke-linecap="round"/>`;
}
function cheeks() {
  return `<g fill="${C.blush}" opacity=".9"><ellipse cx="66" cy="152" rx="13" ry="7.5"/><ellipse cx="174" cy="152" rx="13" ry="7.5"/></g>`;
}
function feet() {
  return `<g fill="${C.ink}"><ellipse cx="88" cy="210" rx="24" ry="13"/><ellipse cx="152" cy="210" rx="24" ry="13"/></g>
  <g fill="${C.inkSoft}"><ellipse cx="88" cy="213" rx="13" ry="6"/><ellipse cx="152" cy="213" rx="13" ry="6"/></g>`;
}

// ---------- eyes ----------
function eyes(kind = 'open', look = [0, 0]) {
  const L = [92, 118], R = [148, 118];
  const [lx, ly] = look;
  const one = ([x, y], k) => {
    if (k === 'happy') return `<path d="M${x - 14} ${y + 6} Q${x} ${y - 14} ${x + 14} ${y + 6}" fill="none" stroke="${C.paper}" stroke-width="7" stroke-linecap="round"/>`;
    if (k === 'closed') return `<path d="M${x - 14} ${y + 2} Q${x} ${y + 14} ${x + 14} ${y + 2}" fill="none" stroke="${C.paper}" stroke-width="6" stroke-linecap="round"/>`;
    const wide = k === 'wide';
    const rx = wide ? 21 : 18, ry = wide ? 25 : 22, pr = wide ? 7 : 10.5;
    const px = x + lx * (rx - pr - 3), py = y + 3 + ly * (ry - pr - 4);
    return `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${C.paper}"/>
      <circle cx="${f(px)}" cy="${f(py)}" r="${pr}" fill="${C.ink}"/>
      <circle cx="${f(px - pr * 0.38)}" cy="${f(py - pr * 0.42)}" r="${f(pr * 0.36)}" fill="${C.paper}"/>`;
  };
  if (kind === 'wink') return one(L, 'open') + one(R, 'happy');
  return one(L, kind) + one(R, kind);
}

// ---------- the zipper mouth ----------
// centre (cx, cy), half-width W; p = 0 open … 1 zipped; returns svg + the slider point (for hands)
export function zipper(p = 1, { cx = 120, cy = 158, W = 33, pullTilt = 0, scale = 1 } = {}) {
  p = Math.max(0, Math.min(1, p));
  const yc = (x) => cy + 5 * (1 - ((x - cx) / W) ** 2);
  const slope = (x) => (-10 * (x - cx)) / (W * W);
  const xs = cx - W + 2 * W * p; // slider x
  let out = '';
  // open part: a lens from xs to the right end
  const span = cx + W - xs;
  if (span > 1.5) {
    const Hmax = 3 + 13 * (span / (2 * W));
    const h = (x) => Hmax * Math.pow(Math.max(0, Math.sin((Math.PI * (x - xs)) / span)), 0.75);
    const N = 22, up = [], lo = [];
    for (let i = 0; i <= N; i++) {
      const x = xs + (span * i) / N;
      up.push([x, yc(x) - 0.6 * h(x)]);
      lo.push([x, yc(x) + h(x)]);
    }
    const d = 'M' + up.map((q) => q.map(f).join(' ')).join(' L') + ' L' + lo.reverse().map((q) => q.map(f).join(' ')).join(' L') + ' Z';
    const mid = xs + span / 2;
    out += `<path d="${d}" fill="${C.berry}"/>`;
    if (span > 18) out += `<ellipse cx="${f(mid)}" cy="${f(yc(mid) + h(mid) * 0.62)}" rx="${f(span * 0.24)}" ry="${f(h(mid) * 0.38)}" fill="${C.blush}"/>`;
    // teeth on both lips
    for (let x = xs + 4; x < cx + W - 1; x += 5) {
      const a = (Math.atan(slope(x)) * 180) / Math.PI;
      const hu = yc(x) - 0.6 * h(x), hl = yc(x) + h(x);
      out += `<rect x="${f(x - 2)}" y="${f(hu - 1.5)}" width="4" height="4.5" rx="1" fill="${C.gold}" transform="rotate(${f(a)} ${f(x)} ${f(hu)})"/>`;
      out += `<rect x="${f(x - 2)}" y="${f(hl - 3)}" width="4" height="4.5" rx="1" fill="${C.gold}" transform="rotate(${f(a)} ${f(x)} ${f(hl)})"/>`;
    }
  }
  // closed part: interlocked teeth along the centre line
  if (xs - (cx - W) > 1) {
    let i = 0;
    for (let x = cx - W + 3; x <= xs - 2; x += 5.2, i++) {
      const a = (Math.atan(slope(x)) * 180) / Math.PI;
      const dy = i % 2 ? 2.2 : -2.2;
      out += `<rect x="${f(x - 2.4)}" y="${f(yc(x) + dy - 3.6)}" width="4.8" height="7.2" rx="1.6" fill="${C.gold}" stroke="${C.goldLine}" stroke-width=".8" transform="rotate(${f(a)} ${f(x)} ${f(yc(x))})"/>`;
    }
  }
  // stops at both ends
  out += `<circle cx="${f(cx - W)}" cy="${f(yc(cx - W))}" r="2.6" fill="${C.goldDeep}"/><circle cx="${f(cx + W)}" cy="${f(yc(cx + W))}" r="2.6" fill="${C.goldDeep}"/>`;
  // slider + Z pull
  const sy = yc(xs), a = (Math.atan(slope(xs)) * 180) / Math.PI;
  out += `<g transform="rotate(${f(a)} ${f(xs)} ${f(sy)})">
    <path d="M${f(xs - 7)} ${f(sy - 7)} H${f(xs + 7)} L${f(xs + 5)} ${f(sy + 7)} H${f(xs - 5)} Z" fill="${C.gold}" stroke="${C.goldLine}" stroke-width="1.2" stroke-linejoin="round"/>
    <g transform="rotate(${f(pullTilt)} ${f(xs)} ${f(sy + 6)})">
      <circle cx="${f(xs)}" cy="${f(sy + 8.5)}" r="2.6" fill="none" stroke="${C.goldLine}" stroke-width="1.6"/>
      <rect x="${f(xs - 7.5)}" y="${f(sy + 10.5)}" width="15" height="17" rx="4.5" fill="${C.gold}" stroke="${C.goldLine}" stroke-width="1.2"/>
      <path d="M${f(xs - 3.6)} ${f(sy + 14.6)} H${f(xs + 3.6)} L${f(xs - 3.6)} ${f(sy + 23.4)} H${f(xs + 3.6)}" fill="none" stroke="${C.goldLine}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    </g>
  </g>`;
  return { svg: out, slider: [xs, sy] };
}

// ---------- arms ----------
// arms: soft mitten-like capsules. In front of the body they get a lighter plush tone + a seam rim so they read.
function arm(from, to, w = 26, front = false) {
  const [x1, y1] = from, [x2, y2] = to;
  const d = `M${x1} ${y1} L${f(x2)} ${f(y2)}`;
  if (!front) return `<path d="${d}" stroke="${C.ink}" stroke-width="${w}" stroke-linecap="round" fill="none"/>`;
  return `<path d="${d}" stroke="${C.inkRim}" stroke-width="${w + 3.5}" stroke-linecap="round" fill="none"/>
    <path d="${d}" stroke="${C.ink}" stroke-width="${w}" stroke-linecap="round" fill="none"/>`;
}
const hand = (x, y, r = 13) => `<circle cx="${f(x)}" cy="${f(y)}" r="${r + 1.8}" fill="${C.inkRim}"/><circle cx="${f(x)}" cy="${f(y)}" r="${r}" fill="${C.ink}"/>
  <path d="M${f(x - r * 0.55)} ${f(y - r * 0.35)} q${f(r * 0.3)} ${f(-r * 0.35)} ${f(r * 0.7)} ${f(-r * 0.3)}" stroke="#fff" stroke-opacity=".22" stroke-width="2.4" stroke-linecap="round" fill="none"/>`;

// ---------- props ----------
export function coin(cx, cy, r = 28, { face = true } = {}) {
  const s = r / 28;
  return `<g>
    <ellipse cx="${cx}" cy="${f(cy + 3 * s)}" rx="${r}" ry="${r}" fill="${C.goldDeep}"/>
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="${C.gold}" stroke="${C.goldLine}" stroke-width="${f(2 * s)}"/>
    <circle cx="${cx}" cy="${cy}" r="${f(r * 0.72)}" fill="none" stroke="${C.goldDeep}" stroke-width="${f(2.4 * s)}"/>
    ${face ? `<circle cx="${f(cx - 6 * s)}" cy="${f(cy - 4 * s)}" r="${f(2.6 * s)}" fill="${C.goldLine}"/><circle cx="${f(cx + 6 * s)}" cy="${f(cy - 4 * s)}" r="${f(2.6 * s)}" fill="${C.goldLine}"/>
    <path d="M${f(cx - 8 * s)} ${f(cy + 4 * s)} Q${cx} ${f(cy + 12 * s)} ${f(cx + 8 * s)} ${f(cy + 4 * s)}" fill="none" stroke="${C.goldLine}" stroke-width="${f(2.6 * s)}" stroke-linecap="round"/>` : ''}
    <path d="M${f(cx - r * 0.62)} ${f(cy - r * 0.3)} A${f(r * 0.7)} ${f(r * 0.7)} 0 0 1 ${f(cx - r * 0.15)} ${f(cy - r * 0.68)}" fill="none" stroke="#FFFFFF" stroke-opacity=".7" stroke-width="${f(3 * s)}" stroke-linecap="round"/>
  </g>`;
}
// a small sack: the "bag" (one-time address). (cx, cy) = centre of the sack body
export function bag(cx, cy, s = 1) {
  const p = (x, y) => `${f(cx + x * s)} ${f(cy + y * s)}`;
  return `<g>
    <path d="M${p(-24, -6)} C${p(-30, 14)} ${p(-24, 30)} ${p(0, 30)} C${p(24, 30)} ${p(30, 14)} ${p(24, -6)} C${p(18, -14)} ${p(10, -16)} ${p(8, -20)} L${p(-8, -20)} C${p(-10, -16)} ${p(-18, -14)} ${p(-24, -6)} Z" fill="${C.blush}"/>
    <path d="M${p(-20, 14)} C${p(-14, 26)} ${p(14, 26)} ${p(20, 14)}" fill="none" stroke="${C.blushDeep}" stroke-width="${f(4 * s)}" stroke-linecap="round"/>
    <path d="M${p(-10, -20)} L${p(-14, -30)} L${p(0, -24)} L${p(14, -30)} L${p(10, -20)} Z" fill="${C.blush}" stroke="${C.blushDeep}" stroke-width="${f(1.5 * s)}" stroke-linejoin="round"/>
    <rect x="${f(cx - 11 * s)}" y="${f(cy - 22 * s)}" width="${f(22 * s)}" height="${f(6 * s)}" rx="${f(3 * s)}" fill="${C.ink}"/>
    ${coin(f(cx), f(cy + 6 * s), f(9 * s), { face: false })}
  </g>`;
}
function coinPile(cx, cy) {
  const spots = [[-58, 6], [-34, 8], [-10, 9], [14, 9], [38, 8], [62, 6], [-46, -6], [-22, -5], [2, -4], [26, -5], [50, -6], [-34, -18], [-10, -17], [14, -17], [38, -18]];
  let g = `<ellipse cx="${cx}" cy="${cy + 16}" rx="92" ry="10" fill="${C.ink}" opacity=".12"/>`;
  for (const [dx, dy] of spots) g += `<ellipse cx="${cx + dx}" cy="${cy + dy + 3}" rx="18" ry="8" fill="${C.goldDeep}"/><ellipse cx="${cx + dx}" cy="${cy + dy}" rx="18" ry="8" fill="${C.gold}" stroke="${C.goldLine}" stroke-width="1.4"/><ellipse cx="${cx + dx}" cy="${cy + dy}" rx="10" ry="4" fill="none" stroke="${C.goldDeep}" stroke-width="1.4"/>`;
  return g;
}
function zzz(x, y) {
  const z = (x0, y0, s, o) => `<path d="M${x0} ${y0} h${s} l${-s} ${s} h${s}" fill="none" stroke="${C.ink}" stroke-opacity="${o}" stroke-width="${f(s / 3.2)}" stroke-linecap="round" stroke-linejoin="round"/>`;
  return z(x, y, 14, 1) + z(x + 20, y - 22, 11, 0.75) + z(x + 36, y - 40, 8, 0.5);
}
const shadow = (on, y = 222) => (on ? `<ellipse cx="120" cy="${y}" rx="78" ry="8" fill="${C.ink}" opacity=".1"/>` : '');

// ---------- poses ----------
export function zip({ pose = 'idle', zip: z, eyes: e, look, shadow: sh = true, title = 'Zip' } = {}) {
  let back = '', front = '', top = '', mouth, body_ = ears() + body(), lift = 0;
  const def = { idle: [1, 'open', [0.15, 0.1]], wave: [1, 'happy', [0, 0]], coin: [1, 'open', [0, 0.8]], bag: [1, 'open', [-0.3, 0.1]], shush: [1, 'wink', [0.2, 0]], sleep: [1, 'closed', [0, 0]], surprised: [0.35, 'wide', [0, -0.2]], zipping: [0.5, 'open', [-0.5, 0.6]] }[pose] || [1, 'open', [0, 0]];
  z = z ?? def[0]; e = e ?? def[1]; look = look ?? def[2];
  const zp = zipper(z, { pullTilt: pose === 'zipping' ? -18 : pose === 'surprised' ? 14 : 0 });
  mouth = zp.svg;
  switch (pose) {
    case 'wave':
      back += arm([60, 150], [42, 178]) + arm([184, 136], [212, 86]);
      front += `<circle cx="212" cy="84" r="15" fill="${C.ink}"/>` +
        `<path d="M232 62 q8 7 5 17 M240 48 q13 11 9 29" fill="none" stroke="${C.ink}" stroke-width="4.5" stroke-linecap="round" opacity=".5"/>`;
      break;
    case 'coin':
      back += arm([56, 150], [44, 176]) + arm([184, 150], [196, 176]);
      front += coin(120, 184, 36) + hand(86, 190, 14) + hand(154, 190, 14);
      break;
    case 'bag':
      back += arm([60, 150], [40, 178]) + arm([182, 150], [204, 166]);
      front += `<path d="M206 170 L208 178" stroke="${C.ink}" stroke-width="3" stroke-linecap="round"/>` + bag(210, 200, 1.05) + `<circle cx="205" cy="168" r="13" fill="${C.ink}"/>`;
      break;
    case 'shush':
      back += arm([60, 150], [40, 178]);
      back += arm([182, 150], [196, 172]);
      front += `<path d="M128 176 L128 144" stroke="${C.inkRim}" stroke-width="16.5" stroke-linecap="round"/><path d="M128 176 L128 144" stroke="${C.ink}" stroke-width="13" stroke-linecap="round"/>` +
        hand(134, 182, 15);
      break;
    case 'sleep':
      lift = -24;
      back += coinPile(120, 214);
      front += arm([52, 168], [40, 194], 24) + arm([188, 168], [200, 194], 24);
      top += zzz(186, 50);
      break;
    case 'surprised':
      back += arm([66, 120], [32, 94]) + arm([174, 120], [208, 94]) + `<circle cx="31" cy="92" r="15" fill="${C.ink}"/><circle cx="209" cy="92" r="15" fill="${C.ink}"/>`;
      front += `<g stroke="${C.ink}" stroke-width="5" stroke-linecap="round"><path d="M120 16 v14"/><path d="M88 22 l7 12"/><path d="M152 22 l-7 12"/></g>`;
      break;
    case 'zipping': {
      const [sx, sy] = zp.slider;
      back += arm([60, 150], [40, 178]) + arm([182, 150], [200, 178]);
      front += hand(sx + 12, sy + 22, 10.5);
      break;
    }
    default:
      back += arm([58, 150], [40, 178]) + arm([182, 150], [200, 178]);
  }
  const ground = pose === 'sleep' ? back : '';
  const behind = pose === 'sleep' ? '' : back;
  const feet_ = pose === 'sleep' ? '' : feet();
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240" role="img" aria-label="${title}">
${shadow(sh && pose !== 'sleep')}${ground}<g transform="translate(0 ${lift})">${behind}${body_}${cheeks()}${eyes(e, look)}${mouth}${feet_}${front}</g>${top}
</svg>`;
}

// head only — the logo mark. bg: optional rounded-square background colour
export function zipFace({ zip: z = 1, eyes: e = 'open', look = [0.1, 0.1], bg = null, title = 'notrail' } = {}) {
  const vb = bg ? '0 0 240 240' : '22 34 196 184';
  const bgEl = bg ? `<rect width="240" height="240" rx="56" fill="${bg}"/>` : '';
  const rim = bg && bg.toUpperCase() === C.ink.toUpperCase() ? rimOf(C.butter, 12) : '';
  const g = `${rim}${ears()}${body()}${cheeks()}${eyes(e, look)}${zipper(z).svg}`;
  const inner = bg ? `<g transform="translate(120 128) scale(1.08) translate(-120 -126)">${g}</g>` : g;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" role="img" aria-label="${title}">${bgEl}${inner}</svg>`;
}

export const POSES = ['idle', 'wave', 'coin', 'bag', 'shush', 'sleep', 'surprised', 'zipping'];
