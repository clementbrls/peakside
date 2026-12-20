// Contextual info panel (right side, bottom sheet on mobile) for the selected piste / lift / building / skier.
// Built once per selection, then refreshed ~4x/s with cached text writes (no DOM rebuild).
import { el, clear, panel, fmtMoney, fmtNumber } from './dom.js';
import { icon } from './icons.js';
import { bar, kv, toggle, fmtAlt, fmtAltRange, fmtWait, fmtKm, fmtMeters, fmtPct, faceSvg, moodColor, cached, clamp01, PISTE_COLORS, DIFF_IDS } from './kit.js';
import { t, hasKey, onLangChange } from '../core/i18n.js';
import { PISTE, LIFTS, BUILDINGS, DECORATIONS, LODGING, PATROL, TIME, INVESTORS, FIT, WALK_LINK_RADIUS, HOME_WALK_RADIUS, QUEUE, CROWD, waitMinutes, buildingUpkeep, staffOf, liftFleetFactor, BUILDING_UPGRADES, buildingCapacity, upgradeUpkeep, PISTE_EXTRAS, liftFlow } from '../config/balance.js';
import { pisteConnection, liftConnection, buildingLinkStatus } from '../entities/networkMarkers.js';
import { dispM } from '../world/altitude.js';
import { pisteExposure } from './compass.js';
import { resortName, setResortName, RESORT_NAME_MAX } from '../core/resort.js';

const REFRESH = 0.25;
const KINDS = new Set(['piste', 'lift', 'building', 'skier', 'patroller', 'decoration']);

export class InfoPanel {
  constructor(game, parent) {
    this.game = game;
    this.sel = null;
    this.view = null;
    this._acc = 0;
    this.p = panel('', { className: 'info-panel', closable: false });
    this.p.header.append(el('button', { class: 'icon-btn panel-close', 'aria-label': t('panel.close'), onclick: () => this.close(), html: '&times;' }));
    this.p.root.hidden = true;
    parent.append(this.p.root);
    const ev = game.events;
    this._offs = [
      ev.on('select', (s) => this.show(s)),
      ev.on('pistes:changed', () => this._changed('piste')),
      ev.on('lifts:changed', () => this._changed('lift')),
      ev.on('buildings:changed', () => this._changed('building')),
      ev.on('decorations:changed', () => this._changed('decoration')),
      onLangChange(() => { if (this.sel) this.show(this.sel, true); }),
    ];
  }

  get isOpen() { return !this.p.root.hidden; }

  /** closes the panel and clears the selection */
  close() { this.hide(); this.game.events.emit('select', null); }

  hide() {
    this.view?.dispose?.();
    this.view = null;
    this.sel = null;
    this.p.root.hidden = true;
    clear(this.p.body);
  }

  _changed(kind) {
    if (!this.sel || this.sel.kind !== kind) return;
    const list = this.game.state[`${kind}s`] || [];
    const rec = list.find((e) => e.id === this.sel.id);
    if (!rec) { this.hide(); this.game.events.emit('select', null); return; }
    if (kind === 'lift' && this.view && this.view.liftType !== rec.type) { this.show(this.sel, true); return; }
    this.view?.update?.();
  }

  show(sel, force = false) {
    if (!sel || !KINDS.has(sel.kind)) { if (this.sel) this.hide(); return; }
    if (!force && this.sel && this.sel.kind === sel.kind && this.sel.id === sel.id) return;
    this.view?.dispose?.();
    clear(this.p.body);
    const g = this.game;
    const builder = { piste: pisteView, lift: liftView, building: buildingView, skier: skierView, patroller: patrollerView, decoration: decorationView }[sel.kind];
    let v = null;
    try { v = builder(g, sel.id, this); } catch (e) { console.error('[infoPanel]', e); }
    if (!v) { this.sel = null; this.p.root.hidden = true; return; }
    this.sel = { kind: sel.kind, id: sel.id };
    this.view = v;
    this.p.setTitle(v.title);
    this.p.body.append(...v.nodes);
    v.update?.();
    this.p.root.hidden = false;
  }

  update(dt) {
    if (!this.sel) return;
    this._acc += dt;
    if (this._acc < REFRESH) return;
    this._acc = 0;
    try {
      if (this.view?.update() === false) { this.hide(); this.game.events.emit('select', null); }
    } catch (e) { console.error('[infoPanel] update', e); }
  }

  dispose() {
    for (const off of this._offs) off();
    this.view?.dispose?.();
    this.p.root.remove();
  }
}

// ------------------------------------------------------------------ shared widgets
function badge(text, cls = '', color) {
  const b = el('span', { class: `badge ${cls}`, text });
  if (color) b.style.setProperty('--badge', color);
  return b;
}

function notice(kind) {
  const n = el('div', { class: `notice notice-${kind}` });
  n.hidden = true;
  n.setText = cached(n);
  return n;
}

/** toggle row bound to a getter; `set(v)` is called on user change */
function switchRow(label, get, set, sub) {
  const sw = toggle(get(), (v) => { set(v); }, label);
  const subEl = sub ? el('div', { class: 'sw-sub' }) : null;
  const subSet = subEl ? cached(subEl) : null;
  const root = el('div', { class: 'sw-row' }, [sw, subEl]);
  return {
    root,
    sync() { const v = !!get(); if (sw.input.checked !== v) sw.input.checked = v; },
    setSub(txt) { subSet?.(txt); },
  };
}

/** two-step destructive button */
function deleteButton(label, hint, onConfirm) {
  let timer = 0, armed = false;
  const b = el('button', { class: 'btn btn-danger-soft wide', html: `${icon('demolish', 16)}<span>${label}</span>` });
  const txt = b.querySelector('span');
  const reset = () => { armed = false; b.classList.remove('armed'); txt.textContent = label; };
  b.onclick = () => {
    if (!armed) {
      armed = true; b.classList.add('armed'); txt.textContent = t('panel.confirmQ', { hint });
      timer = setTimeout(reset, 3500);
    } else { clearTimeout(timer); reset(); onConfirm(); }
  };
  b.dispose = () => clearTimeout(timer);
  return b;
}

function kvs(list) { return el('div', { class: 'kvs' }, list.map((k) => k.root)); }

function itemName(type) { return t(`ui.item.${type}`); }

function findIn(g, list, id) { return (g.state[list] || []).find((e) => e.id === id) || null; }

function removeEntity(g, sys, id) {
  const ok = sys && typeof sys.remove === 'function' ? sys.remove(id) : false;
  // the entity systems emit the demolish sfx + toast themselves
  if (ok === false) { g.events.emit('sfx', { name: 'error' }); return; }
  g.events.emit('select', null);
}

