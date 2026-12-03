// Reconstruction of a mobile network's physical masts and antennas from OpenCelliD cells, shared by the Kyoto
// model (scripts/fetch-cells.mjs → public/data/cells.json) and the Japan mode (scripts/japan/cells.mjs).
//
// What the data is: OpenCelliD is crowd-sourced. Phones report the cells they see with their own GPS position;
// a cell's position is the average of those reports, i.e. the centre of the area the cell serves, not its
// mast. There is no frequency, antenna direction, height or power in it.
//
// Rules (each was checked against the data; see docs/coverage-simulation.md §2.1):
//  - LTE ECI = eNodeB × 256 + local cell id (LCID). One eNodeB often feeds antennas at several places
//    (remote radio heads, 光張り出し), so an eNodeB is not a mast.
//  - Same antenna direction, different carriers: docomo LCID & 15 (hex digit = sector, high digit = carrier),
//    SoftBank LCID mod 50, au LCID mod 10. Cells sharing that key sit 50-180 m apart; random pairs ~400 m.
//  - Physical sites: Rakuten numbers its sites in triplets (LCID 1-3, 4-6, 7-9, 10-12: scatter falls from
//    1,300 m to 340 m); docomo sectors 0-2 and 3-5 likewise. Other operators: spatial clustering.
//  - A cell's measured centre lies out along its sector's main lobe, so the mast sits inside the triangle of
//    a site's sector centres, and each sector's azimuth is the bearing from the mast to its centre.
//
// Coordinates: planar (x east, z SOUTH), in any units, plus k(z) = true metres per unit at row z. Every
// distance compared with a metre threshold or stored as metres is hypot · k(mean z of the two points).
// Kyoto: the model's local metres (scripts/lib/geo.mjs) and k = 1, which leaves every number as it was.
// Japan: Web Mercator metres from the world's north-west corner (src/japan/tiles.js) and k = cos φ; bearings
// need no correction (Mercator is conformal).
//
// The pairwise searches (co-located masts, lone sectors joining masts, 5G attachment, nearest site) use
// uniform grids, visiting candidates in the order of the original loops with the same strict comparisons, so
// the result is identical to the brute-force loops (still here: { brute: true }; scripts/japan/cells.mjs
// --check compares the two).

// Japanese networks (MCC 440): MNC → operator
export const OPS = [
  { key: 'docomo', name: 'NTT docomo', ja: 'ドコモ', mnc: [10] },
  { key: 'au', name: 'au (KDDI)', ja: 'au', mnc: [5, 50, 51, 52, 53, 54] },
  { key: 'softbank', name: 'SoftBank', ja: 'ソフトバンク', mnc: [20, 0] },
  { key: 'rakuten', name: 'Rakuten Mobile', ja: '楽天モバイル', mnc: [11] },
];
export const opOf = (mcc, net) => (mcc === 440 ? OPS.findIndex((o) => o.mnc.includes(net)) : -1);
// per operator: which LCIDs share an antenna direction (sector), which carrier layer a cell is, which site
const SECTOR = [(l) => l & 15, (l) => l % 10, (l) => l % 50, (l) => l];
const LAYER = [(l) => l >> 4, (l) => Math.floor(l / 10), (l) => Math.floor(l / 50), () => 0];
const SITE_HINT = [(l) => Math.floor((l & 15) / 3), null, null, (l) => Math.floor((l - 1) / 3)];

// thresholds, true metres
const KEY_SPLIT = 450; // the same sector key further apart than this is two places (a numbering clash)
const HINT_SPLIT = 900; // a numbered site spread over more than this is split again
const MERGE = 420; // between sector centres of one mast (cell centres ring the mast at ~100-300 m)
const COLOCATED = 120; // masts of two eNodeBs this close are one mast
const LONE_JOIN = 300, LONE_MIN = 20; // a lone sector joins a mast within this (but not on top of it)
const NR_ATTACH = 350; // a 5G cell joins the nearest sector of its operator within this
const AZ_MIN = 25; // a sector centre closer than this to its mast gives no direction

