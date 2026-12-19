// Network markers: billboard sprites that show every connection point of the ski network while the piste / lift
// tool is active (lift bottoms/tops, piste starts/ends, the village) with their WALK CIRCLES (WALK_LINK_RADIUS,
// HOME_WALK_RADIUS around villages), a pulsing glow on points that still need a connection, dotted footprints for
// every walk link of the graph (always on, subtle), dotted "would-be" walk links for the tool previews, and
// always-on labelled warnings above pistes / lifts that are unreachable or dead ends.
// Also exports the "link" helpers (who is attached to a given point, as a readable status) used by the tools, the
// info panel and the entity systems for tooltips and post-build toasts. The rule itself lives in sim/graph.js
// (`findLink`), so what is shown is exactly what the skiers do.
//
// Instantiated by PisteSystem.init() as `game.networkMarkers`.
//   markers.setHover(key|null)        highlight one marker (keys: 'home:<id>', 'lb:<id>', 'lt:<id>', 'ps:<id>', 'pe:<id>')
//   markers.markerKey(kind, ref)      key for a snap result of PisteSystem.snapPoint()
//   markers.hovered()                 -> the hovered marker record {key, kind, id, x, z, needs} or null
//   markers.setPreviewLinks(list)     dotted would-be walk links [{ax, az, bx, bz, level:'ok'|'warn'|'bad'}] (or null)
//   markers.refresh()                 rebuild marker/warning sprites from the game state
import * as THREE from 'three';
import { HOME_WALK_RADIUS, WALK_LINK_RADIUS, BUILDINGS, QUEUE } from '../config/balance.js';
import { t, onLangChange } from '../core/i18n.js';
import { fmtWait } from '../ui/kit.js';
import { findLink, findBuildingLink, LINK_RULE } from '../sim/graph.js';
import { dispM } from '../world/altitude.js';
import { uiPx } from '../ui/uiScale.js';

const COL_LIFT = '#4a86e8';
const COL_HOME = '#4fae7b';
const COL_HOVER = '#ffd23f';
const COL_GLOW = '#ff9f1a';
export const LEVEL_COLORS = { ok: '#3f9a68', warn: '#e08a1e', bad: '#d94c4a' };
const PATH_SPACING = 3.2;     // m between footprint dots
const PATH_DOT = 0.55;        // footprint dot radius (m)
const PREVIEW_CAP = 320;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// ------------------------------------------------------------------ link helpers (no rendering)
const _door = { x: 0, y: 0, z: 0 };

/** village anchors (door of each home building) */
export function homeAnchors(game) {
  const out = [];
  for (const home of game.state.buildings || []) {
    if (home.type !== 'home') continue;
    if (game.buildings?.doorPosition && game.buildings.doorPosition(home.id, _door)) out.push({ id: home.id, x: _door.x, z: _door.z, nameKey: home.nameKey || null });
    else out.push({ id: home.id, x: home.x, z: home.z, nameKey: home.nameKey || null });
  }
  return out;
}

/** village anchor nearest to (x,z) (or the first one without coordinates); null if none */
export function homeAnchor(game, x, z) {
  const all = homeAnchors(game);
  if (!all.length) return null;
  if (x === undefined) return all[0];
  let best = all[0], bd = Infinity;
  for (const h of all) { const d = Math.hypot(h.x - x, h.z - z); if (d < bd) { bd = d; best = h; } }
  return best;
}

function liftEnds(game) {
  const out = [];
  for (const l of game.state.lifts || []) {
    const rt = game.lifts?.getRuntime?.(l.id);
    if (!rt) continue;
    out.push({ id: l.id, name: l.name, type: l.type, ax: rt.ax, az: rt.az, bx: rt.bx, bz: rt.bz });
  }
  return out;
}

function pisteEnds(game) {
  const out = [];
  for (const p of game.state.pistes || []) {
    const rt = game.pistes?.getRuntime?.(p.id);
    if (!rt || !(rt.n >= 2)) continue;
    const P = rt.polyline, n = rt.n;
    out.push({ id: p.id, name: p.name, difficulty: rt.difficulty | 0, sx: P[0], sz: P[2], ex: P[(n - 1) * 3], ez: P[(n - 1) * 3 + 2] });
  }
  return out;
}

/** UI role -> graph role */
const ROLE = { start: 'pisteStart', end: 'pisteEnd', bottom: 'liftBottom', top: 'liftTop' };
/** roles where a missing link is a dead end (red) rather than "not served yet" (orange) */
const OUT_ROLES = new Set(['end', 'top']);

function homeName(link) { return link.nameKey ? t(link.nameKey) : t('piste.net.village'); }

function finishLink(link) {
  if (link && link.kind === 'home') link.name = homeName(link);
  return link;
}

/** what feeds a piste that STARTS at (x,z): a lift top, the end of another piste, another piste's line, the village */
export function pisteStartLink(game, x, z, ignorePisteId) {
  return finishLink(findLink(game, 'pisteStart', x, z, { ignorePiste: ignorePisteId }).link);
}

/** where a piste that ENDS at (x,z) leads: a lift bottom, another piste, the village */
export function pisteEndLink(game, x, z, ignorePisteId) {
  return finishLink(findLink(game, 'pisteEnd', x, z, { ignorePiste: ignorePisteId }).link);
}

/** what feeds a lift whose bottom station is at (x,z) */
export function liftBottomLink(game, x, z, ignoreLiftId) {
  return finishLink(findLink(game, 'liftBottom', x, z, { ignoreLift: ignoreLiftId }).link);
}

/** what a lift whose top station is at (x,z) leads to */
export function liftTopLink(game, x, z, ignoreLiftId) {
  return finishLink(findLink(game, 'liftTop', x, z, { ignoreLift: ignoreLiftId }).link);
}

