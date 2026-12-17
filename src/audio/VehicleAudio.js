/* ------------------------------------------------------------------ *
 *  VehicleAudio.js
 *  Real multi-RPM diesel engine sound (OpenGameArt domasx2 CC0 loops)
 *  + door thud / brake skid, all mixed with the Web Audio API.
 *
 *  Engine RPM loops (0 = idle … 5 = high revs):
 *    engine_0.mp3  – idle / very low RPM (~900)
 *    engine_1_0.mp3 – low RPM (~1500)
 *    engine_2_0.mp3 – mid RPM (~2500)
 *    engine_3_0.mp3 – higher (~3300)
 *    engine_4_0.mp3 – high (~4000)
 *    engine_5_0.mp3 – red-line (~4200+)
 *
 *  A 5-speed gearbox simulation picks which 2–3 loops to crossfade
 *  based on car speed and throttle, with a brief down-blip on every
 *  gear change (RPM drops then rises again – "Vrooom, vr-ROOOM").
 * ------------------------------------------------------------------ */

const ENGINE_LOOPS = [
  { url: 'audio/engine_0.mp3',  low: 0,   high: 3   },  // idle zone
  { url: 'audio/engine_1_0.mp3', low: 2,   high: 12  },  // 1st gear
  { url: 'audio/engine_2_0.mp3', low: 10,  high: 28  },  // 2nd gear
  { url: 'audio/engine_3_0.mp3', low: 24,  high: 50  },  // 3rd gear
  { url: 'audio/engine_4_0.mp3', low: 44,  high: 78  },  // 4th gear
  { url: 'audio/engine_5_0.mp3', low: 70,  high: 100 },  // 5th gear
];

export class VehicleAudio {
  constructor() {
    this.enabled = false;
    this.ctx = null;
    this._resumeBound = false;
    this._loadPromise = null;
    this._loadError = null;
    this._loops = [];           // { buffer, source, filter, gain, share, isPlaying }
    this._masterGain = null;
    this._doorGain = null;
    this._skidGain = null;
    this._lastGearShift = -1;
    this._gearBlip = 0;
    this._kmh = 0;
    this._throttle = 0;
    this._braking = false;
    this._gear = 1;
  }

  /* ------------------------- lifecycle ------------------------- */

  setEnabled(on) {
    this.enabled = !!on;
    if (this.ctx && this._masterGain) {
      this._masterGain.gain.setTargetAtTime(this.enabled ? 1 : 0, this.ctx.currentTime, 0.2);
    }
  }

  /** Must be called from a user gesture. Safe to call again after any failure. */
  async resume() {
    // touchstart + pointerdown + click can all belong to one mobile tap.
    // Share one in-flight attempt instead of creating duplicate contexts/loops.
    if (this._resumePromise) return this._resumePromise;
    this._resumePromise = this._resumeInternal();
    try {
      await this._resumePromise;
    } finally {
      this._resumePromise = null;
    }
  }

