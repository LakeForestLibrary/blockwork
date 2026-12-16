// Shape library: every shape is built as a "unit" geometry that fits exactly
// inside a 1 x 1 x 1 box centred on the origin. An object's size in millimetres
// is then simply its scale, which keeps resizing trivial.
//
// The one exception is shapes with rounded or chamfered edges: an edge of 2 mm
// must stay 2 mm whatever the size, so those are built at their real size
// (then still normalised), and rebuilt when they are resized.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import { assets, decodeMesh } from './assets.js';
import { getFont, isFontLoaded, DEFAULT_FONT } from './fonts.js';
import { extraShapes } from './shapelib.js';

// ---------------------------------------------------------------- settings shown in the side panel
const SIDES = { key: 'sides', label: 'Sides', type: 'number', min: 3, max: 128, step: 1 };
const EDGE_SPEC = [
  { key: 'edgeStyle', label: 'Edges', type: 'select', options: [['sharp', 'Sharp'], ['round', 'Rounded (fillet)'], ['chamfer', 'Chamfered (bevel)']] },
  { key: 'edge', label: 'Edge (mm)', type: 'number', min: 0.1, max: 500, step: 0.1, showIf: (p) => p.edgeStyle !== 'sharp' },
];
const EDGE_DEFAULTS = { edgeStyle: 'sharp', edge: 1 };

// size is [width (x), height (y), depth (z)] in millimetres.
// fitWidth: when settings change, keep the scale and let the width/depth follow the shape's own proportions.
export const SHAPES = {
  box:          { label: 'Box',           size: [20, 20, 20], color: '#e4572e', params: { ...EDGE_DEFAULTS }, spec: [...EDGE_SPEC] },
  cylinder:     { label: 'Cylinder',      size: [20, 20, 20], color: '#f3a712', params: { sides: 64, ...EDGE_DEFAULTS }, spec: [SIDES, ...EDGE_SPEC] },
  sphere:       { label: 'Sphere',        size: [20, 20, 20], color: '#1e88e5' },
  halfSphere:   { label: 'Half sphere',   size: [20, 10, 20], color: '#039be5' },
  cone:         { label: 'Cone',          size: [20, 20, 20], color: '#43a047', params: { sides: 64 }, spec: [SIDES] },
  pyramid:      { label: 'Pyramid',       size: [20, 20, 20], color: '#fdd835', params: { sides: 4 }, spec: [SIDES] },
  polygon:      { label: 'Polygon',       size: [20, 10, 20], color: '#7cb342', base: 'cylinder', params: { sides: 6 } },
  wedge:        { label: 'Wedge',         size: [20, 20, 20], color: '#5e35b1', params: { ...EDGE_DEFAULTS }, spec: [...EDGE_SPEC] },
  tube:         { label: 'Tube',          size: [20, 20, 20], color: '#00897b',
    params: { wall: 28, ...EDGE_DEFAULTS }, spec: [{ key: 'wall', label: 'Wall %', type: 'number', min: 2, max: 95, step: 1 }, ...EDGE_SPEC] },
  torus:        { label: 'Torus',         size: [20, 6, 20],  color: '#d81b60' },
  gear:         { label: 'Gear',          size: [30, 6, 30],  color: '#607d8b',
    params: { teeth: 16, bore: 20, ...EDGE_DEFAULTS },
    spec: [
      { key: 'teeth', label: 'Teeth', type: 'number', min: 5, max: 100, step: 1 },
      { key: 'bore', label: 'Center hole %', type: 'number', min: 0, max: 70, step: 1 },
      ...EDGE_SPEC,
    ] },
  star:         { label: 'Star',          size: [20, 5, 20],  color: '#ffb300',
    params: { points: 5, ...EDGE_DEFAULTS }, spec: [{ key: 'points', label: 'Points', type: 'number', min: 3, max: 30, step: 1 }, ...EDGE_SPEC] },
  heart:        { label: 'Heart',         size: [20, 5, 20],  color: '#e53935', params: { ...EDGE_DEFAULTS }, spec: [...EDGE_SPEC] },
  text:         { label: 'Text',          size: [0, 4, 10],   color: '#3949ab', fitWidth: true,
    params: { text: 'Text', font: DEFAULT_FONT, align: 'center', ...EDGE_DEFAULTS, edge: 0.4 },
    spec: [
      { key: 'text', label: 'Message', type: 'textarea' },
      { key: 'font', label: 'Font', type: 'font' },
      { key: 'align', label: 'Line alignment', type: 'select', options: [['left', 'Left'], ['center', 'Center'], ['right', 'Right']], showIf: (p) => String(p.text).includes('\n') },
      ...EDGE_SPEC,
    ] },
  scribble:     { label: 'Scribble',      size: [0, 5, 0],    color: '#8e24aa', special: 'scribble', fitWidth: true, params: { ...EDGE_DEFAULTS }, spec: [...EDGE_SPEC] },
  boxHole:      { label: 'Box hole',      size: [20, 20, 20], base: 'box', hole: true },
  cylinderHole: { label: 'Cylinder hole', size: [20, 20, 20], base: 'cylinder', hole: true },
  // Made by importing files (not shown in the palette).
  mesh:         { label: 'Imported model', size: [0, 0, 0], color: '#78909c', hidden: true },
  svg:          { label: 'Imported SVG',   size: [0, 5, 0], color: '#26a69a', hidden: true, params: { ...EDGE_DEFAULTS }, spec: [...EDGE_SPEC] },
};

