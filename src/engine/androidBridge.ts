import { Capacitor, registerPlugin } from '@capacitor/core';

export interface SketchNativePluginApi {
  getDeviceCapabilities(): Promise<{
    nativeRustVersion: number;
    sdkInt: number;
    model: string;
    vaultDir: string;
    refreshRateHz: number;
  }>;
  setGestureExclusionRects(opts: {
    rects: Array<{ x: number; y: number; w: number; h: number }>;
  }): Promise<void>;
  hapticTick(opts?: { durationMs?: number; amplitude?: number }): Promise<void>;
  saveNativeProjectFile(opts: {
    fileName: string;
    base64: string;
  }): Promise<{ path: string; bytes: number }>;
  loadNativeProjectFile(opts: { fileName: string }): Promise<{ base64: string }>;
}

const SketchNative = registerPlugin<SketchNativePluginApi>('SketchNative');

export function isAndroidNative(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

export async function initAndroidNativeBridge(): Promise<void> {
  if (!isAndroidNative()) return;
  try {
    // Exclude left-edge Size/Opacity sliders from Android system edge-back swipe
    const updateExclusion = () => {
      const h = window.innerHeight || 900;
      void SketchNative.setGestureExclusionRects({
        rects: [
          { x: 0, y: Math.round(h * 0.2), w: 72, h: Math.round(h * 0.65) }
        ]
      }).catch(() => {});
    };
    updateExclusion();
    window.addEventListener('resize', updateExclusion);
  } catch {}
}

export function triggerNativeHaptic(durationMs = 10, amplitude = 55): void {
  if (!isAndroidNative()) return;
  void SketchNative.hapticTick({ durationMs, amplitude }).catch(() => {});
}

export async function saveBackupToAndroidVault(fileName: string, blob: Blob): Promise<string | null> {
  if (!isAndroidNative()) return null;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  const res = await SketchNative.saveNativeProjectFile({
    fileName,
    base64: btoa(binary)
  });
  return res.path;
}
