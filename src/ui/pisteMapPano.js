// Piste map, panorama: the resort seen in perspective like a painted "plan des pistes" (the camera stands on the valley
// side, ~35 deg above the horizon, slopes facing it, summits at the top, villages at the bottom). The picture is the
// game's own 3D scene rendered once at poster size with a dedicated camera, at noon in sunny weather, without skiers,
// markers, overlays or snowfall; then the map layer is drawn on top in 2D: wide piste lines in their colour, dark lift
// lines with station dots, names (pistes, lifts, villages, the summit), service pictos, cartouche, legend, north arrow.
// Everything touched for the capture (camera, renderer size, lights, fog, sky, visibility, time of day, weather,
// overlay) is restored in the same task, so the game never shows it and its state is unchanged.
//
// Viewpoint: 'auto' tries the side the pistes face (their average downhill direction) and the 8 compass directions,
// and keeps the one where the pistes show the longest on the poster without being hidden behind a ridge (a CPU ray
// march on the heightmap decides what is seen). The player can also pick N / E / S / W.
import * as THREE from 'three';
import { t } from '../core/i18n.js';
import { BUILDINGS } from '../config/balance.js';
import { PISTE_COLORS } from './kit.js';
import { realAlt } from '../world/altitude.js';
import { windowMaterial, bulbMaterial } from '../entities/meshes.js';
import {
  U, PAD, HEAD, FOOT, PAPER, INK, LIFT_INK, SERVICE, clamp, lerp, shade, font, nextFrame,
  Occupancy, collectPisteMap, loadFonts, strokePath, polyLen, lineCircles, placeAlong, drawLift, drawBadge,
  measureSpaced, drawSpaced, drawNorth, drawHeader, drawFooter,
} from './pisteMap.js';

const ELEV = (35 * Math.PI) / 180; // camera above the horizon
const FOV = 30;                     // a long lens: little distortion, like a painted panorama
const KEEP = new Set(['terrain', 'trees', 'scenery', 'pistes', 'lifts', 'buildings', 'decorations', 'snowGuns']);
const NOON = 12.5 * 60;

/** viewpoints the player can pick: yaw (camera convention: forward on the ground = (-sin yaw, -cos yaw)) */
export const PANO_VIEWS = { n: Math.PI, e: Math.PI / 2, s: 0, w: -Math.PI / 2 };

const dirOf = (yaw) => new THREE.Vector3(-Math.sin(yaw) * Math.cos(ELEV), -Math.sin(ELEV), -Math.cos(yaw) * Math.cos(ELEV));

/** points the frame must hold: piste samples, lift stations, buildings (flat x, y, z) */
function framePoints(game, data) {
  const out = [];
  for (const p of data.pistes) {
    const A = p.P;
    for (let i = 0; i < A.length; i += 30) out.push(A[i], A[i + 1], A[i + 2]);
    out.push(A[A.length - 3], A[A.length - 2], A[A.length - 1]);
  }
  for (const l of data.lifts) out.push(l.ax, l.ay, l.az, l.bx, l.by + 10, l.bz);
  // buildings: only the ones by the ski area (a far hamlet's welcome centre must not drag the frame away)
  const near = (x, z) => {
    for (let i = 0; i < out.length; i += 3) if ((out[i] - x) ** 2 + (out[i + 2] - z) ** 2 < 260 * 260) return true;
    return false;
  };
  const n0 = out.length;
  for (const b of data.buildings) if (!n0 || near(b.x, b.z)) out.push(b.x, game.terrain.heightAt(b.x, b.z) + 8, b.z);
  if (!out.length) {
    const h = data.homes[0] || { x: game.terrain.size / 2, z: game.terrain.size / 2 };
    for (const [dx, dz] of [[-350, -350], [350, -350], [-350, 350], [350, 350]]) {
      const x = clamp(h.x + dx, 0, game.terrain.size), z = clamp(h.z + dz, 0, game.terrain.size);
      out.push(x, game.terrain.heightAt(x, z), z);
    }
  }
  return out;
}

/**
 * A camera looking from `yaw` that frames the points, with room for the title on top and the fade at the bottom.
 * The aspect follows the domain (between 5:4 and 16:9). Returns {cam, aspect}.
 */
