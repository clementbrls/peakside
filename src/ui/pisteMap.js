// Piste map ("plan des pistes"): a poster of the player's resort drawn on a 2D canvas, to download or share
// (src/ui/pisteMapModal.js). Seen from above, north up (or turned like the camera): soft hillshade of the real
// heightmap + faint contour lines, forest stippled from the actual trees, rock and glaciers, roads, buildings as small
// blocks, every piste in its colour with its name, every lift with its stations and its name (the line style tells the
// type), service pictos. Header: resort name, stars, season; footer: km of pistes, pistes by colour, lifts, altitude
// range, legend. Labels never overlap: they are placed by importance (screen length) and the ones that do not fit are
// dropped, so a domain of hundreds of pistes stays readable.
//
// Why a 2D top-down drawing and not a 3D render: it reads the same data as the game (terrain.heightAt, piste
// polylines, lift stations, tree positions), it does not touch the WebGL scene or the GPU budget, it works the same on
// every device and at any domain size, and labels can be laid out exactly. An oblique panorama would hide whole faces
// of a multi-valley domain (Tignes, Les Trois Hameaux) behind their ridges.
//
// World axes: x east, z south (north = -z). Everything is local: no server, works offline.
import { numStr } from '../core/numfmt.js';
import { t } from '../core/i18n.js';
import { resortName } from '../core/resort.js';
import { getHomes } from '../config/maps.js';
import { LIFTS, BUILDINGS } from '../config/balance.js';
import { PISTE_COLORS } from './kit.js';
import { realAlt, dispLen, dispScale } from '../world/altitude.js';

