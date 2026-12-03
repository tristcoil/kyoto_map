// The lab's 3D view: a synthetic world drawn like the Kyoto model (white blocks on pale ground), with the
// simulation's result painted on the ground as a continuous colour field with isolines every 10 dB.

import * as THREE from 'three';
import { MapControls } from 'three/examples/jsm/controls/MapControls.js';

// colour stops (value, hex) of the continuous ramps; a value below the first stop of 'signal' is "no service"
export const RAMPS = {
  // RSRP, dBm: the Kyoto map's validated blue ramp, dark = strong, made continuous
  signal: { stops: [[-60, '#0d366b'], [-80, '#1c5cab'], [-95, '#2a78d6'], [-105, '#6da7ec'], [-114, '#b7d3f6'], [-120, '#e4edf8']], floor: -120, below: '#d03b3b', unit: 'dBm', label: 'Signal (RSRP)' },
  // excess loss over free space, dB: one hue, light = little loss
  excess: { stops: [[0, '#fbf1ea'], [8, '#f7c8b0'], [20, '#f0915f'], [35, '#d65a24'], [50, '#a03c12'], [70, '#5a1f08']], unit: 'dB', label: 'Loss beyond free space' },
  // SINR, dB: the Kyoto quality ramp
  sinr: { stops: [[25, '#104281'], [15, '#2a78d6'], [7, '#86b6ef'], [2, '#c9c5be'], [-2, '#f3a5a4'], [-6, '#d03b3b']], unit: 'dB', label: 'Quality (SINR)' },
};
export const CAUSES = [['Line of sight', '#2a78d6'], ['Buildings', '#eb6834'], ['Hills', '#9b3f00'], ['Trees', '#1baf7a']];
export const SERVERS = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'];
export const MODE_KEYS = { rsrp: 1, excess: 2, cause: 3, server: 4, sinr: 5 };

