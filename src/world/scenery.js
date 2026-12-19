// Scenery: gradient sky dome, stars, sun/moon discs, hemisphere + directional light (with shadows),
// fog and snowfall. Everything is driven by clock (time of day) and weather (today).
import * as THREE from 'three';
import { smoothstep as sm, clamp, mulberry32 } from '../core/rng.js';
import { TIME, QUALITY_PRESETS } from '../config/balance.js';

const col = (h) => new THREE.Color(h);

// palettes: top / horizon of the sky, sun light colour, hemisphere sky/ground colours, intensities
const PAL = {
  // night: readable moonlit blue (soft blue sky light + a weak moon key light), not a navy screen; lit windows still pop
  night: { top: col('#16204c'), hor: col('#3b4c8c'), sun: col('#aab8ee'), hs: col('#8a9bd6'), hg: col('#4b5680'), hemi: 1.35, dir: 0.8 },
  dawn: { top: col('#93aee8'), hor: col('#ffd3c2'), sun: col('#ffd6b4'), hs: col('#f3e0ea'), hg: col('#a496b2'), hemi: 1.15, dir: 1.6 },
  dusk: { top: col('#7479c4'), hor: col('#f6b4c6'), sun: col('#ffbf9c'), hs: col('#e8cde2'), hg: col('#9488a8'), hemi: 1.1, dir: 1.5 },
  day: { top: col('#78b2f2'), hor: col('#dcecff'), sun: col('#fff0d2'), hs: col('#d3e3ff'), hg: col('#98a8cf'), hemi: 0.85, dir: 2.1 },
};
const GREY = col('#c8d0dd');
const GREY_DARK = col('#8c95a8');
// weather: grey amount, light multiplier, fog near/far, snow amount
// near/far are for a 960 m map (scaled with the map size); `clear` = how much of the camera distance stays fog free
const WX = {
  sunny: { grey: 0, light: 1, near: 380, far: 1800, snow: 0, wind: 0.2, clear: 1 },
  cloudy: { grey: 0.35, light: 0.82, near: 320, far: 1500, snow: 0, wind: 0.4, clear: 0.8 },
  snow: { grey: 0.5, light: 0.75, near: 200, far: 1150, snow: 0.7, wind: 0.6, clear: 0.45 },
  storm: { grey: 0.78, light: 0.55, near: 90, far: 650, snow: 1, wind: 2.4, clear: 0.12 },
};
const REF_SIZE = 960;

const SKY_VS = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const SKY_FS = /* glsl */ `
uniform vec3 uTop; uniform vec3 uHor; uniform vec3 uBottom;
uniform vec3 uSunDir; uniform vec3 uSunCol; uniform float uGlow;
varying vec3 vDir;
void main() {
  float h = vDir.y;
  vec3 c = mix(uHor, uTop, pow(smoothstep(0.0, 0.75, h), 0.65));
  c = mix(c, uBottom, smoothstep(0.0, -0.35, h));
  float s = max(dot(normalize(vDir), uSunDir), 0.0);
  c += uSunCol * (pow(s, 12.0) * 0.28 + pow(s, 80.0) * 0.35) * uGlow;
  gl_FragColor = vec4(c, 1.0);
  #include <colorspace_fragment>
}`;

