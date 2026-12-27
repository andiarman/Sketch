import { getStroke } from 'perfect-freehand';
import {
  PROCEDURAL_FLOWERS,
  drawProceduralFlower,
  getBrushStampSprite,
  getProceduralBrushPattern
} from './proceduralAssets';
import procraftSetsData from './procraftBrushes.json';
import type {
  BrushEngineKind,
  BrushId,
  BrushPreset,
  RawInputPoint,
  StrokePoint,
  ThumbSettings
} from './types';

export interface ProcraftBrushSet {
  name: string;
  brushes: BrushPreset[];
}

function inferEngineForSet(setName: string, b: BrushPreset): BrushEngineKind {
  if (b.engine) return b.engine;
  const n = b.name.toLowerCase();

  // Name-level overrides for mixed/specialty sets so each brush matches its exact description
  if (n.includes('hair') || n.includes('stubble') || n.includes('bristle')) return 'oil';
  if (n.includes('smoke') || n.includes('cloud') || n.includes('mist') || n.includes('snow') || n.includes('rain') || n.includes('spray') || n.includes('flare') || n.includes('bokeh') || n.includes('nebula')) return 'spray';
  if (n.includes('lightpen')) return 'ink';
  if (n.includes('water') || n.includes('ocean') || n.includes('wash') || n.includes('glaze') || n.includes('blotch')) return 'watercolor';
  if (n.includes('bamboo') || n.includes('twig') || n.includes('reed') || n.includes('grass')) return 'sumie';
  if (n.includes('clay')) return 'gouache';
  if (n.includes('charcoal') || n.includes('ash') || n.includes('stone') || n.includes('concrete') || n.includes('rusted') || n.includes('grit') || n.includes('noise') || n.includes('skin')) return 'charcoal';

  switch (setName) {
    case 'Pencils':
      return 'pencil';
    case 'Pens':
      return 'ink';
    case 'Inks':
      return (b.flow ?? 1) < 0.85 || b.textureUrl === 'acrylic' ? 'sumie' : 'ink';
    case 'Markers':
      return 'marker';
    case 'Pastels':
      return 'pastel';
    case 'Oils':
      return 'oil';
    case 'Paints':
      return b.textureUrl === 'acrylic' ? 'oil' : 'gouache';
    case 'Gouache':
      return 'gouache';
    case 'Watercolors':
      return 'watercolor';
    case 'Charcoal':
      return 'charcoal';
    case 'Basics':
      return (b.flow ?? 1) < 0.72 ? 'spray' : 'ink';
    case 'Lettering':
      return 'marker';
    case 'Comics':
      return (b.scatter ?? 0) > 0.25 ? 'spray' : 'ink';
    case 'Design':
      if (b.textureUrl === 'grit') return 'pencil';
      return (b.scatter ?? 0) > 0.25 ? 'spray' : 'marker';
    case 'Grunge':
      return (b.scatter ?? 0) > 0.2 ? 'spray' : 'charcoal';
    case 'Street Art':
      return (b.scatter ?? 0) > 0.15 ? 'spray' : 'marker';
    case 'Digital':
      return (b.flow ?? 1) < 0.75 ? 'spray' : 'ink';
    case 'Creative':
      return (b.scatter ?? 0) > 0.2 ? 'spray' : 'gouache';
    case 'Sketching':
      return 'pencil';
    case 'Inking':
      return (b.flow ?? 1) < 0.85 || b.textureUrl === 'acrylic' ? 'sumie' : 'ink';
    case 'Drawing':
      return b.textureUrl === 'grit' ? 'pencil' : 'charcoal';
    case 'Painting':
      return b.textureUrl === 'acrylic' ? 'oil' : 'gouache';
    case 'Artistic':
      return 'oil';
    case 'Calligraphy':
      return 'sumie';
    case 'Airbrushing':
      return 'spray';
    case 'Textures':
      return b.textureUrl === 'grit' ? 'charcoal' : 'pastel';
    case 'Abstract':
      return (b.scatter ?? 0) > 0.2 ? 'spray' : 'oil';
    case 'Charcoals':
      return 'charcoal';
    case 'Elements':
      return (b.scatter ?? 0) > 0.2 ? 'spray' : 'watercolor';
    case 'Spraypaints':
      return 'spray';
    case 'Materials':
      return 'gouache';
    case 'Vintage':
      return 'pastel';
    case 'Luminance':
      return 'spray';
    case 'Industrial':
      return b.textureUrl === 'grit' ? 'charcoal' : 'marker';
    case 'Organic':
      return 'watercolor';
    case 'Water':
      return 'watercolor';
    case 'Earth':
      return 'charcoal';
    default:
      return 'ink';
  }
}

