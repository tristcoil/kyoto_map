// A synthetic world for the propagation lab, in the same form the Kyoto simulation uses: a terrain raster
// (rounded to half floats, as the GPU sees it), the 5 m surface of building heights and tree canopy (engine.js
// Surface), and the antennas as sector records. The object it returns has the fields src/rf/path.js reads, so
// the CPU path tracer runs on it unchanged, and src/lab/gpu.js feeds the same arrays to the GPU shader.
// Runs in the browser and in Node.

import * as THREE from 'three';
import { Surface, BANDS, MODEL, buildingEntryLoss } from '../rf/engine.js';
import { defaults } from './scenarios.js';

const QB = 0.6, QV = 0.1;

// the lab's model: the Kyoto model's settings with the antenna as specified (no widening for unknown azimuths:
// in a synthetic world the antennas are known), the TR 36.814 front-to-back ratio and side-lobe level
export const LAB_MODEL = { ...MODEL, ftb: 25, slaV: 20, prune: 999 };

// opts: params (the scenario's values), band (key), f (MHz, overrides the band's), model (overrides of
// LAB_MODEL), bel ('low' | 'high'), rxH (m), site (overrides for every antenna: h, tilt, az, pRE, gain, bwH, bwV)
export function buildLab(scn, opts = {}) {
  const params = { ...defaults(scn), ...(opts.params || {}) };
  const geo = scn.make(params);
  const bandKey = opts.band ?? scn.band ?? 'b1';
  const band = { ...BANDS[bandKey], f: opts.f ?? BANDS[bandKey].f };
  const model = { ...LAB_MODEL, ...(params.canopy !== undefined ? { canopy: +params.canopy } : {}), ...(opts.model || {}) };
  const [x0, z0, x1, z1] = scn.extent;
  const grid = scn.grid ?? 10, cell = scn.cell ?? 5, demCell = scn.demCell ?? 5;
  const map = { x0, z0, x1, z1 };

  // ---- terrain: a grid of cells (sampled at their centres), half-float values
  const nx = Math.round((x1 - x0) / demCell), nz = Math.round((z1 - z0) / demCell);
  const half = new Uint16Array(nx * nz), demF = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const h = geo.ground(x0 + (i + 0.5) * demCell, z0 + (j + 0.5) * demCell);
    const k = j * nx + i;
    half[k] = THREE.DataUtils.toHalfFloat(h);
    demF[k] = THREE.DataUtils.fromHalfFloat(half[k]);
  }
  const demGeo = { x0, z0, cell: demCell, nx, nz, off: 0 };
  // bilinear between cell centres, clamped at the edges: the shader's ground() exactly
  const demAt = (x, z) => {
    const fx = (x - x0) / demCell - 0.5, fz = (z - z0) / demCell - 0.5;
    const i0 = Math.floor(fx), j0 = Math.floor(fz), ax = fx - i0, az = fz - j0;
    const cx = (i) => Math.min(nx - 1, Math.max(0, i)), cz = (j) => Math.min(nz - 1, Math.max(0, j));
    const v = (i, j) => demF[cz(j) * nx + cx(i)];
    return (v(i0, j0) * (1 - ax) + v(i0 + 1, j0) * ax) * (1 - az) + (v(i0, j0 + 1) * (1 - ax) + v(i0 + 1, j0 + 1) * ax) * az;
  };

  // ---- surface: buildings (channel 0) and canopy (channel 1)
  const sx = Math.round((x1 - x0) / cell), sz = Math.round((z1 - z0) / cell);
  const rg = new Uint8Array(sx * sz * 2);
  const fill = (b, ch, q, disc = false) => {
    const c = Math.cos(b.a || 0), s = Math.sin(b.a || 0), hw = b.w / 2, hd = b.d / 2;
    const ex = Math.abs(c) * hw + Math.abs(s) * hd, ez = Math.abs(s) * hw + Math.abs(c) * hd;
    const i0 = Math.max(0, Math.floor((b.x - ex - x0) / cell)), i1 = Math.min(sx - 1, Math.floor((b.x + ex - x0) / cell));
    const j0 = Math.max(0, Math.floor((b.z - ez - z0) / cell)), j1 = Math.min(sz - 1, Math.floor((b.z + ez - z0) / cell));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const px = x0 + (i + 0.5) * cell - b.x, pz = z0 + (j + 0.5) * cell - b.z;
      const u = px * c + pz * s, v = -px * s + pz * c;
      const inside = disc ? (u / hw) ** 2 + (v / hd) ** 2 <= 1 : Math.abs(u) <= hw && Math.abs(v) <= hd;
      if (inside) { const k = (j * sx + i) * 2 + ch; if (q > rg[k]) rg[k] = q; }
    }
  };
  for (const b of geo.buildings) fill(b, 0, Math.min(255, Math.round(b.h / QB)));
  for (const t of geo.trees) fill(t, 1, Math.min(255, Math.round(t.h / QV)), t.shape === 'disc');
  const surface = Surface.fromRaster({ x0, z0, nx: sx, nz: sz, cell, rg });

  // ---- antennas: band defaults, the scenario's values, then the overrides
  const so = opts.site || {};
  const secs = geo.sites.map((s0, i) => {
    const s = { ...s0, ...so, az: so.az !== undefined && s0.az !== null ? s0.az + (so.az - (geo.sites[0].az ?? 0)) : s0.az };
    const ground = demAt(s.x, s.z), omni = s.az === null || s.az === undefined;
    return {
      global: i, site: 0, x: s.x, z: s.z, ground, hAbs: ground + s.h, hAg: s.h,
      az: omni ? -10 : (s.az * Math.PI) / 180, azDeg: omni ? null : s.az, azKnown: !omni, omni,
      tilt: s.tilt ?? 0, gain: s.gain ?? band.gain, pRE: s.pRE ?? band.pRE, radius: s.radius ?? 1e6,
      bwH: s.bwH ?? 70, bwV: s.bwV ?? band.bwV, // TR 36.814 Table A.2.1.1-2: φ3dB = 70°; θ3dB: the band's panel
    };
  });

  const belModel = opts.bel ?? params.bel ?? 'low', bel = buildingEntryLoss(band.f / 1000, belModel);
  const lab = {
    scn, params, geo, band, bandKey, model, map, grid, demGeo, demHalf: half, demF, demAt, surface, secs, bel, belModel,
    rxH: opts.rxH ?? 1.5,
    cal: { a: 0, b: 0 },
    W: Math.round((x1 - x0) / grid), H: Math.round((z1 - z0) / grid),
  };
  // what path.js reads from a Coverage
  lab.params = { ...params, band: bandKey, rxH: lab.rxH, op: 'lab', site: null };
  lab.scnParams = params;
  return lab;
}

