// Bottom toolbar: tools (with submenus), overlays, and panel buttons (emit `ui:open`).
import { el, fmtMoneyShort } from './dom.js';
import { icon } from './icons.js';
import { t, onLangChange } from '../core/i18n.js';
import { ensureUndo } from '../core/undo.js';
import { LIFTS, LIFT_ORDER, BUILDINGS, BUILDING_ORDER, DECORATIONS } from '../config/balance.js';

/** tool buttons. `menu` = submenu source; `tool` = ToolManager id for direct buttons */
const TOOLS = [
  { id: 'select', icon: 'select', tool: 'select' },
  { id: 'piste', icon: 'piste', tool: 'piste' },
  { id: 'lift', icon: 'lift', menu: () => LIFT_ORDER.map((id) => ({ id, cost: LIFTS[id].cost, stars: LIFTS[id].stars, extra: `${Math.round((LIFTS[id].seats / LIFTS[id].interval) * 3600)}/h · ${LIFTS[id].maxLen} m max · ↗ ${LIFTS[id].maxRise} m` })) },
  { id: 'building', icon: 'building', menu: () => BUILDING_ORDER.map((id) => ({ id, cost: BUILDINGS[id].cost, stars: BUILDINGS[id].stars })) },
  { id: 'decoration', icon: 'decor', menu: () => Object.keys(DECORATIONS).map((id) => ({ id, cost: DECORATIONS[id].cost, stars: 0 })) },
  { id: 'demolish', icon: 'demolish', tool: 'demolish' },
];
const OVERLAYS = [{ id: 'slope', icon: 'slope' }, { id: 'snow', icon: 'snow' }];
// small extra icons local to the toolbar (undo arrow, queue = people in line)
const SVG_ATTR = 'class="ico" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
const EXTRA_ICONS = {
  undo: `<svg ${SVG_ATTR}><path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg>`,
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
    this.openMenu = null;
    this.buttons = {};
    this._build(parent);
    this._offs = [
      game.events.on('tool:changed', ({ id }) => this._setActive(id)),
      game.events.on('overlay:changed', ({ mode }) => this._setOverlay(mode)),
      game.events.on('queues:toggled', () => this._syncActions()),
      game.events.on('undo:changed', () => this._syncActions()),
      onLangChange(() => this._refreshLabels()),
    ];
    this._outside = (e) => { if (this.openMenu && !this.root.contains(e.target)) this._closeMenu(); };
    window.addEventListener('pointerdown', this._outside);
    this._refreshLabels();
    this._setActive(game.tools?.active || 'select');
    this._undoTimer = setInterval(() => this._syncActions(), 1000);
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
    this.root.append(grpTools, el('div', { class: 'tb-sep' }), grpOv, el('div', { class: 'tb-sep' }), grpAct, el('div', { class: 'tb-sep' }), grpPanels);
    this.root.addEventListener('click', (e) => { e.target.closest?.('button')?.blur(); });
    this.menuEl = el('div', { class: 'tb-menu', style: 'display:none' });
    this.root.append(this.menuEl);
    parent.append(this.root);
  }

  _refreshLabels() {
    for (const def of TOOLS) {
      const b = this.buttons[def.id];
      const label = t(`ui.tool.${def.id}`);
      b.title = label;
      b.querySelector('.tb-label').textContent = label;
    }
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
    if (this.openMenu) this._renderMenu(this.openMenu);
    if (this._legendMode) this._renderLegend(this._legendMode);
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
    this.openMenu = def.id;
    this._menuBtn = btn;
    this.root.parentElement?.classList.add('flyout-open'); // hides the tool panels while a flyout is open
    this._renderMenu(def.id);
  }

  _closeMenu() {
    this.openMenu = null;
    this.menuEl.style.display = 'none';
    this.root.parentElement?.classList.remove('flyout-open');
  }

  _renderMenu(id) {
    const def = TOOLS.find((d) => d.id === id);
    const state = this.game.state;
    const menu = this.menuEl;
    menu.replaceChildren();
    for (const it of def.menu()) {
      const locked = !state.sandbox && it.stars > state.stars;
      const row = el('button', { class: `tb-item${locked ? ' locked' : ''}`, 'data-id': it.id }, [
        el('span', { class: 'tb-item-text' }, [
          el('span', { class: 'tb-item-name', text: t(`ui.item.${it.id}`) }),
          it.extra ? el('span', { class: 'tb-item-extra', text: it.extra }) : null,
        ]),
        el('span', { class: 'tb-item-meta' }, [
          locked ? el('span', { class: 'tb-lock', html: `${icon('lock', 14)}<span>${it.stars}\u2605</span>` }) : el('span', { class: 'tb-cost', text: fmtMoneyShort(it.cost) }),
        ]),
      ]);
      row.title = locked ? t('ui.requiresStars', { n: it.stars }) : t(`ui.item.${it.id}`);
      row.onclick = () => {
        if (locked) {
          this.game.events.emit('toast', { text: t('ui.requiresStars', { n: it.stars }), kind: 'bad' });
          this.game.events.emit('sfx', { name: 'error' });
          return;
        }
        this._closeMenu();
        this.game.events.emit('sfx', { name: 'click' });
        this.game.tools.activate(id, { type: it.id });
      };
      menu.append(row);
    }
    menu.style.display = '';
    // anchor above the button (relative to the toolbar root)
    const br = this._menuBtn.getBoundingClientRect();
    const rr = this.root.getBoundingClientRect();
    const w = Math.min(320, window.innerWidth - 16);
    let left = br.left - rr.left + br.width / 2 - w / 2;
    left = Math.max(-rr.left + 8, Math.min(left, window.innerWidth - rr.left - w - 8));
    menu.style.left = `${left}px`;
    menu.style.width = `${w}px`;
  }

  _setActive(toolId) {
    this._closeMenu();
    toolId = this.game.tools?.active || toolId; // single source of truth: exactly one tool is highlighted
    for (const def of TOOLS) {
      const id = def.id;
      const active = def.tool ? def.tool === toolId : id === toolId;
      this.buttons[id].classList.toggle('active', active);
    }
  }

  _setOverlay(mode) {
    for (const def of OVERLAYS) this.buttons[`ov:${def.id}`].classList.toggle('active', mode === def.id);
    this._showLegend(mode === 'snow' || mode === 'slope' ? mode : null);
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
    if (mode === 'snow') {
      kids.push(el('div', { class: 'legend-scale' }));
      kids.push(el('div', { class: 'legend-ticks' }, ['bad', 'mid', 'good', 'great'].map((x) => el('span', { text: k(x) }))));
    } else {
      const sw = [['green', '#5cb85c'], ['blue', '#4a86e8'], ['red', '#e05a5a'], ['black', '#2b2b33'], ['rock', '#8f90a6']];
      kids.push(el('div', { class: 'legend-list' }, sw.map(([id, c]) => el('div', { class: 'legend-row' }, [el('i', { style: { background: c } }), el('span', { text: k(id) })]))));
    }
    kids.push(el('div', { class: 'legend-why', text: k('why') }), el('div', { class: 'legend-todo', text: k('todo') }));
    this.legendEl.replaceChildren(...kids);
  }

  dispose() {
    for (const off of this._offs) off();
    window.removeEventListener('pointerdown', this._outside);
    clearInterval(this._undoTimer);
    this.legendEl?.remove();
    this.root.parentElement?.classList.remove('flyout-open');
    this.root.remove();
  }
}
