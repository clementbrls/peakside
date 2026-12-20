// Lift tool: click a first station, preview the line live (ghost stations, cable, pylons, tooltip), click again to build.
// The lower point becomes the bottom station automatically. Right-click / Esc cancels the current placement.
// Beyond the max length the line is clamped (the part past the max is drawn dashed red, a click builds the clamped lift).
// When the terrain / rock refuses the line, the failing spot is shown (red ring + pole + red cable section).
// Touch: first tap = station, second tap = candidate (shows a "Build" button), tap the candidate again or press Build.
// Keyboard: Enter builds to the candidate / the point under the mouse (edit mode: applies the move); Esc cancels.
import * as THREE from 'three';
import { LIFTS, PISTE, BUILDINGS, TRAVEL, LIFT_TREE_CORRIDOR, liftUpkeep, liftFleetFactor, liftFlow } from '../../config/balance.js';
import { el, fmtMoney, fmtNumber } from '../../ui/dom.js';
import { fmtAlt, fmtAltRange } from '../../ui/kit.js';

// approximate station footprints (m): width across the line, length along it (src/entities/lifts.js GEO)
const STATION_W = { carpet: 3, tbar: 6, chair2: 9, chair4: 11, chair6: 13, gondola: 11 };
const STATION_L = { carpet: 3, tbar: 4, chair2: 7, chair4: 9, chair6: 10, gondola: 13 };
import { t, onLangChange } from '../../core/i18n.js';
import { gapText } from '../../ui/goal.js';
import { linkStatus } from '../../entities/networkMarkers.js';
import { createUndoButton } from '../../core/undo.js';
import { dispM } from '../../world/altitude.js';
import { uiPx, uiZoom } from '../../ui/uiScale.js';

const COL_OK = 0x4fae7b, COL_BAD = 0xe0605e, COL_NEUTRAL = 0x6c8cff, COL_WARN = 0xf0a04a;
// ghost station boxes: [length along line, height, width]
const GHOST = {
  carpet: [2, 1.2, 2.6], tbar: [3.6, 4.5, 5.2], chair2: [7, 8, 8.6], chair4: [9, 9.5, 10.8], chair6: [10, 10, 12.4], gondola: [13, 13, 10.6],
};
const CABLE_CAP = 900, STICK_CAP = 400, RED_CAP = 200;

function g_activate(game) { game.tools.activate('select'); }

export class LiftTool {
  constructor(game) {
    this.game = game;
    this.cursor = 'crosshair';
    this.type = 'chair2';
    this.a = null;        // first clicked point {x,z}
    this.cand = null;     // touch candidate second point
    this.prev = null;     // last preview {res, bottom, top}
    this._lastEval = 0;
    this._lastEv = null;
    this.ghost = null;
    this.bar = null;
    this.tip = null;
    this._offLang = null;
    this.editId = null;   // edit mode: id of the lift whose stations are being moved
    this.pts = null;      // edit mode: [{x,z},{x,z}] current station spots
    this.held = -1;       // edit mode: index of the picked-up station handle
  }

  // ------------------------------------------------------------------ lifecycle
  activate(opts) {
    this.editId = null; this.pts = null; this.held = -1;
    if (opts && opts.editId != null) {
      const rec = (this.game.state.lifts || []).find((l) => l.id === opts.editId);
      if (rec) { this.editId = rec.id; this.type = rec.type; this.pts = [{ x: rec.a.x, z: rec.a.z }, { x: rec.b.x, z: rec.b.z }]; }
    }
    if (this.editId == null && opts && LIFTS[opts.type]) this.type = opts.type;
    this.a = null; this.cand = null; this.prev = null;
    this._buildGhost();
    this._buildBar();
    this._buildTip();
    this._offLang = onLangChange(() => { this._refreshBar(); this._refreshTip(); });
    this._refreshBar();
    this._refreshTip();
    if (this.editId != null) this._evaluateEdit();
  }

  deactivate() {
    const editId = this.editId;
    this.editId = null; this.pts = null; this.held = -1;
    if (editId != null && (this.game.state.lifts || []).some((l) => l.id === editId)) this.game.events.emit('select', { kind: 'lift', id: editId });
    this.game.networkMarkers?.setFocus?.(null);
    this.a = null; this.cand = null; this.prev = null;
    this._offLang?.(); this._offLang = null;
    this._disposeGhost();
    this.btnUndoGlobal?.dispose?.(); this.btnUndoGlobal = null;
    this.bar?.remove(); this.bar = null;
    this.tip?.remove(); this.tip = null;
  }

  dispose() { this.deactivate(); }

  // ------------------------------------------------------------------ DOM
  _root() { return this.game.uiRoot || document.getElementById('ui') || document.body; }

