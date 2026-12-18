// Developer panel (DEV MODE): every knob a designer needs to test and balance the game.
// Created lazily by UISystem.setDevMode() (dynamic import: nothing of this is loaded while the mode is off).
// Layout: docked right under the HUD (draggable by its header, double-click = re-dock), collapsible sections, scrollable.
// All game changes go through src/ui/dev/tools.js (real game APIs); this file is DOM only.
import { el, clear, fmtNumber } from './dom.js';
import { seg, slider, fmtAlt, fmtMeters } from './kit.js';
import { t, onLangChange } from '../core/i18n.js';
import { QUALITY_PRESETS, WEATHER, TIME, LEVELS } from '../config/balance.js';
import { setSettings } from '../core/save.js';
import { getMap } from '../config/maps.js';
import { confirmModal } from './kit.js';
import { DevTools, DEV_SPEEDS } from './dev/tools.js';
import { GraphOverlay, CursorProbe } from './dev/overlays.js';

const T = (k, p) => t(`dev.${k}`, p);
const UI_KEY = 'peakside.dev.ui';
const TICK_MS = 250;

const pad2 = (n) => String(n).padStart(2, '0');
const fmtHM = (m) => `${pad2(Math.floor(m / 60))}:${pad2(Math.floor(m % 60))}`;
const r1 = (v) => Math.round(v * 10) / 10;
const fmtSigned = (n) => `${n > 0 ? '+' : ''}${fmtNumber(n)}`;

// ------------------------------------------------------------------ tiny UI helpers
function btn(label, fn, cls = '', title = '') {
  return el('button', {
    type: 'button', class: `dv-btn ${cls}`, text: label, title: title || undefined,
    onclick: (e) => { try { fn(e); } catch (err) { console.error('[dev]', err); } e.currentTarget.blur?.(); },
  });
}
function numInput(value, { min, max, step = 1, cls = '' } = {}) {
  return el('input', { type: 'number', class: `dv-num ${cls}`, value, min, max, step });
}
function chk(label, on, fn) {
  const input = el('input', { type: 'checkbox' });
  input.checked = !!on;
  input.addEventListener('change', () => { try { fn(input.checked); } catch (err) { console.error('[dev]', err); } input.blur(); });
  const root = el('label', { class: 'dv-chk' }, [input, el('span', { text: label })]);
  root.input = input;
  return root;
}
function selectBox(options, value, onChange) {
  const s = el('select', { class: 'dv-sel' }, options.map((o) => el('option', { value: o.id, text: o.label })));
  s.value = value;
  s.addEventListener('change', () => { onChange?.(s.value); s.blur(); });
  return s;
}
function row(label, ...nodes) { return el('div', { class: 'dv-row' }, [label ? el('span', { class: 'dv-lab', text: label }) : null, ...nodes]); }
function group(...nodes) { return el('div', { class: 'dv-grp' }, nodes); }
function note(txt) { return el('div', { class: 'dv-note', text: txt }); }
function kvLine(label) {
  const val = el('span', { class: 'dv-v' });
  const root = el('div', { class: 'dv-kv' }, [el('span', { class: 'dv-k', text: label }), val]);
  let last;
  return { root, set(txt) { if (txt !== last) { last = txt; val.textContent = txt; } } };
}
/** labelled slider: onInput while dragging (label only), onChange when released (applies) */
function sliderRow(label, { min, max, step, value, fmt, onChange, onInput }) {
  const out = el('span', { class: 'dv-val' });
  let drag = false;
  const inp = slider({ min, max, step, value, onInput: (v) => { out.textContent = fmt(v); onInput?.(v); } });
  inp.addEventListener('pointerdown', () => { drag = true; });
  inp.addEventListener('pointerup', () => { drag = false; });
  inp.addEventListener('blur', () => { drag = false; });
  inp.addEventListener('change', () => { drag = false; onChange?.(parseFloat(inp.value)); inp.blur(); });
  out.textContent = fmt(value);
  const root = el('div', { class: 'dv-row dv-srow' }, [el('span', { class: 'dv-lab', text: label }), inp, out]);
  return {
    root, inp,
    get dragging() { return drag || document.activeElement === inp; },
    set(v) { if (parseFloat(inp.value) !== v) { inp.value = v; inp.paint(); } out.textContent = fmt(v); },
  };
}

// ------------------------------------------------------------------ the panel
export class DevPanel {
  /** @param {object} game @param {HTMLElement} parent the game UI root */
  constructor(game, parent) {
    this.game = game;
    this.parent = parent;
    this.tools = new DevTools(game, (m) => this.say(m));
    game.dev = this.tools;
    this.ui = this._loadUi();
    this.sections = new Map();   // id -> {def, wrap, body, built:{node,tick}|null}
    this._timer = 0;
    this._tickN = 0;
    this._errOnce = new Set();
    this.graph = null;
    this.probe = null;
    this.flags = { fps: true, cam: false, cursor: false, nodes: false, edges: false, walk: false, wire: false, trees: true, snowfall: true };
    this._build();
    parent.append(this.root);
    this._applyDock();
    this._offLang = onLangChange(() => this.rebuild());
    this.show(!this.ui.hidden);
  }

  // ------------------------------------------------------------------ persistence
  _loadUi() {
    try {
      const o = JSON.parse(localStorage.getItem(UI_KEY) || 'null');
      if (o && typeof o === 'object') return Object.assign({ open: {}, hidden: false, collapsed: false, x: null, y: null }, o);
    } catch (e) { /* ignore */ }
    return { open: { time: true, weather: false }, hidden: false, collapsed: false, x: null, y: null };
  }
  _saveUi() { try { localStorage.setItem(UI_KEY, JSON.stringify(this.ui)); } catch (e) { /* ignore */ } }

