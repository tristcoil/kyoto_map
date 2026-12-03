// Drive-test logs: the measurements that turn the simulation from plausible into calibrated.
//
// A log from an Android logging app (NetMonster, G-NetTrack, Network Cell Info, CellMapper's CSV export, or
// any CSV with similar columns) gives, per GPS fix: operator, serving cell identity (ECI), channel number
// (EARFCN / NR-ARFCN) and the measured RSRP. From that:
//   - the band of every cell seen (channel → band), so masts transmit only on bands they are known to carry;
//   - the error of the simulation along the route, and a calibration RSRP += a + b·log10(d) fitted by least
//     squares (two-fold cross-validated, so the improvement is not flattered by fitting the test data);
//   - how often the simulated best server is the measured serving cell's mast.

import { toX, toZ } from '../geo.js';

// ---------------------------------------------------------------- channel numbers → bands (3GPP TS 36.101, 38.104)
const LTE = [ // [band, first EARFCN, last, DL low edge MHz, our simulation band]
  [1, 0, 599, 2110, 'b1'], [3, 1200, 1949, 1805, 'b3'], [8, 3450, 3799, 925, 'b8'], [11, 4750, 4949, 1475.9, 'b11'],
  [18, 5850, 5999, 860, 'b19'], [19, 6000, 6149, 875, 'b19'], [21, 6450, 6599, 1495.9, 'b11'], [26, 8690, 9039, 859, 'b19'],
  [28, 9210, 9659, 758, 'b28'], [41, 39650, 41589, 2496, 'b41'], [42, 41590, 43589, 3400, 'b42'],
];
export function earfcnBand(n) {
  for (const [band, a, b, f0, key] of LTE) if (n >= a && n <= b) return { band: `Band ${band}`, key, f: f0 + 0.1 * (n - a) };
  return null;
}
export function nrarfcnBand(n) {
  const f = n < 600000 ? 0.005 * n : n < 2016667 ? 3000 + 0.015 * (n - 600000) : 24250.08 + 0.06 * (n - 2016667);
  const key = f > 4400 && f < 5000 ? 'n79' : f > 3300 && f < 4200 ? 'n78' : f > 700 && f < 800 ? 'b28' : f > 1800 && f < 1900 ? 'b3' : f > 2100 && f < 2200 ? 'b1' : null;
  return key ? { band: f > 3300 ? (f > 4400 ? 'n79' : 'n77/n78') : 'NR (DSS)', key, f } : null;
}

// ---------------------------------------------------------------- reading a log
const SYN = {
  lat: ['lat', 'latitude', 'gpslat', 'gpslatitude'],
  lon: ['lon', 'lng', 'long', 'longitude', 'gpslon', 'gpslongitude'],
  rsrp: ['rsrp', 'level', 'ltersrp', 'rsrpdbm', 'ssrsrp', 'nrrsrp', 'signal'],
  rsrq: ['rsrq', 'qual', 'quality', 'ssrsrq'],
  sinr: ['sinr', 'snr', 'rssnr', 'rssinr', 'sssinr'],
  arfcn: ['earfcn', 'arfcn', 'dlearfcn', 'nrarfcn', 'channel', 'dlarfcn'],
  eci: ['eci', 'ci', 'cellid', 'cid', 'cellidentity', 'nci'],
  enb: ['enb', 'node', 'enodeb', 'enbid', 'gnb'],
  pci: ['pci', 'psc'],
  mcc: ['mcc'], mnc: ['mnc'], plmn: ['operator', 'mccmnc', 'plmn', 'networkoperator'],
  tech: ['tech', 'technology', 'networktech', 'networktype', 'rat', 'type', 'networkmode', 'system'],
};
const OPS = { 10: 0, 50: 1, 51: 1, 52: 1, 53: 1, 54: 1, 5: 1, 20: 2, 0: 2, 11: 3 }; // MNC → docomo, au, SoftBank, Rakuten

