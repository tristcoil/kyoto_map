// The Japan mode's mobile network: the Kyoto model's network layer and radio simulation, the same panel, engine,
// map modes, path drawer and explainer (src/net/panel.js, src/rf/, src/ui/method.js), hosted here on a simulation
// area (src/japan/rf/area.js) that follows the view.
//
// The area. One square at a time: 16 × 16 km of result map with 4 km of data around it, in its own metric frame
// (area-local metres, x east, z south), smaller where an operator has more than 4,095 antennas around. Its masts
// come first (OpenCelliD, scripts/japan/cells.mjs, read in a worker: fast); its rasters (smooth GSI elevation,
// buildings at their heights in 0.6 m steps up to 153 m, tree crowns, the estimated floor area by use) are built in
// the same worker when the panel asks for them: when the layer opens or the area is moved on request (the panel
// prefetches them), when a run starts (it waits for them), and after an automatic move only once the view has rested
// for a few seconds or something is selected (roaming builds nothing). Closing the layer stops a build in flight.
// Nothing is computed until a run is asked for.
//
// The markers (CellNetwork, RfLink, DriveLayer) are drawn in a group whose matrix maps area metres into the
// scene's floating-origin frame; the result is draped through SIM.uSimFrame (area.syncFrame). Both follow every
// rebase of the origin. Their heights are the drawn ground (world.surfaceAt), read again as tiles stream in: only
// the points whose z14 cell shows another tile (GroundCells), a slice a frame.
//
// When the view leaves the area (or comes within 1.5 km of its edge) the area moves to the view by itself if
// nothing would be lost (no result on the map, no run, nothing selected, no path, the camera still for 0.8 s; an
// automatic move that finds something started meanwhile is dropped); otherwise the side card offers "Move the
// simulation area here".
//
// Licences. The panel offers each operator the bands of src/rf/engine.js OP_BANDS (Kansai's assignments), except
// where they are regional: docomo's 1.7 GHz (host.opBands, tomeihan() below).
//
//   const nw = createJapanNetwork({ root, view, world, C, store, ... })   (src/japan/app.js; Japan only)
//   nw.frame(now)         once a frame, after world.update() and view.syncCamera(), before the labels and the draw
//   nw.toggle(on?), nw.escapeExplainer() / nw.escape() → handled, nw.setNight(night), nw.aboutShown() (the About
//   panel opened: its snapshot date), nw.api (window.__japan fields); networkAbout(): the About panel's section

import * as THREE from 'three';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { createNetworkUI } from '../net/panel.js';
import { methodOpen, closeMethod } from '../ui/method.js';
import { readPref, writePref } from '../ui/panel.js';
import { OP_BANDS, QB } from '../rf/engine.js';
import { CellNetwork } from '../world/cells.js';
import { RfLink } from '../world/rflink.js';
import { DriveLayer } from '../world/drive.js';
import { RfArea, AREA, MAX_ANTENNAS } from './rf/area.js';
import './rf/index.js'; // window.__japan.rf, for scripts
import { tileSize, ZMAX } from './tiles.js';
import { fmtLatLon } from './countries.js';
import { esc } from '../lab/plot.js';

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
const EDGE = 1500; // m: the view this close to the map's edge counts as leaving it
const STILL = 800; // ms the camera must rest before the area moves by itself
const REST_BUILD = 3000; // ms the camera must rest after an automatic move before that area's rasters are built
const REFRESH = 250; // ms between looks at the drawn ground while tiles stream in (≤ 4 Hz)
const REFRESH_BUDGET = 1500; // points read again on the drawn ground per frame (masts, drive test, outline); the rest next frame
const OUTLINE_STEP = 25; // m between the outline's ground samples
const OUTLINE_PX = { line: 2, edge: 6 }; // the outline's width on screen (CSS px): a dark line on a light edge
const BUILDING_DRAWN = 1.3; // the 3D view draws buildings 1.3× their true height (src/japan/worker.js)
// the colour vision is the person's: the Kyoto model's saved choice (localStorage kyoto.vision, kyoto.patterns:
// src/ui/panel.js readPref / writePref), read and set from here too; the rest in this mode's own store
const SHARED_PREFS = new Set(['vision', 'patterns']);
const DOCOMO_NO_B3 = Object.keys(OP_BANDS.docomo).filter((k) => k !== 'b3');

// GSI dem_png z14: 256 pixels per tile side; their size in true metres at a latitude
export const demPixel = (lat) => (tileSize(14) / 256) * Math.cos((lat * Math.PI) / 180);
// the 3D tiles' own grid: 129 nodes per z14 tile side
export const tileGridStep = (lat) => (tileSize(14) / 128) * Math.cos((lat * Math.PI) / 180);

// Points draped on the drawn ground, grouped by the z14 cell they stand in. The ground under a point changes only
// when the shown tile over its cell does (world.shownTileAt: a finer level came in, a coarser one took over), so a
// look costs one lookup per cell and only the points of the cells that changed are read again, a slice at a time
class GroundCells {
  // a: the area (its frame); n points, xz(i) → [x, z] in its metres; their heights read on the ground shown now
  constructor(world, a, n, xz) {
    const s = tileSize(ZMAX), m = new Map();
    for (let i = 0; i < n; i++) {
      const [x, z] = xz(i), tx = Math.floor((a.mxc + x / a.kW) / s), ty = Math.floor((a.myc + z / a.kW) / s), k = tx * 65536 + ty;
      let c = m.get(k);
      if (!c) m.set(k, (c = { tx, ty, tile: world.shownTileAt(tx, ty), idx: [] }));
      c.idx.push(i);
    }
    this.world = world; this.cells = [...m.values()]; this.queue = [];
  }
  // the points of every cell whose shown tile changed since the last look, queued (all: every point, the tiles
  // having been redrawn in place: world.groundVersion, Terrain steps / smooth)
  collect(all = false) {
    for (const c of this.cells) { const t = this.world.shownTileAt(c.tx, c.ty); if (t !== c.tile) { c.tile = t; if (!all) this.queue.push(c.idx); } }
    if (all) this.all();
  }
  all() { this.queue = this.cells.map((c) => c.idx); }
  get busy() { return this.queue.length > 0; }
  // up to max of the queued points → their indices (null: none)
  take(max) {
    if (!this.queue.length || max <= 0) return null;
    const out = [];
    while (this.queue.length && out.length < max) {
      const q = this.queue[0], room = max - out.length;
      if (q.length <= room) { for (const i of q) out.push(i); this.queue.shift(); } else { for (let j = 0; j < room; j++) out.push(q[j]); this.queue[0] = q.slice(room); }
    }
    return out;
  }
}

