// Which z14 tiles of Japan have land: read from GSI's zoom-9 elevation tiles (≈250 requests). A zoom-9 tile is
// 256 px, so one of its pixels is exactly one zoom-17 tile, and 8 × 8 of them one z14 tile: a z14 tile has land
// when any of its pixels has elevation data (the sea has none). Writes <data>/land-z14.json.
//
//   node scripts/japan/coverage.mjs [--seed=<folder of x_y.png zoom-9 tiles already downloaded>]
// Elevation: 国土地理院 標高タイル (dem_png).

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { P, UA, args, sleep, lap } from './config.mjs';
import { REGIONS, tilesInBox, ZBLOCK } from '../../src/japan/tiles.js';

const A = args();
const Z9 = 9;
const tiles = tilesInBox(REGIONS.japan, Z9);
let fetched = 0, seeded = 0, land9 = 0, failedZ9 = 0;
// download what is missing, a few requests at a time (GSI answers slowly for the sea's empty tiles)
const missing = [];
for (const [x, y] of tiles) {
  const file = P.dem(Z9, x, y);
  if (fs.existsSync(file)) continue;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const seed = A.seed && path.join(A.seed, `${x}_${y}.png`);
  if (seed && fs.existsSync(seed)) { fs.copyFileSync(seed, file); seeded++; } else missing.push([x, y]);
}
let next = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
  while (next < missing.length) {
    const [x, y] = missing[next++];
    // the body is read inside the retry (a dropped connection mid-body is retried, not fatal)
    let body = null;
    for (let a = 0; a < 6 && body === null; a++) {
      try {
        const r = await fetch(`https://cyberjapandata.gsi.go.jp/xyz/dem_png/${Z9}/${x}/${y}.png`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
        if (r.status === 200) body = Buffer.from(await r.arrayBuffer());
        else if (r.status === 404) body = Buffer.alloc(0); // no data: all sea
      } catch { /* retry */ }
      if (body === null) await sleep(2000 * (a + 1));
    }
    if (body === null) { console.warn(`  z9 ${x}/${y}: no answer (run again)`); failedZ9++; continue; }
    const file = P.dem(Z9, x, y);
    fs.writeFileSync(file + '.part', body);
    fs.renameSync(file + '.part', file);
    fetched++;
    if (fetched % 100 === 0) lap(`  ${fetched}/${missing.length} zoom-9 tiles checked`);
    await sleep(100);
  }
}));
const z14 = new Set();
for (const [x, y] of tiles) {
  if (!fs.existsSync(P.dem(Z9, x, y))) continue;
  const buf = fs.readFileSync(P.dem(Z9, x, y));
  if (!buf.length) continue;
  let png;
  try { png = PNG.sync.read(buf); } catch (err) { console.warn(`  ${P.dem(Z9, x, y)}: ${err.message}; deleted, run again`); fs.rmSync(P.dem(Z9, x, y)); failedZ9++; continue; }
  land9++;
  for (let py = 0; py < 256; py++) for (let px = 0; px < 256; px++) {
    const i = (py * 256 + px) * 4;
    const v = png.data[i] * 65536 + png.data[i + 1] * 256 + png.data[i + 2];
    if (v === 8388608 || png.data[i + 3] === 0) continue;
    z14.add(((x * 256 + px) >> 3) * 65536 + ((y * 256 + py) >> 3));
  }
}
if (failedZ9) { console.error(`${failedZ9} zoom-9 tiles missing: run again before relying on the land list`); process.exitCode = 1; }
const list = [...z14].map((k) => [Math.floor(k / 65536), k % 65536]).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
const blocks = new Set(list.map(([x, y]) => `${x >> (14 - ZBLOCK)}/${y >> (14 - ZBLOCK)}`));
fs.writeFileSync(P.land, JSON.stringify({ source: '国土地理院 標高タイル dem_png zoom 9', z: 14, count: list.length, blocks: blocks.size, tiles: list }));
lap(`zoom-9 tiles: ${tiles.length} (${land9} with land; ${fetched} downloaded, ${seeded} seeded); land z14 tiles: ${list.length}, z${ZBLOCK} blocks: ${blocks.size} -> ${P.land}`);