const TERRAIN_VERT = /* glsl */ `
varying vec3 vW; varying vec3 vN;
void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; vN = normalize(transpose(inverse(mat3(modelMatrix))) * normal); gl_Position = projectionMatrix * viewMatrix * w; }`;
const TERRAIN_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tSim, tAux;
uniform vec2 uSize, uOrigin, uExt;
uniform float uOn, uMode, uAlpha, uNoise, uLoad, uIso;
uniform vec3 uSun, uGround, uSky, uBase;
uniform float uStops[6]; uniform vec3 uCols[6]; uniform float uFloor; uniform vec3 uBelow;
uniform vec3 uCause[4]; uniform vec3 uServer[8];
uniform float uHeightLines, uExag;
varying vec3 vW; varying vec3 vN;
vec4 fetchS(ivec2 c) { return texelFetch(tSim, clamp(c, ivec2(0), ivec2(uSize) - 1), 0); }
vec4 fetchA(ivec2 c) { return texelFetch(tAux, clamp(c, ivec2(0), ivec2(uSize) - 1), 0); }
float valueOf(vec4 s, vec4 a) {
  if (uMode < 1.5) return s.r;
  if (uMode < 2.5) return a.b + a.a + floor(a.g / 16.0);
  float S = pow(10.0, 0.1 * s.r), T = pow(10.0, 0.1 * s.b);
  return 10.0 * log(S / (max(T - S, 0.0) * uLoad + uNoise)) * 0.4342945;
}
vec3 ramp(float v) {
  // stops are monotone, either rising or falling
  bool up = uStops[5] > uStops[0];
  float t0 = uStops[0];
  if (up ? v <= t0 : v >= t0) return uCols[0];
  for (int i = 1; i < 6; i++) {
    float a = uStops[i - 1], b = uStops[i];
    if (up ? v <= b : v >= b) return mix(uCols[i - 1], uCols[i], clamp((v - a) / (b - a), 0.0, 1.0));
  }
  return uCols[5];
}
void main() {
  vec3 n = normalize(vN);
  float lam = 0.62 + 0.38 * max(dot(n, uSun), 0.0);
  vec3 base = uBase * mix(uGround, uSky, 0.5 + 0.5 * n.y) * lam;
  // faint contour lines every 10 m of height (every 50 m stronger), so the terrain reads
  if (uHeightLines > 0.5) {
    float h = vW.y / uExag / 10.0, fw = fwidth(h);
    float l = 1.0 - smoothstep(0.0, 1.2 * fw, abs(fract(h - 0.5) - 0.5));
    float h5 = vW.y / uExag / 50.0, fw5 = fwidth(h5);
    float l5 = 1.0 - smoothstep(0.0, 1.5 * fw5, abs(fract(h5 - 0.5) - 0.5));
    base *= 1.0 - 0.06 * l - 0.08 * l5;
  }
  vec3 col = base;
  if (uOn > 0.5) {
    vec2 g = (vW.xz - uOrigin) / uExt * uSize - 0.5;
    ivec2 c0 = ivec2(floor(g)); vec2 f = fract(g);
    vec4 s = fetchS(ivec2(floor(g + 0.5)));
    if (s.r > -900.0) {
      vec3 sc; float a = uAlpha;
      if (uMode > 2.5 && uMode < 4.5) {
        vec4 x = fetchA(ivec2(floor(g + 0.5)));
        if (uMode < 3.5) {
          float veg = floor(x.g / 16.0), T = x.b, U = x.a;
          sc = T + U + veg < 6.0 ? uCause[0] : (T >= U && T >= veg ? uCause[2] : U >= veg ? uCause[1] : uCause[3]);
        } else {
          float id = mod(s.g, 4096.0);
          sc = uServer[int(mod(id, 8.0))];
          // darker where the server changes
          float e = 0.0;
          for (int k = 0; k < 4; k++) { ivec2 o = k == 0 ? ivec2(1, 0) : k == 1 ? ivec2(-1, 0) : k == 2 ? ivec2(0, 1) : ivec2(0, -1); vec4 nb = fetchS(ivec2(floor(g + 0.5)) + o); if (nb.r > -900.0 && abs(mod(nb.g, 4096.0) - id) > 0.5) e = 1.0; }
          sc = mix(sc, sc * 0.5, e);
        }
        if (s.r < -199.0) { sc = uBelow; }
      } else {
        // bilinear between cell centres, so the field and its isolines are smooth
        float v00 = valueOf(fetchS(c0), fetchA(c0)), v10 = valueOf(fetchS(c0 + ivec2(1, 0)), fetchA(c0 + ivec2(1, 0)));
        float v01 = valueOf(fetchS(c0 + ivec2(0, 1)), fetchA(c0 + ivec2(0, 1))), v11 = valueOf(fetchS(c0 + ivec2(1, 1)), fetchA(c0 + ivec2(1, 1)));
        float v = mix(mix(v00, v10, f.x), mix(v01, v11, f.x), f.y);
        if (uMode < 1.5 && v < uFloor) sc = uBelow;
        else sc = ramp(v);
        if (s.r < -199.0) sc = uBelow;
        // isolines every uIso (10 dB)
        float q = v / uIso, w = fwidth(q);
        float line = 1.0 - smoothstep(0.0, 1.0 * w + 1e-4, abs(fract(q - 0.5) - 0.5));
        sc = mix(sc, sc * 0.55, line * 0.7);
      }
      col = mix(base, sc * (0.8 + 0.2 * lam), a);
    }
  }
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`;

export class LabScene {
  constructor(canvas) {
    const r = (this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' }));
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    r.setSize(innerWidth, innerHeight, false);
    r.outputColorSpace = THREE.SRGBColorSpace;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(32, innerWidth / innerHeight, 5, 200000);
    this.controls = new MapControls(this.camera, canvas);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.09, screenSpacePanning: false, maxPolarAngle: 1.36, zoomToCursor: true, minDistance: 40, maxDistance: 120000 });
    this.scene.add(new THREE.HemisphereLight(0xf4f6fa, 0xcdc6bb, 1.6));
    const sun = (this.sun = new THREE.DirectionalLight(0xfff8ef, 2.2));
    sun.position.set(-0.5, 0.75, 0.42).normalize();
    this.scene.add(sun);
    this.sunDir = sun.position.clone().normalize();
    this.group = new THREE.Group(); this.scene.add(this.group);
    this.overlay = new THREE.Group(); this.scene.add(this.overlay);
    this.setExag(1);
    this.setTheme('day');
    addEventListener('resize', () => this.resize());
  }
  // heights drawn × e (the terrain shader's contour lines stay in true metres)
  setExag(e) { this.exag = e; this.group.scale.y = e; this.overlay.scale.y = e; if (this.tmat) this.tmat.uniforms.uExag.value = e; }
  setTheme(t) {
    this.theme = t;
    const night = t === 'night';
    this.scene.background = new THREE.Color(night ? 0x1a1c21 : 0xeceae5);
    this.bldColor = new THREE.Color(night ? 0xb9b4ab : 0xfbfaf7);
    if (this.bldMat) this.bldMat.color.copy(this.bldColor);
    if (this.tmat) { this.tmat.uniforms.uBase.value.set(night ? 0x8d877c : 0xe2ddd3); }
  }
  resize() {
    this.renderer.setSize(innerWidth, innerHeight, false);
    this.camera.aspect = innerWidth / innerHeight;
    this.applyInsets();
  }
  // panels over the canvas (px): the view's centre moves to the middle of the free area
  setInsets(left = 0, bottom = 0, right = 0) { this.insets = [left, bottom, right]; this.applyInsets(); }
  applyInsets() {
    const [l, b, r] = this.insets || [0, 0, 0];
    if (l || b || r) this.camera.setViewOffset(innerWidth, innerHeight, -(l - r) / 2, b / 2, innerWidth, innerHeight);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
  }

  // build the meshes of a world (src/lab/world.js)
  setWorld(lab, { lines = true } = {}) {
    this.lab = lab;
    for (const o of [...this.group.children]) { this.group.remove(o); o.geometry?.dispose(); }
    this.clearOverlay();
    const { x0, z0, x1, z1 } = lab.map, W = x1 - x0, D = z1 - z0;
    // terrain: at most ~700 vertices along a side
    const step = Math.max(lab.demGeo.cell, Math.ceil(Math.max(W, D) / 700 / 5) * 5);
    const nx = Math.round(W / step), nz = Math.round(D / step);
    const g = new THREE.PlaneGeometry(W, D, nx, nz);
    g.rotateX(-Math.PI / 2);
    g.translate(x0 + W / 2, 0, z0 + D / 2);
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) pos.setY(i, lab.demAt(pos.getX(i), pos.getZ(i)));
    g.computeVertexNormals();
    if (!this.tmat) {
      this.tmat = new THREE.ShaderMaterial({
        vertexShader: TERRAIN_VERT, fragmentShader: TERRAIN_FRAG,
        uniforms: {
          tSim: { value: null }, tAux: { value: null }, uSize: { value: new THREE.Vector2(1, 1) }, uOrigin: { value: new THREE.Vector2() }, uExt: { value: new THREE.Vector2(1, 1) },
          uOn: { value: 0 }, uMode: { value: 1 }, uAlpha: { value: 0.82 }, uNoise: { value: 1e-12 }, uLoad: { value: 0.5 }, uIso: { value: 10 },
          uSun: { value: this.sunDir }, uGround: { value: new THREE.Color(0.93, 0.91, 0.87) }, uSky: { value: new THREE.Color(1, 1, 1) }, uBase: { value: new THREE.Color(0xe2ddd3) },
          uStops: { value: [0, 0, 0, 0, 0, 0] }, uCols: { value: Array.from({ length: 6 }, () => new THREE.Color()) }, uFloor: { value: -120 }, uBelow: { value: new THREE.Color('#d03b3b') },
          uCause: { value: CAUSES.map(([, c]) => new THREE.Color(c)) }, uServer: { value: SERVERS.map((c) => new THREE.Color(c)) }, uHeightLines: { value: 1 }, uExag: { value: this.exag ?? 1 },
        },
      });
      this.setTheme(this.theme);
    }
    this.tmat.uniforms.uOrigin.value.set(x0, z0);
    this.tmat.uniforms.uOn.value = 0;
    this.terrain = new THREE.Mesh(g, this.tmat);
    this.group.add(this.terrain);
    // a skirt: the model's cut edge
    this.group.add(this.skirt(lab, step));
    // buildings: one instanced box each
    if (!this.bldMat) this.bldMat = new THREE.MeshLambertMaterial({ color: this.bldColor });
    const B = lab.geo.buildings;
    if (B.length) {
      const box = new THREE.BoxGeometry(1, 1, 1); box.translate(0, 0.5, 0);
      const im = new THREE.InstancedMesh(box, this.bldMat, B.length);
      const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
      B.forEach((b, i) => {
        const gnd = lab.demAt(b.x, b.z);
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -(b.a || 0));
        m.compose(p.set(b.x, gnd - 0.5, b.z), q, s.set(b.w, b.h + 0.5, b.d));
        im.setMatrixAt(i, m);
      });
      im.userData.kind = 'buildings';
      this.group.add(im);
      // outlines, so the massing reads at any light
      const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0));
      if (B.length < 4000) {
        const pos2 = [];
        const e = edges.attributes.position;
        for (const b of B) {
          const gnd = lab.demAt(b.x, b.z), c = Math.cos(b.a || 0), sn = Math.sin(b.a || 0);
          for (let k = 0; k < e.count; k++) {
            const lx = e.getX(k) * b.w, lz = e.getZ(k) * b.d;
            pos2.push(b.x + lx * c - lz * sn, gnd + e.getY(k) * b.h, b.z + lx * sn + lz * c);
          }
        }
        const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(pos2, 3));
        this.group.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x8a847a, transparent: true, opacity: 0.35 })));
      }
    }
    // trees: crowns scattered over the canopy patches (about one per 9 m)
    const T = lab.geo.trees;
    if (T.length) {
      const crowns = [];
      let seed = 11; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      for (const t of T) {
        const sp = 9, nxT = Math.ceil(t.w / sp), nzT = Math.ceil(t.d / sp);
        for (let i = 0; i < nxT; i++) for (let j = 0; j < nzT; j++) {
          const u = (i + 0.5 + (rnd() - 0.5) * 0.7) / nxT - 0.5, v = (j + 0.5 + (rnd() - 0.5) * 0.7) / nzT - 0.5;
          if (t.shape === 'disc' && u * u + v * v > 0.25) continue;
          const x = t.x + u * t.w, z = t.z + v * t.d;
          if (x < lab.map.x0 || x > lab.map.x1 || z < lab.map.z0 || z > lab.map.z1) continue;
          crowns.push([x, z, t.h * (0.85 + 0.25 * rnd())]);
        }
      }
      const geo = new THREE.IcosahedronGeometry(1, 1);
      const im = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color: 0x9fbf98 }), crowns.length);
      const m = new THREE.Matrix4();
      crowns.forEach(([x, z, h], i) => { const r = 5.2; m.makeScale(r, (h * 0.7) / 2, r); m.setPosition(x, lab.demAt(x, z) + h * 0.65, z); im.setMatrixAt(i, m); });
      this.group.add(im);
    }
    // masts
    this.drawSites(lab);
    // the analysis lines
    if (lines) for (const line of lab.geo.lines) this.group.add(this.groundLine(lab, line.from ?? [lab.secs[line.site ?? 0].x, lab.secs[line.site ?? 0].z], line.to, 0x1d1b18, 0.55));
  }
  skirt(lab, step) {
    const { x0, z0, x1, z1 } = lab.map, pts = [];
    let bot = Infinity;
    for (const v of lab.demF) if (v < bot) bot = v;
    bot -= 30;
    const edge = (ax, az, bx, bz) => { const n = Math.ceil(Math.hypot(bx - ax, bz - az) / step); for (let i = 0; i < n; i++) { const t = i / n, x = ax + (bx - ax) * t, z = az + (bz - az) * t, x2 = ax + (bx - ax) * (i + 1) / n, z2 = az + (bz - az) * (i + 1) / n; const h1 = lab.demAt(x, z), h2 = lab.demAt(x2, z2); pts.push(x, h1, z, x, bot, z, x2, h2, z2, x2, h2, z2, x, bot, z, x2, bot, z2); } };
    edge(x0, z0, x1, z0); edge(x1, z0, x1, z1); edge(x1, z1, x0, z1); edge(x0, z1, x0, z0);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)); g.computeVertexNormals();
    return new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: 0xcfc8bc, side: THREE.DoubleSide }));
  }
  drawSites(lab) {
    for (const o of [...(this.sites?.children || [])]) o.geometry?.dispose();
    if (this.sites) this.group.remove(this.sites);
    const G = (this.sites = new THREE.Group());
    const mat = new THREE.MeshLambertMaterial({ color: 0x3d3a36 }), panel = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const done = new Set();
    for (const s of lab.secs) {
      const key = `${s.x},${s.z}`;
      if (!done.has(key)) {
        done.add(key);
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.3, s.hAg, 8), mat);
        pole.position.set(s.x, s.ground + s.hAg / 2, s.z);
        G.add(pole);
      }
      const p = new THREE.Mesh(new THREE.BoxGeometry(0.6, 2.6, 1.6), panel);
      const az = s.omni ? 0 : s.az;
      p.position.set(s.x + Math.sin(az) * 1.6, s.hAbs, s.z - Math.cos(az) * 1.6);
      p.rotation.y = -az;
      G.add(p);
      // the beam's direction on the ground: a thin wedge
      if (!s.omni) {
        const len = Math.min(600, (lab.map.x1 - lab.map.x0) / 6), half = (s.bwH / 2) * (Math.PI / 180);
        const shape = [s.x, s.ground + 1, s.z, s.x + Math.sin(az - half) * len, s.ground + 1, s.z - Math.cos(az - half) * len, s.x + Math.sin(az + half) * len, s.ground + 1, s.z - Math.cos(az + half) * len];
        const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(shape, 3));
        const w = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0x1d1b18, transparent: true, opacity: 0.06, side: THREE.DoubleSide, depthWrite: false }));
        G.add(w);
      }
    }
    this.group.add(G);
  }
  // a line draped on the ground (sampled every few metres)
  groundLine(lab, a, b, color, opacity = 1, lift = 1.5) {
    const n = Math.max(2, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 10)), pts = [];
    for (let i = 0; i <= n; i++) { const x = a[0] + ((b[0] - a[0]) * i) / n, z = a[1] + ((b[1] - a[1]) * i) / n; pts.push(x, lab.demAt(x, z) + Math.max(lift, lab.surface.building(x, z) + 0.5), z); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const l = new THREE.Line(g, new THREE.LineDashedMaterial({ color, transparent: true, opacity, dashSize: 14, gapSize: 9, depthTest: false }));
    l.computeLineDistances(); l.renderOrder = 5;
    return l;
  }
  clearOverlay() { for (const o of [...this.overlay.children]) { this.overlay.remove(o); o.geometry?.dispose(); } }
  // a traced path: the direct ray from the antenna to the receiver and a marker at the receiver
  showPath(t) {
    this.clearOverlay();
    if (!t) return;
    const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(t.tx.x ?? t.sector.x, t.tx.h, t.tx.z ?? t.sector.z), new THREE.Vector3(t.x, t.rx.h, t.z)]);
    const ray = new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0xd6452c, depthTest: false, transparent: true }));
    ray.renderOrder = 6;
    const dot = new THREE.Mesh(new THREE.SphereGeometry(3.2, 16, 12), new THREE.MeshBasicMaterial({ color: 0xd6452c, depthTest: false }));
    dot.position.set(t.x, t.rx.h, t.z); dot.renderOrder = 7;
    this.overlay.add(ray, dot);
  }
  // the simulation result on the ground (rt: the render target with the two outputs) and how it is shown
  // cell: the size of one result cell (m): the map grid, or 4× for the preview, whose last cells may overhang
  setSim(rt, cell) {
    const u = this.tmat.uniforms;
    if (!rt) { u.uOn.value = 0; return; }
    u.tSim.value = rt.textures[0]; u.tAux.value = rt.textures[1];
    u.uSize.value.set(rt.width, rt.height);
    u.uExt.value.set(rt.width * cell, rt.height * cell);
    u.uOn.value = 1;
  }
  setMode(mode, { noise = 1e-12, load = 0.5 } = {}) {
    const u = this.tmat.uniforms;
    u.uMode.value = MODE_KEYS[mode];
    u.uNoise.value = noise; u.uLoad.value = load;
    const R = RAMPS[mode === 'excess' ? 'excess' : mode === 'sinr' ? 'sinr' : 'signal'];
    R.stops.forEach(([v, c], i) => { u.uStops.value[i] = v; u.uCols.value[i].set(c); });
    u.uFloor.value = mode === 'rsrp' ? R.floor : -1e9;
    u.uBelow.value.set(RAMPS.signal.below);
  }
  frame(cam) {
    const [tx, tz] = cam.target, ty = (this.lab ? this.lab.demAt(tx, tz) : 0) * this.exag;
    const pol = (cam.polar * Math.PI) / 180, az = (cam.az * Math.PI) / 180;
    this.controls.target.set(tx, ty, tz);
    this.camera.position.set(tx + Math.sin(pol) * Math.sin(az) * cam.dist, ty + Math.cos(pol) * cam.dist, tz + Math.sin(pol) * Math.cos(az) * cam.dist);
    this.camera.near = Math.max(2, cam.dist / 400); this.camera.far = cam.dist * 30; this.camera.updateProjectionMatrix();
    this.controls.update();
  }
  // world position under a screen point (terrain or building)
  pick(cx, cy) {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1), this.camera);
    const hit = ray.intersectObjects(this.group.children.filter((o) => o === this.terrain || o.userData.kind === 'buildings'), false)[0];
    if (hit) hit.point.y /= this.exag;
    return hit ? hit.point : null;
  }
  render() { this.controls.update(); this.renderer.render(this.scene, this.camera); }
}
