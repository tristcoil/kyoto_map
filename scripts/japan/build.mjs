// Builds the Japan mode's tiles: every z10 block (32 km) of the region that has land and elevation data, in
// worker threads, then packs all built blocks into one archive, <data>/out/japan.pmtiles, plus
// <data>/out/japan.json (what was built, from which sources, attribution).
//
//   node scripts/japan/build.mjs --region=kansai --osm=kansai      (regions: src/japan/tiles.js REGIONS)
//   node scripts/japan/build.mjs                                    all of Japan (osm-japan.pmtiles)
//   options: --workers=N (default: CPU threads − 2), --force (rebuild every block), --pack (only pack)
// Resumable: a block is rebuilt only when its inputs changed (elevation tiles on disk, the OSM tiles file).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { P, args, lap, landTiles } from './config.mjs';
import { writePmtiles } from './lib/pmtiles-writer.mjs';
import { REGIONS, ZBLOCK, ZMAX, tileBounds, N, TEX, H_OFFSET, SEA_H } from '../../src/japan/tiles.js';

// workers: CPU threads − 2, at most one per ≈0.9 GB of free memory (a block peaks at ≈0.5-0.8 GB)
const A = args({ region: 'japan', workers: Math.max(1, Math.min(14, os.cpus().length - 2, Math.floor(os.freemem() / 0.9e9))) });
const box = A.bbox ? A.bbox.split(',').map(Number) : REGIONS[A.region];
if (!box) throw new Error(`unknown region ${A.region}`);
// the OSM tiles: --osm=<name>, else the region's own file, else all of Japan's; without any, only --terrain-only
// builds (a block built with OSM is never replaced by one without)
let osmName = A.osm || (fs.existsSync(path.join(P.work, `osm-${A.region}.pmtiles`)) ? A.region : 'japan');
const osmFile = path.join(P.work, `osm-${osmName}.pmtiles`);
if (!fs.existsSync(osmFile)) {
  if (!A['terrain-only']) { console.error(`no ${osmFile}: run node scripts/japan/osm.mjs first (or pass --terrain-only)`); process.exit(1); }
  osmName = 'none';
}
const osmStamp = fs.existsSync(osmFile) ? `${osmName}:${fs.statSync(osmFile).mtimeMs}` : 'none';
const VERSION = 5; // the package format; the builder's code is hashed into each block's stamp as well
// what the output depends on besides the inputs: the builder's code and its constants
const CODE = crypto.createHash('sha1').update(['lib/block.mjs', 'lib/adapter.mjs', '../lib/raster.mjs', 'config.mjs'].map((f) => fs.readFileSync(new URL(f, import.meta.url))).join('\n') + JSON.stringify({ N, TEX, H_OFFSET, SEA_H, ZBLOCK })).digest('hex').slice(0, 10);

