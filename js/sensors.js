// ---------------------------------------------------------------------------
// Sensors.
//
// The renderer wants one thing: an orthonormal camera basis in world space
// (world = X east, Y north, Z up):
//   f — forward (where the back camera looks)
//   u — up along the screen
//   r — right along the screen
//
// We build it from DeviceOrientation Euler angles via the W3C rotation
// matrix R = Rz(α)·Rx(β)·Ry(γ), which maps device coordinates to world
// coordinates. The back camera looks along device −Z, so f = R·(0,0,−1).
// Screen rotation only affects u/r (−Z is invariant under Rz), which we
// handle by expressing "screen up" in device coordinates first.
//
// Compass reality check: on iOS, alpha has an arbitrary zero, so we
// continuously solve for the offset that makes it agree with
// webkitCompassHeading (compassOffset, below). That is the very heading the
// iPhone's Compass app shows: WebKit passes on Core Location's
// CLHeading.magneticHeading (and its headingAccuracy as
// webkitCompassAccuracy), while alpha comes from Core Motion's gyroscope
// alone (CMAttitudeReferenceFrameXArbitraryZVertical) — smooth, but with its
// own slow drift. On Android we prefer `deviceorientationabsolute`. Either
// way magnetic compasses can be pulled near metal — a manual yaw offset
// (drag to align) is always applied on top.
//
// Following the compass (followCompass, the app's default — Settings →
// Camera and compass → Follow the phone's compass): the compass leads all
// the time, as in the Compass app; the gyroscope only carries the view
// between its readings. Nothing is held, so nothing drifts.
//
// Known markers (with followCompass off). Beside a car or a crash barrier the compass is out by a
// different amount in every direction, so a drag that lines the view up
// facing north-west is wrong again facing south-east. Once the drawn world
// has been put on the real one — a drag, or Align sure of a match — that
// moment is kept as a marker and the view is held: from then on turning
// follows the phone's gyroscope, which no magnet can pull, and the compass
// waits. On iOS alpha is the gyroscope's own reckoning already (the compass
// comes separately), so holding just stops the compass moving the offset;
// on Android the gyroscope-only stream (`deviceorientation`, relative) is
// read beside the absolute one for this. The hold lets go on Reset, after a
// gap in the readings (the phone may have restarted its reckoning), or when
// the newest marker is half an hour old (the gyroscope drifts slowly).
// ---------------------------------------------------------------------------

import { DEG, angDiff, dirFromAzEl, headingFromBasis, pitchFromBasis, wrap360 } from './geo.js';

// ----- small vector kit -----------------------------------------------------
const v3 = (x, y, z) => ({ x, y, z });
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a, b) => v3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const scale = (a, s) => v3(a.x * s, a.y * s, a.z * s);
const sub = (a, b) => v3(a.x - b.x, a.y - b.y, a.z - b.z);
const add = (a, b) => v3(a.x + b.x, a.y + b.y, a.z + b.z);
function norm(a) {
  const l = Math.hypot(a.x, a.y, a.z) || 1;
  return v3(a.x / l, a.y / l, a.z / l);
}
function slerpish(a, b, t) { return norm(add(scale(a, 1 - t), scale(b, t))); }

/** Rodrigues rotation of v around unit axis k by angle rad. */
function rotateAround(v, k, rad) {
  const c = Math.cos(rad), s = Math.sin(rad);
  return add(add(scale(v, c), scale(cross(k, v), s)), scale(k, dot(k, v) * (1 - c)));
}

/** W3C deviceorientation rotation matrix (device → world). Angles in rad. */
function eulerToMat(alpha, beta, gamma) {
  const cA = Math.cos(alpha), sA = Math.sin(alpha);
  const cB = Math.cos(beta),  sB = Math.sin(beta);
  const cG = Math.cos(gamma), sG = Math.sin(gamma);
  return [
    [cA * cG - sA * sB * sG, -sA * cB, cA * sG + sA * sB * cG],
    [sA * cG + cA * sB * sG,  cA * cB, sA * sG - cA * sB * cG],
    [-cB * sG,                sB,      cB * cG],
  ];
}
const matVec = (m, v) => v3(
  m[0][0] * v.x + m[0][1] * v.y + m[0][2] * v.z,
  m[1][0] * v.x + m[1][1] * v.y + m[1][2] * v.z,
  m[2][0] * v.x + m[2][1] * v.y + m[2][2] * v.z,
);

