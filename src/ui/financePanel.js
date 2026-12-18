// Finances dock panel: prices (ticket with "fair price" hint, food, lodging), today's running
// figures, 30-day charts and the nightly upkeep summary.
import { el, fmtMoney, fmtNumber } from './dom.js';
import { kv, seg, slider, toggle, section, fmtSigned, progressRow } from './kit.js';
import { fleetState } from './demandView.js';
import { createChart } from './chart.js';
import { t } from '../core/i18n.js';
import * as balance from '../config/balance.js';
import { priceFactor } from '../sim/demand.js';

const { PRICES, LIFTS, BUILDINGS, PISTE, PATROL, buildingUpkeep } = balance;
const REV_KEYS = ['ticket', 'food', 'rental', 'school', 'lodging'];
const CAP_KEYS = [['exp', 'build'], ['exp', 'loan'], ['rev', 'grant']]; // capital lines, kept apart from the running account
const EXP_KEYS = ['liftUpkeep', 'buildingUpkeep', 'grooming', 'snowmaking', 'heli', 'interest'];
const REFRESH = 0.5;

const sum = (o) => { let s = 0; for (const k in o) s += o[k]; return s; };

export class FinancePanel {
  /** @param {object} game @param {HTMLElement} body */
  constructor(game, body) {
    this.game = game;
    this.body = body;
    this._acc = REFRESH;
    this._histLen = -1;
    this._tab = 'net';
    this._build();
  }

  static titleKey() { return 'ui.panel.finances'; }

  _build() {
    const g = this.game, s = g.state;
    const body = this.body;

    // ---- ticket
    this.ticketVal = el('span', { class: 'big-val' });
    this.ticketSlider = slider({
      min: PRICES.TICKET_MIN, max: PRICES.TICKET_MAX, step: 1, value: s.prices.ticket,
      onInput: (v) => { if (s.prices.followAdvised) g.economy.setFollowAdvised(false); s.prices.ticket = v; this._refreshPrices(); },
    });
    // "follow the advised price": the ticket price tracks the advised one by itself (touching the price switches it off)
    this.followSw = toggle(!!s.prices.followAdvised, (on) => { g.economy.setFollowAdvised(on); g.events.emit('sfx', { name: 'click' }); this._refreshPrices(); }, t('panel.fin.follow'));
    this.fairMark = el('i', { class: 'fair-mark' });
    this.fairBtn = el('button', { class: 'btn btn-small', onclick: () => this._setTicket(this._advised()) });
    this.fairText = el('span', { class: 'fair-text' });
    this.impact = el('div', { class: 'impact' });
    this.revImpact = el('div', { class: 'hint' });
    body.append(section(t('panel.fin.ticket'), [
      el('div', { class: 'price-head' }, [this.ticketVal, el('div', { class: 'fair' }, [this.fairText, this.fairBtn])]),
      el('div', { class: 'slider-wrap' }, [this.ticketSlider, this.fairMark]),
      this.followSw,
      this.impact, this.revImpact,
      el('div', { class: 'hint', text: t('econ.fairPrice.hint') }),
    ]));

    // ---- food / lodging
    const mult = (key, labelKey, hintKey, min, max) => {
      const val = el('span', { class: 'mult-val' });
      const sl = slider({
        min, max, step: 0.05, value: s.prices[key],
        onInput: (v) => { s.prices[key] = Math.round(v * 100) / 100; setV(); },
      });
      const setV = () => { val.textContent = `×${s.prices[key].toFixed(2).replace('.', ',')} (${fmtSigned((s.prices[key] - 1) * 100, ' %')})`; };
      setV();
      return el('div', { class: 'mult' }, [el('div', { class: 'mult-top' }, [el('span', { class: 'kv-lab', text: t(labelKey) }), val]), sl, el('div', { class: 'hint', text: t(hintKey) })]);
    };
    body.append(section(t('panel.fin.services'), [
      mult('foodMult', 'panel.fin.food', 'panel.fin.foodHint', PRICES.FOOD_MULT_MIN, PRICES.FOOD_MULT_MAX),
    ]));

    // ---- today
    this.kRev = kv(t('econ.revenue')); this.kExp = kv(t('econ.expenses')); this.kNet = kv(t('econ.todayNet'), { className: 'strong' });
    this.revRows = REV_KEYS.map((k) => ({ k, row: kv(t(`econ.rev.${k}`), { className: 'sub' }) }));
    this.expRows = EXP_KEYS.map((k) => ({ k, row: kv(t(`econ.exp.${k}`), { className: 'sub' }) }));
    this.capRows = CAP_KEYS.map(([side, k]) => ({ side, k, row: kv(t(`econ.${side}.${k}`), { className: 'sub' }) }));
    this.capTitle = el('div', { class: 'kv-group', text: t('panel.report.capital') });
    body.append(section(t('panel.fin.today'), [
      el('div', { class: 'kvs' }, [this.kRev.root, ...this.revRows.map((r) => r.row.root), this.kExp.root, ...this.expRows.map((r) => r.row.root), this.kNet.root,
        this.capTitle, ...this.capRows.map((r) => r.row.root)]),
    ]));

    // ---- chart
    const tabs = seg([{ id: 'net', label: t('econ.net') }, { id: 'rev', label: `${t('econ.revenue')} / ${t('econ.expenses')}` }, { id: 'vis', label: t('econ.visitors') }], this._tab, (id) => { this._tab = id; this._chart(true); });
    const chartBox = el('div', { class: 'chart-box' });
    body.append(section(t('panel.fin.history'), [el('div', { class: 'row-between' }, tabs), chartBox]));
    this.chart = createChart(chartBox, { height: 160 });

    // ---- upkeep
    this.upRows = ['lifts', 'buildings', 'grooming', 'snowmaking', 'loans'].map((k) => ({ k, row: kv(t(`panel.fin.up.${k}`)) }));
    this.kUpTotal = kv(t('panel.fin.up.total'), { className: 'strong' });
    // lift fleet economies of scale (LIFT_FLEET.FREE_UPTO): progress towards the threshold, then the saving per lift
    this.pFleet = progressRow(t('insight.fleet.title'));
    this.fleetHint = el('div', { class: 'hint' });
    this.fleetBox = el('div', { class: 'th-row' }, [this.pFleet.root, this.fleetHint]);
    body.append(section(t('panel.fin.upkeep'), [el('div', { class: 'kvs' }, [...this.upRows.map((r) => r.row.root), this.kUpTotal.root]), el('div', { class: 'hint', text: t('panel.fin.upkeepHint') }), this.fleetBox]));

    this._refreshPrices();
    this._chart(true);
  }

