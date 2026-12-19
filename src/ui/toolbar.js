// Bottom dock: category buttons (tools), info overlays, actions and panel buttons (emit `ui:open`).
// Lifts / buildings / decorations open an "asset drawer" of item cards just above the dock.
import { el, fmtMoneyShort, isTyping } from './dom.js';
import { icon, itemArt } from './icons.js';
import { t, hasKey, onLangChange } from '../core/i18n.js';
import { ensureUndo } from '../core/undo.js';
import { LIFTS, LIFT_ORDER, BUILDINGS, BUILDING_ORDER, DECORATIONS, PATROL, LIFT_UPKEEP, TRAVEL, liftFleetFactor } from '../config/balance.js';
import * as THREE from 'three';
import { fmtAlt, fmtAltRange, modalCount, topFeedback, feedbackPlace, showPlace } from './kit.js';
import { dispM, dispScale } from '../world/altitude.js';
import { uiPx } from './uiScale.js';
import { MOOD_STOPS } from '../sim/skiers.js';
import { isCompact } from './layout.js';
import { gapText, pinGoal, isGoal } from './goal.js';

// keyboard hints in the tooltips only where there is a keyboard-ish pointer (not on phones / tablets)
const KB = typeof matchMedia === 'function' && matchMedia('(any-pointer: fine)').matches;

let _maxH = 0; // terrain top of the current game (summit restaurant: minimum altitude shown in real metres)

const perH = (L) => Math.round((L.seats / L.interval) * TRAVEL.PACE * 3600); // x the map's pace (balance.js)
const stars4 = (n) => '★'.repeat(n) + '☆'.repeat(Math.max(0, 4 - n));
const perDay = (n) => `${fmtMoneyShort(n)}${t('building.tip.perDay')}`;
/** card model builders: rows = compact stats on the card, more = extra stats shown in the hover detail */
const liftItem = (id, fleet = 1) => {
  const L = LIFTS[id];
  return {
    id, cost: L.cost, stars: L.stars,
    rows: [[t('ui.card.flow'), `${perH(L)}/h`], [t('ui.card.maxLen'), `${dispM(L.maxLen)} m`], [t('ui.card.maxRise'), `${dispM(L.maxRise)} m`], [t('ui.card.comfort'), stars4(L.comfort)]],
    // upkeep follows the length (balance.liftUpkeep): the card gives it at the reference length, the tool for the real one
    more: [[t('ui.card.upkeepAt', { len: dispM(LIFT_UPKEEP.REF_LEN[id] || 0) }), perDay(L.upkeep * fleet)], [t('ui.card.perMeter'), `${fmtMoneyShort(L.costPerM / dispScale())}/m`], L.windClosed ? [t('ui.card.wind'), '⚠'] : null],
  };
};
const buildingItem = (id) => {
  const B = BUILDINGS[id];
  if (B.base) {
    // arrival base (parking): no capacity / need / meal price, it brings skiers in
    return {
      id, cost: B.cost, stars: B.stars, desc: t(`building.desc.${id}`),
      rows: [[t('ui.card.spaces'), String(B.spaces)], [t('ui.card.arrivals'), t('ui.card.arrivalsVal', { pct: Math.round(B.arrivals * 100) })], [t('ui.card.upkeep'), perDay(B.upkeep)]],
      more: B.road ? [[t('ui.card.road'), t('ui.card.roadVal', { m: B.road })]] : [],
    };
  }
  if (B.patrollers || B.careBeds) {
    return {
      id, cost: B.cost, stars: B.stars, desc: t(`building.desc.${id}`),
      rows: [B.patrollers ? [t('patrol.card.patrollers'), String(B.patrollers)] : [t('patrol.card.beds'), String(B.careBeds)],
        [t('ui.card.upkeep'), perDay(B.upkeep)]],
      more: B.healMin ? [[t('patrol.card.heal'), `${B.healMin} min`]] : [],
    };
  }
  return {
    id, cost: B.cost, stars: B.stars, desc: t(`building.desc.${id}`),
    rows: [[t('ui.card.capacity'), t('ui.card.capacityVal', { n: B.capacity })], [t('ui.card.serves'), t(`ui.need.${B.need}`)], [t('ui.card.upkeep'), perDay(B.upkeep)], [t('ui.card.mood'), `+${B.mood}`]],
    more: [[t('building.tip.price'), fmtMoneyShort(B.price)], B.minAltitudeRatio ? [t('building.tip.minAltitude'), `≥ ${fmtAlt(B.minAltitudeRatio * _maxH)}`] : null],
  };
};
const decoItem = (id) => {
  const D = DECORATIONS[id];
  return { id, cost: D.cost, stars: D.stars || 0, desc: t(`deco.desc.${id}`), rows: [[t('ui.card.mood'), `+${D.mood}`], [t('ui.card.radius'), `${dispM(D.radius)} m`]], more: [] };
};

