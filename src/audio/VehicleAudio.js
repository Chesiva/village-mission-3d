/* ------------------------------------------------------------------ *
 *  VehicleAudio.js
 *  Procedural Web Audio sounds (no external files):
 *    - Engine loop: filtered noise + oscillator whose pitch follows
 *      the car speed (idle ~40 Hz, ~100 km/h ~100 Hz).
 *    - Brake: short filtered noise burst while braking forward.
 *    - Door: low "thud" when the door opens/closes.
 *    - Horn: two-tone horn sweep.
 *  The AudioContext is created lazily and resumed on the first user
 *  gesture (pointerdown / keydown) so mobile browsers allow it.
 * ------------------------------------------------------------------ */

export class VehicleAudio {
  constructor() {
    this.enabled = false;
    this.ctx = null;
    this._engineSource = null;
    this._engineGain = null;
    this._engineFilter = null;
    this._engineOsc = null;
    this._oscGain = null;
    this._brakeSource = null;
    this._brakeGain = null;
    this._doorOsc = null;
    this._hornOsc = null;
    this._resumeBound = false;
  }

  /* ------------------------- lifecycle ------------------------- */

  setEnabled(on) {
    this.enabled = !!on;
    if (!this.enabled) this._stopEngine();
  }

  /** Must be called from a user gesture (first tap/keydown). */
  async resume() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
    }
    if (this.ctx.state === 'suspended') await this.ctx.resume();
  }

  /** Mobile browsers require a gesture before AudioContext runs. */
  initOnFirstGesture() {
    if (this._resumeBound) return;
    this._resumeBound = true;
    const bind = () => this.resume();
    window.addEventListener('pointerdown', bind, { once: true });
    window.addEventListener('keydown', bind, { once: true });
  }

  /* ------------------------- engine ------------------------- */

  setEngineSpeed(kmh) {
    // idle 40 Hz -> ~100 Hz at full speed
    this._enginePitchTarget = 40 + (Math.min(Math.max(kmh, 0), 100) / 100) * 60;
    if (this._engineOsc && this.ctx) {
      this._engineOsc.frequency.setTargetAtTime(this._enginePitchTarget, this.ctx.currentTime, 0.1);
    }
  }

  getEnginePitchTarget() {
    return this._enginePitchTarget ?? null;
  }

  setEngineActive(active) {
    if (!this.ctx) return;
    if (active) this._startEngine();
    else this._stopEngine();
  }

  _startEngine() {
    if (this._engineSource) return;
    const ctx = this.ctx;
    // filtered noise
    const len = ctx.sampleRate * 1; // 1 second of noise
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    noise.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 700;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    noise.connect(filter).connect(gain).connect(ctx.destination);
    // engine hum
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = 40;
    const oscGain = ctx.createGain();
    oscGain.gain.value = 0.05;
    osc.connect(oscGain).connect(ctx.destination);
    noise.start();
    osc.start();
    this._engineSource = noise;
    this._engineFilter = filter;
    this._engineOsc = osc;
    this._engineGain = gain;
    this._oscGain = oscGain;
    // fade in
    gain.gain.setTargetAtTime(0.18, ctx.currentTime, 0.3);
    oscGain.gain.setTargetAtTime(0.05, ctx.currentTime, 0.3);
  }

  _stopEngine() {
    if (!this._engineSource) return;
    const ctx = this.ctx;
    const g = this._engineGain;
    g.gain.setTargetAtTime(0, ctx.currentTime, 0.2);
    const og = this._oscGain;
    og.gain.setTargetAtTime(0, ctx.currentTime, 0.2);
    // sources stop after the fade
    setTimeout(() => {
      try { this._engineSource.stop(); this._engineOsc.stop(); } catch (_) {}
    }, 800);
    this._engineSource = null;
    this._engineOsc = null;
    this._engineGain = null;
    this._oscGain = null;
    this._enginePitchTarget = null;
  }

  /* ------------------------- brake ------------------------- */

  brake() {
    if (!this.ctx || !this.enabled) return;
    const ctx = this.ctx;
    const len = ctx.sampleRate * 0.25;
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 900;
    filter.Q.value = 1.2;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.5, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
    src.connect(filter).connect(gain).connect(ctx.destination);
    src.start();
    src.stop(ctx.currentTime + 0.26);
  }

  /* ------------------------- door thud ------------------------- */

  doorThud() {
    if (!this.ctx || !this.enabled) return;
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(110, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(45, ctx.currentTime + 0.18);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.35, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.2);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.22);
  }

  /* ------------------------- horn ------------------------- */

  horn() {
    if (!this.ctx || !this.enabled) return;
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(500, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(900, ctx.currentTime + 0.35);
    osc.frequency.exponentialRampToValueAtTime(500, ctx.currentTime + 0.7);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.2, ctx.currentTime + 0.05);
    gain.gain.setValueAtTime(0.2, ctx.currentTime + 0.6);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.75);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.8);
  }
}
