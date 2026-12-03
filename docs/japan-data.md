# The Japan mode's maps and data

This document covers the maps and datasets behind the Japan mode (`?play=japan`). For each one: what it is,
where it comes from and how to download it, its format, what the build pipeline (`scripts/japan/`) takes from
it, how big it is, its licence and the credit it requires, and what is derived from it. It also says how to
rebuild everything and how to check each step. For the design of the mode, see [japan-mode.md](japan-mode.md).

Every figure below was measured or checked on 2026-12-02. "Measured" means counted on this machine or read from
the server.

## 1. In short

The mode uses four sources, all open, all downloaded once and then used offline:

| What | Source | Downloaded as | All of Japan | Licence | Changes |
|---|---|---|---|---|---|
| Terrain (elevation) | 国土地理院 GSI, 基盤地図情報 DEM10B | a bulk mirror of GeoTIFFs, rendered into GSI's tile format (default); or GSI's own tiles | 4,981 files, 4.6 GB (mirror); or 109,506 tiles, ≈9.5 GB | GSI content terms, PDL1.0 (§3) | rarely (last in January 2024, Iōjima only) |
| Roads, rail, water, land cover, building footprints, place names | OpenStreetMap, Geofabrik extract | `japan-latest.osm.pbf` | 2.59 GB | ODbL 1.0 | daily |
| Surveyed buildings (footprint, height, storeys, use) | MLIT PLATEAU 3D city models | CityGML zips, only their building files are read | 303 municipalities, ≈18 GB read | PDL1.0 (CC BY 4.0 compatible; ODbL allowed) | yearly catalogue; each city every 1–5 years |
| Mobile network cells, for the RAN simulation | OpenCelliD, mirrored as PMTiles on Source Cooperative | `cellid.pmtiles` (the whole world) | 718,843 cells; the file is 560 MB | CC BY-SA 4.0 (§11) | the mirror is a fixed snapshot (June 2024) |

The sea is not a separate dataset: it is where the elevation data has no value.

**What the browser reads.** From these, the pipeline builds one archive, `out/japan.pmtiles` (≈10–12 GB for all
of Japan; 641 MB for central Kansai). The browser reads the folder `out/`:
- the archive;
- its manifest, `japan.json`;
- the picker's `overview.png` and `overview.json`;
- the mobile networks, `cells/index.json` and one JSON file per z10 block (§11).

It requests them at `/japan-data/out/` from the site root. The radio simulation also reads the z14 elevation
tiles themselves, `src/dem/14/<x>/<y>.png` at `/japan-data/src/dem/14/`, when it builds an area
([japan-mode.md](japan-mode.md) §9). `vite build` does not copy any of them. The dev and preview servers serve
them (`vite.config.js`); any other deployment must serve those folders at those paths, with HTTP Range
requests.

## 2. Before you start

- **Node.js 20.19+ or 22.12+.** Vite 8 needs it; the measurements used 22.22.1, and `dem-mirror.mjs` needs the
  ZSTD decoder that Node 22 has.
- **The repository's packages:** `npm ci`. The scripts need the dev dependencies `pngjs`, `pmtiles`,
  `@mapbox/vector-tile` and `pbf`, so do not pass `--omit=dev`.
- **Docker**, usable by your user without sudo. `osm.mjs` runs Planetiler from the image
  `ghcr.io/onthegomap/planetiler:0.11.1`, pulled on first use. Without Docker, see §5.
- **Disk:** ≈60 GB free for all of Japan (§7); a few GB for central Kansai.
- **RAM:** 16 GB for the commands as given (`all.sh`):
  - Planetiler runs with a 6 GB heap;
  - the builder runs 10 workers of ≈0.5–0.8 GB each;
  - `plateau.mjs` uses ≈2 GB.

  With less, pass `--heap=4g` to `osm.mjs` and leave out `--workers`: `build.mjs` then picks one worker per
  ≈0.9 GB of free memory.
- **Network:** ≈26 GB downloaded (elevation mirror 4.6, OSM 2.6, PLATEAU ≈18 read by range requests).
- **Time:** elevation ≈20 min (mirror) or ≈9–10 h (GSI's tile server), OSM ≈15 min, PLATEAU ≈1–1.5 h, building
  ≈1.5 h on 10 workers.

### Rebuilding from scratch

Run from the repository root, in this order. `bash scripts/japan/all.sh` does exactly this.

1. `node scripts/japan/coverage.mjs`: the land list. Every later step needs it.
2. The three downloads, in any order or at the same time:
   - `node scripts/japan/dem-mirror.mjs`, or `fetch-dem.mjs` (§4);
   - `node scripts/japan/osm.mjs --heap=6g`;
   - `node scripts/japan/plateau.mjs` (optional: without it, buildings come from OSM only).
3. `node scripts/japan/build.mjs`: builds every block whose inputs changed, then packs `out/japan.pmtiles` and
   `out/japan.json`. It stops when the OSM tiles are missing, unless you pass `--terrain-only`.
4. `node scripts/japan/overview.mjs`: the picker's relief map and place index. It reads `out/japan.json` and
   `build/*.json`, so run it after every build.
5. `node scripts/japan/cells.mjs`: the mobile networks (§11). It needs none of the steps above;
   `bash scripts/japan/all.sh cells` runs only this step.
6. `npx vite`, then open `/?play=japan`.

### Region names

The scripts take two kinds of region name, and some names exist in both:

- **`--area`** (osm.mjs only) names a Geofabrik extract: hokkaido, tohoku, kanto, chubu, kansai, chugoku, shikoku,
  kyushu.
- **`--region`** (coverage, dem-mirror, fetch-dem, plateau, build) names a box in `src/japan/tiles.js` `REGIONS`:
  japan, kansai (central Kansai), kinki (the area of Geofabrik's kansai extract), kyoto, kanto, tokyo, fuji.
  - For anything else, use `--bbox=w,s,e,n`. An unknown name stops the script.
  - Keep the box inside the OSM extract you build with: blocks past the extract's edge get terrain but no roads
    or buildings.

### Checking each step

`all.sh` stops at the first step that exits with an error. Every download script exits with status 1 when
something failed; run it again until it reports nothing left.

| Step | What a good run ends with |
|---|---|
| coverage | `land z14 tiles: 109506, z10 blocks: 733` |
| dem-mirror | `rendered … tiles`, no `failed` line; a second run reports `0 land tiles to render` |
| fetch-dem | `done: … 0 failed`; a second run reports `0 to download` |
| osm | `wrote …/work/osm-japan.pmtiles` (≈1.4 GB, 112,688 tiles) |
| plateau | `catalogue: 303 municipalities with buildings`, no `incomplete` or `failed` lines |
| build | no `BLOCKS FAILED` line, then `packed … (733 blocks, 109506 z14)` |
| cells | `wrote …/out/cells: 568 z10 blocks, 54.2 MB`; a second run reports `up to date` |

Finally, `out/japan.json` should list 733 `blocks`, the extract and its date under `sources.osm`, and three or
four credit lines under `attribution`.

## 3. The map: projection and tiles

**Projection.** All data is handled in **Web Mercator** (EPSG:3857), using the standard XYZ tile grid
(z/x/y, 256 px tiles, y counted from the north). This is the grid of GSI's tiles and of vector tiles, so nothing
is ever reprojected. The formulas are in `src/japan/tiles.js`.

**Levels.**

| Zoom | Tile size at 35° N | Used for |
|---|---|---|
| 9 | ≈64 km (256 px of ≈250 m) | the land list: one pixel is one zoom-17 tile, 8 × 8 pixels one z14 tile |
| 10 | ≈32 km | the build unit ("block", 16 × 16 z14 tiles) and the coarsest terrain level |
| 11–13 | ≈16 / 8 / 4 km | distant terrain, coarser bands |
| 14 | ≈2.0 km (pixels of ≈7.8 m) | everything: terrain, ground textures, buildings, names |

**Inside a tile.** Coordinates are true metres from the tile's north-west corner, measured at the latitude of the
tile's centre (+x east, +z south). The browser places every tile with one linear map around a floating origin
([japan-mode.md](japan-mode.md) §3).

**Two other grids.** The elevation mirror and PLATEAU come in Japan's **standard grid squares** (標準地域メッシュ,
JIS X 0410). The elevation mirror uses one file per 2nd-order square (5′ × 7.5′, ≈9 × 11 km, a 6-digit code).
PLATEAU uses one file per 3rd-order cell (30″ × 45″, ≈1 km, an 8-digit code such as `52353543`). The scripts
convert between the grids.

**Counts.** Japan's land covers 109,506 z14 tiles, 28,854 z13, 7,886 z12, 2,293 z11 and 733 z10 blocks (measured
by `coverage.mjs`, written to `land-z14.json`).

