// ---------------------------------------------------------------------------
// The track filter: where the boat is, how fast it goes, and how sure we are.
//
// A Kalman filter over six numbers, on a flat sheet around the starting
// point (x east, y north, metres):
//
//   x,  y    the position
//   vx, vy   the velocity over the ground, m/s
//   bx, by   what the phone's motion sensor reads with nothing happening:
//            its offset, turned into the world (m/s²)
//
// Between fixes the position runs on at the velocity, and the velocity is
// changed by what the motion sensor feels, averaged over each tick — the
// sensor sees a boat speed up, slow down or turn the moment it happens. What
// it cannot see is a steady speed: a boat at a constant 8 kn and one tied up
// feel the same. So the speed itself comes from the fixes: two places a few
// seconds apart are a speed and a course, and every further fix sharpens
// them, and teaches the filter the sensor's offset as well.
//
// Without a motion sensor (a laptop, a refused permission) the same filter
// runs on the fixes alone, assuming the boat keeps its speed and course
// unless the fixes say otherwise.
//
// Pure maths: no DOM, no clocks of its own (times are passed in, in s).
// ---------------------------------------------------------------------------

import { NOGPS } from './config.js';

const DEG = Math.PI / 180;
const N = 6;

const zeros = (r, c = r) => Array.from({ length: r }, () => new Array(c).fill(0));
const eye = (n) => { const m = zeros(n); for (let i = 0; i < n; i++) m[i][i] = 1; return m; };
function mul(A, B) {
  const r = A.length, k = B.length, c = B[0].length;
  const out = zeros(r, c);
  for (let i = 0; i < r; i++) for (let j = 0; j < c; j++) {
    let acc = 0;
    for (let m = 0; m < k; m++) acc += A[i][m] * B[m][j];
    out[i][j] = acc;
  }
  return out;
}
const T = (A) => A[0].map((_, j) => A.map(row => row[j]));
const symmetrize = (P) => { for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) P[i][j] = P[j][i] = (P[i][j] + P[j][i]) / 2; return P; };

/**
 * Noise of an acceleration (variance q, m²/s⁴) held over a step of dt
 * seconds, added for one axis (position index p, velocity index v).
 */
function addAccelNoise(Q, q, dt, p, v) {
  Q[p][p] += q * dt ** 4 / 4;
  Q[p][v] += q * dt ** 3 / 2;
  Q[v][p] += q * dt ** 3 / 2;
  Q[v][v] += q * dt * dt;
}

export class TrackFilter {
  /**
   * @param {object} o
   * @param {number} o.lat, o.lon   the starting point
   * @param {number} [o.sigmaM]     how good it is (1σ, metres)
   * @param {number} [o.speedSigma] how well the speed at the start is known (1σ, m/s, either way)
   * @param {number} [o.t]          its time, seconds
   */
  constructor({ lat, lon, sigmaM = NOGPS.startSigmaM, speedSigma = NOGPS.startSpeedSigma, t = 0, cfg = NOGPS }) {
    this.cfg = cfg;
    this.lat0 = lat;
    this.lon0 = lon;
    this.kx = 111320 * Math.cos(lat * DEG);   // metres per degree of longitude here
    this.ky = 110540;                         // … and of latitude
    this.s = new Array(N).fill(0);
    this.P = zeros(N);
    this.P[0][0] = this.P[1][1] = sigmaM * sigmaM;
    this.P[2][2] = this.P[3][3] = speedSigma * speedSigma;
    this.P[4][4] = this.P[5][5] = cfg.accelBiasSigma * cfg.accelBiasSigma;
    this.t = t;
    this.sensed = false;                      // has the motion sensor ever fed it
  }

  // ---- places ----
  toXY(lat, lon) { return { x: (lon - this.lon0) * this.kx, y: (lat - this.lat0) * this.ky }; }
  toLatLon(x, y) { return { lat: this.lat0 + y / this.ky, lon: this.lon0 + x / this.kx }; }