const W = (c) => Math.sqrt(Math.max(1, c.samples)); // a cell seen often is better placed, but not 100× better
const centre = (list) => {
  let x = 0, z = 0, w = 0;
  for (const c of list) { const k = W(c); x += c.x * k; z += c.z * k; w += k; }
  return [x / w, z / w];
};
const bearing = (from, to) => ((Math.atan2(to[0] - from[0], -(to[1] - from[1])) * 180) / Math.PI + 360) % 360;
const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
// directions first (sectors of similar bearing are one antenna), then the mast at the mean of their centres
const mastOf = (site) => {
  const ss = site.sectors;
  if (ss.length === 1) return [ss[0].x, ss[0].z];
  let x = ss.reduce((a, t) => a + t.x, 0) / ss.length, z = ss.reduce((a, t) => a + t.z, 0) / ss.length;
  return [x, z];
};

// A uniform grid of item indices over planar positions.
class Grid {
  constructor(size) { this.size = size; this.cells = new Map(); }
  key(ix, iz) { return (ix + 1048576) * 2097152 + (iz + 1048576); }
  add(i, x, z) {
    const k = this.key(Math.floor(x / this.size), Math.floor(z / this.size));
    let a = this.cells.get(k);
    if (!a) this.cells.set(k, (a = []));
    a.push(i);
    return k;
  }
  remove(i, k) { const a = this.cells.get(k); a.splice(a.indexOf(i), 1); }
  // every item in the cells that overlap the square of half-side r around (x, z), in index order
  near(x, z, r) {
    const s = this.size, out = [];
    const x0 = Math.floor((x - r) / s), x1 = Math.floor((x + r) / s), z0 = Math.floor((z - r) / s), z1 = Math.floor((z + r) / s);
    for (let ix = x0; ix <= x1; ix++) for (let iz = z0; iz <= z1; iz++) { const a = this.cells.get(this.key(ix, iz)); if (a) for (const i of a) out.push(i); }
    return out.sort((p, q) => p - q);
  }
}

