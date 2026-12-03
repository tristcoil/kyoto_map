// The area map's tile pyramid: map data for the zooms coarser than the model's own tiles (z10 and finer), so
// the map of a whole country stays sharp and light. Each pyramid tile is a package like the model's coarse
// tiles (scripts/japan/lib/block.mjs: 'JPN1', a 129 × 129 terrain grid and the ground textures gA 256², gB / gC
// 128²), made by merging its four children, down from the model's z10 tiles. Land that is not built yet gets
// its relief from a low-resolution elevation source (baseDem) and no land cover; a child without land is sea.
// The browser draws the tiles (src/japan/maptile.js), in the day or the night palette.

import fs from 'node:fs';
import zlib from 'node:zlib';
import { PNG } from 'pngjs';
import { N, TEX, H_OFFSET, SEA_H, ZBLOCK, tileMeters } from '../../../src/japan/tiles.js';
import { writePmtiles } from './pmtiles-writer.mjs';
import { packageDem } from '../../../src/japan/demcodec.js';

const CELLS = N - 1;
const A = TEX.coarseA, B = TEX.coarseB; // 256, 128

// a tile package: 'JPN1', header length, JSON header (with the sections' offsets), sections, 4-byte aligned; gzip
export function pack(head, sections) {
  const table = {};
  const json = () => Buffer.from(JSON.stringify({ ...head, sections: table }));
  let hb = json(), len = -1, off = 0;
  while (hb.length !== len) {
    len = hb.length;
    off = 8 + len; off += (4 - (off % 4)) % 4;
    for (const [k, b] of Object.entries(sections)) { table[k] = [off, b.length]; off += b.length; off += (4 - (off % 4)) % 4; }
    hb = json();
  }
  const out = Buffer.alloc(off);
  out.write('JPN1', 0, 'latin1');
  out.writeUInt32LE(hb.length, 4);
  hb.copy(out, 8);
  for (const [k, b] of Object.entries(sections)) b.copy(out, table[k][0]);
  return zlib.gzipSync(out, { level: 6 });
}
export function unpack(buf) {
  const b = Buffer.from(buf);
  if (b.toString('latin1', 0, 4) !== 'JPN1') throw new Error('not a JPN1 tile');
  const len = b.readUInt32LE(4), head = JSON.parse(b.toString('utf8', 8, 8 + len));
  const sec = (k) => (head.sections[k] ? b.subarray(head.sections[k][0], head.sections[k][0] + head.sections[k][1]) : null);
  return { head, sec };
}
const rgb = (png) => { const ch = [0, 1, 2].map(() => new Uint8Array(png.width * png.height)); for (let i = 0; i < png.width * png.height; i++) for (let c = 0; c < 3; c++) ch[c][i] = png.data[i * 4 + c]; return ch; };
function encodePng(ch, size) {
  const p = new PNG({ width: size, height: size, colorType: 2, inputHasAlpha: false });
  p.data = Buffer.alloc(size * size * 3);
  for (let i = 0; i < size * size; i++) for (let c = 0; c < 3; c++) p.data[i * 3 + c] = ch[c][i];
  return PNG.sync.write(p, { colorType: 2, inputHasAlpha: false, deflateLevel: 7 });
}
// channels of size s, averaged down by f
const shrink = (ch, s, f) => ch.map((a) => {
  const w = s / f, o = new Uint8Array(w * w);
  for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) {
    let t = 0;
    for (let b = 0; b < f; b++) for (let q = 0; q < f; q++) t += a[(j * f + b) * s + i * f + q];
    o[j * w + i] = Math.round(t / (f * f));
  }
  return o;
});
const blank = (s, v = 0) => [0, 1, 2].map((c) => new Uint8Array(s * s).fill(c === 0 ? v : 0));

