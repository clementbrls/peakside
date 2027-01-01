// Piste map, panorama: the resort drawn like an illustrated Alpine "plan des pistes", seen in perspective from the
// valley with the highest summit at the top.
//
// The picture is not a screenshot of the game: a small dedicated scene is built for the poster and rendered once at
// poster size with the game's renderer (its canvas is resized for that one frame, then restored; the game's scene,
// camera and state are not touched):
//  - the relief: a smooth mesh from the heightmap (no low-poly facets), relief x1.3, with an "illustration" shader:
//    white snow, painted hillshade in a few soft steps (blue-violet shade, warm light), warm grey rock where the game
//    has rock or the slope is too steep, pale ice on glaciers, a dark green tint under forests, faded out near the edge
//    of the map so it never shows a hard cut;
//  - forests as symbol trees (dark green cones at the game's tree positions, enlarged), buildings as little houses
//    (walls + roof), villages as a cluster of houses;
//  - a sky gradient behind the summits.
// Then the map layer is drawn on top in 2D from projected points: piste ribbons in their colour with a white outline,
// lifts as dark lines with station squares, names in rounded tags (pistes in their colour, lifts in dark), summit
// altitudes, village names, service pictos, title, stats, legend, north arrow, paper grain and a frame. What a ridge
// hides is found with a ray march on the (exaggerated) heightmap.
//
// Faces the main view hides (pistes on the other side of the mountain) get an inset: a smaller view from the side
// that shows them, in a column of its own on the right of the poster (the poster gets wider), never over the main
// view.
//
// 'unfold' (experimental): the mountain bent round its summit so all its faces show at once (pisteMapUnfold.js).
//
// Viewpoint: 'auto' looks from the valley (the lowest points of the domain) towards the highest summit, like official
// maps, unless too many pistes hide behind ridges from there; then the compass direction that shows the most.
import * as THREE from 'three';
import { t } from '../core/i18n.js';
import { BUILDINGS } from '../config/balance.js';
import { PISTE_COLORS } from './kit.js';
import { realAlt } from '../world/altitude.js';
import {
  U, PAD, HEAD, FOOT, PAPER, INK, MUTED, LIFT_INK, SERVICE, clamp, lerp, shade, font, nextFrame, roundRect,
  Occupancy, collectPisteMap, loadFonts, strokePath, polyLen, lineCircles, placeAlong, drawLift, drawBadge,
  measureSpaced, drawSpaced, drawNorth, drawHeader, drawFooter,
} from './pisteMap.js';
import { makeUnfold, warpData, warpExaggerator, warpRelief } from './pisteMapUnfold.js';

const ELEV = (33 * Math.PI) / 180; // camera above the horizon
const FOV = 30;                     // a long lens: little distortion, like a painted panorama
const EXAG = 1.3;                   // relief exaggeration on the poster

/** viewpoints the player can pick: yaw (camera convention: forward on the ground = (-sin yaw, -cos yaw)) */
export const PANO_VIEWS = { n: Math.PI, e: Math.PI / 2, s: 0, w: -Math.PI / 2 };

const dirOf = (yaw) => new THREE.Vector3(-Math.sin(yaw) * Math.cos(ELEV), -Math.sin(ELEV), -Math.cos(yaw) * Math.cos(ELEV));

/** the poster's height scale: y -> y0 + (y - y0) * EXAG, around the lowest point of the domain */
function exaggerator(data, T) {
  let y0 = Infinity;
  for (const p of data.pistes) for (let i = 1; i < p.P.length; i += 3) y0 = Math.min(y0, p.P[i]);
  for (const l of data.lifts) y0 = Math.min(y0, l.ay);
  if (!Number.isFinite(y0)) y0 = 0;
  const ex = (y) => y0 + (y - y0) * EXAG;
  const hAt = (x, z) => ex(T.heightAt(x, z));
  return { ex, hAt, hMax: ex(T.maxHeight || 0) + 2 };
}

/** points the frame must hold: piste samples, lift stations, buildings near the ski area (flat x, y, z; exaggerated) */
function framePoints(game, data, E, withHomes = false) {
  const out = [];
  for (const p of data.pistes) {
    const A = p.P;
    for (let i = 0; i < A.length; i += 30) out.push(A[i], E.ex(A[i + 1]), A[i + 2]);
    out.push(A[A.length - 3], E.ex(A[A.length - 2]), A[A.length - 1]);
  }
  for (const l of data.lifts) out.push(l.ax, E.ex(l.ay), l.az, l.bx, E.ex(l.by) + 10, l.bz);
  // buildings: only the ones by the ski area (a far hamlet's welcome centre must not drag the frame away)
  const near = (x, z) => {
    for (let i = 0; i < out.length; i += 3) if ((out[i] - x) ** 2 + (out[i + 2] - z) ** 2 < 260 * 260) return true;
    return false;
  };
  const n0 = out.length;
  for (const b of data.buildings) if (!n0 || near(b.x, b.z)) out.push(b.x, E.hAt(b.x, b.z) + 8, b.z);
  // an inset also holds the villages its pistes reach (with room for the name below)
  if (withHomes && n0) {
    for (const h of data.homes) {
      if (!near(h.x, h.z)) continue;
      const y = E.hAt(h.x, h.z) - 40;
      out.push(h.x, y, h.z, h.x - 130, y, h.z, h.x + 130, y, h.z, h.x, y, h.z - 130, h.x, y, h.z + 130); // with its name
    }
  }
  if (!out.length) {
    const h = data.homes[0] || { x: game.terrain.size / 2, z: game.terrain.size / 2 };
    for (const [dx, dz] of [[-350, -350], [350, -350], [-350, 350], [350, 350]]) {
      const x = clamp(h.x + dx, 0, game.terrain.size), z = clamp(h.z + dz, 0, game.terrain.size);
      out.push(x, E.hAt(x, z), z);
    }
  }
  return out;
}

/**
 * A camera looking from `yaw` that frames the points, with room for the title on top and the fade at the bottom.
 * The aspect follows the domain (between 5:4 and 16:10). Returns {cam, aspect, target, dist}.
 */
