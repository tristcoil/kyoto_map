// Render views of the model to PNGs with headless Chromium on the real GPU.
//
//   node scripts/shot.mjs                 # all presets
//   node scripts/shot.mjs overview gion   # some presets
//   URL=http://127.0.0.1:5173 W=1600 H=1000 OUT=shots node scripts/shot.mjs
//
// Presets use ?cam=x,z,distance,polarDeg,azimuthDeg (see src/main.js).

import { chromium } from 'playwright-core';
import { mkdirSync, existsSync } from 'node:fs';

const URL = process.env.URL ?? 'http://127.0.0.1:5173';
const W = Number(process.env.W ?? 1600), H = Number(process.env.H ?? 1000);
const OUT = process.env.OUT ?? 'shots';
const CANDIDATES = [
  process.env.CHROME,
  `${process.env.HOME}/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome`,
  `${process.env.HOME}/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome`,
].filter(Boolean);
const CHROME = CANDIDATES.find((p) => existsSync(p));

export const PRESETS = {
  overview: 'cam=900,-300,16500,48,-12',
  top: 'cam=0,0,19000,0.1,0&ui=0',
  center: 'cam=2600,600,4200,55,-10',
  gion: 'cam=3800,950,1300,58,-25',
  higashiyama: 'cam=4300,1300,1700,62,60',
  station: 'cam=2200,2600,1500,58,-20',
  arashiyama: 'cam=-5300,300,2200,58,20',
  kinkakuji: 'cam=-500,-3300,1400,55,-20',
  inari: 'cam=3500,4900,1700,60,-40',
  nijo: 'cam=1200,450,1300,55,-15',
  close: 'cam=3570,700,420,62,-30',
};

// uncapped: no vsync and no frame-rate limit, so requestAnimationFrame runs as fast as frames can be made
export async function launch({ uncapped = false } = {}) {
  const args = ['--use-angle=vulkan', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--enable-unsafe-swiftshader'];
  if (uncapped) args.push('--disable-gpu-vsync', '--disable-frame-rate-limit');
  return chromium.launch({ executablePath: CHROME, headless: true, args });
}

async function main() {
  const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(PRESETS);
  mkdirSync(OUT, { recursive: true });
  const browser = await launch();
  for (const name of names) {
    const q = PRESETS[name] ?? name;
    const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`); else if (/\[kyoto\]/.test(m.text())) console.log('  ' + m.text()); });
    const t0 = Date.now();
    await page.goto(`${URL}/?${q}`);
    await page.waitForFunction(() => window.__kyoto && window.__kyoto.ready, null, { timeout: 120000 });
    await page.waitForFunction(() => window.__kyoto.frames > 30, null, { timeout: 120000 });
    const fps = await page.evaluate(() => new Promise((res) => { const f0 = window.__kyoto.frames, t = performance.now(); setTimeout(() => res(((window.__kyoto.frames - f0) * 1000) / (performance.now() - t)), 1500); }));
    const file = `${OUT}/${name.replace(/[^a-z0-9_-]/gi, '_')}.png`;
    await page.screenshot({ path: file });
    console.log(`${file}  (${((Date.now() - t0) / 1000).toFixed(1)}s, ${fps.toFixed(0)} fps)${errors.length ? '\n  ' + errors.slice(0, 6).join('\n  ') : ''}`);
    await page.close();
  }
  await browser.close();
}

if (import.meta.url === `file://${process.argv[1]}`) main();
