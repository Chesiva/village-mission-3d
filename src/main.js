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

/* ----------------------------- renderer ---------------------------- */
const renderer = new THREE.WebGLRenderer({
  antialias: true,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.5;
renderer.outputColorSpace = THREE.SRGBColorSpace;
app.appendChild(renderer.domElement);

/* ----------------------------- scene ------------------------------- */
const scene = new THREE.Scene();
scene.userData.maxAnisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());

const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.1, 1500);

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

const audio = new VehicleAudio();
audio.initOnFirstGesture();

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
    audio.doorThud();
  },
  onToggleFullscreen: toggleFullscreen,
  onToggleSound: () => {
    audio.setEnabled(!audio.enabled);
    hud.setSoundEnabled(audio.enabled);
  },
  onHorn: () => audio.horn(),
});

controller = new HiluxController(scene);
cameraRig = new CameraRig(camera, renderer.domElement, controller);
hud.setCameraMode(cameraRig.mode);
hud.setDoorState(false);
hud.setSpeed(0);
hud.setSoundEnabled(false);
hud.setHornAvailable(true);

/* ----------------------------- resize ------------------------------ */
function onResize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.setSize(w, h);
}
window.addEventListener('resize', onResize);
window.addEventListener('orientationchange', onResize);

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

  if (controller.ready) {
    audio.setEngineSpeed(controller.speedKmh);
    audio.setEngineActive(input.throttle > 0 || controller.speed > 0.35);
    if (input.brake > 0 && controller.speed > 0.35) audio.brake();
  }

  hud.setSpeed(controller.speedKmh);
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
