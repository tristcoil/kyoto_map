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
const QB = 0.6, QV = 0.1; // quantisation: building height in 0.6 m (to 153 m), canopy in 0.1 m (to 25.5 m)

export class Surface {
  // plateau: optional { data: Uint8Array (0.6 m steps, 255 = not covered), w, h } on this same 5 m grid
  constructor(world, plateau = null) {
    const map = world.meta.map;
    this.x0 = map.x0; this.z0 = map.z0;
    this.nx = Math.round((map.x1 - map.x0) / CELL); this.nz = Math.round((map.z1 - map.z0) / CELL);
    const { nx, nz } = this;
    const rg = (this.rg = new Uint8Array(nx * nz * 2));
    // an oriented rectangle (centre, size, angle as the model draws it), height in metres
    const rect = (x, z, w, d, a, h, ch = 0) => {
      const c = Math.cos(a), s = Math.sin(a), hw = w / 2, hd = d / 2;
      const ex = Math.abs(c) * hw + Math.abs(s) * hd, ez = Math.abs(s) * hw + Math.abs(c) * hd;
      const i0 = Math.max(0, Math.floor((x - ex - this.x0) / CELL)), i1 = Math.min(nx - 1, Math.floor((x + ex - this.x0) / CELL));
      const j0 = Math.max(0, Math.floor((z - ez - this.z0) / CELL)), j1 = Math.min(nz - 1, Math.floor((z + ez - this.z0) / CELL));
      const q = Math.min(255, Math.round(h / QB));
      let hit = false;
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const px = this.x0 + (i + 0.5) * CELL - x, pz = this.z0 + (j + 0.5) * CELL - z;
          const u = px * c + pz * s, v = -px * s + pz * c;
          if (Math.abs(u) <= hw + 0.5 && Math.abs(v) <= hd + 0.5) { const k = (j * nx + i) * 2 + ch; if (q > rg[k]) rg[k] = q; hit = true; }
        }
      }
      if (!hit) { // smaller than a cell: mark the cell it stands in
        const i = Math.floor((x - this.x0) / CELL), j = Math.floor((z - this.z0) / CELL);
        if (i >= 0 && j >= 0 && i < nx && j < nz) { const k = (j * nx + i) * 2 + ch; if (q > rg[k]) rg[k] = q; }
      }
    };
    for (const b of world.buildings) rect(b.x, b.z, b.w, b.d, b.a, b.h);
    // temples and shrines: walls plus half the roof (record: cx, cz, w, d, a, wall, roofH, …, kind)
    for (const r of world.heritage) if (r[9] !== 4) rect(r[0], r[1], r[2], r[3], r[4], r[5] + r[6] * 0.5);
    // hand-made landmarks that replace footprints
    const P = (lat, lon) => [toX(lon), toZ(lat)];
    { const [x, z] = P(34.98756, 135.75933); rect(x, z, 62, 40, 0, 31); rect(x, z, 16, 16, 0, 131); } // Kyoto Tower
    { const [x, z] = P(34.98535, 135.75859); rect(x + 132, z, 196, 58, 0, 58); rect(x - 130, z, 210, 58, 0, 45); rect(x - 4, z, 64, 58, 0, 46); } // Kyoto Station
    // surveyed buildings (PLATEAU) replace the model's blocks wherever the survey covers the map
    this.plateau = 0;
    if (plateau && plateau.w === nx && plateau.h === nz) {
      const P = plateau.data;
      for (let k = 0; k < nx * nz; k++) if (P[k] !== 255) { rg[k * 2] = P[k]; this.plateau++; }
      this.plateau /= nx * nz;
    }
    // tree canopy: crowns of the model's trees (radius r), about 1.6 r + 4 m tall
    const T = world.treeData;
    for (let i = 0; i < T.n; i++) {
      const r = Math.max(2, T.r[i]), h = Math.min(24, 1.6 * r + 4), q = Math.min(255, Math.round(h / QV));
      const ci = Math.floor((T.x[i] - this.x0) / CELL), cj = Math.floor((T.z[i] - this.z0) / CELL), rc = Math.ceil(r / CELL);
      for (let j = Math.max(0, cj - rc); j <= Math.min(nz - 1, cj + rc); j++) {
        for (let ii = Math.max(0, ci - rc); ii <= Math.min(nx - 1, ci + rc); ii++) {
          const dx = this.x0 + (ii + 0.5) * CELL - T.x[i], dz = this.z0 + (j + 0.5) * CELL - T.z[i];
          if (dx * dx + dz * dz <= r * r) { const k = (j * nx + ii) * 2 + 1; if (q > rg[k]) rg[k] = q; }
        }
      }
    }
    // coarse grid (max of 4 × 4)
    this.cnx = Math.ceil(nx / COARSE); this.cnz = Math.ceil(nz / COARSE);
    const cg = (this.cg = new Uint8Array(this.cnx * this.cnz * 2));
    for (let j = 0; j < nz; j++) {
      const cj = (j / COARSE) | 0;
      for (let i = 0; i < nx; i++) {
        const k = (j * nx + i) * 2, ck = (cj * this.cnx + ((i / COARSE) | 0)) * 2;
        if (rg[k] > cg[ck]) cg[ck] = rg[k];
        if (rg[k + 1] > cg[ck + 1]) cg[ck + 1] = rg[k + 1];
      }
    }
    this.fineTex = this.tex(rg, nx, nz);
    this.coarseTex = this.tex(cg, this.cnx, this.cnz);
  }
  tex(data, w, h) {
    const t = new THREE.DataTexture(data, w, h, THREE.RGFormat, THREE.UnsignedByteType);
    t.minFilter = t.magFilter = THREE.NearestFilter;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    return t;
  }
  building(x, z) {
    const i = Math.floor((x - this.x0) / CELL), j = Math.floor((z - this.z0) / CELL);
    if (i < 0 || j < 0 || i >= this.nx || j >= this.nz) return 0;
    return this.rg[(j * this.nx + i) * 2] * QB;
  }
  // the tallest roof within r metres (where an operator would put its antennas)
  roofAround(x, z, r) {
    let m = 0;
    const rc = Math.ceil(r / CELL);
    const ci = Math.floor((x - this.x0) / CELL), cj = Math.floor((z - this.z0) / CELL);
    for (let j = cj - rc; j <= cj + rc; j++) for (let i = ci - rc; i <= ci + rc; i++) {
      if (i < 0 || j < 0 || i >= this.nx || j >= this.nz || (i - ci) ** 2 + (j - cj) ** 2 > rc * rc) continue;
      m = Math.max(m, this.rg[(j * this.nx + i) * 2] * QB);
    }
    return m;
  }
}

