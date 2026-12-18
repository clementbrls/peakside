// Bank dock panel: debt vs ceiling, what the repayments take from the weekly result (loan burden), loan presets that
// fit under the ceiling + a free amount (steps of LOANS.STEP), the pinned savings goal (src/ui/goal.js), active loans
// with early repayment, overdraft warning.
import { el, clear, fmtMoney, fmtMoneyShort } from './dom.js';
import { bar, kv, section, slider } from './kit.js';
import { t } from '../core/i18n.js';
import { LOANS } from '../config/balance.js';
import { burdenInfo, goalSection } from './goal.js';

const REFRESH = 0.5;
const STEP = LOANS.STEP;

export class BankPanel {
  /** @param {object} game @param {HTMLElement} body */
  constructor(game, body) {
    this.game = game;
    this.body = body;
    this._acc = REFRESH;
    this._sig = '';
    this._amt = 0;           // free amount of the stepper (0 = not chosen yet)
    this._build();
  }

  static titleKey() { return 'econ.bank.title'; }

  _build() {
    this.kDebt = kv(t('econ.bank.debt'), { className: 'strong' });
    this.kMax = kv(t('econ.bank.max'));
    this.kCash = kv(t('econ.money'));
    this.debtBar = bar({ className: 'debt' });
    this.burdenNow = el('div', { class: 'burden' });
    this.overdraft = el('div', { class: 'notice notice-bad' });
    this.overdraft.hidden = true;
    this.offers = el('div', { class: 'offers' });
    this.loans = el('div', { class: 'loans' });
    this.goal = goalSection(this.game);
    this._buildFree();
    this.body.append(
      el('div', { class: 'kvs' }, [this.kDebt.root, this.debtBar.root, this.kMax.root, this.kCash.root, this.burdenNow]),
      this.overdraft,
      section(t('econ.bank.take'), [this.offers, this.free, el('div', { class: 'hint', text: t('econ.bank.interest', { n: LOANS.DURATION_DAYS }) })]),
      section(t('goal.title'), this.goal.root),
      section(t('panel.bank.active'), this.loans),
    );
  }

  /** free amount: − / slider / + in steps of LOANS.STEP up to the room left under the ceiling, its burden, "Borrow" */
  _buildFree() {
    this.freeAmt = el('b', { class: 'free-amt' });
    this.freeSub = el('div', { class: 'offer-sub' });
    this.freeBurden = el('div', { class: 'burden' });
    this.freeSlider = slider({ min: STEP, max: STEP * 2, step: STEP, value: STEP, onInput: (v) => { this._amt = v; this._syncFree(); } });
    const nudge = (d) => { this._amt = Math.max(STEP, Math.min(this._room(), (this._amt || STEP) + d)); this._syncFree(); };
    this.freeMinus = el('button', { class: 'btn btn-small', text: '\u2212', 'aria-label': `-${fmtMoneyShort(STEP)}`, onclick: () => nudge(-STEP) });
    this.freePlus = el('button', { class: 'btn btn-small', text: '+', 'aria-label': `+${fmtMoneyShort(STEP)}`, onclick: () => nudge(STEP) });
    this.freeBtn = el('button', { class: 'btn btn-primary', onclick: () => this._take(this._amt) });
    this.freeRoom = el('div', { class: 'dim' });
    this.free = el('div', { class: 'offer free-loan' }, [
      el('div', { class: 'free-head' }, [el('span', { class: 'offer-sub', text: t('econ.bank.free') }), this.freeAmt]),
      el('div', { class: 'free-row' }, [this.freeMinus, this.freeSlider, this.freePlus]),
      this.freeSub, this.freeBurden, this.freeBtn, this.freeRoom,
    ]);
  }