export const FONT = `'Nunito', system-ui, -apple-system, 'Segoe UI', sans-serif`;
export const U = 2.4;                    // layout unit (px): every size below is a multiple, whatever the poster width
export const PAD = 14 * U, HEAD = 48 * U, FOOT = 64 * U;
const MAX_AREA = 12e6;            // canvas pixels (iOS Safari refuses canvases above ~16.7 Mpx)
export const INK = '#2c3556', MUTED = '#7b86a6', PAPER = '#f7f9fd';
export const LIFT_INK = '#363d5e';
export const SERVICE = {                 // building pictos (badge colour + glyph); lodging and homes only get their footprint
  cafe: { col: '#f0a63a', g: 'cup' },
  restaurant: { col: '#e8873c', g: 'fork' },
  summitRestaurant: { col: '#e8873c', g: 'fork' },
  rental: { col: '#6c8cff', g: 'ski' },
  school: { col: '#8a6cff', g: 'school' },
  parking: { col: '#4a86e8', g: 'P' },
  patrolPost: { col: '#e05a5a', g: 'cross' },
  patrolCenter: { col: '#e05a5a', g: 'cross' },
  home: { col: '#4fae7b', g: 'i' },
};
const GLYPH = { // 24x24 paths, stroked white
  cup: 'M6 9.5h10v3.5a5 5 0 0 1-10 0zM16 10.5h1.6a2.2 2.2 0 0 1 0 4.4H15.4M8 4.5c0 1.2 1 1.6 1 3M12 4.5c0 1.2 1 1.6 1 3',
  fork: 'M8 4v16M5.8 4v4.6a2.2 2.2 0 0 0 4.4 0V4M16.5 20V4c-2.2 1.6-3 4.5-3 8h3',
  ski: 'M7 19.5L16.5 4.5M11 20.5L20 6M5.5 15.5l4 2.5M9.8 16.4l4 2.5',
  school: 'M12 4.2a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4M12 9.5v6M7 12h10M8.5 20.5l3.5-5 3.5 5',
  cross: 'M12 5.5v13M5.5 12h13',
};
const LIFT_STYLE = { carpet: 'carpet', tbar: 'surface', chair2: 'chair', chair4: 'chair', chair6: 'chair', gondola: 'gondola' };

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, f) => a + (b - a) * f;
const smooth = (a, b, v) => { const x = clamp((v - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
export const shade = (h, f) => { const c = hex(h); return `rgb(${c.map((v) => Math.round(f < 1 ? v * f : v + (255 - v) * (f - 1))).join(',')})`; };
export const font = (w, px, style = '') => `${style} ${w} ${Math.round(px)}px ${FONT}`;
export const nextFrame = () => new Promise((r) => setTimeout(r, 0));

/** fresh label/obstacle grid: circles in screen px, no two may overlap */
export class Occupancy {
  constructor(cell) { this.cell = cell; this.m = new Map(); }
  _keys(x, y, r, fn) {
    const c = this.cell, x0 = Math.floor((x - r) / c), x1 = Math.floor((x + r) / c), y0 = Math.floor((y - r) / c), y1 = Math.floor((y + r) / c);
    for (let i = x0; i <= x1; i++) for (let j = y0; j <= y1; j++) fn(i * 73856093 ^ j * 19349663);
  }
  free(circles) {
    for (const [x, y, r] of circles) {
      let hit = false;
      this._keys(x, y, r, (k) => {
        if (hit) return;
        const a = this.m.get(k);
        if (a) for (const o of a) if ((o[0] - x) ** 2 + (o[1] - y) ** 2 < (o[2] + r) ** 2) { hit = true; return; }
      });
      if (hit) return false;
    }
    return true;
  }
  add(circles) {
    for (const c of circles) this._keys(c[0], c[1], c[2], (k) => { const a = this.m.get(k); if (a) a.push(c); else this.m.set(k, [c]); });
  }
}

/** what the poster shows, read from the live game */
export function collectPisteMap(game) {
  const s = game.state;
  const pistes = [];
  for (const p of s.pistes) {
    const rt = game.pistes?.getRuntime?.(p.id);
    const P = rt?.polyline;
    if (!P || P.length < 6) continue;
    pistes.push({ name: p.name || '', diff: clamp(rt.difficulty | 0, 0, 3), P, len: rt.length || 0, width: rt.width || p.width || 20 });
  }
  const lifts = [];
  for (const l of s.lifts) {
    const rt = game.lifts?.getRuntime?.(l.id);
    let ax = rt?.ax ?? l.a?.x, az = rt?.az ?? l.a?.z, bx = rt?.bx ?? l.b?.x, bz = rt?.bz ?? l.b?.z;
    if (![ax, az, bx, bz].every(Number.isFinite)) continue;
    let ay = rt?.ay ?? game.terrain.heightAt(ax, az), by = rt?.by ?? game.terrain.heightAt(bx, bz);
    if (ay > by) { [ax, az, ay, bx, bz, by] = [bx, bz, by, ax, az, ay]; } // a = bottom station
    lifts.push({ name: l.name || '', type: l.type, ax, az, ay, bx, bz, by, len: Math.hypot(bx - ax, bz - az) });
  }
  const buildings = s.buildings.filter((b) => BUILDINGS[b.type] && Number.isFinite(b.x) && Number.isFinite(b.z));
  const homes = getHomes(game.map || {}).filter(Boolean).map((h, i) => ({
    x: h.x, z: h.z,
    name: h.name || (h.nameKey ? t(h.nameKey) : '') || (i === 0 ? resortName(s) : ''),
  }));
  // cartouche numbers: 3D piste length, altitude range of pistes and lift stations
  let km = 0, lo = Infinity, hi = -Infinity;
  const byDiff = [0, 0, 0, 0];
  for (const p of pistes) {
    const P = p.P;
    for (let i = 3; i < P.length; i += 3) km += Math.hypot(P[i] - P[i - 3], P[i + 1] - P[i - 2], P[i + 2] - P[i - 1]);
    for (let i = 1; i < P.length; i += 3) { if (P[i] < lo) lo = P[i]; if (P[i] > hi) hi = P[i]; }
    byDiff[p.diff]++;
  }
  for (const l of lifts) { lo = Math.min(lo, l.ay); hi = Math.max(hi, l.by); }
  return {
    name: resortName(s), stars: clamp(s.stars | 0, 0, 5), season: s.time?.season || 1,
    pistes, lifts, buildings, homes, km, byDiff,
    altLo: lo <= hi ? realAlt(lo) : null, altHi: lo <= hi ? realAlt(hi) : null,
  };
}

/**
 * The view: rotation (yaw, same convention as the camera: north shows `yaw` clockwise from screen up), the framed
 * rectangle in rotated coordinates (u right, v down, game metres) and the poster size.
 */
function frame(game, data, yaw) {
  const R = [Math.cos(yaw), -Math.sin(yaw)], Up = [-Math.sin(yaw), -Math.cos(yaw)];
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  const add = (x, z) => {
    const u = x * R[0] + z * R[1], v = -(x * Up[0] + z * Up[1]);
    if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
  };
  for (const p of data.pistes) for (let i = 0; i < p.P.length; i += 9) add(p.P[i], p.P[i + 2]);
  for (const p of data.pistes) add(p.P[p.P.length - 3], p.P[p.P.length - 1]);
  for (const l of data.lifts) { add(l.ax, l.az); add(l.bx, l.bz); }
  for (const b of data.buildings) add(b.x, b.z);
  if (!(u0 <= u1)) { const h = data.homes[0] || { x: game.terrain.size / 2, z: game.terrain.size / 2 }; add(h.x, h.z); }
  // margin, a minimum extent (a lone beginner slope is not drawn at 20 px per metre), aspect between 3:4 and 16:9
  let ext = Math.max(u1 - u0, v1 - v0);
  const m = 0.07 * ext + 70;
  u0 -= m; u1 += m; v0 -= m; v1 += m;
  const grow = (a0, a1, len) => { const c = (a0 + a1) / 2; return [c - len / 2, c + len / 2]; };
  const MIN = 700;
  if (u1 - u0 < MIN) [u0, u1] = grow(u0, u1, MIN);
  if (v1 - v0 < MIN * 0.7) [v0, v1] = grow(v0, v1, MIN * 0.7);
  const asp = clamp((u1 - u0) / (v1 - v0), 0.75, 1.78);
  if ((u1 - u0) / (v1 - v0) < asp) [u0, u1] = grow(u0, u1, (v1 - v0) * asp);
  else [v0, v1] = grow(v0, v1, (u1 - u0) / asp);
  // north up: slide the frame back onto the map when it pokes out of it (rotated views show paper there)
  const S = game.terrain.size;
  if (Math.abs(yaw) < 1e-6) {
    const fit = (a0, a1) => {
      const l = a1 - a0;
      if (l >= S) return [S / 2 - l / 2, S / 2 + l / 2];
      if (a0 < 0) return [0, l];
      if (a1 > S) return [S - l, S];
      return [a0, a1];
    };
    [u0, u1] = fit(u0, u1);
    [v0, v1] = fit(v0, v1);
  }
  ext = Math.max(u1 - u0, v1 - v0);
  // poster width grows with the domain (more room for labels), within the canvas budget
  let W = Math.round(clamp(ext * 0.62, 2000, 3600));
  const mapW = () => W - 2 * PAD;
  const height = () => Math.round(HEAD + mapW() * (v1 - v0) / (u1 - u0) + FOOT + PAD);
  while (W * height() > MAX_AREA && W > 1200) W -= 100;
  const mw = Math.round(mapW()), mh = Math.round(mw * (v1 - v0) / (u1 - u0));
  return { R, Up, yaw, u0, v0, u1, v1, k: mw / (u1 - u0), W, H: height(), mx: PAD, my: HEAD, mw, mh };
}

/**
 * Draws the piste map seen from above (north up, or turned by `yaw`, camera convention). The panorama (perspective,
 * from the game's 3D scene) is src/ui/pisteMapPano.js. The terrain raster is cut in slices so the game keeps running.
 * @param {object} game
 * @param {{yaw?:number, onProgress?:(f:number)=>void, isCancelled?:()=>boolean}} [opts]
 * @returns {Promise<HTMLCanvasElement|null>} null when cancelled
 */
export async function renderPisteMap(game, opts = {}) {
  await loadFonts();
  const data = collectPisteMap(game);
  const o = { cancelled: opts.isCancelled || (() => false), progress: opts.onProgress || (() => {}) };
  return renderTop(game, data, opts.yaw || 0, o);
}

/** the canvas text needs the UI font loaded (src/main.js imports Nunito) */
export async function loadFonts() {
  try {
    if (document.fonts?.load) await Promise.all(['700', '800', '900', 'italic 700'].map((w) => document.fonts.load(`${w} 20px Nunito`)));
  } catch (e) { /* system font then */ }
}

async function renderTop(game, data, yaw, o) {
  const cancelled = o.cancelled, progress = o.progress;
  const F = frame(game, data, yaw);
  const { R, Up, u0, v0, k, mx, my, mw, mh, W, H } = F;
  // world <-> poster px
  const toPx = (x, z) => [mx + ((x * R[0] + z * R[1]) - u0) * k, my + (-(x * Up[0] + z * Up[1]) - v0) * k];
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  progress(0);

  // ---- trees: a coverage buffer stamped from the real trees (forest texture, clearings where pistes were cut)
  const cov = new Float32Array(mw * mh);
  const tr = game.trees;
  if (tr && tr.count && tr.x) {
    const rem = tr._removed;
    const rk = Math.max(0.75, 2.0 * k);
    for (let i = 0; i < tr.count; i++) {
      if (rem && rem[i]) continue;
      const [px, py] = toPx(tr.x[i], tr.z[i]);
      const x = px - mx, y = py - my;
      if (x < -4 || y < -4 || x > mw + 4 || y > mh + 4) continue;
      const r = clamp(rk * (tr.scale ? 0.7 + 0.4 * tr.scale[i] : 1), 0.75, 5);
      const ix0 = Math.max(0, Math.floor(x - r)), ix1 = Math.min(mw - 1, Math.ceil(x + r));
      const iy0 = Math.max(0, Math.floor(y - r)), iy1 = Math.min(mh - 1, Math.ceil(y + r));
      for (let iy = iy0; iy <= iy1; iy++) for (let ix = ix0; ix <= ix1; ix++) {
        const d = Math.hypot(ix + 0.5 - x, iy + 0.5 - y);
        const w = clamp(r + 0.5 - d, 0, 1);
        if (w > 0) { const j = iy * mw + ix; cov[j] = Math.min(1.6, cov[j] + w); }
      }
    }
  }
  if (cancelled()) return null;
  await nextFrame();

  // ---- terrain raster: altitude tint + hillshade + rock / ice + forest + contour lines
  const T = game.terrain, S = T.size, hasIce = !!T.glacier;
  const img = ctx.createImageData(mw, mh);
  const D = img.data;
  const sc = dispScale();
  let hLo = Infinity, hHi = -Infinity;
  for (let j = 0; j <= 16; j++) for (let i = 0; i <= 16; i++) {
    const u = u0 + (i / 16) * (F.u1 - u0), v = v0 + (j / 16) * (F.v1 - v0);
    const x = u * R[0] - v * Up[0], z = u * R[1] - v * Up[1];
    if (x < 0 || z < 0 || x > S || z > S) continue;
    const h = T.heightAt(x, z);
    if (h < hLo) hLo = h; if (h > hHi) hHi = h;
  }
  if (!(hLo < hHi)) { hLo = 0; hHi = 1; }
  // light from the top-left of the poster, 40 deg high; relief exaggerated a little so gentle hills still read
  const lu = -0.62, lv = -0.78; // screen direction towards the light (u right, v down)
  const Lx = lu * R[0] - lv * Up[0], Lz = lu * R[1] - lv * Up[1];
  const ce = Math.cos(0.7), se = Math.sin(0.7), EX = 1.8;
  // contour interval: lines about 8 px apart or more on a typical 25 deg slope
  const realPerPx = sc / k;
  const STEPS = [[10, 50], [20, 100], [25, 100], [50, 250], [100, 500], [200, 1000]];
  const [cMin, cMaj] = STEPS.find(([a]) => a >= 3.8 * realPerPx) || STEPS[STEPS.length - 1];
  const e = Math.max(T.cell, 1.2 / k); // gradient spacing (game m): smooth over a cell and a pixel
  const dxi = R[0] / k, dzi = R[1] / k;
  const PAPER_RGB = [232, 237, 246], LOW = [244, 241, 233], HIGH = [252, 253, 255], SHADOW = [160, 171, 214];
  const LAKE = [126, 190, 226], DAMC = [150, 154, 166];
  const ROCK = [170, 162, 168], ICE = [212, 234, 246], FIR = [63, 110, 90], FIR_LIT = [104, 148, 116];
  let t0 = performance.now();
  for (let j = 0; j < mh; j++) {
    const uj = u0 + 0.5 / k, vj = v0 + (j + 0.5) / k;
    let x = uj * R[0] - vj * Up[0], z = uj * R[1] - vj * Up[1];
    for (let i = 0; i < mw; i++, x += dxi, z += dzi) {
      const o = (j * mw + i) * 4;
      if (x < 0 || z < 0 || x > S || z > S) { D[o] = PAPER_RGB[0]; D[o + 1] = PAPER_RGB[1]; D[o + 2] = PAPER_RGB[2]; D[o + 3] = 255; continue; }
      const hE = T.heightAt(x + e, z), hW = T.heightAt(x - e, z), hS = T.heightAt(x, z + e), hN = T.heightAt(x, z - e);
      const gx = (hE - hW) / (2 * e), gz = (hS - hN) / (2 * e);
      const h = (hE + hW + hS + hN) * 0.25;
      // hillshade: n = (-gx*EX, 1, -gz*EX) normalised, light = (Lx*ce, se, Lz*ce)
      const nl = 1 / Math.sqrt(1 + EX * EX * (gx * gx + gz * gz));
      const hs = (-gx * EX * Lx * ce + se - gz * EX * Lz * ce) * nl;
      const lit = smooth(-0.4, 0.8, hs); // flat ground stays almost white, only faces turned away darken
      const a = clamp((h - hLo) / (hHi - hLo), 0, 1);
      let r = lerp(SHADOW[0], lerp(LOW[0], HIGH[0], a), lit);
      let g = lerp(SHADOW[1], lerp(LOW[1], HIGH[1], a), lit);
      let b = lerp(SHADOW[2], lerp(LOW[2], HIGH[2], a), lit);
      const rock = smooth(0.35, 0.7, T.rockAt(x, z));
      if (rock > 0) {
        const f = 0.62 + 0.45 * lit;
        r = lerp(r, ROCK[0] * f, rock * 0.85); g = lerp(g, ROCK[1] * f, rock * 0.85); b = lerp(b, ROCK[2] * f, rock * 0.85);
      }
      if (hasIce) {
        const ice = T.glacierAt(x, z);
        if (ice > 0) { const f = 0.8 + 0.22 * lit; r = lerp(r, ICE[0] * f, ice * 0.8); g = lerp(g, ICE[1] * f, ice * 0.8); b = lerp(b, ICE[2] * f, ice * 0.8); }
      }
      const wet = T.isWater(x, z);
      if (wet) { const c = T.lakeAt(x, z) ? LAKE : DAMC; r = c[0]; g = c[1]; b = c[2]; }
      const tc = wet ? 0 : cov[j * mw + i];
      if (tc > 0) {
        const f = Math.min(1, tc) * 0.92, l2 = 0.55 + 0.5 * lit;
        r = lerp(r, lerp(FIR[0], FIR_LIT[0], l2 - 0.5), f); g = lerp(g, lerp(FIR[1], FIR_LIT[1], l2 - 0.5), f); b = lerp(b, lerp(FIR[2], FIR_LIT[2], l2 - 0.5), f);
      }
      // contour lines (real altitude), anti-aliased from the altitude change per pixel; none on dead-flat ground
      const gm = Math.sqrt(gx * gx + gz * gz);
      if (gm > 0.004 && !wet) {
        const alt = realAlt(h), w = gm * realPerPx;
        const dMin = Math.abs(((alt / cMin) % 1 + 1.5) % 1 - 0.5) * cMin;
        const dMaj = Math.abs(((alt / cMaj) % 1 + 1.5) % 1 - 0.5) * cMaj;
        const minor = (1 - smooth(0.35 * w, 1.1 * w, dMin)) * (1 - smooth(cMin / 6, cMin / 3, w));
        const major = 1 - smooth(0.6 * w, 1.6 * w, dMaj);
        const al = Math.max(minor * 0.16, major * 0.3) * (1 - 0.6 * Math.min(1, tc));
        if (al > 0) { r = lerp(r, 92, al); g = lerp(g, 104, al); b = lerp(b, 160, al); }
      }
      D[o] = r; D[o + 1] = g; D[o + 2] = b; D[o + 3] = 255;
    }
    if (performance.now() - t0 > 14) {
      progress(0.05 + 0.85 * (j / mh));
      await nextFrame();
      if (cancelled()) return null;
      t0 = performance.now();
    }
  }
  progress(0.92);

  // ---- poster background, framed map
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, W, H);
  const rr = 10 * U;
  ctx.save();
  ctx.shadowColor = 'rgba(60, 80, 140, 0.22)'; ctx.shadowBlur = 10 * U; ctx.shadowOffsetY = 2 * U;
  roundRect(ctx, mx, my, mw, mh, rr); ctx.fillStyle = '#fff'; ctx.fill();
  ctx.restore();
  const tile = document.createElement('canvas');
  tile.width = mw; tile.height = mh;
  tile.getContext('2d').putImageData(img, 0, 0);
  ctx.save();
  roundRect(ctx, mx, my, mw, mh, rr); ctx.clip();
  ctx.drawImage(tile, mx, my);
  tile.width = tile.height = 0;

  const occ = new Occupancy(16 * U);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  // roads (real-terrain maps)
  const road = T.road;
  for (const line of [road?.valley, road?.access]) {
    if (!Array.isArray(line) || line.length < 2) continue;
    const pts = line.map((p) => toPx(p[0], p[1]));
    strokePath(ctx, pts, '#ffffff', 3.4 * U);
    strokePath(ctx, pts, '#d6c3a5', 1.8 * U);
  }
  // buildings: footprints at their real size (a village texture), at least a few px
  for (const b of data.buildings) {
    const def = BUILDINGS[b.type];
    const [px, py] = toPx(b.x, b.z);
    const w = Math.max(2.6 * U, (def.w || 8) * k), d = Math.max(2.6 * U, (def.d || 8) * k);
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(-(b.rot || 0) - yaw);
    ctx.fillStyle = b.type === 'parking' ? '#c9cfdc' : '#cf7466';
    ctx.strokeStyle = b.type === 'parking' ? '#9aa3b8' : '#8f4a43';
    ctx.lineWidth = 0.5 * U;
    ctx.fillRect(-w / 2, -d / 2, w, d); ctx.strokeRect(-w / 2, -d / 2, w, d);
    ctx.restore();
  }

  // pistes: white casing under all of them, then the colours (green first, black on top)
  const lw = clamp(0.55 * 20 * k, 2.1 * U, 4.2 * U);
  const pistePx = data.pistes.map((p) => {
    const pts = [];
    let last = null;
    for (let i = 0; i < p.P.length; i += 3) {
      const q = toPx(p.P[i], p.P[i + 2]);
      if (!last || Math.hypot(q[0] - last[0], q[1] - last[1]) >= 1.5 || i === p.P.length - 3) { pts.push(q); last = q; }
    }
    const w = clamp(p.width * k * 0.55, lw * 0.8, lw * 1.25);
    return { p, pts, w };
  });
  for (const q of pistePx) strokePath(ctx, q.pts, 'rgba(255,255,255,0.92)', q.w + 2 * U);
  for (let d = 0; d <= 3; d++) for (const q of pistePx) if (q.p.diff === d) strokePath(ctx, q.pts, PISTE_COLORS[d], q.w);

  // lifts: line style by type, stations as dots
  const liftPx = data.lifts.map((l) => ({ l, a: toPx(l.ax, l.az), b: toPx(l.bx, l.bz) }));
  for (const { l, a, b } of liftPx) drawLift(ctx, l.type, a, b);
  const stR = 2.6 * U;
  for (const { a, b } of liftPx) {
    for (const [p, r] of [[a, stR], [b, stR * 0.85]]) {
      ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, Math.PI * 2);
      ctx.fillStyle = LIFT_INK; ctx.fill();
      ctx.lineWidth = 1.1 * U; ctx.strokeStyle = '#fff'; ctx.stroke();
      occ.add([[p[0], p[1], r + 1.5 * U]]);
    }
  }

  // corner plates first (labels must not run under them): north arrow top-right, scale bottom-left
  const naR = 17 * U, na = [mx + mw - naR - 8 * U, my + naR + 8 * U];
  occ.add([[na[0], na[1], naR + 3 * U]]);
  const scale = scaleBar(F);
  const sb = { x: mx + 9 * U, y: my + mh - 9 * U - 22 * U, w: scale.px + 20 * U, h: 22 * U };
  occ.add(rectCircles(sb.x, sb.y, sb.w, sb.h));

  // villages: always shown (they are the anchors of the map)
  const vfs = 15 * U;
  const village = [];
  for (const h of data.homes) {
    if (!h.name) continue;
    const [px, py0] = toPx(h.x, h.z);
    if (px < mx || px > mx + mw || py0 < my || py0 > my + mh) continue;
    const py = py0 + 13 * U;
    ctx.font = font(900, vfs);
    const txt = h.name.toUpperCase();
    const tw = measureSpaced(ctx, txt, 0.08 * vfs);
    const cs = lineCircles(px - tw / 2, py, px + tw / 2, py, vfs * 0.62);
    occ.add(cs);
    village.push({ txt, px, py, tw });
  }

  // service pictos (one per spot: a second cafe next to the first is not drawn twice)
  const badgeR = 8.5 * U;
  const badges = [];
  const svc = data.buildings.filter((b) => SERVICE[b.type]).sort((a, b) => (a.type === 'home' ? -1 : 0) - (b.type === 'home' ? -1 : 0));
  for (const b of svc) {
    const [px, py] = toPx(b.x, b.z);
    if (px < mx + badgeR || px > mx + mw - badgeR || py < my + badgeR || py > my + mh - badgeR) continue;
    let placed = null;
    for (const [ox, oy] of [[0, -1.6], [1.5, -0.9], [-1.5, -0.9], [1.6, 0.6], [-1.6, 0.6], [0, 1.6]]) {
      const c = [[px + ox * badgeR, py + oy * badgeR, badgeR + 1.2 * U]];
      if (occ.free(c)) { occ.add(c); placed = [c[0][0], c[0][1]]; break; }
    }
    if (placed) badges.push({ type: b.type, x: placed[0], y: placed[1], ax: px, ay: py });
  }

  // labels: by importance (length on the poster), lifts and pistes together; the ones that do not fit are dropped
  const pfs = 11.5 * U, lfs = 10.5 * U;
  const cand = [];
  for (const q of pistePx) cand.push({ kind: 'piste', q, imp: polyLen(q.pts) });
  for (const L of liftPx) cand.push({ kind: 'lift', L, imp: Math.hypot(L.b[0] - L.a[0], L.b[1] - L.a[1]) * 1.15 });
  cand.sort((a, b) => b.imp - a.imp);
  const labels = [];
  for (const c of cand) {
    if (c.kind === 'piste') {
      if (!c.q.p.name) continue;
      ctx.font = font(800, pfs);
      const tw = ctx.measureText(c.q.p.name).width + 2 * U;
      const lab = placeAlong(c.q.pts, tw, pfs, occ, F);
      if (lab) labels.push({ ...lab, text: c.q.p.name, fs: pfs, w: 800, col: shade(PISTE_COLORS[c.q.p.diff], c.q.p.diff === 3 ? 1 : 0.78), style: '' });
    } else {
      const { L } = c;
      if (!L.l.name) continue;
      ctx.font = font(700, lfs, 'italic');
      const tw = ctx.measureText(L.l.name).width + 2 * U;
      const lab = placeAlong([L.a, L.b], tw, lfs, occ, F, 0.95 * lfs);
      if (lab) labels.push({ ...lab, text: L.l.name, fs: lfs, w: 700, col: LIFT_INK, style: 'italic' });
    }
  }
  // lake names, where they fit (after the network: it comes first)
  for (const l of game.terrain.lakes ? game.terrain.lakes.lakes : []) {
    if (!l.name) continue;
    const a = toPx(l.box[0], l.box[1]), b = toPx(l.box[2], l.box[3]), fs = 10 * U;
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 26 * U) continue;
    const x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2;
    ctx.font = font(700, fs, 'italic');
    const tw = ctx.measureText(l.name).width + 2 * U;
    if (x - tw / 2 < mx + fs || x + tw / 2 > mx + mw - fs || y < my + fs || y > my + mh - fs) continue;
    const cs = lineCircles(x - tw / 2, y, x + tw / 2, y, fs * 0.6);
    if (!occ.free(cs)) continue;
    occ.add(cs);
    labels.push({ x, y, ang: 0, text: l.name, fs, w: 700, col: '#2f6f9e', style: 'italic' });
  }
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const L of labels) {
    ctx.save();
    ctx.translate(L.x, L.y); ctx.rotate(L.ang);
    ctx.font = font(L.w, L.fs, L.style);
    ctx.lineWidth = 0.42 * L.fs; ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.strokeText(L.text, 0, 0);
    ctx.fillStyle = L.col; ctx.fillText(L.text, 0, 0);
    ctx.restore();
  }
  for (const B of badges) drawBadge(ctx, B, badgeR);
  for (const v of village) {
    ctx.font = font(900, vfs);
    drawSpaced(ctx, v.txt, v.px, v.py, 0.08 * vfs, INK, 0.5 * vfs);
  }
  drawNorth(ctx, na[0], na[1], naR, yaw);
  drawScale(ctx, sb, scale);
  ctx.restore();
  // thin frame line
  roundRect(ctx, mx, my, mw, mh, rr); ctx.lineWidth = 1 * U; ctx.strokeStyle = 'rgba(123,134,166,0.35)'; ctx.stroke();

  drawHeader(ctx, F, data);
  drawFooter(ctx, F, data);
  progress(1);
  return canvas;
}

