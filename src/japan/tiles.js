// Web Mercator tile maths for the Japan mode, shared by the build scripts (scripts/japan/) and the browser.
//
// Every dataset of the mode is keyed by XYZ tiles (z/x/y), the grid of GSI's elevation tiles and of the
// OpenStreetMap vector tiles, so nothing is reprojected. Mercator coordinates here are EPSG:3857 metres
// measured from the north-west corner of the world: mx grows east, my grows SOUTH (like tile y, and like the
// model's +z). A projected metre at latitude φ is cos φ true metres; Mercator is conformal, so shapes hold.
//
// A tile's content is stored in TRUE metres from the tile's north-west corner, at the latitude of the tile's
// centre (scale cos φc). Placing a tile in the scene is then one linear map for all tiles,
//   world = (tile corner − origin) · k0 + local · k0 / cos φc,   k0 = cos φ0 of the session origin,
// so neighbouring tiles meet exactly, and lengths near the origin are true metres (0.55 % off 50 km away).

export const R = 6378137;
export const WORLD = 2 * Math.PI * R; // 40 075 016.686 m

const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

export const lonToMx = (lon) => (lon / 360 + 0.5) * WORLD;
export const latToMy = (lat) => (0.5 - Math.log(Math.tan(Math.PI / 4 + rad(lat) / 2)) / (2 * Math.PI)) * WORLD;
export const mxToLon = (mx) => (mx / WORLD - 0.5) * 360;
export const myToLat = (my) => deg(2 * Math.atan(Math.exp((0.5 - my / WORLD) * 2 * Math.PI)) - Math.PI / 2);

export const tileSize = (z) => WORLD / 2 ** z; // projected metres
export const tileX = (lon, z) => Math.floor((lon / 360 + 0.5) * 2 ** z);
export const tileY = (lat, z) => Math.floor((latToMy(lat) / WORLD) * 2 ** z);
// latitude of a tile row's centre and its scale (true metres per projected metre)
export const tileLat = (z, y) => myToLat((y + 0.5) * tileSize(z));
export const tileCos = (z, y) => Math.cos(rad(tileLat(z, y)));
// size of a tile in true metres (at its centre latitude)
export const tileMeters = (z, y) => tileSize(z) * tileCos(z, y);
export const tileBounds = (z, x, y) => ({ w: mxToLon(x * tileSize(z)), e: mxToLon((x + 1) * tileSize(z)), n: myToLat(y * tileSize(z)), s: myToLat((y + 1) * tileSize(z)) });
export const key = (z, x, y) => `${z}/${x}/${y}`;
export const parent = (z, x, y, pz) => [pz, x >> (z - pz), y >> (z - pz)];

// The levels of the mode. z14 tiles (≈2 km at 35° N) carry everything: terrain, ground textures, buildings,
// labels; coarser tiles carry terrain and generalised ground only, for the distance.
export const ZMAX = 14;
export const ZMIN = 8;
// build unit: one z10 block (16 × 16 z14 tiles, ≈32 km) is built by one worker in one go
export const ZBLOCK = 10;
// vertices per tile side, shared with the neighbours (cells = N − 1)
export const N = 129;
// ground textures per tile: groundA (water, road, rail) and groundB / groundC (land cover, contact shade)
export const TEX = { A: 512, B: 256, coarseA: 256, coarseB: 128 };
// elevation bands per level: 10 m near, coarser (nested: every boundary of a coarse level is one of the finer
// level's) in the distance, where they keep the triangle count down
export const BAND = { 14: 10, 13: 20, 12: 40, 11: 80, 10: 160, 9: 320, 8: 640 };
// heights in the tiles: Uint16 = (h + H_OFFSET) · 10 (0.1 m; −100 … 6453 m, land below sea level survives)
export const H_OFFSET = 100;
// the sea (no elevation data) is stored at this height, under the lowest band boundary (0 m)
export const SEA_H = -2;

// Regions for building part of the country (lon/lat boxes: w, s, e, n). 'japan' is every land tile.
export const REGIONS = {
  japan: [122.9, 20.2, 154.0, 45.6],
  kansai: [134.9, 34.2, 136.2, 35.35], // central Kansai: Kyoto, Osaka, Kobe, Nara, Ōtsu, Wakayama city
  kinki: [134.2, 33.4, 136.95, 35.8], // all of the Kinki prefectures (the Geofabrik 'kansai' extract)
  kyoto: [135.55, 34.85, 135.95, 35.15],
  kanto: [138.9, 34.85, 140.9, 36.4],
  tokyo: [139.5, 35.5, 139.95, 35.85],
  fuji: [138.5, 35.2, 139.0, 35.55],
};

// tiles of zoom z overlapping a lon/lat box
export function tilesInBox([w, s, e, n], z) {
  const out = [];
  const x0 = tileX(w, z), x1 = tileX(e, z), y0 = tileY(n, z), y1 = tileY(s, z);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) out.push([x, y]);
  return out;
}
