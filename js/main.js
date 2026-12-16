import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { SHAPES, CATEGORIES, buildShapeGeometry, paramsFor, needsSize, edgeLimit } from './shapes.js';
import { FONTS, loadFont, onFontLoaded, installPreviewFonts, previewStyle, DEFAULT_FONT } from './fonts.js';
import { combine, bakeGeometry } from './csg.js';
import { openScribble, MM_PER_PX } from './scribble.js';
import { assetsUsedBy, registerAssets } from './assets.js';
import { importFile, IMPORT_TYPES } from './importers.js';
import { outlineFromObjects } from './crafts.js';
import { openDrawing, openTurntable, openPhonePreview, linkToDesign } from './showcase.js';
import { acceleratedRaycast, computeBoundsTree } from 'three-mesh-bvh';

// Fast picking on big imported models.
THREE.Mesh.prototype.raycast = acceleratedRaycast;
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const DEG = 180 / Math.PI;
const WORKPLANE = 200; // mm
const STORAGE_KEY = 'blockwork:autosave';
const COLORS = ['#e4572e', '#f3a712', '#fdd835', '#43a047', '#00897b', '#1e88e5',
  '#3949ab', '#5e35b1', '#d81b60', '#795548', '#9e9e9e', '#fafafa', '#212121'];

// ---------------------------------------------------------------- renderer & scene
const viewport = $('#viewport');
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
viewport.appendChild(renderer.domElement);
const labelRenderer = new CSS2DRenderer();
labelRenderer.domElement.className = 'label-layer';
viewport.appendChild(labelRenderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xf3f5f4);

const camera = new THREE.PerspectiveCamera(40, 1, 0.5, 6000);
camera.position.set(150, 170, 230);

scene.add(new THREE.HemisphereLight(0xffffff, 0x8a97a6, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.set(120, 260, 90);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -180, right: 180, top: 180, bottom: -180, near: 10, far: 700 });
sun.shadow.bias = -0.0005;
scene.add(sun);
const fill = new THREE.DirectionalLight(0xffffff, 0.7);
fill.position.set(-160, 90, -120);
scene.add(fill);

// Workplane with a 1 mm / 10 mm grid.
const workplane = new THREE.Mesh(
  new THREE.PlaneGeometry(WORKPLANE, WORKPLANE).rotateX(-Math.PI / 2),
  new THREE.MeshStandardMaterial({ color: 0xe1ebe7, roughness: 1, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
);
workplane.receiveShadow = true;
scene.add(workplane);
const minorGrid = new THREE.GridHelper(WORKPLANE, WORKPLANE, 0xbfd2ca, 0xbfd2ca);
minorGrid.material.transparent = true;
minorGrid.material.opacity = 0.45;
const majorGrid = new THREE.GridHelper(WORKPLANE, WORKPLANE / 10, 0x7f9f94, 0x7f9f94);
minorGrid.position.y = majorGrid.position.y = 0.01;
scene.add(minorGrid, majorGrid);

const world = new THREE.Group(); // every user object lives here
scene.add(world);

// ---------------------------------------------------------------- controls
// Our pointer handler is registered first so it can stop the camera from
// orbiting when the user grabs a shape.
renderer.domElement.addEventListener('pointerdown', onPointerDown);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.12;
controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
controls.screenSpacePanning = true;

const gizmo = new TransformControls(camera, renderer.domElement);
gizmo.setSize(0.85);
gizmo.setSpace('world');
gizmo.setRotationSnap(THREE.MathUtils.degToRad(15));
scene.add(gizmo.getHelper());
gizmo.addEventListener('dragging-changed', (e) => { controls.enabled = !e.value; });
gizmo.addEventListener('objectChange', () => {
  const o = gizmo.object;
  if (o && gizmo.mode === 'scale') {
    for (const a of ['x', 'y', 'z']) if (Math.abs(o.scale[a]) < 0.1) o.scale[a] = 0.1 * (Math.sign(o.scale[a]) || 1);
    if (SHAPES[o.userData.type]?.fixedSize) lockSize(o);
  }
  updateInspector();
});
gizmo.addEventListener('mouseUp', () => commit());

let gizmoMode = 'translate';

// ---------------------------------------------------------------- helpers
const snapStep = () => Number($('#snap').value);
const snap = (v) => { const s = snapStep(); return s ? Math.round(v / s) * s : v; };
const round = (v) => Math.round(v * 1e5) / 1e5;
const fmt = (v) => String(Math.round(v * 100) / 100);

function bottomOf(o) {
  o.updateMatrixWorld();
  return new THREE.Box3().setFromObject(o, true).min.y;
}
function keepBottom(o, fn) {
  const before = bottomOf(o);
  fn();
  o.position.y += before - bottomOf(o);
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2000 + msg.length * 45);
}

function download(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a); // some browsers only download from links that are on the page
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  toast(`Downloaded ${filename}`);
}

const safeName = () => ($('#doc-name').value.trim() || 'design').replace(/[^\w\- ]+/g, '').replace(/\s+/g, '-');

// ---------------------------------------------------------------- objects
let nextId = 1;
const groupCache = new Map();

function makeMaterial(u) {
  return u.hole
    ? new THREE.MeshStandardMaterial({ color: 0x8f9aa6, transparent: true, opacity: 0.38, depthWrite: false, roughness: 0.8 })
    : new THREE.MeshStandardMaterial({ color: u.color, roughness: 0.5, metalness: 0.04 });
}

let fontsVersion = 0; // bumps when a font arrives, so groups containing text get rebuilt
const cacheKey = (children) => JSON.stringify(children, (k, v) => (k === 'id' || k === 'color' ? undefined : v))
  + (JSON.stringify(children).includes('"text"') ? `:f${fontsVersion}` : '');

function groupGeometry(children) {
  const key = cacheKey(children);
  if (!groupCache.has(key)) {
    const res = combine(children.map((c) => ({
      geometry: geometryFor(c, c.size ? V(...c.size) : null),
      matrix: new THREE.Matrix4().fromArray(c.matrix),
      hole: c.hole,
    })));
    groupCache.set(key, res);
    if (groupCache.size > 300) groupCache.delete(groupCache.keys().next().value);
  }
  return groupCache.get(key);
}

/** Geometry for a saved description. size (mm) matters only for shapes with rounded/chamfered edges. */
function geometryFor(state, size) {
  return state.type === 'group' ? groupGeometry(state.children).geometry : buildShapeGeometry(state.type, state.params, size).geometry;
}

const absScale = (o) => V(Math.abs(o.scale.x), Math.abs(o.scale.y), Math.abs(o.scale.z));

/** Rebuild an object's geometry from its settings and current size (fillets stay exact after resizing). */
function refreshGeometry(o) {
  const g = geometryFor(stateOf(o), absScale(o));
  if (g === o.geometry) return;
  if (!g.boundsTree && g.attributes.position.count > 3000) g.computeBoundsTree();
  o.geometry = g;
}

/** Create a mesh from a plain, JSON-friendly description. */
function makeObject(state) {
  const s = structuredClone(state);
  const pos = V(), quat = new THREE.Quaternion(), scl = V();
  new THREE.Matrix4().fromArray(s.matrix).decompose(pos, quat, scl);
  const geometry = geometryFor(s, V(Math.abs(scl.x), Math.abs(scl.y), Math.abs(scl.z)));
  if (!geometry.boundsTree && geometry.attributes.position.count > 3000) geometry.computeBoundsTree();
  const mesh = new THREE.Mesh(geometry, makeMaterial(s));
  mesh.position.copy(pos);
  mesh.quaternion.copy(quat);
  mesh.scale.copy(scl);
  const id = s.id ?? nextId;
  nextId = Math.max(nextId, id + 1);
  mesh.userData = { id, type: s.type, color: s.color, hole: !!s.hole };
  if (s.params) mesh.userData.params = s.params;
  if (s.children) mesh.userData.children = s.children;
  mesh.castShadow = !s.hole;
  mesh.receiveShadow = true;
  return mesh;
}

/** Plain description of a mesh (what gets saved, undone and copied). */
function stateOf(o) {
  o.updateMatrix();
  const u = o.userData;
  const s = { id: u.id, type: u.type, color: u.color, hole: u.hole, matrix: o.matrix.toArray().map(round) };
  if (u.params) s.params = structuredClone(u.params);
  if (u.children) s.children = structuredClone(u.children);
  // Rounded/chamfered edges are built for a size; remember it so groups keep them exact.
  if (needsSize(u.type, u.params)) s.size = absScale(o).toArray().map((v) => Math.round(v * 100) / 100);
  return s;
}

function refreshLook(o) {
  o.material.dispose();
  o.material = makeMaterial(o.userData);
  o.castShadow = !o.userData.hole;
  if (selection.has(o)) o.material.emissive.setHex(0x123a30);
}

function removeObject(o) {
  world.remove(o);
  o.material.dispose();
}

// ---------------------------------------------------------------- selection
const selection = new Set();
const boxHelpers = new Map();

