// PLATEAU (MLIT's 3D city models) building footprints and surveyed heights for the Japan mode, for every
// municipality with open PLATEAU data (≈305), read straight from each city's CityGML archive: only the zip's
// central directory and its building files (udx/bldg/*.gml) are fetched, with HTTP range requests (≈18 GB in
// all, of ≈1.5 TB of archives). Parsed in worker threads into compact files per 1 km mesh (JIS 3rd mesh):
//
//   <data>/src/plateau/<mesh>/<city code>.bin   gzip; per building: f32 height (m), u8 storeys, u16 use code,
//                                               u16 points, then points as i32 (lon − mesh west)·1e7,
//                                               i32 (lat − mesh south)·1e7 (the footprint ring)
//   <data>/src/plateau/index.json               what was read: city, edition, archive, meshes, buildings
//
//   node scripts/japan/plateau.mjs [--city=26100,27100] [--region=kansai | --bbox=w,s,e,n] [--workers=8]
// Resumable: finished cities are skipped. The catalogue: G空間情報センター dataset "3D都市モデル（Project PLATEAU）
// ポータルサイト" (mlit_plateau_3d_<year>.json). Licence: PDL1.0 (CC BY 4.0 compatible; ODbL also allowed);
// credit 「3D都市モデル（Project PLATEAU）」（国土交通省）を加工して作成.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import zlib, { inflateRawSync, gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const CATALOGUE = 'https://www.geospatial.jp/ckan/api/3/action/package_show?id=eb3f1d15-e495-4f78-8eba-0da82c0d081f';
const UA = 'KyotoModel-Japan/1.0 (educational 3D map; offline build script)';

// JIS X 0410 3rd mesh (8 digits) -> south-west corner and size in degrees
export function meshBox(code) {
  const p = +code.slice(0, 2), q = +code.slice(2, 4);
  if (code.length === 4) return { s: p / 1.5, w: q + 100, n: p / 1.5 + 2 / 3, e: q + 101 };
  const t = +code[4], u = +code[5];
  if (code.length === 6) { const s = p / 1.5 + t / 12, w = q + 100 + u / 8; return { s, w, n: s + 1 / 12, e: w + 1 / 8 }; }
  const v = +code[6], x = +code[7];
  const s = p / 1.5 + t / 12 + v / 120, w = q + 100 + u / 8 + x / 80;
  return { s, w, n: s + 1 / 120, e: w + 1 / 80 };
}

