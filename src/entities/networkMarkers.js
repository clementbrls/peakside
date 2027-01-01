// Network markers: how the ski network is wired, shown on the real objects instead of symbols or sentences.
//   - Tools (piste / lift / building): setFocus() puts one simple marker on each end of the piece being drawn or
//     placed (green tick = linked, hollow white ring = not linked yet) and makes the ONE thing that end connects
//     to glow in the scene: the lift (its line + the station), the stretch of piste around the joint, or the
//     village building (a lift's bottom station lights EVERY piste that arrives there);
//     a dotted footpath in the target's colour when skiers walk there (grey dots = the closest
//     point, out of reach). The end under the cursor bounces with a soft sound when it snaps onto a new target.
//     The graph walk links are drawn as faint footprints while a tool is active.
//   - Select tool: the same markers and glows for the selected piste / lift.
//   - Always: a small marker on built ends that have no link at all (hollow ring; red cross for a piste end that
//     leads nowhere). A lift top without pistes yet is neutral: building the lift first is normal.
// Also exports the "link" helpers (who is attached to a given point, as a readable status) used by the tools, the
// info panel and the entity systems. The rule itself lives in sim/graph.js (`findLink`), so what is shown is
// exactly what the skiers do.
//
// Instantiated by PisteSystem.init() as `game.networkMarkers` (not in headless runs).
//   markers.setFocus([{st, x, z, y?, hot?}] | null)  ends of the tool preview (st = linkStatus() result)
//   markers.setBuildingFocus(st | null, x, z)        building being placed (st = buildingLinkStatus() result)
//   markers.setPreviewLinks(list)                    extra dotted links [{ax, az, bx, bz, level}] (or null)
//   markers.refresh()                                rebuild the dangling-end markers / footprints
import * as THREE from 'three';
import { HOME_WALK_RADIUS, WALK_LINK_RADIUS, BUILDINGS, QUEUE } from '../config/balance.js';
import { t } from '../core/i18n.js';
import { fmtWait } from '../ui/kit.js';
import { findLink, findBuildingLink, LINK_RULE } from '../sim/graph.js';
import { dispM } from '../world/altitude.js';
import { uiPx } from '../ui/uiScale.js';

// a lit lift: lamp gold, a hue no piste uses (green, blue, red, black, or the red of an invalid stretch), with a dark
// rim along the cable, so that it stays readable on top of a piste drawn right under it
const COL_LIFT = '#ffd02e';
const COL_LIFT_RIM = '#2a2f4a';
const COL_HOME = '#4fae7b';
export const LEVEL_COLORS = { ok: '#3f9a68', warn: '#e08a1e', bad: '#d94c4a' };
const PATH_SPACING = 3.2;     // m between footprint dots
const PATH_DOT = 0.55;        // footprint dot radius (m)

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

/** noun phrase for a (rejected) candidate: "the Col Drag Lift", "run X", "the village" */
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
  return { ...d, link, near: r.near, path, candidates: r.candidates, role };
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

/** short phrase for a toast, e.g. "served by the Fir Drag Lift" */
export function shortLink(link) {
  if (!link) return '';
  return t(`piste.net.short.${link.kind}`, linkParams(link));
}

// ------------------------------------------------------------------ state markers
// One simple marker per end, no pictogram:
//   linked = green disc with a white tick
//   open   = hollow white ring: not linked yet (neutral: a lift built before its pistes is normal)
//   dead   = red disc with a white cross: a BUILT piste whose end leads nowhere (no lift, piste or village)
// What the end connects to is shown by the real object glowing in the scene (lift line + station, the stretch of
// piste around the joint, the village building), with a dotted footpath when skiers walk there.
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

function disc(ctx, x, y, r, fill) {
  ctx.fillStyle = fill;
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
}

function makeMarkTexture(kind) {
  const [cv, ctx] = mkCanvas(128);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  if (kind === 'open') {
    disc(ctx, 64, 64, 46, 'rgba(60,70,100,0.35)');      // soft dark halo: readable on snow
    disc(ctx, 64, 64, 40, 'rgba(255,255,255,0.25)');
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 11;
    ctx.beginPath(); ctx.arc(64, 64, 34, 0, Math.PI * 2); ctx.stroke();
    return toTexture(cv);
  }
  disc(ctx, 64, 64, 54, '#ffffff');
  disc(ctx, 64, 64, 47, kind === 'dead' ? LEVEL_COLORS.bad : LEVEL_COLORS.ok);
  ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 12;
  ctx.beginPath();
  if (kind === 'dead') { ctx.moveTo(46, 46); ctx.lineTo(82, 82); ctx.moveTo(82, 46); ctx.lineTo(46, 82); }
  else { ctx.moveTo(42, 66); ctx.lineTo(57, 81); ctx.lineTo(87, 49); }
  ctx.stroke();
  return toTexture(cv);
}

