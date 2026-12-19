// ---------------------------------------------------------------------------
// Finding the real skyline in a camera picture, and how far the drawn one is
// off: the matching step behind Align and Align by itself.
//
// What the field has learnt about this (silhouette matching against a terrain
// model; skylines traced as one path by dynamic programming; edges sorted by
// several clues rather than one) and how it is done here:
//
//   1. Look only where the skyline can be. The terrain model draws it; the
//      compass and the tilt can only be so far off. Clouds higher up are
//      never considered at all.
//   2. Score every place in that band for "sky above, land below" from
//      several clues at once: a change of brightness or colour across it;
//      how sharp it is (a ridge is sharp, a cloud's edge soft); which way it
//      goes (the sky is usually the lighter); smooth above, textured below.
//   3. Match the whole drawn skyline against those scores, for every turn
//      and tilt the error allows: one cloud or one tree cannot outvote the
//      shape of the mountains.
//   4. Near that match, trace the skyline as one connected line that follows
//      the drawn shape (dynamic programming), and fit turn, tilt and roll to
//      it, ignoring the columns that disagree.
//   5. Say how sure it is: how much of the skyline agrees and how closely,
//      whether another turn would have fitted nearly as well, and whether
//      the skyline has the shape to tell turns apart at all (a flat sea
//      horizon tells tilt, never turn).
//
// Pure functions on ImageData-shaped objects ({ data, width, height }): the
// tests run them on made-up pictures without a browser.
// ---------------------------------------------------------------------------

const RAD = 180 / Math.PI;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * Brightness, blue-minus-red and sideways texture for rows r0..r1 of the
 * picture (inclusive), one value per pixel.
 */
export function planes(img, r0, r1) {
  const { data, width: W } = img;
  const n = r1 - r0 + 1;
  const L = new Float32Array(W * n), C = new Float32Array(W * n), T = new Float32Array(W * n);
  for (let y = r0; y <= r1; y++) {
    const o = (y - r0) * W;
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      L[o + x] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      C[o + x] = data[i + 2] - data[i];
    }
    for (let x = 1; x < W - 1; x++) T[o + x] = Math.abs(L[o + x + 1] - L[o + x - 1]);
    if (W > 2) { T[o] = T[o + 1]; T[o + W - 1] = T[o + W - 2]; }
  }
  return { L, C, T, r0, r1, W };
}

/**
 * How much each place between two rows looks like the skyline, 0–1, for the
 * rows `top`…`bottom` of the picture. Boundary b lies between rows b and
 * b + 1 (at y = b + 1 in the picture's continuous coordinates, where row r
 * spans r…r + 1). Scores are relative to the picture: its strongest skyline-
 * like edges score 1, so they do not depend on exposure.
 */
