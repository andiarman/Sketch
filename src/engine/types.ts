export type BrushId = string;

export type BrushEngineKind =
  | 'ink'
  | 'pencil'
  | 'charcoal'
  | 'pastel'
  | 'watercolor'
  | 'oil'
  | 'gouache'
  | 'marker'
  | 'spray'
  | 'sumie';

export interface BrushPreset {
  id: BrushId;
  name: string;
  engine?: BrushEngineKind;
  size: number;
  thinning: number;
  taperStart: number;
  taperEnd: number;
  velocityScale: number;
  minOpacity: number;
  maxOpacity: number;
  streamline: number;
  scatter?: number;
  jitterLateral?: number;
  jitterSize?: number;
  jitterOpacity?: number;
  flow?: number;
  spacing?: number;
  bristles?: number;
  grainDepth?: number;
  wetEdges?: boolean;
  wetMix?: number;
  hueJitter?: number;
  brightnessJitter?: number;
  dualEngine?: BrushEngineKind;
  pressureCurve?: [number, number, number];
  chiselAngle?: number;
  nibAngle?: number;
  nibFlatness?: number;
  inkBleed?: number;
  previewSize?: number;
  previewPressureMin?: number;
  previewPressureScale?: number;
  textureUrl?: string;
  grainScale?: number;
  impastoDepth?: number;
  capillaryStrength?: number;
  stampMode?: 'standard' | 'procedural' | 'ribbon';
  stampAssetId?: string;
  isFlower?: boolean;
  isEraser?: boolean;
}

export interface RawInputPoint {
  x: number;
  y: number;
  timeStamp: number;
  pressure: number;
  width: number;
  height: number;
  pointerType?: string;
  tiltX?: number;
  tiltY?: number;
}

export interface StrokePoint {
  x: number;
  y: number;
  timeStamp: number;
  pressure: number;
  radius: number;
  opacity: number;
}

export type ThumbOffsetMode = 'off' | 'right' | 'left' | 'custom';

export interface ThumbSettings {
  offsetMode: ThumbOffsetMode;
  offsetX: number;
  offsetY: number;
  showCrosshair: boolean;
  stabilization: number; // 0..1 (maps to One-Euro fc_min)
  pressureMode: 'auto' | 'velocity' | 'area';
  autoHideUi: boolean;
}

export type BlendMode =
  | 'source-over'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'color-dodge'
  | 'color-burn'
  | 'hard-light'
  | 'soft-light'
  | 'difference'
  | 'exclusion'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity';

export interface VectorBBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface VectorStrokeItem {
  kind: 'stroke' | 'text';
  bbox: VectorBBox;
  preset?: BrushPreset;
  color: string;
  points?: RawInputPoint[];
  seed?: number;
  paperGrain?: PaperGrainKind;
  flowerId?: string;
  text?: string;
  fontSize?: number;
  x?: number;
  y?: number;
}

export interface LayerItem {
  id: string;
  name: string;
  ownerId?: string;
  ownerName?: string;
  visible: boolean;
  alphaLock: boolean;
  clippingMask?: boolean;
  isReference?: boolean;
  frameHold?: number;
  animRole?: AnimFrameRole;
  opacity: number;
  blendMode: BlendMode;
  vectors: VectorStrokeItem[];
  tiles: Map<string, HTMLCanvasElement>;
}

export interface CanvasTransform {
  scale: number;
  tx: number;
  ty: number;
}

export type GuideMode = 'none' | 'grid2d' | 'isometric';
export type SymmetryMode = 'none' | 'vertical' | 'horizontal' | 'quad' | 'radial6' | 'radial8' | 'radial12';
export type PaperGrainKind = 'none' | 'sketch' | 'coldpress' | 'kraft';
export type CanvasMode = 'infinity' | 'fixed' | 'animation' | 'sketch3d';
export type AnimPlayMode = 'loop' | 'ping-pong' | 'one-shot';
export type AnimFrameRole = 'frame' | 'background' | 'foreground';

export interface RecordedStroke {
  brushId: BrushId;
  size: number;
  color: string;
  flowerUrl?: string;
  points: RawInputPoint[];
  symmetry: SymmetryMode;
}