export function createJapanNetwork({ root, view, world, C, store, labels, about, placeName = () => '', vision = null }) {
  const $ = (s) => root.querySelector(s);
  const canvas = $('.jp-canvas'), panelEl = $('#network'), box = $('.jp-net'), btn = $('.jp-net-btn'), info = $('.jp-net-info');
  const infoText = $('.jp-net-text'), moveBtn = $('.jp-net-move'), showBtn = $('.jp-net-show'), wholeBtn = $('.jp-net-whole');
  box.hidden = false;

  // ---------------------------------------------------------------- toasts (the Kyoto model's look)
  const toasts = Object.assign(document.createElement('div'), { id: 'toasts' });
  root.appendChild(toasts);
  const toast = (html, ms = 3600) => {
    const t = Object.assign(document.createElement('div'), { className: 'toast', innerHTML: `<div class="toast-t">${html}</div>` });
    toasts.appendChild(t);
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 400); }, ms);
  };

  // ---------------------------------------------------------------- the area and its objects
  let cur = null; // { area, group, network, drive, rflink, terrain, outline, ground, licence, name, frameKey, deferred }
  let pending = null, pendingAuto = false; // an area whose masts are loading; moved there by itself
  let on = false; // the layer is wanted (the switch)
  let failed = null; // why the last area could not be made
  let seq = 0;
  let offer = false; // the view has left the area and moving it would lose something: the side card offers it
  let lastRefresh = 0, lastInfo = 0, still = { key: '', since: 0 }, blocked = ''; // (blocked: no new try from this view)
  // main-thread costs (ms), for scripts: making an area's layer (the longest of its frames), the height refresh's
  // work in one frame, this module's own share of a frame
  const cost = { install: 0, refresh: 0, refreshMax: 0, frameMax: 0, parts: { masts: 0, path: 0, outline: 0 } };

  const sizeKm = (a) => `${a.size / 1000} × ${a.size / 1000} km`;
  const areaPlace = (a) => (a === cur?.area && cur.name ? cur.name : fmtLatLon(a.lat, a.lon, 3));
  // the group: area metres → the scene (scene = (merc − origin) · k; merc = centre + local / kW)
  function placeGroup(c) {
    const o = world.origin, k = `${o.mx},${o.my},${o.k}`;
    if (k === c.frameKey) return;
    c.frameKey = k;
    const a = c.area, s = o.k / a.kW;
    c.group.position.set((a.mxc - o.mx) * o.k, 0, (a.myc - o.my) * o.k);
    c.group.scale.set(s, 1, s);
    c.group.updateMatrixWorld(true);
  }
  // the drawn ground under an area point (where no tile is shown yet: sea level, read again as tiles arrive)
  const terrainOf = (a) => ({
    surfaceY(x, z) { const [sx, sz] = a.localToScene(x, z); return world.surfaceAt(sx, sz) ?? 0; },
  });
  // the result map's edge on the ground, draped every 25 m on the drawn boards: a line of constant width on screen
  // (2 px, on a 6 px light edge that keeps it apart from the roads and boundaries drawn on the ground)
  function outline(c) {
    const a = c.area, m = a.map, pts = [];
    const side = (x0, z0, x1, z1) => {
      const n = Math.max(1, Math.round(Math.hypot(x1 - x0, z1 - z0) / OUTLINE_STEP));
      for (let i = 0; i < n; i++) pts.push([x0 + ((x1 - x0) * i) / n, z0 + ((z1 - z0) * i) / n]);
    };
    side(m.x0, m.z0, m.x1, m.z0); side(m.x1, m.z0, m.x1, m.z1); side(m.x1, m.z1, m.x0, m.z1); side(m.x0, m.z1, m.x0, m.z0);
    const n = pts.length, seg = new Float32Array(n * 6);
    for (let i = 0; i < n; i++) { const p = pts[i], q = pts[(i + 1) % n]; seg[i * 6] = p[0]; seg[i * 6 + 2] = p[1]; seg[i * 6 + 3] = q[0]; seg[i * 6 + 5] = q[1]; }
    const g = new LineSegmentsGeometry().setPositions(seg);
    const line = (px, order) => {
      const l = new LineSegments2(g, new LineMaterial({ linewidth: px, worldUnits: false, transparent: true, depthWrite: false }));
      l.frustumCulled = false; l.renderOrder = order; l.userData.noAO = true;
      return l;
    };
    const group = new THREE.Group();
    group.name = 'area outline';
    group.userData = { pts, seg: g.attributes.instanceStart.data, geometry: g, edge: line(OUTLINE_PX.edge, 6), line: line(OUTLINE_PX.line, 7) };
    group.add(group.userData.edge, group.userData.line);
    group.visible = false;
    c.group.add(group);
    return group;
  }
  // the outline's points on the ground (idx: those whose ground changed; default all)
  function drapeOutline(c, idx = null) {
    const { pts, seg } = c.outline.userData, A = seg.array, n = pts.length;
    const at = (i) => { const y = c.terrain.surfaceY(pts[i][0], pts[i][1]); A[i * 6 + 1] = y; A[((i + n - 1) % n) * 6 + 4] = y; };
    if (idx) for (const i of idx) at(i); else for (let i = 0; i < n; i++) at(i);
    seg.needsUpdate = true;
  }
  function themeOutline() {
    if (!cur) return;
    const night = document.documentElement.dataset.theme === 'night', { edge, line } = cur.outline.userData;
    line.material.color.set(night ? 0xf2f0ec : 0x1d1b18); line.material.opacity = 0.9;
    edge.material.color.set(night ? 0x121419 : 0xffffff); edge.material.opacity = night ? 0.65 : 0.8;
  }
  const px = new THREE.Vector2();

  // a new area at a lon/lat: its masts, then the layer's objects on it; the previous area goes afterwards. auto: the
  // area follows the view by itself (frameRest): it is dropped if something was started on the old one meanwhile
  // (that is offered instead), and its rasters wait for the view to rest
  async function moveTo(lon, lat, { name = '', auto = false } = {}) {
    const my = ++seq;
    pending?.dispose();
    const a = new RfArea({ world, renderer: view.renderer, dataBase: C.data, centre: [lon, lat] });
    pending = a; pendingAuto = auto; failed = null;
    syncInfo();
    const dropped = () => auto && cur && !idle();
    try {
      await a.loadCells();
    } catch (e) {
      if (my === seq) { pending = null; failed = e.message === 'cancelled' ? null : e.message; blocked = still.key; syncInfo(); if (failed) toast(esc(failed), 6000); }
      a.dispose();
      return null;
    }
    if (my !== seq) { a.dispose(); return null; }
    if (dropped()) { a.dispose(); pending = null; syncInfo(); return null; }
    // the layer's objects in one frame (the first time, their shaders' first use in the next), the switch-over in the
    // next (each a few tens of ms at most)
    await nextFrame();
    if (my !== seq) { a.dispose(); return null; }
    const t0 = performance.now();
    const c = build(a, name);
    // the layer's shader programs (new for the first area only: three keeps them) compiled here, and three's checks
    // of their first use (link status, uniform locations: round trips to the GPU) made in a frame of their own, not in
    // the switch-over's (the Kyoto model compiles them under its loading screen)
    const known = new Set(view.renderer.info.programs);
    view.renderer.compile(c.group, view.camera, view.scene);
    const fresh = view.renderer.info.programs.filter((p) => !known.has(p));
    cost.install = performance.now() - t0;
    await nextFrame();
    if (fresh.length && my === seq) {
      const t2 = performance.now();
      for (const p of fresh) p.getUniforms();
      cost.install = Math.max(cost.install, performance.now() - t2);
      await nextFrame();
    }
    if (my !== seq) { disposeArea(c); return null; }
    // (a selection or a run started on the area on screen while this one loaded: it stays, the move is offered)
    if (dropped()) { disposeArea(c); pending = null; syncInfo(); return null; }
    pending = null;
    const t1 = performance.now();
    install(c, { prefetch: !auto });
    cost.install = Math.max(cost.install, performance.now() - t1);
    return a;
  }
  function build(a, name) {
    const group = new THREE.Group();
    group.name = 'network area';
    const terrain = terrainOf(a);
    const c = { area: a, group, terrain, name, frameKey: '', deferred: false, installed: 0 };
    c.network = new CellNetwork(group, terrain, a.cellsData, null);
    c.network.lazy = true; // drawn once, when shown (the panel filters and colours it before)
    c.drive = new DriveLayer(group, terrain);
    c.rflink = new RfLink(group, terrain);
    c.rflink.trackGround = true; // its redraws as tiles stream in only where the ground under it moved
    c.outline = outline(c);
    c.shown = world.shownVersion;
    drapeOutline(c);
    const S = c.network.sites, P = c.outline.userData.pts;
    c.ground = { masts: new GroundCells(world, a, S.length, (i) => [S[i].x, S[i].z]), outline: new GroundCells(world, a, P.length, (i) => P[i]), drive: null, driveRows: c.drive.rows, ver: world.groundVersion ?? 0 };
    c.licence = licence(a);
    return c;
  }
  let swapping = false;
  function install(c, opts) {
    swapping = true;
    try { swap(c, opts); } finally { swapping = false; }
  }
  function swap(c, { prefetch = true } = {}) {
    const a = c.area;
    view.scene.add(c.group);
    placeGroup(c);
    a.addEventListener('ready', () => { if (c === cur) syncInfo(); });
    a.addEventListener('error', (e) => { if (c === cur) toast(`The simulation area could not be built: ${esc(e.detail)}`, 6000); });
    const old = cur;
    cur = c;
    c.installed = performance.now();
    c.deferred = !prefetch; // an automatic move: built once the view rests (frameRest), or for a run
    themeOutline();
    credit(a.cellsData);
    // the old masts go right after: the panel's clearing of their selection draws them no more
    if (old) old.network.redraw = () => {};
    net.setContext({ cellsData: a.cellsData, network: c.network, cov: a.cov, multi: a.multi, rflink: c.rflink, drive: c.drive }, { prefetch });
    if (old) disposeArea(old);
    if (on && !net.visible) { c.deferred = false; net.setNetwork(true); }
    c.outline.visible = net.visible;
    syncInfo();
  }
  function disposeArea(c) {
    c.network.dispose(); c.drive.dispose(); c.rflink.dispose();
    const o = c.outline.userData;
    o.geometry.dispose(); o.edge.material.dispose(); o.line.material.dispose();
    view.scene.remove(c.group);
    c.area.dispose();
  }
  // the rasters of an area moved by itself: now (the view rested, something was selected or asked for)
  function buildDeferred() {
    if (!cur?.deferred) return;
    cur.deferred = false;
    net.prefetch();
  }
  // a build in flight stops (the layer was closed): it starts again when the layer opens or a run asks for it
  function stopBuild() {
    const a = cur?.area;
    if (a?.state === 'building') a.cancel();
  }

  // ---------------------------------------------------------------- the panel's host (src/net/panel.js header)
  const raster = () => {
    const p = cur?.area.progress;
    if (!p?.total) return 'Building the simulation area: elevation, buildings and trees';
    if (p.done >= p.total) return 'Building the simulation area: finishing';
    return `Building the simulation area: ${p.done} of ${p.total} elevation tiles`;
  };
  const peak = () => cur?.area.stats?.peak ?? null;
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  // the chosen sites framed in the part of the screen the left column leaves free (as Kyoto's frameShift)
  function frameShift(t, dist) {
    if (innerWidth < 760) return t;
    const px = ($('.jp-col').offsetWidth + 16) / 2;
    const k = (px / innerWidth) * 2 * Math.tan(THREE.MathUtils.degToRad(view.camera.fov) / 2) * view.camera.aspect;
    const th = view.controls.getAzimuthalAngle();
    return t.add(new THREE.Vector3(Math.cos(th), 0, -Math.sin(th)).multiplyScalar(-dist * k));
  }
  let labelsPrev = null;
  const host = {
    view, panel: panelEl, canvas, overlayRoot: root,
    prefs: {
      get: (k, d) => (SHARED_PREFS.has(k) ? readPref(k, store.get(k, d)) : store.get(k, d)), // (an older choice saved here alone: kept until one is made)
      set: (k, v) => (SHARED_PREFS.has(k) ? writePref(k, v) : store.set(k, v)),
    },
    vision,
    toast,
    closeOthers: () => { if (about && !about.hidden) about.hidden = true; },
    // the panel switched the layer (its close button): the side card's switch follows (not while an area is being
    // made or swapped in: the switch says what is wanted then), and a build in flight stops with the layer
    syncDock: () => {
      if (!pending && !swapping) { on = !!net?.visible; if (!on) stopBuild(); }
      syncInfo();
    },
    // the small names (quarters, stations, temples) step aside while the network is shown; towns and peaks stay
    focus(f) {
      if (f && !labelsPrev) { labelsPrev = { minor: labels.minor }; labels.minor = false; }
      else if (!f && labelsPrev) { labels.minor = labelsPrev.minor; labelsPrev = null; }
      if (cur) cur.outline.visible = f;
    },
    flyTo(x, z, o) {
      const [sx, sz] = cur.area.localToScene(x, z);
      view.flyTo(frameShift(new THREE.Vector3(sx, world.groundY(sx, sz) ?? view.controls.target.y, sz), o.distance), o);
    },
    // the ground or a roof under a screen point: the ray marched over the drawn boards, and over the buildings at
    // their drawn height (1.3 × the true height the simulation uses). The roofs are the simulation's 5 m building
    // raster (whole cells, flat), not the drawn boxes: a click near a roof's edge can land a few metres off it
    pickGround(cx, cy) {
      if (!cur) return null;
      const a = cur.area, S = a.cov?.surface;
      ray.setFromCamera(ndc.set((cx / innerWidth) * 2 - 1, -(cy / innerHeight) * 2 + 1), view.camera);
      const top = S ? (x, z) => { const [lx, lz] = a.sceneToLocal(x, z); return BUILDING_DRAWN * S.building(lx, lz); } : null;
      const p = world.raycastGround(ray.ray, { top });
      if (!p) return null;
      const [x, z] = a.sceneToLocal(p.x, p.z);
      return { x, z };
    },
    toSim(v) { const [x, z] = cur.area.sceneToLocal(v.x, v.z); v.x = x; v.z = z; return v; },
    toScene(v) { const [x, z] = cur.area.localToScene(v.x, v.z); v.x = x; v.z = z; return v; },
    project: (lat, lon) => ({ x: cur.area.toX(lon), z: cur.area.toZ(lat) }),
    areaName: 'the whole area',
    areaKm2: () => cur?.area.cov?.km2 ?? 0,
    // the explainer's ground section: through the highest point of the map (once the rasters are in)
    ground: () => { const p = peak(); return p ? { x: p.x, z: p.z } : { x: 0, z: 0 }; },
    // the build's progress in the panel's loading line (read again while loading)
    texts: { loading: raster, loadingCaption: 'Building the simulation area' },
    explain: () => {
      const a = cur?.area, p = peak();
      return {
        name: a ? `the ${sizeKm(a)} area around ${areaPlace(a)}` : 'the simulation area',
        groundName: p ? `the highest point of the area, ${Math.round(p.h).toLocaleString('en')} m` : 'the centre of the area',
        area: a ?? undefined,
      };
    },
    // docomo's 1.7 GHz where it holds no licence (licence() below): left out of its bands
    opBands: (key) => (key === 'docomo' && cur?.licence && !cur.licence.keep ? DOCOMO_NO_B3 : undefined),
  };
  const net = createNetworkUI(host);

  // ---------------------------------------------------------------- the side card: the switch and the area line
  function syncInfo() {
    const shown = on || !!pending;
    btn.setAttribute('aria-checked', String(shown));
    btn.querySelector('.switch').setAttribute('aria-checked', String(shown));
    info.hidden = !shown && !failed;
    if (info.hidden) return;
    let t = '';
    if (failed) t = failed;
    else if (pending) t = `Loading the masts around ${fmtLatLon(pending.lat, pending.lon, 3)}…`;
    else if (cur) {
      const a = cur.area;
      t = `Simulation area: ${sizeKm(a)}, outlined on the ground; the masts up to ${a.margin / 1000} km outside it count as interferers.`;
      if (a.fitted) t = `Simulation area: ${sizeKm(a)}, not ${a.fitted.requested.size / 1000} × ${a.fitted.requested.size / 1000}: more than ${MAX_ANTENNAS.toLocaleString('en')} antennas of one operator around here. The masts up to ${a.margin / 1000} km outside it count as interferers.`;
      // (whole islands have none in the OpenCelliD snapshot: Sado, Yakushima, Hachijō-jima)
      if (!a.cellsData.sites.length) t = `Simulation area: ${sizeKm(a)}: no masts in the data here (the OpenCelliD snapshot has no cells around this place)`;
      else t += licenceNote(cur.licence);
      if (a.state === 'building') t += ` · ${raster().replace('Building the simulation area: ', 'building: ')}`;
      if (offer) {
        const tg = view.controls.target, [x, z] = a.sceneToLocal(tg.x, tg.z);
        t = `${a.contains(x, z) ? 'The view is near the edge of the simulation area' : 'The view has left the simulation area'} (${sizeKm(a)}). The selection and results stay with it until it moves.`;
      }
    }
    if (infoText.textContent !== t) infoText.textContent = t;
    moveBtn.hidden = !offer || !!pending;
    showBtn.hidden = !(net.visible && panelEl.hidden) || !!pending;
    wholeBtn.hidden = !cur || !net.visible || offer || !!pending || !!failed;
  }
  btn.onclick = () => toggle();
  moveBtn.onclick = () => moveHere();
  showBtn.onclick = () => { panelEl.hidden = false; buildDeferred(); net.renderNetwork(); syncInfo(); };
  wholeBtn.onclick = () => showWholeArea();

  async function toggle(want = !(on || pending)) {
    on = want;
    if (!want) {
      if (pending) { pending.dispose(); pending = null; seq++; }
      failed = null;
      stopBuild();
      net.setNetwork(false);
      syncInfo();
      return;
    }
    failed = null;
    const t = view.controls.target;
    if (!cur || leaving(cur.area, t)) {
      const [lon, lat] = world.toLonLat(t.x, t.z);
      const a = await moveTo(lon, lat, { name: nameNear(lon, lat) });
      // no area (no data here, too dense): the switch shows what is on (an older area may still be); a move that was
      // superseded or switched off meanwhile leaves it to that
      if (!a && !pending && on) on = !!net.visible;
    } else {
      if (cur) cur.deferred = false;
      net.setNetwork(true);
    }
    syncInfo();
  }
  // the searched place's name, when the area is made around it
  function nameNear(lon, lat) {
    const p = placeName();
    return p && p.lon !== undefined && Math.hypot((p.lon - lon) * 91, (p.lat - lat) * 111) < 1.5 ? p.name : '';
  }
  // the target outside the map, or within EDGE of its edge (less on a small map)
  function leaving(a, t) {
    const [x, z] = a.sceneToLocal(t.x, t.z), h = a.size / 2 - Math.min(EDGE, a.size * 0.15);
    return Math.abs(x) > h || Math.abs(z) > h;
  }
  // nothing on the map would be lost by moving: no result, no run, no selection, no path, no explainer
  function idle() {
    const cov = cur.area.cov;
    return !net.shown() && !net.sim.waiting && !(cov && (cov.state === 'running' || cov.loading)) && !net.multi?.active && !net.sel.sites.length && net.pathEl.hidden && !methodOpen();
  }
  function moveHere({ auto = false } = {}) {
    const t = view.controls.target, [lon, lat] = world.toLonLat(t.x, t.z);
    offer = false;
    return moveTo(lon, lat, { name: nameNear(lon, lat), auto });
  }
  // the whole map in view, from above at a slant (the azimuth kept), in the part of the screen the left column leaves
  // free: the shortest distance at which its four corners project inside it
  function showWholeArea() {
    if (!cur) return;
    const a = cur.area, h = a.size / 2, polar = 0.62, th = view.controls.getAzimuthalAngle(), cam = view.camera.clone();
    const free = innerWidth < 760 ? 0.92 : 0.94 * Math.max(0.4, 1 - ($('.jp-col').offsetWidth + 16) / innerWidth);
    const [cx, cz] = a.localToScene(0, 0), cy = world.groundY(cx, cz) ?? view.controls.target.y, T = new THREE.Vector3(cx, cy, cz);
    const corners = [[-h, -h], [h, -h], [h, h], [-h, h]].map(([x, z]) => { const [sx, sz] = a.localToScene(x, z); return new THREE.Vector3(sx, cy, sz); });
    const v = new THREE.Vector3();
    let d = h;
    for (let k = 0; k < 40; k++, d *= 1.06) {
      cam.position.setFromSphericalCoords(d, polar, th).add(T);
      cam.lookAt(T); cam.updateMatrixWorld();
      if (corners.every((p) => { v.copy(p).project(cam); return v.z < 1 && Math.abs(v.x) <= free && Math.abs(v.y) <= 0.9; })) break;
    }
    host.flyTo(0, 0, { distance: Math.min(view.controls.maxDistance, d), polar, duration: 1.4 });
  }

  // ---------------------------------------------------------------- the canvas's pointer
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, b: e.button }; });
  canvas.addEventListener('pointermove', (e) => net.pointerMove(e));
  canvas.addEventListener('pointerleave', () => net.pointerLeave());
  canvas.addEventListener('pointerup', (e) => {
    if (down && down.b === 0 && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5) net.click(e);
    down = null;
  });

  // ---------------------------------------------------------------- narrow screens: the sheet above the credits
  // (src/japan/japan.css ≤ 760 px: the panel's bottom sheet sits on the credits' line, the map caption on the sheet)
  const br = $('.jp-br');
  const fit = () => {
    root.style.setProperty('--jp-br-h', `${br.offsetHeight}px`);
    root.style.setProperty('--jp-sheet-h', `${panelEl.hidden ? 0 : panelEl.offsetHeight}px`);
  };
  if (typeof ResizeObserver === 'function') { const ro = new ResizeObserver(fit); ro.observe(br); ro.observe(panelEl); }
  fit();

  // ---------------------------------------------------------------- once a frame
  function frame(now) {
    const c = cur, f0 = performance.now();
    if (c) {
      placeGroup(c);
      c.area.syncFrame();
      if (c.outline.visible) {
        // the outline just above the boards: a few metres near, more far away (the depth buffer's resolution)
        const lift = Math.max(4, view.distance() * 0.003), o = c.outline.userData;
        if (Math.abs(c.outline.position.y - lift) > lift * 0.1) { c.outline.position.y = lift; c.outline.updateMatrixWorld(); }
        view.renderer.getSize(px);
        o.edge.material.resolution.copy(px); o.line.material.resolution.copy(px);
      }
      if (net.visible) refresh(c, now);
    }
    const own = performance.now() - f0;
    // the panel: markers, a run's steps (the run is stepped there, once), progress, the tags over the masts
    net.update(now);
    const f1 = performance.now();
    frameRest(c, now);
    cost.frameMax = Math.max(cost.frameMax, own + performance.now() - f1);
  }
  // the drawn ground changed (tiles streamed in, finer levels): the markers, the drive test, the path and the
  // outline follow it. At most every REFRESH ms a look at the tiles under them (GroundCells: the cells whose tile
  // changed); their points are read again REFRESH_BUDGET a frame
  function refresh(c, now) {
    const G = c.ground, p = cost.parts, t0 = performance.now();
    let tPath = 0;
    if (c.shown !== world.shownVersion && now - lastRefresh > REFRESH) {
      lastRefresh = now; c.shown = world.shownVersion;
      // (the shown tiles redrawn in place, Terrain steps / smooth: every point is read again)
      const redrawn = (world.groundVersion ?? 0) !== G.ver;
      G.ver = world.groundVersion ?? 0;
      G.masts.collect(redrawn); G.outline.collect(redrawn);
      // an imported drive test (or the old one re-projected on this area): all its points once, then by cell
      if (G.driveRows !== c.drive.rows) {
        const R = (G.driveRows = c.drive.rows);
        G.drive = R.length ? new GroundCells(world, c.area, R.length, (i) => [R[i].x, R[i].z]) : null;
        G.drive?.all();
      } else G.drive?.collect(redrawn);
      const r0 = performance.now();
      c.rflink.refreshHeights();
      tPath = performance.now() - r0;
      p.path = Math.max(p.path, tPath);
    }
    if (!G.masts.busy && !G.outline.busy && !G.drive?.busy) { if (tPath) note(performance.now() - t0); return; }
    let left = REFRESH_BUDGET;
    const r1 = performance.now();
    const m = G.masts.take(left);
    if (m) { left -= m.length; c.network.refreshHeights(m.map((i) => c.network.sites[i])); }
    const d = G.drive?.take(left);
    if (d) { left -= d.length; c.drive.refreshHeights(d); }
    const r2 = performance.now();
    const o = G.outline.take(left);
    if (o) drapeOutline(c, o);
    const r3 = performance.now();
    p.masts = Math.max(p.masts, r2 - r1); p.outline = Math.max(p.outline, r3 - r2);
    note(r3 - t0);
  }
  const note = (ms) => { cost.refresh = ms; cost.refreshMax = Math.max(cost.refreshMax, ms); };
  function frameRest(c, now) {
    if (!c || !net.visible) { if (offer) { offer = false; syncInfo(); } return; }
    // the view left the area: move it when nothing would be lost and the camera rests, else offer it
    const t = view.controls.target, [mx, my] = world.toMerc(t.x, t.z), cam = view.camera.position;
    const key = `${Math.round(mx)},${Math.round(my)},${Math.round(view.distance())},${view.controls.getAzimuthalAngle().toFixed(3)},${view.controls.getPolarAngle().toFixed(3)},${Math.round(cam.y)}`;
    if (key !== still.key) still = { key, since: now };
    // an automatic move under way while something was started on the area on screen: dropped (offered instead)
    if (pending && pendingAuto && !idle()) { pending.dispose(); pending = null; seq++; syncInfo(); }
    const away = !pending && leaving(c.area, t);
    const wasOffer = offer;
    offer = away && !idle();
    if (away && !offer && !view.anim && now - still.since > STILL && still.key !== blocked) moveHere({ auto: true });
    // an area that moved by itself: its rasters once the view has rested on it, or once something is started there
    if (c.deferred && !pending && (now - Math.max(still.since, c.installed) > REST_BUILD || !idle())) buildDeferred();
    if (offer !== wasOffer || now - lastInfo > 250) { lastInfo = now; syncInfo(); }
  }

  // ---------------------------------------------------------------- keys, theme, credits, about
  // Escape: the explainer first (it covers everything); then the path drawer, then the panel (the layer stays on).
  // false: not taken
  function escapeExplainer() { if (!methodOpen()) return false; closeMethod(); return true; }
  function escape() {
    if (!net.pathEl.hidden) { net.closePath(); return true; }
    if (net.visible && !panelEl.hidden) { panelEl.hidden = true; syncInfo(); return true; }
    return false;
  }
  function setNight(n) { net.setTheme(n); themeOutline(); }
  let credited = false;
  function credit(d) {
    if (credited || !d) return;
    credited = true;
    const a = $('.jp-attr'), url = d.url || 'https://opencellid.org', lic = d.licenseUrl || 'https://creativecommons.org/licenses/by-sa/4.0/';
    const text = esc(d.attribution || 'Cell tower data from OpenCellID, licensed under CC BY-SA 4.0')
      .replace(/OpenCell[Ii]D/, (m) => `<a href="${esc(url)}" target="_blank" rel="noopener">${m}</a>`)
      .replace('CC BY-SA 4.0', `<a href="${esc(lic)}" target="_blank" rel="noopener">CC BY-SA 4.0</a>`);
    a.insertAdjacentHTML('beforeend', `<span class="jp-attr-cells"> · ${text}, snapshot ${esc(d.snapshot || '')}${d.changes ? `; ${esc(d.changes)}` : ''}</span>`);
    aboutSnapshot(d);
  }
  // the About panel's snapshot date, from the cells' index (the first area's data, or read when the panel opens)
  let snapped = false, snapping = null;
  function aboutSnapshot(d) {
    const el = about?.querySelector('.jp-about-snap');
    if (snapped || !el || !d?.snapshot) return;
    snapped = true;
    // (index.json window: the first and the last day on which the cells used were last reported)
    const w = Array.isArray(d.window) && d.window[0] && d.window[1] ? `: cells last reported between ${d.window[0]} and ${d.window[1]}` : '';
    el.textContent = `the snapshot of ${d.snapshot}${w}`;
  }
  function aboutShown() {
    if (snapped || snapping) return;
    snapping = fetch(`${C.data}out/cells/index.json`).then((r) => (r.ok ? r.json() : null)).then((d) => aboutSnapshot(d), () => {}).finally(() => { snapping = null; });
  }
  // ---------------------------------------------------------------- for scripts (window.__japan)
  const api = {
    net,
    get area() { return cur?.area ?? null; },
    get pending() { return pending; },
    get layer() { return cur; },
    get offer() { return offer; },
    get deferred() { return !!cur?.deferred; },
    get licence() { return cur?.licence ?? null; },
    opBands: (key) => host.opBands(key),
    tomeihan,
    cost,
    openNetwork: () => toggle(true),
    closeNetwork: () => toggle(false),
    moveAreaHere: () => moveHere(),
    showWholeArea,
  };
  return { net, toggle, frame, escape, escapeExplainer, setNight, aboutShown, api, get on() { return on || !!pending; } };
}

