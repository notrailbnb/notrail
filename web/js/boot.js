// Runs in <head> before paint: marks JS on, decides whether the intro plays
// (first visit only, never with reduced motion; force with ?intro). Failsafe: never block the page > 2.6 s.
(function () {
  var d = document.documentElement;
  d.classList.remove('no-js');
  try {
    var force = /[?&]intro\b/.test(location.search);
    var rm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    var seen = localStorage.getItem('nt-intro');
    if (d.hasAttribute('data-intro') && (force || (!rm && !seen))) {
      d.classList.add('pl-on');
      setTimeout(function () { if (!window.__plRunning) d.classList.remove('pl-on'); }, 2600);
    }
  } catch (e) {}
})();
