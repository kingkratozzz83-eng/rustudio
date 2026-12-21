// Hybrid Modular Creature & Stylized Low-Poly Modeling Engine (zero dependencies)
// Combines part-based primitives, curved parallel-transport lofts, custom polygonal
// meshes, face extrusion/deforms, radial arrays, zig-zag color zones, clamped
// surface-detail sculpting, procedural Roblox Stud PNG textures, and multi-node
// GLB 2.0 + ASCII FBX 7.4 exporters.
(function (root) {
  'use strict';

  const ROBLOX_STUD_TO_METER = 0.28;
  const MAX_OBJECT_TRIS = 12000;
  const DEG = Math.PI / 180;

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const srgbToLin = c => {
    const x = clamp(c, 0, 1);
    return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  };

  function parseColor(hex, fallback) {
    if (Array.isArray(hex) && hex.length >= 3) {
      const m = hex[0] > 1 || hex[1] > 1 || hex[2] > 1 ? 255 : 1;
      return [clamp(hex[0] / m, 0, 1), clamp(hex[1] / m, 0, 1), clamp(hex[2] / m, 0, 1)];
    }
    if (typeof hex === 'string' && /^#?[0-9a-f]{6}$/i.test(hex.trim())) {
      const h = hex.trim().replace(/^#/, '');
      const n = parseInt(h, 16);
      return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
    }
    return fallback ? fallback.slice() : [0.95, 0.96, 0.98];
  }

  function v3(a, def) {
    if (Array.isArray(a) && a.length >= 3) return [+a[0] || 0, +a[1] || 0, +a[2] || 0];
    return def ? def.slice() : [0, 0, 0];
  }
  const add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const mul3 = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross3 = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const len3 = a => Math.hypot(a[0], a[1], a[2]);
  const norm3 = a => {
    const l = len3(a);
    return l > 1e-8 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 1, 0];
  };

  // YXZ Euler rotation matching Three.js Euler('YXZ') and Roblox CFrame.fromOrientation
  function rotMatYXZ(rotDeg) {
    const rx = ((rotDeg && rotDeg[0]) || 0) * DEG;
    const ry = ((rotDeg && rotDeg[1]) || 0) * DEG;
    const rz = ((rotDeg && rotDeg[2]) || 0) * DEG;
    const cx = Math.cos(rx), sx = Math.sin(rx);
    const cy = Math.cos(ry), sy = Math.sin(ry);
    const cz = Math.cos(rz), sz = Math.sin(rz);
    // R = Ry * Rx * Rz
    return [
      cy * cz + sy * sx * sz, cz * sy * sx - cy * sz, cx * sy,
      cx * sz,                cx * cz,                -sx,
      cy * sx * sz - cz * sy, cy * cz * sx + sy * sz, cx * cy,
    ];
  }

  function applyMat(m, p) {
    return [
      m[0] * p[0] + m[1] * p[1] + m[2] * p[2],
      m[3] * p[0] + m[4] * p[1] + m[5] * p[2],
      m[6] * p[0] + m[7] * p[1] + m[8] * p[2],
    ];
  }

  function axisIndex(ax) {
    if (ax === 'x' || ax === 'X' || ax === 0) return 0;
    if (ax === 'z' || ax === 'Z' || ax === 2) return 2;
    return 1;
  }

  function safeName(name, fallback) {
    const s = String(name || fallback || 'Part').trim();
    return s || 'Part';
  }

  function normalizeMatName(m) {
    const allowed = {
      plastic: 'Plastic',
      smoothplastic: 'SmoothPlastic',
      neon: 'Neon',
      wood: 'Wood',
      concrete: 'Concrete',
      brick: 'Brick',
      foil: 'Foil',
      diamondplate: 'DiamondPlate',
      metal: 'Metal',
      grass: 'Grass',
      fabric: 'Fabric',
      ice: 'Ice',
      glass: 'Glass',
      forcefield: 'ForceField',
    };
    const key = String(m || 'SmoothPlastic').toLowerCase().replace(/[^a-z]/g, '');
    return allowed[key] || 'SmoothPlastic';
  }

  // ---------- Pure-JS Procedural Tileable Roblox Stud PNG (64x64 RGBA) ----------
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[i] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function adler32(bytes) {
    let a = 1, b = 0;
    for (let i = 0; i < bytes.length; i++) {
      a = (a + bytes[i]) % 65521;
      b = (b + a) % 65521;
    }
    return ((b << 16) | a) >>> 0;
  }

  function pngChunk(type, data) {
    const len = data.length;
    const buf = new Uint8Array(8 + len + 4);
    const dv = new DataView(buf.buffer);
    dv.setUint32(0, len, false);
    for (let i = 0; i < 4; i++) buf[4 + i] = type.charCodeAt(i);
    buf.set(data, 8);
    dv.setUint32(8 + len, crc32(buf.subarray(4, 8 + len)), false);
    return buf;
  }

  function zlibStore(raw) {
    const maxBlock = 65535;
    const numBlocks = Math.max(1, Math.ceil(raw.length / maxBlock));
    const outLen = 2 + raw.length + numBlocks * 5 + 4;
    const out = new Uint8Array(outLen);
    let p = 0;
    out[p++] = 0x78;
    out[p++] = 0x01;
    for (let off = 0; off < raw.length; off += maxBlock) {
      const end = Math.min(raw.length, off + maxBlock);
      const len = end - off;
      const isLast = end >= raw.length ? 1 : 0;
      out[p++] = isLast;
      out[p++] = len & 0xFF;
      out[p++] = (len >>> 8) & 0xFF;
      const nlen = (~len) & 0xFFFF;
      out[p++] = nlen & 0xFF;
      out[p++] = (nlen >>> 8) & 0xFF;
      out.set(raw.subarray(off, end), p);
      p += len;
    }
    const ad = adler32(raw);
    new DataView(out.buffer).setUint32(p, ad, false);
    return out;
  }

  let cachedStudPng = null;
  function createStudPngBytes() {
    if (cachedStudPng) return cachedStudPng;
    const S = 64;
    const stride = 1 + S * 4;
    const raw = new Uint8Array(stride * S);
    for (let y = 0; y < S; y++) {
      raw[y * stride] = 0; // filter None
      for (let x = 0; x < S; x++) {
        // Bright neutral beveled circular Roblox stud (base 252 so COLOR_0 stays vibrant!)
        const u = (x + 0.5) / S - 0.5;
        const v = (y + 0.5) / S - 0.5;
        const r = Math.hypot(u, v);
        let lum = 252;
        // Edge seam darkening (1 stud grid feel)
        const edgeDist = Math.min(x, y, S - 1 - x, S - 1 - y);
        if (edgeDist < 1) lum -= 9;
        else if (edgeDist < 2) lum -= 4;
        // Raised circular stud boss
        if (r > 0.25 && r < 0.345) {
          const dir = (-u * 0.72 - v * 0.69) / Math.max(1e-4, r);
          const ring = 1 - Math.abs(r - 0.298) / 0.047;
          lum += Math.round(dir * 16 * clamp(ring, 0, 1) - 6 * clamp(ring, 0, 1));
        } else if (r <= 0.25) {
          const inner = 1 - r / 0.25;
          lum += Math.round(3 + inner * 3);
        }
        lum = clamp(lum, 228, 255);
        const o = y * stride + 1 + x * 4;
        raw[o] = lum;
        raw[o + 1] = lum;
        raw[o + 2] = lum;
        raw[o + 3] = 255;
      }
    }
    const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = new Uint8Array(13);
    const idv = new DataView(ihdr.buffer);
    idv.setUint32(0, S, false);
    idv.setUint32(4, S, false);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
    const cIhdr = pngChunk('IHDR', ihdr);
    const cIdat = pngChunk('IDAT', zlibStore(raw));
    const cIend = pngChunk('IEND', new Uint8Array(0));
    const total = new Uint8Array(sig.length + cIhdr.length + cIdat.length + cIend.length);
    let p = 0;
    total.set(sig, p); p += sig.length;
    total.set(cIhdr, p); p += cIhdr.length;
    total.set(cIdat, p); p += cIdat.length;
    total.set(cIend, p);
    cachedStudPng = total;
    return total;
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

  function createStudCanvasDataUrl() {
    return 'data:image/png;base64,' + bytesToBase64(createStudPngBytes());
  }

  // ---------- Normals, Box-Projected UVs & Bounds ----------
  function computeBoxUV(px, py, pz, nx, ny, nz, uvScale) {
    const sc = uvScale || 1.0;
    const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
    if (ay >= ax && ay >= az) return [px * sc, pz * sc];
    if (ax >= az) return [pz * sc, py * sc];
    return [px * sc, py * sc];
  }

  function computeNormalsAndUVs(obj) {
    const srcPos = obj.positions;
    const srcCol = obj.colors;
    const srcIdx = obj.indices;
    const triCount = (srcIdx.length / 3) | 0;
    if (obj.flatShaded) {
      // Unshare triangles so low-poly Roblox facets have razor-sharp edges
      const nVerts = triCount * 3;
      const pos = new Float32Array(nVerts * 3);
      const nrm = new Float32Array(nVerts * 3);
      const uv = new Float32Array(nVerts * 2);
      const col = new Float32Array(nVerts * 3);
      const idx = new Uint32Array(nVerts);
      for (let t = 0; t < triCount; t++) {
        const ia = srcIdx[t * 3] * 3, ib = srcIdx[t * 3 + 1] * 3, ic = srcIdx[t * 3 + 2] * 3;
        const ax = srcPos[ia], ay = srcPos[ia + 1], az = srcPos[ia + 2];
        const bx = srcPos[ib], by = srcPos[ib + 1], bz = srcPos[ib + 2];
        const cx = srcPos[ic], cy = srcPos[ic + 1], cz = srcPos[ic + 2];
        const fn = norm3(cross3([bx - ax, by - ay, bz - az], [cx - ax, cy - ay, cz - az]));
        const corners = [ia, ib, ic];
        for (let k = 0; k < 3; k++) {
          const vi = t * 3 + k;
          const si = corners[k];
          const px = srcPos[si], py = srcPos[si + 1], pz = srcPos[si + 2];
          pos[vi * 3] = px; pos[vi * 3 + 1] = py; pos[vi * 3 + 2] = pz;
          nrm[vi * 3] = fn[0]; nrm[vi * 3 + 1] = fn[1]; nrm[vi * 3 + 2] = fn[2];
          col[vi * 3] = srcCol[si]; col[vi * 3 + 1] = srcCol[si + 1]; col[vi * 3 + 2] = srcCol[si + 2];
          const u = computeBoxUV(px, py, pz, fn[0], fn[1], fn[2], 0.9);
          uv[vi * 2] = u[0]; uv[vi * 2 + 1] = u[1];
          idx[vi] = vi;
        }
      }
      obj.positions = pos;
      obj.normals = nrm;
      obj.uvs = uv;
      obj.colors = col;
      obj.indices = idx;
    } else {
      const vCount = (srcPos.length / 3) | 0;
      const nrm = new Float32Array(vCount * 3);
      for (let t = 0; t < triCount; t++) {
        const a = srcIdx[t * 3], b = srcIdx[t * 3 + 1], c = srcIdx[t * 3 + 2];
        const ia = a * 3, ib = b * 3, ic = c * 3;
        const fn = cross3(
          [srcPos[ib] - srcPos[ia], srcPos[ib + 1] - srcPos[ia + 1], srcPos[ib + 2] - srcPos[ia + 2]],
          [srcPos[ic] - srcPos[ia], srcPos[ic + 1] - srcPos[ia + 1], srcPos[ic + 2] - srcPos[ia + 2]]
        );
        for (const v of [a, b, c]) {
          nrm[v * 3] += fn[0]; nrm[v * 3 + 1] += fn[1]; nrm[v * 3 + 2] += fn[2];
        }
      }
      const uv = new Float32Array(vCount * 2);
      for (let i = 0; i < vCount; i++) {
        const i3 = i * 3;
        const n = norm3([nrm[i3], nrm[i3 + 1], nrm[i3 + 2]]);
        nrm[i3] = n[0]; nrm[i3 + 1] = n[1]; nrm[i3 + 2] = n[2];
        const u = computeBoxUV(srcPos[i3], srcPos[i3 + 1], srcPos[i3 + 2], n[0], n[1], n[2], 0.9);
        uv[i * 2] = u[0]; uv[i * 2 + 1] = u[1];
      }
      obj.normals = nrm;
      obj.uvs = uv;
    }
    return obj;
  }

  // ---------- Winding Order Guard (fixes inside-out / transparent backface culling) ----------
  function computeSignedVolume(pos, idx) {
    if (!pos || !idx || idx.length < 3 || pos.length < 3) return 0;
    const ox = pos[0], oy = pos[1], oz = pos[2];
    let vol6 = 0;
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const ia = idx[t] * 3, ib = idx[t + 1] * 3, ic = idx[t + 2] * 3;
      const ax = pos[ia] - ox, ay = pos[ia + 1] - oy, az = pos[ia + 2] - oz;
      const bx = pos[ib] - ox, by = pos[ib + 1] - oy, bz = pos[ib + 2] - oz;
      const cx = pos[ic] - ox, cy = pos[ic + 1] - oy, cz = pos[ic + 2] - oz;
      vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    }
    return vol6 / 6;
  }

  function flipIndices(idx) {
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const tmp = idx[t + 1];
      idx[t + 1] = idx[t + 2];
      idx[t + 2] = tmp;
    }
    return idx;
  }

  function ensureOutwardWinding(obj) {
    if (!obj || obj.doubleSided || !obj.positions || !obj.indices) return false;
    const vol = computeSignedVolume(obj.positions, obj.indices);
    if (vol < -1e-6) {
      flipIndices(obj.indices);
      return true;
    }
    return false;
  }

  function buildPolyObject(meta, posArr, colArr, idxArr) {
    const obj = {
      name: safeName(meta.name, 'Part'),
      group: safeName(meta.group, 'Body'),
      material: normalizeMatName(meta.material),
      studded: !!meta.studded,
      doubleSided: !!(meta.double_sided || meta.doubleSided),
      flatShaded: meta.flat_shaded !== undefined ? !!meta.flat_shaded : (meta.flatShaded !== undefined ? !!meta.flatShaded : true),
      positions: posArr instanceof Float32Array ? posArr : new Float32Array(posArr),
      normals: new Float32Array(posArr.length),
      uvs: new Float32Array(((posArr.length / 3) | 0) * 2),
      colors: colArr instanceof Float32Array ? colArr : new Float32Array(colArr),
      indices: idxArr instanceof Uint32Array ? idxArr : new Uint32Array(idxArr),
    };
    ensureOutwardWinding(obj);
    return computeNormalsAndUVs(obj);
  }

  function cloneObject(obj, newName) {
    return {
      name: safeName(newName, obj.name + '_Copy'),
      group: obj.group,
      material: obj.material,
      studded: obj.studded,
      doubleSided: !!obj.doubleSided,
      flatShaded: obj.flatShaded,
      positions: new Float32Array(obj.positions),
      normals: new Float32Array(obj.normals),
      uvs: new Float32Array(obj.uvs),
      colors: new Float32Array(obj.colors),
      indices: new Uint32Array(obj.indices),
    };
  }

  function getObjectBounds(obj) {
    const p = obj.positions;
    if (!p || !p.length) return null;
    let mnX = 1e9, mnY = 1e9, mnZ = 1e9, mxX = -1e9, mxY = -1e9, mxZ = -1e9;
    for (let i = 0; i < p.length; i += 3) {
      if (p[i] < mnX) mnX = p[i]; if (p[i] > mxX) mxX = p[i];
      if (p[i + 1] < mnY) mnY = p[i + 1]; if (p[i + 1] > mxY) mxY = p[i + 1];
      if (p[i + 2] < mnZ) mnZ = p[i + 2]; if (p[i + 2] > mxZ) mxZ = p[i + 2];
    }
    return {
      min: [mnX, mnY, mnZ],
      max: [mxX, mxY, mxZ],
      center: [(mnX + mxX) * 0.5, (mnY + mxY) * 0.5, (mnZ + mxZ) * 0.5],
      size: [mxX - mnX, mxY - mnY, mxZ - mnZ],
    };
  }

  function transformPositions(obj, pos, rotDeg, scale, pivot) {
    const p = obj.positions;
    const sc = Array.isArray(scale) ? scale : (typeof scale === 'number' ? [scale, scale, scale] : [1, 1, 1]);
    const hasRot = rotDeg && (rotDeg[0] || rotDeg[1] || rotDeg[2]);
    const m = hasRot ? rotMatYXZ(rotDeg) : null;
    const piv = pivot || [0, 0, 0];
    const tr = pos || [0, 0, 0];
    for (let i = 0; i < p.length; i += 3) {
      let x = (p[i] - piv[0]) * sc[0];
      let y = (p[i + 1] - piv[1]) * sc[1];
      let z = (p[i + 2] - piv[2]) * sc[2];
      if (m) {
        const r = applyMat(m, [x, y, z]);
        x = r[0]; y = r[1]; z = r[2];
      }
      p[i] = x + piv[0] + tr[0];
      p[i + 1] = y + piv[1] + tr[1];
      p[i + 2] = z + piv[2] + tr[2];
    }
    if ((sc[0] * sc[1] * sc[2]) < 0) flipIndices(obj.indices);
    return computeNormalsAndUVs(obj);
  }

  function mirrorObjectX(obj, newName) {
    const c = cloneObject(obj, newName || (obj.name + '_Mirror'));
    const p = c.positions;
    for (let i = 0; i < p.length; i += 3) p[i] = -p[i];
    const idx = c.indices;
    for (let t = 0; t < idx.length; t += 3) {
      const tmp = idx[t + 1];
      idx[t + 1] = idx[t + 2];
      idx[t + 2] = tmp;
    }
    return computeNormalsAndUVs(c);
  }

  function summarizeObj(obj) {
    const b = getObjectBounds(obj) || { center: [0, 0, 0], size: [0, 0, 0] };
    return {
      name: obj.name,
      group: obj.group,
      tris: (obj.indices.length / 3) | 0,
      material: obj.material,
      studded: obj.studded,
      double_sided: !!obj.doubleSided,
      flat_shaded: obj.flatShaded,
      center: b.center.map(n => +n.toFixed(2)),
      size: b.size.map(n => +n.toFixed(2)),
    };
  }

  // ---------- 1. Parallel-Transport Multi-Section Loft ----------
  function createLoft(opts) {
    opts = opts || {};
    const sections = Array.isArray(opts.sections) ? opts.sections : [];
    if (sections.length < 2) throw new Error('poly_loft butuh minimal 2 sections');
    const sides = clamp(Math.round(opts.sides || 6), 3, 24);
    const baseCol = parseColor(opts.color, [0.95, 0.96, 0.98]);
    const capStart = opts.cap_start !== false;
    const capEnd = opts.cap_end !== false;
    const twistRad = (opts.twist_deg || 0) * DEG;

    const pts = sections.map(s => v3(s.pos));
    const nSec = pts.length;

    // Parallel-transport frame avoids sudden flipping on curved tails & necks
    const tangents = [];
    for (let i = 0; i < nSec; i++) {
      let t;
      if (i === 0) t = sub3(pts[1], pts[0]);
      else if (i === nSec - 1) t = sub3(pts[nSec - 1], pts[nSec - 2]);
      else t = sub3(pts[i + 1], pts[i - 1]);
      tangents.push(norm3(t));
    }
    let up = Math.abs(dot3(tangents[0], [0, 1, 0])) > 0.92 ? [1, 0, 0] : [0, 1, 0];
    let right = norm3(cross3(up, tangents[0]));
    let normal = norm3(cross3(tangents[0], right));

    const pos = [];
    const col = [];
    const idx = [];

    for (let i = 0; i < nSec; i++) {
      const s = sections[i];
      if (i > 0) {
        const prevT = tangents[i - 1];
        const curT = tangents[i];
        const axis = cross3(prevT, curT);
        const axLen = len3(axis);
        if (axLen > 1e-5) {
          const k = mul3(axis, 1 / axLen);
          const ang = Math.acos(clamp(dot3(prevT, curT), -1, 1));
          const ca = Math.cos(ang), sa = Math.sin(ang);
          const rotVec = v => {
            const kxv = cross3(k, v);
            const kdv = dot3(k, v);
            return [
              v[0] * ca + kxv[0] * sa + k[0] * kdv * (1 - ca),
              v[1] * ca + kxv[1] * sa + k[1] * kdv * (1 - ca),
              v[2] * ca + kxv[2] * sa + k[2] * kdv * (1 - ca),
            ];
          };
          right = norm3(rotVec(right));
          normal = norm3(cross3(curT, right));
        }
      }
      const rx = Math.max(0.01, s.rx !== undefined ? +s.rx : (s.r !== undefined ? +s.r : 0.5));
      const ry = Math.max(0.01, s.ry !== undefined ? +s.ry : rx);
      const secRot = ((s.rot || 0) * DEG) + twistRad * (i / Math.max(1, nSec - 1));
      const ridge = clamp(+s.ridge || 0, 0, 0.5);
      const c = s.color ? parseColor(s.color, baseCol) : baseCol;
      for (let k = 0; k < sides; k++) {
        const a = (k / sides) * Math.PI * 2 + secRot;
        const rMod = (ridge > 0 && (k % 2 === 1)) ? (1 - ridge) : (ridge > 0 ? 1 + ridge * 0.6 : 1);
        const lx = Math.cos(a) * rx * rMod;
        const ly = Math.sin(a) * ry * rMod;
        const wp = [
          pts[i][0] + right[0] * lx + normal[0] * ly,
          pts[i][1] + right[1] * lx + normal[1] * ly,
          pts[i][2] + right[2] * lx + normal[2] * ly,
        ];
        pos.push(wp[0], wp[1], wp[2]);
        col.push(c[0], c[1], c[2]);
      }
    }

    for (let i = 0; i < nSec - 1; i++) {
      const a0 = i * sides;
      const b0 = (i + 1) * sides;
      for (let k = 0; k < sides; k++) {
        const kn = (k + 1) % sides;
        const a = a0 + k, b = a0 + kn, c = b0 + kn, d = b0 + k;
        idx.push(a, b, c, a, c, d);
      }
    }

    if (capStart) {
      const c0 = (pos.length / 3) | 0;
      const sc = sections[0].color ? parseColor(sections[0].color, baseCol) : baseCol;
      pos.push(pts[0][0], pts[0][1], pts[0][2]);
      col.push(sc[0], sc[1], sc[2]);
      for (let k = 0; k < sides; k++) {
        idx.push(c0, (k + 1) % sides, k);
      }
    }
    if (capEnd) {
      const c1 = (pos.length / 3) | 0;
      const last = nSec - 1;
      const sc = sections[last].color ? parseColor(sections[last].color, baseCol) : baseCol;
      pos.push(pts[last][0], pts[last][1], pts[last][2]);
      col.push(sc[0], sc[1], sc[2]);
      const base = last * sides;
      for (let k = 0; k < sides; k++) {
        idx.push(c1, base + k, base + ((k + 1) % sides));
      }
    }

    return buildPolyObject(opts, pos, col, idx);
  }

  // ---------- 2. Stylized Primitives (incl. fur_tuft, claw, crescent) ----------
  function createPrimitive(opts) {
    opts = opts || {};
    const shape = String(opts.shape || 'box').toLowerCase();
    const sz = v3(opts.size, [1, 1, 1]);
    const sx = Math.max(0.02, sz[0]), sy = Math.max(0.02, sz[1]), szz = Math.max(0.02, sz[2]);
    const colBase = parseColor(opts.color, [0.95, 0.96, 0.98]);
    const colTop = opts.color_top ? parseColor(opts.color_top, colBase) : colBase;
    const colBot = opts.color_bottom ? parseColor(opts.color_bottom, colBase) : colBase;
    const segs = clamp(Math.round(opts.segments || 8), 3, 24);

    let obj;
    if (shape === 'box' || shape === 'cube') {
      const hx = sx * 0.5, hy = sy * 0.5, hz = szz * 0.5;
      const tt = opts.taper_top !== undefined ? +opts.taper_top : 1;
      const tb = opts.taper_bottom !== undefined ? +opts.taper_bottom : 1;
      const bevel = clamp(+opts.bevel || 0, 0, 0.45);
      if (bevel > 0.01) {
        const b = Math.min(hx, hy, hz) * bevel;
        obj = createLoft({
          name: opts.name, group: opts.group, material: opts.material,
          studded: opts.studded, flat_shaded: opts.flat_shaded, sides: 8,
          sections: [
            { pos: [0, -hy, 0], rx: (hx - b) * tb, ry: (hz - b) * tb, rot: 22.5, color: colBot },
            { pos: [0, -hy + b, 0], rx: hx * tb, ry: hz * tb, rot: 22.5, color: colBot },
            { pos: [0, hy - b, 0], rx: hx * tt, ry: hz * tt, rot: 22.5, color: colTop },
            { pos: [0, hy, 0], rx: (hx - b) * tt, ry: (hz - b) * tt, rot: 22.5, color: colTop },
          ],
        });
      } else {
        const verts = [
          [-hx * tb, -hy, -hz * tb], [hx * tb, -hy, -hz * tb],
          [hx * tb, -hy, hz * tb], [-hx * tb, -hy, hz * tb],
          [-hx * tt, hy, -hz * tt], [hx * tt, hy, -hz * tt],
          [hx * tt, hy, hz * tt], [-hx * tt, hy, hz * tt],
        ];
        const faces = [
          [0, 1, 2, 3], [4, 7, 6, 5], [0, 4, 5, 1],
          [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0],
        ];
        const vCols = verts.map(v => v[1] > 0 ? colTop : colBot);
        obj = createCustomMesh({
          name: opts.name, group: opts.group, material: opts.material,
          studded: opts.studded, flat_shaded: opts.flat_shaded,
          vertices: verts, faces, vertex_colors: vCols,
        });
      }
    } else if (shape === 'wedge') {
      const hx = sx * 0.5, hy = sy * 0.5, hz = szz * 0.5;
      const verts = [
        [-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz],
        [-hx, hy, hz], [hx, hy, hz],
      ];
      const faces = [[0, 1, 2, 3], [3, 2, 5, 4], [0, 4, 5, 1], [0, 3, 4], [1, 5, 2]];
      obj = createCustomMesh({
        name: opts.name, group: opts.group, material: opts.material,
        studded: opts.studded, flat_shaded: opts.flat_shaded,
        vertices: verts, faces, vertex_colors: verts.map(v => v[1] > 0 ? colTop : colBot),
      });
    } else if (shape === 'pyramid' || shape === 'cone') {
      const sides = shape === 'pyramid' ? 4 : segs;
      obj = createLoft({
        name: opts.name, group: opts.group, material: opts.material,
        studded: opts.studded, flat_shaded: opts.flat_shaded, sides,
        sections: [
          { pos: [0, -sy * 0.5, 0], rx: sx * 0.5, ry: szz * 0.5, rot: shape === 'pyramid' ? 45 : 0, color: colBot },
          { pos: [0, sy * 0.5, 0], rx: 0.012, ry: 0.012, rot: shape === 'pyramid' ? 45 : 0, color: colTop },
        ],
      });
    } else if (shape === 'cylinder' || shape === 'prism') {
      const tt = opts.taper_top !== undefined ? +opts.taper_top : 1;
      const tb = opts.taper_bottom !== undefined ? +opts.taper_bottom : 1;
      obj = createLoft({
        name: opts.name, group: opts.group, material: opts.material,
        studded: opts.studded, flat_shaded: opts.flat_shaded, sides: segs,
        sections: [
          { pos: [0, -sy * 0.5, 0], rx: sx * 0.5 * tb, ry: szz * 0.5 * tb, color: colBot },
          { pos: [0, sy * 0.5, 0], rx: sx * 0.5 * tt, ry: szz * 0.5 * tt, color: colTop },
        ],
      });
    } else if (shape === 'diamond') {
      const sides = Math.max(4, Math.min(8, opts.segments || 4));
      obj = createLoft({
        name: opts.name, group: opts.group, material: opts.material,
        studded: opts.studded, flat_shaded: opts.flat_shaded, sides,
        sections: [
          { pos: [0, -sy * 0.5, 0], rx: 0.012, ry: 0.012, color: colBot },
          { pos: [0, 0, 0], rx: sx * 0.5, ry: szz * 0.5, color: colBase },
          { pos: [0, sy * 0.5, 0], rx: 0.012, ry: 0.012, color: colTop },
        ],
      });
    } else if (shape === 'sphere' || shape === 'icosahedron') {
      const rings = shape === 'icosahedron' ? 4 : clamp(Math.round(segs * 0.75), 4, 12);
      const sides = shape === 'icosahedron' ? 6 : segs;
      const sections = [];
      for (let i = 0; i <= rings; i++) {
        const t = i / rings;
        const phi = t * Math.PI;
        const r = Math.max(0.015, Math.sin(phi));
        const y = -Math.cos(phi) * sy * 0.5;
        const c = [lerp(colBot[0], colTop[0], t), lerp(colBot[1], colTop[1], t), lerp(colBot[2], colTop[2], t)];
        sections.push({ pos: [0, y, 0], rx: sx * 0.5 * r, ry: szz * 0.5 * r, color: c });
      }
      obj = createLoft({
        name: opts.name, group: opts.group, material: opts.material,
        studded: opts.studded, flat_shaded: opts.flat_shaded, sides, sections,
      });
    } else if (shape === 'torus') {
      const R = Math.max(sx, szz) * 0.36;
      const rTube = Math.max(0.04, sy * 0.45);
      const uSeg = clamp(segs, 8, 24), vSeg = 6;
      const pos = [], col = [], idx = [];
      for (let i = 0; i < uSeg; i++) {
        const u = (i / uSeg) * Math.PI * 2;
        const cu = Math.cos(u), su = Math.sin(u);
        for (let j = 0; j < vSeg; j++) {
          const v = (j / vSeg) * Math.PI * 2;
          const cv = Math.cos(v), sv = Math.sin(v);
          const rad = R + rTube * cv;
          pos.push(cu * rad, rTube * sv, su * rad);
          col.push(colBase[0], colBase[1], colBase[2]);
        }
      }
      for (let i = 0; i < uSeg; i++) {
        const inx = (i + 1) % uSeg;
        for (let j = 0; j < vSeg; j++) {
          const jnx = (j + 1) % vSeg;
          const a = i * vSeg + j, b = inx * vSeg + j, c = inx * vSeg + jnx, d = i * vSeg + jnx;
          idx.push(a, c, b, a, d, c);
        }
      }
      obj = buildPolyObject(opts, pos, col, idx);
    } else if (shape === 'crescent') {
      const steps = clamp(segs, 7, 16);
      const sections = [];
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const ang = lerp(-1.15 * Math.PI * 0.5, 1.15 * Math.PI * 0.5, t) + Math.PI * 0.5;
        const rad = sx * 0.45;
        const x = Math.cos(ang) * rad;
        const y = Math.sin(ang) * rad * (sy / Math.max(0.01, sx));
        const taper = Math.max(0.02, Math.sin(t * Math.PI));
        sections.push({ pos: [x, y, 0], rx: szz * 0.5 * taper, ry: sx * 0.14 * taper, color: colBase });
      }
      obj = createLoft({
        name: opts.name, group: opts.group, material: opts.material,
        studded: opts.studded, flat_shaded: opts.flat_shaded, sides: 6, sections,
      });
    } else if (shape === 'claw') {
      const bend = opts.bend_deg !== undefined ? +opts.bend_deg : 48;
      obj = createLoft({
        name: opts.name, group: opts.group, material: opts.material,
        studded: opts.studded, flat_shaded: opts.flat_shaded, sides: 5,
        sections: [
          { pos: [0, 0, 0], rx: sx * 0.5, ry: szz * 0.5, color: colBot },
          { pos: [0, sy * 0.42, szz * 0.25], rx: sx * 0.34, ry: szz * 0.32, color: colBase },
          { pos: [0, sy * 0.72, szz * 0.75 + Math.sin(bend * DEG) * sy * 0.25], rx: sx * 0.14, ry: szz * 0.14, color: colTop },
          { pos: [0, sy * 0.58, szz * 1.15 + Math.sin(bend * DEG) * sy * 0.4], rx: 0.015, ry: 0.015, color: colTop },
        ],
      });
    } else if (shape === 'fur_tuft') {
      const bend = (opts.bend_deg !== undefined ? +opts.bend_deg : 22) * DEG;
      obj = createLoft({
        name: opts.name, group: opts.group, material: opts.material,
        studded: opts.studded, double_sided: opts.double_sided, flat_shaded: opts.flat_shaded, sides: 4,
        sections: [
          { pos: [0, 0, 0], rx: sx * 0.5, ry: szz * 0.5, rot: 45, color: colBot },
          { pos: [0, sy * 0.42, Math.sin(bend) * sy * 0.25], rx: sx * 0.4, ry: szz * 0.32, rot: 45, color: colBase },
          { pos: [0, sy * 0.78, Math.sin(bend) * sy * 0.65], rx: sx * 0.18, ry: szz * 0.14, rot: 45, color: colTop },
          { pos: [0, sy, Math.sin(bend) * sy * 1.0], rx: 0.012, ry: 0.012, rot: 45, color: colTop },
        ],
      });
    } else if (shape === 'ear') {
      const colInner = opts.color_inner ? parseColor(opts.color_inner, [0.9, 0.22, 0.28]) : [0.9, 0.22, 0.28];
      const outer = createLoft({
        name: opts.name, group: opts.group, material: opts.material,
        studded: opts.studded, double_sided: opts.double_sided, flat_shaded: opts.flat_shaded, sides: 4,
        sections: [
          { pos: [0, 0, 0], rx: sx * 0.5, ry: szz * 0.5, rot: 45, color: colBot },
          { pos: [0, sy * 0.52, szz * 0.08], rx: sx * 0.36, ry: szz * 0.34, rot: 45, color: colBase },
          { pos: [0, sy, szz * 0.16], rx: 0.025, ry: 0.025, rot: 45, color: colTop },
        ],
      });
      const inner = createLoft({
        name: (opts.name || 'Ear') + '_Inner', group: opts.group, material: opts.material,
        studded: false, double_sided: opts.double_sided, flat_shaded: opts.flat_shaded, sides: 4,
        sections: [
          { pos: [0, sy * 0.12, szz * 0.22], rx: sx * 0.27, ry: szz * 0.22, rot: 45, color: colInner },
          { pos: [0, sy * 0.50, szz * 0.25], rx: sx * 0.18, ry: szz * 0.14, rot: 45, color: colInner },
          { pos: [0, sy * 0.80, szz * 0.26], rx: 0.018, ry: 0.018, rot: 45, color: colInner },
        ],
      });
      obj = mergeObjects([outer, inner], opts.name, opts.group);
      obj.material = normalizeMatName(opts.material);
      obj.studded = !!opts.studded;
      obj.doubleSided = !!(opts.double_sided || opts.doubleSided);
    } else if (shape === 'ruff' || shape === 'spike_ring') {
      const count = clamp(Math.round(opts.count || 8), 4, 20);
      const rad = opts.radius !== undefined ? Math.max(0.05, +opts.radius) : Math.max(0.15, sx * 0.45);
      const spLen = Math.max(0.1, +(opts.spike_len !== undefined ? opts.spike_len : sy));
      const spW = Math.max(0.08, rad * (2.6 / count) * 1.45);
      const spD = Math.max(0.08, szz * 0.35);
      const tilt = opts.tilt_deg !== undefined ? +opts.tilt_deg : 42;
      const tipCol = opts.color_tip ? parseColor(opts.color_tip, colTop) : colTop;
      const tufts = [];
      for (let i = 0; i < count; i++) {
        const angDeg = (i / count) * 360;
        const angRad = angDeg * DEG;
        const t = createPrimitive({
          name: 't_' + i, group: opts.group, shape: 'fur_tuft',
          size: [spW, spLen, spD],
          color: colBase, color_top: tipCol, color_bottom: colBot,
          bend_deg: 24,
          rot: [tilt, angDeg, 0],
          pos: [Math.sin(angRad) * rad, 0, Math.cos(angRad) * rad],
          material: opts.material, studded: opts.studded, flat_shaded: opts.flat_shaded,
        });
        tufts.push(t);
      }
      obj = mergeObjects(tufts, opts.name, opts.group);
      obj.material = normalizeMatName(opts.material);
      obj.studded = !!opts.studded;
      obj.doubleSided = !!(opts.double_sided || opts.doubleSided);
    } else if (shape === 'eye_emblem') {
      const matName = opts.material || 'Neon';
      obj = createLoft({
        name: opts.name, group: opts.group, material: matName,
        studded: false, double_sided: opts.double_sided, flat_shaded: true, sides: 4,
        sections: [
          { pos: [0, 0, -szz * 0.5], rx: 0.012, ry: 0.012, rot: 45, color: colBot },
          { pos: [0, 0, 0], rx: sx * 0.5, ry: sy * 0.5, rot: 45, color: colBase },
          { pos: [0, 0, szz * 0.5], rx: 0.012, ry: 0.012, rot: 45, color: colTop },
        ],
      });
    } else {
      throw new Error('Shape primitif tidak dikenal: ' + shape);
    }
    if (opts.double_sided !== undefined) obj.doubleSided = !!opts.double_sided;

    if (opts.bend_deg && shape !== 'claw' && shape !== 'fur_tuft') {
      bendObject(obj, opts.bend_axis || 'y', opts.bend_toward || 'z', +opts.bend_deg);
    }
    if (opts.pos || opts.rot) {
      transformPositions(obj, v3(opts.pos), opts.rot ? v3(opts.rot) : null, null, null);
    }
    return obj;
  }

  // ---------- 3. Custom Polygonal Mesh (vertices + faces) ----------
  function createCustomMesh(opts) {
    opts = opts || {};
    const verts = opts.vertices || [];
    const faces = opts.faces || [];
    if (!verts.length || !faces.length) throw new Error('poly_mesh butuh vertices dan faces');
    const baseCol = parseColor(opts.color, [0.95, 0.96, 0.98]);
    const pos = [];
    const col = [];
    const idx = [];
    const useFaceColors = Array.isArray(opts.face_colors);
    if (useFaceColors) {
      for (let f = 0; f < faces.length; f++) {
        const fc = faces[f];
        if (!fc || fc.length < 3) continue;
        const c = parseColor(opts.face_colors[f], baseCol);
        const start = (pos.length / 3) | 0;
        for (let k = 0; k < fc.length; k++) {
          const vp = verts[fc[k]];
          pos.push(+vp[0], +vp[1], +vp[2]);
          col.push(c[0], c[1], c[2]);
        }
        for (let k = 1; k < fc.length - 1; k++) idx.push(start, start + k, start + k + 1);
      }
    } else {
      const vCols = Array.isArray(opts.vertex_colors) ? opts.vertex_colors : null;
      for (let i = 0; i < verts.length; i++) {
        pos.push(+verts[i][0], +verts[i][1], +verts[i][2]);
        const c = vCols && vCols[i] ? parseColor(vCols[i], baseCol) : baseCol;
        col.push(c[0], c[1], c[2]);
      }
      for (let f = 0; f < faces.length; f++) {
        const fc = faces[f];
        if (!fc || fc.length < 3) continue;
        for (let k = 1; k < fc.length - 1; k++) idx.push(fc[0], fc[k], fc[k + 1]);
      }
    }
    const obj = buildPolyObject(opts, pos, col, idx);
    if (opts.pos || opts.rot || opts.scale) {
      transformPositions(obj, opts.pos ? v3(opts.pos) : null, opts.rot ? v3(opts.rot) : null, opts.scale || null, null);
    }
    return obj;
  }

  // ---------- 4. Deformers & Polygonal Editors ----------
  function bendObject(obj, axis, toward, angleDeg) {
    const b = getObjectBounds(obj);
    if (!b || Math.abs(angleDeg) < 0.1) return obj;
    const ai = axisIndex(axis);
    const ti = axisIndex(toward === axis ? (ai === 1 ? 'z' : 'y') : toward);
    const mn = b.min[ai], span = Math.max(0.01, b.size[ai]);
    const theta = angleDeg * DEG;
    const R = span / theta;
    const p = obj.positions;
    for (let i = 0; i < p.length; i += 3) {
      const u = (p[i + ai] - mn) / span;
      const ang = u * theta;
      const d = p[i + ti] - b.center[ti];
      const rad = R - d;
      p[i + ai] = mn + Math.sin(ang) * rad;
      p[i + ti] = b.center[ti] + (R - Math.cos(ang) * rad);
    }
    return computeNormalsAndUVs(obj);
  }

  function taperObject(obj, axis, startScale, endScale) {
    const b = getObjectBounds(obj);
    if (!b) return obj;
    const ai = axisIndex(axis);
    const mn = b.min[ai], span = Math.max(0.01, b.size[ai]);
    const s0 = startScale !== undefined ? +startScale : 1;
    const s1 = endScale !== undefined ? +endScale : 0.4;
    const p = obj.positions;
    for (let i = 0; i < p.length; i += 3) {
      const t = clamp((p[i + ai] - mn) / span, 0, 1);
      const sc = lerp(s0, s1, t);
      for (let k = 0; k < 3; k++) {
        if (k !== ai) p[i + k] = b.center[k] + (p[i + k] - b.center[k]) * sc;
      }
    }
    return computeNormalsAndUVs(obj);
  }

  function twistObject(obj, axis, angleDeg) {
    const b = getObjectBounds(obj);
    if (!b || Math.abs(angleDeg) < 0.1) return obj;
    const ai = axisIndex(axis);
    const mn = b.min[ai], span = Math.max(0.01, b.size[ai]);
    const a1 = (ai + 1) % 3, a2 = (ai + 2) % 3;
    const p = obj.positions;
    for (let i = 0; i < p.length; i += 3) {
      const t = (p[i + ai] - mn) / span;
      const ang = t * angleDeg * DEG;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const dx = p[i + a1] - b.center[a1], dy = p[i + a2] - b.center[a2];
      p[i + a1] = b.center[a1] + dx * ca - dy * sa;
      p[i + a2] = b.center[a2] + dx * sa + dy * ca;
    }
    return computeNormalsAndUVs(obj);
  }

  function extrudeObject(obj, opts) {
    const dist = opts.distance !== undefined ? +opts.distance : 0.4;
    const sc = opts.scale !== undefined ? +opts.scale : 1.0;
    const dirMap = { '+x': [1,0,0], '-x': [-1,0,0], '+y': [0,1,0], '-y': [0,-1,0], '+z': [0,0,1], '-z': [0,0,-1] };
    const wantDir = opts.dir ? dirMap[String(opts.dir).toLowerCase()] : null;
    const wantSet = Array.isArray(opts.face_indices) ? new Set(opts.face_indices) : null;
    const newCol = opts.color ? parseColor(opts.color) : null;

    const p = Array.from(obj.positions);
    const c = Array.from(obj.colors);
    const idx = Array.from(obj.indices);
    const triCount = (idx.length / 3) | 0;
    for (let t = 0; t < triCount; t++) {
      const a = idx[t * 3], b = idx[t * 3 + 1], d = idx[t * 3 + 2];
      const pa = [p[a*3], p[a*3+1], p[a*3+2]];
      const pb = [p[b*3], p[b*3+1], p[b*3+2]];
      const pd = [p[d*3], p[d*3+1], p[d*3+2]];
      const fn = norm3(cross3(sub3(pb, pa), sub3(pd, pa)));
      const match = wantSet ? wantSet.has(t) : (wantDir ? dot3(fn, wantDir) > 0.55 : false);
      if (!match) continue;
      const ctr = mul3(add3(add3(pa, pb), pd), 1 / 3);
      const off = opts.offset ? v3(opts.offset) : mul3(fn, dist);
      const extruded = [pa, pb, pd].map(pt => add3(add3(ctr, mul3(sub3(pt, ctr), sc)), off));
      const base = (p.length / 3) | 0;
      const ec = newCol || [c[a*3], c[a*3+1], c[a*3+2]];
      for (let k = 0; k < 3; k++) {
        p.push(extruded[k][0], extruded[k][1], extruded[k][2]);
        c.push(ec[0], ec[1], ec[2]);
      }
      // Replace original cap with extruded cap + 3 side quads
      idx[t * 3] = base; idx[t * 3 + 1] = base + 1; idx[t * 3 + 2] = base + 2;
      idx.push(a, b, base + 1, a, base + 1, base);
      idx.push(b, d, base + 2, b, base + 2, base + 1);
      idx.push(d, a, base, d, base, base + 2);
    }
    obj.positions = new Float32Array(p);
    obj.colors = new Float32Array(c);
    obj.indices = new Uint32Array(idx);
    return computeNormalsAndUVs(obj);
  }

  function subdivideObject(obj, levels) {
    const lv = clamp(Math.round(levels || 1), 1, 2);
    for (let s = 0; s < lv; s++) {
      const triCount = (obj.indices.length / 3) | 0;
      if (triCount * 4 > MAX_OBJECT_TRIS) break;
      const p = obj.positions, c = obj.colors, idx = obj.indices;
      const np = new Float32Array(triCount * 18);
      const nc = new Float32Array(triCount * 18);
      const ni = new Uint32Array(triCount * 12);
      const setV = (vi, x, y, z, r, g, b) => {
        np[vi*3]=x; np[vi*3+1]=y; np[vi*3+2]=z;
        nc[vi*3]=r; nc[vi*3+1]=g; nc[vi*3+2]=b;
      };
      for (let t = 0; t < triCount; t++) {
        const a = idx[t*3]*3, b = idx[t*3+1]*3, d = idx[t*3+2]*3;
        const vb = t * 6;
        setV(vb, p[a], p[a+1], p[a+2], c[a], c[a+1], c[a+2]);
        setV(vb+1, p[b], p[b+1], p[b+2], c[b], c[b+1], c[b+2]);
        setV(vb+2, p[d], p[d+1], p[d+2], c[d], c[d+1], c[d+2]);
        setV(vb+3, (p[a]+p[b])*0.5, (p[a+1]+p[b+1])*0.5, (p[a+2]+p[b+2])*0.5, (c[a]+c[b])*0.5, (c[a+1]+c[b+1])*0.5, (c[a+2]+c[b+2])*0.5);
        setV(vb+4, (p[b]+p[d])*0.5, (p[b+1]+p[d+1])*0.5, (p[b+2]+p[d+2])*0.5, (c[b]+c[d])*0.5, (c[b+1]+c[d+1])*0.5, (c[b+2]+c[d+2])*0.5);
        setV(vb+5, (p[d]+p[a])*0.5, (p[d+1]+p[a+1])*0.5, (p[d+2]+p[a+2])*0.5, (c[d]+c[a])*0.5, (c[d+1]+c[a+1])*0.5, (c[d+2]+c[a+2])*0.5);
        const o = t * 12;
        ni[o]=vb; ni[o+1]=vb+3; ni[o+2]=vb+5;
        ni[o+3]=vb+3; ni[o+4]=vb+1; ni[o+5]=vb+4;
        ni[o+6]=vb+5; ni[o+7]=vb+4; ni[o+8]=vb+2;
        ni[o+9]=vb+3; ni[o+10]=vb+4; ni[o+11]=vb+5;
      }
      obj.positions = np; obj.colors = nc; obj.indices = ni;
    }
    return computeNormalsAndUVs(obj);
  }

  // Crisp per-face / per-vertex color zone painter (supports sharp flame zig-zag markings & gradients!)
  function paintZones(obj, zones) {
    if (!Array.isArray(zones) || !zones.length) return obj;
    if (zones.some(z => z && z.split_boundary)) {
      subdivideObject(obj, 1);
    }
    const p = obj.positions, c = obj.colors, idx = obj.indices;
    const vCount = (p.length / 3) | 0;
    const triCount = (idx.length / 3) | 0;

    function testZone(z, x, y, zc) {
      const type = String(z.type || 'solid').toLowerCase();
      if (type === 'solid') return true;
      if (type === 'sphere') {
        const ctr = v3(z.center);
        const r = Math.max(0.01, +z.radius || 0.5);
        return Math.hypot(x - ctr[0], y - ctr[1], zc - ctr[2]) <= r;
      }
      if (type === 'box') {
        const mn = v3(z.min, [-1e9, -1e9, -1e9]), mx = v3(z.max, [1e9, 1e9, 1e9]);
        return x >= mn[0] && x <= mx[0] && y >= mn[1] && y <= mx[1] && zc >= mn[2] && zc <= mx[2];
      }
      if (type === 'plane') {
        const ai = axisIndex(z.axis || 'y');
        const zi = axisIndex(z.zigzag_axis || (ai === 1 ? 'x' : 'y'));
        const pt = [x, y, zc];
        const zAmp = +z.zigzag_amp || 0;
        const zFreq = +z.zigzag_freq || 3.0;
        const val = pt[ai] + (zAmp ? Math.sin(pt[zi] * zFreq) * zAmp : 0);
        const hasMin = z.min !== undefined, hasMax = z.max !== undefined;
        return (!hasMin || val >= +z.min) && (!hasMax || val <= +z.max);
      }
      if (type === 'stripe') {
        const ai = axisIndex(z.axis || 'y');
        const pt = [x, y, zc];
        const pos = +z.pos || 0, hw = (+z.width || 0.3) * 0.5;
        return Math.abs(pt[ai] - pos) <= hw;
      }
      return false;
    }

    for (let zIdx = 0; zIdx < zones.length; zIdx++) {
      const z = zones[zIdx];
      if (!z) continue;
      const type = String(z.type || 'solid').toLowerCase();
      if (type === 'gradient') {
        const ai = axisIndex(z.axis || 'y');
        const b = getObjectBounds(obj);
        const mn = z.min !== undefined ? +z.min : (b ? b.min[ai] : 0);
        const mx = z.max !== undefined ? +z.max : (b ? b.max[ai] : 1);
        const span = Math.max(1e-4, mx - mn);
        const c0 = parseColor(z.color_start || z.color_bottom || z.color, [1, 1, 1]);
        const c1 = parseColor(z.color_end || z.color_top || z.color, [1, 0.2, 0.2]);
        for (let i = 0; i < vCount; i++) {
          const i3 = i * 3;
          const t = clamp((p[i3 + ai] - mn) / span, 0, 1);
          c[i3] = lerp(c0[0], c1[0], t);
          c[i3 + 1] = lerp(c0[1], c1[1], t);
          c[i3 + 2] = lerp(c0[2], c1[2], t);
        }
        continue;
      }
      const col = parseColor(z.color, [1, 1, 1]);
      const crisp = obj.flatShaded && z.crisp !== false && !(type === 'sphere' && (+z.falloff || 0) > 0);
      if (crisp) {
        for (let t = 0; t < triCount; t++) {
          const ia = idx[t * 3] * 3, ib = idx[t * 3 + 1] * 3, ic = idx[t * 3 + 2] * 3;
          const mx = (p[ia] + p[ib] + p[ic]) / 3;
          const my = (p[ia + 1] + p[ib + 1] + p[ic + 1]) / 3;
          const mz = (p[ia + 2] + p[ib + 2] + p[ic + 2]) / 3;
          if (testZone(z, mx, my, mz)) {
            c[ia] = col[0]; c[ia + 1] = col[1]; c[ia + 2] = col[2];
            c[ib] = col[0]; c[ib + 1] = col[1]; c[ib + 2] = col[2];
            c[ic] = col[0]; c[ic + 1] = col[1]; c[ic + 2] = col[2];
          }
        }
      } else if (type === 'sphere') {
        const ctr = v3(z.center);
        const r = Math.max(0.01, +z.radius || 0.5);
        const fall = clamp(+z.falloff || 0, 0, 1);
        for (let i = 0; i < vCount; i++) {
          const i3 = i * 3;
          const d = Math.hypot(p[i3] - ctr[0], p[i3 + 1] - ctr[1], p[i3 + 2] - ctr[2]);
          if (d <= r) {
            const w = fall > 0 ? clamp(1 - (d - r * (1 - fall)) / Math.max(1e-4, r * fall), 0, 1) : 1;
            c[i3] = lerp(c[i3], col[0], w); c[i3 + 1] = lerp(c[i3 + 1], col[1], w); c[i3 + 2] = lerp(c[i3 + 2], col[2], w);
          }
        }
      } else {
        for (let i = 0; i < vCount; i++) {
          const i3 = i * 3;
          if (testZone(z, p[i3], p[i3 + 1], p[i3 + 2])) {
            c[i3] = col[0]; c[i3 + 1] = col[1]; c[i3 + 2] = col[2];
          }
        }
      }
    }
    return obj;
  }

  // ---------- Meshy-AI Style Topology Operators (Welded for Flat-Shaded Meshes) ----------
  function weldVerticesMap(pos) {
    const vCount = (pos.length / 3) | 0;
    const keyToGroup = new Map();
    const groups = [];
    const vertGroup = new Int32Array(vCount);
    for (let i = 0; i < vCount; i++) {
      const i3 = i * 3;
      const k = Math.round(pos[i3] * 10000) + ',' + Math.round(pos[i3 + 1] * 10000) + ',' + Math.round(pos[i3 + 2] * 10000);
      let gid = keyToGroup.get(k);
      if (gid === undefined) {
        gid = groups.length;
        keyToGroup.set(k, gid);
        groups.push([i]);
      } else {
        groups[gid].push(i);
      }
      vertGroup[i] = gid;
    }
    return { groups, vertGroup };
  }

  function smoothTopologyObject(obj, iterations, strength, pullNormal) {
    const iters = clamp(Math.round(iterations || 2), 1, 5);
    const lam = clamp(+strength || 0.35, 0.05, 0.6);
    const mu = -lam * 1.03;
    const { groups, vertGroup } = weldVerticesMap(obj.positions);
    const gCount = groups.length;
    if (gCount < 4) return obj;
    const adj = Array.from({ length: gCount }, () => new Set());
    const idx = obj.indices;
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const a = vertGroup[idx[t]], b = vertGroup[idx[t + 1]], d = vertGroup[idx[t + 2]];
      if (a !== b) { adj[a].add(b); adj[b].add(a); }
      if (b !== d) { adj[b].add(d); adj[d].add(b); }
      if (d !== a) { adj[d].add(a); adj[a].add(d); }
    }
    const gPos = new Float32Array(gCount * 3);
    const tmp = new Float32Array(gCount * 3);
    for (let g = 0; g < gCount; g++) {
      const vi = groups[g][0] * 3;
      gPos[g * 3] = obj.positions[vi]; gPos[g * 3 + 1] = obj.positions[vi + 1]; gPos[g * 3 + 2] = obj.positions[vi + 2];
    }
    const stepPass = factor => {
      for (let g = 0; g < gCount; g++) {
        const nb = adj[g];
        if (!nb.size) { tmp[g*3]=gPos[g*3]; tmp[g*3+1]=gPos[g*3+1]; tmp[g*3+2]=gPos[g*3+2]; continue; }
        let sx = 0, sy = 0, sz = 0;
        for (const n of nb) { sx += gPos[n*3]; sy += gPos[n*3+1]; sz += gPos[n*3+2]; }
        const inv = 1 / nb.size;
        tmp[g*3] = gPos[g*3] + (sx * inv - gPos[g*3]) * factor;
        tmp[g*3+1] = gPos[g*3+1] + (sy * inv - gPos[g*3+1]) * factor;
        tmp[g*3+2] = gPos[g*3+2] + (sz * inv - gPos[g*3+2]) * factor;
      }
      gPos.set(tmp);
    };
    for (let it = 0; it < iters; it++) {
      stepPass(lam);
      if (!pullNormal) stepPass(mu);
    }
    for (let g = 0; g < gCount; g++) {
      const x = gPos[g*3], y = gPos[g*3+1], z = gPos[g*3+2];
      for (const vi of groups[g]) {
        obj.positions[vi*3] = x; obj.positions[vi*3+1] = y; obj.positions[vi*3+2] = z;
      }
    }
    ensureOutwardWinding(obj);
    return computeNormalsAndUVs(obj);
  }

  function bevelObject(obj, amount) {
    const amt = clamp(+amount || 0.08, 0.01, 0.35);
    const triCount = (obj.indices.length / 3) | 0;
    if (triCount * 4 <= MAX_OBJECT_TRIS) {
      subdivideObject(obj, 1);
    }
    return smoothTopologyObject(obj, 1, amt * 1.4, true);
  }

  function insetObject(obj, opts) {
    const insetF = clamp(opts.inset !== undefined ? +opts.inset : 0.28, 0.05, 0.85);
    const depth = opts.depth !== undefined ? +opts.depth : -0.05;
    const sc = 1 - insetF;
    const dirMap = { '+x': [1,0,0], '-x': [-1,0,0], '+y': [0,1,0], '-y': [0,-1,0], '+z': [0,0,1], '-z': [0,0,-1] };
    const wantDir = opts.dir ? dirMap[String(opts.dir).toLowerCase()] : null;
    const wantSet = Array.isArray(opts.face_indices) ? new Set(opts.face_indices) : null;
    const newCol = opts.color ? parseColor(opts.color) : null;
    const p = Array.from(obj.positions);
    const c = Array.from(obj.colors);
    const idx = Array.from(obj.indices);
    const triCount = (idx.length / 3) | 0;
    for (let t = 0; t < triCount; t++) {
      const a = idx[t * 3], b = idx[t * 3 + 1], d = idx[t * 3 + 2];
      const pa = [p[a*3], p[a*3+1], p[a*3+2]];
      const pb = [p[b*3], p[b*3+1], p[b*3+2]];
      const pd = [p[d*3], p[d*3+1], p[d*3+2]];
      const fn = norm3(cross3(sub3(pb, pa), sub3(pd, pa)));
      const match = wantSet ? wantSet.has(t) : (wantDir ? dot3(fn, wantDir) > 0.55 : false);
      if (!match) continue;
      const ctr = mul3(add3(add3(pa, pb), pd), 1 / 3);
      const off = mul3(fn, depth);
      const inner = [pa, pb, pd].map(pt => add3(add3(ctr, mul3(sub3(pt, ctr), sc)), off));
      const base = (p.length / 3) | 0;
      const ec = newCol || [c[a*3], c[a*3+1], c[a*3+2]];
      for (let k = 0; k < 3; k++) {
        p.push(inner[k][0], inner[k][1], inner[k][2]);
        c.push(ec[0], ec[1], ec[2]);
      }
      idx[t * 3] = base; idx[t * 3 + 1] = base + 1; idx[t * 3 + 2] = base + 2;
      idx.push(a, b, base + 1, a, base + 1, base);
      idx.push(b, d, base + 2, b, base + 2, base + 1);
      idx.push(d, a, base, d, base, base + 2);
    }
    obj.positions = new Float32Array(p);
    obj.colors = new Float32Array(c);
    obj.indices = new Uint32Array(idx);
    ensureOutwardWinding(obj);
    return computeNormalsAndUVs(obj);
  }

  function decimateObject(obj, opts) {
    const srcPos = obj.positions, srcCol = obj.colors, srcIdx = obj.indices;
    const origTris = (srcIdx.length / 3) | 0;
    if (origTris <= 12) return obj;
    const targetTris = opts.target_tris
      ? Math.max(12, Math.round(+opts.target_tris))
      : Math.max(12, Math.round(origTris * clamp(+opts.ratio || 0.65, 0.15, 0.95)));
    if (targetTris >= origTris) return obj;
    const b = getObjectBounds(obj);
    if (!b) return obj;
    const maxSpan = Math.max(0.01, b.size[0], b.size[1], b.size[2]);

    function clusterAt(cellSize) {
      const inv = 1 / Math.max(1e-5, cellSize);
      const cellMap = new Map();
      const sums = [];
      const vMap = new Int32Array((srcPos.length / 3) | 0);
      for (let i = 0; i < vMap.length; i++) {
        const i3 = i * 3;
        const cx = Math.floor((srcPos[i3] - b.min[0]) * inv);
        const cy = Math.floor((srcPos[i3 + 1] - b.min[1]) * inv);
        const cz = Math.floor((srcPos[i3 + 2] - b.min[2]) * inv);
        const key = cx + ',' + cy + ',' + cz;
        let id = cellMap.get(key);
        if (id === undefined) {
          id = sums.length;
          cellMap.set(key, id);
          sums.push([srcPos[i3], srcPos[i3+1], srcPos[i3+2], srcCol[i3], srcCol[i3+1], srcCol[i3+2], 1]);
        } else {
          const s = sums[id];
          s[0] += srcPos[i3]; s[1] += srcPos[i3+1]; s[2] += srcPos[i3+2];
          s[3] += srcCol[i3]; s[4] += srcCol[i3+1]; s[5] += srcCol[i3+2]; s[6]++;
        }
        vMap[i] = id;
      }
      const newIdx = [];
      for (let t = 0; t + 2 < srcIdx.length; t += 3) {
        const a = vMap[srcIdx[t]], b0 = vMap[srcIdx[t+1]], c0 = vMap[srcIdx[t+2]];
        if (a !== b0 && b0 !== c0 && c0 !== a) newIdx.push(a, b0, c0);
      }
      return { sums, newIdx };
    }

    let lo = maxSpan * 0.005, hi = maxSpan * 0.45, best = null;
    for (let it = 0; it < 12; it++) {
      const mid = (lo + hi) * 0.5;
      const res = clusterAt(mid);
      const tc = (res.newIdx.length / 3) | 0;
      if (tc >= 8 && (!best || Math.abs(tc - targetTris) < Math.abs(best.tc - targetTris))) {
        best = { sums: res.sums, newIdx: res.newIdx, tc };
      }
      if (tc > targetTris) lo = mid;
      else hi = mid;
    }
    if (!best || best.tc >= origTris || best.tc < 4) return obj;
    const np = new Float32Array(best.sums.length * 3);
    const nc = new Float32Array(best.sums.length * 3);
    for (let i = 0; i < best.sums.length; i++) {
      const s = best.sums[i], inv = 1 / s[6];
      np[i*3] = s[0]*inv; np[i*3+1] = s[1]*inv; np[i*3+2] = s[2]*inv;
      nc[i*3] = s[3]*inv; nc[i*3+1] = s[4]*inv; nc[i*3+2] = s[5]*inv;
    }
    obj.positions = np;
    obj.colors = nc;
    obj.indices = new Uint32Array(best.newIdx);
    ensureOutwardWinding(obj);
    return computeNormalsAndUVs(obj);
  }

  function attachObjectTo(obj, anchor, side, embed) {
    const ba = getObjectBounds(anchor), bo = getObjectBounds(obj);
    if (!ba || !bo) return obj;
    const emb = embed !== undefined ? +embed : 0.12;
    let s = String(side || 'nearest').toLowerCase();
    if (s === 'nearest') {
      const dx = bo.center[0] - ba.center[0];
      const dy = bo.center[1] - ba.center[1];
      const dz = bo.center[2] - ba.center[2];
      const ax = Math.abs(dx) / Math.max(0.05, ba.size[0] + bo.size[0]);
      const ay = Math.abs(dy) / Math.max(0.05, ba.size[1] + bo.size[1]);
      const az = Math.abs(dz) / Math.max(0.05, ba.size[2] + bo.size[2]);
      if (ay >= ax && ay >= az) s = dy >= 0 ? '+y' : '-y';
      else if (az >= ax) s = dz >= 0 ? '+z' : '-z';
      else s = dx >= 0 ? '+x' : '-x';
    }
    const shift = [0, 0, 0];
    if (s === '+y') shift[1] = (ba.max[1] - bo.min[1]) - emb;
    else if (s === '-y') shift[1] = (ba.min[1] - bo.max[1]) + emb;
    else if (s === '+x') shift[0] = (ba.max[0] - bo.min[0]) - emb;
    else if (s === '-x') shift[0] = (ba.min[0] - bo.max[0]) + emb;
    else if (s === '+z') shift[2] = (ba.max[2] - bo.min[2]) - emb;
    else if (s === '-z') shift[2] = (ba.min[2] - bo.max[2]) + emb;
    return transformPositions(obj, shift, null, null, null);
  }

  function mergeObjects(list, newName, group) {
    if (!list.length) throw new Error('Tidak ada objek untuk di-merge');
    let totalV = 0, totalI = 0;
    for (const o of list) { totalV += (o.positions.length / 3) | 0; totalI += o.indices.length; }
    const pos = new Float32Array(totalV * 3);
    const col = new Float32Array(totalV * 3);
    const idx = new Uint32Array(totalI);
    let vo = 0, io = 0;
    for (const o of list) {
      pos.set(o.positions, vo * 3);
      col.set(o.colors, vo * 3);
      for (let k = 0; k < o.indices.length; k++) idx[io + k] = o.indices[k] + vo;
      vo += (o.positions.length / 3) | 0;
      io += o.indices.length;
    }
    return buildPolyObject({
      name: newName || list[0].name,
      group: group || list[0].group,
      material: list[0].material,
      studded: list[0].studded,
      double_sided: list.some(o => o.doubleSided),
      flat_shaded: list[0].flatShaded,
    }, pos, col, idx);
  }

  function editObject(objectsMap, opts) {
    opts = opts || {};
    const op = String(opts.op || '').toLowerCase();
    if (op === 'delete') {
      const targets = Array.isArray(opts.names) ? opts.names : (opts.name ? [opts.name] : []);
      const removed = [];
      for (const n of targets) { if (objectsMap.delete(n)) removed.push(n); }
      return { ok: true, deleted: removed };
    }
    if (op === 'merge') {
      let list = [];
      if (Array.isArray(opts.names) && opts.names.length) {
        list = opts.names.map(n => objectsMap.get(n)).filter(Boolean);
      } else if (opts.group) {
        for (const o of objectsMap.values()) if (o.group === opts.group) list.push(o);
      }
      if (!list.length) throw new Error('Objek untuk merge tidak ditemukan');
      const mName = opts.new_name || opts.name || (list[0].group + '_Merged');
      const merged = mergeObjects(list, mName, opts.group || list[0].group);
      if (opts.keep_originals !== true) { for (const o of list) objectsMap.delete(o.name); }
      objectsMap.set(merged.name, merged);
      return { ok: true, object: summarizeObj(merged) };
    }
    const target = objectsMap.get(opts.name);
    if (!target) throw new Error('Objek modular tidak ditemukan: ' + opts.name);

    if (op === 'transform') {
      transformPositions(target, opts.pos ? v3(opts.pos) : null, opts.rot ? v3(opts.rot) : null, opts.scale || null, opts.pivot ? v3(opts.pivot) : null);
    } else if (op === 'bend') {
      bendObject(target, opts.axis || 'y', opts.toward || 'z', +opts.angle || 0);
    } else if (op === 'taper') {
      taperObject(target, opts.axis || 'y', opts.start_scale, opts.end_scale);
    } else if (op === 'twist') {
      twistObject(target, opts.axis || 'y', +opts.angle || 0);
    } else if (op === 'extrude') {
      extrudeObject(target, opts);
    } else if (op === 'inset') {
      insetObject(target, opts);
    } else if (op === 'bevel') {
      bevelObject(target, opts.amount);
    } else if (op === 'decimate') {
      decimateObject(target, opts);
    } else if (op === 'smooth_topology') {
      smoothTopologyObject(target, opts.iterations, opts.strength, false);
    } else if (op === 'attach_to') {
      const anchorName = opts.target || opts.to;
      const anchor = objectsMap.get(anchorName);
      if (!anchor) throw new Error('Anchor attach_to tidak ditemukan: ' + anchorName);
      attachObjectTo(target, anchor, opts.side, opts.embed);
    } else if (op === 'fix_normals') {
      ensureOutwardWinding(target);
      computeNormalsAndUVs(target);
    } else if (op === 'subdivide') {
      subdivideObject(target, opts.levels || 1);
    } else if (op === 'paint_zones') {
      paintZones(target, opts.zones || []);
    } else if (op === 'set_material') {
      if (opts.material !== undefined) target.material = normalizeMatName(opts.material);
      if (opts.studded !== undefined) target.studded = !!opts.studded;
      if (opts.double_sided !== undefined) target.doubleSided = !!opts.double_sided;
      if (opts.flat_shaded !== undefined) {
        target.flatShaded = !!opts.flat_shaded;
        computeNormalsAndUVs(target);
      }
      if (opts.group) target.group = safeName(opts.group, target.group);
    } else if (op === 'duplicate') {
      if (opts.radial_array) {
        const ra = opts.radial_array;
        const cnt = clamp(Math.round(ra.count || 3), 2, 24);
        const spanDeg = ra.angle_span !== undefined ? +ra.angle_span : 120;
        const ctr = ra.center ? v3(ra.center) : [0, 0, 0];
        const ai = axisIndex(ra.axis || 'y');
        const created = [];
        for (let i = 0; i < cnt; i++) {
          const t = cnt > 1 ? i / (cnt - 1) - 0.5 : 0;
          const ang = t * spanDeg;
          const rot = [0, 0, 0];
          rot[ai] = ang;
          if (ra.fan_spread) {
            const pitchAx = ai === 2 ? 0 : 2;
            rot[pitchAx] = Math.abs(t) * (+ra.fan_spread);
          }
          let sc = 1;
          if (Array.isArray(ra.scale_curve) && ra.scale_curve.length >= 2) {
            const f = 1 - Math.abs(t) * 2;
            sc = lerp(+ra.scale_curve[1], +ra.scale_curve[0], f);
          }
          const dupName = (opts.prefix || target.name) + '_' + (i + 1);
          const d = cloneObject(target, dupName);
          transformPositions(d, opts.offset ? v3(opts.offset) : null, rot, [sc, sc, sc], ctr);
          objectsMap.set(d.name, d);
          created.push(d.name);
        }
        return { ok: true, created };
      } else {
        const dName = opts.new_name || (target.name + '_Copy');
        const d = opts.mirror_x ? mirrorObjectX(target, dName) : cloneObject(target, dName);
        if (opts.pos || opts.offset || opts.rot || opts.scale) {
          transformPositions(d, opts.offset ? v3(opts.offset) : (opts.pos ? v3(opts.pos) : null), opts.rot ? v3(opts.rot) : null, opts.scale || null, null);
        }
        objectsMap.set(d.name, d);
        return { ok: true, object: summarizeObj(d) };
      }
    } else {
      throw new Error('Operasi poly_edit tidak dikenal: ' + op);
    }
    return { ok: true, object: summarizeObj(target) };
  }

  // ---------- 5. Controlled Surface Detail Sculpting (clamped per component) ----------
  function sculptDetail(obj, strokes) {
    if (!obj) throw new Error('Objek tidak ditemukan');
    if (!Array.isArray(strokes) || !strokes.length) return { ok: true, affected: 0 };
    const p = obj.positions, n = obj.normals, c = obj.colors;
    const vCount = (p.length / 3) | 0;
    let total = 0;
    for (const s of strokes) {
      const brush = String(s.brush || 'raise').toLowerCase();
      const ctr = v3(s.center);
      const rad = Math.max(0.05, +s.radius || 0.5);
      // Clamped strength so sculpting refines details without mutating silhouette
      const str = clamp(+s.strength || 0.15, 0.01, 0.35);
      const col = brush === 'paint' ? parseColor(s.color, [1, 0.2, 0.25]) : null;
      const centers = s.mirror_x ? [ctr, [-ctr[0], ctr[1], ctr[2]]] : [ctr];
      for (const cc of centers) {
        for (let i = 0; i < vCount; i++) {
          const i3 = i * 3;
          const dx = p[i3] - cc[0], dy = p[i3 + 1] - cc[1], dz = p[i3 + 2] - cc[2];
          const d = Math.hypot(dx, dy, dz);
          if (d >= rad) continue;
          const q = 1 - d / rad;
          const fall = q * q * (3 - 2 * q);
          total++;
          if (brush === 'raise') {
            p[i3] += n[i3] * fall * str * 0.25;
            p[i3 + 1] += n[i3 + 1] * fall * str * 0.25;
            p[i3 + 2] += n[i3 + 2] * fall * str * 0.25;
          } else if (brush === 'indent' || brush === 'crease') {
            p[i3] -= n[i3] * fall * str * 0.25;
            p[i3 + 1] -= n[i3 + 1] * fall * str * 0.25;
            p[i3 + 2] -= n[i3 + 2] * fall * str * 0.25;
          } else if (brush === 'pinch') {
            p[i3] -= dx * fall * str * 0.25;
            p[i3 + 1] -= dy * fall * str * 0.25;
            p[i3 + 2] -= dz * fall * str * 0.25;
          } else if (brush === 'paint' && col) {
            const w = clamp(fall * (str * 2.8), 0, 1);
            c[i3] = lerp(c[i3], col[0], w);
            c[i3 + 1] = lerp(c[i3 + 1], col[1], w);
            c[i3 + 2] = lerp(c[i3 + 2], col[2], w);
          }
        }
      }
    }
    computeNormalsAndUVs(obj);
    return { ok: true, affected: total, object: summarizeObj(obj) };
  }

  // ---------- 6. Grounding & Scene Summary ----------
  function groundScene(objectsMap, opts) {
    opts = opts || {};
    let mnX = 1e9, mnY = 1e9, mnZ = 1e9, mxX = -1e9, mxY = -1e9, mxZ = -1e9;
    let count = 0;
    for (const o of objectsMap.values()) {
      const b = getObjectBounds(o);
      if (!b) continue;
      count++;
      if (b.min[0] < mnX) mnX = b.min[0]; if (b.max[0] > mxX) mxX = b.max[0];
      if (b.min[1] < mnY) mnY = b.min[1]; if (b.max[1] > mxY) mxY = b.max[1];
      if (b.min[2] < mnZ) mnZ = b.min[2]; if (b.max[2] > mxZ) mxZ = b.max[2];
    }
    if (!count) return { ok: false, error: 'Tidak ada objek modular' };
    const curH = Math.max(0.01, mxY - mnY);
    const sc = opts.target_height ? (+opts.target_height / curH) : 1.0;
    const cx = (mnX + mxX) * 0.5, cz = opts.center_z ? (mnZ + mxZ) * 0.5 : 0;
    for (const o of objectsMap.values()) {
      const p = o.positions;
      for (let i = 0; i < p.length; i += 3) {
        p[i] = (p[i] - cx) * sc;
        p[i + 1] = (p[i + 1] - mnY) * sc;
        p[i + 2] = (p[i + 2] - cz) * sc;
      }
      computeNormalsAndUVs(o);
    }
    return getSceneInfo(objectsMap);
  }

  function getSceneInfo(objectsMap) {
    let totalTris = 0;
    let totalVerts = 0;
    let mnX = 1e9, mnY = 1e9, mnZ = 1e9, mxX = -1e9, mxY = -1e9, mxZ = -1e9;
    const objects = [];
    const boxes = [];
    for (const o of objectsMap.values()) {
      const s = summarizeObj(o);
      totalTris += s.tris;
      totalVerts += (o.positions.length / 3) | 0;
      objects.push(s);
      const b = getObjectBounds(o);
      if (b) {
        boxes.push({ name: o.name, b, vol: b.size[0] * b.size[1] * b.size[2] });
        if (b.min[0] < mnX) mnX = b.min[0]; if (b.max[0] > mxX) mxX = b.max[0];
        if (b.min[1] < mnY) mnY = b.min[1]; if (b.max[1] > mxY) mxY = b.max[1];
        if (b.min[2] < mnZ) mnZ = b.min[2]; if (b.max[2] > mxZ) mxZ = b.max[2];
      }
    }
    const floatingParts = [];
    if (boxes.length > 1) {
      let rootIdx = 0;
      for (let i = 1; i < boxes.length; i++) {
        if (boxes[i].vol > boxes[rootIdx].vol) rootIdx = i;
      }
      const pad = 0.18;
      const touches = (a, b) =>
        a.min[0] - pad <= b.max[0] && a.max[0] + pad >= b.min[0] &&
        a.min[1] - pad <= b.max[1] && a.max[1] + pad >= b.min[1] &&
        a.min[2] - pad <= b.max[2] && a.max[2] + pad >= b.min[2];
      const visited = new Set([rootIdx]);
      const queue = [rootIdx];
      while (queue.length) {
        const cur = queue.shift();
        for (let i = 0; i < boxes.length; i++) {
          if (!visited.has(i) && touches(boxes[cur].b, boxes[i].b)) {
            visited.add(i);
            queue.push(i);
          }
        }
      }
      for (let i = 0; i < boxes.length; i++) {
        if (!visited.has(i)) floatingParts.push(boxes[i].name);
      }
    }
    return {
      count: objects.length,
      total_tris: totalTris,
      total_verts: totalVerts,
      roblox_ok: totalTris <= 20000,
      floating_parts: floatingParts,
      bounds: objects.length ? {
        min: [+mnX.toFixed(2), +mnY.toFixed(2), +mnZ.toFixed(2)],
        max: [+mxX.toFixed(2), +mxY.toFixed(2), +mxZ.toFixed(2)],
        size: [+(mxX - mnX).toFixed(2), +(mxY - mnY).toFixed(2), +(mxZ - mnZ).toFixed(2)],
      } : null,
      objects,
    };
  }

  // ---------- 7. Exporters: Multi-Node GLB 2.0 & ASCII FBX 7.4 ----------
  function gatherExportList(polyObjectsList, extraSculptObj) {
    const out = [];
    if (Array.isArray(polyObjectsList)) {
      for (const o of polyObjectsList) if (o && o.positions && o.indices && o.indices.length) out.push(o);
    }
    if (extraSculptObj && extraSculptObj.positions && extraSculptObj.indices && extraSculptObj.indices.length) {
      out.push({
        name: extraSculptObj.name || 'SculptDetail',
        group: 'Sculpt',
        material: 'SmoothPlastic',
        studded: false,
        flatShaded: false,
        positions: extraSculptObj.positions,
        normals: extraSculptObj.normals,
        uvs: extraSculptObj.uvs || new Float32Array(((extraSculptObj.positions.length / 3) | 0) * 2),
        colors: extraSculptObj.colors,
        indices: extraSculptObj.indices,
      });
    }
    return out;
  }

  function exportModularGLB(polyObjectsList, extraSculptObj, opts) {
    opts = opts || {};
    const list = gatherExportList(polyObjectsList, extraSculptObj);
    if (!list.length) throw new Error('Belum ada model modular atau sculpt mesh untuk diekspor');
    const robloxScale = opts.roblox_scale !== false;
    const scale = robloxScale ? ROBLOX_STUD_TO_METER : 1.0;

    const align4 = n => (n + 3) & ~3;
    const binParts = [];
    const bufferViews = [];
    const accessors = [];
    const materials = [];
    const matMap = new Map();
    const meshes = [];
    const nodes = [];
    const sceneNodes = [];
    let images = null, textures = null;
    let binOffset = 0;

    function pushBytes(bytes, target) {
      const bvIdx = bufferViews.length;
      const bv = { buffer: 0, byteOffset: binOffset, byteLength: bytes.byteLength };
      if (target) bv.target = target;
      bufferViews.push(bv);
      binParts.push({ offset: binOffset, bytes });
      binOffset = align4(binOffset + bytes.byteLength);
      return bvIdx;
    }

    function pushAccessor(typedArr, componentType, type, target, minMax) {
      const bytes = new Uint8Array(typedArr.buffer, typedArr.byteOffset, typedArr.byteLength);
      const bvIdx = pushBytes(bytes, target);
      const compCount = type === 'SCALAR' ? 1 : type === 'VEC2' ? 2 : type === 'VEC3' ? 3 : 4;
      const acc = { bufferView: bvIdx, componentType, count: (typedArr.length / compCount) | 0, type };
      if (minMax) { acc.min = minMax.min; acc.max = minMax.max; }
      const idx = accessors.length;
      accessors.push(acc);
      return idx;
    }

    function ensureStudTexture() {
      if (textures) return 0;
      const png = createStudPngBytes();
      const bvIdx = pushBytes(png, null);
      images = [{ bufferView: bvIdx, mimeType: 'image/png', name: 'RobloxStuds' }];
      textures = [{ source: 0, name: 'RobloxStuds' }];
      return 0;
    }

    function getMatIndex(matName, studded, doubleSided) {
      const key = matName + '|' + (studded ? 1 : 0) + '|' + (doubleSided ? 1 : 0);
      if (matMap.has(key)) return matMap.get(key);
      const pbr = {
        baseColorFactor: matName === 'Glass' ? [1, 1, 1, 0.45] : [1, 1, 1, 1],
        metallicFactor: matName === 'Metal' ? 0.85 : (matName === 'Foil' ? 0.9 : 0.0),
        roughnessFactor: matName === 'Metal' ? 0.22 : (matName === 'Glass' ? 0.08 : (matName === 'SmoothPlastic' ? 0.32 : 0.45)),
      };
      if (studded && matName !== 'Neon' && matName !== 'Glass') {
        pbr.baseColorTexture = { index: ensureStudTexture() };
      }
      const mat = {
        name: key.replace(/\|/g, '_'),
        pbrMetallicRoughness: pbr,
        extras: { robloxMaterial: matName, studded: !!studded },
      };
      if (doubleSided) mat.doubleSided = true;
      if (matName === 'Neon') mat.emissiveFactor = [1, 1, 1];
      if (matName === 'Glass') mat.alphaMode = 'BLEND';
      const idx = materials.length;
      materials.push(mat);
      matMap.set(key, idx);
      return idx;
    }

    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      const vCount = (o.positions.length / 3) | 0;
      const scaledPos = new Float32Array(o.positions.length);
      let mnX = 1e9, mnY = 1e9, mnZ = 1e9, mxX = -1e9, mxY = -1e9, mxZ = -1e9;
      for (let k = 0; k < o.positions.length; k += 3) {
        const x = o.positions[k] * scale;
        const y = o.positions[k + 1] * scale;
        const z = o.positions[k + 2] * scale;
        scaledPos[k] = x; scaledPos[k + 1] = y; scaledPos[k + 2] = z;
        if (x < mnX) mnX = x; if (x > mxX) mxX = x;
        if (y < mnY) mnY = y; if (y > mxY) mxY = y;
        if (z < mnZ) mnZ = z; if (z > mxZ) mxZ = z;
      }
      const linCol = new Float32Array(o.colors.length);
      for (let k = 0; k < o.colors.length; k++) linCol[k] = srgbToLin(o.colors[k]);
      const useU16 = vCount <= 65535;
      const idxBuf = useU16 ? new Uint16Array(o.indices) : new Uint32Array(o.indices);
      const posAcc = pushAccessor(scaledPos, 5126, 'VEC3', 34962, { min: [mnX, mnY, mnZ], max: [mxX, mxY, mxZ] });
      const nrmAcc = pushAccessor(o.normals, 5126, 'VEC3', 34962);
      const uvAcc = pushAccessor(o.uvs, 5126, 'VEC2', 34962);
      const colAcc = pushAccessor(linCol, 5126, 'VEC3', 34962);
      const idxAcc = pushAccessor(idxBuf, useU16 ? 5123 : 5125, 'SCALAR', 34963);
      const matIdx = getMatIndex(normalizeMatName(o.material), !!o.studded, !!o.doubleSided);
      meshes.push({
        name: o.name,
        primitives: [{ attributes: { POSITION: posAcc, NORMAL: nrmAcc, TEXCOORD_0: uvAcc, COLOR_0: colAcc }, indices: idxAcc, material: matIdx }],
      });
      nodes.push({ mesh: i, name: o.name });
      sceneNodes.push(i);
    }

    const gltf = {
      asset: { version: '2.0', generator: 'RBX Blender Hybrid Modular Engine' },
      scene: 0,
      scenes: [{ nodes: sceneNodes }],
      nodes,
      meshes,
      materials,
      buffers: [{ byteLength: binOffset }],
      bufferViews,
      accessors,
    };
    if (images) gltf.images = images;
    if (textures) gltf.textures = textures;

    const enc = new TextEncoder();
    let jsonBytes = enc.encode(JSON.stringify(gltf));
    const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
    if (jsonPad) {
      const padded = new Uint8Array(jsonBytes.length + jsonPad);
      padded.set(jsonBytes);
      for (let i = 0; i < jsonPad; i++) padded[jsonBytes.length + i] = 0x20;
      jsonBytes = padded;
    }

    const totalLen = 12 + 8 + jsonBytes.length + 8 + binOffset;
    const out = new Uint8Array(totalLen);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546C67, true); // glTF
    dv.setUint32(4, 2, true);
    dv.setUint32(8, totalLen, true);
    dv.setUint32(12, jsonBytes.length, true);
    dv.setUint32(16, 0x4E4F534A, true); // JSON
    out.set(jsonBytes, 20);
    const binHdr = 20 + jsonBytes.length;
    dv.setUint32(binHdr, binOffset, true);
    dv.setUint32(binHdr + 4, 0x004E4942, true); // BIN
    const binStart = binHdr + 8;
    for (const part of binParts) out.set(part.bytes, binStart + part.offset);
    return out;
  }

  function exportModularFBX(polyObjectsList, extraSculptObj, opts) {
    opts = opts || {};
    const list = gatherExportList(polyObjectsList, extraSculptObj);
    if (!list.length) throw new Error('Belum ada model modular atau sculpt mesh untuk diekspor ke FBX');
    const L = [];
    L.push('; FBX 7.4.0 project file');
    L.push('; Created by RBX Blender Hybrid Modular Creature Engine');
    L.push('FBXHeaderExtension:  {');
    L.push('\tFBXHeaderVersion: 1003');
    L.push('\tFBXVersion: 7400');
    L.push('}');
    L.push('GlobalSettings:  {');
    L.push('\tVersion: 1000');
    L.push('\tProperties70:  {');
    L.push('\t\tP: "UpAxis", "int", "Integer", "",1');
    L.push('\t\tP: "UnitScaleFactor", "double", "Number", "",100');
    L.push('\t}');
    L.push('}');
    L.push('Objects:  {');
    const conns = [];
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      const geoId = 100000 + i * 10;
      const modId = 200000 + i * 10;
      const matId = 300000 + i * 10;
      const cleanName = String(o.name || ('Part_' + i)).replace(/["\r\n]/g, '_');
      const vNums = [], nNums = [], uNums = [], fNums = [];
      for (let k = 0; k < o.positions.length; k++) vNums.push(o.positions[k].toFixed(4));
      for (let k = 0; k < o.normals.length; k++) nNums.push(o.normals[k].toFixed(4));
      for (let k = 0; k < o.uvs.length; k++) uNums.push(o.uvs[k].toFixed(4));
      for (let t = 0; t < o.indices.length; t += 3) {
        fNums.push(o.indices[t], o.indices[t + 1], (-o.indices[t + 2] - 1));
      }
      // Average diffuse color for FBX material preview
      let ar = 0, ag = 0, ab = 0;
      const vc = Math.max(1, (o.colors.length / 3) | 0);
      for (let k = 0; k < o.colors.length; k += 3) { ar += o.colors[k]; ag += o.colors[k+1]; ab += o.colors[k+2]; }
      ar /= vc; ag /= vc; ab /= vc;

      L.push(`\tGeometry: ${geoId}, "Geometry::${cleanName}", "Mesh" {`);
      L.push(`\t\tVertices: *${vNums.length} {\n\t\t\ta: ${vNums.join(',')}\n\t\t}`);
      L.push(`\t\tPolygonVertexIndex: *${fNums.length} {\n\t\t\ta: ${fNums.join(',')}\n\t\t}`);
      L.push('\t\tGeometryVersion: 124');
      L.push('\t\tLayerElementNormal: 0 {');
      L.push('\t\t\tVersion: 101');
      L.push('\t\t\tName: ""');
      L.push('\t\t\tMappingInformationType: "ByVertice"');
      L.push('\t\t\tReferenceInformationType: "Direct"');
      L.push(`\t\t\tNormals: *${nNums.length} {\n\t\t\t\ta: ${nNums.join(',')}\n\t\t\t}`);
      L.push('\t\t}');
      L.push('\t\tLayerElementUV: 0 {');
      L.push('\t\t\tVersion: 101');
      L.push('\t\t\tName: "UVMap"');
      L.push('\t\t\tMappingInformationType: "ByVertice"');
      L.push('\t\t\tReferenceInformationType: "Direct"');
      L.push(`\t\t\tUV: *${uNums.length} {\n\t\t\t\ta: ${uNums.join(',')}\n\t\t\t}`);
      L.push('\t\t}');
      L.push('\t\tLayer: 0 {');
      L.push('\t\t\tVersion: 100');
      L.push('\t\t\tLayerElement:  {\n\t\t\t\tType: "LayerElementNormal"\n\t\t\t\tTypedIndex: 0\n\t\t\t}');
      L.push('\t\t\tLayerElement:  {\n\t\t\t\tType: "LayerElementUV"\n\t\t\t\tTypedIndex: 0\n\t\t\t}');
      L.push('\t\t}');
      L.push('\t}');
      L.push(`\tModel: ${modId}, "Model::${cleanName}", "Mesh" {`);
      L.push('\t\tVersion: 232');
      L.push('\t\tProperties70:  {');
      L.push('\t\t\tP: "InheritType", "enum", "", "",1');
      L.push('\t\t}');
      L.push('\t\tShading: T');
      L.push('\t\tCulling: "CullingOff"');
      L.push('\t}');
      L.push(`\tMaterial: ${matId}, "Material::${cleanName}_Mat", "" {`);
      L.push('\t\tVersion: 102');
      L.push('\t\tShadingModel: "phong"');
      L.push('\t\tProperties70:  {');
      L.push(`\t\t\tP: "DiffuseColor", "Color", "", "A",${ar.toFixed(4)},${ag.toFixed(4)},${ab.toFixed(4)}`);
      L.push('\t\t}');
      L.push('\t}');
      conns.push(`\tC: "OO",${modId},0`);
      conns.push(`\tC: "OO",${geoId},${modId}`);
      conns.push(`\tC: "OO",${matId},${modId}`);
    }
    L.push('}');
    L.push('Connections:  {');
    for (const c of conns) L.push(c);
    L.push('}');
    return L.join('\n') + '\n';
  }

  function exportModularOBJ(polyObjectsList, extraSculptObj) {
    const list = gatherExportList(polyObjectsList, extraSculptObj);
    if (!list.length) throw new Error('Belum ada model modular untuk diekspor ke OBJ');
    const lines = ['# RBX Blender Hybrid Modular OBJ'];
    let vOff = 1;
    for (const o of list) {
      lines.push(`o ${o.name}`);
      const vc = (o.positions.length / 3) | 0;
      for (let i = 0; i < vc; i++) {
        const i3 = i * 3;
        lines.push(`v ${o.positions[i3].toFixed(4)} ${o.positions[i3+1].toFixed(4)} ${o.positions[i3+2].toFixed(4)} ${o.colors[i3].toFixed(3)} ${o.colors[i3+1].toFixed(3)} ${o.colors[i3+2].toFixed(3)}`);
      }
      for (let i = 0; i < vc; i++) {
        const i3 = i * 3;
        lines.push(`vn ${o.normals[i3].toFixed(4)} ${o.normals[i3+1].toFixed(4)} ${o.normals[i3+2].toFixed(4)}`);
      }
      for (let t = 0; t < o.indices.length; t += 3) {
        const a = o.indices[t] + vOff, b = o.indices[t+1] + vOff, c = o.indices[t+2] + vOff;
        lines.push(`f ${a}//${a} ${b}//${b} ${c}//${c}`);
      }
      vOff += vc;
    }
    return lines.join('\n');
  }

  const api = {
    createLoft,
    createPrimitive,
    createCustomMesh,
    editObject,
    sculptDetail,
    groundScene,
    getSceneInfo,
    mirrorObjectX,
    summarizeObj,
    computeSignedVolume,
    ensureOutwardWinding,
    createStudPngBytes,
    createStudCanvasDataUrl,
    exportModularGLB,
    exportModularFBX,
    exportModularOBJ,
  };

  root.PolyEngine = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
