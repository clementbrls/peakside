// Shared low-poly geometry factories for buildings and decorations (owner: buildings agent).
// Every building is ONE merged, vertex-colored BufferGeometry (+ one tiny merged "windows" geometry that
// uses a shared emissive material following the night). Local frame: origin = footprint centre on the
// ground, +y up, the door/front faces +z. All geometries are cached per type and shared by instances.
import * as THREE from 'three';
import { BUILDINGS } from '../config/balance.js';

// ---------------------------------------------------------------------------------------------- palette
const P = {
  snow: '#f4f7fb', snowShade: '#dfe7f3', stone: '#a7a9bd', stoneDark: '#8486a0', stoneLight: '#c4c6d6',
  wood: '#b07a52', woodDark: '#8a5a3c', woodLight: '#c99468', deck: '#c79a6b', trunk: '#7a5a48',
  roof: '#c4574f', roofDark: '#a8443f', roofGrey: '#6f7390', roofBlue: '#5b6fa6',
  cream: '#efe3cf', creamDark: '#e2d2b6', yellow: '#ecc96a', sky: '#9ec1e6', mint: '#9ccfb4',
  asphalt: '#b4b8c9', line: '#f4f7fb', dark: '#4a4658', door: '#7a4c34',
  red: '#e05a5a', blue: '#4a86e8', green: '#5cb85c', orange: '#f08a4b', pink: '#e7a0c0', teal: '#6cc3c4', white: '#ffffff',
  firDark: '#3f6e5a', firLight: '#5b8c6e', firTip: '#8fb89a', water: '#8fc4e8', carpet: '#d4505a',
};
const _cc = {};
function rgb(hex) {
  if (Array.isArray(hex)) return hex;
  let v = _cc[hex];
  if (!v) { const c = new THREE.Color(hex); v = _cc[hex] = [c.r, c.g, c.b]; }
  return v;
}

// ---------------------------------------------------------------------------------------------- builder
class Builder {
  constructor() { this.pos = []; this.col = []; this.swap = false; }

  /** one triangle (CCW seen from outside). With `swap` the (x,z) axes are exchanged (ridge along z). */
  tri(a, b, c, color) {
    const k = rgb(color);
    this._push(a, b, c, k, k, k);
  }

  triC(a, b, c, ca, cb, cc) { this._push(a, b, c, rgb(ca), rgb(cb), rgb(cc)); }

  _push(a, b, c, ka, kb, kc) {
    const p = this.pos, q = this.col;
    if (this.swap) { p.push(a[2], a[1], a[0], c[2], c[1], c[0], b[2], b[1], b[0]); q.push(...ka, ...kc, ...kb); }
    else { p.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]); q.push(...ka, ...kb, ...kc); }
  }

  quad(a, b, c, d, color) { this.tri(a, b, c, color); this.tri(a, c, d, color); }

  /** axis aligned box, 5 faces (no bottom). */
  box(x0, y0, z0, x1, y1, z1, color, top = color) {
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], color);
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], color);
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], color);
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], color);
    this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], top);
  }

  /** box centred on (cx,cz) */
  boxC(cx, y0, cz, w, h, d, color, top) { this.box(cx - w / 2, y0, cz - d / 2, cx + w / 2, y0 + h, cz + d / 2, color, top); }

  /** n-sided prism (side quads + top fan), centre (cx,cz), base y0. */
  cyl(cx, y0, cz, r, h, color, n = 6, top = color) {
    const y1 = y0 + h;
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2, a1 = ((i + 1) / n) * Math.PI * 2;
      const x0 = cx + Math.cos(a0) * r, z0 = cz + Math.sin(a0) * r;
      const x1 = cx + Math.cos(a1) * r, z1 = cz + Math.sin(a1) * r;
      this.quad([x1, y0, z1], [x0, y0, z0], [x0, y1, z0], [x1, y1, z1], color);
      this.tri([cx, y1, cz], [x1, y1, z1], [x0, y1, z0], top);
    }
  }

  /** cone / n-gonal pyramid, open at the bottom. */
  cone(cx, y0, cz, r, h, color, n = 6, tipColor = color) {
    const ka = rgb(color), kt = rgb(tipColor);
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2, a1 = ((i + 1) / n) * Math.PI * 2;
      this._push([cx + Math.cos(a1) * r, y0, cz + Math.sin(a1) * r], [cx + Math.cos(a0) * r, y0, cz + Math.sin(a0) * r],
        [cx, y0 + h, cz], ka, ka, kt);
    }
  }

  /** gable roof. Ridge runs along the first axis (x, or z with `swap`), eave rectangle u0..u1 x v0..v1 at y0. */
  gable(u0, u1, v0, v1, y0, rise, roofCol, { ou = 0.5, ov = 0.8, endCol = P.cream, snow = true } = {}) {
    const vm = (v0 + v1) / 2, yr = y0 + rise, half = (v1 - v0) / 2;
    const dy = (rise / half) * ov;          // eave drop caused by the overhang
    const ya = y0 - dy, ua = u0 - ou, ub = u1 + ou;
    this.quad([ua, ya, v1 + ov], [ub, ya, v1 + ov], [ub, yr, vm], [ua, yr, vm], roofCol);
    this.quad([ub, ya, v0 - ov], [ua, ya, v0 - ov], [ua, yr, vm], [ub, yr, vm], roofCol);
    this.tri([u0, y0, v0], [u0, y0, v1], [u0, yr, vm], endCol);
    this.tri([u1, y0, v1], [u1, y0, v0], [u1, yr, vm], endCol);
    if (snow) {
      const t0 = 0.22, lift = 0.16, e = 0.06;
      const vf = v1 + ov + (vm - v1 - ov) * t0, yf = ya + (yr - ya) * t0;
      const vb = v0 - ov + (vm - v0 + ov) * t0;
      this.quad([ua - e, yf + lift, vf], [ub + e, yf + lift, vf], [ub + e, yr + lift, vm], [ua - e, yr + lift, vm], P.snow);
      this.quad([ub + e, yf + lift, vb], [ua - e, yf + lift, vb], [ua - e, yr + lift, vm], [ub + e, yr + lift, vm], P.snow);
    }
  }

  /** four sided pyramid roof with snow cap */
  pyramid(cx, cz, hw, hd, y0, h, color, snow = true) {
    const ap = [cx, y0 + h, cz];
    this.tri([cx - hw, y0, cz + hd], [cx + hw, y0, cz + hd], ap, color);
    this.tri([cx + hw, y0, cz + hd], [cx + hw, y0, cz - hd], ap, color);
    this.tri([cx + hw, y0, cz - hd], [cx - hw, y0, cz - hd], ap, color);
    this.tri([cx - hw, y0, cz - hd], [cx - hw, y0, cz + hd], ap, color);
    if (snow) {
      const f = 0.5, yy = y0 + h * f + 0.1, hh = h * (1 - f), sw = hw * (1 - f) + 0.12, sd = hd * (1 - f) + 0.12;
      const a2 = [cx, y0 + h + 0.16, cz];
      this.tri([cx - sw, yy, cz + sd], [cx + sw, yy, cz + sd], a2, P.snow);
      this.tri([cx + sw, yy, cz + sd], [cx + sw, yy, cz - sd], a2, P.snow);
      this.tri([cx + sw, yy, cz - sd], [cx - sw, yy, cz - sd], a2, P.snow);
      this.tri([cx - sw, yy, cz - sd], [cx - sw, yy, cz + sd], a2, P.snow);
      void hh;
    }
  }

  // ---- window quads (used on the "windows" builder; plane at the wall + a tiny offset)
  /** window on a wall facing +z (dir=1) or -z (dir=-1) */
  winZ(x, y, z, w, h, dir = 1) {
    const a = [x - w / 2, y - h / 2, z], b = [x + w / 2, y - h / 2, z], c = [x + w / 2, y + h / 2, z], d = [x - w / 2, y + h / 2, z];
    if (dir > 0) this.quad(a, b, c, d, P.white); else this.quad(b, a, d, c, P.white);
  }

  /** window on a wall facing +x (dir=1) or -x (dir=-1); (z = centre along the wall) */
  winX(x, y, z, w, h, dir = 1) {
    const a = [x, y - h / 2, z + w / 2], b = [x, y - h / 2, z - w / 2], c = [x, y + h / 2, z - w / 2], d = [x, y + h / 2, z + w / 2];
    if (dir > 0) this.quad(a, b, c, d, P.white); else this.quad(b, a, d, c, P.white);
  }

  /** flat horizontal rectangle (e.g. road markings), facing up */
  flat(x0, z0, x1, z1, y, color) { this.quad([x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0], color); }

  /** pole with a small flag */
  flagPole(x, z, h, color, y0 = 0) {
    this.box(x - 0.07, y0, z - 0.07, x + 0.07, y0 + h, z + 0.07, P.stoneLight);
    this.quad([x + 0.07, y0 + h - 1.5, z], [x + 1.5, y0 + h - 1.5, z], [x + 1.5, y0 + h - 0.1, z], [x + 0.07, y0 + h - 0.1, z], color);
  }

  car(cx, cz, color, alongX = true) {
    if (alongX) {
      this.box(cx - 1.1, 0.12, cz - 0.55, cx + 1.1, 0.72, cz + 0.55, color);
      this.box(cx - 0.55, 0.72, cz - 0.5, cx + 0.5, 1.2, cz + 0.5, P.sky);
    } else {
      this.box(cx - 0.55, 0.12, cz - 1.1, cx + 0.55, 0.72, cz + 1.1, color);
      this.box(cx - 0.5, 0.72, cz - 0.5, cx + 0.5, 1.2, cz + 0.55, P.sky);
    }
  }

  /** parasol: pole + cone */
  parasol(x, z, y0, color, r = 1.5) {
    this.box(x - 0.05, y0, z - 0.05, x + 0.05, y0 + 2.3, z + 0.05, P.woodDark);
    this.cone(x, y0 + 1.9, z, r, 0.7, color, 6);
  }

  table(x, z, y0) {
    this.box(x - 0.45, y0 + 0.78, z - 0.45, x + 0.45, y0 + 0.84, z + 0.45, P.woodLight);
    this.box(x - 0.05, y0, z - 0.05, x + 0.05, y0 + 0.78, z + 0.05, P.woodDark);
  }

  build(withColor = true) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    if (withColor) g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.computeVertexNormals();
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }

  get triCount() { return this.pos.length / 9; }
}

