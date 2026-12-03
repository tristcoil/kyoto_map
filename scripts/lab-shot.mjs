// Screenshots of the menu, the propagation lab (each scenario), the equation sandbox and the model reference,
// with every page error and console error reported.
//   node scripts/lab-shot.mjs [outDir] [scenario ...]      (dev server on :5173)
import { launch } from './shot.mjs';
import { mkdirSync } from 'node:fs';

const URL = process.env.URL ?? 'http://127.0.0.1:5173';
const OUT = process.argv[2] ?? 'shots';
const only = process.argv.slice(3);
const W = +(process.env.W || 1600), H = +(process.env.H || 1000);
mkdirSync(OUT, { recursive: true });
const browser = await launch();
const errors = [];
async function open(path, name, ready, after = null) {
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  page.on('pageerror', (e) => errors.push(`${name}: ${String(e).slice(0, 300)}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${name}: console ${m.text().slice(0, 300)}`); });
  const t0 = Date.now();
  await page.goto(URL + path, { timeout: 120000 });
  if (ready) await page.waitForFunction(ready, null, { timeout: 180000, polling: 250 });
  if (after) await after(page);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}/${name}.png` });
  console.log(`${OUT}/${name}.png  ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  return page;
}
const { SCENARIOS } = await import('../src/lab/scenarios.js');
if (!only.length || only.includes('menu')) await (await open('/', 'lab-menu', () => window.__menu?.gpu.state === 'done')).close();
for (const s of SCENARIOS) {
  if (only.length && !only.includes(s.id)) continue;
  const p = await open(`/?play=lab&s=${s.id}`, `lab-${s.id}`, () => window.__lab?.gpu.state === 'done' && !document.querySelector('.pe-status')?.textContent && !/Tracing/.test(document.querySelector('.lab-dock-body')?.textContent || ''));
  await p.close();
}
if (!only.length || only.includes('sandbox')) {
  const p = await open('/?play=sandbox', 'lab-sandbox', () => window.__sandbox?.gpu.state === 'done');
  await p.close();
}
if (!only.length || only.includes('reference')) await (await open('/?play=reference', 'lab-reference', () => document.querySelector('.katex'))).close();
console.log(errors.length ? `ERRORS:\n  ${errors.join('\n  ')}` : 'no errors');
await browser.close();