/** pistes that skiers can take from a top station at (x,z) (start nearby or piste line within walking distance) */
export function pistesServedAt(game, x, z, ignoreLiftId) {
  const r = findLink(game, 'liftTop', x, z, { ignoreLift: ignoreLiftId });
  const seen = new Set(), out = [];
  for (const c of r.candidates) {
    if ((c.kind !== 'pisteStart' && c.kind !== 'piste') || seen.has(c.id)) continue;
    seen.add(c.id);
    out.push({ id: c.id, name: c.name, difficulty: c.difficulty, dist: c.dist });
  }
  return out;
}

function gender(type) { return t(`lift.gender.${type}`) === 'f' ? 'f' : 'm'; }
function liftRef(fam, link) { return t(`piste.net.lift${fam}.${gender(link.type)}`, { name: link.name }); }

function linkParams(link) {
  const params = { name: link.name, village: link.kind === 'home' ? (link.name || homeName(link)) : '' };
  if (link.kind === 'liftTop' || link.kind === 'liftBottom') {
    params.of = liftRef('Of', link); params.by = liftRef('By', link); params.to = liftRef('To', link);
  }
  return params;
}

/** noun phrase for a (rejected) candidate: "le Téléski du Col", "la piste X", "le village" */
function nounOf(c) {
  if (c.kind === 'home') return c.nameKey ? t(c.nameKey) : t('piste.net.village');
  if (c.kind === 'liftTop' || c.kind === 'liftBottom') return t(`piste.net.noun.${c.kind}.${gender(c.type)}`, { name: c.name });
  return t(`piste.net.noun.${c.kind}`, { name: c.name });
}

/**
 * Readable status of one end of a piste / lift.
 * @param {'start'|'end'|'bottom'|'top'} role
 * @param {object|null} link a link from findLink / *Link helpers (null = none)
 * @param {object|null} [near] closest rejected candidate (findLink().near) for the "none" message
 * @returns {{ok:boolean, level:'ok'|'warn'|'bad', text:string, walk:number}} walk = metres on foot (0 if none)
 */
export function describeLink(role, link, near = null) {
  const out = OUT_ROLES.has(role);
  if (!link) {
    let text = t(`piste.net.${role}.none`, { r: dispM(WALK_LINK_RADIUS), home: dispM(HOME_WALK_RADIUS) });
    if (near) {
      const what = nounOf(near);
      const r = near.kind === 'home' ? HOME_WALK_RADIUS : WALK_LINK_RADIUS;
      if (near.why === 'steep') text += ` · ${t('piste.net.near.steep', { what, h: dispM(near.rise) })}`;
      else text += ` · ${t('piste.net.near.far', { what, m: dispM(near.dist), r: dispM(r) })}`;
    }
    return { ok: false, level: out ? 'bad' : 'warn', text: `⚠ ${text}`, walk: 0 };
  }
  const key = `piste.net.${role}.${link.kind}`;
  let text = t(key, linkParams(link));
  const walk = link.walk && link.dist > LINK_RULE.merge ? Math.round(link.dist) : 0;
  if (walk) text += ` ${t('piste.net.walk', { m: dispM(walk) })}`;
  if (link.live === false) {
    text += ` — ${t(out ? 'piste.net.notLive.out' : 'piste.net.notLive.in')}`;
    return { ok: true, level: 'warn', text: `⚠ ${text}`, walk };
  }
  return { ok: true, level: 'ok', text: `${text} ✓`, walk };
}

/**
 * One call for the tools: evaluates the rule at (x,z) for a role and returns the readable status, the link and the
 * would-be walk segment (for setPreviewLinks).
 * @param {'start'|'end'|'bottom'|'top'} role
 * @param {{ignorePiste?:number, ignoreLift?:number, y?:number}} [opts]
 * @returns {{ok:boolean, level:'ok'|'warn'|'bad', text:string, walk:number, link:object|null, near:object|null,
 *            path:{ax:number,az:number,bx:number,bz:number,level:string}|null}}
 */
export function linkStatus(game, role, x, z, opts = {}) {
  const r = findLink(game, ROLE[role], x, z, opts);
  const link = finishLink(r.link);
  const d = describeLink(role, link, r.near);
  let path = null;
  if (link && link.walk && link.dist > LINK_RULE.merge) path = { ax: x, az: z, bx: link.x, bz: link.z, level: d.level };
  else if (!link && r.near && r.near.dist < (r.near.kind === 'home' ? HOME_WALK_RADIUS : WALK_LINK_RADIUS) * 2) {
    path = { ax: x, az: z, bx: r.near.x, bz: r.near.z, level: 'bad' };   // shows how far it is
  }
  return { ...d, link, near: r.near, path };
}

/**
 * Same as linkStatus for a building (being placed, or an existing one with opts.id): who brings skiers to it.
 * @param {{id?:number}} [opts] id of an existing building (its own record is ignored)
 * @returns {{ok:boolean, level:'ok'|'warn'|'bad', text:string, walk:number, link:object|null, near:object|null,
 *            path:{ax:number,az:number,bx:number,bz:number,level:string}|null}}
 */
