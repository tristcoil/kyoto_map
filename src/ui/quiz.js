// 「どこ？」 quiz: a place name is shown in Japanese, or a photo of the place, and you find it on the model.
// Labels turn into bare dots.

import { esc, nameRubyHtml, speak } from './ruby.js';
import { ICON } from './icons.js';

export class Quiz {
  constructor(el, { pois, labels, onFly, onEnd, wiki = {} }) {
    this.el = el; this.pois = pois; this.labels = labels; this.onFly = onFly; this.onEnd = onEnd; this.wiki = wiki;
    this.active = false;
  }

  start() {
    const pool = this.pois.filter((p) => (p.rank || 2) <= 2);
    this.queue = shuffle(pool).slice(0, 10);
    this.i = 0; this.score = 0; this.tries = 0;
    this.active = true;
    this.labels.quiz = true;
    this.el.hidden = false;
    this.ask();
  }

  stop() {
    this.active = false;
    this.labels.quiz = false;
    this.el.hidden = true;
    this.onEnd();
  }

  ask() {
    const p = (this.current = this.queue[this.i]);
    this.tries = 0;
    // every other question is a photo: where was it taken? (the name appears with the hint, or the answer)
    const photo = this.i % 2 === 1 ? this.wiki[p.id]?.photo : null;
    this.photoRound = !!photo;
    this.el.innerHTML = `
      <div class="sh-head"><div class="sh-kicker">Quiz<span class="q-score">${this.i + 1} of ${this.queue.length} · ${this.score} ${this.score === 1 ? 'point' : 'points'}</span></div><button class="x q-x" aria-label="End quiz" data-tip="End quiz" data-key="Esc">${ICON.close}</button></div>
      <div class="q-bar"><i style="width:${(100 * this.i) / this.queue.length}%"></i></div>
      <div class="sh-scroll">
        <div class="q-ask">${photo ? 'Where was this photo taken?' : 'Find this place on the map'}</div>
        ${photo ? `<figure class="pc-photo q-photo"><img src="${import.meta.env.BASE_URL}${esc(photo.src)}" alt="A photo of the place to find" decoding="async" /><figcaption><a href="${esc(photo.page)}" target="_blank" rel="noopener">Photo: Wikimedia Commons, ${esc(photo.license)}</a></figcaption></figure>` : ''}
        <div class="q-name" lang="ja"${photo ? ' hidden' : ''}>${nameRubyHtml(p)}</div>
        <div class="q-msg" aria-live="polite">Click its dot on the model.</div>
        <div class="q-row"><button class="btn q-hint">Hint</button><button class="btn q-say">${ICON.speaker}Listen</button><button class="btn q-skip">Skip</button></div>
      </div>`;
    this.el.classList.add('furi-off');
    this.el.querySelector('.q-x').onclick = () => this.stop();
    this.el.querySelector('.q-hint').onclick = (e) => {
      this.el.classList.remove('furi-off');
      this.el.querySelector('.q-name').hidden = false;
      this.el.querySelector('.q-msg').innerHTML = `${esc(p.romaji)} · ${esc(p.en)}`;
      e.currentTarget.disabled = true;
      this.tries = Math.max(this.tries, 1);
    };
    this.el.querySelector('.q-say').onclick = () => speak(p.kana);
    this.el.querySelector('.q-skip').onclick = () => this.reveal(false);
  }

  // called when a dot is clicked during the quiz
  pick(p) {
    if (!this.active || !this.current) return;
    if (p.id === this.current.id) {
      const pts = this.tries === 0 ? 3 : this.tries === 1 ? 2 : 1;
      this.score += pts;
      this.reveal(true, pts);
    } else {
      this.tries++;
      const msg = this.el.querySelector('.q-msg');
      msg.innerHTML = `That's <b lang="ja">${esc(p.ja)}</b> (${esc(p.romaji)}). Try again!`;
      this.el.classList.remove('shake'); void this.el.offsetWidth; this.el.classList.add('shake');
    }
  }

  reveal(ok, pts = 0) {
    const p = this.current;
    this.current = null;
    this.el.classList.remove('furi-off');
    this.el.querySelector('.q-name').hidden = false;
    this.onFly(p);
    const last = this.i + 1 >= this.queue.length;
    this.el.querySelector('.q-msg').innerHTML = ok ? `<b class="ok" lang="ja">正解！</b> +${pts} · ${esc(p.romaji)}, ${esc(p.en)}` : `It was here: ${esc(p.romaji)}, ${esc(p.en)}.`;
    const row = this.el.querySelector('.q-row');
    row.innerHTML = `<button class="btn primary q-next">${last ? 'See your score' : 'Next place'}${last ? '' : ICON.right}</button>`;
    row.querySelector('.q-next').onclick = () => {
      this.i++;
      if (this.i >= this.queue.length) this.finish();
      else this.ask();
    };
  }

  finish() {
    const max = this.queue.length * 3;
    const grade = this.score >= max * 0.85 ? '素晴らしい！' : this.score >= max * 0.5 ? 'よくできました！' : 'がんばって！';
    this.el.innerHTML = `
      <div class="sh-head"><div class="sh-kicker">Quiz<span class="q-score">Finished</span></div><button class="x q-x" aria-label="Close" data-tip="Close" data-key="Esc">${ICON.close}</button></div>
      <div class="q-bar"><i style="width:100%"></i></div>
      <div class="sh-scroll">
        <div class="q-ask">${this.score} of ${max} points</div>
        <div class="q-name" lang="ja">${grade}</div>
        <div class="q-row"><button class="btn primary q-again">Play again</button></div>
      </div>`;
    this.el.querySelector('.q-x').onclick = () => this.stop();
    this.el.querySelector('.q-again').onclick = () => this.start();
  }
}

function shuffle(a) {
  const b = a.slice();
  for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; }
  return b;
}
