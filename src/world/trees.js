// Model trees: faceted spheres, instanced per 1.5 km chunk, in three levels of detail. Trees near the camera
// are 80-face icosahedra (one mesh, refilled as the camera moves), nearby chunks draw 20-face icosahedra,
// and far chunks draw a thinned prefix of their (pre-shuffled) trees as 10-face gems.

import * as THREE from 'three';

export const TREE = { FOREST: 0, PARK: 1, STREET: 2, SAKURA: 3, MAPLE: 4, PINE: 5 };
const CHUNK = 1500;

export function parseTrees(buf) {
  const dv = new DataView(buf);
  const n = buf.byteLength / 6;
  const x = new Float32Array(n), z = new Float32Array(n), r = new Float32Array(n), k = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 6;
    x[i] = dv.getInt16(o, true) / 4; z[i] = dv.getInt16(o + 2, true) / 4;
    r[i] = dv.getUint8(o + 4) / 16; k[i] = dv.getUint8(o + 5);
  }
  return { x, z, r, k, n };
}

// season palettes: per kind, a list of [hex, weight]; 'bare' marks leafless trees
const H = (h) => new THREE.Color(h);
export const SEASONS = {
  model: { label: '模型', en: 'Model', kinds: null },
  spring: {
    label: '春', en: 'Spring',
    kinds: [
      [['#93a87a', 6], ['#a7b98a', 3], ['#e9c9d2', 1]],
      [['#a9c08c', 6], ['#bccf9c', 3], ['#f1cfd8', 1]],
      [['#b5cb8f', 1]],
      [['#f3c6d3', 4], ['#f7d7df', 3], ['#eebccb', 2]],
      [['#b9cf8b', 3], ['#cfdba0', 2], ['#d99a8a', 1]],
      [['#6f8a69', 1]],
    ],
  },
  summer: {
    label: '夏', en: 'Summer',
    kinds: [
      [['#7f9868', 5], ['#8ea676', 4], ['#71895e', 2]],
      [['#8aa673', 5], ['#9db584', 4]],
      [['#97b07c', 1]],
      [['#8fab79', 1]],
      [['#93b07a', 2], ['#a3bd86', 1]],
      [['#68825f', 1]],
    ],
  },
  autumn: {
    label: '秋', en: 'Autumn',
    kinds: [
      [['#7a8f63', 6], ['#8b9a62', 2], ['#c98a45', 1.4], ['#b9643a', 1.2], ['#d8b154', 1]],
      [['#d39a45', 3], ['#c4683b', 3], ['#e0bd5a', 2], ['#8ea06c', 2]],
      [['#e6bf4c', 1]],
      [['#cf7a4a', 2], ['#d99856', 1]],
      [['#c63f2a', 4], ['#d9612f', 3], ['#e2903a', 2]],
      [['#68825f', 1]],
    ],
  },
  winter: {
    label: '冬', en: 'Winter',
    kinds: [
      [['#76866a', 6], ['#9b9283', 3, 'bare']],
      [['#a39887', 1, 'bare'], ['#7a8b6e', 0.6]],
      [['#a89c8a', 1, 'bare']],
      [['#a69a89', 1, 'bare']],
      [['#9e9282', 1, 'bare']],
      [['#66805e', 1]],
    ],
  },
};

