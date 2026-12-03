// Builds the inputs of a radio simulation area of the Japan mode, off the main thread (src/japan/rf/area.js):
//
//   'cells'  the masts and antennas inside the area's data extent, from the offline OpenCelliD blocks
//            (<data>out/cells/, scripts/japan/cells.mjs), in the Kyoto model's cells.json schema (local metres)
//   'build'  the rasters the GPU reads, from the same z14 tile packages the 3D view streams and GSI's elevation tiles:
//            - terrain: GSI dem_png z14 (DEM10B, ≈7.8 m pixels at 35° N) stitched into one grid, regular in Mercator
//              and so in the area's metres; per tile where the PNG is missing, the package's own grid (129 nodes,
//              DEM10B smoothed over ≈22 m); the sea is 0 m. Smooth data: the 3D view's terraces are not read here.
//              Tiles that the data folder's land list (<data>/land-z14.json, scripts/japan/coverage.mjs) does not
//              hold have no PNG (the pipeline renders only listed tiles): they are not requested
//            - surface: buildings (true heights), temples and shrines (walls + half the roof), tree crowns, on 5 m
//              cells with the Kyoto model's quantisation (src/rf/engine.js rasterRect, rasterCrown). A rectangle
//              takes the cells whose centre lies inside it (tolerance 0, as the cell-centre test of Kyoto's PLATEAU
//              surface; the Kyoto model's own blocks take 0.5 m more on each side). Heights are stored in 0.6 m
//              steps up to 153 m (stats.capped: rectangles of the result map above that, stats.hMaxBuilding: the
//              tallest of them)
//            - floor area by use for the traffic model (50 m): an ESTIMATE from footprint × storeys
//
// The area's frame (src/japan/rf/area.js): centre (mxc, myc) in Web Mercator metres, kW = cos φ of the centre;
// local x = (mx − mxc)·kW, z = (my − myc)·kW. A tile's content is in true metres from its north-west corner at
// scale cos φ of the tile's centre (src/japan/tiles.js), so tile metres become local metres × kW / cos φc.
//
// Errors reach the page as one plain sentence (err.message: a stack trace in Firefox has no message line); the
// stack goes to this worker's console.

import * as THREE from 'three';
import { PMTiles } from 'pmtiles';
import { unpack, building, treeList } from '../package.js';
import { TileTerrain, demHeights } from '../terrain.js';
import { packageDem } from '../demcodec.js';
import { decodePng } from '../png.js';
import { tileSize, tileCos, BAND, SEA_H, ZMAX, ZBLOCK, lonToMx, latToMy, mxToLon, myToLat } from '../tiles.js';
import { rasterRect, rasterCrown, Surface, SURFACE_CELL, QB } from '../../rf/engine.js';

const Z = ZMAX; // 14
const PX = 256; // DEM pixels per tile side
const USE_CELL = 50; // m, as the Kyoto traffic model (src/rf/traffic.js)
const H_CAP = 255 * QB; // m: the surface's 8-bit heights (153 m)
// Storeys from a building's height, by building type (src/world/city.js BTYPE) and by the height's source:
// - OpenStreetMap heights and levels, and estimates (src 1, 2): scripts/japan/lib/block.mjs heightOf builds them as
//   storeys × 3.0 m homes, 3.5 m shops and civic buildings, 4.4 m industry (+ 0.3 / 0.6 m): round(h / storey) gives
//   those storeys back
const STOREY = [3.0, 3.0, 3.5, 4.4, 3.5, 3.0, 3.0, 3.0];
// - PLATEAU's surveyed heights (src 0): measured roof tops, ridges and parapets included, so floor(h / storey) with
//   taller storeys. Fitted to PLATEAU's own storeysAboveGround over every 7th of Japan's PLATEAU 1 km meshes (2.15
//   million buildings with both, footprint-weighted): 3.2 m homes and flats (0.98×), 4.2 m shops and offices (1.00×),
//   5.5 m industry (0.95×), 4.4 m civic buildings (0.99×); all 0.985×, 73 % of buildings exact (the rule before,
//   round(h / 3.0 | 3.5 | 4.4), gave 1.30×). The package carries no storeys (scripts/japan/lib/block.mjs)
const STOREY_SURVEYED = [3.2, 3.2, 4.2, 5.5, 4.4, 3.2, 3.2, 3.2];
const storeys = (h, type, src) => (src === 0 ? Math.max(1, Math.floor(h / STOREY_SURVEYED[type] + 1e-6)) : Math.max(1, Math.round(h / STOREY[type])));
// building type → shares of the floor area per use layer (homes, business, education, industry), as the Kyoto
// traffic model's layers: houses and flats are homes, machiya (shop-houses) mostly homes with a shop, shops and
// offices business, civic buildings (schools, hospitals, offices of the state) education, industry
const USE_SPLIT = [[1, 0, 0, 0], [1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 0, 1], [0, 0, 1, 0], [0.7, 0.3, 0, 0], [1, 0, 0, 0], [1, 0, 0, 0]];

