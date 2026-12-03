# Propagation model findings and fixes

This is the record of what the propagation lab found in the Kyoto coverage model, why each problem happened, what was changed, and what each change did. The method and the per-scenario charts are in [propagation-validation.md](propagation-validation.md). The equations, with their sources, are in the app under **Model reference** (`/?play=reference`).

Numbers are the simulation minus a reference, given as mean (RMS) in dB, at 700 MHz / 2.1 GHz / 3.7 GHz unless stated otherwise. A positive value means the simulation predicts more loss. "Exact 2D" is the parabolic-equation solution without ground reflection (`src/lab/pe.js`). It matches the exact knife edge to within 0.2 dB and the two-ray solution to within 0.014 dB (`node scripts/pe-selftest.mjs`).

## Summary

| # | Finding | Before | Status | After |
|---|---|---|---|---|
| F1 | Narrow streets closed beyond ~100 m from the receiver | street line of sight: about +30 dB against 3GPP UMa LoS | **fixed** | +0.1 / +0.4 / +0.4 |
| F1b | Sharp crests clipped by the profile sampling | jitter 4.7 dB from one 10 m cell to the next | **fixed** | median 0.13 dB, 90th percentile 0.9 dB |
| F1c | Tree crowns over-counted on the coarse grid | crown depth taken as the max of 20 m cells | **fixed** | measured on the 5 m grid |
| F2 | Street-level NLoS set by a global 3GPP median used as one path | 88% of NLoS street spots at 2.1 GHz | **open** (designed, needs measurements) | unchanged; vs ITU-R P.1411-13: +1.3 / −1.5 / −2.4 |
| F3 | Foliage has no path over the canopy | +8.7 (13) / +11.0 (17) / +13.8 (21) vs exact 2D | **fixed** | +3.0 (5) / +3.1 (6) / +3.7 (7) |
| F4 | Indoor loss jumps past 25 m inside a building | +17.5 / +17.8 / +17.9 vs 3GPP O2I | **fixed** | within 1.7 dB, both signs; shadowed buildings +0.3 |
| F5 | Terrain diffraction blind to crest radius | knife edge +9; smooth hill −7 to −22 | **kept**: ITU method, measurement-validated | unchanged |
| F6 | Vertical-plane only: no diffraction around a building's sides | isolated building beyond 150 m behind, buildings' diffraction vs the exact 2D roof + sides: +11.1 / +8.8 / +6.2; crossed diagonally +14 to +16 | **fixed** (P.526-16 §5.1 with Deygout's method over the building's silhouette) | +1.4 / −0.7 / −2.4; diagonally +1.1 / +1.8 / +1.9; within 150 m behind a thick block −8 to −13 |
| F7 | Street line of sight lacks the road-reflection breakpoint | −7.6 vs UMa LoS at 700 MHz (once F1 opened the streets) | **fixed** | +0.1 / +0.4 / +0.4 |
| F8 | The COST-231 Walfisch–Ikegami reference is 8.7 dB optimistic | the "+6.9 dB" for rows was the reference's error | **corrected in the lab** | P.1411-13 used instead |
| F9 | Equation audit | 3 citation or default slips; 1 wrong attribution | **fixed** | no formula was wrong |
| F12 | Second audit (lab, engine, Kyoto against the lab) | 25 confirmed findings: 6 in the model, 6 in the lab's references, the rest wrong or stale claims | **fixed**, 2 recorded as open (one now F13) | see F12 |
| F13 | Terrain in the city: relief below the roofs was not filled by the street's scattering; behind a ridge the roofs' shadow vanished | river bank in a shadowed street +11 dB over the urban sum; a 45 m building behind a 40 m ridge −11 / −20 / −25 dB vs exact 2D | **fixed** (P.2108 §3.1's terrain to the clutter height; P.526-16 §4.3's two edges); the levels need drive tests | river +6 dB; the same building −0.6 / −5.7 / −9.2 |

**Kyoto after the fixes:**
- **Geometry check:** the simulated dominant site matches the measured cell's site 66.8% / 80.0% / 75.5% / 80.1% of the time (docomo / au / SoftBank / Rakuten), against 67.2 / 80.4 / 75.7 / 78.9% before. The calibration is preserved within a point. Exact sector matches: 57.1 / 70.2 / 68.7 / 78.2%.
- **Indoor coverage:** the share of indoor area at ≥ −100 dBm rose 4–7 points (to 39 / 30 / 59 / 44%), from the F4 fix (the street field now enters once, F12).
- **Street coverage:** rose 1–3 points (to 67 / 53 / 81 / 82%), from F1 and F6.
- **GPU and CPU agree:** 0.021 dB at the 99th percentile at 2.1 GHz (docomo) and 0.019 dB at 3.7 GHz (SoftBank), with no cell where the wrong antenna wins (`scripts/rf-check.mjs`). In the lab they agree to ≤ 0.006 dB in every scenario (`scripts/lab-check.mjs`).
- **Cost:** a full map (1.8 million 10 m cells) took about 9–10 s on an idle Radeon 780M after F1 (3.4–4.4 s before). The side diffraction (F6) roughly doubles it: 12.2 s without, 23.6 s with, measured with the app's own model switch. An earlier measurement that found no cost had toggled a separate copy of the switch, which the map does not read. The terrain-in-the-city treatment (F13) adds nothing measurable. Normally only the tiles in view are computed. Possible savings: a max-pooled terrain bound in place of the terrain heuristic (ν > −2.5), which accounts for about half of the re-sampled steps, and a cheaper silhouette (fewer bisection steps or cross-sections) for the side paths.

## F1: the coarse grid closed narrow streets

**Evidence.** In the city-blocks scenario, a receiver in plain line of sight 500 m down a 20 m street got 31–37 dB of loss beyond free space. That is the 3GPP non-line-of-sight median, where 3GPP UMa line of sight gives about 1 dB. Tracing one path showed a sample 3.7 m off the street axis reading a roof 29 m tall. Over 1,500 street spots, the spread was only 1–3 dB beyond 400 m.

