// Station dock panel, four tabs:
// - Resort: key numbers of the resort (km, lifts, buildings, lodging, snow), ski patrol, advice;
// - Objectives: stars, what the next star needs, the current mission, the other missions;
// - Visitors: attendance (expected this week and why), marketing campaigns, reputation (and where it is heading), mood by cause,
//   satisfaction, queues, what skiers say (complaints / compliments);
// - Ski area: OpenSkiMap-like statistics (domainStats.js).
// Only the visible tab is refreshed (once a second).
import { localDec } from '../core/numfmt.js';
import { el, clear, fmtMoney, fmtNumber } from './dom.js';
import { icon, starIcon } from './icons.js';
import { kv, section, progressRow, bar, fmtKm, fmtPct, fmtWait, topFeedback, feedbackPlace, showPlace, seg, PISTE_COLORS, DIFF_IDS } from './kit.js';
import { DomainView } from './domainStats.js';
import { levelGauge, demandBreakdown, fmtMult, renownState } from './demandView.js';
import { t } from '../core/i18n.js';
import { LIFTS, BUILDINGS, DEMAND, REPUTATION, liftFlow } from '../config/balance.js';
import { computeAdvice, adviceText } from '../sim/advice.js';
import { dispLen } from '../world/altitude.js';
import { pisteMapButton } from './pisteMapModal.js';
import { marketingView } from './marketingView.js';
import { moodView } from './moodView.js';

const REFRESH = 1;
const TABS = ['overview', 'objectives', 'visitors', 'domain'];
const OK_COL = '#7cc9a0', TODO_COL = '#7fa3ff', EXT_COL = '#a9b6d8';

export class StationPanel {
  /** @param {object} game @param {HTMLElement} body */
  constructor(game, body) {
    this.game = game;
    this.body = body;
    this._acc = REFRESH;
    this._missionSig = '';
    this._fbSig = '';
    this._build();
  }

  static titleKey() { return 'ui.panel.station'; }

  _build() {
    const outer = this.body;
    this._tab = 'overview';
    this.domain = new DomainView(this.game);
    this.views = {
      overview: el('div', { class: 'station-overview' }),
      objectives: el('div', { class: 'station-objectives' }),
      visitors: el('div', { class: 'station-visitors' }),
      domain: this.domain.root,
    };
    this.tabs = seg(TABS.map((id) => ({ id, label: t(`dom.tab.${id}`) })), this._tab, (id) => this._show(id));
    for (const k of TABS) this.views[k].hidden = k !== this._tab;
    outer.append(el('div', { class: 'station-tabs' }, [this.tabs]), ...TABS.map((k) => this.views[k]));
    this._buildOverview(this.views.overview);
    this.views.overview.prepend(pisteMapButton(this.game)); // shareable piste map (src/ui/pisteMapModal.js)
    this._buildObjectives(this.views.objectives);
    this._buildVisitors(this.views.visitors);
  }

  /** the visible tab id */
  get tab() { return this._tab; }

  /** shows a tab from outside (HUD chips, objective card): 'overview' | 'objectives' | 'visitors' | 'domain' */
  setTab(id) {
    if (!TABS.includes(id)) return;
    this.tabs.setValue(id);
    this._show(id);
  }

  _show(id) {
    this._tab = id;
    for (const k of TABS) this.views[k].hidden = k !== id;
    const sc = this.body.closest('.dock');
    if (sc) sc.scrollTop = 0;
    this._acc = REFRESH;
    this.update(0);
  }

