// Terrain: Steps | Smooth, checked live on the real GPU (headless Chromium against the running dev server), in the
// Kyoto model and the atlas (Japan: Fuji and a Kyoto-area view). Each page is switched steps → smooth → steps (Kyoto
// twice) and in every state:
//   (a) screenshots: steps and smooth differ, steps after the round trip matches the first steps
//   (b) everything stands on the drawn ground: buildings (footprintY; no gap under the footprint), trees (base[],
//       matrices, the near mesh), place and street labels, lanterns and their glows, rails ≥ ground + 0.4, masts
//       (network on); and ≥ 200 rays straight down on the drawn ground against surfaceY (smooth: ≥ 99.5 % within
//       5 cm; steps: misses only by whole steps, the known wall slivers). Atlas: the same per shown tile, with the
//       tiles' CPU arrays kept for the test (BufferAttribute.onUpload trapped: the app itself drops them)
//   (c) a hash of every placed y: steps = steps after a round trip ≠ smooth (atlas: per tile)
//   (d) atlas cracks in both styles (magenta background, no fog, no sea): no holes; a tile hidden on purpose shows
//   (e) Kyoto: frame time and drawn triangles per style (same view), the switch's own time and the longest frame
//       after it, first and second switch, and the bytes it sends to the GPU (a style shown before: no large
//       buffers again); atlas: how long a switch takes, frames with ground missing
//   (f) nothing logs an error or a warning
//   (g) Kyoto: ?terrain= follows the switch, a held G switches once, the About text matches the drawn ground
// Also a smooth Kyoto at night and in golden light, for shading and shadow artefacts (look at them).
//
//   node scripts/terrain-check.mjs [outDir] [kyoto,japan]
//   URL=http://127.0.0.1:5181 (the dev server). Exits 1 on any failed check; report.json in outDir.

import { mkdirSync, writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { launch } from './shot.mjs';

const URL = process.env.URL ?? 'http://127.0.0.1:5181';
const OUT = process.argv[2] ?? 'shots/terrain-check';
const ONLY = (process.argv[3] ?? 'kyoto,japan').split(',');
const KYOTO_CAM = '4300,1300,1700,62,60'; // Higashiyama (scripts/shot.mjs)
const FUJI = [35.3606, 138.7274, 9000, -0.55, 1.0];
const FUJI_CRACKS = [[35.3606, 138.7274, 16000, -0.6, 1.12], [35.3606, 138.7274, 16000, -0.6, 1.31], [35.3606, 138.7274, 3000, 0, 0.05]];
const HIGASHIYAMA = [34.996, 135.781, 1500, -0.7, 1.08];
mkdirSync(OUT, { recursive: true });

const fails = [], errors = [], report = {};
let stage = 'start';
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); if (!ok) fails.push(what); return ok; };
const f2 = (v) => (v == null ? '-' : Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 0.01 ? v.toFixed(3) : v.toExponential(1));

