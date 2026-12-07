// Solid/hole combining (constructive solid geometry) built on three-bvh-csg.
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { Brush, Evaluator, ADDITION, SUBTRACTION } from 'three-bvh-csg';

const evaluator = new Evaluator();
evaluator.attributes = ['position', 'normal'];
evaluator.useGroups = false;
// Constrained-Delaunay clipping avoids an explosion of sliver triangles on shapes
// with long thin faces (gears, stars, text, scribbles) and is much faster for them.
evaluator.useCDTClipping = true;

// Reverse triangle order so faces still point outwards after a mirror.
function flipWinding(g) {
  for (const attr of Object.values(g.attributes)) {
    const n = attr.itemSize;
    const a = attr.array;
    for (let i = 0; i < attr.count; i += 3) {
      for (let k = 0; k < n; k++) {
        const p = (i + 1) * n + k;
        const q = (i + 2) * n + k;
        const t = a[p]; a[p] = a[q]; a[q] = t;
      }
    }
    attr.needsUpdate = true;
  }
}

// Copy a geometry with a transform baked in (handles mirrored transforms).
export function bakeGeometry(geometry, matrix) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  for (const name of Object.keys(g.attributes)) {
    if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
  }
  if (!g.attributes.normal) g.computeVertexNormals();
  g.applyMatrix4(matrix);
  if (matrix.determinant() < 0) flipWinding(g);
  return g;
}

function toBrush(item) {
  // Shared vertices (keeping hard edges, since normals must match too) make the clipping more robust.
  const b = new Brush(mergeVertices(bakeGeometry(item.geometry, item.matrix), 1e-4));
  b.updateMatrixWorld();
  return b;
}

const unionAll = (items) =>
  items.map(toBrush).reduce((a, b) => evaluator.evaluate(a, b, ADDITION));

/**
 * Combine shapes the way a group does: all solids are merged, then every hole
 * is cut out of them. If the group only contains holes, the result is itself a hole.
 * @param {{geometry: THREE.BufferGeometry, matrix: THREE.Matrix4, hole: boolean}[]} items
 */
export function combine(items) {
  const solids = items.filter((i) => !i.hole);
  const holes = items.filter((i) => i.hole);
  if (!solids.length) return { geometry: unionAll(holes).geometry, hole: true };
  let result = unionAll(solids);
  if (holes.length) result = evaluator.evaluate(result, unionAll(holes), SUBTRACTION);
  const geometry = result.geometry;
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return { geometry, hole: false };
}
