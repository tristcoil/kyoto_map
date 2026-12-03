// Checks the lab's reference solver (src/lab/pe.js, the parabolic equation) against two exact solutions before
// it is trusted as a reference: a knife edge in free space (Fresnel integrals) and two rays over a perfectly
// reflecting plane.   node scripts/pe-selftest.mjs
import { excessLoss } from '../src/lab/pe.js';
import * as R from '../src/lab/reference.js';

const f = 2140, lam = R.lambda(f);
// 1. knife edge: source 30 m, a screen 40 m tall at 1 km, receivers 125 m … 1 km behind it at 1.5 m and 20 m
{
  const hs = 30, xe = 1000, H = 40, dx = 1;
  const r = excessLoss({ fMHz: f, hs, xMax: 2000, dx, zTop: 300, freeSpace: true, ground: (x) => (Math.abs(x - xe) < dx / 2 ? H : -Infinity), rxAbs: () => [1.5, 20], every: 125 });
  const err = [];
  console.log('Knife edge in free space (dB of loss): distance, receiver height, PE, exact');
  for (let i = 0; i < r.x.length; i++) {
    const x = r.x[i]; if (x <= xe) continue;
    [1.5, 20].forEach((h, k) => {
      const ex = R.knifeEdgeExact(R.nuOf(H - (hs + ((h - hs) * xe) / x), xe, x - xe, lam));
      err.push(r.A[i][k] - ex);
      console.log(`  ${x} m  ${h} m  ${r.A[i][k].toFixed(2)}  ${ex.toFixed(2)}`);
    });
  }
  const far = err.slice(2).map(Math.abs);
  console.log(`  beyond 250 m behind the edge: max |error| ${Math.max(...far).toFixed(2)} dB (right behind the edge Kirchhoff itself is approximate)`);
}
// 2. two rays over a perfect conductor (reflection −1)
{
  const r = excessLoss({ fMHz: f, hs: 30, xMax: 6000, dx: 5, zTop: 300, ground: () => 0, hr: 1.5, every: 250 });
  const e = r.x.map((x, i) => Math.abs(r.A[i][0] - R.twoRay(x, 30, 1.5, f))).filter((_, i) => r.x[i] >= 500);
  console.log(`Two rays over a perfect conductor, 0.5-6 km: max |error| ${Math.max(...e).toFixed(3)} dB`);
}
