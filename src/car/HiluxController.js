import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';

/* ------------------------------------------------------------------ *
 *  HiluxController.js
 *  Loads public/models/hilux_ready.glb (Draco) and drives it:
 *   - arcade car physics (throttle, brake/reverse, speed sensitive steering)
 *   - all four wheels roll with speed; front wheels steer
 *   - body pitch/roll from acceleration, braking, cornering and ground
 *   - driver door (door_fl) + tailgate smooth open/close animation
 * ------------------------------------------------------------------ */

const START_POSITION = new THREE.Vector3(0, 0, 30);

// Longitudinal model is in real SI units (m/s, m/s²).
const MAX_FORWARD_SPEED = 95 / 3.6; // 26.389 m/s = 95 km/h
const MAX_REVERSE_SPEED = 25 / 3.6; // 6.944 m/s = 25 km/h
// Linear taper from standstill to top speed: integrates to 0→95 km/h in ~6.0 s.
const FORWARD_ACCEL_LOW = 5.6; // m/s² at standstill
const FORWARD_ACCEL_HIGH = 3.4; // m/s² at 95 km/h
const BRAKE_DECEL = 14; // m/s² while slowing forward motion
const REVERSE_TAU = 0.55; // s; smooth build-up once stopped (brake still held)
const MAX_STEER_LOW = 0.55; // radians at standstill
const STEER_SPEED_FALLOFF = 0.62;
const STEER_INERTIA_LAM = 7.0; // rad/s – how fast the wheel tracks the target
// Heaviness: the 2-tonne Hilux body feels the road.
const SPRING_K = 55;   // spring constant (rad/s²)
const SPRING_C = 9.5;  // damping ratio (under-damped → soft bob)
const ACCEL_PITCH_GAIN = 0.0062;   // squat / dive magnitude
const TURN_ROLL_GAIN = 0.012;      // lean-out of corners
const BRAKE_DIVE_GAIN = 0.0072;    // extra nose-down on hard braking
const MICRO_VIB_AMPL = 0.0021;     // rad – chassis micro-tremor at speed
const MICRO_VIB_FREQ = 21;         // Hz – road vibration frequency

const DOOR_OPEN_ANGLE = 1.1; // ~63 deg around the vertical front hinge
const TAILGATE_OPEN_ANGLE = 1.22; // ~70 deg around the bottom hinge
const DOOR_TRAVEL_TIME = 0.95; // seconds for a full open/close sweep

const WORLD_LIMIT = 92; // keep the car on the test ground

// Step 3B — wheels follow the ground individually through a short suspension
// stroke around the chassis height; obstacles (houses, stalls, poles, trees)
// resolve as circle-vs-OBB/circle push-out with speed bleed.
const WHEEL_SUSPENSION_TRAVEL = 0.24; // metres up/down from resting hub height
const CAR_COLLISION_RADIUS = 1.22; // metres around the car centre
const COLLISION_SPEED_BLEED = 16; // 1/s exponential speed loss while touching

const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
const damping = (lambda, dt) => 1 - Math.exp(-lambda * dt);

export class HiluxController {
  constructor(scene, options = {}) {
    this.scene = scene;
    this.options = options;
    this.modelUrl = options.modelUrl ?? `${import.meta.env.BASE_URL}models/hilux_ready.glb`;

    this.root = new THREE.Group();
    this.root.name = 'HiluxRoot';
    this.root.position.copy(START_POSITION);
    scene.add(this.root);

    // Everything that leans with the suspension lives under this group.
    this.tilt = new THREE.Group();
    this.tilt.name = 'HiluxChassisTilt';
    this.root.add(this.tilt);

    // ----- driving state (plain data, meshes are only the view) -----
    this.speed = 0; // m/s, + forward, - reverse
    this.maxSpeed = MAX_FORWARD_SPEED; // m/s (95 km/h)
    this.maxReverseSpeed = MAX_REVERSE_SPEED; // m/s (25 km/h)
    this.yaw = 0; // rad, + turns left (front of car = -Z at yaw 0)
    this.steerAngle = 0; // front wheel angle, rad
    this.rollAngle = 0; // accumulated wheel spin, rad
    this.wheelRadius = 0.3806;
    this.wheelBase = 3.07;
    this.trackWidth = 1.57;

    this.longAccel = 0;
    this.pitch = 0;
    this.pitchVel = 0;
    this.roll = 0;
    this.rollVel = 0;
    this._vibPhase = 0; // micro-vibration phase accumulator

    this.doorProgress = 0; // 0 closed .. 1 open
    this.doorTarget = 0;
    this.doorEased = 0;

    this.ready = false;
    this.body = null;
    this.doors = {};
    this.tailgate = null;
    this.wheels = { fl: null, fr: null, rl: null, rr: null };
    this.frontWheels = [];
    this.allWheels = [];
    this.wheelLocals = {};
    // Step 3B debug + contact state
    this.wheelOffsets = { fl: 0, fr: 0, rl: 0, rr: 0 };
    this._tiltQuat = new THREE.Quaternion();
    this._tiltVec = new THREE.Vector3();
    this.colliding = false;
    this.collisionCount = 0;
    this.lastCollision = null;
  }