// Snowfall: a snow globe. Flakes are WORLD-anchored and fill a thin slab hugging the terrain, so panning, zooming
// and orbiting move them exactly like the ground under them (plus the small parallax of their height); nothing rides
// with the camera and nothing is reshuffled by a zoom. Octave layers L = 0..SNOW_LMAX, each made for a view depth
// d_L = SNOW_D0 x 2^L: a fixed world grid of cells (snowCell, ~SNOW_KAPPA x d_L), up to 4 flakes per cell, in a slab
// SNOW_SLAB x d_L thick over the ground, flakes ~SNOW_FLAKE x d_L wide. Each flake fades in and out with its own view
// depth (layer L is drawn 1/2..2 d_L away, crossfading with L+1), so screen density and flake size in pixels stay
// about the same at every zoom and across a tilted view; zooming only changes opacities.
// Nothing is stored per flake: each frame (at render time) the CPU lists, per layer, the grid cells covering the
// visible part of its slab (frustum x depth band x ground heights) and hands out vertex ranges in one Points draw
// call; the vertex shader turns gl_VertexID into (layer, cell, flake) and hashes the cell into the flake. A flake
// only depends on its cell, so whichever vertex draws it, it stays put. Wind drifts each grid as a whole; flakes fall
// through the slab and fade out on landing, then in again at its top.
const SNOW_LMAX = 9, SNOW_D0 = 12, SNOW_KAPPA = 0.055, SNOW_SLAB = 0.08, SNOW_FLAKE = 0.011, SNOW_Q = 4096;
// each octave out: a few more flakes on screen (cells x 2^-SNOW_DENSER) and a bit smaller (x 2^-SNOW_FINER)
const SNOW_DENSER = 0.08, SNOW_FINER = 0.03;
/** cell size of layer L; `q` = flakes of the quality / flakes of the largest preset (fewer flakes: larger cells) */
const snowCell = (L, q) => (SNOW_KAPPA * SNOW_D0 * 2 ** (L * (1 - SNOW_DENSER))) / Math.sqrt(q);
const SNOW_OVERDRAW = 6; // vertices per flake of the quality budget (snowParticles): most listed cells are off screen or faded
/** share of a layer's flakes kept at u = log2(view depth / d_L) (same formula in SNOW_VS) */
const snowKept = (u, L) => (u < 0 ? (L === 0 ? 1 : Math.max(u + 1, 0)) : u < 1 ? 2 ** (-2 * u * (1 - SNOW_DENSER)) - u * 4 ** (SNOW_DENSER - 1) : 0);
/** grazing views see the slab edge-on (flakes pile up on screen): thinned by the sine of the view's downward angle */
const SNOW_VIEW_SIN = 0.8, SNOW_VIEW_MIN = 0.12;
const snowView = (sn) => clamp(sn / SNOW_VIEW_SIN, SNOW_VIEW_MIN, 1);
const SNOW_VS = /* glsl */ `
#define MAXL ${SNOW_LMAX + 1}
uniform float uTime; uniform float uFall; uniform float uOpacity; uniform float uThin; uniform float uSize;
uniform float uFocal; uniform float uDpr; uniform float uZMax; uniform float uNear; uniform float uMapSize;
uniform float uFogNear; uniform float uFogFar; uniform float uCell;
uniform int uLayers;
uniform vec4 uLA[MAXL]; // first vertex, cells per row, flakes per cell + 8 x cell stride, layer
uniform vec4 uLB[MAXL]; // world x, z of the first cell's corner, its hash column, row
uniform sampler2D uGround; uniform float uGroundK; uniform float uGroundMax;
varying float vAlpha;
uint hsh(uint x) { x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16; return x; }
float u01(uint x) { return float(x >> 8) * (1.0 / 16777216.0); }
float ground(vec2 p) {
  vec2 g = clamp(p * uGroundK, vec2(0.0), vec2(uGroundMax - 0.001));
  ivec2 i = ivec2(g); vec2 f = g - vec2(i);
  float a = texelFetch(uGround, i, 0).r, b = texelFetch(uGround, i + ivec2(1, 0), 0).r;
  float c = texelFetch(uGround, i + ivec2(0, 1), 0).r, d = texelFetch(uGround, i + ivec2(1, 1), 0).r;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
void main() {
  int vid = gl_VertexID, j = 0;
  for (int i = 1; i < MAXL; i++) if (i < uLayers && float(vid) >= uLA[i].x) j = i;
  vec4 A = uLA[j], B = uLB[j];
  int K = int(A.z) % 8, st = int(A.z) / 8, nx = int(A.y), local = vid - int(A.x);
  int cell = local / K, k = local - cell * K, ix = (cell % nx) * st, iz = (cell / nx) * st;
  int hx = (int(B.z) + ix) % ${SNOW_Q}, hz = (int(B.w) + iz) % ${SNOW_Q};
  float L = A.w, dL = ${SNOW_D0.toFixed(1)} * exp2(L), c = uCell * exp2(L * ${(1 - SNOW_DENSER).toFixed(3)});
  uint s = hsh(uint(hx) ^ hsh(uint(hz) ^ hsh(uint(k) + uint(L) * 7919u + 1u)));
  float r1 = u01(s); s = hsh(s); float r2 = u01(s); s = hsh(s); float r3 = u01(s); s = hsh(s); float r4 = u01(s);
  s = hsh(s); float r5 = u01(s); s = hsh(s); float r6 = u01(s); s = hsh(s); float r7 = u01(s); s = hsh(s); float r8 = u01(s);
  vec2 p = B.xy + (vec2(float(ix), float(iz)) + vec2(r1, r2)) * c;
  p += c * 0.3 * vec2(sin(uTime * (0.4 + 0.5 * r3) + 6.2832 * r4), cos(uTime * (0.35 + 0.5 * r4) + 6.2832 * r3));
  float hn = fract(r6 - (6.0 + floor(r5 * 5.0)) * 0.125 * uFall); // height in the slab, falling (5 speeds)
  vec3 w = vec3(p.x, ground(p) + hn * ${SNOW_SLAB} * dL, p.y);
  vec4 mv = viewMatrix * vec4(w, 1.0);
  float z = max(-mv.z, 1e-3);
  gl_Position = projectionMatrix * mv;
  // share of the layer's flakes kept at this depth (snowKept): layer L alone at d_L, handing over to L+1 at 2 d_L
  // (constant screen density; the finest layer also covers what is nearer), x snow intensity, x snowView.
  // A flake shows when that share passes its rank: flakes 0..3 of a cell in turn, and below a quarter, first the
  // cells on every 4th row / column, then every 2nd, then all (so a thin share only needs a sparse grid of cells)
  float u = log2(z / dL);
  float kept = u < 0.0 ? (L < 0.5 ? 1.0 : max(u + 1.0, 0.0)) : (u < 1.0 ? exp2(-2.0 * u * ${(1 - SNOW_DENSER).toFixed(3)}) - u * ${(4 ** (SNOW_DENSER - 1)).toFixed(4)} : 0.0);
  float sn = (cameraPosition.y - w.y) / max(length(cameraPosition - w), 1e-3);
  float phi = kept * uThin * clamp(sn / ${SNOW_VIEW_SIN.toFixed(2)}, ${SNOW_VIEW_MIN.toFixed(2)}, 1.0);
  float cr = (hx % 4 == 0 && hz % 4 == 0) ? r7 / 16.0 : (hx % 2 == 0 && hz % 2 == 0) ? (1.0 + 3.0 * r7) / 16.0 : (1.0 + 3.0 * r7) / 4.0;
  float a = clamp((phi / ((float(k) + cr) * 0.25 + 1e-4) - 1.0) * 4.0, 0.0, 1.0);
  a *= smoothstep(0.0, 0.12, hn) * (1.0 - smoothstep(0.82, 1.0, hn)); // lands, then shows again at the top
  vec2 e = smoothstep(vec2(0.0), vec2(2.0 * c), p) * smoothstep(vec2(0.0), vec2(2.0 * c), uMapSize - p);
  a *= e.x * e.y * (1.0 - 0.5 * smoothstep(uFogNear, uFogFar, z)) * (1.0 - smoothstep(uZMax * 0.75, uZMax, z)) * smoothstep(uNear, uNear * 2.5, z);
  // soft round flakes of mixed sizes (mostly small, a few large), ~5-7 px at the layer's depth, 2.5..10 px x DPR
  float px = uSize * dL * exp2(-${SNOW_FINER.toFixed(3)} * L) * (0.55 + 1.1 * r8 * r8) * uFocal / z;
  float sub = min(1.0, px / (2.5 * uDpr));
  gl_PointSize = clamp(px, 2.5 * uDpr, 10.0 * uDpr);
  vAlpha = a * sub * sub * uOpacity;
  if (vAlpha < 0.01) gl_Position = vec4(0.0, 0.0, 2.0, 1.0); // clipped
}`;
const SNOW_FS = /* glsl */ `
varying float vAlpha;
void main() {
  float d = length(gl_PointCoord - 0.5);
  float a = smoothstep(0.5, 0.18, d) * vAlpha;
  if (a < 0.02) discard;
  gl_FragColor = vec4(1.0, 1.0, 1.0, a);
}`;

