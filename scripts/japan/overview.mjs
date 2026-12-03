// The area map's data: its tile pyramid (the map of all of Japan at the zooms coarser than the model's own
// tiles, scripts/japan/lib/pyramid.mjs: from the built tiles, and for land not built yet from GSI's zoom-9
// elevation tiles, on disk from scripts/japan/coverage.mjs) and the offline place index (names with readings)
// of the built tiles.
//
//   node scripts/japan/overview.mjs      -> <data>/out/overview.pmtiles, overview.json
//   --map-only: only the map's tiles (the place index of the last run is kept)
// Elevation: 国土地理院 標高タイル. Names, land cover: © OpenStreetMap contributors (ODbL 1.0).

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { PMTiles } from 'pmtiles';
import { P, lap, args, decodeGsi, landTiles } from './config.mjs';
import { FileSource } from './lib/pmfile.mjs';
import { buildPyramid } from './lib/pyramid.mjs';
import { tileSize, mxToLon, myToLat, ZBLOCK, ZMAX } from '../../src/japan/tiles.js';

const A = args();
const arch = path.join(P.out, 'japan.pmtiles');
if (!fs.existsSync(arch)) { console.error(`no ${arch}: run node scripts/japan/build.mjs first`); process.exit(1); }
const pm = new PMTiles(new FileSource(arch));
const meta = JSON.parse(fs.readFileSync(path.join(P.out, 'japan.json'), 'utf8'));
const blocks = meta.blocks;
// the z10 blocks with land, and those built
const land = new Set(landTiles().tiles.map(([x, y]) => `${x >> (ZMAX - ZBLOCK)}/${y >> (ZMAX - ZBLOCK)}`));
const built = new Set(blocks.map((k) => k.split('/').slice(1).join('/')));
// the box of all land (for the map's bounds)
const bs = tileSize(ZBLOCK);
let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
for (const k of land) { const [x, y] = k.split('/').map(Number); x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1); }
const bounds = [mxToLon(x0 * bs), myToLat(y1 * bs), mxToLon(x1 * bs), myToLat(y0 * bs)].map((v) => +v.toFixed(4));
// relief for land not built yet: GSI's zoom-9 tiles (NaN = sea)
const base = (x, y) => { const f = P.dem(9, x, y); if (!fs.existsSync(f) || !fs.statSync(f).size) return null; return decodeGsi(PNG.sync.read(fs.readFileSync(f))); };
const pyr = await buildPyramid({ pm, land, built, base, out: path.join(P.out, 'overview.pmtiles'), minzoom: 4, log: lap });
lap(`overview.pmtiles: ${pyr.tiles} map tiles, z${pyr.minzoom}-${pyr.maxzoom}, ${(pyr.bytes / 1e6).toFixed(1)} MB`);

// ---------------------------------------------------------------- places of the built tiles
const places = [];
const prevJson = path.join(P.out, 'overview.json');
if (A['map-only'] && fs.existsSync(prevJson)) places.push(...JSON.parse(fs.readFileSync(prevJson, 'utf8')).places);
else {
  // every z14 tile of every built block
  for (const b of blocks) {
    const side = JSON.parse(fs.readFileSync(path.join(P.build, `${b.replace(/\//g, '-')}.json`), 'utf8'));
    for (const t of side.index) {
      if (t.z !== 14) continue;
      const tile = await pm.getZxy(t.z, t.x, t.y);
      if (!tile) { console.warn(`  tile ${t.z}/${t.x}/${t.y} missing from the archive (repack with build.mjs)`); continue; }
      const buf = Buffer.from(tile.data);
      const len = buf.readUInt32LE(4), head = JSON.parse(buf.toString('utf8', 8, 8 + len));
      if (!head.sections.lbl) continue;
      const [off, n] = head.sections.lbl;
      const s = tileSize(14), k = s / head.m;
      for (const l of JSON.parse(buf.toString('utf8', off, off + n))) {
        const [kind, x, z, name, hira, latn, en, rank] = l;
        // the picker and the search: places, stations, peaks, castles, islands, and the larger temples and shrines
        if (kind === 3 || ((kind === 6 || kind === 7) && rank < 2500)) continue;
        const lon = mxToLon(t.x * s + x * k), lat = myToLat(t.y * s + z * k);
        places.push([name, hira, latn, en, kind, +lon.toFixed(5), +lat.toFixed(5), rank]);
      }
    }
  }
}
// the same station appears once per platform node: keep one per name within ~1 km
places.sort((a, b) => b[7] - a[7] || a[4] - b[4]);
const seen = new Map(), uniq = [];
for (const p of places) {
  const k = `${p[0]}|${p[4]}`;
  const prev = seen.get(k);
  if (prev && prev.some((q) => Math.abs(q[5] - p[5]) < 0.012 && Math.abs(q[6] - p[6]) < 0.01)) continue;
  if (!prev) seen.set(k, [p]); else prev.push(p);
  uniq.push(p);
}
fs.writeFileSync(path.join(P.out, 'overview.json'), JSON.stringify({
  // the map's tiles: the pyramid up to z9, the model's own tiles from z10 on (src/japan/picker.js)
  pyramid: { file: 'overview.pmtiles', minzoom: pyr.minzoom, maxzoom: pyr.maxzoom },
  bounds, blocks, land: [...land].map((k) => `${ZBLOCK}/${k}`).sort(), places: uniq,
  attribution: ['国土地理院 標高タイルを加工して作成', '© OpenStreetMap contributors'],
}));
// the single picture of earlier versions
fs.rmSync(path.join(P.out, 'overview.png'), { force: true });
lap(`overview.json: ${uniq.length} places, ${blocks.length} built blocks`);
