import * as THREE from "three";
import { CameraController, MaskClient } from "./camera.js";
import { Compositor } from "./compositor.js";
import { CrowSystem, FOV } from "./crowSystem.js";
import { FeatherSystem } from "./particleSystem.js";
import { Stage, Transformation } from "./transformation.js";

const $ = (id) => document.getElementById(id);
const rand = (a, b) => a + Math.random() * (b - a);

// Quality tiers. The loop downgrades automatically when FPS stays low.
const TIERS = [
  { name: "HIGH", viewW: 1280, maxCrows: 700, maxFeathers: 3200, featherRate: 900, glScale: 1.0, trail: 0.4, maskMs: 60 },
  { name: "MEDIUM", viewW: 960, maxCrows: 420, maxFeathers: 2000, featherRate: 600, glScale: 0.8, trail: 0.5, maskMs: 90 },
  { name: "LOW", viewW: 640, maxCrows: 200, maxFeathers: 900, featherRate: 320, glScale: 0.6, trail: 1.0, maskMs: 140 },
];

const el = {
  video: $("camera"),
  scene2d: $("scene2d"),
  sceneGL: $("sceneGL"),
  stage: $("stageInner"),
  viewport: document.querySelector(".viewport"),
  placeholder: $("placeholder"),
  toast: $("toast"),
  btn: {
    start: $("startBtn"),
    awaken: $("awakenBtn"),
    summon: $("summonBtn"),
    transform: $("transformBtn"),
    reform: $("reformBtn"),
    reset: $("resetBtn"),
    stop: $("stopBtn"),
    seal: $("sealBtn"),
    anime: $("animeBtn"),
    room: $("roomBtn"),
  },
  ro: {
    camera: $("roCamera"),
    body: $("roBody"),
    seg: $("roSeg"),
    fps: $("roFps"),
    gesture: $("roGesture"),
    gpu: $("roGpu"),
    quality: $("roQuality"),
    stage: $("roStage"),
    pct: $("roPct"),
    bar: $("progressBar"),
  },
};

const tr = new Transformation();
const cam = new CameraController(el.video);
const comp = new Compositor(el.scene2d, el.video);
let fx = null;
let tierIndex = 0;
let running = false;
let rafId = 0;
let lastTime = 0;
let fpsFrames = 0;
let fpsClock = 0;
let fps = 0;
let lowFpsStreak = 0;
let uiClock = 0;
let featherAcc = 0;
let lastThreshold = 0;
let segText = "WAITING";
let toastTimer = 0;

// Hand-seal trigger + manual empty-room capture state.
let sealEnabled = true;
let sealWindow = []; // last few results: true = seal seen
let sealArmed = true; // must release the seal before it can fire again
let sealOffCount = 0;
let sealCooldownUntil = 0;
let gestureText = "—";
let autoReform = false;
let swarmClock = 0;
let roomState = "auto"; // auto | counting | locked
let animeOn = false;
let animeApplied = false;

const tier = () => TIERS[tierIndex];

function toast(msg, ms = 6000) {
  el.toast.textContent = msg;
  el.toast.classList.add("show");
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => el.toast.classList.remove("show"), ms);
}

// ------------------------------------------------------------------ WebGL

function createFx(W, H) {
  try {
    const renderer = new THREE.WebGLRenderer({
      canvas: el.sceneGL,
      alpha: true,
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: "high-performance",
    });
    renderer.setClearColor(0x000000, 0);
    renderer.autoClear = false;

    const gl = renderer.getContext();
    let gpu = "UNKNOWN GPU";
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    if (dbg) gpu = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || gpu);
    const software = /swiftshader|llvmpipe|software|basic render/i.test(gpu);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(FOV, W / H, 1, 20000);
    const crows = new CrowSystem(scene, TIERS[0].maxCrows, W, H);
    camera.position.set(0, 0, crows.D);
    const feathers = new FeatherSystem(scene, TIERS[0].maxFeathers, W, H);

    // Full-screen fade quad = cheap motion-blur trails.
    const fadeScene = new THREE.Scene();
    const fadeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const fadeMat = new THREE.MeshBasicMaterial({
      color: 0x000000,
      transparent: true,
      opacity: 0.4,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.ZeroFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    fadeScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), fadeMat));

    return { renderer, scene, camera, crows, feathers, fadeScene, fadeCam, fadeMat, gpu, software };
  } catch (err) {
    console.error("WebGL init failed", err);
    return null;
  }
}

