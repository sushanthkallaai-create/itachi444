// 2D compositing layer: live video, background plate, per-pixel dissolve,
// red-eye glow, aura, embers and grading. All coordinates handed to the
// outside world are in view pixels (canvas pixels, y down, already mirrored).
import { drawBlackMoon, drawInkContour, drawLetterbox, drawSharingan, drawSpeedLines, drawTitleCard } from "./anime.js";


const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Spatially smooth noise ranked to a uniform [0,1] distribution, so that
 * `dissolve = f` removes exactly fraction f of the body. Slightly biased so the
 * body breaks up from the bottom. */
function makeNoise(gw, gh) {
  const out = new Float32Array(gw * gh);
  const layers = [
    [5, 3, 0.5],
    [14, 8, 0.3],
    [44, 25, 0.2],
  ];
  for (const [cols, rows, weight] of layers) {
    const g = new Float32Array((cols + 1) * (rows + 1));
    for (let i = 0; i < g.length; i++) g[i] = Math.random();
    for (let y = 0; y < gh; y++) {
      const fy = (y / (gh - 1)) * rows;
      const y0 = Math.min(rows - 1, Math.floor(fy));
      const ty = fy - y0;
      const sy = ty * ty * (3 - 2 * ty);
      for (let x = 0; x < gw; x++) {
        const fx = (x / (gw - 1)) * cols;
        const x0 = Math.min(cols - 1, Math.floor(fx));
        const tx = fx - x0;
        const sx = tx * tx * (3 - 2 * tx);
        const a = g[y0 * (cols + 1) + x0];
        const b = g[y0 * (cols + 1) + x0 + 1];
        const c = g[(y0 + 1) * (cols + 1) + x0];
        const d = g[(y0 + 1) * (cols + 1) + x0 + 1];
        out[y * gw + x] += weight * lerp(lerp(a, b, sx), lerp(c, d, sx), sy);
      }
    }
  }
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) out[y * gw + x] = out[y * gw + x] * 0.72 + 0.28 * (1 - y / gh);
  const order = Array.from(out.keys()).sort((i, j) => out[i] - out[j]);
  const ranked = new Float32Array(out.length);
  for (let r = 0; r < order.length; r++) ranked[order[r]] = r / (order.length - 1);
  return ranked;
}

function makeCanvas(w, h) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

