// Paper lanterns (chōchin) along the old streets: Pontochō, Hanamikōji, Kiyamachi by the Takase river, the
// Teramachi and Shinkyōgoku arcades, Jingū-michi, and Shijō between the river and Yasaka Shrine.
// Each is a small paper lantern under the eaves, plus a glow sprite that keeps a few pixels of size from afar,
// so at night the lantern-lit streets read even at city scale (and feed the bloom).

import * as THREE from 'three';
import { toX, toZ } from '../geo.js';

const box = (lat0, lon0, lat1, lon1) => [toX(Math.min(lon0, lon1)), toZ(Math.max(lat0, lat1)), toX(Math.max(lon0, lon1)), toZ(Math.min(lat0, lat1))];
// [street (OSM name), spacing m, offset from the centre line m, light colour, paper colour, area limit]
const STREETS = [
  ['先斗町通', 5, 2.0, '#ff7a33', '#f6efe2'],
  ['花見小路通', 7, 3.6, '#ff8236', '#e9e0cf'],
  ['花見小路', 7, 3.6, '#ff8236', '#e9e0cf'],
  ['木屋町通', 9, 4.8, '#ffad55', '#f6efe2'],
  ['新京極通', 8, 3.4, '#ffc27a', '#f6efe2'],
  ['寺町通', 9, 3.4, '#ffc27a', '#f6efe2', box(35.0035, 135.7660, 35.0105, 135.7700)], // the covered arcade, Shijō to Sanjō
  ['神宮道', 10, 6.5, '#ff8a3c', '#d9473a'],
  ['四条通', 7, 10, '#ff8a3c', '#d9473a', box(35.0010, 135.7705, 35.0060, 135.7800)], // Gion: the bridge to Yasaka Shrine
];

const GLOW_VS = /* glsl */ `
attribute vec3 color;
uniform float uNight, uScale, uPx;
varying vec3 vColor;
varying float vA;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float px = uScale * 7.0 / max(-mv.z, 1.0);        // a 7 m halo, in pixels
  gl_PointSize = clamp(px, 2.4 * uPx, 30.0 * uPx);   // never smaller than a few pixels, nor huge up close
  vColor = color;
  vA = uNight * mix(0.55, 1.0, clamp(px / (8.0 * uPx), 0.0, 1.0));
}`;
const GLOW_FS = /* glsl */ `
varying vec3 vColor;
varying float vA;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  float a = exp(-r * r * 3.5) * (1.0 - smoothstep(0.75, 1.0, r));
  gl_FragColor = vec4(vColor * a * vA * 2.4, 1.0);
}`;

export function buildLanterns(streets, terrain) {
  const byName = new Map(streets.map((s) => [s.name, s.lines]));
  const pos = [], light = [], paper = [];
  const taken = new Set();
  const c = new THREE.Color();
  for (const [name, spacing, off, lightHex, paperHex, area] of STREETS) {
    for (const line of byName.get(name) || []) {
      let acc = spacing / 2, side = 1;
      for (let i = 0; i + 1 < line.length; i++) {
        const [ax, az] = line[i], [bx, bz] = line[i + 1];
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 0.01) continue;
        const nx = -(bz - az) / len, nz = (bx - ax) / len;
        for (; acc <= len; acc += spacing, side = -side) {
          const t = acc / len;
          const x = ax + (bx - ax) * t + nx * off * side, z = az + (bz - az) * t + nz * off * side;
          if (area && !(x > area[0] && x < area[2] && z > area[1] && z < area[3])) continue;
          const k = `${Math.round(x / 3)},${Math.round(z / 3)}`; // streets listed twice: one lantern per spot
          if (taken.has(k)) continue;
          taken.add(k);
          pos.push(x, terrain.surfaceY(x, z) + 3.6, z);
          c.set(lightHex); light.push(c.r, c.g, c.b);
          c.set(paperHex); paper.push(c.r, c.g, c.b);
        }
        acc -= len;
      }
    }
  }
  const n = pos.length / 3;
  const group = new THREE.Group();
  group.name = 'lanterns';
  if (!n) return { group, update() {}, reground() {}, count: 0 };

  // the lanterns themselves: paper cylinders that light up from inside
  const body = new THREE.CylinderGeometry(0.36, 0.36, 0.78, 8, 1);
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8, emissive: 0xffffff, emissiveIntensity: 0 });
  // the glow colour per lantern rides on the instance colour: emissive = colour x intensity
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= vColor.rgb;');
  };
  mat.customProgramCacheKey = () => 'lantern-v1';
  const mesh = new THREE.InstancedMesh(body, mat, n);
  const m4 = new THREE.Matrix4();
  for (let i = 0; i < n; i++) {
    m4.makeTranslation(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
    mesh.setMatrixAt(i, m4);
    mesh.setColorAt(i, c.setRGB(paper[i * 3], paper[i * 3 + 1], paper[i * 3 + 2]));
  }
  mesh.computeBoundingSphere();
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  group.add(mesh);

  // the glow: one point sprite per lantern, added on top of the scene
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(light, 3));
  const glowMat = new THREE.ShaderMaterial({
    vertexShader: GLOW_VS, fragmentShader: GLOW_FS,
    uniforms: { uNight: { value: 0 }, uScale: { value: 1 }, uPx: { value: 1 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const glow = new THREE.Points(g, glowMat);
  glow.frustumCulled = false;
  glow.renderOrder = 2;
  group.add(glow);

  return {
    group, count: n,
    // every frame: brightness from the night, sprite scale from the camera and resolution
    update(night, view) {
      mat.emissiveIntensity = night * 3.2;
      glow.visible = night > 0.02;
      if (!glow.visible) return;
      const u = glowMat.uniforms, pr = view.renderer.getPixelRatio();
      u.uNight.value = night;
      u.uPx.value = pr;
      u.uScale.value = (window.innerHeight * pr * 0.5) / Math.tan(THREE.MathUtils.degToRad(view.camera.fov) / 2);
    },
    // after the ground changed shape (Terrain: Steps | Smooth): lanterns and glows at the new street height
    reground(t = terrain) {
      for (let i = 0; i < n; i++) {
        pos[i * 3 + 1] = t.surfaceY(pos[i * 3], pos[i * 3 + 2]) + 3.6;
        mesh.setMatrixAt(i, m4.makeTranslation(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]));
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      g.attributes.position.array.set(pos);
      g.attributes.position.needsUpdate = true;
      if (g.boundingSphere) g.computeBoundingSphere();
    },
  };
}
