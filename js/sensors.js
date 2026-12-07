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
// webkitCompassHeading. On Android we prefer `deviceorientationabsolute`.
// Either way magnetic compasses drift near metal — a manual yaw offset
// (drag to align) is always applied on top.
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
    this.alphaOffset = null; // iOS compass correction
    this.manualYaw = 0;      // user drag calibration, degrees
    this.manualPitch = 0;
    // Degrees east of true north at the observer's position. Compasses read
    // magnetic north; adding this turns the reading into a true bearing,
    // which is the frame the terrain is computed in.
    this.declination = 0;
    this._sf = null; this._su = null; // smoothed basis
    this._eventName = null;
    this._handler = (e) => this._onEvent(e);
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
  }

  stop() {
    if (this._eventName) window.removeEventListener(this._eventName, this._handler, true);
  }

  _onEvent(e) {
    if (e.alpha == null || e.beta == null || e.gamma == null) return;
    this.hasEvent = true;
    this.alpha = e.alpha; this.beta = e.beta; this.gamma = e.gamma;

    const compass = e.webkitCompassHeading;
    if (compass != null && !Number.isNaN(compass)) {
      // Solve alphaAbs = 360 − compass, track the offset with a circular
      // low-pass so magnetometer noise doesn't wobble the world.
      const target = wrap360(360 - compass);
      const off = angDiff(target, e.alpha);
      const err = this.alphaOffset == null ? Infinity : Math.abs(angDiff(off, this.alphaOffset));
      // Snap on the first fix or after a magnetometer recalibration
      // (figure-8 wave) — otherwise low-pass so magnetic noise doesn't
      // wobble the world.
      this.alphaOffset = (err > 25)
        ? off
        : this.alphaOffset + angDiff(off, this.alphaOffset) * 0.04;
      this.absolute = true;
    } else if (this._eventName === 'deviceorientationabsolute' || e.absolute === true) {
      this.alphaOffset = 0;
      this.absolute = true;
    }
  }

  /** Camera basis {f, u, r} in world coordinates, smoothed. */
  getBasis() {
    // Heading runs opposite to alpha, so a positive (easterly) declination is
    // subtracted here to rotate the world the right way round.
    const alphaUse = (this.alpha + (this.alphaOffset ?? 0) + this.manualYaw
                      - this.declination) * DEG;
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
    const alphaUse = (this.alpha + (this.alphaOffset ?? 0) + this.manualYaw - this.declination) * DEG;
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
