// Main menu (title screen, new game, load, settings, credits) + the reusable save-slot list
// used by the in-game pause menu. Owned by the UI agent.
import { el, append, clear, fmtMoney, fmtNumber } from './dom.js';
import { icon, starIcon } from './icons.js';
import { openModal, confirmModal, closeAllModals, modalCount, whenNoModal } from './kit.js';
import { openSettings } from './settingsPanel.js';
import { resortPicker } from './resortPicker.js';
import { MAPS, SANDBOX, getMap } from '../config/maps.js';
import { isProcedural, isResortMap, normalizeSeed, randomSeed, SEED_MAX, RESORT_IDS } from '../world/procgen.js';
import { t, getLang, setLang, onLangChange, hasKey } from '../core/i18n.js';
import { listSlots, loadGame, deleteSlot, latestSlot, importFromFile, isAutoSlot, QUALITY_KEY } from '../core/save.js';
import { loadProgress, isMapUnlocked as objectivesUnlocked } from '../sim/objectives.js';
import { mapDisplayScale } from '../world/altitude.js';
import { loadProfile, saveProfile, PLAYER_COLORS, cleanCode } from '../net/index.js';
import { pwaState, onPwaChange, applyUpdate, promptInstall, iosInstallHint, updateIfIdle } from '../pwa/pwa.js';
import { APP_VERSION } from '../config/version.js';

export { QUALITY_KEY };

const REPO_URL = 'https://github.com/clementbrls/peakside'; // source code (title screen footer)
const GITHUB_MARK = '<svg viewBox="0 0 16 16" width="17" height="17" aria-hidden="true"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>';
const RECOMMENDED_MAP = 'petitbois'; // "Recommended to start" badge on the map choice screen
const INSTALL_DISMISS_KEY = 'peakside.installLater'; // the install banner was closed: a footer button instead, until the next visit
function installDismissed() { try { return sessionStorage.getItem(INSTALL_DISMISS_KEY) === '1'; } catch (e) { return false; } }

/** @returns {Record<string, number>} best stars per map id */
export function readProgress() {
  return loadProgress();
}

export function isMapUnlocked(map, sandbox = false) {
  if (sandbox && SANDBOX.allUnlocked) return true;
  return objectivesUnlocked(map, readProgress());
}

/** side of a (square) map in displayed (real) km, to 100 m */
const sideKm = (map) => fmtNumber(Math.round((map.size * mapDisplayScale(map)) / 100) / 10, 1);
/** one "label … value" line of a map card */
const metaRow = (label, value, title) => el('div', { class: 'map-row', title }, [el('span', { text: label }), el('b', null, value)]);

/** default quality: stored value, else 'low' on touch/mobile, 'high' otherwise */
export function defaultQuality() {
  try {
    const q = localStorage.getItem(QUALITY_KEY);
    if (q === 'low' || q === 'medium' || q === 'high') return q;
  } catch (e) { /* ignore */ }
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  return coarse || window.innerWidth < 760 ? 'low' : 'high';
}

const ART = `<svg class="menu-art" viewBox="0 0 1200 400" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
  <path d="M0 400V250l140-90 120 70 160-130 170 140 140-90 190 130 130-70 150 90v200z" fill="#c9d8f2"/>
  <path d="M0 400V300l180-80 140 60 200-110 200 130 160-70 180 90 140-50v130z" fill="#e3ebf9"/>
  <path d="M0 400V340l200-50 220 40 220-60 260 70 300-40v100z" fill="#f4f7fb"/>
  <g fill="#7fa58f"><path d="M150 330l18-46 18 46zM190 340l14-38 14 38zM980 322l18-46 18 46zM1020 335l14-38 14 38zM1060 328l16-42 16 42z"/></g>
</svg>`;

