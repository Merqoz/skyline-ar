// ---------------------------------------------------------------------------
// Auto-align — the silhouette matching step.
//
// Phone compasses are 5–15° off; instead of asking the user to drag every
// time, we can measure the error directly: grab one camera frame, find the
// sky/terrain boundary per pixel column, and slide the *computed* skyline
// left/right until it best matches the *observed* one. The best shift is the
// yaw correction; the median vertical residual at that shift is the pitch
// correction.
//
// Design choices:
//  * One-shot on demand (a button), not continuous — clouds, trees and haze
//    make live matching fragile, so we match once and gate on confidence.
//  * Pure functions throughout → fully unit-testable without a browser.
//  * Small-roll assumption: a yaw change is modelled as a horizontal
//    translation of the skyline. Holding the phone tilted degrades the fit,
//    which the confidence gate then reports honestly.
// ---------------------------------------------------------------------------

import { DEG, RAD, wrap360 } from './geo.js';
import { distWeight } from './skyfinder.js';

/**
 * Grab the camera frame exactly as displayed (object-fit: cover crop) into a
 * small analysis buffer. Screen space is the common frame between the drawn
 * contour and the video, so the cover-crop must be reproduced here — and the
 * zoom (camera.js setZoom: the picture enlarged about its middle).
 * Returns ImageData or null if the video has no frames yet.
 */
let grab = null;                       // one canvas, reused: Align by itself grabs often
export function captureFrame(video, viewW, viewH, W = 360, zoom = 1) {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh || !viewW || !viewH) return null;
  const H = Math.max(40, Math.round(W * viewH / viewW));
  if (!grab) grab = document.createElement('canvas');
  const cv = grab;
  if (cv.width !== W) cv.width = W;
  if (cv.height !== H) cv.height = H;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const scale = Math.max(viewW / vw, viewH / vh) * Math.max(1, zoom);   // cover, then enlarged about the middle
  const sw = viewW / scale, sh = viewH / scale;
  ctx.drawImage(video, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, W, H);
  return ctx.getImageData(0, 0, W, H);
}

/**
 * Per-column sky/terrain boundary inside a vertical search band.
 * Scores each row by "bright-and-blue above, darker below" using a
 * luminance step plus a blue-minus-red step. Returns y per column,
 * −1 where no confident edge was found (flat cloud, fog, lens flare…).
 */
export function detectSkyline(img, band) {
  const { data, width: W, height: H } = img;
  const y0 = Math.max(4, Math.floor(band.top));
  const y1 = Math.min(H - 5, Math.ceil(band.bottom));
  const out = new Float32Array(W).fill(-1);
  if (y1 - y0 < 6) return out;

  const lum = (i) => 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  const br  = (i) => data[i + 2] - data[i];

  for (let x = 0; x < W; x++) {
    let bestScore = 0, bestY = -1;
    for (let y = y0; y <= y1; y++) {
      const up2 = ((y - 2) * W + x) * 4, up3 = ((y - 3) * W + x) * 4, up4 = ((y - 4) * W + x) * 4;
      const dn2 = ((y + 2) * W + x) * 4, dn3 = ((y + 3) * W + x) * 4, dn4 = ((y + 4) * W + x) * 4;
      const lUp = (lum(up2) + lum(up3) + lum(up4)) / 3;
      const lDn = (lum(dn2) + lum(dn3) + lum(dn4)) / 3;
      const bUp = (br(up2) + br(up3)) / 2;
      const bDn = (br(dn2) + br(dn3)) / 2;
      const score = (lUp - lDn) + 0.6 * (bUp - bDn);
      if (score > bestScore) { bestScore = score; bestY = y; }
    }
    if (bestScore >= 20) out[x] = bestY;
  }
  return out;
}

/**
 * Resample the projected skyline polyline (screen px) to one y per column of
 * the analysis buffer. Returns Float32Array with NaN where nothing projects.
 */
export function skylineColumns(pts, viewW, viewH, W) {
  const k = W / viewW;
  const out = new Float32Array(W).fill(NaN);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    if (!a || !b) continue;
    let x0 = a.x * k, ya = a.y * k, x1 = b.x * k, yb = b.y * k;
    if (x1 < x0) { [x0, x1] = [x1, x0]; [ya, yb] = [yb, ya]; }
    const c0 = Math.max(0, Math.ceil(x0));
    const c1 = Math.min(W - 1, Math.floor(x1));
    for (let c = c0; c <= c1; c++) {
      const t = x1 === x0 ? 0 : (c - x0) / (x1 - x0);
      out[c] = ya + (yb - ya) * t;
    }
  }
  return out;
}

