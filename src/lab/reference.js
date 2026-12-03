// Reference results for the propagation lab: closed-form solutions and the standard empirical models the
// simulation's loss is compared with. None of these are used by the simulation itself (src/rf/), so they are an
// independent check. Losses are in dB, distances in m, frequencies in MHz unless named otherwise.
//
//   Fresnel integrals and the exact knife edge        Fresnel–Kirchhoff, e.g. ITU-R P.526-16 §4.1 (eq. 26-30)
//   Two-ray ground reflection                          plane-Earth reflection, Fresnel coefficients (P.527 eq. 1b)
//   Deygout, Epstein–Peterson, plain Bullington        multiple knife edges (P.526-16 §4.5; Deygout 1966; Epstein &
//                                                       Peterson 1953)
//   Rounded obstacle                                   ITU-R P.526-16 §4.2 (single rounded obstacle, eq. 32-36)
//   Finite-width screen (3D)                           Kirchhoff with Fresnel integrals in both directions (Babinet),
//                                                      and ITU-R P.526-16 §5.1 (three knife edges, eq. 71-72)
//   COST-231 Walfisch–Ikegami, COST-231 Hata, Okumura–Hata   COST Action 231 final report (1999), ch. 4
//   3GPP TR 38.901 UMa / UMi / RMa                     Table 7.4.1-1
//   Vegetation                                         ITU-R P.833-10 §2 (one terminal in woodland)

const lg = Math.log10;
export const C = 299792458;
export const lambda = (fMHz) => C / (fMHz * 1e6);
export const fspl = (d, fMHz) => 20 * lg(d) + 20 * lg(fMHz) - 27.552;

// ---------------------------------------------------------------- Fresnel integrals C(x), S(x)
// tabulated once by Simpson's rule (step 1/4000 up to 12) and the asymptotic series beyond; |error| < 1e-8
const FT = { step: 1 / 4000, max: 12, c: null, s: null };
function tabulate() {
  const n = Math.round(FT.max / FT.step), h = FT.step;
  const c = new Float64Array(n + 1), s = new Float64Array(n + 1);
  const fc = (t) => Math.cos((Math.PI * t * t) / 2), fs = (t) => Math.sin((Math.PI * t * t) / 2);
  for (let i = 1; i <= n; i++) {
    const a = (i - 1) * h, m = a + h / 2, b = i * h;
    c[i] = c[i - 1] + (h / 6) * (fc(a) + 4 * fc(m) + fc(b));
    s[i] = s[i - 1] + (h / 6) * (fs(a) + 4 * fs(m) + fs(b));
  }
  FT.c = c; FT.s = s;
}
export function fresnelCS(x) {
  if (!FT.c) tabulate();
  const sg = x < 0 ? -1 : 1;
  x = Math.abs(x);
  if (x >= FT.max) {
    const z = (Math.PI * x * x) / 2, f = (1 / (Math.PI * x)) * (1 - 3 / (4 * z * z)), g = (1 / (Math.PI * Math.PI * x * x * x)) * (1 - 15 / (4 * z * z));
    return [sg * (0.5 + f * Math.sin(z) - g * Math.cos(z)), sg * (0.5 - f * Math.cos(z) - g * Math.sin(z))];
  }
  const p = x / FT.step, i = Math.floor(p);
  // the remainder by one more Simpson panel from the table point (keeps full accuracy between nodes)
  const a = i * FT.step, b = x, m = (a + b) / 2, h = b - a;
  const fc = (t) => Math.cos((Math.PI * t * t) / 2), fs = (t) => Math.sin((Math.PI * t * t) / 2);
  return [sg * (FT.c[i] + (h / 6) * (fc(a) + 4 * fc(m) + fc(b))), sg * (FT.s[i] + (h / 6) * (fs(a) + 4 * fs(m) + fs(b)))];
}
// ∫ₐᵇ e^(−iπt²/2) dt as [re, im] (a, b may be ±Infinity)
export function fresnelInt(a, b) {
  const F = (v) => (v === Infinity ? [0.5, 0.5] : v === -Infinity ? [-0.5, -0.5] : fresnelCS(v));
  const [ca, sa] = F(a), [cb, sb] = F(b);
  return [cb - ca, -(sb - sa)];
}
// the exact knife edge: field relative to free space E/E0 = ((1 + i)/2) ∫_ν^∞ e^(−iπt²/2) dt; loss in dB
export function knifeEdgeExact(v) {
  const [r, i] = fresnelInt(v, Infinity);
  const er = 0.5 * (r - i), ei = 0.5 * (r + i);
  return -20 * lg(Math.hypot(er, ei));
}
// ITU-R P.526 eq. 31 approximation (the one the simulation uses)
export const knifeEdgeJ = (v) => (v > -0.78 ? 6.9 + 20 * lg(Math.sqrt((v - 0.1) ** 2 + 1) + v - 0.1) : 0);
export const nuOf = (h, d1, d2, lam) => h * Math.sqrt((2 / lam) * (1 / d1 + 1 / d2));

