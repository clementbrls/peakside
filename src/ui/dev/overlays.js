// Developer mode: in-world debug overlays (graph nodes / edges / walk links) and the cursor probe.
// Both are created on demand by the dev panel and fully removed on dispose().
import * as THREE from 'three';
import { WEATHER } from '../../config/balance.js';

const NODE_COLORS = {
  home: 0xffd54a, building: 0xb07cd6, junction: 0xffffff, pisteStart: 0x5cb85c, pisteEnd: 0xe05a5a,
  liftBottom: 0x4fb8c4, liftTop: 0xf0a04a,
};
const LIFT_Y = 2.2;

/** THREE overlay of the skier graph: nodes (coloured by kind), edges (piste / lift, red when unusable), walk links */
export class GraphOverlay {
  constructor(game) {
    this.game = game;
    this.group = new THREE.Group();
    this.group.name = 'dev-graph';
    game.scene.add(this.group);
    this.mode = { nodes: false, edges: false, walk: false };
    this._dirty = true;
    this._off = game.events.on('network:rebuilt', () => { this._dirty = true; });
    this._count = { nodes: 0, edges: 0, walk: 0 };
  }

  get counts() { return this._count; }

  set(mode, on) {
    this.mode[mode] = !!on;
    this._dirty = true;
  }

  /** call a few times per second: rebuilds the geometry when the graph (or the toggles) changed */
  tick() {
    if (!this._dirty) return;
    this._dirty = false;
    this._clear();
    const gr = this.game.graph;
    if (!gr) return;
    const m = this.mode;
    if (!m.nodes && !m.edges && !m.walk) return;
    gr._flush?.();
    if (m.edges) this._edges(gr);
    if (m.walk) this._walk(gr);
    if (m.nodes) this._nodes(gr);
  }

  _clear() {
    for (const o of [...this.group.children]) {
      this.group.remove(o);
      o.geometry?.dispose();
      o.material?.dispose();
    }
    this._count = { nodes: 0, edges: 0, walk: 0 };
  }

  _lines(pos, col, name) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(col), 3));
    const m = new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true, opacity: 0.95 });
    const l = new THREE.LineSegments(g, m);
    l.frustumCulled = false;
    l.renderOrder = 90;
    l.name = name;
    this.group.add(l);
  }

  _nodes(gr) {
    const pos = [], col = [], c = new THREE.Color();
    for (const n of gr.nodes) {
      if (!n || n.dead) continue;
      pos.push(n.x, n.y + LIFT_Y, n.z);
      c.setHex(NODE_COLORS[n.kind] || 0xffffff);
      col.push(c.r, c.g, c.b);
    }
    this._count.nodes = pos.length / 3;
    if (!pos.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(col), 3));
    const m = new THREE.PointsMaterial({ size: 9, sizeAttenuation: false, vertexColors: true, depthTest: false, transparent: true });
    const p = new THREE.Points(g, m);
    p.frustumCulled = false;
    p.renderOrder = 92;
    p.name = 'dev-graph-nodes';
    this.group.add(p);
  }

  _edges(gr) {
    const pos = [], col = [], c = new THREE.Color();
    for (const e of gr.edges) {
      if (!e || e.kind === 'walk') continue;
      const a = gr.nodes[e.from], b = gr.nodes[e.to];
      if (!a || !b) continue;
      pos.push(a.x, a.y + LIFT_Y, a.z, b.x, b.y + LIFT_Y, b.z);
      c.setHex(!e.usable ? 0xe05a5a : e.kind === 'lift' ? 0xf0a04a : 0x4a86e8);
      col.push(c.r, c.g, c.b, c.r, c.g, c.b);
    }
    this._count.edges = pos.length / 6;
    if (pos.length) this._lines(pos, col, 'dev-graph-edges');
  }

  _walk(gr) {
    const pos = [], col = [], c = new THREE.Color();
    let links = [];
    try { links = gr.walkLinks(); } catch (e) { links = []; }
    for (const l of links) {
      pos.push(l.ax, l.ay + LIFT_Y, l.az, l.bx, l.by + LIFT_Y, l.bz);
      c.setHex(l.home ? 0xffd54a : l.building ? 0xb07cd6 : 0x4fae7b);
      col.push(c.r, c.g, c.b, c.r, c.g, c.b);
    }
    this._count.walk = links.length;
    if (pos.length) this._lines(pos, col, 'dev-graph-walk');
  }

  dispose() {
    this._off?.();
    this._clear();
    this.game.scene.remove(this.group);
  }
}

/** terrain readout under the mouse (world position, altitude, snow, slope, temperature) */
export class CursorProbe {
  constructor(game) {
    this.game = game;
    this.rc = new THREE.Raycaster();
    this.ndc = new THREE.Vector2();
    this.out = { x: 0, y: 0, z: 0 };
    this.cx = 0; this.cy = 0; this.over = false;
    const dom = game.renderer.domElement;
    this._move = (e) => { this.cx = e.clientX; this.cy = e.clientY; this.over = e.target === dom; };
    window.addEventListener('pointermove', this._move, { passive: true });
  }

  /** @returns {{x,y,z,alt,slope,snow,temp,aspect}|null} null when the cursor is not over the terrain */
  sample() {
    const g = this.game, dom = g.renderer.domElement;
    if (!this.over || !g.terrain) return null;
    const r = dom.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    this.ndc.set(((this.cx - r.left) / r.width) * 2 - 1, -((this.cy - r.top) / r.height) * 2 + 1);
    this.rc.setFromCamera(this.ndc, g.camera);
    const h = g.terrain.raycast(this.rc, this.out);
    if (!h) return null;
    const aspect = g.terrain.aspectShiftAt ? g.terrain.aspectShiftAt(h.x, h.z, 12) : 0;
    const y = Math.max(0, h.y);
    return {
      x: h.x, z: h.z, y: h.y, alt: WEATHER.VILLAGE_ALTITUDE + h.y,
      slope: g.terrain.slopeAt(h.x, h.z), aspect,
      snow: g.weather ? g.weather.snowAt(y + aspect) : 0,
      temp: g.weather ? g.weather.temperature(h.y) : 0,
    };
  }

  dispose() { window.removeEventListener('pointermove', this._move); }
}
