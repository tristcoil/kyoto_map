// Small SVG charts for the radio views: the path profile, the link budget waterfall and the explainer's line
// charts. Colours are CSS custom properties on .viz (style.css), so day and night swap in one place:
//   --viz-1 … --viz-4: series (validated categorical slots, dataviz skill), --viz-ink / --viz-ink-2 / --viz-mute:
//   text, --viz-grid / --viz-axis: hairlines, --viz-terrain / --viz-building / --viz-tree: the profile's ground,
//   --viz-gain / --viz-loss: the waterfall's two directions.
// Marks follow the skill's specs: 2 px lines, ≥ 8 px markers with a 2 px surface ring, hairline solid grids,
// text in ink tokens (never the series colour), a legend for two or more series, hover readouts.

const NS = 'http://www.w3.org/2000/svg';
export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
export const fmt = (v, d = 0) => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`; // real minus sign

// "nice" ticks for an axis
export function ticks(lo, hi, n = 5) {
  const span = hi - lo || 1, raw = span / n, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= n) || 10 * mag;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}
const scale = (d0, d1, r0, r1) => (v) => r0 + ((v - d0) / (d1 - d0 || 1)) * (r1 - r0);

// axes and grid for a plot area; returns { x, y, g } (scales and the svg markup of the frame)
const tickFmt = (v) => fmt(v, Number.isInteger(v) ? 0 : Math.abs(v * 10 - Math.round(v * 10)) < 1e-9 ? 1 : 2);
function frame({ w, h, m, x, y, xTicks, yTicks, xFmt = tickFmt, yFmt = tickFmt, xLabel = '', yLabel = '', log = false }) {
  const X = log ? (v) => m.l + ((Math.log10(v) - Math.log10(x[0])) / (Math.log10(x[1]) - Math.log10(x[0]))) * (w - m.l - m.r) : scale(x[0], x[1], m.l, w - m.r);
  const Y = scale(y[0], y[1], h - m.b, m.t);
  let g = '';
  for (const t of yTicks) g += `<line class="viz-grid" x1="${m.l}" x2="${w - m.r}" y1="${Y(t).toFixed(1)}" y2="${Y(t).toFixed(1)}"/><text class="viz-tick" x="${m.l - 6}" y="${(Y(t) + 3.5).toFixed(1)}" text-anchor="end">${yFmt(t)}</text>`;
  for (const t of xTicks) g += `<text class="viz-tick" x="${X(t).toFixed(1)}" y="${h - m.b + 15}" text-anchor="middle">${xFmt(t)}</text>`;
  g += `<line class="viz-axis" x1="${m.l}" x2="${w - m.r}" y1="${h - m.b}" y2="${h - m.b}"/>`;
  if (xLabel) g += `<text class="viz-label" x="${w - m.r}" y="${h - 4}" text-anchor="end">${esc(xLabel)}</text>`;
  if (yLabel) g += `<text class="viz-label" x="${m.l}" y="${m.t - 8}" text-anchor="start">${esc(yLabel)}</text>`;
  return { X, Y, g };
}

// a hover layer: a transparent rect over the plot; onMove(svgX) returns the readout html and the crosshair x
function hover(svg, tip, plot, onMove) {
  const hit = svg.querySelector('.viz-hit'), cross = svg.querySelector('.viz-cross');
  if (!hit) return;
  const move = (e) => {
    const r = svg.getBoundingClientRect(), vb = svg.viewBox.baseVal;
    const sx = ((e.clientX - r.left) / r.width) * vb.width;
    const out = onMove(Math.max(plot.l, Math.min(plot.r, sx)));
    if (!out) return;
    cross.setAttribute('x1', out.x); cross.setAttribute('x2', out.x); cross.style.opacity = 1;
    tip.innerHTML = out.html; tip.hidden = false;
    const tw = tip.offsetWidth, px = ((out.x / vb.width) * r.width);
    tip.style.left = `${Math.min(r.width - tw - 4, Math.max(4, px + 12))}px`;
  };
  hit.addEventListener('pointermove', move);
  hit.addEventListener('pointerleave', () => { tip.hidden = true; cross.style.opacity = 0; });
}

// ---------------------------------------------------------------- line chart (explainer)
// series: [{ name, slot (1-4), pts: [[x, y]...] }]; opts: x/y domains, labels, log x, markers [{x, y, label}]
export function lineChart(el, series, { w = 640, h = 260, x, y, xLabel, yLabel, xFmt, yFmt, log = false, xTicks, yTicks, markers = [], bands = [], readout } = {}) {
  const m = { l: 46, r: 92, t: 26, b: 34 };
  const xs = series.flatMap((s) => s.pts.map((p) => p[0])), ys = series.flatMap((s) => s.pts.map((p) => p[1]));
  x = x || [Math.min(...xs), Math.max(...xs)];
  y = y || [Math.min(...ys), Math.max(...ys)];
  const F = frame({ w, h, m, x, y, xTicks: xTicks || (log ? [] : ticks(x[0], x[1], 6)), yTicks: yTicks || ticks(y[0], y[1], 5), xFmt, yFmt, xLabel, yLabel, log });
  let body = '';
  for (const b of bands) body += `<rect class="viz-band" style="${b.fill === false ? 'opacity:0' : ''}" x="${F.X(b.x0).toFixed(1)}" y="${m.t}" width="${(F.X(b.x1) - F.X(b.x0)).toFixed(1)}" height="${h - m.t - m.b}"/>${b.label ? `<text class="viz-tick" x="${((F.X(b.x0) + F.X(b.x1)) / 2).toFixed(1)}" y="${m.t + 12}" text-anchor="middle">${esc(b.label)}</text>` : ''}`;
  if (log) for (let e = Math.ceil(Math.log10(x[0])); e <= Math.floor(Math.log10(x[1])); e++) body += `<text class="viz-tick" x="${F.X(10 ** e).toFixed(1)}" y="${h - m.b + 15}" text-anchor="middle">${xFmt ? xFmt(10 ** e) : 10 ** e}</text>`;
  const clipY = (v) => Math.max(m.t, Math.min(h - m.b, v));
  for (const s of series) {
    const d = s.pts.map((p, i) => `${i ? 'L' : 'M'}${F.X(p[0]).toFixed(1)},${clipY(F.Y(p[1])).toFixed(1)}`).join('');
    body += `<path class="viz-line" style="stroke:var(--viz-${s.slot})" d="${d}"/>`;
  }
  // direct labels at the line ends (they supplement the legend)
  const ends = series.map((s) => { const p = s.pts[s.pts.length - 1]; return { s, y: clipY(F.Y(p[1])) }; }).sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 12) ends[i].y = ends[i - 1].y + 12;
  for (const e of ends) body += `<circle class="viz-dot" cx="${(w - m.r).toFixed(1)}" cy="${clipY(F.Y(e.s.pts[e.s.pts.length - 1][1])).toFixed(1)}" r="4" style="fill:var(--viz-${e.s.slot})"/><text class="viz-end" x="${w - m.r + 8}" y="${(e.y + 3.5).toFixed(1)}">${esc(e.s.name)}</text>`;
  for (const k of markers) body += `<circle class="viz-dot" cx="${F.X(k.x).toFixed(1)}" cy="${F.Y(k.y).toFixed(1)}" r="4.5" style="fill:var(--viz-ink)"/>${k.label ? `<text class="viz-note" x="${(F.X(k.x) + 8).toFixed(1)}" y="${(F.Y(k.y) - 8).toFixed(1)}">${esc(k.label)}</text>` : ''}`;
  const legend = series.length > 1 ? `<div class="viz-legend">${series.map((s) => `<span><i style="background:var(--viz-${s.slot})"></i>${esc(s.name)}</span>`).join('')}</div>` : '';
  el.innerHTML = `${legend}<div class="viz-wrap"><svg class="viz-svg" viewBox="0 0 ${w} ${h}" role="img">${F.g}${body}<line class="viz-cross" x1="0" x2="0" y1="${m.t}" y2="${h - m.b}" style="opacity:0"/><rect class="viz-hit" x="${m.l}" y="${m.t}" width="${w - m.l - m.r}" height="${h - m.t - m.b}"/></svg><div class="viz-tip" hidden></div></div>`;
  if (readout) {
    const svg = el.querySelector('svg'), tip = el.querySelector('.viz-tip');
    const inv = log ? (px) => 10 ** (Math.log10(x[0]) + ((px - m.l) / (w - m.l - m.r)) * (Math.log10(x[1]) - Math.log10(x[0]))) : (px) => x[0] + ((px - m.l) / (w - m.l - m.r)) * (x[1] - x[0]);
    hover(svg, tip, { l: m.l, r: w - m.r }, (px) => ({ x: px, html: readout(inv(px)) }));
  }
}

// ---------------------------------------------------------------- path profile
// t: a traced path (src/rf/path.js). Antenna on the left, receiver on the right; heights in m above sea level
// with the Earth's bulge added to the ground (the ray stays straight). The ray is coloured by what it crosses.
// opts.layer: 'all' (terrain, buildings, trees) or 'terrain' (the bare ground, as the terrain pass sees it);
// opts.smooth: the smooth surface P.526 §4.5.2 fits to the profile; opts.samples: where the profile is sampled
export function profileChart(el, t, { w = 640, h = 250, layer = 'all', smooth = false, samples = false, legend = true } = {}) {
  const m = { l: 46, r: 16, t: 26, b: samples ? 46 : 34 };
  const D = t.D, AE = 8494666.667, bare = layer === 'terrain';
  const bulge = (s) => (s * (D - s)) / (2 * AE);
  const pts = t.samples.map((q) => {
    const bul = bulge(q.s);
    return { x: D - q.s, g: q.g + bul, top: (bare ? q.g : q.top) + bul, canopy: !bare && q.canopy > 0.5 ? q.g + q.canopy + bul : null, ray: q.ray, s: q.s, step: q.step, r1: Math.sqrt((t.lam * q.s * (D - q.s)) / D) };
  });
  const ends = [{ x: 0, g: t.tx.ground, top: t.tx.ground, ray: t.tx.h, r1: 0 }, ...pts.slice().reverse(), { x: D, g: t.rx.ground, top: t.rx.ground, ray: t.rx.h, r1: 0 }];
  const sm = t.terrain.smooth;
  const lo = Math.min(...ends.map((p) => p.g), smooth ? Math.min(sm.hst, sm.hsr) : Infinity) - 5;
  const hi = Math.max(t.tx.h, t.rx.h, ...ends.map((p) => Math.max(p.top, p.canopy || 0, p.ray + p.r1))) + 8;
  const km = D >= 1500;
  const F = frame({ w, h, m, x: [0, D], y: [lo, hi], xTicks: ticks(0, D, 6), yTicks: ticks(lo, hi, 4), xFmt: (v) => (km ? `${(v / 1000).toFixed(v % 1000 ? 1 : 0)}` : `${Math.round(v)}`), xLabel: km ? 'km from the antenna' : 'm from the antenna', yLabel: 'm above sea level' });
  const P = (x, y) => `${F.X(x).toFixed(1)},${F.Y(y).toFixed(1)}`;
  const base = F.Y(lo);
  // the ground, then buildings and canopy above it
  const ground = `M${F.X(0).toFixed(1)},${base.toFixed(1)}L${ends.map((p) => P(p.x, p.g)).join('L')}L${F.X(D).toFixed(1)},${base.toFixed(1)}Z`;
  let blds = '', trees = '';
  for (let i = 0; i < ends.length - 1; i++) {
    const a = ends[i], b = ends[i + 1];
    if (a.top > a.g + 0.5) blds += `<path class="viz-building" d="M${P(a.x, a.g)}L${P(a.x, a.top)}L${P(b.x, a.top)}L${P(b.x, b.g)}Z"/>`;
    if (a.canopy && a.canopy > a.top + 0.5) trees += `<path class="viz-tree" d="M${P(a.x, a.top)}L${P(a.x, a.canopy)}L${P(b.x, a.canopy)}L${P(b.x, b.top)}Z"/>`;
  }
  // first Fresnel zone around the direct ray
  const up = ends.map((p) => P(p.x, p.ray + p.r1)), dn = ends.slice().reverse().map((p) => P(p.x, p.ray - p.r1));
  const fresnel = `<path class="viz-fresnel" d="M${up.join('L')}L${dn.join('L')}Z"/>`;
  // the direct ray, in the colour of what it passes through (line of sight / buildings / hills)
  let ray = '';
  for (let i = 0; i < ends.length - 1; i++) {
    const a = ends[i], cls = a.ray < a.g ? 'hills' : a.ray < a.top ? 'buildings' : 'los';
    ray += `<line class="viz-ray viz-ray-${cls}" x1="${F.X(a.x).toFixed(1)}" y1="${F.Y(a.ray).toFixed(1)}" x2="${F.X(ends[i + 1].x).toFixed(1)}" y2="${F.Y(ends[i + 1].ray).toFixed(1)}"/>`;
  }
  // the smooth curved surface fitted to the terrain (P.526 eq. 58-63), heights at the receiver (t) and antenna (r)
  let smoothLine = '';
  if (smooth) {
    const sp = [];
    for (let i = 0; i <= 40; i++) { const x = (D * i) / 40, sR = D - x; sp.push(P(x, sm.hsr + ((sm.hst - sm.hsr) * x) / D + bulge(sR))); }
    smoothLine = `<path class="viz-smooth" d="M${sp.join('L')}"/><text class="viz-note" x="${F.X(D * 0.5).toFixed(1)}" y="${(F.Y(sm.hsr + (sm.hst - sm.hsr) * 0.5 + bulge(D / 2)) + 14).toFixed(1)}" text-anchor="middle">fitted smooth surface</text>`;
  }
  // the Bullington construction (over terrain + buildings, or the bare terrain): horizon lines and their meeting
  // point, or the point with the largest ν on a line-of-sight path
  let bull = '';
  const B = bare ? t.terrain.ba : t.dsm, clipId = `pc${Math.random().toString(36).slice(2, 8)}`;
  if (B.point && (B.point.v > -0.78 || !B.los)) {
    const bx = D - B.point.d * 1000, by = B.point.h, inside = by <= hi && by >= lo;
    const name = B.los ? 'Largest ν' : 'Bullington point';
    if (!B.los) bull += `<path class="viz-horizon" clip-path="url(#${clipId})" d="M${P(D, t.rx.h)}L${P(bx, by)}L${P(0, t.tx.h)}"/>`;
    const lx = F.X(bx), anchor = lx > w * 0.7 ? 'end' : 'start', dx = anchor === 'end' ? -8 : 8;
    bull += inside
      ? `<circle class="viz-dot" cx="${lx.toFixed(1)}" cy="${F.Y(by).toFixed(1)}" r="4.5" style="fill:var(--viz-ink)"/><text class="viz-note" x="${(lx + dx).toFixed(1)}" y="${(F.Y(by) - 9).toFixed(1)}" text-anchor="${anchor}">${name}, ν = ${fmt(B.point.v, 2)}</text>`
      : `<text class="viz-note" x="${(lx + dx).toFixed(1)}" y="${m.t + 12}" text-anchor="${anchor}">${name} ${Math.round(by)} m up, off the chart: ν = ${fmt(B.point.v, 1)}</text>`;
  } else if (B.point) {
    bull += `<text class="viz-note" x="${F.X(D * 0.5).toFixed(1)}" y="${m.t + 12}" text-anchor="middle">clear: the closest point has ν = ${fmt(B.point.v, 2)} (loss starts at −0.78)</text>`;
  }
  // where the profile is sampled: 5 m steps on the fine grid near the receiver, up to 20 m on the coarse one
  let ticksS = '';
  if (samples) {
    const y0 = h - m.b + 22;
    for (const q of pts) ticksS += `<line class="${q.step > 7.5 ? 'viz-samp-c' : 'viz-samp-f'}" x1="${F.X(q.x).toFixed(1)}" x2="${F.X(q.x).toFixed(1)}" y1="${y0}" y2="${y0 + 7}"/>`;
    ticksS += `<text class="viz-tick" x="${m.l}" y="${y0 + 18}">${pts.length} samples: fine 5 m grid near the receiver, coarse 20 m grid farther out</text>`;
  }
  const term = `<path class="viz-term" d="M${F.X(0) - 5},${F.Y(t.tx.h) + 7}L${F.X(0)},${F.Y(t.tx.h) - 3}L${F.X(0) + 5},${F.Y(t.tx.h) + 7}Z"/><line class="viz-mast" x1="${F.X(0)}" x2="${F.X(0)}" y1="${F.Y(t.tx.h)}" y2="${F.Y(t.tx.ground)}"/>
    <circle class="viz-dot" cx="${F.X(D).toFixed(1)}" cy="${F.Y(t.rx.h).toFixed(1)}" r="4.5" style="fill:var(--viz-ink)"/>
    <text class="viz-note" x="${F.X(0) + 9}" y="${F.Y(t.tx.h) - 6}">Antenna, ${t.tx.hAg.toFixed(0)} m up</text>
    <text class="viz-note" x="${F.X(D) - 9}" y="${F.Y(t.rx.h) - 9}" text-anchor="end">${t.indoor ? 'Indoors' : 'Street'}, ${(t.rx.h - t.rx.ground).toFixed(1)} m</text>`;
  const keys = bare ? '<span><i class="viz-k-terrain"></i>Ground</span>' : '<span><i class="viz-k-terrain"></i>Ground</span><span><i class="viz-k-building"></i>Buildings</span><span><i class="viz-k-tree"></i>Trees</span>';
  el.innerHTML = `${legend ? `<div class="viz-legend">${keys}<span><i class="viz-k-fresnel"></i>First Fresnel zone</span><span><i class="viz-k-los"></i>Clear ray</span>${bare ? '' : '<span><i class="viz-k-bld"></i>Through buildings</span>'}<span><i class="viz-k-hill"></i>Through hills</span>${smooth ? '<span><i class="viz-k-smooth"></i>Smooth surface</span>' : ''}</div>` : ''}
    <div class="viz-wrap"><svg class="viz-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="Path profile from the antenna to the spot"><defs><clipPath id="${clipId}"><rect x="${m.l}" y="${m.t}" width="${w - m.l - m.r}" height="${h - m.t - m.b}"/></clipPath></defs>${F.g}<path class="viz-terrain" d="${ground}"/>${blds}${trees}${smoothLine}${fresnel}${ray}${bull}${term}${ticksS}<line class="viz-cross" x1="0" x2="0" y1="${m.t}" y2="${h - m.b}" style="opacity:0"/><rect class="viz-hit" x="${m.l}" y="${m.t}" width="${w - m.l - m.r}" height="${h - m.t - m.b}"/></svg><div class="viz-tip" hidden></div></div>`;
  const svgEl = el.querySelector('svg'), tip = el.querySelector('.viz-tip');
  hover(svgEl, tip, { l: m.l, r: w - m.r }, (px) => {
    const xv = ((px - m.l) / (w - m.l - m.r)) * D;
    let best = ends[0];
    for (const p of ends) if (Math.abs(p.x - xv) < Math.abs(best.x - xv)) best = p;
    const clear = best.r1 > 0 ? (best.ray - best.top) / best.r1 : null;
    return {
      x: F.X(best.x).toFixed(1),
      html: `<b>${best.x >= 1000 ? `${(best.x / 1000).toFixed(2)} km` : `${Math.round(best.x)} m`}</b> from the antenna<br>Ground ${best.g.toFixed(1)} m${best.top > best.g + 0.5 ? `, roof ${best.top.toFixed(1)} m` : ''}<br>Ray ${best.ray.toFixed(1)} m${clear !== null ? `, ${clear >= 0 ? `${clear.toFixed(2)} Fresnel radii above` : `${(-clear).toFixed(2)} Fresnel radii below`} the obstacle` : ''}`,
    };
  });
}

