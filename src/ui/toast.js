// Stacked toasts listening to the `toast` event: { text, kind: 'info'|'good'|'bad'|'money', params?, ms? (lifetime),
//   ttl?, action?, color?, tier?, important?, group?, focus? }.
// Toasts answer the player. `tier` (default 'feedback') decides what a payload becomes:
//   feedback: shown now (max 2 at a time, 1 on phones); news: written to the Journal (ui/journal.js), toasted only if
//   `important` (queued, one at a time, >= 4 s apart, held while a build tool or a modal is open); log: Journal only;
//   none: dropped. `group`: queued/visible news of the same group merge into one counted toast (notify.group.<group>).
import { el } from './dom.js';
import { t } from '../core/i18n.js';
import { confirmModal, modalCount } from './kit.js';
import { isCompact } from './layout.js';
import { uiPx } from './uiScale.js';
import { fmtMoney } from './dom.js';
import { LOANS } from '../config/balance.js';
import { burdenInfo } from './goal.js';

const LIFETIME = 3800;
const NEWS_LIFETIME = 6000;
const NEWS_GAP = 4000;       // ms between two news toasts
const NEWS_PATIENCE = 20000; // a queued item waits this long for the build tool / modal to finish, then shows anyway
const NEWS_QUEUE = 3;

const maxVisible = () => (isCompact() || window.innerWidth < 1024 ? 1 : 2);

export class Toasts {
  constructor(game, parent) {
    this.game = game;
    this.root = el('div', { class: 'toasts' });
    parent.append(this.root);
    this._newsQ = [];
    this._lastNews = -1e9;
    this._off = game.events.on('toast', (p) => this.show(p));
    this._offTool = game.events.on('tool:changed', () => this._pump());
    this._offLoan = game.events.on('bank:borrowAsk', ({ amount }) => this._askLoan(amount));
  }

  show(p) {
    if (!p) return;
    if (typeof p === 'string') p = { text: p };
    const text = t(p.text, p.params);
    const tier = p.tier || 'feedback';
    if (tier === 'none') return;
    if (tier === 'log' || tier === 'news') {
      this.game.journal?.add({ text, kind: p.kind || 'info', focus: p.focus });
      if (tier === 'log' || !p.important) return;
      this._enqueueNews(p, text);
      return;
    }
    this._render(p, text);
  }

  // ------------------------------------------------------------------ important news: one at a time
  _enqueueNews(p, text) {
    if (p.group) {
      const g = this._groupItem(p.group);
      if (g) { g.n++; this._applyGroup(g, p.group); return; }
    }
    const item = { p, text, at: performance.now(), group: p.group || null, n: 1 };
    this._newsQ.push(item);
    while (this._newsQ.length > NEWS_QUEUE) this._newsQ.shift();
    this._pump();
    if (this._newsQ.length && !this._pumpTimer) this._pumpTimer = setInterval(() => this._pump(), 1000);
  }

  /** a queued item or a visible news toast of this group */
  _groupItem(group) {
    const q = this._newsQ.find((x) => x.group === group);
    if (q) return q;
    return this._newsVisible?.group === group ? this._newsVisible : null;
  }

  _applyGroup(item, group) {
    item.text = t(`notify.group.${group}`, { n: item.n });
    if (item.node?.isConnected) {
      item.node.dataset.text = item.text;
      const span = item.node.firstChild;
      if (span && span.nodeType === 3) span.textContent = item.text; else item.node.prepend(item.text);
      item.node._until = performance.now() + NEWS_LIFETIME;
      this._bump(item.node);
    }
  }

  _pump() {
    if (!this._newsQ.length) { clearInterval(this._pumpTimer); this._pumpTimer = 0; return; }
    if (this._newsVisible?.node?.isConnected) return;
    this._newsVisible = null;
    const now = performance.now();
    if (now - this._lastNews < NEWS_GAP) return;
    const item = this._newsQ[0];
    const tool = this.game.tools?.active;
    const busy = modalCount() > 0 || (tool && tool !== 'select');
    if (busy && now - item.at < NEWS_PATIENCE) return;
    this._newsQ.shift();
    const node = this._render({ ...item.p, text: item.text, params: undefined, ms: item.p.ms || item.p.ttl || NEWS_LIFETIME }, item.text);
    this._lastNews = now;
    item.node = node;
    this._newsVisible = item;
    if (node) {
      const off = () => { this._lastNews = performance.now(); setTimeout(() => this._pump(), 400); };
      const watch = setInterval(() => { if (!node.isConnected) { clearInterval(watch); off(); } }, 300);
      this._watches = (this._watches || []).concat(watch);
    }
  }