// ------------------------------------------------------------------ focus model (pure: no rendering)
const PISTE_KINDS = new Set(['pisteStart', 'pisteEnd', 'piste']);

function colorOf(game, c) {
  if (c.kind === 'home') return COL_HOME;
  if (PISTE_KINDS.has(c.kind)) return game.pistes?.difficultyColor?.(c.difficulty) || '#6c8cff';
  return COL_LIFT;
}

function targetOf(game, c) {
  return { kind: c.kind, id: c.id, x: c.x, z: c.z, color: colorOf(game, c), walk: !!c.walk && c.dist > LINK_RULE.merge };
}

/** the other pistes that bring skiers to a lift's bottom station (valid links of findLink, one entry per piste) */
function otherArrivals(game, st) {
  if (st.role !== 'bottom') return [];
  const seen = new Set(PISTE_KINDS.has(st.link.kind) ? [st.link.id] : []);
  const out = [];
  for (const c of st.candidates || []) {   // a piste that only STARTS here brings nobody
    if ((c.kind !== 'pisteEnd' && c.kind !== 'piste') || seen.has(c.id)) continue;
    seen.add(c.id);
    out.push(targetOf(game, c));
  }
  return out;
}

/**
 * What to draw for one end of a piece from its linkStatus() result: the marker state and the ONE network object
 * it connects to (the graph's preferred link: findLink ranking), or the closest out-of-reach point. For a lift's
 * bottom station, `also` holds the other pistes that arrive there.
 * @param {boolean} [built] true for an existing piece: a piste end without any link is then a dead end (red)
 * @returns {{x,z,y,hot,key,mark:'ok'|'open'|'dead', target:object|null, also:object[], miss:object|null}}
 */
export function focusItem(game, st, x, z, y, hot = false, built = false) {
  const item = { x, z, y, hot, key: 'none', mark: 'open', target: null, also: [], miss: null };
  const link = st.link;
  if (link) {
    item.key = `${link.kind}:${link.id}`;
    item.mark = 'ok';
    item.target = targetOf(game, link);
    item.also = otherArrivals(game, st);
  } else {
    if (built && st.role === 'end') item.mark = 'dead';
    const n = st.near;
    if (n && n.dist < (n.kind === 'home' ? HOME_WALK_RADIUS : WALK_LINK_RADIUS) * 2) item.miss = { x: n.x, z: n.z };
  }
  return item;
}

// ------------------------------------------------------------------ glow geometry (draped, soft edges)
const GLOW_STRETCH = 55;        // m of piste lit on each side of a joint (from an end: this far down / up)
const GLOW_ALPHA = [0, 0.75, 1, 0.75, 0];
const GLOW_OFF = [-1, -0.45, 0, 0.45, 1];