function select(list, { add = false } = {}) {
  if (!add) selection.clear();
  for (const o of list) selection.add(o);
  refreshSelection();
}

function toggleSelect(o) {
  selection.has(o) ? selection.delete(o) : selection.add(o);
  refreshSelection();
}

function refreshSelection() {
  for (const o of [...selection]) if (o.parent !== world) selection.delete(o);
  for (const [o, h] of boxHelpers) {
    if (!selection.has(o)) { scene.remove(h); h.dispose(); boxHelpers.delete(o); }
  }
  for (const o of selection) {
    if (!boxHelpers.has(o)) {
      const h = new THREE.BoxHelper(o, 0x1a483d);
      scene.add(h);
      boxHelpers.set(o, h);
    }
  }
  for (const o of world.children) o.material.emissive.setHex(selection.has(o) ? 0x123a30 : 0);
  if (selection.size === 1) {
    gizmo.attach([...selection][0]);
    gizmo.setMode(gizmoMode);
  } else {
    gizmo.detach();
  }
  updateInspector();
  updateToolbar();
}

// ---------------------------------------------------------------- history & persistence
const undoStack = [];
const redoStack = [];
let current = null;

function sceneState() {
  return { app: 'blockwork', version: 1, name: $('#doc-name').value, objects: world.children.map(stateOf) };
}

function loadState(data, selectIds = []) {
  if (!data || !Array.isArray(data.objects)) throw new Error('Not a Blockwork design');
  registerAssets(data.assets);
  gizmo.detach();
  selection.clear();
  for (const o of [...world.children]) removeObject(o);
  for (const s of data.objects) world.add(makeObject(s));
  if (typeof data.name === 'string') $('#doc-name').value = data.name;
  select(world.children.filter((o) => selectIds.includes(o.userData.id)));
  $('#empty-hint').hidden = world.children.length > 0;
}

function commit() {
  for (const o of world.children) if (needsSize(o.userData.type, o.userData.params)) refreshGeometry(o);
  const json = JSON.stringify(sceneState());
  $('#empty-hint').hidden = world.children.length > 0;
  if (json === current) return;
  if (current !== null) undoStack.push(current);
  if (undoStack.length > 150) undoStack.shift();
  redoStack.length = 0;
  current = json;
  autosave();
  updateToolbar();
}

/** A design plus the imported files it uses, ready to save. */
const withAssets = (state) => ({ ...state, assets: assetsUsedBy(state.objects) });

let autosaveTimer;
let viewMode = false;
let warnedFull = false;
function autosave() {
  if (viewMode) return; // never overwrite someone's own work with a design they're only looking at
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(withAssets(JSON.parse(current))));
      warnedFull = false;
    } catch {
      if (!warnedFull) toast('This design is too big to autosave in the browser. Use Save / Export → Save project to keep it.');
      warnedFull = true;
    }
  }, 400);
}

const selectedIds = () => [...selection].map((o) => o.userData.id);

function undo() {
  if (!undoStack.length) return;
  redoStack.push(current);
  current = undoStack.pop();
  loadState(JSON.parse(current), selectedIds());
  autosave();
  updateToolbar();
}

function redo() {
  if (!redoStack.length) return;
  undoStack.push(current);
  current = redoStack.pop();
  loadState(JSON.parse(current), selectedIds());
  autosave();
  updateToolbar();
}

// ---------------------------------------------------------------- picking & dragging
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();

function setRay(clientX, clientY) {
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
}

function pick(clientX, clientY) {
  setRay(clientX, clientY);
  return raycaster.intersectObjects(world.children, false)[0] ?? null;
}

let press = null;

function onPointerDown(e) {
  if (viewMode) return; // shared view: just look around
  if (e.button !== 0) return;
  if (ruler.active) { press = { x: e.clientX, y: e.clientY, hit: null, ruler: true }; return; }
  if (gizmo.object && gizmo.axis) { controls.enabled = false; return; }
  const hit = pick(e.clientX, e.clientY);
  press = { x: e.clientX, y: e.clientY, hit, moved: false };
  if (!hit) return;
  const obj = hit.object;
  if (e.shiftKey) { toggleSelect(obj); press.hit = null; controls.enabled = false; return; }
  if (!selection.has(obj)) select([obj]);
  controls.enabled = false;
  press.plane = new THREE.Plane(V(0, 1, 0), -hit.point.y);
  press.start = hit.point.clone();
  press.origins = [...selection].map((o) => [o, o.position.clone()]);
  renderer.domElement.setPointerCapture(e.pointerId);
}

renderer.domElement.addEventListener('pointermove', (e) => {
  if (press?.origins) {
    setRay(e.clientX, e.clientY);
    const p = V();
    if (!raycaster.ray.intersectPlane(press.plane, p)) return;
    const dx = snap(p.x - press.start.x);
    const dz = snap(p.z - press.start.z);
    for (const [o, orig] of press.origins) o.position.set(orig.x + dx, orig.y, orig.z + dz);
    if (dx || dz) press.moved = true;
    updateInspector();
    return;
  }
  if (ruler.active) { if (!press) rulerHover(e.clientX, e.clientY); return; }
  if (!press && e.pointerType === 'mouse') {
    renderer.domElement.style.cursor = gizmo.axis ? '' : pick(e.clientX, e.clientY) ? 'move' : '';
  }
});

addEventListener('pointerup', (e) => {
  if (press) {
    if (press.origins && press.moved) commit();
    const still = Math.hypot(e.clientX - press.x, e.clientY - press.y) < 5;
    if (press.ruler) { if (still && e.target === renderer.domElement) rulerClick(e.clientX, e.clientY); }
    else if (!press.hit && still && !e.shiftKey && e.target === renderer.domElement) select([]);
  }
  press = null;
  if (!gizmo.dragging) controls.enabled = true;
});

// ---------------------------------------------------------------- adding shapes
function placementPoint(clientX, clientY) {
  const r = renderer.domElement.getBoundingClientRect();
  const dropped = clientX != null; // dropped shapes can land on other shapes; clicked ones go on the workplane
  if (!dropped) { clientX = r.left + r.width / 2; clientY = r.top + r.height / 2; }
  setRay(clientX, clientY);
  const targets = dropped ? [...world.children.filter((o) => !o.userData.hole), workplane] : [workplane];
  const hit = raycaster.intersectObjects(targets, false)[0];
  if (hit) return hit.point;
  const p = V();
  return raycaster.ray.intersectPlane(new THREE.Plane(V(0, 1, 0), 0), p) ? p : V();
}

async function addShape(key, clientX, clientY) {
  const def = SHAPES[key];
  const type = def.base ?? key;
  let params = def.params ? structuredClone(def.params) : undefined;
  const size = V(...def.size);
  if (def.special === 'scribble') {
    params = await openScribble();
    if (!params) return;
    const n = buildShapeGeometry('scribble', params).natural;
    size.x = n.x * MM_PER_PX;
    size.z = n.z * MM_PER_PX;
  } else if (def.fixedSize || def.natural) {
    // Sized by its own settings (threads, Braille, pegs…) or by its own proportions (dice, QR…).
    const n = buildShapeGeometry(type, params).natural;
    size.copy(n);
    if (def.natural === true) size.multiplyScalar(Math.max(...def.size) / Math.max(n.x, n.y, n.z));
    if (def.natural === 'flat') { // flat pieces (ornaments): fit the outline, keep the thickness
      size.multiplyScalar(Math.max(def.size[0], def.size[2]) / Math.max(n.x, n.z));
      size.y = def.size[1];
    }
  } else if (def.fitWidth) {
    if (type === 'text') await loadFont(params.font).catch(() => {});
    const n = buildShapeGeometry(type, params).natural;
    size.x = (size.z * n.x) / n.z;
  }
  const p = placementPoint(clientX, clientY);
  const position = V(snap(p.x), p.y + size.y / 2, snap(p.z));
  const matrix = new THREE.Matrix4().compose(position, new THREE.Quaternion(), size).toArray();
  const color = def.color ?? COLORS[(nextId * 5) % COLORS.length];
  const o = makeObject({ type, color, hole: !!def.hole, params, matrix });
  world.add(o);
  select([o]);
  commit();
  if (type === 'text') {
    // Ready to type a message straight away.
    const box = $('#param-rows textarea');
    box?.focus();
    box?.select();
  }
}

// ---------------------------------------------------------------- editing operations
function deleteSelected() {
  if (!selection.size) return;
  for (const o of selection) removeObject(o);
  select([]);
  commit();
}

let clipboard = null;
function copySelected() {
  if (!selection.size) return;
  clipboard = [...selection].map(stateOf);
  toast(`Copied ${clipboard.length} shape${clipboard.length > 1 ? 's' : ''}`);
}

function paste(states = clipboard, offset = 10) {
  if (!states?.length) return;
  const added = states.map((s) => {
    const copy = structuredClone(s);
    delete copy.id;
    const m = new THREE.Matrix4().fromArray(copy.matrix);
    m.premultiply(new THREE.Matrix4().makeTranslation(offset, 0, offset));
    copy.matrix = m.toArray();
    const o = makeObject(copy);
    world.add(o);
    return o;
  });
  select(added);
  commit();
}

