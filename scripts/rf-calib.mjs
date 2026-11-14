// Calibration sweep for the coverage model: for each variant of the model's free parameters (MODEL in
// src/rf/engine.js), runs the simulation per operator and reports how often the simulated dominant site is
// the measured cell's own site (the geometry check, docs/coverage-simulation.md §5), against the nearest-site
// guess, plus street/indoor coverage and median SINR.
//
//   node scripts/rf-calib.mjs '{"base":{},"scatter0":{"scatter":0}}' '[0,1,2,3]' b1
import { launch } from './shot.mjs';
const variants = JSON.parse(process.argv[2] || '{"base":{}}');
const ops = JSON.parse(process.argv[3] || '[0,1,2,3]');
const band = process.argv[4] || 'b1';
const URL = process.env.URL ?? 'http://127.0.0.1:5173';
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('pageerror', (e) => console.log('ERR', String(e).slice(0, 300)));
await page.goto(URL + '/?t=10:00', { timeout: 120000 });
await page.waitForFunction(() => window.__kyoto?.ready && window.__kyoto.frames > 20, null, { timeout: 120000 });
await page.evaluate(() => { window.__kyoto.network.setVisible(true); window.__kyoto.base = { ...window.__kyoto.RF_MODEL }; });
for (const [name, v] of Object.entries(variants)) {
  const row = [];
  for (const op of ops) {
    await page.evaluate(([v, op, band]) => {
      const K = window.__kyoto;
      Object.assign(K.RF_MODEL, K.base, v);
      K.cov.start({ op, band, bel: 'low', load: 0.5, area: 'all' });
    }, [v, op, band]);
    await page.waitForFunction(() => ['done', 'error'].includes(window.__kyoto.cov.state), null, { timeout: 300000, polling: 250 });
    const r = await page.evaluate(() => {
      const c = window.__kyoto.cov, s = c.summary, n = (a) => a.reduce((x, y) => x + y, 0) || 1;
      return { ...s.check, out: (s.outdoor[0] + s.outdoor[1] + s.outdoor[2]) / n(s.outdoor), in: (s.indoor[0] + s.indoor[1] + s.indoor[2]) / n(s.indoor), sinr: s.sinrMedian, ms: c.ms };
    });
    row.push(`op${op} area ${(r.areaSite * 100).toFixed(1)}% (nearest ${(r.nearest * 100).toFixed(1)}) cell ${(r.same * 100).toFixed(1)}% | ≥−100: streets ${(r.out * 100).toFixed(0)}% in ${(r.in * 100).toFixed(0)}% | SINR ${r.sinr.toFixed(1)} | ${(r.ms / 1000).toFixed(1)} s`);
  }
  console.log(name.padEnd(14), row.join('  ||  '));
}
await browser.close();
