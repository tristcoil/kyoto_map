// Builds one z10 block (16 × 16 z14 tiles, ≈32 km) of an atlas mode (Japan, the United States): for every z14
// tile with land, the terrain grid, the ground textures, the buildings (OpenStreetMap footprints as oriented
// boxes), temple / shrine / castle buildings and the place names; for the coarser levels (z13 … z10) terrain
// and generalised ground only. Runs in a worker thread (scripts/<country>/build.mjs). The rules follow the Kyoto
// model's scripts/build-data.mjs. What differs between countries (the elevation source, the surveyed or extra
// buildings, the heritage builder, house heights, place kinds) comes from the job's adapter module
// (scripts/japan/lib/adapter.mjs, scripts/usa/lib/adapter.mjs).
//
// Tile-local frame: true metres from the tile's north-west corner at the latitude of its centre, +x east,
// +z south. One package per tile, gzip-compressed:
//   'JPN1' | u32 JSON length | JSON header | (pad to 4) | sections (offsets in the header, from the blob start)
//   dem   Uint16 (N × N) = (h + H_OFFSET) · 10; the sea is SEA_H. Vertices on the tile edges are shared with the
//         neighbours (bit-identical: the grid is computed once over the block and a one-tile ring)
//   gA    PNG RGB, water / road (major 255, mid 180, minor 110, path 56) / rail; gB forest / park / grounds;
//         gC building contact shade / sand / farmland (the channels of the Kyoto ground textures)
//   bld   12 B per building: u16 (x + 256)·16, u16 (z + 256)·16 (a piece of a building owned by this tile can lie
//         past its edge), u16 w·20, u16 d·20, u16 h·20, u8 angle (0..π), u8 type | roof << 3 |
//         height source << 5 (0 surveyed / extra source, 1 OSM height / levels, 2 estimated); sorted by size, largest first
// Buildings: OpenStreetMap footprints, and the adapter's other source: in Japan PLATEAU's surveyed footprints and
// heights, which replace the OSM buildings they cover ('replace'); elsewhere footprints that only fill in where
// OSM has none ('fill').
//   her   Float32 × 11 per temple / shrine / castle building (src/world/heritage.js record)
//   lbl   JSON: place names [kind, x, z, name, reading (hiragana), romaji, english, rank]

import fs from 'node:fs';
import zlib from 'node:zlib';
import { PNG } from 'pngjs';
import { PMTiles } from 'pmtiles';
import { VectorTile } from '@mapbox/vector-tile';
import Pbf from 'pbf';
import { FileSource } from './pmfile.mjs';
import { Grid, fillRings, strokeLine, fillOBB, gaussian, decompose, polyArea, hash2 } from '../../lib/raster.mjs';
import { N, TEX, H_OFFSET, SEA_H, ZBLOCK, tileMeters, tileSize, tileBounds, lonToMx, latToMy } from '../../../src/japan/tiles.js';
import { encodeDem } from '../../../src/japan/demcodec.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const BLD_OFFSET = 256; // m, added to building positions in the package (src/japan/worker.js subtracts it)
const Z = 14, SPAN = 1 << (Z - ZBLOCK); // 16 tiles per block side
const RING = 1; // tiles of neighbours read around the block
const MW = (SPAN + 2 * RING) * 256; // mosaic width in DEM pixels
const CELLS = N - 1; // 128 cells per tile side (2 DEM pixels each)
let A = null, adapterUrl = ''; // the country's adapter (the job's)

// ---------------------------------------------------------------- elevation
async function mosaic(bx, by) {
  const M = new Float32Array(MW * MW).fill(NaN);
  let have = 0;
  for (let j = 0; j < SPAN + 2 * RING; j++) for (let i = 0; i < SPAN + 2 * RING; i++) {
    const x = bx * SPAN - RING + i, y = by * SPAN - RING + j;
    // 256² metres over the z14 tile, NaN = sea; null = no data
    const d = await A.demTile(x, y);
    if (!d) continue;
    have++;
    for (let r = 0; r < 256; r++) M.set(d.subarray(r * 256, r * 256 + 256), (j * 256 + r) * MW + i * 256);
  }
  return { M, have };
}

// vertex grid at z14 spacing (2 DEM px): the mean of the 4 pixels around each pixel corner; then the sea filled
// and the whole grid smoothed (the Kyoto model smooths its DEM10B the same way, σ ≈ 22 m)
function vertexGrid(M) {
  const VW = MW / 2 + 1;
  const V = new Float32Array(VW * VW), sea = new Uint8Array(VW * VW);
  for (let J = 0; J < VW; J++) for (let I = 0; I < VW; I++) {
    let s = 0, n = 0;
    for (const [dx, dy] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) {
      const px = 2 * I + dx, py = 2 * J + dy;
      if (px < 0 || py < 0 || px >= MW || py >= MW) continue;
      const v = M[py * MW + px];
      if (v === v) { s += v; n++; }
    }
    if (n) V[J * VW + I] = s / n; else { V[J * VW + I] = SEA_H; sea[J * VW + I] = 1; }
  }
  // smoothing lifts the first sea vertices off a cliff coast; the sea stays at sea level (water is drawn there)
  const S = gaussian(V, VW, VW, 1.4);
  for (let i = 0; i < S.length; i++) if (sea[i]) S[i] = Math.min(S[i], SEA_H);
  return { V: S, VW, sea };
}
// one level coarser: blur, then every second vertex; the sea stays at sea level at every level
function coarser(V, W, sea) {
  const B = gaussian(V, W, W, 1.0);
  const W2 = (W - 1) / 2 + 1, O = new Float32Array(W2 * W2), sea2 = new Uint8Array(W2 * W2);
  for (let j = 0; j < W2; j++) for (let i = 0; i < W2; i++) {
    const k = 2 * j * W + 2 * i;
    sea2[j * W2 + i] = sea[k];
    O[j * W2 + i] = sea[k] ? Math.min(B[k], SEA_H) : B[k];
  }
  return { V: O, W: W2, sea: sea2 };
}
function demSection(V, W, i0, j0) {
  const out = new Uint16Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) out[j * N + i] = clamp(Math.round((V[(j0 + j) * W + i0 + i] + H_OFFSET) * 10), 0, 65535);
  return out;
}

