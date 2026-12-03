# 京都 Kyoto model

Kyoto as an architectural white model, rendered in three.js: a simplified but geographically faithful 3D
map of the Kyoto basin (14.6 × 12.2 km, from Arashiyama to Ginkaku-ji, from Kamigamo Shrine to Fushimi
Inari). Built to show learners of Japanese what is interesting in Kyoto, and to teach the Japanese behind
every name.

- **The model.** The terrain is cut from real elevation data into stacked contour layers, like a site model
  made of card. The city is made of white massing blocks and gabled houses. Temples, shrines, the castle
  and the palace use their real footprints, shown as wood-toned halls with deep eaves. The model also has
  pagodas, trees, rivers and bridges.
- **Places.** Each curated place (temples, shrines, districts, streets, nature, landmarks, museums) has a
  study card. The card gives a photo (Wikimedia Commons, credited), the name with furigana and a
  kanji-by-kanji breakdown, a short history, links to the English and Japanese Wikipedia articles and the
  official site, an example sentence with furigana, a translation you reveal, vocabulary with audio (Web
  Speech, `ja-JP`), and the first sentence of the Japanese Wikipedia article as reading practice (it usually
  gives the name's reading in brackets).
- **Stamp book (御朱印帳).** Opening a place's card stamps it with a red goshuin-style seal, kept in the
  browser.
- **Trains.** A live train simulator, running on Japan time by default. Each line runs in its livery
  (Hankyu maroon, Randen purple, Kintetsu red and white, the Shinkansen with its nose, stainless subway cars
  striped in their line colour); cars take on their line colour as you zoom out, and from afar every train is
  a small marker pointing the way it runs. At night the windows, headlights and tail lights are lit.
  - **Lines:** fourteen lines run along their real tracks: both subway lines, Keihan, Hankyu (Kyoto and
    Arashiyama lines), the JR Kyoto, Sagano and Nara lines, Kintetsu, the Tōkaidō Shinkansen, both Randen
    lines, Eizan and the Sagano Romantic Train.
  - **Motion:** trains run on the left track, accelerate, cruise, brake and dwell at stations. Underground
    sections (the subway, Keihan and Hankyu under central Kyoto) are drawn see-through, with dashed lines.
  - **Stations:** click a station for its departure board (発車標: time, 種別, 行先, with furigana).
  - **Riding along:** click a train to follow it. The camera rides along, the card shows 次は… and the
    speed, and the browser's Japanese voice reads the announcements (次は、四条、四条です／まもなく…).
  - **Clock:** the clock can run at 1×–300× or pause. *Live* returns to real Kyoto time. Weekday versus
    Saturday/holiday timetables (national holidays included) are chosen automatically.
- **Night.** The sun/moon button at the top right (or <kbd>N</kbd>) sets the sun: it goes down through golden hour
  and dusk, and the city lights up. Windows glow, street lights line the roads, temples are lit, train windows
  shine, the 大 on Daimonji burns like the Okuribi bonfire, and paper lanterns (提灯) line Pontochō,
  Hanamikōji, Kiyamachi, the Teramachi and Shinkyōgoku arcades, Jingū-michi and Shijō in Gion. The
  interface switches to its dark theme. The menu next to the button offers day, golden hour, night, or *Kyoto
  time*, where the sun follows its real position over Kyoto at the train clock's time (run the clock at 300×
  to watch a day go by).
- **Seasons, photos.** In the same menu the trees can be set to Model (plain white), Spring (cherry blossom),
  Summer, Autumn (maples) or Winter. Photo mode (<kbd>P</kbd>) hides the interface, turns on a tilt-shift
  "miniature" lens and saves a full-resolution PNG. Street names (<kbd>S</kbd>, in the layers menu) are written
  along the streets, vertically for the north–south streets.

The interface is a quiet frame around the model. On the left: search, the two modes (Explore,
Stamps) and one panel at a time: the places list with its category filters, a place card, a departure board,
the train you ride. On the right: time of day and season, map layers, photo mode, settings and help; the map
controls sit at the bottom right and the train clock at the bottom. Names on the model are set like map
lettering (a dot, the name, its romaji, no boxes), and minor dots give way to names. One type family (IBM Plex
Sans with Plex Sans JP), warm neutrals and one accent colour, the vermilion of the torii; Japanese appears
where it is the thing being learned. On phones the modes become a bottom tab bar and panels bottom sheets.

