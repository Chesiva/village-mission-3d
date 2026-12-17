import * as THREE from 'three';

/* ------------------------------------------------------------------ *
 *  foliageTextures.js
 *  Runtime procedural alpha-cutout leaf cards for the instanced crops
 *  and roadside greenery (no image downloads needed, crisp on mobile).
 *   - paddyTuft : young green rice blades
 *   - wildGrass : taller sun-bleached verge grass with seed heads
 *   - bush      : dense leafy village shrub
 * ------------------------------------------------------------------ */

function canvasOf(size) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  return c;
}

function makeTexture(canvas, maxAniso = 8) {
  // Bleed foliage colour into fully transparent pixels so mip-mapping never
  // pulls black fringes onto the alpha-tested card edges.
  try {
    const ctx = canvas.getContext('2d');
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = img.data;
    let sr = 0, sg = 0, sb = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] > 32) { sr += d[i]; sg += d[i + 1]; sb += d[i + 2]; n++; }
    }
    if (n > 0) {
      const mr = Math.round(sr / n), mg = Math.round(sg / n), mb = Math.round(sb / n);
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 8) { d[i] = mr; d[i + 1] = mg; d[i + 2] = mb; }
      }
      ctx.putImageData(img, 0, 0);
    }
  } catch (e) {
    // ignore – bleed is only a quality refinement
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

function drawBlade(ctx, bx, by, tipX, tipY, ctrlX, ctrlY, baseW, colors) {
  // Tapered curved blade built from a quadratic centreline.
  const steps = 9;
  const left = [];
  const right = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const x = u * u * bx + 2 * u * t * ctrlX + t * t * tipX;
    const y = u * u * by + 2 * u * t * ctrlY + t * t * tipY;
    const dx = 2 * u * (ctrlX - bx) + 2 * t * (tipX - ctrlX);
    const dy = 2 * u * (ctrlY - by) + 2 * t * (tipY - ctrlY);
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    const w = baseW * (1 - t) * (0.72 + 0.5 * Math.sin(Math.PI * Math.min(1, t * 1.3 + 0.15))) + 0.25;
    left.push([x + nx * w, y + ny * w]);
    right.push([x - nx * w, y - ny * w]);
  }
  const grad = ctx.createLinearGradient(tipX, tipY, bx, by);
  grad.addColorStop(0, colors.tip);
  grad.addColorStop(0.55, colors.mid);
  grad.addColorStop(1, colors.base);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(left[0][0], left[0][1]);
  for (let i = 1; i <= steps; i++) ctx.lineTo(left[i][0], left[i][1]);
  for (let i = steps; i >= 0; i--) ctx.lineTo(right[i][0], right[i][1]);
  ctx.closePath();
  ctx.fill();
  // centre vein
  ctx.strokeStyle = colors.vein;
  ctx.lineWidth = Math.max(0.8, baseW * 0.18);
  ctx.beginPath();
  ctx.moveTo(bx, by);
  ctx.quadraticCurveTo(ctrlX, ctrlY, tipX, tipY);
  ctx.stroke();
}

function makePaddyTuftTexture(maxAniso) {
  const S = 256;
  const c = canvasOf(S);
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, S, S);
  const rnd = (() => { let a = 9173; return () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; }; })();
  // back darker blades first
  for (let pass = 0; pass < 2; pass++) {
    const n = pass === 0 ? 7 : 9;
    for (let i = 0; i < n; i++) {
      const spread = (i / (n - 1) - 0.5) * 2;
      const bx = S * 0.5 + spread * 16 + (rnd() - 0.5) * 10;
      const tipX = S * 0.5 + spread * (84 + rnd() * 22) + (rnd() - 0.5) * 30;
      const tipY = 10 + rnd() * 46 + Math.abs(spread) * 26;
      const ctrlX = S * 0.5 + spread * (48 + rnd() * 18);
      const ctrlY = 95 + rnd() * 34;
      const hue = 92 + rnd() * 22;
      const light = pass === 0 ? 22 + rnd() * 8 : 30 + rnd() * 13;
      drawBlade(ctx, bx, S - 4, tipX, tipY, ctrlX, ctrlY, 10 + rnd() * 7, {
        base: `hsl(${hue - 6}, 46%, ${light - 8}%)`,
        mid: `hsl(${hue}, 54%, ${light}%)`,
        tip: `hsl(${hue + 8}, 58%, ${light + 12}%)`,
        vein: `hsla(${hue + 14}, 48%, ${light + 20}%, 0.55)`,
      });
    }
  }
  // a few low drooping outer blades
  for (let i = 0; i < 4; i++) {
    const side = i < 2 ? -1 : 1;
    const bx = S * 0.5 + side * 12;
    drawBlade(ctx, bx, S - 4, S * 0.5 + side * (108 + rnd() * 12), 92 + rnd() * 26,
      S * 0.5 + side * (60 + rnd() * 14), 150 + rnd() * 20, 9, {
        base: 'hsl(80, 40%, 22%)', mid: 'hsl(86, 45%, 31%)', tip: 'hsl(92, 50%, 42%)',
        vein: 'hsla(90, 45%, 55%, 0.5)',
      });
  }
  return makeTexture(c, maxAniso);
}