const duplicate = () => paste([...selection].map(stateOf));

const triangles = (o) => (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3;

function groupSelected() {
  const objs = [...selection];
  if (objs.length < 2) { toast('Select two or more shapes to group'); return; }
  const total = objs.reduce((t, o) => t + triangles(o), 0);
  if (total > 25000 && !groupSelected.warned) {
    // Detailed shapes (threads, photos, long text) take a moment: say so, then let the message show.
    toast('Combining detailed shapes. This can take a few seconds…');
    groupSelected.warned = true;
    setTimeout(() => { groupSelected(); groupSelected.warned = false; }, 60);
    return;
  }
  const items = objs.map((o) => { o.updateMatrix(); return { geometry: o.geometry, matrix: o.matrix.clone(), hole: o.userData.hole }; });
  let res;
  try { res = combine(items); } catch (err) { console.error(err); toast('Could not combine these shapes'); return; }
  const bb = res.geometry.boundingBox;
  if (!bb || bb.isEmpty()) { toast('The holes remove everything; nothing left to group'); return; }
  const size = bb.getSize(V()).max(V(0.01, 0.01, 0.01));
  const frame = new THREE.Matrix4().compose(bb.getCenter(V()), new THREE.Quaternion(), size);
  const inv = frame.clone().invert();
  res.geometry.applyMatrix4(inv);
  res.geometry.computeBoundingBox();
  res.geometry.computeBoundingSphere();
  const children = objs.map((o) => {
    const s = stateOf(o);
    s.matrix = inv.clone().multiply(o.matrix).toArray().map(round);
    return s;
  });
  groupCache.set(cacheKey(children), res);
  const lead = objs.find((o) => !o.userData.hole) ?? objs[0];
  for (const o of objs) removeObject(o);
  const g = makeObject({ type: 'group', color: lead.userData.color, hole: res.hole, children, matrix: frame.toArray() });
  world.add(g);
  select([g]);
  commit();
}

function ungroupSelected() {
  const groups = [...selection].filter((o) => o.userData.type === 'group');
  if (!groups.length) { toast('Select a group to ungroup'); return; }
  const added = [];
  for (const g of groups) {
    g.updateMatrix();
    for (const c of g.userData.children) {
      const s = structuredClone(c);
      delete s.id;
      s.matrix = g.matrix.clone().multiply(new THREE.Matrix4().fromArray(c.matrix)).toArray();
      const o = makeObject(s);
      world.add(o);
      added.push(o);
    }
    removeObject(g);
  }
  select(added);
  commit();
}

function setHole(hole) {
  if (!selection.size) return;
  for (const o of selection) { o.userData.hole = hole; refreshLook(o); }
  updateInspector();
  commit();
}

function setColor(color) {
  for (const o of selection) {
    o.userData.color = color;
    if (o.userData.hole) { o.userData.hole = false; }
    refreshLook(o);
  }
  updateInspector();
  commit();
}

function dropToPlane() {
  for (const o of selection) o.position.y -= bottomOf(o);
  updateInspector();
  commit();
}

function mirror(axis) {
  for (const o of selection) keepBottom(o, () => { o.scale[axis] *= -1; });
  updateInspector();
  commit();
}

function nudge(key, big) {
  const step = (snapStep() || 1) * (big ? 10 : 1);
  const f = V();
  camera.getWorldDirection(f);
  f.y = 0;
  if (Math.abs(f.x) > Math.abs(f.z)) f.set(Math.sign(f.x), 0, 0); else f.set(0, 0, Math.sign(f.z) || -1);
  const right = V(-f.z, 0, f.x);
  const d = { ArrowUp: f, ArrowDown: f.clone().negate(), ArrowRight: right, ArrowLeft: right.clone().negate() }[key];
  for (const o of selection) o.position.addScaledVector(d, step);
  updateInspector();
  commit();
}

function raise(dir, big) {
  const step = (snapStep() || 1) * (big ? 10 : 1);
  for (const o of selection) o.position.y += dir * step;
  updateInspector();
  commit();
}


// ---------------------------------------------------------------- align & distribute
const worldBox = (o) => { o.updateMatrixWorld(); return new THREE.Box3().setFromObject(o, true); };

/** Line up the selected shapes. axis is a three.js axis; where: -1 = min side, 0 = centre, 1 = max side. */
function alignSelected(axis, where) {
  const objs = [...selection];
  if (objs.length < 2) return;
  const boxes = objs.map(worldBox);
  const all = boxes.reduce((a, b) => a.clone().union(b));
  const edge = (b) => (where < 0 ? b.min[axis] : where > 0 ? b.max[axis] : (b.min[axis] + b.max[axis]) / 2);
  const target = edge(all);
  objs.forEach((o, i) => { o.position[axis] += target - edge(boxes[i]); });
  updateInspector();
  commit();
}

/** Space the selected shapes so the gaps between them are equal. */
function distributeSelected(axis) {
  const objs = [...selection];
  if (objs.length < 3) { toast('Select three or more shapes to space evenly'); return; }
  const items = objs.map((o) => ({ o, b: worldBox(o) }))
    .sort((p, q) => (p.b.min[axis] + p.b.max[axis]) - (q.b.min[axis] + q.b.max[axis]));
  const span = items.at(-1).b.max[axis] - items[0].b.min[axis];
  const widths = items.reduce((t, { b }) => t + (b.max[axis] - b.min[axis]), 0);
  const gap = (span - widths) / (items.length - 1);
  let cursor = items[0].b.min[axis];
  for (const { o, b } of items) {
    o.position[axis] += cursor - b.min[axis];
    cursor += b.max[axis] - b.min[axis] + gap;
  }
  updateInspector();
  commit();
}

// ---------------------------------------------------------------- dimension labels
function makeLabel(className) {
  const el = document.createElement('div');
  el.className = className;
  const obj = new CSS2DObject(el);
  obj.visible = false;
  scene.add(obj);
  return obj;
}
const dimLabels = { w: makeLabel('dim-label'), l: makeLabel('dim-label'), h: makeLabel('dim-label') };

function updateDimensions() {
  const o = selection.size === 1 ? [...selection][0] : null;
  for (const l of Object.values(dimLabels)) l.visible = !!o;
  if (!o) return;
  const b = worldBox(o);
  const size = b.getSize(V());
  const c = b.getCenter(V());
  dimLabels.w.position.set(c.x, b.min.y, b.max.z);
  dimLabels.l.position.set(b.max.x, b.min.y, c.z);
  dimLabels.h.position.set(b.max.x, c.y, b.max.z);
  dimLabels.w.element.textContent = `${fmt(size.x)}`;
  dimLabels.l.element.textContent = `${fmt(size.z)}`;
  dimLabels.h.element.textContent = `${fmt(size.y)}`;
}

// ---------------------------------------------------------------- ruler
const ruler = { active: false, start: null, preview: null, list: [] };
const RULER_COLOR = 0xff5722;
const dotGeometry = new THREE.SphereGeometry(1, 16, 10);
const rulerMaterial = new THREE.MeshBasicMaterial({ color: RULER_COLOR, depthTest: false });
const hoverDot = new THREE.Mesh(dotGeometry, rulerMaterial);
hoverDot.renderOrder = 1000;
hoverDot.visible = false;
scene.add(hoverDot);

function createMeasurement() {
  const line = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([V(), V()]),
    new THREE.LineBasicMaterial({ color: RULER_COLOR, depthTest: false }),
  );
  const a = new THREE.Mesh(dotGeometry, rulerMaterial);
  const b = new THREE.Mesh(dotGeometry, rulerMaterial);
  line.renderOrder = a.renderOrder = b.renderOrder = 1000;
  const el = document.createElement('div');
  el.className = 'measure-label';
  const label = new CSS2DObject(el);
  const group = new THREE.Group();
  group.add(line, a, b, label);
  scene.add(group);
  const m = {
    group, dots: [a, b],
    set(p, q) {
      line.geometry.setFromPoints([p, q]);
      a.position.copy(p);
      b.position.copy(q);
      label.position.copy(p).add(q).multiplyScalar(0.5);
      const d = q.clone().sub(p);
      el.innerHTML = `<b>${fmt(d.length())} mm</b><small>X ${fmt(Math.abs(d.x))} · Y ${fmt(Math.abs(d.z))} · Z ${fmt(Math.abs(d.y))}</small>`
        + '<button title="Remove this measurement" aria-label="Remove">×</button>';
      el.querySelector('button').onclick = () => removeMeasurement(m);
    },
    dispose() {
      el.remove(); // CSS2D labels are not removed from the page automatically
      scene.remove(group);
      line.geometry.dispose();
      line.material.dispose();
    },
  };
  return m;
}

function removeMeasurement(m) {
  m.dispose();
  ruler.list = ruler.list.filter((x) => x !== m);
  if (ruler.preview === m) { ruler.preview = null; ruler.start = null; }
}

