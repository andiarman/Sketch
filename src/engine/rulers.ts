import { CanvasTransform } from './types';

export type RulerKind =
  | 'none'
  | 'straight'
  | 'circle'
  | 'luban'
  | 'luopan'
  | 'triangle'
  | 'golden';

export interface RulerState {
  kind: RulerKind;
  /** World X coordinate (center for circle/luopan/golden, origin/center for straight/luban/triangle) */
  x: number;
  /** World Y coordinate */
  y: number;
  /** Rotation in radians */
  angle: number;
  /** Length in world pixels (for straight, luban, triangle, golden) */
  length: number;
  /** Radius in world pixels (for circle, luopan) */
  radius: number;
  /** Magnetic snap enabled while drawing */
  snapEnabled: boolean;
  /** Screen-space snap distance in CSS px */
  snapThresholdPx: number;
  /** World pixels per cm calibration (default 37.795 px/cm ~ 96 DPI) */
  pxPerCm: number;
}

export interface RulerSnapResult {
  x: number;
  y: number;
  snapped: boolean;
  readout?: string;
}

export type RulerHitPart = 'body' | 'rotate' | 'resize' | null;

export interface RulerMeta {
  kind: RulerKind;
  label: string;
  shortLabel: string;
  desc: string;
}

export const RULER_LIST: RulerMeta[] = [
  { kind: 'straight', label: 'Straight Ruler', shortLabel: 'Ruler', desc: 'Precision cm/mm straightedge + line snap' },
  { kind: 'circle', label: 'Circle Protractor', shortLabel: 'Circle', desc: '360° protractor & compass + arc snap' },
  { kind: 'luban', label: 'Lu Ban Fengshui Ruler', shortLabel: 'Lu Ban', desc: 'Lu Ban Chi 42.9cm (8 Cai–Ben luck zones) + snap' },
  { kind: 'luopan', label: 'Luo Pan Fengshui Compass', shortLabel: 'Luo Pan', desc: 'Bagua 8 Trigram & 24 Mountain compass + snap' },
  { kind: 'triangle', label: 'Set Square Triangle', shortLabel: 'Triangle', desc: '45°/90° drafting triangle + 3-edge snap' },
  { kind: 'golden', label: 'Golden Ratio Guide', shortLabel: 'Phi 1.618', desc: 'Golden Ratio φ 1:1.618 & spiral + frame snap' },
];

export function createDefaultRulerState(): RulerState {
  return {
    kind: 'none',
    x: 0,
    y: 0,
    angle: 0,
    length: 620,
    radius: 240,
    snapEnabled: true,
    snapThresholdPx: 26,
    pxPerCm: 37.79527559,
  };
}

// ============================================================================
// Lu Ban Chi (魯班尺) — Classic 42.9 cm cycle, 8 main sections × 4 sub-grades
// ============================================================================
export interface LuBanSection {
  name: string;
  hanzi: string;
  meaning: string;
  auspicious: boolean;
  subGrades: [string, string, string, string];
}

export const LUBAN_CYCLE_CM = 42.9;
export const LUBAN_SECTIONS: LuBanSection[] = [
  {
    name: 'Cai',
    hanzi: '財',
    meaning: 'Kekayaan',
    auspicious: true,
    subGrades: ['財德', '寶庫', '六合', '迎福'],
  },
  {
    name: 'Bing',
    hanzi: '病',
    meaning: 'Penyakit',
    auspicious: false,
    subGrades: ['退財', '公事', '牢執', '孤寡'],
  },
  {
    name: 'Li',
    hanzi: '離',
    meaning: 'Perpisahan',
    auspicious: false,
    subGrades: ['長庫', '劫財', '官鬼', '失脫'],
  },
  {
    name: 'Yi',
    hanzi: '義',
    meaning: 'Kebenaran',
    auspicious: true,
    subGrades: ['添丁', '益利', '貴子', '大吉'],
  },
  {
    name: 'Guan',
    hanzi: '官',
    meaning: 'Karier',
    auspicious: true,
    subGrades: ['順科', '橫財', '進益', '富貴'],
  },
  {
    name: 'Jie',
    hanzi: '劫',
    meaning: 'Kerugian',
    auspicious: false,
    subGrades: ['死別', '退口', '離鄉', '財失'],
  },
  {
    name: 'Hai',
    hanzi: '害',
    meaning: 'Bahaya',
    auspicious: false,
    subGrades: ['災至', '死絕', '病臨', '口舌'],
  },
  {
    name: 'Ben',
    hanzi: '本',
    meaning: 'Asal/Inti',
    auspicious: true,
    subGrades: ['財至', '登科', '進寶', '興旺'],
  },
];