  _render(p, text) {
    const kind = (p && p.kind) || 'info';
    // collapse identical consecutive toasts
    const last = this.root.lastElementChild;
    if (last && last.dataset.text === text) { last.classList.remove('out'); last._until = performance.now() + LIFETIME; this._bump(last); return last; }
    const node = el('div', { class: `toast toast-${kind}`, role: 'status', dataset: { text } }, text);
    // optional action button (e.g. "Borrow X": economy.spend refusal); the toast stays longer, the button takes clicks
    const life = (p && (p.ttl || (p.ms > 0 ? p.ms : 0))) || LIFETIME; // ttl (actions) / ms (long notices)
    if (p.action) {
      node.classList.add('toast-act');
      node.append(el('button', { class: 'btn btn-small btn-primary', text: p.action.label, onclick: () => { node.remove(); this.game.events.emit(p.action.event, p.action); } }));
    }
    if (p.color) node.style.borderLeft = `5px solid ${p.color}`; // multiplayer: the player who did it
    node._until = performance.now() + life;
    this._place();
    this.root.append(node);
    const cap = maxVisible();
    while (this.root.children.length > cap) {
      const old = [...this.root.children].find((c) => c !== node && !c.classList.contains('toast-act')) || this.root.firstElementChild;
      if (old === node) break;
      old.remove();
    }
    this._schedule(node, life);
    return node;
  }

  /**
   * The toast slot. Wide screens: centred under the top bar, between the left cards and the feed (style.css). When
   * that gap is too narrow: under the feed, beside the cards (.toasts-right), else under both columns (phones), the
   * big cards folding first when they reach down the screen (ui:needRoom). Never over the cards or the feed.
   */
  _place() {
    const r = this.root, par = r.parentElement;
    if (!par) return;
    r.classList.remove('toasts-right', 'toasts-wide');
    r.style.removeProperty('--toast-top');
    r.style.removeProperty('--toast-w');
    if (parseFloat(getComputedStyle(r).maxWidth) >= 280) return;   // the centre slot is wide enough
    const cs = getComputedStyle(par);
    const edge = parseFloat(cs.getPropertyValue('--hud-edge')) || 8, gap = parseFloat(cs.getPropertyValue('--hud-gap')) || 6;
    const rect = par.getBoundingClientRect();
    const box = (sel) => {
      const n = par.querySelector(sel);
      if (!n || n.offsetParent === null) return null;
      const b = n.getBoundingClientRect();
      return b.width > 0 && b.height > 0 ? b : null;
    };
    const hud = box('.hud');
    const hudB = hud ? hud.bottom : rect.top;
    const L = [box('.left-stack'), box('.dock')].filter(Boolean).sort((a, b) => b.right - a.right)[0] || null;
    const F = box('.th-feed') || box('.info-panel');
    // beside the cards, under the feed
    const besideW = uiPx(rect.right - (L ? L.right : rect.left)) - edge - gap;
    if (besideW >= 240) {
      r.classList.add('toasts-right');
      r.style.setProperty('--toast-w', `${Math.floor(Math.min(360, besideW))}px`);
      r.style.setProperty('--toast-top', `${uiPx((F ? F.bottom : hudB) - rect.top) + gap}px`);
      return;
    }
    // under both columns
    const measure = () => Math.max(hudB, ...['.left-stack', '.th-feed'].map((sel) => box(sel)?.bottom || 0));
    const max = rect.top + rect.height * 0.45;
    let b = measure();
    if (b > max) { this.game.events.emit('ui:needRoom'); b = measure(); } // the big cards fold: the toast must not sit on them
    r.classList.add('toasts-wide');
    r.style.setProperty('--toast-top', `${uiPx(Math.min(b, max + rect.height * 0.2) - rect.top) + gap}px`);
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
    const m = confirmModal(this.root.parentElement || document.body, {
      title: t('econ.borrow.title', { amount: fmtMoney(amount) }), game: g, okText: t('econ.borrow.ok'),
      text: t('econ.borrow.text', { amount: fmtMoney(amount), total: fmtMoney(total), daily: fmtMoney(total / LOANS.DURATION_DAYS), days: LOANS.DURATION_DAYS }),
      onOk: () => { e.takeLoan(amount); },
    });
    // what all the loans would take from the weekly result (warning only: the player decides)
    const b = burdenInfo(g, amount);
    const lines = [el('div', { class: `burden burden-${b.level || 'none'}`, text: b.text })];
    if (b.level === 'bad') lines.push(el('div', { class: 'hint', text: t('econ.borrow.heavy', { pct: Math.round(LOANS.SAFE_SHARE * 100) }) }));
    m.body.insertBefore(el('div', { class: 'burden-box' }, lines), m.body.lastElementChild);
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
    this._offTool?.();
    clearInterval(this._pumpTimer);
    for (const w of this._watches || []) clearInterval(w);
    this.root.remove();
  }
}
