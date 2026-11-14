// Builds public/data/rail.json for the train simulator:
//   - each line's path along its real OSM tracks (routed station to station, clipped to the map), with
//     tunnel / bridge flags, and its stations with their position (chainage) on the path;
//   - the trains of a weekday and of a Saturday/holiday:
//       Karasuma and Tōzai subway lines: the official train-by-train timetables of the Kyoto City
//       Transportation Bureau (open data, scripts/fetch-timetables.mjs);
//       other lines: pattern timetables from scripts/lib/rail-lines.mjs (standard headways and stopping
//       patterns; run times from track length with acceleration, cruise and braking).
//
// Usage: node scripts/build-rail.mjs   (OSM_DIR=.cache/osm-pbf by default; needs stations.json from pbf-extract)

import fs from 'node:fs';
import * as G from './lib/geo.mjs';
import { LINES, TYPES, NAMES } from './lib/rail-lines.mjs';
import { simplify } from './lib/raster.mjs';

const OSM_DIR = process.env.OSM_DIR || '.cache/osm-pbf';
const load = (n) => JSON.parse(fs.readFileSync(`${OSM_DIR}/${n}`, 'utf8')).elements;
const railWays = load('rail.json').filter((e) => e.type === 'way' && e.geometry && !/disused|abandoned|preserved|construction|proposed/.test(e.tags.railway));
const stationNodes = load('stations.json');
const inMap = (x, z) => x >= G.MAP.x0 && x <= G.MAP.x1 && z >= G.MAP.z0 && z <= G.MAP.z1;
const F_TUNNEL = 1, F_BRIDGE = 2;

// ---------------------------------------------------------------- graph of one line's tracks
function lineGraph(re) {
  const key = (x, z) => `${x.toFixed(2)},${z.toFixed(2)}`;
  const id = new Map(), X = [], Z = [], adj = [];
  const vid = (x, z) => {
    const k = key(x, z);
    let i = id.get(k);
    if (i === undefined) { i = X.length; id.set(k, i); X.push(x); Z.push(z); adj.push([]); }
    return i;
  };
  let nWays = 0;
  for (const w of railWays) {
    const t = w.tags;
    if (!re.test(t.name || '') || /^(yard|siding|spur)$/.test(t.service || '')) continue;
    nWays++;
    const under = (t.tunnel && t.tunnel !== 'no') || parseInt(t.layer) < 0 || t.railway === 'subway' || t.location === 'underground';
    const over = !under && t.bridge && t.bridge !== 'no' && parseInt(t.layer || '1') >= 1;
    const flag = (under ? F_TUNNEL : 0) | (over ? F_BRIDGE : 0);
    let prev = -1;
    for (const p of w.geometry) {
      const v = vid(G.toX(p.lon), G.toZ(p.lat));
      if (prev >= 0 && prev !== v) {
        const d = Math.hypot(X[v] - X[prev], Z[v] - Z[prev]);
        adj[prev].push([v, d, flag]); adj[v].push([prev, d, flag]);
      }
      prev = v;
    }
  }
  // parallel tracks mapped as separate, unconnected ways (one per direction): join vertices that come
  // within a few metres of each other, with a small penalty, so routing can change track
  const cell = 6, grid = new Map();
  for (let i = 0; i < X.length; i++) {
    const k = `${Math.floor(X[i] / cell)},${Math.floor(Z[i] / cell)}`;
    let a = grid.get(k);
    if (!a) grid.set(k, (a = []));
    a.push(i);
  }
  let links = 0;
  for (let i = 0; i < X.length; i++) {
    const ci = Math.floor(X[i] / cell), cj = Math.floor(Z[i] / cell);
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      for (const j of grid.get(`${ci + di},${cj + dj}`) || []) {
        if (j <= i) continue;
        const d = Math.hypot(X[j] - X[i], Z[j] - Z[i]);
        if (d > cell || adj[i].some((e) => e[0] === j)) continue;
        const f = adj[i][0] ? adj[i][0][2] : 0;
        adj[i].push([j, d + 25, f]); adj[j].push([i, d + 25, f]);
        links++;
      }
    }
  }
  return { X, Z, adj, n: X.length, nWays, links };
}