const cancelled = new Set(); // builds asked to stop (RfArea.cancel() terminates the worker instead; kept for a gentler stop)
self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'cancel') { cancelled.add(m.id); return; }
  try {
    if (m.type === 'cells') { const data = await cells(m); self.postMessage({ type: 'cells', id: m.id, data }); }
    else if (m.type === 'build') { const { msg, transfer } = await build(m); self.postMessage(msg, transfer); }
  } catch (err) {
    console.error(err);
    self.postMessage({ type: 'error', id: m.id, error: sentence(err) });
  }
};
// an error as one plain sentence: its message (never the stack), first line, capitalised, with a full stop
function sentence(err) {
  let s = String((err && err.message) || err || 'Unknown error').split('\n')[0].trim() || 'Unknown error';
  s = s[0].toUpperCase() + s.slice(1);
  return /[.!?]$/.test(s) ? s : `${s}.`;
}
// a fetch that says what failed, in a sentence
async function getJson(url, what) {
  let r;
  try { r = await fetch(url); } catch (e) { throw new Error(`${what} could not be read (${url}: ${e?.message || 'network error'})`); }
  if (!r.ok) throw new Error(`${what} could not be read (${url}: HTTP ${r.status})`);
  try { return await r.json(); } catch { throw new Error(`${what} is not valid JSON (${url})`); }
}

// ---------------------------------------------------------------- cells
// frame { mxc, myc, kW }, ext { x0, z0, x1, z1 } (local metres): the sites inside, re-indexed
async function cells({ base, frame, ext }) {
  const url = new URL(`${base}out/cells/`, self.location.href).href;
  let r;
  try { r = await fetch(url + 'index.json'); } catch (e) { throw new Error(`The cell data index could not be read (${url}index.json: ${e?.message || 'network error'})`); }
  if (r.status === 404) throw new Error(`There is no cell data in the Japan data folder (${url}index.json is missing): build it with node scripts/japan/cells.mjs (docs/japan-data.md §11).`);
  if (!r.ok) throw new Error(`The cell data index could not be read (${url}index.json: HTTP ${r.status})`);
  const index = await r.json().catch(() => { throw new Error(`The cell data index is not valid JSON (${url}index.json): build it again with node scripts/japan/cells.mjs --force (docs/japan-data.md §11).`); });
  const { mxc, myc, kW } = frame;
  const bs = tileSize(ZBLOCK);
  const mx0 = mxc + ext.x0 / kW, mx1 = mxc + ext.x1 / kW, my0 = myc + ext.z0 / kW, my1 = myc + ext.z1 / kW;
  const keys = [];
  for (let by = Math.floor(my0 / bs); by <= Math.floor(my1 / bs); by++) for (let bx = Math.floor(mx0 / bs); bx <= Math.floor(mx1 / bs); bx++) if (index.blocks[`${bx}/${by}`]) keys.push(`${bx}/${by}`);
  const blocks = await Promise.all(keys.map((k) => getJson(`${url}${ZBLOCK}/${k}.json`, `The cell data block ${ZBLOCK}/${k}`)));
  const SF = index.siteFields, F = (name) => SF.indexOf(name);
  const iLon = F('lon'), iLat = F('lat'), iOp = F('op'), iEnb = F('enb'), iS0 = F('sector0'), iNs = F('nsec'), iTac = F('tac'), iNn = F('nn');
  const toX = (lon) => (lonToMx(lon) - mxc) * kW, toZ = (lat) => (latToMy(lat) - myc) * kW;
  const out = {
    version: 2, source: index.source || 'OpenCelliD', license: index.license || 'CC BY-SA 4.0', url: index.url || 'https://opencellid.org',
    snapshot: index.snapshot, operators: index.operators, attribution: index.attribution, licenseUrl: index.licenseUrl, changes: index.changes,
    // the reports' dates of the snapshot's cells ['YYYY-MM-DD', 'YYYY-MM-DD'] (the export holds only cells reported in
    // the 18 months before it), and the 5G cells attached to a mast (within 350 m) per operator, all of Japan
    // (cellsJapan.nr counts every 5G cell); null in an index written before they existed
    window: Array.isArray(index.window) ? index.window : null, cellsOnMasts: index.cellsOnMasts || null,
    cells: { lte: index.operators.map(() => 0), nr: index.operators.map(() => 0), legacy: index.operators.map(() => 0) }, cellsJapan: index.cells,
    siteFields: ['x', 'z', 'op', 'enb', 'sector0', 'nsec', 'tac'], sites: [],
    sectorFields: index.sectorFields, sectors: [], siteEnbs: [], sectorCells: [], observed: [],
    nn: [], lonLat: [], blocks: keys,
  };
  const SC = index.sectorFields, iCells = SC.indexOf('cells'), iNr = SC.indexOf('nr');
  const r2 = (v) => Math.round(v * 100) / 100;
  for (const b of blocks) {
    const map = new Map(); // block sector index → area sector index
    b.sites.forEach((s, i) => {
      const x = toX(s[iLon]), z = toZ(s[iLat]);
      // inside the data extent (the shader reads the rasters clamped at their edges)
      if (!(x > ext.x0 + 1 && x < ext.x1 - 1 && z > ext.z0 + 1 && z < ext.z1 - 1)) return;
      const si = out.sites.length, s0 = out.sectors.length, op = s[iOp];
      out.sites.push([r2(x), r2(z), op, s[iEnb], s0, s[iNs], s[iTac]]);
      out.nn.push(iNn >= 0 && typeof s[iNn] === 'number' ? s[iNn] : -1);
      out.lonLat.push([s[iLon], s[iLat]]);
      out.siteEnbs.push(b.siteEnbs[i]);
      for (let k = 0; k < s[iNs]; k++) {
        const t = b.sectors[s[iS0] + k].slice();
        t[0] = si;
        map.set(s[iS0] + k, out.sectors.length);
        out.sectors.push(t);
        out.sectorCells.push(b.sectorCells[s[iS0] + k]);
        if (iCells >= 0) out.cells.lte[op] += t[iCells];
        if (iNr >= 0) out.cells.nr[op] += t[iNr];
      }
    });
    for (const [lon, lat, k] of b.observed) { const g = map.get(k); if (g !== undefined) out.observed.push([r2(toX(lon)), r2(toZ(lat)), g]); }
  }
  return out;
}

