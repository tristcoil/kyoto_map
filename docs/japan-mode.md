# The Japan mode: any area of Japan as a white model, offline

The menu's **Japan** section (`?play=japan`) opens a 2D map of Japan. Pick an area and it opens in the Kyoto
model's style: terraced terrain, ground textures (water, roads, rail, forest, parks, temple grounds, fields),
white building massing, temples and shrines in wood and vermilion, trees, and place names with their readings.
From there you can move freely into neighbouring areas: tiles stream in around the camera.

Everything comes from a local data folder, built once. The browser never contacts any server other than the
local dev or preview server. The Kyoto mode is unchanged.

This document records the research behind the design (sources inline), the architecture, how to build the data,
what has been measured, and what is still open.

## 1. Quick start

```sh
node scripts/japan/coverage.mjs                      # which z14 tiles have land (2,070 GSI requests, 253 with land, ≈4 min)
node scripts/japan/dem-mirror.mjs --region=kansai    # elevation: the 10 m DEM from a bulk mirror, rendered on all cores
                                                     # (or fetch-dem.mjs: GSI's own tiles, ≈3 tiles/s; see japan-data.md §4)
node scripts/japan/osm.mjs --area=kansai             # OSM extract -> z14 vector tiles (Planetiler, Docker)
node scripts/japan/plateau.mjs --region=kansai        # PLATEAU footprints + surveyed heights (optional, recommended)
node scripts/japan/build.mjs --region=kansai --osm=kansai   # build the tiles (worker threads), pack them
node scripts/japan/overview.mjs                      # the area map's tile pyramid and the place index
node scripts/japan/cells.mjs                         # mobile network masts, all of Japan (OpenCelliD, 560 MB once, ≈30 s)
npx vite --port 5181 --strictPort                    # then open /?play=japan
```

For all of Japan, leave out `--region` and `--area` (the defaults are `japan`), or run
`bash scripts/japan/all.sh`, which does every step in order and skips what is done.

- The OSM step downloads Geofabrik's `japan-latest.osm.pbf` (2.58 GB).
- `dem-mirror` downloads the 10 m DEM as 4,981 GeoTIFFs (4.6 GB, ≈10 min) and renders the 109,506 elevation tiles
  on all cores (≈20 min); the tiles match GSI's own to its 0.01 m rounding. `fetch-dem` downloads the same tiles
  from GSI's server instead (≈9.5 GB, ≈9 h at ≈3.4 tiles/s). Both are resumable: run them again to continue.
- `plateau.mjs` range-reads ≈18 GB of building GML from 303 municipalities (≈1 h) and keeps ≈1 GB.
- Every download step survives the laptop sleeping or the network dropping. Interrupted files are resumed
  (the OSM extract with `If-Range`) or fetched again on the next run.
- Regions are named in `src/japan/tiles.js` (`REGIONS`), or give any box with `--bbox=w,s,e,n`.
- A block is rebuilt only when its inputs change, so you can add regions over time.

The data lives in `.cache/japan/` (git-ignored, outside `public/`, and not watched by Vite). Set `JAPAN_DATA` to
move it to another disk. The dev and preview servers serve it at `/japan-data/` with HTTP Range support
(`vite.config.js`). `vite build` does not copy it.

Keys: <kbd>M</kbd> map · <kbd>/</kbd> search · <kbd>N</kbd> night (also the sun / moon switch in the side card) ·
<kbd>C</kbd> mobile network and radio simulation (Japan only, §9) · <kbd>?</kbd> about ·
<kbd>Esc</kbd> opens the map, and closes it again (back to the place; the ← button is the menu). Before that,
<kbd>Esc</kbd> closes what is open, in this order: the network's explainer, *About*, the radio-path drawer, the
network panel. On the map: drag (it glides on), wheel or pinch to zoom, double-click to zoom in,
<kbd>0</kbd> the whole country, <kbd>Enter</kbd> opens the place under the centre mark.

The same engine runs the USA mode (`?play=usa`) on American data: what differs per country is in
`src/japan/countries.js` (client) and an adapter module (builder, `scripts/<country>/lib/adapter.mjs`). Its data
and pipeline: [usa-data.md](usa-data.md).

## 2. What the data is built from

Every source in detail (what it is, where to get it, formats, sizes, licences, what the pipeline takes from it, the
alternatives) is in [japan-data.md](japan-data.md). In short:

### Terrain: GSI elevation tiles (標高タイル), DEM10B

The mode uses GSI's `dem_png` tiles at zoom 14 (≈7.8 m pixels at 35° N). They come from 基盤地図情報 DEM10B and
cover all of Japan's land without gaps.

