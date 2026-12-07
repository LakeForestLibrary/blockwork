// Scribble: draw in 2D, then the drawing is traced into outlines that are
// extruded into a 3D shape. The strokes are kept so the drawing can be edited later.

export const CANVAS = 400;          // drawing area in pixels
export const MM_PER_PX = 0.25;      // so the drawing area is 100 x 100 mm

// ---------------------------------------------------------------- tracing

/** Trace the filled pixels of an alpha mask into closed outlines (pixel-corner coordinates). */
export function traceMask(mask, w, h) {
  const filled = (x, y) => x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x];
  // Directed boundary edges, clockwise around filled pixels on screen (y down).
  const out = new Map(); // vertex key -> list of edges leaving it
  const key = (x, y) => y * (w + 1) + x;
  const add = (x0, y0, x1, y1) => {
    const e = { x0, y0, x1, y1, used: false };
    const k = key(x0, y0);
    (out.get(k) ?? out.set(k, []).get(k)).push(e);
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      if (!filled(x, y - 1)) add(x, y, x + 1, y);
      if (!filled(x + 1, y)) add(x + 1, y, x + 1, y + 1);
      if (!filled(x, y + 1)) add(x + 1, y + 1, x, y + 1);
      if (!filled(x - 1, y)) add(x, y + 1, x, y);
    }
  }
  const loops = [];
  for (const list of out.values()) {
    for (const start of list) {
      if (start.used) continue;
      const pts = [];
      let e = start;
      while (e && !e.used) {
        e.used = true;
        pts.push(e.x0, e.y0);
        const dx = e.x1 - e.x0;
        const dy = e.y1 - e.y0;
        const next = (out.get(key(e.x1, e.y1)) ?? []).filter((n) => !n.used);
        // At a corner where two pixels touch diagonally, turn right so the pixels stay separate.
        e = next.find((n) => n.x1 - n.x0 === -dy && n.y1 - n.y0 === dx) ?? next[0];
      }
      if (pts.length >= 8) loops.push(pts);
    }
  }
  return loops;
}

function simplifyOpen(pts, tol) {
  // Ramer–Douglas–Peucker on a flat [x, y, ...] polyline.
  const n = pts.length / 2;
  if (n < 3) return pts.slice();
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const ax = pts[a * 2], ay = pts[a * 2 + 1], bx = pts[b * 2], by = pts[b * 2 + 1];
    const len = Math.hypot(bx - ax, by - ay) || 1;
    let worst = -1, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((bx - ax) * (ay - pts[i * 2 + 1]) - (ax - pts[i * 2]) * (by - ay)) / len;
      if (d > worst) { worst = d; idx = i; }
    }
    if (worst > tol) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  const res = [];
  for (let i = 0; i < n; i++) if (keep[i]) res.push(pts[i * 2], pts[i * 2 + 1]);
  return res;
}

function simplifyLoop(pts, tol) {
  // Split the loop at the point farthest from the first one and simplify both halves.
  const n = pts.length / 2;
  let far = 0, best = -1;
  for (let i = 1; i < n; i++) {
    const d = Math.hypot(pts[i * 2] - pts[0], pts[i * 2 + 1] - pts[1]);
    if (d > best) { best = d; far = i; }
  }
  const a = simplifyOpen(pts.slice(0, far * 2 + 2), tol);
  const b = simplifyOpen([...pts.slice(far * 2), pts[0], pts[1]], tol);
  return [...a.slice(0, -2), ...b.slice(0, -2)];
}

function chaikin(pts) {
  const n = pts.length / 2;
  const res = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const x0 = pts[i * 2], y0 = pts[i * 2 + 1], x1 = pts[j * 2], y1 = pts[j * 2 + 1];
    // Cut at most 2 px off each corner: smooths pixel steps but keeps real corners crisp.
    const t = Math.min(0.25, 2 / (Math.hypot(x1 - x0, y1 - y0) || 1));
    res.push(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, x1 + (x0 - x1) * t, y1 + (y0 - y1) * t);
  }
  return res;
}

const area = (p) => {
  let s = 0;
  for (let i = 0, n = p.length / 2; i < n; i++) {
    const j = (i + 1) % n;
    s += p[i * 2] * p[j * 2 + 1] - p[j * 2] * p[i * 2 + 1];
  }
  return s / 2;
};