// ------------------------------------------------------------------ piste
function pisteView(g, id) {
  const p = findIn(g, 'pistes', id);
  if (!p) return null;
  const rtOf = () => g.pistes?.getRuntime?.(id) || null;

  const nameInput = el('input', { class: 'name-input', type: 'text', maxlength: 30, value: p.name || '', 'aria-label': t('panel.name') });
  const commitName = () => {
    const v = nameInput.value.trim();
    if (!v || v === p.name) { nameInput.value = p.name || ''; return; }
    g.pistes?.update?.(id, { name: v });
    if (p.name !== v) p.name = v;
  };
  nameInput.addEventListener('change', commitName);
  nameInput.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') nameInput.blur(); });

  const diffBadge = badge('');
  const statusBadge = badge('');
  const warn = notice('warn');
  // connections (same rule as the graph: sim/graph.js findLink), recomputed when the network changes
  const connState = el('div', { class: 'pc-state pc-ok' });
  const connStart = el('div', { class: 'pc-line' }), connEnd = el('div', { class: 'pc-line' });
  const conn = el('div', { class: 'pc-links' }, [connState, connStart, connEnd]);
  let connKey = '', connInfo = null;
  const connection = () => {
    const rt = rtOf();
    const key = `${g.graph?.version ?? 0}|${g.state.lifts.length}|${g.state.pistes.length}|${rt?.length ?? 0}`;
    if (key !== connKey) { connKey = key; connInfo = pisteConnection(g, id); }
    return connInfo;
  };
  const kLen = kv(t('panel.piste.length')), kWidth = kv(t('panel.piste.width')), kArea = kv(t('panel.piste.area'));
  const kAlt = kv(t('building.tip.altitude')); // top -> bottom (vertical drop)
  const kSnow = kv(t('panel.piste.snow')), kPass = kv(t('panel.piste.passes'));
  // crowding (CROWD, skiers.js pisteCrowd): quiet / busy / crowded + skiers on it now; hint to widen when crowded today
  const kCrowd = kv(t('panel.piste.crowd'));
  const crowdHint = el('div', { class: 'hint' });
  crowdHint.hidden = true;
  const kExpo = kv(t('panel.piste.exposure')); // the side its slopes face: north keeps the snow, south loses it
  let expoOf = null;
  const qBar = bar({ className: 'quality' });
  const qVal = el('span', { class: 'q-val' });
  const qSet = cached(qVal);
  const quality = el('div', { class: 'quality-row' }, [el('span', { class: 'kv-lab', text: t('panel.piste.quality') }), qBar.root, qVal]);
  const snowBar = bar({ className: 'snowbar' });
  const snowHint = el('div', { class: 'hint' }); // snow by altitude: the bottom of the piste decides
  snowHint.hidden = true;

  const sOpen = switchRow(t('panel.piste.open'), () => p.open !== false, (v) => { g.pistes?.update?.(id, { open: v }); if ((p.open !== false) !== v) p.open = v; });
  const sGroom = switchRow(t('panel.piste.groom'), () => p.groom !== false, (v) => { g.pistes?.update?.(id, { groom: v }); if ((p.groom !== false) !== v) p.groom = v; }, true);
  const installed = () => !!p.snowmaking || !!p.snowmakingPaid || !!p.snowmakingInstalled;
  const sSnow = switchRow(t('panel.piste.snowmaking'), () => !!p.snowmaking, (v) => { g.pistes?.update?.(id, { snowmaking: v }); }, true);
  // snow fences (PISTE_EXTRAS): hold the snow of a thin / low / sunny piste
  const sFence = switchRow(t('fence.label'), () => !!p.snowFences, (v) => { g.pistes?.update?.(id, { snowFences: v }); }, true);
  // ski patrol prevention: safety line (risk now + main cause, injuries today) and safety nets
  const sNets = switchRow(t('patrol.piste.nets'), () => !!p.safetyNets, (v) => { g.pistes?.update?.(id, { safetyNets: v }); }, true);
  const kSafety = kv(t('patrol.piste.safety')), kInjured = kv(t('patrol.piste.injuredToday'));
  const safetyHint = el('div', { class: 'hint' });

  // width: slider shows the extra cost live and applies on release (pistes.update with the cost delta; no refund if narrower)
  const wLabel = el('div', { class: 'kv-lab' });
  const wInfo = el('div', { class: 'sw-sub' });
  const wSlider = el('input', { type: 'range', min: String(PISTE.WIDTH_MIN), max: String(PISTE.WIDTH_MAX), step: '1', value: String(p.width || PISTE.WIDTH_DEFAULT), style: { width: '100%', accentColor: 'var(--accent)' } });
  let wDrag = false;
  const wPreview = () => {
    const w = Number(wSlider.value);
    wLabel.textContent = `${t('panel.piste.widthSet')} : ${dispM(w)} m`;
    if (w === Math.round(p.width || 0)) { wInfo.textContent = ''; return null; }
    const res = g.pistes?.previewEdit?.(id, p.points, w);
    if (!res) return null;
    wInfo.style.color = res.valid ? '' : 'var(--bad)';
    wInfo.textContent = res.valid ? t('panel.piste.widthCost', { cost: fmtMoney(res.cost) }) : t(res.reason || 'piste.invalid.unknown', res.reasonParams || undefined);
    return res;
  };
  wSlider.addEventListener('pointerdown', () => { wDrag = true; });
  wSlider.addEventListener('input', () => { wDrag = true; wPreview(); });
  wSlider.addEventListener('change', () => {
    wDrag = false;
    const w = Number(wSlider.value);
    if (w !== Math.round(p.width || 0)) {
      const ok = g.pistes?.update?.(id, { width: w });
      if (!ok) wSlider.value = String(Math.round(p.width || PISTE.WIDTH_DEFAULT));
    }
    wPreview();
    wSlider.blur();
  });
  const widthRow = el('div', { class: 'field' }, [wLabel, wSlider, wInfo]);

  const editBtn = el('button', { class: 'btn wide', html: `${icon('piste', 16)}<span>${t('panel.piste.edit')}</span>`, onclick: () => g.tools?.activate?.('piste', { editId: id }) });
  const del = deleteButton(t('panel.delete'), t('panel.piste.refund'), () => removeEntity(g, g.pistes, id));

  const nodes = [
    el('div', { class: 'field' }, nameInput),
    el('div', { class: 'badges' }, [diffBadge, statusBadge]),
    warn,
    conn,
    kvs([kAlt, kLen, kWidth, kArea]),
    kvs([kCrowd]), crowdHint,
    widthRow,
    quality,
    kvs([kSnow, kExpo]), snowBar.root, snowHint,
    kvs([kPass, kSafety, kInjured]), safetyHint,
    el('div', { class: 'sw-list' }, [sOpen.root, sGroom.root, sSnow.root, sFence.root, sNets.root]),
    el('div', { class: 'btn-col' }, [editBtn, del]),
  ];

  const setDiff = cached(diffBadge), setStatus = cached(statusBadge);
  return {
    title: t('panel.piste.title'),
    nodes,
    dispose() { del.dispose(); },
    update() {
      if (!findIn(g, 'pistes', id)) return false;
      const rt = rtOf();
      const d = Math.max(0, Math.min(3, (rt?.difficulty ?? 0) | 0));
      setDiff(t(`panel.diff.${DIFF_IDS[d]}`));
      diffBadge.style.setProperty('--badge', g.pistes?.difficultyColor?.(d) || PISTE_COLORS[d]);
      const length = rt?.length ?? 0;
      const area = rt?.area > 0 ? rt.area : length * (p.width || PISTE.WIDTH_DEFAULT);
      kLen.set(fmtMeters(length));
      const P = rt?.polyline;
      if (P && P.length >= 6) {
        let lo = Infinity, hi = -Infinity;
        for (let i = 1; i < P.length; i += 3) { if (P[i] < lo) lo = P[i]; if (P[i] > hi) hi = P[i]; }
        kAlt.set(`${fmtAltRange(hi, lo)} (−${dispM(hi - lo)} m)`);
      } else kAlt.set('—');
      kWidth.set(`${dispM(p.width || 0)} m`);
      if (!wDrag && document.activeElement !== wSlider) { wSlider.value = String(Math.round(p.width || PISTE.WIDTH_DEFAULT)); wPreview(); }
      kArea.set(`${fmtNumber(Math.round(area))} m²`);
      const q = clamp01(p.quality ?? 1);
      qBar.set(q, q > 0.66 ? '#7cc9a0' : q > 0.33 ? '#f0c060' : '#ee8c8a');
      qSet(fmtPct(q));
      // snow by altitude: p.snowDepth = at the lowest point (decides quality / closing), p.snowTop = at the top
      const depth = p.snowDepth ?? 0;
      const top = p.snowTop ?? depth;
      kSnow.set(Math.round(top) - Math.round(depth) >= 3
        ? t('panel.piste.snowTopBottom', { top: Math.round(top), bottom: Math.round(depth) })
        : `${Math.round(depth)} cm`);
      const hintKey = depth < PISTE.POOR_BELOW_CM ? (p.snowmaking ? 'panel.piste.snowLowMaking' : 'panel.piste.snowLow') : null;
      snowHint.hidden = !hintKey;
      if (hintKey) {
        const txt = t(hintKey, { cm: PISTE.POOR_BELOW_CM, temp: PISTE.SNOWMAKING_MAX_TEMP });
        if (snowHint.textContent !== txt) snowHint.textContent = txt;
      }
      snowBar.set(depth / 100, depth < PISTE.CLOSE_BELOW_CM ? '#ee8c8a' : depth < PISTE.POOR_BELOW_CM ? '#f0c060' : '#9fc4ff');
      kPass.set(fmtNumber(g.pistes?.passesToday?.(p.id) ?? 0));
      {
        const cr = g.skiers?.pisteCrowd?.(p.id);
        const lv = cr ? cr.level : 0;
        const key = lv >= 1 ? 'crowded' : lv >= CROWD.BUSY ? 'busy' : 'quiet';
        kCrowd.set(t('panel.piste.crowdNow', { level: t(`panel.piste.crowd.${key}`), n: fmtNumber(Math.round(cr ? cr.people : 0)) }));
        kCrowd.val.style.color = key === 'crowded' ? 'var(--bad)' : key === 'busy' ? 'var(--warn)' : '';
        crowdHint.hidden = !(cr && Math.max(lv, cr.dayMax) >= 1);
        if (!crowdHint.hidden && !crowdHint.textContent) crowdHint.textContent = t('panel.piste.crowdHint');
      }
      if (P !== expoOf) { // the polyline changes only when the piste is redrawn
        expoOf = P;
        const ex = pisteExposure(g.terrain, P);
        kExpo.set(ex ? t(`panel.piste.exposure.${ex.side}`, { dir: t(`ui.dir.${ex.key}`) }) : t('panel.piste.exposure.flat'));
      }

      // status + connections ("Connected ✓" / "Unreachable: …" / "Dead end: …" with the fix)
      const c = connection();
      const setLine = (node, st) => {
        const txt = st ? st.text : '';
        if (node.textContent !== txt) node.textContent = txt;
        node.className = `pc-line pc-${st ? st.level : 'ok'}`;
        node.hidden = !st || st.level === 'ok';   // only the problems are listed
      };
      setLine(connStart, c.start); setLine(connEnd, c.end);
      connState.hidden = true;   // "Linked ✓" is implied when nothing is listed
      conn.hidden = connStart.hidden && connEnd.hidden;
      let key = 'open', cls = 'good';
      if (p.autoClosed) { key = 'autoClosed'; cls = 'bad'; }
      else if (p.open === false) { key = 'closed'; cls = 'warn'; }
      else if (!c.reachable) { key = 'notConnected'; cls = 'warn'; }
      else if (!c.returns) { key = 'deadEnd'; cls = 'bad'; }
      setStatus(t(`panel.status.${key}`));
      statusBadge.className = `badge status-${cls}`;
      // the connection problem is shown even when the piste is closed (it is what the player has to fix)
      const problem = !c.reachable ? 'panel.piste.unreachable' : !c.returns ? 'panel.piste.deadEnd' : null;
      warn.hidden = key !== 'autoClosed' && !problem;
      if (!warn.hidden) {
        const fix = c.fixKey ? ` ${t(c.fixKey, { r: dispM(WALK_LINK_RADIUS), home: dispM(HOME_WALK_RADIUS) })}` : '';
        warn.setText(key === 'autoClosed' ? t('panel.piste.autoClosedHint') : `${t(problem)}${fix}`);
      }

      sOpen.sync(); sGroom.sync(); sSnow.sync(); sFence.sync(); sNets.sync();
      {
        const unlocked = g.skiers?.patrolUnlocked?.() !== false;
        kSafety.root.hidden = kInjured.root.hidden = sNets.root.hidden = !unlocked;
        if (!unlocked) safetyHint.hidden = true;
        const sf = pisteSafety(g, p);
        kSafety.set(t(`patrol.piste.level.${sf.level}`));
        kSafety.val.style.color = sf.level === 'risky' ? 'var(--bad)' : sf.level === 'average' ? 'var(--warn)' : 'var(--good)';
        const inj = g.state.stats.today.patrol?.byPiste?.[id] || 0;
        kInjured.set(fmtNumber(inj));
        const hint = sf.cause ? t(`patrol.piste.cause.${sf.cause}`) : '';
        if (safetyHint.textContent !== hint) safetyHint.textContent = hint;
        safetyHint.hidden = !hint || !unlocked;
        sNets.setSub(p.safetyNetsPaid
          ? t('panel.piste.perNight', { cost: fmtMoney(length * PATROL.NETS_UPKEEP_PER_M) })
          : t('patrol.piste.netsCost', { cost: fmtMoney(PATROL.NETS_COST_PER_M * length), run: fmtMoney(length * PATROL.NETS_UPKEEP_PER_M) }));
      }
      const groomCost = area * PISTE.GROOM_COST_PER_M2;
      sGroom.setSub(t('panel.piste.perNight', { cost: fmtMoney(groomCost) }));
      const run = area * PISTE.SNOWMAKING_RUN_COST_PER_M2;
      const guns = p.snowmaking && g.snowGuns ? g.snowGuns.countFor(id) : 0;
      sSnow.setSub(installed()
        ? t('panel.piste.perNight', { cost: fmtMoney(run) }) + (guns > 0 ? ` · ${t('piste.info.snowGuns', { n: guns })}` : '')
        : t('panel.piste.installCost', { cost: fmtMoney(PISTE.SNOWMAKING_COST_PER_M * length), run: fmtMoney(run) }));
      const fRun = length * PISTE_EXTRAS.FENCE_UPKEEP_PER_M;
      sFence.setSub(p.snowFencesPaid
        ? t('panel.piste.perNight', { cost: fmtMoney(fRun) }) + ` · ${t('fence.effect', { save: Math.round(PISTE_EXTRAS.FENCE_SAVE * 100), catch: Math.round(PISTE_EXTRAS.FENCE_CATCH * 100) })}`
        : t('fence.cost', { cost: fmtMoney(PISTE_EXTRAS.FENCE_COST_PER_M * length), run: fmtMoney(fRun), save: Math.round(PISTE_EXTRAS.FENCE_SAVE * 100), catch: Math.round(PISTE_EXTRAS.FENCE_CATCH * 100) }));
      if (document.activeElement !== nameInput && nameInput.value !== (p.name || '')) nameInput.value = p.name || '';
      return true;
    },
  };
}

