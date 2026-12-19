import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createFoliageTextures, makeCrossCardGeometry } from './terrain/foliageTextures.js';

/* ------------------------------------------------------------------ *
 *  VillageEnvironment.js
 *  Step 3B — brings the village to life:
 *   - Blender GLB landmarks (tea stalls, village houses) placed at the
 *     road bends with foundation skirts and collision boxes.
 *   - Yellow/white Indian milestones with CanvasTexture lettering.
 *   - Concrete power poles + sagging 3-wire lines on one side of the road.
 *   - 100 coconut & palmyra palms (InstancedMesh, varied height & lean).
 *   - 5,000+ alpha-cutout paddy tufts inside the fields (InstancedMesh,
 *     per-instance colour variation) and dense roadside bushes / wild grass.
 *  Nothing floats: every object is seated on ground.getGroundHeightAt().
 * ------------------------------------------------------------------ */

const MODEL_FILES = {
  tea_stall: 'models/tea_stall.glb',
  village_house: 'models/village_house.glb',
  coconut_palm: 'models/coconut_palm.glb',
  palmyra_palm: 'models/palmyra_palm.glb',
  banyan_tree: 'models/banyan_tree.glb',
  banana_plant: 'models/banana_plant.glb',
};

// Landmarks are specified as distance along the road from the Hilux start
// point (ds, metres), lateral offset from the road centreline (lat) and side
// (+1 = right of travel direction, -1 = left). They sit at the 3 bends.
const LANDMARK_SPECS = [
  { type: 'tea_stall',     ds: 28,  side: 1,  lat: 13.2, bend: 0 },
  { type: 'village_house', ds: 155, side: 1,  lat: 14.6, bend: 0 },
  { type: 'tea_stall',     ds: 396, side: -1, lat: 13.3, bend: 1 },
  { type: 'village_house', ds: 404, side: 1,  lat: 14.4, bend: 1 },
  { type: 'village_house', ds: 428, side: -1, lat: 14.8, bend: 1 },
  { type: 'village_house', ds: 586, side: -1, lat: 14.6, bend: 2 },
  { type: 'village_house', ds: 615, side: -1, lat: 15.0, bend: 2 },
];

const LANDMARK_FOOT = {
  tea_stall:     { halfW: 3.30, halfD: 2.40, cz: 0.18, skirtW: 3.25, skirtD: 2.28, skirtCZ: 0.18, halfH: 3.4 },
  village_house: { halfW: 4.35, halfD: 3.75, cz: 0.85, skirtW: 4.34, skirtD: 3.66, skirtCZ: 0.88, halfH: 4.6 },
};

const MILESTONE_TEXTS = [
  { topName: 'KAVERIPURAM', topKm: '4 KM', botName: 'HILL TEMPLE', botKm: '2 KM' },
  { topName: 'HILL TEMPLE', topKm: '2 KM', botName: 'KAVERIPURAM', botKm: '4 KM' },
  { topName: 'KAVERIPURAM', topKm: '4 KM', botName: 'PALANI', botKm: '11 KM' },
];
const MILESTONE_SPECS = [
  { ds: 78,   side: 1, lat: 8.4, variant: 0 },
  { ds: 258,  side: 1, lat: 8.4, variant: 1 },
  { ds: 466,  side: 1, lat: 8.4, variant: 2 },
  { ds: 650,  side: 1, lat: 8.4, variant: 0 },
  { ds: 845,  side: 1, lat: 8.4, variant: 1 },
  { ds: 1125, side: 1, lat: 8.4, variant: 2 },
];

const POLE_COUNT = 42;
const POLE_LAT = -9.0;
const POLE_XS = [-0.82, 0.0, 0.82];
const WIRE_ATTACH_Y = 7.78;
const COCONUT_TARGET = 48;
const PALMYRA_TARGET = 40;
const BANYAN_TARGET = 22;     // big canopy trees along the road
const BANANA_TARGET = 90;     // roadside banana plants (tropical accent)
const PADDY_COLS = 8;         // 4x denser paddy tufts
const PADDY_ROWS = 6;
const GRASS_TARGET = 4600;    // dense roadside wild grass
const BUSH_TARGET = 520;
const FERN_TARGET = 480;      // fern clusters at the dirt shoulder edge
const PADDY_BASE_SCALE = 0.98;

const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
const lerp = (a, b, t) => a + (b - a) * t;

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function countTriangles(scene) {
  let tris = 0;
  scene.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    const g = o.geometry;
    tris += g.index ? g.index.count / 3 : (g.attributes.position?.count ?? 0) / 3;
  });
  return Math.round(tris);
}

export class VillageEnvironment {
  constructor(scene, renderer, ground, options = {}) {
    this.scene = scene;
    this.renderer = renderer;
    this.ground = ground;
    this.options = options;
    this.name = 'VillageEnvironment';
    this.ready = false;

    this.group = new THREE.Group();
    this.group.name = 'VillageEnvironment';
    this.scene.add(this.group);

    this.landmarksRoot = new THREE.Group();
    this.landmarksRoot.name = 'VillageLandmarks';
    this.group.add(this.landmarksRoot);

    this.colliders = [];
    this.landmarks = [];
    this.milestones = [];
    this.poles = [];
    this.wires = [];
    this.trees = [];
    this.instancedMeshes = {};
    this.counts = {
      paddyTufts: 0, roadsideGrass: 0, roadsideBushes: 0,
      ferns: 0,
      coconutPalms: 0, palmyraPalms: 0, banyanTrees: 0, bananaPlants: 0, trees: 0,
      poles: 0, wires: 0, wireSpans: 0,
      teaStalls: 0, houses: 0, milestones: 0, landmarks: 0,
    };
    this.templates = {};
    this.textures = null;
    this.material = {};
    this._windUniform = { value: 0 };
    this.bulbLights = [];
    this.rand = mulberry32(20261217);

    this._roadLength = ground.roadLength;
    this._startS = ground.roadSamples[ground.startIndex].s;
    this._maxAniso = Math.min(8, renderer?.capabilities?.getMaxAnisotropy?.() ?? 8);
  }

  /* ----------------------------- loading ----------------------------- */

