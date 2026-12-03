// Radio propagation physics: every formula the simulation uses, in one place. The GPU shader (engine.js)
// implements the same steps for the map; this module computes single paths exactly (the path profile and
// link budget readout, src/rf/path.js) and draws the explainer's charts (src/ui/method.js). The two are
// checked against each other: a path traced here and the same map cell computed on the GPU agree to
// rounding (scripts/rf-check.mjs).
//
// Sources, by equation:
//   ITU-R P.526-16 (11/2025) "Propagation by diffraction": Fresnel zones (eq. 2), knife-edge loss J(ν)
//     (eq. 31), the general terrestrial path method (§4.5: Bullington, eq. 49-57; complete method with the
//     spherical-Earth term, eq. 58-66) and spherical-Earth diffraction (§3.1.1, §3.2: eq. 13-25).
//   3GPP TR 38.901 (V17) "Study on channel model for frequencies from 0.5 to 100 GHz": UMa path loss
//     (Table 7.4.1-1), building entry loss (§7.4.3, Tables 7.4.3-1/-2), shadow fading σ.
//   3GPP TR 36.814 Table A.2.1.1-2: the sector antenna pattern.
//   3GPP TR 36.942 Annex A.1: the attenuated Shannon bound for throughput.
//   M. A. Weissberger (1982), ESD-TR-81-101, Electromagnetic Compatibility Analysis Center: foliage loss
//     ("modified exponential decay").
//   3GPP TS 36.213 Table 7.2.3-1/-2 and TS 38.214: CQI → modulation and spectral efficiency.

export const C_LIGHT = 299792458; // m/s
export const lambda = (fMHz) => C_LIGHT / (fMHz * 1e6); // wavelength (m)
const lg = Math.log10;

// effective Earth radius: k = 4/3 (standard atmosphere, ITU-R P.453 median), 6,371 km
export const K_FACTOR = 4 / 3;
export const EARTH_R = 6371e3;
export const AE = K_FACTOR * EARTH_R; // m
export const CE = 1 / (AE / 1000); // effective Earth curvature, 1/km (P.526 notation)

// ---------------------------------------------------------------- free space
// basic transmission loss between isotropic antennas, d in m, f in MHz
export const fspl = (d, fMHz) => 20 * lg(d) + 20 * lg(fMHz) - 27.552;

// ---------------------------------------------------------------- Fresnel zones and knife edges (P.526 §2.1, §4.1)
// radius of the n-th Fresnel ellipsoid at distances d1, d2 (m) from the ends (eq. 2)
export const fresnelRadius = (d1, d2, lam, n = 1) => Math.sqrt((n * lam * d1 * d2) / (d1 + d2));
// diffraction parameter of an edge h metres above the line between the ends (eq. 26)
export const fresnelNu = (h, d1, d2, lam) => h * Math.sqrt((2 / lam) * (1 / d1 + 1 / d2));
// knife-edge diffraction loss J(ν) (eq. 31, valid for ν > −0.78; zero below)
export const knifeEdge = (v) => (v > -0.78 ? 6.9 + 20 * lg(Math.sqrt((v - 0.1) ** 2 + 1) + v - 0.1) : 0);