/** Point under the mouse for measuring: snaps to grid on the workplane and to nearby corners on shapes. */
function rulerPoint(clientX, clientY) {
  setRay(clientX, clientY);
  const hit = raycaster.intersectObjects([...world.children, workplane], false)[0];
  if (!hit) return null;
  let p = hit.point.clone();
  if (hit.object === workplane) {
    p.set(snap(p.x), 0, snap(p.z));
  } else if (hit.face) {
    const o = hit.object;
    const pos = o.geometry.attributes.position;
    let best = null;
    let bestD = Infinity;
    for (const i of [hit.face.a, hit.face.b, hit.face.c]) {
      const v = V().fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
      const d = v.distanceTo(p);
      if (d < bestD) { bestD = d; best = v; }
    }
    if (bestD < camera.position.distanceTo(p) * 0.03) p = best;
  }
  return p;
}

function setRuler(on) {
  ruler.active = on;
  if (!on) {
    for (const m of [...ruler.list]) removeMeasurement(m);
    if (ruler.preview) removeMeasurement(ruler.preview);
    ruler.start = null;
    hoverDot.visible = false;
  } else {
    select([]);
  }
  $('[data-action="ruler"]').classList.toggle('active', on);
  renderer.domElement.style.cursor = on ? 'crosshair' : '';
  updateToolbar();
}

function rulerClick(clientX, clientY) {
  const p = rulerPoint(clientX, clientY);
  if (!p) return;
  if (!ruler.start) {
    ruler.start = p;
    ruler.preview = createMeasurement();
    ruler.preview.set(p, p);
  } else {
    ruler.preview.set(ruler.start, p);
    ruler.list.push(ruler.preview);
    ruler.preview = null;
    ruler.start = null;
  }
}

function rulerHover(clientX, clientY) {
  const p = rulerPoint(clientX, clientY);
  hoverDot.visible = !!p;
  if (!p) return;
  hoverDot.position.copy(p);
  if (ruler.start) ruler.preview.set(ruler.start, p);
}

function scaleRulerDots() {
  const dots = [hoverDot, ...[...ruler.list, ruler.preview].filter(Boolean).flatMap((m) => m.dots)];
  for (const d of dots) d.scale.setScalar(camera.position.distanceTo(d.position) * 0.004);
}

// ---------------------------------------------------------------- makers: cookie cutters, stamps, loops, drawings, GIFs, phone previews
function toggleMenu(sel) {
  const menu = $(sel);
  const open = menu.hidden;
  for (const m of $$('.menu')) m.hidden = true;
  menu.hidden = !open;
  return menu;
}

/** The shapes a maker should use: the selection, or everything if nothing is selected. */
const makerObjects = () => (selection.size ? [...selection] : world.children).filter((o) => !o.userData.hole);
const docName = () => $('#doc-name').value || 'My design';

/** The selected solids, or (if nothing is selected) a quick drawing made with the Scribble pad. */
async function selectedOrDrawn(prompt) {
  const objs = [...selection].filter((o) => !o.userData.hole);
  if (objs.length) return { objs, drawn: false };
  toast(prompt);
  const params = await openScribble();
  if (!params) return null;
  const n = buildShapeGeometry('scribble', params).natural;
  const temp = new THREE.Mesh(buildShapeGeometry('scribble', params).geometry);
  temp.scale.set(n.x * MM_PER_PX, 5, n.z * MM_PER_PX);
  temp.userData = { color: '#000', hole: false };
  temp.updateMatrixWorld();
  return { objs: [temp], drawn: true };
}

/** Make a cookie cutter or a stamp from an outline seen from above. */
async function makeFromOutline(type) {
  const src = await selectedOrDrawn(type === 'cutter' ? 'Draw the outline for your cookie cutter' : 'Draw the design for your stamp');
  if (!src) return;
  const res = outlineFromObjects(src.objs, docName(), type === 'stamp' ? 0.2 : 0.25);
  if (!res) { toast('Nothing to make it from'); return; }
  const def = SHAPES[type];
  const params = { ...structuredClone(def.params), ...res.params };
  const size = buildShapeGeometry(type, params).natural.clone();
  // Put it next to the original shapes (or in the middle when it came from a drawing).
  const pos = src.drawn
    ? V(0, size.y / 2, 0)
    : V(snap(res.box.max.x + 10 + size.x / 2), size.y / 2, snap((res.box.min.z + res.box.max.z) / 2));
  const matrix = new THREE.Matrix4().compose(pos, new THREE.Quaternion(), size).toArray();
  const o = makeObject({ type, color: def.color, hole: false, params, matrix });
  world.add(o);
  select([o]);
  commit();
  views.focus();
  toast(type === 'cutter'
    ? `Cookie cutter added: ${fmt(size.x)} × ${fmt(size.z)} mm. Change its size and wall in the panel.`
    : `Stamp added: ${fmt(size.x)} × ${fmt(size.z)} mm, with the design mirrored so it stamps the right way round.`);
}

/** Add a hanging loop to the selected design and join them into one piece. */
function addHangingLoop() {
  const objs = [...selection];
  const solids = objs.filter((o) => !o.userData.hole);
  if (!solids.length) { toast('Select the design to hang first (or pick an ornament template)'); return; }
  const box = new THREE.Box3();
  solids.forEach((o) => box.expandByObject(o, true));
  const sz = box.getSize(V());
  const standing = sz.y > Math.max(sz.x, sz.z) * 0.6; // tall models get the loop on top, flat ones at the back edge
  const ring = 10, overlap = 1.5;
  const thick = Math.min(Math.max(standing ? sz.z : sz.y, 1.5), 4);
  const pos = standing
    ? V((box.min.x + box.max.x) / 2, box.max.y + ring / 2 - overlap, (box.min.z + box.max.z) / 2)
    : V((box.min.x + box.max.x) / 2, box.min.y + thick / 2, box.min.z - ring / 2 + overlap);
  const quat = standing ? new THREE.Quaternion().setFromAxisAngle(V(1, 0, 0), Math.PI / 2) : new THREE.Quaternion();
  const matrix = new THREE.Matrix4().compose(pos, quat, V(ring, thick, ring)).toArray();
  const loop = makeObject({ type: 'tube', color: solids[0].userData.color, hole: false, params: { wall: 45 }, matrix });
  world.add(loop);
  select([...objs, loop]);
  groupSelected();
  toast('Hanging loop added and joined on. Ungroup if you want to move it.');
}

/** Add the Lake Forest Library building model (from assets/) to the design, all selected so it moves as one. */
async function insertLandmark() {
  let design;
  try {
    design = await (await fetch(new URL('../assets/lake-forest-library.blockwork.json', import.meta.url))).json();
  } catch (err) {
    console.error(err);
    toast('The library model could not be loaded. (It needs the app to be on a web address, like GitHub Pages.)');
    return;
  }
  const p = placementPoint();
  const shift = new THREE.Matrix4().makeTranslation(snap(p.x), 0, snap(p.z));
  const added = design.objects.map((s) => {
    const copy = structuredClone(s);
    delete copy.id;
    copy.matrix = shift.clone().multiply(new THREE.Matrix4().fromArray(copy.matrix)).toArray();
    const o = makeObject(copy);
    world.add(o);
    return o;
  });
  select(added);
  commit();
  views.focus();
  toast(`Lake Forest Library added: ${added.length} pieces, all selected so you can move them together. Group them to make one piece.`);
}

function openShow(kind) {
  const objs = makerObjects();
  let problem = null;
  if (kind === 'coloring' || kind === 'blueprint') problem = openDrawing(objs, docName(), kind);
  else if (kind === 'turntable') problem = openTurntable(objs, docName());
  if (problem) toast(problem);
}

async function phonePreview() {
  const objs = selection.size ? [...selection] : world.children;
  const state = { name: docName(), objects: objs.map(stateOf) };
  const problem = await openPhonePreview(state, (type) => paramsFor(type, {}), docName());
  if (problem) toast(problem);
}

// ---------------------------------------------------------------- files
function newDesign() {
  if (world.children.length && !confirm('Start a new design? Anything you have not saved to a file will be cleared.')) return;
  loadState({ objects: [], name: 'Untitled design' });
  commit();
  fitView();
}

function saveDesign() {
  const blob = new Blob([JSON.stringify(withAssets(sceneState()))], { type: 'application/json' });
  download(blob, `${safeName()}.blockwork.json`);
}

async function openProject(file) {
  try {
    loadState(JSON.parse(await file.text()));
    commit();
    fitView();
    toast(`Opened ${file.name}`);
  } catch (err) {
    console.error(err);
    toast('That file is not a Blockwork design');
  }
}