const LOGO_MARK = `<svg class="logo-mark" viewBox="0 0 64 64" aria-hidden="true"><path d="M8 54L32 12l4 42z" fill="#9db5ee"/><path d="M32 12l4 42h22z" fill="#6c84d8"/><path d="M32 12L23.4 27l5.6-2.5 4 5.5z" fill="#ffffff"/><path d="M32 12l1 18 5-5 3.6 3.2z" fill="#dfe7f3"/><path d="M37 34q8 5 2 11t8 9" fill="none" stroke="#e05a5a" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

// ------------------------------------------------------------------ save slots
function slotName(slot) {
  return isAutoSlot(slot) ? t('panel.slot.auto') : slot === 'mp' ? t('net.slot') : t('panel.slot.n', { n: slot });
}

function fmtDate(ts) {
  try { return new Date(ts).toLocaleString(getLang(), { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; }
}

/**
 * One row per slot.
 * @param {{slots:string[], mode:'load'|'save', onPick:(slot:string, info:object)=>void, onChange?:()=>void, parent:HTMLElement, game?:object}} o
 */
export function buildSlotList(o) {
  const list = el('div', { class: 'slot-list' });
  const infos = listSlots();
  // 'auto': the autosave of each recent solo game (core/saveCore.js), most recent first; one empty row when none
  const autos = infos.filter((s) => isAutoSlot(s.slot)).map((s) => s.slot);
  const slots = o.slots.flatMap((s) => (s === 'auto' ? (autos.length ? autos : ['auto']) : [s]));
  for (const slot of slots) {
    const info = infos.find((s) => s.slot === slot) || { slot, exists: false };
    const map = info.exists ? getMap(info.mapId) : null;
    const thumb = info.exists && info.thumb
      ? el('img', { class: 'slot-thumb', src: info.thumb, alt: '', draggable: 'false' })
      : el('div', { class: 'slot-thumb empty', html: icon(info.exists ? 'piste' : 'building', 26) });
    const meta = info.exists
      ? el('div', { class: 'slot-meta' }, [
        el('div', { class: 'slot-sub', text: `${map ? t(map.nameKey) : info.mapId}${info.mapSeed ? ` #${info.mapSeed}` : ''}${info.mapSite ? ` · ${t(`map.stations.site.${info.mapSite}`)}` : ''}${info.sandbox ? ` · ${t('ui.menu.sandbox')}` : ''}` }),
        el('div', { class: 'slot-sub', text: `${t('panel.slot.when', { season: info.season, day: info.day })} · ${fmtMoney(info.money || 0)}` }),
        info.outdated
          ? el('div', { class: 'slot-sub dim', text: `${t('panel.slot.outdated')} · ${fmtDate(info.savedAt)}`, title: t('panel.slot.outdatedHint') })
          : el('div', { class: 'slot-sub dim' }, [el('span', { class: 'mini-stars', html: Array.from({ length: 5 }, (_, i) => starIcon(i < (info.stars || 0), 12)).join('') }), ` ${fmtDate(info.savedAt)}`]),
      ])
      : el('div', { class: 'slot-meta' }, el('div', { class: 'slot-sub dim', text: t('panel.slot.empty') }));
    // a save of an older terrain of its map cannot be loaded (it can still be deleted or overwritten)
    const canPick = o.mode === 'save' ? !isAutoSlot(slot) : info.exists && !info.outdated;
    const row = el('div', { class: `slot-row${canPick ? '' : ' disabled'}` }, [
      thumb,
      el('div', { class: 'slot-main' }, [el('div', { class: 'slot-name', text: slotName(slot) }), meta]),
      info.exists ? el('button', {
        class: 'icon-btn slot-del', title: t('panel.slot.delete'), 'aria-label': t('panel.slot.delete'),
        onclick: (e) => {
          e.stopPropagation();
          confirmModal(o.parent, { title: t('panel.slot.delete'), text: t('panel.slot.deleteConfirm', { name: slotName(slot) }), okText: t('panel.slot.delete'), danger: true, game: o.game, onOk: () => { deleteSlot(slot); o.onChange?.(); } });
        },
        html: icon('demolish', 18),
      }) : null,
    ]);
    if (canPick) row.addEventListener('click', () => o.onPick(slot, info));
    list.append(row);
  }
  return list;
}

/** Opens a file picker and resolves with a GameState, or rejects. */
export function pickSaveFile() {
  return new Promise((resolve, reject) => {
    const input = el('input', { type: 'file', accept: '.json,application/json', style: 'display:none' });
    input.addEventListener('change', async () => {
      const f = input.files && input.files[0];
      input.remove();
      if (!f) { reject(new Error('cancel')); return; }
      try { resolve(await importFromFile(f)); } catch (e) { reject(e); }
    });
    document.body.append(input);
    input.click();
  });
}

// ------------------------------------------------------------------ main menu
/**
 * @param {HTMLElement} root
 * @param {{onStart:(mapId:string, opts:{sandbox:boolean, mp?:'host'})=>void, onContinue?:(state:object, opts?:{mp?:'host'})=>void,
 *   confirmStart?:(opts:object, go:()=>void, parent:HTMLElement)=>void,
 *   onJoin?:(code:string)=>Promise<void>, quality:string, onQuality:(q:string)=>void}} h
 *   mp 'host': open the game to friends once it runs (src/net); onJoin: join a friend's room (rejects with an Error)
 * @returns {{close:()=>void, idle:()=>boolean}}
 */
export function showMainMenu(root, h) {
  let view = 'home'; // home | new | load | mp
  let mpHost = false; // new / load screens reached from the multiplayer screen: host the game
  let joining = false;
  let joinCode = '';
  let selected = MAPS[0].id;
  const expanded = new Set(); // map cards showing their full description
  let sandbox = false;
  let built = true; // sandbox on a real resort: its real lifts and pistes are there from the start
  let seed = randomSeed(); // procedural map ("Uncharted Valley")
  let site = RESORT_IDS[0]; // famous-resorts map ("Real Resorts")
  let error = '';
  let quality = h.quality;
  const wrap = el('div', { class: 'menu-root' });
  wrap.insertAdjacentHTML('beforeend', ART);
  const snow = el('div', { class: 'menu-snow', 'aria-hidden': 'true' });
  for (let i = 0; i < 46; i++) {
    const s = 3 + Math.random() * 6;
    snow.append(el('i', { style: `--x:${(Math.random() * 100).toFixed(1)}%;--s:${s.toFixed(1)}px;--d:${(9 + Math.random() * 11).toFixed(1)}s;--w:${(-Math.random() * 20).toFixed(1)}s;--dx:${(Math.random() * 80 - 40).toFixed(0)}px;--o:${(0.35 + Math.random() * 0.55).toFixed(2)}` }));
  }
  wrap.append(snow);
  const card = el('div', { class: 'panel menu-card' });
  wrap.append(card);
  // the game version, discreet, at the bottom of the screen (also in Settings > Credits)
  wrap.append(el('div', { class: 'menu-version', text: `Peakside ${t('ui.versionBeta', { v: APP_VERSION })}` }));
  root.append(wrap);

  function start(mapId) {
    const m = getMap(mapId);
    const opts = { sandbox, ...(isProcedural(m) ? { seed } : {}), ...(isResortMap(m) ? { site, built: sandbox && built } : {}), ...(mpHost ? { mp: 'host' } : {}) };
    const go = () => { close(); h.onStart(mapId, opts); };
    // main.js may ask first (a new game would push the oldest autosave out of the rotation); cancel = stay here
    if (h.confirmStart) h.confirmStart(opts, go, wrap); else go();
  }
  function cont(state) { if (state) { close(); h.onContinue?.(state, mpHost ? { mp: 'host' } : {}); } }

  function logo() {
    return [
      el('div', { class: 'menu-logo' }, [el('span', { html: LOGO_MARK }), el('h1', { class: 'menu-title', text: 'Peakside' })]),
      el('div', { class: 'menu-tag', text: t('ui.menu.tagline') }),
    ];
  }

  // Title screen, three levels (Dec. 2026: every button looked the same):
  //  - one primary action: Continue (with the save's map and date) or, with no save, New game;
  //  - secondary actions: New game (when there is a save), then Load / Multiplayer side by side, lighter;
  //  - a footer: settings (credits inside), language, "playable offline".
  // Install / update are not menu entries: a small banner floats at the top of the screen (renderBanner).
  function renderHome() {
    card.classList.add('menu-home');
    card.append(...logo());
    const last = h.onContinue ? latestSlot() : null;
    const col = el('div', { class: 'menu-col' });
    const pwa = pwaState();
    if (last) {
      const map = getMap(last.mapId);
      col.append(el('button', { class: 'btn btn-primary menu-btn menu-continue', onclick: () => cont(loadGame(last.slot)) }, [
        el('span', { class: 'menu-continue-t' }, [el('span', { html: icon('play', 18) }), el('span', { text: t('ui.menu.continue') })]),
        el('small', { text: `${map ? t(map.nameKey) : ''} · ${t('panel.slot.when', { season: last.season, day: last.day })}` }),
      ]));
    }
    col.append(el('button', { class: `btn menu-btn${last ? ' menu-second' : ' btn-primary'}`, text: t('ui.menu.newGame'), onclick: () => { mpHost = false; view = 'new'; render(); } }));
    const row = [
      h.onContinue ? el('button', { class: 'btn menu-btn menu-third', text: t('ui.menu.load'), onclick: () => { mpHost = false; view = 'load'; error = ''; render(); } }) : null,
      h.onJoin ? el('button', { class: 'btn menu-btn menu-third', onclick: () => { view = 'mp'; error = ''; render(); } }, [el('span', { html: icon('users', 17) }), el('span', { text: t('net.menu.title') }), el('span', { class: 'beta-tag beta-corner', text: t('net.beta') })]) : null,
    ].filter(Boolean);
    if (row.length) col.append(el('div', { class: `menu-row n${row.length}` }, row));
    card.append(col);
    const langSeg = el('span', { class: 'seg' }, ['fr', 'en'].map((l) => el('button', { class: getLang() === l ? 'on' : '', text: l.toUpperCase(), onclick: () => setLang(l) })));
    const offlineChip = !pwa.online
      ? el('span', { class: 'menu-chip off', text: t('ui.pwa.offline'), title: t('ui.pwa.offlineReadyTip') })
      : pwa.offlineReady ? el('span', { class: 'menu-chip', title: t('ui.pwa.offlineReadyTip') }, [el('span', { html: icon('check', 14) }), el('span', { text: t('ui.pwa.offlineReady') })]) : null;
    card.append(el('div', { class: 'menu-opts menu-foot' }, [
      el('button', { class: 'btn btn-ghost menu-gear', onclick: () => openSettings(wrap, { quality, onQuality: (q) => { quality = q; h.onQuality(q); } }) }, [el('span', { html: icon('gear', 18) }), el('span', { text: t('panel.settings.title') })]),
      el('span', { class: 'menu-lang' }, [el('span', { html: icon('globe', 16) }), langSeg]),
      // the install banner was closed: the offer stays reachable here (it is never lost for the visit)
      installDismissed() && (pwa.canInstall || iosInstallHint())
        ? el('button', { class: 'btn btn-ghost menu-gear', type: 'button', onclick: () => (pwa.canInstall ? promptInstall() : openIosInstall()) }, [el('span', { html: icon('download', 17) }), el('span', { text: t('ui.pwa.installBtn') })])
        : null,
      el('a', { class: 'btn btn-ghost menu-gear menu-gh', href: REPO_URL, target: '_blank', rel: 'noopener noreferrer', title: t('ui.menu.githubTip') }, [el('span', { html: GITHUB_MARK }), el('span', { text: 'GitHub' })]),
      offlineChip,
    ]));
  }

  // floating banner at the top of the title screen: a downloaded update (the title screen switches to it by itself, the
  // button only serves if that did not happen; never under a running game), else the install offer (Chromium prompt, or
  // the iPhone / iPad "Add to Home Screen" how-to), dismissible
  let banner = null;
  function renderBanner() {
    banner?.remove();
    banner = null;
    if (view !== 'home') return;
    const pwa = pwaState();
    const dismissed = installDismissed();
    if (pwa.updateReady) {
      whenNoModal(updateIfIdle);
      banner = el('div', { class: 'menu-banner update', role: 'status' }, [
        el('span', { class: 'menu-banner-ico', html: icon('refresh', 18) }),
        el('span', { class: 'menu-banner-t', text: t('ui.pwa.updateText') }),
        el('button', { class: 'btn btn-small menu-banner-go', text: t('ui.pwa.updateBtn'), onclick: applyUpdate }),
      ]);
    } else if (!dismissed && (pwa.canInstall || iosInstallHint())) {
      banner = el('div', { class: 'menu-banner', role: 'status' }, [
        el('span', { class: 'menu-banner-ico', html: icon('download', 18) }),
        el('span', { class: 'menu-banner-t', text: t('ui.pwa.installText') }),
        el('button', { class: 'btn btn-small menu-banner-go', text: t('ui.pwa.installBtn'), onclick: () => (pwa.canInstall ? promptInstall() : openIosInstall()) }),
        el('button', { class: 'menu-banner-x', title: t('ui.pwa.later'), 'aria-label': t('ui.pwa.later'), html: icon('close', 16), onclick: () => { try { sessionStorage.setItem(INSTALL_DISMISS_KEY, '1'); } catch (e) { /* ignore */ } render(); } }),
      ]);
    }
    if (banner) wrap.append(banner);
  }

  function renderNew() {
    card.classList.remove('menu-home');
    card.append(
      el('div', { class: 'menu-head' }, [el('button', { class: 'btn', text: `← ${t('panel.back')}`, onclick: () => { view = mpHost ? 'mp' : 'home'; render(); } }), el('h2', { class: 'menu-h2', text: t(mpHost ? 'net.menu.hostNew' : 'ui.menu.newGame') })]),
    );
    const progress = readProgress();
    const grid = el('div', { class: 'map-grid' });
    if (!isMapUnlocked(MAPS.find((m) => m.id === selected), sandbox)) selected = MAPS[0].id;
    for (const map of MAPS) {
      const unlocked = isMapUnlocked(map, sandbox);
      const best = progress[map.id] || 0;
      const needMap = map.unlock ? MAPS.find((m) => m.id === map.unlock.map) : null;
      // a short pitch per card; "More details" unfolds the full description (the cards were long text blocks)
      const pitchKey = map.descKey.replace(/\.desc$/, '.pitch');
      const open = expanded.has(map.id);
      const pick = () => {
        if (!unlocked) return;
        const changed = selected !== map.id;
        selected = map.id;
        render();
        if (changed) revealStart();
      };
      grid.append(el('div', {
        class: `map-card${map.id === selected ? ' selected' : ''}${unlocked ? '' : ' locked'}`,
        'data-map': map.id, role: 'button', tabindex: unlocked ? '0' : '-1',
        'aria-pressed': map.id === selected ? 'true' : 'false', 'aria-disabled': unlocked ? undefined : 'true',
        onclick: pick,
        onkeydown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); pick(); } },
      }, [
        !unlocked && needMap ? el('div', { class: 'map-lock', html: `${icon('lock', 15)}<span>${t('ui.menu.unlockHint', { map: t(needMap.nameKey), stars: map.unlock.stars })}</span>` }) : null,
        map.id === RECOMMENDED_MAP && unlocked ? el('div', { class: 'map-reco', text: t('ui.menu.recommended') }) : null,
        el('div', { class: 'map-name', text: t(map.nameKey) }),
        el('div', { class: 'map-desc' }, [
          el('span', { text: hasKey(pitchKey) ? t(pitchKey) : t(map.descKey) }),
          open && hasKey(pitchKey) ? el('span', { class: 'map-desc-more', text: t(map.descKey) }) : null,
        ]),
        hasKey(pitchKey) ? el('button', {
          class: 'map-more', type: 'button', 'aria-expanded': open ? 'true' : 'false',
          text: t(open ? 'ui.menu.lessDetails' : 'ui.menu.moreDetails'),
          onclick: (e) => { e.stopPropagation(); if (open) expanded.delete(map.id); else expanded.add(map.id); render(); },
        }) : null,
        el('div', { class: 'map-meta' }, [
          metaRow(t('ui.menu.land'), t('ui.menu.landVal', { km: sideKm(map) })),
          metaRow(t('ui.menu.market'), t('ui.menu.marketVal', { n: fmtNumber(map.market) }), t('ui.menu.marketTip')),
          metaRow(t('panel.menu.difficulty'), el('span', { class: 'map-diff', role: 'img', 'aria-label': `${map.difficulty} / 3` }, [1, 2, 3].map((i) => el('i', { class: i <= map.difficulty ? 'on' : '' })))),
        ]),
        el('div', { class: 'map-best', html: best > 0 ? Array.from({ length: 5 }, (_, i) => starIcon(i < best, 14)).join('') : `<span class="dim">${t('panel.menu.noStars')}</span>` }),
      ]));
    }
    card.append(grid);
    // the start button names the chosen resort: its tile may be scrolled out of view
    const startLabel = () => (isResortMap(getMap(selected)) ? `${t('panel.menu.start')} · ${t(`map.stations.site.${site}`)}` : t('panel.menu.start'));
    const startBtn = el('button', { class: 'btn btn-primary', text: startLabel(), onclick: () => start(selected) });
    if (isProcedural(getMap(selected))) {
      // procedural map: seed field + "New seed" (same seed = same valley)
      const inp = el('input', { type: 'number', class: 'seed-input', min: '1', max: String(SEED_MAX), step: '1', value: String(seed), 'aria-label': t('ui.menu.seed') });
      inp.oninput = () => { if (inp.value !== '') seed = normalizeSeed(inp.value); };
      inp.onchange = () => { seed = normalizeSeed(inp.value); inp.value = String(seed); };
      card.append(el('div', { class: 'menu-opts menu-seed' }, [
        el('label', { text: t('ui.menu.seed') }),
        inp,
        el('button', { class: 'btn', text: `🎲 ${t('ui.menu.newSeed')}`, onclick: () => { seed = randomSeed(); inp.value = String(seed); } }),
        el('span', { class: 'dim', text: t('ui.menu.seedHint') }),
      ]));
    }
    if (isResortMap(getMap(selected))) {
      // famous resorts: one tile per resort with its relief (resortPicker.js); picking one only renames the start button
      card.append(resortPicker({ value: site, onChange: (id) => { site = id; startBtn.textContent = startLabel(); } }));
    }
    const sb = el('input', { type: 'checkbox', id: 'sandbox-cb' });
    sb.checked = sandbox;
    sb.onchange = () => { sandbox = sb.checked; render(); };
    // dom.js append: the native one writes "null" on screen for an option that is not there
    append(card, [
      el('div', { class: 'menu-opts' }, [el('label', { title: t('ui.menu.sandboxHint') }, [sb, `${t('ui.menu.sandbox')} — ${t(isResortMap(getMap(selected)) ? 'ui.menu.sandboxHintResort' : 'ui.menu.sandboxHint')}`])]),
      // real resort in sandbox: start with its lifts and pistes, or on the bare mountain
      sandbox && isResortMap(getMap(selected)) ? el('div', { class: 'menu-opts menu-built' }, [
        el('span', { class: 'seg', role: 'group', 'aria-label': t('ui.menu.built') }, [true, false].map((v) => el('button', {
          type: 'button', class: built === v ? 'on' : '', 'aria-pressed': built === v ? 'true' : 'false', 'data-built': v ? '1' : '0',
          text: t(v ? 'ui.menu.builtReal' : 'ui.menu.builtBare'), onclick: () => { built = v; render(); },
        }))),
        el('span', { class: 'dim', text: t(built ? 'ui.menu.builtRealHint' : 'ui.menu.builtBareHint') }),
      ]) : null,
      // sticky at the bottom of the screen: the button stays in view over a long map list (1440 x 900, phones)
      el('div', { class: 'menu-actions menu-sticky' }, startBtn),
    ]);
  }

  // a map was picked: make sure its options and the start button are on screen (phones: one card per row)
  function revealStart() {
    requestAnimationFrame(() => {
      const picker = card.querySelector('.resort-picker'); // taller than the screen: show its top
      if (picker) { picker.scrollIntoView?.({ block: 'start', behavior: 'smooth' }); return; }
      const target = card.querySelector('.menu-seed') || card.querySelector('.map-card.selected');
      target?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    });
  }

  function renderLoad() {
    card.classList.remove('menu-home');
    card.append(el('div', { class: 'menu-head' }, [
      el('button', { class: 'btn', text: `← ${t('panel.back')}`, onclick: () => { view = mpHost ? 'mp' : 'home'; render(); } }),
      el('h2', { class: 'menu-h2', text: t(mpHost ? 'net.menu.hostSave' : 'panel.menu.load') }),
    ]));
    card.append(buildSlotList({ slots: ['auto', 'mp', '1', '2', '3'], mode: 'load', parent: wrap, onChange: render, onPick: (slot) => cont(loadGame(slot)) }));
    if (error) card.append(el('div', { class: 'form-error', text: error }));
    card.append(el('div', { class: 'menu-actions' }, el('button', {
      class: 'btn', text: t('panel.menu.import'),
      onclick: () => pickSaveFile().then(cont).catch((e) => { if (e.message !== 'cancel') { error = t(e.message === 'outdated' ? 'panel.import.outdated' : 'panel.import.invalid'); render(); } }),
    })));
  }

  // multiplayer: nickname + colour, host (new game / save) or join with a 6-letter code
  function renderMp() {
    card.classList.remove('menu-home');
    card.append(el('div', { class: 'menu-head' }, [
      el('button', { class: 'btn', text: `← ${t('panel.back')}`, onclick: () => { view = 'home'; render(); } }),
      el('h2', { class: 'menu-h2' }, [el('span', { text: t('net.menu.title') }), el('span', { class: 'beta-tag', text: t('net.beta') })]),
    ]));
    card.append(el('p', { class: 'dim net-beta-note', text: t('net.betaNote') }));
    const prof = loadProfile();
    const name = el('input', { type: 'text', class: 'seed-input net-name-input', maxlength: '16', value: prof.name, placeholder: t('net.menu.namePh'), 'aria-label': t('net.menu.name') });
    const needName = () => { if (name.value.trim()) return true; error = t('net.err.name'); render(); return false; };
    name.oninput = () => saveProfile({ name: name.value, color: loadProfile().color });
    const swatches = el('span', { class: 'net-swatches' }, PLAYER_COLORS.map((c) => el('button', {
      class: `net-swatch${c === prof.color ? ' on' : ''}`, style: { background: c }, 'aria-label': c, type: 'button',
      onclick: () => { saveProfile({ name: name.value, color: c }); render(); },
    })));
    card.append(el('div', { class: 'net-form' }, [
      el('label', { class: 'net-row' }, [el('span', { text: t('net.menu.name') }), name]),
      el('div', { class: 'net-row' }, [el('span', { text: t('net.menu.color') }), swatches]),
    ]));
    const code = el('input', { type: 'text', class: 'seed-input net-code-input', maxlength: '7', value: joinCode, placeholder: 'ABCDEF', 'aria-label': t('net.menu.code'), autocomplete: 'off', spellcheck: 'false' });
    code.oninput = () => { joinCode = code.value.toUpperCase(); code.value = joinCode; };
    const doJoin = () => {
      if (joining || !needName() || !pwaState().online) return;
      if (!cleanCode(joinCode)) { error = t('net.err.bad-code'); render(); return; }
      joining = true; error = ''; render();
      h.onJoin(joinCode).then(() => { joining = false; close(); }).catch((e) => {
        joining = false;
        const k = `net.err.${e && (e.type || e.message)}`;
        error = t(k) !== k ? t(k) : t('net.err.network');
        if (wrap.isConnected) render();
      });
    };
    code.onkeydown = (e) => { if (e.key === 'Enter') doJoin(); };
    card.append(
      el('div', { class: 'net-box' }, [
        el('h3', { text: t('net.menu.host') }),
        el('p', { class: 'dim', text: t('net.menu.hostHint') }),
        el('div', { class: 'menu-actions' }, [
          el('button', { class: 'btn btn-primary', text: t('net.menu.hostNew'), onclick: () => { if (!needName()) return; mpHost = true; view = 'new'; error = ''; render(); } }),
          el('button', { class: 'btn', text: t('net.menu.hostSave'), onclick: () => { if (!needName()) return; mpHost = true; view = 'load'; error = ''; render(); } }),
        ]),
      ]),
      el('div', { class: 'net-box' }, [
        el('h3', { text: t('net.menu.join') }),
        el('p', { class: 'dim', text: t('net.menu.joinHint') }),
        el('div', { class: 'menu-actions' }, [code, el('button', { class: 'btn btn-primary', text: joining ? t('net.menu.joining') : t('net.menu.joinBtn'), disabled: joining ? 'disabled' : undefined, onclick: doJoin })]),
      ]),
    );
    if (!pwaState().online) {
      card.append(el('div', { class: 'form-error', text: t('net.err.offline') }));
      for (const b of card.querySelectorAll('.net-box button')) b.disabled = true;
    }
    if (error) card.append(el('div', { class: 'form-error', text: error }));
    if (!joining) setTimeout(() => (name.value ? code : name).focus?.(), 30);
  }

  function openIosInstall() {
    const m = openModal(wrap, { title: t('ui.pwa.iosTitle') });
    m.body.append(
      el('p', { text: t('ui.pwa.iosText') }),
      el('div', { class: 'row-end' }, el('button', { class: 'btn btn-primary', text: t('panel.close'), onclick: () => m.close() })),
    );
  }

  function render() {
    clear(card);
    if (view === 'new') renderNew();
    else if (view === 'load') renderLoad();
    else if (view === 'mp') renderMp();
    else renderHome();
    renderBanner();
  }

  const offLang = onLangChange(render);
  // online / offline, update downloaded, install prompt: refresh the screens that show them (not the forms)
  const offPwa = onPwaChange(() => { if (view === 'home' || (view === 'mp' && !joining)) render(); });
  let closed = false;
  function close() { closed = true; offLang(); offPwa(); closeAllModals(); wrap.remove(); }
  render();
  /** nothing to lose by reloading the page: title screen, no form, no dialog */
  const idle = () => !closed && view === 'home' && modalCount() === 0;
  return { close, idle };
}
