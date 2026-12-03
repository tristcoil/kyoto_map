import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

// The atlas modes' data (tens to hundreds of GB, built by scripts/japan/ and scripts/usa/) stays outside public/,
// so `vite build` never copies it: the dev and preview servers serve it at /japan-data/ and /usa-data/ with HTTP
// Range support (PMTiles reads byte ranges). Set JAPAN_DATA / USA_DATA to a data folder elsewhere (a bigger disk).
const DATA = {
  '/japan-data/': path.resolve(process.env.JAPAN_DATA || '.cache/japan'),
  '/usa-data/': path.resolve(process.env.USA_DATA || '.cache/usa'),
};
const TYPES = { '.json': 'application/json', '.png': 'image/png', '.pmtiles': 'application/octet-stream' };
function japanData(req, res, next) {
  const prefix = Object.keys(DATA).find((p) => req.url.startsWith(p));
  if (!prefix) return next();
  const root = DATA[prefix];
  const rel = decodeURIComponent(req.url.slice(prefix.length).split('?')[0]);
  const file = path.resolve(root, rel);
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.statusCode = 404; res.end(); return; }
  const st = fs.statSync(file), size = st.size;
  res.setHeader('Accept-Ranges', 'bytes');
  // an ETag lets the PMTiles reader notice a rebuilt archive (it re-reads its header instead of stale offsets)
  res.setHeader('ETag', `"${size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`);
  res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-cache');
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    let a = m[1] === '' ? size - Number(m[2]) : Number(m[1]);
    let b = m[1] === '' || m[2] === '' ? size - 1 : Number(m[2]);
    b = Math.min(b, size - 1);
    if (!(a >= 0 && a <= b)) { res.statusCode = 416; res.setHeader('Content-Range', `bytes */${size}`); res.end(); return; }
    res.statusCode = 206;
    res.setHeader('Content-Range', `bytes ${a}-${b}/${size}`);
    res.setHeader('Content-Length', b - a + 1);
    fs.createReadStream(file, { start: a, end: b }).pipe(res);
    return;
  }
  res.setHeader('Content-Length', size);
  fs.createReadStream(file).pipe(res);
}

// relative base: the built model can be dropped under any path (e.g. /kyoto/ on the portal)
export default defineConfig({
  base: './',
  build: { chunkSizeWarningLimit: 1200 },
  server: { watch: { ignored: ['**/.cache/**', '**/shots/**'] } },
  worker: { format: 'es' },
  plugins: [{
    name: 'atlas-data',
    configureServer(server) { server.middlewares.use(japanData); },
    configurePreviewServer(server) { server.middlewares.use(japanData); },
  }],
});
