/* ------------------------------------------------------------------ *
 *  VehicleAudio.js
 *  Real multi-RPM diesel engine sound (OpenGameArt domasx2 CC0 loops)
 *  + door thud, all mixed with the Web Audio API.
 *
 *  Mobile-safe startup flow:
 *   1. Any pointerdown / touchstart / touchend / click / keydown calls
 *      resume() synchronously:
 *        - creates AudioContext immediately (inside the gesture stack)
 *        - calls audioCtx.resume() immediately (not awaited)
 *        - starts fetching/decoding the 6 MP3s immediately
 *   2. Each decoded buffer creates a looping AudioBufferSourceNode at once,
 *      so download completion automatically starts playback — there is no
 *      "loaded but never started" race and no waiting for ctx.resume().
 *   3. If some files fail, the successful loops still play and the next
 *      gesture retries the missing files; the error is shown in Err:.
 *
 *  Engine loops (0 = idle … 5 = high RPM):
 *    engine_0.mp3  – idle / very low RPM (~900)
 *    engine_1_0.mp3 – low RPM (~1500)
 *    engine_2_0.mp3 – mid RPM (~2500)
 *    engine_3_0.mp3 – higher (~3300)
 *    engine_4_0.mp3 – high (~4000)
 *    engine_5_0.mp3 – red-line (~4200+)
 *
 *  Dynamic engine model:
 *   - 5-speed gearbox RPM simulation; every upshift drops RPM then climbs.
 *   - Adjacent RPM loops crossfade; active loop gains stay within 0.35–0.85.
 *   - GAS applies an immediate ×1.4 (+40%) throttle load volume boost.
 *   - Low-pass filter opens from 700 Hz (idle) up to 4,500 Hz (high RPM+GAS).
 *   - Reverse uses only clean low-RPM idle/low loops; no brake/tyre/reverse
 *     procedural noise; playbackRate never goes below 0.7.
 * ------------------------------------------------------------------ */

const ENGINE_LOOPS = [
  { url: 'audio/engine_0.mp3' },   // idle zone
  { url: 'audio/engine_1_0.mp3' }, // low
  { url: 'audio/engine_2_0.mp3' }, // low-mid
  { url: 'audio/engine_3_0.mp3' }, // mid-high
  { url: 'audio/engine_4_0.mp3' }, // high
  { url: 'audio/engine_5_0.mp3' }, // red-line
];

const LOOP_COUNT = ENGINE_LOOPS.length;
// Loop mix centres in normalised RPM space (0 = idle, 1 = red-line).
const RPM_CENTERS = [0.06, 0.24, 0.43, 0.62, 0.81, 1.0];
// Gear speed bands (km/h) matching HiluxController.gear thresholds.
const GEAR_BANDS = [
  [0, 18],
  [18, 35],
  [35, 55],
  [55, 78],
  [78, 95],
];

const IDLE_FILTER_HZ = 700;
const HIGH_FILTER_HZ = 4500;
const MIN_IDLE_RPM = 0.06;
const MIN_PLAYBACK_RATE = 0.72; // hard floor; spec requires never below 0.7
const THROTTLE_VOLUME_BOOST = 0.4; // +40% immediate load boost on GAS

// Every active loop's audible gain is clamped to this range:
//   idle:   0.35 … 0.55
//   GAS:    0.49 … 0.77  (+40% boost, still inside 0.35 … 0.85)
// Inactive loops fade to 0 so unused RPM bands stay clean/silent.
const ACTIVE_GAIN_MIN = 0.35;
const ACTIVE_GAIN_MAX = 0.85;
const ACTIVE_GAIN_SPAN = 0.20; // weight 0..1 → base 0.35..0.55

const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
const errorText = (error) => {
  if (!error) return 'none';
  if (typeof error === 'string') return error;
  return error.message || String(error);
};

