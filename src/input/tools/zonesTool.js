// Zones tool ('zones'): buy land tiles on maps with zones (src/sim/zones.js). Registered by game.js only when zones
// are in play, so the toolbar shows its button only then (`game.tools.get('zones')`).
// While active: tile grid on the terrain, price labels on the buyable tiles (adjacent to owned land), hovered tile
// highlighted with a tooltip (price, vertical drop available, altitude, stars); click a buyable tile -> confirm ->
// pay. Right click / Esc leaves. Touch: first tap shows the tile, a second tap on the same tile buys.
import * as THREE from 'three';
import { realAlt, dispM } from '../../world/altitude.js';
import { t, onLangChange } from '../../core/i18n.js';
import { el, fmtMoney, fmtMoneyShort } from '../../ui/dom.js';
import { confirmModal, modalCount } from '../../ui/kit.js';
import { uiPx, uiZoom } from '../../ui/uiScale.js';

const _v = new THREE.Vector3();

export class ZonesTool {
  constructor(game) {
    this.game = game;
    this.cursor = 'pointer';
    this._active = false;
    this._labels = new Map(); // tile -> {root, price, sub}
    this._tile = -1;
    this._pendingTouch = -1;
    this._client = { x: 0, y: 0 };
    this._offs = [];
    this._tipKey = '';
  }

  get zones() { return this.game.zones; }

  activate() {
    this._teardown();
    const g = this.game, z = this.zones;
    if (!z?.enabled) { g.tools.activate('select'); return; }
    this._active = true;
    z.setToolActive(true);
    g.zoneOverlay?.setGridVisible(true);
    const root = g.uiRoot || document.body;
    this._layer = el('div', { class: 'zn-layer' });
    this._tip = el('div', { class: 'zn-tip', style: 'display:none' });
    root.append(this._layer, this._tip);
    this._buildBar();
    this._rebuildLabels();
    const refresh = () => { this._rebuildLabels(); this._buildBar(); this._tipKey = ''; this._refreshTip(); };
    this._offs.push(
      g.events.on('zones:changed', refresh),
      g.events.on('money:changed', () => { this._refreshLabelStates(); this._tipKey = ''; this._refreshTip(); }),
      g.events.on('stars:changed', refresh),
      onLangChange(refresh),
    );
  }

  deactivate() { this._teardown(); }
  dispose() { this._teardown(); }

  _teardown() {
    if (!this._active && !this._layer) return;
    this._active = false;
    for (const off of this._offs) off();
    this._offs.length = 0;
    this.zones?.setHover(-1);
    this.zones?.setToolActive(false);
    this.game.zoneOverlay?.setGridVisible(false);
    this._layer?.remove(); this._layer = null;
    this._tip?.remove(); this._tip = null;
    this._bar?.remove(); this._bar = null;
    this._labels.clear();
    this._tile = -1;
    this._pendingTouch = -1;
  }

  // ------------------------------------------------------------------ DOM
  _buildBar() {
    const g = this.game, z = this.zones;
    this._bar?.remove();
    if (!this._active) return;
    let next = Infinity;
    for (let i = 0; i < z.grid * z.grid; i++) if (!z.isOwned(i) && z.isAdjacent(i)) next = Math.min(next, z.price(i));
    const txt = Number.isFinite(next)
      ? t('zones.bar', { owned: z.ownedCount(), total: z.grid * z.grid, price: fmtMoney(next) })
      : t('zones.bar.all', { owned: z.ownedCount() });
    this._bar = el('div', { class: 'zn-bar' }, [
      el('span', { class: 'zn-bar-title', text: t('ui.tool.zones') }),
      el('span', { class: 'zn-bar-info', text: txt }),
      el('button', { class: 'btn', text: t('zones.close'), onclick: (e) => { e.stopPropagation(); g.tools.activate('select'); } }),
    ]);
    (g.uiRoot || document.body).append(this._bar);
  }

  _rebuildLabels() {
    const z = this.zones;
    if (!this._layer) return;
    this._layer.replaceChildren();
    this._labels.clear();
    for (let i = 0; i < z.grid * z.grid; i++) {
      if (z.isOwned(i) || !z.isAdjacent(i)) continue;
      const price = el('b'), sub = el('small');
      const root = el('div', { class: 'zn-label' }, [price, sub]);
      this._layer.append(root);
      this._labels.set(i, { root, price, sub });
    }
    this._refreshLabelStates();
  }

  _refreshLabelStates() {
    const z = this.zones, s = this.game.state;
    for (const [i, L] of this._labels) {
      const inf = z.info(i);
      L.price.textContent = fmtMoneyShort(inf.price);
      L.sub.textContent = inf.stars > (s.stars | 0) ? `${inf.stars}★` : `↕ ${dispM(inf.vert)} m`;
      L.root.classList.toggle('locked', inf.reason === 'stars');
      L.root.classList.toggle('poor', inf.reason === 'money');
      L.root.classList.toggle('hover', i === this._tile);
    }
  }

