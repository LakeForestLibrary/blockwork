// Reading STL, OBJ and SVG files into shapes Blockwork can use.
import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { addAsset, encodeMesh, bytesToBase64 } from './assets.js';
import { maskToShapes } from './scribble.js';

const MAX_TRIANGLES = 300000;

/** Keep positions only, without an index, so every file ends up in the same form. */
function plain(geometry) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  for (const name of Object.keys(g.attributes)) if (name !== 'position') g.deleteAttribute(name);
  g.morphAttributes = {};
  return g;
}

/** Store a mesh (in millimetres, Y up) as an asset; returns the new object's settings and size. */
function meshResult(geometry, name) {
  const triangles = geometry.attributes.position.count / 3;
  if (!triangles) throw new Error('the file has no surfaces in it');
  if (triangles > MAX_TRIANGLES) {
    throw new Error(`it has ${triangles.toLocaleString()} triangles; the limit is ${MAX_TRIANGLES.toLocaleString()}. Try simplifying it first`);
  }
  geometry.computeBoundingBox();
  const size = geometry.boundingBox.getSize(new THREE.Vector3());
  const center = geometry.boundingBox.getCenter(new THREE.Vector3());
  const safe = size.clone().max(new THREE.Vector3(1e-6, 1e-6, 1e-6));
  geometry.translate(-center.x, -center.y, -center.z);
  geometry.scale(1 / safe.x, 1 / safe.y, 1 / safe.z);
  const asset = addAsset({ kind: 'mesh', name, data: encodeMesh(geometry), triangles });
  return { type: 'mesh', params: { asset }, size: size.max(new THREE.Vector3(0.001, 0.001, 0.001)) };
}

function readSTL(buffer, name) {
  const g = plain(new STLLoader().parse(buffer));
  g.rotateX(-Math.PI / 2); // STL files use Z as "up"; the editor uses Y
  return meshResult(g, name);
}

function readOBJ(text, name) {
  const root = new OBJLoader().parse(text);
  root.updateMatrixWorld(true);
  const parts = [];
  root.traverse((o) => { if (o.isMesh) parts.push(plain(o.geometry).applyMatrix4(o.matrixWorld)); });
  if (!parts.length) throw new Error('the file has no surfaces in it');
  const g = parts.length === 1 ? parts[0] : mergeGeometries(parts);
  // Most apps write OBJ with Y up. Blockwork's own OBJ export (and many CAD tools) use Z up.
  if (/Z[ -]?up/i.test(text.slice(0, 400))) g.rotateX(-Math.PI / 2);
  return meshResult(g, name);
}

const UNITS = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, px: 25.4 / 96, '': 25.4 / 96 };
function lengthMM(value) {
  const m = /^\s*([\d.]+)\s*(mm|cm|in|pt|pc|px)?\s*$/i.exec(value ?? '');
  return m ? +m[1] * UNITS[(m[2] ?? '').toLowerCase()] : null;
}

/** Draw the SVG onto a canvas and trace the filled parts, like a scribble. */
async function readSVG(text, name) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const svg = doc.documentElement;
  if (svg.nodeName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) throw new Error('it is not a valid SVG file');

  const vb = (svg.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
  const hasVB = vb.length === 4 && vb[2] > 0 && vb[3] > 0;
  let wMM = lengthMM(svg.getAttribute('width'));
  let hMM = lengthMM(svg.getAttribute('height'));
  const aspect = hasVB ? vb[2] / vb[3] : wMM && hMM ? wMM / hMM : 2;
  if (!wMM && !hMM) { wMM = (hasVB ? vb[2] : 300) * UNITS.px; hMM = wMM / aspect; }
  else if (!wMM) wMM = hMM * aspect;
  else if (!hMM) hMM = wMM / aspect;
  if (!hasVB) {
    // Give it a viewBox so it scales to the canvas size we choose.
    const w = parseFloat(svg.getAttribute('width')) || 300;
    const h = parseFloat(svg.getAttribute('height')) || w / aspect;
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  }

  const R = 1000;
  const W = aspect >= 1 ? R : Math.max(8, Math.round(R * aspect));
  const H = aspect >= 1 ? Math.max(8, Math.round(R / aspect)) : R;
  svg.setAttribute('width', W);
  svg.setAttribute('height', H);

  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, W, H);
    const px = ctx.getImageData(0, 0, W, H).data;
    const makeMask = (ignoreWhite) => {
      const mask = new Uint8Array(W * H);
      let any = false;
      for (let i = 0; i < mask.length; i++) {
        const a = px[i * 4 + 3];
        const white = px[i * 4] > 235 && px[i * 4 + 1] > 235 && px[i * 4 + 2] > 235;
        if (a > 110 && !(ignoreWhite && white)) { mask[i] = 1; any = true; }
      }
      return any ? mask : null;
    };
    // White areas are usually background, so leave them out, unless the whole drawing is white.
    const mask = makeMask(true) ?? makeMask(false);
    if (!mask) throw new Error('no filled shapes were found in it');
    const shapes = maskToShapes(mask, W, H, { tolerance: 0.6 });
    if (!shapes.length) throw new Error('no filled shapes were found in it');
    const asset = addAsset({ kind: 'shapes', name, data: shapes });
    return { type: 'svg', params: { asset }, mmPerPx: wMM / W };
  } finally {
    URL.revokeObjectURL(url);
  }
}

const IMAGE_TYPES = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'];
export const IMPORT_TYPES = ['stl', 'obj', 'svg', ...IMAGE_TYPES];

/** A photo becomes a lithophane: kept as a small greyscale height map (at most 240 px across). */
async function readImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const MAX = 240;
    const k = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(4, Math.round(img.naturalWidth * k));
    const h = Math.max(4, Math.round(img.naturalHeight * k));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff'; // see-through parts count as light
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h).data;
    const grey = new Uint8Array(w * h);
    for (let i = 0; i < grey.length; i++) grey[i] = Math.round(0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]);
    const asset = addAsset({ kind: 'image', name: file.name, w, h, data: bytesToBase64(grey) });
    return { type: 'litho', params: { asset }, size: new THREE.Vector3(100, 3, (100 * (h - 1)) / (w - 1)) };
  } catch {
    throw new Error('the picture could not be read');
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Read a file; resolves with { type, params, size | mmPerPx } or throws a readable error. */
export async function importFile(file) {
  const ext = file.name.split('.').pop().toLowerCase();
  if (ext === 'stl') return readSTL(await file.arrayBuffer(), file.name);
  if (ext === 'obj') return readOBJ(await file.text(), file.name);
  if (ext === 'svg') return readSVG(await file.text(), file.name);
  if (IMAGE_TYPES.includes(ext)) return readImage(file);
  throw new Error('only .stl, .obj, .svg and picture files can be imported');
}
