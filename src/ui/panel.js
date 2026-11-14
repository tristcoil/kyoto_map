// The study card for one place: name with furigana, kanji breakdown, description, example sentence
// (furigana toggle, audio, hidden translation) and vocabulary.

import { esc, rubyHtml, nameRubyHtml, kanaOf, speak, isKanji } from './ruby.js';
import { ICON } from './icons.js';

const SEASON_JA = { spring: '春', summer: '夏', autumn: '秋', winter: '冬' };
export const PLURAL = { temple: 'Temples', shrine: 'Shrines', castle: 'Castles & palaces', district: 'Districts', street: 'Streets & markets', nature: 'Nature', landmark: 'Landmarks', museum: 'Museums' };

export class Panel {
  constructor(el, categories, wiki = {}) {
    this.el = el;
    this.categories = categories;
    this.wiki = wiki; // per place: Wikipedia articles, a Commons photo, the official site (public/data/wiki.json)
    this.poi = null;
    this.onClose = () => {};
    this.onNav = () => {};
    this.furigana = readPref('furigana', true);
  }

  show(p, { index = 0, total = 1 } = {}) {
    this.poi = p;
    const cat = this.categories[p.category] || { label: p.category, ja: '' };
    const kanjiCards = (p.kanji || []).filter((k) => [...k.c].some(isKanji)).map((k) => `
      <div class="kcard"><div class="kc" lang="ja">${esc(k.c)}</div><div class="kr" lang="ja">${esc(k.r)}</div><div class="km">${esc(k.m)}</div></div>`).join('');
    const words = (p.words || []).map((w) => `
      <li><button class="wspeak" data-say="${esc(w.kana)}" lang="ja" data-tip="Listen">${esc(w.ja)}</button><span class="wk" lang="ja">${esc(w.kana)}</span><span class="we">${esc(w.en)}</span></li>`).join('');
    const meta = [
      p.founded ? `<span>Founded <b>${p.founded < 0 ? -p.founded + ' BC' : p.founded}</b></span>` : '',
      p.unesco ? '<span><b>UNESCO</b> World Heritage</span>' : '',
      p.seasons?.length ? `<span>Best in ${p.seasons.map((s) => `<b lang="ja" title="${s}">${SEASON_JA[s] || s}</b>`).join(' ')}</span>` : '',
    ].filter(Boolean).join('');
    const w = this.wiki[p.id] || {};
    const photo = w.photo ? `
        <figure class="pc-photo">
          <img src="${import.meta.env.BASE_URL}${esc(w.photo.src)}" alt="${esc(p.en)}" decoding="async" />
          <figcaption><a href="${esc(w.photo.page)}" target="_blank" rel="noopener">Photo: ${esc(credit(w.photo.author))}, ${esc(w.photo.license)}</a></figcaption>
        </figure>` : '';
    const links = [
      w.en ? `<a class="pc-link" href="https://en.wikipedia.org/wiki/${encodeURIComponent(w.en.replace(/ /g, '_'))}" target="_blank" rel="noopener">${ICON.book}<span>Wikipedia</span>${ICON.external}</a>` : '',
      w.ja ? `<a class="pc-link" href="https://ja.wikipedia.org/wiki/${encodeURIComponent(w.ja.replace(/ /g, '_'))}" target="_blank" rel="noopener" lang="ja">${ICON.book}<span>ウィキペディア</span>${ICON.external}</a>` : '',
      w.site ? `<a class="pc-link" href="${esc(w.site)}" target="_blank" rel="noopener">${ICON.globe}<span>Official site</span>${ICON.external}</a>` : '',
    ].filter(Boolean).join('');
    this.el.className = `sheet card panel c-${p.category}${this.furigana ? '' : ' no-furigana'}`;
    this.el.innerHTML = `
      <div class="sh-head">
        <div class="sh-kicker"><i class="dot"></i>${esc(cat.label)}<span lang="ja">${esc(cat.ja || '')}</span></div>
        <button class="furi-btn pt-furi" data-tip="Readings over the kanji" aria-pressed="${this.furigana}"><span lang="ja">ふりがな</span><span class="switch" aria-checked="${this.furigana}"></span></button>
        <button class="x pt-close" aria-label="Close" data-tip="Close" data-key="Esc">${ICON.close}</button>
      </div>
      <div class="sh-scroll panel-scroll">
        ${photo}
        <div class="pc-title"><h2 class="pname" lang="ja">${nameRubyHtml(p)}</h2></div>
        <div class="pro">
          <span>${esc(p.romaji)}</span>
          <button class="speak" data-say="${esc(p.kana)}" aria-label="Listen" data-tip="Listen">${SPEAKER}</button>
        </div>
        <div class="pen">${esc(p.en)}</div>
        ${p.literal ? `<div class="lit">“${esc(p.literal)}”</div>` : ''}
        ${kanjiCards ? `<div class="kanji">${kanjiCards}</div>` : ''}
        ${p.summary ? `<p class="summary">${esc(p.summary)}</p>` : ''}
        ${p.description ? `<p class="desc">${esc(p.description)}</p>` : ''}
        ${links ? `<div class="pc-links">${links}</div>` : ''}
        ${p.sentence ? `
        <section class="sentence">
          <h3>Example <button class="speak sm" data-say="${esc(kanaOf(p.sentence.ja))}" aria-label="Listen" data-tip="Listen">${SPEAKER}</button></h3>
          <p class="sja" lang="ja">${rubyHtml(p.sentence.ja)}</p>
          <button class="reveal link">Show translation</button>
          <p class="sen" hidden>${esc(p.sentence.en)}</p>
        </section>` : ''}
        ${words ? `<section class="words"><h3>Words</h3><ul>${words}</ul></section>` : ''}
        ${w.jaFirst ? `
        <section class="jaread">
          <h3>Read it in Japanese <button class="speak sm" data-say="${esc(w.jaFirst)}" aria-label="Listen" data-tip="Listen">${SPEAKER}</button></h3>
          <p class="jr-text" lang="ja">${esc(w.jaFirst)}</p>
          <p class="jr-src">The first sentence of the Japanese Wikipedia article. The reading of the name is in brackets.</p>
        </section>` : ''}
        ${p.tip ? `<section class="tip"><h3>Did you know?</h3><p>${esc(p.tip)}</p></section>` : ''}
        ${meta ? `<div class="pmeta">${meta}</div>` : ''}
      </div>
      <div class="sh-foot panel-nav">
        <button class="x pn-prev" aria-label="Previous place" data-tip="Previous">${ICON.left}</button>
        <span>${index + 1} of ${total} · ${esc(PLURAL[p.category] || cat.label)}</span>
        <button class="x pn-next" aria-label="Next place" data-tip="Next">${ICON.right}</button>
      </div>`;
    this.el.hidden = false;
    requestAnimationFrame(() => this.el.classList.add('open'));
    this.el.querySelector('.pt-close').onclick = () => this.onClose();
    this.el.querySelector('.pt-furi').onclick = (e) => {
      this.furigana = !this.furigana;
      writePref('furigana', this.furigana);
      this.el.classList.toggle('no-furigana', !this.furigana);
      e.currentTarget.setAttribute('aria-pressed', this.furigana);
      e.currentTarget.querySelector('.switch').setAttribute('aria-checked', this.furigana);
    };
    this.el.querySelectorAll('[data-say]').forEach((b) => (b.onclick = () => speak(b.dataset.say)));
    const rev = this.el.querySelector('.reveal');
    if (rev) rev.onclick = () => { this.el.querySelector('.sen').hidden = false; rev.remove(); };
    this.el.querySelector('.pn-prev').onclick = () => this.onNav(-1);
    this.el.querySelector('.pn-next').onclick = () => this.onNav(1);
  }

  hide() {
    this.poi = null;
    this.el.classList.remove('open');
    this.el.hidden = true;
  }
}

const SPEAKER = ICON.speaker;
// Commons authors: tidy the occasional long or machine-written credit
const credit = (a) => (/machine-readable/i.test(a) ? 'Wikimedia Commons' : a.replace(/\s+from\s+.*$/i, '').slice(0, 40));

export function readPref(k, d) { try { const v = localStorage.getItem('kyoto.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } }
export function writePref(k, v) { try { localStorage.setItem('kyoto.' + k, JSON.stringify(v)); } catch { /* storage unavailable */ } }