/**
 * The drawn skyline (projectSkylinePoints, asked for `ext` columns' worth
 * more either side) as one row per column of the W-wide analysis picture,
 * from column −ext to W + ext: { y, w } for skyfinder.predicted(y, w, ext).
 * w weighs each column by how far its ridge is (distWeight): a near ridge is
 * drawn less surely — a few metres of GPS or height error turn it by a
 * degree, the terrain grid is coarse, and trees stand on it. geo: { d, az,
 * el } — each column's ridge distance (m), bearing and elevation (degrees),
 * for fitting where you stand (skyfinder.fitPoseFull); NaN where none.
 */
export function drawnRows(pts, viewW, W, ext) {
  const k = W / viewW;
  const n = W + 2 * ext;
  const y = new Float32Array(n).fill(NaN), w = new Float32Array(n);
  const gd = new Float32Array(n).fill(NaN), gaz = new Float32Array(n).fill(NaN), gel = new Float32Array(n).fill(NaN);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    if (!a || !b) continue;
    let x0 = a.x * k + ext, ya = a.y * k, da = a.dist ?? 5000, aa = a.az ?? NaN, ea = a.el ?? NaN;
    let x1 = b.x * k + ext, yb = b.y * k, db = b.dist ?? 5000, ab = b.az ?? NaN, eb = b.el ?? NaN;
    if (x1 < x0) { [x0, x1] = [x1, x0]; [ya, yb] = [yb, ya]; [da, db] = [db, da]; [aa, ab] = [ab, aa]; [ea, eb] = [eb, ea]; }
    const dAz = ((ab - aa + 540) % 360) - 180;          // the short way round, across north too
    if (x1 - x0 > W) continue;                      // a jump across the back
    const c0 = Math.max(0, Math.ceil(x0)), c1 = Math.min(n - 1, Math.floor(x1));
    for (let c = c0; c <= c1; c++) {
      const t = x1 === x0 ? 0 : (c - x0) / (x1 - x0);
      y[c] = ya + (yb - ya) * t;
      const d = da + (db - da) * t;
      w[c] = distWeight(d);                         // near hills count for little (skyfinder.js)
      gd[c] = d; gaz[c] = aa + dAz * t; gel[c] = ea + (eb - ea) * t;
    }
  }
  return { y, w, geo: { d: gd, az: gaz, el: gel } };
}

/**
 * Align by itself keeps the compass error and the tilt error as two of
 * these: an estimate that moves only on measurements that agree with it.
 *
 *   - First lock: two measurements within `agree` degrees of each other.
 *   - Then each measurement z (variance r) is weighed against the estimate
 *     (Kalman): one far outside its spread (gate σ) is set aside, not used.
 *   - Three set aside that agree with one another mean the error itself
 *     changed (the phone's compass recalibrated): start again from them.
 *   - Between measurements the estimate grows less sure (q, deg² per s),
 *     as a compass drifts.
 */
export class AlignFilter {
  constructor({ q = 0.02, gate = 3, agree = 0.8 } = {}) {
    this.q = q; this.gate = gate; this.agree = agree;
    this.reset();
  }

  /** Forget (value null), or start sure-ish of a value (after a hand drag or a snap). */
  reset(value = null, variance = 0.25) {
    this.x = value;
    this.P = value == null ? Infinity : variance;
    this.locked = value != null;
    this.pending = [];
    this.out = [];
  }

  /** dt seconds have passed. */
  predict(dt) {
    if (this.locked) this.P = Math.min(25, this.P + this.q * Math.max(0, dt));
  }

  /** A measurement: 'init' | 'wait' | 'accept' | 'reject' | 'reset'. */
  update(z, r) {
    if (!Number.isFinite(z)) return 'reject';
    r = Math.max(1e-4, r);
    const agreeing = (list) => list.length >= 2 && Math.max(...list) - Math.min(...list) <= this.agree;
    const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
    if (!this.locked) {
      this.pending.push(z);
      if (this.pending.length > 3) this.pending.shift();
      const last2 = this.pending.slice(-2);
      if (agreeing(last2)) { this.reset(mean(last2), r); return 'init'; }
      return 'wait';
    }
    const nu = z - this.x, S = this.P + r;
    if (nu * nu <= this.gate * this.gate * S) {
      const K = this.P / S;
      this.x += K * nu;
      this.P = (1 - K) * this.P;
      this.out = [];
      return 'accept';
    }
    this.out.push(z);
    if (this.out.length > 3) this.out.shift();
    if (this.out.length === 3 && agreeing(this.out)) { this.reset(mean(this.out), r); return 'reset'; }
    return 'reject';
  }

  get sigma() { return Math.sqrt(this.P); }
}

/**
 * Slide the computed skyline across the measured one and find the shift that
 * minimizes a trimmed mean of |Δy| (robust to cloud/tree outliers).
 *
 *   measured(x) ≈ computed(x − s)  ⇒  the drawn contour must move s px right
 *   ⇒ manualYaw += s / pxPerDeg  (matches the drag gesture's semantics)
 *   pitch correction = median vertical residual at the best shift.
 *
 * Costs are reported in degrees so confidence thresholds are FOV-independent.
 */
