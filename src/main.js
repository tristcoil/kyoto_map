import * as THREE from 'three';
import { View } from './app/view.js';
import { buildWorld, SETTINGS } from './app/world.js';
import { LIGHTS, sunPosition } from './app/sky.js';
import { SHARED } from './render/shared.js';
import { Labels } from './ui/labels.js';
import { Panel, readPref, writePref, PLURAL } from './ui/panel.js';
import { Quiz } from './ui/quiz.js';
import { Songs } from './ui/songs.js';
import { Stamps } from './ui/stamps.js';
import { Highlighter } from './world/highlight.js';
import { Railway } from './world/trains.js';
import { cityLod } from './world/city.js';
import { landmarksLod } from './world/landmarks.js';
import { RailUI } from './ui/railui.js';
import { esc, fold } from './ui/ruby.js';
import { ICON, hydrateIcons } from './ui/icons.js';
import { buildLanterns } from './world/lanterns.js';
import { CellNetwork, OP_SHAPES, BANDS } from './world/cells.js';
import { Coverage, BANDS as RF_BANDS, OP_BANDS, buildingEntryLoss, MODEL as RF_MODEL, CALIBRATION, VARIABILITY, UPLINK, TDD } from './rf/engine.js';
import { MODES as SIM_MODES, MODE_GROUPS, setSimMode, SIM, VISIONS, VISION, setVision, probeValues } from './rf/display.js';
import { tracePath, bestOfOperator } from './rf/path.js';
import { cqiOf } from './rf/physics.js';
import { profileChart, waterfall } from './ui/charts.js';
import { openMethod, closeMethod, methodOpen } from './ui/method.js';
import { RfLink } from './world/rflink.js';
import { parseLog, matchLog, compare } from './rf/measure.js';
import { TRAFFIC } from './rf/traffic.js';
import { DriveLayer } from './world/drive.js';
import { SEASONS } from './world/trees.js';
import { toX, toZ, toLat, toLon } from './geo.js';
// content modules (written separately; the model still runs without them)
const DATA = import.meta.glob('./data/*.js', { eager: true });
const { CATEGORIES = {}, POIS = [] } = DATA['./data/pois.js'] || {};
const { STREETS = [], STREET_SONGS = [], ADDRESS_GUIDE = null } = DATA['./data/streets.js'] || {};

const $ = (s) => document.querySelector(s);
const params = new URLSearchParams(location.search);
// the interface follows the light: night theme from the start when the model will open at night
document.documentElement.dataset.theme = (params.get('light') || readPref('light', 'day')) === 'night' ? 'night' : 'day';
hydrateIcons();
const loading = $('#loading');
{
  const TIPS = [
    ['Tip', '<b lang="ja">京都</b> means “capital city”: it was Japan\'s capital for over a thousand years, 794–1868.'],
    ['Tip', 'Press <kbd>N</kbd> for night: the windows light up and lanterns glow along Pontochō and Hanamikōji.'],
    ['Tip', 'Open a temple or shrine to collect its red seal in your stamp book, the <span lang="ja">御朱印帳</span>.'],
    ['Did you know', 'Kyoto streets have songs: children learn the order of the avenues with <span lang="ja">まるたけえびす</span>.'],
    ['Tip', 'Click a train to ride along and hear the station announcements in Japanese.'],
    ['Did you know', 'The 大 on Daimonji-yama is set alight every 16 August to send the ancestors\' spirits home.'],
  ];
  const [k, t] = TIPS[Math.floor(Math.random() * TIPS.length)];
  loading.querySelector('.ld-tip').innerHTML = `<span class="ld-k">${k}</span>${t}`;
}
const setProgress = (f, msg) => {
  loading.querySelector('.loading-bar div').style.width = `${Math.round(f * 100)}%`;
  if (msg) loading.querySelector('.loading-msg').textContent = msg;
};

