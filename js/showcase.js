// Showing and sharing designs: coloring pages and blueprints, turntable GIFs,
// and phone previews (the design travels inside a link / QR code).
import * as THREE from 'three';
import qrcode from './vendor/qrcode.js';
import { dialog, downloadBlob, printHTML, esc, fileName } from './crafts.js';

const solidsOf = (objects) => objects.filter((o) => !o.userData.hole);
const boxOf = (objects) => {
  const box = new THREE.Box3();
  for (const o of objects) { o.updateMatrixWorld(); box.expandByObject(o, true); }
  return box;
};
const fmt = (v) => String(Math.round(v * 10) / 10);
const nextFrame = () => new Promise((r) => setTimeout(r, 0));

let kit = null; // one off-screen renderer for all of this
function getKit() {
  if (!kit) {
    const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    kit = { renderer, canvas: document.createElement('canvas') };
  }
  return kit;
}

function readPixels(w, h) {
  const { renderer, canvas } = getKit();
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(renderer.domElement, 0, 0);
  return ctx.getImageData(0, 0, w, h).data;
}

// ================================================================= line drawings
const VIEWS = {
  front: { dir: [0, 0, 1], up: [0, 1, 0], axes: ['x', 'y'] },
  top: { dir: [0, 1, 0], up: [0, 0, -1], axes: ['x', 'z'] },
  side: { dir: [1, 0, 0], up: [0, 1, 0], axes: ['z', 'y'] },
  iso: { dir: [1, 0.85, 1.25], up: [0, 1, 0] },
};

/**
 * Draw shapes as clean line art (outlines and creases, hidden lines removed).
 * The edges are found from depth, surface direction and which object each pixel belongs to.
 * Returns a canvas with the lines on a transparent background.
 */
export function lineArt(objects, view, pxPerMM, { color = '#000', thickness = 2, maxSide = 2400 } = {}) {
  const solids = solidsOf(objects);
  const box = boxOf(solids);
  const center = box.getCenter(new THREE.Vector3());
  const radius = box.getSize(new THREE.Vector3()).length() / 2;
  const v = VIEWS[view];
  const dir = new THREE.Vector3(...v.dir).normalize();
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, radius * 4 + 10);
  cam.up.set(...v.up);
  cam.position.copy(center).addScaledVector(dir, radius * 2 + 5);
  cam.lookAt(center);
  cam.updateMatrixWorld();
  // Fit the camera to the shapes as seen from this direction.
  const corners = [];
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) corners.push(new THREE.Vector3(x, y, z).applyMatrix4(cam.matrixWorldInverse));
  const minX = Math.min(...corners.map((c) => c.x)), maxX = Math.max(...corners.map((c) => c.x));
  const minY = Math.min(...corners.map((c) => c.y)), maxY = Math.max(...corners.map((c) => c.y));
  const pad = (thickness + 2) / pxPerMM;
  Object.assign(cam, { left: minX - pad, right: maxX + pad, top: maxY + pad, bottom: minY - pad });
  let w = Math.round((cam.right - cam.left) * pxPerMM), h = Math.round((cam.top - cam.bottom) * pxPerMM);
  if (Math.max(w, h) > maxSide) { const k = maxSide / Math.max(w, h); w = Math.round(w * k); h = Math.round(h * k); }
  w = Math.max(w, 2); h = Math.max(h, 2);
  cam.updateProjectionMatrix();

  const { renderer } = getKit();
  renderer.setSize(w, h, false);
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace; // read normals and depth as raw numbers
  const scene = new THREE.Scene();
  const meshes = solids.map((o, i) => {
    const m = new THREE.Mesh(o.geometry);
    m.matrixAutoUpdate = false;
    m.matrix.copy(o.matrixWorld);
    m.userData.id = i + 1;
    scene.add(m);
    return m;
  });
  const pass = (makeMat) => {
    const mats = meshes.map((m) => (m.material = makeMat(m)));
    renderer.render(scene, cam);
    const px = readPixels(w, h);
    mats.forEach((mt) => mt.dispose());
    return px;
  };
  const ids = pass((m) => new THREE.MeshBasicMaterial({ color: new THREE.Color().setHex(m.userData.id * 2654435 & 0xffffff), side: THREE.DoubleSide }));
  const normals = pass(() => new THREE.MeshNormalMaterial({ side: THREE.DoubleSide }));
  cam.near = Math.max(0.1, radius * 2 + 5 - radius * 1.2); cam.far = radius * 2 + 5 + radius * 1.2; cam.updateProjectionMatrix();
  const depth = pass(() => new THREE.MeshDepthMaterial({ side: THREE.DoubleSide }));
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  // Edges: a different object, a jump in depth, or a sharp change in surface direction.
  const edge = new Uint8Array(w * h);
  const at = (x, y) => (y * w + x) * 4;
  const differs = (a, b) => {
    if (ids[a + 3] < 128 && ids[b + 3] < 128) return false;
    if (ids[a] !== ids[b] || ids[a + 1] !== ids[b + 1] || ids[a + 2] !== ids[b + 2] || (ids[a + 3] < 128) !== (ids[b + 3] < 128)) return true;
    if (Math.abs(depth[a] - depth[b]) > 6) return true;
    const dot = ((normals[a] - 128) * (normals[b] - 128) + (normals[a + 1] - 128) * (normals[b + 1] - 128) + (normals[a + 2] - 128) * (normals[b + 2] - 128))
      / (Math.hypot(normals[a] - 128, normals[a + 1] - 128, normals[a + 2] - 128) * Math.hypot(normals[b] - 128, normals[b + 1] - 128, normals[b + 2] - 128) || 1);
    return dot < 0.8; // a crease sharper than about 35°
  };
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const a = at(x, y);
      if (differs(a, at(x + 1, y)) || differs(a, at(x, y + 1))) edge[y * w + x] = 1;
    }
  }
  // Thicken the lines into round strokes.
  const out = document.createElement('canvas');
  out.width = w; out.height = h;
  const ctx = out.getContext('2d');
  ctx.fillStyle = color;
  const r = thickness / 2;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!edge[y * w + x]) continue;
    if (r <= 0.75) ctx.fillRect(x, y, 1, 1);
    else { ctx.beginPath(); ctx.arc(x + 0.5, y + 0.5, r, 0, Math.PI * 2); ctx.fill(); }
  }
  // Where the shapes' outline box lands on the canvas (for dimension lines).
  const toPx = (p) => { const q = p.clone().applyMatrix4(cam.matrixWorldInverse); return [((q.x - cam.left) / (cam.right - cam.left)) * w, ((cam.top - q.y) / (cam.top - cam.bottom)) * h]; };
  return { canvas: out, box, toPx, w, h };
}

