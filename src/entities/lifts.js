// Lifts: validation, construction, queues/boarding, procedural low-poly visuals, instanced carriers.
// Contract: docs/ARCHITECTURE.md "Lifts" + amendments (per-frame hook is tick(dt, simDt)).
//
// Skier-facing API (see also the JSDoc on each method):
//   enqueue(liftId, skier) / dequeue(liftId, skier) / queueSpot(liftId, index, out) / queueIndex(liftId, skier)
//   -> every `interval` sim-seconds up to `seats` skiers are shifted from the queue and
//      game.skiers.onBoard(skier, liftId) is called; fields set on the skier:
//        queueEnterTime, waitTime, rideLiftId, rideStart, rideTime, rideSeat
//   positionAt(liftId, d, out, seat) places a rider; d = (simTime - rideStart) * speed, i.e. d/length = elapsed/rideTime.
// Riding DOWN (LIFTS[type].download, graph 'down' edges): a second line at the top station (enqueueDown / dequeueDown /
//   downQueueSpot / downQueueIndex), boarded on the descending carriers (same cadence and seats as the up line) ->
//   game.skiers.onBoardDown(skier, liftId); positionAt(liftId, d, out, seat, true) places a rider on the down track
//   (d from the BOTTOM, decreasing), downExitSpot() = where he lands beside the bottom station. Counted in ridesDown.
import * as THREE from 'three';
import { LIFTS, LIFT_ORDER, LIFT_TREE_CORRIDOR, PISTE, BUILDINGS, QUEUE, CHOICE, TIME, DEMAND, TRAVEL } from '../config/balance.js';
import { t, hasKey } from '../core/i18n.js';
import { dayLiftStats } from '../core/state.js';
import { ensureUndo } from '../core/undo.js';
import { fmtMoney } from '../ui/dom.js';
import { liftBottomLink, pistesServedAt } from './networkMarkers.js';
import { computeLiftProfile, interpProfile, GROUND_CABLE } from './liftProfile.js';
import { Celebrations, easeOutBack, POP_TIME } from './celebrations.js'; // F2 juice

// ------------------------------------------------------------------ constants
// (profile constants — sampling step, clearance, tower heights, sag, ground-lift tolerances — live in liftProfile.js)
const SEAT_W = 0.78;       // lateral spacing between seats (m)
const MAP_MARGIN = 3;
import { dispM } from '../world/altitude.js';
import { allocId } from '../core/state.js';
const STATION_PISTE_R = 10;     // a piste may not come closer than this to a station (centre to centre)
const CONNECT_R = 14;           // a piste end / lift station closer than this counts as an intentional connection
// saturation warning: QUEUE.SAT_WAIT (estimated wait, s-sim) held for QUEUE.SAT_TIME s-sim (config/balance.js)
const MIN_PER_S = (TIME.DAY_END_MIN - TIME.DAY_START_MIN) / TIME.DAY_SECONDS; // game minutes per sim second
const OPEN_SECONDS = (TIME.LAST_RIDE_MIN - TIME.LIFTS_OPEN_MIN) / MIN_PER_S; // boarding window per day (s-sim)

const PALETTE = [0xe05a5a, 0x4a86e8, 0xf0a04a, 0x5cb85c, 0xb07cd6, 0xe8c84a, 0x4fb8c4, 0xe879a6];
const C = {
  wood: 0xb07a52, woodDark: 0x8a5d3c, concrete: 0xb9bfd0, metal: 0xa7a9bf, dark: 0x3a3a44, mid: 0x5a5b6e,
  white: 0xffffff, glass: 0xcfe3f0, window: 0x5d7a9a, belt: 0x4a4a55,
};

// per-type visual / geometric parameters. sep / drop are shared with the rider placement (positionAt); len, R,
// roofAbove, extraW and station are drawing only. station = terminal model: 'kiosk' (gable shed, T-bar), 'fixed'
// (fixed-grip chair: open bullwheel on a mast, small hut), 'detach' (detachable chairs: long low hood), 'hall'
// (gondola: enclosed hall under a big gable roof). Each type also has its own tower (_pylon) and carrier
// (carrierGeometry) so the types read apart from the normal camera: see docs/ARCHITECTURE.md "Lifts".
const GEO = {
  carpet: { style: 'slat', sep: 0, drop: 0, ground: true, oneWay: true, cable: GROUND_CABLE.carpet },
  tbar: { style: 'tbar', station: 'kiosk', sep: 2.8, drop: 0, ground: true, cable: GROUND_CABLE.tbar, len: 3.6, R: 1.0, roofAbove: 1.3, extraW: 2.4 },
  chair2: { style: 'chair2', station: 'fixed', sep: 4.6, drop: 1.6, len: 6, R: 1.5, roofAbove: 0, extraW: 3.0 },
  chair4: { style: 'chair4', station: 'detach', sep: 6.4, drop: 1.6, len: 16, R: 1.9, roofAbove: 2.2, extraW: 5.4 },
  chair6: { style: 'chair6', station: 'detach', sep: 8.0, drop: 1.6, len: 19, R: 2.0, roofAbove: 2.8, extraW: 7.0 },
  gondola: { style: 'gondola', station: 'hall', sep: 6.0, drop: 1.9, len: 17, R: 2.3, roofAbove: 2.6, extraW: 7.4 },
};
// fixed (untinted) colours of carriers and towers; the lift colour goes on seats, cabin body, hoods and roofs
const K = {
  grip: 0x34353f, frame: 0x9a9fb2, bar: 0x45465a, cabinGlass: 0x4a6386, bubble: 0x5f93d6,
  towerLight: 0xa7a9bf, towerDark: 0x6a6d80, towerHeavy: 0x585a6c, hoodGlass: 0x3c4d66, hall: 0xb07a52, hallBase: 0x9a9cb0,
};
const STYLE_KEYS = ['slat', 'tbar', 'chair2', 'chair4', 'chair6', 'gondola'];

// ------------------------------------------------------------------ geometry builder (build time only)
const _colCache = new Map();
function rgb(hex) {
  let c = _colCache.get(hex);
  if (!c) { const col = new THREE.Color(hex); c = [col.r, col.g, col.b]; _colCache.set(hex, c); }
  return c;
}

class MeshBuilder {
  constructor() { this.p = []; this.c = []; this.tn = []; this.tint = 1; }

  _tri(a, b, c, col) {
    const k = rgb(col);
    this.p.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    for (let i = 0; i < 3; i++) { this.c.push(k[0], k[1], k[2]); this.tn.push(this.tint); }
  }

  /** triangle wound so that its normal faces `out` */
  triOut(a, b, c, out, col) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx * out[0] + ny * out[1] + nz * out[2] < 0) this._tri(a, c, b, col); else this._tri(a, b, c, col);
  }

  quadOut(a, b, c, d, out, col) { this.triOut(a, b, c, out, col); this.triOut(a, c, d, out, col); }

  /** box from three half-extent axis vectors */
  boxAxes(cx, cy, cz, ex, ey, ez, col) {
    const axes = [ex, ey, ez];
    for (let a = 0; a < 3; a++) {
      for (const s of [-1, 1]) {
        const n = axes[a], u = axes[(a + 1) % 3], v = axes[(a + 2) % 3];
        const o = [cx + s * n[0], cy + s * n[1], cz + s * n[2]];
        const P = (su, sv) => [o[0] + su * u[0] + sv * v[0], o[1] + su * u[1] + sv * v[1], o[2] + su * u[2] + sv * v[2]];
        this.quadOut(P(-1, -1), P(1, -1), P(1, 1), P(-1, 1), [s * n[0], s * n[1], s * n[2]], col);
      }
    }
  }

  /** box of size (sx along (dx,dz), sy up, sz lateral) */
  box(cx, cy, cz, sx, sy, sz, col, dx = 1, dz = 0) {
    this.boxAxes(cx, cy, cz, [dx * sx / 2, 0, dz * sx / 2], [0, sy / 2, 0], [-dz * sz / 2, 0, dx * sz / 2], col);
  }

  /** box along the segment p0->p1 with width w (horizontal) and height h */
  obox(p0, p1, w, h, col) {
    let fx = p1[0] - p0[0], fy = p1[1] - p0[1], fz = p1[2] - p0[2];
    const fl = Math.hypot(fx, fy, fz) || 1e-6;
    fx /= fl; fy /= fl; fz /= fl;
    // side = up x f (horizontal)
    let sx = fz, sy = 0, sz = -fx;
    const sl = Math.hypot(sx, sz);
    if (sl < 1e-4) { sx = 1; sz = 0; } else { sx /= sl; sz /= sl; }
    // up' = f x s
    const ux = fy * sz - fz * sy, uy = fz * sx - fx * sz, uz = fx * sy - fy * sx;
    this.boxAxes((p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, (p0[2] + p1[2]) / 2,
      [fx * fl / 2, fy * fl / 2, fz * fl / 2], [sx * w / 2, 0, sz * w / 2], [ux * h / 2, uy * h / 2, uz * h / 2], col);
  }

  /** gable roof: base rect (sx along dir, sz lateral) at cy, ridge along dir at cy+rise */
  gable(cx, cy, cz, sx, sz, rise, col, dx = 1, dz = 0) {
    const X = [dx, 0, dz], Z = [-dz, 0, dx];
    const pt = (u, v, h) => [cx + X[0] * u + Z[0] * v, cy + h, cz + X[2] * u + Z[2] * v];
    const a = sx / 2, b = sz / 2;
    const r0 = pt(-a, 0, rise), r1 = pt(a, 0, rise);
    this.quadOut(pt(-a, b, 0), pt(a, b, 0), r1, r0, [Z[0], 1, Z[2]], col);
    this.quadOut(pt(a, -b, 0), pt(-a, -b, 0), r0, r1, [-Z[0], 1, -Z[2]], col);
    this.triOut(pt(a, b, 0), pt(a, -b, 0), r1, [X[0], 0, X[2]], col);
    this.triOut(pt(-a, -b, 0), pt(-a, b, 0), r0, [-X[0], 0, -X[2]], col);
  }

  /** cylinder with axis along the lateral direction */
  cylZ(cx, cy, cz, r, w, col, dx = 1, dz = 0, seg = 10) {
    const X = [dx, 0, dz], Z = [-dz, 0, dx];
    const ring = (a, side) => {
      const ca = Math.cos(a) * r, sa = Math.sin(a) * r;
      return [cx + X[0] * ca + Z[0] * side, cy + sa, cz + X[2] * ca + Z[2] * side];
    };
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
      const am = (a0 + a1) / 2;
      const out = [X[0] * Math.cos(am), Math.sin(am), X[2] * Math.cos(am)];
      this.quadOut(ring(a0, -w / 2), ring(a1, -w / 2), ring(a1, w / 2), ring(a0, w / 2), out, col);
      this.triOut([cx + Z[0] * w / 2, cy, cz + Z[2] * w / 2], ring(a0, w / 2), ring(a1, w / 2), Z, col);
      this.triOut([cx - Z[0] * w / 2, cy, cz - Z[2] * w / 2], ring(a0, -w / 2), ring(a1, -w / 2), [-Z[0], 0, -Z[2]], col);
    }
  }

  /** cylinder with a vertical axis (horizontal bullwheel, hood cap), centre (cx,cy,cz), height h */
  cylY(cx, cy, cz, r, h, col, seg = 10) {
    const y0 = cy - h / 2, y1 = cy + h / 2;
    const P = (i, y) => { const a = (i / seg) * Math.PI * 2; return [cx + Math.cos(a) * r, y, cz + Math.sin(a) * r]; };
    for (let i = 0; i < seg; i++) {
      const am = ((i + 0.5) / seg) * Math.PI * 2;
      this.quadOut(P(i, y0), P(i + 1, y0), P(i + 1, y1), P(i, y1), [Math.cos(am), 0, Math.sin(am)], col);
      this.triOut([cx, y1, cz], P(i, y1), P(i + 1, y1), [0, 1, 0], col);
      this.triOut([cx, y0, cz], P(i, y0), P(i + 1, y0), [0, -1, 0], col);
    }
  }

  /** axis-aligned box with chamfered vertical edges (octagonal section), local frames only (carriers) */
  chamfer(cx, y0, y1, cz, hx, hz, ch, col) {
    const Q = [[hx - ch, -hz], [hx, -hz + ch], [hx, hz - ch], [hx - ch, hz], [-hx + ch, hz], [-hx, hz - ch], [-hx, -hz + ch], [-hx + ch, -hz]];
    const P = (i, y) => [cx + Q[i % 8][0], y, cz + Q[i % 8][1]];
    for (let i = 0; i < 8; i++) {
      const m = [(Q[i][0] + Q[(i + 1) % 8][0]) / 2, 0, (Q[i][1] + Q[(i + 1) % 8][1]) / 2];
      this.quadOut(P(i, y0), P(i + 1, y0), P(i + 1, y1), P(i, y1), m, col);
    }
    for (let i = 1; i < 7; i++) {
      this.triOut(P(0, y1), P(i, y1), P(i + 1, y1), [0, 1, 0], col);
      this.triOut(P(0, y0), P(i, y0), P(i + 1, y0), [0, -1, 0], col);
    }
  }

  /** tapered square tower (4 sides + top), centre (cx,cz), half-widths r0 at y0 and r1 at y1, faces aligned on (dx,dz) */
  frustum(cx, y0, y1, cz, r0, r1, col, dx = 1, dz = 0) {
    const X = [dx, 0, dz], Z = [-dz, 0, dx];
    const P = (u, v, y, r) => [cx + (X[0] * u + Z[0] * v) * r, y, cz + (X[2] * u + Z[2] * v) * r];
    const sq = [[1, 1], [1, -1], [-1, -1], [-1, 1]];
    for (let i = 0; i < 4; i++) {
      const [u0, v0] = sq[i], [u1, v1] = sq[(i + 1) % 4];
      const mu = (u0 + u1) / 2, mv = (v0 + v1) / 2;
      this.quadOut(P(u0, v0, y0, r0), P(u1, v1, y0, r0), P(u1, v1, y1, r1), P(u0, v0, y1, r1), [X[0] * mu + Z[0] * mv, 0, X[2] * mu + Z[2] * mv], col);
    }
    this.quadOut(P(1, 1, y1, r1), P(1, -1, y1, r1), P(-1, -1, y1, r1), P(-1, 1, y1, r1), [0, 1, 0], col);
  }

  /**
   * convex section lofted from profile A to profile B (same vertex count, points [lat, y] in a plane across the
   * line). `at(x, lat, y)` maps line coordinates to world. Closed at both ends.
   */
  loft(at, xa, A, xb, B, col) {
    const n = A.length;
    const cA = A.reduce((s, p) => [s[0] + p[0] / n, s[1] + p[1] / n], [0, 0]);
    const cB = B.reduce((s, p) => [s[0] + p[0] / n, s[1] + p[1] / n], [0, 0]);
    const cm = at((xa + xb) / 2, (cA[0] + cB[0]) / 2, (cA[1] + cB[1]) / 2);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const q = [at(xa, A[i][0], A[i][1]), at(xa, A[j][0], A[j][1]), at(xb, B[j][0], B[j][1]), at(xb, B[i][0], B[i][1])];
      const m = [(q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4 - cm[0], (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4 - cm[1], (q[0][2] + q[1][2] + q[2][2] + q[3][2]) / 4 - cm[2]];
      this.quadOut(q[0], q[1], q[2], q[3], m, col);
    }
    const ea = at(xa, cA[0], cA[1]), eb = at(xb, cB[0], cB[1]);
    const oa = [ea[0] - eb[0], ea[1] - eb[1], ea[2] - eb[2]], ob = [-oa[0], -oa[1], -oa[2]];
    for (let i = 1; i < n - 1; i++) {
      this.triOut(at(xa, A[0][0], A[0][1]), at(xa, A[i][0], A[i][1]), at(xa, A[i + 1][0], A[i + 1][1]), oa, col);
      this.triOut(at(xb, B[0][0], B[0][1]), at(xb, B[i][0], B[i][1]), at(xb, B[i + 1][0], B[i + 1][1]), ob, col);
    }
  }

  geometry(withTint = false) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    if (withTint) g.setAttribute('tint', new THREE.Float32BufferAttribute(this.tn, 1));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}

