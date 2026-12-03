// Builds the USA mode's tiles: every z10 block (32 km) of the region with land, in worker threads, with the Japan
// mode's block builder (scripts/japan/lib/block.mjs) and the USA adapter (scripts/usa/lib/adapter.mjs). Unlike
// Japan's single archive, each block becomes its own archive, <data>/out/blocks/10/<x>/<y>.pmtiles, served as it
// is: the US is ≈20 times Japan, and packing every block into one file would need the whole output twice on disk.
// Then <data>/out/usa.json: what was built, from which sources, the credits.
//
//   node scripts/usa/build.mjs                          everything (what is built already is skipped)
//   node scripts/usa/build.mjs --states=CO,CA,HI        one state after another (postal codes; DC, PR, VI, GU, …)
//   node scripts/usa/build.mjs --status                 which states are built, and how long the rest would take
//   node scripts/usa/build.mjs --region=denver          (regions: scripts/usa/config.mjs REGIONS)
//   node scripts/usa/build.mjs --bbox=w,s,e,n
//   options: --workers=N, --force (rebuild), --manifest (only write usa.json), --osm=name[,name] (the OSM archives,
//   default every work/osm-*.pmtiles of the US and its islands)
// Resumable: a block is rebuilt only when its inputs changed (elevation, OSM, Overture, the builder's code), so a
// partial build is a normal state: build some states, look at them, build more later; the area map veils the land
// not built yet and lists the states (out/states.json, scripts/usa/lib/states.mjs). Then node scripts/usa/overview.mjs.
// A laptop must stay awake: scripts/usa/all.sh runs the build under systemd-inhibit (no sleep, no idle suspend).
// Alaska (and the western Aleutians): z13 is the finest level where a z13 tile has no buildings (a z13 tile at
// 64° N is as large as a z14 tile in Japan); z14 elsewhere.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { P, args, lap, landTiles, REGIONS, inAlaska, MAPTERHORN } from './config.mjs';
import { writePmtiles } from '../japan/lib/pmtiles-writer.mjs';
import { loadStates } from './lib/states.mjs';
import { ZBLOCK, ZMAX, tileBounds, N, TEX, H_OFFSET, SEA_H } from '../../src/japan/tiles.js';

const A = args({ region: 'usa', workers: Math.max(1, Math.min(14, os.cpus().length - 2, Math.floor(os.freemem() / 1.1e9))) });
const box = A.bbox ? A.bbox.split(',').map(Number) : REGIONS[A.region];
if (!box) throw new Error(`unknown region ${A.region}`);
let OSM = (A.osm ? String(A.osm).split(',') : ['us', 'pr', 'vi', 'pacific']).map((n) => path.join(P.work, `osm-${n}.pmtiles`)).filter((f) => fs.existsSync(f));
// before the US extract is made (a test with one state): whatever archives there are
if (!A.osm && !OSM.some((f) => f.endsWith('osm-us.pmtiles'))) OSM = fs.readdirSync(P.work).filter((f) => /^osm-.*\.pmtiles$/.test(f) && !f.includes('.tmp.')).map((f) => path.join(P.work, f));
// exit codes: 1 some blocks failed (the rest is built and in the manifest), 2 nothing was attempted (scripts/usa/more.sh)
if (!OSM.length) { console.error('no OSM tiles: run node scripts/usa/osm.mjs first'); process.exit(2); }
const osmStamp = OSM.map((f) => `${path.basename(f, '.pmtiles')}:${Math.round(fs.statSync(f).mtimeMs)}`).join(',');
const VERSION = 1; // the package format of the USA mode (JPN1 packages, demP grids, z13 leaves)
const here = (f) => new URL(f, import.meta.url);
const CODE = crypto.createHash('sha1').update([here('../japan/lib/block.mjs'), here('lib/adapter.mjs'), here('../lib/raster.mjs'), here('../../src/japan/demcodec.js')].map((f) => fs.readFileSync(f)).join('\n') + JSON.stringify({ N, TEX, H_OFFSET, SEA_H, ZBLOCK })).digest('hex').slice(0, 10);
const ADAPTER = here('lib/adapter.mjs').href;

