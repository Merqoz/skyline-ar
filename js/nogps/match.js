// ---------------------------------------------------------------------------
// Finding the place whose skyline fits the measured one.
//
// For each candidate position: work out its skyline from the terrain cloud,
// then lay the measured skyline over it. Three things about the phone are
// not trusted and are solved for each candidate on its own:
//   * heading — the compass can be 15° off: try every shift within that;
//   * pitch   — a constant offset up or down;
//   * roll    — a slight tilt, which shows as a slope across the picture.
// So what decides the position is the *shape* of the skyline — how near
// ridges and far ones line up against each other — not where the phone
// believes it is pointing. That is what makes it work from a rolling boat.
//
// The search goes from coarse to fine: a grid over the whole search area,
// then finer grids around the best few. The answer comes with how sure it
// is: a covariance from how quickly the fit worsens around the best place,
// and a refusal when a second, separate place fits nearly as well.
// ---------------------------------------------------------------------------

import { NOGPS } from './config.js';
import { groundAt, skylineFrom, thinCloud } from './terrain.js';

const DEG = Math.PI / 180;
const defaultBreathe = () => new Promise((r) => setTimeout(r, 0));

/** Value of a skyline (bins of binDeg from az0) at azimuth az, interpolated; NaN outside or empty. */
function predAt(pred, az0, binDeg, az) {
  let p = ((az - az0) % 360 + 360) % 360 / binDeg - 0.5;
  if (p < 0) p = 0;
  const i = Math.floor(p);
  if (i >= pred.length - 1) return pred[pred.length - 1];
  const t = p - i, a = pred[i], b = pred[i + 1];
  if (Number.isNaN(a)) return t > 0.5 ? b : NaN;
  if (Number.isNaN(b)) return t < 0.5 ? a : NaN;
  return a + (b - a) * t;
}

/**
 * How well a predicted skyline fits the measured one at heading shift dh:
 * residuals r = measured − predicted, a robust straight-line fit r ≈ a + b·s
 * across the picture (a: pitch offset, b: roll), and the mean of the
 * leftover misfit with each point's share capped at `cap` (so a cloud or a
 * tree spoils one column, not the answer).
 */
const scratch = { r: new Float32Array(0), ok: new Uint8Array(0), v: new Float32Array(0) };
function buffers(n) {
  if (scratch.r.length < n) {
    scratch.r = new Float32Array(n); scratch.ok = new Uint8Array(n); scratch.v = new Float32Array(n);
  }
  return scratch;
}

export function fitAt(pred, az0, binDeg, meas, dh, { cap = 1, rollSpanDeg = NOGPS.rollSpanDeg, every = 1 } = {}) {
  const n = meas.n;
  const { r, ok, v } = buffers(n);
  const s = meas.s;
  let m = 0, total = 0;
  for (let i = 0; i < n; i += every) {
    total++;
    ok[i] = 0;
    const p = predAt(pred, az0, binDeg, meas.az[i] + dh);
    if (p !== p) continue;                      // NaN
    r[i] = meas.el[i] - p;
    ok[i] = 1;
    v[m++] = r[i];
  }
  if (m < Math.max(8, total * 0.4)) return null;

  // a from the median, then two rounds of least squares on the inliers.
  const vals = v.subarray(0, m).sort();
  let a = vals[m >> 1], b = 0;
  const bMax = Math.tan(rollSpanDeg * DEG);
  for (const tol of [2, 0.8]) {
    let sw = 0, ss = 0, sr = 0, sss = 0, ssr = 0;
    for (let i = 0; i < n; i += every) {
      if (!ok[i]) continue;
      if (Math.abs(r[i] - a - b * s[i]) > tol) continue;
      sw++; ss += s[i]; sr += r[i]; sss += s[i] * s[i]; ssr += s[i] * r[i];
    }
    if (sw < 6) break;
    const den = sw * sss - ss * ss;
    b = den > 1e-9 ? (sw * ssr - ss * sr) / den : 0;
    b = Math.max(-bMax, Math.min(bMax, b));
    a = (sr - b * ss) / sw;
  }
  let acc = 0, inl = 0;
  for (let i = 0; i < n; i += every) {
    if (!ok[i]) { acc += cap; continue; }
    const e = Math.abs(r[i] - a - b * s[i]);
    acc += Math.min(e, cap);
    if (e < 0.6 * cap) inl++;
  }
  return { cost: acc / total, pitch: a, roll: Math.atan(b) / DEG, inlierFrac: inl / total, dh };
}

