// Stacked toasts listening to the `toast` event: { text, kind: 'info'|'good'|'bad'|'money', params?, ms? (lifetime) }
import { el } from './dom.js';
import { t } from '../core/i18n.js';
import { confirmModal } from './kit.js';
import { fmtMoney } from './dom.js';
import { LOANS } from '../config/balance.js';

const MAX = 5;
const LIFETIME = 3800;

export class Toasts {
  constructor(game, parent) {
    this.game = game;
    this.root = el('div', { class: 'toasts' });
    parent.append(this.root);
    this._off = game.events.on('toast', (p) => this.show(p));
    this._offLoan = game.events.on('bank:borrowAsk', ({ amount }) => this._askLoan(amount));
  }

  show(p) {
    if (!p) return;
    const text = typeof p === 'string' ? t(p) : t(p.text, p.params);
    const kind = (p && p.kind) || 'info';
    // collapse identical consecutive toasts
    const last = this.root.lastElementChild;
    if (last && last.dataset.text === text) { last.classList.remove('out'); last._until = performance.now() + LIFETIME; this._bump(last); return; }
    const node = el('div', { class: `toast toast-${kind}`, role: 'status', dataset: { text } }, text);
    // optional action button (e.g. "Borrow X": economy.spend refusal); the toast stays longer, the button takes clicks
    const life = (p && (p.ttl || (p.ms > 0 ? p.ms : 0))) || LIFETIME; // ttl (actions) / ms (long notices)
    if (p.action) {
      node.classList.add('toast-act');
      node.append(el('button', { class: 'btn btn-small btn-primary', text: p.action.label, onclick: () => { node.remove(); this.game.events.emit(p.action.event, p.action); } }));
    }
    if (p.color) node.style.borderLeft = `5px solid ${p.color}`; // multiplayer: the player who did it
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

  /** confirmation of a loan offered by a refused construction: shows the repayment, then takes it through the bank */
  _askLoan(amount) {
    const g = this.game, e = g.economy;
    if (!e || !e.canBorrow(amount)) return;
    const total = Math.round(amount * (1 + LOANS.FLAT_INTEREST));
    confirmModal(this.root.parentElement || document.body, {
      title: t('econ.borrow.title', { amount: fmtMoney(amount) }), game: g, okText: t('econ.borrow.ok'),
      text: t('econ.borrow.text', { amount: fmtMoney(amount), total: fmtMoney(total), daily: fmtMoney(total / LOANS.DURATION_DAYS), days: LOANS.DURATION_DAYS }),
      onOk: () => { e.takeLoan(amount); },
    });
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
    this._offLoan?.();
    this.root.remove();
  }
}