function dijkstra(g, src) {
  const dist = new Float64Array(g.n).fill(Infinity), prev = new Int32Array(g.n).fill(-1), pflag = new Uint8Array(g.n);
  dist[src] = 0;
  const heap = [[0, src]];
  const push = (e) => { heap.push(e); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } }
    return top;
  };
  while (heap.length) {
    const [d, u] = pop();
    if (d > dist[u]) continue;
    for (const [v, w, f] of g.adj[u]) if (d + w < dist[v]) { dist[v] = d + w; prev[v] = u; pflag[v] = f; push([dist[v], v]); }
  }
  return { dist, prev, pflag };
}
// path src -> dst as [[x, z, flag], ...] from a dijkstra run rooted at src
function pathTo(g, run, dst) {
  const out = [];
  for (let v = dst; v >= 0; v = run.prev[v]) out.push([g.X[v], g.Z[v], run.pflag[v]]);
  return out.reverse();
}

function nearestVertex(g, x, z) {
  let best = -1, bd = Infinity;
  for (let i = 0; i < g.n; i++) { const d = (g.X[i] - x) ** 2 + (g.Z[i] - z) ** 2; if (d < bd) { bd = d; best = i; } }
  return { v: best, d: Math.sqrt(bd) };
}

// physics: time to cover D metres from standstill to standstill (trapezoid / triangle speed profile)
function runTime(D, vmaxKmh, a = 0.8, b = 0.9) {
  const v = vmaxKmh / 3.6;
  const dAcc = (v * v) / (2 * a) + (v * v) / (2 * b);
  if (D >= dAcc) return v / a + v / b + (D - dAcc) / v;
  const vp = Math.sqrt((2 * D) / (1 / a + 1 / b));
  return vp / a + vp / b;
}
// passing an edge of the map at speed: no stop there, so only half a stop's worth of acceleration
const cruise = (D, vmaxKmh, a = 0.8) => { const v = vmaxKmh / 3.6; return D / v + v / (2 * a); };

// clip a polyline (points [x, z, f]) to the map rectangle, keeping the in-map run that contains index `keep`
function clipRun(pts, keep) {
  let i0 = keep, i1 = keep;
  while (i0 > 0 && inMap(pts[i0 - 1][0], pts[i0 - 1][1])) i0--;
  while (i1 < pts.length - 1 && inMap(pts[i1 + 1][0], pts[i1 + 1][1])) i1++;
  const cross = (a, b) => {
    // point where segment a(in) -> b(out) leaves the map
    let t = 1;
    for (const [p, lo, hi] of [[0, G.MAP.x0, G.MAP.x1], [1, G.MAP.z0, G.MAP.z1]]) {
      const d = b[p] - a[p];
      if (b[p] < lo && d) t = Math.min(t, (lo - a[p]) / d);
      if (b[p] > hi && d) t = Math.min(t, (hi - a[p]) / d);
    }
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, b[2]];
  };
  const out = pts.slice(i0, i1 + 1);
  if (i0 > 0) out.unshift(cross(pts[i0], pts[i0 - 1]));
  if (i1 < pts.length - 1) out.push(cross(pts[i1], pts[i1 + 1]));
  return { pts: out, offset: i0 - (i0 > 0 ? 1 : 0) };
}

