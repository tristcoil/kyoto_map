// A PMTiles v3 writer (https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md) for archives whose tiles
// already sit in other files: entries point at (file, offset, length) and are streamed into the archive once.
//
//   header (127 B) | root directory | JSON metadata | leaf directories | tile data (clustered, ordered by tile id)
// Directories are gzip-compressed; the root directory must fit with the header in the first 16 KiB, so the entries
// go into leaf directories when there are many.

import fs from 'node:fs';
import zlib from 'node:zlib';
import { zxyToTileId } from 'pmtiles';

const varint = (v, out) => { while (v >= 128) { out.push((v % 128) | 128); v = Math.floor(v / 128); } out.push(v); };

function serialize(entries) {
  const b = [];
  varint(entries.length, b);
  let last = 0;
  for (const e of entries) { varint(e.id - last, b); last = e.id; }
  for (const e of entries) varint(e.run, b);
  for (const e of entries) varint(e.length, b);
  entries.forEach((e, i) => {
    if (i > 0 && e.offset === entries[i - 1].offset + entries[i - 1].length) varint(0, b);
    else varint(e.offset + 1, b);
  });
  return zlib.gzipSync(Buffer.from(b), { level: 9 });
}

function directories(entries) {
  const root = serialize(entries);
  if (root.length <= 16384 - 127) return { root, leaves: Buffer.alloc(0) };
  for (let size = 4096; ; size *= 2) {
    const rootEntries = [], parts = [];
    let off = 0;
    for (let i = 0; i < entries.length; i += size) {
      const leaf = serialize(entries.slice(i, i + size));
      rootEntries.push({ id: entries[i].id, run: 0, offset: off, length: leaf.length });
      parts.push(leaf);
      off += leaf.length;
    }
    const r = serialize(rootEntries);
    if (r.length <= 16384 - 127) return { root: r, leaves: Buffer.concat(parts) };
  }
}

// tiles: [{ z, x, y, file, offset, length }] (tile data already compressed as `tileCompression` says)
export function writePmtiles(outFile, tiles, { tileType = 0, tileCompression = 2, metadata = {}, bounds, center } = {}) {
  const items = tiles.map((t) => ({ ...t, id: zxyToTileId(t.z, t.x, t.y) })).sort((a, b) => a.id - b.id);
  let off = 0;
  const entries = items.map((t) => { const e = { id: t.id, run: 1, offset: off, length: t.length }; off += t.length; return e; });
  const tileDataLength = off;
  const { root, leaves } = directories(entries);
  const meta = zlib.gzipSync(Buffer.from(JSON.stringify(metadata)));
  const H = Buffer.alloc(127);
  H.write('PMTiles', 0, 'latin1');
  H[7] = 3;
  const u64 = (o, v) => H.writeBigUInt64LE(BigInt(v), o);
  const rootOff = 127, metaOff = rootOff + root.length, leafOff = metaOff + meta.length, dataOff = leafOff + leaves.length;
  u64(8, rootOff); u64(16, root.length);
  u64(24, metaOff); u64(32, meta.length);
  u64(40, leafOff); u64(48, leaves.length);
  u64(56, dataOff); u64(64, tileDataLength);
  u64(72, items.length); u64(80, entries.length); u64(88, items.length);
  H[96] = 1; // clustered
  H[97] = 2; // internal compression: gzip
  H[98] = tileCompression; // 1 none, 2 gzip
  H[99] = tileType; // 0 unknown (custom binary)
  let zmin = 99, zmax = 0; // (no spread: ≈150k tiles for all of Japan is over V8's argument limit)
  for (const t of items) { if (t.z < zmin) zmin = t.z; if (t.z > zmax) zmax = t.z; }
  H[100] = zmin; H[101] = zmax;
  const e7 = (v) => Math.round(v * 1e7);
  const [w, s, e, n] = bounds || [-180, -85, 180, 85];
  H.writeInt32LE(e7(w), 102); H.writeInt32LE(e7(s), 106); H.writeInt32LE(e7(e), 110); H.writeInt32LE(e7(n), 114);
  const [cz, clon, clat] = center || [H[100], (w + e) / 2, (s + n) / 2];
  H[118] = cz; H.writeInt32LE(e7(clon), 119); H.writeInt32LE(e7(clat), 123);

  const tmp = outFile + '.part';
  const fd = fs.openSync(tmp, 'w');
  let pos = 0;
  const put = (buf) => { fs.writeSync(fd, buf, 0, buf.length, pos); pos += buf.length; };
  put(H); put(root); put(meta); put(leaves);
  // stream the tile data, reading each source file in order
  const fds = new Map();
  for (const t of items) {
    let sfd = fds.get(t.file);
    if (sfd === undefined) fds.set(t.file, (sfd = fs.openSync(t.file, 'r')));
    const buf = Buffer.alloc(t.length);
    fs.readSync(sfd, buf, 0, t.length, t.offset);
    put(buf);
  }
  for (const f of fds.values()) fs.closeSync(f);
  fs.closeSync(fd);
  fs.renameSync(tmp, outFile);
  return { tiles: items.length, bytes: pos };
}
