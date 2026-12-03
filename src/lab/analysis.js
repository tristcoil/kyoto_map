// The lab's analysis: the simulation's loss along a scenario's analysis line, traced on the CPU exactly as the
// GPU computes the map (src/rf/path.js), next to the references that hold for that geometry. Everything is
// compared as excess loss over free space (path loss − free-space loss, dB), so antenna patterns and power
// drop out and one number means the same thing for every model.

import { tracePath } from '../rf/path.js';
import * as P from '../rf/physics.js';
import * as R from './reference.js';
import { profileAlong, buildLab } from './world.js';
import { sideRuns } from './pe.js';

const lg = Math.log10;

// the simulation at receivers along a line (every map cell, from 20 m)
export function modelAlong(lab, line, { step = null, d0 = 20 } = {}) {
  const sec = lab.secs[line.site ?? 0];
  const from = line.from ?? [sec.x, sec.z], to = line.to; // a line may start beside the mast (a street's axis)
  const D = Math.hypot(to[0] - from[0], to[1] - from[1]), ux = (to[0] - from[0]) / D, uz = (to[1] - from[1]) / D;
  step = step ?? lab.grid;
  const pts = [];
  for (let d = d0; d <= D; d += step) {
    const x = from[0] + ux * d, z = from[1] + uz * d;
    const t = tracePath(lab, sec, x, z, { exact: true });
    pts.push({
      d, x, z, indoor: t.indoor, d3: t.d3, fspl: t.fspl, pl: t.pl, rsrp: t.rsrp, excess: t.pl - t.fspl,
      Lt: t.Lt, LtLarge: t.LtLarge, LtLoc: t.LtLoc, Eb: t.Eb, Es: t.Es, Eu: t.Eu, Lveg: t.foliage.L, veg: t.foliage.depth, bel: t.bel, Lin: t.Lin, dIn: t.dIn,
      ant: t.antenna.a, eirp: t.antenna.eirp, los: t.dsm.los, v: t.dsm.point?.v ?? null, hRx: t.rx.h, hTx: t.tx.h, gRx: t.rx.ground,
    });
  }
  return { sec, from, to, D, ux, uz, pts };
}

// the parabolic-equation march for a line, as a plain spec (src/lab/pe.js runSpec, possibly in a worker)
export function peSpecFor(lab, line, { dx = null, quality = 'normal' } = {}) {
  const sec = lab.secs[line.site ?? 0];
  const prof = profileAlong(lab, [sec.x, sec.z], line.to, 1);
  let datum = Infinity, hi = -Infinity;
  for (let i = 0; i < prof.n; i++) { datum = Math.min(datum, prof.ground[i]); hi = Math.max(hi, prof.top[i], prof.cTop[i]); }
  const rel = (a) => Float64Array.from(a, (v) => v - datum);
  const hasCanopy = prof.cTop.some((v) => v > 0);
  const fine = lab.surface.cell <= 5 && lab.geo.buildings.length;
  const D = prof.D;
  return {
    fMHz: lab.band.f, hs: sec.hAbs - datum, xMax: D, step: 1,
    dx: dx ?? (D > 15000 ? 10 : fine ? 1 : quality === 'fast' ? 4 : 2),
    zTop: Math.max(hi - datum, sec.hAbs - datum) + Math.max(140, 0.012 * D),
    top: rel(prof.top), terrain: rel(prof.ground),
    cBot: hasCanopy ? Float64Array.from(prof.cBot, (v) => (v > 0 ? v - datum : 0)) : null,
    cTop: hasCanopy ? Float64Array.from(prof.cTop, (v) => (v > 0 ? v - datum : 0)) : null,
    gamma: 0.45 * (lab.band.f / 1000) ** 0.284, // the simulation's own short-depth foliage rate (Weissberger), dB/m
    hr: lab.rxH, ae: D > 15000 ? P.AE : Infinity, every: D > 15000 ? 50 : lab.grid, beam: 40,
    // without the ground plane there is no Earth to curve: the no-reflection run is only for short paths
    groundMode: 'reflect', base: 0, flatBase: D <= 15000 && flatBase(prof, datum),
    side: sideGeometry(lab, line, sec),
  };
}

