// The main menu: the project's modes over the Kyoto model itself, filmed in slow shots of real places
// (src/menu/backdrop.js). The highlighted mode chooses what the backdrop shows: the city for Kyoto, the whole
// basin for Japan, a mast's computed signal for the radio tools. ↑ ↓ or the number keys choose, Enter opens; the
// last mode used is preselected.

import './menu.css';
import { LOGO, ICON } from '../ui/icons.js';
import { SCENARIOS } from '../lab/scenarios.js';
import { Backdrop, SHOTS } from './backdrop.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const ITEMS = [
  { id: 'kyoto', href: './?play=kyoto', title: 'Kyoto', group: 'Explore',
    desc: 'The model city: temples and streets, trains on their timetables, and the mobile network with its coverage simulation.',
    meta: ['14.6 × 12.2 km', '61 places', '1,765 mast sites'], shots: ['higashiyama', 'station', 'inari', 'kamo', 'kinkaku', 'arashiyama'] },
  { id: 'japan', href: './?play=japan', title: 'Japan', group: 'Explore',
    desc: 'Choose any area of Japan and roam its terrain, towns and temples as a white model, offline, with the mobile network and its coverage simulation.',
    meta: ['10 m terrain', 'OSM and PLATEAU buildings', 'offline'], shots: ['basin', 'arashiyama'] },
  { id: 'usa', href: './?play=usa', title: 'United States', group: 'Explore',
    desc: 'Choose any area of the United States and roam its mountains, deserts and cities as a white model, offline.',
    meta: ['10 m terrain', 'OSM and Overture buildings', 'offline'], shots: ['basin', 'arashiyama'] },
  { id: 'lab', href: './?play=lab', title: 'Propagation lab', group: 'Radio model',
    desc: 'Synthetic worlds that test the radio model against exact solutions and the standards.',
    meta: [`${SCENARIOS.length} worlds`, 'exact references', 'GPU and CPU twins'], shots: ['radio', 'radio-cells'] },
  { id: 'sandbox', href: './?play=sandbox', title: 'Equation sandbox', group: 'Radio model',
    desc: 'One path, every equation with its numbers. Change any input and watch the coverage follow.',
    meta: ['live equations', 'link budget'], shots: ['radio-cells', 'radio'] },
  { id: 'reference', href: './?play=reference', title: 'Model reference', group: 'Radio model',
    desc: 'Every equation, variable and source the simulation uses, with plain-language links.',
    meta: ['ITU-R, 3GPP', 'sources linked'], shots: ['radio', 'radio-cells'] },
];
const SHOT = Object.fromEntries(SHOTS.map((s) => [s.id, s]));
const DUR = 13000; // one shot
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

