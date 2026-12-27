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

/**
 * Mengekstrak hingga 12 warna dominan dari file gambar/foto lokal
 * untuk langsung dijadikan palet warna.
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
    const buckets = new Map<string, { r: number; g: number; b: number; count: number }>();

    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) continue;
      // Kuantisasi ke kelipatan 32 untuk mengelompokkan warna mirip
      const r = Math.round(data[i] / 32) * 32;
      const g = Math.round(data[i + 1] / 32) * 32;
      const b = Math.round(data[i + 2] / 32) * 32;
      const key = `${r},${g},${b}`;
      const existing = buckets.get(key);
      if (existing) {
        existing.count++;
      } else {
        buckets.set(key, { r: data[i], g: data[i + 1], b: data[i + 2], count: 1 });
      }
    }

    return Array.from(buckets.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, maxColors)
      .map(
        ({ r, g, b }) =>
          `#${[r, g, b].map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('')}`
      );
  } finally {
    URL.revokeObjectURL(url);
  }
}