function inside(x, y, p) {
  let c = false;
  for (let i = 0, n = p.length / 2, j = n - 1; i < n; j = i++) {
    const xi = p[i * 2], yi = p[i * 2 + 1], xj = p[j * 2], yj = p[j * 2 + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/** Turn a mask into [{outer, holes}] outlines ready to extrude. */
export function maskToShapes(mask, w, h, { tolerance = 0.9, smooth = true } = {}) {
  const loops = traceMask(mask, w, h)
    .map((l) => simplifyLoop(l, tolerance))
    .filter((l) => l.length >= 6)
    .map((l) => (smooth ? chaikin(l) : l))
    .map((l) => l.map((v) => Math.round(v * 10) / 10))
    .filter((l) => Math.abs(area(l)) > 2);
  // Clockwise on screen (positive area with y down) = outer edge; the rest are holes.
  const outers = loops.filter((l) => area(l) > 0).map((outer) => ({ outer, holes: [], a: area(outer) }));
  for (const hole of loops.filter((l) => area(l) < 0)) {
    const owner = outers
      .filter((o) => inside(hole[0], hole[1], o.outer))
      .sort((p, q) => p.a - q.a)[0];
    if (owner) owner.holes.push(hole);
  }
  return outers.map(({ outer, holes }) => ({ outer, holes }));
}

// ---------------------------------------------------------------- drawing dialog

const html = `
<dialog class="scribble" id="scribble-dialog">
  <div class="scribble-head">
    <h2>Scribble</h2>
    <span class="muted">Draw a shape. It becomes a 3D shape you can resize. The grid squares are 10 mm.</span>
  </div>
  <div class="scribble-tools">
    <div class="segmented">
      <button data-tool="pen" title="Draw lines">✏️ Pen</button>
      <button data-tool="fill" title="Draw an outline that gets filled in">⬟ Fill shape</button>
      <button data-tool="erase" title="Erase">⌫ Eraser</button>
    </div>
    <label class="muted">Size <input type="range" id="scribble-size" min="2" max="60" value="12"></label>
    <span id="scribble-size-label" class="muted">3 mm</span>
    <span class="spacer"></span>
    <button data-sc="undo" title="Undo last stroke">↶ Undo</button>
    <button data-sc="clear">Clear</button>
  </div>
  <canvas id="scribble-canvas" width="${CANVAS}" height="${CANVAS}"></canvas>
  <div class="scribble-foot">
    <button data-sc="cancel">Cancel</button>
    <button data-sc="done" class="primary">Done</button>
  </div>
</dialog>`;

let dialog, canvas, ctx, strokes, tool = 'pen', resolveFn, current = null;

function redraw() {
  ctx.clearRect(0, 0, CANVAS, CANVAS);
  for (const s of strokes) drawStroke(s);
  if (current) drawStroke(current, true);
}

function drawStroke(s, live = false) {
  const p = s.pts;
  if (!p.length) return;
  ctx.save();
  ctx.globalCompositeOperation = s.mode === 'erase' ? 'destination-out' : 'source-over';
  ctx.fillStyle = ctx.strokeStyle = '#8e24aa';
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(p[0], p[1]);
  for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
  if (s.mode === 'fill') {
    if (live) { ctx.lineWidth = 2; ctx.setLineDash([6, 4]); ctx.stroke(); } else { ctx.closePath(); ctx.fill(); }
  } else {
    if (p.length === 2) ctx.lineTo(p[0] + 0.01, p[1]);
    ctx.lineWidth = s.size;
    if (s.mode === 'erase' && live) { ctx.globalCompositeOperation = 'destination-out'; }
    ctx.stroke();
  }
  ctx.restore();
}

function canvasPoint(e) {
  const r = canvas.getBoundingClientRect();
  return [Math.round(((e.clientX - r.left) / r.width) * CANVAS), Math.round(((e.clientY - r.top) / r.height) * CANVAS)];
}

function setTool(t) {
  tool = t;
  for (const b of dialog.querySelectorAll('[data-tool]')) b.classList.toggle('active', b.dataset.tool === t);
}

function setup() {
  document.body.insertAdjacentHTML('beforeend', html);
  dialog = document.getElementById('scribble-dialog');
  canvas = document.getElementById('scribble-canvas');
  ctx = canvas.getContext('2d', { willReadFrequently: true });
  const size = document.getElementById('scribble-size');
  const sizeLabel = document.getElementById('scribble-size-label');
  const showSize = () => { sizeLabel.textContent = `${fmtMM(size.value * MM_PER_PX)} mm`; };
  size.addEventListener('input', showSize);
  showSize();

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    current = { mode: tool, size: +size.value, pts: canvasPoint(e) };
    redraw();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!current) return;
    const [x, y] = canvasPoint(e);
    const n = current.pts.length;
    if (Math.hypot(x - current.pts[n - 2], y - current.pts[n - 1]) < 2) return;
    current.pts.push(x, y);
    redraw();
  });
  const end = () => {
    if (!current) return;
    if (current.mode !== 'fill' || current.pts.length >= 6) strokes.push(current);
    current = null;
    redraw();
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);

  dialog.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tool]');
    if (t) setTool(t.dataset.tool);
    const a = e.target.closest('[data-sc]')?.dataset.sc;
    if (a === 'undo') { strokes.pop(); redraw(); }
    if (a === 'clear') { strokes = []; redraw(); }
    if (a === 'cancel') dialog.close();
    if (a === 'done') finish();
  });
  dialog.addEventListener('close', () => { if (resolveFn) { resolveFn(null); resolveFn = null; } });
}

const fmtMM = (v) => String(Math.round(v * 10) / 10);

function finish() {
  const data = ctx.getImageData(0, 0, CANVAS, CANVAS).data;
  const mask = new Uint8Array(CANVAS * CANVAS);
  let any = false;
  for (let i = 0; i < mask.length; i++) if (data[i * 4 + 3] > 110) { mask[i] = 1; any = true; }
  const shapes = any ? maskToShapes(mask, CANVAS, CANVAS) : [];
  const res = resolveFn;
  resolveFn = null;
  dialog.close();
  res?.(shapes.length ? { strokes: strokes.map((s) => ({ ...s, pts: [...s.pts] })), shapes } : null);
}

/**
 * Open the drawing dialog. Resolves with { strokes, shapes } or null if cancelled/empty.
 * @param {object} [params] an existing scribble's params, to edit it
 */
export function openScribble(params) {
  if (!dialog) setup();
  strokes = structuredClone(params?.strokes ?? []);
  current = null;
  setTool('pen');
  redraw();
  dialog.showModal();
  return new Promise((resolve) => { resolveFn = resolve; });
}