  /* ----------------------------- loading ----------------------------- */

  async load(onProgress, { maxRetries = 2 } = {}) {
    // three r187 DRACOLoader resolves its bundled WASM decoder files
    // automatically (Vite fingerprints them into the bundle). An explicit
    // path can still be passed in options, e.g. for a self-hosted decoder.
    const draco = new DRACOLoader();
    if (this.options?.dracoPath) draco.setDecoderPath(this.options.dracoPath);
    const loader = new GLTFLoader().setDRACOLoader(draco);

    let lastErr;
    let gltf;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (attempt > 0) onProgress?.(0.05 * attempt); // show retry progress
      try {
        gltf = await loader.loadAsync(this.modelUrl, (ev) => {
          if (onProgress && ev.total) onProgress(clamp(ev.loaded / ev.total, 0, 1));
        });
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        gltf = null;
        console.warn(`[Hilux] model load attempt ${attempt + 1} failed:`, err?.message);
      }
    }
    if (lastErr) throw lastErr;

    const model = gltf.scene;
    model.updateMatrixWorld(true);

    const names = [
      'body',
      'wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr',
      'door_fl', 'door_fr', 'door_rl', 'door_rr',
      'tailgate',
    ];
    const parts = {};
    for (const n of names) {
      const node = model.getObjectByName(n);
      if (!node) throw new Error(`Hilux model is missing part "${n}"`);
      parts[n] = node;
    }

