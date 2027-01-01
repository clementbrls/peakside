// HUD top bar: money, date, visitors, stars/reputation, weather, speed controls.
import { el, fmtMoney, fmtNumber } from './dom.js';
import { icon, starIcon } from './icons.js';
import { t, onLangChange } from '../core/i18n.js';
import { TIME, CALENDAR } from '../config/balance.js';
import { fmtWeekDates } from './kit.js';
import { isTyping } from './dom.js';
import { snowDatum } from '../sim/snow.js';
import { FastForward } from '../sim/fastForward.js';
import { uiPx } from './uiScale.js';
import { levelGauge, levelNeeds } from './demandView.js';
import { GoalChip } from './goal.js';

const SPEED_ICONS = ['pause', 'play', 'play2', 'play3'];
const lc = (s) => s.charAt(0).toLowerCase() + s.slice(1);
const WEATHER_ICON = { sunny: 'sunny', cloudy: 'cloudy', snow: 'snowy', storm: 'storm' };
const GOAL_MIN = 170;   // px: narrowest goal chip in a one-row top bar

export class Hud {
  constructor(game, parent) {
    this.game = game;
    this._cache = {};
    this._acc = 1;
    this._build(parent);
    this._offs = [
      game.events.on('money:changed', (p) => this._flashMoney(p)),
      game.events.on('speed:changed', () => this._refreshSpeed()),
      game.events.on('fastforward:changed', () => this._refreshSpeed()),
      game.events.on('game:loaded', () => { this._shown = undefined; }),
      onLangChange(() => { this._cache = {}; this._clockW = 0; this._netKey = null; this._refreshStatic(); this.refresh(); }),
    ];
    this._onKey = (e) => this._key(e);
    window.addEventListener('keydown', this._onKey);
    this._refreshStatic();
    this.refresh();
    this._initTooltips(parent);
  }

  /** Replaces the tiny native `title` tooltips of the whole UI by a readable (>= 14 px) frosted bubble. */
  _initTooltips(parent) {
    const root = parent.closest('#ui') || parent;
    const tip = el('div', { class: 'ui-tip' });
    tip.style.display = 'none';
    root.append(tip);
    let cur = null, timer = 0;
    const restore = () => {
      clearTimeout(timer);
      if (cur && cur.dataset.tip != null) { cur.title = cur.dataset.tip; delete cur.dataset.tip; }
      cur = null;
      tip.style.display = 'none';
    };
    const show = () => {
      if (!cur || !cur.isConnected) { restore(); return; }
      tip.textContent = cur.dataset.tip;
      tip.style.display = 'block';
      const r = cur.getBoundingClientRect(), tr = tip.getBoundingClientRect();
      let x = r.left + r.width / 2 - tr.width / 2;
      x = Math.max(8, Math.min(window.innerWidth - tr.width - 8, x));
      let y = r.top - tr.height - 8;
      if (y < 8) y = r.bottom + 8;
      tip.style.left = `${uiPx(x)}px`; tip.style.top = `${uiPx(y)}px`;   // screen px -> #ui px (GUI scale)
    };
    this._tipOver = (e) => {
      if (e.pointerType === 'touch') return;
      const n = e.target.closest ? e.target.closest('[title],[data-tip]') : null;
      if (n === cur) return;
      restore();
      if (!n || !(n.title || n.dataset.tip) || !root.contains(n) || n === tip) return;
      if (n.title) { n.dataset.tip = n.title; n.removeAttribute('title'); }
      cur = n;
      timer = setTimeout(show, 350);
    };
    this._tipOut = (e) => { if (cur && !cur.contains(e.relatedTarget)) restore(); };
    root.addEventListener('pointerover', this._tipOver);
    root.addEventListener('pointerout', this._tipOut);
    root.addEventListener('pointerdown', restore);
    this._tipRoot = root; this._tipEl = tip; this._tipRestore = restore;
  }