  // ------------------------------------------------------------------ Resort
  _buildOverview(root) {
    this.kmChips = DIFF_IDS.map((id, i) => {
      const val = el('b', { text: '0' });
      return { root: el('div', { class: 'km-chip', style: { '--c': PISTE_COLORS[i] } }, [el('i'), el('span', { text: t(`panel.diff.${id}`) }), val]), val };
    });
    this.kKm = kv(t('panel.station.kmTotal'), { className: 'strong' });
    this.kPistes = kv(t('panel.station.pistes'));
    this.kLifts = kv(t('panel.station.lifts'));
    this.kThr = kv(t('panel.station.throughput'));
    this.kBld = kv(t('panel.station.buildings'));
    this.kBeds = kv(t('panel.station.lodging'));
    this.investNote = el('div', { class: 'hint' });
    this.kSnow = kv(t('panel.station.snow')); // snow by altitude: village (band 0) and summit
    // renown threshold (DEMAND.SIZE_REF_M): progress towards a "big ski area", then its bonus (src/ui/demandView.js)
    this.pRenown = progressRow(t('insight.renown.title'));
    this.renownHint = el('div', { class: 'hint' });
    this.renownBox = el('div', { class: 'th-row' }, [this.pRenown.root, this.renownHint]);
    root.append(section(t('panel.station.stats'), [
      el('div', { class: 'km-chips' }, this.kmChips.map((c) => c.root)),
      this.investNote,
      el('div', { class: 'kvs' }, [this.kKm.root, this.kPistes.root, this.kLifts.root, this.kThr.root, this.kBld.root, this.kBeds.root, this.kSnow.root]),
      this.renownBox,
    ]));

    // ski patrol (src/sim/patrol.js): patrollers on duty, this week's injuries, response time, limped down, healed
    this.kPatrol = kv(t('patrol.station.patrollers'));
    this.kInj = kv(t('patrol.station.injuries'));
    this.kResp = kv(t('patrol.station.response'));
    this.kLimped = kv(t('patrol.station.limped'));
    this.kHealed = kv(t('patrol.station.healed'));
    this.kLost = kv(t('patrol.station.lost'));
    // live casualties (click -> camera + skier panel)
    this.casList = el('ul', { class: 'cas-list' });
    this._casSig = '';
    this.patrolSec = section(t('patrol.station.title'), [
      el('div', { class: 'kvs' }, [this.kPatrol.root, this.kInj.root, this.kResp.root, this.kLimped.root, this.kHealed.root, this.kLost.root]),
      el('div', { class: 'sec-title', text: t('patrol.station.casualties') }),
      this.casList,
    ]);
    root.append(this.patrolSec);

    this.adviceBox = el('ul', { class: 'advice-list' });
    root.append(section(t('panel.station.advice'), this.adviceBox));
  }

  _kmArr() {
    const c = this.game.graph?.connectedPisteLength?.();
    return c && c.length >= 4 ? c : [0, 0, 0, 0];
  }

