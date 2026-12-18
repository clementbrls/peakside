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

// Snowfall: a FIXED-size volume attached to the camera. Flakes live on a world-axis lattice (period SNOW_BOX m) in a
// "snow space" that follows the camera; they wrap inside a cube SNOW_BOX wide centred SNOW_OFF m ahead of the lens
// (rim fade) and show from 3 to SNOW_DEPTH m of snow-space depth (near / far fades). Nothing in it depends on the zoom,
// so the screen looks the same at 20 m and at 1500 m, with the same flake count and sizes (pixels, from snow depth).
// Moves: the snow-space camera follows the real one, lateral moves scaled so flakes pass with the parallax of the air
// between lens and ground (SNOW_DEPTH / (0.85 dist)), moves along the view (zoom) damped to SNOW_ZOOM / dist (a wheel
// step is a short glide through the snow, never a reshuffle); rotations are real (world axes). Rendering: each flake
// is drawn along its own view ray, its snow depth [0, SNOW_DEPTH] mapped to [2.5 m, 85 % of the way to the ground
// plane of the camera target]: the screen position is unchanged, but flakes stay in front of the terrain at any zoom.
const SNOW_DEPTH = 150, SNOW_BOX = 210, SNOW_OFF = 80, SNOW_ZOOM = 45;
// the cube must contain the view at any yaw / pitch, so only ~8 % of it is in view: drawn = SNOW_OVERDRAW x _snowTotal
// (a bit more flakes in view than the old zoom-sized box with the same quality preset)
const SNOW_OVERDRAW = 2.5;
const SNOW_VS = /* glsl */ `
uniform float uTime; uniform vec3 uCam; uniform vec3 uFwd; uniform vec3 uSnow; uniform vec3 uFall;
uniform float uBox; uniform float uOff; uniform float uDepth; uniform float uGround; uniform float uZMax;
uniform float uSize; uniform float uPx; uniform float uDpr;
attribute float aSeed;
varying float vFade; varying float vSize;
void main() {
  float k = 0.65 + 0.7 * aSeed;
  vec3 wob = 2.0 * vec3(sin(uTime * 0.8 + aSeed * 40.0), 0.0, cos(uTime * 0.7 + aSeed * 31.0));
  vec3 c = uFwd * uOff;
  vec3 f = fract((position * uBox + uFall * k + wob - uSnow - c) / uBox + 0.5) - 0.5; // lattice wrapped in the cube
  vec3 p = c + f * uBox;                       // flake from the lens, snow space (world axes, metres)
  float z = dot(p, uFwd);                      // snow depth
  float rim = 1.0 - smoothstep(0.42, 0.5, max(max(abs(f.x), abs(f.y)), abs(f.z)));
  vFade = rim * smoothstep(3.0, 9.0, z) * (1.0 - smoothstep(uDepth * 0.7, uDepth, z));
  if (vFade < 0.004) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
  float zg = p.y < -0.001 ? z * uGround / -p.y : uZMax;   // depth of the target's ground plane along this ray
  float zr = mix(2.5, max(min(0.85 * zg, uZMax), 3.0), z / uDepth);
  gl_Position = projectionMatrix * (viewMatrix * vec4(uCam + p * (zr / z), 1.0));
  float px = uSize * uPx / z * (0.7 + 0.6 * aSeed);
  gl_PointSize = vSize = clamp(px, 2.0 * uDpr, 8.0 * uDpr);
  vFade *= 1.0 - 0.35 * smoothstep(5.0 * uDpr, 14.0 * uDpr, px); // flakes close to the lens stay soft
}`;
const SNOW_FS = /* glsl */ `
uniform float uOpacity;
varying float vFade; varying float vSize;
void main() {
  float r = 0.5 * vSize, d = length(gl_PointCoord - 0.5) * vSize; // pixels
  // crisp 1 px rim for small flakes (a soft disc of 2 px would vanish), soft for the big ones
  float a = clamp(r + 0.5 - d, 0.0, 1.0) * mix(1.0, smoothstep(r, 0.3 * r, d), smoothstep(3.0, 9.0, vSize));
  a *= uOpacity * vFade;
  if (a < 0.02) discard;
  gl_FragColor = vec4(1.0, 1.0, 1.0, a);
}`;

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
    // smoothed state
    this.cur = {
      top: col('#7db7f3'), hor: col('#e1f0ff'), sunCol: col('#fff3df'), hs: col('#e4f1ff'), hg: col('#aab6d6'),
      hemi: 0.85, dir: 2.1, near: 380, far: 1800, snow: 0, wind: 0.2, glow: 1, stars: 0,
    };
    this._shadowHalf = 0;
    this._tmpA = new THREE.Color();
    this._tmpB = new THREE.Color();
    this._snowCount = 0;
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

    // --- snowfall
    const N = SNOW_OVERDRAW * Math.max(...Object.values(QUALITY_PRESETS).map((p) => p.snowParticles)); // any quality; drawn: SNOW_OVERDRAW x _snowTotal
    const pos = new Float32Array(N * 3), seed = new Float32Array(N);
    const r2 = mulberry32(31);
    for (let i = 0; i < N; i++) {
      pos[i * 3] = r2(); pos[i * 3 + 1] = r2(); pos[i * 3 + 2] = r2(); seed[i] = r2();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    this.snowMat = new THREE.ShaderMaterial({
      vertexShader: SNOW_VS, fragmentShader: SNOW_FS, transparent: true, depthWrite: false,
      uniforms: {
        uTime: { value: 0 }, uCam: { value: new THREE.Vector3() }, uFwd: { value: new THREE.Vector3(0, -1, 0) },
        uSnow: { value: new THREE.Vector3() }, uFall: { value: new THREE.Vector3() },
        uBox: { value: SNOW_BOX }, uOff: { value: SNOW_OFF }, uDepth: { value: SNOW_DEPTH }, uGround: { value: 100 }, uZMax: { value: 400 },
        uSize: { value: 0.4 }, uPx: { value: 600 }, uDpr: { value: 1 }, uOpacity: { value: 0 },
      },
    });
    this.snow = new THREE.Points(g, this.snowMat);
    this.snow.frustumCulled = false;
    this.snow.visible = false;
    this.snow.renderOrder = 5;
    this.group.add(this.snow);
    this._snowTotal = Math.min(N / SNOW_OVERDRAW, q.snowParticles);
    this._snowPrev = null; // last camera position seen by the snow space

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
    const buf = this.snow.geometry.getAttribute('position').count / SNOW_OVERDRAW;
    this._snowTotal = Math.min(buf, q.snowParticles);
  }

  dispose() {
    this.group.removeFromParent();
    this.group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
    this.sun?.shadow?.map?.dispose();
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

    // ---- sun position from the clock
    const tm = state.time;
    const u = clamp((tm.minutes - TIME.DAY_START_MIN) / (TIME.DAY_END_MIN - TIME.DAY_START_MIN), 0, 1);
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

    // ---- snowfall (see SNOW_VS): only a few uniforms per frame, the flakes move in the vertex shader
    const sa = cur.snow;
    this.snow.visible = sa > 0.02;
    const m = this.snowMat.uniforms;
    cam.getWorldDirection(_snowFwd);
    const prev = this._snowPrev;
    if (!this.snow.visible || !prev || snap) {
      (this._snowPrev ||= new THREE.Vector3()).copy(cam.position);
      this._snowPrevDist = dist;
      if (!this.snow.visible) m.uFall.value.set(0, 0, 0); // restart the fall phase (float precision)
    } else {
      const d = _snowD.subVectors(cam.position, prev), along = d.dot(_snowFwd);
      const mLat = SNOW_DEPTH / (0.85 * Math.max(dist, 1)), mFwd = SNOW_ZOOM / Math.max(dist, 1);
      // a zoom towards the cursor also slides the camera sideways: near flakes would sweep across the screen (worst up
      // close, where mLat is large). While the distance changes, only the damped glide along the view counts.
      const zooming = Math.abs(dist - (this._snowPrevDist ?? dist)) > 1e-4 * Math.max(dist, 1);
      const S = zooming ? m.uSnow.value.addScaledVector(_snowFwd, along * mFwd)
        : m.uSnow.value.addScaledVector(d, mLat).addScaledVector(_snowFwd, along * (mFwd - mLat));
      this._snowPrevDist = dist;
      S.set(S.x - Math.floor(S.x / SNOW_BOX) * SNOW_BOX, S.y - Math.floor(S.y / SNOW_BOX) * SNOW_BOX, S.z - Math.floor(S.z / SNOW_BOX) * SNOW_BOX);
      prev.copy(cam.position);
    }
    if (this.snow.visible) {
      const wind = cur.wind * 6, speed = 9 + cur.wind * 3;
      m.uFall.value.x += wind * dt; m.uFall.value.y -= speed * dt; m.uFall.value.z += wind * 0.45 * dt;
      m.uTime.value = this.t;
      m.uCam.value.copy(cam.position);
      m.uFwd.value.copy(_snowFwd);
      m.uGround.value = Math.max(cam.position.y - tgt.y, 2);
      m.uZMax.value = Math.max(dist * 1.3, 40);
      m.uSize.value = 0.5 + cur.wind * 0.12;
      m.uPx.value = game.renderer.domElement.height / (2 * Math.tan((cam.fov * Math.PI) / 360));
      m.uDpr.value = game.renderer.getPixelRatio?.() || 1;
      m.uOpacity.value = clamp(sa * 1.1, 0, 0.9) * (1 - 0.3 * wNight);
      this.snow.geometry.setDrawRange(0, Math.floor(this._snowTotal * SNOW_OVERDRAW * (0.35 + 0.65 * sa)));
    }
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
const _snowFwd = new THREE.Vector3();
const _snowD = new THREE.Vector3();
const _moonDir = new THREE.Vector3(-0.35, 0.72, -0.6).normalize();
const _white = new THREE.Color(1, 1, 1);