// ---------------------------------------------------------------- a finite building in 3D (Kirchhoff, Babinet)
// The obstacle blocks a rectangle in the plane across the path: laterally from y1 to y2 and vertically from
// below to its top zt (offsets from the direct ray at the obstacle, m). E/E0 = 1 − (i/2)·Iy·Iz (the opening of
// the same rectangle, subtracted from free space). Infinite width gives the knife edge. Returns dB of loss.
export function finiteScreen(y1, y2, zt, d1, d2, lam) {
  const k = Math.sqrt((2 / lam) * (1 / d1 + 1 / d2));
  const [ar, ai] = fresnelInt(y1 * k, y2 * k), [br, bi] = fresnelInt(-Infinity, zt * k);
  const pr = ar * br - ai * bi, pi = ar * bi + ai * br; // Iy·Iz
  // 1 − (i/2)(pr + i pi) = 1 + pi/2 − i pr/2
  return -20 * lg(Math.hypot(1 + pi / 2, -pr / 2));
}

// ITU-R P.526-16 §5.1, a finite-width screen: three knife edges (the top and the two sides), each J(ν) of eq. 31;
// the average loss adds them as powers (eq. 72), the minimum as amplitudes (eq. 71). ν of a side: its distance from
// the path × the same Fresnel factor as the top. Returns { av, min } in dB
export function finiteWidthScreen(nuTop, nuLeft, nuRight) {
  const j = (v) => 10 ** (knifeEdgeJ(v) / 20);
  const [a, b, c] = [j(nuTop), j(nuLeft), j(nuRight)];
  return { av: -10 * lg(1 / (a * a) + 1 / (b * b) + 1 / (c * c)), min: -20 * lg(1 / a + 1 / b + 1 / c) };
}

// ---------------------------------------------------------------- the ground: two rays
// complex permittivity of the ground, εc = εr − j60σλ (ITU-R P.527 eq. 1b), here "average ground" (εr 15,
// σ 0.005 S/m, the Longley–Rice value); Fresnel reflection coefficients, vertical or horizontal polarisation
export function reflection(psi, fMHz, { eps = 15, sigma = 0.005, pol = 'V' } = {}) {
  const lam = lambda(fMHz), er = eps, ei = -60 * sigma * lam; // εc = εr − j60σλ
  const s = Math.sin(psi), c2 = Math.cos(psi) ** 2;
  // √(εc − cos²ψ)
  const ar = er - c2, ai = ei, mod = Math.hypot(ar, ai), qr = Math.sqrt((mod + ar) / 2), qi = Math.sign(ai) * Math.sqrt((mod - ar) / 2);
  let nr, ni, dr, di;
  if (pol === 'V') { nr = er * s - qr; ni = ei * s - qi; dr = er * s + qr; di = ei * s + qi; }
  else { nr = s - qr; ni = -qi; dr = s + qr; di = qi; }
  const den = dr * dr + di * di;
  return [(nr * dr + ni * di) / den, (ni * dr - nr * di) / den];
}
// excess loss over free space of a direct and a ground-reflected ray over flat ground (d: horizontal, m)
// ground: 'pec' (Γ = −1: horizontal polarisation, or any polarisation at grazing incidence) or reflection() options
export function twoRay(d, ht, hr, fMHz, ground = 'pec') {
  const lam = lambda(fMHz), k = (2 * Math.PI) / lam;
  const r1 = Math.hypot(d, ht - hr), r2 = Math.hypot(d, ht + hr);
  const psi = Math.atan2(ht + hr, d);
  const [gr, gi] = ground === 'pec' ? [-1, 0] : reflection(psi, fMHz, ground);
  const ph = -k * (r2 - r1), a = r1 / r2;
  const er = 1 + a * (gr * Math.cos(ph) - gi * Math.sin(ph)), ei = a * (gr * Math.sin(ph) + gi * Math.cos(ph));
  return -20 * lg(Math.hypot(er, ei));
}
// the distance beyond which two rays fall off at 40 dB per decade (where the asymptote meets free space)
export const twoRayCross = (ht, hr, fMHz) => (4 * Math.PI * ht * hr) / lambda(fMHz);

