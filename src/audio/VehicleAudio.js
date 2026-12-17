/* ------------------------------------------------------------------ *
 *  VehicleAudio.js
 *  Real multi-RPM diesel engine sound (OpenGameArt domasx2 CC0 loops)
 *  + door thud, all mixed with the Web Audio API.
 *
 *  Engine RPM loops (0 = idle … 5 = high revs):
 *    engine_0.mp3  – idle / very low RPM (~900)
 *    engine_1_0.mp3 – low RPM (~1500)
 *    engine_2_0.mp3 – mid RPM (~2500)
 *    engine_3_0.mp3 – higher (~3300)
 *    engine_4_0.mp3 – high (~4000)
 *    engine_5_0.mp3 – red-line (~4200+)
 *
 *  Dynamic engine model:
 *   - 5-speed gearbox simulation computes an RPM value inside each gear, so
 *     every 1→2→3→4→5 upshift audibly drops RPM then climbs again.
 *   - Adjacent RPM loops crossfade smoothly; GAS applies an immediate +40%
 *     throttle load volume boost.
 *   - Low-pass filter opens from 650 Hz (idle) up to 4,500 Hz (high RPM + GAS)
 *     for a clear diesel growl change under acceleration.
 *   - Reverse uses only clean low-RPM idle/low loops; no procedural brake,
 *     tyre or reverse noise is generated, and playbackRate never drops below 0.7.
 * ------------------------------------------------------------------ */

const ENGINE_LOOPS = [
  { url: 'audio/engine_0.mp3' },   // idle zone
  { url: 'audio/engine_1_0.mp3' }, // low
  { url: 'audio/engine_2_0.mp3' }, // low-mid
  { url: 'audio/engine_3_0.mp3' }, // mid-high
  { url: 'audio/engine_4_0.mp3' }, // high
  { url: 'audio/engine_5_0.mp3' }, // red-line
];

// Loop mix centres in normalised RPM space (0 = idle, 1 = red-line).
const RPM_CENTERS = [0.04, 0.24, 0.43, 0.62, 0.81, 1.0];
// Gear speed bands (km/h) matching HiluxController.gear thresholds.
const GEAR_BANDS = [
  [0, 18],
  [18, 35],
  [35, 55],
  [55, 78],
  [78, 95],
];

const IDLE_FILTER_HZ = 650;
const HIGH_FILTER_HZ = 4500;
const MIN_IDLE_RPM = 0.06;
const MIN_PLAYBACK_RATE = 0.72; // hard floor; spec requires never below 0.7
const THROTTLE_VOLUME_BOOST = 0.4; // +40% immediate load boost on GAS
const BASE_ENGINE_GAIN = 0.62;

const clamp = (v, a, b) => Math.min(Math.max(v, a), b);

export class VehicleAudio {
  constructor() {
    this.enabled = false;
    this.ctx = null;
    this._resumeBound = false;
    this._loadPromise = null;
    this._loadError = null;
    this._loops = [];           // { buffer, source, filter, gain, share, rate, filterHz, isPlaying }
    this._masterGain = null;
    this._doorGain = null;
    this._skidGain = null;
    this._lastGearShift = -1;
    this._gearBlip = 0;
    this._kmh = 0;
    this._throttle = 0;
    this._braking = false;
    this._gear = 1;
    this._reversing = false;
    this._rpmNorm = 0;
    this._filterHz = IDLE_FILTER_HZ;
    this._loadBoost = 1;
    this._reverseRate = 0.8;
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
          // Clean low-pass engine filter: idle 650 Hz → high RPM 4,500 Hz.
          const filter = this.ctx.createBiquadFilter();
          filter.type = 'lowpass';
          filter.frequency.value = IDLE_FILTER_HZ;
          filter.Q.value = 0.7;

          const gain = this.ctx.createGain();
          gain.gain.value = 0;
          filter.connect(gain).connect(this._masterGain);

          const src = this.ctx.createBufferSource();
          src.buffer = buf;
          src.loop = true;
          src.playbackRate.value = 0.85; // clean start, always >= 0.7
          src.connect(filter);
          src.start(0);
          this._loops[i] = {
            buffer: buf,
            source: src,
            filter,
            gain,
            share: 0,
            rate: 0.85,
            filterHz: IDLE_FILTER_HZ,
            isPlaying: true,
          };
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
    let minRate = Infinity;
    for (const l of this._loops) {
      const rate = l?.source?.playbackRate?.value;
      if (Number.isFinite(rate) && rate < minRate) minRate = rate;
    }
    return {
      loaded,
      total: ENGINE_LOOPS.length,
      ctxState,
      masterGain,
      err,
      filterHz: Math.round(this._filterHz ?? IDLE_FILTER_HZ),
      throttleBoost: this._loadBoost ?? 1,
      rpmNorm: this._rpmNorm ?? 0,
      reversing: !!this._reversing,
      gear: this._gear,
      minPlaybackRate: Number.isFinite(minRate) ? minRate : null,
    };
  }

