// Lakes and their dams (drawing only; the ground is shaped by src/world/lakes.js). One merged mesh per kind:
//  - water: a level sheet per lake, a little wider than the lake (the shore hides the rest). tintLakes colours it from the
//    ice and snow at the lake's altitude: blue water, ice closing in from the shore, then snow on the ice with wind-swept
//    bare patches, always a little bluer than the ground so that a frozen lake still reads at a glance;
//  - dams: a wall along the dammed stretch of shore, crest just above the water, battered down to the ground downstream.
import * as THREE from 'three';
import { DAM_UP, DAM_CREST, DAM_RISE, DAM_BATTER, DAM_BATTER_EARTH } from './lakes.js';
import { iceAt, iceCover, usualIceBands } from '../sim/lakeIce.js';
import { naturalDepthAt } from '../sim/snow.js';
import { dispScale } from './altitude.js';

const EDGE = new THREE.Color('#d6edf7'), SHALLOW = new THREE.Color('#8ccbe8'), DEEP = new THREE.Color('#4d9fd2');
const ICE = new THREE.Color('#b9e0f2'), ICE_SNOW = new THREE.Color(0.96, 1.04, 1.13); // as bright as the snow around, bluer
const CREST = new THREE.Color('#dfe2e8'), FACE = new THREE.Color('#b4b9c4'), FACE_DARK = new THREE.Color('#989eac'), ROCKFILL = new THREE.Color('#9d9488');
const _c = new THREE.Color(), _i = new THREE.Color();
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

/** smooth value noise 0..1, `m` metres per cell */
function noise(x, z, m) {
  const fx = x / m, fz = z / m, i = Math.floor(fx), j = Math.floor(fz), u = smooth(0, 1, fx - i), v = smooth(0, 1, fz - j);
  return (hash(i, j) * (1 - u) + hash(i + 1, j) * u) * (1 - v) + (hash(i, j + 1) * (1 - u) + hash(i + 1, j + 1) * u) * v;
}

/**
 * Colours the water sheet for the current ice and snow (state.weather).
 * @param {THREE.Mesh} mesh the 'lakes' mesh @param {object[]} lakes terrain.lakes.lakes
 */
export function tintLakes(mesh, lakes, weather, day, maxH) {
  const { shore, facet, parts } = mesh.userData, P = mesh.geometry.attributes.position.array, col = mesh.geometry.attributes.color;
  const bands = weather.iceBands && weather.iceBands.length ? weather.iceBands : usualIceBands(maxH, day);
  for (const { k, from, to, deep, area } of parts) {
    const cm = iceAt(bands, lakes[k].level), cover = iceCover(cm, area);
    const snow = smooth(6, 16, cm) * smooth(4, 45, naturalDepthAt(weather, lakes[k].level)); // thin ice stays bare
    const edge = cover * 1.2 - 0.1;                                   // the ice reaches the points whose rank is under it
    const patch = Math.min(170, Math.max(45, Math.sqrt(area) / 9));   // m, size of the bare patches and of the last open water
    for (let i = from; i < to; i++) {
      const v = shore[i], x = P[i * 3], z = P[i * 3 + 2];
      _c.copy(EDGE).lerp(SHALLOW, smooth(1, 9, v)).lerp(DEEP, smooth(8, 42, v));
      const iced = cover >= 1 ? 1 : cover <= 0 ? 0 : 1 - smooth(edge - 0.07, edge + 0.07, 0.55 * Math.min(1, Math.max(0, v / deep)) + 0.45 * noise(x, z, patch));
      if (iced > 0) {
        _i.copy(ICE).lerp(ICE_SNOW, snow * (0.5 + 0.5 * smooth(0.15, 0.5, noise(x + 500, z * 1.7, patch))));
        _c.lerp(_i, iced);
      }
      const br = 1 + facet[i] * (1 - 0.5 * iced);
      col.setXYZ(i, _c.r * br, _c.g * br, _c.b * br);
    }
  }
  col.needsUpdate = true;
}

/** @param {object} terrain Terrain with `lakes` @returns {THREE.Mesh[]} */
export function buildLakeMeshes(terrain) {
  const { lakes } = terrain.lakes, cell = terrain.cell, rs = terrain.rs, out = [];
  const pos = [], shore = [], facet = [], parts = [];
  for (const [n, l] of lakes.entries()) {
    const from = shore.length;
    const { ox, oz, w, h, s } = l.grid, y = l.level;
    const at = (x, z) => s[Math.min(h - 1, z) * w + Math.min(w - 1, x)];
    const quad = (x, z, st) => {
      if (Math.max(at(x, z), at(x + st, z), at(x, z + st), at(x + st, z + st)) < -st * cell * 0.3) return;
      const odd = ((x + z) / st) & 1, q = [[x, z], [x, z + st], [x + st, z + st], [x + st, z]];
      for (const tri of odd ? [[0, 1, 2], [0, 2, 3]] : [[0, 1, 3], [3, 1, 2]]) {
        const br = (hash(ox + x + tri[1], oz + z + tri[2] * 7) - 0.5) * 0.07; // facets, like the ground
        for (const i of tri) {
          const [a, b] = q[i];
          pos.push((a + ox) * cell, y, (b + oz) * cell);
          shore.push(at(a, b)); facet.push(br);
        }
      }
    };
    // quads on the drawn grid (render stride); the middle of the large lakes is twice as coarse
    const st = rs * (w * h > 40000 && rs === 1 ? 2 : 1);
    for (let z = (st - (oz % st)) % st; z + st < h; z += st) for (let x = (st - (ox % st)) % st; x + st < w; x += st) {
      if (st > rs && at(x, z) < st * cell * 2) for (const [i, j] of [[0, 0], [rs, 0], [0, rs], [rs, rs]]) quad(x + i, z + j, rs);
      else quad(x, z, st);
    }
    let wet = 0, deep = 0;
    for (const v of s) if (v > 0) { wet++; if (v > deep) deep = v; }
    parts.push({ k: n, from, to: shore.length, deep, area: wet * (cell * dispScale()) ** 2 });
  }
  if (pos.length) {
    // pulled towards the camera: the bed is less than a metre below, too close to tell apart from far away
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 });
    const m = toMesh(pos, new Array(pos.length).fill(1), mat, 'lakes'); // coloured by tintLakes
    m.userData = { shore: new Float32Array(shore), facet: new Float32Array(facet), parts };
    out.push(m);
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
