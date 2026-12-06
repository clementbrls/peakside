// Inline SVG icons: 24x24 viewBox, 1.8 stroke, rounded caps — one consistent style.
const P = {
  select: '<path d="M5 3l13 8-6 1.8L9.5 19z"/>',
  piste: '<path d="M3 20c4-1 5-5 8-8s5-5 10-8"/><path d="M5 20l2-2M9 16l2-2M13 12l2-2"/>',
  lift: '<path d="M3 20L21 6"/><path d="M12 13v3"/><rect x="9.5" y="16" width="5" height="4" rx="1.2"/><path d="M3 20v-4M21 6v-2"/>',
  building: '<path d="M4 20V11l8-6 8 6v9z"/><path d="M10 20v-5h4v5"/>',
  lodging: '<path d="M3 19V8"/><path d="M3 15h18v4"/><path d="M21 15v-3a3 3 0 0 0-3-3h-7v6"/><circle cx="7" cy="12" r="1.6"/>',
  decor: '<path d="M12 3l5 7h-3l4 6H6l4-6H7z"/><path d="M12 16v5"/>',
  demolish: '<path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/><path d="M10 11v6M14 11v6"/>',
  slope: '<path d="M3 19l7-12 4 7 2-3 5 8z"/>',
  snow: '<path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9"/><path d="M10 4.5l2 1.8 2-1.8M10 19.5l2-1.8 2 1.8"/>',
  station: '<path d="M4 20V10M10 20V4M16 20v-8M22 20H2"/>',
  finance: '<circle cx="12" cy="12" r="8.5"/><path d="M14.8 9.2c-.6-.8-1.6-1.2-2.8-1.2-1.6 0-2.8.8-2.8 2s1.1 1.7 2.8 2 2.8.8 2.8 2-1.2 2-2.8 2c-1.2 0-2.2-.4-2.8-1.2M12 6.5V8m0 8v1.5"/>',
  bank: '<path d="M3 9l9-5 9 5z"/><path d="M5 10v7M9.5 10v7M14.5 10v7M19 10v7M3 20h18"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  lock: '<rect x="5.5" y="10.5" width="13" height="9.5" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>',
  star: '<path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.9l-5.2 2.8 1-5.9L3.5 9.7l5.9-.8z"/>',
  money: '<rect x="3" y="6.5" width="18" height="11" rx="2.5"/><circle cx="12" cy="12" r="2.6"/><path d="M6.5 9.5v.01M17.5 14.5v.01"/>',
  users: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3 20c.5-3.6 3-5.5 6-5.5s5.5 1.9 6 5.5"/><path d="M16 5.6a3 3 0 0 1 0 5.8M18 14.8c1.8.7 3 2.4 3.2 5.2"/>',
  sunny: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.2 5.2L7 7M17 17l1.8 1.8M5.2 18.8L7 17M17 7l1.8-1.8"/>',
  cloudy: '<path d="M7 18h10.5a3.5 3.5 0 0 0 .4-7A5.5 5.5 0 0 0 7.3 9.6 4.2 4.2 0 0 0 7 18z"/>',
  snowy: '<path d="M7 14h10.5a3.5 3.5 0 0 0 .4-7A5.5 5.5 0 0 0 7.3 5.6 4.2 4.2 0 0 0 7 14z"/><path d="M8.5 17.5v.01M12 19.5v.01M15.5 17.5v.01M10 21v.01M14 21v.01"/>',
  storm: '<path d="M7 13h10.5a3.5 3.5 0 0 0 .4-7A5.5 5.5 0 0 0 7.3 4.6 4.2 4.2 0 0 0 7 13z"/><path d="M12.5 13l-2.5 4.5h3.5L11.5 22"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  play: '<path d="M8 5l11 7-11 7z"/>',
  play2: '<path d="M4 5l7 7-7 7zM12 5l7 7-7 7z"/>',
  play3: '<path d="M2.5 5l5.5 7-5.5 7zM9.5 5l5.5 7-5.5 7zM16.5 5l5 7-5 7z"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  chevron: '<path d="M6 15l6-6 6 6"/>',
  home: '<path d="M4 11l8-7 8 7"/><path d="M6 10v10h12V10"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
};

/** @param {string} name @param {number} [size] px */
export function icon(name, size = 22) {
  const body = P[name] || P.select;
  return `<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

/** filled star (for ratings) */
export function starIcon(filled, size = 16) {
  return `<svg class="ico star ${filled ? 'on' : ''}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="${filled ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true">${P.star}</svg>`;
}