  _build(parent) {
    const mk = (cls, iconName, title) => el('div', { class: `chip ${cls}`, title }, [el('span', { class: 'chip-ico', html: iconName ? icon(iconName, 20) : '' })]);
    this.money = mk('chip-money', 'money');
    this.moneyVal = el('span', { class: 'val' });
    this.moneyDelta = el('span', { class: 'delta' });
    this.money.append(el('span', { class: 'stack' }, [this.moneyVal, this.moneyDelta]));
    // the cash chip opens the bank (loans, debt)
    this._clickable(this.money, { panel: 'bank' });

    // time block: big clock | week + dates over season / holiday period | speed segment; day progress along the bottom
    this.date = el('div', { class: 'chip chip-date' });
    this.timeEl = el('span', { class: 'clock-time' });
    this.dateMain = el('span', { class: 'clock-week' });
    this.datePeriod = el('span', { class: 'clock-sub' });
    this.dayFill = el('i');
    // season timeline: periods as segments + a "now" marker (tap / hover: where we are in the season)
    this.seasonBar = el('span', { class: 'clock-season', role: 'img' }, CALENDAR.phases.map((ph) => el('i', {
      class: ph.holiday ? 'hol' : '', style: `flex: ${ph.to - ph.from + 1}`,
    })));
    this.seasonFill = el('b', { class: 'season-now' });
    this.seasonBar.append(this.seasonFill);
    this.seasonPop = el('div', { class: 'season-pop' });
    this.seasonPop.hidden = true;
    this.date.append(this.seasonBar);
    this.date.addEventListener('click', (e) => {
      if (e.target.closest('.speed')) return;
      this.seasonPop.hidden = !this.seasonPop.hidden;
      if (!this.seasonPop.hidden) { clearTimeout(this._popT); this._popT = setTimeout(() => { this.seasonPop.hidden = true; }, 5000); }
    });
    this.date.append(this.timeEl, el('span', { class: 'stack clock-date' }, [this.dateMain, this.datePeriod]), el('span', { class: 'clock-day' }, this.dayFill));

    this.visitors = mk('chip-visitors', 'users');
    this.visVal = el('span', { class: 'val' });
    // demand by skier level (SimCity-like gauges): what each level still lacks (src/ui/demandView.js)
    this.visGauge = levelGauge();
    this._gaugeAcc = 99;
    this.visitors.append(this.visVal, this.visGauge.root);

    this.rep = el('div', { class: 'chip chip-rep' });
    this.starsEl = el('span', { class: 'stars' });
    this.repVal = el('span', { class: 'sub' });
    this.rep.append(el('span', { class: 'stack' }, [this.starsEl, this.repVal]));

    this.weather = el('div', { class: 'chip chip-weather' });
    this.weatherIco = el('span', { class: 'chip-ico' });
    this.weatherVal = el('span', { class: 'val' });
    this.weather.append(this.weatherIco, this.weatherVal);

    // speed controls live in the date chip (one "time" block)
    this.speedWrap = el('div', { class: 'speed speed-inline' });
    this.speedBtns = TIME.SPEEDS.map((s, i) => {
      const b = el('button', { class: 'speed-btn', 'data-i': i, onclick: () => this.game.clock.setSpeed(i), html: icon(SPEED_ICONS[i], 18) });
      this.speedWrap.append(b);
      return b;
    });

    // "go to tonight": plays the rest of the day at full speed (src/sim/fastForward.js); hidden at night and for guests
    this.ff = new FastForward(this.game);
    this.game.fastForward = this.ff;   // also "advance to the goal" (goal chip, bank panel)
    this.ffBtn = el('button', { class: 'speed-btn speed-ff', onclick: () => { this.ff.toggle(); this.game.events.emit('sfx', { name: 'click' }); }, html: icon('toEnd', 18) });
    this.speedWrap.append(this.ffBtn);

    this.date.classList.add('chip-clock');
    this.date.append(this.speedWrap);

    // the skiers chip opens the resort's Visitors tab, the stars chip its Objectives tab
    this._clickable(this.visitors, { panel: 'station', tab: 'visitors' });
    this._clickable(this.rep, { panel: 'station', tab: 'objectives' });

    // pinned savings goal: a chip next to the cash (wide screens) + a bar along the cash chip (src/ui/goal.js)
    this.goal = new GoalChip(this.game, this.money);

    // left group: cash, goal, time | right group: skiers, stars, weather (+ compass, mounted by ui.js in `right`)
    this.left = el('div', { class: 'hud-group hud-left' }, [this.money, this.goal.root, this.date]);
    this.right = el('div', { class: 'hud-group hud-right' }, [this.visitors, this.rep, this.weather]);
    this.root = el('div', { class: 'hud' }, [this.left, this.right]);
    this._parent = parent;
    parent.append(this.root);
    this.root.append(this.seasonPop);
    // multiplayer guest: why time stands still (the host paused / is away / a new week is waiting for the host),
    // a small pill under the clock (_refreshNet). A `.chip`: the left cards make room for it (_layout).
    this.netPill = el('div', { class: 'chip net-pill', role: 'status' });
    this.netPill.hidden = true;
    this.root.append(this.netPill);
    // one row when it fits, else two tidy rows (_layout); the cards, the feed and the toasts placed under the bar read
    // its bottom per column (--hud-h, --hud-lb, --hud-rb: style.css "HUD layout")
    this._onResize = () => this._layout();
    window.addEventListener('resize', this._onResize);
    if (typeof ResizeObserver === 'function') {
      this._ro = new ResizeObserver(() => this._layout());
      for (const n of [this.root, this.money, this.goal.root, this.date, this.right]) this._ro.observe(n);
    }
    requestAnimationFrame(() => this._layout());
  }

