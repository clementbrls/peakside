// Tiny canvas chart helper: pastel line / area / bar series, crisp on HiDPI, hover read-out.
import { el } from './dom.js';
import { t } from '../core/i18n.js';

const FONT = '600 11px Nunito, system-ui, sans-serif';
const TEXT = '#7b86a6';
const GRID = 'rgba(120,135,180,0.18)';

/**
 * @typedef {{name:string, data:number[], color:string, type?:'line'|'area'|'bar', signed?:boolean}} Series
 *  `signed` bars are green above zero and red below (ignores `color`).
 * @typedef {{labels:string[], series:Series[], format?:(v:number)=>string}} ChartData
 */

/**
 * @param {HTMLElement} parent
 * @param {{height?:number}} [opts]
 * @returns {{root:HTMLElement, setData:(d:ChartData)=>void, destroy:()=>void}}
 */
export function createChart(parent, { height = 150 } = {}) {
  const canvas = el('canvas', { class: 'chart-canvas' });
  const root = el('div', { class: 'chart', style: { height: `${height}px` } }, canvas);
  parent.append(root);
  const ctx = canvas.getContext('2d');
  /** @type {ChartData|null} */
  let data = null;
  let hover = -1;
  let raf = 0;
  let lastW = 0;

  const fmt = (v) => (data?.format ? data.format(v) : String(Math.round(v)));

  function draw() {
    raf = 0;
    const w = root.clientWidth, h = height;
    if (!w) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.font = FONT;
    const n = data ? data.labels.length : 0;
    if (!data || n === 0) {
      ctx.fillStyle = TEXT; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(t('panel.chart.empty'), w / 2, h / 2);
      return;
    }
    let min = 0, max = 0;
    for (const s of data.series) for (const v of s.data) { if (v < min) min = v; if (v > max) max = v; }
    if (max === min) max = min + 1;
    const pad = (max - min) * 0.08;
    if (max > 0) max += pad;
    if (min < 0) min -= pad;
    const labW = Math.max(...[min, max].map((v) => ctx.measureText(fmt(v)).width), 24);
    const L = Math.ceil(labW) + 10, R = 8, T = 8, B = 18;
    const pw = w - L - R, ph = h - T - B;
    const y = (v) => T + (1 - (v - min) / (max - min)) * ph;
    const barMode = data.series.some((s) => s.type === 'bar');
    const x = (i) => (barMode || n === 1 ? L + ((i + 0.5) / n) * pw : L + (i / (n - 1)) * pw);

    // grid + y labels
    ctx.lineWidth = 1; ctx.strokeStyle = GRID; ctx.fillStyle = TEXT; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    const ticks = [min, (min + max) / 2, max];
    if (min < 0 && max > 0) ticks.splice(1, 1, 0);
    for (const v of ticks) {
      const yy = Math.round(y(v)) + 0.5;
      ctx.beginPath(); ctx.moveTo(L, yy); ctx.lineTo(w - R, yy); ctx.stroke();
      ctx.fillText(fmt(v), L - 6, yy);
    }
    // zero line
    if (min < 0 && max > 0) {
      ctx.strokeStyle = 'rgba(120,135,180,0.5)';
      const yy = Math.round(y(0)) + 0.5;
      ctx.beginPath(); ctx.moveTo(L, yy); ctx.lineTo(w - R, yy); ctx.stroke();
    }
    // x labels (first / middle / last)
    ctx.fillStyle = TEXT; ctx.textBaseline = 'top';
    const idxs = n > 2 ? [0, Math.floor((n - 1) / 2), n - 1] : n === 2 ? [0, 1] : [0];
    idxs.forEach((i, k) => {
      ctx.textAlign = k === 0 && idxs.length > 1 ? 'left' : k === idxs.length - 1 && idxs.length > 1 ? 'right' : 'center';
      const xx = ctx.textAlign === 'left' ? L : ctx.textAlign === 'right' ? w - R : x(i);
      ctx.fillText(data.labels[i], xx, h - B + 4);
    });

    const base = y(Math.max(min, Math.min(0, max)));
    for (const s of data.series) {
      const type = s.type || 'line';
      if (type === 'bar') {
        const bw = Math.max(2, Math.min(22, (pw / n) * 0.68));
        for (let i = 0; i < n; i++) {
          const v = s.data[i] || 0;
          ctx.fillStyle = s.signed ? (v >= 0 ? '#7cc9a0' : '#ee8c8a') : s.color;
          const yy = y(v);
          const top = Math.min(yy, base), hh = Math.max(1, Math.abs(yy - base));
          roundRect(ctx, x(i) - bw / 2, top, bw, hh, Math.min(4, bw / 2));
          ctx.fill();
        }
      } else {
        ctx.beginPath();
        for (let i = 0; i < n; i++) { const v = s.data[i] || 0; if (i === 0) ctx.moveTo(x(i), y(v)); else ctx.lineTo(x(i), y(v)); }
        if (type === 'area') {
          ctx.save();
          ctx.lineTo(x(n - 1), base); ctx.lineTo(x(0), base); ctx.closePath();
          const g = ctx.createLinearGradient(0, T, 0, T + ph);
          g.addColorStop(0, hexA(s.color, 0.32)); g.addColorStop(1, hexA(s.color, 0.02));
          ctx.fillStyle = g; ctx.fill();
          ctx.restore();
          ctx.beginPath();
          for (let i = 0; i < n; i++) { const v = s.data[i] || 0; if (i === 0) ctx.moveTo(x(i), y(v)); else ctx.lineTo(x(i), y(v)); }
        }
        ctx.strokeStyle = s.color; ctx.lineWidth = 2.2; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke();
        if (n <= 40) {
          ctx.fillStyle = s.color;
          for (let i = 0; i < n; i++) { ctx.beginPath(); ctx.arc(x(i), y(s.data[i] || 0), 2.2, 0, Math.PI * 2); ctx.fill(); }
        }
      }
    }

    // hover guide + tooltip
    if (hover >= 0 && hover < n) {
      const hx = x(hover);
      ctx.strokeStyle = 'rgba(108,140,255,0.55)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(Math.round(hx) + 0.5, T); ctx.lineTo(Math.round(hx) + 0.5, T + ph); ctx.stroke();
      const lines = [data.labels[hover], ...data.series.map((s) => `${s.name}: ${fmt(s.data[hover] || 0)}`)];
      ctx.font = '700 11px Nunito, system-ui, sans-serif';
      const tw = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 14;
      const th = lines.length * 15 + 8;
      let tx = hx + 10;
      if (tx + tw > w - 2) tx = hx - 10 - tw;
      const ty = T + 2;
      ctx.fillStyle = 'rgba(255,255,255,0.96)'; ctx.strokeStyle = 'rgba(120,135,180,0.35)';
      roundRect(ctx, tx, ty, tw, th, 8); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#2c3556'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      lines.forEach((l, i) => ctx.fillText(l, tx + 7, ty + 5 + i * 15));
      ctx.font = FONT;
    }
    lastW = w;
  }

  const schedule = () => { if (!raf) raf = requestAnimationFrame(draw); };

  const onMove = (e) => {
    if (!data || !data.labels.length) return;
    const r = canvas.getBoundingClientRect();
    const n = data.labels.length;
    const L = 40, R = 8;
    const frac = (e.clientX - r.left - L) / Math.max(1, r.width - L - R);
    const barMode = data.series.some((s) => s.type === 'bar');
    const i = barMode || n === 1 ? Math.floor(frac * n) : Math.round(frac * (n - 1));
    const nh = Math.max(-1, Math.min(n - 1, i));
    if (nh !== hover) { hover = frac < -0.05 || frac > 1.05 ? -1 : nh; schedule(); }
  };
  const onLeave = () => { hover = -1; schedule(); };
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerleave', onLeave);
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { if (root.clientWidth !== lastW) schedule(); }) : null;
  ro?.observe(root);

  return {
    root,
    setData(d) { data = d; hover = -1; schedule(); },
    destroy() {
      if (raf) cancelAnimationFrame(raf);
      ro?.disconnect();
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerleave', onLeave);
      root.remove();
    },
  };
}

function roundRect(c, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

function hexA(hex, a) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return hex;
  return `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${a})`;
}
