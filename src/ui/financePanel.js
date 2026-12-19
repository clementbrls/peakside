// Finances dock panel, two tabs:
// - Budget: prices (ticket with "fair price" hint, food, lodging), today's running figures, 30-day charts and the
//   nightly upkeep summary;
// - Bank: loans, debt and the savings goal (src/ui/bankPanel.js, mounted while its tab is shown).
// Other sections can be appended to `this.budget` (the Budget tab's container).
import { localDec } from '../core/numfmt.js';
import { el, fmtMoney, fmtNumber } from './dom.js';
import { kv, seg, slider, toggle, section, fmtSigned, progressRow } from './kit.js';
import { fleetState } from './demandView.js';
import { createChart } from './chart.js';
import { t } from '../core/i18n.js';
import { BankPanel } from './bankPanel.js';
import * as balance from '../config/balance.js';
import { priceFactor } from '../sim/demand.js';

const { PRICES } = balance;
const REV_KEYS = ['ticket', 'food', 'rental', 'school', 'lodging'];
const CAP_KEYS = [['exp', 'build'], ['exp', 'loan'], ['rev', 'grant']]; // capital lines, kept apart from the running account
const EXP_KEYS = ['liftUpkeep', 'buildingUpkeep', 'grooming', 'snowmaking', 'marketing', 'heli', 'interest'];
const REFRESH = 0.5;
const TABS = ['budget', 'bank'];

const sum = (o) => { let s = 0; for (const k in o) s += o[k]; return s; };

export class FinancePanel {
  /** @param {object} game @param {HTMLElement} body */
  constructor(game, body) {
    this.game = game;
    this.body = body;
    this._acc = REFRESH;
    this._histLen = -1;
    this._chartTab = 'net';
    this._tab = 'budget';
    this.bank = null;
    this.budget = el('div', { class: 'fin-budget' });
    this.bankBox = el('div', { class: 'fin-bank', hidden: true });
    this.tabs = seg(TABS.map((id) => ({ id, label: t(`fin.tab.${id}`) })), this._tab, (id) => this._show(id));
    body.append(el('div', { class: 'station-tabs fin-tabs' }, [this.tabs]), this.budget, this.bankBox);
    this._build();
  }

  static titleKey() { return 'ui.panel.finances'; }

  /** the visible tab id */
  get tab() { return this._tab; }

  /** shows a tab from outside (HUD cash chip, loan buttons: 'bank'): 'budget' | 'bank' */
  setTab(id) {
    if (!TABS.includes(id)) return;
    this.tabs.setValue(id);
    this._show(id);
  }

  _show(id) {
    if (id === this._tab && (id !== 'bank' || this.bank)) return;
    this._tab = id;
    this.budget.hidden = id !== 'budget';
    this.bankBox.hidden = id !== 'bank';
    // the bank view lives only while its tab is shown
    if (id === 'bank' && !this.bank) this.bank = new BankPanel(this.game, this.bankBox);
    else if (id !== 'bank' && this.bank) { this.bank.dispose?.(); this.bank = null; this.bankBox.replaceChildren(); }
    const sc = this.body.closest('.dock');
    if (sc) sc.scrollTop = 0;
    this._acc = REFRESH;
    this.update(0);
  }

