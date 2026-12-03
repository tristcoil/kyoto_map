// The propagation lab's synthetic worlds. Each one isolates a mechanism of the radio model (free space, the
// ground, one ridge, several ridges, a rounded hill, the curved Earth, one building, rows of buildings, a city
// grid, indoor receivers, a forest) so that the simulation's result can be compared with a reference that is
// known to be right for that geometry (src/lab/reference.js, src/lab/pe.js).
//
// A scenario: { id, group, title, short, about (html), extent [x0, z0, x1, z1] (m; x east, z south), grid (map
// cell, m), cell (clutter cell, m), demCell (terrain cell, m), band (default), params (adjustable values),
// make(p) → geometry, camera }. make(p) returns:
//   ground(x, z) → terrain height (m above sea level)
//   buildings: [{ x, z, w, d, a, h }]  centre, size along x and z (m), rotation (rad), height above ground (m)
//   trees: [{ x, z, w, d, h, shape }]   canopy patches ('rect' or 'disc'), top of the crowns above ground (m)
//   sites: [{ x, z, h, az, tilt, ... }] antenna above ground (m), azimuth (deg from north, null: omni),
//                                       downtilt (deg); band defaults for power, gain and beamwidths
//   lines: [{ id, name, site, to: [x, z], outdoor }]  analysis lines from a site's foot to a point
//   edges: [{ x, z, top }]             obstacle crests for the closed-form edge references (top: m above sea)
//   refs: which references the analysis draws, and their settings
// Values are plain JS so the same file runs in the browser and in Node (scripts/rf-validate.mjs).

const BASE = 40; // ground level of the flat worlds (m above sea level)
const flat = () => BASE;
// a straight ridge across the map (north-south) with a triangular or rounded cross-section
// the relief of the city-relief scenario (x only: it runs north–south across the whole map): an embankment (a 10 m
// top, 1:1 slopes) in the street at x = 500, a river (a 50 m bed, 1:1 banks) at x = 900, a cos² ridge 300 m wide
// at x = 1250. clear(x, half): whether a building of that half-width at x would stand on any of them
export function reliefOf(p) {
  const emb = { x: 500, h: p.He, half: 5 + p.He }, riv = { x: 900, d: p.Dr, half: 25 + p.Dr }, rdg = { x: 1250, h: p.Hh, half: 150 };
  const ground = (x, withEmb = true) => {
    let g = 0;
    if (withEmb && emb.h > 0) g += emb.h * Math.min(1, Math.max(0, (emb.half - Math.abs(x - emb.x)) / emb.h));
    if (riv.d > 0) g -= riv.d * Math.min(1, Math.max(0, (riv.half - Math.abs(x - riv.x)) / riv.d));
    if (rdg.h > 0 && Math.abs(x - rdg.x) < rdg.half) g += rdg.h * Math.cos((Math.PI * (x - rdg.x)) / (2 * rdg.half)) ** 2;
    return g;
  };
  const clear = (x, half) => Math.abs(x - emb.x) < half + emb.half + 2 || Math.abs(x - riv.x) < half + riv.half + 5 || Math.abs(x - rdg.x) < half + rdg.half;
  return { ground, clear, emb, riv, rdg, spec: { emb, riv, rdg } };
}
const triRidge = (xc, H, half) => (x) => Math.max(0, H * (1 - Math.abs(x - xc) / half));
const cosHill = (xc, H, width) => (x) => (Math.abs(x - xc) < width / 2 ? H * Math.cos((Math.PI * (x - xc)) / width) ** 2 : 0);
// a seeded random generator (mulberry32), for the city's building heights
function rng(seed) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export const GROUPS = [['basics', 'Basics'], ['terrain', 'Terrain'], ['buildings', 'Buildings'], ['vegetation', 'Vegetation']];

