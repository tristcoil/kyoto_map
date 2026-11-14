// Temples, shrines, castle and palace buildings from their real OSM footprints, simplified to oriented
// boxes with Japanese roofs (hip / gable with deep eaves), pagodas as stacked tiers. Merged per chunk with
// vertex colours: wood or vermilion walls, tile / bark roofs.

import * as THREE from 'three';
import { useShared } from '../render/shared.js';

const CHUNK = 1500;
// record: [cx, cz, w, d, a, wall, roofH, roof (1 gable, 2 hip), style (0 temple, 1 shrine, 2 castle, 3 palace), kind (0 hall, 1 pagoda, 2 gate, 3 modern, 4 wall), stories]

class Mesher {
  constructor() { this.pos = []; this.col = []; }
  setFrame(cx, y0, cz, a) { this.cx = cx; this.y0 = y0; this.cz = cz; this.c = Math.cos(-a); this.s = Math.sin(-a); }
  // local (u along long side, v across) -> world
  P(u, y, v) { return [this.cx + u * this.c + v * this.s, this.y0 + y, this.cz - u * this.s + v * this.c]; }
  tri(a, b, c, col) { this.pos.push(...a, ...b, ...c); for (let i = 0; i < 3; i++) this.col.push(col[0], col[1], col[2]); }
  quad(a, b, c, d, col) { this.tri(a, b, c, col); this.tri(a, c, d, col); }
  // axis-aligned (local) box without bottom
  box(u0, u1, y0, y1, v0, v1, col) {
    const P = (u, y, v) => this.P(u, y, v);
    this.quad(P(u0, y0, v1), P(u1, y0, v1), P(u1, y1, v1), P(u0, y1, v1), col); // +v
    this.quad(P(u1, y0, v0), P(u0, y0, v0), P(u0, y1, v0), P(u1, y1, v0), col); // -v
    this.quad(P(u1, y0, v1), P(u1, y0, v0), P(u1, y1, v0), P(u1, y1, v1), col); // +u
    this.quad(P(u0, y0, v0), P(u0, y0, v1), P(u0, y1, v1), P(u0, y1, v0), col); // -u
    this.quad(P(u0, y1, v1), P(u1, y1, v1), P(u1, y1, v0), P(u0, y1, v0), col); // top
  }
  // roof over a W x D eave rectangle at height y, ridge at y + h; hip if ridge < 2W
  roof(W, D, y, h, ridge, t, col, under) {
    const P = (u, yy, v) => this.P(u, yy, v);
    const r = Math.min(ridge, 2 * W) / 2;
    // fascia band and underside
    this.quad(P(-W, y - t, D), P(W, y - t, D), P(W, y, D), P(-W, y, D), col);
    this.quad(P(W, y - t, -D), P(-W, y - t, -D), P(-W, y, -D), P(W, y, -D), col);
    this.quad(P(W, y - t, D), P(W, y - t, -D), P(W, y, -D), P(W, y, D), col);
    this.quad(P(-W, y - t, -D), P(-W, y - t, D), P(-W, y, D), P(-W, y, -D), col);
    this.quad(P(-W, y - t, -D), P(W, y - t, -D), P(W, y - t, D), P(-W, y - t, D), under);
    // slopes
    this.quad(P(-W, y, D), P(W, y, D), P(r, y + h, 0), P(-r, y + h, 0), col);
    this.quad(P(W, y, -D), P(-W, y, -D), P(-r, y + h, 0), P(r, y + h, 0), col);
    if (r < W - 1e-3) {
      this.tri(P(W, y, D), P(W, y, -D), P(r, y + h, 0), col);
      this.tri(P(-W, y, -D), P(-W, y, D), P(-r, y + h, 0), col);
    } else {
      // gable ends (vertical triangles)
      this.tri(P(W, y, D), P(W, y, -D), P(W, y + h, 0), col);
      this.tri(P(-W, y, -D), P(-W, y, D), P(-W, y + h, 0), col);
    }
  }
}

