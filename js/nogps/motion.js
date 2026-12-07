// ---------------------------------------------------------------------------
// The phone's motion sensor: what it feels, turned into the world and
// averaged over each tick.
//
// The phone reports acceleration in its own axes (x right, y up the screen,
// z out of the glass). Turned into the world with the phone's orientation,
// the horizontal part is how the boat (and the hand holding the phone)
// speeds up, slows down and turns. Averaged over a tick, a hand's wobble
// and the waves' up-and-down mostly cancel; what is left feeds the filter.
//
// Two honest limits, both handled in filter.js:
//   · it measures changes of speed, never speed itself — a steady 8 kn and
//     tied to the quay feel alike;
//   · it reads slightly off, and every degree the orientation is wrong lets
//     a sixtieth of gravity leak into "horizontal". The filter learns the
//     offset from the fixes.
//
// Platforms disagree on the sign of these readings (iOS has reported them
// the other way round from Android). Gravity settles it: it must point down,
// so whichever way round makes it do so is the one used.
// ---------------------------------------------------------------------------

import { NOGPS } from './config.js';

/** Averages world-frame horizontal accelerations between two ticks. */
export class MotionWindow {
  constructor(cfg = NOGPS) { this.cfg = cfg; this.reset(); }
  reset() { this.se = 0; this.sn = 0; this.k = 0; this.raw = false; this.dropped = 0; }

  /** One reading in the world: { e, n } m/s² (east, north), raw when gravity was removed by us. */
  add({ e, n, raw = false }) {
    if (!Number.isFinite(e) || !Number.isFinite(n)) return;
    if (Math.hypot(e, n) > this.cfg.accelMax) { this.dropped++; return; }   // a knock, not motion
    this.se += e; this.sn += n; this.k++;
    if (raw) this.raw = true;
  }

  /** The mean since the last call, or null when nothing came in. Starts a new window. */
  take() {
    const out = this.k ? { e: this.se / this.k, n: this.sn / this.k, count: this.k, raw: this.raw } : null;
    this.reset();
    return out;
  }
}

const finite3 = (v) => !!v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);

/**
 * Listens to `devicemotion` and hands on world-frame horizontal
 * accelerations. `toWorld(v)` turns a vector in the phone's axes into the
 * world (x east, y north, z up) with the app's own orientation — the same
 * one the contour is drawn with — or returns null when there is none.
 */
export class MotionSource {
  constructor({ toWorld, onSample, target = globalThis.window, now = () => Date.now() / 1000 }) {
    this.toWorld = toWorld;
    this.onSample = onSample;
    this.target = target;
    this.now = now;
    this.listening = false;
    this.permission = typeof globalThis.DeviceMotionEvent === 'undefined' ? 'unavailable' : 'unknown';
    this.samples = 0;
    this.lastAt = -Infinity;
    this.up = 0;               // running vote on which way round the platform reports
    this.handler = (ev) => this.handle(ev);
  }

  /**
   * Ask for the sensor. iOS shows its prompt only from a tap, so call this
   * from one. Resolves to 'granted', 'denied' or 'unavailable'.
   */
  async permit() {
    const DME = globalThis.DeviceMotionEvent;
    if (!DME) return (this.permission = 'unavailable');
    if (typeof DME.requestPermission === 'function') {
      try { this.permission = await DME.requestPermission(); } catch { this.permission = 'denied'; }
      return this.permission;
    }
    return (this.permission = 'granted');
  }

  start() {
    if (this.listening || !this.target?.addEventListener) return;
    this.target.addEventListener('devicemotion', this.handler);
    this.listening = true;
  }

  stop() {
    if (!this.listening) return;
    this.target.removeEventListener('devicemotion', this.handler);
    this.listening = false;
  }

  /** One `devicemotion` event. */
  handle(ev) {
    const lin = ev?.acceleration, all = ev?.accelerationIncludingGravity;
    let v = null, raw = false;
    if (finite3(lin)) {
      v = lin;
      // With both readings, their difference is gravity alone: learn from it
      // which way round this platform reports.
      if (finite3(all)) {
        const g = this.toWorld?.({ x: all.x - lin.x, y: all.y - lin.y, z: all.z - lin.z });
        if (g && Math.abs(g.z) > 4) this.vote(g.z);
      }
    } else if (finite3(all)) {
      v = all;
      raw = true;
    }
    if (!v) return;
    const w = this.toWorld?.({ x: v.x, y: v.y, z: v.z });
    if (!w) return;
    if (raw && Math.abs(w.z) > 4) this.vote(w.z);
    // The spec's way round reports the push that holds the phone up: +9.8
    // upward. Read the other way round, everything is mirrored.
    const s = this.up < 0 ? -1 : 1;
    this.samples++;
    this.lastAt = this.now();
    this.onSample?.({ e: s * w.x, n: s * w.y, raw });
  }

  vote(z) { this.up = Math.max(-20, Math.min(20, this.up + (z > 0 ? 1 : -1))); }

  /** 'on' (readings coming in), 'waiting' (listening, none yet), 'denied', 'unavailable' or 'off'. */
  get state() {
    if (this.permission === 'unavailable' || this.permission === 'denied') return this.permission;
    if (!this.listening) return 'off';
    return this.now() - this.lastAt < 2.5 ? 'on' : 'waiting';
  }
}