/** tool buttons. `menu` = drawer items source; `tool` = ToolManager id for direct buttons; `optional` = only shown if the tool is registered */
const TOOLS = [
  { id: 'select', icon: 'select', tool: 'select' },
  { id: 'piste', icon: 'piste', tool: 'piste' },
  // upkeep as it would be with one more lift (big networks: economies of scale, balance.liftFleetFactor)
  { id: 'lift', icon: 'lift', menu: (g) => { const f = liftFleetFactor(((g && g.state.lifts) || []).length + 1); return LIFT_ORDER.map((id) => liftItem(id, f)); } },
  { id: 'building', icon: 'building', menu: (g) => BUILDING_ORDER.filter((id) => id !== 'parking' || g?.road?.enabled).map(buildingItem) }, // parking: maps with a road only
  { id: 'decoration', icon: 'decor', menu: () => Object.keys(DECORATIONS).map(decoItem) },
  { id: 'demolish', icon: 'demolish', tool: 'demolish' },
];
const OVERLAYS = [{ id: 'slope', icon: 'slope' }, { id: 'snow', icon: 'snow' }, { id: 'alt', icon: 'alt' }, { id: 'patrol', icon: 'patrol' }, { id: 'mood', icon: 'mood' }];
const SVG_ATTR = 'class="ico" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
const EXTRA_ICONS = {
  undo: `<svg ${SVG_ATTR}><path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg>`,
  more: `<svg ${SVG_ATTR}><circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/></svg>`,
  queue: `<svg ${SVG_ATTR}><circle cx="6" cy="8" r="2.2"/><circle cx="12.5" cy="8" r="2.2"/><circle cx="19" cy="8" r="2.2"/><path d="M3 20v-4a3 3 0 0 1 6 0v4M9.5 20v-4a3 3 0 0 1 6 0v4M16 20v-4a3 3 0 0 1 6 0v4"/></svg>`,
};
const PANELS = [
  { id: 'station', icon: 'station' },
  { id: 'finances', icon: 'finance' },
  { id: 'bank', icon: 'bank' },
  { id: 'menu', icon: 'menu' },
];