// Palette sections, in order.
export const CATEGORIES = [
  ['basic', 'Basic shapes'],
  ['symbols', 'Symbols'],
  ['text', 'Text & drawing'],
  ['mechanical', 'Mechanical parts'],
  ['maker', 'Library & maker'],
  ['ornaments', 'Ornaments'],
  ['holes', 'Holes'],
];
Object.assign(SHAPES.wedge, { axis: 'z' });
for (const [key, cat] of Object.entries({
  box: 'basic', cylinder: 'basic', sphere: 'basic', halfSphere: 'basic', cone: 'basic', pyramid: 'basic', polygon: 'basic',
  wedge: 'basic', tube: 'basic', torus: 'basic', gear: 'mechanical', star: 'symbols', heart: 'symbols',
  text: 'text', scribble: 'text', boxHole: 'holes', cylinderHole: 'holes',
})) SHAPES[key].cat = cat;

const clampInt = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, Math.round(+v))) : d);

/** Shape settings with defaults filled in. */
export const paramsFor = (type, params) => ({ ...(SHAPES[type]?.params ?? {}), ...(params ?? {}) });

/** Does this shape (with these settings) have rounded or chamfered edges? */
/** Is this shape built for its exact size (rounded edges, mm corner radii…), so it must be rebuilt when resized? */
export function needsSize(type, params) {
  return isEdged(type, params) || !!(SHAPES[type]?.sizeAware && outlines[type]);
}

export function isEdged(type, params) {
  if (!outlines[type] && type !== 'box') return false;
  const p = paramsFor(type, params);
  return (p.edgeStyle === 'round' || p.edgeStyle === 'chamfer') && +p.edge > 0;
}

// ---------------------------------------------------------------- flat outlines that get extruded
// Each returns THREE.Shape[] in any units. "up" outlines are seen from above (y = away from you);
// the wedge's outline is its side profile and is extruded front-to-back instead.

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
    for (let k = 0; k <= flankPts; k++) {
      const t = k / flankPts;
      pt(rootR + (tipR - rootR) * t, c - (wRoot + (wTip - wRoot) * Math.pow(t, 0.75)) / 2);
    }
    for (let k = flankPts; k >= 0; k--) {
      const t = k / flankPts;
      pt(rootR + (tipR - rootR) * t, c + (wRoot + (wTip - wRoot) * Math.pow(t, 0.75)) / 2);
    }
  }
  s.closePath();
  const boreR = Math.min((borePct / 100) * tipR, rootR * 0.85);
  if (boreR > 0.01) s.holes.push(circlePath(new THREE.Path(), boreR, true));
  return s;
}

/** Regular polygon matching the orientation of CylinderGeometry(…, n).rotateY(π / n). */
function polygonShape(n) {
  const a = Math.PI / n;
  const pts = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    const x = Math.sin(t), z = Math.cos(t);
    pts.push(new THREE.Vector2(Math.cos(a) * x + Math.sin(a) * z, -(-Math.sin(a) * x + Math.cos(a) * z)));
  }
  return new THREE.Shape(pts);
}

