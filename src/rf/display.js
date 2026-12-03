// How a coverage simulation is shown: shared uniforms and GLSL for the terrain (outdoors, at street level)
// and the city's buildings (indoors, ground floor). The simulation result is a float texture over the map:
//   r = best server RSRP (dBm), g = best sector + 4096 × (second sector + 1), b = total received power
//   (dBm, all cells; with the traffic model, the neighbours weighted by their load), a = second-best RSRP
//   (dBm). r < −900 means "not simulated here". tSimSec holds per sector: load (0-1), site.

import * as THREE from 'three';

export const SIM = {
  tSim: { value: null },
  tSimAux: { value: null }, // other cells at full load (dBm), overlap counts + 16 × foliage loss, terrain loss, urban excess
  tSimSec: { value: null }, // per sector, 1024 per row: load (0-1), site id
  uSimOn: { value: 0 },
  uSimMode: { value: 1 }, // 1 signal (RSRP), 2 quality (SINR), 3 serving cell, 4 speed, 5 reliability, 6 uplink, 7 cell load
  uSimSize: { value: new THREE.Vector2(1, 1) },
  uSimC: { value: Array.from({ length: 6 }, () => new THREE.Color()) },
  uSimServer: { value: Array.from({ length: 8 }, () => new THREE.Color()) },
  uSimWorst: { value: new THREE.Color() }, // "no service" in the serving-cell map
  uSimA: { value: new THREE.Vector2(0.66, 0.5) }, // fill opacity of the classes, and of the worst class
  uSimPattern: { value: 0 }, // 1: outlines between classes and hatching on the worst class
  uSimE: { value: [0, 0, 0, 0, 0] },
  uSimLoad: { value: 0.5 }, // share of resources busy in neighbour cells (interference)
  uSimNoise: { value: 1e-12 }, // thermal noise per resource element, mW
  uSimBw: { value: 20 }, // MHz, for the speed estimate
  uSimLayers: { value: 2 }, // MIMO layers at high SINR
  uSimMax: { value: 7.41 }, // bit/s/Hz ceiling (256QAM)
  uSimDl: { value: 1 }, // share of time for the downlink (TDD bands)
  // reliability: RSRP threshold (dBm), σ outdoors and indoors (dB), shadowing correlation between sites
  uSimProb: { value: new THREE.Vector4(-110, 8, 9.1, 0.5) },
  // uplink: phone power (dBm), reference signal per resource element (dBm), base-station noise figure +
  // interference rise (dB), share of time for the uplink; bandwidth (Hz) and spectral-efficiency ceiling
  uSimUl: { value: new THREE.Vector4(23, 14.2, 8, 1) },
  uSimUlB: { value: new THREE.Vector2(18e6, 4.87) },
  uSimCause: { value: Array.from({ length: 4 }, () => new THREE.Color()) }, // line of sight, buildings, hills, trees
  uSimBand: { value: Array.from({ length: 10 }, () => new THREE.Color()) }, // one colour per band, by frequency (rf/engine.js BANDS order)
  uSimHideWorst: { value: 0 }, // 1: the worst class is not drawn (one site alone: outside its reach)
  uSimOrigin: { value: new THREE.Vector2(0, 0) }, // map extent (world x0, z0 and size), for the buildings
  uSimExt: { value: new THREE.Vector2(1, 1) },
  // the simulation's own frame in the scene: sim-local xz = scene xz · x + (y, z). Kyoto: (1, 0, 0), the scene is the
  // map. The Japan mode's area keeps its frame while the scene's floating origin moves (src/japan/rf/area.js simFrame)
  uSimFrame: { value: new THREE.Vector3(1, 0, 0) },
  uSimClip: { value: 0 }, // 1: nothing drawn outside the map (an area inside a larger world; Kyoto's map is the whole model)
};

