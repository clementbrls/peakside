// Thought feed: a small collapsible panel on the right listing the most frequent recent skier thoughts as readable
// sentences with a count (number of distinct skiers) and a tone colour. Click a line -> the camera flies to where it
// happens. Source: game.events 'skier:thought' { id, key, positive, params, x, z } (emitted by sim/skiers.js _think).
// Also owns the in-world problem icons (entities/problemIcons.js).
//
// Aggregation: events are kept in a ring buffer (last MAX_EVENTS, max WINDOW_MIN game minutes old); grouped by
// key + main param (name / diff); count = distinct skiers in the window; ranking = decayed score (half-life
// HALF_LIFE_MIN game minutes) so fresh complaints outrank old ones.
import { el } from './dom.js';
import { icon } from './icons.js';
import { t, hasKey, onLangChange } from '../core/i18n.js';
import { ProblemIcons, entityPos } from '../entities/problemIcons.js';
import { isCompact } from './layout.js';

const MAX_EVENTS = 400;
const WINDOW_MIN = 120;       // ~2 game hours
const HALF_LIFE_MIN = 50;
const SHOWN = 5;
const TICK_MS = 450;
const LS_KEY = 'peakside.feed.collapsed';
const FEED_POSITIVE = new Set(['rescued', 'patrolFast', 'foundByPatrol']);   // positive lines written as facts (feed.*), not quotes

const absMin = (tm) => ((tm.season || 0) * 400 + (tm.day || 0)) * 1440 + (tm.minutes || 0);

export class ThoughtFeed {
  constructor(game, parent) {
    this.game = game;
    this.ev = [];                 // ring of { gid, key, positive, params, id, x, z, t }
    this._dirty = true;
    this._sig = '';
    this._pos = { x: 0, z: 0 };
    // phones start with the feed folded to a small button (it would cover the mountain); the player's choice is kept
    this.collapsed = isCompact();
    try { const v = localStorage.getItem(LS_KEY); if (v != null) this.collapsed = v === '1'; } catch (e) { /* ignore */ }
    this._build(parent);
    this.icons = new ProblemIcons(game);
    this._offs = [
      game.events.on('skier:thought', (p) => this._onThought(p)),
      game.events.on('select', (p) => this.root.classList.toggle('th-shift', !!p)),
      game.events.on('game:loaded', () => { this.ev.length = 0; this._dirty = true; }),
      onLangChange(() => { this._staticText(); this._sig = ''; this._dirty = true; }),
    ];
    this._timer = setInterval(() => this._tick(), TICK_MS);
    this._tick();
  }

