import { getStroke } from 'perfect-freehand';
import { deriveStrokeSeed, mulberry32, pickMipmapSprite } from './brushMipmap';
import { computeStylusTilt } from './desktopInput';
import {
  PROCEDURAL_FLOWERS,
  applyImpastoReliefToBuffer,
  applyInkBleedToBuffer,
  applyPencilGraphiteToothToBuffer,
  applyWatercolorCapillaryToBuffer,
  applyWorldGrainToBuffer,
  drawProceduralFlower,
  getBrushStampSprite,
  getProceduralBrushPattern,
  shiftHexColor,
  type StampShapeKind
} from './proceduralAssets';
import procraftSetsData from './procraftBrushes.json';
import { getWasmCore } from './wasmBridge';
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

// Reusable offscreen stroke buffer untuk World-Space Grain & bebas-overlap Marker
let strokeBufCanvas: HTMLCanvasElement | null = null;
let strokeBufCtx: CanvasRenderingContext2D | null = null;

function getStrokeBuffer(w: number, h: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} | null {
  if (!strokeBufCanvas) {
    strokeBufCanvas = document.createElement('canvas');
    strokeBufCtx = strokeBufCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (!strokeBufCtx) return null;
  const maxBuf = typeof window !== 'undefined' && window.innerWidth < 900 ? 1024 : 2048;
  const cw = Math.max(1, Math.min(maxBuf, Math.ceil(w)));
  const ch = Math.max(1, Math.min(maxBuf, Math.ceil(h)));
  if (strokeBufCanvas.width !== cw || strokeBufCanvas.height !== ch) {
    strokeBufCanvas.width = cw;
    strokeBufCanvas.height = ch;
  } else {
    strokeBufCtx.clearRect(0, 0, cw, ch);
  }
  return { canvas: strokeBufCanvas, ctx: strokeBufCtx };
}

function inferEngineForSet(setName: string, b: BrushPreset): BrushEngineKind {
  if (b.engine) return b.engine;
  const n = b.name.toLowerCase();

  if (n.includes('hair') || n.includes('stubble') || n.includes('bristle')) return 'oil';
  if (
    n.includes('smoke') ||
    n.includes('cloud') ||
    n.includes('mist') ||
    n.includes('snow') ||
    n.includes('rain') ||
    n.includes('spray') ||
    n.includes('flare') ||
    n.includes('bokeh') ||
    n.includes('nebula')
  )
    return 'spray';
  if (n.includes('lightpen')) return 'ink';
  if (
    n.includes('water') ||
    n.includes('ocean') ||
    n.includes('wash') ||
    n.includes('glaze') ||
    n.includes('blotch')
  )
    return 'watercolor';
  if (n.includes('bamboo') || n.includes('twig') || n.includes('reed') || n.includes('grass'))
    return 'sumie';
  if (n.includes('clay')) return 'gouache';
  if (
    n.includes('charcoal') ||
    n.includes('ash') ||
    n.includes('stone') ||
    n.includes('concrete') ||
    n.includes('rusted') ||
    n.includes('grit') ||
    n.includes('noise') ||
    n.includes('skin') ||
    n.includes('chalk') ||
    n.includes('shale')
  )
    return 'charcoal';
  if (n.includes('marker')) return 'marker';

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
      if (n.includes('pastel')) return 'pastel';
      if (n.includes('crayon')) return 'charcoal';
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

function inferShapeForBrush(
  preset: BrushPreset,
  engine: Exclude<BrushEngineKind, 'ink' | 'sumie'>
): StampShapeKind {
  const n = preset.name.toLowerCase();
  if (n.includes('leaf') || n.includes('fern') || n.includes('birch') || n.includes('flower'))
    return 'leaf';
  if (n.includes('star') || n.includes('spark') || n.includes('glimmer') || n.includes('crystal'))
    return 'star';
  if (n.includes('bokeh') || n.includes('bubble') || n.includes('flare')) return 'bokeh';
  if (n.includes('halftone') || n.includes('newsprint') || n.includes('grid') || n.includes('decimal'))
    return 'halftone';
  if (n.includes('splat') || n.includes('splash') || n.includes('flick') || n.includes('drip'))
    return 'splatter';
  if (n.includes('cloud') || n.includes('smoke') || n.includes('fog') || n.includes('nebula'))
    return 'cloud';
  if (n.includes('mosaic') || n.includes('cube') || n.includes('polygon') || n.includes('victorian'))
    return 'mosaic';
  if (n.includes('crack') || n.includes('bark') || n.includes('concrete') || n.includes('stone'))
    return 'crack';
  return engine;
}

export const PROCRAFT_SETS: ProcraftBrushSet[] = (procraftSetsData as unknown as ProcraftBrushSet[]).map(
  (set) => ({
    name: set.name,
    brushes: set.brushes.map((b) => {
      const engine = inferEngineForSet(set.name, b);
      const isPainterly =
        engine === 'oil' || engine === 'watercolor' || engine === 'pastel' || engine === 'gouache';
      const hasGrain =
        engine === 'pencil' || engine === 'charcoal' || engine === 'pastel' || engine === 'watercolor';
      const ln = b.name.toLowerCase();
      const hasBleed =
        (engine === 'ink' || engine === 'sumie') &&
        (ln.includes('bleed') ||
          ln.includes('dry ink') ||
          ln.includes('blotch') ||
          ln.includes('treacle') ||
          b.textureUrl === 'grit');
      const isCalligraphic =
        (engine === 'ink' || engine === 'sumie') &&
        (set.name === 'Calligraphy' ||
          set.name === 'Lettering' ||
          ln.includes('script') ||
          ln.includes('caslon') ||
          ln.includes('studio') ||
          ln.includes('copper') ||
          ln.includes('tundra') ||
          ln.includes('brush pen'));
      return {
        ...b,
        engine,
        grainDepth: b.grainDepth ?? (hasGrain ? (engine === 'watercolor' ? 0.32 : 0.58) : 0),
        wetMix: b.wetMix ?? (engine === 'oil' ? 0.28 : engine === 'watercolor' ? 0.22 : 0),
        inkBleed: b.inkBleed ?? (hasBleed ? 0.65 : 0),
        nibAngle: b.nibAngle ?? (isCalligraphic ? 0.66 : 0),
        nibFlatness: b.nibFlatness ?? (isCalligraphic ? 0.42 : 0),
        hueJitter: b.hueJitter ?? (isPainterly ? 6 : 0),
        brightnessJitter: b.brightnessJitter ?? (isPainterly ? 0.06 : 0),
        dualEngine:
          b.dualEngine ??
          (b.textureUrl && (engine === 'gouache' || engine === 'oil' || engine === 'pastel')
            ? 'charcoal'
            : undefined)
      };
    })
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
    streamline: 0.52,
    nibAngle: 0.66,
    nibFlatness: 0.36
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
    grainDepth: 0.62,
    pressureCurve: [0, 0.38, 1],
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
    streamline: 0.58,
    inkBleed: 0.45
  },
  acrylic: {
    id: 'acrylic',
    name: 'Acrylic Dab',
    engine: 'oil',
    dualEngine: 'charcoal',
    size: 24,
    thinning: 0.55,
    taperStart: 10,
    taperEnd: 16,
    velocityScale: 2.4,
    minOpacity: 0.68,
    maxOpacity: 0.95,
    streamline: 0.48,
    spacing: 0.18,
    wetMix: 0.3,
    hueJitter: 7,
    brightnessJitter: 0.06,
    textureUrl: 'acrylic'
  },
  grit: {
    id: 'grit',
    name: 'Acrylic Grit',
    engine: 'gouache',
    dualEngine: 'charcoal',
    size: 22,
    thinning: 0.45,
    taperStart: 8,
    taperEnd: 14,
    velocityScale: 2.5,
    minOpacity: 0.65,
    maxOpacity: 0.94,
    streamline: 0.42,
    spacing: 0.17,
    grainDepth: 0.35,
    hueJitter: 5,
    brightnessJitter: 0.05,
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
    grainDepth: 0.68,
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
    maxOpacity: 0.46,
    streamline: 0.55,
    spacing: 0.22,
    flow: 0.48,
    grainDepth: 0.34,
    wetMix: 0.24,
    hueJitter: 6,
    brightnessJitter: 0.05,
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

function evalPressureCurve(p: number, curve?: [number, number, number]): number {
  if (!curve) return p;
  const [p0, pMid, p1] = curve;
  const t = Math.max(0, Math.min(1, p));
  return (1 - t) * (1 - t) * p0 + 2 * (1 - t) * t * pMid + t * t * p1;
}

function normalizeRawPoints(
  rawPoints: RawInputPoint[],
  pressureMode: ThumbSettings['pressureMode'],
  curve?: [number, number, number]
): NormalizedSample[] {
  const n = rawPoints.length;
  if (n === 0) return [];

  const wasm = getWasmCore();
  if (wasm && typeof wasm.normalize_stroke_samples_wasm === 'function') {
    const alloc = wasm.alloc_input_float_buf ?? wasm.alloc_float_buf;
    const inPtr = alloc(n * 12);
    const outPtr = inPtr + n * 9 * 4;
    const inView = new Float32Array(wasm.memory.buffer, inPtr, n * 9);
    for (let i = 0; i < n; i++) {
      const p = rawPoints[i];
      const b = i * 9;
      inView[b] = p.x;
      inView[b + 1] = p.y;
      inView[b + 2] = p.timeStamp;
      inView[b + 3] = p.pressure;
      inView[b + 4] = p.width;
      inView[b + 5] = p.height;
      inView[b + 6] = p.pointerType === 'pen' ? 1 : 0;
      inView[b + 7] = p.tiltX ?? 0;
      inView[b + 8] = p.tiltY ?? 0;
    }
    const modeInt = pressureMode === 'area' ? 2 : pressureMode === 'velocity' ? 1 : 0;
    wasm.normalize_stroke_samples_wasm(
      inPtr,
      n,
      modeInt,
      curve ? 1 : 0,
      curve ? curve[0] : 0,
      curve ? curve[1] : 0.5,
      curve ? curve[2] : 1,
      outPtr
    );
    const outView = new Float32Array(wasm.memory.buffer, outPtr, n * 3);
    const out: NormalizedSample[] = new Array(n);
    for (let i = 0; i < n; i++) {
      const p = rawPoints[i];
      const ob = i * 3;
      out[i] = {
        x: p.x,
        y: p.y,
        pressure: outView[ob],
        tiltFactor: outView[ob + 1],
        tiltAngle: outView[ob + 2]
      };
    }
    return out;
  }

  const hasPenPointer = rawPoints.some((p) => p.pointerType === 'pen');
  const hasStylusPressure =
    hasPenPointer || rawPoints.some((p) => p.pressure > 0 && Math.abs(p.pressure - 0.5) > 0.01);
  const hasAreaData = !hasPenPointer && rawPoints.some((p) => p.width > 1.5 || p.height > 1.5);
  const useArea = pressureMode === 'area' && hasAreaData;

  const out: NormalizedSample[] = [];
  let prevTouchPressure = 0.34;
  let prevTiltAngle = 0.66;
  for (let i = 0; i < rawPoints.length; i++) {
    const p = rawPoints[i];
    let pressure = p.pressure;
    let tiltFactor = 0;
    let tiltAngle = prevTiltAngle;

    if (hasPenPointer) {
      const tilt = computeStylusTilt(p.tiltX, p.tiltY, prevTiltAngle);
      tiltFactor = tilt.tiltFactor;
      tiltAngle = tilt.azimuthRad;
      prevTiltAngle = tiltAngle;
      pressure = Math.max(0.04, Math.min(1, p.pressure * (1 + tiltFactor * 0.3)));
    } else if (useArea) {
      const area = p.width * p.height;
      const areaP = Math.max(0.08, Math.min(1, (area - 80) / 1400));
      pressure = prevTouchPressure + (areaP - prevTouchPressure) * 0.38;
      prevTouchPressure = pressure;
    } else if (!hasStylusPressure) {
      let targetP = 0.34;
      if (i > 0) {
        const prev = rawPoints[i - 1];
        const dist = Math.hypot(p.x - prev.x, p.y - prev.y);
        const dt = Math.max(4, p.timeStamp - prev.timeStamp);
        const vel = dist / dt;
        const velP = Math.max(0.16, Math.min(0.96, 0.86 - vel * 0.24));
        if (pressureMode === 'auto' && hasAreaData) {
          const areaP = Math.max(0.1, Math.min(1, (p.width * p.height - 80) / 1400));
          targetP = velP * 0.65 + areaP * 0.35;
        } else {
          targetP = velP;
        }
      }
      pressure = prevTouchPressure + (targetP - prevTouchPressure) * 0.36;
      prevTouchPressure = pressure;
    }

    pressure = evalPressureCurve(pressure, curve);
    out.push({ x: p.x, y: p.y, pressure, tiltFactor, tiltAngle });
  }
  return out;
}

function parseHexRgb(hex: string): [number, number, number] {
  let c = hex.replace('#', '');
  if (c.length === 3) c = c.split('').map((ch) => ch + ch).join('');
  if (c.length !== 6) return [30, 41, 59];
  return [
    parseInt(c.slice(0, 2), 16),
    parseInt(c.slice(2, 4), 16),
    parseInt(c.slice(4, 6), 16)
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const h = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

/**
 * Engine Stamp Interpolasi dengan:
 * - 16+ shape sprites 256x256
 * - World-Space Seamless Paper Grain (Rust WASM)
 * - Stroke-Level Offscreen Buffer (menghilangkan overlap gelap dalam 1 tarikan Marker)
 * - Real-time Wet-Paint Mixing & Smudge Pixel Pickup (Rust WASM)
 * - Dual-Brush & Hue/Brightness Jitter
 */
function renderStampStroke(
  ctx: CanvasRenderingContext2D,
  samples: NormalizedSample[],
  preset: BrushPreset,
  color: string,
  engine: Exclude<BrushEngineKind, 'ink' | 'sumie'>,
  isLast: boolean,
  renderScale = 1
): void {
  if (samples.length === 0) return;

  const shapeKind = inferShapeForBrush(preset, engine);
  const dualShape =
    preset.dualEngine && preset.dualEngine !== 'ink' && preset.dualEngine !== 'sumie'
      ? preset.dualEngine
      : null;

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
  const baseSize = Math.max(0.05, preset.size);
  const lodStepMul = renderScale < 0.6 ? Math.min(4.5, 1 / Math.max(0.22, renderScale)) : 1;
  const stepDist = Math.max(0.03, baseSize * spacingRatio * lodStepMul);
  const flow = preset.flow ?? 1;
  const scatter = preset.scatter ?? 0;
  const jitterLateral = preset.jitterLateral ?? 0;
  const jitterSize = preset.jitterSize ?? 0;
  const jitterOpacity = preset.jitterOpacity ?? 0;
  const grainDepth = renderScale < 0.5 ? 0 : (preset.grainDepth ?? 0);
  const wetMix = renderScale < 0.5 ? 0 : (preset.wetMix ?? 0);

  // Hitung bounding box stroke untuk offscreen buffer & wet-mix sampling
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of samples) {
    if (s.x < minX) minX = s.x;
    if (s.y < minY) minY = s.y;
    if (s.x > maxX) maxX = s.x;
    if (s.y > maxY) maxY = s.y;
  }
  const pad = Math.max(16, baseSize * (1.8 + scatter));
  const bx = Math.floor(minX - pad);
  const by = Math.floor(minY - pad);
  const bw = Math.max(4, Math.ceil(maxX - minX + pad * 2));
  const bh = Math.max(4, Math.ceil(maxY - minY + pad * 2));

  // Gunakan offscreen stroke buffer untuk Marker, Watercolor, Oil/Gouache (Impasto), atau kuas ber-World Grain
  const useOffscreenBuffer =
    (engine === 'marker' ||
      engine === 'watercolor' ||
      grainDepth > 0.05 ||
      (isLast && renderScale >= 0.5 && (engine === 'oil' || engine === 'gouache'))) &&
    bw <= 2048 &&
    bh <= 2048;
  const buf = useOffscreenBuffer ? getStrokeBuffer(bw, bh) : null;
  const drawCtx = buf ? buf.ctx : ctx;
  const offX = buf ? -bx : 0;
  const offY = buf ? -by : 0;

  // Wet-Mix / Smudge underlying pixel snapshot (jika target canvas bisa dibaca)
  let underPtr = 0;
  let underW = 0;
  let underH = 0;
  let underOx = 0;
  let underOy = 0;
  let outPtr = 0;
  const wasm = getWasmCore();
  const [baseR, baseG, baseB] = parseHexRgb(color);
  let carryR = baseR;
  let carryG = baseG;
  let carryB = baseB;

  if (isLast && renderScale >= 0.45 && wetMix > 0.02 && wasm && bw <= 1024 && bh <= 1024) {
    try {
      const m = ctx.getTransform();
      const sx = Math.max(0, Math.floor(bx * m.a + m.e));
      const sy = Math.max(0, Math.floor(by * m.d + m.f));
      const sw = Math.min(ctx.canvas.width - sx, Math.ceil(bw * m.a));
      const sh = Math.min(ctx.canvas.height - sy, Math.ceil(bh * m.d));
      if (sw > 4 && sh > 4 && sw <= 1024 && sh <= 1024) {
        const snap = ctx.getImageData(sx, sy, sw, sh);
        underPtr = wasm.alloc_pixel_buf(snap.data.length);
        new Uint8ClampedArray(wasm.memory.buffer, underPtr, snap.data.length).set(snap.data);
        outPtr = wasm.alloc_float_buf(4);
        underW = sw;
        underH = sh;
        underOx = sx;
        underOy = sy;
      }
    } catch {
      underPtr = 0;
    }
  }

  // Deterministic Mulberry32 PRNG from stroke seed
  const rand = mulberry32(deriveStrokeSeed(samples));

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
    tiltAngle: number,
    distAlong: number,
    dabIndex: number
  ) => {
    let taperMul = 1;
    if (preset.taperStart > 0 && distAlong < preset.taperStart * 2.2) {
      const t = Math.max(0.1, distAlong / (preset.taperStart * 2.2));
      taperMul *= 1 - (1 - t) * (1 - t);
    }
    if (preset.taperEnd > 0 && totalLen > 6 && totalLen - distAlong < preset.taperEnd * 2.2) {
      const t = Math.max(0.06, (totalLen - distAlong) / (preset.taperEnd * 2.2));
      taperMul *= 1 - (1 - t) * (1 - t);
    }

    const thinning = Math.max(0, Math.min(0.95, preset.thinning));
    const sizeFromPressure = 1 - thinning + thinning * pressure;
    const sizeJitterMul = 1 + (rand() - 0.5) * jitterSize * 0.7;
    const tiltWidthMul =
      1 +
      tiltFactor *
        (engine === 'pencil' || engine === 'charcoal' || engine === 'pastel' ? 0.9 : 0.35);

    const dabSize = Math.max(
      0.05,
      baseSize * sizeFromPressure * taperMul * sizeJitterMul * tiltWidthMul
    );

    const spreadScale = Math.min(1, totalLen / Math.max(6, baseSize * 0.6));
    const spread = baseSize * (scatter * 0.85 + jitterLateral * 0.45) * spreadScale;
    const perpX = -Math.sin(angle);
    const perpY = Math.cos(angle);
    const latOffset = (rand() - 0.5) * 2 * spread;
    const linOffset = (rand() - 0.5) * baseSize * scatter * 0.38 * spreadScale;
    const px = x + perpX * latOffset + Math.cos(angle) * linOffset;
    const py = y + perpY * latOffset + Math.sin(angle) * linOffset;

    // 2026 Dwell Pigment Pooling: holding/slow strokes deepen saturation slightly
    const dwellPool = 1 + Math.max(0, 0.8 - pressure) * 0.08;
    let baseAlpha = (preset.minOpacity + (preset.maxOpacity - preset.minOpacity) * pressure) * dwellPool;
    if (engine === 'watercolor') {
      baseAlpha = Math.min(0.28, Math.max(0.08, baseAlpha * flow * 0.34));
    } else if (engine === 'marker') {
      baseAlpha = Math.min(0.75, Math.max(0.25, baseAlpha * flow * 0.72));
    } else if (engine === 'pencil') {
      baseAlpha = Math.min(0.86, Math.max(0.16, baseAlpha * flow * 0.65));
    } else if (engine === 'charcoal' || engine === 'pastel') {
      baseAlpha = Math.min(0.84, Math.max(0.18, baseAlpha * flow * 0.7));
    } else if (engine === 'spray') {
      baseAlpha = Math.min(0.45, Math.max(0.08, baseAlpha * flow * 0.35));
    } else {
      baseAlpha = Math.min(0.95, Math.max(0.25, baseAlpha * flow * 0.86));
    }

    const opJitterMul = 1 - rand() * jitterOpacity * 0.35;
    const alpha = Math.max(0.03, Math.min(1, baseAlpha * opJitterMul));

    // Wet-Mix / Smudge color pickup dari piksel di bawah kuas via Rust WASM
    let dabColor = color;
    if (underPtr && wasm && dabIndex % 2 === 0) {
      const m = ctx.getTransform();
      const ux = Math.round(px * m.a + m.e) - underOx;
      const uy = Math.round(py * m.d + m.f) - underOy;
      const ok = wasm.wet_mix_sample_rgba(
        underPtr,
        underW,
        underH,
        ux,
        uy,
        Math.max(2, Math.round(dabSize * 0.3)),
        outPtr
      );
      if (ok) {
        const res = new Float32Array(wasm.memory.buffer, outPtr, 4);
        const underAlpha = Math.min(1, res[3]);
        if (underAlpha > 0.05) {
          const mix = wetMix * underAlpha;
          // 2026 Linear-Space Kubelka-Munk Subtractive Pigment Mixing (sRGB <-> Linear + [0.001, 0.999] clamp)
          const srgbToLin = (u: number): number =>
            u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4);
          const linToSrgb = (l: number): number =>
            l <= 0.0031308 ? 12.92 * l : 1.055 * Math.pow(l, 1 / 2.4) - 0.055;
          const kmMix = (c1: number, c2: number): number => {
            const r1 = Math.max(0.001, Math.min(0.999, srgbToLin(c1 / 255)));
            const r2 = Math.max(0.001, Math.min(0.999, srgbToLin(c2 / 255)));
            const ks1 = ((1 - r1) * (1 - r1)) / (2 * r1);
            const ks2 = ((1 - r2) * (1 - r2)) / (2 * r2);
            const ks = ks1 * (1 - mix) + ks2 * mix;
            const rOut = 1 + ks - Math.sqrt(ks * ks + 2 * ks);
            return Math.max(0, Math.min(255, linToSrgb(Math.max(0, Math.min(1, rOut))) * 255));
          };
          carryR = kmMix(carryR, res[0]);
          carryG = kmMix(carryG, res[1]);
          carryB = kmMix(carryB, res[2]);
        }
      }
      dabColor = rgbToHex(carryR, carryG, carryB);
    }

    // Hue & Brightness Jitter per-stamp
    const dHue = preset.hueJitter ? (rand() - 0.5) * 2 * preset.hueJitter : 0;
    const dLight = preset.brightnessJitter ? (rand() - 0.5) * 2 * preset.brightnessJitter : 0;
    if (Math.abs(dHue) > 0.5 || Math.abs(dLight) > 0.005) {
      dabColor = shiftHexColor(dabColor, dHue, dLight);
    }

    let stampAngle = angle;
    if (engine === 'marker') {
      stampAngle = preset.chiselAngle ?? 0.61;
    } else if (
      engine === 'pencil' ||
      engine === 'charcoal' ||
      engine === 'watercolor' ||
      engine === 'spray'
    ) {
      stampAngle = rand() * Math.PI * 2;
    } else {
      stampAngle = angle + (rand() - 0.5) * 0.18;
    }

    const sprite = pickMipmapSprite(getBrushStampSprite(shapeKind, dabColor, dabIndex % 3), dabSize);
    drawCtx.save();
    drawCtx.globalAlpha = alpha;
    drawCtx.translate(px + offX, py + offY);
    if (engine === 'pencil' && tiltFactor >= 0.25) {
      // Anisotropic side-of-the-lead tilt shading aligned with stylus azimuth
      drawCtx.rotate(tiltAngle);
      drawCtx.scale(1 + tiltFactor * 1.45, Math.max(0.45, 1 - tiltFactor * 0.45));
      drawCtx.rotate(stampAngle - tiltAngle);
    } else {
      drawCtx.rotate(stampAngle);
    }
    drawCtx.drawImage(sprite, -dabSize * 0.5, -dabSize * 0.5, dabSize, dabSize);

    // Dual-Brush secondary texture pass
    if (dualShape && dabIndex % 2 === 0) {
      const dualSprite = pickMipmapSprite(
        getBrushStampSprite(dualShape, dabColor, (dabIndex + 1) % 3),
        dabSize * 0.92
      );
      drawCtx.globalAlpha = alpha * 0.42;
      drawCtx.rotate(0.7);
      drawCtx.drawImage(
        dualSprite,
        -dabSize * 0.46,
        -dabSize * 0.46,
        dabSize * 0.92,
        dabSize * 0.92
      );
    }
    drawCtx.restore();
  };

  drawCtx.save();
  let dabIndex = 0;

  if (samples.length === 1) {
    placeDab(
      samples[0].x,
      samples[0].y,
      0,
      samples[0].pressure,
      samples[0].tiltFactor,
      samples[0].tiltAngle,
      0,
      0
    );
  } else {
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
        const tiltAngle = a.tiltAngle + (b.tiltAngle - a.tiltAngle) * t;
        placeDab(x, y, angle, pressure, tiltFactor, tiltAngle, cumDist[i - 1] + pos, dabIndex++);
        pos += stepDist;
      }
      carry = pos - segLen;
    }
  }
  drawCtx.restore();

  if (buf) {
    if (isLast) {
      if (engine === 'pencil' && grainDepth > 0.05) {
        const avgP =
          samples.reduce((acc, s) => acc + s.pressure, 0) / Math.max(1, samples.length);
        applyPencilGraphiteToothToBuffer(buf.ctx, bx, by, grainDepth, avgP);
      } else if (grainDepth > 0.05) {
        applyWorldGrainToBuffer(buf.ctx, bx, by, grainDepth);
      }
      if (engine === 'watercolor') {
        applyWatercolorCapillaryToBuffer(buf.ctx, 0.72);
      } else if (engine === 'oil' || engine === 'gouache') {
        applyImpastoReliefToBuffer(buf.ctx, engine === 'oil' ? 0.68 : 0.45);
      }
    }
    ctx.save();
    if (engine === 'marker') {
      ctx.globalCompositeOperation = 'multiply';
      ctx.globalAlpha = Math.min(0.88, preset.maxOpacity);
    } else if (engine === 'watercolor') {
      ctx.globalAlpha = Math.min(0.82, Math.max(0.25, preset.maxOpacity));
    } else {
      ctx.globalAlpha = 1;
    }
    ctx.drawImage(buf.canvas, bx, by);
    ctx.restore();
  }
}

/**
 * Menggambar stroke kuas menggunakan multi-engine renderer:
 * - Ink / Monoline / Eraser -> `perfect-freehand` poligon vektor tajam
 * - Sumi-e -> `perfect-freehand` + goresan dry-brush bristles di tepi
 * - Pencil / Charcoal / Pastel / Watercolor / Oil / Gouache / Marker / Spray -> Stamp, World-Grain & Wet-Mix Engine
 */
function decimateSamplesForZoom(
  samples: NormalizedSample[],
  renderScale: number
): NormalizedSample[] {
  if (renderScale >= 0.72 || samples.length <= 16) return samples;
  const minDist = 1.6 / Math.max(0.04, renderScale);
  const minDistSq = minDist * minDist;
  const n = samples.length;
  const wasm = getWasmCore();
  if (wasm && typeof wasm.decimate_stroke_lod_wasm === 'function') {
    const alloc = wasm.alloc_input_float_buf ?? wasm.alloc_float_buf;
    const inPtr = alloc(n * 4);
    const outIdxPtr = inPtr + n * 3 * 4;
    const inView = new Float32Array(wasm.memory.buffer, inPtr, n * 3);
    for (let i = 0; i < n; i++) {
      const b = i * 3;
      inView[b] = samples[i].x;
      inView[b + 1] = samples[i].y;
      inView[b + 2] = samples[i].pressure;
    }
    const kept = wasm.decimate_stroke_lod_wasm(inPtr, n, minDistSq, outIdxPtr);
    const idxView = new Uint32Array(wasm.memory.buffer, outIdxPtr, kept);
    const out: NormalizedSample[] = new Array(kept);
    for (let i = 0; i < kept; i++) out[i] = samples[idxView[i]];
    return out;
  }
  const out: NormalizedSample[] = [samples[0]];
  let lx = samples[0].x;
  let ly = samples[0].y;
  for (let i = 1; i < n - 1; i++) {
    const dx = samples[i].x - lx;
    const dy = samples[i].y - ly;
    if (dx * dx + dy * dy >= minDistSq) {
      out.push(samples[i]);
      lx = samples[i].x;
      ly = samples[i].y;
    }
  }
  out.push(samples[n - 1]);
  return out;
}

export function renderPerfectFreehandStroke(
  ctx: CanvasRenderingContext2D,
  rawPoints: RawInputPoint[],
  preset: BrushPreset,
  color: string,
  pressureMode: ThumbSettings['pressureMode'],
  isLast: boolean,
  renderScale = 1
): void {
  if (rawPoints.length === 0) return;

  const rawSamples = normalizeRawPoints(rawPoints, pressureMode, preset.pressureCurve);
  const samples = decimateSamplesForZoom(rawSamples, renderScale);
  const engine: BrushEngineKind = preset.isEraser ? 'ink' : (preset.engine ?? 'ink');

  if (engine !== 'ink' && engine !== 'sumie') {
    renderStampStroke(ctx, samples, preset, color, engine, isLast, renderScale);
    return;
  }

  let avgTiltBoost = 0;
  const nibFlat = preset.nibFlatness ?? 0;
  const nibAng = preset.nibAngle ?? 0.66;
  const inputPts = samples.map((s, idx) => {
    avgTiltBoost += s.tiltFactor;
    let p = s.pressure;
    if (nibFlat > 0.02 && samples.length > 1) {
      const prev = samples[Math.max(0, idx - 1)];
      const next = samples[Math.min(samples.length - 1, idx + 1)];
      const strokeAng = Math.atan2(next.y - prev.y, next.x - prev.x);
      // Anisotropic nib swell: wide perpendicular to nib edge, thin parallel
      const aniso = 0.68 + nibFlat * Math.abs(Math.sin(strokeAng - nibAng));
      p = Math.max(0.05, Math.min(1, p * aniso));
    }
    return [s.x, s.y, p];
  });
  avgTiltBoost = samples.length > 0 ? avgTiltBoost / samples.length : 0;

  // Anti-Overshoot Wiggle Detection: when user presses, holds & wiggles rapidly,
  // reduce streamline so perfect-freehand hugs the tip instead of rubber-banding/flinging
  let reversals = 0;
  for (let i = 2; i < samples.length; i++) {
    const ax = samples[i - 1].x - samples[i - 2].x;
    const ay = samples[i - 1].y - samples[i - 2].y;
    const bx = samples[i].x - samples[i - 1].x;
    const by = samples[i].y - samples[i - 1].y;
    if (ax * bx + ay * by < -0.5) reversals++;
  }
  const effectiveStreamline = reversals >= 2 ? Math.min(preset.streamline, 0.22) : preset.streamline;

  const outline = getStroke(inputPts, {
    size: preset.size * (1 + avgTiltBoost * 0.45),
    thinning: nibFlat > 0.02 ? Math.max(0.35, preset.thinning) : preset.thinning,
    smoothing: reversals >= 2 ? 0.45 : 0.62,
    streamline: effectiveStreamline,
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

  const bleedAmt = !isLast || preset.isEraser ? 0 : (preset.inkBleed ?? 0);
  let bx = 0;
  let by = 0;
  let inkBuf: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null = null;
  if (bleedAmt > 0.02) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [ox, oy] of outline) {
      if (ox < minX) minX = ox;
      if (oy < minY) minY = oy;
      if (ox > maxX) maxX = ox;
      if (oy > maxY) maxY = oy;
    }
    const pad = Math.max(10, preset.size);
    bx = Math.floor(minX - pad);
    by = Math.floor(minY - pad);
    const bw = Math.ceil(maxX - minX + pad * 2);
    const bh = Math.ceil(maxY - minY + pad * 2);
    if (bw <= 2048 && bh <= 2048) {
      inkBuf = getStrokeBuffer(bw, bh);
    }
  }

  const target = inkBuf ? inkBuf.ctx : ctx;
  target.save();
  if (inkBuf) {
    target.translate(-bx, -by);
  }
  if (preset.isEraser) {
    target.globalCompositeOperation = 'destination-out';
    target.fillStyle = '#000000';
  } else if (preset.textureUrl === 'acrylic' || preset.textureUrl === 'grit') {
    target.fillStyle = getProceduralBrushPattern(target, preset.textureUrl, color) ?? color;
  } else {
    target.fillStyle = color;
  }
  target.globalAlpha = preset.maxOpacity;

  target.beginPath();
  const len = outline.length;
  let [x0, y0] = outline[0];
  let [x1, y1] = outline[1] ?? outline[0];
  target.moveTo(x0, y0);

  for (let i = 1; i < len; i++) {
    [x0, y0] = outline[i];
    [x1, y1] = outline[(i + 1) % len];
    target.quadraticCurveTo(x0, y0, (x0 + x1) * 0.5, (y0 + y1) * 0.5);
  }

  target.closePath();
  target.fill();

  if (engine === 'sumie' && !preset.isEraser && samples.length > 2) {
    target.strokeStyle = color;
    target.lineCap = 'round';
    for (let b = -2; b <= 2; b++) {
      if (b === 0) continue;
      target.globalAlpha = preset.maxOpacity * (0.22 + (2 - Math.abs(b)) * 0.08);
      target.lineWidth = Math.max(0.8, preset.size * 0.09);
      target.beginPath();
      for (let i = 1; i < samples.length; i++) {
        const p0 = samples[i - 1];
        const p1 = samples[i];
        const ang = Math.atan2(p1.y - p0.y, p1.x - p0.x) + Math.PI * 0.5;
        const offset = b * preset.size * 0.14 * (0.4 + p1.pressure * 0.6);
        const ox = Math.cos(ang) * offset;
        const oy = Math.sin(ang) * offset;
        if (i === 1) target.moveTo(p0.x + ox, p0.y + oy);
        target.lineTo(p1.x + ox, p1.y + oy);
      }
      target.stroke();
    }
  }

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
        target.globalAlpha = preset.maxOpacity * (0.25 + rand() * 0.55);
        target.beginPath();
        target.arc(rp.x + Math.cos(ang) * dist, rp.y + Math.sin(ang) * dist, r, 0, Math.PI * 2);
        target.fill();
      }
    }
  }

  target.restore();

  if (inkBuf) {
    applyInkBleedToBuffer(inkBuf.ctx, bx, by, bleedAmt);
    ctx.save();
    ctx.drawImage(inkBuf.canvas, bx, by);
    ctx.restore();
  }
}