function resizeAll(W, H) {
  comp.setViewSize(W, H);
  if (fx) {
    fx.camera.aspect = W / H;
    fx.crows.setView(W, H);
    fx.camera.position.set(0, 0, fx.crows.D);
    fx.camera.updateProjectionMatrix();
    fx.feathers.setView(W, H);
    fx.renderer.setSize(Math.round(W * tier().glScale), Math.round(H * tier().glScale), false);
  } else {
    el.sceneGL.width = W;
    el.sceneGL.height = H;
  }
  el.viewport.style.aspectRatio = `${W} / ${H}`;
}

function viewSizeFor(videoW, videoH) {
  const W = Math.min(tier().viewW, videoW || 1280);
  return [W, Math.round((W * (videoH || 720)) / (videoW || 1280))];
}

function applyTier() {
  const t = tier();
  if (fx) {
    fx.crows.setMax(t.maxCrows);
    fx.feathers.setMax(t.maxFeathers);
    fx.fadeMat.opacity = t.trail;
  }
  if (cam.active) resizeAll(...viewSizeFor(el.video.videoWidth, el.video.videoHeight));
  el.ro.quality.textContent = t.name;
}

// ---------------------------------------------------------------- buttons

function updateButtons() {
  const on = cam.active;
  el.btn.start.disabled = on;
  el.btn.stop.disabled = !on;
  el.btn.reset.disabled = !on;
  el.btn.awaken.disabled = !on || !tr.can("activate");
  el.btn.summon.disabled = !on || !tr.can("summon");
  el.btn.transform.disabled = !on || !tr.can("transform");
  el.btn.reform.disabled = !on || !tr.can("reform");
  el.btn.room.disabled = !on || roomState === "counting";
  el.btn.room.textContent =
    roomState === "locked" ? "ROOM CAPTURED · CLEAR" : roomState === "counting" ? "CAPTURING…" : "CAPTURE EMPTY ROOM";
  el.btn.seal.textContent = `HAND SEAL: ${sealEnabled ? "ON" : "OFF"}`;
  el.btn.anime.textContent = `ANIME LOOK: ${animeOn ? "ON" : "OFF"}`;
  el.btn.awaken.textContent = tr.awakenTarget > 0.5 && tr.stage === Stage.AWAKEN ? "DEACTIVATE RED-EYE" : "ACTIVATE RED-EYE MODE";
}

async function startCamera() {
  el.btn.start.disabled = true;
  try {
    toast("Requesting camera permission…", 0);
    const { width, height } = await cam.start();
    if (!fx) fx = createFx(...viewSizeFor(width, height));
    if (!fx) toast("WebGL unavailable: red-eye + feather dissolve still work, crows are disabled.", 9000);
    else el.toast.classList.remove("show");
    applyTier();
    resizeAll(...viewSizeFor(width, height));
    el.placeholder.style.display = "none";
    el.ro.camera.textContent = `ONLINE ${width}×${height}`;
    el.ro.gpu.textContent = fx ? (fx.software ? "SOFTWARE (no GPU)" : fx.gpu.replace(/^ANGLE \(|\)$/g, "").slice(0, 38)) : "WEBGL UNAVAILABLE";
    if (fx && fx.software && tierIndex < 2) {
      tierIndex = 2;
      applyTier();
      toast("No GPU acceleration detected: starting in LOW quality.", 7000);
    }
    startMaskClient();
    running = true;
    lastTime = performance.now();
    fpsClock = lastTime;
    fpsFrames = 0;
    rafId = requestAnimationFrame(frame);
    updateButtons();
  } catch (err) {
    cam.stop();
    el.btn.start.disabled = false;
    el.ro.camera.textContent = "OFFLINE";
    const denied = err && (err.name === "NotAllowedError" || err.name === "SecurityError");
    toast(denied ? "Camera permission denied. Allow the camera in your browser's address bar, then press START CAMERA." : `Could not start camera: ${err.message || err}`, 12000);
  }
}

