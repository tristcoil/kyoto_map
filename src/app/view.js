// Renderer, camera, controls, light rig and camera animation.

import * as THREE from 'three';
import { MapControls } from 'three/examples/jsm/controls/MapControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { Post } from '../render/post.js';
import { PALETTE } from '../palette.js';
import { lightingFor, SkyTexture } from './sky.js';
import { SHARED } from '../render/shared.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export class View {
  constructor(canvas) {
    const r = (this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: false }));
    // render scale: a fraction of the screen's pixel ratio (capped at 2), set by the quality mode and, in
    // 'auto', moved by the dynamic-resolution controller to hold 60 fps
    this.q = { mode: 'auto', scale: 1, min: 0.45, ceiling: 1, lastChange: 0, holdUntil: 0, lastNow: 0, probe: false, win: null };
    this.q.scale = this.budgetScale(2.6e6);
    r.setPixelRatio(this.pixelRatio());
    r.setSize(window.innerWidth, window.innerHeight, false);
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    // the shadow map is kept between frames and redrawn only when the sun or the shadowed area changes
    r.shadowMap.autoUpdate = false;
    r.shadowMap.needsUpdate = true;
    r.toneMapping = THREE.NeutralToneMapping;
    r.toneMappingExposure = 1.0;
    r.outputColorSpace = THREE.SRGBColorSpace;

    const s = (this.scene = new THREE.Scene());
    this.sky = new SkyTexture();
    s.background = this.sky.texture;
    s.fog = new THREE.Fog(PALETTE.fog, 20000, 60000);
    const pmrem = new THREE.PMREMGenerator(r);
    s.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    s.environmentIntensity = 0.35;

    const c = (this.camera = new THREE.PerspectiveCamera(30, window.innerWidth / window.innerHeight, 10, 120000));
    c.position.set(2600, 9000, 12500);

    const ctl = (this.controls = new MapControls(c, canvas));
    ctl.enableDamping = true;
    ctl.dampingFactor = 0.09;
    ctl.screenSpacePanning = false;
    ctl.minDistance = 90;
    ctl.maxDistance = 30000;
    ctl.maxPolarAngle = 1.32;
    ctl.zoomToCursor = true;
    ctl.zoomSpeed = 1.2;
    ctl.target.set(1200, 0, 300);
    ctl.update();

    // lights: soft sky + a low, warm sun that casts shadows
    this.hemi = new THREE.HemisphereLight(0xf4f6fa, 0xcdc6bb, 1.2);
    s.add(this.hemi);
    const sun = (this.sun = new THREE.DirectionalLight(0xfff8ef, 2.9));
    sun.castShadow = true;
    sun.shadow.mapSize.set(4096, 4096);
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.6;
    sun.shadow.radius = 3;
    s.add(sun, sun.target);
    this.sunAzimuth = 300; // degrees, 0 = north, clockwise
    this.sunElevation = 33;
    this.sunDir = new THREE.Vector3();
    this.setSun(this.sunAzimuth);

    this.post = new Post(r, s, c);
    this.lastCamPos = new THREE.Vector3(); this.lastTarget = new THREE.Vector3(); this.lastMove = 0;
    this.anim = null;
    this.bounds = null;
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  setBounds(map) { this.bounds = map; }

  // apply a light state from sky.js: sun direction and colour, sky light, background gradient, fog, night
  applyLighting(az, el) {
    const L = lightingFor(az, el);
    this.setSun(L.az, L.el);
    this.sun.color.copy(L.sunColor);
    this.sun.intensity = L.sunI;
    this.hemi.color.copy(L.hemiSky);
    this.hemi.groundColor.copy(L.hemiGround);
    this.hemi.intensity = L.hemiI;
    this.sky.set(L.top, L.bottom);
    this.scene.fog.color.copy(L.bottom);
    this.scene.environmentIntensity = L.env;
    SHARED.uNight.value = L.night;
    // lights on: bloom; ambient occlusion matters less in the dark (and should not dim the lit windows)
    this.post.bloom = L.night;
    this.post.aoStrength = 1 - 0.55 * L.night;
    this.lighting = L;
    return L;
  }

  invalidateShadows() { this.renderer.shadowMap.needsUpdate = true; }

  // ---------------------------------------------------------------- quality and resolution
  pixelRatio() { return Math.min(window.devicePixelRatio || 1, 2) * this.q.scale; }
  // the scale that draws about `pixels` pixels on this screen
  budgetScale(pixels) {
    const full = window.innerWidth * window.innerHeight * Math.min(window.devicePixelRatio || 1, 2) ** 2;
    return clamp(Math.sqrt(pixels / full), 0.45, 1);
  }
  setScale(s) {
    this.q.scale = clamp(s, this.q.min, 1);
    this.renderer.setPixelRatio(this.pixelRatio());
    this.resize();
  }
  // 'auto' (dynamic resolution, 60 fps), 'high' (full resolution), 'low' (fewer pixels, no AO, smaller shadows)
  setQuality(mode) {
    const q = this.q;
    q.mode = mode;
    q.ceiling = 1;
    q.probe = false;
    const shadow = mode === 'low' ? 2048 : 4096;
    if (this.sun.shadow.mapSize.x !== shadow) {
      this.sun.shadow.mapSize.set(shadow, shadow);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
      this.shadowFrame = null;
    }
    this.post.setAO(mode !== 'low');
    this.post.setSamples(mode === 'low' ? 2 : 4);
    this.setScale(mode === 'high' ? 1 : mode === 'low' ? this.budgetScale(1.3e6) : this.budgetScale(2.6e6));
  }
  // Dynamic resolution. When many recent frames arrive late (not one-off hitches), the render scale goes down;
  // it goes back up only on evidence of room: GPU timer queries showing a light frame, or (without them, e.g.
  // Firefox) a careful probe now and then, which is undone, and not retried as high, if frames start arriving late.
  adaptResolution(now) {
    const q = this.q, T = this.post.timer;
    const dt = now - q.lastNow;
    q.lastNow = now;
    if (q.mode !== 'auto' || document.hidden || !(dt > 0 && dt < 500)) return;
    const W = (q.win ||= { n: 0, late: 0, ring: new Uint8Array(90), i: 0 });
    const late = dt > 19.5 ? 1 : 0;
    W.late += late - W.ring[W.i];
    W.ring[W.i] = late;
    W.i = (W.i + 1) % W.ring.length;
    W.n = Math.min(W.n + 1, W.ring.length);
    if (now < q.holdUntil || W.n < 45) return;
    const lateFrac = W.late / W.n;
    const gpu = T.available && T.samples > 20 ? T.total - (T.ms.shadow || 0) : null; // shadow redraws do not scale
    let next = q.scale;
    if (lateFrac > 0.25) {
      // with a timer showing a light GPU frame the time goes elsewhere (CPU), and fewer pixels would not help
      if (gpu == null || gpu > 9) next = q.scale * (lateFrac > 0.6 ? 0.85 : 0.92);
      if (q.probe && now - q.lastChange < 8000) q.ceiling = q.scale * 0.97; // the last step up was one too many
    } else if (lateFrac < 0.03 && q.scale < Math.min(1, q.ceiling)) {
      // room for a shadow redraw on top of a normal frame: scale up only while the GPU frame stays near 8 ms
      if (gpu != null) { if (gpu < 7.5 && now - q.lastChange > 3000) next = q.scale * Math.min(1.08, Math.sqrt(8 / gpu)); }
      else if (now - q.lastChange > 12000) next = q.scale * 1.07;
      if (next > q.scale) { next = Math.min(next, q.ceiling); q.probe = true; }
    }
    next = clamp(next, q.min, 1);
    if (Math.abs(next - q.scale) / q.scale < 0.03) return;
    if (next < q.scale) q.probe = false;
    q.lastChange = now;
    q.holdUntil = now + 1500;
    W.n = 0; W.late = 0; W.ring.fill(0);
    T.samples = 0;
    this.setScale(next);
  }

  // labels are projected with the camera's matrices: refresh them after the controls moved the camera,
  // not only at render time, or every pin lags a frame behind while the map turns
  syncCamera() { this.camera.updateMatrixWorld(); }

  zoomBy(f) {
    const off = new THREE.Vector3().subVectors(this.camera.position, this.controls.target);
    const d = THREE.MathUtils.clamp(off.length() * f, this.controls.minDistance, this.controls.maxDistance);
    this.flyTo(this.controls.target.clone(), { distance: d, polar: this.controls.getPolarAngle(), azimuth: this.controls.getAzimuthalAngle(), duration: 0.45 });
  }

  setSun(azDeg, elDeg = this.sunElevation) {
    this.sunAzimuth = azDeg; this.sunElevation = elDeg;
    // shadows are cached: the light moves in quarter-degree steps, so a slowly moving sun redraws them now and then
    const st = this.sunStep || 0.25;
    const qa = Math.round(azDeg / st) * st, qe = Math.round(elDeg / st) * st;
    this.sunKey = `${qa}|${qe}`;
    const az = THREE.MathUtils.degToRad(qa), el = THREE.MathUtils.degToRad(qe);
    // direction pointing from the scene toward the sun; north = -z, east = +x
    this.sunDir.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setPixelRatio(this.pixelRatio());
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const d = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.post.setSize(d.x, d.y);
  }

  distance() { return this.camera.position.distanceTo(this.controls.target); }

  // Frame the shadow map around what the camera sees. The map is kept between frames: it is redrawn only when
  // the view no longer fits the current frame (panned out of its margin, zoomed out, or zoomed in so far that
  // its texels got twice too coarse), when the sun moves, or once more, tightly framed, when the camera comes
  // to rest. While the camera moves it is redrawn every so often, not every frame.
  fitShadow(now = performance.now()) {
    const t = this.controls.target, dist = this.distance();
    const fwd = _v1.subVectors(t, this.camera.position);
    fwd.y = 0;
    if (fwd.lengthSq() > 1e-6) fwd.normalize();
    const want = clamp(dist * 0.95, 220, 9800);
    const center = _v2.copy(t).addScaledVector(fwd, want * 0.25);
    const right = _v3.crossVectors(this.sunDir, _up).normalize();
    const upL = _v4.crossVectors(right, this.sunDir).normalize();
    const size = this.sun.shadow.mapSize.x;
    // resting: the camera has not moved for a quarter of a second
    const moved = this.camera.position.distanceToSquared(this.lastCamPos) + t.distanceToSquared(this.lastTarget) > 0.01;
    if (moved) this.lastMove = now;
    this.lastCamPos.copy(this.camera.position); this.lastTarget.copy(t);
    const resting = now - this.lastMove > 250;
    const f = this.shadowFrame;
    const pr = center.dot(right), pu = center.dot(upL), pd = center.dot(this.sunDir);
    if (f && f.sunKey === this.sunKey && f.size === size
      && Math.abs(pr - f.cr) + want <= f.ext && Math.abs(pu - f.cu) + want <= f.ext && Math.abs(pd - f.cd) < f.ext * 0.5
      && want * 2 >= f.ext && !(resting && f.ext > want * 1.3)) return;
    const ext = want * (resting ? 1.1 : 1.3);
    const texel = (2 * ext) / size;
    const cr = Math.round(pr / texel) * texel, cu = Math.round(pu / texel) * texel;
    this.shadowFrame = { cr, cu, cd: pd, ext, sunKey: this.sunKey, size };
    center.copy(right).multiplyScalar(cr).addScaledVector(upL, cu).addScaledVector(this.sunDir, pd);
    // depth range: ground far from the centre sits deep along a low sun (~0.85 m per metre of offset)
    const R = 40000, depth = Math.min(26000, ext * 2.5 + 3000);
    this.sun.position.copy(center).addScaledVector(this.sunDir, R);
    this.sun.target.position.copy(center);
    this.sun.target.updateMatrixWorld();
    const cam = this.sun.shadow.camera;
    cam.left = -ext; cam.right = ext; cam.top = ext; cam.bottom = -ext;
    cam.near = R - depth; cam.far = R + depth;
    cam.updateProjectionMatrix();
    this.sun.shadow.normalBias = clamp(texel * 0.9, 0.08, 4);
    this.sun.shadow.radius = clamp(3 * (1200 / ext), 1.5, 5);
    this.renderer.shadowMap.needsUpdate = true;
    this.shadowRedraws = (this.shadowRedraws || 0) + 1;
  }

  // smooth camera flight to a target point; keeps the current heading unless one is given
  flyTo(point, { distance = 900, polar = 0.92, azimuth = null, duration = 1.6 } = {}) {
    const ctl = this.controls, cam = this.camera;
    const off = new THREE.Vector3().subVectors(cam.position, ctl.target);
    const sph = new THREE.Spherical().setFromVector3(off);
    const from = { t: ctl.target.clone(), r: sph.radius, phi: sph.phi, theta: sph.theta };
    let theta = azimuth ?? sph.theta;
    // take the short way round
    while (theta - from.theta > Math.PI) theta -= 2 * Math.PI;
    while (theta - from.theta < -Math.PI) theta += 2 * Math.PI;
    const to = { t: point.clone(), r: distance, phi: polar, theta };
    // arc: pull back mid-flight when travelling far
    const travel = from.t.distanceTo(to.t);
    const lift = Math.min(travel * 0.6, 8000);
    this.anim = { from, to, lift, t0: performance.now(), dur: duration * 1000 * (travel > 4000 ? 1.25 : 1) };
  }

  stopAnim() { this.anim = null; }

  update(now) {
    const ctl = this.controls;
    if (this.anim) {
      const a = this.anim;
      const u = clamp((now - a.t0) / a.dur, 0, 1), e = ease(u);
      ctl.target.lerpVectors(a.from.t, a.to.t, e);
      const r = a.from.r + (a.to.r - a.from.r) * e + Math.sin(Math.PI * e) * a.lift;
      const phi = a.from.phi + (a.to.phi - a.from.phi) * e;
      const theta = a.from.theta + (a.to.theta - a.from.theta) * e;
      const off = new THREE.Vector3().setFromSpherical(new THREE.Spherical(r, phi, theta));
      this.camera.position.copy(ctl.target).add(off);
      this.camera.lookAt(ctl.target);
      if (u >= 1) this.anim = null;
    }
    ctl.update();
    // keep the target on the model
    if (this.bounds) {
      const b = this.bounds, t = ctl.target;
      const cx = clamp(t.x, b.x0, b.x1), cz = clamp(t.z, b.z0, b.z1);
      if (cx !== t.x || cz !== t.z) {
        const dx = cx - t.x, dz = cz - t.z;
        t.x = cx; t.z = cz;
        this.camera.position.x += dx; this.camera.position.z += dz;
      }
    }
    // depth range follows the zoom (keeps depth precision for AO)
    const dist = this.distance();
    const cam = this.camera;
    const near = clamp(dist * 0.03, 4, 400), far = dist * 6 + 30000;
    if (Math.abs(cam.near - near) > near * 0.1 || Math.abs(cam.far - far) > far * 0.1) {
      cam.near = near; cam.far = far; cam.updateProjectionMatrix();
    }
    this.scene.fog.near = dist * 1.6 + 4000;
    this.scene.fog.far = dist * 5 + 30000;
    this.fitShadow(now);
  }

  draw() { this.post.draw(); }
}
