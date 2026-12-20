// Settings modal shared by the main menu (no game) and the in-game pause menu, in four tabs: General (language,
// night report), Display (quality: live in game, except antialiasing / skier pool: next game;
// frame-rate cap and battery saver: live, src/core/power.js; interface size), Sound (volumes), Controls
// (wheel / trackpad + the list of keys).
import { el, clear } from './dom.js';
import { openModal, seg, slider, toggle, section } from './kit.js';
import { t, getLang, onLangChange, LANGS } from '../core/i18n.js';
import { getSettings, setSettings, VOLUME_KEY } from '../core/save.js';
import { applyQuality } from '../core/quality.js';
import { getPower, setPower, onPowerChange, FPS_CHOICES, SAVER_CHOICES } from '../core/power.js';
import { applyUiScale, uiZoom, UI_SCALE_MIN, UI_SCALE_MAX } from './uiScale.js';
import { APP_VERSION, ISSUES_URL } from '../config/version.js';
import { icon } from './icons.js';
import { controlsHelp, wheelSetting } from './controlsHelp.js';

const CHANNELS = ['master', 'music', 'sfx', 'ambience'];
const VOL_DEFAULTS = { master: 0.8, music: 0.5, sfx: 0.7, ambience: 0.4, muted: false };

function readVolumes() {
  const v = Object.assign({}, VOL_DEFAULTS);
  try {
    const o = JSON.parse(localStorage.getItem(VOLUME_KEY) || 'null');
    if (o) { for (const k of CHANNELS) if (typeof o[k] === 'number') v[k] = o[k]; v.muted = !!o.muted; }
  } catch (e) { /* ignore */ }
  return v;
}

function getVol(game, ch) {
  const a = game?.audio;
  if (a && typeof a.getVolume === 'function') return a.getVolume(ch);
  return readVolumes()[ch];
}
function setVol(game, ch, v) {
  const a = game?.audio;
  if (a && typeof a.setVolume === 'function') { a.setVolume(ch, v); return; }
  setSettings({ volume: { [ch]: v } });
}
function isMuted(game) {
  const a = game?.audio;
  return a && typeof a.isMuted === 'function' ? a.isMuted() : readVolumes().muted;
}
function setMuted(game, b) {
  const a = game?.audio;
  if (a && typeof a.setMuted === 'function') { a.setMuted(b); return; }
  setSettings({ volume: { muted: !!b } });
}

const REPO_URL = 'https://github.com/clementbrls/peakside';
const link = (href, ico, text) => el('a', { class: 'btn btn-small credits-link', href, target: '_blank', rel: 'noopener noreferrer' }, [
  el('span', { html: icon(ico, 15) }), el('span', { text }),
]);

/** credits (title screen and pause menu, from the settings): licences, data credits, "Report a bug" */
export function openCredits(parent) {
  const m = openModal(parent, { title: t('panel.credits.title') });
  m.body.append(
    el('div', { class: 'credits' }, [
      el('p', { text: t('panel.credits.text1') }),
      el('p', { text: t('panel.credits.text2') }),
      el('p', { class: 'dim', text: t('panel.credits.text3') }),
      el('p', { class: 'dim credits-small', text: t('panel.credits.dem') }),
      el('p', { class: 'dim credits-small', text: t('panel.credits.osm') }),
      el('p', { class: 'dim credits-small', text: t('panel.credits.licence') }),
      el('p', { class: 'dim credits-small', text: t('panel.credits.noAffil') }),
      el('div', { class: 'credits-links' }, [
        link(ISSUES_URL, 'megaphone', t('ui.menu.reportBug')),
        link('./THIRD_PARTY_LICENSES.txt', 'folder', t('panel.credits.licences')),
        link(REPO_URL, 'globe', t('panel.credits.source')),
      ]),
      el('p', { class: 'dim credits-small credits-version', text: t('panel.credits.version', { v: APP_VERSION }) }),
    ]),
    el('div', { class: 'row-end' }, el('button', { class: 'btn btn-primary', text: t('panel.close'), onclick: () => m.close() })),
  );
  return m;
}

const TABS = ['general', 'display', 'sound', 'controls'];
let lastTab = 'general'; // the tab shown last (this visit): the settings reopen on it

/**
 * Opens the settings modal: four tabs (General: language, night report / Display: quality, frame
 * rate, battery saver, interface size / Sound: volumes, mute / Controls: wheel or trackpad + the list of keys),
 * Credits and Close at the bottom of every tab.
 * @param {HTMLElement} parent
 * @param {{game?:object, quality?:string, onQuality?:(q:string)=>void, tab?:'general'|'display'|'sound'|'controls'}} [opts]
 */
