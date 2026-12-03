// The states (and DC, Puerto Rico, the island areas) of the USA mode, block by block: which z10 blocks each one
// touches, so the build can go one state at a time (scripts/usa/build.mjs --states=CO,CA) and the area map can say
// which states are built. Made from the same Census outlines as the land tiles (scripts/usa/coverage.mjs) and in
// the same way: every z14 tile a state touches, grown by one tile, then the z10 blocks of those tiles. A block on
// a border belongs to every state it touches.
//
//   <data>/out/states.json   { v, source, states: [{ code, name, box, blocks: [[x, y], …] }, …], owner: { 'x/y': code } }
//   (z10 block numbers; box: lon/lat w, s, e, n; owner: the state with the most of a block inside it, for the area
//   map's "not built yet" note)
// Source: U.S. Census Bureau, cb_2023_us_state_500k (public domain).

import fs from 'node:fs';
import path from 'node:path';
import { P } from '../config.mjs';
import { lonToMx, latToMy, WORLD } from '../../../src/japan/tiles.js';

const NAME = 'cb_2023_us_state_500k';
const VERSION = 2;
export const STATES_FILE = path.join(P.out, 'states.json'); // served with the tiles: the area map reads it

// the shapefile's records with the .dbf's STUSPS (postal code) and NAME of each (record i of one is record i of
// the other)
export function readStates() {
  const shp = fs.readFileSync(path.join(P.census, `${NAME}.shp`)), dbf = fs.readFileSync(path.join(P.census, `${NAME}.dbf`));
  const nRec = dbf.readUInt32LE(4), hLen = dbf.readUInt16LE(8), rLen = dbf.readUInt16LE(10);
  const cols = {};
  for (let p = 32, off = 1; dbf[p] !== 0x0d; p += 32) { const name = dbf.toString('latin1', p, p + 11).replace(/\0.*$/, ''), len = dbf[p + 16]; cols[name] = [off, len]; off += len; }
  const field = (i, f) => dbf.toString('utf8', hLen + i * rLen + cols[f][0], hLen + i * rLen + cols[f][0] + cols[f][1]).trim();
  const out = [];
  for (let o = 100, i = 0; o + 8 <= shp.length && i < nRec; i++) {
    const len = shp.readInt32BE(o + 4) * 2, c = o + 8;
    if (shp.readInt32LE(c) === 5) {
      const nParts = shp.readInt32LE(c + 36), nPts = shp.readInt32LE(c + 40), parts = [];
      for (let k = 0; k < nParts; k++) parts.push(shp.readInt32LE(c + 44 + 4 * k));
      const p0 = c + 44 + 4 * nParts;
      const rings = parts.map((s, k) => {
        const e = k + 1 < nParts ? parts[k + 1] : nPts, r = new Float64Array((e - s) * 2);
        for (let q = s; q < e; q++) { r[(q - s) * 2] = shp.readDoubleLE(p0 + 16 * q); r[(q - s) * 2 + 1] = shp.readDoubleLE(p0 + 16 * q + 8); }
        return r;
      });
      out.push({ code: field(i, 'STUSPS'), name: field(i, 'NAME'), rings });
    }
    o = c + len;
  }
  return out;
}

