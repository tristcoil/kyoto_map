// The smooth alternative to the terraced boards (src/world/terrain.js): the same DEM drawn as a continuous
// heightfield, one vertex per sample at t.smoothY(h) (the same vertical exaggeration). Each cell is split on
// the v00–v11 diagonal like the terraced mesher, so Terrain.smoothSurfaceY (which interpolates on that split)
// lands exactly on the drawn triangles. Imports only three: terrain.js imports this module.

import * as THREE from 'three';

function heights(t) {
  const Y = new Float32Array(t.nx * t.nz);
  for (let i = 0; i < Y.length; i++) Y[i] = t.smoothY(t.H[i]);
  return Y;
}

// indexed grid with vertex normals (the material must not be flat-shaded: setTerrainSmooth)
export function buildSmoothGeometry(t) {
  const { nx, nz, cell, x0, z0 } = t;
  const Y = heights(t), n = nx * nz;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
  for (let j = 0; j < nz; j++) {
    const jm = j > 0 ? j - 1 : j, jp = j < nz - 1 ? j + 1 : j;
    for (let i = 0; i < nx; i++) {
      const v = j * nx + i, im = i > 0 ? i - 1 : i, ip = i < nx - 1 ? i + 1 : i;
      pos[v * 3] = x0 + i * cell; pos[v * 3 + 1] = Y[v]; pos[v * 3 + 2] = z0 + j * cell;
      // central differences of the drawn heights (one-sided at the border), so the clamped sea stays flat
      const gx = (Y[j * nx + ip] - Y[j * nx + im]) / ((ip - im) * cell);
      const gz = (Y[jp * nx + i] - Y[jm * nx + i]) / ((jp - jm) * cell);
      const l = Math.hypot(gx, 1, gz);
      nor[v * 3] = -gx / l; nor[v * 3 + 1] = 1 / l; nor[v * 3 + 2] = -gz / l;
    }
  }
  const idx = new (n < 65536 ? Uint16Array : Uint32Array)((nx - 1) * (nz - 1) * 6);
  let o = 0;
  for (let j = 0; j + 1 < nz; j++) for (let i = 0; i + 1 < nx; i++) {
    const v00 = j * nx + i, v10 = v00 + 1, v01 = v00 + nx, v11 = v01 + 1;
    idx[o++] = v00; idx[o++] = v01; idx[o++] = v11; // front faces up
    idx[o++] = v00; idx[o++] = v11; idx[o++] = v10;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeBoundingBox(); g.computeBoundingSphere();
  t.smoothStats = { verts: n, tris: idx.length / 3 };
  return g;
}

// The four outer faces of the block: curtains from y = 0 up to the edge of the surface, facing outward
// (as Terrain.buildSides). Segments lying on the sea (both tops at 0) are left out.
export function buildSmoothSides(t) {
  const { nx, nz, cell, H, x0, z0 } = t;
  const pos = [], nor = [];
  const edge = (verts, nxo, nzo) => {
    for (let k = 0; k + 1 < verts.length; k++) {
      const u = verts[k], v = verts[k + 1];
      let ax = x0 + (u % nx) * cell, az = z0 + Math.floor(u / nx) * cell, ay = t.smoothY(H[u]);
      let bx = x0 + (v % nx) * cell, bz = z0 + Math.floor(v / nx) * cell, by = t.smoothY(H[v]);
      if (ay <= 0 && by <= 0) continue;
      if (-(bz - az) * nxo + (bx - ax) * nzo < 0) { [ax, bx] = [bx, ax]; [az, bz] = [bz, az]; [ay, by] = [by, ay]; }
      pos.push(ax, 0, az, bx, 0, bz, bx, by, bz, ax, 0, az, bx, by, bz, ax, ay, az);
      for (let q = 0; q < 6; q++) nor.push(nxo, 0, nzo);
    }
  };
  const north = [], south = [], west = [], east = [];
  for (let i = 0; i < nx; i++) { north.push(i); south.push((nz - 1) * nx + i); }
  for (let j = 0; j < nz; j++) { west.push(j * nx); east.push(j * nx + nx - 1); }
  edge(north, 0, -1); edge(south, 0, 1); edge(west, -1, 0); edge(east, 1, 0);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return g;
}