/** Bring STL, OBJ and SVG files in as new shapes (a .json file is opened as a project). */
async function importFiles(files, clientX, clientY) {
  const added = [];
  let shiftX = 0; // several files at once are laid out side by side
  for (const file of files) {
    const ext = file.name.split('.').pop().toLowerCase();
    if (ext === 'json') { await openProject(file); return; }
    if (!IMPORT_TYPES.includes(ext)) { toast(`${file.name}: only .stl, .obj and .svg files can be imported`); continue; }
    toast(`Importing ${file.name}…`);
    await new Promise((r) => setTimeout(r, 30)); // let the message show before the work starts
    try {
      const res = await importFile(file);
      const def = SHAPES[res.type];
      let size;
      if (res.type === 'svg') {
        const n = buildShapeGeometry('svg', res.params).natural;
        size = V(n.x * res.mmPerPx, def.size[1], n.z * res.mmPerPx);
      } else {
        size = res.size.clone();
      }
      let note = '';
      const biggest = Math.max(size.x, size.z, res.type === 'svg' ? 0 : size.y);
      if (biggest > 400 || biggest < 2) {
        // Probably made in other units (metres, inches...). Make it a usable size.
        const k = 80 / biggest;
        size.x *= k; size.z *= k;
        if (res.type !== 'svg') size.y *= k;
        note = ` It was ${fmt(biggest)} mm across, so it was resized to fit.`;
      }
      const p = placementPoint(clientX, clientY);
      if (added.length) shiftX += size.x / 2;
      const position = V(snap(p.x + shiftX), p.y + size.y / 2, snap(p.z));
      shiftX += size.x / 2 + 10;
      const matrix = new THREE.Matrix4().compose(position, new THREE.Quaternion(), size).toArray();
      const o = makeObject({ type: res.type, color: def.color, hole: false, params: res.params, matrix });
      world.add(o);
      added.push(o);
      toast(`Imported ${file.name}: ${fmt(size.x)} × ${fmt(size.z)} × ${fmt(size.y)} mm.${note}`);
    } catch (err) {
      console.error(err);
      toast(`Could not import ${file.name}: ${err.message}`);
    }
  }
  if (added.length) {
    select(added);
    commit();
    views.focus();
  }
}

$('#file-input').addEventListener('change', (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  if (files.length) importFiles(files);
});
$('#litho-input').addEventListener('change', (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  if (files.length) importFiles(files);
});
$('#import-input').addEventListener('change', (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  if (files.length) importFiles(files);
});

/** Solid shapes to export, baked into one group with Z pointing up (the 3D-printing convention). */
function exportGroup() {
  const onlySelected = $('#export-selected-only').checked;
  const objs = (onlySelected ? [...selection] : world.children).filter((o) => !o.userData.hole);
  if (!objs.length) {
    toast(onlySelected ? 'Select some solid shapes first, or untick "Only the selected shapes"'
      : world.children.length ? 'Only holes here; there is nothing solid to export' : 'Nothing to export yet; add some shapes first');
    return null;
  }
  const zUp = new THREE.Matrix4().makeRotationX(Math.PI / 2);
  const group = new THREE.Group();
  objs.forEach((o, i) => {
    o.updateMatrixWorld();
    const mesh = new THREE.Mesh(bakeGeometry(o.geometry, zUp.clone().multiply(o.matrixWorld)));
    mesh.name = `${o.userData.type}_${i + 1}`;
    group.add(mesh);
  });
  group.updateMatrixWorld(true);
  return group;
}

function exportModel(format) {
  try {
    const group = exportGroup();
    if (!group) return;
    if (format === 'stl') {
      const data = new STLExporter().parse(group, { binary: true });
      download(new Blob([data], { type: 'model/stl' }), `${safeName()}.stl`);
    } else {
      const text = `# Made with Blockwork. Units: millimetres, Z up.\n${new OBJExporter().parse(group)}`;
      download(new Blob([text], { type: 'model/obj' }), `${safeName()}.obj`);
    }
    group.children.forEach((m) => m.geometry.dispose());
  } catch (err) {
    console.error(err);
    toast(`Sorry, the ${format.toUpperCase()} export failed: ${err.message}`);
  }
}

function exportPNG() {
  const hidden = [gizmo.getHelper(), ...boxHelpers.values(), hoverDot];
  hidden.forEach((h) => { h.userData.wasVisible = h.visible; h.visible = false; });
  renderer.render(scene, camera);
  renderer.domElement.toBlob((blob) => download(blob, `${safeName()}.png`));
  hidden.forEach((h) => { h.visible = h.userData.wasVisible; });
}

// ---------------------------------------------------------------- camera views
function fitView(objs = world.children, dir) {
  const box = new THREE.Box3();
  objs.forEach((o) => box.expandByObject(o));
  if (box.isEmpty()) box.set(V(-60, 0, -60), V(60, 20, 60));
  const center = box.getCenter(V());
  const radius = Math.max(box.getSize(V()).length() / 2, 15);
  // Fit both ways, so tall phone screens see the whole design too.
  const vHalf = THREE.MathUtils.degToRad(camera.fov / 2);
  const hHalf = Math.atan(Math.tan(vHalf) * camera.aspect);
  const dist = radius / Math.sin(Math.min(vHalf, hHalf)) * 1.05;
  const d = dir ?? camera.position.clone().sub(controls.target).normalize();
  camera.position.copy(center).addScaledVector(d, dist);
  controls.target.copy(center);
  controls.update();
}

const views = {
  home: () => fitView(world.children, V(0.5, 0.62, 0.72).normalize()),
  focus: () => fitView(selection.size ? [...selection] : world.children),
  top: () => fitView(world.children, V(0, 1, 0.0001).normalize()),
  front: () => fitView(world.children, V(0, 0.08, 1).normalize()),
  side: () => fitView(world.children, V(1, 0.08, 0).normalize()),
};

// ---------------------------------------------------------------- inspector
const fields = {
  'size-w': [(o) => Math.abs(o.scale.x), (o, v) => keepBottom(o, () => { o.scale.x = Math.sign(o.scale.x) * v; })],
  'size-l': [(o) => Math.abs(o.scale.z), (o, v) => keepBottom(o, () => { o.scale.z = Math.sign(o.scale.z) * v; })],
  'size-h': [(o) => Math.abs(o.scale.y), (o, v) => keepBottom(o, () => { o.scale.y = Math.sign(o.scale.y) * v; })],
  'pos-x': [(o) => o.position.x, (o, v) => { o.position.x = v; }],
  'pos-y': [(o) => -o.position.z, (o, v) => { o.position.z = -v; }],
  'pos-z': [(o) => bottomOf(o), (o, v) => { o.position.y += v - bottomOf(o); }],
  'rot-x': [(o) => o.rotation.x * DEG, (o, v) => keepBottom(o, () => { o.rotation.x = v / DEG; })],
  'rot-y': [(o) => -o.rotation.z * DEG, (o, v) => keepBottom(o, () => { o.rotation.z = -v / DEG; })],
  'rot-z': [(o) => o.rotation.y * DEG, (o, v) => { o.rotation.y = v / DEG; }],
};

const swatchBox = $('#swatches');
for (const c of COLORS) {
  const b = document.createElement('button');
  b.style.background = c;
  b.title = c;
  b.dataset.color = c;
  b.addEventListener('click', () => setColor(c));
  swatchBox.appendChild(b);
}
$('#color').addEventListener('input', (e) => {
  for (const o of selection) { o.userData.color = e.target.value; o.userData.hole = false; refreshLook(o); }
});
$('#color').addEventListener('change', (e) => setColor(e.target.value));
$('#btn-solid').addEventListener('click', () => setHole(false));
$('#btn-hole').addEventListener('click', () => setHole(true));

for (const input of $$('[data-field]')) {
  input.addEventListener('change', () => {
    const o = [...selection][0];
    const v = parseFloat(input.value);
    if (!o || !Number.isFinite(v)) { updateInspector(); return; }
    const isSize = input.dataset.field.startsWith('size');
    fields[input.dataset.field][1](o, isSize ? Math.max(0.1, v) : v);
    o.updateMatrixWorld();
    updateInspector();
    commit();
  });
}

/** Shapes sized by their settings in mm keep exactly that size (mirroring is still allowed). */
function lockSize(o, natural = buildShapeGeometry(o.userData.type, o.userData.params).natural) {
  for (const a of ['x', 'y', 'z']) o.scale[a] = (Math.sign(o.scale[a]) || 1) * natural[a];
}

/** Change a shape's settings (teeth, sides, text, font, edges, drawing...) and rebuild it. */
async function applyParams(o, patch) {
  const type = o.userData.type;
  const next = { ...(o.userData.params ?? {}), ...patch };
  if (type === 'text') {
    // Both fonts are needed to keep the letters the same size when switching.
    await Promise.all([loadFont(paramsFor(type, o.userData.params).font), loadFont(paramsFor(type, next).font)]).catch(() => {});
    if (!o.parent) return;
  }
  const before = buildShapeGeometry(type, o.userData.params).natural;
  o.userData.params = next;
  const { natural } = buildShapeGeometry(type, next);
  keepBottom(o, () => {
    if (SHAPES[type]?.fixedSize) {
      lockSize(o, natural);
    } else if (SHAPES[type]?.fitWidth) {
      // Keep the same millimetres per unit so letters / drawings keep their scale.
      const k = Math.abs(o.scale.z) / before.z;
      o.scale.x = (Math.sign(o.scale.x) || 1) * k * natural.x;
      o.scale.z = (Math.sign(o.scale.z) || 1) * k * natural.z;
      if (SHAPES[type]?.natural === 'exact') o.scale.y = (Math.sign(o.scale.y) || 1) * natural.y; // heights are set in mm
    }
    refreshGeometry(o);
  });
}

