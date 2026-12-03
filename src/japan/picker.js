// The area map: a map of the whole country, drawn in tiles from the offline data (src/japan/maptile.js), on
// which you choose where to go. Relief, land cover, water, roads and towns, sharp at every zoom: the coarse
// zooms come from the map's own pyramid (overview.mjs), from zoom 10 on the model's tiles themselves. Night
// draws the same tiles dark, with the towns lit.
//
// Wheel or pinch zooms smoothly around the pointer, drag pans (and glides on), a double click zooms in. A click
// on land opens the 3D model there; an area that is not built yet is veiled and a click shows how to build it.
// A country built state by state (the USA) has a panel of what is built and the command to build more.
// Keys: arrows pan, + and − zoom, 0 shows the whole country, Enter opens the place under the centre mark.

import { lonToMx, latToMy, mxToLon, myToLat, tileSize, WORLD, ZBLOCK } from './tiles.js';
import { TILE, WATER } from './maptile.js';
import { esc } from '../lab/plot.js';
import { ICON } from '../ui/icons.js';

const ppmAt = (z) => (TILE * 2 ** z) / WORLD; // screen px per Mercator metre at zoom z
const Z_DETAIL = 13; // the finest zoom drawn from the model's tiles (z10 … z13 are its coarse levels)
const Z_MAX = 15; // how far in the map goes (overzoomed)
const CACHE_MAX = 300; // drawn tiles kept (ImageBitmaps, 256 KB each)
const INFLIGHT = 8;
const CLOSE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg>';
const GO = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>';
const CHEV = '<svg class="jp-built-chev" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg>';
// hours of building, as people say them
const hrs = (h) => (h < 1 ? `≈${Math.max(5, Math.round((h * 60) / 5) * 5)} min` : `≈${h < 10 ? h.toFixed(1) : Math.round(h)} h`);
const HOME = '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';

