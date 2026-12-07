// Station dock panel: stars & next-star requirements, missions, key stats, top complaints/compliments.
import { el, clear, fmtMoney, fmtNumber } from './dom.js';
import { icon, starIcon } from './icons.js';
import { kv, section, progressRow, bar, fmtKm, fmtPct, fmtWait, topFeedback, seg, PISTE_COLORS, DIFF_IDS } from './kit.js';
import { DomainView } from './domainStats.js';
import { t } from '../core/i18n.js';
import { LIFTS, BUILDINGS } from '../config/balance.js';
import { computeAdvice, adviceText } from '../sim/advice.js';
import { dispLen } from '../world/altitude.js';

const REFRESH = 1;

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
    // tabs: overview (stars, stats, advice, missions) | ski area statistics (OpenSkiMap-like)
    const outer = this.body;
    this._tab = 'overview';
    this.domain = new DomainView(this.game);
    this.body = el('div', { class: 'station-overview' });
    const tabs = seg([{ id: 'overview', label: t('dom.tab.overview') }, { id: 'domain', label: t('dom.tab.domain') }], this._tab, (id) => {
      this._tab = id;
      this.body.hidden = id !== 'overview';
      this.domain.root.hidden = id !== 'domain';
      if (id === 'domain') this.domain.refresh();
    });
    this.domain.root.hidden = true;
    outer.append(el('div', { class: 'station-tabs' }, [tabs]), this.body, this.domain.root);

    // --- stars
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
    this.body.append(el('div', { class: 'stars-card' }, [this.starsRow, this.repLine]), this.starTarget);

    // --- key stats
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
    this.kVis = kv(t('panel.station.visitorsToday'));
    this.kBest = kv(t('panel.station.bestDay'));
    this.moodWrap = el('span', { class: 'mood-inline' });
    this.kMood = kv(t('panel.station.mood'));
    this.kSnow = kv(t('panel.station.snow')); // snow by altitude: village (band 0) and summit
    this.body.append(section(t('panel.station.stats'), [
      el('div', { class: 'km-chips' }, this.kmChips.map((c) => c.root)),
      this.investNote,
      el('div', { class: 'kvs' }, [this.kKm.root, this.kPistes.root, this.kLifts.root, this.kThr.root, this.kBld.root, this.kBeds.root, this.kVis.root, this.kBest.root, this.kMood.root, this.kSnow.root]),
    ]));

    // --- queues (lift model KPIs: today's waits, turned away, missed returns, comfortable capacity)
    this.kAvgWait = kv(t('panel.station.avgWait'));
    this.kQShare = kv(t('panel.station.queueShare'));
    this.kBalks = kv(t('panel.station.balks'));
    this.kMissed = kv(t('panel.station.missed'));
    this.kCap = kv(t('panel.station.capacity'));
    this.body.append(section(t('panel.station.queues'), el('div', { class: 'kvs' }, [this.kAvgWait.root, this.kQShare.root, this.kBalks.root, this.kMissed.root, this.kCap.root])));

    // --- ski patrol (src/sim/patrol.js): patrollers on duty, today's injuries, response time, limped down, healed
    this.kPatrol = kv(t('patrol.station.patrollers'));
    this.kInj = kv(t('patrol.station.injuries'));
    this.kResp = kv(t('patrol.station.response'));
    this.kLimped = kv(t('patrol.station.limped'));
    this.kHealed = kv(t('patrol.station.healed'));
    this.kLost = kv(t('patrol.station.lost'));
    this.kHeli = kv(t('patrol.station.heli'));
    // live casualties (click -> camera + skier panel)
    this.casList = el('ul', { class: 'cas-list' });
    this._casSig = '';
    this.patrolSec = section(t('patrol.station.title'), [
      el('div', { class: 'kvs' }, [this.kPatrol.root, this.kInj.root, this.kResp.root, this.kLimped.root, this.kHealed.root, this.kLost.root, this.kHeli.root]),
      el('div', { class: 'sec-title', text: t('patrol.station.casualties') }),
      this.casList,
    ]);
    this.body.append(this.patrolSec);

    // --- advice
    this.adviceBox = el('ul', { class: 'advice-list' });
    this.body.append(section(t('panel.station.advice'), this.adviceBox));

    // --- missions
    this.missionsBox = el('div', { class: 'missions' });
    this.missionTitle = el('div', { class: 'sec-title' });
    this.body.append(el('div', { class: 'sec' }, [this.missionTitle, this.missionsBox]));

    // --- feedback
    this.fbBox = el('div', { class: 'fb-cols' });
    this.body.append(section(t('panel.station.feedback'), this.fbBox));
  }

  _kmArr() {
    const c = this.game.graph?.connectedPisteLength?.();
    return c && c.length >= 4 ? c : [0, 0, 0, 0];
  }

  _renderMissions(list) {
    clear(this.missionsBox);
    const pending = list.filter((m) => !m.done).sort((a, b) => b.progress - a.progress);
    const done = list.filter((m) => m.done);
    for (const m of pending) {
      const b = bar({ className: 'thin', color: '#7fa3ff' });
      b.set(m.progress);
      this.missionsBox.append(el('div', { class: 'mission' }, [
        el('div', { class: 'mission-top' }, [
          el('span', { class: 'mission-name', text: t(m.labelKey, m.labelParams) }),
          m.reward > 0 ? el('span', { class: 'mission-reward', text: `+${fmtMoney(m.reward)}` }) : null,
        ]),
        el('div', { class: 'mission-hint', text: t(m.hintKey, m.labelParams) }),
        b.root,
      ]));
    }
    if (done.length) {
      const d = el('details', { class: 'missions-done-box' }, [
        el('summary', { text: t('panel.station.doneMissions', { n: done.length }) }),
        ...done.map((m) => el('div', { class: 'mission done' }, [el('span', { class: 'ck', html: icon('check', 15) }), el('span', { class: 'mission-name', text: t(m.labelKey, m.labelParams) })])),
      ]);
      if (this._doneOpen) d.open = true;
      d.addEventListener('toggle', () => { this._doneOpen = d.open; });
      this.missionsBox.append(d);
    }
    if (!list.length) this.missionsBox.append(el('div', { class: 'dim', text: t('panel.station.noMissions') }));
  }

  _renderFeedback(bad, good) {
    clear(this.fbBox);
    const col = (title, list, tone, empty) => el('div', { class: `fbox ${tone}` }, [
      el('div', { class: 'sec-title', text: title }),
      ...(list.length ? list.map((e) => el('div', { class: 'frow' }, [el('span', { text: e.text }), el('b', { class: 'count', text: `\u00d7${e.count}` })])) : [el('div', { class: 'dim', text: empty })]),
    ]);
    this.fbBox.append(col(t('panel.report.complaints'), bad, 'bad', t('panel.report.noComplaints')), col(t('panel.report.compliments'), good, 'good', t('panel.report.noCompliments')));
  }

  update(dt) {
    this._acc += dt;
    if (this._acc < REFRESH) return;
    this._acc = 0;
    if (this._tab === 'domain') { this.domain.refresh(); return; }
    const g = this.game, s = g.state;

    // stars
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
      const ok = '#7cc9a0', todo = '#7fa3ff';
      const [gRep, gKm, gVis] = sg.gauges;
      this.pRep.lab.textContent = t('panel.station.req.rep');
      this.pRep.set(t('mission.stars.reputation', { value: Math.round(gRep.value), target: gRep.target }), gRep.ratio, gRep.ok ? ok : todo);
      this.pKm.lab.textContent = t('panel.station.req.km');
      this.pKm.set(t('mission.stars.km', { value: dispLen(gKm.value).toFixed(1).replace('.', ','), target: String(Math.round(dispLen(gKm.target) * 10) / 10).replace('.', ',') }), gKm.ratio, gKm.ok ? ok : todo);
      this.pVis.lab.textContent = t('panel.station.req.visitors');
      this.pVis.set(t('mission.stars.visitors', { value: fmtNumber(gVis.value), target: fmtNumber(gVis.target) }), gVis.ratio, gVis.ok ? ok : todo);
    }
    const gPat = next && sg.gauges.find((x) => x.id === 'patrol');
    this.pPatrol.root.hidden = !gPat;
    if (gPat) {
      this.pPatrol.lab.textContent = t('patrol.star.req');
      this.pPatrol.set(t(gPat.ok ? 'patrol.star.ok' : 'patrol.star.todo'), gPat.ratio, gPat.ok ? '#7cc9a0' : '#7fa3ff');
    }

    // stats
    const km = this._kmArr();
    let total = 0;
    km.forEach((m, i) => { total += m; this.kmChips[i].val.textContent = fmtKm(m / 1000); });
    this.kKm.set(fmtKm(total / 1000));
    const wx = g.weather;
    const village = Math.round(s.weather.villageDepthCm ?? 0);
    const summit = Math.round(wx && wx.summitDepth ? wx.summitDepth() : village);
    this.kSnow.set(t('panel.station.snowVal', { village, summit }));
    this.kPistes.set(String(s.pistes.length));
    let thr = 0;
    for (const l of s.lifts) { const d = LIFTS[l.type]; if (d && l.open !== false) thr += (d.seats / d.interval) * 3600; }
    this.kLifts.set(String(s.lifts.length));
    this.kThr.set(t('panel.station.perHour', { n: fmtNumber(Math.round(thr)) }));
    this.kBld.set(String(s.buildings.filter((b) => b.type !== 'home' && BUILDINGS[b.type]).length));
    const inv = g.economy?.investors?.status?.();
    this.kBeds.set(inv ? t('panel.station.lodgingVal', { n: fmtNumber(inv.beds) }) : '—');
    if (inv) {
      const nx = inv.next;
      const txt = nx.kind === 'req' ? t('panel.station.nextInvest', { type: t(`building.name.${nx.type}`).toLowerCase(), stars: nx.stars, rep: nx.rep })
        : nx.kind === 'cap' ? t('panel.station.investCap') : t('panel.station.investWatching');
      if (this.investNote.textContent !== txt) this.investNote.textContent = txt;
    }
    this.kVis.set(fmtNumber(s.stats.today.visitors));
    this.kBest.set(fmtNumber(Math.max(s.stats.bestDayVisitors || 0, s.stats.today.visitors)));
    const td = s.stats.today;
    this.kMood.set(td.moodCount > 0 ? fmtPct(td.moodSum / td.moodCount / 100) : '\u2014');

    // queues (stats.today.lift may be missing -> 0)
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

    // ski patrol (hidden until it is unlocked)
    this.patrolSec.hidden = g.skiers?.patrolUnlocked?.() === false;
    const ps = td.patrol || {}, sum = g.patrol?.summary?.();
    this.kPatrol.set(sum ? t('patrol.station.patrollersVal', { n: sum.patrollers, busy: sum.busy, posts: sum.posts }) : '—');
    this.kInj.set(t('patrol.station.injuriesVal', { n: fmtNumber(ps.injuries || 0), now: sum ? sum.injured : 0 }));
    this.kResp.set(ps.rescued > 0 ? fmtWait(ps.respSum / ps.rescued) : '—');
    this.kLimped.set(fmtNumber(ps.limped || 0));
    this.kLimped.val.style.color = ps.limped > 0 ? 'var(--bad)' : '';
    this.kHealed.set(fmtNumber(ps.healed || 0));
    this.kLost.root.hidden = !(ps.lost > 0);
    if (ps.lost > 0) this.kLost.set(t('patrol.station.lostVal', { found: ps.found || 0, n: ps.lost }));
    this.kHeli.root.hidden = !(ps.heli > 0);
    if (ps.heli > 0) { this.kHeli.set(t('patrol.station.heliVal', { n: ps.heli, cost: fmtMoney(ps.heliCost || 0) })); this.kHeli.val.style.color = 'var(--bad)'; }
    if (!this.patrolSec.hidden) this._casualties(g);

    // advice (from today's complaints + network state)
    const adv = computeAdvice(g, { limit: 4 });
    const asig = adv.map((x) => x.id + JSON.stringify(x.params)).join('|') + t('panel.station.advice');
    if (asig !== this._advSig) {
      this._advSig = asig;
      clear(this.adviceBox);
      for (const x of adv) this.adviceBox.append(el('li', { class: `advice-item ${x.kind}` }, [el('span', { class: 'ad-ico', text: x.kind === 'good' ? '✓' : '!' }), el('span', { text: adviceText(x) })]));
    }

    // missions (rebuilt only when something changed)
    const list = g.objectives?.missions?.() || [];
    const sig = list.map((m) => `${m.done ? 1 : 0}${Math.round(m.progress * 20)}`).join('');
    if (sig !== this._missionSig) {
      this._missionSig = sig;
      this._renderMissions(list);
    }
    const doneN = list.filter((m) => m.done).length;
    const mt = `${t('mission.title')} \u00b7 ${doneN}/${list.length}`;
    if (this.missionTitle.textContent !== mt) this.missionTitle.textContent = mt;

    // feedback
    const bad = topFeedback(g, 'complaint', td.complaints, 4);
    const good = topFeedback(g, 'compliment', td.compliments, 3);
    const fsig = bad.map((e) => e.key + e.count).join() + '|' + good.map((e) => e.key + e.count).join();
    if (fsig !== this._fbSig) { this._fbSig = fsig; this._renderFeedback(bad, good); }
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

  dispose() {}
}