// a tile of the model's archive, decoded
async function fromArchive(pm, z, x, y) {
  const t = await pm.getZxy(z, x, y);
  if (!t) return null;
  const { sec } = unpack(t.data);
  const u16 = packageDem(sec, N); // the plain grid (Japan) or the compact one (USA)
  const H = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) H[i] = u16[i] / 10 - H_OFFSET;
  const img = (k) => rgb(PNG.sync.read(Buffer.from(sec(k))));
  return { H, A: img('gA'), B: img('gB'), C: img('gC') };
}
// land not built yet: relief from the base elevation (256² over the parent z9 tile; NaN = sea), water where sea
function fromBase(base, z, x, y) {
  const pz = 9, d = z - pz, px = x >> d, py = y >> d;
  const D = base(px, py);
  if (!D) return null;
  const f = 1 << d, sub = 256 / f, ox = (x - (px << d)) * sub, oy = (y - (py << d)) * sub;
  const H = new Float32Array(N * N), water = new Uint8Array(A * A);
  const at = (u, v) => { const i = Math.min(255, Math.max(0, Math.floor(ox + u * sub))), j = Math.min(255, Math.max(0, Math.floor(oy + v * sub))); return D[j * 256 + i]; };
  let land = 0;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const h = at(i / CELLS, j / CELLS); H[j * N + i] = h === h ? h : SEA_H; }
  for (let j = 0; j < A; j++) for (let i = 0; i < A; i++) { const h = at((i + 0.5) / A, (j + 0.5) / A); if (h === h) land++; else water[j * A + i] = 255; }
  if (!land) return null;
  return { H, A: [water, new Uint8Array(A * A), new Uint8Array(A * A)], B: blank(B), C: blank(B) };
}
// four children (or null for sea) -> their parent
function merge(kids) {
  const W = 2 * CELLS + 1, G = new Float32Array(W * W).fill(SEA_H);
  const Am = blank(A), Bm = blank(B), Cm = blank(B);
  kids.forEach((k, q) => {
    const ox = (q & 1) * CELLS, oy = (q >> 1) * CELLS;
    const half = A / 2, hb = B / 2, ax = (q & 1) * half, ay = (q >> 1) * half, bx = (q & 1) * hb, by = (q >> 1) * hb;
    if (!k) { for (let j = 0; j < half; j++) Am[0].fill(255, (ay + j) * A + ax, (ay + j) * A + ax + half); return; }
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) G[(oy + j) * W + ox + i] = k.H[j * N + i];
    const sa = shrink(k.A, A, 2), sb = shrink(k.B, B, 2), sc = shrink(k.C, B, 2);
    for (let c = 0; c < 3; c++) {
      for (let j = 0; j < half; j++) Am[c].set(sa[c].subarray(j * half, j * half + half), (ay + j) * A + ax);
      for (let j = 0; j < hb; j++) { Bm[c].set(sb[c].subarray(j * hb, j * hb + hb), (by + j) * B + bx); Cm[c].set(sc[c].subarray(j * hb, j * hb + hb), (by + j) * B + bx); }
    }
  });
  // every second vertex, after a 1-2-1 smoothing (no aliasing in the coarser relief). The sea (exactly SEA_H in
  // the packages) stays at sea level; land below sea level (Death Valley) is land. The tile's edge vertices are
  // taken as they are, unsmoothed: the neighbour has the same ones, so neighbouring map tiles meet without a seam.
  const H = new Float32Array(N * N);
  const g = (i, j) => G[Math.min(W - 1, Math.max(0, j)) * W + Math.min(W - 1, Math.max(0, i))];
  const isSea = (h) => Math.abs(h - SEA_H) < 1e-4;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const I = 2 * i, J = 2 * j, c = g(I, J);
    if (isSea(c) || i === 0 || j === 0 || i === N - 1 || j === N - 1) { H[j * N + i] = c; continue; }
    let s = 0, w = 0;
    for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const k = (2 - Math.abs(a)) * (2 - Math.abs(b)); s += g(I + a, J + b) * k; w += k; }
    H[j * N + i] = s / w;
  }
  return { H, A: Am, B: Bm, C: Cm };
}

// pm: the model's archive (PMTiles); land, built: sets of 'x/y' z10 blocks; base(x9, y9): Float32Array 256² or
// null; out: the .pmtiles to write. Returns { tiles, bytes, minzoom, maxzoom }.
export async function buildPyramid({ pm, land, built, base, out, minzoom, maxzoom = ZBLOCK - 1, log = () => {} }) {
  const tmp = out + '.data';
  const fd = fs.openSync(tmp, 'w');
  const index = [];
  let pos = 0, done = 0;
  const landBy = new Map(); // tiles of each zoom with land under them
  for (let z = minzoom; z < ZBLOCK; z++) { const s = new Set(); for (const k of land) { const [bx, by] = k.split('/').map(Number); s.add(`${bx >> (ZBLOCK - z)}/${by >> (ZBLOCK - z)}`); } landBy.set(z, s); }
  async function make(z, x, y) {
    if (z === ZBLOCK) {
      const k = `${x}/${y}`;
      if (built.has(k)) return fromArchive(pm, z, x, y);
      return land.has(k) && base ? fromBase(base, z, x, y) : null;
    }
    if (!landBy.get(z).has(`${x}/${y}`)) return null;
    const kids = [];
    for (let q = 0; q < 4; q++) kids.push(await make(z + 1, 2 * x + (q & 1), 2 * y + (q >> 1)));
    if (!kids.some(Boolean)) return null;
    const t = merge(kids);
    if (z <= maxzoom) {
      const blob = pack({ v: 1, z, x, y, n: N, m: tileMeters(z, y), counts: {} }, {
        dem: Buffer.from(Uint16Array.from(t.H, (h) => Math.max(0, Math.min(65535, Math.round((h + H_OFFSET) * 10)))).buffer),
        gA: encodePng(t.A, A), gB: encodePng(t.B, B), gC: encodePng(t.C, B),
      });
      fs.writeSync(fd, blob, 0, blob.length, pos);
      index.push({ z, x, y, offset: pos, length: blob.length, file: tmp });
      pos += blob.length;
      if (++done % 50 === 0) log(`  ${done} map tiles`);
    }
    return t;
  }
  for (const k of landBy.get(minzoom)) { const [x, y] = k.split('/').map(Number); await make(minzoom, x, y); }
  fs.closeSync(fd);
  const r = writePmtiles(out, index, { tileType: 0, tileCompression: 2, metadata: { name: 'area map pyramid', format: 'JPN1' } });
  fs.rmSync(tmp);
  return { tiles: index.length, bytes: r.bytes, minzoom, maxzoom };
}
