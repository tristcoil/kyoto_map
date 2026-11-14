// Road bridges over the rivers, as thin decks a couple of metres above the water.

import * as THREE from 'three';

export function buildBridges(list, terrain, palette) {
  const pos = [], col = [];
  const C = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
  const deck = C('#efece6'), wood = C('#9c7553'), side = C('#d9d4cb'), post = C('#5e4b3d');
  const push = (p, c) => { pos.push(...p); col.push(...c, ...c, ...c); };
  // an upright box (centre x, z; from y0 up h; w along angle a, d across)
  const box = (x, y0, z, w, h, d, a, c) => {
    const ca = Math.cos(a), sa = Math.sin(a), hw = w / 2, hd = d / 2;
    const P = (u, v, y) => [x + u * ca - v * sa, y, z + u * sa + v * ca];
    const q = (p1, p2, p3, p4) => { push([...p1, ...p2, ...p3], c); push([...p1, ...p3, ...p4], c); };
    const y1 = y0 + h;
    const c00 = [-hw, -hd], c10 = [hw, -hd], c11 = [hw, hd], c01 = [-hw, hd];
    q(P(...c00, y1), P(...c01, y1), P(...c11, y1), P(...c10, y1));
    for (const [p, r] of [[c00, c10], [c10, c11], [c11, c01], [c01, c00]]) q(P(...p, y0), P(...r, y0), P(...r, y1), P(...p, y1));
  };
  for (const b of list) {
    const pts = b.pts;
    if (pts.length < 2) continue;
    const isWood = /渡月橋|嵐山|渡月/.test(b.name);
    const top = isWood ? wood : deck;
    // deck height: the higher of the two banks, a little above the board there
    const y0 = terrain.surfaceY(pts[0][0], pts[0][1]), y1 = terrain.surfaceY(pts[pts.length - 1][0], pts[pts.length - 1][1]);
    const y = Math.max(y0, y1) + 2.2;
    const t = 1.4, hw = Math.max(2.5, b.w / 2);
    // offset polyline (miter-less, averaged normals)
    const n = pts.length;
    const L = [], R = [];
    for (let i = 0; i < n; i++) {
      const a = pts[Math.max(0, i - 1)], c = pts[Math.min(n - 1, i + 1)];
      let dx = c[0] - a[0], dz = c[1] - a[1];
      const l = Math.hypot(dx, dz) || 1;
      dx /= l; dz /= l;
      const nx = -dz, nz = dx;
      L.push([pts[i][0] + nx * hw, pts[i][1] + nz * hw]);
      R.push([pts[i][0] - nx * hw, pts[i][1] - nz * hw]);
    }
    // Togetsukyō (渡月橋): timber railings along the deck and rows of slender piers in the river
    if (isWood) {
      let acc = 0, pier = 0;
      for (let i = 0; i + 1 < n; i++) {
        const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 0.1) continue;
        const a = Math.atan2(bz - az, bx - ax), ux = (bx - ax) / len, uz = (bz - az) / len, nx = -uz, nz = ux;
        for (const sgn of [-1, 1]) box((ax + bx) / 2 + nx * sgn * (hw - 0.3), y + 1.0, (az + bz) / 2 + nz * sgn * (hw - 0.3), len, 0.22, 0.25, a, post);
        for (let s = (3 - acc % 3) % 3; s < len; s += 3) {
          const x = ax + ux * s, z = az + uz * s;
          for (const sgn of [-1, 1]) box(x + nx * sgn * (hw - 0.3), y, z + nz * sgn * (hw - 0.3), 0.3, 1.1, 0.3, a, post);
        }
        for (let s = (9 - pier % 9) % 9; s < len; s += 9) {
          const x = ax + ux * s, z = az + uz * s;
          const g = terrain.surfaceY(x, z) - 1;
          for (const k of [-0.75, 0, 0.75]) box(x + nx * k * hw, g, z + nz * k * hw, 0.6, y - t - g, 0.6, a, post);
          box(x, y - t - 0.5, z, 0.6, 0.5, hw * 2, a, post);
        }
        acc += len; pier += len;
      }
    }
    // extend the ends a little onto the banks
    for (let i = 0; i + 1 < n; i++) {
      const l0 = L[i], l1 = L[i + 1], r0 = R[i], r1 = R[i + 1];
      // top (two triangles), wound to face up
      const tri = (a, b2, c, yy, cc, up) => {
        const ab = [b2[0] - a[0], b2[1] - a[1]], ac = [c[0] - a[0], c[1] - a[1]];
        const cross = ab[1] * ac[0] - ab[0] * ac[1];
        if ((cross > 0) === up) push([a[0], yy, a[1], b2[0], yy, b2[1], c[0], yy, c[1]], cc);
        else push([a[0], yy, a[1], c[0], yy, c[1], b2[0], yy, b2[1]], cc);
      };
      tri(l0, l1, r1, y, top, true); tri(l0, r1, r0, y, top, true);
      tri(l0, l1, r1, y - t, side, false); tri(l0, r1, r0, y - t, side, false);
      // sides
      for (const [p, q] of [[l0, l1], [r1, r0]]) {
        push([p[0], y - t, p[1], q[0], y - t, q[1], q[0], y, q[1]], side);
        push([p[0], y - t, p[1], q[0], y, q[1], p[0], y, p[1]], side);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.8, side: THREE.DoubleSide }));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.name = 'bridges';
  return mesh;
}