## 4. Terrain: GSI's 10 m elevation model (DEM10B)

### What it is

GSI (国土地理院, the Geospatial Information Authority of Japan) publishes Japan's national digital elevation
models. The Japan mode uses **基盤地図情報 数値標高モデル DEM10B**:
- a grid of bare-ground heights (buildings and bridges removed), every 0.4″ (≈10 m);
- derived from the contours of the 1:25,000 topographic maps;
- vertical accuracy within 5 m. GSI's [tile table](https://maps.gsi.go.jp/development/hyokochi.html) calls this
  a standard deviation (標高精度（標準偏差）), its [download service](https://service.gsi.go.jp/kiban/app/help/)
  an RMS error;
- covering all of Japan's land without gaps.

**JGD2024 does not apply.** DEM10B is not part of the height revision of 2025-04-01. GSI revised only DEM1A, 5A,
5B and 5C, and leaves DEM10B unchanged 「許容精度の観点から」
([Q&A A3-5](https://www.gsi.go.jp/sokuchikijun/hyoko2024rev-QA.html)).

**It rarely changes.** GSI's 2–3 DEM releases a year are 1 m and 5 m data; DEM10B last changed in January 2024
(Iōjima only) ([update log](https://service.gsi.go.jp/kiban/app/data_update_info/)).

**GSI's other elevation sets.** Coverage and sizes were measured from GSI's tiles; the mode does not need these:

| Set | Tiles | Grid | Accuracy | Covers | Japan, top zoom |
|---|---|---|---|---|---|
| `dem_png` (DEM10B) | zoom 1–14 | 10 m | ≤ 5 m | all land | 109,506 tiles, 9.45 GB |
| `dem5a_png` (DEM5A, airborne laser) | zoom 1–15 | 5 m | ≤ 0.3 m (≤ 2.0 m without ground returns) | ≈86% of land | 368,109 tiles, 30.0 GB |
| `dem5b_png` / `dem5c_png` (photogrammetry) | zoom 1–15 | 5 m | ≤ 0.7 / 1.4 m | small areas | ≈1.1 / 1.3 GB |
| `dem1a_png` (DEM1A, laser) | zoom 1–17 | 1 m | ≤ 0.3 m | ≈72% of land | 4.68 M tiles, ≈320 GB |
| `demgm_png` (global, GMTED2010) | zoom 0–8 | 15″ | — | world | — |

Only about 8% of the land (≈30,800 km²) has nothing finer than 10 m: inland Hokkaido, the Northern Territories,
the Ōu mountains, and lake surfaces.

The mode's terraces come from a ≈15.7 m vertex grid smoothed over ≈22 m, so 10 m data is what it can use. The
radio simulation reads the `dem_png` pixels unsmoothed (≈7.8 m; [coverage-simulation.md](coverage-simulation.md)
§9.2); DEM5A would make it finer where it exists.

### The tile format the pipeline uses

Whichever way the data is obtained, the pipeline works with GSI's elevation tile format
([format](https://maps.gsi.go.jp/development/demtile.html)): `src/dem/14/<x>/<y>.png`, 256 × 256 RGB.

```
x = R·2^16 + G·2^8 + B
h = 0.01·x                 when x < 2^23
h = 0.01·(x − 2^24)        when x > 2^23      (negative heights)
no data                    when x = 2^23      (RGB 128,0,0: the sea)
```

- **Pixel values.** A z14 pixel is ≈7.8 m at 35° N. GSI makes each pixel's value from the 4 nearest DEM points
  by linear interpolation.
- **Below sea level.** Such land exists: −4.9 m at Hachirōgata, −3 m in Kōtō-ku.
- **Text tiles.** GSI's text-format elevation tiles (`/xyz/dem/…`) stopped being updated in October 2024.

### Way 1 (default): the bulk mirror, rendered on all cores

GSI's tile server answers each request in about a second from Europe. It cannot be made faster with more cores,
only with more parallel requests, which would burden GSI's server. The same DEM10B data exists as a bulk mirror:

- **Where:** [Source Cooperative `smartmaps/japan-geotiff-dem`](https://source.coop/smartmaps/japan-geotiff-dem).
  The 10 m files are `https://data.source.coop/smartmaps/japan-geotiff-dem/10/FG-GML-<pppq>-<tu>-dem10b-<date>.tif`.
  Their list, with sizes and MD5s, is `…/10/latest_file_list.csv.gz`: 4,981 files, 4.57 GB.
- **Format:** one GeoTIFF per 2nd-order grid square:
  - 1125 × 750 float32 metres, 0.4″ spacing, EPSG:6668 (JGD2011 latitude/longitude);
  - pixel-is-area georeferencing, with −9999 for no data;
  - ZSTD-compressed, with the floating-point predictor and 512 px tiles.

  `scripts/japan/lib/geotiff.mjs` reads exactly this, using Node's own ZSTD decoder.
- **Download and render:** `node scripts/japan/dem-mirror.mjs [--region=… | --bbox=…] [--workers=N] [--parallel=N]`.
  1. It downloads the files the region needs: 16 at a time, checked against their MD5, about 6 MB/s here, so
     about 12 minutes for all of Japan.
  2. It renders every missing z14 land tile in GSI's PNG encoding, in worker threads on all cores.
  3. Each pixel is the bilinear mean of the 4 nearest 10 m points, on one 0.4″ grid for all of Japan, so tiles
     join seamlessly across grid squares. A pixel has no data where its nearest point has none (GSI's rule,
     found by testing).

  Files and tiles already on disk are kept. The GeoTIFFs stay in `src/dem10b/` (4.6 GB) and may be deleted
  afterwards.
- **Checked against GSI.** `node scripts/japan/dem-mirror.mjs --verify=300` renders tiles GSI already served and
  compares them. 300 tiles across Kinki gave a mean difference of 0.0023 m and a maximum of 0.01 m (GSI's rounding
  step), with no no-data mismatches in 19.7 million pixels. Earlier coastal tests gave the same sea mask on
  763,534 coastal pixels.
- **Licence.** The mirror is a reproduction of 基盤地図情報 made under 測量法に基づく国土地理院長承認（複製）R8JHf51. Its
  README states: 「不特定多数の者が提供を受けることができる状態に置く措置をとるために本製品を複製する場合には、国土地理院の長の承認を得なければなりません」
  (making copies available to the public needs the approval of GSI's Director-General). For personal offline use
  this needs nothing. Before publishing the archive, see Way 2.
- **Provenance.** `dem-mirror.mjs` lists every tile it rendered in `src/dem/14-from-mirror.txt`. While that file
  exists, `build.mjs` adds the mirror's credit to `out/japan.json`.

### Way 2: GSI's own tiles

- **URL template:** `https://cyberjapandata.gsi.go.jp/xyz/dem_png/{z}/{x}/{y}.png`
  ([tile catalogue](https://maps.gsi.go.jp/development/ichiran.html)). A 404 means no data: the tile is all sea.
  No key and no account are needed.
- **Download:** `node scripts/japan/fetch-dem.mjs [--region=… | --bbox=…] [--parallel=N] [--rate=N]`.
  - It downloads every land tile of the 32 km blocks the region touches, plus a one-tile ring.
  - It runs 3 parallel requests by default (`all.sh` used 4), capped at 6 per second.
  - GSI answers each request in about a second, so the rate is ≈3 tiles/s with 3 and ≈3.4 with 4 (measured):
    9–10 hours for all of Japan.
  - Retries back off. An HTTP 403/429 pauses every request for 5 minutes. Files are written atomically, and
    tiles on disk are kept.
- **Politeness.** GSI's terms for its map services
  ([地理院地図 利用規約](https://maps.gsi.go.jp/help/termsofuse.html), §4 免責事項) say:
  「本サービスの正常な運用を妨げ、またはその恐れが生じる程度の負荷をサーバに与える通信に対して、予告なくアクセスの遮断を行う場合があります。」
  Keep the default rate.
- **Why use this way: publishing.** `fetch-dem.mjs --replace-mirror` deletes the tiles listed in
  `14-from-mirror.txt` and downloads them from GSI instead. The values are the same, but tiles served by GSI may
  be republished with a credit.

### The land list

GSI publishes no tile list (`mokuroku.csv.gz`) for any elevation set; all 14 paths tried return 404.
`scripts/japan/coverage.mjs` therefore downloads all 2,070 zoom-9 `dem_png` tiles over Japan's box (1,817 are
404 = sea; 253 have land; 14 MB) and derives the 109,506 land tiles at z14. It is one request per tile, 4 at a
time, ≈4 min.

### What the pipeline does with it

In `scripts/japan/lib/block.mjs`, per 32 km block plus its one-tile ring:
1. **Vertex grid.** Each vertex is the mean of the 4 pixels around a pixel corner (every 2nd pixel, so a
   129 × 129 grid per z14 tile).
2. **Sea and smoothing.** Vertices whose four pixels all have no data are set to −2 m (`SEA_H`, just below the
   0 m band boundary). The grid is smoothed (Gaussian, σ = 1.4 vertices ≈ 22 m), and sea vertices are clamped
   back to −2 m at most.
3. **Coarser levels.** Each coarser level blurs (σ = 1 vertex), keeps every second vertex, and clamps the sea
   the same way.
4. **The water channel.** The sea is drawn into the ground texture's water channel from the no-data pixels,
   with a smooth coastline.
5. **Storage.** Heights are stored as Uint16 `(h + 100) × 10` (0.1 m steps, −100 m to 6,453 m).

### Licence and credit

GSI's elevation tiles are listed under **「2. 基本測量成果以外で出典の記載のみで利用可能なもの」**: not survey
results, usable with a credit, under the 国土地理院コンテンツ利用規約
([terms](https://www.gsi.go.jp/kikakuchousei/kikakuchousei40182.html), revised 2025-11-20). Those terms apply
the 公共データ利用規約 第1.0版 (PDL1.0), which is compatible with CC BY 4.0.

GSI's [Q&A](https://www.gsi.go.jp/LAW/2930-qa.html) covers both ways of using them:
- loading them from GSI's server in real time needs only a credit (Q1-12);
- 地理院タイル that are not survey results may also be copied and used to make maps under the content terms
  (Q1-19: 「「地理院地図」の基本測量成果以外の地理院タイル（白地図、写真等）等については国土地理院コンテンツ利用規約に従って、ご利用いただけます」).

So tiles downloaded from GSI, and an archive built from them, may be published with the credit and the
「加工して作成」 note. No 測量法 (Survey Act) application is needed.

**The credit.** The terms' example is 「地理院タイル（標高タイル（基盤地図情報数値標高モデル））を加工して作成」. The app
shows 「国土地理院 標高タイル（基盤地図情報数値標高モデル DEM10B）を加工して作成」. With mirror tiles present, it adds
the mirror and its approval number (§10).

**The raw download.** The raw GML of the same DEM, from the 基盤地図情報ダウンロードサービス, is a survey result.
Publishing a map derived from it needs a free §30 use approval. The mirror is a copy of that raw data, hence its
own approval (Way 1).

## 5. OpenStreetMap: roads, rail, water, land cover, buildings, names

### What it is

**OpenStreetMap** (OSM) is the open, community-made map of the world. Japan's coverage is broad. Several
government datasets were imported into it, and some PLATEAU heights are being added to its buildings.

For Japan, OSM holds (measured with [taginfo](https://taginfo.geofabrik.de/asia:japan/)):
- 10.7 M road ways and 160 k rail ways;
- 874 k waterways and 1.64 M land-use ways;
- 31.4 M buildings, about 19% of them with a height or level count;
- place names, 57.6% of which carry a hiragana reading (`name:ja-Hira`).

The fixed-asset tax register counts 58.75 M buildings (令和7年度 固定資産の価格等の概要調書, 家屋 58,753,992 棟,
[総務省](https://www.soumu.go.jp/main_sosiki/jichi_zeisei/czaisei/czaisei_seido/ichiran08_r07_02.html)), so OSM
has about half of them, most completely in cities.

### Where to get it

**Geofabrik** cuts OSM into country and regional extracts, rebuilt daily
([index](https://download.geofabrik.de/asia/japan/index.html)):

| Extract | URL |
|---|---|
| All of Japan (2,585,424,641 bytes on 2026-12-02: `japan-261201.osm.pbf`) | `https://download.geofabrik.de/asia/japan/japan-latest.osm.pbf` |
| A region: `hokkaido`, `tohoku`, `kanto`, `chubu`, `kansai`, `chugoku`, `shikoku`, `kyushu` | `https://download.geofabrik.de/asia/japan/<region>/<region>-latest.osm.pbf` |

- **Dated files.** `-latest` redirects to the day's dated file; with curl, use `-L`. Geofabrik keeps dated daily
  files for about a week.
- **Checking a download.** Each file has an `.md5` beside it, valid until Geofabrik rebuilds the file.
- **Change files.** Daily `.osc.gz` files (about 1.5–5 MB each) are under
  `https://download.geofabrik.de/asia/japan/updates/`.
- **Format.** OSM PBF: protocol buffers of nodes, ways, and relations with tags.

`node scripts/japan/osm.mjs [--area=<region>] [--pbf=<file> --name=<name>] [--heap=6g] [--force]` downloads the
extract, then converts it.
- The download is resumable. An interrupted `.part` file is continued with an HTTP Range request, guarded by
  `If-Range`, so a file Geofabrik rebuilt meanwhile starts from zero instead of being spliced.
- The dated file the download came from is recorded in `work/osm-<name>.json` and copied into `out/japan.json`.
- An output newer than the extract is kept unless you pass `--force`, for example after editing
  `planetiler.yml`.
- The default heap is 10 GB for an extract over 1 GB, 4 GB otherwise.

### Conversion: Planetiler to vector tiles

The PBF is turned into **z14 vector tiles** (Mapbox Vector Tile, extent 4096) in one PMTiles file by
[Planetiler](https://github.com/onthegomap/planetiler).
- **The schema:** the custom schema `scripts/japan/planetiler.yml`
  ([reference](https://github.com/onthegomap/planetiler/blob/main/planetiler-custommap/README.md)).
- **The image:** `osm.mjs` runs the release image `ghcr.io/onthegomap/planetiler:0.11.1`. The `latest` tag is an
  unreleased build of the main branch. Our Japan tiles were made with it (`0.12.0-SNAPSHOT`); 0.11.1 gives the
  same Kansai tiles (9,319 tiles, 197 MB).
- **Measured:** Japan in 2 min 40 s (16 threads, `--heap=6g`) → `work/osm-japan.pmtiles`, 1.38 GB, 112,688
  tiles. Kansai took 26 s.
- **Without Docker,** `osm.mjs` downloads the extract and then stops at the Docker step. Run Planetiler's
  single-file launcher (it bundles Java) with the same arguments:

  ```sh
  mkdir -p ~/planetiler && curl -fL https://github.com/onthegomap/planetiler/releases/download/v0.11.1/planetiler_linux_amd64.tar.gz | tar -xz -C ~/planetiler
  ~/planetiler/planetiler generate-custom --schema=scripts/japan/planetiler.yml --osm_path=.cache/japan/src/osm/japan-latest.osm.pbf \
    --output=.cache/japan/work/osm-japan.pmtiles --tmpdir=.cache/japan/work/tmp --nodemap-type=sparsearray --storage=mmap
  ```

**The layers.** They keep the OSM tags the builder reads, plus a few it does not use yet. Some keys are renamed
in the tiles: `building:levels` → `levels`, `tower:type` → `tower`, and `name:ja`, `name:ja-Hira`,
`name:ja_kana`, `name:ja-Latn`, `name:ja_rm` and `name:en` → `name_ja`, `name_hira`, `name_kana`, `name_latn`,
`name_rm` and `name_en`. The buffer is how far past the tile edge features reach, in tile pixels (256 per tile).

| Layer | Buffer | OSM features | Attributes in the tiles |
|---|---|---|---|
| `building` | 24 px (≈190 m) | `building=*` polygons, not `no`, `construction`, `proposed`, `demolished`, `destroyed`, `razed` or `abandoned`, nor `location=underground` | building, height, levels, min_height, amenity, religion, historic, tower, name |
| `landcover` | 12 px | polygons with landuse (forest, grass, meadow, farmland, orchard, residential, commercial, industrial, religious, cemetery, railway, education, quarry…), leisure (park, garden, pitch, golf_course, playground…), natural (wood, scrub, grassland, sand, beach, bare_rock, wetland…), amenity (place_of_worship, school, university, hospital, parking, grave_yard…), historic (castle, palace), tourism (zoo, theme_park), man_made (bridge, pier) | landuse, leisure, natural, amenity, historic, tourism, man_made, religion, parking, building, name |
| `road` | 12 px | `highway=*` lines, except construction, proposed, platform, bus_stop, elevator, corridor, services, rest_area, raceway, escape, via_ferrata, abandoned, razed, disused, sidewalks and crossings; and `highway` = pedestrian, footway, service, residential, unclassified with `area=yes` as polygons | lines: highway, width, lanes, oneway, bridge, tunnel, layer, service, covered, name; polygons: highway, area |
| `rail` | 12 px | railway = rail, light_rail, tram, narrow_gauge, subway, monorail, funicular, preserved | railway, service, usage, tunnel, bridge, layer, location, name |
| `water` | 12 px | polygons: natural = water / bay, waterway = riverbank / dock, landuse = reservoir / basin (not `covered=yes`, not underground); lines: waterway = river, canal, stream, ditch, drain | polygons: natural, water, waterway, landuse, intermittent, name; lines: waterway, width, tunnel, covered, location, intermittent, name |
| `place` | 4 px | OSM nodes: place = city, town, village, suburb, quarter, neighbourhood, hamlet, island, islet, locality; railway = station / halt; natural = peak / volcano. Named place_of_worship, castle and palace areas, as a point inside | place, railway, station, natural, ele, population, capital, wikidata, amenity, religion, historic, area (m²), and the names |

### What the pipeline does with it

In `scripts/japan/lib/block.mjs`, per z14 tile, using the rules of the Kyoto model's `scripts/build-data.mjs`:

**Ground.** Features are rasterised on a 1088 × 1088 mask (≈2 m per pixel, with a 32 px halo), then averaged
into the Kyoto texture channels.

| Texture | Size | Channels |
|---|---|---|
| groundA | 512² (≈3.9 m/px) | water; roads (major 1, mid 0.7, minor 0.43, parking 0.3, path 0.22); rail |
| groundB | 256² | forest; parks and grass; temple, shrine and castle grounds (cemeteries 0.75) |
| groundC | 256² | building contact shade; sand (pitches, beaches, quarries); farmland |

The rules:
- **Road widths.**
  - From `width` when given (2.5–60 m).
  - Otherwise by class: motorway 20 m, trunk 18, primary 16, secondary 13, tertiary 9, unclassified 6,
    residential 4.5, living street 4, service 3.5, links 6–8.
  - `lanes` can only widen a road: lanes × 3.2 m, plus 1.5 m one-way or 4 m two-way, at most 50 m.
  - Pedestrian streets are 4 m and paths 1.6–2.5 m. Highway areas are filled as minor roads. Parking aisles,
    driveways and drive-throughs are left out.
- **Rivers** use `width` when given, else river 18 m, canal 7, stream 3, ditch and drain 2.
- **Left out:**
  - road tunnels (except `tunnel=building_passage`);
  - rail in tunnels, underground or on a negative `layer`, and every `railway=subway` line, even where it runs
    above ground;
  - water in tunnels, underground or `covered=yes`.
- **Bridges** clear the water under them.

**Buildings.** The footprints become oriented boxes. `decompose()` splits L, U and courtyard shapes, as for the
Kyoto temples.
- **Ownership.** Each building belongs to the one tile its centroid falls in, decided exactly in the vector
  tile's integer units. This holds for buildings that reach at most 24 px (≈190 m) past the tile edge. A larger
  one is clipped at the buffer in each tile and can be drawn by both, as two overlapping cut pieces.
- **Heights:** OSM `height` → `building:levels` × 3.0 m (homes), 3.5 m (shops, civic) or 4.4 m (industry) → an
  estimate from the building's use, its footprint and the land use around it.
- **Temples, shrines, castles.** These become the Kyoto heritage buildings, drawn as halls with hip or gable
  roofs, pagodas and gates:
  - every building in religious, place-of-worship, castle or palace grounds (the smallest enclosing grounds
    wins), except flats and dormitories and industrial or storage buildings (warehouses, factories, garages,
    sheds, carports…);
  - anywhere, buildings tagged `building` = temple, shrine, church, chapel, cathedral, monastery, religious,
    pagoda or gate;
  - anywhere, `amenity=place_of_worship` and `historic=castle` buildings over 40 m².

  Houses, offices, shops, schools and hotels in grounds get a plain modern look. Buildings named …天守 or …櫓 in
  castle grounds become tiered towers.

**Names.** Each tile keeps:
- the names of places, islands, stations and peaks mapped as OSM nodes;
- the names of temples, shrines, castles and palaces mapped as named areas.

Each comes with its reading (`name:ja-Hira`, else `name:ja_kana`), rōmaji (`name:ja-Latn`, else `name:ja_rm`) and
English name. The labels and the search use them.

Islands mapped as areas, and temples, shrines and castles mapped only as nodes, are not included yet. In Japan
that leaves out 771 of 926 `place=island` and 4,715 of 5,073 `place=islet` objects, and the nodes among
`amenity=place_of_worship` (42,216 of 79,576) and `historic=castle` (647 of 913) (taginfo, 2026-11-30).

### Licence and credit

OSM data is © OpenStreetMap contributors, under the
[Open Database License 1.0](https://www.openstreetmap.org/copyright). The app shows «Map data © OpenStreetMap
contributors (ODbL 1.0)», linked to the copyright page.

**Before publishing.** The vector tiles and the built archive are a *Derivative Database* of OSM. Putting the
mode on a public site uses it in two ways: the page is a *Produced Work*, and every visitor's browser downloads
tiles of `out/japan.pmtiles` itself. That means:
- **The archive's licence.** It may be offered only under ODbL 1.0 (§4.4 a, c), with a notice saying so.
- **The database or the method.** Recipients must be offered, free of charge, either the whole archive or a
  machine-readable description of how it was made, including any additional contents (§4.6). These scripts are
  that description once they are published (`scripts/japan/`, `planetiler.yml`, `scripts/lib/raster.mjs`,
  `src/japan/tiles.js`), linked next to the OSM credit. The exact inputs must be named too: the dated extract
  (recorded in `out/japan.json`) and the PLATEAU editions (in `src/plateau/index.json`).
- **Added contents** must be compatible with ODbL (§4.4 d). PLATEAU's site policy allows ODbL. For the terrain,
  GSI's own tiles come under PDL1.0 (§4); mirror tiles need GSI's approval first.

## 6. PLATEAU: surveyed buildings

### What it is

[PLATEAU](https://www.mlit.go.jp/plateau/) is the Ministry of Land, Infrastructure, Transport and Tourism's
programme of open 3D city models. Each municipality's model is a **CityGML 2.0** dataset with the i-UR extension.
- Buildings come at LOD0 (footprint or roof edge), LOD1 (block) and, in places, LOD2 (roof shapes).
- Coordinates are in EPSG:6697: JGD2011 latitude, longitude, and orthometric height.

What each building has:
- **A height.** The surveyed `bldg:measuredHeight`. Where it is missing, `plateau.mjs` takes the LOD1 solid's
  height range, else storeys × 3.2 m.
- **Storeys,** for most buildings: `bldg:storeysAboveGround`, ≈78%. Some cities have none, e.g. Hamamatsu 2023.
- **A use code,** for most: `bldg:usage`, ≈86%. About 37% have none, その他 or 不明.

The data comes from aerial surveys and the city-planning base survey (都市計画基礎調査).

**Coverage.** Open building data exists for **303 municipalities** in the current catalogue, about 54.6% of
Japan's residents and roughly 27–30 M buildings. MLIT reports 329 cities modelled by the end of FY2025, with 500
targeted by FY2027. Some large cities have no open buildings yet.

**Editions.** The catalogue gains editions every year, but a city's model is updated only every 1–5 years
([FAQ](https://www.mlit.go.jp/plateau/faq/)). Of the 303 latest building sets, 31 are still FY2020 editions. A
city can have several revisions in one year (Hamamatsu 2023 `_1_` and `_2_`).

**Measured** (run in progress): 26.4 M building records stored so far. Kyoto City alone has 513,815 buildings: 371
MB read in 63 s, 20 MB stored.

### Where to get it

**The catalogue.** It is a dataset at G空間情報センター (the national geospatial data portal):
`https://www.geospatial.jp/ckan/api/3/action/package_show?id=eb3f1d15-e495-4f78-8eba-0da82c0d081f`.
- Its resources are one JSON file per year, `mlit_plateau_3d_<year>.json` (2020–2025).
- Each file has a `data_update` list with one entry per city and edition. Each entry's `metadata` object holds:
  - `PLT:url`: the CityGML zip;
  - `PLT:city`: the name;
  - `PLT:city_code`: the 5-digit code used in the archive and file names;
  - `PLT:name`: the products by theme (`bldg`, `tran`, `luse`, `fld`…);
  - `DPF:municipality_code` (6 digits, with check digit), `DPF:latitude` and `DPF:longitude`.
- The human-readable portal is <https://www.geospatial.jp/ckan/dataset/plateau>.

**The archives.** Each city is one zip, `<code>_<name>_<city|pref>_<year>_citygml_<rev>_op.zip`, at
`https://assets.cms.plateau.reearth.io/assets/…`. Together the zips are ≈1.46 TB (floods, land use, roads,
textures…), but the **building files alone are ≈18.4 GB compressed** (≈348 GB as XML).

**Download.** `node scripts/japan/plateau.mjs [--city=26100,27100] [--region=… | --bbox=…] [--workers=N]`.
`--city` takes 5-digit codes, as in `PLT:city_code`. The script:
1. Picks each municipality's latest edition with buildings: latest year, then highest revision.
2. Reads the zip's **central directory** with HTTP range requests (ZIP64 aware).
3. Fetches only the entries `udx/bldg/<mesh>_bldg_<…>.gml`. Usually there is one per 1 km cell, but some
   archives split a cell into several files holding different buildings, e.g. Shizuoka Prefecture's FY2023
   editions with `…_6697_op.gml` / `…_psc_op.gml` / `…_aas_op.gml` beside `…_6697_aac_op.gml`. The script
   merges them.
4. Inflates and parses them in worker threads.

Finished cities are skipped on the next run. A city with a newer edition, or one read by the first version of the
script whose cells were split, is read again: its old files are deleted first. No registration is needed.

### What is read

From each `<bldg:Building>`:

| Element | Used as |
|---|---|
| `bldg:lod0RoofEdge` or `bldg:lod0FootPrint` (else the first polygon of `bldg:lod1Solid`) | the footprint ring: latitude, longitude, height triples of a `gml:posList` (the height is dropped) |
| `bldg:measuredHeight` | the height; if missing, the LOD1 solid's height range, else storeys × 3.2 m |
| `bldg:storeysAboveGround` | storeys |
| `bldg:usage` | the building type, from the use codes of the 都市計画基礎調査 (list in each archive's `codelists/`) |

How the use codes map to the model's building types:

| Code | Use | Model type |
|---|---|---|
| 411, 415 | 住宅 home, 作業所併用住宅 home with workshop | house (flats when over 330 m²) |
| 412, 414 | 共同住宅 flats, 店舗等併用共同住宅 flats over shops | apartments |
| 401, 402, 403, 404, 413 | 業務 offices, 商業 shops, 宿泊 hotels, 商業系複合 mixed commercial, 店舗等併用住宅 shop with home | commercial |
| 421, 422, 453 | 官公庁 public offices, 文教厚生 schools and hospitals, 防衛 defence | civic |
| 431, 441, 451, 452 | 運輸倉庫 transport and storage, 工場 factories, 農林漁業用 farming and fishing, 供給処理 utilities | industrial |
| 454, 461, other | その他 other, 不明 unknown | from footprint size: over 2,500 m² industrial, over 330 m² flats, else house |

### What the pipeline does with it

`plateau.mjs` writes one file per cell and city, `src/plateau/<mesh>/<city code>.bin` (format in §7). For each
z14 tile, `block.mjs` then:
1. Reads the cells around the tile and converts the footprints to tile metres.
2. Draws them on an id mask over the 2 m grid.
3. **Replaces OSM buildings that PLATEAU covers:** an OSM footprint 30% or more under PLATEAU footprints is
   dropped.
4. Keeps OSM temples, shrines, pagodas and gates in their OSM shape and kind, giving them the surveyed height
   found under them. A PLATEAU building inside such a footprint is not drawn twice.
5. Keeps OSM buildings that PLATEAU does not cover; these are often newer.
6. Makes PLATEAU buildings inside temple, shrine, castle or palace grounds heritage buildings, except use codes
   411 住宅, 412 共同住宅, 414 店舗等併用共同住宅, 431 運輸倉庫 and 441 工場.

In the central Kyoto block, 443,460 PLATEAU buildings replaced 421,275 OSM ones. Each building record says where
its height came from: surveyed, OSM, or estimated.

### Licence and credit

PLATEAU is published under PDL1.0, compatible with CC BY 4.0. The site policy also allows use under ODC-BY or
ODbL. Commercial use and derived data are allowed with attribution. The [FAQ](https://www.mlit.go.jp/plateau/faq/)
answers 「手続き不要です」 (no procedure needed) ([site policy](https://www.mlit.go.jp/plateau/site-policy/)). The site
policy notes that some content may be restricted by other laws, naming the Survey Act rules for public-survey
results (3.(2)). Copyright of each city's model is with that municipality.

The credit follows the policy's example for edited content:
「3D都市モデル（Project PLATEAU）」（国土交通省）（https://www.geospatial.jp/ckan/dataset/plateau）を加工して作成. The app shows it
when the archive contains PLATEAU buildings.

## 7. What the pipeline writes (the data folder)

**The folder.** Everything lives in one data folder: `.cache/japan/` by default, or the folder named by the
`JAPAN_DATA` environment variable. Use an absolute path, and set it both for the scripts and for the Vite server
(`JAPAN_DATA=/mnt/big/japan npx vite`): both resolve a relative path from the current directory. The folder is
git-ignored, outside `public/`, and not watched by Vite.

| Path | Made by | Contents | Format | All of Japan |
|---|---|---|---|---|
| `land-z14.json` | coverage | the 109,506 land z14 tiles and the 733 blocks | JSON `{count, blocks, tiles: [[x, y], …]}` | 1.4 MB |
| `src/dem/9/<x>/<y>.png` | coverage | GSI zoom-9 elevation tiles (empty file = sea) | GSI PNG (§4) | 14 MB |
| `src/dem10b/*.tif` | dem-mirror | the 10 m mirror (may be deleted after rendering) | GeoTIFF (§4) | 4.6 GB |
| `src/dem/14/<x>/<y>.png` | dem-mirror or fetch-dem | z14 elevation tiles | GSI PNG | ≈9.5 GB |
| `src/dem/14-from-mirror.txt` | dem-mirror | the tiles rendered from the mirror, `x,y` per line | text | ≈1.3 MB |
| `src/osm/japan-latest.osm.pbf` (+ `.source`) | osm | the Geofabrik extract (and the dated URL it came from) | OSM PBF | 2.6 GB |
| `work/osm-<name>.pmtiles` (+ `.json`) | osm (Planetiler) | z14 vector tiles, layers of §5 (and what they were made from) | PMTiles v3, MVT, gzip | 1.4 GB |
| `src/plateau/<mesh>/<city>.bin` | plateau | the buildings of one cell and city | gzip; per building: f32 height (m), u8 storeys, u16 use code, u16 point count, then points as i32 (lon − cell west)·10⁷, i32 (lat − cell south)·10⁷ | ≈1.3 GB |
| `src/plateau/index.json` | plateau | the cities read: edition, archive, files, cells, buildings | JSON | ≈0.4 MB |
| `build/10-<x>-<y>.bin` + `.json` | build | one block's tile packages, concatenated, and its index and stamp | gzip packages; JSON | ≈11 GB |
| `out/japan.pmtiles` | build | every tile package | PMTiles v3, tile type 0 (custom), gzip | ≈10–12 GB |
| `out/japan.json` | build | manifest: built blocks, bounds, counts, sources (dated OSM extract), credits | JSON | small |
| `out/overview.png`, `overview.json` | overview | the picker's shaded relief of Japan (2944 × 2880, ≈1 km/px) and the place index | PNG; JSON | 0.7 MB + a few MB |
| `cells-src/cellid.pmtiles` | cells | the OpenCelliD mirror, the whole world (§11) | PMTiles v3, MVT | 560 MB |
| `cells-src/japan-raw.json` | cells | every MCC 440/441 row over Japan, as read (cache) | JSON `{fields, rows}` | 67 MB |
| `out/cells/index.json`, `out/cells/10/<x>/<y>.json` | cells | masts and antennas: the index and one file per z10 block (§11) | JSON | 12 kB + 54 MB (568 blocks) |

**Keep `build/`.** Every `build.mjs` run repacks the archive from these files, and `overview.mjs` reads the
`.json` indexes. Deleting `build/` means rebuilding everything.

**Disk.** Plan for ≈60 GB free for all of Japan:
- sources take ≈20 GB (elevation 9.5 + mirror 4.6, OSM extract 2.6, OSM tiles 1.4, PLATEAU ≈1.3);
- Planetiler needs ≈10 GB of temporary space under `work/tmp` while it runs;
- the built output is ≈11 GB in `build/` plus ≈11 GB for the archive;
- a rebuild writes the new archive beside the old one (`japan.pmtiles.part`) before replacing it.

**Rebuilding.** A block is rebuilt when its stamp changes. The stamp records:
- the package format version (5);
- a hash of the builder's code;
- the number of z14 elevation tiles on disk in the block and its ring (not their contents);
- the name and time of the OSM vector tiles (`work/osm-<name>.pmtiles`);
- the names, sizes and times of the PLATEAU files in the block's cells.

Changed elevation tiles with the same count are not seen: use `build.mjs --force` (all blocks) or delete the
affected `build/10-<x>-<y>.json`.

### The tile package ('JPN1')

Each tile in `out/japan.pmtiles` is one gzip-compressed package. Its source is `pack()` in
`scripts/japan/lib/block.mjs`; the reader is `unpack()` in `src/japan/worker.js`.

```
'JPN1' | u32 LE header length | JSON header {v: 1, z, x, y, n: 129, m: tile size in metres, counts,
sections: {name: [offset, length]}} | padding to 4 bytes | sections
```

Offsets count from the start of the uncompressed package. Each section is 4-byte aligned, and all binary numbers
are little-endian. The archive's format version (5) is in `out/japan.json`.

| Section | Levels | Contents | Mean size (Kansai, uncompressed) |
|---|---|---|---|
| `dem` | all | Uint16 129 × 129, `(h + 100) × 10`; edges shared exactly with the neighbours | 32.5 KB |
| `gA`, `gB`, `gC` | all | ground textures as RGB PNG: 512² / 256² / 256² at z14; 256² / 128² / 128² at z10–13 | 46 + 7 + 10 KB at z14 |
| `bld` | z14 | 12 B per building box: u16 (x + 256)·16, u16 (z + 256)·16, u16 w·20, u16 d·20, u16 h·20, u8 angle (0–π), u8 type (3 bits), roof (2 bits) and height source (2 bits: surveyed, OSM, estimated); largest first | 11 KB |
| `her` | z14 | temple, shrine and castle buildings: 11 × f32 each (`src/world/heritage.js` record) | 0.2 KB |
| `lbl` | z14 | names: `[kind, x, z, name, hiragana, rōmaji, English, rank]` | 0.5 KB |

Mean package sizes (gzip): z14 91 KB, z13 54 KB, z12 65 KB, z11 77 KB, z10 96 KB.

The archive follows the [PMTiles v3 spec](https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md): one
file, clustered, with leaf directories. The writer, `scripts/japan/lib/pmtiles-writer.mjs`, is tested against the
`pmtiles` reader. The dev and preview servers serve the folder at `/japan-data/` with HTTP Range and an ETag
(`vite.config.js`), so an open page notices a rebuilt archive.

## 8. Keeping the data current

| Source | Changes | To refresh |
|---|---|---|
| Elevation | DEM10B rarely (small islands; last in January 2024). The 2–3 releases a year are 1 m / 5 m data, not used | delete the affected `src/dem/14` tiles and run `dem-mirror.mjs` or `fetch-dem.mjs` again, then `build.mjs --force` |
| OpenStreetMap | daily | delete `src/osm/japan-latest.osm.pbf`, run `osm.mjs`; every block rebuilds (≈1.5 h) |
| PLATEAU | new editions and cities | run `plateau.mjs` again: newer editions replace the old files; only the blocks whose cells changed rebuild |

Then `build.mjs` and `overview.mjs`.

`bash scripts/japan/all.sh` runs every step in order. Downloads skip what is on disk, and blocks whose inputs did
not change are not rebuilt. Every run still re-derives the land list, fetches the PLATEAU catalogue, and rewrites
the whole archive (with room needed for a second copy) and the overview.

### When a source is down or has changed

- **GSI.** Failed tiles are left for the next run. Repeated `HTTP 403`/`429 … all requests pause` lines mean
  GSI is limiting you: stop, and continue later or with `--rate=3`. If the tile URL or encoding changes, check
  `dem_png` in [GSI's tile list](https://maps.gsi.go.jp/development/ichiran.html).
- **The elevation mirror.** If it is gone, use `fetch-dem.mjs` (Way 2). A file whose MD5 does not match is not
  kept.
- **Geofabrik.** The download retries for about two hours, then stops; run it again later, and the `.part` file
  is resumed. Or get the same extract elsewhere and pass it with `--pbf=<file> --name=japan`.
- **PLATEAU.** A city whose archive cannot be read is skipped with a warning and tried again on the next run. If
  the script reports `catalogue: 0 municipalities`, the catalogue's id or its fields (`PLT:url`,
  `PLT:name.bldg`) changed: look up the current dataset at <https://www.geospatial.jp/ckan/dataset/plateau>.
- **Planetiler.** If a newer image rejects the schema, stay on the pinned release.

## 9. Alternatives considered (not used now)

| Data | What it offers | Why not (now) | Where |
|---|---|---|---|
| GSI DEM5A / DEM1A | 5 m / 1 m laser terrain | 30 / 320 GB as tiles, and finer than the terraces can show; the radio model could use 5 m later (the mirror has `5/` and `1/` too) | `…/xyz/dem5a_png/…`, `…/xyz/dem1a_png/…` |
| 基盤地図情報 DEM download | the raw 1 m / 5 m / 10 m DEM as GML (JPGIS) | needs an account; 2 GB per batch; a survey result (§30 approval to publish derived maps) | <https://service.gsi.go.jp/kiban/> |
| Mapterhorn | GSI-derived Terrarium WebP tiles under its own §30 approval | ≈16.5 GB for z13–14 over Japan; a 512 px tile scheme | <https://mapterhorn.com/data-access/> |
| Copernicus GLO-30, JAXA AW3D30 | global 30 m models | surface models (trees and buildings included), much coarser | <https://registry.opendata.aws/copernicus-dem/> |
| Overture Maps buildings | 54.75 M footprints for Japan (OSM + Microsoft + others), 9.3% with a height | only the last two releases stay online; mostly OSM where it matters; a good later fill-in for rural areas | <https://docs.overturemaps.org/guides/buildings/> |
| Microsoft Global ML Building Footprints | machine-detected footprints, 203 Japan files ≈3 GB, CDLA Permissive 2.0 (ODbL until March 2026) | no heights in Japan | <https://github.com/microsoft/GlobalMLBuildingFootprints> |
| Google Open Buildings | — | does not cover Japan | — |
| GSI 最適化ベクトルタイル (`optimal_bvmap`) | all Japan as one 16.9 GB PMTiles: building outlines (普通 / 堅ろう / 高層 classes), roads, rail, water, kanji labels | a trial release (GSI may make it a survey result); buildings only at z16; no readings, no land cover | <https://github.com/gsi-cyberjapan/optimal_bvmap> |
| 基盤地図情報 建築物の外周線 | nationwide surveyed outlines | no heights; needs an account | <https://www.gsi.go.jp/kiban/> |
| 3次元電子国土基本図 | nationwide building heights (from 2026, all Japan by FY2028) | paid | GSI |
| Flateau | PLATEAU merged as GeoParquet (CC BY 4.0) | covers 211 cities as of 2024; reading PLATEAU directly is current | <https://github.com/pacificspatial/flateau> |
| Prefectural LiDAR (Hyogo, Tokyo, Shizuoka, Yamanashi…) | surface models for building heights outside PLATEAU | hundreds of GB to TB each; Hyogo's 1 m DSM dates from 2010–2018, in JGD2000 | prefectural open-data portals |
| 国土数値情報 N13 roads, N02 rail, L03-b land use, N03 boundaries | road width classes, authoritative rail, 100 m land use, administrative areas (CC BY 4.0) | OSM is enough for now; useful fill-ins (width classes, land use where OSM has none) | <https://nlftp.mlit.go.jp/ksj/> |
| 国土数値情報 W05 rivers, C23 coastline | rivers, coastline | old (W05 2006–2009, C23 2006), non-commercial use only (非商用) | <https://nlftp.mlit.go.jp/ksj/> |
| OSM coastline / water polygons | the sea as polygons | the elevation data's no-data pixels give the sea for free | <https://osmdata.openstreetmap.de/> |
| Protomaps basemap | a ready vector basemap (Japan ≈2.6 GB at z0–15) | its own schema, no readings; we need the Kyoto rules' tags | <https://docs.protomaps.com/> |
| Japan Post postcodes, デジタル庁 address registry | kana readings of every town and district | for a richer offline search later | <https://www.post.japanpost.jp/service/search/zipcode/download/utf-zip.html> |

## 10. Credits to show

The app shows the credits from `out/japan.json` in its bottom-right corner, on both the map and the 3D view:

- 国土地理院 標高タイル（基盤地図情報数値標高モデル DEM10B）を加工して作成
- 基盤地図情報 数値標高モデル（国土地理院）: Source Cooperative smartmaps/japan-geotiff-dem（測量法に基づく国土地理院長承認（複製）R8JHf51）, while tiles rendered from the mirror are present
- Map data © OpenStreetMap contributors (ODbL 1.0), linked to <https://www.openstreetmap.org/copyright>
- 「3D都市モデル（Project PLATEAU）」（国土交通省）（https://www.geospatial.jp/ckan/dataset/plateau）を加工して作成, when PLATEAU buildings are present
- Cell tower data from OpenCellID, licensed under CC BY-SA 4.0, linked to <https://opencellid.org> and the licence, with the change made, when the mobile networks are shown (§11)

For publishing beyond personal use, see §4 (elevation), §5 (OSM obligations) and [japan-mode.md](japan-mode.md) §5.

## 11. OpenCelliD: the mobile networks (RAN simulation)

### What it is

[OpenCelliD](https://opencellid.org) is a crowd-sourced database of mobile network cells, started in 2008 and
run by Unwired Labs since 2017. Phones with contributing apps report the cells they see together with their own
GPS position. For each cell the database keeps the network (MCC, MNC), the radio (GSM, UMTS, LTE, NR), the area
code (TAC), the cell identity (LTE: ECI = eNodeB × 256 + local cell id), the PCI, the number of reports
(`samples`), the times of the first and last report, and a position: **the average of the reports' positions**,
i.e. the centre of the area the cell serves, not its mast.

It has **no frequency, antenna direction, height or power** (`averageSignal` is empty). Japan publishes no open
list of mast positions; the MIC licence database gives only the municipality. Masts and antenna directions are
therefore estimated from the cell centres, with the Kyoto model's rules
([coverage-simulation.md](coverage-simulation.md) §2.1). Only cells that contributors happened to see are in it:
coverage is thinner in the countryside (below). The mode reads the masts per simulation area, around the view
([japan-mode.md](japan-mode.md) §9; the simulation on them: [coverage-simulation.md](coverage-simulation.md) §9).

### Where to get it

**The mirror** (default, no account): Source Cooperative's
[`smartmaps/opencellid`](https://source.coop/smartmaps/opencellid), published by the UN Smart Maps Group on
15 June 2024 from OpenCelliD's full export (`cell_towers.csv.gz`):
- one file, <https://data.source.coop/smartmaps/opencellid/cellid.pmtiles>, 559,569,057 bytes;
- PMTiles v3 made with tippecanoe 2.28.0: one point layer `a`, z0–14, 4,835,586 cells worldwide. Lower zooms
  drop points; **z14 keeps every cell**, and it is the level that is read;
- fields: `mcc`, `net` (MNC), `radio`, `area` (TAC), `cell`, `unit` (PCI), `samples`, `created`, `updated`,
  `range`, `changeable`, `averageSignal`.

The Kyoto model reads the same file over HTTP range requests (`scripts/fetch-cells.mjs`). The Japan step downloads
it once with `curl` (resumable, into `cellid.pmtiles.part`) to `<data>/cells-src/` and reads it locally.

**Snapshot.** The latest report over Japan is dated **2024-06-14** (2024-06-10 inside the Kyoto model's box).

**Newer data.** OpenCelliD's own [downloads](https://www.opencellid.org/downloads.php) (per country, the same
columns) need a free API key. Japan's networks have changed since 2024 (more 5G), so a newer export would be
worth reading the same way.

### What is read

`node scripts/japan/cells.mjs` visits only the tiles that exist over the box 122.5–154.5° E, 20–46° N
(38,445 z14 tiles, ≈12 s) and keeps every cell of MCC 440 and 441, in the Kyoto script's order (tiles by x, then
y). The rows are cached in `cells-src/japan-raw.json`.

**Tile-edge copies.** A vector tile also carries copies of the points just outside it (tippecanoe's tile
buffer), so a cell near a tile edge is in two to four tiles. Of the 776,556 rows read, 57,713 are such copies:
each row records whether it lies inside its own tile, and only those are used, which gives each of the 718,843
cells exactly once. The Kyoto script reads the copies too (771 of its 8,301 rows); it keeps them for now so that
the Kyoto model's numbers do not change. `cells.mjs --keep-copies` reads like the Kyoto script, for comparisons.

**Operators.** The Kyoto model's table, MCC 440 only:

| Operator | MNC | LTE cells | 5G (NR) cells | 3G cells (not used) |
|---|---|---|---|---|
| NTT docomo | 10 | 173,183 | 50 | 36,764 |
| au (KDDI) | 51, 53, 54, 50, 5, 52 | 177,880 | 1,233 | 76 |
| SoftBank | 20, 0 | 153,781 | 9,335 | 31,604 |
| Rakuten Mobile | 11 | 132,766 | 688 | 682 |

Not mapped: 673 LTE cells of MCC 441 (all MNC 00) and 128 of other MCC 440 networks (440-02: 119; 440-04,
440-19, 440-110, 440-01: 9). As in Kyoto, only LTE and NR cells enter the reconstruction; 3G cells are only
counted.

### What the pipeline does with it

**Reconstruction.** The code is shared with the Kyoto model (`scripts/lib/cells-recon.mjs`), with the same rules
and thresholds ([coverage-simulation.md](coverage-simulation.md) §2.1). Positions are Web Mercator metres
(`src/japan/tiles.js`). Every distance compared with a threshold (450, 900, 420, 120, 300 and 20, 350, 25 m) or
written as metres is the Mercator distance × cos φ at the two points' mean latitude. Bearings need no correction,
as Mercator is conformal.

The searches between masts, sectors and 5G cells use spatial grids. They visit candidates in the original loops'
order with the same strict comparisons, so the result is identical to the plain O(n²) loops. This was checked:
- `node scripts/fetch-cells.mjs` reproduces `public/data/cells.json` byte for byte, with the grids and with
  `--brute`;
- `node scripts/japan/cells.mjs --region=kinki --check`: 157,802 cells, 65,844 masts, identical output (the
  loops took 6 min); likewise Kantō (257,193 cells with the tile-edge copies, 66,659 masts);
- the original script's code, unchanged, run on the Kinki cells in Mercator metres with k = 1, writes the same
  bytes as the shared code.

All of Japan takes ≈10 s with the grids; the loops would take hours.

**Result** (all of Japan):

| Operator | Masts | Antennas | Masts with 1 / 2 / 3 / 4 / 5 / 6 antennas | Azimuth known | Fed by several eNodeBs |
|---|---|---|---|---|---|
| NTT docomo | 68,897 | 104,173 | 47,483 / 11,895 / 6,522 / 2,188 / 557 / 165 | 53% | 8,230 |
| au (KDDI) | 82,528 | 120,610 | 60,748 / 11,568 / 6,374 / 2,491 / 851 / 300 | 46% | 12,379 |
| SoftBank | 76,871 | 109,352 | 59,587 / 8,322 / 5,279 / 2,354 / 819 / 299 | 42% | 12,023 |
| Rakuten Mobile | 75,994 | 118,480 | 50,615 / 12,103 / 11,716 / 1,206 / 186 / 66 | 55% | 5,577 |

Other figures:
- 9,806 of 11,306 5G cells joined an LTE sector within 350 m.
- Sector centres lie a median 162 m from their mast (3+ antenna masts; Kyoto 157 m).
- The nearest mast of the same operator is a median 279–459 m away, 90% within ≈1 km, at most 62 km
  (islands).

**Thinner data in the countryside.** In the cities a third of the masts were seen with a single antenna, as in
Kyoto: 36% in the Kyoto box, 31% in Tokyo's 23 wards and in Osaka. Over all of Japan it is 72%, because rural
cells have few reports (median 27, against 120 for masts with several antennas). Kyoto's thresholds were tuned
on a city, where cell centres lie 100–300 m from the mast. Rural cell centres lie further out, so a rural mast
can come out as several single-antenna masts: 104,199 single-antenna masts share an eNodeB with another mast
within 1.5 km (some of those are real remote radio heads). Single antennas have no azimuth and are simulated
as omnidirectional.

**Against the Kyoto model** (inside its box, `public/data/cells.json`: 1,765 masts). Each comparison changes one
thing; "matched" means a mast of the same operator within 50 m:

| Compared | Matched | Not matched, and why |
|---|---|---|
| Kyoto's own cells, in Mercator with cos φ, against Kyoto | 99.0% | 18: the metric differs by 0.1–0.3% (sphere and Mercator against Kyoto's local ellipsoidal metres), which tips a few threshold decisions; 1,740 masts are within 1 m |
| the same without the tile-edge copies | 98.4% | 28: cells no longer counted twice |
| all of Japan, the masts inside the box, against the box alone | 97.8% | 39, all at the edge: 37 fed by an eNodeB with cells outside the box, 2 within 900 m of the edge |
| all of Japan against Kyoto | 95.4% | 81 = all of the above |

Masts in the box: Kyoto 405 / 333 / 697 / 330 (docomo / au / SoftBank / Rakuten), all of Japan 394 / 336 / 688 /
320.

### The files

`<data>/out/cells/` (served at `/japan-data/out/cells/`):

**`index.json`**:

```
{ version: 1, source: 'OpenCelliD', license: 'CC BY-SA 4.0', url, mirror, attribution, licenseUrl, changes,
  snapshot: '2024-06-14', zoom: 10, stamp,
  operators: [{key, name, ja}] ×4 (docomo, au, softbank, rakuten: the index is the `op` field),
  cells: {lte: [4], nr: [4], legacy: [4]},      cells per operator
  totals: {sites: [4], sectors: [4]},           masts and antennas per operator
  siteFields, sectorFields,                     the column names below
  blocks: {'<x>/<y>': [masts, antennas]} }      every z10 block that has a mast
```

**`10/<x>/<y>.json`**, one z10 block (Web Mercator, as `src/japan/tiles.js`). A mast belongs to the block that
holds its position; its antennas, eNodeBs, cell identities and measured cells go with it. Every index is local to
the file. 568 blocks: median 20 kB, largest 5.0 MB (central Tokyo; 1.3 MB gzipped).

```
{ sites:       [[lon, lat, op, enb, sector0, nsec, tac, nn]],
  sectors:     [[site, az, offset, layers, nr, cells, samples, updated, key]],
  siteEnbs:    [[eNodeB, …]],      per site
  sectorCells: [[ECI, …]],         per sector
  observed:    [[lon, lat, sector]] }
```

| Field | Meaning |
|---|---|
| `lon`, `lat` | the mast: WGS84 degrees, 6 decimals |
| `op` | operator, index into `operators` |
| `enb` | the first eNodeB of the mast; `siteEnbs` lists all of them |
| `sector0`, `nsec` | the mast's antennas: `sectors[sector0 … sector0 + nsec − 1]` |
| `tac` | tracking area code of its first cell (display only) |
| `nn` | metres to the nearest other mast of the same operator (−1: none) |
| `site` | the antenna's mast, index into `sites` |
| `az` | azimuth in degrees from north, clockwise; −1 unknown (a mast's only antenna, or its centre within 25 m of the mast) |
| `offset` | metres from the mast to the antenna's measured centre |
| `layers` | carriers (bands) seen on the antenna |
| `nr` | 5G cells attached to it |
| `cells` | its LTE cells; `sectorCells` lists their ECIs |
| `samples` | reports of its cells |
| `updated` | last report, YYYYMM |
| `key` | the operator's sector number (docomo LCID & 15, au LCID mod 10, SoftBank LCID mod 50, Rakuten LCID) |
| `observed` | measured centres of the antenna's cells with 3 or more reports, for checking the simulation |

These are the fields of the Kyoto model's `public/data/cells.json`, except that the mast is in degrees (Kyoto:
model metres `x`, `z`), `nn` is added, and the indices are per block.

### Licence and credit

The data is under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), for API results, downloads
and daily changes alike. OpenCelliD's [attribution page](https://docs.opencellid.org/docs/attribution) asks for:
- a credit beside the map, with links to the source and the licence, such as «Cell tower data from OpenCellID,
  licensed under CC BY-SA 4.0»;
- a description of the changes made next to it. Here: masts and antenna directions estimated from the measured
  cell centres.

`index.json` carries both. The files in `out/cells/` are adapted material: sharing them means sharing them under
CC BY-SA 4.0 too.