  _upOverview() {
    const g = this.game, s = g.state, td = s.stats.today;
    const km = this._kmArr();
    let total = 0;
    km.forEach((m, i) => { total += m; this.kmChips[i].val.textContent = fmtKm(m / 1000); });
    this.kKm.set(fmtKm(total / 1000));
    const wx = g.weather;
    const village = Math.round(s.weather.villageDepthCm ?? 0);
    const summit = Math.round(wx && wx.summitDepth ? wx.summitDepth() : village);
    this.kSnow.set(t('panel.station.snowVal', { village, summit }));
    // renown: shown once a third of the way there (the small maps never get close: no unreachable goal)
    const rn = renownState(g);
    this.renownBox.hidden = !(rn.ref > 0) || (!rn.on && rn.ratio < 0.3);
    if (!this.renownBox.hidden) {
      const ref = fmtKm(rn.ref / 1000);
      this.pRenown.set(rn.on ? t('insight.renown.on', { price: fmtMult(rn.priceK), market: fmtMult(rn.marketK) })
        : t('insight.renown.todo', { km: fmtKm(total / 1000), ref }), rn.on ? 1 : rn.ratio, rn.on ? OK_COL : TODO_COL);
      const h = t('insight.renown.hint', { ref });
      if (this.renownHint.textContent !== h) this.renownHint.textContent = h;
    }
    this.kPistes.set(String(s.pistes.length));
    let thr = 0;
    for (const l of s.lifts) { const d = LIFTS[l.type]; if (d && l.open !== false) thr += liftFlow(l.type) * 3600; }
    this.kLifts.set(String(s.lifts.length));
    this.kThr.set(t('panel.station.perHour', { n: fmtNumber(Math.round(thr)) }));
    this.kBld.set(String(s.buildings.filter((b) => b.type !== 'home' && BUILDINGS[b.type]).length));
    const inv = g.economy?.investors?.status?.();
    this.kBeds.set(inv ? t('panel.station.lodgingVal', { n: fmtNumber(inv.beds) }) : '—');
    if (inv) {
      const nx = inv.next;
      const txt = nx.kind === 'req' ? t('panel.station.nextInvest', { type: t(`building.name.${nx.type}`).toLowerCase(), stars: nx.stars, rep: nx.rep })
        : nx.kind === 'cap' ? t('panel.station.investCap') : nx.kind === 'offer' ? t('panel.station.investOffer', { type: t(`building.name.${nx.type}`).toLowerCase() })
          : nx.kind === 'full' ? t('panel.station.investFull') : t('panel.station.investWatching');
      if (this.investNote.textContent !== txt) this.investNote.textContent = txt;
    }

    // ski patrol (hidden until it is unlocked); the helicopter is in Finances (weekly costs)
    this.patrolSec.hidden = g.skiers?.patrolUnlocked?.() === false;
    const ps = td.patrol || {}, sum = g.patrol?.summary?.();
    this.kPatrol.set(sum ? t(sum.posts === 1 ? 'patrol.station.patrollersVal1' : 'patrol.station.patrollersVal', { n: sum.patrollers, busy: sum.busy, posts: sum.posts }) : '—');
    this.kInj.set(t('patrol.station.injuriesVal', { n: fmtNumber(ps.injuries || 0), now: sum ? sum.injured : 0 }));
    this.kResp.set(ps.rescued > 0 ? fmtWait(ps.respSum / ps.rescued) : '—');
    this.kLimped.set(fmtNumber(ps.limped || 0));
    this.kLimped.val.style.color = ps.limped > 0 ? 'var(--bad)' : '';
    this.kHealed.set(fmtNumber(ps.healed || 0));
    this.kLost.root.hidden = !(ps.lost > 0);
    if (ps.lost > 0) this.kLost.set(t('patrol.station.lostVal', { found: ps.found || 0, n: ps.lost }));
    if (!this.patrolSec.hidden) this._casualties(g);

    // advice (from this week's complaints + network state)
    const adv = computeAdvice(g, { limit: 4 });
    const asig = adv.map((x) => x.id + JSON.stringify(x.params)).join('|') + t('panel.station.advice');
    if (asig !== this._advSig) {
      this._advSig = asig;
      clear(this.adviceBox);
      for (const x of adv) this.adviceBox.append(el('li', { class: `advice-item ${x.kind}` }, [el('span', { class: 'ad-ico', text: x.kind === 'good' ? '✓' : '!' }), el('span', { text: adviceText(x) })]));
    }
  }

  /** live list of injured skiers (sim/skiers.js casualties), rebuilt only when it changes */
  _casualties(g) {
    const MAX = 6;
    const list = g.skiers?.casualties?.() || [];
    const shown = list.slice(0, MAX);
    const sig = shown.map((c) => `${c.id}:${c.status}:${c.min}`).join('|') + `#${list.length}`;
    if (sig === this._casSig) return;
    this._casSig = sig;
    this.casList.replaceChildren();
    if (!list.length) { this.casList.append(el('li', { class: 'cas-empty', text: t('patrol.station.noCasualty') })); return; }
    for (const c of shown) {
      const go = () => {
        const a = g.skiers?.byId?.get(c.id);
        const x = a ? a.x : c.x, z = a ? a.z : c.z;
        g.cameraCtl?.focus?.(x, z, Math.min(g.cameraCtl.tDistance || 170, 140));
        g.events.emit('select', { kind: 'skier', id: c.id });
        g.events.emit('sfx', { name: 'click' });
      };
      this.casList.append(el('li', null, el('button', { class: `cas-item cas-${c.status}`, type: 'button', onclick: go }, [
        el('span', { class: 'cas-dot' }),
        el('span', { class: 'cas-who', text: c.piste ? `${c.name} · ${c.piste}` : c.name }),
        el('span', { class: 'cas-st', text: t(`patrol.cas.${c.status}`, { min: c.min }) }),
      ])));
    }
    if (list.length > MAX) this.casList.append(el('li', { class: 'cas-empty', text: t('patrol.station.moreCasualties', { n: list.length - MAX }) }));
  }

