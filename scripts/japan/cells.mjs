// Mobile network base stations for all of Japan, for the Japan mode's RAN simulation: every OpenCelliD cell of
// the Japanese networks (MCC 440), reconstructed into masts and antennas with exactly the rules of the Kyoto
// model (scripts/lib/cells-recon.mjs, docs/coverage-simulation.md §2), then cut into z10 blocks.
//
// Source: the OpenCelliD snapshot mirrored as PMTiles on Source Cooperative (June 2024, the one the Kyoto model
// reads), downloaded once to <data>/cells-src/cellid.pmtiles (≈560 MB, resumable) and read locally: only the
// z14 tiles that exist over Japan are visited (≈15 s). Licence of the data: CC BY-SA 4.0; credit «Cell tower
// data from OpenCellID, licensed under CC BY-SA 4.0» (https://docs.opencellid.org/docs/attribution).
//
// Positions are Web Mercator metres from the north-west corner of the world (src/japan/tiles.js: x = mx east,
// z = my south); a projected metre is cos φ true metres, so every distance the reconstruction compares with a
// metre threshold is scaled by k = cos φ (Mercator is conformal: bearings need no correction).
//
//   node scripts/japan/cells.mjs                       all of Japan → <data>/out/cells/ (skipped when up to date)
//   options: --force           run even if the output is up to date (its stamp: this code, the mirror file)
//            --fetch           read the mirror again (else the raw rows cached in <data>/cells-src/japan-raw.json)
//            --region=kinki    only a region (src/japan/tiles.js REGIONS) or --bbox=w,s,e,n, for tests: written
//                              to <data>/out/cells-<region>, which the app does not read
//            --out=<dir>       write somewhere else
//            --keep-copies     also use the tiles' copies of their neighbours' edge cells (as the Kyoto script)
//            --check           also run the brute-force reference (the original loops) and compare: must be
//                              identical (use with a region: the reference is O(n²))
//
// Output (docs/japan-data.md §OpenCelliD):
//   out/cells/index.json           what is there: operators, counts, field names, blocks {'x/y': [sites, sectors]},
//                                  window ['YYYY-MM-DD', 'YYYY-MM-DD'] (the first and last report of the cells used:
//                                  the export holds only cells reported in the 18 months before the snapshot),
//                                  cellsOnMasts { nr } (the 5G cells attached to a mast, per operator; cells.nr
//                                  counts all of them)
//   out/cells/10/<x>/<y>.json      one z10 block: its masts, their antennas, eNodeBs, cell ids, measured centres
// The app reads the folder while this runs (the dev server serves it): only the files whose content changes are
// written, each to a temporary file renamed over the old one: new and changed blocks, then the index, then the
// blocks that are gone are removed.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { PMTiles } from 'pmtiles';
import { VectorTile } from '@mapbox/vector-tile';
import Pbf from 'pbf';
import { DATA, P, UA, args, lap } from './config.mjs';
import { FileSource } from './lib/pmfile.mjs';
import { REGIONS, WORLD, lonToMx, latToMy, mxToLon, myToLat, tileX, tileY } from '../../src/japan/tiles.js';
import { OPS, opOf, reconstruct, nearestSameOperator, serialize, report } from '../lib/cells-recon.mjs';
import { BBOX, toX, toZ, toLon, toLat } from '../lib/geo.mjs';

const MIRROR = 'https://data.source.coop/smartmaps/opencellid/cellid.pmtiles';
const SRC = path.join(DATA, 'cells-src');
const PM = path.join(SRC, 'cellid.pmtiles');
const RAW = path.join(SRC, 'japan-raw.json');
const BOX = [122.5, 20, 154.5, 46]; // everything Japanese: Yonaguni to Minamitorishima, Okinotorishima to Sōya
const ZB = 10; // the blocks of the output: the build unit of the mode (src/japan/tiles.js ZBLOCK)
// raw rows: the Kyoto script's fields, plus own = 0 for a copy of a cell from a neighbouring tile (below)
const FIELDS = ['lon', 'lat', 'radio', 'mcc', 'net', 'tac', 'cell', 'pci', 'samples', 'updated', 'own'];

