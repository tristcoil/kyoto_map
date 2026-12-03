// The streamed world of the Japan mode: which tiles to show (a quadtree from z10 blocks down to z14, refined by
// distance), loading them in workers, keeping a byte-budgeted cache, and a floating origin so the scene's
// coordinates stay small anywhere in Japan (three.js draws in float32).
//
// Selection is "replace" refinement: a tile is split into its four children only once all four are resolved
// (loaded, or known to be empty sea), so the ground never has holes or overlaps; the parent stays on screen
// until then. Skirts (each tile's outer walls) hide the small steps where levels of detail meet.

import * as THREE from 'three';
import { cityLod } from '../world/city.js';
import { Tile } from './tile.js';
import { ZMAX, ZBLOCK, tileSize, tileCos, lonToMx, latToMy, mxToLon, myToLat, WORLD } from './tiles.js';
import { PALETTE } from '../palette.js';

// split a tile when the camera is closer than k tile sizes; k follows a triangle budget between these bounds
const K_MIN = 1.05, K_MAX = 2.0, TRI_BUDGET = 4.5e6;
const OFF_SCREEN = 3; // tiles outside the view count as this many times farther (they stay coarse)
const MAX_INFLIGHT = 8;
const BUDGET = 900e6; // bytes of tiles kept (GPU + CPU copies), least recently used go first
const REBASE = 6000; // move the origin when the camera target is this far from it (m)
const VIEW_R = 48000; // root blocks within this distance of the camera are shown

export class JapanWorld {
  // url: the archive (layout 'single') or the folder of per-block archives (layout 'blocks'); smooth: the ground
  // drawn as the continuous surface instead of the boards (setStyle switches it live)
  constructor(view, { url, blocks, layout = 'single', smooth = false, workers = Math.min(4, Math.max(2, (navigator.hardwareConcurrency || 4) - 2)) }) {
    this.view = view;
    this.smooth = !!smooth;
    this.groundVersion = 0; // bumped when a shown tile's ground is redrawn in place (a style switch: realise)
    this.root = new THREE.Group();
    this.root.name = 'japan';
    view.scene.add(this.root);
    this.tiles = new Map();
    this.blocks = blocks.map((k) => k.split('/').map(Number)).filter((b) => b.length === 3);
    this.queue = [];
    this.ready = [];
    this.inflight = 0;
    this.bytes = 0;
    this.frame = 0;
    this.shown = new Set();
    this.stats = { tiles: 0, tris: 0, buildings: 0, loading: 0 };
    this.url = url;
    this.layout = layout;
    this.workerFailures = 0;
    this.workers = Array.from({ length: workers }, () => this.spawn());
    this.nextId = 1;
    this.jobs = new Map();
    // the sea: one plane under everything, following the camera
    this.sea = new THREE.Mesh(new THREE.PlaneGeometry(600000, 600000), new THREE.MeshStandardMaterial({ color: PALETTE.water, roughness: 0.35, metalness: 0 }));
    this.sea.rotation.x = -Math.PI / 2;
    this.sea.position.y = -2.5;
    this.sea.receiveShadow = true;
    this.sea.name = 'sea';
    view.scene.add(this.sea);
    this.origin = { mx: 0, my: 0, k: 1 };
    this.kSplit = 1.6;
    this.frustum = new THREE.Frustum();
    this._m = new THREE.Matrix4();
    this._box = new THREE.Box3();
  }

  spawn() {
    const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    w.postMessage({ type: 'init', url: this.url, layout: this.layout });
    w.onmessage = (e) => this.onTile(e.data);
    // a worker that fails to start or dies: its tiles go back in the queue, and a new worker takes its place
    // (after a few failures the mode says so instead of retrying for ever)
    w.onerror = w.onmessageerror = (e) => {
      e.preventDefault?.();
      console.warn('[japan] tile worker failed:', e.message || e);
      // (a restyle's tile is drawn: it stays as it is, and is asked for again by visit)
      for (const [id, job] of this.jobs) if (job.w === w) { this.jobs.delete(id); this.inflight--; if (job.restyle) job.t.restyle = 0; else { job.t.state = 'queued'; this.queue.push(job.t); } }
      w.terminate();
      const i = this.workers.indexOf(w);
      if (++this.workerFailures <= 6 && i >= 0) this.workers[i] = this.spawn();
      else if (i >= 0) { this.workers.splice(i, 1); if (!this.workers.length) this.fatal = 'The tile workers could not start (see the console).'; }
    };
    w.jobs = 0;
    return w;
  }

