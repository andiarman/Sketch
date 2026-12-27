export type BrushId = string;

export interface BrushPreset {
  id: BrushId;
  name: string;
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
  previewSize?: number;
  previewPressureMin?: number;
  previewPressureScale?: number;
  textureUrl?: string;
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

export type BlendMode = 'source-over' | 'multiply' | 'screen' | 'overlay';

export interface LayerItem {
  id: string;
  name: string;
  visible: boolean;
  alphaLock: boolean;
  opacity: number;
  blendMode: BlendMode;
  tiles: Map<string, HTMLCanvasElement>;
}

export interface CanvasTransform {
  scale: number;
  tx: number;
  ty: number;
}

export type GuideMode = 'none' | 'grid2d' | 'isometric';
export type SymmetryMode = 'none' | 'vertical' | 'horizontal' | 'quad';

export interface RecordedStroke {
  brushId: BrushId;
  size: number;
  color: string;
  flowerUrl?: string;
  points: RawInputPoint[];
  symmetry: SymmetryMode;
}