// ------------------------------------------------------------------ drawing helpers
export function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

export function strokePath(ctx, pts, col, w) {
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.strokeStyle = col; ctx.lineWidth = w; ctx.stroke();
}

export function polyLen(pts) { let s = 0; for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return s; }

export function lineCircles(x0, y0, x1, y1, r) {
  const len = Math.hypot(x1 - x0, y1 - y0), n = Math.max(2, Math.ceil(len / (r * 1.3)) + 1), out = [];
  for (let i = 0; i < n; i++) { const f = i / (n - 1); out.push([lerp(x0, x1, f), lerp(y0, y1, f), r]); }
  return out;
}
function rectCircles(x, y, w, h) { return lineCircles(x + h / 2, y + h / 2, x + w - h / 2, y + h / 2, h * 0.72); }

/**
 * Finds a spot for a label of width tw along a screen polyline: straight enough there, free on the occupancy grid,
 * inside the map. offset: shift to the side of the line (lifts: the name sits beside the cable). Registers the spot.
 */
export function placeAlong(pts, tw, fs, occ, F, offset = 0) {
  const n = pts.length;
  if (n < 2) return null;
  const cum = [0];
  for (let i = 1; i < n; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const L = cum[n - 1];
  const at = (s) => {
    let i = 1;
    while (i < n - 1 && cum[i] < s) i++;
    const f = clamp((s - cum[i - 1]) / Math.max(1e-6, cum[i] - cum[i - 1]), 0, 1);
    return [lerp(pts[i - 1][0], pts[i][0], f), lerp(pts[i - 1][1], pts[i][1], f), i];
  };
  const inside = (x, y) => x > F.mx + fs && x < F.mx + F.mw - fs && y > F.my + fs && y < F.my + F.mh - fs;
  const tries = [];
  if (L >= tw * 1.1) for (const f of [0.5, 0.36, 0.64, 0.22, 0.78, 0.12, 0.88]) tries.push(f);
  for (const f of tries) {
    const s = f * L;
    if (s - tw / 2 < 0 || s + tw / 2 > L) continue;
    const p0 = at(s - tw / 2), p1 = at(s + tw / 2);
    // straightness: the path between stays within ~0.4 font size of the chord
    const cx = p1[0] - p0[0], cy = p1[1] - p0[1], cl = Math.hypot(cx, cy);
    if (cl < tw * 0.9) continue;
    let ok = true;
    for (let i = p0[2]; i < p1[2] && ok; i++) {
      const d = Math.abs((pts[i][0] - p0[0]) * cy - (pts[i][1] - p0[1]) * cx) / cl;
      if (d > 0.4 * fs) ok = false;
    }
    if (!ok) continue;
    let ang = Math.atan2(cy, cx);
    if (ang > Math.PI / 2) ang -= Math.PI; else if (ang < -Math.PI / 2) ang += Math.PI;
    let mxp = (p0[0] + p1[0]) / 2, myp = (p0[1] + p1[1]) / 2;
    if (offset) { mxp += Math.sin(ang) * offset; myp -= Math.cos(ang) * offset; } // above the line on the poster
    const hx = Math.cos(ang) * tw / 2, hy = Math.sin(ang) * tw / 2;
    if (!inside(mxp - hx, myp - hy) || !inside(mxp + hx, myp + hy)) continue;
    const cs = lineCircles(mxp - hx, myp - hy, mxp + hx, myp + hy, fs * 0.6);
    if (!occ.free(cs)) continue;
    occ.add(cs);
    return { x: mxp, y: myp, ang };
  }
  // short piste: horizontal, next to its middle
  const m = at(L / 2);
  for (const [ox, oy] of [[0, -1.1], [0, 1.1], [0, 0]]) {
    const x = m[0] + ox * fs, y = m[1] + oy * fs;
    if (!inside(x - tw / 2, y) || !inside(x + tw / 2, y)) continue;
    const cs = lineCircles(x - tw / 2, y, x + tw / 2, y, fs * 0.6);
    if (!occ.free(cs)) continue;
    occ.add(cs);
    return { x, y, ang: 0 };
  }
  return null;
}

/** lift line by type: surface lifts dashed, chairlifts with towers, gondolas double with cabins, carpets dotted */
export function drawLift(ctx, type, a, b) {
  const st = LIFT_STYLE[type] || 'chair';
  const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
  if (len < 1) return;
  const ux = dx / len, uy = dy / len, nx = -uy, ny = ux;
  const line = (col, w, dash) => {
    ctx.setLineDash(dash || []);
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
    ctx.strokeStyle = col; ctx.lineWidth = w; ctx.stroke();
    ctx.setLineDash([]);
  };
  ctx.lineCap = 'butt';
  if (st === 'gondola') {
    line('#fff', 5.6 * U); line(LIFT_INK, 3.6 * U); line('#fff', 1.2 * U);
  } else if (st === 'chair') {
    line('#fff', 3.8 * U); line(LIFT_INK, 1.6 * U);
    const step = 13 * U, tl = 2.4 * U;
    ctx.beginPath();
    for (let s = step; s < len - step * 0.5; s += step) {
      const x = a[0] + ux * s, y = a[1] + uy * s;
      ctx.moveTo(x - nx * tl, y - ny * tl); ctx.lineTo(x + nx * tl, y + ny * tl);
    }
    ctx.strokeStyle = LIFT_INK; ctx.lineWidth = 1.2 * U; ctx.stroke();
  } else if (st === 'surface') {
    line('#fff', 3.6 * U); line(LIFT_INK, 1.5 * U, [4.5 * U, 2.6 * U]);
  } else {
    line('#fff', 3.2 * U); line(LIFT_INK, 1.4 * U, [1.2 * U, 1.8 * U]);
  }
  ctx.lineCap = 'round';
}

function drawGlyph(ctx, g, x, y, size, col) {
  if (g === 'P' || g === 'i') {
    ctx.font = font(900, size * (g === 'P' ? 0.78 : 0.82));
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = col;
    ctx.fillText(g, x, y + size * 0.04);
    return;
  }
  ctx.save();
  ctx.translate(x - size / 2, y - size / 2);
  ctx.scale(size / 24, size / 24);
  ctx.strokeStyle = col; ctx.lineWidth = g === 'cross' ? 3.6 : 2.1; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.stroke(new Path2D(GLYPH[g]));
  ctx.restore();
}

export function drawBadge(ctx, B, r) {
  const s = SERVICE[B.type];
  if (Math.hypot(B.x - B.ax, B.y - B.ay) > r * 0.5) { // short leader to the building
    ctx.beginPath(); ctx.moveTo(B.ax, B.ay); ctx.lineTo(B.x, B.y);
    ctx.strokeStyle = 'rgba(44,53,86,0.45)'; ctx.lineWidth = 0.8 * U; ctx.stroke();
  }
  ctx.beginPath(); ctx.arc(B.x, B.y, r, 0, Math.PI * 2);
  ctx.fillStyle = s.col; ctx.fill();
  ctx.lineWidth = 1.2 * U; ctx.strokeStyle = '#fff'; ctx.stroke();
  drawGlyph(ctx, s.g, B.x, B.y, r * 1.35, '#fff');
}

export function measureSpaced(ctx, txt, sp) { return ctx.measureText(txt).width + sp * Math.max(0, txt.length - 1); }
export function drawSpaced(ctx, txt, cx, cy, sp, col, halo) {
  const w = measureSpaced(ctx, txt, sp);
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  let x = cx - w / 2;
  const chars = [...txt].map((ch) => { const cw = ctx.measureText(ch).width; const o = { ch, x }; x += cw + sp; return o; });
  if (halo) { ctx.lineWidth = halo; ctx.strokeStyle = 'rgba(255,255,255,0.95)'; for (const c of chars) ctx.strokeText(c.ch, c.x, cy); }
  ctx.fillStyle = col;
  for (const c of chars) ctx.fillText(c.ch, c.x, cy);
  ctx.textAlign = 'center';
}

export function drawNorth(ctx, x, y, r, yaw) {
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255,255,255,0.88)'; ctx.fill();
  ctx.lineWidth = 1 * U; ctx.strokeStyle = 'rgba(123,134,166,0.5)'; ctx.stroke();
  ctx.save();
  ctx.translate(x, y); ctx.rotate(yaw); // north shows `yaw` clockwise from up (same as the HUD compass)
  const n = r * 0.5, w = r * 0.2;
  ctx.beginPath(); ctx.moveTo(0, -n); ctx.lineTo(w, 0); ctx.lineTo(-w, 0); ctx.closePath(); ctx.fillStyle = '#e05a5a'; ctx.fill();
  ctx.beginPath(); ctx.moveTo(0, n * 0.75); ctx.lineTo(w, 0); ctx.lineTo(-w, 0); ctx.closePath(); ctx.fillStyle = '#c3cbe0'; ctx.fill();
  ctx.font = font(900, r * 0.36); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.translate(0, -r * 0.72); ctx.rotate(-yaw);
  ctx.fillStyle = INK; ctx.fillText(t('pmap.north'), 0, 0);
  ctx.restore();
}

