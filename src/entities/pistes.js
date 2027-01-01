// Pistes: centerline spline, difficulty analysis, validation/cost, ribbon rendering, poles, start signs.
// Contract: docs/ARCHITECTURE.md "Pistes". Per-frame hook is `tick(dt, simDt)`; `update(id, patch)` edits data.
import * as THREE from 'three';
import { PISTE, BUILDINGS, PATROL, PISTE_EXTRAS, waitMinutes } from '../config/balance.js';
import { t } from '../core/i18n.js';
import { ensureUndo } from '../core/undo.js';
import { PisteBridges } from './pisteBridges.js';
import { PisteGround } from './pisteGround.js';
import { PisteJunctions } from './pisteJunctions.js';
import { NetworkMarkers, pisteConnection } from './networkMarkers.js';
import { naturalDepthAt } from '../sim/snow.js';
import { snowOverlayColor } from '../world/terrain.js';
import { dispM } from '../world/altitude.js';
import { allocId } from '../core/state.js';

const FADE_TIME = 0.6; // F2 juice: new ribbons fade in
const GRADE_VERSION = 2; // state.pisteGrade: 2 = colour from the 50 m wall (older saves: 85th percentile, told once)

export const DIFF_COLORS = ['#5cb85c', '#4a86e8', '#e05a5a', '#2b2b33'];
const CLOSED_GREY = '#9aa1b3';

const STEP = 2;                 // centerline resampling (m)
const WIN = 5;                  // 10 m window = 5 samples
const SURFACE_LIFT = 0.3;       // ribbon height above terrain (m)
const POLE_SPACING = 30;        // border pole every ~30 m
const CLIMB_TOLERANCE = 1.5;    // a 10 m window that climbs less than this (m) is not "uphill" (small bumps are fine)
const SMOOTH_PASSES = 2;        // centerline height smoothing (box filter, radius 2 samples) used for slope analysis
const NCOL = 6;                 // ribbon columns: border, 4 snow, border
const NVERT = NCOL + 1;
const MAX_NAME = 28;
const STATION_R = 10;            // a piste may not come closer than this to a lift station (centre to centre)
const CONNECT_R = 14;           // a piste end this close to a station is an intentional connection (exempt)
const TINT_PERIOD = 2.0;        // seconds between cheap tint checks
const COVER_CELL = 16;          // spatial grid cell (m) of centerline segments, for border masking
const COVER_SELF_TOL = 0.4;     // a border point closer than (its lateral offset - this) to its own centerline is folded over the piste
const COVER_OTHER_TOL = 0.1;    // a border point this far inside another ribbon is hidden

// ------------------------------------------------------------------ pure helpers (Node friendly)

/** centripetal Catmull-Rom through control points; returns flat [x,z,...] sampled roughly every `step` m */
export function sampleSpline(pts, step = 1) {
  const n = pts.length;
  const out = [];
  if (n === 0) return out;
  if (n === 1) { out.push(pts[0].x, pts[0].z); return out; }
  for (let i = 0; i < n - 1; i++) {
    const p1 = pts[i], p2 = pts[i + 1];
    const p0 = i > 0 ? pts[i - 1] : { x: 2 * p1.x - p2.x, z: 2 * p1.z - p2.z };
    const p3 = i < n - 2 ? pts[i + 2] : { x: 2 * p2.x - p1.x, z: 2 * p2.z - p1.z };
    const k1 = Math.max(Math.pow(Math.hypot(p1.x - p0.x, p1.z - p0.z), 0.5), 1e-3);
    const k2 = Math.max(Math.pow(Math.hypot(p2.x - p1.x, p2.z - p1.z), 0.5), 1e-3);
    const k3 = Math.max(Math.pow(Math.hypot(p3.x - p2.x, p3.z - p2.z), 0.5), 1e-3);
    const t0 = 0, t1 = k1, t2 = k1 + k2, t3 = k1 + k2 + k3;
    const chord = Math.hypot(p2.x - p1.x, p2.z - p1.z);
    const m = Math.max(2, Math.ceil(chord / step));
    for (let k = 0; k < m; k++) {
      const tt = t1 + ((t2 - t1) * k) / m;
      const a1x = (p0.x * (t1 - tt) + p1.x * (tt - t0)) / (t1 - t0), a1z = (p0.z * (t1 - tt) + p1.z * (tt - t0)) / (t1 - t0);
      const a2x = (p1.x * (t2 - tt) + p2.x * (tt - t1)) / (t2 - t1), a2z = (p1.z * (t2 - tt) + p2.z * (tt - t1)) / (t2 - t1);
      const a3x = (p2.x * (t3 - tt) + p3.x * (tt - t2)) / (t3 - t2), a3z = (p2.z * (t3 - tt) + p3.z * (tt - t2)) / (t3 - t2);
      const b1x = (a1x * (t2 - tt) + a2x * (tt - t0)) / (t2 - t0), b1z = (a1z * (t2 - tt) + a2z * (tt - t0)) / (t2 - t0);
      const b2x = (a2x * (t3 - tt) + a3x * (tt - t1)) / (t3 - t1), b2z = (a2z * (t3 - tt) + a3z * (tt - t1)) / (t3 - t1);
      out.push((b1x * (t2 - tt) + b2x * (tt - t1)) / (t2 - t1), (b1z * (t2 - tt) + b2z * (tt - t1)) / (t2 - t1));
    }
  }
  out.push(pts[n - 1].x, pts[n - 1].z);
  return out;
}

/** resample a flat xz polyline at constant arc-length spacing (last point = true end) -> flat xz */
export function resampleFlat(flat, step) {
  const m = flat.length / 2;
  const out = [flat[0], flat[1]];
  if (m < 2) return out;
  let dist = 0, target = step;
  for (let k = 0; k < m - 1; k++) {
    const ax = flat[k * 2], az = flat[k * 2 + 1], bx = flat[k * 2 + 2], bz = flat[k * 2 + 3];
    const L = Math.hypot(bx - ax, bz - az);
    if (L < 1e-9) continue;
    while (target <= dist + L) {
      const f = (target - dist) / L;
      out.push(ax + (bx - ax) * f, az + (bz - az) * f);
      target += step;
    }
    dist += L;
  }
  const ex = flat[m * 2 - 2], ez = flat[m * 2 - 1];
  const lastX = out[out.length - 2], lastZ = out[out.length - 1];
  if (Math.hypot(ex - lastX, ez - lastZ) > 0.3 || out.length < 4) out.push(ex, ez);
  else { out[out.length - 2] = ex; out[out.length - 1] = ez; }
  return out;
}

/** control points -> Float32Array xyz polyline sampled every 2 m, y from heightAt */
export function buildCenterline(points, heightAt) {
  const flat = resampleFlat(sampleSpline(points, 1), STEP);
  const n = flat.length / 2;
  const poly = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    poly[i * 3] = flat[i * 2];
    poly[i * 3 + 1] = heightAt(flat[i * 2], flat[i * 2 + 1]);
    poly[i * 3 + 2] = flat[i * 2 + 1];
  }
  return { poly, n };
}

/** difficulty class 0..3 from a rise/run slope (descent positive) */
export function classify(slope) {
  const T = PISTE.DIFFICULTY_THRESHOLDS;
  return slope <= T[0] ? 0 : slope <= T[1] ? 1 : slope <= T[2] ? 2 : 3;
}

/**
 * Pistes are stored top -> bottom. If the trace starts lower than it ends (player clicked bottom-up), reverse it.
 * @returns {{points:{x:number,z:number}[], reversed:boolean}}
 */
export function orientPoints(points, heightAt) {
  if (!points || points.length < 2) return { points: points || [], reversed: false };
  const a = points[0], b = points[points.length - 1];
  if (heightAt(b.x, b.z) > heightAt(a.x, a.z) + 0.05) return { points: points.slice().reverse(), reversed: true };
  return { points, reversed: false };
}

/** light box-filter smoothing of the centerline heights (returns a new Float32Array of n heights) */
export function smoothHeights(poly, n, passes = SMOOTH_PASSES) {
  let a = new Float32Array(n), b = new Float32Array(n);
  for (let i = 0; i < n; i++) a[i] = poly[i * 3 + 1];
  for (let p = 0; p < passes; p++) {
    for (let i = 0; i < n; i++) {
      let sum = 0, c = 0;
      for (let k = -2; k <= 2; k++) { const j = i + k; if (j >= 0 && j < n) { sum += a[j]; c++; } }
      b[i] = sum / c;
    }
    const tmp = a; a = b; b = tmp;
  }
  return a;
}

