# 京都 Kyoto model

A 3D "white model" of Kyoto in the browser (three.js), built from open geodata. It began as a map for
learners of Japanese and is now mainly a **mobile-network (RAN) propagation visualizer**.

- **Kyoto** (`?play=kyoto`): the 14.6 × 12.2 km Kyoto basin with terraced terrain, white buildings, real temple
  footprints, places with study cards, live timetable-driven trains, day/night and seasons. Press <kbd>C</kbd> for
  the mobile network: 1,765 masts of docomo, au, SoftBank and Rakuten, with a GPU coverage simulation over
  surveyed buildings and 5 m terrain.
- **Japan** (`?play=japan`) and **United States** (`?play=usa`): any area as a white model, streamed from a local
  data folder you build once. Japan has the mobile network too.
- **Propagation lab** (`?play=lab`), **equation sandbox** and **model reference**: the simulation checked against
  exact and ITU-R/3GPP reference models in synthetic worlds.

The hills are drawn as steps, like a card model. The elevation data is smooth, and the radio simulation uses it
as it is ([docs/terrain.md](docs/terrain.md)).

## Quick start

Needs Node.js 20.19+ or 22.12+.

```bash
npm install
npm run dev            # http://localhost:5173 opens the main menu
```

The code runs straight away, but **the maps are not in the repository**. They are built from the sources below.
Until you build them, Kyoto opens empty and the Japan and USA areas have nothing to load. The lab, sandbox and
reference need no data.

## Data sources

All open data, downloaded once and cached in `.cache/` (git-ignored).

| What | Source | Used by | Licence |
|---|---|---|---|
| Roads, rail, water, land cover, building footprints, names | [OpenStreetMap](https://www.openstreetmap.org), [Geofabrik](https://download.geofabrik.de) extracts | all maps | ODbL 1.0 |
| Elevation, Japan | 国土地理院 GSI: DEM10B and DEM5A (5 m laser survey) tiles | Kyoto, Japan | GSI terms, PDL 1.0 |
| Surveyed buildings (height, storeys, use) | MLIT [PLATEAU](https://www.mlit.go.jp/plateau/) 3D city models (CityGML) | Kyoto, Japan | PDL 1.0 (CC BY 4.0 compatible) |
| Mobile network cells | [OpenCelliD](https://opencellid.org), June 2024 snapshot mirrored on Source Cooperative | Kyoto, Japan | CC BY-SA 4.0 |
| Subway timetables | 京都市交通局 (Kyoto City Transportation Bureau) open data, CSV | Kyoto | no licence stated: ask before publishing |
| Place photos and card text | Wikimedia Commons and Wikipedia | Kyoto | per photo, credited on the card |
| Elevation, US | Mapterhorn (USGS 3DEP; Copernicus GLO-30 where 3DEP has none) | USA | public domain / Copernicus |
| Buildings, US | Overture Maps | USA | ODbL (parts CC BY 4.0) |
| Land outline, US | U.S. Census Bureau state outlines | USA | public domain |

Mast positions are estimates. OpenCelliD is crowd-sourced, Japan publishes no mast coordinates, and bands,
heights and tilts are assumed ([docs/coverage-simulation.md](docs/coverage-simulation.md)).

The photos in `public/photos/` are committed. Everything else is built by the steps below.

## Building the data

### Kyoto (~0.7 GB download, no extra tools)

Writes about 22 MB to `public/data/`. Run from the repository root, in this order:

```bash
mkdir -p .cache/pbf && curl -L -o .cache/pbf/kansai.osm.pbf \
  https://download.geofabrik.de/asia/japan/kansai-latest.osm.pbf   # OSM, Kansai (~340 MB)
node scripts/fetch-data.mjs --dem    # GSI 10 m elevation tiles
npm run data:pbf                     # OSM → terrain, land cover, city, heritage halls, trees, streets
node scripts/fetch-dem5.mjs          # GSI 5 m elevation (radio simulation)
node scripts/fetch-plateau.mjs       # PLATEAU building heights and use (needs data:pbf first)
node scripts/fetch-cells.mjs         # OpenCelliD masts and antennas
node scripts/fetch-wiki.mjs          # place cards: Wikipedia text, Wikimedia photos and credits
npm run data:timetables              # Kyoto subway timetables
npm run data:rail                    # train routes and timetables → rail.json
```

### Japan (hours, tens of GB)

Needs Docker (Planetiler), 16 GB RAM, and about 60 GB of disk for all of Japan (a few GB for one region).
Output goes to `.cache/japan/`. Set `JAPAN_DATA` to use another disk.

```bash
bash scripts/japan/all.sh            # every step in order; skips what is already done
```

Steps, regions such as `--region=kansai`, and timings are in [docs/japan-data.md](docs/japan-data.md).

### United States (days, ~60 GB download)

Needs Docker and Python 3 with numpy and Pillow (DuckDB is installed into a venv by the script). Output goes to `.cache/usa/` (or `USA_DATA`). You can build a few states first:

```bash
bash scripts/usa/more.sh CO CA       # these states, then the area map
node scripts/usa/build.mjs --status  # what is built, and how long the rest would take
bash scripts/usa/all.sh              # everything
```

Details are in [docs/usa-data.md](docs/usa-data.md).

## Documentation

- [docs/kyoto-model.md](docs/kyoto-model.md): features, keys and URL options, performance, how the Kyoto data
  is built, train timetable accuracy, code map, dev checks
- [docs/coverage-simulation.md](docs/coverage-simulation.md): the radio simulation, its assumptions and
  calibration
- [docs/propagation-validation.md](docs/propagation-validation.md) and
  [docs/propagation-findings.md](docs/propagation-findings.md): what the lab found and what changed
- [docs/japan-mode.md](docs/japan-mode.md), [docs/japan-data.md](docs/japan-data.md),
  [docs/usa-data.md](docs/usa-data.md): the Japan and US modes and their data
- [docs/terrain.md](docs/terrain.md): why the hills are stepped

## Credits

Map data © OpenStreetMap contributors (ODbL). Elevation: 国土地理院 GSI. Buildings: PLATEAU © MLIT and the
municipalities. Mobile network: © OpenCelliD contributors (CC BY-SA 4.0). Subway timetables: 京都市交通局.
Photos: Wikimedia Commons, each credited with its author and licence on its place card. US: USGS 3DEP,
Copernicus GLO-30, Overture Maps, U.S. Census Bureau.