/**
 * Safety of a piste for the info panel: risk factor of the piste (snow, grooming, nets, storm, crowding: skiers.js)
 * times the share of skiers it is too hard for (beginners on a red...). level good / average / risky, main cause.
 */
function pisteSafety(g, p) {
  const rt = g.pistes?.getRuntime?.(p.id);
  const risk = g.skiers?.pisteRisk?.(p.id) ?? 1;
  const d = rt ? rt.difficulty | 0 : 0;
  // levels for whom this difficulty is too hard (FIT < 0): beginners on blue+, etc.
  let tooHard = 0;
  for (let l = 0; l < 4; l++) if (FIT[l] && FIT[l][d] < 0) tooHard++;
  const total = risk * (1 + (PATROL.RISK_MISMATCH - 1) * tooHard * 0.15);
  const level = total < 1.3 ? 'good' : total < 2.2 ? 'average' : 'risky';
  let cause = null;
  if (level !== 'good') {
    const q = p.quality == null ? 1 : p.quality;
    if (q < 0.6) cause = 'snow';
    else if (p.groom === false) cause = 'groom';
    else if (tooHard >= 2) cause = 'hard';
    else if (g.weather?.isStorm?.()) cause = 'storm';
    else cause = 'crowd';
  }
  return { level, cause, risk: total };
}