export function evaluateLuBanCm(cm: number): {
  section: LuBanSection;
  subGrade: string;
  cyclePosCm: number;
} {
  const pos = ((cm % LUBAN_CYCLE_CM) + LUBAN_CYCLE_CM) % LUBAN_CYCLE_CM;
  const secWidth = LUBAN_CYCLE_CM / 8;
  const secIdx = Math.min(7, Math.floor(pos / secWidth));
  const subIdx = Math.min(3, Math.floor(((pos - secIdx * secWidth) / secWidth) * 4));
  const section = LUBAN_SECTIONS[secIdx];
  return {
    section,
    subGrade: section.subGrades[subIdx],
    cyclePosCm: pos,
  };
}

// ============================================================================
// Luo Pan (羅盤) — 8 Bagua Trigrams (45° each) + 24 Mountains (15° each)
// Compass convention: 0° = North (Top, -Y in screen/world), clockwise
// ============================================================================
export interface BaguaSector {
  name: string;
  hanzi: string;
  trigram: string;
  direction: string;
  element: string;
  color: string;
  mountains: [string, string, string]; // 3 × 15° sectors
}

// Ordered clockwise starting from North (centered at 0°: 337.5° to 22.5°)
export const BAGUA_SECTORS: BaguaSector[] = [
  { name: 'Kan', hanzi: '坎', trigram: '☵', direction: 'U', element: 'Air', color: '#38bdf8', mountains: ['壬 Ren', '子 Zi', '癸 Gui'] },
  { name: 'Gen', hanzi: '艮', trigram: '☶', direction: 'TL', element: 'Tanah', color: '#f59e0b', mountains: ['丑 Chou', '艮 Gen', '寅 Yin'] },
  { name: 'Zhen', hanzi: '震', trigram: '☳', direction: 'T', element: 'Kayu', color: '#34d399', mountains: ['甲 Jia', '卯 Mao', '乙 Yi'] },
  { name: 'Xun', hanzi: '巽', trigram: '☴', direction: 'TG', element: 'Kayu', color: '#10b981', mountains: ['辰 Chen', '巽 Xun', '巳 Si'] },
  { name: 'Li', hanzi: '離', trigram: '☲', direction: 'S', element: 'Api', color: '#f87171', mountains: ['丙 Bing', '午 Wu', '丁 Ding'] },
  { name: 'Kun', hanzi: '坤', trigram: '☷', direction: 'BD', element: 'Tanah', color: '#fbbf24', mountains: ['未 Wei', '坤 Kun', '申 Shen'] },
  { name: 'Dui', hanzi: '兌', trigram: '☱', direction: 'B', element: 'Logam', color: '#e2e8f0', mountains: ['庚 Geng', '酉 You', '辛 Xin'] },
  { name: 'Qian', hanzi: '乾', trigram: '☰', direction: 'BL', element: 'Logam', color: '#cbd5e1', mountains: ['戌 Xu', '乾 Qian', '亥 Hai'] },
];

export function evaluateLuoPanDeg(degClockwiseFromTop: number): {
  deg: number;
  bagua: BaguaSector;
  mountain: string;
} {
  const deg = ((degClockwiseFromTop % 360) + 360) % 360;
  // North sector starts at 337.5° (= -22.5°)
  const shifted = (deg + 22.5) % 360;
  const baguaIdx = Math.min(7, Math.floor(shifted / 45));
  const mIdx = Math.min(2, Math.floor(((shifted - baguaIdx * 45) / 45) * 3));
  const bagua = BAGUA_SECTORS[baguaIdx];
  return { deg, bagua, mountain: bagua.mountains[mIdx] };
}

// ============================================================================
// Geometry helpers for Straight / LuBan / Triangle / Golden / Circle / LuoPan
// ============================================================================
// We use screen-scaled handle/thickness in render, and world-space edge offset for snapping.
function getBarHalfHeightWorld(scale: number): number {
  return 28 / Math.max(0.15, scale);
}