const browser = await launch({ uncapped: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
await ctx.addInitScript(() => {
  // the page keeps the code it loaded: the dev server's reload messages (other sessions save files) are dropped
  const WS = window.WebSocket;
  window.WebSocket = class extends WS {
    addEventListener(type, fn, ...r) {
      if (type !== 'message') return super.addEventListener(type, fn, ...r);
      return super.addEventListener(type, (e) => { if (typeof e.data === 'string' && /"type":"(full-reload|update|prune)"/.test(e.data)) return; fn(e); }, ...r);
    }
  };
  // atlas: the tiles keep their CPU arrays after upload (for the test only), set before the first tile is realised
  let v;
  Object.defineProperty(window, '__japan', { configurable: true, get: () => v, set: (x) => { v = x; if (x?.THREE && !window.__keepArrays) { window.__keepArrays = true; x.THREE.BufferAttribute.prototype.onUpload = function () { return this; }; } } });
});

function watch(page, tag) {
  const logs = [];
  page.on('pageerror', (e) => errors.push(`${tag} [${stage}] ${String(e.stack || e).slice(0, 500)}`));
  page.on('console', (m) => {
    const t = m.type(), s = m.text();
    if (t === 'error' || t === 'warning') errors.push(`${tag} [${stage}] ${t}: ${s.slice(0, 500)}`);
    else if (/^\[kyoto\] terrain/.test(s)) logs.push(s);
  });
  return logs;
}
async function gpu(page, app) {
  const r = await page.evaluate((app) => { const gl = window[app].view.renderer.getContext(), e = gl.getExtension('WEBGL_debug_renderer_info'); return e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); }, app);
  console.log(`gpu (${app}): ${r}`);
  check(!/swiftshader|llvmpipe|software/i.test(r), `${app}: a real GPU, not software rendering (${r})`);
  return r;
}
// share of pixels that differ by more than 12/255 in a channel; the difference mask is saved
function pixDiff(a, b, out) {
  const A = PNG.sync.read(a), B = PNG.sync.read(b), M = new PNG({ width: A.width, height: A.height });
  let n = 0;
  for (let i = 0; i < A.data.length; i += 4) {
    const d = Math.max(Math.abs(A.data[i] - B.data[i]), Math.abs(A.data[i + 1] - B.data[i + 1]), Math.abs(A.data[i + 2] - B.data[i + 2]));
    if (d > 12) { n++; M.data[i] = 255; M.data[i + 3] = 255; }
  }
  if (out) writeFileSync(out, PNG.sync.write(M));
  return n / (A.width * A.height);
}
// rAF intervals over ms → percentiles
const frameStats = (page, ms) => page.evaluate((ms) => new Promise((res) => {
  const a = []; let last = performance.now();
  const t0 = last, f = (now) => { a.push(now - last); last = now; if (now - t0 < ms) requestAnimationFrame(f); else { a.sort((p, q) => p - q); const q = (p) => a[Math.min(a.length - 1, Math.floor(a.length * p))]; res({ n: a.length, mean: (now - t0) / a.length, p50: q(0.5), p95: q(0.95), max: a[a.length - 1] }); } };
  requestAnimationFrame(f);
}), ms);
// Allowed misses, in steps only (both as before the toggle existed): its footprints are sampled at the corners and
// the centre, and a station between two track samples across a wall sits below the board. The smooth footprint is
// the exact lowest point, so smooth allows none.
const ALLOW = {}, ALLOW_STEPS = { 'building: no gap under its footprint': 0.002, 'station not below the ground': 0.02 };
// a check per invariant from the page's {name: {n, max, bad, tol}}
function checks(where, R, { allowBadFrac = {} } = {}) {
  for (const [k, w] of Object.entries(R)) {
    if (typeof w !== 'object' || w.n == null) continue;
    const frac = w.n ? w.bad / w.n : 0, allow = allowBadFrac[k] ?? 0;
    check(w.n > 0 && frac <= allow, `${where}: ${k} — ${w.n} checked, worst ${f2(w.max)} m, ${w.bad} over ${w.tol} m${allow ? ` (allowed ${(allow * 100).toFixed(1)} %)` : ''}`);
  }
}
// rays straight down: smooth ≥ 99.5 % within 5 cm; steps: whatever misses is a whole number of steps (wall slivers)
function rayChecks(where, rays, smooth) {
  const { n, hit, near, whole, other, worst } = rays;
  check(n >= 200 && hit === n, `${where}: ${n} rays down, ${hit} hit the drawn ground`);
  if (smooth) check(near >= 0.995 * hit, `${where}: smooth surfaceY = drawn ground: ${near} of ${hit} rays within 0.05 m (worst ${f2(worst)} m)`);
  else check(other === 0, `${where}: steps surfaceY = drawn ground: ${near} of ${hit} within 0.05 m, ${whole} off by whole steps, ${other} otherwise (worst ${f2(worst)} m)`);
}

// ================================================================ Kyoto
// every placed object against the active surface; rays on the drawn ground; the ground's own style flags
function kyNumeric() {
  const K = window.__kyoto, { THREE, world, labels } = K, T = world.terrain, S = (x, z) => T.surfaceY(x, z);
  const R = {}, note = (k, v, tol = 0.05) => { const w = (R[k] ||= { n: 0, max: 0, bad: 0, tol }); w.n++; if (Math.abs(v) > Math.abs(w.max)) w.max = v; if (Math.abs(v) > tol) w.bad++; };
  const hs = world.city.userData.heightScale;
  for (const mesh of world.city.userData.lodMeshes) {
    const A = mesh.instanceMatrix.array, items = mesh.userData.items, n = mesh.instanceMatrix.count, step = Math.max(1, Math.floor(n / 150));
    for (let i = 0; i < n; i += step) {
      const b = items[i], f = T.footprintY(b.x, b.z, b.w / 2, b.d / 2, b.a), py = A[i * 16 + 13];
      note('building base = footprintY − skirt − 0.4', py - (f.y - f.skirt - 0.4), 0.01);
      note('building height = h·scale + skirt + 0.4', A[i * 16 + 5] - (b.h * hs + f.skirt + 0.4), 0.01);
      // the lowest drawn ground under the footprint (17×17 points): the base must not stand above it
      const c = Math.cos(b.a), s = Math.sin(b.a);
      let lo = Infinity;
      for (let u = -8; u <= 8; u++) for (let v = -8; v <= 8; v++) { const du = (u / 16) * b.w, dv = (v / 16) * b.d; lo = Math.min(lo, S(b.x + du * c - dv * s, b.z + du * s + dv * c)); }
      note('building: no gap under its footprint', Math.max(0, py - lo), 0.05);
    }
  }
  const tr = world.trees;
  for (const c of tr.chunks) {
    const A = c.meshMid.instanceMatrix.array;
    for (let j = 0; j < c.ids.length; j += 5) {
      const i = c.ids[j], g = S(tr.data.x[i], tr.data.z[i]);
      note('tree base[]', tr.base[i] - g, 0.01);
      note('tree matrix', A[j * 16 + 13] - 0.92 * A[j * 16 + 5] - g, 0.01);
    }
  }
  const H = tr.hi.instanceMatrix.array;
  for (let k = 0; k < tr.hi.count; k++) note('near tree (hi) matrix', H[k * 16 + 13] - 0.92 * H[k * 16 + 5] - S(H[k * 16 + 12], H[k * 16 + 14]), 0.01);
  for (const it of labels.items) note('place label', it.pos.y - 4 - (it.p.lift || 0) - S(it.pos.x, it.pos.z), 0.01);
  for (const it of labels.streetItems) note('street label', it.pos.y - 2 - S(it.pos.x, it.pos.z), 0.01);
  const lg = K.lanterns.group, lan = lg.children.find((o) => o.isInstancedMesh), glow = lg.children.find((o) => o.isPoints);
  if (lan) {
    const A = lan.instanceMatrix.array, G = glow?.geometry.attributes.position.array;
    for (let i = 0; i < lan.count; i++) {
      note('lantern', A[i * 16 + 13] - 3.6 - S(A[i * 16 + 12], A[i * 16 + 14]), 0.01);
      if (G) note('lantern glow = lantern', G[i * 3 + 1] - A[i * 16 + 13], 0.01);
    }
  }
  for (const L of K.railway?.lines || []) {
    for (let i = 0; i < L.n; i += 3) note('rail ≥ ground + 0.4', Math.min(0, L.Y[i] - S(L.X[i], L.Z[i]) - 0.4), 0.01);
    for (const st of L.stations) note('station not below the ground', Math.min(0, st.y - S(st.x, st.z)), 0.05);
  }
  for (const g of K.railUI?.stationGroups || []) note('station label = station', g.pos.y - 6 - g.members[0].st.y, 0.01);
  const N = K.network;
  if (N) {
    for (const s of N.sites) note('mast site y', s.y - S(s.x, s.z), 0.01);
    if (N.visible && N.order) { const P = N.points.geometry.attributes.position; for (const s of N.order) note('mast marker (drawn)', P.getY(s._k) - 32 - S(s.x, s.z), 0.01); }
  }
  // the drawn ground: rays straight down
  const ray = new THREE.Raycaster(), down = new THREE.Vector3(0, -1, 0), o = new THREE.Vector3(), mp = world.meta.map;
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const rays = { n: 0, hit: 0, near: 0, whole: 0, other: 0, worst: 0 };
  for (let k = 0; k < 300; k++) {
    const x = mp.x0 + 50 + rnd() * (mp.x1 - mp.x0 - 100), z = mp.z0 + 50 + rnd() * (mp.z1 - mp.z0 - 100);
    rays.n++;
    ray.set(o.set(x, 5000, z), down);
    const hit = ray.intersectObjects(world.tmesh.children, false)[0];
    if (!hit) continue;
    rays.hit++;
    const d = S(x, z) - hit.point.y;
    if (Math.abs(d) > Math.abs(rays.worst)) rays.worst = d;
    if (Math.abs(d) <= 0.05) rays.near++;
    else if (Math.abs(d - Math.round(d / T.layerH) * T.layerH) <= 0.05) rays.whole++;
    else rays.other++;
  }
  const tiles = world.tmesh.children, mat = tiles[0]?.material;
  const ground = {
    smooth: T.smooth, style: K.terrainStyle, tiles: tiles.length, tris: tiles.reduce((a, m) => a + m.geometry.index.count / 3, 0),
    normals: tiles.filter((m) => m.geometry.attributes.normal).length, oneMaterial: tiles.every((m) => m.material === mat),
    uSmooth: mat?.userData.uniforms.uSmooth.value, flat: mat?.flatShading, sidesSmooth: world.sides.material.userData.uniforms.uSmooth.value,
    nanVerts: tiles.reduce((a, m) => { const P = m.geometry.attributes.position.array; let n = 0; for (let i = 1; i < P.length; i += 3) if (!Number.isFinite(P[i])) n++; return a + n; }, 0),
  };
  return { R, rays, ground };
}
// a hash of every placed y, per family and all together
function kyHash() {
  const K = window.__kyoto, { world, labels } = K, out = {};
  let all = 0;
  const fam = (name, fill) => { let h = 0; fill((v) => { h = (Math.imul(h, 31) + Math.round(v * 1000)) | 0; }); out[name] = h; all = (Math.imul(all, 31) + h) | 0; };
  fam('city', (add) => { for (const m of world.city.userData.lodMeshes) { const A = m.instanceMatrix.array; for (let i = 0; i < m.instanceMatrix.count; i++) { add(A[i * 16 + 13]); add(A[i * 16 + 5]); } } });
  fam('trees', (add) => { const tr = world.trees; for (let i = 0; i < tr.base.length; i++) add(tr.base[i]); for (const c of tr.chunks) { const A = c.meshMid.instanceMatrix.array; for (let j = 0; j < c.ids.length; j++) add(A[j * 16 + 13]); } });
  fam('labels', (add) => { for (const it of labels.items) add(it.pos.y); for (const it of labels.streetItems) add(it.pos.y); });
  fam('lanterns', (add) => { const lan = K.lanterns.group.children.find((o) => o.isInstancedMesh); if (lan) for (let i = 0; i < lan.count; i++) add(lan.instanceMatrix.array[i * 16 + 13]); });
  fam('rail', (add) => { for (const L of K.railway?.lines || []) { for (let i = 0; i < L.n; i++) add(L.Y[i]); for (const st of L.stations) add(st.y); } for (const g of K.railUI?.stationGroups || []) add(g.pos.y); });
  fam('masts', (add) => { for (const s of K.network?.sites || []) add(s.y); });
  const geo = (add, g) => { const P = g.attributes.position.array; for (let i = 1; i < P.length; i += 21) add(P[i]); };
  fam('heritage', (add) => world.temples.traverse((o) => o.geometry && geo(add, o.geometry)));
  fam('landmarks', (add) => world.landmarks.traverse((o) => o.geometry && geo(add, o.geometry)));
  fam('bridges', (add) => geo(add, world.bridges.geometry));
  fam('ground', (add) => { for (const m of world.tmesh.children) geo(add, m.geometry); });
  out.all = all;
  return out;
}
// triangles drawn by the main pass (plus the shadow pass when it is redrawn in that frame)
const kyTris = (page, withShadow) => page.evaluate((withShadow) => new Promise((res) => {
  const K = window.__kyoto, r = K.view.renderer, R = r.render;
  if (withShadow) K.view.invalidateShadows();
  r.render = function (s, c) {
    const sh = r.shadowMap.needsUpdate;
    R.call(this, s, c);
    if (s === K.view.scene) { r.render = R; res({ calls: r.info.render.calls, triangles: r.info.render.triangles, shadow: sh }); }
  };
}), withShadow);

async function kyoto() {
  stage = 'kyoto load';
  const page = await ctx.newPage();
  const logs = watch(page, 'kyoto');
  const t0 = Date.now();
  await page.goto(`${URL}/?play=kyoto&cam=${KYOTO_CAM}&q=high&ui=0&trains=0&light=day&terrain=steps&trace=1`, { timeout: 120000 });
  await page.waitForFunction(() => window.__kyoto?.ready, null, { timeout: 180000 });
  await page.waitForFunction(() => window.__kyoto.frames > 30, null, { timeout: 120000 });
  console.log(`kyoto ready in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  const K = (report.kyoto = { gpu: await gpu(page, '__kyoto'), states: [], toggles: [] });
  const shots = {}, hashes = [];

  // one state: screenshot, placement, hash, frame time and triangles
  const state = async (name) => {
    stage = `kyoto ${name}`;
    await page.waitForTimeout(800);
    shots[name] = await page.screenshot({ timeout: 120000, path: `${OUT}/kyoto-${name}.png` });
    const { R, rays, ground } = await page.evaluate(kyNumeric);
    const smooth = ground.smooth;
    check(ground.style === (smooth ? 'smooth' : 'steps') && ground.oneMaterial && ground.nanVerts === 0 &&
      (smooth ? ground.normals === ground.tiles && ground.uSmooth === 1 && ground.flat === false && ground.sidesSmooth === 1
        : ground.normals === 0 && ground.uSmooth === 0 && ground.flat === true && ground.sidesSmooth === 0),
    `kyoto ${name}: ground drawn as ${ground.style} (${ground.tiles} tiles, ${ground.tris} triangles, normals ${ground.normals}, uSmooth ${ground.uSmooth}, flatShading ${ground.flat}, sides uSmooth ${ground.sidesSmooth})`);
    checks(`kyoto ${name}`, R, { allowBadFrac: smooth ? ALLOW : ALLOW_STEPS });
    rayChecks(`kyoto ${name}`, rays, smooth);
    const h = await page.evaluate(kyHash);
    hashes.push([name, smooth, h]);
    const gpu0 = await page.evaluate(() => window.__kyoto.view.post.timer.samples);
    const ft = await frameStats(page, 3000);
    // (only when results came in during the window: ANGLE often reports the queries disjoint, and the timer then keeps
    // an old value, once from another state)
    const gpuMs = await page.evaluate((s0) => { const T = window.__kyoto.view.post.timer; return T.available && T.samples > s0 ? { total: T.total, ...T.ms } : null; }, gpu0);
    // main-thread ms per frame over the same 3 s (the app's trace): steadier than frame intervals on a shared GPU
    const main = await page.evaluate(() => { const now = performance.now(), a = (window.__kyoto.trace || []).filter((e) => e.t > now - 3000).map((e) => e.camera + e.trains + e.lod + e.labels + e.draw).sort((p, q) => p - q); return a.length ? { n: a.length, p50: a[a.length >> 1], p95: a[Math.floor(a.length * 0.95)] } : null; });
    ft.main = main;
    const tris = await kyTris(page, false), trisShadow = await kyTris(page, true);
    console.log(`  kyoto ${name}: ${ft.mean.toFixed(2)} ms/frame (p50 ${ft.p50.toFixed(1)}, p95 ${ft.p95.toFixed(1)}, max ${ft.max.toFixed(1)}; main thread p50 ${main?.p50.toFixed(1)} p95 ${main?.p95.toFixed(1)}), GPU ${gpuMs ? gpuMs.total.toFixed(2) : '-'} ms; main pass ${tris.triangles} triangles in ${tris.calls} calls, with the shadow redraw ${trisShadow.triangles}`);
    K.states.push({ name, ground, R, rays, hash: h, frame: ft, gpu: gpuMs, tris, trisShadow });
    await page.waitForTimeout(400);
  };
  // the switch: its own time (the log), the page's wait for it, the frame that carries it and the longest after it
  const toggle = async (style, label) => {
    stage = `kyoto → ${style} (${label})`;
    const n0 = logs.length;
    const r = await page.evaluate(async (s) => {
      const K = window.__kyoto, iv = [];
      let on = true, last = performance.now(), minTiles = Infinity;
      const rec = (now) => { iv.push([now, now - last]); last = now; minTiles = Math.min(minTiles, K.world.tmesh.children.length); if (on) requestAnimationFrame(rec); };
      requestAnimationFrame(rec);
      // bytes the switch sends to the GPU: new buffers (bufferData) and rewrites (bufferSubData: the instance matrices)
      const gl = K.view.renderer.getContext(), BD = gl.bufferData, BS = gl.bufferSubData, n = (d) => (typeof d === 'number' ? d : d?.byteLength || 0);
      let upNew = 0, upSub = 0;
      gl.bufferData = function (t, d, ...a) { upNew += n(d); return BD.call(this, t, d, ...a); };
      gl.bufferSubData = function (t, o, d, ...a) { upSub += n(d); return BS.call(this, t, o, d, ...a); };
      const t0 = performance.now(), ok = await K.setTerrainStyle(s), t1 = performance.now();
      // until 2 s of frames after the first one that follows the switch (a slow first frame is waited out)
      await new Promise((r) => { const w = () => { const a = iv.filter(([t]) => t > t1); if ((a.length && performance.now() - a[0][0] > 2000) || performance.now() - t1 > 30000) r(); else setTimeout(w, 100); }; w(); });
      on = false;
      delete gl.bufferData; delete gl.bufferSubData;
      const after = iv.filter(([t]) => t > t1).map((a) => a[1]);
      // the app's own per-frame trace (?trace=1; t = the frame's start): the frame that runs the switch draws the new
      // ground in the same frame (its draw uploads a style's buffers the first time it is shown, and the rewritten
      // instance matrices), then the frames after it
      const d = (e) => e && +(e.camera + e.trains + e.lod + e.labels + e.draw).toFixed(1);
      const heavy = (K.trace || []).filter((e) => e.t >= t0 && e.t <= t1 + 50).sort((p, q) => q.draw - p.draw)[0];
      const later = (K.trace || []).filter((e) => heavy && e.t > heavy.t);
      return { ok, style: K.terrainStyle, wall: t1 - t0, longestInterval: Math.max(0, ...iv.filter(([t]) => t > t0).map((a) => a[1])), framesAfter: after.length, minTiles,
        firstDraw: heavy && +heavy.draw.toFixed(1), maxMainAfter: Math.max(0, ...later.map(d)), uploadNewMB: upNew / 1e6, uploadSubMB: upSub / 1e6 };
    }, style);
    const log = logs.slice(n0).join(' '), sync = +(/(\d+) ms/.exec(log)?.[1] ?? NaN);
    r.sync = sync;
    r.freeze = sync + (r.firstDraw || 0);
    console.log(`  kyoto → ${style} (${label}): the switch ${sync} ms + its frame's draw (uploads) ${r.firstDraw} ms = ${r.freeze} ms frozen; longest frame interval ${r.longestInterval.toFixed(0)} ms; the longest frame after it ${r.maxMainAfter} ms (main thread); GPU uploads ${r.uploadNewMB.toFixed(1)} MB new buffers + ${r.uploadSubMB.toFixed(1)} MB rewritten`);
    check(r.ok === true && r.style === style, `kyoto → ${style} (${label}): the switch ran and the page reports ${r.style}`);
    check(r.minTiles > 0, `kyoto → ${style} (${label}): ground drawn in every frame of the switch (fewest tiles ${r.minTiles})`);
    // a style shown before keeps its ground, heritage, landmarks and bridges on the GPU: nothing large is sent again
    if (built.has(style)) check(r.uploadNewMB < 8, `kyoto → ${style} (${label}): its buffers were kept, ${r.uploadNewMB.toFixed(1)} MB of new buffers sent (< 8)`);
    built.add(style);
    K.toggles.push({ to: style, label, ...r });
  };
  const built = new Set(['steps']); // (the page loads in steps)
  // the address follows the style, a held G (auto-repeat) does not switch, the About text describes the drawn ground
  const ui = async (name) => {
    stage = `kyoto ${name} ui`;
    const r = await page.evaluate(async () => {
      const K = window.__kyoto, style = K.terrainStyle, url = new URLSearchParams(location.search).get('terrain');
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', repeat: true, bubbles: true }));
      const pref = JSON.parse(localStorage.getItem('kyoto.terrain'));
      await new Promise((r) => setTimeout(r, 600));
      document.querySelector('#about-btn').click();
      const about = document.querySelector('#about'), head = about.querySelector('#ab-terrain')?.textContent, intro = about.querySelector('.ri-body p')?.textContent;
      about.querySelector('.ri-x').click();
      return { style, url, pref, after: K.terrainStyle, head, intro, closed: about.hidden };
    });
    const sm = r.style === 'smooth';
    check(r.url === r.style, `kyoto ${name}: ?terrain= follows the style (${r.url})`);
    check(r.pref === r.style && r.after === r.style, `kyoto ${name}: a held G (auto-repeat) does not switch (pref ${r.pref}, style ${r.after})`);
    check(r.head === (sm ? 'How the hills are drawn' : 'The steps on the hills are a drawing, not the data') && r.intro.includes(sm ? 'one continuous surface' : '10 m contour boards') && r.closed,
      `kyoto ${name}: About describes the ${r.style} ground ("${r.head}")`);
  };

  await state('steps');
  await toggle('smooth', 'first');
  await state('smooth');
  await ui('smooth');
  await toggle('steps', 'first');
  await state('steps2');
  await ui('steps2');
  await toggle('smooth', 'second');
  await state('smooth2');
  // the smooth ground in low light: shading and shadow artefacts
  for (const light of ['golden', 'night']) {
    stage = `kyoto smooth ${light}`;
    await page.evaluate((l) => { window.__kyoto.setLight(l, { animate: false }); window.__kyoto.view.invalidateShadows(); }, light);
    await page.waitForTimeout(2500);
    await page.screenshot({ timeout: 120000, path: `${OUT}/kyoto-smooth-${light}.png` });
  }
  await page.evaluate(() => { window.__kyoto.setLight('day', { animate: false }); window.__kyoto.view.invalidateShadows(); });
  await page.waitForTimeout(1500);
  await toggle('steps', 'second');
  await state('steps3');

  // (a) pixels; (c) the round trip
  const dSS = pixDiff(shots.steps, shots.smooth, `${OUT}/kyoto-diff-steps-smooth.png`), dRT = pixDiff(shots.steps, shots.steps2, `${OUT}/kyoto-diff-steps-steps2.png`);
  const dRT2 = pixDiff(shots.steps, shots.steps3), dSm = pixDiff(shots.smooth, shots.smooth2);
  Object.assign(K, { pixels: { stepsVsSmooth: dSS, stepsVsSteps2: dRT, stepsVsSteps3: dRT2, smoothVsSmooth2: dSm } });
  check(dSS > 0.02, `kyoto: steps and smooth differ (${(dSS * 100).toFixed(1)} % of pixels)`);
  check(dRT < 0.005 && dRT2 < 0.005, `kyoto: steps after the round trip as before (${(dRT * 100).toFixed(3)} % and ${(dRT2 * 100).toFixed(3)} % of pixels differ)`);
  check(dSm < 0.005, `kyoto: smooth the second time as the first (${(dSm * 100).toFixed(3)} % of pixels differ)`);
  const H = Object.fromEntries(hashes.map(([n, , h]) => [n, h]));
  const same = (a, b) => Object.keys(a).filter((k) => a[k] !== b[k]);
  check(!same(H.steps, H.steps2).length && !same(H.steps, H.steps3).length, `kyoto: every placed y back after steps → smooth → steps (differs: ${[...same(H.steps, H.steps2), ...same(H.steps, H.steps3)].join(', ') || 'none'})`);
  check(!same(H.smooth, H.smooth2).length, `kyoto: smooth the same both times (differs: ${same(H.smooth, H.smooth2).join(', ') || 'none'})`);
  const moved = Object.keys(H.steps).filter((k) => H.steps[k] !== H.smooth[k]);
  check(H.steps.all !== H.smooth.all, `kyoto: smooth places differently from steps (moved: ${moved.join(', ')})`);
  for (const k of ['city', 'trees', 'labels', 'lanterns', 'rail', 'heritage', 'landmarks', 'ground']) check(moved.includes(k), `kyoto: ${k} follow the smooth ground`);
  // (e) frame time and triangles, steps against smooth (same view)
  const st = K.states, [s1, sm1] = [st.find((s) => s.name === 'steps'), st.find((s) => s.name === 'smooth')];
  console.log(`  kyoto frame: steps ${s1.frame.mean.toFixed(2)} ms, smooth ${sm1.frame.mean.toFixed(2)} ms; terrain triangles ${s1.ground.tris} → ${sm1.ground.tris}; main pass ${s1.tris.triangles} → ${sm1.tris.triangles}`);
  check(sm1.ground.tris < s1.ground.tris, `kyoto: smooth draws fewer terrain triangles (${sm1.ground.tris} against ${s1.ground.tris})`);

  // the network on: masts drawn on the ground in both styles
  stage = 'kyoto network';
  const hasNet = await page.evaluate(() => !!window.__kyoto.network);
  if (hasNet) {
    await page.evaluate(() => window.__kyoto.netUI.setNetwork(true));
    await page.waitForTimeout(1500);
    const masts = async (name) => {
      const { R } = await page.evaluate(kyNumeric);
      const pick = Object.fromEntries(Object.entries(R).filter(([k]) => /mast/.test(k)));
      check(!!pick['mast marker (drawn)'], `kyoto network ${name}: the masts are drawn`);
      checks(`kyoto network ${name}`, pick);
      K.network = { ...(K.network || {}), [name]: pick };
    };
    await masts('steps');
    await toggle('smooth', 'network on');
    await masts('smooth');
    await toggle('steps', 'network on');
    await masts('steps again');
  }
  await page.close();
}

// ================================================================ the atlas
// every shown tile: its style, placement on its own terrain, rays on its ground; a hash per tile
function jpNumeric() {
  const J = window.__japan, W = J.world, THREE = J.THREE;
  const R = {}, note = (k, v, tol = 0.05) => { const w = (R[k] ||= { n: 0, max: 0, bad: 0, tol }); w.n++; if (Math.abs(v) > Math.abs(w.max)) w.max = v; if (Math.abs(v) > tol) w.bad++; };
  const m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3(), e = new THREE.Euler();
  const ray = new THREE.Raycaster(), down = new THREE.Vector3(0, -1, 0), o = new THREE.Vector3();
  let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const info = { smooth: W.smooth, shown: W.shown.size, levels: {}, styleMismatch: 0, dropped: 0, k: W.stats.k, terrainTris: W.stats.terrainTris, all: W.stats.all };
  const rays = { z14: { n: 0, hit: 0, near: 0, whole: 0, other: 0, worst: 0 }, coarser: { n: 0, hit: 0, near: 0, whole: 0, other: 0, worst: 0 } };
  const hashes = {}, per = Math.max(4, Math.ceil(400 / Math.max(1, W.shown.size)));
  for (const t of W.shown) {
    const ob = t.obj, T = ob.terrain, g = ob.group, S = (x, z) => T.surfaceY(x, z);
    info.levels[t.z] = (info.levels[t.z] || 0) + 1;
    if (ob.smooth !== W.smooth || T.smooth !== W.smooth) info.styleMismatch++;
    let h = 0; const add = (v) => { h = (Math.imul(h, 31) + Math.round(v * 1000)) | 0; };
    for (const mesh of ob.lodMeshes) {
      const A = mesh.instanceMatrix.array;
      if (!A) { info.dropped++; continue; }
      const n = mesh.instanceMatrix.count, step = Math.max(1, Math.floor(n / 25));
      for (let i = 0; i < n; i++) { add(A[i * 16 + 13]); add(A[i * 16 + 5]); }
      for (let i = 0; i < n; i += step) {
        m.fromArray(A, i * 16).decompose(p, q, s); e.setFromQuaternion(q, 'YXZ');
        const a = -e.y, f = T.footprintY(p.x, p.z, s.x / 2, s.z / 2, a);
        note('building base = footprintY − skirt − 0.4', p.y - (f.y - f.skirt - 0.4), 0.01);
        const c = Math.cos(a), sn = Math.sin(a);
        let lo = Infinity;
        for (let u = -8; u <= 8; u++) for (let v = -8; v <= 8; v++) { const du = (u / 16) * s.x, dv = (v / 16) * s.z; lo = Math.min(lo, S(p.x + du * c - dv * sn, p.z + du * sn + dv * c)); }
        note('building: no gap under its footprint', Math.max(0, p.y - lo), 0.05);
      }
    }
    if (ob.trees) {
      const A = ob.trees.mid.instanceMatrix.array;
      if (!A) info.dropped++;
      else for (let i = 0; i < ob.trees.n; i++) { add(A[i * 16 + 13]); if (i % 7 === 0) note('tree', A[i * 16 + 13] - 0.92 * A[i * 16 + 5] - S(A[i * 16 + 12], A[i * 16 + 14]), 0.01); }
    }
    for (const l of ob.labels) { add(l[8]); note('label', l[8] - S(l[1], l[2]), 0.01); }
    const P = ob.ground.geometry.attributes.position.array;
    if (!P) { info.dropped++; continue; }
    for (let i = 1; i < P.length; i += 51) add(P[i]);
    hashes[t.key] = h;
    const r = t.z === 14 ? rays.z14 : rays.coarser;
    for (let k = 0; k < per; k++) {
      const lx = rnd() * ob.m, lz = rnd() * ob.m;
      r.n++;
      ray.set(o.set(g.position.x + lx * g.scale.x, 20000, g.position.z + lz * g.scale.z), down);
      const hit = ray.intersectObject(ob.ground, false)[0];
      if (!hit) continue;
      r.hit++;
      const d = S(lx, lz) - hit.point.y;
      if (Math.abs(d) > Math.abs(r.worst)) r.worst = d;
      if (Math.abs(d) <= 0.05) r.near++;
      else if (Math.abs(d - Math.round(d / T.layerH) * T.layerH) <= 0.05) r.whole++;
      else r.other++;
    }
  }
  return { R, rays, info, hashes };
}

async function japan(name, at, { cracks = [], network = false } = {}) {
  stage = `japan ${name} load`;
  const page = await ctx.newPage();
  watch(page, `japan ${name}`);
  const ev = (fn, a) => page.evaluate(fn, a);
  const quiet = () => page.waitForFunction(() => { const s = window.__japan.world.stats; const now = performance.now(); if (s.loading || !s.tiles) { window.__quiet = now; return false; } return now - (window.__quiet || 0) > 1200; }, null, { timeout: 240000, polling: 200 });
  const t0 = Date.now();
  await page.goto(`${URL}/?play=japan&at=${at.join(',')}&theme=day&terrain=steps`, { timeout: 120000 });
  await page.waitForFunction(() => window.__japan?.world && window.__japan.setTerrainStyle, null, { timeout: 120000 });
  await ev(() => window.__japan.view.setQuality('high'));
  await quiet();
  console.log(`japan ${name} streamed in ${((Date.now() - t0) / 1000).toFixed(1)} s, arrays kept: ${await ev(() => window.__keepArrays)}`);
  const J = (report[`japan-${name}`] = { gpu: await gpu(page, '__japan'), states: [], toggles: [], cracks: [] });
  const hide = (on) => ev((on) => { for (const s of ['.jp-col', '.jp-br', '.jp-labels']) { const el = document.querySelector(`#japan ${s}`); if (el) el.style.visibility = on ? 'hidden' : ''; } }, on);
  await hide(true);

  // (d) magenta background, no sea, fog held off, no AO or vignette: background below each column's horizon is a hole
  const crack = async (label, { control = false } = {}) => {
    await ev(() => {
      const J = window.__japan, sc = J.view.scene, P = J.view.post, F = sc.fog;
      window.__crackSaved = { bg: sc.background, sea: J.world.sea.visible, ao: P.aoOn, vig: P.outMat.uniforms.uVignette.value };
      sc.background = new J.THREE.Color(1, 0, 1);
      for (const k of ['near', 'far']) Object.defineProperty(F, k, { configurable: true, get: () => (k === 'near' ? 1e8 : 2e8), set() {} }); // (view.update sets them every frame)
      J.world.sea.visible = false; P.setAO(false); P.outMat.uniforms.uVignette.value = 0;
    });
    let hidden = null;
    if (control) {
      // the shown tile nearest the middle of the screen, hidden
      hidden = await ev(() => {
        const J = window.__japan, W = J.world, v = new J.THREE.Vector3();
        let best = null, bd = Infinity;
        for (const t of W.shown) { if (t.z < 12) continue; const g = t.obj.group; v.set(g.position.x + (t.obj.m / 2) * g.scale.x, 0, g.position.z + (t.obj.m / 2) * g.scale.z).project(J.view.camera); const d = Math.hypot(v.x, v.y); if (v.z < 1 && d < bd) { bd = d; best = t; } }
        if (!best) return null;
        best.obj.group.visible = false; window.__hiddenTile = best;
        return `${best.z}/${best.x}/${best.y}`;
      });
    }
    await page.waitForTimeout(600);
    const file = `${OUT}/japan-${name}-crack-${label}`;
    const png = PNG.sync.read(await page.screenshot({ timeout: 120000, path: `${file}.png` })), { width: W, height: H, data: D } = png;
    const isBg = (i) => D[i] > 180 && D[i + 2] > 180 && D[i + 1] < 90;
    // the sky above the skyline: pixels mostly background too (an antialiased edge, e.g. a board's wall leaning
    // with the perspective over a pixel of real sky beside the board under it, is not ground with a hole below it)
    const mostlyBg = (i) => D[i] > 180 && D[i + 2] > 180 && D[i + 1] < 127;
    let holes = 0, sky = 0;
    const mask = new PNG({ width: W, height: H });
    for (let x = 0; x < W; x++) {
      let y = 0;
      while (y < H && mostlyBg((y * W + x) * 4)) { y++; sky++; }
      for (y += 2; y < H; y++) { const i = (y * W + x) * 4; if (isBg(i)) { holes++; mask.data[i] = 255; mask.data[i + 3] = 255; } }
    }
    writeFileSync(`${file}-mask.png`, PNG.sync.write(mask));
    await ev(() => {
      const J = window.__japan, sc = J.view.scene, P = J.view.post, s = window.__crackSaved, F = sc.fog;
      for (const k of ['near', 'far']) { delete F[k]; F[k] = k === 'near' ? 1 : 2; } // (the next update puts them back)
      sc.background = s.bg; J.world.sea.visible = s.sea; P.setAO(s.ao); P.outMat.uniforms.uVignette.value = s.vig;
      if (window.__hiddenTile) { window.__hiddenTile.obj.group.visible = true; window.__hiddenTile = null; }
    });
    const levels = await ev(() => { const o = {}; for (const t of window.__japan.world.shown) o[t.z] = (o[t.z] || 0) + 1; return o; });
    J.cracks.push({ label, holes, sky, hidden, levels });
    if (control) check(holes > 1000, `japan ${name} crack detector, negative control: tile ${hidden} hidden → ${holes} hole pixels`);
    else check(holes === 0, `japan ${name} cracks ${label}: ${holes} hole pixels (${sky} sky pixels; levels ${JSON.stringify(levels)})`);
    await page.waitForTimeout(300);
  };
  const fly = async ([lat, lon, distance, azimuth, polar]) => {
    await ev(({ lat, lon, distance, azimuth, polar }) => { const J = window.__japan, p = J.world.toWorld(lon, lat); p.y = J.view.controls.target.y; J.view.flyTo(p, { distance, polar, azimuth, duration: 0.01 }); }, { lat, lon, distance, azimuth, polar });
    await page.waitForFunction(() => !window.__japan.view.anim, null, { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(500);
    await quiet();
  };
  const shots = {}, hashes = {};
  const state = async (label) => {
    stage = `japan ${name} ${label}`;
    await page.waitForTimeout(600);
    shots[label] = await page.screenshot({ timeout: 120000, path: `${OUT}/japan-${name}-${label}.png` });
    const { R, rays, info, hashes: h } = await ev(jpNumeric);
    hashes[label] = h;
    const smooth = info.smooth;
    check(info.styleMismatch === 0 && info.dropped === 0, `japan ${name} ${label}: all ${info.shown} shown tiles drawn ${smooth ? 'smooth' : 'steps'} (${info.styleMismatch} not; arrays dropped ${info.dropped}; levels ${JSON.stringify(info.levels)}, k ${info.k?.toFixed(3)}, terrain ${info.terrainTris} triangles)`);
    checks(`japan ${name} ${label}`, R, { allowBadFrac: smooth ? ALLOW : ALLOW_STEPS });
    rayChecks(`japan ${name} ${label} (all shown tiles)`, { n: rays.z14.n + rays.coarser.n, hit: rays.z14.hit + rays.coarser.hit, near: rays.z14.near + rays.coarser.near, whole: rays.z14.whole + rays.coarser.whole, other: rays.z14.other + rays.coarser.other, worst: Math.abs(rays.z14.worst) > Math.abs(rays.coarser.worst) ? rays.z14.worst : rays.coarser.worst }, smooth);
    if (rays.z14.n) console.log(`  japan ${name} ${label} z14 rays: ${rays.z14.near} of ${rays.z14.hit} within 0.05 m, ${rays.z14.whole} whole steps, ${rays.z14.other} other (worst ${f2(rays.z14.worst)})`);
    const ft = await frameStats(page, 2500);
    console.log(`  japan ${name} ${label}: ${ft.mean.toFixed(2)} ms/frame (p50 ${ft.p50.toFixed(1)}, p95 ${ft.p95.toFixed(1)}, max ${ft.max.toFixed(1)})`);
    J.states.push({ label, info, R, rays, frame: ft });
  };
  // the switch: every shown tile drawn every frame (and the area they cover constant) until all are in the new style
  const toggle = async (style, label) => {
    stage = `japan ${name} → ${style} (${label})`;
    const t0 = Date.now();
    await ev((s) => {
      const J = window.__japan, W = J.world;
      const mon = (J.__mon = { frames: 0, missing: 0, aMin: Infinity, aMax: 0, mixed: 0, ft: [], on: true });
      let last = performance.now();
      const f = (now) => {
        if (!mon.on) return;
        mon.ft.push(now - last); last = now; mon.frames++;
        let a = 0, miss = 0, sm = 0;
        for (const t of W.shown) { if (!(t.obj && t.obj.group.visible && t.obj.group.parent === W.root && t.obj.ground.parent === t.obj.group)) miss++; else a += 4 ** (14 - t.z); if (t.obj?.smooth) sm++; }
        if (miss) mon.missing++;
        mon.aMin = Math.min(mon.aMin, a); mon.aMax = Math.max(mon.aMax, a);
        if (sm && sm < W.shown.size) mon.mixed++;
        requestAnimationFrame(f);
      };
      requestAnimationFrame(f);
      J.setTerrainStyle(s);
    }, style);
    await page.waitForFunction((s) => { const W = window.__japan.world; return [...W.shown].every((t) => t.obj.smooth === (s === 'smooth')); }, style, { timeout: 240000, polling: 100 });
    const all = Date.now() - t0;
    await quiet();
    const settled = Date.now() - t0;
    const mon = await ev(() => { const m = window.__japan.__mon; m.on = false; const a = m.ft.slice(1).sort((p, q) => p - q); return { frames: m.frames, missing: m.missing, aMin: m.aMin, aMax: m.aMax, mixed: m.mixed, p50: a[Math.floor(a.length / 2)], max: a[a.length - 1] }; });
    console.log(`  japan ${name} → ${style} (${label}): every shown tile ${style} after ${(all / 1000).toFixed(1)} s, quiet after ${(settled / 1000).toFixed(1)} s; ${mon.frames} frames, ${mon.mixed} mixed, longest ${mon.max?.toFixed(0)} ms, covered ${mon.aMin}..${mon.aMax}`);
    check(mon.missing === 0, `japan ${name} → ${style} (${label}): ground drawn in every frame (${mon.missing} of ${mon.frames} frames with a shown tile missing)`);
    check(mon.aMin === mon.aMax, `japan ${name} → ${style} (${label}): area covered constant during the switch (${mon.aMin}..${mon.aMax} z14 cells)`);
    check(await ev((s) => window.__japan.terrainStyle === s, style), `japan ${name} → ${style}: terrainStyle reports ${style}`);
    J.toggles.push({ to: style, label, allMs: all, quietMs: settled, ...mon });
  };
  // masts of the network layer against the drawn ground (scripts/japan/ui-check.mjs)
  const masts = async (label) => {
    const r = await ev(() => {
      const J = window.__japan, L = J.network.layer, a = L.area, N = L.network, W = J.world;
      const t = J.view.controls.target, [tx, tz] = a.sceneToLocal(t.x, t.z);
      const near = N.sites.slice().sort((p, q) => Math.hypot(p.x - tx, p.z - tz) - Math.hypot(q.x - tx, q.z - tz)).slice(0, 40);
      let dy = 0, n = 0;
      for (const s of near) { const [sx, sz] = a.localToScene(s.x, s.z), g = W.groundY(sx, sz); if (g !== null) { n++; if (Math.abs(g - s.y) > Math.abs(dy)) dy = s.y - g; } }
      return { n, dy };
    });
    check(r.n > 10 && Math.abs(r.dy) < 0.05, `japan ${name} ${label}: masts on the drawn ground (${r.n} near the view, worst ${f2(r.dy)} m)`);
    J.masts = { ...(J.masts || {}), [label]: r };
  };

  await state('steps');
  await crack('steps');
  await toggle('smooth', 'first');
  await state('smooth');
  await crack('smooth');
  await crack('smooth-control', { control: true });
  await toggle('steps', 'first');
  await state('steps2');
  // more views for cracks: steps, then smooth (a second switch)
  for (const [i, v] of cracks.entries()) { await fly(v); await crack(`view${i + 1}-steps`); }
  if (cracks.length) {
    await toggle('smooth', 'second');
    for (const [i, v] of cracks.entries()) { await fly(v); await crack(`view${i + 1}-smooth`); }
    await toggle('steps', 'second');
  }
  // (a) pixels (the level mix can change with the triangle budget: compare with the levels in the report)
  const dSS = pixDiff(shots.steps, shots.smooth, `${OUT}/japan-${name}-diff-steps-smooth.png`), dRT = pixDiff(shots.steps, shots.steps2, `${OUT}/japan-${name}-diff-steps-steps2.png`);
  J.pixels = { stepsVsSmooth: dSS, stepsVsSteps2: dRT };
  check(dSS > 0.02, `japan ${name}: steps and smooth differ (${(dSS * 100).toFixed(1)} % of pixels)`);
  // (the triangle budget can settle on another level mix after the smooth style's lighter tiles: then the pixels
  // cannot match and the per-tile hash below is the check)
  const lv0 = JSON.stringify(J.states[0].info.levels), lv2 = JSON.stringify(J.states[2].info.levels);
  if (lv0 === lv2) check(dRT < 0.01, `japan ${name}: steps after the round trip as before (${(dRT * 100).toFixed(3)} % of pixels differ)`);
  else console.log(`NOTE  japan ${name}: level mix changed over the round trip (k ${J.states[0].info.k?.toFixed(3)} → ${J.states[2].info.k?.toFixed(3)}, levels ${lv0} → ${lv2}, terrain ${J.states[0].info.terrainTris} → ${J.states[2].info.terrainTris} triangles): ${(dRT * 100).toFixed(1)} % of pixels differ, not compared`);
  // (c) per tile: the tiles shown in both states
  const cmp = (a, b) => { let same = 0, diff = 0; for (const k in a) if (k in b) (a[k] === b[k] ? same++ : diff++); return { same, diff }; };
  const rt = cmp(hashes.steps, hashes.steps2), sm = cmp(hashes.steps, hashes.smooth);
  J.hashes = { roundTrip: rt, stepsVsSmooth: sm };
  check(rt.same > 0 && rt.diff === 0, `japan ${name}: every placed y back after the round trip (${rt.same} tiles shown in both: ${rt.diff} differ)`);
  check(sm.diff > 0, `japan ${name}: smooth places differently (${sm.diff} of ${sm.same + sm.diff} tiles differ)`);

  if (network) {
    stage = `japan ${name} network`;
    await page.waitForFunction(() => window.__japan?.net, null, { timeout: 120000 });
    await page.keyboard.press('c');
    await page.waitForFunction(() => window.__japan.area?.cov && window.__japan.net.visible, null, { timeout: 120000 });
    await quiet(); await page.waitForTimeout(2500);
    await masts('network steps');
    await toggle('smooth', 'network on');
    await page.waitForTimeout(2500);
    await masts('network smooth');
    await page.screenshot({ timeout: 120000, path: `${OUT}/japan-${name}-network-smooth.png` });
    await toggle('steps', 'network on');
    await page.waitForTimeout(2500);
    await masts('network steps again');
  }
  await page.close();
}

try {
  if (ONLY.includes('kyoto')) await kyoto();
  if (ONLY.includes('japan')) {
    await japan('fuji', FUJI, { cracks: FUJI_CRACKS });
    await japan('higashiyama', HIGASHIYAMA, { cracks: [[35.003, 135.768, 5200, -0.55, 0.98]], network: true });
  }
} catch (e) {
  check(false, `the run stopped at "${stage}": ${String(e.stack || e).split('\n').slice(0, 3).join(' ')}`);
}
stage = 'end';
// (f)
const errs = [...new Set(errors)];
check(errs.length === 0, `no console errors or warnings (${errs.length})`);
for (const e of errs.slice(0, 20)) console.log(`  ${e}`);
report.fails = fails; report.errors = errs;
writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 1));
console.log(`\n${fails.length ? `${fails.length} FAILED` : 'all passed'}; screenshots and report.json in ${OUT}`);
await browser.close();
process.exit(fails.length ? 1 : 0);
