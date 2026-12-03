// The mobile-network layer's interface, shared by the Kyoto model (src/main.js) and the atlas modes (src/japan/):
// the panel (selected sites or a whole network, bands, runs, the map modes and their legends, statistics, the
// drive test, display and data notes), the caption over the map, the numbered tags over the chosen masts, the
// mast tooltip, the radio-path drawer with its link budget, the explainer's context (src/ui/method.js), the
// colour-vision controls, and a run's per-frame work (tiles coming into view, progress). Moved verbatim out of
// src/main.js; what differs between the modes goes through the host adapter.
//
// One per page (each mode is its own page load): createNetworkUI(host) once, then setContext(…) with the area's
// simulation objects (Kyoto: once, at start; the Japan mode: again whenever the simulated area moves). Nothing is
// computed when the layer opens: runs start from the panel, on demand.
//
// Coordinates. "Sim" coordinates are the frame of the simulation context: cellsData, the CellNetwork sites
// (s.x, s.y, s.z), Coverage (map, probe, viewRect) and the traced paths, in metres, x east, z south. The scene
// frame is three.js's. Kyoto: one and the same frame (no toSim / toScene).
//
// ---------------------------------------------------------------- the host adapter: createNetworkUI(host)
// (required unless marked optional; "Kyoto:" is what src/main.js passes)
//   view            The View (src/app/view.js): camera, controls (target, getAzimuthalAngle, getPolarAngle),
//                   distance(), q.holdUntil (the render scale holds still while a run computes). Kyoto: view.
//   panel           The panel element, a <section class="sheet card">: renderNetwork fills it; its `hidden` is the
//                   panel's visibility (the layer stays on when only the panel is closed: the host may hide it, as
//                   Kyoto's closeSheets does). Kyoto: #network (index.html).
//   canvas          The element whose cursor turns to a pointer over a mast. Kyoto: #scene.
//   overlayRoot     Optional. Where the caption (#rfcap), the mast tags (#sitetags), the mast tooltip (#masttip) and
//                   the path drawer (#rfpath) are appended, in that order, when the factory runs (fixed-position
//                   elements, styled by id in src/style.css). Default document.body (Kyoto).
//   prefs           { get(key, fallback), set(key, value) }: the saved colour-vision choice ('vision', 'patterns').
//                   Kyoto: { get: readPref, set: writePref } (localStorage 'kyoto.<key>', src/ui/panel.js).
//   vision          Optional. A colour-vision key (rf/display.js VISIONS) that overrides the saved one.
//                   Kyoto: params.get('vision') (?vision=).
//   toast(html)     A short message on screen. Kyoto: toast(html).
//   closeOthers()   Optional. The network panel is about to open: close the host's other panels.
//                   Kyoto: closeSheets('#network') (place card, stamp book, departure board, followed train; syncDock).
//   syncDock()      Optional. The host's buttons and popovers follow what is open and on. Kyoto: syncDock().
//   focus(on)       Optional. The layer was switched on (true) or off (false): the host may set its other layers
//                   aside while the network is shown and bring them back after. Kyoto: "RAN only": place names,
//                   street names and the trains step aside (labels.showPlaces / showStreets, setRail(false,
//                   { save: false })) and come back as they were.
//   flyTo(x, z, { distance, polar, duration })
//                   Frame a sim point (the chosen sites' centre) from a little above. Kyoto:
//                   view.flyTo(frameShift(new Vector3(x, world.terrain.surfaceY(x, z), z), distance), opts): the
//                   camera target on the drawn ground (a camera target only, nothing is measured from it), in the
//                   part of the screen the left column leaves free.
//   pickGround(clientX, clientY) → { x, z } | null
//                   The sim point of the ground or roof under a screen point, for a click that probes a run (a roof
//                   reads that building's indoor value). Kyoto: a raycast against world.tmesh's meshes and
//                   world.city, the hit point's x and z.
//   toSim(v)        Optional. A THREE.Vector3 in the scene frame → the sim frame, in place (the view rectangle a run
//                   computes first and requests as the camera moves). Kyoto: none (the same frame).
//   toScene(v)      Optional. A THREE.Vector3 in the sim frame (the top of a mast: s.x, s.y + MAST, s.z) → the scene
//                   frame, in place (the tags over the masts). Kyoto: none.
//   project(lat, lon) → { x, z }
//                   Optional. A drive-test point's sim position (an imported log is re-projected when the context
//                   changes). Default: parseLog's x, z (src/rf/measure.js: Kyoto's toX / toZ). Kyoto: none.
//   areaName        What a whole-area run is called in the panel ("The whole map" button, "Computed: the whole map",
//                   "Compute the whole map", "Pass 1 of 2, the whole map: …"). Kyoto: 'the whole map'.
//   areaKm2()       That area in km², shown rounded ("the whole map (178 km² every 10 m)", "12.3 of 178 km²").
//                   Kyoto: () => 178.
//   ground()        Optional. → { x, z } (sim): the hill the explainer's "How the simulation uses the ground" section
//                   draws its west–east profile through (method.js drawGround reads ctx.ground, ctx.cov.terrain
//                   (heightAt, band, level), ctx.cov.demF, ctx.cov.demAt, ctx.cov.sources.terrain); without it the
//                   figure is left out. Kyoto: () => byId.get('daimonji-yama').
//   texts           Optional. { loading, loadingCaption, antennaHeights }: what the panel says while the simulation's
//                   inputs load (sim.waiting: a run waits for them; cov.loading: a run is loading them): loading in
//                   the run's progress line, loadingCaption in the caption on the map; antennaHeights under a site
//                   card's antenna height while no Coverage with its inputs can give it. Each a plain-text string (no
//                   markup: the panel escapes it) or a function returning one. loading and loadingCaption as
//                   functions are read again while loading: the progress line and the caption are rewritten at most
//                   every 250 ms, and only when the text changed (e.g. the area's build progress); nothing is
//                   rewritten for strings. A key left out keeps the panel's own text: for a Japan area's Coverage
//                   (cov.area) 'Building the simulation area: elevation, buildings and trees', 'Building the
//                   simulation area', 'height once the area is built'; else Kyoto's. Kyoto: none ('Loading the 5 m
//                   terrain and surveyed buildings', 'Loading the survey data', 'height with the survey data').
//   explain()       Optional. → { name, groundName, area? }: merged into the explainer's context as ctx.place (with
//                   areaName), which switches src/ui/method.js from the Kyoto model's texts to the area's. name: what
//                   the simulated area is, a noun phrase as it reads mid-sentence ("the 16 × 16 km area around Kyoto
//                   Station"); groundName: what ground()'s west–east profile runs through ("Daimonji-yama", "the
//                   area's centre"); area: optional, the RfArea (src/japan/rf/area.js) while no context carries its
//                   Coverage yet (before the build: its size, margin and cells are then still told). The rest comes
//                   from the context (cov.area, cov.area.stats, cov.sources, …). Kyoto: none.
//   opBands(key)    Optional. → [band key] | undefined: the bands an operator (its key, network.ops[i].key) holds
//                   where the context is (e.g. a band licensed only in some regions), for the band chips, the band
//                   choice and "all bands": OP_BANDS[key] (src/rf/engine.js) kept to these keys, in its order;
//                   undefined (or no key of OP_BANDS[key]): all of OP_BANDS[key]. Kyoto: none.
//   context         Optional. The first context, taken in by the factory (the same as calling setContext with it).
//
// ---------------------------------------------------------------- the context: setContext(ctx, { prefetch })
//   ctx = { cellsData, network, cov, multi, rflink, drive }: the area's cell data (public/data/cells.json's shape,
//   scripts/fetch-cells.mjs) and the objects the host built on it: CellNetwork (src/world/cells.js), Coverage
//   (src/rf/engine.js), MultiBand (src/rf/multiband.js, on that Coverage), RfLink (src/world/rflink.js), DriveLayer
//   (src/world/drive.js). network, drive, rflink, cov and multi come together (cov may stand alone without
//   network only if never shown); all null: no data there, the layer is unavailable.
//   A Coverage of the Japan mode (cov.area: its RfArea) is told apart by that: the traffic note says the floor area
//   is an estimate (cov.use.estimate), the data notes count the area with its margin and all of Japan
//   (cellsData.cellsJapan, cellsOnMasts, window: the snapshot's report window), a drive test is read anywhere in
//   Japan (lon 122–154°, lat 20–46°; the Kyoto model: parseLog's default box) and placed with host.project, and an
//   operator with no mast in the area gets a note instead of the run buttons.
//   The first call only takes them in (and applies the theme and the colour vision to them). A later call first
//   stops the old objects' runs, lets go of the selection, the spot, the path, the beams and the explainer, and
//   hides the old layer; then takes the new objects in with the old operator and 5G filters, re-projects
//   (host.project) and re-matches an imported drive test, shows the new layer if the old one was shown (the panel
//   stays as it was, open or closed), and re-renders. The panel's settings (scope, bands, combine, mode, buildings,
//   load, hour, 5G filter) and the colour vision are kept. The host disposes of the old objects afterwards (scene
//   removal, GPU memory). With the layer on, the new Coverage's inputs are prefetched (cov.load(), as when the
//   layer opens) unless { prefetch: false }: then a run loads them when it starts, or the host calls prefetch().
//
// ---------------------------------------------------------------- the returned object
//   sim, sel            The panel's state (the same objects for the page's life): sim (scope, band, bands, combine,
//                       mode, bel, load, hour, only5g, area, waiting, error, probe, path, pathView, log, logError,
//                       fit, fitFor, reprobe, reveal, opened), sel { sites: [site], off: Set(global sector index) }.
//   network, cov, multi, rflink, drive, cellsData      Getters: the current context's objects (null without one).
//   visible             Getter: the layer is on (network.visible).
//   panel, pathEl, capEl, tagsEl, mastTip               The elements: the panel and the overlays.
//   setContext(ctx, { prefetch = true })   See above.
//   setNetwork(on)      The layer on (masts, panel; nothing computed) or off (selection, runs, path cleared).
//   runSim({ fly })     Simulate what the panel shows (the chosen sites or the operator's network, its bands).
//   renderNetwork(), renderCaption(), renderTags()      Redraw the panel, the caption, the tags.
//   selectSite(site|null), pickSite(site, add), setSelection(sites, focus), setScope('sites'|'network')
//   probeAt(x, z)       The signal at a sim point of the run on screen; its path traced and drawn (the drawer opens).
//   closePath()         Close the path drawer (and the 3D path).
//   explain(section)    Open the explainer at a section id (e.g. 'ground', 'spot'), with the run and the path.
//   setTheme(night)     Night or day colours for the masts (the host's theme switch).
//   visionControls(), bindVision(root, rerender)        The colour-vision controls (HTML) and their handlers, for a
//                       host's settings popover (the panel's Display section has them too).
//   pointerMove(e), pointerLeave()                      The canvas's pointer: the mast under it, its tooltip.
//   click(e) → boolean  A click (not a drag) on the canvas: a mast selects it (Shift/Ctrl/⌘ add or remove); else,
//                       with a finished run on the map, the ground under it is probed. true: the network took it.
//   update(now)         Once a frame, after the camera moved and before the labels and the draw: the markers, a run's
//                       steps and the tiles that come into view, progress in the panel and caption, the tags.
//   shown(), clearCoverage(), viewRect(margin)          The run on screen (or null); clear it; the sim rectangle in view.
//   prefetch()          Start loading the current Coverage's inputs (cov.load()) in the background, if not started
//                       (or started and cancelled by a Japan area: area.state back to 'cells').
//
// Elements and classes: the panel's markup and the overlays use src/style.css (.sheet, .sh-head, .sh-scroll, .nw-*,
// #rfcap, #rfpath, #sitetags, #masttip); body.net-on (the layer is on: Kyoto shows the OpenCelliD credit with it)
// and body.net-focus are toggled with the layer.

import * as THREE from 'three';
import { OP_SHAPES, MAST } from '../world/cells.js';
import { BANDS as RF_BANDS, OP_BANDS, CALIBRATION, UPLINK } from '../rf/engine.js';
import { MODES as SIM_MODES, MODE_GROUPS, setSimMode, SIM, VISIONS, VISION, setVision, probeValues, bandCountScale } from '../rf/display.js';
import { BAND_ORDER } from '../rf/multiband.js';
import { tracePath, bestOfOperator } from '../rf/path.js';
import { cqiOf } from '../rf/physics.js';
import { profileChart, waterfall } from '../ui/charts.js';
import { openMethod, closeMethod } from '../ui/method.js';
import { parseLog, matchLog, compare } from '../rf/measure.js';
import { TRAFFIC } from '../rf/traffic.js';
import { esc } from '../ui/ruby.js';
import { ICON } from '../ui/icons.js';