Keys: <kbd>L</kbd> place names · <kbd>S</kbd> streets · <kbd>T</kbd> trains · <kbd>N</kbd> night ·
<kbd>B</kbd> stamp book · <kbd>P</kbd> photo mode ·
<kbd>H</kbd> whole model · <kbd>/</kbd> search · <kbd>+</kbd> <kbd>−</kbd> zoom · <kbd>?</kbd> about ·
<kbd>Esc</kbd> close.

- **Landmarks.** Besides the hand-made Kyoto Tower, Station, Kinkaku, Kiyomizu stage, Daimonji, Inari's
  torii and the bamboo grove: Togetsukyō as a timber bridge on piers, Nanzen-ji's brick aqueduct (水路閣),
  Kiyomizu's vermilion Niōmon and three-storey pagoda, Yasaka Shrine's west gate, and Heian Shrine's green
  copper roofs.
- **Mobile network** (Layers → Mobile network, or <kbd>C</kbd>). 1,765 mast sites and 3,904 antenna
  directions of docomo, au, SoftBank and Rakuten Mobile, rebuilt from OpenCelliD, with each antenna's
  estimated azimuth, filters by operator and for 5G, and a **coverage simulation** over surveyed buildings
  and 5 m terrain (signal, quality, serving cell, speed, reliability, uplink, and cell load by time of day;
  streets and building interiors), with drive-test import for calibration. Nothing is computed until asked.
  *Selected sites*: click a mast for its card (sector directions, tilt, carriers, cell identities);
  Shift-click adds sites of the same operator, and their coverage is simulated alone together, all sectors or
  only some. *Whole network*: one operator's every site with the interference between its cells, for the view
  or the whole map. Either runs on one band or several combined (`src/rf/multiband.js`): the strongest band
  at each spot, the highest band that still delivers −110 dBm, how many bands reach it, and every band's
  signal at a clicked spot. Names, streets and trains step aside while the layer is open. See *Mobile
  network data* below.

## Run

```bash
npm install
npm run dev          # http://localhost:5173
```

The generated data in `public/data/` (~22 MB) is **not** committed. On a fresh clone, build it once before
the Kyoto map shows anything (each step caches its downloads in `.cache/`, see *How the model is made*):

```bash
mkdir -p .cache/pbf && curl -L -o .cache/pbf/kansai.osm.pbf https://download.geofabrik.de/asia/japan/kansai-latest.osm.pbf
node scripts/fetch-data.mjs --dem    # GSI elevation tiles
npm run data:pbf                     # OSM → dem.bin, ground*.png, buildings.bin, trees.bin, streets.json, …
node scripts/fetch-dem5.mjs          # dem5.png: 5 m elevation
node scripts/fetch-plateau.mjs       # PLATEAU heights (reads buildings.bin, so after data:pbf)
node scripts/fetch-cells.mjs         # cells.json: OpenCelliD sites
node scripts/fetch-wiki.mjs          # wiki.json: place cards and photo credits
npm run data:timetables && npm run data:rail   # rail.json
```

The address without options opens the **main menu**: Kyoto, Japan, the United States, the propagation lab, the
equation sandbox and the model reference (↑ ↓ or 1–6, Enter; every mode has a ← button back to it). Each mode
is its own address: `?play=kyoto`, `?play=japan` (`&at=lat,lon` for a place), `?play=usa`, `?play=lab`
(`&s=knife-edge` for one scenario), `?play=sandbox`, `?play=reference`. Any of the Kyoto options below also opens
Kyoto directly, as before.

URL options: `#kiyomizu-dera` opens a place. `?t=08:20&date=2026-11-14` starts the train clock at a given
Kyoto time and day. `?trains=0` hides the trains. `?light=day|golden|night|live` sets the light. `?season=autumn`, `?streets=1`, `?tilt=1` and `?ui=0`
change the starting view. `?cam=x,z,distance,polarDeg,azimuthDeg` sets a fixed camera (used for
screenshots). `?q=auto|high|low` picks the graphics quality, `?ao=0` turns ambient occlusion off, and
`?prof=1` shows the frame rate, the render scale and the GPU time of each pass.

## Performance: 60 fps

The target is 60 frames per second on a laptop's integrated GPU (tested on a Radeon 780M at 2560×1600). What
it takes:

