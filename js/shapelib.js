// The extended shape collection: more basic solids, symbols, mechanical parts and
// library / maker-space pieces. shapes.js merges these into the main shape list.
//
// Each entry has a palette definition (`def`) and either
//   outline(p, dims) -> THREE.Shape[]  flat outline that shapes.js extrudes (supports edges), or
//   build(p)         -> BufferGeometry  a ready-made solid.
// Outlines are extruded upwards unless def.axis says otherwise:
//   'z': the outline is the front view, extruded front-to-back
//   'x': the outline is the side view, extruded left-to-right
// def.fixedSize: the size comes from the settings in mm (threads, Braille, pegs...) and can't be stretched.
// def.natural:   start at the shape's own proportions (max side = largest of def.size).
// def.sizeAware: the outline is drawn at the real size, so corner radii etc. stay in exact mm.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import { combine } from './csg.js';
import { maskToShapes } from './scribble.js';
import { assets, unpackMask } from './assets.js';
import qrcode from './vendor/qrcode.js';

const V2 = (x, y) => new THREE.Vector2(x, y);
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
const deg = (d) => (d * Math.PI) / 180;
const num = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : d);
const int = (v, lo, hi, d) => Math.round(num(v, lo, hi, d));

const polyShape = (pts) => new THREE.Shape(pts.map(([x, y]) => V2(x, y)));
const circlePath = (path, cx, cy, r, cw = false) => { path.absarc(cx, cy, r, 0, Math.PI * 2, cw); return path; };

/** Keep only position + normal, without an index, so pieces can be merged. */
function plain(g) {
  const n = g.index ? g.toNonIndexed() : g.clone();
  for (const k of Object.keys(n.attributes)) if (k !== 'position' && k !== 'normal') n.deleteAttribute(k);
  if (!n.attributes.normal) n.computeVertexNormals();
  return n;
}
const flat = (g) => { const n = plain(g); n.deleteAttribute('normal'); n.computeVertexNormals(); return n; };
const merge = (list) => mergeGeometries(list.map(plain));
const at = (g, x, y, z) => g.translate(x, y, z);

/** Union / subtract solids with the same engine groups use. */
function csg(solids, holes = []) {
  const id = new THREE.Matrix4();
  const items = [
    ...solids.map((geometry) => ({ geometry, matrix: id, hole: false })),
    ...holes.map((geometry) => ({ geometry, matrix: id, hole: true })),
  ];
  return combine(items).geometry;
}

/** Polygon with every corner rounded to radius r (in the polygon's own units). */
function roundCorners(pts, r) {
  const n = pts.length;
  const s = new THREE.Shape();
  for (let i = 0; i < n; i++) {
    const p = pts[i], prev = pts[(i + n - 1) % n], next = pts[(i + 1) % n];
    const d1 = prev.clone().sub(p), d2 = next.clone().sub(p);
    const l1 = d1.length(), l2 = d2.length();
    d1.normalize(); d2.normalize();
    const angle = Math.acos(Math.min(1, Math.max(-1, d1.dot(d2))));
    let t = r > 0 ? r / Math.tan(angle / 2) : 0;
    t = Math.min(t, 0.49 * Math.min(l1, l2));
    const rr = t * Math.tan(angle / 2);
    if (rr < 1e-6) { i === 0 ? s.moveTo(p.x, p.y) : s.lineTo(p.x, p.y); continue; }
    const a = p.clone().addScaledVector(d1, t);
    const b = p.clone().addScaledVector(d2, t);
    const bis = d1.clone().add(d2).normalize();
    const c = p.clone().addScaledVector(bis, rr / Math.sin(angle / 2));
    const a1 = Math.atan2(a.y - c.y, a.x - c.x);
    let a2 = Math.atan2(b.y - c.y, b.x - c.x);
    let delta = a2 - a1;
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta < -Math.PI) delta += Math.PI * 2;
    if (i === 0) s.moveTo(a.x, a.y);
    s.absarc(c.x, c.y, rr, a1, a1 + delta, delta < 0);
  }
  s.closePath();
  return s;
}

const rectPts = (w, h) => [V2(-w / 2, -h / 2), V2(w / 2, -h / 2), V2(w / 2, h / 2), V2(-w / 2, h / 2)];

/** Outline of a shape described by an inside(x, y) test, traced along rays from a centre point. */
function radialOutline(inside, cx, cy, maxR, n = 200) {
  const pts = [];
  for (let k = 0; k < n; k++) {
    const t = (k / n) * Math.PI * 2;
    const dx = Math.cos(t), dy = Math.sin(t);
    let r = maxR;
    const step = maxR / 300;
    while (r > 0 && !inside(cx + dx * r, cy + dy * r)) r -= step;
    let lo = r, hi = r + step; // refine the edge
    for (let i = 0; i < 10; i++) { const m = (lo + hi) / 2; inside(cx + dx * m, cy + dy * m) ? (lo = m) : (hi = m); }
    pts.push(V2(cx + dx * lo, cy + dy * lo));
  }
  return new THREE.Shape(pts);
}

/** Turn a solid so one of its faces lies flat on the workplane. */
function faceDown(g) {
  const n = plain(g);
  const p = n.attributes.position;
  const a = V3().fromBufferAttribute(p, 0), b = V3().fromBufferAttribute(p, 1), c = V3().fromBufferAttribute(p, 2);
  const normal = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
  n.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(normal, V3(0, -1, 0)));
  return n;
}

/** A curve for sweeping a profile along an arc (in the XZ plane) or a helix. */
class SweepCurve extends THREE.Curve {
  constructor(fn) { super(); this.fn = fn; }
  getPoint(t, target = new THREE.Vector3()) { return target.copy(this.fn(t)); }
}

// ---------------------------------------------------------------- threads
/**
 * A threaded rod as one closed surface: radius varies with angle and height to
 * follow a 60° thread. Standing on y = 0, `length` mm tall.
 */
