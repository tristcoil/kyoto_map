// A radio simulation area of the Japan mode: the Kyoto model's coverage engine (src/rf/engine.js, unchanged: the
// same shader, formulas, model parameters and checks) on a square of the streamed Japan data, built on demand.
//
// Frame. The area has its own fixed metric frame, independent of the 3D view's floating origin: its centre (mxc,
// myc) in Web Mercator metres (src/japan/tiles.js), snapped to 100 m; kW = cos φ of the centre;
//   local x = (mx − mxc)·kW (east),  z = (my − myc)·kW (south)
// true metres at the centre on the sphere of radius a = 6,378,137 m that Web Mercator's formulas use (EPSG:3857,
// https://epsg.io/3857; https://en.wikipedia.org/wiki/Web_Mercator_projection). Two departures, both small:
// - the scale drifts away from the centre: by tan φ · Δ/a, 0.13 % at 35° N for 12 km north or south
// - EPSG:3857 puts WGS84's latitudes and longitudes into the sphere's formulas, so on the ellipsoid it is not quite
//   conformal: a local metre is a/M − 1 = 0.34 % long north–south and 1 − a/N = 0.11 % short east–west of a true
//   one at 35° N (M, N: the meridional and prime-vertical radii, https://en.wikipedia.org/wiki/Earth_radius), so a
//   45° bearing turns by 0.13°. Distances are off by at most 0.34 %: 0.03 dB of free-space loss.
// The result map is the square ±size/2; the data (terrain, surface, antennas) covers ±(size/2 + margin), so every
// antenna that reaches into the map and every path to it lie on the rasters (the shader clamps reads at their edges).
//
// Inputs (src/japan/rf/worker.js): GSI DEM10B elevation (dem_png z14, ≈7.8 m pixels; smooth data, never the 3D
// view's terraced boards), buildings with their true heights (stored to 153 m: stats.capped, stats.hMaxBuilding),
// temples and shrines, tree crowns on a 5 m surface with the Kyoto rules, OpenCelliD masts and antennas
// (scripts/japan/cells.mjs) with neighbour distances over all of Japan, and an ESTIMATE of floor area by use for the
// traffic model.
//
// The display drapes the result through SIM.uSimFrame (src/rf/display.js): scene xz → area metres, kept in step with
// the floating origin by syncFrame() (call it every frame, or after world.rebaseIfFar()).
//
// Lifecycle. new RfArea({ world, renderer, centre }) → state 'idle'
//   loadCells()   the masts (worker, < 1 s): the area may shrink (fit), then this.cov (Coverage) and this.multi
//                 (MultiBand) exist, without inputs → state 'cells', event 'cells'
//   cov.load()    = rasters(): the inputs built in the worker ('progress' events { done, total, phase }; this.progress),
//                 then set on the Coverage (setSurvey) and uploaded to the GPU in bands over many frames → state
//                 'ready', event 'ready' (this.stats: counts, peak, ms { total, wall, main, upload }). The panel
//                 prefetches it when the layer opens; Coverage.start() waits for it
//   build()       loadCells() then rasters() (scripts: window.__japan.rf.buildAt)
//   update(dt)    syncFrame() and a run's steps (for scripts that drive an area alone; the Japan mode's interface
//                 steps runs in the panel's update(), as Kyoto's, and calls syncFrame() only)
//   cancel()      stop what is in flight, in any phase (the cells, the worker's build, the banded upload): the worker
//                 goes, the pending promises reject with Error('cancelled') (no 'error' event), the half-uploaded
//                 textures are freed, state back to 'cells' ('idle' without cells). A later loadCells() / rasters()
//                 starts again. Each build holds a token that cancel() and dispose() move on, so a stale build
//                 never touches the area again
//   dispose()     the worker, the GPU, and the draping if this area drapes; 'error' events carry the message: one
//                 plain sentence (the worker sends err.message, never a stack)

