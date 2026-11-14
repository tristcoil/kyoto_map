// Turns the cached raw geodata (scripts/fetch-data.mjs) into the compact, simplified data the
// model is built from at runtime (public/data/):
//
//   dem.bin          Uint16 elevation in decimetres on a 20 m vertex grid (smoothed GSI DEM10B)
//   groundA.png      4 m/px  R water, G road (major 255 / mid 180 / minor 110), B rail
//   groundB.png      8 m/px  R forest, G park & grass, B temple/shrine/castle grounds & cemeteries
//   groundC.png      8 m/px  R building contact shade, G sand (pitches, school grounds, gravel bars), B farmland
//   buildings.bin    procedural massing boxes, 12 bytes each (see writeBuildings)
//   heritage.json    temple / shrine / castle / palace buildings from real footprints (oriented boxes + roof type)
//   trees.bin        tree spheres, 6 bytes each (see writeTrees)
//   streets.json     named streets (polylines + label anchors), bridges
//   meta.json        extents, grid sizes, counts
//
// The city is deliberately not 1:1: OSM streets, water, parks and grounds carve the land into blocks,
// blocks are split into simplified lots sized from the real local building density, and a lot only gets a
// building where OpenStreetMap has one. Heritage sites use their real footprints, simplified to boxes.
//
// Data © OpenStreetMap contributors (ODbL 1.0); elevation © 国土地理院 (GSI).
// Usage: node scripts/build-data.mjs

import fs from 'node:fs';
import { PNG } from 'pngjs';
import * as G from './lib/geo.mjs';
import { Grid, ptsOf, areaRings, fillRings, strokeLine, fillOBB, gaussian, distanceTransform, minAreaRect, simplify, rng, hash2, polyArea, decompose } from './lib/raster.mjs';
import { buildDem, demAt } from './lib/dem.mjs';
import { STREETS } from '../src/data/streets.js';

