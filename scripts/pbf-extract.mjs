// Offline replacement for the Overpass downloads of fetch-data.mjs: reads a local OpenStreetMap PBF extract
// (e.g. Geofabrik's kansai-latest.osm.pbf) and writes the same files, in the same shapes, to .cache/osm-pbf/.
// Build from them with:  OSM_DIR=.cache/osm-pbf node scripts/build-data.mjs   (or: npm run data:pbf)
//
//   buildings.tsv  lat lon building building:levels height id  (centre of the way's node bbox, like `out center`;
//                  only ways whose centre lies in BBOX; no header)
//   *.json         { elements: [...] } in the Overpass `out tags geom` shape: ways with bounds + full geometry,
//                  relations with bounds + members (way members with geometry, node members with lat/lon)
//
// Selection mirrors the QUERIES of fetch-data.mjs: the same tag filters, and an element is selected when it
// intersects BBOX (a node inside it, or a way segment crossing it; relations through their node or way members).
// Geometry is never clipped. heritage.json: building ways whose centroid lies inside one of the "grounds" areas of
// that query (closed ways and multipolygon relations), even-odd over all rings; a building that is itself such an
// area counts as inside.
//
// Self-contained PBF decoder (node:zlib + a minimal protobuf reader); the file must be sorted by type, then id
// (Geofabrik and osmium files are). Passes: relations (tag candidates) -> nodes (coordinates kept only near BBOX)
// -> ways -> targeted re-reads of the few ways / nodes further out that belong to selected elements.
//
// Data © OpenStreetMap contributors (ODbL 1.0).
// Usage: node scripts/pbf-extract.mjs [path/to.pbf]      (default .cache/pbf/kansai.osm.pbf)

import fs from 'node:fs';
import zlib from 'node:zlib';
import { BBOX } from './lib/geo.mjs';

const PBF = process.argv[2] || '.cache/pbf/kansai.osm.pbf';
const OUT = '.cache/osm-pbf';
const MARGIN = 0.12; // degrees around BBOX whose node coordinates are kept in memory (long rivers, forests)
const CELL = 0.002; // degrees, grid cell of the grounds index (heritage)

