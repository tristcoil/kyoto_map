// Small raster / geometry toolkit for the data pipeline. Everything works in local metres
// (see geo.mjs) on grids whose pixel (i, j) covers [x0 + i*cell, x0 + (i+1)*cell) x [z0 + j*cell, ...).

import { toX, toZ } from './geo.mjs';

export class Grid {
  constructor(w, h, cell, x0, z0, Type = Uint8Array) {
    this.w = w; this.h = h; this.cell = cell; this.x0 = x0; this.z0 = z0;
    this.d = new Type(w * h);
  }
  px(x) { return (x - this.x0) / this.cell; }
  pz(z) { return (z - this.z0) / this.cell; }
  at(x, z) {
    const i = Math.floor(this.px(x)), j = Math.floor(this.pz(z));
    if (i < 0 || j < 0 || i >= this.w || j >= this.h) return 0;
    return this.d[j * this.w + i];
  }
  like(Type = Uint8Array) { return new Grid(this.w, this.h, this.cell, this.x0, this.z0, Type); }
}

// ---------------------------------------------------------------- OSM geometry
export const ptsOf = (geometry) => geometry.filter(Boolean).map((p) => [toX(p.lon), toZ(p.lat)]);
const key = (p) => `${p[0].toFixed(3)},${p[1].toFixed(3)}`;

// Joins open member ways into closed rings (multipolygon assembly). Returns arrays of [x, z].
export function assembleRings(parts) {
  const rings = [];
  const open = [];
  for (const p of parts) {
    if (p.length < 2) continue;
    if (key(p[0]) === key(p[p.length - 1]) && p.length >= 4) rings.push(p);
    else open.push(p.slice());
  }
  while (open.length) {
    let ring = open.pop();
    let guard = 0;
    while (key(ring[0]) !== key(ring[ring.length - 1]) && guard++ < 10000) {
      const end = key(ring[ring.length - 1]);
      let found = -1, rev = false;
      for (let i = 0; i < open.length; i++) {
        if (key(open[i][0]) === end) { found = i; break; }
        if (key(open[i][open[i].length - 1]) === end) { found = i; rev = true; break; }
      }
      if (found < 0) break;
      const seg = open.splice(found, 1)[0];
      if (rev) seg.reverse();
      ring = ring.concat(seg.slice(1));
    }
    if (ring.length >= 3) rings.push(ring); // unclosed rings get closed implicitly by the fill
  }
  return rings;
}

// Polygon rings (outer + inner) of an Overpass way/relation element, or null if it isn't an area.
export function areaRings(el) {
  if (el.type === 'way') {
    if (!el.geometry || el.geometry.length < 4) return null;
    const g = el.geometry;
    if (g[0].lat !== g[g.length - 1].lat || g[0].lon !== g[g.length - 1].lon) return null;
    return [ptsOf(g)];
  }
  if (el.type === 'relation' && el.members) {
    const parts = el.members.filter((m) => m.type === 'way' && m.geometry && (m.role === 'outer' || m.role === 'inner' || m.role === '')).map((m) => ptsOf(m.geometry));
    const rings = assembleRings(parts);
    return rings.length ? rings : null;
  }
  return null;
}

export function polyArea(ring) {
  let a = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const p = ring[i], q = ring[(i + 1) % n];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

export function ringsBounds(rings) {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const r of rings) for (const [x, z] of r) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  return { x0, z0, x1, z1 };
}

// ---------------------------------------------------------------- rasterisation
// Even-odd scanline fill of a set of rings. `write(idx)` is called for every covered pixel.
export function fillRings(grid, rings, write) {
  const b = ringsBounds(rings);
  const j0 = Math.max(0, Math.floor(grid.pz(b.z0))), j1 = Math.min(grid.h - 1, Math.ceil(grid.pz(b.z1)));
  if (j1 < j0) return;
  const rows = new Array(j1 - j0 + 1);
  for (const ring of rings) {
    const n = ring.length;
    for (let k = 0; k < n; k++) {
      const a = ring[k], c = ring[(k + 1) % n];
      const ax = grid.px(a[0]), az = grid.pz(a[1]), cx = grid.px(c[0]), cz = grid.pz(c[1]);
      if (az === cz) continue;
      const zlo = Math.min(az, cz), zhi = Math.max(az, cz);
      // pixel-centre rows with zlo <= j+0.5 < zhi
      const r0 = Math.max(j0, Math.ceil(zlo - 0.5)), r1 = Math.min(j1, Math.ceil(zhi - 0.5) - 1);
      for (let j = r0; j <= r1; j++) {
        const zc = j + 0.5;
        const x = ax + ((zc - az) / (cz - az)) * (cx - ax);
        (rows[j - j0] ||= []).push(x);
      }
    }
  }
  for (let r = 0; r < rows.length; r++) {
    const xs = rows[r];
    if (!xs) continue;
    xs.sort((p, q) => p - q);
    const j = r + j0, row = j * grid.w;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const i0 = Math.max(0, Math.ceil(xs[k] - 0.5)), i1 = Math.min(grid.w - 1, Math.ceil(xs[k + 1] - 0.5) - 1);
      for (let i = i0; i <= i1; i++) write(row + i);
    }
  }
}

