// Sculpting & Organic Mesh Engine (SDF + Surface Nets + Taubin Smooth + QEM Decimate + Brushes + OBJ/GLB)
// Pure JS + TypedArrays. Works in Browser, WebWorker, and Node.js.
(function (root) {
  'use strict';

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const mix = (a, b, t) => a + (b - a) * t;

  function hexToRgb(hex) {
    if (Array.isArray(hex) && hex.length >= 3) {
      const m = hex[0] > 1 || hex[1] > 1 || hex[2] > 1 ? 255 : 1;
      return [clamp(hex[0] / m, 0, 1), clamp(hex[1] / m, 0, 1), clamp(hex[2] / m, 0, 1)];
    }
    if (typeof hex === 'string' && /^#?[0-9a-f]{6}$/i.test(hex)) {
      const h = hex[0] === '#' ? hex.slice(1) : hex;
      const n = parseInt(h, 16);
      return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
    }
    return [0.76, 0.75, 0.74];
  }

  // Inverse YXZ Euler rotation matrix (matches Three.js Euler(x,y,z,'YXZ') / Roblox CFrame.fromOrientation)
  function invRotMatrixYXZ(rotDeg) {
    const rx = ((rotDeg && rotDeg[0]) || 0) * Math.PI / 180;
    const ry = ((rotDeg && rotDeg[1]) || 0) * Math.PI / 180;
    const rz = ((rotDeg && rotDeg[2]) || 0) * Math.PI / 180;
    const cx = Math.cos(rx), sx = Math.sin(rx);
    const cy = Math.cos(ry), sy = Math.sin(ry);
    const cz = Math.cos(rz), sz = Math.sin(rz);
    // R = Ry * Rx * Rz (forward). Transpose R^T is inverse.
    const r00 = cy * cz + sy * sx * sz;
    const r01 = -cy * sz + sy * sx * cz;
    const r02 = sy * cx;
    const r10 = cx * sz;
    const r11 = cx * cz;
    const r12 = -sx;
    const r20 = -sy * cz + cy * sx * sz;
    const r21 = sy * sz + cy * sx * cz;
    const r22 = cy * cx;
    // Return transpose rows
    return [r00, r10, r20, r01, r11, r21, r02, r12, r22];
  }

  /* ==================== SDF PRIMITIVES & OPERATIONS ==================== */

  function sdSphere(px, py, pz, r) {
    return Math.hypot(px, py, pz) - r;
  }

  function sdEllipsoid(px, py, pz, rx, ry, rz) {
    const ax = px / rx, ay = py / ry, az = pz / rz;
    const k0 = Math.hypot(ax, ay, az);
    if (k0 < 1e-8) return -Math.min(rx, ry, rz);
    const bx = ax / rx, by = ay / ry, bz = az / rz;
    const k1 = Math.hypot(bx, by, bz);
    return k0 * (k0 - 1.0) / k1;
  }

  // Exact tapered capsule (Round Cone) from a(ax,ay,az) to b(bx,by,bz) with radii r1, r2
  function sdRoundCone(px, py, pz, ax, ay, az, bx, by, bz, r1, r2) {
    const bax = bx - ax, bay = by - ay, baz = bz - az;
    const l2 = bax * bax + bay * bay + baz * baz;
    const pax = px - ax, pay = py - ay, paz = pz - az;
    if (l2 < 1e-8) return Math.hypot(pax, pay, paz) - Math.max(r1, r2);
    const rr = r1 - r2;
    const a2 = l2 - rr * rr;
    if (a2 <= 1e-6) {
      // Degenerate: one sphere encloses the other
      const d1 = Math.hypot(pax, pay, paz) - r1;
      const d2 = Math.hypot(px - bx, py - by, pz - bz) - r2;
      return Math.min(d1, d2);
    }
    const il2 = 1.0 / l2;
    const y = pax * bax + pay * bay + paz * baz;
    const z = y - l2;
    const x2x = pax * l2 - bax * y;
    const x2y = pay * l2 - bay * y;
    const x2z = paz * l2 - baz * y;
    const x2 = x2x * x2x + x2y * x2y + x2z * x2z;
    const y2 = y * y * l2;
    const z2 = z * z * l2;
    const k = Math.sign(rr) * rr * rr * x2;
    if (Math.sign(z) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - r2;
    if (Math.sign(y) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - r1;
    return (Math.sqrt(x2 * a2 * il2) + y * rr) * il2 - r1;
  }

  function sdRoundedBox(px, py, pz, hx, hy, hz, r) {
    const rr = Math.min(r, hx * 0.9, hy * 0.9, hz * 0.9);
    const qx = Math.abs(px) - (hx - rr);
    const qy = Math.abs(py) - (hy - rr);
    const qz = Math.abs(pz) - (hz - rr);
    const ox = qx > 0 ? qx : 0;
    const oy = qy > 0 ? qy : 0;
    const oz = qz > 0 ? qz : 0;
    return Math.hypot(ox, oy, oz) + Math.min(Math.max(qx, qy, qz), 0) - rr;
  }

  function sdCylinderY(px, py, pz, r, hy, bevel) {
    const b = Math.min(bevel || 0, r * 0.5, hy * 0.5);
    const dx = Math.hypot(px, pz) - (r - b);
    const dy = Math.abs(py) - (hy - b);
    const ox = dx > 0 ? dx : 0;
    const oy = dy > 0 ? dy : 0;
    return Math.hypot(ox, oy) + Math.min(Math.max(dx, dy), 0) - b;
  }

  function sdTorus(px, py, pz, R, r) {
    const qx = Math.hypot(px, pz) - R;
    return Math.hypot(qx, py) - r;
  }

  // Roblox WedgePart: slopes from (-0.5, -0.5, -0.5) to (0.5, 0.5, -0.5) in local space (matching index.html Wedge)
  function sdWedge(px, py, pz, hx, hy, hz) {
    // Box bounds first, then intersect with diagonal plane
    const dx = Math.abs(px) - hx;
    const dy = Math.abs(py) - hy;
    const dz = Math.abs(pz) - hz;
    const boxD = Math.hypot(dx > 0 ? dx : 0, dy > 0 ? dy : 0, dz > 0 ? dz : 0) + Math.min(Math.max(dx, dy, dz), 0);
    // In index.html, Wedge triangle in XY extruded along Z then rotatedY(-PI/2):
    // Vertices in local space: z=-hz (back, full height y in [-hy, hy]) to z=+hz (front, y=-hy)
    // Plane normal points toward (+y, +z): (0, hz, hy) normalized -> y*hz + z*hy <= 0
    const len = Math.hypot(hy, hz) || 1;
    const planeD = (py * hz + pz * hy) / len;
    return Math.max(boxD, planeD);
  }

  function prepareShape(s) {
    const type = String(s.type || s.shape || 'sphere').toLowerCase();
    const pos = Array.isArray(s.pos || s.position) ? (s.pos || s.position) : [0, 0, 0];
    const size = Array.isArray(s.size) ? s.size : null;
    const rot = Array.isArray(s.rot || s.rotation) ? (s.rot || s.rotation) : null;
    const hasRot = rot && (rot[0] !== 0 || rot[1] !== 0 || rot[2] !== 0);
    const invR = hasRot ? invRotMatrixYXZ(rot) : null;
    const op = String(s.op || 'smooth_union').toLowerCase();
    const blend = typeof s.blend === 'number' ? Math.max(0, s.blend) : (typeof s.k === 'number' ? Math.max(0, s.k) : (op.startsWith('smooth') ? 0.3 : 0));
    const col = hexToRgb(s.color);

    let r1 = typeof s.radius === 'number' ? Math.max(0.02, s.radius) : (size ? Math.max(0.02, Math.min(size[0], size[1], size[2]) * 0.5) : 1.0);
    let r2 = typeof s.radius_end === 'number' ? Math.max(0.02, s.radius_end) : (typeof s.tube === 'number' ? Math.max(0.02, s.tube) : r1);

    let from = Array.isArray(s.from) && s.from.length === 3 ? s.from.slice() : null;
    let to = Array.isArray(s.to) && s.to.length === 3 ? s.to.slice() : null;
    let hx = size ? Math.max(0.02, size[0] * 0.5) : r1;
    let hy = size ? Math.max(0.02, size[1] * 0.5) : r1;
    let hz = size ? Math.max(0.02, size[2] * 0.5) : r1;

    if (type === 'capsule' && (!from || !to)) {
      const halfH = Math.max(0.01, hy - r1);
      from = [pos[0], pos[1] - halfH, pos[2]];
      to = [pos[0], pos[1] + halfH, pos[2]];
    }
    if (type === 'torus') {
      r1 = typeof s.radius === 'number' ? Math.max(0.05, s.radius) : (size ? size[0] * 0.4 : 1.0);
      r2 = typeof s.radius_end === 'number' ? Math.max(0.02, s.radius_end) : (typeof s.tube === 'number' ? s.tube : (size ? size[1] * 0.5 : 0.3));
    }

    // Compute conservative AABB for this shape
    let minX, minY, minZ, maxX, maxY, maxZ;
    if (type === 'capsule' && from && to) {
      const mr = Math.max(r1, r2);
      minX = Math.min(from[0], to[0]) - mr;
      minY = Math.min(from[1], to[1]) - mr;
      minZ = Math.min(from[2], to[2]) - mr;
      maxX = Math.max(from[0], to[0]) + mr;
      maxY = Math.max(from[1], to[1]) + mr;
      maxZ = Math.max(from[2], to[2]) + mr;
    } else {
      let extX = hx, extY = hy, extZ = hz;
      if (type === 'sphere') { extX = extY = extZ = r1; }
      else if (type === 'torus') { extX = extZ = r1 + r2; extY = r2; }
      else if (type === 'cylinder') {
        const cr = typeof s.radius === 'number' ? s.radius : hx;
        extX = extZ = cr;
      }
      const radBound = hasRot ? Math.hypot(extX, extY, extZ) : 0;
      minX = pos[0] - (hasRot ? radBound : extX);
      minY = pos[1] - (hasRot ? radBound : extY);
      minZ = pos[2] - (hasRot ? radBound : extZ);
      maxX = pos[0] + (hasRot ? radBound : extX);
      maxY = pos[1] + (hasRot ? radBound : extY);
      maxZ = pos[2] + (hasRot ? radBound : extZ);
    }

    const round = typeof s.round === 'number' ? Math.max(0, s.round) : (type === 'rounded_box' ? Math.min(hx, hy, hz) * 0.2 : 0.04);
    const cylR = typeof s.radius === 'number' ? Math.max(0.02, s.radius) : Math.min(hx, hz);

    return {
      type, pos, invR, op, blend, col,
      r1, r2, from, to, hx, hy, hz, round, cylR,
      minX, minY, minZ, maxX, maxY, maxZ
    };
  }

  function evalShape(sh, x, y, z) {
    if (sh.type === 'capsule') {
      return sdRoundCone(x, y, z, sh.from[0], sh.from[1], sh.from[2], sh.to[0], sh.to[1], sh.to[2], sh.r1, sh.r2);
    }
    let px = x - sh.pos[0], py = y - sh.pos[1], pz = z - sh.pos[2];
    if (sh.invR) {
      const m = sh.invR;
      const nx = m[0] * px + m[1] * py + m[2] * pz;
      const ny = m[3] * px + m[4] * py + m[5] * pz;
      const nz = m[6] * px + m[7] * py + m[8] * pz;
      px = nx; py = ny; pz = nz;
    }
    switch (sh.type) {
      case 'sphere':
      case 'ball':
        return sdSphere(px, py, pz, sh.r1);
      case 'ellipsoid':
        return sdEllipsoid(px, py, pz, sh.hx, sh.hy, sh.hz);
      case 'rounded_box':
      case 'box':
      case 'block':
        return sdRoundedBox(px, py, pz, sh.hx, sh.hy, sh.hz, sh.round);
      case 'cylinder':
        return sdCylinderY(px, py, pz, sh.cylR, sh.hy, sh.round);
      case 'cylinder_x':
        return sdCylinderY(py, px, pz, Math.min(sh.hy, sh.hz), sh.hx, sh.round);
      case 'torus':
        return sdTorus(px, py, pz, sh.r1, sh.r2);
      case 'wedge':
        return sdWedge(px, py, pz, sh.hx, sh.hy, sh.hz);
      default:
        return sdSphere(px, py, pz, sh.r1);
    }
  }

  function evalField(shapes, x, y, z, outColor) {
    let d = 1e9;
    let cr = 0.76, cg = 0.75, cb = 0.74;
    for (let i = 0; i < shapes.length; i++) {
      const sh = shapes[i];
      const sd = evalShape(sh, x, y, z);
      if (i === 0) {
        d = sd;
        cr = sh.col[0]; cg = sh.col[1]; cb = sh.col[2];
        continue;
      }
      const k = sh.blend;
      if (sh.op === 'subtract') {
        if (-sd > d) {
          d = -sd;
          cr = sh.col[0]; cg = sh.col[1]; cb = sh.col[2];
        }
      } else if (sh.op === 'smooth_subtract') {
        if (k > 1e-5) {
          const h = clamp(0.5 - 0.5 * (d + sd) / k, 0.0, 1.0);
          d = mix(d, -sd, h) + k * h * (1.0 - h);
          cr = mix(cr, sh.col[0], h * 0.5);
          cg = mix(cg, sh.col[1], h * 0.5);
          cb = mix(cb, sh.col[2], h * 0.5);
        } else if (-sd > d) {
          d = -sd;
        }
      } else if (sh.op === 'intersect') {
        if (sd > d) {
          d = sd;
          cr = sh.col[0]; cg = sh.col[1]; cb = sh.col[2];
        }
      } else if (sh.op === 'smooth_intersect') {
        if (k > 1e-5) {
          const h = clamp(0.5 - 0.5 * (sd - d) / k, 0.0, 1.0);
          d = mix(sd, d, h) + k * h * (1.0 - h);
          cr = mix(sh.col[0], cr, h);
          cg = mix(sh.col[1], cg, h);
          cb = mix(sh.col[2], cb, h);
        } else if (sd > d) {
          d = sd;
        }
      } else if (sh.op === 'union' || k <= 1e-5) {
        if (sd < d) {
          d = sd;
          cr = sh.col[0]; cg = sh.col[1]; cb = sh.col[2];
        }
      } else {
        // smooth_union
        const diff = d - sd;
        const h = Math.max(k - Math.abs(diff), 0.0) / k;
        const newD = Math.min(d, sd) - h * h * k * 0.25;
        const t = clamp(0.5 + 0.5 * diff / k, 0.0, 1.0);
        cr = mix(cr, sh.col[0], t);
        cg = mix(cg, sh.col[1], t);
        cb = mix(cb, sh.col[2], t);
        d = newD;
      }
    }
    if (outColor) {
      outColor[0] = cr; outColor[1] = cg; outColor[2] = cb;
    }
    return d;
  }

  /* ==================== SURFACE NETS MESHER ==================== */
  // 12 cube edges as pairs of corner indices (corner bitmask: bit0=x, bit1=y, bit2=z)
  const CUBE_EDGES = [
    0, 1, 2, 3, 4, 5, 6, 7,
    0, 2, 1, 3, 4, 6, 5, 7,
    0, 4, 1, 5, 2, 6, 3, 7
  ];

  function buildSurfaceNets(fieldVals, nx, ny, nz, minX, minY, minZ, step, colorSampler) {
    const strideY = nx;
    const strideZ = nx * ny;
    const cellStrideY = nx - 1;
    const cellStrideZ = (nx - 1) * (ny - 1);
    const cellToVert = new Int32Array((nx - 1) * (ny - 1) * (nz - 1));
    cellToVert.fill(-1);

    const posArr = [];
    const colArr = [];
    const tmpCol = [0.76, 0.75, 0.74];
    const cornerVals = new Float32Array(8);

    // 1. Place one vertex per sign-changing cell at average of edge crossings
    for (let z = 0; z < nz - 1; z++) {
      const zOff = z * strideZ;
      for (let y = 0; y < ny - 1; y++) {
        const yzOff = zOff + y * strideY;
        for (let x = 0; x < nx - 1; x++) {
          const i0 = yzOff + x;
          const v0 = fieldVals[i0];
          const v1 = fieldVals[i0 + 1];
          const v2 = fieldVals[i0 + strideY];
          const v3 = fieldVals[i0 + strideY + 1];
          const v4 = fieldVals[i0 + strideZ];
          const v5 = fieldVals[i0 + strideZ + 1];
          const v6 = fieldVals[i0 + strideZ + strideY];
          const v7 = fieldVals[i0 + strideZ + strideY + 1];

          let mask = 0;
          if (v0 < 0) mask |= 1;
          if (v1 < 0) mask |= 2;
          if (v2 < 0) mask |= 4;
          if (v3 < 0) mask |= 8;
          if (v4 < 0) mask |= 16;
          if (v5 < 0) mask |= 32;
          if (v6 < 0) mask |= 64;
          if (v7 < 0) mask |= 128;
          if (mask === 0 || mask === 255) continue;

          cornerVals[0] = v0; cornerVals[1] = v1; cornerVals[2] = v2; cornerVals[3] = v3;
          cornerVals[4] = v4; cornerVals[5] = v5; cornerVals[6] = v6; cornerVals[7] = v7;

          let sx = 0, sy = 0, sz = 0, cnt = 0;
          for (let e = 0; e < 24; e += 2) {
            const c0 = CUBE_EDGES[e], c1 = CUBE_EDGES[e + 1];
            const d0 = cornerVals[c0], d1 = cornerVals[c1];
            if ((d0 < 0) === (d1 < 0)) continue;
            const denom = d0 - d1;
            const t = Math.abs(denom) > 1e-8 ? clamp(d0 / denom, 0, 1) : 0.5;
            const x0 = c0 & 1, y0 = (c0 >> 1) & 1, z0 = (c0 >> 2) & 1;
            const x1 = c1 & 1, y1 = (c1 >> 1) & 1, z1 = (c1 >> 2) & 1;
            sx += x0 + (x1 - x0) * t;
            sy += y0 + (y1 - y0) * t;
            sz += z0 + (z1 - z0) * t;
            cnt++;
          }
          if (cnt === 0) continue;
          const vx = minX + (x + sx / cnt) * step;
          const vy = minY + (y + sy / cnt) * step;
          const vz = minZ + (z + sz / cnt) * step;

          const vid = posArr.length / 3;
          cellToVert[z * cellStrideZ + y * cellStrideY + x] = vid;
          posArr.push(vx, vy, vz);
          if (colorSampler) {
            colorSampler(vx, vy, vz, tmpCol);
            colArr.push(tmpCol[0], tmpCol[1], tmpCol[2]);
          } else {
            colArr.push(0.76, 0.75, 0.74);
          }
        }
      }
    }

    // 2. Emit 2 triangles (1 quad) for each interior grid edge that crosses 0
    const idxArr = [];
    const emitQuad = (a, b, c, d, flip) => {
      if (a < 0 || b < 0 || c < 0 || d < 0) return;
      if (flip) {
        idxArr.push(a, c, b, a, d, c);
      } else {
        idxArr.push(a, b, c, a, c, d);
      }
    };

    for (let z = 1; z < nz - 1; z++) {
      const zOff = z * strideZ;
      for (let y = 1; y < ny - 1; y++) {
        const yzOff = zOff + y * strideY;
        for (let x = 1; x < nx - 1; x++) {
          const i0 = yzOff + x;
          const v0 = fieldVals[i0] < 0;

          // Edge along +X: (x,y,z) -> (x+1,y,z), surrounded by 4 cells in YZ
          if (x < nx - 1) {
            const vx = fieldVals[i0 + 1] < 0;
            if (v0 !== vx) {
              const c00 = cellToVert[(z - 1) * cellStrideZ + (y - 1) * cellStrideY + x];
              const c10 = cellToVert[(z - 1) * cellStrideZ + y * cellStrideY + x];
              const c11 = cellToVert[z * cellStrideZ + y * cellStrideY + x];
              const c01 = cellToVert[z * cellStrideZ + (y - 1) * cellStrideY + x];
              emitQuad(c00, c10, c11, c01, !v0);
            }
          }
          // Edge along +Y: (x,y,z) -> (x,y+1,z), surrounded by 4 cells in XZ
          if (y < ny - 1) {
            const vy = fieldVals[i0 + strideY] < 0;
            if (v0 !== vy) {
              const c00 = cellToVert[(z - 1) * cellStrideZ + y * cellStrideY + (x - 1)];
              const c01 = cellToVert[z * cellStrideZ + y * cellStrideY + (x - 1)];
              const c11 = cellToVert[z * cellStrideZ + y * cellStrideY + x];
              const c10 = cellToVert[(z - 1) * cellStrideZ + y * cellStrideY + x];
              emitQuad(c00, c01, c11, c10, !v0);
            }
          }
          // Edge along +Z: (x,y,z) -> (x,y,z+1), surrounded by 4 cells in XY
          if (z < nz - 1) {
            const vz = fieldVals[i0 + strideZ] < 0;
            if (v0 !== vz) {
              const c00 = cellToVert[z * cellStrideZ + (y - 1) * cellStrideY + (x - 1)];
              const c10 = cellToVert[z * cellStrideZ + (y - 1) * cellStrideY + x];
              const c11 = cellToVert[z * cellStrideZ + y * cellStrideY + x];
              const c01 = cellToVert[z * cellStrideZ + y * cellStrideY + (x - 1)];
              emitQuad(c00, c10, c11, c01, !v0);
            }
          }
        }
      }
    }

    const mesh = {
      positions: new Float32Array(posArr),
      colors: new Float32Array(colArr),
      indices: new Uint32Array(idxArr),
      normals: new Float32Array(posArr.length)
    };
    computeNormals(mesh);
    return mesh;
  }

  /* ==================== NORMALS & ADJACENCY ==================== */

  function computeNormals(mesh) {
    const pos = mesh.positions;
    const idx = mesh.indices;
    let nor = mesh.normals;
    if (!nor || nor.length !== pos.length) {
      nor = new Float32Array(pos.length);
      mesh.normals = nor;
    } else {
      nor.fill(0);
    }

    for (let i = 0; i < idx.length; i += 3) {
      const i0 = idx[i] * 3, i1 = idx[i + 1] * 3, i2 = idx[i + 2] * 3;
      const ax = pos[i0], ay = pos[i0 + 1], az = pos[i0 + 2];
      const e1x = pos[i1] - ax, e1y = pos[i1 + 1] - ay, e1z = pos[i1 + 2] - az;
      const e2x = pos[i2] - ax, e2y = pos[i2 + 1] - ay, e2z = pos[i2 + 2] - az;
      // Area-weighted face normal
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      nor[i0] += nx; nor[i0 + 1] += ny; nor[i0 + 2] += nz;
      nor[i1] += nx; nor[i1 + 1] += ny; nor[i1 + 2] += nz;
      nor[i2] += nx; nor[i2 + 1] += ny; nor[i2 + 2] += nz;
    }

    for (let i = 0; i < nor.length; i += 3) {
      const len = Math.hypot(nor[i], nor[i + 1], nor[i + 2]);
      if (len > 1e-8) {
        nor[i] /= len; nor[i + 1] /= len; nor[i + 2] /= len;
      } else {
        nor[i] = 0; nor[i + 1] = 1; nor[i + 2] = 0;
      }
    }
    return mesh;
  }

  function buildAdjacency(vertCount, indices) {
    // Compact neighbor list using JS arrays (fast & simple for mobile vertex counts <= 60k)
    const sets = new Array(vertCount);
    for (let i = 0; i < vertCount; i++) sets[i] = [];
    const addEdge = (a, b) => {
      const la = sets[a];
      if (la.indexOf(b) === -1) la.push(b);
    };
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i], b = indices[i + 1], c = indices[i + 2];
      addEdge(a, b); addEdge(b, a);
      addEdge(b, c); addEdge(c, b);
      addEdge(c, a); addEdge(a, c);
    }
    return sets;
  }

  /* ==================== TAUBIN / LAPLACIAN SMOOTH ==================== */

  function smoothMesh(mesh, iterations = 2, strength = 0.5) {
    const iters = clamp(Math.round(iterations || 0), 0, 20);
    if (iters === 0 || mesh.positions.length === 0) return mesh;
    const lambda = clamp(strength || 0.5, 0.05, 0.9);
    const mu = -lambda * 1.04; // Volume-preserving Taubin counter-step
    const vCount = mesh.positions.length / 3;
    const adj = buildAdjacency(vCount, mesh.indices);
    const pos = mesh.positions;
    const tmp = new Float32Array(pos.length);

    const step = (factor) => {
      for (let i = 0; i < vCount; i++) {
        const nb = adj[i];
        const i3 = i * 3;
        if (nb.length === 0) {
          tmp[i3] = pos[i3]; tmp[i3 + 1] = pos[i3 + 1]; tmp[i3 + 2] = pos[i3 + 2];
          continue;
        }
        let sx = 0, sy = 0, sz = 0;
        for (let j = 0; j < nb.length; j++) {
          const n3 = nb[j] * 3;
          sx += pos[n3]; sy += pos[n3 + 1]; sz += pos[n3 + 2];
        }
        const inv = 1 / nb.length;
        tmp[i3] = pos[i3] + factor * (sx * inv - pos[i3]);
        tmp[i3 + 1] = pos[i3 + 1] + factor * (sy * inv - pos[i3 + 1]);
        tmp[i3 + 2] = pos[i3 + 2] + factor * (sz * inv - pos[i3 + 2]);
      }
      pos.set(tmp);
    };

    for (let it = 0; it < iters; it++) {
      step(lambda);
      step(mu);
    }
    computeNormals(mesh);
    return mesh;
  }

  /* ==================== QEM MESH DECIMATION ==================== */
  // Fast Quadric Error Metric edge collapse (Garland & Heckbert) with binary min-heap

  function decimateMesh(mesh, targetTris = 8000) {
    const curTris = mesh.indices.length / 3;
    const goal = Math.max(4, Math.floor(targetTris || 8000));
    if (curTris <= goal) return mesh;

    const vCount = mesh.positions.length / 3;
    const pos = new Float32Array(mesh.positions);
    const col = new Float32Array(mesh.colors);
    const tris = new Int32Array(mesh.indices);
    const tCount = curTris;

    const tAlive = new Uint8Array(tCount);
    tAlive.fill(1);
    const vAlive = new Uint8Array(vCount);
    vAlive.fill(1);
    const vRemap = new Int32Array(vCount);
    for (let i = 0; i < vCount; i++) vRemap[i] = i;

    // 10-float symmetric quadric per vertex: [a,b,c,d, e,f,g, h,i, j]
    // Q = [a b c d; b e f g; c f h i; d g i j]
    const Q = new Float64Array(vCount * 10);
    const vTris = new Array(vCount);
    for (let i = 0; i < vCount; i++) vTris[i] = [];

    for (let t = 0; t < tCount; t++) {
      const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
      vTris[a].push(t); vTris[b].push(t); vTris[c].push(t);
      const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
      const e1x = pos[b * 3] - ax, e1y = pos[b * 3 + 1] - ay, e1z = pos[b * 3 + 2] - az;
      const e2x = pos[c * 3] - ax, e2y = pos[c * 3 + 1] - ay, e2z = pos[c * 3 + 2] - az;
      let nx = e1y * e2z - e1z * e2y;
      let ny = e1z * e2x - e1x * e2z;
      let nz = e1x * e2y - e1y * e2x;
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-10) continue;
      nx /= len; ny /= len; nz /= len;
      const d = -(nx * ax + ny * ay + nz * az);
      const q0 = nx * nx, q1 = nx * ny, q2 = nx * nz, q3 = nx * d;
      const q4 = ny * ny, q5 = ny * nz, q6 = ny * d;
      const q7 = nz * nz, q8 = nz * d, q9 = d * d;
      const verts = [a, b, c];
      for (let k = 0; k < 3; k++) {
        const o = verts[k] * 10;
        Q[o] += q0; Q[o + 1] += q1; Q[o + 2] += q2; Q[o + 3] += q3;
        Q[o + 4] += q4; Q[o + 5] += q5; Q[o + 6] += q6;
        Q[o + 7] += q7; Q[o + 8] += q8; Q[o + 9] += q9;
      }
    }

    const qErr = (q, x, y, z) =>
      q[0] * x * x + 2 * q[1] * x * y + 2 * q[2] * x * z + 2 * q[3] * x +
      q[4] * y * y + 2 * q[5] * y * z + 2 * q[6] * y +
      q[7] * z * z + 2 * q[8] * z + q[9];

    const sumQ = new Float64Array(10);
    function evalEdge(u, v) {
      const ou = u * 10, ov = v * 10;
      for (let k = 0; k < 10; k++) sumQ[k] = Q[ou + k] + Q[ov + k];
      const ux = pos[u * 3], uy = pos[u * 3 + 1], uz = pos[u * 3 + 2];
      const vx = pos[v * 3], vy = pos[v * 3 + 1], vz = pos[v * 3 + 2];
      const mx = (ux + vx) * 0.5, my = (uy + vy) * 0.5, mz = (uz + vz) * 0.5;

      // Try solving 3x3 linear system for optimal vertex, else pick best of u, v, mid
      const a00 = sumQ[0], a01 = sumQ[1], a02 = sumQ[2];
      const a11 = sumQ[4], a12 = sumQ[5], a22 = sumQ[7];
      const det = a00 * (a11 * a22 - a12 * a12) - a01 * (a01 * a22 - a12 * a02) + a02 * (a01 * a12 - a11 * a02);
      let bx = mx, by = my, bz = mz, bestCost = qErr(sumQ, mx, my, mz);
      const cu = qErr(sumQ, ux, uy, uz);
      if (cu < bestCost) { bestCost = cu; bx = ux; by = uy; bz = uz; }
      const cv = qErr(sumQ, vx, vy, vz);
      if (cv < bestCost) { bestCost = cv; bx = vx; by = vy; bz = vz; }

      if (Math.abs(det) > 1e-8) {
        const b0 = -sumQ[3], b1 = -sumQ[6], b2 = -sumQ[8];
        const ox = (b0 * (a11 * a22 - a12 * a12) - a01 * (b1 * a22 - a12 * b2) + a02 * (b1 * a12 - a11 * b2)) / det;
        const oy = (a00 * (b1 * a22 - a12 * b2) - b0 * (a01 * a22 - a12 * a02) + a02 * (a01 * b2 - b1 * a02)) / det;
        const oz = (a00 * (a11 * b2 - b1 * a12) - a01 * (a01 * b2 - b1 * a02) + b0 * (a01 * a12 - a11 * a02)) / det;
        // Guard against wild extrapolation
        const edgeLen = Math.hypot(ux - vx, uy - vy, uz - vz) + 1e-5;
        if (Math.hypot(ox - mx, oy - my, oz - mz) < edgeLen * 1.5) {
          const co = qErr(sumQ, ox, oy, oz);
          if (co < bestCost) { bestCost = co; bx = ox; by = oy; bz = oz; }
        }
      }
      return { cost: Math.max(0, bestCost), x: bx, y: by, z: bz };
    }

    // Min-heap of edge collapses
    const heap = [];
    const heapPush = (item) => {
      heap.push(item);
      let i = heap.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p].cost <= heap[i].cost) break;
        const tmp = heap[p]; heap[p] = heap[i]; heap[i] = tmp;
        i = p;
      }
    };
    const heapPop = () => {
      const top = heap[0];
      const last = heap.pop();
      if (heap.length > 0) {
        heap[0] = last;
        let i = 0, n = heap.length;
        while (true) {
          let l = i * 2 + 1, r = l + 1, s = i;
          if (l < n && heap[l].cost < heap[s].cost) s = l;
          if (r < n && heap[r].cost < heap[s].cost) s = r;
          if (s === i) break;
          const tmp = heap[s]; heap[s] = heap[i]; heap[i] = tmp;
          i = s;
        }
      }
      return top;
    };

    const edgeSet = new Set();
    const pushEdge = (a, b) => {
      if (a === b) return;
      const u = a < b ? a : b, v = a < b ? b : a;
      const key = u * vCount + v;
      if (edgeSet.has(key)) return;
      edgeSet.add(key);
      const ev = evalEdge(u, v);
      heapPush({ u, v, cost: ev.cost, x: ev.x, y: ev.y, z: ev.z, ver: 0 });
    };

    for (let t = 0; t < tCount; t++) {
      const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
      pushEdge(a, b); pushEdge(b, c); pushEdge(c, a);
    }

    const vVer = new Int32Array(vCount);
    const findRoot = (v) => {
      while (vRemap[v] !== v) { vRemap[v] = vRemap[vRemap[v]]; v = vRemap[v]; }
      return v;
    };

    let aliveTris = tCount;
    const maxOps = tCount * 3;
    let ops = 0;

    while (aliveTris > goal && heap.length > 0 && ops < maxOps) {
      ops++;
      const e = heapPop();
      const u = findRoot(e.u), v = findRoot(e.v);
      if (u === v || !vAlive[u] || !vAlive[v]) continue;
      if (e.ver !== vVer[u] + vVer[v]) {
        // Stale entry: re-evaluate and push back
        const ev = evalEdge(u, v);
        heapPush({ u, v, cost: ev.cost, x: ev.x, y: ev.y, z: ev.z, ver: vVer[u] + vVer[v] });
        continue;
      }

      // Check normal flip on incident triangles of u and v
      let flipped = false;
      const checkFlip = (vert) => {
        const list = vTris[vert];
        for (let k = 0; k < list.length; k++) {
          const t = list[k];
          if (!tAlive[t]) continue;
          const a = findRoot(tris[t * 3]), b = findRoot(tris[t * 3 + 1]), c = findRoot(tris[t * 3 + 2]);
          if ((a === u || b === u || c === u) && (a === v || b === v || c === v)) continue; // will be deleted
          const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
          const bx = pos[b * 3], by = pos[b * 3 + 1], bz = pos[b * 3 + 2];
          const cx = pos[c * 3], cy = pos[c * 3 + 1], cz = pos[c * 3 + 2];
          const onx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
          const ony = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
          const onz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
          const nax = a === vert ? e.x : ax, nay = a === vert ? e.y : ay, naz = a === vert ? e.z : az;
          const nbx = b === vert ? e.x : bx, nby = b === vert ? e.y : by, nbz = b === vert ? e.z : bz;
          const ncx = c === vert ? e.x : cx, ncy = c === vert ? e.y : cy, ncz = c === vert ? e.z : cz;
          const nnx = (nby - nay) * (ncz - naz) - (nbz - naz) * (ncy - nay);
          const nny = (nbz - naz) * (ncx - nax) - (nbx - nax) * (ncz - naz);
          const nnz = (nbx - nax) * (ncy - nay) - (nby - nay) * (ncx - nax);
          if (onx * nnx + ony * nny + onz * nnz <= 0) return true;
        }
        return false;
      };
      if (checkFlip(u) || checkFlip(v)) flipped = true;
      if (flipped) continue;

      // Perform collapse: v -> u
      vAlive[v] = 0;
      vRemap[v] = u;
      pos[u * 3] = e.x; pos[u * 3 + 1] = e.y; pos[u * 3 + 2] = e.z;
      col[u * 3] = (col[u * 3] + col[v * 3]) * 0.5;
      col[u * 3 + 1] = (col[u * 3 + 1] + col[v * 3 + 1]) * 0.5;
      col[u * 3 + 2] = (col[u * 3 + 2] + col[v * 3 + 2]) * 0.5;
      const ou = u * 10, ov = v * 10;
      for (let k = 0; k < 10; k++) Q[ou + k] += Q[ov + k];
      vVer[u]++;

      // Merge triangle lists and remove degenerate triangles
      const merged = [];
      const seenT = new Set();
      const neighbors = new Set();
      const collect = (list) => {
        for (let k = 0; k < list.length; k++) {
          const t = list[k];
          if (!tAlive[t] || seenT.has(t)) continue;
          seenT.add(t);
          const a = findRoot(tris[t * 3]), b = findRoot(tris[t * 3 + 1]), c = findRoot(tris[t * 3 + 2]);
          if (a === b || b === c || c === a) {
            tAlive[t] = 0;
            aliveTris--;
          } else {
            tris[t * 3] = a; tris[t * 3 + 1] = b; tris[t * 3 + 2] = c;
            merged.push(t);
            if (a !== u) neighbors.add(a);
            if (b !== u) neighbors.add(b);
            if (c !== u) neighbors.add(c);
          }
        }
      };
      collect(vTris[u]);
      collect(vTris[v]);
      vTris[u] = merged;
      vTris[v] = [];

      neighbors.forEach(nb => {
        if (!vAlive[nb]) return;
        const ev = evalEdge(u, nb);
        heapPush({ u, v: nb, cost: ev.cost, x: ev.x, y: ev.y, z: ev.z, ver: vVer[u] + vVer[nb] });
      });
    }

    // Compact surviving vertices & triangles
    const newId = new Int32Array(vCount);
    newId.fill(-1);
    const outPos = [];
    const outCol = [];
    const outIdx = [];

    for (let t = 0; t < tCount; t++) {
      if (!tAlive[t]) continue;
      const a = findRoot(tris[t * 3]), b = findRoot(tris[t * 3 + 1]), c = findRoot(tris[t * 3 + 2]);
      if (a === b || b === c || c === a) continue;
      const verts = [a, b, c];
      for (let k = 0; k < 3; k++) {
        const vv = verts[k];
        if (newId[vv] === -1) {
          newId[vv] = outPos.length / 3;
          outPos.push(pos[vv * 3], pos[vv * 3 + 1], pos[vv * 3 + 2]);
          outCol.push(col[vv * 3], col[vv * 3 + 1], col[vv * 3 + 2]);
        }
        outIdx.push(newId[vv]);
      }
    }

    const res = {
      positions: new Float32Array(outPos),
      colors: new Float32Array(outCol),
      indices: new Uint32Array(outIdx),
      normals: new Float32Array(outPos.length)
    };
    computeNormals(res);
    return res;
  }

  /* ==================== HIGH-LEVEL SDF & REMESH BUILDERS ==================== */

  function buildFromSDF(params) {
    const rawShapes = (params && params.shapes) || [];
    if (!rawShapes.length) throw new Error('shapes tidak boleh kosong');
    const shapes = rawShapes.map(prepareShape);

    // Compute overall AABB from union/positive shapes
    let minX = 1e9, minY = 1e9, minZ = 1e9, maxX = -1e9, maxY = -1e9, maxZ = -1e9;
    let maxBlend = 0.25;
    for (let i = 0; i < shapes.length; i++) {
      const sh = shapes[i];
      if (sh.blend > maxBlend) maxBlend = sh.blend;
      if (sh.op === 'subtract' || sh.op === 'smooth_subtract') continue;
      if (sh.minX < minX) minX = sh.minX;
      if (sh.minY < minY) minY = sh.minY;
      if (sh.minZ < minZ) minZ = sh.minZ;
      if (sh.maxX > maxX) maxX = sh.maxX;
      if (sh.maxY > maxY) maxY = sh.maxY;
      if (sh.maxZ > maxZ) maxZ = sh.maxZ;
    }
    if (minX > maxX) throw new Error('Tidak ada shape positif untuk dibentuk');

    const pad = Math.max(0.4, maxBlend * 0.65);
    minX -= pad; minY -= pad; minZ -= pad;
    maxX += pad; maxY += pad; maxZ += pad;

    const sx = Math.max(0.2, maxX - minX);
    const sy = Math.max(0.2, maxY - minY);
    const sz = Math.max(0.2, maxZ - minZ);
    const maxDim = Math.max(sx, sy, sz);

    // Mobile-safe resolution cap (16..84)
    let res = clamp(Math.round((params && params.resolution) || 44), 16, 84);
    let step = maxDim / res;
    let nx = Math.max(8, Math.ceil(sx / step) + 2);
    let ny = Math.max(8, Math.ceil(sy / step) + 2);
    let nz = Math.max(8, Math.ceil(sz / step) + 2);

    // Cap total grid cells to 420,000 for mobile RAM/speed safety
    const total = nx * ny * nz;
    if (total > 420000) {
      const scale = Math.cbrt(420000 / total);
      nx = Math.max(8, Math.floor(nx * scale));
      ny = Math.max(8, Math.floor(ny * scale));
      nz = Math.max(8, Math.floor(nz * scale));
      step = Math.max(sx / (nx - 2), sy / (ny - 2), sz / (nz - 2));
    }

    const field = new Float32Array(nx * ny * nz);
    const strideY = nx;
    const strideZ = nx * ny;
    for (let z = 0; z < nz; z++) {
      const wz = minZ + z * step;
      const zOff = z * strideZ;
      for (let y = 0; y < ny; y++) {
        const wy = minY + y * step;
        const yzOff = zOff + y * strideY;
        for (let x = 0; x < nx; x++) {
          field[yzOff + x] = evalField(shapes, minX + x * step, wy, wz, null);
        }
      }
    }

    const colorSampler = (x, y, z, out) => evalField(shapes, x, y, z, out);
    let mesh = buildSurfaceNets(field, nx, ny, nz, minX, minY, minZ, step, colorSampler);

    const smoothIters = params && params.smooth_iterations != null ? params.smooth_iterations : 2;
    if (smoothIters > 0) smoothMesh(mesh, smoothIters, 0.48);

    const targetTris = params && params.target_tris != null ? params.target_tris : 0;
    if (targetTris > 0 && mesh.indices.length / 3 > targetTris) {
      mesh = decimateMesh(mesh, targetTris);
    }
    return mesh;
  }

  function partsToSDFShapes(parts, blend = 0.18) {
    return parts.map((p, idx) => {
      let type = 'rounded_box';
      if (p.shape === 'Ball') type = 'sphere';
      else if (p.shape === 'Cylinder') type = 'cylinder_x';
      else if (p.shape === 'Wedge') type = 'wedge';
      return {
        type,
        pos: p.pos.slice(),
        size: p.size.slice(),
        rot: p.rot.slice(),
        radius: p.shape === 'Ball' ? p.size[0] * 0.5 : undefined,
        round: Math.min(p.size[0], p.size[1], p.size[2]) * 0.08,
        op: idx === 0 ? 'union' : (blend > 0 ? 'smooth_union' : 'union'),
        blend: idx === 0 ? 0 : blend,
        color: p.color || '#a3a2a5'
      };
    });
  }

  // Voxel Remesh an existing triangle mesh using spatial-hashed signed distance
  function remeshTriangleMesh(mesh, resolution = 40, smoothIterations = 2, targetTris = 0) {
    const pos = mesh.positions, idx = mesh.indices, col = mesh.colors, nor = mesh.normals;
    const tCount = idx.length / 3;
    if (tCount === 0) throw new Error('Mesh kosong');

    let minX = 1e9, minY = 1e9, minZ = 1e9, maxX = -1e9, maxY = -1e9, maxZ = -1e9;
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i], y = pos[i + 1], z = pos[i + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    const maxDim = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 0.2);
    const res = clamp(Math.round(resolution || 40), 16, 64);
    let step = maxDim / res;
    const pad = step * 2.5;
    minX -= pad; minY -= pad; minZ -= pad;
    maxX += pad; maxY += pad; maxZ += pad;

    let nx = Math.ceil((maxX - minX) / step) + 1;
    let ny = Math.ceil((maxY - minY) / step) + 1;
    let nz = Math.ceil((maxZ - minZ) / step) + 1;
    const total = nx * ny * nz;
    if (total > 260000) {
      const sc = Math.cbrt(260000 / total);
      nx = Math.max(8, Math.floor(nx * sc));
      ny = Math.max(8, Math.floor(ny * sc));
      nz = Math.max(8, Math.floor(nz * sc));
      step = Math.max((maxX - minX) / (nx - 1), (maxY - minY) / (ny - 1), (maxZ - minZ) / (nz - 1));
    }

    // Build narrow-band unsigned distance + flood-fill sign from outside
    const field = new Float32Array(nx * ny * nz);
    field.fill(1e6);
    const closestV = new Int32Array(nx * ny * nz);
    closestV.fill(-1);
    const strideY = nx, strideZ = nx * ny;

    // Precompute face normals & centroids, rasterize narrow band around each triangle
    const band = step * 2.2;
    const bandCells = Math.ceil(band / step);

    function ptSegDistSq(px, py, pz, ax, ay, az, bx, by, bz) {
      const abx = bx - ax, aby = by - ay, abz = bz - az;
      const apx = px - ax, apy = py - ay, apz = pz - az;
      const l2 = abx * abx + aby * aby + abz * abz;
      const t = l2 > 1e-10 ? clamp((apx * abx + apy * aby + apz * abz) / l2, 0, 1) : 0;
      const dx = apx - abx * t, dy = apy - aby * t, dz = apz - abz * t;
      return dx * dx + dy * dy + dz * dz;
    }

    function ptTriDistSq(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz) {
      const abx = bx - ax, aby = by - ay, abz = bz - az;
      const acx = cx - ax, acy = cy - ay, acz = cz - az;
      const apx = px - ax, apy = py - ay, apz = pz - az;
      const d1 = abx * apx + aby * apy + abz * apz;
      const d2 = acx * apx + acy * apy + acz * apz;
      if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;

      const bpx = px - bx, bpy = py - by, bpz = pz - bz;
      const d3 = abx * bpx + aby * bpy + abz * bpz;
      const d4 = acx * bpx + acy * bpy + acz * bpz;
      if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;

      const vc = d1 * d4 - d3 * d2;
      if (vc <= 0 && d1 >= 0 && d3 <= 0) {
        const v = d1 / (d1 - d3);
        const dx = apx - abx * v, dy = apy - aby * v, dz = apz - abz * v;
        return dx * dx + dy * dy + dz * dz;
      }

      const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
      const d5 = abx * cpx + aby * cpy + abz * cpz;
      const d6 = acx * cpx + acy * cpy + acz * cpz;
      if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;

      const vb = d5 * d2 - d1 * d6;
      if (vb <= 0 && d2 >= 0 && d6 <= 0) {
        const w = d2 / (d2 - d6);
        const dx = apx - acx * w, dy = apy - acy * w, dz = apz - acz * w;
        return dx * dx + dy * dy + dz * dz;
      }

      const va = d3 * d6 - d5 * d4;
      if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
        const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
        const dx = px - (bx + (cx - bx) * w);
        const dy = py - (by + (cy - by) * w);
        const dz = pz - (bz + (cz - bz) * w);
        return dx * dx + dy * dy + dz * dz;
      }

      const denom = 1 / (va + vb + vc);
      const v = vb * denom, w = vc * denom;
      const dx = apx - abx * v - acx * w;
      const dy = apy - aby * v - acy * w;
      const dz = apz - abz * v - acz * w;
      return dx * dx + dy * dy + dz * dz;
    }

    // Track signed narrow band using pseudo-normal at triangle/vertex
    const signHint = new Int8Array(nx * ny * nz); // 0=unknown, 1=outside, -1=inside
    for (let t = 0; t < tCount; t++) {
      const ia = idx[t * 3], ib = idx[t * 3 + 1], ic = idx[t * 3 + 2];
      const ax = pos[ia * 3], ay = pos[ia * 3 + 1], az = pos[ia * 3 + 2];
      const bx = pos[ib * 3], by = pos[ib * 3 + 1], bz = pos[ib * 3 + 2];
      const cx = pos[ic * 3], cy = pos[ic * 3 + 1], cz = pos[ic * 3 + 2];
      const fnx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
      const fny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      const fnz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      const mx = (ax + bx + cx) / 3, my = (ay + by + cy) / 3, mz = (az + bz + cz) / 3;

      const x0 = clamp(Math.floor((Math.min(ax, bx, cx) - minX) / step) - bandCells, 0, nx - 1);
      const x1 = clamp(Math.ceil((Math.max(ax, bx, cx) - minX) / step) + bandCells, 0, nx - 1);
      const y0 = clamp(Math.floor((Math.min(ay, by, cy) - minY) / step) - bandCells, 0, ny - 1);
      const y1 = clamp(Math.ceil((Math.max(ay, by, cy) - minY) / step) + bandCells, 0, ny - 1);
      const z0 = clamp(Math.floor((Math.min(az, bz, cz) - minZ) / step) - bandCells, 0, nz - 1);
      const z1 = clamp(Math.ceil((Math.max(az, bz, cz) - minZ) / step) + bandCells, 0, nz - 1);

      for (let z = z0; z <= z1; z++) {
        const wz = minZ + z * step;
        const zOff = z * strideZ;
        for (let y = y0; y <= y1; y++) {
          const wy = minY + y * step;
          const yzOff = zOff + y * strideY;
          for (let x = x0; x <= x1; x++) {
            const wx = minX + x * step;
            const d2 = ptTriDistSq(wx, wy, wz, ax, ay, az, bx, by, bz, cx, cy, cz);
            const cell = yzOff + x;
            if (d2 < field[cell] * field[cell]) {
              const d = Math.sqrt(d2);
              field[cell] = d;
              closestV[cell] = ia;
              const dot = (wx - mx) * fnx + (wy - my) * fny + (wz - mz) * fnz;
              signHint[cell] = dot >= 0 ? 1 : -1;
            }
          }
        }
      }
    }

    // Flood-fill outside from (0,0,0) through cells with field > step*0.6
    const visited = new Uint8Array(nx * ny * nz);
    const queue = new Int32Array(nx * ny * nz);
    let qh = 0, qt = 0;
    queue[qt++] = 0;
    visited[0] = 1;
    const dirs = [1, -1, strideY, -strideY, strideZ, -strideZ];
    while (qh < qt) {
      const c = queue[qh++];
      const z = Math.floor(c / strideZ);
      const rem = c - z * strideZ;
      const y = Math.floor(rem / strideY);
      const x = rem - y * strideY;
      for (let d = 0; d < 6; d++) {
        if (d === 0 && x === nx - 1) continue;
        if (d === 1 && x === 0) continue;
        if (d === 2 && y === ny - 1) continue;
        if (d === 3 && y === 0) continue;
        if (d === 4 && z === nz - 1) continue;
        if (d === 5 && z === 0) continue;
        const nb = c + dirs[d];
        if (visited[nb]) continue;
        if (field[nb] < step * 0.55 && signHint[nb] < 0) continue;
        if (field[nb] < step * 0.35) continue;
        visited[nb] = 1;
        queue[qt++] = nb;
      }
    }

    // Apply signs: narrow-band uses signHint, deep interior uses !visited
    for (let i = 0; i < field.length; i++) {
      if (field[i] > 1e5) {
        field[i] = visited[i] ? step * 4 : -step * 4;
      } else if (signHint[i] < 0 || (!visited[i] && field[i] > step * 0.5)) {
        field[i] = -field[i];
      }
    }

    const colorSampler = (wx, wy, wz, out) => {
      const gx = clamp(Math.round((wx - minX) / step), 0, nx - 1);
      const gy = clamp(Math.round((wy - minY) / step), 0, ny - 1);
      const gz = clamp(Math.round((wz - minZ) / step), 0, nz - 1);
      const vi = closestV[gz * strideZ + gy * strideY + gx];
      if (vi >= 0 && col && col.length > vi * 3 + 2) {
        out[0] = col[vi * 3]; out[1] = col[vi * 3 + 1]; out[2] = col[vi * 3 + 2];
      } else {
        out[0] = 0.76; out[1] = 0.75; out[2] = 0.74;
      }
    };

    let outMesh = buildSurfaceNets(field, nx, ny, nz, minX, minY, minZ, step, colorSampler);
    if (smoothIterations > 0) smoothMesh(outMesh, smoothIterations, 0.45);
    if (targetTris > 0 && outMesh.indices.length / 3 > targetTris) {
      outMesh = decimateMesh(outMesh, targetTris);
    }
    return outMesh;
  }

  /* ==================== SCULPT BRUSHES ==================== */

  function falloff(dist, radius) {
    const t = dist / radius;
    if (t >= 1) return 0;
    const u = 1 - t * t;
    return u * u;
  }

  function parseSymmetry(sym) {
    const out = { x: false, y: false, z: false };
    if (!sym) return out;
    if (typeof sym === 'string') {
      const s = sym.toLowerCase();
      if (s.includes('x')) out.x = true;
      if (s.includes('y')) out.y = true;
      if (s.includes('z')) out.z = true;
    } else if (Array.isArray(sym)) {
      sym.forEach(k => {
        const s = String(k).toLowerCase();
        if (s === 'x') out.x = true;
        if (s === 'y') out.y = true;
        if (s === 'z') out.z = true;
      });
    } else if (typeof sym === 'object') {
      out.x = !!sym.x; out.y = !!sym.y; out.z = !!sym.z;
    }
    return out;
  }

  function getSymmetryMirrors(symObj) {
    const xs = symObj.x ? [1, -1] : [1];
    const ys = symObj.y ? [1, -1] : [1];
    const zs = symObj.z ? [1, -1] : [1];
    const mirrors = [];
    for (const sx of xs) for (const sy of ys) for (const sz of zs) mirrors.push([sx, sy, sz]);
    return mirrors;
  }

  function applyBrushDab(mesh, opts, adjCache) {
    const pos = mesh.positions, nor = mesh.normals, col = mesh.colors;
    const vCount = pos.length / 3;
    const brush = String(opts.brush || 'clay').toLowerCase();
    const radius = Math.max(0.05, opts.radius || 0.8);
    const r2 = radius * radius;
    const strength = clamp(opts.strength != null ? opts.strength : 0.4, 0.01, 2.0);
    const sign = opts.subtract ? -1 : 1;
    const cx = opts.center[0], cy = opts.center[1], cz = opts.center[2];
    const delta = opts.delta || [0, 0, 0];
    const paintRgb = brush === 'paint' ? hexToRgb(opts.color || '#e07a5f') : null;

    // Collect affected vertices inside sphere
    const affected = [];
    let avgNx = 0, avgNy = 0, avgNz = 0;
    let avgPx = 0, avgPy = 0, avgPz = 0, wSum = 0;

    for (let i = 0; i < vCount; i++) {
      const i3 = i * 3;
      const dx = pos[i3] - cx, dy = pos[i3 + 1] - cy, dz = pos[i3 + 2] - cz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= r2) continue;
      const d = Math.sqrt(d2);
      const w = falloff(d, radius);
      affected.push(i, w);
      avgNx += nor[i3] * w; avgNy += nor[i3 + 1] * w; avgNz += nor[i3 + 2] * w;
      avgPx += pos[i3] * w; avgPy += pos[i3 + 1] * w; avgPz += pos[i3 + 2] * w;
      wSum += w;
    }
    if (affected.length === 0) return false;

    const nLen = Math.hypot(avgNx, avgNy, avgNz) || 1;
    avgNx /= nLen; avgNy /= nLen; avgNz /= nLen;
    avgPx /= wSum; avgPy /= wSum; avgPz /= wSum;

    if (brush === 'smooth') {
      const adj = adjCache || buildAdjacency(vCount, mesh.indices);
      const next = new Float32Array(affected.length / 2 * 3);
      for (let k = 0; k < affected.length; k += 2) {
        const i = affected[k], w = affected[k + 1];
        const nb = adj[i];
        const i3 = i * 3;
        if (!nb || nb.length === 0) {
          next[(k / 2) * 3] = pos[i3]; next[(k / 2) * 3 + 1] = pos[i3 + 1]; next[(k / 2) * 3 + 2] = pos[i3 + 2];
          continue;
        }
        let sx = 0, sy = 0, sz = 0;
        for (let j = 0; j < nb.length; j++) {
          const n3 = nb[j] * 3;
          sx += pos[n3]; sy += pos[n3 + 1]; sz += pos[n3 + 2];
        }
        const inv = 1 / nb.length;
        const f = clamp(w * strength * 0.65, 0, 0.9);
        const o3 = (k / 2) * 3;
        next[o3] = pos[i3] + (sx * inv - pos[i3]) * f;
        next[o3 + 1] = pos[i3 + 1] + (sy * inv - pos[i3 + 1]) * f;
        next[o3 + 2] = pos[i3 + 2] + (sz * inv - pos[i3 + 2]) * f;
      }
      for (let k = 0; k < affected.length; k += 2) {
        const i3 = affected[k] * 3, o3 = (k / 2) * 3;
        pos[i3] = next[o3]; pos[i3 + 1] = next[o3 + 1]; pos[i3 + 2] = next[o3 + 2];
      }
    } else if (brush === 'clay' || brush === 'draw') {
      const disp = radius * 0.16 * strength * sign;
      for (let k = 0; k < affected.length; k += 2) {
        const i3 = affected[k] * 3, w = affected[k + 1];
        pos[i3] += avgNx * disp * w;
        pos[i3 + 1] += avgNy * disp * w;
        pos[i3 + 2] += avgNz * disp * w;
      }
    } else if (brush === 'inflate' || brush === 'deflate') {
      const dir = brush === 'deflate' ? -sign : sign;
      const disp = radius * 0.15 * strength * dir;
      for (let k = 0; k < affected.length; k += 2) {
        const i3 = affected[k] * 3, w = affected[k + 1];
        pos[i3] += nor[i3] * disp * w;
        pos[i3 + 1] += nor[i3 + 1] * disp * w;
        pos[i3 + 2] += nor[i3 + 2] * disp * w;
      }
    } else if (brush === 'grab' || brush === 'move') {
      const f = clamp(strength, 0.1, 1.5);
      for (let k = 0; k < affected.length; k += 2) {
        const i3 = affected[k] * 3, w = affected[k + 1] * f;
        pos[i3] += delta[0] * w;
        pos[i3 + 1] += delta[1] * w;
        pos[i3 + 2] += delta[2] * w;
      }
    } else if (brush === 'crease' || brush === 'pinch') {
      const push = radius * 0.14 * strength * (-sign);
      const pinch = clamp(strength * 0.22, 0.02, 0.5);
      for (let k = 0; k < affected.length; k += 2) {
        const i3 = affected[k] * 3, w = affected[k + 1];
        pos[i3] += (cx - pos[i3]) * pinch * w + avgNx * push * w;
        pos[i3 + 1] += (cy - pos[i3 + 1]) * pinch * w + avgNy * push * w;
        pos[i3 + 2] += (cz - pos[i3 + 2]) * pinch * w + avgNz * push * w;
      }
    } else if (brush === 'flatten') {
      const f = clamp(strength * 0.55, 0.05, 0.95);
      for (let k = 0; k < affected.length; k += 2) {
        const i3 = affected[k] * 3, w = affected[k + 1] * f;
        const distPlane = (pos[i3] - avgPx) * avgNx + (pos[i3 + 1] - avgPy) * avgNy + (pos[i3 + 2] - avgPz) * avgNz;
        pos[i3] -= avgNx * distPlane * w;
        pos[i3 + 1] -= avgNy * distPlane * w;
        pos[i3 + 2] -= avgNz * distPlane * w;
      }
    } else if (brush === 'paint') {
      const f = clamp(strength * 0.7, 0.05, 1.0);
      for (let k = 0; k < affected.length; k += 2) {
        const i3 = affected[k] * 3, w = affected[k + 1] * f;
        col[i3] = mix(col[i3], paintRgb[0], w);
        col[i3 + 1] = mix(col[i3 + 1], paintRgb[1], w);
        col[i3 + 2] = mix(col[i3 + 2], paintRgb[2], w);
      }
    }
    return true;
  }

  function applySculptStroke(mesh, params) {
    const pts = (params && params.points) || [];
    if (!pts.length) throw new Error('points tidak boleh kosong');
    const brush = String(params.brush || 'clay').toLowerCase();
    const radius = Math.max(0.05, params.radius || 0.8);
    const strength = params.strength != null ? params.strength : 0.45;
    const subtract = !!params.subtract;
    const sym = parseSymmetry(params.symmetry);
    const mirrors = getSymmetryMirrors(sym);
    const adj = brush === 'smooth' ? buildAdjacency(mesh.positions.length / 3, mesh.indices) : null;

    if (brush === 'grab' || brush === 'move') {
      if (pts.length < 2) throw new Error('Grab butuh minimal 2 titik [asal, tujuan]');
      const start = pts[0], end = pts[pts.length - 1];
      const delta = [end[0] - start[0], end[1] - start[1], end[2] - start[2]];
      for (const m of mirrors) {
        applyBrushDab(mesh, {
          brush, radius, strength, subtract,
          center: [start[0] * m[0], start[1] * m[1], start[2] * m[2]],
          delta: [delta[0] * m[0], delta[1] * m[1], delta[2] * m[2]]
        }, adj);
      }
    } else {
      // Interpolate along stroke polyline so dabs are smooth and continuous
      const stepDist = Math.max(0.05, radius * 0.35);
      const dabs = [pts[0]];
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        const dist = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
        const steps = Math.max(1, Math.ceil(dist / stepDist));
        for (let s = 1; s <= steps; s++) {
          const t = s / steps;
          dabs.push([mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)]);
        }
      }
      for (let i = 0; i < dabs.length; i++) {
        const p = dabs[i];
        for (const m of mirrors) {
          applyBrushDab(mesh, {
            brush, radius, strength, subtract, color: params.color,
            center: [p[0] * m[0], p[1] * m[1], p[2] * m[2]]
          }, adj);
        }
      }
    }
    if (brush !== 'paint') computeNormals(mesh);
    return mesh;
  }

  function paintMesh(mesh, params) {
    const col = mesh.colors, pos = mesh.positions;
    const rgb = hexToRgb((params && params.color) || '#e07a5f');
    const strength = clamp(params && params.strength != null ? params.strength : 1.0, 0.01, 1.0);
    const center = params && Array.isArray(params.center) && params.center.length === 3 ? params.center : null;
    const radius = params && typeof params.radius === 'number' ? Math.max(0.05, params.radius) : null;
    const vCount = pos.length / 3;

    if (!center || !radius) {
      for (let i = 0; i < vCount; i++) {
        const i3 = i * 3;
        col[i3] = mix(col[i3], rgb[0], strength);
        col[i3 + 1] = mix(col[i3 + 1], rgb[1], strength);
        col[i3 + 2] = mix(col[i3 + 2], rgb[2], strength);
      }
      return vCount;
    }

    const r2 = radius * radius;
    const mirrors = getSymmetryMirrors(parseSymmetry(params && params.symmetry));
    let count = 0;
    for (const m of mirrors) {
      const cx = center[0] * m[0], cy = center[1] * m[1], cz = center[2] * m[2];
      for (let i = 0; i < vCount; i++) {
        const i3 = i * 3;
        const dx = pos[i3] - cx, dy = pos[i3 + 1] - cy, dz = pos[i3 + 2] - cz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= r2) continue;
        const w = falloff(Math.sqrt(d2), radius) * strength;
        col[i3] = mix(col[i3], rgb[0], w);
        col[i3 + 1] = mix(col[i3 + 1], rgb[1], w);
        col[i3 + 2] = mix(col[i3 + 2], rgb[2], w);
        count++;
      }
    }
    return count;
  }

  /* ==================== MESH INFO & EXPORTERS (OBJ / GLB) ==================== */

  function getMeshInfo(mesh) {
    if (!mesh || !mesh.positions || mesh.positions.length === 0) {
      return { hasMesh: false, vertices: 0, triangles: 0, bounds: null, robloxReady: true };
    }
    const pos = mesh.positions;
    const vCount = pos.length / 3;
    const tCount = mesh.indices.length / 3;
    let minX = 1e9, minY = 1e9, minZ = 1e9, maxX = -1e9, maxY = -1e9, maxZ = -1e9;
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i], y = pos[i + 1], z = pos[i + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    const r3 = n => +n.toFixed(3);
    return {
      hasMesh: true,
      vertices: vCount,
      triangles: tCount,
      robloxReady: tCount <= 10000,
      bounds: {
        min: [r3(minX), r3(minY), r3(minZ)],
        max: [r3(maxX), r3(maxY), r3(maxZ)],
        center: [r3((minX + maxX) * 0.5), r3((minY + maxY) * 0.5), r3((minZ + maxZ) * 0.5)],
        size: [r3(maxX - minX), r3(maxY - minY), r3(maxZ - minZ)]
      }
    };
  }

  function exportOBJ(mesh, name = 'SculptMesh') {
    if (!mesh || !mesh.positions || mesh.positions.length === 0) throw new Error('Belum ada sculpt mesh');
    const pos = mesh.positions, nor = mesh.normals, col = mesh.colors, idx = mesh.indices;
    const lines = [`# RBX Blender Mobile Sculpt OBJ`, `o ${name}`];
    const vCount = pos.length / 3;
    for (let i = 0; i < vCount; i++) {
      const i3 = i * 3;
      lines.push(`v ${pos[i3].toFixed(4)} ${pos[i3 + 1].toFixed(4)} ${pos[i3 + 2].toFixed(4)} ${col[i3].toFixed(3)} ${col[i3 + 1].toFixed(3)} ${col[i3 + 2].toFixed(3)}`);
    }
    for (let i = 0; i < vCount; i++) {
      const i3 = i * 3;
      lines.push(`vn ${nor[i3].toFixed(4)} ${nor[i3 + 1].toFixed(4)} ${nor[i3 + 2].toFixed(4)}`);
    }
    lines.push('s 1');
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i] + 1, b = idx[i + 1] + 1, c = idx[i + 2] + 1;
      lines.push(`f ${a}//${a} ${b}//${b} ${c}//${c}`);
    }
    return lines.join('\n');
  }

  function exportGLB(mesh, name = 'SculptMesh') {
    if (!mesh || !mesh.positions || mesh.positions.length === 0) throw new Error('Belum ada sculpt mesh');
    const pos = mesh.positions, nor = mesh.normals, col = mesh.colors, idx = mesh.indices;
    const vCount = pos.length / 3;
    const iCount = idx.length;
    const useU16 = vCount <= 65535;
    const indexTyped = useU16 ? new Uint16Array(idx) : new Uint32Array(idx);

    let minX = 1e9, minY = 1e9, minZ = 1e9, maxX = -1e9, maxY = -1e9, maxZ = -1e9;
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i], y = pos[i + 1], z = pos[i + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }

    const align4 = n => (n + 3) & ~3;
    const posBytes = pos.byteLength;
    const norBytes = nor.byteLength;
    const colBytes = col.byteLength;
    const idxBytes = indexTyped.byteLength;

    const posOff = 0;
    const norOff = align4(posOff + posBytes);
    const colOff = align4(norOff + norBytes);
    const idxOff = align4(colOff + colBytes);
    const binLen = align4(idxOff + idxBytes);

    const gltf = {
      asset: { version: '2.0', generator: 'RBX Blender Mobile Sculpt' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0, name }],
      materials: [{
        name: 'SculptMaterial',
        pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0.05, roughnessFactor: 0.65 }
      }],
      meshes: [{
        name,
        primitives: [{
          attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2 },
          indices: 3,
          material: 0
        }]
      }],
      buffers: [{ byteLength: binLen }],
      bufferViews: [
        { buffer: 0, byteOffset: posOff, byteLength: posBytes, target: 34962 },
        { buffer: 0, byteOffset: norOff, byteLength: norBytes, target: 34962 },
        { buffer: 0, byteOffset: colOff, byteLength: colBytes, target: 34962 },
        { buffer: 0, byteOffset: idxOff, byteLength: idxBytes, target: 34963 }
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: vCount, type: 'VEC3', min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
        { bufferView: 1, componentType: 5126, count: vCount, type: 'VEC3' },
        { bufferView: 2, componentType: 5126, count: vCount, type: 'VEC3' },
        { bufferView: 3, componentType: useU16 ? 5123 : 5125, count: iCount, type: 'SCALAR' }
      ]
    };

    const jsonStr = JSON.stringify(gltf);
    const jsonBuf = new TextEncoder().encode(jsonStr);
    const jsonPadded = align4(jsonBuf.length);
    const totalLen = 12 + 8 + jsonPadded + 8 + binLen;

    const out = new Uint8Array(totalLen);
    const dv = new DataView(out.buffer);
    // GLB header
    dv.setUint32(0, 0x46546C67, true); // 'glTF'
    dv.setUint32(4, 2, true);          // version 2
    dv.setUint32(8, totalLen, true);
    // JSON chunk
    dv.setUint32(12, jsonPadded, true);
    dv.setUint32(16, 0x4E4F534A, true); // 'JSON'
    out.set(jsonBuf, 20);
    for (let i = jsonBuf.length; i < jsonPadded; i++) out[20 + i] = 0x20;
    // BIN chunk
    const binHeader = 20 + jsonPadded;
    dv.setUint32(binHeader, binLen, true);
    dv.setUint32(binHeader + 4, 0x004E4942, true); // 'BIN\0'
    const binStart = binHeader + 8;
    out.set(new Uint8Array(pos.buffer, pos.byteOffset, posBytes), binStart + posOff);
    out.set(new Uint8Array(nor.buffer, nor.byteOffset, norBytes), binStart + norOff);
    out.set(new Uint8Array(col.buffer, col.byteOffset, colBytes), binStart + colOff);
    out.set(new Uint8Array(indexTyped.buffer, indexTyped.byteOffset, idxBytes), binStart + idxOff);

    return out;
  }

  function bytesToBase64(bytes) {
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function transformMesh(mesh, opts) {
    if (!mesh || !mesh.positions || !mesh.positions.length) throw new Error('Belum ada sculpt mesh aktif');
    opts = opts || {};
    const tr = Array.isArray(opts.translate) && opts.translate.length === 3 ? opts.translate.map(Number) : [0, 0, 0];
    const sc = Array.isArray(opts.scale) && opts.scale.length === 3 ? opts.scale.map(Number) : (typeof opts.scale === 'number' ? [opts.scale, opts.scale, opts.scale] : [1, 1, 1]);
    const rot = Array.isArray(opts.rotate) && opts.rotate.length === 3 ? opts.rotate.map(Number) : [0, 0, 0];
    const mirror = opts.mirror ? String(opts.mirror).toLowerCase() : '';
    const mx = mirror.includes('x') ? -1 : 1;
    const my = mirror.includes('y') ? -1 : 1;
    const mz = mirror.includes('z') ? -1 : 1;
    const flipWinding = (mx * my * mz * Math.sign(sc[0] || 1) * Math.sign(sc[1] || 1) * Math.sign(sc[2] || 1)) < 0;

    // Forward YXZ rotation matrix (transpose of invRotMatrixYXZ)
    const inv = invRotMatrixYXZ(rot);
    const r00 = inv[0], r01 = inv[3], r02 = inv[6];
    const r10 = inv[1], r11 = inv[4], r12 = inv[7];
    const r20 = inv[2], r21 = inv[5], r22 = inv[8];

    const pos = mesh.positions;
    for (let i = 0; i < pos.length; i += 3) {
      let x = pos[i] * sc[0] * mx;
      let y = pos[i + 1] * sc[1] * my;
      let z = pos[i + 2] * sc[2] * mz;
      const rx = r00 * x + r01 * y + r02 * z;
      const ry = r10 * x + r11 * y + r12 * z;
      const rz = r20 * x + r21 * y + r22 * z;
      pos[i] = rx + tr[0];
      pos[i + 1] = ry + tr[1];
      pos[i + 2] = rz + tr[2];
    }
    if (flipWinding) {
      const idx = mesh.indices;
      for (let i = 0; i < idx.length; i += 3) {
        const tmp = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = tmp;
      }
    }
    computeNormals(mesh);
    return mesh;
  }

  const api = {
    transformMesh,
    buildFromSDF,
    partsToSDFShapes,
    remeshTriangleMesh,
    smoothMesh,
    decimateMesh,
    computeNormals,
    buildAdjacency,
    applyBrushDab,
    applySculptStroke,
    paintMesh,
    getMeshInfo,
    exportOBJ,
    exportGLB,
    bytesToBase64,
    hexToRgb,
    parseSymmetry,
    getSymmetryMirrors
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.SculptEngine = api;
  }
})(typeof self !== 'undefined' ? self : this);