  /** observes a chip added to the bar later (compass) so the layout follows its size */
  watch(node) { this._ro?.observe(node); this._layout(); }

  /**
   * Top bar layout. Wide screens: one row (cash, goal, time ... skiers, stars, weather, compass). When that row does
   * not fit: two rows, the time block going under the cash ("hud-two"), and the goal with it when even the first row
   * is too wide ("hud-goal-down"). Portrait phones have their own fixed arrangement (style.css). Then publishes, in
   * #ui px from the top of the bar: --hud-h (whole bar), --hud-lb / --hud-rb (bottom of the chips over the left / right
   * column), so the cards and the feed start one gap under what is above THEM.
   */
  _layout() {
    const r = this.root;
    if (!r.isConnected) return;
    const vis = (n) => !!n && !n.hidden && n.offsetParent !== null;
    const cs = getComputedStyle(r);
    const gap = parseFloat(cs.columnGap) || 8;
    const W = r.clientWidth;
    const rightW = [...this.right.children].filter((n) => vis(n) && getComputedStyle(n).position !== 'absolute')
      .reduce((a, n, i) => a + n.offsetWidth + (i ? gap : 0), 0);
    const goalW = vis(this.goal.root) ? this.goal.root.offsetWidth + gap : 0;
    // the time block is measured in its one-row form (landscape phones drop its date text in two-row mode)
    if (!r.classList.contains('hud-two') || !this._clockW) this._clockW = this.date.offsetWidth;
    // one row: the goal chip may shrink down to GOAL_MIN (its name gets an ellipsis)
    const left = [this.money.offsetWidth, goalW && Math.min(goalW - gap, GOAL_MIN), this._clockW].filter((w) => w > 0);
    const one = left.reduce((a, b) => a + b + gap, 0) + rightW;
    const two = one > W + 0.5;
    const goalDown = two && goalW > 0 && this.money.offsetWidth + goalW + gap + rightW > W + 0.5;
    if (r.classList.contains('hud-two') !== two) r.classList.toggle('hud-two', two);
    if (r.classList.contains('hud-goal-down') !== goalDown) r.classList.toggle('hud-goal-down', goalDown);
    this._placeNetPill();
    // bottoms per column (the left cards / dock and the right feed / info panel are at most this wide)
    const hr = r.getBoundingClientRect();
    const colL = Math.min(uiPx(hr.width) / 2, 400), colR = Math.min(uiPx(hr.width) / 2, 310);
    let h = 0, lb = 0, rb = 0;
    for (const c of r.querySelectorAll('.chip')) {
      if (!vis(c)) continue;
      const b = c.getBoundingClientRect();
      const bot = uiPx(b.bottom - hr.top);
      h = Math.max(h, bot);
      if (uiPx(b.left - hr.left) < colL) lb = Math.max(lb, bot);
      if (uiPx(hr.right - b.right) < colR) rb = Math.max(rb, bot);
    }
    const px = (v) => `${Math.round(v)}px`;
    const st = this._parent.style;
    const put = (k, v) => { if (st.getPropertyValue(k) !== v) st.setProperty(k, v); };
    put('--hud-h', px(h || r.offsetHeight));
    put('--hud-lb', px(lb || h));
    put('--hud-rb', px(rb || h));
  }

