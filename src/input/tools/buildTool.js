// BuildTool: places buildings / lodgings / decorations. Registered 3x by game.js as 'building', 'lodging',
// 'decoration'; activate({type}). Ghost follows the cursor (green/red), R / Shift+R / Shift+wheel rotate by
// 15 deg, left click places (stays in the tool), right click / Esc leaves. Tooltip + small options bar.
// 'lodging' places the investors' pending offer (activate({type, deal})): one building, near a village, then back to
// select; the ghost starts on a suggested spot (src/sim/investors.js).
import * as THREE from 'three';
import { BUILDINGS, DECORATIONS, PATROL, INVESTORS } from '../../config/balance.js';
import { WheelSteps } from '../wheel.js';
import { resortName } from '../../core/resort.js';
import { liftTopNear } from '../../sim/patrol.js';
import { t, onLangChange } from '../../core/i18n.js';
import { el, fmtMoney } from '../../ui/dom.js';
import { fmtAlt } from '../../ui/kit.js';
import { gapText } from '../../ui/goal.js';
import { getBuildingModel, getDecorationModel } from '../../entities/meshes.js';
import { createUndoButton, ensureUndo } from '../../core/undo.js';
import { buildingLinkStatus, LEVEL_COLORS } from '../../entities/networkMarkers.js';
import { dispM } from '../../world/altitude.js';
import { uiPx, uiZoom } from '../../ui/uiScale.js';

const STEP = Math.PI / 12; // 15 deg
const TAU = Math.PI * 2;
const OK = { tint: '#d6ffe0', emissive: '#2fbf6a', plane: '#4fe08a' };
const BAD = { tint: '#ffd6d6', emissive: '#d03a3a', plane: '#ff5a5a' };

const CSS = `
.bt-tip { position: fixed; z-index: 30; pointer-events: none; min-width: 170px; max-width: 250px; padding: 9px 12px; border-radius: 12px;
  background: var(--bg-solid, #fff); box-shadow: var(--shadow, 0 6px 24px rgba(60,80,140,.18)); font-size: 13px; line-height: 1.35; color: var(--text, #2c3556); }
.bt-tip .bt-title { font-weight: 800; font-size: 14px; }
.bt-tip .bt-desc { color: var(--muted, #7b86a6); font-size: 12px; margin: 1px 0 5px; }
.bt-tip .bt-row { display: flex; justify-content: space-between; gap: 14px; font-weight: 700; }
.bt-tip .bt-row span:first-child { color: var(--muted, #7b86a6); font-weight: 600; }
.bt-tip .bt-bad { color: var(--bad, #e0605e); }
.bt-tip .bt-reason { margin-top: 5px; padding-top: 5px; border-top: 1px solid rgba(120,135,180,.25); font-weight: 800; color: var(--bad, #e0605e); }
.bt-tip .bt-link { margin-top: 5px; padding-top: 5px; border-top: 1px solid rgba(120,135,180,.25); font-weight: 700; font-size: 12px; }
.bt-tip.bt-invalid { box-shadow: 0 0 0 2px rgba(224,96,94,.55), var(--shadow, 0 6px 24px rgba(60,80,140,.18)); }
.bt-bar { position: absolute; left: 50%; bottom: 92px; transform: translateX(-50%); z-index: 20; display: flex; align-items: center; gap: 8px;
  padding: 6px 8px 6px 14px; border-radius: 16px; background: var(--bg, rgba(255,255,255,.82)); backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
  border: 1px solid var(--border, #fff); box-shadow: var(--shadow, 0 6px 24px rgba(60,80,140,.18)); font-weight: 800; color: var(--text, #2c3556); white-space: nowrap; }
.bt-bar .bt-name { font-size: 14px; }
.bt-bar .bt-cost { font-size: 13px; color: var(--accent, #6c8cff); }
.bt-bar .btn { padding: 6px 12px; }
@media (max-width: 760px) { .bt-bar { bottom: 78px; max-width: calc(100vw - 12px); } }
`;

let cssInjected = false;
function injectCss() {
  if (cssInjected || typeof document === 'undefined') return;
  const s = document.createElement('style');
  s.id = 'peakside-build-css';
  s.textContent = CSS;
  document.head.append(s);
  cssInjected = true;
}