// ---------------------------------------------------------------- vector tiles
let osm = null, osmKey = ''; // the OSM archives: one per extract (they overlap a little: the largest tile wins)
async function vectorTile(x, y) {
  let best = null;
  for (const a of osm) { const t = await a.getZxy(Z, x, y); if (t && (!best || t.data.byteLength > best.data.byteLength)) best = t; }
  return best ? new VectorTile(new Pbf(new Uint8Array(best.data))) : null;
}
// the four z14 tiles of a z13 tile as one tile (their features in the parent's coordinates; the overlap of their
// buffers gives a few duplicates, harmless for the ground and dropped for the names)
function mergedTile(vts) {
  const layers = {};
  for (const name of new Set(vts.flatMap((v) => (v ? Object.keys(v.layers) : [])))) {
    const parts = [];
    let E = 4096;
    vts.forEach((v, q) => { const L = v?.layers[name]; if (!L) return; E = L.extent; for (let i = 0; i < L.length; i++) parts.push([L, i, q]); });
    layers[name] = {
      extent: 2 * E, length: parts.length,
      feature: (i) => {
        const [L, k, q] = parts[i], f = L.feature(k), ox = (q & 1) * L.extent, oy = (q >> 1) * L.extent;
        return { properties: f.properties, type: f.type, loadGeometry: () => f.loadGeometry().map((r) => r.map((p) => ({ x: p.x + ox, y: p.y + oy }))) };
      },
    };
  }
  return { layers };
}
// features of a layer in tile-local metres: { tags, type (1 point, 2 line, 3 polygon), parts: [[x, z], ...][] }
function features(vt, name, m) {
  const L = vt?.layers[name];
  const out = [];
  if (!L) return out;
  const k = m / L.extent;
  for (let i = 0; i < L.length; i++) {
    const f = L.feature(i);
    const raw = f.loadGeometry();
    out.push({ tags: f.properties, type: f.type, extent: L.extent, raw, parts: raw.map((r) => r.map((p) => [p.x * k, p.y * k])) });
  }
  return out;
}
// does a ring (integer vector-tile coordinates) belong to this tile? Its centroid, compared exactly: the shoelace
// sums are integers, so the same building seen from two neighbouring tiles is owned by exactly one of them
function ownsRaw(r, extent) {
  let a2 = 0, sx = 0, sy = 0;
  for (let i = 0, n = r.length; i < n; i++) {
    const p = r[i], q = r[(i + 1) % n], c = p.x * q.y - q.x * p.y;
    a2 += c; sx += (p.x + q.x) * c; sy += (p.y + q.y) * c;
  }
  if (a2 === 0) return r[0].x >= 0 && r[0].y >= 0 && r[0].x < extent && r[0].y < extent;
  if (a2 < 0) { a2 = -a2; sx = -sx; sy = -sy; }
  const lim = 3 * a2 * extent; // centroid = s / (3·a2) in [0, extent)
  return sx >= 0 && sy >= 0 && sx < lim && sy < lim;
}
// MVT polygons: rings in order, each outer ring (clockwise in tile coordinates = positive area here) followed
// by its holes; even-odd filling of all rings of a feature gives the same result
const outerRings = (parts) => parts.filter((r) => polyArea(r) > 0);

// ---------------------------------------------------------------- ground (the Kyoto model's flags and rules)
const F = {
  ROAD_MINOR: 1, ROAD_MID: 2, ROAD_MAJOR: 4, WATER: 8, GREEN: 16, FOREST: 32, GROUNDS: 64, RAIL: 128,
  SAND: 256, FARM: 512, CEMETERY: 1024, PARKING: 2048, BUILT: 4096, PATH: 8192,
};
const ROAD_W = {
  motorway: 20, motorway_link: 8, trunk: 18, trunk_link: 8, primary: 16, primary_link: 8, secondary: 13, secondary_link: 7,
  tertiary: 9, tertiary_link: 6, unclassified: 6, residential: 4.5, living_street: 4, pedestrian: 5, service: 3.5, road: 5,
};
const MAJOR = new Set(['motorway', 'trunk', 'primary', 'secondary', 'motorway_link', 'trunk_link', 'primary_link']);
const MID = new Set(['tertiary', 'tertiary_link', 'secondary_link', 'unclassified']);
const PATHS = /^(footway|path|steps|track|bridleway|cycleway)$/;
const WATER_W = { river: 18, canal: 7, stream: 3, ditch: 2, drain: 2 };
const yes = (v) => v !== undefined && v !== 'no' && v !== '0' && v !== 0 && v !== false;
const roadWidth = (t) => {
  let w = ROAD_W[t.highway];
  if (!w) return 0;
  const tw = parseFloat(t.width), lanes = parseFloat(t.lanes);
  if (tw > 0) w = clamp(tw, 2.5, 60);
  else if (lanes > 0) w = Math.max(w, Math.min(50, lanes * 3.2 + (t.oneway === 'yes' ? 1.5 : 4)));
  return w;
};

const FINE = 1024, HALO = 32, FW = FINE + 2 * HALO; // fine mask: 1024² over the tile (≈2 m), 32 px of halo

