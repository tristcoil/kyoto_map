// The elevation tiles from a bulk mirror instead of 109,506 requests to GSI's tile server: GSI's 基盤地図情報
// DEM10B as GeoTIFFs on Source Cooperative (smartmaps/japan-geotiff-dem, 4,981 files, 4.6 GB; ≈15 min with 16
// parallel downloads), then every missing z14 land tile rendered locally, on all cores, in GSI's own PNG encoding
// (src/dem/14/<x>/<y>.png), so the rest of the pipeline is unchanged.
//
// The rendering reproduces GSI's dem_png tiles: each pixel is the bilinear mean of the 4 nearest 10 m points (as
// GSI describes its tiles), no data where the nearest point has none. Measured against GSI's tiles: mean |Δ|
// 0.002-0.005 m, the same sea mask on 763,534 coastal pixels (scripts: --verify).
//
//   node scripts/japan/dem-mirror.mjs [--region=… | --bbox=w,s,e,n] [--workers=N] [--keep]
//   node scripts/japan/dem-mirror.mjs --verify=200     compare with GSI tiles already on disk, write nothing
// Resumable: files and tiles already on disk are kept. --keep keeps the GeoTIFFs (src/dem10b, 4.6 GB) afterwards
// (default: kept; delete the folder by hand if space matters).
//
// Licence: the mirror is a reproduction of 基盤地図情報 made under 測量法に基づく国土地理院長承認（複製）R8JHf51; making a
// product of it available to the public needs the approval of GSI's Director-General (see docs/japan-data.md §3).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { readGeoTiff } from './lib/geotiff.mjs';

const BASE = 'https://data.source.coop/smartmaps/japan-geotiff-dem/10/';
const UA = 'KyotoModel-Japan/1.0 (educational 3D map; offline build script)';
const Z = 14, WORLD = 2 ** Z * 256;
const PER_DEG = 9000; // DEM10B: 0.4″ spacing, on one grid for all of Japan (mesh corners are multiples of it)

// ---------------------------------------------------------------- shared: the global 10 m grid
// 2nd-order mesh (5′ × 7.5′) of a lon/lat, as in the mirror's file names (FG-GML-pppq-tu)
const meshOf = (lon, lat) => {
  const a = lat * 1.5, p = Math.floor(a), t = Math.floor((a - p) * 8), q = Math.floor(lon) - 100, u = Math.floor((lon - Math.floor(lon)) * 8);
  return `${p}${q}${t}${u}`;
};
class Grid10 {
  constructor(dir, files) { this.dir = dir; this.files = files; this.cache = new Map(); }
  raster(mesh) {
    if (this.cache.has(mesh)) { const r = this.cache.get(mesh); this.cache.delete(mesh); this.cache.set(mesh, r); return r; }
    const f = this.files[mesh];
    const r = f && fs.existsSync(path.join(this.dir, f)) ? readGeoTiff(fs.readFileSync(path.join(this.dir, f))) : null;
    this.cache.set(mesh, r);
    if (this.cache.size > 40) this.cache.delete(this.cache.keys().next().value);
    return r;
  }
  // the 10 m point at global column I (from 120° E) and row J (from 50° N); NaN for no data
  at(I, J) {
    const lon = 120 + (I + 0.5) / PER_DEG, lat = 50 - (J + 0.5) / PER_DEG;
    const r = this.raster(meshOf(lon, lat));
    if (!r) return NaN;
    const i = Math.floor((lon - r.west) / r.dx), j = Math.floor((r.north - lat) / r.dy);
    if (i < 0 || j < 0 || i >= r.w || j >= r.h) return NaN;
    const v = r.data[j * r.w + i];
    return v === r.nodata ? NaN : v;
  }
  // GSI's tile value at a lon/lat: bilinear over the valid of the 4 nearest points, no data if the nearest has none
  sample(lon, lat) {
    const fx = (lon - 120) * PER_DEG - 0.5, fy = (50 - lat) * PER_DEG - 0.5;
    const I = Math.floor(fx), J = Math.floor(fy), ax = fx - I, ay = fy - J;
    const v00 = this.at(I, J), v10 = this.at(I + 1, J), v01 = this.at(I, J + 1), v11 = this.at(I + 1, J + 1);
    const near = ax < 0.5 ? (ay < 0.5 ? v00 : v01) : ay < 0.5 ? v10 : v11;
    if (!(near === near)) return NaN;
    let s = 0, w = 0;
    for (const [v, k] of [[v00, (1 - ax) * (1 - ay)], [v10, ax * (1 - ay)], [v01, (1 - ax) * ay], [v11, ax * ay]]) if (v === v && k > 0) { s += v * k; w += k; }
    return w > 0 ? s / w : NaN;
  }
  tile(tx, ty) {
    const h = new Float32Array(256 * 256);
    for (let j = 0; j < 256; j++) {
      const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (ty * 256 + j + 0.5)) / WORLD))) * 180) / Math.PI;
      for (let i = 0; i < 256; i++) h[j * 256 + i] = this.sample(((tx * 256 + i + 0.5) / WORLD) * 360 - 180, lat);
    }
    return h;
  }
}
// GSI's PNG encoding: x = h·100 (two's complement in 24 bits), RGB; no data = (128, 0, 0)
function encodeGsi(h) {
  const p = new PNG({ width: 256, height: 256, colorType: 2, inputHasAlpha: false });
  p.data = Buffer.alloc(256 * 256 * 3);
  let any = false;
  for (let i = 0; i < h.length; i++) {
    const v = h[i], o = i * 3;
    if (!(v === v)) { p.data[o] = 128; continue; }
    any = true;
    let x = Math.round(v * 100);
    if (x < 0) x += 16777216;
    p.data[o] = (x >> 16) & 255; p.data[o + 1] = (x >> 8) & 255; p.data[o + 2] = x & 255;
  }
  return any ? PNG.sync.write(p, { colorType: 2, inputHasAlpha: false, deflateLevel: 6 }) : Buffer.alloc(0);
}