/** Draw a dimension line with arrows and a label between two points (canvas pixels). */
function dimension(ctx, x1, y1, x2, y2, label, color, offset) {
  const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len * offset, ny = dx / len * offset;
  const ax = x1 + nx, ay = y1 + ny, bx = x2 + nx, by = y2 + ny;
  ctx.save();
  ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 1.5;
  ctx.setLineDash([]);
  ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(ax + nx * 0.15, ay + ny * 0.15); ctx.moveTo(x2, y2); ctx.lineTo(bx + nx * 0.15, by + ny * 0.15); ctx.globalAlpha = 0.6; ctx.stroke(); ctx.globalAlpha = 1;
  ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
  const ux = dx / len, uy = dy / len, s = 9;
  for (const [px, py, d] of [[ax, ay, 1], [bx, by, -1]]) {
    ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px + (ux * d * s) - uy * s * 0.4, py + (uy * d * s) + ux * s * 0.4); ctx.lineTo(px + (ux * d * s) + uy * s * 0.4, py + (uy * d * s) - ux * s * 0.4); ctx.closePath(); ctx.fill();
  }
  ctx.translate((ax + bx) / 2, (ay + by) / 2);
  let ang = Math.atan2(dy, dx);
  if (ang > Math.PI / 2 || ang < -Math.PI / 2) ang += Math.PI;
  ctx.rotate(ang);
  ctx.font = 'bold 20px system-ui, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
  ctx.fillText(label, 0, -5);
  ctx.restore();
}

const PAPER = { letter: [8.5, 11], a4: [8.27, 11.69] }; // inches
const DPI = 150;

