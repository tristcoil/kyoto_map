// OpenStreetMap for the Japan mode: download a Geofabrik extract (once) and turn it into z14 vector tiles with
// Planetiler (Docker image ghcr.io/onthegomap/planetiler), using the layer list in scripts/japan/planetiler.yml.
//
//   node scripts/japan/osm.mjs                       all of Japan: japan-latest.osm.pbf (≈2.6 GB), ≈10-20 min
//   node scripts/japan/osm.mjs --pbf=.cache/pbf/kansai.osm.pbf --name=kansai    an extract already on disk
//   node scripts/japan/osm.mjs --area=kansai        a Geofabrik sub-region (hokkaido, tohoku, kanto, chubu,
//                                                    kansai, chugoku, shikoku, kyushu)
// Output: <data>/work/osm-<name>.pmtiles. Data © OpenStreetMap contributors (ODbL 1.0).

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DATA, P, UA, args, lap } from './config.mjs';

const A = args({ area: 'japan' });
const name = A.name || A.area;
let pbf = A.pbf ? path.resolve(A.pbf) : path.join(P.osmDir, `${A.area === 'japan' ? 'japan' : A.area}-latest.osm.pbf`);

// resumable: a .part file left by an interrupted run (network drop, laptop asleep) is continued with a Range
// request; network errors are retried with back-off
async function download(url, file) {
  lap(`downloading ${url}`);
  const tmp = file + '.part';
  for (let attempt = 0; ; attempt++) {
    // If-Range: Geofabrik rebuilds the file daily; a changed file comes back whole (200) instead of a mixed one
    const stamp = fs.existsSync(tmp + '.etag') ? fs.readFileSync(tmp + '.etag', 'utf8') : '';
    const have = fs.existsSync(tmp) && stamp ? fs.statSync(tmp).size : 0;
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA, ...(have ? { Range: `bytes=${have}-`, 'If-Range': stamp } : {}) } });
      fs.writeFileSync(file + '.source', r.url); // the dated file the redirect led to
      if (r.status === 416) break; // nothing left to fetch
      if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
      const resumed = r.status === 206;
      const total = (resumed ? have : 0) + (Number(r.headers.get('content-length')) || 0);
      if (resumed) lap(`  resuming at ${(have / 1e9).toFixed(2)} GB`);
      else fs.writeFileSync(tmp + '.etag', r.headers.get('etag') || r.headers.get('last-modified') || '');
      const out = fs.createWriteStream(tmp, { flags: resumed ? 'a' : 'w' });
      let got = resumed ? have : 0, last = got;
      for await (const chunk of r.body) {
        if (!out.write(chunk)) await new Promise((res) => out.once('drain', res));
        got += chunk.length;
        if (got - last > 100e6) { last = got; lap(`  ${(got / 1e9).toFixed(2)} / ${(total / 1e9).toFixed(2)} GB`); }
      }
      await new Promise((res) => out.end(res));
      if (total && got < total) throw new Error(`short read ${got} of ${total}`);
      break;
    } catch (err) {
      if (attempt >= 30) throw err;
      const wait = Math.min(300, 5 * 2 ** Math.min(attempt, 6));
      lap(`  ${err.cause?.code || err.message}: retrying in ${wait} s`);
      await new Promise((res) => setTimeout(res, wait * 1000));
    }
  }
  fs.renameSync(tmp, file);
  fs.rmSync(tmp + '.etag', { force: true });
}

if (!fs.existsSync(pbf)) {
  // Geofabrik's '-latest' redirects to the day's dated file (e.g. japan-261201.osm.pbf), recorded for the archive
  const url = A.area === 'japan' ? 'https://download.geofabrik.de/asia/japan/japan-latest.osm.pbf' : `https://download.geofabrik.de/asia/japan/${A.area}/${A.area}-latest.osm.pbf`;
  await download(url, pbf);
}
lap(`extract: ${pbf} (${(fs.statSync(pbf).size / 1e6).toFixed(0)} MB)`);
{
  const out = path.join(P.work, `osm-${name}.pmtiles`);
  if (!A.force && fs.existsSync(out) && fs.statSync(out).mtimeMs > fs.statSync(pbf).mtimeMs) { lap(`${out} is newer than the extract: nothing to do (--force to redo)`); process.exit(0); }
}

// Planetiler runs in Docker with the data folder mounted at /data; a PBF elsewhere is mounted read-only
const mounts = ['-v', `${DATA}:/data`];
let inPbf;
if (pbf.startsWith(DATA + path.sep)) inPbf = '/data/' + path.relative(DATA, pbf).split(path.sep).join('/');
else { mounts.push('-v', `${pbf}:/input/extract.osm.pbf:ro`); inPbf = '/input/extract.osm.pbf'; }
const schemaDir = path.dirname(fileURLToPath(import.meta.url));
mounts.push('-v', `${schemaDir}:/schema:ro`);
const outRel = `work/osm-${name}.pmtiles`, tmpRel = `work/osm-${name}.tmp.pmtiles`; // renamed when complete
const heap = A.heap || (fs.statSync(pbf).size > 1e9 ? '10g' : '4g');
const uid = process.getuid?.(), gid = process.getgid?.();
// a release, not ':latest' (a build of Planetiler's main branch), so a rebuild runs the same code
const IMAGE = 'ghcr.io/onthegomap/planetiler:0.11.1';
const cmd = ['run', '--rm', ...(uid != null ? ['--user', `${uid}:${gid}`] : []), '-e', `JAVA_TOOL_OPTIONS=-Xmx${heap}`, ...mounts,
  IMAGE, 'generate-custom', '--schema=/schema/planetiler.yml', `--osm_path=${inPbf}`,
  `--output=/data/${tmpRel}`, '--force', '--tmpdir=/data/work/tmp', '--nodemap-type=sparsearray', '--storage=mmap'];
lap(`docker ${cmd.join(' ')}`);
const r = spawnSync('docker', cmd, { stdio: 'inherit' });
if (r.status !== 0) { console.error(`planetiler failed (exit ${r.status})`); process.exit(1); }
fs.rmSync(path.join(P.work, 'tmp'), { recursive: true, force: true });
fs.renameSync(path.join(DATA, tmpRel), path.join(DATA, outRel));
// what these tiles were made from (copied into out/japan.json by build.mjs)
fs.writeFileSync(path.join(DATA, `work/osm-${name}.json`), JSON.stringify({
  extract: fs.existsSync(pbf + '.source') ? fs.readFileSync(pbf + '.source', 'utf8') : pbf, bytes: fs.statSync(pbf).size,
  extractTime: fs.statSync(pbf).mtime.toISOString(), planetiler: IMAGE, schema: 'scripts/japan/planetiler.yml', built: new Date().toISOString(),
}, null, 1));
lap(`wrote ${path.join(DATA, outRel)} (${(fs.statSync(path.join(DATA, outRel)).size / 1e6).toFixed(0)} MB)`);
