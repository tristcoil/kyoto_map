# Validating the coverage model on synthetic worlds

The Kyoto coverage simulation (`src/rf/`, method in [coverage-simulation.md](coverage-simulation.md)) predicts the loss of every path from an antenna to a 10 m map cell. Kyoto has no measured coverage to check it against cell by cell, so this report tests it the other way round. It builds small synthetic worlds where the right answer is known, runs the simulation on them unchanged, and compares.

Everything here can be seen and reproduced in the app: **Propagation lab** in the main menu (`/?play=lab`). The figures and numbers come from `node scripts/rf-validate.mjs`.

## In short

The table describes the model **after** the fixes. What each fix changed, and the numbers before it, are in [propagation-findings.md](propagation-findings.md).

| Scenario | What it tests | Simulation minus reference, mean (RMS), dB at 0.7 / 2.1 / 3.7 GHz | Verdict |
|---|---|---|---|
| Open flat ground | free space, ground reflection | two rays, average ground: 0.0 (1.3) / +1.3 (2.9) / +2.6 (4.3) | agrees |
| Sector antenna and tilt | TR 36.814 pattern, tilt | free space + pattern: 0.00 at all bands | exact |
| Single sharp ridge | knife-edge diffraction | exact knife edge: +9.2 / +9.2 / +9.3; exact 2D: +6.8 / +6.8 / +6.9 | pessimistic by design (P.526 tapered correction) |
| Two ridges | multiple diffraction | Deygout: +5.0 / +6.2 / +7.0; exact 2D: +4.7 / +5.2 / +5.7 | pessimistic by design |
| Rounded hill | crest curvature | P.526 §4.2 rounded (to the vertex): −9.8 / −17.0 / −22.4; knife edge: +10 | between the bounds |
| Mountain valley | real-shaped terrain | exact 2D (smooth surface): −33 / −52 / −62 | smooth-hill bound only |
| Over the horizon | the curved Earth | exact 2D over the sea: −0.3 (0.9) / −0.4 (1.5) / −0.3 (1.9) | correct |
| One tall building | building shadow, roof and sides | exact 2D roof + sides of the solid building, buildings' diffraction E<sub>b</sub> beyond 150 m behind it: +1.4 (1.7) / −0.7 (1.4) / −2.4 (2.9); within 150 m: −7.8 / −11.3 / −13.5; crossed diagonally: +1.1 / +1.8 / +1.9 | agrees beyond 150 m; optimistic just behind a thick block (roof and corners) |
| Rows of houses | multiple rooftop diffraction | ITU-R P.1411-13: +1.3 (2.5) / −1.5 (1.9) / −2.4 (2.6); 3GPP UMa NLoS: −4.3 / −2.5 / −1.6 (a consistency check: the median is a term of the model) | agrees |
| City blocks | a 3D street grid | street in sight, 3GPP UMa LoS: +0.1 (4.5) / +0.4 (5.0) / +0.4 (5.4); across blocks, UMa NLoS: −2.1 / −1.0 / −0.6 (consistency checks: the UMa terms are part of the model) | consistent |
| Relief in the city | embankment, river, ridge among the blocks | what the relief adds against P.2108's construction (terrain to the roofs): ridge, site's street +15 / +26 / +29 against +25 / +30 / +32; river, shadowed street +6 (was +11) against 0; same block as terrain or building: within 1.3–1.8 dB | follows P.2108's principle; levels need drive tests |
| Into buildings | entry loss, indoor depth | 3GPP O2I (within 25 m of the wall): −0.6 / −0.8 / −1.0 (80 m building), +1.7 / +1.2 / +1.2 (30 m); shadowed city buildings: +0.3 at 2.1 and 3.7 GHz | agrees |
| Forest belt | foliage | exact 2D: +3.0 (5.2) / +3.1 (6.5) / +3.7 (7.0); ITU-R P.833 inside the wood: +0.5 / −0.8 / −1.9 | agrees within 3–4 dB |

