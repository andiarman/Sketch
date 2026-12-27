import { getStroke } from 'perfect-freehand';
import {
  PROCEDURAL_FLOWERS,
  drawProceduralFlower,
  getProceduralBrushPattern
} from './proceduralAssets';
import procraftSetsData from './procraftBrushes.json';
import type { BrushId, BrushPreset, RawInputPoint, StrokePoint, ThumbSettings } from './types';

export interface ProcraftBrushSet {
  name: string;
  brushes: BrushPreset[];
}

export const PROCRAFT_SETS: ProcraftBrushSet[] = procraftSetsData as ProcraftBrushSet[];

export const BRUSH_PRESETS: Record<BrushId, BrushPreset> = {
  inking: {
    id: 'inking',
    name: 'Inking Pena',
    size: 11,
    thinning: 0.72,
    taperStart: 10,
    taperEnd: 22,
    velocityScale: 2.2,
    minOpacity: 0.94,
    maxOpacity: 1.0,
    streamline: 0.52
  },
  pencil: {
    id: 'pencil',
    name: 'Pensil Sketsa',
    size: 7,
    thinning: 0.5,
    taperStart: 8,
    taperEnd: 14,
    velocityScale: 2.6,
    minOpacity: 0.45,
    maxOpacity: 0.9,
    streamline: 0.42
  },
  sumie: {
    id: 'sumie',
    name: 'Kuas Sumi-e',
    size: 20,
    thinning: 0.85,
    taperStart: 16,
    taperEnd: 30,
    velocityScale: 1.8,
    minOpacity: 0.75,
    maxOpacity: 1.0,
    streamline: 0.58
  },
  acrylic: {
    id: 'acrylic',
    name: 'Acrylic Dab',
    size: 24,
    thinning: 0.55,
    taperStart: 10,
    taperEnd: 16,
    velocityScale: 2.4,
    minOpacity: 0.7,
    maxOpacity: 0.95,
    streamline: 0.48,
    textureUrl: 'acrylic'
  },
  grit: {
    id: 'grit',
    name: 'Acrylic Grit',
    size: 22,
    thinning: 0.45,
    taperStart: 8,
    taperEnd: 14,
    velocityScale: 2.5,
    minOpacity: 0.6,
    maxOpacity: 0.92,
    streamline: 0.42,
    textureUrl: 'grit'
  },
  charcoal: {
    id: 'charcoal',
    name: 'Charcoal (Arang)',
    size: 16,
    thinning: 0.55,
    taperStart: 6,
    taperEnd: 12,
    velocityScale: 2.3,
    minOpacity: 0.5,
    maxOpacity: 0.85,
    streamline: 0.35,
    textureUrl: 'grit'
  },
  watercolour: {
    id: 'watercolour',
    name: 'Watercolour',
    size: 28,
    thinning: 0.35,
    taperStart: 12,
    taperEnd: 18,
    velocityScale: 2.8,
    minOpacity: 0.3,
    maxOpacity: 0.48,
    streamline: 0.55,
    textureUrl: 'acrylic'
  },
  marker: {
    id: 'marker',
    name: 'Spidol Halus',
    size: 20,
    thinning: 0.25,
    taperStart: 4,
    taperEnd: 6,
    velocityScale: 3.0,
    minOpacity: 0.88,
    maxOpacity: 0.96,
    streamline: 0.5
  },
  monoline: {
    id: 'monoline',
    name: 'Monoline',
    size: 6,
    thinning: 0,
    taperStart: 0,
    taperEnd: 0,
    velocityScale: 2.5,
    minOpacity: 1.0,
    maxOpacity: 1.0,
    streamline: 0.55
  },
  flower: {
    id: 'flower',
    name: 'Bunga Zen',
    size: 26,
    thinning: 0.4,
    taperStart: 0,
    taperEnd: 0,
    velocityScale: 2.5,
    minOpacity: 0.85,
    maxOpacity: 1.0,
    streamline: 0.45,
    isFlower: true
  },
  eraser: {
    id: 'eraser',
    name: 'Penghapus',
    size: 26,
    thinning: 0.2,
    taperStart: 0,
    taperEnd: 0,
    velocityScale: 3.0,
    minOpacity: 1.0,
    maxOpacity: 1.0,
    streamline: 0.35,
    isEraser: true
  }
};

export const ZEN_FLOWERS = PROCEDURAL_FLOWERS.map((f) => ({
  id: f.id,
  name: f.name,
  url: f.id
}));

export const ALL_BRUSH_PRESETS: Record<BrushId, BrushPreset> = (() => {
  const map: Record<string, BrushPreset> = { ...BRUSH_PRESETS };
  for (const s of PROCRAFT_SETS) {
    for (const b of s.brushes) {
      map[b.id] = b;
    }
  }
  return map;
})();

export function getBrushPreset(id: BrushId): BrushPreset {
  return ALL_BRUSH_PRESETS[id] ?? BRUSH_PRESETS.inking;
}

export function preloadBrushAssets(): void {
  // Tekstur & bunga kini prosedural (0 KB asset eksternal)
}

/**
 * Render stroke bunga Zen prosedural di sepanjang jalur titik.
 */