const SPAN = 1 << (ZMAX - ZBLOCK);
const all = landTiles().tiles;
const [w, s, e, n] = box;
const inBox = ([x, y]) => { const b = tileBounds(ZMAX, x, y); return b.e > w && b.w < e && b.n > s && b.s < n; };
const blocks = new Map();
for (const t of all) {
  const k = `${t[0] >> (ZMAX - ZBLOCK)}/${t[1] >> (ZMAX - ZBLOCK)}`;
  if (!blocks.has(k)) blocks.set(k, { land: [], want: false });
  const b = blocks.get(k);
  b.land.push(t);
  if (inBox(t)) b.want = true;
}
// a block's inputs: its elevation tiles (and the ring around it) on disk, the OSM tiles, the builder version
function stamp(bx, by) {
  let have = 0;
  for (let y = by * SPAN - 1; y <= by * SPAN + SPAN; y++) for (let x = bx * SPAN - 1; x <= bx * SPAN + SPAN; x++) if (fs.existsSync(P.dem(ZMAX, x, y))) have++;
  return `v${VERSION}|${CODE}|dem${have}|${osmStamp}|plateau:${plateauStamp(bx, by)}`;
}
// the PLATEAU files a block reads (its 1 km cells, with the builder's halo): their names, sizes and times
const PL = path.join(path.dirname(P.osmDir), 'plateau');
const plCells = fs.existsSync(PL) ? new Set(fs.readdirSync(PL).filter((d) => /^\d{8}$/.test(d))) : new Set();
const meshCode = (lon, lat) => {
  const a = lat * 1.5, p = Math.floor(a), t = Math.floor((a - p) * 8), v = Math.floor(((a - p) * 8 - t) * 10);
  const q = Math.floor(lon) - 100, f = lon - Math.floor(lon), u = Math.floor(f * 8), w = Math.floor((f * 8 - u) * 10);
  return `${p}${q}${t}${u}${v}${w}`;
};
function plateauStamp(bx, by) {
  if (!plCells.size) return 'none';
  const b = tileBounds(ZBLOCK, bx, by), pad = 0.01;
  const h = crypto.createHash('sha1');
  let n = 0;
  for (let j = Math.floor((b.s - pad) * 120); j <= Math.floor((b.n + pad) * 120); j++) for (let i = Math.floor((b.w - pad) * 80); i <= Math.floor((b.e + pad) * 80); i++) {
    const cell = meshCode((i + 0.5) / 80, (j + 0.5) / 120);
    if (!plCells.has(cell)) continue;
    for (const f of fs.readdirSync(path.join(PL, cell))) { if (!f.endsWith('.bin')) continue; const st = fs.statSync(path.join(PL, cell, f)); h.update(`${cell}/${f}:${st.size}:${Math.round(st.mtimeMs)};`); n++; }
  }
  return n ? `${n}-${h.digest('hex').slice(0, 10)}` : 'none';
}
const jobs = [];
for (const [k, b] of blocks) {
  if (!b.want || A.pack) continue;
  const [bx, by] = k.split('/').map(Number);
  const st = stamp(bx, by);
  if (st.includes('|dem0|')) continue;
  const outFile = path.join(P.build, `${ZBLOCK}-${bx}-${by}.bin`), side = outFile.replace(/\.bin$/, '.json');
  const prev = fs.existsSync(side) && fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(side, 'utf8')).stamp : null;
  if (!A.force && prev === st) continue;
  if (prev && !prev.endsWith('|none') && !/\|none\|/.test(prev) && osmStamp === 'none') { console.warn(`  keeping block ${k} (built with OSM; this run has none)`); continue; }
  jobs.push({ key: k, bx, by, osmFile: fs.existsSync(osmFile) ? osmFile : null, land: b.land, outFile, stamp: st, adapter: new URL('./lib/adapter.mjs', import.meta.url).href });
}
lap(`region ${A.bbox || A.region}: ${[...blocks.values()].filter((b) => b.want).length} blocks with land, ${jobs.length} to build on ${A.workers} workers`);

// ---------------------------------------------------------------- build
if (jobs.length) {
  const workers = Array.from({ length: Math.min(Number(A.workers), jobs.length) }, () => new Worker(new URL('./lib/build-worker.mjs', import.meta.url)));
  let next = 0, done = 0, failed = 0;
  const total = { tiles: 0, coarse: 0, buildings: 0, heritage: 0, labels: 0, bytes: 0, ms: 0 };
  const started = Date.now();
  await Promise.all(workers.map((wk) => new Promise((resolve) => {
    const feed = () => {
      if (next >= jobs.length) { wk.terminate(); resolve(); return; }
      const job = jobs[next++];
      wk.once('message', (r) => {
        done++;
        if (!r.ok) { failed++; console.error(`block ${r.key} failed:\n${r.error}`); }
        else {
          fs.writeFileSync(job.outFile.replace(/\.bin$/, '.json'), JSON.stringify({ stamp: job.stamp, key: job.key, stats: r.stats, index: r.index }));
          for (const k of Object.keys(total)) total[k] += r.stats[k] || 0;
          const el = (Date.now() - started) / 1000;
          lap(`  ${done}/${jobs.length} block ${r.key}: ${r.stats.tiles} tiles, ${r.stats.buildings} buildings, ${(r.stats.bytes / 1e6).toFixed(1)} MB, ${(r.stats.ms / 1000).toFixed(1)} s` + (done < jobs.length ? ` · ≈${((el / done) * (jobs.length - done) / 60).toFixed(0)} min left` : ''));
        }
        feed();
      });
      wk.postMessage(job);
    };
    feed();
  })));
  if (failed) process.exitCode = 1;
  lap(`${failed ? `${failed} BLOCKS FAILED (see above; run again) · ` : ''}built ${total.tiles} z14 tiles + ${total.coarse} coarse, ${total.buildings} buildings, ${total.heritage} heritage, ${total.labels} names, ${(total.bytes / 1e9).toFixed(2)} GB (${(total.ms / 3600e3).toFixed(2)} CPU-h)`);
}