/** Build a printable page (canvas) as a coloring page or a blueprint. */
export function drawingPage(objects, { style = 'coloring', paper = 'letter', views = 'all', name = 'My design' } = {}) {
  const blueprint = style === 'blueprint';
  let [pw, ph] = PAPER[paper];
  if (blueprint) [pw, ph] = [ph, pw]; // landscape
  const W = Math.round(pw * DPI), H = Math.round(ph * DPI);
  const page = document.createElement('canvas');
  page.width = W; page.height = H;
  const ctx = page.getContext('2d');
  const ink = blueprint ? '#ffffff' : '#111111';
  const accent = blueprint ? '#cfe3ff' : '#1a483d';
  if (blueprint) {
    ctx.fillStyle = '#1d4f91'; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = 'rgba(255,255,255,.09)'; ctx.lineWidth = 1;
    for (let x = 0; x < W; x += 30) { ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, H); ctx.stroke(); }
    for (let y = 0; y < H; y += 30) { ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(W, y + 0.5); ctx.stroke(); }
    ctx.strokeStyle = ink; ctx.lineWidth = 3; ctx.strokeRect(30, 30, W - 60, H - 60);
  } else {
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
  }
  const solids = solidsOf(objects);
  const box = boxOf(solids);
  const size = box.getSize(new THREE.Vector3());
  const m = 60; // margin (px)
  const lineW = blueprint ? 2 : Math.max(3, Math.round(W / 300));

  if (!blueprint) {
    ctx.fillStyle = ink;
    ctx.font = 'bold 44px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(name || 'Color me!', W / 2, m + 30);
    ctx.font = '22px system-ui, sans-serif';
    ctx.fillStyle = '#555';
    ctx.fillText('Color me in!', W / 2, m + 64);
  }
  const top = blueprint ? m : m + 100;
  const bottom = blueprint ? H - m - 150 : H - m - 70;
  const left = m, right = W - m;
  const areaW = right - left, areaH = bottom - top;
  const place = (art, x, y) => ctx.drawImage(art.canvas, Math.round(x), Math.round(y));

  if (views === 'iso') {
    // One big 3D view.
    const probe = lineArt(solids, 'iso', 1, { thickness: 0 });
    const k = Math.min(areaW / probe.w, areaH / probe.h);
    const art = lineArt(solids, 'iso', k, { color: ink, thickness: lineW });
    place(art, left + (areaW - art.w) / 2, top + (areaH - art.h) / 2);
  } else {
    // Three views laid out like a technical drawing (top above front, side to the right), plus a 3D view.
    const gap = 90;
    const k = Math.min((areaW * 0.72 - gap) / (size.x + size.z), (areaH - gap) / (size.z + size.y));
    const frontArt = lineArt(solids, 'front', k, { color: ink, thickness: lineW });
    const topArt = lineArt(solids, 'top', k, { color: ink, thickness: lineW });
    const sideArt = lineArt(solids, 'side', k, { color: ink, thickness: lineW });
    const fx = left + 40, fy = top + topArt.h + gap * 0.6;
    place(topArt, fx, top);
    place(frontArt, fx, fy);
    place(sideArt, fx + frontArt.w + gap * 0.6, fy);
    const isoSpace = [fx + frontArt.w + gap * 0.6, top, right - (fx + frontArt.w + gap * 0.6), fy - top - 20];
    const probe = lineArt(solids, 'iso', 1, { thickness: 0 });
    const ki = Math.min(isoSpace[2] / probe.w, isoSpace[3] / probe.h) * 0.9;
    if (ki > 0.05) {
      const iso = lineArt(solids, 'iso', ki, { color: ink, thickness: Math.max(1.5, lineW * 0.8) });
      place(iso, isoSpace[0] + (isoSpace[2] - iso.w) / 2, isoSpace[1] + (isoSpace[3] - iso.h) / 2);
    }
    ctx.font = 'bold 18px system-ui, sans-serif';
    ctx.fillStyle = accent;
    ctx.textAlign = 'left';
    ctx.fillText('TOP', fx, top - 8 > 40 ? top - 8 : top + 14);
    const below = blueprint ? 62 : 26; // leave room for the dimension lines
    ctx.fillText('FRONT', fx, fy + frontArt.h + below);
    ctx.fillText('SIDE', fx + frontArt.w + gap * 0.6, fy + sideArt.h + below);
    if (blueprint) {
      const P = (art, ox, oy, p) => { const [x, y] = art.toPx(p); return [ox + x, oy + y]; };
      const b = box;
      // Front: width along the bottom, height on the left.
      dimension(ctx, ...P(frontArt, fx, fy, new THREE.Vector3(b.min.x, b.min.y, b.max.z)), ...P(frontArt, fx, fy, new THREE.Vector3(b.max.x, b.min.y, b.max.z)), `${fmt(size.x)} mm`, ink, 30);
      dimension(ctx, ...P(frontArt, fx, fy, new THREE.Vector3(b.min.x, b.max.y, b.max.z)), ...P(frontArt, fx, fy, new THREE.Vector3(b.min.x, b.min.y, b.max.z)), `${fmt(size.y)} mm`, ink, 30);
      // Top: depth on the left.
      dimension(ctx, ...P(topArt, fx, top, new THREE.Vector3(b.min.x, b.max.y, b.min.z)), ...P(topArt, fx, top, new THREE.Vector3(b.min.x, b.max.y, b.max.z)), `${fmt(size.z)} mm`, ink, 30);
      // Side: depth along the bottom.
      const sx = fx + frontArt.w + gap * 0.6;
      dimension(ctx, ...P(sideArt, sx, fy, new THREE.Vector3(b.max.x, b.min.y, b.max.z)), ...P(sideArt, sx, fy, new THREE.Vector3(b.max.x, b.min.y, b.min.z)), `${fmt(size.z)} mm`, ink, 30);
    }
  }

  // Footer / title block.
  if (blueprint) {
    const tw = 560, th = 120, tx = W - 30 - tw, ty = H - 30 - th;
    ctx.strokeStyle = ink; ctx.lineWidth = 2;
    ctx.strokeRect(tx, ty, tw, th);
    ctx.beginPath(); ctx.moveTo(tx, ty + 50); ctx.lineTo(tx + tw, ty + 50); ctx.moveTo(tx + 280, ty + 50); ctx.lineTo(tx + 280, ty + th); ctx.stroke();
    ctx.fillStyle = ink; ctx.textAlign = 'left';
    ctx.font = 'bold 26px system-ui, sans-serif'; ctx.fillText(name.toUpperCase().slice(0, 32), tx + 14, ty + 35);
    ctx.font = '17px system-ui, sans-serif';
    ctx.fillText(`Size: ${fmt(size.x)} × ${fmt(size.z)} × ${fmt(size.y)} mm`, tx + 14, ty + 78);
    ctx.fillText('Units: millimetres', tx + 14, ty + 104);
    ctx.fillText(`Date: ${new Date().toLocaleDateString()}`, tx + 294, ty + 78);
    ctx.fillText('Blockwork · Lake Forest Library', tx + 294, ty + 104);
  } else {
    ctx.fillStyle = '#333'; ctx.textAlign = 'left';
    ctx.font = '24px system-ui, sans-serif';
    ctx.fillText('Name: ____________________________', m, H - m);
    ctx.textAlign = 'right'; ctx.font = '16px system-ui, sans-serif'; ctx.fillStyle = '#777';
    ctx.fillText('Made with Blockwork · Lake Forest Library', W - m, H - m);
  }
  return page;
}

