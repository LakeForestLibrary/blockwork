// Imported data (meshes, traced SVG outlines) lives here instead of inside each
// object, so undo history stays small. Saved projects carry the assets they use.
import * as THREE from 'three';

/** id -> { kind: 'mesh' | 'shapes', name, data } */
export const assets = new Map();

export function addAsset(asset) {
  const id = `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  assets.set(id, asset);
  return id;
}

export function bytesToBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function base64ToBytes(b64) {
  const s = atob(b64);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes;
}

/**
 * Pack a non-indexed geometry that fits in the unit cube (-0.5..0.5) as 16-bit
 * coordinates: about 0.002% of the model's size in precision, a quarter of the space.
 */
export function encodeMesh(geometry) {
  const p = geometry.attributes.position.array;
  const q = new Uint16Array(p.length);
  for (let i = 0; i < p.length; i++) q[i] = Math.round((Math.min(0.5, Math.max(-0.5, p[i])) + 0.5) * 65535);
  return bytesToBase64(new Uint8Array(q.buffer));
}

export function decodeMesh(b64) {
  const bytes = base64ToBytes(b64);
  const q = new Uint16Array(bytes.buffer, 0, bytes.byteLength / 2);
  const f = new Float32Array(q.length);
  for (let i = 0; i < q.length; i++) f[i] = q[i] / 65535 - 0.5;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(f, 3));
  g.computeVertexNormals(); // non-indexed, so this gives crisp flat facets like the original file
  return g;
}

/** A black-and-white mask (one byte per pixel, 0/1) packed 8 pixels per byte. */
export function packMask(mask) {
  const bytes = new Uint8Array(Math.ceil(mask.length / 8));
  for (let i = 0; i < mask.length; i++) if (mask[i]) bytes[i >> 3] |= 1 << (i & 7);
  return bytesToBase64(bytes);
}

export function unpackMask(b64, count) {
  const bytes = base64ToBytes(b64);
  const mask = new Uint8Array(count);
  for (let i = 0; i < count; i++) mask[i] = (bytes[i >> 3] >> (i & 7)) & 1;
  return mask;
}

/** The assets used by a list of saved objects (including inside groups). */
export function assetsUsedBy(objects) {
  const ids = new Set([...JSON.stringify(objects).matchAll(/"asset":"([^"]+)"/g)].map((m) => m[1]));
  const out = {};
  for (const id of ids) if (assets.has(id)) out[id] = assets.get(id);
  return out;
}

export function registerAssets(map) {
  for (const [id, a] of Object.entries(map ?? {})) {
    if (a && ['mesh', 'shapes', 'image', 'mask'].includes(a.kind) && a.data) assets.set(id, a);
  }
}
