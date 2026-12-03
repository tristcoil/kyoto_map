// What a tile package of the atlas modes holds, read the same way wherever it is read: the tile worker
// (src/japan/worker.js, which draws it) and the radio simulation's area builder (src/japan/rf/worker.js, which
// rasterises it). Packages are written by scripts/japan/lib/block.mjs (format in its header).

import { TREE } from '../world/trees.js';

export const BLD_OFFSET = 256; // m, as written by scripts/japan/lib/block.mjs

// the package: its JSON header and a reader for its sections (Uint8Array views, null when absent)
export function unpack(buf) {
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x314e504a) throw new Error('not a JPN1 tile'); // 'JPN1'
  const len = dv.getUint32(4, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, len)));
  const sec = (k) => (head.sections[k] ? new Uint8Array(buf, head.sections[k][0], head.sections[k][1]) : null);
  return { head, sec };
}

// one building record of the 'bld' section (dv over the section, i: its index), in the tile's frame: centre x, z,
// footprint w × d and TRUE height h (m), angle a (rad, as the model draws it), type (src/world/city.js BTYPE),
// roof (1 gable), src (height source: 0 surveyed / other source, 1 OSM height or levels, 2 estimated)
export function building(dv, i) {
  const o = i * 12, fl = dv.getUint8(o + 11);
  return {
    x: dv.getUint16(o, true) / 16 - BLD_OFFSET, z: dv.getUint16(o + 2, true) / 16 - BLD_OFFSET,
    w: dv.getUint16(o + 4, true) / 20, d: dv.getUint16(o + 6, true) / 20, h: dv.getUint16(o + 8, true) / 20,
    a: (dv.getUint8(o + 10) / 256) * Math.PI, type: fl & 7, roof: (fl >> 3) & 3, src: (fl >> 5) & 3,
  };
}

// ---------------------------------------------------------------- trees
// The Kyoto model's tree rules (scripts/build-data.mjs §7) read from the tile's ground textures: forest, and
// wooded slopes outside towns, every ~17 m; parks and temple grounds every ~10 m; nothing on roads, water, rail,
// buildings, sports grounds or fields. Shuffled, so a far tile draws an even thinning as a prefix.
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// tex: the decoded ground textures { gA, gB, gC } (RGB bytes), terrain: the tile's TileTerrain, (tx, ty): the tile.
// Returns the flat list x, z, radius, kind (src/world/trees.js TREE) per tree, in the tile's frame
export function treeList(tex, terrain, tx, ty) {
  const { gA, gB, gC } = tex, m = terrain.m;
  const A = (ch, x, z) => gA.data[(Math.min(gA.h - 1, Math.floor((z / m) * gA.h)) * gA.w + Math.min(gA.w - 1, Math.floor((x / m) * gA.w))) * 3 + ch] / 255;
  const Bv = (ch, x, z) => gB.data[(Math.min(gB.h - 1, Math.floor((z / m) * gB.h)) * gB.w + Math.min(gB.w - 1, Math.floor((x / m) * gB.w))) * 3 + ch] / 255;
  const Cv = (ch, x, z) => gC.data[(Math.min(gC.h - 1, Math.floor((z / m) * gC.h)) * gC.w + Math.min(gC.w - 1, Math.floor((x / m) * gC.w))) * 3 + ch] / 255;
  // built-up: buildings' contact shade summed over ~±40 m (the Kyoto model counts buildings within ~50 m)
  const W = gC.w, urban = new Float32Array(W * W);
  {
    const r = 5, sh = new Float32Array(W * W);
    for (let i = 0; i < W * W; i++) sh[i] = gC.data[i * 3] / 255;
    const tmp = new Float32Array(W * W);
    for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) { let s = 0; for (let k = -r; k <= r; k++) s += sh[j * W + Math.min(W - 1, Math.max(0, i + k))]; tmp[j * W + i] = s; }
    for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) { let s = 0; for (let k = -r; k <= r; k++) s += tmp[Math.min(W - 1, Math.max(0, j + k)) * W + i]; urban[j * W + i] = s; }
  }
  const urbanAt = (x, z) => urban[Math.min(W - 1, Math.floor((z / m) * W)) * W + Math.min(W - 1, Math.floor((x / m) * W))];
  const slopeAt = (x, z) => { const e = 20; return Math.hypot(terrain.heightAt(x + e, z) - terrain.heightAt(x - e, z), terrain.heightAt(x, z + e) - terrain.heightAt(x, z - e)) / (2 * e); };
  const hard = (x, z) => A(0, x, z) > 0.3 || A(1, x, z) > 0.2 || A(2, x, z) > 0.3 || Cv(0, x, z) > 0.45 || Cv(1, x, z) > 0.4 || Cv(2, x, z) > 0.4;
  const R = rng((tx * 73856093) ^ (ty * 19349663));
  const list = [];
  const SP = 17;
  for (let z = SP / 2; z < m; z += SP) for (let x = SP / 2; x < m; x += SP) {
    const jx = x + (R() - 0.5) * SP * 0.9, jz = z + (R() - 0.5) * SP * 0.9;
    if (jx < 0 || jz < 0 || jx >= m || jz >= m || hard(jx, jz)) continue;
    const forest = Bv(0, jx, jz) > 0.5, green = Bv(1, jx, jz) > 0.5, grounds = Bv(2, jx, jz) > 0.5;
    const u = urbanAt(jx, jz);
    const wild = !forest && !green && !grounds && u < 0.05 && slopeAt(jx, jz) > 0.07 && terrain.heightAt(jx, jz) > 2;
    const groundsForest = grounds && slopeAt(jx, jz) > 0.12;
    if (!forest && !wild && !groundsForest) continue;
    if (forest && u > 3 && R() < 0.6) continue;
    list.push(jx, jz, 6.5 + R() * 4, groundsForest && !forest ? TREE.MAPLE : TREE.FOREST);
  }
  const SP2 = 10;
  for (let z = SP2 / 2; z < m; z += SP2) for (let x = SP2 / 2; x < m; x += SP2) {
    const jx = x + (R() - 0.5) * SP2, jz = z + (R() - 0.5) * SP2;
    if (jx < 0 || jz < 0 || jx >= m || jz >= m || hard(jx, jz) || Bv(0, jx, jz) > 0.5) continue;
    if (Bv(1, jx, jz) > 0.5) { if (R() < 0.42) list.push(jx, jz, 2.8 + R() * 2.8, R() < 0.12 ? TREE.SAKURA : R() < 0.2 ? TREE.PINE : TREE.PARK); }
    else if (Bv(2, jx, jz) > 0.5) { if (R() < 0.3) list.push(jx, jz, 2.8 + R() * 3, R() < 0.45 ? TREE.MAPLE : R() < 0.3 ? TREE.PINE : TREE.PARK); }
  }
  const n = list.length / 4;
  // shuffle (Fisher–Yates on the records)
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(R() * (i + 1));
    for (let c = 0; c < 4; c++) { const t = list[i * 4 + c]; list[i * 4 + c] = list[j * 4 + c]; list[j * 4 + c] = t; }
  }
  return list;
}
