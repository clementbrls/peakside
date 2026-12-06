// Select tool: click an entity to select it (emits `select`), hover shows a pointer cursor.
export class SelectTool {
  constructor(game) {
    this.game = game;
    this.cursor = 'default';
    this._last = null;
    this._acc = 0;
    this.hovered = null;
  }

  activate() { this._setCursor('default'); }
  deactivate() { this.hovered = null; }

  onPointerMove(hit, ev) {
    this._last = { clientX: ev.clientX, clientY: ev.clientY };
  }

  onPointerDown(hit, ev) {
    const g = this.game;
    if (ev.button === 2) { g.events.emit('select', null); return; }
    const p = g.tools.pick(ev);
    if (p) {
      g.events.emit('select', { kind: p.kind, id: p.id });
      g.events.emit('sfx', { name: 'click' });
    } else {
      g.events.emit('select', null);
    }
  }

  onKey(ev) {
    if (ev.key === 'Escape') { this.game.events.emit('select', null); return true; }
    return false;
  }

  update(dt) {
    // throttled hover test -> pointer cursor over selectable things
    this._acc += dt;
    if (this._acc < 0.12 || !this._last) return;
    this._acc = 0;
    const p = this.game.tools.pick(this._last);
    this._last = null;
    const h = p ? `${p.kind}:${p.id}` : null;
    if (h !== this.hovered) {
      this.hovered = h;
      this._setCursor(p ? 'pointer' : 'default');
      this.game.events.emit('hover', p ? { kind: p.kind, id: p.id } : null);
    }
  }

  _setCursor(c) { this.game.renderer.domElement.style.cursor = c; }
}