const MAIN_BOX = { mL: -0.92, mR: 0.92, mB: -0.84, mT: 0.7 };
const INSET_BOX = { mL: -0.86, mR: 0.86, mB: -0.8, mT: 0.72 };
function frameCamera(pts, yaw, box = MAIN_BOX) {
  const cam = new THREE.PerspectiveCamera(FOV, 1.5, 10, 1e5);
  const dir = dirOf(yaw);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let i = 0; i < pts.length; i += 3) {
    x0 = Math.min(x0, pts[i]); x1 = Math.max(x1, pts[i]);
    y0 = Math.min(y0, pts[i + 1]); y1 = Math.max(y1, pts[i + 1]);
    z0 = Math.min(z0, pts[i + 2]); z1 = Math.max(z1, pts[i + 2]);
  }
  const c = new THREE.Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  let d = Math.max(x1 - x0, z1 - z0, 600) * 2.2 + 400;
  const v = new THREE.Vector3(), right = new THREE.Vector3(), up = new THREE.Vector3();
  // wanted NDC box: a little room on the sides, the title band on top, the fade at the bottom
  const { mL, mR, mB, mT } = box;
  let aspect = 1.5;
  for (let it = 0; it < 8; it++) {
    cam.aspect = aspect;
    cam.position.copy(c).addScaledVector(dir, -d);
    cam.lookAt(c);
    cam.updateMatrixWorld(); cam.updateProjectionMatrix();
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (let i = 0; i < pts.length; i += 3) {
      v.set(pts[i], pts[i + 1], pts[i + 2]).project(cam);
      a0 = Math.min(a0, v.x); a1 = Math.max(a1, v.x); b0 = Math.min(b0, v.y); b1 = Math.max(b1, v.y);
    }
    if (it === 1) { // the aspect that suits the domain, then fit again
      const wide = ((a1 - a0) / (mR - mL)) * aspect, high = (b1 - b0) / (mT - mB);
      aspect = clamp(wide / Math.max(1e-6, high), 1.25, 1.6);
      continue;
    }
    const halfH = d * Math.tan((FOV * Math.PI) / 360), halfW = halfH * aspect;
    right.setFromMatrixColumn(cam.matrixWorld, 0); up.setFromMatrixColumn(cam.matrixWorld, 1);
    c.addScaledVector(right, (((a0 + a1) / 2) - (mL + mR) / 2) * halfW);
    c.addScaledVector(up, (((b0 + b1) / 2) - (mB + mT) / 2) * halfH);
    d *= Math.max((a1 - a0) / (mR - mL), (b1 - b0) / (mT - mB), 0.05);
  }
  // a small domain is not blown up: at least ~1.2 km across the middle of the picture (context, sane symbol sizes)
  const dMin = 600 / (Math.tan((FOV * Math.PI) / 360) * aspect);
  if (d < dMin) {
    // the room this makes goes above (more mountain), not into an empty foreground: keep the domain's bottom in place
    d = dMin;
    cam.position.copy(c).addScaledVector(dir, -d);
    cam.lookAt(c); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
    let b0 = Infinity;
    for (let i = 0; i < pts.length; i += 3) b0 = Math.min(b0, v.set(pts[i], pts[i + 1], pts[i + 2]).project(cam).y);
    up.setFromMatrixColumn(cam.matrixWorld, 1);
    c.addScaledVector(up, (b0 - mB) * d * Math.tan((FOV * Math.PI) / 360));
  }
  cam.position.copy(c).addScaledVector(dir, -d);
  cam.lookAt(c);
  cam.near = Math.max(10, d * 0.05);
  cam.far = d * 4 + 20000;
  cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  return { cam, aspect, target: c, dist: d };
}

/** is the world point seen from the camera position C (no terrain in between)? Ray march on the heightmap. */
function seenFrom(E, T, C, x, y, z) {
  const dx = C.x - x, dy = C.y - y, dz = C.z - z, L = Math.hypot(dx, dy, dz);
  let step = Math.max(T.cell * 1.5, 3), s = step * 1.5;
  while (s < L) {
    const f = s / L, py = y + dy * f;
    if (py > E.hMax) return true;
    if (E.hAt(x + dx * f, z + dz * f) > py + 0.8) return false;
    s += step; step *= 1.03;
  }
  return true;
}

/** the classic composition: from the valley (the domain's lowest points) towards its highest summit (null: flat) */
function valleyYaw(data) {
  const P = [];
  for (const p of data.pistes) { const A = p.P; P.push([A[0], A[1], A[2]], [A[A.length - 3], A[A.length - 2], A[A.length - 1]]); }
  for (const l of data.lifts) P.push([l.ax, l.ay, l.az], [l.bx, l.by, l.bz]);
  if (P.length < 2) return null;
  P.sort((a, b) => a[1] - b[1]);
  const top = P[P.length - 1];
  const low = P.slice(0, Math.max(1, Math.ceil(P.length / 4)));
  const lx = low.reduce((s, q) => s + q[0], 0) / low.length, lz = low.reduce((s, q) => s + q[2], 0) / low.length;
  const fx = top[0] - lx, fz = top[2] - lz;
  return Math.hypot(fx, fz) > 80 ? Math.atan2(-fx, -fz) : null;
}

/** the side the built pistes face: camera yaw looking up their average downhill direction (null: no slope) */
function downhillYaw(data) {
  let sx = 0, sz = 0;
  for (const p of data.pistes) {
    const A = p.P;
    for (let i = 6; i < A.length; i += 6) {
      const dy = A[i + 1] - A[i - 5];
      let dx = A[i] - A[i - 6], dz = A[i + 2] - A[i - 4];
      if (dy > 0) { dx = -dx; dz = -dz; }
      sx += dx; sz += dz;
    }
  }
  return Math.hypot(sx, sz) > 1 ? Math.atan2(sx, sz) : null;
}

/** how much of the pistes a viewpoint shows: the share of their samples not hidden behind terrain */
function viewScore(game, data, E, pts, yaw) {
  const { cam } = frameCamera(pts, yaw);
  const T = game.terrain, C = cam.position;
  let total = 0;
  for (const p of data.pistes) total += p.P.length;
  const stride = Math.max(15, Math.round(total / 1800 / 3) * 3); // ~600 samples in all
  let seenN = 0, n = 0;
  for (const p of data.pistes) {
    const A = p.P;
    for (let i = 0; i < A.length; i += stride) { n++; if (seenFrom(E, T, C, A[i], E.ex(A[i + 1]) + 1, A[i + 2])) seenN++; }
  }
  return n ? seenN / n : 1;
}

/** the auto viewpoint (see the header) */
export async function bestPanoYaw(game, data = collectPisteMap(game)) {
  const base = valleyYaw(data) ?? downhillYaw(data) ?? 0;
  if (!data.pistes.length) return base;
  const E = exaggerator(data, game.terrain);
  const pts = framePoints(game, data, E);
  const s0 = viewScore(game, data, E, pts, base);
  if (s0 >= 0.85) return base;
  let best = base, bestS = s0;
  for (let i = 1; i < 8; i++) {
    await nextFrame();
    const yaw = base + (i * Math.PI) / 4;
    const turn = Math.min(i, 8 - i); // eighths of a turn away from the valley side
    const sc = viewScore(game, data, E, pts, yaw) - 0.03 * turn;
    if (sc > bestS + 0.05) { bestS = sc; best = yaw; }
  }
  return best;
}

// ---------------------------------------------------------------------------------------------------------- the scene

