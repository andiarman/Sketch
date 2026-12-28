export interface AdjustmentParams {
  hue: number;        // -180..180
  brightness: number; // -100..100
  contrast: number;   // -100..100
  saturation: number; // -100..100
  blur: number;       // 0..12
  invert: boolean;
}

/**
 * Menerapkan filter Adjustments (Brightness, Contrast, Saturation, Blur, Invert)
 * ke layer canvas menggunakan CSS/Canvas2D filter hardware-accelerated.
 */
export function applyCanvasFilter(
  sourceCanvas: HTMLCanvasElement,
  targetCanvas: HTMLCanvasElement,
  params: AdjustmentParams
): void {
  const ctx = targetCanvas.getContext('2d');
  if (!ctx) return;

  const b = 100 + params.brightness;
  const c = 100 + params.contrast;
  const s = 100 + params.saturation;
  const inv = params.invert ? 100 : 0;

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
  ctx.filter = `hue-rotate(${params.hue}deg) brightness(${b}%) contrast(${c}%) saturate(${s}%) blur(${params.blur}px) invert(${inv}%)`;
  ctx.drawImage(sourceCanvas, 0, 0);
  ctx.restore();
}

import { hexToOklch } from './colorScience';

/**
 * Mengekstrak hingga 12 warna dominan & aksen dari file gambar/foto lokal
 * menggunakan kuantisasi perseptual OKLCH (prioritas ringan pada Chroma tinggi).
 */
export async function extractPaletteFromImageFile(file: File, maxColors = 12): Promise<string[]> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });

    const sampleSize = 48;
    const canvas = document.createElement('canvas');
    canvas.width = sampleSize;
    canvas.height = sampleSize;
    const ctx = canvas.getContext('2d');
    if (!ctx) return [];
    ctx.drawImage(img, 0, 0, sampleSize, sampleSize);

    const data = ctx.getImageData(0, 0, sampleSize, sampleSize).data;
    const buckets = new Map<string, { rSum: number; gSum: number; bSum: number; count: number; score: number }>();

    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) continue;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
      const ok = hexToOklch(hex);
      // Kuantisasi perseptual di ruang OKLCH (L: 10 bin, C: 6 bin, H: 12 bin)
      const qL = Math.round(ok.l * 10);
      const qC = Math.round(ok.c * 16);
      const qH = ok.c < 0.03 ? -1 : Math.round(ok.h / 30) % 12;
      const key = `${qL},${qC},${qH}`;
      const weight = 1 + ok.c * 2.5;
      const existing = buckets.get(key);
      if (existing) {
        existing.rSum += r;
        existing.gSum += g;
        existing.bSum += b;
        existing.count += 1;
        existing.score += weight;
      } else {
        buckets.set(key, { rSum: r, gSum: g, bSum: b, count: 1, score: weight });
      }
    }

    return Array.from(buckets.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, maxColors)
      .map(({ rSum, gSum, bSum, count }) => {
        const r = Math.round(rSum / count);
        const g = Math.round(gSum / count);
        const b = Math.round(bSum / count);
        return `#${[r, g, b].map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('')}`;
      });
  } finally {
    URL.revokeObjectURL(url);
  }
}