  // ------------------------------------------------------------------ Objectives
  _buildObjectives(root) {
    this.starsRow = el('div', { class: 'stars-big' });
    this.repLine = el('div', { class: 'rep-line' });
    this.starTarget = el('div', { class: 'star-target' });
    this.pRep = progressRow('');
    this.pKm = progressRow('');
    this.pVis = progressRow('');
    this.pPatrol = progressRow(''); // ski patrol: main patrol station required from PATROL.CENTER_FROM_STARS
    this.maxNote = el('div', { class: 'hint', text: t('panel.station.maxStars') });
    this.maxNote.hidden = true;
    this.starTarget.append(el('div', { class: 'sec-title', text: t('panel.station.nextStar') }), this.pRep.root, this.pKm.root, this.pVis.root, this.pPatrol.root, this.maxNote);
    root.append(el('div', { class: 'stars-card' }, [this.starsRow, this.repLine]), this.starTarget);

    this.curBox = el('div', { class: 'missions mission-current-box' });
    this.curTitle = el('div', { class: 'sec-title' });
    // same tip + hint buttons as the objective card (objectiveCard.actionState / act)
    this.curTip = el('div', { class: 'obj-tip' });
    this.curActions = el('div', { class: 'obj-actions' });
    this._actSig = '';
    root.append(el('div', { class: 'sec' }, [this.curTitle, this.curBox, this.curTip, this.curActions]));
    this.missionsBox = el('div', { class: 'missions' });
    this.missionTitle = el('div', { class: 'sec-title', text: t('panel.station.nextMissions') });
    this.missionsSec = el('div', { class: 'sec' }, [this.missionTitle, this.missionsBox]);
    root.append(this.missionsSec);
  }

  _missionCard(m, current) {
    const b = bar({ className: 'thin', color: current ? '#f0a63a' : TODO_COL });
    b.set(m.progress);
    return el('div', { class: `mission${current ? ' current' : ''}` }, [
      el('div', { class: 'mission-top' }, [
        el('span', { class: 'mission-name', text: t(m.labelKey, m.labelParams) }),
        m.reward > 0 ? el('span', { class: 'mission-reward', text: `+${fmtMoney(m.reward)}` }) : null,
      ]),
      el('div', { class: 'mission-hint', text: t(m.hintKey, m.labelParams) }),
      b.root,
    ]);
  }

