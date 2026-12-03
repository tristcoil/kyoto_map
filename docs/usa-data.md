# USA mode: the data, where it comes from, and how it is built

The USA mode (`?play=usa`, the main menu's "United States") is the Japan mode's engine fed with American data: the
same terraced terrain, white buildings, ground textures, trees and place names, streamed from a local data folder,
fully offline once built. This page lists every source, its format and licence, what the scripts in
`scripts/usa/` do with it, and what the result costs in time and disk. The engine itself is described in
[japan-mode.md](japan-mode.md); its Japanese data in [japan-data.md](japan-data.md).

## 1. In short

| What | Source | Size (US) | Licence |
|---|---|---|---|
| Which tiles are land | U.S. Census Bureau, state outlines 1:500k (`cb_2023_us_state_500k`) | 3 MB | public domain |
| Elevation | Mapterhorn `planet.pmtiles` v0.0.13, zoom 12 (USGS 3DEP 1/3″ and 1 m lidar; Copernicus GLO-30 where nothing better) | 233,812 tiles: 16.5 GB downloaded (≈35 min at 7 MB/s), 23 GB converted | 3DEP public domain; GLO-30 Copernicus licence |
| Roads, rail, water, land cover, names | OpenStreetMap, Geofabrik extracts: US, Puerto Rico, US Virgin Islands, American Oceania | 12.3 GB + 83 MB | ODbL 1.0 |
| The sea | OSM coastline polygons (`water-polygons-split-3857`, osmdata.openstreetmap.de) | 935 MB | ODbL 1.0 |
| Buildings | Overture Maps buildings, release 2026-11-18.0 (OSM, Microsoft ML footprints, Esri Community Maps, Google Open Buildings; heights from OSM, USGS lidar, Microsoft estimates) | ≈152 M buildings; 47 files, ≈30 GB download, ≈5 GB as block files | ODbL (parts CC BY 4.0) |

Everything lives in one data folder, `.cache/usa` by default (set `USA_DATA` to put it on another disk), laid out
as `scripts/usa/config.mjs` describes. The dev and preview servers serve it at `/usa-data/` (`vite.config.js`).

## 2. Building it

```
bash scripts/usa/all.sh          # or step by step:
node scripts/usa/coverage.mjs    # land tiles (seconds)
node scripts/usa/fetch-dem.mjs   # elevation (≈35 min at 8 MB/s)
node scripts/usa/osm.mjs         # OSM -> vector tiles (download 2-3 h single stream, Planetiler ≈1 h)
node scripts/usa/buildings.mjs   # Overture -> block files (download 1-3 h, conversion ≈15 min)
node scripts/usa/build.mjs       # the tiles (≈1½ days on 10 workers; see "In stages" below)
node scripts/usa/overview.mjs    # the area map and the place index
```

`all.sh` runs under `systemd-inhibit` (no sleep, no idle suspend, the lid does not suspend): the first full run, on
a laptop, spent 13 of its first 20 hours suspended.

### In stages: some states now, the rest later

A partial build is a normal state of the USA mode. The block builder goes state by state
(`node scripts/usa/build.mjs --states=CO,CA`, postal codes, in the order given; DC, PR, VI, GU, AS and MP too),
and whatever is built can be used at once: the area map veils the land not built yet, outlines what is, and its
panel (bottom right, "21 of 56 states and territories built") lists the states done, partly done and not built,
each with the time the rest of it would take. Ticking states composes the command; a click on veiled land gives
that state's command.

```
bash scripts/usa/more.sh CO CA HI        # these states, then the area map; the machine kept awake
bash scripts/usa/more.sh                 # everything not built yet
node scripts/usa/build.mjs --status      # which states are built, and how long each would take
```

`more.sh` is `build.mjs --states=…` then `overview.mjs`, under `systemd-inhibit`, one run at a time (a lock in the
data folder: a second run would build the same border blocks into the same files). Stopping it (Ctrl+C) loses only
the blocks being built at that moment; to see what was built before the stop,
`node scripts/usa/build.mjs --manifest && node scripts/usa/overview.mjs`. When some blocks fail, the rest is built
and the area map is made all the same (exit code 1; run the same command again to retry them). Then reload the
page. The per-state lists come from the same Census outlines
as the land tiles (`scripts/usa/lib/states.mjs` → `out/states.json`): every z10 block a state's tiles touch, so a
block on a border belongs to both states and is built with whichever comes first. The manifest (`out/usa.json`)
carries each state's progress (`states`: code, name, blocks done, blocks, hours left, box) and the measured block
time (`estimate`).

A block built from other inputs than the current ones (the first tests with one state's OSM extract, an older
builder) is still served but counts as not built (`stale` in the manifest): the next build of its state redoes it.

Where it stands (3 December 2026): 1,878 of 15,472 blocks, 79.5 M buildings, 23 GB; complete: CT, DC, DE, FL, GA,
MA, MD, ME, NC, NH, NJ, NY, OH, PA, PR, RI, SC, VA, VI, VT, WV; partly built: AL, IN, KY, MI, TN (and around Denver
and Talkeetna, the test areas, built with the old inputs). The
rest is ≈13,600 blocks, ≈32 hours on 10 workers (a median 129 s per block per worker, 33 s for Alaska's blocks of
z13 leaves), which `--status` prints per state: Texas ≈2.6 h, California ≈1.8 h, Colorado ≈1.2 h, Hawaii ≈10 min.

Every step can be interrupted and run again; finished work is kept (a block is rebuilt only when one of its inputs
or the builder's code changed). A part of the country can be built first: `--region=` with a name from
`REGIONS` in `scripts/usa/config.mjs` (`conus`, `alaska`, `hawaii`, `puerto-rico`, `guam`, `samoa`, test areas
`denver`, `sf`, `nyc`…) or `--bbox=w,s,e,n`; `fetch-dem.mjs` takes the same options. A test with one state's OSM:
`node scripts/usa/osm.mjs --area=colorado` then `node scripts/usa/build.mjs --region=denver --osm=colorado`.

Requirements: Node 22+, Docker (for Planetiler), Python 3 with numpy and Pillow (WebP) for the elevation, and a
Python virtual environment with DuckDB for the buildings (made by `buildings.mjs` in the data folder).

## 3. Which tiles: the land

`coverage.mjs` rasterises the Census Bureau's state outlines (all 50 states, DC, Puerto Rico and the island areas)
onto the zoom-14 tile grid: every tile an outline's edge crosses, and every tile whose centre is inside. It then
adds one tile all round, so a coast keeps its first strip of sea and a land border (Canada, Mexico) its first
strip of the neighbour: the model does not end exactly on the border. Result: **3,680,097 zoom-14 tiles in 15,472
zoom-10 blocks** (Japan: 109,506 and 733). Tiles that turn out to be all sea (the coastline polygons cover them)
are not built.

Alaska is 38% of these tiles: Web Mercator tiles shrink towards the pole (a zoom-14 tile is 1.1 km² at 64° N
against 3.5 km² in the lower 48). So in Alaska zoom 13 is the finest level wherever a zoom-13 tile has no
buildings (a "leaf": its ground and names are made from its four zoom-14 tiles' data, but no zoom-14 tiles are
stored). A zoom-13 tile at 64° N is as large on the ground as a zoom-14 tile in Japan, so the detail matches.

Not included: Johnston Atoll, Navassa and the other minor outlying islands; the western Aleutians (west of 180°)
are built but the map and the 3D view do not wrap across the antimeridian.

## 4. Elevation: Mapterhorn

Mapterhorn (https://mapterhorn.com) publishes one global terrain archive, `planet.pmtiles` (355 GB, zooms 0–12,
512-px lossless WebP tiles in terrarium encoding: h = R·256 + G + B/256 − 32768 m). In the US its sources are
USGS 3DEP 1/3″ (≈10 m, 1,448 files dated 2013–2025) and 3DEP 1 m lidar, with Copernicus GLO-30 where neither
exists (parts of the Pacific islands). We read only the zoom-12 tiles over our land (`dem-z12.json`): 233,884
tiles, ≈17 GB, fetched with HTTP range requests (`fetch-dem.mjs`, pinned to version 0.0.13).

Why not the AWS "Terrain Tiles" (the usual free terrarium tiles): they were built in 2017 and the build set every
3DEP height at or below 0 m to "no data", so Death Valley, the Salton basin and New Orleans were refilled from
coarser SRTM or flattened to 0, the ocean has spikes down to −23 km, and Alaska is mostly ArcticDEM, a surface
model with trees and buildings. Mapterhorn has Badwater at −85.5 m, New Orleans down to −5.5 m, the Salton Sea at
−72.5 m and no spikes. Raw 3DEP GeoTIFFs (≈494 GB at 1/3″) would not fit on the disk.

How a tile fits the model: one 512-px zoom-12 tile covers 4 × 4 zoom-14 tiles at 128 px each, exactly the
129 × 129 vertex grid of a zoom-14 tile (pixel corners). Heights are in half-metre steps. `dem.py` converts each
WebP to the builder's `.dem` format (2-D prediction residuals, zlib) on all cores; the builder doubles the
128-px quarter to its 256-px mosaic, takes the mean of the four pixels round each vertex and smooths as in Japan.
Measured against zoom-13 and zoom-14 sources after that smoothing: 0.2–0.6 m RMS, so zoom 12 loses nothing the
model shows.

The sea is not in the elevation (it is 0 m, and land below sea level is real here), so it comes from the
coastline polygons (§5). The Great Lakes are lakes in OSM and flat in the elevation at their own levels
(Superior 183 m, Michigan–Huron 176 m, Erie 174 m, Ontario 74 m): they are drawn like Lake Biwa, water on the
lake's surface.

Credit (Mapterhorn's attribution and the Copernicus licence's wording for modified data):
"Terrain: Mapterhorn (mapterhorn.com/attribution); 3DEP data courtesy of the U.S. Geological Survey; produced
using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under
COPERNICUS by the European Union and ESA; all rights reserved".

## 5. OpenStreetMap

Geofabrik's US extract (`us-latest.osm.pbf`, 12.3 GB, the 50 states and DC; downloaded as the dated file the
'latest' link points to, so a resumed download never mixes two days) does not contain Puerto Rico, the US Virgin
Islands or the Pacific territories: they are separate extracts (`puerto-rico`, `us-virgin-islands`,
`american-oceania`). Planetiler (Docker image `ghcr.io/onthegomap/planetiler:0.11.1`, the same as Japan's) takes
one OSM file per run, so `osm.mjs` runs it once per extract, each limited to its extract's outline
(`--polygon`, Geofabrik's `.poly`): without it, the sea layer would fill the extract's whole bounding box, which
for the US file spans every longitude. The builder reads all four archives and takes, for each tile, the
largest (the outlines overlap a little between Puerto Rico and the Virgin Islands).

The layers (`scripts/usa/planetiler.yml`) are Japan's (land cover, roads, rail, water, places) with: no buildings
(they come from Overture, §6), an `ocean` layer from the coastline polygons (a shapefile source read straight from
the zip), English names, label points for cities and towns mapped only as boundary areas (60% of US cities), and
labels for parks and protected areas (national parks, forests, wilderness) and historic sites.

Memory: the US file has ≈1.6 billion nodes; Planetiler keeps their locations in a memory-mapped file (≈15–19 GB)
and runs with a 6 GB heap. On a 23 GB machine the node map does not all fit in the page cache, so its second pass
reads from the SSD: slower, not failing. The temporary files peak around 40 GB in `work/tmp`.

## 6. Buildings: Overture Maps

OSM has 79.9 M buildings in the US, about half of them; rural areas are often empty. Overture Maps' buildings
theme merges OSM (first), Esri Community Maps and machine-learnt footprints (Microsoft; Google along the Mexican
border) into ≈152 M US buildings, and carries heights onto them where any source has one (73.8% of US buildings:
OSM's own, USGS lidar in many metros, Microsoft's estimates elsewhere). It replaces OSM's buildings in this mode;
Japan's PLATEAU plays the same part there (but there it replaces only what it covers).

`buildings.mjs` lists the release's files that touch the US (from Overture's STAC index), downloads them whole
(47 files, ≈30 GB; they also hold Canada, Mexico and the Caribbean) and has `overture.py` (DuckDB) cut every
footprint into the z10 block and z14 tile of its centre: one file per block, `src/overture/blocks/<bx>-<by>.bin`,
an index of tiles then each tile's footprints (outer ring, Mercator decimetres from the block's corner), height,
floors and a class code. Only footprints inside the US boxes are kept (the one-tile margin across the borders
keeps its neighbours' buildings). The builder reads only the tiles it needs, its own and its neighbours'.

Heights: Overture's height (values under 2.2 m are taken as missing), else floors × 3.2 m, else the Japan
heuristic from the class (house, flats, shops, industry, civic), the footprint and the land use around it, with
American houses lower (42% one storey, 53% two). Overture keeps a release on its public buckets for about two
months: the release is pinned (`src/overture/release.txt`) and the files are kept until converted.

Credit: "Buildings: Overture Maps Foundation (overturemaps.org), release 2026-11-18.0, ODbL: © OpenStreetMap
contributors, Microsoft Global ML Building Footprints (ODbL), Esri Community Maps contributors (CC BY 4.0), Google
Open Buildings (CC BY 4.0); heights include USGS 3D Elevation Program lidar".

## 7. What gets built, and how big

The builder is the Japan mode's (`scripts/japan/lib/block.mjs`) with the USA's adapter (`scripts/usa/lib/adapter.mjs`):
the same packages (terrain grid, ground textures, buildings as oriented boxes, names), with three differences:

- each z10 block is its own archive, `out/blocks/10/<x>/<y>.pmtiles`, served as it is. Japan's single archive
  is packed from the block files, which needs the whole output twice on disk during packing; at the US's size
  that would not fit.
- the terrain grid is stored compactly (`demP`: 2-D prediction residuals, about half the size of the plain grid,
  `src/japan/demcodec.js`): ≈12 KB less per tile, 30–40 GB over the country.
- Alaska's zoom-13 leaves (§3).

Measured on the test areas (Denver with 1.2 M buildings, Talkeetna in Alaska): ≈0.4 CPU-s per zoom-14 tile, as in
Japan; an Alaskan block of leaves ≈30 s. Estimated for the country: 2.3 M zoom-14 tiles in the lower 48 plus
Alaska's leaves, ≈110–150 GB. The full run then measured more: a median 129 s per block per worker with 10 workers
on 8 cores / 16 threads (the hyperthreads share the cores), so ≈1½ days for the whole country; the first 1,875
blocks (the East Coast) are 23 GB with 79.5 M buildings.

Two details of the leaves: they are meshed with the fine 10 m steps (they are seen close), and natural=glacier is
bare ground (no trees) in this mode. On a 276 GB free disk with the sources (≈12 GB OSM, ≈21 GB elevation, ≈30 GB building files
until converted, Planetiler's ≈40 GB of temporary files) this fits; the parquet files are deleted after
conversion.

## 8. Licences and what they mean for publishing

The output is a derived database of OSM and of Overture (both ODbL): as with Japan, offering it to others (a
public site that serves the tiles) makes it a "public use" with ODbL's share-alike and attribution obligations
(the credits are in `out/usa.json` and shown in the mode). The US federal sources (Census outlines, 3DEP) are in
the public domain; Copernicus GLO-30 requires the notice above; Esri Community Maps and Google Open Buildings
contributions are CC BY 4.0 (credited). Nothing here needs a permission like Japan's GSI copy approval.