  // ---------------------------------------------------------------- coordinates
  setOrigin(lon, lat) { this.place(lonToMx(lon), latToMy(lat)); }
  place(mx, my) {
    this.origin = { mx, my, k: Math.cos(((myToLat(my)) * Math.PI) / 180) };
    for (const t of this.tiles.values()) if (t.obj) this.placeTile(t);
  }
  placeTile(t) { t.obj.place(this.origin.mx, this.origin.my, this.origin.k, tileSize(t.z), tileCos(t.z, t.y)); }
  toWorld(lon, lat, y = 0) { const o = this.origin; return new THREE.Vector3((lonToMx(lon) - o.mx) * o.k, y, (latToMy(lat) - o.my) * o.k); }
  toLonLat(x, z) { const o = this.origin; return [mxToLon(o.mx + x / o.k), myToLat(o.my + z / o.k)]; }
  toMerc(x, z) { const o = this.origin; return [o.mx + x / o.k, o.my + z / o.k]; }
  // keep the numbers small: when the target is far from the origin, move the origin there and shift the
  // camera with it (the scene looks the same; positions are recomputed from Mercator doubles)
  rebaseIfFar() {
    const v = this.view, t = v.controls.target;
    if (Math.hypot(t.x, t.z) < REBASE) return false;
    const [mx, my] = this.toMerc(t.x, t.z);
    const cam = this.toMerc(v.camera.position.x, v.camera.position.z);
    const old = this.origin;
    this.place(mx, my);
    const camY = v.camera.position.y, tY = t.y;
    t.set(0, tY, 0);
    v.camera.position.set((cam[0] - mx) * this.origin.k, camY, (cam[1] - my) * this.origin.k);
    if (v.anim) {
      for (const p of [v.anim.from.t, v.anim.to.t]) { const q = [old.mx + p.x / old.k, old.my + p.z / old.k]; p.x = (q[0] - mx) * this.origin.k; p.z = (q[1] - my) * this.origin.k; }
    }
    v.controls.update();
    v.shadowFrame = null;
    v.fitShadow(performance.now());
    v.invalidateShadows();
    return true;
  }