// ---------------------------------------------------------------- P.526 §4.5.1: the Bullington construction
// profile: { d: [km from terminal t], h: [m above sea level] }, first and last points under the terminals.
// hts, hrs: terminal heights (m above sea level, antenna included). Returns the loss with the tapered
// correction (eq. 57) and the geometry, for drawing.
export function bullington(d, h, hts, hrs, lam, curvature = true) {
  const n = d.length, D = d[n - 1], ce = curvature ? CE : 0;
  // highest slope from t to an intermediate point (eq. 49); slope t → r for a LoS path (eq. 50)
  let Stim = -Infinity, Srim = -Infinity, vmax = -Infinity, iT = -1, iR = -1, iV = -1;
  const Str = (hrs - hts) / D;
  for (let i = 1; i < n - 1; i++) {
    const hi = h[i] + 500 * ce * d[i] * (D - d[i]); // + Earth bulge (m), d in km
    const st = (hi - hts) / d[i];
    if (st > Stim) { Stim = st; iT = i; }
    const sr = (hi - hrs) / (D - d[i]);
    if (sr > Srim) { Srim = sr; iR = i; }
    // eq. 51: the diffraction parameter of each point for a LoS path
    const v = (hi - (hts * (D - d[i]) + hrs * d[i]) / D) * Math.sqrt((0.002 * D) / (lam * d[i] * (D - d[i])));
    if (v > vmax) { vmax = v; iV = i; }
  }
  let Luc, los, point;
  if (n < 3 || Stim < Str) {
    // case 1: line of sight; the knife-edge loss of the point with the highest ν (eq. 52)
    los = true;
    Luc = n < 3 ? 0 : knifeEdge(vmax);
    point = iV >= 0 ? { d: d[iV], h: h[iV] + 500 * ce * d[iV] * (D - d[iV]), v: vmax, i: iV } : null;
  } else {
    // case 2: trans-horizon; the Bullington point where the two horizon lines meet (eq. 53-56)
    los = false;
    const db = (hrs - hts + Srim * D) / (Stim + Srim);
    const hb = hts + Stim * db; // height of the intersection (m)
    const vb = (hb - (hts * (D - db) + hrs * db) / D) * Math.sqrt((0.002 * D) / (lam * db * (D - db)));
    Luc = knifeEdge(vb);
    point = { d: db, h: hb, v: vb, iT, iR };
  }
  // eq. 57: tapered correction for the transition from LoS to trans-horizon
  const Lb = Luc + (1 - Math.exp(-Luc / 6)) * (10 + 0.02 * D);
  return { Lb, Luc, los, point, Stim, Srim, Str };
}

// ---------------------------------------------------------------- P.526 §3.1.1 and §3.2: spherical Earth
// ground for the surface admittance K: "average ground", ε = 15, σ = 0.005 S/m (the Longley–Rice / ITM value; it
// only sets the floor of the height-gain term, so the choice barely matters); vertical
// polarisation (base-station antennas are ±45° slant, vertical-dominant). β = 1 above 20 MHz over land.
export const GROUND = { eps: 15, sigma: 0.005 };
function surfaceK(fMHz, aeKm) {
  const KH = 0.36 * (aeKm * fMHz) ** (-1 / 3) * ((GROUND.eps - 1) ** 2 + ((18000 * GROUND.sigma) / fMHz) ** 2) ** -0.25; // eq. 11a
  return KH * Math.sqrt(GROUND.eps ** 2 + ((18000 * GROUND.sigma) / fMHz) ** 2); // eq. 12a
}
// the floor of the height-gain term, 2 + 20 log10 K (eq. 18), for the shader
export const groundFloor = (fMHz) => 2 + 20 * lg(surfaceK(fMHz, AE / 1000));
// diffraction field strength relative to free space, dB (eq. 13; negative = loss), d in km, h in m
function residueField(dKm, h1, h2, fMHz, aeKm) {
  const beta = 1, K = surfaceK(fMHz, aeKm);
  const X = 2.188 * beta * fMHz ** (1 / 3) * aeKm ** (-2 / 3) * dKm; // eq. 14a
  const Y = (h) => 9.575e-3 * beta * fMHz ** (2 / 3) * aeKm ** (-1 / 3) * h; // eq. 15a
  const F = X >= 1.6 ? 11 + 10 * lg(X) - 17.6 * X : -20 * lg(X) - 5.6488 * X ** 1.425; // eq. 17
  const G = (Yv) => {
    const B = beta * Yv;
    const g = B > 2 ? 17.6 * Math.sqrt(B - 1.1) - 5 * lg(B - 1.1) - 8 : 20 * lg(B + 0.1 * B ** 3); // eq. 18
    return Math.max(g, 2 + 20 * lg(K));
  };
  return F + G(Y(h1)) + G(Y(h2));
}
// diffraction loss over a smooth spherical Earth for any distance (§3.2), d in m, heights in m above it
export function sphericalEarth(d, h1, h2, fMHz, ae = AE) {
  const lam = lambda(fMHz), aeKm = ae / 1000;
  const dlos = Math.sqrt(2 * ae) * (Math.sqrt(h1) + Math.sqrt(h2)); // eq. 21
  if (d >= dlos) return -residueField(d / 1000, h1, h2, fMHz, aeKm);
  // smallest clearance between the ray and the curved Earth (eq. 22)
  const c = (h1 - h2) / (h1 + h2), m = (d * d) / (4 * ae * (h1 + h2));
  const b = 2 * Math.sqrt((m + 1) / (3 * m)) * Math.cos(Math.PI / 3 + Math.acos(((3 * c) / 2) * Math.sqrt((3 * m) / (m + 1) ** 3)) / 3);
  const d1 = (d / 2) * (1 + b), d2 = d - d1;
  const hc = ((h1 - (d1 * d1) / (2 * ae)) * d2 + (h2 - (d2 * d2) / (2 * ae)) * d1) / d;
  const hreq = 0.552 * Math.sqrt((d1 * d2 * lam) / d); // eq. 23
  if (hc > hreq) return 0;
  const aem = 0.5 * (d / (Math.sqrt(h1) + Math.sqrt(h2))) ** 2; // eq. 24
  const Ah = -residueField(d / 1000, h1, h2, fMHz, aem / 1000);
  return Ah < 0 ? 0 : (1 - hc / hreq) * Ah; // eq. 25
}

