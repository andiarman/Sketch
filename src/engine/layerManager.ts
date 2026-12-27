import FloodFill from 'q-floodfill';
import { applyCanvasFilter, type AdjustmentParams } from './adjustments';
import type { BlendMode, CanvasTransform, LayerItem } from './types';

export const TILE_SIZE = 512;
export const MAX_UNDO_STEPS = 50;

interface TilePatch {
  key: string;
  before: ImageData | null;
  after: ImageData | null;
}

interface HistoryEntry {
  layerIndex: number;
  patches: TilePatch[];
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
  backgroundColor = '#ffffff';
  onionSkin = false;
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];

  constructor(viewW: number, viewH: number) {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.viewW = viewW;
    this.viewH = viewH;
    this.tilePx = TILE_SIZE * this.dpr;
    this.addLayer('Layer 1');
  }

  resizeViewport(viewW: number, viewH: number): void {
    this.viewW = viewW;
    this.viewH = viewH;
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
      opacity: 1,
      blendMode: 'source-over',
      tiles: new Map()
    };
    this.layers.splice(this.activeIndex + 1, 0, item);
    this.activeIndex = Math.min(this.activeIndex + 1, this.layers.length - 1);
    return true;
  }

  deleteActiveLayer(): boolean {
    if (this.layers.length <= 1) return false;
    this.layers.splice(this.activeIndex, 1);
    this.activeIndex = Math.max(0, Math.min(this.activeIndex, this.layers.length - 1));
    return true;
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
      tiles
    };
    this.layers.splice(this.activeIndex + 1, 0, item);
    this.activeIndex++;
  }

  mergeDownActiveLayer(): boolean {
    if (this.activeIndex <= 0) return false;
    const top = this.layers[this.activeIndex];
    const bottom = this.layers[this.activeIndex - 1];
    const patches: TilePatch[] = [];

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
    this.pushPatches(patches, this.activeIndex);
    return true;
  }

  getTotalTileCount(): number {
    let total = 0;
    for (const l of this.layers) total += l.tiles.size;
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
    if (this.layers[index]) this.layers[index].alphaLock = !this.layers[index].alphaLock;
  }

  flipActiveLayer(horizontal: boolean): void {
    const layer = this.getActiveLayer();
    if (layer.tiles.size === 0) return;
    const bounds = this.getContentBounds();
    const flat = this.renderLayerToFlatCanvas(layer, bounds);
    const flipped = document.createElement('canvas');
    flipped.width = flat.width;
    flipped.height = flat.height;
    const fCtx = flipped.getContext('2d');
    if (!fCtx) return;

    fCtx.save();
    if (horizontal) {
      fCtx.translate(flipped.width, 0);
      fCtx.scale(-1, 1);
    } else {
      fCtx.translate(0, flipped.height);
      fCtx.scale(1, -1);
    }
    fCtx.drawImage(flat, 0, 0);
    fCtx.restore();

    const patches: TilePatch[] = [];
    for (const [key, tile] of layer.tiles.entries()) {
      const ctx = tile.getContext('2d', { willReadFrequently: true });
      if (!ctx) continue;
      patches.push({ key, before: ctx.getImageData(0, 0, this.tilePx, this.tilePx), after: null });
    }
    layer.tiles.clear();

    const tx0 = Math.floor(bounds.minX / TILE_SIZE);
    const tx1 = Math.floor((bounds.minX + bounds.width - 1) / TILE_SIZE);
    const ty0 = Math.floor(bounds.minY / TILE_SIZE);
    const ty1 = Math.floor((bounds.minY + bounds.height - 1) / TILE_SIZE);

    for (let tx = tx0; tx <= tx1; tx++) {
      for (let ty = ty0; ty <= ty1; ty++) {
        const key = tileKey(tx, ty);
        const tile = this.getOrCreateTile(layer, tx, ty);
        const ctx = tile.getContext('2d', { willReadFrequently: true });
        if (!ctx) continue;
        ctx.drawImage(
          flipped,
          (bounds.minX - tx * TILE_SIZE) * this.dpr,
          (bounds.minY - ty * TILE_SIZE) * this.dpr
        );
        const after = ctx.getImageData(0, 0, this.tilePx, this.tilePx);
        const existingPatch = patches.find((p) => p.key === key);
        if (existingPatch) existingPatch.after = after;
        else patches.push({ key, before: null, after });
      }
    }
    this.pushPatches(patches);
  }

  private pushPatches(patches: TilePatch[], layerIndex = this.activeIndex): void {
    if (patches.length === 0) return;
    this.undoStack.push({ layerIndex, patches });
    if (this.undoStack.length > MAX_UNDO_STEPS) {
      this.undoStack.shift();
    }
    this.redoStack = [];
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
      for (const patch of entry.patches) {
        if (!patch.before) {
          layer.tiles.delete(patch.key);
        } else {
          const { tx, ty } = parseTileKey(patch.key);
          const tile = this.getOrCreateTile(layer, tx, ty);
          tile.getContext('2d')?.putImageData(patch.before, 0, 0);
        }
      }
    }
    this.redoStack.push(entry);
    return true;
  }

  redo(): boolean {
    const entry = this.redoStack.pop();
    if (!entry) return false;
    const layer = this.layers[entry.layerIndex];
    if (layer) {
      for (const patch of entry.patches) {
        if (!patch.after) {
          layer.tiles.delete(patch.key);
        } else {
          const { tx, ty } = parseTileKey(patch.key);
          const tile = this.getOrCreateTile(layer, tx, ty);
          tile.getContext('2d')?.putImageData(patch.after, 0, 0);
        }
      }
    }
    this.undoStack.push(entry);
    return true;
  }

  /**
   * Menggambar ke layer aktif di koordinat dunia tak terbatas (hanya tile yang tersentuh).
   */
  drawToActiveLayer(
    bbox: { minX: number; minY: number; maxX: number; maxY: number },
    drawFn: (ctx: CanvasRenderingContext2D) => void
  ): void {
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
        if (layer.alphaLock) {
          ctx.globalCompositeOperation = 'source-atop';
        }
        drawFn(ctx);
        ctx.restore();

        const after = ctx.getImageData(0, 0, this.tilePx, this.tilePx);
        patches.push({ key, before, after });
      }
    }

    this.pushPatches(patches);
  }

  clearActiveLayer(): void {
    const layer = this.getActiveLayer();
    const patches: TilePatch[] = [];
    for (const [key, tile] of layer.tiles.entries()) {
      const ctx = tile.getContext('2d', { willReadFrequently: true });
      if (!ctx) continue;
      const before = ctx.getImageData(0, 0, this.tilePx, this.tilePx);
      patches.push({ key, before, after: null });
    }
    layer.tiles.clear();
    this.pushPatches(patches);
  }

  /**
   * Bucket Fill pada area tile di sekitar titik sentuh (3x3 tile neighborhood).
   */
  floodFillAt(worldX: number, worldY: number, hexColor: string, tolerance = 28): boolean {
    const layer = this.getActiveLayer();
    const centerTx = Math.floor(worldX / TILE_SIZE);
    const centerTy = Math.floor(worldY / TILE_SIZE);

    // Gabungkan 3x3 tile di sekitar titik agar fill melintasi batas tile dengan mulus
    const span = 3;
    const ox = (centerTx - 1) * TILE_SIZE;
    const oy = (centerTy - 1) * TILE_SIZE;
    const workPx = TILE_SIZE * span * this.dpr;

    const work = document.createElement('canvas');
    work.width = workPx;
    work.height = workPx;
    const wCtx = work.getContext('2d', { willReadFrequently: true });
    if (!wCtx) return false;

    const patches: TilePatch[] = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const tx = centerTx + dx;
        const ty = centerTy + dy;
        const existing = layer.tiles.get(tileKey(tx, ty));
        if (existing) {
          wCtx.drawImage(existing, (dx + 1) * this.tilePx, (dy + 1) * this.tilePx);
        }
      }
    }

    const px = Math.floor((worldX - ox) * this.dpr);
    const py = Math.floor((worldY - oy) * this.dpr);
    if (px < 0 || py < 0 || px >= workPx || py >= workPx) return false;

    const imgData = wCtx.getImageData(0, 0, workPx, workPx);
    const ff = new FloodFill(imgData);
    ff.fill(hexColor, px, py, tolerance);
    wCtx.putImageData(ff.imageData, 0, 0);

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
        // Cek apakah tile punya piksel non-transparan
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

    this.pushPatches(patches);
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
    this.pushPatches(patches);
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
    const sw = Math.max(1, Math.round(rect.w * this.dpr));
    const sh = Math.max(1, Math.round(rect.h * this.dpr));

    const cut = document.createElement('canvas');
    cut.width = sw;
    cut.height = sh;
    const cutCtx = cut.getContext('2d');
    if (!cutCtx) return;

    const srcTx0 = Math.floor(rect.x / TILE_SIZE);
    const srcTx1 = Math.floor((rect.x + rect.w) / TILE_SIZE);
    const srcTy0 = Math.floor(rect.y / TILE_SIZE);
    const srcTy1 = Math.floor((rect.y + rect.h) / TILE_SIZE);

    for (let tx = srcTx0; tx <= srcTx1; tx++) {
      for (let ty = srcTy0; ty <= srcTy1; ty++) {
        const tile = layer.tiles.get(tileKey(tx, ty));
        if (tile) {
          cutCtx.drawImage(
            tile,
            (tx * TILE_SIZE - rect.x) * this.dpr,
            (ty * TILE_SIZE - rect.y) * this.dpr
          );
        }
      }
    }

    const halfDiag = Math.hypot(rect.w * scale, rect.h * scale) * 0.5 + 8;
    const cx = rect.x + rect.w * 0.5 + dx;
    const cy = rect.y + rect.h * 0.5 + dy;

    this.drawToActiveLayer(
      {
        minX: Math.min(rect.x, cx - halfDiag),
        minY: Math.min(rect.y, cy - halfDiag),
        maxX: Math.max(rect.x + rect.w, cx + halfDiag),
        maxY: Math.max(rect.y + rect.h, cy + halfDiag)
      },
      (ctx) => {
        ctx.clearRect(rect.x, rect.y, rect.w, rect.h);
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate((angleDeg * Math.PI) / 180);
        ctx.scale(scale, scale);
        ctx.drawImage(cut, -rect.w * 0.5, -rect.h * 0.5, rect.w, rect.h);
        ctx.restore();
      }
    );
  }

  /**
   * Hanya merender tile yang terlihat di viewport saat ini (O(viewport), bebas ukuran kanvas).
   */
  compositeViewport(
    targetCtx: CanvasRenderingContext2D,
    transform: CanvasTransform,
    viewW: number,
    viewH: number
  ): void {
    targetCtx.save();
    targetCtx.setTransform(1, 0, 0, 1, 0, 0);
    targetCtx.fillStyle = this.backgroundColor;
    targetCtx.fillRect(0, 0, viewW * this.dpr, viewH * this.dpr);

    const worldLeft = -transform.tx / transform.scale;
    const worldTop = -transform.ty / transform.scale;
    const worldRight = (viewW - transform.tx) / transform.scale;
    const worldBottom = (viewH - transform.ty) / transform.scale;

    const tx0 = Math.floor(worldLeft / TILE_SIZE);
    const tx1 = Math.floor(worldRight / TILE_SIZE);
    const ty0 = Math.floor(worldTop / TILE_SIZE);
    const ty1 = Math.floor(worldBottom / TILE_SIZE);

    targetCtx.setTransform(
      transform.scale * this.dpr,
      0,
      0,
      transform.scale * this.dpr,
      transform.tx * this.dpr,
      transform.ty * this.dpr
    );

    for (let idx = 0; idx < this.layers.length; idx++) {
      const layer = this.layers[idx];
      const isOnion = this.onionSkin && idx === this.activeIndex - 1;
      if (!isOnion && (!layer.visible || layer.opacity <= 0)) continue;
      targetCtx.globalAlpha = isOnion ? Math.min(0.25, layer.opacity) : layer.opacity;
      targetCtx.globalCompositeOperation = layer.blendMode;
      for (let tx = tx0; tx <= tx1; tx++) {
        for (let ty = ty0; ty <= ty1; ty++) {
          const tile = layer.tiles.get(tileKey(tx, ty));
          if (tile) {
            targetCtx.drawImage(tile, tx * TILE_SIZE, ty * TILE_SIZE, TILE_SIZE, TILE_SIZE);
          }
        }
      }
    }
    targetCtx.restore();
  }

  getContentBounds(): { minX: number; minY: number; width: number; height: number } {
    let minTx = Infinity;
    let maxTx = -Infinity;
    let minTy = Infinity;
    let maxTy = -Infinity;

    for (const layer of this.layers) {
      for (const key of layer.tiles.keys()) {
        const { tx, ty } = parseTileKey(key);
        if (tx < minTx) minTx = tx;
        if (tx > maxTx) maxTx = tx;
        if (ty < minTy) minTy = ty;
        if (ty > maxTy) maxTy = ty;
      }
    }

    if (!Number.isFinite(minTx)) {
      return { minX: 0, minY: 0, width: this.viewW, height: this.viewH };
    }

    return {
      minX: minTx * TILE_SIZE,
      minY: minTy * TILE_SIZE,
      width: (maxTx - minTx + 1) * TILE_SIZE,
      height: (maxTy - minTy + 1) * TILE_SIZE
    };
  }

  private renderLayerToFlatCanvas(
    layer: LayerItem,
    bounds: { minX: number; minY: number; width: number; height: number }
  ): HTMLCanvasElement {
    const out = document.createElement('canvas');
    out.width = Math.round(bounds.width * this.dpr);
    out.height = Math.round(bounds.height * this.dpr);
    const ctx = out.getContext('2d');
    if (ctx) {
      for (const [key, tile] of layer.tiles.entries()) {
        const { tx, ty } = parseTileKey(key);
        ctx.drawImage(
          tile,
          (tx * TILE_SIZE - bounds.minX) * this.dpr,
          (ty * TILE_SIZE - bounds.minY) * this.dpr
        );
      }
    }
    return out;
  }

  async exportPngBlob(includeBg: boolean): Promise<Blob> {
    const bounds = this.getContentBounds();
    const out = document.createElement('canvas');
    out.width = Math.round(bounds.width * this.dpr);
    out.height = Math.round(bounds.height * this.dpr);
    const ctx = out.getContext('2d');
    if (!ctx) throw new Error('Gagal membuat canvas ekspor');

    if (includeBg) {
      ctx.fillStyle = this.backgroundColor;
      ctx.fillRect(0, 0, out.width, out.height);
    }
    for (const layer of this.layers) {
      if (!layer.visible || layer.opacity <= 0) continue;
      ctx.globalAlpha = layer.opacity;
      ctx.globalCompositeOperation = layer.blendMode;
      for (const [key, tile] of layer.tiles.entries()) {
        const { tx, ty } = parseTileKey(key);
        ctx.drawImage(
          tile,
          (tx * TILE_SIZE - bounds.minX) * this.dpr,
          (ty * TILE_SIZE - bounds.minY) * this.dpr
        );
      }
    }
    return new Promise((resolve, reject) => {
      out.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Gagal menghasilkan file PNG'));
      }, 'image/png');
    });
  }

  async exportPsdBlob(): Promise<Blob> {
    const { writePsd } = await import('ag-psd');
    const bounds = this.getContentBounds();
    const buffer = writePsd({
      width: Math.round(bounds.width * this.dpr),
      height: Math.round(bounds.height * this.dpr),
      children: this.layers.map((l) => ({
        name: l.name,
        hidden: !l.visible,
        opacity: l.opacity,
        blendMode: l.blendMode === 'source-over' ? 'normal' : l.blendMode,
        canvas: this.renderLayerToFlatCanvas(l, bounds)
      }))
    });
    return new Blob([buffer], { type: 'application/octet-stream' });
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
}
