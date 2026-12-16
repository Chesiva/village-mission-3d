import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/* ------------------------------------------------------------------ *
 *  TestGround.js
 *  A clean driving-test yard: wide asphalt pad, surrounding dirt,
 *  curved test markings, a slalom lane, a skid-pad ring, a checkered
 *  start line and two striped speed breakers (with real height).
 *  Also owns the sky / PMREM environment, sun light and shadows.
 * ------------------------------------------------------------------ */

const PAD = { halfW: 20, halfD: 54, centerZ: -6, radius: 12 };
const DIRT_Y = -0.02;
const LINE_Y = 0.012;

const SPEED_BREAKERS = [
  { x: 0, z: 10, halfWidth: 7.2, halfLength: 0.85, height: 0.16 },
  { x: 0, z: -16, halfWidth: 7.2, halfLength: 0.95, height: 0.19 },
];

/* ----------------------------- helpers ---------------------------- */

function makeNoiseTexture(size, pixelFn, { repeat = [1, 1], anisotropy = 8 } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const data = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const [r, g, b] = pixelFn(x, y);
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat[0], repeat[1]);
  tex.anisotropy = anisotropy;
  return tex;
}

/** Simple seeded PRNG so the yard looks identical on every load. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function roundedRectShape(w, h, r) {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false);
  s.lineTo(x + w, y + h - r);
  s.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2, false);
  s.lineTo(x + r, y + h);
  s.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(x, y + r);
  s.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false);
  return s;
}

/** Signed distance to the rounded asphalt pad (negative = inside). */
function padSDF(x, z) {
  const qx = Math.abs(x) - (PAD.halfW - PAD.radius);
  const qz = Math.abs(z - PAD.centerZ) - (PAD.halfD - PAD.radius);
  const ax = Math.max(qx, 0);
  const az = Math.max(qz, 0);
  return Math.hypot(ax, az) + Math.min(Math.max(qx, qz), 0) - PAD.radius;
}

/**
 * Flat painted line ribbon following a polyline of {x, z} points.
 * Returns a non-indexed BufferGeometry (position + normal) so several
 * ribbons can be merged into one draw call.
 */
function ribbonGeometry(points, width, y = LINE_Y) {
  const positions = [];
  const normals = [];
  const half = width / 2;
  const n = points.length;
  const normalsXZ = [];
  for (let i = 0; i < n; i++) {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(n - 1, i + 1)];
    let tx = next.x - prev.x;
    let tz = next.z - prev.z;
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    normalsXZ.push({ x: -tz, z: tx });
  }
  for (let i = 0; i < n - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const n0 = normalsXZ[i];
    const n1 = normalsXZ[i + 1];
    const a = [p0.x + n0.x * half, y, p0.z + n0.z * half]; // left
    const b = [p0.x - n0.x * half, y, p0.z - n0.z * half]; // right
    const c = [p1.x + n1.x * half, y, p1.z + n1.z * half];
    const d = [p1.x - n1.x * half, y, p1.z - n1.z * half];
    // two triangles, wound so the face normal points up (+Y)
    positions.push(...b, ...a, ...c, ...b, ...c, ...d);
    for (let k = 0; k < 6; k++) normals.push(0, 1, 0);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  return geo;
}

function linePoints(fn, t0, t1, steps) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = t0 + ((t1 - t0) * i) / steps;
    const p = fn(t);
    pts.push({ x: p.x, z: p.z });
  }
  return pts;
}

/* ------------------------------ class ----------------------------- */

export class TestGround {
  constructor(scene, renderer) {
    this.scene = scene;
    this.renderer = renderer;
    this.bumps = SPEED_BREAKERS;
    this.pad = PAD;

    this._initSky();
    this._initLights();
    this._initGround();
    this._initLines();
    this._initBumps();
    this._initProps();
  }

  /* ------------------------- public API ------------------------- */

  /** Ground height (metres) at any XZ point, including the two speed breakers. */
  getGroundHeightAt(x, z) {
    const d = padSDF(x, z);
    // smooth blend from the asphalt pad (y = 0) down to the dirt apron
    const blend = THREE.MathUtils.smoothstep(d, 0, 1.5);
    let h = DIRT_Y * blend;
    for (const b of this.bumps) {
      const dx = Math.abs(x - b.x);
      const dz = Math.abs(z - b.z);
      if (dx <= b.halfWidth && dz <= b.halfLength) {
        h += b.height * 0.5 * (1 + Math.cos((Math.PI * dz) / b.halfLength));
      }
    }
    return h;
  }