export function openDrawing(objects, name, style = 'coloring') {
  if (!solidsOf(objects).length) return 'Add some solid shapes first.';
  const d = dialog('drawing', `
    <div class="craft-head"><h2>${style === 'blueprint' ? 'Blueprint' : 'Coloring page'}</h2><span class="muted">Line drawings of your design to print.</span></div>
    <div class="craft-body">
      <div class="craft-controls">
        <label>Style <select data-k="style"><option value="coloring">Coloring page</option><option value="blueprint">Blueprint (with sizes)</option></select></label>
        <label>Views <select data-k="views"><option value="iso">One big 3D view</option><option value="all">Front, top, side and 3D</option></select></label>
        <label>Paper <select data-k="paper"><option value="letter">US Letter</option><option value="a4">A4</option></select></label>
        <p class="muted small">Coloring pages are portrait, blueprints landscape. The drawing uses the selected shapes, or the whole design.</p>
      </div>
      <div class="craft-preview"><img alt="Preview of the page"></div>
    </div>
    <div class="craft-foot">
      <span class="muted" data-out="summary"></span>
      <button data-close>Close</button>
      <button data-act="png">Download picture</button>
      <button data-act="print" class="primary">Print / Save as PDF</button>
    </div>`);
  const $k = (k) => d.querySelector(`[data-k="${k}"]`);
  $k('style').value = style;
  $k('views').value = style === 'blueprint' ? 'all' : 'iso';
  let page = null;
  const draw = async () => {
    d.querySelector('[data-out="summary"]').textContent = 'Drawing…';
    await nextFrame();
    page = drawingPage(objects, { style: $k('style').value, paper: $k('paper').value, views: $k('views').value, name });
    d.querySelector('.craft-head h2').textContent = $k('style').value === 'blueprint' ? 'Blueprint' : 'Coloring page';
    d.querySelector('.craft-preview img').src = page.toDataURL('image/png');
    d.querySelector('[data-out="summary"]').textContent = `${$k('paper').value === 'a4' ? 'A4' : 'US Letter'}, ${$k('style').value === 'blueprint' ? 'landscape' : 'portrait'}`;
  };
  $k('style').addEventListener('change', () => { $k('views').value = $k('style').value === 'blueprint' ? 'all' : 'iso'; draw(); });
  $k('views').addEventListener('change', draw);
  $k('paper').addEventListener('change', draw);
  draw();
  d.querySelector('[data-act="png"]').addEventListener('click', () => page?.toBlob((b) => downloadBlob(b, `${fileName(name)}-${$k('style').value}.png`)));
  d.querySelector('[data-act="print"]').addEventListener('click', () => {
    if (!page) return;
    const blueprint = $k('style').value === 'blueprint';
    const [pw, ph] = PAPER[$k('paper').value];
    const size = blueprint ? `${ph}in ${pw}in` : `${pw}in ${ph}in`;
    printHTML(`<img class="print-full" src="${page.toDataURL('image/png')}">`,
      `@page { size: ${size}; margin: 0; } .print-full { width: 100vw; height: 100vh; object-fit: contain; display: block; }`);
  });
  return null;
}

