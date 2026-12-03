// The terraced terrain of one tile: the Kyoto model's contour-board mesher (src/world/terrain.js) on the tile's
// grid, with the bands fixed for all of Japan so neighbouring tiles line up:
//   - band boundaries at multiples of the level's step from 0 m (sea level), nested between levels (10 m near,
//     coarser in the distance: src/japan/tiles.js BAND);
//   - a band's board sits at its lower boundary plus one 10 m step, so plains look the same at every level
//     (the Kyoto model puts a board at its band's top: the same thing with 10 m bands);
//   - everything below 0 m (the sea, polders) is one board at y = 0.
// Smooth (Terrain.smooth): the continuous surface at h × EXAG from sea level, the sea and polders flat at y = 0.

import { Terrain } from '../world/terrain.js';
import { N, H_OFFSET } from './tiles.js';

export const FINE_STEP = 10;
export const EXAG = 1.6; // vertical exaggeration of the terrain, as in the Kyoto model
export const LAYER_H = FINE_STEP * EXAG;

export class TileTerrain extends Terrain {
  // H: Float32Array N × N (metres), m: tile size in metres, step: band height of the level, smooth: the
  // continuous surface instead of the boards
  constructor(H, m, step, smooth = false) {
    super(H, { dem: { nx: N, nz: N, cell: m / (N - 1) }, map: { x0: 0, z0: 0, x1: m, z1: m } }, { step, exag: EXAG, smooth });
    this.hBase = 0;
    this.layerH = LAYER_H;
    this.m = m;
  }
  Y(k) { return k < 0 ? 0 : (k * this.step + FINE_STEP) * this.exag; }
  smoothY(h) { return h > 0 ? h * this.exag : 0; }
}

// heights of a tile package's dem section
export function demHeights(u16) {
  const H = new Float32Array(u16.length);
  for (let i = 0; i < u16.length; i++) H[i] = u16[i] / 10 - H_OFFSET;
  return H;
}