let paramOwner = null;
let paramRefresh = null;

function renderParamFields(o) {
  const box = $('#param-rows');
  const spec = o ? SHAPES[o.userData.type]?.spec ?? [] : [];
  box.hidden = !spec.length;
  if (paramOwner === o && box.dataset.type === (o?.userData.type ?? '')) { paramRefresh?.(); return; }
  paramOwner = o;
  paramRefresh = null;
  box.dataset.type = o?.userData.type ?? '';
  box.innerHTML = '';
  if (!o) return;
  const values = () => paramsFor(o.userData.type, o.userData.params);
  const rows = [];

  const apply = async (patch) => {
    await applyParams(o, patch);
    updateInspector();
    commit();
  };

  for (const f of spec) {
    // (A list of buttons can't sit inside a <label>: clicking the label would press the first one.)
    const label = document.createElement(f.type === 'font' || f.type === 'note' ? 'div' : 'label');
    label.className = `param param-${f.type}`;
    const title = document.createElement('span');
    title.textContent = f.label ?? '';
    if (f.label) label.appendChild(title);
    let control;
    let refresh;

    if (f.type === 'note') {
      control = document.createElement('div');
      control.className = `note-box ${f.className ?? ''}`;
      refresh = () => { control.textContent = f.text(values()); };
    } else if (f.type === 'font') {
      control = document.createElement('div');
      control.className = 'font-list';
      control.setAttribute('role', 'listbox');
      for (const font of FONTS) {
        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.font = font.id;
        b.setAttribute('role', 'option');
        b.innerHTML = `<span style='${previewStyle(font)}'>${font.label}</span>`;
        b.addEventListener('click', (e) => { e.preventDefault(); apply({ font: font.id }); });
        control.appendChild(b);
      }
      refresh = (v) => {
        for (const b of control.children) {
          const on = b.dataset.font === v;
          b.classList.toggle('active', on);
          b.setAttribute('aria-selected', on);
        }
      };
    } else if (f.type === 'select') {
      control = document.createElement('select');
      for (const [value, text] of f.options) control.add(new Option(text, value));
      control.addEventListener('change', () => apply({ [f.key]: control.value }));
      refresh = (v) => { control.value = v; };
    } else if (f.type === 'textarea') {
      control = document.createElement('textarea');
      control.rows = 3;
      control.maxLength = 300;
      control.placeholder = 'Type your message. Press Enter for a new line.';
      let timer;
      control.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(() => apply({ [f.key]: control.value }), 350); // update as you type
      });
      control.addEventListener('change', () => { clearTimeout(timer); apply({ [f.key]: control.value }); });
      refresh = (v) => { if (document.activeElement !== control) control.value = v; };
    } else {
      control = document.createElement('input');
      if (f.type === 'number') Object.assign(control, { type: 'number', min: f.min, max: f.max, step: f.step });
      else control.maxLength = 60;
      control.addEventListener('change', () => {
        let v = control.value;
        if (f.type === 'number') {
          v = parseFloat(v);
          if (!Number.isFinite(v)) { control.value = values()[f.key]; return; }
          let max = f.max;
          if (f.key === 'edge') max = Math.min(max, Math.floor(edgeLimit(o.userData.type, o.userData.params, absScale(o)) * 10) / 10);
          v = Math.round(Math.min(max, Math.max(f.min, v)) / f.step) * f.step;
          v = Math.round(v * 1000) / 1000;
          control.value = v;
        }
        apply({ [f.key]: v });
      });
      refresh = (v) => {
        if (document.activeElement !== control) control.value = v;
        if (f.key === 'edge') {
          const lim = Math.floor(edgeLimit(o.userData.type, o.userData.params, absScale(o)) * 10) / 10;
          title.textContent = `${f.label} · max ${fmt(lim)}`;
        }
      };
    }
    control.dataset.param = f.key;
    label.appendChild(control);
    box.appendChild(label);
    rows.push({ f, label, refresh });
  }

  paramRefresh = () => {
    const v = values();
    for (const { f, label, refresh } of rows) {
      label.hidden = f.showIf ? !f.showIf(v) : false;
      refresh(v[f.key]);
    }
  };
  paramRefresh();
}

$('#btn-edit-scribble').addEventListener('click', async () => {
  const o = [...selection][0];
  if (!o || o.userData.type !== 'scribble') return;
  const params = await openScribble(o.userData.params);
  if (!params || !o.parent) return;
  await applyParams(o, params);
  updateInspector();
  commit();
});

function updateInspector() {
  const objs = [...selection];
  const one = objs.length === 1 ? objs[0] : null;
  $('#insp-empty').hidden = objs.length > 0;
  $('#insp-body').hidden = objs.length === 0;
  if (!objs.length) { $('#insp-title').textContent = 'Nothing selected'; renderParamFields(null); updateDimensions(); return; }
  const label = (o) => (o.userData.type === 'group' ? 'Group' : SHAPES[o.userData.type]?.label ?? o.userData.type);
  $('#insp-title').textContent = one ? `${label(one)}${one.userData.hole ? ' (hole)' : ''}` : `${objs.length} shapes selected`;

  const allHoles = objs.every((o) => o.userData.hole);
  const allSolid = objs.every((o) => !o.userData.hole);
  $('#btn-hole').classList.toggle('active', allHoles);
  $('#btn-solid').classList.toggle('active', allSolid);
  $('#color-row').classList.toggle('disabled', allHoles);
  const color = objs[0].userData.color;
  $('#color').value = color;
  for (const b of swatchBox.children) b.classList.toggle('active', allSolid && objs.every((o) => o.userData.color === b.dataset.color));

  $('#transform-fields').hidden = !one;
  const fixed = !!(one && SHAPES[one.userData.type]?.fixedSize);
  for (const i of $$('[data-field^="size"]')) {
    i.disabled = fixed;
    i.title = fixed ? 'This part is sized by its settings above, so it stays accurate.' : '';
  }
  $('#size-legend').textContent = fixed ? 'Size (mm) · set by the settings above' : 'Size (mm)';
  $('#align-tools').hidden = objs.length < 2;
  for (const b of $$('[data-distribute]')) b.disabled = objs.length < 3;
  $('#btn-edit-scribble').hidden = !(one && one.userData.type === 'scribble');
  renderParamFields(one);
  updateDimensions();
  if (one) {
    for (const input of $$('[data-field]')) {
      if (document.activeElement === input) continue;
      input.value = fmt(fields[input.dataset.field][0](one));
    }
  }
}

function updateToolbar() {
  const n = selection.size;
  const btn = (a) => $(`[data-action="${a}"]`);
  btn('undo').disabled = !undoStack.length;
  btn('redo').disabled = !redoStack.length;
  for (const a of ['duplicate', 'delete']) btn(a).disabled = !n;
  btn('group').disabled = n < 2;
  btn('ungroup').disabled = ![...selection].some((o) => o.userData.type === 'group');
  for (const b of $$('[data-mode]')) b.classList.toggle('active', b.dataset.mode === gizmoMode);
  $('#status').textContent = ruler.active
    ? 'Ruler: click two points to measure · Esc to stop · press Ruler again to clear'
    : n
      ? 'Drag to move · Shift+click to add to selection · Arrow keys nudge'
      : 'Left-drag: orbit · Right-drag: pan · Scroll: zoom';
}

function setMode(mode) {
  gizmoMode = mode;
  if (gizmo.object) gizmo.setMode(mode);
  updateToolbar();
}

// ---------------------------------------------------------------- toolbar wiring
const actions = {
  new: newDesign,
  open: () => $('#file-input').click(),
  import: () => $('#import-input').click(),
  save: saveDesign,
  'export-menu': () => {
    const menu = toggleMenu('#export-menu');
    if (!menu.hidden) {
      const box = $('#export-selected-only');
      box.disabled = !selection.size;
      if (!selection.size) box.checked = false; // otherwise keep the user's choice; it starts unticked
    }
  },
  'export-stl': () => exportModel('stl'),
  'export-obj': () => exportModel('obj'),
  'export-png': exportPNG,
  undo, redo,
  duplicate,
  delete: deleteSelected,
  group: groupSelected,
  ungroup: ungroupSelected,
  help: () => $('#help').showModal(),
  'mirror-x': () => mirror('x'),
  'mirror-y': () => mirror('z'),
  'mirror-z': () => mirror('y'),
  drop: dropToPlane,
  ruler: () => setRuler(!ruler.active),
  'make-menu': () => toggleMenu('#make-menu'),
  'select-all': () => { select(world.children); if (!world.children.length) toast('There are no shapes to select yet'); },
  'make-cutter': () => makeFromOutline('cutter'),
  'make-stamp': () => makeFromOutline('stamp'),
  'make-loop': () => addHangingLoop(),
  'make-coloring': () => openShow('coloring'),
  'make-blueprint': () => openShow('blueprint'),
  'make-gif': () => openShow('turntable'),
  'make-phone': () => phonePreview(),
};

