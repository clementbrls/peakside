// Piste tool: point-by-point tracing with live preview (difficulty colours, cost, trees), snapping, width presets,
// and an edit mode (activate('piste', {editId})) to move/add/remove control points of an existing piste.
// Connection feedback (rule in sim/graph.js `findLink`): coloured status rings + floating labels on the start and
// end of the preview ("Départ : arrivée du Télésiège X ✓", "Arrivée isolée…"), dotted would-be walk links, and
// the walk circles of every network point (drawn by NetworkMarkers while this tool is active).
//
// Controls: click = add point; a click that SNAPS (station, piste, village) on the 2nd+ point finishes the piste;
// right-click / Enter / double-click / "Terminer" = finish; Backspace or Ctrl+Z (or "Défaire") = remove the last
// point (Ctrl+Z only undoes a previous construction when no point is placed: see onUndo); Esc = cancel the trace;
// [ and ] or Shift+wheel = previous / next width preset (trackpad: Shift + two-finger scroll, accumulated by
// WheelSteps so one swipe does not run through every preset). activate({width}) = start with that width (pipette).
// Edit mode: click a handle then click its new place.
import * as THREE from 'three';
import { PISTE, WALK_LINK_RADIUS, HOME_WALK_RADIUS } from '../../config/balance.js';
import { t, onLangChange } from '../../core/i18n.js';
import { gapText } from '../../ui/goal.js';
import { el, fmtMoney } from '../../ui/dom.js';
import { seg, fmtAlt, fmtAltRange, fmtMeters } from '../../ui/kit.js';
import { DIFF_COLORS } from '../../entities/pistes.js';
import { ensureUndo } from '../../core/undo.js';
import { linkStatus, LEVEL_COLORS } from '../../entities/networkMarkers.js';
import { dispM } from '../../world/altitude.js';
import { uiPx, uiZoom } from '../../ui/uiScale.js';
import { WheelSteps } from '../wheel.js';

