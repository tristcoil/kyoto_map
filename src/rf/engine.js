// Radio coverage simulation for one operator on one frequency band, computed on the GPU.
//
// Inputs (real metres, not the stylised model): GSI's 5 m laser-survey elevation (DEM5A, 20 m grid as a
// fallback), a 5 m surface model of the city (surveyed PLATEAU building heights where the survey covers the map,
// the model's own blocks elsewhere, tree canopy), and the sectors reconstructed from OpenCelliD
// (scripts/fetch-cells.mjs) with estimated azimuth, height and tilt.
//
// For every 10 m cell of the map and every candidate sector (the 192 nearest within the band's reach):
//   received power (RSRP, dBm per resource element) = P_RE + G_ant(φ, θ) − PL
//   PL = free space (3D distance)                                                          (ITU-R P.525)
//      + terrain: the general-path method over the terrain profile, Bullington with the
//        tapered correction plus the smooth spherical-Earth term, k = 4/3              (ITU-R P.526-16 §4.5)
//      + urban excess: the power sum of (a) what Bullington over terrain + buildings adds and (b) the
//        scattered/reflected energy of an urban NLoS street                       (3GPP TR 38.901 UMa NLoS)
//      + foliage loss for the length of the ray inside tree crowns                       (Weissberger)
//      + building entry loss for receivers indoors, plus 0.5 dB/m inside                 (3GPP TR 38.901 O2I)
//   G_ant: 3GPP TR 36.814 sector pattern (widened for the estimates' uncertainty), band-dependent vertical
//   beam, tilt. The formulas are also in src/rf/physics.js; src/rf/path.js traces single paths with them,
//   and scripts/rf-check.mjs checks that the CPU and this shader agree.
// Outputs per cell: best and second server, total power (load-weighted with the traffic model), and the
// extras (interference at full load, cells within 6 / 3 dB, the best server's terrain, urban and foliage
// losses). SINR, RSRQ, speed, reliability and the rest follow in the display (src/rf/display.js). With the
// traffic model (src/rf/traffic.js) a second pass weights every cell's power by its load at the chosen hour.
// See docs/coverage-simulation.md.

import * as THREE from 'three';
import { SIM } from './display.js';
import { readGreyPng } from './png.js';
import { sectorDemand, loadsAt } from './traffic.js';
import { groundFloor, fspl as fsplDb } from './physics.js';
import { toX, toZ } from '../geo.js';

// ---------------------------------------------------------------- bands (Japan, Kansai), typical macro set-ups
// pRE: reference-signal power per resource element at the antenna port (dBm), e.g. 46 dBm over 1200
// subcarriers of 20 MHz → 15.2 dBm; NR: 200 W over 3,276 subcarriers, SSB beam gain instead of panel gain.
export const BANDS = {
  b28: { label: '700 MHz', f: 773, bw: 10, scs: 15, pRE: 16.5, gain: 15.0, bwV: 15, radius: 9000, nf: 7 },
  b19: { label: '800 MHz', f: 875, bw: 15, scs: 15, pRE: 16.0, gain: 15.5, bwV: 13, radius: 9000, nf: 7 },
  b8: { label: '900 MHz', f: 950, bw: 15, scs: 15, pRE: 16.0, gain: 15.5, bwV: 12, radius: 8500, nf: 7 },
  b11: { label: '1.5 GHz', f: 1490, bw: 15, scs: 15, pRE: 15.5, gain: 16.5, bwV: 9.5, radius: 7000, nf: 7 },
  b3: { label: '1.7 GHz', f: 1850, bw: 20, scs: 15, pRE: 15.2, gain: 17.5, bwV: 8, radius: 6500, nf: 7 },
  b1: { label: '2.1 GHz', f: 2140, bw: 20, scs: 15, pRE: 15.2, gain: 18.0, bwV: 7, radius: 6000, nf: 7 },
  b41: { label: '2.5 GHz', f: 2620, bw: 20, scs: 15, pRE: 15.2, gain: 18.0, bwV: 7, radius: 5500, nf: 7, tdd: true },
  b42: { label: '3.5 GHz', f: 3500, bw: 20, scs: 15, pRE: 15.2, gain: 18.0, bwV: 7, radius: 4500, nf: 7, tdd: true },
  n78: { label: '3.7 GHz 5G', f: 3750, bw: 100, scs: 30, pRE: 17.8, gain: 24.0, bwV: 10, radius: 4500, nf: 9, nr: true, tdd: true },
  n79: { label: '4.5 GHz 5G', f: 4600, bw: 100, scs: 30, pRE: 17.8, gain: 24.0, bwV: 10, radius: 4000, nf: 9, nr: true, tdd: true },
};
// TDD frames (LTE configuration 2, NR DDDSU): share of time for each direction
export const TDD = { dl: 0.74, ul: 0.23 };
// the phone and the base station's receiver, for the uplink
// power class 3 (dBm), base-station noise figure (dB), Shannon factor, ceiling: 64QAM peak (75.4 Mbit/s on 100
// resource blocks) after 10% control channels and 14% reference signals
export const UPLINK = { ue: 23, nf: 5, se: 0.6, max: 4.87 };
// unresolved variability for the reliability map: shadowing and the error of the estimated antennas outdoors
// (dB); indoors combined with the spread of the building entry loss (3GPP TR 38.901 §7.4.3: 4.4 / 6.5 dB)
export const VARIABILITY = { out: 8, bel: { low: 4.4, high: 6.5 }, correlation: 0.5, threshold: -110 };
// what each operator is licensed for (MIC assignments, Kansai)
export const OP_BANDS = {
  docomo: { b28: 'Band 28', b19: 'Band 19', b11: 'Band 21', b3: 'Band 3', b1: 'Band 1', b42: 'Band 42', n78: 'n78', n79: 'n79' },
  au: { b28: 'Band 28', b19: 'Band 18/26', b11: 'Band 11', b3: 'Band 3', b1: 'Band 1', b41: 'Band 41', b42: 'Band 42', n78: 'n77' },
  softbank: { b28: 'Band 28', b8: 'Band 8', b11: 'Band 11', b3: 'Band 3', b1: 'Band 1', b41: 'Band 41', b42: 'Band 42', n78: 'n77' },
  rakuten: { b28: 'Band 28', b3: 'Band 3', n78: 'n77' },
};
// building entry loss: 3GPP TR 38.901 §7.4.3 (low loss: traditional; high loss: IRR glass, concrete)
export function buildingEntryLoss(fGHz, model) {
  const glass = 2 + 0.2 * fGHz, concrete = 5 + 4 * fGHz, irr = 23 + 0.3 * fGHz;
  return model === 'high'
    ? 5 - 10 * Math.log10(0.7 * 10 ** (-irr / 10) + 0.3 * 10 ** (-concrete / 10))
    : 5 - 10 * Math.log10(0.3 * 10 ** (-glass / 10) + 0.7 * 10 ** (-concrete / 10));
}

// ---------------------------------------------------------------- the surface: buildings and canopy, 5 m
const CELL = 5, COARSE = 4; // fine cell (m); the coarse grid takes the maximum of 4 × 4 fine cells (20 m)
export const QB = 0.6, QV = 0.1; // quantisation: building height in 0.6 m (to 153 m), canopy in 0.1 m (to 25.5 m)
export const SURFACE_CELL = CELL;

// The rules that put the model's objects on the surface raster, shared with the Japan mode's areas (src/japan/rf/,
// built in a worker) so that every map is rasterised the same way. G: { x0, z0, nx, nz, rg } on CELL-metre cells,
// two bytes per cell (building height in QB steps, canopy height in QV steps).
// an oriented rectangle (centre, size, angle as the model draws it), height in metres; a cell is covered when its
// centre lies within tol metres of the footprint (0.5 m: the Kyoto model's blocks)
export function rasterRect(G, x, z, w, d, a, h, ch = 0, tol = 0.5) {
  const { nx, nz, rg } = G;
  const c = Math.cos(a), s = Math.sin(a), hw = w / 2, hd = d / 2;
  const ex = Math.abs(c) * hw + Math.abs(s) * hd, ez = Math.abs(s) * hw + Math.abs(c) * hd;
  const i0 = Math.max(0, Math.floor((x - ex - G.x0) / CELL)), i1 = Math.min(nx - 1, Math.floor((x + ex - G.x0) / CELL));
  const j0 = Math.max(0, Math.floor((z - ez - G.z0) / CELL)), j1 = Math.min(nz - 1, Math.floor((z + ez - G.z0) / CELL));
  const q = Math.min(255, Math.round(h / QB));
  let hit = false;
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const px = G.x0 + (i + 0.5) * CELL - x, pz = G.z0 + (j + 0.5) * CELL - z;
      const u = px * c + pz * s, v = -px * s + pz * c;
      if (Math.abs(u) <= hw + tol && Math.abs(v) <= hd + tol) { const k = (j * nx + i) * 2 + ch; if (q > rg[k]) rg[k] = q; hit = true; }
    }
  }
  if (!hit) { // smaller than a cell: mark the cell it stands in
    const i = Math.floor((x - G.x0) / CELL), j = Math.floor((z - G.z0) / CELL);
    if (i >= 0 && j >= 0 && i < nx && j < nz) { const k = (j * nx + i) * 2 + ch; if (q > rg[k]) rg[k] = q; }
  }
}
// a tree crown (radius r) on the canopy channel, about 1.6 r + 4 m tall (h: the height to use instead)
export function rasterCrown(G, x, z, r0, h = null) {
  const { nx, nz, rg } = G;
  const r = Math.max(2, r0), q = Math.min(255, Math.round((h ?? Math.min(24, 1.6 * r + 4)) / QV));
  const ci = Math.floor((x - G.x0) / CELL), cj = Math.floor((z - G.z0) / CELL), rc = Math.ceil(r / CELL);
  for (let j = Math.max(0, cj - rc); j <= Math.min(nz - 1, cj + rc); j++) {
    for (let ii = Math.max(0, ci - rc); ii <= Math.min(nx - 1, ci + rc); ii++) {
      const dx = G.x0 + (ii + 0.5) * CELL - x, dz = G.z0 + (j + 0.5) * CELL - z;
      if (dx * dx + dz * dz <= r * r) { const k = (j * nx + ii) * 2 + 1; if (q > rg[k]) rg[k] = q; }
    }
  }
}

export class Surface {
  // plateau: optional { data: Uint8Array (0.6 m steps, 255 = not covered), w, h } on this same 5 m grid
  constructor(world, plateau = null) {
    const steps = this.build(world, plateau);
    while (!steps.next().done);
  }
  // the same, over several tasks (Coverage.load): resolves to the surface; each task runs steps until slice ms
  static async built(world, plateau = null, slice = SLICE_MS) {
    const s = Object.create(Surface.prototype), steps = s.build(world, plateau);
    for (;;) {
      const until = performance.now() + slice;
      while (performance.now() < until) if (steps.next().done) return s;
      await new Promise(nextTask);
    }
  }
  // the constructor's work, yielding now and then (the work between two yields is a few ms at most)
  *build(world, plateau) {
    const map = world.meta.map;
    this.x0 = map.x0; this.z0 = map.z0;
    this.nx = Math.round((map.x1 - map.x0) / CELL); this.nz = Math.round((map.z1 - map.z0) / CELL);
    this.cell = CELL;
    const { nx, nz } = this;
    const rg = (this.rg = new Uint8Array(nx * nz * 2));
    // an oriented rectangle (centre, size, angle as the model draws it), height in metres
    const rect = (x, z, w, d, a, h, ch = 0) => rasterRect(this, x, z, w, d, a, h, ch);
    let n = 0;
    for (const b of world.buildings) { rect(b.x, b.z, b.w, b.d, b.a, b.h); if (++n % 1024 === 0) yield; }
    // temples and shrines: walls plus half the roof (record: cx, cz, w, d, a, wall, roofH, …, kind)
    for (const r of world.heritage) { if (r[9] !== 4) rect(r[0], r[1], r[2], r[3], r[4], r[5] + r[6] * 0.5); if (++n % 1024 === 0) yield; }
    // hand-made landmarks that replace footprints
    const P = (lat, lon) => [toX(lon), toZ(lat)];
    { const [x, z] = P(34.98756, 135.75933); rect(x, z, 62, 40, 0, 31); rect(x, z, 16, 16, 0, 131); } // Kyoto Tower
    { const [x, z] = P(34.98535, 135.75859); rect(x + 132, z, 196, 58, 0, 58); rect(x - 130, z, 210, 58, 0, 45); rect(x - 4, z, 64, 58, 0, 46); } // Kyoto Station
    // surveyed buildings (PLATEAU) replace the model's blocks wherever the survey covers the map
    this.plateau = 0;
    if (plateau && plateau.w === nx && plateau.h === nz) {
      const P = plateau.data;
      for (let k = 0; k < nx * nz; k++) { if (P[k] !== 255) { rg[k * 2] = P[k]; this.plateau++; } if ((k & 262143) === 262143) yield; }
      this.plateau /= nx * nz;
    }
    yield;
    // tree canopy: crowns of the model's trees (radius r), about 1.6 r + 4 m tall
    const T = world.treeData;
    for (let i = 0; i < T.n; i++) { rasterCrown(this, T.x[i], T.z[i], T.r[i]); if ((i & 2047) === 2047) yield; }
    yield;
    const cg = yield* Surface.coarseRows(rg, nx, nz);
    yield;
    this.finish(cg);
  }
  // a surface from a ready raster (the propagation lab's synthetic worlds, the Japan mode's areas): rg holds two
  // bytes per cell, building height in 0.6 m steps and canopy height in 0.1 m steps, on a grid of `cell` metres
  // (≤ 20); cg: its coarse grid when already made (Surface.coarse, in a worker)
  static fromRaster({ x0, z0, nx, nz, cell = CELL, rg, cg = null }) {
    const s = Object.create(Surface.prototype);
    Object.assign(s, { x0, z0, nx, nz, cell, rg, plateau: 0 });
    s.finish(cg);
    return s;
  }
  // the coarse grid: the maximum of 4 × 4 cells
  static coarse(rg, nx, nz) {
    const steps = Surface.coarseRows(rg, nx, nz);
    for (;;) { const r = steps.next(); if (r.done) return r.value; }
  }
  // the same, yielding every 64 rows; returns the grid
  static *coarseRows(rg, nx, nz) {
    const cnx = Math.ceil(nx / COARSE), cnz = Math.ceil(nz / COARSE);
    const cg = new Uint8Array(cnx * cnz * 2);
    for (let j = 0; j < nz; j++) {
      const cj = (j / COARSE) | 0;
      for (let i = 0; i < nx; i++) {
        const k = (j * nx + i) * 2, ck = (cj * cnx + ((i / COARSE) | 0)) * 2;
        if (rg[k] > cg[ck]) cg[ck] = rg[k];
        if (rg[k + 1] > cg[ck + 1]) cg[ck + 1] = rg[k + 1];
      }
      if ((j & 63) === 63) yield;
    }
    return cg;
  }
  // the coarse grid and both textures
  finish(cg = null) {
    const { nx, nz, rg } = this;
    this.cnx = Math.ceil(nx / COARSE); this.cnz = Math.ceil(nz / COARSE);
    this.cg = cg ?? Surface.coarse(rg, nx, nz);
    this.fineTex = this.tex(rg, nx, nz);
    this.coarseTex = this.tex(this.cg, this.cnx, this.cnz);
  }
  tex(data, w, h) {
    const t = new THREE.DataTexture(data, w, h, THREE.RGFormat, THREE.UnsignedByteType);
    t.minFilter = t.magFilter = THREE.NearestFilter;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    return t;
  }
  building(x, z) {
    const i = Math.floor((x - this.x0) / this.cell), j = Math.floor((z - this.z0) / this.cell);
    if (i < 0 || j < 0 || i >= this.nx || j >= this.nz) return 0;
    return this.rg[(j * this.nx + i) * 2] * QB;
  }
  // the tallest roof within r metres (where an operator would put its antennas)
  roofAround(x, z, r) {
    let m = 0;
    const rc = Math.ceil(r / this.cell);
    const ci = Math.floor((x - this.x0) / this.cell), cj = Math.floor((z - this.z0) / this.cell);
    for (let j = cj - rc; j <= cj + rc; j++) for (let i = ci - rc; i <= ci + rc; i++) {
      if (i < 0 || j < 0 || i >= this.nx || j >= this.nz || (i - ci) ** 2 + (j - cj) ** 2 > rc * rc) continue;
      m = Math.max(m, this.rg[(j * this.nx + i) * 2] * QB);
    }
    return m;
  }
}

// ---------------------------------------------------------------- the GPU pass
export const VERT = /* glsl */ `
in vec3 position;
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`;