// ------------------------------------------------------------------ lift
function liftView(g, id) {
  const l = findIn(g, 'lifts', id);
  if (!l) return null;
  const def = LIFTS[l.type] || {};
  const nameInput = el('input', { class: 'name-input', type: 'text', maxlength: 30, value: l.name || '', 'aria-label': t('panel.name') });
  nameInput.addEventListener('change', () => {
    const v = nameInput.value.trim();
    if (!v) { nameInput.value = l.name || ''; return; }
    g.lifts?.update?.(id, { name: v });
    if (l.name !== v) l.name = v;
  });
  nameInput.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') nameInput.blur(); });

  const statusBadge = badge('');
  const warn = notice('warn');
  const kLen = kv(t('panel.lift.length')), kRise = kv(t('panel.lift.rise')), kThr = kv(t('panel.lift.throughput'));
  const kAlt = kv(t('building.tip.altitude')); // bottom -> top station
  const kQueue = kv(t('panel.lift.queue')), kWait = kv(t('panel.lift.wait'));
  const kDown = kv(t('panel.lift.ridesDown')); // rides DOWN (LIFTS[type].download): a "valley lift" when a low piste lacks snow
  kDown.root.hidden = true;
  const kShare = kv(t('panel.lift.rideShare')), kRides = kv(t('panel.lift.rides')), kAvg = kv(t('panel.lift.avgWait')), kUp = kv(t('panel.lift.upkeep'));
  const sOpen = switchRow(t('panel.lift.open'), () => l.open !== false, (v) => { g.lifts?.update?.(id, { open: v }); if ((l.open !== false) !== v) l.open = v; });
  const del = deleteButton(t('panel.delete'), t('panel.lift.refund'), () => removeEntity(g, g.lifts, id));
  const setStatus = cached(statusBadge);
  const throughput = Math.round(liftFlow(l.type) * 60);
  // connections of both stations (same rule as pistes)
  const lcBottom = el('div', { class: 'pc-line' }), lcTop = el('div', { class: 'pc-line' }), lcFix = el('div', { class: 'pc-line pc-warn' });
  const lconn = el('div', { class: 'pc-links' }, [lcBottom, lcTop, lcFix]);
  let lcKey = '', lcInfo = null;

  // ---- upgrade in place / move stations
  const upBox = el('div', { class: 'upgrade-list', style: { display: 'none', flexDirection: 'column', gap: '6px' } });
  // Buttons are built once per set of options and then only updated in place (text / disabled look): the money changes
  // many times a second, and a node replaced between pointerdown and click loses the click.
  let upSig = '', upRows = [];
  const renderUpgrades = () => {
    const opts = g.lifts?.upgradeOptions?.(id) || [];
    const sig = opts.map((o) => o.type).join('|');
    if (sig !== upSig) {
      upSig = sig;
      clear(upBox);
      upBox.append(el('div', { class: 'sw-sub', text: t('panel.lift.upgradeHint') }));
      upRows = opts.map((o) => {
        const nameN = el('span', { style: { fontWeight: '800' }, text: t(`ui.item.${o.type}`) });
        const subN = el('span', { class: 'sw-sub', style: { fontWeight: '600' } });
        const priceN = el('span', { style: { fontWeight: '800' } });
        const b = el('button', { class: 'btn wide', type: 'button', style: { justifyContent: 'space-between', display: 'flex', gap: '8px', textAlign: 'left' } }, [
          el('span', { style: { display: 'flex', flexDirection: 'column' } }, [nameN, subN]),
          priceN,
        ]);
        b.dataset.type = o.type;
        b.onclick = () => {
          const cur = (g.lifts?.upgradeOptions?.(id) || []).find((x) => x.type === o.type) || o;
          if (cur.locked) { g.events.emit('toast', { text: t('ui.requiresStars', { n: cur.stars }), kind: 'bad' }); g.events.emit('sfx', { name: 'error' }); return; }
          if (!cur.valid) { g.events.emit('toast', { text: cur.reason, kind: 'bad' }); g.events.emit('sfx', { name: 'error' }); return; }
          g.lifts.upgrade(id, o.type);
        };
        upBox.append(b);
        return { type: o.type, b, subSet: cached(subN), priceSet: cached(priceN), op: '' };
      });
    }
    for (const row of upRows) {
      const o = opts.find((x) => x.type === row.type);
      if (!o) continue;
      const disabled = o.locked || !o.valid || !o.affordable;
      const sub = o.locked ? `${o.stars}\u2605 ${t('panel.lift.upgradeLocked')}` : !o.valid ? o.reason : !o.affordable ? t('lift.reason.cantAfford') : `${Math.round(liftFlow(o.type) * 60)} / min`;
      row.subSet(sub);
      row.priceSet(o.locked ? `\u2605${o.stars}` : fmtMoney(o.cost));
      const op = disabled ? '0.5' : '1';
      if (row.op !== op) { row.op = op; row.b.style.opacity = op; }
    }
  };
  let upOpen = false;
  const upBtn = el('button', { class: 'btn wide', type: 'button', html: `${icon('lift', 16)}<span>${t('panel.lift.upgrade')}</span>`, onclick: () => {
    upOpen = !upOpen;
    upBox.style.display = upOpen ? 'flex' : 'none';
    if (upOpen) renderUpgrades();
  } });
  if (!(g.lifts?.upgradeOptions?.(id)?.length > 0)) upBtn.style.display = 'none';
  const moveBtn = el('button', { class: 'btn wide', type: 'button', html: `${icon('select', 16)}<span>${t('panel.lift.move')}</span>`, onclick: () => g.tools?.activate?.('lift', { editId: id }) });
  const offUp = [g.events.on('money:changed', () => { if (upOpen) renderUpgrades(); }), g.events.on('stars:changed', () => { if (upOpen) renderUpgrades(); })];

  // ---- lift model: role / importance / who it is for / per ride (null-safe: hidden until graph.liftValue exists)
  const roleBadge = badge('');
  const roleSet = cached(roleBadge);
  const impLab = el('span', { class: 'prow-lab', text: t('panel.lift.importance.title') });
  const impVal = el('b', { class: 'prow-val' });
  const impBar = bar({ className: 'thin' });
  const impTxt = el('div', { class: 'sw-sub' });
  const impTxtSet = cached(impTxt), impValSet = cached(impVal);
  const forLab = el('span', { class: 'kv-lab', text: t('panel.lift.forWhom') });
  const dots = DIFF_IDS.map((id, i) => el('span', { class: 'lv-dot', style: { '--c': PISTE_COLORS[i] } }));
  const forRow = el('div', { class: 'lv-for' }, [forLab, el('span', { class: 'lv-dots' }, dots)]);
  const perRide = el('div', { class: 'sw-sub' });
  const perRideSet = cached(perRide);
  const roleBox = el('div', { class: 'lv-role' }, [
    el('div', { class: 'sec-title', text: t('panel.lift.role') }),
    el('div', { class: 'badges' }, roleBadge),
    el('div', { class: 'prow' }, [el('div', { class: 'prow-top' }, [impLab, impVal]), impBar.root]),
    impTxt, forRow, perRide,
  ]);
  roleBox.hidden = true;
  const dotTitles = ['', '', '', ''];
  // ---- waits: hourly mini-histogram, turned away, rides by level
  const hBars = Array.from({ length: 9 }, () => el('i', { class: 'lv-hbar' }));
  const hist = el('div', { class: 'lv-hist' }, [
    el('div', { class: 'kv-lab', text: t('panel.lift.waitByHour') }),
    el('div', { class: 'lv-hbars' }, hBars),
    el('div', { class: 'lv-hax' }, [el('span', { text: '8h' }), el('span', { text: '12h' }), el('span', { text: '16h' })]),
  ]);
  hist.hidden = true;
  const kBalks = kv(t('panel.lift.balks'));
  kBalks.root.hidden = true;
  const lvlSegs = DIFF_IDS.map((id, i) => el('i', { style: { background: PISTE_COLORS[i] } }));
  const lvlBar = el('div', { class: 'lv-lvl' }, lvlSegs);
  lvlBar.hidden = true;
  let histSig = '', lvlSig = '';

  const liftName = (lid) => (findIn(g, 'lifts', lid)?.name) || '';
  const firstBit = (m) => { for (let i = 0; i < 31; i++) if (m & (1 << i)) return i; return -1; };
  function updateModel(rt) {
    const val = g.graph?.liftValue?.(id) || null;
    roleBox.hidden = !val;
    if (val) {
      let roleTxt = '';
      const role = val.role || 'loop';
      if (role === 'link') roleTxt = t('panel.lift.role.link', { sector: g.graph.sectorName?.(val.roleTarget ?? val.baseTop) || '' });
      else if (role === 'return') roleTxt = t('panel.lift.role.return', { village: g.graph.homeName?.(firstBit(val.returnFor || 0)) || '' });
      else roleTxt = t(`panel.lift.role.${role}`);
      roleSet(roleTxt);
      const share = clamp01(val.unlockShare);
      impBar.set(share, share >= 0.25 ? '#e8a23a' : '#7fa3ff');
      impValSet(fmtPct(share));
      const alt = (val.alts || []).map(liftName).find((n) => n);
      let txt = '';
      if ((val.unlockLen || 0) >= 30) txt = t('panel.lift.importance', { km: fmtKm(val.unlockLen / 1000), pct: Math.round(share * 100) });
      else txt = t('panel.lift.importance.low');
      if (alt) txt += ` · ${t('panel.lift.alternative', { name: alt })}`;
      impTxtSet(txt);
      let best = 0, bestN = 0;
      for (let i = 0; i < 4; i++) {
        const on = (val.vSki?.[i] || 0) > 0, trap = !!val.trap?.[i];
        const d = dots[i];
        d.classList.toggle('on', on);
        d.classList.toggle('trap', trap);
        const ttl = trap ? t('panel.lift.trap', { diff: t(`skier.diff.${i}`) }) : t(`panel.diff.${DIFF_IDS[i]}`);
        if (ttl !== dotTitles[i]) { dotTitles[i] = ttl; d.title = ttl; }
        if ((val.vSki?.[i] || 0) > best) { best = val.vSki[i]; bestN = val.nVar?.[i] || 0; }
      }
      perRide.hidden = best <= 0;
      perRideSet(t('panel.lift.perRide', { m: dispM(best), n: bestN }));
    }
    // hourly waits (8h..16h), coloured by the label thresholds
    const hw = rt?.hourWait, hn = rt?.hourN;
    hist.hidden = !hw;
    if (hw) {
      const cur = Math.floor((g.state.time?.minutes ?? 0) / 60) - 8;
      let sig = String(cur);
      for (let i = 0; i < 9; i++) sig += `|${hn && hn[i] > 0 ? Math.round(hw[i]) : -1}`;
      if (sig !== histSig) {
        histSig = sig;
        const top = QUEUE.ORANGE * 1.5;
        for (let i = 0; i < 9; i++) {
          const has = hn ? hn[i] > 0 : hw[i] > 0, w = hw[i] || 0, b = hBars[i];
          b.style.height = has ? `${Math.max(8, Math.min(100, (w / top) * 100))}%` : '5%';
          b.style.background = !has ? 'rgba(120,135,180,.25)' : w < QUEUE.GREEN ? '#3f9a68' : w < QUEUE.ORANGE ? '#d98a1f' : '#d94c4a';
          b.classList.toggle('now', i === cur);
          b.title = `${8 + i}h : ${has ? fmtWait(w) : '—'}`;
        }
      }
    }
    // turned away today + rides by skier level
    const balks = rt?.balks;
    kBalks.root.hidden = balks === undefined;
    if (balks !== undefined) kBalks.set(fmtNumber(balks));
    const rl = rt?.ridesByLevel;
    lvlBar.hidden = !rl;
    if (rl) {
      const tot = rl[0] + rl[1] + rl[2] + rl[3];
      const sig = `${rl[0]}|${rl[1]}|${rl[2]}|${rl[3]}`;
      lvlBar.hidden = tot <= 0;
      if (sig !== lvlSig) {
        lvlSig = sig;
        for (let i = 0; i < 4; i++) {
          lvlSegs[i].style.flex = String(rl[i]);
          lvlSegs[i].title = `${t(`panel.diff.${DIFF_IDS[i]}`)} : ${rl[i]}`;
        }
      }
    }
  }

  return {
    title: t(`ui.item.${l.type}`),
    nodes: [
      el('div', { class: 'field' }, nameInput),
      el('div', { class: 'badges' }, statusBadge),
      warn,
      roleBox,
      lconn,
      kvs([kAlt, kLen, kRise, kThr]),
      kvs([kQueue, kWait, kRides, kShare, kDown, kAvg, kBalks, kUp]),
      hist, lvlBar,
      el('div', { class: 'sw-list' }, sOpen.root),
      el('div', { class: 'btn-col' }, [upBtn, upBox, moveBtn, del]),
    ],
    liftType: l.type,
    dispose() { del.dispose(); for (const off of offUp) off(); },
    update() {
      if (!findIn(g, 'lifts', id)) return false;
      const rt = g.lifts?.getRuntime?.(id);
      const length = rt?.length ?? Math.hypot((l.b?.x ?? 0) - (l.a?.x ?? 0), (l.b?.z ?? 0) - (l.a?.z ?? 0));
      const rise = rt && rt.by !== undefined && rt.ay !== undefined ? rt.by - rt.ay : 0;
      kLen.set(fmtMeters(length));
      kRise.set(`${Math.round(rise)} m`);
      if (rt && rt.ay !== undefined && rt.by !== undefined) kAlt.set(fmtAltRange(rt.ay, rt.by));
      else if (l.a && l.b && g.terrain) kAlt.set(fmtAltRange(g.terrain.heightAt(l.a.x, l.a.z), g.terrain.heightAt(l.b.x, l.b.z)));
      kThr.set(`${throughput} / min`);
      const q = g.lifts?.queueLength?.(id) ?? rt?.queue?.length ?? 0;
      kQueue.set(`${q}`);
      kWait.set(fmtWait(g.lifts?.estimatedWait?.(id) ?? 0));
      kRides.set(fmtNumber(rt?.ridesToday ?? 0));
      let allRides = 0;
      for (const o of g.state.lifts) allRides += g.lifts?.getRuntime?.(o.id)?.ridesToday ?? 0;
      kShare.set(allRides > 0 ? fmtPct((rt?.ridesToday ?? 0) / allRides) : '—');
      kDown.root.hidden = !(rt?.ridesDown > 0);
      if (rt?.ridesDown > 0) kDown.set(fmtNumber(rt.ridesDown));
      kAvg.set(rt?.waitCount > 0 ? fmtWait(rt.waitSum / rt.waitCount) : '—');
      updateModel(rt);
      // by length (balance.liftUpkeep), closed share, economies of scale: as the night charges it (economy.liftUpkeepOf)
      kUp.set(`${fmtMoney(g.economy?.liftUpkeepOf ? g.economy.liftUpkeepOf(l) : (def.upkeep || 0) * (l.open === false ? 0.4 : 1) * liftFleetFactor(g.state.lifts.length))} / ${t('panel.day')}`);
      const wind = !!(g.weather?.windClosed?.(l.type));
      let key = 'open', cls = 'good';
      if (wind) { key = 'wind'; cls = 'bad'; }
      else if (l.open === false) { key = 'closed'; cls = 'warn'; }
      setStatus(t(`panel.status.${key}`));
      statusBadge.className = `badge status-${cls}`;
      warn.hidden = !wind;
      if (wind) warn.setText(t('weather.windClosed'));
      const ck = `${g.graph?.version ?? 0}|${g.state.lifts.length}|${g.state.pistes.length}`;
      if (ck !== lcKey) { lcKey = ck; lcInfo = liftConnection(g, id); }
      const setL = (node, st) => { const txt = st ? st.text : ''; if (node.textContent !== txt) node.textContent = txt; node.className = `pc-line pc-${st ? st.level : 'ok'}`; node.hidden = !st; };
      setL(lcBottom, lcInfo.bottom); setL(lcTop, lcInfo.top);
      const fix = lcInfo.fixKey ? t(lcInfo.fixKey, { r: dispM(WALK_LINK_RADIUS), home: dispM(HOME_WALK_RADIUS) }) : '';
      if (lcFix.textContent !== fix) lcFix.textContent = fix;
      lcFix.hidden = !fix;
      sOpen.sync();
      return true;
    },
  };
}