/** Traced outlines ([{ outer, holes }] in pixels, y down) as shapes. */
function tracedShapes(list) {
  const toPts = (flat) => { const out = []; for (let i = 0; i < flat.length; i += 2) out.push(new THREE.Vector2(flat[i], -flat[i + 1])); return out; };
  return (list ?? []).map((sh) => {
    const s = new THREE.Shape(toPts(sh.outer));
    for (const h of sh.holes ?? []) s.holes.push(new THREE.Path(toPts(h)));
    return s;
  });
}

/** Lay out a (possibly multi-line) message in a font. Returns null while the font is still loading. */
function textShapes(p) {
  const font = getFont(p.font);
  if (!font) return null;
  let lines = String(p.text ?? '').replace(/\r/g, '').split('\n');
  if (!lines.some((l) => l.trim())) lines = ['?'];
  const lineHeight = 1.3;
  const out = [];
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    const parts = font.generateShapes(line, 1).map((s) => s.extractPoints(8));
    let minX = Infinity, maxX = -Infinity;
    for (const { shape } of parts) for (const v of shape) { minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x); }
    if (!Number.isFinite(minX)) return;
    const dx = p.align === 'left' ? -minX : p.align === 'right' ? -maxX : -(minX + maxX) / 2;
    const dy = -i * lineHeight;
    const move = (pts) => pts.map((v) => new THREE.Vector2(v.x + dx, v.y + dy));
    for (const { shape, holes } of parts) {
      const s = new THREE.Shape(move(shape));
      for (const h of holes) s.holes.push(new THREE.Path(move(h)));
      out.push(s);
    }
  });
  return out.length ? out : null;
}

function heartShape() {
  // The classic three.js heart, mirrored so the point faces you.
  const s = new THREE.Shape();
  s.moveTo(5, -5);
  s.bezierCurveTo(5, -5, 4, 0, 0, 0);
  s.bezierCurveTo(-6, 0, -6, -7, -6, -7);
  s.bezierCurveTo(-6, -11, -3, -15.4, 5, -19);
  s.bezierCurveTo(12, -15.4, 16, -11, 16, -7);
  s.bezierCurveTo(16, -7, 16, 0, 10, 0);
  s.bezierCurveTo(7, 0, 5, -5, 5, -5);
  return s;
}

