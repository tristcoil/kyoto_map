// Clicks through the Japan mode's mobile network and radio simulation (src/japan/network.js on src/net/panel.js) at
// a few places, on the real GPU, and checks what the Kyoto model's scripts/ui-check.mjs checks there, plus what is
// new in a streamed, floating-origin world:
//   - the layer opens with C; its masts are drawn and stand on the drawn ground (the markers' matrix and heights
//     against world.groundY and the area's frame)
//   - a site is selected by a click on its mast, simulated alone; a click on the ground probes the result (the
//     path drawer); the operator's whole area is simulated; the map modes switch; the explainer opens (Escape order)
//   - the area's outline: drawn (a 2 px line on a light edge, constant on screen), on the drawn ground, all of it on
//     screen after "Show the whole area"; the side card says the margin's masts count as interferers
//   - the view moved > 10 km away: with a result on the map the side card offers to move the area (nothing moves
//     by itself); without one, the area follows the view once the camera rests, and builds its rasters only once
//     the view has rested a few seconds more (nothing is built while roaming)
//   - licences: docomo's 1.7 GHz only inside the 東名阪区域 (Kyoto and Tokyo: offered; Matsumoto: not), au, SoftBank
//     and Rakuten everywhere; and without a run, the panel's band chips per operator at Sapporo (43.06, 141.35: not
//     offered to docomo), Nagoya and Osaka (offered); Sapporo again on a phone (390 × 844): the same, and the credits
//     line (OpenCelliD's credit in it) below the bottom sheet, not covered
//   - a forced rebase of the floating origin keeps the drape, the markers and the probes where they were
//   - frame times: the layer off, the layer on while its rasters build and upload, during a site run and an area run
//   - nothing logs an error
//
//   node scripts/japan/ui-check.mjs [outDir] [places]
//     places: kyoto,tokyo,matsumoto (default) or lat,lon pairs separated by ';' (then the licence check at Sapporo,
//     Nagoya and Osaka is left out unless LICENCE=1)
//   URL=http://127.0.0.1:5181 (the dev server; the Japan data folder must be built, with out/cells/)
import { mkdirSync } from 'node:fs';
import { launch } from '../shot.mjs';

const URL = process.env.URL ?? 'http://127.0.0.1:5173';
const OUT = process.argv[2] ?? 'shots/japan-ui';
const PLACES = { kyoto: [35.0116, 135.7681], tokyo: [35.681, 139.767], matsumoto: [36.238, 137.972] };
// docomo's 1.7 GHz (LTE Band 3) by place: licensed only in the 東名阪区域 (平成17年総務省告示第883号; src/japan/network.js)
const DOCOMO_B3 = { kyoto: true, tokyo: true, matsumoto: false };
const arg = process.argv[3] ?? 'kyoto,tokyo,matsumoto';
const places = arg.includes(';') || /^[\d.]+,[\d.]+$/.test(arg) ? arg.split(';').map((p) => [p.replace(',', '_'), p.split(',').map(Number)]) : arg.split(',').map((k) => [k, PLACES[k]]);
const W = +(process.env.W || 1600), H = +(process.env.H || 1000);
mkdirSync(OUT, { recursive: true });

const browser = await launch();
const errors = [], report = [];
const fmt = (f) => (f ? `p50 ${f.p50.toFixed(1)} p95 ${f.p95.toFixed(1)} max ${f.max.toFixed(1)} ms over ${f.n}` : 'n/a');

