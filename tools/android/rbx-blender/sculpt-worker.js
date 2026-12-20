// Web Worker for heavy sculpting mesh operations (SDF, Surface Nets, Voxel Remesh, Smooth, QEM Decimate)
importScripts('sculpt-engine.js');

self.onmessage = function (ev) {
  const { id, cmd, payload } = ev.data || {};
  try {
    let mesh;
    if (cmd === 'buildFromSDF') {
      mesh = self.SculptEngine.buildFromSDF(payload);
    } else if (cmd === 'remeshParts') {
      const shapes = self.SculptEngine.partsToSDFShapes(payload.parts || [], payload.blend != null ? payload.blend : 0.18);
      mesh = self.SculptEngine.buildFromSDF({
        shapes,
        resolution: payload.resolution || 44,
        smooth_iterations: payload.smooth_iterations != null ? payload.smooth_iterations : 2,
        target_tris: payload.target_tris || 0
      });
    } else if (cmd === 'remeshMesh') {
      mesh = self.SculptEngine.remeshTriangleMesh(
        payload.mesh,
        payload.resolution || 40,
        payload.smooth_iterations != null ? payload.smooth_iterations : 2,
        payload.target_tris || 0
      );
    } else if (cmd === 'smoothMesh') {
      mesh = self.SculptEngine.smoothMesh(payload.mesh, payload.iterations || 2, payload.strength || 0.5);
    } else if (cmd === 'decimateMesh') {
      mesh = self.SculptEngine.decimateMesh(payload.mesh, payload.target_tris || 8000);
    } else {
      throw new Error('Unknown worker command: ' + cmd);
    }
    const transfers = [
      mesh.positions.buffer,
      mesh.normals.buffer,
      mesh.colors.buffer,
      mesh.indices.buffer
    ];
    self.postMessage({ id, ok: true, mesh }, transfers);
  } catch (err) {
    self.postMessage({ id, ok: false, error: String((err && err.message) || err) });
  }
};