function starShape(n) {
  const s = new THREE.Shape();
  for (let i = 0; i < n * 2; i++) {
    const r = i % 2 ? 0.42 : 1;
    const a = Math.PI / 2 + (i * Math.PI) / n;
    i ? s.lineTo(Math.cos(a) * r, Math.sin(a) * r) : s.moveTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  s.closePath();
  return s;
}

const outlines = {
  cylinder: (p) => [polygonShape(clampInt(p.sides, 3, 128, 64))],
  tube: (p) => {
    const wall = Math.min(95, Math.max(2, +p.wall || 28)) / 100;
    const s = circlePath(new THREE.Shape(), 1);
    s.holes.push(circlePath(new THREE.Path(), 1 - wall, true));
    return [s];
  },
  gear: (p) => [gearShape(clampInt(p.teeth, 5, 100, 16), Math.min(70, Math.max(0, +p.bore || 0)))],
  star: (p) => [starShape(clampInt(p.points, 3, 30, 5))],
  heart: () => [heartShape()],
  text: textShapes,
  scribble: (p) => tracedShapes(p.shapes),
  svg: (p) => tracedShapes(assets.get(p.asset)?.data),
  wedge: () => {
    const s = new THREE.Shape();
    s.moveTo(0, 0); s.lineTo(1, 0); s.lineTo(0, 1); s.closePath();
    return [s];
  },
};
const axisOf = (type) => SHAPES[type]?.axis ?? 'up';

/** Size of a shape's flat outline (w x h) and extrusion depth, in mm, for a 3D size. */
function outlineDims(type, size) {
  const a = axisOf(type);
  if (a === 'z') return { w: size.x, h: size.y, depth: size.z };
  if (a === 'x') return { w: size.z, h: size.y, depth: size.x };
  return { w: size.x, h: size.z, depth: size.y };
}
const defaultDims = (type) => outlineDims(type, new THREE.Vector3(...SHAPES[type].size.map((v) => v || 20)));

// ---------------------------------------------------------------- building

/**
 * Extrude outlines into a solid. With a size (mm) and an edge, the outline is first
 * stretched to the real width/depth so the rounding or bevel is exactly `edge` mm.
 */
function extrude(type, shapes, size, edge, style) {
  const axis = axisOf(type);
  const curveSegments = 32;
  // Work with plain point lists so the outline can be stretched to size.
  const parts = shapes.map((s) => s.extractPoints(curveSegments));
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const { shape } of parts) {
    for (const v of shape) { minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x); minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y); }
  }
  const dims = size ? outlineDims(type, size) : null;
  const [tw, th, depth] = dims ? [dims.w, dims.h, dims.depth] : [maxX - minX, maxY - minY, 1];
  const sx = tw / (maxX - minX || 1);
  const sy = th / (maxY - minY || 1);
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  const fit = (pts) => pts.map((v) => new THREE.Vector2((v.x - cx) * sx, (v.y - cy) * sy));
  const fitted = parts.map(({ shape, holes }) => {
    const s = new THREE.Shape(fit(shape));
    s.holes = holes.map((h) => new THREE.Path(fit(h)));
    return s;
  });
  const e = edge > 0 ? Math.min(edge, depth / 2 - 1e-4) : 0;
  const g = new THREE.ExtrudeGeometry(fitted, {
    depth: Math.max(depth - 2 * e, 1e-4),
    curveSegments: 1,
    bevelEnabled: e > 0,
    bevelThickness: e,
    bevelSize: e,
    bevelOffset: -e,              // keep the outer outline where it was; round inwards
    bevelSegments: style === 'chamfer' ? 1 : 6,
  });
  if (axis === 'z') return g;
  if (axis === 'x') return g.rotateY(Math.PI / 2);
  return g.rotateX(-Math.PI / 2);
}

function chamferedBox(w, h, d, c) {
  // A smaller box "grown" by an octahedron: every edge cut at 45°, corners become triangles.
  const pts = [];
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
    const ix = x * (w / 2 - c), iy = y * (h / 2 - c), iz = z * (d / 2 - c);
    pts.push(new THREE.Vector3(ix + x * c, iy, iz), new THREE.Vector3(ix, iy + y * c, iz), new THREE.Vector3(ix, iy, iz + z * c));
  }
  return new ConvexGeometry(pts);
}

// Low-poly prisms look better with sharp (flat-shaded) edges.
const flat = (g) => { const n = g.index ? g.toNonIndexed() : g.clone(); n.deleteAttribute('normal'); n.computeVertexNormals(); return n; };
const facetted = (g, sides) => (sides <= 16 ? flat(g) : g);

/** The largest edge (mm) that makes sense for this shape at this size. */
export function edgeLimit(type, params, size) {
  const p = paramsFor(type, params);
  const w = Math.abs(size.x), h = Math.abs(size.y), d = Math.abs(size.z);
  const small = Math.min(w, d);
  switch (type) {
    case 'box': return 0.49 * Math.min(w, h, d);
    case 'cylinder': return 0.49 * Math.min(h, small);
    case 'tube': return Math.min(0.49 * h, 0.45 * (Math.min(95, Math.max(2, +p.wall || 28)) / 100) * (small / 2));
    case 'wedge': return 0.2 * Math.min(w, h, d);
    case 'roundRoof': return 0.49 * Math.min(w, h, d);
    case 'text': {
      const lines = Math.max(1, String(p.text ?? '').split('\n').length);
      return Math.min(0.49 * h, 0.06 * (d / lines));
    }
    default:
      if (SHAPES[type]?.edgeMax === 'plate') return 0.49 * Math.min(w, h, d);
      if (axisOf(type) !== 'up') return 0.15 * Math.min(w, h, d);
      return Math.min(0.49 * h, 0.06 * small); // detailed outlines: keep bevels modest
  }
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
  torus: () => new THREE.TorusGeometry(0.35, 0.15, 24, 64).rotateX(-Math.PI / 2),
  mesh: (p) => (assets.has(p.asset) ? decodeMesh(assets.get(p.asset).data) : new THREE.BoxGeometry(1, 1, 1)),
};
// Bring in the extended collection (shapelib.js).
for (const [key, x] of Object.entries(extraShapes({ EDGE_SPEC, EDGE_DEFAULTS, SIDES }))) {
  const { specTail, ...def } = x.def;
  if (specTail) def.spec = [...(def.spec ?? []), ...specTail];
  SHAPES[key] = def;
  if (x.outline) outlines[key] = x.outline;
  if (x.build) builders[key] = x.build;
}