// ---------------------------------------------------------------- worker: render the tiles it is sent
if (!isMainThread) {
  let grid = null;
  parentPort.on('message', ({ dir, files, tiles, verify, demDir }) => {
    grid ||= new Grid10(dir, files);
    Object.assign(grid.files, files);
    const out = (x, y) => path.join(demDir, String(x), `${y}.png`);
    let n = 0, n0 = 0, sum = 0, max = 0, cnt = 0, mis = 0;
    const made = [];
    for (const [x, y] of tiles) {
      const h = grid.tile(x, y), file = out(x, y);
      if (verify) {
        const buf = fs.readFileSync(file);
        if (!buf.length) continue;
        const g = PNG.sync.read(buf).data;
        for (let i = 0; i < 65536; i++) {
          const q = g[i * 4] * 65536 + g[i * 4 + 1] * 256 + g[i * 4 + 2];
          const gv = q === 8388608 ? NaN : q < 8388608 ? q * 0.01 : (q - 16777216) * 0.01;
          if ((gv === gv) !== (h[i] === h[i])) { mis++; continue; }
          if (gv === gv) { const d = Math.abs(gv - h[i]); sum += d; cnt++; if (d > max) max = d; }
        }
        n++;
        continue;
      }
      const png = encodeGsi(h);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file + '.part', png);
      fs.renameSync(file + '.part', file);
      if (png.length) n++; else n0++;
      made.push(`${x},${y}`);
    }
    // which tiles came from the mirror (not from GSI's server): see fetch-dem.mjs --replace-mirror
    if (made.length) fs.appendFileSync(path.join(path.dirname(demDir), '14-from-mirror.txt'), made.join('\n') + '\n');
    parentPort.postMessage({ n, n0, sum, cnt, max, mis });
  });
}