function frameCamera(pts, yaw, aspectIn) {
  const cam = new THREE.PerspectiveCamera(FOV, aspectIn || 1.5, 10, 1e5);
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
  // wanted NDC box: 5 % on the sides, title band on top, the fade at the bottom
  const mL = -0.9, mR = 0.9, mB = -0.86, mT = 0.62;
  let aspect = aspectIn || 1.5;
  for (let it = 0; it < 7; it++) {
    cam.aspect = aspect;
    cam.position.copy(c).addScaledVector(dir, -d);
    cam.lookAt(c);
    cam.updateMatrixWorld(); cam.updateProjectionMatrix();
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (let i = 0; i < pts.length; i += 3) {
      v.set(pts[i], pts[i + 1], pts[i + 2]).project(cam);
      a0 = Math.min(a0, v.x); a1 = Math.max(a1, v.x); b0 = Math.min(b0, v.y); b1 = Math.max(b1, v.y);
    }
    if (!aspectIn && it === 1) { // the aspect that suits the domain, then fit again
      const wide = ((a1 - a0) / (mR - mL)) * aspect, high = (b1 - b0) / (mT - mB);
      aspect = clamp(wide / Math.max(1e-6, high), 1.25, 1.78);
      continue;
    }
    const halfH = d * Math.tan((FOV * Math.PI) / 360), halfW = halfH * aspect;
    right.setFromMatrixColumn(cam.matrixWorld, 0); up.setFromMatrixColumn(cam.matrixWorld, 1);
    c.addScaledVector(right, (((a0 + a1) / 2) - (mL + mR) / 2) * halfW);
    c.addScaledVector(up, (((b0 + b1) / 2) - (mB + mT) / 2) * halfH);
    d *= Math.max((a1 - a0) / (mR - mL), (b1 - b0) / (mT - mB), 0.05);
  }
  cam.position.copy(c).addScaledVector(dir, -d);
  cam.lookAt(c);
  cam.near = Math.max(10, d * 0.05);
  cam.far = d * 4 + 20000;
  cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  return { cam, aspect, target: c, dist: d };
}