import * as THREE from 'three';
import { Coverage, Surface, heightTexture } from '../../rf/engine.js';
import { MultiBand } from '../../rf/multiband.js';
import { SIM } from '../../rf/display.js';
import { lonToMx, latToMy, mxToLon, myToLat } from '../tiles.js';

export const AREA = { size: 16000, margin: 4000, snap: 100, minSize: 4000, minMargin: 1500 };
// The engine numbers an operator's antennas in one run and packs the best and second server into one float of its
// result (best + 4096 · (second + 1), exact below 2²⁴): at most 4,095 antennas per operator. Where the network is
// denser (central Tokyo, Osaka) the area shrinks (the margin first, then the map) until every operator fits
export const MAX_ANTENNAS = 4095;
const STEP = 10; // the boards of the Japan mode's terrain near the view: 10 m bands from sea level (src/japan/terrain.js)

// The smooth elevation of an area in its metres: exactly what the simulation reads (the same bilinear sampling as
// Coverage.demAt and the shader's ground()), with band() / level() of the 3D view's 10 m boards for drawings that
// show the steps against the data (src/ui/method.js)
export class AreaTerrain {
  constructor(geo, demF) {
    this.geo = geo; this.demF = demF;
    this.x0 = geo.x0; this.z0 = geo.z0; this.x1 = geo.x0 + geo.nx * geo.cell; this.z1 = geo.z0 + geo.nz * geo.cell;
    this.cell = geo.cell; this.nx = geo.nx; this.nz = geo.nz;
    this.step = STEP; this.hBase = 0;
  }
  heightAt(x, z) {
    const G = this.geo, D = this.demF;
    const fx = (x - G.x0) / G.cell + G.off - 0.5, fz = (z - G.z0) / G.cell + G.off - 0.5;
    const i0 = Math.floor(fx), j0 = Math.floor(fz), ax = fx - i0, az = fz - j0;
    const cx = (i) => Math.min(G.nx - 1, Math.max(0, i)), cz = (j) => Math.min(G.nz - 1, Math.max(0, j));
    const v = (i, j) => D[cz(j) * G.nx + cx(i)];
    return (v(i0, j0) * (1 - ax) + v(i0 + 1, j0) * ax) * (1 - az) + (v(i0, j0 + 1) * (1 - ax) + v(i0 + 1, j0 + 1) * ax) * az;
  }
  band(h) { return Math.floor((h - this.hBase) / this.step); }
  level(k) { return this.hBase + k * this.step; }
}

let workerSeq = 0;
let drapeOwner = null; // the area whose frame the display drapes through (syncFrame); only it resets the display
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

// A large DataTexture to the GPU in bands of rows, one band per frame, each within a few milliseconds: three.js
// allocates the storage (texStorage2D; nothing is copied while source.dataReady is false), then the rows go up with
// texSubImage2D through three's own state (its cache of bindings and pixel-store settings stays right). A band is at
// most 2 MB and shrinks to keep each frame's copy near `budget` ms. stats: { frames, maxMs, ms }; stop(): give up
const GL_FORMAT = { [THREE.RedFormat]: 'RED', [THREE.RGFormat]: 'RG', [THREE.RGBAFormat]: 'RGBA' };
const GL_TYPE = { [THREE.FloatType]: 'FLOAT', [THREE.HalfFloatType]: 'HALF_FLOAT', [THREE.UnsignedByteType]: 'UNSIGNED_BYTE' };
async function uploadInBands(renderer, tex, stats, stop, budget = 4) {
  const gl = renderer.getContext(), st = renderer.state, { width: w, height: h, data } = tex.image;
  const per = data.length / (w * h); // values per texel
  await nextFrame();
  if (stop()) throw new Error('cancelled');
  tex.source.dataReady = false;
  renderer.initTexture(tex); // storage and sampling parameters only
  tex.source.dataReady = true;
  const glTex = renderer.properties.get(tex).__webglTexture, format = gl[GL_FORMAT[tex.format]], type = gl[GL_TYPE[tex.type]];
  const maxRows = Math.max(1, Math.floor((2 << 20) / (w * data.BYTES_PER_ELEMENT * per)));
  let y = 0, rows = Math.max(1, Math.floor(maxRows / 8));
  while (y < h) {
    await nextFrame();
    if (stop()) throw new Error('cancelled');
    const n = Math.min(rows, h - y), t0 = performance.now();
    st.bindTexture(gl.TEXTURE_2D, glTex);
    st.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    st.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    st.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, w, n, format, type, data, y * w * per);
    const ms = performance.now() - t0;
    stats.frames++; stats.ms += ms; stats.maxMs = Math.max(stats.maxMs, ms);
    y += n;
    // the next band: as many rows as fit the budget at this band's speed (at most doubling)
    rows = Math.max(1, Math.min(maxRows, rows * 2, Math.floor((n * budget) / Math.max(ms, 0.05))));
  }
}