const view = new View($('#scene'));
// Wikipedia links and photos for the places (scripts/fetch-wiki.mjs), loaded while the model builds
const wikiP = fetch(import.meta.env.BASE_URL + 'data/wiki.json').then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
// mobile network base stations (scripts/fetch-cells.mjs)
const cellsP = fetch(import.meta.env.BASE_URL + 'data/cells.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
const world = await buildWorld(view, setProgress, { pois: POIS }).catch((e) => {
  loading.querySelector('.loading-msg').textContent = `Could not load the model data (${e.message}). Run "npm run data" first.`;
  throw e;
});

// ---------------------------------------------------------------- places
const pois = POIS.map((p) => ({ ...p, x: toX(p.lon), z: toZ(p.lat) })).filter((p) => p.x > world.meta.map.x0 && p.x < world.meta.map.x1 && p.z > world.meta.map.z0 && p.z < world.meta.map.z1);
const byId = new Map(pois.map((p) => [p.id, p]));
// lift each pin above whatever stands on it (pagodas, Kyoto Tower), so the label never hides its subject
{
  const hs = SETTINGS.heightScale;
  const KNOWN = { 'kyoto-tower': 175, 'kyoto-station': 78, 'kinkaku-ji': 24, 'kiyomizu-dera': 34 };
  for (const p of pois) {
    let top = KNOWN[p.id] || 0;
    for (const h of world.heritage) {
      if ((h[0] - p.x) ** 2 + (h[1] - p.z) ** 2 > 32 * 32) continue;
      top = Math.max(top, h[9] === 1 ? h[5] * hs * 1.22 : (h[5] + h[6]) * hs);
    }
    p.lift = top;
  }
}
const labels = new Labels($('#labels'), view, world.terrain);
labels.setPois(pois);

// streets: join the curated list with the OSM polylines by name
const streetLines = new Map();
{
  const lines = new Map(world.streets.streets.map((s) => [s.name, s.lines]));
  const list = [];
  for (const meta of STREETS) {
    const ls = (meta.osmNames || [meta.ja]).flatMap((n) => lines.get(n) || []);
    if (ls.length) { list.push({ meta, lines: ls }); streetLines.set(meta.id, ls); }
  }
  labels.setStreets(list);
}
const highlighter = new Highlighter(view.scene, world.terrain, streetLines);
// paper lanterns along the old streets; they light up at night
const lanterns = buildLanterns(world.streets.streets, world.terrain);
view.scene.add(lanterns.group);

// ---------------------------------------------------------------- panels (one at a time, in the left column) and dialogs
const SHEETS = ['#panel', '#song', '#book', '#board', '#traincard', '#quiz', '#network'];
const DIALOGS = ['#railinfo', '#about'];
function closeSheets(except = null) {
  if (except !== '#panel' && current) select(null);
  if (except !== '#song' && !$('#song').hidden) songs.close();
  if (except !== '#book' && !$('#book').hidden) stamps.close();
  if (except !== '#quiz' && quiz.active) quiz.stop();
  if (except !== '#network') $('#network').hidden = true; // the layer itself stays on
  if (railUI) {
    if (except !== '#board' && railUI.boardKey) railUI.closeBoard();
    if (except !== '#traincard' && railUI.follow) railUI.stopFollow();
  }
  syncDock();
}
const openDialog = () => DIALOGS.find((s) => !$(s).hidden);
function closeDialogs() { railUI?.closeInfo(); $('#about').hidden = true; }
// the places list steps aside while a panel is open; a dialog dims the model behind it
{
  const sync = () => {
    document.body.classList.toggle('sheet-open', SHEETS.some((s) => !$(s).hidden));
    $('#scrim').hidden = !openDialog();
  };
  const mo = new MutationObserver(sync);
  for (const s of [...SHEETS, ...DIALOGS]) mo.observe($(s), { attributes: true, attributeFilter: ['hidden'] });
  $('#scrim').addEventListener('click', closeDialogs);
}
// the left column covers part of the model: things are framed in the part of the screen it leaves free
function frameShift(t, dist) {
  if (window.innerWidth < 760) return t;
  const px = ($('#side').offsetWidth + 16) / 2;
  const k = (px / window.innerWidth) * 2 * Math.tan(THREE.MathUtils.degToRad(view.camera.fov) / 2) * view.camera.aspect;
  const th = view.controls.getAzimuthalAngle();
  return t.add(new THREE.Vector3(Math.cos(th), 0, -Math.sin(th)).multiplyScalar(-dist * k));
}

// ---------------------------------------------------------------- trains
const railData = await fetch(import.meta.env.BASE_URL + 'data/rail.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
let railway = null, railUI = null;
let railOn = params.get('trains') !== '0' && readPref('trains', true);
if (railData) {
  railway = new Railway(view.scene, world.terrain, railData);
  railUI = new RailUI({
    railway, view, bar: $('#railbar'), board: $('#board'), card: $('#traincard'), info: $('#railinfo'), labelsRoot: $('#labels'),
    onFollowStart: () => closeSheets('#traincard'),
    onInfo: () => { $('#about').hidden = true; },
  });
  const openBoard = railUI.openBoard.bind(railUI);
  railUI.openBoard = (...a) => { closeSheets('#board'); openBoard(...a); };
  if (params.get('t') || params.get('date')) {
    // ?t=HH:MM&date=YYYY-MM-DD — start the simulation at a given Kyoto time (and day: weekday or holiday timetable)
    const [h, mi] = (params.get('t') || '08:00').split(':').map(Number);
    const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(params.get('date') || '');
    const dayStart = dm ? Date.UTC(+dm[1], +dm[2] - 1, +dm[3]) - 9 * 3600e3 : railUI.day().dayStartMs;
    railUI.setClock({ live: false, speed: 1, paused: false, simMs: dayStart + (h * 60 + (mi || 0)) * 60e3 + (h < 3 ? 86400e3 : 0) });
  }
}
function setRail(on, { save = true } = {}) {
  railOn = on && !!railway;
  if (railway) {
    railway.setVisible(railOn);
    $('#railbar').hidden = !railOn;
    if (!railOn) { railUI.stopFollow(); railUI.closeBoard(); railUI.updateStationLabels(false); }
    if (save) writePref('trains', railOn);
  }
  document.body.classList.toggle('no-rail', !railOn);
  syncDock();
}

// ---------------------------------------------------------------- place cards and stamps
const panel = new Panel($('#panel'), CATEGORIES, await wikiP);
const stamps = new Stamps($('#book'), $('#m-stamps .m-count'), { pois, categories: CATEGORIES, onPick: (p) => select(p) });
stamps.onClose = () => syncDock();
let current = null;
function select(p, { fly = true } = {}) {
  if (p) closeSheets('#panel');
  current = p;
  labels.selected = p ? p.id : null;
  if (!p) { panel.hide(); setHash(''); return; }
  const same = pois.filter((q) => q.category === p.category);
  panel.show(p, { index: same.indexOf(p), total: same.length });
  // collect the seal (after a short beat, so it lands once the card is open)
  const fresh = !stamps.has(p.id);
  const drop = (still) => {
    const head = $('#panel .pc-title');
    if (!head) return;
    const s = document.createElement('div');
    s.className = `stamp-drop${still ? ' still' : ''}`;
    s.innerHTML = stamps.sealHtml(p, true);
    head.prepend(s);
  };
  if (fresh) setTimeout(() => { if (current === p) { stamps.stamp(p); drop(false); } }, 700);
  else drop(true);
  if (fly) flyToPoi(p);
  setHash(p.id);
}
function flyToPoi(p) {
  const y = world.terrain.surfaceY(p.x, p.z);
  const dist = p.category === 'district' || p.category === 'nature' ? 1500 : 850;
  // frame the place where the interface leaves the model free: right of the left column on wide screens,
  // above the bottom sheet on phones
  const th = view.controls.getAzimuthalAngle();
  const fwd = new THREE.Vector3(-Math.sin(th), 0, -Math.cos(th));
  const t = new THREE.Vector3(p.x, y, p.z);
  if (window.innerWidth < 760) t.addScaledVector(fwd, -dist * 0.27);
  else frameShift(t, dist);
  view.flyTo(t, { distance: dist, polar: 0.95 });
}
panel.onClose = () => select(null);
panel.onNav = (d) => {
  if (!current) return;
  const same = pois.filter((q) => q.category === current.category);
  select(same[(same.indexOf(current) + d + same.length) % same.length]);
};

const quiz = new Quiz($('#quiz'), {
  pois, labels, wiki: panel.wiki,
  onFly: (p) => { flyToPoi(p); labels.selected = p.id; },
  onEnd: () => { labels.selected = current?.id ?? null; syncDock(); },
});
labels.onPick = (p) => (quiz.active ? quiz.pick(p) : select(p));

const songs = new Songs($('#song'), {
  songs: STREET_SONGS, streets: STREETS, guide: ADDRESS_GUIDE, highlighter, view, terrain: world.terrain,
  onClose: () => syncDock(),
});

// ---------------------------------------------------------------- places: category filters (the key to the dot colours) and the list
const picked = new Set(); // categories shown on the model and in the list; none picked = all
const CATS = Object.keys(CATEGORIES).filter((k) => pois.some((p) => p.category === k));
const SHORT = { castle: 'Palaces', street: 'Streets' };
function renderPlaces() {
  const box = $('#legend');
  box.querySelectorAll('.chip').forEach((b) => b.setAttribute('aria-pressed', String(picked.has(b.dataset.cat))));
  const shown = CATS.filter((k) => !picked.size || picked.has(k));
  const n = pois.filter((p) => shown.includes(p.category)).length;
  box.querySelector('.lg-count').textContent = picked.size ? `${n} of ${pois.length}` : String(pois.length);
  box.querySelector('.lg-list').innerHTML = shown.map((k) => {
    const list = pois.filter((p) => p.category === k).sort((a, b) => (a.rank || 2) - (b.rank || 2) || a.romaji.localeCompare(b.romaji));
    return `<li class="lg-group"><span>${esc(PLURAL[k] || CATEGORIES[k].label)}</span><span>${list.length}</span></li>${list.map((p) => `<li><button class="lg-item c-${k}" data-id="${p.id}"><i class="dot"></i><span class="li-ja" lang="ja">${esc(p.ja)}</span><span class="li-ro">${esc(p.romaji)}</span>${stamps.has(p.id) ? `<span class="li-got" title="Seal collected">${ICON.check}</span>` : ''}</button></li>`).join('')}`;
  }).join('');
  labels.filter = picked.size ? picked : null;
}
{
  const box = $('#legend');
  box.querySelector('.lg-chips').innerHTML = CATS.map((k) => `<button class="chip c-${k}" data-cat="${k}" aria-pressed="false"><i></i>${esc(SHORT[k] || PLURAL[k] || CATEGORIES[k].label)}</button>`).join('');
  box.querySelectorAll('.chip').forEach((b) => (b.onclick = () => {
    const k = b.dataset.cat;
    if (picked.has(k)) picked.delete(k); else picked.add(k);
    renderPlaces();
  }));
  const list = box.querySelector('.lg-list');
  list.addEventListener('click', (e) => { const b = e.target.closest('.lg-item'); if (b) select(byId.get(b.dataset.id)); });
  // pointing at a place in the list brings its name up on the model
  list.addEventListener('pointerover', (e) => { labels.hoverId = e.target.closest('.lg-item')?.dataset.id ?? null; });
  list.addEventListener('pointerleave', () => { labels.hoverId = null; });
  const head = box.querySelector('.lg-head');
  const setOpen = (o) => {
    box.classList.toggle('closed', !o);
    head.setAttribute('aria-expanded', String(o));
    document.body.classList.toggle('legend-open', o);
    writePref('places', o);
  };
  setOpen(readPref('places', false));
  head.onclick = () => setOpen(box.classList.contains('closed'));
  renderPlaces();
}

// ---------------------------------------------------------------- search
{
  const input = $('#search'), list = $('#search-results');
  let results = [], active = 0;
  const render = () => {
    const q = input.value.trim();
    list.innerHTML = results.length
      ? results.map((p, i) => `<li role="option" class="${i === active ? 'active' : ''}" data-id="${p.id}"><span class="dot c-${p.category}"></span><span lang="ja">${esc(p.ja)}</span><span class="ro">${esc(p.romaji)}</span><span class="en">${esc(CATEGORIES[p.category]?.label || '')}</span></li>`).join('')
      : q ? `<li class="none">No places match “${esc(q)}”</li>` : '';
    list.classList.toggle('open', !!q && document.activeElement === input);
  };
  input.addEventListener('input', () => {
    const q = fold(input.value.trim());
    active = 0;
    if (!q) { results = []; render(); return; }
    const score = (p) => {
      const fields = [p.ja, p.kana, p.romaji, p.en, p.literal, CATEGORIES[p.category]?.label].map(fold);
      if (fields.some((f) => f.startsWith(q))) return 2;
      if (fields.some((f) => f.includes(q))) return 1;
      return 0;
    };
    results = pois.map((p) => [p, score(p)]).filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1] || a[0].rank - b[0].rank).slice(0, 8).map(([p]) => p);
    render();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { active = Math.min(active + 1, results.length - 1); render(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = Math.max(active - 1, 0); render(); e.preventDefault(); }
    else if (e.key === 'Enter' && results[active]) { select(results[active]); input.value = ''; results = []; render(); input.blur(); }
    else if (e.key === 'Escape') { input.value = ''; results = []; render(); input.blur(); }
  });
  // the list keeps the focus in the field; leaving the field folds the list away
  list.addEventListener('pointerdown', (e) => e.preventDefault());
  input.addEventListener('blur', () => list.classList.remove('open'));
  input.addEventListener('focus', render);
  list.addEventListener('click', (e) => {
    const li = e.target.closest('li[data-id]');
    if (!li) return;
    select(byId.get(li.dataset.id));
    input.value = ''; results = []; render();
  });
}

// ---------------------------------------------------------------- world state
let season = params.get('season') || readPref('season', 'summer');
if (!SEASONS[season]) season = 'summer';
let lightMode = params.get('light') || readPref('light', 'day');
if (!LIGHTS[lightMode]) lightMode = 'day';
let dayMode = readPref('dayMode', 'day'); // where the day/night switch goes back to (day, golden hour or Kyoto time)
if (!LIGHTS[dayMode] || dayMode === 'night') dayMode = 'day';
let sunAz = readPref('sunAz', 300);
let photo = false;
labels.showStreets = params.get('streets') === '1' || readPref('streets', false);

// what is open and on: the mode tabs, the photo button, the layer switches
function syncDock() {
  const sel = (id, v) => $(id).setAttribute('aria-selected', String(!!v));
  const songOn = !$('#song').hidden, quizOn = quiz.active, bookOn = !$('#book').hidden;
  sel('#m-songs', songOn);
  sel('#m-quiz', quizOn);
  sel('#m-stamps', bookOn && stamps.view === 'seals');
  sel('#m-kanji', bookOn && stamps.view === 'kanji');
  sel('#m-explore', !songOn && !quizOn && !bookOn);
  $('#m-songs').hidden = !STREET_SONGS.length;
  $('#photo-btn').classList.toggle('on', photo);
  if (openPop === $('#pop-layers')) renderLayers();
}

// ---------------------------------------------------------------- popovers: hang under the top bar
let openPop = null, openBtn = null;
function closePop() {
  if (!openPop) return;
  openPop.hidden = true;
  openBtn?.classList.remove('open');
  openBtn?.setAttribute('aria-expanded', 'false');
  openPop = openBtn = null;
}
function togglePop(id, btn, render) {
  const pop = $(id);
  const was = openPop === pop;
  closePop();
  if (was) return;
  render?.();
  pop.hidden = false;
  openPop = pop; openBtn = btn;
  btn.classList.add('open');
  btn.setAttribute('aria-expanded', 'true');
  const r = (btn.closest('#topbar') || btn).getBoundingClientRect();
  pop.style.top = `${Math.round(r.bottom + 8)}px`;
  pop.style.left = `${Math.round(Math.max(8, r.right - pop.offsetWidth))}px`;
}
document.addEventListener('pointerdown', (e) => {
  if (openPop && !openPop.contains(e.target) && !openBtn?.contains(e.target)) closePop();
});

// ---------------------------------------------------------------- mobile network: sites, sectors, a coverage proxy, and the simulation
const cellsData = await cellsP;
const network = cellsData ? new CellNetwork(view.scene, world.terrain, cellsData, world.tmesh.children[0].material.userData.uniforms) : null;
network?.setTheme(document.documentElement.dataset.theme === 'night');
const drive = network ? new DriveLayer(view.scene, world.terrain) : null; // imported drive-test points
const rflink = network ? new RfLink(view.scene, world.terrain) : null; // a radio path and a site's beams in 3D
// colour vision: palettes for the network layers (rf/display.js VISIONS), and outlines + hatching so that colour
// never carries a class alone. patternsPref null = automatic (on with every palette but the standard one).
let vision = params.get('vision') || readPref('vision', 'standard');
let patternsPref = readPref('patterns', null);
function applyVision() {
  setVision(vision, patternsPref);
  network?.redraw();
  drive?.recolor();
}
applyVision();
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
    writePref('vision', vision); writePref('patterns', null);
    applyVision(); rerender();
  }));
  root.querySelector('[data-set=patterns]').onclick = () => { patternsPref = !VISION.patterns; writePref('patterns', patternsPref); applyVision(); rerender(); };
}
// a legend swatch; the worst class is hatched when patterns are on, as on the map (light ink on a dark fill)
const darkFill = (h) => { const c = new THREE.Color(h); return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b < 0.18; }; // linear RGB, as in the shader
const hatchCls = (c, i) => (i === 5 && VISION.patterns ? (darkFill(c) ? 'hatch hatch-light' : 'hatch') : '');
const swatch = (c, i) => `<i class="${hatchCls(c, i)}" style="background-color:${c}"></i>`;
const cov = network ? new Coverage(view.renderer, world, cellsData) : null;
// load: share busy in every cell, or 'time' (traffic model at `hour`); log: an imported drive test, fit: its
// comparison with the current run
const sim = { band: null, mode: 1, bel: 'low', load: 0.5, hour: 22, only5g: true, error: null, probe: null, path: null, log: null, logError: null, fit: null, fitFor: null, opened: false };
const fmtYM = (v) => `${Math.floor(v / 100)}-${String(v % 100).padStart(2, '0')}`;
const num = (v, d = 0) => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`; // with a real minus sign
// the network on its own: names, streets and trains step aside while it is shown ("RAN only")
let netPrev = null;
function setNetwork(on) {
  if (!network) return;
  network.setVisible(on);
  drive.setVisible(on);
  document.body.classList.toggle('net-on', on);
  document.body.classList.toggle('net-focus', on);
  if (on && !netPrev) {
    netPrev = { places: labels.showPlaces, streets: labels.showStreets, rail: railOn };
    labels.showPlaces = false; labels.showStreets = false;
    setRail(false, { save: false });
  } else if (!on && netPrev) {
    labels.showPlaces = netPrev.places; labels.showStreets = netPrev.streets;
    setRail(netPrev.rail, { save: false });
    netPrev = null;
  }
  if (on) {
    // the first time: one operator (docomo, the largest) and its simulation straight away, so the map shows the
    // signal rather than bare masts
    const first = !sim.opened;
    sim.opened = true;
    if (first && network.filter.op < 0) network.setFilter({ op: 0 });
    closeSheets('#network'); renderNetwork(); $('#network').hidden = false;
    if (first && cov?.supported && cov.state === 'idle') requestAnimationFrame(() => runSim());
  } else { $('#network').hidden = true; selectSite(null); closePath(); rflink?.clear(); cov?.clear(); closeMethod(); }
  renderCaption();
  syncDock();
}
// one operator's network on one band, or one site alone (site: its index)
function runSim({ site = null } = {}) {
  const op = site !== null ? network.sites[site].op : network.filter.op;
  if (op < 0) return;
  const bands = OP_BANDS[network.ops[op].key];
  if (!sim.band || !bands[sim.band]) sim.band = 'b1' in bands ? 'b1' : Object.keys(bands)[0];
  sim.error = null; sim.probe = null; sim.path = null; sim.fit = null; sim.fitFor = null;
  closePath();
  try {
    cov.start({ op, band: sim.band, bel: sim.bel, only5g: sim.only5g, load: sim.load, hour: sim.hour, site, view: viewRect() });
    network.setCoverage(false);
    if (!modeAvailable(sim.mode, site !== null, sim.load === 'time' && site === null)) sim.mode = 1;
    setSimMode(sim.mode);
  } catch (e) { sim.error = e.message; }
  renderNetwork();
}
// the part of the map under the camera (a world rectangle with a margin): computed first, more as the camera moves
const _ray = new THREE.Raycaster(), _ndc = new THREE.Vector2(), _ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), _hit = new THREE.Vector3();
function viewRect(margin = 300) {
  const t = view.controls.target, reach = Math.max(2500, 2.5 * view.distance());
  _ground.constant = -t.y;
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const nx of [-1, -0.5, 0, 0.5, 1]) for (const ny of [-1, -0.5, 0, 0.5, 1]) {
    _ray.setFromCamera(_ndc.set(nx, ny), view.camera);
    if (!_ray.ray.intersectPlane(_ground, _hit)) continue; // above the horizon
    let dx = _hit.x - t.x, dz = _hit.z - t.z;
    const d = Math.hypot(dx, dz);
    if (d > reach) { dx *= reach / d; dz *= reach / d; }
    x0 = Math.min(x0, t.x + dx); x1 = Math.max(x1, t.x + dx); z0 = Math.min(z0, t.z + dz); z1 = Math.max(z1, t.z + dz);
  }
  if (!Number.isFinite(x0)) { x0 = t.x - reach; x1 = t.x + reach; z0 = t.z - reach; z1 = t.z + reach; }
  return { x0: x0 - margin, z0: z0 - margin, x1: x1 + margin, z1: z1 + margin, cx: t.x, cz: t.z };
}
// re-run with the panel's settings when one changes, once the layer has shown coverage (cheap: the view only,
// and runs seen before come back from the cache)
function rerun() { if (sim.opened && network.filter.op >= 0 && cov.state !== 'idle') runSim(); else renderNetwork(); }
const HOURS = [[3, 'Small hours'], [8, 'Morning rush'], [12, 'Lunch'], [18, 'Evening'], [22, 'Late evening, the daily peak']];
const hh = (h) => `${h}:00`;
const deg = (rad) => Math.round((rad * 180) / Math.PI + 360) % 360;
// a mode can be shown: alone (one site) only the modes that need no other cells; the load only with traffic
function modeAvailable(k, alone, traffic) {
  const M = SIM_MODES[k];
  if (alone) return !!M.site;
  return !M.traffic || traffic;
}
// the run on screen was made with the panel's current settings (apart from the load)
const sameRun = (f) => cov.params && cov.params.site === null && cov.params.op === f.op && cov.params.band === sim.band && cov.params.bel === sim.bel && cov.params.only5g === sim.only5g;
function simProgressText() {
  if (cov.loading) return 'Loading the 5 m terrain and surveyed buildings';
  if (!cov.params) return '';
  const n = `${cov.secs.length.toLocaleString('en')} antenna${cov.secs.length === 1 ? '' : 's'}`, pc = `${Math.round(cov.progress() * 100)}%`;
  if (cov.params.site !== null) return `One site alone: ${n}, ${pc}`;
  if (cov.params.load === 'time') return cov.pass === 1 ? `Pass 1 of 2, the whole map: who serves where, ${pc}` : `Pass 2 of 2: interference at ${hh(cov.params.hour)}, ${pc}`;
  return `${network.ops[cov.params.op].name.replace(' (KDDI)', '')}: ${n}, ${cov.coverageArea().all ? 'the whole map' : 'the view'} ${pc}`;
}
// on the map: which operator and band the coverage shows, and whether it is still computing
const capEl = document.createElement('div');
capEl.id = 'rfcap';
capEl.hidden = true;
document.body.appendChild(capEl);
function renderCaption() {
  const on = network?.visible && cov && cov.params && (cov.state === 'running' || cov.state === 'done') && !cov.loading;
  capEl.hidden = !on;
  if (!on) return;
  const o = network.stats()[cov.params.op], alone = cov.params.site !== null;
  capEl.innerHTML = `<span class="nw-shape" style="color:${o.color}">${OP_SHAPES[cov.params.op]}</span><b>${esc(o.name.replace(' (KDDI)', ''))}</b><span>${esc(RF_BANDS[cov.params.band].label)}</span><span>${esc(SIM_MODES[sim.mode].label)}</span>${alone ? '<span>one site alone</span>' : ''}${cov.state === 'running' ? `<em>computing ${Math.round(cov.progress() * 100)}%</em>` : ''}`;
}
// what a mode's legend should add: the assumptions behind the numbers
function modeNote(mode) {
  const b = RF_BANDS[cov.params.band], p = cov.params, alone = p.site !== null;
  const load = alone ? 'no other cells (the site alone)' : p.load === 'time' ? `each antenna's own load at ${hh(p.hour)}` : `${Math.round(p.load * 100)}% load`;
  const sg = cov.sigma;
  switch (SIM_MODES[mode].key) {
    case 'rsrp': return `Received power of the best cell's reference signal, per 15 kHz resource element. ${alone ? 'Only this site transmits: every shadow behind a hill or building shows.' : 'Indoors means the ground floor.'}`;
    case 'sinr': return alone ? 'Signal to noise only: no other cells transmit.' : `Best server against all other cells at ${load}, plus noise.`;
    case 'rsrq': return `RSRP over the total power in a resource block (RSSI) on the reference-signal symbols: the serving cell, every other cell's reference signals and its data at ${load}, and noise. UE reporting range −19.5 to −3 dB.`;
    case 'modulation': return 'The highest modulation the SINR supports at 10% block errors (CQI table 1: QPSK from −6.7 dB, 16QAM from 5.9 dB, 64QAM from 11.7 dB; 256QAM from ~22.7 dB, where its lowest rate matches 64QAM\'s highest).';
    case 'overlap': return `How many other cells arrive within 6 dB of the best: where several do, phones hand over back and forth and interfere ("pilot pollution", from four).`;
    case 'distance': return `How far the serving mast is. Cells serving from several kilometres away overshoot: their signal travels past nearer sites${alone ? '' : ', and it is where tilts are adjusted'}.`;
    case 'speed': return `One user's share of the carrier (1 − the serving antenna's load), from the SINR: 0.75 × Shannon up to 256QAM, ${b.nr ? '4' : '2'} MIMO layers above 12 dB${b.tdd ? '; on this TDD band the downlink has 74% of the time' : ''}.`;
    case 'reliability': return `Chance of at least −110 dBm at a random spot, from the best or the second cell. Shadowing and model error σ ${sg.out.toFixed(1)} dB outdoors, ${sg.in.toFixed(1)} dB indoors${sg.measured ? ' (σ from your drive test)' : ''}; correlation 0.5 between masts.`;
    case 'uplink': return `The phone at ${UPLINK.ue} dBm (power class 3); base-station noise figure ${UPLINK.nf} dB + ${(SIM.uSimUl.value.z - UPLINK.nf).toFixed(1)} dB interference rise at ${load}${b.tdd ? '; uplink 23% of the time on this TDD band' : ''}.`;
    case 'load': return `Share of the serving antenna's radio resources in use at ${hh(p.hour)}: traffic of the people in the buildings it serves (PLATEAU floor area by use, weekday profiles), per unit of spectral efficiency. Relative: a typical antenna is ${Math.round(TRAFFIC.peak * 100)}% busy at its busiest hour.`;
    case 'cause': return 'For the best cell: line of sight when the losses beyond free space stay under 6 dB; otherwise the largest of the terrain diffraction, the buildings\' excess and the foliage loss. Click a spot to see its path.';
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
  return `<h3>Drive test</h3>${body}`;
}
// the legend of the mode on screen
function legendHtml(m, done) {
  const alone = done && cov.params.site !== null;
  if (m.causes) {
    const C = VISIONS[VISION.key].cause;
    return `<div class="nw-legend"><div class="nw-legend-t">${m.label}</div><div class="nw-ramp nw-ramp-cause">${m.causes.map((n, i) => `<span>${swatch(C[i], 0)}${n}</span>`).join('')}<span>${swatch(VISIONS[VISION.key].signal[5], 5)}No service</span></div>${done ? `<p class="nw-fine">${modeNote(12)} <button class="nw-link nw-how" data-sec="city">How it is computed</button></p>` : ''}</div>`;
  }
  if (!m.colors) return `<div class="nw-legend"><div class="nw-legend-t">${alone ? 'Each colour is one of the site\'s antennas; darker lines are where the serving antenna changes.' : 'Each colour is one sector; darker lines are the borders between cells (where phones hand over).'}</div><div class="nw-ramp nw-ramp-one"><span>${swatch(VISIONS[VISION.key].signal[5], 5)}No service (below −120 dBm)</span></div></div>`;
  const how = done ? ` <button class="nw-link nw-how" data-sec="${MODE_SECTION[m.key] === 'spot' && !sim.path ? 'overview' : MODE_SECTION[m.key]}">How it is computed</button>` : '';
  const cls = m.classes || [0, 1, 2, 3, 4, 5];
  return `<div class="nw-legend"><div class="nw-legend-t">${m.label}${m.unit ? ` (${m.unit})` : ''}</div><div class="nw-ramp" style="grid-template-columns:repeat(${cls.length},1fr)">${cls.map((i) => `<span>${swatch(m.colors[i], i)}${m.names[i]}<small>${m.ranges ? '' : i < 5 ? `≥ ${num(m.edges[i])}` : `< ${num(m.edges[4])}`}</small></span>`).join('')}</div>${done ? `<p class="nw-fine">${modeNote(+Object.keys(SIM_MODES).find((k) => SIM_MODES[k] === m))}${how}</p>` : ''}</div>`;
}
function simSection(f) {
  if (!cov) return '';
  if (!cov.supported) return '<h3>Coverage simulation</h3><p class="nw-hint">This browser cannot run the simulation (no float render targets).</p>';
  const running = cov.state === 'running' && !cov.summary, done = !!cov.summary && (cov.state === 'done' || cov.state === 'running');
  const alone = done && cov.params.site !== null;
  if (f.op < 0 && !alone) return `<h3>Coverage simulation</h3><p class="nw-hint">Coverage is computed one operator at a time (each has its own frequencies and masts): choose an operator above, or click a mast and simulate it alone.</p>${driveSection(false)}`;
  const opIdx = alone ? network.sites[cov.params.site].op : f.op;
  const opKey = network.ops[opIdx].key, bands = OP_BANDS[opKey];
  if (!sim.band || !bands[sim.band]) sim.band = 'b1' in bands ? 'b1' : Object.keys(bands)[0];
  const b = RF_BANDS[sim.band];
  const A = done ? cov.coverageArea() : null, more = cov.state === 'running' && cov.summary;
  const sum = done ? cov.summary : null;
  if (done && !modeAvailable(sim.mode, alone, !!cov.loads)) { sim.mode = 1; setSimMode(1); }
  if (done && sim.log && sim.fitFor !== cov.t0) { sim.fit = compare(cov, sim.log.rows); sim.fitFor = cov.t0; }
  const bar = (counts, names, colors) => {
    const n = counts.reduce((a, c) => a + c, 0) || 1;
    return `<div class="nw-bar">${counts.map((c, i) => (c ? `<i class="${hatchCls(colors[i], i)}" style="width:${(100 * c) / n}%;background-color:${colors[i]}" title="${names[i]}: ${Math.round((100 * c) / n)}%"></i>` : '')).join('')}</div>`;
  };
  const m = SIM_MODES[sim.mode];
  const pct = (counts, k) => Math.round((100 * counts.slice(0, k).reduce((a, c) => a + c, 0)) / (counts.reduce((a, c) => a + c, 0) || 1));
  const pr = sim.probe;
  let probe = '';
  if (pr) {
    const sv = pr.server;
    probe = `<div class="nw-probe"><b>${pr.indoor ? 'Indoors here' : 'Outdoors here'}</b>: RSRP ${num(pr.rsrp)} dBm${alone ? '' : `, SINR ${num(pr.sinr, 1)} dB`}. Served by ${sv.omni ? 'a lone cell (direction unknown)' : `the antenna pointing ${deg(sv.az)}°`} on a mast ${Math.round(Math.hypot(sv.x - pr.cx, sv.z - pr.cz))} m away. <button class="nw-link nw-path-open">The path and its link budget</button></div>`;
  }
  const modeBtn = (k) => `<button data-mode="${k}" class="${sim.mode === k ? 'on' : ''}" ${done && !modeAvailable(k, alone, !!cov.loads) ? 'disabled' : ''}>${SIM_MODES[k].short}</button>`;
  const L = sum?.load;
  const areaLine = done && !alone && cov.params.load !== 'time' ? `<div class="nw-area"><span>${A.all ? 'Computed: the whole map' : `Computed: the view, ${A.km2.toFixed(1)} of 178 km²`}${more ? ` · computing ${Math.round(cov.progress() * 100)}%` : ''}</span>${!A.all && !more ? '<button class="nw-link nw-all">Compute the whole map</button>' : ''}</div>` : '';
  return `
    <h3>Coverage simulation</h3>
    <p class="nw-fine">Radio propagation from every antenna over the surveyed terrain and buildings, on one frequency band, every 10 m.</p>
    <div class="nw-bands">${Object.entries(bands).map(([k, name]) => `<button class="chip nw-band" data-band="${k}" aria-pressed="${k === sim.band}">${RF_BANDS[k].label}<em>${name}</em></button>`).join('')}</div>
    <div class="set-row"><div class="set-label">Buildings</div><div class="seg"><button data-bel="low" class="${sim.bel === 'low' ? 'on' : ''}">Traditional</button><button data-bel="high" class="${sim.bel === 'high' ? 'on' : ''}">Modern glass</button></div></div>
    <div class="set-row"><div class="set-label">Load</div><div class="seg">${[0.25, 0.5, 0.8].map((l) => `<button data-load="${l}" class="${sim.load === l ? 'on' : ''}">${l * 100}%</button>`).join('')}<button data-load="time" class="${sim.load === 'time' ? 'on' : ''}" ${cov.use === null ? 'disabled' : ''}>By hour</button></div></div>
    ${sim.load === 'time' ? `<div class="set-row set-stack"><div class="seg seg-hours">${HOURS.map(([h, name]) => `<button data-hour="${h}" class="${sim.hour === h ? 'on' : ''}" title="${name}">${hh(h)}</button>`).join('')}</div><div class="set-note">Each antenna's load from the people in the buildings it serves at that hour: homes overnight, offices and schools by day.</div></div>` : ''}
    ${b.nr ? `<button class="set-row nw-5g" role="switch" aria-checked="${sim.only5g}"><span class="set-label">Only where 5G was seen</span><span class="switch" aria-checked="${sim.only5g}"></span></button>` : ''}
    ${running || cov.loading ? `<div class="nw-run-row"><div class="nw-prog"><i style="width:${Math.round(cov.progress() * 100)}%"></i></div><span class="nw-prog-t">${simProgressText()}</span></div>`
      : `<div class="nw-run-row">${done ? `${alone ? '<button class="btn primary nw-run">Back to the whole network</button>' : ''}<button class="btn nw-clear">Hide coverage</button>` : '<button class="btn primary nw-run">Show coverage</button>'}</div>${areaLine}`}
    ${sim.error ? `<p class="nw-hint">${esc(sim.error)}</p>` : ''}
    ${done ? `
      ${alone ? `<p class="nw-fine"><b>One site alone.</b> Only the antennas of the selected mast transmit, so its full reach shows, with every shadow behind hills and buildings.</p>` : ''}
      <div class="nw-modegrid">${MODE_GROUPS.map(([name, ks]) => `<span class="nw-mg">${name}</span><div class="seg seg-4">${ks.map(modeBtn).join('')}</div>`).join('')}</div>
      ${legendHtml(m, true)}
      ${probe || '<p class="nw-fine">Click the ground: the path from the serving antenna to that spot, with its profile and link budget.</p>'}
      <div class="nw-stats">
        ${A && !A.all && !alone ? '<p class="nw-fine">In the computed area:</p>' : ''}
        <div class="nw-stat"><span>Streets</span>${bar(sum.outdoor, SIM_MODES[1].names, SIM_MODES[1].colors)}<em>${pct(sum.outdoor, 3)}% at −100 dBm or better</em></div>
        <div class="nw-stat"><span>Indoors</span>${bar(sum.indoor, SIM_MODES[1].names, SIM_MODES[1].colors)}<em>${pct(sum.indoor, 3)}% at −100 dBm or better</em></div>
        <p class="nw-fine">${RF_BANDS[cov.params.band].label}, ${cov.secs.length.toLocaleString('en')} antenna${cov.secs.length === 1 ? '' : 's'}, building entry loss ${cov.bel.toFixed(0)} dB${!alone && sum.sinrMedian !== null ? `, median street SINR ${sum.sinrMedian.toFixed(1)} dB at ${cov.params.load === 'time' ? hh(cov.params.hour) : `${Math.round(cov.params.load * 100)}% load`}` : ''}. Computed in ${(cov.ms / 1000).toFixed(1)} s${cov.params.load === 'time' && !alone ? ' (two passes)' : ''}.</p>
        ${L ? `<p class="nw-fine"><b>Traffic at ${hh(L.hour)}.</b> The median antenna is ${Math.round(L.median * 100)}% busy; ${L.over80.toLocaleString('en')} of ${L.n.toLocaleString('en')} at 80% or more${L.full ? `, ${L.full.toLocaleString('en')} full` : ''}.${L.unserved > 0.005 ? ` ${(L.unserved * 100).toFixed(1)}% of the floor area has no usable signal on this band.` : ''}</p>` : ''}
        ${sum.check.n ? `<p class="nw-fine"><b>Check against the measurements.</b> Around ${sum.check.n.toLocaleString('en')} measured cell centres, the simulated dominant site is the measured cell's own site ${Math.round(sum.check.areaSite * 100)}% of the time (the plain guess "the nearest site serves": ${Math.round(sum.check.nearest * 100)}%); right at the centre the best server is that very cell ${Math.round(sum.check.same * 100)}% of the time, one of the two best ${Math.round(sum.check.top2 * 100)}%. Not a fully independent test: the antenna positions and directions were estimated from the same measurements, and there are no signal-strength readings to compare levels with (import a drive test below for that).</p>` : ''}
      </div>` : ''}
    ${driveSection(done)}
    <div class="nw-run-row nw-method-row"><button class="btn nw-method-open">How the simulation works</button><span class="nw-fine">Every formula, with figures</span></div>`;
}
// the bands an imported drive test saw on a site's antennas
function measuredBands(site) {
  const B = sim.log?.bands;
  if (!B?.size) return '';
  const set = new Set();
  for (const t of site.secs) B.get(t.i)?.forEach((k) => set.add(k));
  return [...set].map((k) => RF_BANDS[k]?.label).filter(Boolean).join(' · ');
}
// a site's modelled antennas (height, tilt, beam) on the panel's band, once the survey data is loaded
function siteAntennas(s) {
  if (!cov?.surface) return null;
  if (cov.secs?.length && cov.params?.op === s.op && cov.params.band === sim.band) {
    const own = cov.secs.filter((t) => t.site === s.i);
    if (own.length) return own;
  }
  try { return cov.sectors(s.op, sim.band || 'b1', { only5g: false, site: s.i }); } catch { return null; }
}
function siteCard(s, st) {
  const op = st[s.op], ants = siteAntennas(s);
  const alone = cov?.state === 'done' && cov.params.site === s.i;
  const S = alone ? cov.summary.site : null;
  const km2 = (a) => (a / 1e6).toFixed(a < 1e5 ? 3 : 2);
  const share = (b, k) => (b.n ? `${Math.round((100 * b[k]) / b.n)}%` : '–');
  return `
    <div class="nw-site">
      <div class="nw-site-head"><span class="nw-shape" style="color:${op.color}">${OP_SHAPES[s.op]}</span><b>${esc(op.name)}</b><span lang="ja">${esc(op.ja)}</span><button class="x nw-unsel" aria-label="Clear" data-tip="Clear">${ICON.close}</button></div>
      <dl>
        <dt>eNodeB</dt><dd>${s.enb} · TAC ${s.tac}</dd>
        <dt>Sectors</dt><dd>${s.nsec === 1 ? 'one cell seen (direction unknown)' : s.secs.map((t) => (t.az >= 0 ? `${t.az}°` : '?')).join(' · ')}</dd>
        <dt>Carriers</dt><dd>${s.secs.map((t) => t.layers).join(' · ')} per sector${s.g5 ? ' · 5G seen' : ''}</dd>
        <dt>Reports</dt><dd>${s.samples.toLocaleString('en')} · last seen ${fmtYM(s.updated)}</dd>
        ${ants ? `<dt>Antennas</dt><dd>${ants[0].hAg.toFixed(0)} m above ground (${(ants[0].hAbs).toFixed(0)} m above sea), tilt ${ants.map((t) => `${t.tilt.toFixed(1)}°`).join(' · ')}, beam ${ants[0].omni ? 'omni' : `${ants[0].bwH}° × ${ants[0].bwV.toFixed(0)}°`}</dd>` : ''}
        ${measuredBands(s) ? `<dt>Measured</dt><dd>${measuredBands(s)} (your drive test)</dd>` : ''}
      </dl>
      <div class="nw-run-row">${alone ? '<button class="btn nw-site-all">Back to the whole network</button>' : `<button class="btn primary nw-site-run" ${cov?.state === 'running' ? 'disabled' : ''}>Simulate this site alone</button>`}<span class="nw-fine">${RF_BANDS[sim.band || 'b1'].label}</span></div>
      ${S ? `<table class="nw-table nw-sectab"><thead><tr><th>Antenna</th><th>Area ≥ −110</th><th>Reach</th><th>Clear</th><th>Buildings</th><th>Hills</th></tr></thead><tbody>${S.per.map((b) => `<tr><td>${b.sector.omni ? 'omni' : `${deg(b.sector.az)}°`}</td><td>${km2(b.area)} km²</td><td>${(b.reach / 1000).toFixed(1)} km</td><td>${share(b, 'los')}</td><td>${share(b, 'buildings')}</td><td>${share(b, 'hills')}</td></tr>`).join('')}</tbody></table>
      <p class="nw-fine">Area this site's antennas serve at −110 dBm or better (${km2(S.area)} km² in all, up to ${(S.reach / 1000).toFixed(1)} km away), and what limits the signal there: a clear line of sight, buildings or hills (trees: the rest).</p>` : ''}
      <p class="nw-fine">The mast is placed among its sectors' measured cell centres; each wedge on the map is one antenna's modelled beam, pointing towards its sector's centre.</p>
    </div>`;
}
function renderNetwork() {
  const el = $('#network'), st = network.stats(), f = network.filter, s = network.selected;
  const shown = network.order ? network.order.length : network.sites.filter((x) => network.shown(x)).length;
  const op = (i) => st[i];
  const chip = (i, label, n) => `<button class="chip nw-op" data-op="${i}" aria-pressed="${f.op === i}">${i >= 0 ? `<span class="nw-shape" style="color:${op(i).color}">${OP_SHAPES[i]}</span>` : ''}${label}<em>${n}</em></button>`;
  el.innerHTML = `
    <div class="sh-head"><div class="sh-kicker">Mobile network<span lang="ja">携帯電話の基地局</span></div><button class="x nw-x" aria-label="Close" data-tip="Close" data-key="Esc">${ICON.close}</button></div>
    <div class="sh-scroll">
      <div class="nw-title">${shown.toLocaleString('en')} antenna sites</div>
      <div class="sh-sub">Reconstructed from crowd-sourced measurements, ${esc(cellsData.snapshot.slice(0, 7))}</div>
      <div class="nw-ops">${chip(-1, 'All', network.sites.length)}${st.map((o, i) => chip(i, esc(o.name.replace(' (KDDI)', '').replace('NTT ', '')), o.sites)).join('')}</div>
      ${s ? siteCard(s, st) : '<p class="nw-fine">Click a mast for its antennas, or to simulate it alone.</p>'}
      ${simSection(f)}
      <h3>By operator</h3>
      <table class="nw-table">
        <thead><tr><th></th><th>Sites</th><th>Sectors</th><th>4G cells</th><th>5G cells</th></tr></thead>
        <tbody>${st.map((o, i) => `<tr><td><span class="nw-shape" style="color:${o.color}">${OP_SHAPES[i]}</span>${esc(o.name)}</td><td>${o.sites}</td><td>${o.sectors}</td><td>${o.lte}</td><td>${o.nr}</td></tr>`).join('')}</tbody>
      </table>
      <div class="b-vocab"><span lang="ja"><ruby>基地局<rt>きちきょく</rt></ruby></span><span>base station</span><span lang="ja"><ruby>電波<rt>でんぱ</rt></ruby></span><span>radio waves, signal</span><span lang="ja"><ruby>圏外<rt>けんがい</rt></ruby></span><span>no signal ("outside the range")</span><span lang="ja"><ruby>周波数<rt>しゅうはすう</rt></ruby></span><span>frequency</span><span lang="ja"><ruby>見通<rt>みとお</rt></ruby>し</span><span>line of sight</span><span lang="ja"><ruby>回折<rt>かいせつ</rt></ruby></span><span>diffraction</span></div>
      <h3>Display</h3>
      <div class="set-row"><div class="set-label">Masts</div><div class="seg"><button data-g5="0" class="${f.g5 ? '' : 'on'}">4G and 5G</button><button data-g5="1" class="${f.g5 ? 'on' : ''}">5G seen</button></div></div>
      ${visionControls()}
      <p class="nw-note"><b>About this data.</b> Cell positions come from <a href="https://opencellid.org" target="_blank" rel="noopener">OpenCelliD</a> (CC BY-SA 4.0): phones report the cells they see with their own GPS position, so a cell's position is the centre of the area it serves, not its mast. One base-station number (eNodeB) often feeds antennas in several places (remote radio heads), so sites are rebuilt from each operator's cell numbering and the geometry of the cell centres. There is no frequency, direction, height or power in the data: those are estimated or assumed (see <i>How the simulation works</i>). Japan's 3G networks have closed (SoftBank 2024, docomo 2026).</p>
    </div>`;
  el.querySelector('.nw-x').onclick = () => setNetwork(false);
  bindVision(el, renderNetwork);
  el.querySelectorAll('.nw-op').forEach((b) => (b.onclick = () => {
    const op = +b.dataset.op;
    network.setFilter({ op });
    if (network.selected && !network.shown(network.selected)) selectSite(null);
    // one operator's coverage at a time: another operator re-runs (or comes back from the cache); "All" shows
    // every mast and no coverage
    if (op < 0) { cov?.clear(); closePath(); renderNetwork(); } else if (sim.opened && cov?.supported) runSim(); else renderNetwork();
    renderCaption();
  }));
  el.querySelectorAll('[data-g5]').forEach((b) => (b.onclick = () => { network.setFilter({ g5: b.dataset.g5 === '1' }); renderNetwork(); }));
  el.querySelector('.nw-unsel')?.addEventListener('click', () => { selectSite(null); renderNetwork(); });
  el.querySelector('.nw-site-run')?.addEventListener('click', () => {
    // fly to the mast: its footprint grows outwards from it as the tiles are computed
    const st = network.selected, dist = 4200;
    view.flyTo(frameShift(new THREE.Vector3(st.x, world.terrain.surfaceY(st.x, st.z), st.z), dist), { distance: dist, polar: 0.75, duration: 1.2 });
    runSim({ site: st.i });
  });
  el.querySelector('.nw-site-all')?.addEventListener('click', () => { if (network.filter.op !== network.selected.op) network.setFilter({ op: network.selected.op }); runSim(); });
  el.querySelectorAll('.nw-band').forEach((b) => (b.onclick = () => { sim.band = b.dataset.band; if (network.selected) showSiteBeams(network.selected); rerun(); }));
  el.querySelectorAll('[data-bel]').forEach((b) => (b.onclick = () => { sim.bel = b.dataset.bel; rerun(); }));
  el.querySelector('.nw-all')?.addEventListener('click', () => { cov.requestAll(viewRect()); renderNetwork(); });
  el.querySelectorAll('[data-load]').forEach((b) => (b.onclick = () => {
    const was = sim.load;
    sim.load = b.dataset.load === 'time' ? 'time' : +b.dataset.load;
    // a uniform load is applied by the display (instant); the traffic model, or leaving it, runs again
    if (sim.load !== 'time' && was !== 'time' && cov.params?.site === null && cov.setUniformLoad(sim.load)) renderNetwork();
    else rerun();
  }));
  // another hour of the traffic model: only the second pass runs again
  el.querySelectorAll('[data-hour]').forEach((b) => (b.onclick = () => {
    sim.hour = +b.dataset.hour;
    if (cov.state === 'done' && cov.params.load === 'time' && sameRun(network.filter) && cov.params.hour !== sim.hour) { sim.probe = null; closePath(); cov.setHour(sim.hour); }
    renderNetwork();
  }));
  el.querySelector('.nw-import input')?.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    sim.logError = null;
    try {
      const parsed = parseLog(await file.text());
      if (!parsed.rows.length) throw new Error('No rows with a position in Japan and an RSRP between −160 and −30 dBm.');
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
  el.querySelector('.nw-5g')?.addEventListener('click', () => { sim.only5g = !sim.only5g; rerun(); });
  el.querySelector('.nw-run')?.addEventListener('click', () => { if (network.filter.op < 0 && network.selected) network.setFilter({ op: network.selected.op }); runSim(); });
  el.querySelector('.nw-clear')?.addEventListener('click', () => { cov.clear(); sim.probe = null; closePath(); renderNetwork(); renderCaption(); });
  el.querySelectorAll('[data-mode]').forEach((b) => (b.onclick = () => { sim.mode = +b.dataset.mode; setSimMode(sim.mode); renderNetwork(); renderCaption(); }));
  el.querySelector('.nw-path-open')?.addEventListener('click', () => { if (sim.path) renderPath(); });
  el.querySelector('.nw-method-open')?.addEventListener('click', () => explain());
  el.querySelectorAll('.nw-how').forEach((b) => (b.onclick = () => explain(b.dataset.sec)));
}
// the explainer, opened at a section, with the run, the clicked path and a way back to the map
const MODE_SECTION = { rsrp: 'spot', sinr: 'quality', rsrq: 'quality', modulation: 'quality', server: 'grid', overlap: 'quality', distance: 'antennas', cause: 'city', speed: 'speed', uplink: 'uplink', reliability: 'reliability', load: 'traffic' };
function explain(section = null) {
  openMethod({
    cov, sim, path: sim.path, probe: sim.probe, site: network.selected?.i ?? null, section,
    setMode: (k) => { if (cov.summary && modeAvailable(k, cov.params.site !== null, !!cov.loads)) { sim.mode = k; setSimMode(k); renderNetwork(); renderCaption(); } },
    pickSpot: () => { closePath(); $('#network').hidden = false; toast('Click a spot on the map'); },
  });
}
// a site selected on the map: its card, and its antennas' beams in 3D
function showSiteBeams(s) {
  const ants = s ? siteAntennas(s) : null;
  if (ants) rflink.showSite(ants, network.stats()[s.op].color); else rflink.clearGroup(rflink.beams);
}
function selectSite(s) { network.select(s); showSiteBeams(s); }

// ---------------------------------------------------------------- the path from the serving antenna to a spot
const pathEl = document.createElement('section');
pathEl.id = 'rfpath';
pathEl.hidden = true;
pathEl.setAttribute('aria-label', 'Radio path');
document.body.appendChild(pathEl);
function closePath() { pathEl.hidden = true; rflink?.clearPath(); }
function probeAt(x, z) {
  const pr = cov.probe(x, z);
  if (!pr) return;
  sim.probe = { ...pr, x, z };
  sim.path = tracePath(cov, pr.server, x, z);
  rflink.showPath(sim.path);
  renderNetwork();
  renderPath();
}
function renderPath() {
  const t = sim.path, pr = sim.probe;
  if (!t || !pr) return;
  const alone = cov.params.site !== null;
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
    { label: 'Terrain', sub: ter.ba.los ? (ter.Lba > 0.05 ? 'partly in the Fresnel zone' : 'clear') : 'over the hills', value: -t.terrain.L, kind: 'step', sec: 'bullington' },
    { label: 'Buildings', sub: t.Eb < 0.05 ? 'none in the way' : t.Es < t.Eb ? 'scattering beats diffraction' : 'diffraction over the roofs', value: -t.Eu, kind: 'step', sec: 'city' },
    ...(t.foliage.L > 0.05 ? [{ label: 'Trees', sub: `${t.foliage.depth.toFixed(0)} m through crowns`, value: -t.foliage.L, kind: 'step', sec: 'trees' }] : []),
    ...(t.indoor ? [{ label: 'Into the building', sub: t.dIn < 1 ? 'through the wall' : `wall + ${t.dIn.toFixed(0)} m inside`, value: -(t.bel + t.Lin), kind: 'step', sec: 'indoor' }] : []),
    ...(Math.abs(t.cal) > 0.05 ? [{ label: 'Drive-test correction', sub: '', value: t.cal, kind: 'step' }] : []),
    { label: 'RSRP', sub: 'received', value: 0, kind: 'total' },
  ];
  const KPI_SEC = { RSRP: 'spot', SNR: 'quality', SINR: 'quality', RSRQ: 'quality', 'Path loss': 'spot', Speed: 'speed', Reliability: 'reliability', Clearance: 'fresnel', 'Cells within 6 dB': 'quality' };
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
          ${alone ? kpi('SNR', `${num(pr.sinr, 1)} dB`) : kpi('SINR', `${num(pr.sinr, 1)} dB`, cqi ? `CQI ${cqi[0]}, ${pr.sinr >= 22.7 ? '256QAM' : cqi[1]}` : 'no link')}
          ${alone ? kpi('Path loss', `${(t.pl).toFixed(1)} dB`) : kpi('RSRQ', `${num(rsrqV, 1)} dB`)}
          ${kpi('Speed', `${v.speed >= 10 ? Math.round(v.speed) : v.speed.toFixed(1)} Mbps`, `up ${v.uplink >= 10 ? Math.round(v.uplink) : v.uplink.toFixed(1)}`)}
          ${kpi('Reliability', `${v.reliability >= 0.995 ? '> 99' : Math.round(v.reliability * 100)}%`, '≥ −110 dBm')}
          ${alone ? kpi('Clearance', t.clearance === Infinity ? '–' : `${num(t.clearance, 2)}`, 'Fresnel radii') : kpi('Cells within 6 dB', `${pr.n6}`, pr.n6 >= 3 ? 'pilot pollution' : pr.n3 ? 'handover zone' : '')}
        </dl></div>
    </div>`;
  profileChart(pathEl.querySelector('.rp-chart'), t, { w: 640, h: 236 });
  // the same spot and band for every operator (the others traced on the CPU, after the panel shows)
  if (!alone) setTimeout(() => {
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

// ---------------------------------------------------------------- layers: what is drawn on the model
const LAYER = {
  names: () => { labels.showPlaces = !labels.showPlaces; syncDock(); },
  streets: () => { labels.showStreets = !labels.showStreets; writePref('streets', labels.showStreets); syncDock(); },
  trains: () => setRail(!railOn),
  network: () => setNetwork(!network?.visible),
};
function renderLayers() {
  const row = (k, label, key, on) => `<button class="set-row" data-layer="${k}" role="switch" aria-checked="${on}"><span class="set-label">${label}<kbd>${key}</kbd></span><span class="switch" aria-checked="${on}"></span></button>`;
  const pop = $('#pop-layers');
  pop.innerHTML = `<div class="pop-sec">Show on the model</div>
    ${row('names', 'Place names', 'L', labels.showPlaces)}
    ${row('streets', 'Street names', 'S', labels.showStreets)}
    ${railway ? row('trains', 'Trains and stations', 'T', railOn) : ''}
    <div class="pop-hr"></div>
    <div class="pop-sec">Analysis</div>
    ${network ? row('network', 'Mobile network', 'C', network.visible) : ''}`;
  pop.querySelectorAll('[data-layer]').forEach((b) => (b.onclick = () => LAYER[b.dataset.layer]()));
}

// ---------------------------------------------------------------- seasons
function setSeason(key) {
  season = key;
  world.trees.setSeason(key);
  $('#pop-light').querySelectorAll('[data-season]').forEach((b) => b.classList.toggle('on', b.dataset.season === key));
  writePref('season', key);
}

// ---------------------------------------------------------------- light: fixed looks, Kyoto time, and the day/night switch
// Switching travels the sun: from day to night it sets through golden hour and dusk, and rises again the other way.
let lightNow = null; // the sun drawn last
let tween = null;
let lastLightKey = '';
const kyotoClock = () => {
  const secs = railUI ? railUI.day().secs : ((Date.now() / 1000 + 9 * 3600) % 86400);
  const m = Math.floor(secs / 60) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
function lightTarget(mode) {
  if (mode === 'live') return sunPosition(railUI ? railUI.simMs() : Date.now());
  const L = LIGHTS[mode];
  return { az: mode === 'night' ? L.az : sunAz, el: L.el };
}
function setLight(mode, { animate = true } = {}) {
  if (mode !== 'night') { dayMode = mode; writePref('dayMode', mode); }
  lightMode = mode;
  writePref('light', mode);
  if (animate && lightNow) tween = { from: { ...lightNow }, t0: performance.now(), dur: 2600 };
  applyLight(true);
  syncSky();
}
function applyLight(force = false) {
  let { az, el } = lightTarget(lightMode);
  if (tween) {
    const u = Math.min(1, (performance.now() - tween.t0) / tween.dur);
    const e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
    // between two daylit looks the sun moves the short way round; when it sets (or rises) it does so where it
    // stands, only its height changes (and so do the shadows, in few steps)
    if ((tween.from.el > 0) === (el > 0)) az = tween.from.az + ((((az - tween.from.az + 540) % 360) - 180) * e);
    else if (tween.from.el > 0) az = tween.from.az;
    el = tween.from.el + (el - tween.from.el) * e;
    if (u >= 1) tween = null;
    force = true;
  }
  const key = `${az.toFixed(1)}|${el.toFixed(2)}`;
  if (!force && key === lastLightKey) return;
  lastLightKey = key;
  lightNow = { az, el };
  view.sunStep = tween ? 3 : 0.25; // while the sun travels its shadows move in 3° steps: a dozen redraws, not a hundred
  view.applyLighting(az, el);
  // the interface turns to lacquer once the lamps are on, and back at dawn
  const n = SHARED.uNight.value, night = document.documentElement.dataset.theme === 'night';
  if (!night && n > 0.55) setTheme('night');
  else if (night && n < 0.4) setTheme('day');
}
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  network?.setTheme(t === 'night');
  $('meta[name=theme-color]').content = t === 'night' ? '#121419' : '#efede8';
  syncSky();
}
function syncSky() {
  const isNight = lightMode === 'night' || (lightMode === 'live' && SHARED.uNight.value > 0.5);
  $('#daynight').setAttribute('aria-checked', String(isNight));
  $('#skytime .st-label').innerHTML = lightMode === 'live' ? `<i class="st-live"></i>${kyotoClock()}` : esc(LIGHTS[lightMode].en);
  $('#pop-light').querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === lightMode));
  $('#pop-light .pop-sun').hidden = !(lightMode === 'day' || lightMode === 'golden');
}
function toggleNight() {
  const isNight = $('#daynight').getAttribute('aria-checked') === 'true';
  setLight(isNight ? (lightMode === 'live' ? 'day' : dayMode) : 'night');
}
{
  const NOTE = { day: 'Midday sun', golden: 'Low sun and long shadows', night: 'Lit windows and lanterns', live: 'The real sun over Kyoto, at the train clock’s time' };
  const ICO = { day: 'sun', golden: 'sunset', night: 'moon', live: 'clock' };
  const pop = $('#pop-light');
  pop.innerHTML = `<div class="pop-sec">Time of day</div>
    ${Object.entries(LIGHTS).map(([k, l]) => `<button class="pop-opt" data-mode="${k}">${ICON[ICO[k]] || ''}<span class="po-text"><b>${esc(l.en)}</b><small>${NOTE[k] || ''}</small></span><span class="ok-ico">${ICON.check}</span></button>`).join('')}
    <label class="pop-sun">Sun direction<input type="range" min="0" max="360" value="${sunAz}" aria-label="Sun direction" /></label>
    <div class="pop-hr"></div>
    <div class="pop-sec">Season</div>
    <div class="pop-seasons"><div class="seg">${Object.entries(SEASONS).map(([k, x]) => `<button data-season="${k}">${esc(x.en)}</button>`).join('')}</div></div>`;
  pop.querySelectorAll('[data-mode]').forEach((b) => (b.onclick = () => setLight(b.dataset.mode)));
  pop.querySelectorAll('[data-season]').forEach((b) => (b.onclick = () => setSeason(b.dataset.season)));
  pop.querySelector('.pop-sun input').oninput = (e) => { sunAz = +e.target.value; writePref('sunAz', sunAz); applyLight(true); };
}
$('#daynight').onclick = () => { closePop(); toggleNight(); };
$('#skytime').onclick = (e) => togglePop('#pop-light', e.currentTarget);

// ---------------------------------------------------------------- settings
let quality = params.get('q') || readPref('quality', 'auto');
if (!['auto', 'high', 'low'].includes(quality)) quality = 'auto';
let showFps = readPref('fps', false);
const KEYS = [['N', 'Night'], ['L', 'Place names'], ['S', 'Street names'], ['T', 'Trains'], ['C', 'Mobile network'], ['M', 'Street songs'], ['Q', 'Quiz'], ['B', 'Stamp book'], ['K', 'Kanji'], ['P', 'Photo mode'], ['H', 'Whole model'], ['/', 'Search'], ['+ −', 'Zoom'], ['?', 'About'], ['Esc', 'Close']];
const QUALITY = { auto: ['Auto', 'Holds 60 fps by adjusting the resolution'], high: ['High', 'Full resolution and every effect. Can drop below 60 fps on laptops.'], low: ['Low', 'Fewer pixels and no ambient occlusion, for older computers.'] };
function renderSettings() {
  const pop = $('#pop-settings');
  const note = quality === 'auto' ? `${QUALITY.auto[1]} (now ${Math.round(view.q.scale * 100)}%).` : QUALITY[quality][1];
  pop.innerHTML = `<div class="pop-sec">Settings</div>
    <div class="set-row"><div class="set-label">Graphics</div><div class="seg">${Object.entries(QUALITY).map(([k, [l]]) => `<button data-q="${k}" class="${quality === k ? 'on' : ''}">${l}</button>`).join('')}</div><div class="set-note">${note}</div></div>
    <button class="set-row" data-set="furi" role="switch" aria-checked="${panel.furigana}"><span class="set-label">Furigana on place cards</span><span class="switch" aria-checked="${panel.furigana}"></span></button>
    <button class="set-row" data-set="fps" role="switch" aria-checked="${showFps}"><span class="set-label">Show frame rate</span><span class="switch" aria-checked="${showFps}"></span></button>
    <div class="pop-hr"></div>
    <div class="pop-sec">Mobile network colours</div>
    ${visionControls()}
    <div class="pop-hr"></div>
    <div class="set-row"><div class="set-label">Keyboard</div><div class="keys">${KEYS.map(([k, d]) => `<kbd>${k}</kbd><span>${d}</span>`).join('')}</div></div>`;
  pop.querySelectorAll('[data-q]').forEach((b) => (b.onclick = () => { quality = b.dataset.q; writePref('quality', quality); view.setQuality(quality); renderSettings(); }));
  pop.querySelector('[data-set=fps]').onclick = () => { showFps = !showFps; writePref('fps', showFps); setFps(); renderSettings(); };
  bindVision(pop, () => { renderSettings(); if (network?.visible) renderNetwork(); });
  pop.querySelector('[data-set=furi]').onclick = () => {
    panel.furigana = !panel.furigana;
    writePref('furigana', panel.furigana);
    $('#panel').classList.toggle('no-furigana', !panel.furigana);
    $('#panel .pt-furi')?.setAttribute('aria-pressed', panel.furigana);
    $('#panel .pt-furi .switch')?.setAttribute('aria-checked', panel.furigana);
    renderSettings();
  };
}
$('#settings-btn').onclick = (e) => togglePop('#pop-settings', e.currentTarget, renderSettings);
let prof = null;
function setFps() {
  const want = showFps || params.get('prof') === '1';
  if (want && !prof) prof = Object.assign(document.body.appendChild(document.createElement('pre')), { id: 'prof' });
  if (!want && prof) { prof.remove(); prof = null; }
}

// ---------------------------------------------------------------- photo mode: the interface steps aside
const photoBar = $('#photobar');
let photoLens = readPref('photoLens', true), photoClean = true;
function setPhoto(on) {
  photo = on;
  closePop();
  document.body.classList.toggle('photo', on);
  photoBar.hidden = !on;
  view.post.setTilt(on && photoLens);
  syncPhotoBar();
  syncDock();
}
function syncPhotoBar() {
  photoBar.querySelector('.pb-lens').setAttribute('aria-pressed', String(photoLens));
  photoBar.querySelector('.pb-labels').setAttribute('aria-pressed', String(!photoClean));
  document.body.classList.toggle('photo-clean', photo && photoClean);
}
function savePhoto() {
  // one frame at full resolution, read back straight after drawing (WebGL keeps no copy of it)
  const scale = view.q.scale;
  if (scale < 1) view.setScale(1);
  view.syncCamera();
  view.draw();
  const d = new Date(), name = `kyoto-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}.png`;
  view.renderer.domElement.toBlob((blob) => {
    if (!blob) return;
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }, 'image/png');
  if (scale < 1) view.setScale(scale);
  const f = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'flash' }));
  setTimeout(() => f.remove(), 600);
}
photoBar.querySelector('.pb-lens').onclick = () => { photoLens = !photoLens; writePref('photoLens', photoLens); view.post.setTilt(photoLens); syncPhotoBar(); };
photoBar.querySelector('.pb-labels').onclick = () => { photoClean = !photoClean; syncPhotoBar(); };
photoBar.querySelector('.pb-save').onclick = savePhoto;
photoBar.querySelector('.pb-exit').onclick = () => setPhoto(false);

