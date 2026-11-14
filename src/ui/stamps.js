// The collection: 御朱印帳, a stamp book (opening a place's card stamps it), and 漢字帳, the kanji found in the
// names of the places opened so far, with how each is read in each place (寺: じ, てら, でら …).

import { esc, isKanji, speak } from './ruby.js';
import { ICON } from './icons.js';
import { readPref, writePref, PLURAL } from './panel.js';

const KANJI = /[㐀-鿿々ヶ]/;

// the characters on a seal: the name's kanji, without generic suffixes when the name is long
function sealText(p) {
  const chars = [...p.ja].filter((c) => KANJI.test(c));
  let t = chars.join('');
  if (t.length > 4) t = t.replace(/(神社|大社|神宮|寺|院|宮)$/, '') || t;
  return t.slice(0, 4) || p.ja.slice(0, 3);
}

export class Stamps {
  constructor(el, badge, { pois, categories, onPick }) {
    this.el = el; this.badge = badge; this.pois = pois; this.categories = categories; this.onPick = onPick;
    this.got = readPref('stamps', {});
    this.view = 'seals';
    this.openKanji = null;
    // every kanji in the place names, with the places it appears in and its reading and meaning there
    this.kanji = new Map();
    for (const p of pois) {
      for (const k of p.kanji || []) {
        for (const ch of [...k.c]) {
          if (!isKanji(ch)) continue;
          if (!this.kanji.has(ch)) this.kanji.set(ch, []);
          this.kanji.get(ch).push({ p, r: k.r, m: k.m });
        }
      }
    }
    this.renderBadge();
  }
  // kanji found: those in the names of the places opened so far
  foundKanji() { return [...this.kanji.keys()].filter((c) => this.kanji.get(c).some((u) => this.got[u.p.id])); }
  newKanjiOf(p) { return [...new Set((p.kanji || []).flatMap((k) => [...k.c]).filter((c) => isKanji(c) && !this.kanji.get(c).some((u) => u.p !== p && this.got[u.p.id])))]; }
  has(id) { return !!this.got[id]; }
  count() { return this.pois.filter((p) => this.got[p.id]).length; }

  // returns true when this is a new stamp
  stamp(p) {
    if (this.got[p.id]) return false;
    const fresh = this.newKanjiOf(p);
    const d = new Date();
    this.got[p.id] = `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()}`;
    writePref('stamps', this.got);
    this.renderBadge(true);
    if (!this.el.hidden) this.render();
    this.onStamp?.(p, fresh);
    return true;
  }

  sealHtml(p, big = false) {
    const t = sealText(p);
    const shape = p.category === 'shrine' ? 'sq' : p.category === 'temple' ? 'round' : 'oval';
    const rot = ((p.id.length * 37) % 13) - 6;
    return `<span class="seal ${shape}${big ? ' big' : ''} n${t.length}" style="--rot:${rot}deg" lang="ja">${[...t].map((c) => `<i>${esc(c)}</i>`).join('')}</span>`;
  }

  renderBadge(pulse = false) {
    const n = this.count();
    this.badge.textContent = n;
    this.badge.hidden = n === 0;
    if (pulse) { this.badge.classList.remove('pulse'); void this.badge.offsetWidth; this.badge.classList.add('pulse'); }
  }

  open() { this.el.hidden = false; this.render(); this.onOpen?.(); }
  close() { this.el.hidden = true; this.onClose?.(); }
  toggle() { if (this.el.hidden) this.open(); else this.close(); }

  render() {
    const tabs = `<div class="song-tabs coll-tabs"><button data-view="seals" class="${this.view === 'seals' ? 'on' : ''}"><span lang="ja">御朱印</span><small>Seals ${this.count()}</small></button><button data-view="kanji" class="${this.view === 'kanji' ? 'on' : ''}"><span lang="ja">漢字</span><small>Kanji ${this.foundKanji().length}</small></button></div>`;
    this.el.innerHTML = `
      <div class="sh-head"><div class="sh-kicker">Collection</div><button class="x book-x" aria-label="Close" data-tip="Close" data-key="Esc">${ICON.close}</button></div>
      ${tabs}
      <div class="sh-scroll book-body">${this.view === 'kanji' ? this.kanjiHtml() : this.sealsHtml()}</div>`;
    this.el.querySelector('.book-x').onclick = () => this.close();
    this.el.querySelectorAll('[data-view]').forEach((b) => (b.onclick = () => { this.view = b.dataset.view; this.render(); this.onRender?.(); }));
    this.el.querySelectorAll('.slot, .kj-place').forEach((b) => (b.onclick = () => { const p = this.pois.find((q) => q.id === b.dataset.id); if (p) this.onPick(p); }));
    this.el.querySelectorAll('.kj-tile.got').forEach((b) => (b.onclick = () => { this.openKanji = this.openKanji === b.dataset.k ? null : b.dataset.k; this.render(); }));
    this.el.querySelectorAll('[data-say]').forEach((b) => (b.onclick = () => speak(b.dataset.say)));
  }

