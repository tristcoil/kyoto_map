// The atlas modes (Japan, the United States): pick an area anywhere in the country, then roam it as a white
// model (the Kyoto model's look: terraced terrain, ground textures, white massing, trees), streamed from the
// offline data built by scripts/<country>/ and served at /<country>-data/ (vite.config.js). What differs between
// the countries is in src/japan/countries.js. Nothing here touches the Kyoto mode.

import * as THREE from 'three';
import '../lab/lab.css';
import './japan.css';
import { View } from '../app/view.js';
import { SHARED } from '../render/shared.js';
import { JapanWorld } from './world.js';
import { Picker } from './picker.js';
import { COUNTRIES, fmtLatLon } from './countries.js';
import { ICON } from '../ui/icons.js';
import { esc } from '../lab/plot.js';
import { lonToMx, latToMy, SEA_H } from './tiles.js';
import { createJapanNetwork, networkAbout } from './network.js';

export async function start({ at = null, country: cid = 'japan' } = {}) {
  const C = COUNTRIES[cid] || COUNTRIES.japan;
  const BASE = `${C.data}out/`;
  const ja = C.lang === 'ja';
  // the mobile network: only Japan has its cell data (scripts/japan/cells.mjs; the USA has none)
  const CELLS = C.id === 'japan';
  let nw = null; // the network layer (src/japan/network.js), once the view is up
  const lang = ja ? ' lang="ja"' : '';
  const store = { get: (k, d) => { try { const v = localStorage.getItem(`kyoto.${C.id}.${k}`); return v === null ? d : JSON.parse(v); } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(`kyoto.${C.id}.${k}`, JSON.stringify(v)); } catch { /* unavailable */ } } };
  // the ground drawn in steps (the site model's boards) or as the smooth elevation surface: the choice is shared
  // with the Kyoto model (kyoto.terrain); ?terrain=steps|smooth sets it for this visit
  const TERRAIN_NOTE = { steps: 'Hills drawn in steps, height ×1.6. The elevation data is smooth.', smooth: 'Hills drawn as the smooth elevation data, height ×1.6.' };
  const isTerrain = (s) => s === 'steps' || s === 'smooth';
  let terrainStyle = [new URLSearchParams(location.search).get('terrain'), (() => { try { return JSON.parse(localStorage.getItem('kyoto.terrain')); } catch { return null; } })()].find(isTerrain) || 'steps';
  document.documentElement.dataset.terrain = terrainStyle; // read by the explainer's ground section (src/ui/method.js)
  const root = document.createElement('div');
  root.id = 'japan';
  root.dataset.country = C.id;
  // how the ground is resampled and smoothed (scripts/japan/lib/block.mjs vertexGrid: 129 vertices per z14 tile side, a
  // Gaussian of σ = 1.4 vertices); Japan's in numbers, as the network paragraph of the About panel gives them
  const zStep = (lat) => ((2 * Math.PI * 6378137) / 2 ** 14 / 128) * Math.cos((lat * Math.PI) / 180);
  const smoothing = CELLS
    ? `The model resamples it to one vertex every ${zStep(35).toFixed(1)} m at 35° N (${zStep(43.06).toFixed(0)} m at Sapporo, ${zStep(26.2).toFixed(0)} m at Naha) and smooths it with a Gaussian of 1.4 vertices, σ ≈ ${Math.round(1.4 * zStep(35))} m at 35° N.`
    : 'The model resamples it to one vertex about every 15 m and smooths it over about 20 m.';
  root.innerHTML = `
    <canvas class="lab-canvas jp-canvas" tabindex="0" aria-label="3D model of the chosen area"></canvas>
    <div class="jp-labels" aria-hidden="true"></div>
    <div class="jp-col">
    <aside class="jp-side lab-card" aria-label="${esc(C.title)}">
      <div class="lab-side-head">
        <a class="lab-btn lab-ghost" href="./" aria-label="Main menu">${ICON.back}</a>
        <div class="jp-title"><h1>${esc(C.title)}</h1><p class="jp-place lab-muted"></p></div>
        <button class="lab-btn lab-ghost jp-dn" role="switch" aria-checked="false" aria-label="Night" title="Night (N)"><span class="jp-dn-sun">${ICON.sun}</span><span class="jp-dn-moon">${ICON.moon}</span></button>
        <button class="lab-btn jp-map-btn" aria-label="Choose an area on the map of ${esc(C.the)}">${ICON.globe}<span>Map</span></button>
      </div>
      <div class="jp-search">
        <span class="jp-search-icon">${ICON.search}</span>
        <input type="search" placeholder="${esc(C.searchHint)}" autocomplete="off" spellcheck="false" aria-label="Search places" role="combobox" aria-autocomplete="list" aria-controls="jp-results" aria-expanded="false" />
      </div>
      <ul class="jp-results" id="jp-results" role="listbox" aria-label="Places found" hidden></ul>
      <div class="jp-status lab-muted"><span class="jp-stat"></span><div class="lab-bar"><i></i></div></div>
      <div class="jp-net" hidden>
        <button class="set-row jp-net-btn" role="switch" aria-checked="false"><span class="set-label">Mobile network<kbd>C</kbd></span><span class="switch" aria-checked="false"></span></button>
        <div class="jp-net-info" hidden><span class="jp-net-text"></span><button class="lab-btn jp-net-move" hidden>Move the simulation area here</button><button class="lab-btn lab-ghost jp-net-show" hidden>Show the panel</button><button class="lab-btn lab-ghost jp-net-whole" hidden>Show the whole area</button></div>
      </div>
      <div class="set-row jp-terrain"><span class="set-label" id="jp-terrain-l">Terrain<kbd>G</kbd></span><div class="lab-seg" role="group" aria-labelledby="jp-terrain-l">${['steps', 'smooth'].map((s) => `<button data-terrain="${s}" aria-pressed="${s === terrainStyle}">${s === 'steps' ? 'Steps' : 'Smooth'}</button>`).join('')}</div></div>
      <p class="jp-note"><span class="jp-note-ter">${TERRAIN_NOTE[terrainStyle]}</span><span class="jp-note-net"> The radio simulation reads the smooth data.</span> <button class="jp-about-btn" title="About this model (?)">Why?</button></p>
    </aside>
    <section id="network" class="sheet card" hidden aria-label="Mobile network"></section>
    </div>
    <div class="jp-br"><div class="jp-coords lab-muted" aria-live="off"></div><div class="jp-attr"></div></div>
    <section class="jp-about lab-card" role="dialog" aria-label="About this model" hidden></section>
    <div class="jp-empty lab-card" hidden></div>`;
  document.body.appendChild(root);
  const $ = (s) => root.querySelector(s);

  // ---------------------------------------------------------------- the offline data
  let manifest = null, overview = null;
  try {
    [manifest, overview] = await Promise.all([fetch(`${BASE}${C.archive}.json`).then((r) => (r.ok ? r.json() : null)), fetch(BASE + 'overview.json').then((r) => (r.ok ? r.json() : null))]);
  } catch { /* shown below */ }
  if (!manifest || !overview) {
    $('.jp-side').hidden = true;
    $('.jp-empty').hidden = false;
    const missing = !manifest ? (overview ? `out/${C.archive}.json (the built tiles)` : 'the data folder') : `out/overview.json (run scripts/${C.id}/overview.mjs)`;
    $('.jp-empty').innerHTML = `<h2>No offline data yet</h2><p class="lab-prose">Missing: <code>${esc(missing)}</code>, served at <code>${esc(C.data)}</code> by the dev or preview server. This mode reads its terrain, buildings and roads from a local data folder built once by the scripts in <code>scripts/${esc(C.id)}/</code>:</p>
      <pre>${esc(C.firstBuild)}</pre><p class="lab-prose">${C.firstNote} Then reload this page.</p><a class="lab-btn" href="./">${ICON.back} Menu</a>`;
    addEventListener('keydown', (e) => { if (e.key === 'Escape') location.href = './'; });
    return;
  }
  // credits: each source's terms (GSI: the source and that it was processed; OSM: a link to the licence; …)
  $('.jp-attr').innerHTML = (manifest.attribution || []).map((t) => esc(t).replace('OpenStreetMap contributors', '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>')).join(' · ');

  // ---------------------------------------------------------------- about: how the ground is drawn
  // (the side card's note says how the hills are drawn, in steps or smooth; 'Why?' opens this)
  const about = $('.jp-about');
  // the terrain section follows the Terrain switch (setTerrain re-renders it)
  const farPeaks = C.id === 'japan' ? " (Fuji's top by about 90 m on the coarsest level)" : '';
  const terrainAbout = (style) => style === 'smooth' ? `
      <h3>How the hills are drawn</h3>
      <p>The hills are drawn as one continuous surface: the elevation data itself, with every height stretched 1.6× so the relief reads clearly. There are no steps in this view.</p>
      <p><b>The data.</b> ${esc(C.elevation)} It gives a continuous height for every point. ${smoothing} The height shown next to the coordinates (bottom right) is read from that surface.</p>
      <p><b>Detail.</b> That grid is drawn near the view. Farther away it is coarser and re-smoothed, so distant peaks come out a little lower than the real ones${farPeaks}. Buildings, trees and names stand on the surface.</p>
      <p>The Terrain switch in the side card (or <b>G</b>) shows the steps instead: the same data cut into flat boards every 10 m near the view, like an architect's site model made of stacked card. The steps are a drawing style; they are not in the data.</p>` : `
      <h3>The steps on the hills are a drawing, not the data</h3>
      <p>The terraces you see on the hills are not real terraces, and they are not in the elevation data. The model draws the ground the way an architect's site model is made: cut into flat layers like stacked card, with every height stretched 1.6× so the relief reads clearly.</p>
      <p><b>The data is smooth.</b> ${esc(C.elevation)} It gives a continuous height for every point. ${smoothing} The height shown next to the coordinates (bottom right) is read from that smooth surface.</p>
      <p><b>The steps are made here.</b> The smooth surface is cut at fixed heights above sea level: every 10 m near the view, and coarser farther away (20, 40, 80, 160 m and more) to keep the drawing light. Each step becomes a flat board and each cut a vertical wall. A steep slope crosses many cuts in a short distance, so it turns into a dense staircase. On a plain a board can be hundreds of metres wide.</p>
      <p><b>What the steps change.</b> Only the picture. Near the view a board is drawn up to 10 m above the real ground. Far away, where the steps are coarse, mountains are drawn lower than they are, by up to one step. Buildings, trees and names stand on the board under them. Nothing in this mode is measured from the steps.</p>
      <p>The Terrain switch in the side card (or <b>G</b>) draws the same data without the steps: one continuous surface, still stretched 1.6×. Far away the grid is coarser and re-smoothed, so distant peaks come out a little lower than the real ones${farPeaks}.</p>`;
  about.innerHTML = `
    <div class="jp-about-head"><h2>About this model</h2><button class="lab-btn lab-ghost jp-about-x" aria-label="Close" title="Close (Esc)">${ICON.close}</button></div>
    <div class="jp-about-body lab-prose">
      <p>${esc(C.title)} as a white site model: the ground with roads, water, rail, forest and fields drawn on it, white buildings, trees, place names. It is streamed from offline data built once from open sources (credits at the bottom right). Keys: <b>M</b> map, <b>N</b> night, <b>G</b> terrain steps or smooth, <b>/</b> search, <b>?</b> this panel${CELLS ? ', <b>C</b> mobile network' : ''}.</p>
      <div class="jp-about-ter">${terrainAbout(terrainStyle)}</div>
      ${CELLS ? networkAbout() : ''}
      <p class="lab-muted">More detail: docs/terrain.md in the project.</p>
    </div>`;
  const showAbout = (on) => { about.hidden = !on; if (on) { about.querySelector('.jp-about-x').focus(); nw?.aboutShown(); } };
  about.querySelector('.jp-about-x').onclick = () => showAbout(false);
  $('.jp-about-btn').onclick = () => showAbout(about.hidden);

  // ---------------------------------------------------------------- 3D view
  const view = new View($('.jp-canvas'));
  view.controls.maxDistance = 60000;
  view.controls.minDistance = 60;
  // the model's tiles: one archive (Japan) or one per z10 block (the USA: out/blocks/10/<x>/<y>.pmtiles)
  const archive = manifest.layout === 'blocks' ? { url: 'blocks/', layout: 'blocks' } : { url: `${C.archive}.pmtiles`, layout: 'single' };
  const world = new JapanWorld(view, { url: BASE + archive.url, layout: archive.layout, blocks: manifest.blocks, smooth: terrainStyle === 'smooth' });
  window.__japan = { ...(window.__japan || {}), THREE, view, world, manifest, country: C.id };

  // ---------------------------------------------------------------- terrain: steps or smooth
  // live: the shown tiles stay drawn while they are rebuilt in the new style, nearest first, and swap in place
  // (src/japan/world.js setStyle); the cached shadows follow as they arrive (world.update reports it)
  const terrainBtns = [...root.querySelectorAll('.jp-terrain button')];
  const setTerrain = (s) => {
    if (!isTerrain(s)) return;
    terrainStyle = s;
    document.documentElement.dataset.terrain = s;
    for (const b of terrainBtns) b.setAttribute('aria-pressed', String(b.dataset.terrain === s));
    $('.jp-note-ter').textContent = TERRAIN_NOTE[s];
    about.querySelector('.jp-about-ter').innerHTML = terrainAbout(s);
    world.setStyle(s === 'smooth');
    try { localStorage.setItem('kyoto.terrain', JSON.stringify(s)); } catch { /* unavailable */ }
    // a ?terrain= in the address follows the switch (the address is what a reload comes back to)
    const qp = new URLSearchParams(location.search);
    if (qp.has('terrain') && qp.get('terrain') !== s) { qp.set('terrain', s); history.replaceState(null, '', `?${qp.toString().replace(/%2C/g, ',')}`); }
  };
  for (const b of terrainBtns) b.onclick = () => setTerrain(b.dataset.terrain);
  window.__japan.setTerrainStyle = setTerrain;
  Object.defineProperty(window.__japan, 'terrainStyle', { get: () => terrainStyle, configurable: true });

  // ---------------------------------------------------------------- day and night
  // The switch moves the sun, as in the Kyoto model: it sets through dusk (and rises the other way), the lit
  // windows come on, and the interface and the area map turn dark once the lamps are lit. The choice is shared
  // with the menu and the other modes.
  const SUN = { day: { az: 300, el: 33 }, night: { az: 160, el: -16 } };
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let night = document.documentElement.dataset.theme === 'night';
  let sun = { ...(night ? SUN.night : SUN.day) }, tween = null, sunKey = '';
  const dn = $('.jp-dn');
  const setTheme = (t) => {
    if (document.documentElement.dataset.theme === t) return;
    document.documentElement.dataset.theme = t;
    nw?.setNight(t === 'night');
    const meta = document.querySelector('meta[name=theme-color]');
    if (meta) meta.content = t === 'night' ? '#121419' : '#efede8';
  };
  const applySun = () => {
    view.sunStep = tween ? 3 : 0.25; // while it travels, the shadows move in 3° steps (a dozen redraws)
    view.applyLighting(sun.az, sun.el);
    if (view.sunKey !== sunKey) { sunKey = view.sunKey; view.invalidateShadows(); }
  };
  const setNight = (on) => {
    night = on;
    dn.setAttribute('aria-checked', String(on));
    dn.setAttribute('aria-label', 'Night');
    dn.title = on ? 'Day (N)' : 'Night (N)';
    // (back to day: the Kyoto model's own day look, day, golden hour or Kyoto time, which it keeps apart)
    try { localStorage.setItem('kyoto.light', JSON.stringify(on ? 'night' : (() => { try { const d = JSON.parse(localStorage.getItem('kyoto.dayMode') || 'null'); return ['day', 'golden', 'live'].includes(d) ? d : 'day'; } catch { return 'day'; } })())); } catch { /* unavailable */ }
    const to = on ? SUN.night : SUN.day;
    // the sun travels only when the model is on screen
    if (!reduced && placed && picker.el.hidden) tween = { from: { ...sun }, to, t0: performance.now(), dur: 2600 };
    else { tween = null; sun = { ...to }; applySun(); setTheme(on ? 'night' : 'day'); }
  };
  const stepSun = (now) => {
    if (!tween) return;
    const { from, to } = tween;
    const u = Math.min(1, (now - tween.t0) / tween.dur), e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
    // between two daylit looks the sun moves the short way round; when it sets or rises only its height changes
    let az = to.az;
    if ((from.el > 0) === (to.el > 0)) az = from.az + ((((to.az - from.az + 540) % 360) - 180) * e);
    else if (from.el > 0) az = from.az;
    sun = { az, el: from.el + (to.el - from.el) * e };
    if (u >= 1) { tween = null; sun = { ...to }; }
    applySun();
    const n = SHARED.uNight.value;
    if (!tween) setTheme(night ? 'night' : 'day');
    else if (n > 0.55) setTheme('night');
    else if (n < 0.4) setTheme('day');
  };
  dn.setAttribute('aria-checked', String(night));
  dn.title = night ? 'Day (N)' : 'Night (N)';
  dn.onclick = () => setNight(!night);
  applySun();

  // ---------------------------------------------------------------- choosing a place
  let placeName = '', placedAt = null, placed = false;
  // a place is open only inside what was built (a stale ?at or saved place elsewhere opens the map instead)
  const [bw, bs, be, bn] = manifest.bounds || [-180, -90, 180, 90];
  const inData = (lon, lat) => lon >= bw && lon <= be && lat >= bs && lat <= bn;
  const go = (lon, lat, { dist = 5200, az = -0.55, polar = 0.98, name = '', fly = false } = {}) => {
    $('.jp-place').textContent = name || fmtLatLon(lat, lon);
    placeName = name;
    placedAt = [lon, lat];
    placed = true;
    if (fly && world.shown.size) {
      // fly within the current scene; the origin follows by itself
      const p = world.toWorld(lon, lat);
      p.y = view.controls.target.y;
      view.flyTo(p, { distance: Math.min(dist, 9000), polar, duration: 2.2 });
    } else {
      world.setOrigin(lon, lat);
      view.stopAnim();
      view.controls.target.set(0, 0, 0);
      view.camera.position.setFromSpherical(new THREE.Spherical(dist, polar, az));
      view.controls.update();
      view.shadowFrame = null;
    }
    picker.show(false);
    picker.setCurrent(lon, lat);
    store.set('last', [lon, lat, name]);
  };
  const side = $('.jp-side');
  const picker = new Picker(root, overview, BASE, {
    country: C, archive, manifest, onPick: (lon, lat) => go(lon, lat), onClose: () => picker.show(false), current: store.get('last', null),
    // the map frames the country right of the side card
    insets: () => ({ left: innerWidth > 760 && !side.hidden ? side.getBoundingClientRect().right + 8 : 0 }),
  });
  const showPicker = picker.show.bind(picker);
  picker.show = (on) => {
    const wasOpen = !picker.el.hidden;
    // the dot on the map: where the 3D view is now (it moves while you roam)
    // (only when the view has moved since the map last showed it: a map panned by hand stays where it was)
    if (on && placed && !wasOpen) {
      const t = view.controls.target, [mx, my] = world.toMerc(t.x, t.z), c = picker.current;
      if (!c || Math.hypot(mx - c[0], my - c[1]) * world.origin.k > 300) { const [lon, lat] = world.toLonLat(t.x, t.z); picker.setCurrent(lon, lat); }
    }
    showPicker(on, { closable: placed });
    if (!on && wasOpen && placed) $('.jp-map-btn').focus({ preventScroll: true });
    if (on) $('.jp-stat').textContent = 'Click a place to open it in 3D. Drag to pan, scroll or pinch to zoom, double-click to zoom in. Keys: 0 whole country · M map · / search · N night.';
    else if (!placed) showPicker(true);
    root.classList.toggle('jp-picking', !picker.el.hidden); // the network's panel and overlays step aside
  };
  $('.jp-map-btn').onclick = () => picker.show(picker.el.hidden || !placed);
  window.__japan.picker = picker;

  // search, offline over the place index: names (in Japan kanji, kana in hiragana or katakana, or rōmaji)
  const norm = (s) => (s || '').replace(/[ヶヵ]/g, (c) => (c === 'ヶ' ? 'ケ' : 'カ')).normalize('NFKC').toLowerCase().replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60)).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[\s\-ー'’.]/g, '');
  const index = overview.places.map((p) => [norm(p[0]), norm(p[1]), norm(p[2]), norm(p[3])]);
  const results = $('.jp-results'), input = $('.jp-search input');
  let hits = [], cur = 0;
  const showResults = () => {
    const q = norm(input.value);
    hits = [];
    if (q) {
      // every place is scored (exact, then prefix, then substring); the index is ordered by kind and rank
      for (let i = 0; i < index.length; i++) {
        const k = index[i];
        const s = k[0] === q || k[1] === q || k[2] === q || k[3] === q ? 0 : k.some((v) => v.startsWith(q)) ? 1 : k.some((v) => v.includes(q)) ? 2 : -1;
        if (s < 0) continue;
        hits.push([s, i]);
        if (hits.length > 400) { hits.sort((a, b) => a[0] - b[0] || overview.places[a[1]][4] - overview.places[b[1]][4] || overview.places[b[1]][7] - overview.places[a[1]][7]); hits.length = 50; }
      }
      hits.sort((a, b) => a[0] - b[0] || overview.places[a[1]][4] - overview.places[b[1]][4] || overview.places[b[1]][7] - overview.places[a[1]][7]);
      hits = hits.slice(0, 12).map((h) => h[1]);
    }
    cur = 0;
    results.hidden = !hits.length;
    input.setAttribute('aria-expanded', String(!!hits.length));
    if (hits.length) input.setAttribute('aria-activedescendant', 'jp-r0'); else input.removeAttribute('aria-activedescendant');
    results.innerHTML = hits.map((i, n) => { const p = overview.places[i]; return `<li role="option" id="jp-r${n}" data-i="${i}" aria-selected="${n === 0}"><b${lang}>${esc(p[0])}</b> <span${lang} class="jp-kana">${esc(p[1])}</span><small>${esc(C.kinds[p[4]] || '')}${p[2] || p[3] ? ` · ${esc(p[2] || p[3])}` : ''}</small></li>`; }).join('');
  };
  const choose = (i) => { const p = overview.places[i]; results.hidden = true; input.value = ''; input.blur(); go(p[5], p[6], { name: ja ? `${p[0]}${p[1] ? `（${p[1]}）` : ''}` : `${p[0]}${p[2] ? `, ${p[2]}` : ''}`, dist: p[4] <= 1 ? 7000 : 2400, fly: false }); };
  input.addEventListener('input', showResults);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); cur = (cur + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % Math.max(1, hits.length); [...results.children].forEach((li, n) => li.setAttribute('aria-selected', n === cur)); input.setAttribute('aria-activedescendant', `jp-r${cur}`); }
    else if (e.key === 'Enter' && hits.length) choose(hits[cur]);
    else if (e.key === 'Escape') { input.value = ''; results.hidden = true; input.blur(); e.stopPropagation(); }
  });
  results.addEventListener('click', (e) => { const li = e.target.closest('li'); if (li) choose(+li.dataset.i); });

  // ---------------------------------------------------------------- keys
  addEventListener('keydown', (e) => {
    if (e.target.closest?.('input:not([type=checkbox])')) return; // typing; a ticked box keeps the keys (the area map's states)
    // Escape: the network's explainer (full screen), the About panel, the radio-path drawer, the network panel,
    // then the map as before
    if (e.key === 'Escape' && nw?.escapeExplainer()) return;
    if (e.key === 'Escape' && !about.hidden) showAbout(false);
    else if (e.key === 'Escape' && picker.el.hidden && nw?.escape()) { /* taken */ }
    else if (e.key === '?') showAbout(about.hidden);
    else if (e.key === 'Escape') {
      // the map open: a pinned note closes first, then the map (back to the place), then the mode
      if (!picker.el.hidden) { if (picker.pinned) picker.unpin(); else if (placed) picker.show(false); else location.href = './'; }
      else picker.show(true);
    }
    else if (e.key === 'm' || e.key === 'M') picker.show(picker.el.hidden);
    else if (e.key === 'n' || e.key === 'N') setNight(!night);
    // (not on auto-repeat: a held key would flip the style over and over, each switch dropping the cached tiles)
    else if ((e.key === 'g' || e.key === 'G') && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && !e.target.closest?.('textarea, select')) setTerrain(terrainStyle === 'smooth' ? 'steps' : 'smooth');
    else if ((e.key === 'c' || e.key === 'C') && nw && placed && picker.el.hidden && !e.ctrlKey && !e.metaKey && !e.altKey) nw.toggle();
    else if (e.key === '/') { e.preventDefault(); input.focus(); }
  });

  // the start: ?at=lat,lon[,distance,azimuth,polar], else the last place, else the picker
  const a = at && at.split(',').map(Number);
  const last = store.get('last', null);
  if (a && a.length >= 2 && a.every((v) => v === v) && inData(a[1], a[0])) go(a[1], a[0], { dist: a[2] || 5200, az: a[3] ?? -0.55, polar: a[4] ?? 0.98 });
  else if (Array.isArray(last) && last.length >= 2 && inData(last[0], last[1])) go(last[0], last[1], { name: last[2] || '' });
  else picker.show(true);
  view.controls.addEventListener('start', () => view.stopAnim());

  // ---------------------------------------------------------------- labels (in Japan kanji with the reading under it)
  const labelsEl = $('.jp-labels');
  const pool = [];
  const LABEL_MAX = 36;
  const labelState = { minor: true }, MINOR_LABELS = new Set([2, 3, 4, 6, 7]); // villages, quarters, stations, temples, shrines
  const v3 = new THREE.Vector3();
  // beyond the detail tiles (≈5 km) the names come from the place index: cities, towns, peaks, castles, islands
  const far = overview.places.filter((p) => [0, 1, 5, 7, 8, 9].includes(p[4])).map((p) => ({ l: [p[4], 0, 0, p[0], p[1], p[2], p[3], p[7]], mx: lonToMx(p[5]), my: latToMy(p[6]), v: -1, y: null }));
  const FAR_REACH = { 0: 60000, 1: 25000, 5: 15000, 7: 20000, 8: 12000, 9: 20000 };
  // on a grid of ≈40 km Mercator cells, so only the places around the camera are looked at (the USA has ≈175 k)
  const FG = 40000, farGrid = new Map();
  for (const f of far) { const k = `${Math.floor(f.mx / FG)},${Math.floor(f.my / FG)}`; if (!farGrid.has(k)) farGrid.set(k, []); farGrid.get(k).push(f); }
  function* farLabels() {
    const o = world.origin, cam = view.camera.position, ver = world.shownVersion;
    const [cmx, cmy] = world.toMerc(cam.x, cam.z), r = Math.ceil(60000 / o.k / FG);
    const gx = Math.floor(cmx / FG), gy = Math.floor(cmy / FG);
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) for (const f of farGrid.get(`${gx + dx},${gy + dy}`) || []) {
      const x = (f.mx - o.mx) * o.k, z = (f.my - o.my) * o.k;
      if (Math.hypot(x - cam.x, z - cam.z) > FAR_REACH[f.l[0]]) continue;
      if (f.v !== ver || f.ox !== o.mx) { f.y = world.groundY(x, z); f.v = ver; f.ox = o.mx; }
      if (f.y !== null) yield [f.l, x, f.y, z];
    }
  }
  function placeLabels() {
    const cam = view.camera.position, cands = [];
    for (const [l, x, y, z] of [...world.labels(), ...farLabels()]) {
      const [kind, , , , , , , rank] = l;
      if (!labelState.minor && MINOR_LABELS.has(kind)) continue; // set aside while the network is shown
      const d = Math.hypot(x - cam.x, y - cam.y, z - cam.z);
      // what is worth a label at this distance
      // (kind 7 is a shrine in Japan, a park or protected area in the USA, ranked by its area there)
      const reach = kind === 0 ? 60000 : kind === 1 ? 25000 : kind === 4 ? 8000 : kind === 2 ? 4500 : kind === 8 ? 12000 : kind === 5 ? 15000 : kind === 9 ? 20000 : kind === 7 && rank > 2e5 ? Math.min(40000, 1500 + Math.sqrt(rank) * 4) : (kind === 6 || kind === 7) ? (rank > 8000 ? 6000 : rank > 1500 ? 2500 : 800) : kind === 3 ? 900 : 0;
      if (d > reach) continue;
      const prio = (kind === 0 ? 0 : kind === 1 ? 1 : kind === 8 ? 2 : kind === 4 ? 3 : kind === 5 ? 4 : kind === 2 ? 5 : kind === 9 ? 5 : kind === 6 || kind === 7 ? 6 : 7) * 1e6 + d - Math.min(rank, 9e5) * 0.01;
      cands.push([prio, l, x, y, z]);
    }
    cands.sort((p, q) => p[0] - q[0]);
    const boxes = [], W = innerWidth, H = innerHeight, named = new Map();
    let n = 0;
    for (const [, l, x, y, z] of cands) {
      if (n >= LABEL_MAX) break;
      const same = named.get(l[3]);
      // the same name close by is one place (a city can be both a point and an area's centre in OSM)
      if (same && same.some(([qx, qz]) => Math.hypot(qx - x, qz - z) < (l[0] <= 1 ? 6000 : 400))) continue;
      if (same) same.push([x, z]); else named.set(l[3], [[x, z]]);
      v3.set(x, y + 6, z).project(view.camera);
      if (v3.z > 1 || v3.x < -1.05 || v3.x > 1.05 || v3.y < -1.05 || v3.y > 1.05) continue;
      const sx = (v3.x * 0.5 + 0.5) * W, sy = (-v3.y * 0.5 + 0.5) * H;
      const w = Math.max(40, l[3].length * (l[0] <= 1 ? 15 : 13)) + 8, h = l[4] ? 34 : 22;
      const r = [sx - w / 2, sy - h, sx + w / 2, sy];
      if (boxes.some((b) => r[0] < b[2] && r[2] > b[0] && r[1] < b[3] && r[3] > b[1])) continue;
      boxes.push(r);
      let el = pool[n];
      if (!el) { el = document.createElement('div'); el.className = 'jp-label'; labelsEl.appendChild(el); pool.push(el); }
      const k = `${l[0]}|${l[3]}|${l[4]}`;
      if (el.dataset.k !== k) {
        el.dataset.k = k;
        el.className = `jp-label k${l[0]}`;
        el.innerHTML = `<span${lang} class="jp-l-name">${esc(l[3])}</span>${l[4] ? `<span${lang} class="jp-l-kana">${esc(l[4])}</span>` : ''}`;
      }
      el.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px) translate(-50%, -100%)`;
      el.hidden = false;
      n++;
    }
    for (let i = n; i < pool.length; i++) pool[i].hidden = true;
  }

  // ---------------------------------------------------------------- the mobile network (Japan)
  if (CELLS) {
    nw = createJapanNetwork({
      root, view, world, C, store, about, labels: labelState, vision: new URLSearchParams(location.search).get('vision'),
      placeName: () => ({ name: placeName, lon: placedAt?.[0], lat: placedAt?.[1] }),
    });
    const api = nw.api;
    Object.assign(window.__japan, { net: nw.net, network: api, openNetwork: api.openNetwork, closeNetwork: api.closeNetwork, moveAreaHere: api.moveAreaHere });
    Object.defineProperty(window.__japan, 'area', { get: () => api.area, configurable: true });
  }

  // ---------------------------------------------------------------- the loop
  const stat = $('.jp-stat'), bar = $('.jp-status .lab-bar i'), coords = $('.jp-coords');
  let lastUi = 0, lastUrl = 0, maxLoading = 1, frames = 0, shadowDue = false, lastShadow = 0;
  const loop = (now) => {
    requestAnimationFrame(loop);
    if (document.hidden || !placed) return;
    if (!picker.el.hidden) { if (tween) { tween.t0 = -1e9; stepSun(now); } return; }
    stepSun(now);
    view.adaptResolution(now);
    SHARED.uTime.value = now / 1000;
    view.update(now);
    world.rebaseIfFar();
    // the target rides on the ground; the camera never goes under it
    const t = view.controls.target, cam = view.camera.position;
    const gy = world.groundY(t.x, t.z);
    if (gy !== null) {
      const dy = (gy - t.y) * (view.anim ? 1 : 0.12);
      if (Math.abs(dy) > 0.01) { t.y += dy; cam.y += dy; }
    }
    const cy = world.groundY(cam.x, cam.z);
    if (cy !== null && cam.y < cy + 25) cam.y = cy + 25;
    const changed = world.update(view.camera);
    world.realise(5);
    const mPerPx = (2 * Math.tan(THREE.MathUtils.degToRad(view.camera.fov) / 2)) / innerHeight;
    // the cached shadow map is redrawn when what casts shadows changed, at most every 0.4 s while tiles stream in
    if (world.lod(cam, mPerPx, 1.3) || changed) shadowDue = true;
    if (shadowDue && now - lastShadow > 400) { view.invalidateShadows(); shadowDue = false; lastShadow = now; }
    world.sea.position.x = t.x; world.sea.position.z = t.z;
    view.syncCamera();
    // the mobile network: the area's frame, markers, a run's steps, tags (after the camera is final)
    nw?.frame(now);
    if (frames % 2 === 0) placeLabels();
    view.draw();
    frames++;
    if (now - lastUi > 250) {
      lastUi = now;
      const s = world.stats;
      maxLoading = s.loading ? Math.max(maxLoading, s.loading) : 1;
      if (world.fatal) stat.textContent = world.fatal;
      else stat.textContent = s.loading ? `Loading ${s.loading} tile${s.loading > 1 ? 's' : ''}…` : `${s.tiles} tiles · ${s.buildings.toLocaleString()} buildings · ${((s.all || 0) / 1e6).toFixed(1)} M triangles`;
      bar.style.width = s.loading ? `${Math.round((1 - s.loading / maxLoading) * 100)}%` : '100%';
      const [lon, lat] = world.toLonLat(t.x, t.z);
      // a searched place's name stays while the view is near it
      if (placeName && placedAt && Math.hypot((lon - placedAt[0]) * 91, (lat - placedAt[1]) * 111) > 4) { placeName = ''; }
      if (!placeName) $('.jp-place').textContent = fmtLatLon(lat, lon);
      const h = gy !== null ? world.heightAt?.(t.x, t.z) : null;
      coords.textContent = `${fmtLatLon(lat, lon).replace(', ', '  ')}${h != null ? `  ·  ${Math.abs(h - SEA_H) < 1e-3 ? 'sea' : `${Math.round(h)} m`}` : ''}`;
      // the view in the address, so a reload (or a bookmark) comes back here
      if (now - lastUrl > 1500 && !view.anim) {
        lastUrl = now;
        const sph = new THREE.Spherical().setFromVector3(new THREE.Vector3().subVectors(cam, t));
        const qp = new URLSearchParams(location.search);
        qp.set('play', C.id);
        qp.set('at', `${lat.toFixed(5)},${lon.toFixed(5)},${Math.round(sph.radius)},${sph.theta.toFixed(2)},${sph.phi.toFixed(2)}`);
        const q = `?${qp.toString().replace(/%2C/g, ',')}`;
        if (location.search !== q) history.replaceState(null, '', q);
        store.set('last', [lon, lat, placeName]);
      }
    }
  };
  requestAnimationFrame(loop);
}
