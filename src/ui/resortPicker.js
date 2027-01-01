// "Real Resorts": choice of the resort on the new-game screen (menu.js). One tile per resort of DEM_RESORTS, grouped by
// massif, each with a small shaded relief drawn from the resort's own terrain file: a resort added to that list gets
// its tile and its picture without any extra asset. The pictures are drawn once, one after the other, and kept.
import './resortPicker.css';
import { el, fmtNumber } from './dom.js';
import { t, hasKey } from '../core/i18n.js';
import { DEM_RESORTS, DEM_GRID } from '../config/demZones.js';
import { readDem } from '../world/dem.js';
import { lakesAt } from '../world/lakes.js';

const W = 400, H = 250;      // picture, px: the full width of the window, cropped in height around the village
const pictures = new Map();  // id -> finished canvas (moved from one render of the menu to the next)
let run = 0;                 // only the latest picker draws

const MASSIFS = [
  { key: 'ui.menu.massif.alps', has: (r) => r.lat >= 44 },
  { key: 'ui.menu.massif.pyrenees', has: (r) => r.lat < 44 },
];

/** top edge of the crop (window metres) */
function cropTop(r) {
  const h = (DEM_GRID.size * H) / W;
  return Math.max(0, Math.min(DEM_GRID.size - h, r.village.z - h / 2));
}

/** "Ariège (Pyrénées)" -> "Ariège" (the massif is the group's title); translated when the language has a name for it */
function regionName(r) {
  const name = r.region.replace(/\s*\(.*\)$/, '');
  const key = `ui.menu.region.${r.id}`;
  return hasKey(key) ? t(key) : name;
}

const mix = (a, b, k) => a + (b - a) * k;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** shaded relief, light from the north-west: fir green in the valleys, snow above, rock on the steep faces */
function drawRelief(canvas, dem, r) {
  const { n, cell, min, h } = dem;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(W, H);
  const step = DEM_GRID.size / W / cell, z0 = cropTop(r) / cell;
  const at = (x, z) => { // bilinear height
    x = Math.max(0, Math.min(n - 1.001, x)); z = Math.max(0, Math.min(n - 1.001, z));
    const i = Math.floor(x), j = Math.floor(z), fx = x - i, fz = z - j, k = j * n + i;
    return mix(mix(h[k], h[k + 1], fx), mix(h[k + n], h[k + n + 1], fx), fz);
  };
  for (let py = 0; py < H; py++) {
    for (let px = 0; px < W; px++) {
      const x = (px + 0.5) * step, z = z0 + (py + 0.5) * step;
      const gx = (at(x + 1, z) - at(x - 1, z)) / (2 * cell), gz = (at(x, z + 1) - at(x, z - 1)) / (2 * cell);
      const light = (0.5 * gx + 0.5 * gz + 0.707) / Math.sqrt(gx * gx + gz * gz + 1); // 0.707 on flat ground
      const shade = clamp01(0.5 + (light - 0.707) * 0.85);
      const forest = 1 - clamp01((min + at(x, z) - 1650) / 350), rock = clamp01((Math.hypot(gx, gz) - 0.85) / 0.5);
      const o = (py * W + px) * 4;
      for (let c = 0; c < 3; c++) {
        const dark = mix(mix([104, 126, 184][c], [44, 84, 74][c], forest), [84, 88, 122][c], rock * 0.6);
        const lit = mix(mix([255, 255, 255][c], [164, 200, 172][c], forest), [206, 206, 220][c], rock * 0.6);
        img.data[o + c] = mix(dark, lit, shade);
      }
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  // the real lakes
  const k = W / DEM_GRID.size, top = cropTop(r);
  ctx.fillStyle = '#4d9fd2';
  ctx.beginPath();
  for (const l of lakesAt(r.lat, r.lon)) for (const R of l.rings) {
    R.forEach(([x, z], i) => { if (i) ctx.lineTo(x * k, (z - top) * k); else ctx.moveTo(x * k, (z - top) * k); });
    ctx.closePath();
  }
  ctx.fill('evenodd');
}

async function drawAll(slots, root) {
  const mine = ++run;
  for (const { r, slot } of slots) {
    if (pictures.has(r.id)) continue;
    try {
      const dem = await readDem(`r-${r.id}`);
      if (mine !== run || !root.isConnected) return;
      const canvas = el('canvas', { width: W, height: H, 'aria-hidden': 'true' });
      drawRelief(canvas, dem, r);
      pictures.set(r.id, canvas);
      slot.prepend(canvas);
    } catch (e) { /* offline before the first full visit: the tile keeps its plain background and stays usable */ }
    await new Promise((res) => setTimeout(res, 0)); // let the menu breathe between two pictures
  }
}

/**
 * @param {{value: string, onChange: (id: string) => void}} opts
 * @returns {HTMLElement}
 */
export function resortPicker({ value, onChange }) {
  const slots = [];
  const tile = (r) => {
    const name = t(`map.stations.site.${r.id}`);
    const slot = el('span', { class: 'rp-pic' }, [
      pictures.get(r.id),
      el('i', { class: 'rp-village', style: { left: `${(r.village.x / DEM_GRID.size) * 100}%`, top: `${((r.village.z - cropTop(r)) / ((DEM_GRID.size * H) / W)) * 100}%` } }),
    ]);
    slots.push({ r, slot });
    const input = el('input', { type: 'radio', name: 'resort', value: r.id, 'aria-label': name, onchange: () => onChange(r.id) });
    input.checked = r.id === value;
    return el('label', { class: 'rp-tile', 'data-site': r.id }, [
      input, slot,
      el('span', { class: 'rp-name', text: name }),
      el('span', { class: 'rp-sub', text: regionName(r) }),
      el('span', { class: 'rp-sub', text: `${fmtNumber(r.min)} – ${fmtNumber(r.max)} m` }),
    ]);
  };
  const root = el('div', { class: 'resort-picker', role: 'radiogroup', 'aria-label': t('ui.menu.site') }, [
    el('div', { class: 'rp-head' }, [el('h3', { text: t('ui.menu.sitePick') }), el('span', { class: 'rp-hint' }, [el('i', { class: 'rp-village' }), el('span', { text: t('ui.menu.siteHint') })])]),
    MASSIFS.map((m) => {
      const list = DEM_RESORTS.filter(m.has);
      return list.length ? [el('h4', { class: 'rp-massif', text: t(m.key) }), el('div', { class: 'rp-grid' }, list.map(tile))] : null;
    }),
  ]);
  setTimeout(() => drawAll(slots, root), 0); // once the menu has put the picker on the page
  return root;
}