// ---------------------------------------------------------------- the blocks of the region
const SPAN = 1 << (ZMAX - ZBLOCK);
const [w, s, e, n] = box;
const blocks = new Map();
for (const t of landTiles()) {
  const k = `${t[0] >> (ZMAX - ZBLOCK)}/${t[1] >> (ZMAX - ZBLOCK)}`;
  if (!blocks.has(k)) blocks.set(k, { land: [], want: false });
  const b = blocks.get(k);
  b.land.push(t);
  if (!b.want && !('states' in A)) { const tb = tileBounds(ZMAX, t[0], t[1]); if (tb.e > w && tb.w < e && tb.n > s && tb.s < n) b.want = true; }
}
// the states (and DC, the territories): which blocks each touches
const STATES = loadStates({ land: new Set(blocks.keys()) });
const byState = 'states' in A; // present, even empty (an empty list is an error, not "everything")
const pick = byState ? String(A.states === true ? '' : A.states).split(',').map((c) => c.trim().toUpperCase()).filter(Boolean) : [];
const rank = new Map(); // block -> the first picked state it belongs to (the build order)
if (byState) {
  const unknown = pick.filter((c) => !STATES.some((st) => st.code === c));
  if (unknown.length || !pick.length) { console.error(`unknown state code ${unknown.join(', ') || '(none)'}; the codes: ${STATES.map((st) => st.code).join(' ')}`); process.exit(2); }
  pick.forEach((c, i) => { for (const [x, y] of STATES.find((st) => st.code === c).blocks) { const k = `${x}/${y}`; if (!rank.has(k)) rank.set(k, i); if (blocks.has(k)) blocks.get(k).want = true; } });
}
const fileStamp = (f) => (fs.existsSync(f) ? `${fs.statSync(f).size}:${Math.round(fs.statSync(f).mtimeMs)}` : '-');
// a block's inputs: its elevation tiles (z12, with the ring), the OSM archives, its Overture files (and its
// neighbours', for the buildings across its edges), the builder's code
function stamp(bx, by) {
  const h = crypto.createHash('sha1');
  let dem = 0;
  for (let y = (by * SPAN - 1) >> 2; y <= (by * SPAN + SPAN) >> 2; y++) for (let x = (bx * SPAN - 1) >> 2; x <= (bx * SPAN + SPAN) >> 2; x++) { const f = P.dem(x, y); if (fs.existsSync(f)) { dem++; h.update(fileStamp(f)); } }
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) h.update(fileStamp(path.join(P.blocksSrc, `${bx + dx}-${by + dy}.bin`)));
  return `u${VERSION}|${CODE}|dem${dem}|${osmStamp}|${h.digest('hex').slice(0, 10)}`;
}
const blockFile = (bx, by) => path.join(P.blocks, String(ZBLOCK), String(bx), `${by}.pmtiles`);
const sideFile = (bx, by) => path.join(P.build, `${ZBLOCK}-${bx}-${by}.json`);

