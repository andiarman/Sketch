import type { BrushEngineKind } from './types';
import { getWasmCore } from './wasmBridge';

/**
 * Generator Tekstur Kuas, Stamp Sprite 256x256, World-Space Paper Grain,
 * dan 16+ Shape Prosedural (0 KB asset eksternal).
 */

export type StampShapeKind =
  | Exclude<BrushEngineKind, 'ink' | 'sumie'>
  | 'leaf'
  | 'star'
  | 'bokeh'
  | 'halftone'
  | 'splatter'
  | 'cloud'
  | 'mosaic'
  | 'crack';

const procPatternCache = new Map<string, CanvasPattern>();
const stampSpriteCache = new Map<string, HTMLCanvasElement>();
const MAX_STAMP_CACHE = 160;
const STAMP_SIZE = 256;

function makeRand(seedInit: number): () => number {
  let seed = seedInit % 2147483647;
  if (seed <= 0) seed += 2147483646;
  return () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
}

/**
 * Menggeser hue & lightness warna hex secara cepat untuk Hue/Brightness Jitter per-stamp.
 */
export function shiftHexColor(hex: string, dHueDeg: number, dLight01: number): string {
  if (Math.abs(dHueDeg) < 0.5 && Math.abs(dLight01) < 0.005) return hex;
  let c = hex.replace('#', '');
  if (c.length === 3) c = c.split('').map((ch) => ch + ch).join('');
  if (c.length !== 6) return hex;

  const r = parseInt(c.slice(0, 2), 16) / 255;
  const g = parseInt(c.slice(2, 4), 16) / 255;
  const b = parseInt(c.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  let l = (max + min) * 0.5;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }

  h = (((h * 360 + dHueDeg) % 360) + 360) % 360 / 360;
  l = Math.max(0.02, Math.min(0.98, l + dLight01));

  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };

  let nr = l;
  let ng = l;
  let nb = l;
  if (s > 0) {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    nr = hue2rgb(p, q, h + 1 / 3);
    ng = hue2rgb(p, q, h);
    nb = hue2rgb(p, q, h - 1 / 3);
  }
  const toHex = (v: number) => Math.round(v * 255).toString(16).padStart(2, '0');
  return `#${toHex(nr)}${toHex(ng)}${toHex(nb)}`;
}

/**
 * Menerapkan World-Space Seamless Paper Grain 256x256 ke buffer stroke menggunakan Rust WASM.
 */
export function applyWorldGrainToBuffer(
  ctx: CanvasRenderingContext2D,
  originX: number,
  originY: number,
  depth01: number
): void {
  if (depth01 <= 0.01) return;
  const wasm = getWasmCore();
  if (!wasm) return;
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  if (w <= 0 || h <= 0) return;

  const imgData = ctx.getImageData(0, 0, w, h);
  const ptr = wasm.alloc_pixel_buf(imgData.data.length);
  new Uint8ClampedArray(wasm.memory.buffer, ptr, imgData.data.length).set(imgData.data);
  wasm.apply_world_grain_rgba(ptr, w, h, Math.round(originX), Math.round(originY), depth01);
  imgData.data.set(new Uint8ClampedArray(wasm.memory.buffer, ptr, imgData.data.length));
  ctx.putImageData(imgData, 0, 0);
}

/**
 * Menerapkan fisika grafit pensil 2026 (pressure-bleed + paper heightmap tooth) via Rust WASM.
 */
export function applyPencilGraphiteToothToBuffer(
  ctx: CanvasRenderingContext2D,
  originX: number,
  originY: number,
  depth01: number,
  pressure01: number
): void {
  if (depth01 <= 0.01) return;
  const wasm = getWasmCore();
  if (!wasm) return;
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  if (w <= 0 || h <= 0) return;

  const imgData = ctx.getImageData(0, 0, w, h);
  const ptr = wasm.alloc_pixel_buf(imgData.data.length);
  new Uint8ClampedArray(wasm.memory.buffer, ptr, imgData.data.length).set(imgData.data);
  wasm.apply_pencil_graphite_tooth_rgba(
    ptr,
    w,
    h,
    Math.round(originX),
    Math.round(originY),
    depth01,
    pressure01
  );
  imgData.data.set(new Uint8ClampedArray(wasm.memory.buffer, ptr, imgData.data.length));
  ctx.putImageData(imgData, 0, 0);
}

