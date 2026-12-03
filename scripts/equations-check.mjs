// Do the equations the model reference and the sandbox show produce the numbers the engine computes? For random
// paths, every equation card is evaluated again from the variables it displays (src/lab/eqcheck.js; independent
// implementations from src/lab/reference.js where they exist) and compared with the engine's value. In the lab's
// synthetic worlds (Node), and, with URL set, on the Kyoto map itself in the browser (the same engine and CPU tracer
// the map is checked against by scripts/rf-check.mjs).
//   node scripts/equations-check.mjs [paths per world]            (URL=http://127.0.0.1:5173 for Kyoto too)
import { SCENARIOS, SANDBOX } from '../src/lab/scenarios.js';
import { buildLab } from '../src/lab/world.js';
import { tracePath } from '../src/rf/path.js';
import { checkTrace, summarise, DISPLAY_ONLY } from '../src/lab/eqcheck.js';
import { EQUATIONS } from '../src/lab/equations.js';

const N = +(process.argv[2] || 300), TOL = 0.01;
const results = [];
let seed = 5;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const worlds = [...SCENARIOS.map((s) => [s, {}]), [SANDBOX, {}], [SCENARIOS.find((s) => s.id === 'indoor'), { params: { bel: 'high' } }], [SANDBOX, { model: { localUma: 1 } }]];
for (const [scn, opts] of worlds) {
  const lab = buildLab(scn, opts), { x0, z0, x1, z1 } = lab.map;
  for (let n = 0; n < N; n++) {
    const sec = lab.secs[Math.floor(rnd() * lab.secs.length)];
    const t = tracePath(lab, sec, x0 + rnd() * (x1 - x0), z0 + rnd() * (z1 - z0), { exact: true });
    results.push(checkTrace(t, { model: lab.model, rxH: lab.rxH, bel: opts.params?.bel ?? 'low' }));
  }
}
report('Lab worlds (' + worlds.length + ' × ' + N + ' paths)', summarise(results));

if (process.env.URL) {
  const { launch } = await import('./shot.mjs');
  const browser = await launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('pageerror', (e) => console.log('ERR', String(e).slice(0, 300)));
  await page.goto(process.env.URL + '/?t=10:00', { timeout: 120000 });
  await page.waitForFunction(() => window.__kyoto?.ready && window.__kyoto.frames > 20, null, { timeout: 120000 });
  const rows = await page.evaluate(async (N) => {
    const K = window.__kyoto, all = [];
    const { tracePath } = await import('/src/rf/path.js');
    const { checkTrace, summarise } = await import('/src/lab/eqcheck.js');
    const { MODEL } = await import('/src/rf/engine.js');
    K.network.setVisible(true);
    for (const [op, band] of [[0, 'b1'], [1, 'b28'], [2, 'n78']]) {
      K.cov.start({ op, band, load: 0.5 });
      await new Promise((res) => { const t = setInterval(() => { if (K.cov.secs && K.cov.params?.band === band) { clearInterval(t); res(); } }, 200); });
      const c = K.cov, m = c.map;
      let seed = 9; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      for (let n = 0; n < N; n++) {
        const s = c.secs[Math.floor(rnd() * c.secs.length)], a = rnd() * 6.283, d = 30 + rnd() * 3000;
        const x = Math.min(m.x1 - 20, Math.max(m.x0 + 20, s.x + Math.cos(a) * d)), z = Math.min(m.z1 - 20, Math.max(m.z0 + 20, s.z + Math.sin(a) * d));
        all.push(checkTrace(tracePath(c, s, x, z), { model: MODEL, rxH: c.params.rxH ?? 1.5, bel: c.params.bel }));
      }
    }
    return summarise(all);
  }, N);
  report('Kyoto (3 operators × bands × ' + N + ' paths)', rows, { umaLocal: 'off on the Kyoto map (MODEL.localUma = 0); checked in the lab sandbox with it on' });
  await browser.close();
}

function report(title, rows, off = {}) {
  console.log(`\n${title}`);
  let bad = 0;
  for (const r of rows.sort((a, b) => a.id.localeCompare(b.id))) {
    const ok = r.max <= TOL;
    if (!ok) bad++;
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${r.id.padEnd(8)} ${String(r.n).padStart(6)} checks, largest difference ${r.max.toExponential(1)}`);
  }
  // every card is either checked or listed as display-only, with its reason
  const seen = new Set(rows.map((r) => r.id));
  for (const e of EQUATIONS) {
    if (DISPLAY_ONLY[e.id]) console.log(`  —    ${e.id.padEnd(8)} not checked: ${DISPLAY_ONLY[e.id]}`);
    else if (off[e.id] && !seen.has(e.id)) console.log(`  —    ${e.id.padEnd(8)} not checked: ${off[e.id]}`);
    else if (!seen.has(e.id)) { bad++; console.log(`  FAIL ${e.id.padEnd(8)} no check reached this card`); }
  }
  console.log(bad ? `  ${bad} equation(s) do not reproduce the engine` : '  every equation reproduces the engine’s numbers');
}