// the cells of a Kyoto-schema network (with nn, lonLat) inside a square, re-indexed
export function cropCells(d, ext) {
  const out = { ...d, sites: [], sectors: [], siteEnbs: [], sectorCells: [], observed: [], nn: [], lonLat: [], cells: { lte: d.operators.map(() => 0), nr: d.operators.map(() => 0), legacy: d.operators.map(() => 0) } };
  const map = new Map(), iCells = d.sectorFields.indexOf('cells'), iNr = d.sectorFields.indexOf('nr');
  d.sites.forEach((s, i) => {
    if (!(s[0] > ext.x0 + 1 && s[0] < ext.x1 - 1 && s[1] > ext.z0 + 1 && s[1] < ext.z1 - 1)) return;
    const si = out.sites.length, s0 = out.sectors.length;
    out.sites.push([s[0], s[1], s[2], s[3], s0, s[5], s[6]]);
    out.siteEnbs.push(d.siteEnbs[i]); out.nn.push(d.nn[i]); out.lonLat.push(d.lonLat[i]);
    for (let k = 0; k < s[5]; k++) {
      const t = d.sectors[s[4] + k].slice();
      t[0] = si;
      map.set(s[4] + k, out.sectors.length);
      out.sectors.push(t); out.sectorCells.push(d.sectorCells[s[4] + k]);
      if (iCells >= 0) out.cells.lte[s[2]] += t[iCells];
      if (iNr >= 0) out.cells.nr[s[2]] += t[iNr];
    }
  });
  for (const [x, z, g] of d.observed) { const k = map.get(g); if (k !== undefined) out.observed.push([x, z, k]); }
  return out;
}

export class RfArea extends EventTarget {
  // world: the JapanWorld (its floating origin), renderer: the view's WebGLRenderer, dataBase: where the data folder
  // is served ('/japan-data/'), archive: { url, layout } of the tile packages (default: the world's), centre: [lon, lat]
  constructor({ world, renderer, dataBase = '/japan-data/', archive = null, centre, size = AREA.size, margin = AREA.margin, cacheSize = 2 }) {
    super();
    this.world = world; this.renderer = renderer; this.base = dataBase;
    this.archive = archive ?? { url: world.url, layout: world.layout || 'single' };
    this.mxc = Math.round(lonToMx(centre[0]) / AREA.snap) * AREA.snap;
    this.myc = Math.round(latToMy(centre[1]) / AREA.snap) * AREA.snap;
    this.lon = mxToLon(this.mxc); this.lat = myToLat(this.myc);
    this.kW = Math.cos((this.lat * Math.PI) / 180);
    this.size = size; this.margin = margin; this.cacheSize = cacheSize;
    const h = size / 2, e = h + margin;
    this.map = { x0: -h, z0: -h, x1: h, z1: h };
    this.ext = { x0: -e, z0: -e, x1: e, z1: e };
    this.state = 'idle'; // 'cells' (masts in, Coverage made) → 'building' (rasters) → 'ready'; 'error', 'disposed'
    this.float = null; // 32-bit float terrain: null = when the GPU filters it
    this.progress = null; // the rasters' build: { done, total, phase }
    this.cellsData = null; this.cov = null; this.multi = null; this.terrain = null; this.stats = null; this.error = null;
    this.jobs = new Map();
    this._tok = 0; // the current build's token (rasters()); cancel() and dispose() move it on
    this._frameKey = '';
  }

