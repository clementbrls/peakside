// F2 juice: centered celebration card when the resort gains a star: big animated star, confetti, "Station ★★ !" and
// the list of what just got unlocked at that star level (lifts / buildings from balance.js `stars` fields).
// Freezes the clock while open (openModal -> game.ui.hold); the single button is "Super !".
import { el } from './dom.js';
import { icon, starIcon } from './icons.js';
import { openModal, whenNoModal } from './kit.js';
import { domConfetti } from './fx.js';
import { t } from '../core/i18n.js';
import { LIFTS, LIFT_ORDER, BUILDINGS, BUILDING_ORDER, DECORATIONS } from '../config/balance.js';

export class UnlockModal {
  constructor(game, parent) {
    this.game = game;
    this.parent = parent;
    this.stars = game.state.stars | 0;
    this.queue = [];
    this.modal = null;
    this._waiting = false;
    this._offs = [
      game.events.on('stars:changed', ({ stars } = {}) => this._onStars(stars | 0)),
      game.events.on('game:loaded', () => { this.stars = game.state.stars | 0; }),
    ];
  }

  _onStars(stars) {
    const prev = this.stars;
    this.stars = stars;
    if (stars <= prev) return;
    this.queue.push({ from: prev, to: stars });
    this._schedule();
  }

  /** one modal at a time, and never while the player is building: wait for the Select tool (or the night, or 30 s) */
  _schedule() {
    if (this.modal || this._waiting || !this.queue.length) return;
    const g = this.game, tool = g.tools?.active;
    if (tool && tool !== 'select' && g.state.time.phase === 'day' && !this._waitForce) {
      this._waiting = true;
      const done = () => {
        if (!this._waiting) return;
        this._waiting = false;
        offTool(); offNight(); clearTimeout(timer);
        this._schedule();
      };
      const offTool = g.events.on('tool:changed', ({ id } = {}) => { if (id === 'select') done(); });
      const offNight = g.events.on('night:report', done);
      const timer = setTimeout(() => { this._waitForce = true; done(); }, 30000);
      this._cancelWait = () => { this._waiting = false; offTool(); offNight(); clearTimeout(timer); };
      return;
    }
    if (this._pending) return;
    this._pending = true;
    whenNoModal(() => { this._pending = false; this._waitForce = false; if (!this._disposed) this._next(); });
  }

  /** what a star range unlocks: [{icon, name, tag?}] */
  _unlocked(from, to) {
    const out = [];
    if (this.game.state.sandbox) return out;   // everything is unlocked from the start: nothing new to announce
    for (const id of LIFT_ORDER) {
      const d = LIFTS[id];
      if (d && d.stars > from && d.stars <= to) out.push({ ico: 'lift', name: t(`lift.type.${id}`) });
    }
    const ids = [...new Set([...BUILDING_ORDER, ...Object.keys(BUILDINGS)])];
    for (const id of ids) {
      const d = BUILDINGS[id];
      if (!d || id === 'home' || !(d.stars > from && d.stars <= to)) continue;
      out.push({ ico: d.investor ? 'lodging' : 'building', name: t(`building.name.${id}`), tag: d.investor ? t('fx.unlock.investor') : '' });
    }
    for (const [id, d] of Object.entries(DECORATIONS)) {   // decorations with a star requirement (the resort sign)
      if (d.stars > from && d.stars <= to) out.push({ ico: 'decor', name: t(`deco.name.${id}`) });
    }
    return out;
  }

  _next() {
    const item = this.queue.shift();
    if (!item) return;
    const g = this.game;
    const m = openModal(this.parent, { game: g, className: 'modal-unlock', title: '', onClose: () => { this.modal = null; this._schedule(); } });
    this.modal = m;
    const n = item.to;
    const list = this._unlocked(item.from, item.to);
    const stage = el('div', { class: 'ul-stage' }, [
      el('div', { class: 'ul-rays' }),
      el('div', { class: 'ul-star', html: starIcon(true, 120) }),
    ]);
    const row = el('div', { class: 'ul-row' }, Array.from({ length: 5 }, (_, i) => el('span', {
      class: `ul-s ${i < n ? 'on' : ''} ${i === n - 1 ? 'last' : ''}`, style: { animationDelay: `${0.15 + i * 0.09}s` }, html: starIcon(i < n, 28),
    })));
    const body = [
      stage,
      el('div', { class: 'ul-title', text: t('fx.unlock.title', { stars: '\u2605'.repeat(n) }) }),
      el('div', { class: 'ul-sub', text: t('fx.unlock.sub') }),
      row,
    ];
    if (list.length) {
      body.push(el('div', { class: 'ul-new' }, [
        el('div', { class: 'ul-new-title', text: t('fx.unlock.new') }),
        el('div', { class: 'ul-list' }, list.map((u, i) => el('div', { class: 'ul-item', style: { animationDelay: `${0.5 + i * 0.12}s` } }, [
          el('span', { class: 'ul-ico', html: icon(u.ico, 26) }),
          el('span', { class: 'ul-name', text: u.name }),
          u.tag ? el('small', { class: 'ul-tag', text: u.tag }) : null,
        ]))),
      ]));
    } else {
      body.push(el('div', { class: 'ul-none', text: t('fx.unlock.nothing') }));
    }
    const btn = el('button', { class: 'btn btn-primary btn-big', text: t('fx.unlock.ok'), onclick: () => { g.events.emit('sfx', { name: 'click' }); m.close(); } });
    body.push(el('div', { class: 'row-end ul-btn' }, btn));
    m.body.append(...body);
    m.box.style.position = 'relative';
    domConfetti(m.box, 44);
    g.events.emit('sfx', { name: 'fanfare' });
    setTimeout(() => btn.focus?.(), 60);
  }

  dispose() {
    this._disposed = true;
    this._cancelWait?.();
    for (const off of this._offs) off();
    this.queue.length = 0;
    if (this.modal) { const m = this.modal; this.modal = null; m.close(); }
  }
}