// ---------------------------------------------------------------------------------------------- building models
/** local position (2 m in front of the door) [x, z] per building type (default z = d/2 + 2) */
const DOOR_X = { home: 0, cafe: -1.2, rental: 2.8 };
export function doorLocal(type) {
  const def = BUILDINGS[type];
  if (type === 'home') return [0, 1.5];
  return [DOOR_X[type] || 0, def ? def.d / 2 + 2 : 6];
}

/**
 * Resort sign (DECORATIONS.sign): the resort name in big red 3D block capitals on a low metal plinth. The
 * name is drawn with the game font on a canvas, then the inked pixels are merged into boxes (rows -> runs -> runs
 * stacked over identical rows), so any name, accents included, gets solid letters. Width follows the name (capped).
 * The model depends on the name: src/entities/decorations.js keeps one for the current resort name.
 * @returns {{body: THREE.BufferGeometry, bulb: null, height: number, radius: number, width: number, depth: number, tris: number}}
 */
export function buildSignModel(name) {
  const text = String(name || '').toLocaleUpperCase();
  const FONT = '900 64px Nunito, "Segoe UI", sans-serif';
  const c = document.createElement('canvas');
  let ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.font = FONT;
  const nameW = ctx.measureText(text).width, pad = 6;
  const capPx = ctx.measureText('H').actualBoundingBoxAscent || 46;
  c.width = Math.max(1, Math.ceil(pad * 2 + nameW));
  c.height = 110;
  ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.font = FONT;
  ctx.textBaseline = 'alphabetic';
  const base = 82;
  ctx.fillStyle = '#ff0000'; ctx.fillText(text, pad, base);
  const W = c.width, H = c.height, px = ctx.getImageData(0, 0, W, H).data;
  const colAt = (x, y) => (px[(y * W + x) * 4 + 3] < 128 ? 0 : 1);   // 0 none, 1 letter
  let minX = W, maxX = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (colAt(x, y)) { if (x < minX) minX = x; if (x > maxX) maxX = x; }
  const b = new Builder();
  const PLINTH_H = 0.45, DEPTH = 0.55, PD = 1.1;
  let s = SIGN_LETTER_H / capPx;
  if (maxX >= minX && (maxX - minX + 1) * s > SIGN_MAX_W) s = SIGN_MAX_W / (maxX - minX + 1);
  const cx = (minX + maxX + 1) / 2;
  const cols = [null, SIGN_COLORS.letters];
  // runs per row, stacked while the same run continues on the next row
  let open = new Map();
  const flush = (r, yEnd) => b.box((r.x0 - cx) * s, PLINTH_H + (base - yEnd) * s, -DEPTH / 2, (r.x1 - cx) * s, PLINTH_H + (base - r.y0) * s, DEPTH / 2, cols[r.c]);
  for (let y = 0; y <= H; y++) {
    const next = new Map();
    if (y < H) {
      let x = 0;
      while (x < W) {
        const k = colAt(x, y);
        if (!k) { x++; continue; }
        let x1 = x + 1;
        while (x1 < W && colAt(x1, y) === k) x1++;
        const key = x * 100000 + x1 * 4 + k;
        next.set(key, open.get(key) || { x0: x, x1, y0: y, c: k });
        open.delete(key);
        x = x1;
      }
    }
    for (const r of open.values()) flush(r, y);
    open = next;
  }
  const width = maxX >= minX ? (maxX - minX + 1) * s : 4;
  // plinth: brushed metal, with a skirt into the ground (slopes)
  const pw = width / 2 + SIGN_PLINTH_MARGIN;
  b.box(-pw, -1, -PD, pw, PLINTH_H, PD, SIGN_COLORS.plinth, SIGN_COLORS.plinthTop);
  b.box(-pw - 0.02, PLINTH_H - 0.12, -PD - 0.02, pw + 0.02, PLINTH_H - 0.04, PD + 0.02, SIGN_COLORS.trim);
  return { body: b.build(true), bulb: null, height: PLINTH_H + SIGN_LETTER_H * 1.15, radius: pw, width: pw * 2, depth: PD * 2, tris: b.triCount };
}
export const SIGN_LETTER_H = 2.6;   // m, height of the capitals
export const SIGN_MAX_W = 18;       // m, longest row of letters (longer names get smaller letters)
const SIGN_PLINTH_MARGIN = 0.6;     // m, plinth beyond the letters on each side
/** m, the widest a resort sign can be (placement checks use it, so a rename never makes a sign overlap anything) */
export const SIGN_MAX_FOOTPRINT = SIGN_MAX_W + 2 * SIGN_PLINTH_MARGIN;
const SIGN_COLORS = { letters: '#f2503f', plinth: '#b9bfcc', plinthTop: '#d6dae3', trim: '#8a90a4' };

