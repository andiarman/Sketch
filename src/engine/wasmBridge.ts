interface SketchWasmExports {
  memory: WebAssembly.Memory;
  alloc_pixel_buf(len: number): number;
  alloc_float_buf(len: number): number;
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
}

let wasm: SketchWasmExports | null = null;
let initPromise: Promise<void> | null = null;

export function initWasmCore(): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      const resp = await fetch('./sketch_core.wasm');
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