**Root cause.** Profile samples farther than ~107 m from the receiver (steps > 7.5 m) read a grid of 20 m cells holding the tallest roof of each 4 × 4 block of 5 m cells (`engine.js`, `stp > 7.5 ? clutCoarse`). That keeps the sparse samples from missing a building, but it fills any street narrower than about 20–40 m with its corner buildings. Kyoto's side streets are 4–8 m and its avenues 20–50 m wide. The same grid made a single tree count as foliage across a whole 20 m step (F1c). Separately, terrain is sampled only at the steps, so a crest narrower than a step was clipped by a different amount for each receiver (F1b).

**Fix.** Hierarchical sampling (`profPoint` and the main loop in `engine.js`, mirrored in `path.js`). The 20 m grid is still read first, as an upper bound, **at every position the step would sample**. The step is re-sampled every ≤ 5 m on the fine grid if any of these holds:

- the bound could reach the ray, that is (max(roof, crown) − ray) × ν-factor > −0.78;
- crowns are at ray height;
- the terrain is near the ray (ν > −2.5 at this or the previous sample);
- the step is inside the receiver's own building, where any step longer than 5 m is re-sampled.

Below the bound's threshold a point cannot change any Bullington maximum that decides the loss (ν < −0.78 and below the direct ray). For terrain the test is a heuristic, because the DEM has no bound. `node scripts/refine-check.mjs` compares the shortcut with re-sampling every step on 24,000 random lab paths. All are identical except one terrain crest, which differs by 0.35 dB.

**After.** Along the street the simulation is +0.1 / +0.4 / +0.4 dB from 3GPP UMa LoS (RMS 4.5–5.4 dB, from the site's own roof shadow within 250 m; with F7 and F6). The street-spot spread rose from 1–3 dB to 4.5–7.1 dB between 200 m and 1.5 km. Crest jitter fell from a median 4.7 dB to 0.13 dB (90th percentile 8–11 dB → 0.9 dB) behind the sharp ridge, and from 3 dB to 0.36 dB behind the two ridges. (The first numbers, 0.03 and 0.05 dB, were measured with the crests between two terrain samples, where the gridded crest is a 5 m-wide plateau; on a sample the apex is sharp, and the terrain refinement test, a heuristic, ν > −2.5, rather than a bound, can leave it out: F12.)

One consequence: with crests resolved, the full P.526 tapered correction shows. Against an ideal knife edge the bias went from +5 dB (partly hidden by clipping) to +9 dB. See F5.

## F2: the urban level is a global median used as one path (open)

**Evidence.** In 88% of non-line-of-sight street spots at 2.1 GHz (65% / 88% / 93% across the bands) the 3GPP term E<sub>s</sub>, not the building geometry, sets the result. Two things follow:

- Where the median rules, the level is right by construction. In the rows scenario, the home ground of ITU-R P.1411-13's over-rooftop model, the simulation is +1.3 / −1.5 / −2.4 dB from P.1411-13 (RMS 1.9–2.6) and −4.3 / −2.5 / −1.6 dB from 3GPP UMa NLoS (there the rows' own rooftop term, 34–40 / 39–48 / 41–50 dB, decides at 700 MHz, shares the result at 2.1 GHz, and the median dominates only at 3.7 GHz).
- Place-to-place variation in NLoS streets comes from distance and antenna pattern, not from the street itself.

**Root cause.** E<sub>u</sub> = −10 log(10<sup>−E<sub>b</sub>/10</sup> + 10<sup>−E<sub>s</sub>/10</sup>) power-sums a vertical-plane diffraction path E<sub>b</sub> with E<sub>s</sub>, the 3GPP UMa NLoS **median** above free space. A median of all mechanisms is not a path. Using it as one truncates the loss distribution at roughly the median + 3 dB. And E<sub>b</sub>, one Bullington edge over a 5 m surface model, overestimates street-level loss, as P.1812-7 §3.2 warns for densely sampled surface profiles. That is why the median nearly always wins.

**What was built, and why it is off.** The local form of the urban macro NLoS model, with the receiver's street width W and the area's mean building height h (ITU-R M.2135-1 Table A1-2), is implemented as `MODEL.localUma`. TR 38.901's default median is this form at W = h = 20 m and h<sub>BS</sub> = 25 m, and the implementation reproduces the default exactly there. It is off in Kyoto:

- a 5 m raster cannot measure 4–6 m streets (±3 dB from quantisation alone);
- the geometry check cannot tell whether it helps (67.0 / 80.2 / 75.7 / 80.0% with it on);
- an independent review estimated its gain at 0–2 dB RMS at best.

It can be tried in the sandbox.

**The physically consistent design** (from the review, following ITU-R P.1411-13 §4.2.2.1 and P.2108 §3.1):

- **Composition:** L = min(L<sub>geo</sub>, L<sub>or</sub>), with L<sub>or</sub> = L<sub>rts</sub>(w, φ, Δh<sub>2</sub>) + max(L<sub>msd</sub>, L<sub>dom</sub>).
- **L<sub>dom</sub>:** P.526 diffraction from the antenna to a virtual terminal on the street's near roof edge.
- **Street descriptors:** a per-map texture built from PLATEAU footprints at ≤ 1 m (street width, axis, frontage height, open-area flag), in place of per-path guesses.
- **Spacing b:** one constant per area, set by measurements. A sampled profile cannot count rows.

P.1411's own rule is either/or, not a power sum: where roofs differ by more than the first Fresnel radius, use knife-edge diffraction over the highest buildings instead of the multi-screen model.

