// Is the hierarchical profile sampling's shortcut exact? For random paths in the synthetic worlds, the CPU path
// tracer (which the GPU map matches, scripts/lab-check.mjs) with the shortcut against the same tracer re-sampling
// every long step on the 5 m grid. Reports how many paths differ by more than 0.1 dB and the largest difference.
//   node scripts/refine-check.mjs [paths per scenario]
import { SCENARIOS } from '../src/lab/scenarios.js';
import { buildLab } from '../src/lab/world.js';
import { tracePath } from '../src/rf/path.js';
const N = +(process.argv[2] || 2000);
let worst = 0;
for (const scn of SCENARIOS) {
  const lab = buildLab(scn), full = { ...lab, model: { ...lab.model, refineAll: 1 } };
  let seed = 11, over = 0, max = 0, ex = null;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const { x0, z0, x1, z1 } = lab.map;
  for (let n = 0; n < N; n++) {
    const sec = lab.secs[Math.floor(rnd() * lab.secs.length)];
    const x = x0 + rnd() * (x1 - x0), z = z0 + rnd() * (z1 - z0);
    const a = tracePath(lab, sec, x, z, { exact: true }).rsrp, b = tracePath(full, sec, x, z, { exact: true }).rsrp;
    const d = Math.abs(a - b);
    if (d > 0.1) over++;
    if (d > max) { max = d; ex = [Math.round(x), Math.round(z)]; }
  }
  worst = Math.max(worst, max);
  console.log(`${scn.id.padEnd(16)} ${N} paths: ${over} differ by > 0.1 dB, largest ${max.toFixed(3)} dB${max > 0.1 ? ` at (${ex})` : ''}`);
}
console.log(`largest difference over all scenarios: ${worst.toFixed(3)} dB`);
