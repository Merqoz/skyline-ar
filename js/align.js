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

/**
 * Grab the camera frame exactly as displayed (object-fit: cover crop) into a
 * small analysis buffer. Screen space is the common frame between the drawn
 * contour and the video, so the cover-crop must be reproduced here.
 * Returns ImageData or null if the video has no frames yet.
 */
export function captureFrame(video, viewW, viewH, W = 360) {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh || !viewW || !viewH) return null;
  const H = Math.max(40, Math.round(W * viewH / viewW));
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const scale = Math.max(viewW / vw, viewH / vh);      // cover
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