// ------------------------------------------------------------------ carrier geometries (origin = cable attach point, +X forward, +Z lateral)
// Vertex attribute `tint` (0..1) = how much of the per-lift instance colour applies (carrier material, see
// LiftSystem.carMat): frames, grips and glass keep their own colour, seats / cabin body / bubble rim take the lift's.
// Riders sit at (seat lateral offset, -drop) (positionAt) and are drawn ~2x life size (skiers.js SCALE), so seats,
// backs, bars and cabins are sized for those riders: seat surface at -drop, back just behind their backs (~ -0.4),
// safety bar above the thighs (~ +1.1 forward), footrest under the skis (~ 1.3 below the seat).
function carrierGeometry(style) {
  const b = new MeshBuilder();
  if (style === 'slat') {
    b.box(0, 0, 0, 0.32, 0.05, 1.5, C.white);
  } else if (style === 'tbar') {
    b.box(0, -0.05, 0, 0.3, 0.26, 0.3, C.dark);
    b.box(0, -1.6, 0, 0.07, 3.1, 0.07, C.mid);
    b.box(0, -3.15, 0, 0.14, 0.1, 1.15, C.white);
  } else if (style === 'gondola') {
    // enclosed cabin (riders inside; the cable runs through its top): lift-coloured body and roof, dark window
    // band all round, hanger + detachable grip on the roof. Seat point = (0, -1.9): x -1.05..1.95 covers the riders.
    const cx = 0.45, hx = 1.5, hz = 1.38, ch = 0.42;
    b.tint = 0;
    b.box(0, 0.95, 0, 0.9, 0.4, 0.42, K.grip);
    b.box(0, 0.68, 0, 0.16, 0.3, 0.16, K.bar);
    b.chamfer(cx, -1.45, -0.15, 0, hx - 0.04, hz - 0.04, ch, K.cabinGlass);
    b.tint = 1;
    b.chamfer(cx, -3.05, -1.45, 0, hx, hz, ch, C.white);
    b.chamfer(cx, -0.15, 0.55, 0, hx, hz, ch, C.white);
  } else if (style === 'chair2') {
    // fixed-grip double: small grip, thin bent hanger, slim bench with two back slats, no safety bar
    const w = 2 * SEAT_W + 0.9;
    b.tint = 0;
    b.box(0, 0, 0, 0.36, 0.28, 0.3, K.grip);
    b.obox([0, -0.1, 0], [-0.58, -0.55, 0], 0.09, 0.09, K.frame);
    b.box(-0.58, -1.1, 0, 0.09, 1.1, 0.09, K.frame);
    for (const s of [-1, 1]) b.box(-0.56, -1.2, s * (w / 2 - 0.05), 0.08, 0.8, 0.08, K.frame);
    b.tint = 1;
    b.box(0, -1.65, 0, 1.0, 0.1, w, C.white);
    b.box(-0.54, -1.3, 0, 0.08, 0.2, w, C.white);
    b.box(-0.56, -0.92, 0, 0.08, 0.2, w, C.white);
  } else {
    // detachable 4 / 6: big grip, hanger swept behind the back, thick padded seat + tall back, safety bar with
    // footrest (drop rods at +-SEAT_W, between the riders)
    const n = style === 'chair4' ? 4 : 6;
    const w = n * SEAT_W + 0.5;
    b.tint = 0;
    b.box(0, 0, 0, 0.8, 0.4, 0.4, K.grip);
    b.obox([0, -0.15, 0], [-0.72, -0.62, 0], 0.15, 0.15, K.bar);
    b.box(-0.72, -1.2, 0, 0.15, 1.2, 0.15, K.bar);
    const bx = 1.2, by = -1.0;
    for (const s of [-1, 1]) b.obox([-0.58, -0.55, s * w / 2], [bx, by, s * w / 2], 0.1, 0.1, K.bar);
    b.box(bx, by, 0, 0.1, 0.1, w, K.bar);
    for (const s of [-1, 1]) b.obox([bx, by, s * SEAT_W], [1.36, -2.92, s * SEAT_W], 0.08, 0.08, K.bar);
    b.box(1.38, -2.95, 0, 0.34, 0.08, w - 0.4, K.bar);
    b.tint = 1;
    b.box(0.02, -1.71, 0, 1.15, 0.22, w, C.white);
    b.box(-0.58, -1.05, 0, 0.2, 1.1, w, C.white);
    if (style === 'chair6') {
      // weather bubble, lowered: blue glass shell over the riders + lift-coloured rim along its lower edge
      const W6 = w + 0.3, pr = [[-0.5, 0.75], [0.45, 0.85], [1.25, 0.25], [1.55, -0.95]];
      b.tint = 0;
      for (let i = 0; i < pr.length - 1; i++) {
        const [x0, y0] = pr[i], [x1, y1] = pr[i + 1], l = Math.hypot(x1 - x0, y1 - y0);
        b.boxAxes((x0 + x1) / 2, (y0 + y1) / 2, 0, [0, 0, W6 / 2], [(x1 - x0) / 2, (y1 - y0) / 2, 0], [-(y1 - y0) / l * 0.04, (x1 - x0) / l * 0.04, 0], K.bubble);
      }
      b.tint = 1;
      b.box(1.55, -1.0, 0, 0.14, 0.16, W6 + 0.06, C.white);
    }
  }
  return b.geometry(true);
}

// ------------------------------------------------------------------ the system
export class LiftSystem {
  constructor(game) {
    this.game = game;
    this.group = new THREE.Group();
    this.group.name = 'lifts';
    /** @type {Map<number, any>} */
    this.rt = new Map();
    this.simTime = 0;
    this.styles = {};
    this.mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    // carriers: the per-lift instance colour only applies where the geometry's `tint` attribute says so
    this.carMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    this.carMat.onBeforeCompile = (shader) => {
      shader.vertexShader = 'attribute float tint;\n' + shader.vertexShader.replace(
        '#include <color_vertex>',
        `#include <color_vertex>
        #ifdef USE_INSTANCING_COLOR
          vColor.rgb = color.rgb * mix(vec3(1.0), instanceColor.rgb, tint);
        #endif`,
      );
    };
    this.lineMat = new THREE.LineBasicMaterial({ color: 0x3a3a44 });
    this._geos = {};
    this._offs = [];
    this._pops = [];
    this._terrainDirty = false;
    this._pRay = new THREE.Vector3();
    this._pSeg = new THREE.Vector3();
    this._v0 = new THREE.Vector3();
    this._v1 = new THREE.Vector3();
    this._color = new THREE.Color();
  }

  // ------------------------------------------------------------------ lifecycle
  init() {
    this.game.scene.add(this.group);
    const ev = this.game.events;
    this.celebrations = new Celebrations(this.game); // F2 juice: confetti + ribbon
    this._pops = [];
    ensureUndo(this.game);
    this._offs.push(ev.on('day:start', () => this._resetStats()));
    this._offs.push(ev.on('terrain:changed', () => { this._terrainDirty = true; }));
    this.rebuildFromState();
  }

  rebuildFromState() {
    this.game.undo?.clear();
    for (const rt of [...this.rt.values()]) this._disposeVisual(rt);
    this.rt.clear();
    for (const rec of this.game.state.lifts) this._addRuntime(rec);
    this._layoutInstances();
  }

  dispose() {
    for (const off of this._offs) off?.();
    this._offs.length = 0;
    for (const rt of this.rt.values()) this._disposeVisual(rt);
    this.rt.clear();
    for (const k of Object.keys(this.styles)) { this.styles[k].mesh.removeFromParent(); this.styles[k].mesh.dispose?.(); }
    this.styles = {};
    for (const g of Object.values(this._geos)) g.dispose();
    this._geos = {};
    this.mat.dispose();
    this.carMat.dispose();
    this.lineMat.dispose();
    this.celebrations?.dispose();
    this.celebrations = null;
    this.group.removeFromParent();
    this.game.undo?.dispose?.();
    this.game.undo = null;
  }

  _resetStats() {
    for (const rt of this.rt.values()) {
      rt.ridesToday = 0; rt.waitSum = 0; rt.waitCount = 0;
      rt.hourWait.fill(0); rt.hourN.fill(0); rt.ridesByLevel.fill(0);
      rt.balks = 0; rt.switches = 0; rt.abandons = 0; rt.peakQueue = 0; rt.missedReturns = 0;
      rt.ridesDown = 0; rt.downWaitSum = 0; rt.peakDownQueue = 0;
    }
    this._downToast = false;
  }

