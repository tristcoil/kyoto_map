// The collection: 御朱印帳, a stamp book (opening a place's card stamps it).

import { esc } from './ruby.js';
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
    this.renderBadge();
  }
  has(id) { return !!this.got[id]; }
  count() { return this.pois.filter((p) => this.got[p.id]).length; }

  // returns true when this is a new stamp
  stamp(p) {
    if (this.got[p.id]) return false;
    const d = new Date();
    this.got[p.id] = `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()}`;
    writePref('stamps', this.got);
    this.renderBadge(true);
    if (!this.el.hidden) this.render();
    this.onStamp?.(p);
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
    this.el.innerHTML = `
      <div class="sh-head"><div class="sh-kicker">Collection</div><button class="x book-x" aria-label="Close" data-tip="Close" data-key="Esc">${ICON.close}</button></div>
      <div class="sh-scroll book-body">${this.sealsHtml()}</div>`;
    this.el.querySelector('.book-x').onclick = () => this.close();
    this.el.querySelectorAll('.slot').forEach((b) => (b.onclick = () => { const p = this.pois.find((q) => q.id === b.dataset.id); if (p) this.onPick(p); }));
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
}
