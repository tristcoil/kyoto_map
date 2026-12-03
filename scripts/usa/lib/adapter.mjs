// What the block builder (scripts/japan/lib/block.mjs) needs to know about the United States:
//   - elevation: Mapterhorn's z12 tiles (512 px, half-metre steps; scripts/usa/fetch-dem.mjs, dem.py), a 128-px
//     quarter of one per z14 tile, doubled to the builder's 256 px; the sea comes from the OSM coastline polygons
//     (the 'ocean' layer of the vector tiles), since land below sea level is real here (Death Valley −86 m, the
//     Salton basin, New Orleans) and the sea in the elevation tiles is simply 0 m;
//   - buildings: Overture Maps (OSM first, then Esri Community Maps and Microsoft's machine-learnt footprints where
//     OSM has none; heights from OSM, USGS lidar or Microsoft's estimates), per z10 block from overture.py; the
//     OSM vector tiles carry no buildings in this mode ('fill' over an empty OSM layer);
//   - no heritage builder (that one draws Japanese temples); US houses are lower than Japan's;
//   - place names in English; kinds: 0 city, 1 town, 2 village / suburb, 3 neighbourhood / hamlet / locality,
//     4 station, 5 peak, 7 park or protected area, 8 historic site, 9 island.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { P } from '../config.mjs';
import { Grid, fillRings } from '../../lib/raster.mjs';
import { tileMeters, tileSize, ZBLOCK } from '../../../src/japan/tiles.js';

export const id = 'usa';
let vectorTile = null; // the builder's reader of the OSM vector tiles
export function init(ctx) { vectorTile = ctx.vectorTile; }

// ---------------------------------------------------------------- elevation and the sea
const demCache = new Map(); // 'x/y' (z12) -> Float32Array 512² (NaN: no tile), LRU
const DEM_MAX = 48;
function z12(x, y) {
  const k = `${x}/${y}`;
  if (demCache.has(k)) { const v = demCache.get(k); demCache.delete(k); demCache.set(k, v); return v; }
  const f = P.dem(x, y);
  let v = null;
  if (fs.existsSync(f)) {
    const b = fs.readFileSync(f);
    if (b.length) {
      const w = b.readUInt16LE(4), h = b.readUInt16LE(6), steps = b[8];
      const planes = zlib.inflateSync(b.subarray(9)), n = w * h;
      const q = new Int32Array(n);
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        const k2 = j * w + i;
        const p = i && j ? q[k2 - 1] + q[k2 - w] - q[k2 - w - 1] : i ? q[k2 - 1] : j ? q[k2 - w] : 0;
        let r = planes[k2] | (planes[n + k2] << 8);
        if (r > 32767) r -= 65536;
        q[k2] = p + r;
      }
      v = new Float32Array(n);
      for (let k2 = 0; k2 < n; k2++) v[k2] = q[k2] / steps;
    } else v = new Float32Array(512 * 512).fill(NaN); // no tile: open sea
  }
  demCache.set(k, v);
  while (demCache.size > DEM_MAX) demCache.delete(demCache.keys().next().value);
  return v;
}
// the heights of a z12 tile (512², NaN: no tile), for the area map's relief where nothing is built yet
export const demZ12 = z12;
const seaShare = new Map(); // 'x,y' -> share of the z14 tile that is sea (set by demTile)
// 256 × 256 metres over the z14 tile, NaN = sea; null when there is no elevation tile
export async function demTile(x, y) {
  const src = z12(x >> 2, y >> 2);
  if (!src) return null;
  const ox = (x & 3) * 128, oy = (y & 3) * 128;
  const out = new Float32Array(256 * 256);
  for (let j = 0; j < 256; j++) {
    const row = (oy + (j >> 1)) * 512 + ox;
    for (let i = 0; i < 256; i++) out[j * 256 + i] = src[row + (i >> 1)];
  }
  // the sea: the OSM coastline polygons of this tile
  const vt = vectorTile ? await vectorTile(x, y) : null;
  const L = vt?.layers.ocean;
  let sea = 0;
  if (L) {
    const m = tileMeters(14, y), k = m / L.extent;
    const g = new Grid(256, 256, m / 256, 0, 0, Uint8Array);
    for (let f = 0; f < L.length; f++) {
      const ft = L.feature(f);
      if (ft.type !== 3) continue;
      fillRings(g, ft.loadGeometry().map((r) => r.map((p) => [p.x * k, p.y * k])), (idx) => { g.d[idx] = 1; });
    }
    for (let i = 0; i < out.length; i++) if (g.d[i]) { out[i] = NaN; sea++; }
  }
  for (let i = 0; i < out.length; i++) if (!(out[i] === out[i]) && !L) sea++;
  seaShare.set(`${x},${y}`, sea / out.length);
  return out;
}
// a tile is built when it has elevation and is not all sea (asked after demTile, which the mosaic calls first)
export const hasDem = (x, y) => fs.existsSync(P.dem(x >> 2, y >> 2)) && (seaShare.get(`${x},${y}`) ?? 0) < 1;

