// GPU-instanced feather particles with CPU physics in pooled typed arrays.
// Public API uses view pixels (y down); internally scene units (y up, origin at centre).
import * as THREE from "three";

const VERT = /* glsl */ `
attribute vec3 aPos;
attribute vec4 aMisc;   // rotation, size, alpha, tumble phase
attribute vec4 aColor;  // rgb, age01
varying vec2 vUv;
varying vec4 vColor;
varying float vAlpha;
void main() {
  vUv = uv;
  vColor = aColor;
  vAlpha = aMisc.z;
  float flutter = 0.25 + 0.75 * abs(cos(aMisc.w));
  vec2 p = position.xy * vec2(0.3 * flutter, 1.0) * aMisc.y;
  float c = cos(aMisc.x);
  float s = sin(aMisc.x);
  p = vec2(c * p.x - s * p.y, s * p.x + c * p.y);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(aPos + vec3(p, 0.0), 1.0);
}`;

const FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
varying vec4 vColor;
varying float vAlpha;
void main() {
  float x = vUv.x * 2.0 - 1.0;
  float y = vUv.y;
  float halfWidth = pow(max(sin(3.14159 * pow(y, 0.75)), 0.0), 0.8);
  float ax = abs(x);
  if (ax > halfWidth) discard;
  float barbs = 0.5 + 0.5 * sin((y * 46.0) - ax * 14.0);
  float spine = smoothstep(0.12, 0.0, ax);
  vec3 dark = vec3(0.015, 0.016, 0.026) + vec3(0.05, 0.06, 0.1) * barbs * 0.6 + vec3(0.12, 0.02, 0.02) * spine;
  vec3 col = mix(vColor.rgb, dark, smoothstep(0.0, 0.3, vColor.a));
  float edge = smoothstep(halfWidth, halfWidth * 0.7, ax);
  gl_FragColor = vec4(col, vAlpha * edge);
}`;

export class FeatherSystem {
  constructor(scene, maxFeathers, viewW, viewH) {
    this.cap = maxFeathers;
    this.max = maxFeathers;
    this.count = 0;
    this.W = viewW;
    this.H = viewH;

    const n = maxFeathers;
    this.pos = new Float32Array(n * 3);
    this.misc = new Float32Array(n * 4);
    this.color = new Float32Array(n * 4);
    this.vel = new Float32Array(n * 3);
    this.life = new Float32Array(n);
    this.maxLife = new Float32Array(n);
    this.rotVel = new Float32Array(n);
    this.tumVel = new Float32Array(n);
    this.baseSize = new Float32Array(n);
    this.seek = new Uint8Array(n);
    this.tgt = new Float32Array(n * 2);

    const geo = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(1, 1);
    quad.translate(0, 0.5, 0); // base at origin, tip up (y 0..1 in uv)
    geo.setIndex(quad.index);
    geo.setAttribute("position", quad.getAttribute("position"));
    geo.setAttribute("uv", quad.getAttribute("uv"));
    this.attrPos = new THREE.InstancedBufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.attrMisc = new THREE.InstancedBufferAttribute(this.misc, 4).setUsage(THREE.DynamicDrawUsage);
    this.attrColor = new THREE.InstancedBufferAttribute(this.color, 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute("aPos", this.attrPos);
    geo.setAttribute("aMisc", this.attrMisc);
    geo.setAttribute("aColor", this.attrColor);
    geo.instanceCount = 0;
    this.geo = geo;

    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    scene.add(this.mesh);
  }

  setView(w, h) {
    this.W = w;
    this.H = h;
  }

  setMax(n) {
    this.max = Math.min(this.cap, n);
    if (this.count > this.max) this.count = this.max;
  }

  clear() {
    this.count = 0;
    this.geo.instanceCount = 0;
  }

  /**
   * @param {number} x view px
   * @param {number} y view px
   * @param {number} vx px/s
   * @param {number} vy px/s (y down)
   * @param {{r?:number,g?:number,b?:number,size?:number,life?:number,seek?:boolean,tx?:number,ty?:number}} o
   */
  spawn(x, y, vx, vy, o = {}) {
    if (this.count >= this.max) return false;
    const i = this.count++;
    const p = i * 3;
    this.pos[p] = x - this.W / 2;
    this.pos[p + 1] = -(y - this.H / 2);
    this.pos[p + 2] = (Math.random() - 0.5) * 120;
    this.vel[p] = vx;
    this.vel[p + 1] = -vy;
    this.vel[p + 2] = (Math.random() - 0.5) * 60;
    const life = o.life ?? 2;
    this.life[i] = life;
    this.maxLife[i] = life;
    this.baseSize[i] = o.size ?? 28;
    this.rotVel[i] = (Math.random() - 0.5) * 6;
    this.tumVel[i] = 4 + Math.random() * 8;
    const m = i * 4;
    this.misc[m] = Math.random() * 6.283;
    this.misc[m + 1] = this.baseSize[i];
    this.misc[m + 2] = 1;
    this.misc[m + 3] = Math.random() * 6.283;
    this.color[m] = (o.r ?? 20) / 255;
    this.color[m + 1] = (o.g ?? 20) / 255;
    this.color[m + 2] = (o.b ?? 25) / 255;
    this.color[m + 3] = 0;
    this.seek[i] = o.seek ? 1 : 0;
    if (o.seek) {
      this.tgt[i * 2] = (o.tx ?? x) - this.W / 2;
      this.tgt[i * 2 + 1] = -((o.ty ?? y) - this.H / 2);
    }
    return true;
  }

  _swap(dst, src) {
    // Move particle `src` into slot `dst` (swap-remove).
    this.pos.copyWithin(dst * 3, src * 3, src * 3 + 3);
    this.vel.copyWithin(dst * 3, src * 3, src * 3 + 3);
    this.misc.copyWithin(dst * 4, src * 4, src * 4 + 4);
    this.color.copyWithin(dst * 4, src * 4, src * 4 + 4);
    this.tgt.copyWithin(dst * 2, src * 2, src * 2 + 2);
    this.life[dst] = this.life[src];
    this.maxLife[dst] = this.maxLife[src];
    this.rotVel[dst] = this.rotVel[src];
    this.tumVel[dst] = this.tumVel[src];
    this.baseSize[dst] = this.baseSize[src];
    this.seek[dst] = this.seek[src];
  }

  /** @param {number} dt seconds  @param {number} wind px/s^2 horizontal drift */
  update(dt, wind = 0, time = 0) {
    for (let i = 0; i < this.count; ) {
      this.life[i] -= dt;
      const p = i * 3;
      const m = i * 4;
      let dead = this.life[i] <= 0;

      if (this.seek[i]) {
        const dx = this.tgt[i * 2] - this.pos[p];
        const dy = this.tgt[i * 2 + 1] - this.pos[p + 1];
        const d = Math.hypot(dx, dy) || 1;
        const speed = Math.min(1300, 220 + d * 3.2);
        this.vel[p] += ((dx / d) * speed - this.vel[p]) * Math.min(1, dt * 4);
        this.vel[p + 1] += ((dy / d) * speed - this.vel[p + 1]) * Math.min(1, dt * 4);
        this.vel[p + 2] *= 0.9;
        if (d < 14) dead = true;
      } else {
        const drag = Math.max(0, 1 - dt * 0.9);
        this.vel[p] = this.vel[p] * drag + (wind + Math.sin(time * 1.7 + i) * 90) * dt;
        this.vel[p + 1] = this.vel[p + 1] * drag + (Math.cos(time * 1.3 + i * 0.7) * 60 + 25) * dt;
        this.vel[p + 2] *= drag;
      }

      if (dead) {
        const last = --this.count;
        if (i !== last) this._swap(i, last);
        continue;
      }

      this.pos[p] += this.vel[p] * dt;
      this.pos[p + 1] += this.vel[p + 1] * dt;
      this.pos[p + 2] += this.vel[p + 2] * dt;
      this.misc[m] += this.rotVel[i] * dt;
      this.misc[m + 3] += this.tumVel[i] * dt;
      const age = 1 - this.life[i] / this.maxLife[i];
      this.color[m + 3] = this.seek[i] ? Math.min(1, 1 - age * 0.5) : age;
      this.misc[m + 2] = Math.min(1, this.life[i] * 1.6) * (this.seek[i] ? 1 : 0.95);
      i++;
    }
    this.geo.instanceCount = this.count;
    this.attrPos.needsUpdate = true;
    this.attrMisc.needsUpdate = true;
    this.attrColor.needsUpdate = true;
  }

  dispose() {
    this.geo.dispose();
    this.material.dispose();
    this.mesh.removeFromParent();
  }
}
