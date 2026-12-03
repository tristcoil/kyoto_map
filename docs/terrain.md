# The terraced terrain: a drawing, not the data

**Short answer:** the steps on the hills are made by this project. They are not in the elevation data, and they
are not real terraces. The data is a smooth, continuous surface. The renderer cuts it into flat layers, like an
architect's site model made of stacked card, and stretches every height 1.6×. The radio simulations (Kyoto and
Japan) never use the steps.

This applies to every mode that draws terrain: Kyoto, Japan and the United States. In every mode, a **Terrain:
Steps | Smooth** switch (key **G**) draws the same data without the steps, as one continuous surface (section 4).

## 1. The data is smooth

| Mode | Source | Grid used for the ground on screen | Stored precision |
| --- | --- | --- | --- |
| Kyoto, on screen | 国土地理院 (GSI) DEM10B, 10 m (`dem_png` tiles, zoom 14) | 20 m vertex grid (2 × 2 supersampled), Gaussian smoothing σ ≈ 22 m (`scripts/lib/dem.mjs`) | 0.1 m (`dem.bin`, Uint16 decimetres) |
| Kyoto, radio simulation | GSI DEM5A, 5 m laser survey (DEM10B fills the 1.7% it lacks) | 5 m, as surveyed (`public/data/dem5.png`) | 0.1 m on disk; half floats on the GPU, which three.js cuts toward zero (up to 0.25 m low below 512 m, 0.5 m below 1,024 m) |
| Japan, on screen | GSI DEM10B, 10 m (`dem_png`, zoom 14) | one vertex per 2 pixels (≈15.7 m at 35° N), smoothed σ = 1.4 vertices ≈ 22 m (`scripts/japan/lib/block.mjs`) | 0.1 m (tile Uint16 = (h + 100) · 10) |
| Japan, radio simulation | GSI DEM10B, the same `dem_png` zoom-14 tiles (`<data>/src/dem/14/`), read by the simulation area's worker (`src/japan/rf/worker.js`) | one value per PNG pixel, unsmoothed: 256 pixels per tile, ≈7.8 m at 35° N (8.7 m at 24° N, 6.7 m at 45.5° N), bilinear between pixels. Where a tile's PNG is missing, that tile falls back to the 3D tiles' own grid above (≈15.7 m, smoothed σ ≈ 22 m) | 0.01 m in the PNG; 32-bit floats on the GPU where it can filter them, else half floats as in Kyoto |
| United States | USGS 3DEP 1/3″ (≈10 m) and 1 m lidar, Copernicus GLO-30 where neither exists, via Mapterhorn (zoom 12) | same grid and smoothing as Japan on screen | source in 0.5 m steps, tiles 0.1 m |

None of these has steps. GSI's elevation tiles encode heights in 0.01 m units. The only quantisation along the
way is 0.1 m in our files, or 0.5 m in the US source. Both are at least twenty times smaller than the 10 m steps
on screen. Half floats on the GPU (Kyoto's simulation always, Japan's only where the GPU cannot filter 32-bit
floats) cut heights toward zero by up to 0.5 m below 1,024 m, and by up to 2 m above 2,048 m.

## 2. How the steps are made

The mesher is `src/world/terrain.js`, used by all modes (`src/japan/terrain.js` wraps it for the tiles):

1. Every grid cell is split into two triangles. Inside a triangle the height is linear.
2. The heights are cut at fixed intervals (bands). The part of a triangle that lies inside one band is a convex
   polygon, and each contour line through it is a straight segment.
3. Each band becomes a **flat board** at one height. Each contour becomes a **vertical wall**, one board tall.
   Cells that lie entirely inside one band are merged into large rectangles first.
4. Every height on screen is multiplied by **1.6** (vertical exaggeration: `SETTINGS.exag` in
   `src/app/world.js`, `EXAG` in `src/japan/terrain.js`).