/**
 * Rescue helicopter (src/sim/helicopter.js), local metres, nose towards +z, skids on y = 0.
 * body: cabin, glass, tail boom + fin, skids; rotor: two crossed blades centred on (0, 0, 0), to place at ROTOR_Y and
 * spin around y; tail: tail rotor centred on (0, 0, 0), to place at TAIL_POS and spin around x.
 * @returns {{body: THREE.BufferGeometry, rotor: THREE.BufferGeometry, tail: THREE.BufferGeometry}}
 */
export function buildHeliGeometry() {
  const b = new Builder(), r = new Builder(), tl = new Builder();
  const RED = '#d8323a', WHITE = '#f4f6fa', GLASS = '#9ec1e6', DARK = '#4a4658';
  b.box(-1.1, 1.2, -1.6, 1.1, 3.0, 1.9, RED, RED);                 // cabin
  b.box(-1.12, 2.0, -1.62, 1.12, 2.28, 1.92, WHITE);               // white band
  b.box(-0.95, 1.5, 1.9, 0.95, 2.8, 2.8, GLASS);                   // nose glass
  b.box(-0.9, 1.25, 1.9, 0.9, 1.5, 2.6, RED);                      // chin
  b.box(-0.3, 2.1, -6.2, 0.3, 2.6, -1.6, RED);                     // tail boom
  b.box(-0.08, 2.3, -6.5, 0.08, 4.0, -5.6, WHITE);                 // fin
  b.box(-1.2, 2.5, -6.1, 1.2, 2.6, -5.7, RED);                     // stabiliser
  b.box(-0.14, 3.0, -0.14, 0.14, 3.45, 0.14, DARK);                // mast
  for (const x of [-1.05, 1.05]) {
    b.box(x - 0.07, 0, -1.9, x + 0.07, 0.12, 2.3, DARK);           // skid
    for (const z of [-1.0, 1.2]) b.box(x - 0.05, 0.12, z - 0.05, x + 0.05, 1.25, z + 0.05, DARK);   // struts
  }
  r.box(-5.6, -0.04, -0.17, 5.6, 0.04, 0.17, DARK);                // blades
  r.box(-0.17, -0.04, -5.6, 0.17, 0.04, 5.6, DARK);
  tl.box(-0.04, -0.85, -0.1, 0.04, 0.85, 0.1, DARK);
  tl.box(-0.04, -0.1, -0.85, 0.04, 0.1, 0.85, DARK);
  return { body: b.build(true), rotor: r.build(true), tail: tl.build(true) };
}
export const HELI_ROTOR_Y = 3.5;
export const HELI_TAIL_POS = [0.2, 3.1, -6.0];

