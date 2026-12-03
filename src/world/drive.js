// Drive-test points: every GPS fix of an imported measurement log (src/rf/measure.js) as a dot in the colour
// of its measured RSRP class, the same classes and colours as the simulation's signal map, so that measured
// and simulated can be compared by eye. A white ring keeps the dots apart from the coverage underneath.
// Points are in the frame of their rows (r.x, r.z); the layer goes into the object passed as `scene` (the Kyoto
// scene, or a group mapping that frame into the scene); refreshHeights() puts them on the drawn ground again.

import * as THREE from 'three';
import { MODES } from '../rf/display.js';

const VERT = /* glsl */ `
attribute vec3 color;
uniform float uPx;
varying vec3 vC;
void main() {
  vC = color;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(800.0 / max(-mv.z, 1.0), 5.0, 11.0) * uPx;
}`;
const FRAG = /* glsl */ `
varying vec3 vC;
void main() {
  float d = length(gl_PointCoord * 2.0 - 1.0);
  if (d > 1.0) discard;
  gl_FragColor = vec4(d > 0.6 ? vec3(1.0) : vC, 1.0);
}`;

export class DriveLayer {
  constructor(scene, terrain) {
    this.terrain = terrain;
    this.rows = [];
    this.points = new THREE.Points(new THREE.BufferGeometry(), new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, uniforms: { uPx: { value: 1 } }, depthTest: false, depthWrite: false, transparent: true,
    }));
    this.points.renderOrder = 7;
    this.points.frustumCulled = false;
    this.points.userData.noAO = true;
    this.points.visible = false;
    scene.add(this.points);
  }

  set(rows) {
    this.rows = rows;
    const n = rows.length, pos = new Float32Array(n * 3);
    rows.forEach((r, i) => pos.set([r.x, this.terrain.surfaceY(r.x, r.z) + 3, r.z], i * 3));
    const g = this.points.geometry;
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    this.recolor();
  }

  // the signal classes of the current colour-vision palette
  recolor() {
    const col = this.points.geometry.attributes.color;
    if (!col) return;
    const m = MODES[1], c = new THREE.Color();
    this.rows.forEach((r, i) => {
      let k = 0;
      while (k < 5 && r.rsrp < m.edges[k]) k++;
      c.set(m.colors[k]);
      col.setXYZ(i, c.r, c.g, c.b);
    });
    col.needsUpdate = true;
  }

  setVisible(on) { this.points.visible = on && this.rows.length > 0; }
  clear() { this.rows = []; this.points.geometry.dispose(); this.points.geometry = new THREE.BufferGeometry(); this.points.visible = false; }
  update(view) { if (this.points.visible) this.points.material.uniforms.uPx.value = view.renderer.getPixelRatio(); }
  // the drawn ground under the points, read again (a host whose ground streams in). idx: the rows whose ground may
  // have changed (default: all; a host that knows where the ground changed passes only those, a few at a time)
  refreshHeights(idx = null) {
    const P = this.points.geometry.attributes.position;
    if (!P || !this.rows.length) return;
    if (idx) for (const i of idx) { const r = this.rows[i]; if (r) P.setY(i, this.terrain.surfaceY(r.x, r.z) + 3); }
    else this.rows.forEach((r, i) => P.setY(i, this.terrain.surfaceY(r.x, r.z) + 3));
    P.needsUpdate = true;
  }
  dispose() {
    this.points.parent?.remove(this.points);
    this.points.geometry.dispose(); this.points.material.dispose();
  }
}