function getTriangleVerticesWorld(state: RulerState): [
  { x: number; y: number },
  { x: number; y: number },
  { x: number; y: number }
] {
  const L = state.length;
  const cos = Math.cos(state.angle);
  const sin = Math.sin(state.angle);
  // Right-angle corner near (-L*0.35, L*0.35) in local coords so center (0,0) is inside triangle
  const lx0 = -L * 0.35;
  const ly0 = L * 0.35;
  const lx1 = lx0 + L;
  const ly1 = ly0;
  const lx2 = lx0;
  const ly2 = ly0 - L;
  const toWorld = (lx: number, ly: number) => ({
    x: state.x + lx * cos - ly * sin,
    y: state.y + lx * sin + ly * cos,
  });
  return [toWorld(lx0, ly0), toWorld(lx1, ly1), toWorld(lx2, ly2)];
}

function projectPointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): { x: number; y: number; dist: number; t: number } {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq < 1e-6) return { x: ax, y: ay, dist: Math.hypot(px - ax, py - ay), t: 0 };
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
  const cx = ax + t * abx;
  const cy = ay + t * aby;
  return { x: cx, y: cy, dist: Math.hypot(px - cx, py - cy), t };
}

// ============================================================================
// Magnetic Snap-to-Ruler while sketching
// ============================================================================
export function snapPointToRuler(
  wx: number,
  wy: number,
  state: RulerState,
  scale: number
): RulerSnapResult {
  if (state.kind === 'none' || !state.snapEnabled) {
    return { x: wx, y: wy, snapped: false };
  }

  const thresh = state.snapThresholdPx / Math.max(0.1, scale);

  if (state.kind === 'straight' || state.kind === 'luban') {
    const cos = Math.cos(state.angle);
    const sin = Math.sin(state.angle);
    const dx = wx - state.x;
    const dy = wy - state.y;
    const along = dx * cos + dy * sin;
    const perp = -dx * sin + dy * cos;
    const halfLen = state.length * 0.5;
    const halfH = getBarHalfHeightWorld(scale);

    // Snap to top edge (-halfH) or bottom edge (+halfH) if within halfLen + margin
    if (Math.abs(along) <= halfLen + thresh * 1.5) {
      const distTop = Math.abs(perp - -halfH);
      const distBot = Math.abs(perp - halfH);
      const targetPerp = distTop <= distBot ? -halfH : halfH;
      const minDist = Math.min(distTop, distBot);
      if (minDist <= thresh) {
        const clampedAlong = Math.max(-halfLen, Math.min(halfLen, along));
        const sx = state.x + clampedAlong * cos - targetPerp * sin;
        const sy = state.y + clampedAlong * sin + targetPerp * cos;
        const distCm = Math.max(0, (clampedAlong + halfLen) / state.pxPerCm);
        if (state.kind === 'luban') {
          const lb = evaluateLuBanCm(distCm);
          return {
            x: sx,
            y: sy,
            snapped: true,
            readout: `${distCm.toFixed(1)} cm • ${lb.section.hanzi} ${lb.section.name} (${lb.section.auspicious ? 'Baik' : 'Hindari'})`,
          };
        }
        return {
          x: sx,
          y: sy,
          snapped: true,
          readout: `${distCm.toFixed(1)} cm • ${Math.round(((state.angle * 180) / Math.PI + 360) % 360)}°`,
        };
      }
    }
    return { x: wx, y: wy, snapped: false };
  }

  if (state.kind === 'circle' || state.kind === 'luopan') {
    const dx = wx - state.x;
    const dy = wy - state.y;
    const dist = Math.hypot(dx, dy);
    const theta = Math.atan2(dy, dx); // 0 = right, -PI/2 = top

    // 1. Snap to outer circle rim
    if (Math.abs(dist - state.radius) <= thresh) {
      const sx = state.x + Math.cos(theta) * state.radius;
      const sy = state.y + Math.sin(theta) * state.radius;
      // Convert theta to compass degrees (0° = Top, clockwise)
      const degTop = (((theta + Math.PI / 2 - state.angle) * 180) / Math.PI + 360) % 360;
      if (state.kind === 'luopan') {
        const lp = evaluateLuoPanDeg(degTop);
        return {
          x: sx,
          y: sy,
          snapped: true,
          readout: `${Math.round(lp.deg)}° • ${lp.bagua.trigram} ${lp.bagua.name} (${lp.mountain})`,
        };
      }
      return {
        x: sx,
        y: sy,
        snapped: true,
        readout: `R ${(state.radius / state.pxPerCm).toFixed(1)} cm • ${Math.round(degTop)}°`,
      };
    }

    // 2. For Luo Pan, also snap to nearest 45° Bagua radial spoke inside the compass!
    if (state.kind === 'luopan' && dist <= state.radius && dist >= state.radius * 0.12) {
      const step = Math.PI / 4; // 45° Bagua lines
      const relTheta = theta - state.angle;
      const nearestRay = Math.round(relTheta / step) * step + state.angle;
      const perpDist = Math.abs(Math.sin(theta - nearestRay) * dist);
      if (perpDist <= thresh * 0.8) {
        const sx = state.x + Math.cos(nearestRay) * dist;
        const sy = state.y + Math.sin(nearestRay) * dist;
        const degTop = (((nearestRay + Math.PI / 2 - state.angle) * 180) / Math.PI + 360) % 360;
        const lp = evaluateLuoPanDeg(degTop);
        return {
          x: sx,
          y: sy,
          snapped: true,
          readout: `Arah ${lp.bagua.direction} • ${lp.bagua.hanzi} ${lp.bagua.name} (${lp.bagua.element})`,
        };
      }
    }

    return { x: wx, y: wy, snapped: false };
  }

  if (state.kind === 'triangle') {
    const [p0, p1, p2] = getTriangleVerticesWorld(state);
    const edges: [typeof p0, typeof p0, string][] = [
      [p0, p1, 'Alas'],
      [p1, p2, 'Miring 45°'],
      [p2, p0, 'Tegak 90°'],
    ];
    let best: { x: number; y: number; dist: number; t: number; label: string; len: number } | null = null;
    for (const [a, b, label] of edges) {
      const proj = projectPointToSegment(wx, wy, a.x, a.y, b.x, b.y);
      if (!best || proj.dist < best.dist) {
        best = { ...proj, label, len: Math.hypot(b.x - a.x, b.y - a.y) };
      }
    }
    if (best && best.dist <= thresh) {
      const cm = (best.t * best.len) / state.pxPerCm;
      return {
        x: best.x,
        y: best.y,
        snapped: true,
        readout: `${best.label} • ${cm.toFixed(1)} cm`,
      };
    }
    return { x: wx, y: wy, snapped: false };
  }

  if (state.kind === 'golden') {
    const phi = 1.61803398875;
    const w = state.length;
    const h = w / phi;
    const cos = Math.cos(state.angle);
    const sin = Math.sin(state.angle);
    const corners = [
      { lx: -w / 2, ly: -h / 2 },
      { lx: w / 2, ly: -h / 2 },
      { lx: w / 2, ly: h / 2 },
      { lx: -w / 2, ly: h / 2 },
    ].map((c) => ({
      x: state.x + c.lx * cos - c.ly * sin,
      y: state.y + c.lx * sin + c.ly * cos,
    }));
    // Also vertical golden divider line at x = -w/2 + h
    const divX = -w / 2 + h;
    const divTop = { x: state.x + divX * cos - (-h / 2) * sin, y: state.y + divX * sin + (-h / 2) * cos };
    const divBot = { x: state.x + divX * cos - (h / 2) * sin, y: state.y + divX * sin + (h / 2) * cos };
    const segs = [
      [corners[0], corners[1]],
      [corners[1], corners[2]],
      [corners[2], corners[3]],
      [corners[3], corners[0]],
      [divTop, divBot],
    ];
    let best: { x: number; y: number; dist: number } | null = null;
    for (const [a, b] of segs) {
      const proj = projectPointToSegment(wx, wy, a.x, a.y, b.x, b.y);
      if (!best || proj.dist < best.dist) best = proj;
    }
    if (best && best.dist <= thresh) {
      return {
        x: best.x,
        y: best.y,
        snapped: true,
        readout: `Golden φ 1:1.618 • ${(w / state.pxPerCm).toFixed(1)}×${(h / state.pxPerCm).toFixed(1)} cm`,
      };
    }
  }

  return { x: wx, y: wy, snapped: false };
}

