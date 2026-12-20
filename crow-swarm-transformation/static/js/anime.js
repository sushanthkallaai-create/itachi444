// Anime-style 2D effects. Pure canvas helpers: no DOM, no state, so they are
// easy to reuse and to test. All coordinates are in canvas pixels.

const TAU = Math.PI * 2;
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const smooth = (a, b, v) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

// Cheap deterministic hash -> [0,1)
function hash(n) {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/** One tapered comma-shaped tomoe on the ring of radius R at angle a. */
function tomoe(ctx, cx, cy, R, a, size) {
  const steps = 30;
  const sweep = 1.05; // radians of tail
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const ang = a - u * sweep;
    const rad = size * (1 - 0.92 * Math.pow(u, 0.8));
    // Pull the tail slightly inward so it curls like the real marking.
    const rr = R * (1 - 0.22 * u);
    ctx.beginPath();
    ctx.arc(cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr, rad, 0, TAU);
    ctx.fill();
  }
}

/** Three-tomoe Sharingan. `rot` spins the tomoe. */
export function drawSharingan(ctx, x, y, r, rot, alpha = 1) {
  if (alpha <= 0.01 || r < 1) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.globalCompositeOperation = "source-over";

  // Iris: bright red centre fading to deep crimson.
  const g = ctx.createRadialGradient(x, y, r * 0.1, x, y, r);
  g.addColorStop(0, "#ff4b32");
  g.addColorStop(0.7, "#d3121b");
  g.addColorStop(1, "#7d0008");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();

  ctx.fillStyle = "#0a0204";
  ctx.strokeStyle = "#0a0204";

  // Inner guide ring the tomoe sit on.
  ctx.lineWidth = Math.max(0.6, r * 0.045);
  ctx.beginPath();
  ctx.arc(x, y, r * 0.6, 0, TAU);
  ctx.stroke();

  // Pupil.
  ctx.beginPath();
  ctx.arc(x, y, r * 0.2, 0, TAU);
  ctx.fill();

  // Three tomoe.
  for (let k = 0; k < 3; k++) tomoe(ctx, x, y, r * 0.6, rot + (k * TAU) / 3, r * 0.19);

  // Outer limbal ring.
  ctx.lineWidth = Math.max(1, r * 0.1);
  ctx.beginPath();
  ctx.arc(x, y, r * 0.97, 0, TAU);
  ctx.stroke();

  // Anime catch-light.
  ctx.fillStyle = "rgba(255,255,255,0.55)";
  ctx.beginPath();
  ctx.ellipse(x - r * 0.32, y - r * 0.34, r * 0.13, r * 0.09, -0.6, 0, TAU);
  ctx.fill();
  ctx.restore();
}

/** Manga "burst" speed lines converging on (cx, cy). intensity 0..1. */
export function drawSpeedLines(ctx, W, H, cx, cy, intensity, time) {
  if (intensity <= 0.01) return;
  const step = Math.floor(time * 14); // hold each pattern for a few frames, like hand-drawn art
  const N = 110;
  const far = Math.hypot(W, H);
  const inner = Math.min(W, H) * 0.3;
  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  for (let i = 0; i < N; i++) {
    const h1 = hash(i * 7.31 + step * 13.7);
    const h2 = hash(i * 3.17 + step * 5.3);
    if (h1 > 0.35 + 0.55 * intensity) continue; // fewer lines as it fades
    const a = (i / N) * TAU + (h2 - 0.5) * 0.05;
    const rin = inner * (0.9 + 0.5 * h2);
    const half = 0.004 + 0.016 * h1 * (0.4 + intensity);
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * rin, cy + Math.sin(a) * rin);
    ctx.lineTo(cx + Math.cos(a - half) * far, cy + Math.sin(a - half) * far);
    ctx.lineTo(cx + Math.cos(a + half) * far, cy + Math.sin(a + half) * far);
    ctx.closePath();
    ctx.fillStyle = h1 < 0.07 ? `rgba(255,235,225,${0.55 * intensity})` : `rgba(8,0,2,${0.62 * intensity})`;
    ctx.fill();
  }
  ctx.restore();
}

