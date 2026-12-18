// "Plan des pistes" window: shows the poster drawn by src/ui/pisteMap.js and lets the player download it (PNG) or
// share it (Web Share API with the file on phones; elsewhere copy the image to the clipboard, else download).
// Opened from the station panel (button) and the season report. Local to each player (nothing to sync in coop).
import { el } from './dom.js';
import { openModal, seg } from './kit.js';
import { t } from '../core/i18n.js';
import { renderPisteMap, pisteMapFileName, pisteMapShareText } from './pisteMap.js';
import { renderPanoMap } from './pisteMapPano.js';
import { dirKey } from './compass.js';
import './pisteMap.css';

/** small folded-map icon (same stroke style as src/ui/icons.js) */
export const MAP_ICON = '<svg class="ico" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6.5l5.5-2.5 7 2.5L21 4v13.5L15.5 20l-7-2.5L3 20z"/><path d="M8.5 4v13.5M15.5 6.5V20"/><path d="M11 12.5l1.6-2.6 1.4 1.6"/></svg>';

/** the button that opens the window (station panel, season report) */
export function pisteMapButton(game, { className = 'btn btn-pmap' } = {}) {
  return el('button', {
    class: className, type: 'button', title: t('pmap.openTip'),
    onclick: () => { game.events?.emit('sfx', { name: 'click' }); openPisteMap(game); },
  }, [el('span', { html: MAP_ICON }), el('span', { text: t('pmap.open') })]);
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: name, style: 'display:none' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/** what the share button can do here: 'share' (Web Share with files), 'copy' (clipboard image) or null */
function shareMode() {
  try {
    const probe = new File([new Uint8Array(1)], 'p.png', { type: 'image/png' });
    if (navigator.canShare && navigator.share && navigator.canShare({ files: [probe] })) return 'share';
  } catch (e) { /* no File constructor / canShare */ }
  if (navigator.clipboard && navigator.clipboard.write && typeof window.ClipboardItem === 'function' && window.isSecureContext) return 'copy';
  return null;
}

/** opens the piste map window (time is held while it is open) */
export function openPisteMap(game, parent = game.ui?.root || document.body) {
  const m = openModal(parent, { game, title: t('pmap.title'), className: 'modal-pmap' });
  let viewId = 'auto', job = 0, blob = null, canvas = null;
  const mode = shareMode();

  const status = el('div', { class: 'pmap-status' }, [el('div', { class: 'pmap-spin' }), el('span', { text: t('pmap.drawing') })]);
  const bar = el('i');
  status.append(el('div', { class: 'pmap-bar' }, bar));
  const view = el('div', { class: 'pmap-view' }, status);
  const hint = el('div', { class: 'hint pmap-hint', text: game.state.pistes.length ? t('pmap.zoomHint') : t('pmap.empty') });
  // viewpoint: panorama from the best side (auto) or from N / E / S / W, or the plan seen from above
  const orient = seg(['auto', 'n', 'e', 's', 'w', 'top'].map((id) => ({ id, label: t(`pmap.view.${id}`) })), 'auto', (id) => { viewId = id; draw(); });
  orient.querySelectorAll('button').forEach((b, i) => { b.title = t(`pmap.viewTip.${['auto', 'n', 'e', 's', 'w', 'top'][i]}`); });
  const viewNote = el('span', { class: 'pmap-note' });
  const dlBtn = el('button', { class: 'btn btn-primary', type: 'button', disabled: true, text: t('pmap.download'), onclick: () => { if (blob) { download(blob, pisteMapFileName(game)); game.events.emit('toast', { text: 'pmap.saved', kind: 'good' }); } } });
  const shBtn = mode && el('button', { class: 'btn', type: 'button', disabled: true, text: t(mode === 'share' ? 'pmap.share' : 'pmap.copy'), onclick: () => share() });
  m.body.append(
    el('div', { class: 'pmap-top' }, [el('span', { class: 'pmap-lab', text: t('pmap.view') }), orient, viewNote]),
    view, hint,
    el('div', { class: 'row-end pmap-actions' }, [shBtn, dlBtn]),
  );

  // zoomed in: drag with the mouse to pan (touch pans natively); a drag is not a click
  let drag = null;
  view.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button === 0 && view.classList.contains('zoomed')) drag = { x: e.clientX, y: e.clientY, sl: view.scrollLeft, st: view.scrollTop, moved: false };
  });
  view.addEventListener('pointermove', (e) => {
    if (!drag || !(e.buttons & 1)) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 5) drag.moved = true;
    view.scrollLeft = drag.sl - dx; view.scrollTop = drag.st - dy;
  });
  // tap / click on the poster: zoom in around that point, again to see it whole
  view.addEventListener('click', (e) => {
    const dragged = drag?.moved;
    drag = null;
    if (!canvas || dragged) return;
    const zoomed = !view.classList.contains('zoomed');
    const r = canvas.getBoundingClientRect();
    const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
    view.classList.toggle('zoomed', zoomed);
    hint.textContent = zoomed ? t('pmap.zoomOut') : t('pmap.zoomHint');
    if (zoomed) {
      const cr = canvas.getBoundingClientRect();
      view.scrollLeft = fx * cr.width - view.clientWidth / 2;
      view.scrollTop = fy * cr.height - view.clientHeight / 2;
    }
  });

  async function share() {
    if (!blob) return;
    const name = pisteMapFileName(game);
    try {
      if (mode === 'share') {
        const file = new File([blob], name, { type: 'image/png' });
        const url = /^https:/.test(location.protocol) ? ` ${location.origin}${location.pathname}` : '';
        await navigator.share({ files: [file], title: t('pmap.title'), text: pisteMapShareText(game) + url });
      } else {
        await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })]);
        game.events.emit('toast', { text: 'pmap.copied', kind: 'good' });
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return; // the player closed the share sheet
      download(blob, name);
      game.events.emit('toast', { text: 'pmap.failed', kind: 'info' });
    }
  }

  async function draw() {
    const my = ++job;
    blob = null;
    dlBtn.disabled = true;
    if (shBtn) shBtn.disabled = true;
    view.classList.remove('zoomed');
    view.classList.add('busy');
    bar.style.width = '0%';
    if (!status.isConnected) view.append(status);
    const o = {
      isCancelled: () => my !== job || !m.root.isConnected,
      onProgress: (f) => { bar.style.width = `${Math.round(f * 100)}%`; },
    };
    let c = null;
    if (viewId === 'top') {
      c = await renderPisteMap(game, o);
      viewNote.textContent = '';
    } else {
      const res = await renderPanoMap(game, { ...o, view: viewId });
      c = res && res.canvas;
      // where the viewer stands (the opposite of where the camera looks)
      if (res) {
        const deg = (Math.atan2(Math.sin(res.yaw), -Math.cos(res.yaw)) * 180) / Math.PI;
        viewNote.textContent = t(`pmap.from.${dirKey(deg)}`);
        // pistes behind the relief: say so, and point to the opposite side (where they face)
        if (res.hiddenN > 0) viewNote.textContent += ` · ${t('pmap.hiddenNote', { n: res.hiddenN, view: t(`pmap.from.${dirKey(deg + 180)}`) })}`;
      }
    }
    if (!c || my !== job) return;
    canvas?.remove();
    canvas = c;
    c.className = 'pmap-canvas';
    view.style.setProperty('--pmap-w', `${c.width}px`); // zoomed: half the poster's pixels (sharp on 2x screens)
    c.setAttribute('role', 'img');
    c.setAttribute('aria-label', t('pmap.title'));
    view.append(c);
    status.remove();
    view.classList.remove('busy');
    // encode once now: the share sheet must open straight from the click (Safari drops the gesture after an await)
    c.toBlob((b) => {
      if (my !== job) return;
      blob = b;
      dlBtn.disabled = !b;
      if (shBtn) shBtn.disabled = !b;
    }, 'image/png');
  }

  const origClose = m.close;
  m.close = () => { job++; canvas = null; origClose(); };
  draw();
  return m;
}
