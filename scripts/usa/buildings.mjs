// Buildings for the USA mode: Overture Maps' buildings theme (one release, pinned), the files that touch the US,
// downloaded whole (resumable), then cut into one file per z10 block by overture.py with DuckDB (in a Python
// virtual environment under the data folder: <data>/venv, made here on first use).
//
//   node scripts/usa/buildings.mjs [--release=2026-11-18.0] [--parallel=4] [--workers=6] [--keep]
// About 47 files, 30 GB (they also hold Canada, Mexico and the Caribbean; overture.py keeps the US boxes). Overture
// keeps a release on its public buckets for about two months: pin one, finish the download, keep the files (or
// --keep them; without it the parquet files are removed once converted, 30 GB back).
// Licence: ODbL (OSM ODbL; Microsoft ML footprints ODbL; Esri Community Maps CC BY 4.0; Google Open Buildings
// CC BY 4.0 along the Mexican border; heights include USGS 3DEP lidar). Credits: scripts/usa/build.mjs.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { P, UA, args, lap } from './config.mjs';

const A = args({ release: '2026-11-18.0', parallel: 4, workers: 6 });
const here = path.dirname(fileURLToPath(import.meta.url));
const py = path.join(P.venv, 'bin', 'python');
if (!fs.existsSync(py)) {
  lap('making the Python environment for DuckDB');
  execFileSync('python3', ['-m', 'venv', P.venv], { stdio: 'inherit' });
  execFileSync(path.join(P.venv, 'bin', 'pip'), ['install', '-q', 'duckdb==2.0.1'], { stdio: 'inherit' });
}
const list = path.join(P.overture, 'files.json');
if (!fs.existsSync(list)) execFileSync(py, [path.join(here, 'overture.py'), 'list', A.release, list], { stdio: 'inherit' });
fs.writeFileSync(path.join(P.overture, 'release.txt'), A.release);
const files = JSON.parse(fs.readFileSync(list, 'utf8'));
const PQ = P.overture; // the parquet files sit next to files.json

// download: whole files, resumed with Range where a .part is left; a few at a time
async function get(url) {
  const file = path.join(PQ, path.basename(url)), tmp = file + '.part';
  if (fs.existsSync(file)) return;
  for (let attempt = 0; ; attempt++) {
    const have = fs.existsSync(tmp) ? fs.statSync(tmp).size : 0;
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA, ...(have ? { Range: `bytes=${have}-` } : {}) } });
      if (r.status === 416) break;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const out = fs.createWriteStream(tmp, { flags: r.status === 206 ? 'a' : 'w' });
      for await (const chunk of r.body) if (!out.write(chunk)) await new Promise((res) => out.once('drain', res));
      await new Promise((res) => out.end(res));
      break;
    } catch (err) {
      if (attempt >= 20) throw new Error(`${url}: ${err.message}`);
      await new Promise((res) => setTimeout(res, Math.min(300, 5 * 2 ** attempt) * 1000));
    }
  }
  fs.renameSync(tmp, file);
}
let next = 0, done = 0;
await Promise.all(Array.from({ length: Number(A.parallel) }, async () => {
  while (next < files.length) {
    const f = files[next++];
    await get(f.url);
    lap(`  ${++done}/${files.length} ${path.basename(f.url)}`);
  }
}));
lap('all files on disk; cutting them into blocks');
const r = spawnSync(py, [path.join(here, 'overture.py'), 'blocks', PQ, P.blocksSrc, String(A.workers)], { stdio: 'inherit' });
if (r.status !== 0) { console.error('overture.py failed'); process.exit(1); }
if (!A.keep) for (const f of fs.readdirSync(PQ)) if (f.endsWith('.parquet')) fs.rmSync(path.join(PQ, f));
lap('buildings ready');
