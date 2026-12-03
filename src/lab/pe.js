// A reference solver for the propagation lab: the parabolic equation (PE) in the vertical plane, solved by the
// split-step Fourier method. It is a full-wave method: it makes no ray or edge assumptions, so diffraction over
// any number of ridges or roofs, reflection from the ground, the curved Earth and absorption inside a canopy all
// come out of the same field computation. The lab compares the model's loss with it on the synthetic scenarios.
//
// Method (M. Levy, "Parabolic equation methods for electromagnetic wave propagation", IEE 2000, ch. 2-4, 9):
//   reduced field u(x, z) = √x · E · e^(−ikx), marching in range x:
//   u(x + Δx) = M(x) · F⁻¹{ e^(iΔx(√(k² − p²) − k)) · F{u(x)} }
//   - the wide-angle propagator (Feit–Fleck) is exact in a homogeneous medium at any angle
//   - M(x): refraction e^(ik·z/aₑ·Δx) (Earth flattening, aₑ = k-factor × 6371 km), absorption inside canopy
//     (γ dB/m), and the obstacles: the field is set to zero inside the ground and buildings (a perfectly
//     conducting, Dirichlet boundary: reflection coefficient −1, which real ground reaches at grazing incidence)
//   - the ground at z = 0 by odd extension (a sine transform), an absorbing taper at the top of the domain
//   - the source: a Gaussian beam (half-power width `beam`), its image below the ground
// The loss relative to free space comes from a second run of the same source without any ground (same grid,
// same beam), so the source normalisation and its pattern cancel: A = −20 log10 |u| / |u_free|.

const TAU = 2 * Math.PI;

// in-place iterative radix-2 FFT on separate real and imaginary arrays (length a power of two)
function fft(re, im, inv) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inv ? 1 : -1) * TAU) / len, wr = Math.cos(ang), wi = Math.sin(ang), half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
  if (inv) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

const nextPow2 = (v) => 2 ** Math.ceil(Math.log2(v));

