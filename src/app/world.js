// Loads public/data and builds the model: board, layered terrain, city, temples, trees, bridges.

import * as THREE from 'three';
import { Terrain, terrainMaterial, sidesMaterial, setTerrainSmooth } from '../world/terrain.js';
import { parseBuildings, buildCity } from '../world/city.js';
import { buildHeritage } from '../world/heritage.js';
import { parseTrees, Trees } from '../world/trees.js';
import { buildBridges } from '../world/bridges.js';
import { buildLandmarks, excluded, treeExcluded, daimonjiLines, landmarkTint } from '../world/landmarks.js';
import { toX, toZ } from '../geo.js';
import { PALETTE } from '../palette.js';

const BASE = import.meta.env.BASE_URL + 'data/';

async function fetchBuf(name) {
  const r = await fetch(BASE + name);
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  return r.arrayBuffer();
}
async function fetchJson(name) {
  const r = await fetch(BASE + name);
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  return r.json();
}
function loadTexture(renderer, name) {
  return new Promise((resolve, reject) => {
    new THREE.TextureLoader().load(BASE + name, (t) => {
      t.flipY = false;
      t.colorSpace = THREE.NoColorSpace;
      t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.magFilter = THREE.LinearFilter;
      t.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
      t.generateMipmaps = true;
      resolve(t);
    }, undefined, reject);
  });
}

export const SETTINGS = { step: 10, exag: 1.6, heightScale: 1.3 };