  _maxDebt() { const e = this.game.economy; return e?.maxDebt?.() ?? (LOANS.MAX_DEBT_BASE + LOANS.MAX_DEBT_PER_STAR * (this.game.state.stars || 0)); }
  _totalDebt() {
    const e = this.game.economy;
    if (e?.totalDebt) return e.totalDebt();
    let d = 0;
    for (const l of this.game.state.loans) d += l.remaining / (1 + LOANS.FLAT_INTEREST);
    return d;
  }
  _room() { const e = this.game.economy; return e?.loanRoom ? e.loanRoom() : Math.max(0, Math.floor((this._maxDebt() - this._totalDebt()) / STEP) * STEP); }
  _canBorrow(a) { const e = this.game.economy; return e?.canBorrow ? e.canBorrow(a) : this._totalDebt() + a <= this._maxDebt() + 0.5; }
  _repayCost(l) { const e = this.game.economy; return e?.repayCost ? e.repayCost(l.id) : Math.round(l.remaining / (1 + LOANS.FLAT_INTEREST)); }

  _take(a) {
    if (!(a > 0)) return;
    this.game.economy?.takeLoan?.(a);
    this._sig = ''; this._acc = REFRESH;
  }

  /** the free amount's default: what the pinned goal lacks, else the first preset, within the room */
  _defaultAmt(room) {
    const g = this.game, goal = g.state.goal;
    let a = 0;
    if (goal && g.economy?.loanFor) a = Math.ceil(Math.max(0, goal.cost - g.state.money) / STEP) * STEP;
    if (!(a > 0)) a = LOANS.AMOUNTS[0];
    return Math.max(STEP, Math.min(room, a));
  }

  _syncFree() {
    const room = this._room();
    const on = room >= STEP;
    this.free.classList.toggle('off', !on);
    for (const n of [this.freeMinus, this.freePlus, this.freeSlider, this.freeBtn]) n.disabled = !on;
    if (!on) {
      this.freeAmt.textContent = fmtMoney(0);
      this.freeSub.textContent = '';
      this.freeBurden.textContent = '';
      this.freeBtn.textContent = t('econ.bank.take');
      this.freeRoom.textContent = t('econ.bank.full');
      return;
    }
    if (!(this._amt >= STEP)) this._amt = this._defaultAmt(room);
    this._amt = Math.max(STEP, Math.min(room, Math.round(this._amt / STEP) * STEP));
    const a = this._amt, total = Math.round(a * (1 + LOANS.FLAT_INTEREST));
    const hi = Math.max(STEP * 2, room);
    this.freeSlider.max = String(hi);
    this.freeSlider.value = String(a);
    this.freeSlider.style.setProperty('--fill', `${((a - STEP) / (hi - STEP)) * 100}%`);   // kit.slider paints for its first max only
    this.freeSlider.disabled = room <= STEP;
    this.freeAmt.textContent = fmtMoney(a);
    this.freeSub.textContent = t('econ.bank.daily', { amount: fmtMoney(total / LOANS.DURATION_DAYS), days: LOANS.DURATION_DAYS });
    const b = burdenInfo(this.game, a);
    this.freeBurden.className = `burden burden-${b.level || 'none'}`;
    this.freeBurden.textContent = b.text;
    this.freeBtn.textContent = t('econ.borrow.btn', { amount: fmtMoney(a) });
    this.freeRoom.textContent = t('econ.bank.room', { amount: fmtMoney(room) });
  }

