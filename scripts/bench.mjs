// Frame-time benchmark on the real GPU (headless Chromium, vsync and the frame cap off, so the numbers are
// what a frame actually costs rather than 60 fps).
//
//   node scripts/bench.mjs                    # default views and feature toggles
//   node scripts/bench.mjs center gion        # some views
//   DPR=1 W=1600 H=1000 node scripts/bench.mjs
//
// For each view it prints the frame time with everything on, then with one feature off at a time, and the
// main-thread (JS) time per frame split by task.

import { launch, PRESETS } from './shot.mjs';

const URL = process.env.URL ?? 'http://127.0.0.1:5173';
const W = Number(process.env.W ?? 1280), H = Number(process.env.H ?? 800), DPR = Number(process.env.DPR ?? 2);
const SECS = Number(process.env.SECS ?? 2.5);
const EXTRA = process.env.Q ?? 'q=high'; // fixed full resolution, so toggles compare like with like

// each toggle: [name, code run in the page to apply it, code to undo it]
const TOGGLES = (process.env.TOGGLES ?? 'all,noAO,noShadow,noTrees,noCity,noHeritage,noTrains,noLabels,scale75').split(',');
const CODE = {
  all: ['', ''],
  noAO: ['K.view.post.setAO(false)', 'K.view.post.setAO(true)'],
  noShadow: ['K.view.sun.castShadow = false', 'K.view.sun.castShadow = true'],
  noTrees: ['K.world.trees.group.visible = false', 'K.world.trees.group.visible = true'],
  noCity: ['K.world.city.visible = false', 'K.world.city.visible = true'],
  noHeritage: ['K.world.temples.visible = false; K.world.landmarks.visible = false', 'K.world.temples.visible = true; K.world.landmarks.visible = true'],
  noTrains: ['K.railway && K.railway.setVisible(false)', 'K.railway && K.railway.setVisible(true)'],
  shadowEvery: ['K.__d2 = K.view.draw; K.view.draw = () => { K.view.invalidateShadows(); K.__d2.call(K.view); }', 'K.view.draw = K.__d2'],
  noUI: ['document.body.classList.add("no-ui"); document.querySelector("#labels").style.visibility = "hidden"', 'document.body.classList.remove("no-ui"); document.querySelector("#labels").style.visibility = ""'],
  noTerrain: ['K.world.tmesh.visible = false', 'K.world.tmesh.visible = true'],
  noLabels: ['document.querySelector("#labels").style.display = "none"', 'document.querySelector("#labels").style.display = ""'],
  scale75: ['K.view.setScale ? K.view.setScale(0.75) : (K.view.renderer.setPixelRatio(window.devicePixelRatio * 0.75), K.view.resize())', 'K.view.setScale ? K.view.setScale(1) : (K.view.renderer.setPixelRatio(window.devicePixelRatio), K.view.resize())'],
  scale50: ['K.view.setScale ? K.view.setScale(0.5) : (K.view.renderer.setPixelRatio(window.devicePixelRatio * 0.5), K.view.resize())', 'K.view.setScale ? K.view.setScale(1) : (K.view.renderer.setPixelRatio(window.devicePixelRatio), K.view.resize())'],
  night: ['K.setLight("night", { animate: false })', 'K.setLight("day", { animate: false })'],
  nightNoBloom: ['K.setLight("night", { animate: false }); K.view.post.bloom = 0', 'K.setLight("day", { animate: false })'],
  nightNoAO: ['K.setLight("night", { animate: false }); K.view.post.setAO(false)', 'K.setLight("day", { animate: false }); K.view.post.setAO(true)'],
  // the shadow map drawn once per frame / kept from an earlier frame
  shadowOnce: ['K.__d = K.view.draw; K.view.renderer.shadowMap.autoUpdate = false; K.view.draw = () => { K.view.renderer.shadowMap.needsUpdate = true; K.__d.call(K.view); }', 'K.view.draw = K.__d; K.view.renderer.shadowMap.autoUpdate = true'],
  base75: ['K.view.renderer.shadowMap.autoUpdate = false; K.view.post.setAO(false); K.view.renderer.setPixelRatio(window.devicePixelRatio * 0.75); K.view.resize()', ''],
  msaa2: ['K.view.post.setSamples(2)', 'K.view.post.setSamples(4)'],
  msaa0: ['K.view.post.setSamples(0)', 'K.view.post.setSamples(4)'],
  shadowCached: ['K.view.renderer.shadowMap.autoUpdate = false', 'K.view.renderer.shadowMap.autoUpdate = true'],
  cachedNoAO: ['K.view.renderer.shadowMap.autoUpdate = false; K.view.post.setAO(false)', 'K.view.renderer.shadowMap.autoUpdate = true; K.view.post.setAO(true)'],
  cachedNoAO75: ['K.view.renderer.shadowMap.autoUpdate = false; K.view.post.setAO(false); K.view.renderer.setPixelRatio(window.devicePixelRatio * 0.75); K.view.resize()', 'K.view.renderer.shadowMap.autoUpdate = true; K.view.post.setAO(true); K.view.renderer.setPixelRatio(window.devicePixelRatio); K.view.resize()'],
};

