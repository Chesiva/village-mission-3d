import * as THREE from 'three';

/* ------------------------------------------------------------------ *
 *  villageTextures.js
 *  Procedural PBR texture sets (Color + Normal + Roughness) for the
 *  village terrain: asphalt, red-soil shoulder, lush grass and paddy.
 *  Every tile is generated at runtime so no external texture downloads
 *  are needed and the whole set works offline on GitHub Pages.
 * ------------------------------------------------------------------ */

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const clamp01 = (v) => Math.min(1, Math.max(0, v));

function hash2(ix, iy, seed = 0) {
  let h = Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263) + Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function wrapNoise(x, y, period, seed) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const wx0 = ((ix % period) + period) % period;
  const wy0 = ((iy % period) + period) % period;
  const wx1 = (wx0 + 1) % period;
  const wy1 = (wy0 + 1) % period;
  const a = hash2(wx0, wy0, seed);
  const b = hash2(wx1, wy0, seed);
  const c = hash2(wx0, wy1, seed);
  const d = hash2(wx1, wy1, seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function tileFbm(u, v, basePeriod, octaves, seed) {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let period = basePeriod;
  for (let o = 0; o < octaves; o++) {
    sum += amp * wrapNoise(u * period, v * period, period, seed + o * 37);
    norm += amp;
    amp *= 0.5;
    period *= 2;
  }
  return sum / norm;
}

const smooth = (e0, e1, x) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

function pebbleAt(u, v, cells, seed) {
  const gx = Math.floor(u * cells) % cells;
  const gy = Math.floor(v * cells) % cells;
  const fx = u * cells - Math.floor(u * cells);
  const fy = v * cells - Math.floor(v * cells);
  const cx = 0.28 + hash2(gx, gy, seed) * 0.44;
  const cy = 0.28 + hash2(gx, gy, seed + 9) * 0.44;
  const rad = 0.14 + hash2(gx, gy, seed + 21) * 0.12;
  const d = Math.hypot(fx - cx, fy - cy);
  if (d >= rad) return { bump: 0, light: 0 };
  const t = d / rad;
  return { bump: 1 - t * t, light: 1 - t };
}

function makeCanvasTexture(canvas, { srgb = false, anisotropy = 8 } = {}) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function normalCanvasFromHeights(heights, size, strength) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const at = (x, y) => heights[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      let nx = -dx;
      let ny = dy;
      let nz = 1;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
      const i = (y * size + x) * 4;
      data[i] = Math.round((nx * 0.5 + 0.5) * 255);
      data[i + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[i + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/**
 * Build a Color + Normal + Roughness texture set.
 * `sample(u, v, x, y)` returns { h: 0..1, c: [r,g,b] 0..255, r: 0..1 }.
 */
function buildPBRSet(spec) {
  const { size, sample, normalStrength = 3.2, anisotropy = 8, afterColor } = spec;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = colorCanvas.height = size;
  const colorCtx = colorCanvas.getContext('2d');
  const colorImg = colorCtx.createImageData(size, size);

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = roughCanvas.height = size;
  const roughCtx = roughCanvas.getContext('2d');
  const roughImg = roughCtx.createImageData(size, size);

  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const s = sample(u, v, x, y);
      const idx = y * size + x;
      heights[idx] = clamp01(s.h);
      const i = idx * 4;
      colorImg.data[i] = Math.max(0, Math.min(255, Math.round(s.c[0])));
      colorImg.data[i + 1] = Math.max(0, Math.min(255, Math.round(s.c[1])));
      colorImg.data[i + 2] = Math.max(0, Math.min(255, Math.round(s.c[2])));
      colorImg.data[i + 3] = 255;
      const rv = Math.round(clamp01(s.r) * 255);
      roughImg.data[i] = rv;
      roughImg.data[i + 1] = rv;
      roughImg.data[i + 2] = rv;
      roughImg.data[i + 3] = 255;
    }
  }
  colorCtx.putImageData(colorImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);
  if (afterColor) afterColor(colorCtx, size);
  if (spec.afterRoughness) spec.afterRoughness(roughCtx, size);

  const normalCanvas = normalCanvasFromHeights(heights, size, normalStrength);
  return {
    map: makeCanvasTexture(colorCanvas, { srgb: true, anisotropy }),
    normalMap: makeCanvasTexture(normalCanvas, { srgb: false, anisotropy }),
    roughnessMap: makeCanvasTexture(roughCanvas, { srgb: false, anisotropy }),
  };
}

/* ------------------------------ asphalt ------------------------------ */

function makeAsphalt(anisotropy) {
  const size = 512;
  const seed = 101;
  return buildPBRSet({
    size,
    anisotropy,
    normalStrength: 2.0,
    sample: (u, v, x, y) => {
      const macro = tileFbm(u, v, 4, 4, seed);
      const mid = tileFbm(u, v, 12, 3, seed + 11);
      const patch = tileFbm(u, v, 3, 3, seed + 71);
      const micro = hash2(x, y, seed + 31);
      const stone = micro > 0.885 ? (micro - 0.885) / 0.115 : 0;
      const h = clamp01(0.38 * macro + 0.32 * mid + 0.18 * micro + stone * 0.24);
      const wornPatch = smooth(0.35, 0.85, patch);
      let base = 38 + macro * 15 + (mid - 0.5) * 9 + (micro - 0.5) * 9 + wornPatch * 6;
      if (stone > 0) base += stone * 34;
      const r = base * 0.99 + wornPatch * 8;
      const g = base * 1.0 + wornPatch * 5;
      const b = base * 1.035 + wornPatch * 1;
      const rough = clamp01(0.80 + mid * 0.12 - stone * 0.10 + wornPatch * 0.04);
      return { h, c: [r, g, b], r: rough };
    },
    afterColor: (ctx, s) => {
      const rnd = mulberry32(909);
      // Fine tar-sealed hairline cracks (short, mostly straight).
      for (let i = 0; i < 110; i++) {
        const x = rnd() * s;
        const y = rnd() * s;
        const len = 5 + rnd() * 16;
        const ang = rnd() * Math.PI * 2;
        ctx.strokeStyle = rnd() > 0.4 ? 'rgba(16,18,19,0.26)' : 'rgba(120,118,112,0.14)';
        ctx.lineWidth = 0.5 + rnd() * 0.9;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
        const mx = x + Math.cos(ang) * len * 0.5 + (rnd() - 0.5) * 3;
        const my = y + Math.sin(ang) * len * 0.5 + (rnd() - 0.5) * 3;
        ctx.lineTo(mx, my);
        ctx.lineTo(x + Math.cos(ang + 0.4) * len, y + Math.sin(ang + 0.4) * len);
        ctx.stroke();
      }
      // Very soft weathering clouds (no hard blobs).
      for (let i = 0; i < 60; i++) {
        const x = rnd() * s;
        const y = rnd() * s;
        const rad = 22 + rnd() * 48;
        const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
        g.addColorStop(0, rnd() > 0.5 ? 'rgba(205,205,200,0.035)' : 'rgba(0,0,0,0.045)');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
      }
      // Fine aggregate flecks.
      for (let i = 0; i < 1600; i++) {
        const x = rnd() * s;
        const y = rnd() * s;
        ctx.fillStyle = rnd() > 0.5 ? 'rgba(200,198,190,0.16)' : 'rgba(8,9,10,0.24)';
        const sz = 0.5 + rnd() * 1.1;
        ctx.fillRect(x, y, sz, sz);
      }
    },
    // Step 4: tire-wear tracks + specular sheen (polished darker strip).
    afterRoughness: (ctx, s) => {
      const rnd = mulberry32(777);
      // Two tire tracks (slightly wider, slightly smoother = darker under sun).
      for (const cx of [0.34, 0.66]) {
        const x0 = cx * s;
        const grad = ctx.createLinearGradient(x0 - 34, 0, x0 + 34, 0);
        grad.addColorStop(0, 'rgba(255,255,255,0)');
        grad.addColorStop(0.25, 'rgba(232,232,232,0.42)');
        grad.addColorStop(0.5, 'rgba(244,244,244,0.55)');
        grad.addColorStop(0.75, 'rgba(232,232,232,0.42)');
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.globalCompositeOperation = 'lighten';
        ctx.fillStyle = grad;
        ctx.fillRect(x0 - 34, 0, 68, s);
        ctx.globalCompositeOperation = 'source-over';
      }
      // Worn patch clusters.
      for (let i = 0; i < 24; i++) {
        const x = rnd() * s;
        const y = rnd() * s;
        const rad = 18 + rnd() * 32;
        const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
        g.addColorStop(0, 'rgba(250,250,250,0.28)');
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.globalCompositeOperation = 'lighten';
        ctx.fillStyle = g;
        ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
        ctx.globalCompositeOperation = 'source-over';
      }
    },
  });
}

/* --------------------------- red dirt shoulder --------------------------- */

function makeRedDirt(anisotropy) {
  const size = 256;
  const seed = 303;
  return buildPBRSet({
    size,
    anisotropy,
    normalStrength: 4.2,
    sample: (u, v, x, y) => {
      const macro = tileFbm(u, v, 4, 4, seed);
      const mid = tileFbm(u, v, 10, 3, seed + 17);
      const micro = hash2(x, y, seed + 29);
      const peb = pebbleAt(u, v, 20, seed + 43);
      const patch = tileFbm(u, v, 3, 2, seed + 61);
      const h = clamp01(0.30 * macro + 0.24 * mid + 0.12 * micro + peb.bump * 0.48);
      let r = 144 + macro * 28 + (mid - 0.5) * 22 + (micro - 0.5) * 14;
      let g = 94 + macro * 19 + (mid - 0.5) * 16 + (micro - 0.5) * 11;
      let b = 62 + macro * 13 + (mid - 0.5) * 11 + (micro - 0.5) * 8;
      // dry straw / grass flecks in the mud
      const straw = smooth(0.62, 0.78, patch) * 0.35;
      r += straw * 38; g += straw * 34; b += straw * 8;
      // embedded pale gravel stones
      if (peb.light > 0) {
        const t = peb.light;
        r += t * 56; g += t * 48; b += t * 38;
      }
      const rough = clamp01(0.90 + mid * 0.07 - peb.bump * 0.16);
      return { h, c: [r, g, b], r: rough };
    },
    afterColor: (ctx, s) => {
      const rnd = mulberry32(313);
      for (let i = 0; i < 240; i++) {
        const x = rnd() * s;
        const y = rnd() * s;
        ctx.strokeStyle = rnd() > 0.5 ? 'rgba(196,166,104,0.32)' : 'rgba(78,52,32,0.32)';
        ctx.lineWidth = 0.8 + rnd() * 1.2;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + (rnd() - 0.5) * 10, y - 2 - rnd() * 7);
        ctx.stroke();
      }
    },
  });
}

/* ---------------------------- grass / meadow ---------------------------- */

function makeGrass(anisotropy) {
  const size = 256;
  const seed = 505;
  return buildPBRSet({
    size,
    anisotropy,
    normalStrength: 2.6,
    sample: (u, v, x, y) => {
      const macro = tileFbm(u, v, 2, 4, seed);
      const mid = tileFbm(u, v, 7, 3, seed + 13);
      const fine = tileFbm(u, v, 34, 2, seed + 27);
      const soilPatch = tileFbm(u, v, 2, 2, seed + 59);
      const soil = 1 - smooth(0.16, 0.32, soilPatch);
      const micro = hash2(x, y, seed + 81);
      const h = clamp01(0.30 * macro + 0.24 * mid + 0.28 * fine + (micro > 0.86 ? 0.18 : 0) - soil * 0.1);
      const lush = smooth(0.25, 0.75, macro);
      let r = 56 + lush * 22 + (mid - 0.5) * 14 + (fine - 0.5) * 18;
      let g = 112 + lush * 30 + (mid - 0.5) * 18 + (fine - 0.5) * 24;
      let b = 38 + lush * 12 + (mid - 0.5) * 8 + (fine - 0.5) * 10;
      const dry = smooth(0.66, 0.86, tileFbm(u, v, 4, 2, seed + 95));
      r += dry * 26; g += dry * 24; b += dry * 8;
      if (micro > 0.86) { r += 18; g += 22; b += 8; }
      // occasional reddish soil showing through thin grass
      r = r * (1 - soil * 0.5) + 112 * soil * 0.5;
      g = g * (1 - soil * 0.5) + 92 * soil * 0.5;
      b = b * (1 - soil * 0.5) + 58 * soil * 0.5;
      const rough = clamp01(0.88 + mid * 0.08 - soil * 0.05);
      return { h, c: [r, g, b], r: rough };
    },
    afterColor: (ctx, s) => {
      const rnd = mulberry32(515);
      for (let i = 0; i < 900; i++) {
        const x = rnd() * s;
        const y = rnd() * s;
        const len = 3 + rnd() * 6;
        ctx.strokeStyle = rnd() > 0.4 ? 'rgba(128,168,64,0.32)' : 'rgba(38,72,24,0.32)';
        ctx.lineWidth = 0.7 + rnd() * 0.8;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + (rnd() - 0.5) * 3, y - len);
        ctx.stroke();
      }
      for (let i = 0; i < 45; i++) {
        const x = rnd() * s;
        const y = rnd() * s;
        ctx.fillStyle = rnd() > 0.5 ? 'rgba(236,224,170,0.5)' : 'rgba(244,208,134,0.45)';
        ctx.beginPath();
        ctx.arc(x, y, 0.8 + rnd() * 1.1, 0, Math.PI * 2);
        ctx.fill();
      }
    },
  });
}

