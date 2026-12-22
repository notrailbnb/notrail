// Preloader (~1.5 s): a red trail of dots runs across the screen, Zip pops onto the zipper slider,
// rides it to the end and zips the trail shut, the wordmark lands on the seam, the page wipes in.
// Only runs when js/boot.js put `pl-on` on <html> (first visit, no reduced motion, or ?intro).
import { trail } from './trail.js';
import { WORDMARK_D, WORDMARK_VIEWBOX } from './wordmark-path.js';

const root = document.documentElement;
const box = document.querySelector('.pl');

if (root.classList.contains('pl-on') && box) run();

function run() {
  window.__plRunning = true;
  const svg = box.querySelector('svg');
  const D = 'M60 300 C 190 238, 300 352, 440 300 S 690 246, 820 300';
  // wordmark (paths from the display face), centred above the seam
  const [vx, vy, vw, vh] = WORDMARK_VIEWBOX.split(' ').map(Number);
  const W = 430, s = W / vw, H = vh * s;
  const word = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  word.setAttribute('class', 'pl-word');
  word.innerHTML = `<g transform="translate(${440 - W / 2} ${236 - H}) scale(${s}) translate(${-vx} ${-vy})"><path fill="#1E1A2B" d="${WORDMARK_D}"/></g>`;
  svg.appendChild(word);
  const tr = trail(svg, { d: D, spacing: 27, dotR: 7, seamW: 14, zipSize: 176 });
  const dots = [...tr.dots.children];
  dots.forEach((c) => c.classList.add('pre'));
  tr.rider.style.opacity = '0';

  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const outBack = (t) => { const c1 = 1.7, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); };
  const clamp = (x) => Math.max(0, Math.min(1, x));
  const T = { dots: [0, 330], pop: [170, 430], ride: [400, 1010], word: [880, 1180], out: 1230 };
  const t0 = performance.now();
  let done = false;

  function frame(now) {
    const t = now - t0;
    // 1. the trail draws itself, dot by dot
    const nd = Math.floor(clamp((t - T.dots[0]) / (T.dots[1] - T.dots[0])) * dots.length);
    for (let i = 0; i < nd; i++) dots[i].classList.remove('pre');
    // 2. Zip pops onto the slider
    const pk = clamp((t - T.pop[0]) / (T.pop[1] - T.pop[0]));
    tr.rider.style.opacity = pk > 0 ? '1' : '0';
    // 3. ride + zip
    const rk = ease(clamp((t - T.ride[0]) / (T.ride[1] - T.ride[0])));
    tr.set(rk, { eyes: rk >= 1 ? 'happy' : 'open' });
    const sc = 0.2 + 0.8 * outBack(pk);
    const base = tr.rider.getAttribute('transform');
    tr.rider.setAttribute('transform', `${base} scale(${sc.toFixed(3)})`);
    // 4. wordmark lands
    const wk = clamp((t - T.word[0]) / (T.word[1] - T.word[0]));
    word.style.opacity = String(Math.min(1, wk * 2.5));
    word.style.transform = `translateY(${((1 - outBack(wk)) * -46).toFixed(1)}px)`;
    if (t >= T.out && !done) { done = true; finish(); return; }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  function finish() {
    try { localStorage.setItem('nt-intro', String(Date.now())); } catch {}
    box.classList.add('out');
    setTimeout(() => { root.classList.remove('pl-on'); box.remove(); window.__plRunning = false; }, 470);
  }
  box.querySelector('.skip')?.addEventListener('click', () => { if (!done) { done = true; finish(); } });
}