  _renderMissions(list, cur) {
    clear(this.curBox);
    clear(this.missionsBox);
    if (cur) this.curBox.append(this._missionCard(cur.mission, true));
    else this.curBox.append(el('div', { class: 'dim', text: list.length ? t('panel.station.allMissionsDone') : t('panel.station.noMissions') }));
    const pending = list.filter((m) => !m.done && (!cur || m.id !== cur.mission.id));   // missions() builds new objects each call
    const waiting = pending.filter((m) => m.kind === 'wait');   // they come with time: apart, under their own title
    for (const m of pending) if (m.kind !== 'wait') this.missionsBox.append(this._missionCard(m, false));
    this.missionTitle.hidden = pending.length === waiting.length;
    if (waiting.length) this.missionsBox.append(el('div', { class: 'sec-title', text: t('panel.station.waitMissions') }), ...waiting.map((m) => this._missionCard(m, false)));
    const done = list.filter((m) => m.done);
    if (done.length) {
      const d = el('details', { class: 'missions-done-box' }, [
        el('summary', { text: t('panel.station.doneMissions', { n: done.length }) }),
        ...done.map((m) => el('div', { class: 'mission done' }, [el('span', { class: 'ck', html: icon('check', 15) }), el('span', { class: 'mission-name', text: t(m.labelKey, m.labelParams) })])),
      ]);
      if (this._doneOpen) d.open = true;
      d.addEventListener('toggle', () => { this._doneOpen = d.open; });
      this.missionsBox.append(d);
    }
    this.missionsSec.hidden = !pending.length && !done.length;
  }

  _upObjectives() {
    const g = this.game, s = g.state;
    const stars = s.stars | 0;
    const sh = Array.from({ length: 5 }, (_, i) => starIcon(i < stars, 30)).join('');
    if (this._starsHtml !== sh) { this._starsHtml = sh; this.starsRow.innerHTML = sh; }
    const rep = `${t('panel.station.reputation')} ${Math.round(s.reputation)}%`;
    if (this.repLine.textContent !== rep) this.repLine.textContent = rep;
    // shared with the objective card (objectives.starGauges)
    const sg = g.objectives?.starGauges?.();
    const next = sg?.next;
    this.starTarget.classList.toggle('maxed', !next);
    this.maxNote.hidden = !!next;
    for (const p of [this.pRep, this.pKm, this.pVis]) p.root.hidden = !next;
    if (next) {
      const [gRep, gKm, gVis] = sg.gauges;
      this.pRep.lab.textContent = t('panel.station.req.rep');
      this.pRep.set(t('mission.stars.reputation', { value: Math.round(gRep.value), target: gRep.target }), gRep.ratio, gRep.ok ? OK_COL : TODO_COL);
      this.pKm.lab.textContent = t('panel.station.req.km');
      this.pKm.set(t('mission.stars.km', { value: localDec(dispLen(gKm.value).toFixed(1)), target: localDec(Math.round(dispLen(gKm.target) * 10) / 10) }), gKm.ratio, gKm.ok ? OK_COL : TODO_COL);
      this.pVis.lab.textContent = t('panel.station.req.visitors');
      this.pVis.set(t('mission.stars.visitors', { value: fmtNumber(gVis.value), target: fmtNumber(gVis.target) }), gVis.ratio, gVis.ok ? OK_COL : TODO_COL);
    }
    const gPat = next && sg.gauges.find((x) => x.id === 'patrol');
    this.pPatrol.root.hidden = !gPat;
    if (gPat) {
      this.pPatrol.lab.textContent = t('patrol.star.req');
      this.pPatrol.set(t(gPat.ok ? 'patrol.star.ok' : 'patrol.star.todo'), gPat.ratio, gPat.ok ? OK_COL : TODO_COL);
    }

    // current mission (the one of the objective card) + the others (rebuilt only when something changed)
    const list = g.objectives?.missions?.() || [];
    const cur = g.objectives?.currentMission?.() || null;
    const sig = list.map((m) => `${m.done ? 1 : 0}${Math.round(m.progress * 20)}`).join('') + `#${cur ? cur.mission.id : ''}`;
    if (sig !== this._missionSig) {
      this._missionSig = sig;
      this._renderMissions(list, cur);
    }
    const ct = cur ? `${t('panel.station.currentMission')} · ${cur.step}/${cur.total}` : t('panel.station.currentMission');
    if (this.curTitle.textContent !== ct) this.curTitle.textContent = ct;
    this._renderActions();
  }

