// Night report (every evening, can be disabled) and season report (`season:end`).
// The night report is a corner card that never blocks: the next week starts by itself (simulation._auto) and the card
// stays on screen, folded, until the player closes it (its detail modal and the season report freeze the clock). With
// the option `nightPause` (settings: "Pause at the weekly report") the card waits for "Continue" instead.
import { localDec } from '../core/numfmt.js';
import { el, fmtMoney, fmtNumber } from './dom.js';
import { icon, starIcon } from './icons.js';
import { openModal, bar, faceSvg, moodColor, feedbackText, feedbackPlace, showPlace, WEATHER_ICON, modalCount, fmtWeekDates, whenNoModal } from './kit.js';
import { createChart } from './chart.js';
import { t, onLangChange, getLang } from '../core/i18n.js';
import { TIME, waitMinutes } from '../config/balance.js';
import { adviceText } from '../sim/advice.js';
import { pisteMapButton } from './pisteMapModal.js';

const REV_COLORS = { ticket: '#7fa3ff', food: '#f0b070', rental: '#7cc9a0', school: '#b49cf0', lodging: '#f08fb0', grant: '#f2cf5a' };
const EXP_COLORS = { build: '#a9b3d3', liftUpkeep: '#ee8c8a', buildingUpkeep: '#f0a58a', grooming: '#8fc6e8', snowmaking: '#9fd6f2', marketing: '#b8a6f0', loan: '#c9a0e0', interest: '#e08fb0', heli: '#e0605e' };

/** mood colour; no skier this week (mood 0): neutral, not "bad" */
const moodCol = (mood) => (mood ? moodColor(mood) : 'var(--muted)');

export class ReportModal {
  constructor(game, parent) {
    this.game = game;
    this.parent = parent;
    this.queue = [];
    this.current = null;
    this._lastNight = '';
    this._lastSeason = '';
    this._timers = [];
    this._offs = [
      game.events.on('night:report', (r) => this._onNight(r)),
      game.events.on('season:end', (r) => this._onSeason(r)),
      game.events.on('day:start', () => this._onDayStart()),
      onLangChange(() => this._relangCard()),   // the language changed (settings) while the night card is up
    ];
    this.card = null;
  }

  /** is a report currently displayed? */
  get isOpen() { return !!this.current; }

  _onNight(r) {
    if (!r) return;
    const key = `${r.season}:${r.day}`;
    if (key === this._lastNight) return; // may be emitted twice (economy + simulation)
    this._lastNight = key;
    // "advance to the goal" chains the weeks: no card, its digest sums them up (src/sim/fastForward.js, ui/goal.js)
    if (this.game.fastForward?.chaining) return;
    if (this.game.state.options?.nightReport === false) {
      // no report: the night just passes (small toast); the season-end report still shows
      this.game.events.emit('toast', { text: 'fx.night.passed', params: { net: fmtMoney(r.net || 0, { sign: true }) }, kind: (r.net || 0) >= 0 ? 'good' : 'info', tier: 'news', important: true });
      this._later(() => this._startNextDay(), 1200);
      return;
    }
    // F2: non-blocking corner card that continues by itself; the full report opens on demand
    this._showNightCard(r);
  }

