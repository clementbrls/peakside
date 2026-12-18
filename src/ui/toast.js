// Stacked toasts listening to the `toast` event: { text, kind: 'info'|'good'|'bad'|'money', params?, ms? (lifetime) }
import { el } from './dom.js';
import { t } from '../core/i18n.js';

const MAX = 5;
const LIFETIME = 3800;

export class Toasts {
  constructor(game, parent) {
    this.game = game;
    this.root = el('div', { class: 'toasts' });
    parent.append(this.root);
    this._off = game.events.on('toast', (p) => this.show(p));
  }

  show(p) {
    if (!p) return;
    const text = typeof p === 'string' ? t(p) : t(p.text, p.params);
    const kind = (p && p.kind) || 'info';
    // collapse identical consecutive toasts
    const last = this.root.lastElementChild;
    if (last && last.dataset.text === text) { last.classList.remove('out'); last._until = performance.now() + LIFETIME; this._bump(last); return; }
    const node = el('div', { class: `toast toast-${kind}`, role: 'status', dataset: { text } }, text);
    if (p.color) node.style.borderLeft = `5px solid ${p.color}`; // multiplayer: the player who did it
    const life = p.ms > 0 ? p.ms : LIFETIME;
    node._until = performance.now() + life;
    this.root.append(node);
    while (this.root.children.length > MAX) this.root.firstElementChild.remove();
    this._schedule(node, life);
  }

  _bump(node) {
    node.classList.remove('bump');
    void node.offsetWidth;
    node.classList.add('bump');
  }

  _schedule(node, life = LIFETIME) {
    const tick = () => {
      if (!node.isConnected) return;
      const left = node._until - performance.now();
      if (left <= 0) {
        node.classList.add('out');
        setTimeout(() => node.remove(), 350);
      } else setTimeout(tick, left);
    };
    setTimeout(tick, life);
  }

  dispose() {
    this._off?.();
    this.root.remove();
  }
}
