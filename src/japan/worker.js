// Tile worker of the atlas modes: reads a tile package from the local archive (PMTiles, HTTP range reads: one
// archive for all of Japan, one per z10 block for the USA),
// unpacks it and does the heavy work off the main thread: the terrain mesh (terraced or smooth) and its skirts, the ground
// textures' pixels, the buildings' instance matrices and colours, the temple / shrine meshes and the trees.
// Everything goes back as transferable typed arrays; the main thread only wraps them (src/japan/tile.js).

import * as THREE from 'three';
import { PMTiles } from 'pmtiles';
import { TileTerrain, demHeights } from './terrain.js';
import { packageDem } from './demcodec.js';
import { decodePng } from './png.js';
import { BAND, ZMAX, ZBLOCK } from './tiles.js';
import { buildHeritage } from '../world/heritage.js';
import { SEASONS, TREE } from '../world/trees.js';
import { PALETTE } from '../palette.js';
import { unpack, treeList, BLD_OFFSET } from './package.js';

const HEIGHT_SCALE = 1.3; // buildings, as in the Kyoto model
let pm = null, url = null, layout = 'single';
// layout 'blocks': <url>10/<x>/<y>.pmtiles per z10 block (the tiles z10 … z14 under it), the last few kept open
const blockPm = new Map();
function archive(z, x, y) {
  if (layout !== 'blocks') return pm;
  const d = z - ZBLOCK, k = `${x >> d}/${y >> d}`;
  let a = blockPm.get(k);
  if (a) { blockPm.delete(k); blockPm.set(k, a); return a; }
  a = new PMTiles(`${url}${ZBLOCK}/${k}.pmtiles`);
  blockPm.set(k, a);
  while (blockPm.size > 48) blockPm.delete(blockPm.keys().next().value);
  return a;
}

self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'init') { url = new URL(m.url, self.location.href).href; layout = m.layout || 'single'; pm = layout === 'blocks' ? null : new PMTiles(url); return; }
  if (m.type !== 'load') return;
  try {
    const { msg, transfer } = await load(m);
    self.postMessage(msg, transfer);
  } catch (err) {
    // the pmtiles cache keeps a rejected header or directory read: start afresh for the next tile
    if (url && layout !== 'blocks') pm = new PMTiles(url);
    else blockPm.clear();
    self.postMessage({ type: 'tile', id: m.id, error: String(err?.stack || err) });
  }
};

// smooth: the continuous surface instead of the boards (Terrain: Smooth); everything placed on the ground follows
async function load({ id, z, x, y, smooth = false }) {
  const t = await archive(z, x, y).getZxy(z, x, y).catch((err) => { if (layout === 'blocks' && /404|Not Found/.test(String(err))) return null; throw err; });
  if (!t) return { msg: { type: 'tile', id, empty: true }, transfer: [] };
  const { head, sec } = unpack(t.data);
  const transfer = [];
  // a leaf: a z13 tile with nothing finer below (the USA mode's Alaska); it carries names and trees like a z14 tile
  const leaf = !!head.leaf;
  const out = { type: 'tile', id, z, x, y, m: head.m, leaf, smooth: !!smooth };
  // terrain
  const H = demHeights(packageDem(sec, head.n));
  const terrain = new TileTerrain(H, head.m, BAND[leaf ? ZMAX : z], !!smooth); // a leaf is seen close: the fine steps
  const g = smooth ? terrain.buildSmoothGeometry() : terrain.buildGeometry();
  const pos = g.attributes.position.array;
  const nv = pos.length / 3;
  // (the smooth grid already has a Uint16 index: 129² vertices)
  const idx = !smooth && nv < 65536 ? Uint16Array.from(g.index.array) : g.index.array;
  const sides = smooth ? terrain.buildSmoothSides() : terrain.buildSides();
  out.terrain = { pos, idx, sidesPos: sides.attributes.position.array, sidesNor: sides.attributes.normal.array, tris: idx.length / 3, hMin: terrain.hMin, hMax: terrain.hMax, yMax: terrain.topY() };
  out.H = H;
  transfer.push(pos.buffer, idx.buffer, out.terrain.sidesPos.buffer, out.terrain.sidesNor.buffer, H.buffer);
  // the smooth surface is lit by its vertex normals (the boards are flat-shaded and carry none)
  if (smooth) { out.terrain.nor = g.attributes.normal.array; transfer.push(out.terrain.nor.buffer); }
  // ground textures: RGB bytes for the trees, RGBA for the GPU (WebGL 2 has no unsized RGB8 upload path in three)
  const tex = {}, rgba = {};
  for (const k of ['gA', 'gB', 'gC']) {
    const p = await decodePng(sec(k));
    tex[k] = { w: p.w, h: p.h, data: p.data };
    const q = new Uint8Array(p.w * p.h * 4);
    for (let i = 0, j = 0; i < q.length; i += 4, j += 3) { q[i] = p.data[j]; q[i + 1] = p.data[j + 1]; q[i + 2] = p.data[j + 2]; q[i + 3] = 255; }
    rgba[k] = { w: p.w, h: p.h, data: q };
    transfer.push(q.buffer);
  }
  out.tex = rgba;
  if (z === ZMAX || leaf) {
    out.buildings = buildings(sec('bld'), terrain, x, y, transfer);
    out.heritage = heritage(sec('her'), terrain, transfer);
    out.trees = trees(tex, terrain, x, y, transfer);
    const lbl = sec('lbl');
    out.labels = lbl ? JSON.parse(new TextDecoder().decode(lbl)) : [];
    for (const l of out.labels) l.push(terrain.surfaceY(l[1], l[2]));
  }
  return { msg: out, transfer };
}