export function buildingLinkStatus(game, type, x, z, rot = 0, opts = {}) {
  const r = findBuildingLink(game, type, x, z, rot, { ignoreBuilding: opts.id });
  const link = finishLink(r.link);
  let level, text, walk = 0, path = null;
  if (!link) {
    level = 'bad';
    text = t('building.net.none', { r: dispM(WALK_LINK_RADIUS), home: dispM(HOME_WALK_RADIUS) });
    const near = r.near;
    if (near) {
      const rr = near.kind === 'home' ? HOME_WALK_RADIUS : WALK_LINK_RADIUS;
      text += ` · ${t('piste.net.near.far', { what: nounOf(near), m: dispM(near.dist), r: dispM(rr) })}`;
      if (near.dist < rr * 2) path = { ax: near.fx, az: near.fz, bx: near.x, bz: near.z, level: 'bad' };
    }
    text = `⚠ ${text}`;
  } else {
    text = t(`building.net.${link.kind}`, linkParams(link));
    if (link.kind !== 'home') {
      walk = Math.round(link.dist);
      if (walk > 2) text += ` ${t('piste.net.walk', { m: dispM(walk) })}`;
      path = { ax: link.fx, az: link.fz, bx: link.x, bz: link.z, level: 'ok' };
    }
    if (link.live === false) {
      level = 'warn';
      text = `⚠ ${text} — ${t('piste.net.notLive.in')}`;
      if (path) path.level = 'warn';
    } else {
      level = 'ok';
      text += ' ✓';
    }
  }
  return { ok: !!link, level, text, walk, link, near: r.near, path };
}

/**
 * Full connection report of an existing piste (info panel, toasts).
 * @returns {{ok:boolean, reachable:boolean, returns:boolean, start:object, end:object, fixKey:string|null}}
 */
export function pisteConnection(game, id) {
  const rt = game.pistes?.getRuntime?.(id);
  const gs = game.graph?.pisteStatus?.(id) || null;
  if (!rt || !(rt.n >= 2)) return { ok: false, reachable: false, returns: false, start: null, end: null, fixKey: null };
  const P = rt.polyline, k = (rt.n - 1) * 3;
  const start = linkStatus(game, 'start', P[0], P[2], { ignorePiste: id, y: P[1] });
  const end = linkStatus(game, 'end', P[k], P[k + 2], { ignorePiste: id, y: P[k + 1] });
  const reachable = gs ? gs.reachable : start.level === 'ok';
  const returns = gs ? gs.returns : end.level === 'ok';
  let fixKey = null;
  if (!reachable) fixKey = start.link ? 'piste.fix.startChain' : 'piste.fix.start';
  else if (!returns) fixKey = end.link ? 'piste.fix.endChain' : 'piste.fix.end';
  return { ok: reachable && returns, reachable, returns, start, end, fixKey };
}

/**
 * Full connection report of an existing lift (for the lift info panel / lift tool).
 * @returns {{ok:boolean, reachable:boolean, returns:boolean, bottom:object, top:object, fixKey:string|null}}
 */
export function liftConnection(game, id) {
  const rt = game.lifts?.getRuntime?.(id);
  const gs = game.graph?.liftStatus?.(id) || null;
  if (!rt) return { ok: false, reachable: false, returns: false, bottom: null, top: null, fixKey: null };
  const bottom = linkStatus(game, 'bottom', rt.ax, rt.az, { ignoreLift: id, y: rt.ay });
  const top = linkStatus(game, 'top', rt.bx, rt.bz, { ignoreLift: id, y: rt.by });
  const reachable = gs ? gs.reachable : bottom.level === 'ok';
  const returns = gs ? gs.returns : top.level === 'ok';
  let fixKey = null;
  if (!reachable) fixKey = 'piste.fix.liftBottom';
  else if (!returns) fixKey = 'piste.fix.liftTop';
  return { ok: reachable && returns, reachable, returns, bottom, top, fixKey };
}

/** short phrase for a toast, e.g. "desservie par le Téléski des Sapins" */
export function shortLink(link) {
  if (!link) return '';
  return t(`piste.net.short.${link.kind}`, linkParams(link));
}

// ------------------------------------------------------------------ textures
function mkCanvas(w = 128, h = w) {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  return [cv, cv.getContext('2d')];
}