  // ------------------------------------------------------------------ night card (non-modal, auto-continues)
  _showNightCard(r) {
    this._dismissCard();
    const g = this.game, T = TIME.REPORT_SECONDS, C = 2 * Math.PI * 18;
    const pause = this._pauses(), guest = !!g.net?.isGuest;
    const net = Math.round(r.net || 0), mood = r.mood || 0;
    const num = el('span', { class: 'nc-num', text: String(T) });
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 44 44'); svg.setAttribute('class', 'nc-ring');
    const track = document.createElementNS(svgNS, 'circle');
    const prog = document.createElementNS(svgNS, 'circle');
    for (const c of [track, prog]) { c.setAttribute('cx', '22'); c.setAttribute('cy', '22'); c.setAttribute('r', '18'); c.setAttribute('fill', 'none'); c.setAttribute('stroke-width', '4'); }
    track.setAttribute('class', 'nc-track'); prog.setAttribute('class', 'nc-prog');
    prog.setAttribute('stroke-linecap', 'round'); prog.setAttribute('stroke-dasharray', C.toFixed(2)); prog.setAttribute('stroke-dashoffset', '0');
    prog.setAttribute('transform', 'rotate(-90 22 22)');
    svg.append(track, prog);
    const dates = fmtWeekDates(r.day);
    const root = el('div', { class: `panel night-card ${net >= 0 ? 'good' : 'bad'}`, role: 'status' }, [
      el('div', { class: 'nc-head' }, [
        pause || guest ? null : el('div', { class: 'nc-ringbox', title: t('fx.night.next') }, [svg, num]),
        el('div', { class: 'nc-titles' }, [
          el('div', { class: 'nc-title', text: t('fx.night.title', { week: r.day, day: r.day }) }),
          el('div', { class: 'nc-sub', text: t('panel.report.sub', { season: r.season, week: r.day, day: r.day, dates }) }),
        ]),
        el('button', { class: 'icon-btn nc-x', type: 'button', 'aria-label': t('panel.close'), title: t('panel.close'), html: '&times;', onclick: () => { g.events.emit('sfx', { name: 'click' }); this._dismissCard(); } }),
      ]),
      el('div', { class: 'nc-net', text: fmtMoney(net, { sign: true }) }),
      el('div', { class: 'nc-stats' }, [
        el('span', { class: 'nc-st' }, [el('span', { html: icon('users', 18) }), el('b', { text: fmtNumber(r.visitors || 0) }), el('small', { text: t('fx.night.visitors') })]),
        el('span', { class: 'nc-st', style: { color: moodCol(mood) } }, [el('span', { html: faceSvg(mood, 20) }), el('b', { text: mood ? `${Math.round(mood)}%` : '—' })]),
      ]),
      ...this._cardFeedback(r, () => card),
      ...this._cardSummary(r),
      el('div', { class: 'nc-btns' }, [
        el('button', { class: 'btn', type: 'button', text: t('fx.night.detail'), onclick: () => this._cardDetail(r) }),
        guest ? null : el('button', { class: 'btn btn-primary nc-go', type: 'button', text: `${t('fx.night.skip')} ›`, onclick: () => { g.events.emit('sfx', { name: 'click' }); this._cardDone(); } }),
      ]),
    ]);
    const card = { root, r, left: T, timer: 0, mode: pause ? 'pause' : 'auto', stay: pause };
    // auto mode: the ring mirrors the simulation's own countdown (it is what starts the next week); nothing here can
    // delay it, a held card or a hovered pointer included
    if (!pause && !guest) {
      card.timer = setInterval(() => {
        const left = g.simulation?.autoLeft ?? -1;
        if (left < 0) return;
        card.left = left;
        prog.setAttribute('stroke-dashoffset', (C * (1 - Math.min(1, left / T))).toFixed(2));
        const n = String(Math.ceil(left));
        if (num.textContent !== n) num.textContent = n;
      }, 100);
    }
    this.card = card;
    this.parent.append(root);
    if (g.state.time.phase !== 'night') this._settleCard(card);   // re-opened after the week began: straight to the folded form
  }

  /** wait for "Continue" at the weekly report? (host / solo only: a guest follows the host's clock) */
  _pauses() { const g = this.game; return !!g.state.options?.nightPause && !g.net?.isGuest; }

  /** the next week began: an auto card folds (no countdown, no Continue) and stays until closed; a held one goes */
  _onDayStart() {
    const c = this.card;
    if (!c) return;
    if (c.mode === 'auto') this._settleCard(c); else this._dismissCard();
  }

  _settleCard(c) {
    clearInterval(c.timer);
    c.stay = false;
    c.root.classList.add('past');
    c.root.classList.remove('aside');
  }

  /** rebuilds the night card in the new language, keeping its countdown and its "held" state */
  _relangCard() {
    const c = this.card;
    if (!c) return;
    clearInterval(c.timer);
    c.root.remove();
    this.card = null;
    this._showNightCard(c.r);
    const n = this.card;
    if (!n) return;
    n.left = c.left;
    n.root.style.animation = 'none';
    if (c.root.classList.contains('aside')) this._holdCard(n);
  }