// the host (see above), the context's objects, and the elements
let host = null, view = null, panelEl = null;
let cellsData = null, network = null, cov = null, multi = null, rflink = null, drive = null;
let capEl = null, tagsEl = null, mastTip = null, pathEl = null;
let night = false; // the host's theme
let contexts = 0; // setContext calls so far
// what the panel says while the inputs load: the host's texts (host.texts, a string or a function each), else the
// Japan mode's for an area's Coverage (cov.area), else Kyoto's
const TEXTS = { loading: 'Loading the 5 m terrain and surveyed buildings', loadingCaption: 'Loading the survey data', antennaHeights: 'height with the survey data' };
const AREA_TEXTS = { loading: 'Building the simulation area: elevation, buildings and trees', loadingCaption: 'Building the simulation area', antennaHeights: 'height once the area is built' };
function text(k) { const v = host.texts?.[k]; return String((typeof v === 'function' ? v() : v) ?? (cov?.area ? AREA_TEXTS : TEXTS)[k]); }
const liveTexts = () => typeof host.texts?.loading === 'function' || typeof host.texts?.loadingCaption === 'function';
// the Japan mode's area (src/japan/rf/area.js) behind the context's Coverage; null in the Kyoto model
const areaOf = () => cov?.area || null;
const JAPAN_BOX = [122, 20, 154, 46]; // [w, s, e, n]: a drive test's plausible fixes in the Japan mode

