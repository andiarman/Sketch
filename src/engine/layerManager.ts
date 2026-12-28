import { applyCanvasFilter, type AdjustmentParams } from './adjustments';
import { getPaperGrainPattern } from './proceduralAssets';
import { computeStrokePoints } from './pressure';
import { renderFlowerStroke, renderPerfectFreehandStroke } from './strokeRenderer';
import { getWasmCore, getWasmU8View } from './wasmBridge';
import type {
  AnimFrameRole,
  AnimPlayMode,
  BlendMode,
  CanvasMode,
  CanvasTransform,
  LayerItem,
  PaperGrainKind,
  ThumbSettings,
  VectorBBox,
  VectorStrokeItem
} from './types';

export const TILE_SIZE = 512;
export const MAX_UNDO_STEPS = 50;
const MAX_ACTIVE_LAYER_CACHES = 16;
const MAX_UNDO_RASTER_BYTES = 96 * 1024 * 1024;
const MAX_EXPORT_DIM = 4096;

function releaseCanvas(c: HTMLCanvasElement): void {
  c.width = 0;
  c.height = 0;
}

interface TilePatch {
  key: string;
  before: ImageData | null;
  after: ImageData | null;
}

interface HistoryEntry {
  layerIndex: number;
  patches: TilePatch[];
  vectorsBefore?: VectorStrokeItem[];
  vectorsAfter?: VectorStrokeItem[];
}

interface LayerCacheEntry {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  version: number;
  transformKey: string;
  scale: number;
  tx: number;
  ty: number;
}

export function tileKey(tx: number, ty: number): string {
  return `${tx},${ty}`;
}

export function parseTileKey(key: string): { tx: number; ty: number } {
  const [tx, ty] = key.split(',').map(Number);
  return { tx, ty };
}

export class LayerManager {
  viewW: number;
  viewH: number;
  readonly dpr: number;
  readonly tilePx: number;
  layers: LayerItem[] = [];
  activeIndex = 0;
  backgroundColor = (() => {
    try {
      return localStorage.getItem('sketch_default_bg') || '#1c1f26';
    } catch {
      return '#1c1f26';
    }
  })();
  paperGrain: PaperGrainKind = (() => {
    try {
      return (localStorage.getItem('sketch_paper_grain') as PaperGrainKind) || 'sketch';
    } catch {
      return 'sketch';
    }
  })();
  canvasMode: CanvasMode = 'infinity';
  canvasWidth = 0;
  canvasHeight = 0;
  isPlayingAnimation = false;
  onionSkin = false;
  onionFrames = 2;
  onionOpacity = 0.28;
  pressureMode: ThumbSettings['pressureMode'] = 'auto';
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private layerBuf: HTMLCanvasElement;
  private layerBufCtx: CanvasRenderingContext2D;
  private clipBaseBuf: HTMLCanvasElement;
  private clipBaseCtx: CanvasRenderingContext2D;
  private layerCaches = new Map<string, LayerCacheEntry>();
  private layerVersions = new Map<string, number>();

  constructor(viewW: number, viewH: number) {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.viewW = viewW;
    this.viewH = viewH;
    this.tilePx = TILE_SIZE * this.dpr;
    this.layerBuf = document.createElement('canvas');
    this.layerBuf.width = Math.round(viewW * this.dpr);
    this.layerBuf.height = Math.round(viewH * this.dpr);
    const bCtx = this.layerBuf.getContext('2d');
    if (!bCtx) throw new Error('Canvas 2D tidak didukung');
    this.layerBufCtx = bCtx;

    this.clipBaseBuf = document.createElement('canvas');
    this.clipBaseBuf.width = this.layerBuf.width;
    this.clipBaseBuf.height = this.layerBuf.height;
    const cCtx = this.clipBaseBuf.getContext('2d');
    if (!cCtx) throw new Error('Canvas 2D tidak didukung');
    this.clipBaseCtx = cCtx;

    this.addLayer('Layer 1');
  }

  resizeViewport(viewW: number, viewH: number): void {
    this.viewW = viewW;
    this.viewH = viewH;
    this.layerBuf.width = Math.round(viewW * this.dpr);
    this.layerBuf.height = Math.round(viewH * this.dpr);
    this.clipBaseBuf.width = this.layerBuf.width;
    this.clipBaseBuf.height = this.layerBuf.height;
    for (const entry of this.layerCaches.values()) {
      releaseCanvas(entry.canvas);
    }
    this.layerCaches.clear();
  }

  private strokeBitmapCache = new WeakMap<
    VectorStrokeItem,
    { canvas: HTMLCanvasElement; bx: number; by: number; bw: number; bh: number }
  >();

  invalidateLayerCache(layerId?: string): void {
    if (!layerId) {
      for (const entry of this.layerCaches.values()) {
        releaseCanvas(entry.canvas);
      }
      this.layerCaches.clear();
      return;
    }
    const next = (this.layerVersions.get(layerId) ?? 0) + 1;
    this.layerVersions.set(layerId, next);
  }

  private getTransformKey(t: CanvasTransform): string {
    return `${t.scale.toPrecision(6)}:${t.tx.toFixed(1)}:${t.ty.toFixed(1)}`;
  }

