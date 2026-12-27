/**
 * 2026 Perceptual Color Science Engine:
 * - OKLab / OKLCH conversion (Björn Ottosson)
 * - Perceptual Harmony Wheel (Complementary, Analogous, Triadic, Split, Tetradic)
 * - World Colors & Historical Pigments Dictionary + Live Nearest Color Matcher
 */

export interface OklchColor {
  l: number; // 0..1
  c: number; // 0..0.37
  h: number; // 0..360
}

export interface WorldColorEntry {
  name: string;
  hex: string;
  group: 'Pigmen Klasik' | 'Jepang' | 'Nusantara' | 'Permata & Alam';
}

export type HarmonyKind = 'complementary' | 'analogous' | 'triadic' | 'split' | 'tetradic';

export const WORLD_COLORS: WorldColorEntry[] = [
  // Pigmen Klasik Seni Lukis
  { name: 'Ultramarine', hex: '#120a8f', group: 'Pigmen Klasik' },
  { name: 'Prussian Blue', hex: '#003153', group: 'Pigmen Klasik' },
  { name: 'Cerulean Blue', hex: '#2a52be', group: 'Pigmen Klasik' },
  { name: 'Cobalt Blue', hex: '#0047ab', group: 'Pigmen Klasik' },
  { name: 'Cobalt Teal', hex: '#2bb3b1', group: 'Pigmen Klasik' },
  { name: 'Viridian', hex: '#40826d', group: 'Pigmen Klasik' },
  { name: 'Sap Green', hex: '#507d2a', group: 'Pigmen Klasik' },
  { name: 'Cadmium Yellow', hex: '#fff600', group: 'Pigmen Klasik' },
  { name: 'Naples Yellow', hex: '#fada5e', group: 'Pigmen Klasik' },
  { name: 'Yellow Ochre', hex: '#cc7722', group: 'Pigmen Klasik' },
  { name: 'Raw Sienna', hex: '#d68a59', group: 'Pigmen Klasik' },
  { name: 'Burnt Sienna', hex: '#e97451', group: 'Pigmen Klasik' },
  { name: 'Raw Umber', hex: '#826644', group: 'Pigmen Klasik' },
  { name: 'Burnt Umber', hex: '#8a3324', group: 'Pigmen Klasik' },
  { name: 'Vermilion', hex: '#e34234', group: 'Pigmen Klasik' },
  { name: 'Cadmium Red', hex: '#e30022', group: 'Pigmen Klasik' },
  { name: 'Alizarin Crimson', hex: '#e32636', group: 'Pigmen Klasik' },
  { name: 'Venetian Red', hex: '#c80815', group: 'Pigmen Klasik' },
  { name: 'Rose Madder', hex: '#e3256b', group: 'Pigmen Klasik' },
  { name: 'Payne Grey', hex: '#536878', group: 'Pigmen Klasik' },
  { name: 'Titanium White', hex: '#f8f8f5', group: 'Pigmen Klasik' },
  { name: 'Ivory Black', hex: '#1b1b1e', group: 'Pigmen Klasik' },

  // Warna Tradisional Jepang (Nippon)
  { name: 'Sakurairo', hex: '#fcc9b9', group: 'Jepang' },
  { name: 'Akane (Madder)', hex: '#b7282e', group: 'Jepang' },
  { name: 'Sango (Coral)', hex: '#f8674f', group: 'Jepang' },
  { name: 'Yamabuki', hex: '#f8b500', group: 'Jepang' },
  { name: 'Matcha', hex: '#b5c465', group: 'Jepang' },
  { name: 'Tokiwa (Evergreen)', hex: '#007b43', group: 'Jepang' },
  { name: 'Asagi', hex: '#33a6b8', group: 'Jepang' },
  { name: 'Sora (Sky)', hex: '#58b2dc', group: 'Jepang' },
  { name: 'Aizome (Indigo)', hex: '#165e83', group: 'Jepang' },
  { name: 'Fuji (Wisteria)', hex: '#baa7cc', group: 'Jepang' },
  { name: 'Sumire (Violet)', hex: '#7058a3', group: 'Jepang' },
  { name: 'Gofun (Shell)', hex: '#fffffb', group: 'Jepang' },
  { name: 'Sumi (Ink)', hex: '#1c1c1c', group: 'Jepang' },

  // Warna Nusantara & Tropis
  { name: 'Batik Sogan', hex: '#6b4226', group: 'Nusantara' },
  { name: 'Terakota Majapahit', hex: '#b85239', group: 'Nusantara' },
  { name: 'Merah Saga', hex: '#c82829', group: 'Nusantara' },
  { name: 'Kunir (Turmeric)', hex: '#e8a81c', group: 'Nusantara' },
  { name: 'Cendana', hex: '#c9a66b', group: 'Nusantara' },
  { name: 'Daun Pandan', hex: '#6b9e4f', group: 'Nusantara' },
  { name: 'Hijau Lumut', hex: '#4a6b3b', group: 'Nusantara' },
  { name: 'Biru Laut Banda', hex: '#006d8f', group: 'Nusantara' },
  { name: 'Tenun Indigo', hex: '#1f3a52', group: 'Nusantara' },
  { name: 'Kopi Toraja', hex: '#3b261d', group: 'Nusantara' },

  // Permata, Alam & Standar Dunia
  { name: 'Ruby', hex: '#e0115f', group: 'Permata & Alam' },
  { name: 'Crimson', hex: '#dc143c', group: 'Permata & Alam' },
  { name: 'Coral', hex: '#ff7f50', group: 'Permata & Alam' },
  { name: 'Terracotta', hex: '#e2725b', group: 'Permata & Alam' },
  { name: 'Tangerine', hex: '#f28500', group: 'Permata & Alam' },
  { name: 'Amber', hex: '#ffbf00', group: 'Permata & Alam' },
  { name: 'Gold', hex: '#ffd700', group: 'Permata & Alam' },
  { name: 'Chartreuse', hex: '#7fff00', group: 'Permata & Alam' },
  { name: 'Olive', hex: '#808000', group: 'Permata & Alam' },
  { name: 'Emerald', hex: '#50c878', group: 'Permata & Alam' },
  { name: 'Jade', hex: '#00a86b', group: 'Permata & Alam' },
  { name: 'Celadon', hex: '#ace1af', group: 'Permata & Alam' },
  { name: 'Turquoise', hex: '#40e0d0', group: 'Permata & Alam' },
  { name: 'Teal', hex: '#008080', group: 'Permata & Alam' },
  { name: 'Cyan', hex: '#00b7eb', group: 'Permata & Alam' },
  { name: 'Lapis Lazuli', hex: '#26619c', group: 'Permata & Alam' },
  { name: 'Sapphire', hex: '#0f52ba', group: 'Permata & Alam' },
  { name: 'Navy', hex: '#000080', group: 'Permata & Alam' },
  { name: 'Lavender', hex: '#b57edc', group: 'Permata & Alam' },
  { name: 'Amethyst', hex: '#9966cc', group: 'Permata & Alam' },
  { name: 'Magenta', hex: '#ff0090', group: 'Permata & Alam' },
  { name: 'Maroon', hex: '#800000', group: 'Permata & Alam' },
  { name: 'Rose Quartz', hex: '#f7cac9', group: 'Permata & Alam' },
  { name: 'Silver', hex: '#c0c0c0', group: 'Permata & Alam' },
  { name: 'Charcoal', hex: '#36454f', group: 'Permata & Alam' }
];

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c: number): number {
  const clamped = Math.max(0, Math.min(1, c));
  return clamped <= 0.0031308
    ? 12.92 * clamped
    : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
}

