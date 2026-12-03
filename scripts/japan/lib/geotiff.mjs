// A minimal GeoTIFF reader for the GSI elevation mirror (Source Cooperative smartmaps/japan-geotiff-dem): one band
// of float32, tiled or stripped, uncompressed / deflate / ZSTD (Node's zlib), with the floating-point (3) or
// horizontal (2) predictor, and a ModelTiepoint + ModelPixelScale georeference in degrees. Not a general reader.

import zlib from 'node:zlib';

const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 11: 4, 12: 8, 16: 8 };

export function readGeoTiff(buf) {
  const le = buf[0] === 0x49;
  const u16 = (o) => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
  const u32 = (o) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  const f64 = (o) => (le ? buf.readDoubleLE(o) : buf.readDoubleBE(o));
  if (u16(2) !== 42) throw new Error('not a classic TIFF');
  const ifd = u32(4), n = u16(ifd), tags = {};
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12, tag = u16(e), type = u16(e + 2), count = u32(e + 4);
    const size = (TYPE_SIZE[type] || 1) * count, at = size <= 4 ? e + 8 : u32(e + 8);
    const vals = [];
    for (let k = 0; k < count; k++) {
      if (type === 3) vals.push(u16(at + 2 * k));
      else if (type === 4) vals.push(u32(at + 4 * k));
      else if (type === 12) vals.push(f64(at + 8 * k));
      else if (type === 2) { vals.push(buf.toString('latin1', at, at + count).replace(/\0.*$/, '')); break; }
      else vals.push(buf[at + k]);
    }
    tags[tag] = vals;
  }
  const w = tags[256][0], h = tags[257][0];
  if ((tags[258]?.[0] ?? 32) !== 32 || (tags[339]?.[0] ?? 3) !== 3 || (tags[277]?.[0] ?? 1) !== 1) throw new Error('expected one float32 band');
  const comp = tags[259]?.[0] ?? 1, pred = tags[317]?.[0] ?? 1;
  const tiled = !!tags[322];
  const tw = tiled ? tags[322][0] : w, th = tiled ? tags[323][0] : tags[278]?.[0] ?? h;
  const offs = tiled ? tags[324] : tags[273], lens = tiled ? tags[325] : tags[279];
  const out = new Float32Array(w * h);
  const across = Math.ceil(w / tw);
  for (let t = 0; t < offs.length; t++) {
    let raw = buf.subarray(offs[t], offs[t] + lens[t]);
    if (comp === 50000) raw = zlib.zstdDecompressSync(raw);
    else if (comp === 8 || comp === 32946) raw = zlib.inflateSync(raw);
    else if (comp !== 1) throw new Error(`compression ${comp}`);
    const rows = tiled ? th : Math.min(th, h - t * th), bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    const tx = tiled ? (t % across) * tw : 0, ty = tiled ? Math.floor(t / across) * th : t * th;
    const row = new Uint8Array(tw * 4), dv = new DataView(row.buffer);
    for (let r = 0; r < rows; r++) {
      const y = ty + r;
      if (y >= h) break;
      row.set(bytes.subarray(r * tw * 4, (r + 1) * tw * 4));
      if (pred === 3) {
        // floating-point predictor (Adobe TIFF Tech Note 3): byte-wise differences, then the 4 byte planes
        // (most significant first) put back together
        for (let i = 1; i < row.length; i++) row[i] = (row[i] + row[i - 1]) & 255;
        const copy = row.slice();
        for (let i = 0; i < tw; i++) for (let b = 0; b < 4; b++) row[4 * i + b] = copy[(3 - b) * tw + i];
        for (let i = 0; i < tw && tx + i < w; i++) out[y * w + tx + i] = dv.getFloat32(4 * i, true);
      } else {
        for (let i = 0; i < tw && tx + i < w; i++) out[y * w + tx + i] = dv.getFloat32(4 * i, le);
        if (pred === 2) for (let i = 1; i < tw && tx + i < w; i++) out[y * w + tx + i] += out[y * w + tx + i - 1];
      }
    }
  }
  const [sx, sy] = tags[33550], tie = tags[33922];
  // GTRasterTypeGeoKey (1025): 1 = the tiepoint is a pixel's corner (area), 2 = its centre (point)
  const keys = tags[34735] || [];
  let pixelIsPoint = false;
  for (let k = 4; k + 3 < keys.length; k += 4) if (keys[k] === 1025) pixelIsPoint = keys[k + 3] === 2;
  const west = tie[3] - tie[0] * sx - (pixelIsPoint ? sx / 2 : 0), north = tie[4] + tie[1] * sy + (pixelIsPoint ? sy / 2 : 0);
  const nodata = tags[42113] ? parseFloat(tags[42113][0]) : NaN;
  return { w, h, data: out, west, north, dx: sx, dy: sy, nodata };
}
