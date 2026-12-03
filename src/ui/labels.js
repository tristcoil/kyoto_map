// HTML labels pinned to the model: places (decluttered by rank) and street names, which turn with the
// street on screen (vertical writing when a street runs up the screen, as on Japanese maps).
// Positions are projected each frame after the camera has been synced (View.syncCamera), so they never lag.

import * as THREE from 'three';
import { esc } from './ruby.js';

const v = new THREE.Vector3(), w = new THREE.Vector3();
const LABEL_OFFSET = { 'daimonji-yama': [40, -170] };
const overlaps = (placed, r) => placed.some((q) => r.x0 < q.x1 && r.x1 > q.x0 && r.y0 < q.y1 && r.y1 > q.y0);

export class Labels {
  constructor(root, view, terrain) {
    this.root = root; this.view = view; this.terrain = terrain;
    this.items = [];
    this.streetItems = [];
    this.showPlaces = true;
    this.showStreets = false;
    this.selected = null;
    this.hoverId = null;
    this.filter = null; // Set of visible categories, or null for all
    this.onPick = () => {};
  }

  setPois(pois) {
    for (const p of pois) {
      const el = document.createElement('button');
      el.className = `poi c-${p.category} r${p.rank || 2}`;
      el.dataset.id = p.id;
      el.innerHTML = `<span class="poi-dot"></span><span class="poi-text"><span class="poi-ja" lang="ja">${esc(p.ja)}</span><span class="poi-ro">${esc(p.romaji)}</span></span>`;
      el.setAttribute('aria-label', `${p.ja} ${p.romaji}`);
      el.addEventListener('click', (e) => { e.stopPropagation(); this.onPick(p); });
      el.addEventListener('pointerenter', () => { this.hoverId = p.id; });
      el.addEventListener('pointerleave', () => { if (this.hoverId === p.id) this.hoverId = null; });
      this.root.appendChild(el);
      const [ox, oz] = LABEL_OFFSET[p.id] || [0, 0];
      const y = this.terrain.surfaceY(p.x + ox, p.z + oz) + 4 + (p.lift || 0);
      // the lettering's extent to the right of the dot (kanji line or romaji line, whichever is longer)
      const tw = Math.max([...p.ja].length * ((p.rank || 2) === 1 ? 16.6 : 14.6), p.romaji.length * 6.1);
      this.items.push({ p, el, tw, pos: new THREE.Vector3(p.x + ox, y, p.z + oz), mode: null, x: 0, y: 0 });
    }
  }

  // streets: [{ meta (from data/streets.js), lines: [[ [x,z], ...], ...] }]
  setStreets(list) {
    for (const s of list) {
      const spacing = s.meta.rank === 1 ? 1500 : 900;
      const anchors = [];
      for (const line of s.lines) {
        let acc = spacing * 0.5;
        for (let i = 0; i + 1 < line.length; i++) {
          const [ax, az] = line[i], [bx, bz] = line[i + 1];
          const len = Math.hypot(bx - ax, bz - az);
          while (acc <= len) {
            const t = acc / len;
            anchors.push([ax + (bx - ax) * t, az + (bz - az) * t, (bx - ax) / len, (bz - az) / len]);
            acc += spacing;
          }
          acc -= len;
        }
      }
      const kept = [];
      for (const a of anchors) if (kept.every((k) => Math.hypot(k[0] - a[0], k[1] - a[1]) > spacing * 0.6)) kept.push(a);
      for (const [x, z, dx, dz] of kept) {
        const el = document.createElement('div');
        el.className = `street r${s.meta.rank}`;
        el.innerHTML = `<span lang="ja">${esc(s.meta.ja)}</span>`;
        el.title = `${s.meta.romaji} — ${s.meta.en}`;
        this.root.appendChild(el);
        this.streetItems.push({ s, el, pos: new THREE.Vector3(x, this.terrain.surfaceY(x, z) + 2, z), dir: new THREE.Vector3(dx, 0, dz), shown: null, vert: null });
      }
    }
  }

  // after the ground changed shape (Terrain: Steps | Smooth): the same heights above it as when they were made
  reground() {
    for (const it of this.items) it.pos.y = this.terrain.surfaceY(it.pos.x, it.pos.z) + 4 + (it.p.lift || 0);
    for (const it of this.streetItems) it.pos.y = this.terrain.surfaceY(it.pos.x, it.pos.z) + 2;
  }