// ---------------------------------------------------------------- P.526 §4.5.2: the complete method
// diffraction loss over a terrain profile; returns the parts too (Lba: Bullington on the real profile,
// Lbs: on the fitted smooth surface, Lsph: spherical Earth; L = Lba + max(Lsph − Lbs, 0), eq. 66).
// fit: optionally a coarser profile { d, h } (same ends) for the smooth-surface fit, the obstruction and Lbs
// (eq. 58-64), as the shader fits on its main samples while Bullington sees every sample
export function generalPath(d, h, hts, hrs, fMHz, fit = null) {
  const lam = lambda(fMHz), D = d[d.length - 1];
  const ba = bullington(d, h, hts, hrs, lam);
  if (fit) { d = fit.d; h = fit.h; }
  const n = d.length;
  // a smooth surface fitted to the profile (eq. 58-60), heights at the two ends
  let v1 = 0, v2 = 0;
  for (let i = 1; i < n; i++) {
    const dd = d[i] - d[i - 1];
    v1 += dd * (h[i] + h[i - 1]);
    v2 += dd * (h[i] * (2 * d[i] + d[i - 1]) + h[i - 1] * (d[i] + 2 * d[i - 1]));
  }
  const hstip = (2 * v1 * D - v2) / (D * D), hsrip = (v2 - v1 * D) / (D * D);
  // highest obstruction above the straight line, flat Earth (eq. 61)
  let hobs = -Infinity, aobt = -Infinity, aobr = -Infinity;
  for (let i = 1; i < n - 1; i++) {
    const hob = h[i] - (hts * (D - d[i]) + hrs * d[i]) / D;
    hobs = Math.max(hobs, hob); aobt = Math.max(aobt, hob / d[i]); aobr = Math.max(aobr, hob / (D - d[i]));
  }
  let hstp = hstip, hsrp = hsrip;
  if (hobs > 0) { const gt = aobt / (aobt + aobr), gr = aobr / (aobt + aobr); hstp = hstip - hobs * gt; hsrp = hsrip - hobs * gr; } // eq. 62
  const hst = Math.min(hstp, h[0]), hsr = Math.min(hsrp, h[n - 1]); // eq. 63
  const htsp = hts - hst, hrsp = hrs - hsr; // eq. 64
  // Bullington over the smooth profile (all heights zero) with the modified terminal heights
  const zero = new Array(n).fill(0);
  const bs = bullington(d, zero, htsp, hrsp, lam);
  const Lsph = sphericalEarth(D * 1000, htsp, hrsp, fMHz);
  const L = ba.Lb + Math.max(Lsph - bs.Lb, 0);
  return { L, Lba: ba.Lb, Lbs: bs.Lb, Lsph, ba, bs, smooth: { hst, hsr, htsp, hrsp } };
}