Before any of this, every equation was checked against its primary source, and the GPU shader against the CPU code (see [Equations](#the-equations-themselves)). **No formula is wrong.** What the lab found were limits of the modelling choices. Six of them are fixed in the Kyoto model:

- the coarse grid that closed streets and clipped crests (F1);
- foliage with no path over the canopy (F3);
- the indoor cliff (F4);
- the missing street line-of-sight breakpoint (F7);
- no diffraction around a building's sides (F6);
- a flawed reference curve (F8).

One remains open, with a design and the measurements it needs: the urban level is a global median (F2). One is kept on purpose: P.526's terrain method, a measurement-validated compromise (F5).

## How the check works

**The model under test** is the simulation itself. Each scenario is turned into the same inputs Kyoto uses (`src/lab/world.js`): a 5 m terrain grid stored as half floats, the 5 m building and canopy raster (`Surface.fromRaster`), and sector records. The lab draws the map with the Kyoto fragment shader (`engine.js FRAG`, unchanged apart from two switches that default to Kyoto's behaviour). The analysis traces the same paths with the CPU twin (`src/rf/path.js`). The two agree to ≤ 0.004 dB at the 99th percentile in every scenario, with no cell where another antenna should have won (`node scripts/lab-check.mjs`). The Kyoto check (`scripts/rf-check.mjs`) gives 0.025 dB.

The lab uses the antenna as specified: TR 36.814's 70° and 25 dB, without the widening Kyoto applies for estimated azimuths. Calibration is zero. Losses are compared as the **excess over free space** (path loss − free-space loss), so antenna patterns and power drop out.

**The references** (`src/lab/reference.js`, `src/lab/pe.js`) are independent of the simulation's code, except the P.526 §3 smooth-Earth curve, which is drawn for orientation and not compared:

- **Exact 2D solution**: the parabolic equation, marched with the split-step Fourier method and the wide-angle propagator (Levy 2000). Ground and buildings are perfect conductors, the canopy an absorbing layer, and the Earth's curvature a refractive term. Each line is run twice: over reflecting ground, and without the ground plane ("no ground reflection", the knife-edge theories' assumption). Real rough ground lies between the two.

  *Self-test* (`node scripts/pe-selftest.mjs`): an ideal knife edge within 0.20 dB of the Fresnel-integral solution beyond 250 m behind the edge, and two rays over a perfect conductor within 0.014 dB.

  *Limits:* one-way, so no reflections back from the facing wall of a street. 2D: for the isolated building the lab adds two runs in the horizontal plane, round each side, with the block following the footprint's true outline, and adds them to the roof run as powers ("Exact roof + sides"). And perfectly smooth, which matters behind broad hills.
- **Closed forms**:
  - the exact knife edge (Fresnel integrals) and P.526's J(ν);
  - two rays with Fresnel reflection coefficients over average ground (ε<sub>r</sub> 15, σ 0.005 S/m);
  - Deygout, Epstein–Peterson and plain Bullington;
  - P.526-16 §4.2 rounded obstacle;
  - a finite building as a 3D Kirchhoff screen (Babinet, Fresnel integrals in both directions);
  - P.526 §3 smooth Earth (the simulation's own function; the independent check over the curved Earth is the parabolic equation).
- **Standards and empirical models**:
  - 3GPP TR 38.901 UMa (NLoS, LoS) and RMa LoS;
  - COST-231 Walfisch–Ikegami and Hata;
  - Okumura–Hata;
  - ITU-R P.833-10 woodland, eq. 1, for receivers inside the wood (§2.1, a terminal in woodland; Mulhouse data set: A₁ = 1.15 dB, α = 0.43, measured 900–2200 MHz, so 700 MHz and 3.7 GHz are extrapolations);
  - 3GPP O2I building entry.

All runs at 700 MHz, 2.1 GHz and 3.7 GHz. Statistics count receivers beyond 150 m from the antenna, outdoors unless the scenario is about indoor reception.

## Results

### Open flat ground

![Open flat ground](figures/lab-open-field-east.svg)

A 30 m antenna over a flat plain. The simulation keeps no reflected ray, so it lies on free space through the two-ray lobes. Its mean against two rays over average ground is 0.0 / +1.3 / +2.6 dB (RMS 1.3 / 2.9 / 4.3 dB). Beyond 4πh<sub>t</sub>h<sub>r</sub>/λ (≈ 4 km at 2.1 GHz) the P.526 smooth-Earth term kicks in and follows the 40 dB per decade asymptote within 0.3–0.5 dB. The 3GPP RMa LoS line is drawn for orientation only: it includes building effects that a bare plain does not have.

### Sector antenna and tilt

![Antenna along the boresight](figures/lab-antenna-bore.svg)

A three-sector site, 6° tilt. Along the boresight the simulation's RSRP equals P<sub>RE</sub> + G + A(φ, θ) − L<sub>bf</sub> to 0.00 dB at all bands. That covers the pattern, tilt, EIRP and free space.

### A single sharp ridge

![Knife edge](figures/lab-knife-edge-east.svg)

A 40 m ridge with 2:1 slopes, 1 km from a 25 m antenna. Its crest stands on a sample of the 5 m terrain grid, so the simulation, the exact solution (both read the gridded terrain) and the closed forms see the same 40 m; an earlier version put it between two samples, where the gridded crest was 5 m lower than the closed forms', and reported +7.9 dB. Against the exact knife edge the simulation is +9.2 / +9.2 / +9.3 dB, and against the exact solution for this ridge without ground reflection +6.8 / +6.8 / +6.9 dB. This is P.526's tapered correction, L<sub>b</sub> = L<sub>uc</sub> + [1 − e<sup>−L<sub>uc</sub>/6</sup>](10 + 0.02 d), which deliberately adds up to 10 dB for real terrain (findings F5).

Before the fixes the bias was 3 dB smaller, but only because the 5–20 m profile sampling clipped the crest. That clipping was different for every receiver: a median jump of 4.7 dB from one 10 m cell to the next, which showed as moiré rings on the map. The crest is now re-sampled every 5 m: the median jump is 0.13 dB, the 90th percentile 0.9 dB, where the 10 m profile samples straddle the apex and the terrain refinement test (a heuristic, ν > −2.5, not a bound) leaves it unsampled (findings F1, F12). With reflecting ground, the exact solution has up to 6 dB more field behind the ridge (four ray paths), which is why "reflecting" lies lowest.

### Two ridges

![Two ridges](figures/lab-two-ridges-east.svg)

Ridges of 35 m and 45 m, 700 m apart, both crests on terrain samples. The simulation is +5.0 / +6.2 / +7.0 dB from Deygout and +6.3 / +7.6 / +8.4 dB from Epstein–Peterson. Against the exact solution without ground reflection it is +4.7 / +5.2 / +5.7 dB. One equivalent edge plus the tapered correction ends up above Deygout, the most pessimistic of the classic constructions. Crest jitter: median 0.36 dB, 90th percentile 0.7 dB.

### A rounded hill

![Rounded hill](figures/lab-rounded-hill-east.svg)

An 80 m hill, 800 m across, with a crest radius of about 400 m. The simulation stays 10 dB above the knife edge of the same height at every band. P.526-16 §4.2 for a rounded obstacle, with d<sub>1</sub>, d<sub>2</sub> and h measured to the vertex where the two horizon rays meet, as §4.2 prescribes, gives 9.8 / 17.0 / 22.4 dB more, and the exact solution for a perfectly smooth, conducting hill gives 6.6 / 11.2 / 16.1 dB more on average. The gap grows with frequency because the curvature term T(m, n) does. Right behind the crest it reaches 40–70 dB. See recommendation 6.

### A mountain valley

![Valley](figures/lab-valley-east.svg)

A valley floor with 200 m ridges. On the slope facing the antenna the simulation and the exact solution agree. Behind the ridge, the exact solution for a smooth conductor falls more than 100 dB below free space, the creeping wave over a 650 m crest radius. That makes it a lower bound on the field, not an estimate, for real hills.

### Over the horizon

![Over the horizon](figures/lab-horizon-east.svg)

40 km of smooth sea, a 30 m antenna and a 1.5 m receiver, with the effective Earth radius 4/3 × 6371 km in both models. The simulation is −0.3 / −0.4 / −0.3 dB from the exact solution (RMS 0.9 / 1.5 / 1.9 dB), through the interference region, past the radio horizon at ≈ 28 km and out to 41 km. P.526 §3's spherical-Earth diffraction is correct, including the interpolation inside the horizon. Two rays over a flat Earth are drawn to show what the curvature adds.

### One tall building

![One building](figures/lab-single-building-east.svg)

A 45 m tower, 30 m wide and deep, 400 m from a 25 m antenna. The simulation traces each path in the vertical plane, over the roof. For the building that obstructs it most, it also goes round both sides, as ITU-R P.526-16 §5.1 does for a finite-width obstacle. It measures the building's silhouette from above (its reach across the path at up to 17 cross-sections, to 0.005 m), takes the corners as the vertices of the string stretched over that silhouette, and takes the loss round each side by Deygout's method over them. A secondary corner within one 5 m cell of the main one counts nothing, from 15 m fully. It adds the terrain and buildings under each way round and sums the three paths as powers (findings F6).

The reference is the exact 2D solution in each plane, added as powers ("Exact roof + sides"): over the roof without ground reflection, and round each side with the block following the footprint's true outline. It is a power sum of 2D solutions, as P.526 §5.1 adds its edges, not a 3D field: on the building's axis the two side waves arrive in phase, and the coherent 3D field differs by 1.4–4.2 dB at single points, but over a 10 m cell the power sum is the right mean. The comparison uses the buildings' diffraction E<sub>b</sub> (before the scattering floor, and without the smooth-ground term, which the reference has no ground for). Beyond 150 m behind the building's back face (154 receivers) and within it (14):

| | 700 MHz | 2.1 GHz | 3.7 GHz |
|---|---|---|---|
| square-on, beyond 150 m | +1.4 (1.7) | −0.7 (1.4) | −2.4 (2.9) |
| square-on, within 150 m | −7.8 (8.6) | −11.3 (11.7) | −13.5 (13.7) |
| square-on, sides off, beyond 150 m | +11.1 (11.1) | +8.8 (8.9) | +6.2 (6.6) |
| diagonal (45°), beyond 150 m | +1.1 (1.1) | +1.8 (1.8) | +1.9 (2.0) |
| diagonal (45°), sides off, beyond 150 m | +14.2 (14.3) | +15.5 (15.6) | +15.5 (15.5) |
| 100 m wide, beyond 150 m | −2.3 (3.3) | −6.5 (7.5) | −10.0 (10.9) |
| 100 m wide, within 150 m | −16.6 | −22.7 | −26.6 |

![One building, crossed diagonally](figures/lab-single-building-rot45-east.svg)

- **Beyond 150 m the side model is right** within about 2.5 dB at every band and both orientations. The diagonal residual (+2 dB) is the 5 m raster: it turns the building's pointed tip into a flat 10 m run, which counts as part of a second corner.
- **Just behind a thick block the model is optimistic, 8–13 dB square-on.** In the reference the roof path is 11–46 dB weaker than the side paths, so the residual comes from the corners: Deygout over two 90° corners misses the field's creep along the side wall between them, which a surface at grazing incidence holds near zero (at 15 m behind: 48.6 dB modelled round a side against 64.4 exact; the two meet by 800 m). The roof path has the same limit (P.526 §4.5 does not see the roof's depth), which the 100 m-wide building shows, where the sides hardly count: −2.3 / −6.5 / −10.0 dB beyond 150 m, growing with frequency. In a city the scattering floor (3GPP UMa NLoS, about 40 dB here) usually decides that close to a building.

The thin-screen references are drawn for contrast: ITU-R P.526 §5.1 and the 3D Kirchhoff screen, with the building's true reach across the path (the solid building loses 7–10 dB more than a thin screen). So are the vertical-plane answers alone (the knife edge over the roof and the exact 2D solution, as for a building infinitely wide); the gap between those and the roof + sides curves is the energy that comes round the sides.

### Rows of houses

![Rows](figures/lab-rows-east.svg)

12 m terraced rows, 15 m deep, with 25 m streets, and an antenna 18 m above the roofs: Walfisch–Bertoni's geometry, and the home ground of ITU-R P.1411-13's over-rooftop model.

- **Against P.1411-13:** +1.3 / −1.5 / −2.4 dB (RMS 1.9–2.6 dB; at 700 MHz +1.6 before F13, which moved the smooth-Earth part of the street-level terrain loss into the urban sum). Every constant of P.1411-13 was checked against the PDF by two independent readers.
- **Against 3GPP UMa NLoS:** −4.3 / −2.5 / −1.6 dB.
- **COST-231 Walfisch–Ikegami** is drawn dashed. Its rooftop-to-street constant, −16.9, is a known transcription error (Har, Watson & Chadney 1999), 8.7 dB optimistic, which P.1411 corrects to −8.2. The earlier "+6.9 dB" against it was the reference's error (findings F8).

What sets the level depends on the band. The simulation's own rooftop term (one Bullington edge over the rows) is 34–40 dB at 700 MHz, 39–48 dB at 2.1 GHz and 41–50 dB at 3.7 GHz, against a 3GPP median of about 42 dB. At 700 MHz the rooftop term is below the median at most receivers and decides; at 2.1 GHz the two share the result; at 3.7 GHz the median dominates (findings F2).

The exact 2D solution is 17–24 dB lower still at street level. It is a lower bound here: a one-way solver loses the reflection from the facing wall that Ikegami's model counts.

### City blocks

![City blocks, every street spot](figures/lab-grid-city-cloud.svg)

80 m blocks, 20 m streets, buildings 8–40 m, and a three-sector site on a 40 m roof at a crossing. Across the blocks (the diagonal line) the simulation is −2.1 / −1.0 / −0.6 dB from 3GPP UMa NLoS (RMS ≤ 2.9 dB). Over 1,500 random street spots, the medians follow UMa NLoS from 100 m to 2 km. The spread is 4.5–7.1 dB between 200 m and 1.5 km; it was 1–3 dB before the streets were reopened. The 3GPP level still decides in 65 / 88 / 93% of the non-line-of-sight spots (findings F2).

![City blocks, along a street](figures/lab-grid-city-street.svg)

Along the street that runs away from the site, the simulation now follows 3GPP UMa line of sight: +0.1 / +0.4 / +0.4 dB. The RMS of 4.5–5.3 dB comes from the spots within 250 m, which the site's own roof edge shades; energy round the roof's corners (findings F6) brought it down from 6 dB. Before the fixes, the 20 m coarse grid closed the street beyond ~100 m from the receiver, and these spots got non-line-of-sight loss, about +30 dB (findings F1). Beyond the breakpoint the road's reflection is modelled too (findings F7).

### Relief in the city

![Relief in the city, along the site's street](figures/lab-city-relief-street.svg)

The city blocks, crossed by a 6 m railway embankment in a street 500 m from the site, a sunken river (5 m deep, 60 m wide) at 900 m, and a 40 m ridge at 1.1–1.4 km with the city continuing behind it (findings F13). Relief below the roofs blocks the direct path, but not the field scattered by the buildings around the receiver; relief above them shadows those buildings too. ITU-R P.2108 §3.1 (= P.1812 §4.7) computes the path to the representative clutter height and adds the terminal's clutter loss; the simulation takes its large-scale terrain loss the same way, to the receiver raised to the local roof height, and puts the rest inside the sum with the scattered field. Behind large-scale terrain it also takes the receiver's horizon as P.526-16 §4.3's second edge.

The references: P.2108 §3.1 itself (the reference library's own P.526 Bullington with the tapered correction over the scenario's true ground to the clutter height, plus A<sub>h</sub>, eq. 2a, with the local building heights and the 20 m streets; defined to 3 GHz), and the same city without relief (the simulation), whose difference is what the relief adds. In the zones (mean dB at 0.7 / 2.1 / 3.7 GHz; before = the treatment switched off):

| Zone, street | adds now | adds before | P.2108's construction |
|---|---|---|---|
| river, parallel street (shadowed) | +6.1 / +6.0 / +5.8 | +8.2 / +10.9 / +12.5 | 0 |
| river, site's street (in sight) | +16.0 / +18.1 / +19.4 | +16.1 / +18.3 / +19.7 | 0 |
| embankment, site's street | +3.7 / +6.2 / +6.3 | +3.8 / +6.5 / +6.7 | +0.2 |
| ridge, site's street | +14.9 / +25.6 / +28.8 | the same | +25.3 / +29.5 / +31.9 |
| ridge, parallel street | +9.3 / +9.9 / +10.4 | +3.9 / +4.2 / +4.6 | +25.3 / +29.5 / +31.9 |
| open city (control) | 0 | 0 | 0 |

The embankment gives the same answer whether it is in the terrain raster or a 6 m block in the building raster (1.3–1.8 dB on average). The ridge's terrain loss to the roofs equals P.2108's to 0.1 dB. Two places part from P.2108's construction, and only measurements can say which is closer. One is the river bed in a street in sight of the antenna, 5 m below the bank: 16–19 dB, more than the scattered field would leave if the bank were a building, because the street in sight has little shadow for the floor to fill. P.2108's statistical end correction does not know a terminal below the surrounding ground. The other is the parallel street behind the ridge, which runs along the path: its horizon is the ridge, not a roof, so no second edge is taken, and the building rows near the antenna merge with the ridge on the antenna's side.

**The second edge against the exact solution.** The single-building scenario's "ridge before it" option puts a ridge between the antenna and the building; with the side paths off, the simulation and the exact 2D solution both see the vertical plane. A 45 m building behind a 40 m ridge was −11.2 / −19.6 / −25.2 dB too optimistic with Bullington's single edge; with P.526 §4.3 it is −0.6 / −5.7 / −9.2 (the building alone: −7.5 at 2.1 GHz, its thick roof). Where the two edges are comparable (a 25 m building behind a 30 m ridge) it moves from −0.8 / −3.2 / −4.4 to +6.2 / +5.9 / +6.3, the tapered correction's usual pessimism for ideal sharp edges. Over the three geometries the RMS falls from 13.3 to about 8 dB.

### Into buildings

![Indoor depth](figures/lab-indoor-deep.svg)

The simulation follows 3GPP O2I: entry loss (11.9 dB "low loss" at 2.1 GHz) plus 0.5 dB per metre inside. Indoors it adds two routes as powers: through the building from the wall the path enters, and in from the street at the nearest exterior wall (findings F4). Each part of the outdoor field enters once: the direct or diffracted field through the wall the path crosses, the scattered street field (the 3GPP median) through the nearest wall. Within 25 m of the wall the path enters, where O2I's indoor distance is defined, it is −0.6 / −0.8 / −1.0 dB from O2I in the 80 m building and +1.2 to +1.7 dB in the 30 m one. These receivers stand behind a lit façade; for buildings in the shadow, 400 indoor cells of the city-blocks world against O2I applied from the street just outside their nearest wall give +0.3 dB at 2.1 and 3.7 GHz (10th–90th percentile −2.0 to +2.7 dB). An earlier version added the street median on both routes, counting it twice: −0.8 dB on average there, down to −3.8 dB. Before the indoor fix it diffracted over its own roof deeper than 25 m, which added +17.8 dB.

### A forest belt

![Forest](figures/lab-forest-east.svg)

A 300 m belt of 15 m trees. Foliage now has a path over the crowns as well as through them (findings F3). The simulation is +3.0 / +3.1 / +3.7 dB from the exact solution without ground reflection (RMS 5–7 dB). The through-only model before the fix was +8.7 / +11.0 / +13.8 dB (RMS 13–21): it gave up to 47 dB inside the forest and 25–37 dB up to a kilometre behind it, while P.833 saturates at about 31 dB (2.1 GHz). For the receivers inside the wood, the case P.833-10 eq. 1 is for, the simulation is +0.5 (1.2) / −0.8 (1.3) / −1.9 (2.4) dB from it; behind the belt, where both terminals are outside the woodland, P.833 does not apply and is not compared. The through-only model can still be chosen in the lab.

## The equations themselves

Every equation the simulation uses, with its variables, units, code location, primary source and a Wikipedia link, is in the app under **Model reference** (`/?play=reference`, `src/lab/equations.js`). The **Equation sandbox** (`/?play=sandbox`) shows the same equations with the numbers of any path and recomputes the map as you change an input.

An independent check went through them constant by constant. It covered ITU-R P.525-5, P.526-16, P.527-6 and P.833-10; 3GPP TR 38.901 V17, TR 36.814, TR 36.942, TS 36.213 and TS 36.214; and COST 231 ch. 4. It found the formulas correct and the shader identical to the CPU code (unit conversions included). It also found three slips, now fixed:

- the rounded-obstacle reference cited P.526 §4.3 instead of §4.2;
- TR 36.814's horizontal beamwidth is 70°, not 65° (65° is TR 38.901's);
- P.833 gives three measured data sets, not one.

A later check corrected one attribution: the street-width and building-height form of the urban macro model is ITU-R M.2135-1's. TR 38.901 keeps it only for rural macro, and its default UMa median is the simplified form at W = h = 20 m.

Every card is also checked against the engine automatically (`scripts/equations-check.mjs`): for random paths in the lab worlds and on the Kyoto map, each card's equation is evaluated again from the variables it displays and compared with the engine's value, using the reference library's independent code where it exists (3GPP UMa, Weissberger, O2I, J(ν), ν, Deygout, and M.2135-1 typed again from the Report). A value that comes out as not-a-number fails rather than being skipped. Cards that compute nothing the engine uses (the Fresnel radius, the Earth bulge and horizon distance as illustrations, and the radio side: noise, SINR, Shannon) are listed as not checked, with the reason. Every other card reproduces the engine to within 0.002 dB.

Noted as well:

- TR 38.901 Rel-19 changed the IRR-glass loss to 25.4 + 0.11 f. The code follows V17, 23 + 0.3 f.
- The Shannon parameters (α 0.75, −6 dB, 7.41 bit/s/Hz) are this model's choice; TR 36.942's own downlink baseline is 0.6, −10 dB, 4.4.
- The ground constants (ε 15, σ 0.005) are the Longley–Rice "average ground". They only set a floor that rarely binds.

## Reproducing

```
node scripts/pe-selftest.mjs        # the reference solver against two exact solutions (~10 s)
node scripts/rf-validate.mjs        # all scenarios × 3 bands → docs/figures/lab-*.svg, lab-validation.json (~6 min)
node scripts/refine-check.mjs       # the profile-sampling shortcut against re-sampling every step
node scripts/equations-check.mjs    # every equation card against the engine (URL=… adds the Kyoto map)
node scripts/lab-check.mjs          # the lab's GPU maps against the CPU tracer (dev server running)
node scripts/rf-check.mjs 0 b1      # the same for Kyoto
node scripts/relief-spots.mjs       # Kyoto street spots where terrain in the city changes the prediction most
node scripts/lab-shot.mjs shots     # screenshots of the menu, every scenario, the sandbox and the reference
```

## What this does not show

Synthetic worlds test the physics in isolation. They cannot tell whether Kyoto's antennas are where OpenCelliD's estimates put them, nor how tall the real trees are. For that the model needs measurements: drive-test RSRP against EARFCN, imported through the network panel. The scenarios here, built to separate one mechanism at a time, show where those measurements would teach the most: behind the Higashiyama ridge, down the long streets, and in the wooded parks.
