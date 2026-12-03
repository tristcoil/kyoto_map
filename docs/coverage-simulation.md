# Mobile coverage simulation for Kyoto: method, assumptions, calibration, roadmap

This document describes the radio coverage simulation behind the app's *Mobile network* layer (Layers → Mobile
network, or <kbd>C</kbd>): what the data contains, how the network is reconstructed from it, the propagation
model, how the model was calibrated, what it cannot know, and how to make it more realistic. The Japan mode runs
the same simulation, unchanged, on any area of Japan: §9 says what it is given there and how it compares.

**The same explanation is in the game.** In the *Mobile network* panel, *How the simulation works* opens an
illustrated explainer of every step; its figures are drawn by the same code as the map, from the run on screen.
Its section *Your spot, step by step* takes the spot you clicked and fills every formula with that spot's own
numbers; every legend, link-budget row and readout links to its explanation. The figures below are exported from
it (`node scripts/doc-figures.mjs`).

![The coverage simulation in the app: docomo at 2.1 GHz, signal (RSRP) in central Kyoto](figures/app-network.jpg)

![The pipeline: cell reports, masts and antennas, link budget, path per 10 m, best cell and interference, maps](figures/fig-pipeline.png)

Code: `src/rf/physics.js` (every formula, with its source), `src/rf/path.js` (one path on the CPU),
`src/ui/method.js` (the in-app explainer), `src/ui/charts.js` and `src/world/rflink.js` (path profile, link
budget, 3D path and beams), `scripts/rf-check.mjs` and `scripts/rf-calib.mjs` (checks), `scripts/fetch-cells.mjs` (data and reconstruction), `scripts/fetch-plateau.mjs` and
`scripts/fetch-dem5.mjs` (surveyed buildings and terrain), `src/rf/engine.js` (surface model, link budget, GPU
propagation, statistics), `src/rf/traffic.js` (traffic and load by hour), `src/rf/measure.js` (drive-test logs
and calibration), `src/rf/display.js` (maps), `src/world/cells.js` and `src/world/drive.js` (map layers),
`src/net/panel.js` (the panel, shared by the Kyoto and Japan modes), `src/japan/rf/` (the Japan mode's simulation
areas, §9).

## 1. Starting point: what the data is, and is not

The only open source of base-station data for Japan is crowd-sourced: **OpenCelliD** (CC BY-SA 4.0). Phones
report the cells they see together with their own GPS position. For each cell the database keeps:

| Field | Meaning | Use |
|---|---|---|
| MCC, MNC | country, operator (440-10 docomo, 440-50…54 au, 440-20 SoftBank, 440-11 Rakuten) | operator |
| radio | GSM / UMTS / LTE / NR | technology |
| cell | LTE: ECI = eNodeB × 256 + local cell id (LCID); NR: NCI | grouping into sites and sectors |
| area | TAC | display only |
| unit | PCI (filled for < 10% of cells here) | unused |
| lon, lat | **average position of the reports**: the centre of the area the cell serves, not its mast | site and azimuth estimation |
| samples, updated | number of reports, last report | weighting, display |

There is **no frequency (EARFCN), no antenna azimuth, height, tilt or power** in it. Japan publishes no open
list of mast coordinates; the MIC licence database (総務省 無線局等情報検索) gives only the municipality.
Everything the simulation needs beyond the table above is therefore *estimated from the geometry* or
*assumed from typical deployments*, and each such step is listed below.

The snapshot used (via the PMTiles mirror on Source Cooperative, no account needed) is from June 2024: 8,300
cells in the model's 14.6 × 12.2 km (LTE 7,167, NR 33, 3G 1,100: Japan's 3G networks have since closed).

![How the inputs are built: OpenCelliD, PLATEAU, GSI elevation and OpenStreetMap trees, processed once by scripts, read by the GPU](figures/fig-build.png)

## 2. Reconstructing the network

### 2.1 Cell numbering: which cells share an antenna, which share a mast

One eNodeB number is **not** one mast in Japan: operators widely use remote radio heads (光張り出し基地局), so
one eNodeB feeds antennas in several places; and they often run a separate eNodeB per band on the same mast.
The numbering inside an eNodeB still carries structure. Each hypothesis below was tested on the data itself by
the mean distance of cell centres to their group centre (smaller = cells that really belong together):

| Operator | Rule | Scatter (vs whole eNodeB) |
|---|---|---|
| docomo | LCID = carrier × 16 + sector: cells with the same low hex digit point the same way | 157 m (365 m) |
| SoftBank | same direction on another carrier: LCID + 50 | 47–56 m (489 m) |
| au | same direction on another carrier: LCID + 10 | 176 m (354 m) |
| Rakuten | one eNodeB = up to 4 masts, LCID 1–3, 4–6, 7–9, 10–12 | 343 m (1,301 m) |
| docomo | masts: sectors 0–2 and 3–5 | 277 m |

Procedure (`scripts/fetch-cells.mjs`):

1. **Sectors:** LTE cells grouped by eNodeB and the direction key above (split again if the members are more
   than 450 m apart). Position = mean of the members' centres, weighted by √reports.
2. **Masts per eNodeB:** by the operator's site numbering where the data confirms one (docomo, Rakuten), else
   by average-linkage clustering of sector centres within 420 m (two sectors with the same key are never one
   mast).
3. **Masts across eNodeBs:** masts within 120 m merge (another band's eNodeB on the same mast: 647 of the
   final 1,765 masts are fed by more than one eNodeB); a lone sector within 300 m of a mast joins it when it
   lines up with one of its directions (< 40°) or fills a gap (> 60°).
4. **Antenna directions:** a mast's sectors within 35° of each other are one physical antenna (several
   carriers). The mast is the mean of its antennas' centres (the centres ring the mast: median distance
   157 m). Each antenna's **azimuth** is the bearing from the mast to its centre, because a cell's measured
   centre lies out along its main lobe.
5. **5G:** NR cells join the nearest sector of their operator within 350 m (non-standalone 5G sits on LTE
   masts).

Result: **1,765 masts, 3,904 antennas** (docomo 405 / 831, au 333 / 703, SoftBank 697 / 1,674, Rakuten
330 / 696); 653 cells were seen alone (no direction known).