const t0 = Date.now();
const lap = (msg) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}`);

// ------------------------------------------------------------------ query filters (keep in sync with fetch-data.mjs)
const RE = {
  roadsNot: /^(footway|path|steps|cycleway|bridleway|corridor|elevator|platform|construction|proposed|bus_stop|track|raceway|escape|via_ferrata|services|rest_area)$/,
  paths: /^(footway|path|steps|pedestrian|track)$/,
  rail: /^(rail|light_rail|tram|narrow_gauge|subway|monorail|funicular|preserved|disused|abandoned)$/,
  waterway: /^(river|canal|stream|ditch|drain|riverbank|dam|weir)$/,
  waterwayRel: /^(river|riverbank)$/,
  reservoir: /^(reservoir|basin)$/,
  landuse: /^(forest|grass|meadow|recreation_ground|cemetery|farmland|orchard|vineyard|religious|village_green|allotments|residential|commercial|retail|industrial|railway|construction|brownfield|greenfield|plant_nursery|military|education)$/,
  landuseRel: /^(forest|grass|meadow|recreation_ground|cemetery|farmland|orchard|religious|residential|commercial|retail|industrial|railway|education)$/,
  leisure: /^(park|garden|pitch|golf_course|playground|track|stadium|sports_centre|nature_reserve|common)$/,
  leisureRel: /^(park|garden|pitch|golf_course|stadium|nature_reserve)$/,
  natural: /^(wood|scrub|grassland|heath|sand|beach|bare_rock|shingle|wetland)$/,
  naturalRel: /^(wood|scrub|grassland|heath|sand|wetland)$/,
  amenity: /^(place_of_worship|school|university|college|kindergarten|hospital|parking|grave_yard)$/,
  amenityRel: /^(place_of_worship|school|university|college|hospital)$/,
  historic: /^(castle|palace|archaeological_site|monument)$/,
  historicRel: /^(castle|palace)$/,
  tourism: /^(attraction|zoo|theme_park|museum)$/,
  tourismRel: /^(attraction|zoo|theme_park)$/,
  manMade: /^(bridge|pier)$/,
  levels: /^([6-9]|[1-9][0-9])$/,
  tower: /^(tower|pagoda)$/,
  castle: /^(castle|palace)$/,
  names: /^(京都御所|仙洞御所|京都御苑|二条城|元離宮二条城|桂離宮|大宮御所)$/,
};
const has = (t, k, re) => t[k] !== undefined && re.test(t[k]);
// output bits; GROUNDS is the first part of the heritage query (`->.g`), HERITAGE the buildings found in it
const ROADS = 1, PATHS = 2, RAIL = 4, WATER = 8, LANDUSE = 16, TALL = 32, GROUNDS = 64, HERITAGE = 128;
const FILES = [['roads.json', ROADS], ['paths.json', PATHS], ['rail.json', RAIL], ['water.json', WATER], ['landuse.json', LANDUSE], ['heritage.json', HERITAGE], ['tall.json', TALL]];
const tallNwr = (t) => has(t, 'man_made', RE.tower) || t.building === 'pagoda' || t['tower:type'] !== undefined;
const grounds = (t) => t.amenity === 'place_of_worship' || t.landuse === 'religious' || has(t, 'historic', RE.castle) || has(t, 'name', RE.names);
function wayFlags(t) {
  let f = 0;
  if (t.highway !== undefined) {
    if (!RE.roadsNot.test(t.highway)) f |= ROADS;
    if (RE.paths.test(t.highway)) f |= PATHS;
  }
  if (has(t, 'railway', RE.rail)) f |= RAIL;
  if (t.natural === 'water' || has(t, 'waterway', RE.waterway) || has(t, 'landuse', RE.reservoir)) f |= WATER;
  if (has(t, 'landuse', RE.landuse) || has(t, 'leisure', RE.leisure) || has(t, 'natural', RE.natural) || has(t, 'amenity', RE.amenity) ||
    has(t, 'historic', RE.historic) || has(t, 'tourism', RE.tourism) || has(t, 'man_made', RE.manMade)) f |= LANDUSE;
  if ((t.building !== undefined && (t.height !== undefined || has(t, 'building:levels', RE.levels))) || tallNwr(t)) f |= TALL;
  if (grounds(t)) f |= GROUNDS;
  return f;
}
function relFlags(t) {
  let f = 0;
  if (t.natural === 'water' || has(t, 'waterway', RE.waterwayRel) || has(t, 'landuse', RE.reservoir)) f |= WATER;
  if (has(t, 'landuse', RE.landuseRel) || has(t, 'leisure', RE.leisureRel) || has(t, 'natural', RE.naturalRel) || has(t, 'amenity', RE.amenityRel) ||
    has(t, 'historic', RE.historicRel) || has(t, 'tourism', RE.tourismRel)) f |= LANDUSE;
  if (tallNwr(t)) f |= TALL;
  if (grounds(t)) f |= GROUNDS;
  return f;
}
// keys that can make a way match any filter above (cheap pre-check before decoding tags)
const WAY_KEYS = new Set(['highway', 'railway', 'natural', 'waterway', 'landuse', 'leisure', 'amenity', 'historic', 'tourism', 'man_made', 'building', 'tower:type', 'name']);
const NODE_KEYS = new Set(['railway', 'public_transport', 'man_made', 'building', 'tower:type']);

// bounding boxes in 1e-7 degree integers; nodes on the edge count as inside (Overpass bbox semantics)
const E7 = (d) => Math.round(d * 1e7);
const BS = E7(BBOX.s), BN = E7(BBOX.n), BW = E7(BBOX.w), BE = E7(BBOX.e);
const MS = E7(BBOX.s - MARGIN), MN = E7(BBOX.n + MARGIN), MW = E7(BBOX.w - MARGIN), ME = E7(BBOX.e + MARGIN);
const inBox = (la, lo) => la >= BS && la <= BN && lo >= BW && lo <= BE;
// x.toFixed(7) for x > 0, but exact binary ties round half to even like C's printf (Overpass' CSV output)
function fixed7(x) {
  const s = x.toFixed(7);
  if (!Number.isInteger(x * 256)) return s; // only multiples of 1/256 can sit exactly on a 7-decimal tie
  const e = x.toFixed(8);
  if (e[e.length - 1] !== '5') return s;
  const down = e.slice(0, -1);
  return +down[down.length - 1] % 2 === 0 ? down : s;
}
// buildings.tsv: fetch-data keeps a centre when it lies in a tile [s, n) x [w, e) of its 4 x 3 grid
const TSV_N = BBOX.s + ((BBOX.n - BBOX.s) * 3) / 3, TSV_E = BBOX.w + ((BBOX.e - BBOX.w) * 4) / 4;

// ------------------------------------------------------------------ protobuf primitives
let B = null; // current buffer
let P = 0; // read position in B
function varint() {
  let b = B[P++];
  if (b < 0x80) return b;
  let r = b & 0x7f;
  b = B[P++]; r |= (b & 0x7f) << 7; if (b < 0x80) return r;
  b = B[P++]; r |= (b & 0x7f) << 14; if (b < 0x80) return r;
  b = B[P++]; r |= (b & 0x7f) << 21; if (b < 0x80) return r;
  let mul = 268435456; // 2^28: continue in floating point (exact up to 2^53)
  for (;;) {
    b = B[P++]; r += (b & 0x7f) * mul;
    if (b < 0x80) return r;
    mul *= 128;
  }
}
const zigzag = (n) => (n < 4294967296 ? (n >>> 1) ^ -(n & 1) : n % 2 ? -(n + 1) / 2 : n / 2);
const int64 = (n) => (n >= 9223372036854775807 ? n - 18446744073709551616 : n);
function skip(wt) {
  if (wt === 0) varint();
  else if (wt === 2) { const l = varint(); P += l; }
  else if (wt === 1) P += 8;
  else if (wt === 5) P += 4;
  else throw new Error(`unsupported protobuf wire type ${wt}`);
}
// packed sint64 delta-coded [s, e) -> out (Float64Array, capacity >= e - s); returns count
function deltas(s, e, out) {
  P = s;
  let v = 0, i = 0;
  while (P < e) { v += zigzag(varint()); out[i++] = v; }
  return i;
}

// ------------------------------------------------------------------ file, blobs, blocks
const fd = fs.openSync(PBF, 'r');
const FILE_SIZE = fs.fstatSync(fd).size;

function indexBlobs() {
  const list = [];
  const hb = Buffer.alloc(65536);
  for (let pos = 0; pos < FILE_SIZE;) {
    if (fs.readSync(fd, hb, 0, 4, pos) !== 4) throw new Error(`${PBF}: truncated at ${pos}`);
    const hlen = hb.readUInt32BE(0);
    if (hlen > hb.length) throw new Error(`${PBF}: bad BlobHeader at ${pos}`);
    fs.readSync(fd, hb, 0, hlen, pos + 4);
    B = hb; P = 0;
    let type = '', size = 0;
    while (P < hlen) {
      const key = varint(), f = key >>> 3, wt = key & 7;
      if (f === 1 && wt === 2) { const l = varint(); type = hb.toString('utf8', P, P + l); P += l; }
      else if (f === 3 && wt === 0) size = varint();
      else skip(wt);
    }
    list.push({ type, off: pos + 4 + hlen, len: size });
    pos += 4 + hlen + size;
  }
  return list;
}

let rbuf = Buffer.allocUnsafe(1 << 24);
let inflated = 0;
function readBlob(b) {
  if (b.len > rbuf.length) rbuf = Buffer.allocUnsafe(b.len);
  fs.readSync(fd, rbuf, 0, b.len, b.off);
  B = rbuf; P = 0;
  let raw = null, z = null, codec = 0;
  while (P < b.len) {
    const key = varint(), f = key >>> 3, wt = key & 7;
    if (wt !== 2) { skip(wt); continue; }
    const l = varint();
    if (f === 1) raw = [P, P + l];
    else if (f >= 3) { z = [P, P + l]; codec = f; }
    P += l;
  }
  let data;
  if (raw) data = Buffer.from(rbuf.subarray(raw[0], raw[1]));
  else if (codec === 3) data = zlib.inflateSync(rbuf.subarray(z[0], z[1]));
  else if (codec === 7 && zlib.zstdDecompressSync) data = zlib.zstdDecompressSync(rbuf.subarray(z[0], z[1]));
  else throw new Error(`${PBF}: unsupported blob compression (field ${codec}); re-encode with zlib (osmium cat)`);
  inflated += data.length;
  return data;
}

// current PrimitiveBlock: string table (decoded lazily), coordinate transform, primitive groups
let D = null;
let strOff = new Int32Array(1 << 16), nStr = 0, strCache = [], keyHit = new Uint8Array(1 << 15);
let gran = 100, latOff = 0, lonOff = 0, plainCoords = true;
const groups = [];
function openBlock(data) {
  D = data; B = data; P = 0;
  groups.length = 0; gran = 100; latOff = 0; lonOff = 0;
  let s0 = 0, s1 = 0;
  while (P < data.length) {
    const key = varint(), f = key >>> 3, wt = key & 7;
    if (wt === 2) {
      const l = varint();
      if (f === 1) { s0 = P; s1 = P + l; } else if (f === 2) groups.push(P, P + l);
      P += l;
    } else if (wt === 0) {
      const v = varint();
      if (f === 17) gran = v; else if (f === 19) latOff = int64(v); else if (f === 20) lonOff = int64(v);
    } else skip(wt);
  }
  plainCoords = gran === 100 && latOff === 0 && lonOff === 0;
  nStr = 0;
  P = s0;
  while (P < s1) {
    const key = varint(), wt = key & 7;
    if (wt !== 2) { skip(wt); continue; }
    const l = varint();
    if (2 * nStr + 2 > strOff.length) { const a = new Int32Array(strOff.length * 2); a.set(strOff); strOff = a; }
    strOff[2 * nStr] = P; strOff[2 * nStr + 1] = P + l; nStr++;
    P += l;
  }
  strCache = new Array(nStr);
  if (keyHit.length < nStr) keyHit = new Uint8Array(nStr * 2);
  keyHit.fill(0, 0, nStr);
}
const str = (i) => strCache[i] ?? (strCache[i] = D.toString('utf8', strOff[2 * i], strOff[2 * i + 1]));
// does any key in the packed key list [k0, k1) belong to `keys`? (keyHit caches 1 = no, 2 = yes per string)
function anyKey(k0, k1, keys) {
  P = k0;
  while (P < k1) {
    const k = varint();
    let h = keyHit[k];
    if (!h) keyHit[k] = h = keys.has(str(k)) ? 2 : 1;
    if (h === 2) return true;
  }
  return false;
}
function tagsOf(k0, k1, v0, v1) {
  const t = {};
  let pk = k0, pv = v0;
  while (pk < k1 && pv < v1) {
    P = pk; const k = varint(); pk = P;
    P = pv; const v = varint(); pv = P;
    const ks = str(k);
    if (ks !== '__proto__') t[ks] = str(v);
  }
  return t;
}
// dense-node keys_vals [s, e) -> tags
function kvTags(s, e) {
  const t = {};
  P = s;
  while (P < e) {
    const k = varint();
    if (k === 0) break;
    const ks = str(k), v = varint();
    if (ks !== '__proto__') t[ks] = str(v);
  }
  return t;
}
const toE7 = (raw, off) => (plainCoords ? raw : Math.round((off + gran * raw) / 100));

// kind of the first primitive group of an OSMData blob: 0 nodes, 1 ways, 2 relations, 3 other
function blobKind(b) {
  openBlock(readBlob(b));
  if (!groups.length) return 3;
  P = groups[0];
  const f = varint() >>> 3;
  return f === 1 || f === 2 ? 0 : f === 3 ? 1 : f === 4 ? 2 : 3;
}

// iterate the messages of field `field` in all groups of the current block: fn(start, end)
function eachMessage(field, fn) {
  for (let g = 0; g < groups.length; g += 2) {
    let p = groups[g];
    const ge = groups[g + 1];
    while (p < ge) {
      P = p;
      const key = varint(), f = key >>> 3, wt = key & 7;
      if (wt !== 2) { skip(wt); p = P; continue; }
      const l = varint(), s = P;
      p = s + l;
      if (f === field) fn(s, p);
      else if (field === 3 && (f === 1 || f === 2)) throw new Error(`${PBF}: not sorted by type then id (run: osmium sort)`);
    }
  }
}

// ------------------------------------------------------------------ node coordinate store (sorted ids, 1e-7 deg ints)
const store = {
  n: 0,
  ids: new Float64Array(1 << 20),
  lat: new Int32Array(1 << 20),
  lon: new Int32Array(1 << 20),
  start: null,
  nb: 0,
  push(id, la, lo) {
    if (this.n === this.ids.length) {
      const c = this.n * 2;
      const ids = new Float64Array(c); ids.set(this.ids); this.ids = ids;
      const a = new Int32Array(c); a.set(this.lat); this.lat = a;
      const o = new Int32Array(c); o.set(this.lon); this.lon = o;
    }
    this.ids[this.n] = id; this.lat[this.n] = la; this.lon[this.n] = lo; this.n++;
  },
  // bucket index: ids / 4096 -> first slot, so a lookup is one bucket probe plus a short binary search
  finish() {
    const n = this.n, ids = this.ids;
    this.nb = n ? Math.floor(ids[n - 1] / 4096) + 1 : 0;
    const start = (this.start = new Uint32Array(this.nb + 1));
    let i = 0;
    for (let b = 0; b < this.nb; b++) {
      start[b] = i;
      while (i < n && Math.floor(ids[i] / 4096) === b) i++;
    }
    start[this.nb] = n;
  },
  get(id) {
    const b = Math.floor(id / 4096);
    if (b >= this.nb) return -1;
    let lo = this.start[b], hi = this.start[b + 1];
    const ids = this.ids;
    while (lo < hi) {
      const m = (lo + hi) >>> 1, v = ids[m];
      if (v < id) lo = m + 1; else if (v > id) hi = m; else return m;
    }
    return -1;
  },
};
const far = new Map(); // node id -> [lat, lon] for the few nodes outside the margin that selected elements use
function coordOf(id) {
  const i = store.get(id);
  if (i >= 0) return [store.lat[i], store.lon[i]];
  return far.get(id);
}

// growable typed arrays
class Vec {
  constructor(Type, cap = 1 << 16) { this.Type = Type; this.a = new Type(cap); this.n = 0; }
  push(v) {
    if (this.n === this.a.length) { const a = new this.Type(this.n * 2); a.set(this.a); this.a = a; }
    this.a[this.n++] = v;
  }
}

// ------------------------------------------------------------------ geometry helpers
// does segment (a -> b) touch the box? (Liang–Barsky)
function segHitsBox(la0, lo0, la1, lo1) {
  if ((la0 < BS && la1 < BS) || (la0 > BN && la1 > BN) || (lo0 < BW && lo1 < BW) || (lo0 > BE && lo1 > BE)) return false;
  let u0 = 0, u1 = 1;
  const dla = la1 - la0, dlo = lo1 - lo0;
  const clip = (p, q) => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) { if (r > u1) return false; if (r > u0) u0 = r; }
    else { if (r < u0) return false; if (r < u1) u1 = r; }
    return true;
  };
  return clip(-dlo, lo0 - BW) && clip(dlo, BE - lo0) && clip(-dla, la0 - BS) && clip(dla, BN - la0);
}
// way (store indices, -1 = unknown node) intersects BBOX: a node inside or a segment crossing it
function wayHitsBox(idx, n) {
  const LA = store.lat, LO = store.lon;
  for (let i = 0; i < n; i++) { const k = idx[i]; if (k >= 0 && inBox(LA[k], LO[k])) return true; }
  for (let i = 0; i + 1 < n; i++) {
    const a = idx[i], b = idx[i + 1];
    if (a >= 0 && b >= 0 && segHitsBox(LA[a], LO[a], LA[b], LO[b])) return true;
  }
  return false;
}
// even-odd point in polygon over all rings (each ring: Float64Array [lat, lon, lat, lon, ...], closed or not)
function insideRings(rings, la, lo) {
  let c = false;
  for (const r of rings) {
    const n = r.length / 2;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const ai = r[2 * i], oi = r[2 * i + 1], aj = r[2 * j], oj = r[2 * j + 1];
      if ((ai > la) !== (aj > la) && lo < ((oj - oi) * (la - ai)) / (aj - ai) + oi) c = !c;
    }
  }
  return c;
}
// joins member ways (arrays of node ids) into closed rings by shared end nodes; open leftovers are dropped
function assembleRings(lists) {
  const rings = [], open = [];
  for (const l of lists) {
    if (l.length >= 4 && l[0] === l[l.length - 1]) rings.push(l);
    else if (l.length >= 2) open.push(Array.from(l));
  }
  while (open.length) {
    let ring = open.pop();
    for (let grew = true; grew && ring[0] !== ring[ring.length - 1];) {
      grew = false;
      const end = ring[ring.length - 1];
      for (let i = 0; i < open.length; i++) {
        const o = open[i];
        if (o[0] === end) ring = ring.concat(o.slice(1));
        else if (o[o.length - 1] === end) ring = ring.concat(o.slice(0, -1).reverse());
        else continue;
        open.splice(i, 1); grew = true; break;
      }
    }
    if (ring.length >= 4 && ring[0] === ring[ring.length - 1]) rings.push(ring);
  }
  return rings;
}
const ringCoords = (ids) => {
  const out = [];
  for (const id of ids) { const c = coordOf(id); if (c) out.push(c[0], c[1]); }
  return Float64Array.from(out);
};

// ------------------------------------------------------------------ 0. index + header
const blobs = indexBlobs();
const data = blobs.filter((b) => b.type === 'OSMData');
{
  const hdr = blobs.find((b) => b.type === 'OSMHeader');
  if (!hdr) throw new Error(`${PBF}: no OSMHeader`);
  const d = readBlob(hdr);
  B = d; P = 0;
  const required = [], optional = [];
  let ts = 0, program = '';
  while (P < d.length) {
    const key = varint(), f = key >>> 3, wt = key & 7;
    if (wt === 2 && (f === 4 || f === 5 || f === 16)) {
      const l = varint(), s = d.toString('utf8', P, P + l); P += l;
      (f === 4 ? required : f === 5 ? optional : []).push(s);
      if (f === 16) program = s;
    } else if (wt === 0 && f === 32) ts = varint();
    else skip(wt);
  }
  for (const r of required) if (!/^(OsmSchema-V0\.6|DenseNodes)$/.test(r)) throw new Error(`${PBF}: unsupported required feature ${r}`);
  if (!optional.includes('Sort.Type_then_ID')) console.warn('  PBF header does not declare Sort.Type_then_ID; the order is checked while reading');
  console.log(`${PBF}: ${(FILE_SIZE / 1e6).toFixed(0)} MB, ${data.length} data blobs, ${program}${ts ? `, data as of ${new Date(ts * 1000).toISOString()}` : ''}`);
}
// sorted by type: find where ways and relations start (binary search on the kind of each blob's first group)
const firstOf = (kind) => {
  let lo = 0, hi = data.length;
  while (lo < hi) { const m = (lo + hi) >>> 1; if (blobKind(data[m]) < kind) lo = m + 1; else hi = m; }
  return lo;
};
const W0 = firstOf(1), R0 = firstOf(2);
lap(`index: ${data.length} blobs (nodes 0..${W0 - 1}, ways ${W0}..${R0 - 1}, relations ${R0}..${data.length - 1})`);

// ------------------------------------------------------------------ 1. relations: tag candidates
const cand = []; // { id, tags, flags, types: Uint8Array, refs: Float64Array, roles: string[] }
const memberWays = new Set();
{
  let nRel = 0;
  const M = new Float64Array(1 << 20);
  for (let bi = R0; bi < data.length; bi++) {
    openBlock(readBlob(data[bi]));
    eachMessage(4, (s, e) => {
      nRel++;
      let id = 0, k0 = 0, k1 = 0, v0 = 0, v1 = 0, r0 = 0, r1 = 0, m0 = 0, m1 = 0, y0 = 0, y1 = 0;
      P = s;
      while (P < e) {
        const key = varint(), f = key >>> 3, wt = key & 7;
        if (f === 1 && wt === 0) { id = varint(); continue; }
        if (wt !== 2) { skip(wt); continue; }
        const l = varint(), a = P, z = P + l;
        if (f === 2) { k0 = a; k1 = z; } else if (f === 3) { v0 = a; v1 = z; } else if (f === 8) { r0 = a; r1 = z; } else if (f === 9) { m0 = a; m1 = z; } else if (f === 10) { y0 = a; y1 = z; }
        P = z;
      }
      const tags = tagsOf(k0, k1, v0, v1);
      const flags = relFlags(tags);
      if (!flags) return;
      const n = deltas(m0, m1, M);
      const refs = M.slice(0, n), types = new Uint8Array(n), roles = new Array(n);
      P = y0; for (let i = 0; i < n && P < y1; i++) types[i] = varint();
      P = r0; for (let i = 0; i < n && P < r1; i++) roles[i] = varint();
      for (let i = 0; i < n; i++) {
        roles[i] = roles[i] === undefined ? '' : str(roles[i]);
        if (types[i] === 1) memberWays.add(refs[i]);
      }
      cand.push({ id, tags, flags, types, refs, roles });
    });
  }
  lap(`relations: ${nRel} read, ${cand.length} match a filter (${memberWays.size} member ways)`);
}

// ------------------------------------------------------------------ 2. nodes: coordinates near BBOX, tall.json nodes
const nodeRanges = []; // [blob index, first id, last id]
const tallNodes = [];
const stationNodes = []; // railway stations, halts and stops (stations.json, for the train simulator)
const stationNode = (t) => /^(station|halt|tram_stop|stop)$/.test(t.railway || '') || (t.public_transport === 'station' && t.name !== undefined);
{
  let ID = new Float64Array(1 << 16), LA = new Float64Array(1 << 16), LO = new Float64Array(1 << 16);
  let nNodes = 0, lastId = -Infinity;
  const dense = (s, e) => {
    let a0 = 0, a1 = 0, b0 = 0, b1 = 0, c0 = 0, c1 = 0, k0 = 0, k1 = 0;
    P = s;
    while (P < e) {
      const key = varint(), f = key >>> 3, wt = key & 7;
      if (wt !== 2) { skip(wt); continue; }
      const l = varint(), a = P, z = P + l;
      if (f === 1) { a0 = a; a1 = z; } else if (f === 8) { b0 = a; b1 = z; } else if (f === 9) { c0 = a; c1 = z; } else if (f === 10) { k0 = a; k1 = z; }
      P = z;
    }
    const cap = Math.max(a1 - a0, b1 - b0, c1 - c0);
    if (cap > ID.length) { ID = new Float64Array(cap); LA = new Float64Array(cap); LO = new Float64Array(cap); }
    const n = deltas(a0, a1, ID);
    deltas(b0, b1, LA); deltas(c0, c1, LO);
    if (n && ID[0] <= lastId) throw new Error(`${PBF}: nodes not sorted by id (run: osmium sort)`);
    let pk = k0;
    for (let i = 0; i < n; i++) {
      const ks = pk;
      if (pk < k1) { P = pk; while (varint() !== 0) varint(); pk = P; }
      const la = toE7(LA[i], latOff), lo = toE7(LO[i], lonOff);
      if (la < MS || la > MN || lo < MW || lo > ME) continue;
      store.push(ID[i], la, lo);
      if (pk - ks > 1 && inBox(la, lo)) {
        P = ks;
        let interesting = false;
        while (P < pk) { const k = varint(); if (k === 0) break; varint(); if (NODE_KEYS.has(str(k))) interesting = true; }
        if (interesting) { const t = kvTags(ks, pk); if (tallNwr(t)) tallNodes.push({ id: ID[i], la, lo, tags: t }); if (stationNode(t)) stationNodes.push({ id: ID[i], la, lo, tags: t }); }
      }
    }
    nNodes += n;
    if (n) lastId = ID[n - 1];
    return n ? [ID[0], ID[n - 1]] : null;
  };
  // plain (non-dense) nodes, rare in practice
  const plain = (s, e) => {
    let id = 0, la = 0, lo = 0, k0 = 0, k1 = 0, v0 = 0, v1 = 0;
    P = s;
    while (P < e) {
      const key = varint(), f = key >>> 3, wt = key & 7;
      if (f === 1 && wt === 0) id = zigzag(varint());
      else if (f === 8 && wt === 0) la = zigzag(varint());
      else if (f === 9 && wt === 0) lo = zigzag(varint());
      else if (wt === 2 && (f === 2 || f === 3)) { const l = varint(); if (f === 2) { k0 = P; k1 = P + l; } else { v0 = P; v1 = P + l; } P += l; }
      else skip(wt);
    }
    if (id <= lastId) throw new Error(`${PBF}: nodes not sorted by id (run: osmium sort)`);
    lastId = id; nNodes++;
    la = toE7(la, latOff); lo = toE7(lo, lonOff);
    if (la < MS || la > MN || lo < MW || lo > ME) return;
    store.push(id, la, lo);
    if (inBox(la, lo) && k1 > k0) { const t = tagsOf(k0, k1, v0, v1); if (tallNwr(t)) tallNodes.push({ id, la, lo, tags: t }); if (stationNode(t)) stationNodes.push({ id, la, lo, tags: t }); }
  };
  for (let bi = 0; bi < W0; bi++) {
    openBlock(readBlob(data[bi]));
    const firstId = lastId;
    let lo = Infinity;
    for (let g = 0; g < groups.length; g += 2) {
      let p = groups[g];
      const ge = groups[g + 1];
      while (p < ge) {
        P = p;
        const key = varint(), f = key >>> 3, wt = key & 7;
        if (wt !== 2) { skip(wt); p = P; continue; }
        const l = varint(), s = P;
        p = s + l;
        if (f === 2) { const r = dense(s, p); if (r && r[0] < lo) lo = r[0]; }
        else if (f === 1) { plain(s, p); if (lastId < lo) lo = lastId; }
        else if (f === 3 || f === 4) throw new Error(`${PBF}: not sorted by type then id (run: osmium sort)`);
      }
    }
    if (lastId > firstId) nodeRanges.push([bi, lo, lastId]);
  }
  store.finish();
  lap(`nodes: ${nNodes} read, ${store.n} kept within ${MARGIN}° of the bbox, ${tallNodes.length} tall.json nodes`);
}

// ------------------------------------------------------------------ 3. ways
const wayRanges = []; // [blob index, first id, last id]
const selWays = new Map(); // id -> { id, tags, refs, flags }
const memberRefs = new Map(); // member way of a candidate relation (near BBOX) -> refs
const memberHit = new Set(); // ... that intersects BBOX
const tsv = [];
const hb = { ids: new Vec(Float64Array), off: new Vec(Uint32Array), lat: new Vec(Int32Array, 1 << 20), lon: new Vec(Int32Array, 1 << 20), cla: new Vec(Float64Array), clo: new Vec(Float64Array) };
{
  let REF = new Float64Array(1 << 16), IDX = new Int32Array(1 << 16);
  let nWays = 0, nNear = 0, lastId = -Infinity;
  const clean = (v) => (v === undefined ? '' : v.replace(/[\t\r\n]/g, ' '));
  const way = (s, e) => {
    let id = 0, k0 = 0, k1 = 0, v0 = 0, v1 = 0, r0 = 0, r1 = 0;
    P = s;
    while (P < e) {
      const key = varint(), f = key >>> 3, wt = key & 7;
      if (f === 1 && wt === 0) { id = varint(); continue; }
      if (wt !== 2) { skip(wt); continue; }
      const l = varint(), a = P, z = P + l;
      if (f === 2) { k0 = a; k1 = z; } else if (f === 3) { v0 = a; v1 = z; } else if (f === 8) { r0 = a; r1 = z; }
      P = z;
    }
    nWays++;
    if (id <= lastId) throw new Error(`${PBF}: ways not sorted by id (run: osmium sort)`);
    lastId = id;
    const member = memberWays.has(id);
    const interesting = k1 > k0 && anyKey(k0, k1, WAY_KEYS);
    if (!member && !interesting) return;
    if (r1 - r0 > REF.length) { REF = new Float64Array(r1 - r0); IDX = new Int32Array(r1 - r0); }
    const n = deltas(r0, r1, REF);
    let known = 0;
    for (let i = 0; i < n; i++) { const k = store.get(REF[i]); IDX[i] = k; if (k >= 0) known++; }
    if (!known) return; // entirely outside the margin: cannot touch BBOX
    nNear++;
    const tags = interesting ? tagsOf(k0, k1, v0, v1) : null;
    const flags = tags ? wayFlags(tags) : 0;
    const hit = flags || member ? wayHitsBox(IDX, n) : false;
    if (flags && hit) selWays.set(id, { id, tags, refs: REF.slice(0, n), flags });
    if (member) { memberRefs.set(id, REF.slice(0, n)); if (hit) memberHit.add(id); }
    if (!tags || tags.building === undefined) return;
    // building: centre for buildings.tsv, footprint for the heritage test
    const LA = store.lat, LO = store.lon;
    let s0 = Infinity, n0 = -Infinity, w0 = Infinity, e0 = -Infinity;
    hb.ids.push(id); hb.off.push(hb.lat.n);
    for (let i = 0; i < n; i++) {
      const k = IDX[i];
      if (k < 0) continue;
      const la = LA[k], lo = LO[k];
      if (la < s0) s0 = la; if (la > n0) n0 = la; if (lo < w0) w0 = lo; if (lo > e0) e0 = lo;
      hb.lat.push(la); hb.lon.push(lo);
    }
    // centroid (area-weighted for closed rings, vertex mean otherwise), relative to the first vertex
    const o = hb.off.a[hb.off.n - 1], m = hb.lat.n - o;
    const fla = hb.lat.a[o], flo = hb.lon.a[o];
    let A = 0, cx = 0, cy = 0, mx = 0, my = 0;
    for (let i = 0; i < m; i++) {
      const x = hb.lon.a[o + i] - flo, y = hb.lat.a[o + i] - fla;
      mx += x; my += y;
      if (i + 1 < m) {
        const x2 = hb.lon.a[o + i + 1] - flo, y2 = hb.lat.a[o + i + 1] - fla, c = x * y2 - x2 * y;
        A += c; cx += (x + x2) * c; cy += (y + y2) * c;
      }
    }
    const closed = n >= 4 && REF[0] === REF[n - 1] && known === n;
    if (closed && Math.abs(A) > 1e-9) { hb.clo.push(flo + cx / (3 * A)); hb.cla.push(fla + cy / (3 * A)); }
    else { hb.clo.push(flo + mx / m); hb.cla.push(fla + my / m); }
    if (known < n) return; // partly beyond the margin: its centre cannot be in BBOX
    // average in degrees as Overpass does (it stores latitude + 90), so the 7th decimal rounds identically
    const cla = fixed7(((s0 + 9e8) / 1e7 - 90 + ((n0 + 9e8) / 1e7 - 90)) / 2), clo = fixed7((w0 / 1e7 + e0 / 1e7) / 2);
    if (+cla >= BBOX.s && +cla < TSV_N && +clo >= BBOX.w && +clo < TSV_E) {
      tsv.push(`${cla}\t${clo}\t${clean(tags.building)}\t${clean(tags['building:levels'])}\t${clean(tags.height)}\t${id}`);
    }
  };
  for (let bi = W0; bi < R0; bi++) {
    openBlock(readBlob(data[bi]));
    const first = lastId;
    let lo = Infinity;
    eachMessage(3, (s, e) => { way(s, e); if (lastId < lo) lo = lastId; });
    if (lastId > first) wayRanges.push([bi, lo, lastId]);
  }
  lap(`ways: ${nWays} read, ${nNear} near the bbox, ${selWays.size} selected, ${hb.ids.n} buildings near, ${tsv.length} building centres in the bbox`);
}

// ------------------------------------------------------------------ targeted re-reads (blobs whose id range holds a wanted id)
function blobsFor(ranges, ids) {
  const sorted = Float64Array.from(ids).sort();
  const out = [];
  let j = 0;
  for (const [bi, lo, hi] of ranges) {
    while (j < sorted.length && sorted[j] < lo) j++;
    if (j < sorted.length && sorted[j] <= hi) out.push(bi);
  }
  return out;
}
function rereadWays(ids) { // -> Map id -> { tags, refs }
  const want = new Set(ids), got = new Map();
  if (!want.size) return got;
  let M = new Float64Array(1 << 16);
  for (const bi of blobsFor(wayRanges, want)) {
    openBlock(readBlob(data[bi]));
    eachMessage(3, (s, e) => {
      let id = 0, k0 = 0, k1 = 0, v0 = 0, v1 = 0, r0 = 0, r1 = 0;
      P = s;
      while (P < e) {
        const key = varint(), f = key >>> 3, wt = key & 7;
        if (f === 1 && wt === 0) { id = varint(); continue; }
        if (wt !== 2) { skip(wt); continue; }
        const l = varint(), a = P, z = P + l;
        if (f === 2) { k0 = a; k1 = z; } else if (f === 3) { v0 = a; v1 = z; } else if (f === 8) { r0 = a; r1 = z; }
        P = z;
      }
      if (!want.has(id)) return;
      if (r1 - r0 > M.length) M = new Float64Array(r1 - r0);
      const n = deltas(r0, r1, M);
      got.set(id, { tags: tagsOf(k0, k1, v0, v1), refs: M.slice(0, n) });
    });
  }
  return got;
}
function rereadNodes(ids) { // fills `far`
  const want = new Set(ids);
  if (!want.size) return 0;
  let ID = new Float64Array(1 << 16), LA = new Float64Array(1 << 16), LO = new Float64Array(1 << 16);
  const todo = blobsFor(nodeRanges, want);
  for (const bi of todo) {
    openBlock(readBlob(data[bi]));
    eachMessage(2, (s, e) => {
      let a0 = 0, a1 = 0, b0 = 0, b1 = 0, c0 = 0, c1 = 0;
      P = s;
      while (P < e) {
        const key = varint(), f = key >>> 3, wt = key & 7;
        if (wt !== 2) { skip(wt); continue; }
        const l = varint(), a = P, z = P + l;
        if (f === 1) { a0 = a; a1 = z; } else if (f === 8) { b0 = a; b1 = z; } else if (f === 9) { c0 = a; c1 = z; }
        P = z;
      }
      const cap = Math.max(a1 - a0, b1 - b0, c1 - c0);
      if (cap > ID.length) { ID = new Float64Array(cap); LA = new Float64Array(cap); LO = new Float64Array(cap); }
      const n = deltas(a0, a1, ID);
      deltas(b0, b1, LA); deltas(c0, c1, LO);
      for (let i = 0; i < n; i++) if (want.has(ID[i])) far.set(ID[i], [toE7(LA[i], latOff), toE7(LO[i], lonOff)]);
    });
    eachMessage(1, (s, e) => {
      let id = 0, la = 0, lo = 0;
      P = s;
      while (P < e) {
        const key = varint(), f = key >>> 3, wt = key & 7;
        if (f === 1 && wt === 0) id = zigzag(varint()); else if (f === 8 && wt === 0) la = zigzag(varint()); else if (f === 9 && wt === 0) lo = zigzag(varint()); else skip(wt);
      }
      if (want.has(id)) far.set(id, [toE7(la, latOff), toE7(lo, lonOff)]);
    });
  }
  return todo.length;
}

// ------------------------------------------------------------------ 4. relations intersecting BBOX
const selRels = [];
{
  for (const r of cand) {
    let hit = false;
    for (let i = 0; i < r.refs.length && !hit; i++) {
      if (r.types[i] === 1) hit = memberHit.has(r.refs[i]);
      else if (r.types[i] === 0) { const k = store.get(r.refs[i]); hit = k >= 0 && inBox(store.lat[k], store.lon[k]); }
    }
    if (hit) selRels.push(r);
  }
  // member ways entirely beyond the margin (long rivers, big forests): fetch their node lists
  const missing = new Set();
  for (const r of selRels) for (let i = 0; i < r.refs.length; i++) if (r.types[i] === 1 && !memberRefs.has(r.refs[i])) missing.add(r.refs[i]);
  const got = rereadWays(missing);
  for (const [id, w] of got) memberRefs.set(id, w.refs);
  lap(`relations: ${selRels.length} intersect the bbox; ${got.size}/${missing.size} member ways beyond the margin re-read`);
}

// ------------------------------------------------------------------ 5. heritage: buildings inside the grounds areas
// Grounds = the ways/relations of the heritage query's first part that intersect BBOX and form areas (closed ways,
// multipolygon relations). A building is inside when its centroid is (even-odd over all rings of the area).
const heritageIds = new Set();
{
  const areas = []; // { rings: Float64Array[], s, n, w, e }
  const groundsWayIds = new Set();
  const addArea = (idRings) => {
    const rings = idRings.map(ringCoords).filter((r) => r.length >= 6);
    if (!rings.length) return;
    let s = Infinity, n = -Infinity, w = Infinity, e = -Infinity;
    for (const r of rings) for (let i = 0; i < r.length; i += 2) {
      if (r[i] < s) s = r[i]; if (r[i] > n) n = r[i]; if (r[i + 1] < w) w = r[i + 1]; if (r[i + 1] > e) e = r[i + 1];
    }
    areas.push({ rings, s, n, w, e });
  };
  for (const w of selWays.values()) {
    if (!(w.flags & GROUNDS)) continue;
    const r = w.refs;
    if (r.length >= 4 && r[0] === r[r.length - 1]) { groundsWayIds.add(w.id); addArea([r]); }
  }
  let nRelAreas = 0;
  for (const r of selRels) {
    if (!(r.flags & GROUNDS) || !/^(multipolygon|boundary)$/.test(r.tags.type || '')) continue;
    const lists = [];
    for (let i = 0; i < r.refs.length; i++) {
      if (r.types[i] === 1 && /^(outer|inner|)$/.test(r.roles[i]) && memberRefs.has(r.refs[i])) lists.push(memberRefs.get(r.refs[i]));
    }
    const rings = assembleRings(lists);
    if (rings.length) { addArea(rings); nRelAreas++; }
  }
  // grid index over the areas' bounding boxes
  const C = E7(CELL), gx = (lo) => Math.floor((lo - MW) / C), gy = (la) => Math.floor((la - MS) / C);
  const GW = gx(ME) + 1, GH = gy(MN) + 1;
  const grid = new Map();
  areas.forEach((a, ai) => {
    for (let y = Math.max(0, gy(a.s)); y <= Math.min(GH - 1, gy(a.n)); y++) for (let x = Math.max(0, gx(a.w)); x <= Math.min(GW - 1, gx(a.e)); x++) {
      const k = y * GW + x;
      let l = grid.get(k);
      if (!l) grid.set(k, (l = []));
      l.push(ai);
    }
  });
  const inAnyArea = (la, lo) => {
    const x = gx(lo), y = gy(la);
    if (x < 0 || y < 0 || x >= GW || y >= GH) return false;
    const l = grid.get(y * GW + x);
    if (!l) return false;
    for (const ai of l) {
      const a = areas[ai];
      if (la >= a.s && la <= a.n && lo >= a.w && lo <= a.e && insideRings(a.rings, la, lo)) return true;
    }
    return false;
  };
  let anyNode = 0;
  for (let b = 0; b < hb.ids.n; b++) {
    const id = hb.ids.a[b];
    const byCentroid = groundsWayIds.has(id) || inAnyArea(hb.cla.a[b], hb.clo.a[b]);
    if (byCentroid) heritageIds.add(id);
    // for comparison only: Overpass' area filter also returns buildings that merely reach into an area
    const o0 = hb.off.a[b], o1 = b + 1 < hb.ids.n ? hb.off.a[b + 1] : hb.lat.n;
    let some = byCentroid;
    for (let i = o0; i < o1 && !some; i++) some = inAnyArea(hb.lat.a[i], hb.lon.a[i]);
    if (some) anyNode++;
  }
  lap(`heritage: ${areas.length} grounds areas (${groundsWayIds.size} ways, ${nRelAreas} multipolygons), ${heritageIds.size} buildings by centroid (${anyNode} with any node inside)`);
}

// ------------------------------------------------------------------ 6. geometry: re-read heritage ways, then far nodes
const heritageWays = new Map(); // id -> { id, tags, refs, flags }
{
  const need = [];
  for (const id of heritageIds) {
    const w = selWays.get(id);
    if (w) { w.flags |= HERITAGE; heritageWays.set(id, w); } else need.push(id);
  }
  const got = rereadWays(need);
  for (const [id, w] of got) heritageWays.set(id, { id, tags: w.tags, refs: w.refs, flags: HERITAGE });
  // nodes used by selected elements but outside the margin
  const missing = new Set();
  const want = (id) => { if (store.get(id) < 0) missing.add(id); };
  for (const w of selWays.values()) if (w.flags & ~GROUNDS) for (const id of w.refs) want(id);
  for (const w of heritageWays.values()) for (const id of w.refs) want(id);
  for (const r of selRels) {
    if (!(r.flags & ~GROUNDS)) continue;
    for (let i = 0; i < r.refs.length; i++) {
      if (r.types[i] === 0) want(r.refs[i]);
      else if (r.types[i] === 1 && memberRefs.has(r.refs[i])) for (const id of memberRefs.get(r.refs[i])) want(id);
    }
  }
  const nb = rereadNodes(missing);
  lap(`geometry: ${got.size} heritage ways re-read; ${far.size}/${missing.size} nodes beyond the margin fetched from ${nb} blobs`);
}

// ------------------------------------------------------------------ 7. output
fs.mkdirSync(OUT, { recursive: true });
let lostNodes = 0;
const f7 = (v) => v / 1e7;
// geometry JSON of a node list + its bounds
function geom(refs, bb) {
  const parts = [];
  for (const id of refs) {
    const c = coordOf(id);
    if (!c) { lostNodes++; continue; }
    const [la, lo] = c;
    if (la < bb[0]) bb[0] = la; if (lo < bb[1]) bb[1] = lo; if (la > bb[2]) bb[2] = la; if (lo > bb[3]) bb[3] = lo;
    parts.push(`{"lat":${f7(la)},"lon":${f7(lo)}}`);
  }
  return `[${parts.join(',')}]`;
}
const boundsJSON = (bb) => `{"minlat":${f7(bb[0])},"minlon":${f7(bb[1])},"maxlat":${f7(bb[2])},"maxlon":${f7(bb[3])}}`;
const cache = new Map();
function wayJSON(w) {
  const key = `w${w.id}`;
  let s = cache.get(key);
  if (s) return s;
  const bb = [Infinity, Infinity, -Infinity, -Infinity];
  const g = geom(w.refs, bb);
  s = `{"type":"way","id":${w.id},"bounds":${boundsJSON(bb)},"geometry":${g},"tags":${JSON.stringify(w.tags)}}`;
  cache.set(key, s);
  return s;
}
function relJSON(r) {
  const key = `r${r.id}`;
  let s = cache.get(key);
  if (s) return s;
  const bb = [Infinity, Infinity, -Infinity, -Infinity];
  const members = [];
  const T = ['node', 'way', 'relation'];
  for (let i = 0; i < r.refs.length; i++) {
    const ref = r.refs[i], role = JSON.stringify(r.roles[i] ?? '');
    const head = `{"type":"${T[r.types[i]] || 'relation'}","ref":${ref},"role":${role}`;
    if (r.types[i] === 1 && memberRefs.has(ref)) members.push(`${head},"geometry":${geom(memberRefs.get(ref), bb)}}`);
    else if (r.types[i] === 0 && coordOf(ref)) {
      const [la, lo] = coordOf(ref);
      if (la < bb[0]) bb[0] = la; if (lo < bb[1]) bb[1] = lo; if (la > bb[2]) bb[2] = la; if (lo > bb[3]) bb[3] = lo;
      members.push(`${head},"lat":${f7(la)},"lon":${f7(lo)}}`);
    } else members.push(`${head}}`);
  }
  s = `{"type":"relation","id":${r.id},"bounds":${boundsJSON(bb)},"members":[${members.join(',')}],"tags":${JSON.stringify(r.tags)}}`;
  cache.set(key, s);
  return s;
}
const nodeJSON = (nd) => `{"type":"node","id":${nd.id},"lat":${f7(nd.la)},"lon":${f7(nd.lo)},"tags":${JSON.stringify(nd.tags)}}`;
{
  fs.writeFileSync(`${OUT}/buildings.tsv`, tsv.join('\n'));
  console.log(`  buildings.tsv: ${tsv.length} centres, ${(fs.statSync(`${OUT}/buildings.tsv`).size / 1e6).toFixed(1)} MB`);
  const ways = [...selWays.values(), ...[...heritageWays.values()].filter((w) => !selWays.has(w.id))].sort((a, b) => a.id - b.id);
  const rels = selRels.slice().sort((a, b) => a.id - b.id);
  for (const [name, bit] of FILES) {
    const file = `${OUT}/${name}`;
    const out = fs.openSync(file, 'w');
    let first = true, nN = 0, nW = 0, nR = 0, buf = [];
    const emit = (s) => {
      buf.push(first ? s : `,\n${s}`); first = false;
      if (buf.length >= 2000) { fs.writeSync(out, buf.join('')); buf = []; }
    };
    fs.writeSync(out, '{"elements":[\n');
    if (bit === TALL) for (const nd of tallNodes) { emit(nodeJSON(nd)); nN++; }
    for (const w of ways) if (w.flags & bit) { emit(wayJSON(w)); nW++; }
    if (bit !== HERITAGE) for (const r of rels) if (r.flags & bit) { emit(relJSON(r)); nR++; }
    fs.writeSync(out, buf.join('') + '\n]}\n');
    fs.closeSync(out);
    console.log(`  ${name}: ${nN + nW + nR} elements (${nN ? `${nN} nodes, ` : ''}${nW} ways, ${nR} relations), ${(fs.statSync(file).size / 1e6).toFixed(1)} MB`);
  }
  fs.writeFileSync(`${OUT}/stations.json`, '{"elements":[\n' + stationNodes.map(nodeJSON).join(',\n') + '\n]}\n');
  console.log(`  stations.json: ${stationNodes.length} nodes`);
  if (lostNodes) console.warn(`  ${lostNodes} node references without coordinates (missing from the extract) were left out`);
}
lap(`done (${(inflated / 1e9).toFixed(2)} GB inflated, peak RSS ${(process.resourceUsage().maxRSS / 1024).toFixed(0)} MB)`);