// ---------------------------------------------------------------- the four modes, and the top bar
$('#m-explore').onclick = () => closeSheets();
$('#m-songs').onclick = () => {
  if (!$('#song').hidden) { songs.close(); syncDock(); return; }
  closeSheets('#song');
  songs.open();
  syncDock();
};
$('#m-quiz').onclick = () => {
  if (quiz.active) { quiz.stop(); syncDock(); return; }
  closeSheets('#quiz');
  quiz.start();
  syncDock();
};
const openBook = (view) => {
  if (!$('#book').hidden && stamps.view === view) { stamps.close(); return; }
  stamps.view = view;
  if ($('#book').hidden) { closeSheets('#book'); stamps.open(); } else stamps.render();
  syncDock();
};
$('#m-stamps').onclick = () => openBook('seals');
$('#m-kanji').onclick = () => openBook('kanji');
$('#layers-btn').onclick = (e) => togglePop('#pop-layers', e.currentTarget, renderLayers);
$('#photo-btn').onclick = () => setPhoto(!photo);

// map controls
view.compass = $('#compass svg');
$('#compass').onclick = () => view.flyTo(view.controls.target.clone(), { distance: view.distance(), polar: Math.min(0.95, view.controls.getPolarAngle()), azimuth: 0, duration: 0.9 });
$('#zoom-in').onclick = () => view.zoomBy(0.6);
$('#zoom-out').onclick = () => view.zoomBy(1.6);
const HOME = () => {
  const az = THREE.MathUtils.degToRad(-14);
  // the whole model is wider than the free part of the screen: shift it only a little, so the east stays in view
  view.flyTo(frameShift(new THREE.Vector3(1100, 30, -200), 15500 * 0.35), { distance: 15500, polar: 0.82, azimuth: az, duration: 1.8 });
};
$('#home').onclick = () => { closeSheets(); HOME(); };