  _buildBar() {
    this.bar?.remove();
    this.barName = el('div', { style: { fontWeight: '800', fontSize: '14px' } });
    this.barHint = el('div', { style: { fontSize: '12px', color: '#7b86a6', fontWeight: '700', maxWidth: '460px' } });
    this.btnBuild = el('button', { class: 'btn btn-primary', text: t('lift.tool.build'), onclick: () => this._confirmCandidate() });
    this.btnBuild.style.display = 'none';
    this.btnCancel = el('button', { class: 'btn', text: t('ui.cancel'), onclick: () => this._cancelButton() });
    this.btnApply = el('button', { class: 'btn btn-primary', text: t('lift.tool.apply'), onclick: () => this._applyEdit() });
    this.btnApply.style.display = 'none';
    this.btnUndoGlobal?.dispose?.();
    this.btnUndoGlobal = createUndoButton(this.game);
    this.bar = el('div', {
      class: 'lift-bar',
      style: {
        position: 'absolute', left: '50%', bottom: '92px', transform: 'translateX(-50%)', zIndex: '20', pointerEvents: 'auto',
        display: 'flex', alignItems: 'center', gap: '12px', padding: '8px 12px', background: 'rgba(255,255,255,0.88)',
        backdropFilter: 'blur(12px)', border: '1px solid rgba(255,255,255,0.9)', borderRadius: '16px',
        boxShadow: '0 6px 24px rgba(60,80,140,0.18)', maxWidth: 'calc(100vw - 16px)', color: '#2c3556',
      },
    }, [el('div', null, [this.barName, this.barHint]), this.btnBuild, this.btnApply, this.btnUndoGlobal, this.btnCancel]);
    this._root().append(this.bar);
  }

  _refreshBar() {
    if (!this.bar) return;
    const edit = this.editId != null;
    this.btnApply.style.display = edit ? '' : 'none';
    this.btnApply.textContent = t('lift.tool.apply');
    if (edit) {
      const rec = (this.game.state.lifts || []).find((l) => l.id === this.editId);
      this.barName.textContent = `${t('lift.tool.moveTitle')} \u2014 ${rec ? rec.name : ''}`;
      this.barHint.textContent = t(this.held >= 0 ? 'lift.tool.moveDrop' : 'lift.tool.movePick');
      this.btnCancel.textContent = t('ui.cancel');
      return;
    }
    this.barName.textContent = t(`lift.type.${this.type}`);
    const first = !(this.game.state.lifts || []).length;
    this.barHint.textContent = this.a ? t('lift.tool.pickTop') : t(first ? 'lift.tool.hintFirst' : 'lift.tool.pickBottom');
    this.btnBuild.textContent = t('lift.tool.build');
    this.btnCancel.textContent = t('ui.cancel');
    this.btnBuild.style.display = this.cand && this.prev?.res.valid ? '' : 'none';
  }

  _buildTip() {
    this.tip?.remove();
    this.tip = el('div', {
      class: 'lift-tip',
      style: {
        position: 'absolute', left: '0px', top: '0px', zIndex: '25', pointerEvents: 'none', display: 'none',
        padding: '8px 11px', background: 'rgba(255,255,255,0.92)', backdropFilter: 'blur(10px)', borderRadius: '12px',
        boxShadow: '0 6px 20px rgba(60,80,140,0.22)', fontSize: '13px', fontWeight: '700', color: '#2c3556', minWidth: '170px',
      },
    });
    this._root().append(this.tip);
  }