/**
 * Menerapkan Capillary Ink Bleed & Feathering sepanjang serat kertas via Rust WASM.
 */
export function applyInkBleedToBuffer(
  ctx: CanvasRenderingContext2D,
  originX: number,
  originY: number,
  bleed01: number
): void {
  if (bleed01 <= 0.01) return;
  const wasm = getWasmCore();
  if (!wasm) return;
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  if (w <= 2 || h <= 2) return;

  const imgData = ctx.getImageData(0, 0, w, h);
  const ptr = wasm.alloc_pixel_buf(imgData.data.length);
  new Uint8ClampedArray(wasm.memory.buffer, ptr, imgData.data.length).set(imgData.data);
  wasm.apply_ink_bleed_rgba(ptr, w, h, Math.round(originX), Math.round(originY), bleed01);
  imgData.data.set(new Uint8ClampedArray(wasm.memory.buffer, ptr, imgData.data.length));
  ctx.putImageData(imgData, 0, 0);
}

/**
 * Menerapkan Watercolor Capillary Edge Darkening (cincin pigmen tepi) via Rust WASM.
 */
export function applyWatercolorCapillaryToBuffer(
  ctx: CanvasRenderingContext2D,
  strength01: number
): void {
  if (strength01 <= 0.01) return;
  const wasm = getWasmCore();
  if (!wasm || typeof wasm.apply_watercolor_capillary_rgba !== 'function') return;
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  if (w <= 2 || h <= 2) return;

  const imgData = ctx.getImageData(0, 0, w, h);
  const ptr = wasm.alloc_pixel_buf(imgData.data.length);
  new Uint8ClampedArray(wasm.memory.buffer, ptr, imgData.data.length).set(imgData.data);
  wasm.apply_watercolor_capillary_rgba(ptr, w, h, strength01);
  imgData.data.set(new Uint8ClampedArray(wasm.memory.buffer, ptr, imgData.data.length));
  ctx.putImageData(imgData, 0, 0);
}

/**
 * Menerapkan Oil/Gouache 3D Impasto Relief (Sobel normal lighting) via Rust WASM.
 */
export function applyImpastoReliefToBuffer(
  ctx: CanvasRenderingContext2D,
  strength01: number
): void {
  if (strength01 <= 0.01) return;
  const wasm = getWasmCore();
  if (!wasm || typeof wasm.apply_impasto_relief_rgba !== 'function') return;
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  if (w <= 2 || h <= 2) return;

  const imgData = ctx.getImageData(0, 0, w, h);
  const ptr = wasm.alloc_pixel_buf(imgData.data.length);
  new Uint8ClampedArray(wasm.memory.buffer, ptr, imgData.data.length).set(imgData.data);
  wasm.apply_impasto_relief_rgba(ptr, w, h, strength01);
  imgData.data.set(new Uint8ClampedArray(wasm.memory.buffer, ptr, imgData.data.length));
  ctx.putImageData(imgData, 0, 0);
}

const paperGrainTileCache = new Map<string, HTMLCanvasElement>();

export function getPaperGrainPattern(
  ctx: CanvasRenderingContext2D,
  kind: 'none' | 'sketch' | 'coldpress' | 'kraft'
): CanvasPattern | null {
  if (kind === 'none') return null;
  let tile = paperGrainTileCache.get(kind);
  if (!tile) {
    tile = document.createElement('canvas');
    tile.width = 256;
    tile.height = 256;
    const tCtx = tile.getContext('2d');
    if (!tCtx) return null;
    const img = tCtx.createImageData(256, 256);
    const d = img.data;
    let seed = kind === 'sketch' ? 4111 : kind === 'coldpress' ? 7919 : 9371;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let y = 0; y < 256; y++) {
      for (let x = 0; x < 256; x++) {
        const idx = (y * 256 + x) * 4;
        const n = rand();
        let v = 128;
        if (kind === 'sketch') {
          const tooth = Math.sin(x * 0.35 + y * 0.15) * 18 + (n - 0.5) * 75;
          v = Math.max(0, Math.min(255, 128 + tooth));
        } else if (kind === 'coldpress') {
          const wave = Math.sin(x * 0.18) * Math.cos(y * 0.18) * 32 + (n - 0.5) * 90;
          v = Math.max(0, Math.min(255, 128 + wave));
        } else {
          // kraft fiber flecks
          const fiber = (x % 13 === 0 || y % 17 === 0 ? -24 : 0) + (n - 0.5) * 85;
          v = Math.max(0, Math.min(255, 128 + fiber));
        }
        d[idx] = v;
        d[idx + 1] = v;
        d[idx + 2] = v;
        d[idx + 3] = 255;
      }
    }
    tCtx.putImageData(img, 0, 0);
    paperGrainTileCache.set(kind, tile);
  }
  return ctx.createPattern(tile, 'repeat');
}

