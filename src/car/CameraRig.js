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

const CHASE_BASE_DISTANCE = 6.5; // m behind the car at standstill
const CHASE_SPEED_EXTRA_DISTANCE = 0.5; // max +0.5 m at top speed
const CHASE_HEIGHT = 2.3; // m above the car
const CHASE_LOOK_DIST = 3.5;   // look-ahead distance along car's forward
const CHASE_LOOK_HEIGHT = 1.1; // look-ahead height
const CHASE_YAW_LERP = 6;    // only yaw is smoothed; position has zero lag
const FOV_MIN = 54;
const FOV_MAX = 62;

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
    this._camYaw = car.yaw;
    this._lastMode = null;
    this._tmp = new THREE.Vector3();
    this._tmp2 = new THREE.Vector3();
    this._q = new THREE.Quaternion();

    // Chase camera tuning (also handy for diagnostics/tests).
    this.chaseConfig = {
      baseDistance: CHASE_BASE_DISTANCE,
      speedExtraDistance: CHASE_SPEED_EXTRA_DISTANCE,
      height: CHASE_HEIGHT,
      lookDist: CHASE_LOOK_DIST,
      lookHeight: CHASE_LOOK_HEIGHT,
      fovMin: FOV_MIN,
      fovMax: FOV_MAX,
      positionLerp: false,
    };

    this._setFov(FOV_MIN);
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

  _speedFactor() {
    const maxSpeed = this.car.maxSpeed || 26.4;
    return Math.min(Math.abs(this.car.speed || 0) / maxSpeed, 1);
  }

  _chaseTargets(outPos, outLook, speedK, yaw) {
    const car = this.car;
    const p = car.position;
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);

    // Distance: 6.5m at standstill → 7.0m at max speed (+0.5m only)
    const dist = CHASE_BASE_DISTANCE + speedK * CHASE_SPEED_EXTRA_DISTANCE;
    // Camera position: locked directly behind car, 2.3m high (no position lerp)
    outPos.set(p.x - fx * dist, p.y + CHASE_HEIGHT, p.z - fz * dist);
    // Look target: 3.5m ahead of car, at 1.1m height
    outLook.set(p.x + fx * CHASE_LOOK_DIST, p.y + CHASE_LOOK_HEIGHT, p.z + fz * CHASE_LOOK_DIST);
  }

  _snapChase() {
    const speedK = this._speedFactor();
    this._camYaw = this.car.yaw;
    this._chaseTargets(this._camPos, this._lookAt, speedK, this._camYaw);
    if (this._camPos.y < 0.9) this._camPos.y = 0.9;
    this.camera.position.copy(this._camPos);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this._lookAt);
    this._setFov(FOV_MIN + speedK * (FOV_MAX - FOV_MIN));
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
      const speedK = this._speedFactor();

      // Only yaw is smoothed (shortest-arc); the car position is used directly
      // every frame so the camera can never fall behind at any speed.
      const yawDelta = Math.atan2(
        Math.sin(this.car.yaw - this._camYaw),
        Math.cos(this.car.yaw - this._camYaw)
      );
      this._camYaw += yawDelta * (1 - Math.exp(-CHASE_YAW_LERP * dt));

      this._chaseTargets(this._tmp, this._tmp2, speedK, this._camYaw);

      if (this._tmp.y < 0.9) this._tmp.y = 0.9;
      this.camera.position.copy(this._tmp);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(this._tmp2);

      // FOV: 54° idle → 62° at top speed
      this._setFov(FOV_MIN + speedK * (FOV_MAX - FOV_MIN));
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
    this._setFov(FOV_MAX);
    this._lastMode = mode;
  }
}