const MAX_ROWS = 1400;      // preview ribbon capacity (rows of 2 m)
const MAX_DOTS = 128;
const MAX_CHEV = 160;       // preview direction chevrons
const CHEV_SPACING = 16;    // metres between chevrons
const DOUBLE_CLICK_MS = 350;
const SNAP_COLORS = { liftTop: '#ffb84a', liftBottom: '#ffb84a', pisteStart: '#6c8cff', pisteEnd: '#6c8cff', piste: '#6c8cff', home: '#4fae7b' };
const RED = new THREE.Color('#ff3b3b');
const PRESETS = PISTE.WIDTH_PRESETS || [10, 16, 24, 34];

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export class PisteTool {
  constructor(game) {
    this.game = game;
    this.cursor = 'crosshair';
    this.points = [];
    this.width = PISTE.WIDTH_DEFAULT;
    this.editId = null;
    this.handle = -1;
    this.dirty = false;
    this._orig = null;
    this._cursorPt = null;     // snapped cursor {x,z,kind,ref}
    this._ev = null;           // last pointer event (client coords)
    this._lastClick = { t: 0, x: 0, y: 0 };
    this._built = false;
    this._active = false;
    this._dotsDirty = true;
    this._camSig = 0;
    this._dotCount = 0;
    this._dotPts = [];
    this._offLang = null;
    this._exitEmitted = false;
    this._lastRes = null;
    this._prevRev = false;
    this._firstSnap = null;    // snap of the first placed point {kind, ref}
    this._swallowUntil = 0;    // ignore the 2nd click of a double-click that already finished the piste
    this._ends = [null, null]; // [start, end] link status of the preview (linkStatus results + world position)
    this._linkKey = '';
    this._undoAcc = 0;
    this._up = new THREE.Vector3(0, 1, 0);
    this._m4 = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._v = new THREE.Vector3();
    this._s = new THREE.Vector3();
    this._c = new THREE.Color();
  }

  // ------------------------------------------------------------------ lifecycle
  activate(opts) {
    this._build();
    const g = this.game;
    this.points = [];
    this.handle = -1;
    this.dirty = false;
    this.editId = null;
    this._orig = null;
    this._cursorPt = null;
    this._exitEmitted = false;
    this.width = opts && opts.width > 0 ? clamp(Math.round(opts.width), PISTE.WIDTH_MIN, PISTE.WIDTH_MAX) : PISTE.WIDTH_DEFAULT;
    this._firstSnap = null;
    this._swallowUntil = 0;
    this._linkKey = '';
    if (opts && opts.editId != null) {
      const p = g.state.pistes.find((q) => q.id === opts.editId);
      if (p) {
        this.editId = p.id;
        this.points = p.points.map((q) => ({ x: q.x, z: q.z }));
        this.width = p.width || PISTE.WIDTH_DEFAULT;
        this._orig = { points: p.points.map((q) => ({ x: q.x, z: q.z })), width: this.width };
      }
    }
    this._active = true;
    g.scene.add(this.group);
    this.bar.style.display = 'flex';
    this.widthSeg.setValue(this.width);
    this._applyTexts();
    this._offLang = onLangChange(() => this._applyTexts());
    window.addEventListener('wheel', this._onWheel, { capture: true, passive: false });
    this.ghost.visible = false; this.snapRing.visible = false; this.ribbon.visible = false;
    this.tip.style.display = 'none';
    this._hideEnds();
    this._dotsDirty = true;
    this._lastRes = null;
    this._refresh();
  }

  deactivate() {
    this._active = false;
    this.game.networkMarkers?.setHover(null);
    window.removeEventListener('wheel', this._onWheel, { capture: true });
    if (this._offLang) { this._offLang(); this._offLang = null; }
    if (!this._built) return;
    this.group.removeFromParent();
    this.bar.style.display = 'none';
    this.tip.style.display = 'none';
    this._hideEnds();
    this.game.networkMarkers?.setPreviewLinks?.(null);
    if (this.editId != null && !this._exitEmitted) {
      this._exitEmitted = true;
      if (this.game.state.pistes.some((p) => p.id === this.editId)) this.game.events.emit('select', { kind: 'piste', id: this.editId });
    }
    this.points = [];
    this.editId = null;
    this.handle = -1;
  }

  dispose() {
    this.deactivate();
    if (!this._built) return;
    window.removeEventListener('wheel', this._onWheel, { capture: true });
    this._offUndo?.(); this._offUndo = null;
    this.bar.remove(); this.tip.remove();
    for (const tag of this.endTags || []) tag.remove();
    this.group.traverse((o) => { o.geometry?.dispose?.(); o.material?.dispose?.(); });
    this.dots?.dispose?.();
    this.chev?.dispose?.();
    this._built = false;
  }

  _build() {
    if (this._built) return;
    const g = this.game;
    // ---- 3D helpers
    this.group = new THREE.Group();
    this.group.name = 'piste-tool';
    const basic = (color, extra) => new THREE.MeshBasicMaterial({ color, transparent: true, depthTest: false, depthWrite: false, ...extra });
    const ringGeo = new THREE.RingGeometry(0.9, 1.4, 24); ringGeo.rotateX(-Math.PI / 2);
    this.ghost = new THREE.Mesh(ringGeo, basic('#ffffff', { opacity: 0.95 }));
    this.ghost.renderOrder = 1000; this.ghost.visible = false;
    const snapGeo = new THREE.RingGeometry(3.0, 3.9, 32); snapGeo.rotateX(-Math.PI / 2);
    this.snapRing = new THREE.Mesh(snapGeo, basic('#6c8cff', { opacity: 0.95 }));
    this.snapRing.renderOrder = 1001; this.snapRing.visible = false;
    const dotGeo = new THREE.SphereGeometry(1, 10, 8);
    this.dots = new THREE.InstancedMesh(dotGeo, basic('#ffffff', { opacity: 0.95 }), MAX_DOTS);
    this.dots.frustumCulled = false; this.dots.count = 0; this.dots.renderOrder = 1002;
    this.dots.setColorAt(0, this._c.set('#ffffff'));
    // preview ribbon (preallocated)
    const geo = new THREE.BufferGeometry();
    const pos = new THREE.BufferAttribute(new Float32Array(MAX_ROWS * 3 * 3), 3); pos.setUsage(THREE.DynamicDrawUsage);
    const col = new THREE.BufferAttribute(new Float32Array(MAX_ROWS * 3 * 3), 3); col.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', pos); geo.setAttribute('color', col);
    const idx = new Uint32Array((MAX_ROWS - 1) * 12);
    for (let i = 0; i < MAX_ROWS - 1; i++) { // 3 vertices per row: left edge, centre, right edge
      const a = i * 3, o = i * 12;
      idx[o] = a; idx[o + 1] = a + 1; idx[o + 2] = a + 4; idx[o + 3] = a; idx[o + 4] = a + 4; idx[o + 5] = a + 3;
      idx[o + 6] = a + 1; idx[o + 7] = a + 2; idx[o + 8] = a + 5; idx[o + 9] = a + 1; idx[o + 10] = a + 5; idx[o + 11] = a + 4;
    }
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.setDrawRange(0, 0);
    this.ribbon = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, opacity: 0.75, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    }));
    this.ribbon.frustumCulled = false; this.ribbon.renderOrder = 998; this.ribbon.visible = false;
    // direction chevrons (flat, pointing +Z, oriented along the downhill tangent)
    const cg = new THREE.BufferGeometry();
    const A = [0, 0.7], B = [0.9, -0.1], C = [0.9, -0.55], D = [0, 0.15], E = [-0.9, -0.55], F = [-0.9, -0.1];
    const tri = [A, B, C, A, C, D, A, D, E, A, E, F];
    cg.setAttribute('position', new THREE.Float32BufferAttribute(tri.flatMap((p) => [p[0], 0, p[1]]), 3));
    this.chev = new THREE.InstancedMesh(cg, new THREE.MeshBasicMaterial({
      color: '#ffffff', transparent: true, opacity: 0.92, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
    }), MAX_CHEV);
    this.chev.frustumCulled = false; this.chev.count = 0; this.chev.renderOrder = 999; this.chev.visible = false;
    // connection status rings on the start / end of the preview
    const stGeo = new THREE.RingGeometry(2.3, 3.3, 32); stGeo.rotateX(-Math.PI / 2);
    this.endRings = [0, 1].map(() => {
      const m = new THREE.Mesh(stGeo, basic('#3f9a68', { opacity: 0.95 }));
      m.renderOrder = 1001; m.visible = false;
      return m;
    });
    this.group.add(this.ribbon, this.chev, this.ghost, this.snapRing, this.dots, ...this.endRings);

    // ---- DOM: tooltip + options bar
    const root = g.uiRoot || document.getElementById('ui') || document.body;
    this.tipDot = el('span', { style: { display: 'inline-block', width: '12px', height: '12px', borderRadius: '50%', marginRight: '6px', verticalAlign: '-1px', background: '#999' } });
    this.tipHead = el('div', { style: { fontWeight: '800' } });
    this.tipMain = el('div', { style: { fontWeight: '700' } });
    this.tipSub = el('div', { style: { color: 'var(--muted)', fontSize: '12px' } });
    this.tipWall = el('div', { style: { fontSize: '12px', fontWeight: '700' } });   // the striped passage that decides the colour
    this.tipWarn = el('div', { style: { color: 'var(--bad)', fontWeight: '800' } });
    this.tipStart = el('div', { style: { fontWeight: '700', fontSize: '12px' } });
    this.tipEnd = el('div', { style: { fontWeight: '700', fontSize: '12px' } });
    this.tipRev = el('div', { style: { color: 'var(--muted)', fontSize: '11px' } });
    this.tipFinish = el('div', { style: { color: 'var(--accent)', fontWeight: '800', fontSize: '12px' } });
    this.tip = el('div', {
      class: 'piste-tip',
      style: {
        position: 'absolute', left: '0', top: '0', zIndex: '30', pointerEvents: 'none', display: 'none', padding: '7px 10px',
        borderRadius: '12px', background: 'rgba(255,255,255,0.93)', boxShadow: 'var(--shadow)', fontSize: '13px', color: 'var(--text)',
        lineHeight: '1.3', whiteSpace: 'nowrap',
      },
    }, [this.tipHead, this.tipMain, this.tipWall, this.tipSub, this.tipStart, this.tipEnd, this.tipRev, this.tipWarn, this.tipFinish]);
    this.tipHead.prepend(this.tipDot);
    this.tipHeadText = document.createTextNode('');
    this.tipHead.append(this.tipHeadText);

    // phones (style.css): one line, a tap shows it whole; hidden once the first point is placed
    this.hintEl = el('div', { class: 'pc-hint', style: { fontSize: '12px', fontWeight: '700', color: 'var(--muted)', textAlign: 'center', maxWidth: '620px' }, onclick: () => this.hintEl.classList.toggle('pc-open') });
    this.ruleEl = el('div', { class: 'pc-rule' });
    this.widthLabel = el('span', { style: { fontWeight: '800', fontSize: '13px', minWidth: '84px' } });
    this.widthSeg = seg(PRESETS.map((w) => ({ id: w, label: String(w) })), this.width, (w) => { this._setWidth(w); document.activeElement?.blur?.(); });
    this.widthSeg.classList.add('pc-width');
    // one "Défaire" button: removes the last placed point while drawing, otherwise undoes the last construction
    this.btnUndo = el('button', { class: 'btn', type: 'button', 'data-undo': '1', onclick: (e) => { e.stopPropagation(); ensureUndo(g).undo(); } });
    this._offUndo = g.events.on('undo:changed', () => this._syncUndo());
    this.btnFinish = el('button', { class: 'btn btn-primary', type: 'button', onclick: () => this._finish() });
    this.btnCancel = el('button', { class: 'btn', type: 'button', onclick: () => this._cancel() });
    const row = el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' } },
      [this.widthLabel, this.widthSeg, this.btnUndo, this.btnFinish, this.btnCancel]);
    this.bar = el('div', {
      class: 'panel piste-bar',
      style: {
        position: 'absolute', left: '50%', bottom: '88px', transform: 'translateX(-50%)', zIndex: '25', pointerEvents: 'auto',
        display: 'none', flexDirection: 'column', gap: '6px', alignItems: 'center', padding: '8px 12px',
        maxWidth: 'calc(100vw - 16px)',
      },
    }, [this.hintEl, this.ruleEl, row]);
    // floating status labels on the start / end of the preview (positioned every frame in update)
    this.endTags = [0, 1].map(() => el('div', { class: 'pc-tag', style: { display: 'none' } }));
    root.append(this.bar, this.tip, ...this.endTags);

    const steps = new WheelSteps(50);
    this._onWheel = (e) => {
      if (!e.shiftKey || !this._active) return;
      if (e.target !== g.renderer.domElement) return;
      e.preventDefault(); e.stopPropagation();
      const n = steps.push(e);
      if (n) this._stepWidth(n < 0 ? 1 : -1);
    };
    this._built = true;
  }

  _applyTexts() {
    if (!this._built) return;
    const edit = this.editId != null;
    this.widthLabel.textContent = `${t('piste.width')} : ${dispM(this.width)} m`;
    [...this.widthSeg.children].forEach((b, i) => { b.textContent = t(`piste.width.${PRESETS[i]}`); b.title = `${dispM(PRESETS[i])} m`; });
    this.ruleEl.textContent = t('piste.rule', { r: dispM(WALK_LINK_RADIUS), home: dispM(HOME_WALK_RADIUS) });
    this._syncUndo();
    this.btnFinish.textContent = edit ? t('piste.apply') : t('piste.finish');
    this.btnCancel.textContent = t('piste.cancel');
    this._applyHint();
  }

  _applyHint() {
    let key;
    if (this.editId != null) key = this.handle >= 0 ? 'piste.hint.editDrop' : 'piste.hint.edit';
    else if (this.points.length === 0) key = this.game.state.pistes.length === 0 ? 'piste.hint.first' : 'piste.hint.start';
    else key = 'piste.hint.next';
    this.hintEl.textContent = t(key);
    this.hintEl.classList.toggle('pc-later', this.editId == null && this.points.length > 0);
  }

  /** next / previous width preset (keys [ ], Shift+wheel) */
  _stepWidth(dir) {
    const w = this.width;
    const next = dir > 0 ? PRESETS.find((p) => p > w) : [...PRESETS].reverse().find((p) => p < w);
    if (next != null) this._setWidth(next);
  }

  _setWidth(w) {
    this.width = clamp(Math.round(w), PISTE.WIDTH_MIN, PISTE.WIDTH_MAX);
    this.widthSeg.setValue(this.width);
    this.widthLabel.textContent = `${t('piste.width')} : ${dispM(this.width)} m`;
    if (this.editId != null) this.dirty = true;
    this._refresh();
  }

  // ------------------------------------------------------------------ input
  onPointerMove(hit, ev) {
    if (!this._active) return;
    this._ev = ev;
    if (!hit) { this._cursorPt = null; this._refresh(); return; }
    this._cursorPt = this.game.pistes.snapPoint(hit.x, hit.z, this.editId != null ? this.editId : undefined);
    this._refresh();
  }

  onPointerDown(hit, ev) {
    if (!this._active) return;
    this._ev = ev;
    if (ev.button === 2) { this._rightClick(); return; }
    if (!hit) return;
    const sn = this.game.pistes.snapPoint(hit.x, hit.z, this.editId != null ? this.editId : undefined);
    this._cursorPt = sn;
    if (this.editId != null) this._editClick(hit, sn);
    else this._drawClick(sn, ev);
  }

  onPointerUp() {}

  onKey(ev) {
    if (!this._active) return false;
    const edit = this.editId != null;
    switch (ev.key) {
      case 'Escape':
        if (edit) {
          if (this.dirty || this.handle >= 0) { this._revert(); return true; }
          return false; // let the manager return to the select tool
        }
        if (this.points.length > 0) { this.points = []; this._dotsDirty = true; this._applyHint(); this._refresh(); return true; }
        return false;
      case 'Enter':
        this._finish();
        return true;
      case 'Backspace':
      case 'Delete':
        ev.preventDefault?.();
        if (edit) this._deleteHandle(); else this._undo();
        return true;
      case '[':
        this._stepWidth(-1); return true;
      case ']':
        this._stepWidth(1); return true;
      default:
        return false;
    }
  }

  /**
   * Undo hook called by game.undo.undo() (Ctrl+Z, toolbar / panel "Défaire") before it undoes a construction.
   * @returns {boolean} true when the tool consumed it (a point was removed / an edit reverted)
   */
  onUndo() {
    if (!this._active) return false;
    if (this.editId != null) {
      if (this.handle >= 0) { this.handle = -1; this._dotsDirty = true; this._applyHint(); this._refresh(); return true; }
      if (this.dirty) { this._revert(); return true; }
      return false;
    }
    if (this.points.length === 0) return false;
    this._undo();
    this.game.events.emit('sfx', { name: 'click' });
    return true;
  }

  /** "Défaire" button label / state */
  _syncUndo() {
    if (!this._built) return;
    const drawing = this.editId != null ? (this.dirty || this.handle >= 0) : this.points.length > 0;
    const u = this.game.undo;
    const left = u ? u.secondsLeft() : 0;
    const can = drawing || left > 0;
    this.btnUndo.textContent = `↶ ${t('panel.undo')}`;
    this.btnUndo.disabled = !can;
    this.btnUndo.style.opacity = can ? '' : '0.45';
    this.btnUndo.title = drawing ? t('piste.undoHint') : left > 0 ? t('panel.undo.hint', { s: left }) : t('panel.undo.none');
  }

  update(dt) {
    if (!this._active) return;
    this._undoAcc += dt;
    if (this._undoAcc >= 0.5) { this._undoAcc = 0; this._syncUndo(); }
    this._placeEndTags();
    const c = this.game.camera.position;
    const sig = c.x + c.y * 3.1 + c.z * 7.3;
    if (this._dotsDirty || sig !== this._camSig) {
      this._camSig = sig;
      this._layoutDots();
    }
    // keep the helper rings at a constant on-screen size
    if (this.ghost.visible) this._scaleAt(this.ghost, 0.012, 0.9, 5);
    if (this.snapRing.visible) this._scaleAt(this.snapRing, 0.006, 0.9, 3);
    for (const r of this.endRings) if (r.visible) this._scaleAt(r, 0.006, 0.9, 3.5);
  }

  // ------------------------------------------------------------------ draw mode
  _drawClick(sn, ev) {
    const g = this.game;
    const now = performance.now();
    const lc = this._lastClick;
    const dbl = now - lc.t < DOUBLE_CLICK_MS && Math.hypot(ev.clientX - lc.x, ev.clientY - lc.y) < 10;
    lc.t = now; lc.x = ev.clientX; lc.y = ev.clientY;
    if (now < this._swallowUntil) { this._swallowUntil = 0; return; }   // 2nd click of a double-click that already finished
    if (dbl && this.points.length >= 2) { this._finish(); lc.t = 0; return; }
    const last = this.points[this.points.length - 1];
    if (last && Math.hypot(sn.x - last.x, sn.z - last.z) < 3) return;
    if (this.points.length >= MAX_DOTS) return;
    this.points.push({ x: sn.x, z: sn.z });
    if (this.points.length === 1) this._firstSnap = sn.kind ? { kind: sn.kind, ref: sn.ref } : null;
    g.events.emit('sfx', { name: 'click' });
    this._dotsDirty = true;
    this._applyHint();
    // a click that snaps onto the network (station, piste, village) ends the piste right there
    if (this._autoFinishes(sn)) {
      const before = g.state.pistes.length;
      this._finish();
      if (g.state.pistes.length > before) { this._swallowUntil = now + DOUBLE_CLICK_MS; return; }
    }
    this._refresh();
  }

  /** true when the just-placed point snapped onto something else than the first point and the piste is valid */
  _autoFinishes(sn) {
    if (this.editId != null || !sn || !sn.kind || this.points.length < 2) return false;
    const f = this._firstSnap;
    if (f && f.kind === sn.kind && f.ref === sn.ref) return false;
    const res = this.game.pistes.preview(this.points, this.width);
    return !!(res && res.valid);
  }

  _undo() {
    if (this.editId != null) return;
    if (this.points.length === 0) return;
    this.points.pop();
    if (this.points.length === 0) this._firstSnap = null;
    this._dotsDirty = true;
    this._applyHint();
    this._refresh();
  }

  _rightClick() {
    if (this.editId != null) {
      if (this.handle >= 0) { this.handle = -1; this._dotsDirty = true; this._applyHint(); this._refresh(); }
      return;
    }
    if (this.points.length >= 2) this._finish();
    else if (this.points.length === 1) this._undo();
  }

  // ------------------------------------------------------------------ edit mode
  _editClick(hit, sn) {
    const g = this.game;
    if (this.handle < 0) {
      const cam = g.camera.position;
      const dist = Math.hypot(cam.x - hit.x, cam.y - hit.y, cam.z - hit.z);
      const r = clamp(dist * 0.03, 6, 30);
      let bi = -1, bd = r;
      for (let i = 0; i < this.points.length; i++) {
        const d = Math.hypot(this.points[i].x - hit.x, this.points[i].z - hit.z);
        if (d < bd) { bd = d; bi = i; }
      }
      if (bi >= 0) {
        this.handle = bi;
      } else {
        // click on the path itself: insert a new handle in the closest segment
        let si = -1, sd = Math.max(this.width / 2, 10);
        for (let i = 0; i < this.points.length - 1; i++) {
          const d = distToSeg(hit.x, hit.z, this.points[i], this.points[i + 1]);
          if (d < sd) { sd = d; si = i; }
        }
        if (si < 0 || this.points.length >= MAX_DOTS) return;
        this.points.splice(si + 1, 0, { x: hit.x, z: hit.z });
        this.handle = si + 1;
        this.dirty = true;
      }
      g.events.emit('sfx', { name: 'click' });
    } else {
      this.points[this.handle] = { x: sn.x, z: sn.z };
      this.handle = -1;
      this.dirty = true;
      g.events.emit('sfx', { name: 'click' });
    }
    this._dotsDirty = true;
    this._applyHint();
    this._refresh();
  }

  _deleteHandle() {
    if (this.handle < 0 || this.points.length <= 2) return;
    this.points.splice(this.handle, 1);
    this.handle = -1;
    this.dirty = true;
    this._dotsDirty = true;
    this._applyHint();
    this._refresh();
  }

  _revert() {
    if (!this._orig) return;
    this.points = this._orig.points.map((q) => ({ x: q.x, z: q.z }));
    this.width = this._orig.width;
    this.widthSeg.setValue(this.width);
    this.handle = -1;
    this.dirty = false;
    this._dotsDirty = true;
    this._applyTexts();
    this._refresh();
  }

  // ------------------------------------------------------------------ finish / cancel
  _finish() {
    const g = this.game;
    if (this.editId != null) {
      if (!this.dirty && this.handle < 0) { this._exitToSelect(); return; }
      if (g.pistes.update(this.editId, { points: this.points, width: this.width })) this._exitToSelect();
      return;
    }
    if (this.points.length < 2) {
      g.events.emit('toast', { text: t('piste.invalid.needPoints'), kind: 'bad' });
      g.events.emit('sfx', { name: 'error' });
      return;
    }
    const id = g.pistes.create(this.points, this.width);
    if (id != null) {
      this.points = [];
      this._dotsDirty = true;
      this._applyHint();
      this._refresh();
    }
  }

  _cancel() {
    if (this.editId != null) { this._exitToSelect(); return; }
    if (this.points.length > 0) {
      this.points = []; this._dotsDirty = true; this._applyHint(); this._refresh();
    } else {
      this.game.tools.activate('select');
    }
  }

  _exitToSelect() {
    const id = this.editId;
    this._exitEmitted = true;
    this.game.tools.activate('select');
    if (id != null && this.game.state.pistes.some((p) => p.id === id)) this.game.events.emit('select', { kind: 'piste', id });
  }

  // ------------------------------------------------------------------ preview / feedback
  /** candidate control points for the preview (placed points + cursor, or edited points with the held handle at the cursor) */
  _candidate() {
    const cur = this._cursorPt;
    const pts = this.points.slice();
    this._dotCount = pts.length;
    if (this.editId != null) {
      if (this.handle >= 0 && cur) pts[this.handle] = { x: cur.x, z: cur.z };
    } else if (cur) {
      const last = pts[pts.length - 1];
      if (pts.length > 0 && (!last || Math.hypot(cur.x - last.x, cur.z - last.z) > 3)) pts.push({ x: cur.x, z: cur.z });
    }
    return pts;
  }

  _refresh() {
    if (!this._active) return;
    const g = this.game, T = g.terrain;
    const cur = this._cursorPt;
    // ghost + snap highlight
    if (cur) {
      this.ghost.visible = true;
      this.ghost.position.set(cur.x, T.heightAt(cur.x, cur.z) + 0.6, cur.z);
      if (cur.kind) {
        this.snapRing.visible = true;
        this.snapRing.position.set(cur.x, T.heightAt(cur.x, cur.z) + 0.6, cur.z);
        this.snapRing.material.color.set(SNAP_COLORS[cur.kind] || '#6c8cff');
      } else this.snapRing.visible = false;
    } else { this.ghost.visible = false; this.snapRing.visible = false; }

    // magnet: highlight the network marker under the snapped cursor
    const mk = g.networkMarkers;
    if (mk) mk.setHover(cur && cur.kind ? mk.markerKey(cur.kind, cur.ref) : null);

    const pts = this._candidate();
    let res = null;
    if (pts.length >= 2) {
      res = this.editId != null ? g.pistes.previewEdit(this.editId, pts, this.width) : g.pistes.preview(pts, this.width);
      this._drawRibbon(res);
      this._drawChevrons(res);
    } else {
      this.ribbon.visible = false;
      this.chev.visible = false;
    }
    this._lastRes = res;
    const rev = !!(res && res.reversed);
    if (rev !== this._prevRev) { this._prevRev = rev; this._dotsDirty = true; }
    if (this.editId != null) this._dotsDirty = true;
    this._updateEnds(res);
    this._updateTip(res, pts);
    this._syncUndo();
  }

  // ------------------------------------------------------------------ connection status of both ends
  _hideEnds() {
    if (!this._built) return;
    this._ends = [null, null];
    this._linkKey = '';
    for (const r of this.endRings) r.visible = false;
    for (const tag of this.endTags) tag.style.display = 'none';
  }

  /** evaluates the connection rule at the start (top) and end (bottom) of the preview; cached on positions + graph */
  _updateEnds(res) {
    const g = this.game;
    if (!res || !(res.n >= 2)) { this._hideEnds(); g.networkMarkers?.setPreviewLinks?.(null); return; }
    const P = res.polyline, k = (res.n - 1) * 3;
    const sx = P[0], sz = P[2], ex = P[k], ez = P[k + 2];
    const key = `${Math.round(sx * 2)},${Math.round(sz * 2)},${Math.round(ex * 2)},${Math.round(ez * 2)},${g.graph?.version ?? 0},${g.state.lifts.length},${g.state.pistes.length}`;
    if (key !== this._linkKey) {
      this._linkKey = key;
      const ign = this.editId != null ? this.editId : undefined;
      const s = linkStatus(g, 'start', sx, sz, { ignorePiste: ign, y: P[1] });
      const e = linkStatus(g, 'end', ex, ez, { ignorePiste: ign, y: P[k + 1] });
      s.x = sx; s.z = sz; s.y = P[1]; e.x = ex; e.z = ez; e.y = P[k + 1];
      this._ends = [s, e];
      g.networkMarkers?.setPreviewLinks?.([s.path, e.path].filter(Boolean));
    }
    const T = g.terrain;
    this._ends.forEach((st, i) => {
      const ring = this.endRings[i], tag = this.endTags[i];
      ring.visible = true;
      ring.position.set(st.x, T.heightAt(st.x, st.z) + 0.7, st.z);
      ring.material.color.set(LEVEL_COLORS[st.level]);
      if (tag.textContent !== st.text) tag.textContent = st.text;
      const cls = `pc-tag pc-${st.level}`;
      if (tag.className !== cls) tag.className = cls;
    });
    this._placeEndTags();
  }

  /** screen-space position of the two status labels (above their point) */
  _placeEndTags() {
    if (!this._built) return;
    const g = this.game, cam = g.camera, dom = g.renderer.domElement;
    const W = dom.clientWidth, H = dom.clientHeight;
    const v = this._v;
    for (let i = 0; i < 2; i++) {
      const st = this._ends[i], tag = this.endTags[i];
      if (!st) { if (tag.style.display !== 'none') tag.style.display = 'none'; continue; }
      v.set(st.x, g.terrain.heightAt(st.x, st.z) + 2, st.z).project(cam);
      const show = v.z < 1 && v.z > -1 && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.05;
      if (show) {
        const px = Math.round((v.x * 0.5 + 0.5) * W), py = Math.round((-v.y * 0.5 + 0.5) * H);
        tag.style.transform = `translate(${px}px, ${py}px) translate(-50%, calc(-100% - 16px))`;   // above: the cursor tooltip sits below-right
      }
      const disp = show ? '' : 'none';
      if (tag.style.display !== disp) tag.style.display = disp;
    }
  }

  _drawRibbon(res) {
    const T = this.game.terrain;
    const n = Math.min(res.n, MAX_ROWS);
    if (n < 2) { this.ribbon.visible = false; return; }
    const geo = this.ribbon.geometry;
    const pos = geo.attributes.position.array, col = geo.attributes.color.array;
    const P = res.polyline, hw = res.halfWidth;   // full real width: the preview matches the built ribbon
    const allBad = res.reason === 'piste.invalid.outside' || res.reason === 'piste.invalid.home';
    // the wall (the sustained passage that decides the colour, pistes.analyzePolyline) is striped light / dark every
    // 4 m so the player sees what to go around; not on green pistes (nothing to avoid)
    const wall = res.difficulty > 0 && res.wall ? res.wall : null;
    const lit = this._litC || (this._litC = new THREE.Color()), white = this._whiteC || (this._whiteC = new THREE.Color('#ffffff'));
    for (let i = 0; i < n; i++) {
      const i0 = Math.max(0, i - 1), i1 = Math.min(n - 1, i + 1);
      let tx = P[i1 * 3] - P[i0 * 3], tz = P[i1 * 3 + 2] - P[i0 * 3 + 2];
      const l = Math.hypot(tx, tz) || 1;
      tx /= l; tz /= l;
      const nx = tz * hw, nz = -tx * hw;
      const cx = P[i * 3], cz = P[i * 3 + 2];
      const o = i * 9;
      pos[o] = cx + nx; pos[o + 1] = T.heightAt(cx + nx, cz + nz) + 0.55; pos[o + 2] = cz + nz;
      pos[o + 3] = cx; pos[o + 4] = T.heightAt(cx, cz) + 0.55; pos[o + 5] = cz;
      pos[o + 6] = cx - nx; pos[o + 7] = T.heightAt(cx - nx, cz - nz) + 0.55; pos[o + 8] = cz - nz;
      const k = Math.min(i, res.n - 2);
      const bad = allBad || res.segmentInvalid[k] === 1;
      let c = bad ? RED : this._diffColor(res.segmentDifficulties[k]);
      if (!bad && wall && i >= wall.i0 && i <= wall.i1) {   // the whole wall in the piste's colour, striped
        c = this._diffColor(res.difficulty);
        if ((i - wall.i0) & 2) c = lit.copy(c).lerp(white, 0.55);
      }
      for (let v = 0; v < 3; v++) { col[o + v * 3] = c.r; col[o + v * 3 + 1] = c.g; col[o + v * 3 + 2] = c.b; }
    }
    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
    geo.setDrawRange(0, (n - 1) * 12);
    this.ribbon.visible = true;
  }

  /** small chevrons along the (top -> bottom) preview line, pointing downhill */
  _drawChevrons(res) {
    const T = this.game.terrain, P = res.polyline, n = res.n;
    const step = Math.max(2, Math.round(CHEV_SPACING / 2));
    const sc = clamp(res.width * 0.2, 1.7, 4.5);
    let c = 0;
    for (let i = Math.floor(step / 2); i < n - 1 && c < MAX_CHEV; i += step) {
      const i0 = Math.max(0, i - 1), i1 = Math.min(n - 1, i + 1);
      const tx = P[i1 * 3] - P[i0 * 3], tz = P[i1 * 3 + 2] - P[i0 * 3 + 2];
      if (Math.hypot(tx, tz) < 1e-3) continue;
      this._v.set(P[i * 3], T.heightAt(P[i * 3], P[i * 3 + 2]) + 0.9, P[i * 3 + 2]);
      this._q.setFromAxisAngle(this._up, Math.atan2(tx, tz));
      this._s.set(sc, 1, sc);
      this._m4.compose(this._v, this._q, this._s);
      this.chev.setMatrixAt(c++, this._m4);
    }
    this.chev.count = c;
    this.chev.instanceMatrix.needsUpdate = true;
    this.chev.visible = c > 0;
  }

  _diffColor(d) {
    if (!this._dcol) this._dcol = DIFF_COLORS.map((c) => new THREE.Color(c));
    // the "black" run would be invisible on dark terrain: lighten it a little for the overlay
    return this._dcol[d | 0] || this._dcol[0];
  }

  /** the new piste previewed when the player cannot pay it (src/ui/goal.js FundingCard) */
  fundingTarget() {
    const res = this._lastRes;
    if (this.editId != null || !res || !res.valid) return null;
    const cost = res.cost + (res.landCost || 0);
    if (this.game.economy.canAfford(cost)) return null;
    return { tool: 'piste', type: null, name: t('goal.piste', { len: fmtMeters(res.length) }), cost };
  }

  _updateTip(res, pts) {
    const g = this.game;
    const ev = this._ev;
    const cur = this._cursorPt;
    if (!ev || (!cur && !res)) { this.tip.style.display = 'none'; return; }
    const edit = this.editId != null;
    let head = '', main = '', sub = '', warn = '', wall = '', dot = '#9aa1b3', links = null;
    if (!res) {
      if (cur && cur.kind) head = t(`piste.snap.${cur.kind}`);
      else head = edit ? t('piste.tool.editTitle') : t('piste.tip.start');
      sub = t('piste.tip.width', { w: dispM(this.width) });
      if (cur && g.terrain) sub += ` · ${fmtAlt(g.terrain.heightAt(cur.x, cur.z))}`;
    } else {
      dot = DIFF_COLORS[res.difficulty] || dot;
      head = t(`piste.diff.${res.difficulty}`);
      if (cur && cur.kind) head += ` · ${t(`piste.snap.${cur.kind}`)}`;
      const land = res.landCost || 0; // land not owned yet, bought with the piste (src/sim/zones.js)
      const afford = g.economy.canAfford(res.cost + land);
      main = `${fmtMeters(res.length)} · ${edit ? `${t('piste.tip.costDelta')} ` : ''}${fmtMoney(res.cost + land)}`;
      if (land > 0) main += ` (${t('zones.tip.land', { price: fmtMoney(land) })})`;
      this.tipMain.style.color = afford ? 'var(--text)' : 'var(--bad)';
      const parts = [t('piste.tip.width', { w: dispM(this.width) })];
      const P = res.polyline;
      if (P && P.length >= 6) {
        let lo = Infinity, hi = -Infinity;
        for (let i = 1; i < P.length; i += 3) { if (P[i] < lo) lo = P[i]; if (P[i] > hi) hi = P[i]; }
        parts.unshift(fmtAltRange(hi, lo));
      }
      if (res.trees > 0) parts.push(t('piste.tip.trees', { n: res.trees }));
      // running cost: grooming is paid per m2 every week (a long or wide piste costs more to run, as to build)
      if (res.area > 0) parts.push(t('piste.tip.groom', { cost: fmtMoney(res.area * PISTE.GROOM_COST_PER_M2) }));
      if (res.difficulty > 0 && res.wall) wall = t('piste.tip.wall', { pct: Math.round(res.wall.slope * 100), len: fmtMeters(PISTE.WALL_LEN) });
      sub = parts.join(' · ');
      if (!res.valid && res.reason) warn = t(res.reason, res.reasonParams || undefined);
      else if (res.valid && !afford && !edit) { const f = g.economy.funding(res.cost + land); if (f) warn = gapText(f); }   // "missing 77 k€ · ~6 weeks"
      // the connection status of both ends is shown on the map (rings + labels): only the reversal note here
      links = { s: null, e: null, rev: res.reversed };
    }
    const fin = !edit && res && res.valid && cur && cur.kind && pts.length >= 2 && this.points.length >= 1
      && !(this._firstSnap && this._firstSnap.kind === cur.kind && this._firstSnap.ref === cur.ref);
    this.tipFinish.textContent = fin ? t('piste.tip.autoFinish') : '';
    this.tipFinish.style.display = fin ? '' : 'none';
    this.tipDot.style.background = dot;
    this.tipHeadText.nodeValue = head;
    this.tipMain.textContent = main;
    this.tipMain.style.display = main ? '' : 'none';
    if (!main) this.tipMain.style.color = 'var(--text)';
    this.tipSub.textContent = sub;
    this.tipWall.textContent = wall;
    this.tipWall.style.display = wall ? '' : 'none';
    const setLink = (node, info) => {
      node.textContent = info ? info.text : '';
      node.style.color = info ? (info.ok ? 'var(--good)' : '#d98a1f') : '';
      node.style.display = info ? '' : 'none';
    };
    setLink(this.tipStart, links && links.s);
    setLink(this.tipEnd, links && links.e);
    this.tipRev.textContent = links && links.rev ? t('piste.tip.reversed') : '';
    this.tipRev.style.display = links && links.rev ? '' : 'none';
    this.tipWarn.textContent = warn;
    this.tipWarn.style.display = warn ? '' : 'none';
    // beside the pointer, kept inside the screen (it was clipped at the right edge): measured once shown
    this.tip.style.transform = 'none';
    this.tip.style.display = 'block';
    const z = uiZoom(), w = this.tip.offsetWidth * z, h = this.tip.offsetHeight * z;   // screen px (GUI scale)
    let x = ev.clientX + 18, y = ev.clientY + 18;
    if (x + w > window.innerWidth - 8) x = ev.clientX - w - 18;
    if (y + h > window.innerHeight - 8) y = ev.clientY - h - 18;
    x = Math.min(Math.max(8, x), Math.max(8, window.innerWidth - w - 8));
    y = Math.min(Math.max(8, y), Math.max(8, window.innerHeight - h - 8));
    this.tip.style.left = `${uiPx(x)}px`;   // #ui px (GUI scale)
    this.tip.style.top = `${uiPx(y)}px`;
  }

  // ------------------------------------------------------------------ 3D helpers
  _scaleAt(obj, k, lo, hi) {
    const c = this.game.camera.position, p = obj.position;
    const d = Math.hypot(c.x - p.x, c.y - p.y, c.z - p.z);
    const s = clamp(d * k, lo, hi);
    obj.scale.set(s, s, s);
  }

  _layoutDots() {
    this._dotsDirty = false;
    const T = this.game.terrain, cam = this.game.camera.position;
    const edit = this.editId != null;
    const pts = this.points;
    const cur = this._cursorPt;
    const n = Math.min(pts.length, MAX_DOTS);
    for (let i = 0; i < n; i++) {
      let x = pts[i].x, z = pts[i].z;
      if (edit && i === this.handle && cur) { x = cur.x; z = cur.z; }
      const y = T.heightAt(x, z) + 1.0;
      const d = Math.hypot(cam.x - x, cam.y - y, cam.z - z);
      const s = clamp(d * 0.011, 0.9, 5) * (edit ? 1.25 : 1);
      this._v.set(x, y, z); this._s.set(s, s, s);
      this._m4.compose(this._v, this._q.identity(), this._s);
      this.dots.setMatrixAt(i, this._m4);
      let color;
      if (edit) color = i === this.handle ? '#ffb84a' : '#6c8cff';
      else if (i === 0 && pts.length >= 1) color = this._prevRev ? '#e0605e' : '#4fae7b';   // top (green) / bottom (red) end of the trace
      else color = '#ffffff';
      this.dots.setColorAt(i, this._c.set(color));
    }
    this.dots.count = n;
    this.dots.instanceMatrix.needsUpdate = true;
    if (this.dots.instanceColor) this.dots.instanceColor.needsUpdate = true;
  }
}

function distToSeg(x, z, a, b) {
  const dx = b.x - a.x, dz = b.z - a.z;
  const l2 = dx * dx + dz * dz;
  let tt = l2 > 1e-9 ? ((x - a.x) * dx + (z - a.z) * dz) / l2 : 0;
  tt = tt < 0 ? 0 : tt > 1 ? 1 : tt;
  return Math.hypot(x - (a.x + dx * tt), z - (a.z + dz * tt));
}