![A reconstructed site: measured cell centres coloured by antenna around the mast, each line one antenna's azimuth](figures/fig-site.png)

### 2.2 Estimated antenna parameters

| Parameter | Estimate | Why |
|---|---|---|
| Height | tallest roof within 45 m + 4 m, kept between 20 and 35 m, but never below the roof of the site's own building + 4 m; no roof ≥ 6 m: 25 m tower; lone cells 12 m | Kyoto's height limits (31 m in the centre); calibration (§5) found heights matter little |
| Azimuth | bearing mast → measured centre; unknown on lone cells | §2.1 |
| Downtilt | atan((h − 1.5) / r_edge) + 0.5 × vertical beamwidth, r_edge = 0.6 × distance to the next mast (150–1500 m), max 14° | aims the upper half-power beam at the cell edge |
| Power | reference signal per resource element (RS EPRE): LTE 46 dBm over the carrier's subcarriers (≈ 15–16.5 dBm), 1 dB feeder loss | typical macro set-up |
| Band | chosen by the user among the operator's licensed bands; every mast is assumed to carry it (5G: only masts where NR was measured, unless switched off) | the data has no frequencies |

| Horizontal pattern | Vertical pattern |
|---|---|
| ![Horizontal antenna pattern: a real 65 degree panel and the 90 degree pattern used](figures/fig-antenna-h.png) | ![Vertical antenna pattern with tilt](figures/fig-antenna-v.png) |

![Downtilt geometry: the beam centre meets the ground inside the cell, the upper half-power edge reaches the cell edge](figures/fig-tilt.png)

### 2.3 Bands (Kansai licences) and link budget defaults

| Band | f (MHz) | Carrier | RS EPRE (dBm) | Antenna gain | Vertical beam | Operators |
|---|---|---|---|---|---|---|
| 700 MHz B28 | 773 | 10 MHz | 16.5 | 15 dBi | 15° | all four (Rakuten 3 MHz) |
| 800 MHz B19/18/26 | 875 | 15 MHz | 16.0 | 15.5 dBi | 13° | docomo, au |
| 900 MHz B8 | 950 | 15 MHz | 16.0 | 15.5 dBi | 12° | SoftBank |
| 1.5 GHz B21/B11 | 1490 | 15 MHz | 15.5 | 16.5 dBi | 9.5° | docomo, au, SoftBank |
| 1.7 GHz B3 | 1850 | 20 MHz | 15.2 | 17.5 dBi | 8° | all four |
| 2.1 GHz B1 | 2140 | 20 MHz | 15.2 | 18 dBi | 7° | docomo, au, SoftBank |
| 2.5 GHz B41 | 2620 | 20 MHz | 15.2 | 18 dBi | 7° | au, SoftBank |
| 3.5 GHz B42 | 3500 | 20 MHz | 15.2 | 18 dBi | 7° | docomo, au, SoftBank |
| 3.7 GHz n77/n78 | 3750 | 100 MHz, 30 kHz SCS | 17.8 (200 W) | 24 dBi SSB beam | 10° | all four |
| 4.5 GHz n79 | 4600 | 100 MHz | 17.8 | 24 dBi | 10° | docomo |

UE: 1.5 m above ground (indoors: ground floor), 0 dBi, noise figure 7 dB (LTE) / 9 dB (NR).

## 3. The surface the signal crosses

- **Terrain:** GSI's 5 m laser-survey elevation (国土地理院 基盤地図情報 DEM5A, tiles `dem5a_png` at zoom 15),
  with DEM10B filling the 1.7% of the map the laser survey does not cover (wooded hills); resampled to a 5 m
  grid, 16-bit decimetres (`public/data/dem5.png`, `scripts/fetch-dem5.mjs`). Real heights: the model on
  screen is terraced and exaggerated 1.6×, the simulation uses the survey values. Without the file the
  simulation falls back to the 20 m grid.
- **Buildings:** surveyed heights from PLATEAU, MLIT's 3D city model (Kyoto City 2025, CityGML,
  `bldg:measuredHeight`): 416,709 buildings over the map, rasterised at 5 m from their footprint polygons
  (`public/data/plateau-dsm.png`, `scripts/fetch-plateau.mjs`; the 2.7 GB archive is read with HTTP range
  requests, only the ~165 one-kilometre tiles that overlap the map). Median height 7.9 m, 90% under 11 m,
  1,639 above 31 m, the tallest 130.5 m (Kyoto Tower). Where PLATEAU has no data, the model's own blocks,
  temple and shrine halls and hand-made landmarks remain. The same survey also gives the model on screen its
  heights: 264,914 of its 272,511 blocks take the upper quartile of the surveyed heights under them (before,
  most OpenStreetMap buildings sat at a default 6 or 9 m).
- **Vegetation:** the model's 276,163 trees as canopy (height ≈ 1.6 × crown radius + 4 m, at most 24 m).
- A second grid holds the maximum of each 4 × 4 block (20 m), used for far samples so no rooftop is skipped.

## 4. Propagation model

For every 10 m cell of the map (1,460 × 1,220) and every candidate sector:

    RSRP = P_RE + G_max + A(φ, θ) − PL                                   (dBm per resource element)

**Antenna pattern** (3GPP TR 36.814): A_H = −min(12 (φ/φ3dB)², A_m), A_V = −min(12 ((θ − tilt)/θ3dB)², SLA_V),
A = −min(−(A_H + A_V), A_m), with φ the angle off the azimuth and θ the depression angle. Lone cells: omni.

**Path loss**, along the vertical profile from the receiver to the antenna. Samples every 5 m near the
receiver (streets, facades), growing 7% per step to at most 20 m, never so sparse that they run out before
the antenna (up to 512 per path); steps above 7.5 m read a 20 m grid that keeps the tallest roof of each
cell, as a bound: wherever that bound (or crowns, or the terrain) could come within reach of the ray (ν > −0.78),
the step is re-sampled every 5 m, so narrow streets stay open and crests are not clipped
([propagation-findings.md](propagation-findings.md) F1):

    PL = FSPL(d3D) + L_terrain + L_urban + L_foliage (+ L_BEL + 0.5 dB/m inside)

- **Free space:** 20 log10(d) + 20 log10(f_MHz) − 27.55 (d in m; ITU-R P.525).
- **Terrain diffraction:** the method ITU-R P.526-16 (11/2025) recommends for an automatic calculation over
  any profile (§4.5). The Bullington construction (§4.5.1) replaces all obstacles by one knife edge where the
  horizon lines from the two terminals meet (on a line-of-sight path: the point with the largest ν), with
  J(ν) = 6.9 + 20 log10(√((ν − 0.1)² + 1) + ν − 0.1) for ν > −0.78 (eq. 31) and a tapered correction,
  L_b = L_uc + [1 − exp(−L_uc/6)](10 + 0.02 d) (eq. 57). The complete method (§4.5.2) adds the spherical-Earth
  diffraction (§3.2, §3.1.1; ground ε = 15, σ = 0.005 S/m, vertical polarisation) over a smooth surface fitted
  to the profile: L_terrain = L_ba + max(L_sph − L_bs, 0) (eq. 66). Earth bulge d1·d2 / (2 k R), k = 4/3, on
  every profile point. (Until November 2026 the model used Deygout's three-edge construction, an older
  textbook method that P.526-16 no longer uses for general paths; the geometry check below is unchanged by the
  switch: docomo 67.0 → 67.1%, SoftBank 76.2 → 75.7%.)
- **Urban excess:** Bullington over terrain + buildings (the PLATEAU surface) gives L_b,all; the buildings add
  E_b = L_b,all − L_ba by diffraction. In a city energy also reaches the street by reflection and scattering;
  that level is taken from the 3GPP TR 38.901 UMa model, E_s = PL_NLoS − FSPL + c with
  PL_NLoS = max(PL_LoS, 13.54 + 39.08 log10 d3D + 20 log10 fc − 0.6 (hUT − 1.5)) and PL_LoS with its breakpoint
  (effective environment height 1 m); c = 0 dB, the standard's median (the geometry check cannot tell −6 to
  +3 dB apart). The two paths add as powers: L_urban = −10 log10(10^(−E_dir/10) + 10^(−E_s/10)).