const OUT = 'public/data';
fs.mkdirSync(OUT, { recursive: true });
const OSM_DIR = process.env.OSM_DIR || '.cache/osm';
const load = (n) => {
  const f = `${OSM_DIR}/${n}`;
  if (!fs.existsSync(f)) { console.warn(`  (missing ${f}: building without it)`); return { elements: [] }; }
  return JSON.parse(fs.readFileSync(f, 'utf8'));
};
const t0 = Date.now();
const lap = (msg) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}`);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const inMap = (x, z) => x >= G.MAP.x0 && x < G.MAP.x1 && z >= G.MAP.z0 && z < G.MAP.z1;

// ---------------------------------------------------------------- config
// Hand-placed zones (lat/lon boxes). Historic districts keep small two-storey houses with tiled roofs;
// the downtown core and the station area get the taller commercial frontage.
const ZONES = {
  historic: [
    [34.9990, 135.7715, 35.0075, 135.7790], // Gion, Hanamikōji, Shirakawa
    [35.0032, 135.7700, 35.0097, 135.7720], // Pontochō
    [34.9945, 135.7770, 35.0030, 135.7835], // Higashiyama: Sannenzaka, Ninenzaka, Ishibe-kōji
    [35.0265, 135.7385, 35.0305, 135.7445], // Kamishichiken
    [35.0230, 135.6600, 35.0310, 135.6710], // Saga-Toriimoto
    [34.9795, 135.7620, 34.9840, 135.7680], // Shichijō machiya south of the station
  ],
  nishijin: [[35.0240, 135.7380, 35.0400, 135.7560]],
  core: [[34.9960, 135.7495, 35.0115, 135.7712]], // Oike–Gojō, Horikawa–Kawaramachi
  station: [[34.9805, 135.7480, 34.9905, 135.7680]],
};
const zoneBoxes = Object.fromEntries(Object.entries(ZONES).map(([k, list]) => [k, list.map(([s, w, n, e]) => [G.toX(w), G.toZ(n), G.toX(e), G.toZ(s)])]));
const inZone = (name, x, z) => zoneBoxes[name].some(([x0, z0, x1, z1]) => x >= x0 && x <= x1 && z >= z0 && z <= z1);

// ---------------------------------------------------------------- 1. elevation
const { H } = buildDem();
{
  const dem = new Uint16Array(G.DEM_NX * G.DEM_NZ);
  for (let i = 0; i < dem.length; i++) dem[i] = clamp(Math.round(H[i] * 10), 0, 65535);
  fs.writeFileSync(`${OUT}/dem.bin`, Buffer.from(dem.buffer));
}
const slopeAt = (x, z) => {
  const e = 20;
  const gx = (demAt(H, x + e, z) - demAt(H, x - e, z)) / (2 * e), gz = (demAt(H, x, z + e) - demAt(H, x, z - e)) / (2 * e);
  return Math.hypot(gx, gz);
};
lap('dem');

// ---------------------------------------------------------------- 2. land-cover flags on the 2 m grid
const F = {
  ROAD_MINOR: 1, ROAD_MID: 2, ROAD_MAJOR: 4, WATER: 8, GREEN: 16, FOREST: 32, GROUNDS: 64, RAIL: 128,
  SAND: 256, FARM: 512, CEMETERY: 1024, PARKING: 2048, BUILT: 4096, PATH: 8192,
};
const L = new Grid(G.FINE_W, G.FINE_H, G.FINE, G.MAP.x0, G.MAP.z0, Uint16Array);
const flag = (f) => (idx) => { L.d[idx] |= f; };

const ROAD_W = {
  motorway: 20, motorway_link: 8, trunk: 18, trunk_link: 8, primary: 16, primary_link: 8, secondary: 13, secondary_link: 7,
  tertiary: 9, tertiary_link: 6, unclassified: 6, residential: 4.5, living_street: 4, pedestrian: 5, service: 3.5, road: 5,
};
const MAJOR = new Set(['motorway', 'trunk', 'primary', 'secondary', 'motorway_link', 'trunk_link', 'primary_link']);
const MID = new Set(['tertiary', 'tertiary_link', 'secondary_link', 'unclassified']);

const roads = load('roads.json').elements;
const roadWidth = (t) => {
  let w = ROAD_W[t.highway];
  if (!w) return 0;
  const tw = parseFloat(t.width), lanes = parseFloat(t.lanes);
  if (tw > 0) w = clamp(tw, 2.5, 60);
  else if (lanes > 0) w = Math.max(w, Math.min(50, lanes * 3.2 + (t.oneway === 'yes' ? 1.5 : 4)));
  return w;
};
const orient = { C: null, S: null, W: null, tw: 0, th: 0, cell: 100 };
orient.tw = Math.ceil(G.MAP_W / orient.cell); orient.th = Math.ceil(G.MAP_H / orient.cell);
orient.C = new Float64Array(orient.tw * orient.th); orient.S = new Float64Array(orient.tw * orient.th); orient.W = new Float64Array(orient.tw * orient.th);
const bridgesOut = [];
for (const el of roads) {
  const t = el.tags || {};
  if (!el.geometry) continue;
  if (t.tunnel && t.tunnel !== 'no' && t.tunnel !== 'building_passage') continue;
  if (t.highway === 'service' && /parking_aisle|driveway|drive-through/.test(t.service || '')) continue;
  const pts = ptsOf(el.geometry);
  if (t.area === 'yes') {
    const rings = areaRings(el);
    if (rings) fillRings(L, rings, flag(F.ROAD_MINOR));
    continue;
  }
  const w = roadWidth(t);
  if (!w) continue;
  const f = MAJOR.has(t.highway) ? F.ROAD_MAJOR : MID.has(t.highway) ? F.ROAD_MID : F.ROAD_MINOR;
  strokeLine(L, pts, w, flag(f));
  // orientation field: angle mod 90 deg, weighted by length (and by importance)
  const k = f === F.ROAD_MAJOR ? 3 : f === F.ROAD_MID ? 2 : 1;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 1) continue;
    const a4 = 4 * Math.atan2(bz - az, bx - ax);
    const ti = Math.floor(((ax + bx) / 2 - G.MAP.x0) / orient.cell), tj = Math.floor(((az + bz) / 2 - G.MAP.z0) / orient.cell);
    if (ti < 0 || tj < 0 || ti >= orient.tw || tj >= orient.th) continue;
    const o = tj * orient.tw + ti;
    orient.C[o] += Math.cos(a4) * len * k; orient.S[o] += Math.sin(a4) * len * k; orient.W[o] += len * k;
  }
  if (t.bridge && t.bridge !== 'no' && w >= 4) bridgesOut.push({ pts, w, name: t.name || '', hw: t.highway });
}
lap(`roads: ${roads.length} ways`);

// smoothed orientation (angle of the local street grid, in [0, pi/2))
const orientAngle = new Float32Array(orient.tw * orient.th);
for (let tj = 0; tj < orient.th; tj++) for (let ti = 0; ti < orient.tw; ti++) {
  let C = 0, S = 0;
  for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
    const i = ti + di, j = tj + dj;
    if (i < 0 || j < 0 || i >= orient.tw || j >= orient.th) continue;
    const k = di === 0 && dj === 0 ? 2 : 1;
    C += orient.C[j * orient.tw + i] * k; S += orient.S[j * orient.tw + i] * k;
  }
  orientAngle[tj * orient.tw + ti] = C === 0 && S === 0 ? 0 : Math.atan2(S, C) / 4;
}
const angleAt = (x, z) => {
  const ti = clamp(Math.floor((x - G.MAP.x0) / orient.cell), 0, orient.tw - 1), tj = clamp(Math.floor((z - G.MAP.z0) / orient.cell), 0, orient.th - 1);
  return orientAngle[tj * orient.tw + ti];
};

// paths: pedestrian streets and named walks only (sidewalks and mountain trails stay unmapped)
const paths = load('paths.json').elements;
const namedPaths = [];
for (const el of paths) {
  const t = el.tags || {};
  if (!el.geometry) continue;
  if (t.tunnel && t.tunnel !== 'no') continue;
  const pts = ptsOf(el.geometry);
  if (t.highway === 'pedestrian' && t.area === 'yes') { const r = areaRings(el); if (r) fillRings(L, r, flag(F.ROAD_MINOR)); continue; }
  if (t.highway === 'pedestrian') { strokeLine(L, pts, 4, flag(F.ROAD_MINOR)); continue; }
  if (t.footway === 'sidewalk' || t.footway === 'crossing') continue;
  if (t.name) { strokeLine(L, pts, 2.5, flag(F.PATH)); namedPaths.push({ name: t.name, pts }); }
  else strokeLine(L, pts, 1.6, flag(F.PATH));
}
lap(`paths: ${paths.length} ways`);

// rail
const railLines = [];
for (const el of load('rail.json').elements) {
  const t = el.tags || {};
  if (!el.geometry) continue;
  if ((t.tunnel && t.tunnel !== 'no') || t.location === 'underground' || parseInt(t.layer) < 0) continue;
  if (/disused|abandoned|subway/.test(t.railway)) continue;
  const pts = ptsOf(el.geometry);
  const w = t.railway === 'tram' ? 3.5 : t.service === 'yard' || t.service === 'siding' ? 4 : 5;
  strokeLine(L, pts, w, flag(F.RAIL));
  if (!t.service) railLines.push({ pts: simplify(pts, 3), kind: t.railway, name: t.name || '', bridge: !!(t.bridge && t.bridge !== 'no') });
}
lap('rail');

// water
const WATER_W = { river: 18, canal: 7, stream: 3, ditch: 2, drain: 2 };
const waterLines = [];
for (const el of load('water.json').elements) {
  const t = el.tags || {};
  if ((t.tunnel && t.tunnel !== 'no') || t.location === 'underground' || t.covered === 'yes') continue;
  const rings = areaRings(el);
  if (rings && (t.natural === 'water' || t.waterway === 'riverbank' || t.landuse === 'reservoir' || t.landuse === 'basin' || t.type === 'multipolygon')) {
    if (t.natural === 'water' || t.waterway === 'riverbank' || t.landuse) { fillRings(L, rings, flag(F.WATER)); continue; }
  }
  if (el.type === 'way' && el.geometry && WATER_W[t.waterway]) {
    const pts = ptsOf(el.geometry);
    const w = parseFloat(t.width) > 0 ? clamp(parseFloat(t.width), 1.5, 80) : WATER_W[t.waterway];
    strokeLine(L, pts, w, flag(F.WATER));
    waterLines.push({ pts, w, kind: t.waterway, name: t.name || '' });
  }
}
lap('water');

// land use, leisure, grounds
const groundsList = []; // { rings, tags, area }
const zoneGrid = new Grid(G.MAP_W / 8, G.MAP_H / 8, 8, G.MAP.x0, G.MAP.z0, Uint8Array); // 1 res, 2 commercial, 3 industrial, 4 civic/education
const bridgeAreas = [];
const lu = load('landuse.json').elements;
for (const el of lu) {
  const t = el.tags || {};
  const rings = areaRings(el);
  if (!rings) continue;
  const area = Math.abs(rings.reduce((s, r) => s + polyArea(r), 0));
  const v = (k) => t[k] || '';
  const lu_ = v('landuse'), le = v('leisure'), na = v('natural'), am = v('amenity'), hi = v('historic'), to = v('tourism');
  if (v('man_made') === 'bridge') { bridgeAreas.push({ rings, name: t.name || '' }); continue; }
  if (lu_ === 'forest' || na === 'wood') fillRings(L, rings, flag(F.FOREST));
  else if (/^(grass|meadow|village_green|recreation_ground|allotments)$/.test(lu_) || /^(park|garden|common|playground|golf_course)$/.test(le) || /^(scrub|grassland|heath|wetland)$/.test(na) || to === 'zoo') fillRings(L, rings, flag(F.GREEN));
  else if (/^(cemetery)$/.test(lu_) || am === 'grave_yard') fillRings(L, rings, flag(F.CEMETERY));
  else if (/^(farmland|orchard|vineyard|plant_nursery)$/.test(lu_)) fillRings(L, rings, flag(F.FARM));
  else if (/^(pitch|track|stadium)$/.test(le) || /^(sand|beach|shingle)$/.test(na)) fillRings(L, rings, flag(F.SAND));
  else if (am === 'parking' && !/multi-storey|underground|rooftop/.test(v('parking'))) fillRings(L, rings, flag(F.PARKING));
  else if (lu_ === 'railway') fillRings(L, rings, flag(F.RAIL));
  if (lu_ === 'religious' || am === 'place_of_worship' || hi === 'castle' || hi === 'palace') {
    // a place_of_worship mapped on the building itself is not grounds
    if (!(t.building && area < 1500)) groundsList.push({ rings, tags: t, area });
  }
  const zc = lu_ === 'residential' ? 1 : /^(commercial|retail)$/.test(lu_) ? 2 : lu_ === 'industrial' ? 3 : /^(school|university|college|kindergarten|hospital)$/.test(am) || lu_ === 'education' ? 4 : 0;
  if (zc) fillRings(zoneGrid, rings, (i) => { if (zc === 4 || !zoneGrid.d[i]) zoneGrid.d[i] = zc; });
}
// named palace / castle grounds that are tagged only by name
groundsList.sort((a, b) => b.area - a.area);
const groundsId = new Grid(G.MAP_W / 4, G.MAP_H / 4, 4, G.MAP.x0, G.MAP.z0, Int32Array);
groundsId.d.fill(-1);
groundsList.forEach((g, gi) => {
  fillRings(L, g.rings, flag(F.GROUNDS));
  fillRings(groundsId, g.rings, (i) => { groundsId.d[i] = gi; });
});
lap(`landuse: ${lu.length} areas, ${groundsList.length} grounds`);

// ---------------------------------------------------------------- 3. real buildings (centres only)
const REAL_TYPE = (b) => {
  if (/^(house|detached|residential|terrace|semidetached_house|bungalow|farm|hut|cabin)$/.test(b)) return 1; // house
  if (/^(apartments|dormitory)$/.test(b)) return 2;
  if (/^(commercial|retail|office|hotel|supermarket|kiosk|shop|mall)$/.test(b)) return 3;
  if (/^(industrial|warehouse|factory|manufacture|hangar|storage_tank|service|transportation|garages|garage|shed|barn|greenhouse|roof|carport)$/.test(b)) return 4;
  if (/^(school|university|college|kindergarten|hospital|public|civic|government|train_station|fire_station|police|townhall|sports_hall|stadium|museum|library|gymnasium)$/.test(b)) return 5;
  if (/^(temple|shrine|church|religious|chapel|cathedral|monastery|pagoda|gate)$/.test(b)) return 6;
  return 0; // yes / unknown
};
const tsv = fs.readFileSync(`${OSM_DIR}/buildings.tsv`, 'utf8').split('\n');
const RB = { x: [], z: [], type: [], levels: [] };
for (const line of tsv) {
  if (!line) continue;
  const [lat, lon, b, lv, ht] = line.split('\t');
  const x = G.toX(+lon), z = G.toZ(+lat);
  if (!inMap(x, z)) continue;
  let levels = parseFloat(lv) || 0;
  if (!levels && parseFloat(ht) > 0) levels = parseFloat(ht) / 3.2;
  RB.x.push(x); RB.z.push(z); RB.type.push(REAL_TYPE(b)); RB.levels.push(Math.min(levels, 40));
}
const NRB = RB.x.length;
lap(`real buildings: ${NRB}`);

// ---------------------------------------------------------------- 4. tall buildings with real footprints (skyline)
const SKIP_TALL = /京都タワー|Kyoto Tower/;
const tallOut = [];
{
  const seen = new Set();
  for (const el of load('tall.json').elements) {
    const t = el.tags || {};
    if (el.type !== 'way' || !t.building || seen.has(el.id)) continue;
    seen.add(el.id);
    if (SKIP_TALL.test(t.name || '')) continue;
    // pagodas, halls and anything in temple / shrine / castle grounds are drawn by the heritage builder
    if (/^(pagoda|temple|shrine|church|religious|gate)$/.test(t.building) || t['tower:type'] === 'pagoda') continue;
    {
      const g0 = el.geometry && el.geometry[0];
      if (g0 && groundsId.at(G.toX(g0.lon), G.toZ(g0.lat)) >= 0) continue;
    }
    let h = parseFloat(t.height);
    const lv = parseFloat(t['building:levels']);
    if (!(h > 0)) h = lv > 0 ? lv * 3.4 : 0;
    if (h < 17) continue;
    const rings = areaRings(el);
    if (!rings) continue;
    if (Math.abs(polyArea(rings[0])) < 150) continue;
    h = Math.min(h, 70);
    for (const r of decompose(rings[0], { minFill: 0.65, maxDepth: 5, minArea: 40 })) {
      if (!inMap(r.cx, r.cz) || r.w > 260) continue;
      tallOut.push({ ...r, h, name: t.name || '' });
      fillOBB(L, r.cx, r.cz, r.w / 2 + 1, r.d / 2 + 1, r.a, flag(F.BUILT));
    }
  }
}
lap(`tall buildings: ${tallOut.length}`);

// ---------------------------------------------------------------- 5. heritage buildings (real footprints in grounds)
const heritage = [];
{
  const els = load('heritage.json').elements;
  const seen = new Set();
  for (const el of els) {
    if (el.type !== 'way' || seen.has(el.id)) continue;
    seen.add(el.id);
    const t = el.tags || {};
    const rings = areaRings(el);
    if (!rings) continue;
    const ring = rings[0];
    const b0 = t.building || '';
    if (b0 === 'no' || b0 === 'roof' || b0 === 'construction') continue;
    const isWall = b0 === 'wall' || t.barrier === 'wall';
    // complex outlines (courtyard wings, walls drawn as thin polygons) become several boxes
    const pieces = decompose(ring, isWall ? { minFill: 0.7, maxDepth: 9, minArea: 2 } : { minFill: 0.6, maxDepth: 5, minArea: 10 });
    for (const r of pieces) {
    const area = r.area;
    if (area < (isWall ? 2 : 12) || area > 12000 || r.w > 170) continue;
    if (!inMap(r.cx, r.cz)) continue;
    const gi = groundsId.at(r.cx, r.cz);
    const g = gi >= 0 ? groundsList[gi].tags : {};
    const name = t.name || '';
    const b = t.building || '';
    const rel = g.religion || t.religion || '';
    let style = rel === 'shinto' ? 1 : g.historic === 'palace' || /御所|離宮|御苑/.test(g.name || '') ? 3 : g.historic === 'castle' || /城/.test(g.name || '') ? 2 : 0; // 0 temple, 1 shrine, 2 castle, 3 palace
    // roof: 0 flat, 1 gable, 2 hip; pagodas are their own type
    let roof = area > 70 ? 2 : 1;
    let kind = 0; // 0 hall, 1 pagoda, 2 gate, 3 modern (flat)
    let stories = 1;
    const isPagoda = b === 'pagoda' || /五重塔|三重塔|多宝塔|五重の塔|三重の塔/.test(name) || t['tower:type'] === 'pagoda';
    if (isWall) { kind = 4; roof = 1; }
    else if (isPagoda) { kind = 1; stories = clamp(parseInt(t['building:levels']) || (/五重/.test(name) ? 5 : /多宝/.test(name) ? 2 : 3), 2, 7); }
    else if (b === 'gate' || /門$/.test(name)) kind = 2;
    else if (/^(apartments|house|residential|office|commercial|school|garage|parking|hotel)$/.test(b)) { kind = 3; roof = 1; }
    const lv = parseFloat(t['building:levels']) || 1;
    let h = parseFloat(t.height);
    const span = r.d;
    let wall, rh;
    if (kind === 4) { wall = 3.4; rh = 0.9; }
    else if (kind === 1) { h = h > 0 ? h : stories === 5 ? 40 : stories === 3 ? 24 : 16; wall = h; rh = 0; }
    else {
      wall = clamp(2.8 + Math.sqrt(area) * 0.18, 3, 11) * (lv > 1 && kind !== 2 ? Math.min(lv, 3) * 0.75 : 1);
      if (kind === 2) wall = clamp(3 + Math.sqrt(area) * 0.25, 4, 12);
      rh = clamp(span * (style === 1 ? 0.32 : 0.42), 1.5, 14); // temples: big steep roofs
      if (kind === 3) { wall = Math.max(3, lv * 3); rh = clamp(span * 0.25, 1, 4); }
      if (h > 0 && kind !== 3) { const s = h / (wall + rh); wall *= s; rh *= s; }
    }
    if (style === 2 && /天守|櫓/.test(name)) { kind = 1; stories = 3; }
    heritage.push([+r.cx.toFixed(1), +r.cz.toFixed(1), +r.w.toFixed(1), +r.d.toFixed(1), +r.a.toFixed(3), +wall.toFixed(1), +rh.toFixed(1), roof, style, kind, stories]);
    fillOBB(L, r.cx, r.cz, r.w / 2 + 0.5, r.d / 2 + 0.5, r.a, flag(F.BUILT));
    }
  }
}
lap(`heritage buildings: ${heritage.length}`);

// ---------------------------------------------------------------- 6. blocks -> lots -> buildings
const BLOCKED = F.ROAD_MINOR | F.ROAD_MID | F.ROAD_MAJOR | F.WATER | F.GREEN | F.GROUNDS | F.RAIL | F.SAND | F.FARM | F.CEMETERY | F.PARKING | F.BUILT;
const W = L.w, Hh = L.h, N = W * Hh;
const label = new Int32Array(N); // 0 = unvisited/blocked, >0 block id
const order = new Int32Array(N);
const blockStart = [0];
{
  let tail = 0, id = 0;
  for (let p = 0; p < N; p++) {
    if (label[p] || (L.d[p] & BLOCKED)) continue;
    id++;
    label[p] = id; order[tail++] = p;
    let head = blockStart[blockStart.length - 1];
    while (head < tail) {
      const q = order[head++];
      const i = q % W, j = (q - i) / W;
      if (i > 0 && !label[q - 1] && !(L.d[q - 1] & BLOCKED)) { label[q - 1] = id; order[tail++] = q - 1; }
      if (i < W - 1 && !label[q + 1] && !(L.d[q + 1] & BLOCKED)) { label[q + 1] = id; order[tail++] = q + 1; }
      if (j > 0 && !label[q - W] && !(L.d[q - W] & BLOCKED)) { label[q - W] = id; order[tail++] = q - W; }
      if (j < Hh - 1 && !label[q + W] && !(L.d[q + W] & BLOCKED)) { label[q + W] = id; order[tail++] = q + W; }
    }
    blockStart.push(tail);
  }
  lap(`blocks: ${id}`);
}
const NB = blockStart.length - 1;

// real buildings per block (CSR)
const rbBlock = new Int32Array(NRB);
const blockRbCount = new Int32Array(NB + 1);
for (let k = 0; k < NRB; k++) {
  const i = Math.floor(L.px(RB.x[k])), j = Math.floor(L.pz(RB.z[k]));
  let b = 0;
  if (i >= 0 && j >= 0 && i < W && j < Hh) {
    b = label[j * W + i];
    if (!b) { // centre fell on a road edge or setback: look around
      for (let r = 1; r <= 3 && !b; r++) for (const [di, dj] of [[r, 0], [-r, 0], [0, r], [0, -r]]) {
        const ii = i + di, jj = j + dj;
        if (ii >= 0 && jj >= 0 && ii < W && jj < Hh && label[jj * W + ii]) { b = label[jj * W + ii]; break; }
      }
    }
  }
  rbBlock[k] = b;
  if (b) blockRbCount[b]++;
}
const rbStart = new Int32Array(NB + 2);
for (let b = 1; b <= NB; b++) rbStart[b + 1] = rbStart[b] + blockRbCount[b];
const rbList = new Int32Array(NRB);
{
  const fillp = rbStart.slice();
  for (let k = 0; k < NRB; k++) if (rbBlock[k]) rbList[fillp[rbBlock[k]]++] = k;
}

// distance to major / mid roads (4 m grid) for street frontage
const D4W = G.MAP_W / 4, D4H = G.MAP_H / 4;
const majorAt4 = (idx) => {
  const i = idx % D4W, j = (idx - i) / D4W;
  const p = (j * 2) * W + i * 2;
  return (L.d[p] | L.d[p + 1] | L.d[p + W] | L.d[p + W + 1]) & F.ROAD_MAJOR;
};
const distMajor = distanceTransform(D4W, D4H, majorAt4);
const distMajorAt = (x, z) => {
  const i = clamp(Math.floor((x - G.MAP.x0) / 4), 0, D4W - 1), j = clamp(Math.floor((z - G.MAP.z0) / 4), 0, D4H - 1);
  return distMajor[j * D4W + i] * 4;
};
lap('frontage distance');

// building record: cx, cz, w (along a), d, h, a, type, roof
//   type: 0 house, 1 apartment, 2 commercial, 3 industrial, 4 civic, 5 machiya (historic)
const out = [];
const R = rng(20251111);
const TILE = 160;
let tileBuckets = new Map(); // real buildings of the current large block, by tile
const maxRect = (m, nu, nv) => { // largest all-true rectangle in an nu x nv boolean matrix (row-major by v)
  const hgt = new Int32Array(nu);
  let best = null;
  for (let v = 0; v < nv; v++) {
    for (let u = 0; u < nu; u++) hgt[u] = m[v * nu + u] ? hgt[u] + 1 : 0;
    const st = [];
    for (let u = 0; u <= nu; u++) {
      const hh = u < nu ? hgt[u] : 0;
      let start = u;
      while (st.length && st[st.length - 1][1] >= hh) {
        const [s, h0] = st.pop();
        const area = h0 * (u - s);
        if (!best || area > best.area) best = { area, u0: s, u1: u, v0: v - h0 + 1, v1: v + 1 };
        start = s;
      }
      st.push([start, hh]);
    }
  }
  return best;
};

function processSubBlock(pix, bId, tileKey) {
  if (pix.length < 25) return;
  // centroid and orientation
  let sx = 0, sz = 0;
  for (const p of pix) { const i = p % W, j = (p - i) / W; sx += i; sz += j; }
  const cx = G.MAP.x0 + (sx / pix.length + 0.5) * G.FINE, cz = G.MAP.z0 + (sz / pix.length + 0.5) * G.FINE;
  const a = angleAt(cx, cz);
  const ca = Math.cos(a), sa = Math.sin(a);
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const p of pix) {
    const i = p % W, j = (p - i) / W;
    const x = G.MAP.x0 + (i + 0.5) * G.FINE - cx, z = G.MAP.z0 + (j + 0.5) * G.FINE - cz;
    const u = x * ca + z * sa, v = -x * sa + z * ca;
    if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
  }
  u0 -= 1; v0 -= 1; u1 += 1; v1 += 1;
  // real buildings in this sub-block
  const reals = [];
  const candidates = tileKey === null ? rbList.subarray(rbStart[bId], rbStart[bId + 1]) : (tileBuckets.get(tileKey) || []);
  for (const r of candidates) {
    const x = RB.x[r] - cx, z = RB.z[r] - cz;
    reals.push([x * ca + z * sa, -x * sa + z * ca, r]);
  }
  if (!reals.length) return;
  const A = pix.length * G.FINE * G.FINE;
  const historic = inZone('historic', cx, cz), nishijin = inZone('nishijin', cx, cz), core = inZone('core', cx, cz), station = inZone('station', cx, cz);
  const gen = historic ? 1.05 : nishijin ? 1.25 : core ? 1.7 : 1.5;
  const target = clamp((A / reals.length) * gen, historic ? 55 : 70, 2600);
  const minSide = historic ? 5.5 : 6.5;
  // recursive split of the oriented box into lots
  const lots = [];
  const split = (a0, a1, b0, b1, depth) => {
    const lu_ = a1 - a0, lv = b1 - b0, area = lu_ * lv;
    if (area <= target * (0.65 + 0.7 * R()) || depth > 16 || (lu_ < minSide * 2 && lv < minSide * 2)) { lots.push([a0, a1, b0, b1]); return; }
    let alongU = lu_ >= lv;
    if (lu_ < minSide * 2) alongU = false; else if (lv < minSide * 2) alongU = true;
    const t = 0.5 + (R() - 0.5) * 0.36;
    if (alongU) { const m = a0 + lu_ * t; split(a0, m, b0, b1, depth + 1); split(m, a1, b0, b1, depth + 1); }
    else { const m = b0 + lv * t; split(a0, a1, b0, m, depth + 1); split(a0, a1, m, b1, depth + 1); }
  };
  split(u0, u1, v0, v1, 0);

  const S = 1.0; // sampling step in metres
  for (const [a0, a1, b0, b1] of lots) {
    // real buildings inside the lot
    let n = 0, maxLv = 0;
    const tcount = new Int32Array(8);
    for (const [u, v, r] of reals) {
      if (u >= a0 - 0.5 && u <= a1 + 0.5 && v >= b0 - 0.5 && v <= b1 + 0.5) { n++; tcount[RB.type[r]]++; if (RB.levels[r] > maxLv) maxLv = RB.levels[r]; }
    }
    if (!n) continue;
    // validity matrix
    const nu = Math.max(1, Math.round((a1 - a0) / S)), nv = Math.max(1, Math.round((b1 - b0) / S));
    const du = (a1 - a0) / nu, dv = (b1 - b0) / nv;
    const m = new Uint8Array(nu * nv);
    for (let jv = 0; jv < nv; jv++) for (let iu = 0; iu < nu; iu++) {
      const u = a0 + (iu + 0.5) * du, v = b0 + (jv + 0.5) * dv;
      const x = cx + u * ca - v * sa, z = cz + u * sa + v * ca;
      const i = Math.floor(L.px(x)), j = Math.floor(L.pz(z));
      if (i < 0 || j < 0 || i >= W || j >= Hh) continue;
      const p = j * W + i;
      m[jv * nu + iu] = label[p] === bId && !(L.d[p] & F.BUILT) ? 1 : 0;
    }
    const best = maxRect(m, nu, nv);
    if (!best) continue;
    let ra0 = a0 + best.u0 * du, ra1 = a0 + best.u1 * du, rb0 = b0 + best.v0 * dv, rb1 = b0 + best.v1 * dv;
    // setbacks: gaps between neighbours, bigger for larger buildings
    const big = (ra1 - ra0) * (rb1 - rb0) > 400;
    const sb = () => (historic ? 0.25 + R() * 0.35 : big ? 0.8 + R() * 1.6 : 0.4 + R() * 0.8);
    ra0 += sb(); ra1 -= sb(); rb0 += sb(); rb1 -= sb();
    const lw = ra1 - ra0, ld = rb1 - rb0;
    if (lw < 3.5 || ld < 3.5 || lw * ld < 22) continue;
    const area = lw * ld;
    // typology
    let dom = 0, domN = 0;
    for (let k = 1; k < 7; k++) if (tcount[k] > domN) { dom = k; domN = tcount[k]; }
    const zc = zoneGrid.at(cx + ((ra0 + ra1) / 2) * ca - ((rb0 + rb1) / 2) * sa, cz + ((ra0 + ra1) / 2) * sa + ((rb0 + rb1) / 2) * ca);
    const bx = cx + ((ra0 + ra1) / 2) * ca - ((rb0 + rb1) / 2) * sa, bz = cz + ((ra0 + ra1) / 2) * sa + ((rb0 + rb1) / 2) * ca;
    const front = distMajorAt(bx, bz) < 22 + Math.min(lw, ld) * 0.5;
    let type, floors;
    const r = R();
    if (historic || (nishijin && area < 260 && !front)) { type = 5; floors = r < 0.12 ? 1 : r < 0.9 ? 2 : 3; }
    else if (dom === 4 || (zc === 3 && dom !== 1 && area > 160)) { type = 3; floors = r < 0.4 ? 1 : r < 0.8 ? 2 : 3; }
    else if (dom === 5 || zc === 4) { type = 4; floors = area < 200 ? 2 + Math.floor(r * 2) : 3 + Math.floor(r * 3); }
    else if (dom === 3 || ((core || station) && (front || area > 300)) || (front && area > 220)) {
      type = 2;
      floors = core || station ? (front ? 6 + Math.floor(r * 5) : 3 + Math.floor(r * 4)) : front ? 3 + Math.floor(r * 5) : 2 + Math.floor(r * 3);
    } else if (dom === 2 || area > 330) { type = 1; floors = 3 + Math.floor(r * (area > 600 ? 6 : 4)); }
    else { type = 0; floors = r < 0.08 ? 1 : r < 0.82 ? 2 : 3; }
    if (maxLv >= 1) floors = Math.round(Math.max(1, Math.min(maxLv, 16)));
    if ((type === 0 || type === 5) && floors > 3) type = 1;
    const fh = type === 3 ? 4.4 : type === 2 || type === 4 ? 3.5 : 3.0;
    let h = floors * fh + (type === 0 || type === 5 ? 0.3 : 0.6);
    if (core && h > 33) h = 31 + R() * 2; // Kyoto's 31 m height limit
    // long side first; gable ridge runs along it
    let w = lw, d = ld, ang = a;
    if (ld > lw) { w = ld; d = lw; ang = a + Math.PI / 2; }
    const roof = type === 0 || type === 5 ? 1 : 0;
    out.push([bx, bz, w, d, h, ang, type, roof]);
    fillOBB(L, bx, bz, lw / 2, ld / 2, a, flag(F.BUILT));
  }
}

for (let b = 1; b <= NB; b++) {
  const s = blockStart[b - 1], e = blockStart[b];
  const n = e - s;
  if (n < 25 || blockRbCount[b] === 0) continue;
  const pix = order.subarray(s, e);
  // bounding box of the block in pixels
  let i0 = Infinity, i1 = -1, j0 = Infinity, j1 = -1;
  for (const p of pix) { const i = p % W, j = (p - i) / W; if (i < i0) i0 = i; if (i > i1) i1 = i; if (j < j0) j0 = j; if (j > j1) j1 = j; }
  if ((i1 - i0) * G.FINE <= TILE * 1.2 && (j1 - j0) * G.FINE <= TILE * 1.2) { processSubBlock(pix, b, null); continue; }
  // large block: cut by the tile grid
  const groups = new Map();
  tileBuckets = new Map();
  for (let k = rbStart[b]; k < rbStart[b + 1]; k++) {
    const r = rbList[k];
    const key = `${Math.floor((RB.x[r] - G.MAP.x0) / TILE)},${Math.floor((RB.z[r] - G.MAP.z0) / TILE)}`;
    let a = tileBuckets.get(key);
    if (!a) tileBuckets.set(key, (a = []));
    a.push(r);
  }
  for (const p of pix) {
    const i = p % W, j = (p - i) / W;
    const k = `${Math.floor(((i + 0.5) * G.FINE) / TILE)},${Math.floor(((j + 0.5) * G.FINE) / TILE)}`;
    let g = groups.get(k);
    if (!g) groups.set(k, (g = []));
    g.push(p);
  }
  for (const [k, g] of groups) processSubBlock(g, b, k);
}
lap(`procedural buildings: ${out.length}`);

// tall buildings join the city list as flat commercial boxes
for (const t of tallOut) out.push([t.cx, t.cz, t.w, t.d, t.h, t.a, 2, 0]);

// ---------------------------------------------------------------- 7. trees
// kind: 0 forest, 1 park, 2 street (ginkgo / zelkova), 3 cherry, 4 temple garden (maples), 5 pine
const trees = [];
const TR = rng(77);
const freeAt = (x, z, mask) => {
  const i = Math.floor(L.px(x)), j = Math.floor(L.pz(z));
  if (i < 0 || j < 0 || i >= W || j >= Hh) return false;
  return !(L.d[j * W + i] & mask);
};
const realNear = new Grid(G.MAP_W / 20, G.MAP_H / 20, 20, G.MAP.x0, G.MAP.z0, Uint16Array);
for (let k = 0; k < NRB; k++) { const i = Math.floor(realNear.px(RB.x[k])), j = Math.floor(realNear.pz(RB.z[k])); if (i >= 0 && j >= 0 && i < realNear.w && j < realNear.h) realNear.d[j * realNear.w + i]++; }
const urbanAt = (x, z) => {
  const i = Math.floor(realNear.px(x)), j = Math.floor(realNear.pz(z));
  let s = 0;
  for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
    const ii = i + di, jj = j + dj;
    if (ii >= 0 && jj >= 0 && ii < realNear.w && jj < realNear.h) s += realNear.d[jj * realNear.w + ii];
  }
  return s;
};
const HARD = F.ROAD_MINOR | F.ROAD_MID | F.ROAD_MAJOR | F.WATER | F.RAIL | F.BUILT | F.SAND | F.PARKING | F.FARM;
{
  // forest and wild mountain slopes
  const SP = 17;
  for (let z = G.MAP.z0 + SP / 2; z < G.MAP.z1; z += SP) for (let x = G.MAP.x0 + SP / 2; x < G.MAP.x1; x += SP) {
    const jx = x + (TR() - 0.5) * SP * 0.9, jz = z + (TR() - 0.5) * SP * 0.9;
    if (!inMap(jx, jz)) continue;
    const i = Math.floor(L.px(jx)), j = Math.floor(L.pz(jz));
    const f = L.d[j * W + i];
    if (f & HARD) continue;
    const forest = f & F.FOREST;
    const wild = !forest && !(f & (F.GREEN | F.GROUNDS | F.CEMETERY)) && urbanAt(jx, jz) === 0 && slopeAt(jx, jz) > 0.07;
    const groundsForest = (f & F.GROUNDS) && slopeAt(jx, jz) > 0.12;
    if (!forest && !wild && !groundsForest) continue;
    if (forest && urbanAt(jx, jz) > 6 && TR() < 0.6) continue; // forest polygons that overlap town edges
    trees.push([jx, jz, 6.5 + TR() * 4, groundsForest && !forest ? 4 : 0]);
  }
  const nForest = trees.length;
  // parks, gardens, grounds
  const SP2 = 10;
  for (let z = G.MAP.z0 + SP2 / 2; z < G.MAP.z1; z += SP2) for (let x = G.MAP.x0 + SP2 / 2; x < G.MAP.x1; x += SP2) {
    const jx = x + (TR() - 0.5) * SP2, jz = z + (TR() - 0.5) * SP2;
    if (!inMap(jx, jz)) continue;
    const i = Math.floor(L.px(jx)), j = Math.floor(L.pz(jz));
    const f = L.d[j * W + i];
    if (f & (HARD | F.FOREST | F.PATH)) continue;
    if (f & F.GREEN) { if (TR() < 0.42) trees.push([jx, jz, 2.8 + TR() * 2.8, TR() < 0.12 ? 3 : TR() < 0.2 ? 5 : 1]); }
    else if (f & F.GROUNDS) { if (TR() < 0.3) trees.push([jx, jz, 2.8 + TR() * 3, TR() < 0.45 ? 4 : TR() < 0.3 ? 5 : 1]); }
    else if (f & F.CEMETERY) { if (TR() < 0.05) trees.push([jx, jz, 2.5 + TR() * 2, 1]); }
  }
  const nPark = trees.length - nForest;
  // street trees on wide avenues
  for (const el of roads) {
    const t = el.tags || {};
    if (!el.geometry || !MAJOR.has(t.highway) || (t.tunnel && t.tunnel !== 'no') || (t.bridge && t.bridge !== 'no')) continue;
    const w = roadWidth(t);
    if (w < 15) continue;
    const pts = ptsOf(el.geometry);
    let carry = 0;
    for (let k = 0; k + 1 < pts.length; k++) {
      const [ax, az] = pts[k], [bx, bz] = pts[k + 1];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 0.1) continue;
      const nx = -(bz - az) / len, nz = (bx - ax) / len;
      for (let s = carry; s < len; s += 11) {
        const px = ax + ((bx - ax) * s) / len, pz = az + ((bz - az) * s) / len;
        for (const side of [-1, 1]) {
          const off = w / 2 - 1.6;
          const x = px + nx * off * side, z = pz + nz * off * side;
          if (inMap(x, z) && freeAt(x, z, F.WATER | F.RAIL | F.BUILT)) trees.push([x, z, 2.3 + TR() * 0.8, 2]);
        }
      }
      carry = ((carry - len) % 11 + 11) % 11;
    }
  }
  // cherry trees along the Kamo, Takase, Shirakawa and the canals; and the Philosopher's Path
  const SAKURA_WATER = /^(鴨川|高瀬川|白川|琵琶湖疏水|疏水|疎水|疏水分線|琵琶湖疏水分線|岡崎疏水|堀川|西高瀬川|桂川)$/;
  const along = (pts, offsets, step, kind, rad) => {
    let carry = 0;
    for (let k = 0; k + 1 < pts.length; k++) {
      const [ax, az] = pts[k], [bx, bz] = pts[k + 1];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 0.1) continue;
      const nx = -(bz - az) / len, nz = (bx - ax) / len;
      for (let s = carry; s < len; s += step) {
        const px = ax + ((bx - ax) * s) / len, pz = az + ((bz - az) * s) / len;
        for (const side of [-1, 1]) {
          // walk outward to the bank
          let off = offsets[0];
          if (offsets[1] === 'bank') {
            // from inside the river, walk out to the first dry pixel
            off = Math.max(1, off - 2);
            while (off < 120 && !freeAt(px + nx * off * side, pz + nz * off * side, F.WATER)) off += 2;
            off += 3;
            if (off >= 118) continue;
          }
          const x = px + nx * off * side, z = pz + nz * off * side;
          if (inMap(x, z) && freeAt(x, z, F.WATER | F.RAIL | F.BUILT | F.ROAD_MAJOR)) trees.push([x, z, rad + TR() * 1.2, kind]);
        }
      }
      carry = ((carry - len) % step + step) % step;
    }
  };
  for (const wl of waterLines) {
    if (!SAKURA_WATER.test(wl.name)) continue;
    const big = /鴨川|桂川/.test(wl.name);
    along(wl.pts, [wl.w / 2, big ? 'bank' : null], big ? 13 : 8, wl.name === '桂川' ? 1 : 3, big ? 3.2 : 2.4);
  }
  for (const p of namedPaths) if (/哲学の道/.test(p.name)) along(p.pts, [2.2, null], 7, 3, 2.4);
  console.log(`trees: forest ${nForest}, parks ${nPark}, street+river ${trees.length - nForest - nPark}`);
}
lap(`trees: ${trees.length}`);

// ---------------------------------------------------------------- 8. textures
function writePng(file, w, h, channels) {
  const png = new PNG({ width: w, height: h, colorType: 2, inputHasAlpha: false });
  png.data = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) png.data[i * 3 + c] = channels[c] ? channels[c][i] : 0;
  const buf = PNG.sync.write(png, { colorType: 2, inputHasAlpha: false, deflateLevel: 9 });
  fs.writeFileSync(file, buf);
  console.log(`  ${file}: ${w}x${h}, ${(buf.length / 1e6).toFixed(2)} MB`);
}
// coverage of a flag (or weighted flags) at factor f (2 m -> 4 m: f=2, -> 8 m: f=4), optional blur (px)
function coverage(f, weightFn, blur = 0) {
  const w = W / f, h = Hh / f;
  const o = new Float32Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    let s = 0;
    for (let b = 0; b < f; b++) for (let a = 0; a < f; a++) s += weightFn(L.d[(j * f + b) * W + i * f + a]);
    o[j * w + i] = s / (f * f);
  }
  const g = blur ? gaussian(o, w, h, blur) : o;
  const u8 = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) u8[i] = clamp(Math.round(g[i] * 255), 0, 255);
  return u8;
}
{
  const roadW = (v) => (v & F.ROAD_MAJOR ? 1 : v & F.ROAD_MID ? 0.7 : v & F.ROAD_MINOR ? 0.43 : v & F.PARKING ? 0.3 : v & F.PATH ? 0.22 : 0);
  writePng(`${OUT}/groundA.png`, W / 2, Hh / 2, [
    coverage(2, (v) => (v & F.WATER ? 1 : 0), 0.5),
    coverage(2, roadW, 0.4),
    coverage(2, (v) => (v & F.RAIL && !(v & F.WATER) ? 1 : 0), 0.4),
  ]);
  writePng(`${OUT}/groundB.png`, W / 4, Hh / 4, [
    coverage(4, (v) => (v & F.FOREST ? 1 : 0), 0.6),
    coverage(4, (v) => (v & F.GREEN ? 1 : 0), 0.6),
    coverage(4, (v) => (v & F.GROUNDS ? 1 : v & F.CEMETERY ? 0.75 : 0), 0.6),
  ]);
  // contact shade: blurred footprint of every building
  const built = coverage(4, (v) => (v & F.BUILT ? 1 : 0), 0);
  const bf = new Float32Array(built.length);
  for (let i = 0; i < bf.length; i++) bf[i] = built[i] / 255;
  const shade = gaussian(bf, W / 4, Hh / 4, 0.9);
  const shadeU8 = new Uint8Array(shade.length);
  for (let i = 0; i < shade.length; i++) shadeU8[i] = clamp(Math.round(Math.min(1, shade[i] * 1.6) * 255), 0, 255);
  writePng(`${OUT}/groundC.png`, W / 4, Hh / 4, [
    shadeU8,
    coverage(4, (v) => (v & F.SAND ? 1 : 0), 0.5),
    coverage(4, (v) => (v & F.FARM ? 1 : 0), 0.5),
  ]);
}
lap('textures');

// ---------------------------------------------------------------- 9. binaries
function writeBuildings(list) {
  // 12 bytes: int16 cx*4, int16 cz*4 (0.25 m), uint16 w*20, uint16 d*20, uint16 h*20 (0.05 m), uint8 angle (0..pi), uint8 type|roof<<4
  const buf = Buffer.alloc(list.length * 12);
  list.forEach(([cx, cz, w, d, h, a, type, roof], i) => {
    const o = i * 12;
    const an = ((a % Math.PI) + Math.PI) % Math.PI;
    buf.writeInt16LE(clamp(Math.round(cx * 4), -32768, 32767), o);
    buf.writeInt16LE(clamp(Math.round(cz * 4), -32768, 32767), o + 2);
    buf.writeUInt16LE(clamp(Math.round(w * 20), 0, 65535), o + 4);
    buf.writeUInt16LE(clamp(Math.round(d * 20), 0, 65535), o + 6);
    buf.writeUInt16LE(clamp(Math.round(h * 20), 0, 65535), o + 8);
    buf.writeUInt8(Math.round((an / Math.PI) * 256) & 255, o + 10);
    buf.writeUInt8((type & 15) | ((roof & 15) << 4), o + 11);
  });
  fs.writeFileSync(`${OUT}/buildings.bin`, buf);
  console.log(`  buildings.bin: ${list.length}, ${(buf.length / 1e6).toFixed(2)} MB`);
}
function writeTrees(list) {
  // 6 bytes: int16 x*4, int16 z*4, uint8 radius*16 (≤ 15.9 m), uint8 kind
  // shuffled so that drawing a prefix of any chunk gives an even thinning (LOD)
  for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(TR() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
  const buf = Buffer.alloc(list.length * 6);
  list.forEach(([x, z, r, k], i) => {
    const o = i * 6;
    buf.writeInt16LE(clamp(Math.round(x * 4), -32768, 32767), o);
    buf.writeInt16LE(clamp(Math.round(z * 4), -32768, 32767), o + 2);
    buf.writeUInt8(clamp(Math.round(r * 16), 1, 255), o + 4);
    buf.writeUInt8(k, o + 5);
  });
  fs.writeFileSync(`${OUT}/trees.bin`, buf);
  console.log(`  trees.bin: ${list.length}, ${(buf.length / 1e6).toFixed(2)} MB`);
}
writeBuildings(out);
writeTrees(trees);
fs.writeFileSync(`${OUT}/heritage.json`, JSON.stringify(heritage));
console.log(`  heritage.json: ${heritage.length}, ${(fs.statSync(`${OUT}/heritage.json`).size / 1e6).toFixed(2)} MB`);

// ---------------------------------------------------------------- 10. streets, bridges, rail, water lines
{
  const byName = new Map();
  const wanted = new Set(STREETS.flatMap((s) => s.osmNames || []));
  for (const el of [...roads, ...paths]) {
    const t = el.tags || {};
    if (!el.geometry || !t.name || !(wanted.has(t.name) || (/通り?$/.test(t.name) && !/^(footway|path|steps|track)$/.test(t.highway)))) continue;
    if (t.tunnel && t.tunnel !== 'no') continue;
    const pts = ptsOf(el.geometry).filter(([x, z]) => inMap(x, z));
    if (pts.length < 2) continue;
    let g = byName.get(t.name);
    if (!g) byName.set(t.name, (g = { name: t.name, lines: [], len: 0, cls: 0 }));
    let len = 0;
    for (let k = 0; k + 1 < pts.length; k++) len += Math.hypot(pts[k + 1][0] - pts[k][0], pts[k + 1][1] - pts[k][1]);
    g.len += len;
    g.cls = Math.max(g.cls, MAJOR.has(t.highway) ? 3 : MID.has(t.highway) ? 2 : 1);
    g.lines.push(simplify(pts, 3).map(([x, z]) => [Math.round(x), Math.round(z)]));
  }
  // merge polylines of a street that touch end to end (reduces draw calls and label jitter)
  const streets = [...byName.values()].filter((s) => s.len > 250 || wanted.has(s.name)).map((s) => ({ name: s.name, len: Math.round(s.len), cls: s.cls, lines: s.lines }));
  const bridges = bridgesOut
    .map((b) => {
      let wet = 0, tot = 0;
      for (let k = 0; k + 1 < b.pts.length; k++) {
        const [ax, az] = b.pts[k], [bx, bz] = b.pts[k + 1];
        const len = Math.hypot(bx - ax, bz - az);
        for (let s = 0; s < len; s += 2) { tot++; if (!freeAt(ax + ((bx - ax) * s) / len, az + ((bz - az) * s) / len, F.WATER)) wet++; }
      }
      return { ...b, wet: tot ? wet / tot : 0, len: tot * 2 };
    })
    .filter((b) => b.wet > 0.3 && b.len >= 14)
    .map((b) => ({ name: b.name, w: +b.w.toFixed(1), pts: b.pts.map(([x, z]) => [+x.toFixed(1), +z.toFixed(1)]) }));
  const rail = railLines.map((r) => ({ kind: r.kind, name: r.name, bridge: r.bridge, pts: r.pts.map(([x, z]) => [Math.round(x), Math.round(z)]) }));

  // landmark inputs ---------------------------------------------------------
  const inside = (rings, x, z) => {
    let c = false;
    for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, zi] = r[i], [xj, zj] = r[j];
      if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
    }
    return c;
  };
  const r1 = (pts) => pts.map(([x, z]) => [+x.toFixed(1), +z.toFixed(1)]);
  // Fushimi Inari: every footpath inside the shrine grounds is lined with torii
  const inariGrounds = groundsList.filter((g) => /伏見稲荷大社/.test(g.tags.name || ''));
  const inariPaths = [];
  if (inariGrounds.length) {
    for (const el of paths) {
      const t = el.tags || {};
      if (!el.geometry || !/^(footway|steps|path|pedestrian)$/.test(t.highway)) continue;
      let run = [];
      for (const p of ptsOf(el.geometry)) {
        if (inariGrounds.some((g) => inside(g.rings, p[0], p[1]))) run.push(p);
        else { if (run.length > 1) inariPaths.push(r1(simplify(run, 1.5))); run = []; }
      }
      if (run.length > 1) inariPaths.push(r1(simplify(run, 1.5)));
    }
  }
  // Arashiyama: the bamboo path(s)
  const bambooPaths = [];
  for (const el of [...paths, ...roads]) {
    const t = el.tags || {};
    if (el.geometry && /竹林/.test(t.name || '')) bambooPaths.push(r1(simplify(ptsOf(el.geometry), 1.5)));
  }
  // walls of the Imperial Palace enclosures and of Nijō Castle
  const walls = [];
  for (const g of groundsList) {
    const n = g.tags.name || '';
    const kind = /^(京都御所|仙洞御所|大宮御所)$/.test(n) ? 'palace' : /二条城/.test(n) ? 'castle' : null;
    if (!kind) continue;
    for (const ring of g.rings) walls.push({ kind, name: n, pts: r1(simplify(ring, 1)) });
  }
  console.log(`  landmarks: ${inariPaths.length} Inari paths, ${bambooPaths.length} bamboo paths, ${walls.length} walls`);
  fs.writeFileSync(`${OUT}/streets.json`, JSON.stringify({ streets, bridges, rail, inariPaths, bambooPaths, walls }));
  console.log(`  streets.json: ${streets.length} streets, ${bridges.length} bridges, ${rail.length} rail lines, ${(fs.statSync(`${OUT}/streets.json`).size / 1e6).toFixed(2)} MB`);
}

// ---------------------------------------------------------------- 11. meta
fs.writeFileSync(`${OUT}/meta.json`, JSON.stringify({
  bbox: G.BBOX, lat0: G.LAT0, lon0: G.LON0, mLat: G.M_LAT, mLon: G.M_LON, map: G.MAP,
  dem: { nx: G.DEM_NX, nz: G.DEM_NZ, cell: G.DEM_CELL, scale: 0.1 },
  groundA: { w: W / 2, h: Hh / 2, cell: 4 }, groundB: { w: W / 4, h: Hh / 4, cell: 8 }, groundC: { w: W / 4, h: Hh / 4, cell: 8 },
  counts: { buildings: out.length, heritage: heritage.length, trees: trees.length },
  attribution: 'Map data © OpenStreetMap contributors (ODbL). Elevation: 国土地理院 (GSI Japan).',
  built: new Date().toISOString(),
}, null, 1));
lap('done');
