// The menu's backdrop: the Kyoto model itself, filmed. A few slow camera shots of real places (each a short
// dolly and turn), trains running on their timetables, lanterns and lit windows at night, the miniature lens, and
// one shot with a live coverage simulation from a real mast at Kyoto Station (computed once, in the background).
//
// Shots are given in map terms: the point looked at (world x, z), the compass bearing from it to the camera
// (degrees, clockwise from north), the camera's angle from the vertical (degrees) and its distance (m), each
// as [start, end] over the shot. sun: the sun's compass bearing for the shot (the light stays low and warm).

import * as THREE from 'three';
import { View } from '../app/view.js';
import { buildWorld } from '../app/world.js';
import { SHARED } from '../render/shared.js';
import { cityLod } from '../world/city.js';
import { landmarksLod } from '../world/landmarks.js';
import { buildLanterns } from '../world/lanterns.js';
import { Railway, serviceDay } from '../world/trains.js';
import { SIM, setSimMode } from '../rf/display.js';

export const SHOTS = [
  { id: 'higashiyama', ja: '東山', name: 'Higashiyama', note: 'Yasaka pagoda, Kiyomizu-dera beyond', at: [4060, 1300], bearing: [216, 232], polar: [66, 63], dist: [760, 640], sun: 290 },
  { id: 'station', ja: '京都駅', name: 'Kyōto Station', note: 'Kyoto Tower and the tracks, trains on their timetables', at: [2160, 2640], bearing: [40, 56], polar: [60, 57], dist: [1350, 1150], sun: 250 },
  { id: 'inari', ja: '伏見稲荷大社', name: 'Fushimi Inari-taisha', note: 'The thousand torii up Mount Inari', at: [3700, 4720], bearing: [258, 244], polar: [55, 52], dist: [1100, 950], sun: 205 },
  { id: 'kamo', ja: '鴨川', name: 'Kamo-gawa', note: 'Pontochō and Gion, the eastern hills behind', at: [3480, 520], bearing: [258, 244], polar: [62, 59], dist: [1250, 1080], sun: 200 },
  { id: 'kinkaku', ja: '金閣寺', name: 'Kinkaku-ji', note: 'The northern hills', at: [-560, -3230], bearing: [150, 165], polar: [57, 54], dist: [1050, 900], sun: 245 },
  { id: 'basin', ja: '京都盆地', name: 'The Kyoto basin', note: 'Every building, tree and contour, surveyed', at: [1700, -1800], bearing: [196, 184], polar: [66, 64], dist: [9200, 8400], sun: 265 },
  { id: 'arashiyama', ja: '嵐山', name: 'Arashiyama', note: 'Togetsukyō bridge and the western hills', at: [-5250, -420], bearing: [118, 132], polar: [56, 53], dist: [1500, 1300], sun: 230 },
  // radio: a docomo mast by Kyoto Station alone on 2.1 GHz (src/rf/engine.js), from the south and from high up
  { id: 'radio', ja: '基地局', name: 'One mast at Kyōto Station', note: 'Its 2.1 GHz signal over the surveyed buildings, computed live', at: [2150, 2600], bearing: [160, 178], polar: [50, 47], dist: [3600, 3200], sun: 250, radio: 1 },
  { id: 'radio-cells', ja: '基地局', name: 'One mast at Kyōto Station', note: 'Which of its antennas serves where', at: [2150, 2550], bearing: [20, 38], polar: [42, 40], dist: [4400, 4000], sun: 250, radio: 3 },
];

const ease = (u) => u * u * (3 - 2 * u);
const lerp = (a, b, u) => a + (b - a) * u;

export class Backdrop {
  constructor(canvas, { night = false } = {}) {
    this.view = new View(canvas);
    this.view.controls.enabled = false;
    this.view.post.setTilt(true);
    this.night = night;
    this.shot = SHOTS[0];
    this.t0 = performance.now();
    this.dur = 14000;
    this.frozen = null;
    this.radio = null; // { cov, state }
    this.fade = 0; // coverage opacity, eased towards the shot's wish
    this._pos = new THREE.Vector3();
    this._tgt = new THREE.Vector3();
    this.elev = 26; // afternoon: long shadows, and the white model stays white
    this.shift = 0; // px: the projection centre moves right by this much (the menu covers the left)
  }