export async function start() {
  let last = 'kyoto';
  try { last = JSON.parse(localStorage.getItem('kyoto.lastMode') || '"kyoto"'); } catch { /* default */ }
  let sel = Math.max(0, ITEMS.findIndex((i) => i.id === last));
  const night = () => document.documentElement.dataset.theme === 'night';

  // ---------------------------------------------------------------- the page
  const canvas = document.createElement('canvas');
  canvas.className = 'mn-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.appendChild(canvas);
  const root = document.createElement('div');
  root.className = 'mn-root';
  const groups = [...new Set(ITEMS.map((i) => i.group))];
  root.innerHTML = `
    <div class="mn-scrim" aria-hidden="true"></div>
    <div class="mn-dip" aria-hidden="true"></div>
    <nav class="mn" aria-label="Main menu">
      <header class="mn-head">
        ${LOGO.replace('class="logo-mark"', 'class="logo-mark mn-mark"')}
        <h1 class="mn-title">Kyoto</h1>
        <p class="mn-tag">A model city, and the radio waves that cross it</p>
      </header>
      <div class="mn-list" role="listbox" aria-label="Modes">
        ${groups.map((g) => `<div class="mn-group" role="group" aria-label="${esc(g)}"><div class="mn-gl">${esc(g)}</div>
          ${ITEMS.map((it, i) => (it.group !== g ? '' : `
          <a class="mn-item" role="option" href="${it.href}" data-i="${i}" aria-selected="${i === sel}" style="--i:${i}">
            <span class="mn-k">${i + 1}</span>
            <span class="mn-t">${esc(it.title)}${it.id === last ? '<em class="mn-last">Last opened</em>' : ''}</span>
            <span class="mn-go" aria-hidden="true"><kbd>Enter</kbd></span>
            <span class="mn-more"><span class="mn-more-in">
              <span class="mn-d">${esc(it.desc)}</span>
              <span class="mn-meta">${it.meta.map((m) => `<span>${esc(m)}</span>`).join('')}</span>
            </span></span>
          </a>`)).join('')}</div>`).join('')}
      </div>
      <footer class="mn-foot">
        <div class="mn-keys"><span><kbd>↑</kbd><kbd>↓</kbd> choose</span><span><kbd>Enter</kbd> open</span><span><kbd>Esc</kbd> back to this menu</span></div>
        <div class="mn-credit">Map data © OpenStreetMap contributors, 国土地理院, PLATEAU · Cells © OpenCelliD</div>
      </footer>
    </nav>
    <div class="mn-top">
      <button class="mn-tb mn-theme" aria-label="Day or night" data-tip="Day or night">${night() ? ICON.sun : ICON.moon}<span>${night() ? 'Day' : 'Night'}</span></button>
    </div>
    <div class="mn-cap" aria-live="polite" hidden>
      <div class="mn-cap-ja" lang="ja"></div>
      <div class="mn-cap-t"><b></b><span></span></div>
      <i class="mn-cap-bar"><b></b></i>
    </div>
    <div class="mn-load" role="status"><span class="mn-load-t">Building the model</span><i><b></b></i></div>`;
  document.body.appendChild(root);
  document.body.classList.add('app-menu');
  document.getElementById('loading')?.remove(); // the menu shows at once; the model loads behind it
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('in'))); // the intro: title, then the modes

  const items = [...root.querySelectorAll('.mn-item')];
  const open = (i) => {
    if (root.classList.contains('out')) return;
    root.classList.add('out'); // fade to the page colour, then the mode loads
    setTimeout(() => { location.href = ITEMS[i].href; }, reduced ? 0 : 320);
  };
  let pick = null;
  let follow = null; // the backdrop's follow (set once it has loaded: a key pressed before then only moves the highlight)
  const choose = (i, { focus = true } = {}) => {
    sel = (i + items.length) % items.length;
    items.forEach((el, k) => el.setAttribute('aria-selected', String(k === sel)));
    if (focus) items[sel].focus({ preventScroll: true });
    // the backdrop follows the highlighted mode (after a moment, so running through the list does not cut)
    clearTimeout(pick);
    pick = setTimeout(() => follow?.(ITEMS[sel]), 650);
  };
  items.forEach((el, i) => {
    el.addEventListener('pointerenter', () => { if (sel !== i) choose(i, { focus: false }); });
    el.addEventListener('focus', () => { if (sel !== i) choose(i, { focus: false }); });
    el.addEventListener('click', (e) => { if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); open(i); } });
  });
  addEventListener('keydown', (e) => {
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); choose(sel + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); choose(sel - 1); }
    else if (e.key === 'Enter') { e.preventDefault(); open(sel); }
    else if (/^[1-9]$/.test(e.key) && +e.key <= items.length) { choose(+e.key - 1); open(+e.key - 1); }
  });
  items[sel].focus({ preventScroll: true });
  // coming back with the browser's back button: the page may be restored as it was left
  addEventListener('pageshow', (e) => { if (e.persisted) root.classList.remove('out'); });

  // ---------------------------------------------------------------- the backdrop
  const bd = new Backdrop(canvas, { night: night() });
  const place = () => { bd.shift = innerWidth > 860 ? Math.min(240, innerWidth * 0.15) : 0; };
  place(); addEventListener('resize', place);
  const loadT = root.querySelector('.mn-load-t'), loadB = root.querySelector('.mn-load b');
  try {
    await bd.load((f, msg) => { loadB.style.width = `${Math.round(f * 100)}%`; if (msg) loadT.textContent = msg.replace(/…$/, ''); });
  } catch (e) {
    loadT.textContent = 'The model data is missing (npm run data)';
    return;
  }
  root.querySelector('.mn-load').classList.add('done');

  const cap = root.querySelector('.mn-cap'), capBar = root.querySelector('.mn-cap-bar b');
  const caption = (s) => {
    cap.querySelector('.mn-cap-ja').textContent = s.ja;
    cap.querySelector('.mn-cap-t b').textContent = s.name;
    cap.querySelector('.mn-cap-t span').textContent = s.note;
    cap.hidden = false;
  };
  // which shots a mode shows (the radio ones once the coverage is computing), and where each list stands
  const cursor = new Map();
  const shotsFor = (it) => {
    const ok = it.shots.filter((id) => !SHOT[id].radio || bd.radioReady);
    return ok.length ? ok : ['basin', 'kamo'];
  };
  const nextShot = (it) => {
    const list = shotsFor(it), k = ((cursor.get(it.id) ?? -1) + 1) % list.length;
    cursor.set(it.id, k);
    return SHOT[list[k]];
  };
  // a cut, dipped to the page colour
  let busy = false;
  const cut = (shot) => {
    if (busy) return;
    if (reduced) { bd.play(shot, DUR * 2); caption(shot); return; }
    busy = true;
    root.classList.add('dip');
    setTimeout(() => {
      bd.play(shot, DUR); caption(shot);
      requestAnimationFrame(() => requestAnimationFrame(() => { root.classList.remove('dip'); busy = false; }));
    }, 520);
  };
  let current = ITEMS[sel];
  follow = (it) => {
    current = it;
    if (!shotsFor(it).includes(bd.shot.id)) cut(nextShot(it));
  };
  const first = nextShot(current);
  bd.play(first, DUR); caption(first);
  // the radio shots' coverage computes in the background once the city is up
  setTimeout(() => bd.startRadio(), 2500);

  root.querySelector('.mn-theme').onclick = () => {
    const on = !night();
    document.documentElement.dataset.theme = on ? 'night' : 'day';
    // (back to day: the Kyoto model's own day look, which it keeps apart: day, golden hour or Kyoto time)
    try { localStorage.setItem('kyoto.light', JSON.stringify(on ? 'night' : (() => { try { const d = JSON.parse(localStorage.getItem('kyoto.dayMode') || 'null'); return ['day', 'golden', 'live'].includes(d) ? d : 'day'; } catch { return 'day'; } })())); } catch { /* storage unavailable */ }
    const b = root.querySelector('.mn-theme');
    b.innerHTML = `${on ? ICON.sun : ICON.moon}<span>${on ? 'Day' : 'Night'}</span>`;
    bd.setNight(on);
  };

  let prev = performance.now(), shown = false;
  const loop = (now) => {
    requestAnimationFrame(loop);
    if (document.hidden) { prev = now; return; }
    const dt = Math.min(100, now - prev);
    prev = now;
    if (bd.frozen === null && bd.progress(now) >= 1 && !reduced) cut(nextShot(current));
    bd.frame(now, dt);
    capBar.style.transform = `scaleX(${bd.progress(now).toFixed(4)})`;
    if (!shown) { shown = true; requestAnimationFrame(() => canvas.classList.add('on')); }
  };
  requestAnimationFrame(loop);

  // for scripts: a shot held at a point of its move
  window.__menu = {
    bd, SHOTS, choose,
    hold(id, u = 0.5) { const s = SHOT[id]; bd.play(s, DUR); bd.frozen = u; caption(s); },
    get ready() { return shown; },
    // scripts/lab-shot.mjs waits for the old backdrop's lab GPU run: 'done' once the model is on screen
    gpu: { get state() { return shown ? 'done' : 'running'; } },
  };
}
