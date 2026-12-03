// The terrain grid of a tile package, stored compactly (section 'demP', the USA mode's tiles; the Japan mode's
// 'dem' section is the plain grid): the Uint16 heights (h + H_OFFSET) · 10 as 2-D prediction residuals
// (v − (left + up − up-left), wrapped to 16 bits), low bytes then high bytes. The package's gzip then packs
// them ≈ 2× smaller than the plain grid (measured on rural tiles: 23.5 → 11 kB). Used by the build scripts (Node)
// and the browser's tile workers.

export function encodeDem(u16, n) {
  const out = new Uint8Array(n * n * 2);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i;
    const p = i && j ? u16[k - 1] + u16[k - n] - u16[k - n - 1] : i ? u16[k - 1] : j ? u16[k - n] : 0;
    const r = (u16[k] - p) & 0xffff;
    out[k] = r & 255;
    out[n * n + k] = r >> 8;
  }
  return out;
}

export function decodeDem(bytes, n) {
  const u16 = new Uint16Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i;
    const p = i && j ? u16[k - 1] + u16[k - n] - u16[k - n - 1] : i ? u16[k - 1] : j ? u16[k - n] : 0;
    u16[k] = (p + (bytes[k] | (bytes[n * n + k] << 8))) & 0xffff;
  }
  return u16;
}

// the Uint16 grid of a package, whichever way it is stored (sec: the package's section reader)
export function packageDem(sec, n) {
  const p = sec('demP');
  if (p) return decodeDem(p, n);
  const d = sec('dem');
  return new Uint16Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength));
}
