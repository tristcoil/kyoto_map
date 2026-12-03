// Hand-made "hero" pieces that a footprint box can't express: Kyoto Tower, the Golden Pavilion, the
// stage of Kiyomizu-dera, Heian Shrine's great torii, the 大 of Daimonji, Fushimi Inari's thousand torii,
// the Arashiyama bamboo grove. All built from simple primitives, merged per material.

import * as THREE from 'three';
import { useShared } from '../render/shared.js';
import { toX, toZ } from '../geo.js';

// geometry accumulator with per-vertex colours, in world space
class Kit {
  constructor() { this.pos = []; this.col = []; }
  color(hex) { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; }
  addGeo(geo, matrix, rgb) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    const p = g.attributes.position;
    const v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(matrix);
      this.pos.push(v.x, v.y, v.z);
      this.col.push(rgb[0], rgb[1], rgb[2]);
    }
  }
  // box centred at (x, y0 + h/2, z), rotated by angle a about y (a: from +x toward +z)
  box(x, y0, z, w, h, d, a, rgb) {
    const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y0 + h / 2, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -a), new THREE.Vector3(w, h, d));
    this.addGeo(UNIT_BOX, m, rgb);
  }
  // what addGeo(CylinderGeometry(r1, r0, h, seg), translation) gives, without building one per call (thousands
  // of torii posts and bamboo canes): x and z don't depend on h, and every y is ±h/2 rounded to float32
  cyl(x, y0, z, r0, r1, h, rgb, seg = 16) {
    const t = cylShape(r0, r1, seg), hh = Math.fround(h / 2), ty = y0 + h / 2;
    for (let i = 0; i < t.length; i += 3) {
      this.pos.push(t[i] + x, t[i + 1] * hh + ty, t[i + 2] + z);
      this.col.push(rgb[0], rgb[1], rgb[2]);
    }
  }
  mesh(opts = {}) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: opts.roughness ?? 0.75, metalness: opts.metalness ?? 0, flatShading: opts.flat ?? true, emissive: opts.emissive ?? 0x000000 });
    mat.onBeforeCompile = (shader) => {
      useShared(shader);
      shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
totalEmissiveRadiance += diffuseColor.rgb * uNight * 0.7;`);
    };
    const mesh = new THREE.Mesh(g, mat);
    mesh.castShadow = true; mesh.receiveShadow = true;
    return mesh;
  }
}
const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1).toNonIndexed(); // once, not in every addGeo
// cylinder vertices per (r0, r1, seg), made 2 tall so each y is just its end: +1 top, -1 bottom
const CYL = new Map();
function cylShape(r0, r1, seg) {
  const k = `${r0},${r1},${seg}`;
  let t = CYL.get(k);
  if (!t) CYL.set(k, (t = new THREE.CylinderGeometry(r1, r0, 2, seg, 1, false).toNonIndexed().attributes.position.array));
  return t;
}

// fine detail (thousands of torii, the bamboo) is drawn only within `dist` of the camera
function lod(mesh, dist) {
  mesh.geometry.computeBoundingSphere();
  mesh.userData.lodDist = dist + mesh.geometry.boundingSphere.radius;
  return mesh;
}
// every frame; returns true when something appeared or disappeared (the cached shadow map needs a redraw)
export function landmarksLod(group, cam) {
  let changed = false;
  for (const o of group.children) {
    if (!o.userData.lodDist) continue;
    const v = cam.distanceTo(o.geometry.boundingSphere.center) < o.userData.lodDist;
    if (v !== o.visible) { o.visible = v; changed = true; }
  }
  return changed;
}

// a torii in local units: height h, posts spaced s apart, facing along angle a (people walk through along a)
function torii(kit, x, y, z, h, a, rgb, dark) {
  const s = h * 0.74;
  const c = Math.cos(a), sn = Math.sin(a);
  // posts sit on the line perpendicular to the walking direction
  const px = -sn, pz = c;
  const r = h * 0.045;
  for (const side of [-1, 1]) kit.cyl(x + px * side * s / 2, y, z + pz * side * s / 2, r * 1.1, r, h * 0.93, rgb, 10);
  // kasagi (top beam, dark top) and shimaki
  const along = a + Math.PI / 2;
  kit.box(x, y + h * 0.9, z, s * 1.62, h * 0.06, h * 0.1, along, rgb);
  kit.box(x, y + h * 0.96, z, s * 1.7, h * 0.045, h * 0.12, along, dark);
  // nuki (tie beam)
  kit.box(x, y + h * 0.72, z, s * 1.32, h * 0.05, h * 0.06, along, rgb);
  // gakuzuka (centre strut)
  kit.box(x, y + h * 0.75, z, h * 0.05, h * 0.15, h * 0.05, along, rgb);
}

const P = (lat, lon) => [toX(lon), toZ(lat)];

// footprints replaced by hand-made models: generic boxes and temple boxes inside these circles are skipped
export const EXCLUSIONS = [
  { at: [34.98756, 135.75933], r: 38 }, // Kyoto Tower
  { at: [35.03952, 135.72845], r: 16 }, // Kinkaku
  { at: [34.99483, 135.78498], r: 30 }, // Kiyomizu main hall
].map(({ at, r }) => ({ x: toX(at[1]), z: toZ(at[0]), r }));
export const excluded = (x, z) => EXCLUSIONS.some((e) => (x - e.x) ** 2 + (z - e.z) ** 2 < e.r * e.r);
// trees keep clear of the hand-made models (Kiyomizu's stage reaches south of the hall)
const TREE_CLEAR = [
  { at: [34.99483, 135.78498], r: 34 }, { at: [34.99459, 135.78494], r: 30 }, // Kiyomizu hall and stage
  { at: [35.03952, 135.72845], r: 18 }, // Kinkaku
].map(({ at, r }) => ({ x: toX(at[1]), z: toZ(at[0]), r }));
export const treeExcluded = (x, z) => TREE_CLEAR.some((e) => (x - e.x) ** 2 + (z - e.z) ** 2 < e.r * e.r);
// buildings drawn from footprints but known for their colour
const TINTS = [
  { at: [34.99544, 135.78334], r: 16, wall: 'vermilion' }, // Kiyomizu-dera: Niōmon (仁王門)
  { at: [34.99508, 135.78382], r: 10, wall: 'vermilion' }, // Kiyomizu-dera: three-storey pagoda (三重塔)
  { at: [34.99560, 135.78395], r: 12, wall: 'vermilion' }, // Kiyomizu-dera: West Gate (西門)
  { at: [35.00374, 135.77753], r: 12, wall: 'vermilion' }, // Yasaka Shrine: West Gate (西楼門)
  { at: [35.01600, 135.78244], r: 175, roof: '#5f8c78' }, // Heian Shrine: green copper roofs over vermilion halls
].map(({ at, r, ...c }) => ({ x: toX(at[1]), z: toZ(at[0]), r, ...c }));
export function landmarkTint(palette) {
  return (x, z) => {
    const t = TINTS.find((e) => (x - e.x) ** 2 + (z - e.z) ** 2 < e.r * e.r);
    return t ? { wall: t.wall === 'vermilion' ? palette.vermilion : t.wall, roof: t.roof } : null;
  };
}

export function buildLandmarks(terrain, palette, settings, extra = {}) {
  const group = new THREE.Group();
  group.name = 'landmarks';
  const hs = settings.heightScale;
  const kit = new Kit();
  const white = kit.color('#f6f4f0'), verm = kit.color(palette.vermilion), dark = kit.color('#3f3935'), gold = kit.color(palette.gold);
  const wood = kit.color(palette.templeWall), roofGrey = kit.color(palette.templeRoof), bamboo = kit.color('#9bb07a'), ash = kit.color('#f7f3ea');
  const Y = (x, z) => terrain.surfaceY(x, z);

  // ---------------- Kyoto Tower (131 m, on the 31 m Kyoto Tower Building)
  {
    const [x, z] = P(34.98756, 135.75933);
    const y = Y(x, z);
    kit.box(x, y - 2, z, 62, 31 * hs + 2, 40, 0, white);
    const yb = y + 31 * hs;
    kit.cyl(x, yb, z, 7.5, 5.2, 62 * hs, white, 24);
    kit.cyl(x, yb + 62 * hs, z, 5.2, 8.5, 6 * hs, white, 24);
    kit.cyl(x, yb + 68 * hs, z, 10.5, 10.5, 9 * hs, white, 24); // observation deck
    kit.cyl(x, yb + 77 * hs, z, 10.5, 6, 3 * hs, verm, 24);
    kit.cyl(x, yb + 80 * hs, z, 4.5, 2.2, 12 * hs, white, 16);
    kit.cyl(x, yb + 92 * hs, z, 2.2, 0.6, 8 * hs, verm, 12);
  }

  // ---------------- Kyoto Station building (Hiroshi Hara, 1997): ~470 m long, 60 m tall, with the
  // stepped Grand Staircase rising west from the atrium, and the platform canopies to the south
  {
    const [cx, cz] = P(34.98535, 135.75859);
    const y = Y(cx, cz);
    const D = 58, glass = kit.color('#c9d3d8'), roofLight = kit.color('#eceef0');
    // east block: hotel and theatre
    kit.box(cx + 132, y - 1, cz, 196, 58 * hs, D, 0, white);
    // west block: department store, the Grand Staircase stepping up westward
    const steps = 9;
    for (let i = 0; i < steps; i++) {
      const w = 190 / steps, x = cx - 36 - w * (i + 0.5);
      kit.box(x, y - 1, cz, w + 0.2, (14 + (i / (steps - 1)) * 38) * hs, D, 0, i % 2 ? white : kit.color('#f2f2f0'));
    }
    kit.box(cx - 36 - 190 - 10, y - 1, cz, 22, 50 * hs, D, 0, white);
    // atrium: low concourse under a glass roof
    kit.box(cx - 4, y - 1, cz, 64, 12 * hs, D, 0, white);
    kit.box(cx - 4, y + 46 * hs, cz, 70, 2.2, D + 4, 0, glass);
    for (const dz of [-D / 2, D / 2]) kit.box(cx - 4, y + 12 * hs, cz + dz, 64, 34 * hs, 0.8, 0, glass);
    // platform canopies over the tracks
    for (let k = 0; k < 7; k++) kit.box(cx + 10, y + 5, cz + D / 2 + 26 + k * 21, 380, 1.2, 8.5, 0, roofLight);
  }

  // ---------------- Heian Shrine great torii (24.4 m) over Jingū-michi
  {
    const [x, z] = P(35.01283, 135.78234);
    torii(kit, x, Y(x, z), z, 24.4 * hs, Math.PI / 2, verm, dark);
  }

  // ---------------- Golden Pavilion (Kinkaku, 12.5 m) on the Kyōko-chi pond
  {
    const [x, z] = P(35.03952, 135.72845);
    const y = Y(x, z) + 1;
    const a = 0.0;
    kit.box(x, y - 1, z, 17, 1.2, 13, a, kit.color('#d9d2c4'));
    kit.box(x, y, z, 15, 4.2 * hs, 11, a, wood);
    kit.box(x, y + 4.2 * hs, z, 17.2, 0.7, 13.2, a, dark);
    kit.box(x, y + 4.9 * hs, z, 14, 3.6 * hs, 10, a, gold);
    kit.box(x, y + 8.5 * hs, z, 15.6, 0.6, 11.6, a, dark);
    kit.box(x, y + 9.1 * hs, z, 9, 3.0 * hs, 9, a, gold);
    // pyramidal roof + phoenix
    const r = new THREE.ConeGeometry(8.2, 3.6 * hs, 4, 1);
    r.rotateY(Math.PI / 4);
    kit.addGeo(r, new THREE.Matrix4().makeTranslation(x, y + 12.1 * hs + 1.8 * hs, z), kit.color('#6d655c'));
    kit.box(x, y + 15.7 * hs, z, 0.8, 1.6, 0.8, 0, gold);
  }

  // ---------------- Kiyomizu-dera: main hall and its stage on a lattice of pillars
  {
    const [x, z] = P(34.99483, 135.78498);
    const yHall = Y(x, z);
    // the stage projects south, over the slope
    const sx = x - 4, sz = z + 26;
    const ySlope = Math.min(Y(sx, sz), Y(sx, sz + 10), Y(sx - 8, sz));
    const deckY = yHall + 1;
    const lift = Math.max(6, deckY - ySlope);
    kit.box(sx, deckY - 0.8, sz, 26, 0.8, 16, 0, kit.color('#c9a77b'));
    for (let i = 0; i < 6; i++) for (let j = 0; j < 4; j++) {
      const px = sx - 11 + i * 4.4, pz = sz - 6 + j * 4;
      kit.box(px, deckY - lift - 2, pz, 0.9, lift + 1.2, 0.9, 0, kit.color('#a88660'));
    }
    // cross beams (nuki) of the scaffold
    for (let k = 1; k <= 3; k++) kit.box(sx, deckY - lift * (k / 4) - 0.4, sz, 25, 0.5, 14, 0, kit.color('#b8946b'));
    // main hall with its huge hinoki-bark roof
    kit.box(x, yHall - 1, z, 34, 9 * hs + 1, 26, 0, wood);
    const roof = new THREE.ConeGeometry(30, 10 * hs, 4, 1);
    roof.rotateY(Math.PI / 4);
    roof.scale(1.25, 1, 0.95);
    kit.addGeo(roof, new THREE.Matrix4().makeTranslation(x, yHall + 9 * hs + 5 * hs, z), kit.color('#7b6553'));
    // three-storey pagoda (Sanjūnotō) just west of the gate
    const [px, pz] = P(34.99571, 135.78338);
    pagoda(kit, px, Y(px, pz), pz, 3, 31 * hs, 8, verm, kit.color('#6b5e55'), gold);
  }

  // ---------------- Daimonji: the 大 on the west face of Nyoigatake — a bald patch with 75 fire beds
  {
    const pale = kit.color('#b9ab90'); // the fire beds (hidoko), on a clearing painted into the terrain
    for (const line of daimonjiLines(extra.daimonji)) {
      for (let i = 0; i + 1 < line.length; i++) {
        const [ax, az] = line[i], [bx, bz] = line[i + 1];
        const len = Math.hypot(bx - ax, bz - az);
        const a = Math.atan2(bz - az, bx - ax);
        for (let t = 0; t <= len; t += 5) {
          const wx = ax + ((bx - ax) * t) / len, wz = az + ((bz - az) * t) / len;
          const y = Y(wx, wz);
          kit.box(wx, y - 0.4, wz, 2.4, 1.2, 2.4, a, pale);
        }
      }
    }
  }

  // ---------------- Nanzen-ji's aqueduct (水路閣, 1890): a red-brick arcade carrying the Lake Biwa Canal
  // through the temple grounds, 93 m long and 9 m high
  {
    const [ax, az] = P(35.010579, 135.793543), [bx, bz] = P(35.010608, 135.794611);
    const len = Math.hypot(bx - ax, bz - az), a = Math.atan2(bz - az, bx - ax);
    const ux = (bx - ax) / len, uz = (bz - az) / len;
    const brick = kit.color('#a2503a'), brickDark = kit.color('#7c3a2a');
    let top = 0;
    for (let s = 0; s <= len; s += 6) top = Math.max(top, Y(ax + ux * s, az + uz * s));
    top += 9 * hs;
    const W = 4.6;
    kit.box((ax + bx) / 2, top - 2.2, (az + bz) / 2, len, 2.2, W, a, brick); // the channel
    kit.box((ax + bx) / 2, top, (az + bz) / 2, len, 0.5, W + 0.5, a, brickDark); // coping
    const n = Math.round(len / 7.2);
    for (let i = 0; i <= n; i++) {
      const s = (i / n) * len, x = ax + ux * s, z = az + uz * s;
      const g = Y(x, z) - 1;
      kit.box(x, g, z, 1.7, top - 2.2 - g, W, a, brick); // piers
      if (i < n) {
        // the arch: a springing band between the piers, and the haunches
        const xm = ax + ux * (s + len / n / 2), zm = az + uz * (s + len / n / 2);
        kit.box(xm, top - 3.4, zm, len / n - 1.7, 1.2, W, a, brick);
        for (const k of [0.18, 0.82]) {
          const xs = ax + ux * (s + (len / n) * k), zs = az + uz * (s + (len / n) * k);
          kit.box(xs, top - 4.6, zs, (len / n) * 0.2, 1.2, W, a, brick);
        }
      }
    }
  }

  // ---------------- Toji and Yasaka pagodas (if the footprint data had no pagoda there)
  if (!extra.hasPagodaToji) { const [x, z] = P(34.98003, 135.74773); pagoda(kit, x, Y(x, z), z, 5, 54.8 * hs, 12, wood, roofGrey, gold); }
  if (!extra.hasPagodaYasaka) { const [x, z] = P(34.99858, 135.77934); pagoda(kit, x, Y(x, z), z, 5, 46 * hs, 10, wood, roofGrey, gold); }

  // ---------------- Fushimi Inari: senbon torii along the mountain paths
  if (extra.inariPaths) {
    const tk = new Kit();
    let n = 0;
    for (const line of extra.inariPaths) {
      let carry = 0;
      for (let i = 0; i + 1 < line.length; i++) {
        const [ax, az] = line[i], [bx, bz] = line[i + 1];
        const len = Math.hypot(bx - ax, bz - az);
        const a = Math.atan2(bz - az, bx - ax);
        for (let t = carry; t < len; t += 4.2) {
          const x = ax + ((bx - ax) * t) / len, z = az + ((bz - az) * t) / len;
          torii(tk, x, Y(x, z) - 0.3, z, 4.4 * hs, a, verm, dark);
          n++;
        }
        carry = ((carry - len) % 4.2 + 4.2) % 4.2;
      }
    }
    if (n) group.add(lod(tk.mesh({ roughness: 0.6 }), 5500));
  }

  // ---------------- Arashiyama bamboo grove along the path
  if (extra.bambooPaths) {
    const bk = new Kit();
    let seed = 1;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (const line of extra.bambooPaths) {
      for (let i = 0; i + 1 < line.length; i++) {
        const [ax, az] = line[i], [bx, bz] = line[i + 1];
        const len = Math.hypot(bx - ax, bz - az);
        const nx = -(bz - az) / len, nz = (bx - ax) / len;
        for (let t = 0; t < len; t += 1.6) {
          for (const side of [-1, 1]) for (let row = 0; row < 3; row++) {
            const off = (3 + row * 3.2 + rnd() * 2.5) * side;
            const x = ax + ((bx - ax) * t) / len + nx * off, z = az + ((bz - az) * t) / len + nz * off;
            const h = (14 + rnd() * 8) * hs;
            bk.cyl(x, Y(x, z) - 0.5, z, 0.42, 0.3, h, bamboo, 5);
          }
        }
      }
    }
    group.add(lod(bk.mesh({ roughness: 0.6 }), 5500));
  }

  // ---------------- palace and castle walls (tsuiji-bei with tile caps / stone walls)
  if (extra.walls) {
    const cream = kit.color('#efe6d2'), cap = kit.color('#6e6862'), stone = kit.color('#b9b2a6');
    for (const w of extra.walls) {
      const pts = w.pts;
      const palace = w.kind === 'palace';
      const h = (palace ? 4.2 : 5.5) * hs, th = palace ? 1.6 : 3.2;
      for (let i = 0; i + 1 < pts.length; i++) {
        const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 0.5) continue;
        const a = Math.atan2(bz - az, bx - ax);
        const mx = (ax + bx) / 2, mz = (az + bz) / 2;
        const y = Math.min(Y(ax, az), Y(bx, bz), Y(mx, mz)) - 0.5;
        kit.box(mx, y, mz, len + th * 0.5, h + 0.5, th, a, palace ? cream : stone);
        if (palace) kit.box(mx, y + h + 0.5, mz, len + th * 0.5 + 0.4, 0.7, th + 1.0, a, cap);
      }
    }
  }

  group.add(kit.mesh());
  return group;
}

// the 大 strokes in world coordinates; the character faces the city (west): up = east, right = south
export function daimonjiLines(center) {
  const c = center || P(35.02306, 135.80437);
  const k = 1.15;
  const strokes = [
    [[-42, 52], [44, 52]], // 一
    [[0, 92], [0, 52], [-8, 10], [-26, -30], [-50, -62]], // 丿
    [[4, 40], [22, 0], [52, -60]], // 乀
  ];
  return strokes.map((s) => s.map(([u, v]) => [c[0] + v * k * 0.85, c[1] + u * k]));
}

export function pagoda(kit, x, y, z, n, H, s, wallRgb, roofRgb, goldRgb) {
  const tierH = (H * 0.76) / n;
  let yy = y;
  kit.box(x, yy - 1, z, s * 0.85, 2 + tierH * 0.12, s * 0.85, 0, kit.color('#d8d1c4'));
  yy += tierH * 0.12;
  for (let i = 0; i < n; i++) {
    const k = 1 - (i / n) * 0.3;
    kit.box(x, yy, z, s * 0.62 * k, tierH * 0.55, s * 0.62 * k, 0, wallRgb);
    const r = new THREE.ConeGeometry(s * 0.95 * k, tierH * 0.42, 4, 1);
    r.rotateY(Math.PI / 4);
    kit.addGeo(r, new THREE.Matrix4().makeTranslation(x, yy + tierH * 0.55 + tierH * 0.15, z), roofRgb);
    yy += tierH;
  }
  kit.cyl(x, yy - tierH * 0.3, z, s * 0.05, s * 0.03, H * 0.24, goldRgb, 8);
}