// Thick polyline (round joins/caps). `write(idx)` for every pixel whose centre is within width/2.
export function strokeLine(grid, pts, width, write) {
  const r = width / 2 / grid.cell;
  const r2 = r * r;
  for (let k = 0; k + 1 < pts.length; k++) {
    const ax = grid.px(pts[k][0]), az = grid.pz(pts[k][1]);
    const bx = grid.px(pts[k + 1][0]), bz = grid.pz(pts[k + 1][1]);
    const i0 = Math.max(0, Math.floor(Math.min(ax, bx) - r)), i1 = Math.min(grid.w - 1, Math.ceil(Math.max(ax, bx) + r));
    const j0 = Math.max(0, Math.floor(Math.min(az, bz) - r)), j1 = Math.min(grid.h - 1, Math.ceil(Math.max(az, bz) + r));
    if (i1 < i0 || j1 < j0) continue;
    const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1e-9;
    for (let j = j0; j <= j1; j++) {
      const pz = j + 0.5;
      for (let i = i0; i <= i1; i++) {
        const px = i + 0.5;
        let t = ((px - ax) * dx + (pz - az) * dz) / L2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = ax + t * dx - px, ez = az + t * dz - pz;
        if (ex * ex + ez * ez <= r2) write(j * grid.w + i);
      }
    }
  }
}

// Oriented rectangle fill: centre (cx, cz), half sizes (hw along angle a, hd across), angle a (radians, from +x toward +z).
export function fillOBB(grid, cx, cz, hw, hd, a, write) {
  const c = Math.cos(a), s = Math.sin(a);
  const ex = Math.abs(c * hw) + Math.abs(s * hd), ez = Math.abs(s * hw) + Math.abs(c * hd);
  const i0 = Math.max(0, Math.floor(grid.px(cx - ex))), i1 = Math.min(grid.w - 1, Math.ceil(grid.px(cx + ex)));
  const j0 = Math.max(0, Math.floor(grid.pz(cz - ez))), j1 = Math.min(grid.h - 1, Math.ceil(grid.pz(cz + ez)));
  for (let j = j0; j <= j1; j++) {
    const z = grid.z0 + (j + 0.5) * grid.cell - cz;
    for (let i = i0; i <= i1; i++) {
      const x = grid.x0 + (i + 0.5) * grid.cell - cx;
      const u = x * c + z * s, v = -x * s + z * c;
      if (Math.abs(u) <= hw && Math.abs(v) <= hd) write(j * grid.w + i);
    }
  }
}

// ---------------------------------------------------------------- filters
// Average-downsample a 0/1 (or 0..255) Uint8 grid by an integer factor into 0..255.
export function downsample(src, f, scale = 255) {
  const w = Math.floor(src.w / f), h = Math.floor(src.h / f);
  const out = new Grid(w, h, src.cell * f, src.x0, src.z0, Uint8Array);
  const norm = scale / (f * f);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    let s = 0;
    for (let b = 0; b < f; b++) {
      const row = (j * f + b) * src.w + i * f;
      for (let a = 0; a < f; a++) s += src.d[row + a];
    }
    out.d[j * w + i] = Math.min(255, Math.round(s * norm));
  }
  return out;
}

// Separable gaussian blur on a Float32Array (w x h), in place-ish; returns a new Float32Array.
export function gaussian(data, w, h, sigma) {
  if (sigma <= 0) return Float32Array.from(data);
  const rad = Math.ceil(sigma * 3);
  const k = new Float32Array(2 * rad + 1);
  let sum = 0;
  for (let i = -rad; i <= rad; i++) sum += k[i + rad] = Math.exp(-(i * i) / (2 * sigma * sigma));
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let j = 0; j < h; j++) {
    const row = j * w;
    for (let i = 0; i < w; i++) {
      let s = 0;
      for (let t = -rad; t <= rad; t++) {
        const ii = i + t < 0 ? 0 : i + t >= w ? w - 1 : i + t;
        s += data[row + ii] * k[t + rad];
      }
      tmp[row + i] = s;
    }
  }
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      let s = 0;
      for (let t = -rad; t <= rad; t++) {
        const jj = j + t < 0 ? 0 : j + t >= h ? h - 1 : j + t;
        s += tmp[jj * w + i] * k[t + rad];
      }
      out[j * w + i] = s;
    }
  }
  return out;
}