  // ---------------------------------------------------------------- loading
  request(z, x, y, prio) {
    const key = `${z}/${x}/${y}`;
    let t = this.tiles.get(key);
    if (t && t.state === 'error' && performance.now() > t.retryAt) { t.state = 'queued'; t.prio = prio; this.queue.push(t); }
    if (t) { if (t.state === 'queued') t.prio = prio; return t; } // the priority follows the camera
    t = { key, z, x, y, state: 'queued', prio, obj: null, used: this.frame };
    this.tiles.set(key, t);
    this.queue.push(t);
    return t;
  }
  pump() {
    if (!this.queue.length || this.inflight >= MAX_INFLIGHT || !this.workers.length) return;
    this.queue.sort((a, b) => a.prio - b.prio);
    while (this.queue.length && this.inflight < MAX_INFLIGHT) {
      const t = this.queue.shift();
      // a drawn tile to rebuild in the other style (queueRestyle): it stays 'ready' and on screen meanwhile, and
      // is never dropped from the cache here (only skipped when it is no longer wanted or no longer differs)
      const restyle = t.restyle === 1;
      if (restyle && (this.tiles.get(t.key) !== t || !t.obj || t.obj.smooth === this.smooth || this.frame - t.used > 2)) { t.restyle = 0; continue; }
      if (!restyle && t.state !== 'queued') continue;
      // a request nobody looked at in the last frames is dropped (the camera moved on; it is asked for again
      // when it is wanted)
      if (!restyle && this.frame - t.used > 2) { this.tiles.delete(t.key); continue; }
      if (restyle) t.restyle = 2; else t.state = 'loading';
      const w = this.workers.reduce((a, b) => (b.jobs < a.jobs ? b : a));
      w.jobs++;
      const id = this.nextId++;
      this.jobs.set(id, { t, w, restyle });
      this.inflight++;
      w.postMessage({ type: 'load', id, z: t.z, x: t.x, y: t.y, smooth: this.smooth });
    }
  }
  onTile(msg) {
    const job = this.jobs.get(msg.id);
    if (!job) return;
    this.jobs.delete(msg.id);
    job.w.jobs--;
    this.inflight--;
    const t = job.t;
    if (job.restyle) {
      // a drawn tile rebuilt in the other style: it waits for realise (still marked, so visit does not ask
      // again); failed, or a style switched back meanwhile, the drawn one stays (a failure is retried later)
      if (msg.error) {
        console.warn(`[japan] tile ${t.key} (redrawing): ${msg.error}`);
        t.restyleFails = (t.restyleFails || 0) + 1;
        t.restyleAt = performance.now() + Math.min(60000, 1000 * 2 ** t.restyleFails);
      }
      if (msg.error || msg.empty || !!msg.smooth !== this.smooth || this.tiles.get(t.key) !== t) { t.restyle = 0; return; }
      this.ready.push([t, msg]);
      return;
    }
    if (msg.error) {
      console.warn(`[japan] tile ${t.key}: ${msg.error}`);
      t.state = 'error';
      t.fails = (t.fails || 0) + 1;
      t.retryAt = performance.now() + Math.min(60000, 1000 * 2 ** t.fails);
      return;
    }
    if (msg.empty) { t.state = 'empty'; return; }
    // built in the style before a switch, and not drawn yet: asked for again in the new one (its parent stays)
    if (!!msg.smooth !== this.smooth && this.tiles.get(t.key) === t) { t.state = 'queued'; this.queue.push(t); return; }
    this.ready.push([t, msg]);
  }
  // wrap loaded tiles into meshes: a few per frame, so uploads do not pile up in one frame
  realise(budgetMs = 4) {
    const t0 = performance.now();
    let n = 0, swapped = false;
    while (this.ready.length && (n === 0 || performance.now() - t0 < budgetMs)) {
      const [t, msg] = this.ready.shift();
      const old = t.obj;
      if (old) t.restyle = 0;
      if (this.tiles.get(t.key) !== t) continue; // evicted meanwhile
      // built before a switch and not drawn yet: asked for again in the new style
      if (!old && !!msg.smooth !== this.smooth) { t.state = 'queued'; this.queue.push(t); continue; }
      // a redraw made needless by a switch back meanwhile: the drawn tile is right as it is
      if (old && (old.smooth === !!msg.smooth || !!msg.smooth !== this.smooth)) continue;
      t.obj = new Tile(msg);
      for (const tex of t.obj.textures) this.view.renderer.initTexture(tex);
      this.placeTile(t);
      t.obj.group.visible = old ? old.group.visible : false; // a redrawn tile keeps its place on screen
      this.root.add(t.obj.group);
      if (old) {
        // swapped in the same frame: the ground never goes missing
        this.root.remove(old.group);
        old.dispose();
        this.bytes -= old.bytes;
        if (this.shown.has(t)) swapped = true;
      }
      t.state = 'ready';
      this.bytes += t.obj.bytes;
      n++;
    }
    // the drawn ground changed without the shown set changing: heights cached per shownVersion are read again,
    // and update() reports it (the cached shadows are redrawn)
    if (swapped) { this.shownVersion = (this.shownVersion || 0) + 1; this.groundVersion++; this.restyled = true; }
    return n;
  }
  // Terrain: Steps | Smooth, live. Tiles only in the cache are dropped (loaded again when wanted); the shown
  // ones and the ancestors kept under them stay drawn until visit has them rebuilt and realise swaps them
  setStyle(smooth) {
    smooth = !!smooth;
    if (smooth === this.smooth) return false;
    // each style keeps its own split distance: the triangle budget settles finer on the lighter style's tiles, and
    // its hysteresis would carry that level mix back (steps after a round trip unlike steps before it)
    (this.kStyle ??= [])[+this.smooth] = this.kSplit;
    this.kSplit = this.kStyle[+smooth] ?? this.kSplit;
    this.smooth = smooth;
    for (const t of this.tiles.values()) {
      if (!t.obj || this.shown.has(t) || t.used >= this.frame) continue; // (evict's rule)
      this.root.remove(t.obj.group);
      t.obj.dispose();
      this.bytes -= t.obj.bytes;
      this.tiles.delete(t.key);
    }
    return true;
  }
  // a drawn tile in the other style is rebuilt in a worker while it stays on screen; prio: the shown tiles
  // nearest first, then the ancestors kept under them, all ahead of new tiles (z·1e6 + d). → 1 while it waits
  // in the queue (counted as loading)
  queueRestyle(t, prio) {
    if (t.restyle === 2 || performance.now() < (t.restyleAt || 0)) return 0;
    if (!t.restyle) { t.restyle = 1; this.queue.push(t); }
    t.prio = prio;
    return 1;
  }

