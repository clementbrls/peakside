// ToolManager: owns pointer input on the canvas and dispatches to the active tool.
//
// Tool interface (all optional):
//   activate(opts), deactivate(), onPointerMove(hit, ev), onPointerDown(hit, ev), onPointerUp(hit, ev),
//   onKey(ev) -> true if consumed, update(dt), cursor (CSS string)
// `hit` = {x,y,z} terrain hit under the cursor or null.
// IMPORTANT: onPointerDown/onPointerUp are fired on a *confirmed click* (press + release with < 6 px of
// movement), so camera drags never place anything. ev.button is 0 (primary) or 2 (right-click).
// onPointerDown is immediately followed by onPointerUp. Hover is delivered through onPointerMove
// (once per frame, mouse only).
//
// Keyboard (docs/ARCHITECTURE.md "Amendment: keyboard, mouse & trackpad"): the active tool's onKey() gets every key
// first (R rotates a building, Enter validates, Backspace removes a point...). Then the manager's own keys:
// Esc = back to the select tool, R / N / U = camera reset view / north / top-down, P = pipette (build another of
// the thing under the cursor), Delete / Backspace = demolish the selection (confirmation popup). Ignored while
// typing in a field or while a modal is open. Number keys = toolbar (src/ui/toolbar.js), Shift+1..4 / Space = speed
// (src/ui/hud.js), Ctrl+Z = undo (src/core/undo.js), held camera keys in src/input/camera.js.
import * as THREE from 'three';
import { isTyping } from '../ui/dom.js';
import { modalCount } from '../ui/kit.js';
import { t } from '../core/i18n.js';
import { BUILDINGS, BUILDING_ORDER, LIFTS, DECORATIONS } from '../config/balance.js';

const CLICK_THRESHOLD = 6; // px

export class ToolManager {
  constructor(game) {
    this.game = game;
    this.tools = new Map();
    this.active = 'select';     // id of the active tool
    this.activeTool = null;
    this._rc = new THREE.Raycaster();
    this._ndc = new THREE.Vector2();
    this._downs = new Map();
    this._hover = null;
    this._off = [];
    this._multi = false;
    this._pointer = null;  // last mouse position over the canvas {clientX, clientY} (pipette, Delete popup)
    this._sel = null;      // current selection {kind, id} (from the 'select' event)
  }

  init() {
    const dom = this.game.renderer.domElement;
    const on = (t, type, fn) => { t.addEventListener(type, fn); this._off.push(() => t.removeEventListener(type, fn)); };
    on(dom, 'pointerdown', (e) => this._down(e));
    on(window, 'pointermove', (e) => this._move(e));
    on(window, 'pointerup', (e) => this._up(e));
    on(window, 'pointercancel', (e) => { this._downs.delete(e.pointerId); });
    on(dom, 'pointerleave', () => { this._hover = null; });
    on(window, 'keydown', (e) => this._key(e));
    this._off.push(this.game.events.on('select', (s) => { this._sel = s || null; }));
    if (this.tools.has(this.active)) this.activate(this.active);
  }

  dispose() {
    for (const off of this._off) off();
    this._off.length = 0;
    this.activeTool?.deactivate?.();
    for (const t of this.tools.values()) t.dispose?.();
  }

  register(id, tool) {
    this.tools.set(id, tool);
    return tool;
  }

  get(id) { return this.tools.get(id); }

  /** @param {string} id tool id: select|piste|lift|building|lodging|decoration|demolish */
  activate(id, opts) {
    const next = this.tools.get(id);
    if (!next) { console.warn(`[tools] unknown tool "${id}"`); return; }
    if (this.activeTool && this.activeTool !== next) this.activeTool.deactivate?.();
    else if (this.activeTool === next) this.activeTool.deactivate?.();
    this.active = id;
    this.activeTool = next;
    this.game.renderer.domElement.style.cursor = next.cursor || 'default';
    next.activate?.(opts);
    this.game.events.emit('tool:changed', { id, opts });
  }

