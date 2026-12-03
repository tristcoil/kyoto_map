// The countries of the atlas modes. One engine (src/japan/: streaming, terrain, buildings, the area map) shows
// each from its own offline data folder; what differs is here: where the data is served, the language of the
// names, how the map frames the country, and how to build an area that is missing.
//
//   data       URL prefix of the data folder (vite.config.js serves it); the built tiles are <data>out/<archive>.*
//   home       lon/lat box the area map shows first ("whole country"); jumps: other parts, one click away
//   capitals   name, reading, rōmaji / English, lon, lat: labelled on the map before anything else
//   kinds      place kinds of the place index (scripts/<country>/overview.mjs), by number

const JP_CAPITALS = [
  ['札幌', 'さっぽろ', 'Sapporo', 141.35, 43.06], ['青森', 'あおもり', 'Aomori', 140.74, 40.82], ['盛岡', 'もりおか', 'Morioka', 141.15, 39.70],
  ['仙台', 'せんだい', 'Sendai', 140.87, 38.27], ['秋田', 'あきた', 'Akita', 140.10, 39.72], ['山形', 'やまがた', 'Yamagata', 140.36, 38.24],
  ['福島', 'ふくしま', 'Fukushima', 140.47, 37.75], ['水戸', 'みと', 'Mito', 140.45, 36.34], ['宇都宮', 'うつのみや', 'Utsunomiya', 139.88, 36.57],
  ['前橋', 'まえばし', 'Maebashi', 139.06, 36.39], ['さいたま', 'さいたま', 'Saitama', 139.65, 35.86], ['千葉', 'ちば', 'Chiba', 140.12, 35.61],
  ['東京', 'とうきょう', 'Tokyo', 139.69, 35.69], ['横浜', 'よこはま', 'Yokohama', 139.64, 35.45], ['新潟', 'にいがた', 'Niigata', 139.02, 37.90],
  ['富山', 'とやま', 'Toyama', 137.21, 36.70], ['金沢', 'かなざわ', 'Kanazawa', 136.63, 36.59], ['福井', 'ふくい', 'Fukui', 136.22, 36.07],
  ['甲府', 'こうふ', 'Kōfu', 138.57, 35.66], ['長野', 'ながの', 'Nagano', 138.18, 36.65], ['岐阜', 'ぎふ', 'Gifu', 136.72, 35.39],
  ['静岡', 'しずおか', 'Shizuoka', 138.38, 34.98], ['名古屋', 'なごや', 'Nagoya', 136.91, 35.18], ['津', 'つ', 'Tsu', 136.51, 34.73],
  ['大津', 'おおつ', 'Ōtsu', 135.87, 35.00], ['京都', 'きょうと', 'Kyōto', 135.76, 35.02], ['大阪', 'おおさか', 'Ōsaka', 135.52, 34.69],
  ['神戸', 'こうべ', 'Kōbe', 135.18, 34.69], ['奈良', 'なら', 'Nara', 135.83, 34.69], ['和歌山', 'わかやま', 'Wakayama', 135.17, 34.23],
  ['鳥取', 'とっとり', 'Tottori', 134.24, 35.50], ['松江', 'まつえ', 'Matsue', 133.05, 35.47], ['岡山', 'おかやま', 'Okayama', 133.93, 34.66],
  ['広島', 'ひろしま', 'Hiroshima', 132.46, 34.40], ['山口', 'やまぐち', 'Yamaguchi', 131.47, 34.19], ['徳島', 'とくしま', 'Tokushima', 134.56, 34.07],
  ['高松', 'たかまつ', 'Takamatsu', 134.04, 34.34], ['松山', 'まつやま', 'Matsuyama', 132.77, 33.84], ['高知', 'こうち', 'Kōchi', 133.53, 33.56],
  ['福岡', 'ふくおか', 'Fukuoka', 130.42, 33.61], ['佐賀', 'さが', 'Saga', 130.30, 33.25], ['長崎', 'ながさき', 'Nagasaki', 129.87, 32.74],
  ['熊本', 'くまもと', 'Kumamoto', 130.74, 32.79], ['大分', 'おおいた', 'Ōita', 131.61, 33.24], ['宮崎', 'みやざき', 'Miyazaki', 131.42, 31.91],
  ['鹿児島', 'かごしま', 'Kagoshima', 130.56, 31.56], ['那覇', 'なは', 'Naha', 127.68, 26.21],
];
// the 50 state capitals and Washington, D.C.
const US_CAPITALS = [
  ['Montgomery', 'AL', -86.30, 32.38], ['Juneau', 'AK', -134.42, 58.30], ['Phoenix', 'AZ', -112.07, 33.45], ['Little Rock', 'AR', -92.29, 34.75],
  ['Sacramento', 'CA', -121.49, 38.58], ['Denver', 'CO', -104.99, 39.74], ['Hartford', 'CT', -72.68, 41.76], ['Dover', 'DE', -75.52, 39.16],
  ['Tallahassee', 'FL', -84.28, 30.44], ['Atlanta', 'GA', -84.39, 33.75], ['Honolulu', 'HI', -157.86, 21.31], ['Boise', 'ID', -116.20, 43.62],
  ['Springfield', 'IL', -89.65, 39.80], ['Indianapolis', 'IN', -86.16, 39.77], ['Des Moines', 'IA', -93.61, 41.59], ['Topeka', 'KS', -95.68, 39.05],
  ['Frankfort', 'KY', -84.87, 38.20], ['Baton Rouge', 'LA', -91.19, 30.45], ['Augusta', 'ME', -69.78, 44.31], ['Annapolis', 'MD', -76.49, 38.98],
  ['Boston', 'MA', -71.06, 42.36], ['Lansing', 'MI', -84.56, 42.73], ['Saint Paul', 'MN', -93.09, 44.95], ['Jackson', 'MS', -90.18, 32.30],
  ['Jefferson City', 'MO', -92.17, 38.58], ['Helena', 'MT', -112.03, 46.59], ['Lincoln', 'NE', -96.70, 40.81], ['Carson City', 'NV', -119.77, 39.16],
  ['Concord', 'NH', -71.54, 43.21], ['Trenton', 'NJ', -74.76, 40.22], ['Santa Fe', 'NM', -105.94, 35.69], ['Albany', 'NY', -73.76, 42.65],
  ['Raleigh', 'NC', -78.64, 35.78], ['Bismarck', 'ND', -100.78, 46.81], ['Columbus', 'OH', -83.00, 39.96], ['Oklahoma City', 'OK', -97.52, 35.47],
  ['Salem', 'OR', -123.04, 44.94], ['Harrisburg', 'PA', -76.88, 40.26], ['Providence', 'RI', -71.41, 41.82], ['Columbia', 'SC', -81.03, 34.00],
  ['Pierre', 'SD', -100.35, 44.37], ['Nashville', 'TN', -86.78, 36.16], ['Austin', 'TX', -97.74, 30.27], ['Salt Lake City', 'UT', -111.89, 40.76],
  ['Montpelier', 'VT', -72.58, 44.26], ['Richmond', 'VA', -77.44, 37.54], ['Olympia', 'WA', -122.90, 47.04], ['Charleston', 'WV', -81.63, 38.35],
  ['Madison', 'WI', -89.38, 43.07], ['Cheyenne', 'WY', -104.82, 41.14], ['Washington', 'DC', -77.04, 38.90],
];

