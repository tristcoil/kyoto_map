// The radio path in 3D: the ray from the antenna to a clicked spot, coloured by what it passes through (clear,
// buildings, hills), the first Fresnel zone as a translucent ribbon in the ray's vertical plane, and the
// diffraction point of the Bullington construction; and, for a selected site, its antennas' beams (half-power
// width, tilt) as translucent wedges.
//
// The model on screen is stylised (terrain in 10 m terraces drawn 1.6× taller, buildings 1.3× taller), so real
// heights are mapped onto it as: visual ground + 1.3 × (height above the real ground). That keeps every
// "above / below the roof" relation of the computation true in the picture.
//
// Frames. Paths and antennas are in the simulation's frame; the drawing goes into the object passed as `scene` (the
// Kyoto scene, or a group mapping that frame into the scene: the Japan mode's area). terrain.surfaceY(x, z) is the
// drawn ground in that frame; refreshHeights() draws the last path and beams again on the ground as it is now.

import * as THREE from 'three';
import { VISIONS, VISION } from '../rf/display.js';

const H_SCALE = 1.3;

export class RfLink {
  constructor(scene, terrain) {
    this.terrain = terrain;
    this.group = new THREE.Group();
    this.group.name = 'rflink';
    this.group.renderOrder = 10;
    scene.add(this.group);
    this.path = new THREE.Group();
    this.beams = new THREE.Group();
    this.group.add(this.path, this.beams);
  }

  // visual position of a real point: (x, z) on the map, h metres above sea level where the real ground is g
  vis(x, z, h, g) { return new THREE.Vector3(x, this.terrain.surfaceY(x, z) + H_SCALE * (h - g), z); }

  clearGroup(g) {
    for (const o of [...g.children]) { g.remove(o); o.geometry?.dispose(); o.material?.dispose(); }
    if (g === this.path) this.last = null; else if (g === this.beams) this.lastSite = null;
  }
  clear() { this.clearGroup(this.path); this.clearGroup(this.beams); }
  clearPath() { this.clearGroup(this.path); }

