interface SketchWasmExports {
  memory: WebAssembly.Memory;
  alloc_pixel_buf(len: number): number;
  alloc_float_buf(len: number): number;
  alloc_input_float_buf(len: number): number;
  one_euro_set_stabilization(level01: number): void;
  one_euro_reset(): void;
  one_euro_filter(x: number, y: number, tsMs: number, outPtr: number): void;
  flood_fill_rgba(
    ptr: number,
    width: number,
    height: number,
    startX: number,
    startY: number,
    fr: number,
    fg: number,
    fb: number,
    fa: number,
    tolerance: number
  ): number;
  detect_quick_shape_wasm(ptsPtr: number, count: number, outPtr: number): number;
  apply_world_grain_rgba(
    ptr: number,
    width: number,
    height: number,
    originX: number,
    originY: number,
    depth01: number
  ): void;
  apply_pencil_graphite_tooth_rgba(
    ptr: number,
    width: number,
    height: number,
    originX: number,
    originY: number,
    depth01: number,
    pressure01: number
  ): void;
  apply_ink_bleed_rgba(
    ptr: number,
    width: number,
    height: number,
    originX: number,
    originY: number,
    bleed01: number
  ): void;
  wet_mix_sample_rgba(
    ptr: number,
    width: number,
    height: number,
    cx: number,
    cy: number,
    radius: number,
    outPtr: number
  ): number;
  normalize_stroke_samples_wasm(
    inPtr: number,
    count: number,
    pressureMode: number,
    hasCurve: number,
    c0: number,
    c1: number,
    c2: number,
    outPtr: number
  ): void;
  compute_stroke_points_wasm(
    inPtr: number,
    count: number,
    pressureMode: number,
    size: number,
    thinning: number,
    velocityScale: number,
    taperStart: number,
    taperEnd: number,
    minOpacity: number,
    maxOpacity: number,
    outPtr: number
  ): void;
  decimate_stroke_lod_wasm(
    inPtr: number,
    count: number,
    minDistSq: number,
    outIdxPtr: number
  ): number;
  apply_watercolor_capillary_rgba(
    ptr: number,
    width: number,
    height: number,
    strength01: number
  ): void;
  apply_impasto_relief_rgba(
    ptr: number,
    width: number,
    height: number,
    strength01: number
  ): void;
}

let wasm: SketchWasmExports | null = null;
let initPromise: Promise<void> | null = null;

export function initWasmCore(): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      const resp = await fetch('./sketch_core.wasm?v=76', { cache: 'no-cache' });
      if (!resp.ok) return;
      const bytes = await resp.arrayBuffer();
      const { instance } = await WebAssembly.instantiate(bytes, {});
      wasm = instance.exports as unknown as SketchWasmExports;
    } catch {
      wasm = null;
    }
  })();
  return initPromise;
}

export function getWasmCore(): SketchWasmExports | null {
  return wasm;
}
