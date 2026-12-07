// Road of the real-terrain maps (game.road; null on the hand-made maps). Purely scenic + placement rules:
//  - asphalt ribbon (dashed centre line, snow poles along the switchbacks) draped on the road bed that
//    src/world/roads.js carved into the terrain (terrain.road: valley road + access road to the start village);
//  - a few dozen instanced low-poly cars driving in real time (paused with the game): through traffic along the
//    valley, and cars driving up the hairpins to the village, parking there a while, then driving back down.
//    Headlights / tail lights at night (glowValue of the shared building glow);
//  - covered galleries where a piste crosses the road (the piste "passes over" it; visual only, no rule, no cost);
//  - tunnels (terrain.road.tunnels, from src/world/roads.js: short humps the road cannot climb within its grade):
//    two portals, no ribbon inside, cars hidden like in a gallery, no placement rule over them;
//  - queries for the placement rules: distanceTo(x, z) (parking: near the road) and hitsRect(...) (nothing on it).
import * as THREE from 'three';
import { ROAD_HALF } from '../world/roads.js';
import { glowValue, updateGlow } from './meshes.js';
import { mulberry32 } from '../core/rng.js';

const LIFT = 0.22;          // ribbon height above the ground (+ polygon offset)
const LANE = 1.8;           // lane offset from the centre line (right-hand traffic)
const N_THROUGH = 14;       // valley through traffic
const N_VILLAGE = 10;       // cars going up to the village
const MAX_PARKED = 6;       // parking slots beside the end of the access road
const GALLERY_H = 5.4;      // gallery clearance (m)

const COLORS = ['#e05a5a', '#4a86e8', '#f4f7fb', '#ecc96a', '#6cc3c4', '#5c6170', '#e7a0c0', '#9ccfb4', '#f08a4b', '#c4c6d6'];

// ------------------------------------------------------------------------------------------- tiny geometry helper
class Geo {
  constructor() { this.p = []; this.c = []; }
  tri(a, b, c, col) { this.p.push(...a, ...b, ...c); for (let i = 0; i < 3; i++) this.c.push(col.r, col.g, col.b); }
  quad(a, b, c, d, col) { this.tri(a, b, c, col); this.tri(a, c, d, col); }
  box(x0, y0, z0, x1, y1, z1, col, top = col) {
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], col);
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], col);
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], col);
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], col);
    this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], top);
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.computeVertexNormals();
    return g;
  }
}
const col = (h) => new THREE.Color(h);

/** car body (front = +z, white body tinted per instance, darker glass) */
function carGeometry() {
  const g = new Geo(), body = col('#ffffff'), glass = col('#55607a'), dark = col('#3a3846');
  g.box(-0.95, 0.3, -2.2, 0.95, 1.0, 2.2, body);
  g.box(-0.85, 1.0, -1.25, 0.85, 1.55, 0.75, glass, body);
  for (const x of [-0.97, 0.62]) for (const z of [-1.5, 1.2]) g.box(x, 0, z, x + 0.35, 0.55, z + 0.62, dark);
  return g.build();
}

/** headlights (front, warm white) + tail lights (rear, red) */
function lightGeometry() {
  const g = new Geo(), w = col('#fff4d6'), r = col('#ff4a3a');
  for (const x of [-0.75, 0.45]) {
    g.box(x, 0.62, 2.2, x + 0.3, 0.86, 2.26, w);
    g.box(x, 0.62, -2.26, x + 0.3, 0.86, -2.2, r);
  }
  return g.build();
}

/** headlight beam on the road ahead (additive, faded) */
function beamGeometry() {
  const g = new THREE.BufferGeometry();
  const p = [-0.9, 0.08, 2.3, 0.9, 0.08, 2.3, 3.2, 0.08, 16, -3.2, 0.08, 16];
  const a = [1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0];
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(a, 3));
  g.setIndex([0, 2, 1, 0, 3, 2]);
  return g;
}

