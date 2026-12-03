// The propagation lab's GPU maps against the CPU path tracer (as scripts/rf-check.mjs does for Kyoto): for
// random cells of each synthetic scenario, the best antenna's RSRP traced on the CPU must equal the map's.
//   node scripts/lab-check.mjs [cells per scenario]     (dev server; URL=http://127.0.0.1:5173 by default)
import { launch } from './shot.mjs';
const URL = process.env.URL ?? 'http://127.0.0.1:5173';
const count = +(process.argv[2] || 150);
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('pageerror', (e) => console.log('ERR', String(e).slice(0, 300)));
await page.goto(URL + '/?play=lab&s=open-field', { timeout: 120000 });
await page.waitForFunction(() => window.__lab?.gpu.state === 'done', null, { timeout: 120000 });
const { SCENARIOS } = await import('../src/lab/scenarios.js');
const runs = [...SCENARIOS.map((s) => [s.id, null]), ['forest', { canopy: '1' }], ['knife-edge', { H: 60 }], ['single-building', { Hr: 40 }], ['city-relief', { embAs: 'building' }]];
let worstAll = 0;
for (const [id, params] of runs) {
  const r = await page.evaluate(async ([id, params, count]) => {
    const L = window.__lab;
    L.load(id);
    if (params) { Object.assign(L.S.params, params); L.rebuild(); }
    await new Promise((res) => { const t = setInterval(() => { if (L.gpu.state === 'done') { clearInterval(t); res(); } }, 100); });
    const { tracePath } = await import('/src/rf/path.js');
    const lab = L.lab, g = L.gpu;
    let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const d = []; let wrong = 0, worst = null;
    for (let n = 0; n < count; n++) {
      const i = Math.floor(rnd() * g.W), j = Math.floor(rnd() * g.H), k = (j * g.W + i) * 4;
      if (g.pixels[k] < -150) continue;
      const x = lab.map.x0 + (i + 0.5) * lab.grid, z = lab.map.z0 + (j + 0.5) * lab.grid;
      const best = lab.secs[g.pixels[k + 1] % 4096];
      const t = tracePath(lab, best, x, z);
      const e = t.rsrp - g.pixels[k];
      d.push(Math.abs(e));
      if (!worst || Math.abs(e) > Math.abs(worst.e)) worst = { e, x, z, gpu: g.pixels[k] };
      for (const s of lab.secs) if (s !== best && tracePath(lab, s, x, z).rsrp > t.rsrp + 0.05) { wrong++; break; }
    }
    d.sort((a, b) => a - b);
    return { n: d.length, p50: d[d.length >> 1], p99: d[Math.floor(d.length * 0.99)], max: d.at(-1), wrong, worst, ms: Math.round(g.ms) };
  }, [id, params, count]);
  worstAll = Math.max(worstAll, r.p99);
  console.log(`${id}${params ? ' ' + JSON.stringify(params) : ''}: n ${r.n}  p50 ${r.p50.toFixed(4)}  p99 ${r.p99.toFixed(3)}  max ${r.max.toFixed(3)} dB  wrongBest ${r.wrong}  (map ${r.ms} ms)`);
}
console.log(`worst p99 over all scenarios: ${worstAll.toFixed(3)} dB`);
await browser.close();
