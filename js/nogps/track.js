// ---------------------------------------------------------------------------
// The tracker: runs the filter, reads the motion sensor, takes fixes from
// the camera contour by itself, keeps the record.
//
// It knows nothing about the page. Everything it needs from the app comes
// through `api` (see index.js for the full list), so it can be driven by a
// test as easily as by the app.
//
// Life of a session:
//   start(here)   — the known starting point (a GPS fix, or a chosen spot);
//                   GPS is set aside from now on
//   tick()        — once a second: carry the position forward with what the
//                   motion sensor felt, move the contour along when it has
//                   drifted, and take a fix when one is due
//   fix()         — match the camera contour against the terrain around the
//                   estimate, correct the position, the speed and the compass
//   stop()        — hand the position back to GPS
//
// Nothing is entered by hand: the speed and course are what the filter has
// made of the fixes and the motion sensor (filter.js says how).
// ---------------------------------------------------------------------------

import { haversine } from '../geo.js';
import { KN, NM, NOGPS } from './config.js';
import { CameraContour } from './contour.js';
import { TrackFilter } from './filter.js';
import { matchSkyline } from './match.js';
import { MotionSource, MotionWindow } from './motion.js';
import { buildCloud, cloudLatLon, cloudXY } from './terrain.js';

/** Why a fix was not taken, in words for the panel. */
export const REASONS = {
  camera: 'Fixes need the camera view, pointed at the mountains.',
  frame: 'The camera has no picture yet.',
  'no-skyline': 'No skyline in the picture: point at the mountains, clear of cloud.',
  'no-overlap': 'The picture shows no terrain to compare with.',
  'poor-fit': 'The skyline fits nowhere nearby well enough — not used.',
  ambiguous: 'Two places fit about equally well — turn to another part of the skyline.',
  'too-far': 'The best fit was too far from where the boat should be — not used.',
  busy: 'Still working on the last fix.',
  stopped: 'Tracking is off.',
};