// ---------------------------------------------------------------- tooltips: what it does, and its key
{
  const tip = $('#tooltip');
  let timer = 0, cur = null;
  const show = (el) => {
    tip.innerHTML = `<span>${esc(el.dataset.tip)}</span>${el.dataset.key ? `<kbd>${esc(el.dataset.key)}</kbd>` : ''}`;
    tip.hidden = false;
    const r = el.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    let x = r.left + r.width / 2 - w / 2, y = r.top < window.innerHeight / 2 ? r.bottom + 8 : r.top - h - 8;
    if (el.closest('#mapctl')) { x = r.left - w - 10; y = r.top + r.height / 2 - h / 2; } // beside the map controls
    x = Math.max(8, Math.min(window.innerWidth - w - 8, x));
    tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  };
  document.addEventListener('pointerover', (e) => {
    const el = e.target.closest?.('[data-tip]') || null;
    if (el === cur) return;
    cur = el;
    clearTimeout(timer);
    tip.hidden = true;
    if (el && e.pointerType === 'mouse') timer = setTimeout(() => { if (cur === el && !el.classList.contains('open')) show(el); }, 450);
  });
  document.addEventListener('pointerdown', () => { clearTimeout(timer); tip.hidden = true; });
}

// ---------------------------------------------------------------- toasts
function toast(html, ms = 3600) {
  const t = Object.assign(document.createElement('div'), { className: 'toast', innerHTML: html });
  $('#toasts').appendChild(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 400); }, ms);
}
stamps.onStamp = (p, fresh = []) => {
  const kj = fresh.length ? `<div class="toast-kj">New kanji <b lang="ja">${fresh.map(esc).join(' ')}</b></div>` : '';
  toast(`${stamps.sealHtml(p)}<div><div class="toast-k">Seal collected</div><div class="toast-t"><span lang="ja">${esc(p.ja)}</span><small>${stamps.count()} of ${pois.length}</small></div>${kj}</div>`);
  renderPlaces();
  syncDock();
};
stamps.onRender = () => syncDock();