export const FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
#define NS 512
uniform sampler2D tDem, tClut, tClutC, tSec, tIdx, tList, tLoad;
uniform float uLoadOn;  // 1: every cell's power is weighted by its load (tLoad, 1024 sectors per row)
uniform vec4 uDem;      // x0, z0, cell, sample offset (0.5 for a grid of nodes, 0 for a grid of cells)
uniform vec2 uDemN;     // nodes (nx, nz)
uniform vec4 uClut;     // x0, z0, fine cell, coarse cell
uniform ivec2 uClutN, uClutCN;
uniform vec4 uIdx;      // x0, z0, cell, -
uniform ivec2 uIdxN;
uniform vec4 uGrid;     // x0, z0, cell, -
uniform float uFreqMHz, uLambda, uRxH, uBel, uBody, uScatter, uPrune, uBld, uFtb, uSlaV, uCalA, uCalB, uGfloor;
uniform float uTer, uVeg; // 1: the terrain loss / the foliage loss count (0: switched off, propagation lab)
uniform float uCanopy;    // 1: foliage also has a path over the canopy (ITU-R P.833 saturation)
uniform float uLosBp;     // 1: street-level line of sight has the 3GPP UMa LoS breakpoint (effective ground 1 m)
uniform float uLocal;     // 1: the urban scattering level uses the local street width W and building height h (ITU-R M.2135-1 UMa NLoS)
uniform float uSide;      // 1: the obstructing building also diffracts around its sides (ITU-R P.526-16 §5.1)
uniform float uRelief;    // 1: terrain in the city (findings F13): the terrain loss split at the local roof height, and the
                          // receiver's horizon as a second edge behind large-scale terrain (P.526-16 §4.3)
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

const float AE = 8494666.667;      // effective Earth radius, k = 4/3 (m)
float lg(float x) { return log(x) * 0.4342944819; }
float ground(vec2 p) { return texture(tDem, ((p - uDem.xy) / uDem.z + uDem.w) / uDemN).r; }
vec2 clutFine(vec2 p) {
  ivec2 c = clamp(ivec2(floor((p - uClut.xy) / uClut.z)), ivec2(0), uClutN - 1);
  vec2 v = texelFetch(tClut, c, 0).rg * 255.0;
  return vec2(v.x * 0.6, v.y * 0.1);
}
vec2 clutCoarse(vec2 p) {
  ivec2 c = clamp(ivec2(floor((p - uClut.xy) / uClut.w)), ivec2(0), uClutCN - 1);
  vec2 v = texelFetch(tClutC, c, 0).rg * 255.0;
  return vec2(v.x * 0.6, v.y * 0.1);
}
// the profile's sample spacing: 5 m near the receiver (streets, facades), growing 7% per step to 20 m, and
// never so long that the samples run out before the antenna
float stepAt(float s, float D, int i) { return max(clamp(s * 0.07, uClut.z, 20.0), (D - s) / float(NS - i)); }

// ITU-R P.526-16 eq. 31: knife-edge diffraction loss
float J(float v) { return v > -0.78 ? 6.9 + 20.0 * lg(sqrt((v - 0.1) * (v - 0.1) + 1.0) + v - 0.1) : 0.0; }
// eq. 49-57: Bullington, from the running maxima over the intermediate profile points (slopes in m/m from
// terminal t at the receiver end and r at the antenna end, ν of each point for a line-of-sight path)
float bullington(float Stim, float Srim, float vmax, float hts, float hrs, float D) {
  float Luc;
  if (Stim < (hrs - hts) / D) Luc = J(vmax);                     // line of sight (eq. 50-52)
  else {                                                          // trans-horizon (eq. 53-56)
    float db = clamp((hrs - hts + Srim * D) / max(Stim + Srim, 1e-9), 0.5, D - 0.5);
    float vb = (hts + Stim * db - (hts * (D - db) + hrs * db) / D) * sqrt(2.0 * D / (uLambda * db * (D - db)));
    Luc = J(vb);
  }
  return Luc + (1.0 - exp(-Luc / 6.0)) * (10.0 + 0.00002 * D);   // tapered correction (eq. 57, d in km)
}
// one point of the profile at distance s from the receiver, standing for a stretch of len metres: the running
// maxima of the three Bullington constructions, the crown depth, and the receiver's own building (its cells are
// interior: no diffraction over its own roof, at any depth)
struct Prof { float StT; float SrT; float vT; float StA; float SrA; float vA; float StV; float SrV; float vV; float dveg; float dIn; bool inside; float vB; float sB; float StL; float vL; float sH; float gH; bool bH; };
void profPoint(inout Prof P, vec2 p1, vec2 dir, float s, float len, bool fine, float D, float hts, float hrs, float dh, float htsL) {
  vec2 q = p1 + dir * s;
  float st = D - s;
  float g = ground(q);
  vec2 c = fine ? clutFine(q) : clutCoarse(q);
  float bld = c.x * uBld;
  // on the raw height; the wall lies between the last sample inside and the first outside: the midpoint, unbiased
  if (P.inside) { if (c.x > 2.0) { P.dIn = s; bld = 0.0; } else { P.inside = false; P.dIn = 0.5 * (P.dIn + s); } }
  float L = hts + dh * s / D;                       // height of the direct ray here
  float bul = s * st / (2.0 * AE);                  // Earth bulge (500 Ce di (d - di), in m)
  float top = g + bld;
  // through tree crowns (from 30% of the tree's height to its top, above any roof), with 1 m soft edges so
  // that a ray grazing a crown changes the loss smoothly
  if (c.y > 0.5) P.dveg += len * clamp(L - max(top, g + 0.3 * c.y), 0.0, 1.0) * clamp(g + c.y - L, 0.0, 1.0);
  float f = sqrt(2.0 * D / (uLambda * s * st));
  float line = (hts * st + hrs * s) / D;
  float gT = g + bul, gA = top + bul, gV = max(top, g + (c.y > 0.5 ? c.y : 0.0)) + bul;
  P.StT = max(P.StT, (gT - hts) / s); P.SrT = max(P.SrT, (gT - hrs) / st); P.vT = max(P.vT, (gT - line) * f);
  // the terrain seen from the receiver raised to the local roof height (the street's scatterers): its own slope and ν
  P.StL = max(P.StL, (gT - htsL) / s); P.vL = max(P.vL, (gT - (htsL * st + hrs * s) / D) * f);
  // the receiver's horizon over terrain + buildings (the steepest point seen from it): where and how high
  if ((gA - hts) / s > P.StA) { P.sH = s; P.gH = gA; P.bH = bld > 0.5; }
  P.StA = max(P.StA, (gA - hts) / s); P.SrA = max(P.SrA, (gA - hrs) / st); P.vA = max(P.vA, (gA - line) * f);
  P.StV = max(P.StV, (gV - hts) / s); P.SrV = max(P.SrV, (gV - hrs) / st); P.vV = max(P.vV, (gV - line) * f);
  // the building that obstructs most: the largest ν among samples where a building stands (Deygout's main edge)
  if (bld > 0.5 && (gA - line) * f > P.vB) { P.vB = (gA - line) * f; P.sB = s; }
}
// ---- around the sides of the building that obstructs a path most (ITU-R P.526-16 §5.1: the top and the two sides
// of a finite-width obstacle, added as powers; §4.3: a flat-roofed building is a double edge, so each side is the
// pair of corners at its back and front faces). sB: that building's sample with the largest ν (Deygout's main edge).
// does a building at q (distance s from the receiver) reach above the direct ray?
bool obstructs(vec2 q, float s, float D, float hts, float hrs) {
  float st = D - s, b = clutFine(q).x * uBld;
  return b > 0.5 && ground(q) + b + s * st / (2.0 * AE) >= (hts * st + hrs * s) / D;
}
// the building's obstructing extent along the path from sB, every 2.5 m up to 200 m (step −2.5: towards the
// receiver, the back face; +2.5: towards the antenna, the front face): the last sample that still obstructs. One
// clear sample is stepped over: a ray grazing a corner cell of the 5 m raster's staircase can leave one inside a body
float buildingEnd(vec2 p1, vec2 dir, float sB, float step, float D, float hts, float hrs) {
  float sK = sB;
  int miss = 0;
  for (int k = 1; k <= 80; k++) {
    float s2 = sB + step * float(k);
    if (s2 <= 2.5 || s2 >= D - 2.5) break;
    if (obstructs(p1 + dir * s2, s2, D, hts, hrs)) { sK = s2; miss = 0; }
    else if (++miss >= 2) break;
  }
  return sK;
}
// its silhouette on one side (side = ±1), as a profile in the horizontal plane: at up to SIL_N cross-sections
// between sBack and sFront (2.5 m apart or closer), the reach across the path: where that cross-section stops
// obstructing the ray (the first clear offset in 5 m steps up to 150 m, then bisected to 0.005 m: a straight face
// gives points on a straight line). The cross-sections stand at distances sd (a..e, the faces) from the receiver, reaching
// so across. Returns the tangent slopes from the receiver (x) and from the antenna (y), for the way round, and the
// largest reach (z); z = −1: none within 150 m
const int SIL_N = 17;
vec3 silhouette(vec2 p1, vec2 dir, float sBack, float sFront, float a, float e, float side, float D, float hts, float hrs,
                out float sd[SIL_N], out float so[SIL_N], out int M) {
  vec2 perp = vec2(-dir.y, dir.x) * side;
  M = int(clamp(ceil((sFront - sBack) / 2.5) + 1.0, 2.0, float(SIL_N)));
  vec3 r = vec3(0.0);
  for (int m = 0; m < SIL_N; m++) {
    sd[m] = 1.0; so[m] = 0.0;
    if (m >= M) continue;
    float s = sBack + (sFront - sBack) * float(m) / float(M - 1), d = a + (e - a) * float(m) / float(M - 1), o = -1.0;
    for (int k = 1; k <= 30; k++) {
      if (!obstructs(p1 + dir * s + perp * (5.0 * float(k)), s, D, hts, hrs)) { o = 5.0 * float(k); break; }
    }
    if (o < 0.0) return vec3(0.0, 0.0, -1.0);
    float lo = o - 5.0;
    for (int j = 0; j < 10; j++) {
      float mid = 0.5 * (lo + o);
      if (obstructs(p1 + dir * s + perp * mid, s, D, hts, hrs)) lo = mid; else o = mid;
    }
    o = 0.5 * (lo + o);
    sd[m] = d; so[m] = o;
    r = max(r, vec3(o / d, o / (D - d), o));
  }
  return r;
}
// the loss of going round one side, in the horizontal plane with the path itself as the line of sight. The corners
// are the vertices of the string stretched over the silhouette from the receiver (0, 0) to the antenna (D, 0), its
// upper convex hull, less the vertices within 0.02 m of the line between their two neighbouring silhouette vertices
// (points on a straight face; the vertices next to the two ends are always corners). Deygout's method
// over them (Deygout 1966): the corner with the largest ν, then the largest secondary corner on each side of it
// against the line from it to that end, J(ν) of P.526-16 eq. 31 for each. A secondary corner less than one cell
// (5 m) from the main one cannot be resolved by the 5 m raster and adds nothing; from 15 m it adds its full J(ν),
// in proportion between
float lateralLoss(float sd[SIL_N], float so[SIL_N], int M, float D) {
  float hx[SIL_N + 2], hy[SIL_N + 2];
  hx[0] = 0.0; hy[0] = 0.0;
  int h = 1;
  for (int m = 0; m <= SIL_N; m++) {
    if (m > M) break;
    float px = m < M ? sd[m] : D, py = m < M ? so[m] : 0.0;
    for (int q = 0; q < SIL_N; q++) {
      if (h < 2) break;
      float x0 = hx[h - 2], y0 = hy[h - 2], x1 = hx[h - 1], y1 = hy[h - 1];
      if (y1 - (y0 + (py - y0) * (x1 - x0) / (px - x0)) > 0.0) break;
      h--;
    }
    hx[h] = px; hy[h] = py; h++;
  }
  int n = 1;
  for (int i = 1; i <= SIL_N; i++) {
    if (i >= h - 1) break;
    if (n >= 2 && i + 1 < h - 1) {
      float x0 = hx[n - 1], y0 = hy[n - 1], x2 = hx[i + 1], y2 = hy[i + 1];
      if (abs(hy[i] - (y0 + (y2 - y0) * (hx[i] - x0) / (x2 - x0))) < 0.02) continue;
    }
    hx[n] = hx[i]; hy[n] = hy[i]; n++;
  }
  hx[n] = hx[h - 1]; hy[n] = hy[h - 1];
  h = n + 1;
  int im = 0;
  float vm = -1e9;
  for (int i = 1; i <= SIL_N; i++) {
    if (i >= h - 1) break;
    float v = hy[i] * sqrt(2.0 * D / (uLambda * hx[i] * (D - hx[i])));
    if (v > vm) { vm = v; im = i; }
  }
  if (im == 0) return 0.0;
  float dm = hx[im], om = hy[im], vr = -1e9, vt = -1e9, gr = 0.0, gt = 0.0;
  for (int i = 1; i <= SIL_N; i++) {
    if (i >= h - 1) break;
    float d = hx[i], o = hy[i];
    if (i < im) {
      float v = (o - om * d / dm) * sqrt(2.0 * dm / (uLambda * d * (dm - d)));
      if (v > vr) { vr = v; gr = clamp((dm - d - 5.0) / 10.0, 0.0, 1.0); }
    } else if (i > im) {
      float v = (o - om * (D - d) / (D - dm)) * sqrt(2.0 * (D - dm) / (uLambda * (d - dm) * (D - d)));
      if (v > vt) { vt = v; gt = clamp((d - dm - 5.0) / 10.0, 0.0, 1.0); }
    }
  }
  return J(vm) + gr * J(vr) + gt * J(vt);
}
// the vertical profile under the way round one side (half a cell outside the silhouette: the two tangents from the
// receiver and the antenna, no further out than the largest reach): terrain and other buildings along it, sampled
// like the main path (at most 10 m apart) on the fine grid; its Bullington loss. Indoors, the receiver's own
// building is interior, as on the main path
float sideProfile(vec2 p1, vec2 dir, vec3 sil, float side, float D, float hts, float hrs, bool indoor) {
  vec2 perp = vec2(-dir.y, dir.x) * side;
  float St = -1e9, Sr = -1e9, vm = -1e9, s = 0.0;
  bool own = indoor;
  for (int i = 0; i < NS; i++) {
    s += min(stepAt(s, D, i), 10.0);
    if (s >= D - 2.0) break;
    float lat = min(min(sil.x * s, sil.y * (D - s)), sil.z) + 2.5;
    vec2 q = p1 + dir * s + perp * lat;
    float c = clutFine(q).x;
    if (own) { if (c > 2.0) continue; own = false; }
    float st = D - s, top = ground(q) + c * uBld + s * st / (2.0 * AE), line = (hts * st + hrs * s) / D;
    St = max(St, (top - hts) / s); Sr = max(Sr, (top - hrs) / st); vm = max(vm, (top - line) * sqrt(2.0 * D / (uLambda * s * st)));
  }
  return bullington(St, Sr, vm, hts, hrs, D);
}
// the distance (m) from a receiver to the nearest cell that is (building = true) or is not (false) a building, in
// any of 8 directions, in 10 steps up to far metres (returned when nothing is found). Indoors: to the nearest
// exterior wall (5 m steps to 50 m). Outdoors: to the nearest building (4 m steps to 40 m), for how built-up the
// street is
float nearCell(vec2 p, bool building, float far) {
  float best = far + 0.001;
  for (int k = 0; k < 8; k++) {
    vec2 u = k == 0 ? vec2(1.0, 0.0) : k == 1 ? vec2(-1.0, 0.0) : k == 2 ? vec2(0.0, 1.0) : k == 3 ? vec2(0.0, -1.0)
      : k == 4 ? vec2(0.70710678, 0.70710678) : k == 5 ? vec2(-0.70710678, 0.70710678) : k == 6 ? vec2(0.70710678, -0.70710678) : vec2(-0.70710678, -0.70710678);
    for (int j = 1; j <= 10; j++) {
      float d = float(j) * (far / 10.0);
      if (d >= best) break;
      if ((clutFine(p + u * d).x > 2.0) == building) { best = d; break; }
    }
  }
  return min(best, far);
}
// the receiver's surroundings for the urban term (ITU-R M.2135-1 UMa NLoS): the street width W,
// the narrowest wall-to-wall gap through the receiver along 4 orientations, and the average building height h of
// the buildings sampled on 5 rings out to 100 m; both kept to the formula's range, 5-50 m
float freeRun(vec2 p, vec2 u) {
  for (int j = 1; j <= 10; j++) { float d = float(j) * 5.0; if (clutFine(p + u * d).x > 2.0) return d - 2.5; }
  return 50.0;
}
vec3 surroundings(vec2 p, bool indoor) {
  float W = 20.0;                                   // indoors: the formula's default street
  if (!indoor) {
    float w = 1e9;
    for (int k = 0; k < 4; k++) {
      vec2 u = k == 0 ? vec2(1.0, 0.0) : k == 1 ? vec2(0.0, 1.0) : k == 2 ? vec2(0.70710678, 0.70710678) : vec2(0.70710678, -0.70710678);
      w = min(w, freeRun(p, u) + freeRun(p, -u));
    }
    W = clamp(w, 5.0, 50.0);
  }
  float sum = 0.0, cnt = 0.0;
  for (int r = 1; r <= 5; r++) for (int k = 0; k < 8; k++) {
    vec2 u = k == 0 ? vec2(1.0, 0.0) : k == 1 ? vec2(-1.0, 0.0) : k == 2 ? vec2(0.0, 1.0) : k == 3 ? vec2(0.0, -1.0)
      : k == 4 ? vec2(0.70710678, 0.70710678) : k == 5 ? vec2(-0.70710678, 0.70710678) : k == 6 ? vec2(0.70710678, -0.70710678) : vec2(-0.70710678, -0.70710678);
    float hb = clutFine(p + u * (20.0 * float(r))).x;
    if (hb > 2.0) { sum += hb; cnt += 1.0; }
  }
  return vec3(W, clamp(cnt > 0.0 ? sum / cnt : 5.0, 5.0, 50.0), cnt);
}
// §3.1.1: diffraction field over a spherical Earth relative to free space (dB, negative), β = 1
float Gh(float B) {
  float g = B > 2.0 ? 17.6 * sqrt(B - 1.1) - 5.0 * lg(B - 1.1) - 8.0 : 20.0 * lg(B + 0.1 * B * B * B);
  return max(g, uGfloor);                                         // eq. 18, floor 2 + 20 log K
}
float residue(float dKm, float h1, float h2, float aeKm) {
  float X = 2.188 * pow(uFreqMHz, 1.0 / 3.0) * pow(aeKm, -2.0 / 3.0) * dKm;          // eq. 14a
  float ky = 9.575e-3 * pow(uFreqMHz, 2.0 / 3.0) * pow(aeKm, -1.0 / 3.0);           // eq. 15a
  float F = X >= 1.6 ? 11.0 + 10.0 * lg(X) - 17.6 * X : -20.0 * lg(X) - 5.6488 * pow(X, 1.425); // eq. 17
  return F + Gh(ky * h1) + Gh(ky * h2);
}
// §3.2: spherical-Earth diffraction loss for any distance (d, heights in m)
float sphericalEarth(float d, float h1, float h2) {
  h1 = max(h1, 0.1); h2 = max(h2, 0.1);
  float dlos = sqrt(2.0 * AE) * (sqrt(h1) + sqrt(h2));                               // eq. 21
  if (d >= dlos) return -residue(d * 0.001, h1, h2, AE * 0.001);
  float c = (h1 - h2) / (h1 + h2), m = d * d / (4.0 * AE * (h1 + h2));               // eq. 22d, e
  float b = 2.0 * sqrt((m + 1.0) / (3.0 * m)) * cos(1.0471975512 + acos(clamp(1.5 * c * sqrt(3.0 * m / ((m + 1.0) * (m + 1.0) * (m + 1.0))), -1.0, 1.0)) / 3.0);
  float d1 = 0.5 * d * (1.0 + b), d2 = d - d1;
  float hc = ((h1 - d1 * d1 / (2.0 * AE)) * d2 + (h2 - d2 * d2 / (2.0 * AE)) * d1) / d; // eq. 22
  float hreq = 0.552 * sqrt(d1 * d2 * uLambda / d);                                  // eq. 23
  if (hc > hreq) return 0.0;
  float rs = sqrt(h1) + sqrt(h2), aem = 0.5 * (d / rs) * (d / rs);                   // eq. 24
  float Ah = -residue(d * 0.001, h1, h2, aem * 0.001);
  return Ah < 0.0 ? 0.0 : (1.0 - hc / hreq) * Ah;                                    // eq. 25
}