  /** the short report's two feedback lines: top complaint (with "Montre-moi" when it has a place) and top compliment */
  _cardFeedback(r, getCard) {
    const g = this.game, out = [];
    const txt = (e, kind) => (e.text && e.text !== e.key ? e.text : feedbackText(g, kind, e.key));
    const bad = (r.complaintsTop3 || []).find((c) => c && c.count > 0);
    const good = (r.complimentsTop3 || []).find((c) => c && c.count > 0);
    if (bad) {
      const place = feedbackPlace(g, { key: bad.key });
      out.push(el('div', { class: 'nc-fb bad', title: t('insight.report.complaint') }, [
        el('span', { text: txt(bad, 'complaint') }),
        // the card waits for "Continuer" once the player went to look
        place ? el('button', { class: 'btn', type: 'button', text: t('tutorial.showMe'), onclick: () => { const c = getCard(); if (c) this._holdCard(c); showPlace(g, place); } }) : null,
      ]));
    }
    if (good) out.push(el('div', { class: 'nc-fb good', title: t('insight.report.compliment') }, [el('span', { text: txt(good, 'compliment') })]));
    return out;
  }

  /** the night card is the one night summary: today's event result and the missions done (no separate toasts) */
  _cardSummary(r) {
    const out = [];
    const e = (r.events || [])[0];
    if (e && (e.title || e.text)) out.push(el('div', { class: `nc-fb ${e.ok === true ? 'good' : e.ok === false ? 'bad' : ''}` }, [el('span', { text: [e.title, e.text].filter(Boolean).join(getLang() === 'fr' ? ' : ' : ': ') })]));
    for (const x of marketingLines(r)) out.push(el('div', { class: 'nc-fb good' }, [el('span', { text: x })]));
    const n = (r.missionsDone || []).length;
    if (n) out.push(el('div', { class: 'nc-fb good' }, [el('span', { text: t('ui.report.missionsDone', { n }) })]));
    return out;
  }

  /**
   * "Montre-moi" in the full night report: closes it, flies to the place and puts the short night card back (held,
   * no countdown) so that the next week still starts from its "Continuer" once the player has looked.
   */
  _showFrom(m, r, place) {
    const seasonPending = this.queue.some((q) => q.type === 'season');
    m.close();
    if (!seasonPending && this.game.state.time.phase === 'night' && !this.current) {
      this._showNightCard(r);
      if (this.card) this._holdCard(this.card);
    }
    showPlace(this.game, place);
  }

  /** the player went to look at a place: the card waits for "Continuer" (no countdown) on the left, out of the
   *  way of the info panel that opened on the right */
  _holdCard(c) {
    if (c.mode === 'pause') c.stay = true;
    c.root.classList.add('aside');
  }

  _dismissCard() {
    const c = this.card;
    if (!c) return;
    this.card = null;
    clearInterval(c.timer);
    c.root.classList.add('out');
    setTimeout(() => c.root.remove(), 260);
  }

  /** the countdown ended (or "Continuer"): next day, unless the season report is on its way */
  _cardDone() {
    const c = this.card;
    if (!c) return;
    if (this.queue.some((q) => q.type === 'season') || this.current) { this._dismissCard(); return; }
    if (c.mode === 'pause') this._dismissCard();   // an auto card folds when day:start comes
    this._startNextDay();
  }

  _cardDetail(r) {
    this._dismissCard();
    this.game.events.emit('sfx', { name: 'click' });
    this._enqueue({ type: 'night', data: r });
  }

  _onSeason(r) {
    const season = r?.season ?? this.game.state.time.season;
    const key = String(season);
    if (key === this._lastSeason) return;
    this._lastSeason = key;
    this._dismissCard();
    this._enqueue({ type: 'season', data: r || {}, season });
  }

  _later(fn, ms) {
    const id = setTimeout(() => { this._timers = this._timers.filter((x) => x !== id); fn(); }, ms);
    this._timers.push(id);
  }

  _enqueue(item) {
    this.queue.push(item);
    if (!this.current) this._next();
  }

  _next() {
    const item = this.queue.shift();
    if (!item) { this.current = null; return; }
    if (modalCount() > 0) {
      // another modal is open (pause menu, star unlock...): wait for it; `current` holds the place meanwhile
      const ph = { waiting: true, close() { ph.cancelled = true; } };
      this.current = ph;
      whenNoModal(() => { if (!ph.cancelled && this.current === ph) this._open(item); });
      return;
    }
    this._open(item);
  }

