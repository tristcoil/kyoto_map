// What each analysis chart draws: the simulation and the references for a line, in fixed colours per
// reference (colour follows the model, never its rank), plus the comparison table. Shared by the lab and
// the validation report (scripts/rf-validate.mjs).

import { plot, svgFile } from './plot.js';
import { compare, binStats } from './analysis.js';
import * as R from './reference.js';

// [chart colour slot, dashed, short label for the line end]
export const STYLE = {
  model: [1, false, 'Simulation'],
  pe: [2, false, 'Exact 2D, reflecting'],
  pe0: [7, false, 'Exact 2D, no reflection'],
  knife: [3, false, 'Knife edge'],
  knifeJ: ['mute', true, 'J(ν)'],
  deygout: [3, false, 'Deygout'],
  ep: [4, false, 'Epstein–Peterson'],
  bull: ['mute', true, 'Bullington'],
  rounded: [5, false, 'Rounded crest'],
  screen3d: [6, false, 'Kirchhoff 3D'],
  p526s: [4, true, 'P.526 §5.1 thin'],
  pe3d: [8, false, 'Exact roof + sides'],
  tworay: [4, false, 'Two rays, ideal'],
  tworayG: [3, false, 'Two rays, land'],
  rma: [5, true, 'RMa LoS'],
  earth: [3, true, 'P.526 sphere'],
  wi: [3, true, 'Walfisch–Ikegami'],
  p1411: [6, false, 'P.1411'],
  uma: [4, false, 'UMa NLoS'],
  umaLos: [4, true, 'UMa LoS'],
  hata: [5, false, 'Hata'],
  p833: [3, false, 'P.833'],
  o2i: [3, false, '3GPP O2I'],
  pattern: [3, true, 'Closed form'],
  p2108: [5, false, 'P.2108'],
  flat: ['mute', true, 'No relief'],
};
// which references a scenario compares numerically, and the receivers that count (m from the antenna)
// ('earth' is the model's own smooth-Earth code: drawn, never compared)
const COMPARE = ['pe', 'pe0', 'knife', 'deygout', 'ep', 'rounded', 'pe3d', 'p526s', 'screen3d', 'tworayG', 'wi', 'p1411', 'uma', 'hata', 'p833', 'o2i', 'p2108', 'flat', 'pattern'];

export function lineChart(lab, line, m, refs, { w = 760, h = 300, standalone = false } = {}) {
  const km = m.D >= 3000;
  const antenna = lab.geo.refs.pattern;
  const field = antenna ? 'rsrp' : 'excess';
  const series = [];
  for (const [k, r] of Object.entries(refs)) {
    const [slot, dash, short] = STYLE[k] || ['mute', true, k];
    series.push({ name: r.name, short, slot, dash, pts: r.pts, width: 1.75 });
  }
  // the simulation last, on top; indoor receivers apart (they carry the entry loss)
  const out = m.pts.filter((q) => !q.indoor).map((q) => [q.d, q[field]]);
  const inn = m.pts.filter((q) => q.indoor).map((q) => [q.d, q[field]]);
  series.push({ name: 'Simulation (this model)', short: 'Simulation', slot: 1, pts: out, width: 2.5 });
  if (inn.length) series.push({ name: 'Simulation, indoors', short: 'Indoors', slot: 1, pts: inn, dots: true, r: 2.6, opacity: 0.9, label: false });
  const vals = series.flatMap((s) => s.pts.map((p) => p[1])).filter(Number.isFinite);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (!antenna) { lo = Math.max(-15, Math.floor(lo / 10) * 10); hi = Math.min(antenna ? hi : 120, Math.ceil(hi / 10) * 10 + 5); }
  else { lo = Math.floor(lo / 10) * 10; hi = Math.ceil(hi / 10) * 10; }
  const vlines = (lab.geo.edges || []).map((e) => ({ x: Math.hypot(e.x - m.sec.x, e.z - m.sec.z), text: 'crest' }));
  const opts = {
    w, h, x: [0, m.D], y: [lo, hi],
    xLabel: km ? 'km from the antenna' : 'm from the antenna',
    yLabel: antenna ? 'Received power, RSRP (dBm)' : 'Loss beyond free space (dB)',
    xFmt: km ? (v) => `${(v / 1000).toFixed(v % 1000 ? 1 : 0)}` : (v) => `${Math.round(v)}`,
    vlines,
  };
  return standalone ? svgFile(series, opts) : plot(series, opts);
}