// proj: where the map is (Kyoto by default): lon/lat → map metres, and the lon/lat box of plausible fixes [w, s, e, n]
export function parseLog(text, { toX: fx = toX, toZ: fz = toZ, box = [130, 30, 140, 40] } = {}) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) throw new Error('The file has no rows.');
  const delim = [',', ';', '\t'].map((d) => [d, lines[0].split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const head = lines[0].split(delim).map((h) => h.trim().replace(/^"|"$/g, '').toLowerCase().replace(/[^a-z0-9]/g, ''));
  const col = {};
  for (const [k, names] of Object.entries(SYN)) col[k] = head.findIndex((h) => names.includes(h));
  if (col.lat < 0 || col.lon < 0 || col.rsrp < 0) throw new Error('Expected at least latitude, longitude and RSRP (or "Level") columns.');
  const rows = [];
  let skipped = 0;
  for (const line of lines.slice(1)) {
    const v = line.split(delim).map((s) => s.trim().replace(/^"|"$/g, ''));
    const num = (k) => (col[k] >= 0 && v[col[k]] !== '' ? Number(v[col[k]]) : NaN);
    const lat = num('lat'), lon = num('lon'), rsrp = num('rsrp');
    if (!(lat > box[1] && lat < box[3] && lon > box[0] && lon < box[2]) || !(rsrp < -30 && rsrp > -160)) { skipped++; continue; }
    let mcc = num('mcc'), mnc = num('mnc');
    if (!(mnc >= 0) && col.plmn >= 0) {
      const p = String(v[col.plmn]).replace(/[^0-9]/g, '');
      if (p.length >= 5) { mcc = +p.slice(0, 3); mnc = +p.slice(3); }
    }
    const techRaw = col.tech >= 0 ? String(v[col.tech]).toUpperCase() : '';
    const arfcn = num('arfcn');
    const nr = /NR|5G/.test(techRaw) || arfcn >= 100000;
    let eci = num('eci');
    const enb = num('enb');
    if (!nr && eci >= 0 && eci < 256 && enb >= 0) eci = enb * 256 + eci; // logs that give eNB and local id apart
    const band = arfcn >= 0 ? (nr ? nrarfcnBand(arfcn) : earfcnBand(arfcn)) : null;
    rows.push({ lat, lon, x: fx(lon), z: fz(lat), mcc, mnc, op: mcc === 440 && OPS[mnc] !== undefined ? OPS[mnc] : -1, nr, eci, pci: num('pci'), arfcn, band, rsrp, rsrq: num('rsrq'), sinr: num('sinr') });
  }
  return { rows, skipped, columns: Object.fromEntries(Object.entries(col).filter(([, i]) => i >= 0).map(([k, i]) => [k, head[i]])) };
}

// ---------------------------------------------------------------- matching to the reconstructed antennas
// rows get `sector` (global antenna index) when their cell identity is known; antennas learn their bands
export function matchLog(rows, cells) {
  const byEci = new Map();
  cells.sectorCells.forEach((list, si) => {
    const op = cells.sites[cells.sectors[si][0]][2];
    for (const eci of list) byEci.set(`${op}:${eci}`, si);
  });
  const bands = new Map(); // antenna → Set of band keys
  let matched = 0;
  for (const r of rows) {
    r.sector = r.op >= 0 && r.eci >= 0 ? byEci.get(`${r.op}:${r.eci}`) ?? -1 : -1;
    if (r.sector < 0) continue;
    matched++;
    if (r.band) { if (!bands.has(r.sector)) bands.set(r.sector, new Set()); bands.get(r.sector).add(r.band.key); }
  }
  return { matched, bands };
}

// ---------------------------------------------------------------- comparing with a finished simulation
// cov: a Coverage whose last run is done (probe() reads it); only rows of that operator and band count (rows
// without an operator are taken to be from it: a log usually comes from one phone and one SIM). Points are
// compared with the nearest street-level value (drive tests are outdoors; GPS puts some fixes in buildings).
// The fit is always made against the uncorrected simulation; biasNow / rmseNow describe the run as shown.
export function compare(cov, rows) {
  const { op, band } = cov.params;
  const use = rows.filter((r) => (r.op === op || r.op < 0) && (!r.band || r.band.key === band) && !r.nr === !band.startsWith('n'));
  const pts = [];
  let same = 0, known = 0;
  for (const r of use) {
    const p = cov.probeOutdoor(r.x, r.z);
    if (!p || p.rsrp < -150) continue; // not simulated here, or out of every antenna's reach
    // the 3D distance to the serving antenna, as the shader applies the correction
    const d = Math.max(1, Math.hypot(p.server.x - r.x, p.server.z - r.z, p.server.hAg - 1.5));
    const pred = p.rsrp - (cov.cal?.a || 0) - (cov.cal?.b || 0) * Math.log10(d); // without the current correction
    if (r.sector >= 0) { known++; if (cov.cells.sectors[r.sector][0] === p.server.site) same++; }
    pts.push({ e: r.rsrp - pred, now: r.rsrp - p.rsrp, ld: Math.log10(d), sameSite: r.sector >= 0 && cov.cells.sectors[r.sector][0] === p.server.site });
  }
  if (pts.length < 10) return { n: pts.length, error: 'Fewer than 10 points of this operator and band on the simulated map.' };
  // fit on the points where the simulation picks the measured serving mast (when serving cells are known)
  const fitPts = known >= 20 ? pts.filter((p) => p.sameSite) : pts;
  const fit = (ps) => {
    const n = ps.length, mx = ps.reduce((s, p) => s + p.ld, 0) / n, my = ps.reduce((s, p) => s + p.e, 0) / n;
    const sxx = ps.reduce((s, p) => s + (p.ld - mx) ** 2, 0), sxy = ps.reduce((s, p) => s + (p.ld - mx) * (p.e - my), 0);
    // a distance slope only when the route spans enough distances; else a plain offset
    const b = n >= 30 && sxx / n > 0.02 ? Math.max(-15, Math.min(15, sxy / sxx)) : 0;
    return { a: my - b * mx, b };
  };
  const rms = (ps, f) => Math.sqrt(ps.reduce((s, p) => s + (p.e - (f ? f.a + f.b * p.ld : 0)) ** 2, 0) / ps.length);
  const all = fit(fitPts);
  // two-fold cross-validation along the log (first half fits, second half tests, and back)
  const h = fitPts.length >> 1, A = fitPts.slice(0, h), B = fitPts.slice(h);
  const cv = Math.sqrt((rms(B, fit(A)) ** 2 * B.length + rms(A, fit(B)) ** 2 * A.length) / fitPts.length);
  const mean = pts.reduce((s, p) => s + p.e, 0) / pts.length;
  // against the run as it is (with its correction, if one is applied)
  const biasNow = pts.reduce((s, p) => s + p.now, 0) / pts.length, rmseNow = Math.sqrt(pts.reduce((s, p) => s + p.now * p.now, 0) / pts.length);
  return {
    n: pts.length, fitN: fitPts.length, bias: mean, rmseBefore: rms(pts, null), rmseAfter: rms(fitPts, all), rmseCv: cv,
    a: all.a, b: all.b, serverKnown: known, serverSame: known ? same / known : null, corrected: !!(cov.cal?.a || cov.cal?.b), biasNow, rmseNow,
  };
}