export function hexToRgb(hex: string): [number, number, number] {
  let c = hex.replace('#', '').trim();
  if (c.length === 3) c = c.split('').map((x) => x + x).join('');
  if (c.length !== 6) return [0, 118, 253];
  return [
    parseInt(c.slice(0, 2), 16),
    parseInt(c.slice(2, 4), 16),
    parseInt(c.slice(4, 6), 16)
  ];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const h = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

export function hexToOklch(hex: string): OklchColor {
  const [r8, g8, b8] = hexToRgb(hex);
  const r = srgbToLinear(r8 / 255);
  const g = srgbToLinear(g8 / 255);
  const b = srgbToLinear(b8 / 255);

  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const bLab = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;

  const C = Math.hypot(a, bLab);
  let H = (Math.atan2(bLab, a) * 180) / Math.PI;
  if (H < 0) H += 360;
  return { l: L, c: C, h: H };
}

export function oklchToHex(l: number, c: number, hDeg: number): string {
  const hRad = (hDeg * Math.PI) / 180;
  const a = c * Math.cos(hRad);
  const b = c * Math.sin(hRad);

  const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = l - 0.0894841775 * a - 1.291485548 * b;

  const l3 = l_ * l_ * l_;
  const m3 = m_ * m_ * m_;
  const s3 = s_ * s_ * s_;

  const rLin = 4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
  const gLin = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
  const bLin = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3;

  return rgbToHex(
    linearToSrgb(rLin) * 255,
    linearToSrgb(gLin) * 255,
    linearToSrgb(bLin) * 255
  );
}

/**
 * Generates 7 perceptually uniform Value/Tone steps (Shadow -> Base -> Highlight) in OKLCH.
 */
export function getOklchToneRamp(hex: string): string[] {
  const { l, c, h } = hexToOklch(hex);
  const steps = [-0.3, -0.2, -0.1, 0, 0.1, 0.2, 0.3];
  return steps.map((dl) => {
    const nl = Math.max(0.12, Math.min(0.96, l + dl));
    const nc = c * (1 - Math.abs(dl) * 0.45);
    return oklchToHex(nl, nc, h);
  });
}

/**
 * Generates perceptual color harmonies in OKLCH space.
 */
export function getColorHarmonies(hex: string, kind: HarmonyKind): string[] {
  const { l, c, h } = hexToOklch(hex);
  const norm = (deg: number) => ((deg % 360) + 360) % 360;
  let offsets: number[];
  switch (kind) {
    case 'complementary':
      offsets = [0, 180];
      break;
    case 'analogous':
      offsets = [-30, 0, 30];
      break;
    case 'triadic':
      offsets = [0, 120, 240];
      break;
    case 'split':
      offsets = [0, 150, 210];
      break;
    case 'tetradic':
      offsets = [0, 90, 180, 270];
      break;
  }
  return offsets.map((o) => oklchToHex(l, Math.max(0.04, c), norm(h + o)));
}

/**
 * Finds the closest named World Color / Pigment for any HEX color.
 */
export function findNearestWorldColor(hex: string): WorldColorEntry {
  const [r1, g1, b1] = hexToRgb(hex);
  let best = WORLD_COLORS[0];
  let bestDist = Infinity;
  for (const entry of WORLD_COLORS) {
    const [r2, g2, b2] = hexToRgb(entry.hex);
    // Weighted perceptual Euclidean RGB distance
    const d = (r1 - r2) ** 2 * 0.3 + (g1 - g2) ** 2 * 0.59 + (b1 - b2) ** 2 * 0.11;
    if (d < bestDist) {
      bestDist = d;
      best = entry;
    }
  }
  return best;
}

/**
 * Renders an interactive 2D OKLCH Chroma (X) x Lightness (Y) spectrum for a given Hue.
 */
export function renderOklch2DPlane(canvas: HTMLCanvasElement, hueDeg: number): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const img = ctx.createImageData(w, h);
  const data = img.data;
  const hRad = (hueDeg * Math.PI) / 180;
  const cosH = Math.cos(hRad);
  const sinH = Math.sin(hRad);

  for (let y = 0; y < h; y++) {
    const l = 0.97 - (y / Math.max(1, h - 1)) * 0.9;
    for (let x = 0; x < w; x++) {
      const c = (x / Math.max(1, w - 1)) * 0.34;
      const a = c * cosH;
      const b = c * sinH;

      const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
      const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
      const s_ = l - 0.0894841775 * a - 1.291485548 * b;

      const l3 = l_ * l_ * l_;
      const m3 = m_ * m_ * m_;
      const s3 = s_ * s_ * s_;

      const rLin = 4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
      const gLin = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
      const bLin = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3;

      const idx = (y * w + x) * 4;
      data[idx] = Math.round(linearToSrgb(rLin) * 255);
      data[idx + 1] = Math.round(linearToSrgb(gLin) * 255);
      data[idx + 2] = Math.round(linearToSrgb(bLin) * 255);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

/**
 * Renders a perceptual OKLCH Hue rainbow strip (0..360 deg).
 */
export function renderOklchHueStrip(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  for (let x = 0; x < w; x++) {
    const hue = (x / Math.max(1, w - 1)) * 360;
    ctx.fillStyle = oklchToHex(0.72, 0.22, hue);
    ctx.fillRect(x, 0, 1, h);
  }
}

/**
 * Renders a visual Color Harmony Wheel with geometric lines connecting harmony nodes.
 */
export function renderHarmonyWheelCanvas(
  canvas: HTMLCanvasElement,
  activeHex: string,
  mode: HarmonyKind
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const cx = w * 0.5;
  const cy = h * 0.5;
  const outerR = Math.min(cx, cy) - 10;
  const innerR = outerR * 0.62;

  ctx.clearRect(0, 0, w, h);

  // Draw OKLCH hue ring
  for (let deg = 0; deg < 360; deg += 2) {
    const a0 = ((deg - 1.5) * Math.PI) / 180;
    const a1 = ((deg + 1.5) * Math.PI) / 180;
    ctx.beginPath();
    ctx.arc(cx, cy, outerR, a0, a1);
    ctx.arc(cx, cy, innerR, a1, a0, true);
    ctx.closePath();
    ctx.fillStyle = oklchToHex(0.72, 0.22, deg);
    ctx.fill();
  }

  // Inner dark disc
  ctx.beginPath();
  ctx.arc(cx, cy, innerR - 2, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(20, 20, 24, 0.85)';
  ctx.fill();

  const harmonies = getColorHarmonies(activeHex, mode);
  const { h: baseH } = hexToOklch(activeHex);
  const norm = (deg: number) => ((deg % 360) + 360) % 360;
  const offsets: Record<HarmonyKind, number[]> = {
    complementary: [0, 180],
    analogous: [-30, 0, 30],
    triadic: [0, 120, 240],
    split: [0, 150, 210],
    tetradic: [0, 90, 180, 270]
  };
  const midR = (outerR + innerR) * 0.5;
  const pts = offsets[mode].map((off, idx) => {
    const rad = (norm(baseH + off) * Math.PI) / 180;
    return {
      x: cx + Math.cos(rad) * midR,
      y: cy + Math.sin(rad) * midR,
      hex: harmonies[idx]
    };
  });

  // Connect geometric harmony polygon/lines
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  pts.forEach((p, i) => {
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  });
  if (pts.length > 2 && mode !== 'analogous') ctx.closePath();
  ctx.stroke();

  // Draw harmony nodes
  pts.forEach((p, i) => {
    ctx.beginPath();
    ctx.arc(p.x, p.y, i === 0 || (mode === 'analogous' && i === 1) ? 9 : 7, 0, Math.PI * 2);
    ctx.fillStyle = p.hex;
    ctx.fill();
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  });
  ctx.restore();
}
