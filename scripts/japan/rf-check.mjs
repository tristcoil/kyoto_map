// Checks the Japan mode's radio simulation areas (src/japan/rf/): for each place, an area is built on the streamed
// data (16 km square, 4 km of data around), every operator is simulated on one band over the whole area, and:
//   1. the GPU map against the CPU path tracer (src/rf/path.js), as scripts/rf-check.mjs: at random cells the best
//      server's RSRP traced on the CPU must equal the GPU's (p99 ≈ 0.02 dB), and no other antenna may beat it
//   2. the geometry check, as scripts/rf-calib.mjs: how often the simulated dominant site at a measured cell centre is
//      that cell's own site, against the nearest-site guess
//   3. the inputs and the cost: raster build time, run time, memory, NaN, the RSRP distribution, the share of the
//      map's 5 m cells that are buildings (indoor receivers: > 2 m), rectangles above the surface's 153 m cap
//
//   node scripts/japan/rf-check.mjs [places] [band] [cells]
//     places: kyoto,tokyo,matsumoto (default) or lat,lon pairs separated by ';'; cells: GPU/CPU samples per place (300)
//   URL=http://127.0.0.1:5181 (the dev server; default :5173, vite's), JSON=<file>: also write the results there
import { launch } from '../shot.mjs';

const PLACES = { kyoto: [35.01, 135.735], tokyo: [35.681, 139.767], matsumoto: [36.238, 137.972] };
const [placeArg = 'kyoto,tokyo,matsumoto', band = 'b1', count = '300'] = process.argv.slice(2);
const places = placeArg.includes(';') || /^[\d.]+,[\d.]+$/.test(placeArg)
  ? placeArg.split(';').map((p) => [p, p.split(',').map(Number)])
  : placeArg.split(',').map((k) => [k, PLACES[k]]);
const URL = process.env.URL ?? 'http://127.0.0.1:5173';
// Kyoto mode on the same band (scripts/rf-calib.mjs, b1, before the Japan mode existed): areaSite (nearest)
const KYOTO = { b1: ['66.8 (60.8)', '80.0 (77.5)', '75.5 (71.5)', '80.1 (72.5)'] };
const OPS = ['docomo', 'au', 'SoftBank', 'Rakuten'];

async function place(page, lat, lon) {
  // the area: cells and rasters
  const build = await page.evaluate(async ([lat, lon]) => {
    const rf = (await import('/src/japan/rf/index.js')).default;
    const t0 = performance.now();
    const area = await rf.buildAt(lat, lon);
    const c = area.cov, S = c.surface, st = area.stats;
    // the map's 5 m cells that hold a building or temple (any height; and > 2 m, the engine's indoor test)
    let cellsIn = 0, built = 0, indoor = 0;
    for (let j = 0; j < S.nz; j++) {
      const z = S.z0 + (j + 0.5) * S.cell;
      if (z < area.map.z0 || z > area.map.z1) continue;
      for (let i = 0; i < S.nx; i++) {
        const x = S.x0 + (i + 0.5) * S.cell;
        if (x < area.map.x0 || x > area.map.x1) continue;
        const q = S.rg[(j * S.nx + i) * 2];
        cellsIn++; if (q > 0) built++; if (q * 0.6 > 2) indoor++;
      }
    }
    return {
      ms: performance.now() - t0, stats: st, sources: c.sources, map: area.map, ext: area.ext, centre: [area.lon, area.lat],
      built: built / cellsIn, indoor: indoor / cellsIn, window: c.cells.window, cellsOnMasts: c.cells.cellsOnMasts, cellsArea: c.cells.cells,
      sites: c.cells.sites.length, sectors: c.cells.sectors.length, observed: c.cells.observed.length,
      perOp: [0, 1, 2, 3].map((op) => c.cells.sites.filter((s) => s[2] === op).length),
      gpuBytes: S.rg.length + S.cg.length + c.demF.length * (st.float ? 4 : 2) + c.W * c.H * 32,
      heap: performance.memory ? performance.memory.usedJSHeapSize : null,
    };
  }, [lat, lon]);
  const runs = [];
  for (let op = 0; op < 4; op++) {
    await page.evaluate(([op, band]) => { const c = window.__japan.rf.area.cov; c.start({ op, band, bel: 'low', load: 0.5, area: 'all' }); }, [op, band]);
    // (a page reloaded by the dev server, when a module changes, loses the area: the place is tried again)
    const w = await page.waitForFunction(() => { const a = window.__japan?.rf?.area; return !a?.cov ? 'lost' : ['done', 'error'].includes(a.cov.state) ? 'ok' : false; }, null, { timeout: 900000, polling: 500 });
    if ((await w.jsonValue()) === 'lost') throw new Error('the page reloaded');
    const r = await page.evaluate(() => {
      const c = window.__japan.rf.area.cov;
      if (c.state === 'error') return { error: c.error };
      const s = c.summary, n = (a) => a.reduce((x, y) => x + y, 0) || 1, px = c.pixels, ax = c.aux;
      // the RSRP distribution over the computed cells, NaN anywhere in the outputs
      let nan = 0, none = 0, cnt = 0;
      const hist = new Array(8).fill(0); // ≥ −70, −80, −90, −100, −110, −120, −130, below
      const vals = [];
      for (let k = 0; k < px.length; k += 4) {
        for (let q = 0; q < 4; q++) if (!Number.isFinite(px[k + q]) || !Number.isFinite(ax[k + q])) nan++;
        const v = px[k];
        if (v < -900) continue;
        if (v <= -199) { none++; continue; }
        cnt++;
        hist[Math.min(7, Math.max(0, Math.floor((-70 - v) / 10) + 1))]++;
        if ((k >> 2) % 7 === 0) vals.push(v);
      }
      vals.sort((a, b) => a - b);
      const pc = (p) => vals[Math.min(vals.length - 1, Math.floor(vals.length * p))];
      return {
        check: s.check, out: (s.outdoor[0] + s.outdoor[1] + s.outdoor[2]) / n(s.outdoor), in: (s.indoor[0] + s.indoor[1] + s.indoor[2]) / n(s.indoor),
        sinr: s.sinrMedian, ms: c.ms, secs: c.secs.length, nan, none, cells: cnt, hist: hist.map((h) => h / Math.max(1, cnt)),
        p: [pc(0.01), pc(0.1), pc(0.5), pc(0.9), pc(0.99)], heap: performance.memory ? performance.memory.usedJSHeapSize : null,
      };
    });
    // the GPU against the CPU for the first operator
    if (op === 0 && !r.error) r.path = await page.evaluate(`(${pathCheckSrc})(${+count})`);
    runs.push(r);
  }
  return { build, runs };
}