  /** copy the per-day queue statistics of a runtime being replaced (upgrade / move) */
  _keepStats(rt, old) {
    for (const k of ['ridesToday', 'waitSum', 'waitCount', 'waitEma', 'hourWait', 'hourN', 'ridesByLevel', 'balks', 'switches', 'abandons', 'peakQueue', 'missedReturns', 'alertKey', 'satT', 'ridesDown', 'downWaitSum', 'downEma', 'peakDownQueue']) rt[k] = old[k];
  }

  // ------------------------------------------------------------------ profile (terrain sampling, cable, pylons)
  _interp(arr, s, step, n) { return interpProfile(arr, s, step, n); }

  /**
   * Sample terrain along the line and compute cable / pylons (see entities/liftProfile.js). Always returns usable
   * arrays; `err` (+ `errParams`, `errD` = distance from the bottom of the failing spot) is set when not buildable.
   */
  _profile(type, ax, az, bx, bz) {
    return computeLiftProfile(type, this.game.terrain, ax, az, bx, bz);
  }

  // ------------------------------------------------------------------ preview / create / update / remove
  _worldPylons(prof, ax, az) {
    const res = [];
    for (const p of prof.pylons) res.push({ x: ax + prof.dx * p.d, z: az + prof.dz * p.d, base: p.base, top: p.top });
    return res;
  }

  _hitsBuilding(ax, az, bx, bz, wholeLine, homeOnly) {
    const bl = this.game.state.buildings || [];
    const Lh = Math.hypot(bx - ax, bz - az);
    const cnt = wholeLine ? Math.max(1, Math.ceil(Lh / 3)) : 1;
    for (const bd of bl) {
      if (homeOnly && bd.type !== 'home') continue;
      const def = BUILDINGS[bd.type];
      if (!def) continue;
      const hw = def.w / 2 + 2, hd = def.d / 2 + 2;
      const c = Math.cos(bd.rot || 0), s = Math.sin(bd.rot || 0);
      const inside = (x, z) => {
        const wx = x - bd.x, wz = z - bd.z;
        const lx = c * wx - s * wz, lz = s * wx + c * wz;
        return Math.abs(lx) <= hw && Math.abs(lz) <= hd;
      };
      if (inside(ax, az) || inside(bx, bz)) return true;
      if (wholeLine) for (let i = 1; i < cnt; i++) { const u = i / cnt; if (inside(ax + (bx - ax) * u, az + (bz - az) * u)) return true; }
    }
    return false;
  }

  /**
   * Placement rules vs pistes (backlog 6): cable lifts pass OVER pistes freely; only their stations (+-10 m) must stay
   * off the pistes. Ground lifts (carpet, tbar) may not run across a piste ribbon. A station that sits at a piste
   * end (<= CONNECT_R) is an intentional connection and is exempt.
   * @returns {string|null} i18n key of the problem
   */
  _pisteConflict(type, a, b) {
    const g = this.game;
    const ground = !!GEO[type]?.ground;
    for (const p of g.state.pistes || []) {
      const rt = g.pistes?.getRuntime?.(p.id);
      if (!rt || !(rt.n >= 2)) continue;
      const P = rt.polyline, n = rt.n, hw = (p.width || PISTE.WIDTH_DEFAULT) / 2;
      const ex = [P[0], P[2], P[(n - 1) * 3], P[(n - 1) * 3 + 2]];
      const near = (s) => Math.hypot(s.x - ex[0], s.z - ex[1]) <= CONNECT_R || Math.hypot(s.x - ex[2], s.z - ex[3]) <= CONNECT_R;
      const exA = near(a), exB = near(b);
      for (let i = 0; i < n; i++) {
        const x = P[i * 3], z = P[i * 3 + 2];
        if (!exA && Math.hypot(x - a.x, z - a.z) < STATION_PISTE_R) return 'lift.reason.stationOnPiste';
        if (!exB && Math.hypot(x - b.x, z - b.z) < STATION_PISTE_R) return 'lift.reason.stationOnPiste';
      }
      if (false && ground) { // lead: ground lifts may run along / across pistes (chill rule)
        const L = Math.hypot(b.x - a.x, b.z - a.z), cnt = Math.max(1, Math.ceil(L / 3));
        for (let k = 0; k <= cnt; k++) {
          const u = k / cnt, x = a.x + (b.x - a.x) * u, z = a.z + (b.z - a.z) * u;
          if (exA && Math.hypot(x - a.x, z - a.z) <= CONNECT_R) continue;
          if (exB && Math.hypot(x - b.x, z - b.z) <= CONNECT_R) continue;
          for (let i = 0; i < n - 1; i++) {
            const x0 = P[i * 3], z0 = P[i * 3 + 2], x1 = P[i * 3 + 3], z1 = P[i * 3 + 5];
            const dx = x1 - x0, dz = z1 - z0, l2 = dx * dx + dz * dz || 1e-9;
            let f = ((x - x0) * dx + (z - z0) * dz) / l2; f = f < 0 ? 0 : f > 1 ? 1 : f;
            if (Math.hypot(x - (x0 + dx * f), z - (z0 + dz * f)) < hw + 1) return 'lift.reason.overPiste';
          }
        }
      }
    }
    return null;
  }

  /**
   * Validate a lift without changing anything. `a` must be the bottom, `b` the top station.
   * Besides the contract fields, the result carries feedback for the tool:
   *   `maxLen` (m), `errAt` {x,y,z} = where the terrain / rock problem is (null if the reason is global),
   *   `line` = sampled profile {ax,az,dx,dz,step,n,gy,cy,ground} (null for absurdly long lines).
   * @param {string} type @param {{x:number,z:number}} a @param {{x:number,z:number}} b
   * @returns {{valid:boolean, reason:string, reasonKey:string|null, length:number, rise:number, slope:number, cost:number,
   *   trees:number, affordable:boolean, ay:number, by:number, pylons:{x:number,z:number,base:number,top:number}[],
   *   maxLen:number, errAt:{x:number,y:number,z:number}|null, line:object|null}}
   */
  preview(type, a, b) {
    const g = this.game, st = g.state, def = LIFTS[type];
    const res = { valid: false, reason: '', reasonKey: null, length: 0, rise: 0, slope: 0, cost: 0, trees: 0, affordable: true, ay: 0, by: 0, pylons: [], maxLen: def ? def.maxLen : 0, maxRise: def ? def.maxRise || 0 : 0, errAt: null, line: null };
    const fail = (key, params) => { if (!res.reasonKey) { res.reasonKey = key; res.reason = t(key, params); } };
    if (!def || !a || !b) { fail('lift.reason.unknown'); return res; }
    const terr = g.terrain;
    const Lh = Math.hypot(b.x - a.x, b.z - a.z);
    res.ay = terr.heightAt(a.x, a.z); res.by = terr.heightAt(b.x, b.z);
    res.rise = res.by - res.ay;
    res.slope = Lh > 0.01 ? res.rise / Lh : 0;
    res.length = Math.hypot(Lh, res.rise);
    if (res.length < def.maxLen * 2) {
      res.trees = g.trees?.countInSegment ? g.trees.countInSegment(a.x, a.z, b.x, b.z, LIFT_TREE_CORRIDOR) : 0;
    }
    res.cost = Math.round(def.cost + res.length * def.costPerM + res.trees * (g.trees?.costPerTree || 0));
    res.affordable = g.economy?.canAfford ? g.economy.canAfford(res.cost) : true;

    if (!terr.isInside(a.x, a.z, MAP_MARGIN) || !terr.isInside(b.x, b.z, MAP_MARGIN)) fail('lift.reason.outside');
    if (!st.sandbox && def.stars > (st.stars || 0)) fail('lift.reason.stars', { n: def.stars });
    if (res.length < def.minLen) fail('lift.reason.tooShort', { min: dispM(def.minLen) });
    if (res.length > def.maxLen) fail('lift.reason.tooLong', { max: dispM(def.maxLen), len: dispM(res.length) });
    else if (def.maxRise && Math.abs(res.rise) > def.maxRise) fail('lift.reason.tooHigh', { max: dispM(def.maxRise), h: dispM(Math.abs(res.rise)) });
    if (res.rise < 1) fail('lift.reason.notUphill');
    else if (res.slope > def.maxSlope + 1e-6) {
      // suggest the first steeper-capable lift type (cable lifts only)
      const alt = LIFT_ORDER.find((tp) => !LIFTS[tp].ground && LIFTS[tp].maxSlope >= res.slope && LIFT_ORDER.indexOf(tp) > LIFT_ORDER.indexOf(type));
      const p = { max: Math.round(def.maxSlope * 100), pct: Math.round(res.slope * 100) };
      if (alt) fail('lift.reason.tooSteepAlt', { ...p, type: t(`lift.type.${alt}`), alt: Math.round(LIFTS[alt].maxSlope * 100) });
      else fail('lift.reason.tooSteep', p);
    }
    if (!res.reasonKey && this._hitsBuilding(a.x, a.z, b.x, b.z, !!GEO[type].ground, false)) fail('lift.reason.overBuilding');
    if (!res.reasonKey && !GEO[type].ground && this._hitsBuilding(a.x, a.z, b.x, b.z, true, true)) fail('lift.reason.overBuilding');
    if (!res.reasonKey) { const pc = this._pisteConflict(type, a, b); if (pc) fail(pc); }
    if (Lh > 1 && Lh < def.maxLen * 2) {
      const prof = this._profile(type, a.x, a.z, b.x, b.z);
      res.pylons = this._worldPylons(prof, a.x, a.z);
      res.line = { ax: a.x, az: a.z, dx: prof.dx, dz: prof.dz, step: prof.step, n: prof.n, gy: prof.gy, cy: prof.cy, ground: prof.ground };
      if (!res.reasonKey && prof.err) {
        // bumps / tower heights are lengths (displayed in real metres); the other params are percentages
        const ep = prof.errParams && (prof.err === 'bumpy' || prof.err === 'terrain')
          ? { ...prof.errParams, ...(prof.errParams.h != null ? { h: dispM(prof.errParams.h) } : {}), ...(prof.errParams.max != null ? { max: dispM(prof.errParams.max) } : {}) }
          : prof.errParams;
        fail(`lift.reason.${prof.err}`, ep || undefined);
        if (prof.errD >= 0) {
          const d = Math.min(prof.Lh, Math.max(0, prof.errD));
          const x = a.x + prof.dx * d, z = a.z + prof.dz * d;
          res.errAt = { x, y: terr.heightAt(x, z), z, d };
        }
      }
    }
    res.valid = !res.reasonKey;
    return res;
  }

  /**
   * Point on the segment from -> to (in that direction) where a `type` lift reaches its max length or max rise
   * (same length measure as preview(): straight 3D distance between the stations). Returns `to` itself when it fits.
   * @returns {{x:number,z:number,clamped:boolean}}
   */
  clampToMaxLen(type, from, to) {
    const def = LIFTS[type], terr = this.game.terrain;
    if (!def || !from || !to) return { x: to?.x ?? 0, z: to?.z ?? 0, clamped: false };
    const h0 = terr.heightAt(from.x, from.z);
    const lenAt = (u) => {
      const x = from.x + (to.x - from.x) * u, z = from.z + (to.z - from.z) * u;
      return Math.hypot(Math.hypot(x - from.x, z - from.z), terr.heightAt(x, z) - h0);
    };
    const max = def.maxLen - 0.5, maxRise = (def.maxRise || Infinity) - 0.5;
    const fits = (u) => {
      if (lenAt(u) > max) return false;
      const x = from.x + (to.x - from.x) * u, z = from.z + (to.z - from.z) * u;
      return Math.abs(terr.heightAt(x, z) - h0) <= maxRise;
    };
    if (fits(1)) return { x: to.x, z: to.z, clamped: false };
    let lo = 0, hi = 1;
    for (let k = 0; k < 24; k++) { const m = (lo + hi) / 2; if (fits(m)) lo = m; else hi = m; }
    return { x: from.x + (to.x - from.x) * lo, z: from.z + (to.z - from.z) * lo, clamped: true };
  }

