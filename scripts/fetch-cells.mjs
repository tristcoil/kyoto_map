// Mobile network base stations (携帯電話の基地局) for the model's area, from OpenCelliD, reconstructed into
// physical antenna sites and sectors for the coverage simulation (src/rf/).
//
// What the data is: OpenCelliD is crowd-sourced. Phones report the cells they see with their own GPS
// position; a cell's position is the average of those reports, i.e. the centre of the area the cell serves,
// not its mast. There is no frequency, antenna direction, height or power in it. Japan publishes no open list
// of mast coordinates (the MIC licence database gives only the municipality).
//
// Source: the OpenCelliD snapshot mirrored as PMTiles on Source Cooperative (June 2024), read with HTTP
// range requests: only the ~90 zoom-14 tiles over Kyoto are downloaded. (OpenCelliD's own, newer country
// export needs a free API key; it has the same columns and could replace the mirror.)
//
// Reconstruction: scripts/lib/cells-recon.mjs (shared with the Japan mode, scripts/japan/cells.mjs); the rules
// and the checks behind them are in docs/coverage-simulation.md §2.1.
//
//   node scripts/fetch-cells.mjs [--fetch]   → public/data/cells.json   (cache: .cache/cells/raw.json)
//   --brute: the reconstruction's pairwise searches by the plain O(n²) loops instead of grids (same output)
//
// Licence of the data: CC BY-SA 4.0, © OpenCelliD contributors (credited in the app).

import { PMTiles, FetchSource } from 'pmtiles';
import { VectorTile } from '@mapbox/vector-tile';
import Pbf from 'pbf';
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { BBOX, toX, toZ } from './lib/geo.mjs';
import { OPS, opOf, reconstruct, serialize, report } from './lib/cells-recon.mjs';

const URL = 'https://data.source.coop/smartmaps/opencellid/cellid.pmtiles';
const CACHE = '.cache/cells/raw.json';

// ---------------------------------------------------------------- 1. the cells over Kyoto
// Known: a tile also carries copies of the cells just outside it (tippecanoe's buffer), and they are read too:
// 771 of the 8,301 rows are second copies of cells near a tile edge. Kept as is so that the model's numbers do
// not change; scripts/japan/cells.mjs keeps only the copy inside its own tile.
async function fetchCells() {
  const pm = new PMTiles(new FetchSource(URL));
  const z = 14, n = 2 ** z;
  const tx = (lon) => Math.floor(((lon + 180) / 360) * n);
  const ty = (lat) => { const r = (lat * Math.PI) / 180; return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n); };
  const out = [];
  for (let x = tx(BBOX.w); x <= tx(BBOX.e); x++) {
    for (let y = ty(BBOX.n); y <= ty(BBOX.s); y++) {
      const t = await pm.getZxy(z, x, y);
      if (!t) continue;
      const L = new VectorTile(new Pbf(new Uint8Array(t.data))).layers.a;
      for (let i = 0; L && i < L.length; i++) {
        const f = L.feature(i);
        const [lon, lat] = f.toGeoJSON(x, y, z).geometry.coordinates;
        if (lon < BBOX.w || lon > BBOX.e || lat < BBOX.s || lat > BBOX.n) continue;
        const c = f.properties;
        out.push({ lon, lat, radio: c.radio, mcc: c.mcc, net: c.net, tac: c.area, cell: c.cell, pci: c.unit, samples: c.samples, updated: c.updated });
      }
    }
  }
  return out;
}
let raw;
if (existsSync(CACHE) && !process.argv.includes('--fetch')) raw = JSON.parse(readFileSync(CACHE, 'utf8'));
else {
  raw = await fetchCells();
  mkdirSync('.cache/cells', { recursive: true });
  writeFileSync(CACHE, JSON.stringify(raw));
}
const cells = raw.map((c) => ({ ...c, op: opOf(c.mcc, c.net), x: toX(c.lon), z: toZ(c.lat) })).filter((c) => c.op >= 0);
console.log(`${cells.length} cells`);

// ---------------------------------------------------------------- 2. masts and antennas (k = 1: the model's metres)
const rec = reconstruct(cells, { brute: process.argv.includes('--brute') });

// ---------------------------------------------------------------- write
const s = serialize(rec, { pos: (x, z) => [Math.round(x), Math.round(z)], cellPos: (c) => [Math.round(c.x), Math.round(c.z)] });
const out = {
  version: 2, source: 'OpenCelliD', license: 'CC BY-SA 4.0', url: 'https://opencellid.org',
  snapshot: s.snapshot,
  operators: OPS.map(({ key, name, ja }) => ({ key, name, ja })),
  cells: s.cells,
  // physical sites: [x, z, operator, eNodeB, first sector, sector count, TAC]
  siteFields: ['x', 'z', 'op', 'enb', 'sector0', 'nsec', 'tac'],
  sites: s.sites,
  // sectors: [site, azimuth° (−1 unknown), centre offset m, carriers seen, 5G cells, LTE cells, reports, last seen YYYYMM, sector key]
  sectorFields: s.sectorFields,
  sectors: s.sectors,
  // eNodeBs feeding each site
  siteEnbs: s.siteEnbs,
  // the cell identities (LTE ECI) of each antenna, to match drive-test logs (src/rf/measure.js)
  sectorCells: s.sectorCells,
  // measured cell centres, for checking the simulation: [x, z, sector]
  observed: s.observed,
};
writeFileSync('public/data/cells.json', JSON.stringify(out));
console.log(`${rec.sites.length} sites, ${rec.dirs.length} sectors (snapshot ${out.snapshot})`);
const { medianOffset } = report(rec);
console.log(`sector centre to mast (3+ sector sites): median ${Math.round(medianOffset)} m · NR cells attached ${rec.nrUsed} · observed cells for checks ${out.observed.length}`);
