// Where the Japan mode's data lives, and small helpers shared by the scripts in scripts/japan/.
//
// Everything goes under one data folder (default .cache/japan in the repository, ignored by git and by the Vite
// watcher; set JAPAN_DATA to put it elsewhere, e.g. on a bigger disk):
//
//   src/dem/<z>/<x>/<y>.png    GSI elevation tiles (標高タイル, DEM10B, dem_png), as downloaded; empty file = sea
//   src/osm/*.osm.pbf          OpenStreetMap extracts (Geofabrik)
//   work/osm-<name>.pmtiles    z14 vector tiles made from an extract by Planetiler (scripts/japan/osm.mjs)
//   build/<z10 block>.bin      built tiles, one file per 32 km block (resumable; scripts/japan/build.mjs)
//   out/japan.pmtiles          every built tile in one archive, served to the browser at /japan-data/
//   out/overview.*             the area picker's map of Japan and its place list (scripts/japan/overview.mjs)
//   land-z14.json              the z14 tiles that have land (scripts/japan/coverage.mjs)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const DATA = path.resolve(process.env.JAPAN_DATA || path.join(ROOT, '.cache/japan'));
export const P = {
  dem: (z, x, y) => path.join(DATA, 'src/dem', String(z), String(x), `${y}.png`),
  osmDir: path.join(DATA, 'src/osm'),
  work: path.join(DATA, 'work'),
  build: path.join(DATA, 'build'),
  out: path.join(DATA, 'out'),
  land: path.join(DATA, 'land-z14.json'),
};
for (const d of [P.osmDir, P.work, P.build, P.out]) fs.mkdirSync(d, { recursive: true });

// a generic client name, nothing personal
export const UA = 'KyotoModel-Japan/1.0 (educational 3D map; offline build script)';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const t0 = Date.now();
export const lap = (msg) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}`);

// --name=value and --flag arguments
export function args(defaults = {}) {
  const a = { ...defaults };
  for (const s of process.argv.slice(2)) {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(s);
    if (m) a[m[1]] = m[2] === undefined ? true : m[2];
  }
  return a;
}

// GSI elevation PNG -> Float32 metres (NaN = no data). x = R·2^16 + G·2^8 + B; h = 0.01·x (x < 2^23),
// 0.01·(x − 2^24) (x > 2^23); x = 2^23 is "no data" (the sea).
export function decodeGsi(png) {
  const out = new Float32Array(256 * 256);
  const d = png.data;
  for (let i = 0; i < 65536; i++) {
    const x = d[i * 4] * 65536 + d[i * 4 + 1] * 256 + d[i * 4 + 2];
    out[i] = x === 8388608 || d[i * 4 + 3] === 0 ? NaN : x < 8388608 ? x * 0.01 : (x - 16777216) * 0.01;
  }
  return out;
}

export function landTiles() {
  if (!fs.existsSync(P.land)) throw new Error(`${P.land} is missing: run node scripts/japan/coverage.mjs first`);
  return JSON.parse(fs.readFileSync(P.land, 'utf8'));
}
