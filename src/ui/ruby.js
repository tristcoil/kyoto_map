// Furigana helpers. Sentence notation: 漢字[かんじ] — the reading applies to the run of kanji right before '['.

const KANJI = /[㐀-䶿一-鿿豈-﫿々〆ヶ]/;
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// "清水寺[きよみずでら]の舞台[ぶたい]" -> HTML with <ruby>
export function rubyHtml(src) {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const open = src.indexOf('[', i);
    if (open < 0) { out += esc(src.slice(i)); break; }
    const close = src.indexOf(']', open);
    if (close < 0) { out += esc(src.slice(i)); break; }
    // walk back over the kanji run
    let s = open;
    while (s > i && KANJI.test(src[s - 1])) s--;
    out += esc(src.slice(i, s));
    const base = src.slice(s, open), reading = src.slice(open + 1, close);
    out += base ? `<ruby>${esc(base)}<rt>${esc(reading)}</rt></ruby>` : esc(reading);
    i = close + 1;
  }
  return out;
}

// plain text without readings (for speech)
export const plain = (src) => src.replace(/\[[^\]]*\]/g, '');
// kana-only reading of the sentence (kanji runs replaced by their readings)
export function kanaOf(src) {
  return src.replace(/([㐀-䶿一-鿿豈-﫿々〆ヶ]+)\[([^\]]*)\]/g, '$2');
}

// per-character ruby for a name, from the POI `kanji` breakdown
export function nameRubyHtml(poi) {
  if (!poi.kanji || !poi.kanji.length) return esc(poi.ja);
  return poi.kanji.map((k) => (KANJI.test(k.c) ? `<ruby>${esc(k.c)}<rt>${esc(k.r)}</rt></ruby>` : esc(k.c))).join('');
}

export const isKanji = (ch) => KANJI.test(ch);

// fold macrons and case for search
export const fold = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[-‐ー\s'’]/g, '');

let jaVoice = null;
export function speak(text, rate = 0.9) {
  if (!('speechSynthesis' in window)) return false;
  const synth = window.speechSynthesis;
  if (!jaVoice) jaVoice = synth.getVoices().find((v) => /^ja/i.test(v.lang)) || null;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'ja-JP';
  if (jaVoice) u.voice = jaVoice;
  u.rate = rate;
  synth.speak(u);
  return true;
}
if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
  window.speechSynthesis.onvoiceschanged = () => { jaVoice = window.speechSynthesis.getVoices().find((v) => /^ja/i.test(v.lang)) || null; };
}