/** Compass heading (degrees, clockwise from north) of a world vector's horizontal part. */
const headingOf = (v) => wrap360(Math.atan2(v.x, v.y) / DEG);

// ----- the iOS compass ----------------------------------------------------------
//
// iOS gives alpha from an arbitrary zero, and the compass separately:
// webkitCompassHeading, the heading of the phone's TOP EDGE. Held upright
// to look through the camera, that edge points almost straight up — and as
// the camera tips from below the horizon to above it, the edge passes the
// vertical and its heading swaps to the opposite side, while the camera
// turns only a degree or two. Taking the compass for the camera's heading
// (alpha = 360 − compass, as the spec's flat-phone example has it) then
// turns the whole world round by 180° at the horizon.
//
// So the offset is solved from the edge the compass actually measures: the
// heading of the top edge in alpha's own frame (from all three angles, so
// whichever of the equivalent Euler forms the browser reports, it is the
// same edge) minus the compass. Looking below the horizon that is beyond
// doubt — the top edge and the camera lean the same way. Elsewhere two
// things are kept from it:
//   - within a few degrees of upright the compass (from the phone's own
//     motion fusion) and alpha may pass the vertical a moment apart, and
//     some iPhones may give the camera's heading while the phone stands
//     upright; so there, and whenever the camera looks above the horizon,
//     an answer 180° from the offset in hand is that same offset seen from
//     the other side, not a new one;
//   - a real change (the compass recalibrated after a figure-8) must hold
//     for a moment before the offset jumps to it — for longer where one
//     reading is easily wrong.
// The nearer upright, the less one reading moves the offset: the edge's
// heading hangs on a sliver of its length there.
const STEEP_HZ = 0.5;          // top edge within 30° of vertical: trusted less the steeper it stands
const NEAR_HZ = 0.1;           // within 6° of vertical: which side it leans is in doubt
const DEAD_HZ = 0.05;          // within 3° of vertical: it says nothing
const SNAP_AFTER = 8;          // readings in a row that disagree before the offset jumps (about 0.15 s)…
const SNAP_AFTER_TOUCHY = 60;  // …and near upright or looking up (about a second)
const SNAP_DEG = 25;

const HOLD_GAP_MS = 2500;          // no reading for this long: let go (the reckoning may have restarted)
const HOLD_MAX_MS = 30 * 60e3;     // the newest marker this old: let go (the gyroscope drifts)
const REL_FRESH_MS = 600;          // a gyroscope-only reading this recent is current
const MARKERS_KEPT = 12;

/**
 * One compass reading folded into the offset (`state`: { offset, miss }).
 * alpha, beta, gamma in degrees as the event gives them; compass as
 * webkitCompassHeading. Returns the new offset, or the old one when the
 * reading says nothing.
 */
export function compassOffset(state, alpha, beta, gamma, compass) {
  const M = eulerToMat(alpha * DEG, beta * DEG, gamma * DEG);
  const top = matVec(M, v3(0, 1, 0));
  const hz = Math.hypot(top.x, top.y);                 // how far the top edge leans: 0 upright, 1 flat
  const camUp = matVec(M, v3(0, 0, -1)).z > 0;         // the camera looks above the horizon
  if (hz < DEAD_HZ && state.offset != null) return state.offset;
  let off = angDiff(headingOf(top), compass);
  if (state.offset == null) {
    state.offset = off;
    state.miss = 0;
    return off;
  }
  let err = angDiff(off, state.offset);
  const touchy = hz < NEAR_HZ || camUp;
  if (touchy && Math.abs(err) > 90) {
    off = wrap360(off + 180);                           // the same offset, from the other side of upright
    err = angDiff(off, state.offset);
  }
  if (Math.abs(err) > SNAP_DEG) {
    // A big change counts only once it holds — for longer where one reading is easily wrong.
    state.miss = (state.miss ?? 0) + 1;
    if (state.miss >= (touchy ? SNAP_AFTER_TOUCHY : SNAP_AFTER)) {
      state.offset = off;
      state.miss = 0;
    }
    return state.offset;
  }
  state.miss = 0;
  const trust = Math.min(1, hz / STEEP_HZ);
  state.offset = wrap360(state.offset + err * 0.04 * trust * trust);
  return state.offset;
}

