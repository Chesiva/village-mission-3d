import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

/* ------------------------------------------------------------------ *
 *  VillagePostProcess.js — Step 4 + sunset anamorphic look.
 *
 *  1) RenderPass        scene, linear HDR
 *  2) RadialBlurPass    speed-driven edge streaking (car centre sharp)
 *  3) OutputPass        ACES filmic tone map + sRGB, exactly once
 *  4) UnrealBloomPass   filmic glow on display values
 *  5) AnamorphicPass    sunset lens: barrel distortion + radial chromatic
 *                       aberration, horizontal anamorphic streak, solar
 *                       halo, 6-point starburst, dispersion ring, lens
 *                       ghosts along the sun→centre optical axis
 *  6) CinematicGrade    display-space grade: contrast S-curve, warm
 *                       highlights, cool shadows, vignette, film grain
 *
 *  Passes 5 and 6 run AFTER tone mapping: they operate on bounded 0..1
 *  display values, so contrast / flare falloffs behave like a photograph.
 *
 *  devicePixelRatio is clamped to 1.5 (mobile 60 FPS ceiling).
 * ------------------------------------------------------------------ */

const _sunNdc = new THREE.Vector3();
const _camDir = new THREE.Vector3();
const _sunVec = new THREE.Vector3();

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/* ------------------------------ shaders ------------------------------ */