// ---------------------------------------------------------------- rasters
const pmCache = new Map();
function archiveFor(url, layout, x, y) {
  if (layout !== 'blocks') { let a = pmCache.get(url); if (!a) pmCache.set(url, (a = new PMTiles(url))); return a; }
  const d = Z - ZBLOCK, k = `${url}${ZBLOCK}/${x >> d}/${y >> d}.pmtiles`;
  let a = pmCache.get(k);
  if (!a) pmCache.set(k, (a = new PMTiles(k)));
  return a;
}

// GSI dem_png: 24-bit value x = R·2¹⁶ + G·2⁸ + B; h = x·0.01 m below 2²³, (x − 2²⁴)·0.01 m above it, 2²³ = no data
// (the sea here: 0 m). https://maps.gsi.go.jp/development/demtile.html
function gsiHeights(p) {
  const H = new Float32Array(PX * PX), ch = p.ch, none = [];
  for (let i = 0; i < PX * PX; i++) {
    const v = (p.data[i * ch] << 16) | (p.data[i * ch + 1] << 8) | p.data[i * ch + 2];
    if (v === 0x800000) { H[i] = 0; none.push(i); } else H[i] = (v < 0x800000 ? v : v - 0x1000000) * 0.01;
  }
  return { H, none };
}
// the package's node grid (n × n nodes on the tile's edges, the sea at SEA_H) at a pixel's centre; the sea is 0 m
// (landOnly: null unless all four nodes around are land)
function packageAt(T, n, i, j, landOnly = false) {
  const fx = ((i + 0.5) / PX) * (n - 1), fz = ((j + 0.5) / PX) * (n - 1);
  const i0 = Math.min(n - 2, Math.floor(fx)), j0 = Math.min(n - 2, Math.floor(fz)), ax = fx - i0, az = fz - j0;
  let sea = false;
  const v = (a, b) => { const h = T[b * n + a]; if (h <= SEA_H + 1e-3) { sea = true; return 0; } return h; };
  const h = (v(i0, j0) * (1 - ax) + v(i0 + 1, j0) * ax) * (1 - az) + (v(i0, j0 + 1) * (1 - ax) + v(i0 + 1, j0 + 1) * ax) * az;
  return landOnly && sea ? null : h;
}