  // ------------------------------------------------------------------ ray helpers
  /** configure and return the shared raycaster for a pointer event (clientX/clientY) */
  raycasterFromEvent(ev) {
    const dom = this.game.renderer.domElement;
    const r = dom.getBoundingClientRect();
    this._ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -(((ev.clientY - r.top) / r.height) * 2 - 1));
    this._rc.setFromCamera(this._ndc, this.game.camera);
    return this._rc;
  }

  /** terrain point under a pointer event -> {x,y,z} | null */
  terrainHit(ev) {
    return this.game.terrain.raycast(this.raycasterFromEvent(ev));
  }

  /**
   * Ask every system which entity is under the pointer.
   * @returns {{kind:string, id:number, distance:number}|null}
   */
  pick(ev) {
    const rc = this.raycasterFromEvent(ev);
    const g = this.game;
    const systems = [['skier', g.skiers], ['patroller', g.patrol], ['building', g.buildings], ['lift', g.lifts], ['piste', g.pistes], ['decoration', g.decorations]];
    let best = null;
    for (const [kind, sys] of systems) {
      if (!sys || typeof sys.pick !== 'function') continue;
      const r = sys.pick(rc);
      if (r && (!best || r.distance < best.distance)) best = { kind, id: r.id, distance: r.distance };
    }
    return best;
  }

  // ------------------------------------------------------------------ pointer events
  _down(e) {
    if (e.button !== 0 && e.button !== 2) return;
    if (this._downs.size > 0) this._multi = true;
    this._downs.set(e.pointerId, { x: e.clientX, y: e.clientY, button: e.button, moved: false });
  }

  _move(e) {
    if (e.pointerType === 'mouse') this._pointer = e.target === this.game.renderer.domElement ? { clientX: e.clientX, clientY: e.clientY } : null;
    const d = this._downs.get(e.pointerId);
    if (d) {
      if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) > CLICK_THRESHOLD) d.moved = true;
      return;
    }
    if (e.pointerType === 'mouse' && e.target === this.game.renderer.domElement) this._hover = e;
    else if (e.pointerType === 'mouse') this._hover = null;
  }

  _up(e) {
    const d = this._downs.get(e.pointerId);
    if (!d) return;
    this._downs.delete(e.pointerId);
    if (this._downs.size === 0) { const multi = this._multi; this._multi = false; if (multi) return; } else return;
    if (d.moved) return;
    if (!this.activeTool) return;
    const hit = this.terrainHit(e);
    this.activeTool.onPointerDown?.(hit, e);
    this.activeTool.onPointerUp?.(hit, e);
  }

  _key(e) {
    if (isTyping(e) || modalCount() > 0) return;
    if (this.activeTool?.onKey?.(e)) return;
    if (e.key === 'Escape' && this.active !== 'select' && this.tools.has('select')) { this.activate('select'); return; }
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const cam = this.game.cameraCtl;
    switch (e.key.toLowerCase()) {
      case 'r': cam?.resetView?.(); return;
      case 'n': if (!e.shiftKey) cam?.northUp?.(); return;
      case 'u': if (!e.shiftKey) cam?.toggleTopDown?.(); return;
      case 'p': if (!e.shiftKey) this.pipette(); return;
      case 'delete': case 'backspace':
        if (this._sel && this.active === 'select') { e.preventDefault(); this.demolishSelection(); }
        return;
      default:
    }
  }

  /** P: take the tool + type of the thing under the mouse (Factorio's pipette). @returns {boolean} */
  pipette(ev = this._pointer) {
    const g = this.game, st = g.state;
    const fail = (key, params) => { g.events.emit('toast', { text: t(key, params), kind: 'bad' }); g.events.emit('sfx', { name: 'error' }); return false; };
    const p = ev ? this.pick(ev) : null;
    if (!p) return fail('input.pipette.none');
    const rec = (st[{ piste: 'pistes', lift: 'lifts', building: 'buildings', decoration: 'decorations' }[p.kind]] || []).find((x) => x.id === p.id);
    if (!rec) return fail('input.pipette.none');
    const locked = (stars) => !st.sandbox && (stars || 0) > st.stars;
    let tool, opts;
    if (p.kind === 'piste') { tool = 'piste'; opts = { width: rec.width }; }
    else if (p.kind === 'lift' && LIFTS[rec.type]) {
      if (locked(LIFTS[rec.type].stars)) return fail('ui.requiresStars', { n: LIFTS[rec.type].stars });
      tool = 'lift'; opts = { type: rec.type };
    } else if (p.kind === 'building' && BUILDINGS[rec.type] && BUILDING_ORDER.includes(rec.type) && (rec.type !== 'parking' || g.road?.enabled)) {
      if (locked(BUILDINGS[rec.type].stars)) return fail('ui.requiresStars', { n: BUILDINGS[rec.type].stars });
      tool = 'building'; opts = { type: rec.type };
    } else if (p.kind === 'decoration' && DECORATIONS[rec.type]) {
      if (locked(DECORATIONS[rec.type].stars)) return fail('ui.requiresStars', { n: DECORATIONS[rec.type].stars });
      tool = 'decoration'; opts = { type: rec.type };
    } else return fail('input.pipette.cant');
    if (!this.tools.has(tool)) return false;
    g.events.emit('select', null);
    this.activate(tool, opts);
    g.events.emit('sfx', { name: 'click' });
    return true;
  }

  /** Delete / Backspace: demolish the selected piste / lift / building / decoration (same popup as the tool) */
  demolishSelection() {
    const dem = this.tools.get('demolish');
    const s = this._sel;
    if (!dem?.request || !s) return false;
    const r = this.game.renderer.domElement.getBoundingClientRect();
    const at = this._pointer || { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    return dem.request(s, at.clientX, at.clientY);
  }

  update(dt) {
    if (this._hover && this.activeTool) {
      const ev = this._hover;
      this._hover = null;
      this.activeTool.onPointerMove?.(this.terrainHit(ev), ev);
    }
    this.activeTool?.update?.(dt);
  }
}