// ---------------------------------------------------------------- link budget waterfall
// rows: [{ label, sub, value (dB, signed; first row = start level in dBm), kind: 'start'|'step'|'total' }]
export function waterfall(el, rows, { w = 330, rowH = 26 } = {}) {
  let run = 0;
  const steps = rows.map((r) => {
    if (r.kind === 'start') { run = r.value; return { ...r, a: 0, b: r.value }; }
    if (r.kind === 'total') return { ...r, a: 0, b: run };
    const a = run; run += r.value; return { ...r, a, b: run };
  });
  const vals = steps.flatMap((s) => (s.kind === 'step' ? [s.a, s.b] : [s.b]));
  const lo = Math.min(...vals, -130), hi = Math.max(...vals, 0);
  const m = { l: 150, r: 52 }, X = scale(lo, hi, m.l, w - m.r);
  const h = rows.length * rowH + 22;
  let body = '';
  for (const t of ticks(lo, hi, 4)) body += `<line class="viz-grid" x1="${X(t).toFixed(1)}" x2="${X(t).toFixed(1)}" y1="4" y2="${h - 18}"/><text class="viz-tick" x="${X(t).toFixed(1)}" y="${h - 5}" text-anchor="middle">${fmt(t)}</text>`;
  steps.forEach((s, i) => {
    const y = 4 + i * rowH, bh = Math.min(14, rowH - 10);
    const x0 = s.kind === 'step' ? Math.min(X(s.a), X(s.b)) : Math.min(X(0), X(s.b)), x1 = s.kind === 'step' ? Math.max(X(s.a), X(s.b)) : Math.max(X(0), X(s.b));
    const cls = s.kind === 'step' ? (s.value >= 0 ? 'viz-gain' : 'viz-loss') : 'viz-totalbar';
    const wd = Math.max(1.5, x1 - x0);
    body += `<text class="viz-row${s.sec ? ' viz-rowlink' : ''}" ${s.sec ? `data-sec="${s.sec}" tabindex="0" role="link"` : ''} x="0" y="${y + bh / 2 + 4}">${esc(s.label)}</text>${s.sub ? `<text class="viz-rowsub" x="0" y="${y + bh / 2 + 15}">${esc(s.sub)}</text>` : ''}`;
    body += `<rect class="${cls}" x="${x0.toFixed(1)}" y="${y}" width="${wd.toFixed(1)}" height="${bh}" rx="2"/>`;
    const v = s.kind === 'step' ? `${s.value >= 0 ? '+' : '−'}${Math.abs(s.value).toFixed(1)}` : `${fmt(s.b, 1)}`;
    body += `<text class="viz-val${s.kind === 'total' ? ' viz-val-total' : ''}" x="${w}" y="${y + bh / 2 + 4}" text-anchor="end">${v}</text>`;
  });
  el.innerHTML = `<svg class="viz-svg" viewBox="0 0 ${w} ${h}" role="table" aria-label="Link budget">${body}</svg>`;
}

// a whole SVG's markup, for figures built by hand (explainer diagrams)
export function svg(w, h, inner, label = '') { return `<svg class="viz-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}">${inner}</svg>`; }
export { NS };
