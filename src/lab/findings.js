// What the validation found per scenario (scripts/rf-validate.mjs → docs/figures/lab-validation.json; the
// write-up is docs/propagation-validation.md). Numbers: the simulation minus the reference, mean / RMS in dB,
// at 700 MHz / 2.1 GHz / 3.7 GHz. level: ok (agrees), warn (a known limit, explained), bad (a defect to fix).
export const FINDINGS = {
  'open-field': {
    level: 'ok', badge: 'Agrees',
    html: `<b>Agrees.</b> Against two rays over average ground the simulation is off by 0.0 / +1.3 / +2.6 dB on average (RMS 1.3–4.3 dB). It has no reflected ray, so it sits on the mean of the interference lobes, and beyond 4πh<sub>t</sub>h<sub>r</sub>/λ its P.526 smooth-Earth term reproduces the 40 dB per decade slope.`,
  },
  antenna: {
    level: 'ok', badge: 'Exact',
    html: `<b>Exact.</b> Along the boresight the simulation equals free space plus the TR 36.814 pattern to 0.00 dB at every band: the antenna part of the link budget is implemented as written.`,
  },
  'knife-edge': {
    level: 'warn', badge: '+7–9 dB by design',
    html: `<b>Pessimistic by design.</b> +9.2 / +9.2 / +9.3 dB against the exact knife edge and +6.8 / +6.8 / +6.9 dB against the exact solution of this ridge: P.526’s tapered correction (up to 10 dB), which the ITU adds because real terrain is rounded and has several obstacles. The crest stands on a sample of the 5 m terrain grid, so the simulation, the exact solution and the closed forms all see the same 40 m. The profile is re-sampled on the 5 m grid where terrain comes near the ray: the jitter from one cell to the next is a median 0.13 dB (4.7 dB before), and 0.9 dB at the 90th percentile, where the samples straddle the apex and the refinement test, a heuristic rather than a bound, leaves it out.`,
  },
  'two-ridges': {
    level: 'warn', badge: '+5–7 dB by design',
    html: `<b>Pessimistic by design.</b> +5.0 / +6.2 / +7.0 dB against Deygout and +4.7 / +5.2 / +5.7 dB against the exact solution without ground reflection. One Bullington edge plus P.526’s tapered correction, which the ITU adds for real (rounded, rough) terrain, lands above all the classic constructions. The crests stand on terrain samples and are re-sampled on the 5 m grid (jitter: median 0.36 dB).`,
  },
  'rounded-hill': {
    level: 'warn', badge: 'Between bounds',
    html: `<b>Between the two bounds, blind to curvature.</b> 10 dB above a sharp edge of the same height, but 10 / 17 / 22 dB below P.526 §4.2’s smooth crest (measured to the vertex of the horizon rays, as §4.2 prescribes) and the exact solution for a smooth, conducting hill. The simulation’s terrain method sees only the crest’s height, not its radius. Real hills are rough and wooded, which fills the deep creeping-wave shadow of a perfectly smooth one, so the truth lies between; only measurements behind hills can say where.`,
  },
  valley: {
    level: 'warn', badge: 'Smooth-hill bound only',
    html: `<b>Only a bound to compare with.</b> On the lit slope the simulation and the exact solution agree; behind the 200 m ridge the exact solution for a perfectly smooth, conducting surface falls 100+ dB below free space (a creeping wave over a 650 m crest radius), the simulation 45–55 dB. Real wooded hills are nowhere near that smooth at a wavelength of 15 cm. This scenario shows where measurements are needed.`,
  },
  horizon: {
    level: 'ok', badge: 'Within 2 dB',
    html: `<b>Within 2 dB, at every band.</b> Against the exact solution over a smooth sea with the same 4/3 Earth radius: −0.3 / −0.4 / −0.3 dB on average, RMS 0.9 / 1.5 / 1.9 dB, from the interference region through the horizon (≈ 28 km) to 41 km. The spherical-Earth diffraction (P.526 §3) is implemented correctly.`,
  },
  'single-building': {
    level: 'ok', badge: 'Fixed: sides',
    html: `<b>Agrees beyond 150 m; optimistic just behind.</b> The building that obstructs a path also diffracts around its two sides (ITU-R P.526-16 §5.1): its silhouette from above, Deygout’s method over its corners (the vertices of the string stretched over it), the three paths added as powers. Against the exact 2D solutions for the solid building (roof and both sides, added as powers), the buildings’ diffraction beyond 150 m behind it is +1.4 / −0.7 / −2.4 dB square-on and +1.1 / +1.8 / +1.9 dB crossed diagonally (rotation 45°); without the sides it was +6 to +11 dB and +14 to +16 dB. Within 150 m behind a thick block it is 8–13 dB optimistic: knife-edge corners miss the field’s creep along the walls and roof, which the exact solution holds near zero (a 100 m-wide building shows the roof’s share: −2 / −6 / −10 dB). In a city the scattering floor usually decides that close. The thin-screen answers (P.526 §5.1, 3D Kirchhoff) and the vertical-plane ones are drawn for contrast.`,
  },
  rows: {
    level: 'ok', badge: 'Within 2.5 dB of P.1411',
    html: `<b>Within 2.5 dB of ITU-R P.1411.</b> This is the home geometry of P.1411-13’s over-rooftop model: the simulation is +1.3 / −1.5 / −2.4 dB from it (RMS 1.9–2.6 dB) and −4.3 / −2.5 / −1.6 dB from 3GPP UMa NLoS (a consistency check: the median is a term of the model). What sets the level depends on the band: the simulation’s own rooftop term is 34–40 dB at 700 MHz, below the 3GPP median (about 42 dB) at most receivers, so the rows decide; at 2.1 GHz (39–48 dB) the two share; at 3.7 GHz (41–50 dB) the median dominates (findings F2). COST-231 Walfisch–Ikegami is drawn dashed: its rooftop-to-street constant is known to be 8.7 dB optimistic. The 2D exact solution (no reflection from the facing walls, no side paths) is a lower bound on street level.`,
  },
  'grid-city': {
    level: 'ok', badge: 'Fixed: streets open',
    html: `<b>Street sight lines restored; medians consistent.</b> Along the street that runs from the site the simulation follows 3GPP UMa line of sight: +0.1 / +0.4 / +0.4 dB (it was about +30 dB above it when the 20 m max-pooled grid closed the street; the profile is now re-sampled on the 5 m grid wherever that bound could matter, the road’s reflection beyond the breakpoint is modelled, and energy comes round the corners of the site’s own roof). Across the blocks: −2.1 / −1.0 / −0.6 dB from 3GPP UMa NLoS, a consistency check, since that median is a term of the model. The spread of street spots is 4.5–7.1 dB between 200 m and 1.5 km (it was 1–3 dB beyond 400 m), close to the 6–8 dB measured in real cities. Remaining: in non-line-of-sight streets the 3GPP median still decides (88% of spots at 2.1 GHz; findings F2, which needs drive tests).`,
  },
  'city-relief': {
    level: 'warn', badge: 'Fixed; levels need drive tests',
    html: `<b>Relief below the roofs joins the buildings’ shadow; a ridge keeps its own.</b> Following ITU-R P.2108 §3.1, the large-scale terrain loss is taken to the receiver raised to the local roof height, and the rest (the river bank, the embankment) sits inside the sum with the scattered field, like a building’s shadow: in the shadowed parallel street the river now adds 6 dB instead of 11. The ridge’s terrain loss to the roofs (25 / 29 / 32 dB) equals P.2108’s. Behind it, the receiver’s horizon is taken as P.526-16 §4.3’s second edge, which Bullington’s single edge had merged away (the parallel street: +4 → +10 dB). The embankment gives the same answer as terrain or as a building block (1–2 dB). Open: P.2108’s construction says the ridge adds 25–32 dB in the parallel street, the simulation 9–10 (the street runs along the path, and the building rows near the antenna merge with the ridge); in a street in sight the river bed costs 16–19 dB, which P.2108’s statistical end correction cannot judge. Only drive tests can settle the levels (findings F13).`,
  },
  indoor: {
    level: 'ok', badge: 'Fixed: agrees',
    html: `<b>Agrees with 3GPP O2I.</b> Within 25 m of the wall the path enters: −0.6 / −0.8 / −1.0 dB in the 80 m building, +1.2 to +1.7 dB in the 30 m one. Each part of the outdoor field enters once, and the two routes add as powers: the direct or diffracted field through the wall the path crosses (0.5 dB per metre; the building is never an obstacle to its own receiver, and diffracting over its own roof had added +17.8 dB beyond 25 m), and the scattered street field through the nearest exterior wall, which decides in shadowed buildings and on the shadow side of deep ones. In 400 shadowed buildings of the city-blocks world: +0.3 dB from O2I applied at the nearest street (it was −0.8 dB, down to −3.8, when the street field entered by both routes).`,
  },
  forest: {
    level: 'ok', badge: 'Fixed: within 3–4 dB',
    html: `<b>Within 3–4 dB of the exact solution.</b> Foliage now has two paths, through the crowns (Weissberger) or over them (Bullington with the canopy as an obstacle), combined as a union: +3.0 / +3.1 / +3.7 dB against the exact solution without ground reflection (RMS 5–7 dB), against +8.7 / +11.0 / +13.8 dB (RMS 13–21 dB) for the through-only model, which can still be chosen above. Against ITU-R P.833 for the receivers inside the wood, the case its equation is for: +0.5 / −0.8 / −1.9 dB (its Mulhouse data were measured at 0.9–2.2 GHz, so 700 MHz and 3.7 GHz are extrapolations); behind the belt P.833 does not apply.`,
  },
};