// heights along a line for the reference solvers: ground, obstacle top (ground + building), canopy layer
// (crowns from 30% of the tree height to its top, as the simulation models them), every `step` metres from
// the line's start
export function profileAlong(lab, from, to, step = 1) {
  const D = Math.hypot(to[0] - from[0], to[1] - from[1]), n = Math.floor(D / step) + 1;
  const ux = (to[0] - from[0]) / D, uz = (to[1] - from[1]) / D;
  const S = lab.surface;
  const ground = new Float64Array(n), top = new Float64Array(n), cBot = new Float64Array(n), cTop = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const x = from[0] + ux * i * step, z = from[1] + uz * i * step;
    const g = lab.demAt(x, z);
    const ci = Math.floor((x - S.x0) / S.cell), cj = Math.floor((z - S.z0) / S.cell);
    const ok = ci >= 0 && cj >= 0 && ci < S.nx && cj < S.nz;
    const b = ok ? S.rg[(cj * S.nx + ci) * 2] * QB : 0, c = ok ? S.rg[(cj * S.nx + ci) * 2 + 1] * QV : 0;
    ground[i] = g; top[i] = g + b;
    cBot[i] = c > 0.5 ? Math.max(g + b, g + 0.3 * c) : 0; cTop[i] = c > 0.5 ? g + c : 0;
  }
  return { D, n, step, ux, uz, ground, top, cBot, cTop };
}
