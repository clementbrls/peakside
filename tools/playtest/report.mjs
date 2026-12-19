// Peakside playtest — reports. Pure functions that turn game records (game-runner.mjs) and target results
// (targets.mjs) into a terminal text, markdown and a self-contained HTML page; writeReports() is the only I/O.
//
//   import { aggregate, terminalReport, markdownReport, htmlReport, writeReports } from './report.mjs';
//   const data = { options, startedAt, wallMs, records, targets };   // aggregates are computed when missing
//   writeReports('playtest-out', data);                              // JSON + latest.md + latest.html
//
// Money columns are k€. "season" is the 1-based index of the season within the game.
import fs from 'node:fs';
import path from 'node:path';

const STRATS = ['good', 'average', 'idle', 'greedy'];
const k1 = (v) => (Math.round(((v || 0) / 1000) * 10) / 10).toFixed(1);
const f1 = (v) => (Math.round((v || 0) * 10) / 10).toFixed(1);
const f2 = (v) => (Math.round((v || 0) * 100) / 100).toFixed(2);
const pctS = (v) => `${Math.round((v || 0) * 100)}%`;
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** label of the map of a record: the resort site for the 'stations' map, 'procedural' otherwise */
export const mapLabel = (r) => r.site || r.map;
const sortKey = (r) => [mapLabel(r), STRATS.indexOf(r.strategy), r.seed];
function cmpRec(a, b) {
  const x = sortKey(a), y = sortKey(b);
  return x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] - y[1] || x[2] - y[2];
}