/** is the world point seen from the camera position C (no terrain in between)? Ray march on the heightmap. */
function seenFrom(T, C, x, y, z) {
  const dx = C.x - x, dy = C.y - y, dz = C.z - z, L = Math.hypot(dx, dy, dz);
  const hmax = (T.maxHeight || 0) + 2;
  let step = Math.max(T.cell * 1.5, 3), s = step * 1.5;
  while (s < L) {
    const f = s / L, py = y + dy * f;
    if (py > hmax) return true;
    if (T.heightAt(x + dx * f, z + dz * f) > py + 0.8) return false;
    s += step; step *= 1.03;
  }
  return true;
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
function viewScore(game, data, pts, yaw) {
  const { cam } = frameCamera(pts, yaw);
  const T = game.terrain, C = cam.position;
  let total = 0;
  for (const p of data.pistes) total += p.P.length;
  const stride = Math.max(15, Math.round(total / 1800 / 3) * 3); // ~600 samples in all
  let seenN = 0, n = 0;
  for (const p of data.pistes) {
    const A = p.P;
    for (let i = 0; i < A.length; i += stride) { n++; if (seenFrom(T, C, A[i], A[i + 1] + 1, A[i + 2])) seenN++; }
  }
  return n ? seenN / n : 1;
}

/**
 * The auto viewpoint: from the side the pistes face (looking up their average downhill direction), like a real piste
 * map, unless too much of them hides there behind a ridge; then the compass direction that shows the most, the
 * nearest to that side on a tie.
 */
export async function bestPanoYaw(game, data = collectPisteMap(game)) {
  const dh = downhillYaw(data);
  if (!data.pistes.length) return dh ?? 0;
  const pts = framePoints(game, data);
  const base = dh ?? 0;
  const sDh = viewScore(game, data, pts, base);
  if (sDh >= 0.9) return base;
  let best = base, bestS = sDh;
  for (let i = 1; i < 8; i++) {
    await nextFrame();
    const yaw = base + (i * Math.PI) / 4;
    const turn = Math.min(i, 8 - i); // eighths of a turn away from the slopes' side
    const sc = viewScore(game, data, pts, yaw) - 0.02 * turn;
    if (sc > bestS + 0.06) { bestS = sc; best = yaw; }
  }
  return best;
}

/**
 * Renders the game scene from `cam` at w x h into a 2D canvas, game state and look restored afterwards. Sync.
 */
function capture(game, cam, w, h, focus) {
  const r = game.renderer, scene = game.scene, sc = game.scenery, T = game.terrain, st = game.state;
  const saved = {
    size: r.getSize(new THREE.Vector2()), pr: r.getPixelRatio(),
    vis: scene.children.map((o) => o.visible),
    minutes: st.time.minutes, phase: st.time.phase, today: st.weather?.today,
    overlay: T.overlay, skirt: T.skirt?.visible,
  };
  const parts = sc ? [sc.stars, sc.sunDisc, sc.moonDisc, sc.snow].filter(Boolean) : [];
  const partsVis = parts.map((o) => o.visible);
  const wm = windowMaterial(), bm = bulbMaterial();
  const glow = [wm.emissiveIntensity, wm.color.clone(), bm.emissiveIntensity, bm.color.clone()];
  const out = document.createElement('canvas');
  out.width = w; out.height = h;
  try {
    // a sunny noon
    st.time.minutes = NOON;
    if (st.time.phase === 'night') st.time.phase = 'day';
    if (st.weather) st.weather.today = 'sunny';
    sc?.update(0, 0, true);
    scene.children.forEach((o) => { if (!KEEP.has(o.name)) o.visible = false; });
    parts.forEach((o) => { o.visible = false; });
    if (T.overlay && T.overlay !== 'none') T.setOverlay('none');
    if (T.skirt) T.skirt.visible = false;
    wm.emissiveIntensity = 0; wm.color.set('#bcd6ee'); bm.emissiveIntensity = 0;
    if (sc) {
      sc.sky.position.copy(cam.position);
      sc.sky.scale.setScalar(cam.far * 0.9);
      // light from the left of the poster, a little from the viewer's side, 40 deg high
      const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
      const back = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 2).setY(0).normalize();
      const L = right.multiplyScalar(-0.8).addScaledVector(back, 0.45).setY(0).normalize();
      L.multiplyScalar(Math.cos(0.7)).setY(Math.sin(0.7));
      const half = focus.half;
      if (sc.sun.castShadow) {
        const s = sc.sun.shadow.camera;
        s.left = -half; s.right = half; s.top = half; s.bottom = -half; s.near = 10; s.far = half * 6 + 2000;
        s.updateProjectionMatrix();
      }
      sc.sun.target.position.copy(focus.c);
      sc.sun.position.copy(focus.c).addScaledVector(L, half * 2.5 + 600);
      sc.sun.target.updateMatrixWorld();
      // a light haze far away only
      if (scene.fog) { scene.fog.near = focus.dist * 1.2; scene.fog.far = focus.dist * 5 + 6000; }
    }
    r.setPixelRatio(1);
    r.setSize(w, h, false);
    r.render(scene, cam);
    const ctx = out.getContext('2d');
    ctx.drawImage(r.domElement, 0, 0, w, h);
  } finally {
    st.time.minutes = saved.minutes; st.time.phase = saved.phase;
    if (st.weather && saved.today !== undefined) st.weather.today = saved.today;
    scene.children.forEach((o, i) => { if (i < saved.vis.length) o.visible = saved.vis[i]; });
    parts.forEach((o, i) => { o.visible = partsVis[i]; });
    if (T.overlay !== saved.overlay) T.setOverlay(saved.overlay);
    if (T.skirt) T.skirt.visible = saved.skirt;
    wm.emissiveIntensity = glow[0]; wm.color.copy(glow[1]); bm.emissiveIntensity = glow[2]; bm.color.copy(glow[3]);
    if (sc) {
      sc.sky.scale.setScalar(4200);
      sc._shadowHalf = 0; // the shadow frustum is rebuilt around the game camera
      sc.update(0, 0, true);
    }
    r.setPixelRatio(saved.pr);
    r.setSize(saved.size.x, saved.size.y, false);
    game.render?.();
  }
  return out;
}

/**
 * The panorama poster.
 * @param {object} game
 * @param {{view?:'auto'|'n'|'e'|'s'|'w', onProgress?:(f:number)=>void, isCancelled?:()=>boolean}} [opts]
 * @returns {Promise<{canvas:HTMLCanvasElement, yaw:number}|null>} null when cancelled
 */