  _renderActions() {
    const card = this.game.objectiveCard;
    const st = card?.actionState?.();
    const sig = st ? st.sig + t('tutorial.showMe') : '';
    if (sig === this._actSig) return;
    this._actSig = sig;
    this.curTip.textContent = st?.tip || '';
    this.curTip.hidden = !st?.tip;
    this.curActions.replaceChildren(...(st?.actions || []).map((a) => el('button', {
      class: `btn btn-small${a.primary ? ' btn-primary' : ''}`, type: 'button', text: a.label, disabled: !!a.disabled,
      onclick: () => {
        // world hints are shown on the map: get the panel out of the way (a panel hint opens its own panel)
        if ((a.id === 'show' && !a.panel) || a.id === 'build' || a.id === 'manual') this.game.ui?.closeDock?.();
        card.act(a.id);
        this._actSig = '';
      },
    })));
    this.curActions.hidden = !this.curActions.childElementCount;
  }

  // ------------------------------------------------------------------ Visitors
  _buildVisitors(root) {
    // "why N visitors?" first (the HUD visitors chip opens this tab): weakest lever, demand by level, one bar per
    // factor of the week's attendance (src/ui/demandView.js), then the numbers of the week
    this.whyTitle = el('div', { class: 'sec-title' });
    this.whyWeak = el('div', { class: 'advice-item warn' }, [el('span', { class: 'ad-ico', text: '!' }), el('span')]);
    this.lvlGauge = levelGauge({ big: true });
    this.dmRows = el('div', { class: 'dm-rows' });
    this._dmItems = {};
    this.kVis = kv(t('panel.station.visitorsToday'), { className: 'strong' });
    this.kExpected = kv(t('panel.vis.expected'));
    this.kLive = kv(t('insight.why.live'));
    this.kGuests = kv(t('panel.vis.guests'));
    this.kBest = kv(t('panel.station.bestDay'));
    this.kMarket = kv(t('insight.why.market'));
    root.append(el('div', { class: 'sec dm-why' }, [
      this.whyTitle, this.whyWeak,
      el('div', { class: 'dm-sub', text: t('insight.why.levels') }), this.lvlGauge.root,
      el('div', { class: 'dm-sub', text: t('insight.why.factors') }), this.dmRows,
      el('div', { class: 'hint', text: t('insight.why.hint') }),
      el('div', { class: 'kvs' }, [this.kVis.root, this.kExpected.root, this.kLive.root, this.kGuests.root, this.kBest.root, this.kMarket.root]),
    ]));

    // marketing campaigns: the lever on the attendance of the coming weeks (src/ui/marketingView.js)
    this.mkt = marketingView(this.game);
    root.append(this.mkt.root);

    // reputation: value, and where this week's satisfaction pulls it
    this.repBig = el('div', { class: 'vis-rep-val' });
    this.repBar = bar({ className: 'vis-rep-bar' });
    this.repNote = el('div', { class: 'hint' });
    root.append(section(t('panel.station.reputation'), [this.repBig, this.repBar.root, this.repNote]));

    // why they are happy or not, by cause, with the places to fix (src/ui/moodView.js)
    this.moodCauses = moodView(this.game);
    root.append(this.moodCauses.root);

    // satisfaction + queues (lift model KPIs: waits, turned away, missed returns, comfortable capacity)
    this.kMood = kv(t('panel.station.mood'), { className: 'strong' });
    this.kAvgWait = kv(t('panel.station.avgWait'));
    this.kQShare = kv(t('panel.station.queueShare'));
    this.kBalks = kv(t('panel.station.balks'));
    this.kMissed = kv(t('panel.station.missed'));
    this.kCap = kv(t('panel.station.capacity'));
    root.append(section(t('panel.vis.experience'), el('div', { class: 'kvs' }, [this.kMood.root, this.kAvgWait.root, this.kQShare.root, this.kBalks.root, this.kMissed.root, this.kCap.root])));

    // what skiers say
    this.fbBox = el('div', { class: 'fb-list' });
    root.append(section(t('panel.station.feedback'), this.fbBox));
  }