// ---------------------------------------------------------------- about
function openAbout() {
  const el = $('#about');
  if (!el.hidden) { el.hidden = true; return; }
  closePop();
  railUI?.closeInfo();
  el.innerHTML = `
    <div class="ri-head"><div><div class="ri-kicker" lang="ja">この模型について</div><div class="ri-title">About this model</div></div><button class="x ri-x" aria-label="Close" data-tip="Close" data-key="Esc">${ICON.close}</button></div>
    <div class="ri-body">
      <p>Kyoto, 14.6 × 12.2 km, built like an architect's site model. The hills are cut into 10 m contour boards from the 国土地理院 elevation survey. The streets, rivers, parks and temple grounds come from OpenStreetMap. The city's white blocks are simplified: they follow the real street grid and stand only where real buildings stand. Temples, shrines and the palace use their real footprints.</p>
      <h4>Learn</h4>
      <ul>
        <li><b>Places.</b> Click a dot for its card: furigana, the meaning of each kanji, an example sentence and words with audio. Opening a card collects its seal in your stamp book (御朱印帳).</li>
        <li><b>Streets and songs.</b> Street names are written along the streets in Japanese. Songs teaches the children's songs for remembering the street grid, and how Kyoto addresses work.</li>
        <li><b>Trains.</b> Departure boards (発車標) and on-train announcements (車内放送). <button class="link ab-acc">How accurate are the train times?</button></li>
        <li><b>Night.</b> Lit windows, lanterns along Pontochō, Hanamikōji and the old streets, temples lit up.</li>
      </ul>
      <h4>Keyboard</h4>
      <div class="keys">${KEYS.map(([k, d]) => `<kbd>${k}</kbd><span>${d}</span>`).join('')}</div>
      <h4>Data</h4>
      <p class="ri-note">Map data © OpenStreetMap contributors (ODbL). Elevation © 国土地理院. Subway timetables: 京都市交通局 open data. Photos: Wikimedia Commons, credited on each card. Mobile network: © OpenCelliD contributors (CC BY-SA 4.0). Place texts were written for this project.</p>
    </div>`;
  el.hidden = false;
  el.querySelector('.ri-x').onclick = () => { el.hidden = true; };
  el.querySelector('.ab-acc').onclick = () => { el.hidden = true; railUI?.openInfo(); };
}
$('#about-btn').onclick = openAbout;
$('#logo').onclick = openAbout;