// ---------------------------------------------------------------- buildings
const hash = (x, z) => {
  let h = Math.imul((x * 4) | 0, 374761393) + Math.imul((z * 4) | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const tints = PALETTE.buildings.map((h) => { const c = new THREE.Color(h); return [c.r, c.g, c.b]; });

// The city of one tile, as instance data: per quarter of the tile, boxes and gabled houses, largest first, so
// a far quarter draws a prefix (the Kyoto model's city LOD, src/world/city.js cityLod)
function buildings(b, terrain, tx, ty, transfer) {
  if (!b || !b.byteLength) return [];
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const n = b.byteLength / 12, half = terrain.m / 2;
  const groups = new Map();
  for (let i = 0; i < n; i++) {
    const o = i * 12, fl = dv.getUint8(o + 11);
    const x = dv.getUint16(o, true) / 16 - BLD_OFFSET, z = dv.getUint16(o + 2, true) / 16 - BLD_OFFSET;
    const k = `${x < half ? 0 : 1}${z < half ? 0 : 1}${(fl >> 3) & 3 ? 'g' : 'b'}`;
    let a = groups.get(k);
    if (!a) groups.set(k, (a = []));
    a.push(i);
  }
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const out = [];
  for (const [k, ids] of groups) {
    const mat = new Float32Array(ids.length * 16), col = new Float32Array(ids.length * 3), sizes = new Float32Array(ids.length);
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    ids.forEach((i, j) => {
      const o = i * 12;
      const x = dv.getUint16(o, true) / 16 - BLD_OFFSET, z = dv.getUint16(o + 2, true) / 16 - BLD_OFFSET;
      const w = dv.getUint16(o + 4, true) / 20, d = dv.getUint16(o + 6, true) / 20, h0 = dv.getUint16(o + 8, true) / 20;
      const a = (dv.getUint8(o + 10) / 256) * Math.PI, type = dv.getUint8(o + 11) & 7;
      const { y, skirt } = terrain.footprintY(x, z, w / 2, d / 2, a);
      const h = h0 * HEIGHT_SCALE + skirt + 0.4;
      p.set(x, y - skirt - 0.4, z);
      q.setFromAxisAngle(up, -a);
      s.set(w, h, d);
      m4.compose(p, q, s).toArray(mat, j * 16);
      const base = tints[type] || tints[0], jit = 1 + (hash(x + tx * 3000, z + ty * 3000) - 0.5) * 0.05;
      col[j * 3] = base[0] * jit; col[j * 3 + 1] = base[1] * jit; col[j * 3 + 2] = base[2] * jit;
      sizes[j] = Math.max(w, d, h0 * HEIGHT_SCALE * 0.8);
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z;
    });
    transfer.push(mat.buffer, col.buffer, sizes.buffer);
    out.push({ gable: k.endsWith('g'), mat, col, sizes, box: [x0, z0, x1, z1] });
  }
  return out;
}

function heritage(b, terrain, transfer) {
  if (!b || !b.byteLength) return [];
  const f = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  const recs = [];
  for (let i = 0; i + 11 <= f.length; i += 11) recs.push(Array.from(f.subarray(i, i + 11)));
  const grp = buildHeritage(recs, terrain, { heightScale: HEIGHT_SCALE, palette: PALETTE });
  const out = [];
  for (const mesh of grp.children) {
    const pos = mesh.geometry.attributes.position.array, col = mesh.geometry.attributes.color.array;
    transfer.push(pos.buffer, col.buffer);
    out.push({ pos, col });
    mesh.geometry.dispose();
  }
  return out;
}

// ---------------------------------------------------------------- trees
// The Kyoto model's tree rules, read from the tile's ground textures (src/japan/package.js treeList), as instances
function trees(tex, terrain, tx, ty, transfer) {
  const list = treeList(tex, terrain, tx, ty);
  const n = list.length / 4;
  const mat = new Float32Array(n * 16), col = new Float32Array(n * 3);
  const season = SEASONS.summer.kinds;
  const pick = (opts, h) => { let tot = 0; for (const e of opts) tot += e[1]; let v = h * tot; for (const e of opts) { v -= e[1]; if (v <= 0) return e; } return opts[opts.length - 1]; };
  const c = new THREE.Color();
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = list[i * 4], z = list[i * 4 + 1], r = list[i * 4 + 2], k = list[i * 4 + 3];
    const sy = k === TREE.PINE ? 0.75 : k === TREE.FOREST ? 0.88 : 0.92;
    const base = terrain.surfaceY(x, z);
    const o = i * 16;
    mat[o] = r; mat[o + 5] = r * sy; mat[o + 10] = r; mat[o + 15] = 1;
    mat[o + 12] = x; mat[o + 13] = base + r * sy * 0.92; mat[o + 14] = z;
    const h1 = hash(x + tx * 3000, z + ty * 3000), h2 = hash(z + 1.7 + ty * 3000, x - 3.1 + tx * 3000);
    const e = pick(season[k] || season[0], h1);
    c.set(e[0]).multiplyScalar(0.93 + h2 * 0.12);
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  transfer.push(mat.buffer, col.buffer);
  return { n, mat, col, box: [x0, z0, x1, z1] };
}
