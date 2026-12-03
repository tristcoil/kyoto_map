// Screenshots of the Japan mode with headless Chromium on the real GPU (the launcher of scripts/shot.mjs), once
// the tiles in view have streamed in; prints the frame rate and what was drawn.
//
//   URL=http://127.0.0.1:5181 node scripts/japan/shot.mjs [name=lat,lon,distance,azimuth,polar ...]
//   OUT=shots/japan W=1600 H=1000

import { mkdirSync } from 'node:fs';
import { launch } from '../shot.mjs';

const URL = process.env.URL ?? 'http://127.0.0.1:5181';
const W = Number(process.env.W ?? 1600), H = Number(process.env.H ?? 1000);
const OUT = process.env.OUT ?? 'shots/japan';
const PLAY = process.env.PLAY ?? 'japan'; // or usa
export const PRESETS = {
  kyoto: '35.0030,135.7680,5200,-0.55,0.98',
  higashiyama: '34.9960,135.7810,1500,-0.7,1.08',
  osaka: '34.6870,135.5260,4200,-0.4,0.98',
  nara: '34.6850,135.8400,3000,-0.5,1.0',
  kobe: '34.6900,135.1950,4500,-0.3,1.02',
  biwa: '35.0050,135.8650,9000,-0.9,1.05',
  fuji: '35.3606,138.7274,16000,-0.6,1.12',
  tokyo: '35.6812,139.7671,4500,-0.5,0.98',
  denver: '39.7420,-104.9915,4200,-0.6,0.98',
  boulder: '40.0150,-105.2705,5000,2.4,1.08',
};

const list = process.argv.slice(2).length ? process.argv.slice(2) : ['kyoto'];
mkdirSync(OUT, { recursive: true });
const browser = await launch();
for (const item of list) {
  const [name, at] = item.includes('=') ? item.split('=') : [item, PRESETS[item]];
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`); });
  const t0 = Date.now();
  await page.goto(`${URL}/?play=${PLAY}&at=${at}`);
  await page.waitForFunction(() => window.__japan, null, { timeout: 60000 });
  // streamed: nothing loading for a second
  await page.waitForFunction(() => { const s = window.__japan.world.stats; const now = performance.now(); if (s.loading || !s.tiles) { window.__quiet = now; return false; } return now - (window.__quiet || 0) > 1200; }, null, { timeout: 180000, polling: 200 });
  const loadS = (Date.now() - t0) / 1000;
  const fps = await page.evaluate(() => new Promise((res) => { let n = 0; const t = performance.now(); const f = () => { n++; if (performance.now() - t < 2000) requestAnimationFrame(f); else res((n * 1000) / (performance.now() - t)); }; requestAnimationFrame(f); }));
  const stats = await page.evaluate(() => {
    const { world, view } = window.__japan;
    const lv = {};
    for (const t of world.shown) { const e = (lv[t.z] ||= [0, 0]); e[0]++; e[1] += t.obj.tris; }
    return { ...world.stats, scale: view.q.scale, levels: Object.entries(lv).map(([z, [n, tr]]) => `z${z}:${n}/${(tr / 1e6).toFixed(2)}M`).join(' ') };
  });
  const file = `${OUT}/${name}.png`;
  await page.screenshot({ path: file });
  console.log(`${file}  loaded in ${loadS.toFixed(1)} s, ${fps.toFixed(0)} fps · ${stats.tiles} tiles (${stats.detail} detail), triangles ${(stats.all / 1e6).toFixed(2)} M (terrain ${(stats.terrainTris / 1e6).toFixed(2)}, buildings ${(stats.buildingTris / 1e6).toFixed(2)}, trees ${(stats.treeTris / 1e6).toFixed(2)}), k ${stats.k.toFixed(2)}, ${stats.buildings} buildings, ${(stats.bytes / 1e6).toFixed(0)} MB cached, scale ${Math.round(stats.scale * 100)}%\n  terrain by level (tiles/triangles): ${stats.levels}${errors.length ? '\n  ' + [...new Set(errors)].slice(0, 8).join('\n  ') : ''}`);
  await page.close();
}
await browser.close();