// ------------------------------------------------------------------------------------------- path helper
/** a path [[x, z, y], ...] with cumulative lengths and a speed limit per point (curvature) */
function makePath(pts) {
  const n = pts.length, cum = new Float32Array(n), vmax = new Float32Array(n);
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 2)], b = pts[i], c = pts[Math.min(n - 1, i + 2)];
    const h1 = Math.atan2(b[1] - a[1], b[0] - a[0]), h2 = Math.atan2(c[1] - b[1], c[0] - b[0]);
    let d = Math.abs(h2 - h1); if (d > Math.PI) d = 2 * Math.PI - d;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) + Math.hypot(c[0] - b[0], c[1] - b[1]);
    const R = d > 1e-3 ? len / d : 1e4;
    vmax[i] = Math.max(4.5, Math.min(16, Math.sqrt(R * 2.2)));
  }
  // look-ahead: brake before the hairpins
  for (let i = n - 2; i >= 0; i--) vmax[i] = Math.min(vmax[i], vmax[i + 1] + (cum[i + 1] - cum[i]) * 0.35);
  return { pts, cum, vmax, length: cum[n - 1] };
}

export class RoadSystem {
  constructor(game) {
    this.game = game;
    this.group = new THREE.Group();
    this.group.name = 'road';
    this.enabled = false;
    this.valley = null;   // [[x, z, y]] (terrain.road)
    this.access = null;
    this.hairpins = 0;
    this.length = 0;      // total road length (m)
    this.cars = [];
    this._offs = [];
    this._galleryDirty = true;
    this._galleries = [];
    this._tunnels = [];   // {P, s0, s1, i0, i1}: arc-length interval of a tunnel on the valley / access path
  }

