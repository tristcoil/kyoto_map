// The generic city: procedural massing boxes (flat roofs) and gabled houses, instanced and chunked
// into 1.5 km tiles so the camera frustum (and the shadow camera) can skip what isn't visible.

import * as THREE from 'three';
import { useShared } from '../render/shared.js';
import { useSim, SIM_GLSL } from '../rf/display.js';

export const BTYPE = { HOUSE: 0, APARTMENT: 1, COMMERCIAL: 2, INDUSTRIAL: 3, CIVIC: 4, MACHIYA: 5 };

export function parseBuildings(buf) {
  const dv = new DataView(buf);
  const n = buf.byteLength / 12;
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 12;
    const fl = dv.getUint8(o + 11);
    out[i] = {
      x: dv.getInt16(o, true) / 4, z: dv.getInt16(o + 2, true) / 4,
      w: dv.getUint16(o + 4, true) / 20, d: dv.getUint16(o + 6, true) / 20, h: dv.getUint16(o + 8, true) / 20,
      a: (dv.getUint8(o + 10) / 256) * Math.PI, type: fl & 15, roof: fl >> 4,
    };
  }
  return out;
}

// unit box from y=0..1 (no bottom), x,z in [-0.5, 0.5]
export function boxGeometry() {
  const g = new THREE.BoxGeometry(1, 1, 1);
  g.translate(0, 0.5, 0);
  // drop the bottom face (indices 12..17 in BoxGeometry order: +x,-x,+y,-y,+z,-z)
  const idx = g.index.array;
  const keep = [];
  for (let f = 0; f < 6; f++) if (f !== 3) for (let k = 0; k < 6; k++) keep.push(idx[f * 6 + k]);
  g.setIndex(keep);
  g.clearGroups();
  const roof = new Float32Array(g.attributes.position.count);
  g.setAttribute('aRoof', new THREE.BufferAttribute(roof, 1));
  return g;
}

// unit gabled house: walls 0..WALL, ridge along x at y=1, eaves overhang slightly
export function gableGeometry(wall = 0.68, over = 0.06) {
  const pos = [], roof = [];
  const P = (arr, r) => { for (const v of arr) pos.push(...v); for (let i = 0; i < arr.length; i++) roof.push(r); };
  const w = 0.5, d = 0.5;
  // walls (4 sides), as quads (two triangles each)
  const quad = (a, b, c, e, r) => P([a, b, c, a, c, e], r);
  quad([-w, 0, d], [w, 0, d], [w, wall, d], [-w, wall, d], 0); // +z
  quad([w, 0, -d], [-w, 0, -d], [-w, wall, -d], [w, wall, -d], 0); // -z
  // gable ends (x = ±w): wall + triangle up to the ridge
  quad([w, 0, d], [w, 0, -d], [w, wall, -d], [w, wall, d], 0);
  P([[w, wall, d], [w, wall, -d], [w, 1, 0]], 0);
  quad([-w, 0, -d], [-w, 0, d], [-w, wall, d], [-w, wall, -d], 0);
  P([[-w, wall, -d], [-w, wall, d], [-w, 1, 0]], 0);
  // roof slopes with overhang on all sides
  const ow = w + over * 0.6, od = d + over;
  const ey = wall - (over / d) * (1 - wall); // eave height follows the slope
  quad([-ow, ey, od], [ow, ey, od], [ow, 1, 0], [-ow, 1, 0], 1);
  quad([ow, ey, -od], [-ow, ey, -od], [-ow, 1, 0], [ow, 1, 0], 1);
  // undersides of the eaves (so low views don't see through)
  quad([ow, ey, od], [-ow, ey, od], [-w, wall, d], [w, wall, d], 1);
  quad([-ow, ey, -od], [ow, ey, -od], [w, wall, -d], [-w, wall, -d], 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aRoof', new THREE.Float32BufferAttribute(roof, 1));
  g.computeVertexNormals();
  return g;
}

export function cityMaterial(roofTint) {
  const u = { cRoof: { value: roofTint }, uFloor: { value: 3.2 } };
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.86, metalness: 0 });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u);
    useShared(shader);
    useSim(shader);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aRoof;\nvarying float vRoof;\nvarying float vH;\nvarying float vWall;\nvarying vec3 vFace;\nvarying vec3 vObjN;\nvarying float vSeed;\nvarying float vTop;\nvarying vec2 vSimUV;\nuniform vec2 uSimOrigin, uSimExt;\nuniform vec3 uSimFrame;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vRoof = aRoof;