function threadedRod(diameter, length, pitch, grow = 0) {
  const rMajor = diameter / 2 + grow;
  const depth = 0.6134 * pitch;
  const rMinor = rMajor - depth;
  const nA = 48;
  const nY = Math.max(8, Math.ceil((length / pitch) * 16));
  const pos = [];
  for (let j = 0; j <= nY; j++) {
    const y = (j / nY) * length;
    for (let i = 0; i < nA; i++) {
      const a = (i / nA) * Math.PI * 2;
      let u = (y / pitch - a / (Math.PI * 2)) % 1;
      if (u < 0) u += 1;
      const tooth = Math.min(1, (1 - Math.abs(2 * u - 1)) * 1.3); // flat crest
      // Fade the thread out at both ends so the rod starts cleanly.
      const fade = Math.min(1, y / (pitch * 0.5), (length - y) / (pitch * 0.5));
      const r = rMinor + depth * tooth * Math.max(0, fade) + (1 - Math.max(0, fade)) * 0;
      pos.push(Math.cos(a) * r, y, Math.sin(a) * r);
    }
  }
  const bottom = pos.length / 3; pos.push(0, 0, 0);
  const top = bottom + 1; pos.push(0, length, 0);
  const idx = [];
  const v = (j, i) => j * nA + (i % nA);
  for (let j = 0; j < nY; j++) {
    for (let i = 0; i < nA; i++) {
      idx.push(v(j, i), v(j + 1, i), v(j, i + 1));
      idx.push(v(j, i + 1), v(j + 1, i), v(j + 1, i + 1));
    }
  }
  for (let i = 0; i < nA; i++) {
    idx.push(bottom, v(0, i), v(0, i + 1));
    idx.push(top, v(nY, i + 1), v(nY, i));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const hexPrism = (acrossFlats, height) => {
  const r = acrossFlats / 2 / Math.cos(Math.PI / 6);
  return flat(new THREE.CylinderGeometry(r, r, height, 6).rotateY(Math.PI / 6));
};

// ---------------------------------------------------------------- Braille (Grade 1, uncontracted English)
const BRAILLE = {
  a: [1], b: [1, 2], c: [1, 4], d: [1, 4, 5], e: [1, 5], f: [1, 2, 4], g: [1, 2, 4, 5], h: [1, 2, 5], i: [2, 4], j: [2, 4, 5],
  k: [1, 3], l: [1, 2, 3], m: [1, 3, 4], n: [1, 3, 4, 5], o: [1, 3, 5], p: [1, 2, 3, 4], q: [1, 2, 3, 4, 5], r: [1, 2, 3, 5],
  s: [2, 3, 4], t: [2, 3, 4, 5], u: [1, 3, 6], v: [1, 2, 3, 6], w: [2, 4, 5, 6], x: [1, 3, 4, 6], y: [1, 3, 4, 5, 6], z: [1, 3, 5, 6],
  ',': [2], ';': [2, 3], ':': [2, 5], '.': [2, 5, 6], '!': [2, 3, 5], '?': [2, 3, 6], "'": [3], '-': [3, 6], '"': [2, 3, 6],
};
const DIGIT = { 1: 'a', 2: 'b', 3: 'c', 4: 'd', 5: 'e', 6: 'f', 7: 'g', 8: 'h', 9: 'i', 0: 'j' };
const NUMBER_SIGN = [3, 4, 5, 6];
const CAPITAL_SIGN = [6];
const LETTER_SIGN = [5, 6];

/** Text -> lines of Braille cells (each cell a list of dot numbers; [] = space). */
export function toBraille(text) {
  return String(text ?? '').replace(/\r/g, '').split('\n').map((line) => {
    const cells = [];
    let numberMode = false;
    for (const ch of line) {
      if (ch === ' ') { cells.push([]); numberMode = false; continue; }
      if (/[0-9]/.test(ch)) {
        if (!numberMode) { cells.push(NUMBER_SIGN); numberMode = true; }
        cells.push(BRAILLE[DIGIT[ch]]);
        continue;
      }
      const lower = ch.toLowerCase();
      if (!BRAILLE[lower]) continue; // characters without a Grade 1 sign are skipped
      if (numberMode && /[a-j]/.test(lower)) cells.push(LETTER_SIGN);
      if (!/[a-z]/.test(lower)) { cells.push(BRAILLE[lower]); continue; }
      numberMode = false;
      if (ch !== lower) cells.push(CAPITAL_SIGN);
      cells.push(BRAILLE[lower]);
    }
    return cells;
  });
}
export const brailleUnicode = (text) => toBraille(text)
  .map((cells) => cells.map((dots) => String.fromCharCode(0x2800 + dots.reduce((m, d) => m | (1 << (d - 1)), 0))).join(''))
  .join('\n');

// ---------------------------------------------------------------- distance map
/** For every pixel, the distance (in pixels) to the nearest filled pixel (exact, Felzenszwalb & Huttenlocher). */
export function distanceMap(mask, w, h) {
  const INF = 1e20;
  const f = new Float64Array(Math.max(w, h));
  const d = new Float64Array(Math.max(w, h));
  const v = new Int32Array(Math.max(w, h));
  const z = new Float64Array(Math.max(w, h) + 1);
  const grid = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) grid[i] = mask[i] ? 0 : INF;
  const pass = (n) => {
    let k = 0;
    v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < n; q++) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
      k++; v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; d[q] = (q - v[k]) * (q - v[k]) + f[v[k]]; }
  };
  for (let x = 0; x < w; x++) { for (let y = 0; y < h; y++) f[y] = grid[y * w + x]; pass(h); for (let y = 0; y < h; y++) grid[y * w + x] = d[y]; }
  for (let y = 0; y < h; y++) { for (let x = 0; x < w; x++) f[x] = grid[y * w + x]; pass(w); for (let x = 0; x < w; x++) grid[y * w + x] = Math.sqrt(d[x]); }
  return grid;
}

/** Extrude traced pixel outlines (y down) to a height, `mm` millimetres per pixel, centred on the grid. */
function extrudeMask(mask, w, h, mm, height, y0 = 0) {
  const shapes = maskToShapes(mask, w, h, { tolerance: 0.5 }).map((sh) => {
    const pts = (flatPts) => { const out = []; for (let i = 0; i < flatPts.length; i += 2) out.push(V2((flatPts[i] - w / 2) * mm, -(flatPts[i + 1] - h / 2) * mm)); return out; };
    const s = new THREE.Shape(pts(sh.outer));
    s.holes = (sh.holes ?? []).map((hh) => new THREE.Path(pts(hh)));
    return s;
  });
  if (!shapes.length) return null;
  return new THREE.ExtrudeGeometry(shapes, { depth: height, bevelEnabled: false, curveSegments: 1 }).rotateX(-Math.PI / 2).translate(0, y0, 0);
}

