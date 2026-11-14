// Downloads the official train-by-train timetables of the Kyoto Municipal Subway (Karasuma and Tozai lines,
// weekday and Saturday/holiday, both directions) from the Kyoto City Transportation Bureau's timetable site
// ("ハイパー地下鉄ダイヤ"), where they are published as open data (CSV).
//   Source: 京都市交通局 https://www2.city.kyoto.lg.jp/kotsu/tikadia/tikatime.htm
// Usage: node scripts/fetch-timetables.mjs   → .cache/timetables/tnLLDDNN.csv
//   LL line (01 東西線, 02 烏丸線), DD day (01 平日, 02 土曜・休日), NN direction (00 下り, 01 上り)

import fs from 'node:fs';

const BASE = 'https://www2.city.kyoto.lg.jp/kotsu/tikadia/diadata';
const DIR = '.cache/timetables';
fs.mkdirSync(DIR, { recursive: true });
for (const line of ['01', '02']) for (const day of ['01', '02']) for (const dir of ['00', '01']) {
  const name = `tn${line}${day}${dir}`;
  const res = await fetch(`${BASE}/${name}_dia_utf8.csv`, { headers: { 'User-Agent': 'osm-data-fetch/1.0' } });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const text = await res.text();
  fs.writeFileSync(`${DIR}/${name}.csv`, text);
  console.log(`${name}.csv  ${text.split('\n')[0].replace(/"/g, '')}  (${text.split('\n').length - 5} trains)`);
  await new Promise((r) => setTimeout(r, 300));
}