// ---------------------------------------------------------------- licences: docomo's 1.7 GHz
// docomo's LTE 1.7 GHz (Band 3: 1765–1785 / 1860–1880 MHz) is licensed only in the 東名阪区域 (Tokyo, Nagoya and
// Osaka regions); au (KDDI), SoftBank and Rakuten hold 1.7 GHz nationwide. Primary sources (MIC, 総務省):
//   - the area: 平成17年総務省告示第883号 第二項第二号(二), MIC's 電波法関係告示 database:
//     https://www.tele.soumu.go.jp/horei/law_honbun/72aa7368.html — 茨城県、栃木県、群馬県、埼玉県、千葉県、東京都、
//     神奈川県、山梨県、岐阜県、静岡県、愛知県、三重県 (尾鷲市、熊野市及び南牟婁郡を除く)、滋賀県、京都府 (福知山市、舞鶴市、
//     綾部市、宮津市、京丹後市、北桑田郡、船井郡、天田郡、加佐郡及び与謝郡を除く)、大阪府、兵庫県 (豊岡市、養父市、朝来市、
//     宍粟市、丹波市、篠山市、西脇市、多可郡、神崎郡、飾磨郡夢前町、宍粟郡、揖保郡新宮町、佐用郡、赤穂郡及び美方郡を除く)、
//     奈良県 (吉野郡十津川村及び下北山村を除く) 及び和歌山県 (御坊市、田辺市、新宮市、日高郡、西牟婁郡及び東牟婁郡を除く)
//     の区域, in the boundaries of the 告示's date, 2005-08-11 (行政区画に変更があった場合においても、当該区域は、なお従前の
//     区域による)
//     The 告示 names the base stations' (downlink) block, 1859.9–1879.9 MHz, the 一・七GHz帯東名阪バンド (its uplink pair,
//     95 MHz below as in LTE Band 3: 1764.9–1784.9 MHz); MIC's band plans round them to 1765–1785 / 1860–1880 MHz
//   - docomo uses 1765–1785 / 1860–1880 MHz there (the 東名阪 band); the same 20 MHz outside it went to a new licensee:
//     MIC's 2021 開設指針 for 1.7 GHz (東名阪以外), https://www.soumu.go.jp/main_content/000727784.pdf, and the 2017
//     guideline's band plan ("ドコモ（東名阪）"), https://www.soumu.go.jp/main_content/000524702.pdf
//   - the nationwide 1.7 GHz blocks (up / down): KDDI 1710–1730 / 1805–1825 MHz and Rakuten 1730–1750 / 1825–1845 MHz
//     (the 2018 assignment, when docomo got 3.4 GHz), SoftBank 1749.9–1764.9 / 1844.9–1859.9 MHz: MIC's band plan in
//     https://www.soumu.go.jp/main_content/000544442.pdf (p. 7) and https://www.soumu.go.jp/menu_news/s-news/01kiban14_02000333.html;
//     SoftBank's lower edge at 1749.9 / 1844.9 MHz: MIC's 2018 application manual,
//     https://www.tele.soumu.go.jp/resource/j/system/ml/mobile/4g/manual2.pdf (p. 26)
// The area as a grid of 0.01° cells (lon 134.2–141.0° E, lat 33.4–37.2° N; ≈ 0.9 × 1.1 km), made from MLIT's
// 国土数値情報 行政区域データ (N03): the 2005 edition (boundaries of 2006-01-01) for the 18 prefectures and their
// neighbours, and the 2000 edition for 揖保郡新宮町 (part of たつの市 from 2005-10-01: outside). Every municipality is
// inside or outside by the 告示's list at its date (南丹市, made on 2006-01-01 of 船井郡 and 北桑田郡 towns: outside;
// 京北町, part of 京都市 since 2005-04-01: inside), each cell by its centre; the sea within 8 cells of a coast takes
// the nearest shore's side. Out of the grid: south of it, the Izu and Ogasawara islands (東京都) are inside; else
// outside. Checked against the polygons: no point 0.75 km or more from the area's land border is misclassified (30,171
// test points 0.75–3 km from it); nearer, up to half a cell's diagonal (0.72 km), a point can take the other side.
// Run lengths per row (north to south), pairs of cells outside then inside, base 32 ('A'–'f' continue a number,
// '0'–'?' end it). Source: N03 as of 2006-01-01 and 2000-10-01, on MLIT's page for the editions up to 2015 (licence
// 商用可: 国土数値情報ダウンロードサービスコンテンツ利用規約（旧国土情報利用約款準拠版）, 第3条,
// https://nlftp.mlit.go.jp/ksj/other/agreement_02.html), credited as:
//   出典：国土数値情報（行政区域データ）（国土交通省）（https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N03-2015.html）
//   （2026年12月3日取得）
//   「国土数値情報（行政区域データ）」（国土交通省）（https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N03-2015.html）
//   を加工して作成
// (its limits, which the terms' 第2条 asks to pass on: boundaries taken from GSI's 1:25,000 maps, with their spatial
// and temporal errors)
const TMH = { w: 134.2, n: 37.2, s: 33.4, e: 141.0, cell: 0.01, nx: 680, ny: 380, runs: 'V80V80V80V80V80RsiD60RqrC?0RpvCy0RozCv0Ro?Ct0RoB1Cr0RjB6Cr0RiB9Cp0R7BmCn0P92BuBqCn0P93BtBrCm0P94BpBuCm0P94BnBw41Ch0P96BlB?Ch0P79BgC3Ch0P5jB6C4Ci0P121kB4C7Ch0OzrB1C9Ci0OzryClCh0OyxtCkCi0OyyqCmCi0Ozw31mCp21y2B90OzB6611Ctx3B80O!B82Cxw4B70O!E6w3B70Ox12E6w9B10OuEluh!0OuEnsiz0OuEnqp11s0OuEnnB0k0OvEnlB3i0OvEojB4i0OqEw9B4j0Ok31E!5B5k0OlF23B5l0OlF31B5m0OlG8n0OlG7o0OkG8o0O434Gho0O461Ggp0O0Grp0NzGup0NwGxp0Np31Gzq0NmH4q0NmH4q0NmH3r0NnH3q0NnH2r0NkH4s0NgH7t0NgH7t0NgH6u0N8H7v0N7H8v0N7H7w0N6H7x0N7H6x0N7H6x0N6H7x0N5H7y0N5H6z0N4H7z0N4H7z0N4H7z0N4H6!0N4H5?0N4H5?0Jm11661D5H5?0J663854D4H6!0J5o45D4H7z0J5z5111CzH3!0J3B125C?99Gj?0J3B9C!332hGj!0J1BjDlGi?0J2BnDgGj!0I!BrDgGkz0I!BuD7Gj!0Ig222kBuD7Gi?0I8326gBwD6Gi?0I8i9ByD4GhB00I8i9ByD4GgB10I7k5B?D4GgB10I412k5B?D4G9B20I3o4C0D4GgB10I4m3C1D1GjB20I5m1C1D1GjB30I7ClD2GiB40I8CjD3GiB40I9ChD5GhB40I8ChD6GhB40I7ChD7GhB40I7ChD8GgB40I6ChDgGgB30I5CjD8GhB30I4ClD8GgB30I4ClD315G9B30I2CnD321GjB20I1CmD6GlB20I2CkD8GlB10I2CkD9GkB10I1ClDiGhB10I1CkDjGiB00I0CmDjGhB00I0CnDhGj?0I0CoD9Gk?0I0CrD7Gk!0I0CrD7Gk!0H!CtD7Glz0H!CsD8Glz0H!CsD8Gmy0HzCtD8Gmy0HzCsDhGlx0HzCsDjGjx0HzCqDmGjw0H?CmDqGiv0H?ClDrGju0H?ClCp3B0Gjt0I0CjCp7!Git0I3C9CpgyGjs0I3C7CrgzGht0I2C7CrhzGis0I4C4Cri541212jGkr0I6Bz14Cri5h9Goq0I6Bv63Cqz8Gqp0I6BtC!!7Grp0I6BtCs43?412Gso0I7BsCs42Hzo0I7BsCrI5n0I6BsCsI6m0I4BrCuI8l0I4BrCtI9l0I4BrCtIhj0Hq172122BsCsIji0Hl1326C4CmIkh0Gu4i16CnClIlg0Grg215CxClIk90Gqo1CzClIj80Gqo1C?CjIk70GqDpChIm60GrDoCgIo50GqDqC7Iq50GqDrC5Ir50GpDsC6Ip60G35gDuC5Iq50G368DvC5Ip60G2g5DxC3Io70G2j2DzC2Im80G3EhC3Ik90G3EhC4Iig0G4E9C4Iih0G4E8C4I264i0G5E7C4Hu4111h1j0G5E7C4HrB30G6E7C3Fn2C0B50G5EhB?Fn4BzB70F?33EiBx21Fm5ByB80F?EoBwFp6BwBg0F?EoBvFp6BwBh0F?EoBxFl6BxBi0Fy21EqBuFk6BxBk0FtE?BqFk6BxBl0Fk17F1BqFi4BzBm0Fk25F2BpFi4B!Bm0Fj53F1BsF94B!Bn0FiFhBrF84B!Bo0FiFhBrF74B?Bo0FiFgBsF64B?Bp0FiF8Bq11F74C0Bp0FhF9BqF84C1Bp0FhFgBpF74C1Bq0FgFiBpF54C2Bq0F9FjBqF34C3Bq0F144FkBqF23C3Br0F151Fh22BrF13C4Br0E?11FoBuF03C5Br0E!FsBsF03C6Br0EzFtBqF13C7Br0EzFtBoF32C8Br0EyFuBk13HjBr0E!FsBiHqBq0E?FqBjHrBp0E?FoBkHsBp0E!FoBkHtBp0E!FoBgHxBp0Ev41FpB8HxBq0EvFtB5H?Bq0EuFuB5H?Bq0EmF?B221I0Bq0ElG0B1I4Bq0ElG1B0Er415D5Bq0EiG587mElqD1Bq0EhG77i511EkxC?Bq0EiG62n111El!C!Br0EhLh!C?Br0EgLi?CzBs0EgLiB0CxBt0E9LjB0CwBu0E8Ll!CwBv0E8LmzCvBw0E8Ll!s1C1Bx0EhLhB0q2C0By0EhLgB2o2C0Bz0EjL7B4m3B?B!0E841L6B6k5ByC00E7LhB8i6BxC10E7LgBgg6BxC20D?45L8Bi6116Bu12C30D?K33BiBi2iBq11C70Dp29K06BkBuBpCh0Dn56Jy119BlBtB872Ck0D458K7gBmBsB8Cu0C01B26313K99BmBrB8Cv0B?3B0Kt9BmBqB8Cw0B?3o39Kv8BoBoB8Cx0Bz5p45Kw9BpBmB8Cy0Bz8m45Kv9BrBkB6C?0By9i84KvgBsBjB5D00Byn1L7iBsBjB4D00B54pLujBsBkB4C?0B55j14G11FrlBrBlB2D00B55j22G12FqmBqBnB0D10x196iG52FpoBpBo!D20u58611gG61FooBqBpyD30tg3h6G72FmpBrBqwD40sv3Gg1FlqBrBsuD50sH51FksBqm2B7rD60sH42FgwBpm6B6oD70sH42F8zBnm9B5mD80i4112H54F8yBmmhB5kD90iHi6F8wBmmjB5iDg0hHi8F6wBnllB612211Dj0gHigF5wBmlnEv0hHgiF3xBllpEu0iH8kF1zBkkrEt0iH7kF1?BjjtEs0iH7kF1?BikuEr0jH5kF1B1BglvEq0iH5mE?B1BgmvEq0iH5nEzB1BgnwEp0iH5oExB1BgpvEp0i11H3pEvB1BgpvEq0mH0rEtB2B9rvEp0mH0sErB3B8suEq0m?131FytEpB4B7uuEp0mz415FwtEnB6B7usEq0m!gFxsElB8B6vqEr0m?hFxrEkB9B6voEs0nzjFxrEiBhB4xmEt0oxlFxrEhBgB4zkEu0pvnFxtE9BgB2?iEv0qtrBl1EhtE7BgB0B1gEw0rruBi2Ejm16E6Bg!B47Ex0spxB94Ekj34E8Bgyw2h4Ey0tnxB76Em973BslC3Bhww4Fg0ug23xB1158Eq11191Bnyp7B1Bjp14w6F90v751xB1339GjB59pwBln32w8F80w122B1?oG8CgrBnl?gF70B?wuG4CnnBpj?iF60B!wuG2CtjBrgB0kF50BzwuG0CygBu5B2mF40ByxtFzD36Bw3B2oF30Bxyn23FxDg1D0nF40Bwym52FnGslF50Bvym71FjGxjF60BuymFrGzhF70BtymFrG?9F80BsymFrH19F70BrymFsG?iF60BqymFuGzkF50BpymFvGymF40BpylFwGxoF30BoynFwGvpF30Bnzk12FvGvqF30Bl?hF!GvqF40BkB09G0GurF40BjB1521G0GusF40BiB23G4GwrF40BhB23G6GvrF40BgB41G6GvsF40B9HhGvsF50B8HiGusF60B7HkGuqF70B9HiGtqF80B9HiGsqF90BgHiGqqFg0BgHhGqqFh0BhH9GprFi0BiH7Gpo21Fj0BiH6GppFm0BjH4GprFl0BkG82uGpsFl0BkB02F5422oGptFl0Bk?412F0gmGpvFk0Bmy9E!ikGpvu6En0BmxhExlhGqvu8Em0BnsnEn13t5GttugEl0BnsmEn31HrruiEk0BoqmEnHxpukEj0BopmC6383Bv22HznumEi0BpnmC6nBm13I5luoEh0BqlnC5qBkIg517uqEg0Br328nC5sn4vIg334vsE90Bx6oC5ul6949Ii1B1tE80By4oC5wj7768JluE70Bz2pC3yi12o7JluE80CnBu34B1318r6JlvE80CoBrBg228r5JnuE80CpBpBo6q4JotE90CqBlBs5KhrEg0CwB223Bv4KipEh0Cy!C31KjnEi0CyyMqlEj0C!l1131MwjEk0C!21gN3hEl0D28N59Em0D28N6652Eh0D18Nn4Eg0D44Nn6E90Qu8E80QtgE70QsiE60QrkE50QqmE40QpoE30QoqE20QorE10QorE10QppE20QqnE30QrlE40QsjE50QthE60Qu9E70Qv7E80Qw5E90Qx3Eg0V80V80V80V80V80V80V80V80V80V80V80V80V80V80V80V80V80V80V80V80V80V80V80V80V80V80V80V80V80V80V80V80V80V80V80V80V80' };
let tmhGrid = null;
function tmhDecode() {
  const CONT = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef', END = '0123456789ghijklmnopqrstuvwxyz!?', { nx, ny, runs } = TMH;
  const g = new Uint8Array(nx * ny);
  let j = 0, i = 0, v = 0, n = 0;
  for (const ch of runs) {
    const d = CONT.indexOf(ch);
    if (d >= 0) { n = n * 32 + d; continue; }
    n = n * 32 + END.indexOf(ch);
    if (v) g.fill(1, j * nx + i, j * nx + i + n);
    i += n; n = 0; v ^= 1;
    if (!v && i >= nx) { j++; i = 0; }
  }
  return g;
}
// a point (lon, lat) inside the 東名阪区域
export function tomeihan(lon, lat) {
  if (lat < TMH.s) return lon >= 139 || (lat < 21 && lon > 135.5); // the Izu and Ogasawara islands, Okinotorishima (東京都)
  if (lat >= TMH.n || lon < TMH.w || lon >= TMH.e) return false;
  tmhGrid ??= tmhDecode();
  return tmhGrid[Math.floor((TMH.n - lat) / TMH.cell) * TMH.nx + Math.floor((lon - TMH.w) / TMH.cell)] === 1;
}
// docomo's 1.7 GHz in an area: its masts on the map (none there: those around it; none at all: the map's centre),
// inside the 東名阪区域 or not. keep: the band is offered (most of them inside); n, inside: the masts counted
function licence(a) {
  const d = a.cellsData, op = d.operators.findIndex((o) => o.key === 'docomo'), h = a.size / 2;
  if (op < 0) return null;
  let n = 0, inside = 0;
  for (const onMap of [true, false]) {
    d.sites.forEach((s, i) => {
      if (s[2] !== op || (onMap && (Math.abs(s[0]) > h || Math.abs(s[1]) > h))) return;
      const [lon, lat] = d.lonLat?.[i] ?? a.toLonLat(s[0], s[1]);
      n++; if (tomeihan(lon, lat)) inside++;
    });
    if (n) break;
  }
  if (!n) { n = 1; inside = tomeihan(a.lon, a.lat) ? 1 : 0; }
  return { keep: inside * 2 >= n, n, inside };
}
// the side card's note where the licence area's edge crosses the map (only the whole area's band list can follow)
function licenceNote(L) {
  if (!L || !L.inside || L.inside === L.n) return '';
  const out = L.n - L.inside;
  return L.keep
    ? ` docomo holds 1.7 GHz only in the Tokyo, Nagoya and Osaka regions: ${out} of its ${L.n} masts here stand outside them and are simulated with it all the same.`
    : ` docomo holds 1.7 GHz only in the Tokyo, Nagoya and Osaka regions: ${L.inside} of its ${L.n} masts here stand inside them, but this area's runs leave the band out.`;
}