// cells: [{ op (index into OPS), radio, cell (ECI / NCI), tac, samples, updated (unix s), x, z }], op ≥ 0.
// Returns { cells, sectors (per sector key), sites, dirs (the antennas, in output order), nrUsed, metres }.
export function reconstruct(cells, { k = () => 1, brute = false } = {}) {
  const metres = (ax, az, bx, bz) => Math.hypot(ax - bx, az - bz) * k((az + bz) / 2);
  const dist = (a, b) => metres(a[0], a[1], b[0], b[1]);
  // the grids' reach in planar units: a threshold over the smallest scale anywhere in the data (every point
  // compared lies between the cells, and k is monotonic in z), with a margin for rounding
  let zmin = Infinity, zmax = -Infinity;
  for (const c of cells) { if (c.z < zmin) zmin = c.z; if (c.z > zmax) zmax = c.z; }
  const kLow = cells.length ? Math.min(k(zmin), k(zmax)) : 1;
  const reach = (r) => (r / kLow) * 1.001 + 1;

  // split a list of points into spatial clusters (single linkage within r metres)
  function clusters(items, pos, r) {
    const out = [], seen = new Set();
    for (const it of items) {
      if (seen.has(it)) continue;
      const g = [it]; seen.add(it);
      for (let i = 0; i < g.length; i++) for (const o of items) if (!seen.has(o) && dist(pos(g[i]), pos(o)) < r) { seen.add(o); g.push(o); }
      out.push(g);
    }
    return out;
  }

  // ---------------------------------------------------------------- sectors: one antenna direction at one place
  const lte = cells.filter((c) => c.radio === 'LTE');
  const byEnb = new Map();
  for (const c of lte) {
    const key = `${c.op}:${Math.floor(c.cell / 256)}`;
    if (!byEnb.has(key)) byEnb.set(key, []);
    byEnb.get(key).push(c);
  }
  const sectors = []; // { op, enb, key, hint, cells, x, z, layers:Set, samples, updated, nr }
  for (const [ek, list] of byEnb) {
    const op = +ek.split(':')[0], enb = +ek.split(':')[1];
    const byKey = new Map();
    for (const c of list) {
      const l = c.cell % 256, key = SECTOR[op](l);
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(c);
    }
    for (const [key, members] of byKey) {
      // the same key at two places (a numbering clash in a distributed eNodeB): keep them apart
      for (const g of clusters(members, (c) => [c.x, c.z], KEY_SPLIT)) {
        const [x, z] = centre(g);
        const l0 = g[0].cell % 256;
        sectors.push({
          op, enb, key, hint: SITE_HINT[op] ? SITE_HINT[op](l0) : null, cells: g, x, z,
          layers: new Set(g.map((c) => LAYER[op](c.cell % 256))), samples: g.reduce((s, c) => s + c.samples, 0),
          updated: Math.max(...g.map((c) => c.updated)), nr: 0,
        });
      }
    }
  }

  // ---------------------------------------------------------------- sites: the masts
  // Within an eNodeB, sectors are grouped by the operator's site numbering where the data confirms it (docomo,
  // Rakuten), else by distance; a group spread over more than ~900 m is split again.
  let sites = [];
  const groupsByEnb = new Map();
  for (const s of sectors) {
    const key = `${s.op}:${s.enb}`;
    if (!groupsByEnb.has(key)) groupsByEnb.set(key, []);
    groupsByEnb.get(key).push(s);
  }
  for (const list of groupsByEnb.values()) {
    let groups;
    if (list[0].hint !== null) {
      const byHint = new Map();
      for (const s of list) { if (!byHint.has(s.hint)) byHint.set(s.hint, []); byHint.get(s.hint).push(s); }
      groups = [...byHint.values()].flatMap((g) => clusters(g, (s) => [s.x, s.z], HINT_SPLIT));
    } else {
      // greedy average-linkage merging; two sectors with the same key are never one mast
      groups = list.map((s) => [s]);
      for (;;) {
        let best = null, bd = MERGE;
        for (let i = 0; i < groups.length; i++) {
          for (let j = i + 1; j < groups.length; j++) {
            const a = groups[i], b = groups[j];
            if (a.length + b.length > 6 || a.some((s) => b.some((t) => t.key === s.key))) continue;
            const d = dist(centre(a.flatMap((s) => s.cells)), centre(b.flatMap((s) => s.cells)));
            if (d < bd) { bd = d; best = [i, j]; }
          }
        }
        if (!best) break;
        groups[best[0]] = groups[best[0]].concat(groups[best[1]]);
        groups.splice(best[1], 1);
      }
    }
    for (const g of groups) sites.push({ op: g[0].op, enb: g[0].enb, enbs: new Set([g[0].enb]), sectors: g, tac: g[0].cells[0].tac });
  }

  // ---------------------------------------------------------------- one mast, several eNodeBs
  // Operators often run a separate eNodeB per band on the same mast, so per-eNodeB sites are fragments:
  // masts within 120 m merge, and a lone sector within 300 m of a mast joins it when it lines up with one of
  // the mast's directions (another band's antenna) or fills a gap between them.
  for (let op = 0; op < OPS.length; op++) {
    let list = sites.filter((s) => s.op === op);
    // a. co-located masts (union-find over the mast positions, pairs in (i, j) order)
    const multi = list.filter((s) => s.sectors.length >= 2);
    const pos = multi.map(mastOf), parent = multi.map((_, i) => i);
    const root = (i) => (parent[i] === i ? i : (parent[i] = root(parent[i])));
    if (brute) {
      for (let i = 0; i < multi.length; i++) for (let j = i + 1; j < multi.length; j++) if (dist(pos[i], pos[j]) < COLOCATED) parent[root(j)] = root(i);
    } else {
      const Rc = reach(COLOCATED), grid = new Grid(Rc);
      pos.forEach((p, i) => grid.add(i, p[0], p[1]));
      for (let i = 0; i < multi.length; i++) for (const j of grid.near(pos[i][0], pos[i][1], Rc)) if (j > i && dist(pos[i], pos[j]) < COLOCATED) parent[root(j)] = root(i);
    }
    multi.forEach((m, i) => {
      const r = root(i);
      if (r === i) return;
      multi[r].sectors.push(...m.sectors); m.enbs.forEach((e) => multi[r].enbs.add(e)); m.dead = true;
    });
    list = list.filter((s) => !s.dead);
    // b. lone sectors joining a mast (masts move as they gain sectors: the grid follows them)
    const masts = list.filter((s) => s.sectors.length >= 2);
    const Rl = reach(LONE_JOIN), grid = brute ? null : new Grid(Rl);
    const cellOf = brute ? null : masts.map((m, i) => { const M = mastOf(m); return grid.add(i, M[0], M[1]); });
    const all = brute ? masts.map((_, i) => i) : null;
    for (const lone of list.filter((s) => s.sectors.length === 1)) {
      const t = lone.sectors[0];
      let best = -1, bd = LONE_JOIN;
      for (const i of brute ? all : grid.near(t.x, t.z, Rl)) {
        const m = masts[i], M = mastOf(m), d = dist(M, [t.x, t.z]);
        if (d >= bd || d < LONE_MIN) continue;
        const b = bearing(M, [t.x, t.z]);
        const az = m.sectors.map((u) => bearing(M, [u.x, u.z]));
        const near = Math.min(...az.map((a) => angDiff(a, b)));
        if (near < 40 || (near > 60 && az.length < 4)) { bd = d; best = i; }
      }
      if (best < 0) continue;
      const m = masts[best];
      m.sectors.push(t); m.enbs.add(lone.enb); lone.dead = true;
      if (!brute) { grid.remove(best, cellOf[best]); const M = mastOf(m); cellOf[best] = grid.add(best, M[0], M[1]); }
    }
  }
  sites = sites.filter((s) => !s.dead);
  // directions: a site's sectors grouped by bearing from the mast (within 35°); azimuth = bearing of the group
  for (const site of sites) {
    let [x, z] = mastOf(site);
    // refine the mast once with the direction centres, so a direction seen on several bands is not over-weighted
    const dirs = [];
    for (const t of site.sectors) {
      const b = bearing([x, z], [t.x, t.z]);
      const d = dirs.find((q) => angDiff(q.b, b) < 35);
      if (d) d.members.push(t); else dirs.push({ b, members: [t] });
    }
    if (dirs.length > 1) {
      const cs = dirs.map((d) => [d.members.reduce((a, t) => a + t.x, 0) / d.members.length, d.members.reduce((a, t) => a + t.z, 0) / d.members.length]);
      x = cs.reduce((a, c) => a + c[0], 0) / cs.length; z = cs.reduce((a, c) => a + c[1], 0) / cs.length;
    }
    site.x = x; site.z = z;
    for (const t of site.sectors) {
      t.site = site;
      t.offset = metres(t.x, t.z, x, z);
      t.az = site.sectors.length > 1 && t.offset > AZ_MIN ? bearing([x, z], [t.x, t.z]) : -1;
    }
    // a direction = one antenna: its members are carriers (bands) of that antenna
    site.dirs = [];
    for (const t of site.sectors.slice().sort((a, b) => b.samples - a.samples)) {
      const d = t.az >= 0 ? site.dirs.find((q) => angDiff(q.az, t.az) < 35) : null;
      if (d) { d.members.push(t); t.dir = d; } else { const nd = { az: t.az, members: [t] }; site.dirs.push(nd); t.dir = nd; }
    }
    for (const d of site.dirs) {
      // the antenna's direction: the circular mean of its members, weighted by reports
      let sx = 0, sz = 0;
      for (const t of d.members) { if (t.az < 0) continue; const a = (t.az * Math.PI) / 180, w = Math.sqrt(t.samples); sx += Math.sin(a) * w; sz += Math.cos(a) * w; }
      d.az = d.az < 0 ? -1 : ((Math.atan2(sx, sz) * 180) / Math.PI + 360) % 360;
    }
  }

  // ---------------------------------------------------------------- 5G: NR cells join the nearest sector of their operator
  let nrUsed = 0;
  const Rn = reach(NR_ATTACH), grids = [];
  if (!brute) sectors.forEach((t, i) => (grids[t.op] ||= new Grid(Rn)).add(i, t.x, t.z));
  for (const c of cells.filter((q) => q.radio === 'NR')) {
    let best = null, bd = NR_ATTACH;
    if (brute) {
      for (const t of sectors) { if (t.op !== c.op) continue; const d = metres(t.x, t.z, c.x, c.z); if (d < bd) { bd = d; best = t; } }
    } else if (grids[c.op]) {
      for (const i of grids[c.op].near(c.x, c.z, Rn)) { const t = sectors[i], d = metres(t.x, t.z, c.x, c.z); if (d < bd) { bd = d; best = t; } }
    }
    if (best) { best.nr++; nrUsed++; }
  }

  // the antennas in output order; cells keep a link to the antenna they belong to
  sites.forEach((s, i) => { s.i = i; });
  const dirList = sites.flatMap((s) => s.dirs);
  dirList.forEach((d, i) => { d.i = i; });
  const dirs = dirList.map((d) => ({
    site: d.members[0].site, az: d.az, offset: d.members.reduce((a, t) => a + t.offset, 0) / d.members.length,
    layers: { size: d.members.reduce((a, t) => a + t.layers.size, 0) }, nr: d.members.reduce((a, t) => a + t.nr, 0),
    cells: d.members.flatMap((t) => t.cells), samples: d.members.reduce((a, t) => a + t.samples, 0),
    updated: Math.max(...d.members.map((t) => t.updated)), key: d.members[0].key, i: d.i,
  }));
  return { cells, sectors, sites, dirs, nrUsed, metres, kLow };
}