  /**
   * Build a lift (pays, removes trees, emits lifts:changed). `a` = bottom, `b` = top.
   * @returns {number|null} id
   */
  create(type, a, b) {
    const g = this.game, ev = g.events;
    const p = this.preview(type, a, b);
    if (!p.valid) {
      ev.emit('toast', { text: p.reason || t('lift.reason.unknown'), kind: 'bad' });
      ev.emit('sfx', { name: 'error' });
      return null;
    }
    if (!g.economy.spend(p.cost, 'build')) return null;
    g.trees?.removeInSegment?.(a.x, a.z, b.x, b.z, LIFT_TREE_CORRIDOR);
    const id = allocId(g.state);
    const rec = { id, name: this._genName(type), type, a: { x: a.x, z: a.z }, b: { x: b.x, z: b.z }, open: true, cost: p.cost };
    g.state.lifts.push(rec);
    this._addRuntime(rec);
    this._layoutInstances();
    ev.emit('lifts:changed', { id });
    ev.emit('sfx', { name: 'build' });
    ev.emit('toast', this._builtToast(rec, a, b));
    this._celebrate(rec, id);
    g.undo?.push({ kind: 'lift', amount: p.cost, valid: () => this.rt.has(id), undo: () => this.remove(id, { silent: true, refund: false }) });
    return id;
  }

  /** F2 juice: construction pop + inauguration (ribbon, confetti, fanfare, toast, first-ride hearts) */
  _celebrate(rec, id) {
    const rt = this.rt.get(id), g = this.game;
    if (!rt) return;
    this._pops.push({ id, t: 0 });
    this.celebrations?.inaugurate(rt.ax, rt.az, rt.dx, rt.dz);
    g.events.emit('sfx', { name: 'fanfare' });
    g.skiers?.emoteNear?.(rt.ax, rt.az, 70, 'love', 8);
  }

  _tickPops(dt) {
    const pops = this._pops;
    for (let i = pops.length - 1; i >= 0; i--) {
      const pp = pops[i];
      const rt = this.rt.get(pp.id);
      pp.t += dt;
      const done = pp.t >= POP_TIME || !rt || !rt.group;
      const k = done ? 1 : Math.max(0.001, easeOutBack(pp.t / POP_TIME));
      if (rt && rt.group) {
        // scale around the bottom station (geometry is in world coordinates)
        const grp = rt.group, o = 1 - k;
        grp.scale.setScalar(k);
        grp.position.set(rt.ax * o, rt.ay * o, rt.az * o);
      }
      if (done) pops.splice(i, 1);
    }
  }

  /** short toast for a new lift */
  _builtToast(rec, a, b) {
    // how it is wired is shown on the map (dangling-end pastilles on an unserved bottom / a top with no run)
    const g = this.game;
    const ok = pistesServedAt(g, b.x, b.z).length > 0 && !!liftBottomLink(g, a.x, a.z, rec.id);
    return { text: t('lift.built', { name: rec.name }), kind: ok ? 'good' : 'info' };
  }

  /** patch: { name?: string, open?: boolean } */
  update(id, patch) {
    const rt = this.rt.get(id);
    if (!rt || !patch) return false;
    if (typeof patch.name === 'string' && patch.name.trim()) rt.rec.name = patch.name.trim().slice(0, 40);
    if (typeof patch.open === 'boolean') { rt.rec.open = patch.open; rt.open = patch.open; }
    this.game.events.emit('lifts:changed', { id });
    return true;
  }

  /**
   * Demolish: refunds 50 %, releases queued and riding skiers through game.skiers.onLiftRemoved(id, skiers).
   * @param {{refund?:boolean, silent?:boolean}} [opts] refund:false (undo) = no refund here; silent = no sfx
   */
  remove(id, opts = null) {
    const g = this.game, st = g.state;
    const rt = this.rt.get(id);
    const idx = st.lifts.findIndex((l) => l.id === id);
    if (!rt || idx < 0) return false;
    const rec = st.lifts[idx];
    const cost = typeof rec.cost === 'number' ? rec.cost : rt.def.cost + rt.length * rt.def.costPerM;
    const released = rt.queue.concat(rt.riders, rt.downQueue, rt.ridersDown);
    for (const s of released) { s.queueLiftId = null; s.rideLiftId = null; }
    rt.queue.length = 0; rt.riders.length = 0; rt.downQueue.length = 0; rt.ridersDown.length = 0;
    st.lifts.splice(idx, 1);
    this._disposeVisual(rt);
    this.rt.delete(id);
    this._layoutInstances();
    if (released.length) g.skiers?.onLiftRemoved?.(id, released);
    if (!opts || opts.refund !== false) g.economy.earn(Math.round(cost * 0.5), 'refund');
    g.events.emit('lifts:changed', { id });
    if (!opts || !opts.silent) g.events.emit('sfx', { name: 'demolish' });
    return true;
  }

  // ------------------------------------------------------------------ multiplayer (src/net/sync.js)
  /** a lift built by another player (no payment, no toast; its trees come in the same delta) */
  netAdd(rec) {
    if (this.rt.has(rec.id)) return this.netChange(rec);
    this.game.state.lifts.push(rec);
    this._addRuntime(rec);
    this._layoutInstances();
    this.game.events.emit('lifts:changed', { id: rec.id });
  }

  /** another player renamed / opened / upgraded / moved a lift */
  netChange(rec) {
    const rt = this.rt.get(rec.id);
    if (!rt) return this.netAdd(rec);
    const cur = rt.rec;
    const moved = cur.a.x !== rec.a.x || cur.a.z !== rec.a.z || cur.b.x !== rec.b.x || cur.b.z !== rec.b.z;
    if (cur.type !== rec.type) this._retype(cur, rec.type);
    if (moved) this._moveTo(cur, rec.a, rec.b);
    for (const k of Object.keys(cur)) if (!(k in rec)) delete cur[k];
    Object.assign(cur, rec, { a: cur.a, b: cur.b });
    const now = this.rt.get(rec.id);
    if (now) now.open = cur.open;
    this.game.events.emit('lifts:changed', { id: rec.id });
  }

  netRemove(id) { return this.remove(id, { refund: false, silent: true }); }

  // ------------------------------------------------------------------ upgrade in place / station move
  /** the money paid so far for a lift (state.cost, or an estimate for old saves) */
  paidCost(id) {
    const rt = this.rt.get(id);
    if (!rt) return 0;
    return typeof rt.rec.cost === 'number' ? rt.rec.cost : Math.round(rt.def.cost + rt.length * rt.def.costPerM);
  }

  /**
   * Upgrade options of a lift: every type after the current one in LIFT_ORDER.
   * @returns {{type:string, locked:boolean, stars:number, valid:boolean, reason:string, cost:number, fullCost:number, affordable:boolean}[]}
   */
  upgradeOptions(id) {
    const rt = this.rt.get(id);
    if (!rt) return [];
    const st = this.game.state;
    const out = [];
    for (const type of LIFT_ORDER.slice(LIFT_ORDER.indexOf(rt.type) + 1)) {
      const o = this.previewUpgrade(id, type);
      out.push({ type, locked: !st.sandbox && LIFTS[type].stars > (st.stars || 0), stars: LIFTS[type].stars, valid: o.valid, reason: o.reason, cost: o.cost, fullCost: o.fullCost, affordable: o.affordable });
    }
    return out;
  }

  /**
   * Preview of upgrading lift `id` to `newType`: `cost` = new full cost - 50 % of what was paid for the old one (min 0).
   * @returns {{valid:boolean, reason:string, cost:number, fullCost:number, affordable:boolean, preview:object}}
   */
  previewUpgrade(id, newType) {
    const rt = this.rt.get(id);
    const res = { valid: false, reason: '', cost: 0, fullCost: 0, affordable: true, preview: null };
    if (!rt || !LIFTS[newType]) { res.reason = t('lift.reason.unknown'); return res; }
    if (LIFT_ORDER.indexOf(newType) <= LIFT_ORDER.indexOf(rt.type)) { res.reason = t('lift.reason.notHigher'); return res; }
    const pv = this.preview(newType, rt.rec.a, rt.rec.b);
    res.preview = pv;
    res.fullCost = pv.cost;
    res.cost = Math.max(0, pv.cost - Math.round(this.paidCost(id) * 0.5));
    res.affordable = this.game.economy?.canAfford ? this.game.economy.canAfford(res.cost) : true;
    res.valid = pv.valid; res.reason = pv.reason;
    return res;
  }

  /**
   * Replace the lift type in place (same id, name, stations, queue). Riders keep their progress along the cable.
   * @returns {boolean}
   */
  upgrade(id, newType) {
    const g = this.game, rt = this.rt.get(id);
    if (!rt) return false;
    const pv = this.previewUpgrade(id, newType);
    if (!pv.valid) {
      g.events.emit('toast', { text: pv.reason || t('lift.reason.unknown'), kind: 'bad' });
      g.events.emit('sfx', { name: 'error' });
      return false;
    }
    if (!g.economy.spend(pv.cost, 'build')) return false;
    const rec = rt.rec, prev = { type: rec.type, cost: this.paidCost(id), hadCost: typeof rec.cost === 'number' };
    g.trees?.removeInSegment?.(rec.a.x, rec.a.z, rec.b.x, rec.b.z, LIFT_TREE_CORRIDOR);
    this._retype(rec, newType);
    rec.cost = pv.fullCost;
    g.events.emit('lifts:changed', { id });
    g.events.emit('sfx', { name: 'build' });
    g.events.emit('toast', { text: t('lift.upgraded', { name: rec.name, type: t(`lift.type.${newType}`), cost: fmtMoney(pv.cost) }), kind: 'good' });
    g.undo?.push({
      kind: 'liftUpgrade', amount: pv.cost, valid: () => this.rt.has(id) && this.rt.get(id).rec.type === newType,
      undo: () => { this._retype(rec, prev.type); rec.cost = prev.cost; g.events.emit('lifts:changed', { id }); return true; },
    });
    return true;
  }

  /** swap the type of a lift while keeping queue, riders (re-timed), stats and carrier phase */
  _retype(rec, newType) {
    const old = this.rt.get(rec.id);
    const queue = old ? old.queue : [], riders = old ? old.riders.concat(old.ridersDown) : [];
    const downQ = old ? old.downQueue : [], nUp = old ? old.riders.length : 0;
    const frac = riders.map((s) => Math.max(0, Math.min(1, ((this.simTime - s.rideStart) * old.speed) / old.length)));
    if (old) this._disposeVisual(old);
    rec.type = newType;
    const rt = this._addRuntime(rec);
    if (!rt) return;
    rt.queue = queue; rt.riders = riders.slice(0, nUp); rt.ridersDown = riders.slice(nUp);
    rt.downQueue = downQ; // every upgrade target of a download lift is a download lift too (LIFT_ORDER)
    if (old) { this._keepStats(rt, old); rt.clockT = old.clockT; rt.lastK = Math.floor(rt.clockT / rt.interval); }
    riders.forEach((s, i) => {
      const f = frac[i];
      s.rideTime = rt.rideTime;
      s.rideStart = this.simTime - f * rt.rideTime;
      s.rideUntil = this.simTime + (1 - f) * rt.rideTime;
      s.rideSeat = Math.min(s.rideSeat || 0, rt.def.seats - 1);
      s.sit = !rt.def.ground;
    });
    this._layoutInstances();
  }

  /** order two stations so that the lower one is the bottom */
  _orderStations(p, q) {
    const terr = this.game.terrain;
    return terr.heightAt(p.x, p.z) <= terr.heightAt(q.x, q.z) ? { a: p, b: q } : { a: q, b: p };
  }

  /**
   * Preview of moving the stations of lift `id` (any order of p/q). `cost` = extra to pay (never negative; no refund if shorter).
   * @returns {object} lifts.preview() result + `a`, `b` (bottom/top), `extra`, `affordable`
   */
  previewRelocate(id, p, q) {
    const rt = this.rt.get(id);
    if (!rt) return { valid: false, reason: t('lift.reason.unknown'), cost: 0, extra: 0, affordable: true, pylons: [], length: 0, rise: 0, slope: 0, trees: 0 };
    const { a, b } = this._orderStations(p, q);
    const res = this.preview(rt.type, a, b);
    res.a = a; res.b = b;
    res.extra = Math.max(0, res.cost - this.paidCost(id));
    res.affordable = this.game.economy?.canAfford ? this.game.economy.canAfford(res.extra) : true;
    return res;
  }

