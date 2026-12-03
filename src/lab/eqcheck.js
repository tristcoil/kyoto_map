// Do the equations shown in the model reference and the sandbox (src/lab/equations.js) produce the numbers the
// engine computes? For one traced path (src/rf/path.js, which the GPU map matches to ~0.02 dB), each card's equation
// is evaluated again here from the variables the card displays, and compared with the value the engine used.
// Where an independent implementation exists (src/lab/reference.js: 3GPP UMa, Weissberger, O2I entry loss, the
// knife edge J(ν)), it is used instead of the engine's own code. Used by scripts/equations-check.mjs, for the lab's
// worlds in Node and for the Kyoto map in the browser.
//
// checkTrace(t, { model, rxH, bel }) → [{ id, got, want, diff }] (dB or km; diff = got − want). A value that is
// not a finite number where the other is counts as a failure (diff NaN), never as a skipped check.
//
// Cards with no check here, and why: DISPLAY_ONLY.

import * as R from './reference.js';
import * as P from '../rf/physics.js';

const lg = Math.log10;

// cards that compute nothing the engine uses (illustrations of geometry, and the radio side, which the lab's
// path-loss chain does not reach)
export const DISPLAY_ONLY = {
  fresnel: 'illustration: the first Fresnel radius at mid-path; the engine uses ν, not r1',
  ae: 'illustration: the Earth bulge at mid-path; the engine adds it per profile point (checked through bull/J)',
  dlos: 'illustration: the smooth-Earth horizon distance; Lsph uses it internally (checked through sph)',
  noise: 'radio side (thermal noise), not part of the path loss',
  sinr: 'radio side, not part of the path loss',
  shannon: 'radio side, not part of the path loss',
};