  _fair() { return this.game.economy?.fairTicketPrice?.() ?? this.game.state.prices.ticket; }
  _advised() { return this.game.economy?.advisedTicketPrice?.() ?? this._fair(); }

  _setTicket(v) {
    const p = Math.max(PRICES.TICKET_MIN, Math.min(PRICES.TICKET_MAX, Math.round(v)));
    this.game.economy.setTicketPrice(p);
    this.ticketSlider.value = p;
    this.ticketSlider.paint();
    this.game.events.emit('sfx', { name: 'click' });
    this._refreshPrices();
  }

  _refreshPrices() {
    const price = this.game.state.prices.ticket;
    const fair = this._fair();
    this._cache = this._cache || {};
    const set = (k, node, v) => { if (this._cache[k] !== v) { this._cache[k] = v; node.textContent = v; } };
    set('ticket', this.ticketVal, fmtMoney(price));
    const advised = this._advised();
    set('fair', this.fairText, t('econ.fairPrice', { price: fmtMoney(advised), fair: fmtMoney(fair) }));
    set('fairBtn', this.fairBtn, t('panel.fin.apply'));
    this.fairBtn.hidden = price === advised;
    const follow = !!this.game.state.prices.followAdvised;
    if (this.followSw.input.checked !== follow) this.followSw.input.checked = follow;
    const pos = (advised - PRICES.TICKET_MIN) / (PRICES.TICKET_MAX - PRICES.TICKET_MIN);
    this.fairMark.style.left = `calc(${(Math.max(0, Math.min(1, pos)) * 100).toFixed(1)}% + ${(8 - pos * 16).toFixed(1)}px)`;
    if (this.ticketSlider.valueAsNumber !== price && document.activeElement !== this.ticketSlider) { this.ticketSlider.value = price; this.ticketSlider.paint(); }

    // visitors impact relative to the fair price
    const pf = fair > 0 ? priceFactor(fair, price, balance) : 1;
    const pct = (pf - 1) * 100;
    let key, tone;
    if (Math.abs(pct) < 3) { key = 'panel.fin.impact.even'; tone = 'even'; }
    else if (pct > 0) { key = 'panel.fin.impact.cheap'; tone = 'good'; }
    else { key = 'panel.fin.impact.dear'; tone = 'bad'; }
    set('impact', this.impact, t(key, { pct: Math.abs(Math.round(pct)) }));
    this.impact.className = `impact ${tone}`;
    if (fair > 0 && price > 0) {
      const rel = ((price * pf) / fair - 1) * 100;
      set('revImpact', this.revImpact, t('panel.fin.revImpact', { pct: fmtSigned(rel, ' %') }));
    } else set('revImpact', this.revImpact, price <= 0 ? t('panel.fin.free') : '');
  }

