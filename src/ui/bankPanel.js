// Bank dock panel: debt vs ceiling, loan offers, active loans with early repayment, overdraft warning.
import { el, clear, fmtMoney } from './dom.js';
import { bar, kv, section } from './kit.js';
import { t } from '../core/i18n.js';
import { LOANS } from '../config/balance.js';

const REFRESH = 0.5;

export class BankPanel {
  /** @param {object} game @param {HTMLElement} body */
  constructor(game, body) {
    this.game = game;
    this.body = body;
    this._acc = REFRESH;
    this._sig = '';
    this._build();
  }

  static titleKey() { return 'econ.bank.title'; }

  _build() {
    this.kDebt = kv(t('econ.bank.debt'), { className: 'strong' });
    this.kMax = kv(t('econ.bank.max'));
    this.kCash = kv(t('econ.money'));
    this.debtBar = bar({ className: 'debt' });
    this.overdraft = el('div', { class: 'notice notice-bad' });
    this.overdraft.hidden = true;
    this.offers = el('div', { class: 'offers' });
    this.loans = el('div', { class: 'loans' });
    this.body.append(
      el('div', { class: 'kvs' }, [this.kDebt.root, this.debtBar.root, this.kMax.root, this.kCash.root]),
      this.overdraft,
      section(t('econ.bank.take'), [this.offers, el('div', { class: 'hint', text: t('econ.bank.interest', { n: LOANS.DURATION_DAYS }) })]),
      section(t('panel.bank.active'), this.loans),
    );
  }

  _maxDebt() { const e = this.game.economy; return e?.maxDebt?.() ?? (LOANS.MAX_DEBT_BASE + LOANS.MAX_DEBT_PER_STAR * (this.game.state.stars || 0)); }
  _totalDebt() {
    const e = this.game.economy;
    if (e?.totalDebt) return e.totalDebt();
    let d = 0;
    for (const l of this.game.state.loans) d += l.remaining / (1 + LOANS.FLAT_INTEREST);
    return d;
  }
  _canBorrow(a) { const e = this.game.economy; return e?.canBorrow ? e.canBorrow(a) : this._totalDebt() + a <= this._maxDebt() + 0.5; }
  _repayCost(l) { const e = this.game.economy; return e?.repayCost ? e.repayCost(l.id) : Math.round(l.remaining / (1 + LOANS.FLAT_INTEREST)); }

  _renderLists() {
    const g = this.game, s = g.state;
    clear(this.offers);
    for (const a of LOANS.AMOUNTS) {
      const total = Math.round(a * (1 + LOANS.FLAT_INTEREST));
      const ok = this._canBorrow(a);
      const btn = el('button', {
        class: 'btn btn-primary', text: t('econ.bank.take'), disabled: !ok,
        onclick: () => { g.economy?.takeLoan?.(a); this._sig = ''; this._acc = REFRESH; },
      });
      this.offers.append(el('div', { class: `offer${ok ? '' : ' off'}` }, [
        el('div', { class: 'offer-amt', text: fmtMoney(a) }),
        el('div', { class: 'offer-sub', text: t('panel.bank.repay', { total: fmtMoney(total) }) }),
        el('div', { class: 'offer-sub', text: t('econ.bank.daily', { amount: fmtMoney(total / LOANS.DURATION_DAYS), days: LOANS.DURATION_DAYS }) }),
        ok ? btn : el('div', { class: 'offer-lock' }, [btn, el('small', { text: t('panel.bank.overCeiling') })]),
      ]));
    }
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
    const od = s.money < 0;
    this.overdraft.hidden = !od;
    if (od) {
      const txt = t('panel.bank.overdraft', { interest: fmtMoney(Math.ceil(-s.money * LOANS.OVERDRAFT_DAILY_RATE)) });
      if (this.overdraft.textContent !== txt) this.overdraft.textContent = txt;
    }
    const afford = s.loans.map((l) => (s.sandbox || s.money >= this._repayCost(l) ? 1 : 0)).join('');
    const sig = `${s.loans.map((l) => `${l.id}:${Math.round(l.remaining)}:${l.daysLeft}`).join(',')}|${max}|${Math.round(debt)}|${afford}`;
    if (sig !== this._sig) { this._sig = sig; this._renderLists(); }
  }

  dispose() {}
}