// ---------------------------------------------------------------- colour vision
// Every colour the network layers use, in four versions. "standard" is the original design. The others are
// built for a light map: ordinal ramps step evenly in lightness and stay clear of the city's beige (OKLab dE > 5
// from it after blending), the worst class takes a hue that the viewer can still tell apart, and the fills are
// more opaque so the map underneath does not wash neighbouring classes together. Audited under protanopia,
// deuteranopia and tritanopia (Machado et al. 2009) and in greyscale.
const BLUE5 = ['#002c5e', '#004b97', '#1d6ec9', '#5894e0', '#90baf1']; // OKLCH L 0.30 … 0.78, hue 255
// viridis at ten even steps: ordered by lightness, distinct under the common colour-vision deficiencies
const VIRIDIS = ['#440154', '#482878', '#3e4989', '#31688e', '#26828e', '#1f9e89', '#35b779', '#6ece58', '#b5de2b', '#fde725'];
const OKABE_ITO = ['#0072b2', '#e69f00', '#56b4e9', '#d55e00', '#009e73', '#f0e442', '#cc79a7', '#4d4d4d'];
export const VISIONS = {
  standard: {
    label: 'Standard', note: '',
    alpha: [0.66, 0.5],
    signal: ['#0d366b', '#1c5cab', '#2a78d6', '#6da7ec', '#b7d3f6', '#d03b3b'],
    quality: ['#104281', '#2a78d6', '#86b6ef', '#c9c5be', '#f3a5a4', '#d03b3b'],
    speed: ['#5a1f08', '#8f3512', '#c4501f', '#eb6834', '#f7b394', '#fbe6dc'],
    server: ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'],
    ops: ['#e34948', '#eda100', '#2a78d6', '#1baf7a'], // docomo, au, SoftBank, Rakuten
    cause: ['#2a78d6', '#eb6834', '#9b3f00', '#1baf7a'], // line of sight, buildings, hills, trees
    // 700 MHz … 4.5 GHz: low bands (wide coverage) cool, high bands (capacity) warm
    band: ['#3b2a8f', '#4a50c9', '#2a78d6', '#1c9aa8', '#1baf7a', '#8ab526', '#eda100', '#eb6834', '#d63a3a', '#a3195b'],
  },
  redgreen: {
    label: 'Red–green', note: 'For protanopia and deuteranopia: blues and ambers, no red against green.',
    alpha: [0.85, 0.85],
    signal: [...BLUE5, '#fab72a'],
    quality: ['#002c5e', '#0256a9', '#4c88d3', '#f5cb70', '#eb881f', '#a24e10'],
    speed: [...BLUE5, '#fab72a'],
    server: OKABE_ITO,
    ops: ['#d55e00', '#f0e442', '#0072b2', '#56b4e9'],
    cause: ['#0072b2', '#e69f00', '#d55e00', '#56b4e9'],
    band: VIRIDIS,
  },
  blueyellow: {
    label: 'Blue–yellow', note: 'For tritanopia: blues against reds, no blue against green or yellow against pink.',
    alpha: [0.85, 0.85],
    signal: [...BLUE5, '#cc3336'],
    quality: ['#002c5e', '#0256a9', '#4c88d3', '#f5b9bc', '#e36364', '#a5292b'],
    speed: [...BLUE5, '#cc3336'],
    server: ['#2a78d6', '#f0e442', '#5a1f08', '#e34948', '#90baf1', '#0d366b', '#e69f00', '#a5292b'],
    ops: ['#e34948', '#f0e442', '#2a78d6', '#5a1f08'],
    cause: ['#0256a9', '#e36364', '#a5292b', '#5894e0'],
    band: VIRIDIS,
  },
  grey: {
    // lighter is better, down to black for the worst class: monotone, and the worst class stays apart from
    // the white model buildings (which take this colour indoors, without hatching)
    label: 'Greyscale', note: 'Lightness only: the darker, the worse; black is the worst class. Also for printing.',
    alpha: [0.85, 0.85],
    signal: [...BLUE5.slice().reverse(), '#141414'],
    quality: [...BLUE5.slice().reverse(), '#141414'],
    speed: [...BLUE5.slice().reverse(), '#141414'],
    server: ['#1f2933', '#a9b3bd', '#5b6670', '#e3e7ea', '#a9b3bd', '#1f2933', '#e3e7ea', '#5b6670'],
    ops: ['#d55e00', '#f0e442', '#0072b2', '#56b4e9'],
    cause: ['#e3e7ea', '#5b6670', '#1f2933', '#a9b3bd'],
    band: ['#141414', '#262626', '#3a3a3a', '#4f4f4f', '#666666', '#7d7d7d', '#959595', '#aeaeae', '#c8c8c8', '#e3e3e3'],
  },
};
export const VISION = { key: 'standard', patterns: false };