export class BuildTool {
  /** @param {object} game @param {'building'|'lodging'|'decoration'} kind */
  constructor(game, kind = 'building') {
    this.game = game;
    this.kind = kind;
    this.cursor = 'crosshair';
    this.type = null;
    this.rot = 0;
    this.cur = null;          // {x, z, pv}
    this.pending = null;      // touch: first tap position
    this._active = false;
    this._ghost = null;
    this._ghostMats = [];
    this._plane = null;
    this._tipKey = '';
    this._client = { x: 0, y: 0 };
    this._pointer = false;    // the tip follows the cursor: hidden until the pointer moved (lodging starts on a spot)
    this._offs = [];
    this._wheel = (e) => this._onWheel(e);
    this._wheelSteps = new WheelSteps(60);   // Shift+scroll: one step per ~60 px on a trackpad, per notch on a wheel
  }

  get _isDeco() { return this.kind === 'decoration'; }
  get _isLodging() { return this.kind === 'lodging'; }
  get _inv() { return this.game.economy?.investors || null; }
  get _sys() { return this._isDeco ? this.game.decorations : this.game.buildings; }
  get _def() { return this._isDeco ? DECORATIONS[this.type] : BUILDINGS[this.type]; }

  // ------------------------------------------------------------------ lifecycle
  activate(opts = {}) {
    injectCss();
    this._teardown();
    const type = opts.type || null;
    if (!type || !this._def0(type)) { this.game.tools.activate('select'); return; }
    if (this._isLodging) {
      const o = this._inv?.offer;
      if (!o || o.type !== type) { this.game.tools.activate('select'); return; }
      this.deal = opts.deal === 'partner' ? 'partner' : 'free';
      this.guests = o.guests || 0;
    }
    this.type = type;
    this.pending = null;
    this.cur = null;
    this._pointer = false;
    this._active = true;
    this._buildGhost();
    this._buildTip();
    this._buildBar();
    const g = this.game;
    g.renderer.domElement.style.cursor = this.cursor;
    window.addEventListener('wheel', this._wheel, { passive: false, capture: true });
    this._offs.push(
      g.events.on('money:changed', () => { this._tipKey = ''; this._refreshTip(); }),
      onLangChange(() => { this._buildBar(); this._tipKey = ''; this._refreshTip(); }),
    );
    if (this._isLodging) {
      // the offer lapsed or was taken (multiplayer): leave
      this._offs.push(g.events.on('investor:offer', (e) => { if (!e || !e.offer) g.tools.activate('select'); }));
      const sp = this._inv?._findSpot(type);
      if (sp) { this.rot = sp.rot; this._evaluate(sp.x, sp.z); g.cameraCtl?.focus?.(sp.x, sp.z, 260); }
    }
  }

  deactivate() { this._teardown(); }
  dispose() { this._teardown(); }

  _def0(type) { return this._isDeco ? DECORATIONS[type] : BUILDINGS[type]; }

  _teardown() {
    this._active = false;
    window.removeEventListener('wheel', this._wheel, { capture: true });
    for (const off of this._offs) off();
    this._offs.length = 0;
    if (this._ghost) {
      this._ghost.removeFromParent();
      for (const m of this._ghostMats) m.dispose();
      this._ghostMats.length = 0;
      this._plane?.geometry.dispose();
      this._ghost = this._plane = null;
    }
    this._tip?.remove(); this._tip = null;
    this.game.networkMarkers?.setPreviewLinks(null);
    this._btnUndo?.dispose?.(); this._btnUndo = null;
    this._bar?.remove(); this._bar = null;
    this.cur = null;
    this.type = null;
  }

  // ------------------------------------------------------------------ ghost
  _buildGhost() {
    const g = this.game;
    const grp = new THREE.Group();
    grp.name = 'build-ghost';
    const mk = (opts) => { const m = new THREE.MeshLambertMaterial({ transparent: true, opacity: 0.62, depthWrite: false, flatShading: true, side: THREE.DoubleSide, emissiveIntensity: 0.35, ...opts }); this._ghostMats.push(m); return m; };
    if (this._isDeco) {
      const model = g.decorations?.modelOf ? g.decorations.modelOf(this.type) : getDecorationModel(this.type); // resort sign: its letters
      grp.add(new THREE.Mesh(model.body, mk({ vertexColors: true })));
      if (model.bulb) grp.add(new THREE.Mesh(model.bulb, mk({})));
    } else {
      const model = getBuildingModel(this.type);
      grp.add(new THREE.Mesh(model.body, mk({ vertexColors: true })));
      grp.add(new THREE.Mesh(model.windows, mk({})));
    }
    // ground marker: footprint (buildings) or mood radius (decorations)
    let geo;
    if (this._isDeco) geo = new THREE.RingGeometry(DECORATIONS[this.type].radius - 0.35, DECORATIONS[this.type].radius, 48);
    else geo = new THREE.PlaneGeometry(BUILDINGS[this.type].w + 2, BUILDINGS[this.type].d + 2);
    geo.rotateX(-Math.PI / 2);
    const pm = new THREE.MeshBasicMaterial({ transparent: true, opacity: this._isDeco ? 0.5 : 0.28, depthWrite: false, depthTest: false, side: THREE.DoubleSide });
    this._ghostMats.push(pm);
    this._plane = new THREE.Mesh(geo, pm);
    this._plane.position.y = 0.15;
    this._plane.renderOrder = 5;
    grp.add(this._plane);
    // door marker (buildings): small arrow on the ground in front of the door
    grp.visible = false;
    for (const o of grp.children) o.castShadow = o.receiveShadow = false;
    g.scene.add(grp);
    this._ghost = grp;
    this._applyTint(true);
  }