  // ------------------------------------------------------------------ frame
  _build() {
    this.titleEl = el('span', { class: 'dv-title', text: T('title') });
    this.statEl = el('span', { class: 'dv-stat' });
    this.collapseBtn = el('button', { class: 'icon-btn dv-ib', type: 'button', title: T('collapse'), onclick: () => this._toggleCollapse(), html: '&#9662;' });
    this.closeBtn = el('button', { class: 'icon-btn dv-ib', type: 'button', title: T('hide'), onclick: () => this.show(false), html: '&times;' });
    this.head = el('div', { class: 'dv-head', title: T('dragHint') }, [
      el('div', { class: 'dv-head-top' }, [this.titleEl, el('span', { class: 'dv-head-btns' }, [this.collapseBtn, this.closeBtn])]),
      this.statEl,
    ]);
    this.body = el('div', { class: 'dv-body' });
    this.status = el('div', { class: 'dv-status' });
    this.root = el('div', { class: 'panel dev-panel' }, [this.head, this.body, this.status]);
    this.root.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
    this._bindDrag();
    this._buildSections();
    this.root.classList.toggle('dv-collapsed', !!this.ui.collapsed);
  }

  _buildSections() {
    clear(this.body);
    this.sections.clear();
    const defs = [
      ['time', 'sec.time', timeSection], ['weather', 'sec.weather', weatherSection], ['pistes', 'sec.pistes', pistesSection],
      ['money', 'sec.money', moneySection], ['visitors', 'sec.visitors', visitorsSection], ['lifts', 'sec.lifts', liftsSection],
      ['events', 'sec.events', eventsSection], ['map', 'sec.map', mapSection], ['investors', 'sec.investors', investorsSection], ['debug', 'sec.debug', debugSection],
      ['export', 'sec.export', exportSection],
    ];
    for (const [id, key, build] of defs) {
      const caret = el('span', { class: 'dv-caret' });
      const head = el('button', { type: 'button', class: 'dv-sec-head', onclick: () => this._toggleSection(id) }, [caret, el('span', { text: T(key) })]);
      const inner = el('div', { class: 'dv-sec-body' });
      const wrap = el('div', { class: 'dv-sec' }, [head, inner]);
      this.body.append(wrap);
      const sec = { id, build, wrap, inner, caret, built: null };
      this.sections.set(id, sec);
      this._applySectionState(sec);
    }
  }

  _applySectionState(sec) {
    const open = !!this.ui.open[sec.id];
    sec.wrap.classList.toggle('open', open);
    sec.caret.textContent = open ? '▾' : '▸';
    if (open && !sec.built) {
      try {
        sec.built = sec.build(this._ctx());
        sec.inner.append(sec.built.node);
        sec.built.tick?.();
      } catch (e) { console.error(`[dev] section ${sec.id}`, e); sec.inner.append(note(String(e && e.message || e))); }
    }
  }

  _toggleSection(id) {
    this.ui.open[id] = !this.ui.open[id];
    this._saveUi();
    this._applySectionState(this.sections.get(id));
  }

  _ctx() { return { game: this.game, tools: this.tools, say: (m) => this.say(m), panel: this }; }

  /** rebuild after a language change (open sections are rebuilt lazily) */
  rebuild() {
    this.titleEl.textContent = T('title');
    this.head.title = T('dragHint');
    this.collapseBtn.title = T('collapse');
    this.closeBtn.title = T('hide');
    this._buildSections();
  }

  say(msg) {
    this.status.textContent = msg;
    this.status.classList.add('on');
    clearTimeout(this._sayT);
    this._sayT = setTimeout(() => this.status.classList.remove('on'), 4200);
  }

  // ------------------------------------------------------------------ show / dock / drag
  get visible() { return !this.root.hidden; }
  toggle() { this.show(!this.visible); }

  show(on) {
    this.root.hidden = !on;
    this.ui.hidden = !on;
    this._saveUi();
    this.parent.classList.toggle('dev-open', !!on);
    clearInterval(this._timer);
    this._timer = 0;
    if (on) {
      this._timer = setInterval(() => this._tick(), TICK_MS);
      this.tools.installFrameHooks();
      this._tick();
    } else if (!this.tools.speedMult && !this.tools.hideSnowfall) this.tools.uninstallFrameHooks();
    this._applyDock();
  }

  _applyDock() {
    const free = this.ui.x != null && this.ui.y != null;
    this.parent.classList.toggle('dev-dock-right', this.visible && !free);
    if (free) {
      const w = this.root.offsetWidth || 340;
      this.root.style.left = `${Math.max(0, Math.min(window.innerWidth - Math.min(w, 120), this.ui.x))}px`;
      this.root.style.top = `${Math.max(0, Math.min(window.innerHeight - 60, this.ui.y))}px`;
      this.root.style.right = 'auto';
    } else {
      this.root.style.left = ''; this.root.style.top = ''; this.root.style.right = '';
    }
  }

  _toggleCollapse() {
    this.ui.collapsed = !this.ui.collapsed;
    this.root.classList.toggle('dv-collapsed', this.ui.collapsed);
    this._saveUi();
  }