**What it needs.** Drive or walk tests with cell IDs:
- **Coverage:** at least 2 operators and 3 bands.
- **Strata:** side streets in both orientations to the serving site, avenues, open areas, behind Higashiyama, and woods.
- **Averaging:** each point over 20–40 wavelengths, with ≥ 300 points per stratum.
- **Validation:** cross-validation holding out 500 m tiles.
- **Acceptance:** |bias| ≤ 2 dB in every stratum; RMS down ≥ 1 dB with no stratum worse by more than 1 dB; and the regression of the old model's residuals on the change should have a slope of 0.7–1.3 with a confidence interval excluding 0.

## F3: foliage had no path over the canopy

**Evidence.** A 300 m belt of 15 m trees. Weissberger's loss along the slanted direct ray gave up to 47 dB inside the forest, and still 25–37 dB up to a kilometre behind it. The exact solution, with the canopy as an absorbing layer, gives 5–26 dB. ITU-R P.833 saturates at about 31 dB at 2.1 GHz because energy goes over the crowns.

**Fix.** A second path over the crowns, E<sub>v</sub> = Bullington with crown tops as obstacles minus Bullington without. It is combined with the through path as a union, L = −10 log(a + b − ab) with a = 10<sup>−L<sub>veg</sub>/10</sup> and b = 10<sup>−E<sub>v</sub>/10</sup>. Unlike a plain power sum, the union stays at 0 dB where there are no trees. This is `MODEL.canopy`, on.

**After.** Against exact 2D: +8.7 / +11.0 / +13.8 → +3.0 / +3.1 / +3.7 dB, with RMS 13–21 → 5–7 dB. Against ITU-R P.833-10 eq. 1, for the receivers inside the wood (the case it is for: §2.1, one terminal in woodland), it is +0.5 / −0.8 / −1.9 dB; its Mulhouse data were measured at 900–2200 MHz. (An earlier comparison also used the receivers behind the belt, where P.833 does not apply.) In Kyoto the geometry check holds or improves for all four operators.

## F4: indoor loss jumped past 25 m

**Evidence.** Within 25 m of the façade the simulation matched 3GPP O2I. Deeper inside an 80 m building it added +17.5 to +17.9 dB.

**Root cause.** The receiver's own building was treated as interior only for the first 25 m of the path. Beyond that, the rest of the building became an obstacle to diffract over, from inside.

**Fix.** Indoors there are two ways in, added as powers:

- **Through the building** from the wall this path crosses, carrying the direct or diffracted field. The own building is interior at any depth, at 0.5 dB/m along the path: max(E<sub>b</sub>, E<sub>bp</sub>) + 0.5 d<sub>in</sub>.
- **From the street** at the nearest exterior wall in any of 8 directions (up to 50 m), carrying the scattered street field, the median E<sub>s</sub>: E<sub>s</sub> + 0.5 min(d<sub>wall</sub>, d<sub>in</sub>).

Each part of the outdoor field enters once. The version before the second audit put E<sub>u</sub> (which already contains E<sub>s</sub>) on the first route, so in a shadowed building the street field entered twice, up to 3 dB optimistic (F12).

Both routes pay the building entry loss. The first version (0.5 · min(d<sub>in</sub>, d<sub>wall</sub>, 25) with the own building transparent) was optimistic on the shadow side of deep buildings. The review below caught that.

**After.** Within 25 m of the wall the path enters, where 3GPP O2I's indoor distance is defined, the simulation is −0.6 / −0.8 / −1.0 dB from O2I in the 80 m building and +1.7 / +1.2 / +1.2 dB in the 30 m one. The indoor distance is the midpoint between the last profile sample inside and the first outside; taking the last sample inside had biased it by about −2 dB. A phone 5 m inside the shadow-side wall of a 60 m building is 8.7 dB weaker than the street just outside it, not stronger.

## F5: terrain diffraction ignores the crest's radius (kept)

**Evidence.**

- **Sharp ridge:** the simulation is +9 dB against the exact knife edge and +7 dB against the exact 2D solution.
- **Two ridges:** +5 to +7 dB against Deygout.
- **Broad, smooth 80 m hill:** 7–22 dB *below* the exact solution for a perfectly smooth hill and P.526 §4.2's rounded obstacle. The gap grows with frequency.

**Why kept.** The method is ITU-R P.526-16 §4.5: Bullington plus the tapered correction and the smooth-Earth term. It only sees the equivalent edge's height. The tapered correction (up to 10 dB) was introduced, and validated on measured terrain paths (ITU-R P.1812, P.452), because real terrain is rounded, rough, wooded and multi-edged. Real terrain therefore lies between the two idealisations the lab uses as bounds:

- the sharp knife edge, the least loss;
- the perfectly smooth conducting crest, the most loss, whose creeping-wave shadow no wooded Kyoto hill would show at a 15 cm wavelength.

The simulation sits between them. Only measurements behind hills, behind the Higashiyama ridge for example, could justify moving it.

## F6: no diffraction around a building's sides

**Evidence.** Behind an isolated 45 m tower, 30 m wide and deep and 400 m from the antenna, the simulation's shadow stayed about 36 dB below free space to the edge of the map. Each path was a single vertical slice, so the model saw a building's roof edge but never its vertical sides. Against the exact roof + sides reference below, the buildings' diffraction beyond 150 m behind the building was +11.1 / +8.8 / +6.2 dB too pessimistic square-on, and +14 to +16 dB when the path crosses the building diagonally.

**What the standards say.** 3GPP TR 38.901 offers nothing to copy:

- its statistical path-loss model (§7) has no buildings at all;
- its four-edge knife-edge "blockage model B" (§7.6.4.2) is for people and vehicles;
- with a digital map it points to ray tracing (§8, "not calibrated").

ITU-R P.526-16 §5.1 is the standard method for a finite-width obstacle: the top and the two sides, the average loss adding them as powers (eq. 72), tested by the ITU against UTD calculations and measurements. A flat-roofed building is not a thin screen but a double edge (§4.3).

**Fix** (`MODEL.sides`, on; `engine.js` and its CPU twin `path.js`: `buildingEnd`, `silhouette`, `lateralLoss`, `sideProfile`):