function scaleBar(F) {
  const realPerPx = dispScale() / F.k;
  const target = F.mw * 0.14 * realPerPx;
  const nice = [50, 100, 200, 250, 500, 1000, 2000, 2500, 5000];
  const m = nice.reduce((best, v) => (Math.abs(Math.log(v / target)) < Math.abs(Math.log(best / target)) ? v : best), nice[0]);
  return { m, px: m / realPerPx, label: m >= 1000 ? `${m / 1000} km` : `${m} m` };
}

function drawScale(ctx, sb, s) {
  ctx.save();
  roundRect(ctx, sb.x, sb.y, sb.w, sb.h, 6 * U);
  ctx.fillStyle = 'rgba(255,255,255,0.88)'; ctx.fill();
  const x0 = sb.x + 10 * U, y = sb.y + sb.h * 0.66, hh = 2.4 * U;
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = i % 2 ? '#fff' : INK;
    ctx.fillRect(x0 + (s.px / 4) * i, y - hh / 2, s.px / 4, hh);
  }
  ctx.strokeStyle = INK; ctx.lineWidth = 0.6 * U; ctx.strokeRect(x0, y - hh / 2, s.px, hh);
  ctx.font = font(800, 8 * U); ctx.fillStyle = INK; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  ctx.fillText('0', x0 - 2 * U, y - 3 * U);
  ctx.textAlign = 'right';
  ctx.fillText(s.label, x0 + s.px + 3 * U, y - 3 * U);
  ctx.restore();
}

