import * as THREE from 'three';
import './style.css';
import { VillageTerrain } from './world/VillageTerrain.js';
import { VillageEnvironment } from './world/VillageEnvironment.js';
import { HiluxController } from './car/HiluxController.js';
import { CameraRig } from './car/CameraRig.js';
import { ControlsHUD } from './ui/ControlsHUD.js';
import { VehicleAudio } from './audio/VehicleAudio.js';
import { DustTrail } from './fx/DustTrail.js';
import { ContactShadow } from './fx/ContactShadow.js';
import { VillagePostProcess } from './render/VillagePostProcess.js';

/* ------------------------------------------------------------------ *
 *  main.js — bootstraps renderer, village terrain, Hilux, cameras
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
  // The Step 4 post stack is fill-rate heavy (blur + bloom + grade), so the
  // backing buffer is capped at 1.5 on every device — this is also the DPR
  // the composer is built with, and resizeRenderer() must not exceed it.
  return Math.min(window.devicePixelRatio || 1, 1.5);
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
renderer.toneMappingExposure = 0.92; // sunset ACES: glowing sky, deep shadows, unclipped sun
renderer.outputColorSpace = THREE.SRGBColorSpace;
app.appendChild(renderer.domElement);

renderer.domElement.addEventListener('webglcontextlost', (event) => {
  event.preventDefault(); // allow the browser to restore the context
});
renderer.domElement.addEventListener('webglcontextrestored', () => scheduleResize()); // defined below

/* ----------------------------- scene ------------------------------- */
const scene = new THREE.Scene();
scene.userData.maxAnisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());

const camera = new THREE.PerspectiveCamera(55, initialViewport.width / initialViewport.height, 0.15, 2400);

/* ------------------------- world + vehicle ------------------------- */
const ground = new VillageTerrain(scene, renderer);

// Shadow map setup: terrain PMREM environment creation may have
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
function createAudio() {
  try {
    const engineAudio = new VehicleAudio();
    // Enable BEFORE binding gestures so the first pointerdown/touchstart
    // starts with masterGain = 1.
    engineAudio.setEnabled(true);
    engineAudio.initOnFirstGesture();
    return engineAudio;
  } catch (error) {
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
const startPose = ground.getStartPose();
controller.setPose(startPose.x, startPose.z, startPose.yaw, ground);
cameraRig = new CameraRig(camera, renderer.domElement, controller);
const dust = new DustTrail(scene);
const environment = new VillageEnvironment(scene, renderer, ground);
// Cinematic post-processing: speed-driven radial motion blur + subtle bloom +
// vignette. The renderer switches to rendering through the composer below.
const post = new VillagePostProcess(renderer, scene, camera, null, ground);
// Soft dark disc under the Hilux body so it reads heavy on the tar.
const contactShadow = new ContactShadow(scene, controller);
// Obstacles (buildings, milestones, poles, tree trunks) are resolved by the
// Hilux physics every frame; the array is filled as the environment loads.
ground.colliders = environment.colliders;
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
  post?.resize(); // re-clamps DPR + rebuilds composer targets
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
  ground.updateSky(dt);
  environment.updateWind(dt);
  ground.updateSunTarget(controller.position);
  dust.update(dt, controller, ground, camera, renderer);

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

  hud.setSpeed(controller.speedKmh, controller.gear);
  hud.setDoorState(controller.doorOpen);

  contactShadow.update(ground);
  post.update(dt);
  post.render();
});

/* --------------------------- asset loading -------------------------- */
hud.setLoading(0);
Promise.all([
  controller.load((progress) => hud.setLoading(progress * 0.5)),
  environment.load((progress) => hud.setLoading(0.5 + progress * 0.5)),
])
  .then(() => {
    // The post stack was built before the world loaded; its foliage / palm /
    // banyan materials must be switched to linear AFTER they exist, or they
    // get tone-mapped twice and render black.
    post.syncSceneMaterials();
    hud.setLoading(null);
    // small debug surface, only when opened with ?debug
    post.controller = controller;
    if (new URLSearchParams(window.location.search).has('debug')) {
      window.__hilux = { renderer, scene, camera, controller, ground, environment, cameraRig, hud, THREE, audio, dust, post, contactShadow };
    }
    window.dispatchEvent(new CustomEvent('hilux-ready'));
  })
  .catch((err) => {
    console.error('[VillageRoad] model load failed:', err);
    hud.showError(err?.message ?? String(err));
  });