// ---------------------------------------------------------------- worker: inflate, parse, write one mesh file
function parseBuildings(text) {
  const out = [];
  for (let i = text.indexOf('<bldg:Building '); i >= 0; i = text.indexOf('<bldg:Building ', i + 1)) {
    const j = text.indexOf('</bldg:Building>', i);
    if (j < 0) break;
    const seg = text.slice(i, j);
    const num = (re) => { const m = re.exec(seg); return m ? parseFloat(m[1]) : NaN; };
    let h = num(/<bldg:measuredHeight[^>]*>([-\d.]+)</);
    const storeys = num(/<bldg:storeysAboveGround>(\d+)</);
    const use = num(/<bldg:usage[^>]*>(\d+)</);
    // footprint: the LOD0 roof edge or footprint, else the first polygon of the LOD1 solid
    let k0 = seg.indexOf('<bldg:lod0RoofEdge'), k1 = seg.indexOf('</bldg:lod0RoofEdge>');
    if (k0 < 0) { k0 = seg.indexOf('<bldg:lod0FootPrint'); k1 = seg.indexOf('</bldg:lod0FootPrint>'); }
    const fp = k0 >= 0 ? seg.slice(k0, k1) : seg.slice(0, seg.indexOf('</gml:posList>') + 15);
    const m = /<gml:posList[^>]*>([^<]+)<\/gml:posList>/.exec(fp);
    if (!m) continue;
    const v = m[1].trim().split(/\s+/).map(Number); // lat lon h (EPSG:6697)
    const ring = [];
    for (let k = 0; k + 2 < v.length; k += 3) ring.push(v[k + 1], v[k]);
    if (ring.length < 6) continue;
    if (!(h > 0)) {
      const k = seg.indexOf('<bldg:lod1Solid');
      if (k >= 0) {
        const zs = [...seg.slice(k).matchAll(/<gml:posList[^>]*>([^<]+)<\/gml:posList>/g)].flatMap((q) => q[1].trim().split(/\s+/).filter((_, n) => n % 3 === 2).map(Number));
        if (zs.length) h = Math.max(...zs) - Math.min(...zs);
      }
    }
    if (!(h > 0) && storeys > 0) h = storeys * 3.2;
    out.push([h > 0 ? h : 0, storeys > 0 ? Math.min(255, storeys) : 0, use > 0 ? use : 0, ring]);
  }
  return out;
}
function encode(recs, box) {
  let size = 0;
  for (const r of recs) size += 9 + r[3].length * 4;
  const b = Buffer.alloc(size);
  let o = 0;
  for (const [h, st, use, ring] of recs) {
    b.writeFloatLE(h, o); b.writeUInt8(st, o + 4); b.writeUInt16LE(Math.min(65535, use), o + 5);
    const n = Math.min(65535, ring.length / 2);
    b.writeUInt16LE(n, o + 7); o += 9;
    for (let k = 0; k < n; k++) { b.writeInt32LE(Math.round((ring[2 * k] - box.w) * 1e7), o); b.writeInt32LE(Math.round((ring[2 * k + 1] - box.s) * 1e7), o + 4); o += 8; }
  }
  return gzipSync(b.subarray(0, o), { level: 6 });
}
if (!isMainThread) {
  parentPort.on('message', ({ id, parts, mesh, city, outFile }) => {
    try {
      // a cell can come as several files holding different buildings (e.g. Shizuoka's FY2023 _op / _aac_op)
      const recs = [];
      for (const { data, method } of parts) {
        const raw = method === 8 ? inflateRawSync(Buffer.from(data)) : Buffer.from(data);
        for (const r of parseBuildings(raw.toString('utf8'))) recs.push(r);
      }
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile + '.part', encode(recs, meshBox(mesh)));
      fs.renameSync(outFile + '.part', outFile);
      parentPort.postMessage({ id, ok: true, n: recs.length, withHeight: recs.filter((r) => r[0] > 0).length });
    } catch (err) { parentPort.postMessage({ id, ok: false, error: String(err.stack || err), mesh, city }); }
  });
}

// the records of a cell file already on disk: [buildings, with a height]
function countFile(file) {
  const b = zlib.gunzipSync(fs.readFileSync(file));
  let n = 0, h = 0;
  for (let o = 0; o + 9 <= b.length; n++) { if (b.readFloatLE(o) > 0) h++; o += 9 + b.readUInt16LE(o + 7) * 8; }
  return [n, h];
}