  _open(item) {
    try {
      this.current = item.type === 'night' ? this._showNight(item.data) : this._showSeason(item);
    } catch (e) {
      console.error('[report]', e);
      this.current = null;
      this._next();
    }
  }

  _startNextDay() {
    const g = this.game;
    if (g.net?.isGuest) return; // the host continues for everybody (meanwhile: "Waiting for the host" under the clock, hud.js)
    if (g.state.time.phase === 'night') g.simulation?.startNextDay?.();
  }

  // ------------------------------------------------------------------ night report
  _showNight(r) {
    const g = this.game;
    const m = openModal(this.parent, { game: g, closable: false, className: 'modal-report', title: '' });
    const done = r.missionsDone || [];
    if (done.length) this._later(() => g.events.emit('sfx', { name: 'mission' }), 450);

    let detailsOpen = false;
    const render = () => {
      m.body.replaceChildren();
      const dates = fmtWeekDates(r.day);
      m.setTitle(t('panel.report.title'));
      const net = Math.round(r.net || 0);
      const hero = el('div', { class: `hero ${net >= 0 ? 'good' : 'bad'}` }, [
        el('div', { class: 'hero-sub', text: t('panel.report.sub', { season: r.season, week: r.day, day: r.day, dates }) }),
        el('div', { class: 'hero-num', text: fmtMoney(net, { sign: true }) }),
        el('div', { class: 'hero-lab', text: net >= 0 ? t('panel.report.profit') : t('panel.report.loss') }),
        el('div', { class: 'hero-cash', text: t('panel.report.cash', { money: fmtMoney(r.money ?? g.state.money) }) }),
      ]);
      // ---- glanceable top: headline numbers
      const mood = r.mood || 0;
      const stats = el('div', { class: 'rp-stats' }, [
        el('div', { class: 'rp-stat' }, [el('span', { class: 'rp-ico', html: icon('users', 26) }), el('b', { text: fmtNumber(r.visitors || 0) }), el('small', { text: t('panel.report.visitors') })]),
        el('div', { class: 'rp-stat' }, [el('span', { class: 'rp-ico', style: { color: moodCol(mood) }, html: faceSvg(mood, 30) }), el('b', { text: mood ? `${Math.round(mood)}%` : '\u2014', style: { color: moodCol(mood) } }), el('small', { text: t('panel.report.mood') })]),
      ]);
      // ---- lift waits: average wait (vs yesterday) and missed returns; the data comes from the day-history entry
      // (optional `wait` in s-sim, `queueShare` 0..1) or the report itself; nothing is shown when it is missing
      const hist = g.state.stats?.history || [];
      const hi = hist.findIndex((h) => h.season === r.season && h.day === r.day);
      const hToday = hi >= 0 ? hist[hi] : null;
      const hPrev = hi > 0 ? hist[hi - 1] : null;
      const waitS = r.wait ?? r.lift?.wait ?? hToday?.wait;
      const missedN = r.missedReturns ?? r.lift?.missedReturns ?? hToday?.missedReturns ?? 0;
      const qShare = r.queueShare ?? r.lift?.queueShare ?? hToday?.queueShare;
      const waitLines = [];
      if (typeof waitS === 'number') {
        const prevS = hPrev?.wait;
        waitLines.push(typeof prevS === 'number'
          ? t('panel.report.avgWait', { n: waitMinutes(waitS), prev: waitMinutes(prevS) })
          : t('panel.report.avgWaitFirst', { n: waitMinutes(waitS) }));
        if (typeof qShare === 'number') waitLines.push(t('panel.report.queueShare', { pct: Math.round(qShare * 100) }));
      }
      if (missedN > 0) waitLines.push(t('panel.report.missedReturns', { n: missedN }));
      const pr = r.patrol;
      if (pr && pr.injuries > 0) {
        waitLines.push(t('patrol.report.line', { n: pr.injuries, rescued: pr.rescued, wait: waitMinutes(pr.resp) }));
        if (pr.limped > 0) waitLines.push(t('patrol.report.limped', { n: pr.limped }));
        if (pr.heli > 0) waitLines.push(t('patrol.report.heli', { n: pr.heli }));
      }
      const waitBox = waitLines.length ? el('div', { class: 'rp-wait' }, waitLines.map((x) => el('div', { text: x }))) : null;

      // ---- one or two things to fix (advice first, else top complaint), one positive line
      const tips = (g.simulation && g.simulation.nightAdvice) || [];
      const fixes = [];
      for (const x of tips) if (x.kind !== 'good' && fixes.length < 2) fixes.push({ kind: x.kind, text: adviceText(x), place: feedbackPlace(g, { name: x.params?.name }) });
      if (!fixes.length) {
        for (const e of (r.complaintsTop3 || []).filter((c) => c && c.count > 0).slice(0, 2)) fixes.push({ kind: 'warn', text: e.text && e.text !== e.key ? e.text : feedbackText(g, 'complaint', e.key), place: feedbackPlace(g, { key: e.key }) });
      }
      const goodTip = tips.find((x) => x.kind === 'good');
      const topComp = (r.complimentsTop3 || []).find((c) => c && c.count > 0);
      const positive = goodTip ? adviceText(goodTip) : topComp ? (topComp.text && topComp.text !== topComp.key ? topComp.text : feedbackText(g, 'compliment', topComp.key)) : '';
      const fixBox = el('div', { class: 'sec rp-fix' }, [
        el('div', { class: 'sec-title', text: t('ui.report.fix') }),
        fixes.length
          ? el('ul', { class: 'advice-list' }, fixes.map((x) => el('li', { class: `advice-item ${x.kind}` }, [el('span', { class: 'ad-ico', text: '!' }), el('span', { text: x.text }),
            x.place ? el('button', { class: 'btn ad-show', type: 'button', text: t('tutorial.showMe'), onclick: () => this._showFrom(m, r, x.place) }) : null])))
          : el('div', { class: 'advice-item good' }, [el('span', { class: 'ad-ico', text: '\u2713' }), el('span', { text: t((r.visitors || 0) <= 0 ? 'ui.report.fixNoVisitors' : net < 0 ? 'ui.report.fixLoss' : 'ui.report.fixNone') })]),
      ]);
      const nodes = [hero, stats];
      if (waitBox) nodes.push(waitBox);
      // marketing: visitors the campaigns brought this week, campaigns that ended (src/sim/marketing.js)
      const mkLines = marketingLines(r);
      if (mkLines.length) nodes.push(el('div', { class: 'rp-wait rp-mkt' }, mkLines.map((x) => el('div', { text: x }))));
      nodes.push(fixBox);
      if (positive && fixes.length) nodes.push(el('div', { class: 'advice-item good rp-pos' }, [el('span', { class: 'ad-ico', text: '\u2713' }), el('span', { text: positive })]));
      if (done.length) {
        const reward = done.reduce((a, d) => a + (d.reward || 0), 0);
        nodes.push(el('div', { class: 'advice-item good rp-pos' }, [el('span', { class: 'ad-ico', html: icon('check', 14) }), el('span', { text: `${t('ui.report.missionsDone', { n: done.length })}${reward > 0 ? ` (+${fmtMoney(reward)})` : ''}` })]));
      }

      // ---- everything else, collapsed by default
      const stars = g.state.stars | 0;
      const det = [];
      det.push(el('div', { class: 'chips' }, [
        chip(icon('station', 20), `${Math.round(r.reputation ?? g.state.reputation)}%`, t('panel.report.reputation')),
        chip(Array.from({ length: 5 }, (_, i) => starIcon(i < (r.stars ?? stars), 14)).join(''), '', t('panel.report.stars'), '#f2b84b'),
      ]));
      det.push(...operatingLedgers(r.revenue || {}, r.expenses || {}));
      det.push(el('div', { class: 'cols' }, [
        feedback(g, t('panel.report.compliments'), 'compliment', r.complimentsTop3, 'good'),
        feedback(g, t('panel.report.complaints'), 'complaint', r.complaintsTop3, 'bad'),
      ]));
      if (done.length) {
        det.push(el('div', { class: 'sec' }, [
          el('div', { class: 'sec-title', text: t('panel.report.missions') }),
          el('ul', { class: 'missions-done' }, done.map((d) => el('li', {}, [
            el('span', { class: 'ck', html: icon('check', 16) }),
            el('span', { class: 'mname', text: t(d.labelKey || `mission.${d.id}`, d.labelParams) }),
            d.reward > 0 ? el('span', { class: 'mreward', text: `+${fmtMoney(d.reward)}` }) : null,
          ]))),
        ]));
      }
      if (tips.length) {
        det.push(el('div', { class: 'sec' }, [
          el('div', { class: 'sec-title', text: t('panel.report.advice') }),
          el('ul', { class: 'advice-list' }, tips.map((x) => el('li', { class: `advice-item ${x.kind}` }, [el('span', { class: 'ad-ico', text: x.kind === 'good' ? '\u2713' : '!' }), el('span', { text: adviceText(x) })]))),
        ]));
      }
      const invs = r.investments || [];
      if (invs.length) {
        det.push(el('div', { class: 'sec' }, [
          el('div', { class: 'sec-title', text: t('panel.report.investments') }),
          el('ul', { class: 'missions-done' }, invs.map((d) => el('li', {}, [
            el('span', { class: 'ck', html: icon('lodging', 16) }),
            el('span', { class: 'mname', text: d.offer ? t('panel.report.offerLine', { type: t(`building.name.${d.type}`).toLowerCase(), guests: d.guests })
              : t('panel.report.investorLine', { name: d.name || t(`building.name.${d.type}`), beds: d.beds, guests: d.guests }) }),
          ]))),
        ]));
      }
      const fc = (r.forecast || g.state.weather.forecast || []).slice(0, 3);
      if (fc.length) {
        det.push(el('div', { class: 'sec' }, [
          el('div', { class: 'sec-title', text: t('panel.report.forecast') }),
          el('div', { class: 'forecast' }, fc.map((w, i) => el('div', { class: 'fc' }, [
            el('span', { class: 'fc-day', text: i === 0 ? t('weather.tomorrow') : t('panel.report.inDays', { n: i + 1 }) }),
            el('span', { class: 'fc-ico', html: icon(WEATHER_ICON[w] || 'sunny', 26) }),
            el('span', { class: 'fc-lab', text: t(`weather.${w}`) }),
          ]))),
        ]));
      }
      const detBox = el('div', { class: 'rp-details' }, det);
      detBox.hidden = !detailsOpen;
      const detBtn = el('button', { class: 'btn rp-toggle', type: 'button', 'aria-expanded': String(detailsOpen), text: `${detailsOpen ? t('ui.report.hideDetails') : t('ui.report.details')} ${detailsOpen ? '\u25B4' : '\u25BE'}`, onclick: () => { detailsOpen = !detailsOpen; render(); } });
      nodes.push(detBtn, detBox);
      const seasonEndPending = this.queue.some((q) => q.type === 'season');
      const btn = el('button', {
        class: 'btn btn-primary btn-big', text: seasonEndPending ? t('panel.report.seasonReport') : t(g.state.time.phase === 'night' ? 'panel.report.next' : 'panel.close'),
        onclick: () => {
          btn.disabled = true;
          g.events.emit('sfx', { name: 'click' });
          if (!seasonEndPending) this._startNextDay();
          m.close();
        },
      });
      nodes.push(el('div', { class: 'row-end' }, btn));
      m.body.append(...nodes);
      setTimeout(() => btn.focus?.(), 50);
    };
    render();
    const offLang = onLangChange(render);
    const origClose = m.close;
    m.close = () => { offLang(); origClose(); this.current = null; this._next(); };
    return m;
  }

