// Terraced terrain: the DEM cut into stacked contour "boards", like a site model made of layered card.
//
// Every DEM cell is split into two triangles. Inside a triangle the elevation is linear, so the part of it
// lying in one elevation band is a convex polygon, and each contour is a straight segment. Bands become
// flat polygons at their layer height; contours become vertical walls one layer tall. Cells lying entirely
// inside one band are merged into large rectangles first. Edge points are always interpolated from the
// lower-indexed vertex so neighbouring triangles produce bit-identical seams.
//
// The alternative look (Terrain: Smooth) draws the same data as a continuous heightfield on the same split
// (src/world/smoothterrain.js); with `smooth` set, surfaceY / footprintY place things on that surface.

import * as THREE from 'three';
import { useShared } from '../render/shared.js';
import { useSim, SIM_GLSL } from '../rf/display.js';
import { buildSmoothGeometry, buildSmoothSides } from './smoothterrain.js';

class Grow {
  constructor(n, T) { this.a = new T(n); this.n = 0; }
  ensure(k) { if (this.n + k > this.a.length) { const b = new this.a.constructor(Math.max(this.a.length * 2, this.n + k)); b.set(this.a); this.a = b; } }
  view() { return this.a.subarray(0, this.n); }
}
const FU = [-1, 1, 1, -1], FV = [-1, -1, 1, 1]; // a footprint's corners in order, (u, v) in half sizes