  _bindDrag() {
    let drag = null;
    this.head.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      const r = this.root.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, moved: false };
      this.head.setPointerCapture?.(e.pointerId);
      e.preventDefault();
    });
    this.head.addEventListener('pointermove', (e) => {
      if (!drag) return;
      drag.moved = true;
      this.ui.x = e.clientX - drag.dx;
      this.ui.y = e.clientY - drag.dy;
      this._applyDock();
    });
    const end = () => { if (drag?.moved) this._saveUi(); drag = null; };
    this.head.addEventListener('pointerup', end);
    this.head.addEventListener('pointercancel', end);
    this.head.addEventListener('dblclick', (e) => {
      if (e.target.closest('button')) return;
      this.ui.x = null; this.ui.y = null;
      this._saveUi();
      this._applyDock();
    });
  }

  // ------------------------------------------------------------------ periodic refresh
  _tick() {
    this._tickN++;
    try { this._headerStat(); } catch (e) { this._err('head', e); }
    try { this.graph?.tick(); } catch (e) { this._err('graph', e); }
    if (this.ui.collapsed) return;
    for (const sec of this.sections.values()) {
      if (!sec.built?.tick || !this.ui.open[sec.id]) continue;
      try { sec.built.tick(this._tickN); } catch (e) { this._err(sec.id, e); }
    }
  }

  _err(id, e) { if (!this._errOnce.has(id)) { this._errOnce.add(id); console.error(`[dev] tick ${id}`, e); } }

  _headerStat() {
    const g = this.game, s = g.state, f = this.tools.frame;
    const tm = s.time;
    const sp = this.tools.effectiveSpeed();
    const parts = [`S${tm.season} J${tm.day} ${tm.phase === 'day' ? fmtHM(tm.minutes) : tm.phase}`, sp > 0 ? `x${sp}` : 'II'];
    if (this.flags.fps) parts.push(`${f.ms > 0 ? Math.round(1000 / f.ms) : 0} fps`, `${r1(f.ms)} ms`);
    if (this.flags.cam) {
      const c = g.camera.position, cc = g.cameraCtl;
      parts.push(`cam ${Math.round(c.x)},${Math.round(c.y)},${Math.round(c.z)}`);
      if (cc) parts.push(`tgt ${Math.round(cc.target.x)},${Math.round(cc.target.z)} d${Math.round(cc.distance)}`);
    }
    if (this.flags.cursor && this.probe) {
      const p = this.probe.sample();
      if (p) parts.push(`@ ${Math.round(p.x)},${Math.round(p.z)} alt ${Math.round(p.alt)} m snow ${Math.round(p.snow)} cm pente ${Math.round(p.slope * 100)}% ${r1(p.temp)}°C`);
      else parts.push('@ --');
    }
    this.statEl.textContent = parts.join(' · ');
  }

  // ------------------------------------------------------------------ overlays (used by the debug section)
  setOverlay(mode, on) {
    this.flags[mode] = on;
    if (mode === 'nodes' || mode === 'edges' || mode === 'walk') {
      if (!this.graph) this.graph = new GraphOverlay(this.game);
      this.graph.set(mode, on);
      this.graph.tick();
    } else if (mode === 'cursor') {
      if (on && !this.probe) this.probe = new CursorProbe(this.game);
      if (!on) { this.probe?.dispose(); this.probe = null; }
    } else if (mode === 'wire') {
      const m = this.game.terrain?.mesh?.material;
      for (const mm of Array.isArray(m) ? m : [m]) if (mm) mm.wireframe = !!on;
    } else if (mode === 'trees') {
      if (this.game.trees?.group) this.game.trees.group.visible = !!on;
    } else if (mode === 'snowfall') {
      this.tools.hideSnowfall = !on;
      this.tools.installFrameHooks();
    }
    this._headerStat();
  }

  dispose() {
    clearInterval(this._timer);
    clearTimeout(this._sayT);
    this._offLang?.();
    // restore every overlay / visual toggle
    for (const m of ['wire', 'trees']) if (this.flags[m] !== (m === 'trees')) this.setOverlay(m, m === 'trees');
    this.graph?.dispose(); this.graph = null;
    this.probe?.dispose(); this.probe = null;
    this.tools.dispose();
    this.parent.classList.remove('dev-open', 'dev-dock-right');
    this.root.remove();
  }
}

// ====================================================================== sections
// Each builder returns { node, tick? }. tick() runs ~4x/s while the section is open.

function timeSection(c) {
  const { game, tools, say } = c, s = game.state;
  const info = kvLine(T('time.now'));
  const speedSeg = seg(DEV_SPEEDS.map((v) => ({ id: String(v), label: v === 0 ? 'II' : `x${v}` })), '1', (id) => tools.setSpeed(+id));
  speedSeg.classList.add('dv-seg');
  const sub = chk(T('time.substeps'), tools.substeps, (v) => { tools.substeps = v; });
  const hour = sliderRow(T('time.hour'), {
    min: TIME.DAY_START_MIN, max: TIME.DAY_END_MIN - 5, step: 5, value: s.time.minutes, fmt: fmtHM,
    onChange: (v) => { if (!tools.setHour(v)) say(T('time.notDay')); },
  });
  const days = numInput(5, { min: 1, max: 200, cls: 'w3' });
  const turbo = el('div', { class: 'dv-note' });
  const nextBtn = btn(T('time.nextSeason'), () => { say(tools.nextSeason() ? T('time.seasonOk') : T('time.seasonFail')); });
  const node = el('div', {}, [
    info.root,
    row(T('time.speed'), speedSeg),
    sub,
    note(T('time.speedNote')),
    hour.root,
    group(
      btn(T('time.endDay'), () => { say(tools.endDay() ? T('time.endDayOk') : T('time.notDay')); }),
      btn(T('time.nextDay'), () => { say(T('time.skipped', { n: tools.skipDays(1) })); }),
    ),
    row(T('time.skipN'), days,
      btn(T('time.skip'), () => { say(T('time.skipped', { n: tools.skipDays(Math.max(1, +days.value || 1)) })); }, '', T('time.skipHint')),
      btn(T('time.turbo'), () => { say(tools.startTurbo(Math.max(1, +days.value || 1)) ? T('time.turboStart') : T('time.turboFail')); }, '', T('time.turboHint')),
      btn(T('time.stop'), () => tools.stopTurbo(), 'dv-warn')),
    turbo,
    group(nextBtn, note(T('time.seasonHint'))),
  ]);
  return {
    node,
    tick() {
      const tm = s.time;
      info.set(`S${tm.season} ${t('panel.dayShort', { day: tm.day })} · ${tm.phase === 'day' ? fmtHM(tm.minutes) : tm.phase}`);
      speedSeg.setValue(String(tools.effectiveSpeed()));
      if (!hour.dragging && tm.phase === 'day') hour.set(Math.round(tm.minutes / 5) * 5);
      const tb = tools.turbo;
      turbo.textContent = tb ? T('time.turboRun', { left: tb.left, total: tb.total }) : '';
    },
  };
}

