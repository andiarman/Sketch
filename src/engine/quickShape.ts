import type { RawInputPoint } from './types';
import { getWasmCore } from './wasmBridge';

export interface QuickShapeResult {
  kind: 'line' | 'circle';
  points: RawInputPoint[];
}

/**
 * Mendeteksi apakah goresan tangan mendekati Garis Lurus atau Lingkaran/Elips
 * saat ibu jari ditahan ~400ms di akhir stroke (QuickShape).
 * Menggunakan Rust WASM jika tersedia.
 */
export function detectQuickShape(raw: RawInputPoint[]): QuickShapeResult | null {
  if (raw.length < 6) return null;

  const w = getWasmCore();
  if (w) {
    const inCount = raw.length;
    const bufPtr = w.alloc_float_buf(inCount * 2 + 128);
    const inView = new Float32Array(w.memory.buffer, bufPtr, inCount * 2);
    for (let i = 0; i < inCount; i++) {
      inView[i * 2] = raw[i].x;
      inView[i * 2 + 1] = raw[i].y;
    }
    const outPtr = bufPtr + inCount * 2 * 4;
    const res = w.detect_quick_shape_wasm(bufPtr, inCount, outPtr);
    if (res === 0) return null;
    const steps = res === 1 ? 21 : 49;
    const outView = new Float32Array(w.memory.buffer, outPtr, steps * 2);
    const t0 = raw[0].timeStamp;
    const points: RawInputPoint[] = [];
    for (let i = 0; i < steps; i++) {
      points.push({
        x: outView[i * 2],
        y: outView[i * 2 + 1],
        timeStamp: t0 + i * 8,
        pressure: 0.5,
        width: 1,
        height: 1
      });
    }
    return { kind: res === 1 ? 'line' : 'circle', points };
  }

  const first = raw[0];
  const last = raw[raw.length - 1];
  const chordDist = Math.hypot(last.x - first.x, last.y - first.y);

  let totalLen = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < raw.length; i++) {
    const p = raw[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    if (i > 0) {
      totalLen += Math.hypot(p.x - raw[i - 1].x, p.y - raw[i - 1].y);
    }
  }

  if (totalLen < 30) return null;

  // 1. Cek Garis Lurus: rasio panjang garis terhadap jarak ujung-ke-ujung mendekati 1
  if (chordDist > 25 && totalLen / chordDist < 1.18) {
    const steps = 20;
    const linePts: RawInputPoint[] = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      linePts.push({
        x: first.x + (last.x - first.x) * t,
        y: first.y + (last.y - first.y) * t,
        timeStamp: first.timeStamp + t * 200,
        pressure: 0.5,
        width: 1,
        height: 1
      });
    }
    return { kind: 'line', points: linePts };
  }

  // 2. Cek Lingkaran / Elips: ujung awal & akhir cukup dekat dan rasio aspek wajar
  const bboxW = maxX - minX;
  const bboxH = maxY - minY;
  const diag = Math.hypot(bboxW, bboxH);
  if (diag > 40 && chordDist < diag * 0.45) {
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const rx = bboxW * 0.5;
    const ry = bboxH * 0.5;
    // Jika hampir bulat, snap ke lingkaran sempurna
    const isNearlyCircle = Math.abs(rx - ry) / Math.max(rx, ry) < 0.22;
    const finalRx = isNearlyCircle ? (rx + ry) * 0.5 : rx;
    const finalRy = isNearlyCircle ? (rx + ry) * 0.5 : ry;

    const steps = 48;
    const circlePts: RawInputPoint[] = [];
    for (let i = 0; i <= steps; i++) {
      const angle = (i / steps) * Math.PI * 2;
      circlePts.push({
        x: cx + Math.cos(angle) * finalRx,
        y: cy + Math.sin(angle) * finalRy,
        timeStamp: first.timeStamp + i * 8,
        pressure: 0.5,
        width: 1,
        height: 1
      });
    }
    return { kind: 'circle', points: circlePts };
  }

  return null;
}