const A = args({});
const box = A.bbox ? A.bbox.split(',').map(Number) : A.region ? REGIONS[A.region] : null;
if (A.region && !box) throw new Error(`unknown region ${A.region}`);
const OUT = path.resolve(A.out || path.join(P.out, box ? `cells-${A.region || 'bbox'}` : 'cells'));
const plain = !box && !A.out && !A.check && !A.fetch && !A['keep-copies'];

// ---------------------------------------------------------------- 1. the mirror and the raw rows
// into <file>.part (continued after an interruption), renamed once complete
function download() {
  fs.mkdirSync(SRC, { recursive: true });
  const part = `${PM}.part`;
  const head = execFileSync('curl', ['-sfIL', '-A', UA, MIRROR], { encoding: 'utf8' });
  const size = +([...head.matchAll(/content-length:\s*(\d+)/gi)].pop()?.[1] || 0);
  if (!(size && fs.existsSync(part) && fs.statSync(part).size === size)) {
    lap(`downloading ${MIRROR} → ${PM} (${(size / 1e6).toFixed(0)} MB, resumable)`);
    execFileSync('curl', ['-fL', '--retry', '5', '-A', UA, '-C', '-', '-o', part, MIRROR], { stdio: 'inherit' });
  }
  if (size && fs.statSync(part).size !== size) throw new Error(`${part}: ${fs.statSync(part).size} of ${size} bytes; run again to continue`);
  fs.renameSync(part, PM);
}

// every cell of MCC 440/441 in BOX, in the order the Kyoto script reads them (z14 tiles by x, then y; the
// features of a tile in their order), so that the reconstruction meets them in the same order.
// A vector tile also carries copies of the features just outside it (tippecanoe's buffer, ≈2% of the tile),
// so a cell near a tile edge is in two to four tiles: each row records whether it lies in its own tile, and
// only those (one per cell) are used. (The Kyoto script reads the copies too: 771 of its 8,301 rows.)
async function readMirror() {
  const pm = new PMTiles(new FileSource(PM));
  const tx = (lon, z) => Math.floor(((lon + 180) / 360) * 2 ** z);
  const ty = (lat, z) => { const r = (lat * Math.PI) / 180; return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z); };
  const tiles = [];
  async function walk(z, x, y) {
    const t = await pm.getZxy(z, x, y);
    if (!t) return;
    if (z === 14) { tiles.push([x, y, t.data]); return; }
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const X = 2 * x + dx, Y = 2 * y + dy, Z = z + 1;
      if (X < tx(BOX[0], Z) || X > tx(BOX[2], Z) || Y < ty(BOX[3], Z) || Y > ty(BOX[1], Z)) continue;
      await walk(Z, X, Y);
    }
  }
  const z0 = 5;
  for (let x = tx(BOX[0], z0); x <= tx(BOX[2], z0); x++) for (let y = ty(BOX[3], z0); y <= ty(BOX[1], z0); y++) await walk(z0, x, y);
  tiles.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const rows = [];
  for (const [x, y, data] of tiles) {
    const L = new VectorTile(new Pbf(new Uint8Array(data))).layers.a;
    for (let i = 0; L && i < L.length; i++) {
      const f = L.feature(i), c = f.properties;
      if (c.mcc !== 440 && c.mcc !== 441) continue;
      const [lon, lat] = f.toGeoJSON(x, y, 14).geometry.coordinates;
      if (lon < BOX[0] || lon > BOX[2] || lat < BOX[1] || lat > BOX[3]) continue;
      const g = f.loadGeometry()[0][0], own = g.x >= 0 && g.x < L.extent && g.y >= 0 && g.y < L.extent ? 1 : 0;
      rows.push([lon, lat, c.radio, c.mcc, c.net, c.area, c.cell, c.unit, c.samples, c.updated, own]);
    }
  }
  lap(`${tiles.length} z14 tiles read, ${rows.length} rows of MCC 440/441 (${rows.filter((r) => !r[10]).length} copies from neighbouring tiles)`);
  return rows;
}

