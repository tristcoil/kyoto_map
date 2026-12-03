// Several frequency bands at once: each band is an ordinary Coverage run (computed, cached and verified exactly
// as a single band), and the finished runs are folded into one composite map:
//   r = the strongest signal of any band (dBm), g = its sector + 4096 × (second sector + 1) in the composite's own
//   sector list, a = the second-strongest signal from another antenna, and
//   b = the highest band with a usable signal + 16 × how many bands have one + 256 × the strongest band
//   (band indices in BANDS order, which is by frequency; usable = RSRP ≥ −110 dBm, the reliability threshold).
// The extras (aux) are the strongest band's. The display reads the composite instead of the run's render target
// (src/rf/display.js modes 13 and 14 decode b); the per-band signal at every computed cell is kept (0.1 dB) for the
// readout at a clicked spot.
//
// The bands are computed one after the other over the same area: the chosen sites' reach, or the view when the
// run started (the composite does not grow with the camera), or the whole map.

import * as THREE from 'three';
import { SIM } from './display.js';
import { BANDS, CALIBRATION, buildingEntryLoss, VARIABILITY } from './engine.js';

export const BAND_ORDER = Object.keys(BANDS); // by frequency
const USABLE = VARIABILITY.threshold;
const NONE = -32768;

export class MultiBand {
  constructor(cov) {
    this.cov = cov;
    this.active = false;
    this.state = 'idle'; // 'running' (a band is computing), 'done', 'error'
  }

  // opts: as for Coverage.start, without band; bands: band keys (any order)
  start(opts, bands) {
    const cov = this.cov;
    this.stop(false);
    this.bands = [...new Set(bands)].sort((a, b) => BAND_ORDER.indexOf(a) - BAND_ORDER.indexOf(b));
    this.opts = { ...opts, load: opts.site !== null || opts.sites?.length ? 0 : opts.load === 'time' ? 0.5 : opts.load };
    this.i = 0; this.comp = null; this.summary = null; this.error = null; this.skipped = [];
    this.ms = 0; this.t0 = performance.now();
    this.active = true; this.state = 'running';
    SIM.uSimOn.value = 0;
    this.next();
  }
  // the band at i: started, or skipped when it has nothing to simulate (5G only where it was seen)
  next() {
    const cov = this.cov;
    while (this.i < this.bands.length) {
      const band = this.bands[this.i];
      try {
        cov.start({ ...this.opts, band });
        if (cov.state === 'error') throw new Error(cov.error);
        return;
      } catch (e) {
        this.skipped.push({ band, why: e.message });
        this.i++;
      }
    }
    this.finish();
  }
  stop(clear = true) {
    if (!this.active) return;
    this.active = false; this.state = 'idle';
    this.comp = null; this.summary = null;
    for (const t of [this.tex, this.auxTex, this.secTex]) t?.dispose();
    this.tex = this.auxTex = this.secTex = null;
    if (clear) SIM.uSimOn.value = 0;
  }
  get computing() { return this.active && this.state === 'running'; }
  // 0-1 over all bands
  progress() {
    if (!this.active) return 0;
    if (this.state === 'done') return 1;
    return Math.min(1, (this.i + (this.cov.loading ? 0 : this.cov.progress())) / this.bands.length);
  }
  get band() { return this.bands?.[Math.min(this.i, this.bands.length - 1)]; }

  // every frame: fold a finished band in and start the next; keep the composite on screen
  step() {
    if (!this.active) return false;
    const cov = this.cov;
    if (this.state === 'running') {
      if (cov.state === 'error') { this.skipped.push({ band: this.band, why: cov.error }); this.i++; this.next(); }
      else if (cov.state === 'done' && !cov.loading && !cov.pending && cov.params?.band === this.bands[this.i]) {
        this.ms += cov.ms;
        this.fold();
        this.i++;
        this.next();
      }
    }
    this.show();
    return true;
  }
  // the composite on the map (the runs bind their own render target as they start)
  show() {
    if (!this.tex) { SIM.uSimOn.value = 0; return; }
    SIM.tSim.value = this.tex; SIM.tSimAux.value = this.auxTex; SIM.tSimSec.value = this.secTex;
    SIM.uSimHideWorst.value = this.alone ? 1 : 0;
    SIM.uSimOn.value = 1;
  }
  get alone() { return this.opts && (this.opts.site !== null && this.opts.site !== undefined || !!this.opts.sites?.length); }

