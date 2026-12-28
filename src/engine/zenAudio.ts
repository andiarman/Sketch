/**
 * Synth Ambient Zen berbasis Web Audio API (0 KB file audio di repo GitHub).
 * Volume otomatis naik saat menggambar dan mengecil saat diam.
 */
export class ZenAmbientSynth {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private oscs: OscillatorNode[] = [];
  private enabled = false;
  private idleSuspendTimer: number | null = null;

  toggle(on: boolean): void {
    this.enabled = on;
    if (this.idleSuspendTimer !== null) {
      window.clearTimeout(this.idleSuspendTimer);
      this.idleSuspendTimer = null;
    }
    if (on) {
      if (!this.ctx) {
        this.ctx = new AudioContext();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = 0.03;
        this.masterGain.connect(this.ctx.destination);

        // Akor pentatonik lembut (C4, G4, D5)
        const freqs = [261.63, 392.0, 587.33];
        for (const f of freqs) {
          const osc = this.ctx.createOscillator();
          const oscGain = this.ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = f;
          oscGain.gain.value = 0.12;
          osc.connect(oscGain);
          oscGain.connect(this.masterGain);
          osc.start();
          this.oscs.push(osc);
        }
      }
      this.setActivity(false);
    } else if (this.ctx && this.ctx.state === 'running') {
      void this.ctx.suspend();
    }
  }

  setActivity(isDrawing: boolean): void {
    if (!this.enabled || !this.masterGain || !this.ctx) return;
    if (this.idleSuspendTimer !== null) {
      window.clearTimeout(this.idleSuspendTimer);
      this.idleSuspendTimer = null;
    }
    if (isDrawing) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      this.masterGain.gain.setTargetAtTime(0.18, this.ctx.currentTime, 0.25);
    } else {
      this.masterGain.gain.setTargetAtTime(0.03, this.ctx.currentTime, 0.25);
      // Suspend AudioContext after 3s idle to save battery and release audio focus
      this.idleSuspendTimer = window.setTimeout(() => {
        if (this.enabled && this.ctx && this.ctx.state === 'running') {
          void this.ctx.suspend();
        }
      }, 3000);
    }
  }
}