function weatherSection(c) {
  const { game, tools, say } = c, s = game.state, w = s.weather;
  const ids = WEATHER.STATES;
  const todaySeg = seg(ids.map((id) => ({ id, label: t(`weather.${id}`) })), w.today, (id) => tools.forceToday(id));
  todaySeg.classList.add('dv-seg');
  const fc = [0, 1, 2].map((i) => selectBox(ids.map((id) => ({ id, label: t(`weather.${id}`) })), (w.forecast && w.forecast[i]) || ids[0], (id) => tools.forceForecast(i, id)));
  const temp = sliderRow(T('weather.temp'), { min: -25, max: 20, step: 0.5, value: w.tempBase, fmt: (v) => `${r1(v)}°C`, onChange: (v) => tools.setVillageTemp(v) });
  const tempTop = kvLine(T('weather.tempTop'));
  const cm = numInput(20, { min: 1, max: 300, cls: 'w3' });
  const village = sliderRow(T('weather.village'), { min: 0, max: 200, step: 1, value: Math.round(w.villageDepthCm || 0), fmt: (v) => `${Math.round(v)} cm` });
  const top0 = Math.max(1, game.terrain.maxHeight);
  const grad0 = Math.round(((game.weather.snowAt(top0) - (w.villageDepthCm || 0)) / top0) * 100);
  const grad = sliderRow(T('weather.gradient'), { min: -10, max: 80, step: 1, value: Math.max(-10, Math.min(80, grad0)), fmt: (v) => `${Math.round(v)} cm/100 m` });
  const th = numInput(30, { min: 1, max: 300, cls: 'w3' });
  const kVillage = kvLine(T('weather.kVillage')), kSummit = kvLine(T('weather.kSummit')), kFresh = kvLine(T('weather.kFresh'));
  const kBare = kvLine(T('weather.kBare')), kSki = kvLine(T('weather.kSki')), kCustom = kvLine(T('weather.kCustom'));
  const kStorm = kvLine(T('weather.kLifts'));
  const fmtLine = (y) => (y == null ? T('weather.none') : y <= 0 ? T('weather.all') : `${fmtAlt(y)}`);
  const node = el('div', {}, [
    row(T('weather.today'), todaySeg),
    row(T('weather.forecast'), ...fc),
    temp.root, tempTop.root,
    note(T('weather.tempNote')),
    el('div', { class: 'dv-sub', text: T('weather.snow') }),
    row(T('weather.snowfall'), cm,
      btn(T('weather.add'), () => { tools.addSnow(+cm.value || 0); say(T('weather.added', { n: +cm.value || 0 })); }),
      btn(T('weather.remove'), () => { tools.addSnow(-(+cm.value || 0)); say(T('weather.removed', { n: +cm.value || 0 })); })),
    village.root, grad.root,
    group(
      btn(T('weather.apply'), () => { tools.setSnowProfile(village.inp.value * 1, grad.inp.value * 1); say(T('weather.applied')); }),
      btn(T('weather.melt'), () => { tools.meltAll(); village.set(0); say(T('weather.melted')); }, 'dv-warn'),
      btn(T('weather.fromState'), () => { village.set(Math.round(w.villageDepthCm || 0)); grad.set(Math.max(-10, Math.min(80, Math.round(((game.weather.snowAt(top0) - (w.villageDepthCm || 0)) / top0) * 100)))); })),
    kVillage.root, kSummit.root, kFresh.root, kBare.root, kSki.root,
    row(T('weather.threshold'), th), kCustom.root, kStorm.root,
  ]);
  return {
    node,
    tick() {
      todaySeg.setValue(w.today);
      for (let i = 0; i < 3; i++) if (w.forecast && w.forecast[i] && fc[i].value !== w.forecast[i] && document.activeElement !== fc[i]) fc[i].value = w.forecast[i];
      if (!temp.dragging) temp.set(w.tempBase);
      tempTop.set(`${r1(game.weather.temperature(game.terrain.maxHeight))}°C`);
      kVillage.set(`${Math.round(w.villageDepthCm || 0)} cm`);
      kSummit.set(`${Math.round(game.weather.summitDepth())} cm`);
      kFresh.set(`${Math.round(w.freshSnowCm || 0)} cm${game.weather.isPowderDay() ? ` · ${T('weather.powder')}` : ''}`);
      kBare.set(fmtLine(tools.snowline(8)));
      kSki.set(fmtLine(tools.snowline(15)));
      kCustom.set(fmtLine(tools.snowline(Math.max(1, +th.value || 1))));
      const closed = ['chair2', 'chair4', 'chair6'].filter((id) => game.weather.windClosed(id));
      kStorm.set(closed.length ? T('weather.windClosed') : T('weather.windOpen'));
    },
  };
}