// ---------------------------------------------------------------- build each line
const linesOut = [];
const nameSet = new Set();
for (const L of LINES) {
  const g = lineGraph(L.track);
  // stations: the OSM node with this name nearest to the line's tracks
  const st = L.stations.map((name) => {
    const cands = stationNodes.filter((n) => n.tags.name === name);
    let best = null;
    for (const c of cands) {
      const x = G.toX(c.lon), z = G.toZ(c.lat);
      const nv = nearestVertex(g, x, z);
      if (!best || nv.d < best.d) best = { ...nv, name };
    }
    if (!best || best.d > 450) throw new Error(`${L.id}: station ${name} not found near the tracks (${best ? best.d.toFixed(0) + ' m' : 'no node'})`);
    return best;
  });
  // route station to station
  let pts = [];
  const runs = st.map((s) => dijkstra(g, s.v));
  for (let i = 0; i + 1 < st.length; i++) {
    const seg = pathTo(g, runs[i], st[i + 1].v);
    if (!Number.isFinite(runs[i].dist[st[i + 1].v])) throw new Error(`${L.id}: no track between ${st[i].name} and ${st[i + 1].name}`);
    pts = pts.length ? pts.concat(seg.slice(1)) : seg;
  }
  if (st.length === 1) pts = [[g.X[st[0].v], g.Z[st[0].v], 0]];
  // continue off the map where the line does
  const outside = [];
  for (let i = 0; i < g.n; i++) if (!inMap(g.X[i], g.Z[i])) outside.push(i);
  const edges = L.edges || [];
  const pickEdge = (from, awayFrom, exclude) => {
    const run = runs[from];
    let best = -1, bs = -Infinity;
    for (const v of outside) {
      if (!Number.isFinite(run.dist[v])) continue;
      if (exclude && Number.isFinite(exclude.dist[v]) && exclude.dist[v] < run.dist[v]) continue;
      // beyond `from`, away from the next station: maximal (dist from the other side - dist from here), then nearest
      const score = (awayFrom ? awayFrom.dist[v] - run.dist[v] : 0) * 1000 - run.dist[v];
      if (score > bs) { bs = score; best = v; }
    }
    return best;
  };
  let startEdge = -1, endEdge = -1;
  if (edges.includes('start')) {
    startEdge = pickEdge(0, st.length > 1 ? runs[1] : null, null);
    const seg = pathTo(g, runs[0], startEdge).reverse();
    pts = seg.slice(0, -1).concat(pts);
  }
  if (edges.includes('end')) {
    const last = st.length - 1;
    // single-station lines (Shinkansen): the second edge is on the far side from the first
    let excludeRun = null;
    if (st.length === 1 && startEdge >= 0) excludeRun = dijkstra(g, startEdge);
    endEdge = pickEdge(last, st.length > 1 ? runs[last - 1] : null, excludeRun);
    if (st.length === 1 && excludeRun) {
      // choose the outside vertex nearest to Kyoto among those the start edge reaches only through Kyoto
      let best = -1, bd = Infinity;
      for (const v of outside) {
        const dk = runs[0].dist[v], de = excludeRun.dist[v];
        if (Number.isFinite(dk) && de > dk + runs[0].dist[startEdge] - 1 && dk < bd) { bd = dk; best = v; }
      }
      endEdge = best;
    }
    const seg = pathTo(g, runs[last], endEdge);
    pts = pts.concat(seg.slice(1));
  }
  // clip to the map around the first station
  const anchor = pts.findIndex((p) => Math.abs(p[0] - g.X[st[0].v]) < 0.01 && Math.abs(p[1] - g.Z[st[0].v]) < 0.01);
  const clipped = clipRun(pts, Math.max(0, anchor));
  pts = clipped.pts;
  // simplify (keeping flag changes), then densify to <= 20 m so heights and turns stay smooth
  const keep = [];
  for (let i = 0; i < pts.length; i++) if (i === 0 || i === pts.length - 1 || pts[i][2] !== pts[i - 1][2] || pts[i][2] !== pts[i + 1][2]) keep.push(i);
  const pieces = [];
  for (let k = 0; k + 1 < keep.length; k++) {
    const piece = simplify(pts.slice(keep[k], keep[k + 1] + 1), 1.2);
    pieces.push(...(pieces.length ? piece.slice(1) : piece));
  }
  const dense = [];
  for (let i = 0; i < pieces.length; i++) {
    if (i > 0) {
      const a = pieces[i - 1], b = pieces[i];
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const n = Math.floor(d / 20);
      for (let k = 1; k <= n; k++) { const t = k / (n + 1); dense.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, b[2]]); }
    }
    dense.push(pieces[i]);
  }
  pts = dense;
  // chainage
  const S = [0];
  for (let i = 1; i < pts.length; i++) S.push(S[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const project = (x, z) => {
    let best = 0, bd = Infinity;
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
      const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1e-9;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
      const d = (ax + dx * t - x) ** 2 + (az + dz * t - z) ** 2;
      if (d < bd) { bd = d; best = S[i] + Math.sqrt(l2) * t; }
    }
    return best;
  };
  const stations = st.map((s) => {
    const sc = project(g.X[s.v], g.Z[s.v]);
    const i = Math.max(0, S.findIndex((v) => v >= sc));
    nameSet.add(s.name);
    return { name: s.name, s: +sc.toFixed(1), under: (pts[Math.min(i, pts.length - 1)][2] & F_TUNNEL) ? 1 : 0 };
  });
  if (startEdge >= 0) stations.unshift({ name: null, s: 0, edge: 1 });
  if (endEdge >= 0) stations.push({ name: null, s: +S[S.length - 1].toFixed(1), edge: 1 });
  linesOut.push({ def: L, pts, S, stations });
  console.log(`${L.id.padEnd(18)} ${String(g.nWays).padStart(4)} ways, path ${(S[S.length - 1] / 1000).toFixed(2)} km, ${stations.length} stops${startEdge >= 0 ? ' +edge start' : ''}${endEdge >= 0 ? ' +edge end' : ''}`);
}