export class Terrain {
  constructor(dem, meta, { step = 10, exag = 1.5, smooth = false } = {}) {
    this.H = dem; // Float32Array, metres
    this.nx = meta.dem.nx; this.nz = meta.dem.nz; this.cell = meta.dem.cell;
    this.x0 = meta.map.x0; this.z0 = meta.map.z0; this.x1 = meta.map.x1; this.z1 = meta.map.z1;
    this.step = step; this.exag = exag;
    let lo = Infinity, hi = -Infinity;
    for (const v of dem) { if (v < lo) lo = v; if (v > hi) hi = v; }
    this.hMin = lo; this.hMax = hi;
    this.hBase = Math.floor(lo / step) * step;
    this.layerH = step * exag;
    this.smooth = smooth; // the drawn ground is the continuous surface, not the boards
  }
  setSmooth(on) { this.smooth = !!on; }
  band(h) { return Math.floor((h - this.hBase) / this.step); }
  level(k) { return this.hBase + k * this.step; }
  Y(k) { return (k + 1) * this.layerH; }
  heightAt(x, z) {
    const { nx, nz, cell, H } = this;
    const fx = Math.min(Math.max((x - this.x0) / cell, 0), nx - 1.0001);
    const fz = Math.min(Math.max((z - this.z0) / cell, 0), nz - 1.0001);
    const i = Math.floor(fx), j = Math.floor(fz), tx = fx - i, tz = fz - j, k = j * nx + i;
    return (H[k] * (1 - tx) + H[k + 1] * tx) * (1 - tz) + (H[k + nx] * (1 - tx) + H[k + nx + 1] * tx) * tz;
  }
  // The cell's triangle under (x, z) on the meshes' own split (diagonal v00–v11; tx ≥ tz: v00, v10, v11),
  // interpolated linearly like the GPU does: data metres, or (toY) the smooth surface's drawn y. heightAt is
  // bilinear and can differ from the drawn triangles by a few metres.
  meshLerp(x, z, toY) { return this.gridLerp((x - this.x0) / this.cell, (z - this.z0) / this.cell, toY); }
  // the same at (gx, gz) in grid units (cells from the grid's origin)
  gridLerp(gx, gz, toY) {
    const { nx, nz, H } = this;
    const fx = Math.min(Math.max(gx, 0), nx - 1.0001);
    const fz = Math.min(Math.max(gz, 0), nz - 1.0001);
    const i = Math.floor(fx), j = Math.floor(fz), tx = fx - i, tz = fz - j, k = j * nx + i;
    let a = H[k], b = tx >= tz ? H[k + 1] : H[k + nx], c = H[k + nx + 1];
    if (toY) { a = this.smoothY(a); b = this.smoothY(b); c = this.smoothY(c); }
    return tx >= tz ? a + tx * (b - a) + tz * (c - b) : a + tz * (b - a) + tx * (c - b);
  }
  meshHeightAt(x, z) { return this.meshLerp(x, z, false); }
  // y of the continuous surface for a data height (same exaggeration as the boards)
  smoothY(h) { return (h - this.hBase) * this.exag; }
  smoothSurfaceY(x, z) { return this.meshLerp(x, z, true); }
  // height of the board surface at (x, z)
  terraceY(x, z) { return this.Y(this.band(this.heightAt(x, z))); }
  // height of the drawn ground at (x, z)
  surfaceY(x, z) { return this.smooth ? this.smoothSurfaceY(x, z) : this.terraceY(x, z); }
  // highest y of the drawn ground
  topY() { return this.smooth ? this.smoothY(this.hMax) : this.Y(this.band(this.hMax)); }
  // band at the centre and the lowest band under a footprint (for skirts under buildings on contour lines)
  footprintY(x, z, hw, hd, a) {
    if (this.smooth) return this.smoothFootprint(x, z, hw, hd, a);
    const c = Math.cos(a), s = Math.sin(a);
    let kmin = Infinity;
    for (const [u, v] of [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]]) {
      const k = this.band(this.heightAt(x + u * c - v * s, z + u * s + v * c));
      if (k < kmin) kmin = k;
    }
    const kc = this.band(this.heightAt(x, z));
    return { y: this.Y(kc), skirt: this.Y(kc) - this.Y(Math.min(kmin, kc)) };
  }
  // on the smooth surface: the centre's y, and how far the ground drops below it anywhere under the footprint.
  // The surface is linear on each triangle, so its lowest point under the rectangle is a corner of the pieces the
  // triangles cut it into: a corner of the rectangle, a grid vertex inside it, or a crossing of its edges with the
  // grid lines or the cell diagonals. Visiting all of them is exact (a sampled grid left gaps under some downhill
  // edges), and for a house it is about as many points as a 3 × 3 grid. Worked in grid units.
  smoothFootprint(x, z, hw, hd, a) {
    const { cell } = this, c = Math.cos(a), s = Math.sin(a), y = this.smoothSurfaceY(x, z);
    const gx = (x - this.x0) / cell, gz = (z - this.z0) / cell, hu = hw / cell, hv = hd / cell;
    let lo = y, xa = Infinity, xb = -Infinity, za = Infinity, zb = -Infinity, g;
    for (let k = 0; k < 4; k++) {
      const n = (k + 1) & 3, ua = FU[k] * hu, va = FV[k] * hv, ub = FU[n] * hu, vb = FV[n] * hv;
      const ax = gx + ua * c - va * s, az = gz + ua * s + va * c, dx = gx + ub * c - vb * s - ax, dz = gz + ub * s + vb * c - az;
      if ((g = this.gridLerp(ax, az, true)) < lo) lo = g;
      if (ax < xa) xa = ax; if (ax > xb) xb = ax; if (az < za) za = az; if (az > zb) zb = az;
      // where the edge a → a + (dx, dz) crosses x = i, z = j and the diagonals x − z = i − j
      if (dx !== 0) for (let L = Math.ceil(Math.min(ax, ax + dx)), e = Math.floor(Math.max(ax, ax + dx)); L <= e; L++) {
        if ((g = this.gridLerp(L, az + ((L - ax) / dx) * dz, true)) < lo) lo = g;
      }
      if (dz !== 0) for (let L = Math.ceil(Math.min(az, az + dz)), e = Math.floor(Math.max(az, az + dz)); L <= e; L++) {
        if ((g = this.gridLerp(ax + ((L - az) / dz) * dx, L, true)) < lo) lo = g;
      }
      const da = ax - az, dd = dx - dz;
      if (dd !== 0) for (let L = Math.ceil(Math.min(da, da + dd)), e = Math.floor(Math.max(da, da + dd)); L <= e; L++) {
        const q = (L - da) / dd;
        if ((g = this.gridLerp(ax + q * dx, az + q * dz, true)) < lo) lo = g;
      }
    }
    for (let j = Math.ceil(za), je = Math.floor(zb); j <= je; j++) for (let i = Math.ceil(xa), ie = Math.floor(xb); i <= ie; i++) {
      const dx = i - gx, dz = j - gz;
      if (Math.abs(dx * c + dz * s) > hu || Math.abs(dz * c - dx * s) > hv) continue; // (outside the rectangle)
      if ((g = this.gridLerp(i, j, true)) < lo) lo = g;
    }
    return { y, skirt: y - lo };
  }

  buildSmoothGeometry() { return buildSmoothGeometry(this); }
  buildSmoothSides() { return buildSmoothSides(this); }

  buildGeometry() {
    const { nx, nz, cell, H, x0, z0 } = this;
    const pos = new Grow(1 << 21, Float32Array);
    const idx = new Grow(1 << 21, Uint32Array);
    const kv = new Int32Array(nx * nz);
    for (let i = 0; i < kv.length; i++) kv[i] = this.band(H[i]);
    const X = (v) => x0 + (v % nx) * cell, Z = (v) => z0 + Math.floor(v / nx) * cell;
    let nv = 0;
    const vert = (x, y, z) => { pos.ensure(3); pos.a[pos.n++] = x; pos.a[pos.n++] = y; pos.a[pos.n++] = z; return nv++; };
    const tri = (a, b, c) => { idx.ensure(3); idx.a[idx.n++] = a; idx.a[idx.n++] = b; idx.a[idx.n++] = c; };

    // 1. merge cells that lie inside a single band into rectangles
    const ncx = nx - 1, ncz = nz - 1;
    const used = new Uint8Array(ncx * ncz);
    const uni = new Int32Array(ncx * ncz);
    for (let j = 0; j < ncz; j++) for (let i = 0; i < ncx; i++) {
      const v = j * nx + i, k = kv[v];
      uni[j * ncx + i] = kv[v + 1] === k && kv[v + nx] === k && kv[v + nx + 1] === k ? k : -1e9;
    }
    let quads = 0;
    for (let j = 0; j < ncz; j++) for (let i = 0; i < ncx; i++) {
      const c = j * ncx + i;
      if (used[c] || uni[c] === -1e9) continue;
      const k = uni[c];
      let w = 1;
      while (i + w < ncx && !used[c + w] && uni[c + w] === k) w++;
      let h = 1;
      outer: while (j + h < ncz) {
        const r = (j + h) * ncx + i;
        for (let t = 0; t < w; t++) if (used[r + t] || uni[r + t] !== k) break outer;
        h++;
      }
      for (let jj = 0; jj < h; jj++) used.fill(1, (j + jj) * ncx + i, (j + jj) * ncx + i + w);
      const y = this.Y(k);
      const xa = x0 + i * cell, xb = x0 + (i + w) * cell, za = z0 + j * cell, zb = z0 + (j + h) * cell;
      const a = vert(xa, y, za), b = vert(xb, y, za), cc = vert(xb, y, zb), d = vert(xa, y, zb);
      tri(a, d, cc); tri(a, cc, b);
      quads++;
    }

    // 2. the remaining cells, triangle by triangle
    const ep = (ia, ib, t) => {
      if (ia > ib) { const s = ia; ia = ib; ib = s; }
      const s = (t - H[ia]) / (H[ib] - H[ia]);
      return [X(ia) + s * (X(ib) - X(ia)), Z(ia) + s * (Z(ib) - Z(ia))];
    };
    const P = (v) => [X(v), Z(v)];
    const emitPoly = (poly, y) => {
      // drop near-duplicate points
      const p = [];
      for (const q of poly) {
        const l = p[p.length - 1];
        if (!l || Math.abs(l[0] - q[0]) > 1e-4 || Math.abs(l[1] - q[1]) > 1e-4) p.push(q);
      }
      if (p.length > 2 && Math.abs(p[0][0] - p[p.length - 1][0]) < 1e-4 && Math.abs(p[0][1] - p[p.length - 1][1]) < 1e-4) p.pop();
      if (p.length < 3) return;
      let s = 0;
      for (let k = 0; k < p.length; k++) { const a = p[k], b = p[(k + 1) % p.length]; s += a[1] * b[0] - a[0] * b[1]; }
      if (Math.abs(s) < 1e-6) return;
      if (s < 0) p.reverse();
      const base = nv;
      for (const q of p) vert(q[0], y, q[1]);
      for (let k = 1; k + 1 < p.length; k++) tri(base, base + k, base + k + 1);
    };
    const emitWall = (p, q, y0, y1, dx, dz) => {
      if (Math.abs(p[0] - q[0]) < 1e-5 && Math.abs(p[1] - q[1]) < 1e-5) return;
      // outward normal of (p0, q0, q1) is (-(qz-pz), (qx-px)); make it face downhill
      if (-(q[1] - p[1]) * dx + (q[0] - p[0]) * dz < 0) { const t = p; p = q; q = t; }
      const a = vert(p[0], y0, p[1]), b = vert(q[0], y0, q[1]), c = vert(q[0], y1, q[1]), d = vert(p[0], y1, p[1]);
      tri(a, b, c); tri(a, c, d);
    };
    const triangle = (i0, i1, i2) => {
      let a = i0, b = i1, c = i2, t;
      if (H[a] > H[b]) { t = a; a = b; b = t; }
      if (H[b] > H[c]) { t = b; b = c; c = t; }
      if (H[a] > H[b]) { t = a; a = b; b = t; }
      const ha = H[a], hb = H[b], hc = H[c];
      const kmin = this.band(ha), kmax = this.band(hc);
      if (kmin === kmax) { emitPoly([P(i0), P(i1), P(i2)], this.Y(kmin)); return; }
      for (let k = kmin; k <= kmax; k++) {
        const t0 = this.level(k), t1 = this.level(k + 1);
        const poly = [];
        poly.push(k === kmin ? P(a) : ep(a, c, t0));
        poly.push(k === kmax ? P(c) : ep(a, c, t1));
        if (k !== kmax) poly.push(t1 <= hb ? ep(a, b, t1) : ep(b, c, t1));
        if (hb < t1 && (k === kmin || hb > t0)) poly.push(P(b));
        if (k !== kmin) poly.push(t0 <= hb ? ep(a, b, t0) : ep(b, c, t0));
        emitPoly(poly, this.Y(k));
      }
      // gradient of the linear field over the triangle (for the wall facing)
      const ax = X(i0), az = Z(i0), bx = X(i1) - ax, bz = Z(i1) - az, cx = X(i2) - ax, cz = Z(i2) - az;
      const dh1 = H[i1] - H[i0], dh2 = H[i2] - H[i0];
      const det = bx * cz - bz * cx;
      const gx = (dh1 * cz - dh2 * bz) / det, gz = (bx * dh2 - cx * dh1) / det;
      for (let k = kmin + 1; k <= kmax; k++) {
        const tl = this.level(k);
        emitWall(ep(a, c, tl), tl <= hb ? ep(a, b, tl) : ep(b, c, tl), this.Y(k - 1), this.Y(k), -gx, -gz);
      }
    };
    let cells = 0;
    for (let j = 0; j < ncz; j++) for (let i = 0; i < ncx; i++) {
      if (used[j * ncx + i]) continue;
      const v00 = j * nx + i, v10 = v00 + 1, v01 = v00 + nx, v11 = v01 + 1;
      triangle(v00, v10, v11);
      triangle(v00, v11, v01);
      cells++;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos.view().slice(), 3));
    g.setIndex(new THREE.BufferAttribute(idx.view().slice(), 1));
    g.computeBoundingBox(); g.computeBoundingSphere();
    this.stats = { quads, cells, verts: nv, tris: idx.n / 3 };
    return g;
  }

  // The four outer faces of the layer stack, from the board (y = 0) up to the terrain edge.
  buildSides() {
    const { nx, nz, cell, H, x0, z0 } = this;
    const pos = [];
    const quad = (ax, az, bx, bz, y, nxo, nzo) => {
      // wall from (a) to (b), y 0..y, facing (nxo, nzo)
      if (-(bz - az) * nxo + (bx - ax) * nzo < 0) { [ax, bx] = [bx, ax]; [az, bz] = [bz, az]; }
      pos.push(ax, 0, az, bx, 0, bz, bx, y, bz, ax, 0, az, bx, y, bz, ax, y, az);
    };
    const edge = (verts, nxo, nzo) => {
      for (let k = 0; k + 1 < verts.length; k++) {
        const u = verts[k], v = verts[k + 1];
        const ux = x0 + (u % nx) * cell, uz = z0 + Math.floor(u / nx) * cell;
        const vx = x0 + (v % nx) * cell, vz = z0 + Math.floor(v / nx) * cell;
        const hu = H[u], hv = H[v];
        const ku = this.band(hu), kvv = this.band(hv);
        const cuts = [0];
        const lo = Math.min(ku, kvv), hi = Math.max(ku, kvv);
        for (let b = lo + 1; b <= hi; b++) cuts.push((this.level(b) - hu) / (hv - hu));
        cuts.push(1);
        cuts.sort((p, q) => p - q);
        for (let c = 0; c + 1 < cuts.length; c++) {
          const s0 = cuts[c], s1 = cuts[c + 1];
          if (s1 - s0 < 1e-6) continue;
          const kk = this.band(hu + (hv - hu) * ((s0 + s1) / 2));
          quad(ux + (vx - ux) * s0, uz + (vz - uz) * s0, ux + (vx - ux) * s1, uz + (vz - uz) * s1, this.Y(kk), nxo, nzo);
        }
      }
    };
    const north = [], south = [], west = [], east = [];
    for (let i = 0; i < nx; i++) { north.push(i); south.push((nz - 1) * nx + i); }
    for (let j = 0; j < nz; j++) { west.push(j * nx); east.push(j * nx + nx - 1); }
    edge(north, 0, -1); edge(south, 0, 1); edge(west, -1, 0); edge(east, 1, 0);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    return g;
  }
}

