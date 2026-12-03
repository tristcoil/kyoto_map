// Train simulator UI: the Japan-time clock, station labels and departure boards (発車標), and the card of a
// followed train with Japanese announcements (次は…、まもなく…).

import * as THREE from 'three';
import { ICON } from './icons.js';
import { serviceDay, hhmm, hhmmss } from '../world/trains.js';
import { esc, speak } from './ruby.js';
import { readPref, writePref } from './panel.js';

const DAY_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SPEEDS = [1, 10, 60, 300];
const v = new THREE.Vector3();
const ruby = (ja, kana) => (kana && kana !== ja ? `<ruby>${esc(ja)}<rt>${esc(kana)}</rt></ruby>` : esc(ja));

export class RailUI {
  constructor({ railway, view, bar, board, card, info, labelsRoot, onFollowStart, onInfo }) {
    this.rw = railway; this.view = view; this.bar = bar; this.board = board; this.card = card; this.info = info; this.root = labelsRoot;
    this.onInfo = onInfo || (() => {});
    this.onFollowStart = onFollowStart || (() => {});
    // virtual clock: real Japan time, or a simulated one running at `speed`
    this.clock = { live: true, speed: 1, paused: false, baseWall: Date.now(), baseSim: Date.now() };
    this.follow = null; // { ti, lastStop, announced }
    this.voice = readPref('railVoice', true);
    this.boardKey = null;
    this.buildBar();
    this.buildStationLabels();
  }

  simMs() {
    const c = this.clock;
    if (c.live) return Date.now();
    return c.baseSim + (c.paused ? 0 : (Date.now() - c.baseWall) * c.speed);
  }
  setClock({ live, speed, paused, simMs }) {
    const now = this.simMs();
    const c = this.clock;
    if (live !== undefined) c.live = live;
    if (speed !== undefined) c.speed = speed;
    if (paused !== undefined) c.paused = paused;
    c.baseSim = simMs ?? now;
    c.baseWall = Date.now();
    if (c.live) { c.speed = 1; c.paused = false; }
    this.renderBarState();
  }
  day() { return serviceDay(this.simMs()); }

  // ------------------------------------------------------------ clock bar
  buildBar() {
    this.bar.innerHTML = `
      <div class="rb-clock"><span class="rb-time"></span><span class="rb-day"></span></div>
      <span class="rb-count"></span>
      <span class="seg rb-ctl">
        <button class="rb-pause" aria-label="Pause or play the clock" data-tip="Pause or play the clock">${ICON.pause}</button>
        ${SPEEDS.map((s) => `<button class="rb-speed" data-s="${s}" data-tip="${s === 1 ? 'Real speed' : `${s} times faster`}">${s}×</button>`).join('')}
      </span>
      <button class="rb-now" data-tip="Back to the real time in Kyoto">Live</button>
      <button class="rb-info" aria-label="How accurate are these times?" data-tip="How accurate are these times?">${ICON.info}</button>
      <span class="rb-msg"></span>`;
    this.bar.querySelector('.rb-pause').onclick = () => this.setClock({ live: false, paused: this.clock.live ? true : !this.clock.paused });
    this.bar.querySelectorAll('.rb-speed').forEach((b) => (b.onclick = () => this.setClock({ live: +b.dataset.s === 1 && this.clock.live, speed: +b.dataset.s, paused: false })));
    this.bar.querySelector('.rb-now').onclick = () => this.setClock({ live: true });
    this.bar.querySelector('.rb-info').onclick = () => this.openInfo();
    this.renderBarState();
  }
  renderBarState() {
    const c = this.clock;
    this.bar.querySelectorAll('.rb-speed').forEach((b) => b.classList.toggle('on', !c.paused && +b.dataset.s === (c.live ? 1 : c.speed)));
    const pause = this.bar.querySelector('.rb-pause');
    pause.innerHTML = c.paused ? ICON.play : ICON.pause;
    pause.classList.toggle('on', c.paused);
    this.bar.querySelector('.rb-now').classList.toggle('on', c.live);
  }
  renderBar(d) {
    this.bar.querySelector('.rb-time').innerHTML = `${hhmmss(d.secs)}<small>JST</small>`;
    this.bar.querySelector('.rb-day').textContent = `${DAY_EN[d.dow]} · ${d.holiday ? 'Weekend timetable' : 'Weekday timetable'}`;
    const n = this.rw.active.length;
    this.bar.querySelector('.rb-count').innerHTML = `<b>${n}</b>${n === 1 ? 'train' : 'trains'}`;
    const msg = this.bar.querySelector('.rb-msg');
    if (n === 0 && (d.secs < 5.2 * 3600 || d.secs > 24.6 * 3600)) {
      if (!msg.dataset.on) {
        msg.dataset.on = '1';
        msg.innerHTML = `No trains until about 5:15 <button class="btn rb-jump">Jump to 8:00</button>`;
        msg.querySelector('.rb-jump').onclick = () => {
          const day = this.day();
          const target = day.dayStartMs + (day.secs > 20 * 3600 ? 86400e3 : 0) + 8 * 3600e3;
          this.setClock({ live: false, speed: 1, paused: false, simMs: target });
        };
      }
    } else if (msg.dataset.on) { msg.dataset.on = ''; msg.innerHTML = ''; }
  }