function pistesSection(c) {
  const { game, tools, say } = c;
  const gExtra = sliderRow(T('pistes.extra'), { min: 0, max: 150, step: 1, value: 0, fmt: (v) => `${Math.round(v)} cm` });
  const gQual = sliderRow(T('pistes.quality'), { min: 0, max: 1, step: 0.05, value: 1, fmt: (v) => `${Math.round(v * 100)} %` });
  const list = el('div', { class: 'dv-list' });
  let sig = '';
  const rows = new Map();
  const diffColor = ['#5cb85c', '#4a86e8', '#e05a5a', '#2b2b33'];

  function build() {
    clear(list); rows.clear();
    for (const p of game.state.pistes) {
      const rt = game.pistes.getRuntime(p.id);
      const dot = el('i', { class: 'dv-dot', style: { background: diffColor[rt ? rt.difficulty | 0 : 0] } });
      const open = chk(T('pistes.open'), p.open !== false, (v) => { tools.pisteSet(p, { open: v }); });
      const groom = chk(T('pistes.groom'), p.groom !== false, (v) => tools.pisteSet(p, { groom: v }));
      const snowm = chk(T('pistes.snowmaking'), !!p.snowmaking, (v) => tools.pisteSet(p, { snowmaking: v }));
      const extra = numInput(Math.round(p.snowExtra || 0), { min: 0, max: 400, cls: 'w3' });
      extra.addEventListener('change', () => tools.pisteSet(p, { extra: +extra.value || 0 }));
      const depth = numInput(Math.round(p.snowDepth || 0), { min: 0, max: 400, cls: 'w3' });
      depth.addEventListener('change', () => tools.pisteSet(p, { depth: +depth.value || 0 }));
      const qual = numInput(Math.round((p.quality == null ? 1 : p.quality) * 100), { min: 0, max: 100, step: 5, cls: 'w3' });
      qual.addEventListener('change', () => tools.pisteSet(p, { quality: (+qual.value || 0) / 100 }));
      const info = el('span', { class: 'dv-mini' });
      const card = el('div', { class: 'dv-card' }, [
        el('div', { class: 'dv-card-top' }, [dot, el('b', { text: p.name || `#${p.id}` }), info]),
        el('div', { class: 'dv-card-ctl' }, [open, groom, snowm]),
        el('div', { class: 'dv-card-ctl' }, [
          el('label', { class: 'dv-inl' }, [el('span', { text: T('pistes.extraShort') }), extra]),
          el('label', { class: 'dv-inl' }, [el('span', { text: T('pistes.depthShort') }), depth]),
          el('label', { class: 'dv-inl' }, [el('span', { text: T('pistes.qualShort') }), qual]),
        ]),
      ]);
      list.append(card);
      rows.set(p.id, { p, open, groom, snowm, extra, depth, qual, info });
    }
  }
  const upd = (inp, v) => { if (document.activeElement !== inp && String(inp.value) !== String(v)) inp.value = v; };
  const node = el('div', {}, [
    el('div', { class: 'dv-sub', text: T('pistes.all') }),
    gExtra.root, gQual.root,
    group(
      btn(T('pistes.applyExtra'), () => tools.pisteAll({ extra: +gExtra.inp.value })),
      btn(T('pistes.applyQual'), () => tools.pisteAll({ quality: +gQual.inp.value }))),
    group(
      btn(T('pistes.groomOn'), () => tools.pisteAll({ groom: true })), btn(T('pistes.groomOff'), () => tools.pisteAll({ groom: false })),
      btn(T('pistes.snowOn'), () => tools.pisteAll({ snowmaking: true })), btn(T('pistes.snowOff'), () => tools.pisteAll({ snowmaking: false }))),
    group(
      btn(T('pistes.openAll'), () => tools.pisteAll({ open: true })), btn(T('pistes.closeAll'), () => tools.pisteAll({ open: false }))),
    note(T('pistes.note')),
    list,
  ]);
  return {
    node,
    tick() {
      const ps = game.state.pistes;
      const sg = ps.map((p) => p.id).join(',');
      if (sg !== sig) { sig = sg; build(); }
      for (const r of rows.values()) {
        const p = r.p;
        r.open.input.checked = p.open !== false;
        r.groom.input.checked = p.groom !== false;
        r.snowm.input.checked = !!p.snowmaking;
        upd(r.extra, Math.round(p.snowExtra || 0));
        upd(r.depth, Math.round(p.snowDepth || 0));
        upd(r.qual, Math.round((p.quality == null ? 1 : p.quality) * 100));
        r.info.textContent = `${Math.round(p.snowDepth || 0)} → ${Math.round(p.snowTop == null ? p.snowDepth || 0 : p.snowTop)} cm${p.autoClosed ? ` · ${T('pistes.auto')}` : ''}`;
      }
    },
  };
}

function moneySection(c) {
  const { game, tools, say } = c, s = game.state;
  const kMoney = kvLine(T('money.money')), kStars = kvLine(T('money.stars')), kRep = kvLine(T('money.rep')), kObj = kvLine(T('money.objective'));
  const amount = numInput(50000, { min: 0, step: 1000, cls: 'w6' });
  const steps = [-1000000, -100000, -10000, 10000, 100000, 1000000];
  const starsSeg = seg([0, 1, 2, 3, 4, 5].map((n) => ({ id: String(n), label: n === 0 ? '0' : `${n}★` })), String(s.stars | 0), (id) => { tools.setStars(+id); say(T('money.starsSet', { n: +id })); });
  starsSeg.classList.add('dv-seg');
  const rep = sliderRow(T('money.rep'), { min: 0, max: 100, step: 1, value: Math.round(s.reputation), fmt: (v) => `${Math.round(v)} %`, onChange: (v) => tools.setReputation(v) });
  const sand = chk(T('money.sandbox'), s.sandbox, (v) => { tools.setSandbox(v); say(v ? T('money.sandboxOn') : T('money.sandboxOff')); });
  const node = el('div', {}, [
    kMoney.root, kStars.root, kRep.root,
    group(...steps.map((n) => btn(`${n > 0 ? '+' : '−'}${Math.abs(n) >= 1e6 ? `${Math.abs(n) / 1e6} M` : `${Math.abs(n) / 1000} k`}`, () => tools.addMoney(n), n < 0 ? 'dv-warn' : ''))),
    row(T('money.custom'), amount,
      btn(T('money.add'), () => tools.addMoney(Math.abs(+amount.value || 0))),
      btn(T('money.sub'), () => tools.addMoney(-Math.abs(+amount.value || 0)), 'dv-warn'),
      btn(T('money.set'), () => tools.setMoney(+amount.value || 0))),
    note(T('money.note')),
    row(T('money.stars'), starsSeg),
    note(T('money.starsNote')),
    rep.root,
    sand, note(T('money.sandboxNote')),
    kObj.root,
    group(
      btn(T('money.complete'), () => { const id = tools.completeObjective(); say(id ? T('money.completed', { id }) : T('money.noObjective')); }),
      btn(T('money.replay'), () => { say(tools.replayUnlock() ? T('money.replayed') : T('money.replayFail')); })),
  ]);
  return {
    node,
    tick() {
      kMoney.set(`${fmtNumber(Math.round(s.money))} €`);
      kStars.set(`${s.stars | 0} / 5`);
      kRep.set(`${r1(s.reputation)} %`);
      starsSeg.setValue(String(s.stars | 0));
      if (!rep.dragging) rep.set(Math.round(s.reputation));
      sand.input.checked = !!s.sandbox;
      const cur = game.objectives?.currentMission?.();
      kObj.set(cur ? `${cur.index + 1}/${cur.total} · ${t(cur.mission.labelKey, cur.mission.labelParams)}` : T('money.allDone'));
    },
  };
}