  /**
   * Carry everything forward to time t (seconds).
   * acc: the motion sensor's mean acceleration over the step, in the world
   *      ({ e, n } m/s², and raw: true when gravity had to be taken out by
   *      us rather than by the phone), or null when there is none.
   */
  predict(t, acc = null) {
    const dt = t - this.t;
    if (!(dt > 0)) return;
    this.t = t;
    const cfg = this.cfg;
    const [x, y, vx, vy, bx, by] = this.s;
    const F = eye(N);
    F[0][2] = F[1][3] = dt;
    const Q = zeros(N);
    if (acc && Number.isFinite(acc.e) && Number.isFinite(acc.n)) {
      this.sensed = true;
      const ax = acc.e - bx, ay = acc.n - by;
      this.s = [x + vx * dt + 0.5 * ax * dt * dt, y + vy * dt + 0.5 * ay * dt * dt, vx + ax * dt, vy + ay * dt, bx, by];
      F[0][4] = F[1][5] = -0.5 * dt * dt;
      F[2][4] = F[3][5] = -dt;
      const sa = acc.raw ? cfg.accelNoiseRaw : cfg.accelNoise;
      addAccelNoise(Q, sa * sa, dt, 0, 2);
      addAccelNoise(Q, sa * sa, dt, 1, 3);
    } else {
      this.s = [x + vx * dt, y + vy * dt, vx, vy, bx, by];
      addAccelNoise(Q, cfg.manoeuvre * cfg.manoeuvre, dt, 0, 2);
      addAccelNoise(Q, cfg.manoeuvre * cfg.manoeuvre, dt, 1, 3);
    }
    const qj = cfg.jitterM * cfg.jitterM * dt;
    const qb = cfg.accelBiasWalk * cfg.accelBiasWalk * dt;
    Q[0][0] += qj; Q[1][1] += qj; Q[4][4] += qb; Q[5][5] += qb;
    const FP = mul(F, this.P);
    const P = mul(FP, T(F));
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) P[i][j] += Q[i][j];
    this.P = symmetrize(P);
  }

  /**
   * A position fix (metres, this filter's frame) with its covariance R (2×2).
   * Refused when it lies more than `gate` σ from where we expected to be —
   * a skyline that fits somewhere improbable is more likely a wrong match
   * than a boat that jumped. Returns { accepted, sigmas, moved }.
   */
  update(fx, fy, R, { gate = this.cfg.gateSigma } = {}) {
    const P = this.P;
    const S = [[P[0][0] + R[0][0], P[0][1] + R[0][1]], [P[1][0] + R[1][0], P[1][1] + R[1][1]]];
    const det = S[0][0] * S[1][1] - S[0][1] * S[1][0];
    if (!(det > 0)) return { accepted: false, sigmas: Infinity, moved: 0 };
    const Si = [[S[1][1] / det, -S[0][1] / det], [-S[1][0] / det, S[0][0] / det]];
    const v = [fx - this.s[0], fy - this.s[1]];
    const d2 = v[0] * (Si[0][0] * v[0] + Si[0][1] * v[1]) + v[1] * (Si[1][0] * v[0] + Si[1][1] * v[1]);
    const sigmas = Math.sqrt(Math.max(0, d2));
    if (gate && sigmas > gate) return { accepted: false, sigmas, moved: 0 };

    // K = P Hᵀ S⁻¹ (6×2); H picks x and y.
    const K = zeros(N, 2);
    for (let i = 0; i < N; i++) {
      K[i][0] = P[i][0] * Si[0][0] + P[i][1] * Si[1][0];
      K[i][1] = P[i][0] * Si[0][1] + P[i][1] * Si[1][1];
    }
    const before = [this.s[0], this.s[1]];
    for (let i = 0; i < N; i++) this.s[i] += K[i][0] * v[0] + K[i][1] * v[1];

    // Joseph form: P ← (I − K H) P (I − K H)ᵀ + K R Kᵀ — stays symmetric and positive.
    const A = eye(N);
    for (let i = 0; i < N; i++) { A[i][0] -= K[i][0]; A[i][1] -= K[i][1]; }
    const NP = mul(mul(A, P), T(A));
    const KRKt = mul(mul(K, R), T(K));
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) NP[i][j] += KRKt[i][j];
    this.P = symmetrize(NP);
    return { accepted: true, sigmas, moved: Math.hypot(this.s[0] - before[0], this.s[1] - before[1]) };
  }

  // ---- what we know ----
  get position() { return { x: this.s[0], y: this.s[1] }; }
  latLon() { return this.toLatLon(this.s[0], this.s[1]); }
  positionCovariance() { return [[this.P[0][0], this.P[0][1]], [this.P[1][0], this.P[1][1]]]; }

  /** The 1σ ellipse of the position: semi-axes a ≥ b (m), a's direction in ° from north. */
  ellipse() {
    const [[a, b], [, d]] = this.positionCovariance();
    const tr = a + d, det = a * d - b * b;
    const disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
    const l1 = tr / 2 + disc, l2 = Math.max(0, tr / 2 - disc);
    // eigenvector of l1: (b, l1 − a) in (x east, y north)
    let ex = b, ey = l1 - a;
    if (Math.abs(ex) + Math.abs(ey) < 1e-12) { ex = a >= d ? 1 : 0; ey = a >= d ? 0 : 1; }
    const angle = ((Math.atan2(ex, ey) / DEG) + 360) % 180;
    return { a: Math.sqrt(l1), b: Math.sqrt(l2), angle };
  }

  /** One number for "how sure": the longer semi-axis of the 1σ ellipse, metres. */
  sigma() { return this.ellipse().a; }

  /**
   * Velocity over the ground: m/s east and north, speed, course (° true),
   * and how sure the speed is (1σ, m/s, the larger of the two axes).
   */
  velocity() {
    const [, , vx, vy] = this.s;
    return {
      e: vx, n: vy, speed: Math.hypot(vx, vy),
      courseDeg: ((Math.atan2(vx, vy) / DEG) + 360) % 360,
      sigma: Math.sqrt(Math.max(this.P[2][2], this.P[3][3])),
    };
  }

  /** What the motion sensor is reckoned to read with nothing happening (m/s², world). */
  bias() {
    return { e: this.s[4], n: this.s[5], sigma: Math.sqrt(Math.max(this.P[4][4], this.P[5][5])) };
  }
}
