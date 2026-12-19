// Language-aware number / money formatting. No i18n import (node scripts import this): the current language is read
// from <html lang>, which core/i18n.js keeps in sync. FR: "76 566 €", "16,37", "1,8 k€". EN: "€76,566", "16.37", "€1.8k".
const THIN = '\u202f'; // narrow no-break space
export const isEn = () => typeof document !== 'undefined' && document.documentElement.lang === 'en';
/** decimal separator of the current language */
export const decSep = () => (isEn() ? '.' : ',');
/** a toFixed()/String() number string with the decimal separator of the current language */
export function localDec(s) { return isEn() ? String(s) : String(s).replace('.', ','); }
/** 12345.6 -> "12 345,6" (FR, thin spaces) / "12,345.6" (EN) */
export function numStr(n, decimals = 0) {
  const s = Math.abs(n).toFixed(decimals);
  const [i, d] = s.split('.');
  const grouped = i.replace(/\B(?=(\d{3})+(?!\d))/g, isEn() ? ',' : THIN);
  return (n < 0 ? '\u2212' : '') + grouped + (d ? decSep() + d : '');
}
/** wraps an unsigned money body ("76 566" / "1.8k") with the currency: FR "body €", EN "€body"; sign first */
export function withCurrency(body, sign = '') {
  return isEn() ? `${sign}\u20ac${body}` : `${sign}${body}${THIN}\u20ac`;
}
/** 1 250 000 -> "1,25 M€" / "€1.25M", 45 000 -> "45 k€" / "€45k" */
export function moneyShort(n) {
  const a = Math.abs(n);
  const s = n < 0 ? '\u2212' : '';
  const en = isEn();
  const unit = (u) => (en ? u : `${THIN}${u}`);
  let body;
  if (a >= 1e6) body = `${localDec((a / 1e6).toFixed(a >= 1e7 ? 1 : 2))}${unit('M')}`;
  else if (a >= 1e4) body = `${Math.round(a / 1e3)}${unit('k')}`;
  else if (a >= 1e3) body = `${localDec((a / 1e3).toFixed(1))}${unit('k')}`;
  else body = `${Math.round(a)}`;
  if (en) return `${s}\u20ac${body}`;
  return a >= 1e3 ? `${s}${body}\u20ac` : `${s}${body}${THIN}\u20ac`;
}
