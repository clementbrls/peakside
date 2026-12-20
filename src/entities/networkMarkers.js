// Network markers: how the ski network is wired, shown with pictograms instead of sentences or range circles.
//   - Tools (piste / lift / building): setFocus() draws, for each end of the piece being drawn or placed, a badge
//     with the pictogram of what that end connects to (lift bottom / top, piste start / end / line, village) ringed
//     in the level colour (green = connected, orange = connected to something not served yet), a hollow dashed
//     ring when nothing feeds it, a red bar when it leads nowhere; the targets it is linked to light up with their
//     own pastille (lift blue, village green, piste colour) and a dotted footpath when the link is a walk; the end
//     under the cursor "clicks" (bounce + sound) when it snaps onto a new target. The graph walk links are drawn
//     as faint footprints while a tool is active.
//   - Select tool: the same badges and footpaths for the selected piste / lift.
//   - Always: a small pastille on every dangling end (open ring = nothing brings skiers, red bar = dead end).
// Also exports the "link" helpers (who is attached to a given point, as a readable status) used by the tools, the
// info panel and the entity systems for tooltips and post-build toasts. The rule itself lives in sim/graph.js
// (`findLink`), so what is shown is exactly what the skiers do.
//
// Instantiated by PisteSystem.init() as `game.networkMarkers` (not in headless runs).
//   markers.setFocus([{st, x, z, y?, hot?}] | null)  ends of the tool preview (st = linkStatus() result)
//   markers.setBuildingFocus(st | null)              building being placed (st = buildingLinkStatus() result)
//   markers.setPreviewLinks(list)                    extra dotted links [{ax, az, bx, bz, level}] (or null)
//   markers.refresh()                                rebuild the dangling-end pastilles / footprints
import * as THREE from 'three';
import { HOME_WALK_RADIUS, WALK_LINK_RADIUS, BUILDINGS, QUEUE } from '../config/balance.js';
import { t } from '../core/i18n.js';
import { fmtWait } from '../ui/kit.js';
import { findLink, findBuildingLink, LINK_RULE } from '../sim/graph.js';
import { dispM } from '../world/altitude.js';
import { uiPx } from '../ui/uiScale.js';

const COL_LIFT = '#4a86e8';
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

// ------------------------------------------------------------------ textures
// Visual vocabulary (no text, no range rings):
//   pastille  = disc in the colour of what it stands for (lift blue, village green, piste colour) + white pictogram
//   end badge = the pastille of what the end connects to + an outer ring in the level colour + a small chip
//               (tick = connected, "!" = connected to something that is not served / does not lead home yet)
//   open end  = hollow dashed orange ring: nothing brings skiers here
//   dead end  = red disc with a white bar: skiers arriving here would be stuck
//   footpath  = dotted line on the ground in the target's colour: the connection relies on a short walk
//               (red dots = the closest point, too far or too steep to walk to)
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

/** white pictogram of a network point kind, drawn in a 128 px box centred on (64, 64) (fits a radius of ~32) */
function drawGlyph(ctx, kind) {
  ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#ffffff'; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const tri = (a, b, c) => { ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.lineTo(c[0], c[1]); ctx.closePath(); ctx.fill(); };
  switch (kind) {
    case 'liftBottom':   // boarding: arrow going up from the ground line
      tri([64, 30], [41, 56], [87, 56]); ctx.fillRect(56, 54, 16, 26); ctx.fillRect(38, 84, 52, 10);
      break;
    case 'liftTop':      // arrival: arrow reaching the top line
      ctx.fillRect(38, 32, 52, 10); tri([64, 48], [41, 74], [87, 74]); ctx.fillRect(56, 72, 16, 22);
      break;
    case 'pisteStart':   // start gate: bar + triangle pointing downhill
      ctx.fillRect(38, 32, 52, 10); tri([42, 50], [86, 50], [64, 92]);
      break;
    case 'pisteEnd':     // finish flag
      ctx.fillRect(46, 32, 9, 62); tri([55, 32], [90, 46], [55, 60]);
      break;
    case 'piste':        // junction: two runs merging into one
      ctx.lineWidth = 12;
      ctx.beginPath(); ctx.moveTo(40, 34); ctx.lineTo(64, 62); ctx.lineTo(88, 34); ctx.moveTo(64, 62); ctx.lineTo(64, 94); ctx.stroke();
      break;
    case 'home':         // village
      ctx.beginPath(); ctx.moveTo(64, 30); ctx.lineTo(94, 58); ctx.lineTo(84, 58); ctx.lineTo(84, 92); ctx.lineTo(44, 92);
      ctx.lineTo(44, 58); ctx.lineTo(34, 58); ctx.closePath(); ctx.fill();
      break;
    default: break;
  }
}