  createTileCanvas(): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.width = this.tilePx;
    canvas.height = this.tilePx;
    return canvas;
  }

  private getOrCreateTile(layer: LayerItem, tx: number, ty: number): HTMLCanvasElement {
    const key = tileKey(tx, ty);
    let tile = layer.tiles.get(key);
    if (!tile) {
      tile = this.createTileCanvas();
      layer.tiles.set(key, tile);
    }
    return tile;
  }

  addLayer(name?: string): boolean {
    const item: LayerItem = {
      id: `layer-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: name ?? `Layer ${this.layers.length + 1}`,
      visible: true,
      alphaLock: false,
      clippingMask: false,
      isReference: false,
      opacity: 1,
      blendMode: 'source-over',
      vectors: [],
      tiles: new Map()
    };
    this.layers.splice(this.activeIndex + 1, 0, item);
    this.activeIndex = Math.min(this.activeIndex + 1, this.layers.length - 1);
    return true;
  }

  deleteActiveLayer(): boolean {
    return this.deleteLayerAt(this.activeIndex);
  }

  deleteLayerAt(index: number): boolean {
    if (this.layers.length <= 1 || index < 0 || index >= this.layers.length) return false;
    const removed = this.layers.splice(index, 1)[0];
    if (removed) {
      const cached = this.layerCaches.get(removed.id);
      if (cached) releaseCanvas(cached.canvas);
      this.layerCaches.delete(removed.id);
      this.layerVersions.delete(removed.id);
    }
    this.undoStack = this.undoStack.filter((e) => e.layerIndex !== index).map((e) => ({
      ...e,
      layerIndex: e.layerIndex > index ? e.layerIndex - 1 : e.layerIndex
    }));
    this.redoStack = this.redoStack.filter((e) => e.layerIndex !== index).map((e) => ({
      ...e,
      layerIndex: e.layerIndex > index ? e.layerIndex - 1 : e.layerIndex
    }));
    this.activeIndex = Math.max(0, Math.min(this.activeIndex, this.layers.length - 1));
    return true;
  }

  moveLayer(fromIndex: number, toIndex: number): boolean {
    if (
      fromIndex < 0 ||
      fromIndex >= this.layers.length ||
      toIndex < 0 ||
      toIndex >= this.layers.length ||
      fromIndex === toIndex
    ) {
      return false;
    }
    const [item] = this.layers.splice(fromIndex, 1);
    this.layers.splice(toIndex, 0, item);
    if (this.activeIndex === fromIndex) this.activeIndex = toIndex;
    return true;
  }

  setFrameHold(index: number, hold: number): void {
    const l = this.layers[index];
    if (l) l.frameHold = Math.max(1, Math.min(12, Math.round(hold)));
  }

  setAnimRole(index: number, role: AnimFrameRole): void {
    const l = this.layers[index];
    if (l) l.animRole = role;
  }

  getAnimationFrameSequence(): number[] {
    const seq: number[] = [];
    for (let i = 0; i < this.layers.length; i++) {
      const l = this.layers[i];
      if (l.animRole === 'background' || l.animRole === 'foreground') continue;
      const hold = Math.max(1, l.frameHold ?? 1);
      for (let h = 0; h < hold; h++) seq.push(i);
    }
    if (seq.length === 0) {
      for (let i = 0; i < this.layers.length; i++) seq.push(i);
    }
    return seq;
  }

  duplicateActiveLayer(): void {
    const src = this.getActiveLayer();
    const tiles = new Map<string, HTMLCanvasElement>();
    for (const [key, tile] of src.tiles.entries()) {
      const copy = this.createTileCanvas();
      copy.getContext('2d')?.drawImage(tile, 0, 0);
      tiles.set(key, copy);
    }
    const item: LayerItem = {
      id: `layer-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: `${src.name} Copy`,
      visible: src.visible,
      alphaLock: src.alphaLock,
      opacity: src.opacity,
      blendMode: src.blendMode,
      vectors: src.vectors.map((v) => ({ ...v })),
      tiles
    };
    this.layers.splice(this.activeIndex + 1, 0, item);
    this.activeIndex++;
  }

  toggleClippingMask(index: number): boolean {
    if (index <= 0 || index >= this.layers.length) return false;
    this.layers[index].clippingMask = !this.layers[index].clippingMask;
    return Boolean(this.layers[index].clippingMask);
  }

  toggleReferenceLayer(index: number): boolean {
    if (index < 0 || index >= this.layers.length) return false;
    const next = !this.layers[index].isReference;
    for (let i = 0; i < this.layers.length; i++) {
      this.layers[i].isReference = i === index ? next : false;
    }
    return next;
  }

  mergeDownActiveLayer(): boolean {
    if (this.activeIndex <= 0) return false;
    const top = this.layers[this.activeIndex];
    const bottom = this.layers[this.activeIndex - 1];
    const vectorsBefore = [...bottom.vectors];
    const patches: TilePatch[] = [];

    for (const v of top.vectors) {
      bottom.vectors.push({ ...v });
    }

    for (const [key, topTile] of top.tiles.entries()) {
      const { tx, ty } = parseTileKey(key);
      const existing = bottom.tiles.get(key);
      const before = existing
        ? existing.getContext('2d', { willReadFrequently: true })?.getImageData(0, 0, this.tilePx, this.tilePx) ?? null
        : null;
      const bTile = this.getOrCreateTile(bottom, tx, ty);
      const bCtx = bTile.getContext('2d', { willReadFrequently: true });
      if (!bCtx) continue;
      bCtx.save();
      bCtx.globalAlpha = top.opacity;
      bCtx.globalCompositeOperation = top.blendMode;
      bCtx.drawImage(topTile, 0, 0);
      bCtx.restore();
      const after = bCtx.getImageData(0, 0, this.tilePx, this.tilePx);
      patches.push({ key, before, after });
    }

    this.layers.splice(this.activeIndex, 1);
    this.activeIndex--;
    this.pushHistory({
      layerIndex: this.activeIndex,
      patches,
      vectorsBefore,
      vectorsAfter: [...bottom.vectors]
    });
    return true;
  }

  getTotalTileCount(): number {
    let total = 0;
    for (const l of this.layers) total += l.tiles.size + l.vectors.length;
    return total;
  }

  getActiveLayer(): LayerItem {
    return this.layers[this.activeIndex];
  }

  setBlendMode(index: number, mode: BlendMode): void {
    if (this.layers[index]) this.layers[index].blendMode = mode;
  }

  setOpacity(index: number, opacity: number): void {
    if (this.layers[index]) this.layers[index].opacity = Math.max(0, Math.min(1, opacity));
  }

  toggleVisibility(index: number): void {
    if (this.layers[index]) this.layers[index].visible = !this.layers[index].visible;
  }

  toggleAlphaLock(index: number): void {
    if (this.layers[index]) {
      this.layers[index].alphaLock = !this.layers[index].alphaLock;
      this.invalidateLayerCache(this.layers[index].id);
    }
  }

  private estimateHistoryBytes(): number {
    let bytes = 0;
    for (const stack of [this.undoStack, this.redoStack]) {
      for (const e of stack) {
        for (const p of e.patches) {
          if (p.before) bytes += p.before.data.byteLength;
          if (p.after) bytes += p.after.data.byteLength;
        }
      }
    }
    return bytes;
  }

  private pushHistory(entry: HistoryEntry, skipInvalidate = false): void {
    this.undoStack.push(entry);
    while (
      this.undoStack.length > MAX_UNDO_STEPS ||
      (this.undoStack.length > 1 && this.estimateHistoryBytes() > MAX_UNDO_RASTER_BYTES)
    ) {
      this.undoStack.shift();
    }
    this.redoStack = [];
    if (!skipInvalidate) {
      const layer = this.layers[entry.layerIndex];
      if (layer) this.invalidateLayerCache(layer.id);
    }
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(): boolean {
    const entry = this.undoStack.pop();
    if (!entry) return false;
    const layer = this.layers[entry.layerIndex];
    if (layer) {
      if (entry.vectorsBefore !== undefined) {
        layer.vectors = [...entry.vectorsBefore];
      }
      for (const patch of entry.patches) {
        if (!patch.before) {
          layer.tiles.delete(patch.key);
        } else {
          const { tx, ty } = parseTileKey(patch.key);
          const tile = this.getOrCreateTile(layer, tx, ty);
          tile.getContext('2d')?.putImageData(patch.before, 0, 0);
        }
      }
      this.invalidateLayerCache(layer.id);
    }
    this.redoStack.push(entry);
    return true;
  }

  redo(): boolean {
    const entry = this.redoStack.pop();
    if (!entry) return false;
    const layer = this.layers[entry.layerIndex];
    if (layer) {
      if (entry.vectorsAfter !== undefined) {
        layer.vectors = [...entry.vectorsAfter];
      }
      for (const patch of entry.patches) {
        if (!patch.after) {
          layer.tiles.delete(patch.key);
        } else {
          const { tx, ty } = parseTileKey(patch.key);
          const tile = this.getOrCreateTile(layer, tx, ty);
          tile.getContext('2d')?.putImageData(patch.after, 0, 0);
        }
      }
      this.invalidateLayerCache(layer.id);
    }
    this.undoStack.push(entry);
    return true;
  }

  /**
   * Menambahkan stroke/teks vektor beresolusi tak terbatas (0 pixelation pada zoom berapapun).
   * Jika cache bitmap layer cocok dengan transform saat ini, gambar HANYA stroke baru (O(1)).
   */
  addVectorItems(items: VectorStrokeItem[], transform?: CanvasTransform): void {
    const layer = this.getActiveLayer();
    const vectorsBefore = [...layer.vectors];
    for (const it of items) {
      layer.vectors.push(it);
    }
    this.pushHistory(
      {
        layerIndex: this.activeIndex,
        patches: [],
        vectorsBefore,
        vectorsAfter: [...layer.vectors]
      },
      true
    );

    const curVer = this.layerVersions.get(layer.id) ?? 0;
    const cache = this.layerCaches.get(layer.id);
    if (
      transform &&
      cache &&
      cache.version === curVer &&
      cache.transformKey === this.getTransformKey(transform)
    ) {
      const cCtx = cache.ctx;
      cCtx.save();
      cCtx.setTransform(
        transform.scale * this.dpr,
        0,
        0,
        transform.scale * this.dpr,
        transform.tx * this.dpr,
        transform.ty * this.dpr
      );
      const viewBounds: VectorBBox = {
        minX: -transform.tx / transform.scale,
        minY: -transform.ty / transform.scale,
        maxX: (this.viewW - transform.tx) / transform.scale,
        maxY: (this.viewH - transform.ty) / transform.scale
      };
      this.renderVectorsToContext(cCtx, items, viewBounds, layer.alphaLock);
      cCtx.restore();
      const nextVer = curVer + 1;
      this.layerVersions.set(layer.id, nextVer);
      cache.version = nextVer;
    } else {
      this.invalidateLayerCache(layer.id);
    }
  }

  drawToActiveLayer(bbox: VectorBBox, drawFn: (ctx: CanvasRenderingContext2D) => void): void {
    const layer = this.getActiveLayer();
    const tx0 = Math.floor(bbox.minX / TILE_SIZE);
    const tx1 = Math.floor(bbox.maxX / TILE_SIZE);
    const ty0 = Math.floor(bbox.minY / TILE_SIZE);
    const ty1 = Math.floor(bbox.maxY / TILE_SIZE);

    const patches: TilePatch[] = [];
    for (let tx = tx0; tx <= tx1; tx++) {
      for (let ty = ty0; ty <= ty1; ty++) {
        const key = tileKey(tx, ty);
        const existing = layer.tiles.get(key);
        const before = existing
          ? existing.getContext('2d', { willReadFrequently: true })?.getImageData(0, 0, this.tilePx, this.tilePx) ?? null
          : null;

        const tile = this.getOrCreateTile(layer, tx, ty);
        const ctx = tile.getContext('2d', { willReadFrequently: true });
        if (!ctx) continue;

        ctx.save();
        ctx.setTransform(this.dpr, 0, 0, this.dpr, -tx * TILE_SIZE * this.dpr, -ty * TILE_SIZE * this.dpr);
        if (layer.alphaLock) ctx.globalCompositeOperation = 'source-atop';
        drawFn(ctx);
        ctx.restore();

        const after = ctx.getImageData(0, 0, this.tilePx, this.tilePx);
        patches.push({ key, before, after });
      }
    }
    this.pushHistory({ layerIndex: this.activeIndex, patches });
  }

  clearActiveLayer(): void {
    const layer = this.getActiveLayer();
    const vectorsBefore = [...layer.vectors];
    const patches: TilePatch[] = [];
    for (const [key, tile] of layer.tiles.entries()) {
      const ctx = tile.getContext('2d', { willReadFrequently: true });
      if (!ctx) continue;
      const before = ctx.getImageData(0, 0, this.tilePx, this.tilePx);
      patches.push({ key, before, after: null });
    }
    layer.tiles.clear();
    layer.vectors = [];
    this.pushHistory({
      layerIndex: this.activeIndex,
      patches,
      vectorsBefore,
      vectorsAfter: []
    });
  }

  flipActiveLayer(horizontal: boolean): void {
    const layer = this.getActiveLayer();
    if (layer.tiles.size === 0 && layer.vectors.length === 0) return;
    const bounds = this.getContentBounds();
    const cx = bounds.minX + bounds.width * 0.5;
    const cy = bounds.minY + bounds.height * 0.5;

    const vectorsBefore = [...layer.vectors];
    layer.vectors = layer.vectors.map((v) => {
      if (v.kind === 'stroke' && v.points) {
        const pts = v.points.map((p) => ({
          ...p,
          x: horizontal ? 2 * cx - p.x : p.x,
          y: horizontal ? p.y : 2 * cy - p.y
        }));
        return {
          ...v,
          points: pts,
          bbox: {
            minX: horizontal ? 2 * cx - v.bbox.maxX : v.bbox.minX,
            maxX: horizontal ? 2 * cx - v.bbox.minX : v.bbox.maxX,
            minY: horizontal ? v.bbox.minY : 2 * cy - v.bbox.maxY,
            maxY: horizontal ? v.bbox.maxY : 2 * cy - v.bbox.minY
          }
        };
      }
      return v;
    });

    this.pushHistory({
      layerIndex: this.activeIndex,
      patches: [],
      vectorsBefore,
      vectorsAfter: [...layer.vectors]
    });
  }

  floodFillAt(worldX: number, worldY: number, hexColor: string, tolerance = 28): boolean {
    const layer = this.getActiveLayer();
    const centerTx = Math.floor(worldX / TILE_SIZE);
    const centerTy = Math.floor(worldY / TILE_SIZE);

    const span = 3;
    const ox = (centerTx - 1) * TILE_SIZE;
    const oy = (centerTy - 1) * TILE_SIZE;
    const workPx = TILE_SIZE * span * this.dpr;

    const work = document.createElement('canvas');
    work.width = workPx;
    work.height = workPx;
    const wCtx = work.getContext('2d', { willReadFrequently: true });
    if (!wCtx) return false;

    const refLayer = this.layers.find((l) => l.isReference && l.visible);
    const sourceLayer = refLayer ?? layer;

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const tx = centerTx + dx;
        const ty = centerTy + dy;
        const existing = sourceLayer.tiles.get(tileKey(tx, ty));
        if (existing) {
          wCtx.drawImage(existing, (dx + 1) * this.tilePx, (dy + 1) * this.tilePx);
        }
      }
    }

    // Rasterize vector strokes dalam area 3x3 sementara sebagai batas flood-fill
    wCtx.save();
    wCtx.setTransform(this.dpr, 0, 0, this.dpr, -ox * this.dpr, -oy * this.dpr);
    this.renderVectorsToContext(wCtx, sourceLayer.vectors, {
      minX: ox,
      minY: oy,
      maxX: ox + TILE_SIZE * span,
      maxY: oy + TILE_SIZE * span
    }, sourceLayer.alphaLock);
    wCtx.restore();

    const px = Math.floor((worldX - ox) * this.dpr);
    const py = Math.floor((worldY - oy) * this.dpr);
    if (px < 0 || py < 0 || px >= workPx || py >= workPx) return false;

    const imgData = wCtx.getImageData(0, 0, workPx, workPx);
    const beforeRefAlpha = refLayer && refLayer !== layer ? new Uint8ClampedArray(imgData.data) : null;
    const wasm = getWasmCore();
    if (wasm) {
      let c = hexColor.replace('#', '');
      if (c.length === 3) c = c.split('').map((ch) => ch + ch).join('');
      const num = parseInt(c, 16);
      const fr = (num >> 16) & 255;
      const fg = (num >> 8) & 255;
      const fb = num & 255;
      const ptr = wasm.alloc_pixel_buf(imgData.data.length);
      const inView = getWasmU8View(ptr, imgData.data.length);
      if (inView) {
        inView.set(imgData.data);
        wasm.flood_fill_rgba(ptr, workPx, workPx, px, py, fr, fg, fb, 255, tolerance);
        const outView = getWasmU8View(ptr, imgData.data.length);
        if (outView) imgData.data.set(outView);
      }
    } else {
      // Pure-TS scanline fallback (no external q-floodfill dependency)
      let c = hexColor.replace('#', '');
      if (c.length === 3) c = c.split('').map((ch) => ch + ch).join('');
      const num = parseInt(c, 16);
      const fr = (num >> 16) & 255;
      const fg = (num >> 8) & 255;
      const fb = num & 255;
      const d = imgData.data;
      const sIdx = (py * workPx + px) * 4;
      const [sr, sg, sb, sa] = [d[sIdx], d[sIdx + 1], d[sIdx + 2], d[sIdx + 3]];
      if (Math.abs(sr - fr) > 2 || Math.abs(sg - fg) > 2 || Math.abs(sb - fb) > 2 || sa < 250) {
        const seen = new Uint8Array(workPx * workPx);
        const stack = [px, py];
        while (stack.length > 0) {
          const cy = stack.pop()!;
          const cx = stack.pop()!;
          if (cx < 0 || cy < 0 || cx >= workPx || cy >= workPx) continue;
          const p = cy * workPx + cx;
          if (seen[p]) continue;
          const i = p * 4;
          if (Math.max(Math.abs(d[i] - sr), Math.abs(d[i + 1] - sg), Math.abs(d[i + 2] - sb), Math.abs(d[i + 3] - sa)) > tolerance) continue;
          seen[p] = 1;
          d[i] = fr; d[i + 1] = fg; d[i + 2] = fb; d[i + 3] = 255;
          stack.push(cx + 1, cy, cx - 1, cy, cx, cy + 1, cx, cy - 1);
        }
      }
    }

    // Jika mengisi menggunakan Reference Layer terpisah, tulis hanya piksel isi baru ke layer aktif
    if (beforeRefAlpha) {
      const outData = wCtx.createImageData(workPx, workPx);
      for (let i = 0; i < imgData.data.length; i += 4) {
        const changed =
          imgData.data[i] !== beforeRefAlpha[i] ||
          imgData.data[i + 1] !== beforeRefAlpha[i + 1] ||
          imgData.data[i + 2] !== beforeRefAlpha[i + 2] ||
          imgData.data[i + 3] !== beforeRefAlpha[i + 3];
        if (changed) {
          outData.data[i] = imgData.data[i];
          outData.data[i + 1] = imgData.data[i + 1];
          outData.data[i + 2] = imgData.data[i + 2];
          outData.data[i + 3] = imgData.data[i + 3];
        }
      }
      wCtx.clearRect(0, 0, workPx, workPx);
      wCtx.putImageData(outData, 0, 0);
      // Gabungkan di atas piksel existing pada active layer
      const existingCanvas = document.createElement('canvas');
      existingCanvas.width = workPx;
      existingCanvas.height = workPx;
      const eCtx = existingCanvas.getContext('2d');
      if (eCtx) {
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            const existing = layer.tiles.get(tileKey(centerTx + dx, centerTy + dy));
            if (existing) eCtx.drawImage(existing, (dx + 1) * this.tilePx, (dy + 1) * this.tilePx);
          }
        }
        eCtx.drawImage(work, 0, 0);
        wCtx.clearRect(0, 0, workPx, workPx);
        wCtx.drawImage(existingCanvas, 0, 0);
      }
      releaseCanvas(existingCanvas);
    } else {
      wCtx.putImageData(imgData, 0, 0);
    }

    const patches: TilePatch[] = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const tx = centerTx + dx;
        const ty = centerTy + dy;
        const key = tileKey(tx, ty);
        const existing = layer.tiles.get(key);
        const before = existing
          ? existing.getContext('2d', { willReadFrequently: true })?.getImageData(0, 0, this.tilePx, this.tilePx) ?? null
          : null;

        const subData = wCtx.getImageData((dx + 1) * this.tilePx, (dy + 1) * this.tilePx, this.tilePx, this.tilePx);
        let hasInk = false;
        for (let i = 3; i < subData.data.length; i += 4) {
          if (subData.data[i] > 0) {
            hasInk = true;
            break;
          }
        }
        if (hasInk || existing) {
          const tile = this.getOrCreateTile(layer, tx, ty);
          tile.getContext('2d')?.putImageData(subData, 0, 0);
          patches.push({ key, before, after: subData });
        }
      }
    }

    this.pushHistory({ layerIndex: this.activeIndex, patches });
    releaseCanvas(work);
    return patches.length > 0;
  }

  applyAdjustment(params: AdjustmentParams): void {
    const layer = this.getActiveLayer();
    const patches: TilePatch[] = [];
    const temp = this.createTileCanvas();
    const tCtx = temp.getContext('2d');
    if (!tCtx) return;

    for (const [key, tile] of layer.tiles.entries()) {
      const ctx = tile.getContext('2d', { willReadFrequently: true });
      if (!ctx) continue;
      const before = ctx.getImageData(0, 0, this.tilePx, this.tilePx);
      tCtx.clearRect(0, 0, this.tilePx, this.tilePx);
      tCtx.drawImage(tile, 0, 0);
      applyCanvasFilter(temp, tile, params);
      const after = ctx.getImageData(0, 0, this.tilePx, this.tilePx);
      patches.push({ key, before, after });
    }
    this.pushHistory({ layerIndex: this.activeIndex, patches });
  }

  transformSelectionRect(
    rect: { x: number; y: number; w: number; h: number },
    dx: number,
    dy: number,
    scale: number,
    angleDeg: number
  ): void {
    if (rect.w < 4 || rect.h < 4) return;
    const layer = this.getActiveLayer();
    const cx = rect.x + rect.w * 0.5;
    const cy = rect.y + rect.h * 0.5;
    const rad = (angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);

    const vectorsBefore = [...layer.vectors];
    layer.vectors = layer.vectors.map((v) => {
      const intersects =
        v.bbox.maxX >= rect.x &&
        v.bbox.minX <= rect.x + rect.w &&
        v.bbox.maxY >= rect.y &&
        v.bbox.minY <= rect.y + rect.h;
      if (!intersects || !v.points) return v;

      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      const pts = v.points.map((p) => {
        const px = (p.x - cx) * scale;
        const py = (p.y - cy) * scale;
        const nx = cx + dx + px * cos - py * sin;
        const ny = cy + dy + px * sin + py * cos;
        if (nx < minX) minX = nx;
        if (nx > maxX) maxX = nx;
        if (ny < minY) minY = ny;
        if (ny > maxY) maxY = ny;
        return { ...p, x: nx, y: ny };
      });
      const pad = (v.preset?.size ?? 12) * 2;
      return {
        ...v,
        points: pts,
        bbox: { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad }
      };
    });

    this.pushHistory({
      layerIndex: this.activeIndex,
      patches: [],
      vectorsBefore,
      vectorsAfter: [...layer.vectors]
    });
  }

  private renderVectorsToContext(
    ctx: CanvasRenderingContext2D,
    vectors: VectorStrokeItem[],
    viewBounds: VectorBBox,
    alphaLock: boolean,
    renderScale = 1
  ): void {
    for (const item of vectors) {
      if (
        item.bbox.maxX < viewBounds.minX ||
        item.bbox.minX > viewBounds.maxX ||
        item.bbox.maxY < viewBounds.minY ||
        item.bbox.minY > viewBounds.maxY
      ) {
        continue;
      }

      // LOD micro-dot for strokes smaller than 1.5px on screen when zoomed far out
      if (
        item.kind === 'stroke' &&
        renderScale < 0.35 &&
        (item.bbox.maxX - item.bbox.minX) * renderScale < 1.5 &&
        (item.bbox.maxY - item.bbox.minY) * renderScale < 1.5 &&
        item.points &&
        item.points.length > 0
      ) {
        ctx.save();
        if (alphaLock && !item.preset?.isEraser) ctx.globalCompositeOperation = 'source-atop';
        else if (item.preset?.isEraser) ctx.globalCompositeOperation = 'destination-out';
        ctx.fillStyle = item.preset?.isEraser ? '#000' : item.color;
        ctx.globalAlpha = Math.max(0.35, item.preset?.maxOpacity ?? 0.8);
        const p0 = item.points[0];
        const r = Math.max(0.75 / renderScale, (item.preset?.size ?? 4) * 0.5);
        ctx.beginPath();
        ctx.arc(p0.x, p0.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        continue;
      }

      ctx.save();
      if (alphaLock && !item.preset?.isEraser) {
        ctx.globalCompositeOperation = 'source-atop';
      }

      if (item.kind === 'text' && item.text && item.x !== undefined && item.y !== undefined) {
        ctx.fillStyle = item.color;
        ctx.font = `700 ${item.fontSize ?? 28}px Inter, system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(item.text, item.x, item.y);
      } else if (item.kind === 'stroke' && item.points && item.preset) {
        if (item.preset.isFlower && item.flowerId) {
          const strokePts = computeStrokePoints(item.points, item.preset, this.pressureMode);
          renderFlowerStroke(ctx, strokePts, item.flowerId);
        } else {
          const eng = item.preset.isEraser ? 'ink' : (item.preset.engine ?? 'ink');
          const canCacheBitmap =
            eng !== 'ink' &&
            eng !== 'sumie' &&
            !(item.preset.wetMix && item.preset.wetMix > 0.02);
          if (canCacheBitmap) {
            let cached = this.strokeBitmapCache.get(item);
            if (!cached) {
              const bw = Math.ceil(item.bbox.maxX - item.bbox.minX);
              const bh = Math.ceil(item.bbox.maxY - item.bbox.minY);
              if (bw > 2 && bh > 2 && bw <= 1024 && bh <= 1024) {
                const off = document.createElement('canvas');
                off.width = bw;
                off.height = bh;
                const offCtx = off.getContext('2d');
                if (offCtx) {
                  offCtx.translate(-item.bbox.minX, -item.bbox.minY);
                  renderPerfectFreehandStroke(
                    offCtx,
                    item.points,
                    item.preset,
                    item.color,
                    this.pressureMode,
                    true,
                    1
                  );
                  cached = { canvas: off, bx: item.bbox.minX, by: item.bbox.minY, bw, bh };
                  this.strokeBitmapCache.set(item, cached);
                }
              }
            }
            if (cached) {
              ctx.drawImage(cached.canvas, cached.bx, cached.by, cached.bw, cached.bh);
              ctx.restore();
              continue;
            }
          }
          renderPerfectFreehandStroke(
            ctx,
            item.points,
            item.preset,
            item.color,
            this.pressureMode,
            true,
            renderScale
          );
        }
      }
      ctx.restore();
    }
  }

  private getOrRenderLayerSource(
    layer: LayerItem,
    transform: CanvasTransform,
    viewBounds: VectorBBox,
    tx0: number,
    tx1: number,
    ty0: number,
    ty1: number,
    curKey: string,
    fastNav: boolean
  ): HTMLCanvasElement {
    const curVer = this.layerVersions.get(layer.id) ?? 0;
    let cache = this.layerCaches.get(layer.id);
    if (!cache) {
      const c = document.createElement('canvas');
      c.width = this.layerBuf.width;
      c.height = this.layerBuf.height;
      const cCtx = c.getContext('2d');
      if (cCtx) {
        cache = {
          canvas: c,
          ctx: cCtx,
          version: -1,
          transformKey: '',
          scale: transform.scale,
          tx: transform.tx,
          ty: transform.ty
        };
        this.layerCaches.set(layer.id, cache);
      }
    }

    if (cache && cache.version === curVer && cache.transformKey === curKey) {
      // LRU refresh on hit
      this.layerCaches.delete(layer.id);
      this.layerCaches.set(layer.id, cache);
      return cache.canvas;
    }
    if (this.layerCaches.size > MAX_ACTIVE_LAYER_CACHES) {
      const oldestId = this.layerCaches.keys().next().value;
      if (oldestId && oldestId !== layer.id) {
        const old = this.layerCaches.get(oldestId);
        if (old) {
          old.canvas.width = 0;
          old.canvas.height = 0;
        }
        this.layerCaches.delete(oldestId);
      }
    }
    if (fastNav && cache && cache.version === curVer && cache.transformKey !== '') {
      const bCtx = this.layerBufCtx;
      bCtx.save();
      bCtx.setTransform(1, 0, 0, 1, 0, 0);
      bCtx.clearRect(0, 0, this.layerBuf.width, this.layerBuf.height);
      const relScale = transform.scale / cache.scale;
      const relTx = (transform.tx - cache.tx * relScale) * this.dpr;
      const relTy = (transform.ty - cache.ty * relScale) * this.dpr;
      bCtx.setTransform(relScale, 0, 0, relScale, relTx, relTy);
      bCtx.drawImage(cache.canvas, 0, 0);
      bCtx.restore();
      return this.layerBuf;
    }

    const drawTarget = cache ? cache.ctx : this.layerBufCtx;
    const drawW = cache ? cache.canvas.width : this.layerBuf.width;
    const drawH = cache ? cache.canvas.height : this.layerBuf.height;
    drawTarget.save();
    drawTarget.setTransform(1, 0, 0, 1, 0, 0);
    drawTarget.clearRect(0, 0, drawW, drawH);
    drawTarget.imageSmoothingEnabled = true;
    drawTarget.imageSmoothingQuality = fastNav ? 'low' : 'high';
    drawTarget.setTransform(
      transform.scale * this.dpr,
      0,
      0,
      transform.scale * this.dpr,
      transform.tx * this.dpr,
      transform.ty * this.dpr
    );

    // Sparse tile iteration: O(existing tiles) instead of O(viewport^2) when zoomed far out
    for (const [key, tile] of layer.tiles.entries()) {
      const comma = key.indexOf(',');
      if (comma === -1) continue;
      const tx = Number(key.slice(0, comma));
      const ty = Number(key.slice(comma + 1));
      if (tx >= tx0 && tx <= tx1 && ty >= ty0 && ty <= ty1) {
        drawTarget.drawImage(tile, tx * TILE_SIZE, ty * TILE_SIZE, TILE_SIZE, TILE_SIZE);
      }
    }

    this.renderVectorsToContext(drawTarget, layer.vectors, viewBounds, layer.alphaLock, transform.scale);
    drawTarget.restore();

    if (cache) {
      cache.version = curVer;
      cache.transformKey = curKey;
      cache.scale = transform.scale;
      cache.tx = transform.tx;
      cache.ty = transform.ty;
      return cache.canvas;
    }
    return this.layerBuf;
  }

  private drawTintedGhost(
    targetCtx: CanvasRenderingContext2D,
    src: HTMLCanvasElement,
    tintColor: string,
    alpha: number
  ): void {
    const bCtx = this.layerBufCtx;
    bCtx.save();
    bCtx.setTransform(1, 0, 0, 1, 0, 0);
    bCtx.clearRect(0, 0, this.layerBuf.width, this.layerBuf.height);
    bCtx.drawImage(src, 0, 0);
    bCtx.globalCompositeOperation = 'source-in';
    bCtx.fillStyle = tintColor;
    bCtx.fillRect(0, 0, this.layerBuf.width, this.layerBuf.height);
    bCtx.restore();

    targetCtx.save();
    targetCtx.setTransform(1, 0, 0, 1, 0, 0);
    targetCtx.globalAlpha = alpha;
    targetCtx.globalCompositeOperation = 'source-over';
    targetCtx.drawImage(this.layerBuf, 0, 0);
    targetCtx.restore();
  }

  /**
   * Merender seluruh layer (vektor + tile) dengan per-layer offscreen cache O(1),
   * mode fastNav (blit cache saat pan/zoom agar 120fps), serta Background/Foreground & Onion Skin 2-arah untuk Animasi.
   */
  compositeViewport(
    targetCtx: CanvasRenderingContext2D,
    transform: CanvasTransform,
    viewW: number,
    viewH: number,
    fastNav = false
  ): void {
    targetCtx.save();
    targetCtx.setTransform(1, 0, 0, 1, 0, 0);

    const hasFixedBounds =
      this.canvasMode !== 'infinity' && this.canvasWidth > 0 && this.canvasHeight > 0;
    if (hasFixedBounds) {
      targetCtx.fillStyle = '#12141a';
      targetCtx.fillRect(0, 0, viewW * this.dpr, viewH * this.dpr);

      targetCtx.save();
      targetCtx.setTransform(
        transform.scale * this.dpr,
        0,
        0,
        transform.scale * this.dpr,
        transform.tx * this.dpr,
        transform.ty * this.dpr
      );
      targetCtx.shadowColor = 'rgba(0,0,0,0.45)';
      targetCtx.shadowBlur = 18;
      targetCtx.fillStyle = this.backgroundColor;
      targetCtx.fillRect(0, 0, this.canvasWidth, this.canvasHeight);
      targetCtx.shadowBlur = 0;
      targetCtx.strokeStyle = 'rgba(255,255,255,0.16)';
      targetCtx.lineWidth = 1.5 / Math.max(0.1, transform.scale);
      targetCtx.strokeRect(0, 0, this.canvasWidth, this.canvasHeight);

      targetCtx.beginPath();
      targetCtx.rect(0, 0, this.canvasWidth, this.canvasHeight);
      targetCtx.clip();
      targetCtx.setTransform(1, 0, 0, 1, 0, 0);
    } else {
      targetCtx.fillStyle = this.backgroundColor;
      targetCtx.fillRect(0, 0, viewW * this.dpr, viewH * this.dpr);
    }

    if (this.paperGrain !== 'none') {
      const pat = getPaperGrainPattern(targetCtx, this.paperGrain);
      if (pat) {
        targetCtx.save();
        targetCtx.globalAlpha = this.paperGrain === 'coldpress' ? 0.11 : 0.08;
        targetCtx.globalCompositeOperation = 'overlay';
        targetCtx.fillStyle = pat;
        targetCtx.fillRect(0, 0, viewW * this.dpr, viewH * this.dpr);
        targetCtx.restore();
      }
    }

    const safeScale = Math.max(1e-6, transform.scale);
    const worldLeft = -transform.tx / safeScale;
    const worldTop = -transform.ty / safeScale;
    const worldRight = (viewW - transform.tx) / safeScale;
    const worldBottom = (viewH - transform.ty) / safeScale;
    const viewBounds: VectorBBox = { minX: worldLeft, minY: worldTop, maxX: worldRight, maxY: worldBottom };

    const tx0 = Math.floor(worldLeft / TILE_SIZE);
    const tx1 = Math.floor(worldRight / TILE_SIZE);
    const ty0 = Math.floor(worldTop / TILE_SIZE);
    const ty1 = Math.floor(worldBottom / TILE_SIZE);
    const curKey = this.getTransformKey(transform);

    if (this.canvasMode === 'animation') {
      // 1. Background layers (pinned behind every frame)
      for (const layer of this.layers) {
        if (layer.animRole !== 'background' || !layer.visible || layer.opacity <= 0) continue;
        const src = this.getOrRenderLayerSource(layer, transform, viewBounds, tx0, tx1, ty0, ty1, curKey, fastNav);
        targetCtx.globalAlpha = layer.opacity;
        targetCtx.globalCompositeOperation = layer.blendMode;
        targetCtx.drawImage(src, 0, 0);
      }

      // 2. Two-way color-tinted Onion Skinning (Past = Red, Future = Green)
      if (!this.isPlayingAnimation && this.onionSkin) {
        const frameIndices = this.layers
          .map((l, i) => ({ l, i }))
          .filter((x) => x.l.animRole !== 'background' && x.l.animRole !== 'foreground')
          .map((x) => x.i);
        const pos = frameIndices.indexOf(this.activeIndex);
        if (pos !== -1) {
          for (let d = 1; d <= this.onionFrames; d++) {
            const alpha = this.onionOpacity * Math.pow(0.55, d - 1);
            if (pos - d >= 0) {
              const pastLayer = this.layers[frameIndices[pos - d]];
              const src = this.getOrRenderLayerSource(pastLayer, transform, viewBounds, tx0, tx1, ty0, ty1, curKey, fastNav);
              this.drawTintedGhost(targetCtx, src, '#ef4444', alpha);
            }
            if (pos + d < frameIndices.length) {
              const futLayer = this.layers[frameIndices[pos + d]];
              const src = this.getOrRenderLayerSource(futLayer, transform, viewBounds, tx0, tx1, ty0, ty1, curKey, fastNav);
              this.drawTintedGhost(targetCtx, src, '#22c55e', alpha);
            }
          }
        }
      }

      // 3. Active frame
      const active = this.layers[this.activeIndex];
      if (active && active.animRole !== 'background' && active.animRole !== 'foreground' && active.opacity > 0) {
        const src = this.getOrRenderLayerSource(active, transform, viewBounds, tx0, tx1, ty0, ty1, curKey, fastNav);
        targetCtx.globalAlpha = active.opacity;
        targetCtx.globalCompositeOperation = active.blendMode;
        targetCtx.drawImage(src, 0, 0);
      }

      // 4. Foreground layers (pinned in front of every frame)
      for (const layer of this.layers) {
        if (layer.animRole !== 'foreground' || !layer.visible || layer.opacity <= 0) continue;
        const src = this.getOrRenderLayerSource(layer, transform, viewBounds, tx0, tx1, ty0, ty1, curKey, fastNav);
        targetCtx.globalAlpha = layer.opacity;
        targetCtx.globalCompositeOperation = layer.blendMode;
        targetCtx.drawImage(src, 0, 0);
      }

      if (hasFixedBounds) targetCtx.restore();
      targetCtx.restore();
      return;
    }

    let hasClipBase = false;
    for (let idx = 0; idx < this.layers.length; idx++) {
      const layer = this.layers[idx];
      const isOnion = !this.isPlayingAnimation && this.onionSkin && idx === this.activeIndex - 1;
      if (!isOnion && (!layer.visible || layer.opacity <= 0)) {
        if (!layer.clippingMask) hasClipBase = false;
        continue;
      }

      let layerSource = this.getOrRenderLayerSource(
        layer,
        transform,
        viewBounds,
        tx0,
        tx1,
        ty0,
        ty1,
        curKey,
        fastNav
      );

      if (layer.clippingMask && hasClipBase) {
        const bCtx = this.layerBufCtx;
        bCtx.save();
        bCtx.setTransform(1, 0, 0, 1, 0, 0);
        bCtx.clearRect(0, 0, this.layerBuf.width, this.layerBuf.height);
        bCtx.drawImage(layerSource, 0, 0);
        bCtx.globalCompositeOperation = 'destination-in';
        bCtx.drawImage(this.clipBaseBuf, 0, 0);
        bCtx.restore();
        layerSource = this.layerBuf;
      } else if (!layer.clippingMask) {
        this.clipBaseCtx.save();
        this.clipBaseCtx.setTransform(1, 0, 0, 1, 0, 0);
        this.clipBaseCtx.clearRect(0, 0, this.clipBaseBuf.width, this.clipBaseBuf.height);
        this.clipBaseCtx.drawImage(layerSource, 0, 0);
        this.clipBaseCtx.restore();
        hasClipBase = true;
      }

      targetCtx.globalAlpha = isOnion ? Math.min(0.25, layer.opacity) : layer.opacity;
      targetCtx.globalCompositeOperation = layer.blendMode;
      targetCtx.drawImage(layerSource, 0, 0);
    }
    if (hasFixedBounds) {
      targetCtx.restore();
    }
    targetCtx.restore();
  }

  renderLayerThumbnailToCanvas(layerIndex: number, targetCanvas: HTMLCanvasElement): void {
    const layer = this.layers[layerIndex];
    const ctx = targetCanvas.getContext('2d');
    if (!layer || !ctx) return;

    const tw = targetCanvas.width;
    const th = targetCanvas.height;
    const bounds = this.getContentBounds();
    const bw = Math.max(1, bounds.width);
    const bh = Math.max(1, bounds.height);
    const scale = Math.min(tw / bw, th / bh);
    const ox = (tw - bw * scale) * 0.5 - bounds.minX * scale;
    const oy = (th - bh * scale) * 0.5 - bounds.minY * scale;

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.backgroundColor;
    ctx.fillRect(0, 0, tw, th);
    ctx.setTransform(scale, 0, 0, scale, ox, oy);

    for (const [key, tile] of layer.tiles.entries()) {
      const { tx, ty } = parseTileKey(key);
      ctx.drawImage(tile, tx * TILE_SIZE, ty * TILE_SIZE, TILE_SIZE, TILE_SIZE);
    }
    this.renderVectorsToContext(
      ctx,
      layer.vectors,
      {
        minX: bounds.minX,
        minY: bounds.minY,
        maxX: bounds.minX + bw,
        maxY: bounds.minY + bh
      },
      layer.alphaLock
    );
    ctx.restore();
  }

  getContentBounds(): { minX: number; minY: number; width: number; height: number } {
    if (this.canvasMode !== 'infinity' && this.canvasWidth > 0 && this.canvasHeight > 0) {
      return { minX: 0, minY: 0, width: this.canvasWidth, height: this.canvasHeight };
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const layer of this.layers) {
      for (const key of layer.tiles.keys()) {
        const { tx, ty } = parseTileKey(key);
        minX = Math.min(minX, tx * TILE_SIZE);
        maxX = Math.max(maxX, (tx + 1) * TILE_SIZE);
        minY = Math.min(minY, ty * TILE_SIZE);
        maxY = Math.max(maxY, (ty + 1) * TILE_SIZE);
      }
      for (const v of layer.vectors) {
        minX = Math.min(minX, v.bbox.minX);
        maxX = Math.max(maxX, v.bbox.maxX);
        minY = Math.min(minY, v.bbox.minY);
        maxY = Math.max(maxY, v.bbox.maxY);
      }
    }

    if (!Number.isFinite(minX)) {
      return { minX: 0, minY: 0, width: this.viewW, height: this.viewH };
    }

    return {
      minX,
      minY,
      width: Math.max(64, maxX - minX),
      height: Math.max(64, maxY - minY)
    };
  }

  private getSafeExportScale(bounds: { width: number; height: number }): number {
    const rawW = Math.max(1, bounds.width * this.dpr);
    const rawH = Math.max(1, bounds.height * this.dpr);
    const fit = Math.min(1, MAX_EXPORT_DIM / rawW, MAX_EXPORT_DIM / rawH);
    return this.dpr * fit;
  }

  private renderLayerToFlatCanvas(
    layer: LayerItem,
    bounds: { minX: number; minY: number; width: number; height: number },
    exportScale = this.getSafeExportScale(bounds)
  ): HTMLCanvasElement {
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(bounds.width * exportScale));
    out.height = Math.max(1, Math.round(bounds.height * exportScale));
    const ctx = out.getContext('2d');
    if (ctx) {
      ctx.save();
      ctx.setTransform(exportScale, 0, 0, exportScale, -bounds.minX * exportScale, -bounds.minY * exportScale);
      for (const [key, tile] of layer.tiles.entries()) {
        const { tx, ty } = parseTileKey(key);
        ctx.drawImage(tile, tx * TILE_SIZE, ty * TILE_SIZE, TILE_SIZE, TILE_SIZE);
      }
      this.renderVectorsToContext(
        ctx,
        layer.vectors,
        {
          minX: bounds.minX,
          minY: bounds.minY,
          maxX: bounds.minX + bounds.width,
          maxY: bounds.minY + bounds.height
        },
        layer.alphaLock
      );
      ctx.restore();
    }
    return out;
  }

  async exportPngBlob(includeBg: boolean): Promise<Blob> {
    const bounds = this.getContentBounds();
    const exportScale = this.getSafeExportScale(bounds);
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(bounds.width * exportScale));
    out.height = Math.max(1, Math.round(bounds.height * exportScale));
    const ctx = out.getContext('2d');
    if (!ctx) throw new Error('Gagal membuat canvas ekspor');

    if (includeBg) {
      ctx.fillStyle = this.backgroundColor;
      ctx.fillRect(0, 0, out.width, out.height);
    }
    for (const layer of this.layers) {
      if (!layer.visible || layer.opacity <= 0) continue;
      const flat = this.renderLayerToFlatCanvas(layer, bounds, exportScale);
      ctx.globalAlpha = layer.opacity;
      ctx.globalCompositeOperation = layer.blendMode;
      ctx.drawImage(flat, 0, 0);
      releaseCanvas(flat);
    }
    return new Promise((resolve, reject) => {
      out.toBlob((blob) => {
        releaseCanvas(out);
        if (blob) resolve(blob);
        else reject(new Error('Gagal menghasilkan file PNG'));
      }, 'image/png');
    });
  }

  async exportPsdBlob(): Promise<Blob> {
    const { writePsd } = await import('ag-psd');
    const bounds = this.getContentBounds();
    const exportScale = this.getSafeExportScale(bounds);
    const toPsdBlend = (m: BlendMode) => {
      if (m === 'source-over') return 'normal';
      if (m === 'color-dodge') return 'color dodge';
      if (m === 'color-burn') return 'color burn';
      if (m === 'hard-light') return 'hard light';
      if (m === 'soft-light') return 'soft light';
      return m;
    };
    const flatCanvases: HTMLCanvasElement[] = [];
    try {
      const buffer = writePsd({
        width: Math.max(1, Math.round(bounds.width * exportScale)),
        height: Math.max(1, Math.round(bounds.height * exportScale)),
        children: this.layers.map((l) => {
          const flat = this.renderLayerToFlatCanvas(l, bounds, exportScale);
          flatCanvases.push(flat);
          return {
            name: l.name,
            hidden: !l.visible,
            clipping: Boolean(l.clippingMask),
            opacity: l.opacity,
            blendMode: toPsdBlend(l.blendMode),
            canvas: flat
          };
        })
      });
      return new Blob([buffer], { type: 'application/octet-stream' });
    } finally {
      for (const c of flatCanvases) releaseCanvas(c);
    }
  }

  async exportSvgBlob(): Promise<Blob> {
    const pngBlob = await this.exportPngBlob(true);
    const dataUrl = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result as string);
      reader.readAsDataURL(pngBlob);
    });
    const bounds = this.getContentBounds();
    const w = Math.round(bounds.width * this.dpr);
    const h = Math.round(bounds.height * this.dpr);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><image href="${dataUrl}" width="${w}" height="${h}"/></svg>`;
    return new Blob([svg], { type: 'image/svg+xml' });
  }

  async exportAnimationVideoBlob(fps: number, playMode: AnimPlayMode): Promise<Blob> {
    if (typeof MediaRecorder === 'undefined') {
      throw new Error('Browser tidak mendukung perekaman video.');
    }
    const bounds = this.getContentBounds();
    const w = Math.max(64, Math.min(1920, Math.round(bounds.width)));
    const h = Math.max(64, Math.min(1920, Math.round(bounds.height)));
    const recCanvas = document.createElement('canvas');
    recCanvas.width = w;
    recCanvas.height = h;
    const rCtx = recCanvas.getContext('2d');
    if (!rCtx) throw new Error('Gagal membuat canvas video');

    const baseSeq = this.getAnimationFrameSequence();
    const seq =
      playMode === 'ping-pong' && baseSeq.length > 2
        ? [...baseSeq, ...baseSeq.slice(1, -1).reverse()]
        : baseSeq;

    const bgLayers = this.layers.filter((l) => l.animRole === 'background' && l.visible);
    const fgLayers = this.layers.filter((l) => l.animRole === 'foreground' && l.visible);

    const stream = recCanvas.captureStream(fps);
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
      ? 'video/webm;codecs=vp9'
      : MediaRecorder.isTypeSupported('video/webm')
        ? 'video/webm'
        : '';
    const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    const chunks: BlobPart[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };

    const donePromise = new Promise<Blob>((resolve) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: mime || 'video/webm' }));
    });

    const drawFrameIdx = (frameIdx: number) => {
      rCtx.setTransform(1, 0, 0, 1, 0, 0);
      rCtx.fillStyle = this.backgroundColor;
      rCtx.fillRect(0, 0, w, h);

      const drawLayerFlat = (layer: LayerItem) => {
        const flat = this.renderLayerToFlatCanvas(layer, bounds);
        rCtx.save();
        rCtx.globalAlpha = layer.opacity;
        rCtx.globalCompositeOperation = layer.blendMode;
        rCtx.drawImage(flat, 0, 0, w, h);
        rCtx.restore();
      };

      for (const bg of bgLayers) drawLayerFlat(bg);
      const frameLayer = this.layers[frameIdx];
      if (frameLayer && frameLayer.opacity > 0) drawLayerFlat(frameLayer);
      for (const fg of fgLayers) drawLayerFlat(fg);
    };

    recorder.start();
    const frameMs = Math.max(40, Math.round(1000 / Math.max(1, fps)));
    for (const idx of seq) {
      drawFrameIdx(idx);
      await new Promise((r) => setTimeout(r, frameMs));
    }
    recorder.stop();
    return donePromise;
  }
}
