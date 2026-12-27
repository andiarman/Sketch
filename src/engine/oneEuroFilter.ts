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

  constructor(minCutoff = 1.4, beta = 0.04) {
    this.fx = new OneEuroFilter(minCutoff, beta);
    this.fy = new OneEuroFilter(minCutoff, beta);
  }

  setStabilization(level01: number): void {
    const w = getWasmCore();
    if (w) w.one_euro_set_stabilization(level01);
    const minCutoff = 3.5 - level01 * 2.9;
    const beta = 0.06 - level01 * 0.035;
    this.fx.setParams(minCutoff, beta);
    this.fy.setParams(minCutoff, beta);
  }

  reset(): void {
    const w = getWasmCore();
    if (w) w.one_euro_reset();
    this.fx.reset();
    this.fy.reset();
  }

  filter(x: number, y: number, timeStampMs: number): { x: number; y: number } {
    const w = getWasmCore();
    if (w) {
      const outPtr = w.alloc_float_buf(2);
      w.one_euro_filter(x, y, timeStampMs, outPtr);
      const view = new Float32Array(w.memory.buffer, outPtr, 2);
      return { x: view[0], y: view[1] };
    }
    return {
      x: this.fx.filter(x, timeStampMs),
      y: this.fy.filter(y, timeStampMs)
    };
  }
}