const RELIEF_VS = /* glsl */`
attribute vec3 aux; attribute float curv; attribute vec3 orig;
varying vec3 vN; varying vec3 vAux; varying vec3 vW; varying float vCurv; varying vec3 vO;
void main() {
  vN = normal; vAux = aux; vCurv = curv; vO = orig;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
// colours are written as display (sRGB) values: no colour-space conversion in this shader
const RELIEF_FS = /* glsl */`
uniform vec3 uL; uniform vec3 uCam; uniform float uSize; uniform float uFade; uniform float uHaze0; uniform float uHaze1;
varying vec3 vN; varying vec3 vAux; varying vec3 vW; varying float vCurv; varying vec3 vO;
vec3 tone(vec3 sh, vec3 mid, vec3 li, float k) {
  return k < 0.0 ? mix(mid, sh, smoothstep(0.0, -0.9, k)) : mix(mid, li, smoothstep(0.0, 0.75, k));
}
float hash2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2(1.0, 0.0)), f.x), mix(hash2(i + vec2(0.0, 1.0)), hash2(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
  vec3 n = normalize(vN);
  float slope = 1.0 - n.y; // 0 flat .. ~0.5 at 60 deg
  // light relative to flat ground: flat = neutral, slopes facing the sun warm, the others blue-violet
  float k = clamp((dot(n, uL) - uL.y) * 3.2, -1.0, 1.0);
  // painted look: a few soft steps blended with the smooth light
  float f = k * 2.5;
  k = mix(k, (floor(f) + smoothstep(0.25, 0.75, fract(f))) / 2.5, 0.2);
  // snow streaks down the fall line, stronger on steep slopes; a gentle large-scale mottling on the flats
  vec2 fall = length(n.xz) > 1e-3 ? normalize(n.xz) : vec2(0.0, 1.0);
  vec2 sp = vec2(dot(vW.xz, vec2(-fall.y, fall.x)) * 0.07, dot(vW.xz, fall) * 0.006);
  float streak = (vnoise(sp) - 0.5) * smoothstep(0.03, 0.3, slope);
  float mottle = vnoise(vW.xz * 0.004) - 0.5;
  k += streak * 0.2 + mottle * 0.05;
  vec3 snow = tone(vec3(0.49, 0.55, 0.80), vec3(0.90, 0.925, 0.975), vec3(1.0, 0.965, 0.89), k);
  vec3 rock = tone(vec3(0.36, 0.35, 0.44), vec3(0.58, 0.53, 0.48), vec3(0.76, 0.67, 0.56), k);
  vec3 ice = tone(vec3(0.50, 0.63, 0.84), vec3(0.78, 0.88, 0.96), vec3(0.93, 0.97, 1.0), k);
  vec3 wood = tone(vec3(0.30, 0.39, 0.42), vec3(0.47, 0.56, 0.48), vec3(0.62, 0.68, 0.53), k);
  // steeper snow a little cooler and darker
  snow = mix(snow, snow * vec3(0.88, 0.9, 0.97), smoothstep(0.08, 0.4, slope));
  float steep = smoothstep(0.66, 0.52, n.y);
  vec3 c = mix(snow, ice, clamp(vAux.y, 0.0, 1.0) * 0.8);
  c = mix(c, wood, clamp(vAux.z, 0.0, 1.0) * 0.5);
  c = mix(c, rock, smoothstep(0.35, 0.7, max(vAux.x, steep)));
  c = mix(c, vec3(0.44, 0.70, 0.87), smoothstep(1.0, 1.8, vAux.y)); // lakes
  // hollows in a blue shade, crests lit (curvature from the heightmap)
  float hollow = clamp(vCurv, 0.0, 1.0), crest = clamp(-vCurv, 0.0, 1.0);
  c = mix(c, c * vec3(0.78, 0.82, 0.95), hollow * 0.7);
  c = mix(c, min(vec3(1.0), c * 1.07 + 0.03), crest * 0.8);
  // aerial perspective: further away is paler and bluer
  float dist = distance(vW, uCam);
  c = mix(c, vec3(0.86, 0.91, 0.98), smoothstep(uHaze0, uHaze1, dist) * 0.5);
  // never a hard cut at the edge of the map (world position: vO.xy) nor at the seam of an unfolded view (vO.z)
  float e = min(min(vO.x, vO.y), min(uSize - vO.x, uSize - vO.y));
  gl_FragColor = vec4(c, smoothstep(0.0, uFade, e) * vO.z);
}`;
const SKY_VS = /* glsl */`
varying float vY;
void main() { vY = position.y * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.9999, 1.0); }`;
const SKY_FS = /* glsl */`
varying float vY;
void main() { gl_FragColor = vec4(mix(vec3(0.965, 0.975, 0.99), vec3(0.70, 0.81, 0.94), smoothstep(0.25, 1.0, vY)), 1.0); }`;

/** smooth relief mesh from the heightmap (exaggerated) with rock / ice or lake / forest per vertex; chunked */
async function buildRelief(game, E, tick) {
  const T = game.terrain, V = T.V, n = T.n, H = T.heights;
  const k = Math.max(1, Math.ceil(T.size / 1100 / T.cell)), s = T.cell * k;
  const N = Math.floor(n / k) + 1;
  const pos = new Float32Array(N * N * 3), nor = new Float32Array(N * N * 3), aux = new Float32Array(N * N * 3);
  const orig = new Float32Array(N * N * 3); // world x, z (edge fade) and a fade factor (1; the seam of an unfolded view)
  const hy = new Float32Array(N * N);
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const vi = i * k * V + j * k, q = i * N + j;
      hy[q] = E.ex(H[vi]);
      pos[q * 3] = j * s; pos[q * 3 + 1] = hy[q]; pos[q * 3 + 2] = i * s;
      orig[q * 3] = j * s; orig[q * 3 + 1] = i * s; orig[q * 3 + 2] = 1;
      aux[q * 3] = T.rock ? T.rock[vi] : 0;
      aux[q * 3 + 1] = T.lakes && T.lakeAt(j * s, i * s) ? 3 : T.glacier ? T.glacier[vi] : 0; // 3 = lake
    }
    if (i % 64 === 0 && await tick()) return null;
  }
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const q = i * N + j;
    const nx = hy[i * N + Math.max(0, j - 1)] - hy[i * N + Math.min(N - 1, j + 1)];
    const nz = hy[Math.max(0, i - 1) * N + j] - hy[Math.min(N - 1, i + 1) * N + j];
    const ny = 2 * s, l = Math.hypot(nx, ny, nz);
    nor[q * 3] = nx / l; nor[q * 3 + 1] = ny / l; nor[q * 3 + 2] = nz / l;
  }
  // forest density: trees counted per vertex, blurred twice
  const tr = game.trees;
  if (tr?.count) {
    let d = new Float32Array(N * N);
    for (let i = 0; i < tr.count; i++) {
      if (tr._removed?.[i]) continue;
      const j = Math.round(tr.x[i] / s), ii = Math.round(tr.z[i] / s);
      if (j >= 0 && j < N && ii >= 0 && ii < N) d[ii * N + j]++;
    }
    for (let pass = 0; pass < 2; pass++) {
      const o = new Float32Array(N * N);
      for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
        let a = 0, c = 0;
        for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
          const y = i + di, x = j + dj;
          if (y >= 0 && y < N && x >= 0 && x < N) { a += d[y * N + x]; c++; }
        }
        o[i * N + j] = a / c;
      }
      d = o;
      if (await tick()) return null;
    }
    const full = (s * s) / 30; // ~ one tree per 30 m2: a dense forest
    for (let q = 0; q < N * N; q++) aux[q * 3 + 2] = Math.min(1, d[q] / full);
  }
  // curvature: the height blurred over ~60 m minus the height (> 0 in hollows, < 0 on crests), scaled to about -1..1
  let curvAttr;
  {
    const R = Math.max(2, Math.round(60 / s));
    let a = Float32Array.from(hy);
    for (const horiz of [true, false]) {
      const o2 = new Float32Array(N * N);
      for (let i = 0; i < N; i++) {
        let acc = 0, cnt = 0;
        const at = (j) => (horiz ? a[i * N + j] : a[j * N + i]);
        for (let j = 0; j < Math.min(N, R + 1); j++) { acc += at(j); cnt++; }
        for (let j = 0; j < N; j++) {
          const q = horiz ? i * N + j : j * N + i;
          o2[q] = acc / cnt;
          const add = j + R + 1, rem = j - R;
          if (add < N) { acc += at(add); cnt++; }
          if (rem >= 0) { acc -= at(rem); cnt--; }
        }
      }
      a = o2;
      if (await tick()) return null;
    }
    const cv = new Float32Array(N * N), scale = 1 / (R * s * 0.08);
    for (let q = 0; q < N * N; q++) cv[q] = Math.max(-1, Math.min(1, (a[q] - hy[q]) * scale));
    curvAttr = new THREE.BufferAttribute(cv, 1);
  }
  const idx = new Uint32Array((N - 1) * (N - 1) * 6);
  let w = 0;
  for (let i = 0; i < N - 1; i++) for (let j = 0; j < N - 1; j++) {
    const a = i * N + j, b = a + 1, c = a + N, e = c + 1;
    idx[w++] = a; idx[w++] = c; idx[w++] = b; idx[w++] = b; idx[w++] = c; idx[w++] = e;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('aux', new THREE.BufferAttribute(aux, 3));
  geo.setAttribute('curv', curvAttr);
  geo.setAttribute('orig', new THREE.BufferAttribute(orig, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

/** small deterministic random */
const hash = (a, b) => { const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return x - Math.floor(x); };

/** the poster scene: relief, symbol trees, little houses, village clusters, lights, sky. Returns {scene, dispose} */
async function buildScene(game, data, E, cam, L, pxPerM, tick, geo, warp = null) {
  const T = game.terrain, scene = new THREE.Scene(), disposables = [];
  const C = cam.position;
  const dTarget = cam.position.distanceTo(new THREE.Vector3(T.size / 2, 0, T.size / 2));
  const relief = new THREE.Mesh(geo, new THREE.ShaderMaterial({
    vertexShader: RELIEF_VS, fragmentShader: RELIEF_FS, transparent: true,
    uniforms: {
      uL: { value: L.clone() }, uCam: { value: C.clone() }, uSize: { value: T.size }, uFade: { value: T.size * 0.06 },
      uHaze0: { value: dTarget * 0.9 }, uHaze1: { value: dTarget * 2.2 },
    },
  }));
  relief.renderOrder = 0;
  scene.add(relief);
  disposables.push(relief.material); // the relief geometry is shared by the main view and the insets

  const sky = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ vertexShader: SKY_VS, fragmentShader: SKY_FS, depthTest: false, depthWrite: false }));
  sky.frustumCulled = false; sky.renderOrder = -1;
  scene.add(sky);
  disposables.push(sky.geometry, sky.material);

  scene.add(new THREE.HemisphereLight(0xf4f6ff, 0x7d8bb0, 1.6));
  const sun = new THREE.DirectionalLight(0xfff3e0, 1.9);
  sun.position.copy(L).multiplyScalar(1000);
  scene.add(sun);

  // forests: symbol trees, a few pixels tall at least
  const tr = game.trees, m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3();
  const minH = 9 / Math.max(1e-3, pxPerM);
  if (tr?.count) {
    const cone = new THREE.ConeGeometry(0.5, 1, 6).translate(0, 0.5, 0);
    const mat = new THREE.MeshLambertMaterial({ color: 0x2c5a48, flatShading: true });
    let live = 0;
    for (let i = 0; i < tr.count; i++) if (!tr._removed?.[i]) live++;
    // when the symbols get much bigger than the trees, draw fewer of them (the forest tint fills in)
    const keep = clamp((10 / minH) ** 2 * 3, 0.12, 1);
    const im = new THREE.InstancedMesh(cone, mat, live);
    let w = 0;
    for (let i = 0; i < tr.count; i++) {
      if (tr._removed?.[i]) continue;
      if (keep < 1 && hash(i, 7.3) > keep) continue;
      const h = Math.max(11 * (tr.scale?.[i] || 1), minH) * (0.85 + 0.3 * hash(i, 1.7));
      const ty = E.ex(tr.y?.[i] ?? T.heightAt(tr.x[i], tr.z[i])) - 0.12 * h;
      if (warp) {
        const wt = warp.fwd(tr.x[i], tr.z[i]);
        if (wt.fade < 0.5 || hash(i, 4.1) > wt.squeeze * 1.6) continue; // thinned where the fan squeezes
        p.set(wt.x, ty, wt.z);
      } else p.set(tr.x[i], ty, tr.z[i]);
      sc.set(h * 0.55, h, h * 0.55);
      m.compose(p, q, sc);
      im.setMatrixAt(w++, m);
      if ((i & 16383) === 0 && await tick()) { cone.dispose(); mat.dispose(); return null; }
    }
    im.count = w;
    scene.add(im);
    disposables.push(cone, mat);
  }

  // houses: the game's buildings, and a cluster for each village
  const houses = [];
  for (const b of data.buildings) {
    const def = BUILDINGS[b.type];
    houses.push({ x: b.x, z: b.z, w: def.w || 10, d: def.d || 10, rot: b.rot || 0 });
  }
  for (const [vi, h] of data.homes.entries()) {
    const n = 12;
    for (let i = 0; i < n; i++) {
      const a = hash(vi, i) * Math.PI * 2, r = 22 + 70 * Math.sqrt(hash(i, vi + 3.1));
      const x = h.x + Math.cos(a) * r, z = h.z + Math.sin(a) * r;
      const wx = warp ? warp.inv(x, z) : [x, z];
      if (!wx || T.rockAt(wx[0], wx[1]) > 0.3) continue;
      houses.push({ x, z, w: 10 + 6 * hash(i, 2), d: 8 + 5 * hash(i, 5), rot: hash(i, 9) * Math.PI });
    }
  }
  if (houses.length) {
    const box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    const roof = new THREE.ConeGeometry(Math.SQRT1_2, 1, 4).rotateY(Math.PI / 4).translate(0, 0.5, 0);
    const wm = new THREE.MeshLambertMaterial({ color: 0xeadcc4 }), rm = new THREE.MeshLambertMaterial({ color: 0x9c4a3f, flatShading: true });
    const wi = new THREE.InstancedMesh(box, wm, houses.length), ri = new THREE.InstancedMesh(roof, rm, houses.length);
    const minW = 6 / Math.max(1e-3, pxPerM);
    houses.forEach((hs, i) => {
      const f = clamp(minW / Math.max(hs.w, hs.d), 1.3, 3.5);
      const w = hs.w * f, d = hs.d * f, wallH = Math.min(w, d) * 0.45, y = E.hAt(hs.x, hs.z) - 1;
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), hs.rot);
      m.compose(p.set(hs.x, y, hs.z), q, sc.set(w, wallH, d)); wi.setMatrixAt(i, m);
      m.compose(p.set(hs.x, y + wallH, hs.z), q, sc.set(w * 1.1, Math.min(w, d) * 0.5, d * 1.1)); ri.setMatrixAt(i, m);
    });
    scene.add(wi, ri);
    disposables.push(box, roof, wm, rm);
  }
  return { scene, dispose: () => disposables.forEach((o) => o.dispose()) };
}

/** renders `scene` from `cam` at w x h with the game's renderer, into a 2D canvas; the renderer is restored. Sync. */
function shoot(game, scene, cam, w, h) {
  const r = game.renderer;
  const size = r.getSize(new THREE.Vector2()), pr = r.getPixelRatio();
  const clear = r.getClearColor(new THREE.Color()), clearA = r.getClearAlpha(), shadows = r.shadowMap.enabled;
  const out = document.createElement('canvas');
  out.width = w; out.height = h;
  try {
    r.shadowMap.enabled = false;
    r.setPixelRatio(1);
    r.setSize(w, h, false);
    r.setClearColor(0xffffff, 1);
    r.render(scene, cam);
    out.getContext('2d').drawImage(r.domElement, 0, 0, w, h);
  } finally {
    r.shadowMap.enabled = shadows;
    r.setClearColor(clear, clearA);
    r.setPixelRatio(pr);
    r.setSize(size.x, size.y, false);
    game.render?.();
  }
  return out;
}

/** a rounded name tag, centred at (0, 0) in the current transform */
function tag(ctx, text, fs, fill, ink, border) {
  const tw = ctx.measureText(text).width, h = fs * 1.32, w = tw + fs * 0.75;
  roundRect(ctx, -w / 2, -h / 2, w, h, h / 2);
  ctx.fillStyle = fill; ctx.fill();
  if (border) { ctx.lineWidth = 0.9 * U; ctx.strokeStyle = border; ctx.stroke(); }
  ctx.fillStyle = ink; ctx.fillText(text, 0, fs * 0.04);
}

/** a light paper grain over the whole poster */
function grain(ctx, W, H) {
  const g = document.createElement('canvas');
  g.width = g.height = 128;
  const gc = g.getContext('2d'), id = gc.createImageData(128, 128);
  for (let i = 0; i < id.data.length; i += 4) {
    const v = hash(i, 3.3) < 0.5 ? 0 : 255;
    id.data[i] = id.data[i + 1] = id.data[i + 2] = v; id.data[i + 3] = 3 + 7 * hash(i, 8.1);
  }
  gc.putImageData(id, 0, 0);
  ctx.save();
  ctx.fillStyle = ctx.createPattern(g, 'repeat');
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
}

/**
 * What a view shows, without drawing it: the indices of the `watch` pistes (all if null) left mostly behind the relief
 * (> 25 % of their samples in the frame hidden), and the poster points that hold pistes or lifts.
 */
function survey(game, data, E, fc, W, Hr, watch) {
  const { cam } = fc, T = game.terrain, C = cam.position, v3 = new THREE.Vector3();
  const proj = (x, y, z) => { v3.set(x, y, z).project(cam); return [(v3.x + 1) * 0.5 * W, (1 - v3.y) * 0.5 * Hr, v3.z < 1]; };
  const hidden = [], content = [];
  for (const [n, p] of data.pistes.entries()) {
    const A = p.P, step = Math.max(3, Math.floor(A.length / 3 / 60) * 3);
    let nIn = 0, nHid = 0;
    for (let i = 0; i < A.length; i += step) {
      const y = E.ex(A[i + 1]), q = proj(A[i], y, A[i + 2]);
      if (!(q[2] && q[0] >= 0 && q[0] <= W && q[1] >= 0 && q[1] <= Hr)) continue;
      nIn++;
      if (seenFrom(E, T, C, A[i], y + 1, A[i + 2])) content.push([q[0], q[1]]); else nHid++;
    }
    if ((!watch || watch.has(n)) && nIn && nHid / nIn > 0.25) hidden.push(n);
  }
  for (const l of data.lifts) for (let f = 0; f <= 1; f += 0.1) {
    const q = proj(lerp(l.ax, l.bx, f), E.ex(lerp(l.ay, l.by, f)) + 6, lerp(l.az, l.bz, f));
    if (q[2]) content.push([q[0], q[1]]);
  }
  return { hidden, content };
}

/**
 * One perspective view of the resort, illustrated and labelled, into its own canvas (W x Hr): the main poster view,
 * or a smaller inset for a face the main view cannot show. Returns {canvas, hidden, content} or null when cancelled:
 * `hidden`, the indices (in data.pistes) of the `watch` pistes left mostly behind the relief (> 25 % of their samples in
 * the frame); `content`, poster points holding something (pistes, lifts, names) to keep insets off them.
 */
async function panel(game, data, E, geo, fc, W, Hr, o) {
  const { cam, target, dist, aspect } = fc;
  const T = game.terrain, k = o.k || 1, inset = !!o.inset;
  const pxPerM = W / (2 * dist * Math.tan((FOV * Math.PI) / 360) * aspect);
  // light from the left of the picture, a little from the viewer's side, 40 deg high
  const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
  const back = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 2).setY(0).normalize();
  const L = right.clone().multiplyScalar(-0.8).addScaledVector(back, 0.45).setY(0).normalize();
  L.multiplyScalar(Math.cos(0.7)).setY(Math.sin(0.7));
  const built = await buildScene(game, data, E, cam, L, pxPerM, () => o.tick(), geo, o.warp);
  if (!built || o.cancelled()) { built?.dispose(); return null; }
  await nextFrame();
  let shot;
  try { shot = shoot(game, built.scene, cam, W, Hr); } finally { built.dispose(); }
  await nextFrame();
  if (o.cancelled()) return null;

  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = Hr;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(shot, 0, 0);
  shot.width = shot.height = 0;
  const content = [];

  // ---- map layer: projection + visibility
  const C = cam.position, v3 = new THREE.Vector3();
  const proj = (x, y, z) => { v3.set(x, y, z).project(cam); return [(v3.x + 1) * 0.5 * W, (1 - v3.y) * 0.5 * Hr, v3.z < 1]; };
  const inFrame = (q) => q[2] && q[0] >= 0 && q[0] <= W && q[1] >= 0 && q[1] <= Hr;
  const seen = (x, y, z) => seenFrom(E, T, C, x, y, z);
  const runsOf = (pts2) => { const out = []; let cur = null; for (const q of pts2) { if (q[2]) { if (!cur) out.push(cur = []); cur.push(q); } else cur = null; } return out.filter((r) => r.length >= 2); };

  // pistes: visible stretches, sampled ~every 2 px
  const lw = clamp((W / 1000) * 3.6, 2.6 * U * k, 4.4 * U * k);
  const pisteRuns = [], hidden = [];
  for (const [n, p] of data.pistes.entries()) {
    const A = p.P, pts2 = [];
    let last = null, nIn = 0, nHid = 0;
    for (let i = 0; i < A.length; i += 3) {
      const y = E.ex(A[i + 1]);
      const q = proj(A[i], y, A[i + 2]);
      if (last && Math.hypot(q[0] - last[0], q[1] - last[1]) < 2 && i !== A.length - 3) continue;
      const front = inFrame(q), vis = q[2] && seen(A[i], y + 1, A[i + 2]);
      q[2] = vis;
      pts2.push(q); last = q;
      if (front) { nIn++; if (!vis) nHid++; }
      if (vis && front) content.push([q[0], q[1]]);
    }
    if ((!o.watch || o.watch.has(n)) && nIn && nHid / nIn > 0.25) hidden.push(n);
    pisteRuns.push({ p, runs: runsOf(pts2) });
    if (await o.tick()) return null;
  }
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const q of pisteRuns) for (const r of q.runs) strokePath(ctx, r, 'rgba(255,255,255,0.96)', lw + 2.4 * U * k);
  for (let d = 0; d <= 3; d++) for (const q of pisteRuns) if (q.p.diff === d) for (const r of q.runs) strokePath(ctx, r, PISTE_COLORS[d], lw);

  // lifts: the cable between the stations (a little above them), hidden behind ridges
  const occ = new Occupancy(16 * U * k);
  const liftRuns = data.lifts.map((l) => {
    const ay = E.ex(l.ay), by = E.ex(l.by);
    const a = proj(l.ax, ay + 6, l.az), b = proj(l.bx, by + 6, l.bz);
    const n = clamp(Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / (4 * U * k)), 2, 300), pts2 = [];
    for (let s = 0; s <= n; s++) {
      const f = s / n, x = lerp(l.ax, l.bx, f), z = lerp(l.az, l.bz, f), y = Math.max(lerp(ay, by, f) + 6, E.hAt(x, z) + 2);
      const q = proj(x, y, z);
      q[2] = q[2] && seen(x, y, z);
      pts2.push(q);
      if (q[2]) content.push([q[0], q[1]]);
    }
    return { l, a, b, aOk: pts2[0][2], bOk: pts2[n][2], runs: runsOf(pts2) };
  });
  for (const L2 of liftRuns) for (const r of L2.runs) drawLift(ctx, L2.l.type, r[0], r[r.length - 1]);
  const stR = 2.5 * U * k;
  for (const L2 of liftRuns) for (const [q, ok, r] of [[L2.a, L2.aOk, stR], [L2.b, L2.bOk, stR * 0.85]]) {
    if (!ok) continue;
    ctx.fillStyle = LIFT_INK; ctx.lineWidth = 1.1 * U * k; ctx.strokeStyle = '#fff';
    ctx.fillRect(q[0] - r, q[1] - r, 2 * r, 2 * r); ctx.strokeRect(q[0] - r, q[1] - r, 2 * r, 2 * r);
    occ.add([[q[0], q[1], r + 1.5 * U * k]]);
  }

  // no names under the title / north arrow, in the fade (main view) or under the inset's title tag
  const fadeH = inset ? 0 : 30 * U;
  const naR = (inset ? 11 : 17) * U, na = inset ? [W - naR - 8 * U, naR + 8 * U] : [W - PAD - naR - 6 * U, HEAD + naR + 4 * U];
  occ.add([[na[0], na[1], naR + 3 * U]]);
  const top0 = inset ? 24 * U : HEAD * 0.9; // nothing written above this
  if (inset) occ.add(lineCircles(0, 12 * U, W * 0.6, 12 * U, 14 * U));
  else occ.add(lineCircles(0, HEAD * 0.55, W, HEAD * 0.55, HEAD * 0.6));
  const LF = { mx: 0, my: 0, mw: W, mh: Hr - fadeH * 0.7 };

  // summits: the highest top stations, up to 3, well apart, in the upper part of the domain, with their altitude
  const tops = data.lifts.map((l) => ({ x: l.bx, y: l.by, z: l.bz })).sort((a, b) => b.y - a.y);
  const ext = o.ext;
  const marks = [], minSep = Math.max(500, ext * 0.18), sfs = 10.5 * U * k;
  const yLo = tops.length ? Math.min(...data.lifts.map((l) => l.ay)) : 0;
  for (const tp of tops) {
    if (marks.length >= 3 || tp.y < tops[0].y - 0.3 * (tops[0].y - yLo)) break;
    if (marks.some((m2) => Math.hypot(m2.wx - tp.x, m2.wz - tp.z) < minSep)) continue;
    const y = E.ex(tp.y);
    const q = proj(tp.x, y, tp.z);
    if (!inFrame(q) || !seen(tp.x, y + 12, tp.z)) continue;
    const txt = `\u25B2 ${Math.round(realAlt(tp.y) / 10) * 10}\u202fm`;
    ctx.font = font(900, sfs);
    const tw = ctx.measureText(txt).width + sfs;
    for (const dy of [-15, -26, 15]) {
      const ty = q[1] + dy * U * k, cs = lineCircles(q[0] - tw / 2, ty, q[0] + tw / 2, ty, sfs * 0.7);
      if (ty > top0 && occ.free(cs)) { occ.add(cs); marks.push({ x: q[0], y: ty, txt, gx: q[0], gy: q[1], wx: tp.x, wz: tp.z }); break; }
    }
  }

  // villages
  const vfs = 15 * U * k, village = [];
  for (const h of data.homes) {
    if (!h.name) continue;
    const gy = E.hAt(h.x, h.z);
    const q = proj(h.x, gy, h.z);
    if (!q[2] || q[0] < 0 || q[0] > W || q[1] < top0 || q[1] > LF.mh || !seen(h.x, gy + 6, h.z)) continue;
    const y = q[1] + 16 * U * k;
    ctx.font = font(900, vfs);
    const txt = h.name.toUpperCase(), tw = measureSpaced(ctx, txt, 0.08 * vfs);
    const edge = tw / 2 + vfs * 0.6 + 30 * U * k, px = clamp(q[0], edge, W - edge); // the whole name on the picture
    occ.add(lineCircles(px - tw / 2, y, px + tw / 2, y, vfs * 0.62));
    village.push({ txt, px, py: y });
    content.push([px, y]);
  }
  // service pictos above their building
  const badgeR = 8.5 * U * k, badges = [];
  const svc = data.buildings.filter((b) => SERVICE[b.type]).sort((a, b) => (a.type === 'home' ? -1 : 0) - (b.type === 'home' ? -1 : 0));
  for (const b of svc) {
    const gy = E.hAt(b.x, b.z);
    const q = proj(b.x, gy + 10, b.z);
    if (!inFrame(q) || !seen(b.x, gy + 5, b.z)) continue;
    for (const [ox, oy] of [[0, -1.5], [1.6, -1.1], [-1.6, -1.1], [0, -3], [2.2, 0], [-2.2, 0]]) {
      const c = [[q[0] + ox * badgeR, q[1] + oy * badgeR, badgeR + 1.2 * U * k]];
      if (c[0][1] < top0 || c[0][1] > LF.mh || c[0][0] < badgeR || c[0][0] > W - badgeR) continue;
      if (occ.free(c)) { occ.add(c); badges.push({ type: b.type, x: c[0][0], y: c[0][1], ax: q[0], ay: q[1] }); break; }
    }
  }
  // names in tags, by importance (length on the poster); a name that does not fit is left out
  const pfs = 10.5 * U * k, lfs = 9.5 * U * k, cand = [];
  for (const q of pisteRuns) for (const r of q.runs) cand.push({ kind: 'piste', q, r, imp: polyLen(r) });
  for (const L2 of liftRuns) for (const r of L2.runs) cand.push({ kind: 'lift', L: L2, r, imp: polyLen(r) * 1.15 });
  cand.sort((a, b) => b.imp - a.imp);
  const done = new Set(), labels = [];
  for (const c of cand) {
    const key = c.kind === 'piste' ? c.q : c.L;
    if (done.has(key)) continue;
    if (c.kind === 'piste') {
      if (!c.q.p.name) continue;
      ctx.font = font(800, pfs);
      const lab = placeAlong(c.r, ctx.measureText(c.q.p.name).width + pfs * 1.1, pfs * 1.15, occ, LF);
      if (lab) { done.add(key); labels.push({ ...lab, text: c.q.p.name, fs: pfs, w: 800, style: '', fill: PISTE_COLORS[c.q.p.diff], ink: '#fff', border: 'rgba(255,255,255,0.95)' }); }
    } else {
      if (!c.L.l.name) continue;
      ctx.font = font(700, lfs, 'italic');
      const lab = placeAlong([c.r[0], c.r[c.r.length - 1]], ctx.measureText(c.L.l.name).width + lfs * 1.1, lfs * 1.15, occ, LF, 1.25 * lfs);
      if (lab) { done.add(key); labels.push({ ...lab, text: c.L.l.name, fs: lfs, w: 700, style: 'italic', fill: 'rgba(255,255,255,0.94)', ink: LIFT_INK, border: LIFT_INK }); }
    }
  }
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const L2 of labels) {
    if (L2.y < top0) continue;
    ctx.save(); ctx.translate(L2.x, L2.y); ctx.rotate(L2.ang);
    ctx.font = font(L2.w, L2.fs, L2.style);
    tag(ctx, L2.text, L2.fs, L2.fill, L2.ink, L2.border);
    ctx.restore();
    content.push([L2.x, L2.y]);
  }
  for (const B of badges) drawBadge(ctx, B, badgeR);
  for (const m2 of marks) {
    ctx.beginPath(); ctx.moveTo(m2.gx, m2.gy); ctx.lineTo(m2.gx, m2.y); ctx.lineWidth = 1.2 * U * k; ctx.strokeStyle = INK; ctx.stroke();
    ctx.save(); ctx.translate(m2.x, m2.y); ctx.font = font(900, sfs); tag(ctx, m2.txt, sfs, INK, '#fff', null); ctx.restore();
  }
  for (const v of village) {
    ctx.font = font(900, vfs);
    const tw = measureSpaced(ctx, v.txt, 0.08 * vfs) + vfs * 1.2, th = vfs * 1.5;
    roundRect(ctx, v.px - tw / 2, v.py - th / 2, tw, th, 4 * U * k);
    ctx.fillStyle = 'rgba(255,251,242,0.92)'; ctx.fill(); ctx.lineWidth = 1.2 * U * k; ctx.strokeStyle = INK; ctx.stroke();
    drawSpaced(ctx, v.txt, v.px, v.py, 0.08 * vfs, INK, 0);
  }

  if (!inset) {
    // a veil of paper over the sky for the title, a fade at the bottom into the footer
    const veil = ctx.createLinearGradient(0, 0, 0, HEAD * 1.25);
    veil.addColorStop(0, 'rgba(247,249,253,0.9)'); veil.addColorStop(0.7, 'rgba(247,249,253,0.5)'); veil.addColorStop(1, 'rgba(247,249,253,0)');
    ctx.fillStyle = veil; ctx.fillRect(0, 0, W, HEAD * 1.25);
    const fade = ctx.createLinearGradient(0, Hr - fadeH, 0, Hr);
    fade.addColorStop(0, 'rgba(247,249,253,0)'); fade.addColorStop(1, PAPER);
    ctx.fillStyle = fade; ctx.fillRect(0, Hr - fadeH, W, fadeH);
  }
  // north on the picture: project a short northward step from the middle of the view
  let a = proj(target.x, target.y, target.z), b = proj(target.x, target.y, target.z - dist * 0.05);
  const w0 = o.warp && o.warp.inv(target.x, target.z);
  if (w0) { // unfolded: the local north at the middle of the view
    const w1 = o.warp.fwd(w0[0], w0[1] - dist * 0.05);
    b = proj(w1.x, target.y, w1.z);
  }
  drawNorth(ctx, na[0], na[1], naR, Math.atan2(b[0] - a[0], -(b[1] - a[1])));
  return { canvas, hidden, content };
}

/** the side of the mountain a view from `yaw` shows (where the viewer stands): a compass key n, ne, e... */
function faceKey(yaw) {
  const deg = ((Math.atan2(Math.sin(yaw), -Math.cos(yaw)) * 180) / Math.PI + 360) % 360;
  return ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'][Math.round(deg / 45) % 8];
}

/** for pistes the main view hides: the view that shows them best, from their own valley side if it can */
function insetYaw(game, data, E, idx, mainYaw) {
  const sub = { ...data, pistes: idx.map((i) => data.pistes[i]), lifts: [] };
  const pts = framePoints(game, sub, E);
  const base = valleyYaw(sub) ?? downhillYaw(sub);
  const far = (y) => Math.abs(Math.atan2(Math.sin(y - mainYaw), Math.cos(y - mainYaw))) > Math.PI / 3; // not the main side
  let best = null, bestS = -1;
  const cands = [];
  if (base != null) cands.push(base);
  for (let i = 0; i < 8; i++) cands.push((i * Math.PI) / 4);
  for (const [i, yaw] of cands.entries()) {
    if (!far(yaw)) continue;
    const near = base == null ? 0 : Math.abs(Math.atan2(Math.sin(yaw - base), Math.cos(yaw - base)));
    const s = viewScore(game, sub, E, pts, yaw) - 0.04 * (near / (Math.PI / 4)) + (i === 0 ? 0.02 : 0);
    if (s > bestS) { bestS = s; best = yaw; }
  }
  return best;
}

/**
 * The panorama poster: the main view, and up to 2 insets for faces of the mountain it hides.
 * @param {object} game
 * @param {{view?:'auto'|'n'|'e'|'s'|'w', insets?:boolean, onProgress?:(f:number)=>void, isCancelled?:()=>boolean}} [opts]
 * @returns {Promise<{canvas:HTMLCanvasElement, yaw:number, insets:number}|null>} null when cancelled
 */
export async function renderPanoMap(game, opts = {}) {
  const cancelled = opts.isCancelled || (() => false);
  const progress = opts.onProgress || (() => {});
  await loadFonts();
  let data = collectPisteMap(game);
  let E = exaggerator(data, game.terrain);
  progress(0.05);
  // unfolded (experimental): the mountain bent round its summit so that its faces show at once; no insets
  const warp = opts.view === 'unfold' ? makeUnfold(data, game.terrain) : null;
  if (warp) { data = warpData(data, warp); E = warpExaggerator(E, warp); }
  const yaw = warp ? warp.yaw
    : opts.view && PANO_VIEWS[opts.view] != null ? PANO_VIEWS[opts.view] : await bestPanoYaw(game, data);
  if (cancelled()) return null;
  progress(0.15);
  const pts = framePoints(game, data, E, true);
  const fc = frameCamera(pts, yaw);
  // poster size: wider for a bigger domain (room for the names), within the canvas budget (iOS: < 16.7 Mpx)
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let i = 0; i < pts.length; i += 3) { x0 = Math.min(x0, pts[i]); x1 = Math.max(x1, pts[i]); z0 = Math.min(z0, pts[i + 2]); z1 = Math.max(z1, pts[i + 2]); }
  const ext = Math.max(x1 - x0, z1 - z0, 600);
  const maxDim = Math.min(4096, game.renderer.capabilities?.maxTextureSize || 4096);
  let W = Math.round(clamp(ext * 0.7, 2000, Math.min(3600, maxDim)));
  let Hr = Math.round(W / fc.aspect);
  while (W * (Hr + FOOT) > 9e6 && W > 1200) { W -= 100; Hr = Math.round(W / fc.aspect); }
  let H = Hr + Math.round(FOOT);

  let t0 = performance.now(), pf = 0.15;
  const tick = async () => {
    if (performance.now() - t0 > 14) { progress(pf); await nextFrame(); t0 = performance.now(); return cancelled(); }
    return false;
  };
  const geo = await buildRelief(game, E, tick); // uses E.ex only (the same bent or not)
  if (!geo || cancelled()) { geo?.dispose(); return null; }
  if (warp) warpRelief(geo, warp);
  try {
    // insets, planned before drawing: the pistes the main view hides, from the side that shows them (at most 2)
    const b = 5 * U, plans = [];
    let todo = opts.insets === false || warp ? [] : survey(game, data, E, fc, W, Hr, null).hidden;
    const yaws = [yaw];
    for (let n = 0; n < 2 && todo.length; n++) {
      if (await tick()) return null;
      const yI = insetYaw(game, data, E, todo, yaws[0]);
      if (yI == null || yaws.some((y) => Math.abs(Math.atan2(Math.sin(yI - y), Math.cos(yI - y))) < 0.3)) break;
      yaws.push(yI);
      const sub = { ...data, pistes: todo.map((i) => data.pistes[i]) };
      const fcI = frameCamera(framePoints(game, sub, E, true), yI, INSET_BOX);
      const watch = new Set(todo);
      plans.push({ fc: fcI, face: faceKey(yI), watch });
      todo = survey(game, data, E, fcI, 900, Math.round(900 / fcI.aspect), watch).hidden; // still hidden: another face
    }
    // their place: a column of their own on the right of the poster, never over the main view; the poster gets wider
    // (within the pixel budget) and the insets are stacked in it, as big as the column allows
    let colW = 0;
    if (plans.length) {
      const colOf = (w) => Math.round(w * 0.36);
      while ((W + colOf(W)) * (Hr + FOOT) > 9e6 && W > 1200) { W -= 100; Hr = Math.round(W / fc.aspect); }
      H = Hr + Math.round(FOOT);
      colW = colOf(W);
      const gap = 14 * U, y0 = HEAD + 6 * U, y1 = Hr - 10 * U;
      let w = colW - PAD - 6 * U; // card width
      const hOf = (pl, cw) => Math.round((cw - 2 * b) / pl.fc.aspect) + 2 * b;
      let tot = plans.reduce((a, pl) => a + hOf(pl, w), 0) + gap * (plans.length - 1);
      if (tot > y1 - y0) { w = Math.floor(2 * b + ((w - 2 * b) * (y1 - y0 - gap * (plans.length - 1))) / (tot - gap * (plans.length - 1))); tot = y1 - y0; }
      let y = y0 + Math.max(0, (y1 - y0 - (plans.reduce((a, pl) => a + hOf(pl, w), 0) + gap * (plans.length - 1))) / 2);
      for (const pl of plans) {
        pl.w = w - 2 * b; pl.h = hOf(pl, w) - 2 * b;
        pl.at = { x: Math.round(W + (colW - PAD - w) / 2), y: Math.round(y) };
        y += pl.h + 2 * b + gap;
      }
    }
    pf = 0.35;
    const main = await panel(game, data, E, geo, fc, W, Hr, { k: 1, tick, cancelled, ext, warp });
    if (!main) return null;
    const TW = W + colW;
    const canvas = document.createElement('canvas');
    canvas.width = TW; canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = PAPER; ctx.fillRect(0, 0, TW, H);
    ctx.drawImage(main.canvas, 0, 0);
    main.canvas.width = main.canvas.height = 0;
    if (colW) { // the main view fades into the paper of the insets' column
      const fw = 28 * U, fade = ctx.createLinearGradient(W - fw, 0, W, 0);
      fade.addColorStop(0, 'rgba(247,249,253,0)'); fade.addColorStop(1, PAPER);
      ctx.fillStyle = fade; ctx.fillRect(W - fw, 0, fw, Hr);
    }

    let nIns = 0;
    for (const [n, pl] of plans.entries()) {
      if (!pl.at) continue;
      pf = 0.7 + 0.12 * n;
      const ins = await panel(game, data, E, geo, pl.fc, pl.w, pl.h, { k: 0.78, inset: true, tick, cancelled, ext, watch: pl.watch });
      if (!ins) return null;
      const { x, y } = pl.at, w = pl.w + 2 * b, h = pl.h + 2 * b;
      // paper card with a soft shadow, the picture, a thin ink frame, the title tag in the top corner
      ctx.save();
      ctx.shadowColor = 'rgba(30,40,70,0.3)'; ctx.shadowBlur = 14 * U; ctx.shadowOffsetY = 3 * U;
      roundRect(ctx, x, y, w, h, 4 * U); ctx.fillStyle = PAPER; ctx.fill();
      ctx.restore();
      ctx.drawImage(ins.canvas, x + b, y + b);
      ctx.lineWidth = 1.1 * U; ctx.strokeStyle = INK;
      ctx.strokeRect(x + b, y + b, pl.w, pl.h);
      const fs = 10 * U, txt = t(`pmap.face.${pl.face}`);
      ctx.font = font(900, fs); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const tw = ctx.measureText(txt).width + fs * 1.2;
      ctx.save(); ctx.translate(x + b + 8 * U + tw / 2, y + b + 2 * U + fs * 0.6); tag(ctx, txt, fs, INK, '#fff', null); ctx.restore();
      ins.canvas.width = ins.canvas.height = 0;
      nIns++;
    }

    const F = { mx: PAD, my: 0, mw: TW - 2 * PAD, mh: Hr };
    drawHeader(ctx, F, data, true);
    drawFooter(ctx, F, data);
    if (warp) { // the bent picture is not a map to scale
      ctx.font = font(700, 8.5 * U, 'italic'); ctx.fillStyle = MUTED; ctx.textAlign = 'right'; ctx.textBaseline = 'alphabetic';
      ctx.fillText(t('pmap.notToScale'), F.mx + F.mw - 2 * U, F.my + F.mh + 23 * U);
      ctx.textAlign = 'left';
    }
    grain(ctx, TW, H);
    // a printed frame
    ctx.lineWidth = 2.2 * U; ctx.strokeStyle = INK;
    ctx.strokeRect(4 * U, 4 * U, TW - 8 * U, H - 8 * U);
    ctx.lineWidth = 0.8 * U;
    ctx.strokeRect(7 * U, 7 * U, TW - 14 * U, H - 14 * U);
    progress(1);
    return { canvas, yaw, insets: nIns };
  } finally {
    geo.dispose();
  }
}

/** label of a viewpoint for the UI */
export function panoViewLabel(id) { return t(`pmap.view.${id}`); }