  /**
   * Move the stations of an existing lift. Queued and riding skiers are released (game.skiers.onLiftRemoved).
   * @returns {boolean}
   */
  relocate(id, p, q) {
    const g = this.game, rt = this.rt.get(id);
    if (!rt) return false;
    const pv = this.previewRelocate(id, p, q);
    if (!pv.valid) {
      g.events.emit('toast', { text: pv.reason || t('lift.reason.unknown'), kind: 'bad' });
      g.events.emit('sfx', { name: 'error' });
      return false;
    }
    if (!g.economy.spend(pv.extra, 'build')) return false;
    const rec = rt.rec;
    const prev = { a: { ...rec.a }, b: { ...rec.b }, cost: this.paidCost(id) };
    g.trees?.removeInSegment?.(pv.a.x, pv.a.z, pv.b.x, pv.b.z, LIFT_TREE_CORRIDOR);
    this._moveTo(rec, pv.a, pv.b);
    rec.cost = prev.cost + pv.extra;
    g.events.emit('lifts:changed', { id });
    g.events.emit('sfx', { name: 'build' });
    g.events.emit('toast', { text: t('lift.moved', { name: rec.name, cost: fmtMoney(pv.extra) }), kind: 'good' });
    g.undo?.push({
      kind: 'liftMove', amount: pv.extra, valid: () => this.rt.has(id),
      undo: () => { this._moveTo(rec, prev.a, prev.b); rec.cost = prev.cost; g.events.emit('lifts:changed', { id }); return true; },
    });
    return true;
  }

  /** set new stations on the record and rebuild the runtime; queue + riders are released */
  _moveTo(rec, a, b) {
    const g = this.game, old = this.rt.get(rec.id);
    let released = [];
    if (old) {
      released = old.queue.concat(old.riders, old.downQueue, old.ridersDown);
      for (const s of released) { s.queueLiftId = null; s.rideLiftId = null; }
      old.queue.length = 0; old.riders.length = 0; old.downQueue.length = 0; old.ridersDown.length = 0;
      this._disposeVisual(old);
    }
    rec.a = { x: a.x, z: a.z }; rec.b = { x: b.x, z: b.z };
    const rt = this._addRuntime(rec);
    if (rt && old) this._keepStats(rt, old);
    this._layoutInstances();
    if (released.length) g.skiers?.onLiftRemoved?.(rec.id, released);
  }

  _genName(type) {
    const names = t('lift.names').split('|').filter(Boolean);
    const used = new Set(this.game.state.lifts.map((l) => l.name));
    const fmt = (s) => t('lift.nameFmt', { type: t(`lift.prefix.${type}`), suffix: s });
    const free = names.filter((s) => !used.has(fmt(s)));
    if (free.length) return fmt(this.game.rng.pick(free));
    const base = fmt(this.game.rng.pick(names));
    let k = 2;
    while (used.has(`${base} ${k}`)) k++;
    return `${base} ${k}`;
  }

  // ------------------------------------------------------------------ runtime
  _addRuntime(rec) {
    const def = LIFTS[rec.type], G = GEO[rec.type];
    if (!def || !G) return null;
    const rt = {
      id: rec.id, rec, type: rec.type, def, G, name: rec.name, open: rec.open !== false,
      ground: !!G.ground, oneWay: !!G.oneWay, style: G.style, drop: G.drop, sep: G.sep, upLat: G.sep / 2,
      ax: rec.a.x, az: rec.a.z, bx: rec.b.x, bz: rec.b.z,
      queue: [], riders: [], ridesToday: 0, waitSum: 0, waitCount: 0,
      // lift model (docs/LIFT_MODEL.md §3.4), runtime only, reset every day: wait moving average (s-sim, tau
      // QUEUE.EMA_TAU), average wait per clock hour (index 0 = 8:00 .. 8 = 16:00) + boardings per hour, rides by
      // skier level, skiers turned away / switching to another line / giving up, longest queue, missed returns
      waitEma: 0, hourWait: new Float32Array(9), hourN: new Int32Array(9), ridesByLevel: new Int32Array(4),
      balks: 0, switches: 0, abandons: 0, peakQueue: 0, missedReturns: 0, satT: 0, alertKey: '',
      // riding down (download lifts): line at the top, riders on the down track, rides / waits today, wait average
      downQueue: [], ridersDown: [], ridesDown: 0, downWaitSum: 0, downEma: 0, peakDownQueue: 0,
      clockT: 0, lastK: 0, running: false, dirty: true, instBase: 0,
      color: new THREE.Color(PALETTE[rec.id % PALETTE.length]),
      group: null,
    };
    this._setupGeometry(rt);
    this.rt.set(rec.id, rt);
    this._buildVisual(rt);
    return rt;
  }

  /** (re)compute everything derived from terrain: profile, lengths, carrier layout */
  _setupGeometry(rt) {
    const prof = this._profile(rt.type, rt.ax, rt.az, rt.bx, rt.bz);
    Object.assign(rt, {
      Lh: prof.Lh, dx: prof.dx, dz: prof.dz, n: prof.n, step: prof.step, gy: prof.gy, cy: prof.cy,
      ay: prof.ay, by: prof.by, pylons: prof.pylons, length: prof.length,
    });
    rt.cableAy = rt.cy[0]; rt.cableBy = rt.cy[rt.n];
    this._setupTiming(rt);
    const slope = (rt.by - rt.ay) / rt.Lh;
    const pl = Math.hypot(1, slope);
    rt.pitchC = rt.type === 'carpet' ? 1 / pl : 1;
    rt.pitchS = rt.type === 'carpet' ? slope / pl : 0;
    rt.lastK = Math.floor(rt.clockT / rt.interval);
    rt.dirty = true;
  }

  /**
   * Cable speed, ride time and carrier layout from the lift type and TRAVEL.LIFT_SPEED_SCALE. The boarding interval
   * stays ~LIFTS[type].interval / TRAVEL.PACE (same hourly capacity): a faster cable spreads the carriers further apart.
   * rideBase = unscaled ride (patience in the line, QUEUE.FREE_RIDE).
   */
  _setupTiming(rt) {
    const def = rt.def;
    rt.speed = def.speed * TRAVEL.LIFT_SPEED_SCALE;
    rt.rideTime = rt.length / rt.speed;
    rt.rideBase = rt.length / def.speed;
    const loop = rt.oneWay ? rt.length : 2 * rt.length;
    const nCar = Math.max(2, Math.round(loop / (rt.speed * def.interval / TRAVEL.PACE))); // map pace: boards PACE x the skiers
    rt.loop = loop; rt.nCar = nCar; rt.spacing = loop / nCar;
    rt.interval = rt.spacing / rt.speed; // effective boarding interval (keeps carriers aligned with boarding)
    rt.throughput = def.seats / rt.interval; // skiers per sim second
  }

  /**
   * TRAVEL.LIFT_SPEED_SCALE changed (game.setTravelScale): new cable speed for every lift, riders keep their place on
   * the line (re-timed), the carrier phase is kept when the carrier count does not change. No world rebuild.
   */
  applyTravelScale() {
    let relayout = false;
    for (const rt of this.rt.values()) {
      const oldSpeed = rt.speed, oldN = rt.nCar;
      if (Math.abs(oldSpeed - rt.def.speed * TRAVEL.LIFT_SPEED_SCALE) < 1e-9) continue;
      const fr = (s) => Math.max(0, Math.min(1, ((this.simTime - s.rideStart) * oldSpeed) / rt.length));
      const fUp = rt.riders.map(fr), fDown = rt.ridersDown.map(fr);
      this._setupTiming(rt);
      rt.clockT *= oldSpeed / rt.speed; // same cable position (carriers stay put when nCar is unchanged)
      rt.lastK = Math.floor(rt.clockT / rt.interval);
      const retime = (s, f) => {
        s.rideTime = rt.rideTime;
        s.rideStart = this.simTime - f * rt.rideTime;
        s.rideUntil = this.simTime + (1 - f) * rt.rideTime;
      };
      rt.riders.forEach((s, i) => retime(s, fUp[i]));
      rt.ridersDown.forEach((s, i) => retime(s, fDown[i]));
      rt.dirty = true;
      if (rt.nCar !== oldN) relayout = true;
    }
    if (relayout) this._layoutInstances();
  }

  getRuntime(id) { return this.rt.get(id) || null; }

  /** can skiers board right now? (open, boarding window, no wind closure) */
  isOperating(id) {
    const rt = this.rt.get(id);
    return !!rt && this._operating(rt);
  }

  _operating(rt) {
    const g = this.game;
    return rt.rec.open !== false && g.clock.boardingAllowed() && !g.weather?.windClosed?.(rt.type);
  }

  // ------------------------------------------------------------------ queue API
  /** @returns {number} index in the queue (-1 if unknown lift) */
  enqueue(liftId, skier) {
    const rt = this.rt.get(liftId);
    if (!rt || !skier) return -1;
    const i = rt.queue.indexOf(skier);
    if (i >= 0) return i;
    skier.queueEnterTime = this.simTime;
    skier.queueLiftId = liftId;
    rt.queue.push(skier);
    return rt.queue.length - 1;
  }

  /** the skier gives up waiting */
  dequeue(liftId, skier) {
    const rt = this.rt.get(liftId);
    if (!rt) return false;
    const i = rt.queue.indexOf(skier);
    if (i < 0) return false;
    rt.queue.splice(i, 1);
    skier.queueLiftId = null;
    return true;
  }

  queueIndex(liftId, skier) { const rt = this.rt.get(liftId); return rt ? rt.queue.indexOf(skier) : -1; }

  // --- riding down (LIFTS[type].download)
  /** line at the top station for riding down. @returns {number} index (-1: unknown lift or no download) */
  enqueueDown(liftId, skier) {
    const rt = this.rt.get(liftId);
    if (!rt || !skier || !rt.def.download) return -1;
    const i = rt.downQueue.indexOf(skier);
    if (i >= 0) return i;
    skier.queueEnterTime = this.simTime;
    skier.queueLiftId = liftId;
    rt.downQueue.push(skier);
    return rt.downQueue.length - 1;
  }

  dequeueDown(liftId, skier) {
    const rt = this.rt.get(liftId);
    if (!rt) return false;
    const i = rt.downQueue.indexOf(skier);
    if (i < 0) return false;
    rt.downQueue.splice(i, 1);
    skier.queueLiftId = null;
    return true;
  }

  downQueueIndex(liftId, skier) { const rt = this.rt.get(liftId); return rt ? rt.downQueue.indexOf(skier) : -1; }

  /** can skiers board for the ride down right now? (open, no wind closure; after 16:30 too, until the night) */
  downloadAllowed(liftId) {
    const rt = this.rt.get(liftId);
    if (!rt || !rt.def.download || rt.rec.open === false) return false;
    const g = this.game;
    return g.clock.descentAllowed() && !g.weather?.windClosed?.(rt.type);
  }

  /** expected wait (s-sim) in the line for riding down */
  estimatedDownWait(liftId) { const rt = this.rt.get(liftId); return rt ? rt.downQueue.length * this.pw / rt.throughput : 0; }

  /** i-th skier waiting to ride down: short zig-zag beside the top station, on the down-track side */
  downQueueSpot(liftId, index, out) {
    const rt = this.rt.get(liftId);
    if (!rt) return out;
    const lane = Math.floor(index / 6), v = (index % 6) * 1.2;
    const back = 1.5 + lane * 1.4, lat = -rt.upLat - 1.5 - v;
    const x = rt.bx + rt.dx * back - rt.dz * lat, z = rt.bz + rt.dz * back + rt.dx * lat;
    out.x = x; out.z = z; out.y = this.game.terrain.heightAt(x, z);
    out.yaw = Math.atan2(-rt.dx, -rt.dz);
    return out;
  }

  /** where a skier riding down lands (a few meters below the bottom station, down-track side) */
  downExitSpot(liftId, out) {
    const rt = this.rt.get(liftId);
    if (!rt) return out;
    const x = rt.ax - rt.dx * 4 + rt.dz * rt.upLat, z = rt.az - rt.dz * 4 - rt.dx * rt.upLat;
    out.x = x; out.z = z; out.y = this.game.terrain.heightAt(x, z);
    out.yaw = Math.atan2(-rt.dx, -rt.dz);
    return out;
  }
  /**
   * People an agent of today stands for (skiers.js sample weight, 1 while the day's visitors fit in the agent pool).
   * A line of n agents is n x pw people: the waits, the alerts and the counters below are all in PEOPLE.
   */
  get pw() { return this.game.skiers?.w || 1; }

  /** integer head count for a counter: `w` on average (carry kept per lift) */
  _n(rt, w) {
    if (w === 1) return 1;
    rt.nf = (rt.nf || 0) + w;
    const n = Math.floor(rt.nf);
    rt.nf -= n;
    return n;
  }

