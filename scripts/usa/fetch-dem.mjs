// Elevation for the USA mode: Mapterhorn's z12 terrain tiles (512 px, lossless WebP, terrarium encoding; USGS
// 3DEP 1/3″ and 1 m lidar in the US, Copernicus GLO-30 where nothing better exists), only the tiles over the land
// the mode builds (<data>/dem-z12.json, scripts/usa/coverage.mjs). Each tile is converted by dem.py into the
// builder's format, <data>/src/dem/12/<x>/<y>.dem. Resumable: tiles already converted are skipped.
//
//   node scripts/usa/fetch-dem.mjs [--parallel=24] [--region=…|--bbox=w,s,e,n]
// Pinned to one version of the planet archive (a new one is checked before anything is mixed into the data).
// Credit: Mapterhorn (https://mapterhorn.com/attribution); 3DEP data courtesy of the U.S. Geological Survey;
// contains Copernicus DEM GLO-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under
// COPERNICUS by the European Union and ESA.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PMTiles, FetchSource } from 'pmtiles';
import { P, UA, args, lap, REGIONS, MAPTERHORN } from './config.mjs';
import { tileBounds } from '../../src/japan/tiles.js';

const A = args({ parallel: 24 });
const list = JSON.parse(fs.readFileSync(path.join(path.dirname(P.land), 'dem-z12.json'), 'utf8'));
const box = A.bbox ? A.bbox.split(',').map(Number) : REGIONS[A.region || 'usa'];
if (!box) throw new Error(`unknown region ${A.region}`);
const [w, s, e, n] = box;
const want = list.filter(([x, y]) => { const b = tileBounds(12, x, y); return b.e > w && b.w < e && b.n > s && b.s < n; });
const WEBP = path.join(P.demDir, 'webp');
const todo = want.filter(([x, y]) => !fs.existsSync(P.dem(x, y)) && !fs.existsSync(path.join(WEBP, `${x}-${y}.webp`)));
lap(`${want.length} elevation tiles in the region, ${todo.length} to download`);

// the archive: the version must be the pinned one (its metadata names it)
class UASource extends FetchSource { constructor(url) { super(url, new Headers({ 'User-Agent': UA })); } }
const pm = new PMTiles(new UASource(MAPTERHORN.url));
const meta = await pm.getMetadata().catch(() => ({}));
const ver = meta?.version || meta?.mapterhorn_version || '';
if (ver && ver !== MAPTERHORN.version) { console.error(`Mapterhorn is at version ${ver}, the data was started with ${MAPTERHORN.version}: check, then update MAPTERHORN in this script`); process.exit(1); }
fs.mkdirSync(WEBP, { recursive: true });
let done = 0, bytes = 0, failed = 0, next = 0;
const t1 = Date.now();
async function worker() {
  while (next < todo.length) {
    const [x, y] = todo[next++];
    for (let attempt = 0; ; attempt++) {
      try {
        const t = await pm.getZxy(12, x, y);
        const f = path.join(WEBP, `${x}-${y}.webp`);
        if (t) { fs.writeFileSync(f + '.tmp', Buffer.from(t.data)); fs.renameSync(f + '.tmp', f); bytes += t.data.byteLength; }
        else fs.writeFileSync(f, ''); // no tile: the sea far out
        break;
      } catch (err) {
        if (attempt >= 5) { failed++; console.error(`  12/${x}/${y}: ${err.message}`); break; }
        await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
      }
    }
    if (++done % 2000 === 0) {
      const el = (Date.now() - t1) / 1000;
      lap(`  ${done}/${todo.length} tiles, ${(bytes / 1e9).toFixed(2)} GB, ${(bytes / 1e6 / el).toFixed(1)} MB/s, ≈${(((todo.length - done) * el) / done / 60).toFixed(0)} min left`);
    }
  }
}
await Promise.all(Array.from({ length: Number(A.parallel) }, worker));
lap(`downloaded ${done - failed} tiles (${(bytes / 1e9).toFixed(2)} GB)${failed ? `, ${failed} FAILED (run again)` : ''}`);
if (failed) process.exitCode = 1;
// convert (all cores): WebP -> .dem, then the WebP goes
execFileSync('python3', ['-I', path.join(path.dirname(fileURLToPath(import.meta.url)), 'dem.py'), WEBP, path.join(P.demDir, '12')], { stdio: 'inherit' });
