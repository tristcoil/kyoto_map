// Train simulator: lines along their real tracks, trains moving to the timetable in Japan time.
//
// Every trip is a list of stops [station, arrival, departure] (seconds of the service day). Between two stops a
// train accelerates, cruises and brakes so that it leaves and arrives exactly on time; at a stop it dwells.
// Trains run on the left track (as in Japan), each car following the curve of the line. Underground sections
// (the subway, Keihan and Hankyu under central Kyoto) are drawn in x-ray: dashed line, see-through cars.

import * as THREE from 'three';
import { useShared } from '../render/shared.js';

const ACC = 0.8, DEC = 0.9; // m/s²
const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const F_TUNNEL = 1;

// ---------------------------------------------------------------- Japan time and service days
// National holidays (and the subway's year-end holiday timetable, 12/30–1/3) for the timetable day type.
const HOLIDAYS = new Set([
  '2026-01-01', '2026-01-02', '2026-01-03', '2026-01-12', '2026-02-11', '2026-02-23', '2026-03-20', '2026-04-29', '2026-05-03', '2026-05-04',
  '2026-05-05', '2026-05-06', '2026-07-20', '2026-08-11', '2026-09-21', '2026-09-22', '2026-09-23', '2026-10-12', '2026-11-03', '2026-11-23',
  '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-11', '2027-02-11', '2027-02-23', '2027-03-21', '2027-03-22',
  '2027-04-29', '2027-05-03', '2027-05-04', '2027-05-05', '2027-07-19', '2027-08-11', '2027-09-20', '2027-09-23', '2027-10-11', '2027-11-03',
  '2027-11-23', '2027-12-30', '2027-12-31',
]);
const pad = (n) => String(n).padStart(2, '0');
// a service day runs from 03:00 to 27:00 Japan time
export function serviceDay(ms) {
  const j = new Date(ms + 9 * 3600e3);
  let secs = j.getUTCHours() * 3600 + j.getUTCMinutes() * 60 + j.getUTCSeconds() + j.getUTCMilliseconds() / 1000;
  let d = new Date(Date.UTC(j.getUTCFullYear(), j.getUTCMonth(), j.getUTCDate()));
  if (secs < 3 * 3600) { d = new Date(d.getTime() - 86400e3); secs += 86400; }
  const iso = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const dow = d.getUTCDay();
  const holiday = dow === 0 || dow === 6 || HOLIDAYS.has(iso);
  return { iso, dow, month: d.getUTCMonth() + 1, holiday, secs, dayStartMs: d.getTime() - 9 * 3600e3 };
}
export const hhmm = (s) => { s = Math.floor(s); const h = Math.floor(s / 3600); return `${h % 24}:${pad(Math.floor(s / 60) % 60)}`; };
export const hhmmss = (s) => `${hhmm(s)}:${pad(Math.floor(s) % 60)}`;

// ---------------------------------------------------------------- motion between two stops
// distance travelled after τ seconds of a T-second run over D metres; mode: 0 stop→stop, 1 edge→stop, 2 stop→edge
function travelled(D, T, tau, mode) {
  if (T <= 0) return D;
  tau = Math.min(Math.max(tau, 0), T);
  const c = mode === 0 ? 1 / (2 * ACC) + 1 / (2 * DEC) : mode === 1 ? 1 / (2 * DEC) : 1 / (2 * ACC);
  const disc = T * T - 4 * c * D;
  const v = disc >= 0 ? (T - Math.sqrt(disc)) / (2 * c) : T / (2 * c);
  const ta = mode === 1 ? 0 : v / ACC, tb = mode === 2 ? 0 : v / DEC;
  const dA = mode === 1 ? 0 : 0.5 * ACC * ta * ta;
  let s;
  if (tau < ta) s = 0.5 * ACC * tau * tau;
  else if (tau <= T - tb) s = dA + v * (tau - ta);
  else { const r = T - tau; s = D - (mode === 2 ? 0 : 0.5 * DEC * r * r); }
  return Math.min(D, Math.max(0, s * (D / Math.max(1e-6, dA + v * (T - ta - tb) + (mode === 2 ? 0 : 0.5 * DEC * tb * tb)))));
}
function speedAt(D, T, tau, mode) {
  const e = 0.5;
  return Math.abs(travelled(D, T, tau + e, mode) - travelled(D, T, tau - e, mode)) / (2 * e);
}