  /** people in the line */
  queueLength(liftId) { const rt = this.rt.get(liftId); return rt ? Math.round(rt.queue.length * this.pw) : 0; }

  /** wait left (s-sim) for a skier already in the line: position / throughput (-1 when not queued) */
  remainingWait(liftId, skier) {
    const rt = this.rt.get(liftId);
    if (!rt) return -1;
    const i = rt.queue.indexOf(skier);
    return i < 0 ? -1 : i * this.pw / rt.throughput;
  }

  /** a skier looked at the line and went elsewhere ("turned away") */
  noteBalk(liftId, n = 1) {
    const rt = this.rt.get(liftId);
    if (rt) rt.balks += n;
    dayLiftStats(this.game.state).balks += n;
  }

  /** a skier left this line for a parallel lift */
  noteSwitch(liftId, n = 1) { const rt = this.rt.get(liftId); if (rt) rt.switches += n; }

  /** a skier gave up waiting in this line */
  noteAbandon(liftId, n = 1) { const rt = this.rt.get(liftId); if (rt) rt.abandons += n; }

  /** a skier missed the way back to his village because of this lift (bottleneck) */
  noteMissedReturn(liftId, n = 1) { const rt = this.rt.get(liftId); if (rt) rt.missedReturns += n; }

  /**
   * "Comfortable capacity" of the resort (LIFT_MODEL §3.7): visitors per day the lifts carry without long lines =
   * sum of throughput x boarding window x 0.8 / rides per visitor, over the open lifts that are useful to someone
   * (a skiable way down for at least one level).
   * @returns {number} skiers / day
   */
  comfortCapacity() {
    const gr = this.game.graph;
    let sum = 0;
    for (const rt of this.rt.values()) {
      if (rt.rec.open === false) continue;
      const v = gr?.liftValue?.(rt.id);
      if (v && !(v.vSki[0] > 0 || v.vSki[1] > 0 || v.vSki[2] > 0 || v.vSki[3] > 0)) continue;
      sum += rt.throughput;
    }
    // rides per skier: 4.4 at pace 1, ~5 at 1.3, ~5.2 at 1.6 (measured, tools/laps-check.js)
    const rides = DEMAND.ESTIMATED_RIDES_PER_VISITOR * Math.pow(TRAVEL.PACE || 1, 0.3);
    return Math.round(sum * OPEN_SECONDS * 0.8 / Math.max(0.5, rides));
  }

  /** expected wait in sim seconds for a skier joining now (queue length / throughput) */
  estimatedWait(liftId) {
    const rt = this.rt.get(liftId);
    if (!rt) return 0;
    return rt.queue.length * this.pw / rt.throughput;
  }

  /** world position of the i-th queued skier (zig-zag maze behind the bottom station); out.yaw faces the station */
  queueSpot(liftId, index, out) {
    const rt = this.rt.get(liftId);
    if (!rt) return out;
    let lane, v;
    if (index < 5) { lane = 0; v = index * 1.2; }
    else {
      const k = index - 5;
      lane = 1 + Math.floor(k / 9);
      const j = k % 9;
      v = (lane % 2 === 1 ? 4.8 - j * 1.2 : -4.8 + j * 1.2);
    }
    const back = 2.6 + lane * 1.4;
    const lat = rt.upLat + v;
    const x = rt.ax - rt.dx * back - rt.dz * lat;
    const z = rt.az - rt.dz * back + rt.dx * lat;
    out.x = x; out.z = z;
    out.y = this.game.terrain.heightAt(x, z);
    out.yaw = Math.atan2(rt.dx, rt.dz);
    return out;
  }

  /** station anchor: which = 'bottom' | 'top' (ground position at the cable end); out.yaw = travel direction */
  stationPos(liftId, which, out) {
    const rt = this.rt.get(liftId);
    if (!rt) return out;
    const top = which === 'top';
    out.x = top ? rt.bx : rt.ax; out.z = top ? rt.bz : rt.az; out.y = top ? rt.by : rt.ay;
    out.yaw = Math.atan2(rt.dx, rt.dz);
    return out;
  }

  /** where a skier lands after unloading at the top (a few meters past the station, on the terrain) */
  exitSpot(liftId, out) {
    const rt = this.rt.get(liftId);
    if (!rt) return out;
    const x = rt.bx + rt.dx * 4 - rt.dz * rt.upLat, z = rt.bz + rt.dz * 4 + rt.dx * rt.upLat;
    out.x = x; out.z = z; out.y = this.game.terrain.heightAt(x, z);
    out.yaw = Math.atan2(rt.dx, rt.dz);
    return out;
  }

  /**
   * Position of a rider at distance d (0..length) from the bottom, on the up track.
   * @param {number} [seat] seat index within the carrier (spreads riders sideways)
   * @param {boolean} [down] on the down track (riding down; d still measured from the bottom)
   */
  positionAt(liftId, d, out, seat, down) {
    const rt = this.rt.get(liftId);
    if (!rt) return out;
    let s = (d / rt.length) * rt.Lh;
    if (s < 0) s = 0; else if (s > rt.Lh) s = rt.Lh;
    let lat = rt.upLat;
    if (seat !== undefined && rt.type !== 'carpet' && rt.type !== 'gondola') lat += (seat - (rt.def.seats - 1) / 2) * SEAT_W * (rt.type === 'tbar' ? 0.5 : 1);
    else if (seat !== undefined && rt.type === 'gondola') lat += (seat % 2 === 0 ? -0.4 : 0.4);
    if (down) lat = -lat;
    out.x = rt.ax + rt.dx * s - rt.dz * lat;
    out.z = rt.az + rt.dz * s + rt.dx * lat;
    out.y = rt.ground ? this._interp(rt.gy, s, rt.step, rt.n) + (rt.type === 'carpet' ? 0.15 : 0.05) : this._attachY(rt, s) - rt.drop;
    out.yaw = down ? Math.atan2(-rt.dx, -rt.dz) : Math.atan2(rt.dx, rt.dz);
    return out;
  }

  _attachY(rt, s) {
    const cy = this._interp(rt.cy, s, rt.step, rt.n);
    if (rt.ground) return cy;
    const dEnd = Math.min(s, rt.Lh - s);
    const ramp = rt.ay + (rt.by - rt.ay) * (s / rt.Lh) + rt.drop + 0.5 + 0.55 * dEnd;
    return cy < ramp ? cy : ramp;
  }

  // ------------------------------------------------------------------ per-frame
  tick(dt, simDt) {
    const g = this.game;
    if (this._pops.length) this._tickPops(dt);
    this.celebrations?.tick(dt);
    if (this._terrainDirty) { this._terrainDirty = false; this._refreshAll(); }
    this.simTime += simDt;
    if (this.rt.size === 0) return;
    const liftsOpen = g.clock.liftsOpen();
    const beforeOpening = g.state.time.minutes < TIME.LIFTS_OPEN_MIN;
    const weather = g.weather;
    const skiers = g.skiers;
    let touched = 0;
    const kEma = simDt > 0 ? 1 - Math.exp(-simDt / QUEUE.EMA_TAU) : 0;
    const pw = this.pw;
    for (const rt of this.rt.values()) {
      const open = rt.rec.open !== false;
      rt.open = open;
      if (kEma > 0) {
        const ql = Math.round(rt.queue.length * pw);
        rt.waitEma += (ql / rt.throughput - rt.waitEma) * kEma;
        if (ql > rt.peakQueue) rt.peakQueue = ql;
        const dq = Math.round(rt.downQueue.length * pw);
        if (dq || rt.downEma > 0.01) rt.downEma += (dq / rt.throughput - rt.downEma) * kEma;
        if (dq > rt.peakDownQueue) rt.peakDownQueue = dq;
      }
      // prune finished riders (FIFO: same ride time for everybody)
      while (rt.riders.length && rt.riders[0].rideUntil < this.simTime) rt.riders.shift();
      while (rt.ridersDown.length && rt.ridersDown[0].rideUntil < this.simTime) rt.ridersDown.shift();
      // waiting for the first chair of the morning is not a queue: everybody's wait starts when the lifts open
      if (beforeOpening) for (const sk of rt.queue) sk.queueEnterTime = this.simTime;
      const wind = weather?.windClosed?.(rt.type);
      rt.running = simDt > 0 && ((open && liftsOpen && !wind) || rt.riders.length > 0 || rt.ridersDown.length > 0 || (rt.downQueue.length > 0 && this.downloadAllowed(rt.id)));
      if (rt.running) rt.clockT += simDt;
      // boarding
      const k = Math.floor(rt.clockT / rt.interval);
      if (k > rt.lastK) {
        // every carrier that left during this step boards (a fast lift at x4 / in turbo sends several per step)
        let nc = Math.min(8, k - rt.lastK);
        rt.lastK = k;
        const up = open && !wind && g.clock.boardingAllowed(), down = this.downloadAllowed(rt.id);
        for (; nc > 0; nc--) {
          if (up && rt.queue.length) this._board(rt, skiers);
          else if (rt.credit < 0) rt.credit = Math.min(0, rt.credit + rt.def.seats);   // seats still owed to the last group
          if (down && rt.downQueue.length) this._boardDown(rt, skiers);
          else if (rt.creditDown < 0) rt.creditDown = Math.min(0, rt.creditDown + rt.def.seats);
        }
      }
      if (simDt > 0) this._checkSaturation(rt, simDt, open && !wind);
      if (rt.running || rt.dirty) {
        this._writeCarriers(rt);
        rt.dirty = false;
        touched |= 1 << STYLE_KEYS.indexOf(rt.style);
      }
    }
    // live route costs (ride + average wait) every QUEUE.ROUTE_REFRESH s-sim (sim clock: deterministic)
    if (simDt > 0) {
      this._routeT = (this._routeT || 0) + simDt;
      if (this._routeT >= QUEUE.ROUTE_REFRESH) {
        this._routeT = 0;
        g.graph?.refreshLiftCosts?.(this._waitOf || (this._waitOf = (id, down) => { const r = this.rt.get(id); return r ? (down ? r.downEma : r.waitEma) : 0; }));
      }
    }
    if (touched) {
      for (let i = 0; i < STYLE_KEYS.length; i++) {
        if (touched & (1 << i)) { const s = this.styles[STYLE_KEYS[i]]; if (s) s.mesh.instanceMatrix.needsUpdate = true; }
      }
    }
  }

  /**
   * Warn the player (once per lift per day) when a lift keeps an estimated wait above QUEUE.SAT_WAIT for QUEUE.SAT_TIME
   * sim seconds. A critical lift (only door to a large part of the area, or the way back to a village) gets its own text.
   */
  _checkSaturation(rt, simDt, operating) {
    const nq = Math.round(rt.queue.length * this.pw);
    const wait = nq / rt.throughput;
    if (operating && wait > QUEUE.SAT_WAIT) rt.satT = (rt.satT || 0) + simDt; else rt.satT = Math.max(0, (rt.satT || 0) - simDt);
    if (rt.satT > QUEUE.SAT_TIME) {
      const tm = this.game.state.time;
      const key = `${tm.season}:${tm.day}`;
      if (rt.alertKey !== key) {
        rt.alertKey = key;
        const ev = this.game.events, gr = this.game.graph;
        const val = gr?.liftValue?.(rt.id);
        let text = null;
        if (val && hasKey('lift.saturatedCritical')) {
          let sector = '';
          if (val.role === 'return' && val.returnHome >= 0) sector = gr.homeName(val.returnHome);
          else if (val.unlockShare >= CHOICE.ACCESS_SHARE || val.unlockShareHome >= CHOICE.ACCESS_SHARE_HOME) sector = gr.sectorName(val.baseTop >= 0 && val.baseTop !== val.baseBottom ? val.baseTop : val.baseBottom);
          if (sector) text = t('lift.saturatedCritical', { name: rt.rec.name, sector, n: nq });
        }
        ev.emit('toast', { text: text || t('lift.saturated', { name: rt.rec.name, n: nq }), kind: 'bad', tier: 'news', important: true, group: 'sat', focus: { kind: 'lift', id: rt.rec.id } });
        ev.emit('sfx', { name: 'error-light' });
        ev.emit('problem:new', { kind: 'saturated', key: `saturated:${rt.rec.id}`, id: rt.rec.id });   // src/sim/fastForward.js
      }
    }
  }