vWall = 1.0 - abs(normal.y);
vObjN = normal;
#ifdef USE_INSTANCING
vec3 isc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
vH = transformed.y * isc.y;
vFace = transformed * isc;
vTop = isc.y;
vSeed = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898, 78.233))) * 43758.5453);
vSimUV = ((modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xz * uSimFrame.x + uSimFrame.yz - uSimOrigin) / uSimExt; // in the simulation's frame (src/rf/display.js)
#else
vSimUV = vec2(-1.0);
vH = transformed.y; vFace = transformed; vTop = 1.0; vSeed = 0.5;
#endif`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vRoof;\nvarying float vH;\nvarying float vWall;\nvarying vec3 vFace;\nvarying vec3 vObjN;\nvarying float vSeed;\nvarying float vTop;\nvarying vec2 vSimUV;\nuniform vec3 cRoof;\nuniform float uFloor;\n' + SIM_GLSL)
      .replace('#include <color_fragment>', `#include <color_fragment>
diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * cRoof, vRoof);
// faint ground-contact darkening at the foot of every wall
diffuseColor.rgb *= mix(0.78, 1.0, smoothstep(0.0, 4.0, vH));
// etched floor lines, only on walls and only while they are a few pixels apart
float fy = (vH - 0.4) / uFloor;
float fw = fwidth(fy);
float fl = 1.0 - smoothstep(0.0, fw * 1.2, abs(fract(fy + 0.5) - 0.5));
diffuseColor.rgb *= 1.0 - 0.09 * fl * step(0.5, vWall) * (1.0 - vRoof) * (1.0 - smoothstep(0.06, 0.2, fw)) * step(1.0, fy);
// the coverage simulation: every building in the colour of its indoor (ground floor) value
simIndoor = 1.0;
vec4 simc = vSimUV.x < 0.0 ? vec4(0.0) : simColor(vSimUV);
if (simc.a > 0.0) diffuseColor.rgb = mix(diffuseColor.rgb, simc.rgb, min(1.0, simc.a * 1.25));`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
// at night: lit windows, a grid of 2.6 m x one storey on every facade, some lights on per building
if (uNight > 0.01 && vWall > 0.5 && vRoof < 0.5) {
  float wu = (abs(vObjN.x) > 0.5 ? vFace.z : vFace.x) / 2.6;
  float wv = (vH - 0.9) / 3.1;
  vec2 cell = floor(vec2(wu, wv));
  vec2 f = fract(vec2(wu, wv));
  float win = step(0.2, f.x) * step(f.x, 0.8) * step(0.25, f.y) * step(f.y, 0.75) * step(0.0, wv) * step(vH, vTop - 1.2);
  float on = step(0.5 + 0.25 * vSeed, fract(sin(dot(cell + vSeed * 37.0, vec2(41.31, 289.17))) * 15731.743));
  // windows smaller than a pixel: their average instead of shimmering
  float px = max(fwidth(wu), fwidth(wv));
  float lit = mix(win * on, 0.12 * step(0.0, wv) * step(vH, vTop - 1.2), smoothstep(0.35, 0.9, px));
  vec3 warm = mix(vec3(1.0, 0.7, 0.4), vec3(0.82, 0.88, 1.0), step(0.78, fract(vSeed * 7.13)));
  totalEmissiveRadiance += warm * lit * pow(uNight, 0.6) * 2.2; // lights come on early in the dusk
}
if (simc.a > 0.0) totalEmissiveRadiance += simc.rgb * uNight * 0.35;`);
  };
  mat.userData.uniforms = u;
  mat.customProgramCacheKey = () => 'city-v3';
  return mat;
}

const CHUNK = 1500;

export function buildCity(list, terrain, { heightScale = 1.25, palette, skip = () => false }) {
  const group = new THREE.Group();
  group.name = 'city';
  const geoBox = boxGeometry();
  const geoGable = gableGeometry();
  const mat = cityMaterial(new THREE.Color(palette.roof));
  const chunks = new Map();
  const key = (x, z) => `${Math.floor((x - terrain.x0) / CHUNK)},${Math.floor((z - terrain.z0) / CHUNK)}`;
  for (const b of list) {
    if (skip(b.x, b.z)) continue;
    const k = key(b.x, b.z);
    let c = chunks.get(k);
    if (!c) chunks.set(k, (c = { box: [], gable: [] }));
    (b.roof === 1 ? c.gable : c.box).push(b);
  }
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const col = new THREE.Color();
  const tints = palette.buildings;
  const size = (b) => Math.max(b.w, b.d, b.h * heightScale * 0.8);
  const lodMeshes = [];
  let count = 0;
  for (const c of chunks.values()) {
    for (const [arr, geo] of [[c.box, geoBox], [c.gable, geoGable]]) {
      if (!arr.length) continue;
      // largest first: far away a chunk draws a prefix, leaving out what would be smaller than a pixel
      arr.sort((a, b) => size(b) - size(a));
      const mesh = new THREE.InstancedMesh(geo, mat, arr.length);
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (const b of arr) { x0 = Math.min(x0, b.x); x1 = Math.max(x1, b.x); z0 = Math.min(z0, b.z); z1 = Math.max(z1, b.z); }
      mesh.userData.lod = { sizes: Float32Array.from(arr, size), box: [x0, z0, x1, z1], key: -1 };
      mesh.userData.items = arr; // instance i is arr[i] (regroundCity places them again)
      lodMeshes.push(mesh);
      arr.forEach((b, i) => {
        const { y, skirt } = terrain.footprintY(b.x, b.z, b.w / 2, b.d / 2, b.a);
        const h = b.h * heightScale + skirt + 0.4;
        p.set(b.x, y - skirt - 0.4, b.z);
        q.setFromAxisAngle(up, -b.a);
        s.set(b.w, h, b.d);
        m4.compose(p, q, s);
        mesh.setMatrixAt(i, m4);
        const base = tints[b.type] ?? tints[0];
        const jitter = 1 + (hash(b.x, b.z) - 0.5) * 0.05;
        col.setRGB(base[0] * jitter, base[1] * jitter, base[2] * jitter);
        mesh.setColorAt(i, col);
      });
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      mesh.computeBoundingBox?.();
      group.add(mesh);
      count += arr.length;
    }
  }
  group.userData = { count, material: mat, lodMeshes, heightScale };
  return group;
}

// After the ground changed shape (Terrain: Steps | Smooth): every building again on the drawn surface, by the
// same placement as buildCity, written into the existing instances (colours, materials and LOD stay).
export function regroundCity(group, terrain, heightScale = group.userData.heightScale) {
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  for (const mesh of group.userData.lodMeshes || []) {
    const arr = mesh.userData.items;
    if (!arr) continue;
    arr.forEach((b, i) => {
      const { y, skirt } = terrain.footprintY(b.x, b.z, b.w / 2, b.d / 2, b.a);
      const h = b.h * heightScale + skirt + 0.4;
      p.set(b.x, y - skirt - 0.4, b.z);
      q.setFromAxisAngle(up, -b.a);
      s.set(b.w, h, b.d);
      m4.compose(p, q, s);
      mesh.setMatrixAt(i, m4);
    });
    mesh.instanceMatrix.clearUpdateRanges();
    mesh.instanceMatrix.needsUpdate = true;
    // bounds over every building, not only the prefix the LOD draws now (a far chunk may draw none)
    const n = mesh.count;
    mesh.count = arr.length;
    mesh.computeBoundingSphere();
    mesh.computeBoundingBox?.();
    mesh.count = n;
  }
}

// Level of detail, every frame: in each chunk, leave out the buildings smaller than about `px` screen pixels
// at that distance. `mPerPx`: metres per screen pixel at 1 m from the camera. Returns true when the set of
// drawn buildings changed (the cached shadow map needs a redraw).
export function cityLod(group, cam, mPerPx, px = 0.7) {
  if (cam === null) { for (const m of group.userData.lodMeshes) m.userData.lod.key = -1; return true; } // reset
  let changed = false;
  for (const m of group.userData.lodMeshes) {
    const L = m.userData.lod, b = L.box;
    const dx = Math.max(b[0] - cam.x, 0, cam.x - b[2]), dz = Math.max(b[1] - cam.z, 0, cam.z - b[3]);
    const min = Math.hypot(dx, dz, cam.y) * mPerPx * px;
    const key = min < 2.5 ? 0 : Math.round(Math.log(min) / Math.log(1.2)); // steps of 20%, so counts change rarely
    if (key === L.key) continue;
    L.key = key;
    const lim = key === 0 ? 0 : Math.pow(1.2, key);
    let lo = 0, hi = L.sizes.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (L.sizes[mid] >= lim) lo = mid + 1; else hi = mid; }
    if (lo !== m.count) { m.count = lo; m.visible = lo > 0; changed = true; }
  }
  return changed;
}

function hash(x, z) {
  let h = Math.imul((x * 4) | 0, 374761393) + Math.imul((z * 4) | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