function rasterise(vt, m, seaAt) {
  const cell = m / FINE;
  const L = new Grid(FW, FW, cell, -HALO * cell, -HALO * cell, Uint16Array);
  const flag = (f) => (idx) => { L.d[idx] |= f; };
  // the sea, from the elevation data (no data = sea), with a smooth coastline
  for (let j = 0; j < FW; j++) for (let i = 0; i < FW; i++) if (seaAt((i - HALO + 0.5) / FINE, (j - HALO + 0.5) / FINE)) L.d[j * FW + i] |= F.WATER;
  const zones = [];
  const grounds = [];
  for (const f of features(vt, 'landcover', m)) {
    if (f.type !== 3) continue;
    const t = f.tags, rings = f.parts;
    const lu = t.landuse || '', le = t.leisure || '', na = t.natural || '', am = t.amenity || '', hi = t.historic || '', to = t.tourism || '';
    if (t.man_made === 'bridge' || t.man_made === 'pier') continue;
    if (lu === 'forest' || na === 'wood') fillRings(L, rings, flag(F.FOREST));
    else if (/^(grass|meadow|village_green|recreation_ground|allotments)$/.test(lu) || /^(park|garden|common|playground|golf_course|nature_reserve)$/.test(le) || /^(scrub|grassland|heath|wetland)$/.test(na) || to === 'zoo') fillRings(L, rings, flag(F.GREEN));
    else if (lu === 'cemetery' || am === 'grave_yard') fillRings(L, rings, flag(F.CEMETERY));
    else if (/^(farmland|orchard|vineyard|plant_nursery|greenhouse_horticulture|farmyard)$/.test(lu)) fillRings(L, rings, flag(F.FARM));
    else if (/^(pitch|track|stadium|schoolyard)$/.test(le) || (A.bare || /^(sand|beach|shingle|bare_rock|scree)$/).test(na) || lu === 'quarry') fillRings(L, rings, flag(F.SAND));
    else if (am === 'parking' && !/multi-storey|underground|rooftop/.test(t.parking || '')) fillRings(L, rings, flag(F.PARKING));
    else if (lu === 'railway') fillRings(L, rings, flag(F.RAIL));
    const area = Math.abs(rings.reduce((s, r) => s + polyArea(r), 0));
    if (lu === 'religious' || am === 'place_of_worship' || hi === 'castle' || hi === 'palace') {
      if (!(t.building && area < 1500)) grounds.push({ rings, tags: t, area });
    }
    const zc = lu === 'residential' ? 1 : /^(commercial|retail)$/.test(lu) ? 2 : lu === 'industrial' ? 3 : /^(school|university|college|kindergarten|hospital)$/.test(am) || lu === 'education' ? 4 : 0;
    if (zc) zones.push({ rings, zc, area });
  }
  grounds.sort((a, b) => b.area - a.area);
  for (const g of grounds) fillRings(L, g.rings, flag(F.GROUNDS));

  const bridges = [];
  for (const f of features(vt, 'road', m)) {
    const t = f.tags;
    if (f.type === 3) { fillRings(L, f.parts, flag(F.ROAD_MINOR)); continue; }
    if (f.type !== 2 || yes(t.tunnel) && t.tunnel !== 'building_passage') continue;
    if (t.highway === 'service' && /parking_aisle|driveway|drive-through/.test(t.service || '')) continue;
    const isBridge = yes(t.bridge);
    if (PATHS.test(t.highway)) {
      const w = t.highway === 'track' ? 2.5 : t.name ? 2.5 : 1.6;
      for (const pts of f.parts) strokeLine(L, pts, w, flag(F.PATH));
      continue;
    }
    if (t.highway === 'pedestrian') { for (const pts of f.parts) strokeLine(L, pts, 4, flag(F.ROAD_MINOR)); continue; }
    const w = roadWidth(t);
    if (!w) continue;
    const fl = MAJOR.has(t.highway) ? F.ROAD_MAJOR : MID.has(t.highway) ? F.ROAD_MID : F.ROAD_MINOR;
    for (const pts of f.parts) { strokeLine(L, pts, w, flag(fl)); if (isBridge) bridges.push([pts, w]); }
  }
  for (const f of features(vt, 'rail', m)) {
    const t = f.tags;
    if (f.type !== 2 || yes(t.tunnel) || t.location === 'underground' || parseInt(t.layer) < 0 || t.railway === 'subway') continue;
    const w = t.railway === 'tram' ? 3.5 : t.service === 'yard' || t.service === 'siding' ? 4 : 5;
    for (const pts of f.parts) { strokeLine(L, pts, w, flag(F.RAIL)); if (yes(t.bridge)) bridges.push([pts, w]); }
  }
  for (const f of features(vt, 'water', m)) {
    const t = f.tags;
    if (yes(t.tunnel) || t.location === 'underground' || t.covered === 'yes') continue;
    if (f.type === 3) { fillRings(L, f.parts, flag(F.WATER)); continue; }
    if (f.type === 2 && WATER_W[t.waterway]) {
      const w = parseFloat(t.width) > 0 ? clamp(parseFloat(t.width), 1.5, 80) : WATER_W[t.waterway];
      for (const pts of f.parts) strokeLine(L, pts, w, flag(F.WATER));
    }
  }
  // bridges carry their road or track over the water
  for (const [pts, w] of bridges) strokeLine(L, pts, w + 1, (idx) => { L.d[idx] &= ~F.WATER; });
  return { L, zones, grounds };
}

