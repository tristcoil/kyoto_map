import fs from 'node:fs';
import path from 'node:path';

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// POST a query to Overpass, cache the raw response under <cacheDir>/<name>.
// Busy servers answer 429/502/503/504 at once: back off exponentially (capped) and rotate mirrors.
export async function overpass(query, name, { cacheDir = '.cache/osm', parse = 'json', attempts = 60 } = {}) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const file = path.join(cacheDir, name);
  if (fs.existsSync(file) && fs.statSync(file).size > 0) {
    const raw = fs.readFileSync(file, 'utf8');
    return parse === 'json' ? JSON.parse(raw) : raw;
  }
  let lastErr;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const url = ENDPOINTS[attempt % ENDPOINTS.length];
    const wait = Math.min(90000, 4000 * 1.4 ** attempt) * (0.7 + Math.random() * 0.6);
    try {
      const t0 = Date.now();
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'User-Agent': 'osm-data-fetch/1.0', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(query),
        signal: AbortSignal.timeout(420000),
      });
      if (!res.ok) {
        const body = (await res.text()).slice(0, 120).replace(/\s+/g, ' ');
        console.log(`  ${name}: HTTP ${res.status} (${new URL(url).host}) ${/capacity|busy|rate/i.test(body) ? 'busy' : body}; retry in ${(wait / 1000).toFixed(0)}s`);
        await sleep(wait);
        continue;
      }
      const raw = await res.text();
      if (parse === 'json') {
        const j = JSON.parse(raw);
        if (j.remark && /runtime error|timed out|out of memory/i.test(j.remark)) throw new Error(j.remark);
      }
      fs.writeFileSync(file, raw);
      console.log(`  ${name}: ${(raw.length / 1e6).toFixed(1)} MB in ${((Date.now() - t0) / 1000).toFixed(0)}s (${new URL(url).host})`);
      return parse === 'json' ? JSON.parse(raw) : raw;
    } catch (e) {
      lastErr = e;
      console.log(`  ${name}: ${e.message.slice(0, 120)}; retry in ${(wait / 1000).toFixed(0)}s`);
      await sleep(wait);
    }
  }
  throw lastErr || new Error(`${name}: gave up`);
}