  _renderFeedback(bad, good) {
    clear(this.fbBox);
    const col = (title, list, tone, empty) => el('div', { class: `fbox ${tone}` }, [
      el('div', { class: 'sec-title', text: title }),
      ...(list.length ? list.map((e) => {
        const place = feedbackPlace(this.game, { key: e.key });
        return el('div', { class: 'frow' }, [
          el('span', { class: 'fb-txt', text: e.text }),
          el('b', { class: 'count', text: t(e.count > 1 ? 'panel.fb.skiers' : 'panel.fb.skier', { n: fmtNumber(e.count) }) }),
          place ? el('button', { class: 'btn', type: 'button', text: t('tutorial.showMe'), onclick: () => showPlace(this.game, place) }) : null,
        ]);
      }) : [el('div', { class: 'dim', text: empty })]),
    ]);
    this.fbBox.append(col(t('panel.report.complaints'), bad, 'bad', t('panel.report.noComplaints')), col(t('panel.report.compliments'), good, 'good', t('panel.report.noCompliments')));
  }

  _upVisitors() {
    const g = this.game, s = g.state, td = s.stats.today;
    // reputation: R moves towards this week's average satisfaction every night (REPUTATION.LERP)
    const R = s.reputation || 0;
    this.repBig.textContent = `${Math.round(R)} %`;
    this.repBar.set(R / 100, R >= 60 ? OK_COL : R >= 35 ? '#f0a63a' : '#e0605e');
    const mood = td.moodCount > 0 ? td.moodSum / td.moodCount : null;
    let note;
    if (mood == null) note = t('panel.vis.repNoData');
    else {
      const next = R + (mood - R) * REPUTATION.LERP;
      note = t(Math.abs(next - R) < 0.5 ? 'panel.vis.repStable' : next > R ? 'panel.vis.repUp' : 'panel.vis.repDown', { mood: Math.round(mood), next: Math.round(next) });
    }
    if (this.repNote.textContent !== note) this.repNote.textContent = note;

    // attendance: why this many visitors (live breakdown; the bars follow the player's changes)
    this.kVis.set(fmtNumber(td.visitors));
    this.kBest.set(fmtNumber(Math.max(s.stats.bestDayVisitors || 0, td.visitors)));
    this._upWhy(g);
    this.mkt.update();

    this.moodCauses.update();

    // satisfaction + queues (stats.today.lift may be missing -> 0)
    this.kMood.set(mood != null ? fmtPct(mood / 100) : '—');
    const tl = td.lift || {};
    this.kAvgWait.set(tl.rides > 0 ? fmtWait(tl.waitSum / tl.rides) : '—');
    this.kQShare.set(tl.presenceSum > 0 ? fmtPct(Math.min(1, (tl.waitSum || 0) / tl.presenceSum)) : '—');
    this.kBalks.set(fmtNumber(tl.balks || 0));
    this.kMissed.set(fmtNumber(tl.missedReturns || 0));
    const cap = typeof g.lifts?.comfortCapacity === 'function' ? Math.round(g.lifts.comfortCapacity() || 0) : 0;
    this.kCap.root.hidden = !(cap > 0);
    if (cap > 0) {
      this.kCap.set(t('panel.station.capacityVal', { visitors: fmtNumber(td.visitors), cap: fmtNumber(cap) }));
      this.kCap.val.style.color = td.visitors > cap ? 'var(--bad)' : '';
    }

    // what skiers say (more lines than the feed)
    const bad = topFeedback(g, 'complaint', td.complaints, 8);
    const good = topFeedback(g, 'compliment', td.compliments, 6);
    const fsig = bad.map((e) => e.key + e.count).join() + '|' + good.map((e) => e.key + e.count).join();
    if (fsig !== this._fbSig) { this._fbSig = fsig; this._renderFeedback(bad, good); }
  }