// ------------------------------------------------------------------ building
function buildingView(g, id) {
  const b = findIn(g, 'buildings', id);
  if (!b) return null;
  const def = BUILDINGS[b.type] || {};
  const isHome = b.type === 'home';
  const lodging = !!def.beds;
  const investor = b.owner === 'investor';
  const statusBadge = badge('');
  const warn = notice('warn');
  const kVisits = kv(t('panel.building.visits')), kRev = kv(t('panel.building.revenue'));
  const kOcc = kv(t('panel.building.occupancy')), kUp = kv(t('panel.building.upkeep'));
  const kAlt = kv(t('building.tip.altitude'));
  kAlt.set(g.terrain ? fmtAlt(g.terrain.heightAt(b.x, b.z)) : '—');
  const kBeds = kv(t('panel.building.beds')), kNight = kv(t('panel.building.lastNight')), kNightRev = kv(t('panel.building.nightRevenue'));
  const kDeal = kv(t('investor.tip.deal')), kSkiIn = kv(t('investor.info.skiIn'));
  const occBar = bar({ className: 'occ' });
  // ski patrol buildings: patrol post (patrollers, missions) / care (main patrol station, welcome center)
  const patrolPost = !!def.patrollers, care = !!def.careBeds;
  const kPat = kv(t('patrol.card.patrollers')), kMis = kv(t('patrol.panel.missions'));
  const kBedsUsed = kv(t('patrol.card.beds')), kQueue = kv(t('patrol.panel.queue')), kHealed = kv(t('patrol.panel.healed'));
  const careBar = bar({ className: 'occ' });
  const liftTopNote = patrolPost ? notice('good') : null;   // base next to a lift top: faster patrollers
  // staffing: 1..PATROL.STAFF_MAX patrollers, upkeep +/- PATROL.UPKEEP_PER_PATROLLER each (config/balance.js staffOf)
  const setStaff = (d) => { const bb = findIn(g, 'buildings', id); if (bb) g.buildings?.update?.(id, { patrollers: staffOf(bb) + d }); };
  const staffVal = el('b', { class: 'staff-val' });
  const staffMinus = el('button', { class: 'btn btn-small staff-btn', type: 'button', text: '−', 'aria-label': t('patrol.staff.less'), onclick: () => setStaff(-1) });
  const staffPlus = el('button', { class: 'btn btn-small staff-btn', type: 'button', text: '+', 'aria-label': t('patrol.staff.more'), onclick: () => setStaff(1) });
  const staffRow = patrolPost ? el('div', { class: 'staff-row' }, [el('span', { class: 'kv-lab', text: t('patrol.staff.label') }), staffMinus, staffVal, staffPlus]) : null;
  const staffHint = patrolPost ? el('div', { class: 'hint', text: t('patrol.staff.hint', { cost: fmtMoney(PATROL.UPKEEP_PER_PATROLLER) }) }) : null;
  const sOpen = switchRow(t('panel.building.open'), () => b.open !== false, (v) => { g.buildings?.update?.(id, { open: v }); if ((b.open !== false) !== v) b.open = v; });
  const del = isHome || investor ? null : deleteButton(t('panel.delete'), t('panel.building.refund'), () => removeEntity(g, g.buildings, id));
  const setStatus = cached(statusBadge);
  const bcLine = el('div', { class: 'pc-line' }), bcFix = el('div', { class: 'pc-line pc-warn' });
  const bconn = isHome ? null : el('div', { class: 'pc-links' }, [bcLine, bcFix]);
  let bcKey = '', bcInfo = null;
  const upg = !isHome && !investor && BUILDING_UPGRADES[b.type] ? upgradeBlock(g, id) : null;

  const nodes = [
    el('div', { class: 'badges' }, statusBadge),
    warn,
    bconn,
    isHome ? el('div', { class: 'info-note', text: t('panel.building.homeNote') }) : null,
    investor ? el('div', { class: 'info-note', text: t('panel.building.investorNote') }) : null,
    patrolPost ? kvs([kPat, kMis]) : null,
    staffRow, staffHint,
    patrolPost ? el('div', { class: 'info-note', text: t('patrol.panel.postNote') }) : null,
    liftTopNote,
    care ? kvs([kBedsUsed, kQueue, kHealed]) : null,
    care ? careBar.root : null,
    patrolPost || b.type === 'patrolCenter' ? null : lodging ? kvs(investor ? [kDeal, kSkiIn, kBeds, kNight, kNightRev] : [kBeds, kNight, kNightRev]) : kvs([kVisits, kRev, kOcc]),
    lodging || patrolPost || b.type === 'patrolCenter' ? null : occBar.root,
    kvs(investor ? [kAlt] : [kAlt, kUp]),
    upg ? upg.root : null,
    isHome || investor ? null : el('div', { class: 'sw-list' }, sOpen.root),
    del ? el('div', { class: 'btn-col' }, del) : null,
  ];

  return {
    title: isHome && b.nameKey && hasKey(b.nameKey) ? `${itemName(b.type)} \u2014 ${t(b.nameKey)}` : itemName(b.type),
    nodes: nodes.filter(Boolean),
    dispose() { del?.dispose(); upg?.dispose(); },
    update() {
      if (!findIn(g, 'buildings', id)) return false;
      upg?.update();
      const rt = g.buildings?.getRuntime?.(id) || g.buildings?.stats?.(id) || null;
      kVisits.set(rt?.visitsToday !== undefined ? fmtNumber(rt.visitsToday) : '—');
      kRev.set(rt?.revenueToday !== undefined ? fmtMoney(rt.revenueToday) : '—');
      const inside = rt?.occupancy ?? rt?.inside ?? rt?.occupants ?? rt?.count;
      const inN = typeof inside === 'number' ? inside : Array.isArray(inside) ? inside.length : undefined;
      const cap = buildingCapacity(b);   // + upgrades
      if (cap && inN !== undefined) { kOcc.set(`${inN} / ${cap}`); occBar.set(inN / cap, inN / cap > 0.9 ? '#ee8c8a' : '#7fa3ff'); }
      else { kOcc.set(cap ? `— / ${cap}` : '—'); occBar.set(0); }
      kUp.set(`${fmtMoney((buildingUpkeep(b) + upgradeUpkeep(b)) * (b.open === false ? 0.5 : 1))} / ${t('panel.day')}`);
      if (patrolPost) {
        const n = staffOf(b);
        staffVal.textContent = String(n);
        staffMinus.disabled = n <= PATROL.STAFF_MIN; staffPlus.disabled = n >= PATROL.STAFF_MAX;
      }
      if (patrolPost || care) {
        const pi = g.patrol?.buildingInfo?.(id);
        if (liftTopNote) {
          liftTopNote.hidden = !pi?.post?.liftTop;
          if (pi?.post?.liftTop) liftTopNote.setText(t('patrol.liftTop.on', { pct: Math.round((PATROL.LIFT_TOP_SPEED - 1) * 100) }));
        }
        if (pi?.post) {
          kPat.set(t('patrol.panel.patrollersVal', { n: pi.post.patrollers, busy: pi.post.busy }));
          kMis.set(fmtNumber(pi.post.missions));
        } else if (patrolPost) { kPat.set(b.open === false ? '—' : String(staffOf(b))); kMis.set('—'); }
        if (pi?.care) {
          const pc = pi.care;
          kBedsUsed.set(`${pc.used} / ${pc.beds}`);
          careBar.set(pc.used / pc.beds, pc.used >= pc.beds ? '#ee8c8a' : '#7cc9a0');
          kQueue.set(fmtNumber(pc.queue));
          kHealed.set(fmtNumber(pc.healed));
        } else if (care) { kBedsUsed.set(`— / ${def.careBeds}`); careBar.set(0); kQueue.set('—'); kHealed.set('—'); }
      }
      if (lodging) {
        const occ = g.economy?._demand?.occupancy;
        kBeds.set(String(def.beds));
        kNight.set(typeof occ === 'number' ? fmtPct(occ) : '—');
        const partner = b.deal === 'partner';
        const tax = LODGING.TOURIST_TAX * (1 + LODGING.TAX_PER_STAR * (g.state.stars || 0)) * TIME.WEEK_MONEY
          + (partner ? INVESTORS.PARTNER_PER_GUEST * TIME.WEEK_MONEY : 0);
        kNightRev.set(typeof occ === 'number' ? fmtMoney(Math.round(def.beds * occ * tax)) : '—');
        kDeal.set(t(partner ? 'investor.deal.partnerShort' : 'investor.deal.freeTitle'));
        const ski = !!g.economy?.investors?.isSkiIn?.(b);
        kSkiIn.set(ski ? t('investor.info.skiInYes', { mood: INVESTORS.SKI_IN_MOOD }) : t('investor.info.skiInNo'));
      }
      const connected = g.graph?.isConnected?.('building', id);
      let key = 'open', cls = 'good';
      if (b.open === false) { key = 'closed'; cls = 'warn'; }
      else if (!isHome && connected === false) { key = 'notConnected'; cls = 'warn'; }
      setStatus(t(`panel.status.${key}`));
      statusBadge.className = `badge status-${cls}`;
      warn.hidden = true;
      if (bconn) {
        const ck = `${g.graph?.version ?? 0}|${b.x}|${b.z}|${b.rot}`;
        if (ck !== bcKey) { bcKey = ck; bcInfo = buildingLinkStatus(g, b.type, b.x, b.z, b.rot || 0, { id }); }
        // the graph is the truth (the helper only explains it)
        const level = connected === false ? (bcInfo.ok ? 'warn' : 'bad') : 'ok';
        const txt = connected === false && bcInfo.ok && bcInfo.level === 'ok' ? `⚠ ${t('panel.building.notConnectedHint')}` : bcInfo.text;
        if (bcLine.textContent !== txt) bcLine.textContent = txt;
        bcLine.className = `pc-line pc-${level}`;
        const fix = connected === false ? t('building.net.fix', { r: dispM(WALK_LINK_RADIUS), home: dispM(HOME_WALK_RADIUS) }) : '';
        if (bcFix.textContent !== fix) bcFix.textContent = fix;
        bcFix.hidden = !fix;
      }
      sOpen.sync();
      return true;
    },
  };
}

