// One radio path traced on the CPU, step for step as the GPU shader does it (engine.js FRAG), with every
// intermediate value kept: the profile under the ray, the Bullington points, each loss term and the link
// budget. Used for the path profile and link budget readout and checked against the GPU map
// (scripts/rf-check.mjs: the two agree to a few hundredths of a dB).

import * as P from './physics.js';
import { BANDS, MODEL, CALIBRATION, OP_BANDS } from './engine.js';

const QB = 0.6, QV = 0.1, FINE = 5, NS = 512;

// the sample spacing of the profile (shader: stepAt). Positions are computed in single precision like the
// shader's, so that a sample near a 5 m cell edge falls on the same side on the CPU as on the GPU
const f32 = Math.fround;
const stepAt = (s, D, i) => f32(Math.max(Math.min(Math.max(f32(s * 0.07), FINE), 20), f32(f32(D - s) / (NS - i))));

// cov: a Coverage with a finished run; sec: one of cov.secs; (x, z): a point (snapped to its 10 m cell's centre
// unless exact is set, as the map shows cells)
export function tracePath(cov, sec, x, z, { exact = false, op = null } = {}) {
  const S = cov.surface, band = BANDS[cov.params.band], p = cov.params, M = MODEL;
  const GRID = 10;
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

  // ---- the profile, receiver (s = 0) to antenna (s = D)
  const dir = [f32(-dvx / D), f32(-dvz / D)];
  const samples = [];
  let s = 0, dIn = 0, dveg = 0, inside = indoor;
  for (let i = 0; i < NS; i++) {
    const stp = stepAt(s, D, i);
    s = f32(s + stp);
    if (s >= D - 2) break;
    const qx = f32(x + f32(dir[0] * s)), qz = f32(z + f32(dir[1] * s));
    const g = cov.demAt(qx, qz);
    const [b0, canopy] = stp > 7.5 ? coarse(qx, qz) : fine(qx, qz);
    let bld = b0 * (M.buildings ? 1 : 0);
    let own = false;
    if (inside) { if (bld > 2 && s < 25) { dIn = s; bld = 0; own = true; } else inside = false; }
    const ray = h1 + (dh * s) / D;
    const top = g + bld;
    // crowns from 30% of the tree's height to its top, 1 m soft edges (as the shader)
    const crown = canopy > 0.5 ? Math.min(1, Math.max(0, ray - Math.max(top, g + 0.3 * canopy))) * Math.min(1, Math.max(0, g + canopy - ray)) : 0;
    const inCanopy = crown > 0;
    dveg += stp * crown;
    samples.push({ s, x: qx, z: qz, g, bld, own, canopy, top, ray, inCanopy, step: stp });
  }
  // profiles for P.526: distances in km from the receiver end, heights above sea level; ends under the terminals
  const dk = [0, ...samples.map((q) => q.s / 1000), D / 1000];
  const hT = [g1, ...samples.map((q) => q.g), gs];
  const hA = [g1, ...samples.map((q) => q.top), gs];
  const terrain = P.generalPath(dk, hT, h1, h0, f);
  const dsm = P.bullington(dk, hA, h1, h0, lam);
  const Eb = M.buildings ? Math.max(dsm.Lb - terrain.Lba, 0) : 0;
  // urban scattering floor: 3GPP TR 38.901 UMa NLoS above free space, + the calibrated offset
  const hBS = Math.min(150, Math.max(10, h0 - gs));
  const plN = P.umaNlos(d3, fGHz, hBS, rxH);
  const Es = Math.max(plN - fspl + M.scatter, 0);
  const Eu = -10 * Math.log10(10 ** (-Eb / 10) + 10 ** (-Es / 10));
  const Lveg = P.foliage(dveg, fGHz);
  const bel = indoor ? cov.bel : 0, Lin = indoor ? P.INDOOR_DB_PER_M * Math.min(dIn, 25) : 0;
  const pl = fspl + terrain.L + Eu + Lveg + bel + Lin;
  const cal = CALIBRATION.get(`${op ?? p.op}:${p.band}`) || { a: 0, b: 0 };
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
    D, d3, f, lam, band, samples, dIn,
    antenna: { phi, elev, theta, aH, aV, a: ant, gain: sec.gain, pRE: sec.pRE, eirp, tilt: sec.tilt, bwH: sec.bwH, bwV: sec.bwV, omni: sec.omni },
    fspl, terrain, dsm, Eb, Es, plNlos: plN, Eu, foliage: { depth: dveg, L: Lveg }, bel, Lin, pl, cal: calDb, rsrp,
    clearance, // smallest (ray − obstacle) / first Fresnel radius along the path (< 0: the ray is blocked)
  };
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
