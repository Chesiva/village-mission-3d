/* ------------------------------------------------------------------ *
 *  ControlsHUD.js
 *  Touch + keyboard controls and on-screen HUD:
 *   - Left / Right steering buttons, GAS, BRAKE/REV (multi-touch safe)
 *   - Top KM/H speedometer + Gear indicator
 *   - FS / CAM / DOOR buttons
 *   - Keyboard: WASD / Arrows to drive, E = door, C = camera
 * ------------------------------------------------------------------ */

const KEY_MAP = {
  KeyW: 'gas',
  ArrowUp: 'gas',
  KeyS: 'brake',
  ArrowDown: 'brake',
  KeyA: 'left',
  ArrowLeft: 'left',
  KeyD: 'right',
  ArrowRight: 'right',
};

export class ControlsHUD {
  constructor({ onCameraCycle, onDoorToggle, onToggleFullscreen } = {}) {
    this.onCameraCycle = onCameraCycle ?? (() => {});
    this.onDoorToggle = onDoorToggle ?? (() => {});
    this.onToggleFullscreen = onToggleFullscreen ?? (() => {});

    this.keyActive = { gas: false, brake: false, left: false, right: false };
    this.touchActive = { gas: false, brake: false, left: false, right: false };
    this.pointerToControl = new Map();

    this.root = document.getElementById('hud-root');
    this.root.innerHTML = this._template();
    this._cacheElements();
    // Temporary audio status line is always visible under the speedometer.
    // Keep the ?debug class hook for diagnostics scripts if needed.
    const debugMode = new URLSearchParams(window.location.search).has('debug');
    this.el.hud.classList.toggle('debug', debugMode);
    this._bindTouch();
    this._bindKeyboard();
  }

  /* --------------------------- markup --------------------------- */

  _template() {
    return `
      <div class="hud" id="hud">
        <header class="hud-top">
          <div class="brand">
            <span class="brand-badge">VM</span>
            <span class="brand-text">HILUX <b>TEST STAGE</b></span>
          </div>

          <div class="speedo" id="speedo">
            <div class="speedo-readout">
              <span class="speedo-value" id="speedValue">0</span>
              <span class="speedo-unit">KM/H</span>
            </div>
            <div class="audio-pill" id="audioDebug">SFX: 0/6 | Ctx: none | Gain: 0.00 | Err: none</div>
            <div class="speedo-track"><i id="speedFill"></i></div>
            <div class="gear-chip" id="gearChip"><span id="gearValue">N</span></div>
          </div>

          <div class="top-actions">
            <button type="button" class="pill-btn" id="btnFs" aria-label="Toggle full screen">
              <span class="pill-label">FS</span>
              <small>Screen</small>
            </button>
            <button type="button" class="pill-btn" id="btnCam" aria-label="Change camera">
              <span class="pill-label">CAM</span>
              <small id="camModeLabel">Chase</small>
            </button>
            <button type="button" class="pill-btn" id="btnDoor" aria-label="Open or close door and tailgate">
              <span class="pill-label">DOOR</span>
              <small id="doorLabel">Closed</small>
            </button>
          </div>
        </header>

        <div class="hud-hint">WASD / Arrows drive &nbsp;·&nbsp; E door &nbsp;·&nbsp; C camera</div>

        <footer class="hud-bottom">
          <div class="steer-pad">
            <button type="button" class="ctrl-btn steer" id="btnLeft" aria-label="Steer left">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 4.5 8 12l7.5 7.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
            </button>
            <button type="button" class="ctrl-btn steer" id="btnRight" aria-label="Steer right">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 4.5 16 12l-7.5 7.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
            </button>
          </div>

          <div class="pedal-pad">
            <button type="button" class="ctrl-btn brake" id="btnBrake">
              <span class="btn-main">BRAKE</span>
              <small>REV</small>
            </button>
            <button type="button" class="ctrl-btn gas" id="btnGas">
              <span class="btn-main">GAS</span>
            </button>
          </div>
        </footer>

        <div class="loading" id="loading">
          <div class="loading-card">
            <div class="loading-kicker">VILLAGE MISSION 3D</div>
            <div class="loading-title">HILUX TEST STAGE</div>
            <div class="loading-bar"><i id="loadFill"></i></div>
            <div class="loading-text" id="loadText">Loading Hilux… 0%</div>
          </div>
        </div>
      </div>
    `;
  }

  _cacheElements() {
    this.el = {
      hud: this.root.querySelector('#hud'),
      speedValue: this.root.querySelector('#speedValue'),
      speedFill: this.root.querySelector('#speedFill'),
      speedo: this.root.querySelector('#speedo'),
      gearChip: this.root.querySelector('#gearChip'),
      gearValue: this.root.querySelector('#gearValue'),
      audioDebug: this.root.querySelector('#audioDebug'),
      btnFs: this.root.querySelector('#btnFs'),
      btnCam: this.root.querySelector('#btnCam'),
      btnDoor: this.root.querySelector('#btnDoor'),
      camModeLabel: this.root.querySelector('#camModeLabel'),
      doorLabel: this.root.querySelector('#doorLabel'),
      btnLeft: this.root.querySelector('#btnLeft'),
      btnRight: this.root.querySelector('#btnRight'),
      btnBrake: this.root.querySelector('#btnBrake'),
      btnGas: this.root.querySelector('#btnGas'),
      loading: this.root.querySelector('#loading'),
      loadFill: this.root.querySelector('#loadFill'),
      loadText: this.root.querySelector('#loadText'),
    };
    this._lastSpeed = -1;
    this._lastGear = '';
  }