// ---------------------------------------------------------------- main
async function main() {
  const { P, args, lap, landTiles } = await import('./config.mjs');
  const { REGIONS } = await import('../../src/japan/tiles.js');
  const A = args({ region: 'japan', workers: Math.max(1, os.cpus().length - 2), parallel: 16 });
  const DIR = path.join(path.dirname(P.osmDir), 'dem10b');
  fs.mkdirSync(DIR, { recursive: true });
  const get = async (url, tries = 6) => {
    for (let a = 0; ; a++) {
      try {
        const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(120000) });
        if (r.ok) return Buffer.from(await r.arrayBuffer());
        if (r.status < 500 && r.status !== 429) throw Object.assign(new Error(`HTTP ${r.status} ${url}`), { fatal: true });
        throw new Error(`HTTP ${r.status}`);
      } catch (err) {
        if (err.fatal || a >= tries) throw err;
        await new Promise((res) => setTimeout(res, Math.min(60000, 2000 * 2 ** a)));
      }
    }
  };

  // the list of files: one per 2nd-order mesh, the latest survey
  const list = zlib.gunzipSync(await get(BASE + 'latest_file_list.csv.gz')).toString('utf8').trim().split(/\r?\n/).slice(1).map((l) => l.trim().split(','));
  const files = {};
  for (const [url, size, md5] of list) {
    const name = url.split('/').pop(), m = /FG-GML-(\d{4})-(\d{2})-/i.exec(name);
    if (m) files[m[1] + m[2]] = { name, url, size: +size, md5 };
  }
  // the land tiles wanted (whole z10 blocks, plus a ring, as fetch-dem.mjs) and those not on disk yet
  const box = A.bbox ? A.bbox.split(',').map(Number) : REGIONS[A.region];
  const land = landTiles().tiles;
  const B = 16, tx = (lon) => Math.floor((lon / 360 + 0.5) * 2 ** Z);
  const ty = (lat) => { const r = (lat * Math.PI) / 180; return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** Z); };
  const [w, s, e, n] = box;
  const bx0 = Math.floor(tx(w) / B), bx1 = Math.floor(tx(e) / B), by0 = Math.floor(ty(n) / B), by1 = Math.floor(ty(s) / B);
  const inBlocks = ([x, y]) => x >= bx0 * B - 1 && x <= bx1 * B + B && y >= by0 * B - 1 && y <= by1 * B + B;
  const verify = Number(A.verify) || 0;
  let tiles = land.filter(inBlocks);
  if (verify) tiles = tiles.filter(([x, y]) => fs.existsSync(P.dem(Z, x, y)) && fs.statSync(P.dem(Z, x, y)).size).filter((_, i, a) => i % Math.max(1, Math.floor(a.length / verify)) === 0).slice(0, verify);
  else tiles = tiles.filter(([x, y]) => !fs.existsSync(P.dem(Z, x, y)));
  // the meshes those tiles touch (with a margin for the interpolation across mesh edges)
  const need = new Set();
  for (const [x, y] of tiles) {
    for (const [px, py] of [[0, 0], [256, 0], [0, 256], [256, 256], [128, 128]]) {
      const lon = ((x * 256 + px) / WORLD) * 360 - 180, lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y * 256 + py)) / WORLD))) * 180) / Math.PI;
      for (const [dl, da] of [[0, 0], [-0.001, 0], [0.001, 0], [0, -0.001], [0, 0.001]]) { const k = meshOf(lon + dl, lat + da); if (files[k]) need.add(k); }
    }
  }
  const todo = [...need].map((k) => files[k]).filter((f) => !fs.existsSync(path.join(DIR, f.name)) || fs.statSync(path.join(DIR, f.name)).size !== f.size);
  lap(`${verify ? `verify: ${tiles.length} GSI tiles` : `${tiles.length} land tiles to render`}; ${need.size} meshes of 10 m data, ${todo.length} to download (${(todo.reduce((a, f) => a + f.size, 0) / 1e9).toFixed(2)} GB)`);

  // download, checking each file's MD5
  let next = 0, got = 0, bytes = 0, bad = 0, last = Date.now();
  await Promise.all(Array.from({ length: Number(A.parallel) }, async () => {
    while (next < todo.length) {
      const f = todo[next++];
      try {
        const buf = await get(f.url);
        if (crypto.createHash('md5').update(buf).digest('hex') !== f.md5) throw new Error('MD5 mismatch');
        fs.writeFileSync(path.join(DIR, f.name + '.part'), buf);
        fs.renameSync(path.join(DIR, f.name + '.part'), path.join(DIR, f.name));
        got++; bytes += buf.length;
      } catch (err) { bad++; console.warn(`  ${f.name}: ${err.message} (run again)`); }
      if (Date.now() - last > 20000) { last = Date.now(); lap(`  ${got}/${todo.length} files, ${(bytes / 1e9).toFixed(2)} GB`); }
    }
  }));
  if (todo.length) lap(`downloaded ${got} files (${(bytes / 1e9).toFixed(2)} GB)${bad ? `, ${bad} failed: run again` : ''}`);
  if (bad) process.exitCode = 1;

  // render (or verify) on all cores, block by block (neighbouring tiles share their meshes)
  const names = Object.fromEntries([...need].map((k) => [k, files[k].name]));
  const byBlock = new Map();
  for (const t of tiles) { const k = `${t[0] >> 4},${t[1] >> 4}`; if (!byBlock.has(k)) byBlock.set(k, []); byBlock.get(k).push(t); }
  const jobs = [...byBlock.values()];
  const N = Math.min(Number(A.workers), jobs.length || 1);
  const pool = Array.from({ length: N }, () => new Worker(fileURLToPath(import.meta.url)));
  const tot = { n: 0, n0: 0, sum: 0, cnt: 0, max: 0, mis: 0 };
  let k = 0, done = 0;
  const outFn = (x, y) => P.dem(Z, x, y);
  const t0 = Date.now();
  await Promise.all(pool.map((wk) => new Promise((resolve) => {
    const feed = () => {
      if (k >= jobs.length) { wk.terminate(); resolve(); return; }
      const job = jobs[k++];
      wk.once('message', (r) => {
        for (const q of ['n', 'n0', 'sum', 'cnt', 'mis']) tot[q] += r[q];
        tot.max = Math.max(tot.max, r.max);
        if (++done % 25 === 0) lap(`  ${done}/${jobs.length} blocks, ${tot.n} tiles, ≈${(((Date.now() - t0) / done) * (jobs.length - done) / 60000).toFixed(1)} min left`);
        feed();
      });
      // functions cannot cross to a worker: send the folder layout instead
      wk.postMessage({ dir: DIR, files: names, tiles: job, verify: !!verify, demDir: path.dirname(path.dirname(outFn(0, 0))) });
    };
    feed();
  })));
  if (verify) lap(`verify: ${tot.n} GSI tiles, mean |Δ| ${(tot.sum / tot.cnt).toFixed(4)} m, max ${tot.max.toFixed(2)} m, no-data mismatches ${tot.mis} of ${tot.n * 65536} pixels`);
  else lap(`rendered ${tot.n} tiles (${tot.n0} without data) in ${((Date.now() - t0) / 60000).toFixed(1)} min on ${N} workers -> ${path.dirname(path.dirname(outFn(0, 0)))}`);
}
if (isMainThread) await main();