// ---------------------------------------------------------------- material
export function terrainMaterial(textures, meta, palette) {
  const u = {
    tA: { value: textures.A }, tB: { value: textures.B }, tC: { value: textures.C },
    uOrigin: { value: new THREE.Vector2(meta.map.x0, meta.map.z0) },
    uSize: { value: new THREE.Vector2(meta.map.x1 - meta.map.x0, meta.map.z1 - meta.map.z0) },
    uLayerH: { value: 15 },
    uSmooth: { value: 0 }, // 1 on the continuous surface: steep slopes are ground, not the walls of the boards
    cBase: { value: new THREE.Color() }, cRoad: { value: new THREE.Color() }, cRoadMajor: { value: new THREE.Color() },
    cWater: { value: new THREE.Color() }, cPark: { value: new THREE.Color() }, cForest: { value: new THREE.Color() },
    cGrounds: { value: new THREE.Color() }, cSand: { value: new THREE.Color() }, cFarm: { value: new THREE.Color() },
    cRail: { value: new THREE.Color() }, cWall: { value: new THREE.Color() },
    // strokes painted onto the hills (the 大 of Daimonji): segments (ax, az, bx, bz)
    uMarks: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) }, uMarkCount: { value: 0 }, uMarkW: { value: 6 },
    uMarkBox: { value: new THREE.Vector4(0, 0, -1, -1) }, // x0, z0, x1, z1 around the strokes (skip the rest of the map)
    cMark: { value: new THREE.Color('#d39556') }, // ochre, like the Okuribi bonfires
    // an analysis overlay draped on the ground (the mobile network's coverage estimate, world/cells.js):
    // r = 1 − distance to the nearest site / uOverlayR, shown in four bands (< 250 m, 500 m, 1 km, 2 km)
    tOverlay: { value: null }, uOverlayOn: { value: 0 }, uOverlayR: { value: 2000 },
    cO0: { value: new THREE.Color() }, cO1: { value: new THREE.Color() }, cO2: { value: new THREE.Color() }, cO3: { value: new THREE.Color() },
  };
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, metalness: 0, flatShading: true });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u);
    useShared(shader);
    useSim(shader);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vWPos;