  /** Keep the shadow frustum centred on the car while it drives around. */
  updateSunTarget(target) {
    this.sun.position.copy(target).addScaledVector(this.sunDir, 55);
    this.sun.target.position.set(target.x, 0, target.z);
    this.sun.target.updateMatrixWorld();
  }

  /* --------------------------- sky + IBL ------------------------- */

  _initSky() {
    const elevation = 34;
    const azimuth = 215; // sun ahead-left of the starting car (front = -Z)
    const phi = THREE.MathUtils.degToRad(90 - elevation);
    const theta = THREE.MathUtils.degToRad(azimuth);
    this.sunDir = new THREE.Vector3().setFromSphericalCoords(1, phi, theta);

    const skyUniforms = {
      turbidity: 2.6,
      rayleigh: 1.35,
      mieCoefficient: 0.003,
      mieDirectionalG: 0.8,
      sunPosition: this.sunDir.clone(),
    };

    // Visible sky dome in the main scene
    const sky = new Sky();
    sky.scale.setScalar(900);
    sky.material.uniforms.turbidity.value = skyUniforms.turbidity;
    sky.material.uniforms.rayleigh.value = skyUniforms.rayleigh;
    sky.material.uniforms.mieCoefficient.value = skyUniforms.mieCoefficient;
    sky.material.uniforms.mieDirectionalG.value = skyUniforms.mieDirectionalG;
    sky.material.uniforms.sunPosition.value.copy(skyUniforms.sunPosition);
    this.scene.add(sky);

    // Image-based lighting from an off-screen copy of the same sky
    const envScene = new THREE.Scene();
    const envSky = new Sky();
    envSky.scale.setScalar(600);
    envSky.material.uniforms.turbidity.value = skyUniforms.turbidity;
    envSky.material.uniforms.rayleigh.value = skyUniforms.rayleigh;
    envSky.material.uniforms.mieCoefficient.value = skyUniforms.mieCoefficient;
    envSky.material.uniforms.mieDirectionalG.value = skyUniforms.mieDirectionalG;
    envSky.material.uniforms.sunPosition.value.copy(skyUniforms.sunPosition);
    envScene.add(envSky);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader?.();
    const envRT = pmrem.fromScene(envScene, 0, 0.1, 1000);
    this.scene.environment = envRT.texture;
    this.scene.environmentIntensity = 0.7;
    this.envRenderTarget = envRT;
    pmrem.dispose();
    envSky.geometry.dispose();
    envSky.material.dispose();

    this.scene.fog = new THREE.Fog(0xcfd9e4, 75, 290);
  }

