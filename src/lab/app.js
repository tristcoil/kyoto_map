// The propagation lab: synthetic worlds that isolate one mechanism of the radio model each, the simulation's
// map of them (computed by the Kyoto simulation's own shader), and its loss along an analysis line next to
// references that are known to hold for that geometry. Click anywhere for that path's profile and budget.

import './lab.css';
import { LabScene, RAMPS, CAUSES, SERVERS } from './scene.js';
import { LabGPU } from './gpu.js';
import { SCENARIOS, GROUPS, byId } from './scenarios.js';
import { buildLab } from './world.js';
import { modelAlong, referencesAlong, peSpecFor, cloud } from './analysis.js';
import { lineChart, cloudChart, compareAll, STYLE } from './charts.js';
import { esc } from './plot.js';
import { tracePath } from '../rf/path.js';
import { profileChart, waterfall } from '../ui/charts.js';
import { BANDS } from '../rf/engine.js';
import { FINDINGS } from './findings.js';
import { ICON } from '../ui/icons.js';

const BAND_KEYS = ['b28', 'b8', 'b3', 'b1', 'b42', 'n78', 'n79'];
const MODES = [['rsrp', 'Signal'], ['excess', 'Loss'], ['cause', 'Cause'], ['server', 'Cells']];
const f1 = (v, d = 1) => `${v < 0 && Math.abs(v) >= 0.5 * 10 ** -d ? '−' : ''}${Math.abs(v).toFixed(d)}`;
const signed = (v, d = 1) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(d)}`;
const store = { get: (k, d) => { try { const v = localStorage.getItem('kyoto.lab.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } }, set: (k, v) => { try { localStorage.setItem('kyoto.lab.' + k, JSON.stringify(v)); } catch { /* unavailable */ } } };

export async function start({ scenario = null } = {}) {
  const root = document.createElement('div');
  root.id = 'lab';
  root.innerHTML = `
    <canvas class="lab-canvas" tabindex="0" aria-label="Map of the scenario"></canvas>
    <aside class="lab-side lab-card" aria-label="Scenarios">
      <div class="lab-side-head">
        <a class="lab-btn lab-ghost" href="./" aria-label="Main menu">${ICON.back}</a>
        <h1>Propagation lab</h1>
        <a class="lab-btn lab-ghost" href="./?play=reference" target="_blank" rel="noopener">Equations</a>
      </div>
      <div class="lab-side-body lab-scroll"></div>
    </aside>
    <section class="lab-dock lab-card" aria-label="Analysis">
      <div class="lab-dock-head">
        <div class="lab-seg dock-tabs"><button data-tab="analysis" aria-pressed="true">Model vs reference</button><button data-tab="path" aria-pressed="false">Clicked path</button></div>
        <div class="lab-seg dock-lines"></div>
        <span class="grow"></span>
        <span class="lab-muted pe-status"></span>
        <button class="lab-btn lab-ghost dock-toggle" aria-label="Collapse">${ICON.chev}</button>
      </div>
      <div class="lab-dock-body"></div>
    </section>
    <div class="lab-tip" hidden></div>`;
  document.body.appendChild(root);
  const $ = (s) => root.querySelector(s);
  const side = $('.lab-side-body'), dock = $('.lab-dock'), body = $('.lab-dock-body'), tip = $('.lab-tip');

  const view = new LabScene($('.lab-canvas'));
  view.setTheme(document.documentElement.dataset.theme);
  const gpu = new LabGPU(view.renderer);
  const S = {
    id: scenario && byId(scenario) && scenario !== 'sandbox' ? scenario : store.get('scenario', SCENARIOS[0].id),
    params: {}, band: null, mode: store.get('mode', 'rsrp'), tab: 'analysis', line: 0, probe: null, pe: new Map(), cloud: new Map(),
  };
  if (!byId(S.id)) S.id = SCENARIOS[0].id;
  let lab = null, analysisCache = null;

  // ---------------------------------------------------------------- the PE reference, in a worker
  let worker = null, peJob = 0;
  const peKey = (line) => JSON.stringify([S.id, S.params, lab.band.f, line.id]);
  function runPE(line) {
    const key = peKey(line);
    if (S.pe.has(key) || !lab.geo.refs.pe) return;
    worker?.terminate();
    worker = new Worker(new URL('./pe-worker.js', import.meta.url), { type: 'module' });
    const id = ++peJob;
    const status = $('.pe-status');
    status.textContent = 'Exact reference: computing…';
    worker.onmessage = (e) => {
      if (e.data.id !== id) return;
      if (e.data.progress !== undefined) { status.textContent = `Exact reference: ${Math.round(e.data.progress * 100)}%`; return; }
      S.pe.set(key, e.data.result);
      status.textContent = '';
      worker.terminate(); worker = null;
      analysisCache = null;
      renderDock();
    };
    worker.postMessage({ id, spec: peSpecFor(lab, line) });
  }

  // ---------------------------------------------------------------- a scenario
  function load(id, { keepParams = false } = {}) {
    S.id = id; store.set('scenario', id);
    const scn = byId(id);
    if (!keepParams) { S.params = Object.fromEntries(Object.entries(scn.params || {}).map(([k, v]) => [k, v.value])); S.band = scn.band; S.line = 0; }
    history.replaceState(null, '', `?play=lab&s=${id}`);
    rebuild({ frame: !keepParams });
  }
  function rebuild({ frame = false } = {}) {
    const scn = byId(S.id);
    lab = buildLab(scn, { params: S.params, band: S.band, bel: S.params.bel });
    view.setExag(scn.camera.exag ?? 1);
    view.setWorld(lab);
    view.setMode(S.mode, { noise: 10 ** ((-174 + 10 * Math.log10(lab.band.scs * 1000) + lab.band.nf) / 10), load: 0.5 });
    if (frame) view.frame(scn.camera);
    gpu.setWorld(lab);
    gpu.run({ onPreview: (rt) => view.setSim(rt, lab.grid * 4), onDone: (rt) => { view.setSim(rt, lab.grid); status(); } });
    S.probe = null; view.showPath(null);
    analysisCache = null;
    renderSide();
    renderDock();
    const line = lab.geo.lines[S.line] ?? lab.geo.lines[0];
    if (line && S.line >= 0) runPE(line);
  }
  function status() {
    const el = side.querySelector('.lab-status');
    if (!el) return;
    if (gpu.state === 'running' || gpu.state === 'reading') el.innerHTML = `Computing the map… ${Math.round(gpu.progress() * 100)}%<div class="lab-bar"><i style="width:${Math.round(gpu.progress() * 100)}%"></i></div>`;
    else if (gpu.state === 'done') el.textContent = `${(lab.W * lab.H).toLocaleString('en')} cells of ${lab.grid} m, ${lab.secs.length} antenna${lab.secs.length > 1 ? 's' : ''}, computed in ${(gpu.ms / 1000).toFixed(1)} s on the GPU`;
  }

  // ---------------------------------------------------------------- the left column
  function verdictBadge(id) {
    const v = FINDINGS[id];
    return v ? `<span class="badge ${v.level}">${esc(v.badge)}</span>` : '';
  }
  function renderSide() {
    const scn = byId(S.id);
    const list = GROUPS.map(([g, name]) => `<li class="grp">${name}</li>${SCENARIOS.filter((s) => s.group === g).map((s) => `<li><button data-id="${s.id}" aria-current="${s.id === S.id}"><span>${esc(s.title)}</span><small>${esc(s.short)}</small><span class="verdict">${verdictBadge(s.id)}</span></button></li>`).join('')}`).join('');
    const idx = SCENARIOS.findIndex((s) => s.id === S.id);
    const params = Object.entries(scn.params || {}).map(([k, p]) => p.options
      ? `<label class="lab-field"><span>${esc(p.label)}</span><select data-p="${k}">${p.options.map(([v, l]) => `<option value="${v}" ${S.params[k] === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`
      : `<label class="lab-field"><span>${esc(p.label)}</span><output>${S.params[k]}${p.unit ? ` ${p.unit}` : ''}</output><input type="range" data-p="${k}" min="${p.min}" max="${p.max}" step="${p.step}" value="${S.params[k]}"></label>`).join('');
    const bands = BAND_KEYS.map((k) => `<option value="${k}" ${k === S.band ? 'selected' : ''}>${BANDS[k].label} (${BANDS[k].f} MHz)</option>`).join('');
    side.innerHTML = `
      <details class="lab-picker" ${S.pickerOpen ? 'open' : ''}><summary><span class="lab-muted">Scenario ${idx + 1} of ${SCENARIOS.length}</span><span class="lab-picker-all">All scenarios</span></summary><ul class="lab-list" aria-label="Scenarios">${list}</ul></details>
      <div class="lab-scn-row"><div class="lab-scn-title">${esc(scn.title)}</div>${verdictBadge(S.id)}
        <button class="lab-btn lab-ghost" data-step="-1" aria-label="Previous scenario">${ICON.left}</button><button class="lab-btn lab-ghost" data-step="1" aria-label="Next scenario">${ICON.right}</button></div>
      <div class="lab-prose">${scn.about}</div>
      <div class="lab-h">Inputs</div>
      <label class="lab-field"><span>Frequency</span><select data-band>${bands}</select></label>
      ${params}
      <div class="lab-h">Map shows</div>
      <div class="lab-seg modes">${MODES.map(([k, l]) => `<button data-mode="${k}" aria-pressed="${k === S.mode}">${l}</button>`).join('')}</div>
      <div class="lab-legend">${legendHtml()}</div>
      <div class="lab-status"></div>`;
    side.querySelectorAll('.lab-list button').forEach((b) => (b.onclick = () => { S.pickerOpen = false; load(b.dataset.id); }));
    side.querySelector('.lab-picker').ontoggle = (e) => { S.pickerOpen = e.target.open; };
    side.querySelectorAll('[data-step]').forEach((b) => (b.onclick = () => load(SCENARIOS[(idx + +b.dataset.step + SCENARIOS.length) % SCENARIOS.length].id)));
    side.querySelector('[data-band]').onchange = (e) => { S.band = e.target.value; rebuild(); };
    side.querySelectorAll('[data-p]').forEach((el) => {
      const k = el.dataset.p, p = scn.params[k];
      if (el.tagName === 'SELECT') el.onchange = () => { S.params[k] = el.value; rebuild(); };
      else {
        el.oninput = () => { el.previousElementSibling.textContent = `${el.value}${p.unit ? ` ${p.unit}` : ''}`; };
        el.onchange = () => { S.params[k] = +el.value; rebuild(); };
      }
    });
    side.querySelectorAll('[data-mode]').forEach((b) => (b.onclick = () => { S.mode = b.dataset.mode; store.set('mode', S.mode); view.setMode(S.mode, { noise: 10 ** ((-174 + 10 * Math.log10(lab.band.scs * 1000) + lab.band.nf) / 10) }); renderSide(); }));
    status();
  }
  function legendHtml() {
    if (S.mode === 'cause') return `<div class="cats">${CAUSES.map(([n, c]) => `<span><i style="background:${c}"></i>${n}</span>`).join('')}</div>`;
    if (S.mode === 'server') return `<div class="cats">${lab.secs.map((s, i) => `<span><i style="background:${SERVERS[i % 8]}"></i>Antenna ${i + 1}${s.azDeg !== null ? ` (${s.azDeg}°)` : ''}</span>`).join('')}</div>`;
    const R = RAMPS[S.mode === 'excess' ? 'excess' : 'signal'], st = R.stops;
    const grad = `linear-gradient(90deg, ${st.map(([v, c], i) => `${c} ${(i / (st.length - 1)) * 100}%`).join(', ')})`;
    const below = S.mode === 'rsrp' ? `<div class="cats"><span><i style="background:${R.below}"></i>Below ${R.floor} dBm: no service</span><span>Lines every 10 dB</span></div>` : '<div class="cats"><span>Lines every 10 dB</span></div>';
    return `<span>${st[0][0]}</span><div class="ramp" style="background:${grad}"></div><span>${st.at(-1)[0]} ${R.unit}</span>${below}`;
  }

  // ---------------------------------------------------------------- the dock: analysis and the clicked path
  function lines() {
    const L = lab.geo.lines.map((l, i) => [i, l.name]);
    if (lab.geo.refs.cloud) L.unshift([-1, 'All street spots']);
    return L;
  }
  function renderDock() {
    $('.dock-tabs').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.tab === S.tab));
    const L = lines();
    if (lab.geo.refs.cloud && S.line === 0 && !analysisCache) S.line = S.line; // keep
    $('.dock-lines').innerHTML = S.tab === 'analysis' && L.length > 1 ? L.map(([i, n]) => `<button data-line="${i}" aria-pressed="${i === S.line}">${esc(n)}</button>`).join('') : '';
    $('.dock-lines').hidden = !(S.tab === 'analysis' && L.length > 1);
    $('.dock-lines').querySelectorAll('button').forEach((b) => (b.onclick = () => { S.line = +b.dataset.line; analysisCache = null; renderDock(); const ln = lab.geo.lines[S.line]; if (ln) runPE(ln); }));
    if (S.tab === 'path') return renderPath();
    renderAnalysis();
  }
  function renderAnalysis() {
    const w = Math.max(520, Math.min(980, body.clientWidth - 360));
    if (S.line < 0) {
      const key = JSON.stringify([S.id, S.params, lab.band.f]);
      if (!S.cloud.has(key)) { body.innerHTML = '<p class="lab-muted">Tracing 1,200 street spots…</p>'; setTimeout(() => { S.cloud.set(key, cloud(lab, { n: 1200 })); renderDock(); }, 30); return; }
      const pts = S.cloud.get(key), { chart, bins } = cloudChart(lab, pts, { w, h: 290 });
      const rows = bins.map((b) => `<tr><td>${b.lo}–${b.hi} m</td><td class="n">${b.n}</td><td class="n">${f1(b.median)}</td><td class="n">${f1(b.sd)}</td></tr>`).join('');
      body.innerHTML = `<div class="lab-analysis"><div class="viz">${chart.html}</div><div><table class="lab-table"><thead><tr><th>Distance</th><th class="n">Spots</th><th class="n">Median</th><th class="n">Spread σ</th></tr></thead><tbody>${rows}</tbody></table>${verdictHtml()}</div></div>`;
      return;
    }
    const line = lab.geo.lines[S.line] ?? lab.geo.lines[0];
    if (!analysisCache) {
      const m = modelAlong(lab, line);
      analysisCache = { m };
    }
    const pe = S.pe.get(peKey(line)) ?? null;
    const refs = referencesAlong(lab, line, analysisCache.m, pe);
    const chart = lineChart(lab, line, analysisCache.m, refs, { w, h: 290 });
    const rows = compareAll(lab, analysisCache.m, refs, { line }).map((r) => {
      const [slot] = STYLE[r.key] || ['mute'];
      return `<tr><td><i style="background:var(--viz-${slot})"></i>${esc(r.name)}</td><td class="n">${signed(r.mean)}</td><td class="n">${f1(r.rms)}</td></tr>`;
    }).join('');
    const pending = lab.geo.refs.pe && !pe ? '<p class="lab-muted">The exact 2D reference (parabolic equation) is being computed in the background.</p>' : '';
    body.innerHTML = `<div class="lab-analysis"><div class="viz">${chart.html}</div><div>
      <table class="lab-table"><thead><tr><th>Simulation minus…</th><th class="n">Mean</th><th class="n">RMS</th></tr></thead><tbody>${rows || '<tr><td colspan="3" class="lab-muted">No reference on this line yet.</td></tr>'}</tbody></table>
      <p class="lab-muted" style="margin:6px 0 0">dB, receivers beyond 150 m; positive = the simulation predicts more loss.</p>${pending}${verdictHtml()}</div></div>`;
  }
  function verdictHtml() {
    const v = FINDINGS[S.id];
    return v ? `<div class="lab-verdict">${v.html}</div>` : '';
  }
  function renderPath() {
    const t = S.probe;
    if (!t) { body.innerHTML = '<p class="lab-muted">Click anywhere on the map to trace the path from the strongest antenna to that spot.</p>'; return; }
    body.innerHTML = `<div class="lab-path"><div class="viz path-prof"></div><div class="viz path-wf"></div></div>`;
    profileChart(body.querySelector('.path-prof'), t, { w: Math.max(480, Math.min(900, body.clientWidth - 380)), h: 260 });
    const rows = [
      { label: 'Power per resource element', sub: `P_RE + antenna gain`, value: t.antenna.pRE + t.antenna.gain, kind: 'start' },
      { label: 'Antenna pattern', sub: `${f1(t.antenna.phi, 0)}° off azimuth, ${f1(t.antenna.theta)}° off the beam`, value: t.antenna.a, kind: 'step' },
      { label: 'Free space', sub: `${Math.round(t.d3)} m at ${t.f} MHz`, value: -t.fspl, kind: 'step' },
      { label: 'Terrain', sub: (t.terrain.ba.los ? 'line of sight over the ground' : 'diffraction over the ground') + (t.LtLoc > 0.5 ? ', to the roofs' : ''), value: -t.LtLarge, kind: 'step' },
      { label: 'Buildings', sub: t.LtLoc > 0.5 && t.LtLoc >= t.Eb ? 'relief below the roofs, and scattering' : t.Ebh > 0.5 && (t.wE ?? 0) * t.Ebh >= t.Edir - 0.05 ? 'the last roof behind the hills' : t.Ebp > 0.05 && t.Ebp >= t.Eb ? 'clear street, beyond the breakpoint' : t.sides && t.EbVertical - t.Eb > 0.5 ? 'over the roof and around the sides' : t.Eb > t.Es ? 'scattering level decides' : t.Eb > 0.5 ? 'over the roofs' : 'clear', value: -t.Eu, kind: 'step' },
      { label: 'Trees', sub: `${Math.round(t.foliage.depth)} m of crowns`, value: -t.foliage.L, kind: 'step' },
      ...(t.indoor ? [{ label: 'Into the building', sub: `entry + ${Math.round(Math.min(t.dIn, t.dWall ?? t.dIn))} m inside`, value: -(t.bel + t.Lin), kind: 'step' }] : []),
      { label: 'Received (RSRP)', value: t.rsrp, kind: 'total' },
    ];
    waterfall(body.querySelector('.path-wf'), rows, { w: 340 });
  }

  // ---------------------------------------------------------------- clicks: trace a path
  const canvas = $('.lab-canvas');
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  canvas.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4 || e.button !== 0) return;
    const p = view.pick(e.clientX, e.clientY);
    if (!p) return;
    let best = null;
    for (const s of lab.secs) { const t = tracePath(lab, s, p.x, p.z); if (!best || t.rsrp > best.rsrp) best = t; }
    S.probe = best; S.tab = 'path';
    view.showPath(best);
    dock.dataset.collapsed = 'false';
    renderDock();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.buttons) { tip.hidden = true; return; }
    const p = view.pick(e.clientX, e.clientY), q = p && gpu.probe(p.x, p.z);
    if (!q || q.rsrp < -900) { tip.hidden = true; return; }
    const loss = q.terrain + q.urban + q.foliage;
    tip.innerHTML = q.rsrp < -199 ? 'Out of reach' : `<b>${f1(q.rsrp)} dBm</b> · ${f1(loss)} dB beyond free space`;
    tip.style.left = `${e.clientX + 14}px`; tip.style.top = `${e.clientY + 14}px`; tip.hidden = false;
  });
  canvas.addEventListener('pointerleave', () => { tip.hidden = true; });
  $('.dock-tabs').querySelectorAll('button').forEach((b) => (b.onclick = () => { S.tab = b.dataset.tab; renderDock(); }));
  $('.dock-toggle').onclick = () => { dock.dataset.collapsed = dock.dataset.collapsed === 'true' ? 'false' : 'true'; };
  addEventListener('keydown', (e) => {
    if (e.target.closest?.('input, select, textarea')) return;
    const i = SCENARIOS.findIndex((s) => s.id === S.id);
    if (e.key === ']' || e.key === 'PageDown') load(SCENARIOS[(i + 1) % SCENARIOS.length].id);
    if (e.key === '[' || e.key === 'PageUp') load(SCENARIOS[(i - 1 + SCENARIOS.length) % SCENARIOS.length].id);
  });
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.target.closest?.('input, select')) location.href = './'; });
  let rs = 0; addEventListener('resize', () => { clearTimeout(rs); rs = setTimeout(renderDock, 150); });

  // ---------------------------------------------------------------- the loop
  let last = performance.now();
  const loop = (now) => {
    const dt = now - last; last = now;
    if (gpu.step(dt)) status();
    view.render();
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  const insets = () => view.setInsets(side.parentElement.getBoundingClientRect().right, dock.dataset.collapsed === 'true' ? 0 : dock.getBoundingClientRect().height + 16);
  new ResizeObserver(insets).observe(dock);
  insets();
  load(S.id);
  window.__lab = { view, gpu, get lab() { return lab; }, S, load, rebuild, renderDock };
}
