// Which z14 tiles the USA mode builds: every tile that US land touches (the Census Bureau's state outlines,
// cartographic boundary file 1:500k, all 50 states, DC, Puerto Rico and the island areas), grown by one tile, so a
// coast keeps its first strip of sea and a land border (Canada, Mexico) its first strip of the neighbour. Tiles of
// pure sea among them are dropped by the builder (the sea mask, scripts/usa/lib/adapter.mjs).
//
//   node scripts/usa/coverage.mjs      -> <data>/land-z14.bin (u16 x, u16 y), dem-z12.json (the elevation tiles needed)
// Source: U.S. Census Bureau, cb_2023_us_state_500k (public domain, 17 U.S.C. § 105).

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { P, UA, lap } from './config.mjs';
import { lonToMx, latToMy, WORLD } from '../../src/japan/tiles.js';

const Z = 14, N = 1 << Z;
const NAME = 'cb_2023_us_state_500k';
const shp = path.join(P.census, `${NAME}.shp`);
if (!fs.existsSync(shp)) {
  const zip = path.join(P.census, `${NAME}.zip`);
  const r = await fetch(`https://www2.census.gov/geo/tiger/GENZ2023/shp/${NAME}.zip`, { headers: { 'User-Agent': UA } });
  if (!r.ok) throw new Error(`Census download: HTTP ${r.status}`);
  fs.writeFileSync(zip, Buffer.from(await r.arrayBuffer()));
  execFileSync('unzip', ['-oq', zip, '-d', P.census]);
}

// ---------------------------------------------------------------- the shapefile's polygons (lon/lat rings)
function readShp(file) {
  const b = fs.readFileSync(file);
  const shapes = [];
  for (let o = 100; o + 8 <= b.length;) {
    const len = b.readInt32BE(o + 4) * 2;
    const c = o + 8;
    if (b.readInt32LE(c) === 5) {
      const nParts = b.readInt32LE(c + 36), nPts = b.readInt32LE(c + 40);
      const parts = [];
      for (let i = 0; i < nParts; i++) parts.push(b.readInt32LE(c + 44 + 4 * i));
      const p0 = c + 44 + 4 * nParts;
      const rings = parts.map((s, i) => {
        const e = i + 1 < nParts ? parts[i + 1] : nPts, r = new Float64Array((e - s) * 2);
        for (let k = s; k < e; k++) { r[(k - s) * 2] = b.readDoubleLE(p0 + 16 * k); r[(k - s) * 2 + 1] = b.readDoubleLE(p0 + 16 * k + 8); }
        return r;
      });
      shapes.push(rings);
    }
    o = c + len;
  }
  return shapes;
}

// ---------------------------------------------------------------- tiles a shape touches, at z14
const mask = new Uint8Array((N * N) / 8);
const set = (x, y) => { if (x >= 0 && y >= 0 && x < N && y < N) mask[(y * N + x) >> 3] |= 1 << (x & 7); };
const get = (m, x, y) => (m[(y * N + x) >> 3] >> (x & 7)) & 1;
const tx = (lon) => (lonToMx(lon) / WORLD) * N, ty = (lat) => (latToMy(Math.max(-85, Math.min(85, lat))) / WORLD) * N;
function shape(rings) {
  const R = rings.map((r) => { const o = new Float64Array(r.length); for (let i = 0; i < r.length; i += 2) { o[i] = tx(r[i]); o[i + 1] = ty(r[i + 1]); } return o; });
  // every tile an edge passes through (the edge in steps no longer than a tenth of a tile)
  for (const r of R) for (let i = 0; i + 3 < r.length; i += 2) {
    const ax = r[i], ay = r[i + 1], bx = r[i + 2], by = r[i + 3];
    const n = Math.ceil(Math.hypot(bx - ax, by - ay) * 10) + 1;
    for (let k = 0; k <= n; k++) set(Math.floor(ax + ((bx - ax) * k) / n), Math.floor(ay + ((by - ay) * k) / n));
  }
  // and every tile whose centre is inside (even-odd over all rings: the holes are lakes and islands' lagoons)
  let y0 = Infinity, y1 = -Infinity;
  for (const r of R) for (let i = 1; i < r.length; i += 2) { y0 = Math.min(y0, r[i]); y1 = Math.max(y1, r[i]); }
  for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(N - 1, Math.ceil(y1)); y++) {
    const cy = y + 0.5, xs = [];
    for (const r of R) for (let i = 0; i + 3 < r.length; i += 2) {
      const ay = r[i + 1], by = r[i + 3];
      if ((ay > cy) !== (by > cy)) xs.push(r[i] + ((cy - ay) * (r[i + 2] - r[i])) / (by - ay));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) for (let x = Math.ceil(xs[k] - 0.5); x + 0.5 <= xs[k + 1]; x++) set(x, y);
  }
}
const shapes = readShp(shp);
for (const s of shapes) shape(s);
lap(`${shapes.length} states and areas rasterised`);

// ---------------------------------------------------------------- one tile more all round
const out = new Uint8Array(mask.length);
let n = 0;
for (let y = 0; y < N; y++) {
  const row = y * N;
  for (let xb = 0; xb < N / 8; xb++) {
    if (!mask[(row >> 3) + xb] && !(y > 0 && mask[((row - N) >> 3) + xb]) && !(y < N - 1 && mask[((row + N) >> 3) + xb]) && !mask[(row >> 3) + xb - 1] && !mask[(row >> 3) + xb + 1]) continue;
    for (let x = xb * 8; x < xb * 8 + 8; x++) {
      let on = false;
      for (let dy = -1; dy <= 1 && !on; dy++) for (let dx = -1; dx <= 1 && !on; dx++) {
        const X = (x + dx + N) % N, Y = y + dy; // x wraps: the western Aleutians meet Alaska across 180°
        if (Y >= 0 && Y < N && get(mask, X, Y)) on = true;
      }
      if (on) { out[(row + x) >> 3] |= 1 << (x & 7); n++; }
    }
  }
}
// the tiles, block by block (z10), so the builder reads them in order
const list = new Uint16Array(n * 2);
const blocks = new Map();
for (let y = 0; y < N; y++) for (let xb = 0; xb < N / 8; xb++) {
  const v = out[(y * N >> 3) + xb];
  if (!v) continue;
  for (let b = 0; b < 8; b++) if (v & (1 << b)) { const x = xb * 8 + b, k = `${x >> 4}/${y >> 4}`; if (!blocks.has(k)) blocks.set(k, []); blocks.get(k).push(x, y); }
}
let i = 0;
for (const k of [...blocks.keys()].sort()) for (const v of blocks.get(k)) list[i++] = v;
fs.writeFileSync(P.land, Buffer.from(list.buffer));
// the elevation tiles (z12) that cover them
const z12 = new Set();
for (let k = 0; k < list.length; k += 2) z12.add(`${list[k] >> 2}/${list[k + 1] >> 2}`);
fs.writeFileSync(path.join(path.dirname(P.land), 'dem-z12.json'), JSON.stringify([...z12].sort().map((k) => k.split('/').map(Number))));
lap(`${n.toLocaleString()} z14 tiles in ${blocks.size.toLocaleString()} z10 blocks -> ${P.land}; ${z12.size.toLocaleString()} z12 elevation tiles`);
