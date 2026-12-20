// Instanced 3D crow swarm. Crows are procedural meshes (body, head, beak, tail,
// two feathered wings) animated in the vertex shader, steered on the CPU.
// Scene units = canvas pixels, origin at canvas centre, y up, camera on +z.
import * as THREE from "three";

export const Mode = Object.freeze({ ORBIT: 0, FLY: 1, GATHER: 2 });
export const FOV = 35;

const TAU = Math.PI * 2;
const rand = (a, b) => a + Math.random() * (b - a);

// ---------------------------------------------------------------- geometry

function nonIndexed(geo) {
  return geo.index ? geo.toNonIndexed() : geo;
}

function gridGeometry(US, VS, fn) {
  const pos = [];
  const uv = [];
  const wing = [];
  for (let i = 0; i <= US; i++) {
    for (let j = 0; j <= VS; j++) {
      const u = i / US;
      const v = j / VS;
      const [x, y, z] = fn(u, v);
      pos.push(x, y, z);
      uv.push(u, v);
      wing.push(u);
    }
  }
  const idx = [];
  for (let i = 0; i < US; i++) {
    for (let j = 0; j < VS; j++) {
      const a = i * (VS + 1) + j;
      const b = a + 1;
      const c = a + (VS + 1);
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  g.userData.wing = wing;
  return g;
}

function wingGeometry(side) {
  return gridGeometry(10, 3, (u, v) => {
    const xle = 0.14 - 0.06 * u - 0.2 * u * u;
    const chord = 0.4 * Math.pow(1 - u, 0.55) + 0.14 * u;
    return [xle - v * chord, 0.035 * (1 - u) - 0.02 * v, side * u * 0.92];
  });
}

function tailGeometry() {
  return gridGeometry(1, 3, (u, v) => {
    const half = 0.055 + 0.07 * v;
    return [-0.22 - v * 0.34, 0.0, (u * 2 - 1) * half];
  });
}

/** Merge parts into one non-indexed geometry with aPart / aWing attributes. */
function buildCrowGeometry() {
  const parts = [];
  const body = new THREE.SphereGeometry(1, 10, 6);
  body.scale(0.3, 0.13, 0.14);
  parts.push([body, 0]);
  const head = new THREE.SphereGeometry(0.085, 6, 4);
  head.translate(0.29, 0.05, 0);
  parts.push([head, 0]);
  const beak = new THREE.ConeGeometry(0.032, 0.16, 5, 1);
  beak.rotateZ(-Math.PI / 2);
  beak.translate(0.42, 0.035, 0);
  parts.push([beak, 0]);
  parts.push([tailGeometry(), 2]);
  parts.push([wingGeometry(1), 1]);
  parts.push([wingGeometry(-1), 1]);

  const pos = [];
  const nor = [];
  const uv = [];
  const part = [];
  const wingU = [];
  for (const [g0, id] of parts) {
    const wingAttr = g0.userData.wing;
    const idxArr = g0.index ? g0.index.array : null;
    const g = nonIndexed(g0);
    const p = g.getAttribute("position");
    const n = g.getAttribute("normal");
    const t = g.getAttribute("uv");
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      nor.push(n.getX(i), n.getY(i), n.getZ(i));
      uv.push(t.getX(i), t.getY(i));
      part.push(id);
      wingU.push(wingAttr ? wingAttr[idxArr[i]] : 0);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute("aPart", new THREE.Float32BufferAttribute(part, 1));
  geo.setAttribute("aWing", new THREE.Float32BufferAttribute(wingU, 1));
  return geo;
}

// ----------------------------------------------------------------- shaders

const VERT = /* glsl */ `
attribute float aPart;
attribute float aWing;
attribute vec2 aAnim;      // phase, flap rate (rad/s)
uniform float uTime;
varying vec3 vN;
varying vec3 vV;
varying vec2 vUv;
varying float vPart;
varying float vWing;
varying float vDepth;
void main() {
  vec3 p = position;
  if (aPart > 0.5 && aPart < 1.5) {
    float glide = 0.55 + 0.45 * sin(uTime * 0.7 + aAnim.x * 3.0);
    float a = sin(uTime * aAnim.y + aAnim.x - aWing * 1.1) * 0.9 * glide * (0.25 + 0.75 * aWing);
    float r = abs(p.z);
    p.y += sin(a) * r;
    p.z = sign(p.z) * r * cos(a);
  } else if (aPart < 0.5) {
    p.y += 0.02 * sin(uTime * aAnim.y + aAnim.x);
  }
  vec4 mv = modelViewMatrix * instanceMatrix * vec4(p, 1.0);
  vN = normalize(mat3(modelViewMatrix) * mat3(instanceMatrix) * normal);
  vV = -mv.xyz;
  vUv = uv;
  vPart = aPart;
  vWing = aWing;
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}`;

const FRAG = /* glsl */ `
precision highp float;
uniform float uRed;
uniform float uNear;
uniform float uFar;
varying vec3 vN;
varying vec3 vV;
varying vec2 vUv;
varying float vPart;
varying float vWing;
varying float vDepth;
void main() {
  bool isWing = vPart > 0.5 && vPart < 1.5;
  if (isWing) {
    float fingers = smoothstep(0.42, 1.0, vWing);
    float edge = 1.0 - 0.38 * fingers * (0.5 + 0.5 * sin(vWing * 46.0)) - 0.12 * smoothstep(0.75, 1.0, vWing);
    if (vUv.y > edge) discard;
  }
  // Cel-shaded: flat black with one hard cool highlight band and a thin red
  // rim line, like a backlit anime crow.
  vec3 N = normalize(vN);
  if (!gl_FrontFacing) N = -N;
  vec3 V = normalize(vV);
  vec3 L = normalize(vec3(0.3, 0.7, 0.6));
  float key = dot(N, L);
  float rim = 1.0 - max(dot(N, V), 0.0);
  vec3 col = vec3(0.016, 0.006, 0.012);
  col += step(0.55, key) * vec3(0.09, 0.07, 0.16);
  col += step(0.9, rim) * vec3(0.55, 0.03, 0.03) * (0.35 + 0.65 * uRed);
  gl_FragColor = vec4(col, 1.0);
}`;

// ------------------------------------------------------------------ system

class Crow {
  constructor() {
    this.x = this.y = this.z = 0;
    this.vx = this.vy = this.vz = 0;
    this.mode = Mode.ORBIT;
    this.s = 0; // scale-in factor
    this.size = 1;
    this.phase = 0;
    this.rate = 20;
    this.roll = 0;
    this.dirx = 1;
    this.diry = 0;
    this.dirz = 0;
    this.ang = 0;
    this.angSpeed = 1;
    this.rx = 300;
    this.ry = 200;
    this.tilt = 0;
    this.zAmp = 0;
    this.zPhase = 0;
    this.tx = this.ty = this.tz = 0;
    this.retarget = 0;
    this.speed = 500;
    this.swirl = 0;
    this.ox = this.oy = 0;
    this.dying = false;
  }
}

export class CrowSystem {
  constructor(scene, maxCrows, viewW, viewH) {
    this.cap = maxCrows;
    this.max = maxCrows;
    this.crows = [];
    this.pool = [];
    this.shed = []; // [x,y] view px, drained by the caller to emit feathers
    this.time = 0;
    this.setView(viewW, viewH);

    this.geometry = buildCrowGeometry();
    this.animArr = new Float32Array(maxCrows * 2);
    this.animAttr = new THREE.InstancedBufferAttribute(this.animArr, 2).setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute("aAnim", this.animAttr);

    this.uniforms = {
      uTime: { value: 0 },
      uRed: { value: 0 },
      uNear: { value: this.D * 0.8 },
      uFar: { value: this.D * 1.9 },
    };
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: this.uniforms,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, maxCrows);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    scene.add(this.mesh);
  }

  setView(w, h) {
    this.W = w;
    this.H = h;
    this.unit = h * 0.04; // crow body length in px at z = 0
    this.D = h / 2 / Math.tan((FOV * Math.PI) / 360); // camera distance
    if (this.uniforms) {
      this.uniforms.uNear.value = this.D * 0.8;
      this.uniforms.uFar.value = this.D * 1.9;
    }
  }

  get count() {
    return this.crows.length;
  }

  setMax(n) {
    this.max = Math.min(this.cap, n);
    while (this.crows.length > this.max) this.pool.push(this.crows.pop());
  }

  clear() {
    while (this.crows.length) this.pool.push(this.crows.pop());
    this.mesh.count = 0;
  }

  _alloc() {
    return this.pool.pop() || new Crow();
  }

  /** Spawn a crow at view px (x, y). `body` = {cx, cy, w, h} for orbit sizing. */
  spawn(x, y, body, opts = {}) {
    if (this.crows.length >= this.max) return null;
    const c = this._alloc();
    const sx = x - this.W / 2;
    const sy = -(y - this.H / 2);
    c.x = sx;
    c.y = sy;
    c.z = opts.z ?? rand(-this.D * 0.35, this.D * 0.25);
    const ang0 = Math.atan2(sy - (-(body.cy - this.H / 2)), sx - (body.cx - this.W / 2));
    const out = opts.out ?? 0;
    c.vx = Math.cos(ang0) * out + rand(-40, 40);
    c.vy = Math.sin(ang0) * out + rand(-40, 40);
    c.vz = rand(-30, 30);
    c.mode = Mode.ORBIT;
    c.s = 0;
    c.size = rand(0.75, 1.3);
    c.phase = rand(0, TAU);
    c.rate = rand(15, 22);
    c.roll = 0;
    c.dirx = Math.cos(ang0);
    c.diry = Math.sin(ang0);
    c.dirz = 0;
    c.ang = ang0;
    c.angSpeed = rand(0.55, 1.4) * (Math.random() < 0.5 ? -1 : 1);
    const R = Math.max(body.w, body.h) * 0.5;
    c.rx = Math.max(this.unit * 5, R * rand(1.0, 1.7));
    c.ry = Math.max(this.unit * 4, R * rand(0.65, 1.15));
    c.tilt = rand(-0.5, 0.5);
    c.zAmp = this.D * rand(0.05, 0.22);
    c.zPhase = rand(0, TAU);
    c.speed = rand(0.7, 1.4) * this.H * 0.8;
    c.swirl = rand(0.2, 0.8) * (Math.random() < 0.5 ? -1 : 1);
    c.ox = rand(-1, 1);
    c.oy = rand(-1, 1);
    c.dying = false;
    c.retarget = 0;
    this.crows.push(c);
    return c;
  }

  /** Everyone leaves the orbit and flies across the whole screen. */
  burst(body) {
    const cx = body.cx - this.W / 2;
    const cy = -(body.cy - this.H / 2);
    for (const c of this.crows) {
      let dx = c.x - cx;
      let dy = c.y - cy;
      const d = Math.hypot(dx, dy) || 1;
      dx /= d;
      dy /= d;
      const sp = this.H * rand(0.9, 1.7);
      c.vx = dx * sp + rand(-120, 120);
      c.vy = dy * sp + rand(-120, 120);
      c.vz = rand(-200, 200);
      c.mode = Mode.FLY;
      c.retarget = rand(1.1, 2.2);
      this._pickTarget(c);
    }
  }

  gatherAll() {
    for (const c of this.crows) {
      c.mode = Mode.GATHER;
      c.dying = false;
      c.ox = rand(-1, 1);
      c.oy = rand(-1, 1);
    }
  }

  _pickTarget(c) {
    const mx = this.W * 0.65;
    const my = this.H * 0.65;
    for (let k = 0; k < 6; k++) {
      c.tx = rand(-mx, mx);
      c.ty = rand(-my, my);
      if (Math.hypot(c.tx - c.x, c.ty - c.y) > this.H * 0.4) break;
    }
    c.tz = rand(-this.D * 0.5, this.D * 0.3);
    c.speed = rand(0.45, 1.0) * this.H * 1.0;
    c.retarget = rand(1.5, 3.5);
  }

  /** @param {{cx:number,cy:number,w:number,h:number}} body view px  @param {number} dissolve 0..1 */
  update(dt, body, dissolve, awaken) {
    this.time += dt;
    this.uniforms.uTime.value = this.time;
    this.uniforms.uRed.value = awaken;

    const cx = body.cx - this.W / 2;
    const cy = -(body.cy - this.H / 2);
    const halfW = this.W * 0.75;
    const halfH = this.H * 0.75;
    const m = this.mesh.instanceMatrix.array;
    let write = 0;

    for (let i = 0; i < this.crows.length; ) {
      const c = this.crows[i];
      let ax = 0;
      let ay = 0;
      let az = 0;

      if (c.mode === Mode.ORBIT) {
        c.ang += c.angSpeed * dt;
        const shrink = 1 - 0.35 * dissolve;
        const ex = Math.cos(c.ang) * c.rx * shrink;
        const ey = Math.sin(c.ang) * c.ry * shrink;
        const ct = Math.cos(c.tilt);
        const st = Math.sin(c.tilt);
        const tx = cx + ex * ct - ey * st;
        const ty = cy + ex * st + ey * ct;
        const tz = Math.sin(c.ang * 0.9 + c.zPhase) * c.zAmp;
        ax = (tx - c.x) * 9 - c.vx * 4.2;
        ay = (ty - c.y) * 9 - c.vy * 4.2;
        az = (tz - c.z) * 9 - c.vz * 4.2;
      } else if (c.mode === Mode.FLY) {
        c.retarget -= dt;
        const dx = c.tx - c.x;
        const dy = c.ty - c.y;
        const d = Math.hypot(dx, dy) || 1;
        if (c.retarget <= 0 || d < this.H * 0.12) this._pickTarget(c);
        const sw = Math.sin(this.time * 0.9 + c.phase) * c.swirl;
        const nx = dx / d;
        const ny = dy / d;
        const dirx = nx - ny * sw;
        const diry = ny + nx * sw;
        ax = (dirx * c.speed - c.vx) * 1.8;
        ay = (diry * c.speed - c.vy) * 1.8;
        az = (c.tz - c.z) * 0.8 - c.vz * 1.5;
      } else {
        const tx = cx + c.ox * body.w * 0.35;
        const ty = cy + c.oy * body.h * 0.4;
        const dx = tx - c.x;
        const dy = ty - c.y;
        const d = Math.hypot(dx, dy) || 1;
        const sp = Math.min(this.H * 1.6, 220 + d * 2.6);
        ax = ((dx / d) * sp - c.vx) * 3.2;
        ay = ((dy / d) * sp - c.vy) * 3.2;
        az = (0 - c.z) * 2.5 - c.vz * 2;
        if (d < this.unit * 1.2) c.dying = true;
      }

      c.vx += ax * dt;
      c.vy += ay * dt;
      c.vz += az * dt;
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.z += c.vz * dt;
      c.z = Math.max(-this.D * 0.7, Math.min(this.D * 0.4, c.z));

      c.s += ((c.dying ? 0 : 1) - c.s) * Math.min(1, dt * (c.dying ? 9 : 4.5));
      if (c.dying && c.s < 0.06) {
        this.pool.push(c);
        const last = this.crows.pop();
        if (i < this.crows.length) this.crows[i] = last;
        continue;
      }

      // Feather shedding while cruising.
      if (c.mode === Mode.FLY && this.shed.length < 24 && Math.random() < dt * 0.6) {
        this.shed.push(c.x + this.W / 2, -c.y + this.H / 2);
      }

      // Orientation: forward along velocity, wings facing the camera-ish.
      const speed = Math.hypot(c.vx, c.vy, c.vz);
      if (speed > 8) {
        c.dirx += (c.vx / speed - c.dirx) * Math.min(1, dt * 10);
        c.diry += (c.vy / speed - c.diry) * Math.min(1, dt * 10);
        c.dirz += (c.vz / speed - c.dirz) * Math.min(1, dt * 10);
      }
      let fl = Math.hypot(c.dirx, c.diry, c.dirz) || 1;
      const fx = c.dirx / fl;
      const fy = c.diry / fl;
      const fz = c.dirz / fl;
      // up hint: mostly towards the camera so the wings read from the front view
      let ux = -c.x * 0.0004;
      let uy = 0.2 - c.y * 0.0004;
      let uz = 0.8;
      // z axis (wing axis) = f x u
      let zx = fy * uz - fz * uy;
      let zy = fz * ux - fx * uz;
      let zz = fx * uy - fy * ux;
      let zl = Math.hypot(zx, zy, zz);
      if (zl < 1e-4) {
        zx = 0;
        zy = 0;
        zz = 1;
        zl = 1;
      }
      zx /= zl;
      zy /= zl;
      zz /= zl;
      // y axis = z x f
      let yx = zy * fz - zz * fy;
      let yy = zz * fx - zx * fz;
      let yz = zx * fy - zy * fx;
      // bank into turns
      const lat = (ax * zx + ay * zy + az * zz) * 0.0016;
      c.roll += (Math.max(-0.7, Math.min(0.7, lat)) - c.roll) * Math.min(1, dt * 5);
      const cr = Math.cos(c.roll);
      const sr = Math.sin(c.roll);
      const y2x = yx * cr + zx * sr;
      const y2y = yy * cr + zy * sr;
      const y2z = yz * cr + zz * sr;
      const z2x = zx * cr - yx * sr;
      const z2y = zy * cr - yy * sr;
      const z2z = zz * cr - yz * sr;

      const sc = this.unit * c.size * c.s;
      const o = write * 16;
      m[o] = fx * sc;
      m[o + 1] = fy * sc;
      m[o + 2] = fz * sc;
      m[o + 3] = 0;
      m[o + 4] = y2x * sc;
      m[o + 5] = y2y * sc;
      m[o + 6] = y2z * sc;
      m[o + 7] = 0;
      m[o + 8] = z2x * sc;
      m[o + 9] = z2y * sc;
      m[o + 10] = z2z * sc;
      m[o + 11] = 0;
      m[o + 12] = c.x;
      m[o + 13] = c.y;
      m[o + 14] = c.z;
      m[o + 15] = 1;
      this.animArr[write * 2] = c.phase;
      this.animArr[write * 2 + 1] = c.rate + speed * 0.012;
      write++;
      i++;
    }

    this.mesh.count = write;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.animAttr.needsUpdate = true;
  }

  /** Flat list of shed-feather positions [x0,y0,x1,y1...] in view px; clears the queue. */
  drainShed() {
    const s = this.shed;
    this.shed = [];
    return s;
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
    this.mesh.dispose();
    this.mesh.removeFromParent();
  }
}