  // t: a traced path (src/rf/path.js)
  showPath(t) {
    this.clearPath();
    this.last = t;
    const cause = VISIONS[VISION.key].cause; // line of sight, buildings, hills, trees
    const D = t.D, AE = 8494666.667;
    // points from the antenna to the receiver, each with its class
    const pts = [{ p: this.vis(t.tx.x, t.tx.z, t.tx.h, t.tx.ground), cls: 0, r1: 0, s: D, q: null }];
    for (const q of t.samples.slice().reverse()) {
      const bul = (q.s * (D - q.s)) / (2 * AE);
      const cls = q.ray < q.g + bul ? 2 : q.ray < q.top + bul ? 1 : 0;
      pts.push({ p: this.vis(q.x, q.z, q.ray, q.g), cls, r1: Math.sqrt((t.lam * q.s * (D - q.s)) / D), s: q.s, q });
    }
    pts.push({ p: this.vis(t.x, t.z, t.rx.h, t.rx.ground), cls: pts[pts.length - 1].cls, r1: 0, s: 0, q: null });
    // the ray: one tube per run of the same class
    let run = [pts[0]];
    const flush = (cls) => {
      if (run.length < 2) return;
      const curve = new THREE.CatmullRomCurve3(run.map((r) => r.p), false, 'centripetal');
      const geo = new THREE.TubeGeometry(curve, Math.max(2, run.length * 2), 1.6, 6, false);
      const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: new THREE.Color(cause[cls]), depthTest: false, transparent: true, opacity: 0.95 }));
      mesh.renderOrder = 12;
      mesh.userData.noAO = true;
      this.path.add(mesh);
    };
    for (let i = 1; i < pts.length; i++) {
      run.push(pts[i]);
      if (i === pts.length - 1 || pts[i + 1].cls !== pts[i].cls) { flush(pts[i].cls); run = [pts[i]]; }
    }
    // the first Fresnel zone: a vertical ribbon ray ± r1 (heights mapped like everything else)
    const pos = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const ra = a.r1 * H_SCALE, rb = b.r1 * H_SCALE;
      pos.push(a.p.x, a.p.y - ra, a.p.z, b.p.x, b.p.y - rb, b.p.z, b.p.x, b.p.y + rb, b.p.z);
      pos.push(a.p.x, a.p.y - ra, a.p.z, b.p.x, b.p.y + rb, b.p.z, a.p.x, a.p.y + ra, a.p.z);
    }
    const fg = new THREE.BufferGeometry();
    fg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const fz = new THREE.Mesh(fg, new THREE.MeshBasicMaterial({ color: new THREE.Color(cause[0]), transparent: true, opacity: 0.13, side: THREE.DoubleSide, depthWrite: false, depthTest: false }));
    fz.renderOrder = 11;
    fz.userData.noAO = true;
    this.path.add(fz);
    // the receiver and the diffraction point
    const dot = (p, color, r) => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(r, 16, 10), new THREE.MeshBasicMaterial({ color, depthTest: false }));
      m.position.copy(p); m.renderOrder = 13; m.userData.noAO = true;
      this.path.add(m);
    };
    dot(pts[pts.length - 1].p, 0x1d1b18, 4.5);
    dot(pts[pts.length - 1].p, 0xffffff, 2.6);
    const B = t.dsm.point;
    // the diffraction point, when it is near the ray (behind a tall neighbour it can stand hundreds of metres up)
    if (B && (B.v > -0.78 || !t.dsm.los) && B.h < Math.max(t.tx.h, t.rx.h) + 40) {
      const s = B.d * 1000, x = t.x + ((t.tx.x - t.x) * s) / D, z = t.z + ((t.tx.z - t.z) * s) / D;
      // the ground under that point, for the height mapping
      let g = t.rx.ground, bestD = Infinity;
      for (const q of t.samples) if (Math.abs(q.s - s) < bestD) { bestD = Math.abs(q.s - s); g = q.g; }
      const bul = (s * (D - s)) / (2 * AE);
      dot(this.vis(x, z, B.h - bul, g), 0x1d1b18, 3.4);
    }
    if (this.trackGround) this._gk = this.groundKey();
  }

  // the antennas of a site: wedges of the modelled half-power beam, tilted down, ~250 m long
  // secs: antennas; color: one colour, or (sector, index) → colour; dim(sector): drawn faint (left out of a run)
  showSite(secs, color, dim = null) {
    this.clearGroup(this.beams);
    if (!secs?.length) return;
    this.lastSite = [secs, color, dim];
    secs.forEach((s, idx) => {
      const col = typeof color === 'function' ? color(s, idx) : color, faint = dim ? dim(s) : false;
      const top = this.vis(s.x, s.z, s.hAbs, s.ground);
      const L = 250, half = s.omni ? Math.PI : ((s.bwH / 2) * Math.PI) / 180, n = s.omni ? 32 : 12;
      const tilt = (s.tilt * Math.PI) / 180;
      const pos = [];
      for (let k = 0; k < n; k++) {
        const a0 = (s.omni ? 0 : s.az) - half + (2 * half * k) / n, a1 = (s.omni ? 0 : s.az) - half + (2 * half * (k + 1)) / n;
        const drop = L * Math.tan(tilt) * H_SCALE;
        const p0 = [top.x + Math.sin(a0) * L, top.y - drop, top.z - Math.cos(a0) * L];
        const p1 = [top.x + Math.sin(a1) * L, top.y - drop, top.z - Math.cos(a1) * L];
        pos.push(top.x, top.y, top.z, ...p0, ...p1);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: new THREE.Color(col), transparent: true, opacity: faint ? 0.06 : 0.26, side: THREE.DoubleSide, depthWrite: false }));
      mesh.renderOrder = 9;
      mesh.userData.noAO = true;
      this.beams.add(mesh);
      // the boresight
      const a = s.omni ? null : s.az;
      if (a !== null) {
        const drop = L * Math.tan(tilt) * H_SCALE;
        const lg = new THREE.BufferGeometry().setFromPoints([top, new THREE.Vector3(top.x + Math.sin(a) * L * 1.15, top.y - drop * 1.15, top.z - Math.cos(a) * L * 1.15)]);
        const line = new THREE.Line(lg, new THREE.LineBasicMaterial({ color: new THREE.Color(col), transparent: true, opacity: faint ? 0.25 : 0.95 }));
        line.renderOrder = 9;
        this.beams.add(line);
      }
    });
    if (this.trackGround) this._gk = this.groundKey();
  }

  // the drawn ground changed (tiles streamed in): the last path and beams again, on it, when the ground under them
  // moved. trackGround (a host whose ground streams in sets it): each drawing notes the ground it stood on (read at
  // the antennas, the receiver and every sample of the path), so that an unchanged ground costs no redraw
  groundKey() {
    const t = this.last, site = this.lastSite;
    let h = 0, n = 0;
    const at = (x, z) => { h += this.terrain.surfaceY(x, z) * (1 + ++n * 1e-3); };
    if (t) { at(t.tx.x, t.tx.z); at(t.x, t.z); for (const q of t.samples) at(q.x, q.z); }
    if (site) for (const s of site[0]) at(s.x, s.z);
    return { t, site, h };
  }
  refreshHeights() {
    const t = this.last, site = this.lastSite;
    if (!t && !site) return false;
    const k = this.groundKey(), g = this._gk;
    if (g && k.t === g.t && k.site === g.site && k.h === g.h) return false;
    // (showPath and showSite note the ground they drew on, under the drawings they made: the next call compares
    // against those)
    if (t) this.showPath(t);
    if (site) this.showSite(...site);
    return true;
  }
  // everything: the drawings and the group (a host that replaces the simulation area)
  dispose() {
    this.clear();
    this.group.parent?.remove(this.group);
  }
}