function visitorsSection(c) {
  const { game, tools, say } = c, s = game.state;
  const kTotal = kvLine(T('vis.total')), kToday = kvLine(T('vis.today')), kSched = kvLine(T('vis.sched'));
  const kQ = kvLine(T('vis.queue')), kR = kvLine(T('vis.ride')), kS = kvLine(T('vis.ski')), kW = kvLine(T('vis.walk')), kB = kvLine(T('vis.building')), kO = kvLine(T('vis.other')), kV = kvLine(T('vis.virtual'));
  const n = numInput(50, { min: 1, max: 2000, cls: 'w4' });
  const mult = sliderRow(T('vis.mult'), { min: 0, max: 5, step: 0.1, value: tools.arrivalsMult, fmt: (v) => `x${r1(v)}`, onChange: (v) => { tools.setArrivalsMult(v); say(T('vis.multSet', { n: r1(v) })); } });
  const mixRows = LEVELS.map((id, i) => sliderRow(T(`vis.level.${id}`), {
    min: 0, max: 100, step: 1, value: Math.round(tools.levelMix()[i] * 100), fmt: (v) => `${Math.round(v)}`,
    onChange: () => applyMix(),
  }));
  const mixOut = el('div', { class: 'dv-note' });
  function applyMix() { tools.setLevelMix(mixRows.map((r) => +r.inp.value)); syncMix(); }
  function syncMix() { const m = tools.levelMix(); mixRows.forEach((r, i) => { if (!r.dragging) r.set(Math.round(m[i] * 100)); }); mixOut.textContent = m.map((v, i) => `${t('dev.vis.level.' + LEVELS[i])} ${Math.round(v * 100)}%`).join(' · '); }
  const node = el('div', {}, [
    kTotal.root, kToday.root, kSched.root, kQ.root, kR.root, kS.root, kW.root, kB.root, kO.root, kV.root,
    el('div', { class: 'dv-sub', text: T('vis.spawn') }),
    row(T('vis.count'), n, btn(T('vis.spawnBtn'), () => { say(T('vis.spawned', { n: tools.spawnVisitors(+n.value || 0) })); }),
      btn('+10', () => tools.spawnVisitors(10)), btn('+100', () => tools.spawnVisitors(100))),
    mult.root,
    note(T('vis.multNote')),
    group(btn(T('vis.scale'), () => { say(T('vis.scaled', { n: tools.scaleRemainingArrivals(+mult.inp.value) })); }, '', T('vis.scaleHint'))),
    el('div', { class: 'dv-sub', text: T('vis.mix') }),
    ...mixRows.map((r) => r.root), mixOut,
    group(btn(T('vis.mixReset'), () => { tools.resetLevelMix(); syncMix(); }), note(T('vis.mixNote'))),
    group(btn(T('vis.clear'), () => { tools.clearSkiers(); say(T('vis.cleared')); }, 'dv-warn')),
    el('div', { class: 'dv-sub', text: T('vis.patrol') }),
    group(btn(T('vis.injure'), () => {
      const id = tools.injureSkier();
      if (id) { game.events.emit('select', { kind: 'skier', id }); say(T('vis.injured')); } else say(T('vis.noSkier'));
    })),
    sliderRow(T('vis.injuryMul'), { min: 0, max: 50, step: 1, value: tools.injuryMul(), fmt: (v) => `x${v}`, onChange: (v) => tools.setInjuryMul(v) }).root,
  ]);
  return {
    node,
    tick() {
      const k = tools.skierCounts();
      kTotal.set(`${k.total} (+${k.virtual} ${T('vis.virtualShort')})`);
      kToday.set(`${s.stats.today.visitors}`);
      const d = game.economy?._demand, sim = game.simulation;
      kSched.set(d ? `${d.visitors} · ${T('vis.left', { n: Math.max(0, (sim?._times?.length || 0) - (sim?._ptr || 0)) })}` : '-');
      kQ.set(`${k.queue}`); kR.set(`${k.ride}`); kS.set(`${k.ski}`); kW.set(`${k.walk}`); kB.set(`${k.building}`);
      kO.set(`${k.other}${k.stuck ? ` · ${T('vis.stuck', { n: k.stuck })}` : ''}`); kV.set(`${k.virtual}`);
      if (!mult.dragging) mult.set(tools.arrivalsMult);
      syncMix();
    },
  };
}