const MODELS = {
  home(b, w) {
    b.box(-9, 0, 1, 9, 0.15, 7, P.asphalt);
    for (const x of [-6.5, -3, 3.5, 7]) b.flat(x - 0.06, 3.9, x + 0.06, 6.9, 0.17, P.line);
    const x0 = -5, x1 = 5, z0 = -6.5, z1 = -0.5;
    b.box(x0, 0, z0, x1, 3.4, z1, P.cream);
    b.box(x0 - 0.1, 0, z0 - 0.1, x1 + 0.1, 0.5, z1 + 0.1, P.stone);
    b.gable(x0, x1, z0, z1, 3.4, 1.9, P.roof, { ou: 0.7, ov: 0.9, endCol: P.cream });
    b.quad([-0.8, 0, z1 + 0.04], [0.8, 0, z1 + 0.04], [0.8, 2.3, z1 + 0.04], [-0.8, 2.3, z1 + 0.04], P.door);
    b.box(-2.2, 2.6, z1, 2.2, 2.8, z1 + 1.8, P.woodDark);
    b.box(-2.15, 0, z1 + 1.5, -1.95, 2.6, z1 + 1.7, P.woodDark);
    b.box(1.95, 0, z1 + 1.5, 2.15, 2.6, z1 + 1.7, P.woodDark);
    b.box(-1.8, 3.0, z1 + 0.02, 1.8, 3.1, z1 + 0.12, P.blue);
    w.winZ(-3.5, 1.7, z1 + 0.05, 1.6, 1.2); w.winZ(3.5, 1.7, z1 + 0.05, 1.6, 1.2);
    w.winX(x1 + 0.05, 1.7, -3.5, 1.4, 1.2); w.winX(x0 - 0.05, 1.7, -3.5, 1.4, 1.2, -1);
    w.winZ(0, 1.7, z0 - 0.05, 1.6, 1.2, -1);
    b.flagPole(-8, 6.3, 5.5, P.red); b.flagPole(8, 6.3, 5.5, P.blue); b.flagPole(-8, 1.6, 5.5, P.yellow);
    b.car(-6.5, 5.3, P.red); b.car(-3, 5.3, P.teal); b.car(3.5, 5.3, P.yellow); b.car(7, 2.6, P.pink, false);
    return { height: 7 };
  },

  // valley parking (procedural map, beside the road): asphalt with painted bays, a pay booth, a sign, parked cars
  parking(b, w) {
    b.box(-12, 0, -8, 12, 0.15, 8, P.asphalt);
    b.box(-12.2, 0, -8.2, 12.2, 0.3, -7.8, P.snowShade);           // snow bank along the back
    for (let k = 0; k <= 8; k++) {
      const x = -11 + k * 2.75;
      b.flat(x - 0.06, -7.6, x + 0.06, -3.2, 0.17, P.line);       // back row of bays
      b.flat(x - 0.06, 3.2, x + 0.06, 7.6, 0.17, P.line);         // front row
    }
    b.flat(-11, -0.08, 11, 0.08, 0.17, P.yellow);                   // aisle centre line
    // parked cars (front row facing the aisle)
    const cars = [[-9.6, -5.4, P.red], [-6.9, -5.4, P.blue], [-1.4, -5.4, P.white], [4.1, -5.4, P.teal], [9.6, -5.4, P.yellow],
      [-8.2, 5.4, P.pink], [-2.8, 5.4, P.mint], [1.4, 5.4, P.orange], [6.9, 5.4, P.stoneDark]];
    for (const [x, z, c] of cars) b.car(x, z, c, false);
    // pay booth + barrier at the entrance (front left)
    b.box(-11.8, 0.15, 7.9, -9.8, 2.5, 9.6, P.cream);
    b.box(-12, 2.5, 7.7, -9.6, 2.75, 9.8, P.roofBlue, P.snow);
    w.winX(-9.75, 1.6, 8.75, 1.2, 0.9);
    b.box(-9.5, 0.15, 8.4, -9.2, 1.1, 8.7, P.red);
    b.box(-9.2, 0.95, 8.48, -5.4, 1.1, 8.62, P.white);
    // "P" sign on a pole
    b.box(10.9, 0.15, 8.6, 11.1, 4.2, 8.8, P.stoneLight);
    b.box(10.2, 3.2, 8.82, 11.8, 4.8, 8.92, P.blue);
    b.box(10.75, 3.45, 8.93, 10.95, 4.55, 8.98, P.white);
    b.box(10.95, 4.1, 8.93, 11.35, 4.55, 8.98, P.white);
    b.box(11.15, 3.8, 8.93, 11.35, 4.3, 8.98, P.white);
    // lamp posts (bulbs glow at night)
    for (const x of [-4, 4]) { b.box(x - 0.08, 0.15, -0.08, x + 0.08, 5, 0.08, P.stoneDark); w.winZ(x, 4.9, 0.1, 0.6, 0.25); }
    return { height: 5 };
  },

  cafe(b, w) {
    const x0 = -3.5, x1 = 3.5, z0 = -3.8, z1 = 0.6;
    b.box(x0 - 0.1, 0, z0 - 0.1, x1 + 0.1, 0.4, z1 + 0.1, P.stone);
    b.box(x0, 0.4, z0, x1, 2.6, z1, P.wood);
    b.gable(x0, x1, z0, z1, 2.6, 1.5, P.roof, { ou: 0.6, ov: 0.7, endCol: P.woodDark });
    b.box(-2.6, 2.4, -3.0, -1.9, 4.7, -2.3, P.stoneDark, P.snow);
    b.quad([-1.8, 0.2, z1 + 0.04], [-0.6, 0.2, z1 + 0.04], [-0.6, 2.2, z1 + 0.04], [-1.8, 2.2, z1 + 0.04], P.door);
    w.winZ(1.5, 1.5, z1 + 0.05, 1.5, 1.1); w.winX(x1 + 0.05, 1.5, -1.5, 1.4, 1.1);
    w.winX(x0 - 0.05, 1.5, -1.5, 1.4, 1.1, -1);
    b.box(-4, 0, z1, 4, 0.25, 4, P.deck);
    b.parasol(2.4, 2.6, 0.25, P.red); b.table(2.4, 2.6, 0.25);
    b.boxC(1.3, 0.25, 2.6, 0.4, 0.4, 0.4, P.woodDark); b.boxC(3.5, 0.25, 2.6, 0.4, 0.4, 0.4, P.woodDark);
    b.box(-3.6, 0.25, 3.4, -2.2, 1.0, 3.8, P.woodLight);
    return { height: 4.7, chimney: [-2.25, 4.7, -2.65] };
  },

  restaurant(b, w) {
    const x0 = -6.5, x1 = 6.5, z0 = -5.8, z1 = 1.8;
    b.box(x0 - 0.1, 0, z0 - 0.1, x1 + 0.1, 0.5, z1 + 0.1, P.stone);
    b.box(x0, 0.5, z0, x1, 4.2, z1, P.wood);
    b.box(x0 - 0.05, 2.4, z0 - 0.05, x1 + 0.05, 2.55, z1 + 0.05, P.woodDark);
    b.swap = true; b.gable(z0, z1, x0, x1, 4.2, 3.9, P.roof, { ou: 0.9, ov: 1.1, endCol: P.woodLight }); b.swap = false;
    b.box(4, 5.5, -3.6, 5, 9, -2.6, P.stoneDark, P.snow);
    b.quad([-1.1, 0.3, z1 + 0.04], [1.1, 0.3, z1 + 0.04], [1.1, 2.4, z1 + 0.04], [-1.1, 2.4, z1 + 0.04], P.door);
    for (const x of [-5, -3, 3, 5]) w.winZ(x, 1.6, z1 + 0.05, 1.3, 1.4);
    w.winZ(0, 5.4, z1 + 0.05, 1.5, 1.4);
    w.winX(x1 + 0.05, 1.6, -1, 1.5, 1.4); w.winX(x1 + 0.05, 1.6, -4, 1.5, 1.4);
    w.winX(x0 - 0.05, 1.6, -1, 1.5, 1.4, -1); w.winX(x0 - 0.05, 1.6, -4, 1.5, 1.4, -1);
    b.box(-2.4, 4.3, z1, 2.4, 4.5, z1 + 1.3, P.woodDark);
    b.box(-2.4, 4.5, z1 + 1.2, 2.4, 5.2, z1 + 1.3, P.woodLight);
    b.box(-7, 0, z1, 7, 0.3, 5.6, P.deck);
    b.box(-7, 0.3, 5.5, 7, 0.9, 5.6, P.woodDark);
    for (const [x, z, c] of [[-4.5, 3.8, P.red], [-1.5, 3.8, P.teal], [3.5, 3.8, P.yellow], [-4.5, 3.8, null]]) {
      if (!c) continue;
      b.table(x, z, 0.3); b.parasol(x, z, 0.3, c, 1.4);
    }
    b.table(6.0, 3.8, 0.3); b.table(0.5, 3.8, 0.3);
    return { height: 9, chimney: [4.5, 9, -3.1] };
  },

  summitRestaurant(b, w) {
    const x0 = -8.5, x1 = 8.5, z0 = -6.5, z1 = 3;
    b.box(-9, 0, -7, 9, 1.4, 3.3, P.stone, P.stoneLight);
    b.box(x0, 1.4, z0, x1, 4.6, z1, P.woodLight);
    b.box(-9, 0, 3.3, 9, 0.5, 7, P.stoneLight);
    b.box(-9, 0.5, 6.8, 9, 1.2, 7, P.stone, P.snow);
    b.gable(x0, x1, z0, z1, 4.6, 2.2, P.roofGrey, { ou: 0.9, ov: 1.8, endCol: P.woodLight });
    for (let i = -3; i <= 3; i++) b.box(i * 2.2 - 0.1, 1.5, z1, i * 2.2 + 0.1, 4.4, z1 + 0.12, P.woodDark);
    b.box(-8, 1.4, z1, 8, 1.6, z1 + 0.12, P.woodDark); b.box(-8, 4.3, z1, 8, 4.5, z1 + 0.12, P.woodDark);
    w.winZ(0, 3.0, z1 + 0.14, 15.4, 2.5);
    w.winX(x1 + 0.05, 3.0, -2, 2.4, 1.6); w.winX(x1 + 0.05, 3.0, -5, 1.6, 1.6);
    w.winX(x0 - 0.05, 3.0, -2, 2.4, 1.6, -1);
    b.quad([-1, 0.4, 3.32], [1, 0.4, 3.32], [1, 1.5, 3.32], [-1, 1.5, 3.32], P.door);
    b.box(5.5, 5.5, -5.4, 6.4, 8, -4.5, P.stoneDark, P.snow);
    b.table(-5, 5, 0.5); b.table(0, 5, 0.5); b.table(5, 5, 0.5);
    b.parasol(-5, 5, 0.5, P.red, 1.5); b.parasol(5, 5, 0.5, P.blue, 1.5);
    b.flagPole(-8.2, -5.5, 4, P.red, 4.6);
    return { height: 9, chimney: [5.95, 8, -4.95] };
  },

  rental(b, w) {
    const x0 = -4.5, x1 = 4.5, z0 = -3.5, z1 = 1;
    b.box(x0 - 0.1, 0, z0 - 0.1, x1 + 0.1, 0.4, z1 + 0.1, P.stone);
    b.box(x0, 0.4, z0, x1, 3.0, z1, '#8fb3d9');
    b.gable(x0, x1, z0, z1, 3.0, 1.5, P.roof, { ou: 0.6, ov: 0.8, endCol: '#8fb3d9' });
    b.quad([2.1, 0.4, z1 + 0.04], [3.5, 0.4, z1 + 0.04], [3.5, 2.5, z1 + 0.04], [2.1, 2.5, z1 + 0.04], P.door);
    b.box(-3.6, 2.5, z1, 1.2, 2.65, z1 + 1.3, P.red); b.box(1.2, 2.5, z1, 3.9, 2.65, z1 + 1.3, P.white);
    b.box(-3.6, 0.4, z1, 1.2, 1.1, z1 + 0.35, P.woodLight);
    w.winZ(-1.2, 1.8, z1 + 0.05, 3.6, 1.3); w.winX(x1 + 0.05, 1.7, -1.2, 1.5, 1.2);
    w.winX(x0 - 0.05, 1.7, -1.2, 1.5, 1.2, -1);
    b.box(-4.4, 0, 2.8, -4.25, 1.9, 2.95, P.woodDark); b.box(-1.4, 0, 2.8, -1.25, 1.9, 2.95, P.woodDark);
    b.box(-4.4, 1.6, 2.75, -1.25, 1.75, 3.0, P.woodDark);
    const cols = [P.red, P.blue, P.yellow, P.green, P.orange, P.teal];
    for (let i = 0; i < 6; i++) b.box(-4.15 + i * 0.5, 0.05, 2.9, -4.0 + i * 0.5, 2.1, 3.1, cols[i]);
    b.box(-4.6, 2.9, 2.2, -4.1, 3.4, 2.3, P.red);
    return { height: 4.5 };
  },

  school(b, w) {
    const x0 = -4, x1 = 4, z0 = -4.5, z1 = -0.5;
    b.box(x0 - 0.1, 0, z0 - 0.1, x1 + 0.1, 0.4, z1 + 0.1, P.stone);
    b.box(x0, 0.4, z0, x1, 2.8, z1, P.yellow);
    b.gable(x0, x1, z0, z1, 2.8, 1.7, P.roofBlue, { ou: 0.6, ov: 0.8, endCol: P.yellow });
    b.quad([-0.7, 0.4, z1 + 0.04], [0.7, 0.4, z1 + 0.04], [0.7, 2.4, z1 + 0.04], [-0.7, 2.4, z1 + 0.04], P.door);
    b.box(-0.9, 2.5, z1, 0.9, 2.6, z1 + 0.9, P.woodDark);
    w.winZ(-2.5, 1.6, z1 + 0.05, 1.4, 1.1); w.winZ(2.5, 1.6, z1 + 0.05, 1.4, 1.1);
    w.winX(x1 + 0.05, 1.6, -2.5, 1.4, 1.1); w.winX(x0 - 0.05, 1.6, -2.5, 1.4, 1.1, -1);
    const fz = 4.7;
    for (const x of [-5.5, -1.1, 1.1, 5.5]) b.box(x - 0.1, 0, fz - 0.1, x + 0.1, 1.2, fz + 0.1, P.woodLight);
    b.box(-5.5, 0.8, fz - 0.05, -1.1, 0.95, fz + 0.05, P.woodLight); b.box(1.1, 0.8, fz - 0.05, 5.5, 0.95, fz + 0.05, P.woodLight);
    b.box(-5.6, 0.8, 0.5, -5.4, 0.95, fz, P.woodLight); b.box(5.4, 0.8, 0.5, 5.6, 0.95, fz, P.woodLight);
    b.box(-5.6, 0, 0.4, -5.4, 1.2, 0.6, P.woodLight); b.box(5.4, 0, 0.4, 5.6, 1.2, 0.6, P.woodLight);
    const cc = [P.orange, P.red, P.blue, P.green, P.yellow, P.pink];
    for (let i = 0; i < 6; i++) b.cone(-3.6 + i * 1.4, 0, 3.0 + (i % 2) * 0.6, 0.35, 0.7, cc[i], 4, P.white);
    for (const [x, c] of [[-3, P.red], [0, P.blue], [3, P.green]]) b.flagPole(x, 1.6, 2.2, c);
    return { height: 4.5 };
  },

  patrolPost(b, w) {
    const x0 = -3.2, x1 = 3.2, z0 = -3.5, z1 = 0.5;
    b.box(x0 - 0.1, 0, z0 - 0.1, x1 + 0.1, 0.4, z1 + 0.1, P.stone);
    b.box(x0, 0.4, z0, x1, 2.8, z1, P.red);
    b.gable(x0, x1, z0, z1, 2.8, 1.5, P.roofGrey, { ou: 0.6, ov: 0.8, endCol: P.red });
    // white cross on the front
    b.box(-0.25, 1.1, z1, 0.25, 2.5, z1 + 0.06, P.white); b.box(-0.7, 1.55, z1, 0.7, 2.05, z1 + 0.06, P.white);
    b.quad([1.4, 0.4, z1 + 0.04], [2.5, 0.4, z1 + 0.04], [2.5, 2.3, z1 + 0.04], [1.4, 2.3, z1 + 0.04], P.door);
    w.winZ(-2.1, 1.7, z1 + 0.05, 1.1, 1.0); w.winX(x1 + 0.05, 1.7, -1.5, 1.4, 1.0); w.winX(x0 - 0.05, 1.7, -1.5, 1.4, 1.0, -1);
    // rescue sleds (akja) leaning on the wall + flag
    for (const x of [-2.6, -1.6]) b.box(x, 0.4, z1 + 0.1, x + 0.7, 1.9, z1 + 0.35, P.orange);
    b.flagPole(3.4, 2.2, 5, P.red);
    b.box(3.4, 4.5, 2.15, 4.4, 5.0, 2.25, P.white);
    return { height: 5 };
  },

  patrolCenter(b, w) {
    const x0 = -6.5, x1 = 6.5, z0 = -5.5, z1 = 1.5;
    b.box(x0 - 0.1, 0, z0 - 0.1, x1 + 0.1, 0.4, z1 + 0.1, P.stone);
    b.box(x0, 0.4, z0, x1, 3.4, z1, P.white);
    b.box(x0 - 0.05, 3.4, z0 - 0.05, x1 + 0.05, 3.7, z1 + 0.05, P.red);
    b.gable(x0, x1, z0, z1, 3.7, 1.8, P.roof, { ou: 0.7, ov: 0.9, endCol: P.white });
    // red cross panel above the door
    b.box(-0.35, 2.3, z1, 0.35, 3.3, z1 + 0.08, P.red); b.box(-0.9, 2.45, z1, 0.9, 3.15, z1 + 0.08, P.red);
    b.quad([-1.0, 0.4, z1 + 0.04], [1.0, 0.4, z1 + 0.04], [1.0, 2.2, z1 + 0.04], [-1.0, 2.2, z1 + 0.04], P.door);
    b.box(-1.6, 2.2, z1, 1.6, 2.35, z1 + 1.6, P.stoneDark);
    w.winZ(-4, 1.8, z1 + 0.05, 2.2, 1.2); w.winZ(4, 1.8, z1 + 0.05, 2.2, 1.2);
    w.winX(x1 + 0.05, 1.8, -2, 2.4, 1.2); w.winX(x0 - 0.05, 1.8, -2, 2.4, 1.2, -1);
    // helipad-like H pad + snowmobile
    b.box(3, 0, 2.6, 6.6, 0.12, 5.6, P.asphalt);
    b.box(3.9, 0.12, 3.2, 4.3, 0.15, 5.0, P.white); b.box(5.3, 0.12, 3.2, 5.7, 0.15, 5.0, P.white); b.box(4.3, 0.12, 3.9, 5.3, 0.15, 4.3, P.white);
    b.box(-5.6, 0, 3.2, -3.6, 0.7, 4.2, P.red); b.box(-5.3, 0.7, 3.4, -4.6, 1.2, 4.0, P.dark);
    b.flagPole(-6.2, -0.4, 6, P.red);
    return { height: 6.5 };
  },

  chalet(b, w) {
    const x0 = -4, x1 = 4, z0 = -4, z1 = 2.5;
    b.box(x0 - 0.1, 0, z0 - 0.1, x1 + 0.1, 0.5, z1 + 0.1, P.stone);
    b.box(x0, 0.5, z0, x1, 2.7, z1, P.wood);
    b.box(x0 - 0.1, 2.7, z0 - 0.1, x1 + 0.1, 4.6, z1 + 0.1, P.woodLight);
    b.swap = true; b.gable(z0, z1, x0, x1, 4.6, 3.6, P.roof, { ou: 1.1, ov: 1.1, endCol: P.woodLight }); b.swap = false;
    b.box(2.2, 5.2, -2.6, 3.0, 8.7, -1.8, P.stoneDark, P.snow);
    b.quad([-0.7, 0.5, z1 + 0.04], [0.7, 0.5, z1 + 0.04], [0.7, 2.5, z1 + 0.04], [-0.7, 2.5, z1 + 0.04], P.door);
    w.winZ(-2.6, 1.7, z1 + 0.05, 1.2, 1.2); w.winZ(2.6, 1.7, z1 + 0.05, 1.2, 1.2);
    w.winZ(0, 3.8, z1 + 0.15, 1.3, 1.3); w.winZ(-2.5, 3.8, z1 + 0.15, 1.1, 1.1); w.winZ(2.5, 3.8, z1 + 0.15, 1.1, 1.1);
    w.winX(x1 + 0.05, 1.7, -1, 1.2, 1.2); w.winX(x1 + 0.12, 3.8, -1, 1.2, 1.1);
    w.winX(x0 - 0.05, 1.7, -1, 1.2, 1.2, -1); w.winX(x0 - 0.12, 3.8, -1, 1.2, 1.1, -1);
    b.box(-3.3, 2.9, z1, 3.3, 3.1, z1 + 1.3, P.woodDark);
    b.box(-3.3, 3.1, z1 + 1.2, 3.3, 3.2, z1 + 1.3, P.woodDark);
    b.box(-3.3, 3.1, z1, -3.2, 3.9, z1 + 1.3, P.woodDark); b.box(3.2, 3.1, z1, 3.3, 3.9, z1 + 1.3, P.woodDark);
    b.box(-1.5, 0, z1, 1.5, 0.2, z1 + 1.1, P.stoneLight);
    return { height: 8.7, chimney: [2.6, 8.7, -2.2] };
  },

  hotel(b, w) {
    const x0 = -8.5, x1 = 8.5, z0 = -7.5, z1 = 3.5, H = 12;
    b.box(-10, 0, z1, 10, 0.12, 8, P.stoneLight);
    b.box(x0 - 0.1, 0, z0 - 0.1, x1 + 0.1, 0.6, z1 + 0.1, P.stone);
    b.box(x0, 0.6, z0, x1, H, z1, P.cream);
    for (const y of [3, 6, 9]) {
      b.box(x0 - 0.05, y - 0.15, z0 - 0.05, x1 + 0.05, y, z1 + 0.05, P.woodLight);
      if (y >= 3) { b.box(x0, y, z1, x1, y + 0.2, z1 + 1.0, P.deck); b.box(x0, y + 0.2, z1 + 0.9, x1, y + 0.95, z1 + 1.0, P.woodDark); }
    }
    b.gable(x0, x1, z0, z1, H, 3.2, P.roofGrey, { ou: 0.7, ov: 1.0, endCol: P.cream });
    b.box(-5.5, 13, -3.4, -4.6, 16.2, -2.5, P.stoneDark, P.snow);
    b.quad([-1.3, 0.12, z1 + 0.04], [1.3, 0.12, z1 + 0.04], [1.3, 2.5, z1 + 0.04], [-1.3, 2.5, z1 + 0.04], P.door);
    b.box(-2.4, 2.55, z1, 2.4, 2.75, z1 + 2.2, P.woodDark);
    b.box(-2.35, 0, z1 + 1.9, -2.15, 2.55, z1 + 2.1, P.woodDark); b.box(2.15, 0, z1 + 1.9, 2.35, 2.55, z1 + 2.1, P.woodDark);
    for (const x of [-7, -4.4, 4.4, 7]) w.winZ(x, 1.7, z1 + 0.05, 1.4, 1.5);
    for (let k = 1; k < 4; k++) for (const x of [-7, -4.2, -1.4, 1.4, 4.2, 7]) w.winZ(x, 1.7 + 3 * k, z1 + 0.05, 1.3, 1.5);
    for (let k = 0; k < 4; k++) for (const z of [-5, -1.5]) { w.winX(x1 + 0.05, 1.7 + 3 * k, z, 1.3, 1.5); w.winX(x0 - 0.05, 1.7 + 3 * k, z, 1.3, 1.5, -1); }
    b.flagPole(-8.5, 7, 5, P.red); b.flagPole(8.5, 7, 5, P.blue);
    return { height: 16.2, chimney: [-5.05, 16.2, -2.95] };
  },

  palace(b, w) {
    b.box(-13, 0, 2, 13, 0.12, 10, P.stoneLight);
    b.flat(-1.4, 2, 1.4, 10, 0.14, P.carpet);
    // central block
    const cx0 = -7, cx1 = 7, cz0 = -9, cz1 = 2, CH = 13;
    b.box(cx0 - 0.1, 0, cz0, cx1 + 0.1, 0.7, cz1 + 0.1, P.stone);
    b.box(cx0, 0.7, cz0, cx1, CH, cz1, P.cream);
    for (const y of [3.25, 6.5]) {
      b.box(cx0, y, cz1, cx1, y + 0.2, cz1 + 1.2, P.deck); b.box(cx0, y + 0.2, cz1 + 1.1, cx1, y + 0.95, cz1 + 1.2, P.woodDark);
    }
    b.gable(cx0, cx1, cz0, cz1, CH, 4, P.roofBlue, { ou: 0.6, ov: 0.9, endCol: P.cream });
    // wings (ridge along z)
    for (const s of [-1, 1]) {
      const a = s < 0 ? -13 : 7, c = a + 6, wz0 = -8, wz1 = 1, WH = 10;
      b.box(a, 0, wz0, c, 0.6, wz1, P.stone);
      b.box(a, 0.6, wz0, c, WH, wz1, P.creamDark);
      b.swap = true; b.gable(wz0, wz1, a, c, WH, 3, P.roofBlue, { ou: 0.6, ov: 0.7, endCol: P.creamDark }); b.swap = false;
    }
    // towers
    for (const [tx, tz, th, rh] of [[-7, 2.2, 17, 5.5], [7, 2.2, 17, 5.5], [-11.2, -0.6, 13.5, 4.5], [11.2, -0.6, 13.5, 4.5]]) {
      b.box(tx - 1.8, 0, tz - 1.8, tx + 1.8, th, tz + 1.8, P.cream);
      b.box(tx - 1.9, th - 0.4, tz - 1.9, tx + 1.9, th, tz + 1.9, P.woodLight);
      b.pyramid(tx, tz, 2.3, 2.3, th, rh, P.roofBlue);
    }
    b.quad([-1.5, 0.12, cz1 + 0.04], [1.5, 0.12, cz1 + 0.04], [1.5, 3.0, cz1 + 0.04], [-1.5, 3.0, cz1 + 0.04], P.door);
    b.box(-2.6, 3.05, cz1, 2.6, 3.25, cz1 + 2.4, P.woodDark);
    b.box(-2.55, 0, cz1 + 2.1, -2.35, 3.05, cz1 + 2.3, P.woodDark); b.box(2.35, 0, cz1 + 2.1, 2.55, 3.05, cz1 + 2.3, P.woodDark);
    // fountain
    b.cyl(0, 0.12, 7.2, 1.9, 0.5, P.stone, 8, P.stone);
    b.cyl(0, 0.62, 7.2, 1.5, 0.04, P.water, 8, P.water);
    b.flagPole(-6, 9, 5.5, P.red); b.flagPole(6, 9, 5.5, P.blue);
    // windows
    for (let k = 0; k < 4; k++) for (const x of [-4.2, -2.2, 2.2, 4.2]) w.winZ(x, 1.8 + 3.25 * k, cz1 + 0.05, 1.2, 1.5);
    for (let k = 1; k < 4; k++) w.winZ(0, 1.8 + 3.25 * k, cz1 + 0.05, 1.2, 1.5);
    for (const s of [-1, 1]) {
      for (let k = 0; k < 3; k++) w.winZ(s * 8.2, 1.8 + 3.2 * k, 1.05, 1.2, 1.5);
      for (const k of [0, 1, 2]) w.winZ(s * 7, 2.2 + 4.5 * k, 4.05, 1.2, 1.6);
      for (const k of [0, 1, 2]) w.winZ(s * 11.2, 2.2 + 4 * k, 1.25, 1.2, 1.6);
      for (let k = 0; k < 3; k++) for (const z of [-6, -4]) w.winX(s * 13.05, 1.8 + 3.2 * k, z, 1.2, 1.5, s);
    }
    return { height: 22.5 };
  },
};