// ============================================================================
// Hit Testing for Direct Canvas Drag / Rotate / Resize
// ============================================================================
export function hitTestRuler(
  wx: number,
  wy: number,
  state: RulerState,
  scale: number
): RulerHitPart {
  if (state.kind === 'none') return null;
  const hitPad = 24 / Math.max(0.15, scale);

  if (state.kind === 'straight' || state.kind === 'luban') {
    const cos = Math.cos(state.angle);
    const sin = Math.sin(state.angle);
    const dx = wx - state.x;
    const dy = wy - state.y;
    const along = dx * cos + dy * sin;
    const perp = -dx * sin + dy * cos;
    const halfLen = state.length * 0.5;
    const halfH = getBarHalfHeightWorld(scale);

    // Rotate handle at right end (+halfLen, 0)
    if (Math.hypot(along - halfLen, perp) <= hitPad) return 'rotate';
    // Resize handle at left end (-halfLen, 0)
    if (Math.hypot(along + halfLen, perp) <= hitPad) return 'resize';
    // Body
    if (Math.abs(along) <= halfLen + hitPad * 0.4 && Math.abs(perp) <= halfH + hitPad * 0.5) {
      return 'body';
    }
    return null;
  }

  if (state.kind === 'circle' || state.kind === 'luopan') {
    const dist = Math.hypot(wx - state.x, wy - state.y);
    // Resize handle at right rim (angle = state.angle)
    const rx = state.x + Math.cos(state.angle) * state.radius;
    const ry = state.y + Math.sin(state.angle) * state.radius;
    if (Math.hypot(wx - rx, wy - ry) <= hitPad) return 'resize';
    // Rotate handle at top rim (angle = state.angle - PI/2)
    const tx = state.x + Math.cos(state.angle - Math.PI / 2) * state.radius;
    const ty = state.y + Math.sin(state.angle - Math.PI / 2) * state.radius;
    if (Math.hypot(wx - tx, wy - ty) <= hitPad) return 'rotate';
    // Body (center hub or inner ring)
    if (dist <= Math.max(hitPad * 1.5, state.radius * 0.35)) return 'body';
    return null;
  }

  if (state.kind === 'triangle') {
    const [, p1, p2] = getTriangleVerticesWorld(state);
    if (Math.hypot(wx - p1.x, wy - p1.y) <= hitPad) return 'rotate';
    if (Math.hypot(wx - p2.x, wy - p2.y) <= hitPad) return 'resize';
    // Center handle
    if (Math.hypot(wx - state.x, wy - state.y) <= hitPad * 1.6) return 'body';
    return null;
  }

  if (state.kind === 'golden') {
    const phi = 1.61803398875;
    const w = state.length;
    const h = w / phi;
    const cos = Math.cos(state.angle);
    const sin = Math.sin(state.angle);
    const rx = state.x + (w / 2) * cos;
    const ry = state.y + (w / 2) * sin;
    if (Math.hypot(wx - rx, wy - ry) <= hitPad) return 'rotate';
    const sx = state.x + (w / 2) * cos - (h / 2) * sin;
    const sy = state.y + (w / 2) * sin + (h / 2) * cos;
    if (Math.hypot(wx - sx, wy - sy) <= hitPad) return 'resize';
    if (Math.hypot(wx - state.x, wy - state.y) <= hitPad * 1.6) return 'body';
  }

  return null;
}