// colour vision: palettes for the network layers (rf/display.js VISIONS), and outlines + hatching so that colour
// never carries a class alone. patternsPref null = automatic (on with every palette but the standard one).
let vision = 'standard';
let patternsPref = null;
function applyVision() {
  setVision(vision, patternsPref);
  network?.redraw();
  drive?.recolor();
  if (network?.visible) showBeams();
}
function visionControls() {
  const note = VISIONS[VISION.key].note;
  return `<div class="set-row set-stack"><div class="set-label">Colour vision</div>
      <div class="seg seg-grid">${Object.entries(VISIONS).map(([k, o]) => `<button data-vision="${k}" class="${VISION.key === k ? 'on' : ''}" aria-pressed="${VISION.key === k}">${o.label}</button>`).join('')}</div>
      ${note ? `<div class="set-note">${note}</div>` : ''}</div>
    <button class="set-row" data-set="patterns" role="switch" aria-checked="${VISION.patterns}"><span class="set-label">Outlines and hatching</span><span class="switch" aria-checked="${VISION.patterns}"></span></button>`;
}
function bindVision(root, rerender) {
  root.querySelectorAll('[data-vision]').forEach((b) => (b.onclick = () => {
    vision = b.dataset.vision; patternsPref = null;
    host.prefs.set('vision', vision); host.prefs.set('patterns', null);
    applyVision(); rerender();
  }));
  root.querySelector('[data-set=patterns]').onclick = () => { patternsPref = !VISION.patterns; host.prefs.set('patterns', patternsPref); applyVision(); rerender(); };
}
// a legend swatch; the worst class is hatched when patterns are on, as on the map (light ink on a dark fill)
const darkFill = (h) => { const c = new THREE.Color(h); return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b < 0.18; }; // linear RGB, as in the shader
const hatchCls = (c, i) => (i === 5 && VISION.patterns ? (darkFill(c) ? 'hatch hatch-light' : 'hatch') : '');
const swatch = (c, i) => `<i class="${hatchCls(c, i)}" style="background-color:${c}"></i>`;
// scope: the chosen sites alone ('sites') or an operator's whole network ('network'); bands: the bands chosen
// (several are combined; band: the first); area: 'all' once the whole map was asked for. load: share busy in
// every cell, or 'time' (traffic model at `hour`); log: an imported drive test, fit: its comparison with the run
const sim = { scope: 'sites', band: null, bands: [], combine: false, mode: 1, bel: 'low', load: 0.5, hour: 22, only5g: true, area: null, waiting: false, error: null, probe: null, path: null, pathView: null, log: null, logError: null, fit: null, fitFor: null, opened: false };
// the chosen sites (all of one operator; network.selected is the one whose card is open) and the sectors left out
// of the run (global sector indices)
const sel = { sites: [], off: new Set() };
const fmtYM = (v) => `${Math.floor(v / 100)}-${String(v % 100).padStart(2, '0')}`;
const num = (v, d = 0) => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`; // with a real minus sign
const nOf = (n, one, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
const opShort = (i) => network.ops[i].name.replace(' (KDDI)', '').replace('NTT ', '');
const bandName = (k) => RF_BANDS[k].label.replace(' 5G', '');
const bandsText = (ks) => (ks.length > 3 ? `${ks.length} bands` : ks.map(bandName).join(' + '));
const bandColor = (k) => VISIONS[VISION.key].band[BAND_ORDER.indexOf(k)];
// the network on its own: the host may set its other layers aside while it is shown (Kyoto: "RAN only")
function setNetwork(on) {
  if (!network) return;
  network.setVisible(on);
  drive.setVisible(on);
  document.body.classList.toggle('net-on', on);
  document.body.classList.toggle('net-focus', on);
  host.focus?.(on);
  if (on) {
    sim.opened = true;
    network.setDim(sim.scope === 'sites');
    prefetch();
    host.closeOthers?.(); renderNetwork(); panelEl.hidden = false;
  } else { panelEl.hidden = true; setSelection([]); clearCoverage(); rflink?.clear(); closeMethod(); }
  renderCaption(); renderTags();
  host.syncDock?.();
}
// the survey data (5 m terrain, surveyed buildings) loads in the background: the antennas' heights and tilts
// for the site card and its beams, and no wait on the first run
// (also the host's, returned: a host that swapped contexts with { prefetch: false } starts it when it wants). A Japan
// area's build cancelled by its host (area.cancel(): the area back to 'cells') can be prefetched again
function prefetch() {
  const c = cov;
  if (c?.supported && !c.surface && !c.prefetch) {
    const p = c.prefetch = c.load().then(() => { c.prefetched = true; if (c === cov) { showBeams(); renderNetwork(); } }, () => {
      if (c.prefetch === p && (c.area?.state === 'cells' || c.area?.state === 'idle')) { c.prefetch = null; c.prefetched = false; } else c.prefetched = true;
    });
  }
}
// the operator the panel works on: the chosen sites' in the sites scope, else the operator filter
function ctxOp() { return sim.scope === 'sites' ? sel.sites[0]?.op ?? -1 : network.filter.op; }
// the operator's bands { key: label }: the licence table OP_BANDS, kept to the host's list where it gives one
// (host.opBands, e.g. by region; in OP_BANDS's order)
function opBands(op) {
  if (op < 0) return null;
  const key = network.ops[op].key, all = OP_BANDS[key], ks = host.opBands?.(key);
  if (!Array.isArray(ks) || !all) return all;
  const B = Object.fromEntries(Object.entries(all).filter(([k]) => ks.includes(k)));
  return Object.keys(B).length ? B : all;
}
// the Japan mode: an operator with no mast in the area's data has nothing to simulate (whole islands have none)
const noMasts = (op) => !!areaOf() && op >= 0 && !network.sites.some((s) => s.op === op);
// 5G bands have nothing to simulate at the chosen sites when no 5G was seen there (and the filter is on)
const no5g = () => sim.scope === 'sites' && sim.only5g && sel.sites.length && !sel.sites.some((s) => s.g5);
// the chosen bands, kept to the operator's licences: one, or several when combining
function syncBands(op) {
  const B = opBands(op);
  if (!B) return;
  const ok = (k) => B[k] && !(RF_BANDS[k].nr && no5g());
  sim.bands = sim.bands.filter(ok);
  if (!sim.bands.length) sim.bands = ['b1' in B ? 'b1' : Object.keys(B).find(ok) || Object.keys(B)[0]];
  if (!sim.combine) sim.bands = sim.bands.slice(0, 1);
  sim.bands.sort((a, b) => BAND_ORDER.indexOf(a) - BAND_ORDER.indexOf(b));
  sim.band = sim.bands[0];
}
// what the map shows: one run, or several bands combined; null: no coverage
function shown() {
  if (!cov) return null;
  if (multi.active) return { multi: true, state: multi.state, summary: multi.summary, alone: multi.alone, op: multi.opts.op, bands: multi.bands, error: multi.error };
  if (cov.state === 'error') return { state: 'error', error: cov.error };
  if (!cov.params || cov.state === 'idle') return null;
  return { multi: false, state: cov.loading ? 'running' : cov.state, summary: cov.summary, alone: cov.params.site !== null, op: cov.params.op, bands: [cov.params.band] };
}
const progress = () => (multi?.active ? multi.progress() : cov.progress());
function clearCoverage() { multi?.stop(); cov?.clear(); sim.probe = null; sim.path = null; sim.area = null; sim.waiting = false; closePath(); }
// a mode can be shown: combined bands only the modes that read the signal alone; the sites alone only those that
// need no other cells; the load only with the traffic model
function modeOk(k, r = shown()) {
  const M = SIM_MODES[k];
  if (!r?.summary) return k === 1;
  if (M.multi === 'only') return !!r.multi;
  if (r.multi) return !!M.multi;
  if (r.alone) return !!M.site;
  return !M.traffic || !!cov.loads;
}
function applyMode() {
  const r = shown();
  if (r?.summary && !modeOk(sim.mode, r)) sim.mode = 1;
  if (r?.multi) bandCountScale(r.bands.length);
  setSimMode(sim.mode);
}
// simulate what the panel shows: the chosen sites or the operator's network, on the chosen bands
function runSim({ fly = false } = {}) {
  if (!cov?.supported) return;
  const alone = sim.scope === 'sites', op = ctxOp();
  if (op < 0 || (alone && !sel.sites.length) || noMasts(op)) { clearCoverage(); renderNetwork(); renderCaption(); return; }
  if (fly) flyToSelection();
  // the survey data is still loading in the background: start when it is in
  if (!cov.surface && cov.prefetch && !cov.prefetched) {
    const c = cov;
    if (!sim.waiting) c.prefetch.then(() => { if (sim.waiting && c === cov) { sim.waiting = false; runSim(); } });
    sim.waiting = true;
    renderNetwork(); renderCaption();
    return;
  }
  sim.waiting = false;
  syncBands(op);
  sim.error = null; sim.probe = null; sim.path = null; sim.fit = null; sim.fitFor = null;
  closePath();
  const ids = sel.sites.map((s) => s.i);
  const cells = alone && sel.off.size ? sel.sites.flatMap((s) => s.secs.map((t) => t.i)).filter((g) => !sel.off.has(g)) : null;
  const opts = {
    op, bel: sim.bel, only5g: sim.only5g, load: alone ? 0 : sim.combine && sim.load === 'time' ? 0.5 : sim.load, hour: sim.hour,
    site: alone ? ids[0] : null, sites: alone ? ids : null, cells, view: viewRect(), area: !alone && sim.area === 'all' ? 'all' : null,
  };
  sim.area = null; // the whole map is asked for one run at a time
  try {
    if (sim.bands.length > 1) multi.start(opts, sim.bands);
    else { multi.stop(false); cov.start({ ...opts, band: sim.bands[0] }); }
    network.setCoverage(false);
    applyMode();
  } catch (e) { sim.error = e.message; }
  showBeams();
  renderNetwork(); renderCaption();
}
// the part of the map under the camera (a sim rectangle with a margin): computed first, more as the camera moves
const _ray = new THREE.Raycaster(), _ndc = new THREE.Vector2(), _ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), _hit = new THREE.Vector3(), _pt = new THREE.Vector3();
function viewRect(margin = 300) {
  const t = view.controls.target, reach = Math.max(2500, 2.5 * view.distance());
  _ground.constant = -t.y;
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  // a ground point of the scene, taken into the rectangle in the sim frame (Kyoto: the same frame)
  const add = (x, z) => {
    if (host.toSim) { host.toSim(_pt.set(x, t.y, z)); x = _pt.x; z = _pt.z; }
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
  };
  for (const nx of [-1, -0.5, 0, 0.5, 1]) for (const ny of [-1, -0.5, 0, 0.5, 1]) {
    _ray.setFromCamera(_ndc.set(nx, ny), view.camera);
    if (!_ray.ray.intersectPlane(_ground, _hit)) continue; // above the horizon
    let dx = _hit.x - t.x, dz = _hit.z - t.z;
    const d = Math.hypot(dx, dz);
    if (d > reach) { dx *= reach / d; dz *= reach / d; }
    add(t.x + dx, t.z + dz);
  }
  if (!Number.isFinite(x0)) { add(t.x - reach, t.z - reach); add(t.x + reach, t.z + reach); add(t.x - reach, t.z + reach); add(t.x + reach, t.z - reach); }
  let cx = t.x, cz = t.z;
  if (host.toSim) { host.toSim(_pt.set(t.x, t.y, t.z)); cx = _pt.x; cz = _pt.z; }
  return { x0: x0 - margin, z0: z0 - margin, x1: x1 + margin, z1: z1 + margin, cx, cz };
}
// the chosen sites in view, from a little above
function flyToSelection() {
  if (!sel.sites.length) return;
  const cx = sel.sites.reduce((a, s) => a + s.x, 0) / sel.sites.length, cz = sel.sites.reduce((a, s) => a + s.z, 0) / sel.sites.length;
  const spread = Math.max(0, ...sel.sites.map((s) => Math.hypot(s.x - cx, s.z - cz)));
  const dist = Math.min(9000, 4200 + spread * 1.8);
  host.flyTo(cx, cz, { distance: dist, polar: 0.75, duration: 1.2 });
}
// re-run with the panel's settings when one changes, once coverage is on the map (cheap: the sites' reach or the
// view, and runs seen before come back from the cache)
function rerun() { if (shown() || sim.waiting) runSim(); else renderNetwork(); }
const HOURS = [[3, 'Small hours'], [8, 'Morning rush'], [12, 'Lunch'], [18, 'Evening'], [22, 'Late evening, the daily peak']];
const hh = (h) => `${h}:00`;
const deg = (rad) => Math.round((rad * 180) / Math.PI + 360) % 360;
// the run on screen was made with the panel's current settings (apart from the load)
const sameRun = (f) => cov.params && cov.params.site === null && cov.params.op === f.op && cov.params.band === sim.band && cov.params.bel === sim.bel && cov.params.only5g === sim.only5g;
function simProgressText() {
  if (sim.waiting || cov.loading) return text('loading');
  const r = shown();
  if (!r) return '';
  const pc = `${Math.round(progress() * 100)}%`;
  if (r.multi) return `Band ${Math.min(multi.i + 1, multi.bands.length)} of ${multi.bands.length}, ${bandName(multi.band)}: ${pc}`;
  const n = nOf(cov.secs?.length ?? 0, 'antenna');
  if (r.alone) return `${nOf(cov.params.sites?.length ?? 1, 'site')} alone, ${n}: ${pc}`;
  if (cov.params.load === 'time') return cov.pass === 1 ? `Pass 1 of 2, ${host.areaName}: who serves where, ${pc}` : `Pass 2 of 2: interference at ${hh(cov.params.hour)}, ${pc}`;
  return `${opShort(cov.params.op)}, ${n}, ${cov.coverageArea().all ? host.areaName : 'the view'}: ${pc}`;
}
// the whole area (host.areaName, Kyoto: "the whole map"): capitalised, and its size in km²
const areaCap = () => host.areaName.charAt(0).toUpperCase() + host.areaName.slice(1);
const areaKm2 = () => Math.round(host.areaKm2()).toLocaleString('en');
// on the map: which operator, sites and bands the coverage shows, and whether it is still computing (capEl)
function renderCaption() {
  const r = network?.visible ? shown() : null;
  const on = r && (r.state === 'running' || r.state === 'done') && !cov.loading;
  capEl.hidden = !on && !sim.waiting;
  if (capEl.hidden) return;
  if (sim.waiting) { capEl.innerHTML = `<em>${esc(text('loadingCaption'))}</em>`; return; }
  const o = network.stats()[r.op], n = r.multi ? multi.opts.sites?.length ?? 1 : cov.params.sites?.length ?? 1;
  const running = r.state === 'running';
  capEl.innerHTML = `<span class="nw-shape" style="color:${o.color}">${OP_SHAPES[r.op]}</span><b>${esc(opShort(r.op))}</b><span>${r.alone ? nOf(n, 'site') : 'whole network'}</span><span>${esc(bandsText(r.bands))}</span><span>${esc(SIM_MODES[sim.mode].label)}</span>${running ? `<em>computing ${Math.round(progress() * 100)}%</em>` : ''}`;
}
// what a mode's legend should add: the assumptions behind the numbers
function modeNote(mode) {
  const r = shown(), b = RF_BANDS[cov.params.band], p = cov.params, alone = r.alone;
  const load = alone ? 'no other cells (the sites alone)' : p.load === 'time' ? `each antenna's own load at ${hh(p.hour)}` : `${Math.round(p.load * 100)}% load`;
  const sg = cov.sigma;
  if (r.multi && mode === 1) return `The strongest of the ${r.bands.length} bands at each spot (bands do not interfere with each other). ${alone ? 'Only the chosen sites transmit: every shadow behind a hill or building shows.' : 'Indoors means the ground floor.'}`;
  switch (SIM_MODES[mode].key) {
    case 'rsrp': return `Received power of the best cell's reference signal, per 15 kHz resource element. ${alone ? 'Only the chosen sites transmit: every shadow behind a hill or building shows.' : 'Indoors means the ground floor.'}`;
    case 'sinr': return alone ? 'Signal to noise, plus the chosen sites\' other antennas: no other cells transmit.' : `Best server against all other cells at ${load}, plus noise.`;
    case 'rsrq': return `RSRP over the total power in a resource block (RSSI) on the reference-signal symbols: the serving cell, every other cell's reference signals and its data at ${load}, and noise. UE reporting range −19.5 to −3 dB.`;
    case 'modulation': return 'The highest modulation the SINR supports at 10% block errors (CQI table 1: QPSK from −6.7 dB, 16QAM from 5.9 dB, 64QAM from 11.7 dB; 256QAM from ~22.7 dB, where its lowest rate matches 64QAM\'s highest).';
    case 'overlap': return `How many other cells arrive within 6 dB of the best: where several do, phones hand over back and forth and interfere ("pilot pollution", from four).`;
    case 'distance': return `How far the serving mast is. Cells serving from several kilometres away overshoot: their signal travels past nearer sites${alone ? '' : ', and it is where tilts are adjusted'}.`;
    case 'speed': return `One user's share of the carrier (1 − the serving antenna's load), from the SINR: 0.75 × Shannon up to 256QAM, ${b.nr ? '4' : '2'} MIMO layers above 12 dB${b.tdd ? '; on this TDD band the downlink has 74% of the time' : ''}.`;
    case 'reliability': return `Chance of at least −110 dBm at a random spot, from the best or the second cell. Shadowing and model error σ ${sg.out.toFixed(1)} dB outdoors, ${sg.in.toFixed(1)} dB indoors${sg.measured ? ' (σ from your drive test)' : ''}; correlation 0.5 between masts.`;
    case 'uplink': return `The phone at ${UPLINK.ue} dBm (power class 3); base-station noise figure ${UPLINK.nf} dB + ${(SIM.uSimUl.value.z - UPLINK.nf).toFixed(1)} dB interference rise at ${load}${b.tdd ? '; uplink 23% of the time on this TDD band' : ''}.`;
    case 'load': return `Share of the serving antenna's radio resources in use at ${hh(p.hour)}: traffic of the people in the buildings it serves (${cov.use?.estimate ? 'floor area by use estimated from footprints and heights' : 'PLATEAU floor area by use'}, weekday profiles), per unit of spectral efficiency. Relative: a typical antenna is ${Math.round(TRAFFIC.peak * 100)}% busy at its busiest hour.`;
    case 'cause': return 'For the best cell: line of sight when the losses beyond free space stay under 6 dB; otherwise the largest of the terrain diffraction, the buildings\' excess and the foliage loss. Click a spot to see its path.';
    case 'topband': return 'The highest-frequency band that still delivers −110 dBm or better. Low bands carry farthest; the high bands, with more bandwidth, reach only near the masts: each colour change is where the next band up runs out.';
    case 'nbands': return `How many of the ${r.bands.length} bands deliver −110 dBm or better here: where several do, a phone can aggregate them (carrier aggregation) or move to the least busy.`;
    default: return '';
  }
}
function driveSection(done) {
  const L = sim.log, F = sim.fit;
  const cal = done && CALIBRATION.get(`${cov.params.op}:${cov.params.band}`);
  let body = '';
  if (L) {
    const cols = Object.keys(L.columns).join(', ');
    body += `<p class="nw-fine"><b>${esc(L.name)}</b>: ${L.rows.length.toLocaleString('en')} points${L.skipped ? ` (${L.skipped.toLocaleString('en')} ${L.skipped === 1 ? 'row' : 'rows'} without a position or RSRP skipped)` : ''}; ${L.matched.toLocaleString('en')} with a cell ID found among the reconstructed antennas. Columns read: ${esc(cols)}.</p>`;
    if (shown()?.multi) body += '<p class="nw-fine">The comparison runs on one band at a time: switch to <i>One band</i>.</p>';
    if (done && F?.error) body += `<p class="nw-hint">${esc(F.error)}</p>`;
    else if (done && F) {
      const sgn = (v, d = 1) => (Math.abs(v) < 0.5 * 10 ** -d ? (0).toFixed(d) : `${v > 0 ? '+' : '−'}${Math.abs(v).toFixed(d)}`);
      const mast = F.serverSame !== null ? ` The simulated serving mast is the measured one at ${Math.round(F.serverSame * 100)}% of ${F.serverKnown.toLocaleString('en')} points with a known cell.` : '';
      body += F.corrected
        ? `<div class="nw-probe">${F.n.toLocaleString('en')} points. With the correction: measured − simulated <b>${sgn(F.biasNow)} dB</b> on average, RMS error ${F.rmseNow.toFixed(1)} dB (${F.rmseCv.toFixed(1)} dB cross-validated). Without it: ${sgn(F.bias)} dB, RMS ${F.rmseBefore.toFixed(1)} dB.${mast}</div>`
        : `<div class="nw-probe">${F.n.toLocaleString('en')} points: measured − simulated <b>${sgn(F.bias)} dB</b> on average, RMS error ${F.rmseBefore.toFixed(1)} dB. With a fitted correction (${sgn(F.a)} dB${F.b ? ` ${sgn(F.b)} dB per decade of distance` : ''}): ${F.rmseAfter.toFixed(1)} dB, ${F.rmseCv.toFixed(1)} dB cross-validated.${mast}</div>`;
    }
    body += `<div class="nw-run-row">${done && F && !F.error && !cal ? '<button class="btn primary nw-cal-apply">Apply the correction</button>' : ''}${cal ? '<button class="btn nw-cal-remove">Remove the correction</button>' : ''}<button class="btn nw-log-remove">Remove the log</button></div>`;
    if (cal) body += `<p class="nw-fine">This band is corrected by ${cal.a >= 0 ? '+' : '−'}${Math.abs(cal.a).toFixed(1)} dB${cal.b ? ` and ${num(cal.b, 1)} dB per decade of distance` : ''} (from ${cal.n.toLocaleString('en')} points); the reliability map uses the cross-validated error, ${cal.rmse.toFixed(1)} dB, as its σ.</p>`;
  } else {
    body += `<p class="nw-fine">A CSV log from a phone app (NetMonster, G-NetTrack, Network Cell Info, CellMapper…) with latitude, longitude and RSRP, ideally the cell ID and channel (EARFCN). Its points appear on the map in the signal colours; after a run they are compared with it, and a fitted correction can calibrate this operator and band.</p>
      <div class="nw-run-row"><label class="btn nw-import">Import a log<input type="file" accept=".csv,.txt,.tsv" hidden></label></div>`;
  }
  if (sim.logError) body += `<p class="nw-hint">${esc(sim.logError)}</p>`;
  return body;
}
// the legend of the mode on screen
function legendHtml(m, done) {
  const r = shown(), alone = done && r.alone;
  const how = (sec) => (done ? ` <button class="nw-link nw-how" data-sec="${sec}">How it is computed</button>` : '');
  if (m.key === 'topband') {
    const none = alone ? '' : `<span>${swatch(VISIONS[VISION.key].signal[5], 5)}None</span>`;
    return `<div class="nw-legend"><div class="nw-legend-t">${m.label} <small>(${m.unit})</small></div><div class="nw-ramp nw-ramp-band">${r.bands.map((k) => `<span>${swatch(bandColor(k), 0)}${esc(bandName(k))}</span>`).join('')}${none}</div><p class="nw-fine">${modeNote(13)}</p></div>`;
  }
  if (m.causes) {
    const C = VISIONS[VISION.key].cause;
    return `<div class="nw-legend"><div class="nw-legend-t">${m.label}</div><div class="nw-ramp nw-ramp-cause">${m.causes.map((n, i) => `<span>${swatch(C[i], 0)}${n}</span>`).join('')}<span>${swatch(VISIONS[VISION.key].signal[5], 5)}No service</span></div>${done ? `<p class="nw-fine">${modeNote(12)}${how('city')}</p>` : ''}</div>`;
  }
  if (!m.colors) return `<div class="nw-legend"><div class="nw-legend-t">${alone ? 'Each colour is one antenna of the chosen sites, as in the sector table; darker lines are where the serving antenna changes.' : 'Each colour is one sector; darker lines are the borders between cells (where phones hand over).'}</div><div class="nw-ramp nw-ramp-one"><span>${swatch(VISIONS[VISION.key].signal[5], 5)}No service (below −120 dBm)</span></div></div>`;
  const sec = MODE_SECTION[m.key] === 'spot' && !sim.path ? 'overview' : MODE_SECTION[m.key];
  const cls = (m.classes || [0, 1, 2, 3, 4, 5]).filter((i) => !(alone && i === 5));
  return `<div class="nw-legend"><div class="nw-legend-t">${m.label}${m.unit ? ` <small>(${m.unit})</small>` : ''}</div><div class="nw-ramp" style="grid-template-columns:repeat(${cls.length},1fr)">${cls.map((i) => `<span>${swatch(m.colors[i], i)}${m.names[i]}<small>${m.ranges ? '' : i < 5 ? `≥ ${num(m.edges[i])}` : `< ${num(m.edges[4])}`}</small></span>`).join('')}</div>${done ? `<p class="nw-fine">${modeNote(+Object.keys(SIM_MODES).find((k) => SIM_MODES[k] === m))}${sec ? how(sec) : ''}</p>` : ''}</div>`;
}

