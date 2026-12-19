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
  alt: '<path d="M4 18c3-1 4-4 8-4s5 3 8 4"/><path d="M6 13c2-1 3-3 6-3s4 2 6 3"/><path d="M9 8c1-1 2-2 3-2s2 1 3 2"/>',
  snow: '<path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9"/><path d="M10 4.5l2 1.8 2-1.8M10 19.5l2-1.8 2 1.8"/>',
  patrol: '<path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z"/><path d="M12 8v7M8.5 11.5h7"/>',
  mood: '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 14c.9 1.4 2.1 2.1 3.5 2.1s2.6-.7 3.5-2.1"/><path d="M9 9.6v.01M15 9.6v.01"/>',
  station: '<path d="M4 20V10M10 20V4M16 20v-8M22 20H2"/>',
  finance: '<circle cx="12" cy="12" r="8.5"/><path d="M14.8 9.2c-.6-.8-1.6-1.2-2.8-1.2-1.6 0-2.8.8-2.8 2s1.1 1.7 2.8 2 2.8.8 2.8 2-1.2 2-2.8 2c-1.2 0-2.2-.4-2.8-1.2M12 6.5V8m0 8v1.5"/>',
  bank: '<path d="M3 9l9-5 9 5z"/><path d="M5 10v7M9.5 10v7M14.5 10v7M19 10v7M3 20h18"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  lock: '<rect x="5.5" y="10.5" width="13" height="9.5" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>',
  star: '<path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.9l-5.2 2.8 1-5.9L3.5 9.7l5.9-.8z"/>',
  megaphone: '<path d="M4 10v4h3l7 4V6L7 10z"/><path d="M17.5 9.5a3.5 3.5 0 0 1 0 5"/><path d="M8 14l1.2 5h2.3L10.5 15"/>',
  upgrade: '<circle cx="12" cy="12" r="8.5"/><path d="M12 16.5v-9M8.2 11.2L12 7.5l3.8 3.7"/>',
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
  toEnd: '<path d="M4.5 5l10 7-10 7z"/><path d="M19 5v14"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  moon: '<path d="M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a8 8 0 1 0 10 10z"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  chevron: '<path d="M6 15l6-6 6 6"/>',
  home: '<path d="M4 11l8-7 8 7"/><path d="M6 10v10h12V10"/>',
  zones: '<path d="M12 3.5l8.5 4.3L12 12 3.5 7.8z"/><path d="M3.5 12l8.5 4.3 8.5-4.3"/><path d="M3.5 16.2L12 20.5l8.5-4.3"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.8v2.6M12 18.6v2.6M2.8 12h2.6M18.6 12h2.6M5.5 5.5l1.8 1.8M16.7 16.7l1.8 1.8M5.5 18.5l1.8-1.8M16.7 7.3l1.8-1.8"/><circle cx="12" cy="12" r="6.2"/>',
  download: '<path d="M12 4v11"/><path d="M7.5 10.5L12 15l4.5-4.5"/><path d="M5 19h14"/>',
  refresh: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4v4.5H15"/>',
  save: '<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4"/><rect x="8" y="13" width="8" height="5" rx="1"/>',
  folder: '<path d="M3.5 18.5V6.5h6l2 2h9v10z"/>',
  upload: '<path d="M12 15V4"/><path d="M7.5 8.5L12 4l4.5 4.5"/><path d="M5 19h14"/>',
  keyboard: '<rect x="2.8" y="6.5" width="18.4" height="11" rx="2"/><path d="M6.5 10h1M10 10h1M13.5 10h1M17 10h.5M6.5 13.5h.5M9.5 13.5h5M17 13.5h.5"/>',
  exit: '<path d="M14 4H5v16h9"/><path d="M10 12h10"/><path d="M16.5 8.5L20 12l-3.5 3.5"/>',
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

// ---------------------------------------------------------------------------------------------
// Item pictos for the toolbar drawer cards: 64x40 viewBox, same stroke style as the icons above,
// a few flat low-poly fills. Colours come from CSS (.tb-art .rf roof / .wd wood / .fr fir / .sn snow / .gl glass).
const G = '<path class="gd" d="M3 36.5h58"/>';
const cableY = (y) => `<path d="M3 ${y}h58" class="cb"/>`;
const chairArt = (n) => {
  const w = n * 8 + 4, x0 = 32 - w / 2;
  let heads = '';
  for (let i = 0; i < n; i++) heads += `<circle cx="${x0 + 6 + i * 8}" cy="17.5" r="2.5" class="sn"/>`;
  return `${cableY(6)}<path d="M32 6v7"/><path d="M${x0} 22.5h${w}"/><path d="M${x0} 22.5v-8M${x0} 26.5v-4"/>${heads}<path d="M6 6v30M58 6v30" class="py"/>`;
};
const house = (x, y, w, h, roofH, extra = '') =>
  `<path d="M${x} ${y}h${w}v${h}h-${w}z" class="wd"/><path d="M${x - 2.5} ${y}L${x + w / 2} ${y - roofH}L${x + w + 2.5} ${y}z" class="rf"/>${extra}`;
