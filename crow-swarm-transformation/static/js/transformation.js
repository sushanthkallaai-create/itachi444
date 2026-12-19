// Stage state machine for the transformation. Pure logic (no DOM, no WebGL).

export const Stage = Object.freeze({
  LIVE: "LIVE",
  AWAKEN: "AWAKEN",
  SUMMON: "SUMMON",
  TRANSFORM: "TRANSFORM",
  SWARM: "SWARM",
  REFORM: "REFORM",
});

// Noise values live in [0,1]; the dissolve threshold overshoots so that at
// dissolve = 1 every pixel (including the soft edge band) is gone.
const EDGE = 1.06;

export class Transformation {
  constructor() {
    this.durations = { awakenEase: 0.8, transform: 4.5, reformGather: 1.5, reform: 4.0 };
    this.reset();
  }

  reset() {
    this.stage = Stage.LIVE;
    this.awaken = 0; // 0..1 eased red-atmosphere intensity
    this.awakenTarget = 0;
    this.dissolve = 0; // 0..1 how much of the body is gone
    this.crowFraction = 0; // 0..1 of the quality tier's crow budget
    this.crowTarget = 0;
    this.shake = 0;
    this.flash = 0;
    this.reformClock = 0;
    this.events = [];
  }

  get threshold() {
    return this.dissolve * EDGE;
  }

  get shakeAmount() {
    const mid = this.stage === Stage.TRANSFORM ? 0.12 * this.dissolve : 0;
    return Math.min(1, this.shake + mid);
  }

  can(action) {
    const s = this.stage;
    switch (action) {
      case "activate":
        return s === Stage.LIVE || s === Stage.AWAKEN;
      case "summon":
        return s === Stage.LIVE || s === Stage.AWAKEN;
      case "transform":
        return s === Stage.LIVE || s === Stage.AWAKEN || s === Stage.SUMMON;
      case "reform":
        return s === Stage.SUMMON || s === Stage.TRANSFORM || s === Stage.SWARM;
      default:
        return false;
    }
  }

  activate() {
    if (!this.can("activate")) return false;
    const on = this.awakenTarget < 0.5;
    this.awakenTarget = on ? 1 : 0;
    this.stage = on ? Stage.AWAKEN : Stage.LIVE;
    return true;
  }

  summon() {
    if (!this.can("summon")) return false;
    this.awakenTarget = 1;
    this.stage = Stage.SUMMON;
    this.crowTarget = 0.4;
    this.events.push("summon");
    return true;
  }

  transform() {
    if (!this.can("transform")) return false;
    this.awakenTarget = 1;
    this.stage = Stage.TRANSFORM;
    this.crowTarget = Math.max(this.crowTarget, 0.4);
    this.events.push("transform");
    return true;
  }

  reform() {
    if (!this.can("reform")) return false;
    this.stage = Stage.REFORM;
    this.reformClock = 0;
    this.crowTarget = 0;
    this.events.push("reform");
    return true;
  }

  /** Returns and clears queued events ("summon" | "transform" | "burst" | "reform"). */
  drainEvents() {
    const e = this.events;
    this.events = [];
    return e;
  }

  update(dt) {
    // Red atmosphere eases in/out.
    const k = dt / this.durations.awakenEase;
    if (this.awaken < this.awakenTarget) this.awaken = Math.min(this.awakenTarget, this.awaken + k);
    else if (this.awaken > this.awakenTarget) this.awaken = Math.max(this.awakenTarget, this.awaken - k);

    switch (this.stage) {
      case Stage.TRANSFORM:
        this.dissolve = Math.min(1, this.dissolve + dt / this.durations.transform);
        this.crowTarget = 0.4 + 0.6 * Math.min(1, this.dissolve * 1.15);
        if (this.dissolve >= 1) {
          this.stage = Stage.SWARM;
          this.crowTarget = 1;
          this.shake = 1;
          this.flash = 1;
          this.events.push("burst");
        }
        break;
      case Stage.REFORM:
        this.reformClock += dt;
        if (this.reformClock > this.durations.reformGather) {
          this.dissolve = Math.max(0, this.dissolve - dt / this.durations.reform);
          if (this.dissolve === 0 && this.reformClock > this.durations.reformGather + 0.8) {
            this.stage = Stage.AWAKEN;
            this.events.push("reformed");
          }
        }
        break;
      default:
        break;
    }

    this.crowFraction += (this.crowTarget - this.crowFraction) * Math.min(1, dt * 0.9);
    if (this.crowTarget === 0 && this.crowFraction < 0.002) this.crowFraction = 0;
    this.shake = Math.max(0, this.shake - dt * 0.4);
    this.flash = Math.max(0, this.flash - dt * 2.2);
  }
}