// for a scenario with one isolated building (single-building): its footprint in the frame of the path (range from
// the antenna, signed offset across it), for the horizontal runs around its two sides. The block in each run follows
// the footprint's true outline on that side (a rotated square is a diamond, not its bounding box)
function sideGeometry(lab, line, sec) {
  const e = lab.geo.edges?.[0], b = lab.geo.buildings?.[0];
  if (!e?.width || !b || lab.geo.buildings.length !== 1 || lab.params?.Hr > 0) return null; // the side runs assume flat ground
  const ux = line.to[0] - sec.x, uz = line.to[1] - sec.z, L = Math.hypot(ux, uz), dx = ux / L, dz = uz / L;
  const c = Math.cos(b.a || 0), s = Math.sin(b.a || 0), poly = [];
  for (const [u, v] of [[-b.w / 2, -b.d / 2], [b.w / 2, -b.d / 2], [b.w / 2, b.d / 2], [-b.w / 2, b.d / 2]]) {
    const X = b.x + u * c - v * s - sec.x, Z = b.z + u * s + v * c - sec.z;
    poly.push([X * dx + Z * dz, -X * dz + Z * dx]);
  }
  const vs = poly.map((p) => p[1]), sym = Math.abs(Math.max(...vs) + Math.min(...vs)) < 0.5;
  return { x0: Math.min(...poly.map((p) => p[0])), x1: Math.max(...poly.map((p) => p[0])), w: Math.max(...vs.map(Math.abs)), poly, sym };
}
// a full set of PE runs for a line (Node): reflecting ground, no ground reflection, and the side runs when there are
export function peAll(spec, run) {
  const pe = peBoth(spec, run);
  if (spec.side) pe.side = sideRuns(spec);
  return pe;
}

// does the profile have a flat base level (open ground around the obstacles)? Then the PE can also run without
// the ground reflection (src/lab/pe.js groundMode 'none')
function flatBase(prof, datum) {
  let n = 0;
  for (let i = 0; i < prof.n; i++) if (Math.abs(prof.ground[i] - datum) < 0.5) n++;
  return n > prof.n * 0.4;
}
// both PE runs for a line: reflecting ground, and (where there is a flat base) no ground reflection
export function peBoth(spec, run) {
  const pe = run(spec);
  if (spec.flatBase) pe.none = run({ ...spec, groundMode: 'none' });
  return pe;
}

// interpolate a PE result at distance d (first receiver)
export function peAt(pe, d) {
  const xs = pe.x;
  if (d < xs[0] || d > xs[xs.length - 1]) return null;
  let i = Math.min(xs.length - 2, Math.max(0, Math.floor((d - xs[0]) / (xs[1] - xs[0]))));
  while (i < xs.length - 2 && xs[i + 1] < d) i++;
  const t = (d - xs[i]) / (xs[i + 1] - xs[i] || 1);
  return pe.A[i][0] * (1 - t) + pe.A[i + 1][0] * t;
}