// coverage of the fine mask in the tile's core at factor f (2 -> groundA, 4 -> groundB/C), blurred, as bytes
function coverage(L, f, weight, blur) {
  const w = FW / f, out = new Float32Array(w * w);
  for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) {
    let s = 0;
    for (let b = 0; b < f; b++) for (let a = 0; a < f; a++) s += weight(L.d[(j * f + b) * FW + i * f + a]);
    out[j * w + i] = s / (f * f);
  }
  const g = blur ? gaussian(out, w, w, blur) : out;
  const core = FINE / f, h = HALO / f, u8 = new Uint8Array(core * core);
  for (let j = 0; j < core; j++) for (let i = 0; i < core; i++) u8[j * core + i] = clamp(Math.round(g[(j + h) * w + i + h] * 255), 0, 255);
  return u8;
}
const roadW = (v) => (v & F.ROAD_MAJOR ? 1 : v & F.ROAD_MID ? 0.7 : v & F.ROAD_MINOR ? 0.43 : v & F.PARKING ? 0.3 : v & F.PATH ? 0.22 : 0);
function groundTextures(L) {
  const A = [coverage(L, 2, (v) => (v & F.WATER ? 1 : 0), 0.5), coverage(L, 2, roadW, 0.4), coverage(L, 2, (v) => (v & F.RAIL && !(v & F.WATER) ? 1 : 0), 0.4)];
  const B = [coverage(L, 4, (v) => (v & F.FOREST ? 1 : 0), 0.6), coverage(L, 4, (v) => (v & F.GREEN ? 1 : 0), 0.6), coverage(L, 4, (v) => (v & F.GROUNDS ? 1 : v & F.CEMETERY ? 0.75 : 0), 0.6)];
  // contact shade: the blurred footprint of every building
  const w = FW / 4, built = new Float32Array(w * w);
  for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) {
    let s = 0;
    for (let b = 0; b < 4; b++) for (let a = 0; a < 4; a++) s += L.d[(j * 4 + b) * FW + i * 4 + a] & F.BUILT ? 1 : 0;
    built[j * w + i] = s / 16;
  }
  const sh = gaussian(built, w, w, 0.9), core = FINE / 4, h = HALO / 4, shade = new Uint8Array(core * core);
  for (let j = 0; j < core; j++) for (let i = 0; i < core; i++) shade[j * core + i] = clamp(Math.round(Math.min(1, sh[(j + h) * w + i + h] * 1.6) * 255), 0, 255);
  const C = [shade, coverage(L, 4, (v) => (v & F.SAND ? 1 : 0), 0.5), coverage(L, 4, (v) => (v & F.FARM ? 1 : 0), 0.5)];
  return { A, B, C };
}
function png(ch, size) {
  const p = new PNG({ width: size, height: size, colorType: 2, inputHasAlpha: false });
  p.data = Buffer.alloc(size * size * 3);
  for (let i = 0; i < size * size; i++) for (let c = 0; c < 3; c++) p.data[i * 3 + c] = ch[c][i];
  return PNG.sync.write(p, { colorType: 2, inputHasAlpha: false, deflateLevel: 7 });
}
// average-downsample channels (size s -> s / f)
const shrink = (ch, s, f) => (f === 1 ? ch : ch.map((a) => {
  const w = s / f, o = new Uint8Array(w * w);
  for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) {
    let t = 0;
    for (let b = 0; b < f; b++) for (let q = 0; q < f; q++) t += a[(j * f + b) * s + i * f + q];
    o[j * w + i] = Math.round(t / (f * f));
  }
  return o;
}));

// ---------------------------------------------------------------- buildings
const REAL = (b) => {
  if (/^(house|detached|residential|terrace|semidetached_house|bungalow|farm|hut|cabin|static_caravan)$/.test(b)) return 1;
  if (/^(apartments|dormitory)$/.test(b)) return 2;
  if (/^(commercial|retail|office|hotel|supermarket|kiosk|shop|mall)$/.test(b)) return 3;
  if (/^(industrial|warehouse|factory|manufacture|hangar|storage_tank|service|transportation|garages|garage|shed|barn|greenhouse|roof|carport|cowshed|farm_auxiliary)$/.test(b)) return 4;
  if (/^(school|university|college|kindergarten|hospital|public|civic|government|train_station|fire_station|police|townhall|sports_hall|stadium|museum|library|gymnasium)$/.test(b)) return 5;
  if (/^(temple|shrine|church|religious|chapel|cathedral|monastery|pagoda|gate)$/.test(b)) return 6;
  return 0;
};
const inside = (rings, x, z) => {
  let c = false;
  for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, zi] = r[i], [xj, zj] = r[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
};
const centroid = (ring) => {
  let a = 0, cx = 0, cz = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const p = ring[i], q = ring[(i + 1) % n], c = p[0] * q[1] - q[0] * p[1];
    a += c; cx += (p[0] + q[0]) * c; cz += (p[1] + q[1]) * c;
  }
  return Math.abs(a) < 1e-9 ? ring[0] : [cx / (3 * a), cz / (3 * a)];
};

// The height of a building without a surveyed one: OSM height, then levels, then an estimate from its use,
// its footprint and the land use around it (floors as in the Kyoto model: 3.0 m homes, 3.5 m shops and civic,
// 4.4 m industry). Returns [type (BTYPE), height m, source 1 OSM / 2 estimate, roof 1 gable].
function heightOf(t, area, zone, seed) {
  const real = REAL(t.building || '');
  const r = seed;
  let type;
  if (real === 1) type = area > 330 ? 1 : 0;
  else if (real === 2) type = 1;
  else if (real === 3) type = 2;
  else if (real === 4) type = 3;
  else if (real === 5) type = 4;
  else if (zone === 3 && area > 160) type = 3;
  else if (zone === 4) type = 4;
  else if (zone === 2 && area > 120) type = 2;
  else type = area > 330 ? (area > 2500 ? 3 : 1) : 0;
  const fh = type === 3 ? 4.4 : type === 2 || type === 4 ? 3.5 : 3.0;
  let h = parseFloat(t.height), src = 1;
  const lv = parseFloat(t.levels);
  if (!(h > 0) && lv > 0) h = lv * fh + (type === 0 ? 0.3 : 0.6);
  if (!(h > 0)) {
    src = 2;
    let floors;
    if (area < 25) floors = 1;
    else if (type === 0) floors = A.houseFloors(r);
    else if (type === 1) floors = area < 600 ? 3 + Math.floor(r * 3) : 4 + Math.floor(r * 7);
    else if (type === 2) floors = zone === 2 ? (area < 400 ? 3 + Math.floor(r * 4) : 4 + Math.floor(r * 6)) : 2 + Math.floor(r * 2);
    else if (type === 3) floors = area > 3000 ? 2 : 1 + Math.floor(r * 2);
    else floors = area < 400 ? 2 + Math.floor(r * 2) : 3 + Math.floor(r * 2);
    h = floors * fh + (type === 0 ? 0.3 : 0.6);
    if (area < 25) h = 2.6 + r;
  }
  if ((type === 0) && h > 12) type = 1;
  const roof = type === 0 && area < 220 ? 1 : 0;
  return [type, clamp(h, 2.2, 640), src, roof];
}