if (!fs.existsSync(PM)) download();
const pmStat = fs.statSync(PM), pmId = { bytes: pmStat.size, mtime: Math.round(pmStat.mtimeMs) };
// the output's stamp: this script, the reconstruction, the tile maths, and the mirror file
const STAMP = crypto.createHash('sha1').update(['cells.mjs', '../lib/cells-recon.mjs', '../../src/japan/tiles.js'].map((f) => fs.readFileSync(new URL(f, import.meta.url))).join('\n') + JSON.stringify(pmId)).digest('hex').slice(0, 12);
if (plain && !A.force && fs.existsSync(path.join(OUT, 'index.json'))) {
  try {
    if (JSON.parse(fs.readFileSync(path.join(OUT, 'index.json'), 'utf8')).stamp === STAMP) { lap(`${OUT} is up to date (--force to rebuild)`); process.exit(0); }
  } catch { /* rebuild */ }
}

let rows;
const cached = fs.existsSync(RAW) && !A.fetch ? JSON.parse(fs.readFileSync(RAW, 'utf8')) : null;
if (cached && cached.fields.join() === FIELDS.join() && JSON.stringify(cached.pm) === JSON.stringify(pmId)) rows = cached.rows;
else {
  rows = await readMirror();
  fs.writeFileSync(RAW, JSON.stringify({ source: 'OpenCelliD', mirror: MIRROR, pm: pmId, box: BOX, fields: FIELDS, rows }));
}
lap(`${rows.length} raw rows, ${rows.filter((r) => r[10]).length} cells`);

// ---------------------------------------------------------------- 2. the cells, in Mercator metres
// MCC 441 (a second Japanese country code, used by a few networks) is not in the Kyoto operator table: counted only
const keep = (r) => r[10] || A['keep-copies']; // --keep-copies: read like the Kyoto script, for comparisons
const unmapped = new Map();
for (const r of rows) {
  if (!keep(r) || opOf(r[3], r[4]) >= 0) continue;
  const k = `${r[3]}-${r[4]} ${r[2]}`;
  unmapped.set(k, (unmapped.get(k) || 0) + 1);
}
const inBox = (lon, lat, [w, s, e, n]) => lon >= w && lon <= e && lat >= s && lat <= n;
const cells = rows
  .filter((r) => keep(r) && (!box || inBox(r[0], r[1], box)))
  .map(([lon, lat, radio, mcc, net, tac, cell, pci, samples, updated]) => ({ lon, lat, radio, mcc, net, tac, cell, pci, samples, updated }))
  .map((c) => ({ ...c, op: opOf(c.mcc, c.net), x: lonToMx(c.lon), z: latToMy(c.lat) }))
  .filter((c) => c.op >= 0);
lap(`${cells.length} cells of the four operators${box ? ` in ${box}` : ''}; not mapped: ${[...unmapped].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`);

// true metres per Mercator metre at row z: cos φ = 1 / cosh ψ, ψ = 2π (½ − z / WORLD) the isometric latitude
const kMerc = (z) => 1 / Math.cosh(2 * Math.PI * (0.5 - z / WORLD));

// ---------------------------------------------------------------- 3. masts and antennas
let t = Date.now();
const rec = reconstruct(cells, { k: kMerc });
const nn = nearestSameOperator(rec);
const tRecon = (Date.now() - t) / 1000;
lap(`reconstructed in ${tRecon.toFixed(1)} s: ${rec.sites.length} sites, ${rec.dirs.length} antennas`);

const r6 = (v) => Math.round(v * 1e6) / 1e6;
const POS = { pos: (x, z) => [r6(mxToLon(x)), r6(myToLat(z))], cellPos: (c) => [r6(c.lon), r6(c.lat)] };
const s = serialize(rec, POS);
const nnOut = Array.from(nn, (d) => (Number.isFinite(d) ? Math.round(d) : -1));

if (A.check) {
  // the brute-force reference: the original O(n²) loops, which the grids must reproduce exactly
  t = Date.now();
  const ref = reconstruct(cells, { k: kMerc, brute: true });
  const refNn = nearestSameOperator(ref, { brute: true });
  const a = JSON.stringify(s), b = JSON.stringify(serialize(ref, POS));
  const sameNn = nn.length === refNn.length && nn.every((v, i) => Object.is(v, refNn[i]));
  lap(`check against the brute-force loops (${((Date.now() - t) / 1000).toFixed(1)} s): output ${a === b ? 'IDENTICAL' : 'DIFFERENT'} (${a.length} chars), nn ${sameNn ? 'IDENTICAL' : 'DIFFERENT'}`);
  if (a !== b || !sameNn) process.exitCode = 1;
}