export function edgeMap(img, top, bottom) {
  const W = img.width, H = img.height;
  const FAR = 30;                                    // rows further up, for the snow test
  const r0 = clamp(Math.floor(top) - 4 - FAR, 0, H - 1);
  const r1 = clamp(Math.ceil(bottom) + 5, 0, H - 1);
  const b0 = r0 + 2 + FAR, b1 = r1 - 3;
  const nb = b1 - b0 + 1;
  if (nb <= 0) return { E: new Float32Array(0), b0, b1, nb: 0, W };
  const { L, C, T } = planes(img, r0, r1);
  const E = new Float32Array(W * nb);
  const hist = new Uint32Array(512);
  let maxRaw = 1e-6;
  const raw = new Float32Array(W * nb);
  const top2 = new Float32Array(W * nb);   // a sharp step down to something brighter: the sky over snow
  const drop = new Float32Array(W * nb);   // how much darker below than above
  for (let b = b0; b <= b1; b++) {
    const ou = (b - r0) * W;                  // row b (just above the boundary)
    for (let x = 0; x < W; x++) {
      const u0 = ou + x, u1 = u0 - W, u2 = u0 - 2 * W;    // rows b, b−1, b−2
      const d0 = u0 + W, d1 = d0 + W, d2 = d1 + W;        // rows b+1, b+2, b+3
      const lu = (L[u0] + L[u1] + L[u2]) / 3, ld = (L[d0] + L[d1] + L[d2]) / 3;
      const cu = (C[u0] + C[u1] + C[u2]) / 3, cd = (C[d0] + C[d1] + C[d2]) / 3;
      const dL3 = lu - ld, dC3 = cu - cd;
      const g = Math.hypot(dL3, 0.7 * dC3);              // a change of brightness or colour
      if (g < 6) continue;
      const dL1 = L[u0] - L[d0], dC1 = C[u0] - C[d0];
      // sharp: the change happens between these two rows, not spread over many
      const sharp = Math.min(1, (Math.abs(dL1) + 0.7 * Math.abs(dC1)) / (Math.abs(dL3) + 0.7 * Math.abs(dC3) + 4));
      // the sky the lighter — or, over snow, the bluer
      const pol = dL3 > 0 ? 1 : dC3 > 20 ? 0.95 : 0.6;
      const tu = (T[u0] + T[u1] + T[u2]) / 3, td = (T[d0] + T[d1] + T[d2]) / 3;
      const tex = clamp((td - tu) / 10, -0.6, 1);        // smooth sky over textured land
      const v = g * (0.3 + 0.7 * sharp) * pol * (1 + 0.45 * tex);
      const k = (b - b0) * W + x;
      raw[k] = v;
      drop[k] = dL3;
      if (dL3 < -8 && sharp > 0.35) top2[k] = g * sharp;
    }
  }
  // Snow: a snow cap's foot (white over rock) is a far stronger edge than
  // the skyline itself (sky over white snow, blue or grey). Snow lies under
  // the skyline, and the skyline over it is a sharp step down to something
  // brighter: a bright-over-dark edge with such a step a little above it
  // (within FAR rows) is the foot of the snow, not the top of the land, and
  // counts for little. A cloud behind a ridge has a soft top and is left
  // alone; so is a cloud's flat base over a ridge (darker sky under it).
  for (let x = 0; x < W; x++) {
    const q = [];                                       // a falling queue: the window's maximum first
    for (let b = b0; b <= b1; b++) {
      const k = (b - b0) * W + x;
      const add = b - 4;                                // the window is b−FAR … b−4
      if (add >= b0) {
        const ka = (add - b0) * W + x, va = top2[ka];
        while (q.length && top2[q[q.length - 1]] <= va) q.pop();
        q.push(ka);
      }
      while (q.length && (q[0] - x) / W + b0 < b - FAR) q.shift();
      if (!raw[k] || drop[k] < 30 || !q.length) continue;
      const snow = clamp(top2[q[0]] / 12, 0, 1);
      raw[k] *= 1 - 0.9 * snow;
    }
  }
  for (let i = 0; i < raw.length; i++) if (raw[i] > maxRaw) maxRaw = raw[i];
  // relative to this picture: the strongest edges (its 97th percentile) score 1
  for (let i = 0; i < raw.length; i++) if (raw[i] > 0) hist[Math.min(511, Math.floor(raw[i] / maxRaw * 511))]++;
  let total = 0;
  for (const c of hist) total += c;
  let ref = maxRaw;
  if (total > 20) {
    let acc = 0;
    for (let k = 511; k >= 0; k--) { acc += hist[k]; if (acc >= total * 0.03) { ref = (k + 0.5) / 511 * maxRaw; break; } }
  }
  for (let i = 0; i < raw.length; i++) E[i] = raw[i] > 0 ? Math.min(1, raw[i] / ref) : 0;
  return { E, b0, b1, nb, W };
}

/** The edge score at column x and continuous row y (interpolated between boundaries). */
export function edgeAt(map, x, y) {
  const b = y - 1 - map.b0;
  if (!(b >= 0) || b > map.nb - 1) return 0;
  const k = Math.floor(b), f = b - k;
  const i = k * map.W + x;
  return k + 1 < map.nb ? map.E[i] * (1 - f) + map.E[i + map.W] * f : map.E[i];
}

/**
 * The drawn skyline, one row per column over a field wider than the picture
 * by `ext` columns either side (so it can be slid by the compass's error):
 * pred.y[x + ext] for picture column x, NaN where nothing projects; pred.w
 * the same for weights (near ridges count less: trees and the model's coarse
 * grid put them out by more).
 */
export function predicted(y, w, ext) {
  return { y, w, ext, at(x) {
    const i = x + ext, k = Math.floor(i), f = i - k;
    if (k < 0 || k + 1 >= y.length) return NaN;
    const a = y[k], b = y[k + 1];
    if (!Number.isFinite(a) || !Number.isFinite(b)) return f < 0.5 ? a : b;
    return a + (b - a) * f;
  }, weight(x) {
    const k = Math.round(x + ext);
    return k >= 0 && k < w.length ? w[k] : 0;
  } };
}

/**
 * Slide the drawn skyline over the edge scores: for every turn (s columns)
 * and tilt (p rows) within the allowed error, add up the scores along it.
 * Returns the best { s, p, score } with its share of the skyline (support),
 * and the best score found at any turn more than `apart` columns away
 * (rival) — near the best, the match is distinct; near the rival, it is not.
 */