/* ------------------------------- rice paddy ------------------------------ */

function makePaddy(anisotropy) {
  const size = 256;
  const seed = 707;
  return buildPBRSet({
    size,
    anisotropy,
    normalStrength: 3.4,
    sample: (u, v, x, y) => {
      // 10 planted rows per 4 m tile; water furrows between the ridges.
      const rowPhase = v * 10;
      const ridge = 0.5 + 0.5 * Math.cos(rowPhase * Math.PI * 2);
      const macro = tileFbm(u, v, 4, 3, seed);
      const clump = tileFbm(u, v, 28, 2, seed + 19);
      const micro = hash2(x, y, seed + 33);
      const seedHead = hash2(Math.floor(x / 2), Math.floor(y / 2), seed + 47);
      const h = clamp01(ridge * 0.58 + macro * 0.16 + clump * 0.22 + (micro > 0.9 ? 0.12 : 0));
      // furrow: dark wet mud / shallow water; ridge: fresh paddy seedlings
      const wet = [42, 78, 38];
      const mud = [54, 92, 44];
      const leafDark = [48, 108, 38];
      const leafLight = [118, 174, 54];
      const leaf = smooth(0.2, 0.85, clump);
      let lr = leafDark[0] + (leafLight[0] - leafDark[0]) * leaf;
      let lg = leafDark[1] + (leafLight[1] - leafDark[1]) * leaf;
      let lb = leafDark[2] + (leafLight[2] - leafDark[2]) * leaf;
      if (seedHead > 0.9) { lr += 28; lg += 18; lb += 14; }
      lr += (macro - 0.5) * 24; lg += (macro - 0.5) * 26; lb += (macro - 0.5) * 12;
      const rMix = ridge;
      const baseR = wet[0] * 0.55 + mud[0] * 0.45;
      const baseG = wet[1] * 0.55 + mud[1] * 0.45;
      const baseB = wet[2] * 0.55 + mud[2] * 0.45;
      const r = baseR * (1 - rMix) + lr * rMix;
      const g = baseG * (1 - rMix) + lg * rMix;
      const b = baseB * (1 - rMix) + lb * rMix;
      const rough = clamp01(0.93 + ridge * 0.05 + clump * 0.02);
      return { h, c: [r, g, b], r: rough };
    },
    afterColor: (ctx, s) => {
      const rnd = mulberry32(717);
      for (let i = 0; i < 420; i++) {
        const x = rnd() * s;
        const y = rnd() * s;
        ctx.strokeStyle = rnd() > 0.45 ? 'rgba(156,200,74,0.38)' : 'rgba(42,92,32,0.34)';
        ctx.lineWidth = 0.7 + rnd() * 0.8;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + (rnd() - 0.5) * 2.5, y - 4 - rnd() * 4);
        ctx.stroke();
      }
    },
  });
}