export function buildHeritage(records, terrain, { heightScale = 1.25, palette, skip = () => false, tint = () => null }) {
  const meshers = new Map();
  const C = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
  const pal = {
    wall: [C(palette.templeWall), C(palette.shrineWall), C(palette.castleWall), C(palette.palaceWall)],
    roof: [C(palette.templeRoof), C(palette.shrineRoof), C(palette.castleRoof), C(palette.palaceRoof)],
    modernWall: C(palette.modernWall), modernRoof: C(palette.modernRoof), under: C(palette.eaveUnder), gold: C(palette.gold),
    plaster: C(palette.plaster), tile: C(palette.tile),
  };
  for (const r of records) {
    const [cx, cz, w, d, a, wall0, rh0, roofType, style, kind, stories] = r;
    if (skip(cx, cz)) continue;
    const key = `${Math.floor((cx - terrain.x0) / CHUNK)},${Math.floor((cz - terrain.z0) / CHUNK)}`;
    let m = meshers.get(key);
    if (!m) meshers.set(key, (m = new Mesher()));
    const { y, skirt } = terrain.footprintY(cx, cz, w / 2, d / 2, a);
    m.setFrame(cx, y - skirt, cz, a);
    const wall = wall0 * heightScale, rh = rh0 * heightScale;
    let wc = kind === 4 ? pal.plaster : kind === 3 ? pal.modernWall : pal.wall[style] || pal.wall[0];
    let rc = kind === 4 ? pal.tile : kind === 3 ? pal.modernRoof : pal.roof[style] || pal.roof[0];
    // famous buildings in their real colours (Kiyomizu's vermilion gate and pagoda, Heian Shrine's green roofs)
    const t = kind === 4 ? null : tint(cx, cz);
    if (t?.wall) wc = C(t.wall);
    if (t?.roof) rc = C(t.roof);
    const hw = w / 2, hd = d / 2;
    if (kind === 1) {
      // pagoda: square tiers, deep eaves, finial
      const s = Math.min(w, d);
      const H = wall0 * heightScale;
      const n = Math.max(2, stories || 3);
      const tierH = (H * 0.78) / n;
      let yy = skirt;
      m.box(-s * 0.36, s * 0.36, 0, yy + tierH * 0.15, -s * 0.36, s * 0.36, wc); // podium
      yy += tierH * 0.15;
      for (let i = 0; i < n; i++) {
        const k = 1 - (i / n) * 0.32;
        const bw = s * 0.3 * k;
        const bodyH = tierH * 0.55;
        m.box(-bw, bw, yy, yy + bodyH, -bw, bw, wc);
        const W = s * 0.5 * k + s * 0.08;
        m.roof(W, W, yy + bodyH, tierH * 0.3, 0, tierH * 0.08, rc, pal.under);
        yy += tierH;
      }
      const f = s * 0.035;
      m.box(-f, f, yy - tierH * 0.2, yy + H * 0.2, -f, f, pal.gold);
      continue;
    }
    if (kind === 2 && w > 16 && wall > 9) {
      // two-storey gate (sanmon / rōmon)
      const h1 = wall * 0.45, h2 = wall * 0.45;
      const o = Math.min(2.4, d * 0.18);
      m.box(-hw, hw, 0, skirt + h1, -hd, hd, wc);
      m.roof(hw + o, hd + o, skirt + h1, rh * 0.35, Math.max(0, w - d), 0.5, rc, pal.under);
      m.box(-hw * 0.88, hw * 0.88, skirt + h1, skirt + h1 + h2 + rh * 0.2, -hd * 0.8, hd * 0.8, wc);
      m.roof(hw + o, hd + o, skirt + h1 + h2 + rh * 0.2, rh * 0.8, Math.max(0, w - d) + d * 0.3, 0.6, rc, pal.under);
      continue;
    }
    const o = kind === 3 ? 0.3 : Math.min(2.6, Math.max(0.5, d * 0.14));
    m.box(-hw, hw, 0, skirt + wall, -hd, hd, wc);
    const ridge = roofType === 2 ? Math.max(0, w - d) + d * 0.3 : 2 * (hw + o) + 1;
    m.roof(hw + o, hd + o, skirt + wall, rh, ridge, Math.min(0.6, Math.max(0.15, d * 0.03)), rc, pal.under);
  }
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.78, metalness: 0 });
  // temples and shrines are lit up at night (ライトアップ)
  mat.onBeforeCompile = (shader) => {
    useShared(shader);
    shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.82, 0.6) * uNight * 0.55;`);
  };
  const group = new THREE.Group();
  group.name = 'heritage';
  for (const m of meshers.values()) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(m.pos, 3));
    const cu = new Uint8Array(m.col.length);
    for (let i = 0; i < cu.length; i++) cu[i] = Math.round(Math.min(1, m.col[i]) * 255);
    g.setAttribute('color', new THREE.BufferAttribute(cu, 3, true));
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  group.userData = { count: records.length, material: mat };
  return group;
}
