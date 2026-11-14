// Mobile network layer: the antenna sites and sectors reconstructed from OpenCelliD (public/data/cells.json,
// scripts/fetch-cells.mjs) as markers on short masts with a line per sector pointing along its estimated
// azimuth, and a quick coverage proxy draped on the terrain: the distance from each point of the ground to
// the nearest known site of the chosen operator, in four bands. The physical simulation (signal, quality,
// serving cell) is src/rf/.
//
// The distance field is drawn once per filter change on a small canvas: every site paints a radial gradient
// (white at the site, black at R) and the canvas keeps the brightest value per pixel ('lighten'), which is
// exactly 1 − (distance to the nearest site) / R. The terrain shader turns that into the colour bands.

import * as THREE from 'three';
import { VISIONS, VISION } from '../rf/display.js';

// docomo, au, SoftBank, Rakuten, in the colours of the current colour-vision setting (rf/display.js VISIONS)
export const OP_COLORS = () => VISIONS[VISION.key].ops;
export const OP_SHAPES = ['●', '■', '◆', '▲']; // second encoding, so colour never carries the operator alone
export const BANDS = [250, 500, 1000, 2000]; // metres to the nearest site
const RAMP = {
  day: ['#1c5cab', '#2a78d6', '#5598e7', '#86b6ef'],
  night: ['#9ec5f4', '#6da7ec', '#3987e5', '#184f95'],
};
const R = 2000, MAST = 32, ARM = 70;

const VERT = /* glsl */ `
attribute vec3 color; attribute float aShape; attribute float aFlag; attribute float aSel;
uniform float uPx;
varying vec3 vC; varying float vShape; varying float vFlag; varying float vSel;
void main() {
  vC = color; vShape = aShape; vFlag = aFlag; vSel = aSel;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float s = clamp(900.0 / max(-mv.z, 1.0), 9.0, 18.0);
  gl_PointSize = s * uPx * (1.0 + aSel * 0.6) * (1.0 + aFlag * 0.15);
}`;
const FRAG = /* glsl */ `
varying vec3 vC; varying float vShape; varying float vFlag; varying float vSel;
float shape(vec2 p) { // < 0 inside; p in -1…1
  if (vShape < 0.5) return length(p) - 0.62;                                     // circle
  if (vShape < 1.5) return max(abs(p.x), abs(p.y)) - 0.52;                       // square
  if (vShape < 2.5) return (abs(p.x) + abs(p.y)) - 0.72;                         // diamond
  vec2 q = vec2(abs(p.x), p.y + 0.12);                                           // triangle
  return max(q.y * 0.5 + q.x * 0.866, -q.y) - 0.43;
}
void main() {
  vec2 p = (gl_PointCoord - 0.5) * 2.0;
  p.y = -p.y;
  float d = shape(p);
  float ring = vFlag > 0.5 ? 0.3 : 0.2;   // 5G sites: a wider white ring
  if (d > ring) discard;
  vec3 c = d > 0.0 ? vec3(1.0) : vC;
  if (vSel > 0.5 && d > ring - 0.08) c = vec3(0.11, 0.1, 0.09);
  gl_FragColor = vec4(c, 1.0);
}`;

