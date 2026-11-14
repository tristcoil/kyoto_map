// Downloads the raw geodata into .cache/ (run once; build-data.mjs works offline from the cache).
//
//   OpenStreetMap (© OpenStreetMap contributors, ODbL 1.0) via the Overpass API
//   Elevation: GSI (国土地理院) DEM10B PNG tiles, https://maps.gsi.go.jp/development/ichiran.html
//
// Usage: node scripts/fetch-data.mjs [--dem]

import fs from 'node:fs';
import path from 'node:path';
import { BBOX } from './lib/geo.mjs';
import { overpass } from './lib/overpass.mjs';

const B = '{{BBOX}}';

const QUERIES = {
  'roads.json': {
    q: `[out:json][timeout:300][maxsize:1073741824];
way["highway"]["highway"!~"^(footway|path|steps|cycleway|bridleway|corridor|elevator|platform|construction|proposed|bus_stop|track|raceway|escape|via_ferrata|services|rest_area)$"]${B};
out tags geom;`,
  },
  'paths.json': {
    tiles: [2, 2],
    q: `[out:json][timeout:300];
way["highway"~"^(footway|path|steps|pedestrian|track)$"]${B};
out tags geom;`,
  },
  'rail.json': {
    tiles: [1, 1],
    q: `[out:json][timeout:300];
way["railway"~"^(rail|light_rail|tram|narrow_gauge|subway|monorail|funicular|preserved|disused|abandoned)$"]${B};
out tags geom;`,
  },
  'water.json': {
    tiles: [1, 1],
    q: `[out:json][timeout:300];
(
  way["natural"="water"]${B}; rel["natural"="water"]${B};
  way["waterway"~"^(river|canal|stream|ditch|drain|riverbank|dam|weir)$"]${B};
  rel["waterway"~"^(river|riverbank)$"]${B};
  way["landuse"~"^(reservoir|basin)$"]${B}; rel["landuse"~"^(reservoir|basin)$"]${B};
);
out tags geom;`,
  },
  'landuse.json': {
    tiles: [2, 2],
    q: `[out:json][timeout:300][maxsize:1073741824];
(
  way["landuse"~"^(forest|grass|meadow|recreation_ground|cemetery|farmland|orchard|vineyard|religious|village_green|allotments|residential|commercial|retail|industrial|railway|construction|brownfield|greenfield|plant_nursery|military|education)$"]${B};
  rel["landuse"~"^(forest|grass|meadow|recreation_ground|cemetery|farmland|orchard|religious|residential|commercial|retail|industrial|railway|education)$"]${B};
  way["leisure"~"^(park|garden|pitch|golf_course|playground|track|stadium|sports_centre|nature_reserve|common)$"]${B};
  rel["leisure"~"^(park|garden|pitch|golf_course|stadium|nature_reserve)$"]${B};
  way["natural"~"^(wood|scrub|grassland|heath|sand|beach|bare_rock|shingle|wetland)$"]${B};
  rel["natural"~"^(wood|scrub|grassland|heath|sand|wetland)$"]${B};
  way["amenity"~"^(place_of_worship|school|university|college|kindergarten|hospital|parking|grave_yard)$"]${B};
  rel["amenity"~"^(place_of_worship|school|university|college|hospital)$"]${B};
  way["historic"~"^(castle|palace|archaeological_site|monument)$"]${B};
  rel["historic"~"^(castle|palace)$"]${B};
  way["tourism"~"^(attraction|zoo|theme_park|museum)$"]${B};
  rel["tourism"~"^(attraction|zoo|theme_park)$"]${B};
  way["man_made"~"^(bridge|pier)$"]${B};
);
out tags geom;`,
  },
  // full footprints, but only of the buildings standing in temple, shrine, castle and palace grounds
  'heritage.json': {
    tiles: [2, 2],
    q: `[out:json][timeout:600][maxsize:1073741824];
(
  way["amenity"="place_of_worship"]${B}; rel["amenity"="place_of_worship"]${B};
  way["landuse"="religious"]${B}; rel["landuse"="religious"]${B};
  way["historic"~"^(castle|palace)$"]${B}; rel["historic"~"^(castle|palace)$"]${B};
  way["name"~"^(京都御所|仙洞御所|京都御苑|二条城|元離宮二条城|桂離宮|大宮御所)$"]${B};
  rel["name"~"^(京都御所|仙洞御所|京都御苑|二条城|元離宮二条城|桂離宮|大宮御所)$"]${B};
)->.g;
.g map_to_area->.a;
way["building"](area.a);
out tags geom;`,
  },
  // towers, pagodas and anything with an explicit height: for the skyline
  'tall.json': {
    tiles: [1, 1],
    q: `[out:json][timeout:300];
(
  way["building"]["height"]${B};
  way["building"]["building:levels"~"^([6-9]|[1-9][0-9])$"]${B};
  nwr["man_made"~"^(tower|pagoda)$"]${B};
  nwr["building"="pagoda"]${B};
  nwr["tower:type"]${B};
);
out tags geom;`,
  },
};

