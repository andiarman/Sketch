import type { BrushPreset, RawInputPoint, StrokePoint, ThumbSettings } from './types';
import { getWasmCore, getWasmF32View } from './wasmBridge';

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function easeOutQuad(t: number): number {
  return 1 - (1 - t) * (1 - t);
}

/**
 * Menghitung simulasi tekanan ("taste pressure") untuk jari/ibu jari tanpa stylus:
 * 1. Velocity-based: gerak cepat -> garis tipis, gerak pelan -> garis tebal.
 * 2. Contact area fusion: jika digitizer Android melaporkan width/height > 1 CSS px,
 *    luas sentuhan digabungkan dengan velocity (35% area + 65% velocity).
 * 3. Easing + smoothing antar titik + taper awal/akhir.
 */
export function computeStrokePoints(
  rawPoints: RawInputPoint[],
  preset: BrushPreset,
  pressureMode: ThumbSettings['pressureMode']
): StrokePoint[] {
  if (rawPoints.length === 0) return [];

  // 2026 Runtime Capacitive Area Probing: if digitizer reports constant/flat width*height,
  // fallback from 'auto' to pure 'velocity' so static area doesn't lock stroke dynamics.
  let effectiveMode = pressureMode;
  if (effectiveMode === 'auto' && rawPoints.length >= 4 && rawPoints[0].pointerType !== 'pen') {
    const probeLen = Math.min(15, rawPoints.length);
    let minArea = Infinity;
    let maxArea = -Infinity;
    for (let i = 0; i < probeLen; i++) {
      const a = rawPoints[i].width * rawPoints[i].height;
      if (a < minArea) minArea = a;
      if (a > maxArea) maxArea = a;
    }
    if (maxArea - minArea < 1.5) {
      effectiveMode = 'velocity';
    }
  }

  const wasm = getWasmCore();
  if (wasm && typeof wasm.compute_stroke_points_wasm === 'function') {
    const n = rawPoints.length;
    const alloc = wasm.alloc_input_float_buf ?? wasm.alloc_float_buf;
    const inPtr = alloc(n * 12);
    const outPtr = inPtr + n * 9 * 4;
    const inView = getWasmF32View(inPtr, n * 9);
    if (inView) {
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
      const modeInt = effectiveMode === 'area' ? 2 : effectiveMode === 'velocity' ? 1 : 0;
      wasm.compute_stroke_points_wasm(
        inPtr,
        n,
        modeInt,
        preset.size,
        preset.thinning,
        preset.velocityScale,
        preset.taperStart,
        preset.taperEnd,
        preset.minOpacity,
        preset.maxOpacity,
        outPtr
      );
      const outView = getWasmF32View(outPtr, n * 3);
      if (outView) {
        const out: StrokePoint[] = new Array(n);
        for (let i = 0; i < n; i++) {
          const p = rawPoints[i];
          const ob = i * 3;
          out[i] = {
            x: p.x,
            y: p.y,
            timeStamp: p.timeStamp,
            pressure: outView[ob],
            radius: outView[ob + 1],
            opacity: outView[ob + 2]
          };
        }
        return out;
      }
    }
  }

  const out: StrokePoint[] = [];
  const baseRadius = preset.size * 0.5;
  let prevPressure = 0.36;

  // Hitung panjang total lintasan untuk taperStart & taperEnd
  const cumDist: number[] = [0];
  for (let i = 1; i < rawPoints.length; i++) {
    const dx = rawPoints[i].x - rawPoints[i - 1].x;
    const dy = rawPoints[i].y - rawPoints[i - 1].y;
    cumDist.push(cumDist[i - 1] + Math.hypot(dx, dy));
  }
  const totalDist = cumDist[cumDist.length - 1];

  for (let i = 0; i < rawPoints.length; i++) {
    const p = rawPoints[i];
    let velocityPressure = 0.65;

    if (i > 0) {
      const prev = rawPoints[i - 1];
      const dist = Math.hypot(p.x - prev.x, p.y - prev.y);
      const dt = Math.max(p.timeStamp - prev.timeStamp, 1.5);
      // Kecepatan dalam px/ms (pada 240Hz dt ~ 4.16ms)
      const velocity = dist / dt;
      const normV = clamp(velocity / preset.velocityScale, 0, 1);
      // Cepat -> tekanan kecil (tipis), pelan -> tekanan besar (tebal)
      velocityPressure = 1 - easeOutQuad(normV);
    }

    // Cek apakah hardware Android Chrome melaporkan luas kontak jari
    const contactArea = p.width * p.height;
    const hasAreaData = p.width > 1.5 || p.height > 1.5;

    let rawPressure = velocityPressure;
    if (pressureMode === 'area' && hasAreaData) {
      // Luas kontak tipikal jari: ~100 - 1600 sq CSS px
      rawPressure = clamp((contactArea - 80) / 1400, 0.05, 1);
    } else if (pressureMode === 'auto' && hasAreaData) {
      const areaPressure = clamp((contactArea - 80) / 1400, 0.1, 1);
      rawPressure = velocityPressure * 0.65 + areaPressure * 0.35;
    }

    // Jika stylus asli terhubung (pointerType === 'pen' atau event.pressure bukan 0.5 default)
    if (p.pointerType === 'pen' || (p.pressure > 0 && Math.abs(p.pressure - 0.5) > 0.01)) {
      rawPressure = Math.max(0.02, p.pressure);
    }

    // Haluskan transisi tekanan agar ketebalan tidak melonjak tiba-tiba
    const smoothedPressure = prevPressure + (rawPressure - prevPressure) * 0.32;
    prevPressure = smoothedPressure;

    // Efek kemiringan stylus (tilt shading) untuk pen tablet / Apple Pencil
    const tiltDeg = p.pointerType === 'pen' ? Math.hypot(p.tiltX ?? 0, p.tiltY ?? 0) : 0;
    const tiltBoost = Math.min(1, tiltDeg / 65);

    // Rumus radius variabel (clamped untuk mencegah lonjakan saat tekan-tahan-goyang)
    let radius = baseRadius * (0.5 + (smoothedPressure - 0.5) * preset.thinning * 1.4) * (1 + tiltBoost * 0.55);
    radius = clamp(radius, 0.45, Math.max(1.5, baseRadius * 1.65));

    // Taper awal & akhir agar ujung goresan meruncing
    const dStart = cumDist[i];
    const dEnd = totalDist - cumDist[i];

    if (preset.taperStart > 0 && dStart < preset.taperStart) {
      const t = clamp(dStart / preset.taperStart, 0.08, 1);
      radius *= easeOutQuad(t);
    }
    if (preset.taperEnd > 0 && totalDist > 6 && dEnd < preset.taperEnd) {
      const t = clamp(dEnd / preset.taperEnd, 0.05, 1);
      radius *= easeOutQuad(t);
    }

    const opacity =
      preset.minOpacity + (preset.maxOpacity - preset.minOpacity) * smoothedPressure;

    out.push({
      x: p.x,
      y: p.y,
      timeStamp: p.timeStamp,
      pressure: smoothedPressure,
      radius,
      opacity
    });
  }

  return out;
}