  /**
   * A carrier leaves with `seats` places. An agent takes as many places as the people he stands for (sk.w, 1 while the
   * day's visitors fit in the pool): the places left over wait for the next carrier (rt.credit), so that the lift
   * carries seats / interval PEOPLE whatever the weight. He boards when the MIDDLE one of his group has a seat
   * ((w + 1) / 2 places: the average wait of the w people, not the wait of the last one) and the rest of the group is
   * owed to the next carriers (negative credit). An empty line keeps no spare seat (empty chairs are lost).
   */
  _board(rt, skiers) {
    const day = dayLiftStats(this.game.state);
    const hr = Math.max(0, Math.min(8, Math.floor(this.game.state.time.minutes / 60) - 8));
    const seats = rt.def.seats;
    let credit = (rt.credit || 0) + seats, i = 0;
    while (rt.queue.length) {
      const w = rt.queue[0].w || 1;
      if (credit < (w + 1) / 2 - 1e-9) break;
      credit -= w;
      const sk = rt.queue.shift();
      const wait = this.simTime - (sk.queueEnterTime ?? this.simTime);
      const n = this._n(rt, w);
      rt.waitSum += wait * n; rt.waitCount += n; rt.ridesToday += n;
      rt.hourWait[hr] += (wait - rt.hourWait[hr]) / ++rt.hourN[hr];
      const lv = sk.level | 0;
      if (lv >= 0 && lv < 4) rt.ridesByLevel[lv] += n;
      day.waitSum += wait * n; day.rides += n;
      sk.waitTime = wait;
      sk.queueLiftId = null;
      sk.rideLiftId = rt.id;
      sk.rideStart = this.simTime;
      sk.rideTime = rt.rideTime;
      sk.rideUntil = this.simTime + rt.rideTime;
      sk.rideSeat = Math.min(i++, seats - 1);
      rt.riders.push(sk);
      skiers?.onBoard?.(sk, rt.id);
    }
    rt.credit = rt.queue.length ? credit : Math.min(0, credit);
  }

  /** first ride down of the week while a piste is closed for lack of snow: say the lift takes over (once a week) */
  _toastValleyLift(rt) {
    const p = this.game.state.pistes.find((q) => q.autoClosed);
    if (!p) return;
    this._downToast = true;
    this.game.events.emit('toast', { text: t('lift.valleyToast', { piste: p.name || '', lift: rt.rec.name || '' }), kind: 'info', tier: 'news', important: true });
  }

  /** riding down: up to `seats` skiers of the top line board a descending carrier (not a lap: own counters) */
  _boardDown(rt, skiers) {
    const day = dayLiftStats(this.game.state);
    const seats = rt.def.seats;
    let credit = (rt.creditDown || 0) + seats, i = 0;
    while (rt.downQueue.length) {
      const w = rt.downQueue[0].w || 1;
      if (credit < (w + 1) / 2 - 1e-9) break;
      credit -= w;
      const sk = rt.downQueue.shift();
      const wait = this.simTime - (sk.queueEnterTime ?? this.simTime);
      const n = this._n(rt, w);
      rt.downWaitSum += wait * n; rt.ridesDown += n;
      if (!this._downToast) this._toastValleyLift(rt);
      day.downloads = (day.downloads || 0) + n;
      sk.waitTime = wait;
      sk.queueLiftId = null;
      sk.rideLiftId = rt.id;
      sk.rideStart = this.simTime;
      sk.rideTime = rt.rideTime;
      sk.rideUntil = this.simTime + rt.rideTime;
      sk.rideSeat = Math.min(i++, seats - 1);
      rt.ridersDown.push(sk);
      skiers?.onBoardDown?.(sk, rt.id);
    }
    rt.creditDown = rt.downQueue.length ? credit : Math.min(0, credit);
  }

  _writeCarriers(rt) {
    const st = this.styles[rt.style];
    if (!st) return;
    const arr = st.mesh.instanceMatrix.array;
    const speed = rt.speed, len = rt.length, spacing = rt.spacing, Lh = rt.Lh;
    const dx = rt.dx, dz = rt.dz, ax = rt.ax, az = rt.az, upLat = rt.upLat;
    const base = (rt.clockT * speed) % spacing;
    const pc = rt.pitchC, ps = rt.pitchS;
    let o = rt.instBase * 16;
    for (let j = 0; j < rt.nCar; j++, o += 16) {
      const q = base + j * spacing;
      let d, sg, lat;
      if (q < len) { d = q; sg = 1; lat = upLat; }
      else { d = 2 * len - q; sg = -1; lat = -upLat; }
      const s = d >= len ? Lh : (d * Lh) / len;
      const y = this._attachY(rt, s);
      const fx = sg * dx * pc, fy = ps, fz = sg * dz * pc;
      arr[o] = fx; arr[o + 1] = fy; arr[o + 2] = fz; arr[o + 3] = 0;
      arr[o + 4] = -sg * dx * ps; arr[o + 5] = pc; arr[o + 6] = -sg * dz * ps; arr[o + 7] = 0;
      arr[o + 8] = -sg * dz; arr[o + 9] = 0; arr[o + 10] = sg * dx; arr[o + 11] = 0;
      arr[o + 12] = ax + dx * s - dz * lat; arr[o + 13] = y; arr[o + 14] = az + dz * s + dx * lat; arr[o + 15] = 1;
    }
  }

  // ------------------------------------------------------------------ instanced carriers
  _ensureStyle(key, total) {
    let st = this.styles[key];
    if (st && total <= st.cap) return st;
    if (st) { st.mesh.removeFromParent(); st.mesh.dispose?.(); }
    if (!this._geos[key]) this._geos[key] = carrierGeometry(key);
    const cap = Math.max(96, Math.ceil(total * 1.5));
    const mesh = new THREE.InstancedMesh(this._geos[key], this.carMat, cap);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.name = `lift-carriers-${key}`;
    this.group.add(mesh);
    st = this.styles[key] = { mesh, cap };
    return st;
  }

  _layoutInstances() {
    const totals = {};
    for (const rt of this.rt.values()) { rt.instBase = totals[rt.style] || 0; totals[rt.style] = rt.instBase + rt.nCar; }
    for (const key of STYLE_KEYS) {
      const total = totals[key] || 0;
      if (!total && !this.styles[key]) continue;
      const st = this._ensureStyle(key, Math.max(total, 1));
      st.mesh.count = total;
      st.mesh.visible = total > 0;
      for (const rt of this.rt.values()) {
        if (rt.style !== key) continue;
        if (key === 'slat') this._color.copy(rt.color).lerp(new THREE.Color(1, 1, 1), 0.55); else this._color.copy(rt.color);
        for (let j = 0; j < rt.nCar; j++) st.mesh.setColorAt(rt.instBase + j, this._color);
      }
      if (st.mesh.instanceColor) st.mesh.instanceColor.needsUpdate = true;
      st.mesh.instanceMatrix.needsUpdate = true;
    }
    for (const rt of this.rt.values()) { this._writeCarriers(rt); rt.dirty = false; }
    for (const key of STYLE_KEYS) if (this.styles[key]) this.styles[key].mesh.instanceMatrix.needsUpdate = true;
  }

  /** terrain edited (flatten...): rebuild every lift's derived data & visuals */
  _refreshAll() {
    for (const rt of this.rt.values()) {
      this._disposeVisual(rt, true);
      this._setupGeometry(rt);
      this._buildVisual(rt);
    }
    this._layoutInstances();
  }

  // ------------------------------------------------------------------ static visuals
  _disposeVisual(rt, keepRuntime) {
    if (rt.group) {
      rt.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
      rt.group.removeFromParent();
      rt.group = null;
    }
  }

  _buildVisual(rt) {
    const b = new MeshBuilder();
    if (rt.type === 'carpet') this._carpetVisual(b, rt);
    else {
      this._station(b, rt, false);
      this._station(b, rt, true);
      for (const p of rt.pylons) this._pylon(b, rt, p);
    }
    const grp = new THREE.Group();
    const mesh = new THREE.Mesh(b.geometry(), this.mat);
    mesh.castShadow = true; // shadow caster whatever the quality: renderer.shadowMap.enabled decides (src/core/quality.js)
    mesh.name = `lift-${rt.id}`;
    grp.add(mesh);
    if (!rt.oneWay) {
      const pos = [];
      const k = 2;
      for (const lat of [rt.upLat, -rt.upLat]) {
        for (let i = 0; i < rt.n; i += k) {
          const i2 = Math.min(rt.n, i + k);
          for (const ii of [i, i2]) {
            const s = ii * rt.step;
            pos.push(rt.ax + rt.dx * s - rt.dz * lat, rt.cy[ii], rt.az + rt.dz * s + rt.dx * lat);
          }
        }
      }
      const lg = new THREE.BufferGeometry();
      lg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      const lines = new THREE.LineSegments(lg, this.lineMat);
      lines.frustumCulled = false;
      grp.add(lines);
    }
    this.group.add(grp);
    rt.group = grp;
  }

  _P(rt, x, lat) { return [rt.ax + rt.dx * x - rt.dz * lat, rt.az + rt.dz * x + rt.dx * lat]; }

  /**
   * Tower per type: T-bar = original square post; chair2 = slim light tube with a narrow T head; detachable chairs =
   * thicker darker tube, braced cross-arm, long sheave trains; gondola = heavy tapered tower, deep head + walkway.
   */
  _pylon(b, rt, p) {
    const G = rt.G, { dx, dz } = rt, st = G.station;
    const [x, z] = this._P(rt, p.d, 0);
    const h = p.top - p.base;
    const y0 = p.base - 0.5, y1 = p.top - 0.3;
    const sheaves = (len, hh, ww, col) => {
      for (const lat of [rt.upLat, -rt.upLat]) {
        const [sx, sz] = this._P(rt, p.d, lat);
        b.box(sx, p.top - 0.2, sz, len, hh, ww, col, dx, dz);
      }
    };
    if (st === 'kiosk') {
      const w = 0.45 + Math.min(0.5, h * 0.02);
      b.box(x, (y0 + y1) / 2, z, w, y1 - y0, w, C.metal, dx, dz);
      b.box(x, y1, z, 0.5, 0.35, G.sep + 1.8, C.metal, dx, dz);
      sheaves(0.9, 0.42, 0.5, C.dark);
    } else if (st === 'fixed') {
      const w = 0.32 + Math.min(0.22, h * 0.012);
      b.box(x, (y0 + y1) / 2, z, w, y1 - y0, w, K.towerLight, dx, dz);
      b.box(x, y1, z, 0.28, 0.26, G.sep + 1.2, K.towerLight, dx, dz);
      sheaves(0.75, 0.3, 0.34, C.dark);
    } else if (st === 'detach') {
      const w = 0.62 + Math.min(0.4, h * 0.02);
      b.box(x, (y0 + y1) / 2, z, w, y1 - y0, w, K.towerDark, dx, dz);
      b.box(x, y1, z, 0.55, 0.5, G.sep + 2.2, K.towerDark, dx, dz);
      for (const s of [-1, 1]) { // braces from the tube to the arm ends
        const [ax0, az0] = this._P(rt, p.d, s * w * 0.4), [ax1, az1] = this._P(rt, p.d, s * (G.sep / 2 + 0.4));
        b.obox([ax0, y1 - 2.2, az0], [ax1, y1 - 0.2, az1], 0.22, 0.22, K.towerDark);
      }
      sheaves(2.0, 0.45, 0.5, C.dark);
    } else { // hall (gondola)
      const r0 = 0.7 + Math.min(0.45, h * 0.025), r1 = 0.42;
      b.frustum(x, y0, y1 - 0.3, z, r0, r1, K.towerHeavy, dx, dz);
      b.box(x, y1, z, 0.9, 0.75, G.sep + 2.6, K.towerHeavy, dx, dz);
      b.box(x, y1 - 0.75, z, 1.9, 0.1, G.sep + 2.8, K.towerLight, dx, dz);
      sheaves(2.8, 0.55, 0.6, C.dark);
    }
  }