// ---------------------------------------------------------------- 4. z10 blocks
// A mast belongs to the block its (rounded) position is in; its antennas, eNodeBs, cell ids and measured
// centres go with it, and every index inside a block file is local to it.
const blocks = new Map();
s.sites.forEach(([lon, lat], i) => {
  const key = `${tileX(lon, ZB)}/${tileY(lat, ZB)}`;
  if (!blocks.has(key)) blocks.set(key, []);
  blocks.get(key).push(i);
});
const obs = [];
for (const o of s.observed) (obs[o[2]] ||= []).push(o);
const keys = [...blocks.keys()].sort((a, b) => { const [ax, ay] = a.split('/').map(Number), [bx, by] = b.split('/').map(Number); return ax - bx || ay - by; });
// a file written only when its content changes, through a temporary file renamed over it (a reader sees the old
// file or the new one, never half of one)
const written = { same: 0, written: 0, removed: 0 };
function put(file, text) {
  try { if (fs.readFileSync(file, 'utf8') === text) { written.same++; return; } } catch { /* new */ }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
  written.written++;
}
const index = {};
let bytes = 0, biggest = [0, ''];
for (const key of keys) {
  const b = { sites: [], sectors: [], siteEnbs: [], sectorCells: [], observed: [] };
  for (const i of blocks.get(key)) {
    const [lon, lat, op, enb, sector0, nsec, tac] = s.sites[i];
    const site = b.sites.length;
    b.sites.push([lon, lat, op, enb, b.sectors.length, nsec, tac, nnOut[i]]);
    b.siteEnbs.push(s.siteEnbs[i]);
    for (let j = sector0; j < sector0 + nsec; j++) {
      const sector = b.sectors.length;
      b.sectors.push([site, ...s.sectors[j].slice(1)]);
      b.sectorCells.push(s.sectorCells[j]);
      for (const o of obs[j] || []) b.observed.push([o[0], o[1], sector]);
    }
  }
  const file = path.join(OUT, String(ZB), `${key}.json`), json = JSON.stringify(b);
  put(file, json);
  bytes += json.length;
  if (json.length > biggest[0]) biggest = [json.length, key];
  index[key] = [b.sites.length, b.sectors.length];
}
// the blocks of an earlier run that have no masts now (and temporary files of an interrupted one): removed once
// the new index is in place (new and changed blocks go first, then the index, then this)
function removeStale() {
  const dir = path.join(OUT, String(ZB)), want = new Set(keys);
  for (const x of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const dx = path.join(dir, x);
    if (!fs.statSync(dx).isDirectory()) continue;
    for (const f of fs.readdirSync(dx)) {
      const m = /^(\d+)\.json$/.exec(f);
      if (m && want.has(`${x}/${m[1]}`)) continue;
      if (!m && !f.endsWith('.tmp')) continue;
      fs.rmSync(path.join(dx, f), { force: true });
      if (m) written.removed++;
    }
    if (!fs.readdirSync(dx).length) fs.rmdirSync(dx);
  }
}
const perOp = (list) => OPS.map((_, i) => list.filter((q) => q.op === i).length);
// the first and last report of the cells used (UTC dates; the last is the snapshot's date)
let tFirst = Infinity, tLast = -Infinity;
for (const c of cells) { if (c.updated < tFirst) tFirst = c.updated; if (c.updated > tLast) tLast = c.updated; }
const day = (t) => new Date(t * 1000).toISOString().slice(0, 10);
// the 5G cells attached to a mast (cells-recon NR_ATTACH): the sum of the antennas' 5G cells, per operator
const iNrField = s.sectorFields.indexOf('nr'), nrOnMasts = OPS.map(() => 0);
for (const t of s.sectors) nrOnMasts[s.sites[t[0]][2]] += t[iNrField];
const meta = {
  version: 1, source: 'OpenCelliD', license: 'CC BY-SA 4.0', url: 'https://opencellid.org', mirror: MIRROR,
  // the credit OpenCelliD asks for (https://docs.opencellid.org/docs/attribution), with the change made
  attribution: 'Cell tower data from OpenCellID, licensed under CC BY-SA 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
  changes: 'masts and antenna directions estimated from the measured cell centres',
  snapshot: s.snapshot, zoom: ZB, stamp: STAMP,
  // the reports' dates: OpenCelliD's export holds only the cells reported in the 18 months before it
  window: cells.length ? [day(tFirst), day(tLast)] : null,
  operators: OPS.map(({ key, name, ja }) => ({ key, name, ja })),
  cells: s.cells,
  // 5G cells within 350 m of a mast of their operator (the ones the antennas carry); cells.nr counts every 5G cell
  cellsOnMasts: { nr: nrOnMasts },
  totals: { sites: perOp(rec.sites), sectors: perOp(rec.dirs.map((d) => d.site)) },
  // masts: [lon, lat, operator, eNodeB, first sector (in the block), sector count, TAC, nearest mast of the operator m (−1 none)]
  siteFields: ['lon', 'lat', 'op', 'enb', 'sector0', 'nsec', 'tac', 'nn'],
  // antennas: [site (in the block), azimuth° (−1 unknown), centre offset m, carriers seen, 5G cells, LTE cells, reports, last seen YYYYMM, sector key]
  sectorFields: s.sectorFields,
  blocks: index,
};
const metaJson = JSON.stringify(meta);
put(path.join(OUT, 'index.json'), metaJson);
removeStale();

