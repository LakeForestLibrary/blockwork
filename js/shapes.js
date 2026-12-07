// Shape library: every shape is built once as a "unit" geometry that fits
// exactly inside a 1 x 1 x 1 box centred on the origin. An object's size in
// millimetres is then simply its scale, which keeps resizing trivial.
import * as THREE from 'three';
import { TextGeometry } from 'three/addons/geometries/TextGeometry.js';
import { FontLoader } from 'three/addons/loaders/FontLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { assets, decodeMesh } from './assets.js';

const SIDES = { key: 'sides', label: 'Sides', type: 'number', min: 3, max: 128, step: 1 };

// size is [width (x), height (y), depth (z)] in millimetres.
// params are per-shape settings that can be edited in the inspector (see spec).
// fitWidth: keep the depth when params change and let the width follow the shape's proportions.
export const SHAPES = {
  box:          { label: 'Box',           size: [20, 20, 20], color: '#e4572e' },
  cylinder:     { label: 'Cylinder',      size: [20, 20, 20], color: '#f3a712', params: { sides: 64 }, spec: [SIDES] },
  sphere:       { label: 'Sphere',        size: [20, 20, 20], color: '#1e88e5' },
  halfSphere:   { label: 'Half sphere',   size: [20, 10, 20], color: '#039be5' },
  cone:         { label: 'Cone',          size: [20, 20, 20], color: '#43a047', params: { sides: 64 }, spec: [SIDES] },
  pyramid:      { label: 'Pyramid',       size: [20, 20, 20], color: '#fdd835', params: { sides: 4 }, spec: [SIDES] },
  polygon:      { label: 'Polygon',       size: [20, 10, 20], color: '#7cb342', base: 'cylinder', params: { sides: 6 } },
  wedge:        { label: 'Wedge',         size: [20, 20, 20], color: '#5e35b1' },
  tube:         { label: 'Tube',          size: [20, 20, 20], color: '#00897b',
    params: { wall: 28 }, spec: [{ key: 'wall', label: 'Wall %', type: 'number', min: 2, max: 95, step: 1 }] },
  torus:        { label: 'Torus',         size: [20, 6, 20],  color: '#d81b60' },
  gear:         { label: 'Gear',          size: [30, 6, 30],  color: '#607d8b',
    params: { teeth: 16, bore: 20 },
    spec: [
      { key: 'teeth', label: 'Teeth', type: 'number', min: 5, max: 100, step: 1 },
      { key: 'bore', label: 'Center hole %', type: 'number', min: 0, max: 70, step: 1 },
    ] },
  star:         { label: 'Star',          size: [20, 5, 20],  color: '#ffb300',
    params: { points: 5 }, spec: [{ key: 'points', label: 'Points', type: 'number', min: 3, max: 30, step: 1 }] },
  heart:        { label: 'Heart',         size: [20, 5, 20],  color: '#e53935' },
  text:         { label: 'Text',          size: [0, 4, 10],   color: '#3949ab', fitWidth: true,
    params: { text: 'Text' }, spec: [{ key: 'text', label: 'Text', type: 'text' }] },
  scribble:     { label: 'Scribble',      size: [0, 5, 0],    color: '#8e24aa', special: 'scribble', fitWidth: true },
  boxHole:      { label: 'Box hole',      size: [20, 20, 20], base: 'box', hole: true },
  cylinderHole: { label: 'Cylinder hole', size: [20, 20, 20], base: 'cylinder', hole: true },
  // Made by importing files (not shown in the palette).
  mesh:         { label: 'Imported model', size: [0, 0, 0], color: '#78909c', hidden: true },
  svg:          { label: 'Imported SVG',   size: [0, 5, 0], color: '#26a69a', hidden: true },
};

/** Extrude traced outlines ([{ outer, holes }] in pixel coordinates, y down) into a solid. */
function outlinesToGeometry(list) {
  const toPts = (flatPts) => { const out = []; for (let i = 0; i < flatPts.length; i += 2) out.push(new THREE.Vector2(flatPts[i], -flatPts[i + 1])); return out; };
  const shapes = (list ?? []).map((sh) => {
    const s = new THREE.Shape(toPts(sh.outer));
    for (const h of sh.holes ?? []) s.holes.push(new THREE.Path(toPts(h)));
    return s;
  });
  if (!shapes.length) return new THREE.BoxGeometry(1, 1, 1);
  return new THREE.ExtrudeGeometry(shapes, { depth: 1, bevelEnabled: false }).rotateX(-Math.PI / 2);
}

