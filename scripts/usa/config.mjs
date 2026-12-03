// Where the USA mode's data lives, and small helpers shared by the scripts in scripts/usa/ (the same layout as
// the Japan mode's, scripts/japan/config.mjs). Everything goes under one data folder (default .cache/usa in the
// repository, ignored by git and by the Vite watcher; set USA_DATA to put it on a bigger disk):
//
//   src/census/                 US state outlines (Census cartographic boundaries): which tiles are land
//   src/dem/12/<x>/<y>.dem      elevation, Mapterhorn z12 tiles (512 px) converted by dem.py (scripts/usa/fetch-dem.mjs)
//   src/osm/*.osm.pbf, *.poly   OpenStreetMap extracts and their outlines (Geofabrik)
//   src/water-polygons-*.zip    the sea (OSM coastline polygons, osmdata.openstreetmap.de)
//   src/overture/               Overture Maps buildings: the release's files, then one file set per z10 block
//   work/osm-<name>.pmtiles     z14 vector tiles made from the extracts by Planetiler (scripts/usa/osm.mjs)
//   build/<block>.json          what each built block contains, and the inputs it was built from
//   out/blocks/10/<x>/<y>.pmtiles   the built tiles, one archive per 32 km block, served at /usa-data/
//   out/usa.json, overview.*    the mode's manifest, the area map's pyramid and the place index
//   land-z14.bin                the z14 tiles with US land (and a one-tile margin), u16 x, u16 y pairs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const DATA = path.resolve(process.env.USA_DATA || path.join(ROOT, '.cache/usa'));
export const P = {
  census: path.join(DATA, 'src/census'),
  dem: (x, y) => path.join(DATA, 'src/dem/12', String(x), `${y}.dem`),
  demDir: path.join(DATA, 'src/dem'),
  osmDir: path.join(DATA, 'src/osm'),
  water: path.join(DATA, 'src/water-polygons-split-3857.zip'),
  overture: path.join(DATA, 'src/overture'),
  blocksSrc: path.join(DATA, 'src/overture/blocks'),
  work: path.join(DATA, 'work'),
  build: path.join(DATA, 'build'),
  out: path.join(DATA, 'out'),
  blocks: path.join(DATA, 'out/blocks'),
  land: path.join(DATA, 'land-z14.bin'),
  venv: path.join(DATA, 'venv'),
};
for (const d of [P.census, P.demDir, P.osmDir, P.overture, P.work, P.build, P.out, P.blocks]) fs.mkdirSync(d, { recursive: true });

// the elevation archive the data was made from (scripts/usa/fetch-dem.mjs): one version, never mixed
export const MAPTERHORN = { url: 'https://download.mapterhorn.com/planet.pmtiles', version: '0.0.13', md5: '4bf586b043f7619d9a9442b43c163f36' };

// a generic client name, nothing personal
export const UA = 'OfflineMapBuild/1.0 (educational 3D map; offline build script)';

export const t0 = Date.now();
export const lap = (msg) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}`);
export function args(defaults = {}) {
  const a = { ...defaults };
  for (const s of process.argv.slice(2)) {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(s);
    if (m) a[m[1]] = m[2] === undefined ? true : m[2];
  }
  return a;
}

// the land tiles (scripts/usa/coverage.mjs): [[x, y], …] at z14
export function landTiles() {
  if (!fs.existsSync(P.land)) throw new Error(`${P.land} is missing: run node scripts/usa/coverage.mjs first`);
  const b = fs.readFileSync(P.land);
  const out = new Array(b.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = [b.readUInt16LE(i * 4), b.readUInt16LE(i * 4 + 2)];
  return out;
}

// the parts of the country, for building in stages (lon/lat boxes w, s, e, n); 'usa' is everything
export const REGIONS = {
  usa: [-180, -15, 180, 72],
  conus: [-124.9, 24.3, -66.8, 49.5],
  alaska: [-180, 51, -129.9, 71.6],
  'alaska-west': [172, 51, 180, 53.2],
  hawaii: [-178.5, 18.8, -154.7, 28.5],
  'puerto-rico': [-67.4, 17.6, -64.5, 18.6],
  guam: [144.5, 13.1, 146.2, 20.7],
  samoa: [-171.2, -14.7, -168.0, -11.0],
  // test areas
  denver: [-105.35, 39.55, -104.75, 40.1],
  colorado: [-109.06, 36.99, -102.04, 41.0],
  sf: [-122.55, 37.6, -122.2, 37.9],
  nyc: [-74.1, 40.6, -73.85, 40.85],
};
// Alaska's finest level is z13 (a z13 tile at 64° N is as large on the ground as a z14 tile in Japan) except where
// there are buildings; see scripts/usa/build.mjs
export const inAlaska = (lon, lat) => lat > 51 && (lon < -129.9 || lon > 172);