// ---------------------------------------------------------------- 5. report
console.log(`${rec.sites.length} sites, ${rec.dirs.length} sectors (snapshot ${s.snapshot}, reports ${meta.window?.join(' … ')}) from ${cells.length} cells (LTE ${s.cells.lte.join('/')}, NR ${s.cells.nr.join('/')} of which on a mast ${nrOnMasts.join('/')}, 2G/3G ${s.cells.legacy.join('/')})`);
const { medianOffset } = report(rec);
console.log(`sector centre to mast (3+ sector sites): median ${Math.round(medianOffset)} m · NR cells attached ${rec.nrUsed} of ${s.cells.nr.reduce((a, b) => a + b, 0)} · observed cells for checks ${s.observed.length}`);
OPS.forEach((o, i) => {
  const d = rec.sites.map((q, j) => (q.op === i ? nnOut[j] : null)).filter((v) => v !== null && v >= 0).sort((a, b) => a - b);
  const q = (f) => d[Math.min(d.length - 1, Math.floor(f * d.length))];
  console.log(`  ${o.key.padEnd(9)} nearest mast of the operator: median ${q(0.5)} m, 90% ${q(0.9)} m, 99% ${q(0.99)} m, max ${d[d.length - 1]} m; none ${rec.sites.filter((x, j) => x.op === i && nnOut[j] < 0).length}`);
});
const mcc441 = [...unmapped].filter(([k]) => k.startsWith('441-')), other440 = [...unmapped].filter(([k]) => k.startsWith('440-'));
console.log(`not mapped (all of the box): MCC 441 ${mcc441.reduce((a, [, v]) => a + v, 0)} cells (${mcc441.map(([k, v]) => `${k} ${v}`).join(', ')}); other MCC 440 networks ${other440.reduce((a, [, v]) => a + v, 0)} (${other440.map(([k, v]) => `${k} ${v}`).join(', ')})`);
console.log(`${OUT}: ${keys.length} z10 blocks, ${(bytes / 1e6).toFixed(1)} MB (largest ${biggest[1]} ${(biggest[0] / 1e6).toFixed(2)} MB), index ${(metaJson.length / 1e3).toFixed(0)} kB · files written ${written.written}, unchanged ${written.same}, blocks removed ${written.removed} · reconstruction ${tRecon.toFixed(1)} s`);