async function place(name, [lat, lon]) {
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  // the page keeps the code it loaded: the dev server's reload messages (another file saved meanwhile) are dropped
  await page.addInitScript(() => {
    const WS = window.WebSocket;
    window.WebSocket = class extends WS {
      addEventListener(type, fn, ...r) {
        if (type !== 'message') return super.addEventListener(type, fn, ...r);
        return super.addEventListener(type, (e) => { if (typeof e.data === 'string' && /"type":"(full-reload|update|prune)"/.test(e.data)) return; fn(e); }, ...r);
      }
    };
  });
  const err = (m) => errors.push(`${name}: ${m}`);
  page.on('pageerror', (e) => err(String(e.stack || e).slice(0, 600)));
  page.on('console', (m) => { if (m.type() === 'error') err(m.text().slice(0, 400)); });
  const check = (ok, what) => { if (!ok) err(`check failed: ${what}`); return ok; };
  const wait = (ms) => page.waitForTimeout(ms);
  const shot = (k) => page.screenshot({ path: `${OUT}/${name}-${k}.png` });
  const ev = (fn, a) => page.evaluate(fn, a);
  const until = (fn, a, timeout = 120000) => page.waitForFunction(fn, a, { timeout, polling: 250 });
  const settle = async (ms = 600) => { await until(() => window.__japan.world.stats.loading === 0, null, 90000).catch(() => {}); await wait(ms); };
  // frame times: a recorder of requestAnimationFrame intervals, read per phase
  const ftStart = () => ev(() => { const J = window.__japan; J.__ft = []; if (J.__ftOn) return; J.__ftOn = true; let last = performance.now(); const f = (now) => { J.__ft?.push(now - last); last = now; requestAnimationFrame(f); }; requestAnimationFrame(f); });
  const ftRead = () => ev(() => { const a = (window.__japan.__ft || []).slice(1).sort((p, q) => p - q); window.__japan.__ft = []; if (!a.length) return null; const q = (p) => a[Math.min(a.length - 1, Math.floor(a.length * p))]; return { n: a.length, p50: q(0.5), p95: q(0.95), max: a[a.length - 1] }; });
  const r = { name, place: [lat, lon] };

  await page.goto(`${URL}/?play=japan&at=${lat},${lon},5200,-0.55,0.98&theme=day`, { timeout: 120000 });
  await until(() => window.__japan?.net && window.__japan.world, null, 120000);
  await settle(1500);
  await ftStart(); await wait(2500);
  r.ftOff = await ftRead();

  // ---- the layer: C
  await page.keyboard.press('c');
  await until(() => window.__japan.area?.cov && window.__japan.net.visible, null, 60000);
  r.area = await ev(() => { const a = window.__japan.area; return { size: a.size, margin: a.margin, fitted: a.fitted, sites: a.cellsData.sites.length, centre: [a.lat, a.lon] }; });
  check(await page.isVisible('#network') && await page.isVisible('#network .nw-empty'), 'the panel opens on the masts, nothing computed');
  check(await ev(() => window.__japan.area.cov.state === 'idle'), 'no coverage until asked');
  await ftStart();
  await until(() => window.__japan.area.state === 'ready', null, 240000);
  r.ftBuild = await ftRead();
  r.build = await ev(() => { const s = window.__japan.area.stats; return { worker: s.ms.total, wall: s.ms.wall, main: s.ms.main, upload: s.ms.upload, tiles: s.tiles, demPng: s.demPng, demPackage: s.demPackage, peak: s.peak, buildings: s.buildings }; });
  await settle(800);
  await shot('a-open');
  // the outline: shown with the layer, on the drawn ground; the side card's line on the margin
  r.outline = await ev(() => {
    const J = window.__japan, L = J.network.layer, o = L.outline, u = o.userData, A = u.seg.array;
    let dy = 0;
    for (let i = 0; i < u.pts.length; i += 37) dy = Math.max(dy, Math.abs(A[i * 6 + 1] - L.terrain.surfaceY(u.pts[i][0], u.pts[i][1])));
    return { visible: o.visible, fat: !!u.line.isLineSegments2 && u.line.material.linewidth >= 2 && u.edge.material.linewidth > u.line.material.linewidth, points: u.pts.length, dy, card: document.querySelector('.jp-net-text').textContent };
  });
  check(r.outline.visible && r.outline.fat, 'the area outline is drawn (a line of constant width on a light edge)');
  check(r.outline.dy < 0.05, `the outline lies on the drawn ground (worst ${r.outline.dy.toFixed(3)} m)`);
  check(/count as interferers/.test(r.outline.card), 'the side card says the masts around the area count as interferers');
  // "Show the whole area": the whole outline on screen
  await page.click('.jp-net-whole');
  await until(() => !window.__japan.view.anim, null, 20000).catch(() => {});
  await settle(800);
  r.whole = await ev(() => {
    const J = window.__japan, L = J.network.layer, u = L.outline.userData, THREE = J.THREE, v = new THREE.Vector3(), M = L.outline.matrixWorld;
    let on = 0;
    for (let i = 0; i < u.pts.length; i++) { v.set(u.pts[i][0], u.seg.array[i * 6 + 1], u.pts[i][1]).applyMatrix4(M).project(J.view.camera); if (v.z < 1 && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1) on++; }
    return { on, of: u.pts.length, distance: Math.round(J.view.distance()) };
  });
  check(r.whole.on >= r.whole.of * 0.98, `"Show the whole area": the outline on screen (${r.whole.on} of ${r.whole.of} points, from ${r.whole.distance} m)`);
  await shot('a2-whole-area');
  // back to the view of the start
  await ev(([lat, lon]) => { const J = window.__japan, p = J.world.toWorld(lon, lat); p.y = J.view.controls.target.y; J.view.flyTo(p, { distance: 5200, polar: 0.98, azimuth: -0.55, duration: 0.01 }); }, [lat, lon]);
  await until(() => !window.__japan.view.anim, null, 20000).catch(() => {});
  await settle(800);
  // masts on the drawn ground: heights against world.groundY, the markers' matrix against the area's frame, and
  // some of them on screen
  r.masts = await ev(() => {
    const J = window.__japan, L = J.network.layer, a = L.area, N = L.network, W = J.world, cam = J.view.camera, THREE = J.THREE;
    const t = J.view.controls.target, [tx, tz] = a.sceneToLocal(t.x, t.z);
    const near = N.sites.slice().sort((p, q) => Math.hypot(p.x - tx, p.z - tz) - Math.hypot(q.x - tx, q.z - tz)).slice(0, 30);
    let dy = 0, dm = 0, onScreen = 0;
    const v = new THREE.Vector3();
    L.group.updateMatrixWorld(true);
    for (const s of near) {
      const [sx, sz] = a.localToScene(s.x, s.z), g = W.groundY(sx, sz);
      if (g !== null) dy = Math.max(dy, Math.abs(g - s.y));
      v.set(s.x, s.y, s.z).applyMatrix4(L.group.matrixWorld);
      dm = Math.max(dm, Math.hypot(v.x - sx, v.z - sz), Math.abs(v.y - s.y));
    }
    for (const s of N.order) { v.set(s.x, s.y + 32, s.z).applyMatrix4(L.group.matrixWorld).project(cam); if (v.z < 1 && Math.abs(v.x) < 1 && Math.abs(v.y) < 1) onScreen++; }
    return { dy, dm, onScreen, shown: N.order.length };
  });
  check(r.masts.dy < 0.05, `masts on the drawn ground (worst ${r.masts.dy.toFixed(3)} m)`);
  check(r.masts.dm < 0.05, `markers' matrix = the area's frame (worst ${r.masts.dm.toFixed(3)} m)`);
  check(r.masts.onScreen > 5, `masts on screen (${r.masts.onScreen})`);

  // ---- a site: a click on its mast
  const target = await ev(() => {
    const J = window.__japan, L = J.network.layer, a = L.area, t = J.view.controls.target, [tx, tz] = a.sceneToLocal(t.x, t.z), THREE = J.THREE;
    // a docomo site with three sectors or more near the view, its mast top on screen
    let best = null, bd = 1e18;
    for (const s of L.network.sites) { if (s.op !== 0 || s.nsec < 3) continue; const d = Math.hypot(s.x - tx, s.z - tz); if (d < bd) { bd = d; best = s; } }
    const v = new THREE.Vector3(best.x, best.y + 32, best.z).applyMatrix4(L.group.matrixWorld).project(J.view.camera);
    return { i: best.i, sx: (v.x * 0.5 + 0.5) * innerWidth, sy: (-v.y * 0.5 + 0.5) * innerHeight };
  });
  await page.mouse.move(target.sx, target.sy); await wait(300);
  check(await page.isVisible('#masttip'), 'mast tooltip');
  await page.mouse.click(target.sx, target.sy); await wait(600);
  r.site = await ev(() => window.__japan.net.sel.sites.map((s) => s.i));
  if (!check(r.site.length === 1, 'a click on a mast selects it')) await ev((i) => { const J = window.__japan; J.net.pickSite(J.net.network.sites[i]); }, target.i);
  check(await page.isVisible('#network .nw-site') && await page.isVisible('#sitetags .st-tag'), 'site card, tagged on the map');
  await shot('b-site');

  // ---- the site alone
  await ftStart();
  await page.click('#network .nw-run');
  await until(() => { const c = window.__japan.net.cov; return c.state === 'done' && !c.loading; }, null, 180000);
  r.ftSite = await ftRead();
  r.siteRun = await ev(() => { const c = window.__japan.net.cov; return { ms: c.ms, secs: c.secs.length, prep: c.prepMs }; });
  await wait(1200);
  await shot('c-site-cov');

  // ---- a spot: a click on the ground 150-500 m from the site, clear of every mast on screen (a click near a mast
  // selects it), on the computed part of the map (the ray marched over the boards)
  const spot = await ev(() => {
    const J = window.__japan, L = J.network.layer, a = L.area, s = J.net.sel.sites[0], THREE = J.THREE, c = J.net.cov;
    const v = new THREE.Vector3(), M = L.group.matrixWorld, W = innerWidth, H = innerHeight;
    const scr = (x, y, z) => { v.set(x, y, z).applyMatrix4(M).project(J.view.camera); return v.z < 1 ? [(v.x * 0.5 + 0.5) * W, (-v.y * 0.5 + 0.5) * H] : null; };
    const masts = L.network.order.map((m) => scr(m.x, m.y + 32, m.z)).filter(Boolean);
    for (const d of [250, 180, 350, 450, 150, 500]) for (let k = 0; k < 16; k++) {
      const ang = (k / 16) * 2 * Math.PI, x = s.x + d * Math.cos(ang), z = s.z + d * Math.sin(ang);
      const pr = c.probe(x, z);
      if (!pr || pr.rsrp < -140) continue;
      const p = scr(x, L.terrain.surfaceY(x, z), z);
      if (!p || p[0] < 420 || p[0] > W - 40 || p[1] < 80 || p[1] > H - 120) continue;
      if (masts.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 30)) continue;
      return { x, z, sx: p[0], sy: p[1] };
    }
    return null;
  });
  check(!!spot, 'a spot to click, clear of the masts');
  if (spot) { await page.mouse.move(spot.sx, spot.sy); await wait(100); await page.mouse.click(spot.sx, spot.sy); await wait(1200); }
  // the probed point under the click: its drawn ground-to-roof segment (buildings drawn 1.3× their true height; a
  // click on a roof probes that building) projected on the screen, against the click
  r.probe = spot && await ev((sp) => {
    const J = window.__japan, p = J.net.sim.probe, L = J.network.layer, S = J.net.cov.surface, THREE = J.THREE;
    if (!p) return null;
    const g = L.terrain.surfaceY(p.x, p.z), h = 1.3 * S.building(p.x, p.z), M = L.group.matrixWorld;
    const scr = (y) => { const v = new THREE.Vector3(p.x, y, p.z).applyMatrix4(M).project(J.view.camera); return [(v.x * 0.5 + 0.5) * innerWidth, (-v.y * 0.5 + 0.5) * innerHeight]; };
    const [a, b] = [scr(g), scr(g + h)], dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
    const u = l2 ? Math.max(0, Math.min(1, ((sp.sx - a[0]) * dx + (sp.sy - a[1]) * dy) / l2)) : 0;
    return { px: Math.hypot(a[0] + u * dx - sp.sx, a[1] + u * dy - sp.sy), d: Math.hypot(p.x - sp.x, p.z - sp.z), roof: h > 0, rsrp: p.rsrp };
  }, spot);
  check(!!r.probe && await page.isVisible('#rfpath'), 'a click on the ground probes the run (path drawer)');
  if (r.probe) check(r.probe.px < 6, `the probe is under the click (${r.probe.px.toFixed(1)} px off on screen)`);
  await shot('d-path');
  // Escape: the path drawer first, the layer stays
  await page.keyboard.press('Escape'); await wait(300);
  check(!(await page.isVisible('#rfpath')) && await page.isVisible('#network'), 'Escape closes the path drawer first');

  // ---- the operator's whole area
  await page.click('#network [data-scope="network"]'); await wait(300);
  check(await ev(() => window.__japan.net.cov.state === 'idle'), 'whole network only when asked');
  await page.click('#network .nw-op[data-op="0"]'); await wait(300);
  // docomo's 1.7 GHz: offered inside the 東名阪区域 only
  r.licence = await ev(() => ({ api: window.__japan.network.licence, b3: !!document.querySelector('#network .nw-band[data-band="b3"]') }));
  if (name in DOCOMO_B3) check(r.licence.b3 === DOCOMO_B3[name], `docomo ${DOCOMO_B3[name] ? 'offers' : 'does not offer'} 1.7 GHz here (${r.licence.api?.inside} of ${r.licence.api?.n} docomo masts inside the 東名阪区域)`);
  // the run's main-thread work at its start (antennas, candidate index: Coverage.fresh) and end (statistics: analyse)
  await ev(() => { const c = window.__japan.net.cov; window.__japan.__runMs = {}; for (const k of ['fresh', 'analyse']) { const f = c[k].bind(c); c[k] = (...a) => { const t0 = performance.now(); const v = f(...a); window.__japan.__runMs[k] = performance.now() - t0; return v; }; } });
  await ftStart();
  await page.click('#network .nw-run-all');
  await until(() => { const c = window.__japan.net.cov; return c.state === 'done' && !c.loading && c.params?.site === null && c.coverageArea().all; }, null, 600000);
  r.ftArea = await ftRead();
  r.areaRun = await ev(() => { const c = window.__japan.net.cov; return { ms: c.ms, secs: c.secs.length, prep: c.prepMs, km2: c.km2, main: window.__japan.__runMs, check: c.summary?.check ? { areaSite: c.summary.check.areaSite, nearest: c.summary.check.nearest, n: c.summary.check.n } : null }; });
  await wait(1200);
  await ev(() => { document.querySelector('#network .sh-scroll').scrollTop = 0; });
  await shot('e-area');
  // the map modes
  const modes = [];
  for (const m of [2, 3, 12, 1]) {
    if (!(await page.locator(`#network [data-mode="${m}"]`).count())) continue;
    await page.click(`#network [data-mode="${m}"]`); await wait(350);
    modes.push([m, await ev(() => window.__japan.rf.SIM.uSimMode.value)]);
    if (m === 3) await shot('f-server');
  }
  check(modes.length >= 3 && modes.every(([m, v]) => m === v), `map modes switch (${JSON.stringify(modes)})`);

  // ---- a forced rebase: the drape (scene → area frame), the markers and a probe stay where they were
  r.rebase = await ev(async () => {
    const J = window.__japan, W = J.world, v = J.view, t = v.controls.target, L = J.network.layer, a = L.area, SIM = J.rf.SIM, THREE = J.THREE;
    const raf = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    // a point 600 m from the target, by lon/lat
    const [lon, lat] = W.toLonLat(t.x + 600, t.z + 400);
    const measure = () => {
      const p = W.toWorld(lon, lat), F = SIM.uSimFrame.value, [lx, lz] = a.toLocal(lon, lat);
      const drape = Math.hypot(p.x * F.x + F.y - lx, p.z * F.x + F.z - lz); // the shader's simLocal() against the area's frame
      const m = new THREE.Vector3(lx, 0, lz).applyMatrix4(L.group.matrixWorld);
      const marker = Math.hypot(m.x - p.x, m.z - p.z);
      const pr = J.net.cov.probe(lx, lz);
      return { drape, marker, rsrp: pr?.rsrp ?? null };
    };
    const before = measure();
    const [mx, my] = W.toMerc(t.x, t.z), cam = W.toMerc(v.camera.position.x, v.camera.position.z), o = W.origin;
    const nm = o.mx + 4300, nmy = o.my + 2900;
    W.place(nm, nmy);
    t.set((mx - nm) * W.origin.k, t.y, (my - nmy) * W.origin.k);
    v.camera.position.set((cam[0] - nm) * W.origin.k, v.camera.position.y, (cam[1] - nmy) * W.origin.k);
    v.controls.update(); v.invalidateShadows();
    await raf();
    const after = measure();
    return { before, after };
  });
  check(r.rebase.before.drape < 0.05 && r.rebase.after.drape < 0.05, `drape aligned before and after a rebase (${r.rebase.before.drape.toFixed(3)} / ${r.rebase.after.drape.toFixed(3)} m)`);
  check(r.rebase.after.marker < 0.05, `markers aligned after a rebase (${r.rebase.after.marker.toFixed(3)} m)`);
  check(r.rebase.before.rsrp === r.rebase.after.rsrp, 'the same probe before and after a rebase');
  await settle(1200);
  await shot('g-after-rebase');

  // ---- the explainer (the Japan area's names), Escape closes it first
  await page.click('#network .nw-method-open'); await wait(800);
  r.explainer = await ev(() => { const m = document.querySelector('#method'); const t = m?.textContent || ''; return { open: !!m && !m.hidden, figs: m?.querySelectorAll('.mt-fig svg').length ?? 0, place: /area around/.test(t), ground: !!m?.querySelector('#mt-ground .mt-fig svg') }; });
  check(r.explainer.open && r.explainer.figs > 10, 'explainer with figures');
  await shot('h-explainer');
  await page.keyboard.press('Escape'); await wait(300);
  check(!(await page.isVisible('#method')) && await page.isVisible('#network'), 'Escape closes the explainer first');
  // night: the panel, the masts and the outline follow the theme
  if (report.length === 0) {
    await page.keyboard.press('n'); await wait(3400);
    check(await ev(() => document.documentElement.dataset.theme === 'night'), 'night theme');
    await shot('h2-night');
    await page.keyboard.press('n'); await wait(3400);
  }

  // ---- leaving the area with a result on the map: offered, not moved
  const moveBy = (dx, dz) => ev(([dx, dz]) => { const v = window.__japan.view, t = v.controls.target; v.stopAnim(); t.x += dx; t.z += dz; v.camera.position.x += dx; v.camera.position.z += dz; v.controls.update(); }, [dx, dz]);
  const centre0 = await ev(() => [window.__japan.area.lon, window.__japan.area.lat]);
  await moveBy(12000, 0);
  await wait(2500);
  r.offer = await ev(() => ({ offer: !document.querySelector('.jp-net-move').hidden, area: [window.__japan.area.lon, window.__japan.area.lat], shown: !!window.__japan.net.shown() }));
  check(r.offer.offer && r.offer.area[0] === centre0[0], 'a result on the map: the area stays and the move is offered');
  await settle(600);
  await shot('i-offer');
  // the offer taken: the area moves to the view (the run goes with the old area)
  await page.click('.jp-net-move');
  await until((c) => window.__japan.area && window.__japan.area.lon !== c[0] && !window.__japan.network.pending, centre0, 60000);
  const c1 = await ev(() => { const J = window.__japan, t = J.view.controls.target, [lon, lat] = J.world.toLonLat(t.x, t.z), a = J.area; return { d: Math.hypot((a.lon - lon) * 91000 * Math.cos(a.lat * Math.PI / 180) / 0.82, (a.lat - lat) * 111000), lon: a.lon, shown: !!J.net.shown(), visible: J.net.visible }; });
  check(c1.d < 300 && !c1.shown && c1.visible, `the area moved to the view (centre ${Math.round(c1.d)} m from the target), the layer still on`);
  // nothing on the map: the area follows by itself once the camera rests
  await moveBy(0, 11000);
  await until((c) => window.__japan.area && window.__japan.area.lon === c && window.__japan.area.lat !== undefined && Math.abs(window.__japan.area.lat - window.__japan.world.toLonLat(window.__japan.view.controls.target.x, window.__japan.view.controls.target.z)[1]) < 0.01, c1.lon, 30000).then(() => true, () => false).then((ok) => check(ok, 'nothing shown: the area follows the view by itself'));
  check(await ev(() => document.querySelector('.jp-net-move').hidden), 'no offer when the area moved by itself');
  // moved by itself: nothing built until the view rests (REST_BUILD, 3 s), then the rasters
  r.deferred = await ev(() => ({ deferred: window.__japan.network.deferred, state: window.__japan.area.state }));
  check(r.deferred.state === 'cells', `an area that moved by itself builds nothing at once (${r.deferred.state})`);
  await until(() => window.__japan.area.state !== 'cells', null, 15000).then(() => true, () => false).then((ok) => check(ok, 'its rasters are built once the view has rested'));
  await settle(1200);
  await shot('j-followed');
  // Escape: the panel hides, the layer stays; C turns it off
  await page.keyboard.press('Escape'); await wait(300);
  check(!(await page.isVisible('#network')) && await ev(() => window.__japan.net.visible), 'Escape hides the panel, the layer stays');
  await page.keyboard.press('c'); await wait(400);
  check(!(await ev(() => window.__japan.net.visible)), 'C turns the layer off');
  // away from the area with the layer off, C again: a new area where the view is, the layer on
  const c2 = await ev(() => window.__japan.area.lon);
  await moveBy(-14000, 0); await wait(500);
  await page.keyboard.press('c');
  await until((c) => window.__japan.net.visible && window.__japan.area.lon !== c && !window.__japan.network.pending, c2, 60000).then(() => true, () => false)
    .then((ok) => check(ok, 'C away from the area: a new area at the view, the layer on'));
  r.cost = await ev(() => window.__japan.network.cost);
  report.push(r);
  await page.close();
}