// ---- the sites: selection, sector colours, the beams in 3D and the tags over the masts
// sector colour: as the "Cells" map paints it (by the antenna's place in the run), so the panel, the beams and the
// map agree; before a run, the place it will have
const secColorAt = (id) => VISIONS[VISION.key].server[(id * 7 + Math.floor(id / 8)) % 8];
function secColor(g) {
  const r = shown(), list = r?.summary || r?.state === 'running' ? (r.multi ? multi.comp?.secs : cov.secs) : null;
  let id = list ? list.findIndex((t) => t.global === g) : -1;
  if (id < 0) {
    const order = [...sel.sites].sort((a, b) => a.i - b.i).flatMap((s) => s.secs.map((t) => t.i)).filter((x) => !sel.off.has(x));
    id = order.indexOf(g);
    if (id < 0) { const s = network.sites[network.sectors[g].site]; id = s.secs.findIndex((t) => t.i === g); }
  }
  return secColorAt(Math.max(0, id));
}
// a sector's short name: S1, S2 … within its site; with several sites, the site's number first (2·S1)
function secName(g) {
  const s = network.sites[network.sectors[g].site], k = s.secs.findIndex((t) => t.i === g), n = sel.sites.indexOf(s);
  return `${sel.sites.length > 1 && n >= 0 ? `${n + 1}·` : ''}S${k + 1}`;
}
// a site's modelled antennas (height, tilt, beam) on the panel's band, once the survey data is loaded
function siteAntennas(s) {
  if (!cov?.surface) return null;
  const band = sim.band || 'b1';
  if (!multi.active && cov.secs?.length && cov.params?.op === s.op && cov.params.band === band) {
    const own = cov.secs.filter((t) => t.site === s.i);
    if (own.length >= s.nsec) return own;
  }
  try { return cov.sectors(s.op, band, { only5g: false, site: s.i }); } catch { return null; }
}
function showBeams() {
  if (!rflink) return;
  const ants = sel.sites.flatMap((s) => siteAntennas(s) || []);
  if (!ants.length) { rflink.clearGroup(rflink.beams); return; }
  rflink.showSite(ants, (t) => secColor(t.global), (t) => sel.off.has(t.global));
}
// sites: the selection (one operator); focus: the site whose card is open
function setSelection(sites, focus = sites[sites.length - 1] ?? null) {
  sel.sites = sites;
  const keep = new Set(sites.flatMap((s) => s.secs.map((t) => t.i)));
  for (const g of [...sel.off]) if (!keep.has(g)) sel.off.delete(g);
  network?.setSelection(sites, focus);
  showBeams();
  renderTags();
}
function selectSite(s) { setSelection(s ? [s] : []); } // one site (scripts and the readout's "other operators")
// a click on a mast: select it, or with Shift (Ctrl, ⌘) add it to the selection or take it out
function pickSite(s, add = false) {
  const same = sel.sites.length && sel.sites[0].op === s.op;
  if (add && same) {
    if (sel.sites.includes(s)) { const rest = sel.sites.filter((x) => x !== s); setSelection(rest, network.selected === s ? rest[rest.length - 1] ?? null : network.selected); }
    else setSelection([...sel.sites, s], s);
  } else {
    if (add && sel.sites.length) host.toast(`One operator at a time: the selection starts again with this ${esc(opShort(s.op))} site.`);
    setSelection([s], s);
  }
  if (panelEl.hidden) { host.closeOthers?.(); panelEl.hidden = false; }
  // the sites' coverage follows the selection once it is on the map
  if (sim.scope === 'sites' && (shown() || sim.waiting)) runSim();
  else renderNetwork();
}
// the tags over the chosen masts: their number, and the focused one's name (tagsEl)
function renderTags() {
  const on = network?.visible && sel.sites.length;
  tagsEl.hidden = !on;
  if (!on) { tagsEl.innerHTML = ''; return; }
  const st = network.stats();
  tagsEl.innerHTML = sel.sites.map((s, n) => `<div class="st-tag${s === network.selected ? ' focus' : ''}"><div class="st-in"><b>${n + 1}</b>${s === network.selected ? `<span class="nw-shape" style="color:${st[s.op].color}">${OP_SHAPES[s.op]}</span><span>Site ${s.label}</span>` : ''}</div></div>`).join('');
  placeTags();
}
const _tag = new THREE.Vector3();
function placeTags() {
  if (tagsEl.hidden) return;
  const W = window.innerWidth, H = window.innerHeight;
  sel.sites.forEach((s, n) => {
    const e = tagsEl.children[n];
    if (!e) return;
    _tag.set(s.x, s.y + MAST, s.z);
    host.toScene?.(_tag);
    _tag.project(view.camera);
    const off = _tag.z > 1 || Math.abs(_tag.x) > 1.05 || Math.abs(_tag.y) > 1.05;
    e.style.visibility = off ? 'hidden' : '';
    if (!off) e.style.transform = `translate3d(${((_tag.x * 0.5 + 0.5) * W).toFixed(1)}px, ${((-_tag.y * 0.5 + 0.5) * H).toFixed(1)}px, 0)`;
  });
}
// the mast under the pointer: what it is, before a click (mastTip)
let mastHover = null;
function hoverMast(e) {
  const s = network?.visible && !e.buttons ? network.pick(e.clientX, e.clientY, view.camera) : null;
  host.canvas.style.cursor = s ? 'pointer' : '';
  if (s !== mastHover) {
    mastHover = s;
    if (s) {
      const o = network.stats()[s.op], lte = s.secs.reduce((a, t) => a + t.layers, 0);
      const inSel = sel.sites.includes(s), same = sel.sites.length && sel.sites[0].op === s.op;
      mastTip.innerHTML = `<div class="mt-h"><span class="nw-shape" style="color:${o.color}">${OP_SHAPES[s.op]}</span><b>${esc(opShort(s.op))}</b><span>Site ${s.label}</span></div><div class="mt-b">${s.nsec === 1 ? 'One cell, direction unknown' : `${s.nsec} sectors`} · ${lte} LTE carriers${s.g5 ? ' · 5G' : ''}</div><div class="mt-k">${inSel ? 'Shift-click to remove from the selection' : same ? 'Click to select · Shift-click to add' : 'Click to select'}</div>`;
    }
  }
  mastTip.hidden = !s;
  if (s) mastTip.style.transform = `translate3d(${e.clientX + 14}px, ${e.clientY + 14}px, 0)`;
}