  // ------------------------------------------------------------------ lifecycle
  init() {
    const g = this.game, r = g.terrain.road;
    if (!r || !r.valley || r.valley.length < 2) return;
    this.enabled = true;
    this.valley = r.valley;
    this.access = r.access;
    this.junction = r.junction;
    this.deadEnd = !!r.deadEnd;
    this.hairpins = r.hairpins | 0;
    this._tunnels = (r.tunnels || []).map((t) => {
      const P = t.path === 'access' ? this.access : this.valley;
      let s0 = 0, s1 = 0, cum = 0;
      for (let i = 0; i < t.i1; i++) { if (i === t.i0) s0 = cum; cum += Math.hypot(P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1]); }
      s1 = cum;
      return { P, s0, s1, i0: t.i0, i1: t.i1 };
    }).filter((t) => t.P);
    this._segs = [];
    for (const P of [this.valley, this.access]) {
      if (!P) continue;
      for (let i = 0; i < P.length - 1; i++) if (!this._inTunnelSeg(P, i)) this._segs.push([P[i][0], P[i][1], P[i + 1][0], P[i + 1][1]]);
    }
    this.length = this._segs.reduce((a, s) => a + Math.hypot(s[2] - s[0], s[3] - s[1]), 0);
    g.scene.add(this.group);
    this._buildRibbon();
    this._buildTunnels();
    this._buildCars();
    this._offs.push(g.events.on('pistes:changed', () => { this._galleryDirty = true; }));
    this._offs.push(g.events.on('terrain:changed', () => { this._buildRibbon(); this._galleryDirty = true; }));
  }

  rebuildFromState() { this._galleryDirty = true; }

  dispose() {
    for (const off of this._offs) off?.();
    this._offs.length = 0;
    this.group.removeFromParent();
    this.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
    this.group.clear();
  }

  // ------------------------------------------------------------------ queries
  /** horizontal distance (m) from (x, z) to the road centre line (Infinity without a road) */
  distanceTo(x, z) {
    if (!this.enabled) return Infinity;
    let best = Infinity;
    for (const s of this._segs) {
      const dx = s[2] - s[0], dz = s[3] - s[1], l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - s[0]) * dx + (z - s[1]) * dz) / l2));
      const d = Math.hypot(x - s[0] - dx * t, z - s[1] - dz * t);
      if (d < best) best = d;
    }
    return best;
  }

  /**
   * true when the rectangle (centre x,z, half sizes hw x hd, rotation rot as in buildings.js) overlaps the road
   * (asphalt + `margin` m)
   */
  hitsRect(x, z, rot, hw, hd, margin = 1.5) {
    if (!this.enabled) return false;
    const cs = Math.cos(rot), sn = Math.sin(rot), R = Math.hypot(hw, hd) + ROAD_HALF + margin + 10;
    const ex = hw + ROAD_HALF + margin, ez = hd + ROAD_HALF + margin;
    for (const s of this._segs) {
      const mx = (s[0] + s[2]) / 2 - x, mz = (s[1] + s[3]) / 2 - z;
      if (mx * mx + mz * mz > R * R) continue;
      const L = Math.hypot(s[2] - s[0], s[3] - s[1]), k = Math.max(1, Math.ceil(L / 1.5));
      for (let j = 0; j <= k; j++) {
        const px = s[0] + ((s[2] - s[0]) * j) / k - x, pz = s[1] + ((s[3] - s[1]) * j) / k - z;
        const lx = px * cs - pz * sn, lz = px * sn + pz * cs;
        if (Math.abs(lx) <= ex && Math.abs(lz) <= ez) return true;
      }
    }
    return false;
  }

  /** true when segment i -> i+1 of path P runs inside a tunnel */
  _inTunnelSeg(P, i) {
    for (const t of this._tunnels) if (t.P === P && i >= t.i0 && i < t.i1) return true;
    return false;
  }

  // ------------------------------------------------------------------ ribbon
  _y(x, z, y) { return Math.max(y, this.game.terrain.heightAt(x, z)) + LIFT; }

  _buildRibbon() {
    if (this.ribbon) { this.ribbon.geometry.dispose(); this.group.remove(this.ribbon); }
    const geo = new Geo(), asphalt = col('#7d8193'), shoulder = col('#a3a7b8'), line = col('#f4f7fb');
    const pole = col('#f08a4b'), poleTop = col('#f4f7fb');
    const strip = (P, withPoles) => {
      const n = P.length;
      const L = [], Rr = [], C = [];
      for (let i = 0; i < n; i++) {
        const a = P[Math.max(0, i - 1)], b = P[Math.min(n - 1, i + 1)];
        let dx = b[0] - a[0], dz = b[1] - a[1];
        const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
        const rx = -dz, rz = dx, x = P[i][0], z = P[i][1], y = P[i][2];
        L.push([x - rx * ROAD_HALF, this._y(x - rx * ROAD_HALF, z - rz * ROAD_HALF, y), z - rz * ROAD_HALF, rx, rz]);
        Rr.push([x + rx * ROAD_HALF, this._y(x + rx * ROAD_HALF, z + rz * ROAD_HALF, y), z + rz * ROAD_HALF, rx, rz]);
        C.push([x, this._y(x, z, y), z, rx, rz]);
      }
      let acc = 0;
      for (let i = 0; i < n - 1; i++) {
        if (this._inTunnelSeg(P, i)) continue; // under the ground
        const l0 = L[i], l1 = L[i + 1], r0 = Rr[i], r1 = Rr[i + 1], c0 = C[i], c1 = C[i + 1];
        // asphalt: two halves (left, right of the centre) so the ribbon follows the crown of the bed
        geo.quad([l0[0], l0[1], l0[2]], [c0[0], c0[1], c0[2]], [c1[0], c1[1], c1[2]], [l1[0], l1[1], l1[2]], asphalt);
        geo.quad([c0[0], c0[1], c0[2]], [r0[0], r0[1], r0[2]], [r1[0], r1[1], r1[2]], [c1[0], c1[1], c1[2]], asphalt);
        // gravel shoulders (0.8 m)
        for (const [E0, E1, sgn] of [[l0, l1, -1], [r0, r1, 1]]) {
          const o0 = [E0[0] + E0[3] * 0.8 * sgn, E0[1] - 0.05, E0[2] + E0[4] * 0.8 * sgn], o1 = [E1[0] + E1[3] * 0.8 * sgn, E1[1] - 0.05, E1[2] + E1[4] * 0.8 * sgn];
          if (sgn < 0) geo.quad(o0, [E0[0], E0[1], E0[2]], [E1[0], E1[1], E1[2]], o1, shoulder);
          else geo.quad([E0[0], E0[1], E0[2]], o0, o1, [E1[0], E1[1], E1[2]], shoulder);
        }
        // dashed centre line (every other 8 m step)
        if (i % 2 === 0) {
          const w = 0.12, y0 = c0[1] + 0.03, y1 = c1[1] + 0.03;
          geo.quad([c0[0] - c0[3] * w, y0, c0[2] - c0[4] * w], [c0[0] + c0[3] * w, y0, c0[2] + c0[4] * w],
            [c1[0] + c1[3] * w, y1, c1[2] + c1[4] * w], [c1[0] - c1[3] * w, y1, c1[2] - c1[4] * w], line);
        }
        // snow poles every ~32 m on both sides of the mountain road
        acc += Math.hypot(c1[0] - c0[0], c1[2] - c0[2]);
        if (withPoles && acc >= 32) {
          acc = 0;
          for (const [E, sgn] of [[l0, -1], [r0, 1]]) {
            const px = E[0] + E[3] * 1.3 * sgn, pz = E[2] + E[4] * 1.3 * sgn, py = E[1] - 0.2;
            geo.box(px - 0.06, py, pz - 0.06, px + 0.06, py + 1.6, pz + 0.06, pole, pole);
            geo.box(px - 0.065, py + 1.6, pz - 0.065, px + 0.065, py + 2.0, pz + 0.065, poleTop, pole);
          }
        }
      }
    };
    strip(this.valley, false);
    if (this.access) strip(this.access, true);
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    this.ribbon = new THREE.Mesh(geo.build(), mat);
    this.ribbon.name = 'roadRibbon';
    this.ribbon.receiveShadow = true;
    this.group.add(this.ribbon);
  }

  // ------------------------------------------------------------------ galleries (piste over the road)
  _buildGalleries() {
    this._galleryDirty = false;
    if (this.gallery) { this.gallery.geometry.dispose(); this.group.remove(this.gallery); this.gallery = null; }
    const g = this.game, st = g.state;
    const hits = []; // {P, s0, s1}
    const paths = [this.valley, this.access].filter(Boolean);
    for (const p of st.pistes || []) {
      const rt = g.pistes && g.pistes.getRuntime ? g.pistes.getRuntime(p.id) : null;
      const A = rt && rt.polyline;
      if (!A || A.length < 6) continue;
      const half = (p.width || 20) / 2;
      for (const P of paths) {
        let cum = 0;
        for (let i = 0; i < P.length - 1; i++) {
          const ax = P[i][0], az = P[i][1], bx = P[i + 1][0], bz = P[i + 1][1];
          const L = Math.hypot(bx - ax, bz - az);
          for (let k = 0; k + 5 < A.length; k += 3) {
            const cx = A[k], cz = A[k + 2], dx = A[k + 3], dz = A[k + 5];
            const den = (bx - ax) * (dz - cz) - (bz - az) * (dx - cx);
            if (Math.abs(den) < 1e-9) continue;
            const t = ((cx - ax) * (dz - cz) - (cz - az) * (dx - cx)) / den;
            const u = ((cx - ax) * (bz - az) - (cz - az) * (bx - ax)) / den;
            if (t < 0 || t > 1 || u < 0 || u > 1) continue;
            const sinA = Math.abs(den) / (L * Math.hypot(dx - cx, dz - cz) || 1);
            const halfLen = Math.min(45, (half + 3) / Math.max(0.35, sinA));
            const sc = cum + t * L;
            if (this._tunnels.some((tn) => tn.P === P && sc > tn.s0 - 4 && sc < tn.s1 + 4)) continue; // over a tunnel
            hits.push({ P, s0: sc - halfLen, s1: sc + halfLen });
          }
          cum += L;
        }
      }
    }
    // merge overlapping intervals per path
    const merged = [];
    for (const P of paths) {
      const hs = hits.filter((h) => h.P === P).sort((a, b) => a.s0 - b.s0);
      for (const h of hs) {
        const last = merged[merged.length - 1];
        if (last && last.P === P && h.s0 <= last.s1 + 6) last.s1 = Math.max(last.s1, h.s1);
        else merged.push({ ...h });
      }
    }
    this._galleries = merged;
    if (!merged.length) return;
    const geo = new Geo(), concrete = col('#c4c6d6'), concreteDark = col('#9a9cb0'), snow = col('#f4f7fb'), hole = col('#2c2a38');
    for (const m of merged) {
      const pts = [];
      const P = m.P;
      let cum = 0;
      for (let i = 0; i < P.length - 1; i++) {
        const L = Math.hypot(P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1]);
        for (let s = Math.max(m.s0, cum); s <= Math.min(m.s1, cum + L) + 1e-6; s += 4) {
          const f = (s - cum) / (L || 1);
          pts.push([P[i][0] + (P[i + 1][0] - P[i][0]) * f, P[i][1] + (P[i + 1][1] - P[i][1]) * f, P[i][2] + (P[i + 1][2] - P[i][2]) * f]);
        }
        cum += L;
      }
      if (pts.length < 2) continue;
      // cross-section (lateral u, height v): walls + roof + snow mound; frames at both portals
      const W = ROAD_HALF + 1.6, H = GALLERY_H;
      const frames = pts.map((q, i) => {
        const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
        let dx = b[0] - a[0], dz = b[1] - a[1];
        const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
        const y = this._y(q[0], q[1], q[2]) - 0.3;
        const at = (u, v) => [q[0] - dz * u, y + v, q[1] + dx * u];
        return { at, dx, dz };
      });
      for (let i = 0; i < frames.length - 1; i++) {
        const a = frames[i].at, b = frames[i + 1].at;
        geo.quad(a(-W, -0.6), a(-W, H), b(-W, H), b(-W, -0.6), concrete);       // left wall
        geo.quad(b(W, -0.6), b(W, H), a(W, H), a(W, -0.6), concrete);           // right wall
        geo.quad(a(-W - 0.4, H), a(W + 0.4, H), b(W + 0.4, H), b(-W - 0.4, H), concreteDark); // roof slab
        // snow on top (the piste passes over), slightly mounded
        geo.quad(a(-W - 0.4, H + 0.05), a(-W * 0.4, H + 0.9), b(-W * 0.4, H + 0.9), b(-W - 0.4, H + 0.05), snow);
        geo.quad(a(-W * 0.4, H + 0.9), a(W * 0.4, H + 0.9), b(W * 0.4, H + 0.9), b(-W * 0.4, H + 0.9), snow);
        geo.quad(a(W * 0.4, H + 0.9), a(W + 0.4, H + 0.05), b(W + 0.4, H + 0.05), b(W * 0.4, H + 0.9), snow);
      }
      for (const [k, back] of [[0, 1], [frames.length - 1, frames.length - 2]]) {
        const f = frames[k].at, inner = frames[back].at;
        // portal frame (concrete ring around the opening) + dark interior plane a few metres in
        geo.quad(f(-W - 0.7, -0.6), f(-W, -0.6), f(-W, H + 0.5), f(-W - 0.7, H + 0.5), concrete);
        geo.quad(f(W, -0.6), f(W + 0.7, -0.6), f(W + 0.7, H + 0.5), f(W, H + 0.5), concrete);
        geo.quad(f(-W - 0.7, H - 0.6), f(W + 0.7, H - 0.6), f(W + 0.7, H + 0.5), f(-W - 0.7, H + 0.5), concrete);
        geo.quad(inner(-W, -0.6), inner(W, -0.6), inner(W, H - 0.6), inner(-W, H - 0.6), hole);
      }
    }
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide });
    this.gallery = new THREE.Mesh(geo.build(), mat);
    this.gallery.name = 'roadGalleries';
    this.gallery.castShadow = true;
    this.group.add(this.gallery);
  }

  // ------------------------------------------------------------------ tunnels (built once: they never change)
  _buildTunnels() {
    if (!this._tunnels.length) return;
    const geo = new Geo(), concrete = col('#c4c6d6'), concreteDark = col('#9a9cb0'), hole = col('#2c2a38');
    const W = ROAD_HALF + 1.6, H = GALLERY_H;
    for (const t of this._tunnels) {
      const P = t.P;
      for (const [k, inward] of [[t.i0, 1], [t.i1, -1]]) {
        const q = P[k], q2 = P[Math.max(0, Math.min(P.length - 1, k + inward))];
        let dx = q2[0] - q[0], dz = q2[1] - q[1];
        const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
        const y = q[2] + LIFT - 0.3;
        const at = (u, v, w = 0) => [q[0] - dz * u + dx * w, y + v, q[1] + dx * u + dz * w];
        // headwall set into the slope (piers + lintel around the opening), a short hood, dark interior
        geo.quad(at(-W - 2.6, -1.2), at(-W, -1.2), at(-W, H + 2.2), at(-W - 2.6, H + 2.2), concrete);
        geo.quad(at(W, -1.2), at(W + 2.6, -1.2), at(W + 2.6, H + 2.2), at(W, H + 2.2), concrete);
        geo.quad(at(-W, H), at(W, H), at(W, H + 2.2), at(-W, H + 2.2), concrete);
        geo.quad(at(-W - 2.8, H + 2.2), at(W + 2.8, H + 2.2), at(W + 2.8, H + 2.2, 3), at(-W - 2.8, H + 2.2, 3), concreteDark);
        geo.quad(at(-W, -0.6, 3), at(W, -0.6, 3), at(W, H, 3), at(-W, H, 3), hole);
        geo.quad(at(-W, -0.6, 0), at(-W, H, 0), at(-W, H, 3), at(-W, -0.6, 3), concreteDark);
        geo.quad(at(W, -0.6, 3), at(W, H, 3), at(W, H, 0), at(W, -0.6, 0), concreteDark);
        geo.quad(at(-W, H, 0), at(W, H, 0), at(W, H, 3), at(-W, H, 3), concreteDark);
      }
    }
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide });
    this.tunnelMesh = new THREE.Mesh(geo.build(), mat);
    this.tunnelMesh.name = 'roadTunnels';
    this.tunnelMesh.castShadow = true;
    this.group.add(this.tunnelMesh);
  }

  // ------------------------------------------------------------------ cars
  _buildCars() {
    const rnd = mulberry32(((this.game.map.seed | 0) * 131 + 17) >>> 0);
    const V = this.valley, A = this.access, j = this.junction;
    const yv = (p) => [p[0], p[1], this._y(p[0], p[1], p[2])];
    const valleyF = makePath(V.map(yv)), valleyB = makePath(V.slice().reverse().map(yv));
    this.paths = { valleyF, valleyB };
    if (A && j >= 0) {
      const accY = A.map(yv);
      // up from either valley end, and back down to either end
      this.paths.upF = makePath([...V.slice(0, j).map(yv), ...accY]);
      this.paths.upB = makePath([...V.slice(j + 1).reverse().map(yv), ...accY]);
      this.paths.downF = makePath([...accY.slice().reverse(), ...V.slice(j + 1).map(yv)]);
      this.paths.downB = makePath([...accY.slice().reverse(), ...V.slice(0, j).reverse().map(yv)]);
      // parking slots beside the road end (the village)
      const e = A[A.length - 1], e0 = A[Math.max(0, A.length - 3)];
      let dx = e[0] - e0[0], dz = e[1] - e0[1];
      const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
      this.slots = [];
      for (let k = 0; k < MAX_PARKED; k++) {
        const side = k % 2 ? 1 : -1, back = 4 + Math.floor(k / 2) * 3.2;
        const x = e[0] - dx * back - dz * side * (ROAD_HALF + 3.2), z = e[1] - dz * back + dx * side * (ROAD_HALF + 3.2);
        this.slots.push({ x, z, y: this.game.terrain.heightAt(x, z), hx: -dz * side, hz: dx * side, used: false });
      }
    }
    const count = N_THROUGH + (this.paths.upF ? N_VILLAGE : 0);
    const carGeo = carGeometry();
    const carMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    this.carMesh = new THREE.InstancedMesh(carGeo, carMat, count);
    this.carMesh.name = 'roadCars';
    this.carMesh.castShadow = true;
    this.carMesh.frustumCulled = false;
    this.lightMesh = new THREE.InstancedMesh(lightGeometry(), new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true }), count);
    this.lightMesh.frustumCulled = false;
    this.beamMesh = new THREE.InstancedMesh(beamGeometry(), new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, color: '#ffe2a8',
    }), count);
    this.beamMesh.frustumCulled = false;
    for (const m of [this.carMesh, this.lightMesh, this.beamMesh]) { m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.group.add(m); }
    const c = new THREE.Color();
    for (let i = 0; i < count; i++) {
      c.set(COLORS[Math.floor(rnd() * COLORS.length)]);
      this.carMesh.setColorAt(i, c);
      const village = i >= N_THROUGH;
      const car = { i, village, path: null, s: 0, v: 0, vCruise: 11 + rnd() * 5, wait: 0, parked: null, hidden: true, rnd };
      if (village) {
        // spread along the up / down paths so the hairpins have traffic right away
        car.path = rnd() < 0.5 ? (rnd() < 0.5 ? this.paths.upF : this.paths.upB) : (rnd() < 0.5 ? this.paths.downF : this.paths.downB);
        car.s = rnd() * car.path.length;
      } else {
        car.path = rnd() < 0.5 ? valleyF : valleyB;
        car.s = rnd() * car.path.length;
      }
      car.hidden = false;
      this.cars.push(car);
    }
    this.carMesh.instanceColor.needsUpdate = true;
    this._m = new THREE.Matrix4(); this._f = new THREE.Vector3(); this._u = new THREE.Vector3(); this._r = new THREE.Vector3();
    this._p = new THREE.Vector3(); this._zero = new THREE.Matrix4().makeScale(0, 0, 0);
  }

  _respawn(car) {
    const r = car.rnd, P = this.paths;
    if (car.village && P.upF) {
      if (car.parked) {
        // leave the village: back down to a valley end
        car.parked.used = false; car.parked = null;
        car.path = r() < 0.5 ? P.downF : P.downB;
      } else car.path = r() < 0.5 ? P.upF : P.upB;
    } else car.path = car.path === P.valleyF ? P.valleyB : P.valleyF;
    car.s = 0; car.v = 4;
    car.hidden = false;
  }

  _arrive(car) {
    const P = this.paths;
    if (car.village && (car.path === P.upF || car.path === P.upB)) {
      const slot = this.slots && this.slots.find((s) => !s.used);
      if (slot) { slot.used = true; car.parked = slot; car.wait = 20 + car.rnd() * 40; car.hidden = false; return; }
      car.parked = { used: true }; // no free slot: turn around right away
      car.wait = 1;
      car.hidden = true;
      return;
    }
    // left the map at a valley end: re-enter later. Dead-end valley road (terrain.road.deadEnd: the valley head is
    // inside the map): the far end is a hamlet, the car turns around there after a short stop
    car.hidden = true;
    car.wait = this.deadEnd && car.path === P.valleyF ? 2 + car.rnd() * 6 : 3 + car.rnd() * 25;
  }

  // ------------------------------------------------------------------ per frame
  tick(dt) {
    if (!this.enabled) return;
    if (this._galleryDirty) this._buildGalleries();
    const g = this.game, run = g.clock && g.clock.paused ? 0 : dt;
    const glow = g.time != null ? updateGlow(g, dt) : glowValue();
    const night = glow > 0.04;
    this.lightMesh.visible = night;
    this.beamMesh.visible = night;
    this.lightMesh.material.opacity = Math.min(1, glow * 1.6);
    this.beamMesh.material.opacity = glow * 0.35;
    const M = this._m, f = this._f, u = this._u, r = this._r, p = this._p;
    for (const car of this.cars) {
      if (car.wait > 0) {
        car.wait -= run;
        if (car.wait <= 0) this._respawn(car);
      } else if (run > 0) {
        const P = car.path;
        const k = this._index(P, car.s);
        const vt = Math.min(car.vCruise, P.vmax[k]);
        car.v += Math.max(-6 * run, Math.min(3 * run, vt - car.v));
        car.s += car.v * run;
        if (car.s >= P.length) this._arrive(car);
      }
      let visible = !car.hidden;
      if (visible && car.parked && car.parked.x != null && car.wait > 0) {
        const sl = car.parked;
        p.set(sl.x, sl.y + 0.05, sl.z);
        f.set(sl.hx, 0, sl.hz).normalize();
        u.set(0, 1, 0);
      } else if (visible) {
        const P = car.path, s = Math.min(car.s, P.length - 0.01);
        const k = this._index(P, s), a = P.pts[k], b = P.pts[k + 1] || a;
        const L = P.cum[k + 1] - P.cum[k] || 1, t = (s - P.cum[k]) / L;
        const dx = b[0] - a[0], dz = b[1] - a[1], dy = b[2] - a[2];
        f.set(dx, dy, dz).normalize();
        const hl = Math.hypot(dx, dz) || 1;
        const x = a[0] + dx * t - (dz / hl) * LANE, z = a[1] + dz * t + (dx / hl) * LANE;
        p.set(x, a[2] + dy * t, z);
        u.set(0, 1, 0);
        // inside a gallery: hidden (cars drive "under" the piste)
        if (this._inGallery(P, car, s)) visible = false;
      }
      if (!visible) {
        this.carMesh.setMatrixAt(car.i, this._zero); this.lightMesh.setMatrixAt(car.i, this._zero); this.beamMesh.setMatrixAt(car.i, this._zero);
        continue;
      }
      r.crossVectors(u, f).normalize();
      u.crossVectors(f, r).normalize();
      M.makeBasis(r, u, f).setPosition(p);
      const parked = car.parked && car.wait > 0;
      this.carMesh.setMatrixAt(car.i, M);
      this.lightMesh.setMatrixAt(car.i, parked ? this._zero : M);
      this.beamMesh.setMatrixAt(car.i, parked ? this._zero : M);
    }
    this.carMesh.instanceMatrix.needsUpdate = true;
    this.lightMesh.instanceMatrix.needsUpdate = true;
    this.beamMesh.instanceMatrix.needsUpdate = true;
  }

  /** segment index of arc length s on path P (binary search) */
  _index(P, s) {
    const C = P.cum;
    let lo = 0, hi = C.length - 1;
    if (s <= 0) return 0;
    if (s >= C[hi]) return hi - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (C[m] <= s) lo = m; else hi = m; }
    return lo;
  }

  /** true when the car (at arc length s of its path) is inside a gallery or a tunnel */
  _inGallery(P, car, s) {
    if (!this._galleries.length && !this._tunnels.length) return false;
    const k = this._index(P, s), q = P.pts[k];
    for (const gal of this._galleries.concat(this._tunnels)) {
      if (!gal.box) {
        // lazy bounding box (+ the polyline points) of the gallery
        const pts = [];
        let cum = 0;
        for (let i = 0; i < gal.P.length - 1; i++) {
          const L = Math.hypot(gal.P[i + 1][0] - gal.P[i][0], gal.P[i + 1][1] - gal.P[i][1]);
          if (cum + L >= gal.s0 + 4 && cum <= gal.s1 - 4) pts.push(gal.P[i]);
          cum += L;
        }
        gal.pts = pts;
        gal.box = true;
      }
      for (const g2 of gal.pts) if (Math.abs(g2[0] - q[0]) < 6 && Math.abs(g2[1] - q[1]) < 6) return true;
    }
    return false;
  }
}