export function screenAngleDeg() {
  if (screen.orientation && typeof screen.orientation.angle === 'number') {
    return screen.orientation.angle;
  }
  return typeof window.orientation === 'number' ? window.orientation : 0;
}

// ----- AR orientation --------------------------------------------------------
export class OrientationTracker {
  constructor() {
    this.hasEvent = false;   // any reading at all
    this.absolute = false;   // heading trusted (compass-backed)
    this.alpha = 0; this.beta = 0; this.gamma = 0;
    this.alphaOffset = null; // iOS compass correction (compassOffset)
    this._compass = { offset: null, miss: 0 };
    this.manualYaw = 0;      // user drag calibration, degrees
    this.manualPitch = 0;
    // true: never held — the compass leads all the time, as in the iPhone's Compass app (no gyroscope drift);
    // markers are still noted. The app sets it from Settings (on by default).
    this.followCompass = false;
    this.compassRaw = null;      // the latest webkitCompassHeading (degrees from magnetic north, the top edge's)
    this.compassAccuracy = null; // and how far off iOS says it may be (degrees; −1: no good), as the Compass app has them
    // Degrees east of true north at the observer's position. Compasses read
    // magnetic north; adding this turns the reading into a true bearing,
    // which is the frame the terrain is computed in.
    this.declination = 0;
    this._sf = null; this._su = null; // smoothed basis
    this._eventName = null;
    this._handler = (e) => this._onEvent(e);
    // known markers and the hold (see the top of this file)
    this.markers = [];       // [{ src: 'hand' | 'align' | 'auto', at, heading }]
    this.held = false;
    this.releasedBecause = null;
    this._heldOffset = 0;    // the held view's alpha = its base reading + this
    this._heldBase = 'main'; // which reading the hold turns with: 'main', or 'rel' (Android's gyroscope-only stream)
    this._rel = null;        // the latest gyroscope-only reading { alpha, at } (Android)
    this._lastAt = null;     // when the latest reading came
    this._relHandler = (e) => this._onRelative(e);
  }

  /** Must be called from a user gesture on iOS ≥ 13. */
  async requestPermission() {
    if (typeof DeviceOrientationEvent !== 'undefined' &&
        typeof DeviceOrientationEvent.requestPermission === 'function') {
      const res = await DeviceOrientationEvent.requestPermission();
      if (res !== 'granted') throw new Error('Motion & orientation permission was denied.');
    }
  }

  start() {
    this._eventName = ('ondeviceorientationabsolute' in window)
      ? 'deviceorientationabsolute' : 'deviceorientation';
    window.addEventListener(this._eventName, this._handler, true);
    // Android: the gyroscope-only stream too, which no magnet pulls — for holding
    if (this._eventName === 'deviceorientationabsolute') window.addEventListener('deviceorientation', this._relHandler, true);
  }

  stop() {
    if (this._eventName) window.removeEventListener(this._eventName, this._handler, true);
    window.removeEventListener('deviceorientation', this._relHandler, true);
  }

  _now() { return globalThis.performance?.now?.() ?? Date.now(); }

  _onRelative(e) {
    if (e.alpha == null || e.absolute === true) return;   // an absolute reading here is no use for holding
    this._rel = { alpha: e.alpha, at: this._now() };
  }