function toTexture(cv) {
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function ringBase(ctx, r = 46, lw = 11) {
  ctx.fillStyle = 'rgba(255,255,255,0.42)';
  ctx.beginPath(); ctx.arc(64, 64, r, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#ffffff'; ctx.lineWidth = lw;
  ctx.beginPath(); ctx.arc(64, 64, r, 0, Math.PI * 2); ctx.stroke();
}

function makeTextures() {
  const T = {};
  const white = (ctx) => { ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#ffffff'; };
  const arrow = (up) => {
    const [cv, ctx] = mkCanvas(); ringBase(ctx); white(ctx);
    const s = up ? -1 : 1;
    ctx.beginPath(); ctx.moveTo(64, 64 + s * 24); ctx.lineTo(44, 64 - s * 2); ctx.lineTo(84, 64 - s * 2); ctx.closePath(); ctx.fill();
    ctx.fillRect(58, up ? 64 : 40, 12, 24);
    return toTexture(cv);
  };
  T.liftBottom = arrow(true);
  T.liftTop = arrow(false);
  { // piste start: ring + play triangle pointing down
    const [cv, ctx] = mkCanvas(); ringBase(ctx); white(ctx);
    ctx.beginPath(); ctx.moveTo(64, 84); ctx.lineTo(46, 48); ctx.lineTo(82, 48); ctx.closePath(); ctx.fill();
    T.pisteStart = toTexture(cv);
  }
  { // piste end: ring + flag
    const [cv, ctx] = mkCanvas(); ringBase(ctx); white(ctx);
    ctx.fillRect(52, 38, 7, 52);
    ctx.beginPath(); ctx.moveTo(59, 38); ctx.lineTo(86, 49); ctx.lineTo(59, 60); ctx.closePath(); ctx.fill();
    T.pisteEnd = toTexture(cv);
  }
  { // home: double ring + house
    const [cv, ctx] = mkCanvas(); ringBase(ctx, 54, 9); white(ctx);
    ctx.lineWidth = 5; ctx.beginPath(); ctx.arc(64, 64, 41, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(64, 38); ctx.lineTo(90, 62); ctx.lineTo(80, 62); ctx.lineTo(80, 88); ctx.lineTo(48, 88); ctx.lineTo(48, 62); ctx.lineTo(38, 62); ctx.closePath(); ctx.fill();
    T.home = toTexture(cv);
  }
  { // glow
    const [cv, ctx] = mkCanvas();
    const g = ctx.createRadialGradient(64, 64, 20, 64, 64, 62);
    g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.55, 'rgba(255,255,255,0.85)'); g.addColorStop(0.75, 'rgba(255,255,255,0.35)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, 128, 128);
    T.glow = toTexture(cv);
  }
  return T;
}

const WARN_W = 384, WARN_H = 96;
/** labelled warning pill: icon disc + short text ("Inaccessible", "Sans issue"...) */
function makeWarnTexture(kind, text) {
  const [cv, ctx] = mkCanvas(WARN_W, WARN_H);
  const col = kind === 'dead' ? LEVEL_COLORS.bad : LEVEL_COLORS.warn;
  let font = 40;
  ctx.font = `800 ${font}px Nunito, system-ui, sans-serif`;
  while (ctx.measureText(text).width > WARN_W - 120 && font > 22) { font -= 2; ctx.font = `800 ${font}px Nunito, system-ui, sans-serif`; }
  const tw = Math.min(WARN_W - 120, ctx.measureText(text).width);
  const w = tw + 112, x0 = (WARN_W - w) / 2, h = 76, y0 = (WARN_H - h) / 2, r = h / 2;
  ctx.beginPath();
  ctx.moveTo(x0 + r, y0); ctx.lineTo(x0 + w - r, y0); ctx.arc(x0 + w - r, y0 + r, r, -Math.PI / 2, Math.PI / 2);
  ctx.lineTo(x0 + r, y0 + h); ctx.arc(x0 + r, y0 + r, r, Math.PI / 2, Math.PI * 1.5); ctx.closePath();
  ctx.fillStyle = col; ctx.fill();
  ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 6; ctx.stroke();
  // icon: "!" (unreachable) or a no-entry bar (dead end)
  const cx = x0 + r + 2, cy = WARN_H / 2;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.arc(cx, cy, 25, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = col;
  if (kind === 'dead') ctx.fillRect(cx - 15, cy - 5, 30, 10);
  else {
    ctx.beginPath(); ctx.moveTo(cx - 5, cy - 17); ctx.lineTo(cx + 5, cy - 17); ctx.lineTo(cx + 3, cy + 5); ctx.lineTo(cx - 3, cy + 5); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.arc(cx, cy + 13, 4.5, 0, Math.PI * 2); ctx.fill();
  }
  ctx.fillStyle = '#ffffff'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  ctx.fillText(text, cx + 36, cy + 2, WARN_W - 120);
  return toTexture(cv);
}

/** draped ring ribbons (walk circles) in one geometry */
function ringGeometry(circles, heightAt) {
  let nv = 0, ni = 0;
  const segsOf = (c) => (c.r > 60 ? 96 : 48);
  for (const c of circles) { const s = segsOf(c); nv += (s + 1) * 2; ni += s * 6; }
  const pos = new Float32Array(nv * 3), col = new Float32Array(nv * 3), idx = new Uint32Array(ni);
  const cc = new THREE.Color();
  let v = 0, k = 0;
  for (const c of circles) {
    const s = segsOf(c), hw = c.w / 2;
    cc.set(c.color);
    const base = v;
    for (let i = 0; i <= s; i++) {
      const a = (i / s) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      for (const rr of [c.r - hw, c.r + hw]) {
        const x = c.x + ca * rr, z = c.z + sa * rr;
        pos[v * 3] = x; pos[v * 3 + 1] = heightAt(x, z) + 0.7; pos[v * 3 + 2] = z;
        col[v * 3] = cc.r; col[v * 3 + 1] = cc.g; col[v * 3 + 2] = cc.b;
        v++;
      }
    }
    for (let i = 0; i < s; i++) {
      const a = base + i * 2;
      idx[k++] = a; idx[k++] = a + 1; idx[k++] = a + 3; idx[k++] = a; idx[k++] = a + 3; idx[k++] = a + 2;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

// ------------------------------------------------------------------ system
export class NetworkMarkers {
  constructor(game) {
    this.game = game;
    this.group = new THREE.Group();
    this.group.name = 'network-markers';
    this.mode = 'off';              // 'off' | 'piste' | 'lift'
    this.markers = new Map();       // key -> record
    this.warnings = new Map();      // 'piste:id' | 'pisteEnd:id' | 'lift:id' | 'liftTop:id' -> { sprite, x, z, phase, kind }
    this._hoverKey = null;
    this._time = 0;
    this._dirty = true;
    this._warnDirty = true;
    this._pathsDirty = true;
    this._offs = [];
    this._tex = null;
    this._warnTex = null;
    this._built = false;
    this.zones = null;              // walk circles (tool modes)
    this.paths = null;              // footprint dots of the graph walk links (always on)
    this._pathCap = 0;
    this.preview = null;            // would-be walk links of the tool preview
    this._m4 = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._v = new THREE.Vector3();
    this._s = new THREE.Vector3();
    this._c = new THREE.Color();
  }

  init() {
    if (this._built) return;
    this._built = true;
    this._tex = makeTextures();
    this._makeWarnTextures();
    this.queues = new QueueLabels(this.game);
    this.queues.init();
    this.game.scene.add(this.group);
    this._dotGeo = new THREE.CircleGeometry(1, 8);
    this._dotGeo.rotateX(-Math.PI / 2);
    this._pathMat = new THREE.MeshBasicMaterial({
      color: '#6f7fa6', transparent: true, opacity: 0.5, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
    });
    this._zoneMat = new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, opacity: 0.5, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    });
    this.preview = new THREE.InstancedMesh(this._dotGeo, new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.95, depthTest: false, depthWrite: false }), PREVIEW_CAP);
    this.preview.count = 0; this.preview.frustumCulled = false; this.preview.renderOrder = 1003;
    this.preview.setColorAt(0, this._c.set('#ffffff'));
    this.group.add(this.preview);
    const ev = this.game.events;
    const dirty = () => { this._dirty = true; };
    this._offs.push(
      ev.on('tool:changed', (e) => this._setMode(e && e.id)),
      ev.on('pistes:changed', () => { dirty(); this._pruneWarnings(); }),
      ev.on('lifts:changed', () => { dirty(); this._pruneWarnings(); }),
      ev.on('buildings:changed', dirty),
      ev.on('terrain:changed', () => { dirty(); this._warnDirty = true; this._pathsDirty = true; }),
      ev.on('network:rebuilt', () => { this._dirty = true; this._warnDirty = true; this._pathsDirty = true; }),
      ev.on('game:loaded', () => { this._dirty = true; this._warnDirty = true; this._pathsDirty = true; }),
      onLangChange(() => { this._makeWarnTextures(); this._warnDirty = true; }),
    );
    this._setMode(this.game.tools?.active);
  }

  /** show / hide the floating queue labels above lift bottom stations (persisted in localStorage) */
  setQueueLabels(on) { this.queues?.setEnabled(on); }
  queueLabelsOn() { return !!this.queues?.enabled; }

  dispose() {
    for (const off of this._offs) off();
    this._offs.length = 0;
    this.queues?.dispose(); this.queues = null;
    this._clearMarkers();
    for (const w of this.warnings.values()) this._killSprite(w.sprite);
    this.warnings.clear();
    this._setZones(null);
    if (this.paths) { this.paths.removeFromParent(); this.paths.dispose(); this.paths = null; }
    if (this.preview) { this.preview.removeFromParent(); this.preview.material.dispose(); this.preview.dispose(); this.preview = null; }
    this._dotGeo?.dispose(); this._pathMat?.dispose(); this._zoneMat?.dispose();
    this.group.removeFromParent();
    for (const tx of Object.values(this._tex || {})) tx.dispose();
    for (const tx of Object.values(this._warnTex || {})) tx.dispose();
    this._tex = null; this._warnTex = null;
    this._built = false;
  }

  /** force a rebuild at the next tick (also called after loading a game) */
  refresh() { this._dirty = true; this._warnDirty = true; this._pathsDirty = true; }

  _setMode(id) {
    this.mode = id === 'piste' || id === 'lift' ? id : id === 'building' || id === 'lodging' ? 'build' : 'off';
    this._hoverKey = null;
    this._dirty = true;
    if (this.mode === 'off') this.setPreviewLinks(null);
    if (this._pathMat) this._pathMat.opacity = this.mode === 'off' ? 0.5 : 0.85;
  }

  _makeWarnTextures() {
    for (const tx of Object.values(this._warnTex || {})) tx.dispose();
    this._warnTex = {
      piste: makeWarnTexture('warn', t('piste.net.flag.unreachable')),
      pisteEnd: makeWarnTexture('dead', t('piste.net.flag.deadEnd')),
      lift: makeWarnTexture('warn', t('piste.net.flag.liftUnserved')),
      liftTop: makeWarnTexture('dead', t('piste.net.flag.liftNoPiste')),
      building: makeWarnTexture('warn', t('building.net.flag.unlinked')),
    };
    for (const w of this.warnings.values()) w.sprite.material.map = this._warnTex[w.kind];
  }

  // ------------------------------------------------------------------ hover API
  markerKey(kind, ref) {
    if (kind === 'home') return `home:${ref}`;
    if (kind === 'liftBottom') return `lb:${ref}`;
    if (kind === 'liftTop') return `lt:${ref}`;
    if (kind === 'pisteStart') return `ps:${ref}`;
    if (kind === 'pisteEnd') return `pe:${ref}`;
    return null;
  }

  setHover(key) { this._hoverKey = key || null; }

  /** @returns {{key,kind,id,x,z,needs}|null} */
  hovered() { return this._hoverKey ? (this.markers.get(this._hoverKey) || null) : null; }

  // ------------------------------------------------------------------ preview walk links (tools)
  /**
   * Dotted would-be walk links drawn on top of everything (tool previews). Cheap: one InstancedMesh, call it on
   * every pointer move. @param {Array<{ax:number,az:number,bx:number,bz:number,level?:'ok'|'warn'|'bad'}>|null} list
   */
  setPreviewLinks(list) {
    const m = this.preview;
    if (!m) return;
    if (!list || !list.length) { if (m.count) { m.count = 0; m.instanceMatrix.needsUpdate = true; } return; }
    const T = this.game.terrain, cam = this.game.camera.position;
    let c = 0;
    for (const l of list) {
      if (!l) continue;
      const len = Math.hypot(l.bx - l.ax, l.bz - l.az);
      if (len < 2) continue;
      const mx = (l.ax + l.bx) / 2, mz = (l.az + l.bz) / 2;
      const d = Math.hypot(cam.x - mx, cam.y - T.heightAt(mx, mz), cam.z - mz);
      const r = clamp(d * 0.0035, 0.6, 3.2);
      const n = Math.min(60, Math.max(2, Math.floor(len / (r * 3.2))));
      this._c.set(LEVEL_COLORS[l.level] || LEVEL_COLORS.ok);
      for (let i = 0; i <= n && c < PREVIEW_CAP; i++) {
        const f = i / n, x = l.ax + (l.bx - l.ax) * f, z = l.az + (l.bz - l.az) * f;
        this._v.set(x, T.heightAt(x, z) + 0.9, z);
        this._s.set(r, 1, r);
        this._m4.compose(this._v, this._q.identity(), this._s);
        m.setMatrixAt(c, this._m4);
        m.setColorAt(c, this._c);
        c++;
      }
    }
    m.count = c;
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }

  // ------------------------------------------------------------------ footpaths (graph walk links, always on)
  _rebuildPaths() {
    this._pathsDirty = false;
    const g = this.game, gr = g.graph, T = g.terrain;
    if (!gr || typeof gr.walkLinks !== 'function' || !T) return;
    const links = gr.walkLinks();
    let need = 0;
    for (const l of links) need += Math.max(0, Math.floor((l.len - 3) / PATH_SPACING));
    if (!this.paths || need > this._pathCap) {
      if (this.paths) { this.paths.removeFromParent(); this.paths.dispose(); }
      this._pathCap = Math.max(256, Math.ceil(need * 1.5));
      this.paths = new THREE.InstancedMesh(this._dotGeo, this._pathMat, this._pathCap);
      this.paths.frustumCulled = false; this.paths.renderOrder = 996;
      this.group.add(this.paths);
    }
    let c = 0;
    for (const l of links) {
      const n = Math.max(0, Math.floor((l.len - 3) / PATH_SPACING));
      for (let i = 0; i < n; i++) {
        const f = (1.5 + (i + 0.5) * PATH_SPACING) / l.len;
        const x = l.ax + (l.bx - l.ax) * f, z = l.az + (l.bz - l.az) * f;
        const r = PATH_DOT * (i % 2 ? 0.8 : 1);
        this._v.set(x, T.heightAt(x, z) + 0.3, z);
        this._s.set(r, 1, r);
        this._m4.compose(this._v, this._q.identity(), this._s);
        this.paths.setMatrixAt(c++, this._m4);
      }
    }
    this.paths.count = c;
    this.paths.instanceMatrix.needsUpdate = true;
  }

  // ------------------------------------------------------------------ walk circles (tool modes)
  _setZones(geo) {
    if (this.zones) { this.zones.removeFromParent(); this.zones.geometry.dispose(); this.zones = null; }
    if (!geo) return;
    this.zones = new THREE.Mesh(geo, this._zoneMat);
    this.zones.frustumCulled = false; this.zones.renderOrder = 997;
    this.group.add(this.zones);
  }

  _rebuildZones(list) {
    if (this.mode === 'off' || !list.length) { this._setZones(null); return; }
    const T = this.game.terrain;
    const circles = list.map((d) => ({
      x: d.x, z: d.z, color: d.color,
      r: d.kind === 'home' ? HOME_WALK_RADIUS : WALK_LINK_RADIUS,
      w: d.kind === 'home' ? 2.4 : 1.4,
    }));
    this._setZones(ringGeometry(circles, (x, z) => T.heightAt(x, z)));
  }

  // ------------------------------------------------------------------ sprites
  _mkSprite(tex, color, order) {
    const mat = new THREE.SpriteMaterial({ map: tex, color, transparent: true, depthTest: false, depthWrite: false, opacity: 0.9 });
    const s = new THREE.Sprite(mat);
    s.renderOrder = order;
    s.frustumCulled = false;
    this.group.add(s);
    return s;
  }

  _killSprite(s) {
    if (!s) return;
    s.removeFromParent();
    s.material.dispose();
  }

  _clearMarkers() {
    for (const m of this.markers.values()) { this._killSprite(m.sprite); this._killSprite(m.glow); }
    this.markers.clear();
  }

  // ------------------------------------------------------------------ rebuild
  _collect() {
    const g = this.game, T = g.terrain;
    const list = [];
    const add = (key, kind, id, x, z, color, base, needs) => list.push({ key, kind, id, x, z, y: T.heightAt(x, z), color, base, needs });
    const lifts = liftEnds(g), pistes = pisteEnds(g);
    const lift = this.mode === 'lift';
    for (const home of homeAnchors(g)) add(`home:${home.id}`, 'home', home.id, home.x, home.z, COL_HOME, 1.9, null);
    for (const l of lifts) {
      let needsB = null, needsT = null;
      if (this.mode === 'piste') {
        if (!liftBottomLink(g, l.ax, l.az, l.id)) needsB = 'piste.net.needs.liftBottom';
        if (!liftTopLink(g, l.bx, l.bz, l.id)) needsT = 'piste.net.needs.liftTop';
      }
      add(`lb:${l.id}`, 'liftBottom', l.id, l.ax, l.az, COL_LIFT, 1, needsB);
      add(`lt:${l.id}`, 'liftTop', l.id, l.bx, l.bz, COL_LIFT, 1, needsT);
    }
    for (const p of pistes) {
      const col = g.pistes.difficultyColor(p.difficulty);
      let needsS = null, needsE = null;
      if (lift) {
        if (!pisteStartLink(g, p.sx, p.sz, p.id)) needsS = 'piste.net.needs.pisteStart';
        if (!pisteEndLink(g, p.ex, p.ez, p.id)) needsE = 'piste.net.needs.pisteEnd';
      }
      add(`ps:${p.id}`, 'pisteStart', p.id, p.sx, p.sz, col, 1, needsS);
      add(`pe:${p.id}`, 'pisteEnd', p.id, p.ex, p.ez, col, 1, needsE);
    }
    return list;
  }

  _rebuild() {
    this._dirty = false;
    if (this.mode === 'off') { this._clearMarkers(); this._setZones(null); return; }
    const list = this._collect();
    this._rebuildZones(list);
    const seen = new Set();
    for (const d of list) {
      seen.add(d.key);
      let m = this.markers.get(d.key);
      if (!m) {
        m = { sprite: this._mkSprite(this._tex[d.kind], d.color, 1002), glow: null, phase: (this.markers.size * 0.9) % 6.28 };
        this.markers.set(d.key, m);
      }
      Object.assign(m, { key: d.key, kind: d.kind, id: d.id, x: d.x, z: d.z, y: d.y, color: d.color, base: d.base, needs: d.needs });
      m.sprite.material.map = this._tex[d.kind];
      if (d.needs && !m.glow) m.glow = this._mkSprite(this._tex.glow, COL_GLOW, 1001);
      else if (!d.needs && m.glow) { this._killSprite(m.glow); m.glow = null; }
    }
    for (const [k, m] of [...this.markers]) {
      if (!seen.has(k)) { this._killSprite(m.sprite); this._killSprite(m.glow); this.markers.delete(k); }
    }
    if (this._hoverKey && !this.markers.has(this._hoverKey)) this._hoverKey = null;
  }

  // ------------------------------------------------------------------ warnings (always on)
  _pruneWarnings() {
    const s = this.game.state;
    for (const [k, w] of [...this.warnings]) {
      const id = Number(k.split(':')[1]);
      const exists = w.kind === 'piste' || w.kind === 'pisteEnd' ? s.pistes.some((p) => p.id === id)
        : w.kind === 'building' ? s.buildings.some((b) => b.id === id) : s.lifts.some((l) => l.id === id);
      if (!exists) { this._killSprite(w.sprite); this.warnings.delete(k); }
    }
  }

  _refreshWarnings() {
    this._warnDirty = false;
    const g = this.game, gr = g.graph;
    if (!gr || typeof gr.isConnected !== 'function') {
      for (const w of this.warnings.values()) this._killSprite(w.sprite);
      this.warnings.clear();
      return;
    }
    const want = new Map();
    const pStat = (id) => (gr.pisteStatus ? gr.pisteStatus(id) : { reachable: gr.isConnected('piste', id) !== false, returns: true });
    const lStat = (id) => (gr.liftStatus ? gr.liftStatus(id) : { reachable: gr.isConnected('lift', id) !== false, returns: true });
    for (const p of g.state.pistes) {
      const rt = g.pistes.getRuntime(p.id);
      if (!rt || !(rt.n >= 1)) continue;
      const s = pStat(p.id);
      if (!s.reachable) want.set(`piste:${p.id}`, { kind: 'piste', x: rt.polyline[0], z: rt.polyline[2] });
      if (!s.returns) { const k = (rt.n - 1) * 3; want.set(`pisteEnd:${p.id}`, { kind: 'pisteEnd', x: rt.polyline[k], z: rt.polyline[k + 2] }); }
    }
    for (const l of g.state.lifts) {
      const rt = g.lifts.getRuntime(l.id);
      if (!rt) continue;
      const s = lStat(l.id);
      if (!s.reachable) want.set(`lift:${l.id}`, { kind: 'lift', x: rt.ax, z: rt.az });
      if (!s.returns) want.set(`liftTop:${l.id}`, { kind: 'liftTop', x: rt.bx, z: rt.bz });
    }
    for (const b of g.state.buildings) {
      if (b.type === 'home' || !BUILDINGS[b.type]) continue;
      if (gr.isConnected('building', b.id) === false) want.set(`building:${b.id}`, { kind: 'building', x: b.x, z: b.z, yOff: 6 + (BUILDINGS[b.type].d || 8) * 0.5 });
    }
    for (const [k, w] of [...this.warnings]) {
      if (!want.has(k)) { this._killSprite(w.sprite); this.warnings.delete(k); }
    }
    for (const [k, pos] of want) {
      let w = this.warnings.get(k);
      if (!w) {
        const sprite = this._mkSprite(this._warnTex[pos.kind], '#ffffff', 1000);
        sprite.material.opacity = 1;
        w = { sprite, phase: this.warnings.size * 1.3, kind: pos.kind };
        this.warnings.set(k, w);
      }
      w.x = pos.x; w.z = pos.z; w.yOff = pos.yOff || 0;
    }
  }

  // ------------------------------------------------------------------ per frame
  tick(dt) {
    if (!this._built) return;
    this._time += dt;
    this.queues?.tick(dt);
    if (this._warnDirty && this.game.graph) this._refreshWarnings();
    if (this._pathsDirty && this.game.graph) this._rebuildPaths();
    if (this._dirty) this._rebuild();
    const cam = this.game.camera.position, T = this.game.terrain;
    const tm = this._time;
    for (const m of this.markers.values()) {
      const hover = m.key === this._hoverKey;
      const d = Math.hypot(cam.x - m.x, cam.y - m.y, cam.z - m.z);
      const pulse = 1 + 0.07 * Math.sin(tm * 3 + m.phase);
      const s = clamp(d * 0.03, 3.2, 46) * m.base * (hover ? 1.55 : pulse);
      m.sprite.scale.set(s, s, 1);
      m.sprite.position.set(m.x, m.y + 2 + s * 0.15, m.z);
      const mat = m.sprite.material;
      mat.color.set(hover ? COL_HOVER : m.color);
      mat.opacity = hover ? 1 : 0.82 + 0.1 * Math.sin(tm * 3 + m.phase);
      if (m.glow) {
        const gs = s * (1.9 + 0.55 * Math.sin(tm * 4 + m.phase));
        m.glow.scale.set(gs, gs, 1);
        m.glow.position.set(m.x, m.y + 2, m.z);
        m.glow.material.opacity = 0.55 + 0.4 * Math.sin(tm * 4 + m.phase);
      }
    }
    const aspect = WARN_W / WARN_H;
    for (const w of this.warnings.values()) {
      const y = T.heightAt(w.x, w.z);
      const d = Math.hypot(cam.x - w.x, cam.y - y, cam.z - w.z);
      const s = clamp(d * 0.022, 2.6, 22);
      w.sprite.scale.set(s * aspect, s, 1);
      w.sprite.position.set(w.x, y + 7 + (w.yOff || 0) + s * 0.5 + 0.5 * Math.sin(tm * 2.4 + w.phase), w.z);
    }
  }
}



// ------------------------------------------------------------------ queue labels (DOM, positioned every frame)
const QL_KEY = 'peakside.queueLabels';
const QL_GREEN = QUEUE.GREEN, QL_ORANGE = QUEUE.ORANGE;   // estimated wait thresholds (sim seconds)
const QL_FAR = 900;                    // camera distance beyond which only red labels stay visible
const QL_COLORS = { green: '#3f9a68', orange: '#d98a1f', red: '#d94c4a' };

/**
 * Floating label above each lift bottom station: queue length + estimated wait, coloured by wait
 * (< QUEUE.GREEN green, < QUEUE.ORANGE orange, else red; shown as "N · ≈ X min"). Texts refresh <= 2x/s, positions every frame.
 * Hidden when the camera is far away (red ones stay), toggled from the toolbar ("Files").
 */
export class QueueLabels {
  constructor(game) {
    this.game = game;
    this.enabled = true;
    try { this.enabled = localStorage.getItem(QL_KEY) !== '0'; } catch (e) { /* ignore */ }
    this.root = null;
    this.items = new Map();   // liftId -> { el, cls, text, x, y, z }
    this._acc = 99;
    this._offs = [];
    this._v = new THREE.Vector3();
  }

  init() {
    const parent = this.game.uiRoot || document.getElementById('ui') || document.body;
    this.root = document.createElement('div');
    this.root.className = 'queue-labels';
    Object.assign(this.root.style, { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', overflow: 'hidden', pointerEvents: 'none', zIndex: '4' });
    this.root.style.display = this.enabled ? '' : 'none';
    parent.prepend(this.root);
    this._offs.push(this.game.events.on('lifts:changed', () => { this._acc = 99; }));
  }

  dispose() {
    for (const off of this._offs) off();
    this._offs.length = 0;
    this.root?.remove();
    this.root = null;
    this.items.clear();
  }

  setEnabled(on) {
    this.enabled = !!on;
    try { localStorage.setItem(QL_KEY, this.enabled ? '1' : '0'); } catch (e) { /* ignore */ }
    if (this.root) this.root.style.display = this.enabled ? '' : 'none';
    this._acc = 99;
    this.game.events.emit('queues:toggled', { on: this.enabled });
  }

  _sync() {
    const g = this.game, lifts = g.lifts;
    const seen = new Set();
    for (const l of g.state.lifts || []) {
      const rt = lifts?.getRuntime?.(l.id);
      if (!rt) continue;
      seen.add(l.id);
      let it = this.items.get(l.id);
      if (!it) {
        const node = document.createElement('div');
        Object.assign(node.style, {
          position: 'absolute', left: '0', top: '0', whiteSpace: 'nowrap', padding: '2px 9px', borderRadius: '999px',
          font: '800 13px/1.35 Nunito, system-ui, sans-serif', color: '#fff', boxShadow: '0 2px 8px rgba(40,50,90,.3)',
          border: '1.5px solid rgba(255,255,255,.85)', willChange: 'transform', display: 'none',
        });
        this.root.append(node);
        it = { el: node, cls: '', text: '', x: 0, y: 0, z: 0, red: false, off: true };
        this.items.set(l.id, it);
      }
      it.x = rt.ax; it.z = rt.az; it.y = rt.ay + (rt.ground ? 5 : rt.def.clearance + 6);
      const n = Math.round(rt.queue.length * (g.lifts.pw || 1)), wait = n / rt.throughput;   // people (skiers.js sample weight)
      const cls = wait < QL_GREEN ? 'green' : wait < QL_ORANGE ? 'orange' : 'red';
      it.red = cls === 'red';
      it.off = l.open === false;
      const text = `${n} · ${fmtWait(wait)}`;
      if (text !== it.text) { it.text = text; it.el.textContent = text; it.el.title = t('lift.queue.label', { name: l.name, n, wait: fmtWait(wait) }); }
      if (cls !== it.cls) { it.cls = cls; it.el.style.background = QL_COLORS[cls]; }
    }
    for (const [id, it] of this.items) if (!seen.has(id)) { it.el.remove(); this.items.delete(id); }
  }

  tick(dt) {
    if (!this.root || !this.enabled) return;
    this._acc += dt;
    if (this._acc >= 0.5) { this._acc = 0; this._sync(); }
    const g = this.game, cam = g.camera, W = g.renderer.domElement.clientWidth, H = g.renderer.domElement.clientHeight;
    const v = this._v;
    for (const it of this.items.values()) {
      const d = Math.hypot(cam.position.x - it.x, cam.position.y - it.y, cam.position.z - it.z);
      let show = !it.off && (d < QL_FAR || it.red);
      if (show) {
        v.set(it.x, it.y, it.z).project(cam);
        if (v.z > 1 || v.z < -1 || Math.abs(v.x) > 1.1 || Math.abs(v.y) > 1.1) show = false;
        else {
          const px = (v.x * 0.5 + 0.5) * W, py = (-v.y * 0.5 + 0.5) * H;
          it.el.style.transform = `translate(${Math.round(uiPx(px))}px, ${Math.round(uiPx(py))}px) translate(-50%, -100%)`;   // #ui px (GUI scale)
        }
      }
      const disp = show ? '' : 'none';
      if (it.el.style.display !== disp) it.el.style.display = disp;
    }
  }
}
