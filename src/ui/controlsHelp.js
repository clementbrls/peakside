// Controls help (keyboard, mouse, trackpad) + the wheel / trackpad choice, shown in the settings modal.
// The bindings themselves live in src/input/camera.js (held camera keys, wheel, trackpad), src/input/tools.js
// (R / N / U / P / Delete + each tool's onKey), src/ui/toolbar.js (number keys, V / I / F), src/ui/hud.js (Space, Shift+1..4),
// src/core/undo.js (Ctrl+Z), src/ui/kit.js (Enter / Esc in dialogs). Keep this list in sync with them.
import { el } from './dom.js';
import { seg } from './kit.js';
import { t, getLang } from '../core/i18n.js';
import { getWheelMode, setWheelMode, WHEEL_MODES } from '../input/wheel.js';

const CSS = `
.kb-help { margin-top: 4px; }
.kb-help > summary { cursor: pointer; font-weight: 800; padding: 6px 0; list-style-position: inside; }
.kb-group { margin: 8px 0 2px; font-size: 12px; font-weight: 800; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); }
.kb-list { display: grid; grid-template-columns: minmax(0, 48%) 1fr; gap: 6px 14px; align-items: baseline; font-size: 13.5px; }
.kb-list > .kb-group { grid-column: 1 / -1; }
.kb-keys { text-align: right; line-height: 1.9; }
.kb-keys .kb-alt { white-space: nowrap; }
.kb-keys kbd { display: inline-block; min-width: 1.6em; padding: 1px 6px; margin: 0 1px; border-radius: 6px; text-align: center;
  font: 700 12px/1.5 inherit; font-family: inherit; background: rgba(108, 140, 255, .1); border: 1px solid rgba(108, 140, 255, .3); box-shadow: 0 1px 0 rgba(108, 140, 255, .3); }
.kb-keys .kb-or { color: var(--muted); font-size: 12px; margin: 0 3px; }
.kb-note { margin-top: 8px; font-size: 12.5px; color: var(--muted); }
`;
let cssDone = false;
function injectCss() {
  if (cssDone || typeof document === 'undefined') return;
  cssDone = true;
  const s = document.createElement('style');
  s.id = 'peakside-controls-css';
  s.textContent = CSS;
  document.head.append(s);
}

// physical keys (e.code) are shown with the player's layout: navigator.keyboard.getLayoutMap() (Chrome / Edge),
// else a guess from the language (French = AZERTY)
const AZERTY = { KeyW: 'Z', KeyA: 'Q', KeyQ: 'A', KeyS: 'S', KeyD: 'D', KeyE: 'E' };
let layout = null;
let layoutAsked = false;
function askLayout(onReady) {
  if (layout || layoutAsked) return;
  layoutAsked = true;
  try {
    navigator.keyboard?.getLayoutMap?.().then((m) => { layout = m; onReady?.(); }).catch(() => {});
  } catch (e) { /* ignore */ }
}
function codeLabel(code) {
  const v = layout?.get?.(code);
  if (v) return v.toUpperCase();
  if (getLang() === 'fr' && AZERTY[code]) return AZERTY[code];
  return code.replace(/^Key/, '');
}

const kbd = (p) => (p && typeof p === 'object' ? el('kbd', { text: codeLabel(p.code), 'data-code': p.code }) : el('kbd', { text: p }));
/** keys spec: alternatives (shown with '/'); an alternative = a key, an array = a combo ('+' between the parts) or
 *  {set: [...]} = a set of keys pressed one at a time (arrows, WASD) */
function keys(...alts) {
  const node = el('span', { class: 'kb-keys' });
  const part = (alt, p) => { if (p && p.set) p.set.forEach((q) => alt.append(kbd(q))); else alt.append(kbd(p)); };
  alts.forEach((parts, i) => {
    const alt = el('span', { class: 'kb-alt' });
    if (i) alt.append(el('span', { class: 'kb-or', text: '/' }));
    (Array.isArray(parts) ? parts : [parts]).forEach((p, j) => { if (j) alt.append('+'); part(alt, p); });
    node.append(alt, ' ');
  });
  return node;
}
const code = (c) => ({ code: c });