export class Picker {
  // overview: out/overview.json; base: URL of the data's out/ folder; country: src/japan/countries.js
  // archive: the model's tiles, { url, layout } (layout 'blocks': a folder of per-block archives)
  // manifest: out/<archive>.json; its `states` (the USA) make the panel of what is built
  constructor(root, overview, base, { country, archive, manifest = null, onPick, onClose, current = null, insets = () => ({ left: 0 }) }) {
    this.ov = overview;
    this.base = base;
    this.country = country;
    this.onPick = onPick;
    this.onClose = onClose;
    this.insets = insets;
    this.el = document.createElement('section');
    this.el.className = 'jp-picker';
    this.el.hidden = true; // shown by the app (show()) when it is wanted
    this.el.setAttribute('aria-label', `Map of ${country.the}`);
    const jumps = (country.jumps || []).map((j, i) => `<button class="lab-btn jp-jump" data-j="${i}">${esc(j.name)}</button>`).join('');
    this.el.innerHTML = `<canvas class="jp-pick-canvas" tabindex="0" role="application" aria-label="Map of ${esc(country.the)}. Click an area to open it in 3D. Arrow keys pan, plus and minus zoom, 0 shows the whole country, Enter opens the place under the centre."></canvas>
      <div class="jp-pick-ctl">
        ${jumps ? `<div class="jp-jumps" role="group" aria-label="Parts of the country">${jumps}</div>` : ''}
        <div class="jp-zoom lab-card" role="group" aria-label="Zoom">
          <button class="jp-zin" aria-label="Zoom in" title="Zoom in (+)">${ICON.plus}</button>
          <button class="jp-zout" aria-label="Zoom out" title="Zoom out (−)">${ICON.minus}</button>
          <button class="jp-home" aria-label="Whole ${esc(country.title)}" title="Whole ${esc(country.title)} (0)">${HOME}</button>
        </div>
      </div>
      <button class="lab-btn jp-pick-close" aria-label="Close the map" hidden>${CLOSE}</button>
      <div class="jp-pick-hint lab-card" hidden></div>`;
    root.appendChild(this.el);
    // the app's credits (.jp-br, bottom right) run to several lines: the map's controls stay above them
    const br = root.querySelector('.jp-br');
    this.fitCredits = () => { const r = br?.getBoundingClientRect(); this.el.style.setProperty('--jp-pick-br', `${r?.height ? Math.max(0, Math.round(innerHeight - r.top)) : 28}px`); };
    if (br && typeof ResizeObserver === 'function') new ResizeObserver(() => this.fitCredits()).observe(br);
    this.cv = this.el.querySelector('canvas');
    this.hint = this.el.querySelector('.jp-pick-hint');
    this.closeBtn = this.el.querySelector('.jp-pick-close');
    this.closeBtn.onclick = () => this.onClose?.();
    this.ctx = this.cv.getContext('2d');
    // the controls give the focus back to the map, whose keys live on the canvas
    const act = (f) => () => { f(); this.cv.focus({ preventScroll: true }); };
    this.el.querySelector('.jp-zin').onclick = act(() => this.zoomBy(1));
    this.el.querySelector('.jp-zout').onclick = act(() => this.zoomBy(-1));
    this.el.querySelector('.jp-home').onclick = act(() => this.home());
    this.el.querySelectorAll('.jp-jump').forEach((b) => (b.onclick = act(() => this.fitBox(country.jumps[+b.dataset.j].box))));
    // a pinned note (how to build an area) can be selected and copied; clicks in it stay in it
    for (const ev of ['pointerdown', 'wheel', 'dblclick']) this.hint.addEventListener(ev, (e) => e.stopPropagation());

    // what is built (z10 blocks) and where there is land at all
    this.builtSet = new Set(overview.blocks);
    this.landSet = new Set(overview.land || []);
    this.unbuilt = [...this.landSet].filter((k) => !this.builtSet.has(k)).map((k) => k.split('/').map(Number));
    if (manifest?.states?.length && country.buildStates) this.builtPanel(manifest);
    const pyr = overview.pyramid;
    this.zMin = pyr ? pyr.minzoom : 4;
    this.zPyr = pyr ? pyr.maxzoom : -1;
    // the old single picture (data built before the tile pyramid): drawn as one image
    if (!pyr && overview.image) { this.image = new Image(); this.image.onload = () => this.dirty(); this.image.src = base + overview.image; }

    // tiles, drawn in a worker
    this.cache = new Map(); // 'n/z/x/y' -> { bmp | null, used }
    this.pending = new Map(); // request id -> key
    this.queue = [];
    this.nextId = 1;
    this.frame = 0;
    this.worker = new Worker(new URL('./mapworker.js', import.meta.url), { type: 'module' });
    const sources = [];
    if (pyr) sources.push({ url: base + pyr.file, minzoom: pyr.minzoom, maxzoom: pyr.maxzoom });
    if (archive) sources.push({ url: base + archive.url, layout: archive.layout, minzoom: ZBLOCK, maxzoom: Z_DETAIL });
    this.worker.postMessage({ type: 'init', sources });
    this.worker.onmessage = (e) => this.received(e.data);
    this.worker.onerror = () => { this.failed = true; this.queue = []; this.pending.clear(); };

    // places: capitals first, then the index; bucketed on a grid for drawing only what is in view
    const caps = new Map();
    for (const c of country.capitals) { if (!caps.has(c[0])) caps.set(c[0], []); caps.get(c[0]).push(c); }
    const sameCity = (p) => p[4] <= 1 && (caps.get(p[0]) || []).some((c) => Math.abs(c[5] - p[5]) < 0.3 && Math.abs(c[6] - p[6]) < 0.3);
    this.places = [...country.capitals, ...overview.places.filter((p) => !sameCity(p))].map((p) => ({ p, mx: lonToMx(p[5]), my: latToMy(p[6]), w: 0 }));
    this.grid = new Map();
    const G = tileSize(8);
    this.places.forEach((q, i) => { const k = `${q.p[4]}|${Math.floor(q.mx / G)}|${Math.floor(q.my / G)}`; if (!this.grid.has(k)) this.grid.set(k, []); this.grid.get(k).push(i); });
    this.G = G;
    this.font = country.lang === 'ja' ? 'var(--font-ja)' : 'var(--font)';

    // the view: centre (Mercator metres) and zoom; zooming eases toward a target around an anchor point
    this.view = { mx: 0, my: 0, z: 5 };
    this.target = null; // { z, ax, ay } zoom target and the screen point that stays put
    this.glide = null; // { vx, vy } px / ms after a drag
    this.current = current ? [lonToMx(current[0]), latToMy(current[1])] : null;
    if (this.current) { this.view = { mx: this.current[0], my: this.current[1], z: 9 }; }
    else this.home(false);
    this.night = document.documentElement.dataset.theme === 'night';
    new MutationObserver(() => { const n = document.documentElement.dataset.theme === 'night'; if (n !== this.night) { this.night = n; this.queue = []; this.dirty(); } }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    this.bind();
    addEventListener('resize', () => { this.resize(); this.dirty(); });
    this.resize();
  }

  // ---------------------------------------------------------------- view
  ppm() { return ppmAt(this.view.z); }
  toScr(mx, my) { const p = this.ppm(); return [(mx - this.view.mx) * p + innerWidth / 2, (my - this.view.my) * p + innerHeight / 2]; }
  toMerc(sx, sy) { const p = this.ppm(); return [(sx - innerWidth / 2) / p + this.view.mx, (sy - innerHeight / 2) / p + this.view.my]; }
  // the zoom and centre that show a lon/lat box in the free part of the screen (right of the side card)
  boxView([w, s, e, n]) {
    const left = this.insets().left || 0;
    const W = innerWidth - left, H = innerHeight;
    const x0 = lonToMx(w), x1 = lonToMx(e), y0 = latToMy(n), y1 = latToMy(s);
    const p = Math.min((W * 0.92) / (x1 - x0), (H * 0.9) / (y1 - y0));
    const z = Math.log2((p * WORLD) / TILE);
    // centre the box in the free part: shift the screen centre left by half the inset
    return { mx: (x0 + x1) / 2 - left / 2 / p, my: (y0 + y1) / 2, z };
  }
  fitBox(box, animate = true) {
    const v = this.boxView(box);
    if (!animate) { this.view = v; this.target = null; this.glide = null; this.dirty(); return; }
    this.fly = { from: { ...this.view }, to: v, t0: performance.now(), dur: 700 };
    this.glide = null; this.target = null;
    this.dirty();
  }
  home(animate = true) { this.fitBox(this.country.home, animate); }
  zMinView() { return Math.min(this.boxView(this.country.home).z - 1.5, this.zMin); }
  clampView() {
    const v = this.view;
    v.z = Math.min(Z_MAX, Math.max(this.zMinView(), v.z));
    // keep the country in reach: the centre stays inside the data's box, with half a screen of margin
    const [w, s, e, n] = this.ov.bounds || this.country.home;
    const m = (Math.min(innerWidth, innerHeight) * 0.5) / this.ppm();
    v.mx = Math.min(lonToMx(e) + m, Math.max(lonToMx(w) - m, v.mx));
    v.my = Math.min(latToMy(s) + m, Math.max(latToMy(n) - m, v.my));
  }
  // zoom by dz levels around a screen point, eased
  zoomBy(dz, ax = innerWidth / 2, ay = innerHeight / 2) {
    const z0 = this.target ? this.target.z : this.view.z;
    this.target = { z: Math.min(Z_MAX, Math.max(this.zMinView(), z0 + dz)), ax, ay };
    this.fly = null;
    this.dirty();
  }
  // set the zoom keeping the Mercator point under (ax, ay) where it is
  zoomAt(z, ax, ay) {
    const [mx, my] = this.toMerc(ax, ay);
    this.view.z = z;
    const p = this.ppm();
    this.view.mx = mx - (ax - innerWidth / 2) / p;
    this.view.my = my - (ay - innerHeight / 2) / p;
  }
  resize() {
    this.fitCredits?.();
    const r = Math.min(2, devicePixelRatio || 1);
    this.dpr = r;
    this.cv.width = Math.round(innerWidth * r); this.cv.height = Math.round(innerHeight * r);
    this.cv.style.width = `${innerWidth}px`; this.cv.style.height = `${innerHeight}px`;
  }
  dirty() {
    if (this.raf || this.el.hidden) return;
    this.raf = requestAnimationFrame((t) => { this.raf = 0; this.tick(t); });
  }
  // one frame: animations, then the drawing; another frame is asked for while anything moves or loads
  tick(now) {
    const dt = this.moving ? Math.min(64, now - this.lastT) : 16;
    this.lastT = now;
    let moving = false;
    if (this.fly) {
      const u = Math.min(1, (now - this.fly.t0) / this.fly.dur), e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
      const { from: a, to: b } = this.fly;
      this.view = { mx: a.mx + (b.mx - a.mx) * e, my: a.my + (b.my - a.my) * e, z: a.z + (b.z - a.z) * e };
      if (u >= 1) this.fly = null;
      moving = true;
    }
    if (this.target) {
      const { z, ax, ay } = this.target;
      const nz = Math.abs(z - this.view.z) < 0.002 ? z : this.view.z + (z - this.view.z) * (1 - Math.exp(-dt / 70));
      this.zoomAt(nz, ax, ay);
      if (nz === z) this.target = null;
      moving = true;
    }
    if (this.glide) {
      const p = this.ppm();
      this.view.mx -= (this.glide.vx * dt) / p; this.view.my -= (this.glide.vy * dt) / p;
      const k = Math.exp(-dt / 280);
      this.glide.vx *= k; this.glide.vy *= k;
      if (Math.hypot(this.glide.vx, this.glide.vy) < 0.02) this.glide = null;
      moving = true;
    }
    if (!this.fly) this.clampView();
    this.draw();
    this.pump();
    this.moving = moving;
    if (moving || this.pending.size || this.queue.length) this.dirty();
  }

  // ---------------------------------------------------------------- tiles
  // the zoom of the tiles drawn: about one tile pixel per screen pixel
  tileZoom() {
    const z = Math.round(this.view.z + Math.log2(this.dpr) - 0.25);
    return Math.max(this.zMin, Math.min(Z_DETAIL, z));
  }
  // can tile z/x/y be read at all? (the model's tiles only where its block is built)
  available(z, x, y) {
    if (z <= this.zPyr) return z >= this.zMin;
    if (z < ZBLOCK) return false;
    return this.builtSet.has(`${ZBLOCK}/${x >> (z - ZBLOCK)}/${y >> (z - ZBLOCK)}`);
  }
  keyOf(z, x, y, night = this.night) { return `${night ? 'n' : 'd'}/${z}/${x}/${y}`; }
  received({ id, bmp, empty, error }) {
    const k = this.pending.get(id);
    if (!k) { bmp?.close(); return; }
    this.pending.delete(id);
    if (error) {
      const prev = this.cache.get(k)?.fails || 0;
      this.cache.set(k, { failed: true, fails: prev + 1, retryAt: performance.now() + Math.min(60000, 1000 * 2 ** prev), used: this.frame });
      return;
    }
    this.cache.set(k, { bmp: bmp || null, used: this.frame, empty: !!empty });
    if (this.cache.size > CACHE_MAX) {
      // the least recently drawn go
      const old = [...this.cache.entries()].filter(([, e]) => e.used < this.frame - 1).sort((a, b) => a[1].used - b[1].used);
      for (const [key, e] of old.slice(0, this.cache.size - CACHE_MAX)) { e.bmp?.close(); this.cache.delete(key); }
    }
    this.dirty();
  }
  pump() {
    if (this.failed) return;
    while (this.pending.size < INFLIGHT && this.queue.length) {
      const [z, x, y] = this.queue.shift();
      const k = this.keyOf(z, x, y);
      if (this.cache.has(k)) continue;
      const id = this.nextId++;
      this.pending.set(id, k);
      this.cache.set(k, { loading: true, used: this.frame });
      this.worker.postMessage({ type: 'tile', id, z, x, y, night: this.night });
    }
  }
  // draw tile z/x/y into the screen rectangle, else the nearest coarser tile that is ready
  drawTile(g, z, x, y, r, want) {
    let e = this.cache.get(this.keyOf(z, x, y));
    if (e?.failed && performance.now() > e.retryAt) { e = null; this.cache.delete(this.keyOf(z, x, y)); }
    if (e) e.used = this.frame;
    // the bitmaps have a one-pixel border (src/japan/mapworker.js): draw the inside
    if (e?.bmp) { g.drawImage(e.bmp, 1, 1, TILE, TILE, r[0], r[1], r[2], r[3]); return; }
    if (e?.empty) return;
    if (!e && this.available(z, x, y)) want.push([z, x, y]);
    else if (!e && z > this.zPyr && this.zPyr >= this.zMin) {
      // land not built yet: its relief is in the pyramid's finest tile
      const d = z - this.zPyr, k = this.keyOf(this.zPyr, x >> d, y >> d);
      if (!this.cache.has(k) && !want.some((w) => w[0] === this.zPyr && w[1] === x >> d && w[2] === y >> d)) want.push([this.zPyr, x >> d, y >> d]);
    }
    // a coarser tile, cropped: this theme first, then the other one (just switched: its tile at this zoom first)
    for (const night of [this.night, !this.night]) {
      for (let d = night === this.night ? 1 : 0; z - d >= this.zMin; d++) {
        const a = this.cache.get(this.keyOf(z - d, x >> d, y >> d, night));
        if (a?.empty && night === this.night) return;
        if (!a?.bmp) continue;
        a.used = this.frame;
        const f = 1 << d, s = TILE / f, ox = (x - ((x >> d) << d)) * s, oy = (y - ((y >> d) << d)) * s;
        g.drawImage(a.bmp, 1 + ox, 1 + oy, s, s, r[0], r[1], r[2], r[3]);
        return;
      }
    }
    // nothing coarser (zooming out): the finer tiles that are ready, each in its quarter
    const hw = r[2] / 2, hh = r[3] / 2;
    for (let q = 0; q < 4; q++) {
      const c = this.cache.get(this.keyOf(z + 1, 2 * x + (q & 1), 2 * y + (q >> 1)));
      if (!c?.bmp) continue;
      c.used = this.frame;
      g.drawImage(c.bmp, 1, 1, TILE, TILE, r[0] + (q & 1) * hw, r[1] + (q >> 1) * hh, hw, hh);
    }
  }
  draw() {
    this.frame++;
    const g = this.ctx, W = innerWidth, H = innerHeight, r = this.dpr;
    g.setTransform(r, 0, 0, r, 0, 0);
    const css = getComputedStyle(document.documentElement);
    const water = this.night ? WATER.night : WATER.day;
    g.fillStyle = `rgb(${water.join(',')})`;
    g.fillRect(0, 0, W, H);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    const p = this.ppm();
    if (this.image?.complete && this.image.naturalWidth) {
      const [x0, y0, x1, y1] = this.ov.merc;
      const [a, b] = this.toScr(x0, y0);
      g.drawImage(this.image, a, b, (x1 - x0) * p, (y1 - y0) * p);
    } else {
      const tz = this.tileZoom(), ts = tileSize(tz), n = 2 ** tz;
      const [mx0, my0] = this.toMerc(0, 0), [mx1, my1] = this.toMerc(W, H);
      const want = [];
      for (let y = Math.max(0, Math.floor(my0 / ts)); y <= Math.min(n - 1, Math.floor(my1 / ts)); y++) {
        for (let x = Math.max(0, Math.floor(mx0 / ts)); x <= Math.min(n - 1, Math.floor(mx1 / ts)); x++) {
          // whole pixels, so neighbouring tiles meet without hairlines
          const [a, b] = this.toScr(x * ts, y * ts), [c, d] = this.toScr((x + 1) * ts, (y + 1) * ts);
          const ra = Math.floor(a), rb = Math.floor(b);
          this.drawTile(g, tz, x, y, [ra, rb, Math.floor(c) - ra, Math.floor(d) - rb], want);
        }
      }
      // nearest the centre first
      const cx = this.view.mx / ts, cy = this.view.my / ts;
      want.sort((u, v) => Math.hypot(u[1] + 0.5 - cx, u[2] + 0.5 - cy) - Math.hypot(v[1] + 0.5 - cx, v[2] + 0.5 - cy));
      this.queue = want;
    }
    // land that is not built yet: veiled, and the built area outlined
    if (this.unbuilt.length) {
      const bs = tileSize(ZBLOCK);
      g.fillStyle = this.night ? 'rgba(0, 0, 0, 0.42)' : 'rgba(52, 48, 44, 0.2)';
      g.beginPath();
      for (const [, bx, by] of this.unbuilt) { const [a, b] = this.toScr(bx * bs, by * bs); g.rect(a, b, bs * p, bs * p); }
      g.fill();
      g.strokeStyle = css.getPropertyValue('--accent').trim() || '#d6452c';
      g.lineWidth = 1.5;
      g.beginPath();
      const has = (x, y) => this.builtSet.has(`${ZBLOCK}/${x}/${y}`);
      for (const k of this.ov.blocks) {
        const [, bx, by] = k.split('/').map(Number);
        const [a, b] = this.toScr(bx * bs, by * bs), c = a + bs * p, d = b + bs * p;
        if (c < 0 || d < 0 || a > W || b > H) continue;
        if (!has(bx, by - 1)) { g.moveTo(a, b); g.lineTo(c, b); }
        if (!has(bx, by + 1)) { g.moveTo(a, d); g.lineTo(c, d); }
        if (!has(bx - 1, by)) { g.moveTo(a, b); g.lineTo(a, d); }
        if (!has(bx + 1, by)) { g.moveTo(c, b); g.lineTo(c, d); }
      }
      g.stroke();
    }
    const ink = this.night ? '#ece7dd' : '#1d1b18', halo = this.night ? 'rgba(12, 14, 18, 0.88)' : 'rgba(255, 255, 255, 0.9)';
    // where the model is now
    if (this.current) {
      const [a, b] = this.toScr(...this.current);
      g.fillStyle = css.getPropertyValue('--accent').trim() || '#d6452c';
      g.strokeStyle = halo; g.lineWidth = 2.5;
      g.beginPath(); g.arc(a, b, 5.5, 0, Math.PI * 2); g.fill(); g.stroke();
    }
    // the centre mark for the keyboard
    if (document.activeElement === this.cv && this.keyed) {
      g.strokeStyle = ink; g.lineWidth = 1.5;
      g.beginPath(); g.arc(W / 2, H / 2, 9, 0, Math.PI * 2); g.moveTo(W / 2 - 15, H / 2); g.lineTo(W / 2 - 4, H / 2); g.moveTo(W / 2 + 4, H / 2); g.lineTo(W / 2 + 15, H / 2);
      g.moveTo(W / 2, H / 2 - 15); g.lineTo(W / 2, H / 2 - 4); g.moveTo(W / 2, H / 2 + 4); g.lineTo(W / 2, H / 2 + 15); g.stroke();
    }
    this.drawPlaces(g, W, H, ink, halo);
  }
  // place names: capitals and cities first, more kinds as you zoom in, never overlapping
  drawPlaces(g, W, H, ink, halo) {
    const z = this.view.z;
    const kinds = z < 6 ? [0] : z < 7.5 ? [0, 1] : z < 9 ? [0, 1, 9] : z < 10.5 ? [0, 1, 2, 5, 8, 9] : [0, 1, 2, 4, 5, 8, 9, 6, 7];
    const minRank = z < 5.5 ? 5e5 : z < 6.5 ? 1.5e5 : z < 7.5 ? 4e4 : 0;
    const [mx0, my0] = this.toMerc(-60, -30), [mx1, my1] = this.toMerc(W + 60, H + 30);
    const G = this.G, boxes = [];
    this.drawn = [];
    g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const kind of kinds) {
      const cand = [];
      for (let gy = Math.floor(my0 / G); gy <= Math.floor(my1 / G); gy++) for (let gx = Math.floor(mx0 / G); gx <= Math.floor(mx1 / G); gx++) {
        const cell = this.grid.get(`${kind}|${gx}|${gy}`);
        if (cell) for (const i of cell) { const q = this.places[i]; if (q.mx >= mx0 && q.mx <= mx1 && q.my >= my0 && q.my <= my1 && (kind > 1 || q.p[7] >= minRank)) cand.push(q); }
      }
      cand.sort((a, b) => b.p[7] - a.p[7]);
      for (const q of cand) {
        const p = q.p;
        const [sx, sy] = this.toScr(q.mx, q.my);
        const big = p[4] === 0 && p[7] >= 9e6;
        const size = big ? 14 : p[4] === 0 ? 12.5 : 11.5;
        const font = `${p[4] <= 1 ? 600 : 500} ${size}px ${this.fontFamily()}`;
        g.font = font;
        if (q.font !== font) { q.font = font; q.w = g.measureText(p[0]).width; }
        const w = q.w + 8, h = size + 6;
        const r = [sx - w / 2, sy - h / 2 - 8, sx + w / 2, sy + h / 2 - 8];
        if (boxes.some((b) => r[0] < b[2] && r[2] > b[0] && r[1] < b[3] && r[3] > b[1])) continue;
        boxes.push(r);
        g.fillStyle = ink;
        g.beginPath(); g.arc(sx, sy, p[4] === 0 ? 2.6 : 1.8, 0, Math.PI * 2); g.fill();
        g.lineWidth = 3; g.strokeStyle = halo; g.lineJoin = 'round';
        g.strokeText(p[0], sx, sy - 9);
        g.fillStyle = p[4] === 4 ? (this.night ? '#b9b2a6' : '#5f5a52') : ink;
        g.fillText(p[0], sx, sy - 9);
        this.drawn.push([p, sx, sy]);
        if (this.drawn.length > 450) return;
      }
    }
  }
  fontFamily() {
    if (!this._font) this._font = getComputedStyle(document.documentElement).getPropertyValue(this.country.lang === 'ja' ? '--font-ja' : '--font').trim() || 'sans-serif';
    return this._font;
  }