function liftsSection(c) {
  const { game, tools, say } = c;
  const tableHost = el('div', { class: 'dv-tablewrap' });
  const ctl = el('div', { class: 'dv-list' });
  let sig = '';
  const gSpeed = sliderRow(T('lifts.cable'), { min: 0.25, max: 4, step: 0.25, value: tools.liftSpeedMult, fmt: (v) => `x${v}`, onChange: (v) => { tools.setLiftSpeedScale(v); say(T('lifts.cableSet', { n: v })); } });
  const gThru = sliderRow(T('lifts.throughput'), { min: 0.25, max: 4, step: 0.25, value: tools.liftThroughputAll, fmt: (v) => `x${v}`, onChange: (v) => tools.setLiftThroughputAll(v) });
  const gSki = sliderRow(T('lifts.ski'), { min: 0.25, max: 4, step: 0.25, value: tools.skiMult, fmt: (v) => `x${v}`, onChange: (v) => { tools.setSkiSpeedScale(v); say(T('lifts.skiSet', { n: v })); } });
  const gWalk = sliderRow(T('lifts.walk'), { min: 0.25, max: 4, step: 0.25, value: tools.walkMult, fmt: (v) => `x${v}`, onChange: (v) => { tools.setWalkSpeedScale(v); say(T('lifts.walkSet', { n: v })); } });
  const per = new Map();

  function buildCtl() {
    clear(ctl); per.clear();
    for (const rec of game.state.lifts) {
      const open = chk(T('lifts.open'), rec.open !== false, (v) => tools.setLiftOpen(rec.id, v));
      const k = sliderRow(T('lifts.rate'), {
        min: 0.25, max: 4, step: 0.25, value: tools.liftThroughput.get(rec.id) || 1, fmt: (v) => `x${v}`,
        onChange: (v) => tools.setLiftThroughput(rec.id, v),
      });
      ctl.append(el('div', { class: 'dv-card' }, [
        el('div', { class: 'dv-card-top' }, [el('b', { text: rec.name || `#${rec.id}` }), el('span', { class: 'dv-mini', text: t(`lift.type.${rec.type}`) })]),
        el('div', { class: 'dv-card-ctl' }, [open, btn(T('lifts.break'), () => { tools.breakdown(rec.id); say(T('lifts.broken', { name: rec.name })); }, 'dv-warn')]),
        k.root,
      ]));
      per.set(rec.id, { open, k, rec });
    }
  }

  function renderTable(rows) {
    const head = ['name', 'role', 'wait', 'queue', 'rho', 'balks', 'rides'];
    const thead = el('tr', {}, head.map((h) => el('th', { text: T(`lifts.col.${h}`) })));
    const trs = rows.map((r) => el('tr', { class: r.open === false ? 'off' : '' }, [
      el('td', { class: 'l', text: r.name || `#${r.id}` }),
      el('td', { class: 'l', text: String(r.role ?? '-') }),
      el('td', { text: String(r.avgWait ?? '') }),
      el('td', { text: `${r.queue ?? ''}${r.peakQueue != null ? `/${r.peakQueue}` : ''}` }),
      el('td', { text: String(r.rho ?? '') }),
      el('td', { text: String(r.balks ?? '') }),
      el('td', { text: String(r.rides ?? '') }),
    ]));
    tableHost.replaceChildren(el('table', { class: 'dv-table' }, [el('thead', {}, thead), el('tbody', {}, trs)]));
  }

  const node = el('div', {}, [
    tableHost,
    note(T('lifts.tableNote')),
    group(btn(T('lifts.console'), () => { game.liftReport(); game.flowReport(); say(T('lifts.consoleDone')); })),
    el('div', { class: 'dv-sub', text: T('lifts.global') }),
    gSpeed.root, gSki.root, gWalk.root, note(T('lifts.cableNote')), gThru.root,
    el('div', { class: 'dv-sub', text: T('lifts.each') }),
    ctl,
  ]);
  return {
    node,
    tick(n) {
      const ids = game.state.lifts.map((l) => l.id).join(',');
      if (ids !== sig) { sig = ids; buildCtl(); }
      for (const p of per.values()) p.open.input.checked = p.rec.open !== false;
      if (n % 4 === 0 || !tableHost.firstChild) renderTable(tools.liftRows());
    },
  };
}

function eventsSection(c) {
  const { game, tools, say } = c;
  const ids = tools.eventIds();
  const sel = selectBox(ids.map((id) => ({ id, label: t(`event.${id}.title`) })), ids[0] || '', null);
  const kCur = kvLine(T('events.current')), kElig = kvLine(T('events.eligible'));
  const node = el('div', {}, [
    row(T('events.pick'), sel),
    group(
      btn(T('events.now'), () => { say(tools.forceEvent(sel.value, 'now') ? T('events.started') : T('events.fail')); }),
      btn(T('events.tomorrow'), () => { say(tools.forceEvent(sel.value, 'tomorrow') ? T('events.announced') : T('events.fail')); }),
      btn(T('events.clear'), () => { tools.clearEvent(); say(T('events.cleared')); }, 'dv-warn')),
    note(T('events.note')),
    kCur.root, kElig.root,
  ]);
  return {
    node,
    tick() {
      const d = game.dailyEvents;
      const cur = d ? d.current() : null;
      kCur.set(cur ? `${t(`event.${cur.id}.title`)} (${d.data.active === cur ? T('events.today') : T('events.tmrw')})` : T('events.none'));
      kElig.set(tools.eligibleEvents().map((id) => t(`event.${id}.title`)).join(', ') || '-');
    },
  };
}

function investorsSection(c) {
  const { game, tools, say } = c;
  const types = [{ id: '', label: T('inv.any') }, ...['chalet', 'hotel', 'palace'].map((id) => ({ id, label: t(`ui.item.${id}`) }))];
  const sel = selectBox(types, '', null);
  const kBeds = kvLine(T('inv.beds')), kNext = kvLine(T('inv.next')), kElig = kvLine(T('inv.eligible'));
  const node = el('div', {}, [
    row(T('inv.type'), sel),
    group(btn(T('inv.trigger'), () => {
      const r = tools.investor(sel.value || null);
      if (!r) say(T('inv.fail'));
      else if (r.error) say(T(`inv.err.${r.error}`));
      else say(T('inv.offered', { name: r.name, beds: r.beds }));
    })),
    note(T('inv.note')),
    kBeds.root, kElig.root, kNext.root,
  ]);
  return {
    node,
    tick() {
      const st = tools.investorStatus();
      if (!st) return;
      kBeds.set(`${st.status.beds} (${st.status.buildings})`);
      kElig.set(st.eligible.map((id) => t(`ui.item.${id}`)).join(', ') || '-');
      const nx = st.status.next;
      kNext.set(nx.kind === 'req' ? `${t(`ui.item.${nx.type}`)}: ${nx.stars}★ / ${nx.rep} %` : nx.kind === 'cap' ? T('inv.cap') : nx.kind === 'offer' ? T('inv.offer') : nx.kind === 'full' ? T('inv.full') : T('inv.watching'));
    },
  };
}