  _onEvent(e) {
    if (e.alpha == null || e.beta == null || e.gamma == null) return;
    const now = this._now();
    if (this.held) {
      const newest = this.markers[this.markers.length - 1];
      const relGone = this._heldBase === 'rel' && (!this._rel || now - this._rel.at > HOLD_GAP_MS);
      if ((this._lastAt != null && now - this._lastAt > HOLD_GAP_MS) || relGone) this.release('gap');
      else if (newest && now - newest.at > HOLD_MAX_MS) this.release('old');
    }
    this._lastAt = now;
    this.hasEvent = true;
    this.alpha = e.alpha; this.beta = e.beta; this.gamma = e.gamma;

    const compass = e.webkitCompassHeading;
    if (compass != null && !Number.isNaN(compass)) {
      this.compassRaw = compass;
      this.compassAccuracy = e.webkitCompassAccuracy ?? null;
      // A reading iOS itself marks as no good (accuracy −1) is passed over.
      if (e.webkitCompassAccuracy == null || e.webkitCompassAccuracy >= 0) {
        // the compass keeps its own count; while held it does not move the view
        const off = compassOffset(this._compass, e.alpha, e.beta, e.gamma, compass);
        if (!this.held || this.alphaOffset == null) this.alphaOffset = off;
        this.absolute = true;
      }
    } else if (this._eventName === 'deviceorientationabsolute' || e.absolute === true) {
      this.alphaOffset = 0;
      this.absolute = true;
    }
  }

  /** The alpha the view is drawn with (before the hand's correction and declination). */
  _alphaView() {
    if (this.held) {
      const base = this._heldBase === 'rel' && this._rel ? this._rel.alpha : this.alpha;
      return base + this._heldOffset;
    }
    return this.alpha + (this.alphaOffset ?? 0);
  }

  /**
   * Keep where the view stands now: from here, turning follows the
   * gyroscope, and the compass waits. Not while following the compass.
   */
  hold() {
    if (this.followCompass) return;
    const view = this._alphaView();
    const relFresh = !!this._rel && this._now() - this._rel.at < REL_FRESH_MS;
    this._heldBase = relFresh ? 'rel' : 'main';
    this._heldOffset = view - (relFresh ? this._rel.alpha : this.alpha);
    this.held = true;
    this.releasedBecause = null;
  }

  /**
   * A known marker: the drawn world was just put on the real one — by hand
   * ('hand'), by the Align button ('align') or by Align by itself ('auto').
   * Holds the view if it was not held (unless following the compass).
   * Returns how many markers there are.
   */
  addMarker(src, heading = null) {
    if (!this.hasEvent) return 0;
    this.markers.push({ src, at: this._now(), heading });
    if (this.markers.length > MARKERS_KEPT) this.markers.shift();
    if (!this.held) this.hold();
    return this.markers.length;
  }

  /** Let go: the compass leads again (Reset, a gap in the readings, or old markers). */
  release(reason = 'reset') {
    this.held = false;
    this.markers = [];
    this.releasedBecause = reason;
  }

  /** Follow the compass all the time (true), or hold to markers (false). Turned on while held: let go. */
  setFollowCompass(on) {
    this.followCompass = !!on;
    if (this.followCompass && this.held) this.release('compass');
  }

  /**
   * How far (degrees, clockwise) the compass alone would turn the view from
   * where it is held — beside metal, the compass's own error. Null when not
   * held.
   */
  compassDisagreement() {
    // iOS: the compass's own offset; Android: the absolute stream is the compass
    const off = this._compass.offset ?? (this.absolute ? 0 : null);
    if (!this.held || off == null) return null;
    return angDiff(this._alphaView(), this.alpha + off);   // headings run opposite to alpha
  }