// the city's cloud: every sampled street spot's loss beyond free space, against distance, with the medians of
// the empirical models
export function cloudChart(lab, pts, { w = 760, h = 300, standalone = false } = {}) {
  const f = lab.band.f, fGHz = f / 1000, hBS = lab.secs[0].hAg, ds = [];
  for (let d = 40; d <= 2200; d *= 1.08) ds.push(d);
  const ex = (pl, d) => pl - R.fspl(Math.hypot(d, hBS - lab.rxH), f);
  const bins = binStats(pts, 'excess');
  const series = [
    { name: 'Simulated street spots', slot: 1, pts: pts.map((p) => [p.d, p.excess]), dots: true, r: 1.8, opacity: 0.35, label: false },
    { name: '3GPP UMa NLoS (median)', short: 'UMa NLoS', slot: 4, pts: ds.map((d) => [d, ex(R.uma(Math.hypot(d, hBS - 1.5), fGHz, hBS), d)]), width: 2 },
    { name: '3GPP UMa LoS', short: 'UMa LoS', slot: 4, dash: true, pts: ds.map((d) => [d, ex(R.uma(Math.hypot(d, hBS - 1.5), fGHz, hBS, 1.5, true), d)]), width: 1.75 },
    { name: f <= 1500 ? 'Okumura–Hata' : f <= 2000 ? 'COST-231 Hata' : 'COST-231 Hata (beyond its 2 GHz range)', short: 'Hata', slot: 5, pts: ds.filter((d) => d >= 1000).map((d) => [d, ex(R.hata(d, f, hBS), d)]), width: 1.75 },
    { name: 'COST-231 Walfisch–Ikegami (8.7 dB optimistic)', short: 'Walfisch–Ikegami', slot: 3, dash: true, pts: ds.map((d) => [d, ex(R.cost231WI(d, f, { hBase: hBS, hRoof: 20, w: 20, b: 50, phi: 45 }), d)]), width: 1.5 },
    { name: 'Simulation, median by distance', short: 'Simulation median', slot: 'ink', pts: bins.map((b) => [b.d, b.median]), width: 2.5 },
  ];
  const opts = { w, h, x: [40, 2200], y: [-10, 80], log: true, xLabel: 'm from the antenna (log)', yLabel: 'Loss beyond free space (dB)', xFmt: (v) => (v >= 1000 ? `${v / 1000}k` : `${v}`) };
  return { chart: standalone ? svgFile(series, opts) : plot(series, opts), bins };
}

// numbers for the comparison table: each reference against the simulation over the receivers both have
export function compareAll(lab, m, refs, { dMin = 150, line = null } = {}) {
  const antenna = !!lab.geo.refs.pattern;
  const rows = [];
  // a line-of-sight street is judged against the line-of-sight model, not the non-line-of-sight medians
  const keys = line?.los ? ['umaLos', ...COMPARE.filter((k) => k !== 'uma' && k !== 'hata' && k !== 'wi')] : COMPARE;
  for (const k of keys) {
    if (!refs[k]) continue;
    const c = compare(m, refs[k], { field: antenna ? 'rsrp' : 'excess', dMin, filter: k === 'o2i' ? (q) => q.indoor : (q) => !q.indoor });
    if (c) rows.push({ key: k, name: refs[k].name, ...c });
  }
  return rows;
}