async function build({ id, base, archive, frame, ext, map, float }) {
  const t0 = performance.now();
  const { mxc, myc, kW } = frame;
  const url = new URL(archive.url, self.location.href).href, demUrl = new URL(`${base}src/dem/${Z}/`, self.location.href).href;
  const ts = tileSize(Z), ps = ts / PX;
  // the terrain grid: whole DEM pixels covering the data extent
  const px0 = Math.floor((mxc + ext.x0 / kW) / ps), px1 = Math.ceil((mxc + ext.x1 / kW) / ps);
  const py0 = Math.floor((myc + ext.z0 / kW) / ps), py1 = Math.ceil((myc + ext.z1 / kW) / ps);
  const nx = px1 - px0, nz = py1 - py0;
  const dem = new Float32Array(nx * nz);
  const demGeo = { x0: (px0 * ps - mxc) * kW, z0: (py0 * ps - myc) * kW, cell: ps * kW, nx, nz, off: 0 };
  // the surface: 5 m cells over the data extent
  const S = { x0: ext.x0, z0: ext.z0, nx: Math.round((ext.x1 - ext.x0) / SURFACE_CELL), nz: Math.round((ext.z1 - ext.z0) / SURFACE_CELL), cell: SURFACE_CELL };
  S.rg = new Uint8Array(S.nx * S.nz * 2);
  // floor area by use over the result map (50 m), summed in doubles so the order of the tiles cannot matter
  const U = { nx: Math.round((map.x1 - map.x0) / USE_CELL), nz: Math.round((map.z1 - map.z0) / USE_CELL), cell: USE_CELL };
  const useSum = new Float64Array(U.nx * U.nz * 4);
  const tx0 = Math.floor(px0 / PX), tx1 = Math.floor((px1 - 1) / PX), ty0 = Math.floor(py0 / PX), ty1 = Math.floor((py1 - 1) / PX);
  const tiles = [];
  for (let y = ty0; y <= ty1; y++) for (let x = tx0; x <= tx1; x++) tiles.push([x, y]);
  const stats = { tiles: tiles.length, packages: 0, demPng: 0, demPackage: 0, demSea: 0, demSkipped: 0, buildings: 0, surveyed: 0, osmHeight: 0, estimated: 0, heritage: 0, trees: 0, capped: 0, hMaxBuilding: 0, floorArea: [0, 0, 0, 0], ms: {} };
  // the tiles with land (null: no list, every PNG is requested); a tile outside it has no PNG in the data folder
  const land = await landTiles(base, tx0, tx1, ty0, ty1);
  // a rectangle of the result map above the surface's 8-bit cap
  const cap = (x, z, h) => { if (h > H_CAP && x >= map.x0 && x <= map.x1 && z >= map.z0 && z <= map.z1) { stats.capped++; if (h > stats.hMaxBuilding) stats.hMaxBuilding = h; } };
  let done = 0, lastPost = 0;
  const progress = (phase) => {
    const now = performance.now();
    if (now - lastPost < 120 && done < tiles.length) return;
    lastPost = now;
    self.postMessage({ type: 'progress', id, done, total: tiles.length, phase });
  };
  progress('tiles');

  const one = async ([tx, ty]) => {
    if (cancelled.has(id)) return;
    const hasPng = !land || land.has(tx * 65536 + ty);
    if (!hasPng) stats.demSkipped++;
    const [pkg, png] = await Promise.all([
      archiveFor(url, archive.layout, tx, ty).getZxy(Z, tx, ty).catch((err) => { if (/404|Not Found/.test(String(err))) return null; throw new Error(`The 3D tile ${Z}/${tx}/${ty} could not be read (${err?.message || err})`); }),
      hasPng ? fetch(`${demUrl}${tx}/${ty}.png`).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null) : null,
    ]);
    if (cancelled.has(id)) return;
    const P = pkg ? unpack(pkg.data) : null;
    if (P) stats.packages++;
    const cosC = tileCos(Z, ty), sc = kW / cosC; // tile metres → local metres
    const ox = (tx * ts - mxc) * kW, oz = (ty * ts - myc) * kW; // the tile's corner in local metres
    // terrain: the tile's pixels of the grid
    let H = null, none = null;
    if (png) {
      try { ({ H, none } = gsiHeights(await decodePng(new Uint8Array(png)))); stats.demPng++; } catch { H = null; }
    }
    let terrain = null;
    if (P) terrain = new TileTerrain(demHeights(packageDem(P.sec, P.head.n)), P.head.m, BAND[Z]);
    if (!H) {
      H = new Float32Array(PX * PX);
      if (terrain) {
        // the package's grid at the pixel centres (DEM10B smoothed over ≈22 m)
        stats.demPackage++;
        for (let j = 0; j < PX; j++) for (let i = 0; i < PX; i++) H[j * PX + i] = packageAt(terrain.H, P.head.n, i, j);
      } else stats.demSea++;
    } else if (none.length && terrain) {
      // pixels without data in the PNG: the sea (0 m), or a gap inside land (all the package's nodes around are
      // land), filled from the package's grid
      for (const p of none) { const v = packageAt(terrain.H, P.head.n, p % PX, (p / PX) | 0, true); if (v !== null) { H[p] = v; stats.demGapFilled = (stats.demGapFilled || 0) + 1; } }
    }
    for (let j = 0; j < PX; j++) {
      const gz = ty * PX + j - py0;
      if (gz < 0 || gz >= nz) continue;
      for (let i = 0; i < PX; i++) {
        const gx = tx * PX + i - px0;
        if (gx >= 0 && gx < nx) dem[gz * nx + gx] = H[j * PX + i];
      }
    }
    if (P) {
      // buildings: TRUE heights (the 3D view draws them 1.3× taller)
      const b = P.sec('bld');
      if (b && b.byteLength) {
        const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), n = b.byteLength / 12;
        for (let i = 0; i < n; i++) {
          const B = building(dv, i);
          const x = ox + B.x * sc, z = oz + B.z * sc, w = B.w * sc, d = B.d * sc;
          rasterRect(S, x, z, w, d, B.a, B.h, 0, 0);
          cap(x, z, B.h);
          stats.buildings++;
          if (B.src === 0) stats.surveyed++; else if (B.src === 1) stats.osmHeight++; else stats.estimated++;
          addUse(useSum, U, map, x, z, w, d, B.a, storeys(B.h, B.type, B.src), B.type, stats);
        }
      }
      // temples, shrines, castles: walls plus half the roof (record: cx, cz, w, d, a, wall, roofH, …, kind), as Kyoto
      const hr = P.sec('her');
      if (hr && hr.byteLength) {
        const f = new Float32Array(hr.buffer.slice(hr.byteOffset, hr.byteOffset + hr.byteLength));
        for (let i = 0; i + 11 <= f.length; i += 11) {
          if (f[i + 9] === 4) continue;
          const x = ox + f[i] * sc, z = oz + f[i + 1] * sc, h = f[i + 5] + f[i + 6] * 0.5;
          rasterRect(S, x, z, f[i + 2] * sc, f[i + 3] * sc, f[i + 4], h, 0, 0);
          cap(x, z, h);
          stats.heritage++;
        }
      }
      // tree crowns: the 3D view's trees (radius r), about 1.6 r + 4 m tall, as Kyoto
      if (terrain) {
        const tex = {};
        for (const k of ['gA', 'gB', 'gC']) { const p = await decodePng(P.sec(k)); tex[k] = { w: p.w, h: p.h, data: p.data }; }
        const list = treeList(tex, terrain, tx, ty);
        for (let i = 0; i < list.length; i += 4) {
          const r = list[i + 2];
          rasterCrown(S, ox + list[i] * sc, oz + list[i + 1] * sc, r * sc, Math.min(24, 1.6 * Math.max(2, r) + 4));
        }
        stats.trees += list.length / 4;
      }
    }
    done++;
    progress('tiles');
  };
  // a few tiles at a time (reads overlap with decoding)
  let next = 0;
  await Promise.all(Array.from({ length: 6 }, async () => { while (next < tiles.length && !cancelled.has(id)) await one(tiles[next++]); }));
  if (cancelled.has(id)) { cancelled.delete(id); return { msg: { type: 'cancelled', id }, transfer: [] }; }
  stats.ms.tiles = performance.now() - t0;
  // the use layers as the traffic model reads them
  const n = U.nx * U.nz, layers = new Float32Array(n * 4);
  for (let L = 0; L < 4; L++) for (let c = 0; c < n; c++) layers[L * n + c] = useSum[c * 4 + L];
  // the coarse surface grid (max of 4 × 4), as the engine makes it
  S.cg = Surface.coarse(S.rg, S.nx, S.nz);
  // the terrain texture's data: 32-bit floats when the GPU filters them, else half floats (as Kyoto's 5 m survey)
  // with the values the GPU sees as floats for the CPU's single paths
  let demData = dem, demF = null;
  if (!float) {
    demData = new Uint16Array(dem.length); demF = new Float32Array(dem.length);
    for (let i = 0; i < dem.length; i++) { demData[i] = THREE.DataUtils.toHalfFloat(dem[i]); demF[i] = THREE.DataUtils.fromHalfFloat(demData[i]); }
  }
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < dem.length; i++) { const v = dem[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
  stats.hMin = lo; stats.hMax = hi;
  // the highest point of the result map (the explainer draws its ground section through it): a pixel centre, local m
  {
    const c = demGeo.cell, i0 = Math.max(0, Math.ceil((map.x0 - demGeo.x0) / c)), i1 = Math.min(nx, Math.floor((map.x1 - demGeo.x0) / c));
    const j0 = Math.max(0, Math.ceil((map.z0 - demGeo.z0) / c)), j1 = Math.min(nz, Math.floor((map.z1 - demGeo.z0) / c));
    let best = -Infinity, bi = (i0 + i1) >> 1, bj = (j0 + j1) >> 1;
    for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) { const v = dem[j * nx + i]; if (v > best) { best = v; bi = i; bj = j; } }
    stats.peak = { x: demGeo.x0 + (bi + 0.5) * c, z: demGeo.z0 + (bj + 0.5) * c, h: best };
  }
  stats.ms.total = performance.now() - t0;
  stats.bbox = [mxToLon(mxc + ext.x0 / kW), myToLat(myc + ext.z1 / kW), mxToLon(mxc + ext.x1 / kW), myToLat(myc + ext.z0 / kW)];
  const msg = { type: 'built', id, dem: { data: demData, demF, geo: demGeo }, surface: S, use: { nx: U.nx, nz: U.nz, cell: U.cell, data: layers }, stats };
  return { msg, transfer: [demData.buffer, S.rg.buffer, S.cg.buffer, layers.buffer, ...(demF ? [demF.buffer] : [])] };
}