  // ---------------------------------------------------------------- frame
  get frame() { return { mxc: this.mxc, myc: this.myc, kW: this.kW }; }
  toLocal(lon, lat) { return [(lonToMx(lon) - this.mxc) * this.kW, (latToMy(lat) - this.myc) * this.kW]; }
  toLonLat(x, z) { return [mxToLon(this.mxc + x / this.kW), myToLat(this.myc + z / this.kW)]; }
  // each axis alone (x depends on the longitude only, z on the latitude only), e.g. for src/rf/measure.js parseLog
  toX(lon) { return (lonToMx(lon) - this.mxc) * this.kW; }
  toZ(lat) { return (latToMy(lat) - this.myc) * this.kW; }
  // the scene (the world's floating origin { mx, my, k }: scene = (merc − origin) · k) and the area's metres
  sceneToLocal(x, z) { const o = this.world.origin; return [(o.mx + x / o.k - this.mxc) * this.kW, (o.my + z / o.k - this.myc) * this.kW]; }
  localToScene(x, z) { const o = this.world.origin; return [(this.mxc + x / this.kW - o.mx) * o.k, (this.myc + z / this.kW - o.my) * o.k]; }
  // a scene rectangle { x0, z0, x1, z1, cx, cz } in the area's metres (the map is axis-aligned in both: a rectangle)
  sceneRectToLocal(r) {
    const [x0, z0] = this.sceneToLocal(r.x0, r.z0), [x1, z1] = this.sceneToLocal(r.x1, r.z1), [cx, cz] = this.sceneToLocal(r.cx ?? (r.x0 + r.x1) / 2, r.cz ?? (r.z0 + r.z1) / 2);
    return { x0, z0, x1, z1, cx, cz };
  }
  // metres per scene unit, and the scene → area transform as the display's uniform: local = scene · x + (y, z)
  simFrame(v = new THREE.Vector3()) {
    const o = this.world.origin;
    return v.set(this.kW / o.k, (o.mx - this.mxc) * this.kW, (o.my - this.myc) * this.kW);
  }
  // the display in step with the floating origin (cheap; call every frame or after a rebase), and the result drawn
  // only inside the map
  syncFrame() {
    const o = this.world.origin, k = `${o.mx},${o.my},${o.k}`;
    if (k !== this._frameKey || SIM.uSimClip.value !== 1 || drapeOwner !== this) { this.simFrame(SIM.uSimFrame.value); SIM.uSimClip.value = 1; this._frameKey = k; drapeOwner = this; }
  }
  contains(x, z, data = false) { const r = data ? this.ext : this.map; return x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1; }
  // the map's corners in lon/lat [w, s, e, n]
  bbox(data = false) { const r = data ? this.ext : this.map; const [w, n] = this.toLonLat(r.x0, r.z0), [e, s] = this.toLonLat(r.x1, r.z1); return [w, s, e, n]; }