/**
 * Best heading shift within ±span: a coarse sweep on every other column,
 * then a fine one on all of them around the two best.
 */
export function bestShift(pred, az0, binDeg, meas, spanDeg) {
  const coarse = Math.max(binDeg, 0.6);
  const top = [];
  for (let dh = -spanDeg; dh <= spanDeg + 1e-9; dh += coarse) {
    const f = fitAt(pred, az0, binDeg, meas, dh, { every: 2 });
    if (!f) continue;
    top.push(f);
  }
  if (!top.length) return null;
  top.sort((p, q) => p.cost - q.cost);
  let best = null;
  for (const c of top.slice(0, 2)) {
    for (let dh = c.dh - coarse; dh <= c.dh + coarse + 1e-9; dh += binDeg / 2) {
      if (Math.abs(dh) > spanDeg + coarse) continue;
      const f = fitAt(pred, az0, binDeg, meas, dh);
      if (f && (!best || f.cost < best.cost)) best = f;
    }
  }
  return best;
}

/**
 * Search for the position on the cloud's sheet whose skyline fits `meas`.
 *
 * prior:  { x, y, cov (2×2 m²) } — where dead reckoning says we are
 * eye:    metres above the ground (or the water) for the camera
 * Returns { ok, reason, x, y, cov, headingOffset, pitchOffset, roll, cost,
 *           inlierFrac, runnerUp, radius, evaluated, ms }.
 *   headingOffset: degrees to add to the phone's heading to get the true one
 *   pitchOffset:   degrees the phone's picture sits above the truth (measured − predicted)
 */
