// Making things from a design: outlines for cookie cutters and stamps, plus shared dialog helpers.
import * as THREE from 'three';
import { addAsset, packMask } from './assets.js';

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

// ================================================================= cookie cutters and stamps
/** Capture the outline of some shapes as seen from above (for a cookie cutter or a stamp). */
export function outlineFromObjects(objects, name = 'design', mm = 0.25) {
  const view = renderTopView(objects, mm, { maxSide: 800 });
  if (!view) return null;
  const mask = new Uint8Array(view.w * view.h);
  let any = false;
  for (let i = 0; i < mask.length; i++) if (view.rgba[i * 4 + 3] > 127) { mask[i] = 1; any = true; }
  if (!any) return null;
  const asset = addAsset({ kind: 'mask', name, w: view.w, h: view.h, mmPerPx: view.mm, data: packMask(mask) });
  return { params: { asset }, box: view.box };
}

// ================================================================= dialogs (shared)
export function dialog(className, html) {
  const d = document.createElement('dialog');
  d.className = `craft ${className}`;
  d.innerHTML = html;
  document.body.appendChild(d);
  d.addEventListener('close', () => d.remove());
  d.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) d.close(); });
  d.showModal();
  return d;
}

export function downloadBlob(blob, name) {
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
export function printHTML(html, pageCss = '') {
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

export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const fileName = (name) => (name.trim() || 'design').replace(/[^\w\- ]+/g, '').replace(/\s+/g, '-');