export async function renderPanoMap(game, opts = {}) {
  const cancelled = opts.isCancelled || (() => false);
  const progress = opts.onProgress || (() => {});
  await loadFonts();
  const data = collectPisteMap(game);
  const T = game.terrain;
  progress(0.05);
  const yaw = opts.view && PANO_VIEWS[opts.view] != null ? PANO_VIEWS[opts.view] : await bestPanoYaw(game, data);
  if (cancelled()) return null;
  progress(0.3);
  const pts = framePoints(game, data);
  const { cam, aspect, target, dist } = frameCamera(pts, yaw);
  // poster size: wider for a bigger domain (room for the names), within the canvas budget (iOS: < 16.7 Mpx)
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let i = 0; i < pts.length; i += 3) { x0 = Math.min(x0, pts[i]); x1 = Math.max(x1, pts[i]); z0 = Math.min(z0, pts[i + 2]); z1 = Math.max(z1, pts[i + 2]); }
  const ext = Math.max(x1 - x0, z1 - z0, 600);
  const maxDim = Math.min(4096, game.renderer.capabilities?.maxTextureSize || 4096);
  let W = Math.round(clamp(ext * 0.7, 2000, Math.min(3600, maxDim)));
  let Hr = Math.round(W / aspect);
  while (W * (Hr + FOOT) > 9e6 && W > 1200) { W -= 100; Hr = Math.round(W / aspect); }
  const H = Hr + Math.round(FOOT);
  await nextFrame();
  if (cancelled()) return null;
  const half = Math.max(x1 - x0, z1 - z0) * 0.75 + 600;
  const shot = capture(game, cam, W, Hr, { c: target, half, dist });
  progress(0.55);
  await nextFrame();
  if (cancelled()) return null;

  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = PAPER; ctx.fillRect(0, 0, W, H);
  // the printed-map look: a little brighter and crisper than the game
  if ('filter' in ctx) ctx.filter = 'brightness(1.06) contrast(1.05) saturate(1.12)';
  ctx.drawImage(shot, 0, 0);
  ctx.filter = 'none';
  shot.width = shot.height = 0;

  // ---- map layer: projection + visibility
  const C = cam.position, v3 = new THREE.Vector3();
  const proj = (x, y, z) => { v3.set(x, y, z).project(cam); return [(v3.x + 1) * 0.5 * W, (1 - v3.y) * 0.5 * Hr, v3.z < 1]; };
  const seen = (x, y, z) => seenFrom(T, C, x, y, z);
  const runsOf = (pts2) => { const out = []; let cur = null; for (const q of pts2) { if (q[2]) { if (!cur) out.push(cur = []); cur.push(q); } else cur = null; } return out.filter((r) => r.length >= 2); };
  let t0 = performance.now();
  const tick = async (f) => { if (performance.now() - t0 > 14) { progress(f); await nextFrame(); t0 = performance.now(); return cancelled(); } return false; };

  // pistes: visible stretches, sampled ~every 2 px
  const lw = clamp(W / 1000 * 3.4, 2.4 * U, 4.2 * U);
  const pisteRuns = [];
  for (const [n, p] of data.pistes.entries()) {
    const A = p.P, pts2 = [];
    let last = null;
    for (let i = 0; i < A.length; i += 3) {
      const q = proj(A[i], A[i + 1], A[i + 2]);
      if (last && Math.hypot(q[0] - last[0], q[1] - last[1]) < 2 && i !== A.length - 3) continue;
      q[2] = q[2] && seen(A[i], A[i + 1] + 1, A[i + 2]);
      pts2.push(q); last = q;
    }
    pisteRuns.push({ p, runs: runsOf(pts2) });
    if (await tick(0.55 + 0.25 * (n / Math.max(1, data.pistes.length)))) return null;
  }
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const q of pisteRuns) for (const r of q.runs) strokePath(ctx, r, 'rgba(255,255,255,0.95)', lw + 2.2 * U);
  for (let d = 0; d <= 3; d++) for (const q of pisteRuns) if (q.p.diff === d) for (const r of q.runs) strokePath(ctx, r, PISTE_COLORS[d], lw);

  // lifts: the cable between the stations (a little above them), hidden behind ridges
  const occ = new Occupancy(16 * U);
  const liftRuns = data.lifts.map((l) => {
    const a = proj(l.ax, l.ay + 6, l.az), b = proj(l.bx, l.by + 6, l.bz);
    const n = clamp(Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / (4 * U)), 2, 300), pts2 = [];
    for (let s = 0; s <= n; s++) {
      const f = s / n, x = lerp(l.ax, l.bx, f), z = lerp(l.az, l.bz, f), y = Math.max(lerp(l.ay, l.by, f) + 6, T.heightAt(x, z) + 2);
      const q = proj(x, y, z);
      q[2] = q[2] && seen(x, y, z);
      pts2.push(q);
    }
    return { l, a, b, aOk: pts2[0][2], bOk: pts2[n][2], runs: runsOf(pts2) };
  });
  for (const L of liftRuns) for (const r of L.runs) drawLift(ctx, L.l.type, r[0], r[r.length - 1]);
  const stR = 2.6 * U;
  for (const L of liftRuns) for (const [q, ok, r] of [[L.a, L.aOk, stR], [L.b, L.bOk, stR * 0.85]]) {
    if (!ok) continue;
    ctx.beginPath(); ctx.arc(q[0], q[1], r, 0, Math.PI * 2);
    ctx.fillStyle = LIFT_INK; ctx.fill(); ctx.lineWidth = 1.1 * U; ctx.strokeStyle = '#fff'; ctx.stroke();
    occ.add([[q[0], q[1], r + 1.5 * U]]);
  }
  progress(0.85);

  // no names under the title, the north arrow or in the fade
  const fadeH = 30 * U;
  occ.add(lineCircles(0, HEAD * 0.55, W, HEAD * 0.55, HEAD * 0.6));
  const naR = 17 * U, na = [W - PAD - naR, HEAD + naR + 4 * U];
  occ.add([[na[0], na[1], naR + 3 * U]]);
  const LF = { mx: 0, my: 0, mw: W, mh: Hr - fadeH * 0.7 };

  // summit: the highest top station or piste start, with its altitude
  let top = null;
  for (const l of data.lifts) if (!top || l.by > top.y) top = { x: l.bx, y: l.by, z: l.bz };
  for (const p of data.pistes) if (!top || p.P[1] > top.y) top = { x: p.P[0], y: p.P[1], z: p.P[2] };
  const marks = [];
  if (top && seen(top.x, top.y + 4, top.z)) {
    const q = proj(top.x, top.y, top.z);
    const txt = `${Math.round(realAlt(top.y) / 10) * 10}\u202fm`;
    ctx.font = font(900, 11 * U);
    const tw = ctx.measureText(txt).width + 14 * U, y = q[1] - 14 * U;
    const cs = lineCircles(q[0] - tw / 2, y, q[0] + tw / 2, y, 7 * U);
    if (occ.free(cs) && y > HEAD) { occ.add(cs); marks.push({ x: q[0], y, txt, gx: q[0], gy: q[1] }); }
  }

  // villages
  const vfs = 15 * U, village = [];
  for (const h of data.homes) {
    if (!h.name) continue;
    const gy = T.heightAt(h.x, h.z);
    const q = proj(h.x, gy, h.z);
    if (!q[2] || q[0] < 0 || q[0] > W || q[1] < HEAD || q[1] > LF.mh || !seen(h.x, gy + 6, h.z)) continue;
    const y = q[1] + 13 * U;
    ctx.font = font(900, vfs);
    const txt = h.name.toUpperCase(), tw = measureSpaced(ctx, txt, 0.08 * vfs);
    occ.add(lineCircles(q[0] - tw / 2, y, q[0] + tw / 2, y, vfs * 0.62));
    village.push({ txt, px: q[0], py: y });
  }
  // service pictos above their building
  const badgeR = 8.5 * U, badges = [];
  const svc = data.buildings.filter((b) => SERVICE[b.type]).sort((a, b) => (a.type === 'home' ? -1 : 0) - (b.type === 'home' ? -1 : 0));
  for (const b of svc) {
    const gy = T.heightAt(b.x, b.z), def = BUILDINGS[b.type];
    if (!seen(b.x, gy + 5, b.z)) continue;
    const q = proj(b.x, gy + (def.h || 6), b.z);
    for (const [ox, oy] of [[0, -1.5], [1.6, -1.1], [-1.6, -1.1], [0, -3], [2.2, 0], [-2.2, 0]]) {
      const c = [[q[0] + ox * badgeR, q[1] + oy * badgeR, badgeR + 1.2 * U]];
      if (c[0][1] < HEAD || c[0][1] > LF.mh || c[0][0] < badgeR || c[0][0] > W - badgeR) continue;
      if (occ.free(c)) { occ.add(c); badges.push({ type: b.type, x: c[0][0], y: c[0][1], ax: q[0], ay: q[1] }); break; }
    }
  }
  // names, by importance (length on the poster); a name that does not fit is left out
  const pfs = 11.5 * U, lfs = 10.5 * U, cand = [];
  for (const q of pisteRuns) for (const r of q.runs) cand.push({ kind: 'piste', q, r, imp: polyLen(r) });
  for (const L of liftRuns) for (const r of L.runs) cand.push({ kind: 'lift', L, r, imp: polyLen(r) * 1.15 });
  cand.sort((a, b) => b.imp - a.imp);
  const done = new Set(), labels = [];
  for (const c of cand) {
    const key = c.kind === 'piste' ? c.q : c.L;
    if (done.has(key)) continue;
    if (c.kind === 'piste') {
      if (!c.q.p.name) continue;
      ctx.font = font(800, pfs);
      const lab = placeAlong(c.r, ctx.measureText(c.q.p.name).width + 2 * U, pfs, occ, LF);
      if (lab) { done.add(key); labels.push({ ...lab, text: c.q.p.name, fs: pfs, w: 800, col: shade(PISTE_COLORS[c.q.p.diff], c.q.p.diff === 3 ? 1 : 0.78), style: '' }); }
    } else {
      if (!c.L.l.name) continue;
      ctx.font = font(700, lfs, 'italic');
      const lab = placeAlong([c.r[0], c.r[c.r.length - 1]], ctx.measureText(c.L.l.name).width + 2 * U, lfs, occ, LF, 0.95 * lfs);
      if (lab) { done.add(key); labels.push({ ...lab, text: c.L.l.name, fs: lfs, w: 700, col: LIFT_INK, style: 'italic' }); }
    }
  }
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const L of labels) {
    ctx.save(); ctx.translate(L.x, L.y); ctx.rotate(L.ang);
    ctx.font = font(L.w, L.fs, L.style);
    ctx.lineWidth = 0.42 * L.fs; ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.strokeText(L.text, 0, 0);
    ctx.fillStyle = L.col; ctx.fillText(L.text, 0, 0);
    ctx.restore();
  }
  for (const B of badges) drawBadge(ctx, B, badgeR);
  for (const m of marks) {
    ctx.beginPath(); ctx.moveTo(m.gx, m.gy - 2 * U); ctx.lineTo(m.gx - 4 * U, m.gy - 9 * U); ctx.lineTo(m.gx + 4 * U, m.gy - 9 * U); ctx.closePath();
    ctx.fillStyle = INK; ctx.fill();
    ctx.font = font(900, 11 * U);
    ctx.lineWidth = 0.45 * 11 * U; ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.strokeText(m.txt, m.x, m.y - 2 * U);
    ctx.fillStyle = INK; ctx.fillText(m.txt, m.x, m.y - 2 * U);
  }
  for (const v of village) { ctx.font = font(900, vfs); drawSpaced(ctx, v.txt, v.px, v.py, 0.08 * vfs, INK, 0.5 * vfs); }

  // title band: a veil of paper over the sky, fade at the bottom into the footer, north arrow
  const veil = ctx.createLinearGradient(0, 0, 0, HEAD * 1.25);
  veil.addColorStop(0, 'rgba(247,249,253,0.92)'); veil.addColorStop(0.7, 'rgba(247,249,253,0.55)'); veil.addColorStop(1, 'rgba(247,249,253,0)');
  ctx.fillStyle = veil; ctx.fillRect(0, 0, W, HEAD * 1.25);
  const fade = ctx.createLinearGradient(0, Hr - fadeH, 0, Hr);
  fade.addColorStop(0, 'rgba(247,249,253,0)'); fade.addColorStop(1, PAPER);
  ctx.fillStyle = fade; ctx.fillRect(0, Hr - fadeH, W, fadeH);
  // north on the poster: project a short northward step from the middle of the domain
  const a = proj(target.x, target.y, target.z), b = proj(target.x, target.y, target.z - dist * 0.05);
  drawNorth(ctx, na[0], na[1], naR, Math.atan2(b[0] - a[0], -(b[1] - a[1])));
  const F = { mx: PAD, my: 0, mw: W - 2 * PAD, mh: Hr };
  drawHeader(ctx, F, data);
  drawFooter(ctx, F, data);
  progress(1);
  return { canvas, yaw };
}

/** label of a viewpoint for the UI */
export function panoViewLabel(id) { return t(`pmap.view.${id}`); }