export async function matchSkyline({ cloud, meas, prior, eye = 2, cfg = NOGPS, breathe = defaultBreathe }) {
  const now = () => (globalThis.performance?.now?.() ?? Date.now());
  const t0 = now();
  // A fix takes a phone a few seconds: let the view keep drawing meanwhile.
  let lastBreath = t0;
  const pause = async () => {
    if (breathe && now() - lastBreath > 14) { await breathe(); lastBreath = now(); }
  };
  if (!meas || meas.n < 8) return { ok: false, reason: 'no-skyline', evaluated: 0, ms: 0 };

  // The window of azimuths to predict: everything the picture shows, plus
  // the compass's slack either side.
  let lo = Infinity, hi = -Infinity;
  const ref = meas.az[0];
  for (let i = 0; i < meas.n; i++) {
    const d = ((meas.az[i] - ref + 540) % 360) - 180;
    lo = Math.min(lo, d); hi = Math.max(hi, d);
  }
  const binDeg = cfg.binDeg;
  const az0 = ref + lo - cfg.headingSpanDeg - 2;
  const nBins = Math.ceil((hi - lo + 2 * cfg.headingSpanDeg + 4) / binDeg) + 2;

  const [[c00, c01], [, c11]] = prior.cov;
  const tr = c00 + c11, det = c00 * c11 - c01 * c01;
  const sMax = Math.sqrt(tr / 2 + Math.sqrt(Math.max(0, tr * tr / 4 - det)));
  const radius = Math.min(cfg.searchMaxM, Math.max(cfg.searchMinM, cfg.searchSigma * sMax));

  const seen = new Map();
  const all = [];
  const pred = new Float32Array(nBins);
  const evalAt = (x, y, from = cloud) => {
    const key = `${Math.round(x)},${Math.round(y)}`;
    if (seen.has(key)) return seen.get(key);
    const h = groundAt(cloud, x, y) + eye;
    skylineFrom(from, x, y, h, az0, nBins, binDeg, pred);
    const f = bestShift(pred, az0, binDeg, meas, cfg.headingSpanDeg);
    const c = f ? { x, y, ...f } : { x, y, cost: Infinity };
    if (from === cloud) seen.set(key, c);
    all.push(c);
    return c;
  };

  // Level 0: the whole area, through a thinned copy of the terrain.
  const thin = thinCloud(cloud, 2, 2);
  const g0 = radius / 5;
  const coarse = [];
  for (let i = -5; i <= 5; i++) for (let j = -5; j <= 5; j++) {
    if (i * i + j * j > 26) continue;
    coarse.push(evalAt(prior.x + i * g0, prior.y + j * g0, thin));
    await pause();
  }
  // The coarse scores only choose where to look closer; they are not kept.
  // The best few separate places, each looked at more closely.
  const ranked = coarse.filter(c => Number.isFinite(c.cost)).sort((a, b) => a.cost - b.cost);
  const seeds = [];
  for (const c of ranked) {
    if (seeds.every(s => Math.hypot(s.x - c.x, s.y - c.y) > 1.5 * g0)) seeds.push(c);
    if (seeds.length >= 3) break;
  }
  if (!seeds.length) return { ok: false, reason: 'no-overlap', evaluated: all.length, ms: 0, radius };
  const refine = async (c, g) => {
    for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) { evalAt(c.x + i * g, c.y + j * g); await pause(); }
  };
  all.length = 0;
  for (const s of seeds) { evalAt(s.x, s.y); await refine(s, g0 / 2.5); }
  let best = all.reduce((a, b) => (b.cost < a.cost ? b : a));
  let g = g0 / 2.5;
  while (g > 6) {
    g /= 2.5;
    await refine(best, g);
    best = all.reduce((a, b) => (b.cost < a.cost ? b : a));
  }

  // How sure: the spread of the places that fit nearly as well …
  const tau = Math.max(0.03, best.cost * 0.15);
  let sw = 0, mx = 0, my = 0;
  for (const c of all) {
    if (!Number.isFinite(c.cost)) continue;
    const w = Math.exp(-(c.cost - best.cost) / tau);
    sw += w; mx += w * c.x; my += w * c.y;
  }
  mx /= sw; my /= sw;
  let vxx = 0, vxy = 0, vyy = 0;
  for (const c of all) {
    if (!Number.isFinite(c.cost)) continue;
    const w = Math.exp(-(c.cost - best.cost) / tau);
    const dx = c.x - best.x, dy = c.y - best.y;
    vxx += w * dx * dx; vxy += w * dx * dy; vyy += w * dy * dy;
  }
  const floor = cfg.fixSigmaMinM * cfg.fixSigmaMinM;
  const cov = [[vxx / sw + floor, vxy / sw], [vxy / sw, vyy / sw + floor]];

  // … and whether a second, separate place fits nearly as well.
  const sep = Math.max(2 * g0, 80);
  let runnerUp = Infinity;
  for (const c of all) {
    if (Math.hypot(c.x - best.x, c.y - best.y) > sep && c.cost < runnerUp) runnerUp = c.cost;
  }
  const ratio = runnerUp / Math.max(1e-6, best.cost);

  const out = {
    x: best.x, y: best.y, cov,
    headingOffset: best.dh, pitchOffset: best.pitch, roll: best.roll,
    cost: best.cost, inlierFrac: best.inlierFrac, runnerUp: ratio,
    radius, evaluated: all.length,
    ms: Math.round(now() - t0),
  };
  if (best.cost > cfg.maxCostDeg) return { ok: false, reason: 'poor-fit', ...out };
  if (best.inlierFrac < cfg.minInlierFrac) return { ok: false, reason: 'poor-fit', ...out };
  if (ratio < cfg.ambiguityRatio) return { ok: false, reason: 'ambiguous', ...out };
  return { ok: true, ...out };
}