/** leave reasons of a season row, biggest first: [{k, v}] (v = per visitor) */
export function topLeave(season, n = 2) {
  return Object.entries(season.leftShare || {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => ({ k, v }));
}
const leaveStr = (s) => topLeave(s).map((x) => `${x.k} ${pctS(x.v)}`).join(', ') || '-';
const incomeStr = (s) => { const i = s.income || {}; return [i.passes, i.services, i.lodging, i.missions, i.events].map(k1).join('/'); };

/** one row per game and season, ready for tables */
export function seasonLines(records) {
  const out = [];
  for (const r of [...records].sort(cmpRec)) {
    r.seasons.forEach((s, i) => out.push({ rec: r, s, n: i + 1 }));
  }
  return out;
}

/**
 * Group by map x strategy over the seeds, per season index.
 * @returns {{map:string, strategy:string, games:number, seasons:{n:number, games:number, stars:{mean:number,min:number,max:number},
 *   money:number, net:number, visitors:number, runs:number, rides:number, rep:number}[]}[]}
 */
export function aggregate(records) {
  const groups = new Map();
  for (const r of records) {
    const key = `${mapLabel(r)}|${r.strategy}`;
    if (!groups.has(key)) groups.set(key, { map: mapLabel(r), strategy: r.strategy, recs: [] });
    groups.get(key).recs.push(r);
  }
  const out = [];
  for (const g of groups.values()) {
    const maxN = Math.max(0, ...g.recs.map((r) => r.seasons.length));
    const seasons = [];
    for (let i = 0; i < maxN; i++) {
      const ss = g.recs.map((r) => r.seasons[i]).filter(Boolean);
      const stars = ss.map((s) => s.stars);
      seasons.push({
        n: i + 1, games: ss.length,
        stars: { mean: mean(stars), min: Math.min(...stars), max: Math.max(...stars) },
        money: mean(ss.map((s) => s.money)), net: mean(ss.map((s) => s.net)), visitors: mean(ss.map((s) => s.avgVisitors)),
        runs: mean(ss.map((s) => s.runs)), rides: mean(ss.map((s) => s.rides)), rep: mean(ss.map((s) => s.rep)),
      });
    }
    out.push({ map: g.map, strategy: g.strategy, games: g.recs.length, seasons });
  }
  return out.sort((a, b) => (a.map < b.map ? -1 : a.map > b.map ? 1 : STRATS.indexOf(a.strategy) - STRATS.indexOf(b.strategy)));
}

/** median payback (seasons) of assets by map and type; second season of operation when it exists, "∞" if the margin is <= 0 */
export function paybackTable(records) {
  const cells = new Map(); // map|kind|type -> {values:[], inf:n}
  for (const r of records) {
    for (const a of r.assets || []) {
      if (a.investor) continue;
      const keys = Object.keys(a.seasons).map(Number).sort((x, y) => x - y);
      const second = keys.find((s) => s === (a.built?.s ?? keys[0]) + 1);
      const k = second ?? keys[0];
      const se = a.seasons[k];
      if (!se) continue;
      const id = `${mapLabel(r)}|${a.kind}|${a.type}`;
      const c = cells.get(id) || { map: mapLabel(r), kind: a.kind, type: a.type, values: [], inf: 0 };
      if (se.payback == null) c.inf++; else c.values.push(se.payback);
      cells.set(id, c);
    }
  }
  return [...cells.values()].map((c) => {
    const n = c.values.length + c.inf;
    // median over all assets, the ∞ ones counting as the largest
    const all = [...c.values.sort((x, y) => x - y), ...Array(c.inf).fill(Infinity)];
    const m = all.length ? (all.length % 2 ? all[all.length >> 1] : (all[(all.length >> 1) - 1] + all[all.length >> 1]) / 2) : null;
    return { map: c.map, kind: c.kind, type: c.type, n, median: m };
  }).sort((a, b) => (a.map < b.map ? -1 : a.map > b.map ? 1 : a.kind < b.kind ? 1 : a.kind > b.kind ? -1 : a.type < b.type ? -1 : 1));
}
const paybackStr = (m) => (m == null ? '-' : !isFinite(m) ? '∞' : f1(m));

/** sales and visits per building type, map and season (mean over the games that have the type): k€ revenue, visits per
 *  building and week, upkeep k€ */
export function servicesTable(records) {
  const cells = new Map();
  for (const r of records) {
    if (r.strategy !== 'good') continue;
    for (const [type, seasons] of Object.entries(r.services || {})) for (const [sn, c] of Object.entries(seasons)) {
      const id = `${mapLabel(r)}|${type}|${sn}`;
      const x = cells.get(id) || { map: mapLabel(r), type, season: Number(sn), games: 0, n: 0, weeks: 0, revenue: 0, visits: 0, upkeep: 0 };
      x.games++; x.n += c.n; x.weeks += c.weeks; x.revenue += c.revenue; x.visits += c.visits; x.upkeep += c.upkeep;
      cells.set(id, x);
    }
  }
  return [...cells.values()].sort((a, b) => (a.map < b.map ? -1 : a.map > b.map ? 1 : a.type < b.type ? -1 : a.type > b.type ? 1 : a.season - b.season));
}

/** first-week figures per map and strategy (mean over seeds) */
export function firstWeekTable(records) {
  const groups = new Map();
  for (const r of records) {
    if (!r.weeks.length) continue;
    const key = `${mapLabel(r)}|${r.strategy}`;
    if (!groups.has(key)) groups.set(key, { map: mapLabel(r), strategy: r.strategy, w: [] });
    groups.get(key).w.push(r);
  }
  return [...groups.values()].map((g) => ({
    map: g.map, strategy: g.strategy,
    net: mean(g.w.map((r) => r.weeks[0].net)),
    missions: mean(g.w.map((r) => r.weeks.filter((w) => w.s === r.weeks[0].s).reduce((a, w) => a + (w.missionRewards || 0), 0))),
    ticket: mean(g.w.map((r) => r.weeks[0].ticket)), advised: mean(g.w.map((r) => r.weeks[0].advised)),
  })).sort((a, b) => (a.map < b.map ? -1 : a.map > b.map ? 1 : STRATS.indexOf(a.strategy) - STRATS.indexOf(b.strategy)));
}

const exceptionList = (records) => records.flatMap((r) => [
  ...(r.error ? [{ key: r.key, kind: 'error', s: '', w: '', msg: r.error }] : []),
  ...r.exceptions.map((e) => ({ key: r.key, kind: e.kind, s: e.s, w: e.w, msg: e.msg })),
]);

export function summaryCounts(data) {
  const t = data.targets || [];
  return { pass: t.filter((x) => x.pass).length, fail: t.filter((x) => !x.pass).length,
    badGames: data.records.filter((r) => r.error || r.exceptions.length || !r.ok).length };
}

// ---- tables as {head, rows, align} then rendered to text / markdown / html ---------------------------------------------

function detailTable(records) {
  const head = ['map', 'strat', 'seed', 'S', '★', 'rep', 'money', 'net', 'vis/wk', 'rides/d', 'runs/d', 'ski/ride/queue/walk/in %', 'wait', 'mood', 'balk/v',
    'top leave', 'pass/serv/lodg/miss/evt k€', 'debt', 'ovr', 'idle', 'exc'];
  const rows = seasonLines(records).map(({ rec, s, n }) => [
    mapLabel(rec), rec.strategy, rec.seed, n, s.stars, f1(s.rep), k1(s.money), k1(s.net), s.avgVisitors, f1(s.rides), f1(s.runs),
    s.share ? [s.share.ski, s.share.ride, s.share.queue, s.share.walk, s.share.inside].join('/') : '-', f1(s.wait), f1(s.mood), f2(s.balksPerAgent),
    leaveStr(s), incomeStr(s), k1(s.debt), s.overdraftWeeks, s.idleWeeks, n === 1 ? rec.exceptions.length + (rec.error ? 1 : 0) : '',
  ]);
  return { head, rows };
}
function aggTable(agg) {
  const head = ['map', 'strat', 'games', 'S', '★ mean', '★ min–max', 'rep', 'money k€', 'net k€', 'vis/wk', 'rides/d', 'runs/d'];
  const rows = [];
  for (const g of agg) for (const s of g.seasons) {
    rows.push([g.map, g.strategy, s.games, s.n, f1(s.stars.mean), `${s.stars.min}–${s.stars.max}`, f1(s.rep), k1(s.money), k1(s.net), Math.round(s.visitors), f1(s.rides), f1(s.runs)]);
  }
  return { head, rows };
}
function targetTable(targets) {
  return { head: ['', 'id', 'scope', 'value', 'expect', 'detail'], rows: targets.map((t) => [t.pass ? 'PASS' : 'FAIL', t.id, t.scope, t.value, t.expect, t.detail || '']) };
}

function textTable({ head, rows }) {
  const w = head.map((h, i) => Math.max(String(h).length, ...rows.map((r) => String(r[i] ?? '').length)));
  const line = (r) => r.map((c, i) => String(c ?? '').padEnd(w[i])).join('  ').trimEnd();
  return [line(head), w.map((n) => '-'.repeat(n)).join('  '), ...rows.map(line)].join('\n');
}
const mdTable = ({ head, rows }) => `| ${head.join(' | ')} |\n|${head.map(() => '---').join('|')}|\n${rows.map((r) => `| ${r.map((c) => String(c ?? '').replace(/\|/g, '\\|')).join(' | ')} |`).join('\n')}`;
const htmlTable = ({ head, rows }, cls = '') => `<table${cls ? ` class="${cls}"` : ''}><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${
  rows.map((r) => `<tr>${r.map((c) => {
    const t = String(c ?? '');
    return `<td${t === 'PASS' ? ' class="pass"' : t === 'FAIL' ? ' class="fail"' : ''}>${esc(t)}</td>`;
  }).join('')}</tr>`).join('')}</tbody></table>`;

function sections(data) {
  const records = data.records;
  const agg = data.aggregates || aggregate(records);
  const targets = data.targets || [];
  const exc = exceptionList(records);
  const ov = data.options?.overrides;
  return {
    agg, targets, exc, ov,
    detail: detailTable(records), aggT: aggTable(agg), tgt: targetTable(targets),
    payback: { head: ['map', 'kind', 'type', 'assets', 'median payback (seasons)'], rows: paybackTable(records).map((p) => [p.map, p.kind === 'lift' ? 'lift' : 'service', p.type, p.n, paybackStr(p.median)]) },
    services: { head: ['map (good)', 'type', 'season', 'games', 'bldgs/game', 'sales k€/game', 'visits/bldg/wk', 'upkeep k€/game'],
      rows: servicesTable(records).map((x) => [x.map, x.type, x.season, x.games, f1(x.n / x.games), f1(x.revenue / x.games / 1000), f1(x.weeks ? x.visits / x.weeks : 0), f1(x.upkeep / x.games / 1000)]) },
    first: { head: ['map', 'strat', 'week 1 net €', 'season 1 mission rewards €', 'ticket €', 'advised €'], rows: firstWeekTable(records).map((x) => [x.map, x.strategy, Math.round(x.net), Math.round(x.missions), f1(x.ticket), Math.round(x.advised)]) },
    excT: { head: ['game', 'kind', 'S', 'W', 'message'], rows: exc.map((e) => [e.key, e.kind, e.s, e.w, String(e.msg).split('\n')[0].slice(0, 300)]) },
    counts: summaryCounts({ records, targets }),
  };
}
const optLines = (o) => Object.entries(o || {}).filter(([k]) => k !== 'overrides').map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(',') : v}`);

/** the terminal summary (text) */
export function terminalReport(data) {
  const S = sections(data);
  const out = [];
  if (S.ov) out.push(`!! OVERRIDES ACTIVE: ${JSON.stringify(S.ov)}`, '');
  out.push('== Games, per season ==', textTable(S.detail), '', '== By map x strategy (mean over seeds) ==', textTable(S.aggT), '');
  out.push('== Targets ==', S.targets.length ? textTable(S.tgt) : '(no target defined)', '');
  out.push(`${S.counts.pass} PASS, ${S.counts.fail} FAIL${S.counts.badGames ? `  (${S.counts.badGames} game(s) with error/exceptions)` : ''}`);
  return out.join('\n');
}

/** the markdown report */
export function markdownReport(data) {
  const S = sections(data);
  const out = [`# Peakside playtest`, '', `Started ${data.startedAt || '?'} - wall time ${data.wallMs != null ? Math.round(data.wallMs / 100) / 10 : '?'} s - ${data.records.length} games`, ''];
  out.push('## Options', '', ...optLines(data.options).map((l) => `- ${l}`), '');
  if (S.ov) out.push('**OVERRIDES ACTIVE** - this run does not use the game balance as shipped:', '', '```json', JSON.stringify(S.ov, null, 2), '```', '');
  out.push(`## Targets: ${S.counts.pass} PASS, ${S.counts.fail} FAIL`, '', S.targets.length ? mdTable(S.tgt) : '_No target defined._', '');
  out.push('## By map x strategy (mean over seeds)', '', mdTable(S.aggT), '');
  out.push('## Games, per season', '', mdTable(S.detail), '');
  out.push('Columns: money / net / debt in k€ (net = sum of weekly net of the season); day shares ski/ride/queue/walk/in-buildings; balk/v = balks per visitor; income split passes/services/lodging/missions/events in k€; ovr = weeks with money < 0; idle = weeks without a purchase.', '');
  out.push('## Payback of assets (median, seasons)', '', S.payback.rows.length ? mdTable(S.payback) : '_No asset._', '');
  out.push('## Sales per building type (good player, mean over games)', '', S.services.rows.length ? mdTable(S.services) : '_No service._', '');
  out.push('## First week', '', mdTable(S.first), '');
  out.push(`## Exceptions (${S.exc.length})`, '', S.exc.length ? mdTable(S.excT) : '_None._', '');
  return out.join('\n');
}