// the z10 blocks of one state: the z14 tiles its edges pass through and the tiles whose centres are inside (as
// coverage.mjs), each grown by one tile (x wraps at 180°: the western Aleutians)
const Z = 14, N = 1 << Z, SH = 4; // z14 -> z10
function blocksOf(rings) {
  const tx = (lon) => (lonToMx(lon) / WORLD) * N, ty = (lat) => (latToMy(Math.max(-85, Math.min(85, lat))) / WORLD) * N;
  const R = rings.map((r) => { const o = new Float64Array(r.length); for (let i = 0; i < r.length; i += 2) { o[i] = tx(r[i]); o[i + 1] = ty(r[i + 1]); } return o; });
  const set = new Set(); // x10 * 65536 + y10
  const inside = new Map(); // x10 * 65536 + y10 -> z14 tiles inside the outline (not grown)
  const addGrown = (x, y) => { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = (x + dx + N) % N, Y = y + dy; if (Y >= 0 && Y < N) set.add((X >> SH) * 65536 + (Y >> SH)); } };
  for (const r of R) {
    let px = -1, py = -1;
    for (let i = 0; i + 3 < r.length; i += 2) {
      const ax = r[i], ay = r[i + 1], bx = r[i + 2], by = r[i + 3];
      const n = Math.ceil(Math.hypot(bx - ax, by - ay) * 10) + 1;
      for (let k = 0; k <= n; k++) {
        const x = Math.floor(ax + ((bx - ax) * k) / n), y = Math.floor(ay + ((by - ay) * k) / n);
        if (x !== px || y !== py) { addGrown(x, y); px = x; py = y; }
      }
    }
  }
  // inside: even-odd over all rings, row by row; a span of tiles covers the blocks from its first to its last
  // (grown by one tile at each end, and the rows above and below)
  let y0 = Infinity, y1 = -Infinity;
  for (const r of R) for (let i = 1; i < r.length; i += 2) { y0 = Math.min(y0, r[i]); y1 = Math.max(y1, r[i]); }
  for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(N - 1, Math.ceil(y1)); y++) {
    const cy = y + 0.5, xs = [];
    for (const r of R) for (let i = 0; i + 3 < r.length; i += 2) {
      const ay = r[i + 1], by = r[i + 3];
      if ((ay > cy) !== (by > cy)) xs.push(r[i] + ((cy - ay) * (r[i + 2] - r[i])) / (by - ay));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const a = Math.ceil(xs[k] - 0.5), b = Math.floor(xs[k + 1] - 0.5);
      if (b < a) continue;
      for (let bx = a >> SH; bx <= b >> SH; bx++) { const k = ((((bx << SH) % N) + N) % N >> SH) * 65536 + (y >> SH); inside.set(k, (inside.get(k) || 0) + Math.min(b, (bx << SH) + 15) - Math.max(a, bx << SH) + 1); }
      for (let Y = Math.max(0, y - 1); Y <= Math.min(N - 1, y + 1); Y++) for (let bx = (a - 1) >> SH; bx <= (b + 1) >> SH; bx++) set.add((((bx << SH) + N) % N >> SH) * 65536 + (Y >> SH));
    }
  }
  const blocks = [...set].map((k) => [Math.floor(k / 65536), k % 65536]).sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  return { blocks, inside: new Map([...inside].map(([k, v]) => [`${Math.floor(k / 65536)}/${k % 65536}`, v])) };
}

// a state's lon/lat box from its blocks; one that crosses 180° (Alaska's western Aleutians) is boxed on the side
// with more of it
function boxOf(blocks) {
  const east = blocks.filter(([x]) => x >= 512), west = blocks.filter(([x]) => x < 512);
  const side = east.length >= west.length ? east : west, M = 1 << 10;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of side) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1); }
  const lon = (x) => (x / M) * 360 - 180, lat = (y) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / M))) * 180) / Math.PI;
  return [lon(x0), lat(y1), lon(x1), lat(y0)].map((v) => +v.toFixed(3));
}

// states.json, made once (and again when the outlines are newer)
export function loadStates({ land } = {}) {
  const src = path.join(P.census, `${NAME}.shp`);
  if (fs.existsSync(STATES_FILE) && fs.statSync(STATES_FILE).mtimeMs > fs.statSync(src).mtimeMs) {
    const j = JSON.parse(fs.readFileSync(STATES_FILE, 'utf8'));
    if (j.v === VERSION) return j.states;
  }
  const owner = {}, most = {};
  const states = readStates().map(({ code, name, rings }) => {
    let { blocks, inside } = blocksOf(rings);
    if (land) blocks = blocks.filter(([x, y]) => land.has(`${x}/${y}`));
    for (const [x, y] of blocks) { const k = `${x}/${y}`, v = inside.get(k) || 0; if (!(k in owner) || v > most[k]) { owner[k] = code; most[k] = v; } }
    return { code, name, box: boxOf(blocks), blocks };
  }).sort((a, b) => a.code.localeCompare(b.code));
  fs.writeFileSync(STATES_FILE, JSON.stringify({ v: VERSION, source: `U.S. Census Bureau ${NAME}; z10 blocks each state touches (its z14 tiles grown by one)`, states, owner }));
  return states;
}