// six classes per mode, best first; edges are the lower bounds of classes 0-4 (class 5 = below the last edge).
// `ramp` names the palette role, so each mode follows the colour-vision setting. `classes`: the classes a mode
// uses when it has fewer than six; `ranges`: the names already give the ranges; `site`: also for one site alone.
export const MODES = {
  1: { key: 'rsrp', unit: 'dBm', label: 'Signal (RSRP)', short: 'Signal', edges: [-80, -90, -100, -110, -120], ramp: 'signal', site: true,
    names: ['Excellent', 'Good', 'Fair', 'Poor', 'Edge', 'No service'] },
  2: { key: 'sinr', unit: 'dB', label: 'Quality (SINR)', short: 'SINR', edges: [20, 13, 7, 3, 0], ramp: 'quality', site: true,
    names: ['Excellent', 'Good', 'Fair', 'Mediocre', 'Poor', 'Interference-limited'] },
  3: { key: 'server', label: 'Serving cell', short: 'Cells', site: true },
  4: { key: 'speed', unit: 'Mbps', label: 'Speed (estimate)', short: 'Speed', edges: [150, 75, 30, 10, 2], ramp: 'speed', ranges: true, site: true,
    names: ['> 150', '75–150', '30–75', '10–30', '2–10', '< 2'] },
  5: { key: 'reliability', label: 'Reliability', short: 'Reliability', unit: 'chance of RSRP ≥ −110 dBm', edges: [0.99, 0.95, 0.9, 0.75, 0.5], ramp: 'signal', ranges: true, site: true,
    names: ['≥ 99%', '95–99%', '90–95%', '75–90%', '50–75%', '< 50%'] },
  6: { key: 'uplink', unit: 'Mbps', label: 'Uplink speed (estimate)', short: 'Uplink', edges: [50, 20, 8, 2, 0.5], ramp: 'speed', ranges: true, site: true,
    names: ['> 50', '20–50', '8–20', '2–8', '0.5–2', '< 0.5'] },
  7: { key: 'load', label: 'Cell load', unit: 'share of the serving antenna in use', short: 'Load', edges: [0.8, 0.6, 0.4, 0.2, 0.05], ramp: 'quality', ranges: true, traffic: true,
    names: ['< 20%', '20–40%', '40–60%', '60–80%', '80–95%', 'Full'] },
  8: { key: 'rsrq', unit: 'dB', label: 'Quality (RSRQ)', short: 'RSRQ', edges: [-9, -11, -13, -16, -19.5], ramp: 'quality',
    names: ['Excellent', 'Good', 'Fair', 'Poor', 'Bad', 'Below range'] },
  9: { key: 'modulation', label: 'Modulation', unit: 'highest order the SINR supports', short: 'Modulation', edges: [22.7, 11.7, 5.9, -6.7, -6.7], ramp: 'speed', ranges: true, site: true, classes: [0, 1, 2, 3, 5],
    names: ['256QAM', '64QAM', '16QAM', 'QPSK', '', 'No link'] },
  10: { key: 'overlap', label: 'Overlap', unit: 'cells within 6 dB of the best', short: 'Overlap', edges: [-0.5, -1.5, -1.6, -2.5, -2.6], ramp: 'quality', ranges: true, classes: [0, 1, 3, 5],
    names: ['One server', 'Two', '', 'Three', '', 'Four or more'] },
  11: { key: 'distance', label: 'Distance to the server', unit: 'm', short: 'Distance', edges: [-250, -500, -1000, -2000, -4000], ramp: 'signal', ranges: true, site: true,
    names: ['< 250 m', '250–500 m', '0.5–1 km', '1–2 km', '2–4 km', '> 4 km'] },
  12: { key: 'cause', label: 'What limits the signal', short: 'Shadowing', site: true, causes: ['Line of sight', 'Buildings', 'Hills', 'Trees'] },
  // several bands at once (rf/multiband.js): the highest band with a usable signal, and how many bands have one
  13: { key: 'topband', label: 'Highest usable band', unit: 'RSRP ≥ −110 dBm', short: 'Top band', site: true, multi: 'only' },
  14: { key: 'nbands', label: 'Bands available', unit: 'with RSRP ≥ −110 dBm', short: 'Layers', edges: [8, 6, 4, 2, 1], ramp: 'signal', ranges: true, site: true, multi: 'only',
    names: ['8', '6–7', '4–5', '2–3', '1', 'None'] },
};
// modes that read only the signal, the serving antenna and its losses also work on a composite of several bands
for (const k of [1, 3, 5, 11, 12]) MODES[k].multi = true;
// the scale of "bands available" for n bands: all of them best, then down to one
export function bandCountScale(n) {
  const m = MODES[14];
  if (n <= 5) {
    m.edges = [n, n - 1, n - 2, n - 3, n - 4].map((e) => Math.max(e, 0.5));
    m.names = [String(n), ...[n - 1, n - 2, n - 3, n - 4].map((e) => (e >= 1 ? String(e) : '')), 'None'];
    m.classes = [...Array(n).keys(), 5];
  } else {
    const hi = n - 1, a = Math.ceil(hi / 2) + 1, b = 2;
    m.edges = [n, a, b, 1, 0.5];
    m.names = [String(n), a === hi ? String(hi) : `${a}–${hi}`, b === a - 1 ? String(b) : `${b}–${a - 1}`, '1', '', 'None'];
    m.classes = [0, 1, 2, 3, 5];
  }
}
// the mode buttons, by what they describe
export const MODE_GROUPS = [['Radio', [1, 2, 8, 9]], ['Cells', [3, 10, 11, 12]], ['Service', [4, 6, 5, 7]], ['Bands', [13, 14]]];
for (const m of Object.values(MODES)) if (m.ramp) Object.defineProperty(m, 'colors', { get: () => VISIONS[VISION.key][m.ramp], enumerable: true });

