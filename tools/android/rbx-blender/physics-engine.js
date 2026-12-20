// RBX Blender Mobile — Lightweight Verlet Cloth & Soft-Body Physics Engine (60 FPS Mobile)
(function(){
  function hexToRgb01(hex) {
    const h = String(hex || '#e09f7d').replace('#', '');
    const n = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h, 16) || 0xe09f7d;
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  function recomputeNormals(pos, indices, normals) {
    normals.fill(0);
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
      const abx = pos[b] - pos[a], aby = pos[b + 1] - pos[a + 1], abz = pos[b + 2] - pos[a + 2];
      const acx = pos[c] - pos[a], acy = pos[c + 1] - pos[a + 1], acz = pos[c + 2] - pos[a + 2];
      const nx = aby * acz - abz * acy;
      const ny = abz * acx - abx * acz;
      const nz = abx * acy - aby * acx;
      normals[a] += nx; normals[a + 1] += ny; normals[a + 2] += nz;
      normals[b] += nx; normals[b + 1] += ny; normals[b + 2] += nz;
      normals[c] += nx; normals[c + 1] += ny; normals[c + 2] += nz;
    }
    for (let i = 0; i < normals.length; i += 3) {
      const l = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
      normals[i] /= l; normals[i + 1] /= l; normals[i + 2] /= l;
    }
  }

  function createClothPlane(opts) {
    const o = opts || {};
    const w = o.width || 4.0, h = o.height || 4.0;
    const sx = Math.max(6, Math.min(30, o.segX || 18));
    const sy = Math.max(6, Math.min(30, o.segY || 18));
    const yTop = o.y != null ? o.y : 4.2;
    const horizontal = !!o.horizontal;
    const rgb = hexToRgb01(o.color || '#60a5fa');

    const vc = (sx + 1) * (sy + 1);
    const positions = new Float32Array(vc * 3);
    const normals = new Float32Array(vc * 3);
    const colors = new Float32Array(vc * 3);
    const indices = new Uint32Array(sx * sy * 6);

    let vi = 0;
    for (let iy = 0; iy <= sy; iy++) {
      const v = iy / sy;
      for (let ix = 0; ix <= sx; ix++) {
        const u = ix / sx;
        const x = (u - 0.5) * w;
        const y = horizontal ? yTop : (yTop - v * h);
        const z = horizontal ? (v - 0.5) * h : 0;
        positions[vi * 3] = x;
        positions[vi * 3 + 1] = y;
        positions[vi * 3 + 2] = z;
        colors[vi * 3] = rgb[0];
        colors[vi * 3 + 1] = rgb[1];
        colors[vi * 3 + 2] = rgb[2];
        vi++;
      }
    }

    let ii = 0;
    const stride = sx + 1;
    for (let iy = 0; iy < sy; iy++) {
      for (let ix = 0; ix < sx; ix++) {
        const a = iy * stride + ix;
        const b = a + 1;
        const c = a + stride;
        const d = c + 1;
        indices[ii++] = a; indices[ii++] = c; indices[ii++] = b;
        indices[ii++] = b; indices[ii++] = c; indices[ii++] = d;
      }
    }
    recomputeNormals(positions, indices, normals);
    return { positions, normals, colors, indices };
  }

  function initClothFromMesh(meshData, opts) {
    if (!meshData || !meshData.positions || !meshData.positions.length) return null;
    const o = opts || {};
    const pinMode = o.pinMode || 'top';
    const pos = meshData.positions;
    const indices = meshData.indices;
    const vc = pos.length / 3;

    // Weld coincident vertices for tear-free cloth simulation
    const vToNode = new Int32Array(vc);
    const map = new Map();
    const nodePos = [];
    for (let i = 0; i < vc; i++) {
      const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
      const key = Math.round(x * 1000) + ',' + Math.round(y * 1000) + ',' + Math.round(z * 1000);
      let ni = map.get(key);
      if (ni === undefined) {
        ni = nodePos.length / 3;
        map.set(key, ni);
        nodePos.push(x, y, z);
      }
      vToNode[i] = ni;
    }

    const nc = nodePos.length / 3;
    const curr = new Float32Array(nodePos);
    const prev = new Float32Array(nodePos);
    const orig = new Float32Array(nodePos);
    const origVertPos = new Float32Array(pos);
    const origVertNorm = new Float32Array(meshData.normals);
    const pinned = new Uint8Array(nc);

    // Compute bounds
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < nc; i++) {
      const x = curr[i * 3], y = curr[i * 3 + 1], z = curr[i * 3 + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    const spanY = Math.max(0.05, maxY - minY);
    const spanX = Math.max(0.05, maxX - minX);
    const cx = (minX + maxX) * 0.5, cz = (minZ + maxZ) * 0.5;

    for (let i = 0; i < nc; i++) {
      const x = curr[i * 3], y = curr[i * 3 + 1], z = curr[i * 3 + 2];
      if (pinMode === 'top') {
        if (y >= maxY - spanY * 0.06) pinned[i] = 1;
      } else if (pinMode === 'corners') {
        if (y >= maxY - spanY * 0.08 && (x <= minX + spanX * 0.14 || x >= maxX - spanX * 0.14)) pinned[i] = 1;
      } else if (pinMode === 'center') {
        if (y >= maxY - spanY * 0.15 && Math.hypot(x - cx, z - cz) <= spanX * 0.18) pinned[i] = 1;
      }
    }

    // Collect unique structural edges + triangle-opposite bending edges
    const edgeSet = new Set();
    const edgesA = [], edgesB = [], edgesRest = [];
    const addEdge = (a, b) => {
      if (a === b) return;
      const lo = a < b ? a : b, hi = a < b ? b : a;
      const k = lo * 1000003 + hi;
      if (edgeSet.has(k)) return;
      edgeSet.add(k);
      const d = Math.hypot(curr[a * 3] - curr[b * 3], curr[a * 3 + 1] - curr[b * 3 + 1], curr[a * 3 + 2] - curr[b * 3 + 2]);
      if (d > 1e-5) {
        edgesA.push(a); edgesB.push(b); edgesRest.push(d);
      }
    };

    // Map edge -> opposite vertex for bending constraints (gives smooth cloth folds!)
    const adjOpp = new Map();
    for (let i = 0; i < indices.length; i += 3) {
      const a = vToNode[indices[i]], b = vToNode[indices[i + 1]], c = vToNode[indices[i + 2]];
      addEdge(a, b); addEdge(b, c); addEdge(c, a);
      const pairs = [[a, b, c], [b, c, a], [c, a, b]];
      for (const [u, v, opp] of pairs) {
        const lo = u < v ? u : v, hi = u < v ? v : u;
        const k = lo * 1000003 + hi;
        const prevOpp = adjOpp.get(k);
        if (prevOpp === undefined) adjOpp.set(k, opp);
        else addEdge(prevOpp, opp);
      }
    }

    return {
      nc,
      vc,
      vToNode,
      curr,
      prev,
      orig,
      origVertPos,
      origVertNorm,
      pinned,
      pinMode,
      edgeA: new Uint32Array(edgesA),
      edgeB: new Uint32Array(edgesB),
      edgeRest: new Float32Array(edgesRest),
      time: 0
    };
  }

  function step(sim, meshData, dt, params, parts) {
    if (!sim || !meshData) return;
    const p = params || {};
    const subDt = Math.min(0.025, Math.max(0.004, dt || 0.016));
    const dt2 = subDt * subDt;
    const grav = p.gravity != null ? p.gravity : 9.8;
    const wind = p.wind != null ? p.wind : 2.5;
    const stiff = Math.max(0.1, Math.min(1.0, p.stiffness != null ? p.stiffness : 0.72));
    const damp = Math.max(0.88, Math.min(0.996, p.damping != null ? p.damping : 0.982));
    const floorY = p.floorY != null ? p.floorY : 0.03;

    sim.time += subDt;
    const t = sim.time;
    const curr = sim.curr, prev = sim.prev, pinned = sim.pinned, nc = sim.nc;

    // 1. Verlet integration + organic wind turbulence
    for (let i = 0; i < nc; i++) {
      if (pinned[i]) continue;
      const i3 = i * 3;
      const x = curr[i3], y = curr[i3 + 1], z = curr[i3 + 2];
      const vx = (x - prev[i3]) * damp;
      const vy = (y - prev[i3 + 1]) * damp;
      const vz = (z - prev[i3 + 2]) * damp;
      prev[i3] = x; prev[i3 + 1] = y; prev[i3 + 2] = z;

      const wave = Math.sin(t * 3.1 + x * 0.85 + y * 0.65) * 0.55 + Math.cos(t * 1.9 + z * 0.7) * 0.45;
      const wx = wind * 0.35 * wave;
      const wz = wind * (0.75 + 0.5 * wave);
      const wy = -grav;

      curr[i3] = x + vx + wx * dt2;
      curr[i3 + 1] = y + vy + wy * dt2;
      curr[i3 + 2] = z + vz + wz * dt2;
    }

    // 2. Distance constraint relaxation
    const iters = nc > 2500 ? 2 : 4;
    const eA = sim.edgeA, eB = sim.edgeB, eR = sim.edgeRest, ec = eA.length;
    for (let it = 0; it < iters; it++) {
      for (let e = 0; e < ec; e++) {
        const a = eA[e], b = eB[e];
        const pa = pinned[a], pb = pinned[b];
        if (pa && pb) continue;
        const a3 = a * 3, b3 = b * 3;
        const dx = curr[b3] - curr[a3];
        const dy = curr[b3 + 1] - curr[a3 + 1];
        const dz = curr[b3 + 2] - curr[a3 + 2];
        const dist = Math.hypot(dx, dy, dz) || 1e-6;
        const diff = ((dist - eR[e]) / dist) * stiff;
        if (!pa && !pb) {
          const h = diff * 0.5;
          curr[a3] += dx * h; curr[a3 + 1] += dy * h; curr[a3 + 2] += dz * h;
          curr[b3] -= dx * h; curr[b3 + 1] -= dy * h; curr[b3 + 2] -= dz * h;
        } else if (!pa) {
          curr[a3] += dx * diff; curr[a3 + 1] += dy * diff; curr[a3 + 2] += dz * diff;
        } else {
          curr[b3] -= dx * diff; curr[b3 + 1] -= dy * diff; curr[b3 + 2] -= dz * diff;
        }
      }
    }

    // 3. Floor & Part colliders
    const pad = 0.08;
    const plist = Array.isArray(parts) ? parts : [];
    for (let i = 0; i < nc; i++) {
      if (pinned[i]) continue;
      const i3 = i * 3;
      if (curr[i3 + 1] < floorY) {
        curr[i3 + 1] = floorY;
        prev[i3] = prev[i3] * 0.85 + curr[i3] * 0.15;
        prev[i3 + 2] = prev[i3 + 2] * 0.85 + curr[i3 + 2] * 0.15;
      }
      for (let k = 0; k < plist.length; k++) {
        const pt = plist[k];
        if (pt.shape === 'Ball') {
          const r = (Math.max(pt.size[0], pt.size[1], pt.size[2]) * 0.5) + pad;
          const dx = curr[i3] - pt.pos[0], dy = curr[i3 + 1] - pt.pos[1], dz = curr[i3 + 2] - pt.pos[2];
          const d = Math.hypot(dx, dy, dz);
          if (d < r && d > 1e-5) {
            const s = r / d;
            curr[i3] = pt.pos[0] + dx * s;
            curr[i3 + 1] = pt.pos[1] + dy * s;
            curr[i3 + 2] = pt.pos[2] + dz * s;
          }
        } else {
          const hx = pt.size[0] * 0.5 + pad, hy = pt.size[1] * 0.5 + pad, hz = pt.size[2] * 0.5 + pad;
          const dx = curr[i3] - pt.pos[0], dy = curr[i3 + 1] - pt.pos[1], dz = curr[i3 + 2] - pt.pos[2];
          if (Math.abs(dx) < hx && Math.abs(dy) < hy && Math.abs(dz) < hz) {
            const ox = hx - Math.abs(dx), oy = hy - Math.abs(dy), oz = hz - Math.abs(dz);
            if (oy <= ox && oy <= oz) curr[i3 + 1] = pt.pos[1] + (dy >= 0 ? hy : -hy);
            else if (ox <= oz) curr[i3] = pt.pos[0] + (dx >= 0 ? hx : -hx);
            else curr[i3 + 2] = pt.pos[2] + (dz >= 0 ? hz : -hz);
          }
        }
      }
    }

    // 4. Write back to meshData & recompute smooth normals
    const vToNode = sim.vToNode, outPos = meshData.positions;
    for (let i = 0; i < sim.vc; i++) {
      const n3 = vToNode[i] * 3, v3 = i * 3;
      outPos[v3] = curr[n3]; outPos[v3 + 1] = curr[n3 + 1]; outPos[v3 + 2] = curr[n3 + 2];
    }
    recomputeNormals(outPos, meshData.indices, meshData.normals);
  }

  function reset(sim, meshData) {
    if (!sim || !meshData) return;
    sim.curr.set(sim.orig);
    sim.prev.set(sim.orig);
    sim.time = 0;
    meshData.positions.set(sim.origVertPos);
    meshData.normals.set(sim.origVertNorm);
  }

  window.PhysicsEngine = { createClothPlane, initClothFromMesh, step, reset };
})();