/** wheel / trackpad choice row (Auto / Mouse / Trackpad) + its note */
export function wheelSetting() {
  return [
    el('div', { class: 'set-row' }, [
      el('div', { class: 'set-lab', text: t('input.wheel.label') }),
      seg(WHEEL_MODES.map((m) => ({ id: m, label: t(`input.wheel.${m}`) })), getWheelMode(), (m) => setWheelMode(m)),
    ]),
    el('div', { class: 'set-note', text: t('input.wheel.hint') }),
  ];
}

/** foldable "Controls" section (closed by default, keeps the settings short) */
export function controlsHelp() {
  injectCss();
  const k = (key) => t(`input.key.${key}`);
  const H = (key) => t(`input.help.${key}`);
  const row = (keyNode, text) => [keyNode, el('span', { text })];
  const group = (title, rows) => [el('div', { class: 'kb-group', text: title }), ...rows.flat()];
  const sh = k('shift');
  const body = el('div', { class: 'kb-list' }, [
    ...group(H('camera'), [
      row(keys({ set: ['←', '↑', '↓', '→'] }, { set: [code('KeyW'), code('KeyA'), code('KeyS'), code('KeyD')] }), H('pan')),
      row(keys([sh, { set: ['←', '→'] }], { set: [code('KeyQ'), code('KeyE')] }), H('rotate')),
      row(keys([sh, { set: ['↑', '↓'] }]), H('tilt')),
      row(keys({ set: ['+', '−'] }, { set: [k('pgup'), k('pgdn')] }), H('zoom')),
      row(keys('N'), H('north')),
      row(keys('U'), H('topDown')),
      row(keys('R'), H('reset')),
    ]),
    ...group(H('mouse'), [
      row(keys(k('drag')), H('pan')),
      row(keys(k('wheel')), H('mouseWheel')),
      row(keys([k('rightClick'), k('drag')], [sh, k('drag')], [k('alt'), k('drag')]), H('mouseOrbit')),
      row(keys([sh, k('wheel')]), H('mouseTilt')),
    ]),
    ...group(H('trackpad'), [
      row(keys(k('twoFingers')), H('pan')),
      row(keys(k('pinch')), H('zoom')),
      row(keys([sh, k('twoFingers')], [k('alt'), k('twoFingers')]), H('tpOrbit')),
    ]),
    ...group(H('actions'), [
      row(keys('1 … 6'), H('tools')),
      row(keys(k('enter')), H('validate')),
      row(keys(k('esc'), k('rightClick')), H('cancel')),
      row(keys('R', [sh, 'R'], [sh, k('wheel')]), H('rotateBuilding')),
      row(keys({ set: ['[', ']'] }, [sh, k('wheel')]), H('width')),
      row(keys(k('backspace')), H('lastPoint')),
      row(keys('P'), H('pipette')),
      row(keys(k('del')), H('demolish')),
      row(keys([k('ctrl'), 'Z']), H('undo')),
    ]),
    ...group(H('game'), [
      row(keys(k('space')), H('pause')),
      row(keys([sh, '1 … 4']), H('speed')),
      row(keys(code('KeyV')), H('views')),
      row(keys(code('KeyI')), H('station')),
      row(keys(code('KeyF')), H('finances')),
    ]),
  ]);
  const note = el('div', { class: 'kb-note', text: H('layoutNote') });
  const det = el('details', { class: 'kb-help' }, [el('summary', { text: H('title') }), body, note]);
  askLayout(() => { for (const n of det.querySelectorAll('kbd[data-code]')) n.textContent = codeLabel(n.dataset.code); });
  return det;
}