// ---------------------------------------------------------------- the shapes
export function extraShapes({ EDGE_SPEC, EDGE_DEFAULTS, SIDES }) {
  const edges = (more = {}) => ({ params: { ...EDGE_DEFAULTS, ...more }, specTail: EDGE_SPEC });
  const S = {};
  const add = (key, def, impl) => { S[key] = { def, ...impl }; };

  // ================= basic solids
  add('roof', { label: 'Roof', cat: 'basic', size: [20, 20, 20], color: '#c62828', axis: 'x', ...edges() }, {
    outline: () => [polyShape([[0, 0], [1, 0], [0.5, 1]])],
  });
  add('roundRoof', { label: 'Round roof', cat: 'basic', size: [20, 10, 20], color: '#ef6c00', axis: 'x', ...edges() }, {
    outline: () => { const s = new THREE.Shape(); s.moveTo(-1, 0); s.absarc(0, 0, 1, Math.PI, 0, true); s.closePath(); return [s]; },
  });
  add('frustum', { label: 'Frustum', cat: 'basic', size: [20, 15, 20], color: '#7e57c2', params: { sides: 64, top: 50 },
    spec: [SIDES, { key: 'top', label: 'Top size %', type: 'number', min: 0, max: 100, step: 1 }] }, {
    build: (p) => {
      const n = int(p.sides, 3, 128, 64);
      const g = new THREE.CylinderGeometry(0.5 * num(p.top, 0, 100, 50) / 100, 0.5, 1, n).rotateY(Math.PI / n);
      return n <= 16 ? flat(g) : g;
    },
  });
  add('paraboloid', { label: 'Paraboloid', cat: 'basic', size: [20, 20, 20], color: '#26a69a' }, {
    build: () => {
      const pts = [];
      for (let i = 0; i <= 32; i++) { const r = 1 - i / 32; pts.push(V2(r, 1 - r * r)); }
      return merge([new THREE.LatheGeometry(pts, 48), new THREE.CircleGeometry(1, 48).rotateX(Math.PI / 2)]);
    },
  });
  add('capsule', { label: 'Capsule', cat: 'basic', size: [12, 30, 12], color: '#5c6bc0' }, {
    build: () => new THREE.CapsuleGeometry(0.5, 1, 12, 40),
  });
  add('egg', { label: 'Egg', cat: 'basic', size: [16, 21, 16], color: '#ffe0b2' }, {
    build: () => {
      const pts = [];
      for (let i = 0; i <= 48; i++) {
        const t = i / 48;
        pts.push(V2(0.5 * Math.sin(Math.PI * t) * (1 + 0.16 * Math.cos(Math.PI * t)), (1 - Math.cos(Math.PI * t)) / 2));
      }
      pts[0].x = 0; pts[48].x = 0;
      return new THREE.LatheGeometry(pts, 48);
    },
  });
  add('ellipsoid', { label: 'Ellipsoid', cat: 'basic', size: [30, 16, 20], color: '#42a5f5', base: 'sphere' }, {});
  add('ring', { label: 'Ring', cat: 'basic', size: [20, 3, 20], color: '#ab47bc', base: 'tube', params: { wall: 25 } }, {});
  add('arcTube', { label: 'Elbow / arc', cat: 'basic', size: [30, 9, 30], color: '#8d6e63', natural: true,
    params: { angle: 90, thickness: 30 },
    spec: [
      { key: 'angle', label: 'Angle °', type: 'number', min: 10, max: 355, step: 5 },
      { key: 'thickness', label: 'Thickness %', type: 'number', min: 5, max: 90, step: 1 },
    ] }, {
    build: (p) => {
      const angle = deg(num(p.angle, 10, 355, 90));
      const r = num(p.thickness, 5, 90, 30) / 100 / 2;
      const path = new SweepCurve((t) => V3(Math.cos(angle * t), 0, Math.sin(angle * t)));
      return new THREE.ExtrudeGeometry(circlePath(new THREE.Shape(), 0, 0, r), {
        steps: Math.max(8, Math.round((angle / Math.PI) * 40)), bevelEnabled: false, extrudePath: path, curveSegments: 20,
      });
    },
  });
  add('pie', { label: 'Pie slice', cat: 'basic', size: [20, 6, 20], color: '#fbc02d', ...edges({ angle: 270 }),
    spec: [{ key: 'angle', label: 'Angle °', type: 'number', min: 5, max: 355, step: 5 }] }, {
    outline: (p) => {
      const a = deg(num(p.angle, 5, 355, 270));
      const s = new THREE.Shape();
      s.moveTo(0, 0);
      s.absarc(0, 0, 1, (Math.PI * 2 - a) / 2, (Math.PI * 2 - a) / 2 + a, false);
      s.closePath();
      return [s];
    },
  });
  add('tetrahedron', { label: 'Tetrahedron', cat: 'basic', size: [20, 20, 20], color: '#ec407a', natural: true }, { build: () => faceDown(new THREE.TetrahedronGeometry(1)) });
  add('octahedron', { label: 'Octahedron', cat: 'basic', size: [20, 20, 20], color: '#29b6f6', natural: true }, { build: () => faceDown(new THREE.OctahedronGeometry(1)) });
  add('dodecahedron', { label: 'Dodecahedron', cat: 'basic', size: [20, 20, 20], color: '#66bb6a', natural: true }, { build: () => faceDown(new THREE.DodecahedronGeometry(1)) });
  add('icosahedron', { label: 'Icosahedron', cat: 'basic', size: [20, 20, 20], color: '#ffa726', natural: true }, { build: () => faceDown(new THREE.IcosahedronGeometry(1)) });
  add('gem', { label: 'Gem', cat: 'basic', size: [20, 15, 20], color: '#4dd0e1', natural: true }, {
    build: () => {
      const pts = [];
      for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; pts.push(V3(Math.cos(a) * 0.55, 0.42, Math.sin(a) * 0.55)); }
      for (let i = 0; i < 8; i++) { const a = ((i + 0.5) / 8) * Math.PI * 2; pts.push(V3(Math.cos(a) * 0.85, 0.27, Math.sin(a) * 0.85)); }
      for (let i = 0; i < 16; i++) { const a = (i / 16) * Math.PI * 2; pts.push(V3(Math.cos(a), 0.1, Math.sin(a)), V3(Math.cos(a), 0.05, Math.sin(a))); }
      pts.push(V3(0, -0.8, 0));
      return new ConvexGeometry(pts);
    },
  });

  // ================= symbols (flat outlines)
  const sym = (key, label, size, color, outline, more = {}) =>
    add(key, { label, cat: 'symbols', size, color, ...edges(more.params), ...(more.spec ? { spec: more.spec } : {}), ...(more.def ?? {}) }, { outline });
  sym('arrow', 'Arrow', [24, 5, 14], '#1e88e5', () => [polyShape([[-1, -0.25], [0.2, -0.25], [0.2, -0.6], [1, 0], [0.2, 0.6], [0.2, 0.25], [-1, 0.25]])]);
  sym('plus', 'Plus / cross', [20, 5, 20], '#e53935', () => {
    const a = 0.32;
    return [polyShape([[-a, -1], [a, -1], [a, -a], [1, -a], [1, a], [a, a], [a, 1], [-a, 1], [-a, a], [-1, a], [-1, -a], [-a, -a]])];
  });
  sym('crescent', 'Crescent moon', [18, 5, 22], '#fdd835', () => {
    const d = 0.5, R2 = 0.85;
    const x = (d * d + 1 - R2 * R2) / (2 * d), y = Math.sqrt(1 - x * x);
    const s = new THREE.Shape();
    const a = Math.atan2(y, x);
    s.moveTo(x, y);
    s.absarc(0, 0, 1, a, Math.PI * 2 - a, false);
    s.absarc(d, 0, R2, Math.atan2(-y, x - d), Math.atan2(y, x - d), true);
    s.closePath();
    return [s];
  });
  sym('lightning', 'Lightning bolt', [14, 5, 24], '#ffb300', () => [polyShape([[0.15, 1], [-0.6, -0.1], [-0.05, -0.1], [-0.35, -1], [0.6, 0.25], [0.08, 0.25], [0.45, 1]])]);
  sym('cloud', 'Cloud', [28, 5, 18], '#90caf9', () => {
    const blobs = [[-0.55, -0.05, 0.38], [-0.12, 0.22, 0.5], [0.38, 0.12, 0.42], [0.72, -0.12, 0.3]];
    const inside = (x, y) => blobs.some(([cx, cy, r]) => (x - cx) ** 2 + (y - cy) ** 2 < r * r)
      || (x > -0.75 && x < 0.85 && y > -0.42 && y < -0.05);
    return [radialOutline(inside, 0.05, -0.05, 1.3, 240)];
  });
  sym('speech', 'Speech bubble', [24, 5, 20], '#81d4fa', () => {
    const rr = (x, y) => { // rounded rectangle 2 x 1.4 with corner 0.3
      const ax = Math.max(Math.abs(x) - 0.7, 0), ay = Math.max(Math.abs(y - 0.15) - 0.4, 0);
      return ax * ax + ay * ay < 0.09;
    };
    const T = [[-0.55, -0.3], [-0.1, -0.3], [-0.75, -0.95]]; // the tail, a triangle below the bubble
    const sign = (ax, ay, bx, by, cx, cy) => (ax - cx) * (by - cy) - (bx - cx) * (ay - cy);
    const tail = (x, y) => {
      const d1 = sign(x, y, ...T[0], ...T[1]), d2 = sign(x, y, ...T[1], ...T[2]), d3 = sign(x, y, ...T[2], ...T[0]);
      return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
    };
    return [radialOutline((x, y) => rr(x, y) || tail(x, y), 0, 0.1, 1.4, 260)];
  });
  sym('check', 'Checkmark', [22, 5, 18], '#43a047', () => [polyShape([[-1, 0.05], [-0.65, 0.42], [-0.25, 0.02], [0.65, 0.95], [1, 0.6], [-0.25, -0.68]])]);
  sym('shield', 'Shield', [20, 5, 24], '#3949ab', () => {
    const s = new THREE.Shape();
    s.moveTo(-1, 1); s.lineTo(1, 1); s.lineTo(1, 0.2);
    s.quadraticCurveTo(1, -0.6, 0, -1); s.quadraticCurveTo(-1, -0.6, -1, 0.2); s.closePath();
    return [s];
  });
  sym('badge', 'Badge / seal', [24, 4, 24], '#d4af37', (p) => {
    const n = int(p.points, 6, 60, 16);
    const pts = [];
    for (let i = 0; i < n * 8; i++) {
      const t = (i / (n * 8)) * Math.PI * 2;
      const r = 1 - 0.09 * (0.5 + 0.5 * Math.cos(n * t));
      pts.push(V2(Math.cos(t) * r, Math.sin(t) * r));
    }
    return [new THREE.Shape(pts)];
  }, { params: { points: 16 }, spec: [{ key: 'points', label: 'Scallops', type: 'number', min: 6, max: 60, step: 1 }] });
  sym('puzzle', 'Puzzle piece', [20, 4, 20], '#8bc34a', () => {
    const s = new THREE.Shape();
    const corners = [V2(-0.7, -0.7), V2(0.7, -0.7), V2(0.7, 0.7), V2(-0.7, 0.7)];
    const kinds = [-1, 1, 1, -1]; // bottom: blank, right: tab, top: tab, left: blank
    s.moveTo(corners[0].x, corners[0].y);
    for (let e = 0; e < 4; e++) {
      const A = corners[e], B = corners[(e + 1) % 4];
      const d = B.clone().sub(A).normalize();
      const n = V2(d.y, -d.x); // outward
      const M = A.clone().add(B).multiplyScalar(0.5);
      const C = M.clone().addScaledVector(n, kinds[e] * 0.16);
      const P1 = M.clone().addScaledVector(d, -0.12), P2 = M.clone().addScaledVector(d, 0.12);
      s.lineTo(P1.x, P1.y);
      s.absarc(C.x, C.y, 0.2, Math.atan2(P1.y - C.y, P1.x - C.x), Math.atan2(P2.y - C.y, P2.x - C.x), kinds[e] < 0);
      s.lineTo(B.x, B.y);
    }
    return [s];
  });
  add('roundedRect', { label: 'Rounded rectangle', cat: 'symbols', size: [30, 5, 20], color: '#00acc1', sizeAware: true, edgeMax: 'plate',
    ...edges({ corner: 4 }), spec: [{ key: 'corner', label: 'Corner radius (mm)', type: 'number', min: 0, max: 200, step: 0.5 }] }, {
    outline: (p, dims) => [roundCorners(rectPts(dims.w, dims.h), num(p.corner, 0, 200, 4))],
  });
  add('roundedPolygon', { label: 'Rounded polygon', cat: 'symbols', size: [24, 5, 24], color: '#9ccc65', sizeAware: true, edgeMax: 'plate',
    ...edges({ sides: 6, corner: 3 }),
    spec: [SIDES, { key: 'corner', label: 'Corner radius (mm)', type: 'number', min: 0, max: 200, step: 0.5 }] }, {
    outline: (p, dims) => {
      const n = int(p.sides, 3, 64, 6);
      const pts = [];
      for (let i = 0; i < n; i++) {
        const a = Math.PI / 2 + (i / n) * Math.PI * 2;
        pts.push(V2((Math.cos(a) * dims.w) / 2, (Math.sin(a) * dims.h) / 2));
      }
      return [roundCorners(pts, num(p.corner, 0, 200, 3))];
    },
  });

  // ================= mechanical parts
  add('bolt', { label: 'Bolt', cat: 'mechanical', size: [10, 24, 10], color: '#90a4ae', fixedSize: true,
    params: { diameter: 6, length: 20, pitch: 1, head: 10, headHeight: 4 },
    spec: [
      { key: 'diameter', label: 'Thread Ø (mm)', type: 'number', min: 2, max: 40, step: 0.5 },
      { key: 'pitch', label: 'Pitch (mm)', type: 'number', min: 0.4, max: 6, step: 0.05 },
      { key: 'length', label: 'Length (mm)', type: 'number', min: 2, max: 150, step: 1 },
      { key: 'head', label: 'Head width (mm)', type: 'number', min: 3, max: 80, step: 0.5 },
      { key: 'headHeight', label: 'Head height (mm)', type: 'number', min: 1, max: 40, step: 0.5 },
      { key: '_note', type: 'note', text: () => 'Common sizes: M3 = 3 mm, pitch 0.5 · M4 = 4, 0.7 · M5 = 5, 0.8 · M6 = 6, 1 · M8 = 8, 1.25. Threads print best at 6 mm and up.' },
    ] }, {
    build: (p) => {
      const d = num(p.diameter, 2, 40, 6), L = num(p.length, 2, 150, 20), pitch = num(p.pitch, 0.4, 6, 1);
      const headH = num(p.headHeight, 1, 40, 4), head = Math.max(num(p.head, 3, 80, 10), d * 1.2);
      return csg([threadedRod(d, L + 0.2, pitch), at(hexPrism(head, headH), 0, L + headH / 2, 0)]);
    },
  });
  add('nut', { label: 'Nut', cat: 'mechanical', size: [10, 5, 10], color: '#b0bec5', fixedSize: true,
    params: { diameter: 6, pitch: 1, width: 10, height: 5, clearance: 0.2 },
    spec: [
      { key: 'diameter', label: 'Thread Ø (mm)', type: 'number', min: 2, max: 40, step: 0.5 },
      { key: 'pitch', label: 'Pitch (mm)', type: 'number', min: 0.4, max: 6, step: 0.05 },
      { key: 'width', label: 'Width (mm)', type: 'number', min: 3, max: 80, step: 0.5 },
      { key: 'height', label: 'Height (mm)', type: 'number', min: 1, max: 40, step: 0.5 },
      { key: 'clearance', label: 'Fit gap (mm)', type: 'number', min: 0, max: 1, step: 0.05 },
    ] }, {
    build: (p) => {
      const d = num(p.diameter, 2, 40, 6), pitch = num(p.pitch, 0.4, 6, 1), H = num(p.height, 1, 40, 5);
      const W = Math.max(num(p.width, 3, 80, 10), d * 1.3);
      const hole = at(threadedRod(d, H + 2 * pitch, pitch, num(p.clearance, 0, 1, 0.2)), 0, -pitch, 0);
      return csg([at(hexPrism(W, H), 0, H / 2, 0)], [hole]);
    },
  });
  add('spring', { label: 'Spring / helix', cat: 'mechanical', size: [20, 25, 20], color: '#78909c', fixedSize: true,
    params: { coil: 20, wire: 2, pitch: 5, turns: 5 },
    spec: [
      { key: 'coil', label: 'Coil Ø (mm)', type: 'number', min: 3, max: 150, step: 0.5 },
      { key: 'wire', label: 'Wire Ø (mm)', type: 'number', min: 0.5, max: 20, step: 0.1 },
      { key: 'pitch', label: 'Pitch (mm)', type: 'number', min: 0.5, max: 50, step: 0.5 },
      { key: 'turns', label: 'Turns', type: 'number', min: 0.5, max: 40, step: 0.5 },
    ] }, {
    build: (p) => {
      const wire = num(p.wire, 0.5, 20, 2), coil = Math.max(num(p.coil, 3, 150, 20), wire * 2.5);
      const pitch = Math.max(num(p.pitch, 0.5, 50, 5), wire * 1.05), turns = num(p.turns, 0.5, 40, 5);
      const R = coil / 2 - wire / 2;
      const helix = new SweepCurve((t) => {
        const a = t * turns * Math.PI * 2;
        return V3(Math.cos(a) * R, t * turns * pitch, Math.sin(a) * R);
      });
      return new THREE.ExtrudeGeometry(circlePath(new THREE.Shape(), 0, 0, wire / 2), {
        steps: Math.ceil(turns * 40), bevelEnabled: false, extrudePath: helix, curveSegments: 14,
      });
    },
  });
  add('rack', { label: 'Rack gear', cat: 'mechanical', size: [63, 8.5, 6], color: '#607d8b', fixedSize: true,
    params: { module: 2, teeth: 10, thickness: 6, base: 4 },
    spec: [
      { key: 'module', label: 'Module (mm)', type: 'number', min: 0.5, max: 10, step: 0.1 },
      { key: 'teeth', label: 'Teeth', type: 'number', min: 2, max: 100, step: 1 },
      { key: 'thickness', label: 'Thickness (mm)', type: 'number', min: 1, max: 100, step: 0.5 },
      { key: 'base', label: 'Base height (mm)', type: 'number', min: 0.5, max: 50, step: 0.5 },
      { key: '_note', type: 'note', text: (p) => `Meshes with a Gear whose W and L are ${num(p.module, 0.5, 10, 2)} × (teeth + 2) mm.` },
    ] }, {
    build: (p) => {
      const m = num(p.module, 0.5, 10, 2), n = int(p.teeth, 2, 100, 10), base = num(p.base, 0.5, 50, 4);
      const pitch = Math.PI * m, tan = Math.tan(deg(20));
      const rootW = pitch / 2 + 2 * 1.25 * m * tan, tipW = Math.max(pitch / 2 - 2 * m * tan, 0.05);
      const top = base + 2.25 * m, L = n * pitch;
      const pts = [[0, 0], [L, 0], [L, base]];
      for (let i = n - 1; i >= 0; i--) {
        const c = pitch * (i + 0.5);
        pts.push([c + rootW / 2, base], [c + tipW / 2, top], [c - tipW / 2, top], [c - rootW / 2, base]);
      }
      pts.push([0, base]);
      return new THREE.ExtrudeGeometry(polyShape(pts), { depth: num(p.thickness, 1, 100, 6), bevelEnabled: false });
    },
  });
  add('hinge', { label: 'Hinge leaf', cat: 'mechanical', size: [40, 6, 20], color: '#a1887f', fixedSize: true,
    params: { width: 40, length: 20, thickness: 2.5, knuckles: 5, pin: 2.5, clearance: 0.3 },
    spec: [
      { key: 'width', label: 'Width (mm)', type: 'number', min: 10, max: 200, step: 1 },
      { key: 'length', label: 'Leaf length (mm)', type: 'number', min: 5, max: 150, step: 1 },
      { key: 'thickness', label: 'Thickness (mm)', type: 'number', min: 1, max: 10, step: 0.5 },
      { key: 'knuckles', label: 'Knuckles', type: 'number', min: 3, max: 15, step: 2 },
      { key: 'pin', label: 'Pin hole Ø (mm)', type: 'number', min: 0.5, max: 10, step: 0.1 },
      { key: 'clearance', label: 'Fit gap (mm)', type: 'number', min: 0.1, max: 1, step: 0.05 },
      { key: '_note', type: 'note', text: () => 'Print two leaves, turn one around so the knuckles interlock, and push a pin (nail, filament or wire) through.' },
    ] }, {
    build: (p) => {
      const W = num(p.width, 10, 200, 40), Lf = num(p.length, 5, 150, 20), t = num(p.thickness, 1, 10, 2.5);
      const k = int(p.knuckles, 3, 15, 5) | 1, pin = num(p.pin, 0.5, 10, 2.5), gap = num(p.clearance, 0.1, 1, 0.3);
      const D = Math.max(t * 2, pin + 3);
      const seg = (W - (k - 1) * gap) / k;
      const solids = [at(new THREE.BoxGeometry(W, t, Lf), W / 2, t / 2, D / 2 + gap + Lf / 2)];
      const holes = [at(new THREE.CylinderGeometry(pin / 2, pin / 2, W + 2, 24).rotateZ(Math.PI / 2), W / 2, D / 2, 0)];
      for (let i = 0; i < k; i++) {
        const x = i * (seg + gap) + seg / 2;
        if (i % 2 === 0) {
          solids.push(at(new THREE.CylinderGeometry(D / 2, D / 2, seg, 32).rotateZ(Math.PI / 2), x, D / 2, 0));
          solids.push(at(new THREE.BoxGeometry(seg, t, D / 2 + gap + 0.5), x, t / 2, (D / 2 + gap + 0.5) / 2));
        }
      }
      return csg(solids, holes);
    },
  });
  add('snapClip', { label: 'Snap-fit hook', cat: 'mechanical', size: [8, 24, 6], color: '#26a69a', axis: 'z' }, {
    outline: () => [polyShape([[0, 0], [8, 0], [8, 4], [1.6, 4], [1.6, 20.5], [2.8, 21.4], [1.6, 24], [0, 24]])],
  });
  add('peg', { label: 'Peg', cat: 'mechanical', size: [5, 12, 5], color: '#8d6e63', fixedSize: true,
    params: { diameter: 5, length: 12 },
    spec: [
      { key: 'diameter', label: 'Ø (mm)', type: 'number', min: 1, max: 50, step: 0.1 },
      { key: 'length', label: 'Length (mm)', type: 'number', min: 1, max: 150, step: 0.5 },
      { key: '_note', type: 'note', text: () => 'Pair it with a Peg hole of the same size; the hole adds the fit gap.' },
    ] }, {
    build: (p) => {
      const r = num(p.diameter, 1, 50, 5) / 2, L = num(p.length, 1, 150, 12), c = Math.min(r * 0.3, 0.6);
      return merge([
        new THREE.CylinderGeometry(r, r, L - c, 48, 1, true).translate(0, (L - c) / 2, 0),
        new THREE.CircleGeometry(r, 48).rotateX(Math.PI / 2),
        new THREE.CylinderGeometry(r - c, r, c, 48, 1, true).translate(0, L - c / 2, 0),
        new THREE.CircleGeometry(r - c, 48).rotateX(-Math.PI / 2).translate(0, L, 0),
      ]);
    },
  });
  add('pegHole', { label: 'Peg hole', cat: 'holes', size: [5.4, 12.5, 5.4], hole: true, fixedSize: true,
    params: { diameter: 5, length: 12, clearance: 0.2 },
    spec: [
      { key: 'diameter', label: 'Peg Ø (mm)', type: 'number', min: 1, max: 50, step: 0.1 },
      { key: 'length', label: 'Depth (mm)', type: 'number', min: 1, max: 150, step: 0.5 },
      { key: 'clearance', label: 'Fit gap (mm)', type: 'number', min: 0, max: 1, step: 0.05 },
    ] }, {
    build: (p) => {
      const r = num(p.diameter, 1, 50, 5) / 2 + num(p.clearance, 0, 1, 0.2);
      return new THREE.CylinderGeometry(r, r, num(p.length, 1, 150, 12) + 0.5, 48);
    },
  });
  add('pipeElbow', { label: 'Pipe elbow', cat: 'mechanical', size: [40, 20, 40], color: '#4db6ac', fixedSize: true,
    params: { diameter: 20, wall: 2, bend: 20, angle: 90 },
    spec: [
      { key: 'diameter', label: 'Outer Ø (mm)', type: 'number', min: 3, max: 150, step: 0.5 },
      { key: 'wall', label: 'Wall (mm)', type: 'number', min: 0.4, max: 20, step: 0.1 },
      { key: 'bend', label: 'Bend radius (mm)', type: 'number', min: 2, max: 300, step: 1 },
      { key: 'angle', label: 'Angle °', type: 'number', min: 10, max: 180, step: 5 },
    ] }, {
    build: (p) => {
      const R = num(p.diameter, 3, 150, 20) / 2, wall = Math.min(num(p.wall, 0.4, 20, 2), R * 0.9);
      const bend = Math.max(num(p.bend, 2, 300, 20), R * 1.05), angle = deg(num(p.angle, 10, 180, 90));
      const ring = circlePath(new THREE.Shape(), 0, 0, R);
      ring.holes.push(circlePath(new THREE.Path(), 0, 0, R - wall, true));
      const path = new SweepCurve((t) => V3(Math.cos(angle * t) * bend, 0, Math.sin(angle * t) * bend));
      return new THREE.ExtrudeGeometry(ring, { steps: Math.max(12, Math.round((angle / Math.PI) * 48)), bevelEnabled: false, extrudePath: path, curveSegments: 24 });
    },
  });
  add('pipeTee', { label: 'Pipe T-joint', cat: 'mechanical', size: [60, 20, 40], color: '#4db6ac', fixedSize: true,
    params: { diameter: 20, wall: 2, arm: 30 },
    spec: [
      { key: 'diameter', label: 'Outer Ø (mm)', type: 'number', min: 3, max: 150, step: 0.5 },
      { key: 'wall', label: 'Wall (mm)', type: 'number', min: 0.4, max: 20, step: 0.1 },
      { key: 'arm', label: 'Arm length (mm)', type: 'number', min: 5, max: 300, step: 1 },
    ] }, {
    build: (p) => {
      const R = num(p.diameter, 3, 150, 20) / 2, wall = Math.min(num(p.wall, 0.4, 20, 2), R * 0.9);
      const arm = Math.max(num(p.arm, 5, 300, 30), R * 1.2), r = R - wall;
      const along = (rad, len) => new THREE.CylinderGeometry(rad, rad, len, 48).rotateZ(Math.PI / 2);
      const branch = (rad, len) => new THREE.CylinderGeometry(rad, rad, len, 48).rotateX(Math.PI / 2).translate(0, 0, len / 2);
      return csg([along(R, arm * 2), branch(R, arm)], [along(r, arm * 2 + 2), branch(r, arm + 1)]);
    },
  });
  add('knob', { label: 'Knob', cat: 'mechanical', size: [30, 12, 30], color: '#455a64', ...edges({ ridges: 18, shaft: 20 }),
    spec: [
      { key: 'ridges', label: 'Grip ridges', type: 'number', min: 0, max: 60, step: 1 },
      { key: 'shaft', label: 'Shaft hole %', type: 'number', min: 0, max: 70, step: 1 },
    ] }, {
    outline: (p) => {
      const n = int(p.ridges, 0, 60, 18);
      const pts = [];
      for (let i = 0; i < 360; i++) {
        const t = (i / 360) * Math.PI * 2;
        const r = n ? 1 - 0.07 * (0.5 + 0.5 * Math.cos(n * t)) : 1;
        pts.push(V2(Math.cos(t) * r, Math.sin(t) * r));
      }
      const s = new THREE.Shape(pts);
      const hole = num(p.shaft, 0, 70, 20) / 100;
      if (hole > 0.01) s.holes.push(circlePath(new THREE.Path(), 0, 0, hole, true));
      return [s];
    },
  });
  add('stairs', { label: 'Stairs', cat: 'mechanical', size: [20, 20, 20], color: '#bcaaa4', axis: 'x', ...edges({ steps: 5 }),
    spec: [{ key: 'steps', label: 'Steps', type: 'number', min: 1, max: 50, step: 1 }] }, {
    outline: (p) => {
      const n = int(p.steps, 1, 50, 5);
      const pts = [[0, 0], [1, 0]];
      for (let i = 1; i <= n; i++) pts.push([1 - (i - 1) / n, i / n], [1 - i / n, i / n]);
      return [polyShape(pts)];
    },
  });
  add('honeycomb', { label: 'Honeycomb panel', cat: 'mechanical', size: [60, 4, 60], color: '#ffca28', sizeAware: true, edgeMax: 'plate',
    ...edges({ cell: 10, wall: 2, border: 4 }),
    spec: [
      { key: 'cell', label: 'Cell size (mm)', type: 'number', min: 2, max: 100, step: 0.5 },
      { key: 'wall', label: 'Wall (mm)', type: 'number', min: 0.4, max: 20, step: 0.1 },
      { key: 'border', label: 'Border (mm)', type: 'number', min: 0, max: 50, step: 0.5 },
    ] }, {
    outline: (p, dims) => {
      const W = dims.w, H = dims.h;
      let cell = num(p.cell, 2, 100, 10);
      const wall = Math.min(num(p.wall, 0.4, 20, 2), cell * 0.8), border = num(p.border, 0, 50, 4);
      // Keep the number of cells reasonable on big panels.
      while ((W * H) / (cell * cell) > 1500) cell *= 1.25;
      const s = polyShape([[-W / 2, -H / 2], [W / 2, -H / 2], [W / 2, H / 2], [-W / 2, H / 2]]);
      const R = (cell - wall) / Math.sqrt(3);
      const rowH = (cell * Math.sqrt(3)) / 2;
      const inX = W / 2 - border, inY = H / 2 - border;
      const rows = Math.floor((2 * inY - 2 * R) / rowH) + 1;
      for (let r = 0; r < rows; r++) {
        const y = -((rows - 1) * rowH) / 2 + r * rowH;
        const off = r % 2 ? cell / 2 : 0;
        const cols = Math.floor((2 * inX - cell + wall - off) / cell) + 1;
        for (let c = 0; c < cols; c++) {
          const x = -inX + (cell - wall) / 2 + off + c * cell;
          if (x + ((cell - wall) / 2) > inX + 1e-6) continue;
          const hex = [];
          for (let i = 5; i >= 0; i--) { const a = Math.PI / 2 + (i * Math.PI) / 3; hex.push(V2(x + Math.cos(a) * R, y + Math.sin(a) * R)); }
          s.holes.push(new THREE.Path(hex));
        }
      }
      return [s];
    },
  });

  // ================= library & maker space
  add('keychain', { label: 'Keychain tag', cat: 'maker', size: [45, 3, 18], color: '#1a483d', sizeAware: true, edgeMax: 'plate',
    ...edges({ corner: 4, hole: 4 }),
    spec: [
      { key: 'corner', label: 'Corner radius (mm)', type: 'number', min: 0, max: 100, step: 0.5 },
      { key: 'hole', label: 'Ring hole Ø (mm)', type: 'number', min: 0, max: 30, step: 0.5 },
    ] }, {
    outline: (p, dims) => {
      const s = roundCorners(rectPts(dims.w, dims.h), num(p.corner, 0, 100, 4));
      const hr = Math.min(num(p.hole, 0, 30, 4), dims.h * 0.7) / 2;
      if (hr > 0.05) s.holes.push(circlePath(new THREE.Path(), -dims.w / 2 + Math.max(2.5 + hr, num(p.corner, 0, 100, 4)), 0, hr, true));
      return [s];
    },
  });
  add('bookmark', { label: 'Bookmark', cat: 'maker', size: [35, 1.2, 140], color: '#c2185b', sizeAware: true, edgeMax: 'plate',
    ...edges({ corner: 3, hole: 4 }),
    spec: [
      { key: 'corner', label: 'Corner radius (mm)', type: 'number', min: 0, max: 50, step: 0.5 },
      { key: 'hole', label: 'Tassel hole Ø (mm)', type: 'number', min: 0, max: 15, step: 0.5 },
    ] }, {
    outline: (p, dims) => {
      const s = roundCorners(rectPts(dims.w, dims.h), num(p.corner, 0, 50, 3));
      const hr = Math.min(num(p.hole, 0, 15, 4), dims.w * 0.6) / 2;
      if (hr > 0.05) s.holes.push(circlePath(new THREE.Path(), 0, dims.h / 2 - 4 - hr, hr, true));
      return [s];
    },
  });
  add('signStand', { label: 'Sign stand', cat: 'maker', size: [60, 40, 30], color: '#5d4037', axis: 'x' }, {
    outline: () => {
      const lean = Math.tan(deg(15));
      return [polyShape([[0, 0], [30, 0], [30, 3], [11 + 3 * lean, 3], [11 + 40 * lean, 40], [8 + 40 * lean, 40], [8 + 3 * lean, 3], [0, 3]])];
    },
  });
  add('bookend', { label: 'Bookend', cat: 'maker', size: [90, 120, 90], color: '#1a483d', axis: 'x', sizeAware: true,
    params: { thickness: 4 }, spec: [{ key: 'thickness', label: 'Thickness (mm)', type: 'number', min: 1, max: 30, step: 0.5 }] }, {
    outline: (p, dims) => {
      const t = Math.min(num(p.thickness, 1, 30, 4), dims.w * 0.4, dims.h * 0.4);
      const w = dims.w, h = dims.h;
      const brace = Math.min(w, h) * 0.25; // a small gusset in the corner for strength
      return [polyShape([[0, 0], [w, 0], [w, t], [t + brace, t], [t, t + brace], [t, h], [0, h]])];
    },
  });
  add('braille', { label: 'Braille', cat: 'maker', size: [40, 2.1, 18], color: '#b0bec5', fixedSize: true,
    params: { text: 'Library', plate: 1.5, margin: 4 },
    spec: [
      { key: 'text', label: 'Message (Grade 1 Braille)', type: 'textarea' },
      { key: '_preview', type: 'note', className: 'braille-preview', text: (p) => brailleUnicode(p.text) || ' ' },
      { key: 'plate', label: 'Plate thickness (mm)', type: 'number', min: 0.6, max: 10, step: 0.1 },
      { key: 'margin', label: 'Margin (mm)', type: 'number', min: 1, max: 30, step: 0.5 },
      { key: '_note', type: 'note', text: () => 'Standard Braille spacing (2.5 mm dots, 6.2 mm cells). Keep this size so it can be read by touch. Uncontracted letters, numbers and basic punctuation.' },
    ] }, {
    build: (p) => {
      const lines = toBraille(String(p.text ?? '').slice(0, 300));
      const plate = num(p.plate, 0.6, 10, 1.5), margin = num(p.margin, 1, 30, 4);
      const dot = 2.5, cell = 6.2, lineGap = 10, domeR = 0.75, domeH = 0.6;
      const cols = Math.max(1, ...lines.map((l) => l.length));
      const W = 2 * margin + (cols - 1) * cell + dot;
      const D = 2 * margin + (lines.length - 1) * lineGap + 2 * dot;
      const parts = [new THREE.BoxGeometry(W, plate, D).translate(0, plate / 2, 0)];
      const dome = merge([
        new THREE.SphereGeometry(1, 12, 4, 0, Math.PI * 2, 0, Math.PI / 2),
        new THREE.CircleGeometry(1, 12).rotateX(Math.PI / 2),
      ]).scale(domeR, domeH, domeR);
      lines.forEach((cells, row) => cells.forEach((dots, c) => {
        for (const d of dots) {
          const col = d > 3 ? 1 : 0, r = (d - 1) % 3;
          const x = -W / 2 + margin + c * cell + col * dot;
          const z = -D / 2 + margin + row * lineGap + r * dot;
          parts.push(dome.clone().translate(x, plate - 0.02, z));
        }
      }));
      return merge(parts);
    },
  });
  add('qr', { label: 'QR code', cat: 'maker', size: [0, 2.5, 0], color: '#212121', fitWidth: true, natural: 'exact',
    params: { text: 'https://www.lakeforestlibrary.org', plate: 1.5, height: 1, module: 2 },
    spec: [
      { key: 'text', label: 'Link or text', type: 'textarea' },
      { key: 'plate', label: 'Plate (mm, 0 = none)', type: 'number', min: 0, max: 10, step: 0.1 },
      { key: 'height', label: 'Raised by (mm)', type: 'number', min: 0.2, max: 10, step: 0.1 },
      { key: '_note', type: 'note', text: () => 'Print the code in a contrasting colour (or pause and swap filament at the plate height) so phones can scan it.' },
    ] }, {
    build: (p) => {
      const text = String(p.text ?? '').slice(0, 300) || ' ';
      qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];
      const code = qrcode(0, 'M');
      code.addData(text);
      code.make();
      const n = code.getModuleCount(), quiet = 2, N = n + quiet * 2;
      const m = num(p.module, 0.5, 10, 2), plate = num(p.plate, 0, 10, 1.5), h = num(p.height, 0.2, 10, 1);
      const mask = new Uint8Array(N * N);
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (code.isDark(r, c)) mask[(r + quiet) * N + c + quiet] = 1;
      const shapes = maskToShapes(mask, N, N, { tolerance: 0.01, smooth: false }).map((sh) => {
        const pts = (flatPts) => { const out = []; for (let i = 0; i < flatPts.length; i += 2) out.push(V2((flatPts[i] - N / 2) * m, -(flatPts[i + 1] - N / 2) * m)); return out; };
        const s = new THREE.Shape(pts(sh.outer));
        s.holes = (sh.holes ?? []).map((hh) => new THREE.Path(pts(hh)));
        return s;
      });
      const raised = new THREE.ExtrudeGeometry(shapes, { depth: h, bevelEnabled: false, curveSegments: 1 }).rotateX(-Math.PI / 2).translate(0, Math.max(plate - 0.01, 0), 0);
      if (plate <= 0) return raised;
      return merge([new THREE.BoxGeometry(N * m, plate, N * m).translate(0, plate / 2, 0), raised]);
    },
  });
  add('cutter', { label: 'Cookie cutter', cat: 'maker', size: [60, 15, 60], color: '#ef5350', special: 'cutter', fixedSize: true,
    params: { size: 100, height: 15, blade: 1, rim: 5, rimThickness: 2 },
    spec: [
      { key: 'size', label: 'Size %', type: 'number', min: 20, max: 400, step: 5 },
      { key: 'height', label: 'Cutting depth (mm)', type: 'number', min: 4, max: 40, step: 0.5 },
      { key: 'blade', label: 'Blade wall (mm)', type: 'number', min: 0.6, max: 4, step: 0.1 },
      { key: 'rim', label: 'Rim width (mm)', type: 'number', min: 0, max: 15, step: 0.5 },
      { key: 'rimThickness', label: 'Rim thickness (mm)', type: 'number', min: 0.6, max: 6, step: 0.1 },
      { key: '_note', type: 'note', text: () => 'Prints rim-down with no supports. Use a food-safe filament (e.g. PLA), keep cutters for dry dough, and wash by hand.' },
    ] }, {
    build: (p) => {
      const a = assets.get(p.asset);
      if (!a) return new THREE.BoxGeometry(1, 1, 1);
      const mm = a.mmPerPx * num(p.size, 20, 400, 100) / 100;
      const blade = num(p.blade, 0.6, 4, 1), rim = num(p.rim, 0, 15, 5);
      const height = num(p.height, 4, 40, 15), rimT = Math.min(num(p.rimThickness, 0.6, 6, 2), height);
      const bladePx = blade / mm, rimPx = (blade + rim) / mm;
      const pad = Math.ceil(rimPx) + 3;
      const W = a.w + pad * 2, H = a.h + pad * 2;
      const src = unpackMask(a.data, a.w * a.h);
      const mask = new Uint8Array(W * H);
      for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) mask[(y + pad) * W + x + pad] = src[y * a.w + x];
      const dist = distanceMap(mask, W, H);
      const wall = new Uint8Array(W * H), flange = new Uint8Array(W * H);
      for (let i = 0; i < W * H; i++) {
        const d = dist[i];
        if (d > 0 && d <= bladePx) wall[i] = 1;
        else if (d > bladePx && d <= rimPx) flange[i] = 1;
      }
      const parts = [extrudeMask(wall, W, H, mm, height), rim > 0 ? extrudeMask(flange, W, H, mm, rimT) : null].filter(Boolean);
      return parts.length ? merge(parts) : new THREE.BoxGeometry(1, 1, 1);
    },
  });
  add('stamp', { label: 'Stamp', cat: 'maker', size: [40, 10, 30], color: '#6d4c41', special: 'stamp', fixedSize: true,
    params: { size: 100, relief: 2, base: 8, margin: 3, corner: 2 },
    spec: [
      { key: 'size', label: 'Size %', type: 'number', min: 20, max: 400, step: 5 },
      { key: 'relief', label: 'Raised by (mm)', type: 'number', min: 0.6, max: 6, step: 0.1 },
      { key: 'base', label: 'Block thickness (mm)', type: 'number', min: 2, max: 40, step: 0.5 },
      { key: 'margin', label: 'Border (mm)', type: 'number', min: 0, max: 20, step: 0.5 },
      { key: 'corner', label: 'Corner radius (mm)', type: 'number', min: 0, max: 20, step: 0.5 },
      { key: '_note', type: 'note', text: () => 'The design is mirrored on the stamp, so it prints the right way round. Print it design-side up. Lines thinner than about 1 mm may not stamp well.' },
    ] }, {
    build: (p) => {
      const a = assets.get(p.asset);
      if (!a) return new THREE.BoxGeometry(1, 1, 1);
      const mm = a.mmPerPx * num(p.size, 20, 400, 100) / 100;
      const base = num(p.base, 2, 40, 8), relief = num(p.relief, 0.6, 6, 2), margin = num(p.margin, 0, 20, 3);
      const src = unpackMask(a.data, a.w * a.h);
      const mirrored = new Uint8Array(a.w * a.h);
      for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) mirrored[y * a.w + (a.w - 1 - x)] = src[y * a.w + x];
      const W = a.w * mm + 2 * margin, D = a.h * mm + 2 * margin;
      const block = new THREE.ExtrudeGeometry(roundCorners(rectPts(W, D), num(p.corner, 0, 20, 2)), { depth: base, bevelEnabled: false, curveSegments: 12 })
        .rotateX(-Math.PI / 2);
      const raised = extrudeMask(mirrored, a.w, a.h, mm, relief, base - 0.01);
      return raised ? merge([block, raised]) : block;
    },
  });

  // ================= ornaments (seasonal templates, each with a hanging loop)
  // Each template is an inside(x, y) test in a -1..1 box (y up); it is drawn at high resolution,
  // joined with a loop (or a hole) at the top, and traced into a smooth outline.
  const capsule = (x, y, ax, ay, bx, by, r) => {
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    return (x - ax - dx * t) ** 2 + (y - ay - dy * t) ** 2 < r * r;
  };
  const circ = (x, y, cx, cy, r) => (x - cx) ** 2 + (y - cy) ** 2 < r * r;
  const inPoly = (x, y, pts) => {
    let c = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i], [xj, yj] = pts[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  const starPts = (n, R, r, cy = 0) => Array.from({ length: n * 2 }, (_, i) => {
    const a = Math.PI / 2 + (i * Math.PI) / n, rr = i % 2 ? r : R;
    return [Math.cos(a) * rr, cy + Math.sin(a) * rr];
  });
  const TEMPLATES = {
    bauble: ['Bauble', '#c62828', (x, y) => circ(x, y, 0, -0.12, 0.84) || (Math.abs(x) < 0.2 && y > 0.6 && y < 0.88)],
    snowflake: ['Snowflake', '#81d4fa', (x, y) => {
      if (circ(x, y, 0, 0, 0.2)) return true;
      for (let k = 0; k < 6; k++) {
        const a = (k * Math.PI) / 3, c = Math.cos(a), s2 = Math.sin(a);
        if (capsule(x, y, 0, 0, c * 0.92, s2 * 0.92, 0.075)) return true;
        for (const [d, len] of [[0.5, 0.3], [0.75, 0.2]]) {
          const bx = c * d, by = s2 * d;
          for (const side of [1, -1]) {
            const b = a + side * Math.PI / 4;
            if (capsule(x, y, bx, by, bx + Math.cos(b) * len, by + Math.sin(b) * len, 0.06)) return true;
          }
        }
      }
      return false;
    }],
    tree: ['Tree', '#2e7d32', (x, y) => inPoly(x, y, [[0, 0.95], [0.45, 0.35], [-0.45, 0.35]]) || inPoly(x, y, [[0, 0.62], [0.66, -0.15], [-0.66, -0.15]])
      || inPoly(x, y, [[0, 0.22], [0.86, -0.65], [-0.86, -0.65]]) || (Math.abs(x) < 0.15 && y > -0.95 && y <= -0.6)],
    bell: ['Bell', '#f9a825', (x, y) => {
      if (circ(x, y, 0, -0.84, 0.13) || circ(x, y, 0, 0.78, 0.12)) return true;
      if (y < -0.72 || y > 0.72) return false;
      const t = (0.72 - y) / 1.44; // 0 at the top, 1 at the rim
      const half = 0.22 + 0.25 * t + 0.45 * t ** 4;
      return Math.abs(x) < half;
    }],
    gingerbread: ['Gingerbread', '#a1662f', (x, y) => circ(x, y, 0, 0.62, 0.3) || capsule(x, y, 0, 0.25, 0, -0.3, 0.34)
      || capsule(x, y, -0.68, 0.18, 0.68, 0.18, 0.15) || capsule(x, y, -0.12, -0.4, -0.45, -0.92, 0.17) || capsule(x, y, 0.12, -0.4, 0.45, -0.92, 0.17)],
    snowman: ['Snowman', '#eceff1', (x, y) => circ(x, y, 0, -0.5, 0.47) || circ(x, y, 0, 0.13, 0.34) || circ(x, y, 0, 0.6, 0.25)],
    star: ['Star', '#ffca28', (x, y) => inPoly(x, y, starPts(5, 0.98, 0.42, -0.08))],
    heart: ['Heart', '#e53935', (x, y) => {
      const u = x / 0.78, v = (y + 0.1) / 0.78;
      return (u * u + v * v - 1) ** 3 - u * u * v ** 3 < 0;
    }],
    flower: ['Flower', '#ec407a', (x, y) => {
      if (circ(x, y, 0, 0, 0.32)) return true;
      for (let k = 0; k < 6; k++) { const a = Math.PI / 2 + (k * Math.PI) / 3; if (circ(x, y, Math.cos(a) * 0.52, Math.sin(a) * 0.52, 0.32)) return true; }
      return false;
    }],
    egg: ['Egg', '#ba68c8', (x, y) => { const rx = 0.62 * (1 - 0.14 * y); return Math.abs(y) < 0.86 && (x / rx) ** 2 + (y / 0.86) ** 2 < 1; }],
    pumpkin: ['Pumpkin', '#ef6c00', (x, y) => [[0, 0.46], [-0.4, 0.42], [0.4, 0.42]].some(([cx, rx]) => ((x - cx) / rx) ** 2 + ((y + 0.12) / 0.62) ** 2 < 1)
      || (x > -0.09 && x < 0.11 && y > 0.4 && y < 0.78)],
    leaf: ['Leaf', '#d84315', (x, y) => (((x - 0.55) ** 2 + y ** 2 < 1 && (x + 0.55) ** 2 + y ** 2 < 1) && y > -0.83) || capsule(x, y, 0, -0.8, 0.08, -0.98, 0.05)],
    sun: ['Sun', '#ffb300', (x, y) => {
      const r = Math.hypot(x, y), a = Math.atan2(y, x);
      return r < 0.52 + 0.36 * Math.max(0, Math.cos(6 * a)) ** 4;
    }],
  };

  const ornamentOutline = (inside, loop) => {
    const R = 1.25, res = 320; // the grid covers -R..R, leaving room for the loop
    // Highest point of the design along the centre line, to hang the loop from.
    let top = 0;
    for (let y = 1.1; y > -1; y -= 0.002) if (inside(0, y)) { top = y; break; }
    const ring = (x, y) => { const d = Math.hypot(x, y - (top + 0.11)); return d < 0.17 && d > 0.085; };
    const hole = (x, y) => Math.hypot(x, y - (top - 0.13)) < 0.065;
    const test = loop === 'loop' ? (x, y) => inside(x, y) || ring(x, y)
      : loop === 'hole' ? (x, y) => inside(x, y) && !hole(x, y)
        : inside;
    const mask = new Uint8Array(res * res);
    for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) {
      const x = ((i + 0.5) / res) * 2 * R - R, y = R - ((j + 0.5) / res) * 2 * R;
      if (test(x, y)) mask[j * res + i] = 1;
    }
    return maskToShapes(mask, res, res, { tolerance: 1 }).map((sh) => {
      const pts = (flatPts) => { const out = []; for (let i = 0; i < flatPts.length; i += 2) out.push(V2(flatPts[i] / res * 2 * R - R, R - flatPts[i + 1] / res * 2 * R)); return out; };
      const shape = new THREE.Shape(pts(sh.outer));
      shape.holes = (sh.holes ?? []).map((hh) => new THREE.Path(pts(hh)));
      return shape;
    });
  };
  for (const [name, [label, color, inside]] of Object.entries(TEMPLATES)) {
    const key = `orn${name[0].toUpperCase()}${name.slice(1)}`; // e.g. ornBauble (keeps clear of the basic Egg, Star, Heart)
    add(key, { label, cat: 'ornaments', size: [60, 4, 60], color, natural: 'flat', ...edges({ loop: 'loop' }),
      spec: [{ key: 'loop', label: 'Hang it by', type: 'select', options: [['loop', 'A loop on top'], ['hole', 'A hole near the top'], ['none', 'Nothing']] }] }, {
      outline: (p) => ornamentOutline(inside, p.loop),
    });
  }

  add('litho', { label: 'Lithophane', cat: 'maker', size: [100, 3, 75], color: '#f5f5f5', special: 'litho', hidden: false,
    params: { base: 27, invert: 'no' },
    spec: [
      { key: 'base', label: 'Thinnest part %', type: 'number', min: 5, max: 90, step: 1 },
      { key: 'invert', label: 'Dark areas are', type: 'select', options: [['no', 'Thick (normal)'], ['yes', 'Thin (inverted)']] },
      { key: '_note', type: 'note', text: () => 'Thickness (H) about 3 mm works well, thinnest part around 0.8 mm. Print it standing up, then hold it in front of a light.' },
    ] }, {
    build: (p) => {
      const a = assets.get(p.asset);
      if (!a) return new THREE.BoxGeometry(1, 1, 1);
      const bytes = Uint8Array.from(atob(a.data), (ch) => ch.charCodeAt(0));
      const { w, h } = a;
      const base = num(p.base, 5, 90, 27) / 100, inv = p.invert === 'yes';
      const pos = [];
      for (let j = 0; j < h; j++) {
        for (let i = 0; i < w; i++) {
          const g = bytes[j * w + i] / 255;
          const t = base + (1 - base) * (inv ? g : 1 - g);
          pos.push(i, t, j);
        }
      }
      // Bottom: a fan from a centre point to the outline, so walls and floor close the panel.
      const ring = [];
      for (let i = 0; i < w; i++) ring.push([i, 0]);
      for (let j = 1; j < h; j++) ring.push([w - 1, j]);
      for (let i = w - 2; i >= 0; i--) ring.push([i, h - 1]);
      for (let j = h - 2; j > 0; j--) ring.push([0, j]);
      const bottomStart = pos.length / 3;
      for (const [i, j] of ring) pos.push(i, 0, j);
      const centre = pos.length / 3;
      pos.push((w - 1) / 2, 0, (h - 1) / 2);
      const idx = [];
      const top = (i, j) => j * w + i;
      for (let j = 0; j < h - 1; j++) {
        for (let i = 0; i < w - 1; i++) {
          idx.push(top(i, j), top(i, j + 1), top(i + 1, j));
          idx.push(top(i + 1, j), top(i, j + 1), top(i + 1, j + 1));
        }
      }
      const L = ring.length;
      for (let k = 0; k < L; k++) {
        const [i0, j0] = ring[k], [i1, j1] = ring[(k + 1) % L];
        const t0 = top(i0, j0), t1 = top(i1, j1), b0 = bottomStart + k, b1 = bottomStart + ((k + 1) % L);
        idx.push(t0, t1, b0, b0, t1, b1); // wall
        idx.push(centre, b0, b1);         // floor
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      return g;
    },
  });

  return S;
}