// the closed-form and empirical references at the model's receivers. Returns { key: { name, pts: [[d, dB]] } }
export function referencesAlong(lab, line, m, pe = null) {
  const refs = lab.geo.refs || {}, f = lab.band.f, fGHz = f / 1000, lam = R.lambda(f), sec = m.sec;
  const out = {};
  const add = (key, name, fn, filter = (q) => !q.indoor) => {
    const pts = [];
    for (const q of m.pts) { if (!filter(q)) continue; const v = fn(q); if (v !== null && Number.isFinite(v)) pts.push([q.d, v]); }
    out[key] = { name, pts };
  };
  const hBS = sec.hAg;
  const pe0 = pe?.none ?? null;
  if (pe) add('pe', 'Exact 2D, reflecting ground', (q) => peAt(pe, q.d));
  if (pe0) add('pe0', 'Exact 2D, no ground reflection', (q) => peAt(pe0, q.d));
  if (refs.twoRay) {
    add('tworay', 'Two rays, Γ = −1', (q) => R.twoRay(q.d, sec.hAbs - q.gRx, q.hRx - q.gRx, f, 'pec'));
    add('tworayG', 'Two rays, average ground', (q) => R.twoRay(q.d, sec.hAbs - q.gRx, q.hRx - q.gRx, f, { eps: 15, sigma: 0.005, pol: 'V' }));
  }
  if (refs.rma) add('rma', '3GPP rural macro LoS', (q) => R.rmaLos(q.d3, fGHz, hBS, lab.rxH) - q.fspl);
  // P.526 §3 smooth Earth: drawn for orientation; it is the simulation's own code (src/rf/physics.js), so it is not
  // compared (the independent check over the curved Earth is the parabolic equation)
  if (refs.earth) add('earth', 'P.526 smooth Earth (the model’s own code)', (q) => P.sphericalEarth(q.d, sec.hAbs - q.gRx, q.hRx - q.gRx, f));
  const edges = (lab.geo.edges || []).map((e) => ({ ...e, d: Math.hypot(e.x - sec.x, e.z - sec.z) }));
  const lineH = (q, d) => sec.hAbs + ((q.hRx - sec.hAbs) * d) / q.d; // height of the direct ray at distance d
  // the single-edge and thin-screen references assume nothing else in the way (not with the ridge option)
  const alone = !(lab.params?.Hr > 0);
  if (refs.knife && edges.length && alone) {
    const e = edges[0];
    add('knife', 'Ideal knife edge (exact)', (q) => (q.d > e.d + 5 ? R.knifeEdgeExact(R.nuOf(e.top - lineH(q, e.d), e.d, q.d - e.d, lam)) : null));
    add('knifeJ', 'Knife edge, P.526 J(ν)', (q) => (q.d > e.d + 5 ? R.knifeEdgeJ(R.nuOf(e.top - lineH(q, e.d), e.d, q.d - e.d, lam)) : null));
  }
  if (refs.rounded && edges.length) {
    const e = edges[0];
    // P.526-16 §4.2: d1, d2 and h are measured to the vertex where the two horizon rays meet above the obstacle, from
    // the scenario's true ground (every 2 m); R is the crest's radius of curvature
    const vertex = (q) => {
      let St = -Infinity, Sr = -Infinity;
      for (let d = 2; d < q.d - 1; d += 2) {
        const h = lab.geo.ground(m.from[0] + m.ux * d, m.from[1] + m.uz * d);
        St = Math.max(St, (h - sec.hAbs) / d); Sr = Math.max(Sr, (h - q.hRx) / (q.d - d));
      }
      const dv = (q.hRx - sec.hAbs + Sr * q.d) / (St + Sr);
      return { d: dv, h: sec.hAbs + St * dv };
    };
    add('rounded', 'Rounded crest, P.526 §4.2', (q) => {
      if (q.d <= e.d + 400) return null;
      const v = vertex(q);
      return R.roundedObstacle(v.h - lineH(q, v.d), v.d, q.d - v.d, e.R, lam);
    });
  }
  if (refs.multi && edges.length > 1) {
    const ed = (q) => edges.filter((e) => e.d < q.d - 5).map((e) => ({ d: e.d, h: e.top }));
    const ok = (q) => ed(q).length === edges.length;
    add('deygout', 'Deygout', (q) => (ok(q) ? R.deygout(ed(q), sec.hAbs, q.hRx, q.d, lam) : null));
    add('ep', 'Epstein–Peterson', (q) => (ok(q) ? R.epsteinPeterson(ed(q), sec.hAbs, q.hRx, q.d, lam) : null));
    add('bull', 'Bullington, no correction', (q) => (ok(q) ? R.bullingtonPlain(ed(q), sec.hAbs, q.hRx, q.d, lam) : null));
  }
  if (refs.screen3d && edges.length && alone) {
    const e = edges[0];
    // the building as a screen at its centre: its lateral edges where the footprint (turned as the building is)
    // reaches across the path on each side, top above it
    const sg = sideGeometry(lab, line, sec), vs = sg ? sg.poly.map((p) => p[1]) : null;
    const yR = vs ? Math.min(...vs) : -e.width / 2, yL = vs ? Math.max(...vs) : e.width / 2;
    const f3 = (q) => (q.d > e.d + e.depth / 2 + 5 ? R.finiteScreen(yR, yL, e.top - lineH(q, e.d), e.d, q.d - e.d, lam) : null);
    add('screen3d', `Kirchhoff 3D, thin screen ${Math.round(yL - yR)} m wide`, f3);
    // the solid building, each path exact in its own plane (2D, not a 3D field): the roof (vertical PE, no ground
    // reflection) and the two sides (horizontal PE round each side of the true footprint), added as powers as P.526
    // §5.1 adds its three edges (the average over the side fringes, which a 10 m cell sees)
    if (pe?.none && pe?.side) add('pe3d', 'Exact 2D roof + exact 2D sides', (q) => {
      const top = peAt(pe.none, q.d), l = peAt(pe.side.left, q.d), r = peAt(pe.side.right, q.d);
      return top === null || l === null || r === null || q.d <= e.d + e.depth / 2 + 5 ? null : -10 * lg(10 ** (-top / 10) + 10 ** (-l / 10) + 10 ** (-r / 10));
    });
    // ITU-R P.526-16 §5.1 for the same screen: the roof and the two side edges as knife edges, added as powers
    add('p526s', 'P.526 §5.1, thin screen', (q) => {
      if (q.d <= e.d + e.depth / 2 + 5) return null;
      const k = Math.sqrt((2 / lam) * (1 / e.d + 1 / (q.d - e.d)));
      return R.finiteWidthScreen((e.top - lineH(q, e.d)) * k, yL * k, -yR * k).av;
    });
  }
  if (refs.wi) {
    const w = refs.wi;
    add('wi', 'COST-231 Walfisch–Ikegami (8.7 dB optimistic)', (q) => (q.d >= 20 ? R.cost231WI(q.d, f, { hBase: hBS, hRoof: w.hRoof, hMobile: lab.rxH, w: w.w, b: w.b, phi: w.phi }) - q.fspl : null));
    // ITU-R P.1411 needs roofs of similar height: only where the scenario says so (rows)
    if (w.p1411) add('p1411', 'ITU-R P.1411 over roof-tops', (q) => (q.d >= 20 ? R.p1411NLoS1(q.d3, f, { h1: hBS, h2: lab.rxH, hr: w.hRoof, w: w.w, b: w.b, phi: w.phi, l: Math.max(20, q.d - w.x0) }) - q.fspl : null));
  }
  if (refs.uma) {
    add('uma', '3GPP UMa NLoS (median)', (q) => R.uma(q.d3, fGHz, Math.min(150, Math.max(10, hBS)), lab.rxH) - q.fspl);
    add('umaLos', '3GPP UMa LoS', (q) => R.uma(q.d3, fGHz, Math.min(150, Math.max(10, hBS)), lab.rxH, true) - q.fspl);
  }
  // Okumura–Hata (150–1500 MHz) and COST-231 Hata (1500–2000 MHz) are defined from 1 km; above 2 GHz it is drawn as
  // an extrapolation and named so
  if (refs.hata) add('hata', f <= 1500 ? 'Okumura–Hata' : f <= 2000 ? 'COST-231 Hata' : 'COST-231 Hata (beyond its 2 GHz range)', (q) => (q.d >= 1000 ? R.hata(q.d, f, hBS, lab.rxH) - q.fspl : null));
  if (refs.foliage) {
    // ITU-R P.833-10 §2.1 (eq. 1) is for a terminal in woodland: only receivers inside the belt. Its Mulhouse
    // constants were measured at 900–2200 MHz
    const g = 0.45 * fGHz ** 0.284, fo = refs.foliage, inside = (q) => !q.indoor && q.veg > 0 && q.x >= Math.min(fo.x0, fo.x1) && q.x <= Math.max(fo.x0, fo.x1);
    add('p833', f >= 900 && f <= 2200 ? 'ITU-R P.833 (receivers in the wood)' : 'ITU-R P.833 (receivers in the wood; beyond its 0.9–2.2 GHz data)', (q) => R.p833(q.veg, f, g), inside);
  }
  if (refs.o2i) {
    // the façade: found on the surface raster between the last outdoor receiver and the first indoor one; then
    // 3GPP TR 38.901 §7.4.3 (the reference library's entry loss, 0.5 dB per metre inside): the outdoor excess there
    // + entry loss + 0.5 dB per metre, to 25 m
    let face = null, faceD = null;
    const pts = [];
    for (const q of m.pts) {
      if (!q.indoor) { face = q; faceD = null; continue; }
      if (!face) continue;
      if (faceD === null) {
        faceD = q.d;
        for (let d = face.d; d <= q.d; d += 0.25) if (lab.surface.building(m.from[0] + m.ux * d, m.from[1] + m.uz * d) > 2) { faceD = d; break; }
      }
      // 3GPP's d_2D-in: the distance from the wall the signal enters, here the façade the path crosses. 3GPP
      // places phones within 25 m of it, so the reference stops there (deeper interiors have no standard answer)
      const din = q.d - faceD;
      if (din <= 25) pts.push([q.d, face.excess + R.o2i(fGHz, lab.belModel ?? 'low') + 0.5 * din]);
    }
    out.o2i = { name: '3GPP O2I from the façade', pts };
  }
  if (refs.relief) {
    // ITU-R P.2108-0 §3.1 (= P.1812 §4.7): the path computed to the representative clutter height R above the
    // receiver's ground (P.526 Bullington with the tapered correction, the reference library's own code, over the
    // scenario's true ground every 5 m), plus the clutter loss A_h of a terminal 1.5 m up. R from the buildings within
    // 100 m (their mean height; none: open ground, R = 10 m, P.2108 Table 3); the street width 20 m (known locally)
    const geo = lab.geo, hs = sec.hAbs;
    const p2108 = (q) => {
      const near = geo.buildings.filter((b) => Math.max(b.w, b.d) < 500 && Math.hypot(b.x - q.x, b.z - q.z) <= 100);
      const urban = near.length >= 3, Rc = urban ? near.reduce((a, b) => a + b.h, 0) / near.length : 10;
      const D = Math.hypot(q.x - sec.x, q.z - sec.z), prof = [];
      for (let d = 5; d < D; d += 5) { const x = sec.x + ((q.x - sec.x) * d) / D, z = sec.z + ((q.z - sec.z) * d) / D; prof.push({ d, h: geo.ground(x, z) }); }
      const hr = geo.ground(q.x, q.z) + Math.max(Rc, lab.rxH);
      return R.p526Bullington(prof, hs, hr, D, lam) + R.p2108Ah(fGHz, lab.rxH, Rc, { ws: 20, urban });
    };
    add('p2108', f <= 3000 ? 'P.2108 §3.1: terrain to the roofs + clutter loss' : 'P.2108 §3.1 (beyond its 3 GHz range)', p2108);
    // the same city without the relief, the simulation: what the relief adds
    const flatLab = buildLab(lab.scn, { band: lab.bandKey, f: lab.band.f, params: { ...lab.params, He: 0, Dr: 0, Hh: 0 }, model: lab.model });
    const flat = new Map(modelAlong(flatLab, line).pts.map((q) => [Math.round(q.d * 10), q.excess]));
    add('flat', 'Same city without relief (simulation)', (q) => flat.get(Math.round(q.d * 10)) ?? null);
  }
  if (refs.pattern) {
    // RSRP along boresight in free space with the TR 36.814 pattern: the model must equal it
    add('pattern', 'Free space + TR 36.814 pattern', (q) => q.eirp - q.fspl, () => true);
  }
  return out;
}