  // ---------------------------------------------------------------- building
  worker() {
    if (this._w) return this._w;
    const w = (this._w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module', name: `rf-area-${++workerSeq}` }));
    w.onmessage = (e) => {
      const m = e.data, job = this.jobs.get(m.id);
      if (!job) return;
      if (m.type === 'progress') { job.onProgress?.(m); this.dispatchEvent(new CustomEvent('progress', { detail: m })); return; }
      this.jobs.delete(m.id);
      if (m.type === 'error') job.reject(new Error(m.error));
      else if (m.type === 'cancelled') job.reject(new Error('cancelled'));
      else job.resolve(m);
    };
    // (a script error the worker did not catch, or a worker that could not start; the details are in its console)
    w.onerror = (e) => {
      e.preventDefault?.();
      const msg = String(e.message || '').replace(/^(Uncaught\s+)?(\w*Error:\s*)?/, '').split('\n')[0].trim();
      for (const j of this.jobs.values()) j.reject(new Error(msg ? `The simulation area's worker failed: ${msg}${/[.!?]$/.test(msg) ? '' : '.'}` : "The simulation area's worker failed to start or stopped."));
      this.jobs.clear(); this._w = null; w.terminate();
    };
    return w;
  }
  ask(msg, onProgress = null) {
    const id = (this._id = (this._id || 0) + 1);
    return new Promise((resolve, reject) => {
      this.jobs.set(id, { resolve, reject, onProgress });
      this.worker().postMessage({ ...msg, id });
    });
  }

  // the masts and antennas inside the data extent, in the Kyoto cells.json schema (version 2), local metres:
  //   sites [x, z, op, enb, sector0, nsec, tac], sectors [site, az, offset, layers, nr, cells, samples, updated, key],
  //   siteEnbs, sectorCells, observed [x, z, sector], operators, cells { lte, nr, legacy } (antennas' cells in the area;
  //   legacy 0), snapshot; and per site nn (m, nearest mast of the same operator over all of Japan, −1 none) and
  //   lonLat [lon, lat]; cellsJapan: the counts of all of Japan; blocks: the z10 blocks read
  // Where the network is too dense for the requested size (MAX_ANTENNAS), the area is made smaller first (this.size,
  // margin, map, ext change; this.fitted says from what)
  async loadCells() {
    if (this.cellsData) return this.cellsData;
    if (!this._cells) {
      this._cells = this.ask({ type: 'cells', base: this.base, frame: this.frame, ext: this.ext }).then((m) => {
        if (this.state === 'disposed') throw new Error('cancelled');
        this.cellsData = this.fit(m.data);
        this.makeCoverage();
        if (this.state === 'idle') this.state = 'cells';
        this.dispatchEvent(new CustomEvent('cells', { detail: this.cellsData }));
        return this.cellsData;
      }, (e) => { this._cells = null; throw e; });
    }
    return this._cells;
  }
  // the largest map (then margin) on which no operator has more than MAX_ANTENNAS antennas; the cells cropped to it
  fit(data) {
    const count = (e) => {
      const n = data.operators.map(() => 0);
      for (const s of data.sites) if (Math.max(Math.abs(s[0]), Math.abs(s[1])) < e - 1) n[s[2]] += s[5];
      return Math.max(...n);
    };
    const want = { size: this.size, margin: this.margin };
    let pick = null;
    for (let size = this.size; size >= AREA.minSize && !pick; size -= 2000) {
      for (const margin of [this.margin, 3000, 2000, AREA.minMargin].filter((m, i, a) => m <= this.margin && a.indexOf(m) === i)) {
        if (count(size / 2 + margin) <= MAX_ANTENNAS) { pick = { size, margin }; break; }
      }
    }
    if (!pick) throw new Error(`Too many antennas here for one simulation area (more than ${MAX_ANTENNAS} of one operator within ±${(AREA.minSize / 2 + AREA.minMargin) / 1000} km).`);
    if (pick.size === this.size && pick.margin === this.margin) { this.fitted = null; return data; }
    this.size = pick.size; this.margin = pick.margin;
    const h = pick.size / 2, e = h + pick.margin;
    this.map = { x0: -h, z0: -h, x1: h, z1: h };
    this.ext = { x0: -e, z0: -e, x1: e, z1: e };
    this.fitted = { requested: want, used: pick, antennas: count(e), reason: `more than ${MAX_ANTENNAS} antennas of one operator` };
    return cropCells(data, this.ext);
  }

  // The Coverage and MultiBand exist as soon as the cells are in (the map is known then: a dense network has made
  // it smaller), without their inputs. Their inputs, the rasters, are built in the worker when Coverage.load() is
  // called: the panel prefetches it when the layer opens, and a run waits for it (Coverage.start). Kyoto's own
  // load() reads the Kyoto files; here it is this area's rasters()
  makeCoverage() {
    if (this.cov) return this.cov;
    const world = { meta: { map: this.map }, terrain: null, treeData: { n: 0 } };
    const cov = new Coverage(this.renderer, world, this.cellsData, { cacheSize: this.cacheSize });
    cov.area = this;
    cov.load = () => this.rasters();
    this.cov = cov;
    this.multi = new MultiBand(cov);
    return cov;
  }

  // the rasters (in the worker), set on the Coverage: resolves to it once it can run. onProgress({ done, total,
  // phase }), also dispatched as 'progress' events; 'ready' once done. float: 32-bit float terrain (default: when
  // the GPU filters it). The main thread's share after the worker (textures made, then uploaded to the GPU in bands
  // over many frames) is in this.stats.ms.main and .upload
  rasters({ onProgress = null, float = null } = {}) {
    if (this.cov?.surface) return Promise.resolve(this.cov);
    if (this._rasters) return this._rasters;
    if (this.state === 'disposed') return Promise.reject(new Error('cancelled'));
    // this build's token: cancel() / dispose() move this._tok on, and the build stops at its next step
    const tok = ++this._tok, live = () => this._tok === tok && this.state !== 'disposed';
    const stale = () => { if (!live()) throw new Error('cancelled'); };
    this.state = 'building'; this.error = null;
    const t0 = performance.now();
    float = float ?? this.float ?? this.renderer.extensions.has('OES_texture_float_linear');
    this._rasters = (async () => {
      const cells = await this.loadCells(); // first: a dense network makes the area smaller
      stale();
      this.progress = { done: 0, total: 0, phase: 'tiles' };
      const m = await this.ask({ type: 'build', base: this.base, archive: this.archive, frame: this.frame, ext: this.ext, map: this.map, float }, (p) => { if (live()) { this.progress = p; onProgress?.(p); } });
      stale();
      const tMain = performance.now();
      const st = m.stats;
      const surface = Surface.fromRaster(m.surface);
      const { demTex, demF } = heightTexture(m.dem.data, m.dem.geo.nx, m.dem.geo.nz, m.dem.demF);
      const n = m.use.nx * m.use.nz;
      const use = { nx: m.use.nx, nz: m.use.nz, cell: m.use.cell, layers: [0, 1, 2, 3].map((L) => m.use.data.subarray(L * n, (L + 1) * n)), estimate: true };
      const terrain = new AreaTerrain(m.dem.geo, demF);
      const pct = (a) => `${Math.round((a / Math.max(1, st.buildings)) * 100)}%`;
      const sources = {
        terrain: `GSI DEM10B 10 m (dem_png z14, ≈${m.dem.geo.cell.toFixed(1)} m pixels)${st.demPackage ? `; ${st.demPackage} of ${st.tiles} tiles from the 3D tiles' own grid (DEM10B smoothed over ≈22 m)` : ''}`,
        buildings: `PLATEAU / OpenStreetMap footprints from the Japan tiles (${st.buildings.toLocaleString('en')} building rectangles: ${pct(st.surveyed)} surveyed heights, ${pct(st.osmHeight)} OpenStreetMap heights or storeys, ${pct(st.estimated)} estimated), ${st.heritage.toLocaleString('en')} temple, shrine and castle buildings, ${st.trees.toLocaleString('en')} tree crowns`,
        traffic: 'Estimate: floor area by use from footprint × storeys, by building type (storeys from surveyed roof heights in 3.2 m for homes, 4.2 m shops and offices, 4.4 m civic, 5.5 m industry, rounded down; from OpenStreetMap levels or estimated otherwise); not surveyed use',
      };
      const mainMs = performance.now() - tMain;
      // the GPU copies, in bands of rows over many frames: the terrain and the 5 m surface of a 24 km square are tens
      // of MB each, and one upload took 300-500 ms here (a run's first frame would carry them all)
      const tUp = performance.now(), up = { frames: 0, maxMs: 0, ms: 0 };
      try {
        for (const tex of [demTex, surface.coarseTex, surface.fineTex]) await uploadInBands(this.renderer, tex, up, () => !live());
        stale();
      } catch (e) { demTex.dispose(); surface.fineTex.dispose(); surface.coarseTex.dispose(); throw e; }
      const cov = this.cov;
      this.terrain = terrain;
      cov.world.terrain = terrain; cov.world.treeData.n = st.trees;
      cov.terrain = terrain;
      cov.setSurvey({ surface, demTex, demF, demGeo: m.dem.geo, use, sources });
      this.stats = { ...st, ms: { ...st.ms, wall: performance.now() - t0, main: mainMs, upload: { ...up, wall: performance.now() - tUp } }, float, sites: cells.sites.length, sectors: cells.sectors.length, size: this.size, margin: this.margin, fitted: this.fitted || null };
      this.state = 'ready';
      // the worker's job is done (its archive readers and caches go with it)
      if (!this.jobs.size) { this._w?.terminate(); this._w = null; }
      this.syncFrame();
      this.dispatchEvent(new CustomEvent('ready', { detail: this.stats }));
      return cov;
    })().catch((e) => {
      // a stale build (cancelled, disposed, or replaced by a newer one) leaves the area alone
      if (!live()) throw e.message === 'cancelled' ? e : new Error('cancelled');
      this._rasters = null; this.progress = null;
      if (e.message === 'cancelled') { this.state = this.cellsData ? 'cells' : 'idle'; throw e; }
      this.state = 'error'; this.error = e.message;
      this.dispatchEvent(new CustomEvent('error', { detail: e.message }));
      throw e;
    });
    return this._rasters;
  }
  // the cells, then the rasters: resolves to the Coverage, ready to run (scripts; the interface calls loadCells()
  // and lets the panel's prefetch or the first run call cov.load())
  async build({ onProgress = null, float = null } = {}) {
    await this.loadCells();
    return this.rasters({ onProgress, float });
  }
  // stop what is in flight, in any phase: the cells, the worker's build, the banded upload. The worker goes, its
  // promises reject with 'cancelled', the build's token moves on (a stale build stops at its next step and frees its
  // textures). Safe to call at any time: on a ready area it only lets the idle worker go (there is none)
  cancel() {
    this._tok++;
    for (const j of this.jobs.values()) j.reject(new Error('cancelled'));
    this.jobs.clear();
    if (this._w) { this._w.terminate(); this._w = null; }
    if (!this.cellsData) this._cells = null;
    if (this.state === 'building') { this._rasters = null; this.progress = null; this.state = this.cellsData ? 'cells' : 'idle'; }
  }

  // every frame: the display's frame, and the simulation's tiles (a few per frame, more while frames are fast)
  update(dt = 16) {
    if (this.state === 'disposed') return false;
    this.syncFrame();
    if (!this.cov) return false;
    // as the Kyoto model's loop: several bands fold the finished one in and start the next; the run computes its tiles
    if (this.multi.active) this.multi.step();
    if (this.cov.state === 'running') return this.cov.step(dt);
    return this.multi.active;
  }

  // everything: the worker, the GPU (render target, rasters, tables), the draping (Kyoto's frame again)
  dispose() {
    this.cancel();
    this.multi?.stop();
    this.cov?.dispose();
    this.cov = this.multi = null;
    this.state = 'disposed';
    // the draping back to Kyoto's frame, unless another area drapes now (one never shown leaves it alone)
    if (drapeOwner === this) {
      drapeOwner = null;
      SIM.uSimFrame.value.set(1, 0, 0);
      SIM.uSimClip.value = 0;
      SIM.uSimOn.value = 0;
    }
  }
}