// ---------------------------------------------------------------- what is built (the blocks' side files)
// built: blocks with tiles (their archives are served); empty: built and all sea (no archive; done all the same);
// stale: built from other inputs than now (a test with one state's OSM, an older builder): served, but not done,
// the next build redoes them
function readBuilt() {
  const built = [], empty = [], stale = [], secs = { block: [], leaf: [] }, sum = { tiles: 0, coarse: 0, leaves: 0, buildings: 0, labels: 0, filled: 0, bytes: 0 };
  let lo = [180, 90], hi = [-180, -90];
  for (const f of fs.readdirSync(P.build)) {
    if (!f.endsWith('.json')) continue;
    let side;
    try { side = JSON.parse(fs.readFileSync(path.join(P.build, f), 'utf8')); } catch { continue; } // cut short by a stop: built again
    const [bx, by] = side.key.split('/').map(Number);
    if (!side.stamp?.startsWith(`u${VERSION}|`)) continue;
    const current = side.stamp === stamp(bx, by);
    if (!fs.existsSync(blockFile(bx, by))) { if (!side.index?.length && current) empty.push(side.key); continue; }
    built.push(side.key);
    if (!current) stale.push(side.key);
    for (const k of Object.keys(sum)) sum[k] += side.stats[k] || 0;
    if (side.stats.ms) secs[side.stats.leaves ? 'leaf' : 'block'].push(side.stats.ms / 1000);
    const b = tileBounds(ZBLOCK, bx, by);
    lo = [Math.min(lo[0], b.w), Math.min(lo[1], b.s)]; hi = [Math.max(hi[0], b.e), Math.max(hi[1], b.n)];
  }
  // seconds per block on one worker: the median (a laptop that slept mid-block makes a few look like hours)
  const med = (a, d) => (a.length >= 5 ? a.sort((p, q) => p - q)[a.length >> 1] : d);
  return { built, empty, stale, sum, lo, hi, blockSeconds: Math.round(med(secs.block, 100)), leafSeconds: Math.round(med(secs.leaf, 30)) };
}
const doneOf = (B) => { const d = new Set([...B.built, ...B.empty]); for (const k of B.stale) d.delete(k); return d; };
// each state: blocks done of its blocks, and the hours the rest would take on the workers given
function stateTable(B, workers) {
  const done = doneOf(B);
  return STATES.map((st) => {
    let left = 0, sec = 0;
    for (const [x, y] of st.blocks) {
      if (done.has(`${x}/${y}`)) continue;
      left++;
      const b = tileBounds(ZBLOCK, x, y);
      sec += inAlaska((b.w + b.e) / 2, (b.s + b.n) / 2) ? B.leafSeconds : B.blockSeconds;
    }
    return { code: st.code, name: st.name, done: st.blocks.length - left, total: st.blocks.length, hours: +(sec / workers / 3600).toFixed(1), box: st.box };
  });
}
function printStatus(B, workers) {
  const T = stateTable(B, workers), done = doneOf(B).size, all = blocks.size;
  const h = (v) => (v < 0.1 ? '<0.1 h' : `${v} h`);
  console.log(`built: ${done.toLocaleString()} of ${all.toLocaleString()} blocks (${Math.round((done / all) * 100)}%), ${B.sum.buildings.toLocaleString()} buildings, ${(B.sum.bytes / 1e9).toFixed(1)} GB`);
  const full = T.filter((t) => t.done === t.total), part = T.filter((t) => t.done && t.done < t.total), none = T.filter((t) => !t.done);
  console.log(`complete (${full.length}): ${full.map((t) => t.code).join(' ') || '-'}`);
  console.log(`partly built (${part.length}): ${part.map((t) => `${t.code} ${t.done}/${t.total} (${h(t.hours)})`).join(', ') || '-'}`);
  console.log(`not built (${none.length}): ${none.map((t) => `${t.code} ${t.total} (${h(t.hours)})`).join(', ') || '-'}`);
  const r = rest(B, workers);
  if (r.blocks) console.log(`the rest: ${r.blocks.toLocaleString()} blocks, ≈${r.hours.toFixed(0)} h on ${workers} workers (${B.blockSeconds} s a block, ${B.leafSeconds} s in Alaska): bash scripts/usa/more.sh [TX CA …] (the build, then the area map, the machine kept awake)`);
}
// what is left, counted once (a border block belongs to two states)
function rest(B, workers) {
  let sec = 0, left = 0;
  const doneSet = doneOf(B);
  for (const k of blocks.keys()) { if (doneSet.has(k)) continue; left++; const [x, y] = k.split('/').map(Number), b = tileBounds(ZBLOCK, x, y); sec += inAlaska((b.w + b.e) / 2, (b.s + b.n) / 2) ? B.leafSeconds : B.blockSeconds; }
  return { blocks: left, hours: sec / workers / 3600 };
}
if (A.status) { printStatus(readBuilt(), Number(A.workers)); process.exit(0); }

