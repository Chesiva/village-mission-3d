import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

/* ------------------------------------------------------------------ *
 *  CameraRig.js
 *  Three camera modes driven by the CAM button:
 *    Chase   - smooth third-person follow camera behind the Hilux
 *    Hood    - bonnet / interior-hood view rigidly attached to the car
 *    Orbit   - free OrbitControls drag/zoom around the car
 * ------------------------------------------------------------------ */

export const CAMERA_MODES = ['Chase', 'Hood', 'Orbit'];

const CHASE_DISTANCE = 6.8;
const CHASE_HEIGHT = 2.65;

export class CameraRig {
  constructor(camera, domElement, car) {
    this.camera = camera;
    this.car = car;
    this.modeIndex = 0;

    this.controls = new OrbitControls(camera, domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.enablePan = false;
    this.controls.minDistance = 4.5;
    this.controls.maxDistance = 30;
    this.controls.maxPolarAngle = Math.PI * 0.485;
    this.controls.enabled = false;

    this._camPos = new THREE.Vector3();
    this._lookAt = new THREE.Vector3();
    this._lastMode = null;
    this._tmp = new THREE.Vector3();
    this._tmp2 = new THREE.Vector3();
    this._q = new THREE.Quaternion();

    this._setFov(55);
    this._snapChase();
  }

  get mode() {
    return CAMERA_MODES[this.modeIndex];
  }

  cycle() {
    this.setMode((this.modeIndex + 1) % CAMERA_MODES.length);
    return this.mode;
  }

  setMode(index) {
    this.modeIndex = ((index % CAMERA_MODES.length) + CAMERA_MODES.length) % CAMERA_MODES.length;
    const mode = this.mode;
    this.controls.enabled = mode === 'Orbit';
    if (mode === 'Orbit') this._enterOrbit();
    if (mode === 'Chase') this._snapChase();
    this._lastMode = mode;
  }

  _setFov(fov) {
    if (Math.abs(this.camera.fov - fov) > 0.01) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
  }

  _chaseTargets(outPos, outLook) {
    const car = this.car;
    const p = car.position;
    const fx = -Math.sin(car.yaw);
    const fz = -Math.cos(car.yaw);
    const speedK = Math.min(Math.abs(car.speed), 27);
    const dist = CHASE_DISTANCE + speedK * 0.075;
    const height = CHASE_HEIGHT + speedK * 0.012;
    outPos.set(p.x - fx * dist, p.y + height, p.z - fz * dist);
    outLook.set(p.x + fx * 2.8, p.y + 1.12, p.z + fz * 2.8);
  }

  _snapChase() {
    this._chaseTargets(this._camPos, this._lookAt);
    if (this._camPos.y < 0.9) this._camPos.y = 0.9;
    this.camera.position.copy(this._camPos);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this._lookAt);
    this._setFov(55);
  }

  _enterOrbit() {
    const p = this.car.position;
    this.controls.target.set(p.x, p.y + 0.9, p.z);
    // Start from a pleasant front-left three-quarter angle.
    this.camera.position.set(p.x - 5.6, p.y + 2.7, p.z + 6.6);
    this.camera.up.set(0, 1, 0);
    this.controls.update();
  }

  update(dt) {
    const mode = this.mode;

    if (mode === 'Orbit') {
      const p = this.car.position;
      this._tmp.set(p.x, p.y + 0.9, p.z);
      this.controls.target.lerp(this._tmp, 1 - Math.exp(-6 * dt));
      this.controls.update();
      this._lastMode = mode;
      return;
    }

    if (this._lastMode !== mode) {
      // just switched from Orbit/other: start from a clean pose
      if (mode === 'Chase') this._snapChase();
      this._lastMode = mode;
    }

    if (mode === 'Chase') {
      this._chaseTargets(this._tmp, this._tmp2);
      this._camPos.lerp(this._tmp, 1 - Math.exp(-5.5 * dt));
      this._lookAt.lerp(this._tmp2, 1 - Math.exp(-8 * dt));
      if (this._camPos.y < 0.9) this._camPos.y = 0.9;
      this.camera.position.copy(this._camPos);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(this._lookAt);
      // a touch of extra FOV at high speed
      const speedK = Math.min(Math.abs(this.car.speed) / 27, 1);
      this._setFov(55 + speedK * 5);
      return;
    }

    // ---- Hood / bonnet view ----
    const car = this.car;
    const p = car.position;
    this._q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, car.yaw);
    // just ahead of the windscreen, above the bonnet
    this._tmp.set(0, 1.52, -1.28).applyQuaternion(this._q).add(p);
    // follow the body pitch/roll a little so bumps are felt from the cabin
    this._tmp.y += this.car.tilt.position.y;
    this.camera.position.copy(this._tmp);
    this._tmp2.set(0, 1.22, -11).applyQuaternion(this._q).add(p);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this._tmp2);
    this._setFov(66);
    this._lastMode = mode;
  }
}
