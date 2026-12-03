// OpenStreetMap for the USA mode: Geofabrik extracts (once) turned into z14 vector tiles by Planetiler (Docker image
// ghcr.io/onthegomap/planetiler) with the layers of scripts/usa/planetiler.yml, plus the sea from the OSM coastline
// polygons. The US extract has the 50 states and DC; Puerto Rico, the US Virgin Islands and the Pacific islands
// (Guam, the Northern Marianas, American Samoa) are their own extracts, each run on its own (Planetiler takes one
// OSM file per run) and limited to its outline (--polygon; without it the sea would fill the extract's whole box).
//
//   node scripts/usa/osm.mjs                          all four extracts (the US one is 12.3 GB: ≈2-3 h to download)
//   node scripts/usa/osm.mjs --only=us,pr             some of them (us, pr, vi, pacific)
//   node scripts/usa/osm.mjs --area=colorado          one Geofabrik state, for a test (its own archive)
// Output: <data>/work/osm-<name>.pmtiles (+ .json: what it was made from). The builder reads every archive there
// is (scripts/usa/build.mjs). Data © OpenStreetMap contributors (ODbL 1.0).

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DATA, P, UA, args, lap } from './config.mjs';

const A = args({});
const G = 'https://download.geofabrik.de';
// name -> [Geofabrik path of the extract, of its outline]
// (the paths of Geofabrik's index, https://download.geofabrik.de/index-v1-nogeom.json)
const EXTRACTS = {
  us: ['north-america/us-latest.osm.pbf', 'north-america/us.poly'],
  pr: ['north-america/us/puerto-rico/puerto-rico-latest.osm.pbf', 'north-america/us/puerto-rico/puerto-rico.poly'],
  vi: ['north-america/us/us-virgin-islands/us-virgin-islands-latest.osm.pbf', 'north-america/us/us-virgin-islands/us-virgin-islands.poly'],
  pacific: ['australia-oceania/american-oceania/american-oceania-latest.osm.pbf', 'australia-oceania/american-oceania/american-oceania.poly'],
};
const names = A.area ? [A.area] : (A.only ? String(A.only).split(',') : Object.keys(EXTRACTS));
const fileOf = (name) => path.join(P.osmDir, name === 'us' ? 'us-latest.osm.pbf' : `${path.basename(EXTRACTS[name]?.[0] || `${name}-latest.osm.pbf`)}`);

// a download that survives a network drop: Range + If-Range on the DATED file the '-latest' URL redirects to (a
// resumed download never mixes two of Geofabrik's daily builds)
async function download(url, file) {
  const tmp = file + '.part';
  let dated = fs.existsSync(file + '.source') ? fs.readFileSync(file + '.source', 'utf8').trim() : '';
  if (!dated) {
    const r = await fetch(url, { method: 'HEAD', headers: { 'User-Agent': UA }, redirect: 'follow' });
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    dated = r.url;
    fs.writeFileSync(file + '.source', dated);
  }
  lap(`downloading ${dated}`);
  for (let attempt = 0; ; attempt++) {
    const have = fs.existsSync(tmp) ? fs.statSync(tmp).size : 0;
    try {
      const r = await fetch(dated, { headers: { 'User-Agent': UA, ...(have ? { Range: `bytes=${have}-` } : {}) } });
      if (r.status === 416) break;
      if (!r.ok) throw new Error(`${dated}: HTTP ${r.status}`);
      const resumed = r.status === 206;
      const total = (resumed ? have : 0) + (Number(r.headers.get('content-length')) || 0);
      const out = fs.createWriteStream(tmp, { flags: resumed ? 'a' : 'w' });
      let got = resumed ? have : 0, last = got;
      for await (const chunk of r.body) {
        if (!out.write(chunk)) await new Promise((res) => out.once('drain', res));
        got += chunk.length;
        if (got - last > 250e6) { last = got; lap(`  ${(got / 1e9).toFixed(2)} / ${(total / 1e9).toFixed(2)} GB`); }
      }
      await new Promise((res) => out.end(res));
      if (total && got < total) throw new Error(`short read ${got} of ${total}`);
      break;
    } catch (err) {
      if (attempt >= 40) throw err;
      const wait = Math.min(300, 5 * 2 ** Math.min(attempt, 6));
      lap(`  ${err.cause?.code || err.message}: retrying in ${wait} s`);
      await new Promise((res) => setTimeout(res, wait * 1000));
    }
  }
  fs.renameSync(tmp, file);
}
async function fetchFile(url, file) {
  if (fs.existsSync(file)) return;
  const r = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
}