- **Terrain in the city** (findings F13): the terrain loss is split at the local roof height, as ITU-R P.2108 §3.1
  computes a path to the representative clutter height. The large-scale part (the complete method to the receiver
  raised to the average roof height around, weighted by how built-up the surroundings are) shadows the street's
  scatterers too and stays outside the urban sum; the rest, relief below the roofs (a river bank, an embankment),
  joins the buildings' shadow: E_dir = L_d,loc + max(E_b, E_bp). Behind large-scale terrain, the receiver's horizon
  (where it is a building) is taken as ITU-R P.526-16 §4.3's second edge after the large-scale path's equivalent
  edge, which Bullington's single edge would merge away; the tapered correction is applied once over the two.
- **Foliage:** Weissberger's model for the length of the ray inside tree crowns above any roof (≤ 400 m), or
  diffraction over the crowns (Bullington with the crown tops as obstacles), combined as a union,
  −10 log(a + b − ab), close to the smaller loss: ITU-R P.833's saturation behind deep woodland (findings F3). Crowns are taken from 30% of
  the tree's height to its top, so a ray at street level passes under them.
- **Around a building's sides:** the building that obstructs a path most (the largest ν) also diffracts around
  its two sides, as ITU-R P.526-16 §5.1 does for a finite-width obstacle. Its silhouette seen from above (its reach
  across the path at up to 17 cross-sections) gives the corners, the vertices of the string stretched over it;
  Deygout's method over them gives the loss round each side (a secondary corner within one 5 m cell of the main one
  counts nothing, from 15 m fully), and the terrain and buildings under the way round add theirs. The roof path and
  the two side paths add as powers, the side paths fading in over the building's shadow boundary and as it moves
  away from the antenna (findings F6).
- **Street-level line of sight** in built-up places (a building within 20 m): beyond the breakpoint
  4(hBS − 1)(hUT − 1)f/c the road's reflection (an effective ground 1 m up) makes the loss grow 40 dB per decade,
  3GPP TR 38.901 UMa LoS (findings F7).
- **Indoors** (cells under a building): the receiver's own building is never a diffraction edge, at any depth;
  instead the 3GPP TR 38.901 building entry loss (low-loss: 30% glass, 70% concrete; high-loss: IRR glass) plus
  0.5 dB per metre inside, over two routes added as powers, each outdoor field entering once: the direct or
  diffracted field through the wall the path crosses (at any depth), and the scattered street field (E_s) through
  the nearest exterior wall in any of 8 directions (up to 50 m) (findings F4). At 2.1 GHz: 12 dB (traditional) or 23 dB (modern glass).

The steps in figures (all from the in-app explainer):

![Free-space loss over distance for 700 MHz, 2.1, 3.7 and 4.5 GHz](figures/fig-fspl.png)

![The first Fresnel zone between an antenna and a receiver](figures/fig-fresnel.png)

| One knife edge | The knife-edge loss J(ν) |
|---|---|
| ![A knife edge above the direct line, inside the first Fresnel zone](figures/fig-knife.png) | ![The knife-edge diffraction loss J(nu), ITU-R P.526 eq. 31](figures/fig-jnu.png) |

![The Bullington construction on a real Kyoto path: horizon lines from both ends meet at the equivalent knife edge](figures/fig-bullington.png)

![The bare terrain of the same path with the smooth surface P.526 section 4.5.2 fits to it](figures/fig-smooth.png)

![Spherical-Earth diffraction loss over smooth ground, antenna 25 m, phone 1.5 m](figures/fig-spherical.png)

![A street seen across: diffraction over the roof edge, and reflections and scattering off facades](figures/fig-street.png)

| The scattering floor E_s | How E_b and E_s combine |
|---|---|
| ![The 3GPP urban macro NLoS loss above free space over distance](figures/fig-scatter.png) | ![The urban loss for a building diffraction E_b with E_s at 20 and 30 dB](figures/fig-combine.png) |

| Foliage | Building entry |
|---|---|
| ![Weissberger foliage loss over crown depth](figures/fig-foliage.png) | ![3GPP building entry loss over frequency, traditional and modern glass](figures/fig-entry.png) |

