/**
 * Deterministic 32-bit PRNG (Mulberry32) for identical brush scatter/jitter/bristles
 * across Undo/Redo, Time-Lapse Replay, and Cross-Device Collaboration.
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function deriveStrokeSeed(
  points: readonly { x: number; y: number; timeStamp?: number }[]
): number {
  if (points.length === 0) return 0x9e3779b9;
  const p = points[0];
  let h = 2166136261 >>> 0;
  const mix = (v: number) => {
    const iv = Math.round(v * 100) | 0;
    h ^= iv;
    h = Math.imul(h, 16777619);
  };
  mix(p.x);
  mix(p.y);
  mix(p.timeStamp ?? 0);
  mix(points.length);
  return h >>> 0;
}

interface MipmapPyramid {
  source: HTMLCanvasElement;
  levels: HTMLCanvasElement[]; // [256, 128, 64, 32, 16]
}

const MAX_MIPMAP_CACHE = 48;
const mipmapCache = new Map<HTMLCanvasElement, MipmapPyramid>();

function buildDownsampledLevel(src: HTMLCanvasElement, size: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, size, size);
  }
  return c;
}

/**
 * Returns the closest Mipmap level (256 -> 128 -> 64 -> 32 -> 16) for the current
 * screen-space brush diameter to eliminate shimmering/aliasing on 2-12px detail strokes.
 */
export function pickMipmapSprite(
  baseSprite: HTMLCanvasElement,
  screenDiameterPx: number
): HTMLCanvasElement {
  if (baseSprite.width < 64 || screenDiameterPx >= baseSprite.width * 0.72) {
    return baseSprite;
  }

  let pyramid = mipmapCache.get(baseSprite);
  if (!pyramid) {
    const l128 = buildDownsampledLevel(baseSprite, Math.max(16, baseSprite.width >> 1));
    const l64 = buildDownsampledLevel(l128, Math.max(16, l128.width >> 1));
    const l32 = buildDownsampledLevel(l64, Math.max(16, l64.width >> 1));
    const l16 = buildDownsampledLevel(l32, Math.max(16, l32.width >> 1));
    pyramid = {
      source: baseSprite,
      levels: [baseSprite, l128, l64, l32, l16]
    };
    if (mipmapCache.size >= MAX_MIPMAP_CACHE) {
      const oldest = mipmapCache.keys().next().value;
      if (oldest) mipmapCache.delete(oldest);
    }
    mipmapCache.set(baseSprite, pyramid);
  } else {
    // Refresh LRU order
    mipmapCache.delete(baseSprite);
    mipmapCache.set(baseSprite, pyramid);
  }

  for (let i = pyramid.levels.length - 1; i >= 0; i--) {
    const lvl = pyramid.levels[i];
    if (screenDiameterPx <= lvl.width * 1.15) {
      return lvl;
    }
  }
  return baseSprite;
}
