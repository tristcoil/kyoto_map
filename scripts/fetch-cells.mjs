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
// Reconstruction (each rule below was checked against the data; see docs/coverage-simulation.md):
//  - LTE ECI = eNodeB × 256 + local cell id (LCID). One eNodeB often feeds antennas at several places
//    (remote radio heads, 光張り出し), so an eNodeB is not a mast.
//  - Same antenna direction, different carriers: docomo LCID & 15 (hex digit = sector, high digit = carrier),
//    SoftBank LCID mod 50, au LCID mod 10. Cells sharing that key sit 50-180 m apart; random pairs ~400 m.
//  - Physical sites: Rakuten numbers its sites in triplets (LCID 1-3, 4-6, 7-9, 10-12: scatter falls from
//    1,300 m to 340 m); docomo sectors 0-2 and 3-5 likewise. Other operators: spatial clustering.
//  - A cell's measured centre lies out along its sector's main lobe, so the mast sits inside the triangle of
//    a site's sector centres, and each sector's azimuth is the bearing from the mast to its centre.
//
//   node scripts/fetch-cells.mjs [--fetch]   → public/data/cells.json   (cache: .cache/cells/raw.json)
//
// Licence of the data: CC BY-SA 4.0, © OpenCelliD contributors (credited in the app).

import { PMTiles, FetchSource } from 'pmtiles';
import { VectorTile } from '@mapbox/vector-tile';
import Pbf from 'pbf';
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { BBOX, toX, toZ } from './lib/geo.mjs';

const URL = 'https://data.source.coop/smartmaps/opencellid/cellid.pmtiles';
const CACHE = '.cache/cells/raw.json';
// Japanese networks (MCC 440): MNC → operator
const OPS = [
  { key: 'docomo', name: 'NTT docomo', ja: 'ドコモ', mnc: [10] },
  { key: 'au', name: 'au (KDDI)', ja: 'au', mnc: [5, 50, 51, 52, 53, 54] },
  { key: 'softbank', name: 'SoftBank', ja: 'ソフトバンク', mnc: [20, 0] },
  { key: 'rakuten', name: 'Rakuten Mobile', ja: '楽天モバイル', mnc: [11] },
];
const opOf = (mcc, net) => (mcc === 440 ? OPS.findIndex((o) => o.mnc.includes(net)) : -1);
// per operator: which LCIDs share an antenna direction (sector), which carrier layer a cell is, which site
const SECTOR = [(l) => l & 15, (l) => l % 10, (l) => l % 50, (l) => l];
const LAYER = [(l) => l >> 4, (l) => Math.floor(l / 10), (l) => Math.floor(l / 50), () => 0];
const SITE_HINT = [(l) => Math.floor((l & 15) / 3), null, null, (l) => Math.floor((l - 1) / 3)];

// ---------------------------------------------------------------- 1. the cells over Kyoto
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

// ---------------------------------------------------------------- 2. sectors: one antenna direction at one place
const W = (c) => Math.sqrt(Math.max(1, c.samples)); // a cell seen often is better placed, but not 100× better
const centre = (list) => {
  let x = 0, z = 0, w = 0;
  for (const c of list) { const k = W(c); x += c.x * k; z += c.z * k; w += k; }
  return [x / w, z / w];
};
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
// split a list of points into spatial clusters (single linkage within r metres)
function clusters(items, pos, r) {
  const out = [], seen = new Set();
  for (const it of items) {
    if (seen.has(it)) continue;
    const g = [it]; seen.add(it);
    for (let i = 0; i < g.length; i++) for (const o of items) if (!seen.has(o) && dist(pos(g[i]), pos(o)) < r) { seen.add(o); g.push(o); }
    out.push(g);
  }
  return out;
}