**Results per cell:** best server, second server, and the total power of all cells (with the traffic model,
§4.3, each cell's power weighted by its load).

- **SINR** = S_best / (Σ_other ρ_k S_k + N), with N = −174 dBm/Hz + 10 log10(SCS) + NF and ρ_k the load of
  each neighbour (one value for all, or per cell from the traffic model).
- **RSRQ** (TS 36.214) = S / (S (4 + 8 ρ_s) + Σ_k S_k (4 + 8 ρ_k) + 12 N): RSRP over the RSSI of a resource block
  on the reference-signal symbols, two-port CRS (4 reference + 8 data resource elements, the data busy by the
  load). From −6 dB (idle, alone) to −10.8 dB (full load) without interference.
- **Modulation:** CQI table 1 (TS 36.213 Table 7.2.3-1) with typical 10%-BLER SINR thresholds: QPSK from
  −6.7 dB, 16QAM from 5.9 dB, 64QAM from 11.7 dB; 256QAM (table 2) from 22.7 dB, where its lowest code rate
  matches 64QAM's highest efficiency.
- **Overlap:** how many other cells arrive within 6 dB (and 3 dB) of the best (the shader keeps the four
  strongest): handover zones and, from four, pilot pollution.
- **Distance** to the serving mast (overshooting cells), and **what limits the signal** for the best cell:
  line of sight (losses beyond free space < 6 dB), else the largest of the terrain, urban and foliage losses.
![A resource block on a reference-signal symbol: what RSRP measures and what RSSI adds up](figures/fig-rb.png)

![Spectral efficiency over SINR: Shannon, the bound used, and the CQI table 1 steps with modulation regions](figures/fig-efficiency.png)

- **Speed (downlink):** 0.75 × log2(1 + SINR) bit/s/Hz up to 7.41 (256QAM), × 2 (LTE) or 4 (NR) MIMO layers
  above 12 dB, × bandwidth × 0.72 (overheads), × 0.74 on TDD bands (B41, B42, n77/n78, n79: LTE configuration
  2 / NR DDDSU), × (1 − ρ_serving): the share of the carrier other users leave (processor sharing). Zero below
  −6 dB SINR or −122 dBm.

![Downlink speed over SINR, empty cell: LTE 20 MHz 2x2 and 5G 100 MHz 4x4 TDD](figures/fig-speed.png)

The maps (docomo, 2.1 GHz, central Kyoto, 50% load):

| Signal (RSRP) | Quality (SINR) |
|---|---|
| ![RSRP map](figures/map-rsrp.jpg) | ![SINR map](figures/map-sinr.jpg) |
| **RSRQ** | **Modulation** |
| ![RSRQ map](figures/map-rsrq.jpg) | ![Modulation map](figures/map-modulation.jpg) |
| **Overlap (cells within 6 dB)** | **Distance to the server** |
| ![Overlap map](figures/map-overlap.jpg) | ![Distance map](figures/map-distance.jpg) |
| **What limits the signal** | **Speed** |
| ![Map of what limits the signal: line of sight, buildings, hills, trees](figures/map-cause.jpg) | ![Speed map](figures/map-speed.jpg) |

### 4.1 Uplink

The phone transmits at full power, P_UE = 23 dBm (power class 3). Path loss and antenna gain are the same in
both directions, so the power at the base station is P_UE + RSRP − P_RE. Noise: −174 dBm/Hz + base-station
noise figure 5 dB + interference rise 10 log10(1 + 4 ρ̄) (3 dB at 25% load, 4.8 dB at 50%). A power-limited
phone gains from more bandwidth, so the scheduler grants as much as keeps the SNR above −10 dB, up to 90% of
the carrier; 0.6 × Shannon, capped at 4.87 bit/s/Hz (the 64QAM peak of 75 Mbit/s on 100 resource blocks
after control channels and reference signals), × 0.23 on TDD bands, × (1 − ρ_serving). No power control
(full-buffer upper bound) and one transmit antenna.

![Uplink speed over RSRP, empty cell: LTE 2.1 GHz 20 MHz and 5G 3.7 GHz 100 MHz TDD](figures/fig-uplink.png)

### 4.2 Reliability (coverage probability)

The simulated RSRP is a median. Around it, the real value varies with shadowing (obstacles the 5 m surface
does not hold: vehicles, small structures, trees in leaf) and with the error of the estimated antennas:
log-normal with σ = 8 dB outdoors (3GPP TR 38.901 UMa NLOS shadow fading is 6 dB; the rest is model error),
indoors combined with the spread of the building entry loss (TR 38.901 §7.4.3: 4.4 dB traditional, 6.5 dB
modern glass) to 9.1 / 10.3 dB. When a drive test calibrates the band (§5.2), σ becomes its cross-validated
RMS error.

The map shows the chance that RSRP ≥ −110 dBm from the best **or** the second cell (the phone hands over).
Shadowing on the two links is correlated 0.5 between different masts (the usual inter-site value) and fully
on the same mast. With X_i = r_i + σ(√ρ Z + √(1 − ρ) ε_i):

    P = 1 − E_Z[ (1 − Φ((r_1 + σ√ρ Z − T) / (σ√(1 − ρ)))) · (1 − Φ((r_2 + σ√ρ Z − T) / (σ√(1 − ρ)))) ]

with the expectation over the shared part Z by five-point Gauss–Hermite quadrature, in the fragment shader.

| The spread around a median | Reliability over the margin |
|---|---|
| ![Log-normal spread around a median 6 dB above the threshold](figures/fig-shadowing.png) | ![Reliability over the margin for one cell and two equal cells](figures/fig-reliability.png) |

### 4.3 Traffic and load by time of day

Interference and speed depend on how busy each cell is, and that follows where people are. From PLATEAU:
floor area per 50 m cell in four classes (`public/data/plateau-use.bin`): homes (use codes 411–412, 70% of
mixed homes 413–415), business (offices, shops, hotels, public offices: 401–404, 421, 30% of 413–414),
schools and hospitals (422), industry and storage (431–454); unknown use (461) half homes, half business.
Floor area is footprint × storeys (from the height where storeys are missing: 3.2 m per storey in homes, 4 m
in business, 6 m in industry). PLATEAU's `uro:totalFloorArea` is often the floor area of a whole complex
repeated on each of its parts (a 36 m² block of flats carrying 8,773 m², school campuses adding up to 53 km²),
so it is used only where it agrees with the geometry (0.3–3×). Totals over the map: homes 53.9 km², business
20.4 km², schools and hospitals 11.6 km², industry 5.9 km².

- **People present** = floor area × density at full occupancy × occupancy at the hour. Densities: 1 resident
  per 38 m² of home (the housing survey's floor area per person), 1 per 32 m² of business, 45 m² of schools
  and hospitals, 100 m² of industry: about 1.4 million residents at night and 1.1 × that by day, Kyoto's
  day/night population ratio. Occupancy by hour (weekday): ~97% at home overnight, 46% at midday; offices and
  shops 95–100% from 10:00 to 16:00; schools 8:00–16:00.
- **Mobile data per person** by hour, relative to the busiest hour: low overnight (0.16 at 4:00), a lunch
  peak (0.85 at 12:00) and the daily peak late in the evening (1.0 at 22:00), the shape Japanese networks
  report.
- **Load of an antenna:** after a first pass shows who serves where, each antenna sums the traffic of the
  people in its area, each 10 m cell divided by its spectral efficiency (a user at the edge needs several
  times more resource blocks per megabit than one near the mast). Absolute traffic per person, the
  operators' spectrum per site and their small cells are unknown, so the load is relative: the median
  antenna is 40% busy at its own busiest hour; across antennas the load grows with the square root of their
  peak traffic (operators add capacity where the traffic is), ρ = 0.4 × (x(h) / x_peak) × (x_peak / median)^0.5,
  between 5% (reference signals and control channels) and 100%.
- **Second pass:** the propagation runs again with every cell's power weighted by its load, so SINR,
  speed and the uplink's interference rise follow the hour. Changing the hour reuses the first pass (about
  3 s); the full run takes about 8 s.

SoftBank, 2.1 GHz: median antenna load 35% at 22:00 (55 of 1,671 antennas at 80% or more), 33% at 12:00 (14),
7% at 3:00; median street SINR 5.1, 5.6 and 11.9 dB. At night the residential north and west are the busy
areas; at midday the station and the business district are.

![Occupancy of homes, business and schools, and mobile data per person, by hour on a weekday](figures/fig-hours.png)

**One operator at a time.** Operators use separate frequencies and masts, so a run is one operator on one band
(only its cells count as servers and interferers) and the map shows that run alone, captioned with operator,
band and map. The radio path panel compares the four operators at a clicked spot on the same band, each traced
on the CPU for that spot only.

**What is computed.** A run computes only the tiles asked for: those under the camera's view (with a 300 m
margin), more as the camera moves, the whole map on request (*Compute the whole map*), and always the whole
map for the traffic model (its loads need every antenna's full serving area). Finished tiles are read back to
the CPU asynchronously (no frame stalls). Finished runs stay in a cache of three (each ~57 MB of float arrays),
so switching back to an operator or band is instant. Measured on a Radeon 780M, docomo 2.1 GHz: the first
view (39 km² of 178) in 0.7 s of GPU time, 1.9 s after opening the layer including loading the survey data;
another operator 0.55–0.6 s; back to a cached one 4–6 ms; a 1.5 km pan computes only the 14 new tiles; the
whole map 2.4 s.

**Computation:** a WebGL2 fragment shader with two outputs (multiple render targets), one pass per 96 × 96-cell
tile, a few tiles per frame so the app keeps running. For each 400 m square of the map the candidate antennas
are the 40 nearest, then up to 96 by the best free-space signal anywhere in the square (antenna pattern relaxed
by the square's angular width), plus every lone cell within 2.5 km: modelled as weak omni antennas (−18 dB),
lone cells rank low on paper but win where the strong directional antennas are blocked, which a list ranked
by distance or by free-space signal alone missed in about 1% of cells. Sectors whose free-space bound is 30 dB
below the best so far only add their bound − 25 dB to the interference. About 3 s for the whole map per
operator and band (1.8 M cells, 700–1,700 sectors). Bullington needs only running maxima over the profile, no
stored arrays, which keeps the shader light. Tree crowns have 1 m soft edges, so a ray grazing a crown changes
the loss smoothly (a hard edge made one 20 m step count or not on sub-centimetre differences).

**CPU twin:** `src/rf/physics.js` holds every formula, `src/rf/path.js` traces a single path step for step as
the shader does (the path view and its link budget). `scripts/rf-check.mjs` compares the two at random cells:
median difference 0.0001 dB, 99% within 0.03 dB, at most 0.07 dB in 300 cells per operator (the CPU computes
sample positions in single precision like the shader), and no antenna within 3 km beats the GPU's best server
(checked for all four operators).

![The computation on the run: 10 m cells in tiles of 96 by 96, and for one spot every antenna its cell considered, traced or skipped](figures/fig-gpu.png)

![Where a path's profile is sampled: every 5 m on the fine grid near the receiver, up to 20 m on the coarse grid farther out](figures/fig-sampling.png)

### 4.4 Worked example: one path

The in-app section *Your spot, step by step* does this for any spot you click. Here, a street in central Kyoto,
docomo at 2.1 GHz (`docs/figures/example.json`, exported with the figures):

![The radio path panel for the example: profile with the Fresnel zone and the Bullington construction, link budget and readouts](figures/path-drawer.png)

1. **Antenna.** The serving antenna points 52°, 28 m above ground (64.5 m above sea level), tilted 13.52°. The
   spot is 25.4° off its axis and 7.06° below the horizon seen from the antenna: 6.45° *above* the beam centre.
   A_H = −min(12 (25.4/90)², 25) = −0.96 dB; A_V = −min(12 (6.45/11.2)², 15) = −3.99 dB; A = −4.94 dB.
   EIRP per resource element = 14.2 + 18.0 − 4.94 = 27.26 dBm.
2. **Distance.** 207 m along the ground, 208.5 m in a straight line: L_fs = 20 log10(208.5) + 20 log10(2140) −
   27.55 = 85.44 dB.
3. **Terrain.** The direct line clears the bare ground (largest ν = −3.33 < −0.78): L_terrain = 0 dB.
4. **Buildings.** Over terrain + buildings the horizon lines meet 201.8 m from the antenna, 5.2 m in front of
   the receiver: a building next to the street. ν = 30.90, J(ν) = 42.69 dB, taper 10.00 dB: L_b = 52.69 dB, so
   E_b = 52.69 dB. The urban scattering floor is E_s = 25.34 dB; the power sum gives L_urban = 25.33 dB: in this
   street the reflected and scattered energy, not the diffraction over the roof, sets the level.
5. **Trees, indoors.** No crowns on the ray; outdoors: 0 dB.
6. **RSRP** = 27.26 − 85.44 − 0 − 25.33 = **−83.52 dBm**, the value the GPU map holds for this 10 m cell.
7. **Interference.** Three other cells arrive within 6 dB of it (a pilot-polluted spot): SINR 0.24 dB at 50%
   load, CQI 3, QPSK.

| Antenna gain towards the spot | Terrain alone |
|---|---|
| ![The horizontal and vertical antenna pattern with the direction of the spot](figures/fig-step-antenna.png) | ![The bare-terrain profile: the direct line clears the ground](figures/fig-step-terrain.png) |

![The profile with buildings: the Bullington point just in front of the receiver](figures/fig-step-buildings.png)

| Link budget | The powers behind the SINR |
|---|---|
| ![Link budget waterfall of the example](figures/fig-step-budget.png) | ![Serving cell, other cells at 50% and full load, and noise, in dBm per resource element](figures/fig-step-interference.png) |

## 5. Calibration and validation

The physics on its own, scenario by scenario against exact solutions and the standards, is checked in
[propagation-validation.md](propagation-validation.md) (the propagation lab, `/?play=lab`).

### 5.1 Geometry: who serves where

There are **no signal-strength measurements** in the data (OpenCelliD's averageSignal is empty), so absolute
levels cannot be calibrated. What can be checked is *geometry*: a measured cell centre is where that cell
was serving phones, so the simulated dominant server there should be that cell's mast. The test set is the
5,979 cells with ≥ 3 reports; the plain guess to beat is "the nearest mast serves".

The model's free parameters were tuned on this test (2.1 GHz):

| Step | docomo | SoftBank |
|---|---|---|
| First version (eNodeB = mast, sharp 65° pattern) | 36% | 44% |
| Masts merged across eNodeBs (§2.1 step 3) | 52% | 65% |
| Pattern as expected under the estimates' uncertainty (90°, vertical × 1.6, SLA 15 dB), lone cells −12 dB, scattering level −3 dB | 62% | 70% |
| Same, compared with the dominant server within ±40 m (a measured centre averages an area) | **66%** | **74%** |
| Nearest-mast guess | 61% | 72% |

All four operators (2.1 GHz; Rakuten's run is hypothetical, it has no 2.1 GHz licence):

| | docomo | au | SoftBank | Rakuten |
|---|---|---|---|---|
| Model blocks, 20 m terrain | 66% | 79% | 74% | 80% |
| PLATEAU surveyed buildings, 5 m laser terrain (Deygout) | 67% | 81% | 76% | 80% |
| **Same, ITU-R P.526-16 general-path method, 3GPP median scattering** | **67%** | **80%** | **76%** | **79%** |
| Nearest-mast guess | 61% | 78% | 72% | 73% |

The survey data improves every operator a little (1–2 points). The geometry test is dominated by the
reconstruction of the masts; better buildings matter more for the levels (§5.2).

Findings from the sweeps:

- **Building diffraction adds predictive value** in the first reconstruction, and it is what makes SINR
  realistic (median street SINR ≈ 4–6 dB at 50% load). Without it the geometry match is similar (+0.5 pt) but
  levels become unrealistic: 95% of streets and 90% of interiors above −100 dBm, median SINR ≈ 1.5 dB.
- Antenna heights (10–60 m vs 20–35 m vs a fixed 25 m), tilt and the scattering constant change the match by
  up to 3 points; the reconstruction of masts and the treatment of uncertainty change it by 30.
- The test is **not independent**: the masts and azimuths were derived from the same cell centres. It shows
  that the propagation model is consistent with the network geometry, not that its dBm values are right.

![Share of measured cell centres where the simulated dominant site is the cell's own mast, against the nearest-mast guess](figures/fig-validation.png)

The in-app *Check it yourself* traces 80 random cells of the run on screen again on the CPU and replays the
GPU's choice of server:

![GPU against CPU on 80 random cells: differences per cell](figures/fig-check.png)

### 5.2 Drive tests: calibrating the levels

The panel imports a CSV log from a phone app (NetMonster, G-NetTrack, Network Cell Info, CellMapper's
export, or any CSV with similar columns: comma, semicolon or tab; latitude, longitude and RSRP or "Level",
optionally MCC/MNC or operator, cell ID (ECI, or eNB + local ID), EARFCN / NR-ARFCN, PCI, RSRQ, SINR).

- Channel numbers give the **band** of every cell seen (3GPP TS 36.101 / 38.104 tables); cell IDs are matched
  to the reconstructed antennas, and a site's card lists the bands measured on it.
- Points are compared with the run on screen at the nearest street-level cell within 15 m (drive tests are
  outdoors; a GPS fix in a city is off by 5–15 m and often lands inside a building).
- A correction RSRP += a + b log10(d) is fitted by least squares on the points where the simulated serving
  mast is the measured one (when cell IDs are known), b only when there are ≥ 30 points spread over
  distance; two-fold cross-validation along the route gives an honest error. Applied, it re-runs the band,
  and its cross-validated error becomes the reliability map's σ.

Checked with a synthetic log (800 points on streets, the simulation + 4 dB + 6 dB noise, GPS error 8 m):
bias recovered +5.3 dB, RMS 10.7 dB before, 9.2 dB after (9.3 dB cross-validated), 0.0 dB bias once
applied. The GPS error alone adds ~6 dB RMS in dense streets, and its displacement into courtyards biases
by ~1 dB: expect real-world errors of 7–10 dB.

## 6. What the model cannot know (read before trusting a number)

1. **Incomplete network.** Only cells that OpenCelliD contributors happened to see are present; real site
   counts are higher, so coverage is likely *underestimated*, most for docomo and au.
2. **No band per site.** "2.1 GHz" means "if every mast carried 2.1 GHz". Low bands are on nearly every macro
   mast; 3.5/3.7 GHz on a subset (only 24 masts with NR in the data).
3. **Estimated antennas.** Azimuths ±~25°, heights and tilts from rules, power from typical values, the
   pattern deliberately softened for that uncertainty. Real panels are sharper.
4. **Buildings** have surveyed heights (PLATEAU LOD1) but flat roofs; where PLATEAU has no data the model's
   simplified blocks remain.
5. **Vertical-plane propagation.** Diffraction along the direct path plus a statistical scattering level; no
   explicit reflections, street-canyon guiding or roof-edge details (matters for small cells and mmWave).
6. **Variability** is statistical (§4.2): σ is assumed, not measured, until a drive test calibrates it.
7. **Traffic** is relative and assumed (§4.3): weekday profiles, no tourists or crowds outdoors (stations,
   Gion Matsuri, temple visitors), no Wi-Fi offload, and all bands of a site sharing the load equally.
8. **Uplink** without power control, a single-user bound.

## 7. Roadmap: how to make it truly realistic

Done: **real building heights (PLATEAU)**, **5 m laser terrain (GSI DEM5A)**, **drive-test import and
calibration** (§5.2), **coverage probability and uplink** (§4.1, 4.2), **load by time of day** (§4.3), **the
ITU-R P.526-16 general-path method** with its CPU twin and check, **RSRQ, modulation, overlap, distance and
shadowing maps**, **single-site footprints**, **the path profile and link budget view** and **the in-app
explainer**. Next, in order of value per effort:

1. **Real measurements.** The calibration path is in place; a few hours of logging per operator (walking and
   driving through several districts, NetMonster or G-NetTrack) would give each mast its real bands, absolute
   levels (6–8 dB RMS is typical for calibrated macro models) and an independent validation set.
2. **Licence counts to fill the gaps.** The MIC radio station database (無線局等情報検索, Web-API) gives per
   ward and operator how many base stations are licensed: the ratio to what OpenCelliD shows says how
   incomplete each network is here, and where to add likely masts. (Not fetched yet: the API documentation
   could not be downloaded from this environment.)
3. **Crowds outdoors.** Station ridership by hour (the timetables are already in the app) and visitor counts
   at the big temples, added to the people model; e-Stat's 250 m census mesh to check the residents.
4. **Standard clutter models.** ITU-R P.2108 (clutter loss) and P.2109 (building entry loss distribution) as
   a cross-check of the urban excess and the indoor σ.
5. **Ray tracing where it matters.** For street-level small cells, station plazas and 3.7 GHz / 28 GHz:
   export the PLATEAU LOD2 scene and run a ray tracer (NVIDIA Sionna RT, or Remcom Wireless InSite) offline on
   a GPU; import the resulting rasters as a layer.
6. **5G specifics.** SSB beam sets for n77/n78, carrier aggregation for speed, uplink power control.

## 8. Using it

In the app: open Layers → Mobile network (or <kbd>C</kbd>), pick an operator, then a band, buildings
(traditional / modern glass), the load (25 / 50 / 80% everywhere, or *By hour* for the traffic model at 3:00,
8:00, 12:00, 18:00 or 22:00), and *Run simulation*. The survey data (5 m terrain, PLATEAU) loads with the
first run (the layer shows docomo at 2.1 GHz by itself the first time it opens). Coverage is one operator at
a time: choosing another operator, band or building type shows its coverage straight away (computed for the
view, or from the cache); *All* shows every operator's masts and no coverage. The maps, in three rows:
Radio (Signal, SINR, RSRQ, Modulation), Cells (Cells, Overlap, Distance, Shadowing), Service (Speed, Uplink,
Reliability and, with the traffic model, Load). Click a mast and *Simulate this site alone* for its footprint
(the camera flies to it; per antenna: area at −110 dBm or better, reach, and the share in line of sight or
shadowed by buildings or hills). Clicking the ground opens the radio path: the profile under the ray with the
first Fresnel zone and the Bullington construction, the same ray in 3D, and the link budget term by term.
*How the simulation works* opens an explainer of every step with live figures (legends, link-budget rows and
readouts link to their section; *Step by step* in the radio path panel opens the worked example for that spot).
The panel shows the share of streets and interiors at
−100 dBm or better, the traffic summary and the measurement check of every run. *Drive test → Import a log*
reads a CSV, shows its points in the signal colours and compares them with the run.

Data: `node scripts/fetch-cells.mjs --fetch` downloads the cells again (cache in `.cache/cells/`); without
`--fetch` it only redoes the reconstruction. `node scripts/fetch-plateau.mjs` (PLATEAU, ~8 min the first
time, seconds from `.cache/plateau/`) and `node scripts/fetch-dem5.mjs` (GSI tiles, cached in
`.cache/gsi-dem5/`) rebuild the survey data. Model constants: `MODEL`, `BANDS`, `UPLINK`, `VARIABILITY` in
`src/rf/engine.js`, `TRAFFIC` in `src/rf/traffic.js`.

| One site alone: signal | One site alone: what limits it |
|---|---|
| ![One docomo site simulated alone: its footprint and the shadows behind buildings](figures/site-alone.jpg) | ![The same site: line of sight, building shadow, hills, trees](figures/site-cause.jpg) |

![Clicking a spot: the ray in 3D, coloured by what it crosses, with its Fresnel zone, and the radio path panel](figures/app-path.jpg)

## 9. The Japan mode: the same simulation anywhere in Japan

The Japan mode (`?play=japan`) has the same *Mobile network* layer as the Kyoto model: the masts of the four
operators, the same panel, map modes, radio-path drawer and explainer, on a simulation area that follows the view.
How to use it, its code and its checks are in [japan-mode.md](japan-mode.md) §9. This section is about the
simulation: what it is given there, and how it compares with Kyoto.

**What is the same.** The engine is the same code, its physics unchanged: `src/rf/engine.js` (shader, surface
model, statistics), `src/rf/physics.js` (every formula), `src/rf/path.js` (the CPU twin), `src/rf/display.js`,
`src/rf/multiband.js` and `src/rf/traffic.js`. The model's parameters are the ones calibrated in Kyoto (`MODEL`,
`BANDS`, `UPLINK`, `VARIABILITY`, `TRAFFIC`; §5.1). The masts and antennas of all of Japan were rebuilt with the
same rules and the same code (§2.1, `scripts/lib/cells-recon.mjs`), and antenna heights, tilts and powers follow
§2.2. The same two checks run on every area: the GPU against the CPU tracer, and the geometry check of §5.1.
The method of §2.2 and §4 holds as written; the data of §3 is replaced (§9.2).

**What differs** is the data the engine is given, and the frame it is given in (`src/japan/rf/`).

### 9.1 The simulation area

- **Size.** The result map is 16 × 16 km: 1,600 × 1,600 cells of 10 m in 289 tiles of 96 × 96 (Kyoto's map is
  14.6 × 12.2 km). The inputs cover 4 km more on every side, 24 × 24 km (`AREA` in `src/japan/rf/area.js`).
- **Frame.** Each area has its own metric frame, fixed while it exists. Its centre is snapped to 100 m of Web
  Mercator (`src/japan/tiles.js`), and a point's local metres are x = (mx − mx<sub>c</sub>) · cos φ<sub>c</sub>
  (east) and z = (my − my<sub>c</sub>) · cos φ<sub>c</sub> (south). Web Mercator is conformal on its sphere, so
  bearings hold and lengths are true at the centre. Away from the centre the scale drifts as
  cos φ<sub>c</sub> / cos φ. At the data's edge, 12 km north or south, that is tan φ · 12 km / R: 0.13% at 35° N
  and 0.19% at 45° N. Against the WGS84 ellipsoid, Web Mercator scaled by cos φ is also ≈0.34% long north–south and
  ≈0.11% short east–west at 35° N (the 0.1–0.3% that [japan-data.md](japan-data.md) §11 found in the masts'
  positions). The worst case over Japan's latitudes is about 0.6% north–south, which changes the free-space loss
  by 0.05 dB.
- **On screen.** The 3D view's origin follows the camera. The result is draped through a uniform that maps the
  scene into the area's metres (`SIM.uSimFrame`, kept in step every frame by `RfArea.syncFrame()`) and is drawn
  only inside the map (`SIM.uSimClip`). The masts, the radio path and the drive-test points are drawn in a group
  whose matrix does the same.
- **Why the margin.** The shader reads terrain and surface from textures clamped at their edges, so a profile
  that left them would read the edge values again and again. A run therefore uses only antennas inside the data,
  and every path between one of them and a cell of the map lies on the rasters. The 4 km margin holds the masts
  near the map but outside it, which still serve and interfere inside it. A mast's distance to its nearest
  neighbour, which sets its tilt (§2.2), is measured over all of Japan, so masts near the data's edge keep their
  tilt. Masts farther out are left out, while the bands reach further (`radius` in `BANDS`: 9 km at 700 and
  800 MHz, 6 km at 2.1 GHz, 4–4.5 km at 3.5–4.5 GHz). Near the map's edges, coverage and interference from beyond
  the margin are therefore missing (§9.5).
- **At most 4,095 antennas per operator.** A run numbers one operator's antennas, and the shader stores a cell's
  best and second-best server in one 32-bit float, best + 4096 · (second + 1). That value stays an exact integer
  (below 2²⁴) for at most 4,095 antennas. Where an operator has more inside the data, the area is made smaller
  before anything is built (`RfArea.fit`). The map size starts at 16 km and steps down by 2 km, to 4 km at least.
  At each size the margin is tried at 4, 3, 2 and 1.5 km, and the first pair on which every operator fits is
  used. Central Tokyo gets an 8 × 8 km map with a 1.5 km margin; there Rakuten has 4,029 antennas. The side card
  says so ("Simulation area: 8 × 8 km, not 16 × 16: more than 4,095 antennas of one operator around here"), and so
  does the explainer. If not even a 4 km map with a 1.5 km margin fits, no area is made, and a message says why.

### 9.2 The inputs

A module worker builds the inputs per area (`src/japan/rf/worker.js`) from the same data folder the 3D view
streams. It starts when the panel asks for them: the panel prefetches them when the layer opens, and a run that
starts earlier waits for them. On the main thread, the textures are made and uploaded to the GPU in bands of at
most 2 MB, spread over many frames (about 50 for a 16 km area).

| Input | Kyoto mode (§3) | Japan mode |
|---|---|---|
| Terrain | GSI DEM5A, 5 m laser survey; DEM10B in its gaps | GSI DEM10B from the [`dem_png`](https://maps.gsi.go.jp/development/demtile.html) zoom-14 tiles (`<data>/src/dem/14/`), one value per pixel, unsmoothed: ≈7.8 m at 35° N. Pixels without data are the sea, at 0 m; a gap inside land is filled from the tile's grid. Where a tile's PNG is missing, that tile reads the 3D tiles' own 129-node grid instead (DEM10B smoothed over ≈22 m), and the explainer counts such tiles. Stored as 32-bit floats where the GPU can filter them, else as half floats as in Kyoto. Never the drawn steps ([terrain.md](terrain.md)) |
| Buildings | PLATEAU footprints (Kyoto City 2025) rasterised at 5 m; the model's blocks elsewhere | the Japan tiles' buildings. Each footprint is split into rectangles (`decompose()`), each at the building's true height: PLATEAU's survey, else OpenStreetMap's height or storeys, else an estimate from type and size ([japan-mode.md](japan-mode.md) §2). They are rasterised with the engine's own `rasterRect` on the same 5 m grid. The 3D view draws them 1.3× taller; the simulation does not |
| Temples, shrines, castles | walls plus half the roof | the same rule, from the tiles' records |
| Trees | the model's trees, as crowns | the 3D view's trees, placed by the Kyoto rules from the tiles' land cover, as crowns of the same shape (1.6 r + 4 m tall, at most 24 m) |
| Floor area by use (traffic model, §4.3) | PLATEAU's use codes and floor areas | **an estimate**: footprint × storeys, the storeys from the height (3.0 m homes, 3.5 m shops and civic buildings, 4.4 m industry), the use from the building's type; on the same 50 m grid, over the map |
| Masts and antennas | `public/data/cells.json` (the Kyoto box) | `out/cells/` (all of Japan, [japan-data.md](japan-data.md) §11): those inside the data, in the area's metres |

Three areas, measured with `scripts/japan/rf-check.mjs` at 2.1 GHz:

| | Kyoto | Central Tokyo | Matsumoto |
|---|---|---|---|
| Centre | 35.010° N, 135.735° E | 35.681° N, 139.767° E | 36.238° N, 137.972° E |
| Map + margin | 16 km + 4 km | 8 km + 1.5 km (made smaller) | 16 km + 4 km |
| Elevation tiles, all from their PNG | 169 | 42 | 169 |
| Elevation in the data | 5.9 to 946 m | −2.3 to 40.5 m | 516 to 2,016 m |
| Building rectangles; height surveyed / OSM / estimated | 683,782; 77.9 / 3.2 / 18.9% | 781,902; 98.5 / 0.1 / 1.4% | 264,291; 97.9 / 0.1 / 2.0% |
| Temple, shrine and castle buildings | 7,802 | 3,270 | 382 |
| Tree crowns | 1,409,457 | 41,473 | 1,226,572 |
| Masts / antennas in the data | 2,968 / 6,035 | 3,763 / 11,419 | 446 / 534 |
| Measured cell centres (≥ 3 reports) | 8,622 | 24,065 | 554 |
| Inputs built (worker) | 7.7 s | 2.2 s | 6.2 s |
| GPU memory | ≈169 MB | ≈39 MB | ≈170 MB |
| Whole-area run, one operator | 32–34 s | 6–15 s | 15–23 s |

The times were measured in headless Chromium on the Radeon 780M while other jobs loaded the machine. The Kyoto
mode's own whole-map run took 30–34 s per operator, measured the same way, so compare these times with each
other, not with the figures in §4.3. Main-thread costs are in [japan-mode.md](japan-mode.md) §9.5.

### 9.3 GPU against CPU

As in §4.3 (*CPU twin*), the best server's RSRP at random cells, traced again on the CPU (`scripts/rf-check.mjs` for
the Kyoto mode, `scripts/japan/rf-check.mjs` for the areas):

| | p99, flat ground | p99, slopes > 10% | p99, all | max | another antenna better | NaN |
|---|---|---|---|---|---|---|
| Kyoto mode | 0.006 dB | 0.030 dB | 0.021 dB | 0.072 dB | 0 | 0 |
| Japan, Kyoto area | 0.012 dB | 0.100 dB | 0.073 dB | 0.170 dB | 0 | 0 |
| Japan, central Tokyo | 0.001 dB | 0.002 dB | 0.002 dB | 0.005 dB | 0 | 0 |
| Japan, Matsumoto | 0.004 dB | 0.079 dB | 0.033–0.043 dB | 0.079 dB | 0 | 0 |

The larger differences come from the terrain, not from the code. The GPU's bilinear filter computes its weights
with about 8 bits, so between two texels the height it reads differs from the CPU's exact interpolation by up to
about 1/400 of the rise from one texel to the next. On steep ground near a grazing path, this moves the
diffraction edge slightly. Flat Tokyo shows almost nothing, and the Kyoto mode shows the same split between flat
ground and slopes.

### 9.4 The geometry check

The test of §5.1, at 2.1 GHz: the share of measured cell centres where the simulated dominant site is the cell's
own mast (in brackets, the nearest-mast guess).

| | docomo | au | SoftBank | Rakuten |
|---|---|---|---|---|
| Kyoto mode (178 km²) | 66.8% (60.8) | 80.0% (77.5) | 75.5% (71.5) | 80.1% (72.5) |
| Japan, Kyoto area (256 km²) | 62.6% (58.1) | 80.1% (77.7) | 76.6% (73.2) | 78.8% (71.7) |
| Japan, central Tokyo (64 km²) | 49.9% (56.1) | 54.8% (58.7) | 63.7% (59.5) | 62.4% (70.7) |
| Japan, Matsumoto (256 km²) | 90.5% (82.1) | 91.2% (92.0) | 97.4% (98.7) | 92.8% (91.9) |

Measured centres per operator: Kyoto area 1,807 / 1,133 / 2,405 / 848, Tokyo 3,460 / 5,489 / 3,241 / 4,147,
Matsumoto 84 / 125 / 78 / 111.

- **Kyoto.** au, SoftBank and Rakuten come within 1.3 points of the Kyoto mode. docomo is 4.2 points lower, and
  the rows below split that gap. About half comes from the larger, hillier area and the antennas beyond the
  Kyoto box. The other half comes from the data: the tiles' building rectangles instead of PLATEAU's rasterised
  footprints, DEM10B instead of DEM5A, and the all-of-Japan reconstruction, which reads each cell once where the
  Kyoto script also reads the tiles' edge copies ([japan-data.md](japan-data.md) §11): 1,497 measured centres
  against 1,701.

  | docomo, 2.1 GHz | Dominant site | Nearest-mast guess | Centres |
  |---|---|---|---|
  | Japan area, the whole 16 km map | 62.6% | 58.1% | 1,807 |
  | the same run, only the centres inside the Kyoto model's box | 63.9% | 60.2% | 1,530 |
  | the same rasters, only the antennas inside the box (as the Kyoto model has them) | 64.7% | 61.1% | 1,497 |
  | Kyoto mode | 66.8% | 60.8% | 1,701 |

- **Central Tokyo.** For docomo, au and Rakuten the simulation does worse than the nearest-mast guess. The model
  and the reconstruction were tuned in Kyoto, where buildings are low and cell centres lie 100–300 m from their
  mast. In central Tokyo, the surface holds building heights only up to 153 m (its 8-bit, 0.6 m steps, `QB` in
  `src/rf/engine.js`), and antennas are capped at 35 m above ground unless they stand on their own building's
  roof (§2.2). Which of these, if either, explains the gap has not been measured. Until it has, read central
  Tokyo's maps as less reliable than Kyoto's.
- **Matsumoto.** A sparse network with few measured centres: the right mast is usually also the nearest one, and
  both scores are high.

The test is not independent, as in §5.1: the masts and their directions were estimated from the same centres.

### 9.5 What it cannot know, in addition to §6

1. **Thinner data outside the cities.** Over all of Japan, 72% of the masts were seen with a single antenna;
   in the Kyoto box the share is 36%, in Tokyo's 23 wards and in Osaka 31% ([japan-data.md](japan-data.md) §11).
   A single antenna has no direction, and the simulation treats it as Kyoto treats its lone cells: an
   omnidirectional antenna 18 dB below a panel's main lobe, at least 12 m up (§2.2, §4.3). Where the data is thin,
   coverage is therefore likely underestimated more than in Kyoto.
2. **The snapshot's age.** OpenCelliD as of 2024-06-14. Since then, 5G has grown and 3G has closed.
3. **The margin.** Masts more than 4 km beyond the map are not in the run; where the area was made smaller the
   margin can be less (1.5 km in central Tokyo) (§9.1).
4. **Estimated inputs.** Building heights are estimated where neither PLATEAU nor OpenStreetMap gives one
   (18.9% of the rectangles in the Kyoto area, 1.4–2% in Tokyo and Matsumoto). The floor area by use is entirely
   an estimate. It also looks high: the Kyoto area's map gets 113.9 km² of homes on 256 km² (0.44 km² per km²),
   while PLATEAU's survey gives the Kyoto model 53.9 km² on its 178 km², mostly built-up (0.30). Possible causes
   are overlapping rectangles and the storey estimate; neither has been checked yet. Loads are relative (§4.3), so
   a uniform excess cancels out, and only an uneven one shifts load between antennas. The densities and the hourly
   curves are Kyoto's.
5. **Bands.** The list of bands per operator (`OP_BANDS`) is the Kansai licence table (§2.3). It has not been
   checked for other regions.
6. **Central Tokyo** (§9.4): towers above 153 m are cut at 153 m, and the geometry check is below the nearest-mast
   guess for three operators.
7. **No measurements.** As in Kyoto, nothing is calibrated against measured levels; a drive-test log can be
   imported anywhere in Japan (§5.2).

The heights the simulation reads are the smooth elevation data. The steps on the hills are a drawing
([terrain.md](terrain.md)), in this mode as in Kyoto.