  _applyTint(ok) {
    const c = ok ? OK : BAD;
    for (let i = 0; i < this._ghostMats.length; i++) {
      const m = this._ghostMats[i];
      if (m.isMeshBasicMaterial) m.color.set(c.plane);
      else { m.color.set(c.tint); m.emissive.set(c.emissive); }
    }
    this._lastOk = ok;
  }

  // ------------------------------------------------------------------ DOM
  _buildTip() {
    this._tip = el('div', { class: 'bt-tip', style: 'display:none' });
    (this.game.uiRoot || document.body).append(this._tip);
    this._tipKey = '';
  }

  _nameOf() { return this._isDeco ? t(`deco.name.${this.type}`) : t(`building.name.${this.type}`); }

  _buildBar() {
    this._bar?.remove();
    this._btnUndo?.dispose?.();
    this._btnUndo = this._isLodging ? null : createUndoButton(this.game);
    const def = this._def;
    const lodge = this._isLodging;
    const costText = lodge ? (this.deal === 'partner' ? t('investor.deal.partnerCost', { cost: fmtMoney(this._inv?.partnerCost(this.type) || 0) }) : t('investor.deal.free'))
      : fmtMoney(def.cost);
    const mk = (cls, txt, fn, title) => el('button', { class: `btn ${cls}`, text: txt, title, onclick: (e) => { e.stopPropagation(); fn(); } });
    this._bar = el('div', { class: 'bt-bar' }, [
      el('span', { class: 'bt-name', text: this._nameOf() }),
      el('span', { class: 'bt-cost', text: costText }),
      mk('', '↺', () => this._rotate(-1), t('building.opt.rotateLeft')),
      mk('', '↻', () => this._rotate(1), t('building.opt.rotateRight')),
      mk('btn-primary', t('building.opt.place'), () => this._placeAtGhost()),
      this._btnUndo,
      mk('', t('building.opt.close'), () => this.game.tools.activate('select')),
    ]);
    (this.game.uiRoot || document.body).append(this._bar);
  }

  _row(label, value, bad) {
    return el('div', { class: 'bt-row' }, [el('span', { text: label }), el('span', { class: bad ? 'bt-bad' : '', text: value })]);
  }

  /** the building / decoration previewed when the player cannot pay it (src/ui/goal.js FundingCard); not the
   *  investors' lodging deals */
  fundingTarget() {
    const pv = this.cur && this.cur.pv;
    if (this._isLodging || !pv || !pv.valid || pv.affordable !== false) return null;
    return { tool: this.kind, type: this.type, cost: pv.cost + (pv.landCost || 0) };
  }