// One PE march.
//   fMHz; hs: source height (m above the datum z = 0); beam: Gaussian half-power width (deg)
//   xMax, dx (m); zTop (m): top of the domain (the top quarter absorbs); dz (m, default λ/2: all angles)
//   ground(x): obstacle top (m above the datum) under range x — terrain plus buildings; null for none. With
//   freeSpace the domain runs from −Z to Z without a ground plane (obstacles still mask: the knife-edge test)
//   canopy(x): null or [bottom, top, γ dB/m] of a lossy layer at range x
//   ae: effective Earth radius (m), Infinity for a flat Earth
//   rx(x): receiver heights to read at range x, as an array of absolute heights (m)
//   every: read the receivers every `every` metres of range
// Returns { x: [...], a: [[...] per receiver] } with complex amplitudes as [re, im] pairs flattened, and the grid.
export function march({ fMHz, hs, beam = 40, xMax, dx = 2, zTop, dz = null, ground = null, canopy = null, ae = Infinity, rx, every = 10, freeSpace = false, onProgress = null }) {
  const lam = 299.792458 / fMHz, k = TAU / lam;
  dz = dz ?? 0.5 * lam;
  const N = nextPow2(Math.ceil(zTop / dz));
  const Z = N * dz;
  const M = 2 * N; // odd extension (ground) or a domain from −Z to Z (free space)
  const re = new Float64Array(M), im = new Float64Array(M);
  // the height of array index j
  const zOf = freeSpace ? (j) => (j - N) * dz : (j) => j * dz;
  // source: Gaussian beam of half-power width `beam`, w = √(2 ln 2) / (k sin(beam / 2))
  const w = Math.sqrt(2 * Math.LN2) / (k * Math.sin((beam * Math.PI) / 360));
  const g = (z) => Math.exp(-(z * z) / (w * w));
  if (freeSpace) for (let j = 0; j < M; j++) re[j] = g(zOf(j) - hs);
  else for (let j = 1; j < N; j++) { const z = j * dz; re[j] = g(z - hs) - g(z + hs); }
  // the free-space propagator in the wavenumber domain
  const pr = new Float64Array(M), pi = new Float64Array(M);
  for (let m = 0; m < M; m++) {
    const p = Math.abs((TAU * (m <= M / 2 ? m : m - M)) / (M * dz));
    if (p < k) { const ph = dx * (Math.sqrt(k * k - p * p) - k); pr[m] = Math.cos(ph); pi[m] = Math.sin(ph); }
    else { const a = Math.exp(-dx * Math.sqrt(p * p - k * k)); pr[m] = a * Math.cos(-k * dx); pi[m] = a * Math.sin(-k * dx); }
  }
  // the absorbing taper (top quarter; both ends for free space) and the refraction screen
  const taper = new Float64Array(M).fill(1);
  const z0a = 0.75 * Z;
  for (let j = 0; j < M; j++) {
    const a = Math.abs(zOf(j));
    if (a > z0a) taper[j] = 0.5 * (1 + Math.cos((Math.PI * (a - z0a)) / (Z - z0a)));
  }
  const refr = Number.isFinite(ae) ? (z) => (k * z * dx) / ae : null;
  const out = { x: [], a: [], N, dz, Z };
  let next = every;
  const steps = Math.ceil(xMax / dx);
  for (let s = 1; s <= steps; s++) {
    const x = s * dx;
    if (!freeSpace) { // odd extension
      re[0] = 0; im[0] = 0; re[N] = 0; im[N] = 0;
      for (let j = 1; j < N; j++) { re[M - j] = -re[j]; im[M - j] = -im[j]; }
    }
    fft(re, im, false);
    for (let m = 0; m < M; m++) { const a = re[m], b = im[m]; re[m] = a * pr[m] - b * pi[m]; im[m] = a * pi[m] + b * pr[m]; }
    fft(re, im, true);
    // the screens at the end of the step
    const top = ground ? ground(x) : -Infinity, cp = canopy ? canopy(x) : null;
    const jEnd = freeSpace ? M : N;
    for (let j = 0; j < jEnd; j++) {
      const z = zOf(j);
      let f = taper[j];
      if (z <= top) f = 0;
      if (cp && z > cp[0] && z < cp[1]) f *= 10 ** ((-cp[2] * dx) / 20);
      if (refr && f !== 0) {
        const ph = refr(z), c = Math.cos(ph), sn = Math.sin(ph), a = re[j], b = im[j];
        re[j] = f * (a * c - b * sn); im[j] = f * (a * sn + b * c);
      } else { re[j] *= f; im[j] *= f; }
    }
    if (x >= next - 1e-9) {
      next += every;
      const hs2 = rx(x), row = [];
      for (const h of hs2) {
        const fj = freeSpace ? h / dz + N : h / dz, j0 = Math.max(0, Math.min(M - 2, Math.floor(fj))), t = fj - j0;
        row.push(re[j0] * (1 - t) + re[j0 + 1] * t, im[j0] * (1 - t) + im[j0 + 1] * t);
      }
      out.x.push(x); out.a.push(row);
    }
    if (onProgress && s % 50 === 0) onProgress(s / steps);
  }
  return out;
}

// Loss relative to free space (dB) along range, for receivers `hr` metres above the obstacle top (or at the
// absolute heights rxAbs(x) returns). Two marches: with the ground and obstacles, and in free space.
//   opts: as march(), plus hr (m, default 1.5) or rxAbs(x) → [heights]
// Returns { x: [m], A: [[dB per receiver]], meta }
export function excessLoss(opts) {
  const { ground, hr = 1.5 } = opts;
  const rxAbs = opts.rxAbs ?? ((x) => [Math.max(0, ground ? ground(x) : 0) + hr]);
  const lam = 299.792458 / opts.fMHz;
  const t0 = Date.now();
  const withGround = march({ ...opts, rx: rxAbs, onProgress: opts.onProgress ? (p) => opts.onProgress(p / 2) : null });
  const free = march({ ...opts, ground: null, canopy: null, freeSpace: true, rx: rxAbs, onProgress: opts.onProgress ? (p) => opts.onProgress(0.5 + p / 2) : null });
  const A = withGround.x.map((_, i) => {
    const a = withGround.a[i], b = free.a[i], row = [];
    for (let r = 0; r < a.length; r += 2) {
      const ma = Math.hypot(a[r], a[r + 1]), mb = Math.hypot(b[r], b[r + 1]);
      row.push(-20 * Math.log10(Math.max(ma, 1e-30) / Math.max(mb, 1e-30)));
    }
    return row;
  });
  return { x: withGround.x, A, meta: { N: withGround.N, dz: withGround.dz, Z: withGround.Z, dx: opts.dx ?? 2, lam, ms: Date.now() - t0 } };
}