// the tiles of [tx0, tx1] × [ty0, ty1] in the data folder's land list (<data>/land-z14.json: the z14 tiles of which
// GSI has elevation; the pipeline renders a PNG for those only) as tx · 65536 + ty; null without a list
async function landTiles(base, tx0, tx1, ty0, ty1) {
  try {
    const r = await fetch(new URL(`${base}land-z14.json`, self.location.href).href);
    if (!r.ok) return null;
    const L = await r.json();
    if (L?.z !== Z || !Array.isArray(L.tiles)) return null;
    const out = new Set();
    for (const [x, y] of L.tiles) if (x >= tx0 && x <= tx1 && y >= ty0 && y <= ty1) out.add(x * 65536 + y);
    return out;
  } catch { return null; }
}

// floor area (m²) of one building into the use layers: footprint × storeys (storeys(): from the height, the type and
// the height's source), spread over points ~25 m apart across the footprint
function addUse(sum, U, map, x, z, w, d, a, floors, type, stats) {
  const area = w * d * floors, split = USE_SPLIT[type];
  const nu = Math.max(1, Math.ceil(w / 25)), nv = Math.max(1, Math.ceil(d / 25)), part = area / (nu * nv);
  const c = Math.cos(a), s = Math.sin(a);
  for (let p = 0; p < nu; p++) for (let q = 0; q < nv; q++) {
    const u = ((p + 0.5) / nu - 0.5) * w, v = ((q + 0.5) / nv - 0.5) * d;
    // the model's orientation (src/rf/engine.js rasterRect): world = centre + u (cos a, sin a) + v (−sin a, cos a)
    const px = x + u * c - v * s, pz = z + u * s + v * c;
    const i = Math.floor((px - map.x0) / U.cell), j = Math.floor((pz - map.z0) / U.cell);
    if (i < 0 || j < 0 || i >= U.nx || j >= U.nz) continue;
    const k = (j * U.nx + i) * 4;
    for (let L = 0; L < 4; L++) if (split[L]) { sum[k + L] += split[L] * part; stats.floorArea[L] += split[L] * part; }
  }
}