const lte = cells.filter((c) => c.radio === 'LTE');
const byEnb = new Map();
for (const c of lte) {
  const k = `${c.op}:${Math.floor(c.cell / 256)}`;
  if (!byEnb.has(k)) byEnb.set(k, []);
  byEnb.get(k).push(c);
}
const sectors = []; // { op, enb, key, hint, cells, x, z, layers:Set, samples, updated, nr }
for (const [k, list] of byEnb) {
  const op = +k.split(':')[0], enb = +k.split(':')[1];
  const byKey = new Map();
  for (const c of list) {
    const l = c.cell % 256, key = SECTOR[op](l);
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(c);
  }
  for (const [key, members] of byKey) {
    // the same key at two places (a numbering clash in a distributed eNodeB): keep them apart
    for (const g of clusters(members, (c) => [c.x, c.z], 450)) {
      const [x, z] = centre(g);
      const l0 = g[0].cell % 256;
      sectors.push({
        op, enb, key, hint: SITE_HINT[op] ? SITE_HINT[op](l0) : null, cells: g, x, z,
        layers: new Set(g.map((c) => LAYER[op](c.cell % 256))), samples: g.reduce((s, c) => s + c.samples, 0),
        updated: Math.max(...g.map((c) => c.updated)), nr: 0,
      });
    }
  }
}

// ---------------------------------------------------------------- 3. sites: the masts
// Within an eNodeB, sectors are grouped by the operator's site numbering where the data confirms it (docomo,
// Rakuten), else by distance; a group spread over more than ~900 m is split again.
const sites = [];
const groupsByEnb = new Map();
for (const s of sectors) {
  const k = `${s.op}:${s.enb}`;
  if (!groupsByEnb.has(k)) groupsByEnb.set(k, []);
  groupsByEnb.get(k).push(s);
}
const MERGE = 420; // metres between sector centres of one mast (cell centres ring the mast at ~100-300 m)
for (const list of groupsByEnb.values()) {
  let groups;
  if (list[0].hint !== null) {
    const byHint = new Map();
    for (const s of list) { if (!byHint.has(s.hint)) byHint.set(s.hint, []); byHint.get(s.hint).push(s); }
    groups = [...byHint.values()].flatMap((g) => clusters(g, (s) => [s.x, s.z], 900));
  } else {
    // greedy average-linkage merging; two sectors with the same key are never one mast
    groups = list.map((s) => [s]);
    for (;;) {
      let best = null, bd = MERGE;
      for (let i = 0; i < groups.length; i++) {
        for (let j = i + 1; j < groups.length; j++) {
          const a = groups[i], b = groups[j];
          if (a.length + b.length > 6 || a.some((s) => b.some((t) => t.key === s.key))) continue;
          const d = dist(centre(a.flatMap((s) => s.cells)), centre(b.flatMap((s) => s.cells)));
          if (d < bd) { bd = d; best = [i, j]; }
        }
      }
      if (!best) break;
      groups[best[0]] = groups[best[0]].concat(groups[best[1]]);
      groups.splice(best[1], 1);
    }
  }
  for (const g of groups) sites.push({ op: g[0].op, enb: g[0].enb, enbs: new Set([g[0].enb]), sectors: g, tac: g[0].cells[0].tac });
}