function starPath(ctx, cx, cy, r) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5, rr = i % 2 ? r * 0.46 : r;
    const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
    if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
  }
  ctx.closePath();
}

function fitFont(ctx, txt, weight, px, maxW, style = '') {
  let s = px;
  ctx.font = font(weight, s, style);
  while (s > 8 && ctx.measureText(txt).width > maxW) { s -= 1; ctx.font = font(weight, s, style); }
  return s;
}

export function drawHeader(ctx, F, data, cards = false) {
  const x = F.mx + 2 * U, starR = 9 * U, starsW = 5 * starR * 2.3;
  const nameMax = F.mw - starsW - 20 * U;
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  if (cards) { // over a picture (the panorama): paper cards behind the title block and the stars, always readable
    ctx.font = font(800, 9.5 * U);
    const subTxt = `${t('pmap.poster').toUpperCase()}  ·  ${t('pmap.season', { n: data.season }).toUpperCase()}`;
    let subW = 0;
    for (const ch of subTxt) subW += ctx.measureText(ch).width + 0.12 * 9.5 * U;
    fitFont(ctx, data.name, 900, 26 * U, nameMax);
    const w = Math.max(ctx.measureText(data.name).width, subW) + 18 * U;
    const card = (cx, cy, cw, ch) => {
      ctx.save();
      ctx.shadowColor = 'rgba(30,40,70,0.22)'; ctx.shadowBlur = 10 * U; ctx.shadowOffsetY = 2 * U;
      roundRect(ctx, cx, cy, cw, ch, 6 * U); ctx.fillStyle = 'rgba(250,251,254,0.93)'; ctx.fill();
      ctx.restore();
    };
    card(x - 9 * U, PAD - 6 * U, w, 46 * U);
    card(F.mx + F.mw - starsW - 4 * U, PAD + 2 * U, starsW + 8 * U, 24 * U);
  }
  fitFont(ctx, data.name, 900, 26 * U, nameMax);
  ctx.fillStyle = INK;
  ctx.fillText(data.name, x, PAD + 20 * U);
  ctx.font = font(800, 9.5 * U);
  ctx.fillStyle = MUTED;
  const sub = `${t('pmap.poster').toUpperCase()}  ·  ${t('pmap.season', { n: data.season }).toUpperCase()}`;
  drawSpacedLeft(ctx, sub, x, PAD + 33 * U, 0.12 * 9.5 * U);
  for (let i = 0; i < 5; i++) {
    const cx = F.mx + F.mw - starR - i * starR * 2.3, cy = PAD + 14 * U;
    starPath(ctx, cx, cy, starR);
    const on = 4 - i < data.stars;
    ctx.fillStyle = on ? '#f2b84b' : 'rgba(197,204,223,0.55)'; ctx.fill();
    ctx.lineWidth = 0.8 * U; ctx.strokeStyle = on ? '#d99a2b' : '#c5ccdf'; ctx.stroke();
  }
}

