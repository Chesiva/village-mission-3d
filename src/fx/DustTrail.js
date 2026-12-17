import * as THREE from 'three';

/* ------------------------------------------------------------------ *
 *  DustTrail.js
 *  Soft red-soil dust puffs from the two rear wheels whenever the Hilux
 *  drives fast off the tar road (dirt shoulder, grass or paddy fields).
 *  One THREE.Points draw call with a tiny custom shader for per-particle
 *  size + alpha fading.
 * ------------------------------------------------------------------ */

const MAX_PARTICLES = 160;

const VERT = `
  attribute float aAlpha;
  attribute float aSize;
  attribute vec3 aColor;
  uniform float uScale;
  varying float vAlpha;
  varying vec3 vColor;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = clamp(aSize * uScale / max(0.6, -mv.z), 1.0, 190.0);
    vAlpha = aAlpha;
    vColor = aColor;
  }
`;

const FRAG = `
  varying float vAlpha;
  varying vec3 vColor;
  void main() {
    vec2 p = gl_PointCoord - vec2(0.5);
    float d = length(p);
    float a = smoothstep(0.5, 0.06, d) * vAlpha;
    if (a < 0.004) discard;
    gl_FragColor = vec4(vColor, a);
  }
`;

const clamp = (v, a, b) => Math.min(Math.max(v, a), b);

export class DustTrail {
  constructor(scene) {
    this.scene = scene;
    this._pos = new Float32Array(MAX_PARTICLES * 3);
    this._alpha = new Float32Array(MAX_PARTICLES);
    this._size = new Float32Array(MAX_PARTICLES);
    this._color = new Float32Array(MAX_PARTICLES * 3);

    this._pPos = new Float32Array(MAX_PARTICLES * 3);
    this._pVel = new Float32Array(MAX_PARTICLES * 3);
    this._pAge = new Float32Array(MAX_PARTICLES);
    this._pLife = new Float32Array(MAX_PARTICLES);
    this._pSize0 = new Float32Array(MAX_PARTICLES);
    this._pSize1 = new Float32Array(MAX_PARTICLES);
    this._pAlpha = new Float32Array(MAX_PARTICLES);
    this._pAlive = new Uint8Array(MAX_PARTICLES);
    this._cursor = 0;
    this._accum = 0;
    this._toggle = 0;
    this.emitted = 0;
    this.emitting = false;
    this.lastDustFactor = 0;

    const geo = new THREE.BufferGeometry();
    this._posAttr = new THREE.BufferAttribute(this._pos, 3).setUsage(THREE.DynamicDrawUsage);
    this._alphaAttr = new THREE.BufferAttribute(this._alpha, 1).setUsage(THREE.DynamicDrawUsage);
    this._sizeAttr = new THREE.BufferAttribute(this._size, 1).setUsage(THREE.DynamicDrawUsage);
    this._colorAttr = new THREE.BufferAttribute(this._color, 3).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this._posAttr);
    geo.setAttribute('aAlpha', this._alphaAttr);
    geo.setAttribute('aSize', this._sizeAttr);
    geo.setAttribute('aColor', this._colorAttr);
    geo.setDrawRange(0, MAX_PARTICLES);

