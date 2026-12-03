// The propagation lab's validation, in Node: every synthetic scenario (src/lab/scenarios.js) traced with the
// simulation's CPU path tracer (src/rf/path.js, which matches the GPU map to ~0.02 dB) next to its references
// (src/lab/reference.js, and the parabolic equation src/lab/pe.js with and without the ground reflection), at
// three frequencies. Writes the figures and numbers behind docs/propagation-validation.md.
//
//   node scripts/rf-validate.mjs [scenario ...]        (no dev server needed; ~5-10 minutes for all)
import { writeFileSync, mkdirSync } from 'node:fs';
import { SCENARIOS, byId } from '../src/lab/scenarios.js';
import { buildLab } from '../src/lab/world.js';
import { modelAlong, referencesAlong, peSpecFor, peAll, cloud, binStats, compare } from '../src/lab/analysis.js';
import { runSpec } from '../src/lab/pe.js';
import { lineChart, cloudChart, compareAll } from '../src/lab/charts.js';

const OUT = 'docs/figures';
mkdirSync(OUT, { recursive: true });
const only = process.argv.slice(2);
const BANDS = ['b28', 'b1', 'n78'];
const summary = { generated: new Date().toISOString().slice(0, 10), scenarios: {} };
const round = (v) => Math.round(v * 100) / 100;

// every scenario at its defaults, and the isolated building also crossed diagonally (its footprint turned 45°)
const RUNS = [...SCENARIOS.map((scn) => ({ scn, id: scn.id, params: {} })),
  { scn: byId('single-building'), id: 'single-building-rot45', params: { rot: 45 }, title: 'One building, crossed diagonally' },
  { scn: byId('single-building'), id: 'single-building-w100', params: { W: 100 }, title: 'One building, 100 m wide' }];