1. **The obstructing building.** The one with the largest ν on the main path (Deygout's main edge), traced along the path to its front and back faces (the samples that still block the ray, 2.5 m apart; one clear sample is stepped over, because a ray grazing a corner cell of the raster's staircase can leave one inside the body). Sides are traced only where it blocks the ray itself.
2. **Its silhouette from above.** At up to 17 cross-sections between the two faces (2.5 m apart or closer), the reach across the path on each side: the first clear offset in 5 m steps out to 150 m, then bisected to 0.005 m, so that a straight face gives points on a straight line.
3. **The loss round a side, L<sub>lat</sub>.** The corners are the vertices of the string stretched over the silhouette from the receiver to the antenna (its upper convex hull), less the vertices within 0.02 m of the line between their neighbouring vertices (points on a straight face; the vertices next to the two ends are always corners). Deygout's method over them in the horizontal plane, the path itself as the line of sight: the corner with the largest ν, then the largest secondary corner towards each end, each with J(ν) of P.526-16 eq. 31 (Deygout, IEEE Trans. AP-14, 1966). A secondary corner within one cell (5 m) of the main one cannot be resolved by the raster and adds nothing; from 15 m it adds its full J(ν), in proportion between. A building crossed square-on has two corners; one crossed diagonally has one.
4. **What lies under the way round, L<sub>v</sub>.** The vertical profile along the way round (the two tangents to the silhouette, half a cell outside it): terrain and other buildings, by the same Bullington method as the main path. It takes the place of the main path's terrain loss for that path, so a side blocked by the next building or a hill adds nothing.
5. **Combination.** E<sub>b</sub> = max(−10 log(10<sup>−L<sub>top</sub>/10</sup> + g Σ 10<sup>−(L<sub>lat</sub> + L<sub>v</sub>)/10</sup>) − L<sub>ba</sub>, 0), as P.526 eq. 72 adds its edges. The fade g brings the side paths in without steps: over the building's shadow boundary (its ν from 0 to 0.78, as J(ν) rises from 6 to 12 dB) and as its front face moves 10 → 20 m from the antenna (a building the antenna stands on or next to has no way round). A side is traced only if its corners alone could lower the loss (L<sub>ba</sub> + L<sub>lat</sub> within 10 dB of L<sub>top</sub>).

**The reference it is tested against.** The exact 2D solution (the parabolic equation of `src/lab/pe.js`) in each plane: over the roof in the vertical plane, and round each side in the horizontal plane, where the block follows the footprint's true outline on that side. The three are added as powers, as P.526 §5.1 adds its edges. This is "Exact roof + sides" in the lab. It is not a 3D field: on the building's axis the two side waves arrive in phase, and the coherent field differs from the power sum by 1.4–4.2 dB at single points, but over a 10 m cell the power sum is the right mean. It treats the building as solid (thick), unlike P.526 §5.1's thin screen and the 3D Kirchhoff screen, which the lab still draws for contrast (the solid building loses 7–10 dB more than either).

**After.** The buildings' diffraction E<sub>b</sub> (before the scattering floor, and without the smooth-ground term, which the reference has no ground for) against that reference, beyond and within 150 m behind the building's back face:

| Isolated 45 m building, 30 × 30 m | 700 MHz | 2.1 GHz | 3.7 GHz |
|---|---|---|---|
| square-on, sides off, beyond 150 m | +11.1 (11.1) | +8.8 (8.9) | +6.2 (6.6) |
| square-on, beyond 150 m | +1.4 (1.7) | −0.7 (1.4) | −2.4 (2.9) |
| square-on, within 150 m | −7.8 (8.6) | −11.3 (11.7) | −13.5 (13.7) |
| diagonal (45°), sides off, beyond 150 m | +14.2 (14.3) | +15.5 (15.6) | +15.5 (15.5) |
| diagonal (45°), beyond 150 m | +1.1 (1.1) | +1.8 (1.8) | +1.9 (2.0) |
| 100 m wide, beyond 150 m | −2.3 (3.3) | −6.5 (7.5) | −10.0 (10.9) |
| 100 m wide, within 150 m | −16.6 | −22.7 | −26.6 |

- **Beyond 150 m the side model is right** within about 2.5 dB at every band and both orientations. A 20° rotation gives +0.2 dB; slender 10 m-wide buildings turned 30–45° come out 3–4 dB pessimistic, −0.7 dB at 60°. The diagonal +2 dB is the raster: it turns the pointed tip into a flat 10 m run.
- **Just behind a thick block the model is optimistic, 8–13 dB square-on, and the corners set that residual, not the roof.** In the reference the roof path is 11–46 dB weaker than the side paths. Deygout over two 90° corners misses the field's creep along the side wall between them, which a surface at grazing incidence holds near zero: 15 m behind the block, 48.6 dB modelled round a side against 64.4 exact; the two meet by 800 m. The roof path has the same limit (P.526 §4.5 does not see the roof's depth), which the 100 m-wide building shows, where the sides hardly count: −2.3 / −6.5 / −10.0 dB beyond 150 m, growing with frequency. No ITU method treats a thick flat-topped block; a correction for corners closer than a few Fresnel radii (UTD slope diffraction) would be the next step. In a city the scattering floor E<sub>s</sub> usually decides that close to a building.
- **Steps and monotonicity** (receivers 1 m apart behind and beside the building, 8 rotations × 4 widths; findings of the second audit, F12): side-caused path-loss steps over 3 dB between neighbours fell from 5,190 to 532 of 103,200 pairs at 2.1 GHz (551 at 3.7 GHz), the largest 12.7 dB (14.8 dB). What remains is the 5 m raster at a corner: a ray that clips a rotated building's corner cell by centimetres goes round it for 6 dB (grazing), one that passes 4.5 m inside for 19 dB. A wider building never lowered the loss with the sides off; with them, 2.6% of comparisons (worst 6.1 dB), all with a face at 20° to the path that the raster turns into a 14 m flat run, which Deygout counts as a second corner. The raster cannot tell a flat face from a shallow staircase.
- **Rows:** unchanged. A continuous row has no edge within 150 m.
- **City blocks (grid-city):** the line-of-sight street against UMa LoS goes from +0.8 (6.3) to +0.4 (5.0) at 2.1 GHz. Side paths round block corners lit the street ends. The diagonal street and the cloud are unchanged within 0.1 dB, because there the scattering floor decides (88% of non-line-of-sight spots).
- **Kyoto:** the geometry check with all of F12's fixes: 66.8 / 80.1 / 75.4 / 79.9%, against 67.7 / 80.3 / 75.7 / 80.1% before the sides. The side paths roughly double the GPU time of a full map (12.2 → 23.6 s; see the summary).