function onSeal() {
  const st = tr.stage;
  if (st === Stage.LIVE || st === Stage.AWAKEN || st === Stage.SUMMON) {
    if (tr.transform()) {
      autoReform = true;
      swarmClock = 0;
      toast("Seal detected: transforming.", 2500);
    }
  } else if (st === Stage.SWARM && swarmClock >= 1.5) {
    // Only bring the crows back once they have actually been released for a moment.
    if (tr.reform()) {
      autoReform = false;
      toast("Seal detected: crows returning.", 2500);
    }
  }
  updateButtons();
}

function handleSeal(m) {
  if (m.handsOk === false) {
    gestureText = "NO HAND MODEL";
    return;
  }
  if (!sealEnabled) {
    gestureText = "OFF";
    return;
  }
  const seen = !!m.seal;
  sealWindow.push(seen);
  if (sealWindow.length > 7) sealWindow.shift();
  if (seen) sealOffCount = 0;
  else if (++sealOffCount >= 3) sealArmed = true; // hand released: re-arm

  if (seen) gestureText = "SEAL";
  else if (m.hands) gestureText = `HAND ${m.fingers || ""}`;
  else gestureText = "NO HAND";

  // Fire when the seal shows up in at least 3 of the last 7 results (tolerates flicker)
  // and the current result is a seal too.
  const hits = sealWindow.filter(Boolean).length;
  const now = performance.now();
  if (seen && sealArmed && hits >= 3 && now > sealCooldownUntil) {
    sealArmed = false;
    sealWindow = [];
    sealCooldownUntil = now + 2500;
    onSeal();
  }
}

let maskClient = null;
function startMaskClient() {
  maskClient = new MaskClient(
    el.video,
    (result) => {
      comp.ingest(result);
      const m = result.meta;
      segText = `ACTIVE ${Math.round(maskClient.latency)} ms`;
      el.ro.body.textContent = m.body ? "DETECTED" : "NOT DETECTED";
      el.ro.body.className = m.body ? "ok" : "warn";
      handleSeal(m);
    },
    (err, failures) => {
      segText = failures > 1 ? "ERROR — RETRYING" : "ERROR";
      if (failures === 2) toast(`Segmentation backend problem: ${err.message}`, 8000);
    }
  );
  maskClient.captureWidth = 480;
  maskClient.start(() => ({ pose: tr.awakenTarget > 0, hands: sealEnabled, interval: tier().maskMs }));
}

function stopCamera() {
  running = false;
  cancelAnimationFrame(rafId);
  if (maskClient) maskClient.stop();
  cam.stop();
  comp.unlockRoom();
  roomState = "auto";
  gestureText = "—";
  sealWindow = [];
  sealArmed = true;
  doReset(false);
  const c = el.scene2d.getContext("2d");
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, el.scene2d.width, el.scene2d.height);
  if (fx) fx.renderer.clear();
  el.stage.style.transform = "";
  el.placeholder.style.display = "";
  el.ro.camera.textContent = "OFFLINE";
  el.ro.body.textContent = "—";
  el.ro.body.className = "";
  segText = "WAITING";
  el.ro.seg.textContent = segText;
  el.ro.fps.textContent = "0";
  updateButtons();
  renderProgress();
}

function doReset(clearFx = true) {
  tr.reset();
  autoReform = false;
  swarmClock = 0;
  lastThreshold = 0;
  featherAcc = 0;
  if (fx) {
    fx.crows.clear();
    fx.feathers.clear();
    fx.crows.drainShed();
    fx.renderer.clear();
  }
  if (clearFx) updateButtons();
}