export function geoHi() { return new THREE.IcosahedronGeometry(1, 1); } // 80 faces, close up
export function geoMid() { return new THREE.IcosahedronGeometry(1, 0); } // 20 faces
// far away: a pentagonal gem, 10 faces, about the silhouette of the icosahedron
export function geoFar() {
  const pos = [], top = [0, 1, 0], bot = [0, -0.78, 0], ring = [];
  for (let i = 0; i < 5; i++) { const a = (i / 5) * Math.PI * 2; ring.push([Math.cos(a) * 0.97, 0.28, Math.sin(a) * 0.97]); }
  for (let i = 0; i < 5; i++) {
    const a = ring[i], b = ring[(i + 1) % 5];
    pos.push(...top, ...b, ...a, ...bot, ...a, ...b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

const HI_R = 1100; // trees closer than this to the camera get the detailed shape
const HI_MAX = 40000;
const MID_D = 1800; // chunks closer than this draw every tree as an icosahedron; farther ones a thinned set of gems
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export class Trees {
  constructor(data, terrain, { modelColor = '#f3f1ec', skip = () => false } = {}) {
    this.data = data;
    this.terrain = terrain;
    this.modelColor = H(modelColor);
    this.group = new THREE.Group();
    this.group.name = 'trees';
    this.material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0, flatShading: true });
    const geoM = geoMid(), geoF = geoFar();
    const chunks = new Map();
    for (let i = 0; i < data.n; i++) {
      if (skip(data.x[i], data.z[i])) continue;
      const key = `${Math.floor((data.x[i] - terrain.x0) / CHUNK)},${Math.floor((data.z[i] - terrain.z0) / CHUNK)}`;
      let c = chunks.get(key);
      if (!c) chunks.set(key, (c = []));
      c.push(i);
    }
    this.chunks = [];
    this.base = new Float32Array(data.n); // ground y per tree
    for (let i = 0; i < data.n; i++) this.base[i] = terrain.surfaceY(data.x[i], data.z[i]);
    for (const ids of chunks.values()) {
      const meshMid = new THREE.InstancedMesh(geoM, this.material, ids.length);
      const meshFar = new THREE.InstancedMesh(geoF, this.material, ids.length);
      for (const m of [meshMid, meshFar]) { m.castShadow = true; m.receiveShadow = true; }
      meshFar.instanceMatrix = meshMid.instanceMatrix; // shared buffers
      let cx = 0, cz = 0, x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (const i of ids) {
        const x = data.x[i], z = data.z[i];
        cx += x; cz += z;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z;
      }
      this.chunks.push({ ids, meshMid, meshFar, center: new THREE.Vector3(cx / ids.length, 0, cz / ids.length), box: [x0, z0, x1, z1], level: 0, n: -1 });
      this.group.add(meshMid, meshFar);
    }
    // the detailed trees near the camera: one mesh, refilled from the chunks as the camera moves
    this.hi = new THREE.InstancedMesh(geoHi(), this.material, HI_MAX);
    this.hi.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(HI_MAX * 3), 3);
    this.hi.count = 0;
    this.hi.frustumCulled = false;
    this.hi.castShadow = false; // the icosahedra inside them cast the (cached) shadows
    this.hi.receiveShadow = true;
    this.group.add(this.hi);
    this.hiAt = null;
    this.season = 'summer';
    this.writeMatrices(1);
    this.setSeason('summer');
  }

  writeMatrices() {
    const m4 = new THREE.Matrix4();
    const { x, z, r, k } = this.data;
    for (const c of this.chunks) {
      const arr = c.meshMid.instanceMatrix.array;
      c.ids.forEach((i, j) => {
        const bare = this.bare && this.bare[i];
        const rad = r[i] * (bare ? 0.72 : 1);
        const sy = k[i] === TREE.PINE ? 0.75 : k[i] === TREE.FOREST ? 0.88 : 0.92;
        m4.makeScale(rad, rad * sy, rad);
        m4.setPosition(x[i], this.base[i] + rad * sy * 0.92, z[i]);
        m4.toArray(arr, j * 16);
      });
      c.meshMid.instanceMatrix.needsUpdate = true;
      // bounds over every tree: the LOD may have left this mesh drawing none (an empty sphere, culled for good)
      const n = c.meshMid.count;
      c.meshMid.count = c.ids.length;
      c.meshMid.computeBoundingSphere();
      c.meshMid.count = n;
      c.meshFar.boundingSphere = c.meshMid.boundingSphere;
    }
    this.hiAt = null;
  }

  setSeason(name) {
    this.season = name;
    const S = SEASONS[name];
    const { k, x, z, n } = this.data;
    const prevBare = this.bare;
    this.bare = new Uint8Array(n);
    const col = new THREE.Color();
    const pick = (list, h) => {
      let tot = 0;
      for (const e of list) tot += e[1];
      let t = h * tot;
      for (const e of list) { t -= e[1]; if (t <= 0) return e; }
      return list[list.length - 1];
    };
    const cache = new Map();
    const C = (hex) => { let c = cache.get(hex); if (!c) cache.set(hex, (c = H(hex))); return c; };
    for (const c of this.chunks) {
      if (!c.meshMid.instanceColor) {
        c.meshMid.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(c.ids.length * 3), 3);
        c.meshFar.instanceColor = c.meshMid.instanceColor;
      }
      const arr = c.meshMid.instanceColor.array;
      c.ids.forEach((i, j) => {
        const h1 = hash(x[i], z[i]), h2 = hash(z[i] + 1.7, x[i] - 3.1);
        if (!S.kinds) {
          col.copy(this.modelColor).multiplyScalar(0.97 + h2 * 0.05);
        } else {
          const e = pick(S.kinds[k[i]] || S.kinds[0], h1);
          col.copy(C(e[0])).multiplyScalar(0.93 + h2 * 0.12);
          if (e[2] === 'bare') this.bare[i] = 1;
        }
        arr[j * 3] = col.r; arr[j * 3 + 1] = col.g; arr[j * 3 + 2] = col.b;
      });
      c.meshMid.instanceColor.needsUpdate = true;
    }
    const bareChanged = !prevBare || prevBare.some((v, i) => v !== this.bare[i]);
    if (bareChanged) this.writeMatrices();
    this.hiAt = null;
    this.dirty = true;
  }

  // forget the LOD state (after the warm-up frame): the next update sets every chunk again
  reset() { for (const c of this.chunks) { c.level = 0; c.n = -1; } this.hiAt = null; }

  // after the ground changed shape (Terrain: Steps | Smooth): every tree again on the drawn surface
  reground() {
    const { x, z, n } = this.data;
    for (let i = 0; i < n; i++) this.base[i] = this.terrain.surfaceY(x[i], z[i]);
    this.writeMatrices();
    this.reset(); // the near mesh refills from the new matrices, and every chunk's LOD is set again
    this.dirty = true;
  }

  // LOD, every frame. Returns true when what casts shadows changed (the caller redraws the cached shadow map).
  update(cam) {
    let changed = this.dirty === true;
    this.dirty = false;
    for (const c of this.chunks) {
      const dx = Math.max(c.box[0] - cam.x, 0, cam.x - c.box[2]), dz = Math.max(c.box[1] - cam.z, 0, cam.z - c.box[3]);
      const level = Math.hypot(dx, dz, cam.y * 0.6) < MID_D ? 1 : 2;
      let n = c.ids.length;
      if (level === 2) {
        const d = Math.hypot(cam.x - c.center.x, cam.y * 0.6, cam.z - c.center.z);
        const f = clamp(2800 / d, 0.28, 1);
        n = Math.max(1, Math.floor(c.ids.length * Math.min(1, Math.pow(1.15, Math.round(Math.log(f) / Math.log(1.15))))));
      }
      if (level === c.level && n === c.n) continue;
      c.level = level; c.n = n; changed = true;
      c.meshMid.visible = level === 1; c.meshFar.visible = level === 2;
      c.meshMid.count = level === 1 ? c.ids.length : 0;
      c.meshFar.count = level === 2 ? n : 0;
    }
    this.updateHi(cam);
    return changed;
  }

  updateHi(cam) {
    if (this.hiAt && this.hiAt.distanceToSquared(cam) < (HI_R * 0.07) ** 2) return;
    this.hiAt = (this.hiAt || new THREE.Vector3()).copy(cam);
    const { x, z } = this.data, R2 = HI_R * HI_R;
    const out = this.hi.instanceMatrix.array, outC = this.hi.instanceColor.array;
    let n = 0;
    for (const c of this.chunks) {
      if (c.level !== 1) continue;
      const dx = Math.max(c.box[0] - cam.x, 0, cam.x - c.box[2]), dz = Math.max(c.box[1] - cam.z, 0, cam.z - c.box[3]);
      if (dx * dx + dz * dz > R2) continue;
      const m = c.meshMid.instanceMatrix.array, col = c.meshMid.instanceColor.array;
      for (let j = 0; j < c.ids.length && n < HI_MAX; j++) {
        const i = c.ids[j];
        const ex = x[i] - cam.x, ey = this.base[i] - cam.y, ez = z[i] - cam.z;
        if (ex * ex + ey * ey + ez * ez > R2) continue;
        out.set(m.subarray(j * 16, j * 16 + 16), n * 16);
        outC.set(col.subarray(j * 3, j * 3 + 3), n * 3);
        n++;
      }
    }
    this.hi.count = n;
    for (const a of [this.hi.instanceMatrix, this.hi.instanceColor]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, Math.max(1, n) * a.itemSize);
      a.needsUpdate = true;
    }
  }
}

function hash(x, z) {
  let h = Math.imul((x * 4) | 0, 374761393) + Math.imul((z * 4) | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