  /* ------------------------- gear + RPM ------------------------- */

  /**
   * Drive the engine sound from the controller every frame.
   * @param {number} kmh   current speed magnitude in km/h (0..95)
   * @param {number} throttle 0..1
   * @param {boolean} braking
   * @param {number|string} gear  'R' | 'N' | 1..5
   */
  setEngine(kmh, throttle, braking, gear) {
    this._kmh = Math.max(0, Number(kmh) || 0);
    this._throttle = clamp(Number(throttle) || 0, 0, 1);
    this._braking = !!braking;
    this._gear = gear;

    const isReverse = typeof gear === 'string' && gear.toUpperCase() === 'R';
    this._reversing = isReverse;

    const numericGear = typeof gear === 'number' ? gear : Number(gear);
    if (!isReverse && Number.isFinite(numericGear) && numericGear >= 1 && numericGear <= 5) {
      // Both upshifts and downshifts get a short RPM dip (vroom → vroom).
      if (this._lastGearShift >= 0 && numericGear !== this._lastGearShift) {
        this._gearBlip = 1.0;
      }
      this._lastGearShift = numericGear;
    } else if (isReverse || gear === 'N') {
      this._lastGearShift = -1;
    }

    this._applyLevels();
  }

  /** Decay the gear-shift "blip" envelope (called every frame). */
  update(dt) {
    if (this._gearBlip > 0) {
      this._gearBlip = Math.max(0, this._gearBlip - dt / 0.42);
      this._applyLevels();
    }
  }

  /* ------------------------- door SFX --------------------------- */

