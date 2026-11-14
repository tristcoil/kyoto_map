// Frame pacing while the camera moves (vsync on, as a player sees it): a flight to a place, turning the map,
// panning across the city. Prints frame rate, slow-frame percentiles, shadow redraws and the render scale.
//
//   node scripts/motion.mjs            # Q=high for full resolution, DPR=1 for a 1x screen

import { launch } from './shot.mjs';

const URL = process.env.URL ?? 'http://127.0.0.1:5173';
const DPR = Number(process.env.DPR ?? 2), Q = process.env.Q ?? 'auto';
const browser = await launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: DPR });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('pageerror', String(e)));
await page.goto(`${URL}/?q=${Q}&trace=1`);
await page.waitForFunction(() => window.__kyoto && window.__kyoto.frames > 30, null, { timeout: 120000 });
await new Promise((r) => setTimeout(r, 6000)); // opening flight, shader compiles, resolution settles

async function run(name, setup, ms) {
  const r = await page.evaluate(({ setup, ms }) => new Promise((res) => {
    const K = window.__kyoto, V = K.view, iv = [];
    const s0 = V.shadowRedraws || 0;
    let last = 0, t0 = 0;
    const step = new Function('K', 'V', 'THREE', 't', setup);
    const tick = (t) => {
      if (!t0) t0 = t;
      if (last) iv.push(t - last);
      last = t;
      step(K, V, null, (t - t0) / 1000);
      if (t - t0 < ms) requestAnimationFrame(tick);
      else {
        iv.sort((a, b) => a - b);
        const p = (q) => iv[Math.min(iv.length - 1, Math.floor(iv.length * q))].toFixed(1);
        // the frames before each late one, from the ?trace=1 ring buffer
        const tr = K.trace || [], slow = [];
        for (let i = 1; i < tr.length; i++) if (tr[i].t - tr[i - 1].t > 30 && tr[i].t > t0) slow.push(Object.entries(tr[i - 1]).filter(([k]) => k !== 't').map(([k, v]) => `${k} ${typeof v === 'number' ? v.toFixed(1) : v}`).join(' '));
        res({ fps: (iv.length / (ms / 1000)).toFixed(1), p50: p(0.5), p95: p(0.95), p99: p(0.99), max: iv[iv.length - 1].toFixed(1), late: iv.filter((x) => x > 20).length, shadowRedraws: (V.shadowRedraws || 0) - s0, scale: V.q.scale.toFixed(2), slow: slow.slice(0, 4) });
      }
    };
    requestAnimationFrame(tick);
  }), { setup, ms });
  console.log(name.padEnd(12), JSON.stringify(r));
}

await run('idle', '', 3000);
await run('fly to Gion', `if (!K.__f) { K.__f = 1; K.select(K.pois.find((p) => p.id === 'gion') || K.pois[0]); }`, 3500);
await run('turn', `V.controls.rotateLeft ? V.controls.rotateLeft(0.012) : V.controls._rotateLeft(0.012); V.controls.update();`, 3000);
await run('pan', `const o = V.controls.target; const d = 6; o.x += d; V.camera.position.x += d;`, 3000);
await run('zoom out', `const off = V.camera.position.clone().sub(V.controls.target); off.multiplyScalar(1.012); V.camera.position.copy(V.controls.target).add(off);`, 3000);
await run('home', `if (!K.__h) { K.__h = 1; K.select(null); document.querySelector('#home').click(); }`, 3000);
await run('to night', `if (!K.__n) { K.__n = 1; document.querySelector('#daynight').click(); }`, 3200);
await run('night idle', '', 2500);
await run('night turn', `V.controls.rotateLeft(0.012); V.controls.update();`, 3000);
await run('night fly', `if (!K.__g) { K.__g = 1; K.select(K.pois.find((p) => p.id === 'pontocho') || K.pois[1]); }`, 3500);
await run('to day', `if (!K.__d) { K.__d = 1; document.querySelector('#daynight').click(); }`, 3200);
await browser.close();
