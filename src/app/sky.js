// Light and sky: fixed looks (day, golden hour, night) and "Kyoto time", where the sun follows its real
// position over Kyoto for the simulated date and time (so shadows turn through the day and the city lights
// come on at dusk).

import * as THREE from 'three';

const KYOTO = { lat: 35.01, lon: 135.75 };
const rad = Math.PI / 180;

// solar azimuth (degrees from north, clockwise) and elevation (degrees) — NOAA-style low-precision formula
export function sunPosition(ms, lat = KYOTO.lat, lon = KYOTO.lon) {
  const d = ms / 86400000 + 2440587.5 - 2451545.0;
  const g = ((357.529 + 0.98560028 * d) % 360) * rad;
  const q = (280.459 + 0.98564736 * d) % 360;
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad;
  const e = (23.439 - 0.00000036 * d) * rad;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const gmst = (18.697374558 + 24.06570982441908 * d) % 24;
  const H = ((gmst * 15 + lon) * rad - ra);
  const phi = lat * rad;
  const el = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  const az = Math.atan2(-Math.sin(H), Math.tan(dec) * Math.cos(phi) - Math.sin(phi) * Math.cos(H));
  return { az: ((az / rad) % 360 + 360) % 360, el: el / rad };
}

// keyframes by sun elevation; colours are sRGB hex
const KEYS = [
  { el: -14, sun: '#93a8ff', sunI: 0.36, sky: '#283b6a', ground: '#100e14', hemiI: 0.4, top: '#060a17', bottom: '#1c2134', night: 1, env: 0.05 },
  { el: -5, sun: '#c48fc0', sunI: 0.35, sky: '#5a6ca4', ground: '#2c2b3a', hemiI: 0.72, top: '#1f2f5c', bottom: '#94799e', night: 0.8, env: 0.12 },
  { el: 1, sun: '#ff9466', sunI: 1.25, sky: '#b6b6d0', ground: '#7a6a66', hemiI: 0.92, top: '#7c8fc2', bottom: '#f2b79c', night: 0.3, env: 0.25 },
  { el: 9, sun: '#ffc68e', sunI: 2.5, sky: '#efdcc8', ground: '#b9a58f', hemiI: 1.05, top: '#d9dfe9', bottom: '#f6e3cf', night: 0, env: 0.3 },
  { el: 25, sun: '#fff3e3', sunI: 2.85, sky: '#f4f6fa', ground: '#cdc6bb', hemiI: 1.2, top: '#dde3ea', bottom: '#ece8e2', night: 0, env: 0.35 },
];
const C = (h) => new THREE.Color(h);

export const LIGHTS = {
  day: { label: '昼', en: 'Day', az: 300, el: 33 },
  golden: { label: '夕', en: 'Golden hour', az: 255, el: 6 },
  night: { label: '夜', en: 'Night', az: 160, el: -16 },
  live: { label: '今', en: 'Kyoto time' },
};

// blend the keyframes for a sun elevation
export function lightingFor(az, el) {
  let i = 0;
  while (i < KEYS.length - 2 && el > KEYS[i + 1].el) i++;
  const a = KEYS[i], b = KEYS[i + 1];
  const t = THREE.MathUtils.clamp((el - a.el) / (b.el - a.el), 0, 1);
  const mix = (p) => C(a[p]).lerp(C(b[p]), t);
  const num = (p) => a[p] + (b[p] - a[p]) * t;
  // direct light: the sun while it is up, the moon (high in the south-east) once it is dark. It fades out and
  // back in around the horizon, so the shadows never jump from one direction to the other on the way.
  const smooth = (a, b, x) => { const u = THREE.MathUtils.clamp((x - a) / (b - a), 0, 1); return u * u * (3 - 2 * u); };
  const sunSide = el > -1.2;
  const fade = sunSide ? smooth(-1.2, 3.5, el) : smooth(-1.2, -7, el);
  return {
    az: sunSide ? az : 150, el: sunSide ? Math.max(el, 4) : 40,
    sunColor: mix('sun'), sunI: num('sunI') * fade, hemiSky: mix('sky'), hemiGround: mix('ground'), hemiI: num('hemiI'),
    top: mix('top'), bottom: mix('bottom'), night: num('night'), env: num('env'),
  };
}

// vertical gradient used as the scene background
export class SkyTexture {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 4; this.canvas.height = 256;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.key = '';
  }
  set(top, bottom) {
    const k = top.getHexString() + bottom.getHexString();
    if (k === this.key) return;
    this.key = k;
    const g = this.canvas.getContext('2d');
    const grd = g.createLinearGradient(0, 0, 0, 256);
    grd.addColorStop(0, `#${top.getHexString()}`);
    grd.addColorStop(0.55, `#${top.clone().lerp(bottom, 0.6).getHexString()}`);
    grd.addColorStop(1, `#${bottom.getHexString()}`);
    g.fillStyle = grd;
    g.fillRect(0, 0, 4, 256);
    this.texture.needsUpdate = true;
  }
}