  async _resumeInternal() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) throw new Error('Web Audio API not supported');
      this.ctx = new AC();
      this._masterGain = this.ctx.createGain();
      this._masterGain.gain.value = this.enabled ? 1 : 0;
      this._masterGain.connect(this.ctx.destination);
    }

    // On mobile this await must happen inside the user-gesture call stack,
    // before any looping BufferSource is started.
    if (this.ctx.state === 'suspended') await this.ctx.resume();

    if (!this._loadPromise) {
      const base = import.meta.env.BASE_URL;
      this._loadPromise = (async () => {
        // Fetch/decode everything first. If one file fails there are no
        // half-created sources, so the next gesture can retry cleanly.
        const buffers = await Promise.all(
          ENGINE_LOOPS.map((def) => this._fetchAudioBuffer(base + def.url))
        );
        buffers.forEach((buf, i) => {
          const filter = this.ctx.createBiquadFilter();
          filter.type = 'lowpass';
          filter.frequency.value = 3200;
          const gain = this.ctx.createGain();
          gain.gain.value = 0;
          filter.connect(gain).connect(this._masterGain);

          const src = this.ctx.createBufferSource();
          src.buffer = buf;
          src.loop = true;
          src.connect(filter);
          src.start(0);
          this._loops[i] = { buffer: buf, source: src, filter, gain, share: 0, isPlaying: true };
        });
        this._loadError = null;
      })();
    }

    try {
      await this._loadPromise;
      if (this.enabled) this._applyLevels();
    } catch (error) {
      this._loadError = error;
      this._loadPromise = null; // allow the next gesture to retry
      throw error;
    }
  }

  /** Mobile browsers require a gesture before AudioContext runs. */
  initOnFirstGesture() {
    if (this._resumeBound) return;
    this._resumeBound = true;
    const bind = () => {
      // Always consume the rejection: a missing/blocked audio file must not
      // become an unhandled rejection or interrupt the driving/render loop.
      this.resume().catch((error) => {
        this._loadError = error;
        console.warn('[VehicleAudio] audio unlock/load failed:', error?.message || error);
      });
    };
    window.addEventListener('pointerdown', bind, { passive: true });
    window.addEventListener('touchstart', bind, { passive: true });
    window.addEventListener('click', bind, { passive: true });
    window.addEventListener('keydown', bind);
  }

  /** Get debug info for on-screen display. */
  getDebugInfo() {
    const loaded = this._loops.filter(l => l?.buffer).length;
    const ctxState = this.ctx ? this.ctx.state : 'none';
    const masterGain = this._masterGain ? this._masterGain.gain.value : 0;
    const err = this._loadError ? this._loadError.message : 'none';
    return { loaded, total: ENGINE_LOOPS.length, ctxState, masterGain, err };
  }

  /* ------------------------- gear + RPM ------------------------- */

  /**
   * Drive the engine sound from the controller every frame.
   * @param {number} kmh   current speed in km/h (0..100)
   * @param {number} throttle 0..1
   * @param {boolean} braking
   * @param {number} gear 1..5 (simulated)
   */
  setEngine(kmh, throttle, braking, gear) {
    this._kmh = kmh;
    this._throttle = throttle;
    this._braking = braking;
    this._gear = gear;

    // Detect a downshift (gear decrease) → brief dip-and-rise blip
    if (this._lastGearShift >= 0 && gear < this._lastGearShift && kmh > 5) {
      this._gearBlip = 1.0; // will decay over ~0.6 s
    }
    this._lastGearShift = gear;

    this._applyLevels();
  }

  /** Decay the gear-shift "blip" envelope (called every frame). */
  update(dt) {
    if (this._gearBlip > 0) {
      this._gearBlip = Math.max(0, this._gearBlip - dt / 0.6);
      this._applyLevels();
    }
  }

  /* ------------------------- door + brake SFX ------------------ */

  doorThud() {
    if (!this.ctx || !this.enabled) return;
    const ctx = this.ctx;
    // short filtered low-frequency thump
    const len = Math.floor(ctx.sampleRate * 0.25);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const t = i / len;
      d[i] = (Math.random() * 2 - 1) * Math.exp(-t * 22) * 0.6;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 400;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.5, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.22);
    src.connect(filter).connect(gain).connect(ctx.destination);
    src.start();
    src.stop(ctx.currentTime + 0.25);
  }

  brakeSkid() {
    if (!this.ctx || !this.enabled) return;
    const ctx = this.ctx;
    // band-passed noise sweep – tyre skid on hard braking
    const len = Math.floor(ctx.sampleRate * 0.35);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1800;
    filter.Q.value = 2.0;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.28, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.33);
    src.connect(filter).connect(gain).connect(ctx.destination);
    src.start();
    src.stop(ctx.currentTime + 0.36);
  }

  /* ------------------------- internals ------------------------- */

  _applyLevels() {
    if (!this.ctx || !this._loops.length) return;
    const kmh = this._kmh ?? 0;
    const throttle = this._throttle ?? 0;
    const braking = this._braking ?? false;
    const blip = this._gearBlip ?? 0;

    // Pick the two most relevant loops based on speed + throttle
    let primary = 0, secondary = 0;
    let primaryW = 0, secondaryW = 0;

    for (let i = 0; i < ENGINE_LOOPS.length; i++) {
      const { low, high } = ENGINE_LOOPS[i];
      // Weight: 1 inside [low, high], 0 outside, smooth ramp in/out
      let w = 0;
      if (kmh >= low && kmh <= high) w = 1;
      else if (kmh < low && kmh > low - 6) w = 1 - (low - kmh) / 6;
      else if (kmh > high && kmh < high + 6) w = 1 - (kmh - high) / 6;

      // Throttle lifts higher-RPM loops (more aggressive revs)
      if (throttle > 0.2) w *= (1 + throttle * 0.4);
      // Braking suppresses top-end
      if (braking) w *= 0.6;

      if (w > primaryW) {
        secondaryW = primaryW; secondary = primary;
        primaryW = w; primary = i;
      } else if (w > secondaryW) {
        secondaryW = w; secondary = i;
      }
    }

    // Normalize so primary + secondary ≈ 1
    const sum = primaryW + secondaryW || 1;
    const pShare = primaryW / sum;
    const sShare = secondaryW / sum;

    // Gear blip: dip the level briefly then recover (Vrooom vr-ROOOM)
    const dip = 1 - blip * 0.45;

    const now = this.ctx.currentTime;
    this._loops.forEach((l, i) => {
      let target = 0;
      if (i === primary) target = pShare * dip;
      else if (i === secondary) target = sShare * dip;
      if (i === primary) target = Math.max(target, 0.55 * dip); // keep primary prominent
      const cur = l.share;
      l.share = target;
      if (Math.abs(target - cur) > 0.02) {
        l.gain.gain.setTargetAtTime(target, now, 0.12);
      }
    });
  }

  async _fetchAudioBuffer(url) {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`Failed to fetch ${url}: ${resp.status}`);
    const arr = await resp.arrayBuffer();
    return await this.ctx.decodeAudioData(arr);
  }
}
