// The equation sandbox: one antenna, a ridge, a building and a stand of trees. Every input of the model is a
// slider; the map is recomputed by the simulation's shader on every change, and the right-hand panel shows each
// equation with the numbers of the path to the marked spot (click the map to move it).

import './lab.css';
import 'katex/dist/katex.min.css';
import katex from 'katex';
import { LabScene, RAMPS, CAUSES } from './scene.js';
import { LabGPU } from './gpu.js';
import { SANDBOX } from './scenarios.js';
import { buildLab, LAB_MODEL } from './world.js';
import { EQUATIONS, GROUPS, linksHtml } from './equations.js';
import { esc } from './plot.js';
import { tracePath } from '../rf/path.js';
import { profileChart } from '../ui/charts.js';
import { BANDS } from '../rf/engine.js';
import { ICON } from '../ui/icons.js';

const K = (tex, display = true) => katex.renderToString(tex, { displayMode: display, throwOnError: false, output: 'html' });
const f1 = (v, d = 1) => `${v < 0 && Math.abs(v) >= 0.5 * 10 ** -d ? '−' : ''}${Math.abs(v).toFixed(d)}`;

// the inputs: [key, label, unit, min, max, step, default, group]
const INPUTS = [
  ['f', 'Frequency', 'MHz', 600, 6000, 10, 2140, 'Signal'],
  ['pRE', 'Power per resource element, P_RE', 'dBm', 0, 30, 0.5, BANDS.b1.pRE, 'Signal'],
  ['gain', 'Antenna gain, G', 'dBi', 0, 25, 0.5, BANDS.b1.gain, 'Signal'],
  ['h', 'Antenna height', 'm', 5, 80, 1, 30, 'Antenna'],
  ['az', 'Azimuth', '°', 0, 359, 1, 90, 'Antenna'],
  ['tilt', 'Downtilt, θ_tilt', '°', 0, 15, 0.5, 2, 'Antenna'],
  ['bwH', 'Horizontal beamwidth, φ3dB', '°', 20, 120, 1, 70, 'Antenna'],
  ['bwV', 'Vertical beamwidth, θ3dB', '°', 3, 40, 0.5, BANDS.b1.bwV, 'Antenna'],
  ['ftb', 'Front-to-back ratio, A_m', 'dB', 10, 40, 1, 25, 'Antenna'],
  ['slaV', 'Side-lobe limit, SLA_V', 'dB', 5, 40, 1, 20, 'Antenna'],
  ['rxH', 'Receiver height, h_UT', 'm', 1, 30, 0.5, 1.5, 'Receiver'],
  ['ridge', 'Ridge height', 'm', 0, 80, 1, 30, 'World'],
  ['bldH', 'Building height', 'm', 0, 100, 1, 35, 'World'],
  ['treeH', 'Tree height', 'm', 0, 25, 1, 14, 'World'],
  ['scatter', 'Scattering offset, Δs', 'dB', -10, 10, 0.5, 0, 'Model'],
];
const TERMS = [['terrain', 'Terrain diffraction (L_d)'], ['buildings', 'Rooftop diffraction (E_b)'], ['scatterOn', 'Urban scattering level (E_s)'], ['foliage', 'Foliage (L_veg)'], ['canopy', 'Foliage: path over the canopy (E_v)'], ['sides', 'Around the building’s sides (P.526 §5.1)'], ['losBp', 'Street line-of-sight breakpoint (E_bp)'], ['localRelief', 'Terrain in the city (to the roofs; the horizon behind terrain)'], ['localUma', 'Local street width and height (off in Kyoto)']];
const ENV = new Set(['ridge', 'bldH', 'treeH']);
// equations a switched-off term greys out
const OFF = { terrain: ['bull', 'taper', 'Ld', 'dlos', 'sph'], buildings: ['Eb'], scatterOn: ['uma', 'Es'], foliage: ['veg', 'vegOver'], canopy: ['vegOver'], sides: ['sides'], losBp: ['Ebp'], localRelief: ['relief', 'horizon'], localUma: ['umaLocal'] };