  // ------------------------------------------------------------------ season report
  _showSeason(item) {
    const g = this.game, s = g.state;
    const season = item.season;
    const hist = s.stats.history.filter((h) => h.season === season);
    const sum = (key) => { const o = {}; for (const h of hist) for (const k in h[key] || {}) o[k] = (o[k] || 0) + h[key][k]; return o; };
    const rev = sum('revenue'), exp = sum('expenses');
    const net = item.data?.net ?? item.data?.seasonNet ?? hist.reduce((a, h) => a + (h.net || 0), 0);
    const visitors = hist.reduce((a, h) => a + (h.visitors || 0), 0);
    let best = null;
    for (const h of hist) if (!best || h.visitors > best.visitors) best = h;
    const moods = hist.filter((h) => h.mood > 0);
    const mood = moods.length ? moods.reduce((a, h) => a + h.mood, 0) / moods.length : 0;
    const stars = item.data?.stars ?? s.stars;

    const m = openModal(this.parent, { game: g, closable: false, className: 'modal-report modal-season', title: '' });
    let chart = null;
    const render = () => {
      chart?.destroy();
      m.body.replaceChildren();
      m.setTitle(t('panel.season.title', { season }));
      const hero = el('div', { class: `hero ${net >= 0 ? 'good' : 'bad'}` }, [
        el('div', { class: 'hero-sub', text: t('panel.season.sub', { days: hist.length }) }),
        el('div', { class: 'hero-num', text: fmtMoney(net, { sign: true }) }),
        el('div', { class: 'hero-lab', text: net >= 0 ? t('panel.season.profit') : t('panel.season.loss') }),
        el('div', { class: 'stars-row', html: Array.from({ length: 5 }, (_, i) => starIcon(i < stars, 22)).join('') }),
      ]);
      const chips = el('div', { class: 'chips' }, [
        chip(icon('users', 20), fmtNumber(visitors), t('panel.season.visitors')),
        chip(icon('station', 20), best ? `${fmtNumber(best.visitors)}` : '—', best ? t('panel.season.bestDay', { day: best.day }) : t('panel.season.bestDay', { day: '-' })),
        chip(faceSvg(mood, 22), mood ? `${Math.round(mood)}%` : '—', t('panel.report.mood'), moodCol(mood)),
        chip(icon('money', 20), fmtMoney(s.money), t('panel.season.cash')),
      ]);
      const chartBox = el('div', { class: 'sec' }, [el('div', { class: 'sec-title', text: t('panel.season.chart') })]);
      const cols = el('div', {}, operatingLedgers(rev, exp));
      const btn = el('button', {
        class: 'btn btn-primary btn-big', text: t('panel.season.next'),
        onclick: () => {
          btn.disabled = true;
          g.events.emit('sfx', { name: 'click' });
          m.close();
          if (!g.net?.isGuest) g.simulation?.startNextSeason?.(); // guest: "Waiting for the host" under the clock
        },
      });
      const mapBtn = pisteMapButton(g, { className: 'btn' }); // the season's piste map, to keep or share
      m.body.append(hero, chips, chartBox, cols, el('div', { class: 'row-end' }, [mapBtn, btn]));
      chart = createChart(chartBox, { height: 150 });
      chart.setData({
        labels: hist.map((h) => `${t('panel.day')} ${h.day}`),
        series: [{ name: t('econ.net'), data: hist.map((h) => Math.round(h.net || 0)), color: '#7fa3ff', type: 'bar', signed: true }],
        format: (v) => shortMoney(v),
      });
    };
    render();
    const offLang = onLangChange(render);
    const origClose = m.close;
    m.close = () => { offLang(); chart?.destroy(); origClose(); this.current = null; this._next(); };
    return m;
  }