function debugSection(c) {
  const { game, tools, panel, say } = c;
  const f = panel.flags;
  const kFps = kvLine(T('dbg.fps')), kUpd = kvLine(T('dbg.upd')), kRend = kvLine(T('dbg.rend')), kGl = kvLine(T('dbg.gl')), kAg = kvLine(T('dbg.agents')), kGraph = kvLine(T('dbg.graph'));
  const q = game.quality?.id || 'high';
  const qSeg = seg(['low', 'medium', 'high'].map((id) => ({ id, label: t(`ui.menu.quality.${id}`) })), q, (id) => {
    tools.setQuality(id, QUALITY_PRESETS);
    setSettings({ quality: id });
    say(T('dbg.qualitySet'));
  });
  qSeg.classList.add('dv-seg');
  const node = el('div', {}, [
    chk(T('dbg.fps.show'), f.fps, (v) => { f.fps = v; panel._headerStat(); }),
    kFps.root, kUpd.root, kRend.root, kGl.root, kAg.root,
    chk(T('dbg.cam'), f.cam, (v) => { f.cam = v; panel._headerStat(); }),
    chk(T('dbg.cursor'), f.cursor, (v) => panel.setOverlay('cursor', v)),
    note(T('dbg.cursorNote')),
    el('div', { class: 'dv-sub', text: T('dbg.world') }),
    chk(T('dbg.nodes'), f.nodes, (v) => panel.setOverlay('nodes', v)),
    chk(T('dbg.edges'), f.edges, (v) => panel.setOverlay('edges', v)),
    chk(T('dbg.walk'), f.walk, (v) => panel.setOverlay('walk', v)),
    kGraph.root,
    chk(T('dbg.wire'), f.wire, (v) => panel.setOverlay('wire', v)),
    chk(T('dbg.trees'), f.trees, (v) => panel.setOverlay('trees', v)),
    chk(T('dbg.snowfall'), f.snowfall, (v) => panel.setOverlay('snowfall', v)),
    row(T('dbg.quality'), qSeg),
    note(T('dbg.qualityNote')),
  ]);
  return {
    node,
    tick() {
      const fr = tools.frame;
      kFps.set(fr.ms > 0 ? `${Math.round(1000 / fr.ms)} (${r1(fr.ms)} ms)` : '-');
      kUpd.set(`${r1(fr.upd)} ms`);
      kRend.set(`${r1(fr.rend)} ms`);
      kGl.set(`${fr.calls} · ${fmtNumber(fr.tris)} tri`);
      kAg.set(`${game.skiers.active}`);
      const gc = panel.graph?.counts;
      kGraph.set(gc ? `${gc.nodes} / ${gc.edges} / ${gc.walk}` : '-');
    },
  };
}

function exportSection(c) {
  const { game, tools, say } = c;
  const out = el('textarea', { class: 'dv-ta', readonly: true, rows: 4, placeholder: T('export.placeholder') });
  const node = el('div', {}, [
    note(T('export.note')),
    group(
      btn(T('export.copy'), async () => {
        const n = await tools.copySnapshot();
        say(n ? T('export.copied', { n: Math.round(n / 1024 * 10) / 10 }) : T('export.copyFail'));
        if (!n) { out.value = tools.snapshotText(); out.select(); }
      }, 'dv-primary'),
      btn(T('export.show'), () => { out.value = tools.snapshotText(); out.select(); }),
      btn(T('export.download'), () => { tools.downloadSave(); say(T('export.downloaded')); })),
    out,
  ]);
  return { node };
}

function mapSection(c) {
  const { game, tools, say } = c, s = game.state;
  const map = getMap(s.mapId);
  const kMap = kvLine(T('map.current')), kSeed = kvLine(T('map.seed')), kSize = kvLine(T('map.size')), kReal = kvLine(T('map.real'));
  const seedIn = numInput(s.mapSeed || tools.randomSeed(), { min: 1, max: 999999, cls: 'w6' });
  const cur = () => (tools.normalizeSeed(seedIn.value));
  // a new game loses the current one (no confirmation in sandbox)
  const go = (mapId, seed, site) => {
    const run = () => tools.newGame(mapId, seed, site);
    if (s.sandbox) run();
    else confirmModal(game.ui.root, { title: T('map.confirmTitle'), text: T('map.confirm'), okText: T('map.confirmOk'), danger: true, game, onOk: run });
  };
  // famous resorts ("Stations réelles")
  const siteSel = selectBox(tools.resortList().map((id) => ({ id, label: t(`map.stations.site.${id}`) })), s.mapSite || tools.resortList()[0], null);
  const stepSeed = (d) => { seedIn.value = tools.normalizeSeed((+seedIn.value || 1) + d); go('procedural', +seedIn.value); };
  const maps = tools.mapList();
  const sel = selectBox(maps.map((m) => ({ id: m.id, label: t(m.nameKey) })), s.mapId, null);
  const zonesOn = chk(T('map.zonesGrid'), false, (v) => tools.setZonesGrid(v));
  const node = el('div', {}, [
    kMap.root, kSeed.root, kSize.root, kReal.root,
    el('div', { class: 'dv-sub', text: T('map.procedural') }),
    row(T('map.seed'), seedIn, btn(T('map.dice'), () => { seedIn.value = tools.randomSeed(); }, '', T('map.diceHint'))),
    group(
      btn(T('map.generate'), () => go('procedural', cur()), 'dv-primary'),
      btn(T('map.same'), () => go(s.mapId, s.mapSeed || cur()), '', T('map.sameHint')),
      btn('◀ −1', () => stepSeed(-1)), btn('+1 ▶', () => stepSeed(1))),
    row(T('map.site'), siteSel, btn(T('map.go'), () => go('stations', null, siteSel.value))),
    el('div', { class: 'dv-sub', text: T('map.switch') }),
    row(T('map.pick'), sel, btn(T('map.go'), () => go(sel.value, tools.randomSeed()))),
    note(T('map.note')),
    el('div', { class: 'dv-sub', text: T('map.view') }),
    group(btn(T('map.overview'), () => tools.overview()), btn(T('map.village'), () => tools.gotoVillage())),
    tools.zonesAvailable() ? zonesOn : note(T('map.noZones')),
    tools.zonesAvailable() ? group(btn(T('map.ownAll'), () => { say(tools.ownAllZones() ? T('map.owned') : T('map.noZones')); })) : null,
  ]);
  return {
    node,
    tick() {
      kMap.set(`${map ? t(map.nameKey) : ''} (${s.mapId})`);
      kSeed.set(s.mapSeed != null ? String(s.mapSeed) : '-');
      kSize.set(`${game.map.size} m (${fmtMeters(game.map.size)}) · ${Math.round(game.terrain.maxHeight)} m ↑${s.sandbox ? ' · sandbox' : ''}`);
      const di = game.map.demInfo;
      kReal.set(di ? `${di.file} · ${di.name || di.region} · ${di.lat.toFixed(3)}° N ${di.lon.toFixed(3)}° E · ${fmtAlt(0)} → ${fmtAlt(game.terrain.maxHeight)}${di.orient ? ` · orient ${di.orient}` : ''}` : '-');
    },
  };
}