// ---------------------------------------------------------------- multiple edges
// edges: [{ d: m from the transmitter, h: m above datum }], terminals at 0 (ht, absolute) and D (hr, absolute)
function nuEdge(e, a, b, lam) { // the edge's ν against the line from a to b ({d, h})
  const line = a.h + ((b.h - a.h) * (e.d - a.d)) / (b.d - a.d);
  return nuOf(e.h - line, e.d - a.d, b.d - e.d, lam);
}
// Deygout: the edge with the largest ν, then recursively the sub-paths on each side (main edge and up to two
// secondary ones, as is usual)
export function deygout(edges, ht, hr, D, lam, depth = 2) {
  const go = (a, b, lvl) => {
    const inner = edges.filter((e) => e.d > a.d + 1e-6 && e.d < b.d - 1e-6);
    if (!inner.length || lvl > depth) return 0;
    let best = null, bv = -Infinity;
    for (const e of inner) { const v = nuEdge(e, a, b, lam); if (v > bv) { bv = v; best = e; } }
    if (bv <= -0.78) return 0;
    return knifeEdgeJ(bv) + go(a, best, lvl + 1) + go(best, b, lvl + 1);
  };
  return go({ d: 0, h: ht }, { d: D, h: hr }, 1);
}
// Epstein–Peterson: each edge against the line joining its neighbouring edges (or terminals), summed
export function epsteinPeterson(edges, ht, hr, D, lam) {
  const pts = [{ d: 0, h: ht }, ...edges.slice().sort((p, q) => p.d - q.d), { d: D, h: hr }];
  let L = 0;
  for (let i = 1; i < pts.length - 1; i++) { const v = nuEdge(pts[i], pts[i - 1], pts[i + 1], lam); L += knifeEdgeJ(v); }
  return L;
}
// Bullington without the tapered correction (one equivalent edge where the two horizon lines meet)
export function bullingtonPlain(edges, ht, hr, D, lam) {
  let St = -Infinity, Sr = -Infinity;
  for (const e of edges) { St = Math.max(St, (e.h - ht) / e.d); Sr = Math.max(Sr, (e.h - hr) / (D - e.d)); }
  const Str = (hr - ht) / D;
  if (St < Str) { let vm = -Infinity; for (const e of edges) vm = Math.max(vm, nuEdge(e, { d: 0, h: ht }, { d: D, h: hr }, lam)); return knifeEdgeJ(vm); }
  const db = (hr - ht + Sr * D) / (St + Sr), hb = ht + St * db;
  return knifeEdgeJ(nuEdge({ d: db, h: hb }, { d: 0, h: ht }, { d: D, h: hr }, lam));
}