/** Tsukuyomi-style black moon with a blood-red halo. amount 0..1 grows it in. */
export function drawBlackMoon(ctx, W, H, amount, time) {
  if (amount <= 0.01) return;
  const r = H * 0.16 * (0.55 + 0.45 * amount);
  const x = W * 0.78;
  const y = H * 0.29;
  const pulse = 0.9 + 0.1 * Math.sin(time * 1.6);
  ctx.save();
  ctx.globalAlpha = amount;
  const halo = ctx.createRadialGradient(x, y, r * 0.95, x, y, r * 2.1);
  halo.addColorStop(0, `rgba(255,50,30,${0.55 * pulse})`);
  halo.addColorStop(1, "rgba(255,0,0,0)");
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(x, y, r * 2.1, 0, TAU);
  ctx.fill();

  ctx.fillStyle = "rgba(4,0,2,0.96)";
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();

  ctx.strokeStyle = "rgba(255,90,70,0.8)";
  ctx.lineWidth = Math.max(2, r * 0.035);
  ctx.beginPath();
  ctx.arc(x, y, r * 1.05, 0, TAU);
  ctx.stroke();
  ctx.restore();
}

/**
 * Black ink outline around the silhouette. `tmp` is a scratch canvas the size of
 * the view; `sil` is the mask silhouette (alpha channel). px = outline thickness.
 */
export function drawInkContour(ctx, tmp, sil, W, H, px, alpha) {
  if (alpha <= 0.01) return;
  const t = tmp.getContext("2d");
  t.setTransform(1, 0, 0, 1, 0, 0);
  t.globalCompositeOperation = "source-over";
  t.globalAlpha = 1;
  t.imageSmoothingEnabled = true;
  t.clearRect(0, 0, W, H);
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * TAU;
    t.drawImage(sil, Math.cos(a) * px, Math.sin(a) * px, W, H);
  }
  t.globalCompositeOperation = "destination-out";
  t.drawImage(sil, 0, 0, W, H);
  t.globalCompositeOperation = "source-in";
  t.fillStyle = "rgb(10,0,4)";
  t.fillRect(0, 0, W, H);
  t.globalCompositeOperation = "source-over";
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.drawImage(tmp, 0, 0);
  ctx.restore();
}

/** Cinematic black bars that slide in from top and bottom. amount 0..1. */
export function drawLetterbox(ctx, W, H, amount) {
  if (amount <= 0.01) return;
  const bar = H * 0.065 * amount;
  ctx.save();
  ctx.fillStyle = "#050001";
  ctx.fillRect(0, 0, W, bar);
  ctx.fillRect(0, H - bar, W, bar);
  ctx.restore();
}

/**
 * Vertical kanji title card with an English subtitle. t = seconds since it
 * started; it slams in, holds, then fades out around 2.4 s.
 */
export function drawTitleCard(ctx, W, H, t, kanji = "烏分身", sub = "KARASU BUNSHIN") {
  if (t < 0 || t > 2.6) return;
  const a = smooth(0, 0.12, t) * (1 - smooth(1.9, 2.5, t));
  if (a <= 0.01) return;
  const slam = 1 + 0.35 * (1 - smooth(0, 0.18, t)); // starts big, snaps to size
  const size = H * 0.13 * slam;
  const x = W * 0.09;
  let y = H * 0.2;
  const jitter = t < 0.35 ? (Math.random() - 0.5) * 6 : 0;

  ctx.save();
  ctx.globalAlpha = a;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `900 ${size}px "Yu Mincho","Hiragino Mincho ProN","MS Mincho","Noto Serif JP","Noto Serif CJK JP",serif`;
  ctx.lineJoin = "round";
  for (const ch of kanji) {
    ctx.lineWidth = size * 0.14;
    ctx.strokeStyle = "#0a0002";
    ctx.strokeText(ch, x + jitter, y);
    ctx.shadowColor = "rgba(255,30,20,0.9)";
    ctx.shadowBlur = size * 0.25;
    ctx.fillStyle = "#fff4ee";
    ctx.fillText(ch, x + jitter, y);
    ctx.shadowBlur = 0;
    y += size * 0.95;
  }
  ctx.font = `800 ${Math.round(H * 0.026)}px "Arial Black","Segoe UI",sans-serif`;
  ctx.fillStyle = "#ff3b2e";
  ctx.strokeStyle = "#0a0002";
  ctx.lineWidth = 4;
  ctx.textAlign = "left";
  ctx.strokeText(sub, x - size * 0.45, y + size * 0.1);
  ctx.fillText(sub, x - size * 0.45, y + size * 0.1);
  ctx.restore();
}