  // ---------------------------------------------------------------- selection
  // distance from the camera to a tile (its box in the world: ground rectangle, up to its highest board)
  distTo(t, cam) {
    const o = this.origin, s = tileSize(t.z);
    const x0 = (t.x * s - o.mx) * o.k, x1 = x0 + s * o.k, z0 = (t.y * s - o.my) * o.k, z1 = z0 + s * o.k;
    const dx = Math.max(x0 - cam.x, 0, cam.x - x1), dz = Math.max(z0 - cam.z, 0, cam.z - z1);
    const top = t.obj ? t.obj.yMax : 0;
    const dy = cam.y > top ? cam.y - top : 0;
    return Math.hypot(dx, dy, dz);
  }
  // is a tile (possibly not loaded yet: up to `top`) in the camera's view, with a margin
  inView(t, top) {
    const o = this.origin, s = tileSize(t.z) * o.k, m = s * 0.15;
    const x0 = (t.x * tileSize(t.z) - o.mx) * o.k, z0 = (t.y * tileSize(t.z) - o.my) * o.k;
    this._box.min.set(x0 - m, -10, z0 - m);
    this._box.max.set(x0 + s + m, top + 10, z0 + s + m);
    return this.frustum.intersectsBox(this._box);
  }
  update(camera) {
    this.frame++;
    const cam = camera.position;
    camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(this._m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const kSplit = this.kSplit;
    const show = new Set();
    let pending = 0;
    const visit = (z, x, y, prio) => {
      const t = this.request(z, x, y, prio);
      t.used = this.frame;
      if (t.state === 'queued' || t.state === 'loading') { pending++; return; }
      if (t.state !== 'ready') return; // empty (sea) or failed: nothing to draw
      let d = this.distTo(t, cam);
      if (!this.inView(t, t.obj.yMax)) d *= OFF_SCREEN;
      const other = t.obj.smooth !== this.smooth; // drawn in the other style: redrawn while it stays (queueRestyle)
      if (z < ZMAX && !t.obj.leaf && d < kSplit * tileSize(z) * this.origin.k) {
        const kids = [[2 * x, 2 * y], [2 * x + 1, 2 * y], [2 * x, 2 * y + 1], [2 * x + 1, 2 * y + 1]];
        let resolved = true;
        for (const [cx, cy] of kids) {
          const c = this.request(z + 1, cx, cy, (z + 1) * 1e6 + d);
          c.used = this.frame;
          // a failed child is not resolved: the parent stays (no hole) while the child is retried
          if (c.state === 'queued' || c.state === 'loading' || c.state === 'error') resolved = false;
        }
        if (resolved) { if (other) pending += this.queueRestyle(t, 5e5 + d); for (const [cx, cy] of kids) visit(z + 1, cx, cy, (z + 1) * 1e6 + d); return; }
        if (kids.some(([cx, cy]) => { const c = this.tiles.get(`${z + 1}/${cx}/${cy}`); return c && c.state !== 'error'; })) pending++;
      }
      if (other) pending += this.queueRestyle(t, d);
      show.add(t);
    };
    // root blocks near the camera
    const [cmx, cmy] = this.toMerc(cam.x, cam.z);
    const bs = tileSize(ZBLOCK);
    for (const [, bx, by] of this.blocks) {
      const dx = Math.max(bx * bs - cmx, 0, cmx - (bx + 1) * bs), dy = Math.max(by * bs - cmy, 0, cmy - (by + 1) * bs);
      const d = Math.hypot(dx, dy) * this.origin.k;
      if (d > VIEW_R + Math.max(0, cam.y)) continue;
      visit(ZBLOCK, bx, by, ZBLOCK * 1e6 + d);
    }
    // what changed on screen
    let changed = false;
    for (const t of this.shown) if (!show.has(t) && t.obj) { t.obj.group.visible = false; changed = true; }
    for (const t of show) if (!this.shown.has(t)) { t.obj.group.visible = true; changed = true; }
    if (changed) this.shownVersion = (this.shownVersion || 0) + 1;
    if (this.restyled) { this.restyled = false; changed = true; } // a shown tile was redrawn in place (realise)
    this.shown = show;
    this.pump();
    this.evict();
    let tris = 0, buildings = 0, detail = 0;
    for (const t of show) { tris += t.obj.tris; buildings += t.obj.buildings || 0; if (t.z === ZMAX) detail++; }
    const drawn = this.drawnTris();
    const loading = pending + this.inflight + this.ready.length;
    // the split distance follows the triangle budget (once the view has settled)
    if (!loading) this.kSplit = Math.min(K_MAX, Math.max(K_MIN, this.kSplit * (drawn.all > TRI_BUDGET ? 0.97 : drawn.all < TRI_BUDGET * 0.6 ? 1.01 : 1)));
    this.stats = { tiles: show.size, detail, tris, buildings, loading, bytes: this.bytes, cached: this.tiles.size, k: this.kSplit, ...drawn };
    return changed;
  }

  // triangles that the shown tiles draw (terrain, buildings after their LOD, trees after theirs)
  drawnTris() {
    let terrain = 0, buildings = 0, trees = 0, offscreen = 0;
    for (const t of this.shown) {
      const o = t.obj;
      let n = o.tris, b = 0, tr = 0;
      for (const m of o.lodMeshes) if (m.visible) b += m.count * (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3;
      if (o.trees) tr = o.trees.mid.count * 20 + o.trees.far.count * 10;
      if (!this.inView(t, o.yMax)) { offscreen += n + b + tr; continue; }
      terrain += n; buildings += b; trees += tr;
    }
    // what the main pass draws; tiles out of view only cast shadows, and the cached shadow map is redrawn now
    // and then, so they count at a quarter
    return { terrainTris: terrain, buildingTris: buildings, treeTris: trees, offscreenTris: offscreen, all: terrain + buildings + trees + offscreen * 0.25 };
  }
  // buildings and trees, per shown z14 tile, with the camera in the tile's frame
  lod(camWorld, mPerPx, px) {
    let changed = false;
    const c = new THREE.Vector3();
    for (const t of this.shown) {
      const g = t.obj.group;
      c.set((camWorld.x - g.position.x) / g.scale.x, camWorld.y, (camWorld.z - g.position.z) / g.scale.z);
      if (t.obj.lod(c, mPerPx, px, cityLod)) changed = true;
    }
    return changed;
  }

  evict() {
    if (this.bytes <= BUDGET) return;
    const old = [...this.tiles.values()].filter((t) => t.obj && !this.shown.has(t) && t.used < this.frame).sort((a, b) => a.used - b.used);
    for (const t of old) {
      if (this.bytes <= BUDGET * 0.85) break;
      this.root.remove(t.obj.group);
      t.obj.dispose();
      this.bytes -= t.obj.bytes;
      this.tiles.delete(t.key);
    }
  }

  // height of the boards at a world point, from the finest tile shown there (world y)
  groundY(x, z) {
    let best = null;
    for (const t of this.shown) {
      const g = t.obj.group, lx = (x - g.position.x) / g.scale.x, lz = (z - g.position.z) / g.scale.z;
      if (lx < 0 || lz < 0 || lx > t.obj.m || lz > t.obj.m) continue;
      if (!best || t.z > best.z) best = { z: t.z, y: t.obj.terrain.surfaceY(lx, lz) };
    }
    return best ? best.y : null;
  }
  // the same as groundY (the finest shown tile there; shown tiles do not overlap), found by key from z14 up to
  // the z10 block instead of over every shown tile: O(levels) per point, for layers that drape thousands of
  // points (the network's masts, the simulation area's outline). null: nothing shown there (sea, not loaded)
  // (the shown tile per z14 cell is remembered until the shown set changes: shownTileAt)
  surfaceAt(x, z) {
    const o = this.origin, s = tileSize(ZMAX);
    const t = this.shownTileAt(Math.floor((o.mx + x / o.k) / s), Math.floor((o.my + z / o.k) / s));
    if (!t) return null;
    const g = t.obj.group;
    return t.obj.terrain.surfaceY((x - g.position.x) / g.scale.x, (z - g.position.z) / g.scale.z);
  }
  // the shown tile over the z14 cell (tx, ty) (that cell or an ancestor of it), or null. The drawn ground of a point
  // changes only when this changes: layers that drape many points re-read only the cells whose tile changed
  shownTileAt(tx, ty) {
    const key = tx * 65536 + ty;
    if (!this._sc || this._scVer !== this.shownVersion) { this._sc = new Map(); this._scVer = this.shownVersion; }
    let t = this._sc.get(key);
    if (t === undefined) {
      t = null;
      for (let zl = ZMAX; zl >= ZBLOCK; zl--) {
        const d = ZMAX - zl, c = this.tiles.get(`${zl}/${tx >> d}/${ty >> d}`);
        if (c?.obj && this.shown.has(c)) { t = c; break; }
      }
      this._sc.set(key, t);
    }
    return t;
  }
  // where a ray (scene frame) first meets the drawn ground: marched in steps that grow with the distance, then
  // bisected. The tiles keep no CPU copy of their meshes, so this reads the boards' heights (surfaceAt; the sea
  // plane where nothing is shown). top(x, z): optional height above the boards to hit first (a roof) → scene
  // point (THREE.Vector3) or null
  raycastGround(ray, { far = 90000, top = null } = {}) {
    const o = ray.origin, d = ray.direction, sea = this.sea.position.y;
    const gap = (t) => {
      const x = o.x + d.x * t, z = o.z + d.z * t, g = this.surfaceAt(x, z);
      return o.y + d.y * t - ((g ?? sea) + (top ? top(x, z) : 0));
    };
    let t0 = 0, g0 = gap(0);
    if (g0 <= 0) return null; // the camera under the ground
    for (let t = 1; t < far; t = Math.max(t + 2, t * 1.004)) {
      const g = gap(t);
      if (g <= 0) {
        let a = t0, b = t;
        for (let k = 0; k < 24; k++) { const m = (a + b) / 2; if (gap(m) > 0) a = m; else b = m; }
        return new THREE.Vector3().copy(o).addScaledVector(d, b);
      }
      t0 = t; g0 = g;
      if (d.y >= 0 && g0 > 9000) return null; // going up, above everything
    }
    return null;
  }
  // elevation in metres (not exaggerated) at a world point, from the finest tile shown there
  heightAt(x, z) {
    let best = null;
    for (const t of this.shown) {
      const g = t.obj.group, lx = (x - g.position.x) / g.scale.x, lz = (z - g.position.z) / g.scale.z;
      if (lx < 0 || lz < 0 || lx > t.obj.m || lz > t.obj.m) continue;
      if (!best || t.z > best.z) best = { z: t.z, h: t.obj.terrain.heightAt(lx, lz) };
    }
    return best ? best.h : null;
  }
  // labels of the shown detail tiles, in world coordinates
  *labels() {
    for (const t of this.shown) {
      if (!t.obj.labels.length) continue;
      const g = t.obj.group;
      for (const l of t.obj.labels) yield [l, g.position.x + l[1] * g.scale.x, l[8], g.position.z + l[2] * g.scale.z];
    }
  }

  dispose() {
    for (const w of this.workers) w.terminate();
    for (const t of this.tiles.values()) t.obj?.dispose();
  }
}

export const WORLD_SIZE = WORLD;
