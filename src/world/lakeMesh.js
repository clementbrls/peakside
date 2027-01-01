// Frozen lakes and their dams (drawing only; the ground is shaped by src/world/lakes.js). One merged mesh per kind:
//  - water: a level sheet per lake, a little wider than the lake (the shore hides the rest), pale ice along the shore to
//    clear blue in the middle, so a lake reads at a glance against the snow;
//  - dams: a wall along the dammed stretch of shore, crest just above the water, battered down to the ground downstream.
import * as THREE from 'three';
import { DAM_UP, DAM_CREST, DAM_RISE, DAM_BATTER, DAM_BATTER_EARTH } from './lakes.js';

const ICE = new THREE.Color('#d6edf7'), SHALLOW = new THREE.Color('#8ccbe8'), DEEP = new THREE.Color('#4d9fd2');
const CREST = new THREE.Color('#dfe2e8'), FACE = new THREE.Color('#b4b9c4'), FACE_DARK = new THREE.Color('#989eac'), ROCKFILL = new THREE.Color('#9d9488');
const _c = new THREE.Color();
const hash = (x, z) => { let h = (Math.imul(x, 374761393) + Math.imul(z, 668265263)) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

function toMesh(pos, col, mat, name) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, mat);
  m.name = name; m.receiveShadow = true;
  return m;
}

/** @param {object} terrain Terrain with `lakes` @returns {THREE.Mesh[]} */
export function buildLakeMeshes(terrain) {
  const { lakes } = terrain.lakes, cell = terrain.cell, rs = terrain.rs, out = [];
  const pos = [], col = [];
  for (const l of lakes) {
    const { ox, oz, w, h, s } = l.grid, y = l.level;
    const at = (x, z) => s[Math.min(h - 1, z) * w + Math.min(w - 1, x)];
    const tint = (x, z) => { const v = at(x, z); _c.copy(ICE).lerp(SHALLOW, smooth(1, 9, v)).lerp(DEEP, smooth(8, 42, v)); };
    const quad = (x, z, st) => {
      if (Math.max(at(x, z), at(x + st, z), at(x, z + st), at(x + st, z + st)) < -st * cell * 0.3) return;
      const odd = ((x + z) / st) & 1, q = [[x, z], [x, z + st], [x + st, z + st], [x + st, z]];
      for (const tri of odd ? [[0, 1, 2], [0, 2, 3]] : [[0, 1, 3], [3, 1, 2]]) {
        const br = 1 + (hash(ox + x + tri[1], oz + z + tri[2] * 7) - 0.5) * 0.07; // facets, like the ground
        for (const i of tri) {
          const [a, b] = q[i];
          pos.push((a + ox) * cell, y, (b + oz) * cell);
          tint(a, b); col.push(_c.r * br, _c.g * br, _c.b * br);
        }
      }
    };
    // quads on the drawn grid (render stride); the middle of the large lakes is twice as coarse
    const st = rs * (w * h > 40000 && rs === 1 ? 2 : 1);
    for (let z = (st - (oz % st)) % st; z + st < h; z += st) for (let x = (st - (ox % st)) % st; x + st < w; x += st) {
      if (st > rs && at(x, z) < st * cell * 2) for (const [i, j] of [[0, 0], [rs, 0], [0, rs], [rs, rs]]) quad(x + i, z + j, rs);
      else quad(x, z, st);
    }
  }
  if (pos.length) {
    // pulled towards the camera: the bed is less than a metre below, too close to tell apart from far away
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 });
    out.push(toMesh(pos, col, mat, 'lakes'));
  }
  const dp = [], dc = [];
  for (const l of lakes) for (const P of l.dams) buildDam(terrain, l, P, dp, dc);
  if (dp.length) {
    const m = toMesh(dp, dc, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide }), 'dams');
    m.castShadow = true;
    out.push(m);
  }
  return out;
}

function buildDam(terrain, l, P, pos, col) {
  const S = terrain.size;
  // resample every ~8 m, both ends carried 6 m into the banks
  const all = [];
  const ext = (a, b) => { const d = Math.hypot(a[0] - b[0], a[1] - b[1]) || 1; return [a[0] + ((a[0] - b[0]) / d) * 6, a[1] + ((a[1] - b[1]) / d) * 6]; };
  const Q = [ext(P[0], P[1]), ...P, ext(P[P.length - 1], P[P.length - 2])];
  for (let i = 0; i + 1 < Q.length; i++) {
    const [ax, az] = Q[i], [bx, bz] = Q[i + 1], k = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / 8));
    for (let j = 0; j < k; j++) all.push([ax + ((bx - ax) * j) / k, az + ((bz - az) * j) / k]);
  }
  all.push(Q[Q.length - 1]);
  // the longest stretch inside the map
  let pts = [], run = [];
  for (const p of all) {
    if (p[0] > 2 && p[1] > 2 && p[0] < S - 2 && p[1] < S - 2) { run.push(p); if (run.length > pts.length) pts = run; } else run = [];
  }
  if (pts.length < 3) return;
  // downstream side: away from the water, decided once for the whole dam
  const { ox, oz, w, h, s } = l.grid, cell = terrain.cell;
  const wet = (x, z) => { const i = Math.round(x / cell) - ox, j = Math.round(z / cell) - oz; return i >= 0 && j >= 0 && i < w && j < h ? s[j * w + i] : -60; };
  const normals = pts.map((p, i) => {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [-(b[1] - a[1]) / d, (b[0] - a[0]) / d];
  });
  let side = 0;
  pts.forEach((p, i) => { const [nx, nz] = normals[i]; side += wet(p[0] - nx * 12, p[1] - nz * 12) - wet(p[0] + nx * 12, p[1] + nz * 12); });
  const sg = side >= 0 ? 1 : -1, top = l.level + DAM_RISE, batter = l.earth ? DAM_BATTER_EARTH : DAM_BATTER;
  const rows = pts.map(([x, z], i) => {
    const nx = normals[i][0] * sg, nz = normals[i][1] * sg, at = (o, y) => [x + nx * o, y, z + nz * o];
    let o = DAM_CREST, g = terrain.heightAt(x + nx * o, z + nz * o);
    while (o < 130 && top - (o - DAM_CREST) / batter > g) { o += 1.5; g = terrain.heightAt(x + nx * o, z + nz * o); }
    const yf = Math.min(top - 0.5, g - 1.5);
    return [at(-DAM_UP, l.level - 4), at(-DAM_UP, top), at(DAM_CREST, top), at(DAM_CREST + (top - yf) * batter, yf), at(DAM_UP, Math.min(yf, l.level - 4) - 4)];
  });
  const quad = (a, b, c, d, color, k) => {
    for (const v of [a, b, c, a, c, d]) { pos.push(v[0], v[1], v[2]); col.push(color.r * k, color.g * k, color.b * k); }
  };
  for (let i = 0; i + 1 < rows.length; i++) {
    const a = rows[i], b = rows[i + 1], k = 1 + (hash(i, Math.round(a[0][0])) - 0.5) * 0.05;
    const face = l.earth ? ROCKFILL : (i >> 1) & 1 ? FACE : FACE_DARK;
    quad(a[0], b[0], b[1], a[1], face, k);
    quad(a[1], b[1], b[2], a[2], CREST, k);
    quad(a[2], b[2], b[3], a[3], face, k);
  }
  for (const r of [rows[0], rows[rows.length - 1]]) { quad(r[0], r[1], r[2], r[3], FACE, 1); quad(r[0], r[3], r[4], r[4], FACE, 1); }
}
