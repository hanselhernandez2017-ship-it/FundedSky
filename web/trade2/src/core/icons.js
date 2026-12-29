/* Line icons (1.7-2px stroke, rounded caps, currentColor), as the design system asks. 16px desktop, 18-20px phone. */

function sv(inner, size = 16, sw = 1.8, fill = 'none') {
  return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="' + fill + '" stroke="currentColor" stroke-width="' + sw + '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + inner + '</svg>';
}

export const ICON = {
  eye: sv('<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>', 18),
  eyeOff: sv('<path d="M4 4l16 16"/><path d="M9.9 5.8A8.9 8.9 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.9 3.6M6.5 7.3C3.9 9.1 2.5 12 2.5 12s3.5 6.5 9.5 6.5c1.6 0 3-.4 4.2-1.1"/><path d="M9.9 10a3 3 0 0 0 4.2 4.2"/>', 18),
  chev: sv('<path d="M6 9l6 6 6-6"/>', 14),
  chevl: sv('<path d="M15 6l-6 6 6 6"/>', 20, 2),
  chevr: sv('<path d="M9 6l6 6-6 6"/>', 14, 2),
  chevs: sv('<path d="M8 9l4-4 4 4M8 15l4 4 4-4"/>', 14),
  sun: sv('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>', 18),
  moon: sv('<path d="M20 14.5A8 8 0 119.5 4a6.5 6.5 0 0010.5 10.5z"/>', 18),
  bell: sv('<path d="M6.5 9a5.5 5.5 0 0 1 11 0c0 4.6 1.6 6.2 2.2 6.8a.7.7 0 0 1-.5 1.2H4.8a.7.7 0 0 1-.5-1.2C4.9 15.2 6.5 13.6 6.5 9z"/><path d="M10 20.2a2.3 2.3 0 0 0 4 0"/>', 18),
  search: sv('<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>', 16),
  star: sv('<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>', 14),
  staron: sv('<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>', 14, 1.8, 'currentColor'),
  menu: sv('<path d="M4 7h16M4 12h16M4 17h16"/>', 22),
  close: sv('<path d="M6 6l12 12M18 6L6 18"/>', 18),
  check: sv('<path d="M20 6L9 17l-5-5"/>', 12, 3),
  warn: sv('<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.5"/>', 16, 2),
  info: sv('<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>', 16, 2),
  copy: sv('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5"/>', 14, 2),
  crown: sv('<path d="M4 18h16M4 15L3 7l5 3.5L12 5l4 5.5L21 7l-1 8z"/>', 12, 2),
  pause: sv('<path d="M9 5v14M15 5v14"/>', 12, 2.4),
  plus: sv('<path d="M12 5v14M5 12h14"/>', 14, 2),
  lock: sv('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/>', 16, 2),
  markets: sv('<path d="M3.5 16.5 9 11l3.5 3.5L20.5 6.5"/><path d="M15 6.5h5.5V12"/><path d="M3.5 20.5h17"/>', 20),
  candle: sv('<path d="M7.5 3.5V7M7.5 15v4M16.5 5v5M16.5 17v3.5"/><rect x="5" y="7" width="5" height="8" rx="1.5"/><rect x="14" y="10" width="5" height="7" rx="1.5"/>', 20),
  list: sv('<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 9h8M8 13h8M8 17h5"/>', 20),
  user: sv('<circle cx="12" cy="8.2" r="3.8"/><path d="M4.8 20.2c1-3.6 3.8-5.4 7.2-5.4s6.2 1.8 7.2 5.4"/>', 20),
  wallet: sv('<path d="M18 7V5.5A1.5 1.5 0 0 0 16.5 4H6a2.5 2.5 0 0 0-2.5 2.5v11A2.5 2.5 0 0 0 6 20h12.5a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2H6a2.5 2.5 0 0 1-2.5-2.5"/><circle cx="16" cy="13.5" r="1.1"/>', 20),
  dots: sv('<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>', 20, 2.4),
  rotate: sv('<path d="M4 9V6a2 2 0 0 1 2-2h3M15 4h3a2 2 0 0 1 2 2v3M20 15v3a2 2 0 0 1-2 2h-3M9 20H6a2 2 0 0 1-2-2v-3"/><rect x="8" y="9" width="8" height="6" rx="1"/>', 20),
  info2: sv('<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8v.01"/>', 18),
  theme: sv('<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17a8.5 8.5 0 0 0 0-17z" fill="currentColor"/>', 18),
  keys: sv('<rect x="2.5" y="6" width="19" height="12" rx="2.5"/><path d="M6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M8 14h8"/>', 18),
  flask: sv('<path d="M9.5 3.5h5M10.5 3.5v6L5 18a1.7 1.7 0 0 0 1.5 2.5h11A1.7 1.7 0 0 0 19 18l-5.5-8.5v-6M8 14.5h8"/>', 18),
  help: sv('<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.6a2.5 2.5 0 1 1 3.4 2.3c-.7.3-1 .8-1 1.6M12 16.5v.01"/>', 18),
  grid: sv('<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>', 18),
  cup: sv('<path d="M7 4h10v5a5 5 0 0 1-10 0zM7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3M12 14v3M8.5 20h7M10 17h4"/>', 18),
  payout: sv('<circle cx="12" cy="12" r="8.5"/><path d="M14.8 9.3c-.6-.8-1.6-1.2-2.8-1.2-1.6 0-2.7.8-2.7 2s1.2 1.6 2.7 1.9 2.8.8 2.8 2-1.2 2-2.8 2c-1.3 0-2.4-.5-3-1.4M12 6.5v11"/>', 18),
  sliders: sv('<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>', 18),
  grip: sv('<path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01"/>', 14, 3)
};