// temples, shrines, castles, palaces (rules of the Kyoto model's heritage builder)
function heritageRecords(ring, t, g, out) {
  const b0 = t.building || '';
  if (b0 === 'roof' || b0 === 'construction') return;
  for (const r of decompose(ring, { minFill: 0.6, maxDepth: 5, minArea: 10 })) {
    const area = r.area;
    if (area < 12 || area > 12000 || r.w > 170) continue;
    const name = t.name || '', b = b0;
    const rel = g.religion || t.religion || '';
    const style = rel === 'shinto' ? 1 : g.historic === 'palace' || /御所|離宮|御苑/.test(g.name || '') ? 3 : g.historic === 'castle' || /城/.test(g.name || '') ? 2 : 0;
    let roof = area > 70 ? 2 : 1, kind = 0, stories = 1;
    const isPagoda = b === 'pagoda' || /五重塔|三重塔|多宝塔|五重の塔|三重の塔/.test(name) || t.tower === 'pagoda';
    if (isPagoda) { kind = 1; stories = clamp(parseInt(t.levels) || (/五重/.test(name) ? 5 : /多宝/.test(name) ? 2 : 3), 2, 7); }
    else if (b === 'gate' || /門$/.test(name)) kind = 2;
    else if (/^(apartments|house|residential|office|commercial|school|garage|parking|hotel|detached|retail)$/.test(b)) { kind = 3; roof = 1; }
    const lv = parseFloat(t.levels) || 1;
    let h = parseFloat(t.height), wall, rh;
    const span = r.d;
    if (kind === 1) { h = h > 0 ? h : stories === 5 ? 40 : stories === 3 ? 24 : 16; wall = h; rh = 0; }
    else {
      wall = clamp(2.8 + Math.sqrt(area) * 0.18, 3, 11) * (lv > 1 && kind !== 2 ? Math.min(lv, 3) * 0.75 : 1);
      if (kind === 2) wall = clamp(3 + Math.sqrt(area) * 0.25, 4, 12);
      rh = clamp(span * (style === 1 ? 0.32 : 0.42), 1.5, 14);
      if (kind === 3) { wall = Math.max(3, lv * 3); rh = clamp(span * 0.25, 1, 4); }
      if (h > 0 && kind !== 3) { const s = h / (wall + rh); wall *= s; rh *= s; }
    }
    if (style === 2 && /天守|櫓/.test(name)) { kind = 1; stories = 3; }
    out.push(r.cx, r.cz, r.w, r.d, r.a, wall, rh, roof, style, kind, stories);
  }
}

// share of a footprint's mask pixels for which test(idx) holds, and the largest value(idx) over it
function cover(L, ring, test, value) {
  let n = 0, hit = 0, max = 0;
  fillRings(L, [ring], (idx) => { n++; if (test(idx)) { hit++; if (value) max = Math.max(max, value(idx)); } });
  return { frac: n ? hit / n : 0, max };
}