// ---------------------------------------------------------------- 6. against the Kyoto model
// The Kyoto model reconstructs only the cells inside its box (scripts/lib/geo.mjs BBOX), in its own local
// metres, copies included. Four reconstructions of the box, each one change apart:
//   K  public/data/cells.json
//   b  K's cells (.cache/cells/raw.json), in Mercator metres with k = cos φ: the metric only (sphere vs ellipsoid)
//   b2 the box's cells without the copies, alone
//   c  all of Japan, the masts inside the box: + eNodeBs and masts across the box's edge
const KYOTO = 'public/data/cells.json', KYOTO_RAW = '.cache/cells/raw.json';
if (fs.existsSync(KYOTO) && fs.existsSync(KYOTO_RAW) && (!box || (box[0] <= BBOX.w && box[1] <= BBOX.s && box[2] >= BBOX.e && box[3] >= BBOX.n))) {
  const kb = [BBOX.w, BBOX.s, BBOX.e, BBOX.n];
  const kyoto = JSON.parse(fs.readFileSync(KYOTO, 'utf8'));
  const kraw = JSON.parse(fs.readFileSync(KYOTO_RAW, 'utf8')).filter((c) => c.mcc === 440 || c.mcc === 441);
  const here = rows.filter((r) => inBox(r[0], r[1], kb));
  const same = here.length === kraw.length && here.every((r, i) => FIELDS.slice(0, 10).every((f, j) => r[j] === kraw[i][f]));
  const uniq = new Set(kraw.map((c) => `${c.mcc}:${c.net}:${c.tac}:${c.cell}:${c.radio}`)).size;
  console.log(`Kyoto box: ${here.length} rows here (${here.filter((r) => !r[10]).length} copies, ${here.filter((r) => r[10]).length} cells), ${kraw.length} in ${KYOTO_RAW} (${uniq} distinct): ${same ? 'the same rows in the same order' : 'DIFFERENT'}`);
  const toCells = (list) => list.map((c) => ({ ...c, op: opOf(c.mcc, c.net), x: lonToMx(c.lon), z: latToMy(c.lat) })).filter((c) => c.op >= 0);
  const sitesOf = (r, inside) => r.sites.map((q) => ({ lon: mxToLon(q.x), lat: myToLat(q.z), op: q.op, enbs: [...q.enbs] })).filter((q) => !inside || inBox(q.lon, q.lat, kb));
  const K = kyoto.sites.map((q, i) => ({ lon: toLon(q[0]), lat: toLat(q[1]), op: q[2], enbs: kyoto.siteEnbs[i] }));
  const b = sitesOf(reconstruct(toCells(kraw), { k: kMerc }), false);
  const b2 = sitesOf(reconstruct(toCells(here.filter(keep).map((r) => Object.fromEntries(FIELDS.map((f, j) => [f, r[j]])))), { k: kMerc }), false);
  const c = sitesOf(rec, true);
  // distances in the Kyoto model's metres (local, ellipsoidal)
  const d = (p, q) => Math.hypot(toX(p.lon) - toX(q.lon), toZ(p.lat) - toZ(q.lat));
  const missing = (from, to) => from.filter((p) => !to.some((q) => q.op === p.op && d(p, q) <= 50));
  // eNodeBs with LTE cells both inside and outside the box, and masts near the box's edge
  const inK = new Set(), outK = new Set();
  for (const q of cells) if (q.radio === 'LTE') (inBox(q.lon, q.lat, kb) ? inK : outK).add(`${q.op}:${Math.floor(q.cell / 256)}`);
  const straddle = (q) => q.enbs.some((e) => inK.has(`${q.op}:${e}`) && outK.has(`${q.op}:${e}`));
  const edge = (q) => Math.min(toX(q.lon) - toX(BBOX.w), toX(BBOX.e) - toX(q.lon), toZ(q.lat) - toZ(BBOX.n), toZ(BBOX.s) - toZ(q.lat)) < 900;
  const why = (list) => { const n1 = list.filter(straddle).length, n2 = list.filter((q) => !straddle(q) && edge(q)).length; return `${n1} fed by an eNodeB across the box's edge, ${n2} more within 900 m of the edge, ${list.length - n1 - n2} elsewhere`; };
  OPS.forEach((o, i) => console.log(`  ${o.key.padEnd(9)} masts: K ${K.filter((q) => q.op === i).length}, b ${b.filter((q) => q.op === i).length}, b2 ${b2.filter((q) => q.op === i).length}, c ${c.filter((q) => q.op === i).length}`));
  const line = (name, from, to) => { const m = missing(from, to); console.log(`  ${name}: ${(100 - (100 * m.length) / from.length).toFixed(1)}% have a mast of the same operator within 50 m (${m.length} not: ${why(m)})`); };
  line('K in b ', K, b);
  line('b in b2', b, b2);
  line('b2 in c', b2, c);
  line('c in b2', c, b2);
  line('K in c ', K, c);
}
