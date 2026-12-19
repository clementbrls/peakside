// "Domaine skiable" statistics (OpenSkiMap-like): km of pistes by difficulty, an exposure rose (km of piste facing
// each compass direction, stacked by difficulty), altitude range, lifts by type. Shown as a tab of the station panel.
// Compass: north = -z, east = +x (the sun crosses east -> south (+z) -> west, see src/world/scenery.js).
import { localDec, numStr } from '../core/numfmt.js';
import { el } from './dom.js';
import { section, PISTE_COLORS, DIFF_IDS } from './kit.js';
import { t } from '../core/i18n.js';
import { LIFTS, LIFT_ORDER, liftFlow } from '../config/balance.js';
import { realAlt, dispLen, dispM } from '../world/altitude.js';

const DIRS = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'];
const SVGNS = 'http://www.w3.org/2000/svg';

/**
 * Gathers the domain statistics from the live game.
 * @returns {{total:number, byDiff:number[], rose:number[][], altMin:number, altMax:number, longest:{name:string,len:number}|null,
 *   pistes:number, lifts:{type:string,count:number,len:number,thr:number}[], liftCount:number, liftLen:number, thr:number}}
 */
export function computeDomainStats(game) {
  const s = game.state, P = game.pistes;
  const byDiff = [0, 0, 0, 0];
  const rose = DIRS.map(() => [0, 0, 0, 0]);
  let altMin = Infinity, altMax = -Infinity, longest = null, pistes = 0;
  for (const p of s.pistes) {
    const rt = P?.getRuntime?.(p.id);
    if (!rt || !rt.polyline || rt.polyline.length < 6) continue;
    pistes++;
    const d = Math.max(0, Math.min(3, rt.difficulty | 0));
    const a = rt.polyline, n = (a.length / 3) | 0;
    let len = 0;
    for (let i = 0; i < n - 1; i++) {
      let dx = a[i * 3 + 3] - a[i * 3], dy = a[i * 3 + 4] - a[i * 3 + 1], dz = a[i * 3 + 5] - a[i * 3 + 2];
      const l = Math.hypot(dx, dy, dz);
      if (!(l > 0)) continue;
      len += l;
      if (dy > 0) { dx = -dx; dz = -dz; } // the face a run is on = the direction it goes down to
      const ang = (Math.atan2(dx, -dz) * 180) / Math.PI; // 0 = north, 90 = east
      const k = ((Math.round(ang / 45) % 8) + 8) % 8;
      rose[k][d] += l;
    }
    for (let i = 1; i < a.length; i += 3) { if (a[i] < altMin) altMin = a[i]; if (a[i] > altMax) altMax = a[i]; }
    byDiff[d] += len;
    if (!longest || len > longest.len) longest = { name: p.name || '', len };
  }
  const by = new Map();
  let liftLen = 0, thr = 0;
  for (const l of s.lifts) {
    const def = LIFTS[l.type];
    if (!def) continue;
    const rt = game.lifts?.getRuntime?.(l.id);
    const len = rt?.length || (l.a && l.b ? Math.hypot(l.b.x - l.a.x, l.b.z - l.a.z) : 0);
    const h = Math.round((rt?.throughput || liftFlow(l.type)) * 3600);
    const e = by.get(l.type) || { type: l.type, count: 0, len: 0, thr: 0 };
    e.count++; e.len += len; e.thr += h;
    by.set(l.type, e);
    liftLen += len; thr += h;
  }
  const lifts = LIFT_ORDER.map((id) => by.get(id)).filter(Boolean);
  const total = byDiff[0] + byDiff[1] + byDiff[2] + byDiff[3];
  if (!(altMin <= altMax)) { altMin = 0; altMax = 0; }
  return { total, byDiff, rose, altMin, altMax, longest, pistes, lifts, liftCount: s.lifts.length, liftLen, thr };
}

const km = (m0) => { const m = dispLen(m0); return `${localDec((m / 1000).toFixed(m >= 10000 ? 0 : 1))} km`; };
const alt = (y) => `${Math.round(realAlt(y) / 10) * 10} m`;

/** the exposure rose: 8 wedges, each stacked from the centre by difficulty (green -> black) */
function roseSvg(rose, size = 210) {
  const c = size / 2, R = c - 26;
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('class', 'dom-rose');
  const add = (tag, attrs) => { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); svg.append(e); return e; };
  for (const f of [0.33, 0.66, 1]) add('circle', { cx: c, cy: c, r: R * f, class: 'dom-rose-ring' });
  const tot = rose.map((r) => r[0] + r[1] + r[2] + r[3]);
  const max = Math.max(1, ...tot);
  const wedge = (a0, a1, r0, r1) => {
    const p = (a, r) => [c + r * Math.sin(a), c - r * Math.cos(a)];
    const [x0, y0] = p(a0, r1), [x1, y1] = p(a1, r1), [x2, y2] = p(a1, r0), [x3, y3] = p(a0, r0);
    return `M${x0.toFixed(1)},${y0.toFixed(1)} A${r1},${r1} 0 0 1 ${x1.toFixed(1)},${y1.toFixed(1)} L${x2.toFixed(1)},${y2.toFixed(1)} A${r0},${r0} 0 0 0 ${x3.toFixed(1)},${y3.toFixed(1)}Z`;
  };
  for (let k = 0; k < 8; k++) {
    const mid = (k * Math.PI) / 4, a0 = mid - 0.36, a1 = mid + 0.36;
    // radius ~ sqrt(km) so a wedge's AREA reads as its length of piste
    let acc = 0;
    for (let d = 0; d < 4; d++) {
      const v = rose[k][d];
      if (!(v > 0)) continue;
      const r0 = R * Math.sqrt(acc / max), r1 = R * Math.sqrt((acc + v) / max);
      acc += v;
      const path = add('path', { d: wedge(a0, a1, Math.max(r0, 2), r1), fill: PISTE_COLORS[d], class: 'dom-rose-w' });
      const title = document.createElementNS(SVGNS, 'title');
      title.textContent = `${t(`dom.dir.${DIRS[k]}`)} · ${t(`panel.diff.${DIFF_IDS[d]}`)} : ${km(v)}`;
      path.append(title);
    }
    const [lx, ly] = [c + (R + 14) * Math.sin(mid), c - (R + 14) * Math.cos(mid)];
    const tx = add('text', { x: lx.toFixed(1), y: (ly + 4).toFixed(1), 'text-anchor': 'middle', class: `dom-rose-lab${k === 0 ? ' n' : ''}` });
    tx.textContent = t(`dom.dirShort.${DIRS[k]}`);
  }
  return svg;
}