// main-thread time per frame by task, measured by wrapping the per-frame calls
const PROFILE = `(() => {
  const K = window.__kyoto, T = (window.__T = {});
  const wrap = (obj, name, key) => {
    if (!obj || !obj[name]) return;
    const f = obj[name].bind(obj);
    obj[name] = (...a) => { const t = performance.now(); const r = f(...a); T[key] = (T[key] || 0) + performance.now() - t; return r; };
  };
  wrap(K.view, 'update', 'camera+shadowfit');
  wrap(K.view, 'draw', 'draw (submit)');
  wrap(K.labels, 'updatePlaces', 'labels');
  wrap(K.labels, 'updateStreets', 'labels');
  wrap(K.world.trees, 'update', 'trees LOD');
  if (K.railway) wrap(K.railway, 'update', 'trains');
  if (K.railUI) { wrap(K.railUI, 'updateStationLabels', 'labels'); wrap(K.railUI, 'tick', 'trains'); }
})()`;

async function fps(page, secs) {
  return page.evaluate((secs) => new Promise((res) => {
    const K = window.__kyoto;
    for (const k in window.__T) window.__T[k] = 0;
    const f0 = K.frames, t = performance.now();
    setTimeout(() => {
      const n = K.frames - f0, dt = performance.now() - t;
      const per = {};
      for (const k in window.__T) per[k] = window.__T[k] / Math.max(1, n);
      const T = K.view.post.timer;
      res({ fps: (n * 1000) / dt, ms: dt / Math.max(1, n), per, gpu: T.available ? { total: T.total, ...T.ms } : null, scale: K.view.q.scale });
    }, secs * 1000);
  }), secs);
}

async function main() {
  const names = process.argv.slice(2).length ? process.argv.slice(2) : ['overview', 'center', 'gion', 'close'];
  const browser = await launch({ uncapped: true });
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: DPR });
  console.log(`viewport ${W}x${H} @${DPR}x (drawing buffer ${W * DPR}x${H * DPR}), ${SECS}s per sample\n`);
  for (const name of names) {
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); else if (/quality|scale/.test(m.text())) console.log('  ' + m.text()); });
    await page.goto(`${URL}/?${PRESETS[name] ?? name}${EXTRA ? '&' + EXTRA : ''}`);
    await page.waitForFunction(() => window.__kyoto && window.__kyoto.ready, null, { timeout: 120000 });
    await page.waitForFunction(() => window.__kyoto.frames > 60, null, { timeout: 120000 });
    await page.evaluate(PROFILE);
    await new Promise((r) => setTimeout(r, 1500));
    const rows = [];
    for (const t of TOGGLES) {
      const [on, off] = CODE[t];
      await page.evaluate(`(() => { const K = window.__kyoto; ${on} })()`);
      await new Promise((r) => setTimeout(r, 600)); // shader recompiles, resizes
      const r = await fps(page, SECS);
      rows.push([t, r]);
      await page.evaluate(`(() => { const K = window.__kyoto; ${off} })()`);
    }
    const pr = await page.evaluate(() => window.__kyoto.view.renderer.getPixelRatio());
    console.log(`${name}  (pixel ratio ${pr.toFixed(2)})`);
    const base = rows[0][1].ms;
    for (const [t, r] of rows) {
      const js = Object.entries(r.per).filter(([, v]) => v > 0.05).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(', ');
      const gpu = r.gpu ? '  gpu ' + Object.entries(r.gpu).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(' / ') : '';
      console.log(`  ${t.padEnd(11)} ${r.ms.toFixed(2).padStart(6)} ms  ${r.fps.toFixed(0).padStart(4)} fps  ${t === 'all' ? '' : `(${(r.ms - base >= 0 ? '+' : '') + (r.ms - base).toFixed(2)} ms)`}${gpu}${t === 'all' ? '\n              js: ' + js : ''}`);
    }
    if (errors.length) console.log('  errors:', errors.slice(0, 4).join(' | '));
    console.log('');
    await page.close();
  }
  await browser.close();
}

main();