// ================================================================= turntable GIF
/** Median-cut palette (up to 256 colours) from sampled [r,g,b] pixels. */
function medianCut(samples, n = 256) {
  let boxes = [samples];
  while (boxes.length < n) {
    let bi = -1, best = -1, axis = 0;
    boxes.forEach((b, i) => {
      if (b.length < 2) return;
      for (let c = 0; c < 3; c++) {
        let lo = 255, hi = 0;
        for (const p of b) { if (p[c] < lo) lo = p[c]; if (p[c] > hi) hi = p[c]; }
        const score = (hi - lo) * Math.sqrt(b.length);
        if (score > best) { best = score; bi = i; axis = c; }
      }
    });
    if (bi < 0 || best <= 0) break;
    const b = boxes[bi].sort((p, q) => p[axis] - q[axis]);
    const mid = b.length >> 1;
    boxes.splice(bi, 1, b.slice(0, mid), b.slice(mid));
  }
  return boxes.map((b) => [0, 1, 2].map((c) => Math.round(b.reduce((t, p) => t + p[c], 0) / b.length)));
}

/** GIF89a encoder (LZW), looping forever. frames: arrays of palette indices. */
function encodeGIF(w, h, palette, frames, delayCs) {
  const out = [];
  const byte = (b) => out.push(b & 255);
  const word = (v) => { byte(v); byte(v >> 8); };
  const str = (s) => { for (const ch of s) byte(ch.charCodeAt(0)); };
  str('GIF89a'); word(w); word(h); byte(0xf7); byte(0); byte(0);
  for (let i = 0; i < 256; i++) { const c = palette[i] ?? [0, 0, 0]; byte(c[0]); byte(c[1]); byte(c[2]); }
  byte(0x21); byte(0xff); byte(11); str('NETSCAPE2.0'); byte(3); byte(1); word(0); byte(0); // loop forever
  for (const idx of frames) {
    byte(0x21); byte(0xf9); byte(4); byte(0x04); word(delayCs); byte(0); byte(0); // frame delay
    byte(0x2c); word(0); word(0); word(w); word(h); byte(0);
    const minCode = 8;
    byte(minCode);
    const data = lzw(idx, minCode);
    for (let i = 0; i < data.length; i += 255) {
      const n = Math.min(255, data.length - i);
      byte(n);
      for (let j = 0; j < n; j++) out.push(data[i + j]);
    }
    byte(0);
  }
  byte(0x3b);
  return new Uint8Array(out);
}

function lzw(indices, minCode) {
  const clear = 1 << minCode, eoi = clear + 1;
  let codeSize = minCode + 1, next = eoi + 1;
  let table = new Map();
  const out = [];
  let cur = 0, bits = 0;
  const emit = (code) => {
    cur |= code << bits; bits += codeSize;
    while (bits >= 8) { out.push(cur & 255); cur >>>= 8; bits -= 8; }
  };
  emit(clear);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = prefix * 256 + k;
    const code = table.get(key);
    if (code !== undefined) { prefix = code; continue; }
    emit(prefix);
    if (next === 4096) {
      emit(clear);
      next = eoi + 1; codeSize = minCode + 1; table = new Map();
    } else {
      if (next >= (1 << codeSize)) codeSize++;
      table.set(key, next++);
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoi);
  if (bits > 0) out.push(cur & 255);
  return out;
}

const BACKGROUNDS = { light: '#f3f5f4', white: '#ffffff', green: '#1a483d', dark: '#1f2a27' };