  // ---------------------------------------------------------------- input
  blockAt(mx, my) { const s = tileSize(ZBLOCK); return `${ZBLOCK}/${Math.floor(mx / s)}/${Math.floor(my / s)}`; }
  bind() {
    const ptrs = new Map(); // pointer id -> [x, y]
    let drag = null, moved = 0, pinch = null, trail = [], clickTimer = 0;
    const cv = this.cv;
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
    cv.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return; // the main button only
      this.unpin();
      this.keyed = false;
      cv.setPointerCapture(e.pointerId);
      ptrs.set(e.pointerId, [e.clientX, e.clientY]);
      this.glide = null; this.fly = null;
      if (ptrs.size === 2) {
        const [[ax, ay], [bx, by]] = [...ptrs.values()];
        pinch = { d: Math.hypot(ax - bx, ay - by), z: this.view.z };
        drag = null;
      } else if (ptrs.size === 1) { drag = [e.clientX, e.clientY]; moved = 0; trail = [[e.clientX, e.clientY, e.timeStamp]]; }
    });
    cv.addEventListener('pointermove', (e) => {
      if (!ptrs.has(e.pointerId)) { this.hover(e.clientX, e.clientY); return; }
      const prev = ptrs.get(e.pointerId);
      ptrs.set(e.pointerId, [e.clientX, e.clientY]);
      if (pinch && ptrs.size >= 2) {
        const [[ax, ay], [bx, by]] = [...ptrs.values()];
        const d = Math.hypot(ax - bx, ay - by), mx = (ax + bx) / 2, my = (ay + by) / 2;
        // pan with the midpoint, zoom with the spread
        const p = this.ppm();
        this.view.mx -= (e.clientX - prev[0]) / 2 / p; this.view.my -= (e.clientY - prev[1]) / 2 / p;
        this.zoomAt(Math.min(Z_MAX, Math.max(this.zMinView(), pinch.z + Math.log2(d / pinch.d))), mx, my);
        moved += 10;
        this.dirty();
        return;
      }
      if (drag) {
        const dx = e.clientX - prev[0], dy = e.clientY - prev[1];
        moved += Math.abs(dx) + Math.abs(dy);
        const p = this.ppm();
        this.view.mx -= dx / p; this.view.my -= dy / p;
        trail.push([e.clientX, e.clientY, e.timeStamp]);
        while (trail.length > 2 && e.timeStamp - trail[0][2] > 90) trail.shift();
        this.hint.hidden = true;
        this.dirty();
      }
    });
    const up = (e) => {
      if (!ptrs.has(e.pointerId)) return;
      ptrs.delete(e.pointerId);
      if (pinch) { if (ptrs.size < 2) pinch = null; drag = null; return; }
      if (!drag) return;
      drag = null;
      if (moved < 5 && e.type === 'pointerup') {
        // a click opens the place, unless a second click follows (a double click zooms in)
        // (the place is taken now: the view may still move before the click is acted on)
        const sx = e.clientX, sy = e.clientY, at = this.toMerc(sx, sy);
        if (clickTimer) { clearTimeout(clickTimer); clickTimer = 0; this.zoomBy(e.shiftKey ? -1 : 1, sx, sy); return; }
        clickTimer = setTimeout(() => { clickTimer = 0; this.click(sx, sy, at); }, 300);
        return;
      }
      // glide on at the speed the drag ended with
      const a = trail[0], b = trail[trail.length - 1];
      const dt = b[2] - a[2];
      if (dt > 0 && e.timeStamp - b[2] < 60) {
        const vx = (b[0] - a[0]) / dt, vy = (b[1] - a[1]) / dt;
        if (Math.hypot(vx, vy) > 0.25) { this.glide = { vx, vy }; this.dirty(); }
      }
    };
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
    cv.addEventListener('pointerleave', () => { if (!this.pinned) this.hint.hidden = true; });
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.unpin();
      this.glide = null;
      // pixels: a mouse notch is ≈100, a trackpad sends many small steps; a pinch on a trackpad comes as ctrl + wheel
      const px = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 800 : 1);
      const dz = Math.max(-1, Math.min(1, -px * (e.ctrlKey ? 0.012 : 0.0045)));
      this.zoomBy(dz, e.clientX, e.clientY);
    }, { passive: false });
    cv.addEventListener('keydown', (e) => { if (this.key(e)) e.stopPropagation(); });
    cv.addEventListener('focus', () => this.dirty());
    cv.addEventListener('blur', () => this.dirty());
  }
  hover(sx, sy) {
    if (this.pinned) return;
    const [mx, my] = this.toMerc(sx, sy);
    const key = this.blockAt(mx, my);
    const built = this.builtSet.has(key), land = !this.landSet.size || this.landSet.has(key);
    this.cv.style.cursor = built ? 'pointer' : 'default';
    const q = this.placeNear(sx, sy);
    if (q) {
      const p = q[0], ja = this.country.lang === 'ja';
      const sub = ja ? (p[1] ? ` <span lang="ja">${esc(p[1])}</span>` : '') + (p[2] || p[3] ? ` <span class="lab-muted">${esc(p[2] || p[3])}</span>` : '') : (p[2] ? ` <span class="lab-muted">${esc(p[2])}</span>` : '');
      this.hint.hidden = false;
      this.hint.innerHTML = `<b${ja ? ' lang="ja"' : ''}>${esc(p[0])}</b>${sub}<br><span class="lab-muted">${esc(this.country.kinds[p[4]] || '')}${built || !land ? '' : ' · not built yet'}</span>`;
      this.hint.style.transform = `translate(${Math.min(innerWidth - 260, sx + 14)}px, ${sy + 14}px)`;
    } else this.hint.hidden = true;
  }
  placeNear(sx, sy) {
    let best = null, bd = 14 * 14;
    for (const q of this.drawn || []) { const d = (q[1] - sx) ** 2 + (q[2] - sy) ** 2; if (d < bd) { bd = d; best = q; } }
    return best;
  }
  click(sx, sy, at = this.toMerc(sx, sy)) {
    const [mx, my] = at;
    const lon = mxToLon(mx), lat = myToLat(my);
    const key = this.blockAt(mx, my);
    if (this.builtSet.has(key)) { this.unpin(); this.onPick(lon, lat); return; }
    this.hint.hidden = false;
    this.pinned = true;
    this.hint.classList.add('pinned');
    const land = !this.landSet.size || this.landSet.has(key);
    if (!land) {
      this.hint.innerHTML = `<b>Sea</b><br><span class="lab-muted">No land in this 32 km square.</span>`;
    } else {
      // the block's box, for the build scripts
      const [, bx, by] = key.split('/').map(Number), s = tileSize(ZBLOCK);
      const w = mxToLon(bx * s), e = mxToLon((bx + 1) * s), n = myToLat(by * s), so = myToLat((by + 1) * s);
      const bb = `${w.toFixed(3)},${so.toFixed(3)},${e.toFixed(3)},${n.toFixed(3)}`;
      this.hint.innerHTML = (this.stateRows && this.stateNote(key)) || `<b>Not built yet</b><br><span class="lab-muted">Build this area once, offline (${esc(this.country.doc)}):</span>
<pre>${esc(this.country.buildArea(bb))}</pre><span class="lab-muted">Then reload this page. Esc or a click closes this note.</span>`;
      const add = this.hint.querySelector('.jp-hint-add');
      if (add) add.onclick = () => { this.tickState(add.dataset.c, true); this.openPanel(true); add.textContent = 'In the build list'; };
    }
    this.hint.style.transform = `translate(${Math.max(8, Math.min(innerWidth - 470, sx + 14))}px, ${Math.max(8, Math.min(innerHeight - 200, sy + 14))}px)`;
  }
  unpin() { if (this.pinned) { this.pinned = false; this.hint.hidden = true; this.hint.classList.remove('pinned'); } }

  // ---------------------------------------------------------------- built state by state (the USA)
  // manifest.states: [code, name, blocks done, blocks, hours left, box]. A partial build is a normal state: the panel
  // says what is built and composes the command for more (country.buildStates); the land not built is veiled.
  builtPanel(m) {
    const rows = m.states.map(([code, name, done, total, hours, box]) => ({ code, name, done, total, hours, box }));
    this.stateRows = new Map(rows.map((r) => [r.code, r]));
    const full = rows.filter((r) => r.done >= r.total), part = rows.filter((r) => r.done && r.done < r.total), none = rows.filter((r) => !r.done);
    if (!part.length && !none.length) return; // everything built: nothing to say
    const [, many, all = many] = this.country.stateNoun || ['state', 'states'];
    const est = m.estimate || {};
    // of the blocks with land: done (with tiles, or all sea; not those built from older inputs) against done and left
    const strip = (k) => k.split('/').slice(1).join('/');
    this.doneSet = new Set([...(m.blocks || []), ...(m.empty || [])].map(strip));
    for (const k of m.stale || []) this.doneSet.delete(strip(k));
    this.est = est;
    const done = this.doneSet.size, left = est.restBlocks ?? Math.max(0, this.landSet.size - this.builtSet.size);
    const share = done / Math.max(1, done + left), pct = share > 0 && share < 0.01 ? '<1' : Math.floor(share * 100);
    this.onWorkers = est.workers ? ` on ${est.workers} workers` : '';
    const part100 = (r) => (r.done * 100 < r.total ? '<1' : Math.floor((100 * r.done) / r.total));
    this.part100 = part100;
    const row = (r) => `<li><label><input type="checkbox" value="${esc(r.code)}"><span>${esc(r.name)}</span></label><span class="jp-st-meta lab-muted">${r.done ? `${part100(r)}% built · ` : ''}${hrs(r.hours)}</span><button class="jp-st-go" data-c="${esc(r.code)}" title="Show ${esc(r.name)}" aria-label="Show ${esc(r.name)} on the map">${GO}</button></li>`;
    const el = document.createElement('div');
    el.className = 'jp-built lab-card';
    el.innerHTML = `<button class="jp-built-head" aria-expanded="false" aria-controls="jp-built-body"><span class="jp-built-sum"><b>${full.length}</b> of ${rows.length} ${esc(all)} built</span>${CHEV}<span class="jp-built-bar" aria-hidden="true"><i style="width:${(share * 100).toFixed(1)}%"></i></span></button>
      <div class="jp-built-body" id="jp-built-body" hidden>
        <p class="lab-muted">${pct}% of the land is built; the rest is veiled on the map. Build more ${esc(many)} whenever you like: offline, resumable, one command.</p>
        ${full.length ? `<h3>Built</h3><div class="jp-st-chips">${full.map((r) => `<button class="jp-st-go" data-c="${esc(r.code)}" title="${esc(r.name)}: show on the map">${esc(r.code)}</button>`).join('')}</div>` : ''}
        ${part.length ? `<h3>Partly built</h3><ul class="jp-st-list">${part.map(row).join('')}</ul>` : ''}
        ${none.length ? `<h3>Not built yet</h3><ul class="jp-st-list">${none.map(row).join('')}</ul>` : ''}
        <h3>Build more</h3>
        <pre class="jp-built-cmd"></pre>
        <div class="jp-built-foot"><span class="jp-built-est lab-muted"></span><button class="lab-btn jp-built-copy">Copy</button></div>
      </div>`;
    this.el.querySelector('.jp-pick-ctl').prepend(el);
    for (const ev of ['pointerdown', 'wheel', 'dblclick']) el.addEventListener(ev, (e) => e.stopPropagation());
    const head = el.querySelector('.jp-built-head'), body = el.querySelector('.jp-built-body');
    const cmd = el.querySelector('.jp-built-cmd'), estEl = el.querySelector('.jp-built-est'), copy = el.querySelector('.jp-built-copy');
    this.ticked = [];
    const update = () => {
      const t = this.ticked;
      cmd.textContent = this.country.buildStates(t);
      const h = this.hoursFor(t);
      const on = this.onWorkers;
      estEl.textContent = t.length ? `${hrs(h)}${on}, then reload this page.` : `Everything left: ${est.restHours != null ? hrs(est.restHours) : 'about a day'}${on}. Tick ${many} above to build only those.`;
      copy.textContent = 'Copy';
    };
    this.openPanel = (open = true) => { body.hidden = !open; head.setAttribute('aria-expanded', String(open)); el.classList.toggle('open', open); };
    head.onclick = () => this.openPanel(body.hidden);
    // Esc in the panel closes it (before the app's Esc: the note, then the map)
    el.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !body.hidden) { e.stopPropagation(); this.openPanel(false); head.focus(); } });
    this.updatePanel = update;
    this.tickState = (code, on = true) => {
      this.ticked = this.ticked.filter((c) => c !== code);
      if (on) this.ticked.push(code); // the order ticked is the order built
      const box = el.querySelector(`input[value="${code}"]`);
      if (box) box.checked = on;
      update();
    };
    el.addEventListener('change', (e) => { if (e.target.matches('input[type=checkbox]')) this.tickState(e.target.value, e.target.checked); });
    el.addEventListener('click', (e) => {
      const b = e.target.closest('.jp-st-go');
      if (!b) return;
      const r = this.stateRows.get(b.dataset.c), j = (this.country.jumps || []).find((q) => q.name === r.name);
      this.unpin();
      this.openPanel(false); // the state fills the screen: the panel would cover its east
      this.fitBox(j ? j.box : r.box);
    });
    copy.onclick = () => {
      const text = cmd.textContent;
      const done = () => { copy.textContent = 'Copied'; };
      const select = () => { const rg = document.createRange(); rg.selectNodeContents(cmd); getSelection().removeAllRanges(); getSelection().addRange(rg); };
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, select); else select();
    };
    update();
    // which states each block is in, for the note on a block not built yet (out/states.json, ≈0.4 MB)
    setTimeout(() => this.statesIndex(), 1500);
  }
  statesIndex() {
    this.stIdx ??= fetch(this.base + 'states.json').then((r) => (r.ok ? r.json() : null)).then((j) => {
      if (!j) return null;
      const of = new Map(), blocks = new Map();
      for (const st of j.states) {
        blocks.set(st.code, st.blocks.map(([x, y]) => `${x}/${y}`));
        for (const k of blocks.get(st.code)) { if (!of.has(k)) of.set(k, []); of.get(k).push(st.code); }
      }
      this.stIdxReady = { of, owner: j.owner || {}, blocks };
      this.updatePanel?.(); // the estimate, now from the blocks themselves
      return this.stIdxReady;
    }).catch(() => null);
    return this.stIdx;
  }
  // hours to build these states: their blocks not done, each once (a border block is in two states), at the
  // manifest's measured block time; before states.json is in, the states' own hours (border blocks twice)
  hoursFor(codes) {
    const est = this.est || {}, idx = this.stIdxReady;
    if (!idx || !est.blockSeconds || !est.workers) return Math.min(codes.reduce((a, c) => a + (this.stateRows.get(c)?.hours || 0), 0), est.restHours ?? Infinity);
    const left = new Set();
    for (const c of codes) for (const k of idx.blocks.get(c) || []) if (!this.doneSet.has(k)) left.add(k);
    let sec = 0;
    for (const k of left) sec += idx.of.get(k)?.includes('AK') ? est.alaskaBlockSeconds || est.blockSeconds : est.blockSeconds;
    return sec / est.workers / 3600;
  }
  // the note for a block not built yet, by state: the state's command (and the list's)
  stateNote(key) {
    const idx = this.stIdxReady;
    if (!idx) return null;
    const k = key.split('/').slice(1).join('/'), codes = idx.of.get(k) || [], own = idx.owner[k] || codes[0], r = own && this.stateRows.get(own);
    if (!r) return null;
    const also = codes.filter((c) => c !== own).map((c) => this.stateRows.get(c)?.name).filter(Boolean);
    return `<b>Not built yet</b> · ${esc(r.name)}${r.done ? ` <span class="lab-muted">(${this.part100(r)}% built)</span>` : ''}<br><span class="lab-muted">Build ${esc(r.name)} once, offline (${esc(this.country.doc)}), ${hrs(r.hours)}${this.onWorkers}:</span>
<pre>${esc(this.country.buildStates([own]))}</pre><span class="lab-muted">${also.length ? `This square is also in ${esc(also.join(' and '))}. ` : ''}Then reload this page. Esc or a click closes this note.</span>
<div class="jp-hint-acts"><button class="lab-btn jp-hint-add" data-c="${esc(own)}">${this.ticked.includes(own) ? 'In the build list' : 'Add to the build list'}</button></div>`;
  }
  // keyboard: pan, zoom, the whole country, open the place under the centre
  key(e) {
    const step = 90 / this.ppm();
    this.keyed = true;
    if (e.key === 'ArrowLeft') this.view.mx -= step; else if (e.key === 'ArrowRight') this.view.mx += step;
    else if (e.key === 'ArrowUp') this.view.my -= step; else if (e.key === 'ArrowDown') this.view.my += step;
    else if (e.key === '+' || e.key === '=') this.zoomBy(1);
    else if (e.key === '-' || e.key === '_') this.zoomBy(-1);
    else if (e.key === '0' || e.key === 'Home') this.home();
    else if (e.key === 'Enter') { this.click(innerWidth / 2, innerHeight / 2); return true; }
    else return false;
    e.preventDefault();
    this.unpin();
    this.dirty();
    return true;
  }
  // where the model is (a dot on the map), and the map around it the next time it opens
  setCurrent(lon, lat) { this.current = [lonToMx(lon), latToMy(lat)]; this.recentre = true; }
  show(on, { closable = false } = {}) {
    this.el.hidden = !on;
    this.unpin();
    this.closeBtn.hidden = !closable;
    if (on) {
      if (this.recentre && this.current) { this.view = { mx: this.current[0], my: this.current[1], z: Math.max(8.5, Math.min(10, this.view.z)) }; this.recentre = false; }
      this.resize(); this.dirty(); this.cv.focus({ preventScroll: true });
    }
  }
}
