// Small shared UI building blocks for the panels (modals, bars, key/value rows, segmented controls...).
// Everything here is DOM-cheap: setters only touch the DOM when the value actually changed.
import { isCompact } from './layout.js';
import { localDec } from '../core/numfmt.js';
import { el, fmtNumber } from './dom.js';
import { t } from '../core/i18n.js';
import * as balance from '../config/balance.js';
import { weekDates } from '../sim/demand.js';

const { waitMinutes } = balance;

/** "20–26 Dec" / "27 Dec – 2 Jan": calendar dates of a season week (state.time.day) */
export function fmtWeekDates(week) {
  const { d1, m1, d2, m2 } = weekDates(week, balance);
  return m1 === m2
    ? t('ui.weekDates.same', { d1, d2, m: t(`ui.month.${m1}`) })
    : t('ui.weekDates.cross', { d1, d2, m1: t(`ui.month.${m1}`), m2: t(`ui.month.${m2}`) });
}
import { realAlt, dispLen, dispScale } from '../world/altitude.js';
import { entityPos } from '../entities/problemIcons.js';

// ------------------------------------------------------------------ modals (+ Esc handling)
const stack = [];
const waiters = [];
let keyBound = false;

function bindKeys() {
  if (keyBound) return;
  keyBound = true;
  window.addEventListener('keydown', (e) => {
    if (!stack.length) return;
    const top = stack[stack.length - 1];
    if (e.key === 'Enter') { enterKey(e, top); return; }
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (top.closable) top.close();
  }, true);
}

// bound at import time: this capture listener must run BEFORE ui.js's (Esc on the map = pause menu), else the Esc
// that opens the pause menu reaches this one afterwards and closes it straight away
if (typeof window !== 'undefined') bindKeys();

/** Enter in a modal = its one primary (or danger) button, e.g. "OK" of a confirmation. A focused button, link or
 *  of the modal / a field keeps its own Enter (a button focused behind the modal does not); a modal with several primary buttons does nothing (no guess). */
function enterKey(e, top) {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || !top.box) return;
  const tg = e.target;
  if (tg && (/^(INPUT|TEXTAREA|SELECT)$/.test(tg.tagName) || tg.isContentEditable)) return;
  if (tg && top.box.contains(tg) && /^(BUTTON|A|SUMMARY)$/.test(tg.tagName)) return; // focused control of the modal
  const btns = [...top.box.querySelectorAll('.btn-primary, .btn-danger')].filter((b) => !b.disabled && b.offsetParent !== null);
  if (btns.length !== 1) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  btns[0].click();
}

/**
 * A small confirmation popup that is not a modal (no backdrop, time keeps running) but takes the keys like one:
 * Esc = close(), Enter = its one primary / danger button, and the game keys (tools, camera, toolbar) are ignored
 * while it is open (modalCount() > 0). @returns {() => void} remove (call it when the popup closes by itself)
 */
export function keyLayer(box, close) {
  bindKeys();
  const entry = { close: () => { remove(); close(); }, closable: true, box };
  const remove = () => { const i = stack.indexOf(entry); if (i >= 0) stack.splice(i, 1); };
  stack.push(entry);
  return remove;
}

/** number of modals currently open (menu, report, settings...) */
export function modalCount() { return stack.length; }

/** closes every open modal (used when a game or the main menu is torn down) */
export function closeAllModals() {
  waiters.length = 0;
  for (const e of [...stack].reverse()) e.close();
  stack.length = 0;
  waiters.length = 0;
}

function pumpWaiters() {
  if (stack.length || !waiters.length) return;
  setTimeout(() => {
    if (stack.length || !waiters.length) return;
    try { waiters.shift()(); } catch (e) { console.error('[modal]', e); }
    pumpWaiters(); // that waiter did not open a modal: the next one may go
  }, 250);
}

/** runs fn now when no modal is open, else when the last one closes (FIFO, one per close): auto-opened modals
 *  (star unlock, reports) never stack on top of each other or on the pause menu */
export function whenNoModal(fn) { if (!stack.length) fn(); else waiters.push(fn); }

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
  // opened from a button of another modal (pause menu -> Settings): focus goes back to it on close (keyboard users)
  const opener = document.activeElement?.closest?.('.modal') ? document.activeElement : null;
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
      if (opener?.isConnected && document.activeElement === document.body) opener.focus({ preventScroll: true });
      pumpWaiters();
    },
  };
  if (closable) head.append(el('button', { class: 'icon-btn panel-close', 'aria-label': t('panel.close'), onclick: () => api.close(), html: '&times;' }));
  root.addEventListener('pointerdown', (e) => { if (e.target === root && closable) api.close(); });
  const entry = { close: api.close, closable, box };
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
  return `${localDec(n)} %`;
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
  if (r >= 1000) return `${localDec((r / 1000).toFixed(2))} km`;
  return `${Math.round(r)} m`;
}
/** a game length in km as displayed (real km on the real-terrain maps) */
export function fmtKm(km) { const r = km * dispScale(); return `${localDec((Math.round(r * 100) / 100).toFixed(2))} km`; }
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

/**
 * Where a feedback key ('queue:12', 'greatPiste:7') or an advice name happens: {kind, id} of the lift / piste /
 * building, or null (keys without a place, such as 'hungry'). Used by the "Montre-moi" buttons of the reports.
 * @param {object} game @param {{key?:string, name?:string}} ref
 */
export function feedbackPlace(game, ref) {
  const s = game?.state;
  if (!s || !ref) return null;
  const find = (pred) => {
    const l = s.lifts.find(pred); if (l) return { kind: 'lift', id: l.id };
    const p = s.pistes.find(pred); if (p) return { kind: 'piste', id: p.id };
    const b = s.buildings.find(pred); if (b && b.type !== 'home') return { kind: 'building', id: b.id };
    return null;
  };
  const i = ref.key ? ref.key.indexOf(':') : -1;
  if (i >= 0) { const id = +ref.key.slice(i + 1); return find((o) => o.id === id); }
  return ref.name ? find((o) => o.name === ref.name) : null;
}

/** flies the camera to a place of feedbackPlace() and selects it (info panel). @returns {boolean} */
export function showPlace(game, place) {
  const pos = { x: 0, z: 0 };
  if (!place || !entityPos(game, place.kind, place.id, pos)) return false;
  if (isCompact()) game.ui?.closeDock?.();   // phones: the panel is a bottom sheet, it would hide the place
  const cc = game.cameraCtl;
  cc?.focus?.(pos.x, pos.z, Math.min(cc.tDistance || 170, 170));
  game.events.emit('select', { kind: place.kind, id: place.id });
  game.events.emit('sfx', { name: 'click' });
  return true;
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
