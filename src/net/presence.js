// Multiplayer presence: the other players' cursors (name + colour), what they are drawing right now (piste line,
// lift line, building footprint) and pings ("look here": Alt + click on the map). See docs/MULTIPLAYER.md.
import * as THREE from 'three';
import { BUILDINGS, DECORATIONS } from '../config/balance.js';
import { el } from '../ui/dom.js';
import { uiPx } from '../ui/uiScale.js';

const CURSOR_HZ = 10;
const GHOST_HZ = 5;
const PING_LIFE = 3;      // s
const LIFT_Y = 2.5;       // m above the ground for the preview lines

export class Presence {
  constructor(game, net) {
    this.game = game;
    this.net = net;
    this.group = new THREE.Group();
    this.group.name = 'net-presence';
    game.scene.add(this.group);
    this.layer = el('div', { class: 'net-layer' });
    game.uiRoot.append(this.layer);
    /** slot -> {cur:{x,z}|null, shown:{x,z}|null, label, marker, ghostLine, ghostKey, color, name} */
    this.others = new Map();
    this.pings = [];
    this._cur = null;
    this._sentCur = '';
    this._sentGhost = '';
    this._tCur = 0;
    this._tGhost = 0;
    this._lastEv = null;
    this._v = new THREE.Vector3();
    const dom = game.renderer.domElement;
    this._onMove = (e) => { if (e.target === dom) this._lastEv = e; };
    this._onLeave = () => { this._lastEv = null; this._cur = null; };
    // Alt + click = ping (captured before the tools and the camera see the click)
    this._onDown = (e) => {
      if (!e.altKey || e.button !== 0 || e.target !== dom) return;
      e.stopPropagation(); e.preventDefault();
      const hit = game.tools?.terrainHit?.(e);
      if (!hit) return;
      const msg = { t: 'ping', x: round1(hit.x), z: round1(hit.z) };
      this._send(msg);
      this._ping(this.net.slot, msg.x, msg.z);
    };
    window.addEventListener('pointermove', this._onMove, { passive: true });
    dom.addEventListener('pointerleave', this._onLeave);
    window.addEventListener('pointerdown', this._onDown, true);
    this._offs = [game.events.on('net:roster', () => this._syncRoster())];
    this._syncRoster();
  }

  dispose() {
    window.removeEventListener('pointermove', this._onMove);
    this.game.renderer.domElement.removeEventListener('pointerleave', this._onLeave);
    window.removeEventListener('pointerdown', this._onDown, true);
    for (const off of this._offs) off();
    for (const slot of [...this.others.keys()]) this.forget(slot);
    for (const p of this.pings) this._disposePing(p);
    this.pings.length = 0;
    this.group.removeFromParent();
    this.layer.remove();
  }

  _send(msg) {
    if (this.net.isHost) this.net.session.broadcast({ ...msg, by: this.net.slot });
    else this.net.session.send(msg);
  }

  // ------------------------------------------------------------------ outgoing
  update(dt) {
    const g = this.game;
    this._tCur += dt; this._tGhost += dt;
    if (this._tCur >= 1 / CURSOR_HZ) {
      this._tCur = 0;
      const e = this._lastEv;
      this._lastEv = null;
      if (e) { const hit = g.tools?.terrainHit?.(e); this._cur = hit ? { x: round1(hit.x), z: round1(hit.z) } : null; }
      const key = this._cur ? `${this._cur.x},${this._cur.z}` : 'off';
      if (key !== this._sentCur) { this._sentCur = key; this._send(this._cur ? { t: 'cur', x: this._cur.x, z: this._cur.z } : { t: 'cur', off: 1 }); }
    }
    if (this._tGhost >= 1 / GHOST_HZ) {
      this._tGhost = 0;
      const gh = this._ghost();
      const key = JSON.stringify(gh);
      if (key !== this._sentGhost) { this._sentGhost = key; this._send({ t: 'ghost', g: gh }); }
    }
    this._render(dt);
  }