// docomo's 1.7 GHz by place, no run: the panel's band chips per operator (the layer closed again after each reading:
// its build stops). Sapporo: outside the 東名阪区域; Nagoya and Osaka: inside. Then Sapporo on a phone (390 × 844):
// the same chips, and the credits line (OpenCelliD's credit in it) below the bottom sheet, not covered
const LICENCE_PLACES = [['sapporo', 43.06, 141.35, false], ['nagoya', 35.17, 136.88, true], ['osaka', 34.70, 135.50, true]];
async function licences(list = LICENCE_PLACES, vw = W, vh = H, tag = '') {
  const page = await browser.newPage({ viewport: { width: vw, height: vh } });
  let where = '';
  const err = (m) => errors.push(`${where}: ${m}`);
  page.on('pageerror', (e) => err(String(e.stack || e).slice(0, 600)));
  page.on('console', (m) => { if (m.type() === 'error') err(m.text().slice(0, 400)); });
  for (const [name, lat, lon, b3] of list) {
    where = name + tag;
    await page.goto(`${URL}/?play=japan&at=${lat},${lon},5200,-0.55,0.98&theme=day`, { timeout: 120000 });
    await page.waitForFunction(() => window.__japan?.net && window.__japan.world, null, { timeout: 120000 });
    await page.evaluate(() => window.__japan.openNetwork());
    await page.waitForFunction(() => window.__japan.net.visible && window.__japan.area?.cov && !window.__japan.network.pending, null, { timeout: 60000 });
    await page.click('#network [data-scope="network"]'); await page.waitForTimeout(300);
    const bands = {};
    for (const op of [0, 1, 2, 3]) {
      await page.click(`#network .nw-op[data-op="${op}"]`); await page.waitForTimeout(300);
      bands[op] = await page.evaluate(() => [...document.querySelectorAll('#network .nw-band')].map((b) => b.dataset.band));
    }
    const api = await page.evaluate(() => ({ L: window.__japan.network.licence, ops: ['docomo', 'au', 'softbank', 'rakuten'].map((k) => window.__japan.network.opBands(k) ?? 'all') }));
    // on a phone: what is under the credits line (left, centre, right of its last row) and under OpenCelliD's credit
    const cr = tag && await page.evaluate(() => {
      const a = document.querySelector('.jp-attr'), r = a.getBoundingClientRect(), y = r.bottom - 4;
      const at = (x, yy) => { const e = document.elementFromPoint(x, yy); return e ? (e.closest('.jp-attr') ? 'credit' : `${e.tagName}.${String(e.className).slice(0, 24)}`) : null; };
      const c = document.querySelector('.jp-attr-cells'), q = c?.getBoundingClientRect(), s = document.querySelector('#network').getBoundingClientRect();
      return { line: [at(r.left + 3, y), at((r.left + r.right) / 2, y), at(r.right - 3, y)], opencellid: q ? at(q.left + q.width / 2, q.top + q.height / 2) : 'missing', sheetBottom: Math.round(s.bottom), creditTop: Math.round(r.top) };
    });
    if (tag) await page.screenshot({ path: `${OUT}/licence-${name}-phone.png` });
    await page.evaluate(() => window.__japan.closeNetwork());
    if (!(bands[0].includes('b3') === b3 && bands[0].length > 0)) err(`check failed: docomo ${b3 ? 'with' : 'without'} 1.7 GHz (${bands[0].join(' ')})`);
    for (const op of [1, 2, 3]) if (!bands[op].includes('b3')) err(`check failed: operator ${op} with 1.7 GHz (${bands[op].join(' ')})`);
    if (cr && !(cr.opencellid === 'credit' && cr.line.every((v) => v === 'credit') && cr.sheetBottom <= cr.creditTop)) err(`check failed: the credits below the sheet, not covered (${JSON.stringify(cr)})`);
    console.log(`\n=== ${name}${tag} (${lat}, ${lon}): docomo masts inside the 東名阪区域 ${api.L?.inside} of ${api.L?.n}; band chips docomo ${bands[0].join(' ')} | au ${bands[1].join(' ')} | SoftBank ${bands[2].join(' ')} | Rakuten ${bands[3].join(' ')}; host.opBands ${JSON.stringify(api.ops)}${cr ? `; credits ${JSON.stringify(cr)}` : ''}`);
  }
  await page.close();
}