export function solveAlignment(yMeas, yComp, pxPerDeg, { maxYawDeg = 15, stepDeg = 0.2 } = {}) {
  const W = yMeas.length;
  const maxS = maxYawDeg * pxPerDeg;
  const stepS = Math.max(1, stepDeg * pxPerDeg);
  const trimPx = 4 * pxPerDeg;              // ignore residuals worse than 4°

  let best = null;
  const costs = [];

  for (let s = -maxS; s <= maxS; s += stepS) {
    const diffs = [];
    for (let x = 0; x < W; x++) {
      const ym = yMeas[x];
      if (ym < 0) continue;
      const xs = Math.round(x - s);
      if (xs < 0 || xs >= W) continue;
      const yc = yComp[xs];
      if (!Number.isFinite(yc)) continue;
      diffs.push(ym - yc);
    }
    if (diffs.length < W * 0.25) continue;

    diffs.sort((a, b) => a - b);
    const med = diffs[diffs.length >> 1];
    let acc = 0, n = 0;
    for (const d of diffs) {
      const a = Math.abs(d - med);
      if (a < trimPx) { acc += a; n++; }
    }
    if (n < W * 0.2) continue;

    const cost = acc / n / pxPerDeg;        // mean inlier residual, degrees
    costs.push(cost);
    if (!best || cost < best.cost) best = { cost, s, med, inliers: n };
  }

  if (!best) return { ok: false, reason: 'no-overlap' };

  costs.sort((a, b) => a - b);
  const medianCost = costs[costs.length >> 1];
  const distinct = best.cost < medianCost * 0.6;  // a real valley, not a flat line
  const ok = best.cost < 0.9 && distinct;

  return {
    ok,
    reason: ok ? null : (distinct ? 'noisy' : 'featureless'),
    yawDeg: best.s / pxPerDeg,
    pitchDeg: best.med / pxPerDeg,
    costDeg: best.cost,
    inlierFrac: best.inliers / W,
  };
}

// ---------------------------------------------------------------------------
// The wide search's geometry (skyfinder.js skyLine and puzzleMatch).
// ---------------------------------------------------------------------------

/**
 * A camera basis ({ f, u, r }, world x east, y north, z up) turned to look
 * dHeadingDeg further clockwise and dPitchDeg higher: what the camera would
 * be if the compass were out by dHeadingDeg and the tilt by dPitchDeg.
 */
export function turnBasis({ f, u, r }, dHeadingDeg, dPitchDeg) {
  // clockwise seen from above is a turn about the up axis by minus the angle
  const a = -dHeadingDeg * DEG, c = Math.cos(a), s = Math.sin(a);
  const rz = (v) => ({ x: c * v.x - s * v.y, y: s * v.x + c * v.y, z: v.z });
  const F = rz(f), U = rz(u), R = rz(r);
  // higher: the forward direction leans toward up, about the right axis
  const b = dPitchDeg * DEG, cb = Math.cos(b), sb = Math.sin(b);
  return {
    f: { x: F.x * cb + U.x * sb, y: F.y * cb + U.y * sb, z: F.z * cb + U.z * sb },
    u: { x: U.x * cb - F.x * sb, y: U.y * cb - F.y * sb, z: U.z * cb - F.z * sb },
    r: R,
  };
}

/**
 * Where the camera says each column of the found line lies: { az, el, tree,
 * cand } in degrees (NaN where there is no line); cand: { k, az, el }, the
 * same for each of the line's candidates (skyLine's cand). line: skyLine()'s
 * result on a picture W wide (analysis px, the same scale both ways: the view
 * is viewW × viewH CSS px); basis and focal (CSS px) as the view is drawn
 * with — the exact inverse of the renderer's projection.
 */
export function seenAngles(line, W, basis, focal, viewW, viewH) {
  const k = W / viewW;
  const { f, u, r } = basis;
  const toAngles = (ys, K) => {
    const az = new Float32Array(W * K).fill(NaN), el = new Float32Array(W * K).fill(NaN);
    for (let i = 0; i < W * K; i++) {
      const yy = ys[i];
      if (!Number.isFinite(yy)) continue;
      const X = (Math.floor(i / K) + 0.5) / k - viewW / 2, Y = viewH / 2 - yy / k;
      const dx = f.x * focal + r.x * X + u.x * Y, dy = f.y * focal + r.y * X + u.y * Y, dz = f.z * focal + r.z * X + u.z * Y;
      az[i] = wrap360(Math.atan2(dx, dy) * RAD);
      el[i] = Math.asin(dz / Math.hypot(dx, dy, dz)) * RAD;
    }
    return { az, el };
  };
  const top = toAngles(line.y, 1);
  const cand = line.cand ? { k: line.cand.k, ...toAngles(line.cand.y, line.cand.k) } : undefined;
  return { az: top.az, el: top.el, tree: line.tree, cand };
}