// the same numbers as the shader, for the readout at a clicked spot (p: Coverage.probe(), cov: the Coverage)
const phi = (x) => {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const q = 0.3989422804 * Math.exp(-0.5 * x * x) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x > 0 ? 1 - q : q;
};
const GH = [[-2.0201828705, 0.0199532421], [-0.9585724646, 0.3936193232], [0, 0.9453087205], [0.9585724646, 0.3936193232], [2.0201828705, 0.0199532421]];
export function probeValues(p, cov) {
  const P = SIM.uSimProb.value, U = SIM.uSimUl.value, B = SIM.uSimUlB.value;
  const sg = p.indoor ? P.z : P.y;
  let reliability = phi((p.rsrp - P.x) / sg);
  if (p.next && p.second > -199 && p.next.site !== p.server.site) {
    const ra = Math.sqrt(P.w) * sg, rb = Math.sqrt(1 - P.w) * sg;
    let fail = 0;
    for (const [x, w] of GH) { const z = Math.SQRT2 * x * ra; fail += w * (1 - phi((p.rsrp + z - P.x) / rb)) * (1 - phi((p.second + z - P.x) / rb)); }
    reliability = 1 - fail / Math.sqrt(Math.PI);
  }
  const sinr = p.sinr, ok = p.rsrp >= -122 && sinr >= -6;
  const se = ok ? Math.min(0.75 * Math.log2(1 + 10 ** (sinr / 10)), SIM.uSimMax.value) : 0;
  const speed = se * (sinr > 12 ? SIM.uSimLayers.value : 1) * SIM.uSimBw.value * 0.72 * SIM.uSimDl.value * Math.max(1 - p.load, 0.05);
  let uplink = 0;
  if (p.rsrp >= -122) {
    const s0 = 10 ** ((U.x + p.rsrp - U.y + 174 - U.z) / 10), bw = Math.min(B.x, s0 * 10);
    uplink = bw * Math.min(0.6 * Math.log2(1 + s0 / bw), B.y) * U.w * 0.86e-6 * Math.max(1 - p.load, 0.05);
  }
  return { reliability, speed, uplink };
}

