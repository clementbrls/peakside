// Undo of the player's last constructions (piste / lift / building / decoration create, piste edit, lift upgrade / move).
// Entity systems call `game.undo.push({ amount, undo, valid })` right after a successful, paid action.
// Ctrl+Z / Cmd+Z (or any "Annuler" button made by `createUndoButton`) reverts the most recent entry that is
// still younger than UNDO_WINDOW_MS (REAL time) with a FULL refund (economy.earn(amount, 'refund')).
// Investor buildings and the home are never pushed.
// Tool hook: before undoing a construction, `undo()` calls `game.tools.activeTool.onUndo()` if it exists; when it
// returns true the tool consumed the undo (piste tool: remove the last placed point) and nothing else happens.
import { t } from './i18n.js';
import { fmtMoney, isTyping, el } from '../ui/dom.js';

export const UNDO_WINDOW_MS = 60000;
const MAX_ENTRIES = 30;

export class UndoManager {
  constructor(game) {
    this.game = game;
    /** @type {{amount:number, time:number, undo:()=>boolean|void, valid:()=>boolean, kind:string}[]} */
    this.stack = [];
    this._onKey = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || (e.key !== 'z' && e.key !== 'Z')) return;
      if (isTyping(e)) return;
      if (!this.game.renderer?.domElement?.isConnected) return;
      e.preventDefault();
      this.undo();
    };
    window.addEventListener('keydown', this._onKey);
  }

  dispose() {
    window.removeEventListener('keydown', this._onKey);
    this.stack.length = 0;
  }

  clear() { this.stack.length = 0; this._changed(); }

  /**
   * Register an undoable action.
   * @param {{kind?:string, amount:number, undo:()=>boolean|void, valid?:()=>boolean}} e `amount` = what was paid (fully refunded);
   *   `undo()` reverts the data (return false to refuse); `valid()` tells whether the target still exists.
   */
  push(e) {
    this.stack.push({ kind: e.kind || 'build', amount: Math.max(0, Math.round(e.amount || 0)), time: Date.now(), undo: e.undo, valid: e.valid || (() => true) });
    if (this.stack.length > MAX_ENTRIES) this.stack.shift();
    this._changed();
  }

  _prune() {
    const now = Date.now();
    while (this.stack.length && (now - this.stack[0].time > UNDO_WINDOW_MS)) this.stack.shift();
  }

  /** newest entry that is still undoable (drops stale ones) */
  peek() {
    this._prune();
    for (let i = this.stack.length - 1; i >= 0; i--) {
      const e = this.stack[i];
      if (now() - e.time > UNDO_WINDOW_MS) return null;
      if (e.valid()) return e;
      this.stack.splice(i, 1);
    }
    return null;
  }

  canUndo() { return !!this.peek(); }

  /** seconds left to undo the newest entry (0 if none) */
  secondsLeft() {
    const e = this.peek();
    return e ? Math.max(0, Math.ceil((UNDO_WINDOW_MS - (Date.now() - e.time)) / 1000)) : 0;
  }

  /** @returns {boolean} true if something was undone */
  undo() {
    const g = this.game;
    // the active tool gets the first chance (e.g. the piste tool removes the last placed point while drawing)
    const tool = g.tools?.activeTool;
    if (tool && typeof tool.onUndo === 'function' && tool.onUndo()) return true;
    const e = this.peek();
    if (!e) {
      g.events.emit('toast', { text: t('panel.undo.none'), kind: 'info' });
      g.events.emit('sfx', { name: 'error' });
      return false;
    }
    const i = this.stack.indexOf(e);
    if (i >= 0) this.stack.splice(i, 1);
    let ok = true;
    try { ok = e.undo() !== false; } catch (err) { console.error('[undo]', err); ok = false; }
    if (!ok) { this._changed(); return false; }
    if (e.amount > 0) g.economy.earn(e.amount, 'refund');
    g.events.emit('sfx', { name: 'demolish' });
    g.events.emit('toast', { text: t('panel.undo.done', { amount: fmtMoney(e.amount) }), kind: 'info' });
    g.events.emit('select', null);
    this._changed();
    return true;
  }

  _changed() { this.game.events.emit('undo:changed', { count: this.stack.length }); }
}

function now() { return Date.now(); }

/** lazily create `game.undo` */
export function ensureUndo(game) {
  if (!game.undo) game.undo = new UndoManager(game);
  return game.undo;
}

/**
 * "Annuler" button (U-turn arrow) for option bars / toolbar. Enabled only while something can be undone;
 * the title shows the seconds left. Call `btn.dispose()` when removing it.
 * @param {object} game @param {{icon?:boolean, className?:string}} [opts]
 */
export function createUndoButton(game, opts = {}) {
  const u = ensureUndo(game);
  const label = () => t('panel.undo');
  const b = el('button', { class: opts.className || 'btn', type: 'button', 'data-undo': '1' });
  const refresh = () => {
    const left = u.secondsLeft();
    b.disabled = left <= 0;
    b.textContent = `↶ ${label()}`;
    b.title = left > 0 ? t('panel.undo.hint', { s: left }) : t('panel.undo.none');
    b.style.opacity = left > 0 ? '' : '0.45';
  };
  b.onclick = (e) => { e.stopPropagation(); u.undo(); };
  const off = game.events.on('undo:changed', refresh);
  const timer = setInterval(() => { if (!b.isConnected) return; refresh(); }, 1000);
  b.dispose = () => { off(); clearInterval(timer); };
  refresh();
  return b;
}