/** "Upgrade" block of a building (BUILDING_UPGRADES): what it does, its price, bought or not */
function upgradeBlock(g, id) {
  const list = el('div', { class: 'upg-list' });
  const root = el('div', { class: 'sec' }, [
    el('div', { class: 'sec-title', text: t('upg.title') }), list,
    el('div', { class: 'hint', text: t('upg.hint') }),
  ]);
  const fxText = (d) => {
    const fx = [];
    if (d.capacity) fx.push(t('upg.fx.capacity', { n: d.capacity }));
    if (d.price) fx.push(t('upg.fx.price', { n: d.price }));
    if (d.sunMood) fx.push(t('upg.fx.sunMood', { n: d.sunMood }));
    if (d.coldMood) fx.push(t('upg.fx.coldMood', { n: d.coldMood }));
    if (d.mood) fx.push(t('upg.fx.mood', { n: d.mood }));
    if (d.arrivals) fx.push(t('upg.fx.arrivals', { pct: Math.round(d.arrivals / (BUILDINGS.parking.arrivals || 1) * 100) }));
    if (d.upkeep) fx.push(t('upg.fx.upkeep', { n: fmtMoney(d.upkeep) }));
    return fx.join(' · ');
  };
  let sig = '';
  // cards are rebuilt only when the set of upgrades / owned flags changes; affordability is toggled in place
  let btns = [];
  const render = () => {
    const b = findIn(g, 'buildings', id);
    if (!b) return;
    const opts = g.buildings?.upgradeOptions?.(id) || [];
    const s2 = opts.map((o) => `${o.id}${o.owned ? 1 : 0}`).join('|');
    if (s2 !== sig) {
      sig = s2;
      btns = [];
      list.replaceChildren(...opts.map((o) => {
        let btn = null;
        if (!o.owned) {
          btn = el('button', { class: 'btn btn-small', type: 'button', text: t('upg.buy', { cost: fmtMoney(o.cost) }), onclick: () => { g.buildings?.upgrade?.(id, o.id); render(); } });
          btns.push({ id: o.id, btn });
        }
        return el('div', { class: `upg-card${o.owned ? ' owned' : ''}` }, [
          el('div', { class: 'upg-txt' }, [
            el('span', { class: 'upg-name' }, [el('span', { html: icon('upgrade', 15) }), el('span', { text: t(`upg.${b.type}.${o.id}`) })]),
            el('span', { class: 'upg-fx', text: fxText(o.def) }),
          ]),
          o.owned ? el('span', { class: 'upg-own', text: t('upg.owned') }) : btn,
        ]);
      }));
    }
    for (const x of btns) {
      const o = opts.find((q) => q.id === x.id);
      if (o) x.btn.classList.toggle('btn-primary', !!o.affordable);
    }
  };
  render();
  const offs = [g.events.on('money:changed', render), g.events.on('buildings:changed', render)];
  return { root, update: render, dispose() { for (const off of offs) if (typeof off === 'function') off(); } };
}