// ---------------------------------------------------------------------------------------------- decorations
const DECOS = {
  fir(b) {
    b.cyl(0, 0, 0, 0.3, 1.3, P.trunk, 5);
    const lo = new THREE.Color(P.firDark), tip = new THREE.Color(P.firTip);
    const tiers = [[2.3, 3.4, 0.9], [1.75, 3.0, 2.8], [1.15, 2.6, 4.6]];
    for (let i = 0; i < tiers.length; i++) {
      const [r, h, y0] = tiers[i];
      const tc = tip.clone().lerp(new THREE.Color(P.snow), i === 2 ? 0.55 : 0.25);
      b.cone(0, y0, 0, r, h, [lo.r, lo.g, lo.b], 6, [tc.r, tc.g, tc.b]);
    }
    return { height: 7.2, radius: 2.3 };
  },
  bench(b) {
    b.box(-1.0, 0.45, -0.3, 1.0, 0.55, 0.3, P.woodLight);
    b.box(-1.0, 0.55, -0.34, 1.0, 1.1, -0.26, P.wood);
    b.box(-0.9, 0, -0.25, -0.75, 0.45, 0.25, P.stoneDark); b.box(0.75, 0, -0.25, 0.9, 0.45, 0.25, P.stoneDark);
    b.box(-1.0, 0.55, -0.3, 1.0, 0.6, 0.3, P.snow);
    return { height: 1.1, radius: 1.1 };
  },
  lamp(b, bulb) {
    b.box(-0.1, 0, -0.1, 0.1, 3.9, 0.1, P.dark);
    b.box(-0.3, 0.0, -0.3, 0.3, 0.3, 0.3, P.stoneDark);
    b.box(-0.38, 4.25, -0.38, 0.38, 4.45, 0.38, P.dark, P.snow);
    b.box(-0.06, 3.9, -0.06, 0.06, 4.25, 0.06, P.dark);
    bulb.box(-0.3, 3.85, -0.3, 0.3, 4.25, 0.3, P.white, P.white);
    return { height: 4.5, radius: 0.5 };
  },
  igloo(b) {
    const R = 2.3, seg = 8, rings = 4;
    for (let j = 0; j < rings; j++) {
      const p0 = (j / rings) * Math.PI / 2, p1 = ((j + 1) / rings) * Math.PI / 2;
      const col = j % 2 ? P.snow : P.snowShade;
      for (let i = 0; i < seg; i++) {
        const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
        const P0 = [Math.cos(a0) * Math.cos(p0) * R, Math.sin(p0) * R, Math.sin(a0) * Math.cos(p0) * R];
        const P1 = [Math.cos(a1) * Math.cos(p0) * R, Math.sin(p0) * R, Math.sin(a1) * Math.cos(p0) * R];
        const Q0 = [Math.cos(a0) * Math.cos(p1) * R, Math.sin(p1) * R, Math.sin(a0) * Math.cos(p1) * R];
        const Q1 = [Math.cos(a1) * Math.cos(p1) * R, Math.sin(p1) * R, Math.sin(a1) * Math.cos(p1) * R];
        if (j === rings - 1) b.tri(P1, P0, Q0, col); else b.quad(P1, P0, Q0, Q1, col);
      }
    }
    b.box(-0.6, 0, 1.6, 0.6, 1.2, 3.1, P.snow, P.snowShade);
    b.quad([-0.4, 0, 3.12], [0.4, 0, 3.12], [0.4, 0.9, 3.12], [-0.4, 0.9, 3.12], P.dark);
    return { height: 2.3, radius: 3.0 };
  },
  flags(b) {
    b.box(-3.1, 0, -0.07, -2.9, 3.4, 0.07, P.woodDark); b.box(2.9, 0, -0.07, 3.1, 3.4, 0.07, P.woodDark);
    const cols = [P.red, P.yellow, P.blue, P.green, P.pink, P.orange];
    for (let i = 0; i < 6; i++) {
      const x = -2.5 + i, sag = 0.45 * Math.sin(((i + 0.5) / 6) * Math.PI);
      const y = 3.3 - sag;
      b.tri([x - 0.3, y, 0], [x + 0.3, y, 0], [x, y - 0.65, 0], cols[i]);
    }
    return { height: 3.4, radius: 3.2 };
  },
};

