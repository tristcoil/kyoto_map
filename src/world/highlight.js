// Glowing street ribbons drawn over the model (street songs, address lessons) and a direction arrow.
// Ribbons keep a constant on-screen width: the vertex shader offsets the centreline by uWidth.

import * as THREE from 'three';

const vert = /* glsl */ `
  attribute vec3 aDir;
  attribute float aSide;
  uniform float uWidth;
  void main() {
    vec3 n = normalize(vec3(-aDir.z, 0.0, aDir.x));
    vec3 p = position + n * aSide * uWidth * 0.5;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }`;
const frag = /* glsl */ `
  uniform vec3 uColor; uniform float uOpacity;
  void main() { gl_FragColor = vec4(uColor, uOpacity); }`;

export class Highlighter {
  constructor(scene, terrain, streetLines) {
    this.scene = scene; this.terrain = terrain; this.lines = streetLines; // Map id -> [[ [x,z], ... ], ...]
    this.group = new THREE.Group();
    this.group.name = 'highlights';
    this.group.userData.noAO = true;
    this.group.renderOrder = 10;
    scene.add(this.group);
    this.meshes = [];
    this.width = 20;
    this.arrow = null;
  }

  ribbon(polylines, color, opacity, widthMul) {
    const pos = [], dir = [], side = [], idx = [];
    let base = 0;
    for (const line of polylines) {
      // resample so the ribbon follows the terraces
      const pts = [];
      for (let i = 0; i + 1 < line.length; i++) {
        const [ax, az] = line[i], [bx, bz] = line[i + 1];
        const len = Math.hypot(bx - ax, bz - az);
        const n = Math.max(1, Math.ceil(len / 25));
        for (let k = 0; k < n; k++) pts.push([ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n]);
      }
      pts.push(line[line.length - 1]);
      if (pts.length < 2) continue;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
        const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1;
        const y = this.terrain.surfaceY(pts[i][0], pts[i][1]) + 3;
        for (const s of [-1, 1]) { pos.push(pts[i][0], y, pts[i][1]); dir.push(dx / l, 0, dz / l); side.push(s); }
        if (i > 0) { const o = base + (i - 1) * 2; idx.push(o, o + 2, o + 1, o + 1, o + 2, o + 3); }
      }
      base += pts.length * 2;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aDir', new THREE.Float32BufferAttribute(dir, 3));
    g.setAttribute('aSide', new THREE.Float32BufferAttribute(side, 1));
    g.setIndex(idx);
    const m = new THREE.ShaderMaterial({
      vertexShader: vert, fragmentShader: frag, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { uColor: { value: new THREE.Color(color) }, uOpacity: { value: opacity }, uWidth: { value: this.width * widthMul } },
    });
    m.userData.widthMul = widthMul;
    const mesh = new THREE.Mesh(g, m);
    mesh.renderOrder = 10;
    mesh.frustumCulled = false;
    return mesh;
  }

  // entries: [{ id, color, opacity, width }]
  show(entries) {
    this.clear();
    for (const e of entries) {
      const ls = this.lines.get(e.id);
      if (!ls || !ls.length) continue;
      const glow = this.ribbon(ls, e.color, (e.opacity ?? 0.9) * 0.28, (e.width ?? 1) * 2.6);
      const core = this.ribbon(ls, e.color, e.opacity ?? 0.9, e.width ?? 1);
      this.group.add(glow, core);
      this.meshes.push(glow, core);
    }
  }

  setArrow(x, z, dir, color = '#c8483a') {
    this.clearArrow();
    const g = new THREE.ConeGeometry(1, 2.2, 3);
    g.rotateX(Math.PI / 2); // points +z
    const m = new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.95 });
    const a = new THREE.Mesh(g, m);
    a.renderOrder = 11;
    const ang = { s: 0, n: Math.PI, e: Math.PI / 2, w: -Math.PI / 2 }[dir] ?? 0;
    a.rotation.y = ang;
    a.position.set(x, this.terrain.surfaceY(x, z) + 6, z);
    a.userData.base = a.position.clone();
    this.arrow = a;
    this.group.add(a);
  }
  clearArrow() { if (this.arrow) { this.group.remove(this.arrow); this.arrow.geometry.dispose(); this.arrow.material.dispose(); this.arrow = null; } }

  clear() {
    for (const m of this.meshes) { this.group.remove(m); m.geometry.dispose(); m.material.dispose(); }
    this.meshes = [];
  }

  update(dist, now) {
    this.width = Math.min(90, Math.max(5, dist * 0.0032));
    for (const m of this.meshes) m.material.uniforms.uWidth.value = this.width * m.material.userData.widthMul;
    if (this.arrow) {
      const s = Math.max(6, dist * 0.012);
      this.arrow.scale.setScalar(s);
      this.arrow.position.y = this.arrow.userData.base.y + s * 1.2 + Math.sin(now / 300) * s * 0.15;
    }
  }

  // intersection of two streets (closest approach of their polylines)
  crossing(idA, idB) {
    const A = this.lines.get(idA), B = this.lines.get(idB);
    if (!A || !B) return null;
    let best = null;
    for (const la of A) for (let i = 0; i + 1 < la.length; i++) {
      const p = la[i], p2 = la[i + 1];
      for (const lb of B) for (let j = 0; j + 1 < lb.length; j++) {
        const q = lb[j], q2 = lb[j + 1];
        const r = [p2[0] - p[0], p2[1] - p[1]], s = [q2[0] - q[0], q2[1] - q[1]];
        const den = r[0] * s[1] - r[1] * s[0];
        if (Math.abs(den) > 1e-9) {
          const t = ((q[0] - p[0]) * s[1] - (q[1] - p[1]) * s[0]) / den;
          const u = ((q[0] - p[0]) * r[1] - (q[1] - p[1]) * r[0]) / den;
          if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return [p[0] + t * r[0], p[1] + t * r[1]];
        }
        const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
        if (!best || d < best.d) best = { d, pt: [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2] };
      }
    }
    return best && best.d < 200 ? best.pt : null;
  }
}