export class Compositor {
  constructor(canvas, video) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.video = video;
    this.W = canvas.width;
    this.H = canvas.height;
    this.gw = 0;
    this.gh = 0;
    this.hasMask = false;
    this.bodyDetected = false;
    this.bbox = { x0: 0, y0: 0, x1: 0, y1: 0, cx: 0, cy: 0, w: 0, h: 0 };
    this._defaultBBox();
    this.eyes = [
      { x: 0, y: 0 },
      { x: 0, y: 0 },
    ];
    this.eyesTarget = null; // [{x,y},{x,y}] in view px
    this.eyesEstimated = false;
    this.eyeSeparation = 0;
    this.maskVersion = 0;
    this._remVersion = -1;
    this._remT = -1;
    this.embers = {
      n: 0,
      max: 120,
      x: new Float32Array(120),
      y: new Float32Array(120),
      vx: new Float32Array(120),
      vy: new Float32Array(120),
      life: new Float32Array(120),
    };
    this.time = 0;
    this.layer = makeCanvas(this.W, this.H);
    this.lctx = this.layer.getContext("2d");
    this.inkCv = makeCanvas(this.W, this.H); // scratch for the ink contour
    this.titleT = -1; // seconds since the kanji title card started (-1 = idle)
    this._prevStage = "LIVE";
    this.supportsFilter = "filter" in this.ctx;
  }

  _defaultBBox() {
    const W = this.W;
    const H = this.H;
    Object.assign(this.bbox, { x0: W * 0.35, x1: W * 0.65, y0: H * 0.15, y1: H * 0.95, cx: W / 2, cy: H * 0.55, w: W * 0.3, h: H * 0.8 });
  }

  setViewSize(W, H) {
    const kx = this.W ? W / this.W : 1;
    const ky = this.H ? H / this.H : 1;
    const b = this.bbox;
    b.x0 *= kx; b.x1 *= kx; b.cx *= kx; b.w *= kx;
    b.y0 *= ky; b.y1 *= ky; b.cy *= ky; b.h *= ky;
    for (const e of this.eyes) { e.x *= kx; e.y *= ky; }
    this.eyeSeparation *= kx;
    this.W = W;
    this.H = H;
    this.canvas.width = W;
    this.canvas.height = H;
    this.layer.width = W;
    this.layer.height = H;
    this.inkCv.width = W;
    this.inkCv.height = H;
    this._remVersion = -1;
  }

  _alloc(gw, gh) {
    this.gw = gw;
    this.gh = gh;
    const n = gw * gh;
    this.mask = new Float32Array(n);
    this.maskDil = new Float32Array(n);
    this.tmp = new Float32Array(n);
    this.noise = makeNoise(gw, gh);
    this.rank = new Float32Array(n); // noise re-ranked among body pixels
    this.hist = new Float32Array(512);
    this.rgb = new Uint8ClampedArray(n * 4);
    this.plate = new Uint8ClampedArray(n * 4);
    this.known = new Uint8Array(n);
    this.plateImg = new ImageData(gw, gh);
    this.remImg = new ImageData(gw, gh);
    this.silImg = new ImageData(gw, gh);
    for (let i = 0; i < n; i++) {
      this.remImg.data[i * 4] = this.remImg.data[i * 4 + 1] = this.remImg.data[i * 4 + 2] = 255;
      this.silImg.data[i * 4] = 255;
      this.silImg.data[i * 4 + 1] = 40;
      this.silImg.data[i * 4 + 2] = 30;
    }
    this.maskCv = makeCanvas(gw, gh);
    this.maskCtx = this.maskCv.getContext("2d", { willReadFrequently: true });
    this.smallCv = makeCanvas(gw, gh);
    this.smallCtx = this.smallCv.getContext("2d", { willReadFrequently: true });
    this.plateCv = makeCanvas(gw, gh);
    this.remCv = makeCanvas(gw, gh);
    this.silCv = makeCanvas(gw, gh);
    this.hasMask = false;
    this.platePrimed = false;
    this.plateLocked = false;
  }

  /** Snapshot the very next frame as the background plate and stop auto-learning.
   * Call it while you are out of frame (or hidden) for a clean "empty room". */
  captureRoom() {
    this._captureNext = true;
  }

  unlockRoom() {
    this.plateLocked = false;
    this._captureNext = false;
    this.platePrimed = false;
  }

  /** Feed a backend result: {bitmap, meta}. */
  ingest({ bitmap, meta }) {
    const gw = bitmap.width;
    const gh = bitmap.height;
    if (gw !== this.gw || gh !== this.gh) this._alloc(gw, gh);

    this.maskCtx.drawImage(bitmap, 0, 0);
    if (bitmap.close) bitmap.close();
    const md = this.maskCtx.getImageData(0, 0, gw, gh).data;

    // Small mirrored copy of the video for colour sampling + background plate.
    this.smallCtx.save();
    this.smallCtx.translate(gw, 0);
    this.smallCtx.scale(-1, 1);
    this.smallCtx.drawImage(this.video, 0, 0, gw, gh);
    this.smallCtx.restore();
    this.rgb.set(this.smallCtx.getImageData(0, 0, gw, gh).data);

    if (this._captureNext) {
      this._captureNext = false;
      this.plate.set(this.rgb);
      for (let i = 0; i < gw * gh; i++) this.plate[i * 4 + 3] = 255;
      this.known.fill(1);
      this.platePrimed = true;
      this.plateLocked = true;
      this.plateImg.data.set(this.plate);
      this.plateCv.getContext("2d").putImageData(this.plateImg, 0, 0);
    }

    // Mirror the mask into view orientation + temporal smoothing.
    const m = this.mask;
    const blend = this.hasMask ? 0.55 : 1;
    let count = 0;
    let x0 = gw;
    let x1 = 0;
    let y0 = gh;
    let y1 = 0;
    let sx = 0;
    let sy = 0;
    for (let y = 0; y < gh; y++) {
      const row = y * gw;
      for (let x = 0; x < gw; x++) {
        const v = md[(row + (gw - 1 - x)) * 4] / 255;
        const i = row + x;
        m[i] = m[i] * (1 - blend) + v * blend;
        if (m[i] > 0.5) {
          count++;
          sx += x;
          sy += y;
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    const frac = count / (gw * gh);
    this.bodyDetected = frac > 0.02;
    const kx = this.W / gw;
    const ky = this.H / gh;
    if (this.bodyDetected) {
      const t = this.hasMask ? 0.4 : 1;
      const b = this.bbox;
      b.x0 = lerp(b.x0, x0 * kx, t);
      b.x1 = lerp(b.x1, (x1 + 1) * kx, t);
      b.y0 = lerp(b.y0, y0 * ky, t);
      b.y1 = lerp(b.y1, (y1 + 1) * ky, t);
      b.cx = lerp(b.cx, (sx / count + 0.5) * kx, t);
      b.cy = lerp(b.cy, (sy / count + 0.5) * ky, t);
      b.w = b.x1 - b.x0;
      b.h = b.y1 - b.y0;
    }

    this._rankBody(count);
    this._dilate(2);
    this._updatePlate(gw, gh);
    this._updateEyes(meta);

    // Red silhouette used for the aura.
    const sd = this.silImg.data;
    for (let i = 0; i < gw * gh; i++) sd[i * 4 + 3] = m[i] * 255;
    this.silCv.getContext("2d").putImageData(this.silImg, 0, 0);

    this.hasMask = true;
    this.maskVersion++;
  }

  /** Re-rank the noise over the pixels that are currently body, so that
   * dissolve = f removes (almost exactly) fraction f of the visible person. */
  _rankBody(count) {
    const { mask, noise, rank, hist } = this;
    const n = mask.length;
    const bins = hist.length;
    if (count < 50) {
      rank.set(noise);
      return;
    }
    hist.fill(0);
    for (let i = 0; i < n; i++) if (mask[i] > 0.5) hist[(noise[i] * (bins - 1)) | 0]++;
    let run = 0;
    for (let b = 0; b < bins; b++) {
      run += hist[b];
      hist[b] = run / count;
    }
    for (let i = 0; i < n; i++) rank[i] = hist[(noise[i] * (bins - 1)) | 0];
  }

  _dilate(r) {
    const { gw, gh, mask, tmp, maskDil } = this;
    for (let y = 0; y < gh; y++) {
      const row = y * gw;
      for (let x = 0; x < gw; x++) {
        let best = 0;
        for (let k = -r; k <= r; k++) {
          const xx = x + k;
          if (xx >= 0 && xx < gw) best = Math.max(best, mask[row + xx]);
        }
        tmp[row + x] = best;
      }
    }
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        let best = 0;
        for (let k = -r; k <= r; k++) {
          const yy = y + k;
          if (yy >= 0 && yy < gh) best = Math.max(best, tmp[yy * gw + x]);
        }
        maskDil[y * gw + x] = best;
      }
    }
  }

  /** Learns what the room looks like behind you (pixels you never cover). */
  _updatePlate(gw, gh) {
    const n = gw * gh;
    const { rgb, plate, known, maskDil } = this;
    if (this.plateLocked) return; // manual capture wins over auto-learning
    if (!this.platePrimed) {
      let r = 0;
      let g = 0;
      let b = 0;
      let c = 0;
      for (let i = 0; i < n; i++) {
        if (maskDil[i] < 0.08) {
          r += rgb[i * 4];
          g += rgb[i * 4 + 1];
          b += rgb[i * 4 + 2];
          c++;
        }
      }
      const mr = c ? r / c : 20;
      const mg = c ? g / c : 20;
      const mb = c ? b / c : 20;
      for (let i = 0; i < n; i++) {
        const free = maskDil[i] < 0.08;
        plate[i * 4] = free ? rgb[i * 4] : mr;
        plate[i * 4 + 1] = free ? rgb[i * 4 + 1] : mg;
        plate[i * 4 + 2] = free ? rgb[i * 4 + 2] : mb;
        plate[i * 4 + 3] = 255;
        known[i] = free ? 1 : 0;
      }
      this.platePrimed = true;
    } else {
      for (let i = 0; i < n; i++) {
        if (maskDil[i] < 0.08) {
          const k = known[i] ? 0.1 : 1;
          plate[i * 4] += (rgb[i * 4] - plate[i * 4]) * k;
          plate[i * 4 + 1] += (rgb[i * 4 + 1] - plate[i * 4 + 1]) * k;
          plate[i * 4 + 2] += (rgb[i * 4 + 2] - plate[i * 4 + 2]) * k;
          known[i] = 1;
        }
      }
    }
    this.plateImg.data.set(plate);
    this.plateCv.getContext("2d").putImageData(this.plateImg, 0, 0);
  }

  _updateEyes(meta) {
    const W = this.W;
    const H = this.H;
    if (meta.eyes && meta.eyes.length === 2) {
      this.eyesTarget = meta.eyes.map(([ex, ey]) => ({ x: (1 - ex) * W, y: ey * H }));
      this.eyesEstimated = false;
    } else if (this.bodyDetected) {
      const b = this.bbox;
      const sep = clamp(b.w * 0.11, 14, W * 0.08);
      const ey = b.y0 + Math.min(b.h * 0.1, H * 0.12);
      this.eyesTarget = [
        { x: b.cx - sep / 2, y: ey },
        { x: b.cx + sep / 2, y: ey },
      ];
      this.eyesEstimated = true;
    } else {
      this.eyesTarget = null;
    }
  }

  // --- sampling helpers (view px) ---

  _point(i) {
    const gw = this.gw;
    const x = (i % gw) + 0.5;
    const y = Math.floor(i / gw) + 0.5;
    const o = i * 4;
    return {
      x: x * (this.W / gw),
      y: y * (this.H / this.gh),
      r: this.rgb[o],
      g: this.rgb[o + 1],
      b: this.rgb[o + 2],
    };
  }

  /** Random body pixel whose dissolve rank lies in [lo, hi] (the dissolving front). */
  pickBandPoint(lo, hi) {
    if (!this.hasMask) return null;
    const n = this.gw * this.gh;
    for (let a = 0; a < 90; a++) {
      const i = (Math.random() * n) | 0;
      if (this.mask[i] > 0.5 && this.rank[i] >= lo && this.rank[i] <= hi) return this._point(i);
    }
    return null;
  }

  /** Random body pixel that has already dissolved (rank < t). */
  pickDissolvedPoint(t) {
    if (!this.hasMask) return null;
    const n = this.gw * this.gh;
    for (let a = 0; a < 60; a++) {
      const i = (Math.random() * n) | 0;
      if (this.mask[i] > 0.5 && this.rank[i] < t) return this._point(i);
    }
    return null;
  }

  // --- rendering ---

  render(dt, tr) {
    this.time += dt;
    const { ctx, W, H } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";

    if (this.video.readyState >= 2) {
      ctx.save();
      ctx.translate(W, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(this.video, 0, 0, W, H);
      ctx.restore();
    } else {
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, W, H);
    }

    if (tr.stage !== this._prevStage) {
      if (tr.stage === "TRANSFORM") this.titleT = 0;
      this._prevStage = tr.stage;
    }
    if (this.titleT >= 0) {
      this.titleT += dt;
      if (this.titleT > 2.7) this.titleT = -1;
    }

    const t = tr.threshold;
    if (t > 0.001 && this.hasMask) this._drawDissolved(t);

    this._grade(dt, tr);
  }

  _drawDissolved(t) {
    const { gw, gh, rank, maskDil, remImg } = this;
    if (this._remVersion !== this.maskVersion || Math.abs(t - this._remT) > 0.0015) {
      const d = remImg.data;
      const edge = 0.05;
      for (let i = 0; i < gw * gh; i++) {
        const keep = clamp((rank[i] - t) / edge, 0, 1);
        d[i * 4 + 3] = maskDil[i] * (1 - keep) * 255;
      }
      this.remCv.getContext("2d").putImageData(remImg, 0, 0);
      this._remVersion = this.maskVersion;
      this._remT = t;
    }
    const lc = this.lctx;
    lc.setTransform(1, 0, 0, 1, 0, 0);
    lc.imageSmoothingEnabled = true;
    lc.globalCompositeOperation = "copy";
    lc.drawImage(this.plateCv, 0, 0, this.W, this.H);
    lc.globalCompositeOperation = "destination-in";
    lc.drawImage(this.remCv, 0, 0, this.W, this.H);
    this.ctx.drawImage(this.layer, 0, 0);
  }

  _grade(dt, tr) {
    const { ctx, W, H } = this;
    const aw = tr.awaken;
    if (aw <= 0.003 && tr.flash <= 0.003) {
      this._eyesVisible = 0;
      return;
    }

    // Bright, saturated red wash (detail stays visible, like the anime frame).
    ctx.globalCompositeOperation = "multiply";
    const m = 1 - aw;
    ctx.fillStyle = `rgb(255,${Math.round(255 * m + 70 * aw)},${Math.round(255 * m + 55 * aw)})`;
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = "lighter";
    ctx.fillStyle = `rgba(150,8,0,${0.14 * aw})`;
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = "source-over";

    // Tsukuyomi-style black moon grows in as the body dissolves.
    drawBlackMoon(ctx, W, H, aw * smooth(0.15, 0.8, tr.dissolve), this.time);

    // Aura around the body.
    if (this.hasMask && this.bodyDetected) {
      const pulse = 0.65 + 0.35 * Math.sin(this.time * 3.1);
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = clamp(aw * 0.5 * pulse * (1 - smooth(0.2, 0.9, tr.dissolve)), 0, 1);
      ctx.shadowColor = "rgba(255,30,20,1)";
      ctx.shadowBlur = Math.max(18, W * 0.03);
      ctx.shadowOffsetX = W * 2;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(this.silCv, -W * 2, 0, W, H);
      ctx.restore();
    }

    // Black ink contour around the person (cel-shaded look).
    if (this.hasMask && this.bodyDetected) {
      drawInkContour(ctx, this.inkCv, this.silCv, W, H, Math.max(2, W * 0.0035), aw * (1 - smooth(0.4, 0.85, tr.dissolve)) * 0.95);
    }

    this._embers(dt, aw);
    this._drawEyes(aw, tr);

    // Vignette.
    const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.25, W / 2, H / 2, Math.max(W, H) * 0.75);
    g.addColorStop(0, "rgba(40,0,0,0)");
    g.addColorStop(1, `rgba(40,0,0,${0.45 * aw})`);
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    if (tr.flash > 0.003) {
      ctx.globalCompositeOperation = "lighter";
      ctx.fillStyle = `rgba(255,40,25,${0.55 * tr.flash})`;
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = "source-over";
    }

    // Manga speed lines on the burst and when the transformation starts.
    const kick = this.titleT >= 0 && this.titleT < 0.6 ? 1 - this.titleT / 0.6 : 0;
    drawSpeedLines(ctx, W, H, this.bbox.cx, this.bbox.cy, Math.max(tr.flash, kick), this.time);

    // Brief partial colour inversion right at the burst (impact frame).
    if (tr.flash > 0.85) {
      ctx.globalCompositeOperation = "difference";
      ctx.fillStyle = "rgba(255,255,255,0.55)";
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = "source-over";
    }

    drawLetterbox(ctx, W, H, smooth(0, 0.25, tr.dissolve));
    drawTitleCard(ctx, W, H, this.titleT);
  }

  _embers(dt, aw) {
    const e = this.embers;
    const { ctx } = this;
    if (this.bodyDetected && aw > 0.2 && e.n < e.max && Math.random() < 0.9) {
      const b = this.bbox;
      const i = e.n++;
      e.x[i] = b.x0 + Math.random() * b.w;
      e.y[i] = b.y0 + Math.random() * b.h;
      e.vx[i] = (Math.random() - 0.5) * 30;
      e.vy[i] = -30 - Math.random() * 70;
      e.life[i] = 1 + Math.random() * 1.4;
    }
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (let i = 0; i < e.n; ) {
      e.life[i] -= dt;
      if (e.life[i] <= 0) {
        const j = --e.n;
        e.x[i] = e.x[j];
        e.y[i] = e.y[j];
        e.vx[i] = e.vx[j];
        e.vy[i] = e.vy[j];
        e.life[i] = e.life[j];
        continue;
      }
      e.x[i] += (e.vx[i] + Math.sin(this.time * 2 + i) * 16) * dt;
      e.y[i] += e.vy[i] * dt;
      const a = clamp(e.life[i], 0, 1) * 0.8 * aw;
      const r = 1.5 + (i % 3);
      ctx.fillStyle = `rgba(255,${60 + (i % 5) * 18},30,${a})`;
      ctx.beginPath();
      ctx.arc(e.x[i], e.y[i], r, 0, 6.2832);
      ctx.fill();
      i++;
    }
    ctx.restore();
  }

  _drawEyes(aw, tr) {
    if (!this.eyesTarget) return;
    const { ctx } = this;
    const vis = aw * (1 - smooth(0.5, 0.85, tr.dissolve));
    if (vis <= 0.01) return;
    const sep = Math.hypot(this.eyesTarget[0].x - this.eyesTarget[1].x, this.eyesTarget[0].y - this.eyesTarget[1].y);
    this.eyeSeparation = lerp(this.eyeSeparation || sep, sep, 0.3);
    const radius = clamp(this.eyeSeparation * 0.5, 8, this.W * 0.05) * (this.eyesEstimated ? 0.85 : 1);
    const flicker = 0.85 + 0.15 * Math.sin(this.time * 9) + 0.08 * Math.sin(this.time * 23);

    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (let k = 0; k < 2; k++) {
      const e = this.eyes[k];
      const tgt = this.eyesTarget[k];
      if (!this._eyesInit) {
        e.x = tgt.x;
        e.y = tgt.y;
      }
      e.x = lerp(e.x, tgt.x, 0.35);
      e.y = lerp(e.y, tgt.y, 0.35);

      const g = ctx.createRadialGradient(e.x, e.y, 0, e.x, e.y, radius * 3.2);
      g.addColorStop(0, `rgba(255,235,210,${0.95 * vis * flicker})`);
      g.addColorStop(0.12, `rgba(255,60,40,${0.95 * vis * flicker})`);
      g.addColorStop(0.45, `rgba(200,0,10,${0.4 * vis})`);
      g.addColorStop(1, "rgba(120,0,0,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(e.x, e.y, radius * 3.2, 0, 6.2832);
      ctx.fill();

      // Light streak.
      const sg = ctx.createLinearGradient(e.x - radius * 5, e.y, e.x + radius * 5, e.y);
      sg.addColorStop(0, "rgba(255,40,30,0)");
      sg.addColorStop(0.5, `rgba(255,70,50,${0.55 * vis * flicker})`);
      sg.addColorStop(1, "rgba(255,40,30,0)");
      ctx.fillStyle = sg;
      ctx.fillRect(e.x - radius * 5, e.y - radius * 0.12, radius * 10, radius * 0.24);
    }
    this._eyesInit = true;
    ctx.restore();

    const ir = clamp(sep * 0.19, 8, this.W * 0.04);
    for (let k = 0; k < 2; k++) {
      drawSharingan(ctx, this.eyes[k].x, this.eyes[k].y, ir, this.time * 2.6 + k * 0.8, vis * 0.95);
    }
  }
}