const EXTRUDE = { depth: 1, bevelEnabled: false, curveSegments: 32 };
const clampInt = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, Math.round(+v))) : d);

// Low-poly prisms look better with sharp (flat-shaded) edges.
const flat = (g) => { const n = g.toNonIndexed(); n.deleteAttribute('normal'); n.computeVertexNormals(); return n; };
const facetted = (g, sides) => (sides <= 16 ? flat(g) : g);

function circlePath(path, r, clockwise = false) {
  path.absarc(0, 0, r, 0, Math.PI * 2, clockwise);
  return path;
}

function gearShape(teeth, borePct) {
  const m = 2 / (teeth + 2);                 // module, so the tip diameter is 2
  const pitchR = (m * teeth) / 2;
  const tipR = pitchR + m;
  const rootR = Math.max(pitchR - 1.25 * m, 0.05);
  const step = (Math.PI * 2) / teeth;
  // Angular tooth widths at root and tip (a rounded trapezoid close to an involute profile).
  const wRoot = step * 0.56;
  const wTip = step * 0.24;
  const flankPts = 5;
  const s = new THREE.Shape();
  const pt = (r, a, first) => (first ? s.moveTo(Math.cos(a) * r, Math.sin(a) * r) : s.lineTo(Math.cos(a) * r, Math.sin(a) * r));
  for (let i = 0; i < teeth; i++) {
    const c = i * step;
    pt(rootR, c - step / 2, i === 0);
    for (let k = 0; k <= flankPts; k++) {          // rising flank
      const t = k / flankPts;
      pt(rootR + (tipR - rootR) * t, c - (wRoot + (wTip - wRoot) * Math.pow(t, 0.75)) / 2);
    }
    for (let k = flankPts; k >= 0; k--) {          // falling flank
      const t = k / flankPts;
      pt(rootR + (tipR - rootR) * t, c + (wRoot + (wTip - wRoot) * Math.pow(t, 0.75)) / 2);
    }
  }
  s.closePath();
  const boreR = Math.min((borePct / 100) * tipR, rootR * 0.85);
  if (boreR > 0.01) s.holes.push(circlePath(new THREE.Path(), boreR, true));
  return s;
}

