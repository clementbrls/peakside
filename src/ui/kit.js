// Small shared UI building blocks for the panels (modals, bars, key/value rows, segmented controls...).
// Everything here is DOM-cheap: setters only touch the DOM when the value actually changed.
import { el, fmtNumber } from './dom.js';
import { t } from '../core/i18n.js';
import * as balance from '../config/balance.js';
import { weekDates } from '../sim/demand.js';

const { waitMinutes } = balance;

/** "20–26 déc." / "27 déc. – 2 janv.": calendar dates of a season week (state.time.day) */
export function fmtWeekDates(week) {
  const { d1, m1, d2, m2 } = weekDates(week, balance);
  return m1 === m2
    ? t('ui.weekDates.same', { d1, d2, m: t(`ui.month.${m1}`) })
    : t('ui.weekDates.cross', { d1, d2, m1: t(`ui.month.${m1}`), m2: t(`ui.month.${m2}`) });
}
import { realAlt, dispLen, dispScale } from '../world/altitude.js';

// ------------------------------------------------------------------ modals (+ Esc handling)
const stack = [];
let keyBound = false;

function bindKeys() {
  if (keyBound) return;
  keyBound = true;
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !stack.length) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const top = stack[stack.length - 1];
    if (top.closable) top.close();
  }, true);
}

/** number of modals currently open (menu, report, settings...) */
export function modalCount() { return stack.length; }

/** closes every open modal (used when a game or the main menu is torn down) */
export function closeAllModals() {
  for (const e of [...stack].reverse()) e.close();
  stack.length = 0;
}

/**
 * Centered modal above everything.
 * @param {HTMLElement} parent
 * @param {{title?:string, className?:string, closable?:boolean, onClose?:Function, game?:object}} [opts]
 *   `game`: freezes time (through game.ui.hold) while the modal is open.
 * @returns {{root:HTMLElement, box:HTMLElement, body:HTMLElement, setTitle:(s:string)=>void, close:()=>void}}
 */
export function openModal(parent, opts = {}) {
  bindKeys();
  const closable = opts.closable !== false;
  const titleEl = el('div', { class: 'panel-title', text: opts.title || '' });
  const head = el('div', { class: 'panel-header' }, titleEl);
  const body = el('div', { class: 'panel-body' });
  const box = el('div', { class: `panel modal ${opts.className || ''}`, role: 'dialog' }, [head, body]);
  const root = el('div', { class: 'modal-backdrop' }, box);
  let closed = false;
  const api = {
    root, box, body,
    setTitle(s) { titleEl.textContent = s; },
    close() {
      if (closed) return;
      closed = true;
      const i = stack.indexOf(entry);
      if (i >= 0) stack.splice(i, 1);
      root.remove();
      opts.game?.ui?.hold?.(false);
      opts.onClose?.();
    },
  };
  if (closable) head.append(el('button', { class: 'icon-btn panel-close', 'aria-label': t('panel.close'), onclick: () => api.close(), html: '&times;' }));
  root.addEventListener('pointerdown', (e) => { if (e.target === root && closable) api.close(); });
  const entry = { close: api.close, closable };
  stack.push(entry);
  opts.game?.ui?.hold?.(true);
  parent.append(root);
  return api;
}

/** Confirmation modal: resolves through callbacks. */
export function confirmModal(parent, { title, text, okText, danger = false, game, onOk, onCancel }) {
  const m = openModal(parent, { title, game, className: 'modal-sm', onClose: () => onCancel?.() });
  m.body.append(
    el('div', { class: 'confirm-text', text }),
    el('div', { class: 'row-end' }, [
      el('button', { class: 'btn', text: t('panel.cancel'), onclick: () => m.close() }),
      el('button', { class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, text: okText || t('panel.ok'), onclick: () => { onCancel = null; m.close(); onOk?.(); } }),
    ]),
  );
  return m;
}

// ------------------------------------------------------------------ cached text / bars / rows
/** returns a setter that updates `node.textContent` only when the text changes */
export function cached(node) {
  let last;
  return (txt) => { if (txt !== last) { last = txt; node.textContent = txt; } };
}