  _refreshTip() {
    const tip = this._tip, c = this.cur;
    if (!tip) return;
    if (!c || !this._pointer) { tip.style.display = 'none'; return; }
    const pv = c.pv, def = this._def, s = this.game.state;
    const link = c.link;
    const liftTop = def.patrollers ? !!liftTopNear(this.game, c.x, c.z) : false;
    const key = `${this.type}|${pv.valid}|${pv.reason}|${pv.affordable}|${s.stars}|${link ? link.text : ''}|${liftTop}|${pv.skiIn}|${pv.landCost || 0}|${pv.landWhy || ''}`;
    if (key !== this._tipKey) {
      this._tipKey = key;
      tip.replaceChildren();
      const rows = [
        el('div', { class: 'bt-title', text: this._nameOf() }),
        el('div', { class: 'bt-desc', text: t(this._isDeco ? `deco.desc.${this.type}` : `building.desc.${this.type}`) }),
        this._isLodging
          ? this._row(t('investor.tip.deal'), this.deal === 'partner' ? t('investor.deal.partnerCost', { cost: fmtMoney(pv.cost) }) : t('investor.deal.free'), !pv.affordable)
          : this._row(t('building.tip.cost'), fmtMoney(pv.cost + (pv.landCost || 0)), !pv.affordable),
      ];
      // land not owned yet, bought with the building (included in the cost above; src/sim/zones.js)
      if (pv.landCost > 0) rows.push(this._row(t('zones.row.land'), fmtMoney(pv.landCost)));
      if (pv.valid && !pv.affordable && !this._isLodging) {
        const f = this.game.economy?.funding?.(pv.cost + (pv.landCost || 0));   // "missing 77 k€ · ~6 weeks"
        if (f) rows.push(el('div', { class: 'bt-desc bt-bad', text: gapText(f) }));
      }
      this._altRow = this._row(t('building.tip.altitude'), '');
      rows.push(this._altRow);
      if (this._isDeco) {
        rows.push(this._row(t('deco.tip.mood'), `+${def.mood}`), this._row(t('deco.tip.radius'), `${dispM(def.radius)} m`));
        if (def.sign) rows.push(this._row(t('panel.sign.name'), resortName(s)));
        if (def.stars) rows.push(this._row(t('building.tip.stars'), `${def.stars}★`, !s.sandbox && def.stars > s.stars));
      } else if (this._isLodging) {
        rows.push(this._row(t('building.tip.beds'), String(def.beds)), this._row(t('investor.tip.guests'), `~${this.guests}`));
        if (def.guestMood) rows.push(this._row(t('building.tip.mood'), `+${def.guestMood}`));
        rows.push(el('div', { class: pv.skiIn ? 'bt-link bt-good' : 'bt-desc', text: t(pv.skiIn ? 'investor.tip.skiIn' : 'investor.tip.skiInHow', { mood: INVESTORS.SKI_IN_MOOD }) }));
      } else {
        rows.push(this._row(t('building.tip.upkeep'), `${fmtMoney(def.upkeep)}${t('building.tip.perDay')}`));
        if (def.capacity) rows.push(this._row(t('building.tip.capacity'), String(def.capacity)));
        if (def.patrollers) {
          rows.push(this._row(t('patrol.card.patrollers'), String(def.patrollers)));
          const pct = Math.round((PATROL.LIFT_TOP_SPEED - 1) * 100);
          rows.push(el('div', { class: liftTop ? 'bt-link bt-good' : 'bt-desc', text: t(liftTop ? 'patrol.liftTop.on' : 'patrol.liftTop.tip', { pct }) }));
        }
        if (def.careBeds) rows.push(this._row(t('patrol.card.beds'), String(def.careBeds)));
        if (def.beds) rows.push(this._row(t('building.tip.beds'), String(def.beds)));
        else if (def.price) rows.push(this._row(t('building.tip.price'), fmtMoney(def.price)));
        if (def.mood || def.guestMood) rows.push(this._row(t('building.tip.mood'), `+${def.mood || def.guestMood}`));
        if (def.stars) rows.push(this._row(t('building.tip.stars'), `${def.stars}★`, !s.sandbox && def.stars > s.stars));
        if (def.minAltitudeRatio) rows.push(this._row(t('building.tip.minAltitude'), `≥ ${fmtAlt(def.minAltitudeRatio * this.game.terrain.maxHeight)}`, pv.reason === 'altitude'));
      }
      if (link) {
        const ln = el('div', { class: 'bt-link', text: link.text });
        ln.style.color = LEVEL_COLORS[link.level];
        rows.push(ln);
      }
      if (!pv.valid) rows.push(el('div', { class: 'bt-reason', text: t(`building.invalid.${pv.reason}`, { alt: fmtAlt((def.minAltitudeRatio || 0) * this.game.terrain.maxHeight), why: pv.landWhy || '' }) }));
      for (const r of rows) tip.append(r);
      tip.classList.toggle('bt-invalid', !pv.valid);
    }
    // altitude under the cursor: changes every move, outside the cached rows
    const av = this._altRow?.lastElementChild;
    if (av && this.game.terrain) av.textContent = fmtAlt(pv.h ?? this.game.terrain.heightAt(c.x, c.z));
    tip.style.display = '';
    const z = uiZoom(), w = (tip.offsetWidth || 200) * z, h = (tip.offsetHeight || 100) * z;   // screen px (GUI scale)
    let x = this._client.x + 20, y = this._client.y + 20;
    if (x + w > window.innerWidth - 8) x = this._client.x - w - 16;
    if (y + h > window.innerHeight - 8) y = this._client.y - h - 16;
    tip.style.left = `${uiPx(Math.max(8, x))}px`;
    tip.style.top = `${uiPx(Math.max(8, y))}px`;
  }