// ---------------------------------------------------------------- buildings (Overture, per z10 block)
export const heritage = false;
// bare ground (the sand channel: no trees): Alaska's and the Rockies' glaciers too
export const bare = /^(sand|beach|shingle|bare_rock|scree|glacier)$/;
export const houseFloors = (r) => (r < 0.42 ? 1 : r < 0.95 ? 2 : 3);
export const extraMode = 'fill';
export const extraName = 'Overture';
const BS = tileSize(ZBLOCK);
// <data>/src/overture/blocks/<bx>-<by>.bin (overture.py): an index of z14 tiles, then each tile's records, gzip
const blockIndex = new Map(); // 'bx-by' -> { fd, tiles: Map('lx,ly' -> [offset, length]) } | null
const tileCache = new Map(); // 'x,y' -> [{ h, storeys, use, ring (Mercator m) }], LRU
const TILE_MAX = 96;
export function clearCache() { seaShare.clear(); tileCache.clear(); for (const v of blockIndex.values()) if (v) fs.closeSync(v.fd); blockIndex.clear(); }
function index(bx, by) {
  const k = `${bx}-${by}`;
  if (blockIndex.has(k)) return blockIndex.get(k);
  const f = path.join(P.blocksSrc, `${k}.bin`);
  let v = null;
  if (fs.existsSync(f)) {
    const fd = fs.openSync(f, 'r'), h = Buffer.alloc(8);
    fs.readSync(fd, h, 0, 8, 0);
    const n = h.readUInt32LE(4), t = Buffer.alloc(10 * n);
    fs.readSync(fd, t, 0, t.length, 8);
    const tiles = new Map();
    for (let i = 0; i < n; i++) tiles.set(`${t[i * 10]},${t[i * 10 + 1]}`, [t.readUInt32LE(i * 10 + 2), t.readUInt32LE(i * 10 + 6)]);
    v = { fd, tiles };
  }
  blockIndex.set(k, v);
  return v;
}
function tileBuildings(x, y) {
  const k = `${x},${y}`;
  if (tileCache.has(k)) { const v = tileCache.get(k); tileCache.delete(k); tileCache.set(k, v); return v; }
  const bx = x >> (14 - ZBLOCK), by = y >> (14 - ZBLOCK);
  const ix = index(bx, by), e = ix?.tiles.get(`${x & 15},${y & 15}`);
  const out = [];
  if (e) {
    const raw = Buffer.alloc(e[1]);
    fs.readSync(ix.fd, raw, 0, e[1], e[0]);
    const b = zlib.gunzipSync(raw), x0 = bx * BS, y0 = by * BS;
    for (let o = 0; o + 8 <= b.length;) {
      const h = b.readFloatLE(o), storeys = b[o + 4], use = b[o + 5], n = b.readUInt16LE(o + 6);
      o += 8;
      const ring = new Float64Array(n * 2);
      for (let i = 0; i < n; i++, o += 8) { ring[2 * i] = x0 + b.readInt32LE(o) / 10; ring[2 * i + 1] = y0 + b.readInt32LE(o + 4) / 10; }
      out.push({ h, storeys, use, ring });
    }
  }
  tileCache.set(k, out);
  while (tileCache.size > TILE_MAX) tileCache.delete(tileCache.keys().next().value);
  return out;
}
export const hasBuildings = (x, y) => !!index(x >> (14 - ZBLOCK), y >> (14 - ZBLOCK))?.tiles.has(`${x & 15},${y & 15}`);
// the buildings around a tile (its own and its neighbours', for the edges), in the tile's metres
export function extraFor(tx, ty, m) {
  const S = tileSize(14), k = m / S, x0 = tx * S, y0 = ty * S, out = [];
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    for (const b of tileBuildings(tx + dx, ty + dy)) {
      const ring = [];
      let x1 = Infinity, x2 = -Infinity, z1 = Infinity, z2 = -Infinity;
      for (let i = 0; i < b.ring.length; i += 2) {
        const x = (b.ring[i] - x0) * k, z = (b.ring[i + 1] - y0) * k;
        ring.push([x, z]);
        if (x < x1) x1 = x; if (x > x2) x2 = x; if (z < z1) z1 = z; if (z > z2) z2 = z;
      }
      if (x2 < -0.12 * m || z2 < -0.12 * m || x1 > 1.12 * m || z1 > 1.12 * m) continue;
      out.push({ h: b.h, storeys: b.storeys, use: b.use, ring });
    }
  }
  return out;
}
// Overture class codes (overture.py CLASS) -> the model's types: 0 house, 1 flats, 2 shops / offices, 3 industry,
// 4 civic; null: from the footprint and the land use around it
export function extraType(use, area) {
  if (use === 1) return area > 330 ? 1 : 0;
  if (use === 2) return area > 600 ? 1 : 0;
  if (use === 3) return 1;
  if (use === 4) return 2;
  if (use === 5 || use === 6) return 3;
  if (use === 7 || use === 8) return 4;
  return null;
}
export const extraKeepInGrounds = () => true;
// the class as an OSM building value, for the height estimate of a footprint without height (block.mjs heightOf)
const TAG = { 1: 'house', 2: 'residential', 3: 'apartments', 4: 'commercial', 5: 'industrial', 6: 'shed', 7: 'civic', 8: 'church' };
export const extraTag = (use) => TAG[use] || '';

// ---------------------------------------------------------------- place names
export function placeKind(t) {
  let kind, rank = 0;
  if (t.place === 'city') kind = 0; else if (t.place === 'town') kind = 1;
  else if (/^(village|suburb|quarter)$/.test(t.place)) kind = 2;
  else if (/^(neighbourhood|hamlet|locality)$/.test(t.place)) kind = 3;
  else if (/^(island|islet)$/.test(t.place)) { kind = 9; rank = t.area || 0; }
  else if (t.railway) kind = 4;
  else if (t.natural) { kind = 5; rank = parseFloat(t.ele) || 0; }
  else if (t.leisure || t.boundary) { kind = 7; rank = t.area || 0; if (rank < 2e5) return null; }
  else if (t.historic) { kind = 8; rank = t.area || 0; }
  else return null;
  return [kind, rank];
}
// [name, reading (none), latin (none), English]
export const placeNames = (t) => [t.name, '', '', t.name_en || ''];