// ---- the panel
const openDetails = new Set();
const details = (id, title, body, note = '') => `<details class="nw-more" data-d="${id}" ${openDetails.has(id) ? 'open' : ''}><summary><span>${title}</span>${note ? `<em>${note}</em>` : ''}</summary><div class="nw-more-b">${body}</div></details>`;
function opChips(st) {
  const f = network.filter;
  const chip = (i, label, n) => `<button class="chip nw-op" data-op="${i}" aria-pressed="${f.op === i}">${i >= 0 ? `<span class="nw-shape" style="color:${st[i].color}">${OP_SHAPES[i]}</span>` : ''}${label}<em>${n}</em></button>`;
  return `<div class="nw-ops">${sim.scope === 'sites' ? chip(-1, 'All', network.sites.length) : ''}${st.map((o, i) => chip(i, esc(opShort(i)), o.sites)).join('')}</div>`;
}
// the directions of a site's sectors, as wedges of the modelled beam
function rose(s, ants) {
  const C = 50, R = 38;
  const pt = (a, r) => `${(C + r * Math.sin(a)).toFixed(1)},${(C - r * Math.cos(a)).toFixed(1)}`;
  let g = `<circle cx="${C}" cy="${C}" r="${R}" class="rs-ring"/><circle cx="${C}" cy="${C}" r="${R / 2}" class="rs-ring rs-in"/>`;
  for (let k = 0; k < 4; k++) { const a = (k * Math.PI) / 2; g += `<line x1="${pt(a, R - 3).split(',')[0]}" y1="${pt(a, R - 3).split(',')[1]}" x2="${pt(a, R + 3).split(',')[0]}" y2="${pt(a, R + 3).split(',')[1]}" class="rs-tick"/>`; }
  g += `<text x="${C}" y="7.5" class="rs-n">N</text>`;
  s.secs.forEach((t, k) => {
    const col = secColor(t.i), off = sel.off.has(t.i) && sim.scope === 'sites';
    if (s.nsec === 1 || t.az < 0) { g += `<circle cx="${C}" cy="${C}" r="${R * 0.8}" fill="${col}" fill-opacity="${off ? 0.06 : 0.2}" stroke="${col}" stroke-dasharray="3 3"/>`; return; }
    const a = (t.az * Math.PI) / 180, bw = ants?.find((x) => x.global === t.i)?.bwH ?? 65, h = Math.min(60, bw / 2) * (Math.PI / 180);
    const [lx, ly] = pt(a, R * 0.66).split(',');
    g += `<path d="M${C},${C} L${pt(a - h, R)} A${R},${R} 0 0 1 ${pt(a + h, R)} Z" fill="${col}" fill-opacity="${off ? 0.06 : 0.3}" stroke="${col}" stroke-opacity="${off ? 0.35 : 0.9}"${off ? ' stroke-dasharray="2 2"' : ''}/>`;
    g += `<line x1="${C}" y1="${C}" x2="${pt(a, R + 6).split(',')[0]}" y2="${pt(a, R + 6).split(',')[1]}" stroke="${col}" stroke-width="1.6" stroke-opacity="${off ? 0.35 : 1}"/>`;
    g += `<text x="${lx}" y="${(+ly + 3.5).toFixed(1)}" class="rs-l${off ? ' off' : ''}">${k + 1}</text>`;
  });
  g += `<circle cx="${C}" cy="${C}" r="3.2" class="rs-mast"/>`;
  return `<svg class="nw-rose" viewBox="0 0 100 100" width="100" height="100" role="img" aria-label="Sector directions">${g}</svg>`;
}
function siteCard(s, st) {
  const op = st[s.op], ants = siteAntennas(s), inScope = sim.scope === 'sites';
  const enbs = cellsData.siteEnbs[s.i] || [s.enb];
  const ids = s.secs.map((t) => [...new Set(cellsData.sectorCells[t.i] || [])]);
  const lte = ids.reduce((a, l) => a + l.length, 0), nr = s.secs.reduce((a, t) => a + t.nr, 0);
  const rows = s.secs.map((t, k) => {
    const off = inScope && sel.off.has(t.i), a = ants?.find((x) => x.global === t.i);
    return `<tr class="nw-secrow${off ? ' off' : ''}${inScope && s.nsec > 1 ? ' act' : ''}" data-g="${t.i}">
      <td><span class="nw-c1">${inScope && s.nsec > 1 ? `<span class="nw-check" role="checkbox" aria-checked="${!off}" aria-label="Include sector ${k + 1}"></span>` : ''}<i class="nw-dot" style="background:${secColor(t.i)}"></i>S${k + 1}</span></td>
      <td>${s.nsec === 1 ? 'omni' : t.az >= 0 ? `${t.az}°` : '?'}</td>
      <td>${a ? `${a.tilt.toFixed(1)}°` : '–'}</td>
      <td>${t.layers}${t.nr ? ' <span class="nw-tag5">5G</span>' : ''}</td>
      <td>${inScope && s.nsec > 1 ? `<button class="nw-solo" data-solo="${t.i}" title="Simulate this sector alone">Only</button>` : ''}</td></tr>`;
  }).join('');
  return `
    <div class="nw-site">
      <div class="nw-site-head">
        <span class="nw-shape nw-shape-lg" style="color:${op.color}">${OP_SHAPES[s.op]}</span>
        <div class="nw-site-id"><div class="nw-site-name">Site ${s.label}${enbs.length > 1 ? `<small>+${enbs.length - 1} eNodeB</small>` : ''}</div><div class="nw-site-op">${esc(op.name)} <span lang="ja">${esc(op.ja)}</span></div></div>
        <button class="x nw-unsel" aria-label="Deselect" data-tip="Deselect">${ICON.close}</button>
      </div>
      <div class="nw-site-body">
        ${rose(s, ants)}
        <dl class="nw-facts">
          <dt>Antennas</dt><dd>${ants ? `${ants[0].hAg.toFixed(0)} m up` : '…'}<small>${ants ? `${ants[0].hAbs.toFixed(0)} m above sea` : esc(text('antennaHeights'))}</small></dd>
          <dt>Sectors</dt><dd>${s.nsec === 1 ? '1' : s.nsec}<small>${s.nsec === 1 ? 'direction unknown: omni' : `beam ${ants ? `${ants[0].bwH}° wide` : 'modelled'}`}</small></dd>
          <dt>Cells</dt><dd>${lte} LTE${nr ? ` · ${nr} 5G` : ''}<small>TAC ${s.tac}</small></dd>
          <dt>Reports</dt><dd>${s.samples.toLocaleString('en')}<small>last ${fmtYM(s.updated)}</small></dd>
        </dl>
      </div>
      <table class="nw-table nw-sectors"><thead><tr><th>Sector</th><th>Azimuth</th><th>Tilt</th><th>Carriers</th><th></th></tr></thead><tbody>${rows}</tbody></table>
      ${inScope && s.nsec > 1 ? '<p class="nw-fine">Click a sector to leave it out of the simulation; <i>Only</i> simulates one sector (one cell direction) alone.</p>' : ''}
      ${s.places > 1 ? `<p class="nw-fine">eNodeB ${s.enb} feeds antennas at ${s.places} places (remote radio heads); this is one of them.</p>` : ''}
      <details class="nw-ids"><summary>Cell identities</summary>${s.secs.map((t, k) => `<div><b>S${k + 1}</b><span>${ids[k].map((c) => `<span title="eNodeB ${Math.floor(c / 256)}, local cell ${c % 256}">${c}</span>`).join(' ')}</span></div>`).join('')}<p class="nw-fine">LTE cell identity (ECI) = eNodeB × 256 + local cell id. A carrier is one cell on one frequency; which band each carrier uses is not in the open data.</p></details>
      ${inScope ? '' : `<div class="nw-run-row"><button class="btn nw-site-alone nw-site-run">Simulate this site alone</button></div>`}
    </div>`;
}
function sitesBlock(st) {
  let h = `<div class="nw-lbl">Masts shown</div>${opChips(st)}`;
  if (!sel.sites.length) {
    return `${h}<div class="nw-empty"><div class="nw-empty-t">Select a site on the map</div>
      <p>Click a mast to see its sectors and cells, then simulate its coverage. Add more sites of the same operator to see their combined coverage.</p>
      <div class="nw-keys"><span><kbd>Click</kbd> select</span><span><kbd>Shift</kbd> <kbd>Click</kbd> add or remove</span></div></div>`;
  }
  const op = sel.sites[0].op;
  h += `<div class="nw-selbar">
      <div class="nw-selbar-h"><b>${nOf(sel.sites.length, 'site')} selected</b><span>${esc(opShort(op))}</span><button class="nw-link nw-sel-clear">Clear</button></div>
      <div class="nw-selchips">${sel.sites.map((x, n) => `<span class="nw-selchip${x === network.selected ? ' on' : ''}"><button class="nw-selfocus" data-site="${x.i}" title="Show this site's card"><b>${n + 1}</b>${x.label}</button><button class="nw-seldrop" data-drop="${x.i}" aria-label="Remove site ${x.label}" title="Remove from the selection">${ICON.close}</button></span>`).join('')}<button class="nw-selchip nw-add-nb" title="Add the three nearest ${esc(opShort(op))} sites">+ 3 nearest</button></div>
    </div>`;
  if (network.selected) h += siteCard(network.selected, st);
  return h;
}
function networkBlock(st) {
  const op = network.filter.op;
  let h = `<div class="nw-lbl">Operator</div>${opChips(st)}`;
  if (op < 0) return `${h}<div class="nw-empty"><div class="nw-empty-t">Choose an operator</div><p>Each operator has its own masts and frequencies, so a network is simulated one operator at a time, with the interference between its cells.</p></div>`;
  const o = st[op];
  h += `<div class="nw-netline">${nOf(o.sites, 'site')} · ${nOf(o.sectors, 'sector')} · ${o.lte.toLocaleString('en')} LTE cells${o.nr ? ` · ${o.nr} 5G` : ''}</div>`;
  h += network.selected ? siteCard(network.selected, st) : '<p class="nw-fine">Click a mast for its sectors and cells.</p>';
  return h;
}
function freqBlock() {
  const op = ctxOp();
  if (op < 0 || (sim.scope === 'sites' && !sel.sites.length)) return '';
  syncBands(op);
  const B = opBands(op), all = Object.keys(B), n = sim.bands.length, b = RF_BANDS[sim.band];
  const chip = (k) => {
    const on = sim.bands.includes(k), dis = RF_BANDS[k].nr && no5g();
    return `<button class="chip nw-band${sim.combine ? ' multi' : ''}" data-band="${k}" aria-pressed="${on}" ${dis ? 'disabled title="No 5G was seen at the selected sites (see Model settings)"' : ''}>${sim.combine ? `<i class="nw-bsw" style="background:${bandColor(k)}"></i>` : ''}<span>${bandName(k)}</span><em>${B[k]}${RF_BANDS[k].nr ? ' · 5G' : ''}</em></button>`;
  };
  return `
    <div class="nw-sec-h"><h3>Frequency</h3><div class="seg seg-sm"><button data-combine="0" class="${sim.combine ? '' : 'on'}">One band</button><button data-combine="1" class="${sim.combine ? 'on' : ''}">Combine</button></div></div>
    <div class="nw-bands">${all.map(chip).join('')}</div>
    <p class="nw-fine">${sim.combine
      ? `${n === 1 ? 'Pick the bands to combine.' : `${n} bands, computed one after the other: the map shows the strongest at each spot, the highest band that still works, or how many reach it.`} <button class="nw-link nw-band-all">${n >= all.filter((k) => !(RF_BANDS[k].nr && no5g())).length ? 'Just one' : 'All bands'}</button>`
      : `${esc(B[sim.band])}, ${b.f.toLocaleString('en')} MHz, a ${b.bw} MHz carrier${b.tdd ? ' (TDD)' : ''}. The open data has no band per cell: every sector is assumed to carry every band its operator is licensed for${b.nr && sim.only5g ? ', 5G only where 5G was seen' : ''}.`}</p>`;
}
function runBlock() {
  const op = ctxOp(), alone = sim.scope === 'sites';
  if (!cov || op < 0 || (alone && !sel.sites.length)) return '';
  if (!cov.supported) return '<p class="nw-hint">This browser cannot run the simulation (no float render targets).</p>';
  if (noMasts(op)) {
    return `<p class="nw-hint">${network.sites.length ? `No ${esc(opShort(op))} mast in this area's data: there is nothing to simulate for this operator here.` : 'No masts in this area\'s data (the OpenCelliD snapshot has no cells around this place): there is nothing to simulate here.'}</p>`;
  }
  const r = shown(), busy = sim.waiting || cov.loading || r?.state === 'running', has = !!r?.summary;
  const nSec = sel.sites.reduce((a, s) => a + s.secs.filter((t) => !sel.off.has(t.i)).length, 0);
  const what = alone
    ? `${nOf(nSec, 'sector')} on ${nOf(sel.sites.length, 'site')}, alone · ${esc(bandsText(sim.bands))}`
    : `${esc(opShort(op))}, all ${nOf(network.stats()[op].sites, 'site')} · ${esc(bandsText(sim.bands))} · ${sim.load === 'time' && !sim.combine ? `load at ${hh(sim.hour)}` : `${Math.round((sim.load === 'time' ? 0.5 : sim.load) * 100)}% load`}`;
  const bar = `<div class="nw-run-row"><div class="nw-prog"><i style="width:${Math.round((sim.waiting ? 0 : progress()) * 100)}%"></i></div><span class="nw-prog-t">${esc(simProgressText())}</span></div>`;
  let h = `<div class="nw-what">${what}</div>`;
  if (r?.state === 'error') h += `<p class="nw-hint">${esc(r.error || 'The simulation failed.')}</p>`;
  if (sim.error) h += `<p class="nw-hint">${esc(sim.error)}</p>`;
  if (!r || r.state === 'error') {
    if (busy) return `${h}${bar}<div class="nw-run-row"><button class="btn nw-stop">Stop</button></div>`;
    h += alone
      ? '<div class="nw-run-row"><button class="btn primary nw-run nw-site-run">Show coverage</button></div>'
      : `<div class="nw-run-row"><button class="btn primary nw-run">Simulate the view</button><button class="btn nw-run-all">${esc(areaCap())}</button></div><p class="nw-fine">The view takes seconds; ${esc(host.areaName)} (${areaKm2()} km² every 10 m) takes longer${sim.combine && sim.bands.length > 1 ? ', for each band' : ''}.</p>`;
    return h;
  }
  if (busy && !has) return `${h}${bar}<div class="nw-run-row"><button class="btn nw-stop">Stop</button></div>`;
  h += `<div class="nw-run-row"><button class="btn nw-clear">Hide coverage</button>${busy ? '' : `<span class="nw-fine">Computed in ${((r.multi ? multi.ms : cov.ms) / 1000).toFixed(1)} s</span>`}</div>`;
  if (busy) h += bar;
  if (!alone && !busy) {
    const all = r.multi ? multi.summary.all : cov.coverageArea().all, km2 = r.multi ? multi.summary.km2 : cov.coverageArea().km2;
    if (cov.params.load !== 'time' || r.multi) h += `<div class="nw-area"><span>${all ? `Computed: ${esc(host.areaName)}` : `Computed: ${r.multi ? 'the view when started' : 'the view'}, ${km2.toFixed(1)} of ${areaKm2()} km²`}</span>${all ? '' : `<button class="nw-link nw-all">Compute ${esc(host.areaName)}</button>`}</div>`;
  }
  return h;
}
// how far a footprint reaches; at the edge of the computed radius it may reach farther
const reachKm = (d, radius) => `${d >= radius - 50 ? '≥ ' : ''}${(d / 1000).toFixed(1)} km`;
function sectorTable(S) {
  const km2 = (a) => (a / 1e6).toFixed(a < 1e5 ? 3 : 2);
  const share = (b, k) => (b.n ? `${Math.round((100 * b[k]) / b.n)}%` : '–');
  return `<table class="nw-table nw-sectab"><thead><tr><th>Sector</th><th>Area ≥ −110</th><th>Reach</th><th>Clear</th><th>Buildings</th><th>Hills</th></tr></thead><tbody>${S.per.filter((b) => b.n).map((b) => `<tr><td><span class="nw-c1"><i class="nw-dot" style="background:${secColor(b.sector.global)}"></i>${secName(b.sector.global)}</span></td><td>${km2(b.area)} km²</td><td>${reachKm(b.reach, b.sector.radius)}</td><td>${share(b, 'los')}</td><td>${share(b, 'buildings')}</td><td>${share(b, 'hills')}</td></tr>`).join('')}</tbody></table>
    <p class="nw-fine">The area each antenna serves at −110 dBm or better (${km2(S.area)} km² in all, up to ${(S.reach / 1000).toFixed(1)} km away), and what limits the signal there: a clear line of sight, buildings or hills (trees: the rest).</p>`;
}
function probeHtml(r) {
  const pr = sim.probe;
  if (!pr) return '<p class="nw-fine nw-probe-hint">Click the ground for the signal there and the path from the serving antenna, with its link budget.</p>';
  const sv = pr.server, d = Math.round(Math.hypot(sv.x - pr.cx, sv.z - pr.cz));
  const who = `${r.alone ? `sector ${secName(sv.global)}` : sv.omni ? 'a lone cell (direction unknown)' : `the antenna pointing ${deg(sv.az)}°`} on a mast ${d.toLocaleString('en')} m away`;
  if (r.multi) {
    const rows = pr.perBand.map(({ band, rsrp }) => {
      const w = rsrp === null ? 0 : Math.min(1, Math.max(0, (rsrp + 130) / 60));
      return `<div class="nw-pb${band === pr.band ? ' best' : ''}${rsrp !== null && rsrp < -110 ? ' weak' : ''}"><span>${esc(bandName(band))}</span><i><b style="width:${(w * 100).toFixed(0)}%;background:${bandColor(band)}"></b></i><em>${rsrp === null ? 'not computed' : `${num(rsrp)} dBm`}</em></div>`;
    }).join('');
    return `<div class="nw-probe"><b>${pr.indoor ? 'Indoors here' : 'Outdoors here'}</b>: strongest on ${esc(bandName(pr.band))}, ${num(pr.rsrp)} dBm, from ${who}. ${pr.nBands} of ${r.bands.length} bands at −110 dBm or better.<div class="nw-pbands">${rows}</div><button class="nw-link nw-path-open">The path on ${esc(bandName(pr.band))} and its link budget</button></div>`;
  }
  return `<div class="nw-probe"><b>${pr.indoor ? 'Indoors here' : 'Outdoors here'}</b>: RSRP ${num(pr.rsrp)} dBm, ${r.alone ? 'SNR' : 'SINR'} ${num(pr.sinr, 1)} dB. Served by ${who}. <button class="nw-link nw-path-open">The path and its link budget</button></div>`;
}
function statsHtml(r) {
  const sum = r.summary, alone = r.alone;
  let h = '<div class="nw-stats">';
  if (r.multi) {
    const rows = sum.bands.map((b) => (b.skipped ? `<tr class="off"><td><span class="nw-c1"><i class="nw-dot" style="background:${bandColor(b.band)}"></i>${esc(bandName(b.band))}</span></td><td colspan="3">nothing to simulate</td></tr>`
      : `<tr><td><span class="nw-c1"><i class="nw-dot" style="background:${bandColor(b.band)}"></i>${esc(bandName(b.band))}</span></td><td>${alone ? `${b.km2.toFixed(b.km2 < 1 ? 2 : 1)} km²` : `${Math.round(b.share * 100)}%`}</td>${alone ? `<td>${reachKm(b.reach, RF_BANDS[b.band].radius)}</td>` : ''}<td>${Math.round(b.top * 100)}%</td></tr>`)).join('');
    h += `<h3>By band</h3><table class="nw-table nw-bandtab"><thead><tr><th>Band</th><th>${alone ? 'Area ≥ −110' : 'Covered'}</th>${alone ? '<th>Reach</th>' : ''}<th>Highest here</th></tr></thead><tbody>${rows}</tbody></table>
      <p class="nw-fine">${alone ? 'The area where each band delivers −110 dBm or better and how far it reaches (≥: up to the edge of the computation, the band\'s reach in the model)' : 'The share of the computed area where each band delivers −110 dBm or better'}; <i>Highest here</i>: the share of the combined footprint (${sum.union.toFixed(sum.union < 1 ? 2 : 1)} km²) where it is the highest band that works.${multi.skipped.length ? ` Skipped: ${multi.skipped.map((x) => `${esc(bandName(x.band))} (${esc(x.why)})`).join('; ')}.` : ''}</p>`;
  }
  if (alone && sum.site) h += `${r.multi ? '<h3>By sector, strongest band</h3>' : '<h3>By sector</h3>'}${sectorTable(sum.site)}`;
  if (!alone) {
    const bar = (counts, names, colors) => {
      const n = counts.reduce((a, c) => a + c, 0) || 1;
      return `<div class="nw-bar">${counts.map((c, i) => (c ? `<i class="${hatchCls(colors[i], i)}" style="width:${(100 * c) / n}%;background-color:${colors[i]}" title="${names[i]}: ${Math.round((100 * c) / n)}%"></i>` : '')).join('')}</div>`;
    };
    const pct = (counts, k) => Math.round((100 * counts.slice(0, k).reduce((a, c) => a + c, 0)) / (counts.reduce((a, c) => a + c, 0) || 1));
    const L = sum.load;
    h += `<h3>In the computed area</h3>
      <div class="nw-stat"><span>Streets</span>${bar(sum.outdoor, SIM_MODES[1].names, SIM_MODES[1].colors)}<em>${pct(sum.outdoor, 3)}% at −100 dBm or better</em></div>
      <div class="nw-stat"><span>Indoors</span>${bar(sum.indoor, SIM_MODES[1].names, SIM_MODES[1].colors)}<em>${pct(sum.indoor, 3)}% at −100 dBm or better</em></div>
      <p class="nw-fine">${esc(bandsText(r.bands))}, ${r.multi ? nOf(multi.comp.secs.length, 'antenna') : nOf(cov.secs.length, 'antenna')}${r.multi ? '' : `, building entry loss ${cov.bel.toFixed(0)} dB`}${!r.multi && sum.sinrMedian !== null && sum.sinrMedian !== undefined ? `, median street SINR ${sum.sinrMedian.toFixed(1)} dB at ${cov.params.load === 'time' ? hh(cov.params.hour) : `${Math.round(cov.params.load * 100)}% load`}` : ''}.${!r.multi && cov.params.load === 'time' ? ' Two passes.' : ''}</p>
      ${L ? `<p class="nw-fine"><b>Traffic at ${hh(L.hour)}.</b> The median antenna is ${Math.round(L.median * 100)}% busy; ${L.over80.toLocaleString('en')} of ${L.n.toLocaleString('en')} at 80% or more${L.full ? `, ${L.full.toLocaleString('en')} full` : ''}.${L.unserved > 0.005 ? ` ${(L.unserved * 100).toFixed(1)}% of the floor area has no usable signal on this band.` : ''}</p>` : ''}
      ${sum.check?.n ? `<p class="nw-fine"><b>Check against the measurements.</b> Around ${sum.check.n.toLocaleString('en')} measured cell centres, the simulated dominant site is the measured cell's own site ${Math.round(sum.check.areaSite * 100)}% of the time (the plain guess "the nearest site serves": ${Math.round(sum.check.nearest * 100)}%); right at the centre the best server is that very cell ${Math.round(sum.check.same * 100)}% of the time, one of the two best ${Math.round(sum.check.top2 * 100)}%. Not a fully independent test: the antenna positions and directions were estimated from the same measurements, and there are no signal-strength readings to compare levels with (import a drive test for that).</p>` : ''}`;
  }
  return `${h}</div>`;
}
function resultsBlock() {
  const r = shown();
  if (!r?.summary) return '';
  if (!modeOk(sim.mode, r)) { sim.mode = 1; applyMode(); }
  if (r.multi && sim.log && sim.fitFor !== null) { sim.fit = null; sim.fitFor = null; }
  if (!r.multi && sim.log && sim.fitFor !== cov.t0) { sim.fit = compare(cov, sim.log.rows); sim.fitFor = cov.t0; }
  const groups = MODE_GROUPS.map(([name, ks]) => [name, ks.filter((k) => modeOk(k, r))]).filter(([, ks]) => ks.length);
  const modeBtn = (k) => `<button data-mode="${k}" class="${sim.mode === k ? 'on' : ''}" aria-pressed="${sim.mode === k}">${SIM_MODES[k].short}</button>`;
  return `<h3>On the map</h3>
    <div class="nw-modegrid">${groups.map(([name, ks]) => `<span class="nw-mg">${name}</span><div class="seg nw-modeseg">${ks.map(modeBtn).join('')}</div>`).join('')}</div>
    ${legendHtml(SIM_MODES[sim.mode], true)}
    ${probeHtml(r)}
    ${statsHtml(r)}`;
}
// the Japan mode: what the table counts (the area with its margin) and the whole snapshot
function areaDataNote() {
  const A = areaOf(), J = cellsData.cellsJapan, sum = (a) => (a || []).reduce((s, v) => s + v, 0);
  const km = (m) => `${(m / 1000).toLocaleString('en')} km`, n = (v) => v.toLocaleString('en');
  const onMasts = Array.isArray(cellsData.cellsOnMasts?.nr) ? sum(cellsData.cellsOnMasts.nr) : null;
  // the snapshot's report window (cellsData.window: the first and last report of its cells)
  const month = (d) => { const t = new Date(`${d}T00:00:00Z`); return Number.isNaN(+t) ? null : t.toLocaleString('en', { month: 'long', year: 'numeric', timeZone: 'UTC' }); };
  const win = Array.isArray(cellsData.window) && cellsData.window.length === 2 ? cellsData.window.map(month) : null;
  return `<p class="nw-note">The table counts the masts of this area: its ${(A.size / 1000).toLocaleString('en')} × ${km(A.size)} map and a ${km(A.margin)} margin around it, whose antennas reach into the map. Its 5G column counts the 5G cells joined to a mast: a 5G cell is joined to the antenna of its operator's nearest LTE cell group (one base station, one direction) if that lies within 350 m.${J ? ` All of Japan in this snapshot: ${n(sum(J.lte))} LTE and ${n(sum(J.nr))} 5G cells${onMasts !== null ? ` (${n(onMasts)} of the 5G cells joined to a mast)` : ''}, rebuilt into masts once with the same rules (scripts/japan/cells.mjs).` : ''}${win?.[0] && win[1] ? ` The snapshot holds only the cells reported between ${win[0]} and ${win[1]}: a mast nobody reported in that window is missing.` : ''} Licence: <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener">CC BY-SA 4.0</a>.</p>`;
}
function renderNetwork() {
  if (!network) return;
  const el = panelEl, st = network.stats(), f = network.filter, alone = sim.scope === 'sites';
  const keepScroll = el.querySelector('.sh-scroll')?.scrollTop ?? 0;
  const r = shown(), done = !!r?.summary && !r.multi;
  const opNow = ctxOp();
  const has5g = opNow >= 0 && Object.keys(opBands(opNow)).some((k) => RF_BANDS[k].nr);
  const settings = `
    <div class="set-row"><div class="set-label">Buildings</div><div class="seg"><button data-bel="low" class="${sim.bel === 'low' ? 'on' : ''}">Traditional</button><button data-bel="high" class="${sim.bel === 'high' ? 'on' : ''}">Modern glass</button></div></div>
    ${alone ? '<p class="nw-fine">The selected sites transmit alone: no load and no interference from the rest of the network, so their full reach shows. Choose <i>Whole network</i> for interference.</p>'
      : `<div class="set-row"><div class="set-label">Load</div><div class="seg">${[0.25, 0.5, 0.8].map((l) => `<button data-load="${l}" class="${sim.load === l ? 'on' : ''}">${l * 100}%</button>`).join('')}<button data-load="time" class="${sim.load === 'time' ? 'on' : ''}" ${cov?.use === null || sim.combine ? 'disabled' : ''} title="${sim.combine ? 'One band at a time' : 'The traffic model'}">By hour</button></div></div>
      ${sim.load === 'time' && !sim.combine ? `<div class="set-row set-stack"><div class="seg seg-hours">${HOURS.map(([h, name]) => `<button data-hour="${h}" class="${sim.hour === h ? 'on' : ''}" title="${name}">${hh(h)}</button>`).join('')}</div><div class="set-note">Each antenna's load from the people in the buildings it serves at that hour: homes overnight, offices and schools by day.</div></div>` : ''}`}
    ${has5g ? `<button class="set-row nw-5g" role="switch" aria-checked="${sim.only5g}"><span class="set-label">5G only where 5G was seen</span><span class="switch" aria-checked="${sim.only5g}"></span></button>` : ''}`;
  const settingsNote = `${sim.bel === 'low' ? 'Traditional' : 'Glass'}${alone ? '' : ` · ${sim.load === 'time' ? `by hour, ${hh(sim.hour)}` : `${Math.round(sim.load * 100)}% load`}`}`;
  const data = `
    <table class="nw-table">
      <thead><tr><th></th><th>Sites</th><th>Sectors</th><th>4G cells</th><th>5G cells</th></tr></thead>
      <tbody>${st.map((o, i) => `<tr><td><span class="nw-shape" style="color:${o.color}">${OP_SHAPES[i]}</span>${esc(o.name)}</td><td>${o.sites}</td><td>${o.sectors}</td><td>${o.lte}</td><td>${o.nr}</td></tr>`).join('')}</tbody>
    </table>
    <p class="nw-note">Cell positions come from <a href="https://opencellid.org" target="_blank" rel="noopener">OpenCelliD</a> (CC BY-SA 4.0), snapshot ${esc(cellsData.snapshot.slice(0, 7))}: phones report the cells they see with their own GPS position, so a cell's position is the centre of the area it serves, not its mast. One base-station number (eNodeB) often feeds antennas in several places (remote radio heads), so sites are rebuilt from each operator's cell numbering and the geometry of the cell centres. There is no frequency, direction, height or power in the data: those are estimated or assumed (see <i>How the simulation works</i>). Japan's 3G networks have closed (SoftBank 2024, docomo 2026).</p>${areaOf() ? areaDataNote() : ''}
    <div class="b-vocab"><span lang="ja"><ruby>基地局<rt>きちきょく</rt></ruby></span><span>base station</span><span lang="ja"><ruby>電波<rt>でんぱ</rt></ruby></span><span>radio waves, signal</span><span lang="ja"><ruby>圏外<rt>けんがい</rt></ruby></span><span>no signal ("outside the range")</span><span lang="ja"><ruby>周波数<rt>しゅうはすう</rt></ruby></span><span>frequency</span><span lang="ja"><ruby>見通<rt>みとお</rt></ruby>し</span><span>line of sight</span><span lang="ja"><ruby>回折<rt>かいせつ</rt></ruby></span><span>diffraction</span></div>`;
  const display = `<div class="set-row"><div class="set-label">Masts</div><div class="seg"><button data-g5="0" class="${f.g5 ? '' : 'on'}">4G and 5G</button><button data-g5="1" class="${f.g5 ? 'on' : ''}">5G seen</button></div></div>${visionControls()}`;
  el.innerHTML = `
    <div class="sh-head"><div class="sh-kicker">Radio network<span lang="ja">基地局と電波</span></div><button class="x nw-x" aria-label="Close" data-tip="Close" data-key="Esc">${ICON.close}</button></div>
    <div class="nw-scope"><div class="seg nw-scope-seg" role="tablist" aria-label="What to simulate">
      <button role="tab" data-scope="sites" class="${alone ? 'on' : ''}" aria-selected="${alone}">Selected sites${sel.sites.length ? `<em>${sel.sites.length}</em>` : ''}</button>
      <button role="tab" data-scope="network" class="${alone ? '' : 'on'}" aria-selected="${!alone}">Whole network</button></div></div>
    <div class="sh-scroll">
      ${alone ? sitesBlock(st) : networkBlock(st)}
      ${freqBlock()}
      ${runBlock()}
      ${resultsBlock()}
      <div class="nw-mores">
        ${details('model', 'Model settings', settings, settingsNote)}
        ${details('drive', 'Drive test', driveSection(done), sim.log ? `${sim.log.rows.length.toLocaleString('en')} points` : '')}
        ${details('display', 'Display', display)}
        ${details('data', 'About the data', data, 'OpenCelliD')}
      </div>
      <div class="nw-run-row nw-method-row"><button class="btn nw-method-open">How the simulation works</button><span class="nw-fine">Every formula, with figures</span></div>
    </div>`;
  el.querySelector('.sh-scroll').scrollTop = keepScroll;
  if (sim.reveal && r?.summary) { sim.reveal = false; el.querySelector('.nw-what')?.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
  el.querySelectorAll('details[data-d]').forEach((d) => d.addEventListener('toggle', () => { if (d.open) openDetails.add(d.dataset.d); else openDetails.delete(d.dataset.d); }));
  el.querySelector('.nw-x').onclick = () => setNetwork(false);
  bindVision(el, renderNetwork);
  el.querySelectorAll('[data-scope]').forEach((b) => (b.onclick = () => setScope(b.dataset.scope)));
  el.querySelectorAll('.nw-op').forEach((b) => (b.onclick = () => {
    const op = +b.dataset.op;
    network.setFilter({ op });
    if (sel.sites.length && !network.shown(sel.sites[0])) { setSelection([]); if (sim.scope === 'sites') clearCoverage(); }
    // another operator's network: computed again, or back from the cache
    if (sim.scope === 'network') { if (op < 0) clearCoverage(); else if (shown()) runSim(); }
    renderNetwork(); renderCaption();
  }));
  el.querySelectorAll('[data-g5]').forEach((b) => (b.onclick = () => { network.setFilter({ g5: b.dataset.g5 === '1' }); renderNetwork(); }));
  // the selection
  el.querySelector('.nw-sel-clear')?.addEventListener('click', () => { setSelection([]); if (sim.scope === 'sites') clearCoverage(); renderNetwork(); renderCaption(); });
  el.querySelectorAll('.nw-selfocus').forEach((b) => (b.onclick = () => { setSelection(sel.sites, network.sites[+b.dataset.site]); renderNetwork(); }));
  el.querySelectorAll('.nw-seldrop').forEach((b) => (b.onclick = () => pickSite(network.sites[+b.dataset.drop], true)));
  el.querySelector('.nw-add-nb')?.addEventListener('click', () => {
    const add = network.neighbours(network.selected || sel.sites[0], 3, sel.sites).filter((s) => network.shown(s) || network.filter.op < 0);
    if (!add.length) return;
    setSelection([...sel.sites, ...add], network.selected);
    if (shown() || sim.waiting) runSim(); else renderNetwork();
  });
  el.querySelector('.nw-unsel')?.addEventListener('click', () => {
    const s = network.selected;
    if (sim.scope === 'sites' && sel.sites.includes(s)) pickSite(s, true);
    else { setSelection(sel.sites.filter((x) => x !== s), null); renderNetwork(); }
  });
  el.querySelectorAll('.nw-secrow.act').forEach((row) => (row.onclick = (e) => {
    if (e.target.closest('.nw-solo')) return;
    const g = +row.dataset.g;
    if (sel.off.has(g)) sel.off.delete(g); else sel.off.add(g);
    showBeams();
    if (shown() || sim.waiting) runSim(); else renderNetwork();
  }));
  el.querySelectorAll('.nw-solo').forEach((b) => (b.onclick = () => {
    const g = +b.dataset.solo;
    sel.off = new Set(sel.sites.flatMap((s) => s.secs.map((t) => t.i)).filter((x) => x !== g));
    showBeams();
    runSim();
  }));
  el.querySelector('.nw-site-alone')?.addEventListener('click', () => {
    const s = network.selected;
    sim.scope = 'sites'; network.setDim(true);
    clearCoverage();
    setSelection([s], s); sel.off.clear();
    runSim({ fly: true });
  });
  // frequency
  el.querySelectorAll('[data-combine]').forEach((b) => (b.onclick = () => {
    const on = b.dataset.combine === '1';
    if (on === sim.combine) return;
    sim.combine = on;
    if (on && sim.mode !== 1 && !SIM_MODES[sim.mode].multi) sim.mode = 1;
    syncBands(ctxOp());
    rerun();
  }));
  el.querySelectorAll('.nw-band').forEach((b) => (b.onclick = () => {
    const k = b.dataset.band;
    if (sim.combine) {
      if (sim.bands.includes(k)) { if (sim.bands.length > 1) sim.bands = sim.bands.filter((x) => x !== k); else return; }
      else sim.bands = [...sim.bands, k];
    } else sim.bands = [k];
    syncBands(ctxOp());
    showBeams();
    rerun();
  }));
  el.querySelector('.nw-band-all')?.addEventListener('click', () => {
    const all = Object.keys(opBands(ctxOp())).filter((k) => !(RF_BANDS[k].nr && no5g()));
    sim.bands = sim.bands.length >= all.length ? [sim.bands[0]] : all;
    syncBands(ctxOp());
    rerun();
  });
  // running
  el.querySelector('.nw-run')?.addEventListener('click', () => { sim.area = null; sim.reveal = true; runSim({ fly: sim.scope === 'sites' }); });
  el.querySelector('.nw-run-all')?.addEventListener('click', () => { sim.area = 'all'; sim.reveal = true; runSim(); });
  el.querySelector('.nw-clear')?.addEventListener('click', () => { clearCoverage(); renderNetwork(); renderCaption(); });
  el.querySelector('.nw-stop')?.addEventListener('click', () => { clearCoverage(); renderNetwork(); renderCaption(); });
  el.querySelector('.nw-all')?.addEventListener('click', () => {
    if (multi.active) { sim.area = 'all'; runSim(); return; } // a composite is computed over a fixed area
    cov.requestAll(viewRect()); renderNetwork();
  });
  // model settings
  el.querySelectorAll('[data-bel]').forEach((b) => (b.onclick = () => { sim.bel = b.dataset.bel; rerun(); }));
  el.querySelectorAll('[data-load]').forEach((b) => (b.onclick = () => {
    const was = sim.load;
    sim.load = b.dataset.load === 'time' ? 'time' : +b.dataset.load;
    // a uniform load is applied by the display (instant); the traffic model, or leaving it, runs again
    if (sim.load !== 'time' && was !== 'time' && !multi.active && cov.params?.site === null && cov.state !== 'idle' && cov.setUniformLoad(sim.load)) renderNetwork();
    else rerun();
  }));
  // another hour of the traffic model: only the second pass runs again
  el.querySelectorAll('[data-hour]').forEach((b) => (b.onclick = () => {
    sim.hour = +b.dataset.hour;
    if (cov.state === 'done' && !multi.active && cov.params.load === 'time' && sameRun(network.filter) && cov.params.hour !== sim.hour) { sim.probe = null; closePath(); cov.setHour(sim.hour); }
    renderNetwork();
  }));
  el.querySelector('.nw-5g')?.addEventListener('click', () => { sim.only5g = !sim.only5g; syncBands(ctxOp()); rerun(); });
  // drive test
  el.querySelector('.nw-import input')?.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    sim.logError = null;
    try {
      // the Japan mode: fixes anywhere in Japan (the Kyoto model: parseLog's default box), placed by host.project
      const parsed = areaOf() ? parseLog(await file.text(), { box: JAPAN_BOX }) : parseLog(await file.text());
      if (!parsed.rows.length) throw new Error('No rows with a position in Japan and an RSRP between −160 and −30 dBm.');
      projectLog(parsed.rows);
      sim.log = { name: file.name, ...parsed, ...matchLog(parsed.rows, cellsData) };
      sim.fit = null; sim.fitFor = null;
      drive.set(parsed.rows);
      drive.setVisible(network.visible);
    } catch (err) { sim.logError = err.message; }
    renderNetwork();
  });
  el.querySelector('.nw-cal-apply')?.addEventListener('click', () => {
    const F = sim.fit;
    CALIBRATION.set(`${cov.params.op}:${cov.params.band}`, { a: F.a, b: F.b, rmse: F.rmseCv, n: F.fitN });
    runSim();
  });
  el.querySelector('.nw-cal-remove')?.addEventListener('click', () => { CALIBRATION.delete(`${cov.params.op}:${cov.params.band}`); runSim(); });
  el.querySelector('.nw-log-remove')?.addEventListener('click', () => { sim.log = null; sim.fit = null; sim.logError = null; drive.clear(); renderNetwork(); });
  // the map
  el.querySelectorAll('[data-mode]').forEach((b) => (b.onclick = () => { sim.mode = +b.dataset.mode; applyMode(); renderNetwork(); renderCaption(); }));
  el.querySelector('.nw-path-open')?.addEventListener('click', () => { if (sim.path) renderPath(); });
  el.querySelector('.nw-method-open')?.addEventListener('click', () => explain());
  el.querySelectorAll('.nw-how').forEach((b) => (b.onclick = () => explain(b.dataset.sec)));
}
// the chosen sites alone, or an operator's whole network: switching clears the coverage (a whole network is only
// computed when asked)
function setScope(sc) {
  if (sim.scope === sc) return;
  sim.scope = sc;
  clearCoverage();
  network.setDim(sc === 'sites');
  if (sc === 'network' && network.filter.op < 0) network.setFilter({ op: sel.sites[0]?.op ?? 0 });
  if (sc === 'network' && sim.load === 'time' && sim.combine) sim.load = 0.5;
  renderNetwork(); renderCaption();
}
// the explainer, opened at a section, with the run, the clicked path and a way back to the map
const MODE_SECTION = { rsrp: 'spot', sinr: 'quality', rsrq: 'quality', modulation: 'quality', server: 'grid', overlap: 'quality', distance: 'antennas', cause: 'city', speed: 'speed', uplink: 'uplink', reliability: 'reliability', load: 'traffic' };
function explain(section = null) {
  openMethod({
    cov, sim, path: sim.path, probe: sim.probe, site: network.selected?.i ?? null, section, ground: host.ground?.(),
    place: host.explain ? { areaName: host.areaName, ...host.explain() } : undefined, // the Japan mode's area
    setMode: (k) => { if (modeOk(k)) { sim.mode = k; applyMode(); renderNetwork(); renderCaption(); } },
    pickSpot: () => { closePath(); panelEl.hidden = false; host.toast('Click a spot on the map'); },
  });
}