  /** the guest status pill sits under the clock, its left edge on the clock's */
  _placeNetPill() {
    const p = this.netPill;
    if (!p || p.hidden) return;
    const hr = this.root.getBoundingClientRect(), dr = this.date.getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(this.root).rowGap) || 6;
    const maxX = uiPx(hr.width) - p.offsetWidth;
    const x = `${Math.round(Math.max(0, Math.min(maxX, uiPx(dr.left - hr.left))))}px`;
    const y = `${Math.round(uiPx(dr.bottom - hr.top) + gap)}px`;
    if (p.style.left !== x) p.style.left = x;
    if (p.style.top !== y) p.style.top = y;
  }

  /** multiplayer guest: what the host is doing when our time stands still (null: nothing to say) */
  _netState() {
    const g = this.game, net = g.net;
    if (!net || !net.isGuest) return null;
    const hp = net.hostPause, ph = g.state.time.phase;
    if (hp?.away) return 'away';
    if (ph !== 'day') {
      // the night card / report is ours to read; once it is closed the next week is the host's call
      const rep = g.ui?.report;
      return rep && (rep.card || rep.current || rep.queue?.length) ? null : 'wait';
    }
    if (hp?.hold || g.state.time.speed === 0) return 'paused';
    return null;
  }

  _refreshNet() {
    const st = this._netState();
    const txt = st ? t(`net.pill.${st}`) : '';
    if (this._netKey === txt) return;
    this._netKey = txt;
    const p = this.netPill;
    p.hidden = !st;
    p.className = `chip net-pill${st ? ` net-${st}` : ''}`;
    if (st) p.replaceChildren(el('span', { class: 'net-pill-ico', html: icon(st === 'away' ? 'moon' : st === 'wait' ? 'clock' : 'pause', 16) }), el('span', { text: txt }));
    this._layout();
  }

  /** a HUD chip that opens a panel (`ui:open` payload) on click / Enter / Space */
  _clickable(chip, open) {
    chip.classList.add('chip-btn');
    chip.setAttribute('role', 'button');
    chip.tabIndex = 0;
    const go = () => { this.game.events.emit('ui:open', open); this.game.events.emit('sfx', { name: 'click' }); };
    chip.addEventListener('click', go);
    chip.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
  }

  _refreshStatic() {
    this.money.title = t('ui.hud.moneyBank'); this._cache.moneyTip = null;   // refresh() adds the week's figures
    this.visitors.title = `${t('ui.hud.visitorsOpen')}\n${t('insight.hud.gauge')}`;
    this.rep.title = t('ui.hud.reputationOpen');
    this.speedBtns.forEach((b, i) => {
      const keys = i === 0 ? `${t('input.key.space')} / ${t('input.key.shift')}+1` : `${t('input.key.shift')}+${i + 1}`;
      b.title = `${t(['ui.speed.pause', 'ui.speed.x1', 'ui.speed.x2', 'ui.speed.x4'][i])} [${keys}]`;
    });
  }

  _set(key, node, value, html = false) {
    if (this._cache[key] === value) return;
    this._cache[key] = value;
    if (html) node.innerHTML = value; else node.textContent = value;
  }

  _flashMoney(p) {
    if (!p || !p.delta) return;
    this.money.classList.remove('flash-up', 'flash-down');
    void this.money.offsetWidth;
    this.money.classList.add(p.delta > 0 ? 'flash-up' : 'flash-down');
  }

  _refreshSpeed() {
    const cur = this.game.state.time.speed;
    const ff = !!this.ff?.active;
    this.speedBtns.forEach((b, i) => b.classList.toggle('active', !ff && i === cur));
    if (this.ffBtn) {
      this.ffBtn.classList.toggle('active', ff);
      this.ffBtn.hidden = !this.ff.available();
      this.ffBtn.title = t(ff ? 'ui.ff.stop' : 'ui.ff.start');
    }
  }

  _key(e) {
    // Space = pause / resume; Shift+1..4 = pause, x1, x2, x4 (physical keys: works on AZERTY too). The plain number
    // keys pick the toolbar tools (src/ui/toolbar.js).
    if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    const c = this.game.clock;
    if (e.code === 'Space') { e.preventDefault(); c.togglePause(); return; }
    const m = /^(?:Digit|Numpad)([1-4])$/.exec(e.code);
    if (m && e.shiftKey) { e.preventDefault(); c.setSpeed(+m[1] - 1); }
  }

  /** @param {number} dt real seconds — refresh at ~5 Hz */
  update(dt) {
    this._countUp(dt);
    this._acc += dt;
    this._gaugeAcc += dt;
    if (this._acc < 0.2) return;
    this._acc = 0;
    this.refresh();
  }

  /** F2 juice: soft count-up of the money display when it jumps by a lot (small sales stay instant) */
  _countUp(dt) {
    const m = this.game.state.money;
    const sh = this._shown;
    if (sh === undefined || sh === m) { this._shown = m; return; }
    const diff = m - sh;
    if (Math.abs(diff) < 400) this._shown = m;
    else {
      this._shown = sh + diff * Math.min(1, dt * 5);
      if (Math.abs(m - this._shown) < 1) this._shown = m;
    }
    this._set('money', this.moneyVal, fmtMoney(Math.round(this._shown)));
    this.moneyVal.classList.toggle('neg', this._shown < 0);
  }

  /** season timeline: marker position + the "Week 6 of 20 · ... in 2 weeks · season ends in 9 weeks" text */
  _refreshSeason(wk, total, season, ph) {
    const left = `${((wk - 0.5) / total * 100).toFixed(1)}%`;
    if (this.seasonFill.style.left !== left) this.seasonFill.style.left = left;
    const key = `${wk}|${season}`;
    if (this._seasonKey === key) return;
    this._seasonKey = key;
    const parts = [t('ui.season.week', { week: wk, total, season })];
    const name = (x) => t(x.holiday || x.id === 'lateSeason' ? `ui.period.${x.id}` : `ui.phase.${x.id}`);
    if (ph && (ph.holiday)) parts.push(t('ui.season.now', { name: name(ph) }));
    const nx = CALENDAR.phases.find((x) => x.holiday && x.from > wk);
    if (nx) { const n = nx.from - wk; parts.push(t(n === 1 ? 'ui.season.in1' : 'ui.season.inN', { name: lc(name(nx)), n })); }
    const end = total - wk;
    parts.push(end <= 0 ? t('ui.season.last') : t(end === 1 ? 'ui.season.endIn1' : 'ui.season.endInN', { n: end }));
    const txt = parts.join(' · ');
    this.date.title = txt;
    this.seasonBar.setAttribute('aria-label', txt);
    this.seasonPop.textContent = txt;
  }

  refresh() {
    const g = this.game, s = g.state, tm = s.time, c = g.clock;
    this._set('money', this.moneyVal, fmtMoney(Math.round(this._shown ?? s.money)));
    this.moneyVal.classList.toggle('neg', (this._shown ?? s.money) < 0);
    // the week's OPERATING result (revenue - running costs), like the night report: construction, land and loan
    // repayments are investments, shown apart in the tooltip (and the finance panel), never in this figure
    const fl = g.economy?.todayFlows ? g.economy.todayFlows() : { net: 0, invest: 0, financing: 0, grants: 0, cash: 0 };
    const delta = Math.round(fl.net);
    this._set('delta', this.moneyDelta, delta === 0 ? '' : fmtMoney(delta, { sign: true }));
    this.moneyDelta.classList.toggle('neg', delta < 0);
    const tip = [t('ui.hud.moneyBank'), t('ui.hud.moneyNet', { net: fmtMoney(delta, { sign: true }) })];
    if (fl.pending >= 1) tip.push(t('ui.hud.moneyPending', { amount: fmtMoney(-Math.round(fl.pending), { sign: true }) }));
    if (Math.abs(fl.invest) >= 1) tip.push(t('ui.hud.moneyInvest', { amount: fmtMoney(-Math.round(fl.invest), { sign: true }) }));
    if (Math.abs(fl.financing) >= 1) tip.push(t('ui.hud.moneyLoan', { amount: fmtMoney(-Math.round(fl.financing), { sign: true }) }));
    if (Math.abs(fl.grants) >= 1) tip.push(t('ui.hud.moneyGrant', { amount: fmtMoney(Math.round(fl.grants), { sign: true }) }));
    if (fl.borrowed >= 1) tip.push(t('ui.hud.moneyBorrowed', { amount: fmtMoney(Math.round(fl.borrowed), { sign: true }) }));
    this.goal.refresh();
    if (s.goal) tip.push(this.goal.tipLine());
    const tipS = tip.join('\n');
    if (this._cache.moneyTip !== tipS) {
      this._cache.moneyTip = tipS;
      if (this.money.dataset.tip != null) this.money.dataset.tip = tipS;   // hovered: the bubble owns the text (_initTooltips)
      else this.money.title = tipS;
    }

    let timeStr = c.formatTime();
    if (tm.phase === 'night') timeStr = t('ui.night');
    else if (tm.phase === 'offseason') timeStr = t('ui.offseason');
    this._set('time', this.timeEl, timeStr);
    this.timeEl.classList.toggle('off', tm.phase !== 'day');
    const ffOk = this.ff.available();
    if (this.ffBtn.hidden === ffOk) this.ffBtn.hidden = !ffOk;
    const total = TIME.SEASON_WEEKS, wk = Math.max(1, Math.min(total, tm.day | 0));
    this._set('date', this.dateMain, t('ui.dateWeekOf', { week: wk, total }));
    const p = c.period();
    const ph = CALENDAR.phases.find((x) => wk >= x.from && wk <= x.to);
    this._set('period', this.datePeriod, `${fmtWeekDates(wk)} · ${ph ? t(ph.holiday || ph.id === 'lateSeason' ? `ui.period.${ph.id}` : `ui.phase.${ph.id}`) : ''}`);
    this.datePeriod.classList.toggle('holiday', !!p);
    this._refreshSeason(wk, total, tm.season, ph);
    const f = tm.phase === 'day' ? (tm.minutes - TIME.DAY_START_MIN) / (TIME.DAY_END_MIN - TIME.DAY_START_MIN) : tm.phase === 'night' ? 1 : 0;
    const dayW = `${Math.round(Math.min(1, Math.max(0, f)) * 1000) / 10}%`;
    if (this.dayFill.style.width !== dayW) this.dayFill.style.width = dayW;

    const present = g.skiers?.presentCount?.() ?? 0;
    this._set('vis', this.visVal, `${fmtNumber(present)} / ${fmtNumber(s.stats.today.visitors)}`);
    if (this._gaugeAcc >= 1) { this._gaugeAcc = 0; this.visGauge.set(levelNeeds(g)); }

    const stars = s.stars | 0;
    this._set('stars', this.starsEl, [0, 1, 2, 3, 4].map((i) => starIcon(i < stars, 15)).join(''), true);
    this._set('rep', this.repVal, t('ui.hud.repVal', { n: Math.round(s.reputation) }));

    const w = g.weather?.today || s.weather.today;
    this._set('wico', this.weatherIco, icon(WEATHER_ICON[w] || 'sunny', 20), true);
    const temp = g.weather ? g.weather.temperature(snowDatum()) : s.weather.tempBase; // at the (start) village
    this._set('temp', this.weatherVal, `${Math.round(temp)}\u00b0C`);
    // tooltip: weather + snow by altitude (village / summit)
    const village = Math.round(s.weather.villageDepthCm ?? 0);
    const summit = Math.round(g.weather?.summitDepth ? g.weather.summitDepth() : village);
    this.weather.title = `${t(`ui.weather.${w}`)} · ${t('panel.station.snowVal', { village, summit })}`;
    this._refreshSpeed();
    this._refreshNet();
  }

  dispose() {
    for (const off of this._offs) off();
    this.ff?.dispose();
    if (this.game.fastForward === this.ff) this.game.fastForward = null;
    this.goal?.dispose();
    this._ro?.disconnect();
    window.removeEventListener('resize', this._onResize);
    window.removeEventListener('keydown', this._onKey);
    if (this._tipRoot) {
      this._tipRestore();
      this._tipRoot.removeEventListener('pointerover', this._tipOver);
      this._tipRoot.removeEventListener('pointerout', this._tipOut);
      this._tipEl.remove();
    }
    this.root.remove();
  }
}