// ---------------------------------------------------------------- main
async function main() {
  const { P, args, lap } = await import('./config.mjs');
  const { REGIONS } = await import('../../src/japan/tiles.js');
  const A = args({ workers: Math.max(2, Math.min(8, os.cpus().length - 4)) });
  const OUT = path.join(path.dirname(P.osmDir), 'plateau');
  fs.mkdirSync(OUT, { recursive: true });
  const indexFile = path.join(OUT, 'index.json');
  const index = fs.existsSync(indexFile) ? JSON.parse(fs.readFileSync(indexFile, 'utf8')) : { cities: {} };

  const get = async (url, headers = {}, tries = 6) => {
    for (let a = 0; ; a++) {
      try {
        const r = await fetch(url, { headers: { 'User-Agent': UA, ...headers }, signal: AbortSignal.timeout(300000) });
        if (r.ok) return r;
        if (r.status < 500 && r.status !== 429) throw Object.assign(new Error(`HTTP ${r.status} ${url}`), { fatal: true });
        throw new Error(`HTTP ${r.status}`);
      } catch (err) {
        if (err.fatal || a >= tries) throw err;
        await new Promise((res) => setTimeout(res, Math.min(120000, 3000 * 2 ** a)));
      }
    }
  };
  const range = async (url, a, b) => {
    const r = await get(url, { Range: `bytes=${a}-${b}` });
    if (r.status !== 206) throw new Error(`no range support: ${url}`);
    return Buffer.from(await r.arrayBuffer());
  };

  // the catalogue: every municipality's latest archive that has buildings
  const pkg = await (await get(CATALOGUE)).json();
  const years = pkg.result.resources.filter((r) => /mlit_plateau_3d_\d{4}\.json$/.test(r.url));
  const latest = new Map();
  for (const res of years) {
    const list = (await (await get(res.url)).json()).data_update || [];
    for (const d of list) {
      const md = d.metadata || {}, url = md['PLT:url'];
      if (!url || !md['PLT:name']?.bldg) continue;
      const m = /\/(\d{5})_[^/]*?_(\d{4})_citygml_(\d+)_op\.zip$/.exec(url);
      if (!m) continue;
      const [, code, year, rev] = m;
      const key = +year * 100 + +rev;
      const prev = latest.get(code);
      if (!prev || key > prev.key) latest.set(code, { code, url, year: +year, rev: +rev, key, name: md['PLT:city'], lat: md['DPF:latitude'], lon: md['DPF:longitude'] });
    }
  }
  let cities = [...latest.values()].sort((a, b) => a.code.localeCompare(b.code));
  lap(`catalogue: ${cities.length} municipalities with buildings (${years.length} yearly lists)`);
  if (A.city) { const want = new Set(String(A.city).split(',')); cities = cities.filter((c) => want.has(c.code)); }
  if (A.region && !REGIONS[A.region]) throw new Error(`unknown region ${A.region} (src/japan/tiles.js REGIONS), or use --bbox=w,s,e,n`);
  const box = A.bbox ? A.bbox.split(',').map(Number) : A.region ? REGIONS[A.region] : null;
  const FORMAT = 2; // 2: the files of a cell are merged; cities read before are checked once and redone if needed
  // a region: only cities whose catalogue point is within half a degree of it (their meshes are checked below)
  if (box) cities = cities.filter((c) => !(c.lon < box[0] - 0.5 || c.lon > box[2] + 0.5 || c.lat < box[1] - 0.5 || c.lat > box[3] + 0.5));

  // ZIP central directory (ZIP64 aware) -> building GML entries
  async function directory(url) {
    const size = Number((await get(url, { Range: 'bytes=0-0' })).headers.get('content-range').split('/')[1]);
    const tail = await range(url, Math.max(0, size - 65600), size - 1);
    const e = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    let cdSize = tail.readUInt32LE(e + 12), cdOff = tail.readUInt32LE(e + 16);
    if (cdOff === 0xffffffff || cdSize === 0xffffffff || tail.readUInt16LE(e + 10) === 0xffff) {
      const l = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x06, 0x07]), e);
      const z64off = Number(tail.readBigUInt64LE(l + 8));
      const z64 = await range(url, z64off, z64off + 55);
      cdSize = Number(z64.readBigUInt64LE(40)); cdOff = Number(z64.readBigUInt64LE(48));
    }
    const cd = await range(url, cdOff, cdOff + cdSize - 1);
    const out = [];
    for (let p = 0; p + 46 <= cd.length && cd.readUInt32LE(p) === 0x02014b50;) {
      const method = cd.readUInt16LE(p + 10);
      let csize = cd.readUInt32LE(p + 20), usize = cd.readUInt32LE(p + 24), off = cd.readUInt32LE(p + 42);
      const nlen = cd.readUInt16LE(p + 28), xlen = cd.readUInt16LE(p + 30), clen = cd.readUInt16LE(p + 32);
      const name = cd.toString('utf8', p + 46, p + 46 + nlen);
      for (let x = p + 46 + nlen; x < p + 46 + nlen + xlen;) {
        const id = cd.readUInt16LE(x), sz = cd.readUInt16LE(x + 2);
        if (id === 1) {
          let q = x + 4;
          if (usize === 0xffffffff) { usize = Number(cd.readBigUInt64LE(q)); q += 8; }
          if (csize === 0xffffffff) { csize = Number(cd.readBigUInt64LE(q)); q += 8; }
          if (off === 0xffffffff) off = Number(cd.readBigUInt64LE(q));
        }
        x += 4 + sz;
      }
      const m = /udx\/bldg\/(?:[^/]*\/)?(\d{6,8})_bldg_[^/]*\.gml$/.exec(name);
      if (m) out.push({ name, mesh: m[1], method, csize, usize, off });
      p += 46 + nlen + xlen + clen;
    }
    return out;
  }

  // the worker pool
  const N = Number(A.workers);
  const workers = Array.from({ length: N }, () => new Worker(fileURLToPath(import.meta.url)));
  const waiting = new Map();
  let nextId = 1;
  for (const w of workers) { w.busy = 0; w.on('message', (r) => { w.busy--; const cb = waiting.get(r.id); waiting.delete(r.id); cb(r); }); }
  const parse = (job, transfer) => new Promise((resolve) => {
    const w = workers.reduce((a, b) => (b.busy < a.busy ? b : a));
    w.busy++;
    const id = nextId++;
    waiting.set(id, resolve);
    w.postMessage({ id, ...job }, transfer);
  });

  let total = 0, bytes = 0, failedCities = 0;
  for (const c of cities) {
    const prev = index.cities[c.code];
    if (prev?.done && prev.url === c.url && prev.format === FORMAT) continue;
    const t0 = Date.now();
    let ents;
    try { ents = await directory(c.url); } catch (err) { console.warn(`  ${c.code} ${c.name}: ${err.message}`); failedCities++; continue; }
    // a newer edition, or a city read by the first version with cells split over several files: read it again
    const split = ents.length !== new Set(ents.map((en) => en.mesh)).size;
    if (prev && (prev.url !== c.url || (prev.format !== FORMAT && split))) {
      for (const m of prev.meshes || []) fs.rmSync(path.join(OUT, m, `${c.code}.bin`), { force: true });
      lap(`  ${c.code} ${c.name}: ${prev.url !== c.url ? 'a newer edition' : 'cells split over several files'}, reading it again`);
    }
    if (box) {
      const [w, s, e, n] = box;
      ents = ents.filter((en) => { const b = meshBox(en.mesh); return b.e > w && b.w < e && b.n > s && b.s < n; });
      if (!ents.length) continue;
    }
    let n = 0, withH = 0, failed = 0, cBytes = 0;
    const meshes = [];
    // a few downloads in flight, parsing behind them in the workers
    let k = 0;
    const pending = new Set();
    // one job per cell, with all of the cell's files
    const cells = new Map();
    for (const en of ents) { if (!cells.has(en.mesh)) cells.set(en.mesh, []); cells.get(en.mesh).push(en); }
    const groups = [...cells.values()];
    const one = async (group) => {
      const mesh = group[0].mesh, outFile = path.join(OUT, mesh, `${c.code}.bin`);
      if (fs.existsSync(outFile)) { const [a, b] = countFile(outFile); n += a; withH += b; meshes.push(mesh); return; }
      const parts = [], transfer = [];
      for (const en of group) {
        const head = await range(c.url, en.off, en.off + 29);
        const start = en.off + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
        const data = await range(c.url, start, start + en.csize - 1);
        cBytes += data.length;
        const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
        parts.push({ data: ab, method: en.method });
        transfer.push(ab);
      }
      const r = await parse({ parts, mesh, city: c.code, outFile }, transfer);
      if (r.ok) { n += r.n; withH += r.withHeight; meshes.push(mesh); } else { failed++; console.warn(`  ${c.code}/${mesh}: ${r.error.split('\n')[0]}`); }
    };
    while (k < groups.length || pending.size) {
      while (k < groups.length && pending.size < N + 2) {
        const p = one(groups[k++]).catch((err) => { failed++; console.warn(`  ${c.code}: ${err.message}`); }).finally(() => pending.delete(p));
        pending.add(p);
      }
      if (pending.size) await Promise.race(pending);
    }
    total += n; bytes += cBytes;
    index.cities[c.code] = { name: c.name, url: c.url, year: c.year, rev: c.rev, format: FORMAT, files: ents.length, meshes: [...new Set(meshes)].sort(), buildings: n, withHeight: withH, done: failed === 0 && !box, partial: !!box };
    if (failed) failedCities++;
    fs.writeFileSync(indexFile, JSON.stringify(index));
    lap(`  ${c.code} ${c.name} ${c.year}: ${cells.size} cells (${ents.length} files), ${n} buildings (${n ? Math.round((withH / n) * 100) : 0}% with height), ${(cBytes / 1e6).toFixed(0)} MB read, ${((Date.now() - t0) / 1000).toFixed(0)} s${failed ? `, ${failed} failed (run again)` : ''}`);
  }
  for (const w of workers) w.terminate();
  lap(`done: ${total} buildings in the cities read this run, ${(bytes / 1e9).toFixed(2)} GB read -> ${OUT}${failedCities ? `; ${failedCities} cities incomplete: run again` : ''}`);
  if (failedCities) process.exitCode = 1;
}
if (isMainThread) await main();