document.addEventListener('click', (e) => {
  const actionBtn = e.target.closest('[data-action]');
  const keepOpen = e.target.closest('.menu-wrap') && !(actionBtn && !actionBtn.dataset.action.endsWith('-menu'));
  if (!keepOpen) for (const m of $$('.menu')) m.hidden = true;
  if (actionBtn) actions[actionBtn.dataset.action]?.();
  const modeBtn = e.target.closest('[data-mode]');
  if (modeBtn) setMode(modeBtn.dataset.mode);
  const viewBtn = e.target.closest('[data-view]');
  if (viewBtn) views[viewBtn.dataset.view]();
  const alignBtn = e.target.closest('[data-align]');
  if (alignBtn) { const [axis, where] = alignBtn.dataset.align.split(','); alignSelected(axis, +where); }
  const distBtn = e.target.closest('[data-distribute]');
  if (distBtn) distributeSelected(distBtn.dataset.distribute);
});

$('#snap').addEventListener('change', () => {
  const s = snapStep();
  gizmo.setTranslationSnap(s || null);
  gizmo.setScaleSnap(s || null);
  for (const i of $$('[data-field^="size"], [data-field^="pos"]')) i.step = s || 'any';
});
$('#snap').dispatchEvent(new Event('change'));
$('#doc-name').addEventListener('change', commit);

// ---------------------------------------------------------------- keyboard
addEventListener('keydown', (e) => {
  if (viewMode) return;
  if (e.target.closest?.('input, select, textarea') || document.querySelector('dialog[open]')) return;
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  let handled = true;
  if (mod && k === 'z' && !e.shiftKey) undo();
  else if (mod && (k === 'y' || (k === 'z' && e.shiftKey))) redo();
  else if (mod && k === 'c') copySelected();
  else if (mod && k === 'v') paste();
  else if (mod && k === 'd') duplicate();
  else if (mod && k === 'g') (e.shiftKey ? ungroupSelected : groupSelected)();
  else if (mod && k === 'a') select(world.children);
  else if (mod && k === 's') saveDesign();
  else if (mod && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) raise(e.key === 'ArrowUp' ? 1 : -1, e.shiftKey);
  else if (mod) handled = false;
  else if (ruler.active && e.key === 'Escape') { if (ruler.preview) removeMeasurement(ruler.preview); else setRuler(false); }
  else if (ruler.active && (e.key === 'Delete' || e.key === 'Backspace')) { const m = ruler.preview ?? ruler.list.at(-1); if (m) removeMeasurement(m); }
  else if (k === 'm') setRuler(!ruler.active);
  else if (e.key === 'Delete' || e.key === 'Backspace') deleteSelected();
  else if (e.key === 'Escape') select([]);
  else if (e.key.startsWith('Arrow') && selection.size) nudge(e.key, e.shiftKey);
  else if (k === 'w') setMode('translate');
  else if (k === 'e') setMode('rotate');
  else if (k === 'r') setMode('scale');
  else if (k === 'h' && selection.size) setHole(![...selection].every((o) => o.userData.hole));
  else if (k === 'd' && selection.size) dropToPlane();
  else if (k === 'f') views.focus();
  else if (e.key === 'Home') views.home();
  else if (e.key === '?') $('#help').showModal();
  else handled = false;
  if (handled) e.preventDefault();
});

// ---------------------------------------------------------------- shape palette
// Shapes are grouped into collapsible sections with a search box. Thumbnails are drawn
// only when a button scrolls into view, a few per frame, so a long palette stays quick.
const palette = $('#palette');
const KEYWORDS = {
  braille: 'accessible tactile blind sign', qr: 'link url website code scan', litho: 'photo picture image light',
  gem: 'diamond crystal jewel', arcTube: 'torus bend curve arch', pie: 'pacman sector slice wedge', spring: 'coil helix',
  bolt: 'screw thread m3 m4 m5 m6 m8', nut: 'thread screw', knob: 'dial handle grip', keychain: 'tag key ring fob',
  bookmark: 'book reading', signStand: 'nameplate plaque sign holder', bookend: 'book shelf l bracket', honeycomb: 'hexagon grid panel',
  roundedRect: 'plate tile', roundedPolygon: 'hexagon plate tile', crescent: 'moon', lightning: 'bolt flash', check: 'tick yes',
  plus: 'cross add first aid', speech: 'talk chat comic', badge: 'seal medal rosette award', puzzle: 'jigsaw', rack: 'gear linear',
  pegHole: 'socket', snapClip: 'clip hook cantilever latch', hinge: 'door lid', pipeElbow: 'tube bend', pipeTee: 'tube joint t',
  capsule: 'pill', cutter: 'cookie biscuit baking dough cutter', stamp: 'rubber ink print mirror', lflModel: 'landmark building dome model lake forest library souvenir', hangLoop: 'ornament hook hang loop', ornBauble: 'christmas holiday ball', ornSnowflake: 'winter christmas', ornTree: 'christmas holiday', ornBell: 'christmas holiday', ornGingerbread: 'christmas cookie', ornSnowman: 'winter', ornEgg: 'easter spring', ornFlower: 'spring mothers day', ornPumpkin: 'halloween autumn fall thanksgiving', ornLeaf: 'autumn fall', ornSun: 'summer', ornHeart: 'valentine love', ornStar: 'christmas holiday', paraboloid: 'dome bullet nose', frustum: 'truncated cone pyramid', tetrahedron: 'd4 dice triangle',
  octahedron: 'd8 dice', dodecahedron: 'd12 dice', icosahedron: 'd20 dice', polygon: 'hexagon prism', text: 'letters words name',
  scribble: 'draw sketch freehand', roof: 'triangle prism house', roundRoof: 'half cylinder arch', ring: 'washer donut',
};
const ICONS = {
  scribble: '<path d="M8 34c6-14 10-22 14-18s-6 16 0 18 10-20 16-16-4 14 2 14" fill="none" stroke="#8e24aa" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>',
  litho: '<rect x="7" y="9" width="34" height="30" rx="3" fill="#f5f5f5" stroke="#9e9e9e" stroke-width="2"/><circle cx="17" cy="19" r="4" fill="#ffcc80"/><path d="M9 36l11-11 7 7 5-5 7 9z" fill="#78909c"/>',
  cutter: '<path d="M24 41C10 31 6 23 6 16c0-6 5-10 10-10 4 0 7 2 8 5 1-3 4-5 8-5 5 0 10 4 10 10 0 7-4 15-18 25z" fill="none" stroke="#ef5350" stroke-width="3.2" stroke-linejoin="round"/><path d="M24 35C14 28 11 22 11 17c0-3 3-6 6-6 3 0 5 2 7 5 2-3 4-5 7-5 3 0 6 3 6 6 0 5-3 11-13 18z" fill="#f8bbd0" opacity=".6"/>',
  stamp: '<rect x="8" y="22" width="32" height="14" rx="3" fill="#8d6e63"/><rect x="18" y="8" width="12" height="16" rx="5" fill="#6d4c41"/><path d="M12 40h24" stroke="#e53935" stroke-width="4" stroke-linecap="round"/>',
  landmark: '<rect x="4" y="36" width="40" height="6" rx="2" fill="#1a483d"/><rect x="5" y="22" width="38" height="14" fill="#9a6b57"/><path d="M4 23l20-3 20 3z" fill="#5d6870"/><rect x="16" y="14" width="16" height="22" fill="#9a6b57"/><path d="M15 22l9-7 9 7z" fill="#9a6b57" stroke="#d9cdb4" stroke-width="1"/><rect x="15" y="12" width="18" height="2.5" fill="#d9cdb4"/><path d="M17 12a7 6 0 0 1 14 0z" fill="#b9c2c7"/><rect x="22" y="29" width="4" height="7" fill="#2f2a26"/>',
  loop: '<circle cx="24" cy="12" r="7" fill="none" stroke="#1a483d" stroke-width="3.5"/><path d="M24 19c-11 0-15 7-15 14 0 6 7 9 15 9s15-3 15-9c0-7-4-14-15-14z" fill="#c62828"/>',
};

const sectionEls = new Map();
const thumbsDone = new Set();
const thumbQueue = [];

