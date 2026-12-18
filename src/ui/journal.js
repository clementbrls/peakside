// Journal: the resort log. Uninvited news (events, weather, missions, night summaries...) lands here instead of
// popping up; the Thought feed panel shows it (bell + unread badge). Not saved. `toast` payloads with a tier of
// 'news' / 'log' are added by ui/toast.js. Emits `journal:changed` { unread }.
const MAX = 40;

export class Journal {
  constructor(game) {
    this.game = game;
    this.entries = [];     // newest first: { text, kind, focus, season, week, minutes, n }
    this.unread = 0;
    this._off = game.events.on('game:loaded', () => { this.entries.length = 0; this.unread = 0; this._emit(); });
  }

  add({ text, kind, focus } = {}) {
    if (!text) return;
    const tm = this.game.state.time || {};
    const last = this.entries[0];
    if (last && last.text === text && last.week === tm.day && last.season === tm.season) last.n++;
    else {
      this.entries.unshift({ text, kind: kind || 'info', focus: focus || null, season: tm.season, week: tm.day, minutes: tm.minutes, n: 1 });
      if (this.entries.length > MAX) this.entries.length = MAX;
    }
    this.unread = Math.min(MAX, this.unread + 1);
    this._emit();
  }

  markRead() {
    if (!this.unread) return;
    this.unread = 0;
    this._emit();
  }

  _emit() { this.game.events.emit('journal:changed', { unread: this.unread }); }

  dispose() { this._off?.(); }
}