// Exact euclidean distance transform (Felzenszwalb & Huttenlocher), in pixels, to the nearest
// pixel where `isFeature(idx)` is true.
export function distanceTransform(w, h, isFeature) {
  const INF = 1e20;
  const f = new Float64Array(Math.max(w, h));
  const d = new Float64Array(Math.max(w, h));
  const v = new Int32Array(Math.max(w, h));
  const zz = new Float64Array(Math.max(w, h) + 1);
  const grid = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) grid[i] = isFeature(i) ? 0 : INF;
  const dt1 = (n) => {
    let k = 0; v[0] = 0; zz[0] = -INF; zz[1] = INF;
    for (let q = 1; q < n; q++) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= zz[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
      k++; v[k] = q; zz[k] = s; zz[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (zz[k + 1] < q) k++;
      d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
    }
  };
  for (let i = 0; i < w; i++) {
    for (let j = 0; j < h; j++) f[j] = grid[j * w + i];
    dt1(h);
    for (let j = 0; j < h; j++) grid[j * w + i] = d[j];
  }
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) f[i] = grid[j * w + i];
    dt1(w);
    for (let i = 0; i < w; i++) grid[j * w + i] = Math.sqrt(d[i]);
  }
  return grid;
}

// ---------------------------------------------------------------- shapes
export function convexHull(pts) {
  const p = pts.map((q) => [q[0], q[1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], hi = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], q) <= 0) hi.pop(); hi.push(q); }
  hi.pop(); lo.pop();
  return lo.concat(hi);
}

// Minimum-area oriented bounding box: { cx, cz, w (>= d), d, a } with `a` the direction of the long side.
export function minAreaRect(pts) {
  const h = convexHull(pts);
  if (h.length < 3) return null;
  let best = null;
  for (let i = 0; i < h.length; i++) {
    const p = h[i], q = h[(i + 1) % h.length];
    const a = Math.atan2(q[1] - p[1], q[0] - p[0]);
    const c = Math.cos(a), s = Math.sin(a);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const [x, z] of h) {
      const u = x * c + z * s, v = -x * s + z * c;
      if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    const area = (u1 - u0) * (v1 - v0);
    if (!best || area < best.area) {
      const uc = (u0 + u1) / 2, vc = (v0 + v1) / 2;
      best = { area, cx: uc * c - vc * s, cz: uc * s + vc * c, w: u1 - u0, d: v1 - v0, a };
    }
  }
  if (best.d > best.w) { [best.w, best.d] = [best.d, best.w]; best.a += Math.PI / 2; }
  best.a = ((best.a % Math.PI) + Math.PI) % Math.PI;
  return best;
}

// Douglas–Peucker polyline simplification.
export function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let md = -1, mi = -1;
    const [ax, az] = pts[a], [bx, bz] = pts[b];
    const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz) || 1e-9;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((pts[i][0] - ax) * dz - (pts[i][1] - az) * dx) / L;
      if (d > md) { md = d; mi = i; }
    }
    if (md > tol) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// Seeded PRNG (mulberry32).
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const hash2 = (i, j, s = 0) => {
  let h = (Math.imul(i | 0, 374761393) + Math.imul(j | 0, 668265263) + Math.imul(s | 0, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

// Keep the part of a polygon where f(p) >= 0 (Sutherland–Hodgman against one half-plane).
export function clipHalf(poly, f) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const fa = f(a), fb = f(b);
    if (fa >= 0) out.push(a);
    if ((fa >= 0) !== (fb >= 0)) { const t = fa / (fa - fb); out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]); }
  }
  return out;
}

// Approximate a footprint by oriented boxes: a solid footprint is one box; an L, U, ring or a thin
// wall outline is split across its long side (recursively) until every piece fills its box well.
export function decompose(ring, { minFill = 0.62, maxDepth = 6, minArea = 6 } = {}, out = [], depth = 0) {
  const area = Math.abs(polyArea(ring));
  if (area < minArea) return out;
  const r = minAreaRect(ring);
  if (!r) return out;
  const fill = area / Math.max(r.w * r.d, 1e-6);
  if (fill >= minFill || depth >= maxDepth || r.w < 3) {
    if (fill > 0.35) out.push({ ...r, area, fill });
    return out;
  }
  const c = Math.cos(r.a), s = Math.sin(r.a);
  for (const sg of [1, -1]) {
    const sub = clipHalf(ring, (p) => sg * ((p[0] - r.cx) * c + (p[1] - r.cz) * s));
    if (sub.length >= 3) decompose(sub, { minFill, maxDepth, minArea }, out, depth + 1);
  }
  return out;
}
