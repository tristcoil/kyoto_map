// 通り名の唄: Kyoto's street-name songs, sung part by part while each street lights up on the model,
// plus the address system (上ル / 下ル / 東入ル / 西入ル) as clickable lessons.

import * as THREE from 'three';
import { ICON } from './icons.js';
import { esc, speak } from './ruby.js';

const CUR = '#c8483a', PAST = '#d99a6c', CROSS = '#3e5a8a';

export class Songs {
  constructor(el, { songs, streets, guide, highlighter, view, terrain, onClose }) {
    this.el = el; this.songs = songs; this.streets = new Map(streets.map((s) => [s.id, s])); this.guide = guide;
    this.hl = highlighter; this.view = view; this.terrain = terrain; this.onClose = onClose;
    this.tab = songs[0]?.id || 'address';
    this.playing = false; this.pos = 0; this.timer = null;
  }

  open(tab = this.tab) {
    this.el.hidden = false;
    this.select(tab);
  }
  close() {
    this.stop();
    this.hl.clear(); this.hl.clearArrow();
    this.el.hidden = true;
    this.onClose();
  }

  select(tab) {
    this.stop();
    this.tab = tab;
    this.hl.clear(); this.hl.clearArrow();
    const tabs = [...this.songs.map((s) => `<button data-tab="${s.id}" class="${s.id === tab ? 'on' : ''}"><span lang="ja">${esc(s.title)}</span><small>${s.axis === 'ew' ? 'East–west' : 'North–south'}</small></button>`),
      `<button data-tab="address" class="${tab === 'address' ? 'on' : ''}"><span lang="ja">住所</span><small>Addresses</small></button>`].join('');
    const song = this.songs.find((s) => s.id === tab);
    this.el.innerHTML = `
      <div class="sh-head"><div class="sh-kicker">Street songs<span lang="ja">通り名の唄</span></div><button class="x song-x" aria-label="Close" data-tip="Close" data-key="Esc">${ICON.close}</button></div>
      <div class="song-tabs">${tabs}</div>
      ${song ? this.songHtml(song) : this.addressHtml()}`;
    this.el.querySelector('.song-x').onclick = () => this.close();
    this.el.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => this.select(b.dataset.tab)));
    if (song) this.bindSong(song); else this.bindAddress();
  }

  // ------------------------------------------------------------ songs
  songHtml(song) {
    const lines = song.lines.map((l, li) => `
      <div class="sline" data-line="${li}">
        <div class="sl-ja" lang="ja">${esc(l.ja)}</div>
        <div class="sl-parts">${l.parts.map((p, pi) => `<button class="part${p.street ? '' : ' filler'}" data-line="${li}" data-part="${pi}" lang="ja">${esc(p.sung)}</button>`).join('')}</div>
      </div>`).join('');
    return `
      <div class="sh-scroll song-body">
        <p class="song-desc">${esc(song.description)}</p>
        <div class="song-lines">${lines}</div>
      </div>
      <div class="sh-foot song-foot">
        <div class="song-now" aria-live="polite"><span class="now-hint">Press play, or tap a syllable.</span></div>
        <div class="song-ctl">
          <button class="sc-prev" aria-label="Previous" data-tip="Previous">${ICON.prev}</button>
          <button class="sc-play" aria-label="Play">${ICON.play}</button>
          <button class="sc-next" aria-label="Next" data-tip="Next">${ICON.next}</button>
        </div>
      </div>`;
  }

  bindSong(song) {
    this.seq = [];
    song.lines.forEach((l, li) => l.parts.forEach((p, pi) => this.seq.push({ li, pi, ...p })));
    this.pos = -1;
    this.el.querySelector('.sc-play').onclick = () => (this.playing ? this.stop() : this.play());
    this.el.querySelector('.sc-prev').onclick = () => { this.stop(); this.goto(Math.max(0, this.pos - 1)); };
    this.el.querySelector('.sc-next').onclick = () => { this.stop(); this.goto(Math.min(this.seq.length - 1, this.pos + 1)); };
    this.el.querySelectorAll('.part').forEach((b) => (b.onclick = () => {
      this.stop();
      const i = this.seq.findIndex((s) => s.li === +b.dataset.line && s.pi === +b.dataset.part);
      this.goto(i, true);
    }));
    // frame the part of the grid the song covers
    const ids = [...new Set(this.seq.map((s) => s.street).filter(Boolean))];
    const pts = ids.flatMap((id) => (this.hl.lines.get(id) || []).flat());
    if (pts.length) {
      // robust centre: the middle 80% of the street points
      const xs = pts.map((p) => p[0]).sort((a, b) => a - b), zs = pts.map((p) => p[1]).sort((a, b) => a - b);
      const q = (a, f) => a[Math.floor(f * (a.length - 1))];
      const cx = (q(xs, 0.1) + q(xs, 0.9)) / 2, cz = (q(zs, 0.1) + q(zs, 0.9)) / 2;
      const ext = Math.max(q(xs, 0.9) - q(xs, 0.1), q(zs, 0.9) - q(zs, 0.1));
      this.view.flyTo(new THREE.Vector3(cx, this.terrain.surfaceY(cx, cz), cz), { distance: Math.min(13000, Math.max(5000, ext * 1.7)), polar: 0.62, azimuth: 0, duration: 1.8 });
    }
  }

  play() {
    if (!this.seq?.length) return;
    this.playing = true;
    this.el.querySelector('.sc-play').innerHTML = ICON.pause;
    if (this.pos >= this.seq.length - 1) this.pos = -1;
    this.step();
  }
  stop() {
    this.playing = false;
    clearTimeout(this.timer);
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    const b = this.el.querySelector?.('.sc-play');
    if (b) b.innerHTML = ICON.play;
  }
  step() {
    if (!this.playing) return;
    if (this.pos + 1 >= this.seq.length) { this.stop(); return; }
    this.goto(this.pos + 1, true);
    const part = this.seq[this.pos];
    const lineEnd = !this.seq[this.pos + 1] || this.seq[this.pos + 1].li !== part.li;
    this.timer = setTimeout(() => this.step(), 520 + part.sung.length * 120 + (lineEnd ? 650 : 0));
  }

  goto(i, say = false) {
    if (i < 0 || !this.seq[i]) return;
    this.pos = i;
    const cur = this.seq[i];
    if (say) speak(cur.sung, 0.95);
    this.el.querySelectorAll('.part').forEach((b) => {
      const li = +b.dataset.line, pi = +b.dataset.part;
      const k = this.seq.findIndex((s) => s.li === li && s.pi === pi);
      b.classList.toggle('now', k === i);
      b.classList.toggle('done', k < i);
    });
    this.el.querySelectorAll('.sline').forEach((l) => l.classList.toggle('active', +l.dataset.line === cur.li));
    this.el.querySelector(`.sline[data-line="${cur.li}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    // light up: everything sung so far, the current street strongest
    const past = [...new Set(this.seq.slice(0, i).map((s) => s.street).filter((s) => s && s !== cur.street))];
    const entries = past.map((id) => ({ id, color: PAST, opacity: 0.55, width: 0.7 }));
    if (cur.street) entries.push({ id: cur.street, color: CUR, opacity: 0.95, width: 1.2 });
    this.hl.show(entries);
    const now = this.el.querySelector('.song-now');
    const st = cur.street && this.streets.get(cur.street);
    now.innerHTML = st
      ? `<span class="now-sung" lang="ja">${esc(cur.sung)}</span><span class="now-arrow">→</span><span class="now-ja" lang="ja">${esc(st.ja)}</span><span class="now-ro">${esc(st.romaji)}</span><span class="now-en">${esc(st.en)}${this.hl.lines.get(st.id) ? '' : ' (not on the map)'}</span>${st.note ? `<span class="now-note">${esc(st.note)}</span>` : ''}`
      : `<span class="now-sung" lang="ja">${esc(cur.sung)}</span><span class="now-en">${cur.street === null ? 'Not a street: part of the verse.' : ''}</span>`;
  }

  // ------------------------------------------------------------ addresses
  addressHtml() {
    const g = this.guide;
    if (!g) return '<p>No address guide.</p>';
    return `
      <div class="sh-scroll song-body">
        <p class="song-desc">${esc(g.intro)}</p>
        <div class="addr-terms">${g.terms.map((t) => `<div class="term"><div class="t-ja" lang="ja">${esc(t.ja)}</div><div class="t-kana" lang="ja">${esc(t.kana)}</div><div class="t-en">${esc(t.en)}</div></div>`).join('')}</div>
        <h3>Try it on the map</h3>
        <div class="ex-list">${g.examples.map((e, i) => `<button class="ex" data-i="${i}"><span class="ex-ja" lang="ja">${esc(e.ja)}</span><span class="ex-kana" lang="ja">${esc(e.kana)}</span><span class="ex-en">${esc(e.en)}</span></button>`).join('')}</div>
      </div>`;
  }

  bindAddress() {
    this.el.querySelectorAll('.ex').forEach((b) => (b.onclick = () => {
      this.el.querySelectorAll('.ex').forEach((x) => x.classList.toggle('on', x === b));
      const e = this.guide.examples[+b.dataset.i];
      this.hl.show([{ id: e.at, color: CROSS, opacity: 0.85, width: 1 }, { id: e.from, color: CUR, opacity: 0.95, width: 1.2 }]);
      const c = this.hl.crossing(e.from, e.at);
      if (!c) { this.hl.clearArrow(); return; }
      const off = { n: [0, -70], s: [0, 70], e: [70, 0], w: [-70, 0] }[e.dir] || [0, 0];
      this.hl.setArrow(c[0] + off[0], c[1] + off[1], e.dir);
      speak(e.kana, 0.9);
      this.view.flyTo(new THREE.Vector3(c[0], this.terrain.surfaceY(c[0], c[1]), c[1]), { distance: 1100, polar: 0.75, azimuth: 0, duration: 1.4 });
    }));
  }
}
