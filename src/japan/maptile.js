// One tile of the area map (src/japan/picker.js), drawn from a tile package of the offline data: the terrain
// grid for the relief and the ground textures for land cover, water, roads and towns. The same packages the 3D
// view reads (and, coarser than zoom 10, the area map's own pyramid made by overview.mjs), so the map and the
// model agree. Two palettes: day (paper, like the model) and night (dark ground, towns lit).
//
// Ground channels (scripts/japan/lib/block.mjs groundTextures): A = water, road, rail; B = forest, park,
// grounds; C = buildings (contact shade, i.e. how built-up), sand, farmland.

export const TILE = 256;

const DAY = {
  land: [244, 241, 234], farm: [238, 236, 220], sand: [240, 233, 212], forest: [214, 223, 201], park: [221, 231, 208],
  grounds: [236, 231, 219], town: [221, 217, 210], water: [196, 213, 224], road: [255, 255, 255], rail: [150, 142, 132],
  high: [205, 199, 190], shadeLo: 0.8, shadeHi: 0.27,
};
const NIGHT = {
  land: [41, 45, 53], farm: [43, 47, 51], sand: [52, 51, 50], forest: [35, 45, 44], park: [37, 49, 46],
  grounds: [41, 41, 46], town: [50, 50, 54], water: [17, 24, 33], road: [92, 86, 78], rail: [70, 72, 80],
  high: [56, 59, 66], glow: [255, 190, 112], shadeLo: 0.74, shadeHi: 0.4,
};
export const WATER = { day: DAY.water, night: NIGHT.water };

// light from the north-west, 45° up (the cartographic convention)
const L = (() => { const v = [-1, -1, 1.414]; const n = Math.hypot(...v); return v.map((c) => c / n); })();

// t: { H: Float32Array n × n (metres), n, m: tile width in true metres, A, B, C: { w, h, data (RGB bytes) } }
// out: Uint8ClampedArray TILE × TILE × 4
export function renderMapTile(t, night, out) {
  const P = night ? NIGHT : DAY;
  const { H, n } = t;
  const cell = t.m / (n - 1);
  // relief: the slope is exaggerated more the coarser the tile, or mountains would vanish at country scale
  const exag = 1.2 + 1.1 * Math.log2(Math.max(1, cell / 30));
  // the town glow at night: none close in (≤ 60 m cells, z12 and finer), full from ≈500 m cells (country scale)
  const glowK = Math.max(0, Math.min(1, Math.log2(cell / 60) / 3));
  const shade = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const a = H[j * n + Math.max(0, i - 1)], b = H[j * n + Math.min(n - 1, i + 1)];
    const c = H[Math.max(0, j - 1) * n + i], d = H[Math.min(n - 1, j + 1) * n + i];
    const dx = ((b - a) / ((Math.min(n - 1, i + 1) - Math.max(0, i - 1)) * cell)) * exag;
    const dz = ((d - c) / ((Math.min(n - 1, j + 1) - Math.max(0, j - 1)) * cell)) * exag;
    // normal (−dx, −dz, 1); x east, z south: light from the north-west is (−1, −1) in (x, z)
    const lit = (-dx * L[0] - dz * L[1] + L[2]) / Math.hypot(dx, dz, 1);
    shade[j * n + i] = lit - L[2]; // 0 on flat ground, + facing the light, − away from it
  }
  const sA = sampler(t.A), sB = sampler(t.B), sC = sampler(t.C);
  const k = (n - 1) / TILE;
  const c = [0, 0, 0];
  const mix = (col, f) => { if (f <= 0) return; if (f > 1) f = 1; c[0] += (col[0] - c[0]) * f; c[1] += (col[1] - c[1]) * f; c[2] += (col[2] - c[2]) * f; };
  for (let y = 0; y < TILE; y++) {
    const v = (y + 0.5) / TILE, gy = (y + 0.5) * k; // vertex 0 is the tile's west / north edge, n − 1 its east / south
    const j0 = Math.min(n - 2, Math.max(0, Math.floor(gy))), fy = Math.min(1, Math.max(0, gy - j0));
    for (let x = 0; x < TILE; x++) {
      const u = (x + 0.5) / TILE, gx = (x + 0.5) * k;
      const i0 = Math.min(n - 2, Math.max(0, Math.floor(gx))), fx = Math.min(1, Math.max(0, gx - i0));
      const q = j0 * n + i0;
      const h = (H[q] * (1 - fx) + H[q + 1] * fx) * (1 - fy) + (H[q + n] * (1 - fx) + H[q + n + 1] * fx) * fy;
      const s = (shade[q] * (1 - fx) + shade[q + 1] * fx) * (1 - fy) + (shade[q + n] * (1 - fx) + shade[q + n + 1] * fx) * fy;
      c[0] = P.land[0]; c[1] = P.land[1]; c[2] = P.land[2];
      mix(P.farm, sC(2, u, v));
      mix(P.sand, sC(1, u, v));
      mix(P.forest, sB(0, u, v));
      mix(P.park, sB(1, u, v));
      mix(P.grounds, sB(2, u, v));
      const town = Math.min(1, sC(0, u, v) * 1.25);
      mix(P.town, night ? town * 0.8 : town);
      // high ground a little greyer
      if (h > 400) mix(P.high, Math.min(0.5, (h - 400) / 5000));
      // relief: light and shadow, stronger on the shadow side
      const f = s >= 0 ? 1 + s * P.shadeHi : 1 + s * (1 - P.shadeLo) * 2.2;
      c[0] *= f; c[1] *= f; c[2] *= f;
      if (night && glowK > 0) {
        // seen from afar the towns are lit: a soft warm glow, as much as the ground is built up (close in, the
        // streets carry the light instead, below)
        // (a coarse tile's town share is spread over large cells: the farther out, the stronger the gain)
        const g = Math.min(0.48, town * (0.6 + 2.0 * glowK)) * glowK;
        c[0] += (P.glow[0] - c[0]) * g; c[1] += (P.glow[1] - c[1]) * g; c[2] += (P.glow[2] - c[2]) * g;
      }
      const w = sA(0, u, v);
      mix(P.water, w * 1.15);
      if (w < 0.6) {
        const r = sA(1, u, v);
        if (night) mix(P.road, r * 0.9 * (0.5 + 0.5 * Math.min(1, town * 2))), mix(P.glow, r * town * 0.25 * (1 - glowK));
        else mix(P.road, r * 0.9);
        mix(P.rail, sA(2, u, v) * 0.55);
      }
      const o = (y * TILE + x) * 4;
      out[o] = c[0]; out[o + 1] = c[1]; out[o + 2] = c[2]; out[o + 3] = 255;
    }
  }
  return out;
}

// bilinear sampling of an RGB texture's channel at u, v in 0..1 (0 when the texture is missing)
function sampler(T) {
  if (!T) return () => 0;
  const { w, h, data } = T;
  return (ch, u, v) => {
    const fx = u * w - 0.5, fy = v * h - 0.5;
    const x0 = Math.max(0, Math.min(w - 1, Math.floor(fx))), y0 = Math.max(0, Math.min(h - 1, Math.floor(fy)));
    const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
    const ax = Math.max(0, Math.min(1, fx - x0)), ay = Math.max(0, Math.min(1, fy - y0));
    const a = data[(y0 * w + x0) * 3 + ch], b = data[(y0 * w + x1) * 3 + ch], c = data[(y1 * w + x0) * 3 + ch], d = data[(y1 * w + x1) * 3 + ch];
    return ((a * (1 - ax) + b * ax) * (1 - ay) + (c * (1 - ax) + d * ax) * ay) / 255;
  };
}