const BADGE = 160;   // badge canvas size (px)

/** end badge: what the end connects to (pastille) + level ring + chip */
function makeBadgeTexture(kind, color, level) {
  const [cv, ctx] = mkCanvas(BADGE);
  const c = BADGE / 2, lc = LEVEL_COLORS[level] || LEVEL_COLORS.ok;
  disc(ctx, c, c, 76, '#ffffff');
  disc(ctx, c, c, 71, lc);
  disc(ctx, c, c, 57, color);
  ctx.save(); ctx.translate(c, c); ctx.scale(1.25, 1.25); ctx.translate(-64, -64); drawGlyph(ctx, kind); ctx.restore();
  // chip (bottom-right): tick or "!"
  const x = 128, y = 126;
  disc(ctx, x, y, 28, '#ffffff');
  disc(ctx, x, y, 23, lc);
  ctx.strokeStyle = '#ffffff'; ctx.fillStyle = '#ffffff'; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  if (level === 'ok') {
    ctx.lineWidth = 7;
    ctx.beginPath(); ctx.moveTo(x - 11, y + 1); ctx.lineTo(x - 3, y + 9); ctx.lineTo(x + 11, y - 8); ctx.stroke();
  } else {
    ctx.fillRect(x - 4, y - 14, 8, 17);
    disc(ctx, x, y + 10, 4.5, '#ffffff');
  }
  return toTexture(cv);
}

/** open end: hollow dashed ring (nothing feeds this point) */
function makeOpenTexture() {
  const [cv, ctx] = mkCanvas(BADGE);
  const c = BADGE / 2;
  disc(ctx, c, c, 62, 'rgba(255,255,255,0.6)');
  ctx.lineWidth = 11; ctx.strokeStyle = LEVEL_COLORS.warn; ctx.setLineDash([19, 13]);
  ctx.beginPath(); ctx.arc(c, c, 55, 0, Math.PI * 2); ctx.stroke();
  ctx.setLineDash([]);
  disc(ctx, c, c, 13, LEVEL_COLORS.warn);
  return toTexture(cv);
}

/** dead end: red disc + white bar (no way on from here) */
function makeDeadTexture() {
  const [cv, ctx] = mkCanvas(BADGE);
  const c = BADGE / 2;
  disc(ctx, c, c, 66, '#ffffff');
  disc(ctx, c, c, 60, LEVEL_COLORS.bad);
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.roundRect ? ctx.roundRect(c - 32, c - 9, 64, 18, 9) : ctx.rect(c - 32, c - 9, 64, 18); ctx.fill();
  return toTexture(cv);
}

/** pastille of a target point: coloured disc + white pictogram */
function makePastilleTexture(kind, color) {
  const [cv, ctx] = mkCanvas(128);
  disc(ctx, 64, 64, 54, '#ffffff');
  disc(ctx, 64, 64, 47, color);
  drawGlyph(ctx, kind);
  return toTexture(cv);
}