  _refreshToday() {
    const st = this.game.state.stats.today;
    const rev = sum(st.revenue) - (st.revenue.grant || 0), exp = sum(st.expenses) - (st.expenses.build || 0) - (st.expenses.loan || 0);
    this.kRev.set(fmtMoney(rev));
    this.kExp.set(fmtMoney(exp));
    let anyCap = false;
    for (const { side, k, row } of this.capRows) {
      const v = side === 'rev' ? (st.revenue[k] || 0) : -(st.expenses[k] || 0);
      row.root.hidden = Math.abs(v) < 1; if (!row.root.hidden) anyCap = true;
      row.set(fmtMoney(v, { sign: true }));
    }
    this.capTitle.hidden = !anyCap;
    for (const { k, row } of this.revRows) { const v = st.revenue[k] || 0; row.root.hidden = Math.abs(v) < 1; row.set(fmtMoney(v)); }
    for (const { k, row } of this.expRows) { const v = st.expenses[k] || 0; row.root.hidden = Math.abs(v) < 1; row.set(fmtMoney(v)); }
    const net = rev - exp; // operating result (construction, loans and bonuses listed apart)
    this.kNet.set(fmtMoney(net, { sign: true }));
    this.kNet.val.className = `kv-val ${net >= 0 ? 'pos' : 'neg'}`;
  }

  _refreshUpkeep() {
    const g = this.game, s = g.state;
    let lifts = 0, blds = 0, groom = 0, snow = 0, loans = 0;
    for (const l of s.lifts) { const d = LIFTS[l.type]; if (d) lifts += d.upkeep * (l.open === false ? 0.4 : 1); }
    lifts *= balance.liftFleetFactor(s.lifts.length);   // economies of scale (as economy.js charges it)
    for (const b of s.buildings) { const d = BUILDINGS[b.type]; if (d && b.owner !== 'investor') blds += buildingUpkeep(b) * (b.open === false ? 0.5 : 1); }
    for (const p of s.pistes) {
      const rt = g.pistes?.getRuntime?.(p.id);
      if (p.safetyNets) groom += (rt?.length || 0) * PATROL.NETS_UPKEEP_PER_M; // safety nets: charged even when closed (economy.js)
      if (p.open === false) continue;
      const area = rt?.area > 0 ? rt.area : (rt?.length || 0) * (p.width || PISTE.WIDTH_DEFAULT);
      if (p.groom !== false) groom += area * PISTE.GROOM_COST_PER_M2;
      if (p.snowmaking) snow += area * PISTE.SNOWMAKING_RUN_COST_PER_M2;
    }
    for (const ln of s.loans) loans += Math.min(ln.dailyPayment, ln.remaining);
    const vals = { lifts, buildings: blds, grooming: groom, snowmaking: snow, loans };
    let total = 0;
    for (const { k, row } of this.upRows) {
      total += vals[k];
      row.set(fmtMoney(vals[k]));
    }
    this.kUpTotal.set(fmtMoney(total));

    // economies of scale: shown from half the threshold on (a handful of lifts does not need it)
    const fl = fleetState(g);
    this.fleetBox.hidden = fl.n < Math.ceil(fl.from / 2);
    if (!this.fleetBox.hidden) {
      this.pFleet.set(fl.on ? t('insight.fleet.on', { n: fl.n, pct: Math.round((1 - fl.factor) * 100) }) : t('insight.fleet.todo', { n: fl.n, from: fl.from }),
        fl.on ? 1 : fl.n / fl.from, fl.on ? '#7cc9a0' : '#7fa3ff');
      const h = t('insight.fleet.hint', { from: fl.from });
      if (this.fleetHint.textContent !== h) this.fleetHint.textContent = h;
    }
  }

  _chart(force) {
    const hist = this.game.state.stats.history.slice(-balance.TIME.SEASON_WEEKS);
    if (!force && hist.length === this._histLen) return;
    this._histLen = hist.length;
    const labels = hist.map((h) => t('panel.dayShort', { day: h.day }));
    const R = (h) => Math.round(sum(h.revenue || {}));
    const E = (h) => Math.round(sum(h.expenses || {}) - ((h.expenses && h.expenses.build) || 0));
    const money = (v) => { const a = Math.abs(v); const sg = v < 0 ? '−' : ''; return a >= 1e6 ? `${sg}${(a / 1e6).toFixed(1).replace('.', ',')}M` : a >= 1000 ? `${sg}${Math.round(a / 1000)}k` : `${sg}${Math.round(a)}`; };
    if (this._tab === 'net') {
      this.chart.setData({ labels, series: [{ name: t('econ.net'), data: hist.map((h) => Math.round(h.net || 0)), color: '#7fa3ff', type: 'bar', signed: true }], format: money });
    } else if (this._tab === 'rev') {
      this.chart.setData({
        labels,
        series: [
          { name: t('econ.revenue'), data: hist.map(R), color: '#4fae7b', type: 'area' },
          { name: t('econ.expenses'), data: hist.map(E), color: '#e0605e', type: 'line' },
        ],
        format: money,
      });
    } else {
      this.chart.setData({ labels, series: [{ name: t('econ.visitors'), data: hist.map((h) => h.visitors || 0), color: '#f0a63a', type: 'area' }], format: (v) => fmtNumber(Math.round(v)) });
    }
  }

  update(dt) {
    this._acc += dt;
    if (this._acc < REFRESH) return;
    this._acc = 0;
    this._refreshPrices();
    this._refreshToday();
    this._refreshUpkeep();
    this._chart(false);
  }

  dispose() { this.chart?.destroy(); }
}