// ---------------------------------------------------------------- liveries
// Each line's trains in their real colours: [body, lower body, stripe]. Lines without an entry are stainless
// cars with a stripe in the line's map colour, so a train can be matched to its line on the map.
const LIVERY = {
  hankyu: ['#6b1d27', '#6b1d27', '#e8dcc2'], // Hankyu maroon, ivory roof edge
  'hankyu-arashiyama': ['#6b1d27', '#6b1d27', '#e8dcc2'],
  kintetsu: ['#f1f0ec', '#c8202f', '#c8202f'], // silky white over marine red
  keihan: ['#eef1ec', '#1f6b45', '#8dc63f'], // white, Keihan green, light green line
  shinkansen: ['#f6f7f8', '#f6f7f8', '#1d4fa0'], // N700: white with the blue stripe
  randen: ['#5d2c79', '#5d2c79', '#c9a24a'], // Kyoto purple (京紫)
  'randen-kitano': ['#5d2c79', '#5d2c79', '#c9a24a'],
  eizan: ['#efe9dc', '#4f9a3a', '#4f9a3a'],
  torokko: ['#b8452c', '#3b2a20', '#e8c547'], // the retro romantic train
  'jr-sagano': ['#ebe4d3', '#ebe4d3', '#9b2d6e'], 'jr-nara': ['#ebe4d3', '#ebe4d3', '#7a4b32'], // 221 series ivory
};
const STAINLESS = '#dfe2e5';