// ---- inline SVG charts: stars and money by week, one per map, strategies as lines (seed 1) -----------------------------
const COLORS = { good: '#1b6ca8', average: '#b35c00', idle: '#6b6b6b', greedy: '#8a2be2' };
const DASH = { good: '', average: '6 3', idle: '2 3', greedy: '10 3 2 3' };
function chart(title, series, key, fmt) {
  const W = 360, H = 150, L = 38, B = 18, T = 6, R = 6;
  const all = series.flatMap((s) => s.pts.map((p) => p[key]));
  if (!all.length) return '';
  const lo = Math.min(0, ...all), hi = Math.max(...all, lo + 1);
  const n = Math.max(...series.map((s) => s.pts.length));
  const x = (i) => L + ((W - L - R) * i) / Math.max(1, n - 1), y = (v) => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  const lines = series.map((s) => `<polyline fill="none" stroke="${COLORS[s.strategy] || '#000'}" stroke-width="1.8" ${DASH[s.strategy] ? `stroke-dasharray="${DASH[s.strategy]}"` : ''} points="${s.pts.map((p, i) => `${x(i).toFixed(1)},${y(p[key]).toFixed(1)}`).join(' ')}"/>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}"><text x="${L}" y="${T + 8}" font-size="10" fill="#333">${esc(title)}</text>`
    + `<line x1="${L}" y1="${y(0)}" x2="${W - R}" y2="${y(0)}" stroke="#bbb"/><line x1="${L}" y1="${T}" x2="${L}" y2="${H - B}" stroke="#bbb"/>`
    + `<text x="${L - 3}" y="${y(hi) + 8}" font-size="9" text-anchor="end">${fmt(hi)}</text><text x="${L - 3}" y="${y(lo)}" font-size="9" text-anchor="end">${fmt(lo)}</text>`
    + `<text x="${W - R}" y="${H - 4}" font-size="9" text-anchor="end">week ${n}</text>${lines}</svg>`;
}
function charts(records) {
  const maps = [...new Set(records.map(mapLabel))].sort();
  return maps.map((m) => {
    const rs = records.filter((r) => mapLabel(r) === m && r.seed === 1 && r.weeks.length).sort(cmpRec);
    if (!rs.length) return '';
    const series = rs.map((r) => ({ strategy: r.strategy, pts: r.weeks }));
    const legend = rs.map((r) => `<span style="color:${COLORS[r.strategy] || '#000'}">&#9632; ${esc(r.strategy)}</span>`).join(' ');
    return `<div class="chart"><h3>${esc(m)} <small>seed 1</small></h3><div class="legend">${legend}</div>${chart('stars', series, 'stars', (v) => Math.round(v))}${chart('money (k€)', series, 'money', (v) => `${Math.round(v / 1000)}k`)}</div>`;
  }).join('');
}

/** the self-contained HTML page */
export function htmlReport(data) {
  const S = sections(data);
  const css = 'body{font:13px/1.4 system-ui,sans-serif;margin:16px;color:#1a1a1a;background:#fff}h1,h2{margin:18px 0 6px}table{border-collapse:collapse;margin:6px 0;font-size:12px}'
    + 'th,td{border:1px solid #d0d0d0;padding:2px 6px;text-align:left;white-space:nowrap}th{background:#eef2f6}td.pass{background:#d7f0dc;color:#0b5a1e;font-weight:600}td.fail{background:#f8d7d7;color:#8a0f0f;font-weight:600}'
    + '.warn{background:#fff3cd;border:1px solid #c79a00;padding:8px;margin:8px 0}.wrap{overflow-x:auto}.chart{display:inline-block;vertical-align:top;margin:6px 12px 6px 0}.chart svg{width:360px;height:150px;display:block}.legend{font-size:12px}pre{background:#f4f4f4;padding:6px;overflow-x:auto}';
  const body = [
    `<h1>Peakside playtest</h1><p>Started ${esc(data.startedAt)} - wall time ${data.wallMs != null ? Math.round(data.wallMs / 100) / 10 : '?'} s - ${data.records.length} games</p>`,
    `<h2>Options</h2><ul>${optLines(data.options).map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`,
    S.ov ? `<div class="warn"><strong>OVERRIDES ACTIVE</strong> - this run does not use the game balance as shipped.<pre>${esc(JSON.stringify(S.ov, null, 2))}</pre></div>` : '',
    `<h2>Targets: ${S.counts.pass} PASS, ${S.counts.fail} FAIL</h2>`, S.targets.length ? `<div class="wrap">${htmlTable(S.tgt)}</div>` : '<p>No target defined.</p>',
    `<h2>Stars and money by week</h2>`, charts(data.records),
    `<h2>By map x strategy (mean over seeds)</h2><div class="wrap">${htmlTable(S.aggT)}</div>`,
    `<h2>Games, per season</h2><div class="wrap">${htmlTable(S.detail)}</div>`,
    `<h2>Payback of assets (median, seasons)</h2><div class="wrap">${htmlTable(S.payback)}</div>`,
    `<h2>Sales per building type (good player)</h2><div class="wrap">${htmlTable(S.services)}</div>`,
    `<h2>First week</h2><div class="wrap">${htmlTable(S.first)}</div>`,
    `<h2>Exceptions (${S.exc.length})</h2>`, S.exc.length ? `<div class="wrap">${htmlTable(S.excT)}</div>` : '<p>None.</p>',
  ].join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Peakside playtest</title><style>${css}</style></head><body>\n${body}\n</body></html>\n`;
}

/** writes <dir>/playtest-<timestamp>.json, latest.json, latest.md, latest.html (md/html skipped when data.jsonOnly) */
export function writeReports(dir, data) {
  fs.mkdirSync(dir, { recursive: true });
  const full = { ...data, aggregates: data.aggregates || aggregate(data.records) };
  const json = JSON.stringify({ options: full.options, startedAt: full.startedAt, wallMs: full.wallMs, records: full.records, aggregates: full.aggregates, targets: full.targets });
  const stamp = String(full.startedAt || new Date().toISOString()).replace(/[:.]/g, '-');
  const files = [path.join(dir, `playtest-${stamp}.json`), path.join(dir, 'latest.json')];
  fs.writeFileSync(files[0], json);
  fs.writeFileSync(files[1], json);
  if (!data.jsonOnly) {
    fs.writeFileSync(path.join(dir, 'latest.md'), markdownReport(full));
    fs.writeFileSync(path.join(dir, 'latest.html'), htmlReport(full));
    files.push(path.join(dir, 'latest.md'), path.join(dir, 'latest.html'));
  }
  return files;
}