// smooth: the ground drawn as one continuous surface instead of the 10 m boards (Settings → Terrain); the
// returned world.setGround(smooth) swaps the ground itself, src/app/restyle.js everything standing on it
export async function buildWorld(view, progress = () => {}, { pois = [], smooth = false } = {}) {
  const { renderer, scene } = view;
  progress(0.05, 'Reading the survey…');
  const meta = await fetchJson('meta.json');
  const [demBuf, bBuf, tBuf, heritage, streets, A, B, C, phBuf] = await Promise.all([
    fetchBuf('dem.bin'), fetchBuf('buildings.bin'), fetchBuf('trees.bin'), fetchJson('heritage.json'), fetchJson('streets.json'),
    loadTexture(renderer, 'groundA.png'), loadTexture(renderer, 'groundB.png'), loadTexture(renderer, 'groundC.png'),
    fetchBuf('plateau-heights.bin').catch(() => null), // surveyed heights (scripts/fetch-plateau.mjs), optional
  ]);
  progress(0.3, smooth ? 'Shaping the hills…' : 'Cutting the contour boards…');
  await tick();
  const u16 = new Uint16Array(demBuf);
  const dem = new Float32Array(u16.length);
  for (let i = 0; i < u16.length; i++) dem[i] = u16[i] * meta.dem.scale;
  const terrain = new Terrain(dem, meta, { step: SETTINGS.step, exag: SETTINGS.exag });
  terrain.setSmooth(smooth); // before anything is placed on it
  const tmat = terrainMaterial({ A, B, C }, meta, PALETTE);
  const tu = tmat.userData.uniforms;
  tu.uLayerH.value = terrain.layerH;
  tu.cBase.value.set(PALETTE.ground); tu.cRoad.value.set(PALETTE.road); tu.cRoadMajor.value.set(PALETTE.roadMajor);
  tu.cWater.value.set(PALETTE.water); tu.cPark.value.set(PALETTE.park); tu.cForest.value.set(PALETTE.forest);
  tu.cGrounds.value.set(PALETTE.grounds); tu.cSand.value.set(PALETTE.sand); tu.cFarm.value.set(PALETTE.farm);
  tu.cRail.value.set(PALETTE.rail); tu.cWall.value.set(PALETTE.wall);
  // in 2 km tiles, so the camera and the shadow map each draw only the tiles they see. One set per style, built
  // when first shown; all on tmat (the network's overlay and the coverage drape write its uniforms)
  const tiles = {};
  const groundTiles = (sm) => (tiles[sm ? 'smooth' : 'steps'] ??= splitByGrid(sm ? terrain.buildSmoothGeometry() : terrain.buildGeometry(), 2000).map((g) => {
    const m = new THREE.Mesh(g, tmat);
    m.receiveShadow = true;
    m.castShadow = true;
    return m;
  }));
  const tmesh = new THREE.Group();
  tmesh.name = 'terrain';
  tmesh.add(...groundTiles(smooth));
  setTerrainSmooth(tmat, smooth);
  scene.add(tmesh);

  const smat = sidesMaterial(terrain.layerH);
  smat.userData.uniforms.uSmooth.value = smooth ? 1 : 0;
  const sides = new THREE.Mesh(smooth ? terrain.buildSmoothSides() : terrain.buildSides(), smat);
  sides.receiveShadow = true;
  scene.add(sides);
  // the other style's ground in place of this one: the tiles leave tmesh (not hidden: the Raycaster still hits
  // invisible meshes, and picking casts at tmesh.children). Both sets stay on the GPU once built (steps 55 MB,
  // smooth 21 MB): freeing the old one made every later switch upload it again, a freeze of about a second
  const sideSets = { [smooth ? 'smooth' : 'steps']: sides.geometry };
  const setGround = (sm) => {
    sm = !!sm;
    if (sm === terrain.smooth) return;
    terrain.setSmooth(sm);
    tmesh.clear();
    tmesh.add(...groundTiles(sm));
    setTerrainSmooth(tmat, sm);
    sides.geometry = (sideSets[sm ? 'smooth' : 'steps'] ??= sm ? terrain.buildSmoothSides() : terrain.buildSides());
    smat.userData.uniforms.uSmooth.value = sm ? 1 : 0;
  };

  // the board the model sits on, and the table under it
  const m = meta.map, margin = 320, thick = 260;
  const board = new THREE.Mesh(
    new THREE.BoxGeometry(m.x1 - m.x0 + 2 * margin, thick, m.z1 - m.z0 + 2 * margin),
    new THREE.MeshStandardMaterial({ color: PALETTE.board, roughness: 0.55, metalness: 0 }),
  );
  board.position.set((m.x0 + m.x1) / 2, -thick / 2 - 0.5, (m.z0 + m.z1) / 2);
  board.receiveShadow = true;
  board.castShadow = true;
  scene.add(board);
  // engraved brass plate on the front edge of the board
  {
    await Promise.race([document.fonts?.ready, new Promise((r) => setTimeout(r, 1500))]);
    const cv = document.createElement('canvas');
    cv.width = 2048; cv.height = 128;
    const g = cv.getContext('2d');
    const grd = g.createLinearGradient(0, 0, 0, 128);
    grd.addColorStop(0, '#cfae6a'); grd.addColorStop(0.5, '#b8924f'); grd.addColorStop(1, '#a07d40');
    g.fillStyle = grd; g.fillRect(0, 0, 2048, 128);
    g.strokeStyle = 'rgba(70, 50, 20, 0.55)'; g.lineWidth = 3; g.strokeRect(10, 10, 2028, 108);
    g.fillStyle = '#3d2d16';
    g.textBaseline = 'middle'; g.textAlign = 'center';
    g.font = '700 64px "Shippori Mincho B1", "Hiragino Mincho ProN", serif';
    g.fillText('京 都', 360, 66);
    g.font = '600 40px "Manrope", sans-serif';
    g.fillText('K Y O T O   ·   35°00′ N   135°44′ E   ·   14.6 × 12.2 km', 1240, 66);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(3600, 225), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.35, metalness: 0.6 }));
    plate.position.set((m.x0 + m.x1) / 2, -thick / 2, m.z1 + margin + 1.5);
    scene.add(plate);
  }
  const table = new THREE.Mesh(new THREE.PlaneGeometry(400000, 400000), new THREE.MeshStandardMaterial({ color: PALETTE.table, roughness: 1, metalness: 0 }));
  table.rotation.x = -Math.PI / 2;
  table.position.y = -thick - 1;
  table.receiveShadow = true;
  scene.add(table);

  progress(0.5, 'Placing the buildings…');
  await tick();
  const blist = parseBuildings(bBuf);
  // surveyed heights from PLATEAU (MLIT's 3D city model) wherever the survey covers a block: Kyoto's real
  // skyline instead of OpenStreetMap's defaults (most buildings there have no height)
  let surveyed = 0;
  if (phBuf && phBuf.byteLength === blist.length * 2) {
    const ph = new Uint16Array(phBuf);
    for (let i = 0; i < blist.length; i++) if (ph[i]) { blist[i].h = (ph[i] - 1) / 10; surveyed++; }
  }
  const city = buildCity(blist, terrain, { heightScale: SETTINGS.heightScale, skip: excluded, palette: { roof: PALETTE.roof, buildings: PALETTE.buildings.map(hexToLinear) } });
  scene.add(city);
  const temples = buildHeritage(heritage, terrain, { heightScale: SETTINGS.heightScale, skip: excluded, palette: PALETTE, tint: landmarkTint(PALETTE) });
  scene.add(temples);

  progress(0.7, 'Planting the trees…');
  await tick();
  // keep the senbon torii, the bamboo path and the 大 of Daimonji clear of tree canopies
  const daiPoi = pois.find((p) => /daimonji/.test(p.id));
  const daiPos = daiPoi ? [toX(daiPoi.lon), toZ(daiPoi.lat)] : null;
  const clear = clearance(meta.map, 6);
  clear.lines(streets.inariPaths || [], 7);
  clear.lines(streets.bambooPaths || [], 8);
  clear.lines(daimonjiLines(daiPos), 17);
  {
    const segs = daimonjiLines(daiPos).flatMap((l) => l.slice(1).map((b, i) => [l[i][0], l[i][1], b[0], b[1]]));
    segs.slice(0, 8).forEach((sg, i) => tu.uMarks.value[i].set(...sg));
    tu.uMarkCount.value = Math.min(8, segs.length);
    tu.uMarkW.value = 8.5;
    if (segs.length) {
      const xs = segs.flatMap((sg) => [sg[0], sg[2]]), zs = segs.flatMap((sg) => [sg[1], sg[3]]), pad = 12;
      tu.uMarkBox.value.set(Math.min(...xs) - pad, Math.min(...zs) - pad, Math.max(...xs) + pad, Math.max(...zs) + pad);
    }
  }
  const treeData = parseTrees(tBuf);
  const trees = new Trees(treeData, terrain, { modelColor: PALETTE.tree, skip: (x, z) => treeExcluded(x, z) || clear.has(x, z) });
  scene.add(trees.group);

  progress(0.85, 'Bridges and landmarks…');
  await tick();
  const bridges = buildBridges(streets.bridges, terrain, PALETTE);
  scene.add(bridges);
  // pagodas present in the footprint data (kind 1) near Tō-ji / Yasaka?
  const near = (lat, lon, r) => heritage.some((h) => h[9] === 1 && Math.hypot(h[0] - toX(lon), h[1] - toZ(lat)) < r);
  // (kept: a change of terrain style builds them again on the other surface)
  const landmarkArgs = {
    inariPaths: streets.inariPaths, bambooPaths: streets.bambooPaths, walls: streets.walls,
    hasPagodaToji: near(34.98003, 135.74773, 160), hasPagodaYasaka: near(34.99858, 135.77934, 160),
    daimonji: daiPos,
  };
  const landmarks = buildLandmarks(terrain, PALETTE, SETTINGS, landmarkArgs);
  scene.add(landmarks);

  view.setBounds(meta.map);
  console.info('[kyoto] terrain', smooth ? terrain.smoothStats : terrain.stats, 'buildings', city.userData.count, 'heritage', temples.userData.count, 'trees', trees.data.n);
  // the raw building and tree lists stay available for the radio simulation's surface model (src/rf/)
  return { meta, terrain, city, temples, trees, streets, bridges, landmarks, tmesh, sides, heritage, buildings: blist, treeData, surveyed, landmarkArgs, setGround };
}