**How it got here: two designs rejected.** The first version measured the building's width at its receiver-side face only and added J(ν) of that one side edge, a thin-screen picture. It agreed with P.526 §5.1 and the 3D Kirchhoff screen (+1.4 / 0.0 / −0.1 dB), but both of those are thin screens too, so the agreement proved little. An adversarial review found 21 problems with it, among them: the width at one face ignores the building's depth and orientation; the "clear way round" test was a binary 300 m corridor; the "exact 2D + 3D sides" reference added a thin-screen correction in dB; no rotated building was tested; and the equations check had a fallback that compared a value with itself. The second version treated each side as the two corners of a box, by Bullington's construction with P.526's tapered correction, the same method as the roof. Against the thick-building reference it was right square-on (−0.5 (2.2) dB at 2.1 GHz) but +10 dB too pessimistic for a building crossed diagonally. That correction is fitted to terrain and adds about 10 dB to a single sharp corner, and diagonal crossings are common in Kyoto's grid. The 45° reference first used the footprint's bounding box, which made the diamond look 10 dB worse than it is; it now uses the true outline. The present version (Deygout over the measured silhouette) is the only one of the three that is right for both shapes.

## F7: street line of sight lacked the breakpoint

**Evidence.** Once F1 opened the streets, the street line was −7.6 dB from 3GPP UMa LoS at 700 MHz. At street level the road (vehicles, people: an effective ground about 1 m up) reflects the direct ray. Beyond d′<sub>BP</sub> = 4(h<sub>BS</sub> − 1)(h<sub>UT</sub> − 1)f/c, about 230 m at 700 MHz and 640 m at 2.1 GHz, the loss grows 40 dB per decade. The simulation's terrain term only has the true ground's reflection (P.526 smooth Earth), which matches open land but not a street.

**Fix.** E<sub>bp</sub> = 18 log d<sub>3D</sub> − 9 log(d′<sub>BP</sub>² + (h<sub>BS</sub> − h<sub>UT</sub>)²), the difference between 3GPP TR 38.901's two UMa LoS branches. It is weighted by how built-up the street is, w<sub>u</sub>: 1 with a building within 16 m, 0 beyond 36 m, linear between. Only what the terrain term does not already give is counted: max(w<sub>u</sub>·E<sub>bp</sub> − L<sub>d</sub>, 0).

On the direct path it competes with the rooftop diffraction: E<sub>u</sub> = −10 log(10<sup>−max(E<sub>b</sub>, E<sub>bp</sub>)/10</sup> + 10<sup>−E<sub>s</sub>/10</sup>). More obstruction never gives less loss. The first version faded E<sub>bp</sub> by the obstruction and used a hard 20 m gate; it was non-monotonic and made 12–17 dB steps, as the review below caught. This is `MODEL.losBp`, on.

**After.** The street line is +0.1 / +0.4 / +0.4 dB from 3GPP UMa LoS (with F6's paths round the site's own roof). Open land is unchanged: two-ray over average ground 0.0 / +1.3 / +2.6.

## F8: the COST-231 Walfisch–Ikegami reference

COST-231's rooftop-to-street term uses −16.9 dB. It comes from a transcription of Ikegami's model that confused reflection loss with the reflection coefficient, making it 8.7 dB optimistic (Har, Watson & Chadney, IEEE Trans. Veh. Technol. 48(5), 1999). ITU-R P.1411-13 eq. 25 uses −8.2. The first validation reported the simulation +6.9 dB above Walfisch–Ikegami in the rows scenario. That was the reference's error: against P.1411-13 it is +1.3 / −1.5 / −2.4 dB.

The lab now draws P.1411-13 §4.2.2.1 (`src/lab/reference.js` `p1411NLoS1`, every constant checked against the PDF by two independent readers), and labels Walfisch–Ikegami with its known offset. Two printing errors in P.1411-13 are corrected as its earlier editions print them:

- eq. 36 should read d<sub>bp</sub> = |Δh<sub>1</sub>|·√(l/λ);
- eq. 30's "log" is log<sub>10</sub>.

## F9: the equations themselves

Every formula of the simulation was checked constant by constant against the cited edition of its primary source:

- ITU-R P.525-5, P.526-16, P.527-6 and P.833-10;
- 3GPP TR 38.901 V17, TR 36.814, TR 36.942, TS 36.213 and TS 36.214;
- COST 231 ch. 4.

The GPU shader was checked against the CPU code. **No formula is wrong.** These slips were fixed:

- the rounded obstacle is P.526-16 §4.2, eq. 32–36, not §4.3;
- TR 36.814's horizontal beamwidth is 70°, not 65°;
- P.833-10 gives three measured data sets, not one;
- the street-width form of the urban macro model is ITU-R M.2135-1's, not an "optional" TR 38.901 UMa form (TR 38.901 keeps it for rural macro only).

Also noted:

- TR 38.901 Rel-19 changed the IRR-glass loss to 25.4 + 0.11 f; the code follows V17.
- The Shannon parameters (α 0.75) are this model's choice; TR 36.942's baseline is 0.6.