function makeWildGrassTexture(maxAniso) {
  const S = 256;
  const c = canvasOf(S);
  const ctx = c.getContext('2d');
  let a = 4241;
  const rnd = () => { a = (a * 1103515245 + 12345) >>> 0; return (a >>> 8) / 16777216; };
  ctx.clearRect(0, 0, S, S);
  for (let pass = 0; pass < 2; pass++) {
    const n = pass === 0 ? 8 : 10;
    for (let i = 0; i < n; i++) {
      const spread = (i / (n - 1) - 0.5) * 2;
      const bx = S * 0.5 + spread * 18 + (rnd() - 0.5) * 14;
      const tipX = S * 0.5 + spread * (78 + rnd() * 32) + (rnd() - 0.5) * 28;
      const tipY = 8 + rnd() * 44;
      const ctrlX = S * 0.5 + spread * (44 + rnd() * 20);
      const ctrlY = 96 + rnd() * 40;
      const hue = 66 + rnd() * 26;
      const light = pass === 0 ? 25 + rnd() * 8 : 35 + rnd() * 14;
      drawBlade(ctx, bx, S - 4, tipX, tipY, ctrlX, ctrlY, 6 + rnd() * 5, {
        base: `hsl(${hue - 8}, 38%, ${light - 9}%)`,
        mid: `hsl(${hue}, 46%, ${light}%)`,
        tip: `hsl(${hue + 10}, 54%, ${light + 14}%)`,
        vein: `hsla(${hue + 12}, 45%, ${light + 22}%, 0.5)`,
      });
      // seed heads on some tall stalks
      if (pass === 1 && i % 3 === 0) {
        ctx.fillStyle = `hsl(${48 + rnd() * 16}, 52%, ${56 + rnd() * 12}%)`;
        for (let k = 0; k < 5; k++) {
          const t = 0.86 - k * 0.028;
          const u = 1 - t;
          const sx = u * u * bx + 2 * u * t * ctrlX + t * t * tipX + (rnd() - 0.5) * 10;
          const sy = u * u * (S - 4) + 2 * u * t * ctrlY + t * t * tipY;
          ctx.beginPath();
          ctx.ellipse(sx + (k % 2 ? 4 : -4), sy, 4.2, 2.4, k % 2 ? 0.6 : -0.6, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }
  return makeTexture(c, maxAniso);
}

function leafShape(ctx, x, y, len, wid, angle, fill) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(len * 0.28, -wid, len * 0.72, -wid * 0.9, len, 0);
  ctx.bezierCurveTo(len * 0.72, wid * 0.9, len * 0.28, wid, 0, 0);
  ctx.fill();
  // midrib
  ctx.strokeStyle = 'rgba(225, 240, 170, 0.24)';
  ctx.lineWidth = Math.max(0.8, wid * 0.12);
  ctx.beginPath();
  ctx.moveTo(len * 0.06, 0);
  ctx.lineTo(len * 0.92, 0);
  ctx.stroke();
  ctx.restore();
}

function makeBushTexture(maxAniso) {
  const S = 256;
  const c = canvasOf(S);
  const ctx = c.getContext('2d');
  let a = 7331;
  const rnd = () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; };
  ctx.clearRect(0, 0, S, S);
  // dark inner mass for volume
  const mass = ctx.createRadialGradient(S * 0.5, S * 0.56, 10, S * 0.5, S * 0.56, 116);
  mass.addColorStop(0, 'rgba(22, 52, 20, 0.92)');
  mass.addColorStop(0.72, 'rgba(30, 66, 25, 0.68)');
  mass.addColorStop(1, 'rgba(32, 68, 26, 0)');
  ctx.fillStyle = mass;
  ctx.beginPath();
  ctx.arc(S * 0.5, S * 0.56, 112, 0, Math.PI * 2);
  ctx.fill();
  // woody stems
  ctx.strokeStyle = '#4a3723';
  ctx.lineCap = 'round';
  for (let i = 0; i < 5; i++) {
    const tx = S * (0.28 + i * 0.11) + (rnd() - 0.5) * 14;
    ctx.lineWidth = 4.5 - i * 0.4;
    ctx.beginPath();
    ctx.moveTo(S * 0.5, S - 2);
    ctx.quadraticCurveTo(S * 0.5 + (tx - S * 0.5) * 0.4, S * 0.62, tx, 74 + rnd() * 38);
    ctx.stroke();
  }
  // leaves: dark layer then light layer
  for (let layer = 0; layer < 3; layer++) {
    const n = layer === 0 ? 54 : layer === 1 ? 42 : 18;
    for (let i = 0; i < n; i++) {
      const ang = rnd() * Math.PI * 2;
      const rad = Math.pow(rnd(), 0.62) * 98;
      const x = S * 0.5 + Math.cos(ang) * rad * 1.05;
      const y = S * 0.52 + Math.sin(ang) * rad * 0.98;
      if (y > S - 10) continue;
      const hue = 92 + rnd() * 34;
      const sat = 34 + rnd() * 24;
      const light = layer === 0 ? 17 + rnd() * 8 : layer === 1 ? 26 + rnd() * 10 : 38 + rnd() * 10;
      const len = 20 + rnd() * 24;
      const wid = 7 + rnd() * 8;
      leafShape(ctx, x, y, len, wid, ang + (rnd() - 0.5) * 1.3,
        `hsl(${hue}, ${sat}%, ${light}%)`);
    }
  }
  return makeTexture(c, maxAniso);
}

function makeFernTexture(maxAniso) {
  const S = 256;
  const c = canvasOf(S);
  const ctx = c.getContext('2d');
  let a = 6119;
  const rnd = () => { a = (a * 1103515245 + 12345) >>> 0; return (a >>> 8) / 16777216; };
  ctx.clearRect(0, 0, S, S);
  // A cluster of 9 arching fronds, each with pinnate leaflets.
  const fronds = 9;
  for (let f = 0; f < fronds; f++) {
    const baseAng = -Math.PI / 2 + (f / (fronds - 1) - 0.5) * 1.9; // fan across the top
    const bx = S * 0.5 + (rnd() - 0.5) * 14;
    const by = S - 4;
    const len = 118 + rnd() * 34;
    const tipX = bx + Math.cos(baseAng) * len + (rnd() - 0.5) * 30;
    const tipY = by + Math.sin(baseAng) * len;
    const archX = bx + Math.cos(baseAng) * len * 0.55 + (rnd() - 0.5) * 46;
    const archY = by + Math.sin(baseAng) * len * 0.78;
    // rachis
    const hue = 96 + rnd() * 26;
    const light = 30 + rnd() * 12;
    ctx.strokeStyle = `hsl(${hue - 8}, 38%, ${light}%)`;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.quadraticCurveTo(archX, archY, tipX, tipY);
    ctx.stroke();
    // leaflets along the rachis
    const n = 11;
    for (let i = 1; i <= n; i++) {
      const t = i / (n + 1);
      const u = 1 - t;
      const rx = u * u * bx + 2 * u * t * archX + t * t * tipX;
      const ry = u * u * by + 2 * u * t * archY + t * t * tipY;
      const rx2 = u * u * bx + 2 * u * (t + 0.035) * archX + (t + 0.035) ** 2 * tipX;
      const ry2 = u * u * by + 2 * u * (t + 0.035) * archY + (t + 0.035) ** 2 * tipY;
      const tx = -(ry2 - ry);
      const ty = rx2 - rx;
      const tl = Math.hypot(tx, ty) || 1;
      const nx = tx / tl, ny = ty / tl;
      const leafLen = 15 * (1 - t * 0.72) + rnd() * 5;
      const l1 = `hsl(${hue}, ${44 + rnd() * 16}%, ${light + 12 + rnd() * 10}%)`;
      const l2 = `hsl(${hue + 8}, ${40 + rnd() * 14}%, ${light + 4 + rnd() * 8}%)`;
      ctx.fillStyle = rnd() > 0.5 ? l1 : l2;
      for (const sgn of [1, -1]) {
        ctx.beginPath();
        ctx.moveTo(rx, ry);
        ctx.quadraticCurveTo(
          rx + nx * leafLen * 0.6 * sgn + ny * 2,
          ry + ny * leafLen * 0.6 * sgn - nx * 2,
          rx + nx * leafLen * sgn,
          ry + ny * leafLen * sgn,
        );
        ctx.quadraticCurveTo(
          rx + nx * leafLen * 0.5 * sgn,
          ry + ny * leafLen * 0.5 * sgn,
          rx, ry);
        ctx.fill();
      }
    }
  }
  return makeTexture(c, maxAniso);
}

export function createFoliageTextures(renderer) {
  const maxAniso = Math.min(8, renderer?.capabilities?.getMaxAnisotropy?.() ?? 8);
  return {
    paddyTuft: makePaddyTuftTexture(maxAniso),
    wildGrass: makeWildGrassTexture(maxAniso),
    bush: makeBushTexture(maxAniso),
    fern: makeFernTexture(maxAniso),
  };
}

/**
 * Three crossed vertical alpha cards rising from y=0 (pivot at the base).
 * Upward normals give soft, game-style foliage lighting from every angle.
 */
export function makeCrossCardGeometry(width, height, planes = 3) {
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  for (let p = 0; p < planes; p++) {
    const a = (p / planes) * Math.PI;
    const dx = Math.cos(a) * width * 0.5;
    const dz = Math.sin(a) * width * 0.5;
    const base = p * 4;
    // slight alternating lean so the cluster is not perfectly radial
    const lean = (p % 2 === 0 ? 1 : -1) * 0.04 * width;
    positions.push(
      -dx, 0, -dz,
      dx, 0, dz,
      dx + lean, height, dz,
      -dx + lean, height, -dz,
    );
    for (let k = 0; k < 4; k++) normals.push(0, 1, 0);
    uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}