// ---------------------------------------------------------------- the path from the serving antenna to a spot (pathEl)
function closePath() { pathEl.hidden = true; rflink?.clearPath(); }
function probeAt(x, z) {
  const r = shown();
  if (!r?.summary) return;
  const pr = r.multi ? multi.probe(x, z) : cov.probe(x, z);
  if (!pr) return;
  sim.probe = { ...pr, x, z };
  // several bands: the path on the strongest band, with that band's antenna
  if (r.multi) { const bv = multi.bandView(pr.band, pr.server); sim.pathView = bv.view; sim.path = tracePath(bv.view, bv.sec, x, z); }
  else { sim.pathView = cov; sim.path = tracePath(cov, pr.server, x, z); }
  rflink.showPath(sim.path);
  renderNetwork();
  renderPath();
}
function renderPath() {
  const t = sim.path, pr = sim.probe;
  if (!t || !pr) return;
  const run = shown(), alone = !!run?.alone, mb = !!run?.multi;
  const v = probeValues(pr, cov);
  const N = SIM.uSimNoise.value, S = 10 ** (pr.rsrp / 10), T = 10 ** (pr.total / 10), Iu = 10 ** (pr.iFull / 10);
  const Iw = Math.max(T - S, 0) * SIM.uSimLoad.value;
  const rsrqV = 10 * Math.log10(S / (S * (4 + 8 * pr.load) + 4 * Iu + 8 * Iw + 12 * N));
  const cqi = cqiOf(pr.sinr);
  const A = t.antenna, ter = t.terrain;
  const km = (d) => (d >= 1000 ? `${(d / 1000).toFixed(2)} km` : `${Math.round(d)} m`);
  const rows = [
    { label: 'Reference signal power', sub: 'per resource element', value: A.pRE, kind: 'start', sec: 'budget' },
    { label: 'Antenna gain', sub: A.omni ? 'omni (lone cell)' : 'at the beam centre', value: A.gain, kind: 'step', sec: 'antennas' },
    { label: 'Antenna pattern', sub: `${A.omni ? '' : `${A.phi.toFixed(0)}° off axis, `}${Math.abs(A.theta).toFixed(1)}° ${A.theta >= 0 ? 'below' : 'above'} the beam centre`, value: A.a, kind: 'step', sec: 'antennas' },
    { label: 'Free space', sub: km(t.d3), value: -t.fspl, kind: 'step', sec: 'free' },
    { label: 'Terrain', sub: (ter.ba.los ? (ter.Lba > 0.05 ? 'partly in the Fresnel zone' : 'clear') : 'over the hills') + (t.LtLoc > 0.5 ? ', to the roofs' : ''), value: -t.LtLarge, kind: 'step', sec: 'bullington' },
    { label: 'Buildings', sub: t.LtLoc > 0.5 && t.LtLoc >= t.Eb ? 'relief below the roofs, and scattering' : t.Ebh > 0.5 && (t.wE ?? 0) * t.Ebh >= t.Edir - 0.05 ? 'the last roof behind the hills' : t.Ebp > 0.05 && t.Ebp >= t.Eb ? 'clear street, beyond the breakpoint' : t.Eb < 0.05 ? 'none in the way' : t.sides && t.EbVertical - t.Eb > 0.5 ? 'over the roof and around the sides' : t.Es < t.Eb ? 'scattering beats diffraction' : 'diffraction over the roofs', value: -t.Eu, kind: 'step', sec: 'city' },
    ...(t.foliage.L > 0.05 ? [{ label: 'Trees', sub: `${t.foliage.depth.toFixed(0)} m through crowns`, value: -t.foliage.L, kind: 'step', sec: 'trees' }] : []),
    ...(t.indoor ? [{ label: 'Into the building', sub: t.dIn < 1 ? 'through the wall' : `wall + ${Math.min(t.dIn, t.dWall ?? t.dIn).toFixed(0)} m inside`, value: -(t.bel + t.Lin), kind: 'step', sec: 'indoor' }] : []),
    ...(Math.abs(t.cal) > 0.05 ? [{ label: 'Drive-test correction', sub: '', value: t.cal, kind: 'step' }] : []),
    { label: 'RSRP', sub: 'received', value: 0, kind: 'total' },
  ];
  const KPI_SEC = { Bands: 'spot', RSRP: 'spot', SNR: 'quality', SINR: 'quality', RSRQ: 'quality', 'Path loss': 'spot', Speed: 'speed', Reliability: 'reliability', Clearance: 'fresnel', 'Cells within 6 dB': 'quality' };
  const kpi = (k, v2, sub = '') => `<div role="link" tabindex="0" data-sec="${KPI_SEC[k] || 'spot'}" title="How it is computed"><dt>${k}</dt><dd>${v2}${sub ? `<small>${sub}</small>` : ''}</dd></div>`;
  pathEl.innerHTML = `
    <div class="rp-head">
      <div><div class="sh-kicker">Radio path<span lang="ja">電波の通り道</span></div>
        <div class="rp-title">${A.omni ? 'Lone cell' : `Antenna pointing ${deg(t.sector.az)}°`} on a ${t.tx.hAg.toFixed(0)} m mast → ${t.indoor ? 'inside a building' : 'the street'}, ${km(t.D)} away · ${esc(t.band.label)}</div></div>
      <button class="btn rp-steps">Step by step</button>
      <button class="x rp-x" aria-label="Close" data-tip="Close">${ICON.close}</button>
    </div>
    <div class="rp-body">
      <div class="rp-left viz"><div class="rp-chart"></div>
        <p class="rp-fine">The vertical profile under the ray, heights exaggerated. A path is clear when no obstacle reaches into the first Fresnel zone; the Bullington point (ITU-R P.526-16 §4.5) stands in for everything in the way: its diffraction parameter ν gives the loss. Hover for heights and clearance.</p></div>
      <div class="rp-right viz"><div class="rp-sub">Link budget, dB</div><div class="rp-wf"></div>
        <div class="rp-ops"></div>
        <dl class="rp-kpis">
          ${kpi('RSRP', `${num(pr.rsrp, 1)} dBm`, Math.abs(t.rsrp - pr.rsrp) < 0.05 ? 'matches the map' : `map ${num(pr.rsrp, 1)}`)}
          ${mb ? kpi('Bands', `${pr.nBands} of ${run.bands.length}`, 'at −110 dBm or better') : alone ? kpi('SNR', `${num(pr.sinr, 1)} dB`) : kpi('SINR', `${num(pr.sinr, 1)} dB`, cqi ? `CQI ${cqi[0]}, ${pr.sinr >= 22.7 ? '256QAM' : cqi[1]}` : 'no link')}
          ${alone || mb ? kpi('Path loss', `${(t.pl).toFixed(1)} dB`) : kpi('RSRQ', `${num(rsrqV, 1)} dB`)}
          ${mb ? '' : kpi('Speed', `${v.speed >= 10 ? Math.round(v.speed) : v.speed.toFixed(1)} Mbps`, `up ${v.uplink >= 10 ? Math.round(v.uplink) : v.uplink.toFixed(1)}`)}
          ${kpi('Reliability', `${v.reliability >= 0.995 ? '> 99' : Math.round(v.reliability * 100)}%`, '≥ −110 dBm')}
          ${alone || mb ? kpi('Clearance', t.clearance === Infinity ? '–' : `${num(t.clearance, 2)}`, 'Fresnel radii') : kpi('Cells within 6 dB', `${pr.n6}`, pr.n6 >= 3 ? 'pilot pollution' : pr.n3 ? 'handover zone' : '')}
        </dl></div>
    </div>`;
  profileChart(pathEl.querySelector('.rp-chart'), t, { w: 640, h: 236 });
  // the same spot and band for every operator (the others traced on the CPU, after the panel shows)
  if (!alone && !mb) setTimeout(() => {
    const box = pathEl.querySelector('.rp-ops');
    if (!box || sim.path !== t) return;
    const st = network.stats(), cur = cov.params.op;
    box.innerHTML = `<div class="rp-sub">Same spot, ${esc(t.band.label)}, by operator</div><div class="rp-opsrow">${network.ops.map((o, i) => {
      const b = i === cur ? { rsrp: pr.rsrp } : bestOfOperator(cov, i, o.key, t.x, t.z);
      const v = !b ? 'not licensed' : b.rsrp < -150 ? 'no antenna' : `${num(b.rsrp, 1)} dBm`;
      return `<button class="rp-op${i === cur ? ' on' : ''}" data-op="${i}" ${!b || i === cur ? 'disabled' : ''} title="${i === cur ? 'on the map' : 'show this operator'}"><span class="nw-shape" style="color:${st[i].color}">${OP_SHAPES[i]}</span>${esc(o.name.replace(' (KDDI)', '').replace('NTT ', '').replace(' Mobile', ''))}<b>${v}</b></button>`;
    }).join('')}</div>`;
    box.querySelectorAll('.rp-op:not([disabled])').forEach((btn) => (btn.onclick = () => { network.setFilter({ op: +btn.dataset.op }); selectSite(null); runSim(); sim.reprobe = { x: t.x, z: t.z }; }));
  }, 30);
  waterfall(pathEl.querySelector('.rp-wf'), rows, { w: 330, rowH: 27 });
  pathEl.querySelector('.rp-x').onclick = closePath;
  pathEl.querySelector('.rp-steps').onclick = () => explain('spot');
  // every row of the link budget and every value opens its explanation
  pathEl.querySelectorAll('[data-sec]').forEach((n) => {
    const go = () => explain(n.dataset.sec);
    n.addEventListener('click', go);
    n.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  });
  pathEl.hidden = false;
}
// ---------------------------------------------------------------- the context: the area's data and simulation objects
// a drive test's points in the sim frame of the context (the host's projection; Kyoto: parseLog's toX / toZ)
function projectLog(rows) {
  if (!host.project) return;
  for (const r of rows) { const p = host.project(r.lat, r.lon); r.x = p.x; r.z = p.z; }
}
// see the header: the first call takes the objects in; a later one leaves the old area first
function setContext(c = {}, { prefetch: pre = true } = {}) {
  const old = contexts++ ? { network, drive } : null;
  const on = !!network?.visible;
  if (old) {
    multi?.stop(); cov?.clear(); // the old runs stop (nothing of them is stepped again)
    Object.assign(sim, { area: null, waiting: false, error: null, probe: null, path: null, pathView: null, fit: null, fitFor: null, reprobe: null, reveal: false });
    closePath(); closeMethod();
    setSelection([]);
    rflink?.clear();
    network?.setVisible(false); drive?.setVisible(false);
    mastHover = null; mastTip.hidden = true; host.canvas.style.cursor = '';
    fr.covKey = fr.viewKey = undefined;
  }
  ({ cellsData = null, network = null, cov = null, multi = null, rflink = null, drive = null } = c);
  network?.setTheme(night);
  if (old?.network && network) network.setFilter({ op: old.network.filter.op < network.ops.length ? old.network.filter.op : -1, g5: old.network.filter.g5 });
  applyVision();
  if (!old) return;
  // an imported drive test, on the new area's cells
  if (sim.log && drive && cellsData) {
    projectLog(sim.log.rows);
    Object.assign(sim.log, matchLog(sim.log.rows, cellsData));
    drive.set(sim.log.rows);
  }
  if (on && network) {
    network.setVisible(true); drive.setVisible(true);
    network.setDim(sim.scope === 'sites');
    if (pre) prefetch(); // { prefetch: false }: not on this swap (a run still loads what it needs; the host may call prefetch())
  } else if (on) { // no network here: the layer goes off
    document.body.classList.remove('net-on', 'net-focus');
    host.focus?.(false);
    panelEl.hidden = true;
  }
  if (network && !panelEl.hidden) renderNetwork();
  renderCaption(); renderTags();
  host.syncDock?.();
}