// P.526-16 §4.5.2, the complete method: the Bullington loss over the profile (Lba, given) plus what the smooth Earth
// adds beyond the smooth surface's own Bullington loss (eq. 58-66), for the receiver at hts and the antenna at hrs;
// v1, v2: the smooth-surface fit sums; hobs, aobt, aobr: the highest obstruction above the straight line (eq. 61)
float completeMethod(float Lba, float hts, float hrs, float hobs, float aobt, float aobr, float v1, float v2, float Dk, float g1, float gs, float D) {
  float hstp = (2.0 * v1 * Dk - v2) / (Dk * Dk), hsrp = (v2 - v1 * Dk) / (Dk * Dk);       // eq. 60
  if (hobs > 0.0) { float gt = aobt / (aobt + aobr); hstp -= hobs * gt; hsrp -= hobs * (1.0 - gt); } // eq. 62
  float htsP = hts - min(hstp, g1), hrsP = hrs - min(hsrp, gs);                              // eq. 63-64
  float Lsph = sphericalEarth(D, htsP, hrsP);
  if (Lsph <= 0.0) return Lba;
  // Bullington over the smooth surface (profile heights zero) with the modified terminal heights
  float Stz = -1e9, Srz = -1e9, vz = -1e9, s2 = 0.0;
  for (int i = 0; i < NS; i++) {
    s2 += stepAt(s2, D, i);
    if (s2 >= D - 2.0) break;
    float st = D - s2, bul = s2 * st / (2.0 * AE);
    Stz = max(Stz, (bul - htsP) / s2); Srz = max(Srz, (bul - hrsP) / st);
    vz = max(vz, (bul - (htsP * st + hrsP * s2) / D) * sqrt(2.0 * D / (uLambda * s2 * st)));
  }
  return Lba + max(Lsph - bullington(Stz, Srz, vz, htsP, hrsP, D), 0.0);                    // eq. 66
}