  doorThud() {
    if (!this.ctx || !this.enabled) return;
    const ctx = this.ctx;
    // short filtered low-frequency thump (door only; never engine/brake noise)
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

  /**
   * Brake/tyre skid noise was removed completely: holding BRAKE / REV must
   * only hear the clean engine loops, never procedural noise or distortion.
   * Kept as a harmless no-op for backwards compatibility with callers/tests.
   */
  brakeSkid() {
    // intentionally silent
  }

  /* ------------------------- internals ------------------------- */

  _computeEngineState() {
    // Reverse: clean low-RPM engine only (idle + low loops), filter stays low.
    if (this._reversing) {
      const reverseNorm = clamp(this._kmh / 25, 0, 1);
      const weights = [0, 0, 0, 0, 0, 0];
      const lowShare = 0.6 * reverseNorm;
      weights[0] = 1 - lowShare;
      weights[1] = lowShare;
      const rate = clamp(0.78 + 0.25 * reverseNorm, MIN_PLAYBACK_RATE, 1.08);
      return {
        reverse: true,
        reverseNorm,
        rpmNorm: 0.08 + 0.24 * reverseNorm,
        filterHz: IDLE_FILTER_HZ + reverseNorm * 420, // 650 → 1070 Hz, clean
        weights,
        rate,
        loadBoost: 1,
      };
    }

    const gearNum = typeof this._gear === 'number'
      ? this._gear
      : (Number.isFinite(Number(this._gear)) ? Number(this._gear) : 0);

    let rpmNorm;
    if (this._kmh < 1) {
      // Idle at rest; a little launch revs when GAS is pressed at standstill.
      rpmNorm = MIN_IDLE_RPM + 0.22 * this._throttle;
    } else {
      const g = clamp(gearNum >= 1 && gearNum <= 5 ? gearNum : 1, 1, 5);
      const [lo, hi] = GEAR_BANDS[g - 1];
      const pos = clamp((this._kmh - lo) / Math.max(1e-3, hi - lo), 0, 1);
      // Every gear starts low after its upshift and climbs through the band.
      rpmNorm = 0.20 + 0.72 * pos + 0.08 * this._throttle;
      rpmNorm = clamp(rpmNorm, 0, 1);
    }

    // Crossfade between the two adjacent RPM loop centres.
    const weights = [0, 0, 0, 0, 0, 0];
    if (rpmNorm <= RPM_CENTERS[0]) {
      weights[0] = 1;
    } else if (rpmNorm >= RPM_CENTERS[RPM_CENTERS.length - 1]) {
      weights[RPM_CENTERS.length - 1] = 1;
    } else {
      for (let i = 0; i < RPM_CENTERS.length - 1; i++) {
        const a = RPM_CENTERS[i];
        const b = RPM_CENTERS[i + 1];
        if (rpmNorm >= a && rpmNorm <= b) {
          const t = (rpmNorm - a) / (b - a);
          weights[i] = 1 - t;
          weights[i + 1] = t;
          break;
        }
      }
    }

    // Idle = 650 Hz exactly; under GAS + high RPM opens up to 4,500 Hz.
    const rpmOpen = clamp((rpmNorm - MIN_IDLE_RPM) / (1 - MIN_IDLE_RPM), 0, 1);
    const openness = clamp(0.45 * this._throttle + 0.55 * rpmOpen, 0, 1);
    const filterHz = IDLE_FILTER_HZ + Math.pow(openness, 1.15) * (HIGH_FILTER_HZ - IDLE_FILTER_HZ);

    // Immediate +40% throttle load volume boost on GAS.
    const loadBoost = 1 + THROTTLE_VOLUME_BOOST * this._throttle;
    // Clean pitch movement with RPM; hard floor stays above 0.7.
    const rate = clamp(0.82 + 0.45 * rpmNorm, MIN_PLAYBACK_RATE, 1.35);

    return { reverse: false, rpmNorm, filterHz, weights, rate, loadBoost };
  }

  _applyLevels() {
    const state = this._computeEngineState();
    this._rpmNorm = state.rpmNorm;
    this._filterHz = state.filterHz;
    this._loadBoost = state.loadBoost;
    this._reverseRate = state.rate;

    if (!this.ctx || !this._loops.length) return;

    const now = this.ctx.currentTime;
    const blip = this._gearBlip ?? 0;
    const dip = 1 - 0.38 * blip; // brief dip on each gear shift

    this._loops.forEach((l, i) => {
      const weight = state.weights[i] || 0;
      const target = weight * BASE_ENGINE_GAIN * state.loadBoost * dip;
      if (Math.abs(target - l.share) > 0.004) {
        l.share = target;
        l.gain.gain.setTargetAtTime(target, now, 0.07);
      }

      const rateTarget = Math.max(MIN_PLAYBACK_RATE, state.rate);
      if (Math.abs(rateTarget - l.rate) > 0.004) {
        l.rate = rateTarget;
        l.source.playbackRate.setTargetAtTime(rateTarget, now, 0.05);
      }

      const filterTarget = Math.max(300, state.filterHz);
      if (Math.abs(filterTarget - l.filterHz) > 8) {
        l.filterHz = filterTarget;
        l.filter.frequency.setTargetAtTime(filterTarget, now, 0.045);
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
