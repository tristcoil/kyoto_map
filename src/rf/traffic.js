// Traffic and cell load by time of day, from where people are: PLATEAU floor area by use (homes, business,
// schools and hospitals, industry; public/data/plateau-use.bin, 50 m grid) × the share of each kind of
// building occupied at that hour × how much mobile data a person moves at that hour.
//
// Per antenna, the load is the share of its radio resources in use: the traffic of the area it serves divided
// by the spectral efficiency where that traffic is (a user at the cell edge needs many more resource blocks per
// megabit than one near the mast). Absolute traffic per person, the operators' spectrum per site and their
// small cells are unknown, so the result is relative: a typical antenna (the median) is PEAK busy at its own
// busiest hour; busier ones more, up to 100 %. Operators add capacity where the traffic is, so the load varies
// less than the traffic between antennas: it grows with the square root of an antenna's peak traffic.
// The profiles are assumed weekday shapes: at home overnight, offices and schools by day, mobile data peaking
// over lunch and late in the evening as Japanese networks report. Tourists outdoors, stations and events are
// not in the model.

export const TRAFFIC = {
  layers: ['homes', 'business', 'education', 'industry'],
  // people per m² of floor area when the building is fully occupied: about 38 m² of home per resident
  // (housing survey), and densities for the rest that give Kyoto's day/night population ratio (~1.1)
  density: [1 / 38, 1 / 32, 1 / 45, 1 / 100],
  // share of that full occupancy present, by hour 0-23
  occupancy: [
    [0.97, 0.97, 0.97, 0.97, 0.97, 0.96, 0.93, 0.82, 0.62, 0.5, 0.47, 0.46, 0.48, 0.47, 0.46, 0.48, 0.53, 0.6, 0.68, 0.76, 0.84, 0.9, 0.94, 0.96],
    [0.08, 0.06, 0.05, 0.05, 0.05, 0.07, 0.12, 0.3, 0.65, 0.88, 0.95, 1, 0.95, 1, 0.98, 0.95, 0.92, 0.85, 0.72, 0.58, 0.45, 0.32, 0.2, 0.12],
    [0.04, 0.04, 0.04, 0.04, 0.04, 0.04, 0.06, 0.18, 0.75, 0.95, 1, 1, 0.9, 1, 1, 0.85, 0.55, 0.35, 0.2, 0.12, 0.08, 0.06, 0.05, 0.04],
    [0.15, 0.15, 0.15, 0.15, 0.15, 0.15, 0.2, 0.4, 0.9, 1, 1, 1, 0.85, 1, 1, 1, 0.95, 0.7, 0.4, 0.25, 0.2, 0.18, 0.17, 0.15],
  ],
  // mobile data per person present, relative to the busiest hour
  usage: [0.62, 0.42, 0.28, 0.2, 0.16, 0.18, 0.3, 0.5, 0.62, 0.58, 0.58, 0.62, 0.85, 0.72, 0.62, 0.62, 0.65, 0.72, 0.8, 0.86, 0.92, 0.97, 1, 0.86],
  peak: 0.4, // load of the median antenna at its own busiest hour
  spread: 0.5, // load ∝ (an antenna's peak traffic)^spread across antennas
  floor: 0.05, // reference signals and control channels are always on
};

// people present per 50 m cell at an hour (for the readout and the population totals)
export function people(use, hour) {
  const n = use.nx * use.nz, out = new Float32Array(n), h = ((Math.round(hour) % 24) + 24) % 24;
  for (let L = 0; L < 4; L++) {
    const k = TRAFFIC.density[L] * TRAFFIC.occupancy[L][h], g = use.layers[L];
    for (let i = 0; i < n; i++) out[i] += g[i] * k;
  }
  return out;
}

// the floor area each antenna serves, weighted by the resources a megabit needs there (1 / spectral
// efficiency), per use layer: demand[sector * 4 + layer]. px: the simulation pixels (RGBA float, see engine.js).
// Rows j0 … j1 − 1 of the map only, added to acc (the result for the rows before): calls over consecutive rows add
// the same numbers in the same order as one call over the map
export function sectorDemand(cov, px, se, j0 = 0, j1 = cov.H, acc = null) {
  const { W } = cov, use = cov.use, n = cov.secs.length;
  const demand = acc ? acc.demand : new Float64Array(n * 4);
  const r = use.cell / 10; // simulation pixels (10 m) per use cell side
  const share = 1 / (r * r);
  let unserved = acc ? acc.unserved : 0, served = acc ? acc.served : 0;
  for (let j = j0; j < j1; j++) {
    const uj = Math.floor(j / r);
    if (uj >= use.nz) continue;
    for (let i = 0; i < W; i++) {
      const k = (j * W + i) * 4;
      if (px[k] < -900) continue;
      const ui = Math.floor(i / r);
      if (ui >= use.nx) continue;
      const c = uj * use.nx + ui;
      const e = se(k);
      for (let L = 0; L < 4; L++) {
        const a = use.layers[L][c];
        if (!a) continue;
        if (e <= 0) { unserved += a * share; continue; }
        demand[(px[k + 1] % 4096) * 4 + L] += (a * share) / e;
        served += a * share;
      }
    }
  }
  return { demand, served, unserved };
}

// loads (0-1) of every antenna at an hour; also each antenna's busiest hour
export function loadsAt(demand, hour) {
  const n = demand.length / 4, T = TRAFFIC;
  const x = (j, h) => T.usage[h] * (demand[j * 4] * T.density[0] * T.occupancy[0][h] + demand[j * 4 + 1] * T.density[1] * T.occupancy[1][h]
    + demand[j * 4 + 2] * T.density[2] * T.occupancy[2][h] + demand[j * 4 + 3] * T.density[3] * T.occupancy[3][h]);
  const peak = new Float64Array(n), peakHour = new Uint8Array(n);
  for (let j = 0; j < n; j++) for (let h = 0; h < 24; h++) { const v = x(j, h); if (v > peak[j]) { peak[j] = v; peakHour[j] = h; } }
  const busy = [...peak].filter((v) => v > 0).sort((a, b) => a - b);
  const med = busy.length ? busy[busy.length >> 1] : 1;
  const h = ((Math.round(hour) % 24) + 24) % 24;
  const loads = new Float32Array(n);
  for (let j = 0; j < n; j++) {
    loads[j] = peak[j] > 0 ? Math.min(1, Math.max(T.floor, T.peak * (x(j, h) / peak[j]) * (peak[j] / med) ** T.spread)) : T.floor;
  }
  return { loads, peakHour };
}
