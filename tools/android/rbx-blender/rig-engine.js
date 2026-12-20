// Rigging, Auto-Skinning, LBS Animation, Roblox Scale Calibration & Rigged glTF 2.0 (.glb) Engine
// Pure JS + TypedArrays. Works in Browser and Node.js.
(function (root) {
  'use strict';

  const ROBLOX_STUD_TO_METER = 0.28;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  /* ==================== MATH HELPERS (Column-Major 4x4 & Quaternions) ==================== */

  function mat4Identity() {
    const m = new Float32Array(16);
    m[0] = 1; m[5] = 1; m[10] = 1; m[15] = 1;
    return m;
  }

  function mat4Mul(a, b, out) {
    const o = out || new Float32Array(16);
    const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
    const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
    const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
    const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];
    for (let c = 0; c < 4; c++) {
      const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
      o[c * 4]     = a00 * b0 + a10 * b1 + a20 * b2 + a30 * b3;
      o[c * 4 + 1] = a01 * b0 + a11 * b1 + a21 * b2 + a31 * b3;
      o[c * 4 + 2] = a02 * b0 + a12 * b1 + a22 * b2 + a32 * b3;
      o[c * 4 + 3] = a03 * b0 + a13 * b1 + a23 * b2 + a33 * b3;
    }
    return o;
  }

  function mat4FromTRS(tx, ty, tz, qx, qy, qz, qw, out) {
    const o = out || new Float32Array(16);
    const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
    const xx = qx * x2, xy = qx * y2, xz = qx * z2;
    const yy = qy * y2, yz = qy * z2, zz = qz * z2;
    const wx = qw * x2, wy = qw * y2, wz = qw * z2;
    o[0] = 1 - (yy + zz); o[1] = xy + wz;       o[2] = xz - wy;       o[3] = 0;
    o[4] = xy - wz;       o[5] = 1 - (xx + zz); o[6] = yz + wx;       o[7] = 0;
    o[8] = xz + wy;       o[9] = yz - wx;       o[10] = 1 - (xx + yy); o[11] = 0;
    o[12] = tx;           o[13] = ty;           o[14] = tz;           o[15] = 1;
    return o;
  }

  // Exact inverse of rigid transform (rotation + translation)
  function mat4InvertRigid(m, out) {
    const o = out || new Float32Array(16);
    const r00 = m[0], r01 = m[4], r02 = m[8];
    const r10 = m[1], r11 = m[5], r12 = m[9];
    const r20 = m[2], r21 = m[6], r22 = m[10];
    const tx = m[12], ty = m[13], tz = m[14];
    o[0] = r00; o[1] = r01; o[2] = r02; o[3] = 0;
    o[4] = r10; o[5] = r11; o[6] = r12; o[7] = 0;
    o[8] = r20; o[9] = r21; o[10] = r22; o[11] = 0;
    o[12] = -(r00 * tx + r10 * ty + r20 * tz);
    o[13] = -(r01 * tx + r11 * ty + r21 * tz);
    o[14] = -(r02 * tx + r12 * ty + r22 * tz);
    o[15] = 1;
    return o;
  }

  // Euler degrees [rx, ry, rz] (YXZ order, matching Three.js / Roblox) -> Quaternion [x, y, z, w]
  function eulerDegToQuat(rotDeg) {
    const rx = ((rotDeg && rotDeg[0]) || 0) * Math.PI / 360;
    const ry = ((rotDeg && rotDeg[1]) || 0) * Math.PI / 360;
    const rz = ((rotDeg && rotDeg[2]) || 0) * Math.PI / 360;
    const c1 = Math.cos(rx), s1 = Math.sin(rx);
    const c2 = Math.cos(ry), s2 = Math.sin(ry);
    const c3 = Math.cos(rz), s3 = Math.sin(rz);
    // YXZ order
    const x = s1 * c2 * c3 + c1 * s2 * s3;
    const y = c1 * s2 * c3 - s1 * c2 * s3;
    const z = c1 * c2 * s3 - s1 * s2 * c3;
    const w = c1 * c2 * c3 + s1 * s2 * s3;
    const len = Math.hypot(x, y, z, w) || 1;
    return [x / len, y / len, z / len, w / len];
  }

  function quatSlerp(a, b, t) {
    let bx = b[0], by = b[1], bz = b[2], bw = b[3];
    let dot = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
    if (dot < 0) { dot = -dot; bx = -bx; by = -by; bz = -bz; bw = -bw; }
    if (dot > 0.9995) {
      const rx = a[0] + t * (bx - a[0]);
      const ry = a[1] + t * (by - a[1]);
      const rz = a[2] + t * (bz - a[2]);
      const rw = a[3] + t * (bw - a[3]);
      const l = Math.hypot(rx, ry, rz, rw) || 1;
      return [rx / l, ry / l, rz / l, rw / l];
    }
    const theta0 = Math.acos(clamp(dot, -1, 1));
    const sin0 = Math.sin(theta0);
    const s0 = Math.sin((1 - t) * theta0) / sin0;
    const s1 = Math.sin(t * theta0) / sin0;
    return [a[0] * s0 + bx * s1, a[1] * s0 + by * s1, a[2] * s0 + bz * s1, a[3] * s0 + bw * s1];
  }

  /* ==================== RIG PRESETS ==================== */

  function getPresetBones(preset) {
    const p = String(preset || 'r15').toLowerCase();
    if (p === 'hand_right' || p === 'hand_left') {
      const sx = p === 'hand_left' ? -1 : 1;
      return [
        { name: 'Wrist', parent: null, head: [0, 0, 0], tail: [0, 0.35, 0] },
        { name: 'Palm', parent: 'Wrist', head: [0, 0.35, 0], tail: [0, 0.72, 0] },
        // Thumb (3 phalanges)
        { name: 'Thumb_1', parent: 'Palm', head: [-0.26 * sx, 0.38, 0.05], tail: [-0.46 * sx, 0.52, 0.12] },
        { name: 'Thumb_2', parent: 'Thumb_1', head: [-0.46 * sx, 0.52, 0.12], tail: [-0.62 * sx, 0.68, 0.16] },
        { name: 'Thumb_3', parent: 'Thumb_2', head: [-0.62 * sx, 0.68, 0.16], tail: [-0.74 * sx, 0.80, 0.18] },
        // Index
        { name: 'Index_1', parent: 'Palm', head: [-0.22 * sx, 0.70, 0], tail: [-0.24 * sx, 0.95, 0] },
        { name: 'Index_2', parent: 'Index_1', head: [-0.24 * sx, 0.95, 0], tail: [-0.25 * sx, 1.15, 0] },
        { name: 'Index_3', parent: 'Index_2', head: [-0.25 * sx, 1.15, 0], tail: [-0.26 * sx, 1.30, 0] },
        // Middle
        { name: 'Middle_1', parent: 'Palm', head: [-0.07 * sx, 0.72, 0], tail: [-0.07 * sx, 1.00, 0] },
        { name: 'Middle_2', parent: 'Middle_1', head: [-0.07 * sx, 1.00, 0], tail: [-0.07 * sx, 1.22, 0] },
        { name: 'Middle_3', parent: 'Middle_2', head: [-0.07 * sx, 1.22, 0], tail: [-0.07 * sx, 1.38, 0] },
        // Ring
        { name: 'Ring_1', parent: 'Palm', head: [0.09 * sx, 0.70, 0], tail: [0.10 * sx, 0.95, 0] },
        { name: 'Ring_2', parent: 'Ring_1', head: [0.10 * sx, 0.95, 0], tail: [0.11 * sx, 1.14, 0] },
        { name: 'Ring_3', parent: 'Ring_2', head: [0.11 * sx, 1.14, 0], tail: [0.12 * sx, 1.28, 0] },
        // Pinky
        { name: 'Pinky_1', parent: 'Palm', head: [0.24 * sx, 0.64, 0], tail: [0.26 * sx, 0.84, 0] },
        { name: 'Pinky_2', parent: 'Pinky_1', head: [0.26 * sx, 0.84, 0], tail: [0.28 * sx, 0.98, 0] },
        { name: 'Pinky_3', parent: 'Pinky_2', head: [0.28 * sx, 0.98, 0], tail: [0.29 * sx, 1.10, 0] }
      ];
    }
    // Default: Roblox R15 Humanoid (exact 5.2 studs total height, Y=0 at feet)
    return [
      { name: 'HumanoidRootPart', parent: null, head: [0, 2.2, 0], tail: [0, 2.6, 0] },
      { name: 'LowerTorso', parent: 'HumanoidRootPart', head: [0, 2.2, 0], tail: [0, 2.8, 0] },
      { name: 'UpperTorso', parent: 'LowerTorso', head: [0, 2.8, 0], tail: [0, 4.0, 0] },
      { name: 'Head', parent: 'UpperTorso', head: [0, 4.0, 0], tail: [0, 5.2, 0] },
      // Left Arm
      { name: 'LeftUpperArm', parent: 'UpperTorso', head: [-1.25, 3.85, 0], tail: [-1.25, 3.05, 0] },
      { name: 'LeftLowerArm', parent: 'LeftUpperArm', head: [-1.25, 3.05, 0], tail: [-1.25, 2.35, 0] },
      { name: 'LeftHand', parent: 'LeftLowerArm', head: [-1.25, 2.35, 0], tail: [-1.25, 2.0, 0] },
      // Right Arm
      { name: 'RightUpperArm', parent: 'UpperTorso', head: [1.25, 3.85, 0], tail: [1.25, 3.05, 0] },
      { name: 'RightLowerArm', parent: 'RightUpperArm', head: [1.25, 3.05, 0], tail: [1.25, 2.35, 0] },
      { name: 'RightHand', parent: 'RightLowerArm', head: [1.25, 2.35, 0], tail: [1.25, 2.0, 0] },
      // Left Leg
      { name: 'LeftUpperLeg', parent: 'LowerTorso', head: [-0.45, 2.2, 0], tail: [-0.45, 1.2, 0] },
      { name: 'LeftLowerLeg', parent: 'LeftUpperLeg', head: [-0.45, 1.2, 0], tail: [-0.45, 0.3, 0] },
      { name: 'LeftFoot', parent: 'LeftLowerLeg', head: [-0.45, 0.3, 0], tail: [-0.45, 0.0, -0.35] },
      // Right Leg
      { name: 'RightUpperLeg', parent: 'LowerTorso', head: [0.45, 2.2, 0], tail: [0.45, 1.2, 0] },
      { name: 'RightLowerLeg', parent: 'RightUpperLeg', head: [0.45, 1.2, 0], tail: [0.45, 0.3, 0] },
      { name: 'RightFoot', parent: 'RightLowerLeg', head: [0.45, 0.3, 0], tail: [0.45, 0.0, -0.35] }
    ];
  }

  /* ==================== RIG CREATION & TOPOLOGICAL ORDERING ==================== */

  function createRig(rawBones) {
    if (!Array.isArray(rawBones) || !rawBones.length) throw new Error('Daftar bones tidak boleh kosong');
    const byName = new Map();
    const cleaned = rawBones.map((b, idx) => {
      const name = String(b.name || ('Bone_' + idx)).trim().slice(0, 48);
      const head = Array.isArray(b.head) && b.head.length === 3 ? b.head.map(Number) : [0, idx * 0.5, 0];
      const tail = Array.isArray(b.tail) && b.tail.length === 3 ? b.tail.map(Number) : [head[0], head[1] + 0.5, head[2]];
      const item = {
        name,
        parent: b.parent ? String(b.parent) : null,
        head,
        tail,
        rot: [0, 0, 0],
        pos: [0, 0, 0]
      };
      byName.set(name, item);
      return item;
    });

    // Topological sort so parents always precede children
    const ordered = [];
    const visited = new Set();
    function visit(b, stack) {
      if (visited.has(b.name)) return;
      if (stack.has(b.name)) { b.parent = null; return; }
      stack.add(b.name);
      if (b.parent && byName.has(b.parent)) visit(byName.get(b.parent), stack);
      else b.parent = null;
      stack.delete(b.name);
      visited.add(b.name);
      ordered.push(b);
    }
    cleaned.forEach(b => visit(b, new Set()));

    const nameToIdx = new Map();
    ordered.forEach((b, i) => { b.index = i; nameToIdx.set(b.name, i); });
    ordered.forEach(b => {
      b.parentIndex = b.parent != null && nameToIdx.has(b.parent) ? nameToIdx.get(b.parent) : -1;
      if (b.parentIndex >= 0) {
        const p = ordered[b.parentIndex];
        b.localRest = [b.head[0] - p.head[0], b.head[1] - p.head[1], b.head[2] - p.head[2]];
      } else {
        b.localRest = b.head.slice();
      }
    });

    const rig = { bones: ordered, nameToIdx };
    recomputeBindMatrices(rig);
    return rig;
  }

  function recomputeBindMatrices(rig) {
    const bones = rig.bones;
    for (let i = 0; i < bones.length; i++) {
      const b = bones[i];
      if (b.parentIndex >= 0) {
        const p = bones[b.parentIndex];
        b.localRest = [b.head[0] - p.head[0], b.head[1] - p.head[1], b.head[2] - p.head[2]];
      } else {
        b.localRest = b.head.slice();
      }
      b.restWorld = mat4FromTRS(b.head[0], b.head[1], b.head[2], 0, 0, 0, 1);
      b.invBind = mat4InvertRigid(b.restWorld);
      b.posedWorld = new Float32Array(b.restWorld);
      b.skinMat = mat4Identity();
    }
    updateRigPoseMatrices(rig);
  }

  function updateRigPoseMatrices(rig) {
    if (!rig || !rig.bones) return;
    const bones = rig.bones;
    const localM = new Float32Array(16);
    for (let i = 0; i < bones.length; i++) {
      const b = bones[i];
      const q = eulerDegToQuat(b.rot);
      const tx = b.localRest[0] + (b.pos ? b.pos[0] : 0);
      const ty = b.localRest[1] + (b.pos ? b.pos[1] : 0);
      const tz = b.localRest[2] + (b.pos ? b.pos[2] : 0);
      mat4FromTRS(tx, ty, tz, q[0], q[1], q[2], q[3], localM);
      if (b.parentIndex >= 0) {
        mat4Mul(bones[b.parentIndex].posedWorld, localM, b.posedWorld);
      } else {
        b.posedWorld.set(localM);
      }
      mat4Mul(b.posedWorld, b.invBind, b.skinMat);
    }
  }

  function setBonePoses(rig, poses, reset) {
    if (!rig || !rig.bones) throw new Error('Belum ada rig aktif');
    if (reset) {
      rig.bones.forEach(b => { b.rot = [0, 0, 0]; b.pos = [0, 0, 0]; });
    }
    if (Array.isArray(poses)) {
      for (const p of poses) {
        const idx = typeof p.bone === 'number' ? p.bone : rig.nameToIdx.get(p.bone);
        if (idx == null || !rig.bones[idx]) continue;
        const b = rig.bones[idx];
        if (Array.isArray(p.rot) && p.rot.length === 3) b.rot = p.rot.map(Number);
        if (Array.isArray(p.pos) && p.pos.length === 3) b.pos = p.pos.map(Number);
      }
    }
    updateRigPoseMatrices(rig);
    return rig;
  }

  /* ==================== AUTO-SKINNING & WEIGHT PAINT ==================== */

  function pointToSegmentDist(px, py, pz, ax, ay, az, bx, by, bz) {
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const apx = px - ax, apy = py - ay, apz = pz - az;
    const l2 = abx * abx + aby * aby + abz * abz;
    const t = l2 > 1e-10 ? clamp((apx * abx + apy * aby + apz * abz) / l2, 0, 1) : 0;
    const dx = apx - abx * t, dy = apy - aby * t, dz = apz - abz * t;
    return Math.hypot(dx, dy, dz);
  }

  function buildAdjacency(vCount, indices) {
    const adj = new Array(vCount);
    for (let i = 0; i < vCount; i++) adj[i] = [];
    const add = (a, b) => { if (adj[a].indexOf(b) === -1) adj[a].push(b); };
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i], b = indices[i + 1], c = indices[i + 2];
      add(a, b); add(b, a); add(b, c); add(c, b); add(c, a); add(a, c);
    }
    return adj;
  }

  function autoSkinMesh(mesh, rig, opts) {
    if (!mesh || !mesh.positions || !mesh.positions.length) throw new Error('Belum ada sculpt mesh aktif');
    if (!rig || !rig.bones || !rig.bones.length) throw new Error('Belum ada rig aktif');
    opts = opts || {};
    const falloff = clamp(opts.falloff != null ? Number(opts.falloff) : 3.2, 1.0, 8.0);
    const maxInf = clamp(Math.round(opts.max_influences || 4), 1, 4);
    const smoothIters = clamp(Math.round(opts.smooth_weights_iterations != null ? opts.smooth_weights_iterations : 2), 0, 10);

    const pos = mesh.positions;
    const vCount = pos.length / 3;
    const bones = rig.bones;
    const bCount = bones.length;

    let avgLen = 0;
    for (let b = 0; b < bCount; b++) {
      const h = bones[b].head, t = bones[b].tail;
      avgLen += Math.hypot(t[0] - h[0], t[1] - h[1], t[2] - h[2]);
    }
    avgLen = Math.max(0.05, avgLen / bCount);
    const eps = avgLen * 0.08;

    const joints = new Uint16Array(vCount * 4);
    const weights = new Float32Array(vCount * 4);
    const topJ = new Int32Array(4);
    const topW = new Float32Array(4);

    for (let i = 0; i < vCount; i++) {
      const px = pos[i * 3], py = pos[i * 3 + 1], pz = pos[i * 3 + 2];
      topJ[0] = topJ[1] = topJ[2] = topJ[3] = 0;
      topW[0] = topW[1] = topW[2] = topW[3] = 0;

      for (let b = 0; b < bCount; b++) {
        const h = bones[b].head, t = bones[b].tail;
        const d = pointToSegmentDist(px, py, pz, h[0], h[1], h[2], t[0], t[1], t[2]);
        const w = 1.0 / Math.pow(d + eps, falloff);
        // Insert into sorted top-maxInf
        if (w > topW[maxInf - 1]) {
          let k = maxInf - 1;
          while (k > 0 && w > topW[k - 1]) {
            topW[k] = topW[k - 1];
            topJ[k] = topJ[k - 1];
            k--;
          }
          topW[k] = w;
          topJ[k] = b;
        }
      }

      let sum = 0;
      for (let k = 0; k < maxInf; k++) sum += topW[k];
      const o = i * 4;
      if (sum > 1e-10) {
        for (let k = 0; k < 4; k++) {
          joints[o + k] = k < maxInf ? topJ[k] : 0;
          weights[o + k] = k < maxInf ? topW[k] / sum : 0;
        }
      } else {
        joints[o] = 0; weights[o] = 1;
      }
    }

    // Smooth vertex weights across mesh neighbors for organic joint bending
    if (smoothIters > 0 && mesh.indices && mesh.indices.length) {
      const adj = buildAdjacency(vCount, mesh.indices);
      const nextJ = new Uint16Array(vCount * 4);
      const nextW = new Float32Array(vCount * 4);
      const acc = new Map();

      for (let it = 0; it < smoothIters; it++) {
        for (let i = 0; i < vCount; i++) {
          const nb = adj[i];
          const o = i * 4;
          if (!nb.length) {
            for (let k = 0; k < 4; k++) { nextJ[o + k] = joints[o + k]; nextW[o + k] = weights[o + k]; }
            continue;
          }
          acc.clear();
          // Self weight 0.5, neighbors combined 0.5
          for (let k = 0; k < 4; k++) {
            const w = weights[o + k];
            if (w > 1e-6) acc.set(joints[o + k], (acc.get(joints[o + k]) || 0) + w * 0.5);
          }
          const nbScale = 0.5 / nb.length;
          for (let j = 0; j < nb.length; j++) {
            const no = nb[j] * 4;
            for (let k = 0; k < 4; k++) {
              const w = weights[no + k];
              if (w > 1e-6) acc.set(joints[no + k], (acc.get(joints[no + k]) || 0) + w * nbScale);
            }
          }
          const sorted = [...acc.entries()].sort((a, b) => b[1] - a[1]).slice(0, maxInf);
          let s = 0;
          for (let k = 0; k < sorted.length; k++) s += sorted[k][1];
          for (let k = 0; k < 4; k++) {
            if (k < sorted.length && s > 1e-10) {
              nextJ[o + k] = sorted[k][0];
              nextW[o + k] = sorted[k][1] / s;
            } else {
              nextJ[o + k] = 0;
              nextW[o + k] = 0;
            }
          }
        }
        joints.set(nextJ);
        weights.set(nextW);
      }
    }

    return { joints, weights, boneCount: bCount };
  }

  function paintWeights(mesh, skin, opts) {
    if (!mesh || !skin) return 0;
    const boneIdx = opts.boneIndex || 0;
    const cx = opts.center[0], cy = opts.center[1], cz = opts.center[2];
    const radius = Math.max(0.05, opts.radius || 0.8);
    const r2 = radius * radius;
    const strength = clamp(opts.strength != null ? opts.strength : 0.4, 0.02, 1.0);
    const sub = !!opts.subtract;
    const pos = mesh.positions, joints = skin.joints, weights = skin.weights;
    const vCount = pos.length / 3;
    let affected = 0;

    for (let i = 0; i < vCount; i++) {
      const i3 = i * 3;
      const d2 = (pos[i3] - cx) ** 2 + (pos[i3 + 1] - cy) ** 2 + (pos[i3 + 2] - cz) ** 2;
      if (d2 >= r2) continue;
      const t = Math.sqrt(d2) / radius;
      const fall = (1 - t * t) ** 2 * strength;
      const o = i * 4;
      let slot = -1, minSlot = 0;
      for (let k = 0; k < 4; k++) {
        if (joints[o + k] === boneIdx && weights[o + k] > 0) slot = k;
        if (weights[o + k] < weights[o + minSlot]) minSlot = k;
      }
      if (sub) {
        if (slot >= 0) weights[o + slot] = Math.max(0, weights[o + slot] - fall);
      } else {
        if (slot < 0) { slot = minSlot; joints[o + slot] = boneIdx; weights[o + slot] = 0; }
        weights[o + slot] = Math.min(1, weights[o + slot] + fall);
      }
      // Normalize
      let sum = weights[o] + weights[o + 1] + weights[o + 2] + weights[o + 3];
      if (sum > 1e-8) {
        weights[o] /= sum; weights[o + 1] /= sum; weights[o + 2] /= sum; weights[o + 3] /= sum;
      } else {
        joints[o] = 0; weights[o] = 1; weights[o + 1] = weights[o + 2] = weights[o + 3] = 0;
      }
      affected++;
    }
    return affected;
  }

  /* ==================== REAL-TIME LBS SKINNING & ANIMATION ==================== */

  function evaluateSkinnedMesh(restMesh, rig, skin, outPos, outNor) {
    const pos = restMesh.positions, nor = restMesh.normals;
    const vCount = pos.length / 3;
    const dstP = outPos || new Float32Array(pos.length);
    const dstN = outNor || new Float32Array(nor.length);
    if (!rig || !skin || !rig.bones.length) {
      dstP.set(pos); dstN.set(nor);
      return { positions: dstP, normals: dstN };
    }
    const bones = rig.bones, joints = skin.joints, weights = skin.weights;
    for (let i = 0; i < vCount; i++) {
      const i3 = i * 3, o4 = i * 4;
      const px = pos[i3], py = pos[i3 + 1], pz = pos[i3 + 2];
      const nx = nor[i3], ny = nor[i3 + 1], nz = nor[i3 + 2];
      let rx = 0, ry = 0, rz = 0, rnx = 0, rny = 0, rnz = 0;
      for (let k = 0; k < 4; k++) {
        const w = weights[o4 + k];
        if (w <= 1e-6) continue;
        const b = bones[joints[o4 + k]];
        if (!b) continue;
        const m = b.skinMat;
        rx += (m[0] * px + m[4] * py + m[8] * pz + m[12]) * w;
        ry += (m[1] * px + m[5] * py + m[9] * pz + m[13]) * w;
        rz += (m[2] * px + m[6] * py + m[10] * pz + m[14]) * w;
        rnx += (m[0] * nx + m[4] * ny + m[8] * nz) * w;
        rny += (m[1] * nx + m[5] * ny + m[9] * nz) * w;
        rnz += (m[2] * nx + m[6] * ny + m[10] * nz) * w;
      }
      dstP[i3] = rx; dstP[i3 + 1] = ry; dstP[i3 + 2] = rz;
      const nl = Math.hypot(rnx, rny, rnz) || 1;
      dstN[i3] = rnx / nl; dstN[i3 + 1] = rny / nl; dstN[i3 + 2] = rnz / nl;
    }
    return { positions: dstP, normals: dstN };
  }

  function evaluateClipAtTime(rig, clip, t) {
    if (!rig || !clip || !clip.keyframes || !clip.keyframes.length) return;
    const kfs = clip.keyframes;
    const dur = Math.max(0.01, clip.duration || kfs[kfs.length - 1].time || 1);
    const time = clip.loop !== false ? ((t % dur) + dur) % dur : clamp(t, 0, dur);

    // Reset all bones first
    rig.bones.forEach(b => { b.rot = [0, 0, 0]; b.pos = [0, 0, 0]; });

    let k0 = kfs[0], k1 = kfs[kfs.length - 1];
    for (let i = 0; i < kfs.length - 1; i++) {
      if (time >= kfs[i].time && time <= kfs[i + 1].time) {
        k0 = kfs[i]; k1 = kfs[i + 1]; break;
      }
    }
    if (time <= kfs[0].time) { k0 = k1 = kfs[0]; }
    else if (time >= kfs[kfs.length - 1].time) { k0 = k1 = kfs[kfs.length - 1]; }

    const span = k1.time - k0.time;
    const alpha = span > 1e-6 ? clamp((time - k0.time) / span, 0, 1) : 0;

    const map0 = new Map(), map1 = new Map();
    (k0.poses || []).forEach(p => map0.set(p.bone, p));
    (k1.poses || []).forEach(p => map1.set(p.bone, p));
    const names = new Set([...map0.keys(), ...map1.keys()]);
    names.forEach(bn => {
      const idx = rig.nameToIdx.get(bn);
      if (idx == null) return;
      const b = rig.bones[idx];
      const p0 = map0.get(bn) || {}, p1 = map1.get(bn) || {};
      const r0 = p0.rot || [0, 0, 0], r1 = p1.rot || [0, 0, 0];
      const t0 = p0.pos || [0, 0, 0], t1 = p1.pos || [0, 0, 0];
      b.rot = [r0[0] + (r1[0] - r0[0]) * alpha, r0[1] + (r1[1] - r0[1]) * alpha, r0[2] + (r1[2] - r0[2]) * alpha];
      b.pos = [t0[0] + (t1[0] - t0[0]) * alpha, t0[1] + (t1[1] - t0[1]) * alpha, t0[2] + (t1[2] - t0[2]) * alpha];
    });
    updateRigPoseMatrices(rig);
  }

  /* ==================== ROBLOX SCALE CALIBRATION & PREFLIGHT ==================== */

  function computeBounds(mesh) {
    if (!mesh || !mesh.positions || !mesh.positions.length) return null;
    const pos = mesh.positions;
    let minX = 1e9, minY = 1e9, minZ = 1e9, maxX = -1e9, maxY = -1e9, maxZ = -1e9;
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i], y = pos[i + 1], z = pos[i + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    return {
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
      center: [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5],
      size: [maxX - minX, maxY - minY, maxZ - minZ]
    };
  }

  function normalizeScale(mesh, rig, clips, opts) {
    if (!mesh || !mesh.positions || !mesh.positions.length) throw new Error('Belum ada sculpt mesh aktif');
    opts = opts || {};
    const bb = computeBounds(mesh);
    const curH = Math.max(1e-4, bb.size[1]);
    const targetH = opts.target_height_studs != null ? Math.max(0.05, Number(opts.target_height_studs)) : curH;
    const scale = targetH / curH;
    const pivotMode = opts.pivot || 'bottom_center';
    const px = bb.center[0];
    const py = pivotMode === 'center' ? bb.center[1] : bb.min[1];
    const pz = bb.center[2];
    const flipZ = !!opts.face_neg_z; // optional 180 deg Y rotation to face -Z

    const pos = mesh.positions, nor = mesh.normals;
    for (let i = 0; i < pos.length; i += 3) {
      let x = (pos[i] - px) * scale;
      let y = (pos[i + 1] - py) * scale;
      let z = (pos[i + 2] - pz) * scale;
      if (flipZ) { x = -x; z = -z; }
      pos[i] = x; pos[i + 1] = y; pos[i + 2] = z;
      if (flipZ && nor) { nor[i] = -nor[i]; nor[i + 2] = -nor[i + 2]; }
    }

    if (rig && rig.bones) {
      rig.bones.forEach(b => {
        b.head = [(b.head[0] - px) * scale * (flipZ ? -1 : 1), (b.head[1] - py) * scale, (b.head[2] - pz) * scale * (flipZ ? -1 : 1)];
        b.tail = [(b.tail[0] - px) * scale * (flipZ ? -1 : 1), (b.tail[1] - py) * scale, (b.tail[2] - pz) * scale * (flipZ ? -1 : 1)];
        if (b.pos) b.pos = [b.pos[0] * scale * (flipZ ? -1 : 1), b.pos[1] * scale, b.pos[2] * scale * (flipZ ? -1 : 1)];
      });
      recomputeBindMatrices(rig);
    }

    if (Array.isArray(clips)) {
      clips.forEach(cl => (cl.keyframes || []).forEach(kf => (kf.poses || []).forEach(p => {
        if (Array.isArray(p.pos)) p.pos = [p.pos[0] * scale * (flipZ ? -1 : 1), p.pos[1] * scale, p.pos[2] * scale * (flipZ ? -1 : 1)];
      })));
    }

    const newBB = computeBounds(mesh);
    const r3 = n => +n.toFixed(3);
    return {
      scale_applied: +scale.toFixed(4),
      pivot: pivotMode,
      height_studs: r3(newBB.size[1]),
      height_meters: r3(newBB.size[1] * ROBLOX_STUD_TO_METER),
      bounds: { min: newBB.min.map(r3), max: newBB.max.map(r3), size: newBB.size.map(r3) }
    };
  }

  function getRobloxCheck(mesh, rig, skin, clips) {
    const warnings = [];
    const hasMesh = !!(mesh && mesh.positions && mesh.positions.length);
    const vCount = hasMesh ? mesh.positions.length / 3 : 0;
    const tCount = hasMesh ? mesh.indices.length / 3 : 0;
    const bb = hasMesh ? computeBounds(mesh) : null;
    const r3 = n => +n.toFixed(3);
    const dimsStuds = bb ? bb.size.map(r3) : [0, 0, 0];
    const dimsMeters = bb ? bb.size.map(v => r3(v * ROBLOX_STUD_TO_METER)) : [0, 0, 0];
    const heightStuds = dimsStuds[1];
    const heightMeters = dimsMeters[1];

    const boneCount = rig && rig.bones ? rig.bones.length : 0;
    let skinnedValid = false;
    if (hasMesh && rig && boneCount > 0 && skin && skin.joints && skin.weights) {
      if (skin.joints.length === vCount * 4 && skin.weights.length === vCount * 4) {
        skinnedValid = true;
        for (let i = 0; i < vCount; i++) {
          const o = i * 4;
          const s = skin.weights[o] + skin.weights[o + 1] + skin.weights[o + 2] + skin.weights[o + 3];
          if (!Number.isFinite(s) || Math.abs(s - 1.0) > 0.05) { skinnedValid = false; break; }
          for (let k = 0; k < 4; k++) {
            if (skin.joints[o + k] >= boneCount) { skinnedValid = false; break; }
          }
          if (!skinnedValid) break;
        }
      }
    }

    if (!hasMesh) warnings.push('Belum ada sculpt mesh aktif.');
    if (tCount > 10000) warnings.push(`Triangle (${tCount}) melebihi batas 10.000 tris MeshPart Roblox. Jalankan Decimate.`);
    if (hasMesh && heightStuds > 20) warnings.push(`Tinggi model (${heightStuds} studs) terlalu besar (> 20 studs). Gunakan Normalize Scale.`);
    if (hasMesh && heightStuds < 0.1) warnings.push(`Tinggi model (${heightStuds} studs) terlalu kecil (< 0.1 studs).`);
    if (boneCount > 256) warnings.push(`Jumlah bone (${boneCount}) melebihi batas 256 bone Roblox.`);
    if (boneCount > 0 && hasMesh && !skinnedValid) warnings.push('Rig aktif tetapi mesh belum di-skin (jalankan Auto-Skin).');

    return {
      ready: hasMesh && tCount <= 10000 && boneCount <= 256 && (boneCount === 0 || skinnedValid) && heightStuds >= 0.1 && heightStuds <= 20,
      has_mesh: hasMesh,
      vertices: vCount,
      triangles: tCount,
      triangles_ok: tCount <= 10000,
      dimensions_studs: dimsStuds,
      dimensions_meters: dimsMeters,
      height_studs: heightStuds,
      height_meters: heightMeters,
      bone_count: boneCount,
      bones_ok: boneCount <= 256,
      has_rig: boneCount > 0,
      skinned_valid: skinnedValid,
      animation_count: Array.isArray(clips) ? clips.length : 0,
      warnings
    };
  }

  /* ==================== SCALED OBJ & RIGGED/ANIMATED GLB EXPORTER ==================== */

  function exportScaledOBJ(mesh, opts) {
    if (!mesh || !mesh.positions || !mesh.positions.length) throw new Error('Belum ada sculpt mesh');
    opts = opts || {};
    let unit = opts.unit ? String(opts.unit).toLowerCase() : (opts.roblox_scale ? 'meters' : 'studs');
    const scale = unit === 'meters' ? ROBLOX_STUD_TO_METER : (unit === 'centimeters' ? ROBLOX_STUD_TO_METER * 100 : 1.0);
    const name = opts.name || 'SculptMesh';
    const pos = mesh.positions, nor = mesh.normals, col = mesh.colors, idx = mesh.indices;
    const lines = [`# RBX Blender Mobile OBJ (unit=${unit}, scale=${scale})`, `o ${name}`];
    const vCount = pos.length / 3;
    for (let i = 0; i < vCount; i++) {
      const i3 = i * 3;
      lines.push(`v ${(pos[i3] * scale).toFixed(4)} ${(pos[i3 + 1] * scale).toFixed(4)} ${(pos[i3 + 2] * scale).toFixed(4)} ${col[i3].toFixed(3)} ${col[i3 + 1].toFixed(3)} ${col[i3 + 2].toFixed(3)}`);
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

  function exportRiggedGLB(mesh, rig, skin, clips, opts) {
    if (!mesh || !mesh.positions || !mesh.positions.length) throw new Error('Belum ada sculpt mesh');
    opts = opts || {};
    const robloxScale = opts.roblox_scale !== false; // default true (studs -> meters * 0.28)
    const scale = robloxScale ? ROBLOX_STUD_TO_METER : 1.0;
    const includeRig = opts.include_rig !== false && !!(rig && rig.bones && rig.bones.length && skin && skin.joints && skin.weights && skin.joints.length === (mesh.positions.length / 3) * 4);
    const includeAnims = opts.include_animations !== false && includeRig && Array.isArray(clips) && clips.length > 0;
    const name = opts.name || 'SculptMesh';

    const vCount = mesh.positions.length / 3;
    const iCount = mesh.indices.length;
    const scaledPos = new Float32Array(mesh.positions.length);
    let minX = 1e9, minY = 1e9, minZ = 1e9, maxX = -1e9, maxY = -1e9, maxZ = -1e9;
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const x = mesh.positions[i] * scale;
      const y = mesh.positions[i + 1] * scale;
      const z = mesh.positions[i + 2] * scale;
      scaledPos[i] = x; scaledPos[i + 1] = y; scaledPos[i + 2] = z;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }

    const useU16 = vCount <= 65535;
    const idxBuf = useU16 ? new Uint16Array(mesh.indices) : new Uint32Array(mesh.indices);

    // Dynamic binary chunk builder with 4-byte alignment
    const align4 = n => (n + 3) & ~3;
    const binParts = [];
    const bufferViews = [];
    const accessors = [];
    let binOffset = 0;

    function pushAccessor(typedArr, componentType, type, target, minMax) {
      const byteLength = typedArr.byteLength;
      const bvIdx = bufferViews.length;
      const bv = { buffer: 0, byteOffset: binOffset, byteLength };
      if (target) bv.target = target;
      bufferViews.push(bv);
      binParts.push({ offset: binOffset, bytes: new Uint8Array(typedArr.buffer, typedArr.byteOffset, byteLength) });
      binOffset = align4(binOffset + byteLength);
      const compCount = type === 'SCALAR' ? 1 : type === 'VEC3' ? 3 : type === 'VEC4' ? 4 : 16;
      const acc = { bufferView: bvIdx, componentType, count: typedArr.length / compCount, type };
      if (minMax) { acc.min = minMax.min; acc.max = minMax.max; }
      const idx = accessors.length;
      accessors.push(acc);
      return idx;
    }

    const posAcc = pushAccessor(scaledPos, 5126, 'VEC3', 34962, { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] });
    const norAcc = pushAccessor(mesh.normals, 5126, 'VEC3', 34962);
    const linearCols = new Float32Array(mesh.colors.length);
    for (let i = 0; i < mesh.colors.length; i++) {
      const c = Math.max(0, Math.min(1, mesh.colors[i]));
      linearCols[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    }
    const colAcc = pushAccessor(linearCols, 5126, 'VEC3', 34962);
    const idxAcc = pushAccessor(idxBuf, useU16 ? 5123 : 5125, 'SCALAR', 34963);

    const primitive = {
      attributes: { POSITION: posAcc, NORMAL: norAcc, COLOR_0: colAcc },
      indices: idxAcc,
      material: 0
    };

    const nodes = [{ mesh: 0, name }];
    const sceneNodes = [0];
    const gltf = {
      asset: { version: '2.0', generator: 'RBX Blender Mobile v3.0 (Roblox Scale=' + robloxScale + ')' },
      scene: 0,
      scenes: [{ nodes: sceneNodes }],
      nodes,
      materials: [{
        name: 'SculptMaterial',
        pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0.05, roughnessFactor: 0.65 }
      }],
      meshes: [{ name, primitives: [primitive] }],
      buffers: [{ byteLength: 0 }],
      bufferViews,
      accessors
    };

    if (includeRig) {
      const jointsAcc = pushAccessor(skin.joints, 5123, 'VEC4', 34962);
      const weightsAcc = pushAccessor(skin.weights, 5126, 'VEC4', 34962);
      primitive.attributes.JOINTS_0 = jointsAcc;
      primitive.attributes.WEIGHTS_0 = weightsAcc;
      nodes[0].skin = 0;

      const bones = rig.bones;
      const jointNodeIndices = [];
      const ibmData = new Float32Array(bones.length * 16);
      const rootBoneNodes = [];

      for (let i = 0; i < bones.length; i++) {
        const b = bones[i];
        const nodeIdx = nodes.length;
        jointNodeIndices.push(nodeIdx);
        const node = {
          name: b.name,
          translation: [b.localRest[0] * scale, b.localRest[1] * scale, b.localRest[2] * scale]
        };
        nodes.push(node);
        if (b.parentIndex >= 0) {
          const pNode = nodes[jointNodeIndices[b.parentIndex]];
          if (!pNode.children) pNode.children = [];
          pNode.children.push(nodeIdx);
        } else {
          rootBoneNodes.push(nodeIdx);
          sceneNodes.push(nodeIdx);
        }
        // Inverse Bind Matrix for bone at scaled rest position (column-major)
        const ibm = mat4Identity();
        ibm[12] = -b.head[0] * scale;
        ibm[13] = -b.head[1] * scale;
        ibm[14] = -b.head[2] * scale;
        ibmData.set(ibm, i * 16);
      }

      const ibmAcc = pushAccessor(ibmData, 5126, 'MAT4', 0);
      gltf.skins = [{
        name: 'Armature',
        skeleton: rootBoneNodes[0],
        joints: jointNodeIndices,
        inverseBindMatrices: ibmAcc
      }];

      if (includeAnims) {
        gltf.animations = [];
        for (const clip of clips) {
          const kfs = (clip.keyframes || []).slice().sort((a, b) => a.time - b.time);
          if (!kfs.length) continue;
          const times = new Float32Array(kfs.map(k => Number(k.time) || 0));
          const timeAcc = pushAccessor(times, 5126, 'SCALAR', 0, { min: [times[0]], max: [times[times.length - 1]] });
          const channels = [];
          const samplers = [];

          // Find all bones animated in this clip
          const animBones = new Set();
          kfs.forEach(k => (k.poses || []).forEach(p => { if (rig.nameToIdx.has(p.bone)) animBones.add(p.bone); }));

          animBones.forEach(bName => {
            const bIdx = rig.nameToIdx.get(bName);
            const nodeIdx = jointNodeIndices[bIdx];
            const b = bones[bIdx];
            const rotArr = new Float32Array(kfs.length * 4);
            let hasPos = false;
            const posArr = new Float32Array(kfs.length * 3);

            for (let ki = 0; ki < kfs.length; ki++) {
              const p = (kfs[ki].poses || []).find(x => x.bone === bName);
              const q = eulerDegToQuat(p && p.rot ? p.rot : [0, 0, 0]);
              rotArr[ki * 4] = q[0]; rotArr[ki * 4 + 1] = q[1]; rotArr[ki * 4 + 2] = q[2]; rotArr[ki * 4 + 3] = q[3];
              const off = p && p.pos ? p.pos : [0, 0, 0];
              if (off[0] !== 0 || off[1] !== 0 || off[2] !== 0) hasPos = true;
              posArr[ki * 3] = (b.localRest[0] + off[0]) * scale;
              posArr[ki * 3 + 1] = (b.localRest[1] + off[1]) * scale;
              posArr[ki * 3 + 2] = (b.localRest[2] + off[2]) * scale;
            }

            const rotAcc = pushAccessor(rotArr, 5126, 'VEC4', 0);
            const sIdx = samplers.length;
            samplers.push({ input: timeAcc, interpolation: 'LINEAR', output: rotAcc });
            channels.push({ sampler: sIdx, target: { node: nodeIdx, path: 'rotation' } });

            if (hasPos) {
              const posTrackAcc = pushAccessor(posArr, 5126, 'VEC3', 0);
              const psIdx = samplers.length;
              samplers.push({ input: timeAcc, interpolation: 'LINEAR', output: posTrackAcc });
              channels.push({ sampler: psIdx, target: { node: nodeIdx, path: 'translation' } });
            }
          });

          if (channels.length) {
            gltf.animations.push({ name: clip.name || 'Anim', channels, samplers });
          }
        }
        if (!gltf.animations.length) delete gltf.animations;
      }
    }

    gltf.buffers[0].byteLength = binOffset;
    const jsonBuf = new TextEncoder().encode(JSON.stringify(gltf));
    const jsonPadded = align4(jsonBuf.length);
    const totalLen = 12 + 8 + jsonPadded + 8 + binOffset;

    const out = new Uint8Array(totalLen);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546C67, true);
    dv.setUint32(4, 2, true);
    dv.setUint32(8, totalLen, true);
    dv.setUint32(12, jsonPadded, true);
    dv.setUint32(16, 0x4E4F534A, true);
    out.set(jsonBuf, 20);
    for (let i = jsonBuf.length; i < jsonPadded; i++) out[20 + i] = 0x20;
    const binHeader = 20 + jsonPadded;
    dv.setUint32(binHeader, binOffset, true);
    dv.setUint32(binHeader + 4, 0x004E4942, true);
    const binStart = binHeader + 8;
    for (const part of binParts) out.set(part.bytes, binStart + part.offset);
    return out;
  }

  const api = {
    ROBLOX_STUD_TO_METER,
    getPresetBones,
    createRig,
    recomputeBindMatrices,
    updateRigPoseMatrices,
    setBonePoses,
    autoSkinMesh,
    paintWeights,
    evaluateSkinnedMesh,
    evaluateClipAtTime,
    computeBounds,
    normalizeScale,
    getRobloxCheck,
    exportScaledOBJ,
    exportRiggedGLB,
    eulerDegToQuat,
    quatSlerp
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.RigEngine = api;
  }
})(typeof self !== 'undefined' ? self : this);