The cards in the app are also checked against the engine on every run of `scripts/equations-check.mjs` (lab worlds and Kyoto): each is evaluated again from the variables it shows, with the reference library's independent code where one exists. A value that is not a number fails the check, every card is either checked or listed as display-only with the reason, and no check compares a value with itself. The side card's Deygout loss is recomputed with the reference library's `deygout()`, and the M.2135-1 card is typed again from the Report.

## F11: the review of the fixes themselves

The first implementation of these fixes was reviewed adversarially before being kept. Three independent reviewers covered three lenses:

- the shader against its CPU twin;
- the physics and the standards;
- edge cases.

A fourth reviewer then tried to refute every finding. Of 22 findings, 14 were confirmed; they collapse to six problems:

1. **The refinement test read the coarse bound only at the step's far end.** A step could therefore skip a building that the old coarse-only code had seen. A reproduced path lost a 39 dB shadow. Now the bound is read at every position the step would sample (F1). The "exact" claim in the first version was wrong; it is now measured instead (`refine-check.mjs`).
2. **Inside the own building, 5–7.5 m steps could jump a one-cell street.** The next building then merged into the receiver's own building and lost its roof: a 34 dB jump between neighbouring indoor cells. Now steps inside the building are re-sampled every 5 m.
3. **Indoors, a transparent own building plus the nearest wall in any direction was optimistic.** A phone on a building's shadow side came out 15 dB stronger than the street outside it. Now there are two routes (F4).
4. **The breakpoint fade was non-monotonic and the built-up gate a hard step**, with a probe that only reached 16 m. Now it is max(E<sub>b</sub>, E<sub>bp</sub>) with a smooth weight (F7).
5. **Switching off rooftop diffraction in the sandbox also removed the indoor geometry.** The own building is now detected on the raw heights.
6. **The Kyoto explainer and link-budget readouts** showed formulas that no longer added up to the values. They are updated.

Eight findings were refuted:

- **Street line of sight:** use ITU-R P.1411's street-canyon model instead of 3GPP's. Refuted as a choice between two recognised models, not an error. P.1411 §4.1.2 is a short-range site-specific model (up to about 1 km) with bounds around a median. TR 38.901 UMa LoS is a calibrated macro-cell median, consistent with the UMa NLoS median next to it.
- **The foliage union:** −10 log(a + b − ab) is neither P.833's "smaller loss" rule nor its power sum. True, but the numbers are not wrong: it lies between the two, at most 3 dB below the smaller loss. The wording that described it as "whichever passes more" was corrected.
- **The breakpoint height:** d′<sub>BP</sub> uses the antenna height above its own site. Refuted: on a uniform slope that is the height above the local reflecting plane.
- **GPU cost:** a performance note, already disclosed.
- **Wall-distance quantisation:** real, but within the 5 m raster (at most one step, 2.5 dB).
- **Coarse-grid edge cases:** two findings about clutter cells other than 5 m, a configuration no shipped world reaches.

## F12: the second audit

After F6, three independent auditors read the lab's references and scenarios, the engine's equations (shader and CPU twin), and whether Kyoto runs the model the lab validates; a skeptic for each tried to refute every finding. All 25 findings survived (several downgraded). What was done:

**In the model** (`engine.js` FRAG and `path.js`, identical; GPU = CPU checked after each):

