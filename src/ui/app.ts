import iro from '@jaames/iro';
import { buildSwatchesZip, parseColors, slugifyFilename } from 'procreate-swatches-js';
import { extractPaletteFromImageFile, type AdjustmentParams } from '../engine/adjustments';
import { LayerManager, parseTileKey } from '../engine/layerManager';
import { PointFilter2D } from '../engine/oneEuroFilter';
import { computeStrokePoints } from '../engine/pressure';
import { detectQuickShape } from '../engine/quickShape';
import { blobToImage, canvasToBlob, loadSketchFromDB, saveSketchToDB } from '../engine/storage';
import {
  BRUSH_PRESETS,
  ZEN_FLOWERS,
  preloadBrushAssets,
  renderFlowerStroke,
  renderPerfectFreehandStroke
} from '../engine/strokeRenderer';
import { ZenAmbientSynth } from '../engine/zenAudio';
import type {
  BlendMode,
  BrushId,
  CanvasTransform,
  GuideMode,
  RawInputPoint,
  RecordedStroke,
  SymmetryMode,
  ThumbOffsetMode,
  ThumbSettings
} from '../engine/types';

const QUICK_SWATCHES = [
  '#0f172a',
  '#ffffff',
  '#ef4444',
  '#f59e0b',
  '#22c55e',
  '#3b82f6',
  '#4b5c92',
  '#a855f7',
  '#ec4899',
  '#14b8a6',
  '#64748b',
  '#78350f'
];

type SheetName = 'brushes' | 'colors' | 'layers' | 'settings' | 'export' | 'adjust' | 'transform' | null;

export class SketchApp {
  private root: HTMLElement;
  private viewportEl!: HTMLElement;
  private stageEl!: HTMLElement;
  private displayCanvas!: HTMLCanvasElement;
  private displayCtx!: CanvasRenderingContext2D;
  private previewCanvas!: HTMLCanvasElement;
  private previewCtx!: CanvasRenderingContext2D;
  private guidesCanvas!: HTMLCanvasElement;
  private guidesCtx!: CanvasRenderingContext2D;
  private crosshairEl!: HTMLElement;
  private dropletEl!: HTMLElement;
  private clearWashEl!: HTMLElement;
  private quickMenuBackdropEl!: HTMLElement;
  private toastEl!: HTMLElement;
  private saveBadgeEl!: HTMLElement;
  private sheetBackdropEl!: HTMLElement;
  private sheetPanelEl!: HTMLElement;

  private layers!: LayerManager;
  private logicalW = 0;
  private logicalH = 0;

  private activeBrushId: BrushId = 'inking';
  private isFillTool = false;
  private isSelectTool = false;
  private selectionRect: { x: number; y: number; w: number; h: number } | null = null;
  private guideMode: GuideMode = 'none';
  private symmetryMode: SymmetryMode = 'none';
  private recordedStrokes: RecordedStroke[] = [];
  private quickShapeTimer: number | null = null;
  private quickShapeSnapped = false;
  private isColorDropping = false;
  private customSize = BRUSH_PRESETS.inking.size;
  private activeColor = '#0f172a';
  private paletteColors = [...QUICK_SWATCHES];
  private activeFlowerUrl: string = ZEN_FLOWERS[0].url;
  private zenSynth = new ZenAmbientSynth();
  private zenMusicEnabled = false;
  private thumbSettings: ThumbSettings = {
    offsetMode: 'off',
    offsetX: 0,
    offsetY: 0,
    showCrosshair: true,
    stabilization: 0.22,
    pressureMode: 'auto',
    autoHideUi: true
  };

  private transform: CanvasTransform = { scale: 1, tx: 0, ty: 0 };
  private filter2D = new PointFilter2D();
  private activePointers = new Map<number, { x: number; y: number }>();
  private isDrawing = false;
  private rawStroke: RawInputPoint[] = [];
  private commitDelayTimer: number | null = null;
  private longPressTimer: number | null = null;
  private strokeStartPos = { x: 0, y: 0 };

  // Multi-touch tracking
  private lastPinchDist = 0;
  private lastPinchMid = { x: 0, y: 0 };
  private maxFingersInGesture = 0;
  private gestureStartTime = 0;
  private multiTouchMoved = false;

  private activeSheet: SheetName = null;
  private autoSaveTimer: number | null = null;
  private hasUnsavedChanges = false;
  private toastTimer: number | null = null;
  private rafPreviewId: number | null = null;
  private pendingPredictedTail: RawInputPoint[] = [];

  constructor(root: HTMLElement) {
    this.root = root;
    this.logicalW = Math.max(360, window.innerWidth);
    this.logicalH = Math.max(640, window.innerHeight);
    this.layers = new LayerManager(this.logicalW, this.logicalH);
    this.filter2D.setStabilization(this.thumbSettings.stabilization);
  }

  async init(): Promise<void> {
    preloadBrushAssets();
    this.renderShell();
    this.setupCanvases();
    this.bindPointerEvents();
    this.bindLifecycleEvents();
    await this.restoreFromIndexedDB();
    this.compositeAll();
    this.updateTopBarState();
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="viewport" id="viewport">
        <div class="canvas-stage" id="canvas-stage">
          <canvas id="display-canvas"></canvas>
          <canvas id="preview-canvas"></canvas>
          <canvas id="guides-canvas"></canvas>
        </div>
      </div>
      <div class="thumb-crosshair" id="thumb-crosshair"></div>
      <div class="color-droplet" id="color-droplet"></div>
      <div class="clear-wash-overlay" id="clear-wash"></div>
      <div class="toast" id="toast"></div>
      <div class="quick-menu-backdrop" id="quick-menu-backdrop"></div>

      <header class="top-bar ui-chrome">
        <div class="pill-group">
          <button class="icon-btn" id="btn-undo" title="Undo (2-finger tap)">
            <img class="ui-icon" src="./assets/icons/undo.svg" alt="Undo" />
          </button>
          <button class="icon-btn" id="btn-redo" title="Redo (3-finger tap)">
            <img class="ui-icon" src="./assets/icons/redo.svg" alt="Redo" />
          </button>
          <span class="save-badge" id="save-badge">Siap</span>
        </div>
        <div class="pill-group">
          <button class="icon-btn" id="btn-quick-menu" title="QuickMenu">⚡</button>
          <button class="icon-btn" id="btn-zoom-reset">100%</button>
          <button class="icon-btn" id="btn-layers">
            <img class="ui-icon" src="./assets/icons/layers.svg" alt="Layers" />
            <span id="layers-count">1</span>
          </button>
          <button class="icon-btn" id="btn-export">
            <img class="ui-icon" src="./assets/icons/actions.svg" alt="Ekspor" />
          </button>
        </div>
      </header>

      <footer class="bottom-dock ui-chrome">
        <div class="quick-size-row">
          <button class="size-chip" data-size="4">S</button>
          <button class="size-chip active" data-size="10">M</button>
          <button class="size-chip" data-size="22">L</button>
          <input id="size-slider" type="range" min="2" max="48" value="${this.customSize}" />
          <span id="size-label" style="font-size:12px;min-width:30px;text-align:right">${this.customSize}px</span>
        </div>
        <nav class="thumb-bar">
          <button class="thumb-btn active" id="nav-brush">
            <img class="ui-icon" src="./assets/icons/brush.svg" alt="Kuas" />
            <span id="nav-brush-label">Inking</span>
          </button>
          <button class="thumb-btn" id="nav-eraser">
            <img class="ui-icon" src="./assets/icons/erase.svg" alt="Hapus" />
            <span>Hapus</span>
          </button>
          <button class="thumb-btn" id="nav-fill">
            <span>🪣</span><span>Ember</span>
          </button>
          <button class="thumb-btn" id="nav-color">
            <span class="color-dot" id="color-dot" style="background:${this.activeColor}"></span>
            <span>Warna</span>
          </button>
          <button class="thumb-btn" id="nav-settings">
            <span>👍</span><span>Ibu Jari</span>
          </button>
        </nav>
      </footer>

      <div class="sheet-backdrop" id="sheet-backdrop">
        <div class="sheet-panel" id="sheet-panel"></div>
      </div>
    `;

    this.viewportEl = this.getEl('viewport');
    this.stageEl = this.getEl('canvas-stage');
    this.displayCanvas = this.getEl('display-canvas') as HTMLCanvasElement;
    this.previewCanvas = this.getEl('preview-canvas') as HTMLCanvasElement;
    this.guidesCanvas = this.getEl('guides-canvas') as HTMLCanvasElement;
    this.crosshairEl = this.getEl('thumb-crosshair');
    this.dropletEl = this.getEl('color-droplet');
    this.clearWashEl = this.getEl('clear-wash');
    this.quickMenuBackdropEl = this.getEl('quick-menu-backdrop');
    this.toastEl = this.getEl('toast');
    this.saveBadgeEl = this.getEl('save-badge');
    this.sheetBackdropEl = this.getEl('sheet-backdrop');
    this.sheetPanelEl = this.getEl('sheet-panel');

    document.body.classList.toggle('auto-hide-ui', this.thumbSettings.autoHideUi);
    this.bindToolbarEvents();
  }

  private getEl(id: string): HTMLElement {
    const el = document.getElementById(id);
    if (!el) throw new Error(`Element #${id} tidak ditemukan`);
    return el;
  }