export function setSimMode(mode) {
  SIM.uSimMode.value = mode;
  const m = MODES[mode];
  if (m.colors) {
    m.colors.forEach((h, i) => SIM.uSimC.value[i].set(h));
    SIM.uSimE.value = m.edges.slice();
  }
}
// key: one of VISIONS; patterns: outlines + hatching (null: on for every palette but the standard one)
export function setVision(key, patterns = null) {
  VISION.key = VISIONS[key] ? key : 'standard';
  VISION.patterns = patterns ?? VISION.key !== 'standard';
  const v = VISIONS[VISION.key];
  v.server.forEach((h, i) => SIM.uSimServer.value[i].set(h));
  v.cause.forEach((h, i) => SIM.uSimCause.value[i].set(h));
  v.band.forEach((h, i) => SIM.uSimBand.value[i].set(h));
  SIM.uSimWorst.value.set(v.signal[5]);
  SIM.uSimA.value.set(v.alpha[0], v.alpha[1]);
  SIM.uSimPattern.value = VISION.patterns ? 1 : 0;
  setSimMode(SIM.uSimMode.value);
}
setVision('standard');
setSimMode(1);

export function useSim(shader) {
  Object.assign(shader.uniforms, SIM);
}

export const SIM_GLSL = /* glsl */ `
uniform sampler2D tSim, tSimAux, tSimSec;
uniform float uSimOn, uSimMode, uSimLoad, uSimNoise, uSimBw, uSimLayers, uSimMax;
uniform vec2 uSimSize, uSimOrigin, uSimExt;
uniform vec3 uSimFrame;
uniform float uSimClip;
uniform vec3 uSimC[6];
uniform float uSimE[5];
uniform vec3 uSimServer[8];
uniform vec3 uSimCause[4];
uniform vec3 uSimBand[10];
uniform vec3 uSimWorst;
uniform vec2 uSimA;
uniform float uSimPattern, uSimHideWorst;
uniform float uSimDl;
uniform vec4 uSimProb, uSimUl;
uniform vec2 uSimUlB;
// class at the last simColor() position: 0 best … 5 worst, 6-9 the cause of the loss (line of sight,
// buildings, hills, trees), 10 + sector id (serving cell), -1 none
float simCls;
float simIndoor = 0.0; // the buildings' shader sets 1 before simColor(): indoor variability for the reliability
// a scene position (xz) in the simulation's frame, and its uv over the map
vec2 simLocal(vec2 w) { return w * uSimFrame.x + uSimFrame.yz; }
vec2 simUvOf(vec2 l) { return (l - uSimOrigin) / uSimExt; }
ivec2 simTexel(vec2 uv, ivec2 o) { return clamp(ivec2(uv * uSimSize) + o, ivec2(0), ivec2(uSimSize) - 1); }
vec4 simFetch(vec2 uv, ivec2 o) { return texelFetch(tSim, simTexel(uv, o), 0); }
vec4 simSec(float id) { int i = int(id + 0.5); return texelFetch(tSimSec, ivec2(i % 1024, i / 1024), 0); } // load, site, x, z
float simDb(float mw) { return 10.0 * log(mw) * 0.4342945; }
float simSinr(vec4 s) {
  float S = pow(10.0, 0.1 * s.r), T = pow(10.0, 0.1 * s.b);
  return simDb(S / (max(T - S, 0.0) * uSimLoad + uSimNoise));
}
// RSRQ: RSRP over the RSSI of a resource block on the reference-signal symbols (two-port CRS: 4 reference + 8 data
// resource elements, the data ones busy with the load): the serving cell, all others' reference signals and
// their load-weighted data, and noise
float simRsrq(vec4 s, vec4 x) {
  float S = pow(10.0, 0.1 * s.r), T = pow(10.0, 0.1 * s.b), Iu = pow(10.0, 0.1 * x.r);
  float Iw = max(T - S, 0.0) * uSimLoad, own = simSec(mod(s.g, 4096.0)).r;
  return simDb(S / (S * (4.0 + 8.0 * own) + 4.0 * Iu + 8.0 * Iw + 12.0 * uSimNoise));
}
// standard normal distribution function (Zelen & Severo 26.2.17, error < 7.5e-8)
float simPhi(float x) {
  float t = 1.0 / (1.0 + 0.2316419 * abs(x));
  float p = 0.3989422804 * exp(-0.5 * x * x) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x > 0.0 ? 1.0 - p : p;
}
// chance of a usable signal (RSRP ≥ threshold) from the best or the second cell under log-normal shadowing:
// σ outdoors or indoors, correlated between two masts by uSimProb.w (fully on the same mast); five-point
// Gauss-Hermite quadrature over the shared part of the shadowing
float simReliability(vec4 s) {
  float sg = mix(uSimProb.y, uSimProb.z, simIndoor);
  float b = mod(s.g, 4096.0), b2 = floor(s.g / 4096.0) - 1.0;
  if (s.a < -199.0 || b2 < 0.0 || abs(simSec(b).g - simSec(b2).g) < 0.5) return simPhi((s.r - uSimProb.x) / sg);
  float ra = sqrt(uSimProb.w) * sg, rb = sqrt(1.0 - uSimProb.w) * sg, fail = 0.0;
  for (int k = 0; k < 5; k++) {
    float x = k == 0 ? -2.0201828705 : k == 1 ? -0.9585724646 : k == 2 ? 0.0 : k == 3 ? 0.9585724646 : 2.0201828705;
    float w = k == 0 || k == 4 ? 0.0199532421 : k == 2 ? 0.9453087205 : 0.3936193232;
    float z = 1.4142135624 * x * ra;
    fail += w * (1.0 - simPhi((s.r + z - uSimProb.x) / rb)) * (1.0 - simPhi((s.a + z - uSimProb.x) / rb));
  }
  return 1.0 - fail * 0.5641895835;
}
// uplink (Mbps): the phone at full power; path loss and antenna gain as on the downlink, so the power at the
// base station = P_UE + RSRP − P_RE. The scheduler grants as much bandwidth as keeps the SNR above −10 dB
// (more bandwidth always helps a power-limited phone); 0.6 × Shannon, 64QAM ceiling, 14% reference signals;
// like the downlink, the share left by other users (1 − load)
float simUplink(vec4 s) {
  float s0 = pow(10.0, 0.1 * (uSimUl.x + s.r - uSimUl.y + 174.0 - uSimUl.z)); // SNR × Hz
  float B = min(uSimUlB.x, s0 * 10.0);
  float se = min(0.6 * log2(1.0 + s0 / B), uSimUlB.y);
  return B * se * uSimUl.w * 0.86e-6 * max(1.0 - simSec(mod(s.g, 4096.0)).r, 0.05);
}
// the value an ordinal mode shows at a texel (s: result, x: extras, w: world position of the texel)
float simValue(vec4 s, vec4 x, vec2 w) {
  if (uSimMode < 1.5) return s.r;
  if (uSimMode > 7.5) {
    if (uSimMode < 8.5) return simRsrq(s, x);
    if (uSimMode < 9.5) return simSinr(s);
    if (uSimMode < 10.5) return -mod(x.g, 4.0);                     // cells within 6 dB of the best
    vec4 sec = simSec(mod(s.g, 4096.0));
    return -length(w - sec.ba);                                       // distance to the serving mast
  }
  if (uSimMode > 4.5) {
    if (uSimMode < 5.5) return simReliability(s);
    if (uSimMode < 6.5) return s.r < -122.0 ? 0.0 : simUplink(s);
    return 1.0 - simSec(mod(s.g, 4096.0)).r; // spare share of the serving antenna
  }
  float sinr = simSinr(s);
  if (uSimMode < 3.5) return sinr;
  // a user's share of the carrier left by the others (processor sharing: 1 − load), attenuated Shannon
  // (3GPP TR 36.942), MIMO when the link is clean, the downlink's share of time on TDD bands
  float se = s.r < -122.0 || sinr < -6.0 ? 0.0 : min(0.75 * log2(1.0 + pow(10.0, 0.1 * sinr)), uSimMax);
  float layers = sinr > 12.0 ? uSimLayers : 1.0;
  return se * layers * uSimBw * 0.72 * uSimDl * max(1.0 - simSec(mod(s.g, 4096.0)).r, 0.05);
}
// class of the texel at uv (+ offset o): 0 best … 5 worst, 6-9 cause, 10 + sector id for the serving cell
float simClassAt(vec2 uv, ivec2 o) {
  ivec2 c = simTexel(uv, o);
  vec4 s = texelFetch(tSim, c, 0);
  if (s.r < -900.0) return -1.0;
  if (uSimMode > 2.5 && uSimMode < 3.5) return s.r < -120.0 ? 5.0 : 10.0 + mod(s.g, 4096.0);
  if (uSimMode > 12.5) {
    // a composite of several bands: b = highest usable band + 16 × bands usable + 256 × strongest band
    float cnt = mod(floor(s.b / 16.0), 16.0);
    if (uSimMode < 13.5) return cnt < 0.5 ? 5.0 : 20.0 + mod(s.b, 16.0);
    float i = 0.0;
    for (int k = 0; k < 5; k++) if (cnt < uSimE[k]) i = float(k + 1);
    return i;
  }
  vec4 x = texelFetch(tSimAux, c, 0);
  if (uSimMode > 11.5) {
    // what limits the best server: nothing much (excess over free space < 6 dB), else the largest of the
    // terrain loss, the urban excess and the foliage loss
    if (s.r < -120.0) return 5.0;
    float veg = floor(x.g / 16.0), T = x.b, U = x.a;
    if (T + U + veg < 6.0) return 6.0;
    return T >= U && T >= veg ? 8.0 : U >= veg ? 7.0 : 9.0;
  }
  if ((uSimMode > 6.5 && uSimMode < 7.5 || uSimMode > 9.5) && s.r < -122.0) return -1.0; // nobody served here
  vec2 w = uSimOrigin + (vec2(c) + 0.5) / uSimSize * uSimExt;
  float v = simValue(s, x, w);
  float i = 0.0;
  for (int k = 0; k < 5; k++) if (v < uSimE[k]) i = float(k + 1);
  return i;
}
// colour (rgb) and opacity (a) of the simulation at a ground position (uv over the map)
vec4 simColor(vec2 uv) {
  simCls = -1.0;
  if (uSimOn < 0.5) return vec4(0.0);
  if (uSimClip > 0.5 && (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0)) return vec4(0.0);
  float cls = simClassAt(uv, ivec2(0));
  simCls = cls;
  if (cls < 0.0 || (uSimHideWorst > 0.5 && cls > 4.5 && cls < 5.5)) return vec4(0.0);
  if (cls > 5.5 && cls < 9.5) return vec4(uSimCause[int(cls - 6.0)], uSimA.x);
  if (uSimMode > 12.5 && uSimMode < 13.5 && cls > 19.5) {
    // highest usable band: one colour per band, darker along the edge of each band's reach
    vec3 c = uSimBand[int(cls - 20.0)];
    float e = 0.0;
    for (int k = 0; k < 4; k++) {
      ivec2 o = k == 0 ? ivec2(1, 0) : k == 1 ? ivec2(-1, 0) : k == 2 ? ivec2(0, 1) : ivec2(0, -1);
      vec4 n = simFetch(uv, o);
      if (n.r > -900.0 && abs(mod(n.b, 16.0) - (cls - 20.0)) > 0.5) e = 1.0;
    }
    return vec4(mix(c, c * 0.5, e), uSimA.x);
  }
  if (uSimMode > 12.5 && uSimMode < 13.5) return vec4(uSimWorst, uSimA.y); // no usable band
  if (uSimMode > 2.5 && uSimMode < 3.5) {
    if (cls < 9.5) return vec4(uSimWorst, uSimA.y); // no service
    // serving cell: one colour per sector, darker where the server changes (cell borders)
    float id = cls - 10.0;
    vec3 c = uSimServer[int(mod(id * 7.0 + floor(id / 8.0), 8.0))];
    float e = 0.0;
    for (int k = 0; k < 4; k++) {
      ivec2 o = k == 0 ? ivec2(1, 0) : k == 1 ? ivec2(-1, 0) : k == 2 ? ivec2(0, 1) : ivec2(0, -1);
      vec4 n = simFetch(uv, o);
      if (n.r > -900.0 && abs(mod(n.g, 4096.0) - id) > 0.5) e = 1.0;
    }
    return vec4(mix(c, c * 0.45, e), uSimA.x * 0.94);
  }
  return vec4(uSimC[int(cls)], cls > 4.5 ? uSimA.y : uSimA.x);
}
// Patterns (uSimPattern), so that colour never has to carry a class alone. Both need screen derivatives, so the
// caller takes them in uniform control flow (outside any branch) and passes them in.
// 1. an outline about one pixel wide wherever the class changes: the class of the four neighbouring texels,
// drawn within one pixel of the shared texel edge. w = fwidth(uv * uSimSize), texels per pixel.
float simEdge(vec2 uv, vec2 w) {
  if (uSimPattern < 0.5 || simCls < 0.0) return 0.0;
  vec2 f = fract(uv * uSimSize);
  w = clamp(w * 1.2, 0.0, 0.5);
  float e = 0.0;
  for (int k = 0; k < 4; k++) {
    ivec2 o = k == 0 ? ivec2(1, 0) : k == 1 ? ivec2(-1, 0) : k == 2 ? ivec2(0, 1) : ivec2(0, -1);
    float near = k == 0 ? step(1.0 - w.x, f.x) : k == 1 ? step(f.x, w.x) : k == 2 ? step(1.0 - w.y, f.y) : step(f.y, w.y);
    if (near > 0.5) { float n = simClassAt(uv, o); if (n >= 0.0 && n != simCls) e = 1.0; }
  }
  return e;
}
// 2. diagonal hatching for the worst class, anchored to the ground and ~9 px apart at any zoom (two periods,
// blended by zoom, so the stripes never swim or pop): w = world xz, fw = fwidth(w.x + w.y)
float simStripe(float s, float f) { return smoothstep(0.25 - f, 0.25 + f, abs(fract(s) - 0.5)); }
float simHatch(vec2 w, float fw) {
  float l = log2(max(fw, 1e-3) * 6.5);
  float p = exp2(floor(l)), t = fract(l);
  float u = w.x + w.y;
  return mix(simStripe(u / p, fw / p), simStripe(u / (2.0 * p), fw / (2.0 * p)), t);
}
const vec3 SIM_INK = vec3(0.1, 0.1, 0.12);
// ink for patterns on a fill: dark on light colours, light on dark ones
vec3 simInk(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)) < 0.18 ? vec3(0.92) : SIM_INK; }
`;
