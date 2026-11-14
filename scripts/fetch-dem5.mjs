// 5 m terrain for the radio simulation: GSI's laser-survey elevation (国土地理院 基盤地図 DEM5A, dem5a_png,
// zoom 15, ~3.9 m pixels), falling back pixel by pixel to DEM10B (dem_png, zoom 14) where there is no laser
// data (mostly the wooded hills). The model on screen keeps its 20 m terraced terrain; this grid is only for
// the propagation profiles (src/rf/engine.js).
//
//   node scripts/fetch-dem5.mjs   → public/data/dem5.png (16-bit grey, decimetres) + dem5-meta.json
// Elevation: 国土地理院 標高タイル. Encoding of the tiles: x = R·2¹⁶ + G·2⁸ + B; h = x·0.01 m (x < 2²³),
// (x − 2²⁴)·0.01 m (x > 2²³), no data when x = 2²³.

import fs from 'node:fs';
import { PNG } from 'pngjs';
import { MAP, BBOX, toLat, toLon } from './lib/geo.mjs';

const UA = 'KyotoModel/1.0 (educational 3D map; build script)';
const CELL = 5;
const CACHE5 = '.cache/gsi-dem5', CACHE10 = '.cache/gsi-dem';
fs.mkdirSync(CACHE5, { recursive: true });
const px = (lon, z) => ((lon + 180) / 360) * 2 ** z * 256;
const py = (lat, z) => { const r = (lat * Math.PI) / 180; return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z * 256; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function decode(buf) {
  const png = PNG.sync.read(buf);
  const out = new Float32Array(256 * 256);
  for (let i = 0; i < 65536; i++) {
    const x = png.data[i * 4] * 65536 + png.data[i * 4 + 1] * 256 + png.data[i * 4 + 2];
    out[i] = x === 8388608 ? NaN : x < 8388608 ? x * 0.01 : (x - 16777216) * 0.01;
  }
  return out;
}
async function tile(kind, z, tx, ty, dir) {
  const file = `${dir}/${z}-${tx}-${ty}.png`;
  if (!fs.existsSync(file)) {
    if (kind === 'dem_png') return null; // DEM10B tiles come from scripts/fetch-data.mjs --dem
    const r = await fetch(`https://cyberjapandata.gsi.go.jp/xyz/${kind}/${z}/${tx}/${ty}.png`, { headers: { 'User-Agent': UA } });
    fs.writeFileSync(file, r.ok ? Buffer.from(await r.arrayBuffer()) : Buffer.alloc(0));
    await sleep(120);
  }
  const buf = fs.readFileSync(file);
  return buf.length ? decode(buf) : null;
}

// the zoom-15 laser tiles over the map
const Z5 = 15, Z10 = 14;
const tx0 = Math.floor(px(BBOX.w, Z5) / 256), tx1 = Math.floor(px(BBOX.e, Z5) / 256);
const ty0 = Math.floor(py(BBOX.n, Z5) / 256), ty1 = Math.floor(py(BBOX.s, Z5) / 256);
const t5 = new Map();
let have = 0;
for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
  const d = await tile('dem5a_png', Z5, tx, ty, CACHE5);
  t5.set(`${tx},${ty}`, d);
  if (d) have++;
}
console.log(`DEM5A: ${have} of ${(tx1 - tx0 + 1) * (ty1 - ty0 + 1)} tiles`);
const t10 = new Map();
const get10 = async (tx, ty) => { const k = `${tx},${ty}`; if (!t10.has(k)) t10.set(k, await tile('dem_png', Z10, tx, ty, CACHE10)); return t10.get(k); };

// bilinear sample of a tile set at a lon/lat; NaN where any neighbour has no data
async function sample(lon, lat, z, get) {
  const fx = px(lon, z) - 0.5, fy = py(lat, z) - 0.5;
  const x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0;
  let s = 0;
  for (const [dx, dy, w] of [[0, 0, (1 - ax) * (1 - ay)], [1, 0, ax * (1 - ay)], [0, 1, (1 - ax) * ay], [1, 1, ax * ay]]) {
    const gx = x0 + dx, gy = y0 + dy;
    const d = await get(Math.floor(gx / 256), Math.floor(gy / 256));
    const v = d ? d[(gy & 255) * 256 + (gx & 255)] : NaN;
    if (!(v === v)) return NaN;
    s += v * w;
  }
  return s;
}
const get5 = async (tx, ty) => t5.get(`${tx},${ty}`) || null;

const nx = Math.round((MAP.x1 - MAP.x0) / CELL), nz = Math.round((MAP.z1 - MAP.z0) / CELL);
const out = new Uint16Array(nx * nz);
let laser = 0, fallback = 0, none = 0;
for (let j = 0; j < nz; j++) {
  const lat = toLat(MAP.z0 + (j + 0.5) * CELL);
  for (let i = 0; i < nx; i++) {
    const lon = toLon(MAP.x0 + (i + 0.5) * CELL);
    let h = await sample(lon, lat, Z5, get5);
    if (h === h) laser++;
    else { h = await sample(lon, lat, Z10, get10); if (h === h) fallback++; else { h = 0; none++; } }
    out[j * nx + i] = Math.max(0, Math.min(65535, Math.round(h * 10)));
  }
  if (j % 400 === 0) console.log(`  row ${j}/${nz}`);
}
// 16-bit grey PNG (big-endian samples)
const png = new PNG({ width: nx, height: nz, colorType: 0, inputColorType: 0, bitDepth: 16, inputHasAlpha: false });
png.data = out; // pngjs takes one array element per 16-bit sample
fs.writeFileSync('public/data/dem5.png', PNG.sync.write(png, { colorType: 0, inputColorType: 0, bitDepth: 16, inputHasAlpha: false }));
const meta = { source: '国土地理院 DEM5A (laser), DEM10B where missing', nx, nz, cell: CELL, scale: 0.1, laser: laser / out.length, fallback: fallback / out.length, none: none / out.length };
fs.writeFileSync('public/data/dem5-meta.json', JSON.stringify(meta, null, 1));
console.log(JSON.stringify(meta), `${(fs.statSync('public/data/dem5.png').size / 1e6).toFixed(1)} MB`);