  /** multiplayer guest: the host moved on to the next day / season — close what is open here (src/net/sync.js) */
  netClose() {
    for (const id of this._timers) clearTimeout(id);
    this._timers.length = 0;
    if (this.card?.mode !== 'auto') this._dismissCard();
    this.queue.length = 0;
    if (this.current) { const c = this.current; this.current = null; c.close(); }
  }

  dispose() {
    for (const off of this._offs) off();
    for (const id of this._timers) clearTimeout(id);
    if (this.card) { clearInterval(this.card.timer); this.card.root.remove(); this.card = null; }
    this.queue.length = 0;
    if (this.current) { const c = this.current; this.current = null; c.close(); }
  }
}

// ------------------------------------------------------------------ small builders
function chip(iconHtml, value, label, color) {
  const c = el('div', { class: 'rchip' }, [
    el('span', { class: 'rchip-ico', html: iconHtml, style: color ? { color } : undefined }),
    el('span', { class: 'rchip-txt' }, [el('b', { text: value }), el('small', { text: label })]),
  ]);
  return c;
}

function shortMoney(v) {
  const a = Math.abs(v);
  const s = v < 0 ? '−' : '';
  if (a >= 1e6) return `${s}${localDec((a / 1e6).toFixed(1))}M`;
  if (a >= 1e3) return `${s}${Math.round(a / 1e3)}k`;
  return `${s}${Math.round(a)}`;
}