// the About panel's section on the network and the simulation: what heights it reads (the snapshot's date is filled
// in from the cells' index: .jp-about-snap)
export function networkAbout() {
  const px = demPixel(35.0116), grid = tileGridStep(35.0116);
  return `
    <h3>The mobile network and the radio simulation</h3>
    <p>Press <b>C</b> (or <i>Mobile network</i>) for the masts of docomo, au, SoftBank and Rakuten around the view and the Kyoto model's radio simulation of their coverage: the same panel, map modes, radio paths and explainer, on one area of ${AREA.size / 1000} × ${AREA.size / 1000} km at a time with ${AREA.margin / 1000} km of data around it (smaller where the network is too dense for one run: more than ${MAX_ANTENNAS.toLocaleString('en')} antennas of one operator). The area is outlined on the ground and follows the view; the masts in the ${AREA.margin / 1000} km around it count as interferers.</p>
    <p><b>The masts</b> are rebuilt from <a href="https://opencellid.org" target="_blank" rel="noopener">OpenCelliD</a>'s measured cell centres (<span class="jp-about-snap">the snapshot in the data folder</span>; <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener">CC BY-SA 4.0</a>) with the Kyoto model's rules: their places and antenna directions are estimates. The data has no heights and no powers: those are modelled, as in Kyoto. Each operator is given the bands it is licensed for; docomo's 1.7 GHz only in the Tokyo, Nagoya and Osaka regions, the only ones its licence covers.</p>
    <p><b>The heights it uses.</b> The simulation reads the smooth elevation, never the drawn steps: GSI's DEM10B (the <a href="https://maps.gsi.go.jp/development/demtile.html" target="_blank" rel="noopener">dem_png tiles</a> at zoom 14: 256 pixels a tile, ${px.toFixed(1)} m at Kyoto's latitude); where a PNG tile is missing, the 3D tiles' own grid (DEM10B every ${grid.toFixed(1)} m there, smoothed with σ ≈ 22 m, as drawn). Buildings stand at their heights from the tiles (PLATEAU surveyed, OpenStreetMap, or estimated from the footprint), not the 1.3× drawn here, stored in ${QB} m steps up to ${Math.round(255 * QB)} m; a taller tower counts as ${Math.round(255 * QB)} m. Trees stand as crowns, placed by the Kyoto model's rules from the land cover (not mapped trees).</p>
    <p><b>An estimate.</b> The traffic model's floor area by use (homes, business, education, industry) is estimated from each footprint and its storeys; it is not surveyed.</p>`;
}
