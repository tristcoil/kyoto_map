// GSI elevation tiles (国土地理院 標高タイル, dem_png = 基盤地図情報 DEM10B, zoom 14, ≈7.8 m pixels) for the land
// tiles of a region, with one ring of neighbours (the builder smooths across tile edges). Polite and
// resumable: a few requests at a time at a capped rate, retries with back-off, files already on disk are kept.
//
//   node scripts/japan/fetch-dem.mjs --region=kansai        (regions: src/japan/tiles.js REGIONS; default japan)
//   node scripts/japan/fetch-dem.mjs --bbox=135.5,34.8,136.0,35.2 [--rate=6] [--parallel=3]
// All of Japan: 109,506 land tiles, ≈9.5 GB, ≈9 h (GSI answers in ≈1 s: ≈3.4 tiles/s with 4 workers). GSI's terms
// ask clients not to burden the servers (they may block heavy traffic without notice): keep the default rate.
// The same values in ≈20 min: scripts/japan/dem-mirror.mjs (a bulk mirror; see its licence note).
//
// --replace-mirror: the tiles rendered from the bulk mirror (scripts/japan/dem-mirror.mjs, listed in
// src/dem/14-from-mirror.txt) are deleted and downloaded from GSI's server instead: the same values, but tiles
// served by GSI may be republished with a credit, while a product of the mirror needs GSI's approval to publish.
//
// Licence: 地理院タイル (標高タイル) are usable with attribution (国土地理院コンテンツ利用規約, PDL1.0); credit them as
// 「地理院タイル（標高タイル）を加工して作成」.

import fs from 'node:fs';
import path from 'node:path';
import { P, UA, args, sleep, lap, landTiles } from './config.mjs';
import { REGIONS } from '../../src/japan/tiles.js';

const A = args({ region: 'japan', rate: 6, parallel: 3 });
{
  const list = path.join(path.dirname(P.dem(14, 0, 0)), '../../14-from-mirror.txt'); // P.dem is src/dem/<z>/<x>/<y>.png
  if (A['replace-mirror'] && fs.existsSync(list)) {
    const names = [...new Set(fs.readFileSync(list, 'utf8').split('\n').filter(Boolean))];
    for (const k of names) { const [x, y] = k.split(','); fs.rmSync(P.dem(14, +x, +y), { force: true }); }
    fs.rmSync(list);
    console.log(`removed ${names.length} tiles rendered from the mirror; downloading them from GSI`);
  } else if (A['replace-mirror']) console.log(`no ${list}: no tiles rendered from the mirror to replace`);
}
const box = A.bbox ? A.bbox.split(',').map(Number) : REGIONS[A.region];
if (!box) throw new Error(`unknown region ${A.region}`);
const Z = 14;
const land = new Set(landTiles().tiles.map(([x, y]) => `${x},${y}`));
// every land tile of the z10 blocks (32 km) the box touches, plus one ring of neighbours: the builder makes a
// whole block at a time, and its coarse levels need all of the block's land
const want = new Set();
const [w, s, e, n] = box;
const tx = (lon) => Math.floor((lon / 360 + 0.5) * 2 ** Z);
const ty = (lat) => { const r = (lat * Math.PI) / 180; return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** Z); };
const B = 16; // z14 tiles per z10 block side
const bx0 = Math.floor(tx(w) / B), bx1 = Math.floor(tx(e) / B), by0 = Math.floor(ty(n) / B), by1 = Math.floor(ty(s) / B);
for (let y = by0 * B - 1; y <= by1 * B + B; y++) for (let x = bx0 * B - 1; x <= bx1 * B + B; x++) if (land.has(`${x},${y}`)) want.add(`${x},${y}`);
// the Kyoto model's own cache of the same tiles (scripts/fetch-data.mjs) saves a few requests
const KYOTO = path.resolve(P.out, '../../gsi-dem');
for (const k of want) {
  const [x, y] = k.split(',');
  const src = path.join(KYOTO, `${Z}-${x}-${y}.png`), dst = P.dem(Z, x, y);
  if (!fs.existsSync(dst) && fs.existsSync(src) && fs.statSync(src).size > 0) { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(src, dst); }
}
const todo = [...want].map((k) => k.split(',').map(Number)).filter(([x, y]) => !fs.existsSync(P.dem(Z, x, y)));
lap(`region ${A.bbox || A.region}: ${want.size} land tiles, ${want.size - todo.length} on disk, ${todo.length} to download at ≤${A.rate}/s`);

let next = 0, done = 0, bytes = 0, missing = 0, failed = 0, lastLog = Date.now(), pauseUntil = 0;
const recent = []; // completion times of the last tiles: the rate and the time left over a sliding window
const gap = 1000 / Number(A.rate) * Number(A.parallel);
async function get(x, y) {
  const url = `https://cyberjapandata.gsi.go.jp/xyz/dem_png/${Z}/${x}/${y}.png`;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
      if (r.status === 200) return Buffer.from(await r.arrayBuffer());
      if (r.status === 404) return Buffer.alloc(0);
      if (r.status === 403 || r.status === 429) {
        // the server asks us to slow down: every worker pauses (one shared pause), then this tile is retried
        if (Date.now() > pauseUntil) { pauseUntil = Date.now() + 300000; lap(`HTTP ${r.status} for ${x}/${y}: all requests pause for 5 minutes`); }
        await sleep(pauseUntil - Date.now());
        if (attempt === 5) throw new Error(`HTTP ${r.status} after ${attempt + 1} tries`);
        continue;
      }
      throw new Error(`HTTP ${r.status}`);
    } catch (err) {
      const wait = Math.min(60000, 2000 * 2 ** attempt);
      if (attempt === 5) throw err;
      await sleep(wait);
    }
  }
}
async function worker() {
  while (next < todo.length) {
    const [x, y] = todo[next++];
    const t = Date.now();
    try {
      const buf = await get(x, y);
      const file = P.dem(Z, x, y);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file + '.part', buf);
      fs.renameSync(file + '.part', file);
      bytes += buf.length;
      if (!buf.length) missing++;
    } catch (err) { failed++; console.warn(`  ${x}/${y}: ${err.message} (left for the next run)`); }
    done++;
    recent.push(Date.now()); if (recent.length > 300) recent.shift();
    if (Date.now() - lastLog > 30000) {
      lastLog = Date.now();
      const rate = recent.length > 1 ? (recent.length - 1) / Math.max(1e-3, (recent[recent.length - 1] - recent[0]) / 1000) : 0;
      lap(`  ${done}/${todo.length} (${(bytes / 1e6).toFixed(0)} MB, ${rate.toFixed(1)}/s, ${((todo.length - done) / rate / 3600).toFixed(1)} h left)`);
    }
    await sleep(Math.max(0, gap - (Date.now() - t), pauseUntil - Date.now()));
  }
}
await Promise.all(Array.from({ length: Number(A.parallel) }, worker));
lap(`done: ${done} tiles, ${(bytes / 1e6).toFixed(0)} MB, ${missing} without data, ${failed} failed${failed ? ' (run again to retry)' : ''}`);
if (failed) process.exitCode = 1;