// Per site, the distance (true metres) to the nearest other site of the same operator; Infinity if none.
// Grid search in rings, stopping once no unvisited cell can be closer; identical to the brute-force minimum.
export function nearestSameOperator(rec, { brute = false } = {}) {
  const { sites, metres, kLow } = rec;
  const nn = new Float64Array(sites.length).fill(Infinity);
  for (let op = 0; op < OPS.length; op++) {
    const idx = sites.map((s, i) => i).filter((i) => sites[i].op === op);
    if (brute) {
      for (const i of idx) for (const j of idx) if (j !== i) { const d = metres(sites[i].x, sites[i].z, sites[j].x, sites[j].z); if (d < nn[i]) nn[i] = d; }
      continue;
    }
    if (idx.length < 2) continue;
    // ≈1.5 km cells: a few sites each in a city, many empty rings only for remote islands
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const i of idx) { const s = sites[i]; x0 = Math.min(x0, s.x); x1 = Math.max(x1, s.x); z0 = Math.min(z0, s.z); z1 = Math.max(z1, s.z); }
    const size = 1500 / kLow;
    const grid = new Grid(size);
    for (const i of idx) grid.add(i, sites[i].x, sites[i].z);
    const span = Math.ceil(Math.max(x1 - x0, z1 - z0) / size) + 2;
    for (const i of idx) {
      const s = sites[i], cx = Math.floor(s.x / size), cz = Math.floor(s.z / size);
      let best = Infinity;
      for (let r = 0; r <= span; r++) {
        // every point in ring r is at least (r − 1)·size planar units away (margin for rounding)
        if ((r - 1) * size * kLow > best * 1.000001) break;
        for (let ix = cx - r; ix <= cx + r; ix++) {
          const edge = ix === cx - r || ix === cx + r;
          for (let iz = cz - r; iz <= cz + r; iz += edge ? 1 : 2 * r) {
            const a = grid.cells.get(grid.key(ix, iz));
            if (a) for (const j of a) if (j !== i) { const d = metres(s.x, s.z, sites[j].x, sites[j].z); if (d < best) best = d; }
          }
        }
      }
      nn[i] = best;
    }
  }
  return nn;
}