// ---------------------------------------------------------------- trains
const parseT = (s) => { const m = /^(\d+):(\d+)$/.exec(s || ''); return m ? +m[1] * 3600 + +m[2] * 60 : null; };
const MAJOR = new Set(['京都', '三条', '祇園四条', '四条', '烏丸', '京都河原町', '出町柳', '烏丸御池', '嵐山', '七条', '桂', '二条', '嵯峨嵐山', '四条大宮', '帷子ノ辻']);
const trips = { wk: [], hol: [] };
const dests = new Set();

function officialTrips(li, line, code) {
  const def = line.def;
  for (const [day, dd] of [['wk', '01'], ['hol', '02']]) {
    for (const dirCode of ['00', '01']) {
      const rows = fs.readFileSync(`.cache/timetables/tn${code}${dd}${dirCode}.csv`, 'utf8').replace(/"/g, '').split('\n').map((r) => r.trim()).filter(Boolean);
      const head = rows[3].split(',');
      for (const row of rows.slice(4)) {
        const c = row.split(',');
        if (c.length < head.length - 2) continue;
        const dest = c[0];
        // every timed stop of this train, in travel (time) order
        const timed = [];
        for (let k = 2; k < head.length; k++) { const t = parseT(c[k]); if (t !== null) timed.push({ name: head[k], t }); }
        if (timed.length < 2) continue;
        timed.sort((a, b) => a.t - b.t);
        const idx = (name) => line.stations.findIndex((s) => s.name === name);
        const inside = timed.filter((x) => idx(x.name) >= 0);
        if (inside.length < 1) continue;
        const first = timed.indexOf(inside[0]), last = timed.indexOf(inside[inside.length - 1]);
        const stops = [];
        const dir = inside.length > 1 ? (idx(inside[1].name) > idx(inside[0].name) ? 0 : 1) : (first > 0 ? 0 : 1);
        const edgeAt = (which) => line.stations.findIndex((s, i) => s.edge && (which === 'start' ? i === 0 : i === line.stations.length - 1));
        const vmax = 75;
        // entering from off the map
        if (first > 0) {
          const e = dir === 0 ? edgeAt('start') : edgeAt('end');
          if (e >= 0) {
            const D = Math.abs(line.stations[idx(inside[0].name)].s - line.stations[e].s);
            stops.push([e, null, Math.round(inside[0].t - 20 - cruise(D, vmax))]);
          }
        }
        inside.forEach((x, k) => {
          const i = idx(x.name);
          const isFirst = k === 0 && first === 0, isLast = k === inside.length - 1 && last === timed.length - 1;
          const dep = isLast ? null : x.t, arr = isFirst ? null : isLast ? x.t : x.t - 20;
          stops.push([i, arr, dep === null ? x.t + 60 : dep]);
        });
        // leaving the map
        if (last < timed.length - 1) {
          const e = dir === 0 ? edgeAt('end') : edgeAt('start');
          const lastIn = inside[inside.length - 1];
          if (e >= 0) {
            const D = Math.abs(line.stations[idx(lastIn.name)].s - line.stations[e].s);
            stops.push([e, Math.round(lastIn.t + cruise(D, vmax)), null]);
          } else stops[stops.length - 1][2] = lastIn.t + 40; // line ends here on the map (Takeda → Kintetsu): vanish after the stop
        }
        dests.add(dest);
        trips[day].push({ line: li, dir, type: 'local', dest, cars: dest === 'びわ湖浜大津' || timed.some((x) => x.name === 'びわ湖浜大津') ? 4 : def.cars, stops });
      }
    }
  }
}

// Travel-time calibration. The physics model alone runs too fast (tested on the subway, where the official
// times are known: about −75 s over the whole line at 60 km/h, more at higher speeds), because real trains
// lose time to curves, speed limits and schedule padding. Each pattern line therefore scales its run times
// (not its dwell times) so that one reference journey takes its published time.
const DWELL = (line, s) => (s.edge ? 0 : line.def.kind === 'shinkansen' ? 60 : MAJOR.has(s.name) ? 40 : 25);
function legTime(line, prev, s, factor) {
  const def = line.def, vmax = def.vmax || 80, a = def.accel || 0.8;
  const D = Math.abs(s.s - prev.s);
  return (s.edge || prev.edge ? cruise(D, vmax, a) : runTime(D, vmax, a)) * factor;
}
const factors = {};
function calibrate(line) {
  const def = line.def;
  if (!def.ref) return null;
  const svc = def.services.find((x) => x.type === def.ref.type) || def.services[0];
  const stopNames = svc.stops === 'all' ? null : new Set(svc.stops);
  const i0 = line.stations.findIndex((s) => s.name === def.ref.from), i1 = line.stations.findIndex((s) => s.name === def.ref.to);
  const lo = Math.min(i0, i1), hi = Math.max(i0, i1);
  const seq = line.stations.slice(lo, hi + 1).filter((s, k) => k === 0 || k === hi - lo || !stopNames || stopNames.has(s.name));
  let run = 0, dwell = 0;
  for (let k = 1; k < seq.length; k++) { run += legTime(line, seq[k - 1], seq[k], 1); if (k < seq.length - 1) dwell += DWELL(line, seq[k]); }
  const f = (def.ref.minutes * 60 - dwell) / run;
  console.log(`  calibrate ${def.id}: ${def.ref.from} → ${def.ref.to} model ${((run * 1.06 + dwell) / 60).toFixed(1)} min → ${def.ref.minutes} min, time factor ${f.toFixed(2)}`);
  return f;
}

function patternTrips(li, line) {
  const def = line.def;
  const n = line.stations.length;
  const factor = factors[def.id];
  def.services.forEach((svc, si) => {
    const stopNames = svc.stops === 'all' ? null : new Set(svc.stops);
    const served = line.stations.map((s, i) => (s.edge ? 'edge' : !stopNames || stopNames.has(s.name) ? 'stop' : 'pass'));
    for (const [day, bands] of [['wk', svc.wk], ['hol', svc.hol]]) {
      for (const dir of [0, 1]) {
        // ordered station indices this direction, trimmed to the service's origin/terminus
        let order = [...Array(n).keys()];
        if (dir === 1) order.reverse();
        if (svc.origin) {
          const o = line.stations.findIndex((s) => s.name === svc.origin);
          order = dir === 0 ? order.filter((i) => i >= o) : order.filter((i) => i <= o);
        }
        order = order.filter((i) => served[i] !== 'pass');
        if (order.length < 2) continue;
        // a phase per service so faster trains leave ahead of slower ones; the other direction half a headway later
        for (const [h0, h1, hw] of bands) {
          const phase = (si * hw * 60) / (def.services.length + 1) + (dir ? (hw * 60) / 2 : 0);
          for (let t = h0 * 3600 + phase; t < h1 * 3600; t += hw * 60) {
            const stops = [];
            let clock = Math.round(t);
            order.forEach((i, k) => {
              const s = line.stations[i];
              const edge = !!s.edge;
              const dwell = DWELL(line, s);
              if (k === 0) { stops.push([i, null, clock]); return; }
              const prev = line.stations[order[k - 1]];
              const leg = legTime(line, prev, s, factor);
              const arr = clock + leg;
              const last = k === order.length - 1;
              stops.push([i, Math.round(arr), last ? (edge ? null : Math.round(arr + 90)) : Math.round(arr + dwell)]);
              clock = arr + dwell;
            });
            const dest = svc.dest[dir];
            dests.add(dest);
            trips[day].push({ line: li, dir, type: svc.type, dest, cars: svc.cars || def.cars, stops, seasonal: svc.seasonal ? 1 : 0 });
          }
        }
      }
    }
  });
}

for (const line of linesOut) if (!line.def.official) factors[line.def.id] = calibrate(line);
for (const line of linesOut) if (!line.def.official && factors[line.def.id] == null) factors[line.def.id] = line.def.refLike ? factors[line.def.refLike] : 1.06;
linesOut.forEach((line, li) => (line.def.official ? officialTrips(li, line, line.def.official) : patternTrips(li, line)));

// what the app tells users about each line's timetable
const fetched = (() => { try { return fs.statSync('.cache/timetables/tn020100.csv').mtime.toISOString().slice(0, 10); } catch { return null; } })();
function headways(line) {
  // daytime interval (10:00–16:00, weekday) per train type and direction 0, in minutes
  const li = linesOut.indexOf(line), out = {};
  const deps = {};
  for (const t of trips.wk) {
    if (t.line !== li || t.dir !== 0) continue;
    const first = t.stops.find((x) => x[2] !== null && !line.stations[x[0]].edge) || t.stops[0];
    const tt = first[2];
    if (tt < 10 * 3600 || tt >= 16 * 3600) continue;
    (deps[t.type] ||= []).push(tt);
  }
  for (const [ty, arr] of Object.entries(deps)) out[ty] = +(360 / arr.length).toFixed(1);
  return out;
}
for (const d of ['wk', 'hol']) trips[d].sort((p, q) => p.stops[0][2] - q.stops[0][2]);

// ---------------------------------------------------------------- write
const typeKeys = Object.keys(TYPES);
const destList = [...dests];
const out = {
  attribution: 'Track geometry and stations © OpenStreetMap contributors (ODbL). Karasuma and Tōzai line timetables: 京都市交通局 (Kyoto City Transportation Bureau) open data. Other lines: pattern timetables approximating each operator’s standard service, not official schedules.',
  types: typeKeys.map((k) => ({ key: k, ...TYPES[k] })),
  names: Object.fromEntries([...nameSet, ...destList].filter((n) => NAMES[n]).map((n) => [n, NAMES[n]])),
  dests: destList,
  lines: linesOut.map(({ def, pts, stations }) => ({
    id: def.id, ja: def.ja, kana: def.kana, en: def.en, op: def.op, opEn: def.opEn, color: def.color, kind: def.kind,
    cars: def.cars, carLen: def.carLen, official: !!def.official,
    timing: def.official
      ? { kind: 'official', fetched, headways: headways(linesOut.find((l) => l.def === def)) }
      : { kind: 'pattern', factor: +(factors[def.id] || 1).toFixed(2), ref: def.ref || (def.refLike ? { like: def.refLike } : null), headways: headways(linesOut.find((l) => l.def === def)) },
    path: pts.flatMap(([x, z, f]) => [+x.toFixed(1), +z.toFixed(1), f]),
    stations,
  })),
  trips: Object.fromEntries(['wk', 'hol'].map((d) => [d, trips[d].map((t) => [t.line, t.dir, typeKeys.indexOf(t.type), destList.indexOf(t.dest), t.cars, t.seasonal || 0, ...t.stops.flat().map((v) => (v === null ? -1 : v))])])),
};
for (const n of [...nameSet, ...destList]) if (!NAMES[n]) console.warn(`  (no reading for ${n})`);
fs.writeFileSync('public/data/rail.json', JSON.stringify(out));
console.log(`rail.json: ${out.lines.length} lines, ${out.trips.wk.length} weekday / ${out.trips.hol.length} holiday trains, ${(fs.statSync('public/data/rail.json').size / 1e6).toFixed(2)} MB`);