/**
 * Splits a day's (or season's) money into the operating account (what the resort earns and costs to run) and the
 * capital lines (construction, loan principal repaid, mission / star bonuses): those are one-offs that would dwarf
 * the daily figures, so they get their own small block instead of sharing the bars.
 */
const CAPITAL_EXP = ['build', 'loan'], CAPITAL_REV = ['grant'];
function splitMoney(rev, exp) {
  const opRev = {}, opExp = {}, cap = [];
  for (const k in rev || {}) { if (CAPITAL_REV.includes(k)) { if (Math.abs(rev[k]) >= 1) cap.push({ key: `econ.rev.${k}`, v: rev[k] }); } else opRev[k] = rev[k]; }
  for (const k in exp || {}) { if (CAPITAL_EXP.includes(k)) { if (Math.abs(exp[k]) >= 1) cap.push({ key: `econ.exp.${k}`, v: -exp[k] }); } else opExp[k] = exp[k]; }
  return { opRev, opExp, cap };
}
/** night report lines of the marketing campaigns: this week's extra visitors, then each campaign that ended */
function marketingLines(r) {
  const m = r && r.marketing;
  if (!m) return [];
  const out = [];
  if (m.extra > 0) out.push(t('mkt.report.week', { n: fmtNumber(Math.round(m.extra)), base: fmtNumber(Math.round(m.baseline)) }));
  for (const d of m.done || []) out.push(t('mkt.report.done', { name: t(`mkt.kind.${d.kind}`), n: fmtNumber(d.extra), rev: fmtMoney(d.revenue), cost: fmtMoney(d.cost) }));
  return out;
}

