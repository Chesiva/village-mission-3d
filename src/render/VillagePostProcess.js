import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

/* ------------------------------------------------------------------ *
 *  VillagePostProcess.js — Step 4 cinematic post stack.
 *   - Dynamic radial motion blur (speed-driven, car stays sharp).
 *   - Subtle UnrealBloomPass (sun, paint, chrome glints).
 *   - Vignette (soft cinematic darkening at the corners).
 *   - devicePixelRatio clamped to 1.5 to keep mobile at 60 FPS.
 *  Exposed on window.__hilux.postProcess when ?debug.
 * ------------------------------------------------------------------ */

// Radial motion blur shader: sample N times along the ray from centre to
// pixel, weighted by speed. 0 km/h → no blur; 95 km/h → strong streaks.
const RadialBlurShader = {
  uniforms: {
    tDiffuse: { value: null },
    uAmount: { value: 0 },       // 0..1
    uSize: { value: new THREE.Vector2(1, 1) },
    uCenter: { value: new THREE.Vector2(0.5, 0.52) }, // slightly above middle (horizon)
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
      // Blur strength peaks at screen edges, vanishes at the centre.
      float w = smoothstep(0.08, 0.72, r);
      float amt = uAmount * w;
      if (amt < 0.004) {
        gl_FragColor = texture2D(tDiffuse, vUv);
        return;
      }
      // Accumulate N samples, offset proportional to amt * distance to edge.
      vec4 col = vec4(0.0);
      float total = 0.0;
      for (int i = 0; i < SAMPLES; i++) {
        float fi = float(i) / float(SAMPLES - 1);
        float t = fi * fi;                  // weight toward the edge (fastest)
        vec2 uv = vUv - dir * amt * t * 0.095;
        col += texture2D(tDiffuse, uv) * (1.0 - t);
        total += (1.0 - t);
      }
      gl_FragColor = col / total;
    }
  `,
};

// Soft vignette + very slight blue-warm grade.
const VignetteShader = {
  uniforms: {
    tDiffuse: { value: null },
    uStrength: { value: 0.2 },
    uFeather: { value: 0.55 },
    uWarm: { value: new THREE.Vector3(1.02, 1.0, 0.94) },
    uLift: { value: 0.008 },
    uExposure: { value: 0.62 },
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
    uniform float uStrength;
    uniform float uFeather;
    uniform vec3 uWarm;
    uniform float uLift;
    uniform float uExposure;
    varying vec2 vUv;

    // ACES filmic (Narkowicz fit) + exposure + sRGB gamma.
    // This final pass is what converts the composer's linear output into
    // display space, exactly once.
    vec3 aces(vec3 x) {
      const float a = 2.51;
      const float b = 0.03;
      const float c = 2.43;
      const float d = 0.59;
      const float e = 0.14;
      return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
    }
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      c.rgb = aces(c.rgb * uExposure);
      c.rgb = pow(c.rgb, vec3(1.0 / 2.2));
      float d = distance(vUv, vec2(0.5, 0.52));
      float v = smoothstep(0.42, 0.72, d * (1.0 + uFeather));
      c.rgb = mix(c.rgb, c.rgb * uWarm, 0.28 * v);
      c.rgb = c.rgb * (1.0 - uStrength * 0.55 * v) + uLift * (1.0 - v);
      gl_FragColor = c;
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
    this.maxBlur = 0.82; // peak at 95 km/h

    // Clamp DPR — the user asked for a 1.5 ceiling for mobile 60 FPS.
    const coarse = window.matchMedia?.('(pointer: coarse)')?.matches;
    const dprCap = Math.min(window.devicePixelRatio || 1, coarse ? 1.5 : 1.75, 1.5);
    renderer.setPixelRatio(dprCap);

    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    // Keep the composer buffer linear; the vignette pass applies ACES + sRGB.
    const target = new THREE.WebGLRenderTarget(size.x, size.y, {
      type: THREE.HalfFloatType,
      samples: 4, // MSAA on WebGL2 for sharp edges before post
    });
    this.composer = new EffectComposer(renderer, target);
    this.composer.setSize(size.x, size.y);
    this.composer.setPixelRatio(1); // size already includes DPR

    // 1) Scene render (linear; tone mapping is applied once at the end).
    const scenePass = new RenderPass(scene, camera);
    this.composer.addPass(scenePass);

    // 2) Radial motion blur
    this.blurPass = new ShaderPass(RadialBlurShader);
    this.blurPass.uniforms.uSize.value.set(size.x, size.y);
    this.composer.addPass(this.blurPass);

    // 3) Subtle bloom (sun glint, chrome, headlamp)
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.12, 0.4, 0.78);
    this.composer.addPass(this.bloomPass);

    // 4) Vignette + warm grade
    this.vignettePass = new ShaderPass(VignetteShader);
    this.composer.addPass(this.vignettePass);

    // The vignette pass is the final stage: it applies ACES + exposure +
    // sRGB gamma to the composer's linear output, exactly once.
    this.vignettePass.uniforms.uExposure.value = renderer.toneMappingExposure;
    this.vignettePass.uniforms.uLift.value = 0.008;

    // Intermediate passes must stay in linear light — the vignette pass
    // owns the final tone-map + gamma.
    this._prevToneMapping = renderer.toneMapping;
    renderer.toneMapping = THREE.NoToneMapping;
  }

  /** Tear the post stack down and restore the renderer's tone mapping. */
  dispose() {
    if (this._prevToneMapping !== undefined) {
      this.renderer.toneMapping = this._prevToneMapping;
    }
    this.composer.dispose?.();
    this.blurPass?.dispose?.();
    this.bloomPass?.dispose?.();
    this.vignettePass?.dispose?.();
  }

  /** Call once per frame — keeps DPR and pass sizes in sync. */
  resize() {
    // NOTE: renderer.toneMapping is intentionally NoToneMapping while the
    // active. The vignette pass applies ACESFilmic + sRGB exactly once.
    // on the final buffer, so the intermediate bloom/blur passes see clean
    // linear values (no double tone-mapping wash-out).

    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.composer.setSize(size.x, size.y);
    this.blurPass.uniforms.uSize.value.set(size.x, size.y);
  }

  /** Drive the speed-linked motion blur. Call before render. */
  update(dt) {
    const kmh = this.controller?.speedKmh ?? 0;
    const v = Math.abs(kmh);
    const target = v < 8 ? 0 : THREE.MathUtils.clamp((v - 8) / 88, 0, 1);
    // Smooth toward the target so gear changes and brake releases ease in.
    const k = 1 - Math.exp(-8.5 * Math.max(dt, 1e-3));
    this.blurAmount += (target - this.blurAmount) * k;
    this.blurPass.uniforms.uAmount.value = this.blurAmount * this.maxBlur;
    // Bloom breathes very slightly at high speed (feels alive without
    // flicker) — stays within the subtle range requested.
    this.bloomPass.strength = 0.12 + this.blurAmount * 0.05;
  }

  render() {
    if (this.enabled) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }

  getDebugInfo() {
    return {
      enabled: this.enabled,
      blur: +this.blurAmount.toFixed(3),
      blurUniform: +this.blurPass.uniforms.uAmount.value.toFixed(3),
      maxBlur: this.maxBlur,
      bloom: { strength: +this.bloomPass.strength.toFixed(3), threshold: this.bloomPass.threshold },
      vignetteStrength: this.vignettePass.uniforms.uStrength.value,
      composerSize: this.composer._target1 ? {
        w: this.composer._target1.width, h: this.composer._target1.height,
      } : null,
      passes: this.composer.passes.map((p) => p.constructor.name),
      dprCap: Math.min(window.devicePixelRatio || 1, 1.5),
      rendererToneMapping: this.renderer.toneMapping, // expect NoToneMapping (0)
      exposureApplied: this.vignettePass.uniforms.uExposure.value,
    };
  }
}