// ---------------------------------------------------------------- 3GPP TR 38.901 urban macro (Table 7.4.1-1)
// d3 (m), fGHz, hBS and hUT (m). LoS with the breakpoint (effective environment height 1 m); NLoS =
// max(LoS, PL'NLoS). Valid 10 m ≤ d2D ≤ 5 km, 1.5 ≤ hUT ≤ 22.5 m (hBS 25 m nominal).
export function umaLos(d3, fGHz, hBS = 25, hUT = 1.5) {
  const dbp = (4 * (hBS - 1) * (hUT - 1) * fGHz * 1e9) / C_LIGHT; // d'BP
  const d2 = Math.sqrt(Math.max(d3 * d3 - (hBS - hUT) ** 2, 1));
  return d2 <= dbp
    ? 28 + 22 * lg(d3) + 20 * lg(fGHz)
    : 28 + 40 * lg(d3) + 20 * lg(fGHz) - 9 * lg(dbp * dbp + (hBS - hUT) ** 2);
}
export const umaNlosPrime = (d3, fGHz, hUT = 1.5) => 13.54 + 39.08 * lg(d3) + 20 * lg(fGHz) - 0.6 * (hUT - 1.5);
export const umaNlos = (d3, fGHz, hBS = 25, hUT = 1.5) => Math.max(umaLos(d3, fGHz, hBS, hUT), umaNlosPrime(d3, fGHz, hUT));
// the same with the local street width W and average building height h (m) and the actual hBS: the UMa NLoS of
// ITU-R M.2135-1 Table A1-2 (σ 6 dB, 10 m < d < 5 km, 5 < W, h < 50 m, 10 < hBS < 150 m; stated for 2-6 GHz), of
// which TR 38.901's default (umaNlosPrime) is the simplified format at W = h = 20 m, hBS = 25 m (its note 3); TR
// 38.901 keeps the full form for rural macro NLoS (0.5-30 GHz). TR 38.901's hUT term is used in place of
// M.2135's −(3.2 (log10 11.75 hUT)² − 4.97) so that both forms agree exactly at the default values
export const umaNlosOptPrime = (d3, fGHz, hBS = 25, hUT = 1.5, W = 20, h = 20) =>
  161.04 - 7.1 * lg(W) + 7.5 * lg(h) - (24.37 - 3.7 * (h / hBS) ** 2) * lg(hBS) + (43.42 - 3.1 * lg(hBS)) * (lg(d3) - 3)
  + 20 * lg(fGHz) - (3.2 * lg(17.625) ** 2 - 4.97) - 0.6 * (hUT - 1.5);
export const umaNlosOpt = (d3, fGHz, hBS = 25, hUT = 1.5, W = 20, h = 20) => Math.max(umaLos(d3, fGHz, hBS, hUT), umaNlosOptPrime(d3, fGHz, hBS, hUT, W, h));
export const SHADOW_SIGMA = { umaLos: 4, umaNlos: 6 }; // dB

// ---------------------------------------------------------------- 3GPP TR 38.901 §7.4.3: building entry loss
// (V17 material losses; Rel-19, V19.5.0, changed IRR glass to 25.4 + 0.11 f)
// fGHz; 'low' (traditional: 30% standard glass, 70% concrete) or 'high' (70% IRR glass, 30% concrete)
export const MATERIAL = {
  glass: (f) => 2 + 0.2 * f, irrGlass: (f) => 23 + 0.3 * f, concrete: (f) => 5 + 4 * f, wood: (f) => 4.85 + 0.12 * f,
};
export function buildingEntryLoss(fGHz, model = 'low') {
  const M = MATERIAL;
  return model === 'high'
    ? 5 - 10 * lg(0.7 * 10 ** (-M.irrGlass(fGHz) / 10) + 0.3 * 10 ** (-M.concrete(fGHz) / 10))
    : 5 - 10 * lg(0.3 * 10 ** (-M.glass(fGHz) / 10) + 0.7 * 10 ** (-M.concrete(fGHz) / 10));
}
export const BEL_SIGMA = { low: 4.4, high: 6.5 }; // dB (Table 7.4.3-2)
export const INDOOR_DB_PER_M = 0.5; // PL_in = 0.5 d2D-in