// ---------------------------------------------------------------- pack every built block into one archive
const tiles = [], built = [];
let lo = [180, 90], hi = [-180, -90];
const sum = { tiles: 0, coarse: 0, buildings: 0, heritage: 0, labels: 0, surveyed: 0 };
for (const f of fs.readdirSync(P.build)) {
  if (!f.endsWith('.json')) continue;
  const side = JSON.parse(fs.readFileSync(path.join(P.build, f), 'utf8'));
  const bin = path.join(P.build, f.replace(/\.json$/, '.bin'));
  if (!fs.existsSync(bin)) continue;
  // a block in an older package format cannot be read by this version of the mode
  if (!side.stamp?.startsWith(`v${VERSION}|`)) { console.warn(`  skipping block ${side.key}: built by an older version (${side.stamp?.split('|')[0]}); rebuild it`); continue; }
  built.push(`${ZBLOCK}/${side.key}`);
  for (const k of Object.keys(sum)) sum[k] += side.stats[k] || 0;
  for (const t of side.index) {
    tiles.push({ ...t, file: bin });
    if (t.z === ZMAX) {
      const b = tileBounds(t.z, t.x, t.y);
      lo = [Math.min(lo[0], b.w), Math.min(lo[1], b.s)]; hi = [Math.max(hi[0], b.e), Math.max(hi[1], b.n)];
    }
  }
}
if (!tiles.length) { console.error('nothing built yet'); process.exit(1); }
// src/dem/14-from-mirror.txt lists the tiles dem-mirror.mjs rendered (P.dem is src/dem/<z>/<x>/<y>.png)
const fromMirror = fs.existsSync(path.join(path.dirname(P.dem(14, 0, 0)), '../../14-from-mirror.txt'));
const attribution = [
  '国土地理院 標高タイル（基盤地図情報数値標高モデル DEM10B）を加工して作成',
  'Map data © OpenStreetMap contributors (ODbL 1.0)',
];
if (fromMirror) attribution.splice(1, 0, '基盤地図情報 数値標高モデル（国土地理院）: Source Cooperative smartmaps/japan-geotiff-dem（測量法に基づく国土地理院長承認（複製）R8JHf51）');
if (sum.surveyed > 0) attribution.push('「3D都市モデル（Project PLATEAU）」（国土交通省）（https://www.geospatial.jp/ckan/dataset/plateau）を加工して作成');
const meta = {
  name: 'Japan white model', format: 'JPN1', version: VERSION, built: new Date().toISOString(), blocks: built.sort(),
  counts: sum, attribution, sources: {
    elevation: fromMirror ? 'GSI DEM10B: dem_png z14 tiles, and tiles rendered from the Source Cooperative mirror (scripts/japan/dem-mirror.mjs)' : 'GSI dem_png z14 (DEM10B)',
    osm: fs.existsSync(path.join(P.work, `osm-${osmName}.json`)) ? JSON.parse(fs.readFileSync(path.join(P.work, `osm-${osmName}.json`), 'utf8')) : osmName,
    plateau: plCells.size ? 'src/plateau/index.json (editions per city)' : 'none',
  },
};
const out = path.join(P.out, 'japan.pmtiles');
const r = writePmtiles(out, tiles, { tileType: 0, tileCompression: 2, metadata: meta, bounds: [lo[0], lo[1], hi[0], hi[1]] });
fs.writeFileSync(path.join(P.out, 'japan.json'), JSON.stringify({ ...meta, bounds: [lo[0], lo[1], hi[0], hi[1]], bytes: r.bytes, tiles: r.tiles }, null, 1));
lap(`packed ${r.tiles} tiles (${built.length} blocks, ${sum.tiles} z14) into ${out}: ${(r.bytes / 1e6).toFixed(0)} MB`);