  _build(parent) {
    this.badgeBad = el('span', { class: 'th-badge th-bad' });
    this.badgeGood = el('span', { class: 'th-badge th-good' });
    this.titleEl = el('span', { class: 'th-title' });
    this.chev = el('span', { class: 'th-chev', html: icon('chevron', 16) });
    // speech bubble: the folded feed on phones is this icon + the badges
    this.bubble = el('span', { class: 'th-ico', html: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.6A8 8 0 1 1 21 12z"/></svg>' });
    this.head = el('button', { class: 'th-head', type: 'button', onclick: () => this._setCollapsed(!this.collapsed) },
      [this.bubble, this.titleEl, this.badgeBad, this.badgeGood, this.chev]);
    this.list = el('ul', { class: 'th-list' });
    this.root = el('div', { class: 'th-feed panel' }, [this.head, this.list]);
    parent.append(this.root);
    this._staticText();
    this._applyCollapsed();
  }

  _staticText() {
    this.titleEl.textContent = t('feed.title');
    this.head.title = t('feed.toggle');
    this.head.setAttribute('aria-label', t('feed.toggle'));
  }

  _setCollapsed(c) {
    this.collapsed = c;
    try { localStorage.setItem(LS_KEY, c ? '1' : '0'); } catch (e) { /* ignore */ }
    this._applyCollapsed();
  }

  _applyCollapsed() {
    this.root.classList.toggle('th-collapsed', this.collapsed);
    this.head.setAttribute('aria-expanded', this.collapsed ? 'false' : 'true');
  }

  _onThought(p) {
    if (!p || !p.key) return;
    const params = p.params || null;
    const main = params ? (params.name ?? params.diff ?? params.alt ?? params.sector ?? params.village ?? '') : '';
    const e = { gid: `${p.key}|${main}`, key: p.key, positive: !!p.positive, params, id: p.id, x: p.x || 0, z: p.z || 0, t: absMin(this.game.state.time) };
    this.ev.push(e);
    if (this.ev.length > MAX_EVENTS) this.ev.shift();
    this._dirty = true;
  }

  _tick() {
    const g = this.game;
    try { this.icons?.update(); } catch (e) { if (!this._iconErr) { this._iconErr = true; console.error('[feed] icons', e); } }
    const now = absMin(g.state.time);
    if (!this._dirty && now === this._lastNow) return;
    this._lastNow = now;
    this._dirty = false;
    // drop old events
    let drop = 0;
    while (drop < this.ev.length && now - this.ev[drop].t > WINDOW_MIN) drop++;
    if (drop) this.ev.splice(0, drop);
    // group
    const groups = new Map();
    for (const e of this.ev) {
      let gr = groups.get(e.gid);
      if (!gr) { gr = { gid: e.gid, key: e.key, positive: e.positive, params: e.params, ids: new Set(), score: 0, sx: 0, sz: 0, n: 0 }; groups.set(e.gid, gr); }
      gr.ids.add(e.id);
      gr.params = e.params || gr.params;      // keep the latest params
      gr.score += Math.pow(0.5, Math.max(0, now - e.t) / HALF_LIFE_MIN);
      gr.sx += e.x; gr.sz += e.z; gr.n++;
    }
    const arr = [...groups.values()].sort((a, b) => b.score - a.score).slice(0, SHOWN);
    let bad = 0, good = 0;
    for (const gr of groups.values()) { if (gr.positive) good += gr.ids.size; else bad += gr.ids.size; }
    this.badgeBad.textContent = bad ? String(bad) : '';
    this.badgeGood.textContent = good ? String(good) : '';
    this.badgeBad.style.display = bad ? '' : 'none';
    this.badgeGood.style.display = good ? '' : 'none';

    const sig = arr.map((x) => `${x.gid}:${x.ids.size}`).join(';');
    if (sig === this._sig) { this._lines = arr; return; }
    this._sig = sig;
    this._lines = arr;
    this.list.replaceChildren();
    if (!arr.length) {
      this.list.append(el('li', { class: 'th-empty', text: t('feed.empty') }));
      return;
    }
    arr.forEach((gr) => {
      const n = gr.ids.size;
      const btn = el('button', { class: `th-line ${gr.positive ? 'th-good' : 'th-bad'}`, type: 'button', title: t('feed.go'), onclick: () => this._go(this._lines.find((x) => x.gid === gr.gid) || gr) }, [
        el('span', { class: 'th-dot' }),
        el('span', { class: 'th-text', text: this._text(gr) }),
        n > 1 ? el('span', { class: 'th-n', text: t('feed.count', { n }) }) : null,
      ]);
      this.list.append(el('li', null, btn));
    });
  }

  _findByName(name) {
    if (!name) return null;
    const st = this.game.state;
    const l = st.lifts.find((x) => x.name === name);
    if (l) return { kind: 'lift', id: l.id, type: l.type };
    const p = st.pistes.find((x) => x.name === name);
    if (p) return { kind: 'piste', id: p.id };
    return null;
  }

  _text(gr) {
    const par = gr.params || {};
    if (gr.positive) {
      if (FEED_POSITIVE.has(gr.key)) return t(`feed.${gr.key}`, par);
      return `\u00ab ${t(`skier.thought.${gr.key}`, par)} \u00bb`;
    }
    let k = `feed.${gr.key}`;
    if (gr.key === 'longQueue' || gr.key === 'liftClosed') {
      const ent = this._findByName(par.name);
      const gender = ent?.type && t(`lift.gender.${ent.type}`) === 'f' ? 'f' : 'm';
      return t(`${k}.${gender}`, par);
    }
    if (hasKey(k)) return t(k, par);
    return `\u00ab ${t(`skier.thought.${gr.key}`, par)} \u00bb`;
  }

  /** fly the camera to where this line happens (named lift/piste if resolvable, else average of the events) */
  _go(gr) {
    const g = this.game;
    let x, z;
    const ent = this._findByName(gr.params && (gr.params.name ?? gr.params.alt));
    if (ent && entityPos(g, ent.kind, ent.id, this._pos)) { x = this._pos.x; z = this._pos.z; }
    else if (gr.n > 0) { x = gr.sx / gr.n; z = gr.sz / gr.n; }
    else return;
    const cc = g.cameraCtl;
    if (!cc) return;
    const dist = Math.min(cc.tDistance || cc.distance || 200, 170);
    if (typeof cc.focus === 'function') cc.focus(x, z, dist);
    else {
      cc.stopFollow?.();
      if (cc.tTarget) { cc.tTarget.x = x; cc.tTarget.z = z; }
      else if (cc.target) { cc.target.x = x; cc.target.z = z; }
      if (cc.tDistance !== undefined) cc.tDistance = dist;
    }
    if (ent) g.events.emit('select', { kind: ent.kind, id: ent.id });
    g.events.emit('sfx', { name: 'click' });
  }

  dispose() {
    clearInterval(this._timer);
    for (const off of this._offs || []) off();
    this.icons?.dispose();
    this.root?.remove();
  }
}