1. **Spurious corners in the side model.** Deygout ran over every cross-section of the silhouette, whose reach was quantised to 0.3 m, and a hard 7.5 m rule counted or dropped the raster's plateaus: the loss round a side flipped by 6–11 dB between neighbouring receivers. Now the corners are the stretched string's vertices, the reach is bisected to 0.005 m, and the secondary corners fade in over 5–15 m (F6).
2. **A building collapsing to one sample.** Where the ray grazed a staircase corner cell, the building's extent stopped at the next clear 2.5 m sample, both ways round ran back through the body, and the side benefit (about 20 dB) vanished; a taller building could give 19.5 dB less loss. One clear sample is now stepped over.
3. **Two switches.** The sides switched on at the building's shadow boundary (steps up to 3.2 dB) and off within 15 m of the antenna (up to 7 dB). Both now fade (F6).
4. **The street field entered buildings twice.** Indoors, the first route carried E<sub>u</sub>, which contains E<sub>s</sub>, and the second E<sub>s</sub>: up to 3 dB optimistic in shadowed buildings, and in 15% of Kyoto's indoor cells the indoor loss came out below the street outside. Each field now enters once (F4). In 400 shadowed buildings of the lab city: −0.8 → +0.3 dB from O2I.
5. **Antennas inside their own building.** The 35 m cap on the antenna height put 17 Kyoto sites (including docomo's 10-sector site on Kyoto Station, 66.6 m) inside the building they stand on, so every path from them began with 55–65 dB of diffraction. An antenna is now never below its own roof + 4 m.

**In the lab:**

6. **Crests between terrain samples.** The ridges' crests stood halfway between two 5 m terrain samples, so the simulation and the parabolic equation (both read the gridded terrain) saw a crest 5 m lower than the closed forms. They now stand on samples; the knife edge is +9.2 dB, not +7.9, and the two ridges +5.0 to +7.0 dB against Deygout, not +4.1 to +6.2 (F5).
7. **P.833 out of scope.** Its eq. 1 is for a terminal in woodland, and it was compared behind the belt too; now only inside (F3).
8. **The rounded obstacle** is now measured to the vertex of the horizon rays, as P.526 §4.2 prescribes (0.4–0.7 dB more on average).
9. **Thin screens and rotation, Hata, O2I.** The thin-screen references use the turned building's true reach; Hata is compared from 1 km only and named as extrapolated above 2 GHz; the O2I reference uses the reference library's entry loss.
10. **The smooth-Earth curve** is the simulation's own function: it is still drawn, no longer compared or called independent. The independent check over the curved Earth is the parabolic equation.

**In the text:** the side model's residual is the corners' as much as the roof's (F6); "from 150 m behind" now is (it was from 150 m from the antenna, 15 m behind the building); the 100 m-wide building is −2 / −6 / −10 dB, not "the same −6 dB"; in the rows the rooftop term decides at 700 MHz, shares at 2.1 GHz and is dominated by the 3GPP median only at 3.7 GHz; agreement with 3GPP UMa where the UMa median is a term of the model is a consistency check, not validation; "exact 3D" is a power sum of exact 2D solutions; stale numbers (F1, F2, F7) and scenario texts are updated.

**Recorded as open:**

- **Relief inside the city and the scattering floor.** The floor E<sub>s</sub> acted on the buildings' diffraction only; terrain loss was added outside it, and no lab scenario had terrain and buildings together. Now addressed: F13.
- **The terrain refinement test is a heuristic.** Profile steps are re-sampled on the 5 m grid where the coarse sample's ν > −2.5, not where a bound says terrain could reach the ray. With a sharp apex exactly on a terrain sample, 10 m steps can straddle it: the knife-edge jitter is 0.9 dB at the 90th percentile, and 1 of 24,000 test paths loses 4.9 dB (`refine-check.mjs`). A max-pooled terrain bound, as the buildings have, would close it.

## F13: terrain in the city

**Evidence.** The second audit (F12) found that the urban sum E<sub>u</sub> = −10 log(10<sup>−E<sub>dir</sub>/10</sup> + 10<sup>−E<sub>s</sub>/10</sup>) acted on the buildings' diffraction only, with all terrain loss added outside it. A new lab scenario, **Relief in the city**, puts the city blocks across three kinds of relief: a 6 m railway embankment in a street 500 m from the site, a sunken river (5 m deep, 60 m wide) at 900 m, and a 40 m ridge at 1.1–1.4 km with the city continuing behind it. It showed two problems:

1. **Local relief stacked on building shadow, outside the scattered field.** Where the river bank and the buildings both shadow a street spot, the bank's 18 dB was added on top of an urban term already set by E<sub>s</sub>: +11 dB over the same street without the river (2.1 GHz), more loss than the scattered field from the buildings around the river allows.
2. **Behind large-scale terrain, the roofs' shadow vanished.** Bullington's single equivalent edge merges a ridge and the roofs near the receiver; the buildings then add almost nothing (E<sub>b</sub> is measured beyond the terrain's own Bullington loss, which the ridge now sets). Against the exact 2D solution (parabolic equation, vertical plane, no ground reflection) for a 45 m building 200 m behind a 40 m ridge, the direct path was −11.2 / −19.6 / −25.2 dB too optimistic. This was in the model from the start; it only showed once a scenario combined the two.

**The standards.** ITU-R P.2108 §3.1 (the same method as P.1812 §4.7) computes the path "to/from the height of the representative clutter height" and adds the terminal's clutter loss on top: relief that stays below the roofs does not enter the path loss of the street's scatterers. ITU-R P.526-16 §4.3 treats two isolated edges: the one with the larger ν against the direct path is the main edge, the other is taken against the sub-path through it, and a correction T<sub>c</sub> = [12 − 20 log<sub>10</sub>(2/(1 − α/π))](q/p)<sup>2p</sup> (0–6 dB, eq. 41) removes Deygout's overestimate.

**Fix** (`MODEL.localRelief`, on; `engine.js` FRAG and `path.js`):

1. **The representative clutter height** R<sub>c</sub>: the average building height within 100 m (40 samples), weighted by how built-up the surroundings are (full from 8 building samples of 40, a 20% plan-area fraction; open land 0).
2. **The split.** The complete method is run twice: to the receiver (L<sub>d</sub>) and to the receiver raised to R<sub>c</sub> (L<sub>d,large</sub>, the terrain that shadows the roofs too). The local part L<sub>d,loc</sub> = L<sub>d</sub> − L<sub>d,large</sub> (relief below the roofs) joins the buildings' shadow inside the urban sum: E<sub>dir</sub> = L<sub>d,loc</sub> + max(E<sub>b</sub>, E<sub>bp</sub>), and L = L<sub>bf</sub> + L<sub>d,large</sub> + E<sub>u</sub> + …
3. **The receiver's horizon as a second edge.** Behind large-scale terrain, P.526 §4.3 over two edges: E, the large-scale path's Bullington equivalent edge, and S, the receiver's horizon (the steepest point it sees over terrain and buildings), where S is a building (a terrain horizon is the terrain's own edge). P.526's tapered correction (eq. 57) is applied once over the two-edge loss, as §4.5 applies it to its own. It counts as far as it exceeds L<sub>d,large</sub> and the vertical-plane result, from 6 dB of large-scale terrain loss (in proportion below).

**After.**

*The two-edge construction against the exact 2D solution* (single-building scenario with its "ridge before it" option; sides off, so that both see the vertical plane only; mean (RMS), dB):

| One building behind a ridge | 700 MHz | 2.1 GHz | 3.7 GHz |
|---|---|---|---|
| 45 m building, 40 m ridge: Bullington before | −11.2 (12.6) | −19.6 (20.6) | −25.2 (26.1) |
| 45 m building, 40 m ridge: with §4.3 | −0.6 (5.2) | −5.7 (8.3) | −9.2 (11.1) |
| 25 m building, 30 m ridge: Bullington before | −0.8 (5.2) | −3.2 (7.5) | −4.4 (8.9) |
| 25 m building, 30 m ridge: with §4.3 | +6.2 (7.1) | +5.9 (7.4) | +6.3 (8.0) |
| 15 m building, 40 m ridge (hidden): before / with §4.3 | +6.4 / +7.2 | +5.9 / +6.9 | +5.1 / +6.3 |

Over the three geometries the RMS falls from 13.3 to about 8 dB. What remains for the tall building is the thick flat roof's own residual (the same building alone, without the ridge: −7.5 dB at 2.1 GHz, F6); the +6 dB where the two edges are comparable is the tapered correction's +6 to +9 dB on ideal sharp edges, the same as the single knife edge (F5).

*Relief in the city* (what the relief adds, the simulation minus the same city without relief; 700 MHz / 2.1 GHz / 3.7 GHz; before = the switch off):

| Zone, street | now | before | P.2108's construction (terrain to the roofs) |
|---|---|---|---|
| river, parallel street (shadowed) | +6.1 / +6.0 / +5.8 | +8.2 / +10.9 / +12.5 | 0 |
| river, site's street (in sight) | +16.0 / +18.1 / +19.4 | +16.1 / +18.3 / +19.7 | 0 |
| embankment, site's street | +3.7 / +6.2 / +6.3 | +3.8 / +6.5 / +6.7 | +0.2 |
| ridge, site's street | +14.9 / +25.6 / +28.8 | the same | +25.3 / +29.5 / +31.9 |
| ridge, parallel street | +9.3 / +9.9 / +10.4 | +3.9 / +4.2 / +4.6 | +25.3 / +29.5 / +31.9 |
| open city (control) | 0 | 0 | 0 |

- **Same block, either raster:** the embankment as terrain or as a 6 m building block gives the same answer to 1.3–1.8 dB on average behind it.
- **The ridge's terrain loss to the roofs** (L<sub>d,large</sub>: 25.2 / 29.4 / 31.9 dB) equals P.2108's to 0.1 dB; behind the ridge along the site's street, which has no roofs in its way, the simulation follows it.
- **Where P.2108's construction and the simulation part.** In a street in sight of the antenna the river bed still costs 16–19 dB: the receiver is 5 m below the bank, in the direct path's shadow, with the scattered field (35–37 dB) weaker than what remains. P.2108's A<sub>h</sub> is a statistical end correction that knows neither street orientation nor a terminal below the surrounding ground, so it does not decide this. In the parallel street behind the ridge the simulation adds 9–10 dB to P.2108's 25–32: that street runs along the path, so the receiver's horizon is the ridge, not a roof, and the field comes down the street canyon; part of the gap is also the building rows near the antenna, which Bullington merges with the ridge on the antenna's side, where no second edge is taken. Which is closer is what measurements must decide.
- **Unchanged:** every terrain-only scenario (open field, knife edge, two ridges, rounded hill, valley, horizon, forest) to 0.05 dB; the rows move by −0.3 dB at 700 MHz (P.1411: +1.6 → +1.3), as the smooth-Earth part of the street-level terrain loss joins the urban sum.

**Kyoto.** On 2,000 random street spots per run, the best server's RSRP changes by more than 1 / 3 / 6 dB at 2.8 / 1.4 / 0.6% of them for docomo at 2.1 GHz (mostly stronger: river banks, embankments and cuttings in built-up areas) and at 9.9 / 5.2 / 2.4% for SoftBank at 3.7 GHz (7.4% stronger, 2.5% weaker). The largest weakenings, 13–18 dB, are behind the north-western and eastern hills, where the signal is already −140 to −150 dBm, far below use. The geometry check is unchanged within 0.2 points (66.8 / 80.0 / 75.5 / 80.1% with it, 66.8 / 80.1 / 75.4 / 79.9% without). The spots with the largest changes are in `docs/figures/relief-spots.json` (`node scripts/relief-spots.mjs`): that is where a drive test tells the two treatments apart.

Spots within a phone's range where the two treatments differ most (docomo, 2.1 GHz, street level; RSRP in dBm):

| lat, lon | now | before F13 | change |
|---|---|---|---|
| 34.97192, 135.67907 | -90.7 | -103.6 | +12.8 |
| 35.04862, 135.73779 | -105.5 | -116.3 | +10.8 |
| 34.97868, 135.69353 | -84 | -93.4 | +9.4 |
| 34.96489, 135.66954 | -92.6 | -101.3 | +8.7 |
| 34.99202, 135.75456 | -78.6 | -87 | +8.5 |
| 34.9629, 135.80528 | -83.4 | -91.7 | +8.3 |

**Measurements needed.** The lab cannot decide the levels: its exact solution has no scattering, and P.2108's A<sub>h</sub> is a median end correction. A drive test along the Kamo river walkways and the streets beside them, behind the JR and Keihan embankments, and in Yamashina and the northern hill districts behind the ridges, with RSRP against EARFCN, would settle both the floor's role in local relief and the size of the second edge behind terrain.

## F10: things that are right as they are

- **Antenna pattern, tilt, EIRP and free space:** exact (0.00 dB).
- **The curved Earth:** −0.3 / −0.4 / −0.3 dB against the exact solution over a smooth sea out to 41 km, RMS 0.9–1.9 dB.
- **Open ground:** the simulation keeps no reflected ray, so it sits on the mean of the two-ray lobes, and its P.526 smooth-Earth term reproduces the 40 dB per decade fall-off (0.0 / +1.3 / +2.6 against two rays over average ground). Modelling the lobes would need the true ground's roughness and a deterministic phase, and would not be more accurate for a planning map.

## Reproducing

```
node scripts/pe-selftest.mjs                         # the reference solver against exact solutions
node scripts/rf-validate.mjs                         # all scenarios × 3 bands (figures, lab-validation.json)
node scripts/refine-check.mjs                        # the sampling shortcut against re-sampling every step
URL=… node scripts/equations-check.mjs              # every equation card against the engine (lab worlds + Kyoto)
URL=… node scripts/lab-check.mjs                     # lab: GPU map against the CPU tracer
URL=… node scripts/rf-check.mjs 0 b1                 # Kyoto: GPU map against the CPU tracer
URL=… node scripts/relief-spots.mjs                   # Kyoto: where terrain in the city (F13) changes the prediction most
URL=… node scripts/rf-calib.mjs '{"final":{}}'       # Kyoto: the geometry check, all operators
```

`docs/figures/lab-validation-before.json` keeps the numbers of the model before these fixes; `lab-validation.json` has the current ones.
