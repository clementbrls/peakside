// F4 — daily event card (left column, stacked under the objective card so the centre of the screen stays free). Shows tomorrow's announced event (evening / night) or today's
// running event: illustration, title, 2–3 lines, choice buttons, and while active a tiny goal / progress line.
// Non-modal, can be minimised to a pill. Model: game.dailyEvents.describe() (src/sim/events.js).
// Self-contained: polls a few times per second and cleans itself up when the UI root goes away.
import { el } from './dom.js';
import { t, onLangChange } from '../core/i18n.js';

const ICONS = {
  beginnerClub: '<circle cx="8" cy="6.5" r="2.4"/><circle cx="16.5" cy="9" r="2"/><path d="M4 20c.4-4 2-6.5 4-6.5s3.6 2.5 4 6.5"/><path d="M13 20c.3-3 1.6-4.8 3.5-4.8S19.7 17 20 20"/><path d="M2.5 21.5h19"/>',
  journalist: '<rect x="3" y="7" width="18" height="13" rx="2.5"/><circle cx="12" cy="13.5" r="3.6"/><path d="M8.5 7l1.5-3h4l1.5 3"/><path d="M17.5 10h.01"/>',
  slalom: '<path d="M6 21V4l7 3-7 3"/><path d="M15 21V10l6 2.5-6 2.5"/>',
  festival: '<path d="M9 18V5.5l11-2.5v13"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/><path d="M9 9.5l11-2.5"/>',
  coldSnap: '<path d="M9 14.5V5a2.2 2.2 0 0 1 4.4 0v9.5a4.2 4.2 0 1 1-4.4 0z"/><path d="M11.2 9v7.5"/><path d="M19 3v6M16.4 4.5l5.2 3M21.6 4.5l-5.2 3"/>',
  thaw: '<path d="M12 3c3.5 4.6 6 7.8 6 11a6 6 0 0 1-12 0c0-3.2 2.5-6.4 6-11z"/><path d="M9.3 14.2a2.8 2.8 0 0 0 2.7 2.8"/>',
  breakdown: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3.5 17.5a2.1 2.1 0 0 0 3 3l5.8-5.8a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z"/>',
  celebrity: '<path d="M11 4.5l2.3 4.8 5.2.7-3.8 3.6.9 5.2L11 16.4l-4.6 2.4.9-5.2-3.8-3.6 5.2-.7z"/><path d="M19.5 2.5v3M18 4h3"/>',
  torchlight: '<path d="M19.5 14.5A8 8 0 1 1 9.5 4.5a6.5 6.5 0 0 0 10 10z"/><path d="M16 3.5v.01M20 7.5v.01"/>',
  inspection: '<rect x="5" y="4" width="14" height="17" rx="2.2"/><path d="M9 4V2.8h6V4"/><path d="M8.5 13l2.5 2.5 4.5-5"/>',
};
const COLORS = {
  beginnerClub: '#5cb85c', journalist: '#6c8cff', slalom: '#e05a5a', festival: '#e57bb0', coldSnap: '#4a9ee8',
  thaw: '#f0a04a', breakdown: '#e8a23a', celebrity: '#e9b938', torchlight: '#7a6fd0', inspection: '#3fa39a',
};