// split an indexed mesh into tiles by triangle centre; the tiles share the vertex buffers (all attributes: the
// smooth surface has normals)
function splitByGrid(g, cell) {
  const pos = g.attributes.position.array, idx = g.index.array, bb = g.boundingBox;
  const nx = Math.max(1, Math.ceil((bb.max.x - bb.min.x) / cell)), nz = Math.max(1, Math.ceil((bb.max.z - bb.min.z) / cell));
  const nt = idx.length / 3, tileOf = new Int32Array(nt), counts = new Int32Array(nx * nz);
  for (let t = 0; t < nt; t++) {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    const i = Math.min(nx - 1, Math.max(0, Math.floor(((pos[a] + pos[b] + pos[c]) / 3 - bb.min.x) / cell)));
    const j = Math.min(nz - 1, Math.max(0, Math.floor(((pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3 - bb.min.z) / cell)));
    tileOf[t] = j * nx + i;
    counts[j * nx + i]++;
  }
  const tiles = Array.from(counts, (n) => new Uint32Array(n * 3)), fill = new Int32Array(nx * nz);
  for (let t = 0; t < nt; t++) { const k = tileOf[t]; tiles[k].set(idx.subarray(t * 3, t * 3 + 3), fill[k]); fill[k] += 3; }
  const v = new THREE.Vector3();
  return tiles.filter((a) => a.length).map((a) => {
    const tg = new THREE.BufferGeometry();
    for (const [k, at] of Object.entries(g.attributes)) tg.setAttribute(k, at);
    tg.setIndex(new THREE.BufferAttribute(a, 1));
    const box = new THREE.Box3();
    for (let q = 0; q < a.length; q++) box.expandByPoint(v.fromArray(pos, a[q] * 3));
    tg.boundingBox = box;
    tg.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
    return tg;
  });
}

// coarse boolean grid of places where trees must not stand
function clearance(map, cell) {
  const w = Math.ceil((map.x1 - map.x0) / cell), h = Math.ceil((map.z1 - map.z0) / cell);
  const g = new Uint8Array(w * h);
  const mark = (x, z) => { const i = Math.floor((x - map.x0) / cell), j = Math.floor((z - map.z0) / cell); if (i >= 0 && j >= 0 && i < w && j < h) g[j * w + i] = 1; };
  return {
    lines(lines, r) {
      for (const line of lines) for (let k = 0; k + 1 < line.length; k++) {
        const [ax, az] = line[k], [bx, bz] = line[k + 1];
        const len = Math.hypot(bx - ax, bz - az);
        for (let t = 0; t <= len; t += cell * 0.5) {
          const x = ax + ((bx - ax) * t) / (len || 1), z = az + ((bz - az) * t) / (len || 1);
          for (let dz = -r; dz <= r; dz += cell * 0.5) for (let dx = -r; dx <= r; dx += cell * 0.5) if (dx * dx + dz * dz <= r * r) mark(x + dx, z + dz);
        }
      }
    },
    has(x, z) { const i = Math.floor((x - map.x0) / cell), j = Math.floor((z - map.z0) / cell); return i >= 0 && j >= 0 && i < w && j < h && g[j * w + i] === 1; },
  };
}

function hexToLinear(h) { const c = new THREE.Color(h); return [c.r, c.g, c.b]; }
const tick = () => new Promise((r) => setTimeout(r, 0));