export const PROCRAFT_SETS: ProcraftBrushSet[] = (procraftSetsData as ProcraftBrushSet[]).map(
  (set) => ({
    name: set.name,
    brushes: set.brushes.map((b) => ({
      ...b,
      engine: inferEngineForSet(set.name, b)
    }))
  })
);

export const BRUSH_PRESETS: Record<BrushId, BrushPreset> = {
  inking: {
    id: 'inking',
    name: 'Inking Pena',
    engine: 'ink',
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
    engine: 'pencil',
    size: 9,
    thinning: 0.55,
    taperStart: 8,
    taperEnd: 14,
    velocityScale: 2.6,
    minOpacity: 0.35,
    maxOpacity: 0.88,
    streamline: 0.42,
    spacing: 0.16,
    textureUrl: 'grit'
  },
  sumie: {
    id: 'sumie',
    name: 'Kuas Sumi-e',
    engine: 'sumie',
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
    engine: 'oil',
    size: 24,
    thinning: 0.55,
    taperStart: 10,
    taperEnd: 16,
    velocityScale: 2.4,
    minOpacity: 0.68,
    maxOpacity: 0.95,
    streamline: 0.48,
    spacing: 0.18,
    textureUrl: 'acrylic'
  },
  grit: {
    id: 'grit',
    name: 'Acrylic Grit',
    engine: 'gouache',
    size: 22,
    thinning: 0.45,
    taperStart: 8,
    taperEnd: 14,
    velocityScale: 2.5,
    minOpacity: 0.65,
    maxOpacity: 0.94,
    streamline: 0.42,
    spacing: 0.17,
    textureUrl: 'grit'
  },
  charcoal: {
    id: 'charcoal',
    name: 'Charcoal (Arang)',
    engine: 'charcoal',
    size: 18,
    thinning: 0.55,
    taperStart: 6,
    taperEnd: 12,
    velocityScale: 2.3,
    minOpacity: 0.42,
    maxOpacity: 0.86,
    streamline: 0.35,
    spacing: 0.2,
    scatter: 0.08,
    textureUrl: 'grit'
  },
  watercolour: {
    id: 'watercolour',
    name: 'Watercolour',
    engine: 'watercolor',
    size: 30,
    thinning: 0.35,
    taperStart: 12,
    taperEnd: 18,
    velocityScale: 2.8,
    minOpacity: 0.22,
    maxOpacity: 0.42,
    streamline: 0.55,
    spacing: 0.22,
    flow: 0.45,
    textureUrl: 'acrylic'
  },
  marker: {
    id: 'marker',
    name: 'Spidol Halus',
    engine: 'marker',
    size: 22,
    thinning: 0.2,
    taperStart: 4,
    taperEnd: 6,
    velocityScale: 3.0,
    minOpacity: 0.72,
    maxOpacity: 0.86,
    streamline: 0.5,
    spacing: 0.12,
    chiselAngle: 0.61
  },
  monoline: {
    id: 'monoline',
    name: 'Monoline',
    engine: 'ink',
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
    engine: 'ink',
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
  // Tekstur & stamp kini prosedural (0 KB asset eksternal)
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

  drawProceduralFlower(
    ctx,
    points[0].x,
    points[0].y,
    Math.max(16, points[0].radius * 2.2),
    0,
    points[0].opacity,
    flowerId
  );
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

interface NormalizedSample {
  x: number;
  y: number;
  pressure: number;
  tiltFactor: number;
  tiltAngle: number;
}

function normalizeRawPoints(
  rawPoints: RawInputPoint[],
  pressureMode: ThumbSettings['pressureMode']
): NormalizedSample[] {
  const hasPenPointer = rawPoints.some((p) => p.pointerType === 'pen');
  const hasStylusPressure =
    hasPenPointer || rawPoints.some((p) => p.pressure > 0 && Math.abs(p.pressure - 0.5) > 0.01);
  const hasAreaData = !hasPenPointer && rawPoints.some((p) => p.width > 1.5 || p.height > 1.5);
  const useArea = pressureMode === 'area' && hasAreaData;

  const out: NormalizedSample[] = [];
  for (let i = 0; i < rawPoints.length; i++) {
    const p = rawPoints[i];
    let pressure = p.pressure;
    let tiltFactor = 0;
    let tiltAngle = 0;

    if (hasPenPointer) {
      const tx = p.tiltX ?? 0;
      const ty = p.tiltY ?? 0;
      const tiltDeg = Math.hypot(tx, ty);
      tiltFactor = Math.min(1, tiltDeg / 65);
      tiltAngle = Math.atan2(ty, tx);
      pressure = Math.max(0.04, Math.min(1, p.pressure * (1 + tiltFactor * 0.3)));
    } else if (useArea) {
      const area = p.width * p.height;
      pressure = Math.max(0.08, Math.min(1, (area - 80) / 1400));
    } else if (!hasStylusPressure) {
      // Simulasi tekanan dari kecepatan gerak jari/mouse
      if (i > 0) {
        const prev = rawPoints[i - 1];
        const dist = Math.hypot(p.x - prev.x, p.y - prev.y);
        const dt = Math.max(4, p.timeStamp - prev.timeStamp);
        const vel = dist / dt;
        pressure = Math.max(0.18, Math.min(0.96, 0.86 - vel * 0.24));
      } else {
        pressure = 0.52;
      }
    }

    out.push({ x: p.x, y: p.y, pressure, tiltFactor, tiltAngle });
  }
  return out;
}

/**
 * Engine Stamp Interpolasi untuk media fisik (Pencil, Charcoal, Pastel, Watercolor, Oil, Gouache, Marker, Spray).
 */
function renderStampStroke(
  ctx: CanvasRenderingContext2D,
  samples: NormalizedSample[],
  preset: BrushPreset,
  color: string,
  engine: Exclude<BrushEngineKind, 'ink' | 'sumie'>
): void {
  if (samples.length === 0) return;

  const sprites = [
    getBrushStampSprite(engine, color, 0),
    getBrushStampSprite(engine, color, 1),
    getBrushStampSprite(engine, color, 2)
  ];

  const defaultSpacing: Record<Exclude<BrushEngineKind, 'ink' | 'sumie'>, number> = {
    pencil: 0.16,
    charcoal: 0.2,
    pastel: 0.22,
    watercolor: 0.24,
    oil: 0.17,
    gouache: 0.16,
    marker: 0.11,
    spray: 0.28
  };

  const spacingRatio = preset.spacing ?? defaultSpacing[engine];
  const baseSize = Math.max(2, preset.size);
  const stepDist = Math.max(1.2, baseSize * spacingRatio);
  const flow = preset.flow ?? 1;
  const scatter = preset.scatter ?? 0;
  const jitterLateral = preset.jitterLateral ?? 0;
  const jitterSize = preset.jitterSize ?? 0;
  const jitterOpacity = preset.jitterOpacity ?? 0;

  // Deterministic PRNG dari koordinat awal agar stroke identik saat zoom/pan
  let seed = Math.abs(Math.round(samples[0].x * 31 + samples[0].y * 17)) + 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Hitung total panjang jalur untuk taper awal/akhir yang halus
  const cumDist: number[] = [0];
  for (let i = 1; i < samples.length; i++) {
    cumDist.push(
      cumDist[i - 1] + Math.hypot(samples[i].x - samples[i - 1].x, samples[i].y - samples[i - 1].y)
    );
  }
  const totalLen = Math.max(1, cumDist[cumDist.length - 1]);

  const placeDab = (
    x: number,
    y: number,
    angle: number,
    pressure: number,
    tiltFactor: number,
    distAlong: number,
    dabIndex: number
  ) => {
    // Taper start/end
    let taperMul = 1;
    if (preset.taperStart > 0 && distAlong < preset.taperStart * 2.2) {
      taperMul *= Math.max(0.15, distAlong / (preset.taperStart * 2.2));
    }
    if (preset.taperEnd > 0 && totalLen - distAlong < preset.taperEnd * 2.2) {
      taperMul *= Math.max(0.15, (totalLen - distAlong) / (preset.taperEnd * 2.2));
    }

    const thinning = Math.max(0, Math.min(0.95, preset.thinning));
    const sizeFromPressure = 1 - thinning + thinning * pressure;
    const sizeJitterMul = 1 + (rand() - 0.5) * jitterSize * 0.7;
    const tiltWidthMul = 1 + tiltFactor * (engine === 'pencil' || engine === 'charcoal' || engine === 'pastel' ? 0.9 : 0.35);

    const dabSize = Math.max(2, baseSize * sizeFromPressure * taperMul * sizeJitterMul * tiltWidthMul);

    // Scatter & lateral jitter
    const spread = baseSize * (scatter * 0.95 + jitterLateral * 0.55);
    const perpX = -Math.sin(angle);
    const perpY = Math.cos(angle);
    const latOffset = (rand() - 0.5) * 2 * spread;
    const linOffset = (rand() - 0.5) * baseSize * scatter * 0.5;
    const px = x + perpX * latOffset + Math.cos(angle) * linOffset;
    const py = y + perpY * latOffset + Math.sin(angle) * linOffset;

    // Opacity / Flow per engine
    let baseAlpha =
      preset.minOpacity + (preset.maxOpacity - preset.minOpacity) * pressure;
    if (engine === 'watercolor') {
      baseAlpha = Math.min(0.24, Math.max(0.06, baseAlpha * flow * 0.28));
    } else if (engine === 'marker') {
      baseAlpha = Math.min(0.55, Math.max(0.18, baseAlpha * flow * 0.52));
    } else if (engine === 'pencil') {
      baseAlpha = Math.min(0.85, Math.max(0.14, baseAlpha * flow * 0.62));
    } else if (engine === 'charcoal' || engine === 'pastel') {
      baseAlpha = Math.min(0.82, Math.max(0.18, baseAlpha * flow * 0.68));
    } else if (engine === 'spray') {
      baseAlpha = Math.min(0.45, Math.max(0.08, baseAlpha * flow * 0.35));
    } else {
      // oil / gouache
      baseAlpha = Math.min(0.95, Math.max(0.25, baseAlpha * flow * 0.85));
    }

    const opJitterMul = 1 - rand() * jitterOpacity * 0.35;
    const alpha = Math.max(0.03, Math.min(1, baseAlpha * opJitterMul));

    // Rotasi stamp per karakteristik kuas
    let stampAngle = angle;
    if (engine === 'marker') {
      stampAngle = preset.chiselAngle ?? 0.61;
    } else if (engine === 'pencil' || engine === 'charcoal' || engine === 'watercolor' || engine === 'spray') {
      stampAngle = rand() * Math.PI * 2;
    } else {
      stampAngle = angle + (rand() - 0.5) * 0.18;
    }

    const sprite = sprites[dabIndex % sprites.length];
    ctx.save();
    ctx.globalAlpha = alpha;
    if (engine === 'marker') {
      ctx.globalCompositeOperation = 'multiply';
    }
    ctx.translate(px, py);
    ctx.rotate(stampAngle);
    ctx.drawImage(sprite, -dabSize * 0.5, -dabSize * 0.5, dabSize, dabSize);
    ctx.restore();
  };

  ctx.save();
  let dabIndex = 0;

  if (samples.length === 1) {
    placeDab(samples[0].x, samples[0].y, 0, samples[0].pressure, samples[0].tiltFactor, 0, 0);
    ctx.restore();
    return;
  }

  let carry = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const segLen = Math.hypot(dx, dy);
    if (segLen < 0.001) continue;

    const angle = Math.atan2(dy, dx);
    let pos = carry;
    while (pos <= segLen) {
      const t = pos / segLen;
      const x = a.x + dx * t;
      const y = a.y + dy * t;
      const pressure = a.pressure + (b.pressure - a.pressure) * t;
      const tiltFactor = a.tiltFactor + (b.tiltFactor - a.tiltFactor) * t;
      placeDab(x, y, angle, pressure, tiltFactor, cumDist[i - 1] + pos, dabIndex++);
      pos += stepDist;
    }
    carry = pos - segLen;
  }

  ctx.restore();
}

/**
 * Menggambar stroke kuas menggunakan multi-engine renderer:
 * - Ink / Monoline / Eraser -> `perfect-freehand` poligon vektor tajam
 * - Sumi-e -> `perfect-freehand` + goresan dry-brush bristles di tepi
 * - Pencil / Charcoal / Pastel / Watercolor / Oil / Gouache / Marker / Spray -> Stamp & Grain Engine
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

  const samples = normalizeRawPoints(rawPoints, pressureMode);
  const engine: BrushEngineKind = preset.isEraser ? 'ink' : (preset.engine ?? 'ink');

  if (engine !== 'ink' && engine !== 'sumie') {
    renderStampStroke(ctx, samples, preset, color, engine);
    return;
  }

  let avgTiltBoost = 0;
  const inputPts = samples.map((s) => {
    avgTiltBoost += s.tiltFactor;
    return [s.x, s.y, s.pressure];
  });
  avgTiltBoost = samples.length > 0 ? avgTiltBoost / samples.length : 0;

  const outline = getStroke(inputPts, {
    size: preset.size * (1 + avgTiltBoost * 0.5),
    thinning: preset.thinning,
    smoothing: 0.62,
    streamline: preset.streamline,
    easing: (t) => t * (2 - t),
    simulatePressure: false,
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

  // Sumi-e dry-brush bristle streaks di tepi goresan
  if (engine === 'sumie' && !preset.isEraser && samples.length > 2) {
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';
    for (let b = -2; b <= 2; b++) {
      if (b === 0) continue;
      ctx.globalAlpha = preset.maxOpacity * (0.22 + (2 - Math.abs(b)) * 0.08);
      ctx.lineWidth = Math.max(0.8, preset.size * 0.09);
      ctx.beginPath();
      for (let i = 1; i < samples.length; i++) {
        const p0 = samples[i - 1];
        const p1 = samples[i];
        const ang = Math.atan2(p1.y - p0.y, p1.x - p0.x) + Math.PI * 0.5;
        const offset = b * preset.size * 0.14 * (0.4 + p1.pressure * 0.6);
        const ox = Math.cos(ang) * offset;
        const oy = Math.sin(ang) * offset;
        if (i === 1) ctx.moveTo(p0.x + ox, p0.y + oy);
        ctx.lineTo(p1.x + ox, p1.y + oy);
      }
      ctx.stroke();
    }
  }

  // Render scatter / spray particles jika preset memiliki scatter atau jitterLateral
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