  /* ---------------------------- touch ---------------------------- */

  _bindTouch() {
    const bindings = [
      ['btnLeft', 'left', this.el.btnLeft],
      ['btnRight', 'right', this.el.btnRight],
      ['btnGas', 'gas', this.el.btnGas],
      ['btnBrake', 'brake', this.el.btnBrake],
    ];

    for (const [, control, el] of bindings) {
      const press = (e) => {
        e.preventDefault();
        try { el.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
        this.pointerToControl.set(e.pointerId, control);
        this._syncTouch();
      };
      const release = (e) => {
        if (this.pointerToControl.get(e.pointerId) === control) {
          this.pointerToControl.delete(e.pointerId);
        }
        this._syncTouch();
      };
      el.addEventListener('pointerdown', press);
      el.addEventListener('pointerup', release);
      el.addEventListener('pointercancel', release);
      el.addEventListener('lostpointercapture', release);
      el.addEventListener('contextmenu', (e) => e.preventDefault());
    }

    // toggle buttons
    this.el.btnFs.addEventListener('click', (e) => {
      e.preventDefault();
      this.onToggleFullscreen();
    });
    this.el.btnCam.addEventListener('click', (e) => {
      e.preventDefault();
      this.onCameraCycle();
    });
    this.el.btnDoor.addEventListener('click', (e) => {
      e.preventDefault();
      this.onDoorToggle();
    });
    for (const b of [this.el.btnCam, this.el.btnDoor]) {
      b.addEventListener('contextmenu', (e) => e.preventDefault());
    }
  }

  _syncTouch() {
    const active = { gas: false, brake: false, left: false, right: false };
    for (const control of this.pointerToControl.values()) active[control] = true;
    this.touchActive = active;
    const buttons = { left: this.el.btnLeft, right: this.el.btnRight, gas: this.el.btnGas, brake: this.el.btnBrake };
    for (const [control, el] of Object.entries(buttons)) el.classList.toggle('pressed', active[control]);
  }

  /* --------------------------- keyboard -------------------------- */

  _bindKeyboard() {
    window.addEventListener('keydown', (e) => {
      const control = KEY_MAP[e.code];
      if (control) {
        e.preventDefault();
        this.keyActive[control] = true;
        return;
      }
      if (e.repeat) return;
      if (e.code === 'KeyE') {
        e.preventDefault();
        this.onDoorToggle();
      } else if (e.code === 'KeyC') {
        e.preventDefault();
        this.onCameraCycle();
      }
    });

    window.addEventListener('keyup', (e) => {
      const control = KEY_MAP[e.code];
      if (control) {
        e.preventDefault();
        this.keyActive[control] = false;
      }
    });

    // never leave a key stuck when the tab loses focus
    window.addEventListener('blur', () => {
      this.keyActive = { gas: false, brake: false, left: false, right: false };
      this.pointerToControl.clear();
      this._syncTouch();
    });
  }

  /* --------------------------- public API ------------------------ */

  getInput() {
    const isOn = (c) => this.keyActive[c] || this.touchActive[c];
    return {
      steer: (isOn('right') ? 1 : 0) - (isOn('left') ? 1 : 0),
      throttle: isOn('gas') ? 1 : 0,
      brake: isOn('brake') ? 1 : 0,
    };
  }

  /** Set the on-screen temporary 1-line audio debug status. */
  setAudioDebug(info) {
    const el = this.el.audioDebug;
    if (!el || !info) return;
    const { loaded, total, ctxState, masterGain, err } = info;
    const gain = Number.isFinite(masterGain) ? masterGain : 0;
    const errText = err && err !== 'none' ? String(err) : 'none';
    const text = `SFX: ${loaded}/${total} | Ctx: ${ctxState} | Gain: ${gain.toFixed(2)} | Err: ${errText}`;
    if (el.textContent !== text) el.textContent = text;
  }

  /**
   * @param {number} kmh  current speed
   * @param {string|number} gear  'N' | 'R' | 1..5
   */
  setSpeed(kmh, gear) {
    const rounded = Math.round(kmh);
    if (rounded !== this._lastSpeed) {
      this._lastSpeed = rounded;
      this.el.speedValue.textContent = String(rounded);
      const pct = Math.max(0, Math.min(100, (kmh / 100) * 100));
      this.el.speedFill.style.transform = `scaleX(${(pct / 100).toFixed(3)})`;
      this.el.speedo.classList.toggle('fast', kmh > 70);
    }
    const g = String(gear ?? 'N');
    if (g !== this._lastGear) {
      this._lastGear = g;
      this.el.gearValue.textContent = g;
      this.el.gearChip.classList.toggle('r', g === 'R');
      this.el.gearChip.classList.toggle('drive', g !== 'N' && g !== 'R');
    }
  }

  setCameraMode(mode) {
    this.el.camModeLabel.textContent = mode;
  }

  setDoorState(open) {
    this.el.doorLabel.textContent = open ? 'Open' : 'Closed';
    this.el.btnDoor.classList.toggle('on', !!open);
  }

  setLoading(progress) {
    if (progress === null) {
      this.el.loading.classList.add('hidden');
      return;
    }
    const pct = Math.round(Math.max(0, Math.min(1, progress)) * 100);
    this.el.loadFill.style.transform = `scaleX(${Math.max(0.03, progress).toFixed(3)})`;
    this.el.loadText.textContent = `Loading Hilux… ${pct}%`;
  }

  showError(message) {
    this.el.loading.classList.remove('hidden');
    this.el.loading.classList.add('error');
    this.el.loadText.textContent = `Could not load the Hilux: ${message}`;
  }
}