// ------------------------------------------------------------------ decoration
/** only the resort sign has a panel (it renames the resort: every sign shows state.resortName, src/core/resort.js) */
function decorationView(g, id) {
  const d = findIn(g, 'decorations', id);
  if (!d || !DECORATIONS[d.type]?.sign) return null;
  const nameInput = el('input', { class: 'name-input', type: 'text', maxlength: RESORT_NAME_MAX, value: resortName(g.state), 'aria-label': t('panel.sign.name') });
  nameInput.addEventListener('change', () => { nameInput.value = setResortName(g, nameInput.value); });
  nameInput.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') nameInput.blur(); });
  const kAlt = kv(t('building.tip.altitude'));
  kAlt.set(g.terrain ? fmtAlt(g.terrain.heightAt(d.x, d.z)) : '—');
  const del = deleteButton(t('panel.delete'), t('panel.building.refund'), () => removeEntity(g, g.decorations, id));
  return {
    title: itemName(d.type),
    nodes: [
      el('div', { class: 'field' }, [el('span', { class: 'kv-lab', text: t('panel.sign.name') }), nameInput]),
      el('div', { class: 'info-note', text: t('panel.sign.note') }),
      kvs([kAlt]),
      el('div', { class: 'btn-col' }, del),
    ],
    dispose() { del.dispose(); },
    update() {
      if (!findIn(g, 'decorations', id)) return false;
      // renamed elsewhere (another sign's panel, language change for the default name)
      const n = resortName(g.state);
      if (document.activeElement !== nameInput && nameInput.value !== n) nameInput.value = n;
      return true;
    },
  };
}

// ------------------------------------------------------------------ skier
const NEEDS = [
  { id: 'hunger', color: '#f0a860' },
  { id: 'cold', color: '#7fb3ff' },
  { id: 'fatigue', color: '#b49cf0' },
];

