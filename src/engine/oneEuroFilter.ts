import { getWasmCore } from './wasmBridge';

/**
 * One-Euro Filter untuk menghilangkan jitter 240Hz pada sentuhan ibu jari
 * tanpa menimbulkan lag saat goresan cepat.
 * Referensi: Casiez et al. (CHI 2012)
 */
class LowPassFilter {
  private y: number | null = null;
  private s: number | null = null;

  filter(value: number, alpha: number): number {
    if (this.y === null || this.s === null) {
      this.s = value;
    } else {
      this.s = alpha * value + (1 - alpha) * this.s;
    }
    this.y = value;
    return this.s;
  }

  lastValue(): number | null {
    return this.y;
  }

  reset(): void {
    this.y = null;
    this.s = null;
  }
}

export class OneEuroFilter {
  private minCutoff: number;
  private beta: number;
  private dCutoff: number;
  private xFilter = new LowPassFilter();
  private dxFilter = new LowPassFilter();
  private lastTime: number | null = null;

  constructor(minCutoff = 1.4, beta = 0.04, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  setParams(minCutoff: number, beta: number): void {
    this.minCutoff = minCutoff;
    this.beta = beta;
  }

  reset(): void {
    this.xFilter.reset();
    this.dxFilter.reset();
    this.lastTime = null;
  }

  private alpha(cutoff: number, dtSec: number): number {
    const tau = 1.0 / (2 * Math.PI * cutoff);
    return 1.0 / (1.0 + tau / Math.max(dtSec, 1e-4));
  }

  filter(value: number, timeStampMs: number): number {
    if (this.lastTime === null) {
      this.lastTime = timeStampMs;
      return this.xFilter.filter(value, 1.0);
    }

    const dtSec = Math.min(0.05, Math.max((timeStampMs - this.lastTime) / 1000, 1 / 240));
    this.lastTime = timeStampMs;

    const prev = this.xFilter.lastValue() ?? value;
    const rawDx = (value - prev) / dtSec;
    const dx = Math.max(-4500, Math.min(4500, rawDx));
    const prevEdx = this.dxFilter.lastValue();
    // 2026 Anti-Overshoot: damp derivative on direction reversal (press-hold + wiggle)
    const dampedDx = prevEdx !== null && dx * prevEdx < 0 ? dx * 0.3 : dx;
    const edx = this.dxFilter.filter(dampedDx, this.alpha(this.dCutoff, dtSec));
    const cutoff = Math.min(28, this.minCutoff + this.beta * Math.abs(edx));

    return this.xFilter.filter(value, this.alpha(cutoff, dtSec));
  }
}

export class PointFilter2D {
  private fx: OneEuroFilter;
  private fy: OneEuroFilter;
  private level01 = 0.55;
  private hasNib = false;
  private nibX = 0;
  private nibY = 0;
  private rawTipX = 0;
  private rawTipY = 0;

  constructor(minCutoff = 1.4, beta = 0.04) {
    this.fx = new OneEuroFilter(minCutoff, beta);
    this.fy = new OneEuroFilter(minCutoff, beta);
    this.setStabilization(0.55);
  }

  setStabilization(level01: number): void {
    this.level01 = Math.max(0, Math.min(1, level01));
    const w = getWasmCore();
    if (w) w.one_euro_set_stabilization(this.level01);
    const minCutoff = 3.5 - this.level01 * 2.9;
    const beta = 0.06 - this.level01 * 0.035;
    this.fx.setParams(minCutoff, beta);
    this.fy.setParams(minCutoff, beta);
  }

  reset(): void {
    const w = getWasmCore();
    if (w) w.one_euro_reset();
    this.fx.reset();
    this.fy.reset();
    this.hasNib = false;
  }

  getStringOverlay(): { nibX: number; nibY: number; tipX: number; tipY: number; active: boolean } | null {
    if (!this.hasNib || this.level01 < 0.35) return null;
    const dist = Math.hypot(this.rawTipX - this.nibX, this.rawTipY - this.nibY);
    if (dist < 1.5) return null;
    return { nibX: this.nibX, nibY: this.nibY, tipX: this.rawTipX, tipY: this.rawTipY, active: true };
  }

  filter(x: number, y: number, timeStampMs: number, viewScale = 1): { x: number; y: number } {
    const safeScale = Math.max(1e-6, viewScale);
    this.rawTipX = x;
    this.rawTipY = y;
    // Filter in zoom-invariant CSS screen pixels so ±4500 velocity clamp & cutoffs stay identical at any zoom
    const scrX = x * safeScale;
    const scrY = y * safeScale;
    let sx = scrX;
    let sy = scrY;
    const w = getWasmCore();
    if (w) {
      const alloc = w.alloc_input_float_buf ?? w.alloc_float_buf;
      const outPtr = alloc(2);
      w.one_euro_filter(scrX, scrY, timeStampMs, outPtr);
      const view = new Float32Array(w.memory.buffer, outPtr, 2);
      sx = view[0] / safeScale;
      sy = view[1] / safeScale;
    } else {
      sx = this.fx.filter(scrX, timeStampMs) / safeScale;
      sy = this.fy.filter(scrY, timeStampMs) / safeScale;
    }

    if (!this.hasNib) {
      this.hasNib = true;
      this.nibX = sx;
      this.nibY = sy;
      return { x: sx, y: sy };
    }

    // 2026 Weighted Stabilization: Pulled-String (Lazy Mouse) + Critically Damped Mass
    if (this.level01 > 0.05) {
      const lazyRadius = this.level01 > 0.3 ? ((this.level01 - 0.3) * 18) / safeScale : 0;
      const dx = sx - this.nibX;
      const dy = sy - this.nibY;
      const dist = Math.hypot(dx, dy);

      let targetX = sx;
      let targetY = sy;
      if (lazyRadius > 0.2) {
        if (dist <= lazyRadius) {
          return { x: this.nibX, y: this.nibY };
        }
        const pull = (dist - lazyRadius) / dist;
        targetX = this.nibX + dx * pull;
        targetY = this.nibY + dy * pull;
      }
      // Weighted inertia: higher stabilization = heavier, steadier pen drag
      const massAlpha = Math.max(0.18, 1 - this.level01 * 0.72);
      this.nibX += (targetX - this.nibX) * massAlpha;
      this.nibY += (targetY - this.nibY) * massAlpha;
      return { x: this.nibX, y: this.nibY };
    }

    this.nibX = sx;
    this.nibY = sy;
    return { x: sx, y: sy };
  }
}