**Sizes.** The land at zoom 14 is 109,506 tiles, about 9.45 GB as downloaded. This was measured from GSI's
zoom-9 tiles, where one pixel is one zoom-17 tile. GSI publishes no tile list (`mokuroku`) for the elevation sets.
([GSI tile list](https://maps.gsi.go.jp/development/ichiran.html), [encoding](https://maps.gsi.go.jp/development/demtile.html))

**Finer data.** Finer laser data exists for most of the land:
- 1 m (DEM1A) covers ≈72% of the land: 4.7 M tiles at zoom 17, ≈320 GB.
- 5 m (DEM5A) covers ≈86%: 368,109 tiles, ≈30 GB.

Most of what is missing is inland Hokkaido, the Northern Territories, the Ōu mountains, and lakes. The view
does not need this resolution: Kyoto's terraces are built from a 20 m grid. The tiles carry a 129 × 129 vertex
grid, about 15.7 m at 35° N, smoothed like the Kyoto DEM (σ ≈ 22 m). The radio simulation (§9) reads the
`dem_png` pixels themselves instead, unsmoothed (≈7.8 m); the 5 m laser data would sharpen it further (§8).

**Licence.** The elevation tiles are in GSI's category 2, 「基本測量成果以外で出典の記載のみで利用可能なもの」:
usable with a credit, under PDL1.0 (revised 2025-11-20). No 測量法 application is needed for them. The raw
基盤地図情報 GML download is different: it counts as a survey result (基本測量成果).
([terms](https://www.gsi.go.jp/kikakuchousei/kikakuchousei40182.html), [Q&A](https://www.gsi.go.jp/LAW/2930-qa.html))

**Two ways to get it.**
- *GSI's tile server* answers each request in about a second (from Europe) and may block clients that burden it.
  Downloading 109k tiles politely takes ≈9 h, and more cores do not help: the time is spent waiting.
- *The Source Cooperative mirror* of the same DEM10B (`smartmaps/japan-geotiff-dem`, 4,981 GeoTIFFs, 4.6 GB)
  downloads in ≈10 min. `dem-mirror.mjs` then renders GSI's tile format from it on all cores. Checked against
  GSI's tiles: mean difference 0.002 m, the same sea mask.
- *The licences differ.* GSI's tiles may be republished with a credit, while the mirror is a reproduction under GSI
  approval R8JHf51 and a public product of it needs GSI's approval. `fetch-dem.mjs --replace-mirror` swaps the
  mirror-rendered tiles for GSI-served ones before publishing (§5).

**Alternatives considered.**
- *Mapterhorn's Terrarium tiles.* GSI-derived, under its own §30 approval, ≈16.5 GB for z13–14 over Japan.
- *Global 30 m models* (Copernicus GLO-30, AW3D30). Much coarser, and they are surface models, not ground.

**Below sea level.** Land below sea level exists: −4.9 m at Hachirōgata, −3 m in Kōtō-ku. The tiles store
heights as `(h + 100) · 10` in a Uint16. The Kyoto scripts clamp at 0, which would flatten these areas.

### Buildings: OpenStreetMap footprints, as oriented boxes

OSM has 31.4 M building objects in Japan; about 19% carry a height or level count
([taginfo](https://taginfo.geofabrik.de/asia:japan/keys/building)). The fixed-asset tax register counts
58.75 M buildings ([MIC](https://www.soumu.go.jp/main_content/001077132.xlsx)), so OSM has roughly half of them.
It is best in cities.

The Kyoto model places procedural boxes in lots, and only where OSM has a building there. For Japan, each real
footprint becomes one or more oriented boxes instead: `decompose()` in `scripts/lib/raster.mjs`, the same routine
the Kyoto temples use. This keeps the massing-model look, is faithful anywhere, and needs no region-wide lot
rasters.

**Heights**, in this order:
1. OSM `height`;
2. OSM `building:levels` × floor height (3.0 m homes, 3.5 m shops and civic, 4.4 m industry, as in Kyoto);
3. an estimate from the building's use, its footprint, and the land use around it.

Each record keeps a flag saying which source its height came from.

**Temples, shrines, castles.** Buildings inside religious, castle or palace grounds become the Kyoto heritage
buildings: wood-toned halls with hip or gable roofs, vermilion shrines, pagodas.

**PLATEAU** (MLIT 3D city models), where a city has it. Open data covers 303 municipalities with buildings
(54.6% of residents, ≈27–30 M buildings, >92% with a surveyed height), licensed PDL1.0, which also allows ODbL use.
([CKAN](https://www.geospatial.jp/ckan/dataset/plateau), [policy](https://www.mlit.go.jp/plateau/site-policy/))

`scripts/japan/plateau.mjs`:
1. Finds each municipality's latest edition in the G空間情報センター catalogue (`mlit_plateau_3d_<year>.json`),
   taking the latest year, then the highest revision (some cities have both `_1_` and `_2_` archives).
2. Reads only the zip's central directory and its `udx/bldg/*.gml` entries, with range requests.
3. Parses footprints, `measuredHeight`, storeys and use code in worker threads.
4. Keeps one compact file per 1 km mesh.

Measured: Kyoto City 513,815 buildings (100% with a height, 371 MB read in 63 s); the 20 Kansai municipalities
2.06 M buildings (1.11 GB read, 5 min).

When the builder merges the two:
- a PLATEAU footprint replaces the OSM buildings it covers (≥30% overlap on the 2 m mask);
- OSM temples, shrines, pagodas and gates keep their OSM shape and kind, with the surveyed height;
- OSM buildings that PLATEAU does not cover (often newer) stay.

In the central Kyoto block, 443,460 PLATEAU buildings replaced 421,293 OSM ones. Heights are flagged by source:
surveyed, OSM, or estimated.

**Better sources for later (§7).**
- *Overture* (2026-11-18): 54.75 M footprints for Japan (OSM + Microsoft + others), but only 9.3% with a height.
  Only the last two months of releases stay online.
- *GSI's optimised vector tiles* (16.9 GB PMTiles, outlines with 普通 / 堅ろう / 高層 classes). A trial release,
  which GSI is considering making a basic survey result.

Google Open Buildings does not cover Japan.

### Roads, rail, water, land cover, names: OpenStreetMap via Planetiler

Geofabrik's Japan extract is 2.58 GB and refreshed daily
([index](https://download.geofabrik.de/index-v1.json)). `scripts/japan/planetiler.yml` keeps exactly the tags
the Kyoto rules read, as z14 vector tiles with wide buffers, so each tile can be built alone. Planetiler runs
from its Docker image. It took 27 s for the Kansai extract (356 MB), so Japan should take ≈4 min.

**The sea** comes from the elevation data, whose sea pixels have no value. OSM has no sea polygons, and this
saves the 0.9 GB coastline download.

**Readings** for the learning side: 57.6% of OSM place names carry `name:ja-Hira`. Labels show the kanji with
the reading under it, and search accepts kanji, hiragana, katakana or rōmaji.

**Government layers** (国土数値情報: N13 road widths, N02 rail, L03-b land use, N03 boundaries; CC BY 4.0) can fill
gaps later. The KSJ river and coastline sets are old (2006–2009) and for non-commercial use only, so they are not used.

### Mobile networks: OpenCelliD, for the RAN simulation

The masts and antennas of docomo, au, SoftBank and Rakuten come from the OpenCelliD snapshot that the Kyoto model
reads (June 2024, CC BY-SA 4.0): 718,843 crowd-sourced cell centres over Japan. They are reconstructed with the
Kyoto model's rules and code (`scripts/lib/cells-recon.mjs`), in Mercator metres scaled by cos φ: 304,290 masts
and 452,615 antennas. `scripts/japan/cells.mjs` writes them as one JSON file per z10 block plus an index
(`out/cells/`). The step needs none of the map's steps (`bash scripts/japan/all.sh cells`) and is skipped when its
output is up to date. Sources, counts, the comparison with the Kyoto model and the file format are in
[japan-data.md](japan-data.md) §11. The app reads the blocks around the view when the mobile network is opened
(§9).

## 3. Architecture

```
scripts/japan/  coverage → dem-mirror ┐
                osm (Planetiler) ─────┼→ build (worker threads, per 32 km block) → out/japan.pmtiles
                                      └────────────────────────────────────────→ overview → out/overview.*
                cells (OpenCelliD mirror → masts and antennas, scripts/lib/cells-recon.mjs) → out/cells/
src/japan/      app (UI, loop) → world (quadtree, cache, origin) → worker ×4 (read, mesh) → tile (meshes)
                app → network (the mobile network's host, §9) → src/net/panel.js (the Kyoto panel)
                              → rf/area (one simulation area) → rf/worker (its inputs) → src/rf/ (the Kyoto engine)
```

### Tiles and coordinates

All data uses Web Mercator XYZ tiles, the grid of GSI's tiles and of OSM vector tiles, so nothing is
reprojected. The detail level is z14: tiles about 2 km across.

**Tile frames.** A tile's content is stored in true metres from its north-west corner, at the latitude of the
tile's centre. Every tile is placed with one linear map:

    world = (tile corner − origin) · k0 + local · k0 / cos φc,    k0 = cos φ0 of the origin

Neighbouring tiles therefore meet exactly at every level, and lengths are true metres near the origin (0.55% off
50 km away).

**Floating origin.** The origin follows the camera: it moves when the target is 6 km away. three.js draws in
float32, and Japan is 3,000 km long. No Earth curvature is modelled; this is a tabletop model under fog.

### The build, per 32 km block (z10)

A worker loads the block's elevation tiles plus a one-tile ring and makes one vertex grid over all of it: the
mean of the 4 pixels around each vertex, the sea filled, then smoothed. Tiles cut from this shared grid have
bit-identical edges, within a block and across blocks.

Coarser levels (z13 → z10) blur and subsample the same grid. Their ground textures are the z14 textures shrunk
into quadrants.

For each z14 tile with land:
- **Ground.** OSM features are rasterised on a 1088² mask (≈2 m, with a 32 px halo), with the Kyoto flags and
  widths, into the Kyoto texture channels:
  - `groundA` 512² (≈3.9 m): water, roads, rail;
  - `groundB` / `groundC` 256²: forest, parks, grounds; contact shade, sand, farmland.

  Bridges clear the water under them.
- **Buildings.** Each building belongs to the tile its centre is in. A 24 px buffer delivers whole footprints
  across tile edges.

Each tile is one gzip package, 'JPN1' (format in `scripts/japan/lib/block.mjs`). All packages go into one
PMTiles v3 archive (`lib/pmtiles-writer.mjs`, tested against the `pmtiles` reader, including leaf directories).

### The runtime

**Selection.** A quadtree from the built z10 blocks down to z14, with replace refinement: a tile splits only
when all four children are resolved, either loaded or known to be sea, so the ground never has holes or
overlaps.
- The split distance follows a triangle budget.
- Tiles outside the view count as 3× farther.
- Each tile's outer walls (the mesher's sides) act as skirts where levels meet.

**Bands.** The terraces are global and nested: 10 m bands at z14, 20 m at z13, 40, 80 and 160 m farther out.
Each band's board sits at its lower boundary plus one 10 m step, so plains look the same at every level. The
sea is a board at 0 m over a sea plane. The steps are drawn, not in the data: see [terrain.md](terrain.md).

**Workers** (4) read the archive with HTTP range requests and build everything off the main thread:
- the terrace mesh, with the Kyoto mesher;
- PNG pixels, decoded by hand like `src/rf/png.js`, with no colour management;
- building instance matrices, with the Kyoto city LOD order;
- temple meshes, with the Kyoto heritage builder;
- trees, with the Kyoto tree rules read from the textures.

The main thread wraps the arrays into meshes, within a few ms per frame.

**Reused from Kyoto unchanged:** `View` (renderer, light, cached shadow map, dynamic resolution), the post
pipeline, the terrain, side, city and tree materials and shapes, `cityLod`, and the palette.

**Day and night.** The switch moves the sun as the Kyoto model's does: over 2.6 s it sets where it stands (or
rises), the shadows follow in 3° steps, the lit windows come on, and the interface turns dark once the lamps
are lit. The choice is stored with the Kyoto model's and the menu's (`localStorage` `kyoto.light`).

### The area map

A slippy map of the whole country (`src/japan/picker.js`), drawn in a worker from the same tile packages as the
3D view (`mapworker.js`, `maptile.js`): hillshade from the terrain grid, land cover, water, roads, rail and towns
from the ground textures. Zooms 4–9 come from the map's own pyramid (`out/overview.pmtiles`, made by
`overview.mjs` from the built z10 tiles by merging quadrants, ≈430 tiles and 18 MB for Japan); from zoom 10 on
it reads the model's tiles themselves (z10–z13), so it stays sharp down to street level. Land not built yet gets
its relief from low-resolution elevation and is veiled.

- Smooth zoom around the pointer (wheel, trackpad pinch, two-finger touch), drag with a glide, double-click to
  zoom in (a single click opens the 3D model after 240 ms), buttons for zoom and the whole country, and jump
  buttons for distant parts (the USA: Alaska, Hawaii, Puerto Rico).
- Night draws the same tiles dark, with the towns lit from afar and the streets close in.
- Each bitmap has a one-pixel border copied from its edge: the browser's smoothing, scaling a tile up, otherwise
  blends the edge with transparent black and draws a dark hairline along every tile edge.
- Labels are bucketed on a grid, so only the places in view are measured and placed.
- A country built state by state (the USA: its manifest has `states`) gets a panel at the bottom right: how many
  states are built, a bar of the land built, the states done (a click shows one), partly done and not built
  (with the hours each would take), and the command for the ticked ones (`bash scripts/usa/more.sh CO CA`; with
  none ticked, everything left). A click on veiled land names its state and gives that state's command
  (`out/states.json`: the blocks of each state). See usa-data.md, "In stages".

## 4. Measured

| | |
|---|---|
| Land tiles (z14) / 32 km blocks | 109,506 / 733 |
| Central Kansai (25 blocks, 5,657 z14 + 1,947 coarse tiles), with PLATEAU | 4.9 min on 10 workers (0.72 CPU-h), 641 MB, 5.47 M building boxes, 24,650 heritage pieces, 38,374 names |
| Projected all of Japan (733 blocks, 109,506 z14 tiles) | ≈14 CPU-h, ≈1.5 h on 10 workers; archive ≈10–12 GB |
| Planetiler, Kansai extract (356 MB) | 27 s → 198 MB of z14 vector tiles |
| GSI download rate | ≈3 tiles/s (Kyoto blocks: 1,045 tiles, 81 MB, 6.5 min) |
| Views over Kyoto, Higashiyama, Osaka, Kobe, Nara, Lake Biwa (headless Chromium, 780M, 1600×1000) | 72–88 tiles (20–32 of them detail), 2.6–4.5 M triangles in view, streamed in 3.2–3.5 s, 60 fps; 210–330 MB on the GPU |
| A radio simulation area (§9.5): Kyoto, central Tokyo, Matsumoto | masts in < 1 s; inputs built in the worker in 2–8 s (5–17 s on a loaded machine); 39–170 MB on the GPU; a whole-area run per operator 6–34 s (16–56 s loaded) |

## 5. Licences, and publishing

For personal use on this machine, the credits the app shows (from `out/japan.json`; the lines are in
[japan-data.md](japan-data.md) §10) are enough.

Before publishing the mode or its data, for example on the learning portal, settle these
([japan-data.md](japan-data.md) §4–§6 has the details and sources):
- **OSM.** The archive is a Derivative Database of OSM (ODbL 1.0). Visitors' browsers download it, so it may be
  offered only under ODbL. You must also offer the archive or the method used to make it, naming the dated
  extract and the PLATEAU editions. These scripts are that method once they are published.
- **Elevation.** GSI's own tiles (category 2) may be copied and republished with the credit and the
  「加工して作成」 note: Q1-19 of GSI's Survey Act Q&A, no application needed. Tiles rendered from the Source
  Cooperative mirror (`dem-mirror.mjs`) come from a reproduction made under GSI approval R8JHf51. Making a product
  of it public needs GSI's approval, so first run `fetch-dem.mjs --replace-mirror` to replace those tiles with
  GSI-served ones (the same values; ≈9 h). The radio simulation (§9) also has visitors' browsers read the z14
  elevation tiles themselves (`src/dem/14/`), so a published copy serves those tiles as they are.
- **OpenCelliD.** CC BY-SA 4.0. The credit, with links to the source and the licence, and the note on what was
  changed are shown while the mobile network is on (from `out/cells/index.json`). The files in `out/cells/` are
  adapted material: they may be shared only under CC BY-SA 4.0 ([japan-data.md](japan-data.md) §11).
- **PLATEAU.** PDL1.0 (CC BY 4.0 compatible; ODbL allowed), no procedure needed. The credit is
  「3D都市モデル（Project PLATEAU）」（国土交通省）（https://www.geospatial.jp/ckan/dataset/plateau）を加工して作成.

## 6. Review

An independent review ran in two rounds: four lenses (geometry, pipeline, runtime, isolation/UX), each finding then
verified by a skeptic who tried to refute it. It found, and this version fixes:
- **Picker.** Clicking it never worked: an Image property hid a method.
- **First visit.** A slow first load could save an empty place (85° N, 180° W) as the start for good.
- **Packing.** It would crash at all-of-Japan size (a 149k-argument `Math.min`).
- **Building positions.** Parts of buildings past a tile's west or north edge were moved onto it (clamped).
- **Edge buildings.** Buildings on tile edges were owned by both tiles or by neither. Ownership is now decided
  exactly, in integer tile units.
- **Cliff coasts.** Smoothing lifted sea vertices into "water terraces".
- **Failed tiles.** A failed tile left a permanent hole, and a failed read poisoned a worker's archive cache.
- **Rebuilt archives** were not noticed by open tabs (there was no ETag).
- **Labels.** Hidden labels stayed on screen, there were no names beyond 6 km, and station names repeated once
  per railway.
- **Budget and memory.** The triangle budget counted off-screen tiles, and the CPU copies of uploaded arrays
  doubled memory.
- **Smaller fixes:** search, Esc, credits, the empty state, the Kyoto `#place` deep links, and the build
  scripts' robustness and memory.

## 7. Known limitations

- **Buildings appear only within the z14 detail range** (about 4–8 km). Farther out, towns are the ground's
  colours and the place names.
- **Heights outside PLATEAU are mostly estimates.** Only 19% of OSM buildings carry a height or level count.
- **Building coverage follows OSM.** Rural areas with few mapped buildings look emptier than they are.
- **No 3D bridges or trains** yet. Bridges show as roads over water.
- **Fonts load from Google Fonts.** Offline, the browser falls back to system fonts. Self-hosting the IBM Plex
  subsets would fix this.
- **The frame rate has been measured only in headless Chromium.** Check in your Firefox: the dynamic resolution
  and the triangle budget adapt, but Firefox's per-draw cost is higher.
- **The radio simulation** has its own limits (thin rural data, the snapshot's age, the margin, estimated inputs,
  central Tokyo): [coverage-simulation.md](coverage-simulation.md) §9.5. A run still costs the main thread one long
  frame at its start and a shorter one at its end, as in Kyoto (§9.5).

## 8. Next steps

1. **Aggregated building blocks** on z12–z13 tiles, so towns keep their mass beyond the ≈6 km detail range.
2. **Footprints where OSM is sparse.** Overture (Microsoft ML footprints) or GSI outlines, with estimated heights.
3. **The 5 m laser DEM (DEM5A, ≈30 GB raw) for the radio simulation**, where it exists (≈86% of the land); the
   simulation now reads DEM10B (§9). Kyoto's simulation reads DEM5A.
4. **The radio simulation's long frames.** Build the run's candidate index (`Coverage.fresh`) and its closing
   statistics (`analyse`) in a worker or over several frames; this is engine code shared with Kyoto (§9.5).
   Measure the frame times again on an unloaded machine.
5. **Road widths from KSJ N13; land cover from L03-b** where OSM has none.
6. **Self-hosted fonts.**

## 9. The mobile network and the radio simulation

The Kyoto model's mobile-network layer works here too. It shows the masts of docomo, au, SoftBank and Rakuten
Mobile, with the same panel, map modes, radio-path drawer and explainer, and the same simulation engine, on a
simulation area that follows the view. The method, the inputs, the validation and the limits are in
[coverage-simulation.md](coverage-simulation.md) §9; this section covers using it, the code, the checks and the
costs. As everywhere in this mode, the steps on the hills are a drawing and the elevation data is smooth. The
simulation reads only the smooth data ([terrain.md](terrain.md)), and the side card adds *"The radio simulation
reads the smooth data."* while the layer is on.

### 9.1 Using it

- **Opening it.** Use the *Mobile network* switch in the side card, or <kbd>C</kbd> (not with Ctrl, Cmd or
  Alt, and not while the map is open). The masts around the view load in a worker in under a second and stand
  on the drawn ground. The panel opens in the left column, or as a bottom sheet on screens up to 760 px wide.
  Small names (villages, quarters, stations, temples, shrines) step aside while it is open; towns and peaks stay.
- **Nothing is simulated until you ask.** When the layer opens, the panel starts building the area's inputs in
  the background (elevation, buildings, trees, floor area). A run started earlier waits for them, and the side
  card shows the progress ("building: 42 of 169 elevation tiles").
- **The simulation area** is a 16 × 16 km square around the view, outlined on the ground by a thin line. The
  side card gives its size. Where one operator has more than 4,095 antennas around, as in central Tokyo, the area
  is smaller, and the card says why: "Simulation area: 8 × 8 km, not 16 × 16: more than 4,095 antennas of one
  operator around here" ([coverage-simulation.md](coverage-simulation.md) §9.1).
- **The panel** is the Kyoto model's ([coverage-simulation.md](coverage-simulation.md) §8). It offers *Selected
  sites* (click a mast; Shift-click adds masts of the same operator; *Simulate this site alone*) or *Whole
  network*: operator, band or bands, buildings, load or *By hour*, then *Simulate the view* or *The whole area*.
  The map modes are the same. A click on the ground or a roof opens the radio path with its link budget. *Drive
  test → Import a log* accepts logs from anywhere in Japan. *How the simulation works* opens the explainer, with
  this area's own numbers: its size and why it is smaller, its tiles, buildings and trees, the ground section
  through its highest point, and the measured run time.
- **Moving on.** When the view leaves the area, or comes within 1.5 km of its edge, the area moves to the view by
  itself once the camera has rested for 0.8 s, but only if nothing would be lost: no result on the map, no run,
  no selected mast, no radio path, no explainer. Otherwise it stays where it is, and the side card offers *Move
  the simulation area here*. A new area loads its masts first; the old one is disposed once the new one is in
  place.
- **Closing.** <kbd>Esc</kbd> closes the explainer, then *About*, then the radio-path drawer, then the panel. The
  layer stays on, and the side card offers *Show the panel*. The panel's × or <kbd>C</kbd> switches the layer off.
  <kbd>C</kbd> away from the area, with the layer off, opens it again around the view.
- **Credits and About.** While the layer is on, the credits line adds OpenCelliD's credit, with links to the
  source and to CC BY-SA 4.0, the snapshot date and what was changed. *About this model* (<kbd>?</kbd>) has a
  section on the network and the heights the simulation reads.

The USA mode has no cell data: it has no switch, and <kbd>C</kbd> does nothing there.

### 9.2 Code

```
src/japan/network.js    the host: the side card's switch and line, the area's lifecycle, the markers' group,
                        the ground picking, re-centring, keys, credits, the About section
src/net/panel.js        the Kyoto network interface (panel, caption, mast tags and tooltip, path drawer, the
                        explainer's context), moved out of src/main.js behind a host adapter; Kyoto hosts it too
src/japan/rf/area.js    RfArea: one simulation area (frame, masts, inputs, Coverage and MultiBand, GPU upload)
src/japan/rf/worker.js  its inputs, off the main thread: masts from out/cells/, terrain, 5 m surface, floor area
src/japan/rf/index.js   window.__japan.rf.buildAt(lat, lon), for scripts and the console
src/rf/, src/world/cells.js, rflink.js, drive.js, src/ui/method.js
                        the Kyoto engine, map layers and explainer, shared
```

**An area's life** (`src/japan/rf/area.js` header):
1. `new RfArea({ world, renderer, centre })` fixes the frame. Its centre is snapped to 100 m of Web Mercator, and
   its metres run east and south ([coverage-simulation.md](coverage-simulation.md) §9.1).
2. `loadCells()`: the worker reads the z10 cell blocks under the data extent and keeps the masts inside it, in
   area metres. The area shrinks here if an operator has too many antennas (`fit`). The Coverage and MultiBand
   then exist, without inputs.
3. `network.js` makes the layer's objects: the mast markers, the drive-test layer, the radio path and the
   outline. They go into a group whose matrix maps area metres into the floating-origin scene. That is one frame;
   the next frame hands them to the panel (`net.setContext`), and only then is the previous area disposed.
4. `cov.load()` (= `rasters()`, which the panel prefetches) builds the inputs in the worker, with progress
   events. The main thread makes the textures (about 1–2 ms) and uploads them to the GPU in bands of at most 2 MB,
   about 50 frames for a 16 km area. A single upload of the 30–46 MB terrain and surface used to take 300–680 ms
   in one frame; the longest band now takes 1.3–5.4 ms. The area is then 'ready'.
5. `dispose()` frees the worker and the GPU memory, and resets the draping only if this area is the one draping.

**Each frame** (`src/japan/app.js`, after `world.update` and `view.syncCamera`), `nw.frame(now)`:
- sets the group's matrix and the draping (`area.syncFrame()`);
- lifts the outline max(4 m, 0.3% of the camera distance) above the boards, so it stays visible from afar;
- re-reads the markers', the path's and the outline's heights on the drawn ground while tiles stream in, at most
  4 times a second;
- runs `net.update(now)`, where a run is stepped as in Kyoto;
- checks whether to re-centre.

**Heights on screen.** Markers stand on the drawn boards (`world.surfaceAt`, through the area's frame; at sea level
where no tile is shown yet). A click on the map marches the ray over the drawn boards, and over the roofs at
their drawn 1.3× height from the area's 5 m surface: the tiles keep no CPU copy of their meshes to raycast. The
simulation itself reads none of this.

**For scripts**, `window.__japan` (Japan only):
- `net`: the panel's API;
- `network`: `{ area, pending, layer, offer, cost }`;
- `area`: the current RfArea;
- `openNetwork()`, `closeNetwork()`, `moveAreaHere()`.

`window.__japan.rf.buildAt(lat, lon)` makes a separate area for scripts. Close the layer before using it: two
live areas take turns at the draping.

### 9.3 Data

`node scripts/japan/cells.mjs`, or `bash scripts/japan/all.sh cells`, writes `out/cells/` (§1, and
[japan-data.md](japan-data.md) §11). It needs none of the map's steps. An area also reads two things from the
data folder:
- the z14 elevation tiles `src/dem/14/<x>/<y>.png` (from `dem-mirror` or `fetch-dem`); a tile without one falls
  back to the archive's own grid;
- the tile archive the view streams, for its buildings, temples and trees.

Without `out/cells/`, no area can be made, and the side card says why.

### 9.4 Checks

```sh
URL=http://127.0.0.1:5181 node scripts/japan/rf-check.mjs [places] [band] [cells]   # default kyoto,tokyo,matsumoto b1 300
URL=http://127.0.0.1:5181 node scripts/japan/ui-check.mjs [outDir] [places]          # screenshots to shots/japan-ui
```

- **`rf-check.mjs`** builds an area at each place and simulates every operator over the whole area. For each, it
  checks the GPU map against the CPU path tracer at random cells (the best server's RSRP, and whether any other
  antenna beats it), runs the geometry check against the nearest-mast guess, and reports the inputs, the build
  and run times, the GPU memory, NaN and the RSRP distribution. Results:
  [coverage-simulation.md](coverage-simulation.md) §9.3–9.4.
- **`ui-check.mjs`** clicks through the layer on the real GPU at each place:
  - <kbd>C</kbd> opens it, and the masts stand on the drawn ground;
  - a mast click selects it and simulates it alone, and a ground click probes the result under the cursor;
  - the whole area is simulated, the map modes switch, and the explainer names the area;
  - <kbd>Esc</kbd> closes things in the order above;
  - after a move of more than 10 km, a result on the map brings the offer, and without one the area follows;
  - a forced rebase of the floating origin leaves the drape, the markers and the probes where they were;
  - it measures frame times and the module's main-thread costs, and fails on any page error.

Both need the dev server and a data folder with `out/cells/`. The dev server reloads every open page when a
file is saved. `ui-check.mjs` ignores those reloads; `rf-check.mjs` notices one and tries the place again. The
Kyoto mode's own checks (`scripts/ui-check.mjs`, `scripts/rf-check.mjs`) cover the shared panel and engine there.

### 9.5 Measured

`ui-check.mjs` at three places, in headless Chromium on the Radeon 780M. The machine was under a load average of
16–22 from other jobs, so the times are pessimistic. In an earlier run, `rf-check.mjs` built its areas at the
same three places in 2.2–7.7 s ([coverage-simulation.md](coverage-simulation.md) §9.2); under the load, 17 s at
Kyoto.

| | Kyoto (35.0116° N, 135.7681° E) | Central Tokyo | Matsumoto |
|---|---|---|---|
| Area | 16 km + 4 km | 8 km + 1.5 km | 16 km + 4 km |
| Masts loaded with the layer | 3,257 | 3,763 | 446 |
| Inputs built in the worker | 16.6 s, 169 tiles | 4.8 s, 42 tiles | 16.7 s, 169 tiles |
| Main thread after the worker | 0.8 ms | 1.0 ms | 1.5 ms |
| GPU upload | 50 frames, longest 1.4 ms | 15 frames, longest 1.3 ms | 50 frames, longest 2.7 ms |
| Highest point of the map | 847 m | 34 m | 1,870 m |
| Making the layer for a new area (over two frames) | 59 ms | 61 ms | 14 ms |
| Height refresh while tiles stream in (≤ 4 per second) | ≤ 14 ms | ≤ 11 ms | ≤ 17 ms |
| One site alone | 2.3 s | 2.4 s | 2.0 s |
| Whole area, docomo 2.1 GHz | 55.5 s (1,553 antennas, 256 km²) | 15.8 s (2,009, 64 km²) | 24.6 s (101, 256 km²) |
| Main thread at the run's start / end | 0.79 s / 0.24 s | 0.66 s / 0.11 s | 0.14 s / 0.27 s |

- **Frame times.** With the layer off, p95 is 16.8 ms. With the layer on while its inputs build and upload, p50
  is 16.7 ms, p95 16.8 ms and the maximum 33.4 ms. During a site run p95 is 133–183 ms; during a whole-area run it
  is 0.57–1.1 s, with a maximum of 2.1–3.2 s.
- **The Kyoto mode, measured the same way in the same period.** Its whole-map run had a frame-time p95 of 2.2 s
  and a maximum of 3.2 s. Its start took 0.72 s and its end 0.28 s.
- **Where the cost is.** Making a new area's layer costs 14–60 ms once, about 33 ms of it in the Kyoto mast
  layer's constructor.
- **The long frames** at a run's start and end are the engine's candidate index (`Coverage.fresh`) and its
  closing statistics (`analyse`), on the main thread in both modes (§8).