export function slideMatch(map, pred, W, { S, P, apart }) {
  // Coarse: every other turn, tilt and column, at whole rows — on the map
  // turned column-major so each column's scores are side by side.
  const nb = map.nb, Et = new Float32Array(W * nb);
  for (let k = 0; k < nb; k++) for (let x = 0; x < W; x++) Et[x * nb + k] = map.E[k * W + x];
  const nP = Math.floor(P) + 1;                      // tilts −P, −P+2, … P
  const acc = new Float32Array(nP);
  const prof = new Map();
  let coarse = { s: 0, p: 0, score: -1 };
  for (let s = -S; s <= S; s += 2) {
    acc.fill(0);
    let wsum = 0;
    for (let x = 0; x < W; x += 2) {
      const i = x - s + pred.ext;
      if (i < 0 || i >= pred.y.length) continue;
      const yc = pred.y[i];
      if (!Number.isFinite(yc)) continue;
      const w = pred.w[i];
      wsum += w;
      const k0 = Math.round(yc - P) - 1 - map.b0;     // the boundary at tilt −P
      const col = x * nb;
      for (let j = 0, k = k0; j < nP; j++, k += 2) if (k >= 0 && k < nb) acc[j] += w * Et[col + k];
    }
    if (wsum <= 0) continue;
    let top = -1, tj = 0;
    for (let j = 0; j < nP; j++) if (acc[j] > top) { top = acc[j]; tj = j; }
    top /= wsum;
    prof.set(s, top);
    if (top > coarse.score) coarse = { s, p: -P + 2 * tj, score: top };
  }
  const score = (s, p) => {
    let acc = 0, wsum = 0;
    for (let x = 0; x < W; x += 1) {
      const yc = pred.at(x - s);
      if (!Number.isFinite(yc)) continue;
      const w = pred.weight(x - s);
      wsum += w;
      acc += w * edgeAt(map, x, yc + p);
    }
    return wsum > 0 ? acc / wsum : 0;
  };
  // fine: every turn and tilt around the best, scores between rows interpolated
  let best = { s: coarse.s, p: coarse.p, score: -1 };
  for (let s = coarse.s - 2; s <= coarse.s + 2; s++) {
    for (let p = coarse.p - 2; p <= coarse.p + 2; p++) {
      const v = score(s, p);
      if (v > best.score) best = { s, p, score: v };
    }
  }
  // a part of a column, from the scores either side of the best turn
  const l = score(best.s - 1, best.p), r = score(best.s + 1, best.p), den = l - 2 * best.score + r;
  const sFine = den < -1e-9 ? best.s + clamp(0.5 * (l - r) / den, -0.5, 0.5) : best.s;
  // the rival on the same coarse grid as the best's own coarse score, like for like
  let rival = 0;
  for (const [s, v] of prof) if (Math.abs(s - coarse.s) > apart && v > rival) rival = v;
  return { s: sFine, p: best.p, support: best.score, rival: coarse.score > 0 ? rival / coarse.score * best.score : 1 };
}

/**
 * Trace the skyline as one connected line within `band` rows of yHat (the
 * drawn skyline where the match put it), following its shape: a step away
 * from the drawn slope costs `lambda` per row. Columns where yHat is NaN
 * break the line. Returns rows (y, continuous) and each column's edge score.
 */
