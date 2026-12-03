// PNG reader for the tiles' data rasters (8-bit grey / RGB / RGBA, not interlaced), from bytes. Like
// src/rf/png.js it unpacks the samples itself: the browser's image decoding may colour-manage them.

export async function decodePng(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0) !== 0x89504e47) throw new Error('not a PNG');
  let p = 8, w = 0, h = 0, depth = 8, type = 0;
  const idat = [];
  while (p < bytes.length) {
    const len = dv.getUint32(p), kind = String.fromCharCode(bytes[p + 4], bytes[p + 5], bytes[p + 6], bytes[p + 7]);
    if (kind === 'IHDR') { w = dv.getUint32(p + 8); h = dv.getUint32(p + 12); depth = bytes[p + 16]; type = bytes[p + 17]; if (bytes[p + 20]) throw new Error('interlaced PNG'); }
    else if (kind === 'IDAT') idat.push(bytes.subarray(p + 8, p + 8 + len));
    else if (kind === 'IEND') break;
    p += 12 + len;
  }
  if (depth !== 8) throw new Error(`PNG depth ${depth}`);
  const ch = type === 0 ? 1 : type === 2 ? 3 : type === 6 ? 4 : 0;
  if (!ch) throw new Error(`PNG colour type ${type}`);
  const raw = new Uint8Array(await new Response(new Blob(idat).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  const stride = w * ch, out = new Uint8Array(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, row = y * stride, prev = row - stride;
    if (f === 0) { out.set(raw.subarray(src, src + stride), row); continue; }
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? out[row + x - ch] : 0, b = y ? out[prev + x] : 0;
      let v = raw[src + x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const c = x >= ch && y ? out[prev + x - ch] : 0, pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[row + x] = v;
    }
  }
  return { w, h, ch, data: out };
}
