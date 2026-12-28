import iro from '@jaames/iro';
import { buildSwatchesZip, parseColors, slugifyFilename } from 'procreate-swatches-js';
import { extractPaletteFromImageFile, type AdjustmentParams } from '../engine/adjustments';
import {
  WORLD_COLORS,
  findNearestWorldColor,
  getColorHarmonies,
  getOklchToneRamp,
  hexToOklch,
  oklchToHex,
  renderHarmonyWheelCanvas,
  renderOklch2DPlane,
  renderOklchHueStrip,
  type HarmonyKind
} from '../engine/colorScience';
import { LayerManager, parseTileKey } from '../engine/layerManager';
import { DesktopInputController } from '../engine/desktopInput';
import { PointFilter2D } from '../engine/oneEuroFilter';
import { computeStrokePoints } from '../engine/pressure';
import { detectQuickShape } from '../engine/quickShape';
import {
  createDefaultRulerState,
  hitTestRuler,
  renderActiveRuler,
  RULER_LIST,
  snapPointToRuler,
  type RulerHitPart,
  type RulerKind,
  type RulerState
} from '../engine/rulers';
import { pcSvg } from './icons';
import {
  DEFAULT_PROJECT_ID,
  blobToImage,
  canvasToBlob,
  deleteSketchFromDB,
  getDeviceLabel,
  getStorageQuotaInfo,
  listSketchesFromDB,
  loadSketchFromDB,
  saveSketchToDB,
  setDeviceLabel,
  type CollabMeta
} from '../engine/storage';
import {
  CollabSession,
  MAX_SAFE_COLLABORATORS,
  ensureLobbyHostOrAnnounce,
  generateRoomCode,
  hashRoomPassword,
  subscribeOpenCollabRooms,
  unannounceCollabRoom,
  type CollabPeerInfo,
  type CollabSnapshot,
  type CollabStrokePacket,
  type OpenRoomListing,
  type QuotaRequestItem
} from '../engine/collab';
import {
  connectAndReceiveProject,
  exportSketchPackBlob,
  importSketchPackBlob,
  normalizeTransferCode,
  startSenderSession,
  type SenderSessionHandle
} from '../engine/deviceTransfer';
import { renderProcraftBrushPreview } from '../engine/brushPreview';
import {
  ALL_BRUSH_PRESETS,
  BRUSH_PRESETS,
  PROCRAFT_SETS,
  ZEN_FLOWERS,
  getBrushPreset,
  preloadBrushAssets,
  renderFlowerStroke,
  renderPerfectFreehandStroke
} from '../engine/strokeRenderer';
import type {
  AnimFrameRole,
  AnimPlayMode,
  BlendMode,
  BrushId,
  CanvasMode,
  CanvasTransform,
  GuideMode,
  PaperGrainKind,
  RawInputPoint,
  RecordedStroke,
  SymmetryMode,
  ThumbOffsetMode,
  ThumbSettings
} from '../engine/types';
import { TactileBrushFeedback } from '../engine/tactileFeedback';
import { ZenAmbientSynth } from '../engine/zenAudio';

const QUICK_SWATCHES = [
  '#0f172a',
  '#ffffff',
  '#ef4444',
  '#f59e0b',
  '#22c55e',
  '#3b82f6',
  '#0076fd',
  '#a855f7',
  '#ec4899',
  '#14b8a6',
  '#64748b',
  '#78350f'
];

type SheetName = 'brushes' | 'colors' | 'layers' | 'actions' | 'adjust' | 'transform' | null;
type ActionsTab = 'add' | 'canvas' | 'share' | 'prefs' | 'help';
type ToolMode = 'brush' | 'smudge' | 'eraser' | 'fill' | 'select';

export class SketchApp {
  private root: HTMLElement;
  private viewportEl!: HTMLElement;
  private displayCanvas!: HTMLCanvasElement;
  private displayCtx!: CanvasRenderingContext2D;
  private previewCanvas!: HTMLCanvasElement;
  private rafNavId: number | null = null;
  private previewCtx!: CanvasRenderingContext2D;
  private guidesCanvas!: HTMLCanvasElement;
  private guidesCtx!: CanvasRenderingContext2D;
  private clusterEl!: HTMLElement;
  private dragCardEl!: HTMLElement;
  private dragCardTitleEl!: HTMLElement;
  private dragCardValEl!: HTMLElement;
  private dragCardPreviewEl!: HTMLElement;
  private galleryScreenEl!: HTMLElement;
  private crosshairEl!: HTMLElement;
  private dropletEl!: HTMLElement;
  private clearWashEl!: HTMLElement;
  private quickMenuBackdropEl!: HTMLElement;
  private toastEl!: HTMLElement;
  private sheetBackdropEl!: HTMLElement;
  private sheetPanelEl!: HTMLElement;
  private refWindowEl!: HTMLElement;
  private refImgEl!: HTMLImageElement;

  private layers!: LayerManager;
  private logicalW = 0;
  private logicalH = 0;
  private currentProjectId = DEFAULT_PROJECT_ID;
  private currentProjectTitle = 'Artwork 1';

  private toolMode: ToolMode = 'brush';
  private activeBrushId: BrushId = 'inking';
  private customSize = BRUSH_PRESETS.inking.size;
  private brushOpacity = 1.0;
  private customThinning = BRUSH_PRESETS.inking.thinning;
  private customStreamline = BRUSH_PRESETS.inking.streamline;
  private customTaper = BRUSH_PRESETS.inking.taperEnd;
  private activeColor = (() => {
    try {
      const bg = localStorage.getItem('sketch_default_bg') || '#1c1f26';
      return bg.toLowerCase() === '#ffffff' || bg.toLowerCase() === '#f5efe6' ? '#0f172a' : '#f8fafc';
    } catch {
      return '#f8fafc';
    }
  })();
  private paletteColors = [...QUICK_SWATCHES];
  private activeFlowerUrl: string = ZEN_FLOWERS[0].url;
  private zenSynth = new ZenAmbientSynth();
  private tactile = new TactileBrushFeedback();
  private zenMusicEnabled = false;
  private dynamicBrushScaling = true; // true = Relative to Screen (ikut zoom), false = Relative to Canvas
  private actionsTab: ActionsTab = 'canvas';
  private activeBrushSetName = 'Hero Brushes';
  private lastPenEventAt = 0;
  private brushSearchQuery = '';
  private clusterExpanded = true;
  private galleryFilter: 'all' | 'mine' | 'shared' = 'all';
  private collabMeta: CollabMeta | null = null;
  private collabSession: CollabSession | null = null;
  private collabPeers: CollabPeerInfo[] = [];
  private pendingQuotaRequests: QuotaRequestItem[] = [];
  private lobbyTimer: number | null = null;
  private lobbyUnsubscribe: (() => void) | null = null;
  private remoteCursors = new Map<string, { name: string; x: number; y: number; color: string; updatedAt: number }>();
  private lastCursorSentAt = 0;
  private chatMessages: Array<{ name: string; text: string; ts: number; mine?: boolean }> = [];
  private chatOpen = false;
  private chatUnread = 0;

  private selectionRect: { x: number; y: number; w: number; h: number } | null = null;
  private guideMode: GuideMode = 'none';
  private symmetryMode: SymmetryMode = 'none';
  private mirrorView = false;
  private valueCheck = false;
  private rulerState: RulerState = createDefaultRulerState();
  private rulerDragMode: RulerHitPart = null;
  private rulerDragStartWorld = { x: 0, y: 0 };
  private rulerInitState = { x: 0, y: 0, angle: 0, length: 0, radius: 0 };
  private rulerHudEl!: HTMLElement;
  private recordedStrokes: RecordedStroke[] = [];
  private quickShapeTimer: number | null = null;
  private quickShapeSnapped = false;
  private isColorDropping = false;
  private notifiedPen = false;

  private thumbSettings: ThumbSettings = {
    offsetMode: 'off',
    offsetX: 0,
    offsetY: 0,
    showCrosshair: true,
    stabilization: (() => {
      try {
        const s = localStorage.getItem('sketch_stabilization');
        if (s !== null) {
          const n = Number(s);
          if (Number.isFinite(n)) return Math.max(0, Math.min(1, n));
        }
      } catch {}
      return 0.55;
    })(),
    pressureMode: 'auto',
    autoHideUi: true
  };

  private transform: CanvasTransform = { scale: 1, tx: 0, ty: 0 };
  private filter2D = new PointFilter2D();
  private activePointers = new Map<number, { x: number; y: number }>();
  private isDrawing = false;
  private rawStroke: RawInputPoint[] = [];
  private longPressTimer: number | null = null;
  private strokeStartPos = { x: 0, y: 0 };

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

    const desktopInput = new DesktopInputController({
      onSelectBrush: () => this.setToolMode('brush'),
      onSelectEraser: () => this.setToolMode('eraser'),
      onAdjustBrushSize: (factor) => {
        this.customSize = Math.max(1, Math.min(1200, Math.round(this.customSize * factor)));
        this.updateSideSlidersUI();
      },
      onUndo: () => this.performUndo(),
      onRedo: () => this.performRedo(),
      onSpacePanChange: (active) => {
        this.viewportEl.style.cursor = active ? 'grab' : '';
      },
      onHoverMove: (cx, cy) => {
        if (!this.isDrawing) this.updateCrosshair(cx, cy, false);
      },
      onHoverLeave: () => {
        if (!this.isDrawing) this.crosshairEl.style.display = 'none';
      },
      isModalOpen: () => Boolean(this.activeSheet)
    });
    desktopInput.attach(this.viewportEl);

    const hashMatch = window.location.hash.match(/^#canvas=([^&]+)/);
    if (hashMatch) {
      this.currentProjectId = decodeURIComponent(hashMatch[1]);
      await this.restoreFromIndexedDB(this.currentProjectId);
      this.compositeAll();
      this.updateTopBarState();
      this.updateSideSlidersUI();
      this.renderAnimTimelineBar();
    } else {
      this.compositeAll();
      this.updateTopBarState();
      this.updateSideSlidersUI();
      await this.openGalleryScreen(false);
    }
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

      <!-- ProCraft Pocket 2-Row Top-Left Tool Cluster -->
      <div class="pc-cluster ui-chrome" id="pc-cluster">
        <div class="pc-cluster-row">
          <button class="pc-btn active" id="tool-brush" title="Brush" aria-label="Brush">
            <img class="pc-icon" src="./assets/icons/brush.svg" alt="Brush" />
          </button>
          <button class="pc-btn" id="tool-smudge" title="Smudge" aria-label="Smudge">
            <img class="pc-icon" src="./assets/icons/smudge.svg" alt="Smudge" />
          </button>
          <button class="pc-btn" id="tool-eraser" title="Erase" aria-label="Erase">
            <img class="pc-icon" src="./assets/icons/erase.svg" alt="Erase" />
          </button>
          <button class="pc-btn" id="btn-layers" title="Layers" aria-label="Layers">
            <img class="pc-icon" src="./assets/icons/layers.svg" alt="Layers" />
            <span class="pc-badge-count" id="layers-count">1</span>
          </button>
          <button class="pc-well-btn" id="nav-color" title="Colours (Drag for ColorDrop)" aria-label="Colours">
            <span class="pc-colour-well" id="color-dot" style="background:${this.activeColor}"></span>
          </button>
          <button class="pc-btn" id="btn-cluster-toggle" title="Collapse/Expand" aria-label="Toggle toolbar">⋯</button>
        </div>
        <div class="pc-cluster-row pc-cluster-row-extra">
          <button class="pc-well-btn" id="btn-gallery" title="Gallery" aria-label="Gallery">
            <span class="pc-well-disc"><img class="pc-icon pc-icon-sm" src="./assets/icons/menuchevron.svg" alt="Gallery" /></span>
          </button>
          <button class="pc-well-btn" id="btn-actions" title="Actions" aria-label="Actions">
            <span class="pc-well-disc"><img class="pc-icon pc-icon-sm" src="./assets/icons/actions.svg" alt="Actions" /></span>
          </button>
          <button class="pc-well-btn" id="btn-adjust" title="Adjustments" aria-label="Adjustments">
            <span class="pc-well-disc"><img class="pc-icon pc-icon-sm" src="./assets/icons/adjustments.svg" alt="Adjustments" /></span>
          </button>
          <button class="pc-well-btn" id="btn-selection" title="Selection" aria-label="Selection">
            <span class="pc-well-disc"><img class="pc-icon pc-icon-sm" src="./assets/icons/selection.svg" alt="Selection" /></span>
          </button>
          <button class="pc-well-btn" id="btn-transform" title="Transform" aria-label="Transform">
            <span class="pc-well-disc"><img class="pc-icon pc-icon-sm" src="./assets/icons/transform.svg" alt="Transform" /></span>
          </button>
        </div>
      </div>

      <!-- Top-Right Undo / Redo / QuickMenu Capsule -->
      <div class="pc-top-right ui-chrome">
        <div class="pc-pill-capsule">
          <button class="pc-btn" id="btn-undo" title="Undo (2-finger tap)" aria-label="Undo">
            <img class="pc-icon pc-icon-sm" src="./assets/icons/undo.svg" alt="Undo" />
          </button>
          <button class="pc-btn" id="btn-redo" title="Redo (3-finger tap)" aria-label="Redo">
            <img class="pc-icon pc-icon-sm" src="./assets/icons/redo.svg" alt="Redo" />
          </button>
          <button class="pc-btn" id="btn-quick-menu" title="QuickMenu" aria-label="QuickMenu">
            <img class="pc-icon pc-icon-sm" src="./assets/icons/gesturequickmenu.svg" alt="QuickMenu" />
          </button>
          <button class="pc-zoom-pill" id="btn-zoom-reset" aria-label="Reset zoom to 100%">100%</button>
        </div>
      </div>

      <!-- ProCraft Left Vertical Glass Side Bar (Size + Opacity) -->
      <div class="pc-sidebar ui-chrome">
        <div class="pc-vslider" id="slider-size" role="slider" aria-label="Brush Size" aria-valuemin="1" aria-valuemax="1200">
          <div class="pc-vslider-thumb" id="thumb-size"></div>
          <span class="pc-vslider-label">Size</span>
        </div>
        <div class="pc-vslider" id="slider-opacity" role="slider" aria-label="Brush Opacity" aria-valuemin="1" aria-valuemax="100">
          <div class="pc-vslider-thumb" id="thumb-opacity"></div>
          <span class="pc-vslider-label">Opacity</span>
        </div>
      </div>

      <!-- ProCraft 190x190 Dark Glass Drag Card -->
      <div class="pc-drag-card" id="pc-drag-card">
        <div class="pc-drag-card-title">
          <span id="drag-card-title">Size</span>
          <span id="drag-card-val">11px</span>
        </div>
        <div class="pc-drag-card-preview" id="drag-card-preview"></div>
      </div>

      <!-- Bottom Sheet Container -->
      <div class="sheet-backdrop" id="sheet-backdrop">
        <div class="sheet-panel" id="sheet-panel"></div>
      </div>

      <!-- ProCraft Gallery Screen -->
      <div class="gallery-screen" id="gallery-screen"></div>

      <!-- ProCraft Floating Reference Window -->
      <div class="pc-ref-window" id="pc-ref-window">
        <div class="pc-ref-bar" id="pc-ref-bar">
          <span>Reference</span>
          <button id="pc-ref-close" style="background:none;border:none;color:inherit;cursor:pointer;font-weight:700">✕</button>
        </div>
        <img id="pc-ref-img" alt="Reference" />
      </div>

      <!-- Animation Mode Timeline & Player Bar -->
      <div class="anim-bar ui-chrome" id="anim-bar"></div>

      <!-- Precision Ruler & Fengshui HUD Bar -->
      <div class="ruler-hud ui-chrome" id="ruler-hud"></div>

      <!-- 3D Sketch Workspace (Spetchpad) -->
      <div class="sketch3d-workspace" id="sketch3d-workspace"></div>

      <!-- Real-Time Collab HUD Pill & Simple Chat -->
      <div class="collab-hud ui-chrome" id="collab-hud"></div>
      <div class="collab-chat-box ui-chrome" id="collab-chat-box"></div>
    `;

    this.viewportEl = this.getEl('viewport');
    this.displayCanvas = this.getEl('display-canvas') as HTMLCanvasElement;
    this.previewCanvas = this.getEl('preview-canvas') as HTMLCanvasElement;
    this.guidesCanvas = this.getEl('guides-canvas') as HTMLCanvasElement;
    this.clusterEl = this.getEl('pc-cluster');
    this.dragCardEl = this.getEl('pc-drag-card');
    this.dragCardTitleEl = this.getEl('drag-card-title');
    this.dragCardValEl = this.getEl('drag-card-val');
    this.dragCardPreviewEl = this.getEl('drag-card-preview');
    this.galleryScreenEl = this.getEl('gallery-screen');
    this.crosshairEl = this.getEl('thumb-crosshair');
    this.dropletEl = this.getEl('color-droplet');
    this.clearWashEl = this.getEl('clear-wash');
    this.quickMenuBackdropEl = this.getEl('quick-menu-backdrop');
    this.toastEl = this.getEl('toast');
    this.sheetBackdropEl = this.getEl('sheet-backdrop');
    this.sheetPanelEl = this.getEl('sheet-panel');
    this.refWindowEl = this.getEl('pc-ref-window');
    this.refImgEl = this.getEl('pc-ref-img') as HTMLImageElement;

    this.getEl('pc-ref-close').addEventListener('click', () => {
      this.refWindowEl.classList.remove('open');
    });
    let refDrag = { active: false, sx: 0, sy: 0, ox: 0, oy: 0 };
    this.refWindowEl.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).id === 'pc-ref-close') return;
      this.refWindowEl.setPointerCapture(e.pointerId);
      const r = this.refWindowEl.getBoundingClientRect();
      refDrag = { active: true, sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top };
    });
    this.refWindowEl.addEventListener('pointermove', (e) => {
      if (!refDrag.active) return;
      this.refWindowEl.style.left = `${refDrag.ox + (e.clientX - refDrag.sx)}px`;
      this.refWindowEl.style.top = `${refDrag.oy + (e.clientY - refDrag.sy)}px`;
      this.refWindowEl.style.right = 'auto';
    });
    this.refWindowEl.addEventListener('pointerup', () => { refDrag.active = false; });

    document.body.classList.toggle('auto-hide-ui', this.thumbSettings.autoHideUi);
    this.bindToolbarEvents();
    this.bindSideSliders();
  }

  private getEl(id: string): HTMLElement {
    const el = document.getElementById(id);
    if (!el) throw new Error(`Element #${id} tidak ditemukan`);
    return el;
  }

  private setupCanvases(): void {
    for (const canvas of [this.displayCanvas, this.previewCanvas, this.guidesCanvas]) {
      canvas.width = Math.round(this.logicalW * this.layers.dpr);
      canvas.height = Math.round(this.logicalH * this.layers.dpr);
    }

    const dCtx =
      this.displayCanvas.getContext('2d', { alpha: false }) ??
      this.displayCanvas.getContext('2d');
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
    if (zoomBtn) {
      const pct = this.transform.scale * 100;
      zoomBtn.textContent =
        pct >= 10000
          ? `${(pct / 100).toFixed(0)}x`
          : pct >= 1
            ? `${Math.round(pct)}%`
            : `${Number(pct.toPrecision(2))}%`;
    }
    if (this.rafNavId === null) {
      this.rafNavId = requestAnimationFrame(() => {
        this.rafNavId = null;
        this.compositeAll(true);
        this.drawGuidesOverlay();
      });
    }
    if (this.navCrispTimer) clearTimeout(this.navCrispTimer);
    this.navCrispTimer = window.setTimeout(() => {
      this.compositeAll(false);
    }, 110);
  }