/**
 * Horizontal progress bar.
 * @param {{className?:string, color?:string}} [o]
 * @returns {{root:HTMLElement, set:(v:number, color?:string)=>void}}
 */
export function bar(o = {}) {
  const fill = el('i');
  const root = el('div', { class: `pbar ${o.className || ''}` }, fill);
  let lastW = -1, lastC = '';
  if (o.color) fill.style.background = o.color;
  return {
    root, fill,
    set(v, color) {
      const w = Math.round(Math.max(0, Math.min(1, v || 0)) * 1000) / 10;
      if (w !== lastW) { lastW = w; fill.style.width = `${w}%`; }
      if (color && color !== lastC) { lastC = color; fill.style.background = color; }
    },
  };
}

/** label / value row. `value` is a node you can update through set() */
export function kv(label, { className = '' } = {}) {
  const val = el('span', { class: 'kv-val' });
  const lab = el('span', { class: 'kv-lab', text: label });
  const root = el('div', { class: `kv ${className}` }, [lab, val]);
  const set = cached(val);
  return { root, val, lab, set, setLabel: cached(lab) };
}

export function section(title, children, className = '') {
  return el('div', { class: `sec ${className}` }, [title ? el('div', { class: 'sec-title', text: title }) : null, children]);
}

/** segmented control. options: [{id, label}] */
export function seg(options, value, onChange) {
  const root = el('span', { class: 'seg' });
  const btns = options.map((o) => el('button', { type: 'button', class: o.id === value ? 'on' : '', text: o.label, onclick: () => { set(o.id); onChange?.(o.id); } }));
  root.append(...btns);
  function set(id) { options.forEach((o, i) => btns[i].classList.toggle('on', o.id === id)); }
  root.setValue = set;
  return root;
}

/** iOS-like switch. returns the <label>; `.input` is the checkbox */
export function toggle(checked, onChange, label) {
  const input = el('input', { type: 'checkbox' });
  input.checked = !!checked;
  input.addEventListener('change', () => onChange?.(input.checked));
  const root = el('label', { class: 'switch' }, [input, el('span', { class: 'switch-track' }, el('i')), label ? el('span', { class: 'switch-label', text: label }) : null]);
  root.input = input;
  return root;
}

/** range input with a pastel track; returns the <input> */
export function slider({ min, max, step, value, onInput, className = '' }) {
  const input = el('input', { type: 'range', class: `slider ${className}`, min, max, step, value });
  const paint = () => { input.style.setProperty('--fill', `${((input.value - min) / (max - min)) * 100}%`); };
  input.addEventListener('input', () => { paint(); onInput?.(parseFloat(input.value)); });
  input.paint = paint;
  paint();
  return input;
}

// ------------------------------------------------------------------ formatting
export function fmtPct(v, decimals = 0) {
  const n = Math.round(v * 100 * Math.pow(10, decimals)) / Math.pow(10, decimals);
  return `${String(n).replace('.', ',')} %`;
}
export function fmtSigned(n, suffix = '') {
  const r = Math.round(n);
  return `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r)}${suffix}`;
}
export function fmtSeconds(s) {
  s = Math.max(0, Math.round(s || 0));
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
}
/** a lift wait (s-sim) as "≈ X min" in felt minutes: the single wait format used everywhere */
export function fmtWait(s) { return t('ui.wait', { n: waitMinutes(s) }); }
/** displayed altitude of a terrain height y (m above y = 0; real altitude, src/world/altitude.js): "1 650 m" (rounded to 5 m) */
export function fmtAlt(y) {
  return `${fmtNumber(Math.round(realAlt(y) / 5) * 5)} m`;
}

/** "1 850 → 1 420 m" (from -> to, same unit once) */
export function fmtAltRange(from, to) {
  return `${fmtAlt(from).replace(/ m$/, '')} → ${fmtAlt(to)}`;
}