export const SCENARIOS = [
  // ------------------------------------------------------------------------------------------ basics
  {
    id: 'open-field', group: 'basics', title: 'Open flat ground', short: 'Free space and the ground reflection',
    about: `<p>One antenna 30 m above a flat, empty plain. Nothing blocks the signal, so the only physics left is the
      spreading of the wave (free space) and its <b>reflection from the ground</b>, which adds to or cancels the direct
      ray depending on the path difference.</p>
      <p>Theory: the two rays interfere in lobes out to about 4πh<sub>t</sub>h<sub>r</sub>/λ (≈ 4 km at 2.1 GHz), after
      which the loss grows 40 dB per decade of distance instead of 20. The simulation has no reflected ray: it should
      sit on free space, and the gap to the two-ray curve is the ground's effect it leaves out.</p>`,
    extent: [-500, -1500, 5500, 1500], band: 'b1',
    params: { hs: { label: 'Antenna height', unit: 'm', min: 10, max: 60, step: 1, value: 30 } },
    make: (p) => ({
      ground: flat, buildings: [], trees: [],
      sites: [{ x: 0, z: 0, h: p.hs, az: 90, tilt: 2 }],
      lines: [{ id: 'east', name: 'Along the beam', site: 0, to: [5500, 0] }],
      refs: { pe: true, twoRay: true, rma: true },
    }),
    camera: { target: [2200, 0], dist: 6200, polar: 52, az: -30 },
  },
  {
    id: 'antenna', group: 'basics', title: 'Sector antenna and tilt', short: 'The antenna pattern on flat ground',
    about: `<p>A three-sector site, 30 m up, tilted down 6°, over flat ground. Without obstacles the map shows only the
      <b>antenna pattern</b> (3GPP TR 36.814: 70° horizontal beamwidth, 25 dB front-to-back, the band's vertical beamwidth)
      and free-space spreading.</p>
      <p>Look for the bright ring where the main beam meets the ground (h / tan(tilt) ≈ 270 m), the weaker area under
      the mast, and the borders between sectors. Along the beam the simulation must equal free space plus the
      pattern exactly: this checks the antenna part of the link budget.</p>`,
    extent: [-1500, -1500, 1500, 1500], band: 'b1',
    params: {
      tilt: { label: 'Downtilt', unit: '°', min: 0, max: 15, step: 0.5, value: 6 },
      hs: { label: 'Antenna height', unit: 'm', min: 10, max: 60, step: 1, value: 30 },
    },
    make: (p) => ({
      ground: flat, buildings: [], trees: [],
      sites: [90, 210, 330].map((az) => ({ x: 0, z: 0, h: p.hs, az, tilt: p.tilt })),
      lines: [{ id: 'bore', name: 'Boresight of sector 1', site: 0, to: [1500, 0] }],
      refs: { pattern: true },
    }),
    camera: { target: [0, 0], dist: 3600, polar: 40, az: -20 },
  },
  // ------------------------------------------------------------------------------------------ terrain
  {
    id: 'knife-edge', group: 'terrain', title: 'A single sharp ridge', short: 'Knife-edge diffraction',
    about: `<p>A long, steep ridge (40 m, slopes 2:1) between the antenna and the receivers: the textbook <b>knife edge</b>.
      Behind it the signal survives only by diffraction over the crest.</p>
      <p>References: the exact Fresnel–Kirchhoff knife edge (free space around the edge), and the parabolic equation,
      which also includes the ground on both sides. The simulation uses ITU-R P.526's Bullington construction with its
      <b>tapered correction</b> (up to 10 dB added for real terrain), so it is expected to be pessimistic for an ideal
      edge. The crest stands on a sample of the 5 m terrain grid, so the simulation, the parabolic equation and the
      closed forms all see the same 40 m.</p>`,
    extent: [-1302.5, -1200, 2697.5, 1200], band: 'b1',
    params: { H: { label: 'Ridge height', unit: 'm', min: 10, max: 80, step: 1, value: 40 } },
    make: (p) => {
      // the crest on a sample of the 5 m terrain grid (centres at −1300 + 5i), so that the simulation, the parabolic
      // equation (both read the gridded terrain) and the closed forms see the same crest height
      const r = triRidge(0, p.H, p.H / 2);
      return {
        ground: (x) => BASE + r(x), buildings: [], trees: [],
        sites: [{ x: -1000, z: 0, h: 25, az: 90, tilt: 0 }],
        lines: [{ id: 'east', name: 'Across the ridge', site: 0, to: [2697.5, 0] }],
        edges: [{ x: 0, z: 0, top: BASE + p.H }],
        refs: { pe: true, knife: true },
      };
    },
    camera: { target: [500, 0], dist: 4200, polar: 58, az: -35, exag: 3 },
  },
  {
    id: 'two-ridges', group: 'terrain', title: 'Two ridges', short: 'Multiple diffraction',
    about: `<p>Two parallel ridges, 35 m and 45 m, 700 m apart. The signal diffracts over both, and the loss of the pair is
      more than either edge alone but less than their sum.</p>
      <p>References: the parabolic equation (exact for this geometry) and the classic multiple-edge constructions:
      Deygout (tends to overestimate), Epstein–Peterson, and plain Bullington (one equivalent edge, known to
      underestimate). The simulation's Bullington with the tapered correction lands above all three: its correction
      is fitted to real terrain, and it is pessimistic for ideal sharp edges (findings F5).</p>`,
    extent: [-1302.5, -1200, 3197.5, 1200], band: 'b1',
    params: {
      H1: { label: 'First ridge', unit: 'm', min: 10, max: 80, step: 1, value: 35 },
      H2: { label: 'Second ridge', unit: 'm', min: 10, max: 80, step: 1, value: 45 },
    },
    make: (p) => {
      const a = triRidge(0, p.H1, p.H1 / 2), b = triRidge(700, p.H2, p.H2 / 2); // crests on terrain samples
      return {
        ground: (x) => BASE + Math.max(a(x), b(x)), buildings: [], trees: [],
        sites: [{ x: -1000, z: 0, h: 25, az: 90, tilt: 0 }],
        lines: [{ id: 'east', name: 'Across both ridges', site: 0, to: [3197.5, 0] }],
        edges: [{ x: 0, z: 0, top: BASE + p.H1 }, { x: 700, z: 0, top: BASE + p.H2 }],
        refs: { pe: true, multi: true },
      };
    },
    camera: { target: [900, 0], dist: 4600, polar: 58, az: -35, exag: 3 },
  },
  {
    id: 'rounded-hill', group: 'terrain', title: 'A rounded hill', short: 'Diffraction over a smooth crest',
    about: `<p>A broad, smooth hill (80 m high, 800 m across). A rounded crest diffracts less efficiently than a sharp
      one, so the loss is higher than the knife edge of the same height.</p>
      <p>References: the parabolic equation and ITU-R P.526 §4.2 for a single rounded obstacle (knife edge plus a
      curvature term from the crest's radius). The simulation's tapered correction is the part of P.526 that stands
      in for this extra loss on real terrain.</p>`,
    extent: [-1800, -1200, 3000, 1200], band: 'b1',
    params: { H: { label: 'Hill height', unit: 'm', min: 20, max: 150, step: 5, value: 80 } },
    make: (p) => {
      const W = 800, hill = cosHill(0, p.H, W);
      return {
        ground: (x) => BASE + hill(x), buildings: [], trees: [],
        sites: [{ x: -1500, z: 0, h: 25, az: 90, tilt: 0 }],
        lines: [{ id: 'east', name: 'Over the hill', site: 0, to: [3000, 0] }],
        edges: [{ x: 0, z: 0, top: BASE + p.H, R: (W * W) / (2 * Math.PI * Math.PI * p.H) }],
        refs: { pe: true, knife: true, rounded: true },
      };
    },
    camera: { target: [600, 0], dist: 4600, polar: 56, az: -35, exag: 2.5 },
  },
  {
    id: 'valley', group: 'terrain', title: 'A mountain valley', short: 'A basin like Kyoto’s',
    about: `<p>A valley floor with ridges rising 200 m on both sides and lower land beyond, like the edges of the Kyoto
      basin. The antenna stands on the valley floor and points east, up the slope.</p>
      <p>The slope facing the antenna is lit well (it tilts towards the beam); the far side of the ridge falls into a
      deep shadow; the plain beyond recovers slowly with distance. The parabolic equation along the beam is the
      reference for the whole profile.</p>`,
    extent: [-3000, -2000, 3000, 2000], band: 'b1',
    params: { H: { label: 'Ridge height', unit: 'm', min: 50, max: 400, step: 10, value: 200 } },
    make: (p) => {
      const prof = (x) => {
        const a = Math.abs(x);
        if (a < 600) return 0;
        if (a < 1400) return p.H * (0.5 - 0.5 * Math.cos((Math.PI * (a - 600)) / 800));
        if (a < 2300) return p.H - (p.H - 50) * (0.5 - 0.5 * Math.cos((Math.PI * (a - 1400)) / 900));
        return 50;
      };
      return {
        ground: (x, z) => BASE + prof(x + 120 * Math.sin(z / 700)) * (1 + 0.12 * Math.sin(z / 330 + x / 900)),
        buildings: [], trees: [],
        sites: [{ x: 0, z: 0, h: 30, az: 90, tilt: 0 }],
        lines: [{ id: 'east', name: 'Up the slope and over', site: 0, to: [3000, 0] }],
        refs: { pe: true },
      };
    },
    camera: { target: [400, 0], dist: 7000, polar: 55, az: -25, exag: 1.5 },
  },
  {
    id: 'horizon', group: 'terrain', title: 'Over the horizon', short: 'The curved Earth',
    about: `<p>A 40 km stretch of flat sea. The Earth's curvature (effective radius 4/3 × 6371 km for the standard
      atmosphere) hides a 1.5 m receiver from a 30 m antenna beyond about 28 km.</p>
      <p>The simulation's terrain step includes ITU-R P.526's smooth spherical-Earth diffraction. The parabolic equation
      with the same Earth radius is the reference. Within the horizon both should follow the ground reflection
      only loosely (the simulation keeps no reflected ray); beyond it the loss must grow by tens of dB.</p>`,
    extent: [-1000, -2000, 41000, 2000], grid: 50, cell: 20, demCell: 50, band: 'b28',
    params: { hs: { label: 'Antenna height', unit: 'm', min: 10, max: 100, step: 5, value: 30 } },
    make: (p) => ({
      ground: () => 0, buildings: [], trees: [],
      sites: [{ x: 0, z: 0, h: p.hs, az: 90, tilt: 0 }],
      lines: [{ id: 'east', name: 'Out to sea', site: 0, to: [41000, 0] }],
      refs: { pe: true, twoRay: true, earth: true },
    }),
    camera: { target: [16000, 0], dist: 30000, polar: 62, az: -20 },
  },
  // ------------------------------------------------------------------------------------------ buildings
  {
    id: 'single-building', group: 'buildings', title: 'One tall building', short: 'A building’s shadow, in 2D and 3D',
    about: `<p>A 45 m tower, 30 m wide and deep, 400 m in front of a 25 m antenna. Behind it the signal comes over the
      roof and, in reality, <b>around its sides</b>. Turn it to see a pointed silhouette (one corner each side) instead
      of a flat one (two corners). Raise a <b>ridge before it</b> to see two edges in a row: Bullington’s single edge
      merges them, ITU-R P.526-16 §4.3 takes the second against the first (compare with the exact solution; the side
      paths are not traced behind a ridge in the reference).</p>
      <p>The simulation traces each path in the vertical plane, over the roof. For the building that obstructs it most
      it also goes round both sides, as ITU-R P.526-16 §5.1 does for a finite-width obstacle: the building's silhouette
      seen from above (its reach across the path at up to 9 cross-sections), Deygout's method over those corners, the
      terrain and buildings under each way round, and the three paths added as powers. The main reference is the
      exact 2D solution in each plane, over the roof and round each side of the solid building, added as powers. For
      contrast: the thin-screen answers (P.526 §5.1 and the 3D Kirchhoff screen) and the vertical-plane answers alone
      (the knife edge and the parabolic equation, as for a building infinitely wide).</p>`,
    extent: [-700, -800, 1700, 800], band: 'b1',
    params: {
      H: { label: 'Building height', unit: 'm', min: 10, max: 120, step: 5, value: 45 },
      W: { label: 'Building width', unit: 'm', min: 10, max: 200, step: 5, value: 30 },
      rot: { label: 'Rotation', unit: '°', min: 0, max: 90, step: 5, value: 0 },
      Hr: { label: 'Ridge before it', unit: 'm', min: 0, max: 60, step: 5, value: 0 },
    },
    make: (p) => ({
      // a ridge (1:1 slopes) half-way between the antenna and the building, its crest on a terrain sample
      ground: p.Hr > 0 ? (x) => BASE + triRidge(-202.5, p.Hr, p.Hr)(x) : flat, buildings: [{ x: 0, z: 0, w: 30, d: p.W, a: (p.rot * Math.PI) / 180, h: p.H }], trees: [],
      sites: [{ x: -400, z: 0, h: 25, az: 90, tilt: 0 }],
      lines: [{ id: 'east', name: 'Behind the building', site: 0, to: [1700, 0], outdoor: true }],
      edges: [{ x: 0, z: 0, top: BASE + p.H, width: p.W, depth: 30 }],
      refs: { pe: true, knife: true, screen3d: true },
    }),
    camera: { target: [300, 0], dist: 2400, polar: 55, az: -40 },
  },
  {
    id: 'rows', group: 'buildings', title: 'Rows of houses', short: 'Multiple rooftop diffraction',
    about: `<p>Endless rows of 12 m terraced houses, 15 m deep, with 25 m streets between them; the antenna stands 18 m
      above the roofs. This is the geometry of the Walfisch–Bertoni and Ikegami models behind COST-231: the wave
      diffracts over every row and finally down into the street.</p>
      <p>References: the parabolic equation over the rows (exact in the vertical plane), ITU-R P.1411-13's over-rooftop
      model (this geometry is its home ground), 3GPP UMa NLoS, and COST-231 Walfisch–Ikegami (whose rooftop-to-street
      constant is known to be 8.7 dB optimistic). In the simulation one Bullington edge stands in for all the rows, and its urban scattering floor
      (3GPP UMa NLoS) is power-summed with it: the analysis shows which of the two decides.</p>`,
    extent: [-300, -1000, 3000, 1000], band: 'b1',
    params: {
      H: { label: 'Roof height', unit: 'm', min: 6, max: 30, step: 1, value: 12 },
      hs: { label: 'Antenna height', unit: 'm', min: 10, max: 60, step: 1, value: 30 },
    },
    make: (p) => {
      const buildings = [];
      for (let x = 60; x < 3000; x += 40) buildings.push({ x: x + 7.5, z: 0, w: 15, d: 2000, a: 0, h: p.H });
      return {
        ground: flat, buildings, trees: [],
        sites: [{ x: 0, z: 0, h: p.hs, az: 90, tilt: 2 }],
        lines: [{ id: 'east', name: 'Across the rows (streets only)', site: 0, to: [3000, 0], outdoor: true }],
        refs: { pe: true, wi: { hRoof: p.H, w: 25, b: 40, phi: 90, p1411: true, x0: 60 }, uma: true },
      };
    },
    camera: { target: [500, 0], dist: 1500, polar: 60, az: -40 },
  },
  {
    id: 'grid-city', group: 'buildings', title: 'City blocks', short: 'A street grid in three dimensions',
    about: `<p>A grid of 80 m blocks and 20 m streets, buildings 8–40 m tall, with a three-sector site on a 40 m roof in
      the middle. Streets that run away from the site stay in line of sight; everywhere else the signal comes over
      roofs, around corners or by scattering.</p>
      <p>No closed form exists for a real city, so the reference here is statistical: the 3GPP TR 38.901 urban macro
      model (median and spread), COST-231 Hata and Walfisch–Ikegami. The cloud of simulated street-level losses
      against distance should straddle their medians with a spread close to the 6–8 dB measured in real cities.</p>`,
    extent: [-1500, -1500, 1500, 1500], band: 'b1',
    params: {
      hMax: { label: 'Tallest buildings', unit: 'm', min: 12, max: 80, step: 2, value: 40 },
      seed: { label: 'City layout', unit: '', min: 1, max: 20, step: 1, value: 7 },
    },
    make: (p) => {
      const R = rng(p.seed), buildings = [];
      for (let bx = -1500; bx < 1500; bx += 100) for (let bz = -1500; bz < 1500; bz += 100) {
        // four buildings per block, the corners of an 80 m block with a courtyard
        for (const [ox, oz] of [[20, 20], [60, 20], [20, 60], [60, 60]]) {
          if (R() < 0.12) continue; // an empty lot
          const h = 8 + (p.hMax - 8) * R() ** 2;
          buildings.push({ x: bx + 10 + ox, z: bz + 10 + oz, w: 34 + 6 * R(), d: 34 + 6 * R(), a: 0, h });
        }
      }
      // the site's own building in the middle
      buildings.push({ x: 30, z: 30, w: 38, d: 38, a: 0, h: 40 });
      return {
        ground: flat, buildings, trees: [],
        // the mast on the corner of its roof, over a crossing: the streets east and south of it stay in sight
        sites: [30, 150, 270].map((az) => ({ x: 14, z: 14, h: 46, az, tilt: 4 })),
        lines: [
          { id: 'street', name: 'Along a street (line of sight)', site: 0, from: [14, 0], to: [1490, 0], outdoor: true, los: true },
          { id: 'diag', name: 'Diagonally across blocks', site: 0, to: [1100, -1100], outdoor: true },
        ],
        refs: { uma: true, hata: true, wi: { hRoof: 20, w: 20, b: 50, phi: 45 }, cloud: true },
      };
    },
    camera: { target: [0, 0], dist: 2600, polar: 50, az: -30 },
  },
  {
    id: 'city-relief', group: 'buildings', title: 'Relief in the city', short: 'An embankment, a river and a ridge among the blocks',
    about: `<p>The city blocks again, crossed by three kinds of relief: a <b>railway embankment</b> (6 m) in a street 500 m
      from the site, a sunken <b>river</b> (5 m deep, 60 m wide) at 900 m, and a <b>ridge</b> (40 m) at 1.1–1.4 km with
      the city continuing behind it. The embankment and the river are below the roofs; the ridge is above them.</p>
      <p>Relief below the roofs blocks the direct path, but not the scattered field from the buildings around the
      receiver; relief above them shadows those buildings too. ITU-R P.2108 §3.1 (the same method as P.1812 §4.7)
      computes the path to the representative clutter height and adds the local clutter loss on top. The simulation
      takes its large-scale terrain loss the same way, to the receiver raised to the local roof height, and treats
      the rest like a building's shadow. References: the same city without relief plus what P.2108's construction
      says the relief adds (its terrain loss to roof height), and P.2108 §3.1 itself (terrain to the roofs + the
      clutter loss A<sub>h</sub>, defined to 3 GHz). The embankment can also be put in the building raster: the same
      block should give the same answer.</p>`,
    extent: [-1500, -1500, 2500, 1500], band: 'b1',
    params: {
      He: { label: 'Embankment height', unit: 'm', min: 0, max: 15, step: 1, value: 6 },
      Dr: { label: 'River depth', unit: 'm', min: 0, max: 10, step: 1, value: 5 },
      Hh: { label: 'Ridge height', unit: 'm', min: 0, max: 100, step: 5, value: 40 },
      embAs: { label: 'Embankment in', options: [['terrain', 'the terrain raster'], ['building', 'the building raster']], value: 'terrain' },
    },
    make: (p) => {
      const R = rng(7), buildings = [];
      const relief = reliefOf(p);
      for (let bx = -1500; bx < 2500; bx += 100) for (let bz = -1500; bz < 1500; bz += 100) {
        for (const [ox, oz] of [[20, 20], [60, 20], [20, 60], [60, 60]]) {
          const skip = R() < 0.12, h = 8 + 32 * R() ** 2, w = 34 + 6 * R(), d = 34 + 6 * R();
          const x = bx + 10 + ox, z = bz + 10 + oz;
          if (skip || relief.clear(x, w / 2)) continue; // no buildings on the embankment, the river or the ridge
          buildings.push({ x, z, w, d, a: 0, h });
        }
      }
      buildings.push({ x: 30, z: 30, w: 38, d: 38, a: 0, h: 40 });
      // the embankment as a building block instead: the same cross-section area (a 10 m top, 1:1 slopes)
      if (p.embAs === 'building' && p.He > 0) buildings.push({ x: relief.emb.x, z: 0, w: 10 + p.He, d: 3000, a: 0, h: p.He });
      return {
        ground: (x) => BASE + relief.ground(x, p.embAs !== 'building'), buildings, trees: [],
        sites: [30, 150, 270].map((az) => ({ x: 14, z: 14, h: 46, az, tilt: 4 })),
        lines: [
          { id: 'street', name: 'Along the site’s street, across the relief', site: 0, from: [14, 0], to: [2490, 0], outdoor: true },
          { id: 'parallel', name: 'Along a parallel street (no line of sight)', site: 0, from: [14, 100], to: [2490, 100], outdoor: true },
        ],
        refs: { uma: true, relief: { ...relief.spec, p }, cloud: false },
      };
    },
    camera: { target: [700, 0], dist: 3200, polar: 52, az: -35, exag: 2 },
  },
  {
    id: 'indoor', group: 'buildings', title: 'Into buildings', short: 'Building entry and indoor depth',
    about: `<p>Three 15 m buildings, 10 m, 30 m and 80 m deep, facing a 25 m antenna 300 m away. A phone indoors loses
      the wall's penetration loss and about 0.5 dB per metre inside (3GPP TR 38.901 §7.4.3).</p>
      <p>The simulation adds two ways in as powers: through the building from the wall the path enters (0.5 dB per
      metre, the building never an obstacle to its own receiver), or in from the street at the nearest exterior wall,
      which decides on the shadow side of a deep building. 3GPP's model is defined within 25 m of the wall.</p>`,
    extent: [-600, -600, 600, 600], band: 'b1',
    params: { bel: { label: 'Building type', options: [['low', 'Traditional (low loss)'], ['high', 'Thermal glass (high loss)']], value: 'low' } },
    make: () => ({
      ground: flat,
      // 120 m wide along z, so that the slanted lines from the antenna enter through the front wall
      buildings: [{ x: 5, z: -200, w: 10, d: 120, a: 0, h: 15 }, { x: 15, z: 0, w: 30, d: 120, a: 0, h: 15 }, { x: 40, z: 200, w: 80, d: 120, a: 0, h: 15 }],
      trees: [],
      sites: [{ x: -300, z: 0, h: 25, az: 90, tilt: 3 }],
      lines: [{ id: 'deep', name: 'Into the 80 m building', site: 0, to: [100, 200] }, { id: 'mid', name: 'Into the 30 m building', site: 0, to: [100, 0] }],
      refs: { o2i: true },
    }),
    camera: { target: [0, 0], dist: 1300, polar: 52, az: -45 },
  },
  // ------------------------------------------------------------------------------------------ vegetation
  {
    id: 'forest', group: 'vegetation', title: 'A forest belt', short: 'Through the trees, or over them',
    about: `<p>A 300 m belt of 15 m trees across the path. Inside the forest the signal is absorbed and scattered by
      leaves and branches; behind a deep forest most of it arrives <b>over the canopy</b> by diffraction instead.</p>
      <p>The simulation applies Weissberger's foliage loss to the length of the ray inside the crowns (capped at 400 m)
      and also takes the path over the crowns (Bullington with the canopy as an obstacle), combining the two as a
      union (close to the smaller loss, never more than 3 dB below it). The earlier through-only model can be chosen
      below for comparison. References: the parabolic equation with the canopy as an absorbing layer (both the
      through and the over-the-top paths), and ITU-R P.833 for the receivers inside the wood, the case its equation
      is for (its Mulhouse constants were measured at 0.9–2.2 GHz).</p>`,
    extent: [-1000, -1000, 2000, 1000], band: 'b1',
    params: {
      depth: { label: 'Forest depth', unit: 'm', min: 20, max: 800, step: 10, value: 300 },
      th: { label: 'Tree height', unit: 'm', min: 6, max: 25, step: 1, value: 15 },
      canopy: { label: 'Foliage model', options: [['1', 'Through or over the canopy (current)'], ['0', 'Through the crowns only (before the fix)']], value: '1' },
    },
    make: (p) => ({
      ground: flat, buildings: [],
      trees: [{ x: p.depth / 2, z: 0, w: p.depth, d: 2000, h: p.th, shape: 'rect' }],
      sites: [{ x: -800, z: 0, h: 25, az: 90, tilt: 1 }],
      lines: [{ id: 'east', name: 'Through the forest', site: 0, to: [2000, 0] }],
      refs: { pe: true, foliage: { x0: 0, x1: p.depth, top: p.th } },
    }),
    camera: { target: [300, 0], dist: 2600, polar: 56, az: -35 },
  },
];