  async load(progress) {
    const view = this.view;
    this.world = await buildWorld(view, progress, { pois: [] });
    this.lanterns = buildLanterns(this.world.streets.streets, this.world.terrain);
    view.scene.add(this.lanterns.group);
    const rail = await fetch(import.meta.env.BASE_URL + 'data/rail.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (rail) this.rail = new Railway(view.scene, this.world.terrain, rail);
    // the trains' clock: today in Kyoto at 17:20 (golden hour, the evening rush) or 21:10 at night, then real time
    const d = serviceDay(Date.now());
    this.clock0 = d.dayStartMs + (this.night ? 21 * 3600 + 600 : 17 * 3600 + 1200) * 1000;
    this.wall0 = Date.now();
    this.setLight();
  }

  setLight() { this.view.applyLighting(this.shot.sun ?? 250, this.night ? -14 : this.elev); }
  setNight(on) { this.night = on; this.setLight(); this.view.invalidateShadows(); }

  // cut to a shot (the caller dissolves around the cut)
  play(shot, dur = 14000) {
    this.shot = shot; this.dur = dur; this.t0 = performance.now(); this.frozen = null;
    this.setLight();
    this.view.invalidateShadows();
  }
  progress(now = performance.now()) { return this.frozen ?? Math.min(1, (now - this.t0) / this.dur); }

  // the coverage of one docomo mast by Kyoto Station, alone on 2.1 GHz: loaded and computed once, after the model
  async startRadio() {
    if (this.radio) return;
    this.radio = { state: 'loading' };
    try {
      const [{ Coverage }, cells] = await Promise.all([
        import('../rf/engine.js'),
        fetch(import.meta.env.BASE_URL + 'data/cells.json').then((r) => (r.ok ? r.json() : null)),
      ]);
      if (!cells) throw new Error('no cells');
      const cov = new Coverage(this.view.renderer, this.world, cells);
      if (!cov.supported) throw new Error('no float targets');
      // the docomo site nearest Kyoto Tower with three or four sectors
      let site = -1, bd = Infinity;
      cells.sites.forEach((s, i) => { if (s[2] !== 0 || s[5] < 3 || s[5] > 4) return; const d = Math.hypot(s[0] - 2221, s[1] - 2490); if (d < bd) { bd = d; site = i; } });
      cov.start({ op: 0, band: 'b1', site, only5g: false, bel: 'low' });
      this.radio = { state: 'running', cov, site: cells.sites[site] };
    } catch (e) {
      this.radio = { state: 'error', error: e.message };
    }
  }
  get radioReady() { return this.radio?.cov && (this.radio.cov.state === 'done' || this.radio.cov.state === 'running'); }

  frame(now, dt) {
    const view = this.view, ctl = view.controls, cam = view.camera, s = this.shot;
    view.adaptResolution(now);
    SHARED.uTime.value = now / 1000;
    // the camera along the shot
    const u = ease(this.progress(now));
    const b = THREE.MathUtils.degToRad(lerp(s.bearing[0], s.bearing[1], u));
    const p = THREE.MathUtils.degToRad(lerp(s.polar[0], s.polar[1], u));
    const r = lerp(s.dist[0], s.dist[1], u);
    const [x, z] = s.at;
    const y = this.world.terrain.surfaceY(x, z);
    this._tgt.set(x, y, z);
    this._pos.set(x + Math.sin(b) * Math.sin(p) * r, y + Math.cos(p) * r, z - Math.cos(b) * Math.sin(p) * r);
    ctl.target.copy(this._tgt);
    cam.position.copy(this._pos);
    cam.lookAt(this._tgt);
    view.update(now);
    // the subject sits in the part of the screen the menu leaves free
    const W = innerWidth, H = innerHeight, sh = Math.round(this.shift);
    const v = cam.view;
    if (sh && (!v || v.offsetX !== -sh || v.fullWidth !== W || v.fullHeight !== H)) cam.setViewOffset(W, H, -sh, 0, W, H);
    else if (!sh && v?.enabled) cam.clearViewOffset();
    // trains, lanterns
    if (this.rail) {
      const d = serviceDay(this.clock0 + (Date.now() - this.wall0));
      this.rail.update(d.secs, d.holiday ? 'hol' : 'wk', d, view.distance());
    }
    this.lanterns.update(SHARED.uNight.value, view);
    // the coverage: computing in the background, shown in the radio shots (fading in and out)
    const R = this.radio;
    if (R?.cov) {
      if (R.cov.state === 'running') R.cov.step(dt);
      const want = s.radio && this.radioReady ? 1 : 0;
      this.fade += (want - this.fade) * Math.min(1, dt / 500);
      if (this.fade < 0.01 && !want) this.fade = 0;
      if (s.radio && SIM.uSimMode.value !== s.radio) setSimMode(s.radio);
      SIM.uSimOn.value = this.fade > 0 ? 1 : 0;
      SIM.uSimA.value.set(0.7 * this.fade, 0.5 * this.fade);
    }
    // levels of detail; the cached shadow map is redrawn when what casts shadows changed
    const cp = cam.position, w = this.world;
    const mPerPx = (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / window.innerHeight;
    if (w.trees.update(cp) | cityLod(w.city, cp, mPerPx, 1.3) | landmarksLod(w.landmarks, cp)) view.invalidateShadows();
    view.syncCamera();
    view.draw();
  }
}