/** draped ribbon along a polyline [x0,z0,x1,z1,...] (resampled every ~3 m), half-width hw, RGBA soft edges */
function pushRibbon(out, pts, hw, color, heightAt) {
  const res = [];
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const ax = pts[i], az = pts[i + 1], bx = pts[i + 2], bz = pts[i + 3];
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 3));
    for (let k = 0; k < n; k++) res.push(ax + (bx - ax) * (k / n), az + (bz - az) * (k / n));
  }
  res.push(pts[pts.length - 2], pts[pts.length - 1]);
  const m = res.length / 2;
  if (m < 2) return;
  const base = out.pos.length / 3;
  for (let i = 0; i < m; i++) {
    const i0 = Math.max(0, i - 1), i1 = Math.min(m - 1, i + 1);
    let tx = res[i1 * 2] - res[i0 * 2], tz = res[i1 * 2 + 1] - res[i0 * 2 + 1];
    const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
    // fade in / out along the ribbon too
    const along = Math.min(1, Math.min(i, m - 1 - i) / 4);
    for (let j = 0; j < 5; j++) {
      const x = res[i * 2] + tz * hw * GLOW_OFF[j], z = res[i * 2 + 1] - tx * hw * GLOW_OFF[j];
      out.pos.push(x, heightAt(x, z) + 1.0, z);
      out.col.push(color.r, color.g, color.b, GLOW_ALPHA[j] * (0.35 + 0.65 * along));
    }
  }
  for (let i = 0; i < m - 1; i++) {
    for (let j = 0; j < 4; j++) {
      const a = base + i * 5 + j, b = a + 5;
      out.idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
}

// cross-section of the lit cable: [offset / half-width, 0 = rim colour | 1 = core colour, alpha]
const CABLE_PROFILE = [[-1, 0, 0], [-0.72, 0, 0.85], [-0.5, 0, 0.95], [-0.42, 1, 1], [0.42, 1, 1], [0.5, 0, 0.95], [0.72, 0, 0.85], [1, 0, 0]];

/** horizontal ribbon through 3D points [x,y,z,...] (a lift cable), half-width hw: bright core between two dark rims */
function pushCable(out, pts, hw, core, rim) {
  const m = pts.length / 3, w = CABLE_PROFILE.length;
  if (m < 2) return;
  const base = out.pos.length / 3;
  for (let i = 0; i < m; i++) {
    const i0 = Math.max(0, i - 1), i1 = Math.min(m - 1, i + 1);
    let tx = pts[i1 * 3] - pts[i0 * 3], tz = pts[i1 * 3 + 2] - pts[i0 * 3 + 2];
    const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
    for (const [off, isCore, alpha] of CABLE_PROFILE) {
      const c = isCore ? core : rim;
      out.pos.push(pts[i * 3] + tz * hw * off, pts[i * 3 + 1], pts[i * 3 + 2] - tx * hw * off);
      out.col.push(c.r, c.g, c.b, alpha);
    }
  }
  for (let i = 0; i < m - 1; i++) {
    for (let j = 0; j < w - 1; j++) {
      const a = base + i * w + j, b = a + w;
      out.idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
}

/** draped soft disc (glow pool) of radius r around (x, z) */
function pushDisc(out, x, z, r, color, heightAt) {
  const seg = 40, rings = [0, 0.62, 1], alpha = [0.55, 0.9, 0];
  const base = out.pos.length / 3;
  out.pos.push(x, heightAt(x, z) + 1.0, z); out.col.push(color.r, color.g, color.b, alpha[0]);
  for (let k = 1; k < rings.length; k++) {
    for (let i = 0; i < seg; i++) {
      const a = (i / seg) * Math.PI * 2, px = x + Math.cos(a) * r * rings[k], pz = z + Math.sin(a) * r * rings[k];
      out.pos.push(px, heightAt(px, pz) + 1.0, pz); out.col.push(color.r, color.g, color.b, alpha[k]);
    }
  }
  for (let i = 0; i < seg; i++) out.idx.push(base, base + 1 + i, base + 1 + ((i + 1) % seg));
  for (let i = 0; i < seg; i++) {
    const a = base + 1 + i, b = base + 1 + ((i + 1) % seg), c = a + seg, d = b + seg;
    out.idx.push(a, c, b, b, c, d);
  }
}

// ------------------------------------------------------------------ system
const SZ_MARK = 0.62, SZ_DANGLE = 0.5;
const POP_TIME = 0.32;          // s, "click" bounce when an end snaps onto a new target
const LINE_CAP = 480;           // footpath preview dots
const COL_MISS = '#9aa3b8';     // dots towards a point that is out of reach (neutral grey)

export class NetworkMarkers {
  constructor(game) {
    this.game = game;
    this.group = new THREE.Group();
    this.group.name = 'network-markers';
    this.mode = 'off';              // 'off' | 'piste' | 'lift' | 'build'
    this.warnings = new Map();      // 'ps:id' | 'pe:id' | 'lb:id' | 'lt:id' | 'b:id' -> {sprite, x, z, phase, mark, sel}
    this._time = 0;
    this._warnDirty = true;
    this._pathsDirty = true;
    this._offs = [];
    this._tex = null;
    this._built = false;
    this.paths = null;              // footprint dots of the graph walk links (tool modes only)
    this._pathCap = 0;
    this.lines = null;              // footpaths of the focused ends (tool previews, selection)
    this.glow = null;               // the lit targets (draped soft ribbons / pools)
    this._glowSig = '';
    this._glowIds = '';
    this._glowT = 0;                // time since the lit set last changed (flash)
    this._toolFocus = null;         // [focus items] from the active tool
    this._selFocus = null;          // [focus items] of the selected piste / lift
    this._sel = null;               // {kind, id}
    this._selKey = '';
    this._extraLines = null;        // setPreviewLinks() (legacy)
    this._pool = [];                // marker sprites of the focus
    this._used = 0;
    this._pops = [];                // per tool end: {key, t}
    this._snapT = -1;               // time of the last snap sound (throttle)
    this._linesSig = '';
    this._touch = typeof matchMedia === 'function' && !!matchMedia('(pointer: coarse)').matches;
    this._m4 = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._v = new THREE.Vector3();
    this._s = new THREE.Vector3();
    this._c = new THREE.Color();
  }

  init() {
    if (this._built) return;
    this._built = true;
    this._tex = { ok: makeMarkTexture('ok'), open: makeMarkTexture('open'), dead: makeMarkTexture('dead') };
    this.queues = new QueueLabels(this.game);
    this.queues.init();
    this.game.scene.add(this.group);
    this._dotGeo = new THREE.CircleGeometry(1, 8);
    this._dotGeo.rotateX(-Math.PI / 2);
    this._pathMat = new THREE.MeshBasicMaterial({
      color: '#6f7fa6', transparent: true, opacity: 0.6, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
    });
    this.lines = new THREE.InstancedMesh(this._dotGeo, new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.95, depthTest: false, depthWrite: false }), LINE_CAP);
    this.lines.count = 0; this.lines.frustumCulled = false; this.lines.renderOrder = 999;
    this.lines.setColorAt(0, this._c.set('#ffffff'));
    this.group.add(this.lines);
    this._glowMat = new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6, blending: THREE.NormalBlending,
    });
    const ev = this.game.events;
    const net = () => { this._warnDirty = true; this._pathsDirty = true; this._selKey = ''; };
    this._offs.push(
      ev.on('tool:changed', (e) => this._setMode(e && e.id)),
      ev.on('pistes:changed', () => { this._warnDirty = true; this._selKey = ''; }),
      ev.on('lifts:changed', () => { this._warnDirty = true; this._selKey = ''; }),
      ev.on('buildings:changed', () => { this._warnDirty = true; this._selKey = ''; }),
      ev.on('terrain:changed', net),
      ev.on('network:rebuilt', net),
      ev.on('game:loaded', net),
      ev.on('select', (s) => { this._sel = s && (s.kind === 'piste' || s.kind === 'lift') ? { kind: s.kind, id: s.id } : null; this._selKey = ''; }),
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
    for (const s of this._pool) this._killSprite(s);
    this._pool.length = 0;
    for (const w of this.warnings.values()) this._killSprite(w.sprite);
    this.warnings.clear();
    if (this.paths) { this.paths.removeFromParent(); this.paths.dispose(); this.paths = null; }
    if (this.lines) { this.lines.removeFromParent(); this.lines.material.dispose(); this.lines.dispose(); this.lines = null; }
    if (this.glow) { this.glow.removeFromParent(); this.glow.geometry.dispose(); this.glow = null; }
    this._dotGeo?.dispose(); this._pathMat?.dispose(); this._glowMat?.dispose();
    this.group.removeFromParent();
    for (const tx of Object.values(this._tex || {})) tx.dispose();
    this._tex = null;
    this._built = false;
  }

  /** force a rebuild at the next tick (also called after loading a game) */
  refresh() { this._warnDirty = true; this._pathsDirty = true; this._selKey = ''; }

  _setMode(id) {
    this.mode = id === 'piste' || id === 'lift' ? id : id === 'building' || id === 'lodging' ? 'build' : 'off';
    this._toolFocus = null;
    this._extraLines = null;
    this._pops.length = 0;
    this._linesSig = '';
    this._selKey = '';
    this.queues?.setHidden(this.mode !== 'off');   // tools: only what the piece connects to
  }

  // ------------------------------------------------------------------ legacy hover API (the focus replaces it)
  markerKey(kind, ref) {
    if (kind === 'home') return `home:${ref}`;
    if (kind === 'liftBottom') return `lb:${ref}`;
    if (kind === 'liftTop') return `lt:${ref}`;
    if (kind === 'pisteStart') return `ps:${ref}`;
    if (kind === 'pisteEnd') return `pe:${ref}`;
    return null;
  }

  setHover() {}
  hovered() { return null; }

  // ------------------------------------------------------------------ focus API (tools)
  /**
   * What the piece being drawn / placed connects to, end by end. Call it whenever the preview moves (cheap: the
   * expensive part, linkStatus(), is done by the tool and cached there).
   * @param {Array<{st:object, x:number, z:number, y?:number, hot?:boolean}>|null} ends st = linkStatus() result;
   *   hot = the end under the cursor (it "clicks" with a sound when it snaps onto a new target)
   */
  setFocus(ends) {
    if (!ends || !ends.length) { this._toolFocus = null; this._pops.length = 0; return; }
    const g = this.game;
    this._toolFocus = ends.map((e, i) => this._withPop(focusItem(g, e.st, e.x, e.z, e.y, !!e.hot), i));
    this._pops.length = ends.length;
  }

  _withPop(it, i) {
    const p = this._pops[i] || (this._pops[i] = { key: it.key, t: POP_TIME });
    if (p.key !== it.key) {
      p.key = it.key;
      if (it.key !== 'none') {
        p.t = 0;
        if (it.hot && this._time - this._snapT > 0.15) { this._snapT = this._time; this.game.events?.emit?.('sfx', { name: 'snap' }); }
      }
    }
    it.pop = p;
    return it;
  }

  /**
   * A building being placed at (bx, bz): tick on the building + glow of what brings skiers to it (village, lift,
   * piste) + footpath; a hollow ring when nothing does. @param {object|null} st buildingLinkStatus() result
   */
  setBuildingFocus(st, bx, bz) {
    if (!st) { this._toolFocus = null; return; }
    const link = st.link, g = this.game;
    const it = { x: bx ?? 0, z: bz ?? 0, hot: true, key: 'none', mark: 'open', target: null, miss: null };
    if (link) {
      if (link.kind !== 'home' && Number.isFinite(link.fx)) { it.x = link.fx; it.z = link.fz; }
      it.key = `${link.kind}:${link.id}`;
      it.mark = 'ok';
      it.target = { kind: link.kind, id: link.id, x: link.x, z: link.z, color: colorOf(g, link), walk: link.kind !== 'home' && link.dist > 2 };
    } else if (st.path && st.near) {
      it.miss = { x: st.near.x, z: st.near.z };
      it.x = st.path.ax; it.z = st.path.az;
    }
    this._toolFocus = [this._withPop(it, 0)];
  }

  /** legacy: dotted would-be walk links [{ax, az, bx, bz, level}] (or null) */
  setPreviewLinks(list) { this._extraLines = list && list.length ? list : null; this._linesSig = ''; }

  // ------------------------------------------------------------------ selection focus (select tool)
  _refreshSelection() {
    const g = this.game, s = this._sel;
    const key = s ? `${s.kind}:${s.id}:${g.graph?.version ?? 0}:${g.state.pistes.length}:${g.state.lifts.length}` : '';
    if (key === this._selKey) return;
    this._selKey = key;
    this._selFocus = null;
    if (!s) return;
    if (s.kind === 'piste') {
      const rt = g.pistes?.getRuntime?.(s.id);
      if (!rt || !(rt.n >= 2)) return;
      const P = rt.polyline, k = (rt.n - 1) * 3;
      this._selFocus = [
        focusItem(g, linkStatus(g, 'start', P[0], P[2], { ignorePiste: s.id, y: P[1] }), P[0], P[2], P[1], false, true),
        focusItem(g, linkStatus(g, 'end', P[k], P[k + 2], { ignorePiste: s.id, y: P[k + 1] }), P[k], P[k + 2], P[k + 1], false, true),
      ];
    } else {
      const rt = g.lifts?.getRuntime?.(s.id);
      if (!rt) return;
      this._selFocus = [
        focusItem(g, linkStatus(g, 'bottom', rt.ax, rt.az, { ignoreLift: s.id, y: rt.ay }), rt.ax, rt.az, rt.ay, false, true),
        focusItem(g, linkStatus(g, 'top', rt.bx, rt.bz, { ignoreLift: s.id, y: rt.by }), rt.bx, rt.bz, rt.by, false, true),
      ];
    }
    for (const it of this._selFocus) it.pop = { key: it.key, t: POP_TIME };
  }

  _focus() {
    if (this.mode !== 'off') return this._toolFocus;
    const tool = this.game.tools?.active;
    if (tool && tool !== 'select') return null;
    this._refreshSelection();
    return this._selFocus;
  }

  // ------------------------------------------------------------------ footpaths (graph walk links, tool modes)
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

  // ------------------------------------------------------------------ the lit targets
  /** piste polyline stretch [x,z,...] lit around (x, z): the joint for a line, from the end for a start / end */
  _pisteStretch(id, kind, x, z) {
    const rt = this.game.pistes?.getRuntime?.(id);
    if (!rt || !(rt.n >= 2)) return null;
    const P = rt.polyline, n = rt.n;
    let best = 0, bd = Infinity;
    if (kind === 'pisteStart') best = 0;
    else if (kind === 'pisteEnd') best = n - 1;
    else for (let i = 0; i < n; i++) { const d = Math.hypot(P[i * 3] - x, P[i * 3 + 2] - z); if (d < bd) { bd = d; best = i; } }
    // walk both ways along the polyline up to GLOW_STRETCH metres
    const walk = (dir) => {
      let acc = 0, i = best;
      while (i + dir >= 0 && i + dir < n && acc < GLOW_STRETCH) {
        acc += Math.hypot(P[(i + dir) * 3] - P[i * 3], P[(i + dir) * 3 + 2] - P[i * 3 + 2]);
        i += dir;
      }
      return i;
    };
    const span = kind === 'pisteStart' ? [0, walk(1)] : kind === 'pisteEnd' ? [walk(-1), n - 1] : [walk(-1), walk(1)];
    const pts = [];
    for (let i = span[0]; i <= span[1]; i++) pts.push(P[i * 3], P[i * 3 + 2]);
    return { pts, hw: (rt.halfWidth || 10) + 5 };
  }

  _rebuildGlow(focus) {
    const targets = [];
    for (const it of focus || []) if (it.target) targets.push(it.target, ...(it.also || []));
    const ids = targets.map((tg) => `${tg.kind}:${tg.id}`).join('|');
    const sig = ids + targets.map((tg) => (tg.kind === 'piste' ? `${tg.x | 0},${tg.z | 0}` : '')).join('|');
    if (sig === this._glowSig) return;
    if (ids !== this._glowIds) { this._glowIds = ids; this._glowT = 0; }   // flash only for a new target
    this._glowSig = sig;
    if (this.glow) { this.glow.removeFromParent(); this.glow.geometry.dispose(); this.glow = null; }
    if (!targets.length) return;
    const g = this.game, T = g.terrain, h = (x, z) => g.pistes.surfaceAt(x, z);
    const out = { pos: [], col: [], idx: [] };
    const seen = new Set();
    for (const tg of targets) {
      const k = `${tg.kind}:${tg.id}`;
      if (seen.has(k) && tg.kind !== 'piste') continue;
      seen.add(k);
      const col = this._c.set(tg.color).clone();
      if (tg.kind === 'liftBottom' || tg.kind === 'liftTop') {
        const rt = g.lifts?.getRuntime?.(tg.id);
        if (!rt) continue;
        // the cable, lit along its whole length, + a pool of light under the station
        const cab = [];
        if (rt.cy && rt.n > 0) for (let i = 0; i <= rt.n; i++) cab.push(rt.ax + rt.dx * i * rt.step, rt.cy[i] + 0.3, rt.az + rt.dz * i * rt.step);
        else cab.push(rt.ax, h(rt.ax, rt.az) + 4, rt.az, rt.bx, h(rt.bx, rt.bz) + 4, rt.bz);
        pushCable(out, cab, 3.4, col, new THREE.Color(COL_LIFT_RIM));
        const top = tg.kind === 'liftTop';
        pushDisc(out, top ? rt.bx : rt.ax, top ? rt.bz : rt.az, 15, col, h);
      } else if (PISTE_KINDS.has(tg.kind)) {
        const s = this._pisteStretch(tg.id, tg.kind, tg.x, tg.z);
        if (s) pushRibbon(out, s.pts, s.hw, col, h);
      } else if (tg.kind === 'home') {
        const b = g.state.buildings.find((q) => q.id === tg.id);
        const def = BUILDINGS[b?.type] || BUILDINGS.home || { w: 18, d: 18 };
        if (b) pushDisc(out, b.x, b.z, Math.hypot(def.w, def.d) / 2 + 12, col, h);
      }
    }
    if (!out.idx.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(out.pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(out.col, 4));
    geo.setIndex(out.idx);
    this.glow = new THREE.Mesh(geo, this._glowMat);
    this.glow.frustumCulled = false; this.glow.renderOrder = 998.5;   // over the piste preview ribbon (998), under its chevrons
    this.group.add(this.glow);
  }

  // ------------------------------------------------------------------ focus footpaths (dotted, on top)
  _drawLines(focus) {
    const m = this.lines;
    if (!m) return;
    const T = this.game.terrain, cam = this.game.camera.position;
    const segs = [];
    for (const it of focus || []) {
      if (it.target && it.target.walk) segs.push([it.x, it.z, it.target.x, it.target.z, it.target.color, 1]);
      if (it.miss) segs.push([it.x, it.z, it.miss.x, it.miss.z, COL_MISS, 0.8]);
    }
    for (const l of this._extraLines || []) if (l) segs.push([l.ax, l.az, l.bx, l.bz, LEVEL_COLORS[l.level] || LEVEL_COLORS.ok, 1]);
    // dot size follows the camera distance: rebuild only when the segments or the zoom change noticeably
    let sig = '';
    for (const s of segs) sig += `${s[0] | 0},${s[1] | 0},${s[2] | 0},${s[3] | 0},${s[4]};`;
    const zoom = segs.length ? Math.round(Math.log(Math.hypot(cam.x - segs[0][0], cam.y - T.heightAt(segs[0][0], segs[0][1]), cam.z - segs[0][1]) + 1) * 8) : 0;
    sig += zoom;
    if (sig === this._linesSig) return;
    this._linesSig = sig;
    let c = 0;
    for (const [ax, az, bx, bz, col, k] of segs) {
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 2) continue;
      const mx = (ax + bx) / 2, mz = (az + bz) / 2;
      const d = Math.hypot(cam.x - mx, cam.y - T.heightAt(mx, mz), cam.z - mz);
      const r = clamp(d * 0.005, 0.8, 4.5) * k * (this._touch ? 1.2 : 1);
      const n = Math.min(60, Math.max(2, Math.floor(len / (r * 3.4))));
      this._c.set(col);
      for (let i = 1; i < n && c < LINE_CAP; i++) {   // ends left free: the marker sits there
        const f = i / n, x = ax + (bx - ax) * f, z = az + (bz - az) * f;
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

  /** next sprite of the focus pool, set up for this frame */
  _sprite(tex, x, y, z, size, opacity, order) {
    let s = this._pool[this._used];
    if (!s) { s = this._mkSprite(tex, '#ffffff', order); this._pool.push(s); }
    this._used++;
    s.visible = true;
    if (s.material.map !== tex) { s.material.map = tex; s.material.needsUpdate = true; }
    s.material.opacity = opacity;
    s.renderOrder = order;
    s.scale.set(size, size, 1);
    s.position.set(x, y + 1.2 + size * 0.5, z);
    return s;
  }

  /** world size of a billboard at (x,y,z) for a constant-ish screen size */
  _size(x, y, z, k) {
    const cam = this.game.camera.position;
    const d = Math.hypot(cam.x - x, cam.y - y, cam.z - z);
    return clamp(d * 0.048, 4.5, 72) * k * (this._touch ? 1.3 : 1);
  }

  _drawFocus(focus, dt) {
    this._used = 0;
    const T = this.game.terrain;
    for (const it of focus || []) {
      if (it.pop && it.pop.t < POP_TIME) it.pop.t += dt;
      const pop = it.pop && it.pop.t < POP_TIME ? 1 + 0.45 * Math.sin(Math.PI * (it.pop.t / POP_TIME)) : 1;
      const y = Number.isFinite(it.y) ? it.y : T.heightAt(it.x, it.z);
      this._sprite(this._tex[it.mark], it.x, y, it.z, this._size(it.x, y, it.z, SZ_MARK * pop), 1, 1002);
    }
    for (let i = this._used; i < this._pool.length; i++) this._pool[i].visible = false;
    // glow: flash when the lit set changes, then a slow breathing
    if (this.glow) {
      this._glowT += dt;
      const flash = Math.max(0, 1 - this._glowT / 0.6);
      this._glowMat.opacity = Math.min(1, 0.74 + 0.12 * Math.sin(this._time * 3) + 0.3 * flash);
    }
  }

  // ------------------------------------------------------------------ dangling ends (always on)
  /** only ends with no link at all: open ring (start / station / building not linked yet), red cross (built piste end) */
  _refreshWarnings() {
    this._warnDirty = false;
    const g = this.game, gr = g.graph;
    const want = new Map();
    if (gr && typeof gr.isConnected === 'function') {
      const pStat = (id) => (gr.pisteStatus ? gr.pisteStatus(id) : { reachable: true, returns: true });
      const lStat = (id) => (gr.liftStatus ? gr.liftStatus(id) : { reachable: true, returns: true });
      for (const p of g.state.pistes) {
        const rt = g.pistes.getRuntime(p.id);
        if (!rt || !(rt.n >= 2)) continue;
        const s = pStat(p.id), P = rt.polyline, k = (rt.n - 1) * 3;
        if (!s.reachable && !pisteStartLink(g, P[0], P[2], p.id)) want.set(`ps:${p.id}`, { mark: 'open', x: P[0], z: P[2], sel: `piste:${p.id}` });
        if (!s.returns && !pisteEndLink(g, P[k], P[k + 2], p.id)) want.set(`pe:${p.id}`, { mark: 'dead', x: P[k], z: P[k + 2], sel: `piste:${p.id}` });
      }
      for (const l of g.state.lifts) {
        const rt = g.lifts.getRuntime(l.id);
        if (!rt) continue;
        const s = lStat(l.id);
        if (!s.reachable && !liftBottomLink(g, rt.ax, rt.az, l.id)) want.set(`lb:${l.id}`, { mark: 'open', x: rt.ax, z: rt.az, sel: `lift:${l.id}` });
        if (!s.returns && !liftTopLink(g, rt.bx, rt.bz, l.id)) want.set(`lt:${l.id}`, { mark: 'open', x: rt.bx, z: rt.bz, sel: `lift:${l.id}` });
      }
      for (const b of g.state.buildings) {
        if (b.type === 'home' || !BUILDINGS[b.type]) continue;
        if (gr.isConnected('building', b.id) === false) want.set(`b:${b.id}`, { mark: 'open', x: b.x, z: b.z, yOff: 4 + (BUILDINGS[b.type].d || 8) * 0.4 });
      }
    }
    for (const [k, w] of [...this.warnings]) {
      const p = want.get(k);
      if (!p || p.mark !== w.mark) { this._killSprite(w.sprite); this.warnings.delete(k); }
    }
    for (const [k, pos] of want) {
      let w = this.warnings.get(k);
      if (!w) {
        const sprite = this._mkSprite(this._tex[pos.mark], '#ffffff', 1000);
        sprite.material.opacity = 0.95;
        w = { sprite, phase: this.warnings.size * 1.3, mark: pos.mark };
        this.warnings.set(k, w);
      }
      w.x = pos.x; w.z = pos.z; w.yOff = pos.yOff || 0; w.sel = pos.sel || null;
    }
  }

  // ------------------------------------------------------------------ per frame
  tick(dt) {
    if (!this._built) return;
    this._time += dt;
    this.queues?.tick(dt);
    if (this._warnDirty && this.game.graph) this._refreshWarnings();
    if (this._pathsDirty && this.game.graph) this._rebuildPaths();
    if (this.paths) this.paths.visible = this.mode !== 'off';
    const focus = this._focus();
    this._rebuildGlow(focus);
    this._drawFocus(focus, dt);
    this._drawLines(focus);
    // dangling ends: a small marker right on the end (hidden while that piece is focused: its marker says it)
    const T = this.game.terrain, tm = this._time;
    const selKey = this.mode === 'off' && this._sel ? `${this._sel.kind}:${this._sel.id}` : null;
    for (const w of this.warnings.values()) {
      const y = T.heightAt(w.x, w.z) + (w.yOff || 0);
      const s = this._size(w.x, y, w.z, SZ_DANGLE);
      w.sprite.visible = !(selKey && w.sel === selKey);
      w.sprite.scale.set(s, s, 1);
      w.sprite.position.set(w.x, y + 1 + s * 0.5 + 0.2 * Math.sin(tm * 2.4 + w.phase), w.z);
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

  /** hide temporarily (tool modes) without touching the player's setting */
  setHidden(h) {
    this.hidden = !!h;
    if (this.root) this.root.style.display = this.enabled && !this.hidden ? '' : 'none';
  }

  setEnabled(on) {
    this.enabled = !!on;
    try { localStorage.setItem(QL_KEY, this.enabled ? '1' : '0'); } catch (e) { /* ignore */ }
    if (this.root) this.root.style.display = this.enabled && !this.hidden ? '' : 'none';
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
    if (!this.root || !this.enabled || this.hidden) return;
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