function thoughtText(x) {
  if (x === null || x === undefined) return '';
  if (typeof x === 'object') {
    const k = x.key || x.text;
    if (k && hasKey(k)) return t(k, x.params);
    if (k && hasKey(`skier.thought.${k}`)) return t(`skier.thought.${k}`, x.params);
    return String(x.text || x.key || '');
  }
  const s = String(x);
  if (hasKey(s)) return t(s);
  if (hasKey(`skier.thought.${s}`)) return t(`skier.thought.${s}`);
  const base = s.split(':')[0];
  for (const k of [`econ.complaint.${base}`, `econ.compliment.${base}`]) if (hasKey(k)) return t(k, { name: '' }).replace(/\s*:\s*$/, '');
  return s;
}

/** a ski patroller (runtime only, sim/patrol.js patrollerInfo): base, current task with ETA, ride, missions today */
function patrollerView(g, id) {
  const p0 = g.patrol?.patrollerInfo?.(id);
  if (!p0) return null;
  const kBase = kv(t('patrol.pv.base')), kTask = kv(t('patrol.pv.task')), kRide = kv(t('patrol.pv.ride')), kMis = kv(t('patrol.pv.missions'));
  const bName = (bid) => {
    const b = findIn(g, 'buildings', bid);
    if (!b) return '—';
    return b.type === 'home' && b.nameKey && hasKey(b.nameKey) ? t(b.nameKey) : b.name || itemName(b.type);
  };
  const baseBtn = el('button', { class: 'btn wide', type: 'button', text: t('patrol.pv.showBase'), onclick: () => {
    const p = g.patrol?.patrollerInfo?.(id);
    if (p) g.events.emit('select', { kind: 'building', id: p.post });
  } });
  const injBtn = el('button', { class: 'btn wide', type: 'button', text: t('patrol.pv.showInjured'), onclick: () => {
    const p = g.patrol?.patrollerInfo?.(id);
    if (p && p.casualtyId >= 0) g.events.emit('select', { kind: 'skier', id: p.casualtyId });
  } });
  const followBtn = el('button', { class: 'btn wide', type: 'button', text: t('panel.skier.follow') });
  const followState = cached(followBtn);
  const posFn = () => { const p = g.patrol?.patrollerInfo?.(id); return p ? { x: p.x, y: p.y, z: p.z } : null; };
  followBtn.onclick = () => {
    const cam = g.cameraCtl;
    if (cam?.following) { cam.stopFollow?.(); return; }
    if (posFn() && cam?.follow) cam.follow(posFn);
  };
  return {
    title: p0.name ? t('patrol.pv.titleNamed', { name: p0.name }) : t('patrol.pv.title'),
    nodes: [
      el('div', { class: 'info-note', text: t('patrol.pv.note') }),
      kvs([kBase, kTask, kRide, kMis]),
      el('div', { class: 'btn-col' }, [injBtn, baseBtn, followBtn]),
    ],
    dispose() { if (g.cameraCtl?.following) g.cameraCtl.stopFollow?.(); },
    update() {
      const p = g.patrol?.patrollerInfo?.(id);
      if (!p) return false;
      kBase.set(bName(p.post));
      const min = Math.max(1, waitMinutes(p.etaS));
      kTask.set(t(`patrol.task.${p.task}`, { name: p.casualtyName || '—', care: bName(p.care), min }));
      kRide.set(t(`patrol.ride.${p.ride}`));
      kMis.set(fmtNumber(p.missions));
      injBtn.hidden = p.casualtyId < 0;
      followState(g.cameraCtl?.following ? t('panel.skier.unfollow') : t('panel.skier.follow'));
      return true;
    },
  };
}

function skierView(g, id) {
  const s0 = g.skiers?.get?.(id);
  if (!s0) return null;
  const faceEl = el('span', { class: 'face-wrap' });
  const moodBar = bar({ className: 'mood' });
  const moodVal = el('span', { class: 'q-val' });
  const setMoodVal = cached(moodVal);
  const kLevel = kv(t('panel.skier.level')), kBudget = kv(t('panel.skier.budget')), kAct = kv(t('panel.skier.activity'));
  const needs = NEEDS.map((n) => ({ ...n, bar: bar({ className: 'need' }), lab: t(`panel.skier.need.${n.id}`) }));
  const thoughts = el('ul', { class: 'thoughts' });
  let lastThoughts = '';
  let lastFace = '';
  const followBtn = el('button', { class: 'btn wide', text: t('panel.skier.follow') });
  const followState = cached(followBtn);
  const posFn = () => {
    const s = g.skiers?.get?.(id);
    if (!s) return null;
    const p = s.pos || s.position || s;
    return p && isFinite(p.x) && isFinite(p.z) ? { x: p.x, y: p.y ?? 0, z: p.z } : null;
  };
  followBtn.onclick = (e) => {
    const cam = g.cameraCtl;
    if (cam?.following) { cam.stopFollow?.(); return; }
    if (posFn() && cam?.follow) cam.follow(posFn); else g.skiers?.follow?.(id);
  };

  const mk = (label, barObj) => el('div', { class: 'need-row' }, [el('span', { class: 'kv-lab', text: label }), barObj.root]);
  return {
    title: s0.name || t('panel.skier.title'),
    nodes: [
      el('div', { class: 'mood-row' }, [faceEl, el('div', { class: 'mood-main' }, [el('div', { class: 'kv-lab', text: t('panel.skier.mood') }), moodBar.root]), moodVal]),
      kvs([kLevel, kBudget, kAct]),
      el('div', { class: 'sec-title', text: t('panel.skier.needs') }),
      el('div', { class: 'needs' }, needs.map((n) => mk(n.lab, n.bar))),
      el('div', { class: 'sec-title', text: t('panel.skier.thoughts') }),
      thoughts,
      el('div', { class: 'btn-col' }, followBtn),
    ],
    dispose() { if (g.cameraCtl?.following) g.cameraCtl.stopFollow?.(); },
    update() {
      const s = g.skiers?.get?.(id);
      if (!s) return false;
      const mood = typeof s.mood === 'number' ? s.mood : 50;
      const kind = faceSvg(mood, 26);
      if (kind !== lastFace) { lastFace = kind; faceEl.innerHTML = kind; }
      faceEl.style.color = moodColor(mood);
      moodBar.set(mood / 100, moodColor(mood));
      setMoodVal(`${Math.round(mood)}`);
      const lvl = s.level;
      kLevel.set(typeof lvl === 'number' ? t(`panel.level.${Math.max(0, Math.min(3, lvl | 0))}`) : hasKey(`panel.level.${lvl}`) ? t(`panel.level.${lvl}`) : String(lvl ?? '—'));
      const budget = s.budget ?? s.budgetLeft ?? s.money;
      kBudget.set(typeof budget === 'number' ? fmtMoney(budget) : '—');
      const act = s.activity ?? s.state;
      kAct.set(act ? (hasKey(`panel.activity.${act}`) ? t(`panel.activity.${act}`) : String(act)) : '—');
      const src = s.needs || s;
      needs.forEach((n) => {
        const v = clamp01(src[n.id] ?? 0);
        n.bar.set(v, v > 0.75 ? '#ee8c8a' : n.color);
      });
      const list = (Array.isArray(s.thoughts) ? s.thoughts : []).slice(-5).reverse().map(thoughtText).filter(Boolean);
      const sig = list.join('|');
      if (sig !== lastThoughts) {
        lastThoughts = sig;
        clear(thoughts);
        if (!list.length) thoughts.append(el('li', { class: 'dim', text: t('panel.skier.noThoughts') }));
        for (const x of list) thoughts.append(el('li', { text: x }));
      }
      followState(g.cameraCtl?.following ? t('panel.skier.unfollow') : t('panel.skier.follow'));
      return true;
    },
  };
}
