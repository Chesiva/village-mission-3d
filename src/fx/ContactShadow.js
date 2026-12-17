import * as THREE from 'three';

/* ------------------------------------------------------------------ *
 *  ContactShadow.js — soft blurred dark disc that hugs the car body,
 *  so the Hilux reads as heavy on the tar even between the wheels.
 *  (A real contact shadow via depth sampling is expensive on mobile;
 *  this billboarded disc keeps the look for ~zero cost.)
 * ------------------------------------------------------------------ */

export class ContactShadow {
  constructor(scene, controller) {
    this.scene = scene;
    this.controller = controller;
    this.name = 'ContactShadow';
    this.visible = true;

    // Radial gradient texture: dense core, soft fall-off.
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
    g.addColorStop(0, 'rgba(8, 10, 14, 0.95)');
    g.addColorStop(0.42, 'rgba(8, 10, 14, 0.72)');
    g.addColorStop(0.78, 'rgba(8, 10, 14, 0.28)');
    g.addColorStop(1, 'rgba(8, 10, 14, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;

    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(3.9, 4.6),
      new THREE.MeshBasicMaterial({
        map: tex, transparent: true, opacity: 0.42,
        depthWrite: false, depthTest: true,
        polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
      }),
    );
    this.mesh.name = 'HiluxContactShadow';
    this.mesh.rotation.x = -Math.PI / 2;
    this.mesh.renderOrder = 2;
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  update(ground) {
    const p = this.controller.position;
    const gy = ground.getGroundHeightAt(p.x, p.z);
    // Sit just above the road surface (avoid z-fight with the asphalt).
    this.mesh.position.set(p.x, gy + 0.028, p.z);
    this.mesh.rotation.y = -this.controller.yaw;
    // Slightly squash when the body pitches (nose dive under braking).
    const squash = 1 + Math.max(0, this.controller.pitch) * 0.5;
    this.mesh.scale.set(1 / squash, 1, 1);
    this.mesh.visible = this.visible;
  }

  getDebugInfo() {
    return { visible: this.visible, pos: this.mesh.position.toArray(), opacity: this.mesh.material.opacity };
  }
}