| | Kyoto | Japan / US |
| --- | --- | --- |
| Band size | 10 m everywhere (`SETTINGS.step`) | 10 m at zoom 14 (near the view), then 20, 40, 80, 160, 320, 640 m at zooms 13…8 (`BAND` in `src/japan/tiles.js`) |
| Where a band's board sits | at the band's **top** (`Y(k) = (k + 1) · 10 m · 1.6`, counted from the model's lowest band) | at the band's **lower boundary + 10 m**, from sea level. Everything below 0 m is one board at 0 m |
| One step on screen | 16 m tall | 16 m tall near the view; coarse steps farther out |

### Why steep slopes look like a staircase

Walls stand where the surface crosses a multiple of 10 m. On a slope of angle α they are spaced
10 m / tan α apart horizontally:

| Slope | 10° | 20° | 30° | 45° |
| --- | --- | --- | --- | --- |
| Distance between walls | 57 m | 27 m | 17 m | 10 m |

On a steep mountainside the walls come every 10–20 m and form a dense staircase. With the 1.6× stretch each
riser is 16 m tall on screen, so the steps look even steeper. On the flat city a single board can be hundreds of
metres wide.

## 3. How far the drawn ground is from the real ground

| Where | Drawn board vs. the smoothed data (true metres, before the 1.6× stretch) |
| --- | --- |
| Kyoto | 0 to +10 m. The board is the band's top, so the ground is never drawn lower than the data |
| Japan / US, zoom 14 (near) | 0 to +10 m |
| Japan / US, coarser levels (step s) | −(s − 10) to +10 m: far mountains are drawn lower than they are, by up to one step |

On screen these figures are multiplied by 1.6. Buildings, trees, labels and cell-site markers stand on the board
under them (`surfaceY`, `footprintY`), so they share the board's offset. In the smooth view (section 4) the drawn
ground is the smoothed data itself.

Smoothing (σ ≈ 22 m) also rounds off the sharpest ridges and gullies before the cut. The radio simulations do not
see that rounding either: Kyoto's reads the unsmoothed 5 m survey, the Japan mode's the unsmoothed DEM10B pixels
(except in a tile whose PNG is missing, where it reads the smoothed grid). Over the Kyoto area, where all 169
tiles have their PNG, the simulation's elevation and the 3D tiles' smoothed grid differ by a median 0.05 m, 90%
within 0.23 m, at most 2.1 m: DEM10B is interpolated from 1:25,000 contours and is already smooth at this scale.

## 4. The smooth view (Terrain switch)

The switch draws the ground as a height field instead of boards. It changes nothing in the data or in the radio
simulations.

- **Where:** in Kyoto, *Settings → Terrain: Steps | Smooth*. In Japan and the US, the *Terrain* control in the
  side card. **G** toggles it in every mode. The choice is saved in `localStorage` as `kyoto.terrain` and shared by
  all modes; `?terrain=steps|smooth` in the address overrides it and follows the switch.
- **What is drawn:** the same grid the steps are cut from (Kyoto: 20 m, smoothed σ ≈ 22 m; tiles: ≈15.7 m,
  smoothed the same). There is one vertex per grid point and two triangles per cell, split on the same diagonal as
  the terrace mesher, with smooth normals. Heights are stretched 1.6× as in the steps: Kyoto (h − hBase) · 1.6,
  tiles max(h, 0) · 1.6 (the sea stays at 0). The code is in `src/world/smoothterrain.js` and the smooth branch of
  `Terrain` (`smooth`, `smoothY`, `smoothSurfaceY`). The material's `uSmooth` uniform turns off the card-wall tint
  that steep faces get in the steps.
- **How close to the data:** exact at the grid points, linear across each triangle in between. Far away the tiles
  are a coarser, re-smoothed grid, so distant peaks come out lower: Fuji's top by about 90 m on the coarsest level.
- **What moves with it:** everything that stands on the ground is placed on the active surface. That covers
  buildings (on the exact lowest point under their footprint), trees, temples, landmarks, bridges, lanterns, rails
  and stations, labels, and the cell-site markers, radio path and drive test. Kyoto's re-placement is in
  `src/app/restyle.js`. In Japan and the US, the shown tiles are rebuilt in the workers, nearest first. The old
  tiles stay drawn until their replacements arrive, so no ground goes missing (`JapanWorld.setStyle`).
- **Cost:** in Kyoto the first switch in a session freezes the page for about 1.3–1.5 s while it builds the other
  style. After that, both styles stay in GPU memory (ground about 55 MB stepped and 21 MB smooth), and a switch
  takes about 0.2–0.4 s. The smooth ground has fewer triangles than the steps in Kyoto: 0.89 M against 1.43 M.
- **Check:** `node scripts/terrain-check.mjs` (dev server on :5181). In both styles it checks:
  - that everything stands on the drawn ground;
  - that a steps → smooth → steps round trip comes back exactly;
  - that there are no cracks between tiles;
  - frame times and console errors.

## 5. What uses which heights

| What | Heights it uses |
| --- | --- |
| Terrain mesh | the bands, i.e. the steps; in the smooth view the smoothed data itself |
| Buildings, trees, labels, cell-site markers on screen; the radio path drawn in 3D; the outline of the Japan simulation area | the drawn ground under them: the board, or the smooth surface in the smooth view (`Terrain.surfaceY`, `footprintY`; in Japan `world.surfaceAt`, read again as finer tiles stream in) |
| Kyoto radio simulation: path profiles, diffraction, antenna height above ground, the GPU coverage grid | the 5 m survey, read directly (`Coverage.demAt`, the `demTex` texture in `src/rf/engine.js`). If that file is missing it falls back to the smooth 20 m grid (`Terrain.H`). Never the boards |
| Japan radio simulation: the same quantities, with the same engine | the area's DEM10B raster (row above), built per simulation area in `src/japan/rf/worker.js` and read through `Coverage.demAt` and `demTex` as in Kyoto; `AreaTerrain.heightAt` (`src/japan/rf/area.js`) gives the same bilinear values to the explainer. Never the boards |
| Profile charts and "m above sea level" in *How the simulation works* | what that mode's simulation reads: the 5 m survey (Kyoto), the area's DEM10B raster (Japan) |
| Height next to the coordinates in the Japan / US modes | the smoothed data (`Terrain.heightAt`) |

The US mode runs no radio simulation.

## 6. Where the app says this

- **Kyoto:** the credits line at the bottom right starts with *"Hills drawn in 10 m steps, height ×1.6 · the data
  is smooth"*. Clicking it opens *About this model* at the section *"The steps on the hills are a drawing, not the
  data"*. *How the simulation works* has a section **The ground** with a west–east section through Daimonji-yama:
  the data, the 5 m survey and the drawn steps, with heights you can read on hover.
- **Japan / US:** the side card always shows *"Hills drawn in steps, height ×1.6. The elevation data is
  smooth."* Its **Why?** link (or the **?** key) opens *About this model* with the explanation for that
  country's data.
- **Japan, with the mobile network on:** the side card adds *"The radio simulation reads the smooth data."*
  *About this model* has a section *The mobile network and the radio simulation* that names the heights it uses
  (the DEM10B pixels, the fallback grid, buildings at their true heights). *How the simulation works* has the
  section **The ground** with a west–east section through the area's highest point: the elevation the
  simulation reads (labelled *Data (DEM10B)*) and the 10 m steps cut from it, with heights you can read on hover.
- **Smooth view:** the notes change with it. Kyoto's credits line reads *"Hills drawn as the smooth elevation data,
  height ×1.6"*, and the Japan/US side card reads *"Hills drawn as the smooth elevation data, height ×1.6."*. Both
  About panels then describe the smooth surface and point back to the steps. The **The ground** section of *How
  the simulation works* follows too, in Kyoto and Japan. With steps it ends by pointing to the switch. With smooth
  its heading, text and figure describe the smooth ground, and the steps appear in the figure as the other setting
  (*Steps (if set)*). The Japan mode publishes its style for this as `data-terrain` on the root element.

## 7. Other drawing choices

- Buildings are drawn **1.3× taller** than their heights (`SETTINGS.heightScale`, `HEIGHT_SCALE` in
  `src/japan/worker.js`), so they still read next to the stretched hills. The simulations use the true heights
  unscaled: PLATEAU's surveyed heights in Kyoto; in Japan the tiles' heights (PLATEAU surveyed, else
  OpenStreetMap, else estimated).
- Hills are exaggerated and buildings are scaled by different factors. On screen, a building's height compared
  with a hill's is therefore not to scale.

## 8. Changing it

The step and the stretch are settings, not data:

- Kyoto: `SETTINGS = { step: 10, exag: 1.6, heightScale: 1.3 }` in `src/app/world.js`.
- Japan / US: `BAND` in `src/japan/tiles.js`, `FINE_STEP` and `EXAG` in `src/japan/terrain.js`. The bands are
  nested so that tiles of different levels line up; keep every coarse boundary a multiple of the finer one.

The smooth view (section 4) uses the same `exag`, so both styles always share one vertical scale.
