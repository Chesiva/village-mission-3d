import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createVillageTextures, mulberry32, clamp01 } from './terrain/villageTextures.js';

/* ------------------------------------------------------------------ *
 *  VillageTerrain.js
 *  Step 3A — Indian village road & green countryside (~800m × 800m).
 *   - Winding 9m tar road with PBR asphalt, red-soil shoulders, worn
 *     white edge lines, dashed yellow centre line and 3 striped breakers.
 *   - Rolling valley terrain with PBR grass, rice paddy plots & bunds.
 *   - Distant green hills, morning sky + FogExp2 green haze.
 *   - Height queries for the Hilux suspension and dust surface type.
 * ------------------------------------------------------------------ */

const WORLD_SIZE = 800;
const HALF_SIZE = WORLD_SIZE / 2;
const BOUNDARY_RADIUS = 345;
const ROAD_HALF = 4.5;
const SHOULDER_OUTER = 7.1;
const ROAD_BLEND_OUT = 22;
const CURVE_SAMPLES = 880;
const ASPHALT_TILE = 7;
const DIRT_TILE = 3.5;
const GRASS_TILE = 14;
const PADDY_TILE = 4;
const FOG_COLOR = 0xc9cb8f; // sunset haze: warm straw-green (g-dominant, golden)

const ROAD_CONTROL = [
  [0, 270], [-130, 245], [-240, 150], [-290, 25], [-265, -110],
  [-180, -215], [-55, -275], [85, -255], [195, -180], [265, -65],
  [280, 65], [210, 195], [105, 265],
];

const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (t) => {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};

export class VillageTerrain {
  constructor(scene, renderer) {
    this.scene = scene;
    this.renderer = renderer;
    this.name = 'VillageTerrain';
    this.size = WORLD_SIZE;
    this.halfSize = HALF_SIZE;
    this.boundaryRadius = BOUNDARY_RADIUS;
    this.roadHalfWidth = ROAD_HALF;
    this.shoulderWidth = SHOULDER_OUTER - ROAD_HALF;
    this.bumps = [];

    this._initSky();
    this._initLights();
    this._initRoadData();
    this.textures = createVillageTextures(renderer);
    this._initMaterials();
    this._initTerrainMesh();
    this._initRoadMeshes();
    this._initPaddies();
    this._initDistantHills();
  }

  /* ============================ sky & light ============================ */

  _initSky() {
    // Sunset: the sun sits low (7°) in the LEFT third of the start heading
    // (azimuth 196° = 16° left of the road view at the start pose). Its long
    // raking shadows fall from the left verge across the carriageway, and
    // the sun lands low-left in the chase frame (uv ≈ 0.33, 0.855), peeking
    // between two palms, so the anamorphic lens flare keys off a visible disc.
    const elevation = 7;
    const azimuth = 196;
    const phi = THREE.MathUtils.degToRad(90 - elevation);
    const theta = THREE.MathUtils.degToRad(azimuth);
    this.sunDir = new THREE.Vector3().setFromSphericalCoords(1, phi, theta);
    this.sunElevation = elevation;
    this.sunAzimuth = azimuth;

    const sky = new Sky();
    sky.scale.setScalar(1800);
    sky.name = 'VillageSky';
    // The stock sun disc is 760× the sky radiance — it clips huge areas to
    // white when the sun is in frame. A dim disc + bloom + the anamorphic
    // pass below produce the hot golden sun without the white-out.
    sky.material.uniforms.showSunDisc.value = 0.13;
    const u = sky.material.uniforms;
    u.turbidity.value = 8.6;      // heavy dust/haze → burning orange horizon
    u.rayleigh.value = 2.1;       // strong reddening of the low sun
    u.mieCoefficient.value = 0.011;
    u.mieDirectionalG.value = 0.86; // soft forward lobe (no giant white blob)
    // Sunset cloud banks: warm-lit rims, cool bellies, drifting slowly.
    u.cloudCoverage.value = 0.52;
    u.cloudDensity.value = 0.62;
    u.cloudElevation.value = 0.44;
    u.cloudScale.value = 0.00022;
    u.cloudSpeed.value = 0.00005;
    u.time.value = 6.0;
    u.sunPosition.value.copy(this.sunDir);
    this.scene.add(sky);
    this.sky = sky;

    const envScene = new THREE.Scene();
    const envSky = new Sky();
    envSky.scale.setScalar(600);
    const eu = envSky.material.uniforms;
    eu.turbidity.value = 8.6;
    eu.rayleigh.value = 2.1;
    eu.mieCoefficient.value = 0.011;
    eu.mieDirectionalG.value = 0.86;
    // The env capture must not contain the sun disc: it would bake a hot
    // white blob into every reflection. Clouds stay for warm specular sky
    // reflections on the paint, glass and asphalt.
    envSky.material.uniforms.showSunDisc.value = 0;
    eu.cloudCoverage.value = 0.5;
    eu.cloudDensity.value = 0.6;
    eu.cloudElevation.value = 0.44;
    eu.cloudScale.value = 0.00022;
    eu.time.value = 6.0;
    eu.sunPosition.value.copy(this.sunDir);
    envScene.add(envSky);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader?.();
    const envRT = pmrem.fromScene(envScene, 0, 0.1, 1000);
    this.scene.environment = envRT.texture;
    this.scene.environmentIntensity = 0.115; // hot HDR sunset PMREM: keep ambient low for contrast
    this.envRenderTarget = envRT;
    pmrem.dispose();
    envSky.geometry.dispose();
    envSky.material.dispose();

    this.scene.fog = new THREE.FogExp2(FOG_COLOR, 0.0016); // golden haze, stronger at sunset
  }