export function traceSkyline(map, yHat, band, { lambda = 0.18, maxDev = 3 } = {}) {
  const W = yHat.length;
  const y = new Float32Array(W).fill(NaN), conf = new Float32Array(W);
  const K = 2 * band + 1;
  let x = 0;
  while (x < W) {
    while (x < W && !Number.isFinite(yHat[x])) x++;
    const start = x;
    while (x < W && Number.isFinite(yHat[x])) x++;
    const end = x;                                   // [start, end)
    if (end - start < 3) continue;
    const n = end - start;
    const acc = new Float32Array(n * K), from = new Int16Array(n * K);
    const base = new Int32Array(n);
    const eAt = (c, b) => {
      const k = b - map.b0;
      return k >= 0 && k < map.nb ? map.E[k * map.W + c] : 0;
    };
    for (let i = 0; i < n; i++) base[i] = Math.round(yHat[start + i] - 1) - band;
    for (let k = 0; k < K; k++) acc[k] = eAt(start, base[0] + k);
    for (let i = 1; i < n; i++) {
      const slope = (yHat[start + i] - yHat[start + i - 1]);
      for (let k = 0; k < K; k++) {
        const b = base[i] + k;
        let bestV = -Infinity, bestJ = 0;
        // the rows a step away from the drawn slope (base rows are rounded, hence the +2)
        for (let j = Math.max(0, k - maxDev - 2); j <= Math.min(K - 1, k + maxDev + 2); j++) {
          const bp = base[i - 1] + j;
          const dev = Math.abs((b - bp) - slope);
          if (dev > maxDev + 0.5) continue;
          const v = acc[(i - 1) * K + j] - lambda * dev;
          if (v > bestV) { bestV = v; bestJ = j; }
        }
        acc[i * K + k] = (bestV === -Infinity ? -1e6 : bestV) + eAt(start + i, b);
        from[i * K + k] = bestJ;
      }
    }
    let k = 0;
    for (let j = 1; j < K; j++) if (acc[(n - 1) * K + j] > acc[(n - 1) * K + k]) k = j;
    for (let i = n - 1; i >= 0; i--) {
      const c = start + i, b = base[i] + k;
      const e0 = eAt(c, b), em = eAt(c, b - 1), ep = eAt(c, b + 1);
      const den = em - 2 * e0 + ep;
      const off = den < -1e-6 ? clamp(0.5 * (em - ep) / den, -0.5, 0.5) : 0;
      y[c] = b + 1 + off;
      conf[c] = e0;
      if (i > 0) k = from[i * K + k];
    }
  }
  return { y, conf };
}

/**
 * Fit turn s (columns), tilt p (rows) and roll q (rows per column) so that
 * the traced skyline ≈ the drawn one slid by s, lifted by p and tipped by q
 * about the middle: robust (Huber) least squares, starting from (s0, p0).
 * Returns the fit with its residual statistics and standard errors.
 */
export function fitPose(yMeas, conf, pred, ppd, s0, p0, { iters = 8, huberDeg = 0.3 } = {}) {
  const W = yMeas.length, cx = (W - 1) / 2, d = huberDeg * ppd;
  let s = s0, p = p0, q = 0;
  let info = null;
  for (let it = 0; it < iters; it++) {
    const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], g = [0, 0, 0];
    let n = 0;
    for (let x = 0; x < W; x++) {
      const ym = yMeas[x];
      if (!Number.isFinite(ym)) continue;
      const yc = pred.at(x - s);
      if (!Number.isFinite(yc)) continue;
      const slope = (pred.at(x - s + 0.5) - pred.at(x - s - 0.5));
      if (!Number.isFinite(slope)) continue;
      const e = ym - (yc + p + q * (x - cx));
      // Huber at first; once near, the columns far out (trees, fog) drop out (Tukey)
      const ae = Math.abs(e), c = 3.5 * d;
      const wr = it < 3 ? (ae <= d ? 1 : d / ae) : (ae >= c ? 0 : (1 - (ae / c) ** 2) ** 2);
      const w = wr * pred.weight(x - s) * (0.25 + conf[x]);
      const J = [-slope, 1, x - cx];
      for (let a = 0; a < 3; a++) {
        g[a] += w * J[a] * e;
        for (let b = 0; b < 3; b++) A[a][b] += w * J[a] * J[b];
      }
      n++;
    }
    if (n < 8) return null;
    for (let a = 0; a < 3; a++) A[a][a] += 1e-6;
    const inv = invert3(A);
    if (!inv) return null;
    const ds = inv[0][0] * g[0] + inv[0][1] * g[1] + inv[0][2] * g[2];
    const dp = inv[1][0] * g[0] + inv[1][1] * g[1] + inv[1][2] * g[2];
    const dq = inv[2][0] * g[0] + inv[2][1] * g[1] + inv[2][2] * g[2];
    s += clamp(ds, -3 * ppd, 3 * ppd); p += clamp(dp, -3 * ppd, 3 * ppd); q += clamp(dq, -0.05, 0.05);
    info = inv;
    if (Math.abs(ds) < 0.01 && Math.abs(dp) < 0.01) break;
  }
  // residuals at the fit
  let wAll = 0, wIn = 0, ss = 0, nIn = 0, cols = 0;
  const inlier = 0.45 * ppd;
  for (let x = 0; x < W; x++) {
    const yc = pred.at(x - s);
    if (!Number.isFinite(yc)) continue;
    const w = pred.weight(x - s);
    wAll += w;
    cols++;
    const ym = yMeas[x];
    if (!Number.isFinite(ym)) continue;
    const e = ym - (yc + p + q * (x - cx));
    if (Math.abs(e) <= inlier) { wIn += w; ss += e * e; nIn++; }
  }
  const rmsPx = nIn ? Math.sqrt(ss / nIn) : Infinity;
  const sig = Math.max(rmsPx, 0.35);
  // standard errors from the fit's normal matrix, scaled to the residuals
  const se = info ? [Math.sqrt(Math.max(0, info[0][0])), Math.sqrt(Math.max(0, info[1][1]))].map(v => v * sig) : [Infinity, Infinity];
  return {
    s, p, q,
    rmsDeg: rmsPx / ppd,
    coverage: wAll > 0 ? wIn / wAll : 0,
    inliers: nIn, columns: cols,
    sigmaYawDeg: se[0] / ppd, sigmaPitchDeg: se[1] / ppd,
  };
}