// A march described by plain arrays (so it can be posted to a worker): ground tops and the canopy layer sampled
// every `step` metres of range, heights relative to the datum. spec: { fMHz, hs, xMax, dx, zTop, step, top,
// cBot, cTop, gamma, rxRel, ae, every, beam }. rxRel: receiver heights above the terrain (array per sample) or
// a single height; terrain: the bare ground (for the receiver heights)
export function runSpec(spec, onProgress = null) {
  const at = (arr, x) => { const f = x / spec.step, i = Math.min(arr.length - 2, Math.max(0, Math.floor(f))), t = Math.min(1, Math.max(0, f - i)); return arr[i] * (1 - t) + arr[i + 1] * t; };
  const atMax = (arr, x) => { const f = x / spec.step, i = Math.min(arr.length - 1, Math.max(0, Math.round(f))); return arr[i]; };
  // 'reflect': the whole profile is a perfectly conducting surface (smooth ground: reflection coefficient −1 at
  // grazing). 'none': no ground plane, only what stands above the base level masks the field (the free-space
  // domain): the ground reflection is gone, as over rough ground or in the knife-edge theories
  const none = spec.groundMode === 'none';
  const ground = none ? (x) => { const t = atMax(spec.top, x); return t > (spec.base ?? 0) + 0.5 ? t : -Infinity; } : (x) => atMax(spec.top, x);
  const canopy = spec.cTop ? (x) => { const t = atMax(spec.cTop, x); return t > 0 ? [atMax(spec.cBot, x), t, spec.gamma] : null; } : null;
  const rxAbs = (x) => [at(spec.terrain, x) + spec.hr];
  return excessLoss({ fMHz: spec.fMHz, hs: spec.hs, xMax: spec.xMax, dx: spec.dx, zTop: spec.zTop, ground, canopy, ae: spec.ae ?? Infinity, rxAbs, every: spec.every, beam: spec.beam ?? 40, freeSpace: none, onProgress });
}

// The same solver in the horizontal plane, around one side of a building: a block from range x0 to x1 that covers
// everything on one side of the path out to w (m) across it, source and receivers on the path itself, no ground.
// The exact two-dimensional loss of going round a thick corner (both its corners), for the lab's 3D reference.
export function sideRun({ fMHz, xMax, dx, x0, x1, w, poly = null, side = 1, every, beam = 40 }, onProgress = null) {
  // with the footprint (poly), the block follows its true outline on this side; without it, a box of reach w
  const reach = poly ? (x) => polyReach(poly, side, x) : () => w;
  return excessLoss({ fMHz, hs: 0, xMax, dx, zTop: w + 160, freeSpace: true, ground: (x) => (x >= x0 && x <= x1 ? reach(x) : -Infinity), rxAbs: () => [0], every, beam, onProgress });
}
// the side runs for a line: one per side, or one used twice when the footprint is symmetric about the path
export function sideRuns(spec, onProgress = null) {
  const o = { fMHz: spec.fMHz, xMax: spec.xMax, dx: spec.dx, every: spec.every, ...spec.side };
  const left = sideRun({ ...o, side: 1 }, onProgress && ((p) => onProgress(spec.side.sym ? p : p / 2)));
  return { left, right: spec.side.sym ? left : sideRun({ ...o, side: -1 }, onProgress && ((p) => onProgress(0.5 + p / 2))) };
}
// how far a convex footprint [[range, offset], ...] (path frame) reaches across the path on one side (±1) at range x
export function polyReach(poly, side, x) {
  let best = -Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [xa, va] = poly[i], [xb, vb] = poly[(i + 1) % poly.length];
    if ((x - xa) * (x - xb) > 0) continue;
    best = Math.max(best, xa === xb ? Math.max(side * va, side * vb) : side * (va + ((vb - va) * (x - xa)) / (xb - xa)));
  }
  return best;
}
