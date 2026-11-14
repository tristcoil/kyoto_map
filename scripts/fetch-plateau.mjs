// Real buildings from PLATEAU, MLIT's 3D city model (Kyoto City, 2025 edition, CityGML), for the model's area.
// Each building has a surveyed height (bldg:measuredHeight), storeys, a use code and a footprint polygon.
//
// The city's CityGML archive is 2.7 GB; it is read with HTTP range requests (ZIP64 central directory, then
// only the 1 km mesh tiles of buildings that overlap the map: ~165 tiles, ~330 MB compressed). Tiles are
// parsed one at a time and cached in compact form in .cache/plateau/.
//
// Outputs (all in model coordinates, see src/geo.js):
//   public/data/plateau-dsm.png      5 m grid, building height in 0.6 m steps (0-254), 255 = outside PLATEAU
//   public/data/plateau-heights.bin  per model building (order of buildings.bin): surveyed height, 0.1 m
//                                    steps + 1 (0 = no PLATEAU data there)
//   public/data/plateau-use.bin      50 m grid, floor area m² in four layers (Float32): homes, business
//                                    (offices, shops, hotels, public offices), schools and hospitals, industry
//                                    and storage; for the day/night population of the traffic model
//   public/data/plateau-meta.json    grid sizes, source and summary
//
//   node scripts/fetch-plateau.mjs
// Licence: PLATEAU open data (CC BY 4.0 compatible "政府標準利用規約"), © MLIT / Kyoto City.

import { inflateRawSync } from 'node:zlib';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { PNG } from 'pngjs';
import { BBOX, MAP, toX, toZ } from './lib/geo.mjs';

const URL = 'https://assets.cms.plateau.reearth.io/assets/c8/4c6540-2bcf-4773-b21d-74ad2d9f1ba1/26100_kyoto-shi_city_2025_citygml_1_op.zip';
const UA = 'KyotoModel/1.0 (educational 3D map; build script)';
const CACHE = '.cache/plateau';
const CELL = 5, USE_CELL = 50, SUB = USE_CELL / CELL, QB = 0.6;
mkdirSync(CACHE, { recursive: true });

// ---------------------------------------------------------------- the remote archive
async function range(a, b) {
  for (let i = 0; i < 5; i++) {
    try {
      const r = await fetch(URL, { headers: { Range: `bytes=${a}-${b}`, 'User-Agent': UA } });
      if (r.status === 206) return Buffer.from(await r.arrayBuffer());
      throw new Error(`HTTP ${r.status}`);
    } catch (e) { if (i === 4) throw e; await new Promise((res) => setTimeout(res, 2000 * (i + 1))); }
  }
}
async function directory() {
  const cacheFile = `${CACHE}/directory.json`;
  if (existsSync(cacheFile)) return JSON.parse(readFileSync(cacheFile, 'utf8'));
  const size = Number((await fetch(URL, { method: 'HEAD', headers: { 'User-Agent': UA } })).headers.get('content-length'));
  const tail = await range(size - 65536, size - 1);
  const e = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let cdSize = tail.readUInt32LE(e + 12), cdOff = tail.readUInt32LE(e + 16);
  if (cdOff === 0xffffffff || cdSize === 0xffffffff || tail.readUInt16LE(e + 10) === 0xffff) {
    const l = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x06, 0x07]), e);
    const z64 = await range(Number(tail.readBigUInt64LE(l + 8)), Number(tail.readBigUInt64LE(l + 8)) + 55);
    cdSize = Number(z64.readBigUInt64LE(40)); cdOff = Number(z64.readBigUInt64LE(48));
  }
  const cd = await range(cdOff, cdOff + cdSize - 1);
  const out = [];
  for (let p = 0; p + 46 <= cd.length && cd.readUInt32LE(p) === 0x02014b50;) {
    const method = cd.readUInt16LE(p + 10);
    let csize = cd.readUInt32LE(p + 20), usize = cd.readUInt32LE(p + 24), off = cd.readUInt32LE(p + 42);
    const nlen = cd.readUInt16LE(p + 28), xlen = cd.readUInt16LE(p + 30), clen = cd.readUInt16LE(p + 32);
    const name = cd.toString('utf8', p + 46, p + 46 + nlen);
    for (let x = p + 46 + nlen; x < p + 46 + nlen + xlen;) {
      const id = cd.readUInt16LE(x), sz = cd.readUInt16LE(x + 2);
      if (id === 1) {
        let q = x + 4;
        if (usize === 0xffffffff) { usize = Number(cd.readBigUInt64LE(q)); q += 8; }
        if (csize === 0xffffffff) { csize = Number(cd.readBigUInt64LE(q)); q += 8; }
        if (off === 0xffffffff) { off = Number(cd.readBigUInt64LE(q)); }
      }
      x += 4 + sz;
    }
    if (name.startsWith('udx/bldg/') && name.endsWith('_op.gml')) out.push({ name, method, csize, usize, off });
    p += 46 + nlen + xlen + clen;
  }
  writeFileSync(cacheFile, JSON.stringify(out));
  return out;
}
async function entry(en) {
  const head = await range(en.off, en.off + 29);
  const start = en.off + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
  const data = await range(start, start + en.csize - 1);
  return en.method === 8 ? inflateRawSync(data) : data;
}