/** slope statistics over 10 m windows (on smoothed heights). Descent is positive. maxClimb = biggest rise over a window (m). */
export function analyzePolyline(poly, n) {
  const cum = new Float32Array(n), hcum = new Float32Array(n);
  const ys = smoothHeights(poly, n);
  for (let i = 1; i < n; i++) {
    const dx = poly[i * 3] - poly[i * 3 - 3], dy = poly[i * 3 + 1] - poly[i * 3 - 2], dz = poly[i * 3 + 2] - poly[i * 3 - 1];
    const h = Math.hypot(dx, dz);
    cum[i] = cum[i - 1] + Math.hypot(h, dy);
    hcum[i] = hcum[i - 1] + h;
  }
  const win = new Float32Array(n);
  const last = n - 1;
  const winSlope = (a) => {
    const b = Math.min(a + WIN, last);
    const run = hcum[b] - hcum[a];
    return run > 1e-6 ? (ys[a] - ys[b]) / run : 0;
  };
  for (let i = 0; i < n; i++) {
    const a = last <= WIN ? 0 : Math.min(Math.max(i - 2, 0), last - WIN);
    win[i] = winSlope(a);
  }
  const starts = Math.max(1, last - WIN + 1);
  const list = new Float32Array(starts);
  let min = Infinity, max = -Infinity, maxClimb = 0;
  for (let a = 0; a < starts; a++) {
    const s = winSlope(a);
    const b = Math.min(a + WIN, last);
    if (ys[b] - ys[a] > maxClimb) maxClimb = ys[b] - ys[a];
    list[a] = Math.max(0, s);
    if (s < min) min = s;
    if (s > max) max = s;
  }
  list.sort();
  const p85 = list[Math.min(starts - 1, Math.ceil(0.85 * (starts - 1)))]; // old difficulty rule (legacy notice only)
  // the wall: steepest mean slope over a WALL_LEN window (the whole piste if shorter); it decides the colour.
  // sustained[i] = slope of the window centred on sample i (shifted inside the piste at both ends), so
  // max(sustained) === wall.slope and the per-segment preview colours always agree with the piste colour.
  const K = Math.max(1, Math.min(last, Math.round(PISTE.WALL_LEN / STEP)));
  const sus = new Float32Array(n);
  let wSlope = -Infinity, w0 = 0;
  const susAt = (a) => { const run = hcum[a + K] - hcum[a]; return run > 1e-6 ? (ys[a] - ys[a + K]) / run : 0; };
  for (let a = 0; a + K <= last; a++) { const s = susAt(a); if (s > wSlope) { wSlope = s; w0 = a; } }
  if (!(wSlope > -Infinity)) wSlope = 0;
  if (last >= 1) for (let i = 0; i < n; i++) sus[i] = susAt(Math.min(Math.max(i - (K >> 1), 0), Math.max(0, last - K)));
  const wall = { slope: Math.max(0, wSlope), i0: w0, i1: Math.min(last, w0 + K) };
  return { cum, hcum, windowSlope: win, sustained: sus, wall, p85, minSlope: min, maxSlope: max, maxClimb, length: cum[last] };
}

/** difficulty of the old rule (85th percentile of 10 m windows, black > 60 %): only to tell the player, once, which
 *  pistes of an older save changed colour (see Pistes.legacyChanges) */
export function classifyLegacy(an) {
  const s = an.p85;
  return s <= 0.25 ? 0 : s <= 0.4 ? 1 : s <= 0.6 ? 2 : 3;
}

/** lateral offsets of the ribbon vertex columns (border, 4 snow, border) */
function ribbonLat(hw) {
  const b = Math.min(0.7, hw * 0.12);
  const inner = hw - b;
  return [-hw, -inner, -inner / 2, 0, inner / 2, inner, hw];
}
const MASK_K = [0, 1, NCOL - 1, NCOL]; // ribbon columns of the border vertices (mask slots 0..3)

function smooth01(x) { const t = x < 0 ? 0 : x > 1 ? 1 : x; return t * t * (3 - 2 * t); }

