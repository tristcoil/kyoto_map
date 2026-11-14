// Map extent and projection, shared by the data scripts. Keep in sync with src/geo.js.
//
// Local equirectangular projection around the map centre, 1 unit = 1 metre:
//   +x = east, +z = south (three.js convention: north is -z), y = up.

export const BBOX = { s: 34.955, w: 135.655, n: 35.065, e: 135.815 };
export const LAT0 = 35.01;
export const LON0 = 135.735;

const rad = (d) => (d * Math.PI) / 180;
// metres per degree at LAT0 (WGS84 series expansion)
export const M_LAT = 111132.954 - 559.822 * Math.cos(2 * rad(LAT0)) + 1.175 * Math.cos(4 * rad(LAT0));
export const M_LON = 111412.84 * Math.cos(rad(LAT0)) - 93.5 * Math.cos(3 * rad(LAT0)) + 0.118 * Math.cos(5 * rad(LAT0));

export const toX = (lon) => (lon - LON0) * M_LON;
export const toZ = (lat) => -(lat - LAT0) * M_LAT;
export const toLon = (x) => LON0 + x / M_LON;
export const toLat = (z) => LAT0 - z / M_LAT;

// The model's rectangle (metres). Slightly inside BBOX so data always covers it.
export const MAP = { x0: -7300, x1: 7300, z0: -6100, z1: 6100 };
export const MAP_W = MAP.x1 - MAP.x0; // 14600
export const MAP_H = MAP.z1 - MAP.z0; // 12200

// Elevation grid (vertices) and the fine raster used for masks.
export const DEM_CELL = 20;
export const DEM_NX = MAP_W / DEM_CELL + 1; // 731
export const DEM_NZ = MAP_H / DEM_CELL + 1; // 611
export const FINE = 2; // metres per pixel of the working masks
export const FINE_W = MAP_W / FINE; // 7300
export const FINE_H = MAP_H / FINE; // 6100
export const TEX = 4; // metres per pixel of the ground textures
export const TEX_W = MAP_W / TEX; // 3650
export const TEX_H = MAP_H / TEX; // 3050

export const bboxStr = `${BBOX.s},${BBOX.w},${BBOX.n},${BBOX.e}`;