uniform sampler2D tA, tB, tC;
uniform vec2 uOrigin, uSize;
uniform float uLayerH, uSmooth;
uniform vec3 cBase, cRoad, cRoadMajor, cWater, cPark, cForest, cGrounds, cSand, cFarm, cRail, cWall, cMark;
uniform vec4 uMarks[8];
uniform int uMarkCount;
uniform float uMarkW;
uniform vec4 uMarkBox;
uniform sampler2D tOverlay;
uniform float uOverlayOn, uOverlayR;
uniform vec3 cO0, cO1, cO2, cO3;
float overlayA; vec3 overlayC;
${SIM_GLSL}
float segDist(vec2 p, vec4 s) {
  vec2 a = s.xy, b = s.zw, ab = b - a;
  float t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-4), 0.0, 1.0);
  return length(p - a - ab * t);
}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
vec2 guv = (vWPos.xz - uOrigin) / uSize;
vec3 gA = texture2D(tA, guv).rgb;
vec3 gB = texture2D(tB, guv).rgb;
vec3 gC = texture2D(tC, guv).rgb;
vec3 wn = normalize(cross(dFdx(vWPos), dFdy(vWPos)));
float isWall = (1.0 - smoothstep(0.35, 0.7, abs(wn.y))) * (1.0 - uSmooth);
float waterW = smoothstep(0.25, 0.6, gA.r) * (1.0 - isWall);
vec3 gcol = cBase;
gcol = mix(gcol, cForest, smoothstep(0.2, 0.8, gB.r));
gcol = mix(gcol, cPark, smoothstep(0.2, 0.8, gB.g));
gcol = mix(gcol, cFarm, smoothstep(0.2, 0.8, gC.b));
gcol = mix(gcol, cGrounds, smoothstep(0.2, 0.8, gB.b) * (1.0 - 0.6 * gB.r));
gcol = mix(gcol, cSand, smoothstep(0.2, 0.8, gC.g));
float road = gA.g;
gcol = mix(gcol, mix(cRoad, cRoadMajor, smoothstep(0.5, 0.95, road)), smoothstep(0.06, 0.32, road));
gcol = mix(gcol, cRail, smoothstep(0.15, 0.6, gA.b));
gcol *= 1.0 - 0.2 * gC.r * (1.0 - isWall);
gcol = mix(gcol, cWater, waterW);
float md = 1e9;
if (vWPos.x > uMarkBox.x && vWPos.x < uMarkBox.z && vWPos.z > uMarkBox.y && vWPos.z < uMarkBox.w)
  for (int i = 0; i < 8; i++) { if (i >= uMarkCount) break; md = min(md, segDist(vWPos.xz, uMarks[i])); }