// First impression: a new game opens paused at 07:30 on week 1 (the setup phase), and the dawn palette (mauve light,
// low sun) made that first screen dull. The first morning of the first season is therefore LOOKED at in the light of
// ~10:00, easing back to the real time of day by noon (monotonic: the sun never runs backwards). Only the rendering
// reads it (sky, sun, window lights): sim time, snow and weather are untouched.
const OPENING_LOOK_MIN = 10 * 60, OPENING_LOOK_END = 12 * 60;
/** minutes of the day the sky and the light show for state.time `tm` */
export function lookMinutes(tm) {
  const m = tm.minutes;
  if (tm.season !== 1 || tm.day !== 1 || tm.phase !== 'day' || m >= OPENING_LOOK_END) return m;
  const f = clamp((m - TIME.DAY_START_MIN) / (OPENING_LOOK_END - TIME.DAY_START_MIN), 0, 1);
  return OPENING_LOOK_MIN + (OPENING_LOOK_END - OPENING_LOOK_MIN) * f;
}

export class Scenery {
  constructor(game) {
    this.game = game;
    this.group = new THREE.Group();
    this.group.name = 'scenery';
    this.t = 0;
    this.night = 0;          // 0 day .. 1 deep night (smoothed)
    this._nightBlend = 0;
    this.sunDir = new THREE.Vector3(0, 1, 0);
    this.elevation = 0.5;    // sin of sun elevation
    this.lookMinutes = TIME.DAY_START_MIN; // time of day shown by the sky and the light (lookMinutes())
    // smoothed state
    this.cur = {
      top: col('#7db7f3'), hor: col('#e1f0ff'), sunCol: col('#fff3df'), hs: col('#e4f1ff'), hg: col('#aab6d6'),
      hemi: 0.85, dir: 2.1, near: 380, far: 1800, snow: 0, wind: 0.2, glow: 1, stars: 0,
    };
    this._shadowHalf = 0;
    this._tmpA = new THREE.Color();
    this._tmpB = new THREE.Color();
  }