  // ------------------------------------------------------------------ placement logic
  _moveTo(hit) {
    if (!hit) { this.cur = null; if (this._ghost) this._ghost.visible = false; this.game.networkMarkers?.setPreviewLinks(null); this._refreshTip(); return; }
    this._evaluate(hit.x, hit.z);
  }

  _evaluate(x, z) {
    const pv = this._isLodging && this._inv ? this._inv.placeCheck(this.type, x, z, this.rot, this.deal) : this._sys.preview(this.type, x, z, this.rot);
    // same walking rule as pistes / lifts: live status + would-be footpath (not for decorations or the village)
    let link = null;
    if (!this._isDeco && this.type !== 'home') {
      link = buildingLinkStatus(this.game, this.type, x, z, this.rot);
      this.game.networkMarkers?.setPreviewLinks(link.path ? [link.path] : null);
    }
    this.cur = { x, z, pv, link };
    const gh = this._ghost;
    if (gh) {
      gh.visible = true;
      gh.position.set(x, this._isDeco ? pv.h : pv.h, z);
      gh.rotation.y = this._isDeco ? this.rot : this.rot;
      if (this._lastOk !== pv.valid) this._applyTint(pv.valid);
    }
    this._refreshTip();
  }

  _rotate(dir) {
    this.rot = (this.rot + dir * STEP + TAU) % TAU;
    if (this.cur) this._evaluate(this.cur.x, this.cur.z);
    else if (this._ghost) this._ghost.rotation.y = this.rot;
    this.game.events.emit('sfx', { name: 'click' });
  }

  _placeAtGhost() {
    if (!this.cur) return;
    this._place(this.cur.x, this.cur.z);
  }

  _place(x, z) {
    if (this._isLodging) {
      const g = this.game;
      const id = g.economy.acceptInvestorOffer(this.deal, x, z, this.rot);
      if (id != null || g.net?.isGuest) g.tools.activate('select'); // a guest's answer goes to the host
      return id;
    }
    const id = this._sys.create(this.type, x, z, this.rot);
    this.pending = null;
    if (id !== null && id !== undefined && this._isDeco) {
      // decorations are created by a system we do not own: register the undo here (full refund)
      const g = this.game, deco = this._sys, cost = DECORATIONS[this.type]?.cost || 0;
      ensureUndo(g).push({ kind: 'decoration', amount: cost, valid: () => (g.state.decorations || []).some((d) => d.id === id), undo: () => deco.remove(id, false) });
    }
    if (id !== null && id !== undefined) this._evaluate(x, z); // re-validate (now overlapping itself)
    return id;
  }

  // ------------------------------------------------------------------ tool interface
  onPointerMove(hit, ev) {
    if (!this._active) return;
    if (ev) { this._client.x = ev.clientX; this._client.y = ev.clientY; this._pointer = true; }
    this._moveTo(hit);
  }

  onPointerDown(hit, ev) {
    if (!this._active) return;
    if (ev && ev.button === 2) { this.game.tools.activate('select'); return; }
    if (!hit) return;
    if (ev) { this._client.x = ev.clientX; this._client.y = ev.clientY; this._pointer = true; }
    const touch = ev && (ev.pointerType === 'touch' || ev.pointerType === 'pen');
    if (touch) {
      // first tap = position the ghost, second tap on (nearly) the same spot = place
      const p = this.pending;
      if (p && Math.hypot(p.x - hit.x, p.z - hit.z) < 5) { this._place(p.x, p.z); return; }
      this.pending = { x: hit.x, z: hit.z };
      this._evaluate(hit.x, hit.z);
      return;
    }
    this._place(hit.x, hit.z);
  }

  onPointerUp() {}

  onKey(ev) {
    if (!this._active) return false;
    if (ev.key === 'r' || ev.key === 'R') { this._rotate(ev.shiftKey ? -1 : 1); return true; }
    if (ev.key === 'Escape') { this.game.tools.activate('select'); return true; }
    // Enter: place (the first tap's spot on touch, else the ghost)
    if (ev.key === 'Enter' && !ev.repeat) { if (this.pending) this._place(this.pending.x, this.pending.z); else this._placeAtGhost(); return true; }
    return false;
  }

  _onWheel(ev) {
    if (!this._active || !ev.shiftKey) return;
    if (ev.target !== this.game.renderer.domElement) return;
    ev.preventDefault();
    ev.stopPropagation();
    const n = this._wheelSteps.push(ev);
    if (n) this._rotate(n > 0 ? 1 : -1);
  }

  update(dt) {}
}