    // Premium feel: shadows on every mesh and a slightly stronger IBL response.
    const maxAniso = this.scene.userData.maxAnisotropy ?? 8;
    model.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true;
      o.receiveShadow = true;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m) continue;
        if (m.map) m.map.anisotropy = maxAniso;
        if ('envMapIntensity' in m) m.envMapIntensity = 1.15;
        m.needsUpdate = true;
      }
    });

    // Wheels ride on the root (they steer / spin on their own axles).
    for (const [key, name] of [['fl', 'wheel_fl'], ['fr', 'wheel_fr'], ['rl', 'wheel_rl'], ['rr', 'wheel_rr']]) {
      const w = parts[name];
      this.root.add(w);
      w.rotation.order = 'YXZ'; // steer (Y) first, then roll (X)
      this.wheels[key] = w;
      this.allWheels.push(w);
      this.wheelLocals[key] = w.position.clone();
    }
    this.frontWheels = [this.wheels.fl, this.wheels.fr];

    // Body + doors + tailgate ride on the tilting chassis group.
    this.body = parts.body;
    this.tilt.add(this.body);
    this.doors = {
      fl: parts.door_fl,
      fr: parts.door_fr,
      rl: parts.door_rl,
      rr: parts.door_rr,
    };
    for (const key of Object.keys(this.doors)) this.tilt.add(this.doors[key]);
    this.tailgate = parts.tailgate;
    this.tilt.add(parts.tailgate);

    // Measure the real wheel radius and wheelbase from the model.
    const box = new THREE.Box3().setFromObject(parts.wheel_fl);
    const size = box.getSize(new THREE.Vector3());
    this.wheelRadius = Math.max(0.2, size.y * 0.5);
    this.wheelBase = Math.abs(this.wheels.fl.position.z - this.wheels.rl.position.z);
    this.trackWidth = Math.abs(this.wheels.fr.position.x - this.wheels.fl.position.x);

    // Make sure the doors start fully closed.
    this.doorProgress = 0;
    this.doorTarget = 0;
    this._applyDoorPose(0);

    this.ready = true;
    return this;
  }

  /** Place the car at a world pose (used by the village road start point). */
  setPose(x, z, yaw, ground) {
    const y = ground?.getGroundHeightAt ? ground.getGroundHeightAt(x, z) : 0;
    this.root.position.set(x, y, z);
    this.yaw = yaw ?? 0;
    this.root.rotation.y = this.yaw;
    this.speed = 0;
    this.longAccel = 0;
    this.pitch = 0;
    this.pitchVel = 0;
    this.roll = 0;
    this.rollVel = 0;
    this.colliding = false;
    for (const key of ['fl', 'fr', 'rl', 'rr']) {
      const w = this.wheels[key];
      const base = this.wheelLocals[key];
      if (w && base) w.position.copy(base);
      this.wheelOffsets[key] = 0;
    }
  }

  /* ------------------------------ input ------------------------------ */

  toggleDoors() {
    this.doorTarget = this.doorTarget > 0.5 ? 0 : 1;
    return this.doorTarget > 0.5;
  }

  setDoorOpen(open) {
    this.doorTarget = open ? 1 : 0;
  }

  get doorOpen() {
    return this.doorTarget > 0.5;
  }

  get speedKmh() {
    return Math.abs(this.speed) * 3.6;
  }

  /** Simulated 5-speed gearbox (N + 1..5) driven by car speed. */
  get gear() {
    if (this.speed < -0.05) return 'R'; // reverse holds R at every reverse speed
    const kmh = this.speedKmh;
    if (kmh < 1) return 'N';
    if (kmh < 18) return 1;
    if (kmh < 35) return 2;
    if (kmh < 55) return 3;
    if (kmh < 78) return 4;
    return 5;
  }

  get position() {
    return this.root.position;
  }

  get forwardVector() {
    return new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
  }

  /* ------------------------------ update ----------------------------- */

  /**
   * @param {number} dt seconds (already clamped)
   * @param {{steer:number, throttle:number, brake:number}} input
   *        steer: -1 left .. +1 right, throttle/brake: 0..1
   * @param {{getGroundHeightAt:(x:number,z:number)=>number}} ground
   */
  update(dt, input, ground) {
    if (!this.ready) return;
    dt = clamp(dt, 0, 0.05);

    const throttle = clamp(input?.throttle ?? 0, 0, 1);
    const brake = clamp(input?.brake ?? 0, 0, 1);
    const steerInput = clamp(input?.steer ?? 0, -1, 1);

    /* ---------------- longitudinal speed ---------------- */
    const prevSpeed = this.speed;

    // Longitudinal behaviour:
    //  - GAS   -> real m/s² acceleration, 0 → 95 km/h in ~6 s, top speed 26.39 m/s
    //  - BRAKE -> first brakes forward motion to a full stop, then — while the
    //             same press is still held — flows straight into reverse (no release)
    //  - idle  -> coasting drag
    if (throttle > 0) {
      const ratio = clamp(Math.max(this.speed, 0) / MAX_FORWARD_SPEED, 0, 1);
      const accel = (FORWARD_ACCEL_LOW + (FORWARD_ACCEL_HIGH - FORWARD_ACCEL_LOW) * ratio) * throttle;
      this.speed = Math.min(MAX_FORWARD_SPEED, this.speed + accel * dt);
    } else if (brake > 0) {
      if (this.speed > 0) {
        // Service brake: linear deceleration down to exactly zero.
        this.speed = Math.max(0, this.speed - BRAKE_DECEL * brake * dt);
      } else {
        // Already stopped (or reversing) while brake is still held: smoothly
        // build reverse speed without needing to lift and press again.
        const k = 1 - Math.exp(-dt / REVERSE_TAU);
        this.speed += (-MAX_REVERSE_SPEED - this.speed) * k;
      }
    } else {
      // coasting: natural drag decay
      const drag = 1.4 + 0.035 * this.speed * this.speed;
      const dec = Math.min(Math.abs(this.speed), drag * dt);
      this.speed -= Math.sign(this.speed) * dec;
      if (Math.abs(this.speed) < 0.02) this.speed = 0;
    }
    this.speed = clamp(this.speed, -MAX_REVERSE_SPEED, MAX_FORWARD_SPEED);
    if (Math.abs(this.speed) < 0.02 && throttle === 0 && brake === 0) this.speed = 0;

    /* ---------------- steering (speed-weighted) ---------------- */
    const speedAbs = Math.abs(this.speed);
    // Steering becomes noticeably heavier as speed rises:
    // the same wheel angle at 90 km/h turns the car much less than at 10 km/h.
    const speedFactor = 1 - STEER_SPEED_FALLOFF * clamp(speedAbs / MAX_FORWARD_SPEED, 0, 1);
    const steerLimit = MAX_STEER_LOW * speedFactor;
    // input.steer = +1 (right) -> negative wheel yaw; -1 (left) -> positive yaw
    const targetSteer = -steerInput * steerLimit;
    // Heavier inertia at speed: the wheel takes longer to swing (real 2-t feel)
    const steerLam = STEER_INERTIA_LAM * (1 - 0.45 * clamp(speedAbs / MAX_FORWARD_SPEED, 0, 1));
    this.steerAngle += (targetSteer - this.steerAngle) * damping(steerLam, dt);

    /* ---------------- yaw + position ---------------- */
    const yawRate = (this.speed / this.wheelBase) * Math.tan(this.steerAngle);
    this.yaw += yawRate * dt;
    this.root.rotation.y = this.yaw;

    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    this.root.position.x += -sinY * this.speed * dt;
    this.root.position.z += -cosY * this.speed * dt;

    // Soft world boundary: an invisible edge cushions the Hilux. Inside the
    // outer ring the car is gently held back and bled of speed; only if it
    // still overruns the outer radius is it clamped and stopped.
    let clamped = false;
    const maxR = ground?.boundaryRadius ?? 0;
    if (maxR > 0) {
      const px = this.root.position.x;
      const pz = this.root.position.z;
      let r = Math.hypot(px, pz);
      if (r > 0.001) {
        const softR = maxR - 28;
        if (r > softR) {
          const t = clamp((r - softR) / 28, 0, 1);
          const nx = px / r;
          const nz = pz / r;
          if (r < maxR) {
            // ease the nose back toward the playable area and bleed speed smoothly
            const push = (t * t) * (2.5 + speedAbs * 0.55) * dt;
            this.root.position.x -= nx * push;
            this.root.position.z -= nz * push;
            this.speed *= Math.exp(-(0.35 + 3.1 * t * t) * dt);
          } else {
            this.root.position.x = nx * maxR;
            this.root.position.z = nz * maxR;
            this.speed *= 0.55;
            clamped = true;
          }
          r = Math.hypot(this.root.position.x, this.root.position.z);
        }
      }
    } else {
      if (this.root.position.x > WORLD_LIMIT) { this.root.position.x = WORLD_LIMIT; clamped = true; }
      if (this.root.position.x < -WORLD_LIMIT) { this.root.position.x = -WORLD_LIMIT; clamped = true; }
      if (this.root.position.z > WORLD_LIMIT) { this.root.position.z = WORLD_LIMIT; clamped = true; }
      if (this.root.position.z < -WORLD_LIMIT) { this.root.position.z = -WORLD_LIMIT; clamped = true; }
      if (clamped) this.speed *= 0.4;
    }

    /* ---------------- landmark / tree collision ---------------- */
    this.colliding = false;
    this.lastCollision = null;
    const colliders = ground?.colliders;
    if (colliders && colliders.length) {
      const bodyR = CAR_COLLISION_RADIUS;
      const startX = this.root.position.x;
      const startZ = this.root.position.z;
      let ox = startX;
      let oz = startZ;
      for (let pass = 0; pass < 2; pass++) {
        for (let ci = 0; ci < colliders.length; ci++) {
          const c = colliders[ci];
          const dx = ox - c.x;
          const dz = oz - c.z;
          if (c.kind === 'circle') {
            const minD = c.r + bodyR;
            const d2 = dx * dx + dz * dz;
            if (d2 < minD * minD) {
              const d = Math.sqrt(d2) || 1e-4;
              const push = minD - d;
              ox += (dx / d) * push;
              oz += (dz / d) * push;
              this.colliding = true;
              this.lastCollision = { id: c.id, type: c.type };
            }
          } else {
            const cos = Math.cos(c.yaw);
            const sin = Math.sin(c.yaw);
            // world → collider local
            const lx = dx * cos - dz * sin;
            const lz = dx * sin + dz * cos;
            const qx = clamp(lx, -c.halfW, c.halfW);
            const qz = clamp(lz, -c.halfD, c.halfD);
            const ex = lx - qx;
            const ez = lz - qz;
            const d2 = ex * ex + ez * ez;
            if (d2 < bodyR * bodyR) {
              let nlx; let nlz; let push;
              if (d2 > 1e-8) {
                const d = Math.sqrt(d2);
                nlx = ex / d; nlz = ez / d; push = bodyR - d;
              } else {
                // car centre is inside the box: exit along the shallowest axis
                const penX = c.halfW - Math.abs(lx);
                const penZ = c.halfD - Math.abs(lz);
                if (penX < penZ) { nlx = lx >= 0 ? 1 : -1; nlz = 0; push = bodyR + penX; }
                else { nlx = 0; nlz = lz >= 0 ? 1 : -1; push = bodyR + penZ; }
              }
              // local normal → world
              ox += (nlx * cos + nlz * sin) * push;
              oz += (-nlx * sin + nlz * cos) * push;
              this.colliding = true;
              this.lastCollision = { id: c.id, type: c.type };
            }
          }
        }
      }
      if (ox !== startX || oz !== startZ) {
        this.root.position.x = ox;
        this.root.position.z = oz;
        this.collisionCount++;
        this.speed *= Math.exp(-COLLISION_SPEED_BLEED * dt);
        if (Math.abs(this.speed) < 0.6) this.speed = 0;
      }
    }

    /* ---------------- ground contact & body attitude ---------------- */
    const cx = this.root.position.x;
    const cz = this.root.position.z;
    const wheelWorld = (key) => {
      const l = this.wheelLocals[key];
      // rotate local (x, z) by yaw around Y
      const wx = cx + l.x * cosY + l.z * sinY;
      const wz = cz - l.x * sinY + l.z * cosY;
      return ground.getGroundHeightAt(wx, wz);
    };
    const hFL = wheelWorld('fl');
    const hFR = wheelWorld('fr');
    const hRL = wheelWorld('rl');
    const hRR = wheelWorld('rr');
    const frontAvg = (hFL + hFR) / 2;
    const rearAvg = (hRL + hRR) / 2;
    const leftAvg = (hFL + hRL) / 2;
    const rightAvg = (hFR + hRR) / 2;
    const groundY = (hFL + hFR + hRL + hRR) / 4;

    // Chassis height follows the four-wheel mean directly; each wheel then
    // takes its own suspension offset below so no wheel floats or sinks.
    this.root.position.y = groundY;

    // front higher -> nose up (+X rotation); right higher -> right side up (+Z rotation)
    const groundPitch = Math.atan2(frontAvg - rearAvg, this.wheelBase);
    const groundRoll = Math.atan2(rightAvg - leftAvg, this.trackWidth);

    const rawAccel = (this.speed - prevSpeed) / Math.max(dt, 1e-4);
    this.longAccel += (rawAccel - this.longAccel) * damping(6, dt);
    const latAccel = this.speed * yawRate; // + when turning left
    const braking = brake > 0 && this.speed > 0.5;

    // Heaviness: squat on throttle, nose-dive on brake, lean out of corners.
    // BRAKE is weighted more strongly than GAS (the front carries the load).
    const accelPitch = clamp(this.longAccel * ACCEL_PITCH_GAIN, -0.085, 0.06);
    const brakeDive = braking ? BRAKE_DIVE_GAIN * clamp(this.speed / MAX_FORWARD_SPEED, 0, 1) : 0;
    const turnRoll = clamp(-latAccel * TURN_ROLL_GAIN, -0.09, 0.09);

    const targetPitch = groundPitch + accelPitch - brakeDive;
    const targetRoll = groundRoll + turnRoll;

    // Under-damped spring (soft 2-tonne body): slow settling with a gentle bob
    this.pitchVel += ((targetPitch - this.pitch) * SPRING_K - this.pitchVel * SPRING_C) * dt;
    this.pitch += this.pitchVel * dt;
    this.rollVel += ((targetRoll - this.roll) * SPRING_K - this.rollVel * SPRING_C) * dt;
    this.roll += this.rollVel * dt;
    this.pitch = clamp(this.pitch, -0.16, 0.16);
    this.roll = clamp(this.roll, -0.16, 0.16);

    // Micro-vibration: subtle chassis tremor that grows with speed
    const vibStrength = clamp(speedAbs / MAX_FORWARD_SPEED, 0, 1) ** 1.4;
    if (vibStrength > 0.01) {
      this._vibPhase += MICRO_VIB_FREQ * Math.PI * 2 * dt;
      const vib = Math.sin(this._vibPhase) * MICRO_VIB_AMPL * vibStrength;
      const vibRoll = Math.cos(this._vibPhase * 1.31) * MICRO_VIB_AMPL * 0.6 * vibStrength;
      this.tilt.rotation.x = this.pitch + vib;
      this.tilt.rotation.z = this.roll + vibRoll;
    } else {
      this.tilt.rotation.x = this.pitch;
      this.tilt.rotation.z = this.roll;
    }

    /* ---------------- wheels: roll + steer ---------------- */
    this.rollAngle -= (this.speed * dt) / this.wheelRadius;
    if (this.rollAngle > Math.PI * 2) this.rollAngle -= Math.PI * 2;
    if (this.rollAngle < -Math.PI * 2) this.rollAngle += Math.PI * 2;
    for (const w of this.allWheels) w.rotation.x = this.rollAngle;
    for (const w of this.frontWheels) w.rotation.y = this.steerAngle;

    /* ---------------- per-wheel suspension travel (ground contact) ---------------- */
    // Wheels hang from the tilted chassis, so solve each wheel's vertical
    // offset in the tilt frame: hubWorldY - radius = ground under THAT wheel.
    const wheelHeights = { fl: hFL, fr: hFR, rl: hRL, rr: hRR };
    const q = this._tiltQuat.setFromEuler(this.tilt.rotation);
    const v = this._tiltVec;
    const rotYy = 1 - 2 * (q.x * q.x + q.z * q.z); // world-Y component of local +Y
    for (const key of ['fl', 'fr', 'rl', 'rr']) {
      const w = this.wheels[key];
      const base = this.wheelLocals[key];
      if (!w || !base) continue;
      v.set(base.x, base.y, base.z).applyQuaternion(q);
      const raw = (wheelHeights[key] + this.wheelRadius - groundY - v.y) / Math.max(rotYy, 0.5);
      const off = clamp(raw, -WHEEL_SUSPENSION_TRAVEL, WHEEL_SUSPENSION_TRAVEL);
      w.position.x = base.x;
      w.position.z = base.z;
      w.position.y = base.y + off;
      this.wheelOffsets[key] = off;
    }

    /* ---------------- doors + tailgate ---------------- */
    const dir = Math.sign(this.doorTarget - this.doorProgress);
    if (dir !== 0) {
      const step = (dt / DOOR_TRAVEL_TIME) * dir;
      this.doorProgress = clamp(this.doorProgress + step, 0, 1);
    }
    this._applyDoorPose(this.doorProgress);
  }

  /** Per-wheel ground contact read-out (for tests / ?debug). */
  getWheelContactDebug(ground) {
    const cx = this.root.position.x;
    const cz = this.root.position.z;
    const cosY = Math.cos(this.yaw);
    const sinY = Math.sin(this.yaw);
    const out = {};
    const q = this._tiltQuat.setFromEuler(this.tilt.rotation);
    const v = this._tiltVec;
    for (const key of ['fl', 'fr', 'rl', 'rr']) {
      const l = this.wheelLocals[key];
      const w = this.wheels[key];
      if (!l || !w) continue;
      const wx = cx + l.x * cosY + l.z * sinY;
      const wz = cz - l.x * sinY + l.z * cosY;
      const h = ground.getGroundHeightAt(wx, wz);
      // true rendered hub height: wheel position rotated by the chassis tilt
      v.copy(w.position).applyQuaternion(q);
      const hubY = this.root.position.y + v.y;
      const wheelBottom = hubY - this.wheelRadius;
      out[key] = {
        wx, wz, hubY, wheelBottom, groundY: h,
        clearance: wheelBottom - h, offsetY: w.position.y - l.y,
      };
    }
    return out;
  }

  _applyDoorPose(t) {
    const eased = t * t * (3 - 2 * t); // smooth ease-in / ease-out
    this.doorEased = eased;
    // The four door nodes hinge on the side edges; left doors (x < 0)
    // swing outward to -X, right doors swing outward to +X.
    for (const key of ['fl', 'fr', 'rl', 'rr']) {
      const door = this.doors[key];
      if (door) {
        const sign = door.position.x < 0 ? -1 : 1;
        door.rotation.y = sign * DOOR_OPEN_ANGLE * eased;
      }
    }
    if (this.tailgate) this.tailgate.rotation.x = TAILGATE_OPEN_ANGLE * eased;
  }
}