// differences between the model and a reference: mean (bias), RMS and largest, over the receivers both have
export function compare(m, ref, { field = 'excess', dMin = 0, filter = (q) => !q.indoor } = {}) {
  const map = new Map(ref.pts.map(([d, v]) => [Math.round(d * 10), v]));
  const e = [];
  for (const q of m.pts) {
    if (q.d < dMin || !filter(q)) continue;
    const v = map.get(Math.round(q.d * 10));
    if (v === undefined) continue;
    e.push(q[field] - v);
  }
  if (!e.length) return null;
  const mean = e.reduce((a, b) => a + b, 0) / e.length, rms = Math.sqrt(e.reduce((a, b) => a + b * b, 0) / e.length);
  const max = e.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0);
  return { n: e.length, mean, rms, max };
}

// the grid-city cloud: street-level receivers over the map, each with its best server's loss (traced on the CPU)
export function cloud(lab, { n = 1200, seed = 3 } = {}) {
  let s = seed;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const out = [];
  const { x0, z0, x1, z1 } = lab.map;
  let guard = 0;
  while (out.length < n && guard++ < n * 20) {
    const x = x0 + 100 + rnd() * (x1 - x0 - 200), z = z0 + 100 + rnd() * (z1 - z0 - 200);
    if (lab.surface.building(x, z) > 2) continue;
    let best = null;
    for (const sec of lab.secs) { const t = tracePath(lab, sec, x, z, { exact: true }); if (!best || t.rsrp > best.rsrp) best = t; }
    if (best.D < 30) continue;
    out.push({ d: best.D, d3: best.d3, pl: best.pl, fspl: best.fspl, excess: best.pl - best.fspl, los: best.dsm.los && best.Eb < 0.5, Eb: best.Eb, Es: best.Es, floor: best.Eb > best.Es });
  }
  return out;
}
// median and spread of the cloud in distance bins (log-spaced)
export function binStats(pts, field = 'pl', edges = [50, 100, 200, 400, 700, 1000, 1500, 2200]) {
  const out = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const v = pts.filter((p) => p.d >= edges[i] && p.d < edges[i + 1]).map((p) => p[field]).sort((a, b) => a - b);
    if (v.length < 8) continue;
    const mean = v.reduce((a, b) => a + b, 0) / v.length, sd = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length);
    out.push({ d: Math.sqrt(edges[i] * edges[i + 1]), lo: edges[i], hi: edges[i + 1], n: v.length, median: v[v.length >> 1], sd, p10: v[Math.floor(v.length * 0.1)], p90: v[Math.floor(v.length * 0.9)] });
  }
  return out;
}
export { lg };