for (const [cat, title] of CATEGORIES) {
  const keys = Object.keys(SHAPES).filter((k) => !SHAPES[k].hidden && SHAPES[k].cat === cat);
  if (!keys.length) continue;
  const details = document.createElement('details');
  details.className = 'palette-section';
  details.open = cat === 'basic' || cat === 'text' || cat === 'holes';
  details.innerHTML = `<summary>${title} <span class="count">${keys.length}</span></summary><div class="palette-grid"></div>`;
  const grid = details.querySelector('.palette-grid');
  for (const key of keys) {
    const def = SHAPES[key];
    const b = document.createElement('button');
    b.draggable = !def.special;
    b.dataset.shape = key;
    b.dataset.search = `${def.label} ${key} ${title} ${KEYWORDS[key] ?? ''}`.toLowerCase();
    b.title = {
      scribble: 'Draw your own shape',
      litho: 'Turn a photo into a lithophane',
      cutter: 'Turn the selected shapes (or a drawing) into a cookie cutter',
      stamp: 'Turn the selected shapes (or a drawing) into a stamp, mirrored automatically',
      loop: 'Add a hanging loop to the selected design',
      landmark: 'Add a model of the Lake Forest Library building (made of pieces you can change)',
    }[def.special] ?? `Add ${def.label.toLowerCase()} (click, or drag onto the workplane)`;
    b.innerHTML = `<span class="ph"></span><span>${def.label}</span>`;
    b.addEventListener('click', () => {
      if (def.special === 'litho') $('#litho-input').click();
      else if (def.special === 'cutter') makeFromOutline('cutter');
      else if (def.special === 'stamp') makeFromOutline('stamp');
      else if (def.special === 'loop') addHangingLoop();
      else if (def.special === 'landmark') insertLandmark();
      else addShape(key);
    });
    b.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', key);
      e.dataTransfer.effectAllowed = 'copy';
    });
    grid.appendChild(b);
  }
  palette.appendChild(details);
  sectionEls.set(cat, details);
}

$('#shape-search').addEventListener('input', (e) => {
  const words = e.target.value.toLowerCase().split(/\s+/).filter(Boolean);
  for (const details of sectionEls.values()) {
    let shown = 0;
    for (const b of details.querySelectorAll('[data-shape]')) {
      const hit = words.every((w) => b.dataset.search.includes(w));
      b.hidden = !hit;
      if (hit) shown++;
    }
    details.hidden = !shown;
    if (words.length) details.open = shown > 0;
  }
});

viewport.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
viewport.addEventListener('drop', (e) => {
  e.preventDefault();
  if (e.dataTransfer.files?.length) { importFiles([...e.dataTransfer.files], e.clientX, e.clientY); return; }
  const key = e.dataTransfer.getData('text/plain');
  if (SHAPES[key]) addShape(key, e.clientX, e.clientY);
});

let thumbKit = null; // one small renderer, reused for every thumbnail
function getThumbKit() {
  if (thumbKit) return thumbKit;
  const r = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  r.setPixelRatio(2);
  r.setSize(48, 48);
  const scene2 = new THREE.Scene();
  scene2.add(new THREE.HemisphereLight(0xffffff, 0x8a97a6, 1.8));
  const l = new THREE.DirectionalLight(0xffffff, 2);
  l.position.set(2, 4, 3);
  scene2.add(l);
  const cam = new THREE.PerspectiveCamera(32, 1, 0.1, 50);
  cam.position.set(1.9, 1.7, 2.6);
  cam.lookAt(0, -0.05, 0);
  thumbKit = { r, scene: scene2, cam };
  return thumbKit;
}

function setThumb(key, src) {
  const slot = palette.querySelector(`[data-shape="${key}"] :first-child`);
  if (!slot) return;
  const img = new Image();
  img.alt = '';
  img.src = src;
  slot.replaceWith(img);
}

function drawThumb(key) {
  const def = SHAPES[key];
  if (ICONS[def.special]) {
    setThumb(key, `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">${ICONS[def.special]}</svg>`)}`);
    return;
  }
  const type = def.base ?? key;
  const params = type === 'text' ? { text: 'Aa' } : def.params;
  const { geometry, natural } = buildShapeGeometry(type, params);
  const size = V(...def.size);
  if (def.fixedSize || def.natural) size.copy(natural);
  if (def.natural === 'flat') size.set(natural.x, (def.size[1] / Math.max(def.size[0], def.size[2])) * Math.max(natural.x, natural.z), natural.z);
  else if (def.fitWidth) size.x = (size.z * natural.x) / natural.z;
  const { r, scene: s2, cam } = getThumbKit();
  const mesh = new THREE.Mesh(geometry, makeMaterial({ color: def.color ?? '#90a4ae', hole: def.hole }));
  if (def.hole) mesh.material.opacity = 0.6;
  mesh.scale.copy(size).divideScalar(Math.max(size.x, size.y, size.z) || 1);
  s2.add(mesh);
  r.render(s2, cam);
  setThumb(key, r.domElement.toDataURL());
  s2.remove(mesh);
  mesh.material.dispose();
}

function queueThumb(key, again = false) {
  if (again) thumbsDone.delete(key);
  if (thumbsDone.has(key)) return;
  thumbsDone.add(key);
  thumbQueue.push(key);
  if (thumbQueue.length === 1) requestAnimationFrame(drainThumbs);
}

function drainThumbs() {
  const start = performance.now();
  while (thumbQueue.length && performance.now() - start < 12) {
    const key = thumbQueue.shift();
    try { drawThumb(key); } catch (err) { console.warn(`No thumbnail for ${key}`, err); }
  }
  if (thumbQueue.length) requestAnimationFrame(drainThumbs);
}

const thumbWatcher = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (e.isIntersecting) {
      queueThumb(e.target.dataset.shape);
      thumbWatcher.unobserve(e.target);
    }
  }
}, { root: $('.sidebar'), rootMargin: '150px' });
for (const b of palette.querySelectorAll('[data-shape]')) thumbWatcher.observe(b);

// ---------------------------------------------------------------- resize & render loop
function resize() {
  const { clientWidth: w, clientHeight: h } = viewport;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  labelRenderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(viewport);
resize();

renderer.setAnimationLoop(() => {
  controls.update();
  for (const h of boxHelpers.values()) h.update();
  scaleRulerDots();
  renderer.render(scene, camera);
  labelRenderer.render(scene, camera);
});

// ---------------------------------------------------------------- start up
function restoreAutosave() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) loadState(JSON.parse(saved));
  } catch (err) {
    console.warn('Could not restore the autosaved design', err);
  }
}

// A phone-preview link (#view=…) opens the design to look at, without touching anything saved here.
async function startViewMode(code) {
  viewMode = true;
  document.body.classList.add('view-mode');
  $('#view-banner').hidden = false;
  try {
    const design = await linkToDesign(code);
    loadState(design);
    $('#view-title').textContent = design.name || 'Shared design';
    document.title = `${design.name || 'Shared design'} · Blockwork`;
    views.home();
    controls.autoRotate = true;
    controls.autoRotateSpeed = 2.5;
  } catch (err) {
    console.error(err);
    toast('Sorry, this link could not be opened. It may be incomplete.');
    leaveViewMode(false);
  }
}

function leaveViewMode(keepDesign) {
  viewMode = false;
  controls.autoRotate = false;
  document.body.classList.remove('view-mode');
  $('#view-banner').hidden = true;
  history.replaceState(null, '', location.pathname + location.search);
  if (!keepDesign) restoreAutosave();
  commit();
  autosave();
  views.home();
}

$('#view-edit').addEventListener('click', () => {
  let hasOwn = false;
  try { hasOwn = (JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}').objects || []).length > 0; } catch { /* ignore */ }
  if (hasOwn && !confirm('Open this design for editing? It will replace the design saved in this browser.')) return;
  leaveViewMode(true);
  toast('This is now your own copy. Have fun!');
});
$('#view-spin').addEventListener('click', (e) => {
  controls.autoRotate = !controls.autoRotate;
  e.target.textContent = controls.autoRotate ? 'Pause' : 'Spin';
});

// Also when a shared link is pasted into a tab that already has the app open.
addEventListener('hashchange', () => {
  if (location.hash.startsWith('#view=')) startViewMode(location.hash.slice(6));
});

const sharedCode = location.hash.startsWith('#view=') ? location.hash.slice(6) : null;
if (sharedCode) startViewMode(sharedCode);
else restoreAutosave();
commit();
views.home();
updateToolbar();

// Fonts download in the background; when one arrives, rebuild the text that uses it.
onFontLoaded(() => {
  fontsVersion++;
  for (const o of world.children) {
    if (o.userData.type === 'text' || (o.userData.type === 'group' && JSON.stringify(o.userData.children).includes('"text"'))) {
      keepBottom(o, () => refreshGeometry(o));
    }
  }
  updateInspector();
});
loadFont(DEFAULT_FONT).then(() => { if (thumbsDone.has('text')) queueThumb('text', true); }).catch(() => {});
for (const id of new Set([...current.matchAll(/"font":"([^"]+)"/g)].map((m) => m[1]))) loadFont(id).catch(() => {});
installPreviewFonts();

// Handy for debugging from the browser console.
window.blockwork = { scene, world, camera, controls, select, addShape, applyParams, refreshGeometry, groupSelected, ungroupSelected, sceneState, loadState, commit, alignSelected, distributeSelected, setRuler, ruler };