// a place of the index: [name, reading, rōmaji / latin, English, kind, lon, lat, rank]; capitals rank first
const capital = (name, reading, latin, lon, lat) => [name, reading, latin, '', 0, lon, lat, 9e6];

export const COUNTRIES = {
  japan: {
    id: 'japan', title: 'Japan', the: 'Japan', data: '/japan-data/', archive: 'japan', lang: 'ja',
    searchHint: 'Search places: 京都, きょうと, Kyoto',
    home: [122.9, 24.0, 146.0, 45.6], // Okinawa to Hokkaido
    jumps: [],
    capitals: JP_CAPITALS.map(([n, h, r, lon, lat]) => capital(n, h, r, lon, lat)),
    kinds: ['City', 'Town', 'Village / district', 'Neighbourhood', 'Station', 'Peak', 'Temple', 'Shrine', 'Castle', 'Island'],
    doc: 'docs/japan-mode.md',
    // where the heights come from (the About panel: the steps on the hills are drawn, the data is smooth)
    elevation: 'The heights come from 国土地理院 (GSI), the national survey: its 10 m elevation grid (DEM10B), stored here to 0.1 m.',
    // to build a missing area (the area map shows this for a block that is not built yet)
    buildArea: (bb) => `node scripts/japan/fetch-dem.mjs --bbox=${bb}\nnode scripts/japan/osm.mjs        # once, all of Japan\nnode scripts/japan/build.mjs --bbox=${bb}\nnode scripts/japan/overview.mjs`,
    firstBuild: `node scripts/japan/coverage.mjs\nnode scripts/japan/fetch-dem.mjs --region=kansai\nnode scripts/japan/osm.mjs --area=kansai\nnode scripts/japan/build.mjs --region=kansai --osm=kansai\nnode scripts/japan/overview.mjs`,
    firstNote: 'Leave out <code>--region</code> / <code>--area</code> for all of Japan (see docs/japan-mode.md).',
  },
  usa: {
    id: 'usa', title: 'United States', the: 'the United States', data: '/usa-data/', archive: 'usa', lang: 'en',
    searchHint: 'Search places: Denver, Yosemite, Brooklyn',
    home: [-125.0, 24.3, -66.9, 49.5], // the 48 contiguous states
    jumps: [
      { name: 'Contiguous US', box: [-125.0, 24.3, -66.9, 49.5] },
      { name: 'Alaska', box: [-170.0, 51.2, -129.9, 71.5] },
      { name: 'Hawaii', box: [-160.3, 18.9, -154.8, 22.3] },
      { name: 'Puerto Rico', box: [-67.3, 17.8, -64.5, 18.6] },
    ],
    capitals: US_CAPITALS.map(([n, st, lon, lat]) => capital(n, '', st, lon, lat)),
    kinds: ['City', 'Town', 'Village / hamlet', 'Neighborhood', 'Station', 'Peak', 'Landmark', 'Park', 'Historic site', 'Island'],
    doc: 'docs/usa-data.md',
    elevation: 'The heights come from the USGS 3D Elevation Program (≈10 m, and 1 m lidar where it was flown; Copernicus GLO-30 where neither exists), read from the Mapterhorn archive in 0.5 m steps.',
    buildArea: (bb) => `node scripts/usa/fetch-dem.mjs --bbox=${bb}\nnode scripts/usa/osm.mjs          # once: the US extracts\nnode scripts/usa/buildings.mjs    # once: Overture buildings\nnode scripts/usa/build.mjs --bbox=${bb}\nnode scripts/usa/overview.mjs`,
    firstBuild: `node scripts/usa/coverage.mjs\nnode scripts/usa/fetch-dem.mjs --region=denver\nnode scripts/usa/osm.mjs --area=colorado\nnode scripts/usa/buildings.mjs\nnode scripts/usa/build.mjs --region=denver --osm=colorado\nnode scripts/usa/overview.mjs`,
    firstNote: 'Or everything: <code>bash scripts/usa/all.sh</code> (see docs/usa-data.md).',
    // built state by state (out/usa.json `states`, out/states.json): the area map lists them and gives the command
    // for more (scripts/usa/more.sh: the build, then the area map, the machine kept awake); none: everything left
    buildStates: (codes) => `bash scripts/usa/more.sh${codes.length ? ` ${codes.join(' ')}` : ''}`,
    stateNoun: ['state', 'states', 'states and territories'],
  },
};

// 35.0116° N, 135.7681° E · 39.7392° N, 104.9903° W
export const fmtLatLon = (lat, lon, d = 4) => `${Math.abs(lat).toFixed(d)}° ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(d)}° ${lon >= 0 ? 'E' : 'W'}`;