/** Render a design spinning round once and return the GIF bytes. */
export async function makeTurntableGIF(objects, { size = 480, frames = 36, background = 'light', workplane = true, seconds = 3, onProgress = () => {} } = {}) {
  const solids = solidsOf(objects);
  const box = boxOf(solids);
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 5);
  const { renderer } = getKit();
  renderer.setSize(size, size, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const bg = BACKGROUNDS[background] ?? BACKGROUNDS.light;
  renderer.setClearColor(bg, 1);
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a97a6, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(center.x + radius * 1.5, center.y + radius * 3, center.z + radius);
  sun.target.position.copy(center);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -radius * 2, right: radius * 2, top: radius * 2, bottom: -radius * 2, near: 1, far: radius * 8 });
  scene.add(sun, sun.target);
  for (const o of solids) {
    const m = new THREE.Mesh(o.geometry, o.material);
    m.matrixAutoUpdate = false;
    m.matrix.copy(o.matrixWorld);
    m.castShadow = true; m.receiveShadow = true;
    scene.add(m);
  }
  if (workplane) {
    const side = Math.ceil((radius * 3) / 10) * 10;
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(side, side).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0xe1ebe7, roughness: 1, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
    plane.position.set(center.x, box.min.y, center.z);
    plane.receiveShadow = true;
    const grid = new THREE.GridHelper(side, side / 10, 0x9fb8ae, 0xbfd2ca);
    grid.position.set(center.x, box.min.y + 0.02, center.z);
    scene.add(plane, grid);
  }
  const cam = new THREE.PerspectiveCamera(35, 1, 0.5, radius * 20);
  const dist = (radius / Math.sin(THREE.MathUtils.degToRad(17.5))) * 1.02;
  const elevation = THREE.MathUtils.degToRad(24);
  const shots = [];
  for (let f = 0; f < frames; f++) {
    const a = (f / frames) * Math.PI * 2 + Math.PI / 4;
    cam.position.set(center.x + Math.cos(a) * Math.cos(elevation) * dist, center.y + Math.sin(elevation) * dist, center.z + Math.sin(a) * Math.cos(elevation) * dist);
    cam.lookAt(center);
    renderer.render(scene, cam);
    shots.push(readPixels(size, size).slice());
    onProgress((f + 1) / frames * 0.6);
    if (f % 4 === 3) await nextFrame();
  }
  renderer.shadowMap.enabled = false;
  scene.traverse((o) => { if (o.isMesh && !solids.some((s) => s.geometry === o.geometry)) { o.geometry.dispose(); o.material.dispose(); } });

  // One shared palette for all frames, from a sample of their pixels.
  const samples = [];
  for (const px of shots) for (let i = 0; i < px.length; i += 4 * 23) samples.push([px[i], px[i + 1], px[i + 2]]);
  const palette = medianCut(samples, 256);
  const cache = new Int16Array(32768).fill(-1);
  const nearest = (r, g, b) => {
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    if (cache[key] >= 0) return cache[key];
    let best = 0, bd = Infinity;
    for (let i = 0; i < palette.length; i++) {
      const c = palette[i], d = (r - c[0]) ** 2 * 3 + (g - c[1]) ** 2 * 4 + (b - c[2]) ** 2 * 2;
      if (d < bd) { bd = d; best = i; }
    }
    cache[key] = best;
    return best;
  };
  const indexed = [];
  for (let f = 0; f < shots.length; f++) {
    const px = shots[f];
    const idx = new Uint8Array(size * size);
    for (let i = 0; i < idx.length; i++) idx[i] = nearest(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]);
    indexed.push(idx);
    onProgress(0.6 + ((f + 1) / shots.length) * 0.3);
    if (f % 6 === 5) await nextFrame();
  }
  const delay = Math.max(2, Math.round((seconds * 100) / frames));
  const gif = encodeGIF(size, size, palette, indexed, delay);
  onProgress(1);
  return gif;
}