  init() {
    const { game } = this;
    const q = game.quality;
    const scene = game.scene;

    // --- sky dome
    this.skyMat = new THREE.ShaderMaterial({
      vertexShader: SKY_VS, fragmentShader: SKY_FS,
      uniforms: {
        uTop: { value: new THREE.Color() }, uHor: { value: new THREE.Color() }, uBottom: { value: col('#aeb9d8') },
        uSunDir: { value: this.sunDir }, uSunCol: { value: new THREE.Color() }, uGlow: { value: 1 },
      },
      side: THREE.BackSide, depthWrite: false, fog: false,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 16), this.skyMat);
    this.sky.scale.setScalar(4200);
    this.sky.renderOrder = -10;
    this.sky.frustumCulled = false;
    this.group.add(this.sky);

    // --- stars
    const rnd = mulberry32(9);
    const sp = new Float32Array(450 * 3);
    for (let i = 0; i < 450; i++) {
      const u = rnd() * Math.PI * 2, v = Math.pow(rnd(), 0.8) * 1.45;
      const r = 4000;
      sp[i * 3] = Math.cos(u) * Math.cos(v) * r;
      sp[i * 3 + 1] = Math.sin(v) * r;
      sp[i * 3 + 2] = Math.sin(u) * Math.cos(v) * r;
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(sp, 3));
    this.starMat = new THREE.PointsMaterial({ color: 0xffffff, size: 2.2, sizeAttenuation: false, transparent: true, opacity: 0, depthWrite: false, fog: false });
    this.stars = new THREE.Points(sg, this.starMat);
    this.stars.frustumCulled = false;
    this.stars.renderOrder = -9;
    this.group.add(this.stars);

    // --- sun & moon discs
    this.sunMat = new THREE.MeshBasicMaterial({ color: 0xfff1cf, fog: false, depthWrite: false });
    this.sunDisc = new THREE.Mesh(new THREE.SphereGeometry(95, 14, 10), this.sunMat);
    this.sunDisc.renderOrder = -8; this.sunDisc.frustumCulled = false;
    this.moonMat = new THREE.MeshBasicMaterial({ color: 0xe8eeff, fog: false, depthWrite: false, transparent: true });
    this.moonDisc = new THREE.Mesh(new THREE.SphereGeometry(70, 12, 8), this.moonMat);
    this.moonDisc.renderOrder = -8; this.moonDisc.frustumCulled = false;
    this.group.add(this.sunDisc, this.moonDisc);

    // --- lights
    this.hemi = new THREE.HemisphereLight(0xe4f1ff, 0xaab6d6, 1.7);
    this.sun = new THREE.DirectionalLight(0xfff3df, 2.4);
    this.sun.castShadow = q.shadows > 0;
    {
      const s = this.sun.shadow; // set up even in low: the quality can turn shadows on in game (applyQuality)
      s.mapSize.set(q.shadows || 1024, q.shadows || 1024);
      s.bias = -0.0006;
      s.normalBias = 0.6;
      s.camera.near = 10;
      s.camera.far = 1200;
    }
    this.group.add(this.hemi, this.sun, this.sun.target);

    // --- fog
    scene.fog = new THREE.Fog(0xdff0ff, 380, 1800);
    scene.background = new THREE.Color(0xdff0ff);

    // --- snowfall (see SNOW_VS): one Points object whose vertices only count (the shader builds the flakes)
    const N = Math.max(...Object.values(QUALITY_PRESETS).map((p) => p.snowParticles)); // buffer for any quality, drawn: _snowTotal
    const g = new THREE.BufferGeometry(); // SNOW_OVERDRAW x the flakes: the cells listed are only partly on screen
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * SNOW_OVERDRAW * 3), 3));
    const vec4s = () => Array.from({ length: SNOW_LMAX + 1 }, () => new THREE.Vector4());
    this.snowMat = new THREE.ShaderMaterial({
      vertexShader: SNOW_VS, fragmentShader: SNOW_FS, transparent: true, depthWrite: false,
      uniforms: {
        uTime: { value: 0 }, uFall: { value: 0 }, uOpacity: { value: 0 }, uThin: { value: 1 }, uSize: { value: SNOW_FLAKE },
        uFocal: { value: 600 }, uDpr: { value: 1 }, uZMax: { value: 1000 }, uNear: { value: 2 }, uMapSize: { value: game.map.size },
        uFogNear: { value: 1e4 }, uFogFar: { value: 2e4 }, uLayers: { value: 0 }, uLA: { value: vec4s() }, uLB: { value: vec4s() },
        uGround: { value: null }, uGroundK: { value: 1 }, uGroundMax: { value: 1 }, uCell: { value: 1 },
      },
    });
    this.snow = new THREE.Points(g, this.snowMat);
    this.snow.frustumCulled = false;
    this.snow.visible = false;
    this.snow.renderOrder = 5;
    this.snow.onBeforeRender = (r, sc, camera) => this._snowLayout(camera); // the camera of this very frame
    this.group.add(this.snow);
    this._snowTotal = Math.min(N, q.snowParticles);
    this._snowRef = N;
    this._snowWind = [0, 0]; // wind drift of the flake grids, in d_L (layer L moves by this x d_L)
    this._snowGround = null;  // {tex, data, R, bmin, bmax, B, version}
    this.snowStats = { drawn: 0, layers: 0, zMax: 0 };

    scene.add(this.group);
    this.update(0.016, 0, true);
  }

  rebuildFromState() { this.update(0.016, 0, true); }

  /** quality changed in game (src/core/quality.js): sun shadow on/off and map size, snowfall particle count */
  applyQuality(q) {
    const s = this.sun.shadow;
    this.sun.castShadow = q.shadows > 0;
    if (q.shadows > 0 && s.mapSize.x !== q.shadows) {
      s.mapSize.set(q.shadows, q.shadows);
      if (s.map) { s.map.dispose(); s.map = null; } // re-made at the new size on the next shadow pass
    }
    this._snowTotal = Math.min(this._snowRef, q.snowParticles);
  }

  dispose() {
    this.group.removeFromParent();
    this.group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
    this.sun?.shadow?.map?.dispose();
    this._snowGround?.tex.dispose();
    this.game.scene.fog = null;
  }

  /**
   * @param {number} dt real seconds
   * @param {number} simDt sim seconds
   * @param {boolean} [snap] jump to target values instead of easing
   */
  update(dt, simDt, snap = false) {
    const { game } = this;
    const clock = game.clock, state = game.state, cur = this.cur;
    this.t += dt;
    const k = snap ? 1 : 1 - Math.exp(-2.5 * dt);

    // ---- sun position from the clock (lookMinutes: the first morning of a game is shown in late-morning light)
    const tm = state.time;
    this.lookMinutes = lookMinutes(tm);
    const u = clamp((this.lookMinutes - TIME.DAY_START_MIN) / (TIME.DAY_END_MIN - TIME.DAY_START_MIN), 0, 1);
    const tgtNight = tm.phase === 'night' ? 1 : 0;
    this._nightBlend += (tgtNight - this._nightBlend) * (snap ? 1 : 1 - Math.exp(-0.9 * dt));
    const el = 0.12 + 0.5 * Math.sin(Math.PI * u); // noon sun stays at ~36 deg: facets keep their light/shade contrast
    const az = Math.PI * (0.08 + 0.84 * u); // east (+x) -> south (+z) -> west (-x)
    let e = Math.sin(el);
    e += (-0.5 - e) * this._nightBlend;
    this.elevation = e;
    const ce = Math.cos(Math.max(el, 0.08));
    this.sunDir.set(Math.cos(az) * ce, Math.sin(Math.max(el, 0.08)), Math.sin(az) * ce).normalize();
    if (this._nightBlend > 0.01) { // keep the (fading) light direction plausible at night
      this.sunDir.lerp(_moonUp.set(-0.3, 0.8, -0.5).normalize(), this._nightBlend).normalize();
    }

    // ---- palette weights
    const wDay = sm(0.12, 0.4, e);
    const wNight = 1 - sm(-0.25, 0.02, e);
    const wTw = Math.max(0, 1 - wDay - wNight);
    const tw = u < 0.5 && this._nightBlend < 0.5 ? PAL.dawn : PAL.dusk;
    const wsum = wDay + wNight + wTw || 1;
    const mix = (key) => {
      const o = this._tmpA.setRGB(0, 0, 0);
      o.r = (PAL.day[key].r * wDay + PAL.night[key].r * wNight + tw[key].r * wTw) / wsum;
      o.g = (PAL.day[key].g * wDay + PAL.night[key].g * wNight + tw[key].g * wTw) / wsum;
      o.b = (PAL.day[key].b * wDay + PAL.night[key].b * wNight + tw[key].b * wTw) / wsum;
      return o;
    };
    const wx = WX[game.weather?.today] || WX.sunny;
    const greyAmt = wx.grey * (0.4 + 0.6 * (1 - wNight));
    // (scratch colours: no allocation per frame)
    const tgtTop = _cA.copy(mix('top')).lerp(wNight > 0.5 ? _cB.copy(GREY_DARK).multiplyScalar(0.35) : GREY, greyAmt);
    cur.top.lerp(tgtTop, k);
    const tgtHor = _cA.copy(mix('hor')).lerp(wNight > 0.5 ? _cB.copy(GREY_DARK).multiplyScalar(0.55) : GREY, greyAmt * 0.85);
    cur.hor.lerp(tgtHor, k);
    cur.sunCol.lerp(mix('sun'), k);
    cur.hs.lerp(_cA.copy(mix('hs')).lerp(GREY, greyAmt * 0.5), k);
    cur.hg.lerp(mix('hg'), k);
    const hemiT = (PAL.day.hemi * wDay + PAL.night.hemi * wNight + tw.hemi * wTw) / wsum;
    const dirT = (PAL.day.dir * wDay + PAL.night.dir * wNight + tw.dir * wTw) / wsum;
    cur.hemi += (hemiT * (0.7 + 0.3 * wx.light) - cur.hemi) * k;
    // the key light fades out with the sun below the horizon, then comes back as moonlight at night
    cur.dir += (dirT * wx.light * Math.max(sm(-0.06, 0.1, e), wNight) - cur.dir) * k;
    // fog scales with the map and with the camera distance (far slopes of a 1920 m map must not fade out early)
    const fs = Math.pow(Math.max(1, game.map.size / REF_SIZE), 0.95);
    const camD = game.cameraCtl ? game.cameraCtl.distance : 300;
    const nearT = wx.near * fs + camD * 0.9 * wx.clear;
    const farT = Math.max(wx.far * fs + camD * 1.6 * wx.clear, nearT + 250);
    cur.near += (nearT - cur.near) * k;
    cur.far += (farT - cur.far) * k;
    cur.snow += (wx.snow - cur.snow) * (snap ? 1 : 1 - Math.exp(-1.2 * dt));
    cur.wind += (wx.wind - cur.wind) * k;
    cur.glow += ((1 - greyAmt) - cur.glow) * k;
    cur.stars += (clamp(wNight * 1.2 - greyAmt * 0.6, 0, 1) - cur.stars) * k;
    this.night = wNight;

    // ---- apply to scene
    const u_ = this.skyMat.uniforms;
    u_.uTop.value.copy(cur.top);
    u_.uHor.value.copy(cur.hor);
    u_.uBottom.value.copy(cur.hor).multiplyScalar(0.92);
    u_.uSunCol.value.copy(cur.sunCol);
    u_.uGlow.value = cur.glow;
    game.scene.fog.color.copy(cur.hor);
    game.scene.fog.near = cur.near;
    game.scene.fog.far = cur.far;
    game.scene.background.copy(cur.hor);
    this.hemi.color.copy(cur.hs);
    this.hemi.groundColor.copy(cur.hg);
    this.hemi.intensity = cur.hemi;
    this.sun.color.copy(cur.sunCol);
    this.sun.intensity = cur.dir;
    this.starMat.opacity = cur.stars;
    this.stars.visible = cur.stars > 0.02;

    // ---- follow camera / target
    const cam = game.camera;
    this.sky.position.copy(cam.position);
    this.stars.position.copy(cam.position);
    const cctl = game.cameraCtl;
    const tgt = cctl ? cctl.target : _fallbackTarget.set(game.map.size / 2, 0, game.map.size / 2);
    const dist = cctl ? cctl.distance : 300;

    // sun disc just visible above horizon
    const sdv = Math.sin(el);
    this.sunDisc.visible = sdv > -0.06 && this._nightBlend < 0.85 && greyAmt < 0.7;
    this.sunDisc.position.copy(cam.position).addScaledVector(_sunVis.set(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)), 3300);
    this.sunMat.color.copy(cur.sunCol).lerp(_white, 0.45);
    this.moonDisc.visible = cur.stars > 0.1;
    this.moonDisc.position.copy(cam.position).addScaledVector(_moonDir, 3300);
    this.moonMat.opacity = cur.stars;

    // shadows follow the camera target with a tight frustum
    if (this.sun.castShadow) {
      const half = clamp(dist * 0.8, 70, 260 * clamp(game.map.size / REF_SIZE, 1, 3)); // up to ~780 m on 2900 m maps
      const sc = this.sun.shadow.camera;
      if (Math.abs(half - this._shadowHalf) > half * 0.08) {
        this._shadowHalf = half;
        sc.left = -half; sc.right = half; sc.top = half; sc.bottom = -half;
        sc.near = 10; sc.far = half * 5 + 600;
        sc.updateProjectionMatrix();
      }
      const texel = (2 * this._shadowHalf) / this.sun.shadow.mapSize.x;
      _snap.set(Math.round(tgt.x / texel) * texel, tgt.y, Math.round(tgt.z / texel) * texel);
    } else {
      _snap.copy(tgt);
    }
    this.sun.target.position.copy(_snap);
    this.sun.position.copy(_snap).addScaledVector(this.sunDir, this._shadowHalf * 2.4 + 300);
    this.sun.target.updateMatrixWorld();
    this._shadowPass(dt);

    // ---- snowfall (the flake grids are laid out in _snowLayout, at render time, with that frame's camera)
    const sa = cur.snow;
    this.snow.visible = sa > 0.02;
    if (this.snow.visible) {
      const m = this.snowMat.uniforms;
      // wind drift of every grid (layer L moves _snowWind x d_L: the same speed on screen at every zoom) and the fall
      const w = cur.wind * 0.07 * dt;
      this._snowWind[0] += w;
      this._snowWind[1] += w * 0.45;
      m.uTime.value = this.t;
      m.uFall.value = (m.uFall.value + dt * (0.16 + 0.05 * cur.wind)) % 8; // 8 x the speed steps is a whole fall
      m.uThin.value = 0.35 + 0.65 * sa; // intensity (the quality sets the cell size)
      // fewer flakes on lower quality presets (larger cells): a bit larger, so the snowfall still reads
      m.uSize.value = SNOW_FLAKE * (0.9 + 0.1 * cur.wind) * (this._snowRef / this._snowTotal) ** 0.25;
      m.uOpacity.value = clamp(sa * 1.1, 0, 0.9) * (1 - 0.3 * wNight);
      m.uFogNear.value = cur.near; m.uFogFar.value = cur.far;
    }
  }

  /** height texture of the ground for the snow slab + a 32 x 32 min / max grid, rebuilt when the terrain changes */
  _snowGroundSync() {
    const t = this.game.terrain;
    const G = this._snowGround;
    if (G && G.version === t.version) return G;
    const size = t.size, V = t.V, R = Math.min(V, 1025);
    const data = G && G.R === R ? G.data : new Float32Array(R * R);
    if (R === V) data.set(t.heights);
    else for (let iz = 0; iz < R; iz++) for (let ix = 0; ix < R; ix++) data[iz * R + ix] = t.heightAt((ix * size) / (R - 1), (iz * size) / (R - 1));
    const B = 32, bmin = new Float32Array(B * B).fill(Infinity), bmax = new Float32Array(B * B).fill(-Infinity);
    for (let iz = 0; iz < R; iz++) {
      const bz = Math.min(B - 1, ((iz * B) / (R - 1)) | 0), bz0 = Math.max(0, Math.ceil((iz * B) / (R - 1)) - 1);
      for (let ix = 0; ix < R; ix++) {
        const h = data[iz * R + ix];
        const bx = Math.min(B - 1, ((ix * B) / (R - 1)) | 0), bx0 = Math.max(0, Math.ceil((ix * B) / (R - 1)) - 1);
        for (let a = bz0; a <= bz; a++) for (let b = bx0; b <= bx; b++) { // texels on a block edge count for both
          const k = a * B + b;
          if (h < bmin[k]) bmin[k] = h;
          if (h > bmax[k]) bmax[k] = h;
        }
      }
    }
    let tex = G?.tex;
    if (!tex || G.R !== R) {
      tex?.dispose();
      tex = new THREE.DataTexture(data, R, R, THREE.RedFormat, THREE.FloatType);
      tex.minFilter = tex.magFilter = THREE.NearestFilter;
      tex.generateMipmaps = false;
    }
    tex.needsUpdate = true;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < B * B; i++) { lo = Math.min(lo, bmin[i]); hi = Math.max(hi, bmax[i]); }
    this._snowGround = { tex, data, R, B, bmin, bmax, lo, hi, size, version: t.version };
    const m = this.snowMat.uniforms;
    m.uGround.value = tex; m.uGroundK.value = (R - 1) / size; m.uGroundMax.value = R - 1; m.uMapSize.value = size;
    return this._snowGround;
  }

  /**
   * Per frame, at render time: which grid cells of which layer to draw. For each layer, the part of the view it is
   * drawn in (camera frustum x its depth band x the slab over the ground heights there) is bounded in x / z, its
   * cells get a range of vertices. Over the vertex budget, the far end of the view is cut (faded) until it fits.
   */
  _snowLayout(camera) {
    const m = this.snowMat.uniforms;
    const G = this._snowGroundSync();
    const r = this.game.renderer;
    const tanV = Math.tan((camera.fov * Math.PI) / 360);
    m.uFocal.value = r.domElement.height / (2 * tanV);
    m.uDpr.value = r.getPixelRatio();
    m.uNear.value = camera.near;
    const budget = this._snowTotal * SNOW_OVERDRAW, thin = m.uThin.value, q = this._snowTotal / this._snowRef;
    m.uCell.value = snowCell(0, q);
    // up to the fog's end (flakes fade only halfway in fog: a storm still shows snow over a fogged-out map)
    let zMax = Math.min(camera.far, Math.max(m.uFogFar.value, 1.6 * (this.game.cameraCtl?.distance ?? 0)));
    let total = 0, n = 0;
    for (let tries = 0; tries < 12; tries++) {
      total = 0; n = 0;
      for (let L = 0; L <= SNOW_LMAX && n <= SNOW_LMAX; L++) {
        const dL = SNOW_D0 * 2 ** L, c = snowCell(L, q);
        const z0 = L === 0 ? camera.near : Math.max(camera.near, dL / 2), z1 = Math.min(2 * dL, zMax);
        if (z0 >= z1) continue;
        const H = SNOW_SLAB * dL;
        if (!_snowBox(camera, tanV, z0, z1, G.lo, G.hi + H)) continue;
        _snowGroundRange(G, _sb[0], _sb[1], _sb[2], _sb[3]); // ground heights under that box
        if (!_snowBox(camera, tanV, z0, z1, _sg[0], _sg[1] + H)) continue;
        // the largest share of flakes kept in there (see the shader) -> flakes per cell / every 2nd or 4th cell only
        const phi = snowKept(clamp(0, Math.log2(_sb[4] / dL), Math.log2(_sb[5] / dL)), L) * thin * snowView(_sb[6]);
        if (phi <= 0) continue;
        const K = phi > 0.25 ? Math.min(4, Math.ceil(4 * phi - 1e-6)) : 1, st = phi > 1 / 16 ? 1 : phi > 1 / 64 ? 2 : 4;
        const pad = 0.3 * c; // flake wobble
        const x0 = Math.max(_sb[0], 0) - pad, x1 = Math.min(_sb[1], G.size) + pad;
        const q0 = Math.max(_sb[2], 0) - pad, q1 = Math.min(_sb[3], G.size) + pad;
        if (x0 >= x1 || q0 >= q1) continue;
        const per = SNOW_Q * c; // the flake hash repeats every SNOW_Q cells: drift of this grid, kept small
        const ox = (this._snowWind[0] * dL) % per, oz = (this._snowWind[1] * dL) % per;
        const cx0 = Math.floor(Math.floor((x0 - ox) / c) / st) * st, cz0 = Math.floor(Math.floor((q0 - oz) / c) / st) * st;
        const nx = Math.floor((Math.floor((x1 - ox) / c) - cx0) / st) + 1, nz = Math.floor((Math.floor((q1 - oz) / c) - cz0) / st) + 1;
        m.uLA.value[n].set(total, nx, K + 8 * st, L);
        m.uLB.value[n].set(cx0 * c + ox, cz0 * c + oz, ((cx0 % SNOW_Q) + SNOW_Q) % SNOW_Q, ((cz0 % SNOW_Q) + SNOW_Q) % SNOW_Q);
        total += nx * nz * K;
        n++;
      }
      if (total <= budget) break;
      zMax *= 0.8;
    }
    if (total > budget) total = budget; // (12 cuts: < 7 % of the depth left; not seen in practice)
    m.uLayers.value = n;
    m.uZMax.value = zMax;
    this.snow.geometry.setDrawRange(0, total);
    const st = this.snowStats;
    st.drawn = total; st.layers = n; st.zMax = zMax;
  }

  /**
   * Shadow map refresh on demand (renderer.shadowMap.autoUpdate is off): the depth pass re-draws every caster, a
   * quarter of the triangles of a frame, and nothing in it changes on most frames. Re-rendered when the light frustum
   * moved (camera / zoom), the camera moved (tree levels of detail), the sun turned by more than ~0.2 degree, moving
   * casters are out (helicopter, road cars while the clock runs), or every SHADOW_REFRESH s anyway (sun drift, new
   * buildings, lift towers...: 0.1 s while the clock runs, 0.5 s when paused).
   */
  _shadowPass(dt) {
    const game = this.game, r = game.renderer;
    if (!r?.shadowMap) return;
    r.shadowMap.autoUpdate = false;
    if (!r.shadowMap.enabled || !this.sun.castShadow) { this._shAge = 1e9; return; }
    this._shAge = (this._shAge ?? 1e9) + dt;
    const L = this._shLast || (this._shLast = { snap: new THREE.Vector3(1e9, 0, 0), dir: new THREE.Vector3(), cam: new THREE.Vector3(1e9, 0, 0), half: 0, map: null });
    const cam = game.camera.position;
    const paused = !!game.clock?.paused;
    const movers = (game.helicopter?.group?.children.length > 0) || (!paused && game.road?.enabled && game.road.cars?.length > 0);
    const due = movers || this._shAge >= (paused ? SHADOW_REFRESH_PAUSED : SHADOW_REFRESH)
      || L.half !== this._shadowHalf || L.map !== this.sun.shadow.map
      || L.snap.distanceToSquared(_snap) > 1e-6 || L.cam.distanceToSquared(cam) > 0.25
      || L.dir.dot(this.sunDir) < SHADOW_DIR_COS;
    if (!due) return;
    r.shadowMap.needsUpdate = true;
    this._shAge = 0;
    L.snap.copy(_snap); L.dir.copy(this.sunDir); L.cam.copy(cam); L.half = this._shadowHalf; L.map = this.sun.shadow.map;
  }
}