  _station(b, rt, top) {
    const G = rt.G, { dx, dz } = rt, terr = this.game.terrain;
    const xw = top ? rt.Lh : 0;
    const base = top ? rt.by : rt.ay;
    const cableH = rt.ground ? G.cable : rt.def.clearance;
    const ya = base + cableH;
    const len = G.len, W = G.sep + G.extraW;
    // the station spans from 1.5 m behind the bullwheel (bottom: queue side, top: exit side) along the line
    const x0 = top ? xw + 1.5 - len : xw - 1.5, x1 = x0 + len, xc = (x0 + x1) / 2;
    const fy = base + 0.35;
    // foundation reaching the lowest terrain under the footprint
    let minG = base;
    for (const x of [x0, xc, x1]) for (const lat of [-W / 2, 0, W / 2]) {
      const [wx, wz] = this._P(rt, x, lat);
      minG = Math.min(minG, terr.heightAt(wx, wz));
    }
    const fb = minG - 0.4;
    const [cx, cz] = this._P(rt, xc, 0);
    b.box(cx, (fy + fb) / 2, cz, len, fy - fb, W, C.concrete, dx, dz);
    const S = { top, xw, ya, len, W, x0, x1, xc, fy, fb, cx, cz, hex: rt.color.getHex() };
    if (G.station === 'fixed') this._stationFixed(b, rt, S);
    else if (G.station === 'detach') this._stationDetach(b, rt, S);
    else if (G.station === 'hall') this._stationHall(b, rt, S);
    else this._stationKiosk(b, rt, S);
  }

  /** world point from line coordinates: x along the line from the bottom station, lateral offset, height */
  _at(rt, x, lat, y) { const [px, pz] = this._P(rt, x, lat); return [px, y, pz]; }

  /** operator hut beside the station (outer side), roof in the lift colour */
  _hut(b, rt, S, x, lat, w, d, h, gableRoof) {
    const { dx, dz } = rt;
    const [hx, hz] = this._P(rt, x, lat);
    b.box(hx, S.fy + h / 2 - 0.35, hz, w, h + 0.7, d, C.wood, dx, dz);
    if (gableRoof) b.gable(hx, S.fy + h, hz, w + 0.6, d + 0.6, 1.0, S.hex, dx, dz);
    else b.box(hx, S.fy + h + 0.15, hz, w + 0.5, 0.3, d + 0.5, S.hex, dx, dz);
  }

  /** T-bar: gable shed over two vertical bullwheels (original model) */
  _stationKiosk(b, rt, S) {
    const G = rt.G, { dx, dz } = rt, { xw, ya, len, W, x0, x1, xc, fy, cx, cz, hex } = S;
    const roofY = ya + G.roofAbove;
    for (const x of [x0 + 0.5, x1 - 0.5]) for (const s of [-1, 1]) {
      const [px, pz] = this._P(rt, x, s * (W / 2 - 0.4));
      b.box(px, (fy + roofY) / 2, pz, 0.5, roofY - fy, 0.5, C.wood, dx, dz);
    }
    b.box(cx, roofY + 0.15, cz, len + 0.8, 0.3, W + 0.8, C.woodDark, dx, dz);
    b.gable(cx, roofY + 0.3, cz, len + 1.0, W + 1.0, 0.9 + G.R * 0.35, hex, dx, dz);
    const yc = ya - G.R * 0.7;
    for (const lat of [rt.upLat, -rt.upLat]) {
      const [wx, wz] = this._P(rt, xw, lat);
      b.cylZ(wx, yc, wz, G.R, 0.45, C.dark, dx, dz);
      const [px, pz] = this._P(rt, xw, lat > 0 ? lat + 0.6 : lat - 0.6);
      b.box(px, (fy + yc) / 2, pz, 0.5, yc - fy, 0.5, C.mid, dx, dz);
    }
    const [axx, azz] = this._P(rt, xw, 0);
    b.box(axx, yc, azz, 0.45, 0.45, rt.sep + 0.7, C.mid, dx, dz);
    this._hut(b, rt, S, xc, -(W / 2 + 1.6), 3, 2.4, 2.35, false);
  }

  /** fixed-grip chair: no building, a horizontal bullwheel on a light mast under a small lift-coloured cap */
  _stationFixed(b, rt, S) {
    const { dx, dz } = rt, { xw, ya, W, xc, fy } = S;
    const [mx, mz] = this._P(rt, xw, 0);
    const r = rt.upLat + 0.1;
    b.box(mx, (fy + ya) / 2, mz, 0.6, ya - fy, 0.6, K.towerLight, dx, dz);
    b.cylY(mx, ya, mz, r, 0.3, C.dark, 12);
    b.cylY(mx, ya + 0.5, mz, r + 0.6, 0.45, S.hex, 10);
    b.box(mx, ya + 1.0, mz, 1.3, 0.6, 1.0, K.towerLight, dx, dz);
    this._hut(b, rt, S, xc, -(W / 2 + 1.2), 2.4, 2.2, 2.0, true);
  }

  /**
   * detachable chair: long low hood in the lift colour (glass band, sloped nose over the bullwheel end) on steel
   * posts, the bullwheel showing under it, glazed control room on the outer side. chair6 adds a roof spine.
   */
  _stationDetach(b, rt, S) {
    const G = rt.G, { dx, dz } = rt, { top, xw, ya, len, W, x0, x1, xc, fy, hex } = S;
    const at = (x, lat, y) => this._at(rt, x, lat, y);
    const h0 = ya - 1.0, h1 = ya + G.roofAbove, hw = W / 2, ch = Math.min(1.6, W * 0.14);
    const band = h0 + 1.3;
    // posts (4 corners + middle pair on long hoods)
    const xs = len > 13 ? [x0 + 0.6, xc, x1 - 0.6] : [x0 + 0.6, x1 - 0.6];
    for (const x of xs) for (const s of [-1, 1]) {
      const [px, pz] = this._P(rt, x, s * (hw - 0.35));
      b.box(px, (fy + h0) / 2, pz, 0.45, h0 - fy, 0.45, K.towerDark, dx, dz);
    }
    // hood: skirt + chamfered roof, one lofted section; nose over the bullwheel end
    const prof = [[-hw, h0], [hw, h0], [hw, band], [hw - ch, h1], [-hw + ch, h1], [-hw, band]];
    const nose = prof.map(([l, y]) => [l * 0.8, y > h0 ? y - (y - band) * 0.55 : h0 + 0.4]);
    b.loft(at, x0, prof, x1, prof, hex);
    if (top) b.loft(at, x1, prof, x1 + 1.8, nose, hex);
    else b.loft(at, x0 - 1.8, nose, x0, prof, hex);
    // glass band along both sides (just proud of the hood)
    for (const s of [-1, 1]) {
      const [gx, gz] = this._P(rt, (x0 + x1) / 2, s * (hw + 0.04));
      b.box(gx, (h0 + 0.35 + band - 0.1) / 2, gz, len - 1.2, band - 0.1 - h0 - 0.35, 0.12, K.hoodGlass, dx, dz);
    }
    if (rt.style === 'chair6') { // roof spine: a second, narrower volume on top
      const sw = hw * 0.42, sp = [[-sw, h1 - 0.1], [sw, h1 - 0.1], [sw * 0.75, h1 + 0.9], [-sw * 0.75, h1 + 0.9]];
      b.loft(at, x0 + 1.5, sp, x1 - 1.5, sp, C.white);
    }
    // horizontal bullwheel just under the hood
    const [wx, wz] = this._P(rt, xw, 0);
    b.cylY(wx, h0 - 0.3, wz, rt.upLat + 0.1, 0.35, C.dark, 12);
    // glazed control room on the outer side
    const [hx, hz] = this._P(rt, xc, -(hw + 1.9));
    b.box(hx, fy + 0.9, hz, 3.4, 2.5, 2.8, C.concrete, dx, dz);
    b.box(hx, fy + 2.6, hz, 3.5, 0.9, 2.9, K.hoodGlass, dx, dz);
    b.box(hx, fy + 3.2, hz, 3.9, 0.3, 3.3, hex, dx, dz);
  }

  /** gondola: enclosed hall (stone base, timber walls with a window band) under a big lift-coloured gable roof */
  _stationHall(b, rt, S) {
    const G = rt.G, { dx, dz } = rt, { xw, ya, len, W, x0, x1, xc, fy, cx, cz, hex } = S;
    const roofY = ya + G.roofAbove, hw = W / 2;
    for (const s of [-1, 1]) {
      const [px, pz] = this._P(rt, xc, s * (hw - 0.2));
      b.box(px, fy + 0.9, pz, len, 1.8, 0.5, K.hallBase, dx, dz);
      b.box(px, (fy + 1.8 + roofY) / 2, pz, len, roofY - fy - 1.8, 0.4, K.hall, dx, dz);
      const [gx, gz] = this._P(rt, xc, s * (hw - 0.1));
      b.box(gx, ya - 0.6, gz, len - 2.4, 1.6, 0.42, K.hoodGlass, dx, dz);
    }
    // back wall behind the bullwheel (carriers turn inside), portal beam over the line opening
    const xb = S.top ? x1 + 0.3 : x0 - 0.3, xo = S.top ? x0 + 0.3 : x1 - 0.3;
    const [bwx, bwz] = this._P(rt, xb, 0);
    b.box(bwx, (S.fb + fy + 1.8) / 2, bwz, 0.5, fy + 1.8 - S.fb, W, K.hallBase, dx, dz);
    b.box(bwx, (fy + 1.8 + roofY) / 2, bwz, 0.4, roofY - fy - 1.8, W - 0.2, K.hall, dx, dz);
    const [ox, oz] = this._P(rt, xo, 0);
    b.box(ox, roofY - 0.5, oz, 0.6, 1.0, W, C.woodDark, dx, dz);
    b.box(cx, roofY + 0.15, cz, len + 0.8, 0.3, W + 0.8, C.woodDark, dx, dz);
    b.gable(cx, roofY + 0.3, cz, len + 1.4, W + 1.6, 1.4 + G.R * 0.9, hex, dx, dz);
    const [wx, wz] = this._P(rt, xw, 0);
    b.cylY(wx, ya - 0.4, wz, rt.upLat + 0.1, 0.4, C.dark, 12);
    this._hut(b, rt, S, xc, -(hw + 2.2), 5, 3.4, 3.0, true);
  }

  _carpetVisual(b, rt) {
    const { dx, dz, n, step, gy } = rt;
    const P3 = (i, lat, h) => { const s = i * step; return [rt.ax + dx * s - dz * lat, gy[i] + h, rt.az + dz * s + dx * lat]; };
    for (let i = 0; i < n; i++) {
      b.quadOut(P3(i, -0.85, 0.1), P3(i + 1, -0.85, 0.1), P3(i + 1, 0.85, 0.1), P3(i, 0.85, 0.1), [0, 1, 0], C.belt);
      for (const lat of [-1.0, 1.0]) b.obox(P3(i, lat, 0.3), P3(i + 1, lat, 0.3), 0.14, 0.5, rt.color.getHex());
    }
    for (const [s, gi] of [[-0.9, 0], [rt.Lh + 0.9, n]]) {
      const x = rt.ax + dx * s, z = rt.az + dz * s;
      b.box(x, gy[gi] + 0.55, z, 1.6, 1.1, 2.4, rt.color.getHex(), dx, dz);
    }
  }

  // ------------------------------------------------------------------ picking
  /** @returns {{id:number, distance:number}|null} */
  pick(raycaster) {
    const ray = raycaster.ray;
    let best = null;
    const pr = this._pRay, ps = this._pSeg, v0 = this._v0, v1 = this._v1;
    const test = (rt, thrMin) => {
      const d2 = ray.distanceSqToSegment(v0, v1, pr, ps);
      const td = pr.distanceTo(ray.origin);
      const thr = Math.max(thrMin, td * 0.012);
      if (d2 < thr * thr && (!best || td < best.distance)) best = { id: rt.id, distance: td };
    };
    for (const rt of this.rt.values()) {
      const stride = Math.max(1, Math.round(20 / rt.step));
      const thrMin = Math.max(2.5, rt.sep / 2 + 1.8);
      for (let i = 0; i < rt.n; i += stride) {
        const i2 = Math.min(rt.n, i + stride);
        v0.set(rt.ax + rt.dx * i * rt.step, rt.cy[i], rt.az + rt.dz * i * rt.step);
        v1.set(rt.ax + rt.dx * i2 * rt.step, rt.cy[i2], rt.az + rt.dz * i2 * rt.step);
        test(rt, thrMin);
      }
      v0.set(rt.ax, rt.ay, rt.az); v1.set(rt.ax, rt.cy[0] + 1, rt.az); test(rt, thrMin + 1);
      v0.set(rt.bx, rt.by, rt.bz); v1.set(rt.bx, rt.cy[rt.n] + 1, rt.bz); test(rt, thrMin + 1);
    }
    return best;
  }
}