  // the finished run of band i into the composite
  fold() {
    const cov = this.cov, W = cov.W, H = cov.H, n = W * H;
    if (!this.comp) {
      const px = new Float32Array(n * 4), ax = new Float32Array(n * 4);
      for (let k = 0; k < n * 4; k += 4) { px[k] = -999; px[k + 1] = 0; px[k + 2] = 0; px[k + 3] = -999; ax[k] = -999; }
      this.comp = { px, ax, tiles: new Uint8Array(cov.grid.length), secs: [], idOf: new Map(), rsrp: this.bands.map(() => null), stats: [] };
    }
    const C = this.comp, P = cov.pixels, A = cov.aux, bi = this.i, key = this.bands[bi], gIdx = BAND_ORDER.indexOf(key);
    const R = (C.rsrp[bi] = new Int16Array(n).fill(NONE));
    // the run's sectors in the composite's list (the same antenna on every band is one sector)
    const id = cov.secs.map((t) => {
      let k = C.idOf.get(t.global);
      if (k === undefined) { k = C.secs.length; C.idOf.set(t.global, k); C.secs.push(t); }
      return k;
    });
    const st = { band: key, cells: 0, usable: 0, reach: 0, sectors: cov.secs.length, ms: cov.ms };
    const X = cov.map.x0, Z = cov.map.z0, G = 10;
    cov.tileState.forEach((s, t) => {
      if (s !== 3) return;
      C.tiles[t] = 3;
      const [tx, ty, tw, th] = cov.grid[t];
      for (let j = ty; j < ty + th; j++) for (let i = tx; i < tx + tw; i++) {
        const p = j * W + i, k = p * 4, r = P[k];
        if (r < -900) continue;
        R[p] = Math.max(-32767, Math.round(r * 10));
        st.cells++;
        const gb = id[P[k + 1] % 4096], s2 = Math.floor(P[k + 1] / 4096) - 1, g2 = s2 >= 0 ? id[s2] : -1, r2 = P[k + 3];
        const usable = r >= USABLE;
        if (usable) {
          st.usable++;
          const sec = C.secs[gb];
          st.reach = Math.max(st.reach, Math.hypot(X + (i + 0.5) * G - sec.x, Z + (j + 0.5) * G - sec.z));
        }
        const enc = C.px[k + 2];
        let top = enc % 16, cnt = Math.floor(enc / 16) % 16, best = Math.floor(enc / 256);
        if (usable) { cnt++; top = gIdx; }
        let cb, cs, ca;
        if (C.px[k] < -900) {
          C.px[k] = r; cb = gb; cs = g2; ca = r2; best = gIdx;
          C.ax.set(A.subarray(k, k + 4), k);
        } else {
          cb = C.px[k + 1] % 4096; cs = Math.floor(C.px[k + 1] / 4096) - 1; ca = C.px[k + 3];
          if (r > C.px[k]) {
            // a new strongest antenna; the second is the best of the rest from another antenna
            let v2 = -999, n2 = -1;
            for (const [v, s] of [[C.px[k], cb], [ca, cs], [r2, g2]]) if (s >= 0 && s !== gb && v > v2) { v2 = v; n2 = s; }
            C.px[k] = r; cb = gb; cs = n2; ca = v2; best = gIdx;
            C.ax.set(A.subarray(k, k + 4), k);
          } else {
            for (const [v, s] of [[r, gb], [r2, g2]]) if (s >= 0 && s !== cb && v > ca) { ca = v; cs = s; }
          }
        }
        C.px[k + 1] = cb + 4096 * (cs + 1);
        C.px[k + 2] = top + 16 * cnt + 256 * best;
        C.px[k + 3] = ca;
      }
    });
    C.stats[bi] = st;
    this.upload();
  }
  upload() {
    const cov = this.cov, C = this.comp;
    const wrap = (a, w, h, fmt = THREE.RGBAFormat) => { const t = new THREE.DataTexture(a, w, h, fmt, THREE.FloatType); t.minFilter = t.magFilter = THREE.NearestFilter; t.generateMipmaps = false; t.needsUpdate = true; return t; };
    this.tex?.dispose(); this.auxTex?.dispose(); this.secTex?.dispose();
    this.tex = wrap(C.px, cov.W, cov.H);
    this.auxTex = wrap(C.ax, cov.W, cov.H);
    // per composite sector, as the display expects: load (none: the sites alone, else the run's), site, x, z
    const m = C.secs.length, w = Math.min(1024, Math.max(1, m)), h = Math.max(1, Math.ceil(m / 1024));
    const d = new Float32Array(w * h * 4), load = this.alone ? 0 : this.opts.load ?? 0.5;
    C.secs.forEach((t, i) => d.set([load, t.site, t.x, t.z], i * 4));
    this.secTex = wrap(d, w, h);
  }

