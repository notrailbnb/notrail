// notrail inner pages (/how, /threat-model): icons, reveals, solid nav, live status labels.
import { icons } from './icons.js';
import { coin } from './zip-art.js';

document.querySelectorAll('[data-ic]').forEach((n) => { n.innerHTML = icons[n.dataset.ic] || ''; });
document.querySelectorAll('[data-coin]').forEach((n) => { n.innerHTML = `<svg viewBox="-32 -32 64 68" aria-hidden="true">${coin(0, 0, 28)}</svg>`; });

// reveals
const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { rootMargin: '0px 0px -8% 0px' });
document.querySelectorAll('.rv').forEach((n) => io.observe(n));

// nav turns solid once the butter head is behind us
const nav = document.querySelector('.nav');
const head = document.querySelector('.phead');
const navSolid = () => nav.classList.toggle('solid', !head || head.getBoundingClientRect().bottom < 80);
addEventListener('scroll', navSolid, { passive: true });
navSolid();

// "what's real today": labels default to simulated/planned in the HTML; the engine can upgrade them.
const states = document.querySelectorAll('[data-piece]');
if (states.length) {
  const LABEL = { live: 'Live', sim: 'Simulated', planned: 'Planned' };
  try {
    const bridge = await import('./engine-bridge.js');
    const st = typeof bridge.status === 'function' ? await bridge.status() : null;
    if (st) {
      states.forEach((n) => {
        const v = st[n.dataset.piece];
        if (!LABEL[v]) return;
        n.className = `state ${v}`;
        n.textContent = LABEL[v];
      });
    }
  } catch { /* engine bridge not there yet: keep the honest defaults */ }
}