export class VehicleAudio {
  constructor() {
    this.enabled = false;
    this.ctx = null;
    this._resumeBound = false;
    this._loadPromise = null;
    this._allLoaded = false;
    this._loadRetryAt = 0;
    this._loadError = null;
    this._loopErrors = new Array(LOOP_COUNT).fill(null);
    this._runtimeError = null;
    this._runtimeErrorKind = null;
    this._loops = new Array(LOOP_COUNT).fill(null);
    this._masterGain = null;
    this._lastGearShift = -1;
    this._gearBlip = 0;
    this._kmh = 0;
    this._throttle = 0;
    this._braking = false;
    this._gear = 'N';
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
      const now = this.ctx.currentTime;
      const target = this.enabled ? 1 : 0;
      if (this.ctx.state === 'running') {
        this._masterGain.gain.setTargetAtTime(target, now, 0.05);
      } else {
        this._masterGain.gain.value = target;
      }
    }
  }

  /**
   * Synchronously creates AudioContext + calls resume() + starts loading.
   * MUST be called from a real user gesture event handler.
   * Returns a Promise that settles when the current load attempt finishes
   * (it never rejects for per-file failures; Err: reports them instead).
   */
  resume() {
    this._ensureContext();
    this._resumeContext();
    return this._ensureLoaded();
  }

  /** Mobile browsers require a gesture before AudioContext runs. */
  initOnFirstGesture() {
    if (this._resumeBound) return;
    this._resumeBound = true;

    const unlock = () => {
      try {
        // Not awaiting keeps everything synchronous up through
        // new AudioContext() + ctx.resume() + fetch() kick-off.
        this.resume().catch((error) => this._setRuntimeError(error, 'runtime'));
      } catch (error) {
        this._setRuntimeError(error, 'init');
      }
    };

    // capture phase catches the earliest event even if HUD buttons call
    // preventDefault()/stopPropagation().
    for (const evt of ['pointerdown', 'touchstart', 'touchend', 'click']) {
      window.addEventListener(evt, unlock, { passive: true, capture: true });
    }
    window.addEventListener('keydown', unlock, { capture: true });

    // Some mobile browsers suspend the context when the page is hidden.
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && this.ctx) {
        this._resumeContext();
        if (!this._allLoaded) this._ensureLoaded().catch(() => {});
      }
    });
  }

  _ensureContext() {
    if (this.ctx && this.ctx.state === 'closed') {
      // Rebuild a dead graph if the browser closed the context.
      this.ctx = null;
      this._masterGain = null;
      this._loops = new Array(LOOP_COUNT).fill(null);
      this._loopErrors = new Array(LOOP_COUNT).fill(null);
      this._allLoaded = false;
      this._loadPromise = null;
      this._loadError = null;
    }
    if (this.ctx) return this.ctx;

    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error('Web Audio API not supported');
    const ctx = new AC();
    this.ctx = ctx;

    this._masterGain = ctx.createGain();
    this._masterGain.gain.value = this.enabled ? 1 : 0;
    this._masterGain.connect(ctx.destination);

    ctx.onstatechange = () => {
      if (ctx.state === 'running') {
        if (this._runtimeErrorKind === 'resume') this._clearRuntimeError();
        this._applyLevels();
      }
    };
    return ctx;
  }

  _resumeContext() {
    const ctx = this.ctx;
    if (!ctx || ctx.state === 'running' || ctx.state === 'closed') return;
    try {
      const result = ctx.resume();
      if (result && typeof result.then === 'function') {
        result
          .then(() => {
            if (this.ctx && this.ctx.state === 'running') {
              if (this._runtimeErrorKind === 'resume') this._clearRuntimeError();
              this._applyLevels();
            }
          })
          .catch((error) => this._setRuntimeError(error, 'resume'));
      }
    } catch (error) {
      this._setRuntimeError(error, 'resume');
    }
  }

  /**
   * Fetch + decode every missing loop independently. Each successful buffer
   * is turned into a looping source immediately; failures stay reported and
   * are retried on the next gesture without blocking the other loops.
   */
  _ensureLoaded() {
    if (this._allLoaded) return Promise.resolve();
    if (this._loadPromise) return this._loadPromise;
    if (!this.ctx) return Promise.resolve();

    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now < this._loadRetryAt) return Promise.resolve();
    this._loadRetryAt = 0;

    const base = import.meta.env.BASE_URL || './';
    const baseUrl = base.endsWith('/') ? base : `${base}/`;

    const tasks = ENGINE_LOOPS.map((def, i) => {
      if (this._loops[i]?.buffer) return Promise.resolve();
      this._loopErrors[i] = null;
      return this._fetchAudioBuffer(baseUrl + def.url)
        .then((buf) => {
          this._createLoop(i, buf);
          this._loopErrors[i] = null;
        })
        .catch((error) => {
          this._loopErrors[i] = error;
          console.warn(`[VehicleAudio] loop ${i} failed:`, errorText(error));
        });
    });

    this._loadPromise = Promise.all(tasks).then(() => {
      this._loadPromise = null;
      const loaded = this._loops.filter((l) => l?.buffer).length;
      const missing = [];
      for (let i = 0; i < LOOP_COUNT; i++) {
        if (!this._loops[i]?.buffer && this._loopErrors[i]) missing.push(this._loopErrors[i]);
      }
      if (loaded === LOOP_COUNT) {
        this._allLoaded = true;
        this._loadError = null;
      } else {
        this._allLoaded = false;
        this._loadError = missing[0] || new Error(`Only ${loaded}/${LOOP_COUNT} engine loops loaded`);
        // Don't hammer the network if several gesture events fire in a row.
        this._loadRetryAt = (typeof performance !== 'undefined' ? performance.now() : Date.now()) + 1200;
      }
      // Loops may have completed after the context was suspended again;
      // start levels immediately and nudge resume (next gesture also resumes).
      this._applyLevels();
      if (this.ctx && this.ctx.state !== 'running') this._resumeContext();
    });

    return this._loadPromise;
  }

  _createLoop(i, buf) {
    const ctx = this.ctx;
    if (!ctx) throw new Error('AudioContext missing');
    if (this._loops[i]?.buffer) return;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = IDLE_FILTER_HZ;
    filter.Q.value = 0.7;

    const gain = ctx.createGain();
    gain.gain.value = 0; // fades up to active range (0.35–0.85) via _applyLevels
    filter.connect(gain).connect(this._masterGain);

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.playbackRate.value = 0.85; // clean start, always >= 0.7
    src.connect(filter);

    try {
      src.start(0); // starts automatically as soon as decode finishes
    } catch (error) {
      try { src.disconnect(); filter.disconnect(); gain.disconnect(); } catch (_) { /* ignore */ }
      throw error;
    }

    this._loops[i] = {
      buffer: buf,
      source: src,
      filter,
      gain,
      share: -1, // force first _applyLevels to program the gain
      rate: 0.85,
      filterHz: IDLE_FILTER_HZ,
      isPlaying: true,
    };
    this._applyLevels();
  }

  /* ------------------------- debug info ------------------------- */

  reportError(error, where = 'runtime') {
    this._setRuntimeError(error, where);
  }

  _setRuntimeError(error, kind = 'runtime') {
    this._runtimeError = error instanceof Error ? error : new Error(errorText(error));
    this._runtimeErrorKind = kind;
  }

  _clearRuntimeError() {
    this._runtimeError = null;
    this._runtimeErrorKind = null;
  }

  /** Get debug info for on-screen display. */
  getDebugInfo() {
    const loaded = this._loops.filter((l) => l?.buffer).length;
    const ctxState = this.ctx ? this.ctx.state : 'none';
    const masterGain = this._masterGain ? this._masterGain.gain.value : 0;
    const err = this._runtimeError || this._loadError;
    let minRate = Infinity;
    for (const l of this._loops) {
      const rate = l?.source?.playbackRate?.value;
      if (Number.isFinite(rate) && rate < minRate) minRate = rate;
    }
    return {
      loaded,
      total: LOOP_COUNT,
      ctxState,
      masterGain,
      err: err ? errorText(err) : 'none',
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
        filterHz: IDLE_FILTER_HZ + reverseNorm * 380, // 700 → 1,080 Hz, clean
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

    // Idle = 700 Hz exactly; under GAS + high RPM opens up to 4,500 Hz.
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

    // AudioParam automation while suspended can queue stale events; apply
    // once the context is actually running (onstatechange also calls us).
    if (!this.ctx || this.ctx.state !== 'running' || !this._loops.some((l) => l)) return;

    const now = this.ctx.currentTime;
    const blip = this._gearBlip ?? 0;
    const dip = 1 - 0.38 * blip; // brief dip on each gear shift

    this._loops.forEach((l, i) => {
      if (!l) return;
      const weight = state.weights[i] || 0;
      let target = 0;
      if (weight > 0.0005) {
        // Active loop gain stays inside 0.35–0.85 at every RPM/throttle/gear.
        const baseGain = ACTIVE_GAIN_MIN + ACTIVE_GAIN_SPAN * clamp(weight, 0, 1);
        target = clamp(baseGain * state.loadBoost * dip, ACTIVE_GAIN_MIN, ACTIVE_GAIN_MAX);
      }
      if (Math.abs(target - l.share) > 0.002) {
        l.share = target;
        l.gain.gain.setTargetAtTime(target, now, 0.06);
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