// ------------------------------------------------------------------------------------------ the sandbox
// One path with one of everything: a ridge, a building and a stand of trees between a sector antenna and the
// receivers. Every input of the model is a slider; the map and the equations follow.
export const SANDBOX = {
  id: 'sandbox', group: 'sandbox', title: 'Equation sandbox', short: 'Every equation, live',
  about: `<p>A sector antenna looks east over a ridge, a building and a stand of trees. Change any input of the model and
    the map is recomputed; click anywhere to trace that path and see every equation with its numbers.</p>`,
  extent: [-1300, -900, 1900, 900], band: 'b1',
  params: {
    ridge: { label: 'Ridge height', unit: 'm', min: 0, max: 80, step: 1, value: 30 },
    bldH: { label: 'Building height', unit: 'm', min: 0, max: 100, step: 1, value: 35 },
    treeH: { label: 'Tree height', unit: 'm', min: 0, max: 25, step: 1, value: 14 },
  },
  make: (p) => {
    const r = cosHill(-350, p.ridge, 360);
    return {
      ground: (x, z) => BASE + r(x) * (1 - Math.min(1, Math.max(0, (Math.abs(z) - 500) / 300))),
      buildings: p.bldH > 0 ? [{ x: 300, z: 0, w: 40, d: 60, a: 0, h: p.bldH }] : [],
      trees: p.treeH > 0 ? [{ x: 780, z: 0, w: 150, d: 260, h: p.treeH, shape: 'disc' }] : [],
      sites: [{ x: -1000, z: 0, h: 30, az: 90, tilt: 2 }],
      lines: [{ id: 'east', name: 'Along the beam', site: 0, to: [1900, 0] }],
      refs: { pe: true },
    };
  },
  camera: { target: [200, 0], dist: 2700, polar: 55, az: -28, exag: 1.5 },
};

export const byId = (id) => (id === 'sandbox' ? SANDBOX : SCENARIOS.find((s) => s.id === id));
export const defaults = (scn) => Object.fromEntries(Object.entries(scn.params || {}).map(([k, v]) => [k, v.value]));