el.btn.start.addEventListener("click", startCamera);
el.btn.stop.addEventListener("click", stopCamera);
el.btn.reset.addEventListener("click", () => doReset());
el.btn.awaken.addEventListener("click", () => {
  tr.activate();
  updateButtons();
});
el.btn.summon.addEventListener("click", () => {
  tr.summon();
  updateButtons();
});
el.btn.transform.addEventListener("click", () => {
  tr.transform();
  updateButtons();
});
el.btn.reform.addEventListener("click", () => {
  tr.reform();
  updateButtons();
});

el.btn.anime.addEventListener("click", () => {
  animeOn = !animeOn;
  updateButtons();
});
el.btn.seal.addEventListener("click", () => {
  sealEnabled = !sealEnabled;
  sealWindow = [];
  sealArmed = true;
  updateButtons();
});
el.btn.room.addEventListener("click", () => {
  if (roomState === "counting") return;
  if (roomState === "locked") {
    comp.unlockRoom();
    roomState = "auto";
    updateButtons();
    toast("Background learning is automatic again.", 3000);
    return;
  }
  roomState = "counting";
  updateButtons();
  let n = 3;
  const tick = () => {
    if (!cam.active) {
      roomState = "auto";
      updateButtons();
      return;
    }
    if (n > 0) {
      toast(`Step out of frame. Capturing in ${n}…`, 1200);
      n--;
      setTimeout(tick, 1000);
    } else {
      comp.captureRoom();
      roomState = "locked";
      updateButtons();
      toast("Empty room captured. Step back in.", 3500);
    }
  };
  tick();
});

// -------------------------------------------------------------- main loop

function spawnRingCrow(body) {
  const ang = rand(0, Math.PI * 2);
  const R = Math.max(body.w, body.h) * 0.5 + fx.crows.unit * 3;
  const r = R * rand(1.1, 2.0);
  const x = Math.min(comp.W * 1.05, Math.max(-comp.W * 0.05, body.cx + Math.cos(ang) * r * 1.3));
  const y = Math.min(comp.H * 1.05, Math.max(-comp.H * 0.05, body.cy + Math.sin(ang) * r));
  fx.crows.spawn(x, y, body);
}

function updateCrowCount(dt, body) {
  const want = Math.round(tr.crowFraction * tier().maxCrows);
  let need = want - fx.crows.count;
  if (need <= 0 || tr.stage === Stage.REFORM) return;
  const batch = Math.min(need, Math.max(1, Math.ceil(dt * tier().maxCrows * 0.7)));
  for (let k = 0; k < batch; k++) {
    if (tr.stage === Stage.TRANSFORM) {
      const pt = comp.pickDissolvedPoint(tr.threshold);
      if (pt) {
        fx.crows.spawn(pt.x, pt.y, body, { out: fx.crows.unit * 8 });
        continue;
      }
    }
    spawnRingCrow(body);
  }
}

function updateFeathers(dt) {
  const t = tr.threshold;
  const dd = t - lastThreshold;
  lastThreshold = t;
  if (!comp.hasMask || Math.abs(dd) < 1e-6) {
    featherAcc = 0;
    return;
  }
  featherAcc += dt * tier().featherRate;
  const n = Math.min(Math.floor(featherAcc), 80);
  featherAcc -= n;
  const size = fx.crows.unit * rand(0.55, 1.0);
  for (let k = 0; k < n; k++) {
    if (dd > 0) {
      const p = comp.pickBandPoint(Math.max(0, t - 0.08), t);
      if (!p) continue;
      fx.feathers.spawn(p.x, p.y, rand(-140, 160), rand(-300, -40), {
        r: p.r * 0.6,
        g: p.g * 0.5,
        b: p.b * 0.5,
        size: size * rand(0.8, 1.2),
        life: rand(1.4, 2.8),
      });
    } else {
      const p = comp.pickBandPoint(t, Math.min(1.06, t + 0.08));
      if (!p) continue;
      const a = rand(0, Math.PI * 2);
      const d = rand(0.25, 0.6) * Math.max(comp.W, comp.H);
      fx.feathers.spawn(p.x + Math.cos(a) * d, p.y + Math.sin(a) * d, 0, 0, {
        r: 20,
        g: 20,
        b: 26,
        size: size * rand(0.8, 1.2),
        life: 3,
        seek: true,
        tx: p.x,
        ty: p.y,
      });
    }
  }
}

