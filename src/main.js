import * as THREE from 'three';
import './style.css';
import { TestGround } from './world/TestGround.js';
import { HiluxController } from './car/HiluxController.js';
import { CameraRig } from './car/CameraRig.js';
import { ControlsHUD } from './ui/ControlsHUD.js';
import { VehicleAudio } from './audio/VehicleAudio.js';

/* ------------------------------------------------------------------ *
 *  main.js — bootstraps renderer, scene, test ground, Hilux, cameras
 *  and the HUD, then drives everything from one animation loop.
 * ------------------------------------------------------------------ */

const app = document.getElementById('app');

function readViewportSize() {
  const rect = app.getBoundingClientRect();
  return {
    width: Math.max(1, Math.round(rect.width || document.documentElement.clientWidth || window.innerWidth)),
    height: Math.max(1, Math.round(rect.height || document.documentElement.clientHeight || window.innerHeight)),
  };
}

function preferredPixelRatio() {
  const coarsePointer = window.matchMedia?.('(pointer: coarse)').matches;
  // A smaller backing buffer avoids mobile GPU memory pressure on rotation.
  return Math.min(window.devicePixelRatio || 1, coarsePointer ? 1.5 : 1.75);
}

/* ----------------------------- renderer ---------------------------- */
const initialViewport = readViewportSize();
const renderer = new THREE.WebGLRenderer({
  antialias: true,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(preferredPixelRatio());
// CSS owns the display size (100vw × 100dvh); Three owns only the buffer size.
renderer.setSize(initialViewport.width, initialViewport.height, false);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.5;
renderer.outputColorSpace = THREE.SRGBColorSpace;
app.appendChild(renderer.domElement);

renderer.domElement.addEventListener('webglcontextlost', (event) => {
  event.preventDefault(); // allow the browser to restore the context
});
renderer.domElement.addEventListener('webglcontextrestored', () => scheduleResize()); // defined below

/* ----------------------------- scene ------------------------------- */
const scene = new THREE.Scene();
scene.userData.maxAnisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());

const camera = new THREE.PerspectiveCamera(55, initialViewport.width / initialViewport.height, 0.1, 1500);

/* ------------------------- world + vehicle ------------------------- */
const ground = new TestGround(scene, renderer);

// Shadow map setup: TestGround's PMREM environment creation may have
// initialized the GL context and swapped the shadow map instance,
// so set the shadow type only after that point.
renderer.shadowMap.enabled = true;
// three r187 removed PCFSoftShadowMap (it auto-falls back to PCFShadowMap
// with a console warning); use PCFShadowMap directly.
renderer.shadowMap.type = THREE.PCFShadowMap;

let controller = null;
let cameraRig = null;

/* ------------------------- audio (never blocks the app) ------------------ */

/**
 * Build the audio engine lazily, and swallow every failure: audio must not
 * break driving, the camera or the HUD. All audio calls in the main loop are
 * guarded by `if (audio)`.
 */
let audioInitError = null;

function createAudio() {
  try {
    const engineAudio = new VehicleAudio();
    // Enable BEFORE binding gestures so the first pointerdown/touchstart
    // starts with masterGain = 1.
    engineAudio.setEnabled(true);
    engineAudio.initOnFirstGesture();
    return engineAudio;
  } catch (error) {
    audioInitError = error;
    console.warn('[audio] init failed – driving continues without sound', error);
    return null;
  }
}

const audio = createAudio();
let audioFailed = false;

function disableAudioAfterError(error) {
  if (audioFailed) return;
  audioFailed = true;
  console.warn('[audio] disabled after runtime error; driving continues', error);
  // Record the reason so the on-screen debug line shows Err: <message>.
  audio?.reportError?.(error, 'runtime');
}

const toggleFullscreen = () => {
  if (document.fullscreenElement) {
    if (document.exitFullscreen) document.exitFullscreen();
    return;
  }
  const docEl = document.documentElement;
  if (docEl.requestFullscreen) docEl.requestFullscreen();
  else if (docEl.webkitRequestFullscreen) docEl.webkitRequestFullscreen();
};

const hud = new ControlsHUD({
  onCameraCycle: () => {
    if (!cameraRig) return;
    const mode = cameraRig.cycle();
    hud.setCameraMode(mode);
  },
  onDoorToggle: () => {
    if (!controller) return;
    const open = controller.toggleDoors();
    hud.setDoorState(open);
    if (audio && !audioFailed) {
      try { audio.doorThud(); } catch (error) { disableAudioAfterError(error); }
    }
  },
  onToggleFullscreen: toggleFullscreen,
});

controller = new HiluxController(scene);
cameraRig = new CameraRig(camera, renderer.domElement, controller);
hud.setCameraMode(cameraRig.mode);
hud.setDoorState(false);
hud.setSpeed(0, 0);

/* ----------------------------- resize ------------------------------ */
let resizeFrame = 0;

function resizeRenderer() {
  resizeFrame = 0;
  const { width, height } = readViewportSize();
  if (width <= 0 || height <= 0) return;
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(preferredPixelRatio());
  renderer.setSize(width, height, false);
}

function scheduleResize() {
  if (resizeFrame) cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(resizeRenderer);
}

window.addEventListener('resize', scheduleResize);
window.addEventListener('orientationchange', () => {
  scheduleResize();
  // Some mobile browsers publish the final viewport one or two frames later.
  window.setTimeout(scheduleResize, 120);
  window.setTimeout(scheduleResize, 350);
});
window.visualViewport?.addEventListener('resize', scheduleResize);
document.addEventListener('fullscreenchange', scheduleResize);

/* ----------------------------- main loop ---------------------------- */
const timer = new THREE.Timer();
timer.connect(document);

renderer.setAnimationLoop(() => {
  timer.update();
  // clamp stalls / negative deltas; max 50 ms keeps physics stable
  const dt = Math.min(Math.max(timer.getDelta(), 0), 0.05);

  const input = hud.getInput();
  controller.update(dt, input, ground);
  cameraRig.update(dt);
  ground.updateSunTarget(controller.position);

  // Audio is optional: an audio/HUD failure must never stop physics or rendering.
  // Drive audio even before the GLB finishes loading so the engine idles as
  // soon as the MP3 loops decode and start.
  if (audio && !audioFailed) {
    try {
      const ready = controller.ready;
      const gear = ready ? controller.gear : 'N';
      const speedKmh = ready ? controller.speedKmh : 0;
      const braking = ready && input.brake > 0 && controller.speed > 0.2;
      audio.update(dt);
      // Clean engine-only audio: braking/reverse never triggers procedural noise.
      audio.setEngine(speedKmh, input.throttle, braking, gear);
    } catch (error) {
      disableAudioAfterError(error);
    }
  }

  // Always show the temporary 1-line audio status under the speedometer
  // (even after an error) so the phone can reveal the exact cause.
  try {
    const info = audio
      ? audio.getDebugInfo()
      : {
          loaded: 0,
          total: 6,
          ctxState: 'none',
          masterGain: 0,
          err: audioInitError ? (audioInitError.message || String(audioInitError)) : 'audio unavailable',
        };
    hud.setAudioDebug(info);
  } catch (error) {
    console.warn('[audio] debug status failed:', error);
  }

  hud.setSpeed(controller.speedKmh, controller.gear);
  hud.setDoorState(controller.doorOpen);

  renderer.render(scene, camera);
});

/* --------------------------- asset loading -------------------------- */
hud.setLoading(0);
controller
  .load((progress) => hud.setLoading(progress))
  .then(() => {
    hud.setLoading(null);
    // small debug surface, only when opened with ?debug
    if (new URLSearchParams(window.location.search).has('debug')) {
      window.__hilux = { renderer, scene, camera, controller, ground, cameraRig, hud, THREE, audio };
    }
    window.dispatchEvent(new CustomEvent('hilux-ready'));
  })
  .catch((err) => {
    console.error('[HiluxTestStage] model load failed:', err);
    hud.showError(err?.message ?? String(err));
  });
