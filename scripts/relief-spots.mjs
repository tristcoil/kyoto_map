// Where on the Kyoto map does terrain in the city (MODEL.localRelief, findings F13) change the prediction most?
// For random street-level spots, the best server's RSRP is traced on the CPU (src/rf/path.js, which the GPU map
// matches) with the switch on and off; the spots with the largest change are where a drive test can tell the two
// apart. Writes docs/figures/relief-spots.json and prints the table for the findings.
//   URL=http://127.0.0.1:5173 node scripts/relief-spots.mjs [spots per run]
import { writeFileSync } from 'node:fs';
import { launch } from './shot.mjs';

const URL = process.env.URL ?? 'http://127.0.0.1:5173';
const N = +(process.argv[2] || 3000);
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('pageerror', (e) => console.log('ERR', String(e).slice(0, 300)));
const runs = [];
for (const [op, band, name] of [[0, 'b1', 'docomo 2.1 GHz'], [2, 'n78', 'SoftBank 3.7 GHz']]) {
  // a fresh page for each run (a dev-server reload from another edit would otherwise end it), one retry
  let r = null;
  for (let attempt = 0; attempt < 2 && !r; attempt++) r = await sample(op, band).catch((e) => { console.log('retrying:', String(e).split('\n')[0]); return null; });
  if (!r) continue;
  // the terms behind the biggest changes, traced again for the best server
  const top = r.slice().sort((p, q) => Math.abs(q.d) - Math.abs(p.d)).slice(0, 12);
  const share = (k) => +(100 * r.filter((q) => Math.abs(q.d) > k).length / r.length).toFixed(1);
  const mean = +(r.reduce((s, q) => s + q.d, 0) / r.length).toFixed(2);
  runs.push({ op, band, name, n: r.length, mean, over1: share(1), over3: share(3), over6: share(6), up: +(100 * r.filter((q) => q.d > 1).length / r.length).toFixed(1), down: +(100 * r.filter((q) => q.d < -1).length / r.length).toFixed(1), top });
  console.log(`\n${name}: ${r.length} street spots; mean change ${mean} dB; |change| > 1 / 3 / 6 dB at ${share(1)} / ${share(3)} / ${share(6)}% (stronger ${runs.at(-1).up}%, weaker ${runs.at(-1).down}%)`);
  console.log('| lat, lon | RSRP now | before | change |\n|---|---|---|---|');
  for (const q of top) console.log(`| ${q.lat}, ${q.lon} | ${q.now} | ${q.before} | ${q.d > 0 ? '+' : ''}${q.d} |`);
}

async function sample(op, band) {
  await page.goto(URL + '/?t=10:00', { timeout: 120000 });
  await page.waitForFunction(() => window.__kyoto?.ready && window.__kyoto.frames > 20, null, { timeout: 120000 });
  return page.evaluate(async ([op, band, N]) => {
    const K = window.__kyoto;
    const { candidatesAt } = await import('/src/rf/path.js');
    const MODEL = K.RF_MODEL; // the app's own model object (a separate import would be another instance)
    const { toLat, toLon } = await import('/src/geo.js');
    K.network.setVisible(true);
    K.cov.start({ op, band, load: 0.5 });
    await new Promise((res) => { const t = setInterval(() => { if (K.cov.secs && K.cov.index && K.cov.params?.band === band) { clearInterval(t); res(); } }, 200); });
    const c = K.cov, m = c.map;
    let seed = 17; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const rows = [];
    let tried = 0;
    while (rows.length < N && tried < N * 4) {
      tried++;
      const x = m.x0 + 200 + rnd() * (m.x1 - m.x0 - 400), z = m.z0 + 200 + rnd() * (m.z1 - m.z0 - 400);
      if (c.surface.building(x, z) > 2) continue; // outdoors, at street level
      MODEL.localRelief = 1; const a = candidatesAt(c, x, z);
      MODEL.localRelief = 0; const b = candidatesAt(c, x, z);
      MODEL.localRelief = 1;
      if (!a || !b || a.best < -150 || b.best < -150) continue;
      const bestA = a.list.filter((q) => q.state === 'traced').reduce((p, q) => (q.rsrp > (p?.rsrp ?? -999) ? q : p), null);
      rows.push({ x: a.x, z: a.z, lat: +toLat(a.z).toFixed(5), lon: +toLon(a.x).toFixed(5), now: +a.best.toFixed(1), before: +b.best.toFixed(1), d: +(a.best - b.best).toFixed(1), site: bestA?.sec?.site ?? null });
    }
    return rows;
  }, [op, band, N]);
}
writeFileSync('docs/figures/relief-spots.json', JSON.stringify({ generated: new Date().toISOString().slice(0, 10), runs }, null, 1));
await browser.close();