export class NoGpsTracker {
  constructor(api, cfg = NOGPS) {
    this.api = api;
    this.cfg = cfg;
    this.filter = null;
    this.running = false;
    this.compare = false;
    this.busy = false;
    this.track = [];
    this.fixes = [];
    this.gpsTrack = [];
    this.gps = null;
    this.log = [];
    this.lastFix = null;          // { t, ok, reason, moved, sigma, ms, ... }
    this.lastTry = -Infinity;
    this.ease = null;
    this.cloud = null;
    this.listeners = new Set();
    this.window = new MotionWindow(cfg);
    this.motion = new MotionSource({
      toWorld: (v) => api.toWorld?.(v) ?? null,
      onSample: (s) => this.window.add(s),
      now: () => api.now(),
    });
    this.contour = new CameraContour(api, cfg);
    this.contour.start();
    this.unGps = api.onGps?.((g) => this.onGps(g)) ?? null;
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() {
    for (const fn of this.listeners) { try { fn(this); } catch (e) { console.warn('[nogps]', e); } }
    this.api.invalidate?.();
  }

  // ---- the session ----

  /**
   * Ask for the motion sensor. Call it from a tap (iOS shows its prompt
   * only then); without it the tracker runs on the fixes alone.
   */
  async enableMotion() {
    const p = await this.motion.permit();
    if (p === 'granted') this.motion.start();
    this.emit();
    return p;
  }

  start(at = this.api.position(), sigmaM = this.cfg.startSigmaM) {
    if (!at) return false;
    const t = this.api.now();
    this.filter = new TrackFilter({ lat: at.lat, lon: at.lon, sigmaM, t, cfg: this.cfg });
    this.origin = { lat: at.lat, lon: at.lon, t };
    this.track = [{ lat: at.lat, lon: at.lon, t }];
    this.fixes = [];
    this.gpsTrack = [];
    this.log = [];
    this.lastFix = null;
    this.lastTry = t - this.cfg.fixEveryS + 2;     // the first fix soon after the start
    this.ease = null;
    this.window.reset();
    this.viewAt = { lat: at.lat, lon: at.lon };
    this.running = true;
    this.contour.wanted = true;
    this.record({ kind: 'start', lat: at.lat, lon: at.lon, sigma: sigmaM, motion: this.motion.state });
    this.api.holdGps?.(true);
    clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), this.cfg.tickMs);
    this.tick();
    return true;
  }

  stop() {
    clearInterval(this.timer);
    this.timer = 0;
    if (this.running) this.record({ kind: 'stop' });
    this.running = false;
    this.contour.wanted = false;
    this.api.holdGps?.(false);
    this.emit();
  }

  dispose() {
    this.stop();
    this.contour.stop();
    this.motion.stop();
    this.unGps?.();
    this.listeners.clear();
  }

  setCompare(on) {
    this.compare = !!on;
    if (!on) this.gpsTrack = [];
    this.emit();
  }

  setContourVisible(on) {
    this.contour.visible = !!on;
    if (!on && !this.running) this.contour.latest = null;
    this.emit();
  }

  // ---- the shown position ----

  /** Metres (filter frame) of what is shown: the estimate, plus what is left of easing onto a fix. */
  shownXY(t = this.api.now()) {
    const p = this.filter.position;
    if (!this.ease) return p;
    const k = Math.exp(-(t - this.ease.t) / this.cfg.easeS);
    if (k < 0.01) { this.ease = null; return p; }
    return { x: p.x + this.ease.dx * k, y: p.y + this.ease.dy * k };
  }

  shown(t) {
    if (!this.filter) return null;
    const p = this.shownXY(t);
    return this.filter.toLatLon(p.x, p.y);
  }

  /** Seconds until the next fix is due: sooner while unsure or while the lines disagree. */
  fixInterval() {
    const agree = this.contour.latest?.agree;
    const settled = this.filter && this.filter.sigma() < this.cfg.restSigmaM &&
      agree && agree.shape < this.cfg.agreeDeg && Math.abs(agree.offset) < 2 * this.cfg.agreeDeg;
    return settled ? this.cfg.fixRestS : this.cfg.fixEveryS;
  }

  tick() {
    if (!this.running || !this.filter) return;
    const t = this.api.now();
    const acc = this.window.take();
    this.filter.predict(t, acc);
    const here = this.shown(t);

    const last = this.track[this.track.length - 1];
    if (!last || haversine(last.lat, last.lon, here.lat, here.lon) > 15 || t - last.t > 30) {
      this.track.push({ lat: here.lat, lon: here.lon, t });
      if (this.track.length > 4000) this.track.splice(0, this.track.length - 4000);
    }
    if (!this.lastRow || t - this.lastRow >= 5) {
      this.lastRow = t;
      const v = this.filter.velocity();
      this.record({ kind: 'track', lat: here.lat, lon: here.lon, sigma: this.filter.sigma(),
        speedKn: v.speed / KN, courseDeg: v.courseDeg, accel: acc ? { e: acc.e, n: acc.n, count: acc.count } : null,
        agree: this.contour.latest?.agree ?? null,
        gps: this.compare ? this.gps : undefined, gpsError: this.compare ? this.gpsError() : undefined });
    }

    // Move the contour along once it has drifted from where it was worked out.
    if (this.viewAt && haversine(this.viewAt.lat, this.viewAt.lon, here.lat, here.lon) > this.cfg.followViewM) {
      this.viewAt = { lat: here.lat, lon: here.lon };
      this.api.moveView?.(here.lat, here.lon);
    }

    // A fix by itself, whenever the camera sees enough skyline.
    const reading = this.contour.fresh(2) ? this.contour.latest : null;
    if (!this.busy && t - this.lastTry >= this.fixInterval() && reading && reading.frac >= this.cfg.minSkylineFrac) {
      this.pending = this.fix({ auto: true, reading }).catch((e) => console.warn('[nogps] fix', e));
    }
    this.emit();
  }

  // ---- fixes ----

  /** The terrain read around a point, reused while the boat stays near it. */
  async cloudFor(lat, lon) {
    const c = this.cloud;
    if (c && haversine(c.lat, c.lon, lat, lon) < 400 && this.api.now() - c.at < 900) return c;
    const fresh = await buildCloud(this.api.store, lat, lon, { radius: this.cfg.cloudRadiusM, azStep: this.cfg.cloudAzStepDeg });
    fresh.at = this.api.now();
    this.cloud = fresh;
    return fresh;
  }

  /**
   * Take a fix: the camera contour (the one in hand, or a fresh reading),
   * matched against the skyline from every place nearby.
   * Resolves to { ok, reason?, ... } and records the attempt either way.
   */
  async fix({ auto = false, reading = null } = {}) {
    if (!this.running || !this.filter) return this.note({ ok: false, reason: 'stopped', auto });
    if (this.busy) return { ok: false, reason: 'busy' };
    if (!this.api.camera?.()) return this.note({ ok: false, reason: 'camera', auto });
    this.busy = true;
    this.lastTry = this.api.now();
    this.emit();
    try {
      const meas = reading ?? (this.contour.fresh(1) ? this.contour.latest : await this.contour.read({ force: true }));
      if (!meas) return this.note({ ok: false, reason: 'frame', auto });
      if (meas.frac < this.cfg.minSkylineFrac) return this.note({ ok: false, reason: 'no-skyline', auto, frac: meas.frac });

      // Where the boat was when the picture was taken.
      this.filter.predict(this.api.now());
      const v0 = this.filter.velocity();
      const lag = Math.max(0, this.api.now() - meas.t);
      const est = this.filter.toLatLon(this.filter.position.x - v0.e * lag, this.filter.position.y - v0.n * lag);
      const cloud = await this.cloudFor(est.lat, est.lon);
      const at = cloudXY(cloud, est.lat, est.lon);

      const m = await matchSkyline({ cloud, meas, prior: { x: at.x, y: at.y, cov: this.filter.positionCovariance() },
        eye: this.api.eyeHeight(), cfg: this.cfg });
      if (!m.ok) return this.note({ ok: false, reason: m.reason, auto, cost: m.cost, ms: m.ms });

      // The match is where the boat was at the picture; carry it to now at
      // the speed the filter has, then fold it in.
      const ll = cloudLatLon(cloud, m.x, m.y);
      const t = this.api.now();
      const before = this.shownXY(t);
      this.filter.predict(t);
      const v = this.filter.velocity();
      const ago = Math.max(0, t - meas.t);
      const f = this.filter.toXY(ll.lat, ll.lon);
      const r = this.filter.update(f.x + v.e * ago, f.y + v.n * ago, m.cov);
      if (!r.accepted) return this.note({ ok: false, reason: 'too-far', auto, sigmas: r.sigmas, lat: ll.lat, lon: ll.lon });

      const after = this.filter.position;
      this.ease = { dx: before.x - after.x, dy: before.y - after.y, t };
      const sigmaFix = Math.sqrt(Math.max(m.cov[0][0], m.cov[1][1]));
      this.fixes.push({ lat: ll.lat, lon: ll.lon, t: meas.t, sigma: sigmaFix });
      // The fit also measured the compass error: line the contour up with it,
      // and the camera line with it.
      this.api.correctHeading?.(m.headingOffset);
      this.contour.turn(m.headingOffset);
      return this.note({ ok: true, auto, lat: ll.lat, lon: ll.lon, sigma: sigmaFix, moved: Math.hypot(this.ease.dx, this.ease.dy),
        headingOffset: m.headingOffset, cost: m.cost, inliers: m.inlierFrac, ms: m.ms, evaluated: m.evaluated });
    } finally {
      this.busy = false;
      this.emit();
    }
  }

  note(result) {
    const t = this.api.now();
    this.lastFix = { ...result, t };
    this.record({ kind: 'fix', ...result });
    this.emit();
    return this.lastFix;
  }

  // ---- GPS, as an answer key ----

  onGps(g) {
    this.gps = { lat: g.lat, lon: g.lon, accuracy: g.accuracy, t: this.api.now() };
    if (this.running && this.compare) {
      const last = this.gpsTrack[this.gpsTrack.length - 1];
      if (!last || haversine(last.lat, last.lon, g.lat, g.lon) > 10) {
        this.gpsTrack.push({ lat: g.lat, lon: g.lon, t: this.gps.t });
        if (this.gpsTrack.length > 4000) this.gpsTrack.splice(0, this.gpsTrack.length - 4000);
      }
    }
  }

  /** How far the shown position is from GPS (metres), when comparing and GPS is fresh. */
  gpsError() {
    if (!this.compare || !this.gps || !this.filter) return null;
    if (this.api.now() - this.gps.t > 30) return null;
    const p = this.shown();
    return haversine(p.lat, p.lon, this.gps.lat, this.gps.lon);
  }

  // ---- what the panel and the maps show ----

  status() {
    const t = this.api.now();
    const base = {
      compare: this.compare, lastFix: this.lastFix, cameraReady: !!this.api.camera?.(),
      motion: this.motion.state, contourOn: this.contour.visible,
      agree: this.contour.fresh() ? this.contour.latest.agree : null,
      seesSkyline: this.contour.fresh() ? this.contour.latest.frac >= this.cfg.minSkylineFrac : null,
    };
    if (!this.running || !this.filter) return { running: false, ...base };
    const here = this.shown(t);
    const okFix = [...this.fixes].pop();
    const v = this.filter.velocity();
    return {
      ...base,
      running: true, busy: this.busy, here,
      sigma: this.filter.sigma(),
      fromStart: haversine(this.origin.lat, this.origin.lon, here.lat, here.lon),
      sinceFix: okFix ? t - okFix.t : null,
      fixes: this.fixes.length,
      // Speed and course are only worth showing once fixes have pinned them
      // down to half of what was guessed at the start.
      speedKn: v.speed / KN, courseDeg: v.courseDeg, speedSigmaKn: v.sigma / KN,
      speedKnown: v.sigma < 0.5 * this.cfg.startSpeedSigma,
      nextFixIn: Math.max(0, this.fixInterval() - (t - this.lastTry)),
      gpsError: this.gpsError(),
    };
  }

  /** Everything the maps draw. */
  overlay() {
    if (!this.running || !this.filter) return null;
    return {
      here: this.shown(),
      ellipse: this.filter.ellipse(),
      origin: this.origin,
      track: this.track,
      fixes: this.fixes,
      gpsTrack: this.compare ? this.gpsTrack : [],
      gps: this.compare && this.gps ? this.gps : null,
    };
  }

  // ---- the record ----

  record(row) {
    this.log.push({ t: Math.round(this.api.now() * 10) / 10, ...row });
    if (this.log.length > 20000) this.log.splice(0, this.log.length - 20000);
  }

  /** The session as JSON: every fix, track point and motion reading (and GPS, when comparing). */
  exportLog() {
    return JSON.stringify({
      app: 'SkylineAR', part: 'track without GPS', version: 2,
      origin: this.origin, config: this.cfg, units: { t: 's', distance: 'm', speed: 'kn', accel: 'm/s²', angle: '°' },
      rows: this.log,
    }, null, 1);
  }
}

export { KN, NM };