export class Toolbar {
  constructor(game, parent) {
    this.game = game;
    _maxH = game.terrain?.maxHeight || 0;
    this.openMenu = null;
    this.buttons = {};
    this._build(parent);
    this._offs = [
      game.events.on('tool:changed', ({ id, opts }) => { this._activeType = opts?.type || null; this._setActive(id); }),
      game.events.on('overlay:changed', ({ mode }) => this._setOverlay(mode)),
      game.events.on('queues:toggled', () => this._syncActions()),
      game.events.on('undo:changed', () => this._syncActions()),
      onLangChange(() => this._refreshLabels()),
      game.events.on('stars:changed', () => this._syncPatrolOverlay()),
      game.events.on('game:loaded', () => this._syncPatrolOverlay()),
    ];
    this._outside = (e) => {
      if (this.openMenu && !this.root.contains(e.target)) this._closeMenu();
      if (this.moreOpen && !this.extraEl.contains(e.target) && !this.moreBtn.contains(e.target)) this._setMore(false);
    };
    window.addEventListener('pointerdown', this._outside);
    // Escape closes the drawer first (and is consumed, so the tool is not also reset to "select")
    this._esc = (e) => { if (e.key === 'Escape' && this.openMenu) { this._closeMenu(); e.stopImmediatePropagation(); e.preventDefault(); } };
    window.addEventListener('keydown', this._esc, true);
    // number keys (physical: AZERTY works without Shift) = tool buttons in order, as Factorio's quickbar.
    // The same key again closes a drawer; on an already active direct tool it does nothing (a trace is kept).
    this._digit = (e) => {
      if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.repeat || modalCount() > 0) return;
      const m = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
      const def = m && TOOLS[+m[1] - 1];
      const b = def && this.buttons[def.id];
      if (!b || b.hidden) return;
      e.preventDefault();
      if (def.tool && this.game.tools?.active === def.tool) { this._closeMenu(); return; }
      this._onTool(def, b);
    };
    window.addEventListener('keydown', this._digit);
    this._refreshLabels();
    this._syncPatrolOverlay();
    this._setActive(game.tools?.active || 'select');
    this._undoTimer = setInterval(() => this._syncActions(), 1000);
    this._syncOptional();
    this._syncActions();
  }

  _syncActions() {
    const b = this.buttons;
    if (!b.undo) return;
    const left = ensureUndo(this.game).secondsLeft();
    b.undo.disabled = left <= 0;
    b.undo.style.opacity = left > 0 ? '' : '0.4';
    b.undo.title = left > 0 ? t('panel.undo.hint', { s: left }) : t('panel.undo.none');
    b.queues.classList.toggle('active', !!this.game.networkMarkers?.queueLabelsOn());
    this._syncMore();
    this._syncOptional();
    this._syncAfford();
    this._syncScrollHint();
  }

  /** optional tool buttons only exist in the UI when another module registered that tool (none at the moment) */
  _syncOptional() {
    for (const def of TOOLS) {
      if (!def.optional) continue;
      const has = !!(this.game.tools?.get?.(def.tool) || this.game.tools?.tools?.has?.(def.tool));
      const b = this.buttons[def.id];
      if (b && b.hidden === has) { b.hidden = !has; if (has) this._refreshLabels(); }
    }
  }

  /** red price when the player cannot afford a card (cheap, runs with the 1 s timer) */
  _syncAfford() {
    if (!this.openMenu) return;
    const st = this.game.state;
    for (const c of this.menuEl.querySelectorAll('.tb-card')) {
      c.classList.toggle('poor', !st.sandbox && Number(c.dataset.cost) > st.money && !c.classList.contains('locked'));
    }
  }

  _btn(def, kind) {
    const b = el('button', { class: `tb-btn tb-${kind}`, 'data-id': def.id, html: icon(def.icon, 24) });
    b.append(el('span', { class: 'tb-label' }));
    return b;
  }

  _build(parent) {
    this.root = el('div', { class: 'toolbar' });
    const grpTools = el('div', { class: 'tb-group' });
    for (const def of TOOLS) {
      const b = this._btn(def, 'tool');
      b.onclick = () => this._onTool(def, b);
      if (def.menu) b.classList.add('has-menu');
      if (def.optional) b.hidden = true;
      this.buttons[def.id] = b;
      grpTools.append(b);
    }
    const grpOv = el('div', { class: 'tb-group' });
    for (const def of OVERLAYS) {
      const b = this._btn(def, 'overlay');
      b.onclick = () => {
        const cur = this.game.terrain.overlay;
        this.game.terrain.setOverlay(cur === def.id ? 'none' : def.id);
        this.game.events.emit('sfx', { name: 'click' });
      };
      this.buttons[`ov:${def.id}`] = b;
      grpOv.append(b);
    }
    const grpAct = el('div', { class: 'tb-group' });
    const bUndo = el('button', { class: 'tb-btn tb-action', 'data-id': 'undo', html: EXTRA_ICONS.undo });
    bUndo.append(el('span', { class: 'tb-label' }));
    bUndo.onclick = () => ensureUndo(this.game).undo();
    this.buttons.undo = bUndo;
    const bQueue = el('button', { class: 'tb-btn tb-action', 'data-id': 'queues', html: EXTRA_ICONS.queue });
    bQueue.append(el('span', { class: 'tb-label' }));
    bQueue.onclick = () => {
      const mk = this.game.networkMarkers;
      mk?.setQueueLabels(!mk.queueLabelsOn());
      this.game.events.emit('sfx', { name: 'click' });
    };
    this.buttons.queues = bQueue;
    grpAct.append(bUndo, bQueue);
    const grpPanels = el('div', { class: 'tb-group' });
    for (const def of PANELS) {
      const b = this._btn(def, 'panel');
      b.onclick = () => {
        this._closeMenu();
        this.game.events.emit('sfx', { name: 'click' });
        this.game.events.emit('ui:open', { panel: def.id });
      };
      this.buttons[`panel:${def.id}`] = b;
      grpPanels.append(b);
    }
    // phones (compact layout, ui/layout.js): only the build tools stay in the bar, the rest opens from "More" as a
    // sheet above it. Wide screens: .tb-extra is display: contents, i.e. the groups sit in the bar as before.
    this.moreBtn = el('button', { class: 'tb-btn tb-more', 'data-id': 'more', html: EXTRA_ICONS.more, 'aria-expanded': 'false' });
    this.moreBtn.append(el('span', { class: 'tb-label' }));
    this.moreBtn.onclick = () => { this._closeMenu(); this._setMore(!this.moreOpen); this.game.events.emit('sfx', { name: 'click' }); };
    this.moreOpen = false;
    this.extraEl = el('div', { class: 'tb-extra' }, [el('div', { class: 'tb-sep' }), grpOv, el('div', { class: 'tb-sep' }), grpAct, el('div', { class: 'tb-sep' }), grpPanels]);
    // a choice in the sheet closes it (the overlay / panel it opened is the feedback)
    this.extraEl.addEventListener('click', (e) => { if (e.target.closest?.('button')) setTimeout(() => this._setMore(false), 0); });
    this.root.append(grpTools, this.moreBtn, this.extraEl);
    this.grpTools = grpTools;
    grpTools.addEventListener('scroll', () => this._syncScrollHint(), { passive: true });
    if (typeof ResizeObserver === 'function') { this._ro = new ResizeObserver(() => this._syncScrollHint()); this._ro.observe(grpTools); }
    this.root.addEventListener('click', (e) => { e.target.closest?.('button')?.blur(); });
    this.menuEl = el('div', { class: 'tb-menu', role: 'dialog', style: 'display:none' });
    this.root.append(this.menuEl);
    parent.append(this.root);
  }

  _refreshLabels() {
    TOOLS.forEach((def, i) => {
      const b = this.buttons[def.id];
      const label = this._toolLabel(def);
      const tip = def.optional && hasKey(`ui.tool.${def.id}.hint`) ? `${label} \u2014 ${t(`ui.tool.${def.id}.hint`)}` : label;
      b.title = KB ? `${tip} [${i + 1}]` : tip;
      b.querySelector('.tb-label').textContent = label;
    });
    for (const def of OVERLAYS) {
      const b = this.buttons[`ov:${def.id}`];
      b.title = t(`ui.overlay.${def.id}.tip`);
      b.querySelector('.tb-label').textContent = t(`ui.overlay.${def.id}`);
    }
    this.buttons.undo.title = t('panel.undo.hint', { s: ensureUndo(this.game).secondsLeft() });
    this.buttons.undo.querySelector('.tb-label').textContent = t('panel.undo');
    this.buttons.queues.title = t('lift.queues.hint');
    this.buttons.queues.querySelector('.tb-label').textContent = t('lift.queues');
    for (const def of PANELS) {
      const b = this.buttons[`panel:${def.id}`];
      b.title = t(`ui.panel.${def.id}`);
      b.querySelector('.tb-label').textContent = t(`ui.panel.${def.id}`);
    }
    this.moreBtn.title = t('ui.tool.more');
    this.moreBtn.querySelector('.tb-label').textContent = t('ui.tool.more');
    if (this.openMenu) this._renderMenu(this.openMenu);
    if (this._legendMode) this._renderLegend(this._legendMode);
  }

  _setMore(open) {
    this.moreOpen = !!open;
    this.root.classList.toggle('more-open', this.moreOpen);
    this.moreBtn.setAttribute('aria-expanded', this.moreOpen ? 'true' : 'false');
    this._syncMore();
  }

  /** "More" shows a dot while a map overlay from its sheet is on (slope, snow, altitude, patrol) */
  _syncMore() {
    this.moreBtn?.classList.toggle('has-active', !!this.extraEl?.querySelector('.tb-overlay.active'));
  }

  /** phones: the build tools scroll sideways when they do not fit; fade the right edge while more is hidden there */
  _syncScrollHint() {
    const g = this.grpTools;
    if (g) g.classList.toggle('scroll-more', g.scrollWidth - g.clientWidth - g.scrollLeft > 4);
  }

  _toolLabel(def) {
    const k = `ui.tool.${def.id}`;
    if (hasKey(k)) return t(k);
    return def.id;
  }

  _onTool(def, btn) {
    this.game.events.emit('sfx', { name: 'click' });
    if (def.menu) {
      if (this.openMenu === def.id) this._closeMenu(); else this._openMenu(def, btn);
      return;
    }
    this._closeMenu();
    this.game.tools.activate(def.tool);
  }

  _openMenu(def, btn) {
    this._setMore(false);
    this._menuBtn?.classList.remove('menu-open');
    this.openMenu = def.id;
    this._menuBtn = btn;
    btn.classList.add('menu-open');
    this.root.parentElement?.classList.add('flyout-open'); // hides the tool panels while a drawer is open
    this._renderMenu(def.id, true);
  }

  _closeMenu() {
    this.openMenu = null;
    this._menuBtn?.classList.remove('menu-open');
    this.menuEl.style.display = 'none';
    this.root.parentElement?.classList.remove('flyout-open');
  }

  _card(def, it, i) {
    const state = this.game.state;
    const locked = !state.sandbox && it.stars > state.stars;
    const name = t(`ui.item.${it.id}`);
    const current = this.game.tools?.active === def.id && this._activeType === it.id;
    const poor = !locked && !state.sandbox && it.cost > state.money;
    const card = el('button', { class: `tb-card${locked ? ' locked' : ''}${current ? ' current' : ''}${poor ? ' poor' : ''}`, 'data-id': it.id, 'data-cost': it.cost, style: `--i:${i}` }, [
      el('span', { class: `tb-art tb-art-${def.id}`, html: itemArt(it.id, 44) }),
      locked ? el('span', { class: 'tb-lock-badge', html: `${icon('lock', 13)}<span>${it.stars}\u2605</span>` }) : null,
      el('span', { class: 'tb-card-name', text: name }),
      el('span', { class: 'tb-card-price' }, [
        locked ? el('span', { class: 'tb-lock', html: `${icon('lock', 14)}<span>${t('ui.card.unlock', { n: it.stars })}</span>` }) : el('span', { class: 'tb-cost', text: it.cost > 0 ? fmtMoneyShort(it.cost) : t('ui.card.free') }),
      ]),
      el('span', { class: 'tb-card-stats' }, it.rows.map(([k, v]) => el('span', { class: 'tb-stat' }, [el('span', { class: 'k', text: k }), el('span', { class: 'v', text: v })]))),
    ]);
    if (locked) card.title = t('ui.requiresStars', { n: it.stars });
    const show = () => this._showDetail(it, name, locked, def.id);
    card.addEventListener('pointerenter', show);
    card.addEventListener('focus', show);
    card.onclick = () => {
      if (locked) {
        this.game.events.emit('toast', { text: t('ui.requiresStars', { n: it.stars }), kind: 'bad' });
        this.game.events.emit('sfx', { name: 'error' });
        return;
      }
      this._closeMenu();
      this.game.events.emit('sfx', { name: 'click' });
      this.game.tools.activate(def.id, { type: it.id });
    };
    return card;
  }

  _showDetail(it, name, locked, tool) {
    if (!this.detailEl) return;
    const g = this.game;
    const extra = (it.more || []).filter(Boolean);
    const lines = [el('b', { text: name })];
    if (it.desc) lines.push(el('span', { class: 'tb-d-desc', text: it.desc }));
    if (locked) lines.push(el('span', { class: 'tb-d-lock', text: t('ui.requiresStars', { n: it.stars }) }));
    else if (extra.length) lines.push(el('span', { class: 'tb-d-stats' }, extra.map(([k, v]) => el('span', {}, [`${k} `, el('em', { text: v })]))));
    // too expensive: what is missing and how long saving it takes (src/ui/goal.js); buildings / decorations have a fixed
    // price, so they can be pinned as the goal (or borrowed) from here; a lift's price depends on its length (its tool)
    const f = !locked && !g.state.sandbox && it.cost > 0 ? g.economy?.funding?.(it.cost) : null;
    if (f) {
      lines.push(el('span', { class: 'tb-d-gap', text: gapText(f) }));
      if (tool !== 'lift') {
        const target = { tool, type: it.id, cost: it.cost };
        const pinned = isGoal(g, target);
        lines.push(el('span', { class: 'tb-d-btns' }, [
          f.loan && f.safe ? el('button', { class: 'btn btn-small btn-primary', text: t('goal.borrow', { amount: fmtMoneyShort(f.loan), weekly: fmtMoneyShort(f.loanWeekly) }), onclick: () => { this._closeMenu(); g.events.emit('bank:borrowAsk', { amount: f.loan }); } }) : null,
          el('button', { class: 'btn btn-small', text: t(pinned ? 'goal.aimed' : 'goal.aim'), disabled: pinned, onclick: () => { pinGoal(g, target); this._showDetail(it, name, locked, tool); } }),
        ]));
      }
    }
    this.detailEl.replaceChildren(...lines);
    this.detailEl.classList.add('on');
  }

  _renderMenu(id, animate = false) {
    const def = TOOLS.find((d) => d.id === id);
    const menu = this.menuEl;
    const keep = this.cardsEl?.scrollLeft || 0;
    this.cardsEl = el('div', { class: 'tb-cards' }, def.menu(this.game).map((it, i) => this._card(def, it, i)));
    this.detailEl = el('div', { class: 'tb-detail' });
    this.detailEl.textContent = t('ui.card.hover');
    const head = el('div', { class: 'tb-drawer-head' }, [
      el('span', { class: 'tb-drawer-ico', html: icon(def.icon, 20) }),
      el('span', { class: 'tb-drawer-title', text: t(`ui.tool.${def.id}`) }),
      el('span', { class: 'tb-drawer-sub', text: t(`ui.drawer.sub.${def.id}`) }),
      el('button', { class: 'icon-btn tb-drawer-x', 'aria-label': t('ui.drawer.close'), title: t('ui.drawer.close'), html: '&times;', onclick: () => this._closeMenu() }),
    ]);
    menu.replaceChildren(head, this.cardsEl, this.detailEl);
    menu.classList.toggle('no-anim', !animate);
    menu.style.display = '';
    this.cardsEl.scrollLeft = keep;
    this._placeMenu();
  }

  _placeMenu() {
    const menu = this.menuEl;
    if (isCompact()) { menu.style.left = ''; return; } // phones: CSS full-width sheet
    const br = this._menuBtn.getBoundingClientRect();
    const rr = this.root.getBoundingClientRect();
    const w = menu.getBoundingClientRect().width;   // screen px (GUI scale); converted back with uiPx
    let left = rr.left + rr.width / 2 - w / 2;
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    menu.style.left = `${uiPx(left - rr.left)}px`;
    const cx = br.left + br.width / 2 - left; // notch under the category button
    menu.style.setProperty('--notch', `${uiPx(Math.max(22, Math.min(w - 22, cx)))}px`);
  }

  _setActive(toolId) {
    this._closeMenu();
    toolId = this.game.tools?.active || toolId; // single source of truth: exactly one tool is highlighted
    for (const def of TOOLS) {
      const id = def.id;
      if (!this.buttons[id]) continue;
      const active = def.tool ? def.tool === toolId : id === toolId;
      this.buttons[id].classList.toggle('active', active);
    }
  }

  /** the ski patrol overlay button only exists once the patrol is unlocked (PATROL.UNLOCK_STARS) */
  _syncPatrolOverlay() {
    const b = this.buttons['ov:patrol'];
    if (!b) return;
    const on = this.game.skiers?.patrolUnlocked?.() !== false;
    b.hidden = !on;
    if (!on && this.game.terrain?.overlay === 'patrol') this.game.terrain.setOverlay('none');
  }

  _setOverlay(mode) {
    for (const def of OVERLAYS) this.buttons[`ov:${def.id}`].classList.toggle('active', mode === def.id);
    this._syncMore();
    this._showLegend(mode === 'snow' || mode === 'slope' || mode === 'alt' || mode === 'patrol' || mode === 'mood' ? mode : null);
    this._altProbe(mode === 'alt');
  }

  /** 'alt' overlay: a chip that follows the cursor with the altitude of the ground under it (+ the legend row) */
  _altProbe(on) {
    const dom = this.game.renderer?.domElement;
    if (!on) {
      if (this._altMove) { window.removeEventListener('pointermove', this._altMove); this._altMove = null; }
      this._altChip?.remove(); this._altChip = null;
      return;
    }
    if (this._altMove || !dom) return;
    const rc = new THREE.Raycaster(), ndc = new THREE.Vector2(), out = { x: 0, y: 0, z: 0 };
    this._altChip = el('div', { class: 'alt-chip', style: { display: 'none' } });
    this.root.parentElement?.append(this._altChip);
    let raf = 0, ev = null;
    const run = () => {
      raf = 0;
      const chip = this._altChip, g = this.game;
      if (!chip || !ev) return;
      const r = dom.getBoundingClientRect();
      const hit = ev.target === dom && r.width > 0 && (ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1), rc.setFromCamera(ndc, g.camera), g.terrain.raycast(rc, out));
      if (!hit) { chip.style.display = 'none'; if (this._altLive) this._altLive.textContent = '—'; return; }
      const txt = fmtAlt(hit.y);
      chip.textContent = txt;
      chip.style.display = '';
      const pr = this.root.parentElement.getBoundingClientRect();
      chip.style.left = `${uiPx(ev.clientX - pr.left) + 14}px`;
      chip.style.top = `${uiPx(ev.clientY - pr.top) + 14}px`;
      if (this._altLive) this._altLive.textContent = txt;
    };
    this._altMove = (e) => { ev = e; if (!raf) raf = requestAnimationFrame(run); };
    window.addEventListener('pointermove', this._altMove, { passive: true });
  }

  _showLegend(mode) {
    this._legendMode = mode;
    if (!mode) { this.legendEl?.remove(); this.legendEl = null; return; }
    if (!this.legendEl) {
      this.legendEl = el('div', { class: 'legend-card panel' });
      this.root.parentElement?.append(this.legendEl);
    }
    this._renderLegend(mode);
  }

  _renderLegend(mode) {
    const k = (s) => t(`ui.legend.${mode}.${s}`);
    const head = el('div', { class: 'legend-head' }, [
      el('b', { text: k('title') }),
      el('button', { class: 'icon-btn legend-x', 'aria-label': t('ui.legend.close'), title: t('ui.legend.close'), html: '&times;', onclick: () => this.game.terrain.setOverlay('none') }),
    ]);
    const kids = [head, el('div', { class: 'legend-desc', text: k('desc') })];
    if (mode === 'alt') {
      const H = this.game.terrain.heights;
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < H.length; i++) { const h = H[i]; if (h < lo) lo = h; if (h > hi) hi = h; }
      this._altLive = el('b', { text: '—' });
      kids.push(el('div', { class: 'kvs' }, [
        el('div', { class: 'kv' }, [el('span', { class: 'kv-lab', text: k('cursor') }), this._altLive]),
        el('div', { class: 'kv' }, [el('span', { class: 'kv-lab', text: k('range') }), el('b', { text: fmtAltRange(lo, hi) })]),
      ]));
    } else if (mode === 'patrol') {
      const B = PATROL.COVER_BANDS_MIN;
      const sw = [['fast', '#5cb85c', B[0]], ['ok', '#f2c94c', B[1]], ['slow', '#f08a4b', B[2]], ['none', '#e05a5a', B[2]]];
      kids.push(el('div', { class: 'legend-list' }, sw.map(([id, c, n]) => el('div', { class: 'legend-row' }, [el('i', { style: { background: c } }), el('span', { text: t(`ui.legend.patrol.${id}`, { n }) })]))));
    } else if (mode === 'mood') {
      // live counts of the skiers on the slopes by mood + the week's top complaint (camera to it when it has a place)
      // same scale as the jackets (skiers.js MOOD_STOPS: red 30, yellow 55, green 80 over 0..100)
      const grad = MOOD_STOPS.map(([m, c]) => `${c} ${m}%`).join(', ');
      this._moodRows = ['bad', 'ok', 'good'].map((id) => ({ id, lab: el('span') }));
      this._moodTop = el('div', { class: 'legend-top', hidden: true });
      this._moodSig = '';
      kids.push(el('div', { class: 'legend-scale', style: { background: `linear-gradient(90deg, ${grad})` } }),
        el('div', { class: 'legend-ticks' }, this._moodRows.map((r) => r.lab)), this._moodTop);
      this._refreshMood();
    } else if (mode === 'snow') {
      kids.push(el('div', { class: 'legend-scale' }));
      kids.push(el('div', { class: 'legend-ticks' }, ['bad', 'mid', 'good', 'great'].map((x) => el('span', { text: k(x) }))));
    } else {
      const sw = [['green', '#5cb85c'], ['blue', '#4a86e8'], ['red', '#e05a5a'], ['black', '#2b2b33'], ['rock', '#8f90a6']];
      kids.push(el('div', { class: 'legend-list' }, sw.map(([id, c]) => el('div', { class: 'legend-row' }, [el('i', { style: { background: c } }), el('span', { text: k(id) })]))));
    }
    kids.push(el('div', { class: 'legend-why', text: k('why') }), el('div', { class: 'legend-todo', text: k('todo') }));
    this.legendEl.replaceChildren(...kids);
  }

  /** 'mood' legend: counts by mood and the top complaint, refreshed every second while it is open */
  _refreshMood() {
    clearTimeout(this._moodTimer);
    if (this._legendMode !== 'mood' || !this.legendEl) return;
    const g = this.game, n = [0, 0, 0];
    for (const a of g.skiers?.agents || []) if (a.active && a.vis) n[a.mood >= 62 ? 2 : a.mood >= 38 ? 1 : 0]++;   // ui/kit.js moodKind
    this._moodRows.forEach((r, i) => { const tx = t(`ui.legend.mood.${r.id}`, { n: n[i] }); if (r.lab.textContent !== tx) r.lab.textContent = tx; });
    const top = topFeedback(g, 'complaint', g.state.stats.today.complaints, 1)[0];
    const sig = top ? `${top.key}|${top.text}` : '';
    if (sig !== this._moodSig) {
      this._moodSig = sig;
      const place = top && feedbackPlace(g, { key: top.key });
      const kids = top ? [el('span', { text: t('ui.legend.mood.top', { text: top.text }) })] : [];
      if (place) kids.push(el('button', { class: 'btn btn-small', type: 'button', text: t('tutorial.showMe'), onclick: () => showPlace(g, place) }));
      this._moodTop.replaceChildren(...kids);
      this._moodTop.hidden = !top;
    }
    this._moodTimer = setTimeout(() => this._refreshMood(), 1000);
  }

  dispose() {
    clearTimeout(this._moodTimer);
    for (const off of this._offs) off();
    window.removeEventListener('pointerdown', this._outside);
    window.removeEventListener('keydown', this._esc, true);
    window.removeEventListener('keydown', this._digit);
    clearInterval(this._undoTimer);
    this._ro?.disconnect();
    this.legendEl?.remove();
    this._altProbe(false);
    this.root.parentElement?.classList.remove('flyout-open');
    this.root.remove();
  }
}
