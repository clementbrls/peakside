// A small fanfare (toast + sound) when the resort crosses one of the hidden thresholds of the model:
// renown past DEMAND.SIZE_REF_M of connected pistes ("big ski area"), lift upkeep economies of scale past
// LIFT_FLEET.FREE_UPTO lifts. Only an upward crossing made while playing counts (not a loaded save that is already
// past it), once per threshold and game session (no repeat when a piste is rebuilt around the limit).
// Mounted by ui.js: `new Milestones(game)`, `dispose()`.
import { renownState, fleetState } from './demandView.js';

export class Milestones {
  constructor(game) {
    this.game = game;
    this._done = new Set();
    this._baseline();
    const ev = game.events;
    this._offs = [
      ev.on('network:rebuilt', () => this._check()),
      ev.on('lifts:changed', () => this._check()),
      ev.on('game:loaded', () => this._baseline()),
    ];
  }

  /** what is already past a threshold now never gets the fanfare */
  _baseline() {
    this._renown = renownState(this.game).on;
    this._fleet = fleetState(this.game).on;
  }

  _check() {
    const g = this.game;
    const rn = renownState(g).on, fl = fleetState(g);
    if (rn && !this._renown) this._fire('renown', 'insight.toast.renown', {});
    if (fl.on && !this._fleet) this._fire('fleet', 'insight.toast.fleet', { from: fl.from });
    this._renown = rn; this._fleet = fl.on;
  }

  _fire(id, text, params) {
    if (this._done.has(id)) return;
    this._done.add(id);
    const ev = this.game.events;
    ev.emit('toast', { text, params, kind: 'good', tier: 'news', important: true });
    ev.emit('sfx', { name: 'fanfare' });
  }

  dispose() { for (const off of this._offs) off(); }
}
