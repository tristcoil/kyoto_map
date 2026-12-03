// Terrain: Steps | Smooth, switched live on the Kyoto model. world.setGround swaps the ground; everything standing
// on it is then placed again on the new surface. Objects keep their identity (the frame loop's LOD, picking, the
// network and the labels hold them), so what cannot be moved in place is rebuilt into the same group. The heritage,
// the landmarks and the bridges have the ground baked into their vertices: one set per style, built on first use
// and swapped after that. The set swapped out keeps its GPU buffers, as the ground does (world.setGround): freeing
// them made every later switch upload them again in its first frame.

import { SETTINGS } from './world.js';
import { regroundCity } from '../world/city.js';
import { buildHeritage } from '../world/heritage.js';
import { buildBridges } from '../world/bridges.js';
import { buildLandmarks, excluded, landmarkTint } from '../world/landmarks.js';
import { PALETTE } from '../palette.js';

let busy = false;
export const restyling = () => busy;
const nextFrame = () => new Promise((r) => requestAnimationFrame(r));

// what one style rebuilds: the children of world.temples and world.landmarks (and their userData), the bridges' geometry
function current(world) {
  return {
    temples: world.temples.children.slice(), templesData: world.temples.userData,
    landmarks: world.landmarks.children.slice(), landmarksData: world.landmarks.userData,
    bridges: world.bridges.geometry,
  };
}
function build(world) {
  const T = world.terrain, heightScale = SETTINGS.heightScale;
  const temples = buildHeritage(world.heritage, T, { heightScale, skip: excluded, palette: PALETTE, tint: landmarkTint(PALETTE) });
  const landmarks = buildLandmarks(T, PALETTE, SETTINGS, world.landmarkArgs);
  const bridges = buildBridges(world.streets.bridges, T, PALETTE);
  bridges.material.dispose(); // only its geometry moves into world.bridges
  return {
    temples: temples.children.slice(), templesData: temples.userData,
    landmarks: landmarks.children.slice(), landmarksData: landmarks.userData,
    bridges: bridges.geometry,
  };
}
function adopt(group, children, data) {
  group.clear();
  for (const o of children) group.add(o); // (leaves the fresh group it was built in)
  group.userData = data;
}

// → false when the style is already `smooth` or a switch is under way, else true once everything is in place
export async function restyleWorld(world, smooth, { view, labels, lanterns, railway, railUI, net } = {}) {
  smooth = !!smooth;
  if (busy || world.terrain.smooth === smooth) return false;
  busy = true;
  try {
    // the control's new state (and any toast) on screen first: the switch holds the main thread for a moment
    await nextFrame();
    await nextFrame();
    const t0 = performance.now(), T = world.terrain;
    view?.stopAnim?.();
    const tgt = view?.controls.target, y0 = tgt ? T.surfaceY(tgt.x, tgt.z) : 0;
    const sets = (world.styleSets ??= {}), from = T.smooth ? 'smooth' : 'steps', to = smooth ? 'smooth' : 'steps';
    sets[from] = current(world);
    world.setGround(smooth);
    regroundCity(world.city, T, SETTINGS.heightScale);
    const next = (sets[to] ??= build(world));
    adopt(world.temples, next.temples, next.templesData);
    adopt(world.landmarks, next.landmarks, next.landmarksData);
    world.bridges.geometry = next.bridges;
    world.trees.reground();
    lanterns?.reground(T);
    labels?.reground();
    railway?.reground();
    railUI?.reground();
    net?.network?.refreshHeights();
    net?.rflink?.refreshHeights();
    net?.drive?.refreshHeights();
    // the camera keeps its place over the ground
    if (tgt) {
      const dy = T.surfaceY(tgt.x, tgt.z) - y0;
      tgt.y += dy;
      view.camera.position.y += dy;
    }
    view?.invalidateShadows();
    console.info('[kyoto] terrain', to, `${Math.round(performance.now() - t0)} ms`);
    return true;
  } finally {
    busy = false;
  }
}