// click a train to ride along; dragging the map (left button) lets go of it
{
  const canvas = $('#scene');
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, b: e.button }; });
  canvas.addEventListener('pointermove', (e) => {
    if (down && down.b === 0 && railUI?.follow && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8) railUI.stopFollow();
  });
  canvas.addEventListener('pointerup', (e) => {
    if (down && down.b === 0 && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5) {
      const site = network?.pick(e.clientX, e.clientY, view.camera);
      if (site) { selectSite(site); if ($('#network').hidden) { closeSheets('#network'); $('#network').hidden = false; } renderNetwork(); }
      else if (cov?.summary && cov.state !== 'idle' && network.visible) {
        const ray = new THREE.Raycaster();
        ray.setFromCamera(new THREE.Vector2((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1), view.camera);
        // the ground or a building (a roof click reads that building's indoor value)
        const hit = ray.intersectObjects([...world.tmesh.children, ...(world.city ? [world.city] : [])], true)[0];
        if (hit) probeAt(hit.point.x, hit.point.z);
      }
      else if (railOn && railUI) {
        const a = railUI.pick(e.clientX, e.clientY);
        if (a) railUI.startFollow(a.ti);
      }
    }
    down = null;
  });
}

// ---------------------------------------------------------------- keys
window.addEventListener('keydown', (e) => {
  if (e.target.closest?.('input, textarea, select') || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'Escape') {
    if (methodOpen()) { closeMethod(); return; }
    if (!pathEl.hidden) { closePath(); return; }
    if (openPop) { closePop(); return; }
    if (openDialog()) { closeDialogs(); return; }
    if (photo) { setPhoto(false); return; }
    if (quiz.active) { quiz.stop(); syncDock(); return; }
    if (SHEETS.some((s) => !$(s).hidden)) closeSheets();
    return;
  }
  const act = {
    n: toggleNight, l: LAYER.names, s: LAYER.streets, t: () => railway && LAYER.trains(), c: () => network && LAYER.network(),
    m: () => STREET_SONGS.length && $('#m-songs').click(), q: () => $('#m-quiz').click(), b: () => $('#m-stamps').click(), k: () => $('#m-kanji').click(),
    p: () => setPhoto(!photo), h: () => $('#home').click(), '?': openAbout,
    '/': () => $('#search').focus(), '+': () => view.zoomBy(0.6), '=': () => view.zoomBy(0.6), '-': () => view.zoomBy(1.6),
  }[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (!act) return;
  e.preventDefault();
  act();
});

// deep links: #kiyomizu-dera
function setHash(id) { history.replaceState(null, '', id ? `#${id}` : location.pathname + location.search); }
const initial = byId.get(location.hash.slice(1));

view.setQuality(quality);
if (params.get('ao') === '0') view.post.setAO(false);
setFps();
setSeason(season);
setLight(lightMode, { animate: false });
setRail(railOn);
if (params.get('tilt') === '1') view.post.setTilt(true);
if (params.get('ui') === '0') document.body.classList.add('no-ui');
syncDock();

// optional camera from the URL (for screenshots): ?cam=x,z,dist,polarDeg,azimuthDeg
if (params.get('cam')) {
  const [x, z, d, pol, az] = params.get('cam').split(',').map(Number);
  const t = new THREE.Vector3(x, world.terrain.surfaceY(x, z), z);
  view.controls.target.copy(t);
  view.camera.position.copy(t).add(new THREE.Vector3().setFromSpherical(new THREE.Spherical(d, THREE.MathUtils.degToRad(pol), THREE.MathUtils.degToRad(az))));
  view.controls.update();
} else if (initial) select(initial);
else HOME();
if (params.get('poi') && byId.get(params.get('poi'))) select(byId.get(params.get('poi')), { fly: !params.get('cam') });

// ---------------------------------------------------------------- loop
// warm-up, under the loading screen: one frame with every level of detail and effect on and nothing culled,
// so no geometry upload or shader compile lands in the middle of a flight later (the first night, Inari's torii)
{
  const meshes = [];
  view.scene.traverse((o) => { if (o.isMesh || o.isPoints) meshes.push([o, o.visible, o.frustumCulled, o.count]); });
  for (const [o] of meshes) { o.visible = true; o.frustumCulled = false; if (o.isInstancedMesh) o.count = Math.max(1, o.instanceMatrix.count); }
  const { bloom, tilt } = view.post;
  view.post.bloom = 1; view.post.tilt = true;
  view.syncCamera();
  view.invalidateShadows();
  view.draw();
  view.post.bloom = bloom; view.post.tilt = tilt;
  for (const [o, v, fc, n] of meshes) { o.visible = v; o.frustumCulled = fc; if (o.isInstancedMesh) o.count = n; }
  world.trees.reset();
  cityLod(world.city, null);
  view.invalidateShadows();
  // and one place card, laid out and taken down again: the first card of the session then opens without the
  // font and layout work of a first time
  if (!current && pois.length) {
    const p = pois.find((q) => q.kanji?.length && q.words?.length) || pois[0];
    panel.show(p, { index: 0, total: 1 });
    $('#panel').getBoundingClientRect();
    panel.hide();
  }
}
loading.classList.add('done');
setTimeout(() => loading.remove(), 900);
view.controls.addEventListener('start', () => view.stopAnim());
if (!readPref('hinted', false) && !params.get('cam')) {
  const h = $('#hint');
  h.hidden = false;
  const dismiss = () => { h.classList.add('gone'); writePref('hinted', true); setTimeout(() => (h.hidden = true), 700); };
  view.controls.addEventListener('start', dismiss);
  h.querySelector('.hint-x').onclick = dismiss;
  setTimeout(dismiss, 12000);
}
let frames = 0;
const LOD_PX = 1.3; // far buildings smaller than this many pixels are left out
// the frame-rate readout (settings), with GPU time per pass under ?prof=1
let profT = 0, profN = 0;
function profile(now) {
  profN++;
  if (now - profT < 500) return;
  const T = view.post.timer, fps = (profN * 1000) / (now - profT);
  profT = now; profN = 0;
  if (params.get('prof') !== '1') { prof.textContent = `${fps.toFixed(0)} fps · ${Math.round(view.q.scale * 100)}%`; return; }
  const seg = Object.entries(T.ms).map(([k, v]) => `${k.padEnd(7)}${v.toFixed(2).padStart(6)} ms`).join('\n');
  const b = view.renderer.getDrawingBufferSize(new THREE.Vector2());
  prof.textContent = `${fps.toFixed(0)} fps  ${view.q.mode} ${Math.round(view.q.scale * 100)}%  ${b.x}×${b.y}\n${T.available ? `gpu ${T.total.toFixed(2)} ms\n${seg}` : 'gpu timer n/a'}\nshadow redraws ${view.shadowRedraws || 0}`;
}
let skyTick = 0;
const trace = params.get('trace') === '1' ? [] : null; // ?trace=1: per-step times of recent frames (scripts/motion.mjs)
function frame(now) {
  const tt = trace ? [performance.now()] : null;
  const mark = trace ? () => tt.push(performance.now()) : () => {};
  view.adaptResolution(now);
  SHARED.uTime.value = now / 1000;
  // 1. camera: controls, flights, and riding along with a followed train
  view.update(now);
  mark();
  let day = null;
  if (railway && railOn) {
    day = railUI.tick();
    railway.update(day.secs, day.holiday ? 'hol' : 'wk', day, view.distance());
    if (railUI.follow) {
      const c = railway.trainCenter(railUI.follow.ti, day.secs);
      if (c) {
        if (!railUI.flown) { view.flyTo(c, { distance: 620, polar: 1.02, duration: 1.4 }); railUI.flown = true; }
        else if (!view.anim) {
          const t = view.controls.target;
          const dx = (c.x - t.x) * 0.2, dy = (c.y - t.y) * 0.2, dz = (c.z - t.z) * 0.2;
          t.x += dx; t.y += dy; t.z += dz;
          view.camera.position.x += dx; view.camera.position.y += dy; view.camera.position.z += dz;
        }
      }
    }
  }
  mark();
  if (lightMode === 'live' || tween) applyLight();
  if (lightMode === 'live' && now - skyTick > 1000) { skyTick = now; syncSky(); }
  lanterns.update(SHARED.uNight.value, view);
  network?.update(view);
  drive?.update(view);
  if (cov) {
    // as the camera moves, the tiles that come into view (a run computes only what is asked for)
    if (cov.tileState && cov.params && network.visible && now - (frame.view || 0) > 300) {
      frame.view = now;
      const t = view.controls.target, vk = `${Math.round(t.x / 60)},${Math.round(t.z / 60)},${Math.round(view.distance() / 150)},${Math.round(view.controls.getAzimuthalAngle() * 12)},${Math.round(view.controls.getPolarAngle() * 12)}`;
      if (vk !== frame.viewKey) { frame.viewKey = vk; cov.requestView(viewRect()); }
    }
    if (cov.state === 'running') {
      view.q.holdUntil = now + 1500; // the render scale holds still while the GPU also simulates
      cov.step(now - (frame.last || now));
    }
    if (cov.state !== frame.covState || cov.loading !== frame.covLoading) {
      frame.covState = cov.state; frame.covLoading = cov.loading; renderNetwork(); renderCaption();
      // the same spot again for the operator just switched to
      if (cov.state === 'done' && sim.reprobe) { const r = sim.reprobe; sim.reprobe = null; probeAt(r.x, r.z); }
    }
    else if (cov.state === 'running' && now - (frame.ui || 0) > 150) {
      frame.ui = now;
      const bar = $('#network .nw-prog i'), txt = $('#network .nw-prog-t'), area = $('#network .nw-area span');
      if (bar) bar.style.width = `${Math.round(cov.progress() * 100)}%`;
      if (txt) txt.textContent = simProgressText();
      if (area && cov.summary) area.textContent = `${cov.coverageArea().all ? 'Computed: the whole map' : `Computed: the view, ${cov.coverageArea().km2.toFixed(1)} of 178 km²`} · computing ${Math.round(cov.progress() * 100)}%`;
      renderCaption();
    }
  }
  frame.last = now;
  // levels of detail; the cached shadow map is redrawn when what casts shadows changed
  const cp = view.camera.position;
  const mPerPx = (2 * Math.tan(THREE.MathUtils.degToRad(view.camera.fov) / 2)) / window.innerHeight;
  if (world.trees.update(cp) | cityLod(world.city, cp, mPerPx, LOD_PX) | landmarksLod(world.landmarks, cp)) view.invalidateShadows();
  highlighter.update(view.distance(), now);
  mark();
  // 2. the camera is final for this frame: sync its matrices, then pin the labels
  view.syncCamera();
  const placed = [];
  labels.updatePlaces(placed);
  if (railUI) railUI.updateStationLabels(railOn, placed);
  labels.updateStreets(placed);
  if (view.compass) view.compass.style.transform = `rotate(${THREE.MathUtils.radToDeg(view.controls.getAzimuthalAngle())}deg)`;
  mark();
  // 3. draw
  const redraw = view.renderer.shadowMap.needsUpdate;
  view.draw();
  if (trace) {
    mark();
    trace.push({ t: now, camera: tt[1] - tt[0], trains: tt[2] - tt[1], lod: tt[3] - tt[2], labels: tt[4] - tt[3], draw: tt[5] - tt[4], shadow: redraw });
    if (trace.length > 600) trace.shift();
  }
  if (prof) profile(now);
  frames++;
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
window.__kyoto = { THREE, view, world, labels, select, pois, setLight, trace, network, cov, sim, drive, rflink, runSim, renderNetwork, selectSite, probeAt, RF_MODEL, toLat, toLon, get railway() { return railway; }, get railUI() { return railUI; }, get frames() { return frames; }, ready: true };