  _row(label, value, color) {
    return el('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '14px' } }, [
      el('span', { style: { color: '#7b86a6' }, text: label }),
      el('span', { style: color ? { color } : null, text: value }),
    ]);
  }

  _fmtTime(sec) {
    const m = Math.floor(sec / 60), r = Math.round(sec - m * 60);
    return m > 0 ? `${m} min ${String(r).padStart(2, '0')} s` : `${r} s`;
  }

  _note(text, ok) {
    return el('div', { style: { color: ok ? '#3f9a68' : '#d98a1f', fontSize: '12px', marginTop: '2px', maxWidth: '300px', whiteSpace: 'normal' }, text });
  }

  /** the new lift previewed when the player cannot pay it (src/ui/goal.js FundingCard: gap, loan, "save for this") */
  fundingTarget() {
    const r = this.prev?.res;
    if (this.editId != null || !this.a || !r || !r.valid || r.affordable !== false) return null;
    return { tool: 'lift', type: this.type, cost: r.cost + (r.landCost || 0) };
  }

  _refreshTip() {
    if (!this.tip) return;
    const def = LIFTS[this.type];
    const g = this.game;
    const rows = [el('div', { style: { fontWeight: '800', marginBottom: '3px' }, text: t(`lift.type.${this.type}`) })];
    const thr = Math.round(liftFlow(this.type) * 60);
    const capacity = this._row(t('lift.tip.capacity'), t('lift.tip.throughput', { n: thr }));
    const r = this.prev?.res;
    if ((!this.a && this.editId == null) || !r) {
      this._focusCursor();
      const cp = this.a || this._curPt;
      if (cp && g.terrain) rows.push(this._row(t('building.tip.altitude'), fmtAlt(g.terrain.heightAt(cp.x, cp.z))));
      rows.push(capacity);
      rows.push(this._row(t('lift.tip.limits'), t('lift.tip.limitsVal', { len: dispM(def.maxLen), rise: dispM(def.maxRise) })));
      rows.push(el('div', { style: { color: '#7b86a6', marginTop: '3px' }, text: t(this.editId != null ? 'lift.tool.movePick' : this.a ? 'lift.tool.pickTop' : 'lift.tool.pickBottom') }));
    } else {
      const clamped = this.prev.clamped;
      // past the max, show the line to the cursor (what the player asks for), in orange; a click builds the clamped lift
      const near = (v, m) => (v > m * 0.9 ? '#d98a1f' : null);
      let ay = r.ay, by = r.by, len = r.length, rise = r.rise;
      const over = clamped && this.prev.over;
      if (over) {
        const h0 = g.terrain.heightAt(over.from.x, over.from.z), h1 = g.terrain.heightAt(over.to.x, over.to.z);
        ay = Math.min(h0, h1); by = Math.max(h0, h1); rise = by - ay;
        len = Math.max(r.length, Math.hypot(over.to.x - over.from.x, over.to.z - over.from.z, h1 - h0));
      }
      rows.push(this._row(t('building.tip.altitude'), fmtAltRange(ay, by)));
      rows.push(this._row(t('lift.tip.length'), `${dispM(len)} / ${dispM(def.maxLen)} m`, near(len, def.maxLen)));
      rows.push(this._row(t('lift.tip.rise'), `${rise >= 0 ? '+' : ''}${dispM(rise)} / ${dispM(def.maxRise)} m`, near(Math.abs(rise), def.maxRise)));
      rows.push(this._row(t('lift.tip.slope'), `${Math.round(r.slope * 100)} %`, r.slope > def.maxSlope ? '#e0605e' : null));
      rows.push(capacity);
      rows.push(this._row(t('lift.tip.rideTime'), this._fmtTime(r.length / (def.speed * TRAVEL.LIFT_SPEED_SCALE))));
      rows.push(this._row(t(this.editId != null ? 'lift.tip.extraCost' : 'lift.tip.cost'), fmtMoney((this.editId != null ? r.extra : r.cost) + (r.landCost || 0)), r.affordable ? null : '#e0605e'));
      if (r.landCost > 0) rows.push(this._row(t('zones.row.land'), fmtMoney(r.landCost)));
      {
        // weekly upkeep of THIS lift (half fixed, half by length: balance.liftUpkeep), with the fleet it would join
        const n = g.state.lifts.length + (this.editId != null ? 0 : 1);
        rows.push(this._row(t('lift.tip.upkeep'), t('lift.tip.upkeepVal', { cost: fmtMoney(liftUpkeep(this.type, r.length) * liftFleetFactor(n)) })));
      }
      if (r.trees > 0) rows.push(this._row(t('lift.tip.trees'), fmtNumber(r.trees)));
      if (r.pylons.length) rows.push(this._row(t('lift.tip.pylons'), String(r.pylons.length)));
      const { bottom, top } = this.prev;
      const lopts = this.editId != null ? { ignoreLift: this.editId } : {};
      // what each station connects to is drawn on the map (NetworkMarkers.setFocus): no sentence here
      const hp = this.editId != null ? (this.held >= 0 ? this.pts?.[this.held] : null) : this._curPt;
      const hotB = !!hp && Math.hypot(hp.x - bottom.x, hp.z - bottom.z) < Math.hypot(hp.x - top.x, hp.z - top.z);
      g.networkMarkers?.setFocus?.([
        { st: linkStatus(g, 'bottom', bottom.x, bottom.z, lopts), x: bottom.x, z: bottom.z, hot: !!hp && hotB },
        { st: linkStatus(g, 'top', top.x, top.z, lopts), x: top.x, z: top.z, hot: !!hp && !hotB },
      ]);
      if (clamped) rows.push(this._note(t('lift.tool.clamped', { max: dispM(def.maxLen), rise: dispM(def.maxRise) }), false));
      if (!r.valid) {
        rows.push(el('div', { style: { color: '#e0605e', marginTop: '3px', maxWidth: '300px', whiteSpace: 'normal' }, text: r.reason }));
        if (r.errAt) rows.push(el('div', { style: { color: '#7b86a6', fontSize: '12px', marginTop: '2px' }, text: t('lift.tool.problemHere') }));
      }
      else if (!r.affordable) {
        const f = this.editId == null ? g.economy?.funding?.(r.cost + (r.landCost || 0)) : null;   // "missing 77 k€ · ~6 weeks"
        rows.push(el('div', { style: { color: '#e0605e', marginTop: '3px', maxWidth: '300px', whiteSpace: 'normal' }, text: f ? gapText(f) : t('lift.reason.cantAfford') }));
      }
    }
    this.tip.replaceChildren(...rows);
  }

  /** before the first station: what a station put on the snapped point would connect to (nothing when free) */
  _focusCursor() {
    const g = this.game, mk = g.networkMarkers;
    const p = this.editId == null && !this.a ? this._curPt : null;
    if (!mk) return;
    if (!p || !p.kind) { mk.setFocus(null); return; }
    const role = p.kind === 'pisteStart' ? 'top' : 'bottom';
    mk.setFocus([{ st: linkStatus(g, role, p.x, p.z), x: p.x, z: p.z, hot: true }]);
  }

  _placeTip(ev) {
    if (!this.tip || !ev) return;
    this.tip.style.display = '';
    const z = uiZoom(), w = (this.tip.offsetWidth || 190) * z, h = (this.tip.offsetHeight || 120) * z;   // screen px (GUI scale)
    let x = ev.clientX + 18, y = ev.clientY + 18;
    if (x + w > window.innerWidth - 8) x = ev.clientX - w - 18;
    if (y + h > window.innerHeight - 8) y = ev.clientY - h - 18;
    x = Math.min(Math.max(8, x), Math.max(8, window.innerWidth - w - 8)); // inside the screen on both sides
    y = Math.min(Math.max(8, y), Math.max(8, window.innerHeight - h - 8));
    this.tip.style.left = `${uiPx(x)}px`;
    this.tip.style.top = `${uiPx(y)}px`;
  }

  // ------------------------------------------------------------------ ghost (3D)
  _buildGhost() {
    this._disposeGhost();
    const g = new THREE.Group();
    g.name = 'lift-ghost';
    this.boxGeo = new THREE.BoxGeometry(1, 1, 1);
    this.boxMat = new THREE.MeshBasicMaterial({ color: COL_NEUTRAL, transparent: true, opacity: 0.45, depthWrite: false });
    this.lineMat = new THREE.LineBasicMaterial({ color: COL_NEUTRAL, transparent: true, depthTest: false });
    this.cableMat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthTest: false });
    this.redMat = new THREE.LineBasicMaterial({ color: COL_BAD, transparent: true, opacity: 0.85, depthTest: false });
    this.markA = new THREE.Mesh(this.boxGeo, this.boxMat);
    this.markB = new THREE.Mesh(this.boxGeo, this.boxMat);
    this.markA.visible = this.markB.visible = false;
    const mkLines = (cap, mat, colors) => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage));
      if (colors) geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage));
      geo.setDrawRange(0, 0);
      const l = new THREE.LineSegments(geo, mat);
      l.frustumCulled = false; l.renderOrder = 20;
      return l;
    };
    this.cable = mkLines(CABLE_CAP, this.cableMat, true);
    this.sticks = mkLines(STICK_CAP, this.lineMat);
    this.red = mkLines(RED_CAP, this.redMat);   // overshoot beyond the max length + pole on the problem spot
    this.red.renderOrder = 21;
    this.ringGeo = new THREE.RingGeometry(7, 9, 32); this.ringGeo.rotateX(-Math.PI / 2);
    this.ringMats = [0, 1].map(() => new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, side: THREE.DoubleSide }));
    this.rings = this.ringMats.map((m) => { const r = new THREE.Mesh(this.ringGeo, m); r.visible = false; r.renderOrder = 30; return r; });
    this.errMat = new THREE.MeshBasicMaterial({ color: COL_BAD, transparent: true, opacity: 0.9, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
    this.errRing = new THREE.Mesh(this.ringGeo, this.errMat);
    this.errRing.visible = false; this.errRing.renderOrder = 31;
    this._cBase = new THREE.Color(); this._cBad = new THREE.Color(COL_BAD);
    g.add(this.markA, this.markB, this.cable, this.sticks, this.red, ...this.rings, this.errRing);
    this.ghost = g;
    this.game.scene.add(g);
  }

  _disposeGhost() {
    if (!this.ghost) return;
    this.ghost.removeFromParent();
    this.cable.geometry.dispose(); this.sticks.geometry.dispose(); this.red.geometry.dispose();
    this.boxGeo.dispose(); this.boxMat.dispose(); this.lineMat.dispose(); this.cableMat.dispose(); this.redMat.dispose(); this.errMat.dispose();
    this.ringGeo.dispose(); for (const m of this.ringMats) m.dispose();
    this.ghost = null;
  }

  _setMarker(m, p, h, dirx, dirz) {
    const dims = GHOST[this.type];
    m.visible = true;
    m.scale.set(dims[0], dims[1], dims[2]);
    m.position.set(p.x, h + dims[1] / 2, p.z);
    m.rotation.y = Math.atan2(-dirz, dirx);
  }

  /** hide the red extras (overshoot line, problem marker) */
  _hideExtras() {
    if (!this.ghost) return;
    this.red.geometry.setDrawRange(0, 0);
    this.errRing.visible = false;
  }

  /**
   * Draw the preview. `clampPt` / `over`: when the line was shortened to the max length, the station spot actually
   * used and the cursor point (the part beyond is drawn in red).
   */
  _drawGhost(bottom, top, res, clampPt, over) {
    const ok = !!res && res.valid && res.affordable;
    const local = !!res && !res.valid && !!res.errAt;
    const col = !res ? COL_NEUTRAL : ok ? COL_OK : local ? COL_WARN : COL_BAD;
    this.boxMat.color.setHex(col);
    this.lineMat.color.setHex(col);
    this._cBase.setHex(col);
    this._hideExtras();
    const terr = this.game.terrain;
    if (!top) { // only one point: neutral marker
      this._setMarker(this.markA, bottom, terr.heightAt(bottom.x, bottom.z), 1, 0);
      this.markB.visible = false;
      this.cable.geometry.setDrawRange(0, 0); this.sticks.geometry.setDrawRange(0, 0);
      return;
    }
    const L = Math.hypot(top.x - bottom.x, top.z - bottom.z) || 1;
    const dx = (top.x - bottom.x) / L, dz = (top.z - bottom.z) / L;
    const ay = terr.heightAt(bottom.x, bottom.z), by = terr.heightAt(top.x, top.z);
    this._setMarker(this.markA, bottom, ay, dx, dz);
    this._setMarker(this.markB, top, by, dx, dz);
    const def = LIFTS[this.type];
    const cp = this.cable.geometry.attributes.position.array, cc = this.cable.geometry.attributes.color.array;
    let c = 0;
    const put = (arr, i, x, y, z) => { arr[i] = x; arr[i + 1] = y; arr[i + 2] = z; };
    const errD = res?.errAt ? res.errAt.d : -1;
    const seg = (x0, y0, z0, s0, x1, y1, z1, s1) => {
      if (c + 6 > cp.length) return;
      const k = errD >= 0 && s1 >= errD - 14 && s0 <= errD + 14 ? this._cBad : this._cBase;
      put(cp, c, x0, y0, z0); put(cp, c + 3, x1, y1, z1);
      put(cc, c, k.r, k.g, k.b); put(cc, c + 3, k.r, k.g, k.b);
      c += 6;
    };
    const line = res?.line;
    if (line && line.n > 0) {
      // the real profile: cable (sagging, following the towers) or the ground track
      const k = Math.max(1, Math.ceil(line.n / (CABLE_CAP / 2 - 2)));
      const yAt = (i) => (line.ground ? line.gy[i] + 0.6 : line.cy[i]);
      for (let i = 0; i < line.n; i += k) {
        const i2 = Math.min(line.n, i + k), s0 = i * line.step, s1 = i2 * line.step;
        seg(line.ax + line.dx * s0, yAt(i), line.az + line.dz * s0, s0, line.ax + line.dx * s1, yAt(i2), line.az + line.dz * s1, s1);
      }
    } else if (def.ground) {
      const n = Math.min(Math.floor(CABLE_CAP / 2) - 1, Math.max(2, Math.ceil(L / 4)));
      let px = bottom.x, pz = bottom.z, py = ay + 0.6;
      for (let i = 1; i <= n; i++) {
        const u = i / n, x = bottom.x + (top.x - bottom.x) * u, z = bottom.z + (top.z - bottom.z) * u, y = terr.heightAt(x, z) + 0.6;
        seg(px, py, pz, (L * (i - 1)) / n, x, y, z, (L * i) / n);
        px = x; pz = z; py = y;
      }
    } else {
      seg(bottom.x, ay + def.clearance, bottom.z, 0, top.x, by + def.clearance, top.z, L);
    }
    if (!def.ground) {
      const pyl = res?.pylons || [];
      const sp = this.sticks.geometry.attributes.position.array;
      let s = 0;
      for (let i = 0; i < pyl.length && s + 6 <= sp.length; i++) { put(sp, s, pyl[i].x, pyl[i].base, pyl[i].z); put(sp, s + 3, pyl[i].x, pyl[i].top, pyl[i].z); s += 6; }
      // station masts
      if (s + 12 <= sp.length) {
        put(sp, s, bottom.x, ay, bottom.z); put(sp, s + 3, bottom.x, ay + def.clearance, bottom.z);
        put(sp, s + 6, top.x, by, top.z); put(sp, s + 9, top.x, by + def.clearance, top.z); s += 12;
      }
      this.sticks.geometry.attributes.position.needsUpdate = true;
      this.sticks.geometry.setDrawRange(0, s / 3);
    } else this.sticks.geometry.setDrawRange(0, 0);
    this.cable.geometry.attributes.position.needsUpdate = true;
    this.cable.geometry.attributes.color.needsUpdate = true;
    this.cable.geometry.setDrawRange(0, c / 3);

    // red extras: problem marker + overshoot beyond the max length
    const rp = this.red.geometry.attributes.position.array;
    let r = 0;
    if (res?.errAt) {
      const e = res.errAt;
      this.errRing.visible = true;
      this.errRing.position.set(e.x, e.y + 0.6, e.z);
      put(rp, r, e.x, e.y, e.z); put(rp, r + 3, e.x, e.y + 28, e.z); r += 6;
    }
    if (clampPt && over) {
      const Lo = Math.hypot(over.x - clampPt.x, over.z - clampPt.z);
      const n = Math.min(Math.floor((RED_CAP * 3 - r) / 6) - 1, Math.max(1, Math.ceil(Lo / 8)));
      let px = clampPt.x, pz = clampPt.z, py = terr.heightAt(px, pz) + 0.6;
      for (let i = 1; i <= n; i++) {
        if (i % 2 === 0) { // dashed
          const u = i / n;
          px = clampPt.x + (over.x - clampPt.x) * u; pz = clampPt.z + (over.z - clampPt.z) * u; py = terr.heightAt(px, pz) + 0.6;
          continue;
        }
        const u = i / n, x = clampPt.x + (over.x - clampPt.x) * u, z = clampPt.z + (over.z - clampPt.z) * u, y = terr.heightAt(x, z) + 0.6;
        put(rp, r, px, py, pz); put(rp, r + 3, x, y, z); r += 6;
        px = x; pz = z; py = y;
      }
    }
    this.red.geometry.attributes.position.needsUpdate = true;
    this.red.geometry.setDrawRange(0, r / 3);
  }

  // ------------------------------------------------------------------ snapping & preview
  /**
   * Generous magnet (SNAP_RADIUS) onto the village door, piste starts / ends and the stations of other lifts.
   * @returns {{x:number,z:number,kind:string|null,ref:number|null}}
   */
  _snap(hit) {
    const g = this.game;
    const R = PISTE.SNAP_RADIUS, BONUS = 4;
    let best = { x: hit.x, z: hit.z, kind: null, ref: null }, bs = R;
    const consider = (x, z, kind, ref) => {
      const sc = Math.hypot(x - hit.x, z - hit.z) - BONUS;
      if (sc < bs) { bs = sc; best = { x, z, kind, ref }; }
    };
    for (const home of (g.state.buildings || [])) {
      if (home.type !== 'home') continue;
      // the village door sits inside the home's footprint, where lifts.preview() refuses a station
      // ("runs over a building"): snap to the edge of the footprint on the cursor's side instead
      const o = this._homeEdge(home, hit);
      consider(o.x, o.z, 'home', home.id);
    }
    for (const p of g.state.pistes || []) {
      const rt = g.pistes?.getRuntime?.(p.id);
      if (!rt || !(rt.n >= 2)) continue;
      const P = rt.polyline, n = rt.n;
      consider(P[0], P[2], 'pisteStart', p.id);
      consider(P[(n - 1) * 3], P[(n - 1) * 3 + 2], 'pisteEnd', p.id);
    }
    for (const l of g.state.lifts || []) {
      const rt = g.lifts?.getRuntime?.(l.id);
      if (!rt) continue;
      consider(rt.ax, rt.az, 'liftBottom', l.id);
      consider(rt.bx, rt.bz, 'liftTop', l.id);
    }
    return best;
  }

  /**
   * Point just outside a village home's footprint (the rectangle lifts._hitsBuilding() tests, + a small margin),
   * in the direction of `hit` from the home centre; in front of the door when the cursor is on the home itself.
   */
  _homeEdge(home, hit) {
    const def = BUILDINGS.home;
    const hw = def.w / 2 + 2 + 3, hd = def.d / 2 + 2 + 3;
    const c = Math.cos(home.rot || 0), s = Math.sin(home.rot || 0);
    const wx = hit.x - home.x, wz = hit.z - home.z;
    let lx = c * wx - s * wz, lz = s * wx + c * wz; // home-local (same frame as lifts._hitsBuilding)
    if (Math.hypot(lx, lz) < 1e-3) { lx = 0; lz = 1; }
    const k = 1 / Math.max(Math.abs(lx) / hw, Math.abs(lz) / hd); // scale onto the rectangle's border
    lx *= k; lz *= k;
    return { x: home.x + c * lx + s * lz, z: home.z - s * lx + c * lz };
  }

  /**
   * A station magnetised onto another lift's station would be drawn inside it: put it right beside it instead
   * (still well within the walk-link radius, so the two lifts stay connected), on the side away from the other
   * lift's cable, perpendicular to the new line.
   * @param {{x:number,z:number,kind?:string,ref?:number}} pt the station spot @param {{x:number,z:number}} other the other end
   */
  _beside(pt, other, selfId = null) {
    if (!pt || !other) return pt;
    const g = this.game;
    const W = STATION_W, L = STATION_L;
    // the existing station this one would overlap: the snapped one, or any station closer than the two footprints
    let rec = null, rt = null, top = false, bd = Infinity;
    for (const l of g.state.lifts || []) {
      if (l.id === selfId) continue;
      const r = g.lifts?.getRuntime?.(l.id);
      if (!r) continue;
      const lim = Math.max(((W[this.type] || 10) + (W[l.type] || 10)) / 2, ((L[this.type] || 8) + (L[l.type] || 8)) / 4) + 1;
      for (const [x, z, isTop] of [[r.ax, r.az, false], [r.bx, r.bz, true]]) {
        const d = Math.hypot(x - pt.x, z - pt.z);
        if (d < lim && d < bd) { bd = d; rec = l; rt = r; top = isTop; }
      }
    }
    if (!rec) return pt;
    const sx = top ? rt.bx : rt.ax, sz = top ? rt.bz : rt.az; // offset from that station's centre
    let ux = rt.bx - rt.ax, uz = rt.bz - rt.az;                // existing cable, leaving that station
    if (top) { ux = -ux; uz = -uz; }
    const ul = Math.hypot(ux, uz) || 1; ux /= ul; uz /= ul;
    let nx = other.x - sx, nz = other.z - sz;                    // new line
    const nl = Math.hypot(nx, nz);
    if (nl < 1) return pt;
    nx /= nl; nz /= nl;
    const px = -nz, pz = nx;
    let side = px * ux + pz * uz > 0 ? -1 : 1;
    const D = Math.max(((W[this.type] || 10) + (W[rec.type] || 10)) / 2, ((L[this.type] || 8) + (L[rec.type] || 8)) / 4) + 2;
    // never push it into a building (e.g. two lifts leaving the village side by side): take the other side then
    const inBld = (x, z) => !!g.lifts?._hitsBuilding?.(x, z, x, z, false, false);
    if (inBld(sx + px * side * D, sz + pz * side * D) && !inBld(sx - px * side * D, sz - pz * side * D)) side = -side;
    return { x: sx + px * side * D, z: sz + pz * side * D, kind: pt.kind, ref: pt.ref, clamped: pt.clamped };
  }

  _order(p, q) {
    p = this._beside(p, q); q = this._beside(q, p);
    const terr = this.game.terrain;
    return terr.heightAt(p.x, p.z) <= terr.heightAt(q.x, q.z) ? { bottom: p, top: q } : { bottom: q, top: p };
  }

  /** the second station spot actually used for a line from `from` towards `p`: clamped to the max length */
  _clampTarget(from, p) {
    const c = this.game.lifts.clampToMaxLen?.(this.type, from, p);
    if (c && c.clamped) return { x: c.x, z: c.z, kind: null, ref: null, clamped: true };
    return { x: p.x, z: p.z, kind: p.kind ?? null, ref: p.ref ?? null, clamped: false };
  }

  _evaluate(p, force) {
    const now = performance.now();
    if (!force && now - this._lastEval < 60 && this.prev) return;
    this._lastEval = now;
    const tgt = this._clampTarget(this.a, p);
    const { bottom, top } = this._order(this.a, tgt);
    const res = this._landCheck(this.game.lifts.preview(this.type, bottom, top), bottom, top);
    this.prev = { res, bottom, top, clamped: tgt.clamped, over: tgt.clamped ? { from: this.a, to: { x: p.x, z: p.z } } : null };
    this._drawGhost(bottom, top, res, tgt.clamped ? tgt : null, tgt.clamped ? p : null);
    this._refreshTip();
    this._refreshBar();
  }

  // ------------------------------------------------------------------ input
  onPointerMove(hit, ev) {
    this._lastEv = ev;
    if (!hit) { if (this.tip) this.tip.style.display = 'none'; return; }
    if (this.editId != null) {
      if (this.held >= 0) this._evaluateEdit(this._snap(hit), false);
      this._placeTip(ev);
      return;
    }
    const p = this._snap(hit);
    this._curPt = p;
    this.game.networkMarkers?.setCursorHint?.(p.kind ? null : p.x, p.z);
    if (!this.a) {
      this._drawGhost(p, null, null);
      this._refreshTip();
    } else if (!this.cand) {
      this._evaluate(p, false);
    }
    this._placeTip(ev);
  }

  onPointerDown(hit, ev) {
    const g = this.game;
    if (ev.button === 2) {
      if (this.editId != null) { if (this.held >= 0) this._dropHandle(); else g.tools.activate('select'); return; }
      if (this.a) this._reset(); else g.tools.activate('select');
      return;
    }
    if (!hit) return;
    if (this.editId != null) { this._editClick(hit, ev); return; }
    const p = this._snap(hit);
    if (!this.a) {
      this.a = p;
      this.prev = null;
      g.events.emit('sfx', { name: 'click' });
      this._drawGhost(p, null, null);
      this._refreshTip(); this._refreshBar();
      this._placeTip(ev);
      return;
    }
    const touch = ev.pointerType === 'touch' || ev.pointerType === 'pen';
    if (touch && !(this.cand && Math.hypot(this.cand.x - p.x, this.cand.z - p.z) < 8)) {
      this.cand = p;
      this._evaluate(p, true);
      this._placeTip(ev);
      return;
    }
    this._build(this.cand && touch ? this.cand : p);
  }

  onPointerUp() {}

  onKey(ev) {
    if (this.editId != null) {
      if (ev.key === 'Enter') { this._applyEdit(); return true; }
      if (ev.key === 'Escape') { if (this.held >= 0) this._dropHandle(); else this.game.tools.activate('select'); return true; }
      return false;
    }
    if (ev.key === 'Escape' && this.a) { this._reset(); return true; }
    if (ev.key === 'Enter' && this.a && !ev.repeat) {
      const p = this.cand || this._curPt;
      if (p) { this._build(p); return true; }
    }
    return false;
  }

  update() {}

  // ------------------------------------------------------------------ actions
  _reset() {
    this.a = null; this.cand = null; this.prev = null;
    if (this.ghost) {
      this.markA.visible = this.markB.visible = false;
      this.cable.geometry.setDrawRange(0, 0); this.sticks.geometry.setDrawRange(0, 0);
      this._hideExtras();
    }
    this._refreshTip(); this._refreshBar();
    this.game.events.emit('sfx', { name: 'click' });
  }

  // ------------------------------------------------------------------ edit mode (move the stations)
  /** evaluate + draw the relocation preview; `moved` = {x,z} candidate for the held handle */
  _evaluateEdit(moved, force = true) {
    const now = performance.now();
    if (!force && now - this._lastEval < 60 && this.prev) return;
    this._lastEval = now;
    if (!this.pts) return;
    let tgt = this.held >= 0 && moved ? this._clampTarget(this.pts[1 - this.held], moved) : null;
    if (tgt) tgt = this._beside(tgt, this.pts[1 - this.held], this.editId);
    const pts = this.pts.map((p, i) => (i === this.held && tgt ? { x: tgt.x, z: tgt.z } : p));
    const res = this._landCheck(this.game.lifts.previewRelocate(this.editId, pts[0], pts[1]), pts[0], pts[1]);
    this.prev = {
      res, bottom: res.a || pts[0], top: res.b || pts[1], clamped: !!tgt?.clamped,
      over: tgt?.clamped ? { from: this.pts[1 - this.held], to: { x: moved.x, z: moved.z } } : null,
    };
    this._drawGhost(this.prev.bottom, this.prev.top, res, tgt?.clamped ? tgt : null, tgt?.clamped ? moved : null);
    const terr = this.game.terrain;
    this.rings.forEach((r, i) => {
      const p = pts[i];
      r.visible = true;
      r.position.set(p.x, terr.heightAt(p.x, p.z) + 0.5, p.z);
      this.ringMats[i].color.setHex(i === this.held ? 0xffb84a : 0xffffff);
    });
    this._refreshTip();
    this._refreshBar();
  }

  _editClick(hit, ev) {
    const g = this.game;
    if (this.held < 0) {
      // pick the nearest station handle within reach
      let best = -1, bd = 22;
      this.pts.forEach((p, i) => { const d = Math.hypot(p.x - hit.x, p.z - hit.z); if (d < bd) { bd = d; best = i; } });
      if (best < 0) return;
      this.held = best;
      g.events.emit('sfx', { name: 'click' });
      this._evaluateEdit(null);
      this._placeTip(ev);
      return;
    }
    const p = this._clampTarget(this.pts[1 - this.held], this._snap(hit));
    this.pts[this.held] = { x: p.x, z: p.z };
    this.held = -1;
    g.events.emit('sfx', { name: 'click' });
    this._evaluateEdit(null);
    this._placeTip(ev);
  }

  _dropHandle() {
    if (!this.pts) return;
    const rec = (this.game.state.lifts || []).find((l) => l.id === this.editId);
    if (rec) this.pts = [{ x: rec.a.x, z: rec.a.z }, { x: rec.b.x, z: rec.b.z }];
    this.held = -1;
    this._evaluateEdit(null);
  }

  _applyEdit() {
    if (this.editId == null || !this.pts) return;
    const g = this.game;
    const id = this.editId;
    const same = (rec) => rec && Math.hypot(rec.a.x - this.pts[0].x, rec.a.z - this.pts[0].z) < 0.5 && Math.hypot(rec.b.x - this.pts[1].x, rec.b.z - this.pts[1].z) < 0.5;
    const rec = (g.state.lifts || []).find((l) => l.id === id);
    if (!rec) { g.tools.activate('select'); return; }
    if (same(rec)) { g.tools.activate('select'); return; }
    if (this.held >= 0) return;
    const [a, b] = this.pts, extra = g.lifts.previewRelocate(id, a, b)?.extra || 0;
    if (this._withLand(a, b, extra, () => g.lifts.relocate(id, a, b))) g.tools.activate('select');
  }

  _cancelButton() {
    if (this.editId != null) { g_activate(this.game); return; }
    if (this.a) this._reset(); else this.game.tools.activate('select');
  }

  _confirmCandidate() {
    if (this.a && this.cand) this._build(this.cand);
  }

  /**
   * Land (maps with zones, src/sim/zones.js): the tiles under the line not owned yet are bought with the lift
   * (res.land / res.landCost, included in the cost shown); a tile locked by stars makes the preview invalid (reason
   * "Glacier — 4 ★" + the point where the line enters it). Returns the result.
   */
  _landCheck(res, a, b) {
    const g = this.game, z = g.zones;
    if (!res || !z || !z.enabled || !a || !b) return res;
    const land = z.landForSegment(a, b, LIFT_TREE_CORRIDOR);
    res.land = land; res.landCost = land.cost;
    if (land.locked) {
      res.valid = false;
      res.reason = land.locked.text;
      res.errAt = { x: land.locked.x, y: g.terrain.heightAt(land.locked.x, land.locked.z), z: land.locked.z, d: land.locked.d };
    } else if (land.cost > 0) {
      res.affordable = g.economy.canAfford((this.editId != null ? res.extra || 0 : res.cost) + land.cost);
    }
    return res;
  }

  /** builds through the land purchase (one action: land + lift, refunded together if the lift fails) */
  _withLand(a, b, cost, build) {
    const z = this.game.zones;
    if (!z || !z.enabled) return build();
    return z.withLand(z.landForSegment(a, b, LIFT_TREE_CORRIDOR), cost, build);
  }

  _build(p) {
    const { bottom, top } = this._order(this.a, this._clampTarget(this.a, p));
    const cost = this.game.lifts.preview(this.type, bottom, top)?.cost || 0;
    const id = this._withLand(bottom, top, cost, () => this.game.lifts.create(this.type, bottom, top));
    if (id != null) {
      this._reset();
    }
  }
}
