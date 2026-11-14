// Elevation grid from GSI DEM10B PNG tiles (国土地理院 標高タイル, dem_png, zoom 14).
// Encoding: x = R*2^16 + G*2^8 + B; h = x*0.01 m (x < 2^23), (x - 2^24)*0.01 (x > 2^23), NA when x == 2^23.

import fs from 'node:fs';
import { PNG } from 'pngjs';
import { MAP, DEM_CELL, DEM_NX, DEM_NZ, toLat, toLon } from './geo.mjs';
import { gaussian } from './raster.mjs';

const Z = 14;
const lon2px = (lon) => ((lon + 180) / 360) * 2 ** Z * 256;
const lat2py = (lat) => {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** Z * 256;
};

export function buildDem(dir = '.cache/gsi-dem') {
  const tiles = new Map();
  const tile = (tx, ty) => {
    const k = `${tx}-${ty}`;
    if (tiles.has(k)) return tiles.get(k);
    const file = `${dir}/${Z}-${tx}-${ty}.png`;
    let data = null;
    if (fs.existsSync(file) && fs.statSync(file).size > 0) {
      const png = PNG.sync.read(fs.readFileSync(file));
      data = new Float32Array(256 * 256);
      for (let i = 0; i < 256 * 256; i++) {
        const r = png.data[i * 4], g = png.data[i * 4 + 1], b = png.data[i * 4 + 2];
        const x = r * 65536 + g * 256 + b;
        data[i] = x === 8388608 ? NaN : x < 8388608 ? x * 0.01 : (x - 16777216) * 0.01;
      }
    }
    tiles.set(k, data);
    return data;
  };
  const pix = (gx, gy) => {
    const t = tile(Math.floor(gx / 256), Math.floor(gy / 256));
    if (!t) return NaN;
    return t[(gy & 255) * 256 + (gx & 255)];
  };
  const sample = (lat, lon) => {
    const fx = lon2px(lon) - 0.5, fy = lat2py(lat) - 0.5;
    const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
    const a = pix(x0, y0), b = pix(x0 + 1, y0), c = pix(x0, y0 + 1), d = pix(x0 + 1, y0 + 1);
    const vals = [[a, (1 - tx) * (1 - ty)], [b, tx * (1 - ty)], [c, (1 - tx) * ty], [d, tx * ty]];
    let s = 0, w = 0;
    for (const [v, k] of vals) if (!Number.isNaN(v)) { s += v * k; w += k; }
    return w > 0 ? s / w : NaN;
  };

  // supersample 2x2 per 20 m vertex, then fill holes and smooth
  const H = new Float32Array(DEM_NX * DEM_NZ);
  for (let j = 0; j < DEM_NZ; j++) {
    for (let i = 0; i < DEM_NX; i++) {
      const x = MAP.x0 + i * DEM_CELL, z = MAP.z0 + j * DEM_CELL;
      let s = 0, n = 0;
      for (const [ox, oz] of [[-5, -5], [5, -5], [-5, 5], [5, 5]]) {
        const v = sample(toLat(z + oz), toLon(x + ox));
        if (!Number.isNaN(v)) { s += v; n++; }
      }
      H[j * DEM_NX + i] = n ? s / n : NaN;
    }
  }
  let holes = 0;
  for (let pass = 0; pass < 200; pass++) {
    let left = 0;
    for (let j = 0; j < DEM_NZ; j++) for (let i = 0; i < DEM_NX; i++) {
      const k = j * DEM_NX + i;
      if (!Number.isNaN(H[k])) continue;
      let s = 0, n = 0;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ii = i + di, jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= DEM_NX || jj >= DEM_NZ) continue;
        const v = H[jj * DEM_NX + ii];
        if (!Number.isNaN(v)) { s += v; n++; }
      }
      if (n) H[k] = s / n; else left++;
      if (pass === 0) holes++;
    }
    if (!left) break;
  }
  const smooth = gaussian(H, DEM_NX, DEM_NZ, 1.1);
  let lo = Infinity, hi = -Infinity;
  for (const v of smooth) { if (v < lo) lo = v; if (v > hi) hi = v; }
  console.log(`dem: ${DEM_NX}x${DEM_NZ} @${DEM_CELL} m, ${holes} holes filled, ${lo.toFixed(1)}..${hi.toFixed(1)} m`);
  return { H: smooth, lo, hi };
}

// bilinear sample of the DEM grid at local metres
export function demAt(H, x, z) {
  const fx = Math.min(Math.max((x - MAP.x0) / DEM_CELL, 0), DEM_NX - 1.001);
  const fz = Math.min(Math.max((z - MAP.z0) / DEM_CELL, 0), DEM_NZ - 1.001);
  const i = Math.floor(fx), j = Math.floor(fz), tx = fx - i, tz = fz - j;
  const k = j * DEM_NX + i;
  return (H[k] * (1 - tx) + H[k + 1] * tx) * (1 - tz) + (H[k + DEM_NX] * (1 - tx) + H[k + DEM_NX + 1] * tx) * tz;
}