  _build() {
    const g = this.game, s = g.state;
    const body = this.budget;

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
      const setV = () => { val.textContent = `×${localDec(s.prices[key].toFixed(2))} (${fmtSigned((s.prices[key] - 1) * 100, ' %')})`; };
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
    this.kPending = kv(t('panel.fin.pending'), { className: 'sub' });   // the week's running costs the night will charge
    this.kPendingRev = kv(t('panel.fin.pendingRev'), { className: 'sub' });   // and the lodging income it will book
    this.capRows = CAP_KEYS.map(([side, k]) => ({ side, k, row: kv(t(`econ.${side}.${k}`), { className: 'sub' }) }));
    this.capTitle = el('div', { class: 'kv-group', text: t('panel.report.capital') });
    this.kBorrowed = kv(t('panel.fin.borrowed'), { className: 'sub' });
    this.kCash = kv(t('panel.fin.cashChange'), { className: 'sub' });   // operating result + capital lines
    body.append(section(t('panel.fin.today'), [
      el('div', { class: 'kvs' }, [this.kRev.root, ...this.revRows.map((r) => r.row.root), this.kPendingRev.root, this.kExp.root, ...this.expRows.map((r) => r.row.root), this.kPending.root, this.kNet.root,
        this.capTitle, ...this.capRows.map((r) => r.row.root), this.kBorrowed.root, this.kCash.root]),
      el('div', { class: 'hint', text: t('panel.fin.netHint') }),
    ]));

    // ---- chart
    const tabs = seg([{ id: 'net', label: t('econ.net') }, { id: 'rev', label: `${t('econ.revenue')} / ${t('econ.expenses')}` }, { id: 'vis', label: t('econ.visitors') }], this._chartTab, (id) => { this._chartTab = id; this._chart(true); });
    const chartBox = el('div', { class: 'chart-box' });
    body.append(section(t('panel.fin.history'), [el('div', { class: 'row-between' }, tabs), chartBox]));
    this.chart = createChart(chartBox, { height: 160 });

    // ---- upkeep
    // running costs only (what the operating result pays); the loan principal is financing, listed under the total
    this.upRows = ['lifts', 'buildings', 'grooming', 'snowmaking', 'interest'].map((k) => ({ k, row: kv(t(`panel.fin.up.${k}`)) }));
    this.kUpTotal = kv(t('panel.fin.up.total'), { className: 'strong' });
    this.kUpPrincipal = kv(t('panel.fin.up.principal'), { className: 'sub' });
    // lift fleet economies of scale (LIFT_FLEET.FREE_UPTO): progress towards the threshold, then the saving per lift
    this.pFleet = progressRow(t('insight.fleet.title'));
    this.fleetHint = el('div', { class: 'hint' });
    this.fleetBox = el('div', { class: 'th-row' }, [this.pFleet.root, this.fleetHint]);
    body.append(section(t('panel.fin.upkeep'), [el('div', { class: 'kvs' }, [...this.upRows.map((r) => r.row.root), this.kUpTotal.root, this.kUpPrincipal.root]), el('div', { class: 'hint', text: t('panel.fin.upkeepHint') }), this.fleetBox]));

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
    const borrowed = st.borrowed || 0;
    this.kBorrowed.root.hidden = borrowed < 1; if (borrowed >= 1) anyCap = true;
    this.kBorrowed.set(fmtMoney(borrowed, { sign: true }));
    this.capTitle.hidden = !anyCap;
    const cash = (rev - exp) + (st.revenue.grant || 0) - (st.expenses.build || 0) - (st.expenses.loan || 0) + borrowed;
    this.kCash.root.hidden = !anyCap;
    this.kCash.set(fmtMoney(cash, { sign: true }));
    for (const { k, row } of this.revRows) { const v = st.revenue[k] || 0; row.root.hidden = Math.abs(v) < 1; row.set(fmtMoney(v)); }
    for (const { k, row } of this.expRows) { const v = st.expenses[k] || 0; row.root.hidden = Math.abs(v) < 1; row.set(fmtMoney(v)); }
    // operating result of the week, tonight's running costs included (economy.todayFlows: same figure as the HUD)
    const fl = this.game.economy?.todayFlows ? this.game.economy.todayFlows() : { pending: 0, pendingRev: 0 };
    const pending = fl.pending || 0, pendingRev = fl.pendingRev || 0;
    this.kPending.root.hidden = pending < 1;
    this.kPending.set(fmtMoney(pending));
    this.kPendingRev.root.hidden = pendingRev < 1;
    this.kPendingRev.set(fmtMoney(pendingRev));
    const net = rev + pendingRev - exp - pending; // construction, loans and bonuses listed apart
    this.kNet.set(fmtMoney(net, { sign: true }));
    this.kNet.val.className = `kv-val ${net >= 0 ? 'pos' : 'neg'}`;
  }

  _refreshUpkeep() {
    const g = this.game, s = g.state;
    // what the night charges each week (economy.weekCharges: lifts by length, closed shares, economies of scale,
    // grooming + nets, snowmaking at most, interest); the loan principal is financing, shown under the total
    const c = g.economy.weekCharges(true);
    const principal = c.principal;
    const vals = { lifts: c.lifts, buildings: c.buildings, grooming: c.grooming, snowmaking: c.snowmaking, interest: c.interest };
    let total = 0;
    for (const { k, row } of this.upRows) {
      total += vals[k];
      row.set(fmtMoney(vals[k]));
    }
    this.kUpTotal.set(fmtMoney(total));
    this.kUpPrincipal.root.hidden = principal < 1;
    this.kUpPrincipal.set(fmtMoney(principal));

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
    // operating account only (= the `net` bars): bonuses, construction and loan principal are not revenue / costs
    const R = (h) => Math.round(sum(h.revenue || {}) - ((h.revenue && h.revenue.grant) || 0));
    const E = (h) => Math.round(sum(h.expenses || {}) - ((h.expenses && h.expenses.build) || 0) - ((h.expenses && h.expenses.loan) || 0));
    const money = (v) => { const a = Math.abs(v); const sg = v < 0 ? '−' : ''; return a >= 1e6 ? `${sg}${localDec((a / 1e6).toFixed(1))}M` : a >= 1000 ? `${sg}${Math.round(a / 1000)}k` : `${sg}${Math.round(a)}`; };
    if (this._chartTab === 'net') {
      this.chart.setData({ labels, series: [{ name: t('econ.net'), data: hist.map((h) => Math.round(h.net || 0)), color: '#7fa3ff', type: 'bar', signed: true }], format: money });
    } else if (this._chartTab === 'rev') {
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
    if (this.bank) { this.bank.update(dt); return; }
    this._acc += dt;
    if (this._acc < REFRESH) return;
    this._acc = 0;
    this._refreshPrices();
    this._refreshToday();
    this._refreshUpkeep();
    this._chart(false);
  }

  dispose() { this.chart?.destroy(); this.bank?.dispose?.(); this.bank = null; }
}