    this._material = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 1000 } },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.NormalBlending,
    });

    this.points = new THREE.Points(geo, this._material);
    this.points.name = 'VillageDustTrail';
    this.points.frustumCulled = false;
    this.points.renderOrder = 6;
    this.scene.add(this.points);
  }

  _emit(x, y, z, vx, vy, vz, sizeStart, sizeEnd, alpha, warm) {
    const i = this._cursor;
    this._cursor = (this._cursor + 1) % MAX_PARTICLES;
    const i3 = i * 3;
    this._pPos[i3] = x;
    this._pPos[i3 + 1] = y;
    this._pPos[i3 + 2] = z;
    this._pVel[i3] = vx;
    this._pVel[i3 + 1] = vy;
    this._pVel[i3 + 2] = vz;
    this._pAge[i] = 0;
    this._pLife[i] = 1.15 + Math.random() * 0.95;
    this._pSize0[i] = sizeStart;
    this._pSize1[i] = sizeEnd;
    this._pAlpha[i] = alpha;
    this._pAlive[i] = 1;
    // terracotta red soil → dusty pale ochre
    this._color[i3] = warm ? 0.76 : 0.66;
    this._color[i3 + 1] = warm ? 0.47 : 0.39;
    this._color[i3 + 2] = warm ? 0.28 : 0.23;
    this.emitted++;
  }

  update(dt, car, ground, camera, renderer) {
    const bufH = renderer?.domElement?.height || 800;
    const fov = (camera?.fov || 60) * Math.PI / 180;
    this._material.uniforms.uScale.value = bufH / (2 * Math.tan(fov * 0.5));

    // Advance live puffs.
    let active = 0;
    const drag = Math.exp(-0.85 * dt);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      if (!this._pAlive[i]) {
        this._alpha[i] = 0;
        this._size[i] = 0;
        continue;
      }
      this._pAge[i] += dt;
      const t = this._pAge[i] / this._pLife[i];
      if (t >= 1) {
        this._pAlive[i] = 0;
        this._alpha[i] = 0;
        this._size[i] = 0;
        continue;
      }
      active++;
      const i3 = i * 3;
      this._pVel[i3] *= drag;
      this._pVel[i3 + 2] *= drag;
      this._pPos[i3] += this._pVel[i3] * dt;
      this._pPos[i3 + 1] += this._pVel[i3 + 1] * dt;
      this._pPos[i3 + 2] += this._pVel[i3 + 2] * dt;
      const grow = 1 - (1 - t) * (1 - t);
      const size = this._pSize0[i] + (this._pSize1[i] - this._pSize0[i]) * grow;
      const fadeIn = clamp(t / 0.12, 0, 1);
      const fadeOut = Math.pow(1 - t, 1.05);
      this._pos[i3] = this._pPos[i3];
      this._pos[i3 + 1] = this._pPos[i3 + 1];
      this._pos[i3 + 2] = this._pPos[i3 + 2];
      this._size[i] = size;
      this._alpha[i] = this._pAlpha[i] * fadeIn * fadeOut;
    }

    // Emit from the two rear wheels only while moving fast off asphalt.
    let dust = 0;
    let rl = null;
    let rr = null;
    let speedAbs = 0;
    let yaw = 0;
    if (car?.ready && car.root && car.wheelLocals?.rl && car.wheelLocals?.rr && ground?.getDustFactorAt) {
      speedAbs = Math.abs(car.speed || 0);
      yaw = car.yaw || 0;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const cx = car.root.position.x;
      const cz = car.root.position.z;
      const wheelAt = (loc) => {
        const wx = cx + loc.x * cosY + loc.z * sinY;
        const wz = cz - loc.x * sinY + loc.z * cosY;
        const wy = ground.getGroundHeightAt(wx, wz);
        const f = ground.getDustFactorAt(wx, wz);
        return { wx, wy, wz, f };
      };
      rl = wheelAt(car.wheelLocals.rl);
      rr = wheelAt(car.wheelLocals.rr);
      dust = Math.max(rl.f, rr.f);
    }
    this.lastDustFactor = dust;
    const emitting = speedAbs > 4.0 && dust > 0.05;
    this.emitting = emitting;

    if (emitting) {
      const rate = dust * (2.2 + speedAbs * 2.6);
      this._accum += rate * dt;
      let toEmit = Math.min(6, Math.floor(this._accum));
      this._accum -= toEmit;
      if (this._accum > 2.5) this._accum = 0;
      if (toEmit > 0) {
        const fx = -Math.sin(yaw);
        const fz = -Math.cos(yaw);
        const dir = -Math.sign(car.speed || 1);
        for (let e = 0; e < toEmit; e++) {
          this._toggle++;
          let w = (this._toggle & 1) ? rl : rr;
          // prefer the wheel actually on dirt/grass
          if (w.f < 0.05) w = w === rl ? rr : rl;
          if (w.f < 0.05) continue;
          const jitterX = (Math.random() - 0.5) * 0.9;
          const jitterZ = (Math.random() - 0.5) * 0.45;
          const back = 0.5 + speedAbs * 0.055;
          const sideX = -fz * jitterX;
          const sideZ = fx * jitterX;
          const outX = w === rl ? -Math.cos(yaw) : Math.cos(yaw);
          const outZ = w === rl ? Math.sin(yaw) : -Math.sin(yaw);
          const outX0 = outX;
          const outZ0 = outZ;
          const out = 2.3 + Math.random() * 1.6;
          const vx = fx * dir * back + sideX + outX * out + jitterZ * 0.3;
          const vz = fz * dir * back + sideZ + outZ * out + (Math.random() - 0.5) * 0.3;
          const vy = 2.4 + Math.random() * 1.8;
          const s0 = 0.8 + Math.random() * 0.45;
          const s1 = 3.9 + Math.random() * 1.8;
          const alpha = (0.54 + Math.random() * 0.22) * w.f;
          this._emit(
            w.wx + outX0 * 0.32 + jitterX * 0.4,
            w.wy + 0.28 + Math.random() * 0.12,
            w.wz + outZ0 * 0.32 + jitterZ * 0.4,
            vx, vy, vz, s0, s1, alpha, Math.random() > 0.45
          );
        }
      }
    } else {
      this._accum = Math.min(this._accum, 0.5);
    }

    this.activeCount = active;
    this._posAttr.needsUpdate = true;
    this._alphaAttr.needsUpdate = true;
    this._sizeAttr.needsUpdate = true;
    this._colorAttr.needsUpdate = true;
  }

  /** Clear every live puff (used when teleporting / resetting the car). */
  reset() {
    this._pAlive.fill(0);
    this._pAge.fill(0);
    this._alpha.fill(0);
    this._size.fill(0);
    this._accum = 0;
    this._toggle = 0;
    this.emitted = 0;
    this.emitting = false;
    this.activeCount = 0;
    this.lastDustFactor = 0;
    this._posAttr.needsUpdate = true;
    this._alphaAttr.needsUpdate = true;
    this._sizeAttr.needsUpdate = true;
    this._colorAttr.needsUpdate = true;
  }

  getDebugInfo() {
    return {
      active: this.activeCount || 0,
      emitted: this.emitted,
      emitting: this.emitting,
      dustFactor: this.lastDustFactor,
      pooled: MAX_PARTICLES,
    };
  }
}