export class CellNetwork {
  constructor(scene, terrain, data, terrainUniforms) {
    this.data = data; this.terrain = terrain; this.tu = terrainUniforms;
    this.ops = data.operators;
    const F = (fields, row) => Object.fromEntries(fields.map((f, i) => [f, row[i]]));
    this.sectors = data.sectors.map((r, i) => ({ i, ...F(data.sectorFields, r) }));
    this.sites = data.sites.map((r, i) => {
      const s = { i, ...F(data.siteFields, r) };
      s.y = terrain.surfaceY(s.x, s.z);
      s.secs = this.sectors.slice(s.sector0, s.sector0 + s.nsec);
      s.g5 = s.secs.some((t) => t.nr > 0);
      s.samples = s.secs.reduce((a, t) => a + t.samples, 0);
      s.updated = Math.max(...s.secs.map((t) => t.updated));
      return s;
    });
    this.filter = { op: -1, g5: false };
    this.coverage = false; // the distance-to-nearest-site proxy: off (the simulation replaces it)
    this.visible = false;
    this.selected = null;
    this.group = new THREE.Group();
    this.group.name = 'cells';
    this.group.visible = false;
    scene.add(this.group);

    const n = this.sites.length, ns = this.sectors.length;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    g.setAttribute('aShape', new THREE.BufferAttribute(new Float32Array(n), 1));
    g.setAttribute('aFlag', new THREE.BufferAttribute(new Float32Array(n), 1));
    g.setAttribute('aSel', new THREE.BufferAttribute(new Float32Array(n), 1));
    this.points = new THREE.Points(g, new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, uniforms: { uPx: { value: 1 } },
      transparent: true, depthTest: false, depthWrite: false,
    }));
    this.points.renderOrder = 9;
    this.points.frustumCulled = false;
    this.points.userData.noAO = true;
    // masts (ground to marker) and sector arms (along each known azimuth)
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array((n + ns) * 6), 3));
    lg.setAttribute('color', new THREE.BufferAttribute(new Float32Array((n + ns) * 6), 3));
    this.lines = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.85, depthTest: false }));
    this.lines.renderOrder = 8;
    this.lines.frustumCulled = false;
    this.group.add(this.lines, this.points);

    // the distance field, over the same extent as the terrain's ground textures
    const o = this.tu.uOrigin.value, sz = this.tu.uSize.value;
    this.extent = { x0: o.x, z0: o.y, w: sz.x, h: sz.y };
    this.canvas = document.createElement('canvas');
    this.canvas.width = 768;
    this.canvas.height = Math.round((768 * sz.y) / sz.x);
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.flipY = false;
    this.tex.colorSpace = THREE.NoColorSpace;
    this.tex.minFilter = this.tex.magFilter = THREE.LinearFilter;
    this.tex.generateMipmaps = false;
    this.tu.tOverlay.value = this.tex;
    this.tu.uOverlayR.value = R;
    this.setTheme(false);
  }

  shown(s) { return (this.filter.op < 0 || s.op === this.filter.op) && (!this.filter.g5 || s.g5); }

  setVisible(on) {
    this.visible = on;
    this.group.visible = on;
    this.tu.uOverlayOn.value = on && this.coverage ? 1 : 0;
    if (on) this.redraw();
  }
  setCoverage(on) { this.coverage = on; this.tu.uOverlayOn.value = this.visible && on ? 1 : 0; }
  setFilter(f) { Object.assign(this.filter, f); this.redraw(); }
  setTheme(night) { RAMP[night ? 'night' : 'day'].forEach((h, i) => this.tu[`cO${i}`].value.set(h)); }

  // markers, masts and sector arms of the filtered sites; then the distance field
  redraw() {
    const order = this.sites.filter((s) => this.shown(s));
    this.order = order;
    const A = this.points.geometry.attributes, c = new THREE.Color();
    order.forEach((s, k) => {
      A.position.setXYZ(k, s.x, s.y + MAST, s.z);
      c.set(OP_COLORS()[s.op]); A.color.setXYZ(k, c.r, c.g, c.b);
      A.aShape.setX(k, s.op); A.aFlag.setX(k, s.g5 ? 1 : 0); A.aSel.setX(k, s === this.selected ? 1 : 0);
    });
    this.points.geometry.setDrawRange(0, order.length);
    for (const a of Object.values(A)) a.needsUpdate = true;
    const L = this.lines.geometry.attributes;
    let v = 0;
    const seg = (x0, y0, z0, x1, y1, z1, col) => { L.position.setXYZ(v, x0, y0, z0); L.color.setXYZ(v++, col.r, col.g, col.b); L.position.setXYZ(v, x1, y1, z1); L.color.setXYZ(v++, col.r, col.g, col.b); };
    const mast = new THREE.Color('#5f5a52');
    for (const s of order) {
      seg(s.x, s.y, s.z, s.x, s.y + MAST, s.z, mast);
      c.set(OP_COLORS()[s.op]);
      for (const t of s.secs) {
        if (t.az < 0) continue;
        const a = (t.az * Math.PI) / 180;
        seg(s.x, s.y + MAST, s.z, s.x + Math.sin(a) * ARM, s.y + MAST, s.z - Math.cos(a) * ARM, c);
      }
    }
    this.lines.geometry.setDrawRange(0, v);
    L.position.needsUpdate = L.color.needsUpdate = true;

    const cv = this.canvas, ctx = cv.getContext('2d');
    const sx = cv.width / this.extent.w, r = R * sx;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.globalCompositeOperation = 'lighten';
    for (const s of order) {
      const x = (s.x - this.extent.x0) * sx, y = (s.z - this.extent.z0) * sx;
      const gr = ctx.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, '#fff');
      gr.addColorStop(1, '#000');
      ctx.fillStyle = gr;
      ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
    }
    this.tex.needsUpdate = true;
  }

  select(site) {
    this.selected = site;
    if (this.visible) this.redraw();
  }

  update(view) {
    if (!this.visible) return;
    this.points.material.uniforms.uPx.value = view.renderer.getPixelRatio();
  }

  // the nearest shown site to a screen point (for clicks)
  pick(px, py, camera) {
    if (!this.visible) return null;
    const v = new THREE.Vector3(), W = window.innerWidth, H = window.innerHeight;
    let best = null, bd = 14 * 14;
    for (const s of this.order || []) {
      v.set(s.x, s.y + MAST, s.z).project(camera);
      if (v.z > 1) continue;
      const x = (v.x * 0.5 + 0.5) * W, y = (-v.y * 0.5 + 0.5) * H;
      const d = (x - px) ** 2 + (y - py) ** 2;
      if (d < bd) { bd = d; best = s; }
    }
    return best;
  }

  // per operator: sites, sectors, and cells by technology
  stats() {
    return this.ops.map((o, i) => {
      const ss = this.sites.filter((s) => s.op === i);
      return {
        ...o, color: OP_COLORS()[i], shape: OP_SHAPES[i], sites: ss.length,
        sectors: ss.reduce((a, s) => a + s.nsec, 0), g5sites: ss.filter((s) => s.g5).length,
        lte: this.data.cells.lte[i], nr: this.data.cells.nr[i], legacy: this.data.cells.legacy[i],
      };
    });
  }
}