  finish() {
    const cov = this.cov;
    this.ms += performance.now() - this.t0 - this.ms; // wall time of the whole stack
    if (!this.comp) { this.state = 'error'; this.error = this.skipped[0]?.why || 'Nothing to simulate on these bands.'; SIM.uSimOn.value = 0; return; }
    const C = this.comp;
    this.view = this.proxy();
    // statistics as for one run (signal classes, the measured-centre check, one site's antennas), on the composite
    const sum = cov.analyse.call(this.view);
    delete sum.sinrMedian;
    sum.load = null;
    if (this.alone) sum.site = cov.siteStats.call(this.view);
    // per band: its footprint, and where it is the highest usable band
    const top = new Array(BAND_ORDER.length).fill(0);
    let union = 0;
    C.tiles.forEach((s, t) => {
      if (s !== 3) return;
      const [tx, ty, tw, th] = cov.grid[t];
      for (let j = ty; j < ty + th; j++) for (let i = tx; i < tx + tw; i++) {
        const k = (j * cov.W + i) * 4;
        if (C.px[k] < -900) continue;
        const enc = C.px[k + 2], cnt = Math.floor(enc / 16) % 16;
        if (!cnt) continue;
        union++; top[enc % 16]++;
      }
    });
    sum.bands = this.bands.map((b, i) => {
      const s = C.stats[i];
      return s ? { ...s, km2: (s.usable * 100) / 1e6, share: s.cells ? s.usable / s.cells : 0, top: union ? top[BAND_ORDER.indexOf(b)] / union : 0 } : { band: b, skipped: true };
    });
    sum.union = (union * 100) / 1e6;
    let tiles = 0;
    C.tiles.forEach((s) => { if (s === 3) tiles++; });
    sum.all = tiles === cov.grid.length;
    sum.km2 = (tiles * 96 * 96 * 100) / 1e6;
    this.summary = sum;
    this.state = 'done';
    this.show();
  }
  // the Coverage seen through the composite: its pixels, sectors and parameters
  proxy() {
    const cov = this.cov, C = this.comp;
    const v = Object.create(cov);
    Object.assign(v, { pixels: C.px, aux: C.ax, secs: C.secs, tileState: C.tiles, loads: null, demand: null, params: { ...cov.params, bands: this.bands, load: this.opts.load } });
    return v;
  }

  // the readout at a spot: the composite's values, which band is strongest, every band's signal there
  probe(x, z) {
    if (this.state !== 'done' || !this.view) return null;
    const cov = this.cov, p = cov.probe.call(this.view, x, z);
    if (!p) return null;
    const pix = p.j * cov.W + p.i, enc = this.comp.px[pix * 4 + 2];
    p.sinr = null; // no interference across bands: quality is per band
    p.band = BAND_ORDER[Math.floor(enc / 256)];
    p.nBands = Math.floor(enc / 16) % 16;
    p.top = p.nBands ? BAND_ORDER[enc % 16] : null;
    p.perBand = this.bands.map((b, i) => {
      const R = this.comp.rsrp[i];
      return { band: b, rsrp: R && R[pix] !== NONE ? R[pix] / 10 : null };
    });
    return p;
  }
  // the Coverage as one band's run, for tracing a single path on that band (src/rf/path.js tracePath): its band
  // table, building entry loss, calibration and the antenna as modelled on that band
  bandView(key, sec) {
    const cov = this.cov, p = cov.params, v = Object.create(cov);
    v.band = BANDS[key];
    v.params = { ...p, band: key };
    v.bel = buildingEntryLoss(BANDS[key].f / 1000, this.opts.bel || 'low');
    v.cal = CALIBRATION.get(`${p.op}:${key}`) || { a: 0, b: 0 };
    let s = sec;
    try { s = cov.sectors(p.op, key, { only5g: false, site: null, sites: [sec.site], cells: [sec.global] })[0] || sec; } catch { /* keep */ }
    return { view: v, sec: s };
  }
}