  private setupCanvases(): void {
    this.stageEl.style.width = `${this.logicalW}px`;
    this.stageEl.style.height = `${this.logicalH}px`;

    for (const canvas of [this.displayCanvas, this.previewCanvas, this.guidesCanvas]) {
      canvas.width = Math.round(this.logicalW * this.layers.dpr);
      canvas.height = Math.round(this.logicalH * this.layers.dpr);
    }

    const dCtx = this.displayCanvas.getContext('2d');
    const pCtx = this.previewCanvas.getContext('2d');
    const gCtx = this.guidesCanvas.getContext('2d');
    if (!dCtx || !pCtx || !gCtx) throw new Error('Canvas 2D tidak didukung');
    this.displayCtx = dCtx;
    this.previewCtx = pCtx;
    this.guidesCtx = gCtx;
    this.applyStageTransform();
  }

  private applyStageTransform(): void {
    const zoomBtn = document.getElementById('btn-zoom-reset');
    if (zoomBtn) zoomBtn.textContent = `${Math.round(this.transform.scale * 100)}%`;
    this.compositeAll();
    this.drawGuidesOverlay();
  }

  private bindToolbarEvents(): void {
    this.getEl('btn-undo').addEventListener('click', () => this.performUndo());
    this.getEl('btn-redo').addEventListener('click', () => this.performRedo());
    this.getEl('btn-quick-menu').addEventListener('click', () => this.openQuickMenu());
    this.getEl('btn-zoom-reset').addEventListener('click', () => {
      this.transform = { scale: 1, tx: 0, ty: 0 };
      this.applyStageTransform();
      this.showToast('Zoom direset ke 100%');
    });

    this.getEl('btn-layers').addEventListener('click', () => this.openSheet('layers'));
    this.getEl('btn-export').addEventListener('click', () => this.openSheet('export'));

    this.getEl('nav-brush').addEventListener('click', () => {
      this.isFillTool = false;
      this.isSelectTool = false;
      this.getEl('nav-fill').classList.remove('active');
      if (this.activeBrushId === 'eraser') {
        this.selectBrush('inking');
      } else {
        this.openSheet('brushes');
      }
    });
    this.getEl('nav-eraser').addEventListener('click', () => {
      this.isFillTool = false;
      this.isSelectTool = false;
      this.getEl('nav-fill').classList.remove('active');
      this.selectBrush('eraser');
    });
    this.getEl('nav-fill').addEventListener('click', () => {
      this.isSelectTool = false;
      this.isFillTool = !this.isFillTool;
      this.getEl('nav-fill').classList.toggle('active', this.isFillTool);
      this.getEl('nav-brush').classList.toggle('active', !this.isFillTool && this.activeBrushId !== 'eraser');
      this.getEl('nav-eraser').classList.toggle('active', !this.isFillTool && this.activeBrushId === 'eraser');
      if (this.isFillTool) this.showToast('Mode Ember Cat (Ketuk area untuk mengisi)');
    });

    const navColor = this.getEl('nav-color');
    let colorDragStart = { x: 0, y: 0 };
    navColor.addEventListener('pointerdown', (e) => {
      colorDragStart = { x: e.clientX, y: e.clientY };
    });
    navColor.addEventListener('pointermove', (e) => {
      if (e.buttons === 0 && e.pressure === 0) return;
      if (!this.isColorDropping && Math.hypot(e.clientX - colorDragStart.x, e.clientY - colorDragStart.y) > 18) {
        this.isColorDropping = true;
        this.dropletEl.style.background = this.activeColor;
        this.dropletEl.style.display = 'block';
      }
      if (this.isColorDropping) {
        this.dropletEl.style.left = `${e.clientX}px`;
        this.dropletEl.style.top = `${e.clientY}px`;
      }
    });
    navColor.addEventListener('pointerup', (e) => {
      if (this.isColorDropping) {
        this.isColorDropping = false;
        this.dropletEl.style.display = 'none';
        const pos = this.clientToCanvas(e.clientX, e.clientY);
        if (this.layers.floodFillAt(pos.x, pos.y, this.activeColor)) {
          this.compositeAll();
          this.updateTopBarState();
          this.scheduleAutoSave();
          this.showToast('ColorDrop berhasil!');
        }
      }
    });
    navColor.addEventListener('click', () => {
      if (!this.isColorDropping) this.openSheet('colors');
    });
    this.getEl('nav-settings').addEventListener('click', () => this.openSheet('settings'));

    this.quickMenuBackdropEl.addEventListener('click', (e) => {
      if (e.target === this.quickMenuBackdropEl) this.closeQuickMenu();
    });

    const slider = this.getEl('size-slider') as HTMLInputElement;
    slider.addEventListener('input', () => {
      this.setBrushSize(Number(slider.value));
    });

    document.querySelectorAll<HTMLButtonElement>('.size-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.setBrushSize(Number(btn.dataset.size || 10));
      });
    });

    this.sheetBackdropEl.addEventListener('click', (e) => {
      if (e.target === this.sheetBackdropEl) this.closeSheet();
    });

    // Swipe down pada sheet panel untuk menutup cepat (ala Cupertino Pane)
    let sheetTouchStartY = 0;
    this.sheetPanelEl.addEventListener('pointerdown', (e) => {
      sheetTouchStartY = e.clientY;
    });
    this.sheetPanelEl.addEventListener('pointerup', (e) => {
      if (e.clientY - sheetTouchStartY > 75 && this.sheetPanelEl.scrollTop <= 0) {
        this.closeSheet();
      }
    });
  }

  private setBrushSize(size: number): void {
    this.customSize = size;
    const slider = this.getEl('size-slider') as HTMLInputElement;
    slider.value = String(size);
    this.getEl('size-label').textContent = `${size}px`;
    document.querySelectorAll<HTMLButtonElement>('.size-chip').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.size) === size);
    });
  }

  private selectBrush(id: BrushId): void {
    this.activeBrushId = id;
    this.customSize = BRUSH_PRESETS[id].size;
    this.setBrushSize(this.customSize);
    this.getEl('nav-brush').classList.toggle('active', id !== 'eraser');
    this.getEl('nav-eraser').classList.toggle('active', id === 'eraser');
    if (id !== 'eraser') {
      this.getEl('nav-brush-label').textContent = BRUSH_PRESETS[id].name.split(' ')[0];
    }
  }

  private getEffectiveOffset(): { dx: number; dy: number } {
    if (this.thumbSettings.offsetMode === 'right') return { dx: -18, dy: -22 };
    if (this.thumbSettings.offsetMode === 'left') return { dx: 18, dy: -22 };
    if (this.thumbSettings.offsetMode === 'custom') {
      return { dx: this.thumbSettings.offsetX, dy: this.thumbSettings.offsetY };
    }
    return { dx: 0, dy: 0 };
  }

  private clientToCanvas(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.viewportEl.getBoundingClientRect();
    const { dx, dy } = this.getEffectiveOffset();
    const vx = clientX - rect.left + dx;
    const vy = clientY - rect.top + dy;
    return {
      x: (vx - this.transform.tx) / this.transform.scale,
      y: (vy - this.transform.ty) / this.transform.scale
    };
  }

  private bindPointerEvents(): void {
    this.viewportEl.addEventListener('pointerdown', (e) => {
      if (this.activeSheet) {
        this.closeSheet();
        return;
      }
      if (this.isFillTool && e.isPrimary) {
        const pos = this.clientToCanvas(e.clientX, e.clientY);
        if (this.layers.floodFillAt(pos.x, pos.y, this.activeColor)) {
          this.compositeAll();
          this.updateTopBarState();
          this.scheduleAutoSave();
        }
        return;
      }
      if (this.isSelectTool && e.isPrimary) {
        this.viewportEl.setPointerCapture(e.pointerId);
        this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const pos = this.clientToCanvas(e.clientX, e.clientY);
        this.selectionRect = { x: pos.x, y: pos.y, w: 0, h: 0 };
        this.isDrawing = true;
        return;
      }
      this.viewportEl.setPointerCapture(e.pointerId);
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.activePointers.size === 1) {
        this.maxFingersInGesture = 1;
        this.gestureStartTime = performance.now();
        this.multiTouchMoved = false;
        this.strokeStartPos = { x: e.clientX, y: e.clientY };

        // Long-press 500ms -> Eyedropper
        this.clearTimers();
        this.longPressTimer = window.setTimeout(() => {
          if (this.activePointers.size === 1 && !this.multiTouchMoved) {
            this.pickColorAt(e.clientX, e.clientY);
            this.cancelActiveStroke();
          }
        }, 500);

        // Tunda commit visual 24ms agar jika jari ke-2 mendarat untuk pinch, tidak ada titik nyasar
        this.beginStroke(e);
      } else {
        // Multi-touch terdeteksi -> batalkan stroke 1 jari & masuk mode Pinch/Pan
        this.maxFingersInGesture = Math.max(this.maxFingersInGesture, this.activePointers.size);
        this.clearTimers();
        this.cancelActiveStroke();
        if (this.activePointers.size === 2) {
          const pts = Array.from(this.activePointers.values());
          this.lastPinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
          this.lastPinchMid = { x: (pts[0].x + pts[1].x) * 0.5, y: (pts[0].y + pts[1].y) * 0.5 };
        }
      }
    });

    this.viewportEl.addEventListener('pointermove', (e) => {
      if (!this.activePointers.has(e.pointerId)) return;
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.activePointers.size === 1 && this.isDrawing) {
        if (this.isSelectTool && this.selectionRect) {
          const pos = this.clientToCanvas(e.clientX, e.clientY);
          this.selectionRect.w = pos.x - this.selectionRect.x;
          this.selectionRect.h = pos.y - this.selectionRect.y;
          this.drawGuidesOverlay();
          return;
        }
        const moveDist = Math.hypot(e.clientX - this.strokeStartPos.x, e.clientY - this.strokeStartPos.y);
        if (moveDist > 6) {
          this.multiTouchMoved = true;
          if (this.longPressTimer) {
            clearTimeout(this.longPressTimer);
            this.longPressTimer = null;
          }
        }
        this.continueStroke(e);
      } else if (this.activePointers.size === 2) {
        const pts = Array.from(this.activePointers.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const mid = { x: (pts[0].x + pts[1].x) * 0.5, y: (pts[0].y + pts[1].y) * 0.5 };

        if (Math.abs(dist - this.lastPinchDist) > 4 || Math.hypot(mid.x - this.lastPinchMid.x, mid.y - this.lastPinchMid.y) > 4) {
          this.multiTouchMoved = true;
        }

        if (this.lastPinchDist > 0) {
          const zoomFactor = dist / this.lastPinchDist;
          const nextScale = Math.max(0.05, Math.min(12.0, this.transform.scale * zoomFactor));
          const ratio = nextScale / this.transform.scale;

          this.transform.tx = mid.x - (mid.x - this.transform.tx) * ratio + (mid.x - this.lastPinchMid.x);
          this.transform.ty = mid.y - (mid.y - this.transform.ty) * ratio + (mid.y - this.lastPinchMid.y);
          this.transform.scale = nextScale;
          this.applyStageTransform();
        }
        this.lastPinchDist = dist;
        this.lastPinchMid = mid;
      }
    });

    const handlePointerEnd = (e: PointerEvent) => {
      if (!this.activePointers.has(e.pointerId)) return;
      this.activePointers.delete(e.pointerId);
      this.clearTimers();

      if (this.isDrawing && this.activePointers.size === 0) {
        if (this.isSelectTool && this.selectionRect) {
          this.isDrawing = false;
          const r = this.selectionRect;
          this.selectionRect = {
            x: r.w < 0 ? r.x + r.w : r.x,
            y: r.h < 0 ? r.y + r.h : r.y,
            w: Math.abs(r.w),
            h: Math.abs(r.h)
          };
          if (this.selectionRect.w > 8 && this.selectionRect.h > 8) {
            this.openSheet('transform');
          } else {
            this.selectionRect = null;
            this.drawGuidesOverlay();
          }
        } else {
          this.finishStroke();
        }
      }

      if (this.activePointers.size === 0) {
        const elapsed = performance.now() - this.gestureStartTime;
        if (elapsed < 260 && !this.multiTouchMoved) {
          if (this.maxFingersInGesture === 2) {
            this.performUndo();
          } else if (this.maxFingersInGesture === 3) {
            this.performRedo();
          }
        }
        this.lastPinchDist = 0;
        this.maxFingersInGesture = 0;
      }
    };

    this.viewportEl.addEventListener('pointerup', handlePointerEnd);
    this.viewportEl.addEventListener('pointercancel', handlePointerEnd);
  }

  private clearTimers(): void {
    if (this.longPressTimer) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }
    if (this.commitDelayTimer) {
      clearTimeout(this.commitDelayTimer);
      this.commitDelayTimer = null;
    }
    if (this.quickShapeTimer) {
      clearTimeout(this.quickShapeTimer);
      this.quickShapeTimer = null;
    }
  }

  private beginStroke(e: PointerEvent): void {
    this.isDrawing = true;
    this.quickShapeSnapped = false;
    this.filter2D.reset();
    this.rawStroke = [];

    const pos = this.clientToCanvas(e.clientX, e.clientY);
    const filtered = this.filter2D.filter(pos.x, pos.y, e.timeStamp);
    this.rawStroke.push({
      x: filtered.x,
      y: filtered.y,
      timeStamp: e.timeStamp,
      pressure: e.pressure,
      width: e.width,
      height: e.height
    });

    document.body.classList.add('is-drawing');
    this.setZenMusicVolume(0.85);
    this.updateCrosshair(e.clientX, e.clientY, true);
    this.renderLivePreview([]);
  }

  private continueStroke(e: PointerEvent): void {
    const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
    const events = coalesced.length > 0 ? coalesced : [e];

    for (const sub of events) {
      const pos = this.clientToCanvas(sub.clientX, sub.clientY);
      const filtered = this.filter2D.filter(pos.x, pos.y, sub.timeStamp);
      this.rawStroke.push({
        x: filtered.x,
        y: filtered.y,
        timeStamp: sub.timeStamp,
        pressure: sub.pressure,
        width: sub.width,
        height: sub.height
      });
    }

    // Ambil getPredictedEvents() untuk lookahead preview sementara (tidak di-commit)
    const predictedRaw: RawInputPoint[] = [];
    if (typeof e.getPredictedEvents === 'function') {
      for (const pred of e.getPredictedEvents()) {
        const pos = this.clientToCanvas(pred.clientX, pred.clientY);
        predictedRaw.push({
          x: pos.x,
          y: pos.y,
          timeStamp: pred.timeStamp,
          pressure: pred.pressure,
          width: pred.width,
          height: pred.height
        });
      }
    }

    this.updateCrosshair(e.clientX, e.clientY, true);
    this.scheduleLivePreview(predictedRaw);

    if (this.quickShapeTimer) clearTimeout(this.quickShapeTimer);
    if (!this.quickShapeSnapped && !BRUSH_PRESETS[this.activeBrushId].isFlower) {
      this.quickShapeTimer = window.setTimeout(() => {
        if (!this.isDrawing) return;
        const snapped = detectQuickShape(this.rawStroke);
        if (snapped) {
          this.rawStroke = snapped.points;
          this.quickShapeSnapped = true;
          this.renderLivePreview([]);
          this.showToast(`QuickShape: ${snapped.kind === 'line' ? 'Garis Lurus' : 'Lingkaran/Elips'}`);
        }
      }, 420);
    }
  }

  private scheduleLivePreview(predictedTail: RawInputPoint[]): void {
    this.pendingPredictedTail = predictedTail;
    if (this.rafPreviewId !== null) return;
    this.rafPreviewId = requestAnimationFrame(() => {
      this.rafPreviewId = null;
      if (this.isDrawing) {
        this.renderLivePreview(this.pendingPredictedTail);
      }
    });
  }

  private finishStroke(): void {
    this.isDrawing = false;
    this.clearTimers();
    if (this.rafPreviewId !== null) {
      cancelAnimationFrame(this.rafPreviewId);
      this.rafPreviewId = null;
    }
    document.body.classList.remove('is-drawing');
    this.setZenMusicVolume(0.12);
    this.updateCrosshair(0, 0, false);

    // Bersihkan preview canvas
    this.clearPreviewCanvas();

    if (this.rawStroke.length === 0) return;

    const preset = { ...BRUSH_PRESETS[this.activeBrushId], size: this.customSize };
    const symStrokes = this.expandSymmetryPoints(this.rawStroke, this.symmetryMode);

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const pts of symStrokes) {
      for (const p of pts) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
    }
    const pad = Math.max(32, preset.size * 2);
    this.layers.drawToActiveLayer(
      { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad },
      (ctx) => {
        for (const pts of symStrokes) {
          if (preset.isFlower) {
            const strokePts = computeStrokePoints(pts, preset, this.thumbSettings.pressureMode);
            renderFlowerStroke(ctx, strokePts, this.activeFlowerUrl);
          } else {
            renderPerfectFreehandStroke(
              ctx,
              pts,
              preset,
              this.activeColor,
              this.thumbSettings.pressureMode,
              true
            );
          }
        }
      }
    );

    this.recordedStrokes.push({
      brushId: this.activeBrushId,
      size: this.customSize,
      color: this.activeColor,
      flowerUrl: preset.isFlower ? this.activeFlowerUrl : undefined,
      points: [...this.rawStroke],
      symmetry: this.symmetryMode
    });

    this.rawStroke = [];
    this.compositeAll();
    this.updateTopBarState();
    this.scheduleAutoSave();
  }

  private cancelActiveStroke(): void {
    if (!this.isDrawing) return;
    this.isDrawing = false;
    if (this.rafPreviewId !== null) {
      cancelAnimationFrame(this.rafPreviewId);
      this.rafPreviewId = null;
    }
    this.rawStroke = [];
    document.body.classList.remove('is-drawing');
    this.updateCrosshair(0, 0, false);
    this.clearPreviewCanvas();
  }

  private clearPreviewCanvas(): void {
    this.previewCtx.save();
    this.previewCtx.setTransform(1, 0, 0, 1, 0, 0);
    this.previewCtx.clearRect(0, 0, this.previewCanvas.width, this.previewCanvas.height);
    this.previewCtx.restore();
  }

  private renderLivePreview(predictedTail: RawInputPoint[]): void {
    this.clearPreviewCanvas();
    const preset = { ...BRUSH_PRESETS[this.activeBrushId], size: this.customSize };
    const combined = predictedTail.length > 0 ? [...this.rawStroke, ...predictedTail] : this.rawStroke;

    this.previewCtx.save();
    this.previewCtx.setTransform(
      this.transform.scale * this.layers.dpr,
      0,
      0,
      this.transform.scale * this.layers.dpr,
      this.transform.tx * this.layers.dpr,
      this.transform.ty * this.layers.dpr
    );
    const symStrokes = this.expandSymmetryPoints(combined, this.symmetryMode);
    for (const symPts of symStrokes) {
      if (preset.isFlower) {
        const pts = computeStrokePoints(symPts, preset, this.thumbSettings.pressureMode);
        renderFlowerStroke(this.previewCtx, pts, this.activeFlowerUrl);
      } else {
        renderPerfectFreehandStroke(
          this.previewCtx,
          symPts,
          { ...preset, isEraser: false },
          preset.isEraser ? 'rgba(239,68,68,0.45)' : this.activeColor,
          this.thumbSettings.pressureMode,
          false
        );
      }
    }
    this.previewCtx.restore();
  }

  private updateCrosshair(clientX: number, clientY: number, visible: boolean): void {
    const { dx, dy } = this.getEffectiveOffset();
    if (!visible || !this.thumbSettings.showCrosshair || (dx === 0 && dy === 0)) {
      this.crosshairEl.style.display = 'none';
      return;
    }
    this.crosshairEl.style.display = 'block';
    this.crosshairEl.style.left = `${clientX + dx}px`;
    this.crosshairEl.style.top = `${clientY + dy}px`;
  }

  private pickColorAt(clientX: number, clientY: number): void {
    const rect = this.viewportEl.getBoundingClientRect();
    const px = Math.round((clientX - rect.left) * this.layers.dpr);
    const py = Math.round((clientY - rect.top) * this.layers.dpr);
    if (px < 0 || py < 0 || px >= this.displayCanvas.width || py >= this.displayCanvas.height) return;
    const data = this.displayCtx.getImageData(px, py, 1, 1).data;
    const hex = `#${[data[0], data[1], data[2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    this.activeColor = hex;
    this.getEl('color-dot').style.background = hex;
    if (this.activeBrushId === 'eraser') this.selectBrush('inking');
    this.showToast(`Eyedropper: ${hex.toUpperCase()}`);
  }

  private compositeAll(): void {
    this.layers.compositeViewport(this.displayCtx, this.transform, this.logicalW, this.logicalH);
  }

  private performUndo(): void {
    if (this.layers.undo()) {
      this.compositeAll();
      this.updateTopBarState();
      this.scheduleAutoSave();
      this.showToast('Undo');
    }
  }

  private performRedo(): void {
    if (this.layers.redo()) {
      this.compositeAll();
      this.updateTopBarState();
      this.scheduleAutoSave();
      this.showToast('Redo');
    }
  }

  private updateTopBarState(): void {
    (this.getEl('btn-undo') as HTMLButtonElement).disabled = !this.layers.canUndo();
    (this.getEl('btn-redo') as HTMLButtonElement).disabled = !this.layers.canRedo();
    const countEl = document.getElementById('layers-count');
    if (countEl) countEl.textContent = `${this.layers.layers.length}/∞`;
  }

  private openSheet(name: SheetName): void {
    this.activeSheet = name;
    this.sheetBackdropEl.classList.add('open');
    window.history.pushState({ sheet: name }, '');

    if (name === 'brushes') this.renderBrushesSheet();
    else if (name === 'colors') this.renderColorsSheet();
    else if (name === 'layers') this.renderLayersSheet();
    else if (name === 'settings') this.renderSettingsSheet();
    else if (name === 'export') this.renderExportSheet();
    else if (name === 'adjust') this.renderAdjustmentsSheet();
    else if (name === 'transform') this.renderTransformSheet();
  }

  private closeSheet(): void {
    if (!this.activeSheet) return;
    this.activeSheet = null;
    this.sheetBackdropEl.classList.remove('open');
  }

  private renderBrushesSheet(): void {
    const cards = Object.values(BRUSH_PRESETS)
      .map(
        (b) => `
      <button class="brush-card ${b.id === this.activeBrushId ? 'active' : ''}" data-brush="${b.id}">
        <div>${b.name}</div>
        <div style="font-size:10px;opacity:0.75;margin-top:4px">${b.isFlower ? 'Sprite Zen!' : b.textureUrl ? 'Tekstur ProCraft' : `Thinning ${Math.round(b.thinning * 100)}%`}</div>
      </button>`
      )
      .join('');
    const flowerRow =
      this.activeBrushId === 'flower'
        ? `<div style="margin-top:12px">
            <div style="font-size:12px;color:var(--text-muted);margin-bottom:6px">Pilih Bunga Zen:</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              ${ZEN_FLOWERS.map(
                (f) => `<button class="size-chip ${f.url === this.activeFlowerUrl ? 'active' : ''}" data-flower="${f.url}" style="padding:4px 8px;display:flex;align-items:center;gap:4px">🌸 ${f.name}</button>`
              ).join('')}
            </div>
          </div>`
        : '';
    this.sheetPanelEl.innerHTML = `
      <div class="sheet-header">
        <h3 class="sheet-title">Pilih Kuas (ProCraft & Zen!)</h3>
        <button class="icon-btn" id="close-sheet">✕</button>
      </div>
      <div class="grid-brushes">${cards}</div>
      ${flowerRow}
    `;
    this.getEl('close-sheet').addEventListener('click', () => this.closeSheet());
    this.sheetPanelEl.querySelectorAll<HTMLButtonElement>('[data-brush]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.brush as BrushId;
        this.selectBrush(id);
        if (id === 'flower') this.renderBrushesSheet();
        else this.closeSheet();
      });
    });
    this.sheetPanelEl.querySelectorAll<HTMLButtonElement>('[data-flower]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeFlowerUrl = btn.dataset.flower!;
        this.closeSheet();
      });
    });
  }

  private renderColorsSheet(): void {
    const swatches = this.paletteColors
      .map(
        (hex) =>
          `<button class="swatch-btn ${hex.toLowerCase() === this.activeColor.toLowerCase() ? 'active' : ''}" data-hex="${hex}" style="background:${hex}"></button>`
      )
      .join('');
    this.sheetPanelEl.innerHTML = `
      <div class="sheet-header">
        <h3 class="sheet-title">Warna & Palet (.swatches)</h3>
        <button class="icon-btn" id="close-sheet">✕</button>
      </div>
      <div style="display:flex;justify-content:center;margin-bottom:12px">
        <div id="iro-wheel"></div>
      </div>
      <div class="swatch-grid">${swatches}</div>
      <div class="setting-row" style="flex-direction:column;align-items:stretch;gap:8px">
        <span>Impor dari Coolors URL / HEX (procreate-swatches-js):</span>
        <div style="display:flex;gap:6px">
          <input type="text" id="coolors-input" placeholder="Paste URL Coolors atau #ff0000 #00ff00..." style="flex:1;padding:8px;border-radius:10px;border:1px solid var(--border-subtle);background:var(--bg-app);color:var(--text-primary);font-size:12px" />
          <button class="icon-btn active" id="btn-parse-colors">Muat</button>
        </div>
      </div>
      <div class="setting-row">
        <span>Ekspor Palet ke Procreate (.swatches)</span>
        <button class="icon-btn active" id="btn-export-swatches">Ekspor .swatches</button>
      </div>
      <div class="setting-row">
        <span>Ambil Palet dari Foto Galeri</span>
        <input type="file" id="photo-palette-input" accept="image/*" style="max-width:170px;font-size:11px" />
      </div>
    `;
    const wheel = new (iro.ColorPicker as unknown as new (el: string, opts: object) => { on: (ev: string, cb: (c: { hexString: string }) => void) => void })(
      '#iro-wheel',
      { width: 170, color: this.activeColor }
    );
    wheel.on('color:change', (c) => this.applyColor(c.hexString));
    this.getEl('close-sheet').addEventListener('click', () => this.closeSheet());
    this.sheetPanelEl.querySelectorAll<HTMLButtonElement>('[data-hex]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.applyColor(btn.dataset.hex!);
        this.closeSheet();
      });
    });
    this.getEl('btn-parse-colors').addEventListener('click', () => {
      const raw = (this.getEl('coolors-input') as HTMLInputElement).value.trim();
      const parsed = parseColors(raw);
      if (parsed.length > 0) {
        this.paletteColors = parsed.slice(0, 30);
        this.applyColor(this.paletteColors[0]);
        this.renderColorsSheet();
        this.showToast(`${this.paletteColors.length} warna dimuat`);
      } else {
        this.showToast('Format warna/Coolors tidak dikenali');
      }
    });
    this.getEl('btn-export-swatches').addEventListener('click', () => {
      const zipBytes = buildSwatchesZip('NoteSketch Palette', this.paletteColors);
      const blob = new Blob([zipBytes as unknown as BlobPart], { type: 'application/zip' });
      this.downloadBlob(blob, `${slugifyFilename('NoteSketch Palette')}.swatches`);
      this.showToast('File .swatches diekspor');
    });
    (this.getEl('photo-palette-input') as HTMLInputElement).addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      const colors = await extractPaletteFromImageFile(file, 12);
      if (colors.length > 0) {
        this.paletteColors = colors;
        this.applyColor(colors[0]);
        this.renderColorsSheet();
        this.showToast(`${colors.length} warna diekstrak dari foto!`);
      }
    });
  }

  private applyColor(hex: string): void {
    this.activeColor = hex;
    this.getEl('color-dot').style.background = hex;
    if (this.activeBrushId === 'eraser') this.selectBrush('inking');
  }

  private renderLayersSheet(): void {
    const rows = this.layers.layers
      .map(
        (l, idx) => `
      <div class="layer-row ${idx === this.layers.activeIndex ? 'active' : ''}" data-layer-idx="${idx}">
        <button class="icon-btn" data-vis="${idx}" style="min-width:36px;min-height:36px">${l.visible ? '👁️' : '🙈'}</button>
        <span class="layer-name">${l.name}</span>
        <select data-blend="${idx}" style="background:var(--bg-app);color:var(--text-primary);border:1px solid var(--border-subtle);border-radius:8px;padding:4px;font-size:12px">
          ${(['source-over', 'multiply', 'screen', 'overlay'] as BlendMode[])
            .map((m) => `<option value="${m}" ${l.blendMode === m ? 'selected' : ''}>${m}</option>`)
            .join('')}
        </select>
      </div>`
      )
      .join('');

    this.sheetPanelEl.innerHTML = `
      <div class="sheet-header">
        <h3 class="sheet-title">Layer (${this.layers.layers.length} / ∞ Unlimited)</h3>
        <div style="display:flex;gap:6px">
          <button class="icon-btn" id="btn-add-layer">+ Tambah</button>
          <button class="icon-btn" id="btn-del-layer">🗑️</button>
          <button class="icon-btn" id="close-sheet">✕</button>
        </div>
      </div>
      <div class="layer-list">${rows}</div>
    `;
    this.getEl('close-sheet').addEventListener('click', () => this.closeSheet());
    this.getEl('btn-add-layer').addEventListener('click', () => {
      this.layers.addLayer();
      this.updateTopBarState();
      this.renderLayersSheet();
    });
    this.getEl('btn-del-layer').addEventListener('click', () => {
      if (!this.layers.deleteActiveLayer()) this.showToast('Minimal 1 layer harus ada');
      this.compositeAll();
      this.updateTopBarState();
      this.renderLayersSheet();
    });
    this.sheetPanelEl.querySelectorAll<HTMLElement>('[data-layer-idx]').forEach((row) => {
      row.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('button, select')) return;
        this.layers.activeIndex = Number(row.dataset.layerIdx);
        this.renderLayersSheet();
      });
    });
    this.sheetPanelEl.querySelectorAll<HTMLButtonElement>('[data-vis]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.layers.toggleVisibility(Number(btn.dataset.vis));
        this.compositeAll();
        this.renderLayersSheet();
      });
    });
    this.sheetPanelEl.querySelectorAll<HTMLSelectElement>('[data-blend]').forEach((sel) => {
      sel.addEventListener('change', () => {
        this.layers.setBlendMode(Number(sel.dataset.blend), sel.value as BlendMode);
        this.compositeAll();
      });
    });
  }

  private renderSettingsSheet(): void {
    this.sheetPanelEl.innerHTML = `
      <div class="sheet-header">
        <h3 class="sheet-title">Optimasi Ibu Jari & Layar 120Hz</h3>
        <button class="icon-btn" id="close-sheet">✕</button>
      </div>
      <div class="setting-row">
        <span>Offset Kursor Ibu Jari</span>
        <select id="sel-offset" style="background:var(--bg-app);color:var(--text-primary);border:1px solid var(--border-subtle);border-radius:8px;padding:6px">
          <option value="off" ${this.thumbSettings.offsetMode === 'off' ? 'selected' : ''}>Mati (Langsung)</option>
          <option value="right" ${this.thumbSettings.offsetMode === 'right' ? 'selected' : ''}>Tangan Kanan (-18, -22px)</option>
          <option value="left" ${this.thumbSettings.offsetMode === 'left' ? 'selected' : ''}>Tangan Kiri (+18, -22px)</option>
        </select>
      </div>
      <div class="setting-row">
        <span>Mode Simulasi Pressure</span>
        <select id="sel-pressure" style="background:var(--bg-app);color:var(--text-primary);border:1px solid var(--border-subtle);border-radius:8px;padding:6px">
          <option value="auto" ${this.thumbSettings.pressureMode === 'auto' ? 'selected' : ''}>Auto (Area + Kecepatan)</option>
          <option value="velocity" ${this.thumbSettings.pressureMode === 'velocity' ? 'selected' : ''}>Kecepatan Saja</option>
          <option value="area" ${this.thumbSettings.pressureMode === 'area' ? 'selected' : ''}>Luas Sentuh Jari</option>
        </select>
      </div>
      <div class="setting-row">
        <span>Stabilizer One-Euro (Anti-Jitter)</span>
        <input type="range" id="rng-stab" min="0" max="1" step="0.05" value="${this.thumbSettings.stabilization}" />
      </div>
      <div class="setting-row">
        <span>Drawing Guide (Grid Bantu)</span>
        <select id="sel-guide" style="background:var(--bg-app);color:var(--text-primary);border:1px solid var(--border-subtle);border-radius:8px;padding:6px">
          <option value="none" ${this.guideMode === 'none' ? 'selected' : ''}>Mati</option>
          <option value="grid2d" ${this.guideMode === 'grid2d' ? 'selected' : ''}>Grid 2D</option>
          <option value="isometric" ${this.guideMode === 'isometric' ? 'selected' : ''}>Isometrik</option>
        </select>
      </div>
      <div class="setting-row">
        <span>Symmetry Assist (Cermin)</span>
        <select id="sel-symmetry" style="background:var(--bg-app);color:var(--text-primary);border:1px solid var(--border-subtle);border-radius:8px;padding:6px">
          <option value="none" ${this.symmetryMode === 'none' ? 'selected' : ''}>Mati</option>
          <option value="vertical" ${this.symmetryMode === 'vertical' ? 'selected' : ''}>Simetri Vertikal</option>
          <option value="horizontal" ${this.symmetryMode === 'horizontal' ? 'selected' : ''}>Simetri Horizontal</option>
          <option value="quad" ${this.symmetryMode === 'quad' ? 'selected' : ''}>Simetri 4-Arah (Mandala)</option>
        </select>
      </div>
      <div class="setting-row">
        <span>Auto-Hide Toolbar Saat Menggambar</span>
        <input type="checkbox" id="chk-autohide" ${this.thumbSettings.autoHideUi ? 'checked' : ''} />
      </div>
      <div class="setting-row">
        <span>Musik Ambient Zen! (Adaptif saat gambar)</span>
        <input type="checkbox" id="chk-zen-music" ${this.zenMusicEnabled ? 'checked' : ''} />
      </div>
      <div class="setting-row">
        <span>Tema Terang (Non-AMOLED)</span>
        <input type="checkbox" id="chk-light" ${document.body.classList.contains('theme-light') ? 'checked' : ''} />
      </div>
    `;
    this.getEl('close-sheet').addEventListener('click', () => this.closeSheet());
    (this.getEl('sel-offset') as HTMLSelectElement).addEventListener('change', (e) => {
      this.thumbSettings.offsetMode = (e.target as HTMLSelectElement).value as ThumbOffsetMode;
    });
    (this.getEl('sel-pressure') as HTMLSelectElement).addEventListener('change', (e) => {
      this.thumbSettings.pressureMode = (e.target as HTMLSelectElement).value as ThumbSettings['pressureMode'];
    });
    (this.getEl('sel-guide') as HTMLSelectElement).addEventListener('change', (e) => {
      this.guideMode = (e.target as HTMLSelectElement).value as GuideMode;
      this.drawGuidesOverlay();
    });
    (this.getEl('sel-symmetry') as HTMLSelectElement).addEventListener('change', (e) => {
      this.symmetryMode = (e.target as HTMLSelectElement).value as SymmetryMode;
      this.drawGuidesOverlay();
    });
    (this.getEl('rng-stab') as HTMLInputElement).addEventListener('input', (e) => {
      this.thumbSettings.stabilization = Number((e.target as HTMLInputElement).value);
      this.filter2D.setStabilization(this.thumbSettings.stabilization);
    });
    (this.getEl('chk-autohide') as HTMLInputElement).addEventListener('change', (e) => {
      this.thumbSettings.autoHideUi = (e.target as HTMLInputElement).checked;
      document.body.classList.toggle('auto-hide-ui', this.thumbSettings.autoHideUi);
    });
    (this.getEl('chk-zen-music') as HTMLInputElement).addEventListener('change', (e) => {
      this.toggleZenMusic((e.target as HTMLInputElement).checked);
    });
    (this.getEl('chk-light') as HTMLInputElement).addEventListener('change', (e) => {
      document.body.classList.toggle('theme-light', (e.target as HTMLInputElement).checked);
    });
  }

  private toggleZenMusic(enabled: boolean): void {
    this.zenMusicEnabled = enabled;
    this.zenSynth.toggle(enabled);
  }

  private setZenMusicVolume(vol: number): void {
    if (this.zenMusicEnabled) {
      this.zenSynth.setActivity(vol > 0.5);
    }
  }

  private renderExportSheet(): void {
    this.sheetPanelEl.innerHTML = `
      <div class="sheet-header">
        <h3 class="sheet-title">Ekspor, Bagikan & Kanvas</h3>
        <button class="icon-btn" id="close-sheet">✕</button>
      </div>
      <div class="setting-row">
        <span>Unduh PNG Resolusi Tinggi (${this.layers.dpr}x DPR)</span>
        <button class="icon-btn active" id="btn-dl-png">Unduh PNG</button>
      </div>
      <div class="setting-row">
        <span>Unduh PSD Multi-Layer (Adobe Photoshop)</span>
        <button class="icon-btn active" id="btn-dl-psd">Unduh PSD</button>
      </div>
      <div class="setting-row">
        <span>Unduh SVG</span>
        <button class="icon-btn active" id="btn-dl-svg">Unduh SVG</button>
      </div>
      <div class="setting-row">
        <span>Bagikan ke Galeri / WhatsApp (Android)</span>
        <button class="icon-btn active" id="btn-share-png">Share</button>
      </div>
      <div class="setting-row">
        <span>Putar Time-Lapse Proses Sketsa (${this.recordedStrokes.length} goresan)</span>
        <button class="icon-btn active" id="btn-timelapse">▶ Putar</button>
      </div>
      <div class="setting-row">
        <span>Adjustments (Brightness, Contrast, Blur)</span>
        <button class="icon-btn active" id="btn-open-adjust">Buka</button>
      </div>
      <div class="setting-row">
        <span>Selection & Transform (Potong/Geser/Putar)</span>
        <button class="icon-btn active" id="btn-start-select">Pilih Area</button>
      </div>
      <div class="setting-row">
        <span>Bersihkan Layer Aktif</span>
        <button class="icon-btn" id="btn-clear-layer" style="color:var(--danger)">Clear Layer</button>
      </div>
    `;
    this.getEl('close-sheet').addEventListener('click', () => this.closeSheet());
    this.getEl('btn-dl-png').addEventListener('click', async () => {
      const blob = await this.layers.exportPngBlob(true);
      this.downloadBlob(blob, `notesketch-${Date.now()}.png`);
      this.showToast('PNG berhasil diunduh');
    });
    this.getEl('btn-dl-psd').addEventListener('click', async () => {
      this.showToast('Menyiapkan PSD multi-layer...');
      const blob = await this.layers.exportPsdBlob();
      this.downloadBlob(blob, `notesketch-${Date.now()}.psd`);
      this.showToast('PSD multi-layer berhasil diunduh');
    });
    this.getEl('btn-dl-svg').addEventListener('click', async () => {
      const blob = await this.layers.exportSvgBlob();
      this.downloadBlob(blob, `notesketch-${Date.now()}.svg`);
      this.showToast('SVG berhasil diunduh');
    });
    this.getEl('btn-share-png').addEventListener('click', async () => {
      const blob = await this.layers.exportPngBlob(true);
      const file = new File([blob], `notesketch-${Date.now()}.png`, { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: 'Sketsa NoteSketch 13' });
      } else {
        this.showToast('Web Share file tidak didukung di browser ini');
      }
    });
    this.getEl('btn-timelapse').addEventListener('click', () => {
      this.closeSheet();
      void this.playTimelapse();
    });
    this.getEl('btn-open-adjust').addEventListener('click', () => this.openSheet('adjust'));
    this.getEl('btn-start-select').addEventListener('click', () => {
      this.isSelectTool = true;
      this.isFillTool = false;
      this.closeSheet();
      this.showToast('Tarik kotak di kanvas untuk Selection & Transform');
    });
    this.getEl('btn-clear-layer').addEventListener('click', () => {
      this.triggerClearWash();
      this.layers.clearActiveLayer();
      this.compositeAll();
      this.updateTopBarState();
      this.scheduleAutoSave();
      this.closeSheet();
      this.showToast('Layer aktif dibersihkan');
    });
  }

  private renderAdjustmentsSheet(): void {
    const params: AdjustmentParams = { brightness: 0, contrast: 0, saturation: 0, blur: 0, invert: false };
    this.sheetPanelEl.innerHTML = `
      <div class="sheet-header">
        <h3 class="sheet-title">Adjustments Layer Aktif</h3>
        <button class="icon-btn" id="close-sheet">✕</button>
      </div>
      <div class="setting-row"><span>Brightness</span><input type="range" id="adj-b" min="-80" max="80" value="0" /></div>
      <div class="setting-row"><span>Contrast</span><input type="range" id="adj-c" min="-80" max="80" value="0" /></div>
      <div class="setting-row"><span>Saturation</span><input type="range" id="adj-s" min="-100" max="100" value="0" /></div>
      <div class="setting-row"><span>Blur (px)</span><input type="range" id="adj-blur" min="0" max="12" value="0" /></div>
      <div class="setting-row"><span>Invert Warna</span><input type="checkbox" id="adj-inv" /></div>
      <div class="setting-row"><button class="icon-btn active" id="btn-apply-adj" style="width:100%">Terapkan ke Layer</button></div>
    `;
    this.getEl('close-sheet').addEventListener('click', () => this.closeSheet());
    this.getEl('btn-apply-adj').addEventListener('click', () => {
      params.brightness = Number((this.getEl('adj-b') as HTMLInputElement).value);
      params.contrast = Number((this.getEl('adj-c') as HTMLInputElement).value);
      params.saturation = Number((this.getEl('adj-s') as HTMLInputElement).value);
      params.blur = Number((this.getEl('adj-blur') as HTMLInputElement).value);
      params.invert = (this.getEl('adj-inv') as HTMLInputElement).checked;
      this.layers.applyAdjustment(params);
      this.compositeAll();
      this.updateTopBarState();
      this.scheduleAutoSave();
      this.closeSheet();
      this.showToast('Adjustment diterapkan');
    });
  }

  private renderTransformSheet(): void {
    this.sheetPanelEl.innerHTML = `
      <div class="sheet-header">
        <h3 class="sheet-title">Transform Seleksi</h3>
        <button class="icon-btn" id="close-sheet">✕</button>
      </div>
      <div class="setting-row"><span>Geser X (px)</span><input type="range" id="tr-dx" min="-200" max="200" value="0" /></div>
      <div class="setting-row"><span>Geser Y (px)</span><input type="range" id="tr-dy" min="-200" max="200" value="0" /></div>
      <div class="setting-row"><span>Skala (%)</span><input type="range" id="tr-sc" min="25" max="250" value="100" /></div>
      <div class="setting-row"><span>Putar (°)</span><input type="range" id="tr-rot" min="-180" max="180" value="0" /></div>
      <div class="setting-row" style="gap:8px">
        <button class="icon-btn" id="btn-cancel-tr" style="flex:1">Batal</button>
        <button class="icon-btn active" id="btn-apply-tr" style="flex:1">Terapkan</button>
      </div>
    `;
    const cleanup = () => {
      this.isSelectTool = false;
      this.selectionRect = null;
      this.drawGuidesOverlay();
      this.closeSheet();
    };
    this.getEl('close-sheet').addEventListener('click', cleanup);
    this.getEl('btn-cancel-tr').addEventListener('click', cleanup);
    this.getEl('btn-apply-tr').addEventListener('click', () => {
      if (this.selectionRect) {
        const dx = Number((this.getEl('tr-dx') as HTMLInputElement).value);
        const dy = Number((this.getEl('tr-dy') as HTMLInputElement).value);
        const sc = Number((this.getEl('tr-sc') as HTMLInputElement).value) / 100;
        const rot = Number((this.getEl('tr-rot') as HTMLInputElement).value);
        this.layers.transformSelectionRect(this.selectionRect, dx, dy, sc, rot);
        this.compositeAll();
        this.updateTopBarState();
        this.scheduleAutoSave();
        this.showToast('Transformasi diterapkan');
      }
      cleanup();
    });
  }

  private openQuickMenu(): void {
    const actions = [
      { label: '↩ Undo', fn: () => this.performUndo() },
      { label: '↪ Redo', fn: () => this.performRedo() },
      { label: '🎨 Adjust', fn: () => this.openSheet('adjust') },
      { label: '🪞 Simetri', fn: () => {
        const order: SymmetryMode[] = ['none', 'vertical', 'horizontal', 'quad'];
        this.symmetryMode = order[(order.indexOf(this.symmetryMode) + 1) % order.length];
        this.drawGuidesOverlay();
        this.showToast(`Simetri: ${this.symmetryMode}`);
      }},
      { label: '✂️ Seleksi', fn: () => {
        this.isSelectTool = true;
        this.isFillTool = false;
        this.showToast('Tarik kotak di kanvas untuk Seleksi');
      }},
      { label: '🧹 Clear', fn: () => {
        this.triggerClearWash();
        this.layers.clearActiveLayer();
        this.compositeAll();
        this.updateTopBarState();
      }}
    ];
    const itemsHtml = actions
      .map((a, idx) => {
        const angle = (idx / actions.length) * Math.PI * 2 - Math.PI * 0.5;
        const x = 120 + Math.cos(angle) * 82;
        const y = 120 + Math.sin(angle) * 82;
        return `<button class="quick-slice-btn" data-qidx="${idx}" style="left:${x}px;top:${y}px">${a.label}</button>`;
      })
      .join('');
    this.quickMenuBackdropEl.innerHTML = `
      <div class="quick-menu-wheel">
        ${itemsHtml}
        <button class="quick-center-btn" id="close-quick">✕</button>
      </div>
    `;
    this.quickMenuBackdropEl.classList.add('open');
    this.getEl('close-quick').addEventListener('click', () => this.closeQuickMenu());
    this.quickMenuBackdropEl.querySelectorAll<HTMLButtonElement>('[data-qidx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = actions[Number(btn.dataset.qidx)];
        this.closeQuickMenu();
        act.fn();
      });
    });
  }

  private closeQuickMenu(): void {
    this.quickMenuBackdropEl.classList.remove('open');
  }

  private triggerClearWash(): void {
    this.clearWashEl.classList.add('active');
    window.setTimeout(() => this.clearWashEl.classList.remove('active'), 320);
  }

  private expandSymmetryPoints(pts: RawInputPoint[], mode: SymmetryMode): RawInputPoint[][] {
    if (mode === 'none') return [pts];
    const mirrorX = (arr: RawInputPoint[]) => arr.map((p) => ({ ...p, x: this.logicalW - p.x }));
    const mirrorY = (arr: RawInputPoint[]) => arr.map((p) => ({ ...p, y: this.logicalH - p.y }));
    if (mode === 'vertical') return [pts, mirrorX(pts)];
    if (mode === 'horizontal') return [pts, mirrorY(pts)];
    return [pts, mirrorX(pts), mirrorY(pts), mirrorX(mirrorY(pts))];
  }

  private drawGuidesOverlay(): void {
    const ctx = this.guidesCtx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.guidesCanvas.width, this.guidesCanvas.height);

    const { scale, tx, ty } = this.transform;
    ctx.setTransform(scale * this.layers.dpr, 0, 0, scale * this.layers.dpr, tx * this.layers.dpr, ty * this.layers.dpr);

    const left = -tx / scale;
    const top = -ty / scale;
    const right = (this.logicalW - tx) / scale;
    const bottom = (this.logicalH - ty) / scale;

    if (this.guideMode === 'grid2d') {
      ctx.strokeStyle = 'rgba(111, 134, 214, 0.25)';
      ctx.lineWidth = 1 / scale;
      const startX = Math.floor(left / 40) * 40;
      const startY = Math.floor(top / 40) * 40;
      for (let x = startX; x <= right; x += 40) {
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x, bottom);
        ctx.stroke();
      }
      for (let y = startY; y <= bottom; y += 40) {
        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(right, y);
        ctx.stroke();
      }
    } else if (this.guideMode === 'isometric') {
      ctx.strokeStyle = 'rgba(111, 134, 214, 0.22)';
      ctx.lineWidth = 1 / scale;
      const step = 48;
      const h = bottom - top;
      const startX = Math.floor((left - h * 1.732) / step) * step;
      for (let x = startX; x <= right + h * 1.732; x += step) {
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x + h * 1.732, bottom);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x - h * 1.732, bottom);
        ctx.stroke();
      }
    }

    if (this.symmetryMode === 'vertical' || this.symmetryMode === 'quad') {
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.6)';
      ctx.lineWidth = 1.5 / scale;
      ctx.setLineDash([6 / scale, 6 / scale]);
      ctx.beginPath();
      ctx.moveTo(this.logicalW * 0.5, top);
      ctx.lineTo(this.logicalW * 0.5, bottom);
      ctx.stroke();
    }
    if (this.symmetryMode === 'horizontal' || this.symmetryMode === 'quad') {
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.6)';
      ctx.lineWidth = 1.5 / scale;
      ctx.setLineDash([6 / scale, 6 / scale]);
      ctx.beginPath();
      ctx.moveTo(left, this.logicalH * 0.5);
      ctx.lineTo(right, this.logicalH * 0.5);
      ctx.stroke();
    }

    if (this.selectionRect) {
      ctx.strokeStyle = '#3b82f6';
      ctx.lineWidth = 2 / scale;
      ctx.setLineDash([6 / scale, 4 / scale]);
      ctx.strokeRect(
        this.selectionRect.x,
        this.selectionRect.y,
        this.selectionRect.w,
        this.selectionRect.h
      );
    }
    ctx.restore();
  }

  private async playTimelapse(): Promise<void> {
    if (this.recordedStrokes.length === 0) {
      this.showToast('Belum ada goresan terekam untuk Time-Lapse');
      return;
    }
    this.showToast(`Memutar Time-Lapse (${this.recordedStrokes.length} goresan)...`);
    const ctx = this.displayCtx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.layers.backgroundColor;
    ctx.fillRect(0, 0, this.displayCanvas.width, this.displayCanvas.height);
    ctx.setTransform(
      this.transform.scale * this.layers.dpr,
      0,
      0,
      this.transform.scale * this.layers.dpr,
      this.transform.tx * this.layers.dpr,
      this.transform.ty * this.layers.dpr
    );

    for (const rec of this.recordedStrokes) {
      const preset = { ...BRUSH_PRESETS[rec.brushId], size: rec.size };
      const symStrokes = this.expandSymmetryPoints(rec.points, rec.symmetry);
      for (const pts of symStrokes) {
        if (rec.flowerUrl) {
          const strokePts = computeStrokePoints(pts, preset, this.thumbSettings.pressureMode);
          renderFlowerStroke(ctx, strokePts, rec.flowerUrl);
        } else {
          renderPerfectFreehandStroke(
            ctx,
            pts,
            preset,
            rec.color,
            this.thumbSettings.pressureMode,
            true
          );
        }
      }
      await new Promise((r) => setTimeout(r, 90));
    }
    ctx.restore();
    window.setTimeout(() => this.compositeAll(), 700);
  }

  private scheduleAutoSave(): void {
    this.hasUnsavedChanges = true;
    this.saveBadgeEl.textContent = 'Menyimpan...';
    if (this.autoSaveTimer) clearTimeout(this.autoSaveTimer);
    this.autoSaveTimer = window.setTimeout(() => void this.persistNow(), 5000);
  }

  private async persistNow(): Promise<void> {
    try {
      const serialized = await Promise.all(
        this.layers.layers.map(async (l) => ({
          id: l.id,
          name: l.name,
          visible: l.visible,
          opacity: l.opacity,
          blendMode: l.blendMode,
          tiles: await Promise.all(
            Array.from(l.tiles.entries()).map(async ([key, tile]) => ({
              key,
              blob: await canvasToBlob(tile)
            }))
          )
        }))
      );
      await saveSketchToDB({
        updatedAt: Date.now(),
        backgroundColor: this.layers.backgroundColor,
        activeIndex: this.layers.activeIndex,
        layers: serialized
      });
      this.hasUnsavedChanges = false;
      this.saveBadgeEl.textContent = 'Tersimpan';
    } catch {
      this.saveBadgeEl.textContent = 'Gagal simpan';
    }
  }

  private async restoreFromIndexedDB(): Promise<void> {
    try {
      const saved = await loadSketchFromDB();
      if (!saved || saved.layers.length === 0) return;

      while (this.layers.layers.length < saved.layers.length) {
        this.layers.addLayer();
      }
      for (let i = 0; i < saved.layers.length; i++) {
        const s = saved.layers[i];
        const target = this.layers.layers[i];
        target.name = s.name;
        target.visible = s.visible;
        target.opacity = s.opacity;
        target.blendMode = s.blendMode;
        target.tiles.clear();
        for (const t of s.tiles) {
          const { tx, ty } = parseTileKey(t.key);
          const tileCanvas = this.layers.createTileCanvas();
          const img = await blobToImage(t.blob);
          tileCanvas.getContext('2d')?.drawImage(img, 0, 0);
          target.tiles.set(`${tx},${ty}`, tileCanvas);
        }
      }
      this.layers.activeIndex = Math.min(saved.activeIndex, this.layers.layers.length - 1);
      this.saveBadgeEl.textContent = 'Dipulihkan';
    } catch {
      // Abaikan jika baru pertama kali
    }
  }

  private bindLifecycleEvents(): void {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && this.hasUnsavedChanges) {
        void this.persistNow();
      }
    });

    window.addEventListener('popstate', () => {
      if (this.activeSheet) {
        this.closeSheet();
      }
    });

    window.addEventListener('beforeunload', (e) => {
      if (this.hasUnsavedChanges) {
        e.preventDefault();
      }
    });
  }

  private downloadBlob(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  private showToast(msg: string): void {
    this.toastEl.textContent = msg;
    this.toastEl.classList.add('show');
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.remove('show');
    }, 1800);
  }
}
