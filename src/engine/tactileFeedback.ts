import { isAndroidNative, triggerNativeHaptic } from './androidBridge';
import type { BrushEngineKind } from './types';

interface EngineAcousticProfile {
  freqBase: number;
  freqVelScale: number;
  q: number;
  gainMax: number;
  hapticStepPx: number;
}

const PROFILES: Record<BrushEngineKind, EngineAcousticProfile> = {
  pencil: { freqBase: 2100, freqVelScale: 900, q: 1.8, gainMax: 0.045, hapticStepPx: 32 },
  charcoal: { freqBase: 820, freqVelScale: 520, q: 1.2, gainMax: 0.055, hapticStepPx: 24 },
  pastel: { freqBase: 980, freqVelScale: 580, q: 1.3, gainMax: 0.05, hapticStepPx: 26 },
  ink: { freqBase: 1450, freqVelScale: 450, q: 2.4, gainMax: 0.022, hapticStepPx: 0 },
  sumie: { freqBase: 1150, freqVelScale: 500, q: 1.7, gainMax: 0.032, hapticStepPx: 42 },
  marker: { freqBase: 1650, freqVelScale: 420, q: 2.2, gainMax: 0.024, hapticStepPx: 0 },
  watercolor: { freqBase: 580, freqVelScale: 320, q: 1.1, gainMax: 0.028, hapticStepPx: 0 },
  gouache: { freqBase: 680, freqVelScale: 360, q: 1.2, gainMax: 0.03, hapticStepPx: 0 },
  oil: { freqBase: 740, freqVelScale: 380, q: 1.3, gainMax: 0.034, hapticStepPx: 48 },
  spray: { freqBase: 3100, freqVelScale: 700, q: 0.9, gainMax: 0.035, hapticStepPx: 0 }
};

/**
 * 2026 Multimodal Tactile Brush Feedback:
 * - Procedural Web Audio API paper/bristle friction synthesis (0 KB repo asset)
 * - Distance-throttled micro-haptics for textured media on touch screens
 */
export class TactileBrushFeedback {
  private ctx: AudioContext | null = null;
  private noiseSource: AudioBufferSourceNode | null = null;
  private filter: BiquadFilterNode | null = null;
  private gain: GainNode | null = null;
  private enabled = true;
  private hapticDistAccum = 0;
  private lastHapticAt = 0;

  constructor() {
    try {
      const saved = localStorage.getItem('sketch_tactile_feedback');
      if (saved === '0') this.enabled = false;
    } catch {}
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    try {
      localStorage.setItem('sketch_tactile_feedback', on ? '1' : '0');
    } catch {}
    if (!on && this.gain && this.ctx) {
      this.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.02);
    }
  }

  private ensureAudio(): boolean {
    if (!this.enabled || typeof AudioContext === 'undefined') return false;
    try {
      if (!this.ctx) {
        this.ctx = new AudioContext();
        const sampleRate = this.ctx.sampleRate;
        const len = Math.floor(sampleRate * 1.5);
        const buf = this.ctx.createBuffer(1, len, sampleRate);
        const data = buf.getChannelData(0);
        // Pink-ish noise for warm organic paper cellulose texture
        let b0 = 0;
        let b1 = 0;
        let b2 = 0;
        for (let i = 0; i < len; i++) {
          const white = Math.random() * 2 - 1;
          b0 = 0.99765 * b0 + white * 0.099046;
          b1 = 0.963 * b1 + white * 0.2965164;
          b2 = 0.57 * b2 + white * 1.0526913;
          data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.12;
        }

        this.noiseSource = this.ctx.createBufferSource();
        this.noiseSource.buffer = buf;
        this.noiseSource.loop = true;

        this.filter = this.ctx.createBiquadFilter();
        this.filter.type = 'bandpass';
        this.filter.frequency.value = 1600;
        this.filter.Q.value = 1.6;

        this.gain = this.ctx.createGain();
        this.gain.gain.value = 0;

        this.noiseSource.connect(this.filter);
        this.filter.connect(this.gain);
        this.gain.connect(this.ctx.destination);
        this.noiseSource.start();
      }
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return true;
    } catch {
      return false;
    }
  }

  onContact(pointerType: string): void {
    this.hapticDistAccum = 0;
    if (!this.enabled) return;
    this.ensureAudio();
    try {
      if (pointerType === 'touch') {
        if (isAndroidNative()) triggerNativeHaptic(8, 55);
        else if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(4);
      }
    } catch {}
  }

  onMove(
    engine: BrushEngineKind,
    velocityPxMs: number,
    pressure: number,
    stepDistPx: number,
    pointerType: string
  ): void {
    if (!this.enabled) return;
    const profile = PROFILES[engine] ?? PROFILES.ink;

    if (this.ensureAudio() && this.ctx && this.filter && this.gain) {
      const normV = Math.max(0, Math.min(1, velocityPxMs / 2.2));
      const normP = Math.max(0.1, Math.min(1, pressure));
      const targetFreq = profile.freqBase + normV * profile.freqVelScale;
      // Silent when stationary (normV < 0.03), expressive when gliding across paper
      const targetGain = normV < 0.03 ? 0 : profile.gainMax * Math.pow(normV, 0.72) * (0.45 + normP * 0.55);

      const now = this.ctx.currentTime;
      this.filter.Q.setTargetAtTime(profile.q, now, 0.03);
      this.filter.frequency.setTargetAtTime(targetFreq, now, 0.02);
      this.gain.gain.setTargetAtTime(targetGain, now, 0.025);
    }

    if (profile.hapticStepPx > 0 && pointerType === 'touch') {
      this.hapticDistAccum += stepDistPx;
      const nowMs = performance.now();
      if (this.hapticDistAccum >= profile.hapticStepPx && nowMs - this.lastHapticAt >= 45) {
        this.hapticDistAccum = 0;
        this.lastHapticAt = nowMs;
        try {
          if (isAndroidNative()) triggerNativeHaptic(6, 40);
          else if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(2);
        } catch {}
      }
    }
  }

  onRelease(exitVelocityPxMs: number, pointerType: string): void {
    if (this.gain && this.ctx) {
      this.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.025);
    }
    if (!this.enabled) return;
    if (pointerType === 'touch' && exitVelocityPxMs > 0.65) {
      try {
        if (typeof navigator !== 'undefined' && navigator.vibrate) {
          navigator.vibrate(3);
        }
      } catch {}
    }
  }
}