// ---------------------------------------------------------------- once a frame
const fr = {}; // the last view request, view key, run state, panel update and frame time
function update(now) {
  network?.update(view);
  drive?.update(view);
  if (cov) {
    // as the camera moves, the tiles that come into view (a run computes only what is asked for)
    // several bands: the next band once one is done; the composite stays as computed (no growing with the view)
    if (multi.active) multi.step();
    else if (cov.tileState && cov.params && network.visible && now - (fr.view || 0) > 300) {
      fr.view = now;
      const t = view.controls.target, vk = `${Math.round(t.x / 60)},${Math.round(t.z / 60)},${Math.round(view.distance() / 150)},${Math.round(view.controls.getAzimuthalAngle() * 12)},${Math.round(view.controls.getPolarAngle() * 12)}`;
      if (vk !== fr.viewKey) { fr.viewKey = vk; cov.requestView(viewRect()); }
    }
    if (cov.state === 'running') {
      view.q.holdUntil = now + 1500; // the render scale holds still while the GPU also simulates
      cov.step(now - (fr.last || now));
    }
    const ck = `${multi.active ? `${multi.state}:${multi.i}` : '-'}|${cov.state}|${cov.loading}`;
    if (ck !== fr.covKey) {
      fr.covKey = ck;
      if (multi.active && multi.state === 'done') { applyMode(); showBeams(); }
      renderNetwork(); renderCaption();
      // the same spot again for the operator just switched to
      if (shown()?.state === 'done' && sim.reprobe) { const r = sim.reprobe; sim.reprobe = null; probeAt(r.x, r.z); }
    }
    else if ((cov.state === 'running' || multi.computing) && now - (fr.ui || 0) > 150) {
      fr.ui = now;
      const bar = panelEl.querySelector('.nw-prog i'), txt = panelEl.querySelector('.nw-prog-t'), area = panelEl.querySelector('.nw-area span');
      if (bar) bar.style.width = `${Math.round(progress() * 100)}%`;
      if (txt) txt.textContent = simProgressText();
      if (area && cov.summary) area.textContent = `${cov.coverageArea().all ? `Computed: ${host.areaName}` : `Computed: the view, ${cov.coverageArea().km2.toFixed(1)} of ${areaKm2()} km²`} · computing ${Math.round(cov.progress() * 100)}%`;
      renderCaption();
    }
  }
  // the host's loading texts given as functions (the Japan mode: the area's build progress): read again while
  // loading, at most every 250 ms, and written only when they changed
  if ((sim.waiting || cov?.loading) && liveTexts() && now - (fr.load || 0) > 250) {
    fr.load = now;
    const txt = panelEl.querySelector('.nw-prog-t'), t = simProgressText();
    if (txt && txt.textContent !== t) txt.textContent = t;
    if (sim.waiting && !capEl.hidden) { const c = text('loadingCaption'); if (capEl.textContent !== c) capEl.innerHTML = `<em>${esc(c)}</em>`; }
  }
  fr.last = now;
  placeTags();
}