void main() {
  vec2 p1 = uGrid.xy + gl_FragCoord.xy * uGrid.z;   // this cell's centre
  float g1 = ground(p1);
  bool indoor = clutFine(p1).x > 2.0;                 // a building stands here: the receiver is inside it
  float dWall = indoor ? nearCell(p1, false, 50.0) : 0.0;   // indoors: to the nearest exterior wall
  // how built-up the street is: 1 with a building within 16 m, 0 beyond 36 m, linear between
  float urbanW = indoor ? 1.0 : clamp((36.0 - nearCell(p1, true, 40.0)) / 20.0, 0.0, 1.0);
  // the surroundings (within 100 m): street width, average building height, how many of 40 samples are buildings
  vec3 sur = uLocal > 0.5 || uRelief > 0.5 ? surroundings(p1, indoor) : vec3(20.0, 20.0, 0.0);
  vec2 wh = uLocal > 0.5 ? sur.xy : vec2(20.0, 20.0);
  // the representative clutter height (ITU-R P.2108 §3.1, as P.1812 §4.7): the average roof height around, weighted
  // by how built-up the surroundings are (full from 8 of the 40 samples, a 20% plan-area fraction; open land 0).
  // The large-scale terrain loss is taken to the receiver raised to it: the height of the street's scatterers
  float raise = uRelief > 0.5 ? max(clamp(sur.z / 8.0, 0.0, 1.0) * sur.y - uRxH, 0.0) : 0.0;
  float h1 = g1 + uRxH;
  ivec2 ic = clamp(ivec2(floor((p1 - uIdx.xy) / uIdx.z)), ivec2(0), uIdxN - 1);
  vec2 io = texelFetch(tIdx, ic, 0).rg;
  int off = int(io.x), cnt = int(io.y);
  float best = -999.0, second = -999.0, third = -999.0, fourth = -999.0, bestId = -1.0, secondId = -1.0;
  float total = 0.0, totalU = 0.0, ldBest = 1.0, bT = 0.0, bU = 0.0, bV = 0.0;
  for (int n = 0; n < cnt; n++) {
    int li = off + n;
    int sid = int(texelFetch(tList, ivec2(li % 1024, li / 1024), 0).r);
    float ld = uLoadOn > 0.5 ? texelFetch(tLoad, ivec2(sid % 1024, sid / 1024), 0).r : 1.0;
    vec4 A = texelFetch(tSec, ivec2(0, sid), 0);   // x, z, antenna height (m above sea), azimuth (rad, < -5: omni)
    vec4 B = texelFetch(tSec, ivec2(1, sid), 0);   // tilt (rad), gain (dBi), P_RE (dBm), reach (m)
    vec4 C = texelFetch(tSec, ivec2(2, sid), 0);   // horizontal and vertical beamwidth (deg), site, ground at the site (m)
    vec2 dv = p1 - A.xy;
    float D = length(dv);
    if (D > B.w) continue;
    D = max(D, 1.0);
    float h0 = A.z, dh = h0 - h1;
    float d3 = sqrt(D * D + dh * dh);
    // antenna gain towards the receiver (3GPP TR 36.814: A = -min(-(AH + AV), Am))
    float aH = 0.0;
    if (A.w > -5.0) {
      float brg = atan(dv.x, -dv.y);
      float phi = degrees(abs(mod(brg - A.w + 9.42477796, 6.28318531) - 3.14159265));
      aH = -min(12.0 * (phi / C.x) * (phi / C.x), uFtb);
    }
    float th = degrees(atan(dh, D) - B.x);
    float aV = -min(12.0 * (th / C.y) * (th / C.y), uSlaV);
    float ant = -min(-(aH + aV), uFtb);
    float fspl = 20.0 * lg(d3) + 20.0 * lg(uFreqMHz) - 27.552;
    float eirp = B.z + B.y + ant - uBody;
    float ub = eirp - fspl - (indoor ? uBel : 0.0);
    // far below the best server so far: it only adds a little interference
    if (ub < best - uPrune) { float u = pow(10.0, 0.1 * (ub - 25.0)); total += ld * u; totalU += u; continue; }

    // ---- the path profile from the receiver (terminal t, s = 0) to the antenna (terminal r, s = D): running
    // maxima for Bullington over the terrain (T), terrain + buildings (A) and with the canopy tops (V), sums for
    // the smooth surface. Steps longer than 7.5 m read the 20 m max-pooled grid as an upper bound, at every
    // position the step would sample; where that bound could matter (a roof or crown within the knife-edge range of
    // the ray, ν > −0.78, or crowns at ray height), where terrain comes near the ray (ν > −2.5: a heuristic, the
    // terrain has no bound), and inside the receiver's own building, the step is re-sampled on the fine grid. So
    // narrow streets stay open, crown depth is measured and crests are not clipped. Below the bound's threshold a
    // point cannot change the Bullington result (ν < −0.78 and below the direct ray): on 24,000 random lab paths
    // the shortcut equals full re-sampling except one terrain crest, 0.35 dB (scripts/refine-check.mjs).
    vec2 dir = -dv / D;
    float hts = h1, hrs = h0, gs = C.w;
    float s = 0.0;
    Prof P = Prof(-1e9, -1e9, -1e9, -1e9, -1e9, -1e9, -1e9, -1e9, -1e9, 0.0, 0.0, indoor, -1e9, -1.0, -1e9, -1e9, -1.0, 0.0, false);
    float hobs = -1e9, aobt = -1e9, aobr = -1e9, nuTprev = -1e9, htsL = hts + raise, hobsL = -1e9, aobtL = -1e9, aobrL = -1e9;
    float v1 = 0.0, v2 = 0.0, pd = 0.0, ph = g1, Dk = D * 0.001; // smooth-surface fit (eq. 58-59), d in km
    for (int i = 0; i < NS; i++) {
      float stp = stepAt(s, D, i);
      float s0 = s;
      s += stp;
      if (s >= D - 2.0) break;
      vec2 q = p1 + dir * s;
      float st = D - s;
      float g = ground(q);
      float f = sqrt(2.0 * D / (uLambda * s * st));
      float line = (hts * st + hrs * s) / D;
      float bul = s * st / (2.0 * AE);
      float nuT = (g + bul - line) * f;
      int nsub = 1;
      if (stp > 7.5 || (P.inside && stp > uClut.z * 1.001)) {
        // the bound is read at every position the step would sample (a step can cross two or three coarse cells):
        // the highest roof or crown of each cell against the ray there, and crowns at ray height
        int m = int(ceil(stp / uClut.z - 0.001));
        bool refine = P.inside || max(nuT, nuTprev) > -2.5;
        for (int k = 1; k <= 8; k++) {
          if (k > m || refine) break;
          float sk = k == m ? s : s0 + float(k) * (stp / float(m)), stk = D - sk;
          vec2 cK = clutCoarse(p1 + dir * sk);
          float fk = sqrt(2.0 * D / (uLambda * sk * stk)), lk = (hts * stk + hrs * sk) / D;
          refine = (g + max(cK.x * uBld, cK.y) + sk * stk / (2.0 * AE) - lk) * fk > -0.78 || (cK.y > 0.5 && lk < g + cK.y + 1.0);
        }
        if (refine && m <= 8) nsub = m;
      }
      if (nsub == 1) profPoint(P, p1, dir, s, stp, stp <= 7.5, D, hts, hrs, dh, htsL);
      else for (int k = 1; k <= 8; k++) {
        if (k > nsub) break;
        float sk = k == nsub ? s : s0 + float(k) * (stp / float(nsub));
        profPoint(P, p1, dir, sk, stp / float(nsub), true, D, hts, hrs, dh, htsL);
      }
      nuTprev = nuT;
      float hob = g - line;                             // flat-Earth obstruction (eq. 61), main points
      hobs = max(hobs, hob); aobt = max(aobt, hob / s); aobr = max(aobr, hob / st);
      float hobL = g - (htsL * st + hrs * s) / D;
      hobsL = max(hobsL, hobL); aobtL = max(aobtL, hobL / s); aobrL = max(aobrL, hobL / st);
      float dk = s * 0.001;
      v1 += (dk - pd) * (g + ph);
      v2 += (dk - pd) * (g * (2.0 * dk + pd) + ph * (dk + 2.0 * pd));
      pd = dk; ph = g;
    }
    float StT = P.StT, SrT = P.SrT, vT = P.vT, StA = P.StA, SrA = P.SrA, vA = P.vA, StV = P.StV, SrV = P.SrV, vV = P.vV;
    float dveg = P.dveg, dIn = P.dIn;
    // the last segment of the fit, to the ground under the antenna
    v1 += (Dk - pd) * (gs + ph);
    v2 += (Dk - pd) * (gs * (2.0 * Dk + pd) + ph * (Dk + 2.0 * pd));
    // ---- terrain: P.526 §4.5.2, the complete method. Split at the local roof height (ITU-R P.2108 §3.1: the path
    // is computed to the representative clutter height): the large-scale part, LtL, to the receiver raised to it,
    // shadows the street's scatterers too and stays outside the urban sum; the rest, relief near the receiver below
    // the roofs (an embankment, a river bank), only blocks the direct path, as a building does
    float Lba = bullington(StT, SrT, vT, hts, hrs, D);
    float Lt = completeMethod(Lba, hts, hrs, hobs, aobt, aobr, v1, v2, Dk, g1, gs, D) * uTer;
    float LbL = raise > 0.0 ? bullington(P.StL, SrT, P.vL, htsL, hrs, D) : Lba;
    float LtL = raise > 0.0 ? min(completeMethod(LbL, htsL, hrs, hobsL, aobtL, aobrL, v1, v2, Dk, g1, gs, D) * uTer, Lt) : Lt;
    // ---- buildings: what Bullington over terrain + buildings adds, against the scattered and reflected
    // energy of an urban street (3GPP TR 38.901 UMa NLoS above free space); the two add as powers
    float LbA = bullington(StA, SrA, vA, hts, hrs, D);
    float Eb = uBld > 0.5 ? max(LbA - Lba, 0.0) : 0.0;
    // around the obstructing building's sides (P.526-16 §5.1): the paths over the top and around each side, each
    // with the terrain's loss, added as powers (eq. 72, the average)
    // only where that building blocks the ray itself (ν > 0), and not where it reaches the antenna (a rooftop site
    // on it); a side is traced only if it could lower the loss by more than ~0.4 dB (its corners alone within 10 dB)
    // the side paths fade in, so that the map has no steps: over the building's shadow boundary (its ν from 0 to
    // 0.78, as J(ν) rises from 6 to 12 dB) and as its front face moves 10 → 20 m away from the antenna
    if (uSide > 0.5 && Eb > 0.5 && P.vB > 0.0) {
      float sBack = buildingEnd(p1, dir, P.sB, -2.5, D, hts, hrs), sFront = buildingEnd(p1, dir, P.sB, 2.5, D, hts, hrs);
      float a = max(sBack - 1.25, 1.0), e = min(sFront + 1.25, D - 1.0);
      float fade = clamp(P.vB / 0.78, 0.0, 1.0) * clamp((D - e - 10.0) / 10.0, 0.0, 1.0);
      if (fade > 0.0) {
        float tot = pow(10.0, -0.1 * LbA);
        for (int k = 0; k < 2; k++) {
          float side = k == 0 ? 1.0 : -1.0;
          float sd[SIL_N], so[SIL_N];
          int M;
          vec3 sil = silhouette(p1, dir, sBack, sFront, a, e, side, D, hts, hrs, sd, so, M);
          if (sil.z <= 0.0) continue;
          float Ll = lateralLoss(sd, so, M, D);
          if (Lba + Ll < LbA + 10.0) tot += fade * pow(10.0, -0.1 * (Ll + sideProfile(p1, dir, sil, side, D, hts, hrs, indoor)));
        }
        Eb = max(-10.0 * lg(tot) - Lba, 0.0);
      }
    }
    float fg = uFreqMHz * 0.001, hBS = clamp(h0 - gs, 10.0, 150.0);
    float d2 = sqrt(max(d3 * d3 - (hBS - uRxH) * (hBS - uRxH), 1.0));
    float dbp = 4.0 * (hBS - 1.0) * (uRxH - 1.0) * fg * 1e9 / 299792458.0;
    float plL = d2 <= dbp ? 28.0 + 22.0 * lg(d3) + 20.0 * lg(fg) : 28.0 + 40.0 * lg(d3) + 20.0 * lg(fg) - 9.0 * lg(dbp * dbp + (hBS - uRxH) * (hBS - uRxH));
    // the NLoS median. TR 38.901's default UMa NLoS is, by its note 3, a simplified format of the UMa NLoS of TR 36.873
    // and ITU-R M.2135-1 Table A1-2 with W = 20 m, h = 20 m and hBS = 25 m built in. With uLocal the full formula
    // takes the receiver's street width, the area's building height and the actual antenna height (TR 38.901's
    // hUT term kept, so that it equals the default at the default values)
    float lhb = lg(hBS), rh = wh.y / hBS;
    float plN = max(plL, uLocal > 0.5
      ? 161.04 - 7.1 * lg(wh.x) + 7.5 * lg(wh.y) - (24.37 - 3.7 * rh * rh) * lhb + (43.42 - 3.1 * lhb) * (lg(d3) - 3.0) + 20.0 * lg(fg) - (3.2 * 1.5528378 - 4.97) - 0.6 * (uRxH - 1.5)
      : 13.54 + 39.08 * lg(d3) + 20.0 * lg(fg) - 0.6 * (uRxH - 1.5));
    float Es = max(plN - fspl + uScatter, 0.0);
    // street-level line of sight in a built-up area: beyond the breakpoint d'BP the ray reflected by the street
    // (effective ground 1 m up: vehicles, people) cancels the direct one, 40 dB per decade (3GPP TR 38.901 UMa
    // LoS, PL2 − PL1 = 18 log d3D − 9 log(d'BP² + (hBS − hUT)²)), weighted by how built-up the street is, and only
    // what the terrain term (P.526 smooth Earth, the true ground) does not already give. On the direct path it
    // competes with the rooftop diffraction: the larger of the two (monotone: more obstruction never less loss)
    float Ebp = 0.0;
    if (uLosBp > 0.5 && urbanW > 0.0) {
      float dbpS = 4.0 * (hBS - 1.0) * max(uRxH - 1.0, 0.5) * fg * 1e9 / 299792458.0;
      if (d2 > dbpS) Ebp = 18.0 * lg(d3) - 9.0 * lg(dbpS * dbpS + (hBS - uRxH) * (hBS - uRxH));
      Ebp = max(Ebp * urbanW - Lt, 0.0);
    }
    // behind large-scale terrain, Bullington's single edge merges a ridge and the roofs near the receiver and loses
    // the second: ITU-R P.526-16 §4.3 over two edges, the large-scale path's equivalent edge E (Bullington over the
    // terrain to the receiver raised to the roofs) and the receiver's horizon S. In the antenna's frame a = to E,
    // b = E to S, c = S to the receiver; p, q their ν against the direct path (eq. 42); the larger is the main edge
    // (L1), the other's L2 is against the sub-path through it; Tc (eq. 41, 0–6 dB) corrects Deygout's overestimate;
    // then the tapered correction (eq. 57) once over the sum. It counts as far as it exceeds the terrain loss to the
    // roofs, once that loss reaches 6 dB (in proportion below), where the horizon is a building (a terrain horizon is
    // the terrain's own edge, already counted), and where it exceeds the vertical-plane result
    float Ebh = 0.0;
    if (uRelief > 0.5 && P.bH && LtL > 0.0 && P.sH > 0.0 && P.StL >= (hrs - htsL) / D) {
      float sE = (hrs - htsL + SrT * D) / (P.StL + SrT), hE = htsL + P.StL * sE;
      if (P.sH < sE - 1.0 && sE < D - 1.0) {
        float a = D - sE, b = sE - P.sH, c = P.sH, n = a + b + c;
        float p = sqrt(2.0 * n / (uLambda * a * (b + c))) * (hE - (hts + (hrs - hts) * sE / D));
        float q = sqrt(2.0 * n / (uLambda * (a + b) * c)) * (P.gH - (hts + (hrs - hts) * P.sH / D));
        float al = atan(sqrt(b * n / (a * c))), L1, L2, ratio, pm;
        if (p >= q) {
          L1 = J(p); pm = p; ratio = q / p;
          L2 = J((P.gH - (hts + (hE - hts) * P.sH / sE)) * sqrt(2.0 * (b + c) / (uLambda * b * c)));
        } else {
          L1 = J(q); pm = q; ratio = p / q;
          L2 = J((hE - (hrs + (P.gH - hrs) * a / (a + b))) * sqrt(2.0 * (a + b) / (uLambda * a * b)));
        }
        float Tc = pm > 0.0 ? (12.0 - 20.0 * lg(2.0 / (1.0 - al / 3.14159265))) * pow(max(ratio, 0.0), 2.0 * pm) : 0.0;
        float L43 = L1 + max(L2 - Tc, 0.0);
        Ebh = max(L43 + (1.0 - exp(-L43 / 6.0)) * (10.0 + 0.00002 * D) + (LtL - LbL) - LtL, 0.0);
      }
    }
    // the direct or diffracted path beyond the large-scale terrain: the local relief, then the buildings (or the
    // street breakpoint), or the two-edge result behind that terrain; against the scattered field Es, as powers
    float Edir = max(Lt - LtL + max(Eb, Ebp), min(1.0, LtL / 6.0) * Ebh);
    float Eu = -10.0 * lg(pow(10.0, -0.1 * Edir) + pow(10.0, -0.1 * Es));
    // foliage (Weissberger) for the length of the ray inside tree crowns
    float dvg = min(dveg, 400.0);
    float Lveg = uVeg * (dvg < 14.0 ? 0.45 * pow(fg, 0.284) * dvg : 1.33 * pow(fg, 0.284) * pow(dvg, 0.588));
    // through the crowns or over them: two alternatives, combined as a union −10 log(a + b − ab), between the smaller
    // loss and the power sum (at most 3 dB below the smaller), and 0 dB where there are no trees
    if (uCanopy > 0.5 && Lveg > 0.0) {
      float Ev = max(bullington(StV, SrV, vV, hts, hrs, D) - LbA, 0.0);
      float a = pow(10.0, -0.1 * Lveg), b = pow(10.0, -0.1 * Ev);
      Lveg = -10.0 * lg(max(a + b - a * b, 1e-30));
    }
    // indoors (3GPP TR 38.901 O2I: entry loss + 0.5 dB per metre inside), two routes added as powers, each outdoor
    // field entering once: the direct or diffracted field, max(Eb, Ebp), through the wall this path crosses (the own
    // cells are interior, at any depth); the scattered street field, the median Es, through the nearest exterior wall
    float Eurb = indoor ? -10.0 * lg(pow(10.0, -0.1 * (Edir + 0.5 * dIn)) + pow(10.0, -0.1 * (Es + 0.5 * min(dWall, dIn)))) + uBel : Eu;
    float pl = fspl + LtL + Eurb + Lveg;
    float rsrp = eirp - pl + uCalA + uCalB * lg(d3);
    float S = pow(10.0, 0.1 * rsrp);
    total += ld * S; totalU += S;
    if (rsrp > best) {
      fourth = third; third = second; second = best; secondId = bestId; best = rsrp; bestId = float(sid); ldBest = ld;
      bT = LtL; bU = Eu; bV = Lveg;
    } else if (rsrp > second) { fourth = third; third = second; second = rsrp; secondId = float(sid); }
    else if (rsrp > third) { fourth = third; third = rsrp; }
    else if (rsrp > fourth) fourth = rsrp;
  }
  if (bestId < 0.0) { outColor = vec4(-200.0, 0.0, -200.0, -200.0); outAux = vec4(-200.0, 0.0, 0.0, 0.0); return; } // no cell reaches here
  float Sb = pow(10.0, 0.1 * best);
  // with loads: the server at full power plus the load-weighted others, so that total − server = interference
  if (uLoadOn > 0.5) total = max(total - ldBest * Sb, 0.0) + Sb;
  outColor = vec4(best, bestId + 4096.0 * (secondId + 1.0), 10.0 * lg(max(total, 1e-30)), second);
  // aux: all other cells at full load (dBm), how many others are within 6 / 3 dB of the best + 16 × the
  // best server's foliage loss (dB), its terrain loss and its urban excess (dB)
  float n6 = float(second > best - 6.0) + float(third > best - 6.0) + float(fourth > best - 6.0);
  float n3 = float(second > best - 3.0) + float(third > best - 3.0) + float(fourth > best - 3.0);
  outAux = vec4(10.0 * lg(max(totalU - Sb, 1e-30)), n6 + 4.0 * n3 + 16.0 * floor(bV + 0.5), bT, clamp(bU, 0.0, 99.0));
}`;

const GRID = 10, IDX = 400, MAXC = 96, NEAREST = 40, TILE = 96;
const EDGES = [-80, -90, -100, -110, -120]; // the signal classes of the statistics (dBm)
// the model's free parameters, calibrated against the measured cell centres (docs/coverage-simulation.md)
export const MODEL = {
  // antenna height above ground (m): rooftop + hRoof, kept between hMin and hMax; no tall roof: a tower
  hMin: 20, hMax: 35, hRoof: 4, hTower: 25, hSingle: 12,
  tiltBeam: 0.5, // × vertical beamwidth added to the geometric tilt
  edge: 0.6, // cell edge as a share of the distance to the next site
  buildings: 1, // 1: diffraction over buildings; 0: terrain only (+ scattering level)
  terrain: 1, foliage: 1, // 1: the terrain loss and the foliage loss count (the lab switches them off to isolate terms)
  losBp: 1, // 1: the 3GPP UMa LoS breakpoint on street-level line of sight in built-up areas (findings F7)
  sides: 1, // 1: the obstructing building also diffracts around its sides (ITU-R P.526-16 §5.1; findings F6)
  localRelief: 1, // 1: terrain in the city (findings F13): the terrain loss split at the local roof height (ITU-R P.2108 §3.1), relief below the
                  // roofs filled by the street's scattering as a building's shadow is; behind large-scale terrain, the receiver's horizon as P.526-16 §4.3's second edge
  localUma: 0, // 1: the urban scattering level with the local street width and building height (ITU-R M.2135-1). Off:
               // its benefit for Kyoto is unproven and a 5 m raster cannot measure 4-6 m streets (findings F2; needs drive tests)
  canopy: 1, // 1: foliage loss through the crowns OR diffraction over them, as a union (between the smaller loss and their power sum; ITU-R P.833's
             // saturation; docs/propagation-findings.md F3: the geometry check holds or improves for all operators)
  scatter: 0, // dB added to the 3GPP UMa NLoS level: the standard's median (the geometry check cannot tell −6 … +3 dB apart)
  prune: 30,
  // the antenna pattern as expected under the uncertainty of the estimates (azimuth ±~25°, tilt ±~3°):
  // wider and softer than a real panel's (calibrated)
  bwH: 90, ftb: 25, bwVScale: 1.6, slaV: 15,
  single: -12, // dB for cells seen alone (direction unknown, modelled as omni at their measured centre; calibrated)
};
// corrections fitted to drive-test measurements per operator and band (src/rf/measure.js): RSRP += a + b·log10(d)
export const CALIBRATION = new Map(); // `${op}:${band}` → { a, b, rmse, n }

// the elevation the GPU profiles read, as a texture (bilinear) and the same values on the CPU: half floats (Kyoto:
// to 0.5 m at 1000 m), or 32-bit floats (data: a Float32Array; needs OES_texture_float_linear) where heights run
// to thousands of metres and half floats would step by 1-2 m
export function heightTexture(data, w, h, demF = null) {
  const float = data instanceof Float32Array;
  const demTex = new THREE.DataTexture(data, w, h, THREE.RedFormat, float ? THREE.FloatType : THREE.HalfFloatType);
  demTex.minFilter = demTex.magFilter = THREE.LinearFilter;
  demTex.generateMipmaps = false;
  demTex.needsUpdate = true;
  // the same values on the CPU (rounded to half floats as the GPU sees them), for single paths
  if (float) demF = data;
  else if (!demF) {
    const H16 = demTex.image.data;
    demF = new Float32Array(H16.length);
    for (let i = 0; i < H16.length; i++) demF[i] = THREE.DataUtils.fromHalfFloat(H16[i]);
  }
  return { demTex, demF };
}

// The candidate index of a run: for every 400 m square of the map, the antennas with the highest best-case signal
// anywhere in it (free space to the square's nearest point, the horizontal pattern towards it relaxed by its angular
// width, the beam's full vertical gain), strongest first; nearest-first lists miss strong antennas farther away. The
// list of a square: the NEAREST nearest (an antenna facing away can still win where the rest is blocked), then the best
// free-space signals up to MAXC (far antennas that may see the spot), then every lone cell within 2.5 km (modelled as
// weak omni antennas, they rank low on paper but win where the strong directional ones are blocked); ordered by that
// signal, ties in list order. Equal distances and equal signals go to the lower antenna index, as a stable sort of the
// antennas in index order would.
//   The antennas are visited nearest first (in rings of 400 m buckets) and only those that can still enter a list are
// computed: a bound on the signal (no pattern loss, or the pattern loss at the least angle the bearing can have, and the
// free space from a shorter distance, less a 0.001 dB margin) is compared with the weakest of the best MAXC so far, the
// distance with the farthest of the NEAREST, and the visit stops once the next ring cannot hold any. What is computed
// is computed exactly as one formula for all, so the lists are identical to sorting every antenna in range.
// Returns { run(until): computes squares until performance.now() passes until, true once all are done, idx, list, nxI, nzI }
export function candidateIndex(secs, map, f, ftb) {
  const nxI = Math.ceil((map.x1 - map.x0) / IDX), nzI = Math.ceil((map.z1 - map.z0) / IDX);
  const idx = new Float32Array(nxI * nzI * 2), list = [], half = IDX * 0.7072, omR = 2500 + half;
  const N = secs.length;
  const X = new Float64Array(N), Z = new Float64Array(N), R = new Float64Array(N), AZ = new Float64Array(N), BW = new Float64Array(N);
  const PG = new Float64Array(N), SA = new Float64Array(N), CA = new Float64Array(N), OM = new Uint8Array(N);
  let maxR = 0, pgMax = -Infinity, anyOmni = false, x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let k = 0; k < N; k++) {
    const s = secs[k];
    X[k] = s.x; Z[k] = s.z; R[k] = s.radius + half; AZ[k] = s.az; BW[k] = s.bwH; PG[k] = s.pRE + s.gain; OM[k] = s.omni ? 1 : 0;
    SA[k] = Math.sin(s.az); CA[k] = Math.cos(s.az);
    maxR = Math.max(maxR, R[k]); pgMax = Math.max(pgMax, PG[k]); if (s.omni) anyOmni = true;
    x0 = Math.min(x0, s.x); x1 = Math.max(x1, s.x); z0 = Math.min(z0, s.z); z1 = Math.max(z1, s.z);
  }
  // buckets aligned with the squares (a square's centre is its bucket's centre), antennas in index order
  const gx0 = map.x0 + Math.floor((x0 - map.x0) / IDX) * IDX, gz0 = map.z0 + Math.floor((z0 - map.z0) / IDX) * IDX;
  const gnx = N ? Math.floor((x1 - gx0) / IDX) + 1 : 1, gnz = N ? Math.floor((z1 - gz0) / IDX) + 1 : 1;
  const bOff = new Int32Array(gnx * gnz + 1), bOf = new Int32Array(N), bList = new Int32Array(N);
  for (let k = 0; k < N; k++) {
    const b = Math.max(0, Math.min(gnz - 1, Math.floor((Z[k] - gz0) / IDX))) * gnx + Math.max(0, Math.min(gnx - 1, Math.floor((X[k] - gx0) / IDX)));
    bOf[k] = b; bOff[b + 1]++;
  }
  for (let b = 0; b < gnx * gnz; b++) bOff[b + 1] += bOff[b];
  { const fill = bOff.slice(0, gnx * gnz); for (let k = 0; k < N; k++) bList[fill[bOf[k]]++] = k; }
  // the least angle (degrees) whose cosine is at most c: ACOS[ceil((c + 1) × 128)], a little under acos(c)
  const ACOS = new Float64Array(257);
  for (let m = 0; m <= 256; m++) ACOS[m] = Math.max(0, (Math.acos(Math.min(1, -1 + m / 128)) * 180) / Math.PI - 1e-6);
  const F = 20 * Math.log10(f), M = 1e-3;
  const best = new Float64Array(N), dist = new Float64Array(N), seen = new Int32Array(N).fill(-1);
  const hb = new Int32Array(MAXC), hn = new Int32Array(NEAREST), om = [];
  let sq = 0;
  const square = (i, j) => {
    const cx = map.x0 + (i + 0.5) * IDX, cz = map.z0 + (j + 0.5) * IDX;
    let nb = 0, nn = 0; om.length = 0;
    // the weakest of the best MAXC once there are as many (beyond Dw metres no antenna reaches it), and the
    // squared distance beyond which an antenna is not among the NEAREST
    let worst = -Infinity, Dw = Infinity, nearLim2 = Infinity;
    const ci = Math.round((cx - gx0) / IDX - 0.5), cj = Math.round((cz - gz0) / IDX - 0.5);
    const rings = Math.max(ci, gnx - 1 - ci, cj, gnz - 1 - cj);
    for (let r = 0; r <= rings; r++) {
      for (let bj = Math.max(0, cj - r); bj <= Math.min(gnz - 1, cj + r); bj++) {
        const step = bj === cj - r || bj === cj + r ? 1 : 2 * r;
        for (let bi = ci - r; bi <= ci + r; bi += step) {
          if (bi < 0 || bi >= gnx) continue;
          const b = bj * gnx + bi;
          for (let p = bOff[b]; p < bOff[b + 1]; p++) {
            const k = bList[p];
            const dx = X[k] - cx, dz = Z[k] - cz, d2 = dx * dx + dz * dz, Rk = R[k] + 1;
            if (d2 > Rk * Rk) continue;
            if (nn >= NEAREST && d2 > nearLim2 && !(OM[k] && d2 < (omR + 1) * (omR + 1)) && nb >= MAXC) {
              const dA = Math.sqrt(d2), d0l = Math.max(10, dA - half - M);
              if (d0l > Dw) continue;
              let aHu = 0;
              if (!OM[k] && dA > half + M) {
                const c = (dz * CA[k] - dx * SA[k]) / dA; // cosine of the bearing (−dx, dz) off the azimuth
                const off = Math.max(0, ACOS[Math.min(256, Math.max(0, Math.ceil((c + 1) * 128)))] - ((half / (dA - M)) * 180) / Math.PI - 1e-6);
                aHu = -Math.min(12 * (off / BW[k]) ** 2, ftb);
              }
              if (PG[k] + aHu - fsplDb(d0l, f) < worst - M) continue;
            }
            // exactly as for every antenna
            const dc = Math.hypot(X[k] - cx, Z[k] - cz);
            if (dc > R[k]) continue;
            let aH = 0;
            if (!OM[k] && dc > half) {
              const brg = Math.atan2(cx - X[k], -(cz - Z[k]));
              const phi = Math.abs(((((brg - AZ[k] + 3 * Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI) * (180 / Math.PI);
              const off = Math.max(0, phi - (Math.atan2(half, dc) * 180) / Math.PI);
              aH = -Math.min(12 * (off / BW[k]) ** 2, ftb);
            }
            const d0 = Math.max(10, dc - half), eirp = PG[k] + aH;
            const bk = (best[k] = eirp - fsplDb(d0, f));
            dist[k] = dc;
            // the best MAXC: a heap with the weakest on top (equal: the higher index)
            if (nb < MAXC || bk > worst || (bk === worst && k < hb[0])) {
              let c = 0;
              if (nb < MAXC) {
                c = nb++; hb[c] = k;
                while (c > 0) { const q = (c - 1) >> 1, a = hb[c], e = hb[q]; if (best[a] < best[e] || (best[a] === best[e] && a > e)) { hb[c] = e; hb[q] = a; c = q; } else break; }
              } else {
                hb[0] = k;
                for (;;) {
                  const l = 2 * c + 1; let m = c;
                  if (l < nb) { const a = hb[l], e = hb[m]; if (best[a] < best[e] || (best[a] === best[e] && a > e)) m = l; }
                  if (l + 1 < nb) { const a = hb[l + 1], e = hb[m]; if (best[a] < best[e] || (best[a] === best[e] && a > e)) m = l + 1; }
                  if (m === c) break;
                  const t = hb[m]; hb[m] = hb[c]; hb[c] = t; c = m;
                }
              }
              if (nb === MAXC) { worst = best[hb[0]]; Dw = 10 ** ((pgMax - worst + M + 27.552 - F) / 20) * (1 + 1e-9); }
            }
            // the NEAREST: a heap with the farthest on top (equal: the higher index)
            if (nn < NEAREST || dc < dist[hn[0]] || (dc === dist[hn[0]] && k < hn[0])) {
              let c = 0;
              if (nn < NEAREST) {
                c = nn++; hn[c] = k;
                while (c > 0) { const q = (c - 1) >> 1, a = hn[c], e = hn[q]; if (dist[a] > dist[e] || (dist[a] === dist[e] && a > e)) { hn[c] = e; hn[q] = a; c = q; } else break; }
              } else {
                hn[0] = k;
                for (;;) {
                  const l = 2 * c + 1; let m = c;
                  if (l < nn) { const a = hn[l], e = hn[m]; if (dist[a] > dist[e] || (dist[a] === dist[e] && a > e)) m = l; }
                  if (l + 1 < nn) { const a = hn[l + 1], e = hn[m]; if (dist[a] > dist[e] || (dist[a] === dist[e] && a > e)) m = l + 1; }
                  if (m === c) break;
                  const t = hn[m]; hn[m] = hn[c]; hn[c] = t; c = m;
                }
              }
              if (nn === NEAREST) { const w = dist[hn[0]] + 1; nearLim2 = w * w; }
            }
            if (OM[k] && dc < omR) om.push(k);
          }
        }
      }
      // the next ring is at least L away: done when nothing there can enter a list
      const L = (r + 0.5) * IDX - 1;
      if (L > maxR) break;
      if (nn === NEAREST && dist[hn[0]] < L && nb === MAXC && Math.max(10, L - half) > Dw && (!anyOmni || L >= omR)) break;
    }
    const keep = [], add = (k) => { if (seen[k] !== sq) { seen[k] = sq; keep.push(k); } };
    for (const k of Array.from(hn.subarray(0, nn)).sort((a, b) => dist[a] - dist[b] || a - b)) add(k);
    for (const k of Array.from(hb.subarray(0, nb)).sort((a, b) => best[b] - best[a] || a - b)) { if (keep.length >= MAXC) break; add(k); }
    for (const k of om.sort((a, b) => a - b)) add(k);
    keep.sort((a, b) => best[b] - best[a]); // traced strongest first (stable: ties in list order)
    idx[(j * nxI + i) * 2] = list.length; idx[(j * nxI + i) * 2 + 1] = keep.length;
    for (const k of keep) list.push(k);
  };
  return {
    idx, list, nxI, nzI,
    run(until = Infinity) {
      while (sq < nxI * nzI) {
        square(sq % nxI, Math.floor(sq / nxI));
        sq++;
        if ((sq & 3) === 0 && performance.now() > until) break;
      }
      return sq >= nxI * nzI;
    },
  };
}
// the main thread's share of a run's start per task (ms): the candidate index continues in later tasks
const SLICE_MS = 8;
// f in a task of its own, soon: a message to ourselves (setTimeout(0) waits at least 4 ms once nested)
// (made on first use; Node: it does not keep the process alive)
let taskCh = null;
const taskQ = [];
function nextTask(f) {
  if (typeof MessageChannel === 'undefined') { setTimeout(f, 0); return; }
  if (!taskCh) { taskCh = new MessageChannel(); taskCh.port1.onmessage = () => taskQ.shift()?.(); taskCh.port1.unref?.(); }
  taskQ.push(f); taskCh.port2.postMessage(0);
}

// A DataTexture to the GPU in bands of rows, one band per frame (as the Japan mode's areas do, src/japan/rf/area.js):
// three.js allocates the storage (nothing is copied while source.dataReady is false), then the rows go up with
// texSubImage2D through three's own state; a band is at most 2 MB and shrinks to keep each copy near budget ms
const GL_FORMAT = { [THREE.RedFormat]: 'RED', [THREE.RGFormat]: 'RG', [THREE.RGBAFormat]: 'RGBA' };
const GL_TYPE = { [THREE.FloatType]: 'FLOAT', [THREE.HalfFloatType]: 'HALF_FLOAT', [THREE.UnsignedByteType]: 'UNSIGNED_BYTE' };
async function uploadInBands(renderer, tex, budget = 4) {
  const gl = renderer.getContext(), st = renderer.state, { width: w, height: h, data } = tex.image;
  const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
  const per = data.length / (w * h); // values per texel
  await frame();
  tex.source.dataReady = false;
  renderer.initTexture(tex); // storage and sampling parameters only
  tex.source.dataReady = true;
  const glTex = renderer.properties.get(tex).__webglTexture, format = gl[GL_FORMAT[tex.format]], type = gl[GL_TYPE[tex.type]];
  const maxRows = Math.max(1, Math.floor((2 << 20) / (w * data.BYTES_PER_ELEMENT * per)));
  let y = 0, rows = Math.max(1, Math.floor(maxRows / 8));
  while (y < h) {
    await frame();
    const n = Math.min(rows, h - y), t0 = performance.now();
    st.bindTexture(gl.TEXTURE_2D, glTex);
    st.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    st.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    st.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, w, n, format, type, data, y * w * per);
    const ms = performance.now() - t0;
    y += n;
    rows = Math.max(1, Math.min(maxRows, rows * 2, Math.floor((n * budget) / Math.max(ms, 0.05))));
  }
}

// f(0) … f(n − 1) in order, a slice per task
async function sliced(n, f) {
  let i = 0;
  while (i < n) {
    const until = performance.now() + SLICE_MS;
    while (i < n && performance.now() < until) for (const e = Math.min(n, i + 16384); i < e; i++) f(i);
    if (i < n) await new Promise(nextTask);
  }
}

// a run's result arrays C = { px, ax, n, m } cleared to "not computed" from C.m on, until performance.now() passes
// until: the first cell written, then copied over the rest in blocks (doubling, at most 4 MB). True once complete
function clearRun(C, until) {
  const { px, ax, n } = C;
  if (C.m === 0) { px.set([-999, 0, -999, -999]); ax.set([-999, 0, 0, 0]); C.m = 4; }
  while (C.m < n) {
    const len = Math.min(C.m, n - C.m, 1 << 20);
    px.copyWithin(C.m, 0, len); ax.copyWithin(C.m, 0, len);
    C.m += len;
    if (performance.now() > until) break;
  }
  return C.m >= n;
}

// the value at n >> 1 of the first n values of a (a Float64Array) in ascending order, as sorting them gives, by
// selection (the order of a changes); with a NaN among them, by the same sort as before
function median(a, n) {
  const k = n >> 1;
  for (let i = 0; i < n; i++) if (Number.isNaN(a[i])) return Array.from(a.subarray(0, n)).sort((p, q) => p - q)[k];
  let lo = 0, hi = n - 1;
  while (hi > lo) {
    const p = a[(lo + hi) >> 1];
    let i = lo, j = hi;
    while (i <= j) {
      while (a[i] < p) i++;
      while (a[j] > p) j--;
      if (i <= j) { const t = a[i]; a[i] = a[j]; a[j] = t; i++; j--; }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else break;
  }
  return a[k];
}

export class Coverage {
  // world: { meta: { map: the result map { x0, z0, x1, z1 } }, terrain } (Kyoto: the model). opts.survey: the inputs
  // ready-made instead of Kyoto's files (load()): { surface, demTex, demF, demGeo, use, sources } (the Japan mode's
  // areas, src/japan/rf/). opts.cacheSize: finished runs kept (each holds two map-sized float arrays)
  constructor(renderer, world, cells, { survey = null, cacheSize = 3 } = {}) {
    this.renderer = renderer; this.world = world; this.cells = cells;
    this.terrain = world.terrain;
    this.surface = null;
    this.state = 'idle';
    const map = world.meta.map;
    this.map = map;
    this.W = Math.round((map.x1 - map.x0) / GRID); this.H = Math.round((map.z1 - map.z0) / GRID);
    this.supported = renderer.capabilities.isWebGL2 && renderer.extensions.has('EXT_color_buffer_float');
    // the fixed tiles of the map (96 × 96 cells), the queue, finished runs by key
    this.grid = [];
    for (let y = 0; y < this.H; y += TILE) for (let x = 0; x < this.W; x += TILE) this.grid.push([x, y, Math.min(TILE, this.W - x), Math.min(TILE, this.H - y)]);
    this.queue = []; this.pending = 0; this.perFrame = 1;
    this.cache = new Map();
    this.cacheSize = cacheSize;
    this.key = null; this.tileState = null; this.params = null;
    if (survey) this.setSurvey(survey);
  }
  // the inputs, ready-made (instead of load())
  setSurvey({ surface, demTex, demF, demGeo, use = null, sources = {} }) {
    Object.assign(this, { surface, demTex, demF, demGeo, use, sources });
  }
  // the result map's area (km²)
  get km2() { return ((this.map.x1 - this.map.x0) * (this.map.z1 - this.map.z0)) / 1e6; }

  // per operator site lists, used for neighbour distances
  sitesOf(op) {
    return this.cells.sites.map((s, i) => ({ i, x: s[0], z: s[1], op: s[2], s0: s[4], ns: s[5] })).filter((s) => s.op === op);
  }

  // the distance from each of an operator's sites (all: sitesOf(op)) to its nearest other site (Infinity: none),
  // kept per operator. The sites in rings of 1 km buckets around each, until the ring cannot hold a nearer one: the
  // least of the same distances as over every site
  nearestOf(op, all) {
    if (this.nn?.cells !== this.cells) this.nn = { cells: this.cells, ops: new Map() };
    const had = this.nn.ops.get(op);
    if (had) return had;
    const B = 1000, n = all.length, v = new Float64Array(n).fill(Infinity);
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const s of all) { x0 = Math.min(x0, s.x); z0 = Math.min(z0, s.z); x1 = Math.max(x1, s.x); z1 = Math.max(z1, s.z); }
    const gx = n ? Math.floor((x1 - x0) / B) + 1 : 1, gz = n ? Math.floor((z1 - z0) / B) + 1 : 1;
    const cell = (s) => [Math.min(gx - 1, Math.floor((s.x - x0) / B)), Math.min(gz - 1, Math.floor((s.z - z0) / B))];
    const grid = new Map();
    all.forEach((s) => { const [i, j] = cell(s), k = j * gx + i; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(s); });
    all.forEach((s, m) => {
      const [ci, cj] = cell(s), rings = Math.max(ci, gx - 1 - ci, cj, gz - 1 - cj);
      let nn = Infinity;
      for (let r = 0; r <= rings; r++) {
        for (let j = Math.max(0, cj - r); j <= Math.min(gz - 1, cj + r); j++) {
          for (let i = ci - r; i <= ci + r; i += j === cj - r || j === cj + r ? 1 : 2 * r) {
            if (i < 0 || i >= gx) continue;
            for (const t of grid.get(j * gx + i) || []) if (t !== s) nn = Math.min(nn, Math.hypot(t.x - s.x, t.z - s.z));
          }
        }
        if (nn < r * B - 1) break; // a site in the next ring is more than r × B away
      }
      v[m] = nn;
    });
    this.nn.ops.set(op, v);
    return v;
  }

  // the antennas of one operator on one band: position, height, direction, tilt, power. site / sites: only these
  // sites (indices); cells: only these sectors (global indices into cells.sectors)
  sectors(op, bandKey, { only5g = true, site = null, sites = null, cells = null } = {}) {
    const band = BANDS[bandKey];
    const all = this.sitesOf(op);
    const keep = sites ? new Set(sites) : site !== null ? new Set([site]) : null, cellSet = cells ? new Set(cells) : null;
    const out = [];
    const pre = this.cells.nn; // neighbour distances computed beforehand over a larger network (the Japan mode: all of Japan)
    let near = null; // or over the operator's sites here (the network's whole extent)
    for (const [n, s] of all.entries()) {
      if (keep && !keep.has(s.i)) continue;
      let nn = Infinity;
      if (typeof pre?.[s.i] === 'number' && pre[s.i] >= 0) nn = pre[s.i];
      else nn = (near ??= this.nearestOf(op, all))[n];
      const secs = this.cells.sectors.slice(s.s0, s.s0 + s.ns);
      if (band.nr && only5g && !secs.some((t) => t[4] > 0)) continue; // 5G only where 5G cells were seen
      const ground = this.demAt(s.x, s.z); // the same elevation the GPU profiles use
      const roof = Math.min(60, this.surface.roofAround(s.x, s.z, 45));
      const single = s.ns === 1;
      // on the tallest roof around (+4 m pole), else a 25 m tower; lone cells: a 12 m pole. Never below the roof of
      // the building the site stands on (+ the pole): the hMax cap would put it inside a tall building
      const M = MODEL, own = this.surface.roofAround(s.x, s.z, 0);
      const hAg = Math.max(own >= 6 ? own + M.hRoof : 0, single ? Math.min(M.hMax, Math.max(M.hSingle, roof + M.hRoof))
        : roof >= 6 ? Math.min(M.hMax, Math.max(M.hMin, roof + M.hRoof)) : Math.max(M.hMin, M.hTower));
      // tilt: aim the beam's upper half at the cell edge (~0.6 × the distance to the next site)
      const rEdge = Math.min(1500, Math.max(150, MODEL.edge * (Number.isFinite(nn) ? nn : 1500)));
      const geomTilt = (Math.atan((hAg - 1.5) / rEdge) * 180) / Math.PI;
      secs.forEach((t, k) => {
        if (cellSet && !cellSet.has(s.s0 + k)) return;
        const omni = single;
        const azKnown = t[1] >= 0;
        const az = omni ? -10 : ((azKnown ? t[1] : (k * 360) / s.ns) * Math.PI) / 180;
        const tilt = Math.min(14, Math.max(0, omni ? geomTilt * 0.5 : geomTilt + band.bwV * MODEL.tiltBeam));
        out.push({
          global: s.s0 + k, site: s.i, x: s.x, z: s.z, ground, hAbs: ground + hAg, hAg, az, azKnown: azKnown && !omni, omni,
          tilt, gain: omni ? band.gain - 6 + MODEL.single : band.gain, pRE: band.pRE - 1, radius: band.radius, bwH: MODEL.bwH, bwV: omni ? 30 : band.bwV * MODEL.bwVScale,
        });
      });
    }
    return out;
  }

  // the survey data, fetched once on the first run: 5 m terrain (GSI DEM5A) and surveyed buildings (PLATEAU);
  // without them the simulation uses the 20 m terrain and the model's own blocks
  // (once: a run asked for while they load waits for the same; a failed load is tried again by the next run). The
  // work on them runs a slice per task (Surface.built, sliced), so the page keeps drawing frames meanwhile
  load() {
    if (!this.loadP) { const p = (this.loadP = this.loadSurvey()); p.catch(() => { if (this.loadP === p) this.loadP = null; }); }
    return this.loadP;
  }
  async loadSurvey() {
    const base = import.meta.env.BASE_URL + 'data/';
    const bin = (f) => fetch(base + f).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null);
    const [dem, dsm, meta, useBuf] = await Promise.all([
      readGreyPng(base + 'dem5.png').catch(() => null),
      readGreyPng(base + 'plateau-dsm.png').catch(() => null),
      fetch(base + 'plateau-meta.json').then((r) => (r.ok ? r.json() : null)).catch(() => null),
      bin('plateau-use.bin'),
    ]);
    // everything is made first and set on the coverage at the end, at once (a surface means the inputs are in)
    const surface = await Surface.built(this.world, dsm);
    // floor area by use (traffic model): four layers on a 50 m grid
    const U = meta?.use;
    let use = null;
    if (U?.layers?.length === 4 && useBuf?.byteLength === U.nx * U.nz * 16) {
      const all = new Float32Array(useBuf), n = U.nx * U.nz;
      use = { nx: U.nx, nz: U.nz, cell: U.cell, layers: [0, 1, 2, 3].map((L) => all.subarray(L * n, (L + 1) * n)) };
    }
    // the heights as half floats, and the same values on the CPU (heightTexture's demF)
    const halves = async (n, h) => {
      const half = new Uint16Array(n), demF = new Float32Array(n);
      await sliced(n, (i) => { half[i] = THREE.DataUtils.toHalfFloat(h(i)); });
      await sliced(n, (i) => { demF[i] = THREE.DataUtils.fromHalfFloat(half[i]); });
      return [half, demF];
    };
    let height, demGeo;
    if (dem) {
      const [half, demF] = await halves(dem.data.length, (i) => dem.data[i] * 0.1);
      height = heightTexture(half, dem.w, dem.h, demF);
      demGeo = { x0: this.map.x0, z0: this.map.z0, cell: (this.map.x1 - this.map.x0) / dem.w, nx: dem.w, nz: dem.h, off: 0 };
    } else {
      const T = this.terrain, [half, demF] = await halves(T.H.length, (i) => T.H[i]);
      height = heightTexture(half, T.nx, T.nz, demF);
      demGeo = { x0: T.x0, z0: T.z0, cell: T.cell, nx: T.nx, nz: T.nz, off: 0.5 };
    }
    // the GPU copies in bands of rows over several frames (else the first tiles' frame carries them: 0.1-0.7 s here)
    for (const t of [height.demTex, surface.coarseTex, surface.fineTex]) await uploadInBands(this.renderer, t);
    Object.assign(this, { surface, use, ...height, demGeo });
    this.sources = {
      terrain: dem ? 'GSI 5 m laser survey (DEM5A)' : 'GSI 20 m elevation',
      buildings: dsm ? `PLATEAU surveyed heights over ${Math.round(this.surface.plateau * 100)}% of the map, model blocks elsewhere` : 'model blocks (OpenStreetMap)',
      traffic: this.use ? 'PLATEAU floor area by use' : null,
    };
  }

  // elevation (m) at a point, sampled exactly as the shader's ground(): bilinear between texel centres,
  // clamped at the edges
  demAt(x, z) {
    const G = this.demGeo, D = this.demF;
    const fx = (x - G.x0) / G.cell + G.off - 0.5, fz = (z - G.z0) / G.cell + G.off - 0.5;
    const i0 = Math.floor(fx), j0 = Math.floor(fz), ax = fx - i0, az = fz - j0;
    const cx = (i) => Math.min(G.nx - 1, Math.max(0, i)), cz = (j) => Math.min(G.nz - 1, Math.max(0, j));
    const v = (i, j) => D[cz(j) * G.nx + cx(i)];
    return (v(i0, j0) * (1 - ax) + v(i0 + 1, j0) * ax) * (1 - az) + (v(i0, j0 + 1) * (1 - ax) + v(i0 + 1, j0 + 1) * ax) * az;
  }

  // ---------------------------------------------------------------- runs
  // A run is one operator on one band (or one site alone). It computes only the tiles asked for: those in view
  // (requestView, called by the app as the camera moves), one site's reach, or the whole map (requestAll; always
  // for the traffic model, whose loads need every antenna's whole area). Finished tiles are read back to the CPU
  // asynchronously (pixels, aux) for the readouts and statistics. Finished runs stay in a small cache, so going
  // back to an operator or band shows its result again without computing anything.

  // start a run: the survey data loads on the first one. opts: op, band, bel, only5g, load (0-1 or 'time'),
  // hour, site (one site alone) or sites (several, alone together) and cells (only these sectors, global
  // indices), view ({x0, z0, x1, z1, cx, cz}: the tiles to compute first), area ('all')
  start(opts) {
    if (!this.supported) throw new Error('This browser cannot render to float textures (EXT_color_buffer_float).');
    const band = BANDS[opts.band];
    const n = this.sitesOf(opts.op).filter((s) => !(band.nr && opts.only5g !== false) || this.cells.sectors.slice(s.s0, s.s0 + s.ns).some((t) => t[4] > 0)).length;
    if (!n) throw new Error('No sites of this operator on this band.');
    this.error = null;
    const go = () => { try { this.begin(opts); } catch (e) { this.state = 'error'; this.error = e.message; } };
    if (this.surface) go();
    else {
      this.state = 'running'; this.loading = true;
      this.load().then(() => { this.loading = false; go(); }, (e) => { this.loading = false; this.state = 'error'; this.error = e.message; });
    }
    return { loading: !!this.loading };
  }

  // what makes two runs the same computation (a uniform load is applied by the display, so it is not part of it)
  keyOf(p) {
    const cal = CALIBRATION.get(`${p.op}:${p.band}`);
    return JSON.stringify([p.op, p.band, p.bel, p.only5g, p.site, p.sites ?? null, p.cells ?? null, p.load === 'time' ? `t${p.hour}` : 'u', cal ? [cal.a, cal.b] : 0, MODEL]);
  }
  // the fields that make up a run, moved in and out of the cache
  static RUN = ['key', 'params', 'secs', 'index', 'indexJob', 'gpuTex', 'pixels', 'aux', 'tileState', 'tileStats', 'loads', 'demand', 'peakHour', 'summary', 'ms', 'bel', 'cal', 'pass', 'requested'];
  get computing() { return this.state === 'running'; }
  stash() {
    if (!this.key || !this.tileState) return;
    this.filled(); // a cached run's arrays are complete
    // queued tiles go back to "not computed" (tiles in flight still land in this run's arrays)
    for (let t = 0; t < this.tileState.length; t++) if (this.tileState[t] === 1) this.tileState[t] = 0;
    if (this.state === 'running' && this.t0) this.ms += performance.now() - this.t0;
    const entry = {};
    for (const k of Coverage.RUN) entry[k] = this[k];
    if (this.indexJob) this.indexJob.owner = entry; // its candidate index pauses (resumeIndex)
    // a cached run under the same key (the traffic model's hour changes the key in place) leaves the cache now
    const prev = this.cache.get(this.key);
    if (prev && prev.gpuTex !== this.gpuTex) this.drop(prev);
    this.cache.delete(this.key);
    this.cache.set(this.key, entry);
    // keep the most recent few (each holds two full-map float arrays: ~57 MB for Kyoto's 178 km²); what leaves goes
    // to the GPU's garbage, its arrays are reused by the next run
    while (this.cache.size > this.cacheSize) { const [k, old] = this.cache.entries().next().value; this.cache.delete(k); this.drop(old); }
    this.key = null;
  }
  // a run that leaves the cache: its GPU tables freed, its arrays kept for the next run unless tiles read back from
  // the GPU are still to land in them
  drop(run) {
    if (!this.flying?.get(run.tileState)) this.spare = [run.pixels, run.aux];
    Coverage.freeRun(run);
  }

  // load: a share (0-1) busy in every cell, or 'time' for the traffic model at `hour`
  begin({ op, band: bandKey, bel = 'low', only5g = true, load = 0.5, hour = 22, rxH = 1.5, site = null, sites = null, cells = null, view = null, area = null }) {
    const t0 = performance.now();
    // several sites alone together: site is the first of them (site !== null means "alone" everywhere)
    if (sites?.length) { sites = [...sites].sort((a, b) => a - b); if (site === null || !sites.includes(site)) site = sites[0]; } else sites = null;
    if (sites?.length === 1) sites = null;
    cells = site !== null && cells?.length ? [...cells].sort((a, b) => a - b) : null;
    if (site !== null) load = 0; // alone: no interference, the antennas' own reach
    if (load === 'time' && !this.use) throw new Error('The traffic model needs the PLATEAU floor-area data (public/data/plateau-use.bin).');
    const params = { op, band: bandKey, bel, only5g: !!only5g, load, hour, rxH, site, sites, cells };
    const key = this.keyOf(params);
    if (key !== this.key) {
      this.stash();
      this.queue = [];
      const hit = this.cache.get(key);
      if (hit) { this.cache.delete(key); for (const k of Coverage.RUN) this[k] = hit[k]; this.resumeIndex(); this.restored = true; }
      else this.fresh(params, key);
      this.state = 'idle'; // until tiles are asked for
    } else this.restored = false;
    this.params = { ...this.params, load, hour }; // a uniform load can change without recomputing
    SIM.uSimHideWorst.value = site !== null ? 1 : 0; // outside one site's reach is not "no service"
    this.bindRun();
    if (this.restored) this.upload();
    // what to compute: one site's reach, the whole map (traffic model, or asked), or the view
    if (site !== null) {
      // the reach of every antenna of the chosen sites, nearest to their centre first
      const near = (t, x0, z0, x1, z1) => Math.hypot(Math.max(x0, Math.min(t.x, x1)) - t.x, Math.max(z0, Math.min(t.z, z1)) - t.z) <= t.radius;
      const cx = this.secs.reduce((a, t) => a + t.x, 0) / this.secs.length, cz = this.secs.reduce((a, t) => a + t.z, 0) / this.secs.length;
      this.requestTiles((x0, z0, x1, z1) => this.secs.some((t) => near(t, x0, z0, x1, z1)), cx, cz);
    } else if (load === 'time' || area === 'all') this.requestAll(view);
    else if (view) this.requestView(view);
    this.prepMs = performance.now() - t0;
    this.settle();
    SIM.uSimOn.value = 1;
    return { sectors: this.secs.length, prepMs: this.prepMs };
  }

  // a new run: antennas, the candidate index, the GPU tables, empty results
  fresh(params, key) {
    const { op, band: bandKey, bel, only5g, site, sites, cells } = params, band = BANDS[bandKey];
    const secs = this.sectors(op, bandKey, { only5g, site, sites, cells });
    if (!secs.length) throw new Error(site !== null ? (band.nr && only5g ? 'No 5G was seen at the selected sites.' : 'The selected sites have no antennas to simulate.') : 'No sites of this operator on this band.');
    // sector table: three RGBA texels per sector
    const st = new Float32Array(3 * 4 * secs.length);
    secs.forEach((s, i) => st.set([s.x, s.z, s.hAbs, s.az, (s.tilt * Math.PI) / 180, s.gain, s.pRE, s.radius, s.bwH, s.bwV, s.site, s.ground], i * 12));
    const tSec = new THREE.DataTexture(st, 3, secs.length, THREE.RGBAFormat, THREE.FloatType);
    tSec.needsUpdate = true; tSec.generateMipmaps = false; tSec.minFilter = tSec.magFilter = THREE.NearestFilter;
    // the candidate index (candidateIndex): as much as one task allows now, the rest in later tasks; no tile is
    // computed before it is complete
    const job = candidateIndex(secs, this.map, band.f, MODEL.ftb);
    const ready = job.run(performance.now() + SLICE_MS);
    // results: reuse the arrays of a run that left the cache, cleared to "not computed" now (clearRun: a few ms); new
    // arrays (every page written for the first time: 50-100 ms for a 16 km map) a slice per task, and anything that
    // reads them before the last completes it (filled); no tile is computed before
    const n = this.W * this.H * 4, warm = this.spare && this.spare[0].length === n;
    const [px, ax] = warm ? this.spare : [new Float32Array(n), new Float32Array(n)];
    this.spare = null;
    const C = { px, ax, n, m: 0 };
    this.clearJob = clearRun(C, warm ? Infinity : performance.now() + SLICE_MS) ? null : C;
    if (this.clearJob) nextTask(() => this.clearStep(C));
    Object.assign(this, {
      key, params, secs, index: null, indexJob: null, gpuTex: { tSec, tIdx: null, tList: null },
      pixels: px, aux: ax, tileState: new Uint8Array(this.grid.length), tileStats: { px, tiles: new Array(this.grid.length).fill(null) },
      loads: null, demand: null, peakHour: null,
      summary: null, ms: 0, bel: buildingEntryLoss(band.f / 1000, bel), cal: CALIBRATION.get(`${op}:${bandKey}`) || { a: 0, b: 0 }, pass: 1, requested: 0,
    });
    const J = { job, owner: this, cancelled: false, paused: false };
    if (ready) this.indexDone(J);
    else { this.indexJob = J; nextTask(() => this.indexStep(J)); }
    this.queue = [];
    this.clearTarget = true;
  }
  // the candidate index, a slice per task until it is complete (J.owner: the run it belongs to). A run that leaves
  // for the cache pauses its index (resumeIndex when it comes back); one that leaves the cache cancels it
  indexStep(J) {
    if (J.cancelled) return;
    if (J.owner !== this) { J.paused = true; return; }
    if (!J.job.run(performance.now() + SLICE_MS)) { nextTask(() => this.indexStep(J)); return; }
    this.indexDone(J);
    // the run's tiles can start (tiles asked for wait in the queue until then)
    if (this.mat) {
      const u = this.mat.uniforms, { tIdx, tList } = this.gpuTex;
      u.tIdx.value = tIdx; u.tList.value = tList; u.uIdxN.value.set(this.index.nxI, this.index.nzI);
    }
    this.settle();
  }
  // the current run's new result arrays cleared, a slice per task (fresh)
  clearStep(C) {
    if (this.clearJob !== C) return;
    if (clearRun(C, performance.now() + SLICE_MS)) this.clearJob = null;
    else nextTask(() => this.clearStep(C));
  }
  // the current run's result arrays complete before they are read
  filled() {
    const C = this.clearJob;
    if (C) { clearRun(C, Infinity); this.clearJob = null; }
  }
  // a run back from the cache with its candidate index unfinished: it continues
  resumeIndex() {
    const J = this.indexJob;
    if (!J) return;
    J.owner = this;
    if (J.paused) { J.paused = false; nextTask(() => this.indexStep(J)); }
  }
  // the index complete: its GPU tables (the antennas of square i at idx[i] … in list, 1024 per row), on its run
  indexDone(J) {
    const { idx, list, nxI, nzI } = J.job, run = J.owner;
    const lw = 1024, lh = Math.max(1, Math.ceil(list.length / lw));
    const ld = new Float32Array(lw * lh);
    ld.set(list);
    const tIdx = new THREE.DataTexture(idx, nxI, nzI, THREE.RGFormat, THREE.FloatType);
    const tList = new THREE.DataTexture(ld, lw, lh, THREE.RedFormat, THREE.FloatType);
    for (const t of [tIdx, tList]) { t.needsUpdate = true; t.generateMipmaps = false; t.minFilter = t.magFilter = THREE.NearestFilter; }
    run.index = { idx, list, nxI, nzI, cell: IDX, max: MAXC };
    Object.assign(run.gpuTex, { tIdx, tList });
    run.indexJob = null;
  }

  // the run's tables and parameters on the GPU and in the display
  bindRun() {
    const band = BANDS[this.params.band], S = this.surface, G = this.demGeo, I = this.index, { op } = this.params;
    const uniforms = {
      tDem: { value: this.demTex }, tClut: { value: S.fineTex }, tClutC: { value: S.coarseTex },
      tSec: { value: this.gpuTex.tSec }, tIdx: { value: this.gpuTex.tIdx }, tList: { value: this.gpuTex.tList },
      uDem: { value: new THREE.Vector4(G.x0, G.z0, G.cell, G.off) }, uDemN: { value: new THREE.Vector2(G.nx, G.nz) },
      uClut: { value: new THREE.Vector4(S.x0, S.z0, S.cell, S.cell * COARSE) },
      uClutN: { value: new THREE.Vector2(S.nx, S.nz) }, uClutCN: { value: new THREE.Vector2(S.cnx, S.cnz) },
      uIdx: { value: new THREE.Vector4(this.map.x0, this.map.z0, IDX, 0) }, uIdxN: { value: new THREE.Vector2(I ? I.nxI : 1, I ? I.nzI : 1) },
      uGrid: { value: new THREE.Vector4(this.map.x0, this.map.z0, GRID, 0) },
      uFreqMHz: { value: band.f }, uLambda: { value: 299.792458 / band.f }, uRxH: { value: this.params.rxH },
      uBel: { value: this.bel }, uBody: { value: 0 }, uScatter: { value: MODEL.scatter }, uPrune: { value: MODEL.prune }, uBld: { value: MODEL.buildings }, uFtb: { value: MODEL.ftb }, uSlaV: { value: MODEL.slaV },
      uTer: { value: MODEL.terrain }, uVeg: { value: MODEL.foliage }, uCanopy: { value: MODEL.canopy }, uLosBp: { value: MODEL.losBp }, uLocal: { value: MODEL.localUma }, uSide: { value: MODEL.sides }, uRelief: { value: MODEL.localRelief },
      uCalA: { value: this.cal.a }, uCalB: { value: this.cal.b }, uGfloor: { value: groundFloor(band.f) },
      tLoad: { value: this.mat?.uniforms.tLoad.value ?? this.loadTex(null) }, uLoadOn: { value: 0 },
    };
    if (!this.mat) {
      this.mat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: FRAG, uniforms, depthTest: false, depthWrite: false });
      this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
      this.quad.frustumCulled = false;
      this.scene = new THREE.Scene();
      this.scene.add(this.quad);
      this.cam = new THREE.Camera();
      // the shader compiled in the background where the browser can (KHR_parallel_shader_compile); tiles wait for it
      const done = () => { this.compiling = null; };
      this.compiling = this.renderer.compileAsync(this.scene, this.cam).then(done, done);
    } else for (const [k, v] of Object.entries(uniforms)) this.mat.uniforms[k].value = v.value;
    // two outputs: the result (best, ids, total, second) and the extras (interference at full load, overlap,
    // the best server's terrain and urban losses)
    if (!this.rt) {
      this.rt = new THREE.WebGLRenderTarget(this.W, this.H, { count: 2, type: THREE.FloatType, format: THREE.RGBAFormat, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
      for (const t of this.rt.textures) t.generateMipmaps = false;
    }
    if (this.clearTarget) {
      const r = this.renderer, gl = r.getContext(), prev = r.getRenderTarget();
      r.setRenderTarget(this.rt);
      gl.clearBufferfv(gl.COLOR, 0, new Float32Array([-999, 0, -999, -999]));
      gl.clearBufferfv(gl.COLOR, 1, new Float32Array([-999, 0, 0, 0]));
      r.setRenderTarget(prev);
      this.clearTarget = false;
    }
    // display parameters
    const bw = this.params.band === 'b28' && op === 3 ? 3 : band.bw; // Rakuten's 700 MHz carrier is 3 MHz
    SIM.tSim.value = this.rt.textures[0];
    SIM.tSimAux.value = this.rt.textures[1];
    SIM.uSimSize.value.set(this.W, this.H);
    SIM.uSimOrigin.value.set(this.map.x0, this.map.z0);
    SIM.uSimExt.value.set(this.map.x1 - this.map.x0, this.map.z1 - this.map.z0);
    SIM.uSimNoise.value = 10 ** ((-174 + 10 * Math.log10(band.scs * 1000) + band.nf) / 10);
    SIM.uSimBw.value = bw;
    SIM.uSimLayers.value = band.nr ? 4 : 2;
    SIM.uSimMax.value = 7.41; // 256QAM (CQI table 2, rate 948/1024)
    SIM.uSimDl.value = band.tdd ? TDD.dl : 1;
    SIM.uSimUlB.value.set(0.9 * bw * 1e6, UPLINK.max);
    this.setSigma(this.cal.rmse || null); // a drive test gives the error to expect
    // the traffic model's second pass weights every cell by its load; otherwise the display applies one load
    this.setLoads(this.params.load === 'time' ? (this.pass === 2 && this.loads ? this.loads : null) : this.params.load);
  }
  // a cached run back on the GPU: its results uploaded into the render target
  upload() {
    this.filled();
    const wrap = (a) => { const t = new THREE.DataTexture(a, this.W, this.H, THREE.RGBAFormat, THREE.FloatType); t.needsUpdate = true; return t; };
    const a = wrap(this.pixels), b = wrap(this.aux);
    this.renderer.copyTextureToTexture(a, this.rt.textures[0]);
    this.renderer.copyTextureToTexture(b, this.rt.textures[1]);
    a.dispose(); b.dispose();
  }

  // ---- which tiles to compute
  tileRect(t) { const [x, y, w, h] = this.grid[t]; return [this.map.x0 + x * GRID, this.map.z0 + y * GRID, this.map.x0 + (x + w) * GRID, this.map.z0 + (y + h) * GRID]; }
  requestTiles(test, cx, cz) {
    if (!this.tileState) return 0;
    let added = 0;
    this.grid.forEach((_, t) => { if (this.tileState[t] === 0 && test(...this.tileRect(t))) { this.tileState[t] = 1; this.queue.push(t); added++; } });
    // nearest to the point of interest first
    const d = (t) => { const [x0, z0, x1, z1] = this.tileRect(t); return Math.hypot((x0 + x1) / 2 - cx, (z0 + z1) / 2 - cz); };
    this.queue.sort((a, b) => d(a) - d(b));
    this.requested += added;
    if (added && this.state !== 'running') { this.state = 'running'; this.t0 = performance.now(); }
    return added;
  }
  // the tiles under the camera's view (a world rectangle), with a margin
  requestView(v) {
    if (!v || this.params?.site !== null || this.params?.load === 'time') return 0;
    return this.requestTiles((x0, z0, x1, z1) => x1 > v.x0 && x0 < v.x1 && z1 > v.z0 && z0 < v.z1, v.cx, v.cz);
  }
  requestAll(v = null) { return this.requestTiles(() => true, v?.cx ?? 0, v?.cz ?? 0); }
  // how much of the map this run has computed
  coverageArea() {
    if (!this.tileState) return { tiles: 0, km2: 0, all: false };
    let n = 0, a = 0;
    this.tileState.forEach((s, t) => { if (s === 3) { n++; const [x0, z0, x1, z1] = this.tileRect(t); a += (x1 - x0) * (z1 - z0); } });
    return { tiles: n, km2: a / 1e6, all: n === this.grid.length };
  }

  // per-sector texture (1024 sectors per row): engine weights (R), or the display's RGBA (load, site, x, z)
  loadTex(values, rgba = false) {
    const n = Math.max(1, values ? values.length / (rgba ? 4 : 1) : 1), h = Math.ceil(n / 1024), w = Math.min(1024, n);
    const data = new Float32Array(w * h * (rgba ? 4 : 1));
    if (values) data.set(values); else data.fill(1);
    const t = new THREE.DataTexture(data, w, h, rgba ? THREE.RGBAFormat : THREE.RedFormat, THREE.FloatType);
    t.minFilter = t.magFilter = THREE.NearestFilter;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    return t;
  }
  // loads: one share for every cell (number), or per sector (Float32Array, from the traffic model)
  setLoads(loads) {
    const n = this.secs.length, sec = new Float32Array(n * 4);
    const per = typeof loads === 'number' ? null : loads;
    this.secs.forEach((s, i) => { sec[i * 4] = per ? per[i] : loads ?? 0.5; sec[i * 4 + 1] = s.site; sec[i * 4 + 2] = s.x; sec[i * 4 + 3] = s.z; });
    SIM.tSimSec.value?.dispose();
    SIM.tSimSec.value = this.loadTex(sec, true);
    if (per) {
      this.mat.uniforms.tLoad.value.dispose();
      this.mat.uniforms.tLoad.value = this.loadTex(per);
      this.mat.uniforms.uLoadOn.value = 1;
      SIM.uSimLoad.value = 1; // the interference is already weighted
    } else {
      this.mat.uniforms.uLoadOn.value = 0;
      SIM.uSimLoad.value = loads ?? 0.5;
    }
    // uplink: the phone at full power; interference rise at the base station grows with the neighbours' load
    const band = BANDS[this.params.band];
    const mean = per ? per.reduce((a, v) => a + v, 0) / Math.max(1, per.length) : loads ?? 0.5;
    SIM.uSimUl.value.set(UPLINK.ue, band.pRE - 1, UPLINK.nf + 10 * Math.log10(1 + 4 * mean), band.tdd ? TDD.ul : 1);
  }
  // spread of the unresolved variability (dB): calibrated by a drive test when there is one
  setSigma(rmse) {
    const out = rmse ? Math.min(12, Math.max(4, rmse)) : VARIABILITY.out, bel = VARIABILITY.bel[this.params.bel] ?? 4.4;
    this.sigma = { out, in: Math.hypot(out, bel), measured: !!rmse };
    SIM.uSimProb.value.set(VARIABILITY.threshold, out, this.sigma.in, VARIABILITY.correlation);
  }
  // a uniform load after the run (instant: the display applies it)
  setUniformLoad(load) {
    if (!this.tileState || this.params.load === 'time' || this.params.site !== null) return false;
    this.params.load = load;
    this.setLoads(load);
    if (this.state === 'done') this.summary = this.analyse();
    return true;
  }
  // the traffic model at another hour: new loads from the same serving areas, then the second pass again
  setHour(hour) {
    if (this.state !== 'done' || this.params.load !== 'time' || !this.demand) return false;
    this.params.hour = hour;
    this.key = this.keyOf(this.params);
    this.applyTraffic();
    return true;
  }
  applyTraffic() {
    const { loads, peakHour } = loadsAt(this.demand.demand, this.params.hour);
    this.loads = loads; this.peakHour = peakHour;
    this.setLoads(loads);
    this.pass = 2;
    this.tileState.fill(0);
    this.requested = 0;
    this.requestAll();
  }
  // after the first pass: how much traffic each antenna serves, in resources (1 / spectral efficiency at
  // the first pass's SINR, neighbours half loaded); then the second pass (applyTraffic). The map's rows a slice per
  // task (the same sums in the same order as in one), while the run stays this run
  measureDemand() {
    if (this.demandJob?.ts === this.tileState) return; // under way
    this.filled();
    const px = this.pixels, N = SIM.uSimNoise.value;
    const se = (k) => {
      const r = px[k];
      if (r < -122) return 0;
      const s = 10 ** (r / 10), t = 10 ** (px[k + 2] / 10), sinr = s / (Math.max(t - s, 0) * 0.5 + N);
      return sinr < 0.25 ? 0 : Math.min(0.75 * Math.log2(1 + sinr), 7.41);
    };
    const J = (this.demandJob = { ts: this.tileState, j: 0, acc: null });
    if (this.state !== 'running') { this.state = 'running'; this.t0 = performance.now(); } // the second pass follows
    const slice = () => {
      if (this.demandJob !== J) return;
      if (this.tileState !== J.ts || this.state === 'disposed') { this.demandJob = null; return; }
      const until = performance.now() + SLICE_MS;
      while (J.j < this.H) {
        const j1 = Math.min(this.H, J.j + 8);
        J.acc = sectorDemand(this, px, se, J.j, j1, J.acc);
        J.j = j1;
        if (performance.now() > until) break;
      }
      if (J.j < this.H) { nextTask(slice); return; }
      this.demandJob = null;
      this.demand = J.acc;
      this.applyTraffic();
    };
    slice();
  }

  // a few tiles per frame, more while frames stay fast; each finished tile is read back without stalling. None
  // before the run's candidate index, its result arrays and the shader are ready
  step(dt) {
    if (this.state !== 'running' || this.loading || !this.queue.length) return false;
    if (this.indexJob || this.clearJob || this.compiling) return true;
    if (dt < 24) this.perFrame = Math.min(8, this.perFrame + 1);
    else if (dt > 45) this.perFrame = Math.max(1, this.perFrame - 1);
    const r = this.renderer, prev = r.getRenderTarget(), auto = r.autoClear;
    r.autoClear = false;
    this.rt.scissorTest = true;
    const done = [];
    for (let n = 0; n < this.perFrame && this.queue.length; n++) {
      const t = this.queue.shift(), [x, y, w, h] = this.grid[t];
      this.rt.scissor.set(x, y, w, h);
      r.setRenderTarget(this.rt);
      r.render(this.scene, this.cam);
      this.tileState[t] = 2;
      done.push(t);
    }
    this.rt.scissorTest = false;
    r.setRenderTarget(prev);
    r.autoClear = auto;
    for (const t of done) this.readTile(t);
    return true;
  }
  // a tile's results into the run's CPU arrays (the arrays of the run it was computed for)
  readTile(t) {
    const [x, y, w, h] = this.grid[t], px = this.pixels, ax = this.aux, ts = this.tileState, stats = this.tileStats, W = this.W;
    const a = new Float32Array(w * h * 4), b = new Float32Array(w * h * 4);
    this.pending = (this.pending || 0) + 1;
    const fl = (this.flying ??= new WeakMap()); // readbacks in flight per run (its tileState)
    fl.set(ts, (fl.get(ts) || 0) + 1);
    Promise.all([
      this.renderer.readRenderTargetPixelsAsync(this.rt, x, y, w, h, a, undefined, 0),
      this.renderer.readRenderTargetPixelsAsync(this.rt, x, y, w, h, b, undefined, 1),
    ]).then(() => {
      for (let j = 0; j < h; j++) { px.set(a.subarray(j * w * 4, (j + 1) * w * 4), ((y + j) * W + x) * 4); ax.set(b.subarray(j * w * 4, (j + 1) * w * 4), ((y + j) * W + x) * 4); }
      ts[t] = 3;
      if (this.state !== 'disposed') stats.tiles[t] = this.tileStat(px, x, y, w, h);
    }, () => { ts[t] = 0; }).finally(() => { this.pending--; fl.set(ts, fl.get(ts) - 1); if (ts === this.tileState) this.settle(); });
  }
  // when nothing is queued or in flight: the traffic model's second pass, or the run is done
  settle() {
    if (this.queue.length || this.pending || this.loading || !this.tileState) return;
    if (this.params.load === 'time' && this.pass === 1) {
      // the traffic model: who serves whom is known now; loads at the hour, then the interference again
      this.measureDemand();
      return;
    }
    if (this.state === 'running') this.ms += performance.now() - this.t0;
    if (this.state !== 'done' || this.restored) this.summary = this.analyse();
    this.restored = false;
    this.state = 'done';
  }
  // 0-1 of what has been asked (both passes of the traffic model)
  progress() {
    if (!this.tileState || !this.requested) return 0;
    let d = 0;
    this.tileState.forEach((s) => { if (s === 3) d++; });
    const p = Math.min(1, d / this.requested);
    return this.params?.load === 'time' ? (this.pass === 1 ? p / 2 : 0.5 + p / 2) : p;
  }

  // the overlay off; the run stays in the cache
  clear() { this.stash(); this.queue = []; this.state = 'idle'; SIM.uSimOn.value = 0; this.summary = null; this.tileState = null; this.params = null; }

  // a run's own GPU tables (a cached run that leaves the cache)
  static freeRun(run) {
    if (run.indexJob) run.indexJob.cancelled = true;
    for (const t of Object.values(run.gpuTex || {})) t?.dispose();
  }
  // everything this coverage holds on the GPU (render target, tables, surface and terrain textures, the shader); the
  // object is unusable afterwards. Tiles in flight land in arrays nobody reads
  dispose() {
    this.clearJob = null; // its arrays are dropped: not worth completing
    if (this.tileState) this.clear();
    this.queue = []; this.state = 'disposed';
    for (const run of this.cache.values()) Coverage.freeRun(run);
    this.cache.clear(); this.spare = null; this.pixels = this.aux = null;
    if (this.gpuTex) Coverage.freeRun(this);
    const mine = (t) => t && (t === this.rt?.textures[0] || t === this.rt?.textures[1]);
    if (mine(SIM.tSim.value)) { SIM.tSimSec.value?.dispose(); SIM.tSim.value = SIM.tSimAux.value = SIM.tSimSec.value = null; SIM.uSimOn.value = 0; }
    this.rt?.dispose();
    this.mat?.uniforms.tLoad.value?.dispose();
    this.mat?.dispose(); this.quad?.geometry.dispose();
    this.surface?.fineTex?.dispose(); this.surface?.coarseTex?.dispose();
    this.demTex?.dispose();
    this.rt = this.mat = this.quad = this.scene = null;
  }

  // ---------------------------------------------------------------- what the simulation says
  // statistics over the cells computed so far (the CPU arrays are filled tile by tile)
  analyse() {
    this.filled();
    const { W, H } = this, px = this.pixels;
    const load = SIM.uSimLoad.value, N = SIM.uSimNoise.value;
    const out = { outdoor: new Array(6).fill(0), indoor: new Array(6).fill(0), area: 0 };
    // the street-level SINR on every third cell both ways, for its median
    const nS = Math.ceil(W / 3) * Math.ceil(H / 3);
    const sv = this.sinrBuf?.length >= nS ? this.sinrBuf : (this.sinrBuf = new Float64Array(nS));
    // from the tiles' shares (every cell with a result came back with its tile, tileStat), when all of them classified
    // their cells on the current surface; not for other arrays (the multiband composite, analysed through this method)
    let ns = 0, byTile = this.tileStats?.px === px;
    if (byTile) {
      this.classify(0, 0, 0, 0);
      for (const T of this.tileStats.tiles) if (T && T.cls !== this.cls) { byTile = false; break; }
    }
    if (byTile) {
      for (const T of this.tileStats.tiles) {
        if (!T) continue;
        for (let c = 0; c < 6; c++) { out.outdoor[c] += T.hist[c]; out.indoor[c] += T.hist[6 + c]; }
        for (let m = 0; m < T.st.length; m += 2) { const s = T.st[m], t = T.st[m + 1]; sv[ns++] = 10 * Math.log10(s / (Math.max(t - s, 0) * load + N)); }
      }
      for (let m = 0; m < ns; m++) if (Number.isNaN(sv[m])) { byTile = false; break; }
    }
    // cell by cell: without them, or with a NaN in the SINR (sorted as before, in the map's row order)
    if (!byTile) {
      out.outdoor.fill(0); out.indoor.fill(0); ns = 0;
      const cls = this.classify(0, 0, 0, 0);
      for (let j = 0; j < H; j += 1) {
        for (let i = 0; i < W; i += 1) {
          const q = j * W + i, k = q * 4, r = px[k];
          if (r < -900) continue;
          if (cls[q] === 255) this.classify(i, j, 1, 1);
          // street level counts only in the built-up city (a building within ~20 m), not on wooded hills
          if (cls[q] === 0) continue;
          let c = 0;
          while (c < 5 && r < EDGES[c]) c++;
          (cls[q] === 2 ? out.indoor : out.outdoor)[c]++;
          if (cls[q] === 1 && (j % 3 === 0) && (i % 3 === 0)) {
            const s = 10 ** (r / 10), t = 10 ** (px[k + 2] / 10);
            sv[ns++] = 10 * Math.log10(s / (Math.max(t - s, 0) * load + N));
          }
        }
      }
    }
    out.sinrMedian = ns ? median(sv, ns) : null;
    // consistency with the measurements: is a measured cell centre served by that cell (or its site)? A
    // measured centre averages many reports over an area, so the area's dominant server is compared too
    const local = new Map(this.secs.map((s, i) => [s.global, i]));
    let n = 0, same = 0, top2 = 0, site = 0, areaSite = 0, nearest = 0;
    const R = 4; // ±40 m
    // the votes of the cells around: per site (its index + 1; 0: no site), in the order first seen (the first of the
    // most wins)
    const obs = this.cells.observed, nSites = this.cells.sites.length;
    const votes = this.voteBuf?.length === nSites + 1 ? this.voteBuf : (this.voteBuf = new Int32Array(nSites + 1)), seen = [];
    // per antenna of the run: its site's place in the votes; −1 for a site that is not an index of the site list
    const slot = new Int32Array(this.secs.length);
    this.secs.forEach((t, m) => { const st = t?.site; slot[m] = st === undefined ? 0 : Number.isInteger(st) && st >= 0 && st < nSites ? st + 1 : -1; });
    for (let o = 0; o < obs.length; o++) {
      const [x, z, g] = obs[o];
      const li = local.get(g);
      if (li === undefined) continue;
      const i = Math.floor((x - this.map.x0) / GRID), j = Math.floor((z - this.map.z0) / GRID);
      if (i < R || j < R || i >= W - R || j >= H - R) continue;
      const k = (j * W + i) * 4;
      if (px[k] < -900) continue;
      const b = px[k + 1] % 4096, s2 = Math.floor(px[k + 1] / 4096) - 1;
      n++;
      if (b === li) same++;
      if (b === li || s2 === li) top2++;
      if (this.secs[b]?.site === this.secs[li].site) site++;
      let other = null; // a Map as before, should a site not be an index of the site list
      for (let dj = -R; dj <= R; dj++) for (let di = -R; di <= R; di++) {
        const kk = ((j + dj) * W + i + di) * 4;
        if (px[kk] < -900) continue;
        const id = px[kk + 1] % 4096, sl = slot[id], v = sl === undefined ? 0 : sl; // no such antenna: 0
        if (v < 0 && !other) other = new Map(seen.map((u) => [u ? u - 1 : undefined, votes[u]]));
        if (other) { const st = this.secs[id]?.site; other.set(st, (other.get(st) || 0) + 1); }
        else if (votes[v]++ === 0) seen.push(v);
      }
      let top = null, tv = -1;
      for (const v of seen) { if (votes[v] > tv) { tv = votes[v]; top = v ? v - 1 : undefined; } votes[v] = 0; }
      seen.length = 0;
      if (other) { top = null; tv = -1; for (const [st, v] of other) if (v > tv) { tv = v; top = st; } }
      if (top === this.secs[li].site) areaSite++;
      // the plain guess to beat: the nearest site serves
      if (this.nearestSite(this.params.op, o) === this.secs[li].site) nearest++;
    }
    out.check = { n, same: same / n, top2: top2 / n, site: site / n, areaSite: areaSite / n, nearest: nearest / n };
    if (this.params.site !== null) { out.check = { n: 0 }; out.site = this.siteStats(); }
    // the traffic model: how busy the antennas are at this hour (those that serve anyone)
    if (this.loads && this.demand) {
      const d = this.demand.demand, busy = [];
      this.loads.forEach((l, i) => { if (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2] + d[i * 4 + 3] > 0) busy.push(l); });
      busy.sort((a, b) => a - b);
      out.load = {
        hour: this.params.hour, n: busy.length,
        median: busy.length ? busy[busy.length >> 1] : 0,
        over80: busy.filter((l) => l >= 0.8).length, full: busy.filter((l) => l >= 0.95).length,
        unserved: this.demand.unserved / Math.max(1, this.demand.served + this.demand.unserved),
      };
    }
    return out;
  }

  // a tile's share of the statistics (analyse), from its cells as read back: how many outdoors and indoors fall in
  // each signal class (≥ −80, −90, −100, −110, −120 dBm, below), and at every third street-level cell both ways the
  // best server's and the total power (mW), for the SINR at whatever load
  tileStat(px, i0, j0, w, h) {
    const W = this.W, cls = this.classify(i0, j0, w, h), hist = new Int32Array(12), st = [];
    for (let j = j0; j < j0 + h; j++) {
      for (let i = i0; i < i0 + w; i++) {
        const q = j * W + i, k = q * 4, r = px[k];
        if (r < -900 || cls[q] === 0) continue;
        let c = 0;
        while (c < 5 && r < EDGES[c]) c++;
        if (cls[q] === 2) hist[6 + c]++;
        else {
          hist[c]++;
          if (j % 3 === 0 && i % 3 === 0) st.push(10 ** (r / 10), 10 ** (px[k + 2] / 10));
        }
      }
    }
    return { hist, st: Float64Array.from(st), cls: this.cls };
  }
  // how the statistics count each result cell, from the surface, classified once (the cells of a tile when it comes
  // back, any other when first needed): 2 indoors (a building stands on the cell's centre), 1 at street level in the
  // built-up city (a building within ~20 m), 0 neither (wooded hills, fields); 255 not yet. Returns the classes
  classify(i0, j0, w, h) {
    const { W } = this, S = this.surface;
    if (this.cls?.surface !== S) this.cls = { surface: S, c: new Uint8Array(W * this.H).fill(255) };
    const c = this.cls.c;
    for (let j = j0; j < j0 + h; j++) for (let i = i0; i < i0 + w; i++) {
      const q = j * W + i;
      if (c[q] !== 255) continue;
      const x = this.map.x0 + (i + 0.5) * GRID, z = this.map.z0 + (j + 0.5) * GRID;
      c[q] = S.building(x, z) > 2 ? 2 : S.building(x + 20, z) > 2 || S.building(x - 20, z) > 2 || S.building(x, z + 20) > 2 || S.building(x, z - 20) > 2 ? 1 : 0;
    }
    return c;
  }
  // the nearest site of the operator to measured cell centre o (the first in the site list when equally near; null:
  // none). The operator's sites in 1 km buckets (kept per operator), visited in rings around the point until the next
  // ring cannot hold a site as near: the least (squared distance, place in the list) over the same sums as over all
  nearestSite(op, o) {
    if (this.nearest?.cells !== this.cells) this.nearest = { cells: this.cells, ops: new Map() };
    let G = this.nearest.ops.get(op);
    const B = 1000;
    if (!G) {
      const sites = this.sitesOf(op);
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (const s of sites) { x0 = Math.min(x0, s.x); z0 = Math.min(z0, s.z); x1 = Math.max(x1, s.x); z1 = Math.max(z1, s.z); }
      const gx = sites.length ? Math.floor((x1 - x0) / B) + 1 : 0, gz = sites.length ? Math.floor((z1 - z0) / B) + 1 : 0;
      const cell = new Map(); // bucket → places in the list, ascending
      sites.forEach((s, m) => {
        const k = Math.min(gz - 1, Math.floor((s.z - z0) / B)) * gx + Math.min(gx - 1, Math.floor((s.x - x0) / B));
        if (!cell.has(k)) cell.set(k, []);
        cell.get(k).push(m);
      });
      this.nearest.ops.set(op, (G = { sites, x0, z0, gx, gz, cell }));
    }
    const { sites, x0, z0, gx, gz, cell } = G;
    if (!sites.length) return null;
    const [x, z] = this.cells.observed[o];
    const ci = Math.floor((x - x0) / B), cj = Math.floor((z - z0) / B);
    const rings = Math.max(ci, gx - 1 - ci, cj, gz - 1 - cj);
    let nm = -1, nd = Infinity;
    for (let r = 0; r <= rings; r++) {
      for (let j = Math.max(0, cj - r); j <= Math.min(gz - 1, cj + r); j++) {
        const step = j === cj - r || j === cj + r ? 1 : 2 * r;
        for (let i = ci - r; i <= ci + r; i += step) {
          if (i < 0 || i >= gx) continue;
          for (const m of cell.get(j * gx + i) || []) {
            const q = sites[m], d = (q.x - x) ** 2 + (q.z - z) ** 2;
            if (d < nd || (d === nd && m < nm)) { nd = d; nm = m; }
          }
        }
      }
      const L = r * B - 1; // a site in the next ring is more than r × B away
      if (L > 0 && nd < L * L) break;
    }
    return nm < 0 ? null : sites[nm].i;
  }

  // one site alone: per antenna, the area it serves above −110 dBm, its reach, and what shadows it
  siteStats() {
    this.filled();
    const { W, H } = this, px = this.pixels, aux = this.aux, S = this.surface;
    const per = this.secs.map((t) => ({ sector: t, area: 0, indoor: 0, reach: 0, sum: 0, n: 0, los: 0, hills: 0, buildings: 0, trees: 0 }));
    let area = 0, reach = 0;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const k = (j * W + i) * 4, r = px[k];
      if (r < -110) continue;
      const b = per[px[k + 1] % 4096];
      if (!b) continue;
      const x = this.map.x0 + (i + 0.5) * GRID, z = this.map.z0 + (j + 0.5) * GRID, d = Math.hypot(x - b.sector.x, z - b.sector.z);
      b.area += GRID * GRID; area += GRID * GRID;
      if (S.building(x, z) > 2) b.indoor += GRID * GRID;
      b.reach = Math.max(b.reach, d); reach = Math.max(reach, d);
      b.sum += r; b.n++;
      const veg = Math.floor(aux[k + 1] / 16), T = aux[k + 2], U = aux[k + 3];
      if (T + U + veg < 6) b.los++; else if (T >= U && T >= veg) b.hills++; else if (U >= veg) b.buildings++; else b.trees++;
    }
    for (const b of per) b.mean = b.n ? b.sum / b.n : null;
    return { area, reach, per };
  }

  // the value under a world position (for a probe readout)
  probe(x, z) {
    if (!this.pixels) return null;
    this.filled();
    const i = Math.floor((x - this.map.x0) / GRID), j = Math.floor((z - this.map.z0) / GRID);
    if (i < 0 || j < 0 || i >= this.W || j >= this.H) return null;
    const k = (j * this.W + i) * 4, p = this.pixels;
    if (p[k] < -900) return null;
    const cx = this.map.x0 + (i + 0.5) * GRID, cz = this.map.z0 + (j + 0.5) * GRID; // indoor or not, as the GPU decided
    const b = p[k + 1] % 4096, s2 = Math.floor(p[k + 1] / 4096) - 1;
    const s = 10 ** (p[k] / 10), t = 10 ** (p[k + 2] / 10);
    const sinr = 10 * Math.log10(s / (Math.max(t - s, 0) * SIM.uSimLoad.value + SIM.uSimNoise.value));
    const load = this.loads ? this.loads[b] : this.params.load, a = this.aux;
    return {
      rsrp: p[k], second: p[k + 3], sinr, server: this.secs[b], next: s2 >= 0 ? this.secs[s2] : null, indoor: this.surface.building(cx, cz) > 2,
      load, peakHour: this.peakHour ? this.peakHour[b] : null, total: p[k + 2],
      // the extras: other cells at full load (dBm), cells within 6 / 3 dB, the best server's losses (dB)
      iFull: a[k], n6: a[k + 1] % 4, n3: Math.floor(a[k + 1] / 4) % 4, foliage: Math.floor(a[k + 1] / 16), terrain: a[k + 2], urban: a[k + 3],
      cx, cz, i, j,
    };
  }
  // the nearest street-level value within r metres: a GPS fix in a city is off by 5-15 m and often lands
  // inside a building, while drive tests measure outdoors
  probeOutdoor(x, z, r = 15) {
    const p = this.probe(x, z);
    if (!p || !p.indoor) return p;
    let best = null, bd = Infinity;
    for (let dz = -r; dz <= r; dz += GRID) for (let dx = -r; dx <= r; dx += GRID) {
      const d = dx * dx + dz * dz;
      if (d > r * r || d >= bd) continue;
      const q = this.probe(x + dx, z + dz);
      if (q && !q.indoor) { best = q; bd = d; }
    }
    return best || p;
  }
}