  _initLights() {
    const hemi = new THREE.HemisphereLight(0xbcd3ff, 0x5e4c38, 0.28);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff0d8, 3.3);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = 150;
    sun.shadow.camera.left = -26;
    sun.shadow.camera.right = 26;
    sun.shadow.camera.top = 26;
    sun.shadow.camera.bottom = -26;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.035;
    this.scene.add(sun);
    this.scene.add(sun.target);
    this.sun = sun;
    this.updateSunTarget(new THREE.Vector3(0, 0, 30));
  }

  /* ---------------------------- ground ---------------------------- */

  _initGround() {
    const rand = mulberry32(1337);

    // Asphalt: dark aggregate with fine speckles and a few light patches
    const asphaltMap = makeNoiseTexture(
      512,
      (x, y) => {
        const n = Math.sin(x * 0.11 + Math.sin(y * 0.07) * 2.1) * 4 + Math.sin(y * 0.17) * 3;
        const speck = rand() < 0.085 ? (rand() - 0.35) * 46 : 0;
        const v = 46 + n + speck + (rand() - 0.5) * 8;
        return [v * 0.97, v * 0.98, v * 1.03];
      },
      { repeat: [1, 1] }
    );
    const canvas = asphaltMap.image;
    const ctx = canvas.getContext('2d');
    // subtle tar patches and aggregate flecks
    for (let i = 0; i < 90; i++) {
      const x = rand() * 512;
      const y = rand() * 512;
      const rad = 14 + rand() * 46;
      const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
      const bright = rand() > 0.5;
      g.addColorStop(0, bright ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.06)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    }
    for (let i = 0; i < 1400; i++) {
      const v = rand() > 0.5 ? 'rgba(215,220,228,0.22)' : 'rgba(10,10,12,0.3)';
      ctx.fillStyle = v;
      const s = 0.6 + rand() * 1.3;
      ctx.fillRect(rand() * 512, rand() * 512, s, s);
    }
    asphaltMap.needsUpdate = true;
    asphaltMap.repeat.set(0.16, 0.16);

    // Dirt: warm earth with pebbles and dry-grass flecks
    const dirtRand = mulberry32(4242);
    const dirtMap = makeNoiseTexture(
      512,
      (x, y) => {
        const und = Math.sin(x * 0.045) * Math.cos(y * 0.052) * 9;
        const grain = (dirtRand() - 0.5) * 22;
        return [156 + und + grain, 123 + und * 0.85 + grain * 0.85, 88 + und * 0.65 + grain * 0.65];
      },
      { repeat: [36, 36], anisotropy: 4 }
    );
    const dctx = dirtMap.image.getContext('2d');
    for (let i = 0; i < 900; i++) {
      const x = dirtRand() * 512;
      const y = dirtRand() * 512;
      const r = 0.8 + dirtRand() * 2.6;
      const light = dirtRand() > 0.45;
      dctx.fillStyle = light ? 'rgba(214,188,150,0.35)' : 'rgba(84,60,38,0.4)';
      dctx.beginPath();
      dctx.ellipse(x, y, r, r * (0.5 + dirtRand() * 0.6), dirtRand() * 3.14, 0, Math.PI * 2);
      dctx.fill();
    }
    for (let i = 0; i < 420; i++) {
      const x = dirtRand() * 512;
      const y = dirtRand() * 512;
      dctx.strokeStyle = dirtRand() > 0.5 ? 'rgba(112,120,64,0.4)' : 'rgba(135,128,76,0.32)';
      dctx.lineWidth = 0.8 + dirtRand() * 0.8;
      dctx.beginPath();
      dctx.moveTo(x, y);
      dctx.lineTo(x + (dirtRand() - 0.5) * 7, y - 2 - dirtRand() * 6);
      dctx.stroke();
    }
    dirtMap.needsUpdate = true;

    const dirt = new THREE.Mesh(
      new THREE.PlaneGeometry(280, 280),
      new THREE.MeshStandardMaterial({ map: dirtMap, roughness: 1.0, metalness: 0.0 })
    );
    dirt.rotation.x = -Math.PI / 2;
    dirt.position.y = DIRT_Y;
    dirt.receiveShadow = true;
    dirt.name = 'DirtGround';
    this.scene.add(dirt);

    const padShape = roundedRectShape(PAD.halfW * 2, PAD.halfD * 2, PAD.radius);
    const padGeo = new THREE.ShapeGeometry(padShape, 24);
    const pad = new THREE.Mesh(
      padGeo,
      new THREE.MeshStandardMaterial({ map: asphaltMap, roughness: 0.9, metalness: 0.02 })
    );
    pad.rotation.x = -Math.PI / 2;
    pad.position.set(0, 0, PAD.centerZ);
    pad.receiveShadow = true;
    pad.name = 'AsphaltPad';
    this.scene.add(pad);
  }

  /* ------------------------ painted lines ------------------------ */

  _initLines() {
    const white = new THREE.MeshStandardMaterial({
      color: 0xf2efe6,
      roughness: 0.55,
      metalness: 0.0,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const yellow = new THREE.MeshStandardMaterial({
      color: 0xf5c22c,
      roughness: 0.55,
      metalness: 0.0,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    /* 1) Stadium loop line: two straights + two semicircle ends (radius 7). */
    const R = 7;
    const Z0 = 34;
    const Z1 = -34;
    const loopPts = [];
    const pushLine = (x0, z0, x1, z1, steps) => {
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        loopPts.push({ x: x0 + (x1 - x0) * t, z: z0 + (z1 - z0) * t });
      }
    };
    const pushArc = (cx, cz, r, a0, a1, steps) => {
      for (let i = 0; i <= steps; i++) {
        const a = a0 + ((a1 - a0) * i) / steps;
        loopPts.push({ x: cx + r * Math.cos(a), z: cz + r * Math.sin(a) });
      }
    };
    pushLine(R, Z0, R, Z1, 68);
    pushArc(0, Z1, R, 0, -Math.PI, 40);
    pushLine(-R, Z1, -R, Z0, 68);
    pushArc(0, Z0, R, Math.PI, 0, 40);
    const loopGeo = ribbonGeometry(loopPts, 0.2);

    /* 2) Dashed centre line down the straight. */
    const dashes = [];
    for (let z = 30; z > -30; z -= 4.2) {
      dashes.push(ribbonGeometry([{ x: 0, z }, { x: 0, z: z - 2.1 }], 0.14));
    }
    const dashGeo = mergeGeometries(dashes, false);

    /* 3) Slalom S-curves on the right-hand apron (two weaving guide lines). */
    const slalomX = (z) => 13.3 + 2.6 * Math.sin((2 * Math.PI * z) / 20);
    const slalomCenter = linePoints((z) => ({ x: slalomX(z), z }), 30, -30, 150);
    const offsetCurve = (pts, offset) => {
      const out = [];
      for (let i = 0; i < pts.length; i++) {
        const prev = pts[Math.max(0, i - 1)];
        const next = pts[Math.min(pts.length - 1, i + 1)];
        let tx = next.x - prev.x;
        let tz = next.z - prev.z;
        const l = Math.hypot(tx, tz) || 1;
        tx /= l;
        tz /= l;
        out.push({ x: pts[i].x - tz * offset, z: pts[i].z + tx * offset });
      }
      return out;
    };
    const slalomLeft = ribbonGeometry(offsetCurve(slalomCenter, 1.5), 0.16);
    const slalomRight = ribbonGeometry(offsetCurve(slalomCenter, -1.5), 0.16);
    const slalomGeo = mergeGeometries([slalomLeft, slalomRight], false);
    this.slalomX = slalomX;

    /* 4) Skid-pad ring on the left apron + small centre ring. */
    const ringPts = linePoints(
      (a) => ({ x: -13.3 + 4.3 * Math.cos(a), z: 4.3 * Math.sin(a) }),
      0,
      Math.PI * 2,
      84
    );
    const ringGeo = ribbonGeometry(ringPts, 0.2);
    const centrePts = linePoints(
      (a) => ({ x: -13.3 + 0.9 * Math.cos(a), z: 0.9 * Math.sin(a) }),
      0,
      Math.PI * 2,
      36
    );
    const centreGeo = ribbonGeometry(centrePts, 0.16);

    const addMerged = (geos, material, name) => {
      const geo = mergeGeometries(geos, false);
      const mesh = new THREE.Mesh(geo, material);
      mesh.receiveShadow = true;
      mesh.name = name;
      this.scene.add(mesh);
    };
    addMerged([loopGeo], white, 'LoopLine');
    addMerged([dashGeo], white, 'CentreDashes');
    addMerged([slalomGeo], yellow, 'SlalomLines');
    addMerged([ringGeo, centreGeo], yellow, 'SkidPadLines');

    /* 5) Checkered start / finish line across the straight. */
    const cols = 14;
    const rows = 2;
    const sq = 36;
    const checker = document.createElement('canvas');
    checker.width = cols * sq;
    checker.height = rows * sq;
    const cctx = checker.getContext('2d');
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        cctx.fillStyle = (r + c) % 2 === 0 ? '#f4f2ec' : '#17181b';
        cctx.fillRect(c * sq, r * sq, sq, sq);
      }
    }
    const checkerTex = new THREE.CanvasTexture(checker);
    checkerTex.colorSpace = THREE.SRGBColorSpace;
    checkerTex.anisotropy = 8;
    const startLine = new THREE.Mesh(
      new THREE.PlaneGeometry(14, 1.25),
      new THREE.MeshStandardMaterial({
        map: checkerTex,
        roughness: 0.6,
        metalness: 0.0,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3,
      })
    );
    startLine.rotation.x = -Math.PI / 2;
    startLine.position.set(0, LINE_Y, 24);
    startLine.receiveShadow = true;
    startLine.name = 'StartLine';
    this.scene.add(startLine);
  }

  /* ------------------------- speed breakers ---------------------- */

  _initBumps() {
    // yellow / black diagonal hazard stripes
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#f2bf26';
    ctx.fillRect(0, 0, 256, 64);
    ctx.fillStyle = '#18191c';
    for (let x = -64; x < 320; x += 64) {
      ctx.beginPath();
      ctx.moveTo(x, 64);
      ctx.lineTo(x + 32, 64);
      ctx.lineTo(x + 64, 0);
      ctx.lineTo(x + 32, 0);
      ctx.closePath();
      ctx.fill();
    }
    const hazardTex = new THREE.CanvasTexture(canvas);
    hazardTex.colorSpace = THREE.SRGBColorSpace;
    hazardTex.wrapS = hazardTex.wrapT = THREE.RepeatWrapping;
    hazardTex.repeat.set(11, 1);
    hazardTex.anisotropy = 8;
    const hazardMat = new THREE.MeshStandardMaterial({
      map: hazardTex,
      roughness: 0.62,
      metalness: 0.0,
    });

    for (const b of this.bumps) {
      const nx = 4;
      const nz = 24;
      const positions = [];
      const uvs = [];
      const indices = [];
      for (let ix = 0; ix <= nx; ix++) {
        for (let iz = 0; iz <= nz; iz++) {
          const u = ix / nx;
          const v = iz / nz;
          const x = b.x - b.halfWidth + u * b.halfWidth * 2;
          const dz = -b.halfLength + v * b.halfLength * 2;
          const h = b.height * 0.5 * (1 + Math.cos((Math.PI * dz) / b.halfLength));
          positions.push(x, h + 0.004, b.z + dz);
          uvs.push(u, v);
        }
      }
      for (let ix = 0; ix < nx; ix++) {
        for (let iz = 0; iz < nz; iz++) {
          const a = ix * (nz + 1) + iz;
          const b2 = a + 1;
          const c = a + (nz + 1);
          const d = c + 1;
          indices.push(a, b2, c, b2, d, c);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, hazardMat);
      mesh.receiveShadow = true;
      mesh.castShadow = false;
      mesh.name = 'SpeedBreaker';
      this.scene.add(mesh);
    }
  }

  /* ------------------------- cones & posts ----------------------- */

  _initProps() {
    const coneMat = new THREE.MeshStandardMaterial({
      color: 0xff6418,
      roughness: 0.5,
      metalness: 0.0,
    });
    const bandMat = new THREE.MeshStandardMaterial({
      color: 0xf6f4ee,
      roughness: 0.4,
      metalness: 0.0,
    });
    const baseMat = new THREE.MeshStandardMaterial({
      color: 0x202226,
      roughness: 0.8,
      metalness: 0.0,
    });
    const coneGeo = new THREE.ConeGeometry(0.18, 0.56, 18);
    const bandGeo = new THREE.CylinderGeometry(0.095, 0.128, 0.1, 18, 1, true);
    const baseGeo = new THREE.BoxGeometry(0.44, 0.045, 0.44);

    const addCone = (x, z) => {
      const g = new THREE.Group();
      const body = new THREE.Mesh(coneGeo, coneMat);
      body.position.y = 0.3;
      const band = new THREE.Mesh(bandGeo, bandMat);
      band.position.y = 0.27;
      const base = new THREE.Mesh(baseGeo, baseMat);
      base.position.y = 0.024;
      for (const m of [body, band, base]) {
        m.castShadow = true;
        m.receiveShadow = true;
      }
      g.add(body, band, base);
      g.position.set(x, this.getGroundHeightAt(x, z), z);
      g.name = 'Cone';
      this.scene.add(g);
    };

    // Slalom cones placed on the weaving centre line.
    for (const z of [25, 15, 5, -5, -15, -25]) {
      addCone(this.slalomX(z), z);
    }

    // Reflective bollards either side of each speed breaker.
    const postMat = new THREE.MeshStandardMaterial({ color: 0xf47c1c, roughness: 0.45 });
    const postBandMat = new THREE.MeshStandardMaterial({
      color: 0xf7f5ee,
      roughness: 0.3,
      emissive: 0x2a2a22,
    });
    const postGeo = new THREE.CylinderGeometry(0.055, 0.065, 0.72, 12);
    const postBandGeo = new THREE.CylinderGeometry(0.06, 0.07, 0.12, 12);
    const postBaseGeo = new THREE.CylinderGeometry(0.14, 0.16, 0.05, 14);
    for (const b of this.bumps) {
      for (const side of [-1, 1]) {
        const x = side * 7.75;
        const g = new THREE.Group();
        const post = new THREE.Mesh(postGeo, postMat);
        post.position.y = 0.38;
        const band = new THREE.Mesh(postBandGeo, postBandMat);
        band.position.y = 0.58;
        const base = new THREE.Mesh(postBaseGeo, baseMat);
        base.position.y = 0.03;
        for (const m of [post, band, base]) {
          m.castShadow = true;
          m.receiveShadow = true;
        }
        g.add(post, band, base);
        g.position.set(x, 0, b.z);
        g.name = 'BumpPost';
        this.scene.add(g);
      }
    }
  }
}