const jobs = [];
if (!A.manifest) for (const [k, b] of blocks) {
  if (!b.want) continue;
  const [bx, by] = k.split('/').map(Number);
  const st = stamp(bx, by);
  if (st.includes('|dem0|')) continue;
  // done before with the same inputs: its archive is there, or it was all sea (no archive)
  let prev = null;
  try { const side = JSON.parse(fs.readFileSync(sideFile(bx, by), 'utf8')); if (fs.existsSync(blockFile(bx, by)) || !side.index?.length) prev = side.stamp; } catch {}
  if (!A.force && prev === st) continue;
  const b0 = tileBounds(ZBLOCK, bx, by);
  jobs.push({ key: k, bx, by, osmFile: OSM, land: b.land, outFile: path.join(P.build, `${ZBLOCK}-${bx}-${by}.bin`), stamp: st, adapter: ADAPTER, demEnc: 'p', leaf13: inAlaska((b0.w + b0.e) / 2, (b0.s + b0.n) / 2) });
}
// near first: the region's centre outward, so a test area is usable early (with --states: state by state, in the
// order given, each from its middle outward)
const centre = (code) => { const bl = STATES.find((st) => st.code === code).blocks; return [bl.reduce((a, b) => a + b[0], 0) / bl.length, bl.reduce((a, b) => a + b[1], 0) / bl.length]; };
const centres = pick.map(centre);
const cx = (w + e) / 2, cy = (s + n) / 2;
const far = (j) => {
  if (byState) { const r = rank.get(j.key), [x, y] = centres[r]; return r * 1e6 + Math.hypot(j.bx - x, j.by - y); }
  const a = tileBounds(ZBLOCK, j.bx, j.by); return Math.hypot((a.w + a.e) / 2 - cx, (a.s + a.n) / 2 - cy);
};
jobs.sort((p, q) => far(p) - far(q));
const what = byState ? `states ${pick.join(', ')}` : `region ${A.bbox || A.region}`;
lap(`${what}: ${[...blocks.values()].filter((b) => b.want).length} blocks with land, ${jobs.length} to build on ${A.workers} workers; OSM: ${OSM.map((f) => path.basename(f)).join(', ')}`);

// ---------------------------------------------------------------- build
// one build at a time per data folder: two would write the same blocks' files (a border block is in both states)
const LOCK = path.join(P.build, 'build.lock');
if (jobs.length) {
  try { const pid = Number(fs.readFileSync(LOCK, 'utf8')); if (pid && pid !== process.pid) { process.kill(pid, 0); console.error(`a USA build is already running (pid ${pid}; ${LOCK}): wait for it, or stop it first`); process.exit(2); } }
  catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ESRCH') throw e; } // no lock, or its process is gone
  fs.writeFileSync(LOCK, String(process.pid));
  process.on('exit', () => { try { if (fs.readFileSync(LOCK, 'utf8') === String(process.pid)) fs.rmSync(LOCK); } catch { /* gone */ } });
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => process.exit(130));
}
if (jobs.length) {
  const workers = Array.from({ length: Math.min(Number(A.workers), jobs.length) }, () => new Worker(new URL('../japan/lib/build-worker.mjs', import.meta.url)));
  let next = 0, done = 0, failed = 0, lowDisk = false;
  const total = { tiles: 0, coarse: 0, leaves: 0, buildings: 0, labels: 0, bytes: 0, ms: 0 };
  const started = Date.now();
  await Promise.all(workers.map((wk) => new Promise((resolve) => {
    const feed = () => {
      // a full disk would fail half-written blocks: stop handing out work below 12 GB free (run again later)
      const st = fs.statfsSync(P.out), free = st.bavail * st.bsize;
      if (next < jobs.length && free < 12e9) { if (!lowDisk) console.error(`only ${(free / 1e9).toFixed(1)} GB free on the data disk: stopping (${jobs.length - next} blocks left; free space, then run again)`); lowDisk = true; next = jobs.length; failed++; }
      if (next >= jobs.length) { wk.terminate(); resolve(); return; }
      const job = jobs[next++];
      wk.once('message', (r) => {
        done++;
        if (!r.ok) { failed++; console.error(`block ${r.key} failed:\n${r.error}`); }
        else {
          // the block's archive (the tiles stream from the builder's file; then that file goes)
          const out = blockFile(job.bx, job.by);
          fs.mkdirSync(path.dirname(out), { recursive: true });
          if (r.index.length) {
            const b0 = tileBounds(ZBLOCK, job.bx, job.by);
            writePmtiles(out + '.tmp', r.index.map((t) => ({ ...t, file: job.outFile })), { tileType: 0, tileCompression: 2, metadata: { format: 'JPN1', block: job.key }, bounds: [b0.w, b0.s, b0.e, b0.n] });
            fs.renameSync(out + '.tmp', out);
          } else fs.rmSync(out, { force: true });
          fs.rmSync(job.outFile, { force: true });
          fs.writeFileSync(sideFile(job.bx, job.by), JSON.stringify({ stamp: job.stamp, key: job.key, stats: r.stats, index: r.index.map(({ z, x, y }) => [z, x, y]) }));
          for (const k of Object.keys(total)) total[k] += r.stats[k] || 0;
          const el = (Date.now() - started) / 1000;
          lap(`  ${done}/${jobs.length} block ${r.key}: ${r.stats.tiles} tiles${r.stats.leaves ? ` + ${r.stats.leaves} z13 leaves` : ''}, ${r.stats.buildings} buildings, ${(r.stats.bytes / 1e6).toFixed(1)} MB, ${(r.stats.ms / 1000).toFixed(1)} s` + (done < jobs.length ? ` · ≈${((el / done) * (jobs.length - done) / 3600).toFixed(1)} h left` : ''));
        }
        feed();
      });
      wk.postMessage(job);
    };
    feed();
  })));
  if (failed) process.exitCode = 1;
  lap(`${failed ? `${failed} BLOCKS FAILED (see above; run again) · ` : ''}built ${total.tiles} z14 tiles + ${total.leaves} z13 leaves + ${total.coarse} coarse, ${total.buildings} buildings, ${total.labels} names, ${(total.bytes / 1e9).toFixed(2)} GB (${(total.ms / 3600e3).toFixed(2)} CPU-h)`);
}