function operatingLedgers(rev, exp) {
  const { opRev, opExp, cap } = splitMoney(rev, exp);
  const maxV = Math.max(1, ...Object.values(opRev), ...Object.values(opExp).map(Math.abs));
  const out = [el('div', { class: 'cols' }, [
    ledger(t('panel.report.revenue'), opRev, 'econ.rev.', REV_COLORS, maxV, 'good'),
    ledger(t('panel.report.expenses'), opExp, 'econ.exp.', EXP_COLORS, maxV, 'bad'),
  ])];
  if (cap.length) {
    out.push(el('div', { class: 'ledger capital' }, [
      el('div', { class: 'sec-title', text: t('panel.report.capital') }),
      ...cap.map((c) => el('div', { class: 'lrow-top' }, [el('span', { text: t(c.key) }), el('b', { class: c.v >= 0 ? 'pos' : 'neg', text: fmtMoney(c.v, { sign: true }) })])),
      el('div', { class: 'hint', text: t('panel.report.capitalHint') }),
    ]));
  }
  return out;
}

function ledger(title, obj, prefix, colors, maxV, tone) {
  const rows = Object.entries(obj).filter(([, v]) => Math.abs(v) >= 1).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  const total = Object.values(obj).reduce((a, b) => a + b, 0);
  const box = el('div', { class: `ledger ${tone}` }, [el('div', { class: 'sec-title', text: title })]);
  if (!rows.length) box.append(el('div', { class: 'dim', text: t('panel.report.none') }));
  for (const [k, v] of rows) {
    const b = bar({ className: 'thin', color: colors[k] || '#a9b3d3' });
    b.set(Math.abs(v) / maxV);
    box.append(el('div', { class: 'lrow' }, [
      el('div', { class: 'lrow-top' }, [el('span', { text: t(`${prefix}${k}`) }), el('b', { text: fmtMoney(v) })]),
      b.root,
    ]));
  }
  box.append(el('div', { class: 'ltotal' }, [el('span', { text: t('panel.report.total') }), el('b', { text: fmtMoney(total) })]));
  return box;
}

function feedback(game, title, kind, list, tone) {
  const box = el('div', { class: `fbox ${tone}` }, [el('div', { class: 'sec-title', text: title })]);
  const items = (list || []).filter((e) => e && e.count > 0);
  if (!items.length) box.append(el('div', { class: 'dim', text: t(kind === 'complaint' ? 'panel.report.noComplaints' : 'panel.report.noCompliments') }));
  for (const e of items) {
    const txt = e.text && e.text !== e.key ? e.text : feedbackText(game, kind, e.key);
    box.append(el('div', { class: 'frow' }, [el('span', { text: txt }), el('b', { class: 'count', text: t(e.count > 1 ? 'panel.fb.skiers' : 'panel.fb.skier', { n: fmtNumber(e.count) }) })]));
  }
  return box;
}

