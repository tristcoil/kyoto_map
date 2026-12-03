// What the block builder (scripts/japan/lib/block.mjs) needs to know about Japan: where the elevation is and how
// it is encoded, the surveyed buildings (PLATEAU) that replace OpenStreetMap's, that temples, shrines and castles
// are drawn by the heritage builder, how houses are built, and which OSM places become labels.
// The other countries have their own adapter (scripts/usa/lib/adapter.mjs); a block job names its adapter.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { PNG } from 'pngjs';
import { decodeGsi, P } from '../config.mjs';
import { tileBounds, tileSize, lonToMx, latToMy } from '../../../src/japan/tiles.js';

export const id = 'japan';

// ---------------------------------------------------------------- elevation: GSI dem_png z14 (empty file = sea)
// 256 × 256 metres over the z14 tile, NaN = no data (the sea); null when the tile is not on disk
export function demTile(x, y) {
  const f = P.dem(14, x, y);
  if (!fs.existsSync(f)) return null;
  const buf = fs.readFileSync(f);
  if (!buf.length) return null;
  return decodeGsi(PNG.sync.read(buf));
}
export const hasDem = (x, y) => fs.existsSync(P.dem(14, x, y));

// ---------------------------------------------------------------- buildings
// temples, shrines, castles and palaces are drawn by the heritage builder (src/world/heritage.js)
export const heritage = true;
// houses: floors of a home without a height (r: a stable random number in 0..1)
export const houseFloors = (r) => (r < 0.1 ? 1 : r < 0.84 ? 2 : 3);
// the surveyed buildings replace the OSM buildings they cover ('fill' would only add where OSM has none)
export const extraMode = 'replace';
export const extraName = 'PLATEAU';

// PLATEAU (scripts/japan/plateau.mjs): per 1 km cell (JIS X 0410 3rd-order mesh), per city, gzip:
// f32 height, u8 storeys, u16 use, u16 n, then n i32 pairs (lon, lat relative to the cell's SW corner · 1e7)
const PLATEAU = path.join(path.dirname(P.osmDir), 'plateau');
const meshCache = new Map(); // mesh -> [{ h, storeys, use, ring: [lon, lat, ...] }], cleared per block
export const clearCache = () => meshCache.clear();
function meshCode(lon, lat) {
  const a = lat * 1.5, p = Math.floor(a), t = Math.floor((a - p) * 8), v = Math.floor(((a - p) * 8 - t) * 10);
  const q = Math.floor(lon) - 100, f = lon - Math.floor(lon), u = Math.floor(f * 8), w = Math.floor((f * 8 - u) * 10);
  return `${p}${q}${t}${u}${v}${w}`;
}
function meshSW(code) {
  const p = +code.slice(0, 2), q = +code.slice(2, 4), t = +code[4], u = +code[5], v = +code[6], w = +code[7];
  return [q + 100 + u / 8 + w / 80, p / 1.5 + t / 12 + v / 120];
}
function readMesh(code) {
  if (meshCache.has(code)) return meshCache.get(code);
  const out = [], dir = path.join(PLATEAU, code);
  if (fs.existsSync(dir)) {
    const [w0, s0] = meshSW(code);
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.bin')) continue;
      const b = zlib.gunzipSync(fs.readFileSync(path.join(dir, f)));
      for (let o = 0; o + 9 <= b.length;) {
        const h = b.readFloatLE(o), storeys = b[o + 4], use = b.readUInt16LE(o + 5), n = b.readUInt16LE(o + 7);
        o += 9;
        const ring = new Float64Array(n * 2);
        for (let k = 0; k < n; k++, o += 8) { ring[2 * k] = w0 + b.readInt32LE(o) / 1e7; ring[2 * k + 1] = s0 + b.readInt32LE(o + 4) / 1e7; }
        out.push({ h, storeys, use, ring });
      }
    }
  }
  meshCache.set(code, out);
  return out;
}
// the PLATEAU buildings around a tile (with a halo), in the tile's metres: [{ h, storeys, use, ring: [[x, z]…] }]
export function extraFor(tx, ty, m) {
  const b = tileBounds(14, tx, ty), padLon = (b.e - b.w) * 0.12, padLat = (b.n - b.s) * 0.12;
  const S = tileSize(14), x0 = tx * S, y0 = ty * S, k = m / S;
  const out = [];
  for (let j = Math.floor((b.s - padLat) * 120); j <= Math.floor((b.n + padLat) * 120); j++) {
    for (let i = Math.floor((b.w - padLon) * 80); i <= Math.floor((b.e + padLon) * 80); i++) {
      for (const r of readMesh(meshCode((i + 0.5) / 80, (j + 0.5) / 120))) {
        const ring = [];
        for (let q = 0; q < r.ring.length; q += 2) ring.push([(lonToMx(r.ring[q]) - x0) * k, (latToMy(r.ring[q + 1]) - y0) * k]);
        let x1 = Infinity, x2 = -Infinity, z1 = Infinity, z2 = -Infinity;
        for (const [x, z] of ring) { if (x < x1) x1 = x; if (x > x2) x2 = x; if (z < z1) z1 = z; if (z > z2) z2 = z; }
        if (x2 < -0.12 * m || z2 < -0.12 * m || x1 > 1.12 * m || z1 > 1.12 * m) continue;
        out.push({ ...r, ring });
      }
    }
  }
  return out;
}
// PLATEAU use codes (都市計画基礎調査 建物用途) -> the model's building types (null: decide from the footprint)
export function extraType(use, area) {
  if (use === 411 || use === 415) return area > 330 ? 1 : 0;
  if (use === 412 || use === 414) return 1;
  if (use === 401 || use === 402 || use === 403 || use === 404 || use === 413) return 2;
  if (use === 431 || use === 441 || use === 451 || use === 452) return 3;
  if (use === 421 || use === 422 || use === 453) return 4;
  return area > 330 ? (area > 2500 ? 3 : 1) : 0;
}
// in temple / shrine / castle grounds, every surveyed building but homes, flats and warehouses is a heritage one
export const extraKeepInGrounds = (use) => [411, 412, 414, 431, 441].includes(use);

// ---------------------------------------------------------------- place names
// [kind, rank] of an OSM place of the 'place' layer, or null; kind: 0 city, 1 town, 2 village / suburb / quarter,
// 3 neighbourhood / hamlet / locality, 4 station, 5 peak, 6 temple, 7 shrine, 8 castle / palace, 9 island
export function placeKind(t) {
  let kind, rank = 0;
  if (t.place === 'city') kind = 0; else if (t.place === 'town') kind = 1;
  else if (/^(village|suburb|quarter)$/.test(t.place)) kind = 2;
  else if (/^(neighbourhood|hamlet|locality)$/.test(t.place)) kind = 3;
  else if (/^(island|islet)$/.test(t.place)) kind = 9;
  else if (t.railway) kind = 4;
  else if (t.natural) { kind = 5; rank = parseFloat(t.ele) || 0; }
  else if (t.amenity === 'place_of_worship') { kind = t.religion === 'shinto' ? 7 : 6; rank = t.area || 0; }
  else if (t.historic) { kind = 8; rank = t.area || 0; }
  else return null;
  return [kind, rank];
}
// [name, reading (hiragana), rōmaji, English]
export const placeNames = (t) => [t.name_ja || t.name, t.name_hira || t.name_kana || '', t.name_latn || t.name_rm || '', t.name_en || ''];
