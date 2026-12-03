// One radio path traced on the CPU, step for step as the GPU shader does it (engine.js FRAG), with every
// intermediate value kept: the profile under the ray, the Bullington points, each loss term and the link
// budget. Used for the path profile and link budget readout and checked against the GPU map
// (scripts/rf-check.mjs: the two agree to a few hundredths of a dB).

import * as P from './physics.js';
import { BANDS, MODEL, CALIBRATION, OP_BANDS } from './engine.js';

const QB = 0.6, QV = 0.1, NS = 512;

// the sample spacing of the profile (shader: stepAt; FINE = the surface's cell, 5 m in Kyoto). Positions are
// computed in single precision like the shader's, so that a sample near a cell edge falls on the same side on
// the CPU as on the GPU
const f32 = Math.fround;
const stepAt = (s, D, i, FINE) => f32(Math.max(Math.min(Math.max(f32(s * 0.07), FINE), 20), f32(f32(D - s) / (NS - i))));

// cov: a Coverage with a finished run; sec: one of cov.secs; (x, z): a point (snapped to its map cell's centre
// unless exact is set, as the map shows cells). The propagation lab passes its own world in the same shape, with
// cov.model, cov.band, cov.cal and cov.grid overriding the Kyoto run's MODEL, band table, calibration and 10 m grid
export function tracePath(cov, sec, x, z, { exact = false, op = null } = {}) {
  const S = cov.surface, p = cov.params, M = cov.model ?? MODEL, band = cov.band ?? BANDS[p.band];
  const GRID = typeof cov.grid === 'number' ? cov.grid : 10, FINE = S.cell ?? 5; // Kyoto's cov.grid is its tile list
  if (!exact) {
    x = cov.map.x0 + (Math.floor((x - cov.map.x0) / GRID) + 0.5) * GRID;
    z = cov.map.z0 + (Math.floor((z - cov.map.z0) / GRID) + 0.5) * GRID;
  }
  const f = band.f, lam = P.lambda(f), fGHz = f / 1000;
  const fine = (qx, qz) => {
    const i = Math.min(S.nx - 1, Math.max(0, Math.floor(f32(f32(qx - S.x0) / FINE)))), j = Math.min(S.nz - 1, Math.max(0, Math.floor(f32(f32(qz - S.z0) / FINE))));
    const k = (j * S.nx + i) * 2;
    return [S.rg[k] * QB, S.rg[k + 1] * QV];
  };
  const coarse = (qx, qz) => {
    const C = FINE * 4;
    const i = Math.min(S.cnx - 1, Math.max(0, Math.floor(f32(f32(qx - S.x0) / C)))), j = Math.min(S.cnz - 1, Math.max(0, Math.floor(f32(f32(qz - S.z0) / C))));
    const k = (j * S.cnx + i) * 2;
    return [S.cg[k] * QB, S.cg[k + 1] * QV];
  };
  const rxH = p.rxH ?? 1.5;
  const g1 = cov.demAt(x, z);
  const indoor = fine(x, z)[0] > 2;
  // how built-up the street is: 1 with a building within 16 m, 0 beyond 36 m, linear between (as the shader)
  const urbanW = indoor ? 1 : Math.min(1, Math.max(0, (36 - nearCell(fine, x, z, true, 40)) / 20));
  // the surroundings within 100 m (as the shader): street width, average building height, building samples of 40
  const sur = (M.localUma ?? 0) > 0.5 || (M.localRelief ?? 0) > 0.5 ? surroundings(fine, x, z, indoor) : [20, 20, 0];
  const wh = (M.localUma ?? 0) > 0.5 ? sur : [20, 20];
  // the representative clutter height (ITU-R P.2108 §3.1): the average roof height around, weighted by how built-up
  // the surroundings are (full from 8 of 40 samples); the large-scale terrain is taken to the receiver raised to it
  const clutterH = Math.min(1, Math.max(0, sur[2] / 8)) * sur[1];
  const raise = (M.localRelief ?? 0) > 0.5 ? Math.max(clutterH - rxH, 0) : 0;
  const h1 = g1 + rxH, h0 = sec.hAbs, gs = sec.ground;
  const dvx = f32(x - sec.x), dvz = f32(z - sec.z);
  const D = f32(Math.max(f32(Math.hypot(dvx, dvz)), 1)), dh = h0 - h1, d3 = Math.sqrt(D * D + dh * dh);

  // ---- antenna: TR 36.814 pattern towards the receiver
  let phi = 0, aH = 0;
  if (!sec.omni) {
    const brg = Math.atan2(dvx, -dvz);
    phi = Math.abs(((((brg - sec.az + 3 * Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI) * (180 / Math.PI);
    aH = -Math.min(12 * (phi / sec.bwH) ** 2, M.ftb);
  }
  const elev = Math.atan2(dh, D) * (180 / Math.PI); // depression angle from the antenna (deg)
  const theta = elev - sec.tilt;
  const aV = -Math.min(12 * (theta / sec.bwV) ** 2, M.slaV);
  const ant = -Math.min(-(aH + aV), M.ftb);
  const fspl = P.fspl(d3, f);
  const eirp = sec.pRE + sec.gain + ant;

  // ---- the profile, receiver (s = 0) to antenna (s = D), as the shader: steps longer than 7.5 m read the
  // max-pooled coarse grid as a bound (at every position the step would sample) and are re-sampled on the fine grid
  // where the bound could matter, where terrain is near the ray, or inside the receiver's own building
  const dir = [f32(-dvx / D), f32(-dvz / D)];
  const samples = [];
  let s = 0, dIn = 0, dveg = 0, inside = indoor, nuTprev = -1e9, vB = -1e9, sB = -1;
  const useB = M.buildings ? 1 : 0;
  const point = (sp, len, isFine, main) => {
    const qx = f32(x + f32(dir[0] * sp)), qz = f32(z + f32(dir[1] * sp));
    const g = cov.demAt(qx, qz);
    const [b0, canopy] = isFine ? fine(qx, qz) : coarse(qx, qz);
    let bld = b0 * useB;
    let own = false;
    // on the raw height; the wall lies between the last sample inside and the first outside: the midpoint (as the shader)
    if (inside) { if (b0 > 2) { dIn = sp; bld = 0; own = true; } else { inside = false; dIn = 0.5 * (dIn + sp); } }
    const ray = h1 + (dh * sp) / D;
    const top = g + bld;
    // crowns from 30% of the tree's height to its top, 1 m soft edges (as the shader)
    const crown = canopy > 0.5 ? Math.min(1, Math.max(0, ray - Math.max(top, g + 0.3 * canopy))) * Math.min(1, Math.max(0, g + canopy - ray)) : 0;
    dveg += len * crown;
    // the building that obstructs most: the largest ν where a building stands (Deygout's main edge), as the shader
    if (bld > 0.5) {
      const st = D - sp, v = (top + (sp * st) / (2 * P.AE) - (h1 * st + h0 * sp) / D) * Math.sqrt((2 * D) / (lam * sp * st));
      if (v > vB) { vB = v; sB = sp; }
    }
    samples.push({ s: sp, x: qx, z: qz, g, bld, own, canopy, top, ray, inCanopy: crown > 0, step: len, main });
  };
  for (let i = 0; i < NS; i++) {
    const stp = stepAt(s, D, i, FINE);
    const s0 = s;
    s = f32(s + stp);
    if (s >= D - 2) break;
    const qx = f32(x + f32(dir[0] * s)), qz = f32(z + f32(dir[1] * s));
    const g = cov.demAt(qx, qz), st = D - s;
    const fn = Math.sqrt((2 * D) / (lam * s * st)), line = (h1 * st + h0 * s) / D, bul = (s * st) / (2 * P.AE);
    const nuT = (g + bul - line) * fn;
    let nsub = 1;
    const all = (M.refineAll ?? 0) > 0.5; // test switch (scripts/refine-check.mjs): re-sample every long step
    if (stp > 7.5 || (inside && stp > FINE * 1.001)) {
      // the bound at every position the step would sample, as the shader
      const m = Math.ceil(stp / FINE - 0.001);
      let refine = all || inside || Math.max(nuT, nuTprev) > -2.5;
      for (let k = 1; k <= Math.min(m, 8) && !refine; k++) {
        const sk = k === m ? s : f32(s0 + f32(k * f32(stp / m))), stk = D - sk;
        const [cb, cc] = coarse(f32(x + f32(dir[0] * sk)), f32(z + f32(dir[1] * sk)));
        const fk = Math.sqrt((2 * D) / (lam * sk * stk)), lk = (h1 * stk + h0 * sk) / D;
        refine = (g + Math.max(cb * useB, cc) + (sk * stk) / (2 * P.AE) - lk) * fk > -0.78 || (cc > 0.5 && lk < g + cc + 1);
      }
      if (refine && m <= 8) nsub = m;
    }
    if (nsub === 1) point(s, stp, stp <= 7.5, true);
    else for (let k = 1; k <= nsub; k++) point(k === nsub ? s : f32(s0 + f32(k * f32(stp / nsub))), f32(stp / nsub), true, k === nsub);
    nuTprev = nuT;
  }
  // profiles for P.526: distances in km from the receiver end, heights above sea level; ends under the terminals.
  // Bullington sees every sample; the smooth-surface fit (eq. 58-64) the main samples only, as the shader
  const mainS = samples.filter((q) => q.main);
  const dk = [0, ...samples.map((q) => q.s / 1000), D / 1000];
  const hT = [g1, ...samples.map((q) => q.g), gs];
  const hA = [g1, ...samples.map((q) => q.top), gs];
  const fitT = { d: [0, ...mainS.map((q) => q.s / 1000), D / 1000], h: [g1, ...mainS.map((q) => q.g), gs] };
  const terrain = P.generalPath(dk, hT, h1, h0, f, fitT);
  const Lt = terrain.L * (M.terrain ?? 1);
  // split at the local roof height (as the shader): the large-scale part shadows the street's scatterers too and
  // stays outside the urban sum; the local part (relief near the receiver, below the roofs) blocks the direct path only
  const terrainLarge = raise > 0 ? P.generalPath(dk, hT, f32(h1 + raise), h0, f, fitT) : terrain;
  const LtLarge = raise > 0 ? Math.min(terrainLarge.L * (M.terrain ?? 1), Lt) : Lt, LtLoc = Lt - LtLarge;
  const dsm = P.bullington(dk, hA, h1, h0, lam);
  // the crowns as an opaque obstacle (the path over the canopy), as the shader: canopy > 0.5 m counts
  const hV = [g1, ...samples.map((q) => Math.max(q.top, q.g + (q.canopy > 0.5 ? q.canopy : 0))), gs];
  let Eb = M.buildings ? Math.max(dsm.Lb - terrain.Lba, 0) : 0;
  const EbVertical = Eb;
  // around the sides of the building that obstructs most (ITU-R P.526-16 §5.1 with §4.3's double edges), as the
  // shader: only where it blocks the ray itself, faded in over its shadow boundary (ν 0 → 0.78) and as its front face
  // moves 10 → 20 m from the antenna; a side traced only if it could lower the loss by more than ~0.4 dB
  let sides = null;
  if ((M.sides ?? 0) > 0.5 && Eb > 0.5 && vB > 0) {
    const g = { cov, fine, x, z, dir, D, hts: h1, hrs: h0, lam, useB, FINE };
    const sBack = buildingEnd(g, sB, -2.5), sFront = buildingEnd(g, sB, 2.5);
    const a = Math.max(sBack - 1.25, 1), e = Math.min(sFront + 1.25, D - 1);
    const fade = Math.min(1, Math.max(0, vB / 0.78)) * Math.min(1, Math.max(0, (D - e - 10) / 10));
    if (fade > 0) {
      let tot = 10 ** (-dsm.Lb / 10);
      const one = (side) => {
        const sil = silhouette(g, sBack, sFront, a, e, side);
        if (!sil) return { w: null, Sa: null, Sb: null, Llat: null, Lv: null, L: null };
        const dey = lateralLoss(sil.pts, D, lam), Llat = dey.L;
        sil.deygout = dey;
        if (!(terrain.Lba + Llat < dsm.Lb + 10)) return { ...sil, Llat, Lv: null, L: null };
        const Lv = sideProfile(g, sil, side, indoor);
        tot += fade * 10 ** (-(Llat + Lv) / 10);
        return { ...sil, Llat, Lv, L: Llat + Lv };
      };
      const left = one(1), right = one(-1);
      Eb = Math.max(-10 * Math.log10(tot) - terrain.Lba, 0);
      sides = { sB, vB, sBack, sFront, a, e, fade, left, right, top: dsm.Lb, Lba: terrain.Lba };
    }
  }
  // urban scattering floor: 3GPP TR 38.901 UMa NLoS above free space, + the calibrated offset
  const hBS = Math.min(150, Math.max(10, h0 - gs));
  const plN = (M.localUma ?? 0) > 0.5 ? P.umaNlosOpt(d3, fGHz, hBS, rxH, wh[0], wh[1]) : P.umaNlos(d3, fGHz, hBS, rxH);
  const Es = Math.max(plN - fspl + M.scatter, 0);
  // street-level line of sight in a built-up area: the 3GPP UMa LoS breakpoint (effective ground 1 m), beyond what
  // the terrain term gives, fading out as the path is obstructed (as the shader)
  let Ebp = 0;
  if ((M.losBp ?? 0) > 0.5 && urbanW > 0) {
    const d2 = Math.sqrt(Math.max(d3 * d3 - (hBS - rxH) ** 2, 1));
    const dbpS = (4 * (hBS - 1) * Math.max(rxH - 1, 0.5) * fGHz * 1e9) / P.C_LIGHT;
    if (d2 > dbpS) Ebp = 18 * Math.log10(d3) - 9 * Math.log10(dbpS * dbpS + (hBS - rxH) ** 2);
    Ebp = Math.max(Ebp * urbanW - Lt, 0);
  }
  // the direct path: the larger of the rooftop diffraction and the street breakpoint; with the scattered level as powers
  // behind large-scale terrain, the receiver's own horizon (the last roof or bank before it) as Deygout's secondary
  // edge: J(ν) against the line from the large-scale path's equivalent edge (Bullington over the terrain to the
  // receiver raised to the roofs; the antenna itself when that path is clear) to the receiver. Bullington's single
  // edge merges a ridge and the roofs near the receiver and loses this term. Only where the horizon is a building
  // (a terrain horizon is the terrain's own edge, already counted); it counts once the large-scale terrain loss
  // reaches 6 dB (in proportion below), and as the larger of it and the vertical-plane result
  let horizon = null;
  {
    const ae2 = 2 * P.AE;
    let best = -Infinity;
    for (const q of samples) { const v = (q.top + (q.s * (D - q.s)) / ae2 - h1) / q.s; if (v > best) { best = v; horizon = { s: q.s, h: q.top + (q.s * (D - q.s)) / ae2, building: q.bld * useB > 0.5 }; } }
  }
  let Ebh = 0, wE = 0, E = null, Tc = null;
  if ((M.localRelief ?? 0) > 0.5 && horizon?.building && LtLarge > 0) {
    const big = P.bullington(dk, hT, h1 + raise, h0, lam);
    E = big.los || !big.point ? null : { s: big.point.d * 1000, h: big.point.h };
    if (E && horizon.s < E.s - 1 && E.s < D - 1) {
      // ITU-R P.526-16 §4.3 (eq. 41-43) over two edges: the large-scale path's equivalent edge E and the receiver's
      // horizon S. In the frame of the antenna: a = antenna→E, b = E→S, c = S→receiver; h1, h2 their heights above
      // the direct path, p, q their ν (eq. 42); the one with the larger ν is the main edge (L1, against the direct
      // path), the other's L2 is against the sub-path through the main edge; Tc, 0–6 dB, corrects Deygout's
      // overestimate for the separation and the heights (eq. 41); a secondary edge never lowers the loss
      const a = D - E.s, b = E.s - horizon.s, c = horizon.s, n = a + b + c;
      const dline = (sd) => h1 + ((h0 - h1) * sd) / D, h1e = E.h - dline(E.s), h2e = horizon.h - dline(horizon.s);
      const p = Math.sqrt(((2 / lam) * n) / (a * (b + c))) * h1e, q = Math.sqrt(((2 / lam) * n) / ((a + b) * c)) * h2e;
      const alpha = Math.atan(Math.sqrt((b * n) / (a * c))), J = (v) => (v > -0.78 ? P.knifeEdge(v) : 0);
      let L1, L2, ratio, pm;
      if (p >= q) { // E main; S against the line E → receiver
        L1 = J(p); pm = p; ratio = q / p;
        L2 = J((horizon.h - (h1 + ((E.h - h1) * horizon.s) / E.s)) * Math.sqrt((2 * (b + c)) / (lam * b * c)));
      } else { // S main; E against the line antenna → S
        L1 = J(q); pm = q; ratio = p / q;
        L2 = J((E.h - (h0 + ((horizon.h - h0) * a) / (a + b))) * Math.sqrt((2 * (a + b)) / (lam * a * b)));
      }
      Tc = pm > 0 ? (12 - 20 * Math.log10(2 / (1 - alpha / Math.PI))) * Math.max(ratio, 0) ** (2 * pm) : 0; // eq. 41: 0 … 6 dB
      const L43 = L1 + Math.max(L2 - Tc, 0);
      // P.526's tapered correction once over the two-edge loss, and the large-scale path's smooth-Earth part
      const direct = L43 + (1 - Math.exp(-L43 / 6)) * (10 + 0.02 * (D / 1000)) + (LtLarge - big.Lb);
      Ebh = Math.max(direct - LtLarge, 0);
    }
    wE = Math.min(1, LtLarge / 6);
  }
  // the direct or diffracted path beyond the large-scale terrain (local relief, then buildings or the breakpoint; or
  // the receiver's horizon behind that terrain), against the scattered field, as powers
  const Edir = Math.max(LtLoc + Math.max(Eb, Ebp), wE * Ebh);
  const Eu = -10 * Math.log10(10 ** (-Edir / 10) + 10 ** (-Es / 10));
  const Lthrough = P.foliage(dveg, fGHz) * (M.foliage ?? 1);
  // through the crowns or over them (ITU-R P.833: the loss saturates as energy goes over the canopy): a union
  let Lveg = Lthrough, Ev = null;
  if ((M.canopy ?? 0) > 0.5 && Lthrough > 0) {
    Ev = Math.max(P.bullington(dk, hV, h1, h0, lam).Lb - dsm.Lb, 0);
    const a = 10 ** (-Lthrough / 10), b = 10 ** (-Ev / 10);
    Lveg = -10 * Math.log10(Math.max(a + b - a * b, 1e-30));
  }
  // indoor distances: along the path to the wall it crosses (dIn, any depth), and to the nearest exterior wall in any
  // of 8 directions, up to 50 m (as the shader's nearCell)
  const dWall = indoor ? nearCell(fine, x, z, false, 50) : 0;
  // indoors, 0.5 dB per metre inside (3GPP TR 38.901 O2I), two routes added as powers, each outdoor field entering
  // once (as the shader): the direct or diffracted field, max(Eb, Ebp), through the wall this path crosses; the
  // scattered street field, the median Es, through the nearest exterior wall
  const bel = indoor ? cov.bel : 0;
  const routeIn = indoor ? -10 * Math.log10(10 ** (-(Edir + P.INDOOR_DB_PER_M * dIn) / 10) + 10 ** (-(Es + P.INDOOR_DB_PER_M * Math.min(dWall, dIn)) / 10)) : Eu;
  const Lin = indoor ? routeIn - Eu : 0; // what being inside adds beyond the outdoor urban excess (entry loss apart)
  const pl = fspl + LtLarge + routeIn + bel + Lveg;
  const cal = cov.cal ?? (CALIBRATION.get(`${op ?? p.op}:${p.band}`) || { a: 0, b: 0 });
  const calDb = cal.a + cal.b * Math.log10(d3);
  const rsrp = eirp - pl + calDb;
  // the first Fresnel zone along the direct ray, and how much of it the obstacles fill
  let clearance = Infinity;
  for (const q of samples) {
    const r1 = P.fresnelRadius(q.s, D - q.s, lam);
    const bul = (q.s * (D - q.s)) / (2 * P.AE);
    clearance = Math.min(clearance, (q.ray - (q.top + bul)) / r1);
  }
  return {
    x, z, indoor, rx: { x, z, ground: g1, h: h1 }, tx: { x: sec.x, z: sec.z, ground: gs, h: h0, hAg: h0 - gs }, sector: sec,
    D, d3, f, lam, band, samples, dIn, dWall,
    antenna: { phi, elev, theta, aH, aV, a: ant, gain: sec.gain, pRE: sec.pRE, eirp, tilt: sec.tilt, bwH: sec.bwH, bwV: sec.bwV, omni: sec.omni },
    fspl, terrain, Lt, LtLarge, LtLoc, relief: { clutterH, raise, n: sur[2], hMean: sur[1], large: terrainLarge }, dsm, Eb, EbVertical, sides, Es, Ebp, Edir, Ebh, wE, horizon, E, Tc, urbanW, urban: urbanW > 0, routeIn, streetW: wh[0], bldH: wh[1], plNlos: plN, Eu, foliage: { depth: dveg, L: Lveg, through: Lthrough, over: Ev }, bel, Lin, pl, cal: calDb, rsrp,
    clearance, // smallest (ray − obstacle) / first Fresnel radius along the path (< 0: the ray is blocked)
  };
}

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [0.70710678, 0.70710678], [-0.70710678, 0.70710678], [0.70710678, -0.70710678], [-0.70710678, -0.70710678]].map(([a, b]) => [f32(a), f32(b)]);
// ---- around a building's sides (shader obstructs, buildingEnd, silhouette, lateralLoss, sideProfile). g: the path
// geometry { cov, fine, x, z, dir, D, hts, hrs, lam, useB, FINE }; positions in single precision as the shader's
const SIL_N = 17; // cross-sections of a silhouette at most (as the shader)
const at = (g, s, o, side) => { // p1 + dir·s + perp·o, perp = (−dir.z, dir.x)·side
  const px = f32(-g.dir[1] * side), pz = f32(g.dir[0] * side);
  return [f32(f32(g.x + f32(g.dir[0] * s)) + f32(px * o)), f32(f32(g.z + f32(g.dir[1] * s)) + f32(pz * o))];
};
function obstructs(g, qx, qz, s) {
  const st = g.D - s, b = g.fine(qx, qz)[0] * g.useB;
  return b > 0.5 && g.cov.demAt(qx, qz) + b + (s * st) / (2 * P.AE) >= (g.hts * st + g.hrs * s) / g.D;
}
// as the shader: one clear sample (a staircase corner cell) is stepped over
function buildingEnd(g, sB, step) {
  let sK = sB, miss = 0;
  for (let k = 1; k <= 80; k++) {
    const s2 = f32(sB + f32(step * k));
    if (s2 <= 2.5 || s2 >= g.D - 2.5) break;
    const [qx, qz] = at(g, s2, 0, 1);
    if (obstructs(g, qx, qz, s2)) { sK = s2; miss = 0; } else if (++miss >= 2) break;
  }
  return sK;
}
function silhouette(g, sBack, sFront, a, e, side) {
  const { D } = g, M = Math.min(SIL_N, Math.max(2, Math.ceil(f32(f32(sFront - sBack) / 2.5)) + 1));
  let Sa = 0, Sb = 0, w = 0;
  const pts = [];
  for (let m = 0; m < M; m++) {
    const s = f32(sBack + f32(f32(f32(sFront - sBack) * m) / (M - 1))), d = f32(a + f32(f32(f32(e - a) * m) / (M - 1)));
    let o = -1;
    for (let k = 1; k <= 30; k++) {
      const [qx, qz] = at(g, s, 5 * k, side);
      if (!obstructs(g, qx, qz, s)) { o = 5 * k; break; }
    }
    if (o < 0) return null;
    // the edge between the last blocked and the first clear step, by bisection (to 0.005 m), as the shader
    let lo = o - 5;
    for (let j = 0; j < 10; j++) {
      const mid = 0.5 * (lo + o), [qx, qz] = at(g, s, mid, side);
      if (obstructs(g, qx, qz, s)) lo = mid; else o = mid;
    }
    o = 0.5 * (lo + o);
    pts.push({ d, o });
    Sa = Math.max(Sa, f32(o / d)); Sb = Math.max(Sb, f32(o / f32(D - d))); w = Math.max(w, o);
  }
  return { Sa, Sb, w, pts };
}
// the loss round one side, as the shader: the corners are the vertices of the string stretched over the silhouette
// from the receiver (0, 0) to the antenna (D, 0) (upper convex hull), less those within 0.02 m of the line between
// their neighbouring silhouette vertices (a straight face; the vertices next to the ends are always corners); Deygout's method over them (main corner by the largest ν, the largest secondary on each side against the
// line from it to that end, J(ν) of P.526-16 eq. 31), a secondary weighted 0 → 1 as its distance from the main corner
// grows from 5 to 15 m (the 5 m raster cannot resolve closer corners). pts: [{ d from the receiver, o across }]
export function lateralLoss(pts, D, lam) {
  const hull = [{ d: 0, o: 0 }];
  for (const p of [...pts, { d: D, o: 0 }]) {
    while (hull.length >= 2) {
      const p0 = hull[hull.length - 2], p1 = hull[hull.length - 1];
      if (p1.o - (p0.o + ((p.o - p0.o) * (p1.d - p0.d)) / (p.d - p0.d)) > 0) break;
      hull.pop();
    }
    hull.push(p);
  }
  const corners = [];
  for (let i = 1; i < hull.length - 1; i++) {
    const prev = corners.length ? corners[corners.length - 1] : null, next = i + 1 < hull.length - 1 ? hull[i + 1] : null;
    if (prev && next && Math.abs(hull[i].o - (prev.o + ((next.o - prev.o) * (hull[i].d - prev.d)) / (next.d - prev.d))) < 0.02) continue;
    corners.push(hull[i]);
  }
  if (!corners.length) return { L: 0, corners, main: null, nuR: null, nuT: null, gR: 0, gT: 0 };
  let im = 0, vm = -Infinity;
  corners.forEach((p, i) => { const v = p.o * Math.sqrt((2 * D) / (lam * p.d * (D - p.d))); if (v > vm) { vm = v; im = i; } });
  const { d: dm, o: om } = corners[im];
  let vr = -Infinity, vt = -Infinity, gR = 0, gT = 0;
  corners.forEach(({ d, o }, i) => {
    if (i < im) {
      const v = (o - (om * d) / dm) * Math.sqrt((2 * dm) / (lam * d * (dm - d)));
      if (v > vr) { vr = v; gR = Math.min(1, Math.max(0, (dm - d - 5) / 10)); }
    } else if (i > im) {
      const v = (o - (om * (D - d)) / (D - dm)) * Math.sqrt((2 * (D - dm)) / (lam * (d - dm) * (D - d)));
      if (v > vt) { vt = v; gT = Math.min(1, Math.max(0, (d - dm - 5) / 10)); }
    }
  });
  const J = (v) => (v > -0.78 ? P.knifeEdge(v) : 0);
  return { L: J(vm) + gR * J(vr) + gT * J(vt), corners, main: { d: dm, o: om, nu: vm }, nuR: Number.isFinite(vr) ? vr : null, nuT: Number.isFinite(vt) ? vt : null, gR, gT };
}
function sideProfile(g, sil, side, indoor) {
  const { D, hts, hrs, lam } = g;
  let St = -1e9, Sr = -1e9, vm = -1e9, s = 0, own = indoor;
  for (let i = 0; i < NS; i++) {
    s = f32(s + Math.min(stepAt(s, D, i, g.FINE), 10));
    if (s >= D - 2) break;
    const lat = f32(Math.min(Math.min(f32(sil.Sa * s), f32(sil.Sb * f32(D - s))), sil.w) + 2.5);
    const [qx, qz] = at(g, s, lat, side);
    const c = g.fine(qx, qz)[0];
    if (own) { if (c > 2) continue; own = false; }
    const st = D - s, top = g.cov.demAt(qx, qz) + c * g.useB + (s * st) / (2 * P.AE), line = (hts * st + hrs * s) / D;
    St = Math.max(St, (top - hts) / s); Sr = Math.max(Sr, (top - hrs) / st); vm = Math.max(vm, (top - line) * Math.sqrt((2 * D) / (lam * s * st)));
  }
  // the shader's bullington() from running maxima: line of sight or the equivalent edge, then the taper
  return bullingtonFromMaxima(St, Sr, vm, hts, hrs, D, lam);
}
function bullingtonFromMaxima(Stim, Srim, vmax, hts, hrs, D, lam) {
  let Luc;
  if (Stim < (hrs - hts) / D) Luc = P.knifeEdge(vmax);
  else {
    const db = Math.min(D - 0.5, Math.max(0.5, (hrs - hts + Srim * D) / Math.max(Stim + Srim, 1e-9)));
    Luc = P.knifeEdge((hts + Stim * db - (hts * (D - db) + hrs * db) / D) * Math.sqrt((2 * D) / (lam * db * (D - db))));
  }
  return Luc + (1 - Math.exp(-Luc / 6)) * (10 + 0.00002 * D);
}

// the receiver's street width and the area's average building height (shader surroundings)
const AX = [[1, 0], [0, 1], [0.70710678, 0.70710678], [0.70710678, -0.70710678]].map(([a, b]) => [f32(a), f32(b)]);
function freeRun(fine, x, z, ux, uz) {
  for (let j = 1; j <= 10; j++) { const d = j * 5; if (fine(f32(x + f32(ux * d)), f32(z + f32(uz * d)))[0] > 2) return d - 2.5; }
  return 50;
}
function surroundings(fine, x, z, indoor) {
  let W = 20;
  if (!indoor) {
    let w = 1e9;
    for (const [ux, uz] of AX) w = Math.min(w, freeRun(fine, x, z, ux, uz) + freeRun(fine, x, z, -ux, -uz));
    W = Math.min(50, Math.max(5, w));
  }
  let sum = 0, cnt = 0;
  for (let r = 1; r <= 5; r++) for (const [ux, uz] of DIRS) {
    const hb = fine(f32(x + f32(ux * (20 * r))), f32(z + f32(uz * (20 * r))))[0];
    if (hb > 2) { sum += hb; cnt++; }
  }
  return [W, Math.min(50, Math.max(5, cnt ? sum / cnt : 5)), cnt];
}
// distance to the nearest cell that is (building) or is not a building, 8 directions, 10 steps to far (shader nearCell)
function nearCell(fine, x, z, building, far) {
  let best = far + 0.001;
  for (const [ux, uz] of DIRS) {
    for (let j = 1; j <= 10; j++) {
      const d = f32(j * f32(far / 10));
      if (d >= best) break;
      if ((fine(f32(x + f32(ux * d)), f32(z + f32(uz * d)))[0] > 2) === building) { best = d; break; }
    }
  }
  return Math.min(best, far);
}

// the antennas the GPU considered for one map cell, in its order and with its decisions: out of reach, below
// the free-space bound (pruned: 30 dB under the best so far, only its bound − 25 dB counts as interference),
// or traced in full. Replays the shader's loop on the CPU for the explainer.
export function candidatesAt(cov, x, z) {
  const I = cov.index, GRID = 10;
  if (!I) return null;
  x = cov.map.x0 + (Math.floor((x - cov.map.x0) / GRID) + 0.5) * GRID;
  z = cov.map.z0 + (Math.floor((z - cov.map.z0) / GRID) + 0.5) * GRID;
  const ci = Math.min(I.nxI - 1, Math.max(0, Math.floor((x - cov.map.x0) / I.cell)));
  const cj = Math.min(I.nzI - 1, Math.max(0, Math.floor((z - cov.map.z0) / I.cell)));
  const off = I.idx[(cj * I.nxI + ci) * 2], cnt = I.idx[(cj * I.nxI + ci) * 2 + 1];
  const band = BANDS[cov.params.band], M = MODEL, rxH = cov.params.rxH ?? 1.5;
  const g1 = cov.demAt(x, z), indoor = cov.surface.building(x, z) > 2, h1 = g1 + rxH;
  const out = [];
  let best = -999;
  for (let n = 0; n < cnt; n++) {
    const sec = cov.secs[I.list[off + n]];
    const dvx = x - sec.x, dvz = z - sec.z, D = Math.max(Math.hypot(dvx, dvz), 1);
    if (D > sec.radius) { out.push({ sec, D, state: 'reach' }); continue; }
    const dh = sec.hAbs - h1, d3 = Math.sqrt(D * D + dh * dh);
    let aH = 0;
    if (!sec.omni) {
      const brg = Math.atan2(dvx, -dvz);
      const phi = Math.abs(((((brg - sec.az + 3 * Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI) * (180 / Math.PI);
      aH = -Math.min(12 * (phi / sec.bwH) ** 2, M.ftb);
    }
    const th = Math.atan2(dh, D) * (180 / Math.PI) - sec.tilt;
    const aV = -Math.min(12 * (th / sec.bwV) ** 2, M.slaV);
    const ant = -Math.min(-(aH + aV), M.ftb);
    const ub = sec.pRE + sec.gain + ant - P.fspl(d3, band.f) - (indoor ? cov.bel : 0);
    if (ub < best - M.prune) { out.push({ sec, D, ub, state: 'pruned' }); continue; }
    const rsrp = tracePath(cov, sec, x, z).rsrp;
    out.push({ sec, D, ub, rsrp, state: 'traced' });
    if (rsrp > best) best = rsrp;
  }
  return { x, z, list: out, best, cell: [ci, cj] };
}

// another operator's best signal at a spot on the run's band (its antennas within 3 km, traced on the CPU), for
// comparing operators at one place without putting two networks on the map. null: not licensed for the band
export function bestOfOperator(cov, op, key, x, z) {
  if (!OP_BANDS[key]?.[cov.params.band]) return null;
  let secs;
  try { secs = cov.sectors(op, cov.params.band, { only5g: cov.params.only5g }); } catch { return null; }
  let best = null;
  for (const s of secs) {
    if (Math.hypot(s.x - x, s.z - z) > Math.min(3000, s.radius)) continue;
    const r = tracePath(cov, s, x, z, { op }).rsrp;
    if (!best || r > best.rsrp) best = { rsrp: r, sec: s };
  }
  return best ?? { rsrp: -200, sec: null };
}
