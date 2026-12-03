// Charts for the lab's analysis, as SVG markup (a string), so the same figure is drawn in the app and written
// to the validation report by Node (scripts/rf-validate.mjs). Colours are the app's validated chart tokens
// (--viz-1 … --viz-8 in style.css, .viz scope); a standalone file gets them from STANDALONE_CSS.
// Marks: 2 px lines, dashed for bounds, ≥ 8 px dots, a shaded band for a reference range, recessive grid,
// a legend for two or more series and direct labels at the line ends (at most a few).

export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const fmt = (v, d = 0) => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`;
export function ticks(lo, hi, n = 5) {
  const span = hi - lo || 1, raw = span / n, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= n) || 10 * mag;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}

// series: [{ name, slot (1-8 or 'ink'), pts: [[x, y]], dash, dots (scatter), width, label (direct label) }]
// bands: [{ name, slot, lo: [[x, y]], hi: [[x, y]] }] a shaded range between two curves
// opts: w, h, x [lo, hi], y [lo, hi], xLabel, yLabel, xFmt, log (x), notes [{x, y, text}], vlines [{x, text}]
export function plot(series, { w = 760, h = 300, x, y, xLabel = '', yLabel = '', xFmt, log = false, bands = [], notes = [], vlines = [], legend = true, title = '' } = {}) {
  const m = { l: 50, r: 150, t: 22, b: 36 };
  const allX = series.flatMap((s) => s.pts.map((p) => p[0])), allY = [...series.flatMap((s) => s.pts.map((p) => p[1])), ...bands.flatMap((b) => [...b.lo, ...b.hi].map((p) => p[1]))];
  x = x || [Math.min(...allX), Math.max(...allX)];
  y = y || [Math.floor(Math.min(...allY) / 10) * 10, Math.ceil(Math.max(...allY) / 10) * 10];
  const lx = (v) => Math.log10(Math.max(v, 1e-9));
  const X = log ? (v) => m.l + ((lx(v) - lx(x[0])) / (lx(x[1]) - lx(x[0]))) * (w - m.l - m.r) : (v) => m.l + ((v - x[0]) / (x[1] - x[0] || 1)) * (w - m.l - m.r);
  const Y = (v) => h - m.b - ((v - y[0]) / (y[1] - y[0] || 1)) * (h - m.t - m.b);
  const cy = (v) => Math.max(m.t, Math.min(h - m.b, Y(v)));
  const inX = (v) => v >= x[0] && v <= x[1];
  xFmt = xFmt || ((v) => (Math.abs(x[1]) >= 2000 ? `${fmt(v / 1000, v % 1000 ? 1 : 0)}` : fmt(v)));
  let g = '';
  for (const t of ticks(y[0], y[1], 5)) g += `<line class="viz-grid" x1="${m.l}" x2="${w - m.r}" y1="${Y(t).toFixed(1)}" y2="${Y(t).toFixed(1)}"/><text class="viz-tick" x="${m.l - 6}" y="${(Y(t) + 3.5).toFixed(1)}" text-anchor="end">${fmt(t)}</text>`;
  const xt = log ? Array.from({ length: Math.floor(lx(x[1])) - Math.ceil(lx(x[0])) + 1 }, (_, i) => 10 ** (Math.ceil(lx(x[0])) + i)).flatMap((d) => [d, 2 * d, 5 * d]).filter(inX) : ticks(x[0], x[1], 7);
  for (const t of xt) g += `<text class="viz-tick" x="${X(t).toFixed(1)}" y="${h - m.b + 15}" text-anchor="middle">${xFmt(t)}</text>`;
  g += `<line class="viz-axis" x1="${m.l}" x2="${w - m.r}" y1="${h - m.b}" y2="${h - m.b}"/>`;
  if (xLabel) g += `<text class="viz-label" x="${w - m.r}" y="${h - 4}" text-anchor="end">${esc(xLabel)}</text>`;
  if (yLabel) g += `<text class="viz-label" x="${m.l}" y="${m.t - 8}">${esc(yLabel)}</text>`;
  const col = (slot) => (slot === 'ink' ? 'var(--viz-ink)' : slot === 'mute' ? 'var(--viz-mute)' : `var(--viz-${slot})`);
  let body = '';
  for (const b of bands) {
    const lo = b.lo.filter((p) => inX(p[0])), hi = b.hi.filter((p) => inX(p[0]));
    if (lo.length < 2) continue;
    const d = `M${lo.map((p) => `${X(p[0]).toFixed(1)},${cy(p[1]).toFixed(1)}`).join('L')}L${hi.slice().reverse().map((p) => `${X(p[0]).toFixed(1)},${cy(p[1]).toFixed(1)}`).join('L')}Z`;
    body += `<path d="${d}" style="fill:${col(b.slot)};opacity:0.14"/>`;
  }
  for (const v of vlines) body += `<line class="viz-axis" x1="${X(v.x).toFixed(1)}" x2="${X(v.x).toFixed(1)}" y1="${m.t}" y2="${h - m.b}" stroke-dasharray="3 3"/>${v.text ? `<text class="viz-tick" x="${(X(v.x) + 4).toFixed(1)}" y="${m.t + 10}">${esc(v.text)}</text>` : ''}`;
  // lines: break where a gap is wider than 3× the usual spacing (indoor receivers left out, etc.)
  for (const s of series) {
    const pts = s.pts.filter((p) => inX(p[0]) && Number.isFinite(p[1]));
    if (!pts.length) continue;
    if (s.dots) { for (const p of pts) body += `<circle cx="${X(p[0]).toFixed(1)}" cy="${cy(p[1]).toFixed(1)}" r="${s.r ?? 2.2}" style="fill:${col(s.slot)};opacity:${s.opacity ?? 0.5}"/>`; continue; }
    const gaps = pts.slice(1).map((p, i) => p[0] - pts[i][0]).sort((a, b) => a - b), typ = gaps[gaps.length >> 1] || 1;
    let d = '';
    pts.forEach((p, i) => { const brk = i === 0 || p[0] - pts[i - 1][0] > typ * 3.5; d += `${brk ? 'M' : 'L'}${X(p[0]).toFixed(1)},${cy(p[1]).toFixed(1)}`; });
    body += `<path d="${d}" style="fill:none;stroke:${col(s.slot)};stroke-width:${s.width ?? 2};stroke-linejoin:round;stroke-linecap:round${s.dash ? ';stroke-dasharray:6 4' : ''}${s.opacity ? `;opacity:${s.opacity}` : ''}"/>`;
  }
  // direct labels at the right end, for series that ask for one (spread so they do not collide)
  const ends = series.filter((s) => s.label !== false && !s.dots && s.pts.some((p) => inX(p[0]) && Number.isFinite(p[1]))).map((s) => {
    const p = s.pts.filter((q) => inX(q[0]) && Number.isFinite(q[1])).at(-1);
    return { s, x: X(p[0]), y: cy(p[1]) };
  }).sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 12) ends[i].y = ends[i - 1].y + 12;
  for (const e of ends) body += `<circle class="viz-dot" cx="${e.x.toFixed(1)}" cy="${cy(e.s.pts.filter((q) => inX(q[0]) && Number.isFinite(q[1])).at(-1)[1]).toFixed(1)}" r="4" style="fill:${col(e.s.slot)}"/><text class="viz-end" x="${(w - m.r + 8).toFixed(1)}" y="${(e.y + 3.5).toFixed(1)}">${esc(e.s.short ?? e.s.name)}</text>`;
  for (const n of notes) body += `<text class="viz-note" x="${X(n.x).toFixed(1)}" y="${cy(n.y).toFixed(1)}" text-anchor="${n.anchor ?? 'start'}">${esc(n.text)}</text>`;
  const leg = legend && series.length + bands.length > 1
    ? `<div class="viz-legend">${[...series.map((s) => `<span><i style="background:${col(s.slot)}${s.dash ? ';height:2px' : ''}"></i>${esc(s.name)}</span>`), ...bands.map((b) => `<span><i style="background:${col(b.slot)};opacity:.3"></i>${esc(b.name)}</span>`)].join('')}</div>`
    : '';
  const svg = `<svg class="viz-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(title || yLabel)}">${g}${body}</svg>`;
  return { html: `${leg}<div class="viz-wrap">${svg}</div>`, svg, X, Y, m, x, y, w, h };
}

// the light palette and text styles, for SVG files written outside the app
export const STANDALONE_CSS = `svg{font-family:'IBM Plex Sans',system-ui,sans-serif;background:#fff;--viz-1:#2a78d6;--viz-2:#eb6834;--viz-3:#1baf7a;--viz-4:#eda100;--viz-5:#e87ba4;--viz-6:#008300;--viz-7:#6250d6;--viz-8:#e34948;--viz-ink:#1d1b18;--viz-ink-2:#5f5a52;--viz-mute:#918b82;--viz-grid:#ebe8e2;--viz-axis:#cfc9bf;--viz-surface:#fff}
.viz-grid{stroke:var(--viz-grid);stroke-width:1}.viz-axis{stroke:var(--viz-axis);stroke-width:1}.viz-tick{fill:var(--viz-mute);font-size:10.5px}.viz-label{fill:var(--viz-ink-2);font-size:11px}
.viz-note{fill:var(--viz-ink);font-size:11px;font-weight:500;paint-order:stroke;stroke:#fff;stroke-width:3px}.viz-end{fill:var(--viz-ink);font-size:11px}.viz-dot{stroke:#fff;stroke-width:2}`;
// a standalone SVG file with its legend drawn inside the picture
export function svgFile(series, opts = {}) {
  const lh = 18, items = [...series.map((s) => ({ name: s.name, slot: s.slot, dash: s.dash })), ...(opts.bands || []).map((b) => ({ name: b.name, slot: b.slot, band: true }))];
  const perRow = 3, rows = Math.ceil(items.length / perRow), top = items.length > 1 ? rows * lh + 8 : 0;
  const p = plot(series, { ...opts, legend: false });
  const col = (slot) => (slot === 'ink' ? 'var(--viz-ink)' : slot === 'mute' ? 'var(--viz-mute)' : `var(--viz-${slot})`);
  let leg = '';
  if (items.length > 1) items.forEach((it, i) => {
    const cx = 50 + (i % perRow) * 230, cy = 14 + Math.floor(i / perRow) * lh;
    leg += it.band ? `<rect x="${cx}" y="${cy - 6}" width="16" height="8" style="fill:${col(it.slot)};opacity:.3"/>` : `<line x1="${cx}" x2="${cx + 16}" y1="${cy - 2}" y2="${cy - 2}" style="stroke:${col(it.slot)};stroke-width:2.5${it.dash ? ';stroke-dasharray:5 3' : ''}"/>`;
    leg += `<text class="viz-label" x="${cx + 22}" y="${cy + 2}">${esc(it.name)}</text>`;
  });
  const inner = p.svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
  return resolveVars(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${p.w} ${p.h + top}" width="${p.w}" height="${p.h + top}"><style>${STANDALONE_CSS}</style><rect width="100%" height="100%" fill="#fff"/>${leg}<g transform="translate(0 ${top})">${inner}</g></svg>`);
}
// literal colours in place of the custom properties, so any SVG renderer draws the file
const LIGHT = Object.fromEntries([...STANDALONE_CSS.matchAll(/--(viz-[a-z0-9-]+):(#[0-9a-f]+)/gi)].map((m) => [m[1], m[2]]));
export const resolveVars = (svg) => svg.replace(/var\(--(viz-[a-z0-9-]+)\)/gi, (m, k) => LIGHT[k] ?? m);