export function openTurntable(objects, name) {
  if (!solidsOf(objects).length) return 'Add some solid shapes first.';
  const d = dialog('turntable', `
    <div class="craft-head"><h2>Turntable GIF</h2><span class="muted">A short looping animation of your design spinning round, to share or show on a screen.</span></div>
    <div class="craft-body">
      <div class="craft-controls">
        <label>Size <select data-k="size"><option value="320">Small (320 px)</option><option value="480" selected>Medium (480 px)</option><option value="640">Large (640 px)</option></select></label>
        <label>Speed <select data-k="speed"><option value="5">Slow (5 s per turn)</option><option value="3" selected>Normal (3 s)</option><option value="2">Fast (2 s)</option></select></label>
        <label>Smoothness <select data-k="frames"><option value="24">Lighter file (24 frames)</option><option value="36" selected>Normal (36 frames)</option><option value="60">Smoothest (60 frames)</option></select></label>
        <label>Background <select data-k="bg"><option value="light">Light</option><option value="white">White</option><option value="green">Library green</option><option value="dark">Dark</option></select></label>
        <label class="check"><input data-k="plane" type="checkbox" checked> Show the workplane</label>
        <button data-act="make" class="primary">Make the GIF</button>
        <progress max="1" value="0" hidden></progress>
      </div>
      <div class="craft-preview center"><p class="muted">Choose your settings and press <b>Make the GIF</b>.</p></div>
    </div>
    <div class="craft-foot">
      <span class="muted" data-out="summary"></span>
      <button data-close>Close</button>
      <button data-act="download" class="primary" disabled>Download GIF</button>
    </div>`);
  const $k = (k) => d.querySelector(`[data-k="${k}"]`);
  let blob = null;
  const bar = d.querySelector('progress');
  d.querySelector('[data-act="make"]').addEventListener('click', async (e) => {
    e.target.disabled = true;
    bar.hidden = false; bar.value = 0;
    d.querySelector('[data-out="summary"]').textContent = 'Making the animation…';
    try {
      const bytes = await makeTurntableGIF(objects, {
        size: +$k('size').value, frames: +$k('frames').value, seconds: +$k('speed').value,
        background: $k('bg').value, workplane: $k('plane').checked, onProgress: (v) => { bar.value = v; },
      });
      blob = new Blob([bytes], { type: 'image/gif' });
      const url = URL.createObjectURL(blob);
      d.querySelector('.craft-preview').innerHTML = `<img alt="Turntable animation" src="${url}">`;
      d.querySelector('[data-out="summary"]').textContent = `${$k('size').value} × ${$k('size').value} px · ${(blob.size / 1024 / 1024).toFixed(1)} MB · loops forever`;
      d.querySelector('[data-act="download"]').disabled = false;
    } catch (err) {
      console.error(err);
      d.querySelector('[data-out="summary"]').textContent = `Sorry, the GIF could not be made: ${err.message}`;
    } finally {
      e.target.disabled = false;
      bar.hidden = true;
    }
  });
  d.querySelector('[data-act="download"]').addEventListener('click', () => blob && downloadBlob(blob, `${fileName(name)}-turntable.gif`));
  return null;
}