// ---------------------------------------------------------------- 1 km mesh tiles (JIS X 0410 3rd mesh)
function meshBox(code) {
  const p = +code.slice(0, 2), q = +code.slice(2, 4), t = +code[4], u = +code[5], v = +code[6], w = +code[7];
  const s = p / 1.5 + t / 12 + v / 120, W = q + 100 + u / 8 + w / 80;
  return { s, w: W, n: s + 1 / 120, e: W + 1 / 80 };
}

// ---------------------------------------------------------------- parsing a tile
// one record per building: height (m), storeys, use code, floor area (m², 0 = unknown), footprint rings
function parseTile(text) {
  const out = [];
  for (let i = text.indexOf('<bldg:Building '); i >= 0; i = text.indexOf('<bldg:Building ', i + 1)) {
    const j = text.indexOf('</bldg:Building>', i);
    if (j < 0) break;
    const seg = text.slice(i, j);
    const num = (re) => { const m = re.exec(seg); return m ? parseFloat(m[1]) : NaN; };
    let h = num(/<bldg:measuredHeight[^>]*>([-\d.]+)</);
    const storeys = num(/<bldg:storeysAboveGround>(\d+)</);
    const use = num(/<bldg:usage[^>]*>(\d+)</);
    const area = num(/<uro:totalFloorArea[^>]*>([\d.]+)</);
    // footprint: the LOD0 roof edge (else the first polygon of the LOD1 solid)
    let k0 = seg.indexOf('<bldg:lod0RoofEdge'), k1 = seg.indexOf('</bldg:lod0RoofEdge>');
    if (k0 < 0) { k0 = seg.indexOf('<bldg:lod0FootPrint'); k1 = seg.indexOf('</bldg:lod0FootPrint>'); }
    const fp = k0 >= 0 ? seg.slice(k0, k1) : seg.slice(0, seg.indexOf('</gml:posList>') + 15);
    const rings = [];
    for (const m of fp.matchAll(/<gml:posList>([^<]+)<\/gml:posList>/g)) {
      const v = m[1].trim().split(/\s+/).map(Number);
      const ring = [];
      for (let k = 0; k + 2 < v.length; k += 3) ring.push(Math.round(toX(v[k + 1]) * 4) / 4, Math.round(toZ(v[k]) * 4) / 4);
      if (ring.length >= 6) rings.push(ring);
    }
    if (!(h > 0)) {
      // no surveyed height: the LOD1 solid's extent, else storeys
      const k = seg.indexOf('<bldg:lod1Solid');
      if (k >= 0) {
        const zs = [...seg.slice(k).matchAll(/<gml:posList>([^<]+)<\/gml:posList>/g)].flatMap((m) => m[1].trim().split(/\s+/).filter((_, q) => q % 3 === 2).map(Number));
        if (zs.length) h = Math.max(...zs) - Math.min(...zs);
      }
      if (!(h > 0) && storeys > 0) h = storeys * 3.2;
    }
    if (rings.length && h > 0) out.push([Math.round(h * 10) / 10, storeys || 0, use || 0, Math.round(area || 0), rings]);
  }
  return out;
}