float mk = 1.0 - smoothstep(uMarkW - 1.2, uMarkW + 1.2, md);
gcol = mix(gcol, cMark * (0.94 + 0.06 * sin(vWPos.x * 1.3) * sin(vWPos.z * 1.1)), mk);
// at night: street lights along the roads (stronger on the avenues)
float roadGlow = smoothstep(0.06, 0.32, road) * mix(0.3, 1.0, smoothstep(0.5, 0.95, road)) * (1.0 - isWall) * (1.0 - waterW);
// walls of the layers: cut-card colour, darker toward the foot of each step
float f = fract(vWPos.y / uLayerH + 0.0005);
vec3 wcol = mix(gcol, cWall, 0.55) * mix(0.8, 1.0, smoothstep(0.0, 0.7, f));
gcol = mix(gcol, wcol, isWall);
overlayA = 0.0; overlayC = vec3(0.0);
if (uOverlayOn > 0.5) {
  float od = (1.0 - texture2D(tOverlay, guv).r) * uOverlayR;
  overlayC = od < 250.0 ? cO0 : od < 500.0 ? cO1 : od < 1000.0 ? cO2 : cO3;
  overlayA = (1.0 - step(uOverlayR * 0.995, od)) * mix(0.68, 0.4, isWall) * (1.0 - 0.5 * waterW);
  gcol = mix(gcol, overlayC, overlayA);
}
// the coverage simulation (street level); walls of the terrain layers only lightly. With patterns on (colour
// vision setting), class outlines and hatching on the worst class; their derivatives are taken here, outside
// any branch.
// The simulation has its own frame (uSimFrame: the scene itself in Kyoto, a fixed area in the Japan mode)
vec2 simL = simLocal(vWPos.xz), simUV = simUvOf(simL);
vec2 simW = fwidth(simUV * uSimSize);
float simFw = fwidth(simL.x + simL.y);
vec4 simc = simColor(simUV);
if (simc.a > 0.0) {
  overlayC = simc.rgb; overlayA = simc.a;
  if (uSimPattern > 0.5) {
    if (simCls > 4.5 && simCls < 5.5) overlayC = mix(overlayC, simInk(overlayC), 0.7 * simHatch(simL, simFw));
    float e = simEdge(simUV, simW);
    overlayC = mix(overlayC, SIM_INK, 0.45 * e); overlayA = max(overlayA, 0.9 * e);
  }
  overlayA *= mix(1.0, 0.55, isWall) * (1.0 - 0.4 * waterW);
  gcol = mix(gcol, overlayC, overlayA);
}
diffuseColor.rgb *= gcol;`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.16, waterW);`)
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
// a slow shimmer on the rivers and ponds
if (waterW > 0.01) {
  vec2 q = vWPos.xz;
  float wx = sin(q.x * 0.19 + uTime * 0.8) + 0.6 * sin((q.x + q.y) * 0.31 - uTime * 1.1) + 0.4 * sin(q.y * 0.47 + uTime * 1.7);
  float wz = sin(q.y * 0.23 - uTime * 0.7) + 0.6 * sin((q.x - q.y) * 0.27 + uTime * 0.9) + 0.4 * sin(q.x * 0.53 - uTime * 1.5);
  normal = normalize(normal + vec3(wx, 0.0, wz) * 0.045 * waterW);
}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
totalEmissiveRadiance += vec3(1.0, 0.55, 0.22) * roadGlow * uNight * 0.32;
totalEmissiveRadiance += vec3(1.0, 0.45, 0.12) * mk * uNight * 2.2; // the 大 burns like the Okuribi bonfire
totalEmissiveRadiance += overlayC * overlayA * uNight * 0.45; // the overlay stays readable at night`);
  };
  mat.userData.uniforms = u;
  mat.customProgramCacheKey = () => 'terrain-v7';
  return mat;
}

// Switch a terrain material between the boards (flat-shaded: that geometry has no normals) and the smooth
// surface (vertex normals). Swap the mesh's geometry in the same frame.
export function setTerrainSmooth(mat, on) {
  mat.userData.uniforms.uSmooth.value = on ? 1 : 0;
  if (mat.flatShading === !!on) { mat.flatShading = !on; mat.needsUpdate = true; }
}

export function sidesMaterial(layerH) {
  const u = { uLayerH: { value: layerH }, uSmooth: { value: 0 }, cSide: { value: new THREE.Color(0xf1ede6) } };
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0 });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vY;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvY = transformed.y;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vY;\nuniform float uLayerH, uSmooth;\nuniform vec3 cSide;')
      .replace('#include <color_fragment>', `#include <color_fragment>
float f = fract(vY / uLayerH);
float fw = fwidth(vY / uLayerH);
float joint = 1.0 - smoothstep(0.0, 1.5 * fw + 0.004, min(f, 1.0 - f));
// no card joints on the smooth block (mix keeps the stepped value bit-exact at uSmooth = 0)
diffuseColor.rgb *= cSide * mix(1.0 - 0.18 * joint, 1.0, uSmooth);`);
  };
  mat.userData.uniforms = u;
  return mat;
}