// A ready-made model of the library building, loaded from assets/ (see main.js).
SHAPES.lflModel = { label: 'Lake Forest Library', cat: 'maker', size: [0, 0, 0], special: 'landmark' };

// A palette button that adds a hanging loop to the selection (see main.js).
SHAPES.hangLoop = { label: 'Hanging loop', cat: 'ornaments', size: [0, 0, 0], special: 'loop' };

for (const type of Object.keys(outlines)) {
  if (builders[type]) continue;
  builders[type] = (p) => {
    const shapes = outlines[type](p, defaultDims(type));
    if (!shapes?.length) return placeholder(type, p);
    return extrude(type, shapes, null, 0);
  };
}

function placeholder(type, p) {
  if (type === 'text') {
    // Rough stand-in while the font downloads.
    const lines = String(p.text ?? '').split('\n');
    const longest = Math.max(1, ...lines.map((l) => l.length));
    return new THREE.BoxGeometry(longest * 0.6, 0.3, lines.length * 1.3 - 0.3);
  }
  return new THREE.BoxGeometry(1, 1, 1);
}

function buildEdged(type, p, size) {
  const e = isEdged(type, p) ? Math.min(+p.edge, edgeLimit(type, p, size)) : 0;
  const style = p.edgeStyle;
  if (type === 'box' && e > 0) {
    return style === 'round'
      ? new RoundedBoxGeometry(size.x, size.y, size.z, 6, e)
      : chamferedBox(size.x, size.y, size.z, e);
  }
  const shapes = outlines[type](p, outlineDims(type, size));
  if (!shapes?.length) return placeholder(type, p);
  const n = type === 'cylinder' ? clampInt(p.sides, 3, 128, 64) : 99;
  const g = extrude(type, shapes, size, e, style);
  return type === 'cylinder' && n <= 16 ? flat(g) : g;
}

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

const cache = new Map();
const remember = (key, value) => {
  cache.set(key, value);
  if (cache.size > 400) cache.delete(cache.keys().next().value);
  return value;
};

/**
 * Unit-sized geometry for a shape. `size` (mm, a Vector3) is only needed for
 * shapes with rounded/chamfered edges; without it they are built with sharp edges.
 * `natural` is always the shape's own proportions with sharp edges.
 */
export function buildShapeGeometry(type, params, size) {
  if (!builders[type]) throw new Error(`Unknown shape: ${type}`);
  const p = paramsFor(type, params);
  if (['mesh', 'svg', 'litho', 'cutter', 'stamp'].includes(type) && !assets.has(p.asset)) {
    return normalize(new THREE.BoxGeometry(1, 1, 1)); // data missing: show a stand-in, but don't remember it
  }
  const fontKey = type === 'text' ? `${isFontLoaded(p.font) ? 'f' : 'nof'}:` : '';
  const sharpParams = { ...p, edgeStyle: 'sharp' };
  const sharpKey = `${type}:${fontKey}${JSON.stringify(sharpParams)}`;
  const sharp = cache.get(sharpKey) ?? remember(sharpKey, normalize(builders[type](p)));
  if (!size || !needsSize(type, p) || (type === 'text' && !isFontLoaded(p.font))) return sharp;
  const abs = new THREE.Vector3(Math.abs(size.x), Math.abs(size.y), Math.abs(size.z));
  const key = `${sharpKey}|${p.edgeStyle}:${p.edge}|${abs.toArray().map((v) => v.toFixed(2)).join(',')}`;
  if (!cache.has(key)) remember(key, { geometry: normalize(buildEdged(type, p, abs)).geometry, natural: sharp.natural });
  return cache.get(key);
}