// ---------------------------------------------------------------- the GPU pass
const VERT = /* glsl */ `
in vec3 position;
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const FRAG = /* glsl */ `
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

void main() {
  vec2 p1 = uGrid.xy + gl_FragCoord.xy * uGrid.z;   // this cell's centre
  float g1 = ground(p1);
  bool indoor = clutFine(p1).x > 2.0;                 // a building stands here: the receiver is inside it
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
    // maxima for Bullington over the terrain (T) and over terrain + buildings (A), sums for the smooth surface
    vec2 dir = -dv / D;
    float hts = h1, hrs = h0, gs = C.w;
    float s = 0.0, dIn = 0.0, dveg = 0.0;
    bool inside = indoor;
    float StT = -1e9, SrT = -1e9, vT = -1e9, StA = -1e9, SrA = -1e9, vA = -1e9;
    float hobs = -1e9, aobt = -1e9, aobr = -1e9;
    float v1 = 0.0, v2 = 0.0, pd = 0.0, ph = g1, Dk = D * 0.001; // smooth-surface fit (eq. 58-59), d in km
    for (int i = 0; i < NS; i++) {
      float stp = stepAt(s, D, i);
      s += stp;
      if (s >= D - 2.0) break;
      vec2 q = p1 + dir * s;
      float st = D - s;
      float g = ground(q);
      vec2 c = stp > 7.5 ? clutCoarse(q) : clutFine(q);
      float bld = c.x * uBld;
      // the receiver's own building: the signal enters through the wall, it is not diffracted over the roof
      if (inside) { if (bld > 2.0 && s < 25.0) { dIn = s; bld = 0.0; } else inside = false; }
      float L = hts + dh * s / D;                       // height of the direct ray here
      float bul = s * st / (2.0 * AE);                  // Earth bulge (500 Ce di (d - di), in m)
      float top = g + bld;
      // through tree crowns (from 30% of the tree's height to its top, above any roof), with 1 m soft edges so
      // that a ray grazing a crown changes the loss smoothly
      if (c.y > 0.5) dveg += stp * clamp(L - max(top, g + 0.3 * c.y), 0.0, 1.0) * clamp(g + c.y - L, 0.0, 1.0);
      float f = sqrt(2.0 * D / (uLambda * s * st));
      float line = (hts * st + hrs * s) / D;
      float gT = g + bul, gA = top + bul;
      StT = max(StT, (gT - hts) / s); SrT = max(SrT, (gT - hrs) / st); vT = max(vT, (gT - line) * f);
      StA = max(StA, (gA - hts) / s); SrA = max(SrA, (gA - hrs) / st); vA = max(vA, (gA - line) * f);
      float hob = g - line;                             // flat-Earth obstruction (eq. 61)
      hobs = max(hobs, hob); aobt = max(aobt, hob / s); aobr = max(aobr, hob / st);
      float dk = s * 0.001;
      v1 += (dk - pd) * (g + ph);
      v2 += (dk - pd) * (g * (2.0 * dk + pd) + ph * (dk + 2.0 * pd));
      pd = dk; ph = g;
    }
    // the last segment of the fit, to the ground under the antenna
    v1 += (Dk - pd) * (gs + ph);
    v2 += (Dk - pd) * (gs * (2.0 * Dk + pd) + ph * (Dk + 2.0 * pd));
    // ---- terrain: P.526 §4.5.2, the complete method
    float Lba = bullington(StT, SrT, vT, hts, hrs, D);
    float hstp = (2.0 * v1 * Dk - v2) / (Dk * Dk), hsrp = (v2 - v1 * Dk) / (Dk * Dk);       // eq. 60
    if (hobs > 0.0) { float gt = aobt / (aobt + aobr); hstp -= hobs * gt; hsrp -= hobs * (1.0 - gt); } // eq. 62
    float htsP = hts - min(hstp, g1), hrsP = hrs - min(hsrp, gs);                              // eq. 63-64
    float Lsph = sphericalEarth(D, htsP, hrsP);
    float Lt = Lba;
    if (Lsph > 0.0) {
      // Bullington over the smooth surface (profile heights zero) with the modified terminal heights
      float Stz = -1e9, Srz = -1e9, vz = -1e9, s2 = 0.0;
      for (int i = 0; i < NS; i++) {
        s2 += stepAt(s2, D, i);
        if (s2 >= D - 2.0) break;
        float st = D - s2, bul = s2 * st / (2.0 * AE);
        Stz = max(Stz, (bul - htsP) / s2); Srz = max(Srz, (bul - hrsP) / st);
        vz = max(vz, (bul - (htsP * st + hrsP * s2) / D) * sqrt(2.0 * D / (uLambda * s2 * st)));
      }
      Lt = Lba + max(Lsph - bullington(Stz, Srz, vz, htsP, hrsP, D), 0.0);                   // eq. 66
    }
    // ---- buildings: what Bullington over terrain + buildings adds, against the scattered and reflected
    // energy of an urban street (3GPP TR 38.901 UMa NLoS above free space); the two add as powers
    float Eb = uBld > 0.5 ? max(bullington(StA, SrA, vA, hts, hrs, D) - Lba, 0.0) : 0.0;
    float fg = uFreqMHz * 0.001, hBS = clamp(h0 - gs, 10.0, 150.0);
    float d2 = sqrt(max(d3 * d3 - (hBS - uRxH) * (hBS - uRxH), 1.0));
    float dbp = 4.0 * (hBS - 1.0) * (uRxH - 1.0) * fg * 1e9 / 299792458.0;
    float plL = d2 <= dbp ? 28.0 + 22.0 * lg(d3) + 20.0 * lg(fg) : 28.0 + 40.0 * lg(d3) + 20.0 * lg(fg) - 9.0 * lg(dbp * dbp + (hBS - uRxH) * (hBS - uRxH));
    float plN = max(plL, 13.54 + 39.08 * lg(d3) + 20.0 * lg(fg) - 0.6 * (uRxH - 1.5));
    float Es = max(plN - fspl + uScatter, 0.0);
    float Eu = -10.0 * lg(pow(10.0, -0.1 * Eb) + pow(10.0, -0.1 * Es));
    // foliage (Weissberger) for the length of the ray inside tree crowns
    float dvg = min(dveg, 400.0);
    float Lveg = dvg < 14.0 ? 0.45 * pow(fg, 0.284) * dvg : 1.33 * pow(fg, 0.284) * pow(dvg, 0.588);
    float pl = fspl + Lt + Eu + Lveg + (indoor ? uBel + 0.5 * min(dIn, 25.0) : 0.0);
    float rsrp = eirp - pl + uCalA + uCalB * lg(d3);
    float S = pow(10.0, 0.1 * rsrp);
    total += ld * S; totalU += S;
    if (rsrp > best) {
      fourth = third; third = second; second = best; secondId = bestId; best = rsrp; bestId = float(sid); ldBest = ld;
      bT = Lt; bU = Eu; bV = Lveg;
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
// the model's free parameters, calibrated against the measured cell centres (docs/coverage-simulation.md)
export const MODEL = {
  // antenna height above ground (m): rooftop + hRoof, kept between hMin and hMax; no tall roof: a tower
  hMin: 20, hMax: 35, hRoof: 4, hTower: 25, hSingle: 12,
  tiltBeam: 0.5, // × vertical beamwidth added to the geometric tilt
  edge: 0.6, // cell edge as a share of the distance to the next site
  buildings: 1, // 1: diffraction over buildings; 0: terrain only (+ scattering level)
  scatter: 0, // dB added to the 3GPP UMa NLoS level: the standard's median (the geometry check cannot tell −6 … +3 dB apart)
  prune: 30,
  // the antenna pattern as expected under the uncertainty of the estimates (azimuth ±~25°, tilt ±~3°):
  // wider and softer than a real panel's (calibrated)
  bwH: 90, ftb: 25, bwVScale: 1.6, slaV: 15,
  single: -12, // dB for cells seen alone (direction unknown, modelled as omni at their measured centre; calibrated)
};
// corrections fitted to drive-test measurements per operator and band (src/rf/measure.js): RSRP += a + b·log10(d)
export const CALIBRATION = new Map(); // `${op}:${band}` → { a, b, rmse, n }

export class Coverage {
  constructor(renderer, world, cells) {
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
    this.key = null; this.tileState = null; this.params = null;
  }

  // per operator site lists, used for neighbour distances
  sitesOf(op) {
    return this.cells.sites.map((s, i) => ({ i, x: s[0], z: s[1], op: s[2], s0: s[4], ns: s[5] })).filter((s) => s.op === op);
  }

  // the antennas of one operator on one band: position, height, direction, tilt, power
  sectors(op, bandKey, { only5g = true, site = null } = {}) {
    const band = BANDS[bandKey];
    const sites = this.sitesOf(op);
    const out = [];
    for (const s of sites) {
      if (site !== null && s.i !== site) continue;
      let nn = Infinity;
      for (const t of sites) if (t !== s) nn = Math.min(nn, Math.hypot(t.x - s.x, t.z - s.z));
      const secs = this.cells.sectors.slice(s.s0, s.s0 + s.ns);
      if (band.nr && only5g && !secs.some((t) => t[4] > 0)) continue; // 5G only where 5G cells were seen
      const ground = this.demAt(s.x, s.z); // the same elevation the GPU profiles use
      const roof = Math.min(60, this.surface.roofAround(s.x, s.z, 45));
      const single = s.ns === 1;
      // on the tallest roof around (+4 m pole), else a 25 m tower; lone cells: a 12 m pole
      const M = MODEL;
      const hAg = single ? Math.min(M.hMax, Math.max(M.hSingle, roof + M.hRoof))
        : roof >= 6 ? Math.min(M.hMax, Math.max(M.hMin, roof + M.hRoof)) : Math.max(M.hMin, M.hTower);
      // tilt: aim the beam's upper half at the cell edge (~0.6 × the distance to the next site)
      const rEdge = Math.min(1500, Math.max(150, MODEL.edge * (Number.isFinite(nn) ? nn : 1500)));
      const geomTilt = (Math.atan((hAg - 1.5) / rEdge) * 180) / Math.PI;
      secs.forEach((t, k) => {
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
  async load() {
    const base = import.meta.env.BASE_URL + 'data/';
    const bin = (f) => fetch(base + f).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null);
    const [dem, dsm, meta, useBuf] = await Promise.all([
      readGreyPng(base + 'dem5.png').catch(() => null),
      readGreyPng(base + 'plateau-dsm.png').catch(() => null),
      fetch(base + 'plateau-meta.json').then((r) => (r.ok ? r.json() : null)).catch(() => null),
      bin('plateau-use.bin'),
    ]);
    this.surface = new Surface(this.world, dsm);
    // floor area by use (traffic model): four layers on a 50 m grid
    const U = meta?.use;
    if (U?.layers?.length === 4 && useBuf?.byteLength === U.nx * U.nz * 16) {
      const all = new Float32Array(useBuf), n = U.nx * U.nz;
      this.use = { nx: U.nx, nz: U.nz, cell: U.cell, layers: [0, 1, 2, 3].map((L) => all.subarray(L * n, (L + 1) * n)) };
    } else this.use = null;
    if (dem) {
      const half = new Uint16Array(dem.data.length);
      for (let i = 0; i < half.length; i++) half[i] = THREE.DataUtils.toHalfFloat(dem.data[i] * 0.1);
      this.demTex = new THREE.DataTexture(half, dem.w, dem.h, THREE.RedFormat, THREE.HalfFloatType);
      this.demGeo = { x0: this.map.x0, z0: this.map.z0, cell: (this.map.x1 - this.map.x0) / dem.w, nx: dem.w, nz: dem.h, off: 0 };
    } else {
      const T = this.terrain, half = new Uint16Array(T.H.length);
      for (let i = 0; i < T.H.length; i++) half[i] = THREE.DataUtils.toHalfFloat(T.H[i]);
      this.demTex = new THREE.DataTexture(half, T.nx, T.nz, THREE.RedFormat, THREE.HalfFloatType);
      this.demGeo = { x0: T.x0, z0: T.z0, cell: T.cell, nx: T.nx, nz: T.nz, off: 0.5 };
    }
    this.demTex.minFilter = this.demTex.magFilter = THREE.LinearFilter;
    this.demTex.generateMipmaps = false;
    this.demTex.needsUpdate = true;
    // the same values on the CPU (rounded to half floats as the GPU sees them), for single paths
    const H16 = this.demTex.image.data;
    this.demF = new Float32Array(H16.length);
    for (let i = 0; i < H16.length; i++) this.demF[i] = THREE.DataUtils.fromHalfFloat(H16[i]);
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
  // hour, site (one site alone), view ({x0, z0, x1, z1, cx, cz}: the tiles to compute first), area ('all')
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
    return JSON.stringify([p.op, p.band, p.bel, p.only5g, p.site, p.load === 'time' ? `t${p.hour}` : 'u', cal ? [cal.a, cal.b] : 0, MODEL]);
  }
  // the fields that make up a run, moved in and out of the cache
  static RUN = ['key', 'params', 'secs', 'index', 'gpuTex', 'pixels', 'aux', 'tileState', 'loads', 'demand', 'peakHour', 'summary', 'ms', 'bel', 'cal', 'pass', 'requested'];
  get computing() { return this.state === 'running'; }
  stash() {
    if (!this.key || !this.tileState) return;
    // queued tiles go back to "not computed" (tiles in flight still land in this run's arrays)
    for (let t = 0; t < this.tileState.length; t++) if (this.tileState[t] === 1) this.tileState[t] = 0;
    if (this.state === 'running' && this.t0) this.ms += performance.now() - this.t0;
    const entry = {};
    for (const k of Coverage.RUN) entry[k] = this[k];
    this.cache.delete(this.key);
    this.cache.set(this.key, entry);
    // keep the three most recent (each holds two full-map float arrays, ~57 MB)
    while (this.cache.size > 3) { const [k, old] = this.cache.entries().next().value; this.cache.delete(k); this.spare = [old.pixels, old.aux]; }
    this.key = null;
  }

  // load: a share (0-1) busy in every cell, or 'time' for the traffic model at `hour`
  begin({ op, band: bandKey, bel = 'low', only5g = true, load = 0.5, hour = 22, rxH = 1.5, site = null, view = null, area = null }) {
    const t0 = performance.now();
    const band = BANDS[bandKey];
    if (site !== null) load = 0; // alone: no interference, the antennas' own reach
    if (load === 'time' && !this.use) throw new Error('The traffic model needs the PLATEAU floor-area data (public/data/plateau-use.bin).');
    const params = { op, band: bandKey, bel, only5g: site === null && only5g, load, hour, rxH, site };
    const key = this.keyOf(params);
    if (key !== this.key) {
      this.stash();
      this.queue = [];
      const hit = this.cache.get(key);
      if (hit) { this.cache.delete(key); for (const k of Coverage.RUN) this[k] = hit[k]; this.restored = true; }
      else this.fresh(params, key);
      this.state = 'idle'; // until tiles are asked for
    } else this.restored = false;
    this.params = { ...this.params, load, hour }; // a uniform load can change without recomputing
    SIM.uSimHideWorst.value = site !== null ? 1 : 0; // outside one site's reach is not "no service"
    this.bindRun();
    if (this.restored) this.upload();
    // what to compute: one site's reach, the whole map (traffic model, or asked), or the view
    if (site !== null) {
      const s0 = this.secs[0], reach = Math.max(...this.secs.map((t) => t.radius));
      this.requestTiles((x0, z0, x1, z1) => Math.hypot(Math.max(x0, Math.min(s0.x, x1)) - s0.x, Math.max(z0, Math.min(s0.z, z1)) - s0.z) <= reach, s0.x, s0.z);
    } else if (load === 'time' || area === 'all') this.requestAll(view);
    else if (view) this.requestView(view);
    this.prepMs = performance.now() - t0;
    this.settle();
    SIM.uSimOn.value = 1;
    return { sectors: this.secs.length, prepMs: this.prepMs };
  }

  // a new run: antennas, the candidate index, the GPU tables, empty results
  fresh(params, key) {
    const { op, band: bandKey, bel, only5g, site } = params, band = BANDS[bandKey];
    const secs = this.sectors(op, bandKey, { only5g, site });
    if (!secs.length) throw new Error(site !== null ? 'This site has no antennas to simulate.' : 'No sites of this operator on this band.');
    // sector table: three RGBA texels per sector
    const st = new Float32Array(3 * 4 * secs.length);
    secs.forEach((s, i) => st.set([s.x, s.z, s.hAbs, s.az, (s.tilt * Math.PI) / 180, s.gain, s.pRE, s.radius, s.bwH, s.bwV, s.site, s.ground], i * 12));
    const tSec = new THREE.DataTexture(st, 3, secs.length, THREE.RGBAFormat, THREE.FloatType);
    // candidate index: for every 400 m square, the antennas with the highest best-case signal anywhere in it
    // (free space to the square's nearest point, the horizontal pattern towards it relaxed by its angular width,
    // the beam's full vertical gain), strongest first; nearest-first lists miss strong antennas farther away
    const nxI = Math.ceil((this.map.x1 - this.map.x0) / IDX), nzI = Math.ceil((this.map.z1 - this.map.z0) / IDX);
    const idx = new Float32Array(nxI * nzI * 2), list = [], half = IDX * 0.7072;
    for (let j = 0; j < nzI; j++) {
      for (let i = 0; i < nxI; i++) {
        const cx = this.map.x0 + (i + 0.5) * IDX, cz = this.map.z0 + (j + 0.5) * IDX;
        const near = [];
        secs.forEach((s, k) => {
          const dc = Math.hypot(s.x - cx, s.z - cz);
          if (dc > s.radius + half) return;
          let aH = 0;
          if (!s.omni && dc > half) {
            const brg = Math.atan2(cx - s.x, -(cz - s.z));
            const phi = Math.abs(((((brg - s.az + 3 * Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI) * (180 / Math.PI);
            const off = Math.max(0, phi - (Math.atan2(half, dc) * 180) / Math.PI);
            aH = -Math.min(12 * (off / s.bwH) ** 2, MODEL.ftb);
          }
          const d0 = Math.max(10, dc - half), eirp = s.pRE + s.gain + aH;
          near.push([eirp - fsplDb(d0, band.f), 0, k, dc]); // [best case in free space, -, antenna, distance]
        });
        // candidates: the nearest (an antenna facing away can still win where the rest is blocked), then the best
        // free-space signals (far antennas that may see the spot), and every lone cell within 2.5 km: modelled as
        // weak omni antennas, they rank low on paper but win where the strong directional ones are blocked
        const keep = [], seen = new Set();
        const add = (q) => { if (!seen.has(q[2])) { seen.add(q[2]); keep.push(q); } };
        near.slice().sort((a, b) => a[3] - b[3]).slice(0, NEAREST).forEach(add);
        for (const q of near.slice().sort((a, b) => b[0] - a[0])) { if (keep.length >= MAXC) break; add(q); }
        for (const q of near) if (secs[q[2]].omni && q[3] < 2500 + half) add(q);
        keep.sort((a, b) => b[0] - a[0]); // traced strongest first
        idx.set([list.length, keep.length], (j * nxI + i) * 2);
        for (const q of keep) list.push(q[2]);
      }
    }
    const lw = 1024, lh = Math.max(1, Math.ceil(list.length / lw));
    const ld = new Float32Array(lw * lh);
    ld.set(list);
    const tIdx = new THREE.DataTexture(idx, nxI, nzI, THREE.RGFormat, THREE.FloatType);
    const tList = new THREE.DataTexture(ld, lw, lh, THREE.RedFormat, THREE.FloatType);
    for (const t of [tSec, tIdx, tList]) { t.needsUpdate = true; t.generateMipmaps = false; t.minFilter = t.magFilter = THREE.NearestFilter; }
    // results: reuse the arrays of a run that left the cache, cleared to "not computed"
    const n = this.W * this.H * 4;
    const [px, ax] = this.spare && this.spare[0].length === n ? this.spare : [new Float32Array(n), new Float32Array(n)];
    this.spare = null;
    for (let k = 0; k < n; k += 4) { px[k] = -999; px[k + 1] = 0; px[k + 2] = -999; px[k + 3] = -999; ax[k] = -999; ax[k + 1] = 0; ax[k + 2] = 0; ax[k + 3] = 0; }
    Object.assign(this, {
      key, params, secs, index: { idx, list, nxI, nzI, cell: IDX, max: MAXC }, gpuTex: { tSec, tIdx, tList },
      pixels: px, aux: ax, tileState: new Uint8Array(this.grid.length), loads: null, demand: null, peakHour: null,
      summary: null, ms: 0, bel: buildingEntryLoss(band.f / 1000, bel), cal: CALIBRATION.get(`${op}:${bandKey}`) || { a: 0, b: 0 }, pass: 1, requested: 0,
    });
    this.queue = [];
    this.clearTarget = true;
  }

  // the run's tables and parameters on the GPU and in the display
  bindRun() {
    const band = BANDS[this.params.band], S = this.surface, G = this.demGeo, I = this.index, { op } = this.params;
    const uniforms = {
      tDem: { value: this.demTex }, tClut: { value: S.fineTex }, tClutC: { value: S.coarseTex },
      tSec: { value: this.gpuTex.tSec }, tIdx: { value: this.gpuTex.tIdx }, tList: { value: this.gpuTex.tList },
      uDem: { value: new THREE.Vector4(G.x0, G.z0, G.cell, G.off) }, uDemN: { value: new THREE.Vector2(G.nx, G.nz) },
      uClut: { value: new THREE.Vector4(S.x0, S.z0, CELL, CELL * COARSE) },
      uClutN: { value: new THREE.Vector2(S.nx, S.nz) }, uClutCN: { value: new THREE.Vector2(S.cnx, S.cnz) },
      uIdx: { value: new THREE.Vector4(this.map.x0, this.map.z0, IDX, 0) }, uIdxN: { value: new THREE.Vector2(I.nxI, I.nzI) },
      uGrid: { value: new THREE.Vector4(this.map.x0, this.map.z0, GRID, 0) },
      uFreqMHz: { value: band.f }, uLambda: { value: 299.792458 / band.f }, uRxH: { value: this.params.rxH },
      uBel: { value: this.bel }, uBody: { value: 0 }, uScatter: { value: MODEL.scatter }, uPrune: { value: MODEL.prune }, uBld: { value: MODEL.buildings }, uFtb: { value: MODEL.ftb }, uSlaV: { value: MODEL.slaV },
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
  // the first pass's SINR, neighbours half loaded)
  measureDemand() {
    const px = this.pixels, N = SIM.uSimNoise.value;
    const se = (k) => {
      const r = px[k];
      if (r < -122) return 0;
      const s = 10 ** (r / 10), t = 10 ** (px[k + 2] / 10), sinr = s / (Math.max(t - s, 0) * 0.5 + N);
      return sinr < 0.25 ? 0 : Math.min(0.75 * Math.log2(1 + sinr), 7.41);
    };
    this.demand = sectorDemand(this, px, se);
  }

  // a few tiles per frame, more while frames stay fast; each finished tile is read back without stalling
  step(dt) {
    if (this.state !== 'running' || this.loading || !this.queue.length) return false;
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
    const [x, y, w, h] = this.grid[t], px = this.pixels, ax = this.aux, ts = this.tileState, W = this.W;
    const a = new Float32Array(w * h * 4), b = new Float32Array(w * h * 4);
    this.pending = (this.pending || 0) + 1;
    Promise.all([
      this.renderer.readRenderTargetPixelsAsync(this.rt, x, y, w, h, a, undefined, 0),
      this.renderer.readRenderTargetPixelsAsync(this.rt, x, y, w, h, b, undefined, 1),
    ]).then(() => {
      for (let j = 0; j < h; j++) { px.set(a.subarray(j * w * 4, (j + 1) * w * 4), ((y + j) * W + x) * 4); ax.set(b.subarray(j * w * 4, (j + 1) * w * 4), ((y + j) * W + x) * 4); }
      ts[t] = 3;
    }, () => { ts[t] = 0; }).finally(() => { this.pending--; if (ts === this.tileState) this.settle(); });
  }
  // when nothing is queued or in flight: the traffic model's second pass, or the run is done
  settle() {
    if (this.queue.length || this.pending || this.loading || !this.tileState) return;
    if (this.params.load === 'time' && this.pass === 1) {
      // the traffic model: who serves whom is known now; loads at the hour, then the interference again
      this.measureDemand();
      this.applyTraffic();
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

  // ---------------------------------------------------------------- what the simulation says
  // statistics over the cells computed so far (the CPU arrays are filled tile by tile)
  analyse() {
    const { W, H } = this, px = this.pixels;
    const S = this.surface, load = SIM.uSimLoad.value, N = SIM.uSimNoise.value;
    const out = { outdoor: new Array(6).fill(0), indoor: new Array(6).fill(0), sinrOut: [], area: 0 };
    const edges = [-80, -90, -100, -110, -120];
    for (let j = 0; j < H; j += 1) {
      for (let i = 0; i < W; i += 1) {
        const k = (j * W + i) * 4, r = px[k];
        if (r < -900) continue;
        const x = this.map.x0 + (i + 0.5) * GRID, z = this.map.z0 + (j + 0.5) * GRID;
        const inside = S.building(x, z) > 2;
        // street level counts only in the built-up city (a building within ~20 m), not on wooded hills
        if (!inside && !(S.building(x + 20, z) > 2 || S.building(x - 20, z) > 2 || S.building(x, z + 20) > 2 || S.building(x, z - 20) > 2)) continue;
        let c = 0;
        while (c < 5 && r < edges[c]) c++;
        (inside ? out.indoor : out.outdoor)[c]++;
        if (!inside && (j % 3 === 0) && (i % 3 === 0)) {
          const s = 10 ** (r / 10), t = 10 ** (px[k + 2] / 10);
          out.sinrOut.push(10 * Math.log10(s / (Math.max(t - s, 0) * load + N)));
        }
      }
    }
    out.sinrOut.sort((a, b) => a - b);
    out.sinrMedian = out.sinrOut.length ? out.sinrOut[out.sinrOut.length >> 1] : null;
    delete out.sinrOut;
    // consistency with the measurements: is a measured cell centre served by that cell (or its site)? A
    // measured centre averages many reports over an area, so the area's dominant server is compared too
    const local = new Map(this.secs.map((s, i) => [s.global, i]));
    let n = 0, same = 0, top2 = 0, site = 0, areaSite = 0, nearest = 0;
    const sites = this.sitesOf(this.params.op);
    const R = 4; // ±40 m
    for (const [x, z, g] of this.cells.observed) {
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
      const votes = new Map();
      for (let dj = -R; dj <= R; dj++) for (let di = -R; di <= R; di++) {
        const kk = ((j + dj) * W + i + di) * 4;
        if (px[kk] < -900) continue;
        const st = this.secs[px[kk + 1] % 4096]?.site;
        votes.set(st, (votes.get(st) || 0) + 1);
      }
      let top = null, tv = -1;
      for (const [st, v] of votes) if (v > tv) { tv = v; top = st; }
      if (top === this.secs[li].site) areaSite++;
      // the plain guess to beat: the nearest site serves
      let ns = null, nd = Infinity;
      for (const q of sites) { const d = (q.x - x) ** 2 + (q.z - z) ** 2; if (d < nd) { nd = d; ns = q.i; } }
      if (ns === this.secs[li].site) nearest++;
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

  // one site alone: per antenna, the area it serves above −110 dBm, its reach, and what shadows it
  siteStats() {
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
