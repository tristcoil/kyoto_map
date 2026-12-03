// The USA mode's area map: its tile pyramid (the map of the whole country at the zooms coarser than the model's
// own tiles; scripts/japan/lib/pyramid.mjs, from the built blocks and, for land not built yet, from the elevation
// tiles) and the offline place index of the built tiles (and of the z13 leaves of Alaska).
//
//   node scripts/usa/overview.mjs [--map-only]   -> <data>/out/overview.pmtiles, overview.json
// Elevation: Mapterhorn (USGS 3DEP, Copernicus GLO-30). Names, land cover: © OpenStreetMap contributors (ODbL 1.0).

import fs from 'node:fs';
import path from 'node:path';
import { PMTiles } from 'pmtiles';
import { P, args, lap, landTiles } from './config.mjs';
import { FileSource } from '../japan/lib/pmfile.mjs';
import { buildPyramid, unpack } from '../japan/lib/pyramid.mjs';
import { demZ12 } from './lib/adapter.mjs';
import { tileSize, mxToLon, myToLat, ZBLOCK, ZMAX } from '../../src/japan/tiles.js';

const A = args();
const meta = JSON.parse(fs.readFileSync(path.join(P.out, 'usa.json'), 'utf8'));
const blocks = meta.blocks;
// the model's tiles, block by block (each z10 block is its own archive)
const open = new Map();
const blockPm = (bx, by) => { const k = `${bx}/${by}`; if (!open.has(k)) { const f = path.join(P.blocks, String(ZBLOCK), String(bx), `${by}.pmtiles`); open.set(k, fs.existsSync(f) ? new PMTiles(new FileSource(f)) : null); } return open.get(k); };
const pm = { getZxy: async (z, x, y) => { const d = z - ZBLOCK, a = blockPm(x >> d, y >> d); return a ? a.getZxy(z, x, y) : null; } };
// land: the blocks with land, less those built and found to be all sea (no tiles: nothing to veil or to build)
const empty = new Set((meta.empty || []).map((k) => k.split('/').slice(1).join('/')));
const land = new Set(landTiles().map(([x, y]) => `${x >> (ZMAX - ZBLOCK)}/${y >> (ZMAX - ZBLOCK)}`).filter((k) => !empty.has(k)));
const built = new Set(blocks.map((k) => k.split('/').slice(1).join('/')));
const bs = tileSize(ZBLOCK);
let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
for (const k of land) { const [x, y] = k.split('/').map(Number); x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1); }
const bounds = [mxToLon(x0 * bs), myToLat(y1 * bs), mxToLon(x1 * bs), myToLat(y0 * bs)].map((v) => +v.toFixed(4));
// relief where nothing is built yet: the z12 elevation tiles under a z9 tile, every 16th pixel; 0 m and below is
// taken for sea there (only the built tiles know the real coast)
const baseMemo = new Map();
const base = (x9, y9) => {
  const k = `${x9}/${y9}`;
  if (baseMemo.has(k)) return baseMemo.get(k);
  if (baseMemo.size > 16) baseMemo.delete(baseMemo.keys().next().value);
  const D = new Float32Array(256 * 256).fill(NaN);
  let any = false;
  for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) {
    const t = demZ12(x9 * 8 + (i >> 5), y9 * 8 + (j >> 5));
    if (!t) continue;
    const h = t[((j & 31) * 16 + 8) * 512 + (i & 31) * 16 + 8];
    if (h > 0) { D[j * 256 + i] = h; any = true; }
  }
  baseMemo.set(k, any ? D : null);
  return baseMemo.get(k);
};
const pyr = await buildPyramid({ pm, land, built, base, out: path.join(P.out, 'overview.pmtiles'), minzoom: 3, log: lap });
lap(`overview.pmtiles: ${pyr.tiles} map tiles, z${pyr.minzoom}-${pyr.maxzoom}, ${(pyr.bytes / 1e6).toFixed(1)} MB`);

