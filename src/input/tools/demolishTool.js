// Demolish tool: click an entity -> small confirmation popup -> system.remove(id).
// The popup takes Enter (= demolish) and Esc (= cancel) while it is open (kit.keyLayer). `request({kind,id}, x, y)` opens it
// without the tool being active (Delete / Backspace on a selection, src/input/tools.js).
import { el } from '../../ui/dom.js';
import { t } from '../../core/i18n.js';
import { uiPx, uiZoom } from '../../ui/uiScale.js';
import { keyLayer } from '../../ui/kit.js';

const SYSTEM_OF = { piste: 'pistes', lift: 'lifts', building: 'buildings', decoration: 'decorations' };
const LIST_OF = { piste: 'pistes', lift: 'lifts', building: 'buildings', decoration: 'decorations' };

export class DemolishTool {
  constructor(game) {
    this.game = game;
    this.cursor = 'crosshair';
    this.popup = null;
  }

  activate() { this.game.renderer.domElement.style.cursor = this.cursor; }
  deactivate() { this._closePopup(); }
  dispose() { this._closePopup(); }

  _entityName(kind, id) {
    const list = this.game.state[LIST_OF[kind]] || [];
    const e = list.find((x) => x.id === id);
    if (!e) return '?';
    return e.name || t(`ui.item.${e.type}`);
  }

  onPointerDown(hit, ev) {
    const g = this.game;
    if (ev.button === 2) {
      if (this.popup) this._closePopup(); else g.tools.activate('select');
      return;
    }
    this._closePopup();
    const p = g.tools.pick(ev);
    if (p) this.request(p, ev.clientX, ev.clientY);
  }

  /** confirmation popup for entity p = {kind, id} at screen point (cx, cy); false when it cannot be demolished */
  request(p, cx, cy) {
    const g = this.game;
    this._closePopup();
    if (!p || !SYSTEM_OF[p.kind]) return false;
    const e = (g.state[LIST_OF[p.kind]] || []).find((x) => x.id === p.id);
    if (!e) return false;
    if (p.kind === 'building' && e.type === 'home') {
      g.events.emit('toast', { text: t('ui.demolish.noHome'), kind: 'bad' });
      g.events.emit('sfx', { name: 'error' });
      return false;
    }
    if (p.kind === 'building' && e.owner === 'investor') {
      g.events.emit('toast', { text: t('ui.demolish.investor'), kind: 'bad' });
      g.events.emit('sfx', { name: 'error' });
      return false;
    }
    this._openPopup({ kind: p.kind, id: p.id }, cx, cy);
    return true;
  }

  onKey(ev) {
    if (ev.key === 'Escape' && this.popup) { this._closePopup(); return true; }
    return false;
  }

  _openPopup(p, cx, cy) {
    const g = this.game;
    const name = this._entityName(p.kind, p.id);
    const confirm = el('button', { class: 'btn btn-danger', text: t('ui.demolish.confirmBtn'), onclick: () => this._confirm(p) });
    const cancel = el('button', { class: 'btn', text: t('ui.cancel'), onclick: () => this._closePopup() });
    const pop = el('div', { class: 'popup demolish-popup' }, [
      el('div', { class: 'popup-text', text: t('ui.demolish.confirm', { name }) }),
      el('div', { class: 'popup-actions' }, [cancel, confirm]),
    ]);
    const root = document.getElementById('ui') || document.body;
    root.append(pop);
    const z = uiZoom(), w = 230 * z, h = 96 * z;   // screen px (GUI scale)
    pop.style.left = `${uiPx(Math.max(8, Math.min(window.innerWidth - w - 8, cx - w / 2)))}px`;
    pop.style.top = `${uiPx(Math.max(8, Math.min(window.innerHeight - h - 8, cy - h - 12)))}px`;
    this.popup = pop;
    // Enter = demolish (the danger button), Esc = cancel; the game keys wait while it is open
    this._popKey = keyLayer(pop, () => this._closePopup());
    g.events.emit('sfx', { name: 'click' });
  }

  _confirm(p) {
    const g = this.game;
    const sys = g[SYSTEM_OF[p.kind]];
    const name = this._entityName(p.kind, p.id);
    this._closePopup();
    const ok = sys && typeof sys.remove === 'function' ? sys.remove(p.id) : false;
    if (ok === false) {
      g.events.emit('sfx', { name: 'error' });
      return;
    }
    g.events.emit('sfx', { name: 'demolish' });
    g.events.emit('toast', { text: t('ui.demolish.done', { name }), kind: 'info' });
    g.events.emit('select', null);
  }

  _closePopup() {
    if (this._popKey) { this._popKey(); this._popKey = null; }
    if (this.popup) { this.popup.remove(); this.popup = null; }
  }
}