  _initLights() {
    // Warm golden-hour hemisphere: sky = warm amber, ground bounce = deep green.
    const hemi = new THREE.HemisphereLight(0xffb877, 0x273d22, 0.42);
    hemi.name = 'VillageHemiLight';
    this.scene.add(hemi);
    this.hemiLight = hemi;

    // Low warm sun: #ffe6b8 as requested, with strong contrast against the
    // cooler hemisphere shadows so tree / pole / house shadows read clearly.
    const sun = new THREE.DirectionalLight(0xffc98a, 3.4);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = 260;
    // Low sun → long shadows; widen the frustum so a whole canopy tree and
    // its shadow across the road stay inside the map.
    sun.shadow.camera.left = -62;
    sun.shadow.camera.right = 62;
    sun.shadow.camera.top = 62;
    sun.shadow.camera.bottom = -62;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.04;
    // The ortho frustum above was widened after the shadow camera was built,
    // so its projection matrix must be rebuilt — otherwise the map still
    // covers only the default ±5 m and shadows never reach the road.
    sun.shadow.camera.updateProjectionMatrix();
    this.scene.add(sun);
    this.scene.add(sun.target);
    this.sun = sun;
    this.updateSunTarget(new THREE.Vector3(0, 0, 0));
  }

  /** Advance the sunset clouds (called once per frame from the main loop). */
  updateSky(dt) {
    if (!this.sky) return;
    const u = this.sky.material.uniforms;
    if (u.time) u.time.value += dt;
  }

  updateSunTarget(target) {
    this.sun.position.copy(target).addScaledVector(this.sunDir, 95);
    this.sun.target.position.set(target.x, target.y, target.z);
    this.sun.target.updateMatrixWorld();
  }

  /* ============================ road data ============================= */

