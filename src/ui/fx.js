// F2 juice (UI side): floating "+12 €" money labels (pooled DOM, projected from world positions, aggregated per place
// over ~1 s) + the star "Nouveau !" card. Mounted once from ui.js: `new Fx(game, root)`; `dispose()` on teardown.
// Sales arrive as `fx:sale` {x, y, z, amount} (emitted by buildings.recordSale and the skier ticket sales).
// No per-frame allocation except one transform string per visible label (max POOL). The rAF loop sleeps when idle.
import * as THREE from 'three';
import { el, fmtMoney } from './dom.js';
import { UnlockModal } from './unlockModal.js';
import { uiPx } from './uiScale.js';

const POOL = 20;
const AGG = 1.0;      // s: sales at one place are summed for this long, then shown as ONE label
const LIFE = 1.9;     // s a label lives
const RISE = 38;      // px risen over its life

export class Fx {
  constructor(game, parent) {
    this.game = game;
    this.layer = el('div', { class: 'fx-layer', 'aria-hidden': 'true' });
    parent.append(this.layer);
    this.pend = new Map();
    this.labels = [];
    for (let i = 0; i < POOL; i++) {
      const node = el('div', { class: 'fx-money' });
      node.style.display = 'none';
      this.layer.append(node);
      this.labels.push({ el: node, live: false, x: 0, y: 0, z: 0, age: 0, text: '' });
    }
    this._v = new THREE.Vector3();
    this._raf = 0;
    this._last = 0;
    this._W = window.innerWidth; this._H = window.innerHeight;
    this._onResize = () => { this._W = window.innerWidth; this._H = window.innerHeight; };
    window.addEventListener('resize', this._onResize);
    this._off = game.events.on('fx:sale', (p) => this._sale(p));
    this._offText = game.events.on('fx:text', (p) => this._text(p));   // e.g. ski patrol rescues {x, y, z, text, kind}
    this.unlock = new UnlockModal(game, parent);
    this._loop = (ts) => this._tick(ts);
  }

  _sale(p) {
    if (!p || !(p.amount > 0)) return;
    const key = `${p.x | 0}_${p.z | 0}`;
    let e = this.pend.get(key);
    if (!e) { e = { x: p.x, y: p.y, z: p.z, sum: 0, age: 0 }; this.pend.set(key, e); }
    e.sum += p.amount;
    if (!this._raf) { this._last = 0; this._raf = requestAnimationFrame(this._loop); }
  }

  /** a one-off label (not aggregated): class fx-<kind> */
  _text(p) {
    if (!p || !p.text) return;
    this._spawn({ x: p.x, y: p.y, z: p.z, text: p.text, kind: p.kind || 'text' });
    if (!this._raf) { this._last = 0; this._raf = requestAnimationFrame(this._loop); }
  }

  _spawn(e) {
    let L = null;
    for (const l of this.labels) if (!l.live) { L = l; break; }
    if (!L) { // pool exhausted: recycle the oldest one
      L = this.labels[0];
      for (const l of this.labels) if (l.age > L.age) L = l;
    }
    L.live = true; L.age = 0; L.x = e.x; L.y = e.y; L.z = e.z;
    L.text = e.text ?? fmtMoney(e.sum, { sign: true });
    L.el.className = e.kind ? `fx-money fx-${e.kind}` : 'fx-money';
    L.el.textContent = L.text;
    L.el.style.display = '';
  }

  _tick(ts) {
    // follow the main loop's frame pacing (src/core/power.js): labels only move on frames the 3D view is drawn
    const fr = this.game.frame;
    if (fr !== undefined && fr === this._seenFrame) { this._raf = requestAnimationFrame(this._loop); return; }
    this._seenFrame = fr;
    const dt = this._last ? Math.min(0.1, (ts - this._last) / 1000) : 0;
    this._last = ts;
    // aggregation windows
    if (this.pend.size) {
      for (const [key, e] of this.pend) {
        e.age += dt;
        if (e.age >= AGG) { this._spawn(e); this.pend.delete(key); }
      }
    }
    // labels
    const cam = this.game.camera, v = this._v, W = this._W, H = this._H;
    let any = false;
    for (const L of this.labels) {
      if (!L.live) continue;
      L.age += dt;
      if (L.age >= LIFE) { L.live = false; L.el.style.display = 'none'; continue; }
      any = true;
      const k = L.age / LIFE;
      v.set(L.x, L.y, L.z).project(cam);
      if (v.z > 1 || v.x < -1.1 || v.x > 1.1 || v.y < -1.1 || v.y > 1.1) { L.el.style.opacity = '0'; continue; }
      const sx = (v.x * 0.5 + 0.5) * W, sy = (-v.y * 0.5 + 0.5) * H - k * RISE;
      const a = k < 0.12 ? k / 0.12 : k > 0.7 ? (1 - k) / 0.3 : 1;
      L.el.style.opacity = a.toFixed(2);
      L.el.style.transform = `translate3d(${uiPx(sx) | 0}px,${uiPx(sy) | 0}px,0) translate(-50%,-100%)`;   // #ui px (GUI scale)
    }
    this._raf = (any || this.pend.size) ? requestAnimationFrame(this._loop) : 0;
  }

  dispose() {
    this._off?.();
    this._offText?.();
    cancelAnimationFrame(this._raf); this._raf = 0;
    window.removeEventListener('resize', this._onResize);
    this.unlock?.dispose();
    this.layer.remove();
  }
}

/**
 * DOM confetti burst inside `host` (position:relative/absolute container). n small pieces fall with CSS animations
 * and remove themselves: only for rare celebrations (star card).
 */
export function domConfetti(host, n = 36) {
  const colors = ['#ff8fb1', '#ffd166', '#8fd9a8', '#7fb2ff', '#c9a0ff', '#ff9f68', '#ffffff'];
  const wrap = el('div', { class: 'fx-confetti' });
  for (let i = 0; i < n; i++) {
    const p = el('i');
    const ang = Math.random() * Math.PI * 2, sp = 90 + Math.random() * 230;
    p.style.setProperty('--dx', `${Math.cos(ang) * sp | 0}px`);
    p.style.setProperty('--dy', `${Math.sin(ang) * sp * 0.6 - 120 | 0}px`);
    p.style.setProperty('--rot', `${(Math.random() * 900 - 450) | 0}deg`);
    p.style.background = colors[i % colors.length];
    p.style.animationDelay = `${(Math.random() * 0.15).toFixed(2)}s`;
    p.style.animationDuration = `${(1.6 + Math.random() * 1.1).toFixed(2)}s`;
    wrap.append(p);
  }
  host.append(wrap);
  setTimeout(() => wrap.remove(), 3200);
}
