// One tile of the Japan mode in the scene: wraps what the worker computed (src/japan/worker.js) into meshes with
// the Kyoto model's materials. The tile's group carries its place in the world (see src/japan/tiles.js):
// position = (tile corner − origin) · k0, scale = k0 / cos φ(tile centre) horizontally.

import * as THREE from 'three';
import { terrainMaterial, sidesMaterial, setTerrainSmooth } from '../world/terrain.js';
import { cityMaterial, boxGeometry, gableGeometry } from '../world/city.js';
import { geoMid, geoFar } from '../world/trees.js';
import { useShared } from '../render/shared.js';
import { TileTerrain, LAYER_H } from './terrain.js';
import { BAND, ZMAX } from './tiles.js';
import { PALETTE } from '../palette.js';

// materials and shapes shared by every tile
let S = null;
export function shared() {
  if (S) return S;
  const heritageMat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.78, metalness: 0 });
  // temples and shrines are lit up at night, as in src/world/heritage.js
  heritageMat.onBeforeCompile = (shader) => {
    useShared(shader);
    shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.82, 0.6) * uNight * 0.55;`);
  };
  heritageMat.customProgramCacheKey = () => 'japan-heritage-v1';
  S = {
    sides: sidesMaterial(LAYER_H),
    city: cityMaterial(new THREE.Color(PALETTE.roof)),
    heritage: heritageMat,
    tree: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0, flatShading: true }),
    box: boxGeometry(), gable: gableGeometry(), treeMid: geoMid(), treeFar: geoFar(),
  };
  return S;
}

// once on the GPU, the CPU copy of an array is not needed (shapes and bounds are computed before upload)
function dropArray() { this.array = null; }
function texture(t) {
  const tex = new THREE.DataTexture(t.data, t.w, t.h, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.flipY = false;
  tex.needsUpdate = true;
  tex.onUpdate = () => { tex.image = { data: null, width: t.w, height: t.h }; };
  return tex;
}

function groundMaterial(A, B, C, m) {
  const mat = terrainMaterial({ A, B, C }, { map: { x0: 0, z0: 0, x1: m, z1: m } }, PALETTE);
  const u = mat.userData.uniforms;
  u.uLayerH.value = LAYER_H;
  u.cBase.value.set(PALETTE.ground); u.cRoad.value.set(PALETTE.road); u.cRoadMajor.value.set(PALETTE.roadMajor);
  u.cWater.value.set(PALETTE.water); u.cPark.value.set(PALETTE.park); u.cForest.value.set(PALETTE.forest);
  u.cGrounds.value.set(PALETTE.grounds); u.cSand.value.set(PALETTE.sand); u.cFarm.value.set(PALETTE.farm);
  u.cRail.value.set(PALETTE.rail); u.cWall.value.set(PALETTE.wall);
  // the Kyoto shader's water shimmer, faded out where a pixel covers more than a few metres: on a lake or the
  // sea seen from afar its ripples would alias into stripes (the Kyoto map has only rivers, seen up close)
  const base = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    base(shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace('* 0.045 * waterW);', '* 0.045 * waterW * (1.0 - smoothstep(1.2, 3.5, length(fwidth(vWPos.xz)))));');
  };
  mat.customProgramCacheKey = () => 'japan-terrain-v2'; // v2: terrainMaterial's uSmooth
  return mat;
}

export class Tile {
  constructor(msg) {
    const s = shared();
    this.z = msg.z; this.x = msg.x; this.y = msg.y; this.m = msg.m;
    this.leaf = !!msg.leaf; // nothing finer below this tile
    this.smooth = !!msg.smooth; // drawn as the continuous surface (Terrain: Smooth), not the boards
    this.terrain = new TileTerrain(msg.H, msg.m, BAND[msg.leaf ? 14 : msg.z], this.smooth); // as the worker meshed it
    const g = (this.group = new THREE.Group());
    g.name = `tile ${msg.z}/${msg.x}/${msg.y}`;
    g.matrixAutoUpdate = false;
    let bytes = 0;
    // ground textures and the terrain (the boards, or the smooth surface)
    this.textures = [texture(msg.tex.gA), texture(msg.tex.gB), texture(msg.tex.gC)];
    for (const t of this.textures) bytes += t.image.data.byteLength * 1.33;
    this.material = groundMaterial(...this.textures, msg.m);
    if (this.smooth) setTerrainSmooth(this.material, true); // vertex normals, no card walls
    const tg = new THREE.BufferGeometry();
    tg.setAttribute('position', new THREE.BufferAttribute(msg.terrain.pos, 3).onUpload(dropArray));
    if (msg.terrain.nor) { tg.setAttribute('normal', new THREE.BufferAttribute(msg.terrain.nor, 3).onUpload(dropArray)); bytes += msg.terrain.nor.byteLength; }
    tg.setIndex(new THREE.BufferAttribute(msg.terrain.idx, 1).onUpload(dropArray));
    const yMax = msg.terrain.yMax ?? this.terrain.topY();
    tg.boundingBox = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(msg.m, yMax, msg.m));
    tg.boundingSphere = tg.boundingBox.getBoundingSphere(new THREE.Sphere());
    this.ground = new THREE.Mesh(tg, this.material);
    this.ground.castShadow = this.ground.receiveShadow = true;
    g.add(this.ground);
    bytes += msg.terrain.pos.byteLength + msg.terrain.idx.byteLength;
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(msg.terrain.sidesPos, 3).onUpload(dropArray));
    sg.setAttribute('normal', new THREE.BufferAttribute(msg.terrain.sidesNor, 3).onUpload(dropArray));
    sg.boundingBox = tg.boundingBox; sg.boundingSphere = tg.boundingSphere;
    // the smooth surface's curtains take the ground's material: where levels of detail meet, the sliver they
    // show is ground-coloured, not a white card line (the material is the tile's own: disposed with it)
    this.sides = new THREE.Mesh(sg, this.smooth ? this.material : s.sides);
    this.sides.receiveShadow = true;
    g.add(this.sides);
    bytes += msg.terrain.sidesPos.byteLength * 2;
    this.tris = msg.terrain.tris;
    this.yMax = yMax;
    // the city: instanced boxes and gabled houses per quarter, largest first
    this.lodMeshes = [];
    for (const c of msg.buildings || []) {
      const n = c.sizes.length;
      const mesh = new THREE.InstancedMesh(c.gable ? s.gable : s.box, s.city, n);
      mesh.instanceMatrix = new THREE.InstancedBufferAttribute(c.mat, 16);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(c.col, 3);
      mesh.userData.lod = { sizes: c.sizes, box: c.box, key: -1 };
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      mesh.instanceMatrix.onUpload(dropArray); mesh.instanceColor.onUpload(dropArray);
      this.lodMeshes.push(mesh);
      g.add(mesh);
      bytes += c.mat.byteLength + c.col.byteLength;
      this.buildings = (this.buildings || 0) + n;
    }
    this.city = { userData: { lodMeshes: this.lodMeshes } };
    // temples, shrines, castles
    for (const h of msg.heritage || []) {
      const hg = new THREE.BufferGeometry();
      hg.setAttribute('position', new THREE.BufferAttribute(h.pos, 3));
      hg.setAttribute('color', new THREE.BufferAttribute(h.col, 3, true));
      hg.computeBoundingSphere();
      hg.attributes.position.onUpload(dropArray); hg.attributes.color.onUpload(dropArray);
      const mesh = new THREE.Mesh(hg, s.heritage);
      mesh.castShadow = mesh.receiveShadow = true;
      g.add(mesh);
      bytes += h.pos.byteLength + h.col.byteLength;
    }
    // trees: icosahedra near, thinned gems far (src/world/trees.js), sharing one instance buffer
    if (msg.trees?.n) {
      const t = msg.trees;
      const mid = new THREE.InstancedMesh(s.treeMid, s.tree, t.n), far = new THREE.InstancedMesh(s.treeFar, s.tree, t.n);
      mid.instanceMatrix = new THREE.InstancedBufferAttribute(t.mat, 16);
      mid.instanceColor = new THREE.InstancedBufferAttribute(t.col, 3);
      far.instanceMatrix = mid.instanceMatrix; far.instanceColor = mid.instanceColor;
      mid.computeBoundingSphere(); far.boundingSphere = mid.boundingSphere;
      mid.instanceMatrix.onUpload(dropArray); mid.instanceColor.onUpload(dropArray);
      for (const mm of [mid, far]) { mm.castShadow = mm.receiveShadow = true; mm.visible = false; mm.count = 0; g.add(mm); }
      this.trees = { mid, far, n: t.n, box: t.box, level: -1, count: -1 };
      bytes += t.mat.byteLength + t.col.byteLength;
    }
    this.labels = msg.labels || [];
    this.bytes = bytes;
  }

  // place the tile for a session origin (mx0, my0 in Mercator metres) and scale k0 = cos φ0
  place(mx0, my0, k0, size, cosC) {
    const g = this.group;
    g.position.set((this.x * size - mx0) * k0, 0, (this.y * size - my0) * k0);
    const sc = k0 / cosC;
    g.scale.set(sc, 1, sc);
    g.updateMatrix();
    g.updateMatrixWorld(true);
    const u = this.material.userData.uniforms;
    u.uOrigin.value.set(g.position.x, g.position.z);
    u.uSize.value.set(this.m * sc, this.m * sc);
    this.sc = sc;
  }

  // levels of detail for the buildings and trees; cam: camera position in this tile's frame
  lod(cam, mPerPx, px, cityLod) {
    let changed = this.lodMeshes.length ? cityLod(this.city, cam, mPerPx, px) : false;
    const t = this.trees;
    if (t) {
      const b = t.box;
      const dx = Math.max(b[0] - cam.x, 0, cam.x - b[2]), dz = Math.max(b[1] - cam.z, 0, cam.z - b[3]);
      const d = Math.hypot(dx, dz, cam.y * 0.6);
      const level = d < 1800 ? 1 : d < 7000 ? 2 : 0;
      let n = t.n;
      if (level === 2) {
        const f = Math.min(1, Math.max(0.12, 2800 / Math.max(1, d)));
        n = Math.max(1, Math.floor(t.n * Math.min(1, Math.pow(1.15, Math.round(Math.log(f) / Math.log(1.15))))));
      }
      if (level === 0) n = 0;
      if (level !== t.level || n !== t.count) {
        t.level = level; t.count = n; changed = true;
        t.mid.visible = level === 1; t.mid.count = level === 1 ? t.n : 0;
        t.far.visible = level === 2; t.far.count = level === 2 ? n : 0;
      }
    }
    return changed;
  }

  dispose() {
    for (const t of this.textures) t.dispose();
    this.material.dispose();
    this.group.traverse((o) => {
      if (!o.isMesh) return;
      if (o.isInstancedMesh) { o.dispose(); return; }
      const shared = S && (o.geometry === S.box || o.geometry === S.gable);
      if (!shared) o.geometry.dispose();
    });
  }
}

export const isDetail = (z) => z === ZMAX;