// ---------------------------------------------------------------- rounded obstacle (P.526-16 §4.2, eq. 32-36)
// h: crest height above the line between the terminals (m), R: radius of curvature at the crest (m)
export function roundedObstacle(h, d1, d2, R, lam) {
  const v = nuOf(h, d1, d2, lam);
  const m = (R * ((d1 + d2) / (d1 * d2))) / Math.cbrt((Math.PI * R) / lam);
  const n = (h * Math.cbrt((Math.PI * R) / lam) ** 2) / R;
  const mn = m * n;
  const T = mn <= 4
    ? 7.2 * Math.sqrt(m) - (2 - 12.5 * n) * m + 3.6 * m ** 1.5 - 0.8 * m * m
    : -6 - 20 * lg(mn) + 7.2 * Math.sqrt(m) - (2 - 17 * n) * m + 3.6 * m ** 1.5 - 0.8 * m * m;
  return knifeEdgeJ(v) + T;
}

// ---------------------------------------------------------------- empirical urban models
// COST-231 Walfisch–Ikegami, non-line-of-sight. d (m), f (MHz), hBase, hRoof, hMobile (m), w street width (m),
// b building spacing (m), phi street angle to the path (deg), metro: metropolitan centre. As COST-231 prints it;
// its rooftop-to-street constant −16.9 is known to be 8.7 dB optimistic (Har, Watson & Chadney, IEEE Trans. Veh.
// Technol. 48(5), 1999): ITU-R P.1411 corrects it to −8.2 (p1411NLoS1 below). Kept as the classic industry curve
export function cost231WI(d, f, { hBase = 30, hRoof = 15, hMobile = 1.5, w = 20, b = 40, phi = 90, metro = false } = {}) {
  const dk = d / 1000;
  const L0 = 32.4 + 20 * lg(dk) + 20 * lg(f);
  const Lori = phi < 35 ? -10 + 0.354 * phi : phi < 55 ? 2.5 + 0.075 * (phi - 35) : 4.0 - 0.114 * (phi - 55);
  const Lrts = -16.9 - 10 * lg(w) + 10 * lg(f) + 20 * lg(hRoof - hMobile) + Lori;
  const dhb = hBase - hRoof;
  const Lbsh = dhb > 0 ? -18 * lg(1 + dhb) : 0;
  const ka = dhb > 0 ? 54 : dk >= 0.5 ? 54 - 0.8 * dhb : 54 - (0.8 * dhb * dk) / 0.5;
  const kd = dhb > 0 ? 18 : 18 - (15 * dhb) / hRoof;
  const kf = -4 + (metro ? 1.5 : 0.7) * (f / 925 - 1);
  const Lmsd = Lbsh + ka + kd * lg(dk) + kf * lg(f) - 9 * lg(b);
  return Lrts + Lmsd > 0 ? L0 + Lrts + Lmsd : L0;
}
// ITU-R P.1411-13 (09/2025) §4.2.2.1: over roof-tops, urban, non-line-of-sight (eq. 23-47). d (m), f (MHz); h1 the
// base station, h2 the mobile, hr the average roof height, w the street width at the mobile, b the building
// spacing (m), phi the street orientation to the path (deg), l the length of the path over buildings (m).
// Two printing errors of the edition are corrected as its predecessors print them: d_bp = |Δh1|·√(l/λ) in eq. 36
// (P.1411-5 eq. 25; -9 onward print 1 for l), and the bare "log" of eq. 30 is log10 (the document writes ln for
// natural logarithms). Valid 800-26 000 MHz, h1 4-55 m, h2 1-3 m, d 20-5000 m (meant up to 1 km), roofs of
// similar height. Returns the basic transmission loss (dB).
export function p1411NLoS1(d, f, { h1 = 30, h2 = 1.5, hr = 12, w = 20, b = 40, phi = 90, l = null, metro = false } = {}) {
  const lam = 299.792458 / f, L = Math.log10;
  l = l ?? d;
  const Lbf = 32.4 + 20 * L(d / 1000) + 20 * L(f);
  const Lori = phi < 35 ? -10 + 0.354 * phi : phi < 55 ? 2.5 + 0.075 * (phi - 35) : 4.0 - 0.114 * (phi - 55);
  const dh2 = hr - h2, dh1 = h1 - hr;
  const Lrts = -8.2 - 10 * L(w) + 10 * L(f) + 20 * L(dh2) + Lori;
  const ds = (lam * d * d) / (dh1 * dh1);
  const L1 = (dd) => {
    const above = h1 > hr, hi = f > 2000;
    const Lbsh = above ? -18 * L(1 + dh1) : 0;
    const ka = above ? (hi ? 71.4 : 54) : (hi ? 73 : 54) - (dd >= 500 ? 0.8 * dh1 : (1.6 * dh1 * dd) / 1000);
    const kd = above ? 18 : 18 - (15 * dh1) / hr;
    const kf = hi ? -8 : -4 + (metro ? 1.5 : 0.7) * (f / 925 - 1);
    return Lbsh + ka + kd * L(dd / 1000) + kf * L(f) - 9 * L(b);
  };
  const L2 = (dd) => {
    const du = 10 ** (-L(Math.sqrt(b / lam)) - L(dd) / 9 + (10 / 9) * L(b / 2.35));
    const dl = (0.00023 * b * b - 0.1827 * b - 9.4978) / L(f) ** 2.938 + 0.000781 * b + 0.06923;
    let Q;
    if (h1 > hr + du) Q = 2.35 * ((dh1 / dd) * Math.sqrt(b / lam)) ** 0.9;
    else if (h1 >= hr + dl) Q = b / dd;
    else { const th = Math.atan(dh1 / b), rho = Math.hypot(dh1, b); Q = (b / (2 * Math.PI * dd)) * Math.sqrt(lam / rho) * (1 / th - 1 / (2 * Math.PI + th)); }
    return -10 * L(Q * Q);
  };
  let Lmsd;
  if (Math.abs(dh1) < 1e-6) Lmsd = L2(d); // h1 = hr: d_bp = 0, the near-roof regime
  else {
    const dbp = Math.abs(dh1) * Math.sqrt(l / lam);
    const Lupp = L1(dbp), Llow = L2(dbp), dhbp = Lupp - Llow, Lmid = (Lupp + Llow) / 2, zeta = dhbp * 0.0417, chi = 0.1;
    const x = L(d) - L(dbp);
    if (dhbp > 0) Lmsd = l > ds ? -Math.tanh(x / chi) * (L1(d) - Lmid) + Lmid : Math.tanh(x / chi) * (L2(d) - Lmid) + Lmid;
    else if (dhbp === 0) Lmsd = L2(d);
    else Lmsd = l > ds ? L1(d) - Math.tanh(x / zeta) * (Lupp - Lmid) - Lupp + Lmid : L2(d) + Math.tanh(x / zeta) * (Lmid - Llow) + Lmid - Llow;
  }
  return Lrts + Lmsd > 0 ? Lbf + Lrts + Lmsd : Lbf;
}