/** snowman needs spheres: rebuilt with a dedicated low-poly generator */
function lowSphere(b, cx, cy, cz, r, col, seg = 5, rings = 3) {
  for (let j = 0; j < rings; j++) {
    const p0 = -Math.PI / 2 + (j / rings) * Math.PI, p1 = -Math.PI / 2 + ((j + 1) / rings) * Math.PI;
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
      const pt = (a, p) => [cx + Math.cos(a) * Math.cos(p) * r, cy + Math.sin(p) * r, cz + Math.sin(a) * Math.cos(p) * r];
      const A = pt(a0, p0), B = pt(a1, p0), C = pt(a1, p1), D = pt(a0, p1);
      if (j === 0) b.tri(B, A, D, col);
      else if (j === rings - 1) b.tri(B, D, C, col);
      else b.quad(B, A, D, C, col);
    }
  }
}
DECOS.snowman = (b) => {
  lowSphere(b, 0, 0.55, 0, 0.7, P.snow); lowSphere(b, 0, 1.4, 0, 0.5, P.snow); lowSphere(b, 0, 2.0, 0, 0.35, P.snow);
  b.box(-0.37, 1.72, -0.37, 0.37, 1.8, 0.37, P.red);
  b.box(-0.22, 2.3, -0.22, 0.22, 2.62, 0.22, P.dark);
  b.cone(0, 2.0, 0.34, 0.07, 0.35, P.orange, 3);
  b.box(-1.0, 1.35, -0.04, -0.45, 1.4, 0.04, P.woodDark); b.box(0.45, 1.35, -0.04, 1.0, 1.4, 0.04, P.woodDark);
  return { height: 2.7, radius: 1.0 };
};