  _refreshTip() {
    const tip = this._tip, z = this.zones, i = this._tile;
    if (!tip) return;
    if (i < 0) { tip.style.display = 'none'; return; }
    const inf = z.info(i), s = this.game.state;
    const key = `${i}|${inf.reason}|${inf.price}|${s.stars}`;
    if (key !== this._tipKey) {
      this._tipKey = key;
      const alt = (y) => Math.round(realAlt(y));
      const row = (label, value, bad) => el('div', { class: 'zn-row' }, [el('span', { text: label }), el('span', { class: bad ? 'bad' : '', text: value })]);
      const status = inf.owned ? t('zones.status.owned') : inf.adjacent ? t('zones.status.buyable') : t('zones.status.far');
      const rows = [
        el('div', { class: 'zn-title', text: t('zones.tile', { name: inf.name }) }),
        el('div', { class: `zn-status${inf.owned ? ' owned' : ''}`, text: status }),
      ];
      if (!inf.owned) rows.push(row(t('zones.row.price'), fmtMoney(inf.price), inf.reason === 'money'));
      rows.push(row(t('zones.row.vert'), `${dispM(inf.vert)} m`));
      rows.push(row(t('zones.row.alt'), `${alt(inf.minH)} – ${alt(inf.maxH)} m`));
      const sk = inf.snow >= 0.85 ? 'good' : inf.snow >= 0.55 ? 'fair' : inf.snow >= 0.2 ? 'poor' : 'none';
      rows.push(row(t('zones.row.snow'), t(`zones.snow.${sk}`), sk === 'poor' || sk === 'none'));
      if (!inf.owned && inf.stars > 0) rows.push(row(t('zones.row.stars'), `${inf.stars}★`, inf.stars > (s.stars | 0)));
      if (!inf.owned) {
        if (inf.ok) rows.push(el('div', { class: 'zn-hint', text: t('zones.click') }));
        else if (inf.reason && inf.reason !== 'notAdjacent') rows.push(el('div', { class: 'zn-reason', text: t(`zones.reason.${inf.reason}`, { stars: inf.stars }) }));
      }
      tip.replaceChildren(...rows);
      tip.classList.toggle('zn-ok', inf.ok);
    }
    tip.style.display = '';
    const uz = uiZoom(), w = (tip.offsetWidth || 200) * uz, h = (tip.offsetHeight || 100) * uz;   // screen px (GUI scale)
    let x = this._client.x + 20, y = this._client.y + 20;
    if (x + w > window.innerWidth - 8) x = this._client.x - w - 16;
    if (y + h > window.innerHeight - 8) y = this._client.y - h - 16;
    tip.style.left = `${uiPx(Math.max(8, x))}px`;
    tip.style.top = `${uiPx(Math.max(8, y))}px`;
  }

  _setTile(i) {
    if (i === this._tile) return;
    const old = this._labels.get(this._tile);
    if (old) old.root.classList.remove('hover');
    this._tile = i;
    const L = this._labels.get(i);
    if (L) L.root.classList.add('hover');
    this.zones.setHover(i);
    this._tipKey = '';
  }

  // ------------------------------------------------------------------ actions
  _tryBuy(i) {
    const g = this.game, z = this.zones;
    const inf = z.info(i);
    if (inf.owned) { g.events.emit('toast', { text: t('zones.reason.owned'), kind: 'info' }); return; }
    if (!inf.ok) {
      g.events.emit('toast', { text: t(`zones.reason.${inf.reason}`, { stars: inf.stars }), kind: 'bad' });
      g.events.emit('sfx', { name: 'error' });
      return;
    }
    g.events.emit('sfx', { name: 'click' });
    confirmModal(g.uiRoot || document.body, {
      title: t('zones.confirm.title', { name: inf.name }),
      text: t('zones.confirm.text', { price: fmtMoney(inf.price), vert: dispM(inf.vert) }),
      okText: t('zones.confirm.ok'),
      game: g,
      onOk: () => { z.buy(i); },
    });
  }

  // ------------------------------------------------------------------ tool interface
  onPointerMove(hit, ev) {
    if (!this._active) return;
    if (ev) { this._client.x = ev.clientX; this._client.y = ev.clientY; }
    this._setTile(hit ? this.zones.tileAt(hit.x, hit.z) : -1);
    this._refreshTip();
  }

  onPointerDown(hit, ev) {
    if (!this._active) return;
    if (ev && ev.button === 2) { this.game.tools.activate('select'); return; }
    if (!hit || modalCount() > 0) return;
    if (ev) { this._client.x = ev.clientX; this._client.y = ev.clientY; }
    const i = this.zones.tileAt(hit.x, hit.z);
    if (i < 0) return;
    const touch = ev && (ev.pointerType === 'touch' || ev.pointerType === 'pen');
    this._setTile(i);
    this._refreshTip();
    if (touch && this._pendingTouch !== i) { this._pendingTouch = i; return; }
    this._pendingTouch = -1;
    this._tryBuy(i);
  }

  onPointerUp() {}

  onKey(ev) {
    if (!this._active) return false;
    if (ev.key === 'Escape') { this.game.tools.activate('select'); return true; }
    if (ev.key === 'Enter' && !ev.repeat && this._tile >= 0 && modalCount() === 0) { this._pendingTouch = -1; this._tryBuy(this._tile); return true; } // buy the hovered / tapped plot
    return false;
  }

  update() {
    if (!this._active || !this._labels.size) return;
    const g = this.game, cam = g.camera, z = this.zones, terr = g.terrain;
    const rect = g.renderer.domElement.getBoundingClientRect();
    for (const [i, L] of this._labels) {
      const r = z.tileRect(i);
      _v.set(r.cx, terr.heightAt(r.cx, r.cz) + 25, r.cz).project(cam);
      if (_v.z > 1 || _v.z < -1 || Math.abs(_v.x) > 1.1 || Math.abs(_v.y) > 1.1) { if (L.root.style.display !== 'none') L.root.style.display = 'none'; continue; }
      if (L.root.style.display === 'none') L.root.style.display = '';
      const x = rect.left + ((_v.x + 1) / 2) * rect.width, y = rect.top + ((1 - _v.y) / 2) * rect.height;
      L.root.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%)`;
    }
  }
}