// Okumura–Hata (150-1500 MHz) and COST-231 Hata (1500-2000 MHz), medium city; d (m)
export function hata(d, f, hb = 30, hm = 1.5, { metro = false } = {}) {
  const a = (1.1 * lg(f) - 0.7) * hm - (1.56 * lg(f) - 0.8);
  const slope = (44.9 - 6.55 * lg(hb)) * lg(d / 1000);
  return f <= 1500
    ? 69.55 + 26.16 * lg(f) - 13.82 * lg(hb) - a + slope
    : 46.3 + 33.9 * lg(f) - 13.82 * lg(hb) - a + slope + (metro ? 3 : 0);
}
// 3GPP TR 38.901 Table 7.4.1-1. d3 (m), fGHz, heights (m)
export function uma(d3, fGHz, hBS = 25, hUT = 1.5, los = false) {
  const dbp = (4 * (hBS - 1) * (hUT - 1) * fGHz * 1e9) / C;
  const d2 = Math.sqrt(Math.max(d3 * d3 - (hBS - hUT) ** 2, 1));
  const L = d2 <= dbp ? 28 + 22 * lg(d3) + 20 * lg(fGHz) : 28 + 40 * lg(d3) + 20 * lg(fGHz) - 9 * lg(dbp * dbp + (hBS - hUT) ** 2);
  if (los) return L;
  return Math.max(L, 13.54 + 39.08 * lg(d3) + 20 * lg(fGHz) - 0.6 * (hUT - 1.5));
}
export function umi(d3, fGHz, hBS = 10, hUT = 1.5, los = false) {
  const dbp = (4 * (hBS - 1) * (hUT - 1) * fGHz * 1e9) / C;
  const d2 = Math.sqrt(Math.max(d3 * d3 - (hBS - hUT) ** 2, 1));
  const L = d2 <= dbp ? 32.4 + 21 * lg(d3) + 20 * lg(fGHz) : 32.4 + 40 * lg(d3) + 20 * lg(fGHz) - 9.5 * lg(dbp * dbp + (hBS - hUT) ** 2);
  if (los) return L;
  return Math.max(L, 35.3 * lg(d3) + 22.4 + 21.3 * lg(fGHz) - 0.3 * (hUT - 1.5));
}
// rural macro, line of sight (h: mean building height, default 5 m)
export function rmaLos(d3, fGHz, hBS = 35, hUT = 1.5, h = 5) {
  const dbp = (2 * Math.PI * hBS * hUT * fGHz * 1e9) / C;
  const pl1 = (d) => 20 * lg((40 * Math.PI * d * fGHz) / 3) + Math.min(0.03 * h ** 1.72, 10) * lg(d) - Math.min(0.044 * h ** 1.72, 14.77) + 0.002 * lg(h) * d;
  return d3 <= dbp ? pl1(d3) : pl1(dbp) + 40 * lg(d3 / dbp);
}