// ---------------------------------------------------------------- the manifest
const B = readBuilt(), sum = B.sum, lo = B.lo, hi = B.hi;
const built = B.built.map((k) => `${ZBLOCK}/${k}`);
if (!built.length) { console.error('nothing built yet'); process.exit(2); }
const overture = fs.existsSync(path.join(P.overture, 'release.txt')) ? fs.readFileSync(path.join(P.overture, 'release.txt'), 'utf8').trim() : '2026-11-18.0';
const meta = {
  name: 'USA white model', format: 'JPN1', layout: 'blocks', version: VERSION, built: new Date().toISOString(), blocks: built.sort(),
  counts: sum,
  attribution: [
    'Terrain: Mapterhorn (mapterhorn.com/attribution); 3DEP data courtesy of the U.S. Geological Survey; produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved',
    'Map data © OpenStreetMap contributors (ODbL 1.0)',
    `Buildings: Overture Maps Foundation (overturemaps.org), release ${overture}, ODbL: © OpenStreetMap contributors, Microsoft Global ML Building Footprints (ODbL), Esri Community Maps contributors (CC BY 4.0), Google Open Buildings (CC BY 4.0); heights include USGS 3D Elevation Program lidar`,
    'Land: U.S. Census Bureau cartographic boundary files',
  ],
  sources: {
    elevation: `Mapterhorn planet.pmtiles ${MAPTERHORN.version} (${MAPTERHORN.url}), z12`,
    osm: OSM.map((f) => { const j = f.replace(/\.pmtiles$/, '.json'); return fs.existsSync(j) ? JSON.parse(fs.readFileSync(j, 'utf8')) : path.basename(f); }),
    buildings: `Overture Maps buildings ${overture}`,
    land: 'U.S. Census Bureau cb_2023_us_state_500k, one tile of margin',
  },
  bounds: [lo[0], lo[1], hi[0], hi[1]],
  // a partial build is normal: which blocks are done and all sea, and each state's progress (the area map's list)
  empty: B.empty.map((k) => `${ZBLOCK}/${k}`).sort(),
  stale: B.stale.map((k) => `${ZBLOCK}/${k}`).sort(),
  states: stateTable(B, 10).map((t) => [t.code, t.name, t.done, t.total, t.hours, t.box]),
  estimate: { blockSeconds: B.blockSeconds, alaskaBlockSeconds: B.leafSeconds, workers: 10, restBlocks: rest(B, 10).blocks, restHours: +rest(B, 10).hours.toFixed(1) },
};
fs.writeFileSync(path.join(P.out, 'usa.json'), JSON.stringify(meta, null, 1));
lap(`usa.json: ${built.length} blocks, ${sum.tiles} z14 tiles + ${sum.leaves} z13 leaves, ${sum.buildings.toLocaleString()} buildings, ${(sum.bytes / 1e9).toFixed(2)} GB`);
printStatus(B, Number(A.workers));