  /** what this player is drawing right now (null: nothing) */
  _ghost() {
    const tools = this.game.tools, tool = tools?.activeTool, cur = this._cur;
    if (!tool) return null;
    const id = tools.active;
    if (id === 'piste') {
      const pts = (tool.points || []).map((p) => ({ x: round1(p.x), z: round1(p.z) }));
      if (!pts.length) return null;
      if (cur && tool.editId == null) pts.push(cur);
      return { k: 'piste', pts };
    }
    if (id === 'lift') {
      if (tool.pts && tool.pts.length === 2) return { k: 'lift', pts: tool.pts.map((p) => ({ x: round1(p.x), z: round1(p.z) })) };
      if (tool.a && cur) return { k: 'lift', pts: [{ x: round1(tool.a.x), z: round1(tool.a.z) }, cur] };
      return null;
    }
    if ((id === 'building' || id === 'decoration' || id === 'lodging') && tool.type && tool.cur) {
      return { k: 'build', type: tool.type, x: round1(tool.cur.x), z: round1(tool.cur.z), rot: Math.round((tool.rot || 0) * 100) / 100 };
    }
    return null;
  }

  // ------------------------------------------------------------------ incoming
  onMessage(m) {
    const slot = m.by;
    if (slot === undefined || slot === this.net.slot) return;
    const o = this._other(slot);
    if (!o) return;
    if (m.t === 'cur') {
      o.cur = m.off ? null : { x: +m.x, z: +m.z };
      if (o.cur && !o.shown) o.shown = { ...o.cur };
    } else if (m.t === 'ghost') {
      this._setGhost(o, m.g);
    } else if (m.t === 'ping') {
      this._ping(slot, +m.x, +m.z);
    }
  }

  _syncRoster() {
    const players = this.net.session.players || [];
    for (const p of players) if (p.slot !== this.net.slot) { const o = this._other(p.slot); if (o) { o.name = p.name; o.color = p.color; o.label.textContent = p.name; o.label.style.background = p.color; o.mat.color.set(p.color); o.lineMat.color.set(p.color); } }
    for (const slot of [...this.others.keys()]) if (!players.some((p) => p.slot === slot)) this.forget(slot);
  }

  _other(slot) {
    let o = this.others.get(slot);
    if (o) return o;
    const p = this.net.session.player(slot);
    if (!p) return null;
    const mat = new THREE.MeshBasicMaterial({ color: p.color, depthTest: false, transparent: true, opacity: 0.95 });
    const marker = new THREE.Mesh(new THREE.ConeGeometry(2.2, 6, 4), mat);
    marker.rotation.x = Math.PI; // point down
    marker.renderOrder = 1001;
    marker.visible = false;
    const lineMat = new THREE.LineBasicMaterial({ color: p.color, depthTest: false, transparent: true, opacity: 0.9 });
    const label = el('div', { class: 'net-name', text: p.name, style: { background: p.color } });
    label.hidden = true;
    this.layer.append(label);
    this.group.add(marker);
    o = { slot, name: p.name, color: p.color, cur: null, shown: null, marker, mat, lineMat, label, line: null, ghostKey: '' };
    this.others.set(slot, o);
    return o;
  }

  /** a player left: drop its cursor and preview */
  forget(slot) {
    const o = this.others.get(slot);
    if (!o) return;
    this.others.delete(slot);
    o.marker.removeFromParent(); o.marker.geometry.dispose(); o.mat.dispose();
    if (o.line) { o.line.removeFromParent(); o.line.geometry.dispose(); }
    o.lineMat.dispose();
    o.label.remove();
  }

  _setGhost(o, gh) {
    const key = JSON.stringify(gh || null);
    if (key === o.ghostKey) return;
    o.ghostKey = key;
    if (o.line) { o.line.removeFromParent(); o.line.geometry.dispose(); o.line = null; }
    if (!gh) return;
    let pts = [];
    if (gh.k === 'piste' || gh.k === 'lift') pts = drape(this.game.terrain, gh.pts || [], gh.k === 'lift' ? 6 : 4);
    else if (gh.k === 'build') {
      const def = BUILDINGS[gh.type] || DECORATIONS[gh.type] || {};
      const w = (def.w || 4) / 2, d = (def.d || 4) / 2, c = Math.cos(gh.rot || 0), s = Math.sin(gh.rot || 0);
      const corners = [[-w, -d], [w, -d], [w, d], [-w, d], [-w, -d]].map(([lx, lz]) => ({ x: gh.x + lx * c + lz * s, z: gh.z - lx * s + lz * c }));
      pts = drape(this.game.terrain, corners, 3);
    }
    if (pts.length < 2) return;
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const line = new THREE.Line(geo, o.lineMat);
    line.renderOrder = 1000;
    line.frustumCulled = false;
    this.group.add(line);
    o.line = line;
  }