export function openSettings(parent, opts = {}) {
  const { game } = opts;
  let quality = opts.quality || getSettings().quality || 'high';
  let tab = TABS.includes(opts.tab) ? opts.tab : lastTab;
  const body = el('div', { class: 'settings' });
  let off = null;
  let offPower = null;
  const modal = openModal(parent, { title: t('panel.settings.title'), game, className: 'modal-settings', onClose: () => { off?.(); offPower?.(); } });
  modal.body.append(body);

  function general() {
    const nr = game ? game.state.options?.nightReport !== false : getSettings().nightReport;
    const np = game ? !!game.state.options?.nightPause : getSettings().nightPause;
    return [
      el('div', { class: 'set-row' }, [
        el('div', { class: 'set-lab', text: t('panel.settings.language') }),
        seg(LANGS.map((l) => ({ id: l, label: l.toUpperCase() })), getLang(), (l) => setSettings({ lang: l })),
      ]),
      el('div', { class: 'set-row' }, [
        toggle(nr, (b) => {
          setSettings({ nightReport: b });
          if (game?.state?.options) game.state.options.nightReport = b;
        }, t('panel.settings.nightReport')),
      ]),
      el('div', { class: 'set-note', text: t('panel.settings.nightReportHint') }),
      el('div', { class: 'set-row' }, [
        toggle(np, (b) => {
          setSettings({ nightPause: b });
          if (game?.state?.options) game.state.options.nightPause = b;
        }, t('panel.settings.nightPause')),
      ]),
      el('div', { class: 'set-note', text: t('panel.settings.nightPauseHint') }),
      // (the developer mode is not a setting: ?dev in the URL, src/ui/devMode.js)
    ];
  }

  function display() {
    const note = el('div', { class: 'set-note', text: t(game ? 'panel.settings.qualityLive' : 'panel.settings.qualityNote') });
    note.hidden = true;
    // frame-rate cap + battery saver (live, src/core/power.js)
    const pw = getPower();
    const saverNote = el('div', { class: 'set-note' });
    const saverText = () => {
      const p = getPower();
      saverNote.textContent = `${t('panel.settings.saverHint')}${p.saver === 'auto' ? ` ${t(p.saverOn ? 'panel.settings.saverAutoOn' : 'panel.settings.saverAutoOff')}` : ''}`;
    };
    saverText();
    offPower = onPowerChange(saverText);
    // GUI scale (live; saved when the slider is released)
    const scOut = el('span', { class: 'set-vol-val', text: `${Math.round(uiZoom() * 100)} %` });
    const sc = slider({
      min: UI_SCALE_MIN, max: UI_SCALE_MAX, step: 0.05, value: uiZoom(),
      onInput: (v) => { scOut.textContent = `${Math.round(v * 100)} %`; },
    });
    sc.addEventListener('change', () => { applyUiScale(sc.valueAsNumber); setSettings({ uiScale: uiZoom() }); });
    const scReset = el('button', { class: 'btn btn-small', type: 'button', text: t('panel.settings.uiScaleReset'), onclick: () => { sc.value = 1; sc.paint(); scOut.textContent = '100 %'; applyUiScale(1); setSettings({ uiScale: 1 }); } });
    return [
      el('div', { class: 'set-row' }, [
        el('div', { class: 'set-lab', text: t('panel.settings.quality') }),
        seg(['low', 'medium', 'high'].map((q) => ({ id: q, label: t(`ui.menu.quality.${q}`) })), quality, (q) => {
          quality = q;
          setSettings({ quality: q });
          opts.onQuality?.(q);
          if (opts.game) applyQuality(opts.game, q); // live (src/core/quality.js)
          note.hidden = false;
        }),
      ]),
      note,
      el('div', { class: 'set-row' }, [
        el('div', { class: 'set-lab', text: t('panel.settings.fps') }),
        seg(FPS_CHOICES.map((f) => ({ id: f, label: f ? String(f) : t('panel.settings.fpsMax') })), pw.fps, (f) => setPower({ fps: f })),
      ]),
      el('div', { class: 'set-row' }, [
        el('div', { class: 'set-lab', text: t('panel.settings.saver') }),
        seg(SAVER_CHOICES.map((v) => ({ id: v, label: t(`panel.settings.saver.${v}`) })), pw.saver, (v) => setPower({ saver: v })),
      ]),
      saverNote,
      el('div', { class: 'set-row set-scale' }, [
        el('div', { class: 'set-lab', text: t('panel.settings.uiScale') }),
        el('div', { class: 'set-vol' }, [sc, scOut, scReset]),
      ]),
    ];
  }

  function sound() {
    const vols = el('div', { class: 'set-vols' });
    for (const ch of CHANNELS) {
      const out = el('span', { class: 'set-vol-val' });
      const s = slider({
        min: 0, max: 1, step: 0.01, value: getVol(game, ch),
        onInput: (v) => { setVol(game, ch, v); out.textContent = `${Math.round(v * 100)}`; },
      });
      out.textContent = `${Math.round(getVol(game, ch) * 100)}`;
      vols.append(el('div', { class: 'set-vol' }, [el('span', { class: 'set-vol-lab', text: t(`panel.settings.vol.${ch}`) }), s, out]));
    }
    return [vols, el('div', { class: 'set-row' }, [toggle(isMuted(game), (b) => setMuted(game, b), t('panel.settings.mute'))])];
  }

  function controls() {
    // wheel / trackpad (src/input/wheel.js) + the list of keys, unfolded here
    const help = controlsHelp();
    help.open = true;
    help.classList.add('kb-flat');
    return [...wheelSetting(), help];
  }

  const VIEWS = { general, display, sound, controls };

  function render() {
    clear(body);
    offPower?.();
    offPower = null;
    modal.setTitle(t('panel.settings.title'));
    const tabs = seg(TABS.map((id) => ({ id, label: t(`panel.settings.tab.${id}`) })), tab, (id) => { tab = lastTab = id; render(); });
    tabs.classList.add('set-tabs');
    body.append(tabs, el('div', { class: `set-page set-page-${tab}` }, VIEWS[tab]()));
    body.append(el('div', { class: 'row-end set-foot' }, [
      el('button', { class: 'btn btn-ghost', type: 'button', text: t('panel.credits.title'), onclick: () => openCredits(parent) }),
      el('button', { class: 'btn btn-primary', text: t('panel.close'), onclick: () => modal.close() }),
    ]));
  }

  off = onLangChange(render);
  render();
  return modal;
}