// scripts/rf-check.mjs's comparison on the area's coverage
const pathCheckSrc = String(async function pathCheck(count) {
  const rf = window.__japan.rf, c = rf.area.cov, tracePath = rf.tracePath;
  let seed = 99; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const diffs = [], wrongBest = [], hill = [], flat = [];
  let worst = null, tested = 0;
  const t0 = performance.now();
  while (tested < count) {
    const i = Math.floor(rnd() * c.W), j = Math.floor(rnd() * c.H), k = (j * c.W + i) * 4;
    if (c.pixels[k] < -150) continue;
    const x = c.map.x0 + (i + 0.5) * 10, z = c.map.z0 + (j + 0.5) * 10;
    const best = c.secs[c.pixels[k + 1] % 4096];
    const tp = tracePath(c, best, x, z);
    const d = tp.rsrp - c.pixels[k];
    diffs.push(d);
    // receivers on slopes (> 10 %) apart: the GPU's bilinear terrain reads differ from the CPU's by ~1/400 of the rise
    // across a texel (8-bit filter weights), which matters on rough terrain near grazing paths
    (Math.hypot(c.demAt(x + 10, z) - c.demAt(x - 10, z), c.demAt(x, z + 10) - c.demAt(x, z - 10)) / 20 > 0.1 ? hill : flat).push(Math.abs(d));
    if (!Number.isFinite(d) || !worst || Math.abs(d) > Math.abs(worst.d)) worst = { i, j, gpu: c.pixels[k], cpu: tp.rsrp, d, D: tp.D };
    let top = -1e9, who = null;
    for (const s of c.secs) {
      if (Math.hypot(s.x - x, s.z - z) > Math.min(s.radius, 3000)) continue;
      const v = tracePath(c, s, x, z).rsrp;
      if (v > top) { top = v; who = s; }
    }
    if (who !== best && top > tp.rsrp + 0.05) wrongBest.push({ i, j, gpu: c.pixels[k], cpuBest: top, d: Math.hypot(who.x - x, who.z - z) });
    tested++;
  }
  const a = diffs.map(Math.abs).sort((p, q) => p - q);
  const q99 = (v) => { v.sort((p, q) => p - q); return v.length ? v[Math.floor(v.length * 0.99)] : null; };
  return { flat: { n: flat.length, p99: q99(flat) }, hill: { n: hill.length, p99: q99(hill) }, n: diffs.length, mean: diffs.reduce((p, q) => p + q, 0) / diffs.length, p50: a[a.length >> 1], p99: a[Math.floor(a.length * 0.99)], max: a[a.length - 1], wrongBest: wrongBest.length, examples: wrongBest.slice(0, 3), worst, ms: performance.now() - t0 };
});