function invert3(m) {
  const [[a, b, c], [d, e, f], [g, h, i]] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const k = 1 / det;
  return [
    [A * k, -(b * i - c * h) * k, (b * f - c * e) * k],
    [B * k, (a * i - c * g) * k, -(a * f - c * d) * k],
    [C * k, -(a * h - b * g) * k, (a * e - b * d) * k],
  ];
}

/**
 * The whole step: where is the real skyline, and how far is the drawn one
 * off? img: the camera picture at analysis size; pred: the drawn skyline
 * (predicted()); ppd: pixels per degree at that size. yawDeg / pitchDeg:
 * how far off the compass and the tilt may be.
 *
 * Returns { ok, yawOk, yawDeg, pitchDeg, rollDeg, sigmaYawDeg, sigmaPitchDeg,
 * rmsDeg, coverage, support, distinct, reason, y, conf } — turn the drawn
 * world by yawDeg (manualYaw += yawDeg) and tilt it by pitchDeg
 * (manualPitch += pitchDeg). ok: the tilt can be trusted; yawOk: the turn too.
 */
export function alignToSkyline(img, pred, ppd, { yawDeg = 15, pitchDeg = 5 } = {}) {
  const W = img.width;
  const S = Math.max(2, Math.round(yawDeg * ppd)), P = Math.max(2, Math.round(pitchDeg * ppd));
  let lo = Infinity, hi = -Infinity, have = 0;
  for (let x = -S; x < W + S; x++) {
    const y = pred.at(x);
    if (Number.isFinite(y)) { lo = Math.min(lo, y); hi = Math.max(hi, y); if (x >= 0 && x < W) have++; }
  }
  const fail = (reason, extra = {}) => ({ ok: false, yawOk: false, reason, ...extra });
  if (have < W * 0.3) return fail('no-skyline');
  const map = edgeMap(img, lo - P - 2, hi + P + 3);
  if (!map.nb) return fail('no-skyline');

  const m = slideMatch(map, pred, W, { S, P, apart: Math.max(4, 1.5 * ppd) });
  const distinct = m.support > 0 ? m.rival / m.support : 1;
  if (m.support < 0.18) return fail('weak', { support: m.support, distinct });

  const yHat = new Float32Array(W);
  for (let x = 0; x < W; x++) yHat[x] = pred.at(x - m.s) + m.p;
  const band = Math.max(4, Math.round(1.6 * ppd));
  const { y, conf } = traceSkyline(map, yHat, band);
  const fit = fitPose(y, conf, pred, ppd, m.s, m.p);
  if (!fit) return fail('noisy', { support: m.support, distinct, y, conf });

  // the best turn at the very end of the search: the real one may lie beyond it
  const atEdge = Math.abs(m.s) > S - 3 || Math.abs(m.p) > P - 2;
  const ok = fit.coverage >= 0.4 && fit.rmsDeg <= 0.4 && Math.abs(fit.p - m.p) < 1.2 * ppd && Math.abs(m.p) <= P - 2;
  const yawOk = ok && !atEdge && distinct <= 0.86 && fit.sigmaYawDeg <= 0.35 && Math.abs(fit.s - m.s) < 1.2 * ppd;
  const reason = !ok ? (fit.coverage < 0.4 ? 'covered' : Math.abs(m.p) > P - 2 ? 'edge' : 'noisy')
    : !yawOk ? (atEdge ? 'edge' : fit.sigmaYawDeg > 0.35 ? 'featureless' : 'ambiguous') : null;
  return {
    ok, yawOk, reason,
    yawDeg: fit.s / ppd, pitchDeg: fit.p / ppd, rollDeg: Math.atan(fit.q) * RAD,
    sigmaYawDeg: fit.sigmaYawDeg, sigmaPitchDeg: fit.sigmaPitchDeg,
    rmsDeg: fit.rmsDeg, coverage: fit.coverage, support: m.support, distinct,
    y, conf,
  };
}