/**
 * Menghasilkan offscreen stamp sprite 256x256 bertinta `color` untuk 16+ tipe kuas & shape.
 */
export function getBrushStampSprite(
  kind: StampShapeKind,
  color: string,
  variant = 0
): HTMLCanvasElement {
  const key = `${kind}::${color}::${variant % 3}`;
  const cached = stampSpriteCache.get(key);
  if (cached) return cached;

  const size = STAMP_SIZE;
  const half = size * 0.5;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const rand = makeRand(
    kind.split('').reduce((acc, c) => acc * 31 + c.charCodeAt(0), 17) + (variant % 3) * 997
  );

  ctx.fillStyle = '#ffffff';

  if (kind === 'pencil') {
    // Inti grafit tajam + mikro-serpihan karbon + pori kertas
    const grad = ctx.createRadialGradient(half, half, 2, half, half, half * 0.86);
    grad.addColorStop(0, 'rgba(255,255,255,0.95)');
    grad.addColorStop(0.38, 'rgba(255,255,255,0.72)');
    grad.addColorStop(0.75, 'rgba(255,255,255,0.28)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < 520; i++) {
      const ang = rand() * Math.PI * 2;
      const dist = Math.pow(rand(), 0.78) * half * 0.88;
      const r = 1.0 + rand() * 2.8;
      ctx.globalAlpha = 0.4 + rand() * 0.6;
      ctx.beginPath();
      ctx.arc(half + Math.cos(ang) * dist, half + Math.sin(ang) * dist, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < 420; i++) {
      ctx.globalAlpha = 0.32 + rand() * 0.58;
      ctx.fillRect(rand() * size, rand() * size, 1.8 + rand() * 4.2, 1.8 + rand() * 4.2);
    }
  } else if (kind === 'charcoal') {
    for (let i = 0; i < 540; i++) {
      const ang = rand() * Math.PI * 2;
      const dist = Math.pow(rand(), 0.65) * half * 0.92;
      const r = 2 + rand() * 7;
      ctx.globalAlpha = (1 - dist / half) * (0.35 + rand() * 0.65);
      ctx.beginPath();
      ctx.arc(half + Math.cos(ang) * dist, half + Math.sin(ang) * dist, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < 380; i++) {
      ctx.globalAlpha = 0.35 + rand() * 0.6;
      ctx.beginPath();
      ctx.arc(rand() * size, rand() * size, 1.5 + rand() * 5, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (kind === 'pastel') {
    ctx.beginPath();
    ctx.roundRect(28, 54, size - 56, size - 108, 22);
    ctx.fill();
    for (let i = 0; i < 200; i++) {
      ctx.globalAlpha = 0.35 + rand() * 0.5;
      ctx.fillRect(24 + rand() * (size - 48), 44 + rand() * (size - 88), 3 + rand() * 7, 3 + rand() * 7);
    }
    ctx.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < 420; i++) {
      ctx.globalAlpha = 0.4 + rand() * 0.55;
      ctx.fillRect(rand() * size, rand() * size, 2.5 + rand() * 6, 2.5 + rand() * 6);
    }
  } else if (kind === 'watercolor') {
    const grad = ctx.createRadialGradient(half, half, 8, half, half, half * 0.92);
    grad.addColorStop(0, 'rgba(255,255,255,0.28)');
    grad.addColorStop(0.62, 'rgba(255,255,255,0.38)');
    grad.addColorStop(0.83, 'rgba(255,255,255,0.74)');
    grad.addColorStop(0.95, 'rgba(255,255,255,0.25)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < 48; i++) {
      const ang = rand() * Math.PI * 2;
      const dist = rand() * half * 0.72;
      ctx.globalAlpha = 0.08 + rand() * 0.14;
      ctx.beginPath();
      ctx.arc(half + Math.cos(ang) * dist, half + Math.sin(ang) * dist, 12 + rand() * 30, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (kind === 'oil') {
    const bristles = 18;
    for (let i = 0; i < bristles; i++) {
      const y = 32 + (i / (bristles - 1)) * (size - 64) + (rand() - 0.5) * 6;
      const len = 115 + rand() * 90;
      const x = half - len * 0.5 + (rand() - 0.5) * 14;
      const thickness = 4.5 + rand() * 8;
      ctx.globalAlpha = 0.45 + rand() * 0.55;
      ctx.beginPath();
      ctx.roundRect(x, y - thickness * 0.5, len, thickness, thickness * 0.5);
      ctx.fill();
    }
  } else if (kind === 'gouache') {
    ctx.globalAlpha = 0.94;
    ctx.beginPath();
    ctx.roundRect(34, 44, size - 68, size - 88, 32);
    ctx.fill();
    ctx.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < 36; i++) {
      ctx.globalAlpha = 0.16 + rand() * 0.28;
      ctx.fillRect(24, 34 + rand() * (size - 68), size - 48, 2 + rand() * 4);
    }
  } else if (kind === 'marker') {
    ctx.globalAlpha = 0.96;
    ctx.beginPath();
    ctx.roundRect(28, 78, size - 56, size - 156, 14);
    ctx.fill();
  } else if (kind === 'leaf') {
    ctx.beginPath();
    ctx.moveTo(26, half);
    ctx.quadraticCurveTo(half, 34, size - 26, half);
    ctx.quadraticCurveTo(half, size - 34, 26, half);
    ctx.fill();
  } else if (kind === 'star') {
    const spikes = 5;
    ctx.beginPath();
    for (let i = 0; i < spikes * 2; i++) {
      const r = i % 2 === 0 ? half * 0.85 : half * 0.34;
      const a = (i * Math.PI) / spikes - Math.PI * 0.5;
      if (i === 0) ctx.moveTo(half + Math.cos(a) * r, half + Math.sin(a) * r);
      else ctx.lineTo(half + Math.cos(a) * r, half + Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.fill();
  } else if (kind === 'bokeh') {
    ctx.globalAlpha = 0.25;
    ctx.beginPath();
    ctx.arc(half, half, half * 0.82, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = 10;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  } else if (kind === 'halftone') {
    const step = 36;
    for (let y = 32; y < size - 24; y += step) {
      for (let x = 32; x < size - 24; x += step) {
        const d = Math.hypot(x - half, y - half) / (half * 0.9);
        if (d < 1) {
          ctx.globalAlpha = 1 - d * 0.5;
          ctx.beginPath();
          ctx.arc(x, y, Math.max(3, (1 - d) * 14), 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  } else if (kind === 'splatter') {
    for (let i = 0; i < 38; i++) {
      const ang = rand() * Math.PI * 2;
      const dist = Math.pow(rand(), 0.7) * half * 0.88;
      const r = 3 + rand() * 18;
      ctx.globalAlpha = 0.55 + rand() * 0.45;
      ctx.beginPath();
      ctx.arc(half + Math.cos(ang) * dist, half + Math.sin(ang) * dist, r, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (kind === 'cloud') {
    for (let i = 0; i < 14; i++) {
      const ang = rand() * Math.PI * 2;
      const dist = rand() * half * 0.48;
      const r = 24 + rand() * 44;
      const cx = half + Math.cos(ang) * dist;
      const cy = half + Math.sin(ang) * dist;
      const g = ctx.createRadialGradient(cx, cy, 2, cx, cy, r);
      g.addColorStop(0, 'rgba(255,255,255,0.45)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (kind === 'mosaic') {
    for (let i = 0; i < 18; i++) {
      ctx.save();
      ctx.translate(40 + rand() * (size - 80), 40 + rand() * (size - 80));
      ctx.rotate(rand() * Math.PI);
      ctx.globalAlpha = 0.45 + rand() * 0.55;
      const w = 16 + rand() * 34;
      ctx.fillRect(-w * 0.5, -w * 0.5, w, w * (0.6 + rand() * 0.6));
      ctx.restore();
    }
  } else if (kind === 'crack') {
    ctx.strokeStyle = '#ffffff';
    ctx.lineCap = 'round';
    for (let b = 0; b < 7; b++) {
      let x = half;
      let y = half;
      let ang = (b / 7) * Math.PI * 2 + rand() * 0.4;
      ctx.lineWidth = 4 + rand() * 5;
      ctx.globalAlpha = 0.6 + rand() * 0.4;
      ctx.beginPath();
      ctx.moveTo(x, y);
      for (let s = 0; s < 5; s++) {
        ang += (rand() - 0.5) * 0.9;
        x += Math.cos(ang) * 20;
        y += Math.sin(ang) * 20;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  } else {
    // Spray / Airbrush halus
    const grad = ctx.createRadialGradient(half, half, 2, half, half, half * 0.95);
    grad.addColorStop(0, 'rgba(255,255,255,0.95)');
    grad.addColorStop(0.35, 'rgba(255,255,255,0.45)');
    grad.addColorStop(0.75, 'rgba(255,255,255,0.1)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }

  // Warnai alpha mask dengan warna kuas yang dipilih
  ctx.globalCompositeOperation = 'source-in';
  ctx.globalAlpha = 1;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, size, size);
  ctx.globalCompositeOperation = 'source-over';

  if (stampSpriteCache.size >= MAX_STAMP_CACHE) {
    const oldest = stampSpriteCache.keys().next().value;
    if (oldest) stampSpriteCache.delete(oldest);
  }
  stampSpriteCache.set(key, canvas);
  return canvas;
}

export function getProceduralBrushPattern(
  ctx: CanvasRenderingContext2D,
  kind: 'acrylic' | 'grit',
  color: string
): CanvasPattern | null {
  const key = `${kind}::${color}`;
  const cached = procPatternCache.get(key);
  if (cached) return cached;

  const size = 96;
  const tile = document.createElement('canvas');
  tile.width = size;
  tile.height = size;
  const tCtx = tile.getContext('2d');
  if (!tCtx) return null;

  tCtx.fillStyle = color;
  const rand = makeRand(kind === 'acrylic' ? 1337 : 7331);

  if (kind === 'acrylic') {
    for (let i = 0; i < 180; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const w = 4 + rand() * 14;
      const h = 1 + rand() * 2.5;
      tCtx.globalAlpha = 0.25 + rand() * 0.65;
      tCtx.fillRect(x, y, w, h);
    }
  } else {
    for (let i = 0; i < 420; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const r = 0.6 + rand() * 2.0;
      tCtx.globalAlpha = 0.2 + rand() * 0.75;
      tCtx.beginPath();
      tCtx.arc(x, y, r, 0, Math.PI * 2);
      tCtx.fill();
    }
  }

  const pat = ctx.createPattern(tile, 'repeat');
  if (pat) procPatternCache.set(key, pat);
  return pat;
}

export interface FlowerStyle {
  id: string;
  name: string;
  petals: number;
  petalColor: string;
  centerColor: string;
}

export const PROCEDURAL_FLOWERS: FlowerStyle[] = [
  { id: 'cherry', name: 'Cherry', petals: 5, petalColor: '#fbcfe8', centerColor: '#f59e0b' },
  { id: 'poppy', name: 'Poppy', petals: 4, petalColor: '#ef4444', centerColor: '#1e293b' },
  { id: 'birdsfoot', name: 'Birdsfoot', petals: 5, petalColor: '#fde047', centerColor: '#ea580c' },
  { id: 'blue', name: 'Blue Dahlia', petals: 8, petalColor: '#60a5fa', centerColor: '#fef08a' },
  { id: 'addisonia', name: 'Addisonia', petals: 6, petalColor: '#c084fc', centerColor: '#fde047' }
];

export function drawProceduralFlower(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  angle: number,
  opacity: number,
  flowerId: string
): void {
  const style = PROCEDURAL_FLOWERS.find((f) => f.id === flowerId) ?? PROCEDURAL_FLOWERS[0];
  const r = size * 0.5;

  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.translate(x, y);
  ctx.rotate(angle);

  ctx.fillStyle = style.petalColor;
  for (let i = 0; i < style.petals; i++) {
    const a = (i / style.petals) * Math.PI * 2;
    ctx.save();
    ctx.rotate(a);
    ctx.beginPath();
    ctx.ellipse(r * 0.52, 0, r * 0.48, r * 0.28, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  ctx.fillStyle = style.centerColor;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.24, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}