// ---------------------------------------------------------------------------------------------- cache & materials
const _models = new Map();
const _decos = new Map();
let _bodyMat = null, _windowMat = null, _bulbMat = null;

/** @returns {{body: THREE.BufferGeometry, windows: THREE.BufferGeometry, height: number, chimney: number[]|null, tris: number}} */
export function getBuildingModel(type) {
  let m = _models.get(type);
  if (m) return m;
  const fn = MODELS[type];
  if (!fn) throw new Error(`[meshes] no model for building "${type}"`);
  const b = new Builder(), w = new Builder();
  const meta = fn(b, w);
  m = { body: b.build(true), windows: w.build(false), height: meta.height, chimney: meta.chimney || null, tris: b.triCount + w.triCount };
  _models.set(type, m);
  return m;
}

/** @returns {{body: THREE.BufferGeometry, bulb: THREE.BufferGeometry|null, height: number, radius: number, tris: number}} */
export function getDecorationModel(type) {
  let m = _decos.get(type);
  if (m) return m;
  const fn = DECOS[type];
  if (!fn) throw new Error(`[meshes] no model for decoration "${type}"`);
  const b = new Builder(), bulb = new Builder();
  const meta = fn(b, bulb);
  m = { body: b.build(true), bulb: bulb.pos.length ? bulb.build(false) : null, height: meta.height, radius: meta.radius, tris: b.triCount + bulb.triCount };
  _decos.set(type, m);
  return m;
}