  sealsHtml() {
    const groups = Object.entries(this.categories).map(([key, c]) => {
      const list = this.pois.filter((p) => p.category === key);
      if (!list.length) return '';
      const cells = list.map((p) => `
        <button class="slot${this.got[p.id] ? ' got' : ''}" data-id="${p.id}" data-tip="${esc(p.romaji)} · ${esc(p.en)}">
          ${this.got[p.id] ? this.sealHtml(p) : `<span class="ghost" lang="ja">${esc(p.ja)}</span>`}
          <span class="slot-name">${esc(p.romaji)}</span>
          ${this.got[p.id] ? `<span class="slot-date">${esc(this.got[p.id])}</span>` : ''}
        </button>`).join('');
      return `<div class="book-group"><span>${esc(PLURAL[key] || c.label)}</span><em>${list.filter((p) => this.got[p.id]).length} of ${list.length}</em></div><div class="slots">${cells}</div>`;
    }).join('');
    const n = this.count(), total = this.pois.length;
    return `
        <h2 class="sh-title" lang="ja"><ruby>御朱印帳<rt>ごしゅいんちょう</rt></ruby></h2>
        <div class="sh-sub">${n} of ${total} seals collected</div>
        <div class="book-meter"><i style="width:${(100 * n) / Math.max(1, total)}%"></i></div>
        <p class="book-intro">Temples and shrines in Japan hand out <i>goshuin</i>, red seals with brushed calligraphy, collected in a folding book. Open a place on the map to collect its seal.</p>
        ${groups}`;
  }

  kanjiHtml() {
    const found = new Set(this.foundKanji()), total = this.kanji.size;
    // the most frequent first: 寺, 京, 都 … are found early and come back often
    const all = [...this.kanji.entries()].sort((a, b) => (found.has(b[0]) - found.has(a[0])) || b[1].length - a[1].length);
    const tiles = all.map(([c, uses]) => found.has(c)
      ? `<button class="kj-tile got${this.openKanji === c ? ' open' : ''}" data-k="${esc(c)}" lang="ja"><b>${esc(c)}</b><small>${esc(uses.find((u) => this.got[u.p.id])?.r || '')}</small></button>`
      : '<span class="kj-tile" aria-hidden="true"></span>').join('');
    let detail = '';
    const k = this.openKanji && found.has(this.openKanji) ? this.openKanji : null;
    if (k) {
      const uses = this.kanji.get(k);
      const readings = [...new Set(uses.map((u) => u.r))];
      detail = `
        <div class="kj-detail">
          <div class="kj-big" lang="ja">${esc(k)}</div>
          <div class="kj-info">
            <div class="kj-read" lang="ja">${readings.map((r) => `<button class="chip" data-say="${esc(r)}">${esc(r)}</button>`).join('')}</div>
            <div class="kj-mean">${esc([...new Set(uses.map((u) => u.m))].slice(0, 2).join(' · '))}</div>
            <div class="kj-places">${uses.filter((u) => this.got[u.p.id]).map((u) => `<button class="kj-place" data-id="${u.p.id}" lang="ja">${esc(u.p.ja)}<small>${esc(u.r)}</small></button>`).join('')}</div>
            ${uses.some((u) => !this.got[u.p.id]) ? `<div class="kj-more">${uses.filter((u) => !this.got[u.p.id]).length} more ${uses.filter((u) => !this.got[u.p.id]).length === 1 ? 'place uses' : 'places use'} this kanji. Find them on the map.</div>` : ''}
          </div>
        </div>`;
    }
    return `
        <h2 class="sh-title" lang="ja"><ruby>漢字帳<rt>かんじちょう</rt></ruby></h2>
        <div class="sh-sub">${found.size} of ${total} kanji found</div>
        <div class="book-meter"><i style="width:${(100 * found.size) / Math.max(1, total)}%"></i></div>
        <p class="book-intro">Every place you open adds the kanji of its name. Tap one to hear its readings: the same kanji is often read differently from place to place.</p>
        ${detail}
        <div class="kj-grid">${tiles}</div>`;
  }
}