  _initRoadData() {
    const pts = ROAD_CONTROL.map(([x, z]) => new THREE.Vector3(x, 0, z));
    const curve = new THREE.CatmullRomCurve3(pts, true, 'centripetal', 0.5);
    const raw = curve.getSpacedPoints(CURVE_SAMPLES);
    const n = CURVE_SAMPLES;
    const length = curve.getLength();
    this.roadLength = length;
    this._spacing = length / n;
    this.roadSamples = [];

    for (let i = 0; i < n; i++) {
      const p = raw[i];
      const prev = raw[(i - 1 + n) % n];
      const next = raw[(i + 1) % n];
      let tx = next.x - prev.x;
      let tz = next.z - prev.z;
      const tl = Math.hypot(tx, tz) || 1;
      tx /= tl; tz /= tl;
      // lateral normal points to the right of travel direction
      const nx = -tz;
      const nz = tx;
      const s = i * this._spacing;
      const sample = { i, s, x: p.x, z: p.z, tx, tz, nx, nz };
      sample.y = this._naturalHeight(p.x, p.z) + this._roadRoll(s);
      this.roadSamples.push(sample);
    }

    // Spatial hash of road samples (cell 24m, stamp 3×3 neighbours)
    this._gridCell = 24;
    this._grid = new Map();
    for (const sm of this.roadSamples) {
      const cx = Math.floor(sm.x / this._gridCell);
      const cz = Math.floor(sm.z / this._gridCell);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          const key = `${cx + ox},${cz + oz}`;
          let list = this._grid.get(key);
          if (!list) { list = []; this._grid.set(key, list); }
          list.push(sm.i);
        }
      }
    }

    // Start on the west side where the road runs smoothly north (-Z).
    let startIdx = 0;
    let minX = Infinity;
    for (const sm of this.roadSamples) {
      if (sm.x < minX) { minX = sm.x; startIdx = sm.i; }
    }
    this.startIndex = startIdx;
    const st = this.roadSamples[startIdx];
    this._startPose = {
      x: st.x, z: st.z,
      yaw: Math.atan2(-st.tx, -st.tz),
    };

    // Three village speed breakers spaced along the loop, first ~95m ahead.
    const startS = st.s;
    const defs = [
      { off: 95, halfLength: 1.05, height: 0.16, skew: 0.3 },
      { off: 560, halfLength: 1.15, height: 0.19, skew: -0.25 },
      { off: 1050, halfLength: 1.0, height: 0.17, skew: 0.32 },
    ];
    for (const d of defs) {
      const s = (((startS + d.off) % length) + length) % length;
      const smp = this._sampleAtS(s, {});
      this.bumps.push({
        s, x: smp.x, z: smp.z,
        halfWidth: ROAD_HALF - 0.1,
        halfLength: d.halfLength,
        height: d.height,
        skew: d.skew,
        tx: smp.tx, tz: smp.tz, nx: smp.nx, nz: smp.nz,
      });
    }
  }

  _naturalHeight(x, z) {
    const r = Math.hypot(x, z);
    const rolling =
      2.5 * Math.sin(x * 0.0062 + 0.8) * Math.cos(z * 0.0057 - 0.4) +
      1.45 * Math.sin((x + z) * 0.0105 + 1.3) +
      0.5 * Math.sin(x * 0.024 - z * 0.019 + 0.2);
    const rim = Math.pow(Math.max(0, (r - 300) / 100), 2) * 3.2;
    return rolling + rim;
  }

  _roadRoll(s) {
    return 1.45 * Math.sin((Math.PI * 2 * s) / 215 + 0.4) + 0.62 * Math.sin((Math.PI * 2 * s) / 84 + 1.1);
  }

  /** Gentle lateral camber wave along the road so the body sways (roll). */
  _roadCrossSlope(s) {
    return 0.042 * Math.sin((Math.PI * 2 * s) / 118 + 0.9) + 0.02 * Math.sin((Math.PI * 2 * s) / 47 + 0.3);
  }

  _wrapS(s) {
    const L = this.roadLength;
    return ((s % L) + L) % L;
  }

  _wrapDelta(ds) {
    const L = this.roadLength;
    let d = ((ds + L * 0.5) % L + L) % L - L * 0.5;
    return d;
  }

  _sampleAtS(s, out = {}) {
    const L = this.roadLength;
    s = this._wrapS(s);
    const f = s / this._spacing;
    const i0 = Math.floor(f) % CURVE_SAMPLES;
    const i1 = (i0 + 1) % CURVE_SAMPLES;
    const t = f - Math.floor(f);
    const a = this.roadSamples[i0];
    const b = this.roadSamples[i1];
    out.x = lerp(a.x, b.x, t);
    out.z = lerp(a.z, b.z, t);
    out.s = s;
    let tx = lerp(a.tx, b.tx, t);
    let tz = lerp(a.tz, b.tz, t);
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl; tz /= tl;
    out.tx = tx; out.tz = tz;
    out.nx = -tz; out.nz = tx;
    return out;
  }

  _roadYAtS(s) {
    const f = this._wrapS(s) / this._spacing;
    const i0 = Math.floor(f) % CURVE_SAMPLES;
    const i1 = (i0 + 1) % CURVE_SAMPLES;
    const t = f - Math.floor(f);
    return lerp(this.roadSamples[i0].y, this.roadSamples[i1].y, t);
  }

  _nearestRoad(x, z) {
    const cx = Math.floor(x / this._gridCell);
    const cz = Math.floor(z / this._gridCell);
    const cand = this._grid.get(`${cx},${cz}`);
    if (!cand) return null;
    let best = -1;
    let bestD2 = Infinity;
    for (let k = 0; k < cand.length; k++) {
      const sm = this.roadSamples[cand[k]];
      const dx = x - sm.x;
      const dz = z - sm.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) { bestD2 = d2; best = sm.i; }
    }
    if (best < 0) return null;
    const sm = this.roadSamples[best];
    const dx = x - sm.x;
    const dz = z - sm.z;
    const lateral = dx * sm.nx + dz * sm.nz;
    const along = dx * sm.tx + dz * sm.tz;
    return {
      i: best, lateral: lateral, dist: Math.abs(lateral),
      along: along, s: this._wrapS(sm.s + along), sample: sm,
    };
  }

  /* ============================ public height API ===================== */

  getGroundHeightAt(x, z) {
    const base = this._naturalHeight(x, z);
    const near = this._nearestRoad(x, z);
    if (!near || near.dist > ROAD_BLEND_OUT) return base;

    const s = near.s;
    const d = near.dist;
    const ry = this._roadYAtS(s);
    const edgeRoad = ry - 0.02;
    let h;

    if (d <= ROAD_HALF) {
      const t = d / ROAD_HALF;
      h = ry - 0.02 * t * t; // slight road crown
      h += near.lateral * this._roadCrossSlope(s);
    } else if (d <= SHOULDER_OUTER) {
      const t = (d - ROAD_HALF) / (SHOULDER_OUTER - ROAD_HALF);
      h = edgeRoad - 0.055 * t + 0.02 * Math.sin(s * 1.6 + near.lateral * 2.3) * Math.sin(Math.PI * t);
      h += near.lateral * this._roadCrossSlope(s) * (1 - smoothstep(t));
    } else {
      const edgeY = edgeRoad - 0.055;
      const t = smoothstep((d - SHOULDER_OUTER) / (ROAD_BLEND_OUT - SHOULDER_OUTER));
      h = edgeY + (base - edgeY) * t;
    }

    for (const b of this.bumps) {
      // Slightly skewed ridge: one wheel climbs before the other, so the
      // Hilux rocks on its suspension (visible roll as well as pitch).
      const ds = this._wrapDelta(s - b.s - b.skew * near.lateral);
      if (Math.abs(ds) <= b.halfLength && d <= b.halfWidth) {
        const ramp = 0.5 * (1 + Math.cos((Math.PI * ds) / b.halfLength));
        const edge = clamp((b.halfWidth - d) / 0.28, 0, 1);
        h += b.height * ramp * edge;
      }
    }
    return h;
  }

  getSurfaceTypeAt(x, z) {
    const near = this._nearestRoad(x, z);
    if (near && near.dist <= ROAD_HALF) return 'asphalt';
    if (near && near.dist <= SHOULDER_OUTER + 0.35) return 'shoulder';
    return 'field';
  }

  getDustFactorAt(x, z) {
    const t = this.getSurfaceTypeAt(x, z);
    if (t === 'asphalt') return 0;
    return t === 'shoulder' ? 0.8 : 1;
  }

  isOnAsphalt(x, z) {
    return this.getSurfaceTypeAt(x, z) === 'asphalt';
  }

  getStartPose() {
    const p = this._startPose;
    return {
      x: p.x, z: p.z, yaw: p.yaw,
      y: this.getGroundHeightAt(p.x, p.z),
    };
  }

  /* ============================ materials ============================= */

  _initMaterials() {
    const t = this.textures;
    const std = (set, extra = {}) => new THREE.MeshStandardMaterial({
      map: set.map,
      normalMap: set.normalMap,
      roughnessMap: set.roughnessMap,
      roughness: 1,
      metalness: 0,
      normalScale: new THREE.Vector2(1.0, 1.0),
      ...extra,
    });
    this.materials = {
      asphalt: std(t.asphalt, { metalness: 0.02, normalScale: new THREE.Vector2(1.15, 1.15) }),
      dirt: std(t.dirt, { normalScale: new THREE.Vector2(1.2, 1.2) }),
      grass: std(t.grass, { vertexColors: true, normalScale: new THREE.Vector2(1.15, 1.15) }),
      paddy: std(t.paddy, { vertexColors: true, normalScale: new THREE.Vector2(1.1, 1.1), envMapIntensity: 0.22 }),
      bund: std(t.dirt, { color: 0xcbb595, normalScale: new THREE.Vector2(1.1, 1.1) }),
      hill: std(t.grass, { vertexColors: true, normalScale: new THREE.Vector2(0.8, 0.8) }),
      paintWhite: new THREE.MeshStandardMaterial({
        map: t.paintWhite, transparent: true, opacity: 0.82, roughness: 0.8,
        metalness: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      }),
      paintYellow: new THREE.MeshStandardMaterial({
        map: t.paintYellow, transparent: true, opacity: 0.82, roughness: 0.8,
        metalness: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      }),
      hazard: new THREE.MeshStandardMaterial({ map: t.hazard, roughness: 0.72, metalness: 0 }),
    };
  }

  /* ============================ base terrain ========================== */

  _terrainVisualHeight(x, z) {
    let h = this.getGroundHeightAt(x, z);
    const near = this._nearestRoad(x, z);
    // Keep the coarse terrain mesh safely below the asphalt/shoulder strips
    // even on bends, where 5 m grid triangles span across the road corridor.
    if (near && near.dist < 11.0) {
      const t = clamp((near.dist - 4.0) / 7.0, 0, 1);
      h -= 0.22 * (1 - smoothstep(t));
    }
    return h;
  }

  _initTerrainMesh() {
    const seg = 160;
    const positions = [];
    const uvs = [];
    const colors = [];
    const indices = [];
    for (let iz = 0; iz <= seg; iz++) {
      const z = -HALF_SIZE + (iz / seg) * WORLD_SIZE;
      for (let ix = 0; ix <= seg; ix++) {
        const x = -HALF_SIZE + (ix / seg) * WORLD_SIZE;
        const y = this._terrainVisualHeight(x, z);
        positions.push(x, y, z);
        uvs.push(x / GRASS_TILE, z / GRASS_TILE);
        const variation = 0.86 + 0.10 * Math.sin(x * 0.012 + z * 0.008) + 0.06 * Math.sin(z * 0.021 - x * 0.014);
        colors.push(variation * 0.97, variation * 1.03, variation * 0.9);
      }
    }
    for (let iz = 0; iz < seg; iz++) {
      for (let ix = 0; ix < seg; ix++) {
        const a = iz * (seg + 1) + ix;
        const b = a + 1;
        const c = a + (seg + 1);
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const mesh = new THREE.Mesh(geo, this.materials.grass);
    mesh.name = 'VillageGround';
    mesh.receiveShadow = true;
    this.scene.add(mesh);
    this.groundMesh = mesh;
  }

  /* ============================ road & markings ======================= */

  _roadStrip(latFrom, latTo, crossSegs, yLift, tile) {
    const positions = [];
    const uvs = [];
    const indices = [];
    const n = this.roadSamples.length;
    for (let i = 0; i <= n; i++) {
      const p = this.roadSamples[i % n];
      const s = i === n ? this.roadLength : p.s;
      for (let j = 0; j <= crossSegs; j++) {
        const lat = lerp(latFrom, latTo, j / crossSegs);
        const x = p.x + p.nx * lat;
        const z = p.z + p.nz * lat;
        const y = this.getGroundHeightAt(x, z) + yLift;
        positions.push(x, y, z);
        uvs.push(lat / tile, s / tile);
      }
    }
    const stride = crossSegs + 1;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < crossSegs; j++) {
        const a = i * stride + j;
        const b = a + 1;
        const c = a + stride;
        const d = c + 1;
        indices.push(a, b, c, b, d, c);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  _buildEdgeLine(latCenter, width) {
    const pos = [];
    const uv = [];
    const n = this.roadSamples.length;
    const yLift = 0.073;
    const half = width / 2;
    for (let i = 0; i < n; i++) {
      const iNext = (i + 1) % n;
      const p0 = this.roadSamples[i];
      const p1 = this.roadSamples[iNext];
      const s1 = i === n - 1 ? this.roadLength : p1.s;
      const v0 = p0.s / 3.2;
      const v1 = s1 / 3.2;
      const a0 = { x: p0.x + p0.nx * (latCenter - half), z: p0.z + p0.nz * (latCenter - half) };
      const b0 = { x: p0.x + p0.nx * (latCenter + half), z: p0.z + p0.nz * (latCenter + half) };
      const a1 = { x: p1.x + p1.nx * (latCenter - half), z: p1.z + p1.nz * (latCenter - half) };
      const b1 = { x: p1.x + p1.nx * (latCenter + half), z: p1.z + p1.nz * (latCenter + half) };
      const yA0 = this.getGroundHeightAt(a0.x, a0.z) + yLift;
      const yB0 = this.getGroundHeightAt(b0.x, b0.z) + yLift;
      const yA1 = this.getGroundHeightAt(a1.x, a1.z) + yLift;
      const yB1 = this.getGroundHeightAt(b1.x, b1.z) + yLift;
      pos.push(a0.x, yA0, a0.z, b0.x, yB0, b0.z, a1.x, yA1, a1.z,
        b0.x, yB0, b0.z, b1.x, yB1, b1.z, a1.x, yA1, a1.z);
      uv.push(0, v0, 1, v0, 0, v1, 1, v0, 1, v1, 0, v1);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.computeVertexNormals();
    return geo;
  }

  _buildDashedCenterLine() {
    const pos = [];
    const uv = [];
    const yLift = 0.073;
    const halfW = 0.075;
    const dashLen = 3.1;
    const gap = 4.3;
    const tmp = {};
    for (let s = 2; s < this.roadLength - 2; s += dashLen + gap) {
      const sub = 2;
      for (let k = 0; k < sub; k++) {
        const sa = s + (dashLen * k) / sub;
        const sb = s + (dashLen * (k + 1)) / sub;
        if (sb > this.roadLength - 1) break;
        const pa = this._sampleAtS(sa, {});
        const pb = this._sampleAtS(sb, tmp);
        const a0 = { x: pa.x + pa.nx * -halfW, z: pa.z + pa.nz * -halfW };
        const b0 = { x: pa.x + pa.nx * halfW, z: pa.z + pa.nz * halfW };
        const a1 = { x: pb.x + pb.nx * -halfW, z: pb.z + pb.nz * -halfW };
        const b1 = { x: pb.x + pb.nx * halfW, z: pb.z + pb.nz * halfW };
        const v0 = (k / sub) * (dashLen / 3.2);
        const v1 = ((k + 1) / sub) * (dashLen / 3.2);
        const yA0 = this.getGroundHeightAt(a0.x, a0.z) + yLift;
        const yB0 = this.getGroundHeightAt(b0.x, b0.z) + yLift;
        const yA1 = this.getGroundHeightAt(a1.x, a1.z) + yLift;
        const yB1 = this.getGroundHeightAt(b1.x, b1.z) + yLift;
        pos.push(a0.x, yA0, a0.z, b0.x, yB0, b0.z, a1.x, yA1, a1.z,
          b0.x, yB0, b0.z, b1.x, yB1, b1.z, a1.x, yA1, a1.z);
        uv.push(0, v0, 1, v0, 0, v1, 1, v0, 1, v1, 0, v1);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.computeVertexNormals();
    return geo;
  }

  _buildBreakers() {
    const geos = [];
    const nz = 8;
    const nx = 18;
    for (const b of this.bumps) {
      const positions = [];
      const uvs = [];
      const indices = [];
      for (let j = 0; j <= nz; j++) {
        const ds = lerp(-b.halfLength, b.halfLength, j / nz);
        const smp = this._sampleAtS(b.s + ds, {});
        for (let k = 0; k <= nx; k++) {
          const lat = lerp(-b.halfWidth, b.halfWidth, k / nx);
          const x = smp.x + smp.nx * lat;
          const z = smp.z + smp.nz * lat;
          const y = this.getGroundHeightAt(x, z) + 0.078;
          positions.push(x, y, z);
          uvs.push(lerp(0, 1, k / nx), j / nz);
        }
      }
      const stride = nx + 1;
      for (let j = 0; j < nz; j++) {
        for (let k = 0; k < nx; k++) {
          const a = j * stride + k;
          const b2 = a + 1;
          const c = a + stride;
          const d = c + 1;
          indices.push(a, b2, c, b2, d, c);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      geos.push(geo);
    }
    return mergeGeometries(geos, false);
  }

  _initRoadMeshes() {
    const asphaltGeo = this._roadStrip(-ROAD_HALF, ROAD_HALF, 8, 0.055, ASPHALT_TILE);
    const asphalt = new THREE.Mesh(asphaltGeo, this.materials.asphalt);
    asphalt.name = 'VillageAsphaltRoad';
    asphalt.receiveShadow = true;
    this.scene.add(asphalt);
    this.asphaltMesh = asphalt;

    const shL = this._roadStrip(-SHOULDER_OUTER, -ROAD_HALF + 0.02, 2, 0.034, DIRT_TILE);
    const shR = this._roadStrip(ROAD_HALF - 0.02, SHOULDER_OUTER, 2, 0.034, DIRT_TILE);
    const shouldersGeo = mergeGeometries([shL, shR], false);
    const shoulders = new THREE.Mesh(shouldersGeo, this.materials.dirt);
    shoulders.name = 'VillageDirtShoulders';
    shoulders.receiveShadow = true;
    this.scene.add(shoulders);
    this.shoulderMesh = shoulders;

    const edgeL = this._buildEdgeLine(-3.95, 0.16);
    const edgeR = this._buildEdgeLine(3.95, 0.16);
    const edges = new THREE.Mesh(mergeGeometries([edgeL, edgeR], false), this.materials.paintWhite);
    edges.name = 'VillageEdgeLines';
    edges.renderOrder = 2;
    this.scene.add(edges);

    const center = new THREE.Mesh(this._buildDashedCenterLine(), this.materials.paintYellow);
    center.name = 'VillageCentreDashes';
    center.renderOrder = 2;
    this.scene.add(center);

    const breakers = new THREE.Mesh(this._buildBreakers(), this.materials.hazard);
    breakers.name = 'VillageSpeedBreakers';
    breakers.receiveShadow = true;
    this.scene.add(breakers);
    this.breakersMesh = breakers;
  }

  /* ============================ rice paddies ========================== */

  _initPaddies() {
    const rand = mulberry32(2026);
    const plots = [];
    const cellW = 40;
    const cellD = 28;
    const testPoints = [];

    const roadDist = (x, z) => {
      const nr = this._nearestRoad(x, z);
      return nr ? nr.dist : 999;
    };

    for (let gz = -378; gz <= 378; gz += cellD) {
      for (let gx = -378; gx <= 378; gx += cellW) {
        if (rand() < 0.28) continue;
        const cx = gx + (rand() - 0.5) * 4.5;
        const cz = gz + (rand() - 0.5) * 3.5;
        const hw = 10.5 + rand() * 3.2;
        const hd = 6.8 + rand() * 2.8;
        if (Math.abs(cx) + hw > HALF_SIZE - 8 || Math.abs(cz) + hd > HALF_SIZE - 8) continue;
        // keep clear of the road corridor (asphalt + shoulder + grass margin)
        let minRoad = 999;
        testPoints.length = 0;
        testPoints.push([cx, cz], [cx - hw, cz - hd], [cx + hw, cz - hd], [cx - hw, cz + hd], [cx + hw, cz + hd],
          [cx, cz - hd], [cx, cz + hd], [cx - hw, cz], [cx + hw, cz]);
        for (const [px, pz] of testPoints) minRoad = Math.min(minRoad, roadDist(px, pz));
        if (minRoad < 16.2) continue;
        plots.push({
          cx, cz, hw, hd,
          lush: 0.86 + rand() * 0.22,
          rowSwap: rand() > 0.5,
          tint: 0.9 + rand() * 0.18,
        });
      }
    }
    this.paddyPlots = plots;

    const paddyGeos = [];
    const bundGeos = [];
    const nx = 6;
    const nz = 4;

    for (const p of plots) {
      const positions = [];
      const uvs = [];
      const colors = [];
      const indices = [];
      for (let iz = 0; iz <= nz; iz++) {
        const lz = lerp(-p.hd, p.hd, iz / nz);
        for (let ix = 0; ix <= nx; ix++) {
          const lx = lerp(-p.hw, p.hw, ix / nx);
          const x = p.cx + lx;
          const z = p.cz + lz;
          const y = this.getGroundHeightAt(x, z) + 0.045;
          positions.push(x, y, z);
          if (p.rowSwap) uvs.push(z / PADDY_TILE, x / PADDY_TILE);
          else uvs.push(x / PADDY_TILE, z / PADDY_TILE);
          const v = p.lush * (0.94 + 0.08 * Math.sin(lx * 0.4 + p.cx) * Math.cos(lz * 0.35 + p.cz));
          colors.push(v * 0.82 * p.tint, v * 1.02, v * 0.72);
        }
      }
      const stride = nx + 1;
      for (let iz = 0; iz < nz; iz++) {
        for (let ix = 0; ix < nx; ix++) {
          const a = iz * stride + ix;
          const b = a + 1;
          const c = a + stride;
          const d = c + 1;
          indices.push(a, c, b, b, c, d);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      paddyGeos.push(geo);

      // Bunds around each plot (raised earthen field boundaries)
      const bx = p.hw + 0.42;
      const bz = p.hd + 0.42;
      const corners = [
        [p.cx - bx, p.cz - bz], [p.cx + bx, p.cz - bz],
        [p.cx + bx, p.cz + bz], [p.cx - bx, p.cz + bz],
      ];
      for (let e = 0; e < 4; e++) {
        const a = corners[e];
        const b = corners[(e + 1) % 4];
        bundGeos.push(this._bundSegment(a[0], a[1], b[0], b[1], 0.72, 0.23, 2));
      }
    }

    if (paddyGeos.length) {
      const paddyMesh = new THREE.Mesh(mergeGeometries(paddyGeos, false), this.materials.paddy);
      paddyMesh.name = 'VillageRicePaddies';
      paddyMesh.receiveShadow = true;
      this.scene.add(paddyMesh);
      this.paddyMesh = paddyMesh;
    }
    if (bundGeos.length) {
      const bundMesh = new THREE.Mesh(mergeGeometries(bundGeos, false), this.materials.bund);
      bundMesh.name = 'VillagePaddyBunds';
      bundMesh.receiveShadow = true;
      this.scene.add(bundMesh);
      this.bundMesh = bundMesh;
    }
  }

  _bundSegment(ax, az, bx, bz, width, height, subdiv) {
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz) || 1;
    const px = -dz / len;
    const pz = dx / len;
    const positions = [];
    const uvs = [];
    const indices = [];
    const cross = [-0.5, -0.22, 0.22, 0.5];
    const heights = [0.015, height, height, 0.015];
    for (let k = 0; k <= subdiv; k++) {
      const t = k / subdiv;
      const cx = ax + dx * t;
      const cz = az + dz * t;
      for (let c = 0; c < 4; c++) {
        const off = width * cross[c];
        const x = cx + px * off;
        const z = cz + pz * off;
        const y = this.getGroundHeightAt(x, z) + heights[c];
        positions.push(x, y, z);
        uvs.push((c / 3) * (width / DIRT_TILE), (t * len) / DIRT_TILE);
      }
    }
    for (let k = 0; k < subdiv; k++) {
      for (let c = 0; c < 3; c++) {
        const a = k * 4 + c;
        const b = a + 1;
        const cc = a + 4;
        const d = cc + 1;
        indices.push(a, cc, b, b, cc, d);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  /* ============================ distant hills ========================= */

  _hillBand(innerR, outerR, baseY, ampMin, ampMax, seed, tint, segments = 144, radial = 10) {
    const positions = [];
    const uvs = [];
    const colors = [];
    const indices = [];
    for (let i = 0; i <= segments; i++) {
      const ang = (i / segments) * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const angular = 0.55 + 0.24 * Math.sin(ang * 3 + seed) + 0.14 * Math.sin(ang * 7 + seed * 1.7) + 0.09 * Math.sin(ang * 13 + seed * 2.3);
      const peak = lerp(ampMin, ampMax, clamp01((angular - 0.12) / 0.8));
      for (let j = 0; j <= radial; j++) {
        const t = j / radial;
        const r = lerp(innerR, outerR, t);
        const prof = Math.pow(Math.max(0, Math.sin(Math.PI * Math.min(1, t * 0.96))), 1.3);
        const ripple = 0.8 + 0.2 * Math.sin(t * Math.PI * 3 + ang * 5 + seed);
        const y = baseY + prof * peak * ripple;
        positions.push(r * ca, y, r * sa);
        uvs.push((ang * (innerR + outerR) * 0.5) / GRASS_TILE, r / GRASS_TILE);
        const hk = clamp01((y - baseY) / ampMax);
        colors.push(lerp(tint[0][0], tint[1][0], hk), lerp(tint[0][1], tint[1][1], hk), lerp(tint[0][2], tint[1][2], hk));
      }
    }
    const stride = radial + 1;
    for (let i = 0; i < segments; i++) {
      for (let j = 0; j < radial; j++) {
        const a = i * stride + j;
        const b = a + 1;
        const c = a + stride;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  _initDistantHills() {
    const inner = new THREE.Mesh(
      this._hillBand(385, 780, -4, 26, 78, 1.3, [[0.66, 0.82, 0.62], [0.9, 1.0, 0.82]], 144, 10),
      this.materials.hill
    );
    inner.name = 'DistantGreenHillsInner';
    this.scene.add(inner);

    const outer = new THREE.Mesh(
      this._hillBand(560, 1220, -6, 55, 155, 4.7, [[0.7, 0.86, 0.74], [0.92, 0.98, 0.92]], 160, 12),
      this.materials.hill
    );
    outer.name = 'DistantGreenHillsOuter';
    this.scene.add(outer);

    const outerMat = new THREE.MeshStandardMaterial({
      map: this.textures.grass.map,
      normalMap: this.textures.grass.normalMap,
      roughnessMap: this.textures.grass.roughnessMap,
      color: 0x70945a,
      roughness: 1,
      metalness: 0,
    });
    const skirt = new THREE.Mesh(new THREE.CircleGeometry(1400, 48), outerMat);
    skirt.rotation.x = -Math.PI / 2;
    skirt.position.y = -7;
    skirt.name = 'VillageOuterGround';
    this.scene.add(skirt);
    this.distantHills = [inner, outer];
  }
}