// ---------------------------------------------------------------- foliage (Weissberger), depth d (m), fGHz
export const foliage = (d, fGHz) => {
  const dv = Math.min(Math.max(d, 0), 400);
  return dv < 14 ? 0.45 * fGHz ** 0.284 * dv : 1.33 * fGHz ** 0.284 * dv ** 0.588;
};

// ---------------------------------------------------------------- the sector antenna (TR 36.814 Table A.2.1.1-2)
// φ: degrees off boresight (horizontal), θ: degrees below the horizon minus the tilt. Returns dB re. peak.
export function antennaPattern(phi, theta, { bwH = 70, bwV = 10, am = 25, slaV = 20 } = {}) {
  const aH = -Math.min(12 * (phi / bwH) ** 2, am);
  const aV = -Math.min(12 * (theta / bwV) ** 2, slaV);
  return { aH, aV, a: -Math.min(-(aH + aV), am) };
}

// ---------------------------------------------------------------- link quality
// thermal noise in a bandwidth (Hz) with a noise figure (dB), dBm
export const noiseDbm = (bwHz, nf) => -174 + 10 * lg(bwHz) + nf;
// attenuated Shannon bound (the form of TR 36.942 Annex A.1): α · log2(1 + SINR), zero below the minimum SINR,
// capped. The parameters are this model's choice (A.1 allows them to be tuned; its downlink baseline is α 0.6,
// −10 dB, 4.4 bit/s/Hz): 0.75 for a modern receiver, the 256QAM ceiling
export const shannon = (sinrDb, { alpha = 0.75, min = -6, max = 7.41 } = {}) =>
  sinrDb < min ? 0 : Math.min(alpha * Math.log2(1 + 10 ** (sinrDb / 10)), max);
// CQI table 1 (TS 36.213 Table 7.2.3-1): [CQI, modulation, code rate × 1024, efficiency (bit/symbol), SINR
// needed for 10% block errors]. The SINR column is not in the standard (it depends on the receiver): these are
// the link-level values widely used for system simulation of an AWGN-like channel.
export const CQI1 = [
  [1, 'QPSK', 78, 0.1523, -6.7], [2, 'QPSK', 120, 0.2344, -4.7], [3, 'QPSK', 193, 0.377, -2.3], [4, 'QPSK', 308, 0.6016, 0.2],
  [5, 'QPSK', 449, 0.877, 2.4], [6, 'QPSK', 602, 1.1758, 4.3], [7, '16QAM', 378, 1.4766, 5.9], [8, '16QAM', 490, 1.9141, 8.1],
  [9, '16QAM', 616, 2.4063, 10.3], [10, '64QAM', 466, 2.7305, 11.7], [11, '64QAM', 567, 3.3223, 14.1], [12, '64QAM', 666, 3.9023, 16.3],
  [13, '64QAM', 772, 4.5234, 18.7], [14, '64QAM', 873, 5.1152, 21.0], [15, '64QAM', 948, 5.5547, 22.7],
];
// 256QAM (Table 7.2.3-2, CQI 12-15: efficiencies 5.5547 … 7.4063) starts where its lowest code rate matches
// 64QAM's highest efficiency, i.e. at the SINR of table 1's CQI 15
export const MODULATION = [['256QAM', 22.7], ['64QAM', 11.7], ['16QAM', 5.9], ['QPSK', -6.7]]; // lowest SINR (dB) of each
export function cqiOf(sinrDb) {
  let c = null;
  for (const row of CQI1) if (sinrDb >= row[4]) c = row;
  return c; // null: below CQI 1 (out of range)
}
export const modulationOf = (sinrDb) => (MODULATION.find(([, t]) => sinrDb >= t) || [null])[0];
// RSRQ (dB) from the serving RSRP and the others (mW per resource element), loads 0-1, noise per RE:
// RSSI on the reference-signal symbols of two-port CRS: 4 RS + 8 data REs per RB, data busy by the load
export function rsrq(S, I, loadServing, loadOthers, N) {
  // I: total of the other cells (mW per RE); their data REs busy by loadOthers
  return 10 * lg(S / (S * (4 + 8 * loadServing) + I * (4 + 8 * loadOthers) + 12 * N));
}