// ------------------------------------------------------------------ focus model (pure: no rendering)
/** kinds worth showing as "this end connects to ..." for each end role (same order of preference as findLink) */
const USEFUL = {
  start: ['liftTop', 'pisteEnd', 'piste', 'home'],
  end: ['liftBottom', 'piste', 'pisteStart', 'home'],
  bottom: ['pisteEnd', 'piste', 'home'],
  top: ['pisteStart', 'piste', 'home'],
};
const MAX_TARGETS = 4;          // per end
const PISTE_KINDS = new Set(['pisteStart', 'pisteEnd', 'piste']);

/**
 * Builds what to draw for one end of a piece from its linkStatus() result: the badge, the targets it is connected
 * to (all the network points the graph links it with, useful kinds only, primary first) and, when there is none,
 * the closest point that is out of reach.
 * @returns {{x,z,y,hot,key,level,badge:{kind,color,level}|{kind:'open'|'dead'}, targets:Array, miss:object|null}}
 */
export function focusItem(game, st, x, z, y, hot = false) {
  const colorOf = (c) => (c.kind === 'home' ? COL_HOME : PISTE_KINDS.has(c.kind)
    ? (game.pistes?.difficultyColor?.(c.difficulty) || '#6c8cff') : COL_LIFT);
  const item = { x, z, y, hot, key: 'none', level: st.level, badge: null, targets: [], miss: null };
  const link = st.link;
  if (link) {
    item.key = `${link.kind}:${link.id}`;
    item.badge = { kind: link.kind, color: colorOf(link), level: st.level };
    const useful = USEFUL[st.role] || [];
    const seen = new Set();
    for (const c of [link, ...(st.candidates || [])]) {
      if (c !== link && !useful.includes(c.kind)) continue;
      const k = PISTE_KINDS.has(c.kind) ? `p${c.id}` : `${c.kind}${c.id}`;
      if (seen.has(k)) continue;
      seen.add(k);
      item.targets.push({
        kind: c.kind, id: c.id, x: c.x, z: c.z, color: colorOf(c), primary: c === link,
        walk: !!c.walk && c.dist > LINK_RULE.merge,
      });
      if (item.targets.length >= MAX_TARGETS) break;
    }
  } else {
    item.badge = { kind: OUT_ROLES.has(st.role) ? 'dead' : 'open' };
    const n = st.near;
    if (n && n.dist < (n.kind === 'home' ? HOME_WALK_RADIUS : WALK_LINK_RADIUS) * 2) {
      item.miss = { kind: n.kind, x: n.x, z: n.z, color: colorOf(n) };
    }
  }
  return item;
}

// ------------------------------------------------------------------ system
const SZ_BADGE = 1.05, SZ_TARGET = 0.8, SZ_SECOND = 0.62, SZ_MISS = 0.62, SZ_DANGLE = 0.62;
const SAT_ANGLES = [2.36, 1.75, 2.97, 1.15, 3.58];   // rim chips: upper-left first (the tick chip is bottom-right)
const POP_TIME = 0.32;          // s, "click" bounce when an end snaps onto a new target
const LINE_CAP = 480;           // footpath preview dots
const HINT_R = 70;              // m: network points this close to a free cursor show a faint pastille (magnet hint)
const HINT_MAX = 3;