// ---------------------------------------------------------------- vegetation (ITU-R P.833-10 §2)
// one terminal in woodland, d metres of trees on the path: A = Am (1 − e^(−dγ/Am)) (eq. 1), Am = A1 f^α (eq. 2).
// P.833-10 §2.1 gives three measured (A1, α) pairs: 0.18 dB / 0.752 (Rio de Janeiro), 1.15 dB / 0.43 (Mulhouse,
// 900-2200 MHz, mixed trees ~15 m tall) and 1.37 dB / 0.42 (St Petersburg). The default is the Mulhouse pair;
// above 2.2 GHz it is an extrapolation. γ (dB/m) has to be supplied (the lab uses the simulation's own
// short-depth rate, so that the two differ only in how the loss saturates)
export const p833 = (d, fMHz, gamma, { A1 = 1.15, alpha = 0.43 } = {}) => {
  const Am = A1 * fMHz ** alpha;
  return Am * (1 - Math.exp((-d * gamma) / Am));
};
export const weissberger = (d, fGHz) => {
  const dv = Math.min(Math.max(d, 0), 400);
  return dv < 14 ? 0.45 * fGHz ** 0.284 * dv : 1.33 * fGHz ** 0.284 * dv ** 0.588;
};

// ---------------------------------------------------------------- 3GPP O2I building entry (TR 38.901 §7.4.3)
export function o2i(fGHz, model = 'low') {
  const glass = 2 + 0.2 * fGHz, concrete = 5 + 4 * fGHz, irr = 23 + 0.3 * fGHz;
  return model === 'high'
    ? 5 - 10 * lg(0.7 * 10 ** (-irr / 10) + 0.3 * 10 ** (-concrete / 10))
    : 5 - 10 * lg(0.3 * 10 ** (-glass / 10) + 0.7 * 10 ** (-concrete / 10));
}