  /** "why N visitors?" block: weakest lever, demand by level, one bar per demand factor */
  _upWhy(g) {
    const b = demandBreakdown(g);
    if (!b) return;
    const title = t('insight.why.title', { n: fmtNumber(b.visitors) });
    if (this.whyTitle.textContent !== title) this.whyTitle.textContent = title;
    const w = b.weakest;
    const wTxt = !b.total ? t('insight.weak.empty') : w ? w.text : t('insight.weak.none');
    const wTxtEl = this.whyWeak.lastChild;
    if (wTxtEl.textContent !== wTxt) wTxtEl.textContent = wTxt;
    const ok = b.total > 0 && !w;
    this.whyWeak.className = `advice-item ${ok ? 'good' : 'warn'}`;
    this.whyWeak.firstChild.textContent = ok ? '\u2713' : '!';
    this.lvlGauge.set(b.levels.map((o) => 1 - o));

    const seen = new Set();
    for (const f of b.factors) {
      seen.add(f.id);
      let it = this._dmItems[f.id];
      if (!it) {
        const lab = el('span', { class: 'dm-lab', text: t(`insight.f.${f.id}`) });
        const br = bar({ className: 'thin' });
        const val = el('span', { class: 'dm-val' });
        const row = el('div', { class: 'dm-row' }, [lab, br.root, val]);
        it = this._dmItems[f.id] = { row, bar: br, val, lab };
      }
      if (it.row.parentNode !== this.dmRows || it.row !== this.dmRows.children[seen.size - 1]) this.dmRows.append(it.row);
      // weather / time of season / event are out of the player's hands: a neutral colour, no alarm
      const ext = f.id === 'weather' || f.id === 'calendar' || f.id === 'event';
      const col = ext ? EXT_COL : f.bonus ? (f.on === false ? TODO_COL : OK_COL) : f.ratio >= 0.8 ? OK_COL : f.ratio >= 0.55 ? '#f0a63a' : '#e0605e';
      it.bar.set(f.ratio, col);
      const v = f.id === 'renown' && !f.on
        ? t('insight.f.renownTodo', { km: fmtKm(b.total / 1000), ref: fmtKm(DEMAND.SIZE_REF_M / 1000) })
        : f.id === 'sectors' ? (f.n > 1 ? t('insight.f.sectorsVal', { n: f.n, pct: f.pct }) : t('insight.f.sectorsOne'))
        : fmtMult(f.v);
      if (it.val.textContent !== v) it.val.textContent = v;
      it.row.classList.toggle('ext', ext);
      it.row.classList.toggle('weak', !!w && w.id === f.id);
      it.row.title = t(`insight.tip.${f.id}`);
    }
    for (const id in this._dmItems) if (!seen.has(id)) this._dmItems[id].row.remove();

    const d = g.simulation?.demand;
    this.kExpected.root.hidden = !d;
    this.kGuests.root.hidden = !d || !(d.lodgingGuests > 0);
    if (d) {
      this.kExpected.set(fmtNumber(d.visitors || 0));
      this.kGuests.set(fmtNumber(d.lodgingGuests || 0));
    }
    // the player changed something since the morning (pistes, price, services...): what next week would look like
    const diff = b.live - b.visitors;
    this.kLive.root.hidden = !b.hasMorning || Math.abs(diff) < Math.max(3, b.visitors * 0.03);
    if (!this.kLive.root.hidden) {
      this.kLive.set(t('insight.why.liveVal', { n: fmtNumber(b.live) }));
      this.kLive.val.style.color = diff > 0 ? 'var(--good)' : 'var(--bad)';
    }
    this.kMarket.set(fmtNumber(b.market));
  }

  // ------------------------------------------------------------------ refresh
  update(dt) {
    this._acc += dt;
    if (this._acc < REFRESH) return;
    this._acc = 0;
    if (this._tab === 'domain') this.domain.refresh();
    else if (this._tab === 'objectives') this._upObjectives();
    else if (this._tab === 'visitors') this._upVisitors();
    else this._upOverview();
  }

  dispose() {}
}