// ---------------------------------------------------------------- 3b. one mast, several eNodeBs
// Operators often run a separate eNodeB per band on the same mast, so per-eNodeB sites are fragments:
// masts within 120 m merge, and a lone sector within 300 m of a mast joins it when it lines up with one of
// the mast's directions (another band's antenna) or fills a gap between them.
const mastOf = (site) => {
  // directions first (sectors of similar bearing are one antenna), then the mast at the mean of their centres
  const ss = site.sectors;
  if (ss.length === 1) return [ss[0].x, ss[0].z];
  let x = ss.reduce((a, t) => a + t.x, 0) / ss.length, z = ss.reduce((a, t) => a + t.z, 0) / ss.length;
  return [x, z];
};
const bearing = (from, to) => ((Math.atan2(to[0] - from[0], -(to[1] - from[1])) * 180) / Math.PI + 360) % 360;
const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
for (let op = 0; op < OPS.length; op++) {
  let list = sites.filter((s) => s.op === op);
  // a. co-located masts (union-find over the mast positions)
  const multi = list.filter((s) => s.sectors.length >= 2);
  const pos = multi.map(mastOf), parent = multi.map((_, i) => i);
  const root = (i) => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  for (let i = 0; i < multi.length; i++) for (let j = i + 1; j < multi.length; j++) if (dist(pos[i], pos[j]) < 120) parent[root(j)] = root(i);
  multi.forEach((m, i) => {
    const r = root(i);
    if (r === i) return;
    multi[r].sectors.push(...m.sectors); m.enbs.forEach((e) => multi[r].enbs.add(e)); m.dead = true;
  });
  list = list.filter((s) => !s.dead);
  // b. lone sectors joining a mast
  const masts = list.filter((s) => s.sectors.length >= 2);
  for (const lone of list.filter((s) => s.sectors.length === 1)) {
    const t = lone.sectors[0];
    let best = null, bd = 300;
    for (const m of masts) {
      const M = mastOf(m), d = dist(M, [t.x, t.z]);
      if (d >= bd || d < 20) continue;
      const b = bearing(M, [t.x, t.z]);
      const az = m.sectors.map((u) => bearing(M, [u.x, u.z]));
      const near = Math.min(...az.map((a) => angDiff(a, b)));
      if (near < 40 || (near > 60 && az.length < 4)) { bd = d; best = m; }
    }
    if (best) { best.sectors.push(t); best.enbs.add(lone.enb); lone.dead = true; }
  }
}
for (let i = sites.length - 1; i >= 0; i--) if (sites[i].dead) sites.splice(i, 1);
// directions: a site's sectors grouped by bearing from the mast (within 35°); azimuth = bearing of the group
for (const site of sites) {
  let [x, z] = mastOf(site);
  // refine the mast once with the direction centres, so a direction seen on several bands is not over-weighted
  const dirs = [];
  for (const t of site.sectors) {
    const b = bearing([x, z], [t.x, t.z]);
    const d = dirs.find((q) => angDiff(q.b, b) < 35);
    if (d) d.members.push(t); else dirs.push({ b, members: [t] });
  }
  if (dirs.length > 1) {
    const cs = dirs.map((d) => [d.members.reduce((a, t) => a + t.x, 0) / d.members.length, d.members.reduce((a, t) => a + t.z, 0) / d.members.length]);
    x = cs.reduce((a, c) => a + c[0], 0) / cs.length; z = cs.reduce((a, c) => a + c[1], 0) / cs.length;
  }
  site.x = x; site.z = z;
  for (const t of site.sectors) {
    t.site = site;
    t.offset = Math.hypot(t.x - x, t.z - z);
    t.az = site.sectors.length > 1 && t.offset > 25 ? bearing([x, z], [t.x, t.z]) : -1;
  }
  // a direction = one antenna: its members are carriers (bands) of that antenna
  site.dirs = [];
  for (const t of site.sectors.slice().sort((a, b) => b.samples - a.samples)) {
    const d = t.az >= 0 ? site.dirs.find((q) => angDiff(q.az, t.az) < 35) : null;
    if (d) { d.members.push(t); t.dir = d; } else { const nd = { az: t.az, members: [t] }; site.dirs.push(nd); t.dir = nd; }
  }
  for (const d of site.dirs) {
    // the antenna's direction: the circular mean of its members, weighted by reports
    let sx = 0, sz = 0;
    for (const t of d.members) { if (t.az < 0) continue; const a = (t.az * Math.PI) / 180, w = Math.sqrt(t.samples); sx += Math.sin(a) * w; sz += Math.cos(a) * w; }
    d.az = d.az < 0 ? -1 : ((Math.atan2(sx, sz) * 180) / Math.PI + 360) % 360;
  }
}

// ---------------------------------------------------------------- 4. 5G: NR cells join the nearest sector of their operator
let nrUsed = 0;
for (const c of cells.filter((q) => q.radio === 'NR')) {
  let best = null, bd = 350;
  for (const t of sectors) { if (t.op !== c.op) continue; const d = Math.hypot(t.x - c.x, t.z - c.z); if (d < bd) { bd = d; best = t; } }
  if (best) { best.nr++; nrUsed++; }
}