// ---------------------------------------------------------------- terrain to the clutter height + the clutter loss
// ITU-R P.526-16 §4.5.1, eq. 49-57, written again for the references: Bullington over a profile [{ d, h }] (m) between
// the terminals at heights ht (d = 0) and hr (d = D), the Earth's bulge with k = 4/3, and the tapered correction
export function p526Bullington(prof, ht, hr, D, lam) {
  const ae = 6371000 * (4 / 3), hb = (p) => p.h + (p.d * (D - p.d)) / (2 * ae);
  let St = -Infinity, Sr = -Infinity, vmax = -Infinity;
  for (const p of prof) {
    if (p.d <= 0 || p.d >= D) continue;
    const h = hb(p);
    St = Math.max(St, (h - ht) / p.d); Sr = Math.max(Sr, (h - hr) / (D - p.d));
    vmax = Math.max(vmax, nuOf(h - (ht * (D - p.d) + hr * p.d) / D, p.d, D - p.d, lam));
  }
  let Luc;
  if (!Number.isFinite(St) || St < (hr - ht) / D) Luc = Number.isFinite(vmax) ? knifeEdgeJ(vmax) : 0; // eq. 50-52
  else {
    const db = (hr - ht + Sr * D) / (St + Sr), hv = ht + St * db; // eq. 53-56
    Luc = knifeEdgeJ(nuOf(hv - (ht * (D - db) + hr * db) / D, db, D - db, lam));
  }
  return Luc + (1 - Math.exp(-Luc / 6)) * (10 + 0.02 * (D / 1000)); // eq. 57
}
// ITU-R P.2108-0 §3.1 (the same method as P.1812 §4.7): the loss A_h of a terminal at height h (m) below the
// representative clutter height R (m), to be added to the basic transmission loss computed to R. Urban, trees and
// forest (and suburban): eq. 2a, A_h = J(ν) − 6.03, ν = K_nu √(h_dif θ_clut), h_dif = R − h, θ_clut = atan(h_dif/w_s) in
// degrees, K_nu = 0.342 √f; open, rural, water: eq. 2b, A_h = −K_h2 log10(h/R), K_h2 = 21.8 + 6.2 log10 f. f in GHz,
// 0.03–3 GHz; w_s the street width (27 m unless known)
export function p2108Ah(fGHz, h, R, { ws = 27, urban = true } = {}) {
  if (h >= R) return 0;
  if (!urban) return -(21.8 + 6.2 * lg(fGHz)) * lg(h / R);
  const hdif = R - h, theta = (Math.atan(hdif / ws) * 180) / Math.PI;
  return knifeEdgeJ(0.342 * Math.sqrt(fGHz) * Math.sqrt(hdif * theta)) - 6.03;
}
// ITU-R P.526-16 §4.3 (eq. 41-43), written again for the checks: two isolated edges on a straight baseline, the
// transmitter at x = 0 (height yt), edge 1 at a (y1), edge 2 at a + b (y2), the receiver at a + b + c (yr). The edge
// with the larger ν against the direct path is the main one; the other is taken against the sub-path through it;
// Tc = [12 − 20 log10(2 / (1 − α/π))] (q/p)^(2p), tan α = √(b(a+b+c)/(ac)); a secondary edge never lowers the loss
export function p526TwoEdges({ a, b, c, y1, y2, yt, yr }, lam) {
  const n = a + b + c, line = (x) => yt + ((yr - yt) * x) / n;
  const p = Math.sqrt(((2 / lam) * n) / ((b + c) * a)) * (y1 - line(a)), q = Math.sqrt(((2 / lam) * n) / ((a + b) * c)) * (y2 - line(a + b));
  const k = 12 - 20 * lg(2 / (1 - Math.atan(Math.sqrt((b * n) / (a * c))) / Math.PI));
  let L1, L2, Tc;
  if (p >= q) {
    L1 = knifeEdgeJ(p); L2 = knifeEdgeJ(nuOf(y2 - (y1 + ((yr - y1) * b) / (b + c)), b, c, lam));
    Tc = p > 0 ? k * Math.max(q / p, 0) ** (2 * p) : 0;
  } else {
    L1 = knifeEdgeJ(q); L2 = knifeEdgeJ(nuOf(y1 - (yt + ((y2 - yt) * a) / (a + b)), a, b, lam));
    Tc = q > 0 ? k * Math.max(p / q, 0) ** (2 * q) : 0;
  }
  return { L: L1 + Math.max(L2 - Tc, 0), L1, L2, Tc, p, q };
}