for (const [name, p] of places) {
  try { await place(name, p); } catch (e) { errors.push(`${name}: ${String(e.message || e).split('\n')[0]}`); }
}
if (arg === 'kyoto,tokyo,matsumoto' || process.env.LICENCE === '1') {
  try { await licences(); } catch (e) { errors.push(`licences: ${String(e.message || e).split('\n')[0]}`); }
  try { await licences([LICENCE_PLACES[0]], 390, 844, ' (phone 390 × 844)'); } catch (e) { errors.push(`licences (phone): ${String(e.message || e).split('\n')[0]}`); }
}
await browser.close();

for (const r of report) {
  console.log(`\n=== ${r.name} (${r.place.join(', ')}): area ${r.area.size / 1000} km + ${r.area.margin / 1000} km${r.area.fitted ? ` (made smaller: ${r.area.fitted.reason})` : ''}, ${r.area.sites.toLocaleString('en')} masts`);
  const b = r.build;
  console.log(`rasters: worker ${(b.worker / 1000).toFixed(1)} s, ${b.tiles} tiles (GSI PNG ${b.demPng}, package grid ${b.demPackage}), ${b.buildings.toLocaleString('en')} buildings; main thread after the worker ${b.main.toFixed(1)} ms; GPU upload ${b.upload.frames} frames, longest ${b.upload.maxMs.toFixed(1)} ms; highest point ${Math.round(b.peak.h)} m`);
  console.log(`masts: ${r.masts.shown} shown, ${r.masts.onScreen} on screen, height vs drawn ground ≤ ${r.masts.dy.toFixed(3)} m, matrix vs frame ≤ ${r.masts.dm.toFixed(3)} m`);
  console.log(`outline: ${r.outline.points} points on the drawn ground (≤ ${r.outline.dy.toFixed(3)} m); "Show the whole area": ${r.whole.on} of ${r.whole.of} on screen from ${r.whole.distance} m · docomo 1.7 GHz ${r.licence?.b3 ? 'offered' : 'not offered'} (${r.licence?.api?.inside} of ${r.licence?.api?.n} docomo masts inside the 東名阪区域) · after an automatic move: ${r.deferred?.state} at first`);
  console.log(`site run: ${r.siteRun.secs} antennas, ${(r.siteRun.ms / 1000).toFixed(1)} s (start ${r.siteRun.prep.toFixed(0)} ms) · probe ${r.probe ? `${r.probe.rsrp.toFixed(1)} dBm, ${r.probe.px.toFixed(1)} px from the click${r.probe.roof ? ' (a roof)' : ''}, ${r.probe.d.toFixed(0)} m from the aimed ground point` : 'none'}`);
  console.log(`area run: ${r.areaRun.secs} antennas over ${r.areaRun.km2} km², ${(r.areaRun.ms / 1000).toFixed(1)} s (start ${r.areaRun.prep.toFixed(0)} ms: Coverage.fresh ${r.areaRun.main?.fresh?.toFixed(0)} ms; statistics at the end ${r.areaRun.main?.analyse?.toFixed(0)} ms)${r.areaRun.check ? ` · dominant site = measured cell's site ${(r.areaRun.check.areaSite * 100).toFixed(1)}% (nearest-site guess ${(r.areaRun.check.nearest * 100).toFixed(1)}%, n ${r.areaRun.check.n})` : ''}`);
  console.log(`rebase: drape ${r.rebase.before.drape.toFixed(4)} → ${r.rebase.after.drape.toFixed(4)} m, markers ${r.rebase.after.marker.toFixed(4)} m, probe ${r.rebase.before.rsrp?.toFixed(2)} → ${r.rebase.after.rsrp?.toFixed(2)} dBm`);
  console.log(`explainer: ${r.explainer.figs} figures, ground section ${r.explainer.ground ? 'drawn' : 'left out'}, the area named ${r.explainer.place ? 'yes' : 'no'}`);
  console.log(`this module's main-thread work: making the layer ${r.cost.install.toFixed(1)} ms, a height refresh ≤ ${r.cost.refreshMax.toFixed(1)} ms (masts ${r.cost.parts.masts.toFixed(1)}, path and beams ${r.cost.parts.path.toFixed(1)}, outline ${r.cost.parts.outline.toFixed(1)}), its share of a frame ≤ ${r.cost.frameMax.toFixed(1)} ms (the panel's update apart)`);
  console.log(`frame times: layer off ${fmt(r.ftOff)} | layer on, rasters building ${fmt(r.ftBuild)} | site run ${fmt(r.ftSite)} | area run ${fmt(r.ftArea)}`);
}
console.log(errors.length ? `\nerrors:\n  ${errors.join('\n  ')}` : '\nno errors');