// ---------------------------------------------------------------- the canvas's pointer
let hoverRaf = 0;
// what the mast under the pointer is (once a frame)
function pointerMove(e) {
  if (network?.visible && !hoverRaf) hoverRaf = requestAnimationFrame(() => { hoverRaf = 0; hoverMast(e); });
}
function pointerLeave() { mastTip.hidden = true; mastHover = null; }
// a click (not a drag): a mast selects it; else, with a run on the map, the ground or roof under it is probed
function click(e) {
  const site = network?.pick(e.clientX, e.clientY, view.camera);
  if (site) { pickSite(site, e.shiftKey || e.ctrlKey || e.metaKey); mastHover = null; mastTip.hidden = true; return true; }
  if (network?.visible && shown()?.summary) {
    const p = host.pickGround(e.clientX, e.clientY);
    if (p) probeAt(p.x, p.z);
    return true;
  }
  return false;
}

function setTheme(n) { night = n; network?.setTheme(n); }

// ---------------------------------------------------------------- the factory
const overlay = (tag, id, root) => { const e = document.createElement(tag); e.id = id; root.appendChild(e); return e; };
export function createNetworkUI(h) {
  if (host) throw new Error('createNetworkUI: one per page');
  host = h;
  view = h.view;
  panelEl = h.panel;
  night = document.documentElement.dataset.theme === 'night';
  vision = h.vision || h.prefs.get('vision', 'standard');
  patternsPref = h.prefs.get('patterns', null);
  const root = h.overlayRoot || document.body;
  // on the map: the caption, the tags over the chosen masts, the mast tooltip; the path drawer
  capEl = overlay('div', 'rfcap', root);
  capEl.hidden = true;
  tagsEl = overlay('div', 'sitetags', root);
  mastTip = overlay('div', 'masttip', root);
  mastTip.hidden = true;
  pathEl = overlay('section', 'rfpath', root);
  pathEl.hidden = true;
  pathEl.setAttribute('aria-label', 'Radio path');
  if (h.context) setContext(h.context);
  return {
    sim, sel,
    get network() { return network; }, get cov() { return cov; }, get multi() { return multi; },
    get rflink() { return rflink; }, get drive() { return drive; }, get cellsData() { return cellsData; },
    get visible() { return !!network?.visible; },
    panel: panelEl, pathEl, capEl, tagsEl, mastTip,
    setContext, setNetwork, runSim, renderNetwork, renderCaption, renderTags,
    selectSite, pickSite, setSelection, setScope, probeAt, closePath, explain,
    setTheme, visionControls, bindVision, pointerMove, pointerLeave, click, update,
    shown, clearCoverage, viewRect, prefetch,
  };
}
