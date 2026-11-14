// Map projection, kept in sync with scripts/lib/geo.mjs. 1 unit = 1 m; +x east, +z south, y up.

export const BBOX = { s: 34.955, w: 135.655, n: 35.065, e: 135.815 };
export const LAT0 = 35.01;
export const LON0 = 135.735;
const rad = (d) => (d * Math.PI) / 180;
export const M_LAT = 111132.954 - 559.822 * Math.cos(2 * rad(LAT0)) + 1.175 * Math.cos(4 * rad(LAT0));
export const M_LON = 111412.84 * Math.cos(rad(LAT0)) - 93.5 * Math.cos(3 * rad(LAT0)) + 0.118 * Math.cos(5 * rad(LAT0));
export const toX = (lon) => (lon - LON0) * M_LON;
export const toZ = (lat) => -(lat - LAT0) * M_LAT;
export const toLon = (x) => LON0 + x / M_LON;
export const toLat = (z) => LAT0 - z / M_LAT;
export const MAP = { x0: -7300, x1: 7300, z0: -6100, z1: 6100 };