function hash2(a, b) {
  let h = (Math.imul(a | 0, 73856093) ^ Math.imul(b | 0, 19349663)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return (h % 1000) / 1000;
}

const _C = {
  snow: new THREE.Color('#fbfdff'),
  machine: new THREE.Color('#e4eefb'),   // machine snow: slightly bluish white
  grey: new THREE.Color('#a9b0bf'),
  slush: new THREE.Color('#c3c6c4'),     // thin, worn snow
  earth: new THREE.Color('#9d9a8c'),
  mud: new THREE.Color('#9c8670'),       // bare piste: warm brown earth (same family as the bare terrain)
  closed: new THREE.Color(CLOSED_GREY),
  white: new THREE.Color('#ffffff'),
  border: new THREE.Color(), snowL: new THREE.Color(), snowR: new THREE.Color(),
  tmp: new THREE.Color(),
  tmp2: new THREE.Color(),
};
const _cover = ['#5cb85c', '#f2c94c', '#f08a4b', '#e05a5a'].map((h) => new THREE.Color(h));
/** ski patrol coverage overlay: response time (displayed minutes, Infinity = no post can come) -> colour */
export function patrolCoverColor(min, out) {
  const B = PATROL.COVER_BANDS_MIN;
  return out.copy(_cover[min <= B[0] ? 0 : min <= B[1] ? 1 : min <= B[2] ? 2 : 3]);
}

function sameMask(a, b) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
const _dc = DIFF_COLORS.map((c) => new THREE.Color(c));

// ------------------------------------------------------------------ system

const NET_HALF = 1.8;                     // half length of a safety net panel (m, see _netGeo)
const _UP = new THREE.Vector3(0, 1, 0), _netZ = new THREE.Vector3();

export class PisteSystem {
  constructor(game) {
    this.game = game;
    /** id -> { rt, mesh, sign, sig } */
    this.items = new Map();
    this._passes = new Map(); // piste id -> runs finished this week
    this.group = new THREE.Group();
    this.group.name = 'pistes';
    this._offs = [];
    this._acc = 0;
    this._polesDirty = false;
    this._poleCap = 0;
    this.poles = null;
    this._scratch = {
      m4: new THREE.Matrix4(), q: new THREE.Quaternion(), q2: new THREE.Quaternion(),
      p: new THREE.Vector3(), s: new THREE.Vector3(1, 1, 1), ax: new THREE.Vector3(), col: new THREE.Color(),
    };
  }

  // ------------------------------------------------------------------ lifecycle
  init() {
    const g = this.game;
    g.scene.add(this.group);
    ensureUndo(g);
    this._ribbonMat = new THREE.MeshLambertMaterial({
      vertexColors: true, flatShading: true, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    this._poleGeo = new THREE.CylinderGeometry(0.06, 0.09, 1.7, 5, 1);
    this._poleGeo.translate(0, 0.85, 0);
    this._poleMat = new THREE.MeshLambertMaterial({ flatShading: true });
    this._woodMat = new THREE.MeshLambertMaterial({ color: '#b07a52', flatShading: true });
    this._postGeo = new THREE.BoxGeometry(0.22, 5.0, 0.22);
    this._postGeo.translate(0, 2.5, 0);
    this._boardGeo = new THREE.PlaneGeometry(4.6, 1.3);
    this._discGeo = new THREE.CylinderGeometry(0.8, 0.8, 0.14, 18);
    this._discGeo.rotateX(Math.PI / 2);
    this._discMats = DIFF_COLORS.map((c) => new THREE.MeshLambertMaterial({ color: c, flatShading: true }));
    this._ensurePoles(256);
    // safety nets (ski patrol prevention): orange net panels along the steep parts of a piste
    this._netGeo = new THREE.BoxGeometry(0.06, 1.15, 3.6);
    this._netGeo.translate(0, 0.58, 0);
    this._netMat = new THREE.MeshLambertMaterial({ color: '#f07a2a', flatShading: true, transparent: true, opacity: 0.85 });
    this._netCap = 0; this.nets = null;
    this.bridges = g.terrain.road && !g.headless ? new PisteBridges(g, this) : null; // pistes over the road
    this.ground = g.headless ? null : new PisteGround(g, this); // ground levelled across the pistes
    this.junctions = g.headless ? null : new PisteJunctions(g, this); // one sheet of snow where pistes overlap
    this.markers = g.networkMarkers = new NetworkMarkers(g);
    this.markers.init();

    const ev = g.events;
    this._offs.push(
      ev.on('terrain:changed', (e) => this._onTerrain(e)),
      ev.on('night:report', () => this._refreshTints(true)),
      ev.on('weather:changed', () => this._refreshTints(true)),
      ev.on('pistes:changed', () => this._refreshTints(false)),
      ev.on('snow:changed', () => this._refreshTints(false)),     // signature includes the snow version
      ev.on('overlay:changed', () => this._refreshTints(false)),  // ... and the snow overlay
      ev.on('game:loaded', () => this._noticeRegrade()),
      ev.on('day:start', () => this._passes.clear()),                // passes are counted per week (one day = one week)
    );
    if (this.bridges) for (const e of ['lifts:changed', 'buildings:changed']) this._offs.push(ev.on(e, () => { if (this.bridges.solidsChanged()) this._bridgesDirty = true; })); // no bridge through a building
    if (this.ground) for (const e of ['lifts:changed', 'buildings:changed']) this._offs.push(ev.on(e, () => this.ground.checkSolids()));
    if (g.state.pistes.length) this._rebuildAll();
    this._shapeGround(true); // before the lifts, buildings and the rest are placed on the ground
    this._checkRegrade();
  }

  /**
   * Saves made before the "wall" grading (state.pisteGrade < GRADE_VERSION): the colours are recomputed on load like
   * always; count the pistes whose colour changed so the player is told once (toast on 'game:loaded').
   */
  _checkRegrade() {
    const s = this.game.state;
    if ((s.pisteGrade | 0) >= GRADE_VERSION) return;
    let changed = 0;
    for (const p of s.pistes) {
      const rt = this.items.get(p.id)?.rt;
      if (rt && rt.legacyDifficulty !== rt.difficulty) changed++;
    }
    s.pisteGrade = GRADE_VERSION;
    this._regraded = changed;
  }

  _noticeRegrade() {
    const n = this._regraded | 0;
    this._regraded = 0;
    if (n > 0) this.game.events.emit('toast', { text: 'piste.reclassified', params: { n }, kind: 'info', ms: 9000, tier: 'news', important: true });
  }

  rebuildFromState() { this.game.undo?.clear(); this._rebuildAll(); this.markers?.refresh(); }

  /** F2 juice: ribbon fade-in on a private material clone (restored to the shared one when done) */
  _startFade(item) {
    if (!item || !item.mesh) return;
    const mat = this._ribbonMat.clone();
    mat.transparent = true; mat.opacity = 0; mat.depthWrite = false;
    item.mesh.material = mat;
    (this._fades || (this._fades = [])).push({ mesh: item.mesh, mat, t: 0 });
  }

  _tickFades(dt) {
    const L = this._fades;
    for (let i = L.length - 1; i >= 0; i--) {
      const f = L[i];
      f.t += dt;
      const done = f.t >= FADE_TIME || !f.mesh.parent;
      if (done) {
        if (f.mesh.material === f.mat) f.mesh.material = this._ribbonMat;
        f.mat.dispose();
        L.splice(i, 1);
      } else f.mat.opacity = f.t / FADE_TIME;
    }
  }

  tick(dt, simDt) {
    if (this._fades && this._fades.length) this._tickFades(dt);
    if (this._coverDirty) this._refreshCover();
    if (this.ground?.dirty) this._shapeGround();
    if (this._bridgesDirty) this._refreshBridges();
    if (this._sheetDirty) { this._sheetDirty = false; this.junctions?.rebuild(); this._polesDirty = true; }
    else if (this.junctions?.stale) this.junctions.paint();
    this._acc += dt;
    if (this._acc >= TINT_PERIOD) { this._acc = 0; this._refreshTints(false); }
    if (this._polesDirty) this._rebuildPoles();
    this.markers?.tick(dt);
  }

  // ------------------------------------------------------------------ ground under the pistes
  /** pistes, buildings or ground changed: level the ground across the pistes again and lay on it what stands there */
  _shapeGround(quiet = false) {
    const G = this.ground, T = this.game.terrain;
    if (!G) return;
    if (quiet) G.checkSolids();
    const rects = G.refresh();
    if (!rects.length) return;
    T.redraw(rects);
    this.game.trees?.settle(rects);
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const r of rects) { x0 = Math.min(x0, r[0]); x1 = Math.max(x1, r[1]); z0 = Math.min(z0, r[2]); z1 = Math.max(z1, r[3]); }
    const c = T.cell;
    for (const r of rects) this.junctions?.mark((r[0] - 1) * c, (r[1] + 1) * c, (r[2] - 1) * c, (r[3] + 1) * c);
    this._sheetDirty = true;
    x0 = (x0 - 1) * c; x1 = (x1 + 1) * c; z0 = (z0 - 1) * c; z1 = (z1 + 1) * c;
    for (const [id, it] of this.items) {
      const rt = it.rt;
      if (rt.maxX < x0 || rt.minX > x1 || rt.maxZ < z0 || rt.minZ > z1) continue;
      this._relay(it, id);
      if (it.sign) it.sign.position.y = T.heightAt(it.sign.position.x, it.sign.position.z);
    }
    this._bridgesDirty = this._polesDirty = true;
    if (!quiet) this.game.events.emit('terrain:changed', { x: (x0 + x1) / 2, z: (z0 + z1) / 2, w: x1 - x0, d: z1 - z0, shaped: true });
  }

  /** lay a ribbon on the snow surface again */
  _relay(it, id) {
    const geo = it.mesh.geometry;
    this._drape(it.rt, id, geo.attributes.position.array);
    geo.attributes.position.needsUpdate = true;
    geo.computeBoundingSphere(); geo.computeBoundingBox();
  }

  // ------------------------------------------------------------------ bridges over the road
  /** height of the snow surface: the ground, or the ramp / deck of a bridge. Drawing only (the simulation uses the ground) */
  surfaceAt(x, z, only) { return this.bridges ? this.bridges.surfaceAt(x, z, only) : this.game.terrain.heightAt(x, z); }

  /** (x, z) is on the snow of a piste */
  onPiste(x, z) { return this._covered(x, z, null, 0); }

  /** pistes or ground changed: bridges again, and the ribbons around those that changed are laid on them */
  _refreshBridges() {
    this._bridgesDirty = false;
    const B = this.bridges;
    if (!B) return;
    const boxes = B.rebuild((x, z, id, lat) => this._covered(x, z, this.items.get(id), lat));
    for (const [id, it] of this.items) {
      const rt = it.rt;
      if (!boxes.some((b) => b.minX < rt.maxX && b.maxX > rt.minX && b.minZ < rt.maxZ && b.maxZ > rt.minZ)) continue;
      this._relay(it, id);
    }
    B.buildMesh();
    for (const b of boxes) { this.junctions?.mark(b.minX, b.maxX, b.minZ, b.maxZ); this._sheetDirty = true; }
    if (boxes.length) this._polesDirty = true;
  }

  dispose() {
    this.bridges?.dispose(); this.bridges = null;
    this.junctions?.dispose(); this.junctions = null;
    for (const off of this._offs) off();
    this._offs.length = 0;
    if (this.markers) { this.markers.dispose(); if (this.game.networkMarkers === this.markers) this.game.networkMarkers = null; this.markers = null; }
    for (const id of [...this.items.keys()]) this._disposeItem(id);
    this.items.clear();
    if (this.poles) { this.poles.removeFromParent(); this.poles.dispose?.(); this.poles = null; }
    this.group.removeFromParent();
    for (const g of [this._poleGeo, this._postGeo, this._boardGeo, this._discGeo]) g?.dispose();
    if (this.nets) { this.nets.removeFromParent(); this.nets.dispose?.(); this.nets = null; }
    this._netGeo?.dispose();
    for (const m of [this._ribbonMat, this._poleMat, this._woodMat, this._netMat, ...(this._discMats || [])]) m?.dispose();
  }

  // ------------------------------------------------------------------ colours / names
  /** CSS hex colour of a difficulty 0..3 */
  difficultyColor(d) { return DIFF_COLORS[d | 0] || '#ffffff'; }
  /** localized difficulty name */
  difficultyName(d) { return t(`piste.diff.${Math.max(0, Math.min(3, d | 0))}`); }

  _genName() {
    const list = t('piste.names').split('|').map((s) => s.trim()).filter(Boolean);
    const used = new Set(this.game.state.pistes.map((p) => p.name));
    if (!list.length) list.push(t('piste.defaultName'));
    const start = Math.floor(this.game.rng() * list.length);
    for (let j = 0; j < list.length; j++) {
      const nm = list[(start + j) % list.length];
      if (!used.has(nm)) return nm;
    }
    for (let k = 2; ; k++) {
      const nm = `${list[start]} ${k}`;
      if (!used.has(nm)) return nm;
    }
  }

  // ------------------------------------------------------------------ evaluation (preview)
  /** footprints of every village (there may be several base areas) */
  _homeRect() {
    const def = BUILDINGS.home;
    return this.game.state.buildings.filter((b) => b.type === 'home')
      .map((h) => ({ x: h.x, z: h.z, hw: def.w / 2, hd: def.d / 2, cs: Math.cos(h.rot || 0), sn: Math.sin(h.rot || 0) }));
  }

  _inHome(rects, x, z) {
    for (const r of rects) {
      const dx = x - r.x, dz = z - r.z;
      const lx = dx * r.cs - dz * r.sn, lz = dx * r.sn + dz * r.cs;
      if (Math.abs(lx) <= r.hw && Math.abs(lz) <= r.hd) return true;
    }
    return false;
  }

  _treePts(poly, n) {
    const pts = [];
    for (let i = 0; i < n; i += 2) pts.push({ x: poly[i * 3], z: poly[i * 3 + 2] });
    if ((n - 1) % 2 !== 0) pts.push({ x: poly[(n - 1) * 3], z: poly[(n - 1) * 3 + 2] });
    return pts;
  }

  _evaluate(points, width, countTrees = true) {
    const g = this.game;
    const w = Math.max(PISTE.WIDTH_MIN, Math.min(PISTE.WIDTH_MAX, Number(width) || PISTE.WIDTH_DEFAULT));
    let pts = [];
    for (const p of points || []) {
      if (!p || !isFinite(p.x) || !isFinite(p.z)) continue;
      const q = pts[pts.length - 1];
      if (q && Math.hypot(p.x - q.x, p.z - q.z) < 1) continue;
      pts.push({ x: p.x, z: p.z });
    }
    // bidirectional tracing: always top -> bottom
    const ori = orientPoints(pts, (x, z) => g.terrain.baseHeightAt(x, z));
    pts = ori.points;
    const res = {
      points: pts, reversed: ori.reversed,
      valid: false, reason: null, reasonParams: null, length: 0, difficulty: 0, segmentDifficulties: [], segmentInvalid: [],
      cost: 0, trees: 0, polyline: new Float32Array(0), n: 0, area: 0, width: w, halfWidth: w / 2,
    };
    if (pts.length < 2) { res.reason = 'piste.invalid.needPoints'; return res; }
    const { poly, n } = buildCenterline(pts, (x, z) => g.terrain.baseHeightAt(x, z));
    const an = analyzePolyline(poly, n);
    res.polyline = poly; res.n = n; res.length = an.length; res.area = an.length * w;
    res.difficulty = classify(an.wall.slope);
    res.wall = an.wall;
    const segD = new Uint8Array(Math.max(0, n - 1)), segBad = new Uint8Array(Math.max(0, n - 1));
    const S = an.sustained;
    for (let k = 0; k < n - 1; k++) {
      const a = an.windowSlope[k], b = an.windowSlope[k + 1];
      segD[k] = classify(Math.max(S[k], S[k + 1]));
      const climbs = (v) => v < PISTE.MIN_DESCENT && -v * WIN * STEP >= CLIMB_TOLERANCE;
      segBad[k] = (climbs(a) || climbs(b) || a > PISTE.MAX_SLOPE || b > PISTE.MAX_SLOPE) ? 1 : 0;
    }
    // rock bands / cliffs (terrain.isRock): sample the centerline and both edges (70 % of the half-width);
    // touched segments are flagged in segmentInvalid so the preview tints them red
    let rockHit = false;
    if (g.terrain.isRock) {
      const ro = 0.35 * w;
      for (let i = 0; i < n; i++) {
        const x = poly[i * 3], z = poly[i * 3 + 2];
        const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
        let tx = poly[b * 3] - poly[a * 3], tz = poly[b * 3 + 2] - poly[a * 3 + 2];
        const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
        if (g.terrain.isRock(x, z) || g.terrain.isRock(x - tz * ro, z + tx * ro) || g.terrain.isRock(x + tz * ro, z - tx * ro)) {
          rockHit = true;
          if (i > 0) segBad[i - 1] = 1;
          if (i < n - 1) segBad[i] = 1;
        }
      }
    }
    // lakes and dams: same sampling
    let waterHit = false;
    if (g.terrain.lakes) {
      const ro = 0.35 * w;
      for (let i = 0; i < n; i++) {
        const x = poly[i * 3], z = poly[i * 3 + 2], a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
        let tx = poly[b * 3] - poly[a * 3], tz = poly[b * 3 + 2] - poly[a * 3 + 2];
        const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
        if (!g.terrain.isWater(x, z) && !g.terrain.isWater(x - tz * ro, z + tx * ro) && !g.terrain.isWater(x + tz * ro, z - tx * ro)) continue;
        waterHit = true;
        if (i > 0) segBad[i - 1] = 1;
        if (i < n - 1) segBad[i] = 1;
      }
    }
    // land (maps with zones, src/sim/zones.js): tiles not owned yet are bought with the piste (res.land, cost apart);
    // tiles locked by stars are red + reason below
    const land = g.zones && g.zones.enabled ? g.zones.landForPolyline(poly, n, w / 2, segBad) : null;
    res.land = land; res.landCost = land ? land.cost : 0;
    res.segmentDifficulties = segD; res.segmentInvalid = segBad;
    res.analysis = an;

    if (countTrees) res.trees = g.trees.countInPolyline(this._treePts(poly, n), w / 2) || 0;
    res.cost = Math.round(PISTE.COST_BASE + res.area * PISTE.COST_PER_M2 + res.trees * (g.trees?.costPerTree || 0));

    // validity
    let reason = null, params = null;
    const home = this._homeRect();
    for (let i = 0; i < n && !reason; i++) {
      const x = poly[i * 3], z = poly[i * 3 + 2];
      if (!g.terrain.isInside(x, z, 3)) reason = 'piste.invalid.outside';
      else if (home.length && this._inHome(home, x, z)) reason = 'piste.invalid.home';
    }
    if (!reason && land && land.locked) { reason = 'piste.invalid.land'; params = { why: land.locked.text }; }
    if (!reason && an.length < PISTE.MIN_LENGTH) { reason = 'piste.invalid.tooShort'; params = { min: dispM(PISTE.MIN_LENGTH) }; }
    if (!reason && an.minSlope < PISTE.MIN_DESCENT && an.maxClimb >= CLIMB_TOLERANCE) { reason = 'piste.invalid.uphill'; params = { pct: Math.round(-PISTE.MIN_DESCENT * 100) }; }
    if (!reason && waterHit) reason = 'piste.reason.water';
    if (!reason && rockHit) reason = 'piste.reason.rock';
    if (!reason && an.maxSlope > PISTE.MAX_SLOPE) { reason = 'piste.invalid.tooSteep'; params = { pct: Math.round(PISTE.MAX_SLOPE * 100) }; }
    if (!reason) reason = this._liftConflict(poly, n, w / 2);
    res.reason = reason; res.reasonParams = params; res.valid = !reason;
    return res;
  }

  /**
   * Placement rules vs lifts (backlog 6): a piste may cross UNDER cable lifts (chair2/4/6, gondola); only ground lifts
   * (carpet, tbar) and every station (+-10 m) block it. A piste end within CONNECT_R of a station is an intentional
   * connection and exempts that station (and the first metres of its ground line).
   * @returns {string|null} i18n key
   */
  _liftConflict(poly, n, hw) {
    const g = this.game;
    if (!g.lifts?.getRuntime || !g.state.lifts.length) return null;
    const ex0 = poly[0], ez0 = poly[2], ex1 = poly[(n - 1) * 3], ez1 = poly[(n - 1) * 3 + 2];
    for (const l of g.state.lifts) {
      const rt = g.lifts.getRuntime(l.id);
      if (!rt) continue;
      const st = [[rt.ax, rt.az], [rt.bx, rt.bz]];
      const ex = st.map(([sx, sz]) => Math.hypot(sx - ex0, sz - ez0) <= CONNECT_R || Math.hypot(sx - ex1, sz - ez1) <= CONNECT_R);
      for (let i = 0; i < n; i++) {
        const x = poly[i * 3], z = poly[i * 3 + 2];
        for (let k = 0; k < 2; k++) if (!ex[k] && Math.hypot(x - st[k][0], z - st[k][1]) < STATION_R) return 'piste.invalid.station';
      }
      continue; // lead: pistes may cross ground lifts too (chill rule)
      const ax = rt.ax, az = rt.az, dx = rt.bx - ax, dz = rt.bz - az, l2 = dx * dx + dz * dz || 1e-9;
      for (let i = 0; i < n; i++) {
        const x = poly[i * 3], z = poly[i * 3 + 2];
        if (ex[0] && Math.hypot(x - ax, z - az) <= CONNECT_R) continue;
        if (ex[1] && Math.hypot(x - rt.bx, z - rt.bz) <= CONNECT_R) continue;
        let f = ((x - ax) * dx + (z - az) * dz) / l2; f = f < 0 ? 0 : f > 1 ? 1 : f;
        if (Math.hypot(x - (ax + dx * f), z - (az + dz * f)) < hw + 1.5) return 'piste.invalid.groundLift';
      }
    }
    return null;
  }

  /**
   * Evaluate a would-be piste (no state change).
   * @param {{x:number,z:number}[]} points control points
   * @param {number} width
   * @returns {{valid:boolean, reason:string|null, reasonParams:object|null, length:number, difficulty:number,
   *   segmentDifficulties:ArrayLike<number>, segmentInvalid:ArrayLike<number>, cost:number, trees:number, polyline:Float32Array, n:number}}
   *   `reason` is an i18n key (use t(reason, reasonParams)); polyline = xyz every 2 m.
   */
  preview(points, width) { return this._evaluate(points, width, true); }

  /** like preview() for editing piste `id`: `cost` is the extra cost to pay (never negative) */
  previewEdit(id, points, width) {
    const p = this._find(id);
    const res = this._evaluate(points, width, true);
    if (p && res.n) res.cost = this._editDelta(p, res);
    return res;
  }

  _areaCost(area) { return PISTE.COST_BASE + area * PISTE.COST_PER_M2; }

  _editDelta(p, res) {
    const rt = this.getRuntime(p.id);
    const oldArea = rt ? rt.area : 0;
    return Math.round(Math.max(0, this._areaCost(res.area) - this._areaCost(oldArea)) + res.trees * (this.game.trees?.costPerTree || 0));
  }

  _find(id) { return this.game.state.pistes.find((p) => p.id === id) || null; }

  _fail(res) {
    const g = this.game;
    g.events.emit('toast', { text: t(res.reason || 'piste.invalid.unknown', res.reasonParams || undefined), kind: 'bad' });
    g.events.emit('sfx', { name: 'error' });
  }

  // ------------------------------------------------------------------ create / update / remove
  /**
   * Build a piste. Pays, removes trees, emits `pistes:changed`.
   * @returns {number|null} id or null (invalid / unaffordable)
   */
  create(points, width) {
    const g = this.game;
    const res = this._evaluate(points, width, true);
    if (!res.valid) { this._fail(res); return null; }
    const rc = g.zones ? g.zones.reserve(res.land, res.cost) : null; // land not owned yet: bought with the piste
    if (g.zones && !rc) return null;
    if (!g.economy.spend(res.cost, 'build')) { g.zones?.settle(rc, false); return null; }
    g.trees.removeInPolyline(this._treePts(res.polyline, res.n), res.halfWidth);
    const s = g.state;
    const p = {
      id: allocId(s), name: this._genName(),
      points: this._cleanPoints(res.points), width: res.width,
      groom: true, snowmaking: false, open: true, autoClosed: false,
      quality: 1, snowDepth: s.weather ? s.weather.villageDepthCm : 45, snowExtra: 0, cost: res.cost,
    };
    s.pistes.push(p);
    const item = this._buildItem(p);
    this._refreshSnow(p);
    this._startFade(item);
    this._polesDirty = true;
    g.events.emit('pistes:changed', { id: p.id });
    g.events.emit('sfx', { name: 'build' });
    g.events.emit('toast', this._createdToast(p));
    const pid = p.id;
    g.undo?.push({ kind: 'piste', amount: res.cost, valid: () => !!this._find(pid), undo: () => this.remove(pid, { refund: false, silent: true }) });
    g.zones?.settle(rc, true);
    return p.id;
  }

  /** short toast for a new piste: how it is wired is shown on the map (badges on its ends, dangling-end pastilles) */
  _createdToast(p) {
    const c = pisteConnection(this.game, p.id);
    return { text: t('piste.created', { name: p.name }), kind: c.ok ? 'good' : 'info' };
  }

  _cleanPoints(points) {
    const out = [];
    for (const p of points) {
      const q = out[out.length - 1];
      if (q && Math.hypot(p.x - q.x, p.z - q.z) < 1) continue;
      out.push({ x: Math.round(p.x * 10) / 10, z: Math.round(p.z * 10) / 10 });
    }
    return out;
  }

  /**
   * Edit data: points/width (re-validated, extra cost charged, no refund if smaller), name, groom, snowmaking
   * (first activation charges the install cost), open.
   * @returns {boolean} success
   */
  update(id, patch) {
    const g = this.game;
    const p = this._find(id);
    if (!p || !patch) return false;
    let geometryChanged = false;
    let undoRec = null;
    let landRc = null;

    if (patch.points || patch.width !== undefined) {
      const pts = patch.points || p.points;
      const w = patch.width !== undefined ? patch.width : p.width;
      const res = this._evaluate(pts, w, true);
      if (!res.valid) { this._fail(res); return false; }
      const delta = this._editDelta(p, res);
      landRc = g.zones ? g.zones.reserve(res.land, delta) : null;
      if (g.zones && !landRc) return false;
      if (!g.economy.spend(delta, 'build')) { g.zones?.settle(landRc, false); return false; }
      if (delta > 0 || res.trees > 0) g.trees.removeInPolyline(this._treePts(res.polyline, res.n), res.halfWidth);
      undoRec = { points: this._cleanPoints(p.points), width: p.width, cost: p.cost || 0, amount: delta };
      p.points = this._cleanPoints(res.points);
      p.width = res.width;
      p.cost = (p.cost || 0) + delta;
      geometryChanged = true;
    }
    if (patch.snowmaking !== undefined) {
      const want = !!patch.snowmaking;
      if (want && !p.snowmakingPaid) {
        const rt = this.getRuntime(id);
        const cost = Math.round((rt ? rt.length : 0) * PISTE.SNOWMAKING_COST_PER_M);
        if (!g.economy.spend(cost, 'build')) return false;
        p.snowmakingPaid = true;
        p.cost = (p.cost || 0) + cost;
      }
      p.snowmaking = want;
    }
    if (patch.safetyNets !== undefined) {
      // ski patrol prevention: safety nets (install paid once, nightly upkeep in the economy)
      const want = !!patch.safetyNets;
      if (want && !p.safetyNetsPaid) {
        const rt = this.getRuntime(id);
        const cost = Math.round((rt ? rt.length : 0) * PATROL.NETS_COST_PER_M);
        if (!g.economy.spend(cost, 'build')) return false;
        p.safetyNetsPaid = true;
        p.cost = (p.cost || 0) + cost;
      }
      p.safetyNets = want;
      this._polesDirty = true;
    }
    if (patch.snowFences !== undefined) {
      // snow fences (PISTE_EXTRAS): paid once per metre, weekly upkeep with grooming (economy), effect at night (weather)
      const want = !!patch.snowFences;
      if (want && !p.snowFencesPaid) {
        const rt = this.getRuntime(id);
        const cost = Math.round((rt ? rt.length : 0) * PISTE_EXTRAS.FENCE_COST_PER_M);
        if (!g.economy.spend(cost, 'build')) return false;
        p.snowFencesPaid = true;
        p.cost = (p.cost || 0) + cost;
      }
      p.snowFences = want;
    }
    if (patch.groom !== undefined) p.groom = !!patch.groom;
    if (patch.open !== undefined) { p.open = !!patch.open; p.autoClosed = false; }
    if (typeof patch.name === 'string') {
      const nm = patch.name.trim().slice(0, MAX_NAME);
      if (nm) p.name = nm;
    }

    if (geometryChanged) { this._buildItem(p); this._refreshSnow(p); }
    else this._repaint(p);
    if (geometryChanged || patch.open !== undefined) this._polesDirty = true;
    if (!geometryChanged && patch.name !== undefined) this._rebuildSignFor(p);
    g.events.emit('pistes:changed', { id });
    if (geometryChanged) g.events.emit('sfx', { name: 'build' });
    if (undoRec) {
      const u = undoRec;
      g.undo?.push({
        kind: 'pisteEdit', amount: u.amount, valid: () => !!this._find(id),
        undo: () => {
          const q = this._find(id);
          if (!q) return false;
          q.points = u.points; q.width = u.width; q.cost = u.cost;
          this._buildItem(q);
          this._refreshSnow(q);
          this._polesDirty = true;
          g.events.emit('pistes:changed', { id });
          return true;
        },
      });
    }
    g.zones?.settle(landRc, true);
    return true;
  }

  /** remove a piste, refunding 50 % of what it cost (opts.refund:false / opts.silent used by undo) */
  remove(id, opts = null) {
    const g = this.game;
    const s = g.state;
    const i = s.pistes.findIndex((p) => p.id === id);
    if (i < 0) return false;
    const p = s.pistes[i];
    const refund = Math.floor((p.cost || 0) * 0.5);
    if (refund > 0 && (!opts || opts.refund !== false)) g.economy.earn(refund, 'refund');
    s.pistes.splice(i, 1);
    this._disposeItem(id);
    this._polesDirty = true;
    g.events.emit('pistes:changed', { id });
    if (!opts || !opts.silent) {
      g.events.emit('sfx', { name: 'demolish' });
      g.events.emit('toast', { text: t('piste.removed', { name: p.name }), kind: 'info' });
    }
    return true;
  }

  // ------------------------------------------------------------------ multiplayer (src/net/sync.js)
  /** a piste built by another player: no payment, no trees (they come in the same delta), no toast */
  netAdd(p) {
    const g = this.game;
    if (this._find(p.id)) return this.netChange(p);
    g.state.pistes.push(p);
    const item = this._buildItem(p);
    this._refreshSnow(p);
    this._startFade(item);
    this._polesDirty = true;
    g.events.emit('pistes:changed', { id: p.id });
  }

  /** another player edited a piste (any field) */
  netChange(p) {
    const cur = this._find(p.id);
    if (!cur) return this.netAdd(p);
    const geo = cur.width !== p.width || JSON.stringify(cur.points) !== JSON.stringify(p.points);
    const named = cur.name !== p.name;
    for (const k of Object.keys(cur)) if (!(k in p)) delete cur[k];
    Object.assign(cur, p);
    if (geo) { this._buildItem(cur); this._refreshSnow(cur); }
    else { this._repaint(cur); if (named) this._rebuildSignFor(cur); }
    this._polesDirty = true;
    this.game.events.emit('pistes:changed', { id: p.id });
  }

  netRemove(id) { return this.remove(id, { refund: false, silent: true }); }

  /** skier finished a run: slow snow quality loss (scaled by 20 / width) */
  recordPass(id, n = 1) {   // n = skiers the agent stands for (skiers.js sample weight)
    const p = this._find(id);
    if (!p) return;
    this._passes.set(id, (this._passes.get(id) || 0) + n);
    const w = p.width || PISTE.WIDTH_DEFAULT;
    p.quality = Math.max(0.1, (p.quality == null ? 1 : p.quality) - PISTE.QUALITY_LOSS_PER_PASS * n * (20 / w));
  }

  /** runs finished on this piste since the week started (info panel) */
  passesToday(id) { return Math.round(this._passes.get(id) || 0); }

  // ------------------------------------------------------------------ runtime queries
  /** @returns {{polyline:Float32Array, cumLen:Float32Array, length:number, difficulty:number, area:number, n:number, width:number}|null} */
  getRuntime(id) {
    let it = this.items.get(id);
    if (!it) {
      const p = this._find(id);
      if (!p) return null;
      if (!this._ribbonMat) return this._computeRuntime(p); // before init(): data only
      it = this._buildItem(p);
    }
    return it.rt;
  }

  /** position (and 3D unit tangent) at arc distance s along the centerline. outPos/outDir: Vector3 or {x,y,z}. */
  sampleAt(id, s, outPos, outDir) {
    const rt = this.getRuntime(id);
    if (!rt) return null;
    this._sampleRt(rt, s, outPos, outDir);
    return outPos;
  }

  _sampleRt(rt, s, outPos, outDir) {
    const P = rt.polyline, C = rt.cumLen, n = rt.n;
    if (s < 0) s = 0; else if (s > rt.length) s = rt.length;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (C[mid] <= s) lo = mid; else hi = mid; }
    const L = C[hi] - C[lo];
    const f = L > 1e-6 ? (s - C[lo]) / L : 0;
    if (outPos) {
      outPos.x = P[lo * 3] + (P[hi * 3] - P[lo * 3]) * f;
      outPos.y = P[lo * 3 + 1] + (P[hi * 3 + 1] - P[lo * 3 + 1]) * f;
      outPos.z = P[lo * 3 + 2] + (P[hi * 3 + 2] - P[lo * 3 + 2]) * f;
    }
    if (outDir) {
      let dx = P[hi * 3] - P[lo * 3], dy = P[hi * 3 + 1] - P[lo * 3 + 1], dz = P[hi * 3 + 2] - P[lo * 3 + 2];
      const l = Math.hypot(dx, dy, dz) || 1;
      outDir.x = dx / l; outDir.y = dy / l; outDir.z = dz / l;
    }
  }

  /**
   * Closest centerline point to (x,z) within maxDist (3D-free, horizontal distance).
   * @param {number} [ignoreId] piste to skip
   * @returns {{pisteId:number, s:number, x:number, z:number, dist:number}|null}
   */
  nearestPoint(x, z, maxDist, ignoreId) {
    return this._nearest(x, z, maxDist, ignoreId, false);
  }

  _nearest(x, z, maxDist, ignoreId, useHalfWidth) {
    let best = null, bd2 = Infinity;
    for (const [id, it] of this.items) {
      if (id === ignoreId) continue;
      const rt = it.rt;
      const lim = useHalfWidth ? rt.width / 2 + 1 : maxDist;
      if (x < rt.minX - lim || x > rt.maxX + lim || z < rt.minZ - lim || z > rt.maxZ + lim) continue;
      const P = rt.polyline, C = rt.cumLen, n = rt.n;
      let pd2 = lim * lim, px = 0, pz = 0, ps = 0, found = false;
      for (let i = 0; i < n - 1; i++) {
        const ax = P[i * 3], az = P[i * 3 + 2], bx = P[i * 3 + 3], bz = P[i * 3 + 5];
        const dx = bx - ax, dz = bz - az;
        const l2 = dx * dx + dz * dz;
        let tt = l2 > 1e-9 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
        tt = tt < 0 ? 0 : tt > 1 ? 1 : tt;
        const qx = ax + dx * tt, qz = az + dz * tt;
        const d2 = (x - qx) * (x - qx) + (z - qz) * (z - qz);
        if (d2 < pd2) { pd2 = d2; px = qx; pz = qz; ps = C[i] + (C[i + 1] - C[i]) * tt; found = true; }
      }
      if (found && pd2 < bd2) { bd2 = pd2; best = { pisteId: id, s: ps, x: px, z: pz, dist: Math.sqrt(pd2) }; }
    }
    return best;
  }

  /**
   * Snapping used by the piste tool (generous: SNAP_RADIUS): lift stations, piste starts/ends, other pistes' lines, the village.
   * Stations / piste ends / home attract slightly more than a plain piste line.
   * @returns {{x:number, z:number, kind:'liftTop'|'liftBottom'|'pisteStart'|'pisteEnd'|'piste'|'home'|null, ref:number|null}}
   */
  snapPoint(x, z, ignorePisteId) {
    const g = this.game;
    const R = PISTE.SNAP_RADIUS, BONUS = 4;
    let best = { x, z, kind: null, ref: null }, bs = R;
    const consider = (px, pz, kind, ref, score) => { if (score < bs) { bs = score; best = { x: px, z: pz, kind, ref }; } };
    // lift stations
    const lifts = g.state.lifts;
    if (lifts && lifts.length && g.lifts && typeof g.lifts.getRuntime === 'function') {
      for (const l of lifts) {
        const rt = g.lifts.getRuntime(l.id);
        if (!rt) continue;
        consider(rt.bx, rt.bz, 'liftTop', l.id, Math.hypot(rt.bx - x, rt.bz - z) - BONUS);
        consider(rt.ax, rt.az, 'liftBottom', l.id, Math.hypot(rt.ax - x, rt.az - z) - BONUS);
      }
    }
    // piste starts / ends
    for (const [id, it] of this.items) {
      if (id === ignorePisteId) continue;
      const P = it.rt.polyline, n = it.rt.n;
      consider(P[0], P[2], 'pisteStart', id, Math.hypot(P[0] - x, P[2] - z) - BONUS);
      const ex = P[(n - 1) * 3], ez = P[(n - 1) * 3 + 2];
      consider(ex, ez, 'pisteEnd', id, Math.hypot(ex - x, ez - z) - BONUS);
    }
    // home building: a point on a ring just outside its footprint, on the side of the cursor
    for (const home of g.state.buildings) {
      if (home.type !== 'home') continue;
      const ring = Math.hypot(BUILDINGS.home.w, BUILDINGS.home.d) / 2 + 4;
      const dx = x - home.x, dz = z - home.z;
      const dist = Math.hypot(dx, dz);
      if (dist <= ring + R) {
        const ux = dist > 1e-3 ? dx / dist : 0, uz = dist > 1e-3 ? dz / dist : 1;
        consider(home.x + ux * ring, home.z + uz * ring, 'home', home.id, Math.abs(dist - ring) - BONUS);
      }
    }
    // other pistes' lines
    const np = this.nearestPoint(x, z, R, ignorePisteId);
    if (np) consider(np.x, np.z, 'piste', np.pisteId, np.dist);
    return best;
  }

  /** ray pick: terrain hit under the ray, then closest ribbon -> {id, distance} */
  pick(raycaster) {
    if (!this.items.size) return null;
    const hit = this.game.terrain.raycast(raycaster);
    if (!hit) return null;
    const np = this._nearest(hit.x, hit.z, 0, undefined, true);
    if (!np) return null;
    const o = raycaster.ray.origin;
    return { id: np.pisteId, distance: Math.hypot(hit.x - o.x, hit.y - o.y, hit.z - o.z) };
  }

  // ------------------------------------------------------------------ item (runtime + meshes)
  _computeRuntime(p) {
    const g = this.game;
    const { poly, n } = buildCenterline(p.points, (x, z) => g.terrain.baseHeightAt(x, z));
    const an = analyzePolyline(poly, n);
    const w = p.width || PISTE.WIDTH_DEFAULT;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < n; i++) {
      const x = poly[i * 3], z = poly[i * 3 + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    return {
      polyline: poly, cumLen: an.cum, length: an.length, difficulty: classify(an.wall.slope), area: an.length * w,
      legacyDifficulty: classifyLegacy(an), wallSlope: an.wall.slope,
      n, width: w, minX: minX - w / 2, maxX: maxX + w / 2, minZ: minZ - w / 2, maxZ: maxZ + w / 2,
      windowSlope: an.windowSlope,
    };
  }

  _buildItem(p) {
    const old = this.items.get(p.id);
    const oldSign = old ? old.sign : null;
    if (old) {
      old.mesh.removeFromParent(); old.mesh.geometry.dispose();
    }
    if (p.quality == null) p.quality = 1;
    if (p.snowDepth == null) p.snowDepth = this.game.state.weather ? this.game.state.weather.villageDepthCm : 45;
    if (!p.width) p.width = PISTE.WIDTH_DEFAULT;
    const rt = this._computeRuntime(p);
    if (old) this.ground?.markPiste(old.rt);
    this.ground?.markPiste(rt);
    const it = { rt, mesh: null, sign: oldSign, sig: '', mask: old ? old.mask : null };
    if (it.mask && it.mask.length !== rt.n * 4) it.mask = null;
    this._coverDirty = this._bridgesDirty = true;
    it.mesh = this._buildRibbon(rt, p);
    it.mesh.name = `piste-${p.id}`;
    this.group.add(it.mesh);
    this.items.set(p.id, it);
    this._paint(it, p);
    it.sig = this._sigOf(p);
    this._buildSign(it, p);
    return it;
  }

  _rebuildAll() {
    for (const id of [...this.items.keys()]) this._disposeItem(id);
    for (const p of this.game.state.pistes) this._buildItem(p);
    this._polesDirty = true;
  }

  _disposeItem(id) {
    const it = this.items.get(id);
    if (!it) return;
    this.ground?.markPiste(it.rt);
    it.mesh.removeFromParent(); it.mesh.geometry.dispose();
    this._disposeSign(it);
    this.items.delete(id);
    this._coverDirty = this._bridgesDirty = true;
  }

  // ------------------------------------------------------------------ overlaps (junctions, crossings, hairpins)
  /**
   * Where ribbons overlap (two pistes meeting or crossing, or one piste folding over itself in a tight hairpin), the
   * coloured borders must not be drawn across the snow. Every border vertex inside another part of the network gets
   * a mask bit; _paint draws it as snow and _rebuildPoles skips the poles there.
   */
  _refreshCover() {
    this._coverDirty = false;
    this._sheetDirty = true;
    this._rebuildCoverGrid();
    for (const p of this.game.state.pistes) {
      const it = this.items.get(p.id);
      if (!it) continue;
      const old = it.mask;
      this._computeMask(it);
      if (!sameMask(old, it.mask)) this._paint(it, p);
    }
    this._polesDirty = true;
  }

  /** grid cell -> flat list [item, segIndex, ...] of centerline segments whose ribbon may reach the cell */
  _rebuildCoverGrid() {
    const G = new Map();
    for (const it of this.items.values()) {
      const rt = it.rt, P = rt.polyline, r = rt.width / 2 + 1;
      for (let i = 0; i < rt.n - 1; i++) {
        const ax = P[i * 3], az = P[i * 3 + 2], bx = P[i * 3 + 3], bz = P[i * 3 + 5];
        const cx0 = Math.floor((Math.min(ax, bx) - r) / COVER_CELL), cx1 = Math.floor((Math.max(ax, bx) + r) / COVER_CELL);
        const cz0 = Math.floor((Math.min(az, bz) - r) / COVER_CELL), cz1 = Math.floor((Math.max(az, bz) + r) / COVER_CELL);
        for (let cx = cx0; cx <= cx1; cx++) {
          for (let cz = cz0; cz <= cz1; cz++) {
            const key = (cx + 32768) * 65536 + (cz + 32768);
            let L = G.get(key);
            if (!L) G.set(key, L = []);
            L.push(it, i);
          }
        }
      }
    }
    this._coverGrid = G;
  }

  /**
   * Is (x,z) covered by a ribbon? Another piste covers it within its half-width; the piste `self` covers it when the
   * point is closer than `selfLat` (its own lateral offset) to some other part of its centerline (a fold).
   * The square ends of a ribbon are respected (no round cap beyond the first / last sample).
   */
  _covered(x, z, self, selfLat) {
    const G = this._coverGrid;
    if (!G) return false;
    const L = G.get((Math.floor(x / COVER_CELL) + 32768) * 65536 + (Math.floor(z / COVER_CELL) + 32768));
    if (!L) return false;
    for (let j = 0; j < L.length; j += 2) {
      const it = L[j], i = L[j + 1], rt = it.rt, P = rt.polyline;
      const lim = it === self ? selfLat - COVER_SELF_TOL : rt.width / 2 - COVER_OTHER_TOL;
      if (lim <= 0) continue;
      const ax = P[i * 3], az = P[i * 3 + 2], dx = P[i * 3 + 3] - ax, dz = P[i * 3 + 5] - az;
      const l2 = dx * dx + dz * dz;
      let tt = l2 > 1e-9 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
      if ((i === 0 && tt < 0) || (i === rt.n - 2 && tt > 1)) continue;
      tt = tt < 0 ? 0 : tt > 1 ? 1 : tt;
      const ex = x - ax - dx * tt, ez = z - az - dz * tt;
      if (ex * ex + ez * ez < lim * lim) return true;
    }
    return false;
  }

  /** it.mask: Uint8Array(n * 4), 1 = border vertex (columns MASK_K) inside a ribbon; null when nothing is covered */
  _computeMask(it) {
    const rt = it.rt, n = rt.n, P = rt.polyline;
    const lat = ribbonLat(rt.width / 2);
    const m = new Uint8Array(n * 4);
    let any = false;
    for (let i = 0; i < n; i++) {
      const i0 = Math.max(0, i - 1), i1 = Math.min(n - 1, i + 1);
      let tx = P[i1 * 3] - P[i0 * 3], tz = P[i1 * 3 + 2] - P[i0 * 3 + 2];
      const l = Math.hypot(tx, tz) || 1;
      tx /= l; tz /= l;
      for (let s = 0; s < 4; s++) {
        const d = lat[MASK_K[s]];
        if (this._covered(P[i * 3] + tz * d, P[i * 3 + 2] - tx * d, it, Math.abs(d))) { m[i * 4 + s] = 1; any = true; }
      }
    }
    it.mask = any ? m : null;
  }

  /** bottom / top snow of a piste follow its altitudes (weather owns the numbers), then repaint */
  _refreshSnow(p) {
    const w = this.game.weather;
    if (w && w.refreshPiste) { w.refreshPiste(p); this._repaint(p); }
  }

  _repaint(p) {
    const it = this.items.get(p.id);
    if (!it) return;
    this._paint(it, p);
    it.sig = this._sigOf(p);
  }

  // ------------------------------------------------------------------ ribbon
  /** vertex positions of a ribbon laid on the snow surface (4 per quad) */
  _drape(rt, id, pos) {
    const n = rt.n, P = rt.polyline;
    const lat = ribbonLat(rt.width / 2);
    const ring = new Float32Array(n * NVERT * 3);
    for (let i = 0; i < n; i++) {
      const i0 = Math.max(0, i - 1), i1 = Math.min(n - 1, i + 1);
      let tx = P[i1 * 3] - P[i0 * 3], tz = P[i1 * 3 + 2] - P[i0 * 3 + 2];
      const l = Math.hypot(tx, tz) || 1;
      tx /= l; tz /= l;
      const nx = tz, nz = -tx;
      for (let k = 0; k < NVERT; k++) {
        const x = P[i * 3] + nx * lat[k], z = P[i * 3 + 2] + nz * lat[k];
        const o = (i * NVERT + k) * 3;
        ring[o] = x; ring[o + 1] = this.surfaceAt(x, z, id) + SURFACE_LIFT; ring[o + 2] = z;
      }
    }
    let q = 0;
    for (let i = 0; i < n - 1; i++) {
      for (let c = 0; c < NCOL; c++, q++) {
        const a = (i * NVERT + c) * 3, bb = (i * NVERT + c + 1) * 3, cc = ((i + 1) * NVERT + c + 1) * 3, d = ((i + 1) * NVERT + c) * 3;
        const o = q * 12;
        for (let e = 0; e < 3; e++) { pos[o + e] = ring[a + e]; pos[o + 3 + e] = ring[bb + e]; pos[o + 6 + e] = ring[cc + e]; pos[o + 9 + e] = ring[d + e]; }
      }
    }
  }

  _buildRibbon(rt, p) {
    const Q = (rt.n - 1) * NCOL;
    const pos = new Float32Array(Q * 4 * 3);
    const idx = new Uint32Array(Q * 6);
    this._drape(rt, p.id, pos);
    for (let q = 0; q < Q; q++) {
      const v = q * 4, ii = q * 6;
      idx[ii] = v; idx[ii + 1] = v + 1; idx[ii + 2] = v + 2; idx[ii + 3] = v; idx[ii + 4] = v + 2; idx[ii + 5] = v + 3;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(Q * 4 * 3), 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeBoundingSphere();
    geo.computeBoundingBox();
    const mesh = new THREE.Mesh(geo, this._ribbonMat);
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    return mesh;
  }

  _sigOf(p) {
    const ver = this.game.weather ? this.game.weather.snowVersion | 0 : 0;
    const mode = this.game.terrain && this.game.terrain.overlay;
    const ov = mode === 'snow' ? 1 : mode === 'patrol' ? `p${this.game.patrol ? this.game.patrol.coverVersion : 0}` : 0;
    // index 2 must stay the open flag (_refreshTints)
    return `${Math.round((p.quality == null ? 1 : p.quality) * 20)}|${ver}|${p.open === false ? 0 : 1}|${p.groom === false ? 0 : 1}|` +
      `${p.snowmaking ? 1 : 0}|${ov}|${Math.round(p.snowExtra || 0)}|${Math.round(p.snowDepth == null ? 45 : p.snowDepth)}`;
  }

  /**
   * (re)write the vertex colours of a ribbon from the piste state. Snow is read PER SEGMENT: natural snow at the
   * segment altitude + the piste's resort layer (p.snowExtra), so the bottom of a long piste thins first.
   *   deep  -> groomed white corduroy (machine snow: slightly bluish where it is what holds the piste)
   *   < POOR_BELOW_CM -> grey / earthy patches, growing as it thins
   *   < CLOSE_BELOW_CM -> mostly earth with a few snow strips
   *   closed -> greyed; 'snow' overlay -> depth colour scale (same as the terrain legend)
   */
  _paint(it, p) {
    const rt = it.rt, n = rt.n, P = rt.polyline;
    const SY = this.game.weather && this.game.weather.pisteSnowY && P && P.length >= 6 ? this.game.weather.pisteSnowY(rt) : null;
    const col = it.mesh.geometry.attributes.color;
    const arr = col.array;
    const q = Math.max(0, Math.min(1, p.quality == null ? 1 : p.quality));
    const w = this.game.state.weather;
    const extra = Math.max(0, p.snowExtra || 0);
    const overlay = this.game.terrain && this.game.terrain.overlay === 'snow';
    const cover = this.game.terrain && this.game.terrain.overlay === 'patrol' && this.game.patrol ? this.game.patrol : null;
    const open = p.open !== false, groom = p.groom !== false;
    const POOR = PISTE.POOR_BELOW_CM, CLOSE = PISTE.CLOSE_BELOW_CM;
    const dcol = _dc[rt.difficulty] || _dc[0];
    const c = _C.tmp;
    const mask = it.mask, bcol = _C.border, s1 = _C.snowL, s4 = _C.snowR;
    bcol.copy(dcol).lerp(_C.white, 0.12);
    if (!open) bcol.lerp(_C.closed, 0.65);
    it.border = [bcol.r, bcol.g, bcol.b];
    if (this.junctions) this.junctions.stale = true;
    let qd = 0;
    for (let i = 0; i < n - 1; i++) {
      const y = SY ? (SY[i] + SY[i + 1]) * 0.5 : (P[i * 3 + 1] + P[i * 3 + 4]) * 0.5; // altitude + exposure
      const nat = naturalDepthAt(w, y);
      const depth = nat + extra;
      // share of the snow here that the resort made (machine snow / packing): only visible where it matters
      const machine = extra > 0.5 ? Math.min(1, extra / Math.max(1, depth)) * (1 - smooth01((nat - 20) / 50)) : 0;
      // patch amount (0 = clean snow): thin -> grey / earthy patches, very thin -> mostly earth
      let patch = 0;
      if (depth < POOR) patch = depth < CLOSE ? 0.62 + 0.33 * (CLOSE - depth) / CLOSE : 0.12 + 0.45 * (POOR - depth) / (POOR - CLOSE);
      if (overlay) snowOverlayColor(depth, _C.tmp2);
      else if (cover) patrolCoverColor(waitMinutes(cover.responseTime(p.id, rt.cumLen[i])), _C.tmp2);
      for (let k = 1; k < NCOL - 1; k++) {
        const stripe = groom ? ((k & 1) ? 0.965 : 1) : 0.94;
        c.copy(_C.snow);
        if (machine > 0) c.lerp(_C.machine, machine * 0.9);
        c.multiplyScalar(stripe);
        // faint cross bands (corduroy rows) on groomed snow
        if (groom && ((i >> 1) & 1)) c.multiplyScalar(0.99);
        if (q < 1) c.lerp(_C.grey, (1 - q) * 0.55);
        if (patch > 0) {
          const h = hash2(i >> 1, k * 7 + (i >> 4));
          // very thin snow keeps a few strips (packed lines) in the inner columns
          const strip = depth < CLOSE && (k === 2 || k === 3) && ((i >> 3) & 1) === 0;
          if (h < patch && !strip) c.lerp(depth < CLOSE ? _C.mud : (h < patch * 0.5 ? _C.earth : _C.slush), depth < CLOSE ? 0.85 : 0.7);
          else if (depth < POOR) c.lerp(_C.slush, 0.25 * patch);
        }
        if (overlay || cover) c.lerp(_C.tmp2, 0.72);
        if (!open) c.lerp(_C.closed, 0.5);
        if (k === 1) s1.copy(c); else if (k === NCOL - 2) s4.copy(c);
        const o = (qd + k) * 12;
        for (let v = 0; v < 4; v++) { arr[o + v * 3] = c.r; arr[o + v * 3 + 1] = c.g; arr[o + v * 3 + 2] = c.b; }
      }
      // borders: a vertex inside another ribbon (junction, crossing, hairpin fold) takes the snow colour instead
      // quad vertices: (i, k), (i, k+1), (i+1, k+1), (i+1, k)
      for (let side = 0; side < 2; side++) {
        const sc = side ? s4 : s1, slot = side * 2, o = (qd + (side ? NCOL - 1 : 0)) * 12;
        for (let v = 0; v < 4; v++) {
          const ri = v < 2 ? i : i + 1, sk = slot + (v === 1 || v === 2 ? 1 : 0);
          const src = mask && mask[ri * 4 + sk] ? sc : bcol;
          arr[o + v * 3] = src.r; arr[o + v * 3 + 1] = src.g; arr[o + v * 3 + 2] = src.b;
        }
      }
      qd += NCOL;
    }
    col.needsUpdate = true;
  }

  /** cheap periodic check: repaint ribbons whose state signature changed, rebuild poles on open/close */
  _refreshTints(force) {
    let openChanged = false;
    for (const p of this.game.state.pistes) {
      const it = this.items.get(p.id);
      if (!it) continue;
      const sig = this._sigOf(p);
      if (sig !== it.sig || force) {
        if (sig.split('|')[2] !== it.sig.split('|')[2]) openChanged = true;
        this._paint(it, p);
        it.sig = sig;
      }
    }
    if (openChanged) this._polesDirty = true;
  }

  // ------------------------------------------------------------------ terrain edits
  _onTerrain(e) {
    if (!e || e.shaped || !this.items.size) return;
    const gr = Math.hypot(e.w || 0, e.d || 0) / 2 + 40;
    this.ground?.mark(e.x - gr, e.x + gr, e.z - gr, e.z + gr); // the building levelled the ground under them
    const r = Math.hypot(e.w || 0, e.d || 0) / 2 + 6;
    let any = false;
    for (const p of this.game.state.pistes) {
      const it = this.items.get(p.id);
      if (!it) continue;
      const rt = it.rt;
      const m = r + rt.width / 2;
      if (e.x < rt.minX - m || e.x > rt.maxX + m || e.z < rt.minZ - m || e.z > rt.maxZ + m) continue;
      let near = false;
      for (let i = 0; i < rt.n; i += 1) {
        if (Math.hypot(rt.polyline[i * 3] - e.x, rt.polyline[i * 3 + 2] - e.z) < m) { near = true; break; }
      }
      if (!near) continue;
      const prev = rt.difficulty;
      this._buildItem(p);
      this._refreshSnow(p);
      any = true;
      if (this.items.get(p.id).rt.difficulty !== prev) this.game.events.emit('pistes:changed', { id: p.id });
    }
    if (any) this._polesDirty = true;
  }

  // ------------------------------------------------------------------ poles (one InstancedMesh for all pistes)
  _ensurePoles(cap) {
    if (this.poles && cap <= this._poleCap) return;
    if (this.poles) { this.poles.removeFromParent(); this.poles.dispose?.(); }
    this._poleCap = Math.max(cap, 256);
    this.poles = new THREE.InstancedMesh(this._poleGeo, this._poleMat, this._poleCap);
    this.poles.frustumCulled = false;
    this.poles.count = 0;
    this.poles.castShadow = false;
    this.poles.name = 'piste-poles';
    this.poles.setColorAt(0, _C.white);
    this.group.add(this.poles);
  }

  _rebuildPoles() {
    this._polesDirty = false;
    let bound = 0;
    for (const p of this.game.state.pistes) {
      const it = this.items.get(p.id);
      if (it) bound += 2 * Math.ceil(it.rt.length / POLE_SPACING) + 2 + 24;
    }
    this._ensurePoles(Math.ceil(bound * 1.25));
    const S = this._scratch, T = this.game.terrain, mesh = this.poles;
    const pos = { x: 0, y: 0, z: 0 }, dir = { x: 0, y: 0, z: 1 };
    let c = 0;
    const putBorder = (it, x, z, lat, color) => {
      if (!this._covered(x, z, it, lat) && !this.junctions?.covers(x, z, 0.2)) put(x, z, S.q, 1, color);
    };
    const put = (x, z, q, sy, color) => {
      S.p.set(x, this.surfaceAt(x, z) - 0.05, z);
      S.s.set(1, sy, 1);
      S.m4.compose(S.p, q, S.s);
      mesh.setMatrixAt(c, S.m4);
      mesh.setColorAt(c, color);
      c++;
    };
    S.q.identity();
    for (const p of this.game.state.pistes) {
      const it = this.items.get(p.id);
      if (!it) continue;
      const rt = it.rt, hw = rt.width / 2 + 0.35;
      const open = p.open !== false;
      const color = open ? _dc[rt.difficulty] : _C.closed;
      const count = Math.max(1, Math.floor(rt.length / POLE_SPACING));
      for (let k = 0; k <= count; k++) {
        const s = Math.min(rt.length - 1, 2 + (k * (rt.length - 4)) / count);
        this._sampleRt(rt, s, pos, dir);
        const l = Math.hypot(dir.x, dir.z) || 1;
        const nx = dir.z / l, nz = -dir.x / l;
        putBorder(it, pos.x + nx * hw, pos.z + nz * hw, hw, color);
        putBorder(it, pos.x - nx * hw, pos.z - nz * hw, hw, color);
      }
      if (!open) {
        // crossed poles at the start and half-way
        const red = _dc[2];
        for (const s of [8, rt.length * 0.5]) {
          if (s > rt.length - 4 && s !== 8) continue;
          this._sampleRt(rt, s, pos, dir);
          const l = Math.hypot(dir.x, dir.z) || 1;
          const tx = dir.x / l, tz = dir.z / l, nx = tz, nz = -tx;
          S.ax.set(tx, 0, tz);
          for (const off of [-0.55, 0, 0.55]) {
            const x = pos.x + nx * rt.width * 0.5 * off * 1.6, z = pos.z + nz * rt.width * 0.5 * off * 1.6;
            for (const sgn of [-1, 1]) {
              S.q2.setFromAxisAngle(S.ax, sgn * 0.6);
              put(x, z, S.q2, 0.9, red);
            }
          }
        }
      }
    }
    mesh.count = c;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this._rebuildNets();
  }

  /** safety nets: panels every 4 m on both sides of the steep parts of pistes with p.safetyNets */
  _rebuildNets() {
    const want = [];
    for (const p of this.game.state.pistes) {
      if (!p.safetyNets) continue;
      const it = this.items.get(p.id);
      if (!it || !it.rt.windowSlope) continue;
      const rt = it.rt, W = rt.windowSlope, n = rt.n;
      let thr = PATROL.NETS_MIN_SLOPE;
      let steep = 0;
      for (let i = 0; i < n; i++) if (W[i] >= thr) steep++;
      if (steep < 3) { const sorted = Array.from(W).sort((a, b) => b - a); thr = sorted[Math.floor(n / 3)] ?? 0; }
      want.push({ it, thr });
    }
    let total = 0;
    for (const w of want) total += w.it.rt.n + 2;
    if (!want.length) { if (this.nets) this.nets.count = 0; return; }
    if (!this.nets || this._netCap < total) {
      if (this.nets) { this.nets.removeFromParent(); this.nets.dispose?.(); }
      this._netCap = Math.max(256, Math.ceil(total * 1.5));
      this.nets = new THREE.InstancedMesh(this._netGeo, this._netMat, this._netCap);
      this.nets.frustumCulled = false; this.nets.castShadow = false; this.nets.name = 'piste-nets';
      this.group.add(this.nets);
    }
    const S = this._scratch, T = this.game.terrain, mesh = this.nets;
    let c = 0;
    for (const { it, thr } of want) {
      const rt = it.rt, P = rt.polyline, n = rt.n, W = rt.windowSlope, hw = rt.width / 2 + 0.9;
      for (let i = 1; i < n - 1; i += 2) {
        if (W[i] < thr) continue;
        let tx = P[(i + 1) * 3] - P[(i - 1) * 3], tz = P[(i + 1) * 3 + 2] - P[(i - 1) * 3 + 2];
        const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
        for (const sg of [-1, 1]) {
          const x = P[i * 3] + tz * hw * sg, z = P[i * 3 + 2] - tx * hw * sg;
          if (this._covered(x, z, it, hw)) continue;
          if (c >= this._netCap) break;
          // the panel follows the ground along its length: sheared (posts stay vertical), bottom edge from one end's
          // ground height to the other's, sunk a little so a bump in the middle does not show a gap
          const h0 = this.surfaceAt(x - tx * NET_HALF, z - tz * NET_HALF), h1 = this.surfaceAt(x + tx * NET_HALF, z + tz * NET_HALF);
          const k = (h1 - h0) / (2 * NET_HALF);
          S.m4.makeBasis(S.ax.set(tz, 0, -tx), _UP, _netZ.set(tx, k, tz));
          S.m4.setPosition(x, (h0 + h1) / 2 - 0.12, z);
          mesh.setMatrixAt(c++, S.m4);
        }
      }
    }
    mesh.count = c;
    mesh.instanceMatrix.needsUpdate = true;
  }

  // ------------------------------------------------------------------ start sign
  _rebuildSignFor(p) {
    const it = this.items.get(p.id);
    if (!it) return;
    this._disposeSign(it);
    this._buildSign(it, p);
  }

  _disposeSign(it) {
    if (!it.sign) return;
    it.sign.removeFromParent();
    it.sign.traverse((o) => {
      if (o.userData && o.userData.ownMaterial) { o.material.map?.dispose(); o.material.dispose(); }
    });
    it.sign = null;
  }

  _buildSign(it, p) {
    this._disposeSign(it);
    const rt = it.rt;
    const pos = { x: 0, y: 0, z: 0 }, dir = { x: 0, y: 0, z: 1 };
    this._sampleRt(rt, Math.min(3, rt.length), pos, dir);
    const l = Math.hypot(dir.x, dir.z) || 1;
    const tx = dir.x / l, tz = dir.z / l;
    const off = rt.width / 2 + 2.2;
    const x = pos.x + tz * off, z = pos.z - tx * off;
    const grp = new THREE.Group();
    grp.position.set(x, this.game.terrain.heightAt(x, z), z);
    grp.rotation.y = Math.atan2(tx, tz);
    const post = new THREE.Mesh(this._postGeo, this._woodMat);
    grp.add(post);
    // name board (canvas texture)
    const cv = document.createElement('canvas');
    cv.width = 256; cv.height = 72;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#f6f8fc'; ctx.fillRect(0, 0, 256, 72);
    ctx.strokeStyle = DIFF_COLORS[rt.difficulty] || '#888'; ctx.lineWidth = 8; ctx.strokeRect(4, 4, 248, 64);
    ctx.fillStyle = '#2c3556';
    let fs = 30;
    ctx.font = `800 ${fs}px Nunito, system-ui, sans-serif`;
    while (ctx.measureText(p.name).width > 226 && fs > 12) { fs -= 2; ctx.font = `800 ${fs}px Nunito, system-ui, sans-serif`; }
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(p.name, 128, 38);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    const mat = new THREE.MeshLambertMaterial({ map: tex, side: THREE.DoubleSide });
    const board = new THREE.Mesh(this._boardGeo, mat);
    board.position.set(0, 3.6, 0.16);
    board.userData.ownMaterial = true;
    grp.add(board);
    const disc = new THREE.Mesh(this._discGeo, this._discMats[rt.difficulty] || this._discMats[0]);
    disc.position.set(0, 5.35, 0);
    grp.add(disc);
    this.group.add(grp);
    it.sign = grp;
  }
}