/** a game length (m) as displayed: real metres on the real-terrain maps (src/world/altitude.js), "850 m" / "1,25 km" */
export function fmtMeters(m) {
  const r = dispLen(m);
  if (r >= 1000) return `${(r / 1000).toFixed(2).replace('.', ',')} km`;
  return `${Math.round(r)} m`;
}
/** a game length in km as displayed (real km on the real-terrain maps) */
export function fmtKm(km) { const r = km * dispScale(); return `${(Math.round(r * 100) / 100).toFixed(2).replace('.', ',')} km`; }
export function clamp01(v) { return Math.max(0, Math.min(1, v || 0)); }

// ------------------------------------------------------------------ mood faces (SVG, no emoji)
const FACE = {
  good: '<circle cx="12" cy="12" r="9"/><path d="M8.5 14.2c1 1.5 2.2 2.2 3.5 2.2s2.5-.7 3.5-2.2"/><path d="M9 9.6v.01M15 9.6v.01"/>',
  ok: '<circle cx="12" cy="12" r="9"/><path d="M8.8 15h6.4"/><path d="M9 9.6v.01M15 9.6v.01"/>',
  bad: '<circle cx="12" cy="12" r="9"/><path d="M8.5 16.4c1-1.5 2.2-2.2 3.5-2.2s2.5.7 3.5 2.2"/><path d="M9 9.6v.01M15 9.6v.01"/>',
};
/** @param {number} mood 0..100 */
export function moodKind(mood) { return mood >= 62 ? 'good' : mood >= 38 ? 'ok' : 'bad'; }
export function moodColor(mood) { return mood >= 62 ? 'var(--good)' : mood >= 38 ? 'var(--warn)' : 'var(--bad)'; }
export function faceSvg(mood, size = 22) {
  const k = moodKind(mood);
  return `<svg class="ico face face-${k}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${FACE[k]}</svg>`;
}

// ------------------------------------------------------------------ feedback keys (complaints / compliments)
/**
 * Friendly text for a feedback key such as 'queue:12' or 'hungry'.
 * @param {object} game
 * @param {'complaint'|'compliment'} kind
 * @param {string} key
 */
export function feedbackText(game, kind, key) {
  const i = key.indexOf(':');
  const base = i < 0 ? key : key.slice(0, i);
  const id = i < 0 ? null : +key.slice(i + 1);
  let name = '';
  if (id != null) {
    const s = game?.state;
    const o = s && (s.lifts.find((l) => l.id === id) || s.pistes.find((p) => p.id === id) || s.buildings.find((b) => b.id === id));
    name = o ? (o.name || t(`ui.item.${o.type}`)) : '';
  }
  const k = `econ.${kind}.${base}`;
  const txt = t(k, { name });
  if (txt !== k) return txt;
  return t(kind === 'complaint' ? 'panel.fb.otherBad' : 'panel.fb.otherGood');
}

/** sorted [{key,count,text}] of a complaints/compliments map */
export function topFeedback(game, kind, map, n = 5) {
  const arr = [];
  for (const k in map || {}) if (map[k] > 0) arr.push({ key: k, count: map[k] });
  arr.sort((a, b) => b.count - a.count);
  arr.length = Math.min(n, arr.length);
  for (const e of arr) e.text = feedbackText(game, kind, e.key);
  return arr;
}

export const PISTE_COLORS = ['#5cb85c', '#4a86e8', '#e05a5a', '#2b2b33'];
export const DIFF_IDS = ['green', 'blue', 'red', 'black'];
export const WEATHER_ICON = { sunny: 'sunny', cloudy: 'cloudy', snow: 'snowy', storm: 'storm' };

/** label + value on top, progress bar below. set(valueText, ratio01, color?) */
export function progressRow(label, { className = '' } = {}) {
  const b = bar({ className });
  const lab = el('span', { class: 'prow-lab', text: label });
  const val = el('b', { class: 'prow-val' });
  const root = el('div', { class: 'prow' }, [el('div', { class: 'prow-top' }, [lab, val]), b.root]);
  const setVal = cached(val);
  return { root, lab, set(text, ratio, color) { setVal(text); b.set(ratio, color); } };
}