// ---------------------------------------------------------------- run
const dir = await directory();
const tiles = dir.filter((en) => {
  const b = meshBox(en.name.split('/').pop().slice(0, 8));
  return b.n > BBOX.s && b.s < BBOX.n && b.e > BBOX.w && b.w < BBOX.e;
});
console.log(`${tiles.length} tiles over the map (${(tiles.reduce((a, t) => a + t.csize, 0) / 1e6).toFixed(0)} MB compressed)`);

const nx = Math.round((MAP.x1 - MAP.x0) / CELL), nz = Math.round((MAP.z1 - MAP.z0) / CELL);
const dsm = new Uint8Array(nx * nz).fill(255); // 255: outside PLATEAU
const ux = Math.ceil((MAP.x1 - MAP.x0) / USE_CELL), uz = Math.ceil((MAP.z1 - MAP.z0) / USE_CELL);
const USE_LAYERS = ['homes', 'business', 'education', 'industry'];
const useGrid = USE_LAYERS.map(() => new Float32Array(ux * uz));
// use code (PLATEAU / 都市計画基礎調査 建物用途) → shares of the floor area per layer; mixed homes are split,
// unknown use (461) half homes, half business
const USE_SPLIT = {
  411: [1, 0, 0, 0], 412: [1, 0, 0, 0], 413: [0.7, 0.3, 0, 0], 414: [0.7, 0.3, 0, 0], 415: [0.7, 0, 0, 0.3],
  401: [0, 1, 0, 0], 402: [0, 1, 0, 0], 403: [0, 1, 0, 0], 404: [0, 1, 0, 0], 421: [0, 1, 0, 0],
  422: [0, 0, 1, 0], 431: [0, 0, 0, 1], 441: [0, 0, 0, 1], 451: [0, 0, 0, 1], 452: [0, 0, 0, 1], 453: [0, 0, 0, 1], 454: [0, 0, 0, 1],
};
const UNKNOWN_USE = [0.5, 0.5, 0, 0];
let floorFromAttr = 0, floorFromGeom = 0;
const heights = [];
let count = 0, done = 0;
const t0 = Date.now();
for (const en of tiles) {
  const code = en.name.split('/').pop().slice(0, 8);
  const cacheFile = `${CACHE}/${code}.json`;
  let recs;
  if (existsSync(cacheFile)) recs = JSON.parse(readFileSync(cacheFile, 'utf8'));
  else {
    recs = parseTile((await entry(en)).toString('utf8'));
    writeFileSync(cacheFile, JSON.stringify(recs));
  }
  // the tile is covered (no building = height 0)
  const b = meshBox(code);
  const i0 = Math.max(0, Math.floor((toX(b.w) - MAP.x0) / CELL)), i1 = Math.min(nx - 1, Math.ceil((toX(b.e) - MAP.x0) / CELL) - 1);
  const j0 = Math.max(0, Math.floor((toZ(b.n) - MAP.z0) / CELL)), j1 = Math.min(nz - 1, Math.ceil((toZ(b.s) - MAP.z0) / CELL) - 1);
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (dsm[j * nx + i] === 255) dsm[j * nx + i] = 0;
  for (const [h, storeys, use, area, rings] of recs) {
    const q = Math.min(254, Math.round(h / QB));
    let fpArea = 0, cx = 0, cz = 0, hit = false;
    const spread = new Map(); // 50 m cell → 5 m cells of this footprint in it
    for (const r of rings) {
      // bounding box, then cell centres inside the polygon (even-odd)
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (let k = 0; k < r.length; k += 2) { x0 = Math.min(x0, r[k]); x1 = Math.max(x1, r[k]); z0 = Math.min(z0, r[k + 1]); z1 = Math.max(z1, r[k + 1]); }
      for (let k = 0, n = r.length; k < n; k += 2) { const a = (k + n - 2) % n; fpArea += r[a] * r[k + 1] - r[k] * r[a + 1]; }
      cx += (x0 + x1) / 2; cz += (z0 + z1) / 2;
      const ci0 = Math.max(0, Math.floor((x0 - MAP.x0) / CELL)), ci1 = Math.min(nx - 1, Math.floor((x1 - MAP.x0) / CELL));
      const cj0 = Math.max(0, Math.floor((z0 - MAP.z0) / CELL)), cj1 = Math.min(nz - 1, Math.floor((z1 - MAP.z0) / CELL));
      for (let j = cj0; j <= cj1; j++) {
        const pz = MAP.z0 + (j + 0.5) * CELL;
        for (let i = ci0; i <= ci1; i++) {
          const px = MAP.x0 + (i + 0.5) * CELL;
          let inside = false;
          for (let k = 0, n = r.length, a = n - 2; k < n; a = k, k += 2) {
            if ((r[k + 1] > pz) !== (r[a + 1] > pz) && px < ((r[a] - r[k]) * (pz - r[k + 1])) / (r[a + 1] - r[k + 1]) + r[k]) inside = !inside;
          }
          if (inside) {
            const c = j * nx + i; if (dsm[c] === 255 || q > dsm[c]) dsm[c] = q; hit = true;
            const u = Math.floor(j / SUB) * ux + Math.floor(i / SUB); spread.set(u, (spread.get(u) || 0) + 1);
          }
        }
      }
    }
    cx /= rings.length; cz /= rings.length;
    if (!hit) { // smaller than a cell: the cell it stands in
      const i = Math.floor((cx - MAP.x0) / CELL), j = Math.floor((cz - MAP.z0) / CELL);
      if (i >= 0 && j >= 0 && i < nx && j < nz) { const c = j * nx + i; if (dsm[c] === 255 || q > dsm[c]) dsm[c] = q; }
    }
    // floor area by use: footprint × storeys (storeys unknown: from the height, taller storeys outside homes).
    // uro:totalFloorArea is often the whole complex's, repeated on each of its parts (a 36 m² block of flats
    // carrying 8,773 m²), so it is used only where it agrees with the geometry. Spread over the 50 m cells the
    // footprint covers.
    const split = USE_SPLIT[use] || UNKNOWN_USE;
    const storeyH = split[0] >= 0.5 ? 3.2 : split[3] >= 0.5 ? 6 : 4;
    const geom = (Math.abs(fpArea) / 2) * Math.max(1, storeys || Math.round(h / storeyH));
    const floor = area > 0 && area > 0.3 * geom && area < 3 * geom ? area : geom;
    if (floor === area) floorFromAttr++; else floorFromGeom++;
    if (!spread.size) {
      const ui = Math.floor((cx - MAP.x0) / USE_CELL), uj = Math.floor((cz - MAP.z0) / USE_CELL);
      if (ui >= 0 && uj >= 0 && ui < ux && uj < uz) spread.set(uj * ux + ui, 1);
    }
    let parts = 0;
    for (const v of spread.values()) parts += v;
    for (const [u, v] of spread) split.forEach((f, L) => { if (f) useGrid[L][u] += (f * floor * v) / parts; });
    heights.push(h);
    count++;
  }
  done++;
  if (done % 10 === 0 || done === tiles.length) console.log(`  ${done}/${tiles.length} tiles, ${count.toLocaleString('en')} buildings, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}

// ---------------------------------------------------------------- the model's buildings get their surveyed height
const bb = readFileSync('public/data/buildings.bin');
const dv = new DataView(bb.buffer, bb.byteOffset, bb.byteLength);
const nb = bb.byteLength / 12;
const out = new Uint16Array(nb);
let matched = 0;
const vals = [];
for (let n = 0; n < nb; n++) {
  const o = n * 12;
  const x = dv.getInt16(o, true) / 4, z = dv.getInt16(o + 2, true) / 4, w = dv.getUint16(o + 4, true) / 20, d = dv.getUint16(o + 6, true) / 20;
  const a = (dv.getUint8(o + 10) / 256) * Math.PI, c = Math.cos(a), s = Math.sin(a);
  const ex = Math.abs(c) * w / 2 + Math.abs(s) * d / 2, ez = Math.abs(s) * w / 2 + Math.abs(c) * d / 2;
  vals.length = 0;
  let covered = false;
  for (let j = Math.max(0, Math.floor((z - ez - MAP.z0) / CELL)); j <= Math.min(nz - 1, Math.floor((z + ez - MAP.z0) / CELL)); j++) {
    for (let i = Math.max(0, Math.floor((x - ex - MAP.x0) / CELL)); i <= Math.min(nx - 1, Math.floor((x + ex - MAP.x0) / CELL)); i++) {
      const px = MAP.x0 + (i + 0.5) * CELL - x, pz = MAP.z0 + (j + 0.5) * CELL - z;
      if (Math.abs(px * c + pz * s) > w / 2 + 2.5 || Math.abs(-px * s + pz * c) > d / 2 + 2.5) continue;
      const v = dsm[j * nx + i];
      if (v === 255) continue;
      covered = true;
      if (v > 0) vals.push(v * QB);
    }
  }
  if (!covered || !vals.length) continue; // outside PLATEAU, or no surveyed building under this block
  vals.sort((p, q) => p - q);
  const h = vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.75))]; // the block's upper quartile
  out[n] = Math.min(65535, Math.round(h * 10) + 1);
  matched++;
}

// ---------------------------------------------------------------- write
const png = new PNG({ width: nx, height: nz, colorType: 0, inputColorType: 0, bitDepth: 8, inputHasAlpha: false });
png.data = Buffer.from(dsm);
writeFileSync('public/data/plateau-dsm.png', PNG.sync.write(png, { colorType: 0, inputColorType: 0, bitDepth: 8, inputHasAlpha: false }));
writeFileSync('public/data/plateau-heights.bin', Buffer.from(out.buffer));
const use = new Float32Array(ux * uz * USE_LAYERS.length);
useGrid.forEach((g, L) => use.set(g, L * ux * uz));
writeFileSync('public/data/plateau-use.bin', Buffer.from(use.buffer));
heights.sort((a, b) => a - b);
const meta = {
  source: 'PLATEAU 3D city model, Kyoto City 2025 (MLIT), CityGML', url: 'https://www.geospatial.jp/ckan/dataset/plateau-26100-kyoto-shi-2025',
  dsm: { nx, nz, cell: CELL, step: QB, none: 255 }, use: { nx: ux, nz: uz, cell: USE_CELL, layers: USE_LAYERS, km2: useGrid.map((g) => +(g.reduce((a, v) => a + v, 0) / 1e6).toFixed(2)), floorArea: { attribute: floorFromAttr, geometry: floorFromGeom } },
  buildings: count, matched, modelBuildings: nb,
  heights: { median: heights[heights.length >> 1], p90: heights[Math.floor(heights.length * 0.9)], over31: heights.filter((h) => h > 31).length, max: heights[heights.length - 1] },
};
writeFileSync('public/data/plateau-meta.json', JSON.stringify(meta, null, 1));
console.log(JSON.stringify(meta));
