// Exports the figures of the in-app explainer ("How the simulation works") and views of the coverage maps to
// docs/figures/, for docs/coverage-simulation.md. Runs the app headless: docomo at 2.1 GHz, a fixed spot for the
// worked example, one site alone. Also writes docs/figures/example.json with that spot's numbers.
//
//   node scripts/doc-figures.mjs          (dev server on :5173; ImageMagick turns the map views into JPEG)
import { launch } from './shot.mjs';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const URL = process.env.URL ?? 'http://127.0.0.1:5173';
const OUT = 'docs/figures';
fs.mkdirSync(OUT, { recursive: true });
for (const f of fs.readdirSync(OUT)) if (/\.(png|jpg)$/.test(f)) fs.unlinkSync(`${OUT}/${f}`);
// screenshots of the 3D map are photographs: JPEG keeps them small
const shotJpg = async (name, opts = {}) => {
  const png = `${OUT}/${name}.png`;
  await page.screenshot({ path: png, ...opts });
  execFileSync('convert', [png, '-quality', '82', `${OUT}/${name}.jpg`]);
  fs.unlinkSync(png);
};

const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
page.on('pageerror', (e) => console.log('ERR', String(e).slice(0, 300)));
const done = () => page.waitForFunction(() => window.__kyoto.cov.state === 'done', null, { timeout: 180000, polling: 250 });
const wait = (ms) => page.waitForTimeout(ms);
const MAP = { x: 400, y: 0, width: 1200, height: 1000 };

await page.goto(`${URL}/?t=10:00&cam=2600,900,3600,52,-15`, { timeout: 120000 });
await page.waitForFunction(() => window.__kyoto?.ready && window.__kyoto.frames > 20, null, { timeout: 120000 });
await page.evaluate(() => { document.querySelector('#hint').hidden = true; });
await page.keyboard.press('c'); await wait(800);
await done(); await wait(400);

// the maps
for (const [m, name] of [[1, 'rsrp'], [2, 'sinr'], [8, 'rsrq'], [9, 'modulation'], [10, 'overlap'], [11, 'distance'], [12, 'cause'], [4, 'speed']]) {
  await page.click(`#network [data-mode="${m}"]`); await wait(400);
  await shotJpg(`map-${name}`, { clip: MAP });
}
await page.click('#network [data-mode="1"]'); await wait(300);
await shotJpg('app-network');

// the worked example: a typical spot near the view's centre: a street 200-600 m from a sector antenna (not a
// lone omni cell), with buildings in the way
const SPOT = await page.evaluate(async () => {
  const { tracePath } = await import('/src/rf/path.js');
  const K = window.__kyoto, c = K.cov, t0 = K.view.controls.target;
  for (let r = 0; r < 1500; r += 37) for (let a = 0; a < 6.283; a += 0.5) {
    const x = t0.x + r * Math.cos(a), z = t0.z + r * Math.sin(a), p = c.probe(x, z);
    if (!p || p.indoor || p.server.omni) continue;
    const t = tracePath(c, p.server, x, z);
    if (t.D > 200 && t.D < 600 && !t.dsm.los && t.Eb > t.Es && t.terrain.L < 1) return [x, z];
  }
  return [t0.x, t0.z];
});
await page.evaluate(([x, z]) => window.__kyoto.probeAt(x, z), SPOT); await wait(500);
await shotJpg('app-path');
await page.locator('#rfpath').screenshot({ path: `${OUT}/path-drawer.png` });
const example = await page.evaluate(() => {
  const K = window.__kyoto, t = K.sim.path, p = K.sim.probe;
  return {
    band: t.band.label, f: t.f, D: t.D, d3: t.d3, indoor: t.indoor, rxH: t.rx.h - t.rx.ground, txHag: t.tx.hAg, txAbs: t.tx.h,
    antenna: t.antenna, fspl: t.fspl, terrain: { L: t.terrain.L, Lba: t.terrain.Lba, Lsph: t.terrain.Lsph, Lbs: t.terrain.Lbs, los: t.terrain.ba.los, v: t.terrain.ba.point?.v ?? null },
    dsm: { Lb: t.dsm.Lb, Luc: t.dsm.Luc, los: t.dsm.los, v: t.dsm.point?.v ?? null, d: t.dsm.point?.d ?? null }, Eb: t.Eb, Es: t.Es, Eu: t.Eu,
    foliage: t.foliage, bel: t.bel, Lin: t.Lin, rsrp: t.rsrp, map: p.rsrp, sinr: p.sinr, n6: p.n6, load: p.load,
  };
});
fs.writeFileSync(`${OUT}/example.json`, JSON.stringify(example, null, 1));

// the explainer, opened at the worked example
await page.click('#rfpath .rp-steps'); await wait(900);
const figs = {
  pipeline: '#mt-f-pipeline', build: '#mt-f-build', site: '#mt-f-site', 'antenna-h': '#mt-f-polar', 'antenna-v': '#mt-f-vert', tilt: '#mt-f-tilt',
  fspl: '#mt-f-fspl', fresnel: '#mt-f-fresnel', knife: '#mt-f-knife', jnu: '#mt-f-jnu', bullington: '#mt-f-bull', spherical: '#mt-f-sph',
  smooth: '#mt-f-smooth', street: '#mt-f-street', scatter: '#mt-f-es', combine: '#mt-f-comb', foliage: '#mt-f-trees', entry: '#mt-f-bel',
  gpu: '#mt-f-gpu', sampling: '#mt-f-samp', rb: '#mt-f-rb', efficiency: '#mt-f-se', speed: '#mt-f-speed', uplink: '#mt-f-ul',
  shadowing: '#mt-f-pdf', reliability: '#mt-f-rel', hours: '#mt-f-hours', validation: '#mt-f-valid',
  'step-antenna': '#mt-s-ant', 'step-terrain': '#mt-s-ter', 'step-buildings': '#mt-s-bld', 'step-budget': '#mt-s-wf', 'step-interference': '#mt-s-int',
};
for (const [name, sel] of Object.entries(figs)) {
  const loc = page.locator(sel);
  if (!(await loc.count())) { console.log('missing', sel); continue; }
  await loc.scrollIntoViewIfNeeded(); await wait(120);
  await loc.screenshot({ path: `${OUT}/fig-${name}.png` });
}
await page.click('.mt-check');
await page.waitForFunction(() => document.querySelector('#mt-f-check svg'), null, { timeout: 60000 });
await wait(200);
await page.locator('#mt-f-check').screenshot({ path: `${OUT}/fig-check.png` });
await page.keyboard.press('Escape'); await wait(200);
await page.keyboard.press('Escape'); await wait(200);

// one site alone, flown to
await page.evaluate(() => { const K = window.__kyoto, t = K.view.controls.target; let best = null, bd = 1e18; for (const s of K.network.sites) { if (s.op !== 0 || s.nsec < 3) continue; const d = (s.x - t.x) ** 2 + (s.z - t.z) ** 2; if (d < bd) { bd = d; best = s; } } K.selectSite(best); K.renderNetwork(); });
await wait(300);
await page.click('#network .nw-site-run');
await done(); await wait(1600);
await page.click('#network [data-mode="1"]'); await wait(400);
await shotJpg('site-alone', { clip: MAP });
await page.click('#network [data-mode="12"]'); await wait(400);
await shotJpg('site-cause', { clip: MAP });
await browser.close();
console.log(fs.readdirSync(OUT).length, 'files in', OUT);