function drawSpacedLeft(ctx, txt, x, y, sp) {
  for (const ch of txt) { ctx.fillText(ch, x, y); x += ctx.measureText(ch).width + sp; }
}

export function fmtKmPoster(m) {
  const km = dispLen(m) / 1000;
  return `${km.toFixed(km >= 100 ? 0 : 1).replace('.', t('pmap.decimal'))} km`;
}
function fmtInt(n) { return numStr(Math.round(n)); }

export function drawFooter(ctx, F, data) {
  const y0 = F.my + F.mh + 8 * U;
  let x = F.mx + 2 * U;
  ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
  // key numbers
  const stats = [
    [fmtKmPoster(data.km), t('pmap.stat.km')],
    [fmtInt(data.pistes.length), t('pmap.stat.pistes', { n: data.pistes.length })],
    [fmtInt(data.lifts.length), t('pmap.stat.lifts', { n: data.lifts.length })],
  ];
  if (data.altLo != null) stats.push([`${fmtInt(Math.round(data.altLo / 10) * 10)} – ${fmtInt(Math.round(data.altHi / 10) * 10)} m`, t('pmap.stat.alt')]);
  for (const [v, l] of stats) {
    ctx.font = font(900, 15 * U); ctx.fillStyle = INK;
    ctx.fillText(v, x, y0 + 15 * U);
    const vw = ctx.measureText(v).width;
    ctx.font = font(700, 8.5 * U); ctx.fillStyle = MUTED;
    ctx.fillText(l, x, y0 + 26 * U);
    x += Math.max(vw, ctx.measureText(l).width) + 18 * U;
  }
  // pistes by colour, next to the numbers
  for (let d = 0; d < 4; d++) {
    if (!data.byDiff[d]) continue;
    ctx.beginPath(); ctx.arc(x + 5 * U, y0 + 10 * U, 5 * U, 0, Math.PI * 2); ctx.fillStyle = PISTE_COLORS[d]; ctx.fill();
    ctx.font = font(900, 12 * U); ctx.fillStyle = INK;
    ctx.fillText(String(data.byDiff[d]), x + 13 * U, y0 + 14.5 * U);
    x += 13 * U + ctx.measureText(String(data.byDiff[d])).width + 10 * U;
  }
  // legend
  const ly = y0 + 44 * U;
  let lx = F.mx + 2 * U;
  const item = (draw, label) => {
    ctx.font = font(700, 8.5 * U);
    const w = ctx.measureText(label).width;
    if (lx + 22 * U + w > F.mx + F.mw - 60 * U) return;
    draw(lx, ly);
    ctx.fillStyle = INK; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    ctx.fillText(label, lx + 22 * U, ly);
    lx += 22 * U + w + 12 * U;
  };
  for (let d = 0; d < 4; d++) {
    item((x0, y) => { ctx.lineCap = 'round'; strokePath(ctx, [[x0 + 2 * U, y], [x0 + 17 * U, y]], PISTE_COLORS[d], 3.6 * U); }, t(`pmap.diff.${d}`));
  }
  const styles = new Set(data.lifts.map((l) => LIFT_STYLE[l.type] || 'chair'));
  for (const st of ['carpet', 'surface', 'chair', 'gondola']) {
    if (!styles.has(st)) continue;
    const type = { carpet: 'carpet', surface: 'tbar', chair: 'chair4', gondola: 'gondola' }[st];
    item((x0, y) => drawLift(ctx, type, [x0, y], [x0 + 19 * U, y]), t(`pmap.lift.${st}`));
  }
  const kinds = new Map();
  for (const b of data.buildings) { const s = SERVICE[b.type]; if (s && b.type !== 'home' && !kinds.has(s.g)) kinds.set(s.g, b.type); }
  for (const [, type] of kinds) {
    item((x0, y) => drawBadge(ctx, { type, x: x0 + 9 * U, y, ax: x0 + 9 * U, ay: y }, 6.5 * U), t(`pmap.svc.${type}`));
  }
  // credit
  ctx.font = font(900, 10 * U); ctx.fillStyle = 'rgba(123,134,166,0.75)'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  ctx.fillText('Peakside', F.mx + F.mw - 2 * U, ly);
  ctx.textAlign = 'left';
}

/** file name of the PNG: "plan-des-pistes-val-meleze.png" */
export function pisteMapFileName(game) {
  const slug = resortName(game.state).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'peakside';
  return `${t('pmap.file')}-${slug}.png`;
}

/** one-line summary for the share sheet */
export function pisteMapShareText(game) {
  const d = collectPisteMap(game);
  return t('pmap.shareText', { name: d.name, km: fmtKmPoster(d.km), lifts: d.lifts.length, stars: '★'.repeat(d.stars) || '—' });
}