function svg(id, size = 26) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[id] || ICONS.celebrity}</svg>`;
}

export class EventCard {
  /**
   * @param {object} game
   * @param {HTMLElement} parent where the card is mounted (the left column, .left-stack)
   * @param {HTMLElement} [uiRoot] the game UI root (has-event class, toolbar lookups); defaults to `parent`
   */
  constructor(game, parent, uiRoot) {
    this.game = game;
    this.parent = uiRoot || parent;
    this.root = el('div', { class: 'ev-card', role: 'region', 'aria-live': 'polite' });
    this.root.hidden = true;
    parent.append(this.root);
    this._key = '';
    this._min = new Set();   // keys of minimised events
    this._goalEl = null; this._barEl = null;
    this._offs = [];
    const refresh = () => this.refresh(true);
    for (const e of ['event:announce', 'event:start', 'event:choice', 'event:result', 'game:loaded', 'night:report']) {
      this._offs.push(game.events.on(e, refresh));
    }
    this._offs.push(onLangChange(refresh));
    this._timer = setInterval(() => this.refresh(false), 400);
    this.refresh(true);
  }

  get sys() { return this.game.dailyEvents || null; }

  /** @param {boolean} force rebuild the card even when nothing structural changed */
  refresh(force) {
    if (!this.root.isConnected && this._built) { this.dispose(); return; }
    this._built = true;
    let v = null;
    try { v = this.sys ? this.sys.describe() : null; } catch (e) { v = null; }
    if (!v) { this._hide(); return; }
    const evKey = `${v.id}:${v.season}:${v.day}`;
    this._evKey = evKey;
    // lead: once read (8 s, not hovered) a card without a pending choice folds itself into a pill
    const seenKey = `${evKey}|${v.when}`;
    if (this._seenKey !== seenKey) { this._seenKey = seenKey; this._seenAt = performance.now(); }
    else if (!v.choices.length && !this._min.has(evKey) && !this._autoMin?.has(seenKey) && !this.root.matches(':hover')
      && performance.now() - this._seenAt > 8000) {
      (this._autoMin ||= new Set()).add(seenKey);
      this._min.add(evKey);
    }
    const key = `${evKey}|${v.when}|${v.status || ''}|${v.choices.map((c) => c.id + c.label).join(',')}|${v.text}|${this._min.has(evKey)}|${this._toolMin === evKey}`;
    if (force || key !== this._key) { this._key = key; this._build(v, evKey); }
    else { this._updateGoal(v); this._sync(); }
  }

  _hide() {
    if (!this.root.hidden) { this.root.hidden = true; this.root.replaceChildren(); this._key = ''; }
    this.parent.classList.remove('has-event');
  }

  _build(v, evKey) {
    // a pending choice keeps the card open, except while a build tool is in use on a phone (toolFold)
    const min = (this._min.has(evKey) && !v.choices.length) || this._toolMin === evKey;
    const r = this.root;
    r.hidden = false;
    r.className = `ev-card ev-${v.when}${min ? ' ev-min' : ''}`;
    r.style.setProperty('--ev-color', COLORS[v.id] || 'var(--accent)');
    const toggle = () => {
      if (this._toolMin === evKey) { this._toolMin = null; this._min.delete(evKey); } // opened by the player: stays open
      else if (this._min.has(evKey)) this._min.delete(evKey); else this._min.add(evKey);
      this.game.events.emit('sfx', { name: 'click' });
      this.refresh(true);
    };
    const head = el('div', { class: 'ev-head' }, [
      el('span', { class: 'ev-ico', html: svg(v.id, min ? 20 : 26) }),
      el('div', { class: 'ev-titles' }, [
        el('span', { class: 'ev-tag', text: t(v.when === 'today' ? 'event.tag.today' : 'event.tag.tomorrow') }),
        el('b', { class: 'ev-title', text: v.title }),
      ]),
      v.choices.length && !min ? null : el('button', {
        class: 'icon-btn ev-toggle', 'aria-label': t(min ? 'event.expand' : 'event.minimize'), title: t(min ? 'event.expand' : 'event.minimize'),
        html: min ? '&#9662;' : '&minus;', onclick: (e) => { e.stopPropagation(); toggle(); },
      }),
    ]);
    if (min) {
      head.addEventListener('click', toggle);
      r.replaceChildren(head);
      this._goalEl = null; this._barEl = null;
      this._mini = el('span', { class: 'ev-mini' });
      head.querySelector('.ev-titles').append(this._mini);
      this._updateGoal(v);
      this._sync();
      return;
    }
    this._mini = null;
    const body = el('div', { class: 'ev-body' });
    body.append(el('p', { class: 'ev-text', text: v.text }));
    if (v.hint && (v.when === 'today' || v.choices.length === 0)) body.append(el('p', { class: 'ev-hint', text: v.hint }));
    if (v.status) body.append(el('div', { class: 'ev-status', text: v.status }));
    this._goalEl = el('span', { class: 'ev-goal-text' });
    this._barEl = el('i');
    const goal = el('div', { class: 'ev-goal' }, [this._goalEl, el('div', { class: 'ev-bar' }, this._barEl)]);
    goal.hidden = true;
    this._goalBox = goal;
    body.append(goal);
    if (v.choices.length) {
      const btns = el('div', { class: 'ev-btns' });
      for (const c of v.choices) {
        btns.append(el('button', {
          class: `btn ${c.primary ? 'btn-primary' : ''}`, text: c.label,
          onclick: () => { if (this.sys && this.sys.choose(c.id)) this.refresh(true); },
        }));
      }
      body.append(btns);
      if (v.deadline) body.append(el('div', { class: 'ev-deadline', text: v.deadline }));
    }
    r.replaceChildren(head, body);
    this._updateGoal(v);
    this._sync();
  }

  _updateGoal(v) {
    const g = v.goal;
    if (this._mini) { this._mini.textContent = g ? g.text : (v.status || ''); this._mini.classList.toggle('ok', !!(g && g.ok)); return; }
    if (!this._goalBox) return;
    this._goalBox.hidden = !g;
    if (!g) return;
    if (this._goalEl.textContent !== g.text) this._goalEl.textContent = g.text;
    this._goalBox.classList.toggle('ok', g.ok);
    this._barEl.style.width = `${Math.round(g.frac * 100)}%`;
  }

  /** folds the open card into its pill (the left column is full: ui.js _fitLeft), once per event (the player may open
   *  it again); false when there is nothing to fold */
  fold() {
    const k = this._evKey;
    if (this.root.hidden || !k || this._min.has(k) || this._fitMin?.has(k)) return false;
    (this._fitMin ||= new Set()).add(k);
    this._min.add(k);
    this.refresh(true);
    return true;
  }

  /** phones, a build tool in use (ui.js): `on` folds the open card into its pill, off opens it again (unless the player
   *  opened or folded it meanwhile) */
  toolFold(on) {
    const k = this._evKey;
    if (on) {
      if (!k || this.root.hidden || this._toolMin === k || this.root.classList.contains('ev-min')) return;
      this._toolMin = k;
    } else {
      if (!this._toolMin) return;
      this._toolMin = null;
    }
    this.refresh(true);
  }

  /** the left column (.left-stack) stacks the cards; this only flags that an event card is showing */
  _sync() {
    this.parent.classList.add('has-event');
  }

  dispose() {
    clearInterval(this._timer);
    for (const off of this._offs) off();
    this._offs.length = 0;
    this.root.remove();
    this.parent.classList.remove('has-event');
  }
}