export class DomainView {
  constructor(game) {
    this.game = game;
    this.root = el('div', { class: 'domain-view' });
    this._sig = '';
  }

  refresh() {
    const g = this.game;
    const sig = `${g.state.pistes.length}|${g.state.lifts.length}|${g.graph?.version ?? ''}|${g.state.pistes.map((p) => p.id).join(',')}|${g.state.lifts.map((l) => l.type).join(',')}`;
    if (sig === this._sig) return;
    this._sig = sig;
    const st = computeDomainStats(g);
    this.root.replaceChildren();
    if (!st.pistes) { this.root.append(el('div', { class: 'hint', text: t('dom.empty') })); return; }

    // --- pistes by difficulty: stacked bar + legend
    const barEl = el('div', { class: 'dom-bar' });
    const legend = el('div', { class: 'dom-legend' });
    for (let d = 0; d < 4; d++) {
      const v = st.byDiff[d];
      const pct = st.total > 0 ? (100 * v) / st.total : 0;
      if (pct > 0) barEl.append(el('i', { style: { width: `${pct}%`, background: PISTE_COLORS[d] }, title: `${t(`panel.diff.${DIFF_IDS[d]}`)} ${Math.round(pct)} %` }));
      legend.append(el('div', { class: 'dom-leg' }, [
        el('i', { style: { background: PISTE_COLORS[d] } }), el('span', { text: t(`panel.diff.${DIFF_IDS[d]}`) }),
        el('b', { text: `${Math.round(pct)} %` }), el('em', { text: km(v) }),
      ]));
    }
    this.root.append(section(t('dom.pistes', { km: km(st.total), n: st.pistes }), [barEl, legend]));

    // --- exposure rose
    let best = 0, bestK = 0;
    st.rose.forEach((r, k) => { const v = r[0] + r[1] + r[2] + r[3]; if (v > best) { best = v; bestK = k; } });
    const north = st.rose[7].reduce((a, b) => a + b, 0) + st.rose[0].reduce((a, b) => a + b, 0) + st.rose[1].reduce((a, b) => a + b, 0);
    const south = st.rose[3].reduce((a, b) => a + b, 0) + st.rose[4].reduce((a, b) => a + b, 0) + st.rose[5].reduce((a, b) => a + b, 0);
    this.root.append(section(t('dom.aspect'), [
      el('div', { class: 'dom-rose-wrap' }, [roseSvg(st.rose)]),
      el('div', { class: 'dom-facts' }, [
        el('div', { text: t('dom.mainAspect', { dir: t(`dom.dir.${DIRS[bestK]}`), pct: Math.round((100 * best) / Math.max(1, st.total)) }) }),
        el('div', { text: t('dom.northSouth', { n: Math.round((100 * north) / Math.max(1, st.total)), s: Math.round((100 * south) / Math.max(1, st.total)) }) }),
        el('div', { class: 'hint', text: t('dom.aspectHint') }),
      ]),
    ]));

    // --- altitude & lifts
    const rows = [
      [t('dom.altitude'), `${alt(st.altMin)} → ${alt(st.altMax)}`],
      [t('dom.vertical'), `${dispM(st.altMax - st.altMin)} m`],
    ];
    if (st.longest) rows.push([t('dom.longest'), `${st.longest.name || '—'} · ${km(st.longest.len)}`]);
    rows.push([t('dom.lifts'), t('dom.liftsVal', { n: st.liftCount, km: km(st.liftLen) })]);
    rows.push([t('dom.capacity'), t('dom.perHour', { n: numStr(st.thr) })]);
    const kvs = el('div', { class: 'kvs' }, rows.map(([k, v]) => el('div', { class: 'kv' }, [el('span', { class: 'kv-lab', text: k }), el('b', { class: 'kv-val', text: v })])));
    const lifts = el('div', { class: 'dom-lifts' }, st.lifts.map((e) => el('div', { class: 'dom-lift' }, [
      el('b', { text: `${e.count}×` }), el('span', { text: t(`lift.type.${e.type}`) }), el('em', { text: km(e.len) }),
    ])));
    this.root.append(section(t('dom.summary'), [kvs, lifts]));
  }
}
