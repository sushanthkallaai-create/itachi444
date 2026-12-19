// Browser webcam access + the frame -> backend -> mask round trip.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class CameraController {
  constructor(video) {
    this.video = video;
    this.stream = null;
    this.active = false;
  }

  async start() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error("Camera API unavailable. Open the page via https:// or http://localhost.");
    }
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 }, facingMode: "user" },
    });
    this.video.srcObject = this.stream;
    await this.video.play();
    if (!this.video.videoWidth) {
      await new Promise((resolve) => {
        this.video.onloadedmetadata = () => resolve();
      });
    }
    this.active = true;
    return { width: this.video.videoWidth, height: this.video.videoHeight };
  }

  stop() {
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.active = false;
  }
}

export class MaskClient {
  /**
   * @param {HTMLVideoElement} video
   * @param {(result: {bitmap: ImageBitmap, meta: object}) => void} onResult
   * @param {(error: Error, failures: number) => void} onError
   */
  constructor(video, onResult, onError) {
    this.video = video;
    this.onResult = onResult;
    this.onError = onError;
    this.running = false;
    this.failures = 0;
    this.latency = 0;
    this.captureWidth = 384;
    this.canvas = document.createElement("canvas");
    this.ctx = this.canvas.getContext("2d");
    this.abort = null;
  }

  /** getOptions() -> { pose: boolean, hands: boolean, interval: number (ms) } */
  start(getOptions) {
    if (this.running) return;
    this.running = true;
    this.failures = 0;
    this._loop(getOptions);
  }

  stop() {
    this.running = false;
    if (this.abort) this.abort.abort();
  }

  async _roundTrip(pose, hands) {
    const v = this.video;
    if (v.readyState < 2 || !v.videoWidth) throw new Error("Video not ready");
    const cw = this.captureWidth;
    const ch = Math.max(2, Math.round((cw * v.videoHeight) / v.videoWidth));
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }
    this.ctx.drawImage(v, 0, 0, cw, ch);
    const blob = await new Promise((resolve) => this.canvas.toBlob(resolve, "image/jpeg", 0.72));
    if (!blob) throw new Error("Could not encode frame");

    this.abort = new AbortController();
    const res = await fetch(`/process?pose=${pose ? 1 : 0}&hands=${hands ? 1 : 0}`, {
      method: "POST",
      body: blob,
      headers: { "Content-Type": "application/octet-stream" },
      signal: this.abort.signal,
    });
    if (!res.ok) {
      let msg = `Server returned ${res.status}`;
      try {
        msg = (await res.json()).error || msg;
      } catch (_) {
        /* keep default message */
      }
      throw new Error(msg);
    }
    const meta = JSON.parse(res.headers.get("X-Meta") || "{}");
    const bitmap = await createImageBitmap(await res.blob());
    return { bitmap, meta };
  }

  async _loop(getOptions) {
    while (this.running) {
      const t0 = performance.now();
      const opts = getOptions();
      try {
        const result = await this._roundTrip(opts.pose, opts.hands);
        if (!this.running) break;
        this.failures = 0;
        this.latency = performance.now() - t0;
        this.onResult(result);
      } catch (err) {
        if (!this.running) break;
        this.failures += 1;
        this.onError(err, this.failures);
        await sleep(Math.min(2000, 250 * this.failures));
      }
      await sleep(Math.max(0, opts.interval - (performance.now() - t0)));
    }
  }
}
