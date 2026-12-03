// Worker of the area map (src/japan/picker.js): reads a tile package from one of the offline archives (the
// map's own pyramid for the coarse zooms, the model's archive from zoom 10 on), decodes its terrain and ground
// textures and draws the map tile (src/japan/maptile.js). The decoded package stays in a small cache, so the
// day / night switch only redraws.

import { PMTiles } from 'pmtiles';
import { decodePng } from './png.js';
import { H_OFFSET, ZBLOCK } from './tiles.js';
import { packageDem } from './demcodec.js';
import { renderMapTile, TILE } from './maptile.js';

let sources = []; // [{ url, minzoom, maxzoom, layout, pm }] (layout 'blocks': one archive per z10 block under url)
const decoded = new Map(); // 'z/x/y' -> decoded package (LRU)
const DECODED_MAX = 160;

self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'init') {
    sources = m.sources.map((s) => ({ ...s, url: new URL(s.url, self.location.href).href }));
    for (const s of sources) { s.pm = s.layout === 'blocks' ? null : new PMTiles(s.url); s.blocks = new Map(); }
    decoded.clear();
    return;
  }
  if (m.type !== 'tile') return;
  const { id, z, x, y, night } = m;
  try {
    const t = await get(z, x, y);
    if (!t) { self.postMessage({ id, empty: true }); return; }
    const px = renderMapTile(t, night, new Uint8ClampedArray(TILE * TILE * 4));
    // a one-pixel border, a copy of the edge: the map draws the inner 256² and its smoothing, scaling a tile up,
    // samples the border instead of transparent black (which drew a dark hairline along every tile edge)
    const B = TILE + 2, bx = new Uint8ClampedArray(B * B * 4);
    for (let j = 0; j < B; j++) {
      const sj = Math.min(TILE - 1, Math.max(0, j - 1));
      for (let i = 0; i < B; i++) { const si = Math.min(TILE - 1, Math.max(0, i - 1)), o = (j * B + i) * 4, q = (sj * TILE + si) * 4; bx[o] = px[q]; bx[o + 1] = px[q + 1]; bx[o + 2] = px[q + 2]; bx[o + 3] = 255; }
    }
    const bmp = await createImageBitmap(new ImageData(bx, B, B));
    self.postMessage({ id, bmp }, [bmp]);
  } catch (err) {
    const s = sources.find((q) => z >= q.minzoom && z <= q.maxzoom);
    // a failed read can leave a rejected header or directory in the reader's cache: start afresh
    if (s) { if (s.layout === 'blocks') s.blocks.clear(); else s.pm = new PMTiles(s.url); }
    self.postMessage({ id, error: String(err?.message || err) });
  }
};

async function get(z, x, y) {
  const k = `${z}/${x}/${y}`;
  if (decoded.has(k)) { const t = decoded.get(k); decoded.delete(k); decoded.set(k, t); return t; }
  const s = sources.find((q) => z >= q.minzoom && z <= q.maxzoom);
  if (!s) return null;
  let pm = s.pm;
  if (s.layout === 'blocks') {
    const d = z - ZBLOCK, k = `${x >> d}/${y >> d}`;
    pm = s.blocks.get(k);
    if (!pm) { pm = new PMTiles(`${s.url}${ZBLOCK}/${k}.pmtiles`); s.blocks.set(k, pm); if (s.blocks.size > 64) s.blocks.delete(s.blocks.keys().next().value); }
  }
  const r = await pm.getZxy(z, x, y);
  if (!r) return null;
  const t = await unpack(r.data);
  decoded.set(k, t);
  while (decoded.size > DECODED_MAX) decoded.delete(decoded.keys().next().value);
  return t;
}

// a JPN1 package (scripts/japan/lib/block.mjs pack): 'JPN1', header length, JSON header, sections
async function unpack(buf) {
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x314e504a) throw new Error('not a JPN1 tile');
  const len = dv.getUint32(4, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, len)));
  const sec = (k) => (head.sections[k] ? new Uint8Array(buf, head.sections[k][0], head.sections[k][1]) : null);
  const u16 = packageDem(sec, head.n);
  const H = new Float32Array(u16.length);
  for (let i = 0; i < u16.length; i++) H[i] = u16[i] / 10 - H_OFFSET;
  const png = async (k) => { const b = sec(k); if (!b) return null; const p = await decodePng(b); return { w: p.w, h: p.h, data: p.data }; };
  const [A, B, C] = await Promise.all([png('gA'), png('gB'), png('gC')]);
  return { H, n: head.n, m: head.m, A, B, C };
}