const ART = {
  carpet: `${G}<path d="M6 33.5l44-12.5v4.5L6 38z" class="wd"/><path d="M8 33.5l42-12" opacity=".5"/><circle cx="40" cy="14.5" r="2.4" class="sn"/><path d="M40 17.5v4M37.5 21.5h5"/>`,
  tbar: `${G}${cableY(6)}<path d="M10 6v30M54 6v30" class="py"/><path d="M32 6v15M25 21h14"/>`,
  chair2: `${G}${chairArt(2)}`,
  chair4: `${G}${chairArt(4)}`,
  chair6: `${G}${chairArt(6)}`,
  gondola: `${G}${cableY(6)}<path d="M32 6v6"/><path d="M23 12.5h18a2.5 2.5 0 0 1 2.5 2.5v10.5a2.5 2.5 0 0 1-2.5 2.5H23a2.5 2.5 0 0 1-2.5-2.5V15a2.5 2.5 0 0 1 2.5-2.5z" class="rf"/><path d="M24 17h16v6H24z" class="gl"/><path d="M32 17v6"/><path d="M8 6v30M56 6v30" class="py"/>`,
  cafe: `${G}${house(20, 21, 24, 15.5, 9, '<path d="M28 36.5v-8h6v8" /><path d="M37 26.5h4" />')}<path d="M47 22c0-2 2-2 2-4M51 22c0-2 2-2 2-4" opacity=".55"/><path d="M45 28.5h8v3.5a4 4 0 0 1-4 4 4 4 0 0 1-4-4z" class="gl"/>`,
  restaurant: `${G}${house(12, 19, 40, 17.5, 11, '<path d="M18 36.5v-7h6v7M40 24.5h6v6h-6zM29 24.5h6v6h-6z"/>')}<path d="M46 12V8h4v6" class="wd"/>`,
  summitRestaurant: `<path d="M2 36.5l17-24 9 11 7-9 27 22z" class="sn"/><path d="M2 36.5h60"/>${house(30, 24, 22, 12.5, 8, '<path d="M37 36.5v-6h5v6M45 28h4"/>')}<path d="M18 12.5V4l7 2.5-7 2.5" class="rf"/>`,
  rental: `${G}${house(14, 21, 28, 15.5, 9, '<path d="M24 36.5v-8h6v8"/>')}<path d="M47 36V13M52 36V15" /><path d="M45.5 13h3M50.5 15h3"/>`,
  patrolPost: `${G}${house(16, 21, 26, 15.5, 9, '<path d="M29 26v8M25 30h8" class="rf"/>')}<path d="M48 36.5V10"/><path d="M48 10l9 3.5-9 3.5" class="rf"/>`,
  patrolCenter: `${G}${house(10, 19, 40, 17.5, 10, '<path d="M30 36.5v-6h6v6"/>')}<path d="M33 22v6M30 25h6" class="rf"/><path d="M52 12V5M48.5 8.5h7" class="rf"/>`,
  school: `${G}${house(14, 22, 32, 14.5, 9, '<path d="M22 36.5v-7h6v7M34 26.5h6v5h-6z"/>')}<path d="M50 36.5V9" /><path d="M50 9l9 3.5-9 3.5" class="rf"/>`,
  sign: `${G}<path d="M17 36.5V12M47 36.5V12" class="wd"/><path d="M10 15h44v14H10z" class="rf"/><path d="M16 20h32v4H16z" class="sn"/><path d="M8 13l24-6 24 6z" class="wd"/>`,
  parking: `${G}<path d="M8 36.5l6-9h36l6 9" class="wd"/><path d="M24 27.5l-3 9M32 27.5v9M40 27.5l3 9" opacity=".55"/><path d="M15 33.5h9v-3.5h-9z" class="rf"/><path d="M46 27V7"/><path d="M38 7h16v13H38z" class="gl"/><path d="M43 17.5v-8h4a2.6 2.6 0 0 1 0 5.2h-4"/>`,
  fir: `${G}<path d="M32 4l10 12h-5l8 10H27l8-10h-5z" class="fr"/><path d="M32 26v10" />`.replace('M32 4l10 12h-5l8 10H27l8-10h-5z', 'M32 4l9 11h-4.5L45 26H19l8.5-11H23z'),
  bench: `${G}<path d="M16 22h32M16 28.5h32" class="wd"/><path d="M18 22v-6M46 22v-6M16 16h32" class="wd"/><path d="M19 28.5v8M45 28.5v8"/>`,
  lamp: `${G}<path d="M32 36.5V12"/><path d="M24 12h16l-2.5-6h-11z" class="gl"/><path d="M26 36.5h12" /><path d="M20 8l-3-2M44 8l3-2M32 3V1" opacity=".5"/>`,
  snowman: `${G}<circle cx="32" cy="29" r="7.5" class="sn"/><circle cx="32" cy="16.5" r="5.5" class="sn"/><path d="M32 16.5l5 1.2" class="rf"/><path d="M28 12h8M29 12V8.5h6V12" class="wd"/><path d="M30 28.5v.01M34 28.5v.01"/>`,
  igloo: `${G}<path d="M10 36.5a22 22 0 0 1 44 0z" class="sn"/><path d="M26 36.5v-6a6 6 0 0 1 12 0v6"/><path d="M14 28h8M42 28h8M20 20.5h6M38 20.5h6"/>`,
  flags: `${G}<path d="M6 36.5V10M58 36.5V10"/><path d="M6 11c13 8 39 8 52 0" /><path d="M13 14.5l3 7 3-5.5zM25 17l3 7 3-6zM37 17.5l3 7 3-6zM48 15.5l3 7 3-5.5z" class="rf"/>`,
};

/** low-poly picto for a drawer card (lift / building / decoration id) */
export function itemArt(id, h = 40) {
  const body = ART[id] || '';
  return `<svg class="tb-art-svg" width="${Math.round(h * 1.6)}" height="${h}" viewBox="0 0 64 40" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}