export function renderFlowerStroke(
  ctx: CanvasRenderingContext2D,
  points: StrokePoint[],
  flowerId: string
): void {
  if (points.length === 0) return;

  let lastPlaced = points[0];
  const minSpacing = Math.max(14, lastPlaced.radius * 1.4);

  drawProceduralFlower(ctx, points[0].x, points[0].y, Math.max(16, points[0].radius * 2.2), 0, points[0].opacity, flowerId);
  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    if (Math.hypot(p.x - lastPlaced.x, p.y - lastPlaced.y) >= minSpacing) {
      drawProceduralFlower(
        ctx,
        p.x,
        p.y,
        Math.max(16, p.radius * 2.2),
        (i * 1.618) % (Math.PI * 2),
        p.opacity,
        flowerId
      );
      lastPlaced = p;
    }
  }
}

/**
 * Menggambar poligon halus dari output `perfect-freehand` ke Canvas 2D
 * dengan tekstur prosedural (jika ada).
 */
export function renderPerfectFreehandStroke(
  ctx: CanvasRenderingContext2D,
  rawPoints: RawInputPoint[],
  preset: BrushPreset,
  color: string,
  pressureMode: ThumbSettings['pressureMode'],
  isLast: boolean
): void {
  if (rawPoints.length === 0) return;

  const hasPenPointer = rawPoints.some((p) => p.pointerType === 'pen');
  const hasStylusPressure =
    hasPenPointer || rawPoints.some((p) => p.pressure > 0 && Math.abs(p.pressure - 0.5) > 0.01);
  const hasAreaData = !hasPenPointer && rawPoints.some((p) => p.width > 1.5 || p.height > 1.5);
  const useArea = pressureMode === 'area' && hasAreaData;

  let avgTiltBoost = 0;
  const inputPts = rawPoints.map((p) => {
    let pressure = p.pressure;
    if (hasPenPointer) {
      const tiltDeg = Math.hypot(p.tiltX ?? 0, p.tiltY ?? 0);
      const tiltFactor = Math.min(1, tiltDeg / 65);
      avgTiltBoost += tiltFactor;
      pressure = Math.max(0.02, Math.min(1, p.pressure * (1 + tiltFactor * 0.35)));
    } else if (useArea) {
      const area = p.width * p.height;
      pressure = Math.max(0.08, Math.min(1, (area - 80) / 1400));
    }
    return [p.x, p.y, pressure];
  });
  avgTiltBoost = rawPoints.length > 0 ? avgTiltBoost / rawPoints.length : 0;

  const outline = getStroke(inputPts, {
    size: preset.size * (1 + avgTiltBoost * 0.5),
    thinning: preset.thinning,
    smoothing: 0.62,
    streamline: preset.streamline,
    easing: (t) => t * (2 - t),
    simulatePressure: !hasStylusPressure && !useArea,
    start: {
      cap: true,
      taper: preset.taperStart,
      easing: (t) => t * t
    },
    end: {
      cap: true,
      taper: preset.taperEnd,
      easing: (t) => --t * t * t + 1
    },
    last: isLast
  });

  if (outline.length === 0) return;

  ctx.save();
  if (preset.isEraser) {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = '#000000';
  } else if (preset.textureUrl === 'acrylic' || preset.textureUrl === 'grit') {
    ctx.fillStyle = getProceduralBrushPattern(ctx, preset.textureUrl, color) ?? color;
  } else {
    ctx.fillStyle = color;
  }
  ctx.globalAlpha = preset.maxOpacity;

  ctx.beginPath();
  const len = outline.length;
  let [x0, y0] = outline[0];
  let [x1, y1] = outline[1] ?? outline[0];
  ctx.moveTo(x0, y0);

  for (let i = 1; i < len; i++) {
    [x0, y0] = outline[i];
    [x1, y1] = outline[(i + 1) % len];
    ctx.quadraticCurveTo(x0, y0, (x0 + x1) * 0.5, (y0 + y1) * 0.5);
  }

  ctx.closePath();
  ctx.fill();

  // Render scatter / spray / jitter particles ala ProCraft jika preset memiliki scatter atau jitterLateral
  const scatterAmt = (preset.scatter ?? 0) + (preset.jitterLateral ?? 0);
  if (!preset.isEraser && scatterAmt > 0.04) {
    const spread = Math.max(4, preset.size * (0.45 + scatterAmt * 1.4));
    let seed = Math.round((rawPoints[0].x + rawPoints[0].y) * 13) + 42;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    const countPerPt = Math.min(4, Math.max(1, Math.round(scatterAmt * 3)));
    for (let i = 0; i < rawPoints.length; i++) {
      const rp = rawPoints[i];
      for (let k = 0; k < countPerPt; k++) {
        const ang = rand() * Math.PI * 2;
        const dist = rand() * spread;
        const r = Math.max(0.6, preset.size * (0.06 + rand() * 0.16));
        ctx.globalAlpha = preset.maxOpacity * (0.25 + rand() * 0.55);
        ctx.beginPath();
        ctx.arc(rp.x + Math.cos(ang) * dist, rp.y + Math.sin(ang) * dist, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  ctx.restore();
}