export class NetworkMarkers {
  constructor(game) {
    this.game = game;
    this.group = new THREE.Group();
    this.group.name = 'network-markers';
    this.mode = 'off';              // 'off' | 'piste' | 'lift' | 'build'
    this.warnings = new Map();      // 'piste:id' | 'pisteEnd:id' | 'lift:id' | 'liftTop:id' | 'building:id' -> {sprite,x,z,phase,kind}
    this._time = 0;
    this._warnDirty = true;
    this._pathsDirty = true;
    this._offs = [];
    this._tex = null;
    this._texCache = new Map();     // badge / pastille textures by kind + colour + level
    this._built = false;
    this.paths = null;              // footprint dots of the graph walk links (tool modes only)
    this._pathCap = 0;
    this.lines = null;              // footpaths of the focused ends (tool previews, selection)
    this._toolFocus = null;         // [focus items] from the active tool
    this._selFocus = null;          // [focus items] of the selected piste / lift
    this._sel = null;               // {kind, id}
    this._selKey = '';
    this._extraLines = null;        // setPreviewLinks() (legacy)
    this._hint = null;              // free tool cursor {x, z}: faint pastilles on the nearest network points
    this._pool = [];                // sprites of the focus (badges, targets)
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
    this._tex = { open: makeOpenTexture(), dead: makeDeadTexture() };
    this.queues = new QueueLabels(this.game);
    this.queues.init();
    this.game.scene.add(this.group);
    this._dotGeo = new THREE.CircleGeometry(1, 8);
    this._dotGeo.rotateX(-Math.PI / 2);
    this._pathMat = new THREE.MeshBasicMaterial({
      color: '#6f7fa6', transparent: true, opacity: 0.75, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
    });
    this.lines = new THREE.InstancedMesh(this._dotGeo, new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.95, depthTest: false, depthWrite: false }), LINE_CAP);
    this.lines.count = 0; this.lines.frustumCulled = false; this.lines.renderOrder = 999;
    this.lines.setColorAt(0, this._c.set('#ffffff'));
    this.group.add(this.lines);
    const ev = this.game.events;
    const net = () => { this._warnDirty = true; this._pathsDirty = true; this._selKey = ''; };
    this._offs.push(
      ev.on('tool:changed', (e) => this._setMode(e && e.id)),
      ev.on('pistes:changed', () => { this._pruneWarnings(); this._selKey = ''; }),
      ev.on('lifts:changed', () => { this._pruneWarnings(); this._selKey = ''; }),
      ev.on('buildings:changed', () => { this._selKey = ''; }),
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
    this._dotGeo?.dispose(); this._pathMat?.dispose();
    this.group.removeFromParent();
    for (const tx of Object.values(this._tex || {})) tx.dispose();
    for (const tx of this._texCache.values()) tx.dispose();
    this._texCache.clear();
    this._tex = null;
    this._built = false;
  }

  /** force a rebuild at the next tick (also called after loading a game) */
  refresh() { this._warnDirty = true; this._pathsDirty = true; this._selKey = ''; }

  _setMode(id) {
    this.mode = id === 'piste' || id === 'lift' ? id : id === 'building' || id === 'lodging' ? 'build' : 'off';
    this._toolFocus = null;
    this._extraLines = null;
    this._hint = null;
    this._pops.length = 0;
    this.queues?.setHidden(this.mode !== 'off');   // tools: only what the piece connects to
    this._linesSig = '';
    this._selKey = '';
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
    this._toolFocus = ends.map((e, i) => {
      const it = focusItem(g, e.st, e.x, e.z, e.y, !!e.hot);
      const p = this._pops[i] || (this._pops[i] = { key: it.key, t: POP_TIME });
      if (p.key !== it.key) {
        p.key = it.key;
        if (it.key !== 'none') {
          p.t = 0;
          if (it.hot && this._time - this._snapT > 0.15) { this._snapT = this._time; g.events?.emit?.('sfx', { name: 'snap' }); }
        }
      }
      it.pop = p;
      return it;
    });
    this._pops.length = ends.length;
  }

  /**
   * A building being placed at (bx, bz): badge of what brings skiers to it (village, lift, piste) + footpath; a
   * hollow ring when nothing does. @param {object|null} st buildingLinkStatus() result
   */
  setBuildingFocus(st, bx, bz) {
    if (!st) { this._toolFocus = null; return; }
    const link = st.link, g = this.game;
    const col = (c) => (c.kind === 'home' ? COL_HOME : PISTE_KINDS.has(c.kind) ? g.pistes?.difficultyColor?.(c.difficulty) || '#6c8cff' : COL_LIFT);
    const it = { x: bx ?? 0, z: bz ?? 0, hot: true, key: 'none', level: st.level, badge: { kind: 'open' }, targets: [], miss: null };
    if (link) {
      // the badge sits on the footprint edge facing what brings skiers in (the village: on the building itself)
      if (link.kind !== 'home' && Number.isFinite(link.fx)) { it.x = link.fx; it.z = link.fz; }
      it.key = `${link.kind}:${link.id}`;
      it.badge = { kind: link.kind, color: col(link), level: st.level };
      if (link.kind !== 'home') it.targets.push({ kind: link.kind, id: link.id, x: link.x, z: link.z, color: col(link), primary: true, walk: link.dist > 2 });
    } else if (st.path && st.near) {
      it.miss = { kind: st.near.kind, x: st.near.x, z: st.near.z, color: col(st.near) };
      it.x = st.path.ax; it.z = st.path.az;
    }
    const p = this._pops[0] || (this._pops[0] = { key: it.key, t: POP_TIME });
    if (p.key !== it.key) { p.key = it.key; if (it.key !== 'none') { p.t = 0; if (this._time - this._snapT > 0.15) { this._snapT = this._time; g.events?.emit?.('sfx', { name: 'snap' }); } } }
    it.pop = p;
    this._toolFocus = [it];
  }

  /** free tool cursor at (x, z) (null = none): the few network points nearby get a faint pastille */
  setCursorHint(x, z) { this._hint = x == null ? null : { x, z }; }

  /** network points within HINT_R of the hint cursor, nearest first (lift stations, piste starts / ends, villages) */
  _hintPoints() {
    const h = this._hint, g = this.game;
    if (!h || this.mode === 'off') return null;
    const out = [];
    const add = (kind, x, z, color) => { const d = Math.hypot(x - h.x, z - h.z); if (d < HINT_R) out.push({ kind, x, z, color, d }); };
    for (const l of g.state.lifts || []) {
      const rt = g.lifts?.getRuntime?.(l.id);
      if (rt) { add('liftBottom', rt.ax, rt.az, COL_LIFT); add('liftTop', rt.bx, rt.bz, COL_LIFT); }
    }
    for (const p of g.state.pistes || []) {
      const rt = g.pistes?.getRuntime?.(p.id);
      if (!rt || !(rt.n >= 2)) continue;
      const P = rt.polyline, k = (rt.n - 1) * 3, col = g.pistes.difficultyColor(rt.difficulty);
      add('pisteStart', P[0], P[2], col); add('pisteEnd', P[k], P[k + 2], col);
    }
    for (const a of homeAnchors(g)) add('home', a.x, a.z, COL_HOME);
    out.sort((a, b) => a.d - b.d);
    return out.slice(0, HINT_MAX);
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
        focusItem(g, linkStatus(g, 'start', P[0], P[2], { ignorePiste: s.id, y: P[1] }), P[0], P[2], P[1]),
        focusItem(g, linkStatus(g, 'end', P[k], P[k + 2], { ignorePiste: s.id, y: P[k + 1] }), P[k], P[k + 2], P[k + 1]),
      ];
    } else {
      const rt = g.lifts?.getRuntime?.(s.id);
      if (!rt) return;
      this._selFocus = [
        focusItem(g, linkStatus(g, 'bottom', rt.ax, rt.az, { ignoreLift: s.id, y: rt.ay }), rt.ax, rt.az, rt.ay),
        focusItem(g, linkStatus(g, 'top', rt.bx, rt.bz, { ignoreLift: s.id, y: rt.by }), rt.bx, rt.bz, rt.by),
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

  // ------------------------------------------------------------------ textures (lazy, cached)
  _texFor(b) {
    if (b.kind === 'open' || b.kind === 'dead') return this._tex[b.kind];
    const key = `b|${b.kind}|${b.color}|${b.level}`;
    let tx = this._texCache.get(key);
    if (!tx) { tx = makeBadgeTexture(b.kind, b.color, b.level); this._texCache.set(key, tx); }
    return tx;
  }

  _pastille(kind, color) {
    const key = `p|${kind}|${color}`;
    let tx = this._texCache.get(key);
    if (!tx) { tx = makePastilleTexture(kind, color); this._texCache.set(key, tx); }
    return tx;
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

  // ------------------------------------------------------------------ focus footpaths (dotted, on top)
  _drawLines(focus) {
    const m = this.lines;
    if (!m) return;
    const T = this.game.terrain, cam = this.game.camera.position;
    const segs = [];
    for (const it of focus || []) {
      for (const tg of it.targets) if (tg.walk) segs.push([it.x, it.z, tg.x, tg.z, tg.color, tg.primary ? 1 : 0.7]);
      if (it.miss) segs.push([it.x, it.z, it.miss.x, it.miss.z, LEVEL_COLORS.bad, 0.8]);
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
      for (let i = 1; i < n && c < LINE_CAP; i++) {   // ends left free: the badge / pastille sit there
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

  /** small chip on the rim of a badge of size `bs` centred like _sprite(x, y, z), at angle `a` (screen plane) */
  _satellite(tex, x, y, z, bs, a) {
    const e = this.game.camera.matrixWorld.elements;   // columns: camera right (0..2), up (4..6)
    const r = bs * 0.5, cs = Math.cos(a) * r, sn = Math.sin(a) * r;
    const s = this._sprite(tex, x, y, z, bs * 0.42, 1, 1003);
    s.position.x += e[0] * cs + e[4] * sn;
    s.position.y += e[1] * cs + e[5] * sn - (bs * 0.42 - bs) * 0.5;   // same centre height as the badge
    s.position.z += e[2] * cs + e[6] * sn;
  }

  /** world size of a billboard at (x,y,z) for a constant-ish screen size */
  _size(x, y, z, k) {
    const cam = this.game.camera.position;
    const d = Math.hypot(cam.x - x, cam.y - y, cam.z - z);
    return clamp(d * 0.048, 4.5, 72) * k * (this._touch ? 1.25 : 1);
  }

  _drawFocus(focus, dt) {
    this._used = 0;
    const T = this.game.terrain, tm = this._time;
    for (const it of focus || []) {
      if (it.pop && it.pop.t < POP_TIME) it.pop.t += dt;
      const pop = it.pop && it.pop.t < POP_TIME ? 1 + 0.45 * Math.sin(Math.PI * (it.pop.t / POP_TIME)) : 1;
      const by = Number.isFinite(it.y) ? it.y : T.heightAt(it.x, it.z);
      const bs = it.badge ? this._size(it.x, by, it.z, SZ_BADGE) : 0;
      // targets: a pastille on their own spot, or, when they sit right under the badge, a small chip on its
      // upper-left rim (several pistes arriving at one station read as a row of coloured chips)
      let slot = 0;
      for (const tg of it.targets) {
        if (!tg.walk && tg.primary && it.badge) continue;   // merged with the end: the badge shows it
        if (it.badge && Math.hypot(tg.x - it.x, tg.z - it.z) < bs * 0.75) {
          if (tg.primary) continue;                          // the badge already shows it
          if (slot < SAT_ANGLES.length) this._satellite(this._pastille(tg.kind, tg.color), it.x, by, it.z, bs * pop, SAT_ANGLES[slot++]);
          continue;
        }
        const y = T.heightAt(tg.x, tg.z);
        const k = tg.primary ? SZ_TARGET * pop : SZ_SECOND;
        this._sprite(this._pastille(tg.kind, tg.color), tg.x, y, tg.z, this._size(tg.x, y, tg.z, k), tg.primary ? 1 : 0.85, 1001);
      }
      if (it.miss) {
        const y = T.heightAt(it.miss.x, it.miss.z);
        this._sprite(this._pastille(it.miss.kind, it.miss.color), it.miss.x, y, it.miss.z, this._size(it.miss.x, y, it.miss.z, SZ_MISS), 0.55, 1001);
      }
      if (it.badge) {
        const breathe = it.badge.kind === 'dead' || it.badge.kind === 'open' ? 1 + 0.05 * Math.sin(tm * 4) : 1;
        this._sprite(this._texFor(it.badge), it.x, by, it.z, bs * pop * breathe, 1, 1002);
      }
    }
    const hints = this._hintPoints();
    if (hints) {
      for (const p of hints) {
        if ((focus || []).some((it) => Math.hypot(it.x - p.x, it.z - p.z) < 3 || it.targets.some((tg) => Math.hypot(tg.x - p.x, tg.z - p.z) < 3))) continue;
        const y = T.heightAt(p.x, p.z);
        this._sprite(this._pastille(p.kind, p.color), p.x, y, p.z, this._size(p.x, y, p.z, SZ_SECOND * 0.9), 0.8 * (1 - 0.5 * p.d / HINT_R), 1000);
      }
    }
    for (let i = this._used; i < this._pool.length; i++) this._pool[i].visible = false;
  }

  // ------------------------------------------------------------------ dangling ends (always on)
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
      if (!s.reachable) want.set(`piste:${p.id}`, { kind: 'piste', x: rt.polyline[0], z: rt.polyline[2], sel: `piste:${p.id}` });
      if (!s.returns) { const k = (rt.n - 1) * 3; want.set(`pisteEnd:${p.id}`, { kind: 'pisteEnd', x: rt.polyline[k], z: rt.polyline[k + 2], sel: `piste:${p.id}` }); }
    }
    for (const l of g.state.lifts) {
      const rt = g.lifts.getRuntime(l.id);
      if (!rt) continue;
      const s = lStat(l.id);
      if (!s.reachable) want.set(`lift:${l.id}`, { kind: 'lift', x: rt.ax, z: rt.az, sel: `lift:${l.id}` });
      if (!s.returns) want.set(`liftTop:${l.id}`, { kind: 'liftTop', x: rt.bx, z: rt.bz, sel: `lift:${l.id}` });
    }
    for (const b of g.state.buildings) {
      if (b.type === 'home' || !BUILDINGS[b.type]) continue;
      if (gr.isConnected('building', b.id) === false) want.set(`building:${b.id}`, { kind: 'building', x: b.x, z: b.z, yOff: 4 + (BUILDINGS[b.type].d || 8) * 0.4 });
    }
    for (const [k, w] of [...this.warnings]) {
      if (!want.has(k)) { this._killSprite(w.sprite); this.warnings.delete(k); }
    }
    for (const [k, pos] of want) {
      let w = this.warnings.get(k);
      const dead = pos.kind === 'pisteEnd' || pos.kind === 'liftTop';
      if (!w) {
        const sprite = this._mkSprite(dead ? this._tex.dead : this._tex.open, '#ffffff', 1000);
        sprite.material.opacity = 0.95;
        w = { sprite, phase: this.warnings.size * 1.3, kind: pos.kind };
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
    this._drawFocus(focus, dt);
    this._drawLines(focus);
    // dangling ends: a small pastille right on the end (hidden while that piece is focused: its badge says it)
    const T = this.game.terrain, tm = this._time;
    const selKey = this.mode === 'off' && this._sel ? `${this._sel.kind}:${this._sel.id}` : null;
    for (const w of this.warnings.values()) {
      const y = T.heightAt(w.x, w.z) + (w.yOff || 0);
      const s = this._size(w.x, y, w.z, SZ_DANGLE);
      w.sprite.visible = !(selKey && w.sel === selKey);
      w.sprite.scale.set(s, s, 1);
      w.sprite.position.set(w.x, y + 1 + s * 0.5 + 0.25 * Math.sin(tm * 2.4 + w.phase), w.z);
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