export async function start() {
  const root = document.createElement('div');
  root.innerHTML = `
    <canvas class="lab-canvas" tabindex="0" aria-label="Map of the sandbox"></canvas>
    <aside class="lab-side lab-card" aria-label="Inputs">
      <div class="lab-side-head"><a class="lab-btn lab-ghost" href="./" aria-label="Main menu">${ICON.back}</a><h1>Equation sandbox</h1><button class="lab-btn lab-ghost reset">Reset</button></div>
      <div class="lab-side-body lab-scroll"></div>
    </aside>
    <section class="sbx-eqs lab-card" aria-label="Equations at the marked spot">
      <div class="sbx-total"></div>
      <div class="lab-dock-body lab-scroll"></div>
    </section>`;
  document.body.appendChild(root);
  const $ = (s) => root.querySelector(s);
  const side = $('.lab-side-body'), eqs = $('.sbx-eqs .lab-dock-body'), total = $('.sbx-total');
  const view = new LabScene($('.lab-canvas'));
  view.setTheme(document.documentElement.dataset.theme);
  const gpu = new LabGPU(view.renderer);
  const V = Object.fromEntries(INPUTS.map((i) => [i[0], i[6]]));
  const T = { terrain: true, buildings: true, scatterOn: true, foliage: true, canopy: true, sides: true, losBp: true, localRelief: true, localUma: false };
  let mode = 'rsrp', probe = [1050, 0], lab = null, envKey = null;

  function rebuild() {
    const params = { ridge: V.ridge, bldH: V.bldH, treeH: V.treeH };
    lab = buildLab(SANDBOX, {
      params, band: 'b1', f: V.f, rxH: V.rxH,
      model: { terrain: T.terrain ? 1 : 0, buildings: T.buildings ? 1 : 0, foliage: T.foliage ? 1 : 0, canopy: T.canopy ? 1 : 0, sides: T.sides ? 1 : 0, losBp: T.losBp ? 1 : 0, localRelief: T.localRelief ? 1 : 0, localUma: T.localUma ? 1 : 0, scatter: T.scatterOn ? V.scatter : 999, ftb: V.ftb, slaV: V.slaV },
      site: { h: V.h, az: V.az, tilt: V.tilt, bwH: V.bwH, bwV: V.bwV, gain: V.gain, pRE: V.pRE },
    });
    const key = JSON.stringify(params);
    if (key !== envKey) { const first = envKey === null; envKey = key; if (first) view.setExag(SANDBOX.camera.exag ?? 1); view.setWorld(lab); if (first) view.frame(SANDBOX.camera); gpu.setWorld(lab); }
    else { view.lab = lab; view.drawSites(lab); gpu.setAntennas(lab); gpu.lab = lab; }
    view.setMode(mode, { noise: 10 ** ((-174 + 10 * Math.log10(lab.band.scs * 1000) + lab.band.nf) / 10) });
    gpu.run({ onPreview: (rt) => view.setSim(rt, lab.grid * 4), onDone: (rt) => view.setSim(rt, lab.grid) });
    trace();
  }
  function trace() {
    const sec = lab.secs[0];
    const t = tracePath(lab, sec, probe[0], probe[1]);
    view.showPath(t);
    renderEqs(t);
  }
  function renderEqs(t) {
    const c = { model: lab.model, band: lab.band, lab };
    total.innerHTML = `<b>${f1(t.rsrp)} dBm</b><span>RSRP at the marked spot, ${Math.round(t.D)} m from the antenna${t.indoor ? ', indoors' : ''} · ${f1(t.pl - t.fspl)} dB beyond free space</span>`;
    const off = new Set(Object.entries(OFF).flatMap(([k, ids]) => (T[k] ? [] : ids)));
    let html = `<div class="viz sbx-prof"></div>`;
    for (const [g, name] of GROUPS) {
      html += `<div class="lab-h">${name}</div>`;
      for (const e of EQUATIONS.filter((q) => q.group === g)) {
        let num = '', val = '';
        try { num = e.num(t, c); val = e.value(t, c); } catch { num = String.raw`\text{—}`; }
        html += `<div class="eq-card${off.has(e.id) ? ' eq-off' : ''}"><h3>${esc(e.title)}<span class="val">${off.has(e.id) ? 'switched off' : esc(val)}</span></h3>
          <div class="eq">${K(e.tex)}<div class="eq-num">${K(num)}</div></div>
          <table class="eq-vars"><tbody>${e.vars.map(([s, m, u, v]) => { let x = ''; try { x = v ? v(t, c) : ''; } catch { x = ''; } return `<tr><td>${K(s, false)}</td><td>${esc(m)}</td><td class="v">${esc(x)}</td><td class="u">${esc(u || '')}</td></tr>`; }).join('')}</tbody></table>
          ${linksHtml(e, esc)}</div>`;
      }
    }
    const top = eqs.scrollTop;
    eqs.innerHTML = html;
    eqs.scrollTop = top;
    profileChart(eqs.querySelector('.sbx-prof'), t, { w: 520, h: 210 });
  }
  function renderSide() {
    const groups = [...new Set(INPUTS.map((i) => i[7]))];
    side.innerHTML = groups.map((g) => `<div class="lab-h">${g}</div>${INPUTS.filter((i) => i[7] === g).map(([k, l, u, mn, mx, st]) => `<label class="lab-field"><span>${esc(l)}</span><output>${V[k]} ${u}</output><input type="range" data-k="${k}" min="${mn}" max="${mx}" step="${st}" value="${V[k]}"></label>`).join('')}`).join('')
      + `<div class="lab-h">Terms of the model</div>${TERMS.map(([k, l]) => `<label class="lab-check"><input type="checkbox" data-t="${k}" ${T[k] ? 'checked' : ''}>${esc(l)}</label>`).join('')}`
      + `<div class="lab-h">Map shows</div><div class="lab-seg modes">${[['rsrp', 'Signal'], ['excess', 'Loss'], ['cause', 'Cause']].map(([k, l]) => `<button data-mode="${k}" aria-pressed="${k === mode}">${l}</button>`).join('')}</div>
        <div class="lab-legend">${legend()}</div>
        <p class="lab-muted" style="margin-top:12px">Click the map to move the marked spot. The map is computed by the Kyoto simulation’s own GPU shader; the equations by its CPU twin.</p>`;
    let timer = 0;
    side.querySelectorAll('[data-k]').forEach((el) => (el.oninput = () => {
      const k = el.dataset.k; V[k] = +el.value;
      el.previousElementSibling.textContent = `${V[k]} ${INPUTS.find((i) => i[0] === k)[2]}`;
      clearTimeout(timer); timer = setTimeout(rebuild, ENV.has(k) ? 120 : 40);
    }));
    side.querySelectorAll('[data-t]').forEach((el) => (el.onchange = () => { T[el.dataset.t] = el.checked; rebuild(); }));
    side.querySelectorAll('[data-mode]').forEach((b) => (b.onclick = () => { mode = b.dataset.mode; view.setMode(mode); renderSide(); }));
  }
  function legend() {
    if (mode === 'cause') return `<div class="cats">${CAUSES.map(([n, c]) => `<span><i style="background:${c}"></i>${n}</span>`).join('')}</div>`;
    const R = RAMPS[mode === 'excess' ? 'excess' : 'signal'], st = R.stops;
    return `<span>${st[0][0]}</span><div class="ramp" style="background:linear-gradient(90deg, ${st.map(([, c], i) => `${c} ${(i / (st.length - 1)) * 100}%`).join(', ')})"></div><span>${st.at(-1)[0]} ${R.unit}</span><div class="cats"><span>Lines every 10 dB</span></div>`;
  }
  $('.reset').onclick = () => { for (const i of INPUTS) V[i[0]] = i[6]; for (const k of Object.keys(T)) T[k] = k !== 'localUma'; renderSide(); rebuild(); };

  const canvas = $('.lab-canvas');
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  canvas.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4 || e.button !== 0) return;
    const p = view.pick(e.clientX, e.clientY);
    if (p) { probe = [p.x, p.z]; trace(); }
  });
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.target.closest?.('input')) location.href = './'; });

  let last = performance.now();
  const loop = (now) => { gpu.step(now - last); last = now; view.render(); requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
  const insets = () => view.setInsets(root.querySelector('.lab-side').getBoundingClientRect().right, 0, innerWidth - root.querySelector('.sbx-eqs').getBoundingClientRect().left);
  addEventListener('resize', insets); insets();
  renderSide();
  rebuild();
  window.__sandbox = { view, gpu, V, T, get lab() { return lab; }, rebuild, setProbe: (x, z) => { probe = [x, z]; trace(); } };
}
export { LAB_MODEL };