function print(name, { build: b, runs }) {
  const st = b.stats, mb = (v) => `${Math.round(v / 1e6)} MB`;
  console.log(`\n=== ${name}: centre ${b.centre[1].toFixed(4)}, ${b.centre[0].toFixed(4)} · map ±${b.map.x1 / 1000} km, data ±${b.ext.x1 / 1000} km${st.fitted ? ` (made smaller from ${st.fitted.requested.size / 1000} + ${st.fitted.requested.margin / 1000} km: ${st.fitted.reason}; now ${st.fitted.antennas})` : ''}`);
  console.log(`build ${(b.ms / 1000).toFixed(1)} s (rasters ${(st.ms.total / 1000).toFixed(1)} s in the worker) · ${st.tiles} tiles: DEM from GSI PNG ${st.demPng}, from packages ${st.demPackage}, sea ${st.demSea} (PNG not requested: ${st.demSkipped ?? '-'}, not on the land list) · heights ${st.hMin.toFixed(1)} … ${st.hMax.toFixed(1)} m · DEM ${st.float ? 'float32' : 'half float'}`);
  console.log(`surface: ${st.buildings.toLocaleString('en')} buildings (${st.surveyed.toLocaleString('en')} surveyed, ${st.osmHeight.toLocaleString('en')} OSM heights, ${st.estimated.toLocaleString('en')} estimated), ${st.heritage} heritage, ${st.trees.toLocaleString('en')} crowns · built 5 m cells in the map ${(b.built * 100).toFixed(1)}% (> 2 m: ${(b.indoor * 100).toFixed(1)}%) · above the 153 m cap ${st.capped ?? '-'}${st.capped ? ` (up to ${st.hMaxBuilding.toFixed(1)} m)` : ''} · floor area (km², estimate) ${st.floorArea.map((v) => (v / 1e6).toFixed(1)).join(' / ')}`);
  console.log(`cells: ${b.sites} sites (${b.perOp.join(' / ')}), ${b.sectors} antennas, ${b.observed} measured centres; 5G cells on masts here ${b.cellsArea?.nr?.join('/')} · reports ${b.window?.join(' … ') ?? 'n/a'}; 5G on masts / all, Japan ${b.cellsOnMasts?.nr?.join('/') ?? 'n/a'} · GPU memory ≈ ${mb(b.gpuBytes)} · JS heap ${b.heap ? mb(b.heap) : 'n/a'}`);
  console.log(`sources: ${b.sources.terrain} | ${b.sources.buildings}`);
  runs.forEach((r, op) => {
    if (r.error) { console.log(`  ${OPS[op].padEnd(9)} error: ${r.error}`); return; }
    const k = KYOTO[band]?.[op];
    console.log(`  ${OPS[op].padEnd(9)} area ${(r.check.areaSite * 100).toFixed(1)}% (nearest ${(r.check.nearest * 100).toFixed(1)}, n ${r.check.n})${name === 'kyoto' && k ? ` [Kyoto mode ${k}]` : ''} cell ${(r.check.same * 100).toFixed(1)}% | ≥−100: streets ${(r.out * 100).toFixed(0)}% in ${(r.in * 100).toFixed(0)}% | SINR ${r.sinr?.toFixed(1)} | ${r.secs} antennas | ${(r.ms / 1000).toFixed(1)} s | NaN ${r.nan} | RSRP p1/p10/p50/p90/p99 ${r.p.map((v) => v.toFixed(0)).join('/')} dBm, none ${r.none}`);
    if (r.path) console.log(`    GPU vs CPU (${r.path.n} cells): p50 ${r.path.p50.toFixed(4)} p99 ${r.path.p99.toFixed(3)} max ${r.path.max.toFixed(3)} dB (p99 on flat ground ${r.path.flat.p99?.toFixed(3)} over ${r.path.flat.n}, on slopes > 10 % ${r.path.hill.p99?.toFixed(3) ?? '-'} over ${r.path.hill.n}) · wrongBest ${r.path.wrongBest} · ${(r.path.ms / 1000).toFixed(1)} s${r.path.wrongBest ? ' ' + JSON.stringify(r.path.examples) : ''}`);
  });
}

const browser = await launch();
const report = [];
for (const [name, [lat, lon]] of places) {
  let res = null;
  for (let attempt = 0; attempt < 3 && !res; attempt++) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on('pageerror', (e) => console.log('  page error:', String(e).slice(0, 300)));
    page.on('console', (m) => { if (m.type() === 'error') console.log('  console:', m.text().slice(0, 300)); });
    try {
      await page.goto(`${URL}/?play=japan&at=${lat},${lon}`, { timeout: 120000 });
      await page.waitForFunction(() => window.__japan?.world && window.__japan.view, null, { timeout: 120000 });
      res = await place(page, lat, lon);
    } catch (e) {
      console.log(`  ${name}: attempt ${attempt + 1} failed (${String(e.message).split('\n')[0]})${attempt < 2 ? ', retrying' : ''}`);
    }
    await page.close();
  }
  if (!res) { report.push({ name, error: 'failed' }); continue; }
  report.push({ name, ...res });
  print(name, res);
}
await browser.close();
if (process.env.JSON) (await import('node:fs')).writeFileSync(process.env.JSON, JSON.stringify({ band, count: +count, url: URL, report }, null, 1));
