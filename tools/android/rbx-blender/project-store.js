// RBX Blender Mobile — IndexedDB Project Store (Parts + Sculpt Mesh + Rig + Skin + Animations + Thumbnails)
(function(){
  const DB_NAME = 'RBXBlenderProjectsDB';
  const STORE = 'projects';
  const LS_KEY = 'rbxb_projects_fallback_v1';
  let dbPromise = null;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') return resolve(null);
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE)) {
            db.createObjectStore(STORE, { keyPath: 'id' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return dbPromise;
  }

  function packMesh(m) {
    if (!m || !m.positions || !m.positions.length) return null;
    return {
      positions: new Float32Array(m.positions),
      normals: new Float32Array(m.normals),
      colors: new Float32Array(m.colors),
      indices: new Uint32Array(m.indices)
    };
  }

  function unpackMesh(m) {
    if (!m || !m.positions) return null;
    const pos = m.positions instanceof Float32Array ? new Float32Array(m.positions) : new Float32Array(m.positions);
    if (!pos.length) return null;
    return {
      positions: pos,
      normals: m.normals instanceof Float32Array ? new Float32Array(m.normals) : new Float32Array(m.normals),
      colors: m.colors instanceof Float32Array ? new Float32Array(m.colors) : new Float32Array(m.colors),
      indices: m.indices instanceof Uint32Array ? new Uint32Array(m.indices) : new Uint32Array(m.indices)
    };
  }

  function packSkin(sk) {
    if (!sk || !sk.joints || !sk.weights) return null;
    return {
      joints: new Uint16Array(sk.joints),
      weights: new Float32Array(sk.weights),
      vertexCount: sk.vertexCount || (sk.joints.length / 4),
      boneCount: sk.boneCount || 0
    };
  }

  function unpackSkin(sk) {
    if (!sk || !sk.joints || !sk.weights) return null;
    return {
      joints: sk.joints instanceof Uint16Array ? new Uint16Array(sk.joints) : new Uint16Array(sk.joints),
      weights: sk.weights instanceof Float32Array ? new Float32Array(sk.weights) : new Float32Array(sk.weights),
      vertexCount: sk.vertexCount || (sk.joints.length / 4),
      boneCount: sk.boneCount || 0
    };
  }

  function summarize(p) {
    return {
      id: p.id,
      name: p.name || 'Untitled Model',
      updatedAt: p.updatedAt || Date.now(),
      thumb: p.thumb || '',
      partCount: p.partCount || 0,
      triCount: p.triCount || 0,
      boneCount: p.boneCount || 0,
      workMode: p.workMode || 'part',
      projectMode: p.projectMode || 'full'
    };
  }

  function lsRead() {
    try { return JSON.parse(localStorage.getItem(LS_KEY) || '[]'); } catch { return []; }
  }
  function lsWrite(arr) {
    try { localStorage.setItem(LS_KEY, JSON.stringify(arr)); } catch {}
  }

  async function list() {
    const db = await openDB();
    if (!db) {
      return lsRead().map(summarize).sort((a, b) => b.updatedAt - a.updatedAt);
    }
    return new Promise((resolve) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).getAll();
      req.onsuccess = () => {
        const items = (req.result || []).map(summarize).sort((a, b) => b.updatedAt - a.updatedAt);
        resolve(items);
      };
      req.onerror = () => resolve([]);
    });
  }

  async function get(id) {
    const db = await openDB();
    let rec = null;
    if (!db) {
      rec = lsRead().find(x => x.id === id) || null;
    } else {
      rec = await new Promise((resolve) => {
        const tx = db.transaction(STORE, 'readonly');
        const req = tx.objectStore(STORE).get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
    }
    if (!rec) return null;
    return {
      ...rec,
      sculptMesh: unpackMesh(rec.sculptMesh),
      skin: unpackSkin(rec.skin)
    };
  }

  async function save(proj) {
    const id = proj.id || ('proj_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6));
    const mesh = packMesh(proj.sculptMesh);
    const skin = packSkin(proj.skin);
    const rec = {
      id,
      name: (proj.name || 'Untitled Model').trim().slice(0, 60) || 'Untitled Model',
      updatedAt: Date.now(),
      thumb: proj.thumb || '',
      workMode: proj.workMode || 'part',
      projectMode: proj.projectMode || 'full',
      parts: Array.isArray(proj.parts) ? JSON.parse(JSON.stringify(proj.parts)) : [],
      nid: proj.nid || 1,
      partCount: Array.isArray(proj.parts) ? proj.parts.length : 0,
      sculptMesh: mesh,
      triCount: mesh ? Math.floor(mesh.indices.length / 3) : 0,
      lastSdfRecipe: Array.isArray(proj.lastSdfRecipe) ? JSON.parse(JSON.stringify(proj.lastSdfRecipe)) : [],
      rigBones: proj.rigBones ? JSON.parse(JSON.stringify(proj.rigBones)) : null,
      boneCount: proj.rigBones ? proj.rigBones.length : 0,
      skin,
      animClips: Array.isArray(proj.animClips) ? JSON.parse(JSON.stringify(proj.animClips)) : [],
      exportRobloxScale: proj.exportRobloxScale !== false,
      camera: proj.camera ? { ...proj.camera } : null,
      lighting: proj.lighting ? { ...proj.lighting } : null,
      modelAnim: proj.modelAnim ? { preset: proj.modelAnim.preset || 'none', speed: proj.modelAnim.speed || 1 } : null
    };

    const db = await openDB();
    if (!db) {
      const listArr = lsRead().filter(x => x.id !== id);
      const lsRec = {
        ...rec,
        sculptMesh: mesh ? {
          positions: Array.from(mesh.positions),
          normals: Array.from(mesh.normals),
          colors: Array.from(mesh.colors),
          indices: Array.from(mesh.indices)
        } : null,
        skin: skin ? {
          joints: Array.from(skin.joints),
          weights: Array.from(skin.weights),
          vertexCount: skin.vertexCount,
          boneCount: skin.boneCount
        } : null
      };
      listArr.unshift(lsRec);
      lsWrite(listArr);
      return summarize(rec);
    }

    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(rec);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return summarize(rec);
  }

  async function rename(id, newName) {
    const rec = await get(id);
    if (!rec) return null;
    rec.name = (newName || rec.name).trim().slice(0, 60) || rec.name;
    return save(rec);
  }

  async function duplicate(id, copySuffix) {
    const rec = await get(id);
    if (!rec) return null;
    const copy = {
      ...rec,
      id: 'proj_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      name: rec.name + ' ' + (copySuffix || '(Copy)')
    };
    return save(copy);
  }

  async function remove(id) {
    const db = await openDB();
    if (!db) {
      lsWrite(lsRead().filter(x => x.id !== id));
      return true;
    }
    await new Promise((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    return true;
  }

  window.ProjectStore = { list, get, save, rename, duplicate, remove };
})();