export function checkTrace(t, { model, rxH = 1.5, bel = 'low' }) {
  const out = [];
  const add = (id, got, want) => {
    if (Number.isFinite(got) && Number.isFinite(want)) out.push({ id, got, want, diff: got - want });
    else out.push({ id, got, want, diff: NaN });
  };
  const f = t.f, fGHz = f / 1000, A = t.antenna;
  // signal and antenna
  add('lambda', t.lam, 299792458 / (f * 1e6));
  add('antH', A.aH, A.omni ? 0 : -Math.min(12 * (A.phi / A.bwH) ** 2, model.ftb));
  add('antV', A.aV, -Math.min(12 * ((A.elev - A.tilt) / A.bwV) ** 2, model.slaV));
  add('ant', A.a, -Math.min(-(A.aH + A.aV), model.ftb));
  add('eirp', A.eirp, A.pRE + A.gain + A.a);
  // free space: the card's P.525 form (32.45 + 20 log f(MHz) + 20 log d(km))
  add('fspl', t.fspl, 32.45 + 20 * lg(f) + 20 * lg(t.d3 / 1000));
  // the decisive point's ν from its height over the line between the antennas (the reference library's ν), and its
  // knife-edge loss with the reference library's J(ν). Distances in the profile are km from the receiver
  if (t.dsm.point) {
    const Dk = t.D / 1000, d = t.dsm.point.d, line = (t.rx.h * (Dk - d) + t.tx.h * d) / Dk;
    add('nu', t.dsm.point.v, R.nuOf(t.dsm.point.h - line, d * 1000, (Dk - d) * 1000, t.lam));
    add('J', t.dsm.Luc, R.knifeEdgeJ(t.dsm.point.v));
  }
  // Bullington's equivalent edge (trans-horizon): d_b from the two slopes
  if (!t.dsm.los && t.dsm.point) add('bull', t.dsm.point.d, (t.tx.h - t.rx.h + t.dsm.Srim * (t.D / 1000)) / (t.dsm.Stim + t.dsm.Srim));
  add('taper', t.dsm.Lb, t.dsm.Luc + (1 - Math.exp(-t.dsm.Luc / 6)) * (10 + 0.02 * (t.D / 1000)));
  // the smooth curved Earth: the engine's own P.526 §3 code (no second implementation; checked against the exact
  // solution in the lab's horizon scenario) evaluated from the heights the card shows
  const sm = t.terrain.smooth;
  if (sm) add('sph', t.terrain.Lsph, P.sphericalEarth(t.D, Math.max(sm.htsp, 0), Math.max(sm.hrsp, 0), f));
  add('Ld', t.terrain.L, t.terrain.Lba + Math.max(t.terrain.Lsph - t.terrain.Lbs, 0));
  // buildings: over the roof, then with the sides
  add('Eb', t.EbVertical, model.buildings ? Math.max(t.dsm.Lb - t.terrain.Lba, 0) : 0);
  if (t.sides) {
    const s = t.sides, D = t.D;
    // the fade over the building's shadow boundary and its distance from the antenna
    add('sides', s.fade, Math.min(1, Math.max(0, s.vB / 0.78)) * Math.min(1, Math.max(0, (D - s.e - 10) / 10)));
    let tot = 10 ** (-s.top / 10);
    for (const e of [s.left, s.right]) {
      if (!e.pts) continue;
      // the silhouette's slopes (the way round) from its corners
      add('sides', e.Sa, Math.max(...e.pts.map((p) => p.o / p.d)));
      add('sides', e.Sb, Math.max(...e.pts.map((p) => p.o / (D - p.d))));
      // the corners again, by a second construction (gift wrapping from the receiver: each next corner is the point
      // seen at the steepest descent), then the face points dropped, then Deygout with the reference library's ν and
      // J(ν): the main corner by the largest ν, a secondary on each side weighted 0 → 1 over 5–15 m from it
      const all = [{ d: 0, o: 0 }, ...e.pts, { d: D, o: 0 }], hull = [all[0]];
      for (let i = 0; i < all.length - 1; ) {
        let best = i + 1;
        for (let j = i + 1; j < all.length; j++) {
          const sj = (all[j].o - all[i].o) / (all[j].d - all[i].d), sb = (all[best].o - all[i].o) / (all[best].d - all[i].d);
          if (sj > sb || (sj === sb && j > best)) best = j;
        }
        hull.push(all[best]); i = best;
      }
      const corners = [];
      for (let i = 1; i < hull.length - 1; i++) {
        const pr = corners[corners.length - 1], nx = i + 1 < hull.length - 1 ? hull[i + 1] : null;
        if (pr && nx && Math.abs(hull[i].o - (pr.o + ((nx.o - pr.o) * (hull[i].d - pr.d)) / (nx.d - pr.d))) < 0.02) continue;
        corners.push(hull[i]);
      }
      const main = corners.reduce((p, c) => (R.nuOf(c.o, c.d, D - c.d, t.lam) > R.nuOf(p.o, p.d, D - p.d, t.lam) ? c : p));
      const sec = (list, nuOf, gap) => list.reduce((b, c) => { const v = nuOf(c); return v > b.v ? { v, g: Math.min(1, Math.max(0, (gap(c) - 5) / 10)) } : b; }, { v: -Infinity, g: 0 });
      const r = sec(corners.filter((c) => c.d < main.d), (c) => R.nuOf(c.o - (main.o * c.d) / main.d, c.d, main.d - c.d, t.lam), (c) => main.d - c.d);
      const q = sec(corners.filter((c) => c.d > main.d), (c) => R.nuOf(c.o - (main.o * (D - c.d)) / (D - main.d), c.d - main.d, D - c.d, t.lam), (c) => c.d - main.d);
      add('sides', e.Llat, R.knifeEdgeJ(R.nuOf(main.o, main.d, D - main.d, t.lam)) + r.g * R.knifeEdgeJ(r.v) + q.g * R.knifeEdgeJ(q.v));
      // the way round: its lateral loss and the vertical-plane loss under it (terrain and other buildings along it,
      // which takes the place of the main path's L_ba)
      if (e.L !== null) { add('sides', e.L, e.Llat + e.Lv); tot += s.fade * 10 ** (-e.L / 10); }
    }
    add('sides', t.Eb, Math.max(-10 * lg(tot) - s.Lba, 0));
  }
  // the urban scattering level: 3GPP UMa NLoS from the reference library (independent code)
  const hBS = Math.min(150, Math.max(10, t.tx.hAg));
  if (!model.localUma) add('uma', t.plNlos, R.uma(t.d3, fGHz, hBS, rxH));
  else {
    // ITU-R M.2135-1 Table A1-2 UMa NLoS (typed again from the Report, with h_UT = 1.5 m in its last term and TR
    // 38.901's −0.6 (h_UT − 1.5)), never below the reference library's UMa LoS
    const W = t.streetW, h = t.bldH;
    const pl = 161.04 - 7.1 * lg(W) + 7.5 * lg(h) - (24.37 - 3.7 * (h / hBS) ** 2) * lg(hBS) + (43.42 - 3.1 * lg(hBS)) * (lg(t.d3) - 3)
      + 20 * lg(fGHz) - (3.2 * lg(11.75 * 1.5) ** 2 - 4.97) - 0.6 * (rxH - 1.5);
    add('umaLocal', t.plNlos, Math.max(R.uma(t.d3, fGHz, hBS, rxH, true), pl));
  }
  add('Es', t.Es, Math.max(t.plNlos - t.fspl + model.scatter, 0));
  if (model.losBp) {
    const d2 = Math.sqrt(Math.max(t.d3 * t.d3 - (hBS - rxH) ** 2, 1)), dbp = (4 * (hBS - 1) * Math.max(rxH - 1, 0.5) * fGHz * 1e9) / 299792458;
    const raw = d2 > dbp ? 18 * lg(t.d3) - 9 * lg(dbp * dbp + (hBS - rxH) ** 2) : 0;
    add('Ebp', t.Ebp, (t.urbanW ?? 0) > 0 ? Math.max(raw * t.urbanW - t.Lt, 0) : 0);
  }
  // terrain in the city: the split at the roofs, the receiver's horizon behind large-scale terrain, the direct path
  if (model.localRelief) {
    const r = t.relief;
    add('relief', r.raise, Math.max(Math.min(1, Math.max(0, r.n / 8)) * r.hMean - rxH, 0));
    add('relief', t.LtLoc, t.Lt - t.LtLarge);
    add('relief', t.LtLarge, Math.min(r.raise > 0 ? r.large.L * model.terrain : t.Lt, t.Lt));
    if (t.E && t.horizon && t.Ebh > 0) {
      // P.526 §4.3 again with the reference library, then the tapered correction once
      const D = t.D, two = R.p526TwoEdges({ a: D - t.E.s, b: t.E.s - t.horizon.s, c: t.horizon.s, y1: t.E.h, y2: t.horizon.h, yt: t.tx.h, yr: t.rx.h }, t.lam);
      const tapered = two.L + (1 - Math.exp(-two.L / 6)) * (10 + 0.02 * (D / 1000));
      add('horizon', t.Ebh, Math.max(tapered - r.large.Lba, 0));
    }
  }
  const Edir = Math.max((t.LtLoc ?? 0) + Math.max(t.Eb, t.Ebp ?? 0), Math.min(1, (t.LtLarge ?? 0) / 6) * (t.Ebh ?? 0));
  add('relief', t.Edir, Edir);
  add('Eu', t.Eu, -10 * lg(10 ** (-Edir / 10) + 10 ** (-t.Es / 10)));
  // trees: Weissberger from the reference library, then the union with the path over the crowns
  add('veg', t.foliage.through ?? t.foliage.L, model.foliage ? R.weissberger(t.foliage.depth, fGHz) : 0);
  if (t.foliage.over !== null && t.foliage.over !== undefined) {
    const a = 10 ** (-t.foliage.through / 10), b = 10 ** (-t.foliage.over / 10);
    add('vegOver', t.foliage.L, -10 * lg(a + b - a * b));
  }
  // indoors: entry loss (reference library) and the two ways in
  if (t.indoor) {
    add('bel', t.bel, R.o2i(fGHz, bel));
    add('Lin', t.Lin, -10 * lg(10 ** (-(t.Edir + 0.5 * t.dIn) / 10) + 10 ** (-(t.Es + 0.5 * Math.min(t.dWall, t.dIn)) / 10)) - t.Eu);
  }
  // the budget
  add('L', t.pl, t.fspl + t.LtLarge + t.Eu + t.foliage.L + t.bel + t.Lin);
  add('rsrp', t.rsrp, A.eirp - t.pl + t.cal);
  return out;
}

// summary over many traces: per equation, how many checks and the largest difference
export function summarise(results) {
  const by = new Map();
  for (const r of results.flat()) {
    const e = by.get(r.id) || { id: r.id, n: 0, max: 0 };
    e.n++; e.max = Number.isNaN(r.diff) ? Infinity : Math.max(e.max, Math.abs(r.diff));
    by.set(r.id, e);
  }
  return [...by.values()];
}
