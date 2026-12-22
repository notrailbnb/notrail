// Tiny line icons (stroke = currentColor). Hand-drawn for notrail; no icon font, no CDN.
const s = (d, w = 2.4) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
export const icons = {
  eye: s('<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/>'),
  // a closed zipper: the "hidden" mark
  shut: s('<path d="M3 12h18"/><path d="M5.5 9v6M9 9v6M12.5 9v6M16 9v6"/>', 2.2),
  plus: s('<path d="M12 5v14M5 12h14"/>', 2.8),
  arrow: s('<path d="M5 12h14M13 6l6 6-6 6"/>'),
  back: s('<path d="M19 12H5M11 6l-6 6 6 6"/>'),
  down: s('<path d="M12 4v13M6 11l6 6 6-6M5 20h14"/>'),
  up: s('<path d="M12 20V7M6 13l6-6 6 6M5 4h14"/>'),
  copy: s('<rect x="8" y="8" width="12" height="12" rx="3"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>'),
  check: s('<path d="M4.5 12.5 9.5 17.5 19.5 6.5"/>', 2.8),
  out: s('<path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>'),
  key: s('<circle cx="8" cy="12" r="4.5"/><path d="M12.5 12H21M18 12v3.5M21 12v2.5"/>'),
  clock: s('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
  split: s('<path d="M4 6h5l6 12h5M4 18h5l2-4M15 6h5M17 3l3 3-3 3M17 15l3 3-3 3"/>'),
  shield: s('<path d="M12 3 4.5 6v5.5c0 4.5 3.2 8.3 7.5 9.5 4.3-1.2 7.5-5 7.5-9.5V6L12 3Z"/>'),
  home: s('<path d="M4 11 12 4l8 7v8a1 1 0 0 1-1 1h-4v-6h-6v6H5a1 1 0 0 1-1-1v-8Z"/>'),
  bag: s('<path d="M6 8h12l-1 12H7L6 8Z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/>'),
  cart: s('<path d="M12 4v16M4 12h16"/>', 2.8),
  close: s('<path d="M6 6l12 12M18 6 6 18"/>', 2.6),
  warn: s('<path d="M12 4 2.5 20h19L12 4Z"/><path d="M12 10v4.5M12 17.5v.2"/>'),
  info: s('<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.8v.2"/>'),
  upload: s('<path d="M12 16V4M6 10l6-6 6 6M5 20h14"/>'),
};