// Radial motion blur: sample N times along the ray from centre to pixel.
const RadialBlurShader = {
  uniforms: {
    tDiffuse: { value: null },
    uAmount: { value: 0 }, // 0..1
    uSize: { value: new THREE.Vector2(1, 1) },
    uCenter: { value: new THREE.Vector2(0.5, 0.52) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uAmount;
    uniform vec2 uSize;
    uniform vec2 uCenter;
    varying vec2 vUv;
    const int SAMPLES = 18;
    void main() {
      vec2 c = vUv - uCenter;
      float r = length(c);
      vec2 dir = c / max(r, 1e-4);
      // Blur strength peaks at the screen edges, vanishes at the centre.
      float w = smoothstep(0.08, 0.72, r);
      float amt = uAmount * w;
      if (amt < 0.004) {
        gl_FragColor = texture2D(tDiffuse, vUv);
        return;
      }
      vec4 col = vec4(0.0);
      float total = 0.0;
      for (int i = 0; i < SAMPLES; i++) {
        float fi = float(i) / float(SAMPLES - 1);
        float t = fi * fi;
        vec2 uv = vUv - dir * amt * t * 0.095;
        col += texture2D(tDiffuse, uv) * (1.0 - t);
        total += (1.0 - t);
      }
      gl_FragColor = col / total;
    }
  `,
};

/* Anamorphic sunset lens. Display-space (after ACES + sRGB).
 *  - barrel distortion + radial chromatic aberration (R/B split at edges)
 *  - optical horizontal streak (blue-teal haze, warm core) keyed to the sun
 *  - solar glow + 6-point diffraction star
 *  - thin dispersion halo ring
 *  - hexagonal aperture ghosts mirrored along the sun → centre axis
 * All flare energy is gated by uVis (sun in front + on screen) and by the
 * scene luminance at the sun's screen position (occlusion by trees etc). */
const AnamorphicShader = {
  uniforms: {
    tDiffuse: { value: null },
    uSunPos: { value: new THREE.Vector2(0.25, 0.75) }, // sun centre in uv
    uVis: { value: 1.0 },       // 0..1 sun visibility
    uAspect: { value: 16 / 9 },
    uIntensity: { value: 1.0 },
    uDistort: { value: 0.008 }, // barrel (subtle)
    uChroma: { value: 0.0005 }, // radial R/B split at edges (very subtle)
    uTime: { value: 0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uSunPos;
    uniform float uVis;
    uniform float uAspect;
    uniform float uIntensity;
    uniform float uDistort;
    uniform float uChroma;
    uniform float uTime;
    varying vec2 vUv;

    float hash21(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }
    float vnoise(vec2 p) {
      vec2 i = floor(p), f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      float a = hash21(i);
      float b = hash21(i + vec2(1.0, 0.0));
      float c = hash21(i + vec2(0.0, 1.0));
      float d = hash21(i + vec2(1.0, 1.0));
      return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
    }

    // Soft hexagonal aperture ghost: dim body, brighter rim.
    float ghost(vec2 p, vec2 c, float rad, float hex, float soft) {
      vec2 d = p - c;
      float a = atan(d.y, d.x);
      float r = length(d) * (1.0 + hex * cos(a * 6.0));
      float x = r / rad;
      float disc = smoothstep(1.0, 1.0 - soft, x);
      float rim = smoothstep(0.42, 0.92, x);
      return disc * (0.14 + 0.86 * rim);
    }

    void main() {
      vec2 c = vUv - 0.5;
      vec2 ca = vec2(c.x * uAspect, c.y);       // aspect-corrected centred coords
      float r2 = dot(ca, ca);

      // ---------- 1. lens distortion + chromatic aberration ----------
      float scale = 1.0 + uDistort * r2;
      vec2 uvD = 0.5 + c * scale;
      vec2 dir = c / max(length(c), 1e-4);
      vec2 caOff = vec2(dir.x / uAspect, dir.y) * (uChroma * r2);
      vec3 col;
      col.r = texture2D(tDiffuse, uvD + caOff).r;
      col.g = texture2D(tDiffuse, uvD).g;
      col.b = texture2D(tDiffuse, uvD - caOff).b;

      // ---------- sun coordinates ----------
      vec2 sunC = vec2((uSunPos.x - 0.5) * uAspect, uSunPos.y - 0.5);
      vec2 sunPx = ca - sunC;
      float dSun = length(sunPx);

      // Sun radiance from the scene: drives every flare element and gives
      // natural occlusion when a tree / hill covers the sun. Only applies
      // while the sun is inside the frame (off-screen sun clamps to an edge).
      // Peak luminance in a small neighbourhood around the sun: the flare
      // stays alive when palm fronds / a pole break across the disc (real
      // lenses keep flaring through foliage) and still dies behind a hill.
      vec2 suvC = clamp(uSunPos, vec2(0.004), vec2(0.996));
      float sunLuma = 0.0;
      sunLuma = max(sunLuma, dot(texture2D(tDiffuse, suvC).rgb, vec3(0.299, 0.587, 0.114)));
      sunLuma = max(sunLuma, dot(texture2D(tDiffuse, clamp(suvC + vec2(0.018, 0.0), vec2(0.004), vec2(0.996))).rgb, vec3(0.299, 0.587, 0.114)));
      sunLuma = max(sunLuma, dot(texture2D(tDiffuse, clamp(suvC - vec2(0.018, 0.0), vec2(0.004), vec2(0.996))).rgb, vec3(0.299, 0.587, 0.114)));
      sunLuma = max(sunLuma, dot(texture2D(tDiffuse, clamp(suvC + vec2(0.0, 0.022), vec2(0.004), vec2(0.996))).rgb, vec3(0.299, 0.587, 0.114)));
      sunLuma = max(sunLuma, dot(texture2D(tDiffuse, clamp(suvC - vec2(0.0, 0.022), vec2(0.004), vec2(0.996))).rgb, vec3(0.299, 0.587, 0.114)));
      float inFrame = step(0.01, uSunPos.x) * step(uSunPos.x, 0.99) * step(0.01, uSunPos.y) * step(uSunPos.y, 0.99);
      float occl = mix(1.0, smoothstep(0.28, 0.78, sunLuma), inFrame);
      float vis = uVis * occl * uIntensity;
      float sunBoost = 0.55 + 0.85 * clamp(sunLuma, 0.0, 1.0);

      // ---------- 2. anamorphic horizontal streak ----------
      float dx = (vUv.x - uSunPos.x) * uAspect;
      float dy = (vUv.y - uSunPos.y);
      float fallX = exp(-abs(dx) * 2.25);
      float bandCore = exp(-pow(dy / 0.0115, 2.0));
      float bandHaze = exp(-pow(dy / 0.042, 2.0));
      float bandGlow = exp(-pow(dy / 0.115, 2.0));
      // Dust / micro-imperfection modulation so the streak is not a clean bar.
      float dust = 0.80 + 0.40 * vnoise(vec2(dx * 11.0 + 3.1, dy * 210.0 + 7.7));
      float streak = fallX * dust * (bandCore * 1.05 + bandHaze * 0.26 + bandGlow * 0.075);
      // Optical blue-teal with a hot warm core right at the sun's row.
      vec3 anamTint = mix(vec3(0.40, 0.66, 1.28), vec3(1.35, 1.06, 0.74), pow(bandCore, 1.6) * 0.58);
      col += anamTint * streak * sunBoost * vis;

      // ---------- 3. solar glow ----------
      float glow = exp(-dSun * 5.0) * 0.12 + exp(-dSun * 15.0) * 0.20;
      col += vec3(1.0, 0.78, 0.50) * glow * vis;

      // ---------- 4. 6-point diffraction star (sunstar) ----------
      float sa = atan(sunPx.y, sunPx.x);
      float spikes = pow(abs(cos(sa * 3.0)), 55.0) + pow(abs(cos(sa * 3.0 + 0.52)), 95.0) * 0.35;
      spikes *= exp(-dSun * 3.0);
      col += vec3(1.0, 0.86, 0.62) * spikes * 0.22 * vis;

      // ---------- 5. faint warm halo ring (nearly monochrome) ----------
      float ring = exp(-pow((dSun - 0.335) / 0.011, 2.0));
      vec3 ringCol = mix(vec3(1.0, 0.86, 0.66), vec3(0.82, 0.90, 1.0), smoothstep(0.30, 0.37, dSun));
      col += ringCol * ring * 0.045 * vis * smoothstep(0.02, 0.12, dSun);

      // ---------- 6. lens ghosts along the optical axis ----------
      vec2 axis = -sunC; // centre − sun
      vec3 ghosts = vec3(0.0);
      { vec2 g = axis * 0.36; ghosts += vec3(0.95, 0.70, 0.42) * ghost(ca, g, 0.030, 0.10, 0.22) * 0.26; }
      { vec2 g = axis * 0.64; ghosts += vec3(0.50, 0.85, 0.78) * ghost(ca, g, 0.058, 0.08, 0.25) * 0.19; }
      { vec2 g = axis * 0.98; ghosts += vec3(0.95, 0.55, 0.62) * ghost(ca, g, 0.090, 0.06, 0.30) * 0.15; }
      { vec2 g = axis * 1.34; ghosts += vec3(0.98, 0.78, 0.40) * ghost(ca, g, 0.130, 0.12, 0.34) * 0.12; }
      { vec2 g = axis * 1.74; ghosts += vec3(0.45, 0.68, 1.05) * ghost(ca, g, 0.180, 0.07, 0.30) * 0.09; }
      { vec2 g = axis * -0.26; ghosts += vec3(0.70, 0.88, 1.10) * ghost(ca, g, 0.022, 0.14, 0.20) * 0.20; }
      // faint specular "bokeh" dots riding along the axis
      { vec2 g = axis * 1.08 + vec2(0.060, 0.028); ghosts += vec3(1.0, 0.82, 0.55) * ghost(ca, g, 0.010, 0.0, 0.45) * 0.55; }
      { vec2 g = axis * 0.74 + vec2(-0.048, 0.020); ghosts += vec3(0.70, 0.90, 1.05) * ghost(ca, g, 0.007, 0.0, 0.45) * 0.45; }
      col += ghosts * (0.35 + 0.75 * clamp(sunLuma, 0.0, 1.0)) * vis;

      gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    }
  `,
};

/* Display-space cinematic grade — runs AFTER tone mapping + sRGB.
 * Everything here is a 0..1 display value, so the numbers mean what they
 * look like: contrast, saturation, split-tone, vignette, grain. */
const CinematicGradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uContrast: { value: 0.17 },
    uSaturation: { value: 1.15 },
    uWarmHi: { value: new THREE.Vector3(1.10, 1.02, 0.86) }, // golden highlights
    uCoolLo: { value: new THREE.Vector3(0.84, 0.95, 1.10) }, // teal shadows
    uSplit: { value: 0.34 },
    uVignette: { value: 0.4 },
    uVignetteFeather: { value: 0.5 },
    uLift: { value: 0.006 },
    uGrain: { value: 0.012 },
    uTime: { value: 0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uContrast;
    uniform float uSaturation;
    uniform vec3 uWarmHi;
    uniform vec3 uCoolLo;
    uniform float uSplit;
    uniform float uVignette;
    uniform float uVignetteFeather;
    uniform float uLift;
    uniform float uGrain;
    uniform float uTime;
    varying vec2 vUv;

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
    }

    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      vec3 col = c.rgb;

      // ---- contrast: filmic S-curve around mid grey ----
      vec3 x = clamp(col, 0.0, 1.0);
      vec3 s = x * x * (3.0 - 2.0 * x);
      col = mix(col, s, uContrast);

      // ---- saturation ----
      float lum = dot(col, vec3(0.299, 0.587, 0.114));
      col = mix(vec3(lum), col, uSaturation);

      // ---- teal / orange split tone ----
      float t = smoothstep(0.05, 0.85, lum);
      vec3 tint = mix(uCoolLo, uWarmHi, t);
      col *= mix(vec3(1.0), tint, uSplit);

      // ---- vignette ----
      float d = distance(vUv, vec2(0.5, 0.52));
      float v = smoothstep(0.34, 0.86, d * (1.0 + uVignetteFeather));
      col *= 1.0 - uVignette * v;
      col += uLift * (1.0 - v);

      // ---- fine film grain (kills banding in the sky gradient) ----
      float g = hash(vUv * 1024.0 + uTime) - 0.5;
      col += g * uGrain;

      gl_FragColor = vec4(clamp(col, 0.0, 1.0), c.a);
    }
  `,
};

export class VillagePostProcess {
  constructor(renderer, scene, camera, controller, ground) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.controller = controller;
    this.ground = ground;
    this.name = 'VillagePostProcess';
    this.enabled = true;
    this.blurAmount = 0;
    this.maxBlur = 0.82;
    this._time = 0;
    this._materialsSynced = false;
    this._syncFrames = 0;
    this.sunUv = new THREE.Vector2(0.25, 0.75);
    this.sunVis = 0;

    // Clamp DPR — 1.5 ceiling for mobile 60 FPS (kept in sync on resize).
    renderer.setPixelRatio(VillagePostProcess.pixelRatio());

    // Adaptive MSAA: 4× on real GPUs (crisp edges before post), off on
    // software rasterisers (SwiftShader / llvmpipe) where MSAA multiplies an
    // already heavy fill cost and headless test runs need every frame.
    this.samples = VillagePostProcess._isSoftwareRenderer(renderer) ? 0 : 4;
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const target = new THREE.WebGLRenderTarget(size.x, size.y, {
      type: THREE.HalfFloatType,
      samples: this.samples,
    });
    this.composer = new EffectComposer(renderer, target);
    this.composer.setSize(size.x, size.y);
    this.composer.setPixelRatio(1);

    // 1) Scene render (linear HDR).
    this.composer.addPass(new RenderPass(scene, camera));

    // 2) Radial motion blur.
    this.blurPass = new ShaderPass(RadialBlurShader);
    this.blurPass.uniforms.uSize.value.set(size.x, size.y);
    this.composer.addPass(this.blurPass);

    // 3) Tone map + sRGB, exactly once. Everything after this point works
    //    on bounded 0..1 display values.
    this.outputPass = new OutputPass();
    this.composer.addPass(this.outputPass);

    // 4) Filmic glow on the tone-mapped image.
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.22, 0.5, 0.87);
    this.composer.addPass(this.bloomPass);

    // 5) Anamorphic sunset lens (distortion, chroma, streak, ghosts).
    this.flarePass = new ShaderPass(AnamorphicShader);
    this.flarePass.name = 'VillageAnamorphicLens';
    this.flarePass.uniforms.uAspect.value = size.x / Math.max(1, size.y);
    this.composer.addPass(this.flarePass);

    // 6) Display-space cinematic grade (last pass → renders to screen).
    this.gradePass = new ShaderPass(CinematicGradeShader);
    this.gradePass.name = 'VillageCinematicGrade';
    this.composer.addPass(this.gradePass);

    // Scene materials must stay linear: the OutputPass owns ACES + sRGB.
    this.syncSceneMaterials();
  }

  /** DPR ceiling: 1.5 on touch and desktop (post stack is fill-rate heavy). */
  static pixelRatio() {
    return Math.min(window.devicePixelRatio || 1, 1.5);
  }

  /** True when WebGL is backed by a CPU rasteriser (SwiftShader / llvmpipe). */
  static _isSoftwareRenderer(renderer) {
    try {
      const gl = renderer.getContext();
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const name = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) || '');
      return /swiftshader|llvmpipe|software/i.test(name);
    } catch {
      return false;
    }
  }

  /** Disable tone mapping on all scene materials (OutputPass owns it).
   *  MUST be re-run after the world finishes loading: the environment builds
   *  its foliage / palm / banyan materials long after this class is
   *  constructed, and a material left with toneMapped = true is tone-mapped
   *  twice (in-shader ACES + OutputPass ACES) and renders almost black. */
  syncSceneMaterials() {
    let changed = 0;
    this.scene.traverse((o) => {
      if (!o.material) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (m && 'toneMapped' in m && m.toneMapped !== false) {
          m.toneMapped = false;
          m.needsUpdate = true;
          changed++;
        }
      }
    });
    this._materialsSynced = true;
    return changed;
  }

  /** Keep pass sizes in sync after a viewport change. */
  resize() {
    this.renderer.setPixelRatio(VillagePostProcess.pixelRatio());
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.composer.setSize(size.x, size.y);
    this.blurPass.uniforms.uSize.value.set(size.x, size.y);
    this.flarePass.uniforms.uAspect.value = size.x / Math.max(1, size.y);
  }

  /** Project the world sun into screen space and gate the lens flare. */
  _updateSun(camera) {
    const sunDir = this.ground?.sunDir;
    if (!sunDir) return;
    camera.updateMatrixWorld();
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    camera.getWorldDirection(_camDir);
    const front = _camDir.dot(sunDir);
    _sunVec.copy(camera.position).addScaledVector(sunDir, 1500);
    _sunNdc.copy(_sunVec).project(camera);

    let vis = front > 0.02 ? smooth(0.02, 0.12, front) : 0;
    // Flare fades out as the sun leaves the frame (still able to streak in
    // from just off-screen), and when looking far above / below it.
    vis *= smooth(-1.6, -1.02, _sunNdc.x) * (1 - smooth(1.02, 1.6, _sunNdc.x));
    vis *= smooth(-1.3, -0.85, _sunNdc.y) * (1 - smooth(0.95, 1.25, _sunNdc.y));

    this.sunUv.set(_sunNdc.x * 0.5 + 0.5, _sunNdc.y * 0.5 + 0.5);
    this.sunVis = vis;
    const u = this.flarePass.uniforms;
    u.uSunPos.value.copy(this.sunUv);
    u.uVis.value = vis;
  }

  /** Drive the speed-linked motion blur + the sunset lens. */
  update(dt) {
    const d = Math.max(dt, 1e-3);
    this._time += d;

    // Cheap safety net: only walks the scene until the world is fully loaded
    // and every material has been switched to linear.
    if (!this._materialsSynced || this._syncFrames < 12) {
      if (this.syncSceneMaterials() === 0) this._syncFrames = (this._syncFrames || 0) + 1;
      else this._syncFrames = 0;
    }

    const kmh = this.controller?.speedKmh ?? 0;
    const v = Math.abs(kmh);
    const target = v < 8 ? 0 : THREE.MathUtils.clamp((v - 8) / 88, 0, 1);
    const k = 1 - Math.exp(-8.5 * d);
    this.blurAmount += (target - this.blurAmount) * k;
    this.blurPass.uniforms.uAmount.value = this.blurAmount * this.maxBlur;

    // Bloom breathes slightly with speed (sun flare intensifies).
    this.bloomPass.strength = 0.22 + this.blurAmount * 0.07;
    this.bloomPass.radius = 0.5;
    this.bloomPass.threshold = 0.87;

    this.gradePass.uniforms.uTime.value = this._time % 100;
    this.flarePass.uniforms.uTime.value = this._time % 100;

    this._updateSun(this.camera);
  }

  render() {
    if (this.enabled) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.composer.dispose?.();
    this.blurPass?.dispose?.();
    this.bloomPass?.dispose?.();
    this.outputPass?.dispose?.();
    this.flarePass?.dispose?.();
    this.gradePass?.dispose?.();
  }

  getDebugInfo() {
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    return {
      enabled: this.enabled,
      blur: +this.blurAmount.toFixed(3),
      blurUniform: +this.blurPass.uniforms.uAmount.value.toFixed(3),
      maxBlur: this.maxBlur,
      bloom: {
        strength: +this.bloomPass.strength.toFixed(3),
        radius: this.bloomPass.radius,
        threshold: this.bloomPass.threshold,
      },
      anamorphic: {
        sunUv: [+this.sunUv.x.toFixed(3), +this.sunUv.y.toFixed(3)],
        visible: +this.sunVis.toFixed(3),
        intensity: this.flarePass.uniforms.uIntensity.value,
        distortion: this.flarePass.uniforms.uDistort.value,
        chroma: this.flarePass.uniforms.uChroma.value,
      },
      grade: {
        contrast: this.gradePass.uniforms.uContrast.value,
        saturation: this.gradePass.uniforms.uSaturation.value,
        split: this.gradePass.uniforms.uSplit.value,
        vignette: this.gradePass.uniforms.uVignette.value,
        grain: this.gradePass.uniforms.uGrain.value,
      },
      passes: this.composer.passes.map((p) => p.constructor.name),
      composerSize: { w: size.x, h: size.y },
      samples: this.samples,
      materialsSynced: !!this._materialsSynced,
      pixelRatio: this.renderer.getPixelRatio(),
      dprCap: 1.5,
      rendererToneMapping: this.renderer.toneMapping,
    };
  }
}