function buildings(vt, m, L, zones, grounds, tx, ty) {
  const recs = [], her = [];
  const flagBuilt = (idx) => { L.d[idx] |= F.BUILT; };
  let n = 0, osmH = 0, surveyed = 0, replaced = 0, filled = 0;
  const own = (cx, cz) => cx >= 0 && cz >= 0 && cx < m && cz < m;
  // the smallest grounds a point is in (a shrine inside a temple's or castle's grounds is a shrine)
  const groundsAt = (cx, cz) => grounds.findLast((q) => inside(q.rings, cx, cz));
  const zoneAt = (cx, cz) => { let zone = 0; for (const zz of zones) if (inside(zz.rings, cx, cz) && (zone === 0 || zz.zc === 4)) zone = zz.zc; return zone; };
  const boxes = (ring, h, type, roof, src) => {
    for (const r of decompose(ring, { minFill: 0.7, maxDepth: 3, minArea: 5 })) {
      if (r.w < 1.5 || r.d < 1.2) continue;
      // long side first; the gable ridge runs along it (decompose: w >= d, a = direction of w)
      recs.push([r.cx, r.cz, r.w, r.d, h, r.a, type, roof && r.area < 260 ? 1 : 0, src]);
      n++;
    }
  };
  // surveyed footprints (PLATEAU) on an id mask (index + 1), to find the OSM buildings they replace
  const pl = A.extraMode === 'replace' ? A.extraFor(tx, ty, m) : [];
  let pid = null;
  if (pl.length) {
    pid = new Int32Array(L.d.length);
    pl.forEach((b, k) => fillRings(L, [b.ring], (idx) => { pid[idx] = k + 1; L.d[idx] |= F.BUILT; }));
  }
  const her_mask = pl.length ? new Uint8Array(L.d.length) : null;
  // OpenStreetMap
  for (const f of features(vt, 'building', m)) {
    if (f.type !== 3) continue;
    for (let ri = 0; ri < f.parts.length; ri++) {
      const ring = f.parts[ri];
      if (polyArea(ring) <= 0) continue; // holes
      const area = Math.abs(polyArea(ring));
      if (area < 6) continue;
      const [cx, cz] = centroid(ring);
      // every building belongs to the tile its centre is in (the buffer brings whole footprints across edges)
      if (!ownsRaw(f.raw[ri], f.extent)) { fillRings(L, [ring], flagBuilt); continue; }
      const t = f.tags;
      const g = groundsAt(cx, cz);
      const real = REAL(t.building || '');
      // what PLATEAU surveyed under this footprint
      const pc = pid ? cover(L, ring, (i) => pid[i] > 0, (i) => pl[pid[i] - 1].h) : { frac: 0, max: 0 };
      if (A.heritage && ((g && real !== 2 && real !== 4) || real === 6 || (t.amenity === 'place_of_worship' && area > 40) || ((t.historic === 'castle') && area > 40))) {
        // temples, shrines, castles keep their OSM shape and kind (pagoda, gate, hall), with the surveyed height
        heritageRecords(ring, pc.frac >= 0.3 && pc.max > 0 ? { ...t, height: pc.max } : t, g?.tags || {}, her);
        fillRings(L, [ring], (idx) => { L.d[idx] |= F.BUILT; if (her_mask) her_mask[idx] = 1; });
        continue;
      }
      fillRings(L, [ring], flagBuilt);
      if (pc.frac >= 0.3) { replaced++; continue; } // the surveyed data has this building
      const [type, h, src, roof] = heightOf(t, area, zoneAt(cx, cz), hash2(Math.round(cx * 4), Math.round(cz * 4), tx * 31 + ty));
      if (src === 1) osmH++;
      boxes(ring, h, type, roof, src);
    }
  }
  // the surveyed buildings
  for (const b of pl) {
    const area = Math.abs(polyArea(b.ring));
    if (area < 6) continue;
    const [cx, cz] = centroid(b.ring);
    if (!own(cx, cz)) continue;
    if (her_mask && cover(L, b.ring, (i) => her_mask[i] === 1).frac >= 0.3) continue; // drawn as a temple / shrine
    const h = b.h > 0 ? b.h : b.storeys > 0 ? b.storeys * 3.2 : 0;
    const g = groundsAt(cx, cz);
    // in temple / shrine / castle grounds, everything but homes, flats and warehouses is a heritage building
    if (A.heritage && g && !A.extraKeepInGrounds(b.use)) { heritageRecords(b.ring, { height: h > 0 ? h : undefined, levels: b.storeys || undefined }, g.tags, her); continue; }
    let type = A.extraType(b.use, area), hh = h, src = 0;
    if (!(hh > 0)) { const e = heightOf({}, area, zoneAt(cx, cz), hash2(Math.round(cx * 4), Math.round(cz * 4), tx * 31 + ty)); type = e[0]; hh = e[1]; src = 2; }
    if (type === 0 && hh > 12) type = 1;
    boxes(b.ring, hh, type, type === 0 && area < 220 ? 1 : 0, src);
    surveyed++;
  }
  // footprints of the other source where OSM has no building (less than 30 % of the footprint built over)
  if (A.extraMode === 'fill') {
    for (const b of A.extraFor(tx, ty, m)) {
      const area = Math.abs(polyArea(b.ring));
      if (area < 6) continue;
      const [cx, cz] = centroid(b.ring);
      if (cover(L, b.ring, (i) => (L.d[i] & F.BUILT) !== 0).frac >= 0.3) continue;
      fillRings(L, [b.ring], flagBuilt);
      if (!own(cx, cz)) continue;
      // (heights under 2.2 m are not real: machine-learnt estimates of sheds and errors; the estimate is used)
      const h = b.h >= 2.2 ? b.h : b.storeys > 0 ? b.storeys * 3.2 : 0;
      const est = heightOf({ building: A.extraTag?.(b.use) || '' }, area, zoneAt(cx, cz), hash2(Math.round(cx * 4), Math.round(cz * 4), tx * 31 + ty));
      const hh = h > 0 ? h : est[1];
      let type = A.extraType(b.use, area) ?? est[0];
      if (type === 0 && hh > 12) type = 1;
      boxes(b.ring, hh, type, type === 0 && area < 220 ? 1 : 0, h > 0 ? 0 : 2);
      filled++;
    }
  }
  const size = (b) => Math.max(b[2], b[3], b[4] * 1.3 * 0.8);
  recs.sort((a, b) => size(b) - size(a));
  const buf = Buffer.alloc(recs.length * 12);
  recs.forEach(([cx, cz, w, d, h, a, type, roof, src], i) => {
    const o = i * 12, an = ((a % Math.PI) + Math.PI) % Math.PI;
    buf.writeUInt16LE(clamp(Math.round((cx + BLD_OFFSET) * 16), 0, 65535), o);
    buf.writeUInt16LE(clamp(Math.round((cz + BLD_OFFSET) * 16), 0, 65535), o + 2);
    buf.writeUInt16LE(clamp(Math.round(w * 20), 1, 65535), o + 4);
    buf.writeUInt16LE(clamp(Math.round(d * 20), 1, 65535), o + 6);
    buf.writeUInt16LE(clamp(Math.round(h * 20), 1, 65535), o + 8);
    buf.writeUInt8(Math.round((an / Math.PI) * 256) & 255, o + 10);
    buf.writeUInt8((type & 7) | ((roof & 3) << 3) | ((src & 3) << 5), o + 11);
  });
  return { bld: buf, her: Buffer.from(new Float32Array(her).buffer), count: recs.length, heritage: her.length / 11, osmHeights: osmH, surveyed, replaced, filled };
}

// place names for labels and search: [kind, x, z, name, reading, latin, english, rank]; the kinds are the
// adapter's (Japan: 0 city, 1 town, 2 village / suburb / quarter, 3 neighbourhood / hamlet / locality, 4 station,
// 5 peak, 6 temple, 7 shrine, 8 castle / palace, 9 island)
function labels(vt, m) {
  const out = [];
  for (const f of features(vt, 'place', m)) {
    const t = f.tags, p = f.parts[0]?.[0];
    if (!p || !t.name || p[0] < 0 || p[1] < 0 || p[0] >= m || p[1] >= m) continue;
    const kr = A.placeKind(t);
    if (!kr) continue;
    let [kind, rank] = kr;
    if (kind <= 1) rank = parseInt(t.population) || 0;
    if (t.capital === 'yes' || t.capital === '4' || t.capital === '2') rank += 5e6;
    out.push([kind, Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10, ...A.placeNames(t), Math.round(rank)]);
  }
  return out;
}