  // ------------------------------------------------------------ station labels (one per station place)
  buildStationLabels() {
    const groups = [];
    for (const s of this.rw.stationList) {
      let g = groups.find((q) => q.name === s.st.name && Math.hypot(q.x - s.st.x, q.z - s.st.z) < 260);
      if (!g) groups.push((g = { name: s.st.name, x: s.st.x, z: s.st.z, y: s.st.y, members: [] }));
      g.members.push(s);
    }
    this.stationGroups = groups;
    for (const g of groups) {
      const n = this.rw.nameOf(g.name);
      const el = document.createElement('button');
      el.className = 'stn hidden';
      // a transit badge: the line's colour, or ink where lines meet
      const col = new Set(g.members.map((m) => m.line.color)).size > 1 ? '#2a2724' : g.members[0].line.color;
      el.innerHTML = `<span class="stn-ico" style="background:${col}">${ICON.train}</span><span class="stn-ja" lang="ja">${esc(g.name)}</span><span class="stn-en">${esc(n.en)}</span>`;
      el.setAttribute('aria-label', `${g.name} station, departures`);
      g.tw = 26 + [...g.name].length * 12.8 + n.en.length * 5.9;
      el.onclick = (e) => { e.stopPropagation(); this.openBoard(g, 0); };
      this.root.appendChild(el);
      g.el = el;
      g.big = g.members.length > 1 || /^(京都|四条|烏丸|三条|嵐山|出町柳|京都河原町|祇園四条|二条)$/.test(g.name);
      g.pos = new THREE.Vector3(g.x, g.y + 6, g.z);
    }
  }
  // after the ground changed shape (Terrain: Steps | Smooth): Railway.reground moved the stations in place
  reground() {
    for (const g of this.stationGroups || []) { g.y = g.members[0].st.y; g.pos.y = g.y + 6; }
  }
  updateStationLabels(show, placed = []) {
    const cam = this.view.camera, W = window.innerWidth, H = window.innerHeight;
    const dist = this.view.distance();
    for (const g of this.stationGroups) {
      let ok = show && (dist < 3200 || (g.big && dist < 9000));
      if (ok) {
        v.copy(g.pos).project(cam);
        ok = v.z < 1 && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.05;
        if (ok) {
          const x = (v.x * 0.5 + 0.5) * W, y = (-v.y * 0.5 + 0.5) * H;
          const r = { x0: x - 10, x1: x + g.tw, y0: y - 10, y1: y + 10 };
          ok = !placed.some((q) => r.x0 < q.x1 && r.x1 > q.x0 && r.y0 < q.y1 && r.y1 > q.y0);
          if (ok) { placed.push(r); g.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`; }
        }
      }
      if (g.shown !== ok) { g.el.classList.toggle('hidden', !ok); g.shown = ok; }
    }
  }

  // ------------------------------------------------------------ departure board
  openBoard(g, memberIdx) {
    this.boardKey = { g, memberIdx };
    this.board.hidden = false;
    this.renderBoard();
  }
  closeBoard() { this.boardKey = null; this.board.hidden = true; }
  renderBoard() {
    if (!this.boardKey) return;
    const { g, memberIdx } = this.boardKey;
    const m = g.members[memberIdx];
    const d = this.day();
    const n = this.rw.nameOf(g.name);
    const deps = this.rw.departures(m.li, m.si, d.secs, 8);
    const rows = deps.map((x) => {
      const type = this.rw.types[x.trip[2]];
      const dest = this.rw.nameOf(this.rw.dests[x.trip[3]]);
      const mins = Math.max(0, Math.round((x.dep - d.secs) / 60));
      const when = x.dep - d.secs < 60 ? '<span lang="ja">まもなく</span>' : `${mins}<span lang="ja">分</span>`;
      return `<tr data-ti="${x.ti}" title="Follow this train"><td class="b-time">${hhmm(x.dep)}</td><td class="b-type" style="color:${type.color === '#5b6b7a' ? '#d8e3ea' : type.color}">${ruby(type.ja, type.kana)}</td><td class="b-dest">${ruby(dest.ja, dest.kana)}<small>${esc(dest.en)}</small></td><td class="b-in">${when}</td></tr>`;
    }).join('');
    const tabs = g.members.map((mm, i) => `<button class="b-tab${i === memberIdx ? ' on' : ''}" data-i="${i}" style="--c:${mm.line.color}"><i></i><span lang="ja">${esc(mm.line.ja)}</span></button>`).join('');
    this.board.innerHTML = `
      <div class="sh-head"><div class="sh-kicker">Departures<span lang="ja">発車標</span></div><button class="x b-x" aria-label="Close" data-tip="Close" data-key="Esc">${ICON.close}</button></div>
      <div class="sh-scroll">
        <h2 class="sh-title" lang="ja">${ruby(g.name, n.kana)}駅</h2>
        <div class="sh-sub">${esc(n.en)} Station</div>
        ${g.members.length > 1 ? `<div class="b-tabs">${tabs}</div>` : ''}
        <div class="b-line" style="--c:${m.line.color}"><i></i><span lang="ja">${esc(m.line.ja)}</span>${esc(m.line.en)} · <span lang="ja">${esc(m.line.op)}</span></div>
        <table class="b-led">
          <thead><tr><th><span lang="ja">発車</span><small>Dep.</small></th><th><span lang="ja">種別</span><small>Type</small></th><th><span lang="ja">行先</span><small>For</small></th><th></th></tr></thead>
          <tbody>${rows || `<tr><td colspan="4" class="b-none"><span lang="ja">本日の運転は終了しました</span><br>No more trains today</td></tr>`}</tbody>
        </table>
        <p class="b-note">${this.badge(m.line)} ${m.line.official ? 'Scheduled times from the official timetable, not live positions.' : 'Frequency and stops match a normal day; the exact minutes are approximate.'} <button class="link b-acc">How accurate?</button><br>Click a train to ride along.</p>
        <div class="b-vocab"><span lang="ja"><ruby>発車<rt>はっしゃ</rt></ruby></span><span>departure</span><span lang="ja"><ruby>種別<rt>しゅべつ</rt></ruby></span><span>train type</span><span lang="ja"><ruby>行先<rt>いきさき</rt></ruby></span><span>destination</span><span lang="ja">まもなく</span><span>arriving soon</span></div>
      </div>`;
    this.board.querySelector('.b-x').onclick = () => this.closeBoard();
    this.board.querySelector('.b-acc').onclick = () => this.openInfo(m.line.id);
    this.board.querySelectorAll('.b-tab').forEach((b) => (b.onclick = () => { this.boardKey.memberIdx = +b.dataset.i; this.renderBoard(); }));
    this.board.querySelectorAll('tr[data-ti]').forEach((tr) => (tr.onclick = () => this.startFollow(+tr.dataset.ti, true)));
  }

  // ------------------------------------------------------------ following a train
  startFollow(ti, waitIfNotYet = false) {
    this.follow = { ti, lastStop: -1, near: -1, wait: waitIfNotYet };
    this.rw.followed = ti;
    this.card.hidden = false;
    this.onFollowStart();
    this.flown = false;
    this.renderCard(true);
  }
  stopFollow() {
    this.follow = null;
    this.rw.followed = null;
    this.card.hidden = true;
  }
  say(text) { if (this.voice) speak(text, 1.0); }

  renderCard(full = false) {
    const f = this.follow;
    if (!f) return;
    const trip = this.rw.data.trips[this.rw.dayKey][f.ti];
    if (!trip) { this.stopFollow(); return; }
    const d = this.day();
    const line = this.rw.lines[trip[0]];
    const type = this.rw.types[trip[2]];
    const dest = this.rw.nameOf(this.rw.dests[trip[3]]);
    const st = this.rw.tripState(trip, d.secs);
    const stops = this.rw.stops(trip);
    let status;
    if (!st) {
      const first = stops.find((s) => !s.edge);
      status = d.secs < trip[8] ? `Departs ${first ? `<span lang="ja">${esc(first.name)}</span>` : ''} at ${hhmm(trip[8])}` : '<span lang="ja">終点に到着しました</span> · arrived';
    } else if (!st.moving) {
      const here = stops[st.k];
      status = here.edge ? 'Entering the map' : `<span lang="ja">${ruby(here.name, this.rw.nameOf(here.name).kana)}に<ruby>停車中<rt>ていしゃちゅう</rt></ruby></span> · stopped`;
    } else {
      const nx = stops[st.next];
      status = nx.edge ? 'Leaving the map' : `<span lang="ja"><ruby>次<rt>つぎ</rt></ruby>は ${ruby(nx.name, this.rw.nameOf(nx.name).kana)}</span> · next: ${esc(this.rw.nameOf(nx.name).en)} ${hhmm(nx.dep >= 0 && st.next < stops.length - 1 ? nx.dep : nx.arr)}`;
    }
    const speed = st ? Math.round(st.speed * 3.6) : 0;
    if (full || !this.card.querySelector('.tc-stops')) {
      this.card.innerHTML = `
        <div class="sh-head"><div class="sh-kicker tc-line" style="--c:${line.color}"><i></i><span lang="ja">${esc(line.ja)}</span><span class="tc-op">${esc(line.en)}</span></div><button class="x tc-x" aria-label="Stop following" data-tip="Stop following" data-key="Esc">${ICON.close}</button></div>
        <div class="sh-scroll" style="--c:${line.color}">
          <div class="tc-main" lang="ja"><span class="tc-type" style="background:${type.color}">${ruby(type.ja, type.kana)}</span><span>${ruby(dest.ja, dest.kana)} <ruby>行<rt>ゆ</rt></ruby>き</span></div>
          <div class="tc-en">${esc(type.en)} for ${esc(dest.en)} · <span lang="ja">${esc(line.op)}</span></div>
          <div class="tc-status"></div>
          <div class="tc-meter"><span class="tc-speed"></span><button class="tc-src" data-tip="How accurate is this?">${this.badge(line)}</button></div>
          <ol class="tc-stops"></ol>
        </div>
        <div class="sh-foot"><button class="set-row tc-voice"><span class="set-label">Station announcements <span lang="ja">車内放送</span></span><span class="switch" aria-checked="${this.voice}"></span></button></div>`;
      this.card.querySelector('.tc-x').onclick = () => this.stopFollow();
      this.card.querySelector('.tc-src').onclick = () => this.openInfo(line.id);
      this.card.querySelector('.tc-voice').onclick = (e) => { this.voice = !this.voice; writePref('railVoice', this.voice); e.currentTarget.querySelector('.switch').setAttribute('aria-checked', this.voice); };
    }
    this.card.querySelector('.tc-status').innerHTML = status;
    this.card.querySelector('.tc-speed').innerHTML = `${speed} km/h`;
    const k = st ? st.k : -1;
    const list = stops.map((s, i) => (s.edge ? '' : `<li class="${i < k || (i === k && st && st.moving) ? 'past' : i === k ? 'now' : ''}"><span lang="ja">${esc(s.name)}</span><em>${hhmm(s.dep >= 0 ? s.dep : s.arr)}</em></li>`)).join('');
    const ol = this.card.querySelector('.tc-stops');
    if (ol.dataset.k !== String(k) || full) { ol.innerHTML = list; ol.dataset.k = String(k); ol.querySelector('.now, li:not(.past)')?.scrollIntoView({ block: 'nearest' }); }
    // announcements on departure and on approach
    if (st && st.moving) {
      const nx = stops[st.next];
      if (!nx.edge && f.lastStop !== st.k) {
        f.lastStop = st.k;
        const kana = this.rw.nameOf(nx.name).kana;
        const terminal = st.next === stops.length - 1 || (stops[st.next + 1] && stops[st.next + 1].edge && false);
        this.say(terminal ? `次は、終点、${kana}です。` : `次は、${kana}、${kana}です。`);
      }
      if (!nx.edge && f.near !== st.next && nx.arr - d.secs < 22 && nx.arr - d.secs > 0) {
        f.near = st.next;
        this.say(`まもなく、${this.rw.nameOf(nx.name).kana}です。`);
      }
    }
  }

  // ------------------------------------------------------------ per frame
  tick() {
    const d = this.day();
    if (!this._t || performance.now() - this._t > 250) {
      this._t = performance.now();
      this.renderBar(d);
      if (this.follow) this.renderCard();
      if (this.boardKey && (!this._tb || performance.now() - this._tb > 5000)) { this._tb = performance.now(); this.renderBoard(); }
    }
    return d;
  }

  badge(line) {
    return line.official
      ? '<span class="acc acc-off" lang="ja">公式時刻表<small>official</small></span>'
      : '<span class="acc acc-pat" lang="ja">概算ダイヤ<small>approximate</small></span>';
  }

  // ------------------------------------------------------------ how accurate are the times?
  openInfo(lineId = null) {
    const el = this.info;
    const lines = this.rw.lines.filter((l, i, a) => a.findIndex((q) => q.id === l.id) === i);
    // e.g. 特急 10分おき (every 10 minutes)
    const fmtHw = (hw) => Object.entries(hw || {}).map(([k, m]) => `${esc(this.rw.types.find((t) => t.key === k)?.ja || k)} ${Math.round(m)}分おき`).join(' · ') || '–';
    const official = lines.filter((l) => l.official), approx = lines.filter((l) => !l.official);
    const fetched = official[0]?.timing?.fetched;
    const row = (l) => {
      const t = l.timing || {};
      const ref = t.ref && t.ref.from ? `calibrated: ${esc(t.ref.from)} → ${esc(t.ref.to)} ${t.ref.minutes} min` : t.ref && t.ref.like ? 'calibrated like its sister line' : l.official ? '' : 'uncalibrated';
      return `<tr class="${l.id === lineId ? 'hl' : ''}"><td><i style="background:${l.color}"></i></td><td><span lang="ja">${esc(l.ja)}</span><small>${esc(l.en)}</small></td><td>${this.badge(l)}</td><td class="hw" lang="ja">${fmtHw(t.headways)}<small>${ref}</small></td></tr>`;
    };
    el.innerHTML = `
      <div class="ri-head"><div><div class="ri-kicker" lang="ja">時刻表について</div><div class="ri-title">How the train times are made, and how far to trust them</div></div><button class="x ri-x" aria-label="Close" data-tip="Close" data-key="Esc">${ICON.close}</button></div>
      <div class="ri-body">
        <div class="ri-callout"><b>Not live tracking.</b> Every train is drawn where its <i>timetable</i> says it should be at this moment, in Japan time from your device's clock. Delays, cancellations and crowding are not shown.</div>
        <h4><span class="acc acc-off" lang="ja">公式時刻表<small>official</small></span> Karasuma &amp; Tōzai subway lines</h4>
        <ul>
          <li>Every train comes from the Kyoto City Transportation Bureau's published timetable (open data): weekday and Saturday/holiday, both directions, including the through trains to Kintetsu and to Keihan's Biwako-Hamaōtsu line. ${fetched ? `Downloaded ${fetched}.` : ''}</li>
          <li><b>Accuracy:</b> departure times are exact to the minute (as published). Between stations the train is moved with an accelerate–cruise–brake profile and each stop is assumed to last 20 s, so a train running on time is shown within about <b>±30 s</b> of where it really is.</li>
          <li><b>Not included:</b> extra trains on special days (festivals, autumn-weekend extras) and timetable changes after the download date (Japanese operators usually revise timetables in March).</li>
        </ul>
        <h4><span class="acc acc-pat" lang="ja">概算ダイヤ<small>approximate</small></span> All other lines</h4>
        <ul>
          <li>Keihan, Hankyu, JR, Kintetsu, the Shinkansen, Randen and Eizan publish no open timetable data, so these trains are generated from each line's <b>normal service pattern</b>: which train types run, where they stop and how often (for example a limited express, a semi-express and a local every 10 minutes on Hankyu).</li>
          <li><b>Accuracy:</b> how often trains come, and where they stop, matches a normal day; <b>the exact minute of any one train does not</b>: expect up to half its interval earlier or later (about ±5 min on a 10-minute service).</li>
          <li><b>Travel times</b> come from the real length of the track with the same motion model, then are scaled so one reference journey per line takes its published time (e.g. Randen Shijō-Ōmiya → Arashiyama 24 min). Tested against the official subway timetable, this model lands within <b>±25 s per station gap</b> on average.</li>
          <li><b>Not modelled:</b> rush-hour extras, the first and last trains of the day, expresses overtaking locals at passing stations (on screen they may pass through each other), and special trains such as sightseeing services.</li>
        </ul>
        <table class="ri-table">
          <thead><tr><th></th><th>Line</th><th>Timetable</th><th>Daytime interval (weekday)</th></tr></thead>
          <tbody>${official.map(row).join('')}${approx.map(row).join('')}</tbody>
        </table>
        <p class="ri-note">For real journeys, check the operator's timetable or a route planner. The point of this simulator is to show how Kyoto moves, and to practise reading 発車標 and listening to 車内放送.</p>
      </div>`;
    el.hidden = false;
    el.querySelector('.ri-x').onclick = () => { el.hidden = true; };
    el.querySelector('tr.hl')?.scrollIntoView({ block: 'center' });
    this.onInfo();
  }
  closeInfo() { if (this.info) this.info.hidden = true; }

  // nearest train to a screen point (for clicks)
  pick(px, py) {
    const cam = this.view.camera, W = window.innerWidth, H = window.innerHeight;
    let best = null, bd = 24 * 24;
    for (const a of this.rw.active) {
      v.set(a.x, a.y + 2, a.z).project(cam);
      if (v.z > 1) continue;
      const x = (v.x * 0.5 + 0.5) * W, y = (-v.y * 0.5 + 0.5) * H;
      const dd = (x - px) ** 2 + (y - py) ** 2;
      if (dd < bd) { bd = dd; best = a; }
    }
    return best;
  }
}