  /**
   * Camera basis {f, u, r} in world coordinates, smoothed — or, with smooth
   * false, as the latest reading and the corrections have it now, leaving the
   * smoothing alone (Align measures against that: right after a jump — Reset,
   * a correction — the smoothed one is still on its way, a few frames behind).
   */
  getBasis({ smooth = true } = {}) {
    // Heading runs opposite to alpha, so a positive (easterly) declination is
    // subtracted here to rotate the world the right way round.
    const alphaUse = (this._alphaView() + this.manualYaw - this.declination) * DEG;
    const M = eulerToMat(alphaUse, this.beta * DEG, this.gamma * DEG);

    let f = matVec(M, v3(0, 0, -1));

    // "Up along the screen" expressed in device axes, then into the world.
    const a = screenAngleDeg() * DEG;
    let u = matVec(M, v3(-Math.sin(a), Math.cos(a), 0));

    if (this.manualPitch !== 0) {
      const r0 = norm(cross(f, u));
      f = rotateAround(f, r0, this.manualPitch * DEG);
      u = rotateAround(u, r0, this.manualPitch * DEG);
    }

    if (!smooth) {
      const F0 = norm(f), U0 = norm(sub(u, scale(F0, dot(u, F0))));
      return { f: F0, u: U0, r: cross(F0, U0) };
    }

    // Exponential smoothing with a snap for fast turns.
    if (this._sf && dot(this._sf, f) > 0.9) {
      this._sf = slerpish(this._sf, f, 0.3);
      this._su = slerpish(this._su, u, 0.3);
    } else {
      this._sf = f; this._su = u;
    }

    // Re-orthonormalize.
    const F = norm(this._sf);
    const U = norm(sub(this._su, scale(F, dot(this._su, F))));
    const R = cross(F, U);
    return { f: F, u: U, r: R };
  }

  /**
   * Where the camera points (f) and which way is up the screen (u), straight
   * from the latest reading: no smoothing, no corrections, and no effect on
   * the smoothing getBasis keeps — for telling whether the phone is held still.
   */
  rawDirections() {
    const M = eulerToMat(this._alphaView() * DEG, this.beta * DEG, this.gamma * DEG);
    const a = screenAngleDeg() * DEG;
    return { f: matVec(M, v3(0, 0, -1)), u: matVec(M, v3(-Math.sin(a), Math.cos(a), 0)) };
  }

  headingPitch() {
    const { f, u } = this.getBasis();
    return { heading: headingFromBasis(f, u), pitch: pitchFromBasis(f) };
  }

  /**
   * A vector in the phone's own axes (x right, y up the screen as held
   * upright, z out of the glass — the axes devicemotion reports in) turned
   * into the world (x east, y north, z up), with the same corrections the
   * view is drawn with. Null before the first orientation reading.
   */
  toWorld(v) {
    if (!this.hasEvent) return null;
    const alphaUse = (this._alphaView() + this.manualYaw - this.declination) * DEG;
    return matVec(eulerToMat(alphaUse, this.beta * DEG, this.gamma * DEG), v);
  }
}

// ----- Virtual (no sensors) look controller ----------------------------------
export class VirtualOrientation {
  constructor() { this.heading = 0; this.pitch = 2; }
  getBasis() {
    const f = dirFromAzEl(this.heading, this.pitch);
    const up = v3(0, 0, 1);
    const u = norm(sub(up, scale(f, dot(up, f))));
    return { f, u, r: cross(f, u) };
  }
  headingPitch() { return { heading: wrap360(this.heading), pitch: this.pitch }; }
}

// ----- GPS -------------------------------------------------------------------
export class LocationTracker {
  constructor() { this.watchId = null; }

  getOnce(timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      if (!('geolocation' in navigator)) return reject(new Error('No geolocation on this device.'));
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve(pos),
        (err) => reject(new Error(gpsError(err))),
        { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 20000 },
      );
    });
  }

  watch(cb) {
    if (!('geolocation' in navigator)) return;
    this.watchId = navigator.geolocation.watchPosition(
      cb, () => {}, { enableHighAccuracy: true, maximumAge: 5000 },
    );
  }

  stop() {
    if (this.watchId != null) navigator.geolocation.clearWatch(this.watchId);
    this.watchId = null;
  }
}

function gpsError(err) {
  switch (err.code) {
    case 1: return 'Location permission denied. Enter coordinates manually instead.';
    case 2: return 'Position unavailable — no GPS fix. Try outdoors, or enter coordinates.';
    case 3: return 'GPS timed out. Try again outdoors, or enter coordinates.';
    default: return 'Location error.';
  }
}
