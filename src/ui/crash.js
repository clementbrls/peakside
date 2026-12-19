// Error net (V1): a calm "Oups" card instead of a frozen or blank game, and the WebGL check before a game starts.
// main.js decides what the card offers (export, reload, continue, back to the menu) and pauses the game behind it.
// One card at a time: further errors while it is up only add to its counter; an error dismissed with "Continue"
// does not bring the card back. Every caught error is kept in window.__peaksideErrors (dev / tests).
import { el } from './dom.js';
import { t } from '../core/i18n.js';
import { APP_VERSION, ISSUES_URL } from '../config/version.js';
import './crash.css';

let card = null;      // {root, more, n}
const dismissed = new Set(); // error messages the player chose to continue past
const caught = [];
if (typeof window !== 'undefined') window.__peaksideErrors = caught;

/** message + stack of anything thrown */
export function errorText(e) {
  if (e instanceof Error) {
    const head = `${e.name}: ${e.message}`;
    const stack = e.stack || '';
    return stack.startsWith(head) ? stack : `${head}${stack ? `\n${stack}` : ''}`; // V8 stacks start with the message
  }
  try { return typeof e === 'string' ? e : JSON.stringify(e); } catch (x) { return String(e); }
}
const keyOf = (e) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e)).slice(0, 300);

/** records an error (console + window.__peaksideErrors) */
export function noteError(e, where) {
  console.error(`[peakside] ${where}`, e);
  caught.push({ where, text: errorText(e), at: Date.now() });
  if (caught.length > 50) caught.shift();
}

export function crashVisible() { return !!card; }
/** true when the player already continued past this error */
export function wasDismissed(e) { return dismissed.has(keyOf(e)); }

export function hideCrash() {
  card?.root.remove();
  card = null;
}

/**
 * Shows the card (or counts one more error on the visible one).
 * @param {{error:any, kind:'loop'|'global'|'start'|'webgl', onExport?:(()=>boolean)|null, onContinue?:(()=>void)|null,
 *   onBack?:(()=>void)|null}} o  onExport returns false when the export failed
 * @returns {boolean} true when a new card was shown
 */
export function showCrash(o) {
  if (card) {
    card.n++;
    card.more.hidden = false;
    card.more.textContent = t('saves.crash.more', { n: card.n });
    return false;
  }
  const kind = o.kind || 'global';
  const details = kind === 'webgl' ? '' : `${errorText(o.error)}\n\nPeakside ${APP_VERSION} · ${typeof navigator !== 'undefined' ? navigator.userAgent : ''}`;
  const note = el('div', { class: 'crash-note', hidden: true });
  const more = el('div', { class: 'crash-more', hidden: true });
  const btns = [];
  if (o.onExport) {
    btns.push(el('button', {
      class: 'btn btn-primary', type: 'button', text: t('saves.crash.export'),
      onclick: () => {
        let ok = false;
        try { ok = o.onExport() !== false; } catch (e) { noteError(e, 'export'); }
        note.hidden = false;
        note.textContent = t(ok ? 'saves.crash.exported' : 'saves.crash.exportFailed');
      },
    }));
  }
  btns.push(el('button', { class: `btn${o.onExport ? '' : ' btn-primary'}`, type: 'button', text: t('saves.crash.reload'), onclick: () => location.reload() }));
  if (o.onBack) btns.push(el('button', { class: 'btn', type: 'button', text: t('saves.crash.back'), onclick: () => { hideCrash(); o.onBack(); } }));
  if (o.onContinue) {
    btns.push(el('button', {
      class: 'btn btn-ghost', type: 'button', text: t('saves.crash.continue'),
      onclick: () => { dismissed.add(keyOf(o.error)); hideCrash(); o.onContinue(); },
    }));
  }
  const pre = el('pre', { class: 'crash-pre', text: details });
  const copy = el('button', {
    class: 'btn btn-small', type: 'button', text: t('saves.crash.copy'),
    onclick: () => { navigator.clipboard?.writeText(details).then(() => { copy.textContent = t('saves.crash.copied'); }).catch(() => {}); },
  });
  const box = el('div', { class: 'panel crash-card', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'crash-title' }, [
    el('div', { class: 'crash-title', id: 'crash-title', text: t(kind === 'webgl' ? 'saves.webgl.title' : 'saves.crash.title') }),
    el('p', { class: 'crash-text', text: t(`saves.crash.${kind}`) }),
    el('div', { class: 'crash-actions' }, btns),
    note,
    more,
    details ? el('details', { class: 'crash-details' }, [
      el('summary', { text: t('saves.crash.details') }), pre,
      el('div', { class: 'crash-report' }, [
        copy,
        el('a', { class: 'btn btn-small', href: ISSUES_URL, target: '_blank', rel: 'noopener noreferrer', text: t('saves.crash.report') }),
      ]),
    ]) : null,
  ]);
  const root = el('div', { class: 'crash-backdrop' }, box);
  // the game's keys (tools, camera) must not act under the card
  root.addEventListener('keydown', (e) => e.stopPropagation());
  document.body.append(root);
  card = { root, more, n: 0 };
  setTimeout(() => box.querySelector('button')?.focus({ preventScroll: true }), 0);
  return true;
}

/** WebGL available? (a throwaway context, released at once) */
export function hasWebGL() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl') || c.getContext('experimental-webgl');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * Errors worth the card: real exceptions of the page. Not resource load failures, cross-origin "Script error.",
 * browser refusals (autoplay, permissions, aborted fetches: DOMException) or network failures, which the game
 * already handles where they matter (multiplayer, terrain download).
 */
export function isReportable(err) {
  if (!(err instanceof Error)) return false;
  if (typeof DOMException !== 'undefined' && err instanceof DOMException) return false;
  if (err.name === 'AbortError' || err.name === 'NotAllowedError') return false;
  if (err instanceof TypeError && /fetch|network|load failed/i.test(err.message)) return false;
  return true;
}
