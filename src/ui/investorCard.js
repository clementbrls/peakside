// Investor offer card (left column, under the objective and event cards): a chalet / hotel / palace an investor
// offers (src/sim/investors.js). Two contracts, each opens the lodging tool to place the building near a village;
// "Plus tard" folds the card into a pill, "Refuser" drops the offer (no penalty). Never blocks the game.
// Same look as the event card (.ev-card); self-contained: polls a few times per second, cleans itself up.
import { el, fmtMoney } from './dom.js';
import { t, onLangChange } from '../core/i18n.js';
import { uiPx } from './uiScale.js';
import { icon } from './icons.js';
import { BUILDINGS, INVESTORS, LODGING, TIME } from '../config/balance.js';

const COLOR = '#c98a3a';

export class InvestorCard {
  /** @param {object} game @param {HTMLElement} parent the game UI root */
  constructor(game, parent) {
    this.game = game;
    this.parent = parent;
    this.root = el('div', { class: 'ev-card inv-card', role: 'region', 'aria-live': 'polite' });
    this.root.hidden = true;
    this.root.style.setProperty('--ev-color', COLOR);
    parent.append(this.root);
    this._key = '';
    this._min = new Set();
    this._offs = [];
    const refresh = () => this.refresh(true);
    for (const e of ['investor:offer', 'game:loaded', 'night:report', 'money:changed']) this._offs.push(game.events.on(e, refresh));
    this._offs.push(onLangChange(refresh));
    this._timer = setInterval(() => this.refresh(false), 400);
    this.refresh(true);
  }

  get inv() { return this.game.economy?.investors || null; }

  refresh(force) {
    if (!this.root.isConnected && this._built) { this.dispose(); return; }
    this._built = true;
    const o = this.inv?.offer || null;
    if (!o) { if (!this.root.hidden) { this.root.hidden = true; this.root.replaceChildren(); this._key = ''; } return; }
    const s = this.game.state;
    const weeks = Math.max(1, o.expires - ((s.time.season - 1) * TIME.SEASON_WEEKS + s.time.day));
    const min = this._min.has(o.n);
    const key = `${o.n}|${o.type}|${o.guests}|${weeks}|${min}|${s.money >= this.inv.partnerCost(o.type)}`;
    if (force || key !== this._key) { this._key = key; this._build(o, weeks, min); }
    this._sync();
  }

  _build(o, weeks, min) {
    const g = this.game, inv = this.inv, def = BUILDINGS[o.type], r = this.root;
    r.hidden = false;
    r.className = `ev-card inv-card${min ? ' ev-min' : ''}`;
    const name = t(`building.name.${o.type}`);
    const toggle = () => {
      if (this._min.has(o.n)) this._min.delete(o.n); else this._min.add(o.n);
      g.events.emit('sfx', { name: 'click' });
      this.refresh(true);
    };
    const head = el('div', { class: 'ev-head' }, [
      el('span', { class: 'ev-ico', html: icon('lodging', min ? 20 : 26) }),
      el('div', { class: 'ev-titles' }, [
        el('span', { class: 'ev-tag', text: t('investor.card.tag') }),
        el('b', { class: 'ev-title', text: t('investor.card.title', { type: name }) }),
        min ? el('span', { class: 'ev-mini', text: t('investor.card.weeks', { n: weeks }) }) : null,
      ]),
      el('button', {
        class: 'icon-btn ev-toggle', 'aria-label': t(min ? 'event.expand' : 'event.minimize'), title: t(min ? 'event.expand' : 'event.minimize'),
        html: min ? '&#9662;' : '&minus;', onclick: (e) => { e.stopPropagation(); toggle(); },
      }),
    ]);
    if (min) { head.addEventListener('click', toggle); r.replaceChildren(head); return; }
    // what a guest of it brings: the tax always, + the partnership share (both x WEEK_MONEY like any revenue)
    const tax = LODGING.TOURIST_TAX * (1 + LODGING.TAX_PER_STAR * (g.state.stars || 0)) * TIME.WEEK_MONEY;
    const cost = inv.partnerCost(o.type);
    const share = Math.round(o.guests * INVESTORS.PARTNER_PER_GUEST * TIME.WEEK_MONEY);
    const body = el('div', { class: 'ev-body' }, [
      el('p', { class: 'ev-text', text: t('investor.card.text', { type: name.toLowerCase(), beds: def.beds, guests: o.guests }) }),
    ]);
    const place = (deal) => {
      g.events.emit('sfx', { name: 'click' });
      this._min.add(o.n);   // folded while placing (it disappears once placed)
      g.tools?.activate('lodging', { type: o.type, deal });
      this.refresh(true);
    };
    const btns = el('div', { class: 'inv-deals' }, [
      el('button', { class: 'btn inv-deal', onclick: () => place('free') }, [
        el('b', { text: t('investor.deal.freeTitle') }),
        el('span', { text: t('investor.deal.freeText', { tax: fmtMoney(Math.round(tax * o.guests)) }) }),
      ]),
      el('button', { class: 'btn btn-primary inv-deal', disabled: !g.state.sandbox && g.state.money < cost, onclick: () => place('partner') }, [
        el('b', { text: t('investor.deal.partnerTitle', { cost: fmtMoney(cost) }) }),
        el('span', { text: t('investor.deal.partnerText', { share: fmtMoney(share) }) }),
      ]),
    ]);
    const foot = el('div', { class: 'inv-foot' }, [
      el('span', { class: 'ev-deadline', text: t('investor.card.weeks', { n: weeks }) }),
      el('button', { class: 'btn btn-small', text: t('investor.card.decline'), onclick: () => { g.economy.declineInvestorOffer(); this.refresh(true); } }),
    ]);
    body.append(btns, foot);
    r.replaceChildren(head, body);
  }

  /** stacks under the event card, else under the objective card */
  _sync() {
    const pr = this.parent.getBoundingClientRect();
    let top = 64;
    const ev = this.parent.querySelector('.ev-card:not(.inv-card)');
    const obj = this.parent.querySelector('.obj-card');
    const above = ev && !ev.hidden && ev.offsetParent ? ev : obj && obj.offsetParent ? obj : null;
    if (above) top = Math.round(uiPx(above.getBoundingClientRect().bottom - pr.top) + 8);
    if (this._top !== top) { this._top = top; this.root.style.setProperty('--ev-top', `${top}px`); }
    // not enough room above the toolbar (small screens, an event card open): fold into a pill (once per offer)
    const o = this.inv?.offer, tb = this.parent.querySelector('.toolbar');
    if (o && !this._min.has(o.n) && !this._autoMin?.has(o.n) && !this.root.hidden) {
      const limit = tb && tb.offsetParent ? tb.getBoundingClientRect().top : pr.bottom;
      if (this.root.getBoundingClientRect().bottom > limit - 4) {
        (this._autoMin ||= new Set()).add(o.n);
        this._min.add(o.n);
        this.refresh(true);
      }
    }
  }

  dispose() {
    clearInterval(this._timer);
    for (const off of this._offs) off();
    this._offs.length = 0;
    this.root.remove();
  }
}