// ---------------------------------------------------------------- places of the built tiles
const places = [];
const prevJson = path.join(P.out, 'overview.json');
if (A['map-only'] && fs.existsSync(prevJson)) places.push(...JSON.parse(fs.readFileSync(prevJson, 'utf8')).places);
else for (const b of blocks) {
  const side = JSON.parse(fs.readFileSync(path.join(P.build, `${b.replace(/\//g, '-')}.json`), 'utf8'));
  for (const [z, x, y] of side.index) {
    const tile = await pm.getZxy(z, x, y);
    if (!tile) continue;
    const { head, sec } = unpack(tile.data);
    const lbl = sec('lbl');
    if (!lbl) continue;
    const s = tileSize(z), k = s / head.m;
    for (const l of JSON.parse(lbl.toString('utf8'))) {
      const [kind, lx, lz, name, reading, latin, en, rank] = l;
      if (kind === 3) continue; // neighbourhoods and hamlets: labels in 3D only
      places.push([name, reading, latin, en, kind, +mxToLon(x * s + lx * k).toFixed(5), +myToLat(y * s + lz * k).toFixed(5), rank]);
    }
  }
}
// the state (postal code) of each place, for the search's rows and the map's hint: the Census outlines
{
  const shp = fs.readFileSync(path.join(P.census, 'cb_2023_us_state_500k.shp')), dbf = fs.readFileSync(path.join(P.census, 'cb_2023_us_state_500k.dbf'));
  // the .dbf: the STUSPS field of each record
  const nRec = dbf.readUInt32LE(4), hLen = dbf.readUInt16LE(8), rLen = dbf.readUInt16LE(10);
  let off = 1, col = -1, w = 0;
  for (let p = 32; dbf[p] !== 0x0d; p += 32) { const name = dbf.toString('latin1', p, p + 11).replace(/\0.*$/, ''), len = dbf[p + 16]; if (name === 'STUSPS') { col = off; w = len; } off += len; }
  const codes = Array.from({ length: nRec }, (_, i) => dbf.toString('latin1', hLen + i * rLen + col, hLen + i * rLen + col + w).trim());
  const states = [];
  for (let o = 100, i = 0; o + 8 <= shp.length; i++) {
    const len = shp.readInt32BE(o + 4) * 2, c = o + 8;
    if (shp.readInt32LE(c) === 5) {
      const box = [shp.readDoubleLE(c + 4), shp.readDoubleLE(c + 12), shp.readDoubleLE(c + 20), shp.readDoubleLE(c + 28)];
      const nParts = shp.readInt32LE(c + 36), nPts = shp.readInt32LE(c + 40), parts = [];
      for (let k = 0; k < nParts; k++) parts.push(shp.readInt32LE(c + 44 + 4 * k));
      const p0 = c + 44 + 4 * nParts, pts = new Float64Array(nPts * 2);
      for (let k = 0; k < nPts * 2; k++) pts[k] = shp.readDoubleLE(p0 + 8 * k);
      states.push({ code: codes[i], box, parts, pts, nPts });
    }
    o = c + len;
  }
  const inside = (s, x, y) => {
    let c = false;
    for (let q = 0; q < s.parts.length; q++) {
      const a = s.parts[q], b = q + 1 < s.parts.length ? s.parts[q + 1] : s.nPts;
      for (let i = a, j = b - 1; i < b; j = i++) { const xi = s.pts[2 * i], yi = s.pts[2 * i + 1], xj = s.pts[2 * j], yj = s.pts[2 * j + 1]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c; }
    }
    return c;
  };
  const near = (s, x, y, m) => x >= s.box[0] - m && x <= s.box[2] + m && y >= s.box[1] - m && y <= s.box[3] + m;
  for (const p of places) {
    const [x, y] = [p[5], p[6]];
    const st = states.find((s) => near(s, x, y, 0) && inside(s, x, y)) || states.find((s) => near(s, x, y, 0.05));
    if (st && !p[2]) p[2] = st.code;
  }
}
// one entry per place: a city is often both an OSM point and the centre of its boundary area, a few km apart
places.sort((a, b) => b[7] - a[7] || a[4] - b[4]);
const seen = new Map(), uniq = [];
for (const p of places) {
  const k = `${p[0]}|${p[4]}`, r = p[4] <= 1 ? 0.08 : 0.012;
  const prev = seen.get(k);
  if (prev && prev.some((q) => Math.abs(q[5] - p[5]) < r && Math.abs(q[6] - p[6]) < r)) continue;
  if (!prev) seen.set(k, [p]); else prev.push(p);
  uniq.push(p);
}
fs.writeFileSync(prevJson, JSON.stringify({
  pyramid: { file: 'overview.pmtiles', minzoom: pyr.minzoom, maxzoom: pyr.maxzoom },
  bounds, blocks, land: [...land].map((k) => `${ZBLOCK}/${k}`).sort(), places: uniq,
  attribution: ['Mapterhorn (USGS 3DEP, Copernicus GLO-30)', '© OpenStreetMap contributors'],
}));
lap(`overview.json: ${uniq.length} places, ${blocks.length} built blocks`);