// the sea: OSM coastline polygons, split, Web Mercator (osmdata.openstreetmap.de, ODbL)
if (!fs.existsSync(P.water)) await download('https://osmdata.openstreetmap.de/download/water-polygons-split-3857.zip', P.water);

const uid = process.getuid?.(), gid = process.getgid?.();
const IMAGE = 'ghcr.io/onthegomap/planetiler:0.11.1';
const schemaDir = path.dirname(fileURLToPath(import.meta.url));
for (const name of names) {
  const [pbfPath, polyPath] = EXTRACTS[name] || [`north-america/us/${name}/${name}-latest.osm.pbf`, `north-america/us/${name}/${name}.poly`];
  const pbf = fileOf(name), poly = path.join(P.osmDir, path.basename(polyPath));
  if (!fs.existsSync(pbf)) await download(`${G}/${pbfPath}`, pbf);
  await fetchFile(`${G}/${polyPath}`, poly);
  const out = path.join(P.work, `osm-${name}.pmtiles`);
  if (!A.force && fs.existsSync(out) && fs.statSync(out).mtimeMs > fs.statSync(pbf).mtimeMs) { lap(`${out} is newer than its extract: nothing to do (--force to redo)`); continue; }
  const rel = (f) => '/data/' + path.relative(DATA, f).split(path.sep).join('/');
  // the heap: about half the extract (Planetiler's guidance), the rest of the memory for its node map (mmap)
  const heap = A.heap || (fs.statSync(pbf).size > 4e9 ? '6g' : fs.statSync(pbf).size > 5e8 ? '4g' : '2g');
  const cmd = ['run', '--rm', ...(uid != null ? ['--user', `${uid}:${gid}`] : []), '-e', `JAVA_TOOL_OPTIONS=-Xmx${heap}`,
    '-v', `${DATA}:/data`, '-v', `${schemaDir}:/schema:ro`, '--network', 'none',
    IMAGE, 'generate-custom', '--schema=/schema/planetiler.yml', '--offline', `--osm_path=${rel(pbf)}`, `--ocean_path=${rel(P.water)}`,
    `--polygon=${rel(poly)}`, `--output=${rel(out)}.tmp.pmtiles`, '--force', '--tmpdir=/data/work/tmp', '--nodemap-type=sparsearray', '--storage=mmap'];
  lap(`docker ${cmd.join(' ')}`);
  const r = spawnSync('docker', cmd, { stdio: 'inherit' });
  if (r.status !== 0) { console.error(`planetiler failed on ${name} (exit ${r.status})`); process.exit(1); }
  fs.rmSync(path.join(P.work, 'tmp'), { recursive: true, force: true });
  fs.renameSync(`${out}.tmp.pmtiles`, out);
  fs.writeFileSync(out.replace(/\.pmtiles$/, '.json'), JSON.stringify({
    extract: fs.existsSync(pbf + '.source') ? fs.readFileSync(pbf + '.source', 'utf8').trim() : pbf, bytes: fs.statSync(pbf).size,
    extractTime: fs.statSync(pbf).mtime.toISOString(), planetiler: IMAGE, schema: 'scripts/usa/planetiler.yml', built: new Date().toISOString(),
  }, null, 1));
  lap(`wrote ${out} (${(fs.statSync(out).size / 1e6).toFixed(0)} MB)`);
}