// 0 close … 1 far: cars take the colour of their line, end details (windscreens, headlights) fade out so no end
// of a train stands out from the rest of it, and roofs turn into light tiles that separate the cars
const FAR = { value: 0 };
function carMaterial() {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5, metalness: 0.08 });
  m.onBeforeCompile = (sh) => {
    useShared(sh);
    sh.uniforms.uFar = FAR;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aLower; attribute vec3 aStripe; attribute vec3 aLine; attribute vec2 aEnds;\nvarying vec3 vLocal; varying vec3 vObjN; varying vec3 vLower; varying vec3 vStripe; varying vec3 vLine; varying vec2 vEnds;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLocal = position; vObjN = normal; vLower = aLower; vStripe = aStripe; vLine = aLine; vEnds = aEnds;');
    // local car: x along the car (-0.5…0.5), y up (0…1), z across; ends: which end leads (+1/-1) or trails
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uFar;\nvarying vec3 vLocal; varying vec3 vObjN; varying vec3 vLower; varying vec3 vStripe; varying vec3 vLine; varying vec2 vEnds;\nfloat glass; float headL; float tailL;')
      .replace('#include <color_fragment>', `#include <color_fragment>
glass = 0.0; headL = 0.0; tailL = 0.0;
float y = vLocal.y;
float near = 1.0 - uFar;
bool side = abs(vObjN.z) > 0.55, endF = abs(vObjN.x) > 0.55, roof = vObjN.y > 0.55;
float endSign = sign(vLocal.x);
bool front = endF && vEnds.x != 0.0 && endSign == vEnds.x;
bool back = endF && vEnds.y != 0.0 && endSign == vEnds.y;
vec3 body = mix(diffuseColor.rgb, vLine, uFar * 0.9);
vec3 c = body;
if (y < 0.4) c = mix(vLower, vLine, uFar * 0.9);
if (y > 0.4 && y < 0.47) c = mix(vStripe, vLine, uFar);
if (y < 0.1) c = vec3(0.17, 0.18, 0.2);
if (roof) c = mix(vec3(0.8, 0.81, 0.83), mix(vLine, vec3(1.0), 0.55), uFar);
if (side && y > 0.52 && y < 0.8) {
  // windows with pillars between them (by day they melt into the body when far away)
  float w = fract(vLocal.x * 5.0 + 0.5);
  if (w > 0.1 && w < 0.9) { c = mix(vec3(0.13, 0.16, 0.2), body * 0.78, uFar * (1.0 - uNight)); glass = 1.0; }
}
if (endF && y > 0.15) c = body * 0.82; // car ends: gangways, and cab fronts seen from afar
if ((front || back) && y > 0.52 && y < 0.82 && abs(vLocal.z) < 0.42) { c = mix(vec3(0.1, 0.12, 0.15), body * 0.82, uFar); glass = 0.6 * near; }
if ((front || back) && y > 0.18 && y < 0.3 && abs(vLocal.z) > 0.2 && abs(vLocal.z) < 0.4) { if (front) headL = near; else tailL = near; }
diffuseColor.rgb = c;`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
totalEmissiveRadiance += vec3(1.0, 0.9, 0.72) * glass * uNight * 1.4;
totalEmissiveRadiance += vec3(1.0, 0.97, 0.9) * headL * (0.25 + uNight * 3.0);
totalEmissiveRadiance += vec3(1.0, 0.12, 0.08) * tailL * (0.2 + uNight * 2.5);`);
  };
  m.customProgramCacheKey = () => 'train-livery-v3';
  return m;
}
// a car body: straight sides, a rounded roof; x along the car, y up from the rails, z across (unit size)
function carGeometry(nose = false) {
  const sh = new THREE.Shape();
  sh.moveTo(-0.5, 0); sh.lineTo(0.5, 0); sh.lineTo(0.5, 0.8); sh.lineTo(0.43, 0.94); sh.lineTo(0.3, 1.0);
  sh.lineTo(-0.3, 1.0); sh.lineTo(-0.43, 0.94); sh.lineTo(-0.5, 0.8); sh.closePath();
  const g = new THREE.ExtrudeGeometry(sh, { depth: 1, bevelEnabled: false, steps: nose ? 10 : 1 });
  g.translate(0, 0, -0.5);
  g.rotateY(Math.PI / 2); // extrusion (z) becomes the car's length (x); the profile spans z × y
  const pos = g.attributes.position;
  if (nose) {
    // Shinkansen: the front third tapers into a long duck-bill nose
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const t = Math.max(0, (x - 0.1) / 0.4);
      if (t <= 0) continue;
      const k = t * t;
      pos.setY(i, pos.getY(i) * (1 - 0.62 * k) + 0.06 * k);
      pos.setZ(i, pos.getZ(i) * (1 - 0.35 * k));
    }
  }
  g.computeVertexNormals();
  return g;
}
function liveryAttrs(g, n) {
  g.setAttribute('aLower', new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage));
  g.setAttribute('aStripe', new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage));
  g.setAttribute('aLine', new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage));
  g.setAttribute('aEnds', new THREE.InstancedBufferAttribute(new Float32Array(n * 2), 2).setUsage(THREE.DynamicDrawUsage));
  return g;
}

// constant on-screen width ribbon (dashed where uDash > 0)
const RIB_VERT = /* glsl */ `
  attribute vec3 aDir; attribute float aSide; attribute float aDist;
  uniform float uWidth; varying float vDist;
  void main() {
    vec3 n = normalize(vec3(-aDir.z, 0.0, aDir.x));
    vDist = aDist;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position + n * aSide * uWidth * 0.5, 1.0);
  }`;
const RIB_FRAG = /* glsl */ `
  uniform vec3 uColor; uniform float uOpacity; uniform float uDash; varying float vDist;
  void main() {
    if (uDash > 0.0 && fract(vDist / uDash) > 0.55) discard;
    gl_FragColor = vec4(uColor, uOpacity);
  }`;

// ---------------------------------------------------------------- the railway
export class Railway {
  constructor(scene, terrain, data) {
    this.scene = scene; this.terrain = terrain; this.data = data;
    this.group = new THREE.Group();
    this.group.name = 'railway';
    scene.add(this.group);
    this.types = data.types; this.dests = data.dests; this.names = data.names;
    this.lines = data.lines.map((L) => this.prepareLine(L));
    this.ribbons = [];
    for (const line of this.lines) this.buildRibbons(line);
    this.buildStations();
    // cars: solid above ground (in their liveries), see-through underground; Shinkansen ends get a nose
    const maxCars = 2600;
    this.solid = new THREE.InstancedMesh(liveryAttrs(carGeometry(), maxCars), carMaterial(), maxCars);
    this.nose = new THREE.InstancedMesh(liveryAttrs(carGeometry(true), 64), this.solid.material, 64);
    this.ghost = new THREE.InstancedMesh(carGeometry(), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.62, depthTest: false, depthWrite: false }), maxCars);
    this.ghost.renderOrder = 6;
    this.ghost.userData.noAO = true;
    for (const m of [this.solid, this.nose, this.ghost]) {
      m.castShadow = false; m.receiveShadow = true; // the shadow map is cached; moving cars stay out of it
      m.frustumCulled = false;
      m.count = 0;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.setColorAt(0, new THREE.Color());
      m.instanceColor.setUsage(THREE.DynamicDrawUsage);
      this.group.add(m);
    }
    this.livery = this.lines.map((l) => (LIVERY[l.id] || [STAINLESS, STAINLESS, l.color]).map((h) => new THREE.Color(h)));
    // far away, every train is also a dot (like a live transit map)
    const MAXT = 500;
    const dg = new THREE.BufferGeometry();
    dg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAXT * 3), 3).setUsage(THREE.DynamicDrawUsage));
    dg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(MAXT * 3), 3).setUsage(THREE.DynamicDrawUsage));
    dg.setAttribute('aDir', new THREE.BufferAttribute(new Float32Array(MAXT * 3), 3).setUsage(THREE.DynamicDrawUsage));
    dg.setAttribute('aBig', new THREE.BufferAttribute(new Float32Array(MAXT), 1).setUsage(THREE.DynamicDrawUsage));
    // Far away, a train is a round marker in its line's colour with a white chevron for its heading, the usual
    // vehicle marker of transit maps. Round on purpose: an elongated shape with a distinct "front" end reads badly.
    this.dots = new THREE.Points(dg, new THREE.ShaderMaterial({
      uniforms: { uSize: { value: 16 }, uAlpha: { value: 1 }, uRes: { value: new THREE.Vector2(1, 1) } },
      vertexShader: `attribute vec3 color; attribute vec3 aDir; attribute float aBig;
        uniform float uSize; uniform vec2 uRes;
        varying vec3 vC; varying vec2 vAx; varying float vPx;
        void main() {
          vC = color;
          vec4 a = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          vec4 b = projectionMatrix * modelViewMatrix * vec4(position + aDir * 40.0, 1.0);
          vec2 d = (b.xy / b.w - a.xy / a.w) * uRes;             // heading on screen in pixels, y up
          vec2 ax = length(d) > 1e-6 ? normalize(d) : vec2(1.0, 0.0);
          float size = uSize * (1.0 + aBig * 0.4);
          // a little to the left of the heading (trains in Japan keep left), so two trains meeting sit side by side
          a.xy += vec2(-ax.y, ax.x) * size * 0.3 * 2.0 / uRes * a.w;
          vAx = vec2(ax.x, -ax.y);                                // gl_PointCoord runs y down
          vPx = size;
          gl_Position = a;
          gl_PointSize = size;
        }`,
      fragmentShader: `uniform float uAlpha; varying vec3 vC; varying vec2 vAx; varying float vPx;
        float seg(vec2 p, vec2 a, vec2 b) { vec2 pa = p - a, ba = b - a; return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0)); }
        void main() {
          vec2 p = (gl_PointCoord - 0.5) * 2.0;
          float px = 2.0 / vPx;                                   // one pixel in these units
          float r = length(p);
          float R = 1.0 - 1.6 * px;                               // the disc; outside it a soft 1.5 px shadow
          if (r > 1.0) discard;
          vec2 q = vec2(dot(p, vAx), dot(p, vec2(-vAx.y, vAx.x))); // along the heading, across
          float chev = min(seg(q, vec2(-0.2, 0.4), vec2(0.27, 0.0)), seg(q, vec2(-0.2, -0.4), vec2(0.27, 0.0))) - 0.12;
          vec3 c = mix(vC, vec3(1.0), 1.0 - smoothstep(-0.5 * px, 0.5 * px, chev));
          c = mix(c, vec3(1.0), smoothstep(R - 1.5 * px - 0.5 * px, R - 1.5 * px + 0.5 * px, r)); // white rim
          float disc = 1.0 - smoothstep(R - 0.5 * px, R + 0.5 * px, r);
          float shade = (1.0 - smoothstep(R, 1.0, r)) * 0.22;
          float a = disc + shade * (1.0 - disc);
          gl_FragColor = vec4(c * disc / max(a, 1e-4), uAlpha * a);
        }`,
      transparent: true, depthTest: false, depthWrite: false,
    }));
    // sizes in screen pixels, whatever the render scale (dynamic resolution) is
    const vp = new THREE.Vector4();
    this.dots.onBeforeRender = (renderer) => {
      renderer.getCurrentViewport(vp);
      const u = this.dots.material.uniforms;
      u.uRes.value.set(vp.z, vp.w);
      u.uSize.value = 16 * (vp.z / Math.max(1, window.innerWidth));
    };
    this.dots.frustumCulled = false;
    this.dots.renderOrder = 8;
    this.dots.userData.noAO = true;
    this.group.add(this.dots);
    this.active = []; // trains on the model now: { trip, line, s, dirSign, stopIdx, ... }
    this.visible = true;
    this.dayKey = 'wk';
    this.followed = null;
    this.tmp = { m: new THREE.Matrix4(), q: new THREE.Quaternion(), p: new THREE.Vector3(), sc: new THREE.Vector3(), c: new THREE.Color(), up: new THREE.Vector3(0, 1, 0) };
    this.lineColors = this.lines.map((l) => new THREE.Color(l.color));
  }

  prepareLine(L) {
    const n = L.path.length / 3;
    const X = new Float32Array(n), Z = new Float32Array(n), Y = new Float32Array(n), S = new Float32Array(n), Fl = new Uint8Array(n);
    for (let i = 0; i < n; i++) { X[i] = L.path[i * 3]; Z[i] = L.path[i * 3 + 1]; Fl[i] = L.path[i * 3 + 2]; }
    for (let i = 1; i < n; i++) S[i] = S[i - 1] + Math.hypot(X[i] - X[i - 1], Z[i] - Z[i - 1]);
    this.groundProfile(X, Z, S, Y);
    const stations = L.stations.map((st) => ({ ...st, under: !!st.under }));
    for (const st of stations) { const p = this.pointAt({ X, Z, Y, S }, st.s); st.x = p.x; st.z = p.z; st.y = p.y; st.dx = p.dx; st.dz = p.dz; }
    return { ...L, X, Z, Y, S, Fl, n, length: S[n - 1], stations };
  }

  // track height along a line, into Y: on the drawn ground, ramping over terrace steps instead of jumping
  groundProfile(X, Z, S, Y) {
    const n = X.length;
    const raw = new Float32Array(n);
    for (let i = 0; i < n; i++) raw[i] = this.terrain.surfaceY(X[i], Z[i]);
    for (let i = 0; i < n; i++) {
      let s = 0, w = 0;
      for (let j = i; j >= 0 && S[i] - S[j] < 90; j--) { s += raw[j]; w++; }
      for (let j = i + 1; j < n && S[j] - S[i] < 90; j++) { s += raw[j]; w++; }
      Y[i] = Math.max(raw[i], s / w) + 0.4;
    }
  }

  // after the ground changed shape (Terrain: Steps | Smooth): tracks, ribbons and stations on the new surface.
  // Station records change in place (the station labels hold them); the cars follow line.Y every frame.
  reground() {
    for (const line of this.lines) {
      this.groundProfile(line.X, line.Z, line.S, line.Y);
      for (const st of line.stations) st.y = this.pointAt(line, st.s).y;
    }
    for (const r of this.ribbons) { this.group.remove(r); r.geometry.dispose(); r.material.dispose(); }
    this.ribbons = [];
    for (const line of this.lines) this.buildRibbons(line); // their width is set again by the next update()
    if (this.stationMesh) { this.group.remove(this.stationMesh); this.stationMesh.geometry.dispose(); this.stationMesh.material.dispose(); }
    this.buildStations();
  }

  // position, height and heading at chainage s
  pointAt(line, s) {
    const { X, Z, Y, S } = line;
    const n = S.length;
    if (s <= 0) s = 0;
    if (s >= S[n - 1]) s = S[n - 1];
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (S[m] <= s) lo = m; else hi = m; }
    const seg = S[hi] - S[lo] || 1e-6, t = (s - S[lo]) / seg;
    const dx = (X[hi] - X[lo]) / seg, dz = (Z[hi] - Z[lo]) / seg;
    return { x: X[lo] + (X[hi] - X[lo]) * t, z: Z[lo] + (Z[hi] - Z[lo]) * t, y: Y[lo] + (Y[hi] - Y[lo]) * t, dx, dz, i: lo };
  }

  buildRibbons(line) {
    // split the path into surface / underground runs
    const runs = [];
    let cur = null;
    for (let i = 0; i < line.n; i++) {
      const under = (line.Fl[i] & F_TUNNEL) !== 0;
      if (!cur || cur.under !== under) { if (cur) cur.idx.push(i); cur = { under, idx: [] }; runs.push(cur); }
      cur.idx.push(i);
    }
    for (const r of runs) {
      if (r.idx.length < 2) continue;
      const pos = [], dir = [], side = [], dist = [], idx = [];
      r.idx.forEach((i, k) => {
        const a = Math.max(0, i - 1), b = Math.min(line.n - 1, i + 1);
        const dx = line.X[b] - line.X[a], dz = line.Z[b] - line.Z[a], l = Math.hypot(dx, dz) || 1;
        for (const sd of [-1, 1]) { pos.push(line.X[i], line.Y[i] + (r.under ? 2 : 1.2), line.Z[i]); dir.push(dx / l, 0, dz / l); side.push(sd); dist.push(line.S[i]); }
        if (k > 0) { const o = (k - 1) * 2; idx.push(o, o + 2, o + 1, o + 1, o + 2, o + 3); }
      });
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('aDir', new THREE.Float32BufferAttribute(dir, 3));
      g.setAttribute('aSide', new THREE.Float32BufferAttribute(side, 1));
      g.setAttribute('aDist', new THREE.Float32BufferAttribute(dist, 1));
      g.setIndex(idx);
      const mat = new THREE.ShaderMaterial({
        vertexShader: RIB_VERT, fragmentShader: RIB_FRAG, transparent: true, depthWrite: false, depthTest: !r.under, side: THREE.DoubleSide,
        uniforms: { uColor: { value: new THREE.Color(line.color) }, uOpacity: { value: r.under ? 0.7 : 0.85 }, uWidth: { value: 4 }, uDash: { value: r.under ? 30 : 0 } },
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      });
      const mesh = new THREE.Mesh(g, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = r.under ? 5 : 2;
      mesh.userData.noAO = true;
      mesh.userData.under = r.under;
      this.group.add(mesh);
      this.ribbons.push(mesh);
    }
  }

  buildStations() {
    // platforms beside surface stations, entrance kiosks above underground ones
    const pos = [], col = [];
    const box = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
    const bp = box.attributes.position;
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3();
    const add = (x, y, z, l, h, w, yaw, rgb) => {
      m4.compose(new THREE.Vector3(x, y + h / 2, z), q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(l, h, w));
      for (let i = 0; i < bp.count; i++) { v.fromBufferAttribute(bp, i).applyMatrix4(m4); pos.push(v.x, v.y, v.z); col.push(rgb.r, rgb.g, rgb.b); }
    };
    const grey = new THREE.Color('#d9d6d0'), white = new THREE.Color('#f7f6f3');
    this.stationList = [];
    this.lines.forEach((line, li) => {
      const lc = new THREE.Color(line.color);
      line.stations.forEach((st, si) => {
        if (st.edge) return;
        const yaw = -Math.atan2(st.dz, st.dx);
        if (st.under) {
          add(st.x + 14, this.terrain.surfaceY(st.x, st.z), st.z + 6, 5, 3.4, 4, yaw, lc);
          add(st.x + 14, this.terrain.surfaceY(st.x, st.z) + 3.4, st.z + 6, 5.8, 0.6, 4.8, yaw, white);
        } else {
          const len = Math.max(30, line.cars * line.carLen * (line.kind === 'shinkansen' ? 1 : 1.02));
          add(st.x, st.y - 0.4, st.z, len, 1.4, line.kind === 'tram' ? 3 : 7, yaw, grey);
          add(st.x, st.y + 4.2, st.z, len * 0.8, 0.5, line.kind === 'tram' ? 3.4 : 8, yaw, white);
        }
        this.stationList.push({ li, si, st, line });
      });
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.computeVertexNormals();
    const smat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, flatShading: true });
    smat.onBeforeCompile = (sh) => {
      useShared(sh);
      sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
totalEmissiveRadiance += diffuseColor.rgb * uNight * 0.6;`);
    };
    this.stationMesh = new THREE.Mesh(g, smat);
    this.stationMesh.castShadow = true; this.stationMesh.receiveShadow = true;
    this.group.add(this.stationMesh);
  }

  setVisible(v) { this.visible = v; this.group.visible = v; }

  // ------------------------------------------------------------ simulation
  // state of one trip at time t (service seconds), or null when it isn't on the model
  tripState(trip, t) {
    const n = (trip.length - 6) / 3;
    const st = (k) => trip[6 + k * 3], arr = (k) => trip[7 + k * 3], dep = (k) => trip[8 + k * 3];
    const line = this.lines[trip[0]];
    const firstEdge = !!line.stations[st(0)].edge, lastEdge = !!line.stations[st(n - 1)].edge;
    const t0 = firstEdge ? dep(0) : dep(0) - 75;
    const t1 = lastEdge ? arr(n - 1) : dep(n - 1);
    if (t < t0 || t > t1) return null;
    for (let k = 0; k < n; k++) {
      const a = arr(k) < 0 ? t0 : arr(k), d = dep(k) < 0 ? t1 : dep(k);
      if (t >= a && t <= d) return { line, k, s: line.stations[st(k)].s, moving: false, speed: 0, next: k + 1 < n ? k + 1 : -1 };
      if (k + 1 < n && t > d && t < arr(k + 1)) {
        const s0 = line.stations[st(k)].s, s1 = line.stations[st(k + 1)].s;
        const D = Math.abs(s1 - s0), T = arr(k + 1) - d;
        const mode = line.stations[st(k)].edge ? 1 : line.stations[st(k + 1)].edge ? 2 : 0;
        const x = travelled(D, T, t - d, mode);
        return { line, k, s: s0 + Math.sign(s1 - s0) * x, moving: true, speed: speedAt(D, T, t - d, mode), next: k + 1 };
      }
    }
    return null;
  }

  update(t, dayKey, { month = 11, dow = 4 } = {}, camDist = 3000) {
    if (!this.visible) return;
    const trips = this.data.trips[dayKey];
    this.dayKey = dayKey;
    const { m, q, p, sc, up } = this.tmp;
    let ns = 0, ng = 0;
    const active = [];
    const torokkoOff = dow === 3 || month < 3; // Sagano Romantic Train: closed on Wednesdays and in Jan–Feb
    // Three ranges, one look at a time. Close: true proportions in the real liveries. Middle: a little larger than
    // life in the line's colour, with wider gaps between the cars so a train reads as a chain of cars. Far: the
    // cars sink flat into the line as round markers take over, so a marker never sits on a standing train.
    const big = Math.min(2.6, Math.max(1, camDist / 800));
    FAR.value = Math.min(1, Math.max(0, (camDist - 700) / 1300));
    const show = 1 - smoothstep(2900, 3500, camDist);
    const gap = 0.9 + (big - 1) * 1.8;
    const LA = this.solid.geometry.attributes, NA = this.nose.geometry.attributes;
    let nn = 0;
    for (let ti = 0; ti < trips.length; ti++) {
      const trip = trips[ti];
      if (trip[5] && torokkoOff) continue;
      const s = this.tripState(trip, t);
      if (!s) continue;
      const line = s.line;
      const dirSign = trip[1] === 0 ? 1 : -1;
      const cars = trip[4];
      const carLen = line.carLen;
      const W = (line.kind === 'shinkansen' ? 3.4 : line.kind === 'tram' ? 2.5 : 2.9) * big;
      const H = (line.kind === 'tram' ? 3.5 : line.kind === 'shinkansen' ? 3.6 : 3.8) * Math.min(big, 2) * Math.max(0.05, show);
      const color = this.lineColors[trip[0]];
      const [body, lower, stripe] = this.livery[trip[0]];
      const bodyC = this.followed === ti ? this.tmp.c.copy(body).lerp(new THREE.Color(1, 1, 1), 0.3) : body;
      for (let c = 0; show > 0 && c < cars; c++) {
        const sc_ = s.s + dirSign * ((cars / 2 - c - 0.5) * carLen);
        if (sc_ < 0 || sc_ > line.length) continue;
        const pt = this.pointAt(line, sc_);
        const under = (line.Fl[pt.i] & F_TUNNEL) !== 0;
        // left-hand running: offset to the left of the direction of travel
        const hx = pt.dx * dirSign, hz = pt.dz * dirSign;
        const off = line.kind === 'tram' ? 1.4 : 2.1;
        p.set(pt.x + hz * off, pt.y + (under ? 1.5 : 0), pt.z - hx * off);
        // which end of this car leads the train (+1: its +x end, -1: its -x end), and which trails
        const lead = c === 0 ? dirSign : 0, trail = c === cars - 1 ? -dirSign : 0;
        const noseCar = !under && line.kind === 'shinkansen' && (lead || trail) && nn < this.nose.instanceMatrix.count;
        // a nose car is turned so that its nose (+x) points out of the train
        const flip = noseCar && (lead ? lead < 0 : trail < 0);
        q.setFromAxisAngle(up, -Math.atan2(pt.dz, pt.dx) + (flip ? Math.PI : 0));
        sc.set(carLen - gap, H, W);
        m.compose(p, q, sc);
        if (under) {
          if (ng >= this.ghost.instanceMatrix.count) continue;
          this.ghost.setMatrixAt(ng, m);
          this.ghost.setColorAt(ng++, color);
          continue;
        }
        const mesh = noseCar ? this.nose : this.solid, A = noseCar ? NA : LA;
        const k = noseCar ? nn++ : ns++;
        if (k >= mesh.instanceMatrix.count) continue;
        mesh.setMatrixAt(k, m);
        mesh.setColorAt(k, bodyC);
        A.aLower.setXYZ(k, lower.r, lower.g, lower.b);
        A.aStripe.setXYZ(k, stripe.r, stripe.g, stripe.b);
        A.aLine.setXYZ(k, color.r, color.g, color.b);
        A.aEnds.setXY(k, flip ? -lead : lead, flip ? -trail : trail);
      }
      const ctr = this.pointAt(line, s.s);
      active.push({ ti, trip, state: s, x: ctr.x, y: ctr.y, z: ctr.z, dx: ctr.dx * dirSign, dz: ctr.dz * dirSign });
    }
    this.solid.count = ns; this.ghost.count = ng; this.nose.count = nn;
    for (const A of [LA, NA]) A.aLower.needsUpdate = A.aStripe.needsUpdate = A.aLine.needsUpdate = A.aEnds.needsUpdate = true;
    this.ghost.material.opacity = 0.62 * show;
    // far away every train is a marker on its line, like a live transit map
    const dotA = smoothstep(2950, 3350, camDist);
    const da = this.dots.geometry.attributes;
    let nd = 0;
    if (dotA > 0) for (const a of active) {
      if (nd >= da.position.count) break;
      const col = this.lineColors[a.trip[0]];
      da.position.setXYZ(nd, a.x, a.y + 6, a.z); da.color.setXYZ(nd, col.r, col.g, col.b);
      da.aDir.setXYZ(nd, a.dx, 0, a.dz); da.aBig.setX(nd, a.ti === this.followed ? 1 : 0);
      nd++;
    }
    this.dots.geometry.setDrawRange(0, nd);
    da.position.needsUpdate = da.color.needsUpdate = da.aDir.needsUpdate = da.aBig.needsUpdate = true;
    this.dots.material.uniforms.uAlpha.value = dotA;
    for (const mesh of [this.solid, this.nose, this.ghost]) { mesh.instanceMatrix.needsUpdate = true; mesh.instanceColor.needsUpdate = true; }
    this.active = active;
    // ribbons keep a readable width at any zoom
    const w = Math.min(46, Math.max(4.5, camDist * 0.0029));
    for (const r of this.ribbons) r.material.uniforms.uWidth.value = r.userData.under ? w * 0.9 : w;
  }

  // centre of the followed train (the middle car)
  trainCenter(ti, t) {
    const trip = this.data.trips[this.dayKey][ti];
    if (!trip) return null;
    const s = this.tripState(trip, t);
    if (!s) return null;
    const pt = this.pointAt(s.line, s.s);
    return new THREE.Vector3(pt.x, pt.y, pt.z);
  }

  // departures from a station of a line after time t
  departures(li, si, t, n = 8) {
    const out = [];
    for (const dayKey of [this.dayKey]) {
      const trips = this.data.trips[dayKey];
      for (let ti = 0; ti < trips.length; ti++) {
        const trip = trips[ti];
        if (trip[0] !== li) continue;
        const k = (trip.length - 6) / 3;
        for (let j = 0; j < k - 1; j++) {
          if (trip[6 + j * 3] !== si) continue;
          const dep = trip[8 + j * 3];
          if (dep >= t - 20) out.push({ ti, trip, dep, last: false });
        }
      }
    }
    out.sort((a, b) => a.dep - b.dep);
    return out.slice(0, n);
  }

  // the remaining stops of a trip (for the train card)
  stops(trip) {
    const line = this.lines[trip[0]];
    const out = [];
    for (let k = 6; k < trip.length; k += 3) {
      const st = line.stations[trip[k]];
      out.push({ name: st.name, edge: !!st.edge, arr: trip[k + 1], dep: trip[k + 2] });
    }
    return out;
  }

  nameOf(ja) { const r = this.names[ja]; return { ja, kana: r ? r[0] : ja, en: r ? r[1] : ja }; }
}