  _renderLists() {
    const g = this.game, s = g.state;
    clear(this.offers);
    // quick presets that fit under the ceiling (the free amount below covers any other sum)
    const room = this._room();
    for (const a of LOANS.AMOUNTS) {
      if (a > room) continue;
      const total = Math.round(a * (1 + LOANS.FLAT_INTEREST));
      const b = burdenInfo(g, a);
      this.offers.append(el('div', { class: 'offer' }, [
        el('div', { class: 'offer-amt', text: fmtMoney(a) }),
        el('div', { class: 'offer-sub', text: t('panel.bank.repay', { total: fmtMoney(total) }) }),
        el('div', { class: 'offer-sub', text: t('econ.bank.daily', { amount: fmtMoney(total / LOANS.DURATION_DAYS), days: LOANS.DURATION_DAYS }) }),
        el('div', { class: `burden burden-${b.level || 'none'}`, text: b.text }),
        el('button', { class: 'btn btn-primary', text: t('econ.bank.take'), disabled: !this._canBorrow(a), onclick: () => this._take(a) }),
      ]));
    }
    this.offers.hidden = !this.offers.childElementCount;
    this._syncFree();
    clear(this.loans);
    if (!s.loans.length) this.loans.append(el('div', { class: 'dim', text: t('econ.bank.noLoans') }));
    for (const l of s.loans) {
      const cost = this._repayCost(l);
      const can = s.sandbox || s.money >= cost;
      const total = Math.round(l.principal * (1 + LOANS.FLAT_INTEREST));
      const b = bar({ className: 'thin', color: '#7fa3ff' });
      b.set(1 - l.remaining / Math.max(1, total));
      this.loans.append(el('div', { class: 'loan' }, [
        el('div', { class: 'loan-top' }, [el('b', { text: t('panel.bank.loanOf', { amount: fmtMoney(l.principal) }) }), el('span', { class: 'dim', text: t('panel.bank.daysLeft', { n: l.daysLeft }) })]),
        b.root,
        el('div', { class: 'loan-grid' }, [
          el('span', { text: t('panel.bank.remaining', { amount: fmtMoney(l.remaining) }) }),
          el('span', { text: t('panel.bank.perNight', { amount: fmtMoney(l.dailyPayment) }) }),
        ]),
        el('button', {
          class: 'btn btn-small', text: `${t('econ.bank.repay')} \u00b7 ${fmtMoney(cost)}`, disabled: !can,
          title: can ? '' : t('panel.bank.cantAfford'),
          onclick: () => { g.economy?.repayLoan?.(l.id); this._sig = ''; this._acc = REFRESH; },
        }),
      ]));
    }
  }

  update(dt) {
    this._acc += dt;
    if (this._acc < REFRESH) return;
    this._acc = 0;
    const s = this.game.state;
    const debt = this._totalDebt(), max = this._maxDebt();
    this.kDebt.set(fmtMoney(debt));
    this.kMax.set(fmtMoney(max));
    this.kCash.set(fmtMoney(s.money));
    this.kCash.val.className = `kv-val ${s.money < 0 ? 'neg' : ''}`;
    this.debtBar.set(max > 0 ? debt / max : 0, debt / max > 0.85 ? '#ee8c8a' : debt / max > 0.6 ? '#f0c060' : '#7fa3ff');
    if (this.game.economy?.loanBurden) {
      const b = burdenInfo(this.game, 0);
      this.burdenNow.className = `burden burden-${b.level || 'none'}`;
      if (this.burdenNow.textContent !== b.text) this.burdenNow.textContent = b.text;
    }
    const od = s.money < 0;
    this.overdraft.hidden = !od;
    if (od) {
      const txt = t('panel.bank.overdraft', { interest: fmtMoney(Math.ceil(-s.money * LOANS.OVERDRAFT_DAILY_RATE)) });
      if (this.overdraft.textContent !== txt) this.overdraft.textContent = txt;
    }
    this.goal.update();
    const afford = s.loans.map((l) => (s.sandbox || s.money >= this._repayCost(l) ? 1 : 0)).join('');
    const hist = s.stats.history.length ? s.stats.history[s.stats.history.length - 1] : null;
    const sig = `${s.loans.map((l) => `${l.id}:${Math.round(l.remaining)}:${l.daysLeft}`).join(',')}|${max}|${Math.round(debt)}|${afford}|${hist ? `${hist.season}:${hist.day}` : ''}`;
    if (sig !== this._sig) { this._sig = sig; this._renderLists(); }
  }

  dispose() {}
}