  // places first, so they win every overlap; fills `placed` with the screen boxes it used
  updatePlaces(placed) {
    const cam = this.view.camera;
    const W = window.innerWidth, H = window.innerHeight;
    const dist = this.view.distance();
    const rankMax = dist < 2200 ? 3 : dist < 6500 ? 2 : 1;
    const order = this.items.slice().sort((a, b) => {
      const sa = a.p.id === this.selected ? -10 : a.p.id === this.hoverId ? -5 : a.p.rank;
      const sb = b.p.id === this.selected ? -10 : b.p.id === this.hoverId ? -5 : b.p.rank;
      return sa - sb;
    });
    for (const it of order) {
      const { p } = it;
      let mode = 'hidden';
      if (this.showPlaces && (!this.filter || this.filter.has(p.category))) {
        v.copy(it.pos).project(cam);
        if (v.z < 1 && v.x > -1.1 && v.x < 1.1 && v.y > -1.1 && v.y < 1.2) {
          const x = (v.x * 0.5 + 0.5) * W, y = (-v.y * 0.5 + 0.5) * H;
          it.x = x; it.y = y;
          // dot at the anchor, two lines of lettering to its right
          const card = { x0: x - 8, x1: x + 14 + it.tw, y0: y - 12, y1: y + 26 };
          const wants = p.id === this.selected || p.id === this.hoverId || (p.rank || 2) <= rankMax;
          const dot = { x0: x - 5, x1: x + 5, y0: y - 5, y1: y + 5 };
          if (wants && !overlaps(placed, card)) { mode = 'full'; placed.push(card); }
          // otherwise a dot, unless it would sit on another place's name (as on a printed map, minor symbols give way)
          else if (p.id === this.selected || p.id === this.hoverId || !overlaps(placed, dot)) { mode = 'dot'; placed.push(dot); }
        }
      }
      if (mode !== it.mode) {
        it.el.classList.toggle('hidden', mode === 'hidden');
        it.el.classList.toggle('mini', mode === 'dot');
        it.mode = mode;
      }
      it.el.classList.toggle('selected', p.id === this.selected);
      if (mode !== 'hidden') it.el.style.transform = `translate3d(${it.x.toFixed(1)}px, ${it.y.toFixed(1)}px, 0)`;
    }
  }

  updateStreets(placed) {
    const cam = this.view.camera;
    const W = window.innerWidth, H = window.innerHeight;
    const dist = this.view.distance();
    const srank = dist < 3800 ? 2 : dist < 11000 ? 1 : 0;
    for (const it of this.streetItems) {
      let show = false;
      if (this.showStreets && it.s.meta.rank <= srank) {
        v.copy(it.pos).project(cam);
        if (v.z < 1 && Math.abs(v.x) < 1 && Math.abs(v.y) < 1) {
          const x = (v.x * 0.5 + 0.5) * W, y = (-v.y * 0.5 + 0.5) * H;
          // the street's direction on screen
          w.copy(it.pos).addScaledVector(it.dir, 40).project(cam);
          let ang = (Math.atan2((-w.y * 0.5 + 0.5) * H - y, (w.x * 0.5 + 0.5) * W - x) * 180) / Math.PI;
          if (ang > 90) ang -= 180;
          if (ang <= -90) ang += 180;
          // steep on screen: vertical writing, tilted to follow the street; otherwise horizontal along it
          const vert = Math.abs(ang) > 58;
          const rot = vert ? (ang > 0 ? ang - 90 : ang + 90) : ang;
          const n = it.s.meta.ja.length * 8 + 6;
          const r = vert ? { x0: x - 10, x1: x + 10, y0: y - n, y1: y + n } : { x0: x - n, x1: x + n, y0: y - 10, y1: y + 10 };
          if (!overlaps(placed, r)) {
            placed.push(r);
            show = true;
            if (vert !== it.vert) { it.el.classList.toggle('ns', vert); it.vert = vert; }
            it.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) rotate(${rot.toFixed(1)}deg)`;
          }
        }
      }
      if (show !== it.shown) { it.el.classList.toggle('hidden', !show); it.shown = show; }
    }
  }
}