// ============================================================================
// High-Precision Canvas Rendering
// ============================================================================
function drawHandle(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  color: string,
  label: string
): void {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  if (label) {
    ctx.fillStyle = '#ffffff';
    ctx.font = `bold ${Math.round(r * 1.05)}px Inter, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x, y + 0.5);
  }
  ctx.restore();
}

export function renderActiveRuler(
  ctx: CanvasRenderingContext2D,
  state: RulerState,
  transform: CanvasTransform
): void {
  if (state.kind === 'none') return;

  const scale = transform.scale;
  const cx = state.x * scale + transform.tx;
  const cy = state.y * scale + transform.ty;
  const lenPx = state.length * scale;
  const radPx = state.radius * scale;
  const pxPerCmScreen = state.pxPerCm * scale;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(state.angle);

  if (state.kind === 'straight') {
    const halfL = lenPx * 0.5;
    const halfH = 28;
    // Translucent frosted glass body
    ctx.fillStyle = 'rgba(20, 26, 38, 0.78)';
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(-halfL, -halfH, lenPx, halfH * 2, 8);
    ctx.fill();
    ctx.stroke();

    // Ticks along top & bottom edges
    const totalCm = state.length / state.pxPerCm;
    const stepMm = pxPerCmScreen >= 22 ? 0.1 : pxPerCmScreen >= 10 ? 0.5 : 1;
    ctx.fillStyle = '#e2e8f0';
    ctx.font = '600 10px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    for (let cm = 0; cm <= totalCm + 0.001; cm += stepMm) {
      const tx = -halfL + cm * pxPerCmScreen;
      if (tx > halfL) break;
      const isCm = Math.abs(cm - Math.round(cm)) < 0.01;
      const isHalf = Math.abs((cm % 1) - 0.5) < 0.01;
      const tickH = isCm ? 13 : isHalf ? 9 : 5;
      ctx.strokeStyle = isCm ? 'rgba(248, 250, 252, 0.92)' : 'rgba(148, 163, 184, 0.65)';
      ctx.lineWidth = isCm ? 1.3 : 1;
      ctx.beginPath();
      ctx.moveTo(tx, -halfH);
      ctx.lineTo(tx, -halfH + tickH);
      ctx.moveTo(tx, halfH);
      ctx.lineTo(tx, halfH - tickH * 0.7);
      ctx.stroke();
      if (isCm && (pxPerCmScreen >= 16 || Math.round(cm) % 2 === 0)) {
        ctx.fillText(`${Math.round(cm)}`, tx, -halfH + 23);
      }
    }

    // Center badge
    const deg = Math.round((((state.angle * 180) / Math.PI) % 360 + 360) % 360);
    ctx.fillStyle = '#38bdf8';
    ctx.font = '700 11px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`${deg}° • ${totalCm.toFixed(1)} cm`, 0, 12);

    drawHandle(ctx, -halfL, 0, 11, '#475569', '↔');
    drawHandle(ctx, halfL, 0, 11, '#0284c7', '↻');
  } else if (state.kind === 'luban') {
    const halfL = lenPx * 0.5;
    const halfH = 30;
    ctx.fillStyle = 'rgba(24, 18, 14, 0.84)';
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.9)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.roundRect(-halfL, -halfH, lenPx, halfH * 2, 8);
    ctx.fill();
    ctx.stroke();

    const totalCm = state.length / state.pxPerCm;
    const secCm = LUBAN_CYCLE_CM / 8; // 5.3625 cm per main section
    const subCm = secCm / 4;

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(-halfL + 1, -halfH + 1, lenPx - 2, halfH * 2 - 2, 7);
    ctx.clip();

    const maxSec = Math.ceil(totalCm / secCm);
    for (let i = 0; i < maxSec; i++) {
      const sec = LUBAN_SECTIONS[i % 8];
      const x0 = -halfL + i * secCm * pxPerCmScreen;
      const w = secCm * pxPerCmScreen;
      ctx.fillStyle = sec.auspicious ? 'rgba(220, 38, 38, 0.24)' : 'rgba(15, 23, 42, 0.55)';
      ctx.fillRect(x0, -halfH, w, halfH * 2);

      // Section border
      ctx.strokeStyle = sec.auspicious ? 'rgba(248, 113, 113, 0.85)' : 'rgba(148, 163, 184, 0.5)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x0, -halfH);
      ctx.lineTo(x0, halfH);
      ctx.stroke();

      // 4 sub-grades
      for (let s = 0; s < 4; s++) {
        const sx = x0 + s * subCm * pxPerCmScreen;
        ctx.strokeStyle = 'rgba(255,255,255,0.18)';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(sx, 2);
        ctx.lineTo(sx, halfH);
        ctx.stroke();
        if (subCm * pxPerCmScreen >= 26) {
          ctx.fillStyle = sec.auspicious ? '#fca5a5' : '#94a3b8';
          ctx.font = '600 9px Inter, system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(sec.subGrades[s], sx + (subCm * pxPerCmScreen) / 2, 16);
        }
      }

      if (w >= 28) {
        ctx.fillStyle = sec.auspicious ? '#fecaca' : '#cbd5e1';
        ctx.font = '700 12px Inter, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`${sec.hanzi} ${sec.name}`, x0 + w / 2, -9);
      }
    }
    ctx.restore();

    drawHandle(ctx, -halfL, 0, 11, '#78350f', '↔');
    drawHandle(ctx, halfL, 0, 11, '#d97706', '↻');
  } else if (state.kind === 'circle') {
    // Protractor 360° circle
    ctx.beginPath();
    ctx.arc(0, 0, radPx, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.22)';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.9)';
    ctx.stroke();

    // Inner ring
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(18, radPx - 26), 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Degree ticks
    ctx.fillStyle = '#e2e8f0';
    ctx.font = '600 10px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let deg = 0; deg < 360; deg += 5) {
      const a = ((deg - 90) * Math.PI) / 180;
      const is30 = deg % 30 === 0;
      const is15 = deg % 15 === 0;
      const tickLen = is30 ? 14 : is15 ? 9 : 5;
      ctx.strokeStyle = is30 ? 'rgba(248, 250, 252, 0.9)' : 'rgba(148, 163, 184, 0.55)';
      ctx.lineWidth = is30 ? 1.4 : 0.9;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * radPx, Math.sin(a) * radPx);
      ctx.lineTo(Math.cos(a) * (radPx - tickLen), Math.sin(a) * (radPx - tickLen));
      ctx.stroke();
      if (is30 && radPx >= 75) {
        const lr = radPx - 22;
        ctx.fillText(`${deg}°`, Math.cos(a) * lr, Math.sin(a) * lr);
      }
    }

    // Center crosshair
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.75)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-14, 0);
    ctx.lineTo(14, 0);
    ctx.moveTo(0, -14);
    ctx.lineTo(0, 14);
    ctx.stroke();
    ctx.fillStyle = '#38bdf8';
    ctx.font = '700 11px Inter, system-ui, sans-serif';
    ctx.fillText(`R ${(state.radius / state.pxPerCm).toFixed(1)}cm`, 0, 24);

    drawHandle(ctx, radPx, 0, 11, '#475569', '↔');
    drawHandle(ctx, 0, -radPx, 11, '#0284c7', '↻');
  } else if (state.kind === 'luopan') {
    const r = Math.max(80, radPx);
    // Outer plate
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(22, 16, 12, 0.74)';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.92)';
    ctx.stroke();

    // Concentric rings: 24 Mountains (outer), 8 Bagua (middle), Heaven Pool (center)
    const rMid = r * 0.72;
    const rInner = r * 0.42;
    const rHub = Math.max(16, r * 0.16);
    [rMid, rInner, rHub].forEach((rr) => {
      ctx.beginPath();
      ctx.arc(0, 0, rr, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.5)';
      ctx.lineWidth = 1.1;
      ctx.stroke();
    });

    // 8 Bagua spokes (45° each, starting at -90° - 22.5°)
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < 8; i++) {
      const startDeg = i * 45 - 22.5 - 90;
      const a0 = (startDeg * Math.PI) / 180;
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.65)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a0) * rHub, Math.sin(a0) * rHub);
      ctx.lineTo(Math.cos(a0) * r, Math.sin(a0) * r);
      ctx.stroke();

      const sector = BAGUA_SECTORS[i];
      const midA = ((i * 45 - 90) * Math.PI) / 180;
      const rBaguaText = (rInner + rMid) * 0.5;
      ctx.fillStyle = sector.color;
      ctx.font = `700 ${r >= 160 ? 12 : 10}px Inter, system-ui, sans-serif`;
      ctx.fillText(
        `${sector.trigram} ${sector.hanzi}`,
        Math.cos(midA) * rBaguaText,
        Math.sin(midA) * rBaguaText - 6
      );
      if (r >= 150) {
        ctx.fillStyle = 'rgba(226, 232, 240, 0.85)';
        ctx.font = '600 9px Inter, system-ui, sans-serif';
        ctx.fillText(
          `${sector.direction}•${sector.element}`,
          Math.cos(midA) * rBaguaText,
          Math.sin(midA) * rBaguaText + 8
        );
      }

      // 3 Mountains (15° each) in outer ring
      for (let m = 0; m < 3; m++) {
        const mStart = startDeg + m * 15;
        const ma0 = (mStart * Math.PI) / 180;
        if (m > 0) {
          ctx.strokeStyle = 'rgba(245, 158, 11, 0.3)';
          ctx.lineWidth = 0.8;
          ctx.beginPath();
          ctx.moveTo(Math.cos(ma0) * rMid, Math.sin(ma0) * rMid);
          ctx.lineTo(Math.cos(ma0) * r, Math.sin(ma0) * r);
          ctx.stroke();
        }
        if (r >= 145) {
          const mMid = ((mStart + 7.5) * Math.PI) / 180;
          const rm = (rMid + r) * 0.5;
          ctx.fillStyle = '#fde68a';
          ctx.font = '600 9px Inter, system-ui, sans-serif';
          ctx.fillText(sector.mountains[m].split(' ')[0], Math.cos(mMid) * rm, Math.sin(mMid) * rm);
        }
      }
    }

    // Center Taiji / Heaven Pool dot
    ctx.beginPath();
    ctx.arc(0, 0, 4, 0, Math.PI * 2);
    ctx.fillStyle = '#f59e0b';
    ctx.fill();

    drawHandle(ctx, r, 0, 11, '#78350f', '↔');
    drawHandle(ctx, 0, -r, 11, '#d97706', '↻');
  } else if (state.kind === 'triangle') {
    const L = lenPx;
    const x0 = -L * 0.35;
    const y0 = L * 0.35;
    const x1 = x0 + L;
    const y1 = y0;
    const x2 = x0;
    const y2 = y0 - L;

    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.closePath();
    ctx.fillStyle = 'rgba(15, 23, 42, 0.36)';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(52, 211, 153, 0.9)';
    ctx.stroke();

    // Inner cutout triangle
    const inset = Math.min(36, L * 0.16);
    if (L > 120) {
      ctx.beginPath();
      ctx.moveTo(x0 + inset, y0 - inset);
      ctx.lineTo(x1 - inset * 2.4, y1 - inset);
      ctx.lineTo(x2 + inset, y2 + inset * 2.4);
      ctx.closePath();
      ctx.strokeStyle = 'rgba(52, 211, 153, 0.4)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Ticks along bottom & vertical legs
    const totalCm = state.length / state.pxPerCm;
    for (let cm = 0; cm <= totalCm; cm += 1) {
      const d = cm * pxPerCmScreen;
      if (d > L) break;
      ctx.strokeStyle = 'rgba(248, 250, 252, 0.85)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0 + d, y0);
      ctx.lineTo(x0 + d, y0 - 8);
      ctx.moveTo(x0, y0 - d);
      ctx.lineTo(x0 + 8, y0 - d);
      ctx.stroke();
    }

    ctx.fillStyle = '#6ee7b7';
    ctx.font = '700 11px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('90° / 45°', 0, 14);

    drawHandle(ctx, 0, 0, 10, '#065f46', '✥');
    drawHandle(ctx, x1, y1, 11, '#059669', '↻');
    drawHandle(ctx, x2, y2, 11, '#475569', '↔');
  } else if (state.kind === 'golden') {
    const phi = 1.61803398875;
    const w = lenPx;
    const h = w / phi;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.2)';
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.9)';
    ctx.lineWidth = 1.8;
    ctx.strokeRect(-w / 2, -h / 2, w, h);
    ctx.fillRect(-w / 2, -h / 2, w, h);

    // Golden ratio recursive subdivisions + spiral arcs
    let rx = -w / 2;
    let ry = -h / 2;
    let rw = w;
    let rh = h;
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.6)';
    ctx.lineWidth = 1.2;
    for (let i = 0; i < 6; i++) {
      const dir = i % 4;
      ctx.beginPath();
      if (dir === 0) {
        // Square on left, size rh
        ctx.moveTo(rx + rh, ry);
        ctx.lineTo(rx + rh, ry + rh);
        ctx.arc(rx + rh, ry + rh, rh, Math.PI, Math.PI * 1.5);
        rx += rh;
        rw -= rh;
      } else if (dir === 1) {
        // Square on top, size rw
        ctx.moveTo(rx, ry + rw);
        ctx.lineTo(rx + rw, ry + rw);
        ctx.arc(rx, ry + rw, rw, -Math.PI * 0.5, 0);
        ry += rw;
        rh -= rw;
      } else if (dir === 2) {
        // Square on right, size rh
        ctx.moveTo(rx + rw - rh, ry);
        ctx.lineTo(rx + rw - rh, ry + rh);
        ctx.arc(rx + rw - rh, ry, rh, 0, Math.PI * 0.5);
        rw -= rh;
      } else {
        // Square on bottom, size rw
        ctx.moveTo(rx, ry + rh - rw);
        ctx.lineTo(rx + rw, ry + rh - rw);
        ctx.arc(rx + rw, ry + rh - rw, rw, Math.PI * 0.5, Math.PI);
        rh -= rw;
      }
      ctx.stroke();
    }

    ctx.fillStyle = '#fde68a';
    ctx.font = '700 11px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('φ 1 : 1.618', 0, -h / 2 - 10);

    drawHandle(ctx, 0, 0, 10, '#92400e', '✥');
    drawHandle(ctx, w / 2, 0, 11, '#d97706', '↻');
    drawHandle(ctx, w / 2, h / 2, 11, '#475569', '↔');
  }

  ctx.restore();
}
