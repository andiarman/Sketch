export interface StylusTiltResult {
  azimuthRad: number;
  altitudeRad: number;
  tiltFactor: number; // 0 (vertical) .. 1 (flat)
}

const DEADZONE_TAN_SQ = Math.tan((4 * Math.PI) / 180) ** 2;

/**
 * Converts browser tiltX/tiltY (-90..+90 deg) into spherical azimuth & altitude
 * with a 4-degree deadzone near vertical to eliminate gimbal jitter.
 */
export function computeStylusTilt(
  tiltXDeg: number | undefined,
  tiltYDeg: number | undefined,
  prevAzimuthRad: number
): StylusTiltResult {
  const tx = ((tiltXDeg ?? 0) * Math.PI) / 180;
  const ty = ((tiltYDeg ?? 0) * Math.PI) / 180;
  const tanX = Math.tan(Math.max(-1.48, Math.min(1.48, tx)));
  const tanY = Math.tan(Math.max(-1.48, Math.min(1.48, ty)));
  const magSq = tanX * tanX + tanY * tanY;

  if (magSq < DEADZONE_TAN_SQ) {
    return {
      azimuthRad: prevAzimuthRad,
      altitudeRad: Math.PI * 0.5,
      tiltFactor: 0
    };
  }

  const azimuthRad = Math.atan2(tanY, tanX);
  const altitudeRad = Math.atan(1 / Math.sqrt(magSq));
  const tiltFactor = Math.max(0, Math.min(1, 1 - altitudeRad / (Math.PI * 0.5)));
  return { azimuthRad, altitudeRad, tiltFactor };
}

export interface DesktopInputCallbacks {
  onSelectBrush: () => void;
  onSelectEraser: () => void;
  onAdjustBrushSize: (deltaFactor: number) => void;
  onUndo: () => void;
  onRedo: () => void;
  onSpacePanChange: (active: boolean) => void;
  onHoverMove: (clientX: number, clientY: number, tiltFactor: number, azimuthRad: number) => void;
  onHoverLeave: () => void;
  isModalOpen: () => boolean;
}

export class DesktopInputController {
  private spacePanActive = false;
  private lastAzimuthRad = 0.66;
  private cb: DesktopInputCallbacks;

  constructor(callbacks: DesktopInputCallbacks) {
    this.cb = callbacks;
  }

  public isSpacePanning(): boolean {
    return this.spacePanActive;
  }

  public attach(viewportEl: HTMLElement): () => void {
    const onKeyDown = (e: KeyboardEvent) => {
      if (this.cb.isModalOpen()) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        this.spacePanActive = true;
        this.cb.onSpacePanChange(true);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) this.cb.onRedo();
        else this.cb.onUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        this.cb.onRedo();
        return;
      }
      if (e.key === 'b' || e.key === 'B') {
        this.cb.onSelectBrush();
      } else if (e.key === 'e' || e.key === 'E') {
        this.cb.onSelectEraser();
      } else if (e.key === '[') {
        this.cb.onAdjustBrushSize(0.9);
      } else if (e.key === ']') {
        this.cb.onAdjustBrushSize(1.1);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' && this.spacePanActive) {
        this.spacePanActive = false;
        this.cb.onSpacePanChange(false);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.buttons !== 0 || e.pointerType === 'touch') return;
      const tilt = computeStylusTilt(e.tiltX, e.tiltY, this.lastAzimuthRad);
      this.lastAzimuthRad = tilt.azimuthRad;
      this.cb.onHoverMove(e.clientX, e.clientY, tilt.tiltFactor, tilt.azimuthRad);
    };

    const onPointerLeave = () => {
      this.cb.onHoverLeave();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    viewportEl.addEventListener('pointermove', onPointerMove);
    viewportEl.addEventListener('pointerleave', onPointerLeave);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      viewportEl.removeEventListener('pointermove', onPointerMove);
      viewportEl.removeEventListener('pointerleave', onPointerLeave);
    };
  }
}
