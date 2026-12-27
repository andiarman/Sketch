import { computeStrokePoints } from './pressure';
import { renderFlowerStroke, renderPerfectFreehandStroke } from './strokeRenderer';
import type { BrushPreset, RawInputPoint } from './types';

/**
 * Porting langsung dari `procraft_engine::preview` (crates/engine/src/preview.rs):
 * Menghasilkan gelombang S-curve dengan 36 sampel tekanan identik dengan Brush Library ProCraft.
 */
const PROCRAFT_CANVAS_W = 1060.0;
const PROCRAFT_CANVAS_H = 324.0;
const SAMPLES = 36;
const STEP_MS = 1000.0 / 240.0;
const LINE_START_X = 122.06892;
const LINE_START_Y = 133.71185;
const LINE_LENGTH = 810.0;
const LINE_SLOPE_RAD = (6.000014 * Math.PI) / 180.0;
const SWING = 60.00541;
const SWING_PHASE = Math.PI / 3;
const SWING_TURN = 3.7591707;
const PRESSURE_GAIN = 2.04;

const SWELL = [
  0.1059249, 0.1359825, 0.172023, 0.2144414, 0.2634203, 0.3188661, 0.3803522, 0.4470768,
  0.5178415, 0.591058, 0.664786, 0.7368043, 0.8047129, 0.8660606, 0.9184895, 0.9598836,
  0.9885111, 1.0031434, 1.0031434, 0.9885111, 0.9598836, 0.9184895, 0.8660606, 0.8047129,
  0.7368043, 0.664786, 0.591058, 0.5178415, 0.4470768, 0.3803522, 0.3188661, 0.2634203,
  0.2144414, 0.172023, 0.1359825, 0.1059249
];

function along(t: number): { x: number; y: number } {
  const sin = Math.sin(LINE_SLOPE_RAD);
  const cos = Math.cos(LINE_SLOPE_RAD);
  const forward = LINE_LENGTH * t;
  const across = SWING * Math.sin(SWING_PHASE + SWING_TURN * t);
  return {
    x: LINE_START_X + cos * forward - sin * across,
    y: LINE_START_Y + sin * forward + cos * across
  };
}

export function renderProcraftBrushPreview(
  canvas: HTMLCanvasElement,
  preset: BrushPreset,
  color: string,
  flowerId = 'cherry'
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const scaleX = w / PROCRAFT_CANVAS_W;
  const scaleY = h / PROCRAFT_CANVAS_H;
  const pMin = preset.previewPressureMin ?? 0.12;
  const pScale = preset.previewPressureScale ?? 0.45;

  const rawPoints: RawInputPoint[] = [];
  for (let i = 0; i < SAMPLES; i++) {
    const t = i / (SAMPLES - 1);
    const pt = along(t);
    const pressure = Math.max(0.05, Math.min(1, pMin + PRESSURE_GAIN * pScale * SWELL[i]));
    rawPoints.push({
      x: pt.x * scaleX,
      y: pt.y * scaleY,
      timeStamp: i * STEP_MS,
      pressure,
      width: 1,
      height: 1
    });
  }

  const previewDiameter = Math.max(4, Math.min(h * 0.42, (preset.size / 48) * (h * 0.55) + 4));
  const scaledPreset: BrushPreset = {
    ...preset,
    size: previewDiameter,
    taperStart: Math.min(18, preset.taperStart * 0.6),
    taperEnd: Math.min(24, preset.taperEnd * 0.6)
  };

  if (scaledPreset.isFlower) {
    const pts = computeStrokePoints(rawPoints, scaledPreset, 'velocity');
    renderFlowerStroke(ctx, pts, flowerId);
  } else {
    renderPerfectFreehandStroke(
      ctx,
      rawPoints,
      scaledPreset,
      scaledPreset.isEraser ? '#94a3b8' : color,
      'area', // Gunakan tekanan SWELL persis dari preview.rs
      true
    );
  }
}