// ---------------------------------------------------------------- write
const ym = (t) => { const d = new Date(t * 1000); return d.getUTCFullYear() * 100 + d.getUTCMonth() + 1; };
const count = (f) => OPS.map((_, i) => cells.filter((c) => c.op === i && f(c)).length);
sites.forEach((s, i) => { s.i = i; });
// what is written per site: its directions (antennas); cells keep a link to the antenna they belong to
const dirList = sites.flatMap((s) => s.dirs);
dirList.forEach((d, i) => { d.i = i; });
const sectorList = dirList.map((d) => ({
  site: d.members[0].site, az: d.az, offset: d.members.reduce((a, t) => a + t.offset, 0) / d.members.length,
  layers: { size: d.members.reduce((a, t) => a + t.layers.size, 0) }, nr: d.members.reduce((a, t) => a + t.nr, 0),
  cells: d.members.flatMap((t) => t.cells), samples: d.members.reduce((a, t) => a + t.samples, 0),
  updated: Math.max(...d.members.map((t) => t.updated)), key: d.members[0].key, i: d.i,
}));
const out = {
  version: 2, source: 'OpenCelliD', license: 'CC BY-SA 4.0', url: 'https://opencellid.org',
  snapshot: new Date(Math.max(...cells.map((c) => c.updated)) * 1000).toISOString().slice(0, 10),
  operators: OPS.map(({ key, name, ja }) => ({ key, name, ja })),
  cells: { lte: count((c) => c.radio === 'LTE'), nr: count((c) => c.radio === 'NR'), legacy: count((c) => c.radio !== 'LTE' && c.radio !== 'NR') },
  // physical sites: [x, z, operator, eNodeB, first sector, sector count, TAC]
  siteFields: ['x', 'z', 'op', 'enb', 'sector0', 'nsec', 'tac'],
  sites: sites.map((s) => [Math.round(s.x), Math.round(s.z), s.op, s.enb, s.dirs[0].i, s.dirs.length, s.tac]),
  // sectors: [site, azimuth° (−1 unknown), centre offset m, carriers seen, 5G cells, LTE cells, reports, last seen YYYYMM, sector key]
  sectorFields: ['site', 'az', 'offset', 'layers', 'nr', 'cells', 'samples', 'updated', 'key'],
  sectors: sectorList.map((t) => [t.site.i, t.az < 0 ? -1 : Math.round(t.az), Math.round(t.offset), t.layers.size, t.nr, t.cells.length, t.samples, ym(t.updated), t.key]),
  // eNodeBs feeding each site
  siteEnbs: sites.map((s) => [...s.enbs]),
  // the cell identities (LTE ECI) of each antenna, to match drive-test logs (src/rf/measure.js)
  sectorCells: sectorList.map((t) => t.cells.map((c) => c.cell)),
  // measured cell centres, for checking the simulation: [x, z, sector]
  observed: sectorList.flatMap((t) => t.cells.filter((c) => c.samples >= 3).map((c) => [Math.round(c.x), Math.round(c.z), t.i])),
};
writeFileSync('public/data/cells.json', JSON.stringify(out));
const nsec = OPS.map((_, i) => sites.filter((s) => s.op === i));
console.log(`${sites.length} sites, ${sectorList.length} sectors (snapshot ${out.snapshot})`);
OPS.forEach((o, i) => {
  const ss = nsec[i], secs = ss.flatMap((s) => s.dirs);
  const hist = [1, 2, 3, 4, 5, 6].map((k) => ss.filter((s) => s.dirs.length === k).length).join('/');
  console.log(`  ${o.key.padEnd(9)} ${ss.length} sites, ${secs.length} antenna directions (sites with 1/2/3/4/5/6: ${hist}), azimuth known for ${Math.round((100 * secs.filter((t) => t.az >= 0).length) / secs.length)}%, multi-eNodeB sites ${ss.filter((s) => s.enbs.size > 1).length}`);
});
const offs = sectorList.filter((t) => t.site.dirs.length >= 3).map((t) => t.offset).sort((a, b) => a - b);
console.log(`sector centre to mast (3+ sector sites): median ${Math.round(offs[offs.length >> 1])} m · NR cells attached ${nrUsed} · observed cells for checks ${out.observed.length}`);