/** shared vertex-colored material for every building / decoration body */
export function bodyMaterial() {
  if (!_bodyMat) _bodyMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide });
  return _bodyMat;
}

/** shared window material; emissive follows the night (see updateGlow) */
export function windowMaterial() {
  if (!_windowMat) {
    _windowMat = new THREE.MeshLambertMaterial({ color: '#bcd6ee', emissive: '#ffb255', emissiveIntensity: 0, flatShading: true, side: THREE.DoubleSide });
  }
  return _windowMat;
}

/** shared lamp bulb material */
export function bulbMaterial() {
  if (!_bulbMat) _bulbMat = new THREE.MeshLambertMaterial({ color: '#fff0c4', emissive: '#ffc766', emissiveIntensity: 0, flatShading: true });
  return _bulbMat;
}

const _dayWin = new THREE.Color('#bcd6ee'), _nightWin = new THREE.Color('#44506e');
const _dayBulb = new THREE.Color('#fff0c4'), _nightBulb = new THREE.Color('#fff6dc');
let _glow = 0, _glowStamp = -1;
const sm = (a, b, x) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };

/** current night-glow factor 0..1 */
export function glowValue() { return _glow; }

/**
 * Update the shared window/bulb materials from the day/night cycle. Cheap, idempotent per frame
 * (several systems may call it).
 */
export function updateGlow(game, dt = 0.016) {
  const stamp = game.time ?? 0;
  if (stamp === _glowStamp) return _glow;
  _glowStamp = stamp;
  const day = game.clock ? game.clock.daylight() : 1;
  let target = 1 - sm(0.3, 0.9, day);
  if (game.scenery && game.scenery.night > target) target = game.scenery.night;
  _glow += (target - _glow) * Math.min(1, dt * 2.5);
  if (Math.abs(target - _glow) < 0.003) _glow = target;
  const wm = windowMaterial(), bm = bulbMaterial();
  wm.emissiveIntensity = _glow * 1.05;
  wm.color.lerpColors(_dayWin, _nightWin, _glow);
  bm.emissiveIntensity = _glow * 1.4;
  bm.color.lerpColors(_dayBulb, _nightBulb, _glow);
  return _glow;
}

/** free shared geometries/materials (called when the game is disposed) */
export function disposeMeshes() {
  for (const m of _models.values()) { m.body.dispose(); m.windows.dispose(); }
  for (const m of _decos.values()) { m.body.dispose(); m.bulb?.dispose(); }
  _models.clear(); _decos.clear();
  for (const m of [_bodyMat, _windowMat, _bulbMat]) m?.dispose();
  _bodyMat = _windowMat = _bulbMat = null;
  _glow = 0; _glowStamp = -1;
}

/** triangle counts per type (debug / tests) */
export function modelStats() {
  const out = {};
  for (const k of Object.keys(MODELS)) out[k] = getBuildingModel(k).tris;
  for (const k of Object.keys(DECOS)) out[`deco:${k}`] = getDecorationModel(k).tris;
  return out;
}
