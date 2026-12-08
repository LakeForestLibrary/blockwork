// Making things from a design: cookie cutters, fuse-bead patterns and paper models.
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { addAsset, packMask } from './assets.js';
import { bakeGeometry } from './csg.js';

// ================================================================= top-down view
let topKit = null;
function getTopKit() {
  if (!topKit) {
    const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    topKit = { renderer, canvas: document.createElement('canvas') };
  }
  return topKit;
}

const solidsOf = (objects) => objects.filter((o) => !o.userData.hole);

function worldBox(objects) {
  const box = new THREE.Box3();
  for (const o of objects) { o.updateMatrixWorld(); box.expandByObject(o, true); }
  return box;
}

/**
 * Look straight down on some shapes and return what you'd see, one pixel per cell:
 * { w, h, rgba, box } with `mm` millimetres per pixel. Unlit, so colours are exact.
 * Rows run from the back of the workplane (top of the picture) to the front.
 */
export function renderTopView(objects, mm, { maxSide = 1024, margin = 0 } = {}) {
  const solids = solidsOf(objects);
  const box = worldBox(solids);
  if (box.isEmpty()) return null;
  const size = box.getSize(new THREE.Vector3());
  let w = Math.max(1, Math.ceil(size.x / mm) + margin * 2);
  let h = Math.max(1, Math.ceil(size.z / mm) + margin * 2);
  if (Math.max(w, h) > maxSide) { // too detailed: use bigger pixels
    mm *= Math.max(w, h) / maxSide;
    w = Math.max(1, Math.ceil(size.x / mm) + margin * 2);
    h = Math.max(1, Math.ceil(size.z / mm) + margin * 2);
  }
  const { renderer, canvas } = getTopKit();
  renderer.setSize(w, h, false);
  renderer.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  for (const o of solids) {
    const m = new THREE.Mesh(o.geometry, new THREE.MeshBasicMaterial({ color: o.userData.color, side: THREE.DoubleSide }));
    m.matrixAutoUpdate = false;
    m.matrix.copy(o.matrixWorld);
    scene.add(m);
  }
  const cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2;
  const cam = new THREE.OrthographicCamera(-(w * mm) / 2, (w * mm) / 2, (h * mm) / 2, -(h * mm) / 2, 0.1, size.y + 200);
  cam.position.set(cx, box.max.y + 50, cz);
  cam.up.set(0, 0, -1); // back of the workplane at the top of the picture
  cam.lookAt(cx, box.min.y, cz);
  renderer.render(scene, cam);
  scene.traverse((m) => m.material?.dispose());
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(renderer.domElement, 0, 0);
  return { w, h, mm, rgba: ctx.getImageData(0, 0, w, h).data, box };
}

// ================================================================= cookie cutter
/** Capture the outline of some shapes as seen from above, for a cookie cutter. */
export function cutterFromObjects(objects, name = 'cutter') {
  const view = renderTopView(objects, 0.25, { maxSide: 800 });
  if (!view) return null;
  const mask = new Uint8Array(view.w * view.h);
  let any = false;
  for (let i = 0; i < mask.length; i++) if (view.rgba[i * 4 + 3] > 127) { mask[i] = 1; any = true; }
  if (!any) return null;
  const asset = addAsset({ kind: 'mask', name, w: view.w, h: view.h, mmPerPx: view.mm, data: packMask(mask) });
  return { params: { asset }, box: view.box };
}

// ================================================================= dialogs (shared)
function dialog(className, html) {
  const d = document.createElement('dialog');
  d.className = `craft ${className}`;
  d.innerHTML = html;
  document.body.appendChild(d);
  d.addEventListener('close', () => d.remove());
  d.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) d.close(); });
  d.showModal();
  return d;
}

function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

