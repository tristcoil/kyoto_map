// The lab's map computation: the Kyoto simulation's own fragment shader (src/rf/engine.js FRAG), fed with a
// synthetic world (src/lab/world.js). Nothing of the model is re-implemented here, so whatever the lab shows is
// what the simulation computes. A quick preview at 4× the cell size comes first, then the full map in tiles,
// a few per frame; the results are read back for the probe readout.

import * as THREE from 'three';
import { FRAG, VERT } from '../rf/engine.js';
import { groundFloor } from '../rf/physics.js';

const TILE = 64;

export class LabGPU {
  constructor(renderer) {
    this.r = renderer;
    this.supported = renderer.capabilities.isWebGL2 && renderer.extensions.has('EXT_color_buffer_float');
    this.queue = []; this.state = 'idle'; this.version = 0;
    this.mat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: FRAG, uniforms: {}, depthTest: false, depthWrite: false });
    this.scene = new THREE.Scene();
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
    quad.frustumCulled = false;
    this.scene.add(quad);
    this.cam = new THREE.Camera();
    this.rts = {}; // by resolution level
  }

  // the world's textures (terrain, surface) and the antennas; call when the geometry changes
  setWorld(lab) {
    this.lab = lab;
    this.demTex?.dispose();
    const G = lab.demGeo;
    this.demTex = new THREE.DataTexture(lab.demHalf, G.nx, G.nz, THREE.RedFormat, THREE.HalfFloatType);
    this.demTex.minFilter = this.demTex.magFilter = THREE.LinearFilter;
    this.demTex.generateMipmaps = false; this.demTex.needsUpdate = true;
    this.setAntennas(lab);
  }
  // antennas only (the sandbox moves the antenna without rebuilding the world)
  setAntennas(lab) {
    this.lab = lab;
    for (const t of [this.tSec, this.tIdx, this.tList]) t?.dispose();
    const secs = lab.secs, st = new Float32Array(3 * 4 * secs.length);
    secs.forEach((s, i) => st.set([s.x, s.z, s.hAbs, s.az, (s.tilt * Math.PI) / 180, s.gain, s.pRE, s.radius, s.bwH, s.bwV, s.site, s.ground], i * 12));
    this.tSec = this.tex(st, 3, secs.length, THREE.RGBAFormat);
    // one candidate list for the whole map: every antenna (a lab has a handful), strongest-first order is moot
    // because pruning is off (prune 999)
    this.tIdx = this.tex(new Float32Array([0, secs.length]), 1, 1, THREE.RGFormat);
    const list = new Float32Array(1024); secs.forEach((_, i) => { list[i] = i; });
    this.tList = this.tex(list, 1024, 1, THREE.RedFormat);
  }
  tex(data, w, h, format) {
    const t = new THREE.DataTexture(data, w, h, format, THREE.FloatType);
    t.minFilter = t.magFilter = THREE.NearestFilter; t.generateMipmaps = false; t.needsUpdate = true;
    return t;
  }
  target(level) {
    const lab = this.lab, W = Math.ceil(lab.W / level), H = Math.ceil(lab.H / level);
    let rt = this.rts[level];
    if (!rt || rt.width !== W || rt.height !== H) {
      rt?.dispose();
      rt = this.rts[level] = new THREE.WebGLRenderTarget(W, H, { count: 2, type: THREE.FloatType, format: THREE.RGBAFormat, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
      for (const t of rt.textures) t.generateMipmaps = false;
    }
    return rt;
  }
  uniforms(level) {
    const lab = this.lab, S = lab.surface, G = lab.demGeo, M = lab.model, f = lab.band.f;
    const u = {
      tDem: this.demTex, tClut: S.fineTex, tClutC: S.coarseTex, tSec: this.tSec, tIdx: this.tIdx, tList: this.tList,
      uDem: new THREE.Vector4(G.x0, G.z0, G.cell, G.off), uDemN: new THREE.Vector2(G.nx, G.nz),
      uClut: new THREE.Vector4(S.x0, S.z0, S.cell, S.cell * 4), uClutN: new THREE.Vector2(S.nx, S.nz), uClutCN: new THREE.Vector2(S.cnx, S.cnz),
      uIdx: new THREE.Vector4(lab.map.x0, lab.map.z0, 1e7, 0), uIdxN: new THREE.Vector2(1, 1),
      uGrid: new THREE.Vector4(lab.map.x0, lab.map.z0, lab.grid * level, 0),
      uFreqMHz: f, uLambda: 299.792458 / f, uRxH: lab.rxH, uBel: lab.bel, uBody: 0, uScatter: M.scatter, uPrune: M.prune,
      uBld: M.buildings, uFtb: M.ftb, uSlaV: M.slaV, uCalA: 0, uCalB: 0, uGfloor: groundFloor(f), uTer: M.terrain, uVeg: M.foliage, uCanopy: M.canopy ?? 0, uLosBp: M.losBp ?? 0, uLocal: M.localUma ?? 0, uSide: M.sides ?? 0, uRelief: M.localRelief ?? 0,
      tLoad: this.tList, uLoadOn: 0,
    };
    for (const [k, v] of Object.entries(u)) { if (this.mat.uniforms[k]) this.mat.uniforms[k].value = v; else this.mat.uniforms[k] = { value: v }; }
  }

  // compute the map: preview (level 4) at once, the full map (level 1) in tiles. onPreview/onDone(level, rt)
  run({ onPreview, onDone } = {}) {
    if (!this.supported) throw new Error('This browser cannot render to float textures (EXT_color_buffer_float).');
    const v = ++this.version;
    this.onDone = onDone;
    // preview
    const pre = this.target(4);
    this.uniforms(4);
    this.draw(pre, null);
    onPreview?.(pre);
    // full map, in tiles
    const rt = this.target(1);
    this.queue = [];
    for (let y = 0; y < rt.height; y += TILE) for (let x = 0; x < rt.width; x += TILE) this.queue.push([x, y, Math.min(TILE, rt.width - x), Math.min(TILE, rt.height - y)]);
    // nearest the first antenna first
    const s0 = this.lab.secs[0], cx = (s0.x - this.lab.map.x0) / this.lab.grid, cy = (s0.z - this.lab.map.z0) / this.lab.grid;
    this.queue.sort((a, b) => Math.hypot(a[0] + a[2] / 2 - cx, a[1] + a[3] / 2 - cy) - Math.hypot(b[0] + b[2] / 2 - cx, b[1] + b[3] / 2 - cy));
    this.total = this.queue.length;
    this.state = 'running'; this.t0 = performance.now();
    this.runVersion = v;
  }
  draw(rt, rect) {
    const r = this.r, prev = r.getRenderTarget(), auto = r.autoClear;
    r.autoClear = false;
    if (rect) { rt.scissorTest = true; rt.scissor.set(...rect); }
    r.setRenderTarget(rt);
    r.render(this.scene, this.cam);
    rt.scissorTest = false;
    r.setRenderTarget(prev);
    r.autoClear = auto;
  }
  progress() { return this.state === 'running' ? 1 - this.queue.length / this.total : this.state === 'done' ? 1 : 0; }
  // a few tiles per frame (more while frames stay fast); at the end, the results are read back
  step(dt) {
    if (this.state !== 'running') return false;
    if (!this.perFrame) this.perFrame = 2;
    if (dt < 20) this.perFrame = Math.min(24, this.perFrame + 1); else if (dt > 40) this.perFrame = Math.max(1, this.perFrame - 1);
    const rt = this.target(1);
    this.uniforms(1);
    for (let n = 0; n < this.perFrame && this.queue.length; n++) this.draw(rt, this.queue.shift());
    if (!this.queue.length) {
      this.state = 'reading';
      const v = this.runVersion, W = rt.width, H = rt.height;
      const a = new Float32Array(W * H * 4), b = new Float32Array(W * H * 4);
      Promise.all([this.r.readRenderTargetPixelsAsync(rt, 0, 0, W, H, a, undefined, 0), this.r.readRenderTargetPixelsAsync(rt, 0, 0, W, H, b, undefined, 1)]).then(() => {
        if (v !== this.version) return; // a newer run started meanwhile
        this.pixels = a; this.aux = b; this.W = W; this.H = H;
        this.ms = performance.now() - this.t0;
        this.state = 'done';
        this.onDone?.(rt);
      });
    }
    return true;
  }
  // the result under a world position
  probe(x, z) {
    if (!this.pixels) return null;
    const lab = this.lab, i = Math.floor((x - lab.map.x0) / lab.grid), j = Math.floor((z - lab.map.z0) / lab.grid);
    if (i < 0 || j < 0 || i >= this.W || j >= this.H) return null;
    const k = (j * this.W + i) * 4, p = this.pixels, a = this.aux;
    return { rsrp: p[k], server: p[k + 1] % 4096, second: p[k + 3], total: p[k + 2], terrain: a[k + 2], urban: a[k + 3], foliage: Math.floor(a[k + 1] / 16), iFull: a[k] };
  }
}
