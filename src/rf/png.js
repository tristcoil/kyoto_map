// A minimal PNG reader for data rasters (grey, 8 or 16 bit, not interlaced): the browser's image decoding
// would round 16-bit samples to 8 bits and may colour-manage, so the bytes are unpacked here instead.
// Used for the 5 m terrain (16-bit, decimetres) and the PLATEAU building heights (8-bit).

export async function readGreyPng(url) {
  const buf = new Uint8Array(await (await fetch(url)).arrayBuffer());
  const dv = new DataView(buf.buffer);
  if (dv.getUint32(0) !== 0x89504e47) throw new Error(`${url}: not a PNG`);
  let p = 8, w = 0, h = 0, depth = 8, type = 0;
  const idat = [];
  while (p < buf.length) {
    const len = dv.getUint32(p), kind = String.fromCharCode(...buf.subarray(p + 4, p + 8));
    if (kind === 'IHDR') { w = dv.getUint32(p + 8); h = dv.getUint32(p + 12); depth = buf[p + 16]; type = buf[p + 17]; if (buf[p + 20]) throw new Error('interlaced PNG'); }
    else if (kind === 'IDAT') idat.push(buf.subarray(p + 8, p + 8 + len));
    else if (kind === 'IEND') break;
    p += 12 + len;
  }
  if (type !== 0) throw new Error(`${url}: expected a grey PNG`);
  const raw = new Uint8Array(await new Response(new Blob(idat).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  // undo the per-row filters (PNG spec §9)
  const bpp = depth / 8, stride = w * bpp;
  const out = new Uint8Array(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, row = y * stride, prev = row - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[row + x - bpp] : 0, b = y ? out[prev + x] : 0, c = x >= bpp && y ? out[prev + x - bpp] : 0;
      let v = raw[src + x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[row + x] = v;
    }
  }
  if (depth === 8) return { w, h, data: out };
  const data = new Uint16Array(w * h);
  for (let i = 0; i < data.length; i++) data[i] = (out[i * 2] << 8) | out[i * 2 + 1];
  return { w, h, data };
}