  async load(onProgress, { maxRetries = 2 } = {}) {
    const draco = new DRACOLoader();
    if (this.options?.dracoPath) draco.setDecoderPath(this.options.dracoPath);
    const loader = new GLTFLoader().setDRACOLoader(draco);
    const base = import.meta.env.BASE_URL;

    const names = Object.keys(MODEL_FILES);
    const progress = Object.fromEntries(names.map((n) => [n, 0]));
    const report = () => {
      const sum = names.reduce((a, n) => a + progress[n], 0) / names.length;
      onProgress?.(clamp(sum * 0.6, 0, 0.6));
    };

    const loadOne = async (name, url) => {
      let lastErr;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          const gltf = await loader.loadAsync(url, (ev) => {
            if (!ev.total) return;
            progress[name] = clamp(ev.loaded / ev.total, 0, 1);
            report();
          });
          progress[name] = 1;
          report();
          return gltf;
        } catch (err) {
          lastErr = err;
          progress[name] = 0;
          console.warn(`[VillageEnvironment] ${name} load attempt ${attempt + 1} failed:`, err?.message);
        }
      }
      throw lastErr;
    };

    const loaded = await Promise.all(names.map((name) => loadOne(name, base + MODEL_FILES[name])));
    for (let i = 0; i < names.length; i++) {
      const scene = loaded[i].scene;
      scene.updateMatrixWorld(true);
      this.templates[names[i]] = scene;
    }
    onProgress?.(0.64);

    this._prepareTemplates();
    onProgress?.(0.7);
    this._buildLandmarks();
    onProgress?.(0.76);
    this._buildMilestones();
    onProgress?.(0.8);
    this._buildPowerLines();
    onProgress?.(0.84);
    this._buildTrees();
    this._buildBanyan();
    this._buildBanana();
    onProgress?.(0.9);
    this.textures = createFoliageTextures(this.renderer);
    this._initFoliageMaterials();
    this._buildPaddyTufts();
    this._buildFerns();
    onProgress?.(0.96);
    this._buildRoadsideFoliage();
    // All tree builders have run: report the true total (palms + banyan +
    // banana) so counts.trees agrees with this.trees.length.
    this.counts.trees = this.trees.length;
    onProgress?.(1);

    this.ready = true;
    return this;
  }

  _prepareTemplates() {
    const maxAniso = this._maxAniso;
    for (const [modelName, root] of Object.entries(this.templates)) {
      root.traverse((o) => {
        if (!o.isMesh) return;
        o.castShadow = true;
        o.receiveShadow = true;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (!m) continue;
          if (m.map) {
            m.map.anisotropy = maxAniso;
            m.map.needsUpdate = true;
          }
          const isLeaf = /leaf/i.test(m.name || '');
          if (isLeaf) {
            // glTF alpha MASK → crisp alpha-cutout leaf cards.
            m.alphaTest = 0.45;
            m.transparent = false;
            m.depthWrite = true;
            m.side = THREE.DoubleSide;
            m.shadowSide = THREE.DoubleSide;
          }
          if (m.name === 'Bulb' && 'emissiveIntensity' in m) {
            m.emissiveIntensity = Math.max(m.emissiveIntensity, 1.2);
          }
          m.needsUpdate = true;
        }
      });
      root.userData.modelTriangles = countTriangles(root);
    }
    // Material used by the stone foundation skirts.
    let stone = null;
    this.templates.tea_stall?.traverse((o) => {
      if (!stone && o.isMesh && o.material?.name === 'Stone') stone = o.material;
    });
    this.stoneMaterial = stone || new THREE.MeshStandardMaterial({ color: 0x9a8f7c, roughness: 0.95 });
  }

  /* ----------------------------- helpers ----------------------------- */

  /** Visual terrain height (the rendered mesh dips slightly near the road). */
  _terrainVisualY(x, z) {
    return this.ground._terrainVisualHeight
      ? this.ground._terrainVisualHeight(x, z)
      : this.ground.getGroundHeightAt(x, z);
  }

  /** World pose at distance `ds` ahead of the start, `lat` metres to `side`. */
  _placeAlong(ds, lat, side) {
    const p = this.ground._sampleAtS(this._startS + ds, {});
    const x = p.x + p.nx * lat * side;
    const z = p.z + p.nz * lat * side;
    // Front (+Z local) facing the road centreline.
    const yawFacingRoad = Math.atan2(-p.nx * side, -p.nz * side);
    // Front (+Z local) facing oncoming traffic (travelling in +ds direction).
    const yawFacingTraffic = Math.atan2(-p.tx, -p.tz);
    return { x, z, tx: p.tx, tz: p.tz, nx: p.nx, nz: p.nz, yawFacingRoad, yawFacingTraffic, s: p.s };
  }

  _inCollider(x, z, margin = 0) {
    const list = this.colliders;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      const dx = x - c.x;
      const dz = z - c.z;
      if (c.kind === 'circle') {
        const r = c.r + margin;
        if (dx * dx + dz * dz < r * r) return true;
      } else {
        const cos = Math.cos(c.yaw);
        const sin = Math.sin(c.yaw);
        const lx = dx * cos - dz * sin;
        const lz = dx * sin + dz * cos;
        if (Math.abs(lx) < c.halfW + margin && Math.abs(lz) < c.halfD + margin) return true;
      }
    }
    return false;
  }

  _inPaddy(x, z, margin = 0) {
    const plots = this.ground.paddyPlots || [];
    for (let i = 0; i < plots.length; i++) {
      const p = plots[i];
      if (Math.abs(x - p.cx) < p.hw + margin && Math.abs(z - p.cz) < p.hd + margin) return true;
    }
    return false;
  }

  _nearTree(x, z, dist = 1.0) {
    const trees = this.trees;
    for (let i = 0; i < trees.length; i++) {
      const t = trees[i];
      const d = dist + 0.38 * t.scale;
      const dx = x - t.x;
      const dz = z - t.z;
      if (dx * dx + dz * dz < d * d) return true;
    }
    return false;
  }

  /* ------------------------ landmark buildings ----------------------- */

  _buildLandmarks() {
    let index = 0;
    for (const spec of LANDMARK_SPECS) {
      const foot = LANDMARK_FOOT[spec.type];
      const placed = this._placeAlong(spec.ds, spec.lat, spec.side);
      const yaw = placed.yawFacingRoad;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);

      // Sample the terrain across the real building footprint.
      let hmin = Infinity;
      let hmax = -Infinity;
      for (let a = -1; a <= 1.0001; a += 0.5) {
        for (let b = -1; b <= 1.0001; b += 0.5) {
          const lx = a * foot.halfW;
          const lz = foot.cz + b * foot.halfD;
          const wx = placed.x + lx * cosY + lz * sinY;
          const wz = placed.z - lx * sinY + lz * cosY;
          const h = this.ground.getGroundHeightAt(wx, wz);
          if (h < hmin) hmin = h;
          if (h > hmax) hmax = h;
        }
      }
      // Seat the plinth on the LOWEST footprint corner so no corner floats
      // above the ground; the skirt fills any remaining gap.
      const floorY = hmin - 0.06;

      const id = `${spec.type}_${index}`;
      const wrapper = new THREE.Group();
      wrapper.name = `Landmark_${id}`;
      wrapper.position.set(placed.x, floorY, placed.z);
      wrapper.rotation.y = yaw;

      const model = this.templates[spec.type].clone(true);
      wrapper.add(model);

      // Stone foundation skirt reaching well below the terrain.
      const skirtGeo = new THREE.BoxGeometry(foot.skirtW * 2 + 0.14, 2.8, foot.skirtD * 2 + 0.14);
      const skirt = new THREE.Mesh(skirtGeo, this.stoneMaterial);
      skirt.name = `${id}_foundation_skirt`;
      skirt.position.set(0, 0.02 - 1.4, foot.skirtCZ);
      skirt.castShadow = true;
      skirt.receiveShadow = true;
      wrapper.add(skirt);

      wrapper.userData = {
        id, type: spec.type, ds: spec.ds, side: spec.side, lat: spec.lat, bend: spec.bend,
        floorY, groundMin: hmin, groundMax: hmax, footprint: foot, baseX: placed.x, baseZ: placed.z,
      };
      this.landmarksRoot.add(wrapper);
      wrapper.updateMatrixWorld(true);

      // Tea stall: a real warm bulb light inside the shack, placed on the
      // GLB's emissive "Bulb" mesh, so the wood, counter and nearby ground
      // pick up a small amber pool at dusk.
      if (spec.type === 'tea_stall') {
        let bulbMesh = null;
        model.traverse((o) => {
          if (!bulbMesh && o.isMesh && o.material?.name === 'Bulb') bulbMesh = o;
        });
        const bulbLocal = new THREE.Vector3(0, foot.halfH * 0.66, foot.cz);
        if (bulbMesh) {
          const box = new THREE.Box3().setFromObject(bulbMesh);
          bulbLocal.copy(wrapper.worldToLocal(box.getCenter(new THREE.Vector3())));
        }
        const bulbLight = new THREE.PointLight(0xffb45a, 7.0, 10.0, 2.0);
        bulbLight.name = `${id}_bulbLight`;
        bulbLight.position.copy(bulbLocal);
        bulbLight.castShadow = false;
        wrapper.add(bulbLight);
        this.bulbLights.push(bulbLight);
      }

      // Collision box (world-space centre, OBB).
      const wcx = placed.x + sinY * foot.cz;
      const wcz = placed.z + cosY * foot.cz;
      const collider = {
        kind: 'box', type: spec.type, id, x: wcx, z: wcz, yaw,
        halfW: foot.halfW, halfD: foot.halfD, y: floorY, halfH: foot.halfH,
      };
      this.colliders.push(collider);

      this.landmarks.push({
        id, type: spec.type, ds: spec.ds, side: spec.side, lat: spec.lat, bend: spec.bend,
        x: placed.x, y: floorY, z: placed.z, yaw, floorY, groundMin: hmin, groundMax: hmax,
        halfW: foot.halfW, halfD: foot.halfD, halfH: foot.halfH, footprint: foot,
        collider, triangles: model.userData.modelTriangles,
      });
      index++;
    }
    this.counts.landmarks = this.landmarks.length;
    this.counts.teaStalls = this.landmarks.filter((l) => l.type === 'tea_stall').length;
    this.counts.houses = this.landmarks.filter((l) => l.type === 'village_house').length;
    this.counts.bulbLights = this.bulbLights.length;
  }

  /* ---------------------------- milestones --------------------------- */

  _makeMilestoneCanvas(spec) {
    const W = 384;
    const H = 768;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, W, H);

    const path = () => {
      const rTop = W / 2;
      const rBot = 30;
      ctx.beginPath();
      ctx.moveTo(0, H - rBot);
      ctx.lineTo(0, rTop);
      ctx.arc(W / 2, rTop, rTop, Math.PI, 0, false);
      ctx.lineTo(W, H - rBot);
      ctx.quadraticCurveTo(W, H, W - rBot, H);
      ctx.lineTo(rBot, H);
      ctx.quadraticCurveTo(0, H, 0, H - rBot);
      ctx.closePath();
    };

    // silhouette fill: yellow upper band, white lower panel
    ctx.save();
    path();
    ctx.clip();
    ctx.fillStyle = '#f2c41d';
    ctx.fillRect(0, 0, W, 338);
    ctx.fillStyle = '#f6f1df';
    ctx.fillRect(0, 338, W, H - 338);
    // subtle weathering streaks
    ctx.fillStyle = 'rgba(110, 92, 56, 0.10)';
    for (let i = 0; i < 14; i++) {
      const x = (i * 73 + 19) % W;
      ctx.fillRect(x, 0, 5 + (i % 4) * 4, H);
    }
    ctx.fillStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.fillRect(0, 0, W, 34);
    ctx.restore();

    // borders + divider
    ctx.strokeStyle = '#16130d';
    ctx.lineWidth = 10;
    ctx.lineJoin = 'round';
    path();
    ctx.stroke();
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(14, 338);
    ctx.lineTo(W - 14, 338);
    ctx.stroke();
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(34, 655);
    ctx.lineTo(W - 34, 655);
    ctx.stroke();

    const fitText = (text, maxWidth, baseSize, y, fill = '#14110b') => {
      let size = baseSize;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      do {
        ctx.font = `900 ${size}px "Arial Black", "DejaVu Sans", Arial, sans-serif`;
        if (ctx.measureText(text).width <= maxWidth) break;
        size -= 2;
      } while (size > 18);
      ctx.lineWidth = Math.max(2, size * 0.04);
      ctx.strokeStyle = 'rgba(246, 241, 223, 0.55)';
      ctx.strokeText(text, W / 2, y);
      ctx.fillStyle = fill;
      ctx.fillText(text, W / 2, y);
    };

    fitText(spec.topName, 330, 48, 148, '#14110b');
    fitText(spec.topKm, 300, 88, 266, '#14110b');
    fitText(spec.botName, 326, 48, 468, '#14110b');
    fitText(spec.botKm, 300, 84, 596, '#14110b');
    fitText('NH 744', 220, 34, 712, '#7c1d12');
    // small diamond accents
    for (const cx of [48, W - 48]) {
      ctx.fillStyle = '#16130d';
      ctx.beginPath();
      ctx.moveTo(cx, 418); ctx.lineTo(cx + 11, 432); ctx.lineTo(cx, 446); ctx.lineTo(cx - 11, 432);
      ctx.closePath(); ctx.fill();
    }

    // Opaque colour behind transparent pixels (kills mip-map edge fringes).
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = '#f6f1df';
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'source-over';
    return c;
  }

  _milestoneTextures() {
    if (this._msTextures) return this._msTextures;
    this._msTextures = MILESTONE_TEXTS.map((spec) => {
      const tex = new THREE.CanvasTexture(this._makeMilestoneCanvas(spec));
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = this._maxAniso;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.needsUpdate = true;
      return tex;
    });
    return this._msTextures;
  }

  _makeMilestoneGeometry() {
    // Concrete body: rectangular base with a rounded arch top, extruded 0.26m.
    const W = 0.70;
    const D = 0.30;
    const bodyH = 1.22;
    const r = W / 2;
    const shape = new THREE.Shape();
    shape.moveTo(-r, 0);
    shape.lineTo(r, 0);
    shape.lineTo(r, bodyH);
    shape.absarc(0, bodyH, r, 0, Math.PI, false);
    shape.lineTo(-r, 0);
    const geo = new THREE.ExtrudeGeometry(shape, { depth: D, bevelEnabled: false, curveSegments: 12 });
    geo.translate(0, 0, -D / 2);
    return geo;
  }

  _makeMilestoneCapGeometry() {
    // Painted yellow sleeve over the top ~42% of the milestone body.
    const W = 0.706;
    const D = 0.308;
    const bodyH = 1.22;
    const r = W / 2;
    const y0 = 0.84;
    const shape = new THREE.Shape();
    shape.moveTo(-r, y0);
    shape.lineTo(r, y0);
    shape.lineTo(r, bodyH);
    shape.absarc(0, bodyH, r, 0, Math.PI, false);
    shape.lineTo(-r, y0);
    const geo = new THREE.ExtrudeGeometry(shape, { depth: D, bevelEnabled: false, curveSegments: 12 });
    geo.translate(0, 0, -D / 2);
    return geo;
  }

  _buildMilestones() {
    const textures = this._milestoneTextures();
    const bodyGeo = this._makeMilestoneGeometry();
    const capGeo = this._makeMilestoneCapGeometry();
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0xd6cebb, roughness: 0.95, metalness: 0 });
    const capMat = new THREE.MeshStandardMaterial({ color: 0xf0c01c, roughness: 0.78, metalness: 0 });
    const faceGeo = new THREE.PlaneGeometry(0.70, 1.40);

    MILESTONE_SPECS.forEach((spec, i) => {
      const placed = this._placeAlong(spec.ds, spec.lat, spec.side);
      const rawGy = this.ground.getGroundHeightAt(placed.x, placed.z);
      const gy = this._terrainVisualY(placed.x, placed.z);
      const baseY = gy - 0.04;
      const yaw = placed.yawFacingTraffic;
      const txt = MILESTONE_TEXTS[spec.variant];

      const grp = new THREE.Group();
      grp.name = `Milestone_${i}`;
      grp.position.set(placed.x, baseY, placed.z);
      grp.rotation.y = yaw;

      const body = new THREE.Mesh(bodyGeo, bodyMat);
      body.name = `MilestoneBody_${i}`;
      body.castShadow = true;
      body.receiveShadow = true;
      grp.add(body);

      const cap = new THREE.Mesh(capGeo, capMat);
      cap.name = `MilestoneCap_${i}`;
      cap.castShadow = true;
      cap.receiveShadow = true;
      grp.add(cap);

      const faceMat = new THREE.MeshStandardMaterial({
        map: textures[spec.variant], alphaTest: 0.5, transparent: false, side: THREE.FrontSide,
        roughness: 0.72, metalness: 0, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
      });
      const faceFront = new THREE.Mesh(faceGeo, faceMat);
      faceFront.name = `MilestoneFace_${i}_front`;
      faceFront.position.set(0, 0.87, 0.156);
      faceFront.castShadow = false;
      grp.add(faceFront);
      const faceBack = new THREE.Mesh(faceGeo, faceMat);
      faceBack.name = `MilestoneFace_${i}_back`;
      faceBack.position.set(0, 0.87, -0.156);
      faceBack.rotation.y = Math.PI;
      grp.add(faceBack);

      this.group.add(grp);

      const collider = {
        kind: 'box', type: 'milestone', id: `milestone_${i}`,
        x: placed.x, z: placed.z, yaw, halfW: 0.38, halfD: 0.2, y: baseY, halfH: 1.6,
      };
      this.colliders.push(collider);
      const front = `${txt.topName} ${txt.topKm}`;
      const bottom = `${txt.botName} ${txt.botKm}`;
      this.milestones.push({
        i, ds: spec.ds, side: spec.side, lat: spec.lat, x: placed.x, y: baseY, z: placed.z, yaw, groundY: rawGy, baseY,
        variant: spec.variant, topName: txt.topName, topKm: txt.topKm, botName: txt.botName, botKm: txt.botKm,
        text: `${front} / ${bottom}`, texture: textures[spec.variant], group: grp, collider,
        faceWorldHeight: 1.40, height: 1.57, colliderHalfW: 0.38,
      });
    });
    this.counts.milestones = this.milestones.length;
  }

  /* ---------------------- power poles + wires ------------------------ */

  _buildPowerLines() {
    const poleParts = [];
    const addPart = (geo, x, y, z, rx = 0, ry = 0, rz = 0) => {
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(x, y, z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
        new THREE.Vector3(1, 1, 1),
      );
      geo.applyMatrix4(m);
      poleParts.push(geo);
    };
    addPart(new THREE.CylinderGeometry(0.105, 0.175, 8.8, 8, 1), 0, 4.4, 0);
    addPart(new THREE.BoxGeometry(1.95, 0.095, 0.12), 0, 7.48, 0);
    addPart(new THREE.BoxGeometry(1.35, 0.085, 0.11), 0, 6.98, 0);
    addPart(new THREE.BoxGeometry(0.16, 0.36, 0.14), 0, 7.3, 0);
    for (const x of POLE_XS) {
      addPart(new THREE.CylinderGeometry(0.055, 0.07, 0.18, 7, 1), x, 7.62, 0);
    }
    for (const x of [-0.56, 0.56]) {
      addPart(new THREE.CylinderGeometry(0.05, 0.065, 0.16, 7, 1), x, 7.11, 0);
    }
    const poleGeo = mergeGeometries(poleParts, false);
    poleParts.forEach((g) => g.dispose());
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x9c9a92, roughness: 0.93, metalness: 0.02 });
    const poles = new THREE.InstancedMesh(poleGeo, poleMat, POLE_COUNT);
    poles.name = 'VillagePowerPoles';
    poles.castShadow = true;
    poles.receiveShadow = true;

    const spacing = this._roadLength / POLE_COUNT;
    const anchors = [[], [], []];
    const dummy = new THREE.Object3D();
    for (let i = 0; i < POLE_COUNT; i++) {
      const ds = 10 + i * spacing;
      const placed = this._placeAlong(ds, Math.abs(POLE_LAT), -1); // left side of the road
      const gy = this.ground.getGroundHeightAt(placed.x, placed.z);
      const baseY = this._terrainVisualY(placed.x, placed.z) - 0.22;
      const yaw = placed.yawFacingTraffic;
      dummy.position.set(placed.x, baseY, placed.z);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      poles.setMatrixAt(i, dummy.matrix);

      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      for (let w = 0; w < 3; w++) {
        const lx = POLE_XS[w];
        anchors[w].push(new THREE.Vector3(
          placed.x + cosY * lx,
          baseY + WIRE_ATTACH_Y,
          placed.z - sinY * lx,
        ));
      }
      this.poles.push({
        i, ds, side: -1, lat: Math.abs(POLE_LAT), x: placed.x, z: placed.z, yaw, groundY: gy, baseY,
        topY: baseY + 8.8, embedded: gy - baseY,
      });
      this.colliders.push({ kind: 'circle', type: 'pole', id: `pole_${i}`, x: placed.x, z: placed.z, r: 0.34, y: gy });
    }
    poles.instanceMatrix.needsUpdate = true;
    poles.computeBoundingSphere?.();
    this.group.add(poles);
    this.instancedMeshes.powerPoles = poles;

    const wireMat = new THREE.LineBasicMaterial({ color: 0x1d2126, transparent: true, opacity: 0.92 });
    const wireRand = mulberry32(4411);
    let spans = 0;
    for (let w = 0; w < 3; w++) {
      const pts = [];
      for (let i = 0; i < POLE_COUNT; i++) {
        const a = anchors[w][i];
        const b = anchors[w][(i + 1) % POLE_COUNT];
        const span = a.distanceTo(b);
        const sag = 0.7 + wireRand() * 0.35 + clamp(span / 140, 0, 0.3);
        const p1 = a.clone().lerp(b, 0.25); p1.y -= sag * 0.56;
        const p2 = a.clone().lerp(b, 0.5);  p2.y -= sag;
        const p3 = a.clone().lerp(b, 0.75); p3.y -= sag * 0.56;
        const curve = new THREE.CatmullRomCurve3([a.clone(), p1, p2, p3, b.clone()], false, 'centripetal', 0.5);
        const samples = curve.getPoints(10);
        for (let k = 0; k < samples.length - 1; k++) {
          pts.push(samples[k].x, samples[k].y, samples[k].z, samples[k + 1].x, samples[k + 1].y, samples[k + 1].z);
        }
        if (w === 0) spans++;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      geo.computeBoundingSphere();
      const line = new THREE.LineSegments(geo, wireMat);
      line.name = `VillagePowerWire_${w}`;
      line.frustumCulled = true;
      this.group.add(line);
      this.wires.push({
        index: w, line, curves: POLE_COUNT, spans,
        sagRange: [0.7, 1.05], segmentCount: pts.length / 6,
      });
    }
    this.counts.poles = this.poles.length;
    this.counts.wires = this.wires.length;
    this.counts.wireSpans = spans;
  }

  /* ------------------------------- trees ----------------------------- */

  _treeGeometries(template) {
    const out = [];
    template.updateMatrixWorld(true);
    template.traverse((o) => {
      if (!o.isMesh) return;
      const geo = o.geometry.clone();
      geo.applyMatrix4(o.matrixWorld);
      const mat = o.material;
      out.push({
        geometry: geo,
        material: mat,
        matName: mat?.name || 'mat',
        isLeaf: /leaf/i.test(mat?.name || ''),
      });
    });
    return out;
  }

  _generateTreeList() {
    const rand = this.rand;
    const list = [];
    // Expose the growing list so _nearTree() enforces spacing during generation.
    this.trees = list;
    const L = this._roadLength;
    const plots = this.ground.paddyPlots || [];

    // --- Coconut palms: roadside grass belt + field margins -----------------
    let guard = 0;
    while (list.filter((t) => t.type === 'coconut').length < COCONUT_TARGET && guard++ < 9000) {
      const ds = rand() * L;
      const side = rand() < 0.5 ? 1 : -1;
      const lat = 9.6 + rand() * 5.8;
      const p = this._placeAlong(ds, lat, side);
      const { x, z } = p;
      if (Math.hypot(x, z) > 332) continue;
      const nr = this.ground._nearestRoad(x, z);
      if (!nr || nr.dist < 9.3 || nr.dist > 17.2) continue;
      if (this._inCollider(x, z, 1.9)) continue;
      if (this._inPaddy(x, z, 0.8)) continue;
      if (this._nearTree(x, z, 2.6)) continue;
      const gy = this.ground.getGroundHeightAt(x, z);
      const visualY = this._terrainVisualY(x, z);
      const scale = 0.86 + rand() * 0.42;
      const baseY = visualY - 0.06;
      list.push({
        type: 'coconut', x, z, ds, side, lat, groundY: gy, terrainY: visualY, baseY, footY: baseY - 0.12 * scale,
        scale, scaleY: scale * (0.92 + rand() * 0.2), yaw: rand() * Math.PI * 2,
        tiltX: (rand() - 0.5) * 0.17, tiltZ: (rand() - 0.5) * 0.17,
        tint: [0.86 + rand() * 0.2, 0.9 + rand() * 0.2, 0.78 + rand() * 0.18],
      });
    }

    // --- Palmyra palms: on paddy field bund corners -------------------------
    const order = plots.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const usedPlots = new Set();
    const palmyra = list.filter((t) => t.type === 'palmyra');
    const tryPlacePalmyra = (x, z, ds, side, lat) => {
      if (palmyra.length >= PALMYRA_TARGET) return false;
      if (Math.hypot(x, z) > 334) return false;
      const nr = this.ground._nearestRoad(x, z);
      if (!nr || nr.dist < 10.4) return false;
      if (this._inCollider(x, z, 2.3)) return false;
      if (this._nearTree(x, z, 3.4)) return false;
      const gy = this.ground.getGroundHeightAt(x, z);
      const visualY = this._terrainVisualY(x, z);
      // Placed on a raised bund corner (+0.09) – trunk base stays embedded.
      const baseY = visualY + 0.09;
      const scale = 0.86 + rand() * 0.36;
      const t = {
        type: 'palmyra', x, z, ds, side, lat, groundY: gy, terrainY: visualY, baseY, bundLift: 0.09,
        footY: baseY - 0.12 * scale,
        scale, scaleY: scale * (0.94 + rand() * 0.16), yaw: rand() * Math.PI * 2,
        tiltX: (rand() - 0.5) * 0.14, tiltZ: (rand() - 0.5) * 0.14,
        tint: [0.88 + rand() * 0.18, 0.92 + rand() * 0.16, 0.8 + rand() * 0.16],
      };
      list.push(t);
      palmyra.push(t);
      return true;
    };
    for (const pi of order) {
      if (palmyra.length >= PALMYRA_TARGET) break;
      if (usedPlots.has(pi)) continue;
      const pl = plots[pi];
      const bx = pl.hw + 0.42;
      const bz = pl.hd + 0.42;
      const corners = [
        [pl.cx - bx, pl.cz - bz], [pl.cx + bx, pl.cz - bz],
        [pl.cx + bx, pl.cz + bz], [pl.cx - bx, pl.cz + bz],
      ];
      const start = Math.floor(rand() * 4);
      for (let k = 0; k < 4; k++) {
        const [x, z] = corners[(start + k) % 4];
        // offset slightly outward from the field along the diagonal
        const ox = x + Math.sign(x - pl.cx) * 0.25;
        const oz = z + Math.sign(z - pl.cz) * 0.25;
        const nr = this.ground._nearestRoad(ox, oz);
        const ds = nr ? ((nr.s - this._startS) % L + L) % L : 0;
        const side = nr && nr.lateral >= 0 ? 1 : -1;
        if (tryPlacePalmyra(ox, oz, ds, side, nr ? nr.dist : 0)) {
          usedPlots.add(pi);
          break;
        }
      }
    }
    // top-up palmyras on the road-side belt if fields could not supply all
    guard = 0;
    while (palmyra.length < PALMYRA_TARGET && guard++ < 4000) {
      const ds = rand() * L;
      const side = rand() < 0.5 ? 1 : -1;
      const lat = 10.6 + rand() * 4.6;
      const p = this._placeAlong(ds, lat, side);
      tryPlacePalmyra(p.x, p.z, ds, side, lat);
    }
    return list;
  }

  _buildTrees() {
    const list = this._generateTreeList();
    const byType = { coconut: [], palmyra: [] };
    list.forEach((t, idx) => {
      t.index = idx;
      byType[t.type].push(t);
      const armor = t.type === 'coconut' ? 0.36 : 0.42;
      this.colliders.push({
        kind: 'circle', type: 'tree', treeType: t.type, id: `${t.type}_${t.index}`,
        x: t.x, z: t.z, r: armor * t.scale + 0.12, y: t.baseY,
      });
    });

    const templateKey = { coconut: 'coconut_palm', palmyra: 'palmyra_palm' };
    const label = { coconut: 'CoconutPalm', palmyra: 'PalmyraPalm' };
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    for (const type of ['coconut', 'palmyra']) {
      const trees = byType[type];
      if (!trees.length) continue;
      const parts = this._treeGeometries(this.templates[templateKey[type]]);
      for (const part of parts) {
        const mesh = new THREE.InstancedMesh(part.geometry, part.material, trees.length);
        mesh.name = `Village${label[type]}_${part.matName}`;
        // Palm fronds cast: the shadow map honours alphaTest cut-outs, so
        // the frond silhouette (not a solid quad) lands on the road.
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        for (let i = 0; i < trees.length; i++) {
          const t = trees[i];
          dummy.position.set(t.x, t.baseY, t.z);
          dummy.rotation.set(t.tiltX, t.yaw, t.tiltZ, 'YXZ');
          dummy.scale.set(t.scale, t.scaleY, t.scale);
          dummy.updateMatrix();
          mesh.setMatrixAt(i, dummy.matrix);
          // Gentle per-instance colour variation (leaves & trunk).
          if (part.isLeaf) {
            color.setRGB(t.tint[0] * (0.9 + 0.18 * ((i * 37) % 11) / 11), t.tint[1], t.tint[2]);
          } else {
            const k = 0.9 + 0.14 * ((i * 29) % 13) / 13;
            color.setRGB(k, k * 0.98, k * 0.94);
          }
          mesh.setColorAt(i, color);
        }
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.computeBoundingSphere?.();
        this.group.add(mesh);
        this.instancedMeshes[mesh.name] = mesh;
      }
    }
    this.counts.coconutPalms = byType.coconut.length;
    this.counts.palmyraPalms = byType.palmyra.length;
    this.counts.trees = list.length; // palms only; banyan/banana are added later
  }

  /* ----------------------- canopy banyan trees ----------------------- */

  _buildBanyan() {
    // 22 big banyan trees give broad shade; their leaf shadows fall across
    // the road (they sit lat 10–16 m, trunks on the grassy verge).
    const rand = this.rand;
    const L = this._roadLength;
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    const placements = [];
    let guard = 0;
    while (placements.length < BANYAN_TARGET && guard++ < 6000) {
      const ds = rand() * L;
      const side = rand() < 0.5 ? 1 : -1;
      const lat = 10.5 + rand() * 5.5;
      const p = this._placeAlong(ds, lat, side);
      const { x, z } = p;
      if (Math.hypot(x, z) > 322) continue;
      const nr = this.ground._nearestRoad(x, z);
      if (!nr || nr.dist < 10.4 || nr.dist > 16.5) continue;
      if (this._inCollider(x, z, 3.4)) continue;
      if (this._inPaddy(x, z, 1.2)) continue;
      if (this._nearTree(x, z, 4.2)) continue;
      const gy = this._terrainVisualY(x, z);
      const scale = 0.82 + rand() * 0.5;
      const yaw = rand() * Math.PI * 2;
      const bBaseY = gy - 0.10;
      const rec = {
        type: 'banyan', x, z, ds, side, lat, groundY: gy, baseY: bBaseY,
        footY: bBaseY - 0.12 * scale, terrY: gy,
        scale, scaleY: scale * (0.9 + rand() * 0.24),
        yaw, tiltX: (rand() - 0.5) * 0.07, tiltZ: (rand() - 0.5) * 0.07,
        tint: [0.84 + rand() * 0.2, 0.9 + rand() * 0.18, 0.76 + rand() * 0.18],
      };
      placements.push(rec);
      // Register immediately so subsequent placements (and banana) respect spacing.
      this.trees.push({ ...rec, index: this.trees.length });
      this.colliders.push({
        kind: 'circle', type: 'tree', treeType: 'banyan',
        id: `banyan_${this.trees.length - 1}`, x: rec.x, z: rec.z,
        r: 0.6 * rec.scale + 0.2, y: rec.baseY,
      });
    }

    // One InstancedMesh per GLB material, exactly like _buildTrees.
    const parts = this._treeGeometries(this.templates.banyan_tree);
    for (const part of parts) {
      const mesh = new THREE.InstancedMesh(part.geometry, part.material, placements.length);
      mesh.name = `VillageBanyan_${part.matName}`;
      // The banyan crown is the tree that must throw a big shadow across
      // the road at golden hour — leaves included.
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      for (let i = 0; i < placements.length; i++) {
        const t = placements[i];
        dummy.position.set(t.x, t.baseY, t.z);
        dummy.rotation.set(t.tiltX, t.yaw, t.tiltZ, 'YXZ');
        dummy.scale.set(t.scale, t.scaleY, t.scale);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        if (part.isLeaf) {
          color.setRGB(t.tint[0], t.tint[1], t.tint[2]);
        } else {
          const k = 0.9 + 0.14 * ((i * 29) % 13) / 13;
          color.setRGB(k, k * 0.98, k * 0.94);
        }
        mesh.setColorAt(i, color);
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere?.();
      this.group.add(mesh);
      this.instancedMeshes[mesh.name] = mesh;
    }
    this.counts.banyanTrees = placements.length;
  }

  /* -------------------------- banana plants -------------------------- */

  _buildBanana() {
    const rand = this.rand;
    const L = this._roadLength;
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    const placements = [];
    let guard = 0;
    while (placements.length < BANANA_TARGET && guard++ < 6000) {
      const ds = rand() * L;
      const side = rand() < 0.5 ? 1 : -1;
      const lat = 9.0 + rand() * 5.0;
      const p = this._placeAlong(ds, lat, side);
      const { x, z } = p;
      if (Math.hypot(x, z) > 330) continue;
      const nr = this.ground._nearestRoad(x, z);
      if (!nr || nr.dist < 9.2 || nr.dist > 15.8) continue;
      if (this._inCollider(x, z, 1.7)) continue;
      if (this._inPaddy(x, z, 0.8)) continue;
      if (this._nearTree(x, z, 1.9)) continue;
      const gy = this._terrainVisualY(x, z);
      const scale = 0.7 + rand() * 0.55;
      const rec = {
        type: 'banana', x, z, ds, side, lat, groundY: gy, baseY: gy - 0.04,
        footY: gy - 0.04 * scale, terrY: gy, scale, scaleY: scale * (0.86 + rand() * 0.3),
        yaw: rand() * Math.PI * 2, tiltX: (rand() - 0.5) * 0.16, tiltZ: (rand() - 0.5) * 0.16,
        tint: [0.86 + rand() * 0.18, 0.9 + rand() * 0.16, 0.72 + rand() * 0.18],
      };
      placements.push(rec);
      this.trees.push({ ...rec, index: this.trees.length });
      this.colliders.push({
        kind: 'circle', type: 'tree', treeType: 'banana',
        id: `banana_${this.trees.length - 1}`, x: rec.x, z: rec.z,
        r: 0.42 * rec.scale + 0.12, y: rec.baseY,
      });
    }

    const parts = this._treeGeometries(this.templates.banana_plant);
    for (const part of parts) {
      const mesh = new THREE.InstancedMesh(part.geometry, part.material, placements.length);
      mesh.name = `VillageBanana_${part.matName}`;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      for (let i = 0; i < placements.length; i++) {
        const t = placements[i];
        dummy.position.set(t.x, t.baseY, t.z);
        dummy.rotation.set(t.tiltX, t.yaw, t.tiltZ, 'YXZ');
        dummy.scale.set(t.scale, t.scaleY, t.scale);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        if (part.isLeaf) color.setRGB(t.tint[0], t.tint[1], t.tint[2]);
        else {
          const k = 0.88 + 0.14 * ((i * 31) % 17) / 17;
          color.setRGB(k, k * 0.99, k * 0.95);
        }
        mesh.setColorAt(i, color);
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere?.();
      this.group.add(mesh);
      this.instancedMeshes[mesh.name] = mesh;
    }
    this.counts.bananaPlants = placements.length;
  }

  /* -------------------------- fern clusters -------------------------- */

  _buildFerns() {
    // Dense fern clusters at the dirt-shoulder edge: alpha-cutout fronds
    // from a dedicated texture (procedural — a fan of tapered blades).
    const rand = this.rand;
    const L = this._roadLength;
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    const placements = [];
    let guard = 0;
    while (placements.length < FERN_TARGET && guard++ < 9000) {
      const ds = rand() * L;
      const side = rand() < 0.5 ? 1 : -1;
      const lat = 7.4 + rand() * 3.2;
      const p = this._placeAlong(ds, lat, side);
      const { x, z } = p;
      if (Math.hypot(x, z) > 336) continue;
      const nr = this.ground._nearestRoad(x, z);
      if (!nr || nr.dist < 7.4 || nr.dist > 11.0) continue;
      if (this._inCollider(x, z, 0.45)) continue;
      if (this._inPaddy(x, z, 0.4)) continue;
      if (this._nearTree(x, z, 0.8)) continue;
      const gy = this._terrainVisualY(x, z);
      const scale = 0.6 + rand() * 0.55;
      placements.push({
        x, z, y: gy - 0.015, groundY: gy, terrainY: gy, scale,
        scaleY: scale * (0.82 + rand() * 0.5), yaw: rand() * Math.PI * 2,
        tiltX: (rand() - 0.5) * 0.14, tiltZ: (rand() - 0.5) * 0.14,
        color: [0.7 + rand() * 0.3, 0.86 + rand() * 0.2, 0.58 + rand() * 0.26],
      });
    }
    const geo = makeCrossCardGeometry(1.15, 0.72, 3);
    const mat = this.material.fern;
    const mesh = new THREE.InstancedMesh(geo, mat, placements.length);
    mesh.name = 'VillageFerns';
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    for (let i = 0; i < placements.length; i++) {
      const t = placements[i];
      dummy.position.set(t.x, t.y, t.z);
      dummy.rotation.set(t.tiltX, t.yaw, t.tiltZ, 'YXZ');
      dummy.scale.set(t.scale, t.scaleY, t.scale);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      color.setRGB(t.color[0], t.color[1], t.color[2]);
      mesh.setColorAt(i, color);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere?.();
    this.group.add(mesh);
    this.instancedMeshes.fern = mesh;
    this.ferns = placements;
    this.counts.ferns = placements.length;
  }

  /* ------------------------- paddy & roadside ------------------------ */

  _initFoliageMaterials() {
    const t = this.textures;
    const make = (map, alphaTest, extra = {}) => new THREE.MeshStandardMaterial({
      map, alphaTest, transparent: false, side: THREE.DoubleSide, depthWrite: true,
      roughness: 0.94, metalness: 0, color: 0xffffff, ...extra,
    });
    this.material.paddy = make(t.paddyTuft, 0.42, { envMapIntensity: 0.25 });
    this.material.wildGrass = make(t.wildGrass, 0.4, { envMapIntensity: 0.3 });
    this.material.bush = make(t.bush, 0.42, { envMapIntensity: 0.28 });
    this.material.fern = make(t.fern, 0.38, { envMapIntensity: 0.3 });
    // Evening breeze: paddy / grass / ferns / bushes sway in the vertex
    // shader (the card tip moves, the root stays planted).
    this._addWindSway(this.material.paddy, 1.0);
    this._addWindSway(this.material.wildGrass, 0.8);
    this._addWindSway(this.material.fern, 0.6);
    this._addWindSway(this.material.bush, 0.32);
  }

  /** Inject a wind sway into an instanced foliage material. */
  _addWindSway(mat, strength = 1) {
    const wind = this._windUniform;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uWindTime = wind;
      shader.uniforms.uWindStrength = { value: strength };
      shader.vertexShader = 'uniform float uWindTime;\nuniform float uWindStrength;\n' + shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
         #ifdef USE_INSTANCING
           float windPhase = instanceMatrix[3].x * 0.31 + instanceMatrix[3].z * 0.23;
           float windW = clamp(position.y / 0.8, 0.0, 1.0);
           float windSway = sin(uWindTime * 1.6 + windPhase) * 0.055 + sin(uWindTime * 2.9 + windPhase * 1.7) * 0.022;
           transformed.x += windSway * windW * uWindStrength;
           transformed.z += windSway * 0.6 * windW * uWindStrength;
         #endif`,
      );
    };
    mat.customProgramCacheKey = () => 'villageWind_' + strength.toFixed(2);
    mat.needsUpdate = true;
  }

  /** Advance the foliage wind clock (called once per frame). */
  updateWind(dt) {
    this._windUniform.value += dt;
  }

  _buildPaddyTufts() {
    const rand = this.rand;
    const list = [];
    const plots = this.ground.paddyPlots || [];
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    for (let pi = 0; pi < plots.length; pi++) {
      const p = plots[pi];
      const m = 1.35;
      const usableW = Math.max(1, p.hw - m);
      const usableD = Math.max(1, p.hd - m);
      const cellW = (usableW * 2) / PADDY_COLS;
      const cellD = (usableD * 2) / PADDY_ROWS;
      const plotTint = (p.tint ?? 1) * (0.94 + rand() * 0.14);
      for (let iz = 0; iz < PADDY_ROWS; iz++) {
        for (let ix = 0; ix < PADDY_COLS; ix++) {
          const x = p.cx - usableW + (ix + 0.5) * cellW + (rand() - 0.5) * cellW * 0.82;
          const z = p.cz - usableD + (iz + 0.5) * cellD + (rand() - 0.5) * cellD * 0.82;
          if (Math.hypot(x, z) > 336) continue;
          const nr = this.ground._nearestRoad(x, z);
          if (nr && nr.dist < 9.0) continue;
          if (this._inCollider(x, z, 0.55)) continue;
          const gy = this.ground.getGroundHeightAt(x, z);
          const scale = 0.98 + rand() * 0.5;
          list.push({
            x, z, y: gy + 0.038, groundY: gy, scale,
            scaleY: scale * (0.86 + rand() * 0.34), yaw: rand() * Math.PI * 2,
            tiltX: (rand() - 0.5) * 0.12, tiltZ: (rand() - 0.5) * 0.12,
            color: [
              clamp(plotTint * (0.78 + rand() * 0.28), 0.62, 1.18),
              clamp(plotTint * (0.9 + rand() * 0.2), 0.75, 1.18),
              clamp(plotTint * (0.62 + rand() * 0.26), 0.5, 1.05),
            ],
          });
        }
      }
    }

    const geo = makeCrossCardGeometry(0.95, 0.82, 3);
    const mesh = new THREE.InstancedMesh(geo, this.material.paddy, list.length);
    mesh.name = 'VillagePaddyTufts';
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      dummy.position.set(t.x, t.y, t.z);
      dummy.rotation.set(t.tiltX, t.yaw, t.tiltZ, 'YXZ');
      dummy.scale.set(t.scale, t.scaleY, t.scale);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      color.setRGB(t.color[0], t.color[1], t.color[2]);
      mesh.setColorAt(i, color);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere?.();
    this.group.add(mesh);
    this.instancedMeshes.paddyTufts = mesh;
    this.paddyTufts = list;
    this.counts.paddyTufts = list.length;
  }

  _buildRoadsideFoliage() {
    const rand = this.rand;
    const L = this._roadLength;
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    // ---------------- wild verge grass (dense outside the dirt shoulder) ----
    const grass = [];
    let guard = 0;
    while (grass.length < GRASS_TARGET && guard++ < 24000) {
      const ds = rand() * L;
      const side = rand() < 0.5 ? 1 : -1;
      const lat = 7.72 + 7.2 * Math.pow(rand(), 1.9);
      const p = this._placeAlong(ds, lat, side);
      const { x, z } = p;
      if (Math.hypot(x, z) > 337) continue;
      const nr = this.ground._nearestRoad(x, z);
      if (!nr || nr.dist < 7.7 || nr.dist > 15.4) continue;
      if (this._inCollider(x, z, 0.5)) continue;
      if (this._nearTree(x, z, 0.55)) continue;
      if (this._inPaddy(x, z, 0.3)) continue;
      const gy = this.ground.getGroundHeightAt(x, z);
      const visualY = this._terrainVisualY(x, z);
      const scale = 0.64 + rand() * 0.52;
      grass.push({
        x, z, y: visualY - 0.01, groundY: gy, terrainY: visualY, scale,
        scaleY: scale * (0.82 + rand() * 0.55), yaw: rand() * Math.PI * 2,
        tiltX: (rand() - 0.5) * 0.2, tiltZ: (rand() - 0.5) * 0.2,
        color: [0.82 + rand() * 0.28, 0.84 + rand() * 0.24, 0.66 + rand() * 0.28],
      });
    }
    {
      const geo = makeCrossCardGeometry(0.95, 0.62, 3);
      const mesh = new THREE.InstancedMesh(geo, this.material.wildGrass, grass.length);
      mesh.name = 'VillageRoadsideGrass';
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      for (let i = 0; i < grass.length; i++) {
        const g = grass[i];
        dummy.position.set(g.x, g.y, g.z);
        dummy.rotation.set(g.tiltX, g.yaw, g.tiltZ, 'YXZ');
        dummy.scale.set(g.scale, g.scaleY, g.scale);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        color.setRGB(g.color[0], g.color[1], g.color[2]);
        mesh.setColorAt(i, color);
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere?.();
      this.group.add(mesh);
      this.instancedMeshes.roadsideGrass = mesh;
      this.grassList = grass;
    }

    // ---------------- leafy roadside bushes in dense clusters ---------------
    const bushes = [];
    guard = 0;
    let cluster = 0;
    while (bushes.length < BUSH_TARGET && guard++ < 900) {
      const cds = rand() * L;
      const cside = rand() < 0.5 ? 1 : -1;
      const clat = 9.7 + rand() * 5.7;
      const n = 4 + Math.floor(rand() * 3);
      for (let k = 0; k < n && bushes.length < BUSH_TARGET; k++) {
        const ds = cds + (rand() - 0.5) * 4.6;
        const lat = clat + (rand() - 0.5) * 2.8;
        const side = rand() < 0.88 ? cside : -cside;
        if (lat < 9.2) continue;
        const p = this._placeAlong(ds, lat, side);
        const { x, z } = p;
        if (Math.hypot(x, z) > 334) continue;
        const nr = this.ground._nearestRoad(x, z);
        if (!nr || nr.dist < 9.1 || nr.dist > 16.1) continue;
        if (this._inCollider(x, z, 1.0)) continue;
        if (this._nearTree(x, z, 1.05)) continue;
        if (this._inPaddy(x, z, 0.45)) continue;
        let tooClose = false;
        for (let b = Math.max(0, bushes.length - 10); b < bushes.length; b++) {
          const o = bushes[b];
          const dx = x - o.x, dz = z - o.z;
          if (dx * dx + dz * dz < 0.85 * 0.85) { tooClose = true; break; }
        }
        if (tooClose) continue;
        const gy = this.ground.getGroundHeightAt(x, z);
        const visualY = this._terrainVisualY(x, z);
        const scale = 0.78 + rand() * 0.56;
        bushes.push({
          x, z, y: visualY - 0.035, groundY: gy, terrainY: visualY, scale,
          scaleY: scale * (0.86 + rand() * 0.3), yaw: rand() * Math.PI * 2,
          tiltX: (rand() - 0.5) * 0.1, tiltZ: (rand() - 0.5) * 0.1, cluster: cluster % 60,
          color: [0.8 + rand() * 0.25, 0.86 + rand() * 0.2, 0.68 + rand() * 0.26],
        });
      }
      cluster++;
    }
    {
      const geo = makeCrossCardGeometry(1.95, 1.38, 3);
      const mesh = new THREE.InstancedMesh(geo, this.material.bush, bushes.length);
      mesh.name = 'VillageRoadsideBushes';
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      for (let i = 0; i < bushes.length; i++) {
        const b = bushes[i];
        dummy.position.set(b.x, b.y, b.z);
        dummy.rotation.set(b.tiltX, b.yaw, b.tiltZ, 'YXZ');
        dummy.scale.set(b.scale, b.scaleY, b.scale);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        color.setRGB(b.color[0], b.color[1], b.color[2]);
        mesh.setColorAt(i, color);
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere?.();
      this.group.add(mesh);
      this.instancedMeshes.roadsideBushes = mesh;
      this.bushList = bushes;
    }

    this.counts.roadsideGrass = grass.length;
    this.counts.roadsideBushes = bushes.length;
  }

  /* ------------------------------ debug ------------------------------ */

  getDebugInfo() {
    const im = this.instancedMeshes;
    return {
      ready: this.ready,
      counts: { ...this.counts },
      colliders: this.colliders.length,
      boxColliders: this.colliders.filter((c) => c.kind === 'box').length,
      circleColliders: this.colliders.filter((c) => c.kind === 'circle').length,
      landmarks: this.landmarks.map((l) => ({
        id: l.id, type: l.type, ds: l.ds, side: l.side, lat: l.lat, bend: l.bend,
        x: +l.x.toFixed(2), y: +l.y.toFixed(2), z: +l.z.toFixed(2), yaw: l.yaw,
        groundMin: +l.groundMin.toFixed(2), groundMax: +l.groundMax.toFixed(2),
        halfW: l.halfW, halfD: l.halfD, triangles: l.triangles,
      })),
      milestones: this.milestones.map((m) => ({
        i: m.i, x: +m.x.toFixed(2), y: +m.y.toFixed(2), z: +m.z.toFixed(2), ds: m.ds,
        lat: m.lat, text: m.text, groundY: +m.groundY.toFixed(2),
      })),
      poles: this.poles.length,
      wires: this.wires.length,
      wireSpans: this.counts.wireSpans,
      instancedCounts: {
        paddyTufts: im.paddyTufts?.count ?? 0,
        roadsideGrass: im.roadsideGrass?.count ?? 0,
        roadsideBushes: im.roadsideBushes?.count ?? 0,
        fern: im.fern?.count ?? 0,
        powerPoles: im.powerPoles?.count ?? 0,
        coconutMeshes: Object.keys(im).filter((k) => k.startsWith('VillageCoconutPalm')).map((k) => [k, im[k].count]),
        palmyraMeshes: Object.keys(im).filter((k) => k.startsWith('VillagePalmyraPalm')).map((k) => [k, im[k].count]),
        banyanMeshes: Object.keys(im).filter((k) => k.startsWith('VillageBanyan')).map((k) => [k, im[k].count]),
        bananaMeshes: Object.keys(im).filter((k) => k.startsWith('VillageBanana')).map((k) => [k, im[k].count]),
      },
      templateTriangles: Object.fromEntries(Object.entries(this.templates).map(([k, v]) => [k, v.userData.modelTriangles || 0])),
    };
  }
}

