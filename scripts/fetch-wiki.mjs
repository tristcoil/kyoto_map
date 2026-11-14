// Wikipedia for every curated place: the Japanese and English articles, the first sentence of the Japanese
// article (reading practice), the official website, and one photo from Wikimedia Commons with its author and
// licence. Photos are saved small (800 px) under public/photos/, so the app never calls Wikimedia at runtime.
//   node scripts/fetch-wiki.mjs            (writes public/data/wiki.json and public/photos/*.jpg)
// Needs ImageMagick (`magick` or `convert`) to recompress the photos.

import { writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { POIS } from '../src/data/pois.js';

const UA = 'KyotoModel/1.0 (educational 3D map; build script)';
const OUT = 'public/data/wiki.json', PHOTOS = 'public/photos';
// Japanese article titles where the place name alone is ambiguous or not an article (first match wins)
const JA_TITLE = {
  'yasaka-pagoda': ['法観寺'], gion: ['祇園 (京都市)', '祇園'], higashiyama: ['産寧坂'], arashiyama: ['嵐山 (京都市)', '嵐山 (京都府)', '嵐山'],
  okazaki: ['岡崎 (京都市)'], kawaramachi: ['河原町通'], hanamikoji: ['花見小路通'], sannenzaka: ['産寧坂'],
  'shinkyogoku-teramachi': ['新京極通'], 'gion-shirakawa': ['白川 (鴨川水系)', '白川 (京都市)', '白川 (京都府)', '祇園白川'],
  'kamo-river': ['鴨川 (淀川水系)', '鴨川 (京都府)', '鴨川'], 'kamo-river-delta': ['鴨川デルタ'],
  'arashiyama-bamboo-grove': ['竹林の小径', '嵯峨野'], 'katsura-river': ['桂川 (淀川水系)'], 'maruyama-park': ['円山公園 (京都市)', '円山公園'],
  'keage-incline': ['蹴上インクライン'], 'daimonji-yama': ['大文字山', '如意ヶ嶽'], nishijin: ['西陣'],
};
// English articles where Wikidata has none, and better photos (English article whose lead image to use)
const EN_TITLE = { 'arashiyama-bamboo-grove': 'Arashiyama Bamboo Grove', 'kamo-river-delta': 'Kamo River', 'daimonji-yama': 'Mount Daimonji', 'keage-incline': 'Keage Incline', 'maruyama-park': 'Maruyama Park' };
const PHOTO_FROM_EN = {
  'arashiyama-bamboo-grove': ['Arashiyama Bamboo Grove'], 'daimonji-yama': ['Gozan no Okuribi', 'Mount Daimonji'],
  'keage-incline': ['Keage Incline', 'Lake Biwa Canal'], 'maruyama-park': ['Maruyama Park'],
  'gion-shirakawa': ['Shirakawa (Kyoto)', 'Shirakawa Canal', 'Tatsumi Bridge'], okazaki: ['Okazaki Park', 'Okazaki, Kyoto', 'Heian Shrine'],
  'kamo-river-delta': ['Demachiyanagi Station', 'Kamo River'],
};
const PHOTO = {};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Wikimedia asks for gentle clients: one request at a time, a pause between, and back off when told to
async function get(url) {
  for (let i = 0; i < 6; i++) {
    await sleep(700);
    const r = await fetch(url, { headers: { 'User-Agent': UA, 'Api-User-Agent': UA } });
    if (r.ok) return r;
    if (r.status === 429 || r.status >= 500) { await sleep(4000 * (i + 1)); continue; }
    throw new Error(`${r.status} ${url}`);
  }
  throw new Error(`gave up: ${url}`);
}
async function json(url) {
  for (let i = 0; i < 6; i++) {
    const t = await (await get(url)).text();
    try { return JSON.parse(t); } catch { console.warn('  slowing down:', t.slice(0, 60)); await sleep(8000 * (i + 1)); }
  }
  throw new Error(`no JSON: ${url}`);
}
const api = (host, params) => `https://${host}/w/api.php?${new URLSearchParams({ format: 'json', formatversion: '2', ...params })}`;
const chunks = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

// 1. Japanese articles: title, Wikidata id, intro text
const ja = new Map(); // poi id -> { title, qid, intro }
const cands = POIS.map((p) => [p, JA_TITLE[p.id] || [p.ja]]);
const flat = [...new Set(cands.flatMap(([, c]) => c))];
const norm = new Map(), pages = new Map();
for (const part of chunks(flat, 20)) {
  const d = await json(api('ja.wikipedia.org', { action: 'query', titles: part.join('|'), redirects: '1', prop: 'pageprops|extracts', ppprop: 'wikibase_item|disambiguation', exintro: '1', explaintext: '1', exlimit: '20' }));
  for (const n of [...(d.query.normalized || []), ...(d.query.redirects || [])]) norm.set(n.from, n.to);
  for (const pg of d.query.pages) pages.set(pg.title, pg);
}
for (const [p, list] of cands) {
  for (const cand of list) {
    let t = cand;
    for (let k = 0; k < 3 && norm.has(t); k++) t = norm.get(t);
    const pg = pages.get(t);
    if (!pg || pg.missing || pg.pageprops?.disambiguation !== undefined) continue;
    ja.set(p.id, { title: pg.title, qid: pg.pageprops?.wikibase_item, intro: pg.extract || '' });
    break;
  }
  if (!ja.has(p.id)) console.warn('no ja article:', p.id, list.join(' / '));
}

// 2. Wikidata: English article, image, official website
const wd = new Map();
const qids = [...new Set([...ja.values()].map((j) => j.qid).filter(Boolean))];
for (const part of chunks(qids, 50)) {
  const d = await json(`https://www.wikidata.org/w/api.php?${new URLSearchParams({ action: 'wbgetentities', ids: part.join('|'), props: 'sitelinks|claims', sitefilter: 'enwiki|jawiki', format: 'json' })}`);
  for (const [q, e] of Object.entries(d.entities)) {
    const claim = (p) => e.claims?.[p]?.[0]?.mainsnak?.datavalue?.value;
    wd.set(q, { en: e.sitelinks?.enwiki?.title, image: claim('P18'), site: claim('P856') });
  }
}

// 3. the photo: Wikidata's image, else the English article's lead image
async function leadImage(titles) {
  for (const title of [].concat(titles)) {
    const d = await json(api('en.wikipedia.org', { action: 'query', titles: title, redirects: '1', prop: 'pageimages', piprop: 'name' }));
    const f = d.query.pages[0]?.pageimage;
    if (f && !/\.svg$/i.test(f)) return f;
  }
  return null;
}
const strip = (h) => String(h || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
async function photoInfo(file) {
  const d = await json(api('commons.wikimedia.org', { action: 'query', titles: `File:${file}`, prop: 'imageinfo', iiprop: 'url|extmetadata|mime', iiurlwidth: '960' }));
  const ii = d.query.pages[0]?.imageinfo?.[0];
  if (!ii || !/jpeg|png/.test(ii.mime)) return null;
  const m = ii.extmetadata || {};
  return {
    file, src: ii.thumburl, page: ii.descriptionurl,
    author: strip(m.Artist?.value).slice(0, 80) || 'unknown',
    license: strip(m.LicenseShortName?.value) || 'see Commons',
    licenseUrl: m.LicenseUrl?.value || '',
  };
}

// the first sentence of the Japanese article (often with the reading in brackets)
function firstSentence(t) {
  const s = t.split('\n').find((l) => l.trim().length > 8) || '';
  const i = s.indexOf('。');
  const one = i > 0 ? s.slice(0, i + 1) : s;
  return one.length > 160 ? '' : one.trim();
}

mkdirSync(PHOTOS, { recursive: true });
const out = {};
for (const p of POIS) {
  const j = ja.get(p.id);
  const w = j?.qid ? wd.get(j.qid) : null;
  const rec = {};
  if (j) { rec.ja = j.title; rec.jaFirst = firstSentence(j.intro); }
  if (w?.en || EN_TITLE[p.id]) rec.en = w?.en || EN_TITLE[p.id];
  if (w?.site) rec.site = w.site;
  let file = PHOTO[p.id] || (PHOTO_FROM_EN[p.id] ? await leadImage(PHOTO_FROM_EN[p.id]) : null) || w?.image;
  if (!file && rec.en) file = await leadImage(rec.en);
  if (file) {
    const info = await photoInfo(file).catch((e) => { console.warn('  photo failed:', p.id, e.message); return null; });
    if (info) {
      const dest = `${PHOTOS}/${p.id}.jpg`;
      if (!existsSync(dest) || statSync(dest).size < 1000) {
        const buf = Buffer.from(await (await get(info.src)).arrayBuffer());
        const tmp = `${dest}.src`;
        writeFileSync(tmp, buf);
        const im = (() => { try { execFileSync('magick', ['-version']); return 'magick'; } catch { return 'convert'; } })();
        execFileSync(im, [tmp, '-auto-orient', '-resize', '800x800>', '-strip', '-interlace', 'Plane', '-quality', '80', dest]);
        execFileSync('rm', [tmp]);
        await sleep(300);
      }
      rec.photo = { src: `photos/${p.id}.jpg`, page: info.page, author: info.author, license: info.license, licenseUrl: info.licenseUrl };
    }
  }
  out[p.id] = rec;
  console.log(p.id.padEnd(28), rec.ja || '-', '|', rec.en || '-', '|', rec.photo ? `${rec.photo.license} (${rec.photo.author})` : 'no photo');
}
writeFileSync(OUT, JSON.stringify(out, null, 1));
console.log(`wrote ${OUT}: ${Object.values(out).filter((r) => r.photo).length} photos for ${POIS.length} places`);
