// Checks the GPU coverage map against the CPU path tracer (src/rf/path.js): for random map cells, the best
// server's RSRP traced on the CPU must equal the GPU's value, and no other candidate may beat it.
//
//   node scripts/rf-check.mjs [op] [band] [cells]      (dev server on :5173)
import { launch } from './shot.mjs';
const [op = '0', band = 'b1', count = '300'] = process.argv.slice(2);
const URL = process.env.URL ?? 'http://127.0.0.1:5173';
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('pageerror', (e) => console.log('ERR', String(e).slice(0, 300)));
page.on('console', (m) => { if (m.type() === 'error') console.log('console', m.text().slice(0, 300)); });
await page.goto(URL + '/?t=10:00', { timeout: 120000 });
await page.waitForFunction(() => window.__kyoto?.ready && window.__kyoto.frames > 20, null, { timeout: 120000 });
await page.evaluate(([op, band]) => { const K = window.__kyoto; K.network.setVisible(true); K.cov.start({ op: +op, band, load: 0.5, area: 'all' }); }, [op, band]);
await page.waitForFunction(() => window.__kyoto.cov.state === 'done' || window.__kyoto.cov.state === 'error', null, { timeout: 300000, polling: 250 });
const r = await page.evaluate(async (count) => {
  const { tracePath } = await import('/src/rf/path.js');
  const c = window.__kyoto.cov;
  if (c.state === 'error') return { error: c.error };
  let seed = 99; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const diffs = [], wrongBest = [];
  let worst = null;
  let tested = 0, t0 = performance.now();
  while (tested < count) {
    const i = Math.floor(rnd() * c.W), j = Math.floor(rnd() * c.H);
    const k = (j * c.W + i) * 4;
    if (c.pixels[k] < -150) continue;
    const x = c.map.x0 + (i + 0.5) * 10, z = c.map.z0 + (j + 0.5) * 10;
    const best = c.secs[c.pixels[k + 1] % 4096];
    const tp = tracePath(c, best, x, z);
    diffs.push(tp.rsrp - c.pixels[k]);
    if (!worst || Math.abs(tp.rsrp - c.pixels[k]) > Math.abs(worst.d)) worst = { i, j, gpu: c.pixels[k], cpu: tp.rsrp, d: tp.rsrp - c.pixels[k], D: tp.D };
    // every sector within reach: none may beat the GPU's best by more than rounding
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
  return { n: diffs.length, mean: diffs.reduce((p, q) => p + q, 0) / diffs.length, p50: a[a.length >> 1], p99: a[Math.floor(a.length * 0.99)], max: a[a.length - 1], wrongBest: wrongBest.length, examples: wrongBest.slice(0, 5), worst, ms: performance.now() - t0, gpuMs: c.ms };
}, +count);
console.log(JSON.stringify(r, null, 1));
await browser.close();