/* ----------------------- paint, hazard & utility maps -------------------- */

function makePaintTexture(color) {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 64, 256);
  const rnd = mulberry32(color.length * 37 + 5);
  // worn grime streaks along the road direction
  for (let i = 0; i < 80; i++) {
    ctx.strokeStyle = rnd() > 0.5 ? 'rgba(70,68,62,0.34)' : 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 0.6 + rnd() * 2.0;
    const x = rnd() * 64;
    const y = rnd() * 256;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rnd() - 0.5) * 4, y + 10 + rnd() * 40);
    ctx.stroke();
  }
  // flaked paint (transparent chips)
  ctx.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 150; i++) {
    const x = rnd() * 64;
    const y = rnd() * 256;
    const r = 1.2 + rnd() * 4.5;
    ctx.fillStyle = `rgba(0,0,0,${0.45 + rnd() * 0.5})`;
    ctx.beginPath();
    ctx.ellipse(x, y, r * (0.6 + rnd()), r, rnd() * 3.14, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalCompositeOperation = 'source-over';
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function makeHazardTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#e8b724';
  ctx.fillRect(0, 0, 256, 64);
  ctx.fillStyle = '#191b1d';
  for (let x = -64; x < 320; x += 64) {
    ctx.beginPath();
    ctx.moveTo(x, 64);
    ctx.lineTo(x + 32, 64);
    ctx.lineTo(x + 64, 0);
    ctx.lineTo(x + 32, 0);
    ctx.closePath();
    ctx.fill();
  }
  // chipped, dusty paint at the edges
  const rnd = mulberry32(2211);
  for (let i = 0; i < 140; i++) {
    ctx.fillStyle = rnd() > 0.5 ? 'rgba(120,96,62,0.28)' : 'rgba(235,225,190,0.16)';
    const r = 0.8 + rnd() * 3.2;
    ctx.beginPath();
    ctx.ellipse(rnd() * 256, rnd() * 64, r, r * 0.6, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.repeat.set(7, 1);
  return tex;
}

export function createVillageTextures(renderer) {
  const anisotropy = Math.min(8, renderer?.capabilities?.getMaxAnisotropy?.() ?? 8);
  return {
    asphalt: makeAsphalt(anisotropy),
    dirt: makeRedDirt(anisotropy),
    grass: makeGrass(anisotropy),
    paddy: makePaddy(anisotropy),
    paintWhite: makePaintTexture('#d8d5c8'),
    paintYellow: makePaintTexture('#d9b536'),
    hazard: makeHazardTexture(),
  };
}