  private bindToolbarEvents(): void {
    this.getEl('btn-undo').addEventListener('click', () => this.performUndo());
    this.getEl('btn-redo').addEventListener('click', () => this.performRedo());
    this.getEl('btn-quick-menu').addEventListener('click', () => this.openQuickMenu());
    this.getEl('btn-zoom-reset').addEventListener('click', () => {
      this.transform = { scale: 1, tx: 0, ty: 0 };
      this.applyStageTransform();
      this.showToast('Quick Fit: 100%');
    });

    this.getEl('btn-cluster-toggle').addEventListener('click', () => {
      this.clusterExpanded = !this.clusterExpanded;
      this.clusterEl.classList.toggle('collapsed', !this.clusterExpanded);
    });

    this.getEl('tool-brush').addEventListener('click', () => {
      if (this.toolMode === 'brush') {
        this.openSheet('brushes');
      } else {
        this.setToolMode('brush');
      }
    });
    this.getEl('tool-smudge').addEventListener('click', () => {
      this.setToolMode('smudge');
      this.showToast('Smudge mode active');
    });
    this.getEl('tool-eraser').addEventListener('click', () => {
      this.setToolMode('eraser');
    });
    this.getEl('btn-layers').addEventListener('click', () => this.openSheet('layers'));
    this.getEl('btn-gallery').addEventListener('click', () => void this.openGalleryScreen());
    this.getEl('btn-actions').addEventListener('click', () => this.openSheet('actions'));
    this.getEl('btn-adjust').addEventListener('click', () => this.openSheet('adjust'));
    this.getEl('btn-selection').addEventListener('click', () => {
      this.setToolMode('select');
      this.showToast('Drag a box on canvas to Select');
    });
    this.getEl('btn-transform').addEventListener('click', () => {
      if (this.selectionRect) {
        this.openSheet('transform');
      } else {
        this.selectionRect = {
          x: -this.transform.tx / this.transform.scale + 40,
          y: -this.transform.ty / this.transform.scale + 120,
          w: Math.max(120, this.logicalW / this.transform.scale - 80),
          h: Math.max(120, this.logicalH / this.transform.scale - 240)
        };
        this.drawGuidesOverlay();
        this.openSheet('transform');
      }
    });

    // ColorDrop: drag tombol Warna langsung ke kanvas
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
          this.showToast('ColorDrop!');
        }
      }
    });
    navColor.addEventListener('click', () => {
      if (!this.isColorDropping) this.openSheet('colors');
    });

    this.sheetBackdropEl.addEventListener('click', (e) => {
      if (e.target === this.sheetBackdropEl) this.closeSheet();
    });

    let sheetTouchStartY = 0;
    this.sheetPanelEl.addEventListener('pointerdown', (e) => {
      sheetTouchStartY = e.clientY;
    });
    this.sheetPanelEl.addEventListener('pointerup', (e) => {
      if (e.clientY - sheetTouchStartY > 75 && this.sheetPanelEl.scrollTop <= 0) {
        this.closeSheet();
      }
    });

    this.quickMenuBackdropEl.addEventListener('click', (e) => {
      if (e.target === this.quickMenuBackdropEl) this.closeQuickMenu();
    });
  }

  private bindSideSliders(): void {
    const setupVSlider = (
      sliderId: string,
      title: string,
      getNorm: () => number,
      onNormChange: (n: number) => string
    ) => {
      const el = this.getEl(sliderId);
      const handleMove = (clientY: number) => {
        const rect = el.getBoundingClientRect();
        const norm = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / rect.height));
        const label = onNormChange(norm);
        this.updateSideSlidersUI();
        this.dragCardTitleEl.textContent = title;
        this.dragCardValEl.textContent = label;
        this.dragCardPreviewEl.innerHTML =
          title === 'Size'
            ? `<div style="width:${Math.max(4, this.customSize)}px;height:${Math.max(4, this.customSize)}px;border-radius:50%;background:#ffffff"></div>`
            : `<div style="width:110px;height:14px;border-radius:7px;background:rgba(255,255,255,${this.brushOpacity})"></div>`;
        this.dragCardEl.classList.add('show');
      };

      el.addEventListener('pointerdown', (e) => {
        el.setPointerCapture(e.pointerId);
        handleMove(e.clientY);
      });
      el.addEventListener('pointermove', (e) => {
        if (!el.hasPointerCapture(e.pointerId)) return;
        handleMove(e.clientY);
      });
      const end = (e: PointerEvent) => {
        if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
        this.dragCardEl.classList.remove('show');
      };
      el.addEventListener('pointerup', end);
      el.addEventListener('pointercancel', end);
      void getNorm;
    };

    setupVSlider(
      'slider-size',
      'Size',
      () => (this.customSize - 2) / 58,
      (n) => {
        this.customSize = Math.round(2 + n * 58);
        return `${this.customSize}px`;
      }
    );

    setupVSlider(
      'slider-opacity',
      'Opacity',
      () => this.brushOpacity,
      (n) => {
        this.brushOpacity = Math.max(0.05, Math.round(n * 100) / 100);
        return `${Math.round(this.brushOpacity * 100)}%`;
      }
    );
  }

  private updateSideSlidersUI(): void {
    const sizeSlider = this.getEl('slider-size');
    const opSlider = this.getEl('slider-opacity');
    const sizeThumb = this.getEl('thumb-size');
    const opThumb = this.getEl('thumb-opacity');
    const sizeH = sizeSlider.clientHeight || 118;
    const opH = opSlider.clientHeight || 118;
    const thumbH = sizeThumb.clientHeight || 26;
    const sizeNorm = Math.max(0, Math.min(1, (this.customSize - 2) / 58));
    const opNorm = Math.max(0, Math.min(1, this.brushOpacity));
    sizeThumb.style.top = `${Math.round((1 - sizeNorm) * (sizeH - thumbH - 4) + 2)}px`;
    opThumb.style.top = `${Math.round((1 - opNorm) * (opH - thumbH - 4) + 2)}px`;
  }

  private setToolMode(mode: ToolMode): void {
    this.toolMode = mode;
    this.getEl('tool-brush').classList.toggle('active', mode === 'brush');
    this.getEl('tool-smudge').classList.toggle('active', mode === 'smudge');
    this.getEl('tool-eraser').classList.toggle('active', mode === 'eraser');
    this.getEl('btn-selection').classList.toggle('active', mode === 'select');
    if (mode === 'eraser') {
      this.activeBrushId = 'eraser';
    } else if (mode === 'brush' && this.activeBrushId === 'eraser') {
      this.activeBrushId = 'inking';
    }
  }

  private selectBrush(id: BrushId): void {
    this.activeBrushId = id;
    const p = getBrushPreset(id);
    this.customSize = p.size;
    this.customThinning = p.thinning;
    this.customStreamline = p.streamline;
    this.customTaper = p.taperEnd;
    this.setToolMode(id === 'eraser' ? 'eraser' : 'brush');
    this.updateSideSlidersUI();
  }

  private getActivePreset() {
    const base = getBrushPreset(this.activeBrushId);
    const isSmudge = this.toolMode === 'smudge';
    const zoomDiv = this.dynamicBrushScaling ? Math.max(1e-6, this.transform.scale) : 1;
    return {
      ...base,
      size: Math.max(1e-5, this.customSize / zoomDiv),
      thinning: this.customThinning,
      streamline: this.customStreamline,
      taperStart: base.taperStart / zoomDiv,
      taperEnd: this.customTaper / zoomDiv,
      engine: isSmudge ? 'oil' : base.engine,
      wetMix: isSmudge ? 0.92 : base.wetMix,
      flow: isSmudge ? 0.85 : base.flow,
      maxOpacity: isSmudge ? Math.min(0.68, this.brushOpacity * 0.75) : this.brushOpacity * base.maxOpacity,
      isEraser: this.toolMode === 'eraser'
    };
  }

  private getEffectiveOffset(): { dx: number; dy: number } {
    if (this.thumbSettings.offsetMode === 'right') return { dx: -18, dy: -22 };
    if (this.thumbSettings.offsetMode === 'left') return { dx: 18, dy: -22 };
    if (this.thumbSettings.offsetMode === 'custom') {
      return { dx: this.thumbSettings.offsetX, dy: this.thumbSettings.offsetY };
    }
    return { dx: 0, dy: 0 };
  }

  private clientToCanvas(clientX: number, clientY: number, pointerType = 'touch'): { x: number; y: number } {
    const rect = this.viewportEl.getBoundingClientRect();
    const useThumbOffset = pointerType === 'touch';
    const { dx, dy } = useThumbOffset ? this.getEffectiveOffset() : { dx: 0, dy: 0 };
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
      if (this.toolMode === 'fill' && e.isPrimary) {
        if (!this.canEditActiveLayer()) return;
        const pos = this.clientToCanvas(e.clientX, e.clientY);
        if (this.layers.floodFillAt(pos.x, pos.y, this.activeColor)) {
          this.compositeAll();
          this.updateTopBarState();
          this.scheduleAutoSave();
        }
        return;
      }
      if (this.toolMode === 'select' && e.isPrimary) {
        // 2026 Palm Rejection: ignore touch contacts while active stylus is near/down (+300ms grace),
      // and reject oversized capacitive palm blobs (> 900 px^2) during an active stroke.
      if (e.pointerType === 'pen') {
        this.lastPenEventAt = performance.now();
      } else if (e.pointerType === 'touch') {
        if (performance.now() - this.lastPenEventAt < 300) return;
        const contactArea = (e.width || 0) * (e.height || 0);
        if (this.isDrawing && contactArea > 900) return;
      }

      this.viewportEl.setPointerCapture(e.pointerId);
        this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const pos = this.clientToCanvas(e.clientX, e.clientY);
        this.selectionRect = { x: pos.x, y: pos.y, w: 0, h: 0 };
        this.isDrawing = true;
        return;
      }

      // 2026 Palm Rejection: ignore touch contacts while active stylus is near/down (+300ms grace),
      // and reject oversized capacitive palm blobs (> 900 px^2) during an active stroke.
      if (e.pointerType === 'pen') {
        this.lastPenEventAt = performance.now();
      } else if (e.pointerType === 'touch') {
        if (performance.now() - this.lastPenEventAt < 300) return;
        const contactArea = (e.width || 0) * (e.height || 0);
        if (this.isDrawing && contactArea > 900) return;
      }

      this.viewportEl.setPointerCapture(e.pointerId);
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.activePointers.size === 1) {
        if (this.rulerState.kind !== 'none') {
          const wPos = this.clientToCanvas(e.clientX, e.clientY);
          const hit = hitTestRuler(wPos.x, wPos.y, this.rulerState, this.transform.scale);
          if (hit) {
            this.rulerDragMode = hit;
            this.rulerDragStartWorld = wPos;
            this.rulerInitState = {
              x: this.rulerState.x,
              y: this.rulerState.y,
              angle: this.rulerState.angle,
              length: this.rulerState.length,
              radius: this.rulerState.radius
            };
            this.clearTimers();
            return;
          }
        }

        this.maxFingersInGesture = 1;
        this.gestureStartTime = performance.now();
        this.multiTouchMoved = false;
        this.strokeStartPos = { x: e.clientX, y: e.clientY };

        this.clearTimers();
        this.longPressTimer = window.setTimeout(() => {
          if (this.activePointers.size === 1 && !this.multiTouchMoved) {
            this.pickColorAt(e.clientX, e.clientY);
            this.cancelActiveStroke();
          }
        }, 500);

        this.beginStroke(e);
      } else {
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
      if (this.collabSession && (!e.pointerType || e.isPrimary)) {
        const now = performance.now();
        if (now - this.lastCursorSentAt > 55) {
          this.lastCursorSentAt = now;
          const cPos = this.clientToCanvas(e.clientX, e.clientY, e.pointerType);
          this.collabSession.sendEvent({
            type: 'cursor',
            x: cPos.x,
            y: cPos.y,
            color: this.activeColor,
            name: this.collabSession.myName
          });
        }
      }
      if (!this.activePointers.has(e.pointerId)) return;
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.activePointers.size === 1 && this.rulerDragMode) {
        const wPos = this.clientToCanvas(e.clientX, e.clientY);
        if (this.rulerDragMode === 'body') {
          this.rulerState.x = this.rulerInitState.x + (wPos.x - this.rulerDragStartWorld.x);
          this.rulerState.y = this.rulerInitState.y + (wPos.y - this.rulerDragStartWorld.y);
        } else if (this.rulerDragMode === 'rotate') {
          const a0 = Math.atan2(
            this.rulerDragStartWorld.y - this.rulerState.y,
            this.rulerDragStartWorld.x - this.rulerState.x
          );
          const a1 = Math.atan2(wPos.y - this.rulerState.y, wPos.x - this.rulerState.x);
          this.rulerState.angle = this.rulerInitState.angle + (a1 - a0);
        } else if (this.rulerDragMode === 'resize') {
          if (this.rulerState.kind === 'circle' || this.rulerState.kind === 'luopan') {
            this.rulerState.radius = Math.max(
              60 / this.transform.scale,
              Math.hypot(wPos.x - this.rulerState.x, wPos.y - this.rulerState.y)
            );
          } else {
            const d0 = Math.hypot(
              this.rulerDragStartWorld.x - this.rulerState.x,
              this.rulerDragStartWorld.y - this.rulerState.y
            );
            const d1 = Math.hypot(wPos.x - this.rulerState.x, wPos.y - this.rulerState.y);
            this.rulerState.length = Math.max(
              120 / this.transform.scale,
              this.rulerInitState.length * (d1 / Math.max(20, d0))
            );
          }
        }
        this.drawGuidesOverlay();
        this.updateRulerHud();
        return;
      }

      if (this.activePointers.size === 1 && this.isDrawing) {
        if (this.toolMode === 'select' && this.selectionRect) {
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

        if (
          Math.abs(dist - this.lastPinchDist) > 4 ||
          Math.hypot(mid.x - this.lastPinchMid.x, mid.y - this.lastPinchMid.y) > 4
        ) {
          this.multiTouchMoved = true;
        }

        if (this.lastPinchDist > 0) {
          const zoomFactor = dist / this.lastPinchDist;
          const nextScale = Math.max(1e-6, Math.min(100000, this.transform.scale * zoomFactor));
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

      if (this.rulerDragMode) {
        this.rulerDragMode = null;
        return;
      }

      if (this.isDrawing && this.activePointers.size === 0) {
        if (this.toolMode === 'select' && this.selectionRect) {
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
          if (this.maxFingersInGesture === 2) this.performUndo();
          else if (this.maxFingersInGesture === 3) this.performRedo();
        }
        this.lastPinchDist = 0;
        this.maxFingersInGesture = 0;
      }
    };

    this.viewportEl.addEventListener('pointerup', handlePointerEnd);
    this.viewportEl.addEventListener('pointercancel', handlePointerEnd);

    // Dukungan Mouse Wheel Zoom & Trackpad Pan di browser desktop
    this.viewportEl.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        if (e.ctrlKey || !e.shiftKey) {
          const factor = e.deltaY < 0 ? 1.08 : 0.92;
          const nextScale = Math.max(1e-6, Math.min(100000, this.transform.scale * factor));
          const ratio = nextScale / this.transform.scale;
          const rect = this.viewportEl.getBoundingClientRect();
          const cx = e.clientX - rect.left;
          const cy = e.clientY - rect.top;
          this.transform.tx = cx - (cx - this.transform.tx) * ratio;
          this.transform.ty = cy - (cy - this.transform.ty) * ratio;
          this.transform.scale = nextScale;
        } else {
          this.transform.tx -= e.deltaX;
          this.transform.ty -= e.deltaY;
        }
        this.applyStageTransform();
      },
      { passive: false }
    );
  }

  private clearTimers(): void {
    if (this.longPressTimer) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }
    if (this.quickShapeTimer) {
      clearTimeout(this.quickShapeTimer);
      this.quickShapeTimer = null;
    }
  }

  private beginStroke(e: PointerEvent): void {
    if (!this.canEditActiveLayer()) return;
    this.isDrawing = true;
    this.quickShapeSnapped = false;
    this.filter2D.reset();
    this.rawStroke = [];

    if (e.pointerType === 'pen' && !this.notifiedPen) {
      this.notifiedPen = true;
      this.showToast('Stylus / Apple Pencil detected (Pressure + Tilt active)');
    }

    const pos = this.clientToCanvas(e.clientX, e.clientY, e.pointerType);
    const snap = snapPointToRuler(pos.x, pos.y, this.rulerState, this.transform.scale);
    const filtered = snap.snapped ? { x: snap.x, y: snap.y } : this.filter2D.filter(pos.x, pos.y, e.timeStamp, this.transform.scale);
    if (snap.readout) this.setRulerReadout(snap.readout);
    this.rawStroke.push({
      x: filtered.x,
      y: filtered.y,
      timeStamp: e.timeStamp,
      pressure: e.pressure,
      width: e.width,
      height: e.height,
      pointerType: e.pointerType,
      tiltX: e.tiltX,
      tiltY: e.tiltY
    });

    document.body.classList.add('is-drawing');
    this.setZenMusicVolume(0.85);
    this.tactile.onContact(e.pointerType);
    this.updateCrosshair(e.clientX, e.clientY, e.pointerType === 'touch');
    this.renderLivePreview([]);
  }

  private continueStroke(e: PointerEvent): void {
    const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
    const events = coalesced.length > 0 ? coalesced : [e];
    const prevTs = this.rawStroke.length > 0 ? this.rawStroke[this.rawStroke.length - 1].timeStamp : e.timeStamp - 4;
    const totalSpan = Math.max(events.length * 0.5, e.timeStamp - prevTs);

    for (let idx = 0; idx < events.length; idx++) {
      const sub = events[idx];
      // 2026 Coalesced Timestamp Interpolation: prevent dt=0 velocity spikes when Android batches identical timestamps
      const ts =
        sub.timeStamp > prevTs && idx === events.length - 1
          ? sub.timeStamp
          : prevTs + (totalSpan * (idx + 1)) / events.length;
      const pos = this.clientToCanvas(sub.clientX, sub.clientY, sub.pointerType);
      const snap = snapPointToRuler(pos.x, pos.y, this.rulerState, this.transform.scale);
      const filtered = snap.snapped ? { x: snap.x, y: snap.y } : this.filter2D.filter(pos.x, pos.y, ts, this.transform.scale);
      if (snap.readout) this.setRulerReadout(snap.readout);
      this.rawStroke.push({
        x: filtered.x,
        y: filtered.y,
        timeStamp: ts,
        pressure: sub.pressure,
        width: sub.width,
        height: sub.height,
        pointerType: sub.pointerType,
        tiltX: sub.tiltX,
        tiltY: sub.tiltY
      });
    }

    const predictedRaw: RawInputPoint[] = [];
    if (this.rawStroke.length >= 2) {
      const lastReal = this.rawStroke[this.rawStroke.length - 1];
      const prevReal = this.rawStroke[this.rawStroke.length - 2];
      const stepDist = Math.hypot(lastReal.x - prevReal.x, lastReal.y - prevReal.y);
      const dt = Math.max(1.5, lastReal.timeStamp - prevReal.timeStamp);
      const vel = stepDist / dt;
      const preset = this.getActivePreset();
      this.tactile.onMove(
        preset.engine ?? 'ink',
        vel,
        lastReal.pointerType === 'pen' ? lastReal.pressure : Math.max(0.18, Math.min(0.95, 0.85 - vel * 0.24)),
        stepDist * this.transform.scale,
        lastReal.pointerType ?? 'touch'
      );
    }
    if (typeof e.getPredictedEvents === 'function' && this.rawStroke.length >= 2) {
      const lastReal = this.rawStroke[this.rawStroke.length - 1];
      const prevReal = this.rawStroke[this.rawStroke.length - 2];
      const vx = lastReal.x - prevReal.x;
      const vy = lastReal.y - prevReal.y;
      for (const pred of e.getPredictedEvents()) {
        const pos = this.clientToCanvas(pred.clientX, pred.clientY, pred.pointerType);
        const dx = pos.x - lastReal.x;
        const dy = pos.y - lastReal.y;
        const dist = Math.hypot(dx, dy);
        // Anti-overshoot: ignore predicted points that jump > 4px or reverse direction during wiggle
        if (dist <= 4 && dx * vx + dy * vy >= 0) {
          predictedRaw.push({
            x: pos.x,
            y: pos.y,
            timeStamp: pred.timeStamp,
            pressure: pred.pressure,
            width: pred.width,
            height: pred.height,
            pointerType: pred.pointerType,
            tiltX: pred.tiltX,
            tiltY: pred.tiltY
          });
        }
      }
    }

    this.updateCrosshair(e.clientX, e.clientY, e.pointerType === 'touch');
    this.scheduleLivePreview(predictedRaw);

    if (this.quickShapeTimer) clearTimeout(this.quickShapeTimer);
    if (!this.quickShapeSnapped && !getBrushPreset(this.activeBrushId).isFlower) {
      this.quickShapeTimer = window.setTimeout(() => {
        if (!this.isDrawing) return;
        const snapped = detectQuickShape(this.rawStroke);
        if (snapped) {
          this.rawStroke = snapped.points;
          this.quickShapeSnapped = true;
          this.renderLivePreview([]);
          this.showToast(`QuickShape: ${snapped.kind === 'line' ? 'Line' : 'Circle'}`);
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
    this.clearPreviewCanvas();

    if (this.rawStroke.length === 0) {
      this.tactile.onRelease(0, 'touch');
      return;
    }

    const preset = this.getActivePreset();
    // 2026 Ballistic Capillary Release Tail: fast flick lift-off tapers naturally instead of blunt cut
    let exitVel = 0;
    const lastPt = this.rawStroke[this.rawStroke.length - 1];
    if (this.rawStroke.length >= 2) {
      const prevPt = this.rawStroke[this.rawStroke.length - 2];
      const dx = lastPt.x - prevPt.x;
      const dy = lastPt.y - prevPt.y;
      const segDist = Math.hypot(dx, dy);
      const dt = Math.max(1.5, lastPt.timeStamp - prevPt.timeStamp);
      exitVel = segDist / dt;
      if (exitVel > 0.55 && segDist > 0.5 && preset.taperEnd > 0 && !this.quickShapeSnapped) {
        const tailLen = Math.min(9, Math.max(2.5, exitVel * 3.5));
        const ux = dx / segDist;
        const uy = dy / segDist;
        this.rawStroke.push(
          {
            ...lastPt,
            x: lastPt.x + ux * tailLen * 0.55,
            y: lastPt.y + uy * tailLen * 0.55,
            timeStamp: lastPt.timeStamp + 4,
            pressure: Math.max(0.06, lastPt.pressure * 0.45)
          },
          {
            ...lastPt,
            x: lastPt.x + ux * tailLen,
            y: lastPt.y + uy * tailLen,
            timeStamp: lastPt.timeStamp + 8,
            pressure: 0.03
          }
        );
      }
    }
    this.tactile.onRelease(exitVel, lastPt.pointerType ?? 'touch');
    const symStrokes = this.expandSymmetryPoints(this.rawStroke, this.symmetryMode);
    const pad = Math.max(8, preset.size * 2.5);
    const drawColor = this.toolMode === 'smudge' ? this.sampleCanvasColorAt(this.rawStroke[0]) : this.activeColor;

    const vectorItems = symStrokes.map((pts) => {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const p of pts) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      return {
        kind: 'stroke' as const,
        bbox: { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad },
        preset,
        color: drawColor,
        points: [...pts],
        flowerId: preset.isFlower ? this.activeFlowerUrl : undefined
      };
    });

    this.layers.pressureMode = this.thumbSettings.pressureMode;
    this.layers.addVectorItems(vectorItems, this.transform);

    this.recordedStrokes.push({
      brushId: this.activeBrushId,
      size: preset.size,
      color: drawColor,
      flowerUrl: preset.isFlower ? this.activeFlowerUrl : undefined,
      points: [...this.rawStroke],
      symmetry: this.symmetryMode
    });

    this.rawStroke = [];
    if (this.collabSession) {
      this.collabSession.sendEvent({
        type: 'stroke',
        packet: {
          layerIndex: this.layers.activeIndex,
          brushId: this.activeBrushId,
          color: drawColor,
          size: preset.size,
          opacity: this.brushOpacity,
          thinning: preset.thinning,
          streamline: preset.streamline,
          taper: preset.taperEnd,
          isEraser: Boolean(preset.isEraser),
          flowerUrl: preset.isFlower ? this.activeFlowerUrl : undefined,
          rawStroke: symStrokes[0] ?? []
        } satisfies CollabStrokePacket
      });
    }
    this.compositeAll();
    this.updateTopBarState();
    this.updateActiveFrameThumbnail();
    this.scheduleAutoSave();
  }

  private sampleCanvasColorAt(p: RawInputPoint): string {
    const sx = Math.round((p.x * this.transform.scale + this.transform.tx) * this.layers.dpr);
    const sy = Math.round((p.y * this.transform.scale + this.transform.ty) * this.layers.dpr);
    if (sx < 0 || sy < 0 || sx >= this.displayCanvas.width || sy >= this.displayCanvas.height) {
      return this.activeColor;
    }
    const d = this.displayCtx.getImageData(sx, sy, 1, 1).data;
    return `#${[d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  }

  private cancelActiveStroke(): void {
    if (!this.isDrawing) return;
    this.isDrawing = false;
    if (this.rafPreviewId !== null) {
      cancelAnimationFrame(this.rafPreviewId);
      this.rafPreviewId = null;
    }
    this.rawStroke = [];
    this.tactile.onRelease(0, 'touch');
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
    const preset = this.getActivePreset();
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
    // 2026 Tactile Contact Nib Ring + Pulled-String Tether under active stylus/finger tip
    if (this.rawStroke.length > 0) {
      const tip = this.rawStroke[this.rawStroke.length - 1];
      const liveP = tip.pointerType === 'pen' ? Math.max(0.15, tip.pressure) : 0.65;
      const nibR = Math.max(2, preset.size * 0.5 * (0.45 + liveP * 0.55));
      this.previewCtx.save();
      const strOv = this.filter2D.getStringOverlay();
      if (strOv) {
        this.previewCtx.beginPath();
        this.previewCtx.moveTo(strOv.nibX, strOv.nibY);
        this.previewCtx.lineTo(strOv.tipX, strOv.tipY);
        this.previewCtx.lineWidth = Math.max(1 / this.transform.scale, 1.2 / this.transform.scale);
        this.previewCtx.strokeStyle = 'rgba(0, 118, 253, 0.72)';
        this.previewCtx.stroke();
      }
      this.previewCtx.beginPath();
      this.previewCtx.arc(tip.x, tip.y, nibR, 0, Math.PI * 2);
      this.previewCtx.lineWidth = Math.max(1 / this.transform.scale, 1.1 / this.transform.scale);
      this.previewCtx.strokeStyle = preset.isEraser ? 'rgba(239,68,68,0.75)' : 'rgba(255,255,255,0.65)';
      this.previewCtx.stroke();
      this.previewCtx.beginPath();
      this.previewCtx.arc(tip.x, tip.y, nibR + 0.8 / this.transform.scale, 0, Math.PI * 2);
      this.previewCtx.strokeStyle = 'rgba(15,23,42,0.45)';
      this.previewCtx.stroke();
      this.previewCtx.restore();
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
    this.applyColor(hex);
    this.showToast(`Eyedropper: ${hex.toUpperCase()}`);
  }

  private navCrispTimer: number | null = null;

  private compositeAll(fastNav = false): void {
    this.layers.compositeViewport(this.displayCtx, this.transform, this.logicalW, this.logicalH, fastNav);
  }

  private spawnGestureRipple(label: string): void {
    try {
      if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(3);
    } catch {}
    const el = document.createElement('div');
    el.className = 'gesture-ripple';
    el.textContent = label;
    document.body.appendChild(el);
    window.setTimeout(() => el.remove(), 480);
  }

  private performUndo(): void {
    if (this.layers.undo()) {
      this.compositeAll();
      this.updateTopBarState();
      this.updateActiveFrameThumbnail();
      this.scheduleAutoSave();
      this.spawnGestureRipple('↶ Undo');
    }
  }

  private performRedo(): void {
    if (this.layers.redo()) {
      this.compositeAll();
      this.updateTopBarState();
      this.updateActiveFrameThumbnail();
      this.scheduleAutoSave();
      this.spawnGestureRipple('↷ Redo');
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
    this.sheetPanelEl.classList.toggle('colours-sheet', name === 'colors');
    this.sheetBackdropEl.classList.add('open');
    window.history.pushState({ sheet: name }, '', window.location.href);

    if (name === 'brushes') this.renderBrushesSheet();
    else if (name === 'colors') this.renderColorsSheet();
    else if (name === 'layers') this.renderLayersSheet();
    else if (name === 'actions') this.renderActionsSheet();
    else if (name === 'adjust') this.renderAdjustmentsSheet();
    else if (name === 'transform') this.renderTransformSheet();
  }

  private closeSheet(): void {
    this.activeSheet = null;
    this.sheetBackdropEl.classList.remove('open');
  }

  private renderBrushesSheet(): void {
    const setNames = ['Hero Brushes', 'Core & Zen!', ...PROCRAFT_SETS.map((s) => s.name)];
    const query = this.brushSearchQuery.trim().toLowerCase();

    const heroBrushes = [
      ...Object.values(BRUSH_PRESETS).slice(0, 6),
      ...PROCRAFT_SETS.flatMap((s) => s.brushes.slice(0, 2))
    ].filter((b) => Boolean(b && b.id));

    const listBrushes = (query
      ? [
          ...Object.values(BRUSH_PRESETS),
          ...PROCRAFT_SETS.flatMap((s) => s.brushes)
        ].filter((b) => b && b.name.toLowerCase().includes(query))
      : this.activeBrushSetName === 'Hero Brushes'
      ? heroBrushes
      : this.activeBrushSetName === 'Core & Zen!'
      ? Object.values(BRUSH_PRESETS)
      : PROCRAFT_SETS.find((s) => s.name === this.activeBrushSetName)?.brushes ?? []
    ).filter((b) => Boolean(b && b.id));

    const setTabsHtml = setNames
      .map(
        (name) =>
          `<button class="pc-tab ${this.activeBrushSetName === name && !query ? 'active' : ''}" data-bset="${name}" style="white-space:nowrap;flex:0 0 auto">${name}</button>`
      )
      .join('');

    const cards = listBrushes
      .map(
        (b) => `
      <button class="brush-card ${b.id === this.activeBrushId ? 'active' : ''}" data-brush="${b.id}" style="display:flex;flex-direction:column;gap:4px">
        <div style="display:flex;justify-content:space-between;align-items:center;width:100%">
          <span>${b.name}</span>
          <span style="font-size:10px;opacity:0.7">${b.size}px</span>
        </div>
        <canvas class="brush-preview-canvas" data-preview-id="${b.id}" width="196" height="46" style="width:100%;height:42px;display:block"></canvas>
      </button>`
      )
      .join('');
    const flowerRow =
      this.activeBrushId === 'flower'
        ? `<div style="margin:10px 0">
            <div style="font-size:12px;color:var(--pc-row-text);margin-bottom:6px">Flower Set:</div>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              ${ZEN_FLOWERS.map(
                (f) =>
                  `<button class="pc-pill-btn ${f.url === this.activeFlowerUrl ? 'pc-action-btn' : ''}" data-flower="${f.url}">🌸 ${f.name}</button>`
              ).join('')}
            </div>
          </div>`
        : '';
    this.sheetPanelEl.innerHTML = `
      <div class="sheet-grabber"></div>
      <div class="sheet-header">
        <h3 class="sheet-title">Brush Library (${Object.keys(ALL_BRUSH_PRESETS).length} Brushes • ${PROCRAFT_SETS.length + 1} Sets)</h3>
        <button class="pc-round-btn" id="close-sheet">✓</button>
      </div>
      <input type="text" id="brush-search" value="${this.brushSearchQuery}" placeholder="Search brushes (e.g. Pencil, Soft, Ink, Charcoal)..." style="width:100%;padding:8px 12px;border-radius:12px;border:none;background:var(--pc-field);color:var(--pc-title);font-size:13px;margin-bottom:10px" />
      <div class="pc-tabs" style="margin-bottom:10px">${setTabsHtml}</div>
      <div class="grid-brushes" style="max-height:210px;overflow-y:auto">${cards || '<div style="grid-column:span 2;text-align:center;color:var(--pc-row-text);padding:16px">No brushes found</div>'}</div>
      ${flowerRow}
      <div class="pc-card-group" style="margin-top:12px">
        <div class="setting-row" style="flex-direction:column;align-items:stretch;gap:6px">
          <div style="display:flex;justify-content:space-between">
            <span>Drawing Pad (Test Brush)</span>
            <button class="pc-pill-btn" id="pad-clear" style="padding:3px 8px;font-size:11px">Clear Pad</button>
          </div>
          <canvas id="studio-pad" width="420" height="110" style="width:100%;height:96px;border-radius:12px;background:#161616;touch-action:none"></canvas>
        </div>
        <div class="setting-row"><span>Thinning (Taper / Pressure)</span><input type="range" id="st-thin" min="0" max="1" step="0.05" value="${this.customThinning}" /></div>
        <div class="setting-row"><span>Stabilization (Weight / Anti-Shake)</span><input type="range" id="st-stab" min="0" max="1" step="0.05" value="${this.thumbSettings.stabilization}" /></div>
        <div class="setting-row"><span>Streamline (Smoothing)</span><input type="range" id="st-stream" min="0" max="0.9" step="0.05" value="${this.customStreamline}" /></div>
        <div class="setting-row"><span>Taper (Pointed Ends)</span><input type="range" id="st-taper" min="0" max="40" step="2" value="${this.customTaper}" /></div>
      </div>
    `;
    this.getEl('close-sheet').addEventListener('click', () => this.closeSheet());
    document.getElementById('btn-save-collab-title')?.addEventListener('click', () => {
      const nextTitle = (document.getElementById('collab-edit-title') as HTMLInputElement)?.value.trim();
      if (!nextTitle) return;
      this.currentProjectTitle = nextTitle;
      this.collabSession?.sendEvent({ type: 'title-update', title: nextTitle });
      void this.persistNow();
      this.showToast(`Artboard name updated: ${nextTitle}`);
    });

    // Render preview gelombang S-curve ProCraft pada setiap kartu kuas
    const previewColor = document.body.classList.contains('theme-light') ? '#1e293b' : '#f8fafc';
    this.sheetPanelEl.querySelectorAll<HTMLCanvasElement>('.brush-preview-canvas').forEach((cvs) => {
      const b = getBrushPreset(cvs.dataset.previewId!);
      renderProcraftBrushPreview(
        cvs,
        b,
        b.id === this.activeBrushId ? '#ffffff' : previewColor,
        this.activeFlowerUrl
      );
    });

    // Studio Drawing Pad interaktif
    const pad = this.getEl('studio-pad') as HTMLCanvasElement;
    const padCtx = pad.getContext('2d');
    let padStroke: RawInputPoint[] = [];
    let padDrawing = false;
    this.getEl('pad-clear').addEventListener('click', () => {
      padCtx?.clearRect(0, 0, pad.width, pad.height);
    });
    let padBaseImage: ImageData | null = null;
    pad.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      pad.setPointerCapture(e.pointerId);
      padDrawing = true;
      padBaseImage = padCtx ? padCtx.getImageData(0, 0, pad.width, pad.height) : null;
      const r = pad.getBoundingClientRect();
      padStroke = [{
        x: ((e.clientX - r.left) / r.width) * pad.width,
        y: ((e.clientY - r.top) / r.height) * pad.height,
        timeStamp: e.timeStamp,
        pressure: e.pressure,
        width: e.width,
        height: e.height
      }];
    });
    pad.addEventListener('pointermove', (e) => {
      if (!padDrawing || !padCtx) return;
      e.stopPropagation();
      const r = pad.getBoundingClientRect();
      const events = typeof e.getCoalescedEvents === 'function' && e.getCoalescedEvents().length > 0 ? e.getCoalescedEvents() : [e];
      for (const sub of events) {
        padStroke.push({
          x: ((sub.clientX - r.left) / r.width) * pad.width,
          y: ((sub.clientY - r.top) / r.height) * pad.height,
          timeStamp: sub.timeStamp,
          pressure: sub.pressure,
          width: sub.width,
          height: sub.height
        });
      }
      if (padBaseImage) padCtx.putImageData(padBaseImage, 0, 0);
      renderPerfectFreehandStroke(padCtx, padStroke, { ...this.getActivePreset(), isEraser: false }, '#ffffff', this.thumbSettings.pressureMode, false);
    });
    const endPad = (e: PointerEvent) => {
      if (!padDrawing || !padCtx) return;
      e.stopPropagation();
      padDrawing = false;
      if (padBaseImage) padCtx.putImageData(padBaseImage, 0, 0);
      renderPerfectFreehandStroke(padCtx, padStroke, { ...this.getActivePreset(), isEraser: false }, '#ffffff', this.thumbSettings.pressureMode, true);
      padStroke = [];
      padBaseImage = null;
    };
    pad.addEventListener('pointerup', endPad);
    pad.addEventListener('pointercancel', endPad);
    const searchEl = this.getEl('brush-search') as HTMLInputElement;
    searchEl.addEventListener('input', () => {
      this.brushSearchQuery = searchEl.value;
      this.renderBrushesSheet();
      const nextSearch = document.getElementById('brush-search') as HTMLInputElement | null;
      if (nextSearch) {
        nextSearch.focus();
        nextSearch.setSelectionRange(nextSearch.value.length, nextSearch.value.length);
      }
    });
    this.sheetPanelEl.querySelectorAll<HTMLButtonElement>('[data-bset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.brushSearchQuery = '';
        this.activeBrushSetName = btn.dataset.bset!;
        this.renderBrushesSheet();
      });
    });
    (this.getEl('st-thin') as HTMLInputElement).addEventListener('input', (e) => {
      this.customThinning = Number((e.target as HTMLInputElement).value);
    });
    (this.getEl('st-stab') as HTMLInputElement).addEventListener('input', (e) => {
      this.thumbSettings.stabilization = Number((e.target as HTMLInputElement).value);
      this.filter2D.setStabilization(this.thumbSettings.stabilization);
      try {
        localStorage.setItem('sketch_stabilization', String(this.thumbSettings.stabilization));
      } catch {}
    });
    (this.getEl('st-stream') as HTMLInputElement).addEventListener('input', (e) => {
      this.customStreamline = Number((e.target as HTMLInputElement).value);
    });
    (this.getEl('st-taper') as HTMLInputElement).addEventListener('input', (e) => {
      this.customTaper = Number((e.target as HTMLInputElement).value);
    });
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

  private colorTab: 'wheel' | 'oklch' | 'harmony' | 'world' = 'wheel';
  private harmonyMode: HarmonyKind = 'triadic';
  private worldColorGroup = 'All';
  private worldColorQuery = '';
  private prevColor = '#111827';
  private recentColors: string[] = ['#111827', '#e32636', '#120a8f', '#f8b500', '#40826d'];

  private renderColorsSheet(): void {
    const nearest = findNearestWorldColor(this.activeColor);
    const oklch = hexToOklch(this.activeColor);
    const toneRamp = getOklchToneRamp(this.activeColor);

    const recentHtml = this.recentColors
      .map(
        (hex) =>
          `<button class="swatch-btn ${hex.toLowerCase() === this.activeColor.toLowerCase() ? 'active' : ''}" data-hex="${hex}" style="background:${hex}" title="${hex}"></button>`
      )
      .join('');

    const toneHtml = toneRamp
      .map(
        (hex) =>
          `<button class="clr-tone-step" data-hex="${hex}" style="background:${hex}" title="${hex}"></button>`
      )
      .join('');

    let tabBody = '';
    if (this.colorTab === 'wheel') {
      const swatches = this.paletteColors
        .map(
          (hex) =>
            `<button class="swatch-btn ${hex.toLowerCase() === this.activeColor.toLowerCase() ? 'active' : ''}" data-hex="${hex}" style="background:${hex}"></button>`
        )
        .join('');
      tabBody = `
        <div style="display:flex;justify-content:center;margin-bottom:10px">
          <div id="iro-wheel"></div>
        </div>
        <div class="clr-tone-bar" title="Value Ramp OKLCH (Shadow → Highlight)">${toneHtml}</div>
        <div class="swatch-grid" style="margin-top:10px">${swatches}</div>
        <div class="pc-card-group">
          <div class="setting-row" style="flex-direction:column;align-items:stretch;gap:8px">
            <span>Paste Coolors URL / HEX:</span>
            <div style="display:flex;gap:6px">
              <input type="text" id="coolors-input" placeholder="https://coolors.co/... atau #0076fd" style="flex:1;padding:8px;border-radius:10px;border:none;background:var(--pc-field);color:var(--pc-title);font-size:12px" />
              <button class="pc-action-btn" id="btn-parse-colors">Muat</button>
            </div>
          </div>
          <div class="setting-row">
            <span>Extract Palette from Photo</span>
            <input type="file" id="photo-palette-input" accept="image/*" style="max-width:170px;font-size:11px" />
          </div>
          <div class="setting-row">
            <span>Export Palette (.swatches)</span>
            <button class="pc-pill-btn" id="btn-export-swatches">Export</button>
          </div>
        </div>
      `;
    } else if (this.colorTab === 'oklch') {
      const lPct = Math.round(oklch.l * 100);
      const cVal = oklch.c.toFixed(2);
      const hDeg = Math.round(oklch.h);
      const curX = Math.round((oklch.c / 0.34) * 100);
      const curY = Math.round(((0.97 - oklch.l) / 0.9) * 100);
      const hueX = Math.round((oklch.h / 360) * 100);
      const warmHex = oklchToHex(oklch.l, Math.max(0.06, oklch.c), (oklch.h - 18 + 360) % 360);
      const coolHex = oklchToHex(oklch.l, Math.max(0.06, oklch.c), (oklch.h + 18) % 360);
      tabBody = `
        <div class="oklch-plane-wrap" id="oklch-plane-wrap">
          <canvas id="oklch-2d-plane" width="220" height="128"></canvas>
          <div class="oklch-cursor" id="oklch-cursor" style="left:${Math.max(4, Math.min(96, curX))}%;top:${Math.max(4, Math.min(96, curY))}%"></div>
        </div>
        <div class="oklch-hue-wrap" id="oklch-hue-wrap">
          <canvas id="oklch-hue-bar" width="240" height="18"></canvas>
          <div class="oklch-hue-thumb" id="oklch-hue-thumb" style="left:${Math.max(2, Math.min(98, hueX))}%"></div>
        </div>
        <div class="pc-card-group" style="margin-top:8px">
          <div class="setting-row">
            <span>L <b id="ok-l-val">${lPct}%</b> · C <b id="ok-c-val">${cVal}</b> · H <b id="ok-h-val">${hDeg}°</b></span>
            <div style="display:flex;gap:6px">
              <button class="pc-pill-btn" data-hex="${warmHex}" title="Lebih Hangat"><span class="clr-mini-dot" style="background:${warmHex}"></span> Hangat</button>
              <button class="pc-pill-btn" data-hex="${coolHex}" title="Lebih Dingin"><span class="clr-mini-dot" style="background:${coolHex}"></span> Dingin</button>
            </div>
          </div>
        </div>
        <div class="clr-section-label">Value Ramp OKLCH (Shadow → Highlight)</div>
        <div class="clr-tone-bar">${toneHtml}</div>
      `;
    } else if (this.colorTab === 'harmony') {
      const harmonies = getColorHarmonies(this.activeColor, this.harmonyMode);
      const modes: { id: HarmonyKind; label: string }[] = [
        { id: 'complementary', label: 'Komplementer' },
        { id: 'analogous', label: 'Analog' },
        { id: 'triadic', label: 'Triadik' },
        { id: 'split', label: 'Split' },
        { id: 'tetradic', label: 'Tetradik' }
      ];
      tabBody = `
        <div class="pc-tabs" style="margin-bottom:8px">
          ${modes
            .map(
              (m) =>
                `<button class="pc-tab-btn ${this.harmonyMode === m.id ? 'active' : ''}" data-hmode="${m.id}">${m.label}</button>`
            )
            .join('')}
        </div>
        <div style="display:flex;justify-content:center;margin-bottom:8px">
          <canvas id="harmony-wheel-canvas" width="168" height="168"></canvas>
        </div>
        <div class="clr-harmony-grid">
          ${harmonies
            .map(
              (hex) => `
            <button class="clr-harmony-card" data-hex="${hex}">
              <span class="clr-harmony-swatch" style="background:${hex}"></span>
              <span class="clr-harmony-hex">${hex.toUpperCase()}</span>
            </button>`
            )
            .join('')}
        </div>
        <button class="pc-action-btn" id="btn-save-harmony" style="width:100%;padding:10px;margin-top:8px">
          Simpan Harmoni ke Palet Utama
        </button>
      `;
    } else {
      const groups = ['All', 'Classic Pigments', 'Japanese', 'Nusantara', 'Gems & Nature'];
      const q = this.worldColorQuery.trim().toLowerCase();
      const filtered = WORLD_COLORS.filter((w) => {
        const gOk = this.worldColorGroup === 'All' || w.group === this.worldColorGroup;
        const qOk = !q || w.name.toLowerCase().includes(q) || w.group.toLowerCase().includes(q);
        return gOk && qOk;
      });
      tabBody = `
        <input type="text" id="world-color-search" value="${this.worldColorQuery}" placeholder="Cari warna dunia (Ultramarine, Sakura, Batik...)" style="width:100%;padding:8px 10px;border-radius:10px;border:none;background:var(--pc-field);color:var(--pc-title);font-size:12px;margin-bottom:8px" />
        <div class="pc-tabs" style="margin-bottom:10px">
          ${groups
            .map(
              (g) =>
                `<button class="pc-tab-btn ${this.worldColorGroup === g ? 'active' : ''}" data-wgroup="${g}">${g}</button>`
            )
            .join('')}
        </div>
        <div class="clr-world-grid">
          ${filtered
            .map(
              (w) => `
            <button class="clr-world-item ${w.hex.toLowerCase() === this.activeColor.toLowerCase() ? 'active' : ''}" data-hex="${w.hex}">
              <span class="clr-world-dot" style="background:${w.hex}"></span>
              <span class="clr-world-info">
                <span class="clr-world-name">${w.name}</span>
                <span class="clr-world-sub">${w.group} • ${w.hex.toUpperCase()}</span>
              </span>
            </button>`
            )
            .join('')}
        </div>
      `;
    }

    this.sheetPanelEl.innerHTML = `
      <div class="sheet-grabber"></div>
      <div class="sheet-header">
        <div class="clr-live-head">
          <div class="clr-split-pill" title="Left: Previous (click to revert) | Right: Active">
            <button class="clr-split-half" id="clr-prev-box" style="background:${this.prevColor}" data-hex="${this.prevColor}"></button>
            <span class="clr-split-half" id="clr-live-box" style="background:${this.activeColor}"></span>
          </div>
          <div>
            <div class="clr-live-name" id="clr-live-name">${nearest.name} <span style="opacity:0.65;font-weight:500">(${nearest.group})</span></div>
            <div class="clr-live-meta" id="clr-live-meta">${this.activeColor.toUpperCase()} • OKLCH(${Math.round(oklch.l * 100)}% ${oklch.c.toFixed(2)} ${Math.round(oklch.h)}°)</div>
          </div>
        </div>
        <button class="pc-round-btn" id="close-sheet">${pcSvg('check', 15)}</button>
      </div>
      <div class="pc-tabs" style="margin-bottom:10px">
        <button class="pc-tab-btn ${this.colorTab === 'wheel' ? 'active' : ''}" data-ctab="wheel">Wheel</button>
        <button class="pc-tab-btn ${this.colorTab === 'oklch' ? 'active' : ''}" data-ctab="oklch">OKLCH</button>
        <button class="pc-tab-btn ${this.colorTab === 'harmony' ? 'active' : ''}" data-ctab="harmony">Harmoni</button>
        <button class="pc-tab-btn ${this.colorTab === 'world' ? 'active' : ''}" data-ctab="world">Dunia (${WORLD_COLORS.length})</button>
      </div>
      ${tabBody}
      <div class="clr-section-label" style="margin-top:10px">Color History</div>
      <div class="swatch-grid" style="margin-bottom:4px">${recentHtml}</div>
    `;

    this.getEl('close-sheet').addEventListener('click', () => this.closeSheet());
    document.getElementById('btn-save-collab-title')?.addEventListener('click', () => {
      const nextTitle = (document.getElementById('collab-edit-title') as HTMLInputElement)?.value.trim();
      if (!nextTitle) return;
      this.currentProjectTitle = nextTitle;
      this.collabSession?.sendEvent({ type: 'title-update', title: nextTitle });
      void this.persistNow();
      this.showToast(`Artboard name updated: ${nextTitle}`);
    });
    this.sheetPanelEl.querySelectorAll<HTMLButtonElement>('[data-ctab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.colorTab = btn.dataset.ctab as 'wheel' | 'oklch' | 'harmony' | 'world';
        this.renderColorsSheet();
      });
    });

    this.sheetPanelEl.querySelectorAll<HTMLButtonElement>('[data-hex]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.applyColor(btn.dataset.hex!);
        this.renderColorsSheet();
      });
    });

    if (this.colorTab === 'wheel') {
      const wheel = new (iro.ColorPicker as unknown as new (el: string, opts: object) => {
        on: (ev: string, cb: (c: { hexString: string }) => void) => void;
      })('#iro-wheel', { width: 170, color: this.activeColor });
      wheel.on('color:change', (c) => {
        this.applyColor(c.hexString, false);
        this.updateLiveColorHeader();
      });

      this.getEl('btn-parse-colors').addEventListener('click', () => {
        const raw = (this.getEl('coolors-input') as HTMLInputElement).value.trim();
        const parsed = parseColors(raw);
        if (parsed.length > 0) {
          this.paletteColors = parsed.slice(0, 30);
          this.applyColor(this.paletteColors[0]);
          this.renderColorsSheet();
          this.showToast(`${this.paletteColors.length} colors loaded`);
        } else {
          this.showToast('Unrecognized color format');
        }
      });
      this.getEl('btn-export-swatches').addEventListener('click', () => {
        const zipBytes = buildSwatchesZip('Sketch Palette', this.paletteColors);
        const blob = new Blob([zipBytes as unknown as BlobPart], { type: 'application/zip' });
        this.downloadBlob(blob, `${slugifyFilename('Sketch Palette')}.swatches`);
        this.showToast('.swatches exported');
      });
      (this.getEl('photo-palette-input') as HTMLInputElement).addEventListener(
        'change',
        async (e) => {
          const file = (e.target as HTMLInputElement).files?.[0];
          if (!file) return;
          const colors = await extractPaletteFromImageFile(file, 12);
          if (colors.length > 0) {
            this.paletteColors = colors;
            this.applyColor(colors[0]);
            this.renderColorsSheet();
            this.showToast(`${colors.length} colors extracted`);
          }
        }
      );
    } else if (this.colorTab === 'oklch') {
      const planeCanvas = this.getEl('oklch-2d-plane') as HTMLCanvasElement;
      const hueCanvas = this.getEl('oklch-hue-bar') as HTMLCanvasElement;
      const cursorEl = this.getEl('oklch-cursor');
      const hueThumb = this.getEl('oklch-hue-thumb');
      let curOklch = hexToOklch(this.activeColor);

      renderOklch2DPlane(planeCanvas, curOklch.h);
      renderOklchHueStrip(hueCanvas);

      const updateOklchReadout = () => {
        const hex = oklchToHex(curOklch.l, curOklch.c, curOklch.h);
        this.applyColor(hex, false);
        this.updateLiveColorHeader();
        const lv = document.getElementById('ok-l-val');
        const cv = document.getElementById('ok-c-val');
        const hv = document.getElementById('ok-h-val');
        if (lv) lv.textContent = `${Math.round(curOklch.l * 100)}%`;
        if (cv) cv.textContent = curOklch.c.toFixed(2);
        if (hv) hv.textContent = `${Math.round(curOklch.h)}°`;
      };

      const pickPlane = (clientX: number, clientY: number) => {
        const r = planeCanvas.getBoundingClientRect();
        const nx = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
        const ny = Math.max(0, Math.min(1, (clientY - r.top) / r.height));
        curOklch = { ...curOklch, c: nx * 0.34, l: 0.97 - ny * 0.9 };
        cursorEl.style.left = `${Math.max(4, Math.min(96, nx * 100))}%`;
        cursorEl.style.top = `${Math.max(4, Math.min(96, ny * 100))}%`;
        updateOklchReadout();
      };

      const pickHue = (clientX: number) => {
        const r = hueCanvas.getBoundingClientRect();
        const nx = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
        curOklch = { ...curOklch, h: nx * 360 };
        hueThumb.style.left = `${Math.max(2, Math.min(98, nx * 100))}%`;
        renderOklch2DPlane(planeCanvas, curOklch.h);
        updateOklchReadout();
      };

      const bindDrag = (el: HTMLElement, fn: (x: number, y: number) => void) => {
        let down = false;
        el.addEventListener('pointerdown', (e) => {
          down = true;
          el.setPointerCapture(e.pointerId);
          fn(e.clientX, e.clientY);
        });
        el.addEventListener('pointermove', (e) => {
          if (down) fn(e.clientX, e.clientY);
        });
        const up = () => {
          if (down) {
            down = false;
            this.applyColor(this.activeColor, true);
          }
        };
        el.addEventListener('pointerup', up);
        el.addEventListener('pointercancel', up);
      };
      bindDrag(planeCanvas, pickPlane);
      bindDrag(hueCanvas, (x) => pickHue(x));
    } else if (this.colorTab === 'harmony') {
      const hCanvas = this.getEl('harmony-wheel-canvas') as HTMLCanvasElement;
      const updateHarmonyCards = () => {
        const list = getColorHarmonies(this.activeColor, this.harmonyMode);
        const grid = this.sheetPanelEl.querySelector('.clr-harmony-grid');
        if (!grid) return;
        grid.innerHTML = list
          .map(
            (hex) => `
            <button class="clr-harmony-card" data-hex="${hex}">
              <span class="clr-harmony-swatch" style="background:${hex}"></span>
              <span class="clr-harmony-hex">${hex.toUpperCase()}</span>
            </button>`
          )
          .join('');
        grid.querySelectorAll<HTMLButtonElement>('[data-hex]').forEach((btn) => {
          btn.addEventListener('click', () => {
            this.applyColor(btn.dataset.hex!);
            this.renderColorsSheet();
          });
        });
      };

      const pickHarmonyAt = (clientX: number, clientY: number) => {
        const r = hCanvas.getBoundingClientRect();
        const cx = r.left + r.width * 0.5;
        const cy = r.top + r.height * 0.5;
        const dx = clientX - cx;
        const dy = clientY - cy;
        let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
        if (deg < 0) deg += 360;
        const distNorm = Math.min(1, Math.hypot(dx, dy) / (r.width * 0.45));
        const cur = hexToOklch(this.activeColor);
        const nextL = Math.max(0.25, Math.min(0.88, cur.l || 0.68));
        const nextC = Math.max(0.06, Math.min(0.32, 0.08 + distNorm * 0.22));
        const hex = oklchToHex(nextL, nextC, deg);
        this.applyColor(hex, false);
        this.updateLiveColorHeader();
        renderHarmonyWheelCanvas(hCanvas, this.activeColor, this.harmonyMode);
        updateHarmonyCards();
      };

      let hDown = false;
      hCanvas.addEventListener('pointerdown', (e) => {
        hDown = true;
        hCanvas.setPointerCapture(e.pointerId);
        pickHarmonyAt(e.clientX, e.clientY);
      });
      hCanvas.addEventListener('pointermove', (e) => {
        if (hDown) pickHarmonyAt(e.clientX, e.clientY);
      });
      const hUp = () => {
        if (hDown) {
          hDown = false;
          this.applyColor(this.activeColor, true);
        }
      };
      hCanvas.addEventListener('pointerup', hUp);
      hCanvas.addEventListener('pointercancel', hUp);

      renderHarmonyWheelCanvas(hCanvas, this.activeColor, this.harmonyMode);
      this.sheetPanelEl.querySelectorAll<HTMLButtonElement>('[data-hmode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.harmonyMode = btn.dataset.hmode as HarmonyKind;
          this.renderColorsSheet();
        });
      });
      this.getEl('btn-save-harmony').addEventListener('click', () => {
        const harm = getColorHarmonies(this.activeColor, this.harmonyMode);
        this.paletteColors = Array.from(new Set([...harm, ...this.paletteColors])).slice(0, 24);
        this.showToast('Harmony added to palette');
      });
    } else {
      const searchEl = this.getEl('world-color-search') as HTMLInputElement;
      searchEl.addEventListener('input', () => {
        this.worldColorQuery = searchEl.value;
        this.renderColorsSheet();
        const next = document.getElementById('world-color-search') as HTMLInputElement | null;
        if (next) {
          next.focus();
          next.setSelectionRange(next.value.length, next.value.length);
        }
      });
      this.sheetPanelEl.querySelectorAll<HTMLButtonElement>('[data-wgroup]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.worldColorGroup = btn.dataset.wgroup!;
          this.renderColorsSheet();
        });
      });
    }
  }

  private updateLiveColorHeader(): void {
    const nearest = findNearestWorldColor(this.activeColor);
    const oklch = hexToOklch(this.activeColor);
    const box = document.getElementById('clr-live-box');
    const name = document.getElementById('clr-live-name');
    const meta = document.getElementById('clr-live-meta');
    if (box) box.style.background = this.activeColor;
    if (name) {
      name.innerHTML = `${nearest.name} <span style="opacity:0.65;font-weight:500">(${nearest.group})</span>`;
    }
    if (meta) {
      meta.textContent = `${this.activeColor.toUpperCase()} • OKLCH(${Math.round(oklch.l * 100)}% ${oklch.c.toFixed(2)} ${Math.round(oklch.h)}°)`;
    }
  }

  private applyColor(hex: string, recordRecent = true): void {
    if (recordRecent && hex.toLowerCase() !== this.activeColor.toLowerCase()) {
      this.prevColor = this.activeColor;
    }
    this.activeColor = hex;
    this.getEl('color-dot').style.background = hex;
    if (recordRecent) {
      const norm = hex.toLowerCase();
      this.recentColors = [hex, ...this.recentColors.filter((c) => c.toLowerCase() !== norm)].slice(0, 8);
    }
    if (this.toolMode === 'eraser') this.setToolMode('brush');
  }

  private renderLayersSheet(): void {
    const allBlends: { id: BlendMode; label: string }[] = [
      { id: 'source-over', label: 'Normal' },
      { id: 'multiply', label: 'Multiply' },
      { id: 'screen', label: 'Screen' },
      { id: 'overlay', label: 'Overlay' },
      { id: 'darken', label: 'Darken' },
      { id: 'lighten', label: 'Lighten' },
      { id: 'color-dodge', label: 'Color Dodge' },
      { id: 'color-burn', label: 'Color Burn' },
      { id: 'hard-light', label: 'Hard Light' },
      { id: 'soft-light', label: 'Soft Light' },
      { id: 'difference', label: 'Difference' },
      { id: 'exclusion', label: 'Exclusion' },
      { id: 'hue', label: 'Hue' },
      { id: 'saturation', label: 'Saturation' },
      { id: 'color', label: 'Color' },
      { id: 'luminosity', label: 'Luminosity' }
    ];
    const rows = this.layers.layers
      .map(
        (l, idx) => {
          const isForeign = Boolean(this.collabSession && l.ownerId && l.ownerId !== this.collabSession.myId);
          const ownerBadge = this.collabSession
            ? l.ownerId === this.collabSession.myId
              ? '<span style="font-size:10px;color:var(--pc-accent);margin-left:6px">• You</span>'
              : l.ownerName
                ? `<span style="font-size:10px;color:var(--pc-secondary-text);margin-left:6px">• 🔒 ${l.ownerName}</span>`
                : ''
            : '';
          return `
      <div class="layer-row ${idx === this.layers.activeIndex ? 'active' : ''}" data-layer-idx="${idx}" style="${l.clippingMask ? 'margin-left:14px;' : ''}${isForeign ? 'opacity:0.72;' : ''}">
        <button class="pc-pill-btn" data-vis="${idx}" title="Visibility">${pcSvg(l.visible ? 'eye' : 'eye-off', 15)}</button>
        <button class="pc-pill-btn" data-alock="${idx}" title="Alpha Lock" style="${l.alphaLock ? 'background:var(--pc-accent);color:#fff' : ''}">${pcSvg('lock', 15)}</button>
        ${idx > 0 ? `<button class="pc-pill-btn" data-clip="${idx}" title="Clipping Mask" style="${l.clippingMask ? 'background:var(--pc-accent);color:#fff' : ''}">${pcSvg('scissors', 15)}</button>` : ''}
        <button class="pc-pill-btn" data-ref="${idx}" title="Reference Layer (for Bucket Fill)" style="${l.isReference ? 'background:var(--pc-accent);color:#fff' : ''}">${pcSvg('pin', 15)}</button>
        <span class="layer-name">${l.clippingMask ? '↳ ' : ''}${l.name}${ownerBadge}</span>
        <select data-blend="${idx}" style="background:var(--pc-field);color:var(--pc-title);border:none;border-radius:8px;padding:5px;font-size:12px">
          ${allBlends
            .map((m) => `<option value="${m.id}" ${l.blendMode === m.id ? 'selected' : ''}>${m.label}</option>`)
            .join('')}
        </select>
      </div>`;
        }
      )
      .join('');

    const activeLayer = this.layers.getActiveLayer();
    this.sheetPanelEl.innerHTML = `
      <div class="sheet-grabber"></div>
      <div class="sheet-header">
        <h3 class="sheet-title">Layers (${this.layers.layers.length} / ∞)</h3>
        <div style="display:flex;gap:6px">
          <button class="pc-round-btn" id="btn-dup-layer" title="Duplicate">${pcSvg('copy', 15)}</button>
          <button class="pc-round-btn" id="btn-merge-layer" title="Merge Down">${pcSvg('merge', 15)}</button>
          <button class="pc-round-btn" id="btn-add-layer" title="Add Layer">${pcSvg('plus', 15)}</button>
          <button class="pc-round-btn" id="btn-del-layer" style="color:var(--pc-danger)" title="Delete">${pcSvg('trash', 15)}</button>
          <button class="pc-round-btn" id="close-sheet" title="Done">${pcSvg('check', 15)}</button>
        </div>
      </div>
      <div class="pc-card-group">
        <div class="setting-row">
          <span>${activeLayer.name} Opacity (${Math.round(activeLayer.opacity * 100)}%)</span>
          <input type="range" id="rng-layer-op" min="0" max="1" step="0.05" value="${activeLayer.opacity}" />
        </div>
      </div>
      <div class="layer-list">${rows}</div>
      <div class="pc-card-group" style="margin-top:10px">
        <div class="setting-row" style="gap:8px;flex-wrap:wrap">
          <span>Background Color</span>
          <div style="display:flex;align-items:center;gap:6px">
            ${['#1c1f26', '#24211e', '#334155', '#f5efe6', '#ffffff']
              .map(
                (hex) =>
                  `<button class="pc-pill-btn" data-bg-swatch="${hex}" title="${hex}" style="width:22px;height:22px;padding:0;border-radius:999px;background:${hex};border:${this.layers.backgroundColor.toLowerCase() === hex ? '2px solid var(--pc-accent)' : '1px solid rgba(255,255,255,0.22)'}"></button>`
              )
              .join('')}
            <input type="color" id="layer-bg-color" value="${this.layers.backgroundColor}" title="Custom Canvas Color" style="width:28px;height:24px;border:none;background:none;padding:0;cursor:pointer" />
          </div>
        </div>
        <div class="setting-row" style="gap:6px;flex-wrap:wrap">
          <span>Paper Texture</span>
          <div style="display:flex;gap:4px">
            ${(
              [
                ['none', 'Smooth'],
                ['sketch', 'Sketch'],
                ['coldpress', 'Cold-Press'],
                ['kraft', 'Kraft']
              ] as Array<[PaperGrainKind, string]>
            )
              .map(
                ([k, lbl]) =>
                  `<button class="pc-pill-btn" data-paper-grain="${k}" style="font-size:11px;padding:4px 8px;${this.layers.paperGrain === k ? 'background:var(--pc-accent);color:#fff' : ''}">${lbl}</button>`
              )
              .join('')}
          </div>
        </div>
      </div>
    `;
    this.getEl('close-sheet').addEventListener('click', () => this.closeSheet());
    document.getElementById('btn-save-collab-title')?.addEventListener('click', () => {
      const nextTitle = (document.getElementById('collab-edit-title') as HTMLInputElement)?.value.trim();
      if (!nextTitle) return;
      this.currentProjectTitle = nextTitle;
      this.collabSession?.sendEvent({ type: 'title-update', title: nextTitle });
      void this.persistNow();
      this.showToast(`Artboard name updated: ${nextTitle}`);
    });
    (this.getEl('rng-layer-op') as HTMLInputElement).addEventListener('input', (e) => {
      if (!this.canEditActiveLayer()) return;
      this.layers.setOpacity(this.layers.activeIndex, Number((e.target as HTMLInputElement).value));
      this.compositeAll();
    });
    this.sheetPanelEl.querySelectorAll<HTMLButtonElement>('[data-bg-swatch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const hex = btn.dataset.bgSwatch!;
        this.layers.backgroundColor = hex;
        try { localStorage.setItem('sketch_default_bg', hex); } catch {}
        this.compositeAll();
        this.scheduleAutoSave();
        this.renderLayersSheet();
      });
    });
    document.getElementById('layer-bg-color')?.addEventListener('input', (e) => {
      const hex = (e.target as HTMLInputElement).value;
      this.layers.backgroundColor = hex;
      try { localStorage.setItem('sketch_default_bg', hex); } catch {}
      this.compositeAll();
      this.scheduleAutoSave();
    });
    this.sheetPanelEl.querySelectorAll<HTMLButtonElement>('[data-paper-grain]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const g = btn.dataset.paperGrain as PaperGrainKind;
        this.layers.paperGrain = g;
        try { localStorage.setItem('sketch_paper_grain', g); } catch {}
        this.compositeAll();
        this.renderLayersSheet();
      });
    });
    this.getEl('btn-dup-layer').addEventListener('click', () => {
      if (!this.canEditActiveLayer()) return;
      this.layers.duplicateActiveLayer();
      this.compositeAll();
      this.updateTopBarState();
      this.renderLayersSheet();
      this.showToast('Layer duplicated');
    });
    this.getEl('btn-merge-layer').addEventListener('click', () => {
      if (!this.canEditActiveLayer()) return;
      if (this.layers.mergeDownActiveLayer()) {
        this.compositeAll();
        this.updateTopBarState();
        this.renderLayersSheet();
        this.showToast('Merged down');
      } else {
        this.showToast('No layer below');
      }
    });
    this.getEl('btn-add-layer').addEventListener('click', () => {
      if (this.collabSession && this.collabSession.role === 'guest') {
        if (this.collabSession.myLayersUsed >= this.collabSession.myLayerQuota) {
          this.openRequestMoreLayersModal();
          return;
        }
        this.collabSession.myLayersUsed += 1;
        const layerName = `${this.collabSession.myName} L${this.collabSession.myLayersUsed}`;
        this.layers.addLayer(layerName);
        const addedLayer = this.layers.layers[this.layers.activeIndex];
        if (addedLayer) {
          addedLayer.ownerId = this.collabSession.myId;
          addedLayer.ownerName = this.collabSession.myName;
        }
        this.collabSession.sendEvent({
          type: 'layer-add',
          name: layerName,
          ownerId: this.collabSession.myId,
          ownerName: this.collabSession.myName
        });
      } else {
        this.layers.addLayer();
        if (this.collabSession) {
          const addedLayer = this.layers.layers[this.layers.activeIndex];
          if (addedLayer) {
            addedLayer.ownerId = this.collabSession.myId;
            addedLayer.ownerName = this.collabSession.myName;
          }
          const addedName = addedLayer?.name || 'Layer';
          this.collabSession.sendEvent({
            type: 'layer-add',
            name: addedName,
            ownerId: this.collabSession.myId,
            ownerName: this.collabSession.myName
          });
        }
      }
      this.updateTopBarState();
      this.renderLayersSheet();
    });
    this.getEl('btn-del-layer').addEventListener('click', () => {
      if (!this.canEditActiveLayer()) return;
      if (!this.layers.deleteActiveLayer()) this.showToast('Minimal 1 layer');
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
    this.sheetPanelEl.querySelectorAll<HTMLButtonElement>('[data-alock]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.layers.toggleAlphaLock(Number(btn.dataset.alock));
        this.renderLayersSheet();
        this.showToast('Alpha Lock toggled');
      });
    });
    this.sheetPanelEl.querySelectorAll<HTMLButtonElement>('[data-clip]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const on = this.layers.toggleClippingMask(Number(btn.dataset.clip));
        this.compositeAll();
        this.renderLayersSheet();
        this.showToast(on ? 'Clipping Mask ON' : 'Clipping Mask OFF');
      });
    });
    this.sheetPanelEl.querySelectorAll<HTMLButtonElement>('[data-ref]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const on = this.layers.toggleReferenceLayer(Number(btn.dataset.ref));
        this.renderLayersSheet();
        this.showToast(on ? 'Reference Layer ON' : 'Reference Layer OFF');
      });
    });
    this.sheetPanelEl.querySelectorAll<HTMLSelectElement>('[data-blend]').forEach((sel) => {
      sel.addEventListener('change', () => {
        this.layers.setBlendMode(Number(sel.dataset.blend), sel.value as BlendMode);
        this.compositeAll();
      });
    });
  }

  private renderActionsSheet(): void {
    const tabs: { id: ActionsTab; label: string }[] = [
      { id: 'add', label: 'Add' },
      { id: 'canvas', label: 'Canvas' },
      { id: 'share', label: 'Share' },
      { id: 'prefs', label: 'Prefs' },
      { id: 'help', label: 'Help' }
    ];

    let bodyHtml = '';
    if (this.actionsTab === 'add') {
      bodyHtml = `
        <div class="pc-card-group">
          <div class="setting-row"><span>Insert a Photo to Active Layer</span><input type="file" id="act-insert-photo" accept="image/*" style="max-width:170px;font-size:11px" /></div>
          <div class="setting-row"><span>Add Text</span><button class="pc-action-btn" id="act-add-text">Add Text</button></div>
          <div class="setting-row"><span>Bucket Fill Mode</span><button class="pc-action-btn" id="act-fill">Enable</button></div>
          <div class="setting-row"><span>Clear Active Layer</span><button class="pc-pill-btn" id="act-clear" style="color:var(--pc-danger)">Clear</button></div>
        </div>
      `;
    } else if (this.actionsTab === 'canvas') {
      bodyHtml = `
        <div class="pc-card-group">
          <div class="setting-row">
            <span>Drawing Guide</span>
            <select id="sel-guide" style="background:var(--pc-field);color:var(--pc-title);border:none;border-radius:8px;padding:6px">
              <option value="none" ${this.guideMode === 'none' ? 'selected' : ''}>Off</option>
              <option value="grid2d" ${this.guideMode === 'grid2d' ? 'selected' : ''}>2D Grid</option>
              <option value="isometric" ${this.guideMode === 'isometric' ? 'selected' : ''}>Isometric</option>
            </select>
          </div>
          <div class="setting-row">
            <span>Symmetry Assist</span>
            <select id="sel-symmetry" style="background:var(--pc-field);color:var(--pc-title);border:none;border-radius:8px;padding:6px">
              <option value="none" ${this.symmetryMode === 'none' ? 'selected' : ''}>Off</option>
              <option value="vertical" ${this.symmetryMode === 'vertical' ? 'selected' : ''}>Vertical</option>
              <option value="horizontal" ${this.symmetryMode === 'horizontal' ? 'selected' : ''}>Horizontal</option>
              <option value="quad" ${this.symmetryMode === 'quad' ? 'selected' : ''}>Quadrant (4x)</option>
              <option value="radial6" ${this.symmetryMode === 'radial6' ? 'selected' : ''}>Mandala (6x)</option>
              <option value="radial8" ${this.symmetryMode === 'radial8' ? 'selected' : ''}>Mandala (8x)</option>
              <option value="radial12" ${this.symmetryMode === 'radial12' ? 'selected' : ''}>Kaleidoscope (12x)</option>
            </select>
          </div>
          <div class="setting-row">
            <span>Rulers &amp; Compass</span>
            <select id="sel-ruler" style="background:var(--pc-field);color:var(--pc-title);border:none;border-radius:8px;padding:6px">
              <option value="none" ${this.rulerState.kind === 'none' ? 'selected' : ''}>Off</option>
              ${RULER_LIST.map((r) => `<option value="${r.kind}" ${this.rulerState.kind === r.kind ? 'selected' : ''}>${r.label}</option>`).join('')}
            </select>
          </div>
          <div class="setting-row"><span>Magnetic Ruler Snap</span><input type="checkbox" id="chk-ruler-snap" ${this.rulerState.snapEnabled ? 'checked' : ''} /></div>
          <div class="setting-row"><span>Animation Onion Skin</span><input type="checkbox" id="chk-onion" ${this.layers.onionSkin ? 'checked' : ''} /></div>
          <div class="setting-row"><span>Reference Picture Window</span><input type="file" id="act-ref-photo" accept="image/*" style="max-width:170px;font-size:11px" /></div>
          <div class="setting-row">
            <span>Flip Active Layer</span>
            <div style="display:flex;gap:6px">
              <button class="pc-pill-btn" id="btn-flip-h">Flip H</button>
              <button class="pc-pill-btn" id="btn-flip-v">Flip V</button>
            </div>
          </div>
          <div class="setting-row"><span>Time-Lapse Replay (${this.recordedStrokes.length} strokes)</span><button class="pc-action-btn" id="btn-timelapse" style="display:inline-flex;align-items:center;gap:5px">${pcSvg('play', 14)} Play</button></div>
          <div class="setting-row"><span>Canvas Info</span><span style="color:var(--pc-title)">${this.layers.layers.length} layers • ${this.layers.getTotalTileCount()} tiles (512px)</span></div>
          <div class="setting-row"><span>Background Color</span><input type="color" id="bg-color-pick" value="${this.layers.backgroundColor}" style="width:44px;height:28px;border:none;background:none" /></div>
        </div>
      `;
    } else if (this.actionsTab === 'share') {
      bodyHtml = `
        <div class="pc-card-group">
          <div class="setting-row"><span>PNG (High-Res ${this.layers.dpr}x)</span><button class="pc-action-btn" id="btn-dl-png">Export PNG</button></div>
          <div class="setting-row"><span>PSD (Multi-Layer Photoshop)</span><button class="pc-action-btn" id="btn-dl-psd">Export PSD</button></div>
          <div class="setting-row"><span>SVG</span><button class="pc-action-btn" id="btn-dl-svg">Export SVG</button></div>
          <div class="setting-row"><span>Android Share Sheet</span><button class="pc-pill-btn" id="btn-share-png">Share</button></div>
        </div>
      `;
    } else if (this.actionsTab === 'prefs') {
      bodyHtml = `
        <div class="pc-card-group">
          <div class="setting-row"><span>Light interface</span><input type="checkbox" id="chk-light" ${document.body.classList.contains('theme-light') ? 'checked' : ''} /></div>
          <div class="setting-row"><span>Right-handed interface</span><input type="checkbox" id="chk-right" ${document.body.classList.contains('right-handed') ? 'checked' : ''} /></div>
          <div class="setting-row"><span>Auto-hide interface</span><input type="checkbox" id="chk-autohide" ${this.thumbSettings.autoHideUi ? 'checked' : ''} /></div>
          <div class="setting-row">
            <span>Brush scaling (Zoom)</span>
            <select id="sel-brush-scale" style="background:var(--pc-field);color:var(--pc-title);border:none;border-radius:8px;padding:6px">
              <option value="screen" ${this.dynamicBrushScaling ? 'selected' : ''}>Screen (Ikut Zoom)</option>
              <option value="canvas" ${!this.dynamicBrushScaling ? 'selected' : ''}>Canvas (Tetap)</option>
            </select>
          </div>
          <div class="setting-row">
            <span>Thumb Offset</span>
            <select id="sel-offset" style="background:var(--pc-field);color:var(--pc-title);border:none;border-radius:8px;padding:6px">
              <option value="off" ${this.thumbSettings.offsetMode === 'off' ? 'selected' : ''}>Off</option>
              <option value="right" ${this.thumbSettings.offsetMode === 'right' ? 'selected' : ''}>Right Hand (-18,-22)</option>
              <option value="left" ${this.thumbSettings.offsetMode === 'left' ? 'selected' : ''}>Left Hand (+18,-22)</option>
            </select>
          </div>
          <div class="setting-row">
            <span>Pressure Mode</span>
            <select id="sel-pressure" style="background:var(--pc-field);color:var(--pc-title);border:none;border-radius:8px;padding:6px">
              <option value="auto" ${this.thumbSettings.pressureMode === 'auto' ? 'selected' : ''}>Auto (Area+Vel)</option>
              <option value="velocity" ${this.thumbSettings.pressureMode === 'velocity' ? 'selected' : ''}>Velocity Only</option>
              <option value="area" ${this.thumbSettings.pressureMode === 'area' ? 'selected' : ''}>Touch Area</option>
            </select>
          </div>
          <div class="setting-row"><span>Stabilizer (One-Euro)</span><input type="range" id="rng-stab" min="0" max="1" step="0.05" value="${this.thumbSettings.stabilization}" /></div>
          <div class="setting-row"><span>Zen Ambient Synth</span><input type="checkbox" id="chk-zen-music" ${this.zenMusicEnabled ? 'checked' : ''} /></div>
          <div class="setting-row"><span>Brush Friction Audio &amp; Haptics</span><input type="checkbox" id="chk-tactile-feedback" ${this.tactile.isEnabled() ? 'checked' : ''} /></div>
        </div>
      `;
    } else {
      bodyHtml = `
        <div class="pc-card-group">
          <div class="setting-row"><span>2-Finger Tap</span><span>Undo</span></div>
          <div class="setting-row"><span>3-Finger Tap</span><span>Redo</span></div>
          <div class="setting-row"><span>2-Finger Pinch / Drag</span><span>Unlimited Zoom (0.0001%–100kx) & Infinite Pan</span></div>
          <div class="setting-row"><span>Hold End of Stroke</span><span>QuickShape (Line / Circle)</span></div>
          <div class="setting-row"><span>Drag Colour Well</span><span>ColorDrop Fill</span></div>
          <div class="setting-row"><span>Long Press Canvas</span><span>Eyedropper</span></div>
        </div>
      `;
    }

    this.sheetPanelEl.innerHTML = `
      <div class="sheet-grabber"></div>
      <div class="sheet-header">
        <h3 class="sheet-title">Actions</h3>
        <button class="pc-round-btn" id="close-sheet">✓</button>
      </div>
      <div class="pc-tabs">
        ${tabs.map((t) => `<button class="pc-tab ${this.actionsTab === t.id ? 'active' : ''}" data-atab="${t.id}">${t.label}</button>`).join('')}
      </div>
      ${bodyHtml}
    `;

    this.getEl('close-sheet').addEventListener('click', () => this.closeSheet());
    document.getElementById('btn-save-collab-title')?.addEventListener('click', () => {
      const nextTitle = (document.getElementById('collab-edit-title') as HTMLInputElement)?.value.trim();
      if (!nextTitle) return;
      this.currentProjectTitle = nextTitle;
      this.collabSession?.sendEvent({ type: 'title-update', title: nextTitle });
      void this.persistNow();
      this.showToast(`Artboard name updated: ${nextTitle}`);
    });
    this.sheetPanelEl.querySelectorAll<HTMLButtonElement>('[data-atab]').forEach((b) => {
      b.addEventListener('click', () => {
        this.actionsTab = b.dataset.atab as ActionsTab;
        this.renderActionsSheet();
      });
    });

    if (this.actionsTab === 'add') {
      (this.getEl('act-insert-photo') as HTMLInputElement).addEventListener('change', async (e) => {
        const file = (e.target as HTMLInputElement).files?.[0];
        if (!file) return;
        const img = await blobToImage(file);
        const cx = -this.transform.tx / this.transform.scale;
        const cy = -this.transform.ty / this.transform.scale;
        const w = Math.min(this.logicalW, img.naturalWidth);
        const h = (img.naturalHeight / img.naturalWidth) * w;
        this.layers.drawToActiveLayer({ minX: cx, minY: cy, maxX: cx + w, maxY: cy + h }, (ctx) => {
          ctx.drawImage(img, cx, cy, w, h);
        });
        this.compositeAll();
        this.updateTopBarState();
        this.scheduleAutoSave();
        this.closeSheet();
        this.showToast('Photo added to layer');
      });
      this.getEl('act-add-text').addEventListener('click', () => {
        const text = window.prompt('Enter text for canvas:');
        if (!text) return;
        const cx = (-this.transform.tx + this.logicalW * 0.5) / this.transform.scale;
        const cy = (-this.transform.ty + this.logicalH * 0.5) / this.transform.scale;
        const fontSize = Math.max(24, this.customSize * 2);
        this.layers.addVectorItems([{
          kind: 'text',
          bbox: { minX: cx - 300, minY: cy - fontSize, maxX: cx + 300, maxY: cy + fontSize },
          color: this.activeColor,
          text,
          fontSize,
          x: cx,
          y: cy
        }]);
        this.compositeAll();
        this.updateTopBarState();
        this.scheduleAutoSave();
        this.closeSheet();
        this.showToast('Teks ditambahkan');
      });
      this.getEl('act-fill').addEventListener('click', () => {
        this.setToolMode('fill');
        this.closeSheet();
        this.showToast('Tap canvas for Bucket Fill');
      });
      this.getEl('act-clear').addEventListener('click', () => {
        this.triggerClearWash();
        this.layers.clearActiveLayer();
        this.compositeAll();
        this.updateTopBarState();
        this.scheduleAutoSave();
        this.closeSheet();
      });
    } else if (this.actionsTab === 'canvas') {
      (this.getEl('sel-guide') as HTMLSelectElement).addEventListener('change', (e) => {
        this.guideMode = (e.target as HTMLSelectElement).value as GuideMode;
        this.drawGuidesOverlay();
      });
      (this.getEl('sel-symmetry') as HTMLSelectElement).addEventListener('change', (e) => {
        this.symmetryMode = (e.target as HTMLSelectElement).value as SymmetryMode;
        this.drawGuidesOverlay();
      });
      (this.getEl('sel-ruler') as HTMLSelectElement).addEventListener('change', (e) => {
        this.setRulerKind((e.target as HTMLSelectElement).value as RulerKind);
      });
      (this.getEl('chk-ruler-snap') as HTMLInputElement).addEventListener('change', (e) => {
        this.rulerState.snapEnabled = (e.target as HTMLInputElement).checked;
        this.updateRulerHud();
      });
      (this.getEl('chk-onion') as HTMLInputElement).addEventListener('change', (e) => {
        this.layers.onionSkin = (e.target as HTMLInputElement).checked;
        this.compositeAll();
      });
      (this.getEl('act-ref-photo') as HTMLInputElement).addEventListener('change', (e) => {
        const file = (e.target as HTMLInputElement).files?.[0];
        if (!file) return;
        this.refImgEl.src = URL.createObjectURL(file);
        this.refWindowEl.classList.add('open');
        this.closeSheet();
        this.showToast('Reference window dibuka');
      });
      this.getEl('btn-flip-h').addEventListener('click', () => {
        this.layers.flipActiveLayer(true);
        this.compositeAll();
        this.scheduleAutoSave();
        this.showToast('Flipped Horizontal');
      });
      this.getEl('btn-flip-v').addEventListener('click', () => {
        this.layers.flipActiveLayer(false);
        this.compositeAll();
        this.scheduleAutoSave();
        this.showToast('Flipped Vertical');
      });
      this.getEl('btn-timelapse').addEventListener('click', () => {
        this.closeSheet();
        void this.playTimelapse();
      });
      (this.getEl('bg-color-pick') as HTMLInputElement).addEventListener('input', (e) => {
        this.layers.backgroundColor = (e.target as HTMLInputElement).value;
        this.compositeAll();
        this.scheduleAutoSave();
      });
    } else if (this.actionsTab === 'share') {
      this.getEl('btn-dl-png').addEventListener('click', async () => {
        this.downloadBlob(await this.layers.exportPngBlob(true), `${slugifyFilename(this.currentProjectTitle)}.png`);
        this.showToast('PNG exported');
      });
      this.getEl('btn-dl-psd').addEventListener('click', async () => {
        this.showToast('Generating PSD...');
        this.downloadBlob(await this.layers.exportPsdBlob(), `${slugifyFilename(this.currentProjectTitle)}.psd`);
        this.showToast('PSD exported');
      });
      this.getEl('btn-dl-svg').addEventListener('click', async () => {
        this.downloadBlob(await this.layers.exportSvgBlob(), `${slugifyFilename(this.currentProjectTitle)}.svg`);
        this.showToast('SVG exported');
      });
      this.getEl('btn-share-png').addEventListener('click', async () => {
        const blob = await this.layers.exportPngBlob(true);
        const file = new File([blob], `${slugifyFilename(this.currentProjectTitle)}.png`, { type: 'image/png' });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: this.currentProjectTitle });
        } else {
          this.showToast('Web Share is not supported in this browser');
        }
      });
    } else if (this.actionsTab === 'prefs') {
      (this.getEl('chk-light') as HTMLInputElement).addEventListener('change', (e) => {
        document.body.classList.toggle('theme-light', (e.target as HTMLInputElement).checked);
      });
      (this.getEl('chk-right') as HTMLInputElement).addEventListener('change', (e) => {
        document.body.classList.toggle('right-handed', (e.target as HTMLInputElement).checked);
      });
      (this.getEl('chk-autohide') as HTMLInputElement).addEventListener('change', (e) => {
        this.thumbSettings.autoHideUi = (e.target as HTMLInputElement).checked;
        document.body.classList.toggle('auto-hide-ui', this.thumbSettings.autoHideUi);
      });
      (this.getEl('sel-brush-scale') as HTMLSelectElement).addEventListener('change', (e) => {
        this.dynamicBrushScaling = (e.target as HTMLSelectElement).value === 'screen';
        this.showToast(this.dynamicBrushScaling ? 'Brush scales with zoom (Screen)' : 'Brush fixed to canvas (Canvas)');
      });
      (this.getEl('sel-offset') as HTMLSelectElement).addEventListener('change', (e) => {
        this.thumbSettings.offsetMode = (e.target as HTMLSelectElement).value as ThumbOffsetMode;
      });
      (this.getEl('sel-pressure') as HTMLSelectElement).addEventListener('change', (e) => {
        this.thumbSettings.pressureMode = (e.target as HTMLSelectElement).value as ThumbSettings['pressureMode'];
        this.layers.pressureMode = this.thumbSettings.pressureMode;
      });
      (this.getEl('rng-stab') as HTMLInputElement).addEventListener('input', (e) => {
        this.thumbSettings.stabilization = Number((e.target as HTMLInputElement).value);
        this.filter2D.setStabilization(this.thumbSettings.stabilization);
        try {
          localStorage.setItem('sketch_stabilization', String(this.thumbSettings.stabilization));
        } catch {}
      });
      (this.getEl('chk-zen-music') as HTMLInputElement).addEventListener('change', (e) => {
        this.zenMusicEnabled = (e.target as HTMLInputElement).checked;
        this.zenSynth.toggle(this.zenMusicEnabled);
      });
      (this.getEl('chk-tactile-feedback') as HTMLInputElement).addEventListener('change', (e) => {
        const on = (e.target as HTMLInputElement).checked;
        this.tactile.setEnabled(on);
        this.showToast(on ? 'Brush Audio & Haptics On' : 'Brush Audio & Haptics Off');
      });
    }
  }

  private renderAdjustmentsSheet(): void {
    const params: AdjustmentParams = { hue: 0, brightness: 0, contrast: 0, saturation: 0, blur: 0, invert: false };
    this.sheetPanelEl.innerHTML = `
      <div class="sheet-grabber"></div>
      <div class="sheet-header">
        <h3 class="sheet-title">Adjustments (HSB & Filter)</h3>
        <button class="pc-round-btn" id="close-sheet">✕</button>
      </div>
      <div class="pc-card-group">
        <div class="setting-row"><span>Hue</span><input type="range" id="adj-h" min="-180" max="180" value="0" /></div>
        <div class="setting-row"><span>Brightness</span><input type="range" id="adj-b" min="-80" max="80" value="0" /></div>
        <div class="setting-row"><span>Contrast</span><input type="range" id="adj-c" min="-80" max="80" value="0" /></div>
        <div class="setting-row"><span>Saturation</span><input type="range" id="adj-s" min="-100" max="100" value="0" /></div>
        <div class="setting-row"><span>Blur</span><input type="range" id="adj-blur" min="0" max="12" value="0" /></div>
        <div class="setting-row"><span>Invert</span><input type="checkbox" id="adj-inv" /></div>
      </div>
      <button class="pc-action-btn" id="btn-apply-adj" style="width:100%;padding:12px">Apply Adjustment</button>
    `;
    this.getEl('close-sheet').addEventListener('click', () => this.closeSheet());
    document.getElementById('btn-save-collab-title')?.addEventListener('click', () => {
      const nextTitle = (document.getElementById('collab-edit-title') as HTMLInputElement)?.value.trim();
      if (!nextTitle) return;
      this.currentProjectTitle = nextTitle;
      this.collabSession?.sendEvent({ type: 'title-update', title: nextTitle });
      void this.persistNow();
      this.showToast(`Artboard name updated: ${nextTitle}`);
    });
    this.getEl('btn-apply-adj').addEventListener('click', () => {
      params.hue = Number((this.getEl('adj-h') as HTMLInputElement).value);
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
      this.showToast('Adjustment applied');
    });
  }

  private renderTransformSheet(): void {
    this.sheetPanelEl.innerHTML = `
      <div class="sheet-grabber"></div>
      <div class="sheet-header">
        <h3 class="sheet-title">Transform</h3>
        <button class="pc-round-btn" id="close-sheet">✕</button>
      </div>
      <div class="pc-card-group">
        <div class="setting-row"><span>Move X</span><input type="range" id="tr-dx" min="-200" max="200" value="0" /></div>
        <div class="setting-row"><span>Move Y</span><input type="range" id="tr-dy" min="-200" max="200" value="0" /></div>
        <div class="setting-row"><span>Uniform Scale</span><input type="range" id="tr-sc" min="25" max="250" value="100" /></div>
        <div class="setting-row"><span>Rotate</span><input type="range" id="tr-rot" min="-180" max="180" value="0" /></div>
        <div class="setting-row" style="justify-content:space-around">
          <button class="pc-pill-btn" id="tr-rot45">↻ 45°</button>
          <button class="pc-pill-btn" id="tr-reset">Reset</button>
        </div>
      </div>
      <div style="display:flex;gap:8px">
        <button class="pc-pill-btn" id="btn-cancel-tr" style="flex:1;padding:12px">Cancel</button>
        <button class="pc-action-btn" id="btn-apply-tr" style="flex:1;padding:12px">Apply</button>
      </div>
    `;
    const cleanup = () => {
      this.setToolMode('brush');
      this.selectionRect = null;
      this.drawGuidesOverlay();
      this.closeSheet();
    };
    this.getEl('tr-rot45').addEventListener('click', () => {
      const rotEl = this.getEl('tr-rot') as HTMLInputElement;
      rotEl.value = String(((Number(rotEl.value) + 45 + 180) % 360) - 180);
    });
    this.getEl('tr-reset').addEventListener('click', () => {
      (this.getEl('tr-dx') as HTMLInputElement).value = '0';
      (this.getEl('tr-dy') as HTMLInputElement).value = '0';
      (this.getEl('tr-sc') as HTMLInputElement).value = '100';
      (this.getEl('tr-rot') as HTMLInputElement).value = '0';
    });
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
        this.showToast('Transform applied');
      }
      cleanup();
    });
  }

  private async openGalleryScreen(saveFirst = true): Promise<void> {
    document.body.classList.add('in-gallery');
    this.chatOpen = false;
    this.renderCollabChatBox();
    if (saveFirst) {
      await this.persistNow();
    }
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    const list = await listSketchesFromDB();
    const filteredList = list.filter((item) => {
      const isShared = Boolean(item.collabMeta?.isShared);
      if (this.galleryFilter === 'mine') return !isShared;
      if (this.galleryFilter === 'shared') return isShared;
      return true;
    });

    const cardsHtml = await Promise.all(
      filteredList.map(async (item) => {
        const thumbUrl = item.thumbnailBlob ? URL.createObjectURL(item.thumbnailBlob) : '';
        const modeTag =
          item.canvasMode === 'sketch3d'
            ? `${pcSvg('cube', 12)} Sketch 3D`
            : item.canvasMode === 'animation'
              ? `${pcSvg('film', 12)} ${item.layers.length}f • ${item.fps || 8}fps`
              : item.canvasMode === 'fixed' && item.canvasWidth && item.canvasHeight
                ? `${pcSvg('canvas', 12)} ${item.canvasWidth}×${item.canvasHeight}`
                : `${pcSvg('infinity', 12)} ${item.layers.length} layers`;
        const collabTag = item.collabMeta?.isShared
          ? `<span class="gal-collab-badge">${pcSvg('users', 10)} ${item.collabMeta.role === 'host' ? 'Host' : 'Bersama'}${item.collabMeta.hasPassword ? ` ${pcSvg('lock', 10)}` : ''}</span>`
          : '';
        return `
          <div class="gallery-card" data-open-id="${item.id}">
            <div class="gallery-thumb">
              ${thumbUrl ? `<img src="${thumbUrl}" alt="${item.title}" />` : '<span style="color:#999;font-size:12px">Empty</span>'}
              ${collabTag}
            </div>
            <div class="gallery-name">${item.title}</div>
            <div class="gallery-meta">${modeTag}</div>
          </div>
        `;
      })
    );

    const quota = await getStorageQuotaInfo();
    const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
    const statusLabel = `${isOnline ? 'Online' : 'Offline'}${quota ? ` • ${quota.usedMB} MB (${quota.percent}%)` : ''}`;
    const statusColor = quota && quota.percent >= 80 ? '#f59e0b' : 'var(--pc-gallery-name)';

    this.galleryScreenEl.innerHTML = `
      <div class="gallery-header">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <div class="gallery-wordmark">Sketch</div>
          <span style="font-size:11px;font-weight:600;color:${statusColor};opacity:0.85;padding:3px 9px;border-radius:999px;border:1px solid var(--pc-capsule-edge)">${statusLabel}</span>
        </div>
        <div style="display:flex;gap:8px;align-items:center">
          <button class="pc-pill-btn" id="gal-join-collab" title="Join Shared Artboard" aria-label="Join Shared Artboard" style="height:36px;padding:0 12px;font-size:12px">${pcSvg('users', 14)} Join</button>
          <button class="pc-round-btn" id="gal-new" title="New Canvas" aria-label="New Canvas">${pcSvg('plus', 16)}</button>
          <button class="pc-round-btn" id="gal-close" title="Back" aria-label="Back to Canvas">${pcSvg('close', 16)}</button>
        </div>
      </div>
      <div class="gal-filter-bar">
        <button class="gal-filter-btn ${this.galleryFilter === 'all' ? 'active' : ''}" data-gfilter="all">All (${list.length})</button>
        <button class="gal-filter-btn ${this.galleryFilter === 'mine' ? 'active' : ''}" data-gfilter="mine">My Artboards</button>
        <button class="gal-filter-btn ${this.galleryFilter === 'shared' ? 'active' : ''}" data-gfilter="shared">${pcSvg('users', 12)} Shared Artboards</button>
      </div>
      ${this.galleryFilter === 'shared' || this.galleryFilter === 'all' ? `<div class="open-rooms-section" id="open-rooms-section" style="${this.galleryFilter === 'all' ? 'display:none' : ''}"><div style="font-size:12px;color:var(--pc-gallery-name)">Looking for active shared artboards...</div></div>` : ''}
      <div class="gallery-grid">${cardsHtml.length > 0 ? cardsHtml.join('') : '<div id="gal-empty-state" style="grid-column:span 2;text-align:center;color:var(--pc-gallery-name);padding:40px 16px;cursor:pointer">Belum ada karya di filter ini. Tekan <b>+</b> untuk membuat, atau <b>Join</b> untuk masuk artboard bersama.</div>'}</div>
      <div class="xfer-modal-backdrop" id="xfer-modal"></div>
    `;
    this.galleryScreenEl.classList.add('open');

    if (this.galleryFilter === 'shared' || this.galleryFilter === 'all') {
      this.subscribeOpenRoomsSection();
    } else if (this.lobbyUnsubscribe) {
      this.lobbyUnsubscribe();
      this.lobbyUnsubscribe = null;
    }

    this.galleryScreenEl.querySelectorAll<HTMLButtonElement>('[data-gfilter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.galleryFilter = btn.dataset.gfilter as 'all' | 'mine' | 'shared';
        void this.openGalleryScreen(false);
      });
    });
    this.getEl('gal-join-collab').addEventListener('click', () => {
      this.openJoinCollabModal();
    });

    this.getEl('gal-close').addEventListener('click', () => {
      document.body.classList.remove('in-gallery');
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#canvas=${encodeURIComponent(this.currentProjectId)}`);
      this.galleryScreenEl.classList.remove('open');
    });
    this.getEl('gal-new').addEventListener('click', () => {
      this.openNewCanvasModal(list.length + 1);
    });

    const emptyEl = document.getElementById('gal-empty-state');
    if (emptyEl) {
      let emptyTimer: number | null = null;
      emptyEl.addEventListener('pointerdown', () => {
        emptyTimer = window.setTimeout(() => {
          this.openReceiveTransferModal();
        }, 450);
      });
      const cancelEmpty = () => {
        if (emptyTimer !== null) {
          clearTimeout(emptyTimer);
          emptyTimer = null;
        }
      };
      emptyEl.addEventListener('pointerup', cancelEmpty);
      emptyEl.addEventListener('pointercancel', cancelEmpty);
      emptyEl.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        this.openReceiveTransferModal();
      });
    }

    this.galleryScreenEl.querySelectorAll<HTMLElement>('[data-open-id]').forEach((card) => {
      const id = card.dataset.openId!;
      const itemMeta = list.find((it) => it.id === id);
      let holdTimer: number | null = null;
      let holdTriggered = false;
      let startX = 0;
      let startY = 0;

      const cancelHold = () => {
        if (holdTimer !== null) {
          clearTimeout(holdTimer);
          holdTimer = null;
        }
      };

      card.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        holdTriggered = false;
        startX = e.clientX;
        startY = e.clientY;
        cancelHold();
        holdTimer = window.setTimeout(() => {
          holdTriggered = true;
          this.openArtboardActionMenu(
            id,
            itemMeta?.title || 'Artwork',
            itemMeta?.layers.length || 1
          );
        }, 450);
      });

      card.addEventListener('pointermove', (e) => {
        if (holdTimer !== null && Math.hypot(e.clientX - startX, e.clientY - startY) > 10) {
          cancelHold();
        }
      });

      card.addEventListener('pointerup', cancelHold);
      card.addEventListener('pointercancel', cancelHold);
      card.addEventListener('pointerleave', cancelHold);

      card.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        cancelHold();
        holdTriggered = true;
        this.openArtboardActionMenu(
          id,
          itemMeta?.title || 'Artwork',
          itemMeta?.layers.length || 1
        );
      });

      card.addEventListener('click', async (e) => {
        if (holdTriggered) {
          e.preventDefault();
          holdTriggered = false;
          return;
        }
        this.currentProjectId = id;
        this.stopAnimationPlayback();
        this.layers = new LayerManager(this.logicalW, this.logicalH);
        this.transform = { scale: 1, tx: 0, ty: 0 };
        await this.restoreFromIndexedDB(id);
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#canvas=${encodeURIComponent(id)}`);
        this.applyStageTransform();
        this.updateTopBarState();
        this.renderAnimTimelineBar();
        document.body.classList.remove('in-gallery');
        this.galleryScreenEl.classList.remove('open');
      });
    });
  }

  private animationFps = 8;
  private animPlayMode: AnimPlayMode = 'loop';
  private animTimer: number | null = null;

  private fitArtboardTransform(w: number, h: number): CanvasTransform {
    const padX = 76;
    const padY = 120;
    const availW = Math.max(120, this.logicalW - padX * 2);
    const availH = Math.max(120, this.logicalH - padY * 2);
    const scale = Math.max(0.08, Math.min(2, Math.min(availW / w, availH / h)));
    return {
      scale,
      tx: (this.logicalW - w * scale) * 0.5,
      ty: (this.logicalH - h * scale) * 0.5
    };
  }

  private openNewCanvasModal(nextIdx: number): void {
    const modal = document.getElementById('xfer-modal');
    if (!modal) return;

    const presets = [
      { id: 'screen', label: `Layar (${this.logicalW}×${this.logicalH})`, w: this.logicalW, h: this.logicalH },
      { id: 'sq', label: 'Square 1:1 (2048×2048)', w: 2048, h: 2048 },
      { id: 'ig', label: 'Portrait 4:5 (1080×1350)', w: 1080, h: 1350 },
      { id: 'a4p', label: 'A4 Portrait (2480×3508)', w: 2480, h: 3508 },
      { id: 'uhd', label: '4K Landscape (3840×2160)', w: 3840, h: 2160 },
      { id: 'comic', label: 'Comic (1600×2400)', w: 1600, h: 2400 }
    ];

    let selectedMode: CanvasMode = 'infinity';

    const close = () => {
      modal.classList.remove('open');
      modal.innerHTML = '';
    };

    modal.innerHTML = `
      <div class="xfer-card">
        <div class="xfer-header">
          <div>
            <div class="xfer-title">Kanvas Baru</div>
            <div class="xfer-sub">Choose a canvas mode for this artwork</div>
          </div>
          <button class="pc-round-btn" id="nc-close">${pcSvg('close', 15)}</button>
        </div>

        <div class="nc-mode-grid">
          <button class="nc-mode-btn active" data-nc-mode="infinity">
            <span class="nc-mode-icon">${pcSvg('infinity', 22)}</span>
            <span class="nc-mode-name">Infinity</span>
            <span class="nc-mode-desc">Infinite</span>
          </button>
          <button class="nc-mode-btn" data-nc-mode="fixed">
            <span class="nc-mode-icon">${pcSvg('canvas', 22)}</span>
            <span class="nc-mode-name">Canvas Size</span>
            <span class="nc-mode-desc">Preset / Custom</span>
          </button>
          <button class="nc-mode-btn" data-nc-mode="animation">
            <span class="nc-mode-icon">${pcSvg('film', 22)}</span>
            <span class="nc-mode-name">Animation</span>
            <span class="nc-mode-desc">Frame & Play</span>
          </button>
          <button class="nc-mode-btn" data-nc-mode="sketch3d">
            <span class="nc-mode-icon">${pcSvg('cube', 22)}</span>
            <span class="nc-mode-name">Sketch 3D</span>
            <span class="nc-mode-desc">3D Space</span>
          </button>
        </div>

        <div id="nc-size-section" style="display:none;flex-direction:column;gap:8px">
          <label class="nc-label">Preset Canvas Size</label>
          <select id="nc-preset" class="nc-select">
            ${presets.map((p) => `<option value="${p.id}">${p.label}</option>`).join('')}
            <option value="custom">Custom Size</option>
          </select>
          <div class="nc-dim-row">
            <div>
              <label class="nc-label">Width (px)</label>
              <input type="number" id="nc-w" min="128" max="8192" value="${this.logicalW}" class="nc-input" />
            </div>
            <div>
              <label class="nc-label">Height (px)</label>
              <input type="number" id="nc-h" min="128" max="8192" value="${this.logicalH}" class="nc-input" />
            </div>
          </div>
        </div>

        <div id="nc-anim-section" style="display:none;flex-direction:column;gap:6px">
          <label class="nc-label">Animation Speed (FPS)</label>
          <select id="nc-fps" class="nc-select">
            <option value="4">4 FPS (Lambat / Sketsa)</option>
            <option value="8" selected>8 FPS (Standar Animasi)</option>
            <option value="12">12 FPS (Halus)</option>
            <option value="24">24 FPS (Sinematik)</option>
          </select>
        </div>

        <div>
          <label class="nc-label">Artboard Name</label>
          <input type="text" id="nc-title" value="Artwork ${nextIdx}" placeholder="Artboard name..." class="nc-input" />
        </div>

        <div class="nc-collab-box">
          <label class="nc-collab-toggle">
            <span style="display:flex;align-items:center;gap:6px;font-weight:600;font-size:13px">${pcSvg('users', 15)} Artboard Bersama (Real-Time)</span>
            <input type="checkbox" id="nc-collab-chk" />
          </label>
          <div id="nc-collab-opts" style="display:none;flex-direction:column;gap:8px;margin-top:8px">
            <div>
              <label class="nc-label">Your Name (Host)</label>
              <input type="text" id="nc-collab-owner" value="${getDeviceLabel()}" placeholder="Enter your name..." class="nc-input" />
            </div>
            <div>
              <label class="nc-label">Password Lock (optional, leave blank if open)</label>
              <input type="password" id="nc-collab-pw" placeholder="Enter room password..." class="nc-input" />
            </div>
            <div class="nc-dim-row">
              <div>
                <label class="nc-label">Max Layers / Person</label>
                <input type="number" id="nc-collab-lmax" min="1" max="20" value="2" class="nc-input" />
              </div>
              <div>
                <label class="nc-label">Maks Kolaborator (Anti-Lag)</label>
                <input type="number" id="nc-collab-pmax" min="2" max="${MAX_SAFE_COLLABORATORS}" value="${MAX_SAFE_COLLABORATORS}" class="nc-input" />
              </div>
            </div>
          </div>
        </div>

        <button class="pc-pill-btn xfer-primary-btn" id="nc-create" style="width:100%;justify-content:center;height:44px">
          ${pcSvg('plus', 16)} Create Canvas
        </button>
      </div>
    `;
    modal.classList.add('open');

    const sizeSec = document.getElementById('nc-size-section')!;
    const animSec = document.getElementById('nc-anim-section')!;
    const presetEl = document.getElementById('nc-preset') as HTMLSelectElement;
    const wEl = document.getElementById('nc-w') as HTMLInputElement;
    const hEl = document.getElementById('nc-h') as HTMLInputElement;
    const fpsEl = document.getElementById('nc-fps') as HTMLSelectElement;
    const collabChk = document.getElementById('nc-collab-chk') as HTMLInputElement;
    const collabOpts = document.getElementById('nc-collab-opts')!;
    const titleEl = document.getElementById('nc-title') as HTMLInputElement;
    const collabOwnerEl = document.getElementById('nc-collab-owner') as HTMLInputElement;
    const collabPwEl = document.getElementById('nc-collab-pw') as HTMLInputElement;
    const collabLMaxEl = document.getElementById('nc-collab-lmax') as HTMLInputElement;
    const collabPMaxEl = document.getElementById('nc-collab-pmax') as HTMLInputElement;
    collabChk.addEventListener('change', () => {
      collabOpts.style.display = collabChk.checked ? 'flex' : 'none';
    });

    modal.querySelectorAll<HTMLButtonElement>('[data-nc-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedMode = btn.dataset.ncMode as CanvasMode;
        modal.querySelectorAll('[data-nc-mode]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        sizeSec.style.display = selectedMode === 'fixed' || selectedMode === 'animation' ? 'flex' : 'none';
        animSec.style.display = selectedMode === 'animation' ? 'flex' : 'none';
      });
    });

    presetEl.addEventListener('change', () => {
      const found = presets.find((p) => p.id === presetEl.value);
      if (found) {
        wEl.value = String(found.w);
        hEl.value = String(found.h);
      }
    });
    const markCustom = () => {
      presetEl.value = 'custom';
    };
    wEl.addEventListener('input', markCustom);
    hEl.addEventListener('input', markCustom);

    document.getElementById('nc-close')?.addEventListener('click', close);
    document.getElementById('nc-create')?.addEventListener('click', async () => {
      this.stopAnimationPlayback();
      this.stopCollabSession();
      const isCollab = collabChk.checked;
      if (isCollab) {
        const ownerName = collabOwnerEl.value.trim();
        if (!ownerName) {
          this.showToast('Please enter your name first');
          return;
        }
        setDeviceLabel(ownerName);
      }
      const roomCode = isCollab ? generateRoomCode() : '';
      const rawPw = collabPwEl.value.trim();
      const passwordHash = isCollab && rawPw ? await hashRoomPassword(rawPw) : '';
      const maxLayersPerGuest = Math.max(1, Math.min(20, Number(collabLMaxEl.value) || 2));
      const maxCollaborators = Math.max(2, Math.min(MAX_SAFE_COLLABORATORS, Number(collabPMaxEl.value) || MAX_SAFE_COLLABORATORS));

      this.collabMeta = isCollab
        ? {
            isShared: true,
            role: 'host',
            roomCode,
            hasPassword: Boolean(passwordHash),
            passwordHash,
            maxLayersPerGuest,
            maxCollaborators
          }
        : null;

      this.currentProjectId = `artwork-${Date.now()}`;
      const customTitle = titleEl?.value.trim();
      this.currentProjectTitle =
        customTitle ||
        (selectedMode === 'sketch3d'
          ? `Sketch 3D ${nextIdx}`
          : selectedMode === 'animation'
            ? `Animasi ${nextIdx}`
            : `Artwork ${nextIdx}`);
      this.layers = new LayerManager(this.logicalW, this.logicalH);
      this.layers.canvasMode = selectedMode;
      this.recordedStrokes = [];

      if (selectedMode === 'sketch3d') {
        this.layers.canvasWidth = 0;
        this.layers.canvasHeight = 0;
        this.transform = { scale: 1, tx: 0, ty: 0 };
        window.history.replaceState(
          null,
          '',
          `${window.location.pathname}?canvas=${encodeURIComponent(this.currentProjectId)}`
        );
        close();
        document.body.classList.remove('in-gallery');
        this.galleryScreenEl.classList.remove('open');
        void this.persistNow();
        this.openSketch3DWorkspace(true);
        if (this.collabMeta) this.startHostCollab(this.collabMeta);
        return;
      }

      if (selectedMode === 'infinity') {
        this.layers.canvasWidth = 0;
        this.layers.canvasHeight = 0;
        this.transform = { scale: 1, tx: 0, ty: 0 };
      } else {
        const w = Math.max(128, Math.min(8192, Number(wEl.value) || this.logicalW));
        const h = Math.max(128, Math.min(8192, Number(hEl.value) || this.logicalH));
        this.layers.canvasWidth = w;
        this.layers.canvasHeight = h;
        this.transform = this.fitArtboardTransform(w, h);
        if (selectedMode === 'animation') {
          this.animationFps = Math.max(2, Math.min(30, Number(fpsEl.value) || 8));
          this.layers.layers[0].name = 'Frame 1';
          this.layers.addLayer('Frame 2');
          this.layers.activeIndex = 0;
          this.layers.onionSkin = true;
        }
      }

      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${window.location.search}#canvas=${encodeURIComponent(this.currentProjectId)}`
      );
      close();
      document.body.classList.remove('in-gallery');
      this.applyStageTransform();
      this.updateTopBarState();
      this.renderAnimTimelineBar();
      this.galleryScreenEl.classList.remove('open');
      this.scheduleAutoSave();
      if (this.collabMeta) this.startHostCollab(this.collabMeta);
      this.showToast(`Created ${this.currentProjectTitle}`);
    });
  }

  private stopAnimationPlayback(): void {
    if (this.animTimer !== null) {
      clearInterval(this.animTimer);
      this.animTimer = null;
    }
    this.layers.isPlayingAnimation = false;
  }

  private toggleAnimationPlayback(): void {
    if (this.layers.canvasMode !== 'animation') return;
    if (this.layers.isPlayingAnimation) {
      this.stopAnimationPlayback();
      this.compositeAll();
      this.renderAnimTimelineBar();
      return;
    }
    const baseSeq = this.layers.getAnimationFrameSequence();
    if (baseSeq.length === 0) return;
    const seq =
      this.animPlayMode === 'ping-pong' && baseSeq.length > 2
        ? [...baseSeq, ...baseSeq.slice(1, -1).reverse()]
        : baseSeq;

    this.layers.isPlayingAnimation = true;
    let step = Math.max(0, seq.indexOf(this.layers.activeIndex));
    const intervalMs = Math.max(40, Math.round(1000 / this.animationFps));
    this.animTimer = window.setInterval(() => {
      step++;
      if (step >= seq.length) {
        if (this.animPlayMode === 'one-shot') {
          this.stopAnimationPlayback();
          this.compositeAll();
          this.renderAnimTimelineBar();
          return;
        }
        step = 0;
      }
      this.layers.activeIndex = seq[step];
      this.compositeAll();
      const idxEl = document.getElementById('anim-frame-counter');
      if (idxEl) {
        idxEl.textContent = `${this.layers.activeIndex + 1}/${this.layers.layers.length}`;
      }
      document.querySelectorAll<HTMLElement>('[data-anim-f]').forEach((el) => {
        el.classList.toggle('active', Number(el.dataset.animF) === this.layers.activeIndex);
      });
    }, intervalMs);
    this.renderAnimTimelineBar();
  }

  private updateActiveFrameThumbnail(): void {
    if (this.layers.canvasMode !== 'animation') return;
    const canvas = document.querySelector<HTMLCanvasElement>(
      `[data-anim-thumb="${this.layers.activeIndex}"]`
    );
    if (canvas) {
      this.layers.renderLayerThumbnailToCanvas(this.layers.activeIndex, canvas);
    }
  }

  private openAnimFrameOptions(idx: number): void {
    const layer = this.layers.layers[idx];
    if (!layer) return;
    this.stopAnimationPlayback();
    this.activeSheet = 'actions';
    this.sheetPanelEl.classList.remove('colours-sheet');
    this.sheetBackdropEl.classList.add('open');
    const hold = layer.frameHold ?? 1;
    const role: AnimFrameRole = layer.animRole ?? 'frame';
    this.sheetPanelEl.innerHTML = `
      <div class="sheet-grabber"></div>
      <div class="sheet-header">
        <h3 class="sheet-title">Frame ${idx + 1} Options</h3>
        <button class="pc-round-btn" id="close-sheet">${pcSvg('check', 15)}</button>
      </div>
      <div class="pc-card-group">
        <div class="setting-row">
          <span>Frame Hold (${hold}x)</span>
          <input type="range" id="af-hold" min="1" max="8" step="1" value="${hold}" />
        </div>
        <div class="setting-row">
          <span>Layer Role</span>
          <div style="display:flex;gap:4px">
            <button class="pc-pill-btn" data-af-role="frame" style="${role === 'frame' ? 'background:var(--pc-accent);color:#fff' : ''}">Frame</button>
            <button class="pc-pill-btn" data-af-role="background" style="${role === 'background' ? 'background:var(--pc-accent);color:#fff' : ''}">BG</button>
            <button class="pc-pill-btn" data-af-role="foreground" style="${role === 'foreground' ? 'background:var(--pc-accent);color:#fff' : ''}">FG</button>
          </div>
        </div>
      </div>
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:10px">
        <button class="pc-pill-btn" id="af-left" style="justify-content:center">${pcSvg('arrow-left', 15)}</button>
        <button class="pc-pill-btn" id="af-right" style="justify-content:center">${pcSvg('arrow-right', 15)}</button>
        <button class="pc-pill-btn" id="af-dup" style="justify-content:center">${pcSvg('copy', 15)}</button>
        <button class="pc-pill-btn" id="af-del" style="justify-content:center;color:var(--pc-danger)">${pcSvg('trash', 15)}</button>
      </div>
    `;
    this.getEl('close-sheet').addEventListener('click', () => this.closeSheet());
    document.getElementById('btn-save-collab-title')?.addEventListener('click', () => {
      const nextTitle = (document.getElementById('collab-edit-title') as HTMLInputElement)?.value.trim();
      if (!nextTitle) return;
      this.currentProjectTitle = nextTitle;
      this.collabSession?.sendEvent({ type: 'title-update', title: nextTitle });
      void this.persistNow();
      this.showToast(`Artboard name updated: ${nextTitle}`);
    });
    (this.getEl('af-hold') as HTMLInputElement).addEventListener('input', (e) => {
      const val = Number((e.target as HTMLInputElement).value);
      this.layers.setFrameHold(idx, val);
      this.renderAnimTimelineBar();
      this.scheduleAutoSave();
    });
    this.sheetPanelEl.querySelectorAll<HTMLButtonElement>('[data-af-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.layers.setAnimRole(idx, btn.dataset.afRole as AnimFrameRole);
        this.compositeAll();
        this.renderAnimTimelineBar();
        this.scheduleAutoSave();
        this.openAnimFrameOptions(idx);
      });
    });
    this.getEl('af-left').addEventListener('click', () => {
      if (this.layers.moveLayer(idx, idx - 1)) {
        this.compositeAll();
        this.renderAnimTimelineBar();
        this.scheduleAutoSave();
        this.openAnimFrameOptions(idx - 1);
      }
    });
    this.getEl('af-right').addEventListener('click', () => {
      if (this.layers.moveLayer(idx, idx + 1)) {
        this.compositeAll();
        this.renderAnimTimelineBar();
        this.scheduleAutoSave();
        this.openAnimFrameOptions(idx + 1);
      }
    });
    this.getEl('af-dup').addEventListener('click', () => {
      this.layers.activeIndex = idx;
      this.layers.duplicateActiveLayer();
      this.compositeAll();
      this.renderAnimTimelineBar();
      this.scheduleAutoSave();
      this.closeSheet();
    });
    this.getEl('af-del').addEventListener('click', () => {
      if (!this.layers.deleteLayerAt(idx)) {
        this.showToast('Minimal 1 frame');
        return;
      }
      this.compositeAll();
      this.updateTopBarState();
      this.renderAnimTimelineBar();
      this.scheduleAutoSave();
      this.closeSheet();
    });
  }

  private openAnimSettingsSheet(): void {
    this.stopAnimationPlayback();
    this.activeSheet = 'actions';
    this.sheetPanelEl.classList.remove('colours-sheet');
    this.sheetBackdropEl.classList.add('open');
    this.sheetPanelEl.innerHTML = `
      <div class="sheet-grabber"></div>
      <div class="sheet-header">
        <h3 class="sheet-title">Animation Settings</h3>
        <button class="pc-round-btn" id="close-sheet">${pcSvg('check', 15)}</button>
      </div>
      <div class="pc-card-group">
        <div class="setting-row">
          <span>Playback Mode</span>
          <div style="display:flex;gap:4px">
            <button class="pc-pill-btn" data-pm="loop" style="${this.animPlayMode === 'loop' ? 'background:var(--pc-accent);color:#fff' : ''}">${pcSvg('repeat', 14)} Loop</button>
            <button class="pc-pill-btn" data-pm="ping-pong" style="${this.animPlayMode === 'ping-pong' ? 'background:var(--pc-accent);color:#fff' : ''}">${pcSvg('pingpong', 14)} Ping-Pong</button>
            <button class="pc-pill-btn" data-pm="one-shot" style="${this.animPlayMode === 'one-shot' ? 'background:var(--pc-accent);color:#fff' : ''}">${pcSvg('oneshot', 14)} 1x</button>
          </div>
        </div>
        <div class="setting-row">
          <span>Speed (${this.animationFps} FPS)</span>
          <input type="range" id="as-fps" min="2" max="24" step="1" value="${this.animationFps}" />
        </div>
        <div class="setting-row">
          <span>Onion Skin (Red=Prev, Green=Next)</span>
          <input type="checkbox" id="as-onion" ${this.layers.onionSkin ? 'checked' : ''} />
        </div>
        <div class="setting-row">
          <span>Onion Frames (${this.layers.onionFrames})</span>
          <input type="range" id="as-oframes" min="1" max="3" step="1" value="${this.layers.onionFrames}" />
        </div>
        <div class="setting-row">
          <span>Onion Opacity (${Math.round(this.layers.onionOpacity * 100)}%)</span>
          <input type="range" id="as-oop" min="0.1" max="0.6" step="0.05" value="${this.layers.onionOpacity}" />
        </div>
      </div>
      <button class="pc-pill-btn xfer-primary-btn" id="as-export-video" style="width:100%;justify-content:center;height:44px;margin-top:10px">
        ${pcSvg('video', 16)} Export Animation Video (.webm)
      </button>
    `;
    this.getEl('close-sheet').addEventListener('click', () => this.closeSheet());
    document.getElementById('btn-save-collab-title')?.addEventListener('click', () => {
      const nextTitle = (document.getElementById('collab-edit-title') as HTMLInputElement)?.value.trim();
      if (!nextTitle) return;
      this.currentProjectTitle = nextTitle;
      this.collabSession?.sendEvent({ type: 'title-update', title: nextTitle });
      void this.persistNow();
      this.showToast(`Artboard name updated: ${nextTitle}`);
    });
    this.sheetPanelEl.querySelectorAll<HTMLButtonElement>('[data-pm]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.animPlayMode = btn.dataset.pm as AnimPlayMode;
        this.renderAnimTimelineBar();
        this.scheduleAutoSave();
        this.openAnimSettingsSheet();
      });
    });
    (this.getEl('as-fps') as HTMLInputElement).addEventListener('input', (e) => {
      this.animationFps = Number((e.target as HTMLInputElement).value);
      this.renderAnimTimelineBar();
      this.scheduleAutoSave();
    });
    (this.getEl('as-onion') as HTMLInputElement).addEventListener('change', (e) => {
      this.layers.onionSkin = (e.target as HTMLInputElement).checked;
      this.compositeAll();
      this.renderAnimTimelineBar();
    });
    (this.getEl('as-oframes') as HTMLInputElement).addEventListener('input', (e) => {
      this.layers.onionFrames = Number((e.target as HTMLInputElement).value);
      this.compositeAll();
    });
    (this.getEl('as-oop') as HTMLInputElement).addEventListener('input', (e) => {
      this.layers.onionOpacity = Number((e.target as HTMLInputElement).value);
      this.compositeAll();
    });
    this.getEl('as-export-video').addEventListener('click', async () => {
      try {
        this.showToast('Merekam video animasi...');
        const blob = await this.layers.exportAnimationVideoBlob(this.animationFps, this.animPlayMode);
        this.downloadBlob(blob, `${slugifyFilename(this.currentProjectTitle)}.webm`);
        this.showToast('Animation .webm exported!');
      } catch (err) {
        this.showToast(err instanceof Error ? err.message : 'Failed to export video');
      }
    });
  }

  private renderAnimTimelineBar(): void {
    const bar = document.getElementById('anim-bar');
    if (!bar) return;
    if (this.layers.canvasMode !== 'animation') {
      bar.classList.remove('open');
      bar.innerHTML = '';
      return;
    }

    const framesHtml = this.layers.layers
      .map((l, idx) => {
        const badge =
          l.animRole === 'background'
            ? 'BG'
            : l.animRole === 'foreground'
              ? 'FG'
              : (l.frameHold ?? 1) > 1
                ? `${idx + 1}·${l.frameHold}x`
                : `${idx + 1}`;
        return `<button class="anim-frame-chip ${idx === this.layers.activeIndex ? 'active' : ''}" data-anim-f="${idx}" title="Tap lagi untuk Opsi Frame">
            <canvas class="anim-thumb-canvas" width="96" height="72" data-anim-thumb="${idx}"></canvas>
            <span class="anim-thumb-idx">${badge}</span>
          </button>`;
      })
      .join('');

    bar.innerHTML = `
      <button class="anim-btn ${this.layers.isPlayingAnimation ? 'playing' : ''}" id="anim-play" title="Play / Pause Animasi">
        ${pcSvg(this.layers.isPlayingAnimation ? 'pause' : 'play', 18)}
      </button>
      <span class="anim-counter" id="anim-frame-counter">${this.layers.activeIndex + 1}/${this.layers.layers.length}</span>
      <div class="anim-frames-strip">${framesHtml}</div>
      <button class="anim-btn" id="anim-add-f" title="Tambah Frame Baru">${pcSvg('plus', 18)}</button>
      <button class="anim-btn" id="anim-dup-f" title="Duplikat Frame">${pcSvg('copy', 17)}</button>
      <button class="anim-btn ${this.layers.onionSkin ? 'playing' : ''}" id="anim-onion" title="Onion Skin (Merah/Hijau)">${pcSvg('onion', 18)}</button>
      <button class="anim-btn" id="anim-settings" title="Animation Settings & Video Export">${pcSvg('sliders', 17)}</button>
    `;
    bar.classList.add('open');

    bar.querySelectorAll<HTMLCanvasElement>('[data-anim-thumb]').forEach((thumbCanvas) => {
      const idx = Number(thumbCanvas.dataset.animThumb);
      this.layers.renderLayerThumbnailToCanvas(idx, thumbCanvas);
    });

    document.getElementById('anim-play')?.addEventListener('click', () => this.toggleAnimationPlayback());
    document.getElementById('anim-add-f')?.addEventListener('click', () => {
      this.stopAnimationPlayback();
      this.layers.addLayer(`Frame ${this.layers.layers.length + 1}`);
      this.compositeAll();
      this.updateTopBarState();
      this.renderAnimTimelineBar();
      this.scheduleAutoSave();
    });
    document.getElementById('anim-dup-f')?.addEventListener('click', () => {
      this.stopAnimationPlayback();
      this.layers.duplicateActiveLayer();
      this.compositeAll();
      this.updateTopBarState();
      this.renderAnimTimelineBar();
      this.scheduleAutoSave();
    });
    document.getElementById('anim-onion')?.addEventListener('click', () => {
      this.layers.onionSkin = !this.layers.onionSkin;
      this.compositeAll();
      this.renderAnimTimelineBar();
    });
    document.getElementById('anim-settings')?.addEventListener('click', () => {
      this.openAnimSettingsSheet();
    });
    bar.querySelectorAll<HTMLButtonElement>('[data-anim-f]').forEach((btn) => {
      const idx = Number(btn.dataset.animF);
      btn.addEventListener('click', () => {
        if (this.layers.activeIndex === idx && !this.layers.isPlayingAnimation) {
          this.openAnimFrameOptions(idx);
          return;
        }
        this.stopAnimationPlayback();
        this.layers.activeIndex = idx;
        this.compositeAll();
        this.renderAnimTimelineBar();
      });
    });
  }

  private openArtboardActionMenu(projectId: string, title: string, layerCount: number): void {
    const modal = document.getElementById('xfer-modal');
    if (!modal) return;

    const closeMenu = () => {
      modal.classList.remove('open');
      modal.innerHTML = '';
    };

    modal.innerHTML = `
      <div class="xfer-card xfer-action-card">
        <div class="xfer-header">
          <div>
            <div class="xfer-title">${title}</div>
            <div class="xfer-sub">${layerCount} layers</div>
          </div>
          <button class="pc-round-btn" id="art-act-close">${pcSvg('close', 15)}</button>
        </div>
        <div class="xfer-action-list">
          <button class="pc-pill-btn xfer-action-btn" id="art-act-send">${pcSvg('send', 16)} Send</button>
          <button class="pc-pill-btn xfer-action-btn" id="art-act-recv">${pcSvg('receive', 16)} Receive</button>
          <button class="pc-pill-btn xfer-action-btn xfer-danger-btn" id="art-act-del">${pcSvg('trash', 16)} Delete</button>
        </div>
      </div>
    `;
    modal.classList.add('open');

    modal.addEventListener(
      'click',
      (e) => {
        if (e.target === modal) closeMenu();
      },
      { once: true }
    );
    document.getElementById('art-act-close')?.addEventListener('click', closeMenu);
    document.getElementById('art-act-send')?.addEventListener('click', () => {
      void this.openSendTransferModal(projectId);
    });
    document.getElementById('art-act-recv')?.addEventListener('click', () => {
      this.openReceiveTransferModal();
    });
    document.getElementById('art-act-del')?.addEventListener('click', async () => {
      await deleteSketchFromDB(projectId);
      closeMenu();
      void this.openGalleryScreen(false);
    });
  }

  private async openSendTransferModal(projectId: string): Promise<void> {
    const payload = await loadSketchFromDB(projectId);
    if (!payload) {
      this.showToast('Project not found');
      return;
    }
    const modal = document.getElementById('xfer-modal');
    if (!modal) return;

    let session: SenderSessionHandle | null = null;

    const closeModal = () => {
      session?.destroy();
      session = null;
      modal.classList.remove('open');
      modal.innerHTML = '';
    };

    modal.innerHTML = `
      <div class="xfer-card">
        <div class="xfer-header">
          <div>
            <div class="xfer-title">Send Canvas to Another Device</div>
            <div class="xfer-sub">"${payload.title}" • ${payload.layers.length} layer (menyeluruh)</div>
          </div>
          <button class="pc-round-btn" id="xfer-close">${pcSvg('close', 15)}</button>
        </div>
        <div class="xfer-code-box">
          <div class="xfer-code-label">KODE UNIK KONEKSI</div>
          <div class="xfer-code-value" id="xfer-code">------</div>
          <button class="pc-pill-btn" id="xfer-copy" style="margin-top:8px">${pcSvg('copy', 15)} Copy Code</button>
        </div>
        <div class="xfer-progress-wrap">
          <div class="xfer-progress-bar"><div class="xfer-progress-fill" id="xfer-fill"></div></div>
          <div class="xfer-status" id="xfer-status">Membuka koneksi kode unik...</div>
        </div>
        <div class="xfer-footer-note">
          Only a device entering this unique code can connect and receive all canvas layers.
        </div>
        <button class="pc-pill-btn xfer-secondary-btn" id="xfer-pack-export">${pcSvg('save', 15)} Unduh Paket Offline (.sketchpack)</button>
      </div>
    `;
    modal.classList.add('open');

    const statusEl = document.getElementById('xfer-status')!;
    const fillEl = document.getElementById('xfer-fill')!;
    const codeEl = document.getElementById('xfer-code')!;

    session = startSenderSession(payload, {
      onStatus: (msg) => {
        statusEl.textContent = msg;
      },
      onProgress: (pct, msg) => {
        fillEl.style.width = `${pct}%`;
        statusEl.textContent = msg;
      },
      onComplete: () => {
        fillEl.style.width = '100%';
        statusEl.textContent = '✅ Selesai! Seluruh layer berhasil dipindahkan.';
        this.showToast('Canvas sent successfully!');
      },
      onError: (err) => {
        statusEl.textContent = `⚠️ ${err}`;
      }
    });
    codeEl.textContent = session.code;

    document.getElementById('xfer-close')?.addEventListener('click', closeModal);
    document.getElementById('xfer-copy')?.addEventListener('click', async () => {
      if (!session) return;
      try {
        await navigator.clipboard.writeText(session.code);
        this.showToast(`Code ${session.code} copied`);
      } catch {
        this.showToast(`Code: ${session.code}`);
      }
    });
    document.getElementById('xfer-pack-export')?.addEventListener('click', async () => {
      const blob = await exportSketchPackBlob(payload);
      this.downloadBlob(blob, `${slugifyFilename(payload.title)}.sketchpack`);
      this.showToast('Paket .sketchpack diunduh');
    });
  }

  private openReceiveTransferModal(): void {
    const modal = document.getElementById('xfer-modal');
    if (!modal) return;

    let cancelFn: (() => void) | null = null;
    const closeModal = () => {
      cancelFn?.();
      cancelFn = null;
      modal.classList.remove('open');
      modal.innerHTML = '';
    };

    modal.innerHTML = `
      <div class="xfer-card">
        <div class="xfer-header">
          <div>
            <div class="xfer-title">Receive Canvas from Another Device</div>
            <div class="xfer-sub">Enter the 6-character code from the sending device</div>
          </div>
          <button class="pc-round-btn" id="xfer-close">${pcSvg('close', 15)}</button>
        </div>
        <div class="xfer-input-row">
          <input type="text" id="xfer-input-code" maxlength="6" placeholder="KODE6" autocomplete="off" spellcheck="false" />
          <button class="pc-pill-btn xfer-primary-btn" id="xfer-connect">Hubungkan</button>
        </div>
        <div class="xfer-progress-wrap">
          <div class="xfer-progress-bar"><div class="xfer-progress-fill" id="xfer-fill"></div></div>
          <div class="xfer-status" id="xfer-status">Siap menerima seluruh layer canvas ke penyimpanan device ini.</div>
        </div>
        <label class="pc-pill-btn xfer-secondary-btn" style="cursor:pointer;display:inline-flex;justify-content:center">
          ${pcSvg('folder', 15)} Atau Muat File (.sketchpack)
          <input type="file" id="xfer-pack-import" accept=".sketchpack" style="display:none" />
        </label>
      </div>
    `;
    modal.classList.add('open');

    const inputEl = document.getElementById('xfer-input-code') as HTMLInputElement;
    const connectBtn = document.getElementById('xfer-connect') as HTMLButtonElement;
    const statusEl = document.getElementById('xfer-status')!;
    const fillEl = document.getElementById('xfer-fill')!;

    inputEl.focus();
    inputEl.addEventListener('input', () => {
      inputEl.value = normalizeTransferCode(inputEl.value);
    });

    const startConnect = () => {
      const code = normalizeTransferCode(inputEl.value);
      if (code.length !== 6) {
        statusEl.textContent = '⚠️ Enter the exact 6-character code.';
        return;
      }
      connectBtn.disabled = true;
      cancelFn?.();
      cancelFn = connectAndReceiveProject(code, {
        onStatus: (msg) => {
          statusEl.textContent = msg;
        },
        onProgress: (pct, msg) => {
          fillEl.style.width = `${pct}%`;
          statusEl.textContent = msg;
        },
        onComplete: (proj) => {
          fillEl.style.width = '100%';
          this.showToast(`Received: ${proj.title} (${proj.layers.length} layer)`);
          window.setTimeout(() => {
            closeModal();
            void this.openGalleryScreen(false);
          }, 800);
        },
        onError: (err) => {
          connectBtn.disabled = false;
          statusEl.textContent = `⚠️ ${err}`;
        }
      });
    };

    connectBtn.addEventListener('click', startConnect);
    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') startConnect();
    });
    document.getElementById('xfer-close')?.addEventListener('click', closeModal);

    const fileInput = document.getElementById('xfer-pack-import') as HTMLInputElement;
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      try {
        statusEl.textContent = 'Mengimpor paket canvas & seluruh layer...';
        const proj = await importSketchPackBlob(file);
        this.showToast(`Diimpor: ${proj.title} (${proj.layers.length} layer)`);
        closeModal();
        void this.openGalleryScreen(false);
      } catch (err) {
        statusEl.textContent = `⚠️ ${err instanceof Error ? err.message : 'File tidak valid'}`;
      }
    });
  }

  private openQuickMenu(): void {
    const actions = [
      { label: `${pcSvg('undo', 14)} Undo`, fn: () => this.performUndo() },
      { label: `${pcSvg('redo', 14)} Redo`, fn: () => this.performRedo() },
      { label: `${pcSvg('wand', 14)} Adjust`, fn: () => this.openSheet('adjust') },
      { label: `${pcSvg('bucket', 14)} Fill`, fn: () => { this.setToolMode('fill'); this.showToast('Bucket Fill'); } },
      { label: `${pcSvg('symmetry', 14)} Symmetry`, fn: () => {
        const order: SymmetryMode[] = ['none', 'vertical', 'horizontal', 'quad', 'radial6', 'radial8', 'radial12'];
        this.symmetryMode = order[(order.indexOf(this.symmetryMode) + 1) % order.length];
        this.drawGuidesOverlay();
        this.showToast(`Symmetry: ${this.symmetryMode}`);
      }},
      { label: `${pcSvg('symmetry', 14)} Mirror`, fn: () => {
        this.mirrorView = !this.mirrorView;
        document.getElementById('canvas-stage')?.classList.toggle('stage-mirror', this.mirrorView);
        this.showToast(this.mirrorView ? 'Mirror Check: ON' : 'Mirror Check: OFF');
      }},
      { label: `${pcSvg('eye', 14)} Value`, fn: () => {
        this.valueCheck = !this.valueCheck;
        document.getElementById('canvas-stage')?.classList.toggle('stage-grayscale', this.valueCheck);
        this.showToast(this.valueCheck ? 'Grayscale Value Check: ON' : 'Grayscale Value Check: OFF');
      }},
      { label: `${pcSvg('ruler', 14)} Rulers`, fn: () => {
        const order: RulerKind[] = ['none', 'straight', 'luban', 'circle', 'luopan', 'triangle', 'golden'];
        const next = order[(order.indexOf(this.rulerState.kind) + 1) % order.length];
        this.setRulerKind(next);
      }},
      { label: `${pcSvg('clear', 14)} Clear`, fn: () => {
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

  private setZenMusicVolume(vol: number): void {
    if (this.zenMusicEnabled) {
      this.zenSynth.setActivity(vol > 0.5);
    }
  }

  private expandSymmetryPoints(pts: RawInputPoint[], mode: SymmetryMode): RawInputPoint[][] {
    if (mode === 'none') return [pts];
    const cx = this.logicalW * 0.5;
    const cy = this.logicalH * 0.5;
    const mirrorX = (arr: RawInputPoint[]) => arr.map((p) => ({ ...p, x: this.logicalW - p.x }));
    const mirrorY = (arr: RawInputPoint[]) => arr.map((p) => ({ ...p, y: this.logicalH - p.y }));
    if (mode === 'vertical') return [pts, mirrorX(pts)];
    if (mode === 'horizontal') return [pts, mirrorY(pts)];
    if (mode === 'quad') return [pts, mirrorX(pts), mirrorY(pts), mirrorX(mirrorY(pts))];

    const sectors = mode === 'radial12' ? 12 : mode === 'radial8' ? 8 : 6;
    const out: RawInputPoint[][] = [];
    for (let s = 0; s < sectors; s++) {
      const ang = (s * Math.PI * 2) / sectors;
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);
      out.push(
        pts.map((p) => {
          const dx = p.x - cx;
          const dy = p.y - cy;
          return { ...p, x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
        })
      );
    }
    return out;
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
      ctx.strokeStyle = 'rgba(0, 118, 253, 0.25)';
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
      ctx.strokeStyle = 'rgba(0, 118, 253, 0.22)';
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
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.65)';
      ctx.lineWidth = 1.5 / scale;
      ctx.setLineDash([6 / scale, 6 / scale]);
      ctx.beginPath();
      ctx.moveTo(this.logicalW * 0.5, top);
      ctx.lineTo(this.logicalW * 0.5, bottom);
      ctx.stroke();
    }
    if (this.symmetryMode === 'horizontal' || this.symmetryMode === 'quad') {
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.65)';
      ctx.lineWidth = 1.5 / scale;
      ctx.setLineDash([6 / scale, 6 / scale]);
      ctx.beginPath();
      ctx.moveTo(left, this.logicalH * 0.5);
      ctx.lineTo(right, this.logicalH * 0.5);
      ctx.stroke();
    }
    if (this.symmetryMode === 'radial6' || this.symmetryMode === 'radial8' || this.symmetryMode === 'radial12') {
      const sectors = this.symmetryMode === 'radial12' ? 12 : this.symmetryMode === 'radial8' ? 8 : 6;
      const cx = this.logicalW * 0.5;
      const cy = this.logicalH * 0.5;
      const radLen = Math.max(this.logicalW, this.logicalH) * 2 / Math.max(0.05, scale);
      ctx.strokeStyle = 'rgba(168, 85, 247, 0.55)';
      ctx.lineWidth = 1.3 / scale;
      ctx.setLineDash([5 / scale, 5 / scale]);
      for (let s = 0; s < sectors; s++) {
        const ang = (s * Math.PI * 2) / sectors;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.cos(ang) * radLen, cy + Math.sin(ang) * radLen);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(cx, cy, 4 / scale, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(168, 85, 247, 0.85)';
      ctx.fill();
    }

    if (this.selectionRect) {
      ctx.strokeStyle = '#0076fd';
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

    if (this.rulerState.kind !== 'none') {
      ctx.save();
      ctx.setTransform(this.layers.dpr, 0, 0, this.layers.dpr, 0, 0);
      renderActiveRuler(ctx, this.rulerState, this.transform);
      ctx.restore();
    }

    if (this.remoteCursors.size > 0) {
      const now = Date.now();
      ctx.save();
      ctx.setTransform(this.layers.dpr, 0, 0, this.layers.dpr, 0, 0);
      for (const [id, cur] of this.remoteCursors.entries()) {
        if (now - cur.updatedAt > 5000) {
          this.remoteCursors.delete(id);
          continue;
        }
        const sx = cur.x * this.transform.scale + this.transform.tx;
        const sy = cur.y * this.transform.scale + this.transform.ty;
        const col = cur.color || '#0076fd';

        // Crisp Figma-style vector arrow pointing exactly at (sx, sy)
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx + 4, sy + 14);
        ctx.lineTo(sx + 7.5, sy + 10);
        ctx.lineTo(sx + 13, sy + 9);
        ctx.closePath();
        ctx.fillStyle = col;
        ctx.fill();
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();

        // Crisp non-squished name pill (fixed radius 7, never 999 oval)
        ctx.font = '600 12px Inter, system-ui, sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        const label = cur.name || 'Kolaborator';
        const tw = ctx.measureText(label).width;
        const pillW = Math.max(28, tw + 14);
        const pillH = 22;
        const px = sx + 12;
        const py = sy + 13;
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.roundRect(px, py, pillW, pillH, 7);
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(255,255,255,0.45)';
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.fillText(label, px + 7, py + pillH * 0.5 + 0.5);
      }
      ctx.restore();
    }
  }

  private setRulerKind(kind: RulerKind): void {
    const prev = this.rulerState.kind;
    this.rulerState.kind = kind;
    if (kind !== 'none' && prev === 'none') {
      // Place ruler in the center of the current viewport
      const cx = (-this.transform.tx + this.logicalW * 0.5) / this.transform.scale;
      const cy = (-this.transform.ty + this.logicalH * 0.5) / this.transform.scale;
      this.rulerState.x = cx;
      this.rulerState.y = cy;
      this.rulerState.angle = 0;
      this.rulerState.length = Math.max(240, Math.min(this.logicalW, 560) / this.transform.scale);
      this.rulerState.radius = Math.max(120, Math.min(this.logicalW, this.logicalH) * 0.28 / this.transform.scale);
    }
    this.drawGuidesOverlay();
    this.updateRulerHud();
    if (kind === 'none') {
      this.showToast('Ruler turned off');
    } else {
      const meta = RULER_LIST.find((r) => r.kind === kind);
      this.showToast(`${meta?.label || kind} active — drag to move/rotate`);
    }
  }

  private setRulerReadout(text: string): void {
    const el = document.getElementById('ruler-readout');
    if (el) el.textContent = text;
  }

  private updateRulerHud(): void {
    if (!this.rulerHudEl) {
      const el = document.getElementById('ruler-hud');
      if (!el) return;
      this.rulerHudEl = el;
    }
    if (this.rulerState.kind === 'none') {
      this.rulerHudEl.classList.remove('open');
      this.rulerHudEl.innerHTML = '';
      return;
    }
    const deg = Math.round((((this.rulerState.angle * 180) / Math.PI) % 360 + 360) % 360);
    this.rulerHudEl.classList.add('open');
    this.rulerHudEl.innerHTML = `
      <div class="ruler-hud-row">
        <span class="ruler-hud-badge">${pcSvg('ruler', 13)}</span>
        <select id="hud-ruler-sel" class="ruler-hud-select" title="Select Ruler">
          ${RULER_LIST.map((r) => `<option value="${r.kind}" ${this.rulerState.kind === r.kind ? 'selected' : ''}>${r.shortLabel}</option>`).join('')}
        </select>
        <button class="ruler-hud-btn ${this.rulerState.snapEnabled ? 'active' : ''}" id="hud-ruler-snap" title="Snap Magnetik">${pcSvg('magnet', 13)} Snap</button>
        <button class="ruler-hud-btn" id="hud-ruler-rot0" title="Reset Angle 0°">${deg}°</button>
        <button class="ruler-hud-btn" id="hud-ruler-rot45" title="Rotate +45°">+45°</button>
        <button class="ruler-hud-btn" id="hud-ruler-close" title="Close Ruler">${pcSvg('close', 13)}</button>
      </div>
      <div class="ruler-hud-readout" id="ruler-readout">Drag ruler body to move • ↻ rotate • ↔ resize</div>
    `;
    this.getEl('hud-ruler-sel').addEventListener('change', (e) => {
      this.setRulerKind((e.target as HTMLSelectElement).value as RulerKind);
    });
    this.getEl('hud-ruler-snap').addEventListener('click', () => {
      this.rulerState.snapEnabled = !this.rulerState.snapEnabled;
      this.updateRulerHud();
      this.showToast(`Ruler Snap: ${this.rulerState.snapEnabled ? 'ON' : 'OFF'}`);
    });
    this.getEl('hud-ruler-rot0').addEventListener('click', () => {
      this.rulerState.angle = 0;
      this.drawGuidesOverlay();
      this.updateRulerHud();
    });
    this.getEl('hud-ruler-rot45').addEventListener('click', () => {
      this.rulerState.angle += Math.PI / 4;
      this.drawGuidesOverlay();
      this.updateRulerHud();
    });
    this.getEl('hud-ruler-close').addEventListener('click', () => {
      this.setRulerKind('none');
    });
  }

  private async playTimelapse(): Promise<void> {
    if (this.recordedStrokes.length === 0) {
      this.showToast('No strokes recorded yet');
      return;
    }
    let stopped = false;
    let paused = false;
    let speed = 1;
    const total = this.recordedStrokes.length;

    document.getElementById('timelapse-hud')?.remove();
    const hud = document.createElement('div');
    hud.id = 'timelapse-hud';
    hud.className = 'timelapse-hud';
    hud.innerHTML = `
      <button class="pc-pill-btn" id="tl-pause" style="padding:3px 9px">Pause</button>
      <button class="pc-pill-btn" id="tl-speed" style="padding:3px 9px">1x</button>
      <span id="tl-prog">0 / ${total}</span>
      <button class="pc-pill-btn" id="tl-stop" style="padding:3px 9px;color:var(--pc-danger)">Stop</button>
    `;
    document.body.appendChild(hud);
    const pauseBtn = hud.querySelector('#tl-pause') as HTMLButtonElement;
    const speedBtn = hud.querySelector('#tl-speed') as HTMLButtonElement;
    const progEl = hud.querySelector('#tl-prog') as HTMLElement;
    pauseBtn.addEventListener('click', () => {
      paused = !paused;
      pauseBtn.textContent = paused ? 'Play' : 'Pause';
    });
    speedBtn.addEventListener('click', () => {
      speed = speed === 1 ? 2 : speed === 2 ? 4 : 1;
      speedBtn.textContent = `${speed}x`;
    });
    hud.querySelector('#tl-stop')?.addEventListener('click', () => {
      stopped = true;
    });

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

    for (let i = 0; i < total; i++) {
      while (paused && !stopped) {
        await new Promise((r) => setTimeout(r, 60));
      }
      if (stopped) break;
      const rec = this.recordedStrokes[i];
      const preset = { ...getBrushPreset(rec.brushId), size: rec.size };
      const symStrokes = this.expandSymmetryPoints(rec.points, rec.symmetry);
      for (const pts of symStrokes) {
        if (rec.flowerUrl) {
          const strokePts = computeStrokePoints(pts, preset, this.thumbSettings.pressureMode);
          renderFlowerStroke(ctx, strokePts, rec.flowerUrl);
        } else {
          renderPerfectFreehandStroke(ctx, pts, preset, rec.color, this.thumbSettings.pressureMode, true);
        }
      }
      progEl.textContent = `${i + 1} / ${total}`;
      await new Promise((r) => setTimeout(r, Math.max(15, Math.round(85 / speed))));
    }
    ctx.restore();
    hud.remove();
    window.setTimeout(() => this.compositeAll(), stopped ? 50 : 600);
  }

  private scheduleAutoSave(): void {
    this.hasUnsavedChanges = true;
    if (this.autoSaveTimer) clearTimeout(this.autoSaveTimer);
    this.autoSaveTimer = window.setTimeout(() => void this.persistNow(), 5000);
  }

  private async persistNow(): Promise<void> {
    try {
      const thumbBlob = await canvasToBlob(this.displayCanvas);
      const serialized = await Promise.all(
        this.layers.layers.map(async (l) => ({
          id: l.id,
          name: l.name,
          ownerId: l.ownerId,
          ownerName: l.ownerName,
          visible: l.visible,
          alphaLock: l.alphaLock,
          clippingMask: l.clippingMask,
          isReference: l.isReference,
          frameHold: l.frameHold,
          animRole: l.animRole,
          opacity: l.opacity,
          blendMode: l.blendMode,
          vectors: l.vectors,
          tiles: await Promise.all(
            Array.from(l.tiles.entries()).map(async ([key, tile]) => ({
              key,
              blob: await canvasToBlob(tile)
            }))
          )
        }))
      );
      await saveSketchToDB({
        id: this.currentProjectId,
        title: this.currentProjectTitle,
        updatedAt: Date.now(),
        backgroundColor: this.layers.backgroundColor,
        activeIndex: this.layers.activeIndex,
        canvasMode: this.layers.canvasMode,
        canvasWidth: this.layers.canvasWidth,
        canvasHeight: this.layers.canvasHeight,
        fps: this.animationFps,
        animPlayMode: this.animPlayMode,
        collabMeta: this.collabMeta ?? undefined,
        thumbnailBlob: thumbBlob,
        layers: serialized
      });
      this.hasUnsavedChanges = false;
    } catch {
      // Abaikan jika gagal
    }
  }

  private async restoreFromIndexedDB(id: string): Promise<void> {
    try {
      const saved = await loadSketchFromDB(id);
      if (!saved || saved.layers.length === 0) return;

      this.currentProjectTitle = saved.title || 'Artwork 1';
      this.layers.canvasMode = saved.canvasMode ?? 'infinity';
      this.layers.canvasWidth = saved.canvasWidth ?? 0;
      this.layers.canvasHeight = saved.canvasHeight ?? 0;
      this.animationFps = saved.fps ?? 8;
      this.animPlayMode = saved.animPlayMode ?? 'loop';
      this.collabMeta = saved.collabMeta ?? null;
      if (this.collabMeta?.isShared && this.collabMeta.role === 'host') {
        this.startHostCollab(this.collabMeta);
      } else {
        this.updateCollabHud();
      }
      if (this.layers.canvasMode === 'sketch3d') {
        this.openSketch3DWorkspace();
        return;
      }
      if (this.layers.canvasMode !== 'infinity' && this.layers.canvasWidth > 0 && this.layers.canvasHeight > 0) {
        this.transform = this.fitArtboardTransform(this.layers.canvasWidth, this.layers.canvasHeight);
        if (this.layers.canvasMode === 'animation') {
          this.layers.onionSkin = true;
        }
      }
      while (this.layers.layers.length < saved.layers.length) {
        this.layers.addLayer();
      }
      for (let i = 0; i < saved.layers.length; i++) {
        const s = saved.layers[i];
        const target = this.layers.layers[i];
        target.name = s.name;
        target.ownerId = s.ownerId;
        target.ownerName = s.ownerName;
        target.visible = s.visible;
        target.alphaLock = Boolean(s.alphaLock);
        target.clippingMask = Boolean(s.clippingMask);
        target.isReference = Boolean(s.isReference);
        target.frameHold = s.frameHold;
        target.animRole = s.animRole;
        target.opacity = s.opacity;
        target.blendMode = s.blendMode;
        target.vectors = s.vectors ? [...s.vectors] : [];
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
    } catch {
      // Abaikan jika baru pertama kali
    }
  }

  private bindLifecycleEvents(): void {
    const syncViewportSize = () => {
      const w = Math.max(320, this.viewportEl?.clientWidth || window.innerWidth);
      const h = Math.max(320, this.viewportEl?.clientHeight || window.innerHeight);
      if (Math.abs(w - this.logicalW) < 2 && Math.abs(h - this.logicalH) < 2) return;
      this.logicalW = w;
      this.logicalH = h;
      this.setupCanvases();
      this.compositeAll();
      this.drawGuidesOverlay();
    };
    window.addEventListener('resize', syncViewportSize);
    if (typeof ResizeObserver !== 'undefined' && this.viewportEl) {
      new ResizeObserver(syncViewportSize).observe(this.viewportEl);
    }
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && this.hasUnsavedChanges) {
        void this.persistNow();
      }
    });
    window.addEventListener('popstate', () => {
      if (this.activeSheet) this.closeSheet();
    });
    window.addEventListener('beforeunload', (e) => {
      if (this.hasUnsavedChanges) e.preventDefault();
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

  private openSketch3DWorkspace(fresh = false): void {
    const ws = document.getElementById('sketch3d-workspace');
    if (!ws) return;
    const theme = document.body.classList.contains('theme-light') ? 'light' : 'dark';
    ws.classList.add('open');
    ws.innerHTML = `<iframe class="sketch3d-frame" src="./spetchpad/index.html?theme=${theme}&fresh=${fresh ? '1' : '0'}" allow="fullscreen"></iframe>`;
    const onMsg = (ev: MessageEvent) => {
      if (!ev.data) return;
      if (ev.data.type === 'sketch3d-back') {
        window.removeEventListener('message', onMsg);
        this.closeSketch3DWorkspace();
        void this.openGalleryScreen(false);
      } else if (ev.data.type === 'spetch3d-stroke' && this.collabSession) {
        this.collabSession.sendEvent({ type: '3d-stroke', payload: ev.data.payload });
      }
    };
    window.addEventListener('message', onMsg);
  }

  private createCollabCallbacks() {
    return {
      onStatus: (msg: string) => {
        this.showToast(msg);
        this.updateCollabHud();
      },
      onPeersChanged: (peers: CollabPeerInfo[]) => {
        this.collabPeers = peers;
        this.updateCollabHud();
      },
      onRemoteStroke: (_fromId: string, pkt: CollabStrokePacket) => {
        this.applyRemoteStroke(pkt);
      },
      onRemoteFill: (_fromId: string, layerIndex: number, x: number, y: number, color: string) => {
        const prev = this.layers.activeIndex;
        if (layerIndex >= 0 && layerIndex < this.layers.layers.length) {
          this.layers.activeIndex = layerIndex;
        }
        this.layers.floodFillAt(x, y, color);
        this.layers.activeIndex = prev;
        this.compositeAll();
        this.scheduleAutoSave();
      },
      onRemoteLayerAdd: (_fromId: string, name: string, ownerId: string, ownerName?: string) => {
        const prev = this.layers.activeIndex;
        this.layers.addLayer(name);
        const added = this.layers.layers[this.layers.activeIndex];
        if (added) {
          added.ownerId = ownerId;
          added.ownerName = ownerName || 'Kolaborator';
        }
        this.layers.activeIndex = prev;
        this.updateTopBarState();
        this.scheduleAutoSave();
      },
      onRemoteLayerClear: (_fromId: string, layerIndex: number) => {
        const prev = this.layers.activeIndex;
        if (layerIndex >= 0 && layerIndex < this.layers.layers.length) {
          this.layers.activeIndex = layerIndex;
          this.layers.clearActiveLayer();
        }
        this.layers.activeIndex = prev;
        this.compositeAll();
      },
      onRemote3DSync: (_fromId: string, payload: unknown) => {
        const frame = document.querySelector<HTMLIFrameElement>('.sketch3d-frame');
        frame?.contentWindow?.postMessage({ type: 'spetch3d-remote-stroke', payload }, '*');
      },
      onRemoteCursor: (fromId: string, name: string, x: number, y: number, color: string) => {
        this.remoteCursors.set(fromId, { name, x, y, color, updatedAt: Date.now() });
        this.drawGuidesOverlay();
      },
      onChatMessage: (_fromId: string, name: string, text: string, ts: number) => {
        if (!text.trim()) return;
        this.chatMessages.push({ name, text, ts, mine: false });
        if (this.chatMessages.length > 60) this.chatMessages.shift();
        if (!this.chatOpen) this.chatUnread += 1;
        this.updateCollabHud();
        this.renderCollabChatBox();
      },
      onTitleUpdated: (title: string) => {
        this.currentProjectTitle = title;
        this.scheduleAutoSave();
        this.showToast(`Artboard renamed: ${title}`);
      },
      onQuotaRequest: (req: QuotaRequestItem) => {
        this.pendingQuotaRequests.push(req);
        this.updateCollabHud();
        this.showToast(`${req.guestName} meminta izin maks ${req.requestedMax} layer`);
      },
      onQuotaResult: (approved: boolean, newMax: number) => {
        this.showToast(approved ? `Approved! Your layer limit is now: ${newMax}` : `Layer request declined (limit: ${newMax})`);
        this.updateCollabHud();
      },
      onError: (msg: string) => {
        this.showToast(msg);
      }
    };
  }

  private async buildCollabSnapshot(): Promise<CollabSnapshot> {
    const layersOut = await Promise.all(
      this.layers.layers.map(async (layer) => {
        const c = document.createElement('canvas');
        const w = this.layers.canvasWidth || this.logicalW;
        const h = this.layers.canvasHeight || this.logicalH;
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        if (ctx) {
          for (const [key, tile] of layer.tiles.entries()) {
            const { tx, ty } = parseTileKey(key);
            ctx.drawImage(tile, tx * 512, ty * 512);
          }
        }
        return {
          id: layer.id,
          name: layer.name,
          ownerId: layer.ownerId,
          ownerName: layer.ownerName,
          opacity: layer.opacity,
          visible: layer.visible,
          dataUrl: c.toDataURL('image/png')
        };
      })
    );
    return {
      title: this.currentProjectTitle,
      canvasMode: this.layers.canvasMode,
      canvasWidth: this.layers.canvasWidth,
      canvasHeight: this.layers.canvasHeight,
      fps: this.animationFps,
      backgroundColor: this.layers.backgroundColor,
      layers: layersOut
    };
  }

  private canEditActiveLayer(): boolean {
    if (!this.collabSession) return true;
    const layer = this.layers.layers[this.layers.activeIndex];
    if (layer?.ownerId && layer.ownerId !== this.collabSession.myId) {
      this.showToast(`This layer belongs to ${layer.ownerName || 'another user'}. Select or create your own layer!`);
      return false;
    }
    return true;
  }

  private subscribeOpenRoomsSection(): void {
    if (this.lobbyUnsubscribe) {
      this.lobbyUnsubscribe();
      this.lobbyUnsubscribe = null;
    }
    this.lobbyUnsubscribe = subscribeOpenCollabRooms((rooms: OpenRoomListing[]) => {
      const sec = document.getElementById('open-rooms-section');
      if (!sec || !document.body.contains(sec)) return;
      if (rooms.length === 0) {
        if (this.galleryFilter === 'all') {
          sec.style.display = 'none';
          sec.innerHTML = '';
        } else {
          sec.style.display = 'flex';
          sec.innerHTML = `<div style="font-size:12px;color:var(--pc-gallery-size);padding:4px 0">No active shared artboards right now.</div>`;
        }
        return;
      }
      sec.style.display = 'flex';
      sec.innerHTML = `
        <div style="font-size:12px;font-weight:700;color:var(--pc-gallery-title)">Active Shared Artboards (${rooms.length})</div>
        ${rooms
          .map(
            (r) => `
          <div class="open-room-card">
            <div class="open-room-thumb">
              ${r.previewDataUrl ? `<img src="${r.previewDataUrl}" alt="${r.title}" />` : `<span>${pcSvg(r.canvasMode === 'sketch3d' ? 'cube' : 'canvas', 18)}</span>`}
            </div>
            <div style="min-width:0;flex:1">
              <div style="font-size:13px;font-weight:700;color:var(--pc-gallery-title);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${r.title}</div>
              <div style="font-size:11px;color:var(--pc-gallery-name)">${pcSvg('users', 11)} ${r.activeCount}/${r.maxCollaborators} active • ${r.canvasMode} • ${r.hasPassword ? `${pcSvg('lock', 10)} Locked` : 'Open'}</div>
            </div>
            <button class="pc-action-btn" data-quick-join="${r.roomCode}" data-has-pw="${r.hasPassword ? '1' : '0'}">${r.hasPassword ? 'Unlock' : 'Join'}</button>
          </div>`
          )
          .join('')}
      `;
      sec.querySelectorAll<HTMLButtonElement>('[data-quick-join]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const code = btn.dataset.quickJoin!;
          const hasPw = btn.dataset.hasPw === '1';
          if (!hasPw) {
            this.joinCollabRoomDirect(code);
          } else {
            this.openJoinCollabModal(code, true);
          }
        });
      });
    });
  }

  private startHostCollab(meta: CollabMeta): void {
    this.stopCollabSession();
    const session = new CollabSession(this.createCollabCallbacks());
    this.collabSession = session;
    if (this.layers.layers[0] && !this.layers.layers[0].ownerId) {
      this.layers.layers[0].ownerId = session.myId;
      this.layers.layers[0].ownerName = session.myName;
    }
    session.startHost(meta.roomCode, {
      passwordHash: meta.passwordHash || '',
      maxLayersPerGuest: meta.maxLayersPerGuest,
      maxCollaborators: meta.maxCollaborators,
      getSnapshot: () => this.buildCollabSnapshot()
    });
    const capturePreviewThumb = (): string | undefined => {
      try {
        if (!this.displayCanvas || this.displayCanvas.width === 0) return undefined;
        const c = document.createElement('canvas');
        c.width = 64;
        c.height = 84;
        const ctx = c.getContext('2d');
        if (!ctx) return undefined;
        ctx.fillStyle = this.layers.backgroundColor || '#ffffff';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(this.displayCanvas, 0, 0, c.width, c.height);
        return c.toDataURL('image/jpeg', 0.38);
      } catch {
        return undefined;
      }
    };

    const announce = () => {
      if (!this.collabSession || !this.collabMeta) return;
      ensureLobbyHostOrAnnounce({
        roomCode: meta.roomCode,
        title: this.currentProjectTitle,
        canvasMode: this.layers.canvasMode,
        hasPassword: meta.hasPassword,
        activeCount: this.collabSession.getPeerCount(),
        maxCollaborators: meta.maxCollaborators,
        hostName: session.myName,
        previewDataUrl: capturePreviewThumb(),
        updatedAt: Date.now()
      });
    };
    announce();
    setTimeout(announce, 1500);
    this.lobbyTimer = window.setInterval(announce, 10000);
    this.updateCollabHud();
  }

  private stopCollabSession(): void {
    if (this.lobbyTimer !== null) {
      clearInterval(this.lobbyTimer);
      this.lobbyTimer = null;
    }
    if (this.collabSession?.role === 'host' && this.collabMeta?.roomCode) {
      unannounceCollabRoom(this.collabMeta.roomCode);
    }
    if (this.collabSession) {
      this.collabSession.destroy();
      this.collabSession = null;
    }
    this.collabPeers = [];
    this.pendingQuotaRequests = [];
    this.remoteCursors.clear();
    this.chatMessages = [];
    this.chatOpen = false;
    this.chatUnread = 0;
    this.updateCollabHud();
    this.renderCollabChatBox();
  }

  private applyRemoteStroke(pkt: CollabStrokePacket): void {
    if (!pkt.rawStroke || pkt.rawStroke.length === 0) return;
    while (this.layers.layers.length <= pkt.layerIndex) {
      this.layers.addLayer();
    }
    const prevIdx = this.layers.activeIndex;
    this.layers.activeIndex = pkt.layerIndex;
    const basePreset = getBrushPreset(pkt.brushId);
    const preset = {
      ...basePreset,
      size: pkt.size,
      maxOpacity: pkt.opacity,
      thinning: pkt.thinning,
      streamline: pkt.streamline,
      taperEnd: pkt.taper,
      isEraser: pkt.isEraser
    };
    const pts = pkt.rawStroke;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const pad = Math.max(8, preset.size * 2.5);
    this.layers.addVectorItems(
      [{
        kind: 'stroke',
        bbox: { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad },
        preset,
        color: pkt.color,
        points: pts,
        flowerId: pkt.flowerUrl
      }],
      this.transform
    );
    this.layers.activeIndex = prevIdx;
    this.compositeAll();
    this.updateActiveFrameThumbnail();
    this.scheduleAutoSave();
  }

  private updateCollabHud(): void {
    const el = document.getElementById('collab-hud');
    if (!el) return;
    if (!this.collabMeta?.isShared || !this.collabSession) {
      el.classList.remove('open');
      el.innerHTML = '';
      return;
    }
    const count = this.collabSession.getPeerCount();
    const reqCount = this.pendingQuotaRequests.length;
    el.classList.add('open');
    el.innerHTML = `
      <button class="collab-hud-btn" id="collab-hud-chat" title="Chat Kolaborasi">
        ${pcSvg('chat', 13)}
        ${this.chatUnread > 0 ? `<span class="collab-req-dot">${this.chatUnread}</span>` : ''}
      </button>
      <button class="collab-hud-btn" id="collab-hud-manage" title="Manage Shared Artboard">
        ${pcSvg('users', 13)}
        <span>${this.collabMeta.roomCode}</span>
        <span class="collab-hud-count">${count}/${this.collabMeta.maxCollaborators}</span>
        ${this.collabMeta.hasPassword ? pcSvg('lock', 11) : ''}
        ${reqCount > 0 ? `<span class="collab-req-dot">${reqCount}</span>` : ''}
      </button>
    `;
    document.getElementById('collab-hud-chat')?.addEventListener('click', () => {
      this.chatOpen = !this.chatOpen;
      if (this.chatOpen) this.chatUnread = 0;
      this.updateCollabHud();
      this.renderCollabChatBox();
    });
    document.getElementById('collab-hud-manage')?.addEventListener('click', () => {
      this.openCollabManageModal();
    });
  }

  private renderCollabChatBox(): void {
    const box = document.getElementById('collab-chat-box');
    if (!box) return;
    if (!this.collabMeta?.isShared || !this.collabSession || !this.chatOpen) {
      box.classList.remove('open');
      box.innerHTML = '';
      return;
    }
    box.classList.add('open');
    const msgsHtml =
      this.chatMessages.length > 0
        ? this.chatMessages
            .map(
              (m) => `
          <div class="collab-chat-msg ${m.mine ? 'mine' : ''}">
            <span class="collab-chat-author">${m.mine ? 'Anda' : m.name}:</span>
            <span>${m.text.replace(/</g, '&lt;')}</span>
          </div>`
            )
            .join('')
        : '<div style="font-size:11px;color:var(--pc-secondary-text);padding:6px 0">No messages yet. Say hi to your collaborators!</div>';

    box.innerHTML = `
      <div class="collab-chat-hdr">
        <span>Chat • ${this.currentProjectTitle}</span>
        <button id="collab-chat-close" style="background:none;border:none;color:var(--pc-title);cursor:pointer;font-weight:700">✕</button>
      </div>
      <div class="collab-chat-list" id="collab-chat-list">${msgsHtml}</div>
      <div class="collab-chat-form">
        <input type="text" id="collab-chat-input" placeholder="Tulis pesan..." class="nc-input" style="padding:6px 10px;font-size:12px" />
        <button class="pc-action-btn" id="collab-chat-send" style="padding:6px 12px;font-size:12px">Send</button>
      </div>
    `;
    const listEl = document.getElementById('collab-chat-list');
    if (listEl) listEl.scrollTop = listEl.scrollHeight;
    document.getElementById('collab-chat-close')?.addEventListener('click', () => {
      this.chatOpen = false;
      this.renderCollabChatBox();
    });
    const send = () => {
      const inp = document.getElementById('collab-chat-input') as HTMLInputElement;
      const text = inp?.value.trim();
      if (!text || !this.collabSession) return;
      const ts = Date.now();
      this.chatMessages.push({ name: this.collabSession.myName, text, ts, mine: true });
      if (this.chatMessages.length > 60) this.chatMessages.shift();
      this.collabSession.sendEvent({ type: 'chat', name: this.collabSession.myName, text, ts });
      this.renderCollabChatBox();
    };
    document.getElementById('collab-chat-send')?.addEventListener('click', send);
    document.getElementById('collab-chat-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') send();
    });
  }

  private joinCollabRoomDirect(code: string): void {
    const name = window.prompt('Enter your name to join the Shared Artboard:', getDeviceLabel());
    if (!name || !name.trim()) {
      this.showToast('Name is required to join');
      return;
    }
    setDeviceLabel(name.trim());
    this.showToast(`Joining open artboard ${code} as ${name.trim()}...`);
    this.connectToCollabRoom(code, async () => {
      const pw = window.prompt('This room is password-locked. Enter password:');
      return pw;
    });
  }

  private connectToCollabRoom(
    code: string,
    askPassword: () => Promise<string | null>,
    onDone?: () => void,
    onStatusMsg?: (msg: string) => void
  ): void {
    this.stopCollabSession();
    const session = new CollabSession({
      ...this.createCollabCallbacks(),
      onWelcome: async (snapshot: CollabSnapshot, myQuota: number, peers: CollabPeerInfo[]) => {
        this.stopAnimationPlayback();
        this.currentProjectId = `collab-${code}-${Date.now()}`;
        this.currentProjectTitle = snapshot.title || `Bersama ${code}`;
        this.collabMeta = {
          isShared: true,
          role: 'guest',
          roomCode: code,
          hasPassword: false,
          maxLayersPerGuest: myQuota,
          maxCollaborators: MAX_SAFE_COLLABORATORS
        };
        this.collabPeers = peers;
        this.layers = new LayerManager(this.logicalW, this.logicalH);
        this.layers.canvasMode = snapshot.canvasMode;
        this.layers.canvasWidth = snapshot.canvasWidth;
        this.layers.canvasHeight = snapshot.canvasHeight;
        this.layers.backgroundColor = snapshot.backgroundColor || '#ffffff';
        this.animationFps = snapshot.fps || 8;
        this.recordedStrokes = [];

        if (snapshot.canvasMode === 'sketch3d') {
          onDone?.();
          this.galleryScreenEl.classList.remove('open');
          void this.persistNow();
          this.openSketch3DWorkspace(true);
          this.updateCollabHud();
          return;
        }

        while (this.layers.layers.length < snapshot.layers.length) {
          this.layers.addLayer();
        }
        for (let i = 0; i < snapshot.layers.length; i++) {
          const sl = snapshot.layers[i];
          const target = this.layers.layers[i];
          target.name = sl.name;
          target.ownerId = sl.ownerId;
          target.ownerName = sl.ownerName;
          target.opacity = sl.opacity;
          target.visible = sl.visible;
          if (sl.dataUrl) {
            const img = new Image();
            await new Promise<void>((res) => {
              img.onload = () => res();
              img.onerror = () => res();
              img.src = sl.dataUrl!;
            });
            const tile = this.layers.createTileCanvas();
            tile.getContext('2d')?.drawImage(img, 0, 0);
            target.tiles.set('0,0', tile);
          }
        }
        const myLayerName = `${session.myName} L1`;
        this.layers.addLayer(myLayerName);
        const myLayer = this.layers.layers[this.layers.activeIndex];
        if (myLayer) {
          myLayer.ownerId = session.myId;
          myLayer.ownerName = session.myName;
        }
        session.myLayersUsed = 1;
        session.sendEvent({
          type: 'layer-add',
          name: myLayerName,
          ownerId: session.myId,
          ownerName: session.myName
        });

        if (snapshot.canvasMode !== 'infinity' && snapshot.canvasWidth > 0 && snapshot.canvasHeight > 0) {
          this.transform = this.fitArtboardTransform(snapshot.canvasWidth, snapshot.canvasHeight);
        } else {
          this.transform = { scale: 1, tx: 0, ty: 0 };
        }
        onDone?.();
        document.body.classList.remove('in-gallery');
        this.galleryScreenEl.classList.remove('open');
        this.applyStageTransform();
        this.compositeAll();
        this.updateTopBarState();
        this.renderAnimTimelineBar();
        this.updateCollabHud();
        void this.persistNow();
        this.showToast(`Joined room ${code} (Limit: ${myQuota} layers)`);
      },
      onError: (msg: string) => {
        onStatusMsg?.(msg);
        this.showToast(msg);
      }
    });
    this.collabSession = session;
    session.joinRoom(code, askPassword);
  }

  private openJoinCollabModal(prefillCode = '', needPwHint = false): void {
    const modal = document.getElementById('xfer-modal') as HTMLElement;
    if (!modal) return;
    modal.innerHTML = `
      <div class="xfer-card">
        <div class="xfer-header">
          <div>
            <div class="xfer-title">Join Shared Artboard</div>
            <div class="xfer-sub">Enter the room code from the host</div>
          </div>
          <button class="pc-round-btn" id="jc-close">${pcSvg('close', 15)}</button>
        </div>
        <div>
          <label class="nc-label">Your Name (Required)</label>
          <input type="text" id="jc-name" value="${getDeviceLabel()}" placeholder="Enter your name..." class="nc-input" />
        </div>
        <div>
          <label class="nc-label">Room Code (6 karakter)</label>
          <input type="text" id="jc-code" maxlength="6" value="${prefillCode}" placeholder="MISAL: A7K9P2" class="nc-input" style="text-transform:uppercase;letter-spacing:2px;font-weight:700" />
        </div>
        <div id="jc-pw-wrap" style="display:${needPwHint ? 'block' : 'none'}">
          <label class="nc-label">Password Ruang (Locked)</label>
          <input type="password" id="jc-pw" placeholder="Enter password..." class="nc-input" />
        </div>
        <div id="jc-status" style="font-size:12px;color:var(--pc-secondary-text)"></div>
        <button class="pc-pill-btn xfer-primary-btn" id="jc-connect" style="width:100%;justify-content:center;height:44px">
          ${pcSvg('users', 16)} Join Now
        </button>
      </div>
    `;
    modal.classList.add('open');
    const close = () => {
      modal.classList.remove('open');
      modal.innerHTML = '';
    };
    document.getElementById('jc-close')?.addEventListener('click', close);

    let pendingPwResolve: ((pw: string | null) => void) | null = null;
    document.getElementById('jc-connect')?.addEventListener('click', () => {
      const pwInput = document.getElementById('jc-pw') as HTMLInputElement;
      if (pendingPwResolve) {
        const res = pendingPwResolve;
        pendingPwResolve = null;
        res(pwInput?.value || '');
        return;
      }

      const nameVal = (document.getElementById('jc-name') as HTMLInputElement)?.value.trim();
      if (!nameVal) {
        this.showToast('Please enter your name first');
        return;
      }
      setDeviceLabel(nameVal);

      const code = normalizeTransferCode((document.getElementById('jc-code') as HTMLInputElement).value);
      if (code.length < 6) {
        this.showToast('Enter the 6-character room code');
        return;
      }
      const statusEl = document.getElementById('jc-status')!;
      statusEl.textContent = `Menghubungkan ke ${code}...`;

      this.connectToCollabRoom(
        code,
        async () => {
          const pwWrap = document.getElementById('jc-pw-wrap');
          const pwVal = pwInput?.value?.trim();
          if (pwVal) return pwVal;
          if (pwWrap) pwWrap.style.display = 'block';
          statusEl.textContent = 'Ruang terkunci. Masukkan password lalu tekan Join Now.';
          return await new Promise<string | null>((resolve) => {
            pendingPwResolve = resolve;
          });
        },
        close,
        (msg) => {
          statusEl.textContent = msg;
        }
      );
    });
  }

  private openRequestMoreLayersModal(): void {
    const quota = this.collabSession?.myLayerQuota ?? 2;
    const reqMax = window.prompt(
      `Your current limit is ${quota} layers.\nEnter the new max layer count to request from the Host:`,
      String(quota + 2)
    );
    if (!reqMax) return;
    const n = Math.max(quota + 1, Math.min(30, Number(reqMax) || quota + 1));
    this.collabSession?.requestMoreLayers(n);
    this.showToast(`Requested max ${n} layers from host`);
  }

  private openCollabManageModal(): void {
    if (!this.collabMeta || !this.collabSession) return;
    const isHost = this.collabSession.role === 'host';
    const peersHtml = this.collabPeers
      .map(
        (p) => `
        <div class="setting-row">
          <span>${p.name} ${p.role === 'host' ? '(Pembuat)' : ''}</span>
          <span style="color:var(--pc-secondary-text);font-size:12px">${p.role === 'host' ? '∞ layer' : `${p.layersUsed}/${p.layerQuota} layer`}</span>
        </div>`
      )
      .join('');

    const reqHtml = isHost && this.pendingQuotaRequests.length > 0
      ? this.pendingQuotaRequests
          .map(
            (r, idx) => `
            <div class="setting-row" style="gap:8px;flex-wrap:wrap">
              <span style="flex:1;min-width:140px"><b>${r.guestName}</b> minta maks <b>${r.requestedMax}</b> layer</span>
              <input type="number" id="req-max-${idx}" min="1" max="30" value="${r.requestedMax}" style="width:52px;padding:4px;border-radius:6px;border:1px solid var(--pc-capsule-edge);background:var(--pc-field);color:var(--pc-title)" />
              <button class="pc-action-btn" data-approve-req="${idx}">Izinkan</button>
              <button class="pc-pill-btn" data-deny-req="${idx}">Tolak</button>
            </div>`
          )
          .join('')
      : '';

    this.sheetPanelEl.innerHTML = `
      <div class="sheet-grabber"></div>
      <div class="sheet-header">
        <h3 class="sheet-title">Shared Artboard • ${this.collabMeta.roomCode}</h3>
        <button class="pc-round-btn" id="close-sheet">${pcSvg('check', 15)}</button>
      </div>
      <div class="pc-card-group">
        ${isHost ? `<div class="setting-row" style="gap:8px"><input type="text" id="collab-edit-title" value="${this.currentProjectTitle}" class="nc-input" style="flex:1;padding:6px 10px;font-size:13px" /><button class="pc-action-btn" id="btn-save-collab-title">${pcSvg('edit', 13)} Rename</button></div>` : `<div class="setting-row"><span>Artboard Name</span><b>${this.currentProjectTitle}</b></div>`}
        <div class="setting-row">
          <span>Room Code (${this.collabMeta.hasPassword ? 'Locked Password' : 'Open'})</span>
          <button class="pc-action-btn" id="btn-copy-room">${pcSvg('copy', 13)} Copy ${this.collabMeta.roomCode}</button>
        </div>
        <div class="setting-row">
          <span>Status</span>
          <span>${this.collabSession.getPeerCount()} / ${this.collabMeta.maxCollaborators} active</span>
        </div>
        ${!isHost ? `<div class="setting-row"><span>Your Layer Limit</span><button class="pc-pill-btn" id="btn-req-quota">Request More (${this.collabSession.myLayerQuota})</button></div>` : ''}
      </div>
      ${reqHtml ? `<div class="pc-card-group"><div style="font-size:12px;font-weight:700;padding:6px 0;color:var(--pc-accent)">Permintaan Izin Layer</div>${reqHtml}</div>` : ''}
      <div class="pc-card-group">${peersHtml || '<div class="setting-row"><span>Menunggu kolaborator...</span></div>'}</div>
    `;
    this.sheetBackdropEl.classList.add('open');
    this.getEl('close-sheet').addEventListener('click', () => this.closeSheet());
    document.getElementById('btn-save-collab-title')?.addEventListener('click', () => {
      const nextTitle = (document.getElementById('collab-edit-title') as HTMLInputElement)?.value.trim();
      if (!nextTitle) return;
      this.currentProjectTitle = nextTitle;
      this.collabSession?.sendEvent({ type: 'title-update', title: nextTitle });
      void this.persistNow();
      this.showToast(`Artboard name updated: ${nextTitle}`);
    });
    document.getElementById('btn-copy-room')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(this.collabMeta!.roomCode);
        this.showToast(`Code ${this.collabMeta!.roomCode} copied`);
      } catch {
        this.showToast(`Room code: ${this.collabMeta!.roomCode}`);
      }
    });
    document.getElementById('btn-req-quota')?.addEventListener('click', () => {
      this.closeSheet();
      this.openRequestMoreLayersModal();
    });
    this.sheetPanelEl.querySelectorAll<HTMLButtonElement>('[data-approve-req]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.approveReq);
        const req = this.pendingQuotaRequests[idx];
        if (!req) return;
        const val = Number((document.getElementById(`req-max-${idx}`) as HTMLInputElement)?.value) || req.requestedMax;
        this.collabSession?.resolveQuotaRequest(req.guestId, true, val);
        this.pendingQuotaRequests.splice(idx, 1);
        this.updateCollabHud();
        this.openCollabManageModal();
        this.showToast(`Granted ${val} layers to ${req.guestName}`);
      });
    });
    this.sheetPanelEl.querySelectorAll<HTMLButtonElement>('[data-deny-req]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.denyReq);
        const req = this.pendingQuotaRequests[idx];
        if (!req) return;
        this.collabSession?.resolveQuotaRequest(req.guestId, false, req.currentQuota);
        this.pendingQuotaRequests.splice(idx, 1);
        this.updateCollabHud();
        this.openCollabManageModal();
      });
    });
  }

  private closeSketch3DWorkspace(): void {
    const ws = document.getElementById('sketch3d-workspace');
    if (!ws) return;
    ws.classList.remove('open');
    ws.innerHTML = '';
  }
}