function handleEvents(body) {
  for (const ev of tr.drainEvents()) {
    if (ev === "burst" && fx) fx.crows.burst(body);
    if (ev === "reform" && fx) fx.crows.gatherAll();
    if (ev === "reformed") toast("Body reformed.", 2500);
    updateButtons();
  }
}

function frame(now) {
  if (!running) return;
  rafId = requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - lastTime) / 1000);
  lastTime = now;

  tr.update(dt);
  comp.animeFx = animeOn;
  const wantAnime = animeOn && tr.awaken > 0.25;
  if (wantAnime !== animeApplied) {
    animeApplied = wantAnime;
    el.scene2d.classList.toggle("anime", wantAnime);
  }
  if (autoReform) {
    if (tr.stage === Stage.SWARM) {
      swarmClock += dt;
      if (swarmClock > 5) {
        autoReform = false;
        tr.reform();
        updateButtons();
      }
    }
  }
  const body = comp.bbox;
  handleEvents(body);
  comp.render(dt, tr);

  if (fx) {
    updateCrowCount(dt, body);
    updateFeathers(dt);
    fx.crows.update(dt, body, tr.dissolve, tr.awaken);
    const shed = fx.crows.drainShed();
    for (let i = 0; i < shed.length; i += 2) {
      fx.feathers.spawn(shed[i], shed[i + 1], rand(-60, 60), rand(10, 60), { size: fx.crows.unit * 0.6, life: rand(1.2, 2), r: 15, g: 15, b: 20 });
    }
    fx.feathers.update(dt, tr.stage === Stage.SWARM ? 40 : 0, now / 1000);

    const t = tier();
    if (t.trail < 1) {
      fx.renderer.render(fx.fadeScene, fx.fadeCam);
      fx.renderer.clearDepth();
    } else {
      fx.renderer.clear();
    }
    fx.renderer.render(fx.scene, fx.camera);
  }

  // Cinematic camera shake on the whole stage.
  const sh = tr.shakeAmount;
  if (sh > 0.002) {
    const amp = sh * sh * 14;
    el.stage.style.transform = `translate(${rand(-amp, amp).toFixed(2)}px, ${rand(-amp, amp).toFixed(2)}px) scale(${(1 + sh * 0.012).toFixed(4)})`;
  } else if (el.stage.style.transform) {
    el.stage.style.transform = "";
  }

  // FPS + adaptive quality.
  fpsFrames++;
  if (now - fpsClock >= 1000) {
    fps = Math.round((fpsFrames * 1000) / (now - fpsClock));
    fpsFrames = 0;
    fpsClock = now;
    const busy = tr.stage !== Stage.LIVE;
    if (busy && fps < 22 && tierIndex < TIERS.length - 1) {
      lowFpsStreak++;
      if (lowFpsStreak >= 3) {
        tierIndex++;
        lowFpsStreak = 0;
        applyTier();
        toast(`Low FPS: switched to ${tier().name} quality.`, 4000);
      }
    } else {
      lowFpsStreak = 0;
    }
  }

  if (now - uiClock > 200) {
    uiClock = now;
    renderProgress();
    el.ro.fps.textContent = String(fps);
    el.ro.fps.className = fps >= 28 ? "ok" : fps >= 18 ? "" : "warn";
    el.ro.seg.textContent = segText;
    el.ro.gesture.textContent = gestureText;
    el.ro.gesture.className = gestureText === "SEAL" ? "ok" : gestureText.startsWith("NO HAND MODEL") ? "warn" : "";
    el.ro.stage.textContent = tr.stage;
  }
}

function renderProgress() {
  const pct = Math.round(tr.dissolve * 100);
  el.ro.pct.textContent = `${pct}%`;
  el.ro.bar.style.width = `${pct}%`;
  el.ro.stage.textContent = tr.stage;
}

window.addEventListener("beforeunload", () => {
  if (cam.active) cam.stop();
});

updateButtons();
renderProgress();