// The arrays of the output, in the Kyoto cells.json layout. pos(x, z) and cellPos(cell) give the two
// coordinates written for a mast and for a measured cell centre.
export function serialize(rec, { pos, cellPos }) {
  const { cells, sites, dirs } = rec;
  const ym = (t) => { const d = new Date(t * 1000); return d.getUTCFullYear() * 100 + d.getUTCMonth() + 1; };
  const count = (f) => OPS.map((_, i) => cells.filter((c) => c.op === i && f(c)).length);
  let last = -Infinity;
  for (const c of cells) last = Math.max(last, c.updated);
  return {
    snapshot: new Date(last * 1000).toISOString().slice(0, 10),
    cells: { lte: count((c) => c.radio === 'LTE'), nr: count((c) => c.radio === 'NR'), legacy: count((c) => c.radio !== 'LTE' && c.radio !== 'NR') },
    // physical sites: [position, operator, eNodeB, first sector, sector count, TAC]
    sites: sites.map((s) => [...pos(s.x, s.z), s.op, s.enb, s.dirs[0].i, s.dirs.length, s.tac]),
    // sectors: [site, azimuth° (−1 unknown), centre offset m, carriers seen, 5G cells, LTE cells, reports, last seen YYYYMM, sector key]
    sectorFields: ['site', 'az', 'offset', 'layers', 'nr', 'cells', 'samples', 'updated', 'key'],
    sectors: dirs.map((t) => [t.site.i, t.az < 0 ? -1 : Math.round(t.az), Math.round(t.offset), t.layers.size, t.nr, t.cells.length, t.samples, ym(t.updated), t.key]),
    // eNodeBs feeding each site
    siteEnbs: sites.map((s) => [...s.enbs]),
    // the cell identities (LTE ECI) of each antenna, to match drive-test logs (src/rf/measure.js)
    sectorCells: dirs.map((t) => t.cells.map((c) => c.cell)),
    // measured cell centres, for checking the simulation: [position, sector]
    observed: dirs.flatMap((t) => t.cells.filter((c) => c.samples >= 3).map((c) => [...cellPos(c), t.i])),
  };
}

// the per-operator summary of a reconstruction
export function report(rec, log = console.log) {
  const { sites, dirs, nrUsed } = rec;
  OPS.forEach((o, i) => {
    const ss = sites.filter((s) => s.op === i), secs = ss.flatMap((s) => s.dirs);
    const hist = [1, 2, 3, 4, 5, 6].map((n) => ss.filter((s) => s.dirs.length === n).length).join('/');
    log(`  ${o.key.padEnd(9)} ${ss.length} sites, ${secs.length} antenna directions (sites with 1/2/3/4/5/6: ${hist}), azimuth known for ${Math.round((100 * secs.filter((t) => t.az >= 0).length) / secs.length)}%, multi-eNodeB sites ${ss.filter((s) => s.enbs.size > 1).length}`);
  });
  const offs = dirs.filter((t) => t.site.dirs.length >= 3).map((t) => t.offset).sort((a, b) => a - b);
  return { medianOffset: offs[offs.length >> 1], nrUsed };
}
