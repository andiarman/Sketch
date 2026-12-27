import type { BrushEngineKind } from './types';

/**
 * Generator Tekstur Kuas, Stamp Sprite & Bunga Prosedural (0 KB asset eksternal).
 * Menghasilkan stamp sprite ter-cache untuk Pencil, Charcoal, Pastel, Watercolor,
 * Oil, Gouache, Marker, dan Spray agar tiap kuas memiliki karakter fisik yang nyata.
 */

const procPatternCache = new Map<string, CanvasPattern>();
const stampSpriteCache = new Map<string, HTMLCanvasElement>();
const MAX_STAMP_CACHE = 120;

function makeRand(seedInit: number): () => number {
  let seed = seedInit % 2147483647;
  if (seed <= 0) seed += 2147483646;
  return () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
}

/**
 * Menghasilkan offscreen stamp sprite 96x96 bertinta `color` untuk tiap jenis engine kuas.
 */
export function getBrushStampSprite(
  kind: Exclude<BrushEngineKind, 'ink' | 'sumie'>,
  color: string,
  variant = 0
): HTMLCanvasElement {
  const key = `${kind}::${color}::${variant % 3}`;
  const cached = stampSpriteCache.get(key);
  if (cached) return cached;

  const size = 96;
  const half = size * 0.5;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const rand = makeRand(
    kind.split('').reduce((acc, c) => acc * 31 + c.charCodeAt(0), 17) + (variant % 3) * 997
  );

  // Gambar mask alpha putih terlebih dahulu
  ctx.fillStyle = '#ffffff';

  if (kind === 'pencil') {
    // Inti grafit bertekstur kertas (butiran halus + celah serat kertas)
    const grad = ctx.createRadialGradient(half, half, 2, half, half, half * 0.88);
    grad.addColorStop(0, 'rgba(255,255,255,0.92)');
    grad.addColorStop(0.55, 'rgba(255,255,255,0.58)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    // Tambah butiran grafit tajam
    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < 240; i++) {
      const ang = rand() * Math.PI * 2;
      const dist = Math.pow(rand(), 0.72) * half * 0.86;
      const r = 0.7 + rand() * 1.6;
      ctx.globalAlpha = 0.35 + rand() * 0.65;
      ctx.beginPath();
      ctx.arc(half + Math.cos(ang) * dist, half + Math.sin(ang) * dist, r, 0, Math.PI * 2);
      ctx.fill();
    }
    // Pori kertas (destination-out) agar terasa seperti pensil di atas kertas bergigi
    ctx.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < 190; i++) {
      const x = rand() * size;
      const y = rand() * size;
      ctx.globalAlpha = 0.28 + rand() * 0.55;
      ctx.fillRect(x, y, 1 + rand() * 2.4, 1 + rand() * 2.4);
    }
  } else if (kind === 'charcoal') {
    // Arang kasar berpori dengan tepi berdebu
    for (let i = 0; i < 320; i++) {
      const ang = rand() * Math.PI * 2;
      const dist = Math.pow(rand(), 0.65) * half * 0.92;
      const r = 1.1 + rand() * 3.2;
      ctx.globalAlpha = (1 - dist / half) * (0.35 + rand() * 0.65);
      ctx.beginPath();
      ctx.arc(half + Math.cos(ang) * dist, half + Math.sin(ang) * dist, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < 210; i++) {
      const x = rand() * size;
      const y = rand() * size;
      ctx.globalAlpha = 0.35 + rand() * 0.6;
      ctx.beginPath();
      ctx.arc(x, y, 0.8 + rand() * 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (kind === 'pastel') {
    // Blok kapur pastel persegi panjang lembut dengan rongga serat kertas
    ctx.beginPath();
    ctx.roundRect(12, 22, size - 24, size - 44, 10);
    ctx.fill();
    for (let i = 0; i < 120; i++) {
      const x = 10 + rand() * (size - 20);
      const y = 16 + rand() * (size - 32);
      ctx.globalAlpha = 0.35 + rand() * 0.5;
      ctx.fillRect(x, y, 1.5 + rand() * 3, 1.5 + rand() * 3);
    }
    ctx.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < 260; i++) {
      const x = rand() * size;
      const y = rand() * size;
      ctx.globalAlpha = 0.4 + rand() * 0.55;
      ctx.fillRect(x, y, 1.2 + rand() * 2.8, 1.2 + rand() * 2.8);
    }
  } else if (kind === 'watercolor') {
    // Cat air: tengah lebih tipis, pinggir ada akumulasi pigmen (wet-edge bloom)
    const grad = ctx.createRadialGradient(half, half, 4, half, half, half * 0.92);
    grad.addColorStop(0, 'rgba(255,255,255,0.28)');
    grad.addColorStop(0.62, 'rgba(255,255,255,0.36)');
    grad.addColorStop(0.82, 'rgba(255,255,255,0.72)');
    grad.addColorStop(0.94, 'rgba(255,255,255,0.25)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    // Bercak pigmen organik
    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < 36; i++) {
      const ang = rand() * Math.PI * 2;
      const dist = rand() * half * 0.72;
      ctx.globalAlpha = 0.08 + rand() * 0.14;
      ctx.beginPath();
      ctx.arc(half + Math.cos(ang) * dist, half + Math.sin(ang) * dist, 5 + rand() * 12, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (kind === 'oil') {
    // Helai bulu kuas cat minyak sejajar (bristle tuft)
    const bristles = 16;
    for (let i = 0; i < bristles; i++) {
      const y = 14 + (i / (bristles - 1)) * (size - 28) + (rand() - 0.5) * 2.5;
      const len = 44 + rand() * 34;
      const x = half - len * 0.5 + (rand() - 0.5) * 6;
      const thickness = 1.8 + rand() * 3.2;
      ctx.globalAlpha = 0.42 + rand() * 0.58;
      ctx.beginPath();
      ctx.roundRect(x, y - thickness * 0.5, len, thickness, thickness * 0.5);
      ctx.fill();
    }
  } else if (kind === 'gouache') {
    // Sapuan gouache matte padat namun bertekstur bulu halus di tepi
    ctx.globalAlpha = 0.92;
    ctx.beginPath();
    ctx.roundRect(14, 18, size - 28, size - 36, 14);
    ctx.fill();
    ctx.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < 24; i++) {
      const y = 14 + rand() * (size - 28);
      ctx.globalAlpha = 0.16 + rand() * 0.28;
      ctx.fillRect(10, y, size - 20, 1 + rand() * 1.6);
    }
  } else if (kind === 'marker') {
    // Ujung spidol pahat (chisel nib)
    ctx.globalAlpha = 0.95;
    ctx.beginPath();
    ctx.roundRect(12, 31, size - 24, size - 62, 6);
    ctx.fill();
  } else {
    // Spray / Airbrush halus
    const grad = ctx.createRadialGradient(half, half, 1, half, half, half * 0.95);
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