const SHADOW_REFRESH = 0.1;          // s, clock running
const SHADOW_REFRESH_PAUSED = 0.5;   // s, clock stopped
const SHADOW_DIR_COS = Math.cos(0.0035); // sun turn that forces a refresh (rad)
const _moonUp = new THREE.Vector3();
const _cA = new THREE.Color();
const _cB = new THREE.Color();
const _fallbackTarget = new THREE.Vector3();
const _sunVis = new THREE.Vector3();
const _snap = new THREE.Vector3();
const _sb = new Float64Array(7); // x0, x1, z0, z1, nearest / farthest view depth, steepest view (sin) of the last _snowBox
const _sc = new Float64Array(32);
const _sg = new Float64Array(2);
const _SNOW_EDGES = [0, 1, 1, 3, 3, 2, 2, 0, 4, 5, 5, 7, 7, 6, 6, 4, 0, 4, 1, 5, 2, 6, 3, 7];
/**
 * The camera frustum between view depths z0..z1, cut to heights y0..y1 (a convex solid): its x / z bounds, depth
 * range and the steepest downward view onto it, into _sb. False if empty.
 */
function _snowBox(cam, tanV, z0, z1, y0, y1) {
  const e = cam.matrixWorld.elements, tanH = tanV * cam.aspect;
  for (let i = 0; i < 8; i++) {
    const z = i < 4 ? z0 : z1, vx = (i & 1 ? 1 : -1) * z * tanH, vy = (i & 2 ? 1 : -1) * z * tanV;
    _sc[i * 4] = e[0] * vx + e[4] * vy - e[8] * z + e[12];
    _sc[i * 4 + 1] = e[1] * vx + e[5] * vy - e[9] * z + e[13];
    _sc[i * 4 + 2] = e[2] * vx + e[6] * vy - e[10] * z + e[14];
    _sc[i * 4 + 3] = z;
  }
  _sb[0] = _sb[2] = _sb[4] = Infinity; _sb[1] = _sb[3] = _sb[5] = -Infinity; _sb[6] = -1;
  const add = (x, y, z, d) => {
    if (x < _sb[0]) _sb[0] = x;
    if (x > _sb[1]) _sb[1] = x;
    if (z < _sb[2]) _sb[2] = z;
    if (z > _sb[3]) _sb[3] = z;
    if (d < _sb[4]) _sb[4] = d;
    if (d > _sb[5]) _sb[5] = d;
    const dx = x - e[12], dy = y - e[13], dz = z - e[14];
    const sn = -dy / Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (sn > _sb[6]) _sb[6] = sn;
  };
  for (let i = 0; i < 32; i += 4) { const y = _sc[i + 1]; if (y >= y0 && y <= y1) add(_sc[i], y, _sc[i + 2], _sc[i + 3]); }
  for (let k = 0; k < 24; k += 2) { // edges crossing the two planes
    const a = _SNOW_EDGES[k] * 4, b = _SNOW_EDGES[k + 1] * 4, ya = _sc[a + 1], yb = _sc[b + 1];
    for (let p = 0; p < 2; p++) {
      const Y = p ? y1 : y0;
      if ((ya - Y) * (yb - Y) >= 0 || ya === yb) continue;
      const t = (Y - ya) / (yb - ya);
      add(_sc[a] + (_sc[b] - _sc[a]) * t, Y, _sc[a + 2] + (_sc[b + 2] - _sc[a + 2]) * t, _sc[a + 3] + (_sc[b + 3] - _sc[a + 3]) * t);
    }
  }
  return _sb[0] <= _sb[1];
}
/** min / max ground height (into _sg) over the world rectangle (blocks of the snow ground grid) */
function _snowGroundRange(G, x0, x1, z0, z1) {
  const B = G.B, k = B / G.size;
  const bx0 = clamp(Math.floor(x0 * k), 0, B - 1), bx1 = clamp(Math.floor(x1 * k), 0, B - 1);
  const bz0 = clamp(Math.floor(z0 * k), 0, B - 1), bz1 = clamp(Math.floor(z1 * k), 0, B - 1);
  _sg[0] = Infinity; _sg[1] = -Infinity;
  for (let a = bz0; a <= bz1; a++) for (let b = bx0; b <= bx1; b++) {
    const i = a * B + b;
    if (G.bmin[i] < _sg[0]) _sg[0] = G.bmin[i];
    if (G.bmax[i] > _sg[1]) _sg[1] = G.bmax[i];
  }
}
const _moonDir = new THREE.Vector3(-0.35, 0.72, -0.6).normalize();
const _white = new THREE.Color(1, 1, 1);
