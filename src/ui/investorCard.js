// Investor offer card (left column, under the objective and event cards): a chalet / hotel / palace an investor
// offers (src/sim/investors.js). Two contracts, each opens the lodging tool to place the building near a village;
// "Plus tard" folds the card into a pill, "Refuser" drops the offer (no penalty). Never blocks the game.
// Same look as the event card (.ev-card); self-contained: polls a few times per second, cleans itself up.
import { el, fmtMoney } from './dom.js';
import { t, onLangChange } from '../core/i18n.js';
import { icon } from './icons.js';
import { BUILDINGS, INVESTORS, LODGING, TIME } from '../config/balance.js';

const COLOR = '#c98a3a';

export class InvestorCard {
  /** @param {object} game @param {HTMLElement} parent where the card is mounted (.left-stack) @param {HTMLElement} [uiRoot] the game UI root */
  constructor(game, parent, uiRoot) {
    this.game = game;
    this.parent = uiRoot || parent;
    this.root = el('div', { class: 'ev-card inv-card', role: 'region', 'aria-live': 'polite' });
    this.root.hidden = true;
    this.root.style.setProperty('--ev-color', COLOR);
    parent.append(this.root);
    this._key = '';
    this._min = new Set();
    this._offs = [];
    const refresh = () => this.refresh(true);
    for (const e of ['investor:offer', 'game:loaded', 'night:report']) this._offs.push(game.events.on(e, refresh));
    // money changes many times a second at high speed: rebuild only when the key changes (affordability), never on
    // every change, or a click pressed on a button and released on its replacement is lost
    this._offs.push(game.events.on('money:changed', () => this.refresh(false)));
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
    const min = this._min.has(o.n) || this._toolMin === o.n;
    // affordability is NOT part of the key: it flips as the money moves, and rebuilding would replace the button under the pointer
    const key = `${o.n}|${o.type}|${o.guests}|${weeks}|${min}`;
    if (force || key !== this._key) { this._key = key; this._build(o, weeks, min); }
    this._syncShort();
  }

  /** "can't afford it yet" look of the partnership button, toggled in place */
  _syncShort() {
    const b = this._partnerBtn, o = this.inv?.offer;
    if (!b || !o || !b.isConnected) return;
    const g = this.game;
    b.classList.toggle('inv-short', !g.state.sandbox && g.state.money < this.inv.partnerCost(o.type));
  }

  _build(o, weeks, min) {
    this._partnerBtn = null;
    const g = this.game, inv = this.inv, def = BUILDINGS[o.type], r = this.root;
    r.hidden = false;
    r.className = `ev-card inv-card${min ? ' ev-min' : ''}`;
    const name = t(`building.name.${o.type}`);
    const toggle = () => {
      if (this._toolMin === o.n) { this._toolMin = null; this._min.delete(o.n); } // opened by the player: stays open
      else if (this._min.has(o.n)) this._min.delete(o.n); else this._min.add(o.n);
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
      // partnership not affordable: say so and offer the loan (the same path as any build), instead of a dead button
      if (deal === 'partner' && !g.state.sandbox && g.state.money < cost) { g.economy.spend(cost, 'build'); return; }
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
      this._partnerBtn = el('button', { class: 'btn btn-primary inv-deal', onclick: () => place('partner') }, [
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

  /** the left column (.left-stack) is full (ui.js _fitLeft): fold into a pill, once per offer (the player may open it
   *  again). false when there is nothing to fold */
  fold() {
    const o = this.inv?.offer;
    if (!o || this.root.hidden || this._min.has(o.n) || this._autoMin?.has(o.n)) return false;
    (this._autoMin ||= new Set()).add(o.n);
    this._min.add(o.n);
    this.refresh(true);
    return true;
  }

  /** phones, a build tool in use (ui.js): `on` folds the open card into its pill, off opens it again */
  toolFold(on) {
    const o = this.inv?.offer;
    if (on) {
      if (!o || this.root.hidden || this._min.has(o.n) || this._toolMin === o.n) return;
      this._toolMin = o.n;
    } else {
      if (this._toolMin == null) return;
      this._toolMin = null;
    }
    this.refresh(true);
  }

  dispose() {
    clearInterval(this._timer);
    for (const off of this._offs) off();
    this._offs.length = 0;
    this.root.remove();
  }
}