// ================================================================= phone preview (design inside a link)
const b64url = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function squeeze(bytes, mode) {
  const stream = new Blob([bytes]).stream().pipeThrough(mode === 'in' ? new CompressionStream('deflate-raw') : new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const r = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;

/** A compact version of a saved design for a link (imported files and photos can't come along). */
function compactDesign(state, defaults) {
  let skipped = 0;
  const usesAsset = (o) => JSON.stringify(o).includes('"asset"');
  const trimParams = (type, params) => {
    if (!params) return undefined;
    const def = defaults(type);
    const out = {};
    for (const [k, v] of Object.entries(params)) if (JSON.stringify(def[k]) !== JSON.stringify(v)) out[k] = v;
    return Object.keys(out).length ? out : undefined;
  };
  const child = (c) => ({ t: c.type, c: c.color, h: c.hole ? 1 : undefined, p: trimParams(c.type, c.params), z: c.size, k: c.children?.map(child), m: c.matrix.map((v) => r(v, 5)) });
  const objects = [];
  for (const o of state.objects) {
    if (usesAsset(o)) { skipped++; continue; }
    const pos = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    new THREE.Matrix4().fromArray(o.matrix).decompose(pos, q, s);
    const ident = Math.abs(q.w) > 0.99999;
    objects.push({
      t: o.type, c: o.color, h: o.hole ? 1 : undefined, p: trimParams(o.type, o.params), z: o.size, k: o.children?.map(child),
      x: [r(pos.x), r(pos.y), r(pos.z)], q: ident ? undefined : [r(q.x, 4), r(q.y, 4), r(q.z, 4), r(q.w, 4)], s: [r(s.x), r(s.y), r(s.z)],
    });
  }
  return { compact: { v: 1, n: state.name, o: objects }, skipped };
}

function expandDesign(compact) {
  const child = (c) => ({ type: c.t, color: c.c, hole: !!c.h, params: c.p, size: c.z, children: c.k?.map(child), matrix: c.m });
  return {
    name: compact.n,
    objects: compact.o.map((o) => ({
      type: o.t, color: o.c, hole: !!o.h, params: o.p, size: o.z, children: o.k?.map(child),
      matrix: new THREE.Matrix4().compose(new THREE.Vector3(...o.x), o.q ? new THREE.Quaternion(...o.q) : new THREE.Quaternion(), new THREE.Vector3(...o.s)).toArray(),
    })),
  };
}

export async function designToLink(state, defaults) {
  const { compact, skipped } = compactDesign(state, defaults);
  const bytes = await squeeze(new TextEncoder().encode(JSON.stringify(compact)), 'in');
  const base = `${location.origin}${location.pathname}`;
  return { url: `${base}#view=${b64url(bytes)}`, skipped, count: compact.o.length };
}

export async function linkToDesign(code) {
  const json = new TextDecoder().decode(await squeeze(unb64url(code), 'out'));
  return expandDesign(JSON.parse(json));
}

function qrCanvas(text, px = 6) {
  qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];
  const code = qrcode(0, 'L');
  code.addData(text);
  code.make();
  const n = code.getModuleCount(), quiet = 4;
  const c = document.createElement('canvas');
  c.width = c.height = (n + quiet * 2) * px;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = '#000';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (code.isDark(y, x)) ctx.fillRect((x + quiet) * px, (y + quiet) * px, px, px);
  return { canvas: c, modules: n };
}

const QR_LIMIT = 2900; // the most a QR code can hold (and still be scanned from a screen)

export async function openPhonePreview(state, defaults, name) {
  const { url, skipped, count } = await designToLink(state, defaults);
  if (!count) return skipped ? 'Imported models, photos, cookie cutters and stamps can\'t go into a phone preview. Add some other shapes.' : 'Add some shapes first.';
  const local = location.protocol === 'file:' || /^(localhost|127\.|192\.168\.|10\.)/.test(location.hostname);
  const fits = url.length <= QR_LIMIT;
  let qr = null;
  if (fits) { try { qr = qrCanvas(url, 5); } catch { qr = null; } }
  const d = dialog('phone', `
    <div class="craft-head"><h2>Phone preview</h2><span class="muted">Scan with a phone camera to spin the design in 3D. Nothing is uploaded: the design travels inside the link.</span></div>
    <div class="craft-body">
      <div class="craft-controls">
        ${local ? '<p class="craft-error">This copy of Blockwork is running on this computer only. Phones can open the link once the app is on GitHub Pages (or another web address).</p>' : ''}
        ${skipped ? `<p class="note-box">${skipped} imported model${skipped > 1 ? 's' : ''}, photo${skipped > 1 ? 's' : ''}, cutter or stamp${skipped > 1 ? 's were' : ' was'} left out: they're too big to fit in a link.</p>` : ''}
        ${!qr ? `<p class="craft-error">This design is too detailed for a QR code (${url.length.toLocaleString()} characters; about ${QR_LIMIT.toLocaleString()} fit). You can still copy the link and email it, or make the design simpler.</p>` : ''}
        <p class="muted small">Families can open the link at home, spin the design, and tap <b>Edit a copy</b> to keep building.</p>
        <button data-act="copy">Copy link</button>
        <button data-act="png" ${qr ? '' : 'disabled'}>Download QR code</button>
        <button data-act="print" ${qr ? '' : 'disabled'}>Print a QR card</button>
      </div>
      <div class="craft-preview center">${qr ? '' : '<p class="muted">No QR code</p>'}</div>
    </div>
    <div class="craft-foot">
      <span class="muted" data-out="summary">${count} shape${count === 1 ? '' : 's'} · link ${url.length.toLocaleString()} characters</span>
      <button data-close class="primary">Done</button>
    </div>`);
  if (qr) {
    qr.canvas.className = 'qr';
    d.querySelector('.craft-preview').appendChild(qr.canvas);
  }
  d.querySelector('[data-act="copy"]').addEventListener('click', async (e) => {
    try { await navigator.clipboard.writeText(url); e.target.textContent = 'Copied!'; } catch { prompt('Copy this link:', url); }
  });
  d.querySelector('[data-act="png"]').addEventListener('click', () => qr?.canvas.toBlob((b) => downloadBlob(b, `${fileName(name)}-phone-preview-qr.png`)));
  d.querySelector('[data-act="print"]').addEventListener('click', () => {
    if (!qr) return;
    printHTML(`<div class="qr-card"><h1>${esc(name)}</h1><p>Scan to see it in 3D on your phone</p><img src="${qr.canvas.toDataURL()}" alt="QR code"><p class="small">Made with Blockwork · Lake Forest Library</p></div>`,
      '@page { margin: 15mm; } .qr-card { font-family: system-ui, sans-serif; text-align: center; border: 2px dashed #999; padding: 12mm; width: 90mm; margin: 0 auto; } .qr-card img { width: 70mm; image-rendering: pixelated; } .qr-card h1 { font-size: 18pt; margin: 0 0 2mm; } .qr-card .small { font-size: 9pt; color: #666; }');
  });
  return null;
}
