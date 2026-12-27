/**
 * Generator Tekstur Kuas & Sprite Bunga Prosedural (0 KB file gambar di Git).
 * Menghasilkan grain akrilik & bunga vektor tajam pada resolusi apa pun.
 */

const procPatternCache = new Map<string, CanvasPattern>();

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

  // Deterministic pseudo-random agar tekstur konsisten
  let seed = kind === 'acrylic' ? 1337 : 7331;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  if (kind === 'acrylic') {
    // Serat kuas akrilik halus
    for (let i = 0; i < 180; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const w = 4 + rand() * 14;
      const h = 1 + rand() * 2.5;
      tCtx.globalAlpha = 0.25 + rand() * 0.65;
      tCtx.fillRect(x, y, w, h);
    }
  } else {
    // Grit / charcoal stipple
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