// ---------------------------------------------------------------- packages
function pack(head, sections) {
  const parts = [];
  let off = 0;
  const table = {};
  const json = () => Buffer.from(JSON.stringify({ ...head, sections: table }));
  // the header's length decides the offsets, which are in the header: repeat until it stops changing
  let hb = json(), len = -1;
  while (hb.length !== len) {
    len = hb.length;
    off = 8 + len;
    off += (4 - (off % 4)) % 4;
    for (const [k, b] of Object.entries(sections)) { table[k] = [off, b.length]; off += b.length; off += (4 - (off % 4)) % 4; }
    hb = json();
  }
  const out = Buffer.alloc(off);
  out.write('JPN1', 0, 'latin1');
  out.writeUInt32LE(hb.length, 4);
  hb.copy(out, 8);
  for (const [k, b] of Object.entries(sections)) b.copy(out, table[k][0]);
  return zlib.gzipSync(out, { level: 6 });
}

// ---------------------------------------------------------------- the block
// job: bx, by: the block; osmFile: the OSM archive(s); land: its z14 land tiles; outFile; adapter: the country's
// module (URL); demEnc 'p': the terrain grid stored compactly (src/japan/demcodec.js); leaf13: where a quad of
// z14 tiles has no buildings (adapter.hasBuildings), its z13 tile is the finest (a leaf: ground, names, no z14)
export async function buildBlock({ bx, by, osmFile, land, outFile, adapter, demEnc = null, leaf13 = false }) {
  const files = [].concat(osmFile || []);
  if (!osm || osmKey !== files.join('|')) { osm = files.map((f) => new PMTiles(new FileSource(f))); osmKey = files.join('|'); }
  if (adapterUrl !== adapter) { A = await import(adapter); adapterUrl = adapter; await A.init?.({ vectorTile }); }
  const demSec = (u16) => (demEnc === 'p' ? { demP: Buffer.from(encodeDem(u16, N)) } : { dem: Buffer.from(u16.buffer) });
  const t0 = Date.now();
  const landSet = new Set(land.map(([x, y]) => `${x},${y}`));
  A.clearCache?.(); // before the mosaic: the USA adapter records each tile's share of sea while reading it
  const { M, have } = await mosaic(bx, by);
  const { V, VW, sea } = vertexGrid(M);
  // sea test at a tile-relative position (u, v in 0..1 of tile (tx, ty)): bilinear of "no data" over the mosaic
  const seaFn = (tx, ty, z = Z) => {
    const f = 1 << (Z - z), S = 256 * f; // a tile of zoom z spans f z14 tiles of the mosaic
    const ox = (tx * f - bx * SPAN + RING) * 256, oy = (ty * f - by * SPAN + RING) * 256;
    return (u, v) => {
      const fx = ox + u * S - 0.5, fy = oy + v * S - 0.5;
      const x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0;
      let s = 0;
      for (const [dx, dy, w] of [[0, 0, (1 - ax) * (1 - ay)], [1, 0, ax * (1 - ay)], [0, 1, (1 - ax) * ay], [1, 1, ax * ay]]) {
        const px = clamp(x0 + dx, 0, MW - 1), py = clamp(y0 + dy, 0, MW - 1);
        const h = M[py * MW + px];
        if (!(h === h)) s += w;
      }
      return s > 0.5;
    };
  };
  const index = [];
  const fd = fs.openSync(outFile + '.part', 'w');
  let pos = 0;
  const put = (z, x, y, blob) => { fs.writeSync(fd, blob, 0, blob.length, pos); index.push({ z, x, y, offset: pos, length: blob.length }); pos += blob.length; };
  const stats = { tiles: 0, buildings: 0, heritage: 0, labels: 0, osmHeights: 0, surveyed: 0, replaced: 0, filled: 0, coarse: 0, leaves: 0, demTiles: have };
  const ground = new Map(); // z14 ground channels for the coarse levels
  const built = new Set();
  const isLand = (tx, ty) => landSet.has(`${tx},${ty}`) && A.hasDem(tx, ty);
  // quads of z14 tiles (i.e. z13 tiles) without buildings, where z13 is the finest level
  const leafQuad = new Set();
  if (leaf13) {
    for (let qj = 0; qj < SPAN / 2; qj++) for (let qi = 0; qi < SPAN / 2; qi++) {
      const quad = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([a, b]) => [bx * SPAN + 2 * qi + a, by * SPAN + 2 * qj + b]);
      if (!quad.some(([x, y]) => isLand(x, y) && A.hasBuildings(x, y))) leafQuad.add(`${qi},${qj}`);
    }
  }
  // ---- z14
  for (let j = 0; j < SPAN; j++) for (let i = 0; i < SPAN; i++) {
    const tx = bx * SPAN + i, ty = by * SPAN + j;
    if (!isLand(tx, ty) || leafQuad.has(`${i >> 1},${j >> 1}`)) continue;
    const m = tileMeters(Z, ty);
    const dem = demSection(V, VW, (i + RING) * CELLS, (j + RING) * CELLS);
    const vt = osm ? await vectorTile(tx, ty) : null;
    const { L, zones, grounds } = rasterise(vt, m, seaFn(tx, ty));
    const B = buildings(vt, m, L, zones, grounds, tx, ty);
    const G = groundTextures(L);
    // the coarse levels need only a quarter-size copy (keeping the full textures of 256 tiles costs ≈300 MB)
    ground.set(`${i},${j}`, { A: shrink(G.A, TEX.A, 4), B: shrink(G.B, TEX.B, 4), C: shrink(G.C, TEX.B, 4) });
    const lbl = labels(vt, m);
    const head = { v: 1, z: Z, x: tx, y: ty, n: N, m, counts: { bld: B.count, her: B.heritage, lbl: lbl.length } };
    put(Z, tx, ty, pack(head, {
      ...demSec(dem), gA: png(G.A, TEX.A), gB: png(G.B, TEX.B), gC: png(G.C, TEX.B),
      bld: B.bld, her: B.her, lbl: Buffer.from(JSON.stringify(lbl)),
    }));
    built.add(`${i},${j}`);
    stats.tiles++; stats.buildings += B.count; stats.heritage += B.heritage; stats.labels += lbl.length; stats.osmHeights += B.osmHeights; stats.surveyed += B.surveyed; stats.replaced += B.replaced; stats.filled += B.filled;
  }
  // ---- coarser levels: terrain and generalised ground for every tile with a built z14 descendant
  let lv = { V, W: VW, sea };
  let prevGround = ground, prevBuilt = built;
  // a child without land is sea: water everywhere, at the size the children of this level are kept
  const seaChild = (a, b) => ({ A: [new Uint8Array(a * a).fill(255), new Uint8Array(a * a), new Uint8Array(a * a)], B: [0, 0, 0].map(() => new Uint8Array(b * b)), C: [0, 0, 0].map(() => new Uint8Array(b * b)) });
  for (let z = Z - 1; z >= ZBLOCK; z--) {
    lv = coarser(lv.V, lv.W, lv.sea);
    const span = 1 << (z - ZBLOCK);
    const ringV = (RING * CELLS) >> (Z - z); // the ring of neighbours, in vertices of this level
    const g2 = new Map(), b2 = new Set();
    // child texture sizes: the z14 children are kept at a quarter size (above), coarse children at full size
    const cA = z === Z - 1 ? TEX.A / 4 : TEX.coarseA, cB = z === Z - 1 ? TEX.B / 4 : TEX.coarseB;
    for (let j = 0; j < span; j++) for (let i = 0; i < span; i++) {
      const kids = [[2 * i, 2 * j], [2 * i + 1, 2 * j], [2 * i, 2 * j + 1], [2 * i + 1, 2 * j + 1]];
      const tx = bx * span + i, ty = by * span + j;
      if (z === Z - 1 && leafQuad.has(`${i},${j}`)) {
        // a leaf: the ground and names of its four z14 tiles, rasterised over the z13 tile; no z14 below
        const z14 = kids.map(([a, b]) => [bx * SPAN + a, by * SPAN + b]);
        if (!z14.some(([x, y]) => isLand(x, y))) continue;
        const m = tileMeters(z, ty);
        const vt = mergedTile(await Promise.all(z14.map(([x, y]) => (osm.length ? vectorTile(x, y) : null))));
        const { L } = rasterise(vt, m, seaFn(tx, ty, z));
        const G = groundTextures(L);
        const seen = new Set(), lbl = labels(vt, m).filter((l) => { const k = `${l[0]}|${l[1]}|${l[2]}|${l[3]}`; if (seen.has(k)) return false; seen.add(k); return true; });
        const dem = demSection(lv.V, lv.W, ringV + i * CELLS, ringV + j * CELLS);
        const head = { v: 1, z, x: tx, y: ty, n: N, m, leaf: 1, counts: { bld: 0, her: 0, lbl: lbl.length } };
        put(z, tx, ty, pack(head, { ...demSec(dem), gA: png(G.A, TEX.A), gB: png(G.B, TEX.B), gC: png(G.C, TEX.B), lbl: Buffer.from(JSON.stringify(lbl)) }));
        g2.set(`${i},${j}`, { A: shrink(G.A, TEX.A, TEX.A / TEX.coarseA), B: shrink(G.B, TEX.B, TEX.B / TEX.coarseB), C: shrink(G.C, TEX.B, TEX.B / TEX.coarseB) });
        b2.add(`${i},${j}`);
        stats.leaves++; stats.labels += lbl.length;
        continue;
      }
      if (!kids.some(([a, b]) => prevBuilt.has(`${a},${b}`))) continue;
      const dem = demSection(lv.V, lv.W, ringV + i * CELLS, ringV + j * CELLS);
      // ground: each child's textures shrunk and placed in a quadrant (a child without land is sea)
      const A = [0, 1, 2].map(() => new Uint8Array(TEX.coarseA * TEX.coarseA)), Bc = [0, 1, 2].map(() => new Uint8Array(TEX.coarseB * TEX.coarseB)), Cc = [0, 1, 2].map(() => new Uint8Array(TEX.coarseB * TEX.coarseB));
      kids.forEach(([a, b], q) => {
        let G = prevGround.get(`${a},${b}`);
        const childX = bx * span * 2 + a, childY = by * span * 2 + b;
        if (!G) {
          // no package below: sea when no z14 tile under it has land, else blank land (not built yet)
          const zz = z + 1, s = 1 << (Z - zz);
          let anyLand = false;
          // (land: a land tile that was not dropped as all sea, isLand)
          for (let v = 0; v < s && !anyLand; v++) for (let u = 0; u < s && !anyLand; u++) if (isLand(childX * s + u, childY * s + v)) anyLand = true;
          if (anyLand) return;
          G = seaChild(cA, cB);
        }
        const sa = shrink(G.A, cA, (cA * 2) / TEX.coarseA), sb = shrink(G.B, cB, (cB * 2) / TEX.coarseB), sc = shrink(G.C, cB, (cB * 2) / TEX.coarseB);
        const ha = TEX.coarseA / 2, hb = TEX.coarseB / 2, ox = (q & 1), oy = q >> 1;
        for (let c = 0; c < 3; c++) {
          for (let r = 0; r < ha; r++) A[c].set(sa[c].subarray(r * ha, r * ha + ha), (oy * ha + r) * TEX.coarseA + ox * ha);
          for (let r = 0; r < hb; r++) { Bc[c].set(sb[c].subarray(r * hb, r * hb + hb), (oy * hb + r) * TEX.coarseB + ox * hb); Cc[c].set(sc[c].subarray(r * hb, r * hb + hb), (oy * hb + r) * TEX.coarseB + ox * hb); }
        }
      });
      g2.set(`${i},${j}`, { A, B: Bc, C: Cc });
      b2.add(`${i},${j}`);
      const head = { v: 1, z, x: tx, y: ty, n: N, m: tileMeters(z, ty), counts: {} };
      put(z, tx, ty, pack(head, { ...demSec(dem), gA: png(A, TEX.coarseA), gB: png(Bc, TEX.coarseB), gC: png(Cc, TEX.coarseB) }));
      stats.coarse++;
    }
    prevGround = g2; prevBuilt = b2;
  }
  fs.closeSync(fd);
  fs.renameSync(outFile + '.part', outFile);
  stats.ms = Date.now() - t0;
  stats.bytes = pos;
  return { index, stats };
}
