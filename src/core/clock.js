// Game clock: time of day, speed, day/night phases. Drives state.time.
import { TIME, CALENDAR } from '../config/balance.js';

export const MINUTES_PER_SECOND = (TIME.DAY_END_MIN - TIME.DAY_START_MIN) / TIME.DAY_SECONDS; // 2.625

export class Clock {
  constructor(game) {
    this.game = game;
    this._lastHour = -1;
    this._lastMinutes = game.state.time.minutes;
    this._prevSpeed = 1; // speed index to restore on unpause
    this.hold = false; // set true by UI modals etc. to freeze time without changing the speed
  }

  get time() { return this.game.state.time; }
  get minutes() { return this.time.minutes; }
  get hour() { return Math.floor(this.time.minutes / 60); }
  /** speed multiplier (0 when paused) */
  get speed() { return TIME.SPEEDS[this.time.speed] ?? 1; }
  get speedIndex() { return this.time.speed; }
  get paused() { return this.time.speed === 0 || this.hold; }
  get phase() { return this.time.phase; }
  set phase(p) { this.time.phase = p; }

  /** @param {number} i index into TIME.SPEEDS (0 pause, 1 x1, 2 x2, 3 x4) */
  setSpeed(i) {
    i = Math.max(0, Math.min(TIME.SPEEDS.length - 1, i | 0));
    if (this.time.speed > 0) this._prevSpeed = this.time.speed;
    this.time.speed = i;
    this.game.events.emit('speed:changed', { speed: i });
  }

  togglePause() {
    if (this.time.speed === 0) this.setSpeed(this._prevSpeed || 1);
    else this.setSpeed(0);
  }

  formatTime() {
    const m = Math.floor(this.time.minutes);
    return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  }

  /** 0 = Monday ... 6 = Sunday */
  dayOfWeek() {
    return (TIME.FIRST_WEEKDAY + this.time.day - 1) % 7;
  }

  /** calendar period id for the current day, or null */
  period() {
    const d = this.time.day;
    for (const p of CALENDAR.periods) if (d >= p.from && d <= p.to) return p.id;
    return null;
  }

  /** combined weekday x holiday attendance factor */
  calendarFactor() {
    const d = this.time.day;
    let f = CALENDAR.weekdayFactor[this.dayOfWeek()];
    for (const p of CALENDAR.periods) if (d >= p.from && d <= p.to) f *= p.factor;
    return f;
  }

  liftsOpen() {
    const t = this.time;
    return t.phase === 'day' && t.minutes >= TIME.LIFTS_OPEN_MIN && t.minutes < TIME.DAY_END_MIN;
  }

  boardingAllowed() {
    return this.liftsOpen() && this.time.minutes < TIME.LAST_RIDE_MIN;
  }

  /** 0 (night) .. 1 (full day) — used by scenery & window lights */
  daylight() {
    const t = this.time;
    if (t.phase === 'night') return 0;
    if (t.phase === 'offseason') return 1;
    const h = t.minutes / 60;
    const sm = (a, b, x) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };
    // 07:30 sunrise (0.15) -> 09:00 full; fades from 15:30 to 18:00
    return 0.15 + 0.85 * sm(7.5, 9, h) - 0.9 * sm(15.5, 18, h);
  }

  /** Begin a fresh day: called by simulation.startNextDay(). */
  beginDay() {
    this.time.minutes = TIME.DAY_START_MIN;
    this.time.phase = 'day';
    this._lastMinutes = this.time.minutes;
    this._lastHour = this.hour;
  }

  /** @param {number} dt real seconds (clamped) */
  update(dt) {
    const t = this.time;
    if (t.phase !== 'day' || this.paused) return;
    const prev = t.minutes;
    t.minutes = Math.min(TIME.DAY_END_MIN, prev + dt * this.speed * MINUTES_PER_SECOND);
    const ev = this.game.events;
    // detect resets by other modules (minutes jumping backwards)
    if (prev < this._lastMinutes) this._lastHour = Math.floor(prev / 60);
    this._lastMinutes = t.minutes;
    const h = Math.floor(t.minutes / 60);
    if (h !== this._lastHour) {
      this._lastHour = h;
      ev.emit('time:hour', { hour: h });
    }
    if (prev < TIME.LAST_RIDE_MIN && t.minutes >= TIME.LAST_RIDE_MIN) ev.emit('lifts:closing');
    // the night waits for every skier to be home or stuck, and for the rescue helicopter (skiers.nightReady)
    if (t.minutes >= TIME.DAY_END_MIN && (this.game.skiers?.nightReady?.() ?? true)) {
      t.phase = 'night';
      ev.emit('day:end');
    }
  }
}
