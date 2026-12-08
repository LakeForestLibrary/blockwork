// Fonts for the Text shape. Some come with three.js (loaded from the CDN), the
// rest are open-licence fonts bundled in the /fonts folder (see the licence files there).
import { FontLoader } from 'three/addons/loaders/FontLoader.js';

// css: what the font picker uses to show a preview of each font.
export const FONTS = [
  { id: 'helvetiker_bold',     label: 'Helvetiker Bold',  typeface: 'helvetiker_bold',         css: 'Helvetica, Arial, sans-serif', weight: 700 },
  { id: 'helvetiker_regular',  label: 'Helvetiker',       typeface: 'helvetiker_regular',      css: 'Helvetica, Arial, sans-serif', weight: 400 },
  { id: 'droid_sans_bold',     label: 'Droid Sans Bold',  typeface: 'droid/droid_sans_bold',   css: '"Droid Sans", "Segoe UI", sans-serif', weight: 700 },
  { id: 'droid_sans_regular',  label: 'Droid Sans',       typeface: 'droid/droid_sans_regular', css: '"Droid Sans", "Segoe UI", sans-serif', weight: 400 },
  { id: 'droid_serif_bold',    label: 'Droid Serif Bold', typeface: 'droid/droid_serif_bold',  css: '"Droid Serif", Georgia, serif', weight: 700 },
  { id: 'droid_serif_regular', label: 'Droid Serif',      typeface: 'droid/droid_serif_regular', css: '"Droid Serif", Georgia, serif', weight: 400 },
  { id: 'optimer_bold',        label: 'Optimer Bold',     typeface: 'optimer_bold',            css: 'Optima, Candara, sans-serif', weight: 700 },
  { id: 'optimer_regular',     label: 'Optimer',          typeface: 'optimer_regular',         css: 'Optima, Candara, sans-serif', weight: 400 },
  { id: 'gentilis_bold',       label: 'Gentilis Bold',    typeface: 'gentilis_bold',           css: 'Georgia, "Times New Roman", serif', weight: 700 },
  { id: 'gentilis_regular',    label: 'Gentilis',         typeface: 'gentilis_regular',        css: 'Georgia, "Times New Roman", serif', weight: 400 },
  { id: 'droid_sans_mono',     label: 'Droid Sans Mono',  typeface: 'droid/droid_sans_mono_regular', css: '"Droid Sans Mono", Consolas, monospace', weight: 400 },
  { id: 'archivo_black',       label: 'Archivo Black',    ttf: 'ArchivoBlack-Regular.ttf' },
  { id: 'bebas_neue',          label: 'Bebas Neue',       ttf: 'BebasNeue-Regular.ttf' },
  { id: 'fredoka',             label: 'Fredoka',          ttf: 'Fredoka.ttf' },
  { id: 'saira_stencil',       label: 'Saira Stencil',    ttf: 'SairaStencilOne-Regular.ttf' },
  { id: 'bangers',             label: 'Bangers',          ttf: 'Bangers-Regular.ttf' },
  { id: 'permanent_marker',    label: 'Permanent Marker', ttf: 'PermanentMarker-Regular.ttf' },
  { id: 'lobster',             label: 'Lobster',          ttf: 'Lobster-Regular.ttf' },
  { id: 'pacifico',            label: 'Pacifico',         ttf: 'Pacifico-Regular.ttf' },
  { id: 'press_start',         label: 'Press Start 2P',   ttf: 'PressStart2P-Regular.ttf' },
];
export const DEFAULT_FONT = 'helvetiker_bold';

const byId = new Map(FONTS.map((f) => [f.id, f]));
export const fontInfo = (id) => byId.get(id) ?? byId.get(DEFAULT_FONT);

const loaded = new Map();   // id -> THREE Font
const pending = new Map();  // id -> Promise
const listeners = new Set();

/** Called with the font id whenever a font finishes loading. */
export const onFontLoaded = (fn) => listeners.add(fn);

/** The font if it is ready; otherwise starts loading it and returns null. */
export function getFont(id) {
  const info = fontInfo(id);
  if (loaded.has(info.id)) return loaded.get(info.id);
  loadFont(info.id).catch(() => {});
  return null;
}

export const isFontLoaded = (id) => loaded.has(fontInfo(id).id);

export function loadFont(id) {
  const info = fontInfo(id);
  if (loaded.has(info.id)) return Promise.resolve(loaded.get(info.id));
  if (!pending.has(info.id)) {
    const p = (async () => {
      let font;
      if (info.typeface) {
        const url = import.meta.resolve(`three/fonts/${info.typeface}.typeface.json`);
        font = await new FontLoader().loadAsync(url);
      } else {
        const { TTFLoader } = await import('three/addons/loaders/TTFLoader.js');
        const json = await new TTFLoader().loadAsync(new URL(`../fonts/${info.ttf}`, import.meta.url).href);
        font = new FontLoader().parse(json);
      }
      loaded.set(info.id, font);
      for (const fn of listeners) fn(info.id);
      return font;
    })();
    p.catch((err) => { pending.delete(info.id); console.warn(`Font ${info.label} could not be loaded`, err); });
    pending.set(info.id, p);
  }
  return pending.get(info.id);
}

/** For tests or Node: hand over a font that was already parsed. */
export function registerFont(id, font) {
  loaded.set(id, font);
}

/** CSS @font-face rules so the picker can show the bundled fonts in their own style. */
export function installPreviewFonts() {
  if (typeof document === 'undefined') return;
  const css = FONTS.filter((f) => f.ttf)
    .map((f) => `@font-face { font-family: "bw-${f.id}"; src: url("${new URL(`../fonts/${f.ttf}`, import.meta.url).href}"); font-display: swap; }`)
    .join('\n');
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);
}

export const previewStyle = (f) => (f.ttf
  ? `font-family: "bw-${f.id}"; font-weight: 400;`
  : `font-family: ${f.css}; font-weight: ${f.weight};`);