async function fetchOsm() {
  // building centres, tiled 4 x 3 (one big query times out on busy servers)
  const NXT = 4, NZT = 3;
  const parts = [];
  for (let j = 0; j < NZT; j++) for (let i = 0; i < NXT; i++) {
    const s = BBOX.s + ((BBOX.n - BBOX.s) * j) / NZT, n = BBOX.s + ((BBOX.n - BBOX.s) * (j + 1)) / NZT;
    const w = BBOX.w + ((BBOX.e - BBOX.w) * i) / NXT, e = BBOX.w + ((BBOX.e - BBOX.w) * (i + 1)) / NXT;
    const name = `buildings-${i}-${j}.tsv`;
    console.log(`overpass ${name}`);
    // a way belongs to the tile holding its centre, so tiles never double count
    const raw = await overpass(`[out:csv(::lat,::lon,building,"building:levels",height,::id;false;"\\t")][timeout:300];
way["building"](${s},${w},${n},${e});out center;`, name, { parse: 'text' });
    for (const line of raw.split('\n')) {
      const [la, lo] = line.split('\t');
      if (+la >= s && +la < n && +lo >= w && +lo < e) parts.push(line);
    }
  }
  fs.writeFileSync('.cache/osm/buildings.tsv', [...new Set(parts)].join('\n'));
  console.log(`buildings.tsv: ${parts.length} centres`);
  for (const [name, { q, tiles = [3, 3] }] of Object.entries(QUERIES)) {
    if (fs.existsSync(`.cache/osm/${name}`)) { console.log(`cached ${name}`); continue; }
    const [NX, NZ] = tiles;
    const seen = new Map();
    for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
      const s = BBOX.s + ((BBOX.n - BBOX.s) * j) / NZ, n = BBOX.s + ((BBOX.n - BBOX.s) * (j + 1)) / NZ;
      const w = BBOX.w + ((BBOX.e - BBOX.w) * i) / NX, e = BBOX.w + ((BBOX.e - BBOX.w) * (i + 1)) / NX;
      const part = name.replace('.json', `-${i}-${j}.json`);
      console.log(`overpass ${part}`);
      const res = await overpass(q.replaceAll('{{BBOX}}', `(${s},${w},${n},${e})`), part, { cacheDir: '.cache/osm/parts' });
      for (const el of res.elements) seen.set(`${el.type}/${el.id}`, el);
    }
    fs.writeFileSync(`.cache/osm/${name}`, JSON.stringify({ elements: [...seen.values()] }));
    console.log(`${name}: ${seen.size} elements`);
  }
}

// ---------------------------------------------------------------- GSI DEM tiles
const DEM_Z = 14;
const lon2tx = (lon, z) => ((lon + 180) / 360) * 2 ** z;
const lat2ty = (lat, z) => {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z;
};

async function fetchDem() {
  const dir = '.cache/gsi-dem';
  fs.mkdirSync(dir, { recursive: true });
  const tx0 = Math.floor(lon2tx(BBOX.w, DEM_Z)) - 1, tx1 = Math.floor(lon2tx(BBOX.e, DEM_Z)) + 1;
  const ty0 = Math.floor(lat2ty(BBOX.n, DEM_Z)) - 1, ty1 = Math.floor(lat2ty(BBOX.s, DEM_Z)) + 1;
  let n = 0;
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const file = path.join(dir, `${DEM_Z}-${tx}-${ty}.png`);
      if (fs.existsSync(file)) continue;
      const url = `https://cyberjapandata.gsi.go.jp/xyz/dem_png/${DEM_Z}/${tx}/${ty}.png`;
      const res = await fetch(url, { headers: { 'User-Agent': 'osm-data-fetch/1.0' } });
      if (res.status === 404) { fs.writeFileSync(file, ''); continue; }
      if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
      fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
      n++;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  console.log(`gsi dem: tiles x ${tx0}..${tx1}, y ${ty0}..${ty1} (${n} downloaded)`);
}

await fetchDem();
if (!process.argv.includes('--dem')) await fetchOsm(); // --dem: elevation only (OSM comes from the PBF route)
console.log('done');