- **One pass over the scene.** The scene is drawn once per frame into a 4× multisampled HDR target that keeps
  its depth. Ambient occlusion is computed at half resolution from that depth alone (normals rebuilt from
  depth), not from a second render of the city. Bloom (at night), tone mapping, vignette and dither are done
  in a few small passes (`src/render/post.js`).
- **Shadows drawn only when needed.** The sun's 4096² shadow map is kept between frames. It is redrawn when
  the view leaves its frame (with a margin), when it gets twice too coarse, when the camera comes to rest
  (once, tightly framed), or when the sun moves (in ¼° steps, 3° during the day/night transition). Moving
  trains stay out of it. Most frames draw no shadows at all.
- **Level of detail.** Trees close to the camera are 80-face spheres, nearer chunks 20-face, far ones a
  thinned set of 10-face gems. In far city chunks, buildings smaller than about a pixel are left out (each
  chunk's instances are sorted largest first, so it draws a prefix). The terrain is cut into 2 km tiles so
  the camera and the shadow map only draw the tiles they see. Inari's thousand torii and the bamboo grove
  only exist near the camera.
- **Dynamic resolution** (graphics *Auto*). The 3D view starts at about 2.6 megapixels and the interface stays
  sharp at full resolution. When frames start arriving late the render scale drops; it goes back up when GPU
  timer queries show room (Chrome), or by careful probing (Firefox has no GPU timers).
- **Warm-up.** Under the loading screen one frame is drawn with every level of detail and effect on, so no
  shader compile or geometry upload lands in the middle of a flight later.
- **No blur behind the interface.** The panels are opaque: `backdrop-filter` would make the browser
  re-blur the moving map behind every panel on every frame.

## How the model is made

`scripts/fetch-data.mjs` downloads the raw data into `.cache/`:

- **OpenStreetMap**, via Overpass. Large queries are split into tiles, results are cached, and busy servers
  are retried with backoff.
- **GSI elevation tiles** (国土地理院 DEM10B).

`scripts/build-data.mjs` turns the raw data into compact files in `public/data/`:

| file | what |
| --- | --- |
| `dem.bin` | Elevation on a 20 m grid, smoothed. The browser cuts it into 10 m contour layers, shown 1.6× taller. |
| `groundA/B/C.png` | Land cover at 4–8 m per pixel: water, roads, rail, forest, parks, temple grounds, school yards, farmland, and the soft contact shade around buildings. |
| `buildings.bin` | The procedural city, 12 bytes per building. |
| `heritage.json` | Temple, shrine, castle and palace buildings from their real footprints, as oriented boxes with roof type. |
| `trees.bin` | Forests, parks, avenues, and cherry trees along the Kamo, the Takase and the Philosopher's Path. |
| `streets.json` | Named street polylines (for labels), bridges, the Fushimi Inari paths, the bamboo grove path, and the palace and castle walls. |

The city is **not** a 1:1 copy of the map. Streets, water, parks and temple grounds carve the land into
blocks. Each block is split into simplified lots, sized from the local density of real buildings. A lot
gets a building only where OpenStreetMap has one, so parking lots and gardens stay empty. Building
heights come from OSM tags where they exist. Otherwise they follow typology and Kyoto's height limits:
two-storey machiya in the historic districts, taller blocks along the main avenues and around the station.
This keeps Pontochō, Gion and Nishiki where they really are, while the model stays clean and readable.

To regenerate the data, use the offline route, which is fast and reproducible:

```bash
mkdir -p .cache/pbf && curl -L -o .cache/pbf/kansai.osm.pbf https://download.geofabrik.de/asia/japan/kansai-latest.osm.pbf
node scripts/fetch-data.mjs --dem   # GSI elevation tiles only
npm run data:pbf                    # OSM extract → .cache/osm-pbf/ → public/data/ (about 1 minute)
```

`scripts/pbf-extract.mjs` is a small, dependency-free PBF reader. It reproduces the Overpass queries in
`fetch-data.mjs`, and its output matched Overpass byte for byte where both were compared. The other
route is `npm run data:fetch && npm run data`, which downloads from Overpass. It works, but the public
servers are often at capacity, and the download can then take an hour or more.

To change what is drawn, edit the zones and rules at the top of `scripts/build-data.mjs`: the historic
districts, the downtown core and the station area.

### Train timetables — how they are made and how accurate they are

The app explains this to users too (the ⓘ button on the train clock, the badge on every departure board and
train card).

**None of it is live tracking.** Every train is drawn where its timetable says it should be at that moment,
in Japan time from the device clock. Delays, cancellations and crowding are not shown.

| | Karasuma & Tōzai subway | All other lines |
| --- | --- | --- |
| Source | Official train-by-train timetables of 京都市交通局, published as open data (CSV): weekday and Sat/holiday, both directions, including the through trains to Kintetsu and to Keihan's Biwako-Hamaōtsu line. | Keihan, Hankyu, JR West, JR Central, Kintetsu, Keifuku (Randen) and Eizan publish no open timetable data, so trains come from each line's **normal service pattern** in `scripts/lib/rail-lines.mjs`: train types, stopping patterns and daytime intervals. |
| What is exact | Every departure time, to the minute, as published. | How often trains come and where each type stops, on a normal day. |
| What is approximate | Position between stations: an accelerate–cruise–brake profile with an assumed 20 s stop, so a train running on time is shown within about **±30 s** of its real position. | **The minute of any single train.** Expect up to half the interval earlier or later (about ±5 min on a 10-minute service). Travel times come from the real track length and a motion model, scaled per line so one published reference journey matches (below). |
| Not included | Extra trains on special days (festivals, autumn weekends) and timetable revisions after the download date. Operators usually revise in March. | Rush-hour extras, first and last trains, expresses overtaking locals at passing stations (on screen they may pass through each other), and sightseeing specials. |

**Validation of the motion model.** The subway is the only place with official times to test against.
Uncalibrated, the motion model alone gets each station-to-station gap within **25 s** on average (90 % within
about 40 s). Over a whole line, though, it runs 1–3 min fast, because real trains lose time to curves, speed
limits and schedule padding. Each approximate line therefore scales its running times (not its stops) so one
reference journey takes its published time. `npm run data:rail` prints these factors:

| line | reference journey | time | factor |
| --- | --- | --- | --- |
| Keihan | 特急 出町柳 → 七条 | 7 min (route planner) | 0.98 |
| Hankyu | 普通 京都河原町 → 桂 | 11 min (estimated from 京都河原町 → 長岡天神 19 min) | 1.18 |
| JR Kyoto | 普通 京都 → 桂川 | 6.5 min | 1.48 |
| JR Sagano | 普通 京都 → 嵯峨嵐山 | 16 min (快速 ~11 min, Kyoto City tourism) | 1.31 |
| JR Nara | 普通 京都 → 稲荷 | 5 min | 1.62 |
| Kintetsu | 普通 京都 → 竹田 | 8 min (route planners 7–10) | 1.54 |
| Randen | 四条大宮 → 嵐山 | 24 min (Kyoto City tourism) | 1.43 |
| Eizan | 出町柳 → 宝ヶ池 | 9 min (route planner) | 1.24 |

Hankyu Arashiyama and Randen Kitano use the factor of their sister lines. The Shinkansen and the Sagano
Romantic Train are not calibrated.

To rebuild, run `npm run data:timetables && npm run data:rail` (`rail.json` also needs `stations.json` and
`rail.json` from `npm run data:pbf`). Each line is routed station to station over the OSM ways of that line,
parallel one-way tracks are joined so routing can change track, and the result is clipped at the map edge.
Trains enter and leave through the edge.

Dev checks:

- `npm run shot [preset …]` renders preset views to `shots/` with headless Chromium on the GPU.
- `node scripts/ui-check.mjs` clicks through the interface (search, places list, layers, night switch,
  popovers, tooltips, place card and seal, stamp book, departure board,
  a followed train, the accuracy and about dialogs, photo mode), checks that labels stay pinned while the
  map turns, and reports page errors.
- `node scripts/bench.mjs [view …]` measures the frame time on the GPU with vsync off, with each feature
  switched off in turn (`TOGGLES=all,noShadow,noTrees,…`, `DPR=2`).
- `node scripts/motion.mjs` measures frame pacing as a player sees it (vsync on) while the camera flies,
  turns, pans and zooms, and through the day/night transitions: frame rate, slow-frame percentiles, shadow
  redraws and the render scale.

## Code map

- `src/world/terrain.js` builds the terraced terrain. Each DEM triangle is cut into elevation bands
  (convex polygons) plus vertical walls along the contours, and flat areas are merged into large rectangles.
  The steps are a drawing style; the elevation data is smooth and the radio simulation uses it as is
  ([docs/terrain.md](docs/terrain.md)).
- `src/world/city.js` draws the city as instanced boxes and gabled houses, chunked for culling.
- `src/world/heritage.js` builds the halls (hip and gable roofs with eaves), gates and pagodas.
- `src/world/landmarks.js` holds the hand-made pieces: Kyoto Tower, Kinkaku, the stage of Kiyomizu-dera,
  Heian Shrine's torii, the 大 of Daimonji, the senbon torii of Fushimi Inari, the bamboo grove, and the
  palace and castle walls.
- `src/world/trees.js` draws the trees, in three levels of detail, with seasonal palettes.
- `src/world/lanterns.js` puts paper lanterns along the old streets, with glow sprites for the night.
- `src/render/post.js` is the render pipeline: the scene pass, ambient occlusion from depth, bloom, the
  output pass and the tilt-shift lens. `src/render/gputimer.js` times each pass on the GPU.
- `src/app/view.js` holds the camera, the cached shadow map, quality modes and dynamic resolution.
- `src/app/sky.js` holds the sun position and the light from noon to night.
- `src/ui/` holds the labels, the study card, the stamp book, the furigana helpers
  and the icon set. `src/style.css` has the whole design system: tokens for the day and night themes,
  then the components.
- `src/data/pois.js` and `src/data/streets.js` hold the curated content: places and streets.

- `src/boot.js` is the entry point: it opens the menu (`src/menu/menu.js`) or a mode.
- `src/lab/` is the propagation lab: `scenarios.js` (the synthetic worlds), `world.js` (a scenario as the
  simulation's own inputs), `gpu.js` (the Kyoto shader on a synthetic world), `scene.js` (the 3D view),
  `analysis.js`, `charts.js` and `plot.js` (the simulation against the references), `reference.js` (closed-form
  and empirical reference models), `pe.js` (the parabolic-equation reference solver, also run in
  `pe-worker.js`), `equations.js` (every equation with its variables, sources and Wikipedia links),
  `sandbox.js` and `reference-page.js`, and `findings.js` (the validation's verdicts).
- `src/japan/` is the Japan and US modes ([docs/japan-mode.md](docs/japan-mode.md) §3). `network.js` hosts
  the mobile network there, and `rf/` builds its simulation areas (`area.js`, inputs in `worker.js`).
- `src/net/panel.js` is the mobile network's interface (panel, caption, mast tags, path drawer, the explainer's
  context), shared by Kyoto (`src/main.js`) and the Japan mode.

## Propagation lab, equation sandbox and model reference

The **propagation lab** checks the coverage simulation where the right answer is known. Twelve synthetic worlds
each isolate one mechanism: open ground, the antenna pattern, one ridge, two ridges, a rounded hill, a valley,
the curved Earth, one building, rows of houses, city blocks, indoor reception and a forest. The lab runs the
Kyoto simulation on them unchanged: the map comes from the same GPU shader, and paths from the same CPU tracer
(they agree to ≤ 0.02 dB, `scripts/lab-check.mjs`). Along an analysis line, it draws the simulation's loss
beyond free space next to the references that hold for that geometry, with mean and RMS differences:

- an exact 2D solution (the parabolic equation, run in a worker, with and without ground reflection, checked
  against the exact knife edge and two rays by `scripts/pe-selftest.mjs`);
- the exact knife edge, Deygout and Epstein–Peterson;
- P.526's rounded obstacle and smooth Earth;
- a 3D Kirchhoff screen for a finite building;
- 3GPP UMa, COST-231 Walfisch–Ikegami and Hata;
- ITU-R P.833 and 3GPP O2I.

Click the map for any path's profile and link budget.

The **equation sandbox** puts a ridge, a building and trees on one path. Every input of the model is a slider
(frequency, power, gain, height, azimuth, tilt, beamwidths, front-to-back, side lobes, receiver height,
obstacle heights, the scattering offset) and every term can be switched off. The map is recomputed on each
change, and all the equations are shown with the numbers of the marked path. The **model reference** lists every
equation with its variables, units, code location, the clause of its primary source and a Wikipedia link.

What the lab found, scenario by scenario, is in [docs/propagation-validation.md](docs/propagation-validation.md).
What it led to is recorded in [docs/propagation-findings.md](docs/propagation-findings.md): each finding, its
evidence, its cause in the code, and what was changed, with numbers before and after.

No equation was wrong. Six limits are fixed in the Kyoto model:

- the profile is re-sampled every 5 m wherever the 20 m bound could reach the ray, so streets stay open,
  crests are not clipped and crowns are measured;
- foliage also has a path over the canopy;
- indoors, two ways in are added as powers (through the building, or in from the street at the nearest wall),
  with no cliff past 25 m;
- street-level line of sight has the 3GPP breakpoint of the road reflection;
- the building that obstructs a path also diffracts around its sides (ITU-R P.526-16 §5.1, Deygout's method over its silhouette);
- terrain in the city is split at the roofs (ITU-R P.2108 §3.1): relief below them joins the buildings' shadow, a ridge above them keeps its own, and behind it the last roof adds a second edge (P.526-16 §4.3);
- the lab's street reference is ITU-R P.1411-13, not the 8.7 dB-optimistic COST-231 Walfisch–Ikegami.

The geometry check against the measured cells is unchanged by these fixes, and a full map takes about twice as
long. One limit is open and needs drive tests to settle: street-level loss is set by a global 3GPP median (a
local form is built but off). `scripts/equations-check.mjs` checks that every equation the app shows reproduces the
engine's numbers, in the lab and on the Kyoto map.

```bash
node scripts/pe-selftest.mjs     # the reference solver against two exact solutions
node scripts/rf-validate.mjs     # every scenario × 3 bands → docs/figures/lab-*.svg and lab-validation.json
node scripts/refine-check.mjs    # the profile-sampling shortcut against re-sampling every step
node scripts/equations-check.mjs # every equation card against the engine (URL=… for the Kyoto map too)
node scripts/lab-check.mjs       # the lab's GPU maps against the CPU tracer (dev server running; URL=…)
node scripts/lab-shot.mjs shots  # screenshots of the menu, every scenario, the sandbox and the reference
```

## Japan and the United States

The **Japan** mode (`?play=japan`) opens any area of Japan as a white model in the Kyoto model's style, streamed
from a local data folder built once from GSI elevation, OpenStreetMap and PLATEAU (`scripts/japan/`; the build,
the data and its licences are in [docs/japan-mode.md](docs/japan-mode.md) and
[docs/japan-data.md](docs/japan-data.md)). Its **mobile network** (<kbd>C</kbd>) is the Kyoto layer for all of
Japan: 304,290 masts and 452,615 antennas of the four operators, rebuilt from OpenCelliD with the Kyoto rules,
and the same panel, maps, radio paths, explainer and simulation engine, on a 16 × 16 km area that follows the
view (smaller where one operator has more than 4,095 antennas). The simulation reads GSI's smooth 10 m elevation
(DEM10B, ≈7.8 m pixels), never the drawn steps, and buildings at their true heights
([docs/coverage-simulation.md](docs/coverage-simulation.md) §9). The **United States** mode (`?play=usa`) runs
on the same engine with American data ([docs/usa-data.md](docs/usa-data.md)), without a mobile network. In
every mode the steps on the hills are a drawing and the elevation data is smooth
([docs/terrain.md](docs/terrain.md)). `node scripts/japan/rf-check.mjs` checks the Japan simulation (GPU against
CPU, the geometry check) and `node scripts/japan/ui-check.mjs` clicks through its interface (dev server running;
`URL=…`).

## Mobile network data and the coverage simulation

The *Mobile network* layer rebuilds each operator's masts and antenna directions from crowd-sourced cell
measurements and simulates, one operator at a time (each has its own frequencies and masts), radio propagation
from every antenna to every 10 m cell in view (more as the camera moves, the whole map on request), over GSI's 5 m
laser-survey terrain, PLATEAU's surveyed buildings and the map's trees (free space, ITU-R P.526-16 diffraction
over terrain and buildings, the 3GPP urban scattering floor, foliage and building entry loss), on the GPU in a
few seconds per operator and band. Twelve maps: signal (RSRP), quality (SINR, RSRQ), modulation (CQI), serving
cell, overlap (pilot pollution), distance to the server, what limits the signal (line of sight, buildings,
hills, trees), downlink and uplink speed, reliability and cell load. A mast can be simulated alone to see its
footprint and every shadow; clicking the ground opens the radio path from the serving antenna: the profile
under the ray with the first Fresnel zone and the Bullington construction, drawn in 3D too, and the link
budget term by term (traced on the CPU with the same formulas; it reproduces the map value), with the four
operators compared at that spot. Runs are cached: switching back to an operator or band is instant.
*How the simulation works* (in the panel) explains every step with live figures. *By hour* loads every antenna with
the traffic of the people in the buildings it serves at that hour (PLATEAU floor area by use: homes overnight,
offices and schools by day) and runs the interference again (about 8 seconds). A drive-test log from a phone
app (CSV) can be imported, compared with the run and used to calibrate it. The method, every assumption, the
calibration and a roadmap are in [docs/coverage-simulation.md](docs/coverage-simulation.md).
`node scripts/rf-check.mjs [op] [band] [cells]` checks the GPU map against the CPU path tracer;
`node scripts/rf-calib.mjs` runs the calibration sweep; `node scripts/doc-figures.mjs` exports the explainer's
figures and views of the maps to `docs/figures/` for the method document (all three need the dev server).

In the game, *How the simulation works* (Mobile network panel) is the illustrated explainer: the pipeline, the
data and how the masts are rebuilt, antennas, the link budget, free space, Fresnel zones, knife-edge and
Bullington diffraction, the curved Earth, buildings and street scattering, trees, building entry, the GPU
computation (drawn from the run on screen), interference, RSRQ, modulation, speed, uplink, reliability,
traffic, validation (with a live GPU-against-CPU check) and a glossary with the Japanese terms. *Your spot,
step by step* follows the spot you clicked through every formula with its own numbers; each map legend,
link-budget row and readout links to its explanation.

The survey data is built by two scripts (both cache their downloads in `.cache/`):

- `node scripts/fetch-plateau.mjs`: buildings from PLATEAU (MLIT's 3D city model, Kyoto City 2025, CityGML).
  The 2.7 GB archive is read with HTTP range requests, only the tiles over the map (~330 MB). Writes the 5 m
  height raster for the simulation, surveyed heights for the model's own buildings, and floor area by use.
- `node scripts/fetch-dem5.mjs`: GSI's 5 m laser-survey elevation (DEM5A tiles), DEM10B where it has gaps.


`node scripts/fetch-cells.mjs` reads the OpenCelliD snapshot mirrored as PMTiles on Source Cooperative
(`data.source.coop/smartmaps/opencellid`, June 2024) with HTTP range requests: only the ~90 tiles over Kyoto
are downloaded, no account is needed. It keeps Japan's four networks (MCC 440: docomo 10, au 50–54,
SoftBank 20, Rakuten 11), then rebuilds masts and antennas from each operator's cell numbering (one eNodeB
often feeds several places, and several eNodeBs often share one mast) and the geometry of the cell centres;
5G cells join the nearest antenna of their operator within 350 m.

- **Positions are estimates.** OpenCelliD is crowd-sourced: a cell's position is the centre of the area it
  serves, not its mast. A mast is placed among its antennas' centres (median 157 m away), each antenna points
  towards its centre. Japan publishes no open list of mast coordinates (the MIC licence database gives only
  the municipality).
- **No frequencies or antenna data.** Bands, heights, tilts and powers are assumed or estimated; the
  simulation lets you pick the band and assumes every mast carries it.
- **Gaps.** Coverage is likely underestimated where contributors saw few cells; 5G is under-reported (24
  masts with 5G cells). Japan's 3G networks have closed (SoftBank 2024, docomo March 2026).
- A newer snapshot needs a free OpenCelliD API key; their per-country export has the same columns.

## Credits

Map data © OpenStreetMap contributors, under the ODbL. Elevation: 国土地理院 (Geospatial Information
Authority of Japan). Subway timetables: 京都市交通局 (Kyoto City Transportation Bureau). No license is
stated next to the files, so confirm the terms with the bureau before publishing. Photos: Wikimedia
Commons, each credited with its author and licence on the place card (`node scripts/fetch-wiki.mjs` fetches
them, with the article links, into `public/photos/` and `public/data/wiki.json`). Mobile network: ©
OpenCelliD contributors, CC BY-SA 4.0. Buildings: PLATEAU 3D city model © MLIT / Kyoto City (open data under
the government standard terms of use, compatible with CC BY 4.0). 5 m elevation: 国土地理院 基盤地図情報
(DEM5A).
