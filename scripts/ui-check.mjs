// Clicks through the interface and saves screenshots: search, the places list, the night switch (and the
// sunset on the way), the time-of-day, layers and settings popovers, tooltips, a place card with its photo
// and new seal, the stamp book, the mobile network (a site, several sites, combined bands, the whole network,
// the traffic model, a radio path, the explainer, a drive test), a departure board, a followed train, the
// train-time accuracy dialog, photo mode; and checks that labels stay pinned while the map turns and that
// nothing logs an error.
//   node scripts/ui-check.mjs [outDir]
import { launch } from './shot.mjs';

const URL = process.env.URL ?? 'http://127.0.0.1:5173';
const OUT = process.argv[2] ?? 'shots';
const W = +(process.env.W || 1600), H = +(process.env.H || 1000);
const browser = await launch();
const page = await browser.newPage({ viewport: { width: W, height: H } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(URL + '/?t=09:10');
await page.waitForFunction(() => window.__kyoto?.ready && window.__kyoto.frames > 20, null, { timeout: 120000 });
const wait = (ms) => page.waitForTimeout(ms);
const shot = (name) => page.screenshot({ path: `${OUT}/ui-${name}.png` });
const check = (ok, what) => { if (!ok) errors.push(`check failed: ${what}`); };
await wait(600);
await shot('home');

// labels stay on their pins while the camera turns: compare a label's screen position with the projection
// of its anchor computed from the *current* camera after a frame
const drift = await page.evaluate(async () => {
  const k = window.__kyoto, v = k.view;
  const it = k.labels.items.find((i) => i.mode === 'full');
  let worst = 0;
  for (let f = 0; f < 40; f++) {
    v.controls.rotateLeft?.(0.03);
    await new Promise((r) => requestAnimationFrame(r));
    v.camera.updateMatrixWorld();
    const p = it.pos.clone().project(v.camera);
    const x = (p.x * 0.5 + 0.5) * innerWidth, y = (-p.y * 0.5 + 0.5) * innerHeight;
    worst = Math.max(worst, Math.hypot(x - it.x, y - it.y));
  }
  return worst;
});
console.log('label drift while rotating (px):', drift.toFixed(2));
check(drift < 1, 'labels pinned');

// tooltip on a toolbar button
await page.hover('#layers-btn'); await wait(700);
check(await page.isVisible('#tooltip'), 'tooltip shows');
await shot('tooltip');
await page.mouse.move(800, 500);

// search, then the places list
await page.click('#search');
await page.keyboard.type('kiyo'); await wait(300);
check(await page.locator('#search-results li[data-id]').count() > 0, 'search finds kiyo');
await shot('search');
await page.keyboard.press('Escape');
await page.mouse.click(900, 500); await wait(200);
await page.click('#legend .lg-head'); await wait(300);
await page.click('#legend .chip[data-cat="temple"]'); await wait(300);
await shot('places');
await page.click('#legend .chip[data-cat="temple"]');
await page.click('#legend .lg-head'); await wait(200);

// layers
await page.click('#layers-btn'); await wait(300);
await shot('layers');
await page.keyboard.press('Escape');

// day -> night: the sun sets on the way (mid-transition shot), the interface turns dark
await page.click('#daynight'); await wait(1100);
await shot('dusk');
await wait(2400);
check(await page.evaluate(() => document.documentElement.dataset.theme) === 'night', 'night theme');
await shot('night');
await page.click('#skytime'); await wait(400);
await shot('time-of-day');
await page.keyboard.press('Escape');
await page.click('#settings-btn'); await wait(400);
await shot('settings');
await page.keyboard.press('Escape');
await page.evaluate(() => window.__kyoto.select(window.__kyoto.pois.find((p) => p.id === 'pontocho')));
await wait(1600);
await shot('night-card');
await page.keyboard.press('Escape');
await page.keyboard.press('n'); await wait(3200); // key N: back to day
check(await page.evaluate(() => document.documentElement.dataset.theme) === 'day', 'day theme again');

await page.evaluate(() => window.__kyoto.select(window.__kyoto.pois.find((p) => p.id === 'fushimi-inari-taisha')));
await wait(1500);
await shot('inari'); // the card, the seal landing and the "seal collected" toast
check(await page.locator('.toast').count() > 0, 'stamp toast');
await page.keyboard.press('Escape');
await page.keyboard.press('b'); await wait(500);
await shot('book');
await page.keyboard.press('Escape');

// the mobile network layer: sites, coverage, a site's details
await page.keyboard.press('c'); await wait(1200);
check(await page.isVisible('#network'), 'network panel');
await shot('network');
// the layer opens on the masts alone: nothing is computed until asked
check(await page.evaluate(() => window.__kyoto.cov.state === 'idle') && await page.isVisible('#network .nw-empty'), 'no coverage until asked');
// one site: its card with its sectors, then its coverage alone
await page.evaluate(() => { const K = window.__kyoto, t = K.view.controls.target; let best = null, bd = 1e18; for (const s of K.network.sites) { if (s.op !== 0 || s.nsec < 3) continue; const d = (s.x - t.x) ** 2 + (s.z - t.z) ** 2; if (d < bd) { bd = d; best = s; } } K.pickSite(best); });
await wait(300);
check(await page.isVisible('#network .nw-site') && (await page.locator('#network .nw-secrow').count()) >= 3 && await page.isVisible('#sitetags .st-tag'), 'site card with its sectors, tagged on the map');
await page.click('#network .nw-run');
await page.waitForFunction(() => window.__kyoto.cov.state === 'done' || window.__kyoto.cov.state === 'error', null, { timeout: 180000, polling: 250 });
check(await page.evaluate(() => { const K = window.__kyoto; return K.cov.params.site !== null && K.cov.secs.every((t) => t.site === K.sel.sites[0].i); }), 'one site alone');
// three more sites: their coverage together
await page.click('#network .nw-add-nb');
await page.waitForFunction(() => window.__kyoto.cov.state === 'done' && window.__kyoto.cov.params?.sites?.length === 4, null, { timeout: 180000, polling: 250 });
check(await page.evaluate(() => new Set(window.__kyoto.cov.secs.map((t) => t.site)).size === 4), 'four sites together');
// two bands combined: the highest usable band, and the readout of every band at a spot
await page.click('#network [data-combine="1"]');
await page.click('#network .nw-band[data-band="b28"]');
await page.waitForFunction(() => window.__kyoto.multi.state === 'done', null, { timeout: 240000, polling: 250 });
check(await page.evaluate(() => window.__kyoto.multi.summary.bands.length === 2 && window.__kyoto.multi.summary.bands.every((b) => b.km2 > 0)), 'two bands combined');
await page.click('#network [data-mode="13"]'); await wait(400);
await shot('bands-top');
await page.evaluate(() => { const K = window.__kyoto, s = K.sel.sites[0]; K.probeAt(s.x + 300, s.z + 200); }); await wait(400);
check(await page.evaluate(() => { const K = window.__kyoto, p = K.sim.probe; return p.perBand.length === 2 && Math.abs(K.sim.path.rsrp - p.rsrp) < 0.1; }), 'combined readout: every band, the strongest traced');
await page.click('.rp-x');
await page.click('#network [data-combine="0"]'); await wait(200);
// the whole network, only when asked: docomo's view
await page.click('#network [data-scope="network"]'); await wait(300);
check(await page.evaluate(() => window.__kyoto.cov.state === 'idle' && !window.__kyoto.multi.active), 'whole network only when asked');
await page.click('#network .nw-op[data-op="0"]'); await wait(200);
await page.click('#network .nw-band[data-band="b1"]'); await wait(200);
await page.click('#network .nw-run');
await page.waitForFunction(() => window.__kyoto.cov.state === 'done' && window.__kyoto.cov.params?.site === null || window.__kyoto.sim.error, null, { timeout: 120000, polling: 250 });
check(await page.evaluate(() => window.__kyoto.cov.params?.op === 0 && !window.__kyoto.cov.coverageArea().all && window.__kyoto.cov.coverageArea().km2 > 1), 'coverage of the view, docomo');
check(await page.isVisible('#rfcap'), 'caption names the operator on the map');
// another operator (SoftBank, 2.1 GHz): its own coverage, nothing of docomo's left
await page.click('#network .nw-op[data-op="2"]'); await wait(300);
await page.click('#network .nw-band[data-band="b1"]'); await wait(200);
await page.waitForFunction(() => window.__kyoto.cov.state === 'done' && window.__kyoto.cov.params?.op === 2 || window.__kyoto.sim.error, null, { timeout: 120000, polling: 250 });
check(await page.evaluate(() => window.__kyoto.cov.params.op === 2 && window.__kyoto.cov.secs.every((s) => window.__kyoto.network.sites[s.site].op === 2)), 'coverage of one operator only');
// the whole map, for full statistics
await page.click('#network .nw-all');
await page.waitForFunction(() => window.__kyoto.cov.state === 'done' && window.__kyoto.cov.coverageArea().all, null, { timeout: 180000, polling: 250 });
check(await page.evaluate(() => window.__kyoto.cov.summary.check.n > 100), 'coverage simulation, the whole map');
// back to docomo: from the cache, nothing to compute
await page.click('#network .nw-op[data-op="0"]'); await wait(300);
check(await page.evaluate(() => window.__kyoto.cov.params.op === 0 && window.__kyoto.cov.restored !== undefined), 'docomo back from the cache');
await page.click('#network .nw-op[data-op="2"]'); await wait(300);
await page.waitForFunction(() => window.__kyoto.cov.state === 'done' && window.__kyoto.cov.params?.op === 2, null, { timeout: 60000, polling: 250 });
check(await page.evaluate(() => window.__kyoto.cov.coverageArea().all), 'SoftBank back from the cache, whole map');
await wait(600);
await shot('simulation');
await page.click('#network [data-mode="3"]'); await wait(400);
await shot('simulation-server');
for (const m of [5, 6]) { await page.click(`#network [data-mode="${m}"]`); await wait(300); }
await shot('simulation-uplink');
// the traffic model: two passes, then another hour (second pass only)
await page.click('#network details[data-d="model"] > summary'); await wait(200); // the model settings fold out
await page.click('#network [data-load="time"]'); await wait(300);
await page.waitForFunction(() => window.__kyoto.cov.state === 'done' && window.__kyoto.cov.params?.load === 'time' || window.__kyoto.sim.error, null, { timeout: 240000, polling: 250 });
check(await page.evaluate(() => window.__kyoto.cov.summary?.load?.n > 100 && window.__kyoto.cov.summary.load.median > 0.1), 'traffic model loads');
await page.click('#network [data-hour="3"]');
await page.waitForFunction(() => window.__kyoto.cov.state === 'done', null, { timeout: 180000, polling: 250 });
check(await page.evaluate(() => window.__kyoto.cov.summary.load.median < 0.2), 'traffic model: quiet at 3:00');
await page.click('#network [data-mode="7"]'); await wait(400);
await shot('simulation-load');
// the path from the serving antenna to a spot: the CPU trace must reproduce the map value
await page.evaluate(() => { const t = window.__kyoto.view.controls.target; window.__kyoto.probeAt(t.x + 120, t.z + 60); });
await wait(400);
check(await page.isVisible('#rfpath'), 'path drawer');
check(await page.evaluate(() => Math.abs(window.__kyoto.sim.path.rsrp - window.__kyoto.sim.probe.rsrp) < 0.1), 'path trace matches the map');
await shot('path');
for (const m of [8, 9, 10, 11, 12]) { await page.click(`#network [data-mode="${m}"]`); await wait(250); }
await shot('simulation-shadowing');
// the explainer
await page.click('#network .nw-method-open'); await wait(600);
check(await page.isVisible('#method') && (await page.locator('#method .mt-fig svg').count()) > 15, 'explainer with figures');
check((await page.locator('#method #mt-spot .mt-step').count()) === 10, 'explainer: the clicked spot step by step');
await page.click('#method .mt-check');
await page.waitForFunction(() => document.querySelector('#mt-f-check svg'), null, { timeout: 60000 });
check(await page.evaluate(() => !/it differs by/.test(document.querySelector('#mt-f-check .mt-figsub').textContent)), 'explainer: GPU against CPU check agrees (ties aside)');
await shot('method');
await page.keyboard.press('Escape'); await wait(200);
check(!(await page.isVisible('#method')), 'explainer closes');
await page.keyboard.press('Escape'); await wait(200);

// a drive-test log (a few points along a street) is read and compared
const log = 'Latitude;Longitude;Level;Operator;ARFCN\n' + Array.from({ length: 40 }, (_, i) => `${(35.0 + i * 0.0004).toFixed(6)};${(135.768 + i * 0.0001).toFixed(6)};${-80 - (i % 9)};44020;300`).join('\n');
await page.setInputFiles('#network .nw-import input', { name: 'log.csv', mimeType: 'text/csv', buffer: Buffer.from(log) });
await wait(500);
check(await page.evaluate(() => window.__kyoto.sim.log?.rows.length === 40 && window.__kyoto.sim.fit?.n > 10), 'drive-test import and comparison');
// one site alone
await page.evaluate(() => { const K = window.__kyoto, s = K.network.sites.find((x) => x.op === 2 && x.nsec >= 3); K.selectSite(s); K.renderNetwork(); });
await wait(300);
await page.click('#network .nw-site-run');
await page.waitForFunction(() => window.__kyoto.cov.state === 'done', null, { timeout: 120000, polling: 250 });
check(await page.evaluate(() => window.__kyoto.cov.summary.site?.per.length >= 3 && window.__kyoto.cov.summary.site.area > 0), 'one site alone');
await shot('site-alone');
await page.keyboard.press('c'); await wait(300);
check(!(await page.isVisible('#network')), 'network panel closes');
check(await page.evaluate(() => window.__kyoto.labels.showPlaces), 'place names back after the network view');

// a departure board, then ride a train
const hasRail = await page.evaluate(() => !!window.__kyoto.railUI);
if (hasRail) {
  await page.evaluate(() => { const r = window.__kyoto.railUI; r.openBoard(r.stationGroups.find((g) => g.name === '京都') || r.stationGroups[0], 0); });
  await wait(600);
  await shot('board');
  await page.evaluate(() => { const k = window.__kyoto; k.railUI.startFollow(k.railway.active[0].ti); });
  await wait(2200);
  await shot('train');
  await page.keyboard.press('Escape');
  await page.click('#railbar .rb-info'); await wait(500);
  check(await page.isVisible('#railinfo'), 'accuracy dialog');
  await shot('accuracy');
  await page.keyboard.press('Escape');
  check(!(await page.isVisible('#scrim')), 'dialog closes');
}
await page.click('#about-btn'); await wait(400);
await shot('about');
await page.keyboard.press('Escape');

await page.keyboard.press('p'); await wait(700);
check(await page.isVisible('#photobar'), 'photo mode');
await shot('photo');
await page.keyboard.press('Escape'); await wait(300);
check(!(await page.isVisible('#photobar')), 'photo mode closes');

console.log(errors.length ? 'errors:\n  ' + errors.join('\n  ') : 'no errors');
await browser.close();