const builders = {
  box: () => new THREE.BoxGeometry(1, 1, 1),
  cylinder: (p) => { const n = clampInt(p.sides, 3, 128, 64); return facetted(new THREE.CylinderGeometry(0.5, 0.5, 1, n).rotateY(Math.PI / n), n); },
  sphere: () => new THREE.SphereGeometry(0.5, 48, 32),
  halfSphere: () => {
    const dome = new THREE.SphereGeometry(1, 48, 16, 0, Math.PI * 2, 0, Math.PI / 2);
    const base = new THREE.CircleGeometry(1, 48).rotateX(Math.PI / 2);
    return mergeGeometries([dome.toNonIndexed(), base.toNonIndexed()]);
  },
  cone: (p) => { const n = clampInt(p.sides, 3, 128, 64); return facetted(new THREE.CylinderGeometry(0, 0.5, 1, n), n); },
  pyramid: (p) => { const n = clampInt(p.sides, 3, 64, 4); return flat(new THREE.ConeGeometry(0.5, 1, n).rotateY(Math.PI / n)); },
  wedge: () => {
    const s = new THREE.Shape();
    s.moveTo(0, 0); s.lineTo(1, 0); s.lineTo(0, 1); s.closePath();
    return new THREE.ExtrudeGeometry(s, EXTRUDE);
  },
  tube: (p) => {
    const wall = Math.min(95, Math.max(2, +p.wall || 28)) / 100;
    const s = circlePath(new THREE.Shape(), 1);
    s.holes.push(circlePath(new THREE.Path(), 1 - wall, true));
    return new THREE.ExtrudeGeometry(s, { ...EXTRUDE, curveSegments: 48 }).rotateX(-Math.PI / 2);
  },
  torus: () => new THREE.TorusGeometry(0.35, 0.15, 24, 64).rotateX(-Math.PI / 2),
  gear: (p) => new THREE.ExtrudeGeometry(
    gearShape(clampInt(p.teeth, 5, 100, 16), Math.min(70, Math.max(0, +p.bore || 0))),
    { ...EXTRUDE, curveSegments: 32 },
  ).rotateX(-Math.PI / 2),
  star: (p) => {
    const n = clampInt(p.points, 3, 30, 5);
    const s = new THREE.Shape();
    for (let i = 0; i < n * 2; i++) {
      const r = i % 2 ? 0.42 : 1;
      const a = Math.PI / 2 + (i * Math.PI) / n;
      i ? s.lineTo(Math.cos(a) * r, Math.sin(a) * r) : s.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    s.closePath();
    return new THREE.ExtrudeGeometry(s, EXTRUDE).rotateX(-Math.PI / 2);
  },
  heart: () => {
    const s = new THREE.Shape();
    s.moveTo(5, 5);
    s.bezierCurveTo(5, 5, 4, 0, 0, 0);
    s.bezierCurveTo(-6, 0, -6, 7, -6, 7);
    s.bezierCurveTo(-6, 11, -3, 15.4, 5, 19);
    s.bezierCurveTo(12, 15.4, 16, 11, 16, 7);
    s.bezierCurveTo(16, 7, 16, 0, 10, 0);
    s.bezierCurveTo(7, 0, 5, 5, 5, 5);
    return new THREE.ExtrudeGeometry(s, { ...EXTRUDE, depth: 5 }).rotateX(Math.PI / 2);
  },
  text: (p) => {
    const str = (p.text ?? '').trim() ? p.text : '?';
    if (!font) return new THREE.BoxGeometry(str.length * 0.7, 0.3, 1); // placeholder until the font loads
    return new TextGeometry(str, { font, size: 1, depth: 0.3, curveSegments: 6, bevelEnabled: false })
      .rotateX(-Math.PI / 2);
  },
  // A traced drawing: params.shapes = [{ outer: [x, y, x, y, ...], holes: [[...], ...] }] in drawing pixels.
  scribble: (p) => outlinesToGeometry(p.shapes),
  svg: (p) => outlinesToGeometry(assets.get(p.asset)?.data),
  mesh: (p) => (assets.has(p.asset) ? decodeMesh(assets.get(p.asset).data) : new THREE.BoxGeometry(1, 1, 1)),
};

// Centre a geometry and squash it into a 1 x 1 x 1 box. Returns its natural size too.
function normalize(g) {
  g.computeBoundingBox();
  const size = g.boundingBox.getSize(new THREE.Vector3());
  const center = g.boundingBox.getCenter(new THREE.Vector3());
  g.translate(-center.x, -center.y, -center.z);
  g.scale(1 / (size.x || 1), 1 / (size.y || 1), 1 / (size.z || 1));
  if (g.attributes.uv) g.deleteAttribute('uv');
  if (!g.attributes.normal) g.computeVertexNormals();
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return { geometry: g, natural: size };
}

/** Shape settings with defaults filled in. */
export const paramsFor = (type, params) => ({ ...(SHAPES[type]?.params ?? {}), ...(params ?? {}) });

const cache = new Map();

export function buildShapeGeometry(type, params) {
  if (!builders[type]) throw new Error(`Unknown shape: ${type}`);
  const p = paramsFor(type, params);
  const key = `${type}:${type === 'text' && font ? 'f:' : ''}${JSON.stringify(p)}`;
  if (!cache.has(key)) {
    if ((type === 'mesh' || type === 'svg') && !assets.has(p.asset)) {
      return normalize(new THREE.BoxGeometry(1, 1, 1)); // data missing: show a stand-in, but don't remember it
    }
    cache.set(key, normalize(builders[type](p)));
    if (cache.size > 400) cache.delete(cache.keys().next().value);
  }
  return cache.get(key);
}

let font = null;
export const hasFont = () => !!font;

export async function loadFont(url) {
  font = await new FontLoader().loadAsync(url);
  return font;
}

// Lets tests (or Node) supply a font that was already parsed.
export function setFont(data) {
  font = new FontLoader().parse(data);
}
