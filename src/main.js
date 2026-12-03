import * as THREE from 'three';
import { View } from './app/view.js';
import { buildWorld, SETTINGS } from './app/world.js';
import { restyleWorld, restyling } from './app/restyle.js';
import { LIGHTS, sunPosition } from './app/sky.js';
import { SHARED } from './render/shared.js';
import { Labels } from './ui/labels.js';
import { Panel, readPref, writePref, PLURAL } from './ui/panel.js';
import { Stamps } from './ui/stamps.js';
import { Railway } from './world/trains.js';
import { cityLod } from './world/city.js';
import { landmarksLod } from './world/landmarks.js';
import { RailUI } from './ui/railui.js';
import { esc, fold } from './ui/ruby.js';
import { ICON, hydrateIcons } from './ui/icons.js';
import { buildLanterns } from './world/lanterns.js';
import { CellNetwork } from './world/cells.js';
import { Coverage, MODEL as RF_MODEL } from './rf/engine.js';
import { createNetworkUI } from './net/panel.js';
import { MultiBand } from './rf/multiband.js';
import { closeMethod, methodOpen } from './ui/method.js';
import { RfLink } from './world/rflink.js';
import { DriveLayer } from './world/drive.js';
import { SEASONS } from './world/trees.js';
import { toX, toZ, toLat, toLon } from './geo.js';
// content modules (written separately; the model still runs without them)
const DATA = import.meta.glob('./data/*.js', { eager: true });
const { CATEGORIES = {}, POIS = [] } = DATA['./data/pois.js'] || {};
const { STREETS = [] } = DATA['./data/streets.js'] || {};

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
// the hills as 10 m steps (the default) or as one continuous surface: Settings → Terrain, G, ?terrain=smooth
let smoothGround = (params.get('terrain') || readPref('terrain', 'steps')) === 'smooth';
const world = await buildWorld(view, setProgress, { pois: POIS, smooth: smoothGround }).catch((e) => {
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
{
  const lines = new Map(world.streets.streets.map((s) => [s.name, s.lines]));
  const list = [];
  for (const meta of STREETS) {
    const ls = (meta.osmNames || [meta.ja]).flatMap((n) => lines.get(n) || []);
    if (ls.length) { list.push({ meta, lines: ls }); }
  }
  labels.setStreets(list);
}
// paper lanterns along the old streets; they light up at night
const lanterns = buildLanterns(world.streets.streets, world.terrain);
view.scene.add(lanterns.group);

// ---------------------------------------------------------------- panels (one at a time, in the left column) and dialogs
const SHEETS = ['#panel', '#book', '#board', '#traincard', '#network'];
const DIALOGS = ['#railinfo', '#about'];
function closeSheets(except = null) {
  if (except !== '#panel' && current) select(null);
  if (except !== '#book' && !$('#book').hidden) stamps.close();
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

labels.onPick = (p) => select(p);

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
  const bookOn = !$('#book').hidden;
  sel('#m-stamps', bookOn);
  sel('#m-explore', !bookOn);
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

// ---------------------------------------------------------------- mobile network: sites, sectors and the coverage simulation
// The layer opens on the masts alone: nothing is computed until asked. Coverage is simulated either for the sites
// chosen on the map (one or several of one operator, alone together, optionally only some of their sectors) or
// for an operator's whole network (the view, or the whole map), on one band or several bands combined.
// The panel, the caption and tags on the map, the path drawer: src/net/panel.js (shared with the Japan mode),
// hosted here on the Kyoto model.
const cellsData = await cellsP;
const network = cellsData ? new CellNetwork(view.scene, world.terrain, cellsData, world.tmesh.children[0].material.userData.uniforms) : null;
const drive = network ? new DriveLayer(view.scene, world.terrain) : null; // imported drive-test points
const rflink = network ? new RfLink(view.scene, world.terrain) : null; // a radio path and the chosen sites' beams in 3D
const cov = network ? new Coverage(view.renderer, world, cellsData) : null;
const multi = cov ? new MultiBand(cov) : null; // several bands combined
// the network on its own: names, streets and trains step aside while it is shown ("RAN only")
let netPrev = null;
const net = createNetworkUI({
  view, panel: $('#network'), canvas: $('#scene'),
  prefs: { get: readPref, set: writePref }, vision: params.get('vision'),
  toast: (html) => toast(html),
  closeOthers: () => closeSheets('#network'),
  syncDock: () => syncDock(),
  focus(on) {
    if (on && !netPrev) {
      netPrev = { places: labels.showPlaces, streets: labels.showStreets, rail: railOn };
      labels.showPlaces = false; labels.showStreets = false;
      setRail(false, { save: false });
    } else if (!on && netPrev) {
      labels.showPlaces = netPrev.places; labels.showStreets = netPrev.streets;
      setRail(netPrev.rail, { save: false });
      netPrev = null;
    }
  },
  // the chosen sites framed in the part of the screen the left column leaves free, on the drawn ground
  flyTo: (x, z, o) => view.flyTo(frameShift(new THREE.Vector3(x, world.terrain.surfaceY(x, z), z), o.distance), o),
  // the ground or a building under a screen point (a roof click reads that building's indoor value)
  pickGround(cx, cy) {
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2((cx / window.innerWidth) * 2 - 1, -(cy / window.innerHeight) * 2 + 1), view.camera);
    const hit = ray.intersectObjects([...world.tmesh.children, ...(world.city ? [world.city] : [])], true)[0];
    return hit ? { x: hit.point.x, z: hit.point.z } : null;
  },
  areaName: 'the whole map',
  areaKm2: () => 178, // 14.6 × 12.2 km
  ground: () => byId.get('daimonji-yama'), // the explainer's section through the terrain
});
net.setContext({ cellsData, network, cov, multi, rflink, drive });

// ---------------------------------------------------------------- layers: what is drawn on the model
const LAYER = {
  names: () => { labels.showPlaces = !labels.showPlaces; syncDock(); },
  streets: () => { labels.showStreets = !labels.showStreets; writePref('streets', labels.showStreets); syncDock(); },
  trains: () => setRail(!railOn),
  network: () => net.setNetwork(!network?.visible),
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
  net.setTheme(t === 'night');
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
const KEYS = [['N', 'Night'], ['L', 'Place names'], ['S', 'Street names'], ['T', 'Trains'], ['C', 'Mobile network'], ['G', 'Smooth terrain'], ['B', 'Stamp book'], ['P', 'Photo mode'], ['H', 'Whole model'], ['/', 'Search'], ['+ −', 'Zoom'], ['?', 'About'], ['Esc', 'Close']];
const QUALITY = { auto: ['Auto', 'Holds 60 fps by adjusting the resolution'], high: ['High', 'Full resolution and every effect. Can drop below 60 fps on laptops.'], low: ['Low', 'Fewer pixels and no ambient occlusion, for older computers.'] };
// [button, settings note, credits-line note, its tooltip, the toast while switching to it]
const TERRAIN = {
  steps: ['Steps', '10 m contour steps cut from the elevation data. Height ×1.6.', 'Hills drawn in 10 m steps, height ×1.6 · the data is smooth', 'Why the hills have steps', 'Cutting the hills into 10 m steps…'],
  smooth: ['Smooth', 'The elevation data as one continuous surface. Height ×1.6.', 'Hills drawn as the smooth elevation data, height ×1.6', 'How the hills are drawn', 'Drawing the hills as one continuous surface…'],
};
function renderSettings() {
  const pop = $('#pop-settings');
  const note = quality === 'auto' ? `${QUALITY.auto[1]} (now ${Math.round(view.q.scale * 100)}%).` : QUALITY[quality][1];
  const tstyle = smoothGround ? 'smooth' : 'steps';
  pop.innerHTML = `<div class="pop-sec">Settings</div>
    <div class="set-row"><div class="set-label">Graphics</div><div class="seg">${Object.entries(QUALITY).map(([k, [l]]) => `<button data-q="${k}" class="${quality === k ? 'on' : ''}">${l}</button>`).join('')}</div><div class="set-note">${note}</div></div>
    <div class="set-row"><div class="set-label">Terrain<kbd>G</kbd></div><div class="seg">${Object.entries(TERRAIN).map(([k, [l]]) => `<button data-terrain="${k}" class="${tstyle === k ? 'on' : ''}" aria-pressed="${tstyle === k}">${l}</button>`).join('')}</div><div class="set-note">${TERRAIN[tstyle][1]}</div></div>
    <button class="set-row" data-set="furi" role="switch" aria-checked="${panel.furigana}"><span class="set-label">Furigana on place cards</span><span class="switch" aria-checked="${panel.furigana}"></span></button>
    <button class="set-row" data-set="fps" role="switch" aria-checked="${showFps}"><span class="set-label">Show frame rate</span><span class="switch" aria-checked="${showFps}"></span></button>
    <div class="pop-hr"></div>
    <div class="pop-sec">Mobile network colours</div>
    ${net.visionControls()}
    <div class="pop-hr"></div>
    <div class="set-row"><div class="set-label">Keyboard</div><div class="keys">${KEYS.map(([k, d]) => `<kbd>${k}</kbd><span>${d}</span>`).join('')}</div></div>`;
  pop.querySelectorAll('[data-q]').forEach((b) => (b.onclick = () => { quality = b.dataset.q; writePref('quality', quality); view.setQuality(quality); renderSettings(); }));
  pop.querySelectorAll('[data-terrain]').forEach((b) => (b.onclick = () => setTerrainStyle(b.dataset.terrain)));
  pop.querySelector('[data-set=fps]').onclick = () => { showFps = !showFps; writePref('fps', showFps); setFps(); renderSettings(); };
  net.bindVision(pop, () => { renderSettings(); if (network?.visible) net.renderNetwork(); });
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
// steps ↔ smooth, live: the ground and everything on it (src/app/restyle.js) → its promise (false when ignored)
function setTerrainStyle(style) {
  const sm = style === 'smooth';
  if (sm === smoothGround || restyling()) return Promise.resolve(false);
  smoothGround = sm;
  writePref('terrain', sm ? 'smooth' : 'steps');
  // a ?terrain= in the address follows the switch (a reload comes back to the address), as in the atlas
  const qp = new URLSearchParams(location.search), s = sm ? 'smooth' : 'steps';
  if (qp.has('terrain') && qp.get('terrain') !== s) { qp.set('terrain', s); history.replaceState(null, '', `?${qp.toString().replace(/%2C/g, ',')}${location.hash}`); }
  renderSettings();
  toast(`<div><div class="toast-k">Terrain</div><div class="toast-t">${TERRAIN[sm ? 'smooth' : 'steps'][4]}</div></div>`, 1800);
  return restyleWorld(world, sm, { view, labels, lanterns, railway, railUI, net }).finally(() => {
    if (smoothGround !== world.terrain.smooth) { smoothGround = world.terrain.smooth; renderSettings(); }
    syncTerrainNote();
  });
}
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
$('#m-stamps').onclick = () => {
  if (!$('#book').hidden) { stamps.close(); return; }
  closeSheets('#book');
  stamps.open();
  syncDock();
};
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
stamps.onStamp = (p) => {
  toast(`${stamps.sealHtml(p)}<div><div class="toast-k">Seal collected</div><div class="toast-t"><span lang="ja">${esc(p.ja)}</span><small>${stamps.count()} of ${pois.length}</small></div></div>`);
  renderPlaces();
  syncDock();
};

// ---------------------------------------------------------------- about
// section: the id of a heading to open at (the button and the ? key toggle the dialog)
function openAbout(section = null) {
  const el = $('#about');
  if (typeof section !== 'string') section = null;
  if (!el.hidden && !section) { el.hidden = true; return; }
  closePop();
  railUI?.closeInfo();
  const sm = world.terrain.smooth; // (the hills as drawn now: Settings → Terrain)
  el.innerHTML = `
    <div class="ri-head"><div><div class="ri-kicker" lang="ja">この模型について</div><div class="ri-title">About this model</div></div><button class="x ri-x" aria-label="Close" data-tip="Close" data-key="Esc">${ICON.close}</button></div>
    <div class="ri-body">
      <p>Kyoto, 14.6 × 12.2 km, built like an architect's site model. ${sm ? 'The hills are drawn as one continuous surface' : 'The hills are cut into 10 m contour boards'} (see below). The streets, rivers, parks and temple grounds come from OpenStreetMap. The city's white blocks are simplified: they follow the real street grid and stand only where real buildings stand. Temples, shrines and the palace use their real footprints.</p>
      ${sm ? `<h4 id="ab-terrain">How the hills are drawn</h4>
      <p>国土地理院's survey gives a smooth, continuous height for every point. The model draws that surface on a 20 m grid and stretches every height 1.6× so the hills read clearly. Buildings, trees and masts stand on it. <b>The mobile-network simulation does not use the drawn surface.</b> It reads the 5 m laser survey directly: real heights, with no stretch.${network ? ' <button class="link ab-ground">How the simulation uses the ground</button>' : ''}</p>
      <p>Settings → Terrain → Steps (or <kbd>G</kbd>) cuts the same surface into flat 10 m layers instead, like a site model made of stacked card. Those terraces are a drawing, not the data.</p>` : `<h4 id="ab-terrain">The steps on the hills are a drawing, not the data</h4>
      <p>The terraces you see on the hills are not real terraces, and they are not in the elevation data. 国土地理院's survey gives a smooth, continuous height for every point. The model cuts that surface into flat 10 m layers, like a site model made of stacked card, and stretches every height 1.6× so the hills read clearly. A steep slope crosses many 10 m cuts in a short distance, so there the layers crowd into a staircase. On the flat city they are hundreds of metres apart.</p>
      <p>Each board is drawn at the top of its 10 m step, so the ground on screen is up to 10 m higher than the real ground (16 m with the stretch). Buildings, trees and masts stand on the boards. <b>The mobile-network simulation does not use the boards.</b> It reads the 5 m laser survey directly: real heights, with no steps and no stretch.${network ? ' <button class="link ab-ground">How the simulation uses the ground</button>' : ''}</p>
      <p>To see the ground without the steps, switch Settings → Terrain to Smooth (or press <kbd>G</kbd>): the same elevation data drawn as one continuous surface, still stretched 1.6×, with the buildings, trees and masts standing on it.</p>`}
      <h4>Learn</h4>
      <ul>
        <li><b>Places.</b> Click a dot for its card: furigana, the meaning of each kanji, an example sentence and words with audio. Opening a card collects its seal in your stamp book (御朱印帳).</li>
        <li><b>Streets.</b> Street names are written along the streets in Japanese.</li>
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
  const ground = el.querySelector('.ab-ground');
  if (ground) ground.onclick = () => { el.hidden = true; net.explain('ground'); };
  if (section) el.querySelector(`#${section}`)?.scrollIntoView({ block: 'start' });
}
// the always-visible note in the credits line: how the hills are drawn (the data is smooth either way)
{
  const [, , text, tip] = TERRAIN[smoothGround ? 'smooth' : 'steps'];
  $('#attribution').insertAdjacentHTML('afterbegin', `<button class="attr-note" data-tip="${tip}">${text}</button> · `);
}
function syncTerrainNote() {
  const b = $('#attribution .attr-note'), [, , text, tip] = TERRAIN[world.terrain.smooth ? 'smooth' : 'steps'];
  if (b) { b.textContent = text; b.dataset.tip = tip; }
}
$('#attribution .attr-note').onclick = () => openAbout('ab-terrain');
$('#about-btn').onclick = openAbout;
$('#logo').onclick = openAbout;

// click a train to ride along; dragging the map (left button) lets go of it
{
  const canvas = $('#scene');
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, b: e.button }; });
  canvas.addEventListener('pointermove', (e) => {
    if (down && down.b === 0 && railUI?.follow && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8) railUI.stopFollow();
    net.pointerMove(e); // what the mast under the pointer is (once a frame)
  });
  canvas.addEventListener('pointerleave', () => net.pointerLeave());
  canvas.addEventListener('pointerup', (e) => {
    if (down && down.b === 0 && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5) {
      // a mast, or the ground under a run (the network takes the click first)
      if (net.click(e)) { /* taken */ }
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
    if (!net.pathEl.hidden) { net.closePath(); return; }
    if (openPop) { closePop(); return; }
    if (openDialog()) { closeDialogs(); return; }
    if (photo) { setPhoto(false); return; }
    if (SHEETS.some((s) => !$(s).hidden)) closeSheets();
    return;
  }
  const act = {
    n: toggleNight, l: LAYER.names, s: LAYER.streets, t: () => railway && LAYER.trains(), c: () => network && LAYER.network(),
    b: () => $('#m-stamps').click(), g: () => e.repeat || setTerrainStyle(smoothGround ? 'steps' : 'smooth'), // (a held G switches once)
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
  // the mobile network: markers, a run's steps and the tiles that come into view, progress, the tags over the masts
  net.update(now);
  // levels of detail; the cached shadow map is redrawn when what casts shadows changed
  const cp = view.camera.position;
  const mPerPx = (2 * Math.tan(THREE.MathUtils.degToRad(view.camera.fov) / 2)) / window.innerHeight;
  if (world.trees.update(cp) | cityLod(world.city, cp, mPerPx, LOD_PX) | landmarksLod(world.landmarks, cp)) view.invalidateShadows();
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
window.__kyoto = { THREE, view, world, labels, select, pois, setLight, trace, network, cov, multi, sim: net.sim, sel: net.sel, drive, rflink, runSim: net.runSim, renderNetwork: net.renderNetwork, selectSite: net.selectSite, pickSite: net.pickSite, setSelection: net.setSelection, setScope: net.setScope, probeAt: net.probeAt, netUI: net, RF_MODEL, toLat, toLon, get railway() { return railway; }, get railUI() { return railUI; }, get frames() { return frames; }, setTerrainStyle, get terrainStyle() { return world.terrain.smooth ? 'smooth' : 'steps'; }, lanterns, ready: true };