  _ping(slot, x, z) {
    const g = this.game, p = this.net.session.player(slot);
    const color = p ? p.color : '#ffffff';
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthTest: false, side: THREE.DoubleSide });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.8, 1, 40), mat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(x, g.terrain.heightAt(x, z) + 1.5, z);
    ring.renderOrder = 1002;
    this.group.add(ring);
    const tag = el('div', { class: 'net-ping', text: '!', style: { background: color } });
    this.layer.append(tag);
    this.pings.push({ ring, mat, tag, x, z, t: 0 });
    g.events.emit('sfx', { name: 'bell' });
    if (slot !== this.net.slot && p) g.events.emit('toast', { text: 'net.ping', params: { name: p.name }, kind: 'info', color, tier: 'news', important: true });
  }

  _disposePing(p) { p.ring.removeFromParent(); p.ring.geometry.dispose(); p.mat.dispose(); p.tag.remove(); }

  // ------------------------------------------------------------------ drawing
  _render(dt) {
    const g = this.game, cam = g.camera, dom = g.renderer.domElement;
    const w = dom.clientWidth, h = dom.clientHeight, v = this._v;
    const scale = Math.max(1, g.cameraCtl?.distance ? g.cameraCtl.distance / 250 : 1.5);
    const k = 1 - Math.exp(-dt * 12);
    for (const o of this.others.values()) {
      if (!o.cur || !o.shown) { o.marker.visible = false; o.label.hidden = true; continue; }
      o.shown.x += (o.cur.x - o.shown.x) * k;
      o.shown.z += (o.cur.z - o.shown.z) * k;
      const y = g.terrain.heightAt(o.shown.x, o.shown.z);
      o.marker.visible = true;
      o.marker.scale.setScalar(scale);
      o.marker.position.set(o.shown.x, y + 4 * scale, o.shown.z);
      v.set(o.shown.x, y + 8 * scale, o.shown.z).project(cam);
      if (v.z > 1 || v.x < -1.1 || v.x > 1.1 || v.y < -1.1 || v.y > 1.1) { o.label.hidden = true; continue; }
      o.label.hidden = false;
      o.label.style.transform = `translate(${uiPx((v.x * 0.5 + 0.5) * w)}px, ${uiPx((-v.y * 0.5 + 0.5) * h)}px) translate(-50%, -100%)`;
    }
    for (let i = this.pings.length - 1; i >= 0; i--) {
      const p = this.pings[i];
      p.t += dt;
      const f = p.t / PING_LIFE;
      if (f >= 1) { this._disposePing(p); this.pings.splice(i, 1); continue; }
      const r = (6 + 30 * ((p.t * 0.9) % 1)) * scale;
      p.ring.scale.setScalar(r);
      p.mat.opacity = 0.9 * (1 - ((p.t * 0.9) % 1));
      v.set(p.x, g.terrain.heightAt(p.x, p.z) + 10 * scale, p.z).project(cam);
      const vis = v.z <= 1 && Math.abs(v.x) <= 1.1 && Math.abs(v.y) <= 1.1;
      p.tag.hidden = !vis;
      if (vis) p.tag.style.transform = `translate(${uiPx((v.x * 0.5 + 0.5) * w)}px, ${uiPx((-v.y * 0.5 + 0.5) * h)}px) translate(-50%, -50%)`;
    }
  }
}

function round1(v) { return Math.round(v * 10) / 10; }

/** points on the ground (every `step` m), a little above it */
function drape(terrain, pts, step) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    if (i === 0) { out.push(new THREE.Vector3(a.x, terrain.heightAt(a.x, a.z) + LIFT_Y, a.z)); continue; }
    const b = pts[i - 1], len = Math.hypot(a.x - b.x, a.z - b.z), n = Math.max(1, Math.ceil(len / step));
    for (let k = 1; k <= n && out.length < 2000; k++) {
      const x = b.x + ((a.x - b.x) * k) / n, z = b.z + ((a.z - b.z) * k) / n;
      out.push(new THREE.Vector3(x, terrain.heightAt(x, z) + LIFT_Y, z));
    }
  }
  return out;
}