for (const { scn, id, params, title } of RUNS) {
  if (only.length && !only.includes(id)) continue;
  const S = (summary.scenarios[id] = { title: title ?? scn.title, params, bands: {} });
  for (const band of BANDS) {
    const t0 = Date.now();
    const lab = buildLab(scn, { band, params });
    const B = (S.bands[band] = { f: lab.band.f, lines: {} });
    if (lab.geo.refs.cloud) {
      const pts = cloud(lab, { n: 1500 });
      const bins = binStats(pts, 'excess');
      // the medians against 3GPP UMa NLoS and LoS at each bin's centre
      const nlos = pts.filter((p) => !p.los);
      B.cloud = { n: pts.length, los: pts.filter((p) => p.los).length / pts.length, floorDecides: nlos.filter((p) => p.floor).length / Math.max(1, nlos.length), bins: bins.map((b) => ({ ...b, median: round(b.median), sd: round(b.sd), p10: round(b.p10), p90: round(b.p90) })) };
      if (band === 'b1') writeFileSync(`${OUT}/lab-${id}-cloud.svg`, cloudChart(lab, pts, { standalone: true, w: 760, h: 300 }).chart);
    }
    for (const line of lab.geo.lines) {
      const m = modelAlong(lab, line);
      const pe = lab.geo.refs.pe ? peAll(peSpecFor(lab, line), (s) => runSpec(s)) : null;
      const refs = referencesAlong(lab, line, m, pe);
      const rows = compareAll(lab, m, refs, { line });
      // the model's own terms along the line (medians over the shadowed receivers), to see what decides
      const shadow = m.pts.filter((q) => !q.indoor && q.excess > 3);
      const med = (k) => { const v = shadow.map((q) => q[k]).sort((a, b) => a - b); return v.length ? round(v[v.length >> 1]) : null; };
      // jitter: the median absolute change from one receiver to the next in the shadow (sampling artefacts)
      const steps = shadow.slice(1).map((q, i) => Math.abs(q.excess - shadow[i].excess)).sort((a, b) => a - b);
      B.lines[line.id] = {
        name: line.name, n: m.pts.length,
        compare: rows.map((r) => ({ key: r.key, name: r.name, n: r.n, mean: round(r.mean), rms: round(r.rms), max: round(r.max) })),
        terms: { excess: med('excess'), Lt: med('Lt'), Eb: med('Eb'), Es: med('Es'), Eu: med('Eu'), Lveg: med('Lveg') },
        jitter: steps.length ? round(steps[steps.length >> 1]) : null,
        jitter90: steps.length ? round(steps[Math.floor(steps.length * 0.9)]) : null,
        pe: pe ? { ms: pe.meta.ms, dz: round(pe.meta.dz * 1000) / 1000, dx: pe.meta.dx } : null,
      };
      // the buildings' diffraction alone (E_b: before the scattering floor, without the ground term, which the
      // no-ground reference lacks) against the exact roof + sides, which tests the side model itself: within 150 m
      // behind the building's back and beyond
      if (refs.pe3d) {
        const back = peSpecFor(lab, line).side?.x1 ?? 0, st = (c) => (c ? { n: c.n, mean: round(c.mean), rms: round(c.rms), max: round(c.max) } : null);
        B.lines[line.id].diffraction = {
          back: round(back),
          all: st(compare(m, refs.pe3d, { field: 'Eb', dMin: 150 })),
          near: st(compare(m, refs.pe3d, { field: 'Eb', dMin: 150, filter: (q) => !q.indoor && q.d < back + 150 })),
          far: st(compare(m, refs.pe3d, { field: 'Eb', dMin: 150, filter: (q) => !q.indoor && q.d >= back + 150 })),
        };
      }
      // relief in the city: per zone, what the relief adds (the simulation now and before the split, against the same
      // city without relief) and what P.2108's construction says it adds (its terrain loss to the roofs, with minus
      // without relief); and whether the embankment gives the same answer in the terrain or the building raster
      if (lab.geo.refs.relief) {
        const P = lab.params, mk = (params, model = {}) => buildLab(scn, { band, params: { ...P, ...params }, model });
        const lineOf = (l) => l.geo.lines.find((x) => x.id === line.id);
        const flatLab = mk({ He: 0, Dr: 0, Hh: 0 }), mFlat = modelAlong(flatLab, lineOf(flatLab));
        const mOld = modelAlong(mk({}, { localRelief: 0 }), line), mB = modelAlong(mk({ embAs: 'building' }), line), mBOld = modelAlong(mk({ embAs: 'building' }, { localRelief: 0 }), line);
        const rFlat = referencesAlong(flatLab, lineOf(flatLab), mFlat);
        const at = (mm) => new Map(mm.pts.map((q) => [Math.round(q.d * 10), q.excess]));
        const refAt = (r) => new Map(r.pts.map(([d, v]) => [Math.round(d * 10), v]));
        const F = at(mFlat), O = at(mOld), Bn = at(mB), Bo = at(mBOld), P1 = refAt(refs.p2108), P0 = refAt(rFlat.p2108);
        const zones = { embankment: (q) => q.x > 505 && q.x < 700, river: (q) => Math.abs(q.x - 900) < 35, ridge: (q) => q.x > 1400, open: (q) => q.x < 480 || (q.x > 1000 && q.x < 1100) };
        const mean = (a) => (a.length ? round(a.reduce((x, y) => x + y, 0) / a.length) : null), mx = (a) => (a.length ? round(Math.max(...a.map(Math.abs))) : null);
        B.lines[line.id].relief = {};
        for (const [z, inZone] of Object.entries(zones)) {
          const qs = m.pts.filter((q) => !q.indoor && inZone(q)), k = (q) => Math.round(q.d * 10), ok = (q) => F.has(k(q)) && O.has(k(q)) && P1.has(k(q)) && P0.has(k(q));
          const Q = qs.filter(ok);
          B.lines[line.id].relief[z] = {
            n: Q.length,
            adds: mean(Q.map((q) => q.excess - F.get(k(q)))), addsOld: mean(Q.map((q) => O.get(k(q)) - F.get(k(q)))),
            p2108Adds: mean(Q.map((q) => P1.get(k(q)) - P0.get(k(q)))),
            terrainLarge: mean(Q.map((q) => q.LtLarge)), terrainLocal: mean(Q.map((q) => q.LtLoc)),
            rasterGap: mean(qs.filter((q) => Bn.has(k(q))).map((q) => Bn.get(k(q)) - q.excess)), rasterGapMax: mx(qs.filter((q) => Bn.has(k(q))).map((q) => Bn.get(k(q)) - q.excess)),
            rasterGapOld: mean(qs.filter((q) => Bo.has(k(q)) && O.has(k(q))).map((q) => Bo.get(k(q)) - O.get(k(q)))), rasterGapOldMax: mx(qs.filter((q) => Bo.has(k(q)) && O.has(k(q))).map((q) => Bo.get(k(q)) - O.get(k(q)))),
          };
        }
      }
      if (band === 'b1') writeFileSync(`${OUT}/lab-${id}-${line.id}.svg`, lineChart(lab, line, m, refs, { standalone: true, w: 760, h: 300 }));
    }
    console.log(`${id} ${band}: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  }
}
const file = only.length ? `${OUT}/lab-validation-${only.join('-')}.json` : `${OUT}/lab-validation.json`;
writeFileSync(file, JSON.stringify(summary, null, 1));
console.log('wrote', file);