/** Print some HTML on its own (everything else on the page is hidden while printing). */
function printHTML(html, pageCss = '') {
  const holder = document.createElement('div');
  holder.className = 'print-only';
  holder.innerHTML = html;
  const style = document.createElement('style');
  style.textContent = `@media print { body > *:not(.print-only) { display: none !important; } .print-only { display: block !important; } ${pageCss} }`;
  document.body.append(holder, style);
  document.body.classList.add('printing');
  const done = () => { holder.remove(); style.remove(); document.body.classList.remove('printing'); removeEventListener('afterprint', done); };
  addEventListener('afterprint', done);
  window.print();
  setTimeout(done, 1000); // some browsers don't send afterprint
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fileName = (name) => (name.trim() || 'design').replace(/[^\w\- ]+/g, '').replace(/\s+/g, '-');

// ================================================================= bead patterns
// Common fuse-bead colours (generic names).
export const BEAD_COLOURS = [
  ['White', '#f4f4f2'], ['Cream', '#efe3c2'], ['Yellow', '#f6d42a'], ['Orange', '#f08a24'], ['Red', '#d7262e'],
  ['Pink', '#f28ab8'], ['Magenta', '#c2378f'], ['Purple', '#6c3f99'], ['Light blue', '#7cc4ec'], ['Sky blue', '#2f8fdc'], ['Blue', '#2156b8'],
  ['Dark blue', '#1d2a63'], ['Turquoise', '#1fa8a6'], ['Light green', '#8fd067'], ['Green', '#2e9a48'], ['Dark green', '#1f5236'],
  ['Tan', '#d4a974'], ['Brown', '#6e4326'], ['Light grey', '#b9bcbf'], ['Grey', '#7d8186'], ['Dark grey', '#45484c'], ['Black', '#141414'],
].map(([name, hex]) => ({ name, hex, rgb: [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) })); // plain sRGB, like the picture

function nearestBead(r, g, b) {
  let best = BEAD_COLOURS[0], bestD = Infinity;
  for (const c of BEAD_COLOURS) {
    const rm = (r + c.rgb[0]) / 2; // "redmean" colour distance: close to how eyes judge it
    const dr = r - c.rgb[0], dg = g - c.rgb[1], db = b - c.rgb[2];
    const d = (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db;
    if (d < bestD) { bestD = d; best = c; }
  }
  return best;
}

export function openBeadPattern(objects, name, usedNote = '') {
  if (!solidsOf(objects).length) return 'Add some solid shapes first.';
  const box = worldBox(solidsOf(objects));
  const widthMM = box.max.x - box.min.x;
  const d = dialog('beads', `
    <div class="craft-head"><h2>Bead pattern</h2><span class="muted">Your design seen from above, as fuse beads. The colours come from your shapes.</span></div>
    <div class="craft-body">
      <div class="craft-controls">
        <label>Bead size
          <select data-k="pitch"><option value="5">Standard (5 mm)</option><option value="2.6">Mini (2.6 mm)</option></select></label>
        <label>Width in beads <input data-k="cols" type="range" min="5" max="120"><b data-out="cols"></b></label>
        <label class="check"><input data-k="board" type="checkbox" checked> Show pegboard squares (29 × 29)</label>
        <label class="check"><input data-k="numbers" type="checkbox" checked> Number the rows and columns</label>
        <div class="bead-legend"></div>
      </div>
      <div class="craft-preview"><canvas></canvas></div>
    </div>
    <div class="craft-foot">
      <span class="muted" data-out="summary"></span>
      <button data-close>Close</button>
      <button data-act="png">Download picture</button>
      <button data-act="print" class="primary">Print pattern</button>
    </div>`);
  const $k = (k) => d.querySelector(`[data-k="${k}"]`);
  const canvas = d.querySelector('canvas');
  const real = (pitch) => Math.max(5, Math.min(120, Math.round(widthMM / pitch)));
  $k('cols').value = real(5);
  $k('pitch').addEventListener('change', () => { $k('cols').value = real(+$k('pitch').value); draw(); });
  for (const k of ['cols', 'board', 'numbers']) $k(k).addEventListener('input', draw);

  let last = null;
  function draw() {
    const cols = +$k('cols').value;
    const pitch = +$k('pitch').value;
    const view = renderTopView(objects, widthMM / cols, { maxSide: 400 });
    const W = view.w, H = view.h;
    const cells = new Array(W * H).fill(null);
    const counts = new Map();
    for (let i = 0; i < W * H; i++) {
      if (view.rgba[i * 4 + 3] < 128) continue;
      const c = nearestBead(view.rgba[i * 4], view.rgba[i * 4 + 1], view.rgba[i * 4 + 2]);
      cells[i] = c;
      counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    const cell = 16, pad = $k('numbers').checked ? 22 : 6;
    canvas.width = W * cell + pad * 2;
    canvas.height = H * cell + pad * 2;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // grid
    for (let y = 0; y <= H; y++) {
      ctx.strokeStyle = y % 5 === 0 ? '#b8c2bf' : '#e6ebe9';
      ctx.beginPath(); ctx.moveTo(pad, pad + y * cell + 0.5); ctx.lineTo(pad + W * cell, pad + y * cell + 0.5); ctx.stroke();
    }
    for (let x = 0; x <= W; x++) {
      ctx.strokeStyle = x % 5 === 0 ? '#b8c2bf' : '#e6ebe9';
      ctx.beginPath(); ctx.moveTo(pad + x * cell + 0.5, pad); ctx.lineTo(pad + x * cell + 0.5, pad + H * cell); ctx.stroke();
    }
    // beads: a ring with a hole, like the real thing
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const c = cells[y * W + x];
        if (!c) continue;
        const cx = pad + x * cell + cell / 2, cy = pad + y * cell + cell / 2;
        ctx.beginPath();
        ctx.arc(cx, cy, cell * 0.44, 0, Math.PI * 2);
        ctx.arc(cx, cy, cell * 0.16, 0, Math.PI * 2, true);
        ctx.fillStyle = c.hex;
        ctx.fill('evenodd');
        ctx.strokeStyle = 'rgba(0,0,0,.25)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
    if ($k('board').checked) {
      ctx.strokeStyle = '#1a483d';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      for (let x = 29; x < W; x += 29) { ctx.beginPath(); ctx.moveTo(pad + x * cell, pad); ctx.lineTo(pad + x * cell, pad + H * cell); ctx.stroke(); }
      for (let y = 29; y < H; y += 29) { ctx.beginPath(); ctx.moveTo(pad, pad + y * cell); ctx.lineTo(pad + W * cell, pad + y * cell); ctx.stroke(); }
      ctx.setLineDash([]);
      ctx.lineWidth = 1;
    }
    if ($k('numbers').checked) {
      ctx.fillStyle = '#6a6e71';
      ctx.font = '10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (let x = 0; x < W; x++) if ((x + 1) % 5 === 0 || x === 0) ctx.fillText(x + 1, pad + x * cell + cell / 2, pad / 2);
      for (let y = 0; y < H; y++) if ((y + 1) % 5 === 0 || y === 0) ctx.fillText(y + 1, pad / 2, pad + y * cell + cell / 2);
    }
    const list = [...counts].sort((a, b) => b[1] - a[1]);
    const total = list.reduce((t, [, n]) => t + n, 0);
    d.querySelector('.bead-legend').innerHTML = `<h3>Beads needed</h3>${list.map(([c, n]) =>
      `<div class="bead-row"><span class="bead-dot" style="background:${c.hex}"></span>${c.name}<b>${n}</b></div>`).join('')}<div class="bead-row total">Total<b>${total}</b></div>`;
    d.querySelector('[data-out="cols"]').textContent = `${W} × ${H}`;
    const boards = Math.ceil(W / 29) * Math.ceil(H / 29);
    d.querySelector('[data-out="summary"]').textContent =
      `${usedNote} · ${W} × ${H} beads · about ${Math.round(W * pitch)} × ${Math.round(H * pitch)} mm · ${boards} pegboard${boards > 1 ? 's' : ''}`;
    last = { list, total, W, H, pitch };
  }
  draw();

  d.querySelector('[data-act="png"]').addEventListener('click', () => {
    canvas.toBlob((blob) => downloadBlob(blob, `${fileName(name)}-bead-pattern.png`));
  });
  d.querySelector('[data-act="print"]').addEventListener('click', () => {
    const legend = last.list.map(([c, n]) => `<span class="pl"><i style="background:${c.hex}"></i>${esc(c.name)}: <b>${n}</b></span>`).join('');
    printHTML(`
      <div class="print-page">
        <h1>${esc(name)} · bead pattern</h1>
        <p>${last.W} × ${last.H} beads (${last.pitch} mm beads) · ${last.total} beads in total. Iron with baking paper on top, following the bead maker's instructions; an adult should do the ironing.</p>
        <img src="${canvas.toDataURL()}" alt="Bead pattern">
        <div class="print-legend">${legend}</div>
      </div>`, '@page { margin: 10mm; } .print-page img { max-width: 100%; max-height: 220mm; }');
  });
  return null;
}

// ================================================================= paper models
const PAGES = { letter: [215.9, 279.4], a4: [210, 297] };

/** Group a mesh's triangles into flat faces and find which faces share edges. */
function buildFaces(geometry) {
  const g = mergeVertices(geometry.clone().deleteAttribute('normal'), 1e-3);
  const pos = g.attributes.position;
  const idx = g.index.array;
  const P = (i) => new THREE.Vector3().fromBufferAttribute(pos, i);
  const tris = [];
  for (let i = 0; i < idx.length; i += 3) {
    const [a, b, c] = [idx[i], idx[i + 1], idx[i + 2]];
    if (a === b || b === c || a === c) continue;
    const n = P(b).sub(P(a)).cross(P(c).sub(P(a)));
    const area = n.length() / 2;
    if (area < 1e-4) continue;
    n.normalize();
    tris.push({ v: [a, b, c], n, d: n.dot(P(a)), area });
  }
  // Edges -> triangles.
  const edges = new Map();
  const key = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`);
  tris.forEach((t, ti) => { for (let k = 0; k < 3; k++) { const e = key(t.v[k], t.v[(k + 1) % 3]); (edges.get(e) ?? edges.set(e, []).get(e)).push(ti); } });
  // Merge neighbouring triangles that lie in the same plane.
  const parent = tris.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (const list of edges.values()) {
    if (list.length !== 2) continue;
    const [i, j] = list;
    if (tris[i].n.dot(tris[j].n) > 0.9995 && Math.abs(tris[i].d - tris[j].d) < 1e-2) parent[find(i)] = find(j);
  }
  const faceOf = new Map();
  const faces = [];
  tris.forEach((t, ti) => {
    const r = find(ti);
    if (!faceOf.has(r)) { faceOf.set(r, faces.length); faces.push({ tris: [], n: t.n, area: 0 }); }
    const f = faces[faceOf.get(r)];
    f.tris.push(t.v);
    f.area += t.area;
    t.face = faceOf.get(r);
  });
  // Boundary edges of each face (directed, as the triangles go round) and their neighbours.
  for (const f of faces) f.edges = [];
  tris.forEach((t) => {
    for (let k = 0; k < 3; k++) {
      const a = t.v[k], b = t.v[(k + 1) % 3];
      const list = edges.get(key(a, b));
      const other = list.length === 2 ? tris[list[0] === tris.indexOf(t) ? list[1] : list[0]] : null;
      if (other && other.face === t.face) continue; // inside a face
      faces[t.face].edges.push({ a, b, other: other ? other.face : -1 });
    }
  });
  return { faces, P };
}

const sub2 = (p, q) => ({ x: p.x - q.x, y: p.y - q.y });
const cross2 = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/** Do two triangles overlap (more than just touching)? Separating-axis test. */
function trisOverlap(t1, t2) {
  for (const [A, B] of [[t1, t2], [t2, t1]]) {
    for (let i = 0; i < 3; i++) {
      const p = A[i], q = A[(i + 1) % 3];
      const nx = -(q.y - p.y), ny = q.x - p.x;
      let minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity;
      for (const v of A) { const s = v.x * nx + v.y * ny; minA = Math.min(minA, s); maxA = Math.max(maxA, s); }
      for (const v of B) { const s = v.x * nx + v.y * ny; minB = Math.min(minB, s); maxB = Math.max(maxB, s); }
      const len = Math.hypot(nx, ny) || 1;
      if (maxA - minB < 0.05 * len || maxB - minA < 0.05 * len) return false;
    }
  }
  return true;
}

/** Lay a solid's faces out flat in as few pieces as possible, without overlaps. */
function unfold(geometry) {
  const { faces, P } = buildFaces(geometry);
  if (faces.length > 400) throw new Error(`it has ${faces.length} flat faces, which is too many to cut out. Use fewer sides (e.g. a 12-sided cylinder) or simpler shapes.`);
  // Each face's own flat coordinates (seen from outside, so the corners go anticlockwise).
  for (const f of faces) {
    const e0 = f.edges[0] ?? { a: f.tris[0][0], b: f.tris[0][1] };
    const o = P(e0.a);
    const u = P(e0.b).sub(o).normalize();
    const v = new THREE.Vector3().crossVectors(f.n, u);
    f.local = new Map();
    for (const t of f.tris) for (const i of t) if (!f.local.has(i)) { const d = P(i).sub(o); f.local.set(i, { x: d.dot(u), y: d.dot(v) }); }
  }
  const placed = new Map(); // face -> { island, map: vertex -> 2D point }
  const islands = [];
  const tri2D = (f, map) => f.tris.map((t) => t.map((i) => map.get(i)));
  const order = faces.map((_, i) => i).sort((a, b) => faces[b].area - faces[a].area);
  for (const start of order) {
    if (placed.has(start)) continue;
    const island = { faces: [], tris: [] };
    islands.push(island);
    const place = (fi, map) => {
      placed.set(fi, { island, map });
      island.faces.push(fi);
      island.tris.push(...tri2D(faces[fi], map));
    };
    place(start, faces[start].local);
    // Grow the piece by always folding along the longest available edge (keeps long seams joined,
    // e.g. a cylinder's side strips stay one band), skipping any face that would overlap.
    const candidates = [];
    const offer = (fi) => {
      const map = placed.get(fi).map;
      for (const e of faces[fi].edges) {
        if (e.other < 0 || placed.has(e.other)) continue;
        const A = map.get(e.a), B = map.get(e.b);
        candidates.push({ fi, e, len: Math.hypot(B.x - A.x, B.y - A.y) });
      }
    };
    offer(start);
    while (candidates.length) {
      let best = 0;
      for (let i = 1; i < candidates.length; i++) if (candidates[i].len > candidates[best].len) best = i;
      const { fi, e } = candidates.splice(best, 1)[0];
      const gi = e.other;
      if (placed.has(gi)) continue;
      const G = faces[gi], Fmap = placed.get(fi).map;
      // Hinge G onto F along the shared edge (a->b in F is b->a in G).
      const A = Fmap.get(e.a), B = Fmap.get(e.b);
      const ga = G.local.get(e.a), gb = G.local.get(e.b);
      if (!ga || !gb) continue;
      const ang = Math.atan2(B.y - A.y, B.x - A.x) - Math.atan2(gb.y - ga.y, gb.x - ga.x);
      const c = Math.cos(ang), sn = Math.sin(ang);
      const map = new Map();
      for (const [i, q] of G.local) {
        const x = q.x - ga.x, y = q.y - ga.y;
        map.set(i, { x: A.x + x * c - y * sn, y: A.y + x * sn + y * c });
      }
      const mine = tri2D(G, map);
      if (mine.some((t) => island.tris.some((u) => trisOverlap(t, u)))) continue; // would overlap: maybe via another edge
      place(gi, map);
      offer(gi);
    }
  }
  // Classify edges: folds (both sides in the same piece, lined up) or cuts (get a glue tab and a number).
  const lines = islands.map(() => ({ cuts: [], folds: [], tabs: [], labels: [] }));
  const seen = new Set();
  let pairNo = 0;
  let shortEdges = 0;
  const same = (p, q) => Math.hypot(p.x - q.x, p.y - q.y) < 1e-3;
  faces.forEach((F, fi) => {
    const { island, map } = placed.get(fi);
    const L = lines[islands.indexOf(island)];
    for (const e of F.edges) {
      const A = map.get(e.a), B = map.get(e.b);
      const k = e.a < e.b ? `${e.a}_${e.b}` : `${e.b}_${e.a}`;
      if (e.other < 0) { L.cuts.push([A, B]); continue; }
      const G = placed.get(e.other);
      const fold = G.island === island && same(G.map.get(e.a), A) && same(G.map.get(e.b), B);
      if (fold) { if (!seen.has(k)) { seen.add(k); L.folds.push([A, B]); } continue; }
      L.cuts.push([A, B]);
      if (seen.has(k)) continue; // the partner edge already got its tab and number
      seen.add(k);
      const len = Math.hypot(B.x - A.x, B.y - A.y);
      if (len < 2) { shortEdges++; continue; }
      pairNo++;
      // Number both sides; put the tab on this side if it fits, otherwise on the partner side.
      const tabFor = (P1, P2, isl) => {
        const dx = (P2.x - P1.x) / len, dy = (P2.y - P1.y) / len;
        const nx = dy, ny = -dx; // outside of the face
        for (const hgt of [Math.min(7, len * 0.35), Math.min(4, len * 0.25)]) {
          const inset = Math.min(hgt, len * 0.25);
          const poly = [P1, P2, { x: P2.x + nx * hgt - dx * inset, y: P2.y + ny * hgt - dy * inset }, { x: P1.x + nx * hgt + dx * inset, y: P1.y + ny * hgt + dy * inset }];
          const tt = [[poly[0], poly[1], poly[2]], [poly[0], poly[2], poly[3]]];
          if (!tt.some((t) => isl.tris.some((u) => trisOverlap(t, u)))) { isl.tris.push(...tt); return poly; }
        }
        return null;
      };
      let tab = tabFor(A, B, island);
      let tabLines = L;
      if (!tab) {
        const Gi = lines[islands.indexOf(G.island)];
        tab = tabFor(G.map.get(e.b), G.map.get(e.a), G.island);
        tabLines = Gi;
      }
      if (tab) tabLines.tabs.push(tab);
      const label = (P1, P2, LL) => {
        const dx = (P2.x - P1.x) / len, dy = (P2.y - P1.y) / len;
        LL.labels.push({ x: (P1.x + P2.x) / 2 - dy * 2.6, y: (P1.y + P2.y) / 2 + dx * 2.6, text: pairNo, angle: Math.atan2(dy, dx) });
      };
      label(A, B, L);
      label(G.map.get(e.b), G.map.get(e.a), lines[islands.indexOf(G.island)]);
    }
  });
  // (island.tris also holds the glue tabs, which were only needed for the overlap checks)
  return islands.map((isl, i) => ({ tris: isl.faces.flatMap((fi) => tri2D(faces[fi], placed.get(fi).map)), ...lines[i], shortEdges: i === 0 ? shortEdges : 0 }));
}

function islandBounds(piece) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const add = (p) => { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); };
  piece.tris.forEach((t) => t.forEach(add));
  piece.tabs.forEach((t) => t.forEach(add));
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

/** Unfold shapes and arrange the pieces on pages. */
export function paperLayout(objects, { paper = 'letter', fit = true } = {}) {
  const pieces = [];
  for (const o of solidsOf(objects)) {
    o.updateMatrixWorld();
    const g = bakeGeometry(o.geometry, o.matrixWorld);
    for (const p of unfold(g)) pieces.push({ ...p, color: o.userData.color });
  }
  const [PW, PH] = PAGES[paper];
  const margin = 10, gap = 6;
  const areaW = PW - margin * 2, areaH = PH - margin * 2 - 12; // room for a footer
  for (const p of pieces) {
    p.b = islandBounds(p);
    p.rot = p.b.w > areaW && p.b.h <= areaW; // turn sideways if that fits better
  }
  const dims = (p) => (p.rot ? [p.b.h, p.b.w] : [p.b.w, p.b.h]);
  // "fit": as big as the biggest piece allows. Otherwise real size, shrunk only if a piece won't fit on a page.
  let scale = Infinity;
  for (const p of pieces) { const [w, h] = dims(p); scale = Math.min(scale, areaW / (w || 1), areaH / (h || 1)); }
  if (!fit || !Number.isFinite(scale)) scale = Math.min(1, Number.isFinite(scale) ? scale : 1);
  // Shelf packing, biggest first.
  const pages = [];
  let page = null, x = 0, y = 0, shelf = 0;
  for (const p of [...pieces].sort((a, b) => dims(b)[1] - dims(a)[1])) {
    const [w, h] = dims(p).map((v) => v * scale);
    if (!page || x + w > areaW + 1e-6) { x = 0; y += shelf + (page ? gap : 0); shelf = 0; }
    if (!page || y + h > areaH + 1e-6) { page = []; pages.push(page); x = 0; y = 0; shelf = 0; }
    page.push({ p, x: margin + x, y: margin + y });
    x += w + gap;
    shelf = Math.max(shelf, h);
  }
  return { pages, scale, PW, PH, pieces: pieces.length, shortEdges: pieces.reduce((t, p) => t + (p.shortEdges ?? 0), 0) };
}

/** A light, opaque version of a colour, so printed faces aren't too dark to draw on. */
function tint(hex, amount = 0.6) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `#${c.map((v) => Math.round(v + (255 - v) * amount).toString(16).padStart(2, '0')).join('')}`;
}

function pageSVG(page, { scale, PW, PH }, { color, numbers, title }) {
  const parts = [];
  for (const { p, x, y } of page) {
    // Map piece coordinates onto the page (optionally turned 90°), flipping y so it reads like the view from outside.
    const T = (q) => {
      let u = q.x - p.b.minX, v = p.b.maxY - q.y;
      if (p.rot) [u, v] = [v, p.b.w - u];
      return [x + u * scale, y + v * scale];
    };
    const pt = (q) => T(q).map((n) => n.toFixed(2)).join(',');
    const fill = color ? tint(p.color) : '#ffffff';
    parts.push(`<g>`);
    for (const t of p.tabs) parts.push(`<polygon points="${t.map(pt).join(' ')}" fill="#eceff1" stroke="#222" stroke-width="0.3"/>`);
    // All faces as one shape: no hairlines where triangles meet.
    parts.push(`<path d="${p.tris.map((t) => `M${t.map(pt).join('L')}Z`).join('')}" fill="${fill}" stroke="${fill}" stroke-width="0.2" stroke-linejoin="round"/>`);
    for (const [a, b] of p.folds) parts.push(`<line x1="${T(a)[0].toFixed(2)}" y1="${T(a)[1].toFixed(2)}" x2="${T(b)[0].toFixed(2)}" y2="${T(b)[1].toFixed(2)}" stroke="#555" stroke-width="0.3" stroke-dasharray="2 1.2"/>`);
    for (const [a, b] of p.cuts) parts.push(`<line x1="${T(a)[0].toFixed(2)}" y1="${T(a)[1].toFixed(2)}" x2="${T(b)[0].toFixed(2)}" y2="${T(b)[1].toFixed(2)}" stroke="#111" stroke-width="0.4" stroke-linecap="round"/>`);
    if (numbers) {
      for (const l of p.labels) {
        const [lx, ly] = T(l);
        parts.push(`<text x="${lx.toFixed(2)}" y="${ly.toFixed(2)}" font-size="${(2.6 * Math.max(scale, 0.6)).toFixed(2)}" font-family="sans-serif" fill="#1a483d" text-anchor="middle" dominant-baseline="middle">${l.text}</text>`);
      }
    }
    parts.push(`</g>`);
  }
  const note = `${esc(title)} · Cut the solid lines, fold along the dashed lines, glue grey tabs under the edge with the same number.${scale < 0.999 ? ` Printed at ${Math.round(scale * 100)}% of real size.` : ' Real size.'}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${PW}mm" height="${PH}mm" viewBox="0 0 ${PW} ${PH}">
<rect width="${PW}" height="${PH}" fill="#fff"/>
${parts.join('\n')}
<text x="10" y="${PH - 8}" font-size="3.2" font-family="sans-serif" fill="#555">${note}</text>
</svg>`;
}

export function openPaperCraft(objects, name, usedNote = '') {
  if (!solidsOf(objects).length) return 'Select the solid shapes to turn into a paper model first.';
  const d = dialog('paper', `
    <div class="craft-head"><h2>Paper model</h2><span class="muted">Your shapes unfolded into flat pieces to print, cut out, fold and glue.</span></div>
    <div class="craft-body">
      <div class="craft-controls">
        <label>Paper <select data-k="paper"><option value="letter">US Letter</option><option value="a4">A4</option></select></label>
        <label class="check"><input data-k="fit" type="checkbox" checked> As big as the page allows (untick for real size)</label>
        <label class="check"><input data-k="color" type="checkbox" checked> Colour the faces</label>
        <label class="check"><input data-k="numbers" type="checkbox" checked> Number the matching edges</label>
        <p class="muted small">Works best with flat-sided shapes: boxes, pyramids, prisms, dice, gems, low-sided cylinders. Use card stock (about 160–220 g/m²) and score the dashed lines first.</p>
        <p class="craft-error" hidden></p>
      </div>
      <div class="craft-preview pages"></div>
    </div>
    <div class="craft-foot">
      <span class="muted" data-out="summary"></span>
      <button data-close>Close</button>
      <button data-act="svg">Download SVG</button>
      <button data-act="print" class="primary">Print / Save as PDF</button>
    </div>`);
  const $k = (k) => d.querySelector(`[data-k="${k}"]`);
  let svgs = [];
  let layoutCache = null;
  function draw(relayout = true) {
    const err = d.querySelector('.craft-error');
    try {
      if (relayout || !layoutCache) layoutCache = paperLayout(objects, { paper: $k('paper').value, fit: $k('fit').checked });
      const L = layoutCache;
      svgs = L.pages.map((pg) => pageSVG(pg, L, { color: $k('color').checked, numbers: $k('numbers').checked, title: name }));
      d.querySelector('.pages').innerHTML = svgs.map((s, i) => `<figure>${s}<figcaption>Page ${i + 1}</figcaption></figure>`).join('');
      d.querySelector('[data-out="summary"]').textContent =
        `${usedNote} · ${L.pieces} piece${L.pieces > 1 ? 's' : ''} on ${L.pages.length} page${L.pages.length > 1 ? 's' : ''} · ${L.scale < 0.999 ? `${Math.round(L.scale * 100)}% of real size` : L.scale > 1.001 ? `${Math.round(L.scale * 100)}% of real size (enlarged)` : 'real size'}`;
      err.hidden = L.shortEdges < 6;
      if (!err.hidden) err.textContent = `${L.shortEdges} edges are too short for glue tabs. For an easier build, give round shapes fewer sides (12–24) before making the paper model.`;
    } catch (e) {
      if (!/flat faces/.test(e.message)) console.error(e);
      svgs = [];
      d.querySelector('.pages').innerHTML = '';
      err.hidden = false;
      err.textContent = `This design can't be unfolded: ${e.message}`;
    }
  }
  $k('paper').addEventListener('change', () => draw());
  $k('fit').addEventListener('change', () => draw());
  $k('color').addEventListener('change', () => draw(false));
  $k('numbers').addEventListener('change', () => draw(false));
  draw();
  d.querySelector('[data-act="svg"]').addEventListener('click', () => {
    if (!svgs.length) return;
    svgs.forEach((s, i) => setTimeout(() => downloadBlob(new Blob([s], { type: 'image/svg+xml' }),
      `${fileName(name)}-paper-model${svgs.length > 1 ? `-page-${i + 1}` : ''}.svg`), i * 400));
  });
  d.querySelector('[data-act="print"]').addEventListener('click', () => {
    if (!svgs.length) return;
    const [PW, PH] = PAGES[$k('paper').value];
    printHTML(svgs.map((s) => `<div class="print-sheet">${s}</div>`).join(''),
      `@page { size: ${PW}mm ${PH}mm; margin: 0; } .print-sheet { page-break-after: always; break-after: page; } .print-sheet svg { display: block; width: ${PW}mm; height: ${PH}mm; }`);
  });
  return null;
}
